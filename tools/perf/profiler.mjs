import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as perfHooks from 'node:perf_hooks';
import v8 from 'node:v8';
import { readManifest } from '../../gateway/config.js';
import { createBodyRunner } from '../../gateway/runner.js';
import { runManifestReplayCore } from '../model-validation/replay-manifest.mjs';
import { createStepClock, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_RNG_SEED, DEFAULT_START_WALL_TIME_MS } from './clock-rng.mjs';
import {
  DEFAULT_REPO_ROOT,
  DEFAULT_TEMP_ROOT,
  openIsolatedGateway,
  prepareSeedArchive,
} from './harness.mjs';
import { summarizeSamples } from './stats.mjs';
import { buildWorkloadSchedule } from './workloads.mjs';

export const TEN_STAGE_KEYS = Object.freeze([
  'batchPreCommitMs',
  'mainSendMs',
  'workerReceiveMs',
  'workerPrepMs',
  'workerOrganExecMs',
  'workerReturnMs',
  'mainSettleMs',
  'finalCommitMs',
  'publishAndLogMs',
  'notifySubscribersMs',
]);

export async function detectDiagnosticCapabilities() {
  let inspectorPromises = false;
  try {
    const mod = await import('node:inspector/promises');
    inspectorPromises = typeof mod.Session === 'function';
  } catch {
    inspectorPromises = false;
  }
  return {
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    hrtimeBigint: typeof process.hrtime?.bigint === 'function',
    processCpuUsage: typeof process.cpuUsage === 'function',
    threadCpuUsage: typeof process.threadCpuUsage === 'function',
    monitorEventLoopDelay: typeof perfHooks.monitorEventLoopDelay === 'function',
    eventLoopUtilization: typeof perfHooks.performance?.eventLoopUtilization === 'function',
    gcObserver: typeof perfHooks.PerformanceObserver === 'function',
    v8HeapStatistics: typeof v8.getHeapStatistics === 'function',
    v8Serialize: typeof v8.serialize === 'function',
    inspectorPromises,
  };
}

export function createMainGcObserver(enabled) {
  if (!enabled || typeof perfHooks.PerformanceObserver !== 'function') {
    return {
      supported: false,
      stop() {},
      drain() { return null; },
    };
  }
  const stats = { count: 0, totalDurationMs: 0, byKind: {} };
  let observer = null;
  try {
    observer = new perfHooks.PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        stats.count += 1;
        stats.totalDurationMs += entry.duration;
        const kind = String(entry.detail?.kind ?? entry.kind ?? 'unknown');
        stats.byKind[kind] = (stats.byKind[kind] ?? 0) + 1;
      }
    });
    observer.observe({ entryTypes: ['gc'] });
  } catch {
    return { supported: false, stop() {}, drain() { return null; } };
  }
  return {
    supported: true,
    stop() {
      observer?.disconnect();
      observer = null;
    },
    drain() {
      const out = {
        count: stats.count,
        totalDurationMs: stats.totalDurationMs,
        byKind: { ...stats.byKind },
      };
      stats.count = 0;
      stats.totalDurationMs = 0;
      stats.byKind = {};
      return out;
    },
  };
}

function readMainHeapStats() {
  if (typeof v8.getHeapStatistics !== 'function') return null;
  const hs = v8.getHeapStatistics();
  return {
    usedHeapSizeBytes: hs.used_heap_size,
    totalHeapSizeBytes: hs.total_heap_size,
    externalMemoryBytes: hs.external_memory,
    mallocedMemoryBytes: hs.malloced_memory,
    heapSizeLimitBytes: hs.heap_size_limit,
  };
}

export function summarizeCpuProfile(profile, { topN = 15 } = {}) {
  if (!profile || !Array.isArray(profile.nodes)) return null;
  const nodesById = new Map();
  for (const node of profile.nodes) nodesById.set(node.id, node);
  const byFrame = new Map();
  const timeDeltas = Array.isArray(profile.timeDeltas) ? profile.timeDeltas : [];
  const samples = Array.isArray(profile.samples) ? profile.samples : [];
  let totalUs = 0;
  for (let i = 0; i < samples.length; i++) {
    const node = nodesById.get(samples[i]);
    if (!node) continue;
    const hitUs = i < timeDeltas.length && timeDeltas[i] > 0 ? timeDeltas[i] : 0;
    totalUs += hitUs;
    const cf = node.callFrame ?? {};
    const name = cf.functionName || '(anonymous)';
    const url = cf.url || '';
    const line = typeof cf.lineNumber === 'number' ? cf.lineNumber + 1 : 0;
    const key = `${name}\u0000${url}\u0000${line}`;
    let entry = byFrame.get(key);
    if (!entry) {
      entry = { name, url, line, selfUs: 0, hits: 0 };
      byFrame.set(key, entry);
    }
    entry.selfUs += hitUs;
    entry.hits += 1;
  }
  const top = [...byFrame.values()]
    .sort((a, b) => b.selfUs - a.selfUs || b.hits - a.hits)
    .slice(0, topN)
    .map((entry) => ({
      functionName: entry.name,
      url: entry.url,
      line: entry.line,
      selfMs: entry.selfUs / 1000,
      sharePct: totalUs > 0 ? (entry.selfUs / totalUs) * 100 : null,
      hits: entry.hits,
    }));
  return {
    totalSampledMs: totalUs / 1000,
    sampleCount: samples.length,
    topSelfFrames: top,
  };
}

export function summarizeHeapProfile(profile, { topN = 15 } = {}) {
  if (!profile || !profile.head) return null;
  const byFrame = new Map();
  let totalBytes = 0;
  function walk(node) {
    const selfSize = node.selfSize ?? 0;
    if (selfSize > 0) {
      totalBytes += selfSize;
      const cf = node.callFrame ?? {};
      const name = cf.functionName || '(anonymous)';
      const url = cf.url || '';
      const line = typeof cf.lineNumber === 'number' ? cf.lineNumber + 1 : 0;
      const key = `${name}\u0000${url}\u0000${line}`;
      let entry = byFrame.get(key);
      if (!entry) {
        entry = { name, url, line, selfBytes: 0 };
        byFrame.set(key, entry);
      }
      entry.selfBytes += selfSize;
    }
    for (const child of node.children ?? []) walk(child);
  }
  walk(profile.head);
  const top = [...byFrame.values()]
    .sort((a, b) => b.selfBytes - a.selfBytes)
    .slice(0, topN)
    .map((entry) => ({
      functionName: entry.name,
      url: entry.url,
      line: entry.line,
      selfBytes: entry.selfBytes,
      sharePct: totalBytes > 0 ? (entry.selfBytes / totalBytes) * 100 : null,
    }));
  return {
    totalSampledBytes: totalBytes,
    topAllocFrames: top,
  };
}

export function aggregateStageRecords(records) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      roundCount: 0,
      quantilesNonAdditive: true,
      cpuScopesNonAdditive: true,
      stages: {},
      totalRoundMs: summarizeSamples([]),
      unaccountedMs: summarizeSamples([]),
      workerSpawnMs: summarizeSamples([]),
      cpuMs: {},
      messages: {},
      moduleHotspots: [],
    };
  }
  const totals = records.map((r) => r.totalRoundMs);
  const totalSummary = summarizeSamples(totals);
  const unaccounted = records.map((r) => r.unaccountedMs);
  const unaccountedSummary = summarizeSamples(unaccounted);
  const spawnSummary = summarizeSamples(records.map((r) => r.workerSpawnMs ?? 0));

  const stages = {};
  for (const key of TEN_STAGE_KEYS) {
    const vals = records.map((r) => r.stagesMs[key]);
    const summary = summarizeSamples(vals);
    let sumMs = 0;
    for (let i = 0; i < vals.length; i++) sumMs += vals[i];
    stages[key] = {
      ...summary,
      totalMs: sumMs,
      shareOfTotalMeanPct: totalSummary.mean > 0 ? (summary.mean / totalSummary.mean) * 100 : null,
    };
  }

  const filterFinite = (fn) => records.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const mainProc = filterFinite((r) => r.cpuMs?.mainProcessCpuDeltaMs);
  const mainThread = filterFinite((r) => r.cpuMs?.mainThreadCpuDeltaMs);
  const workerThread = filterFinite((r) => r.cpuMs?.workerThreadCpuDeltaMs);

  const inbound = filterFinite((r) => r.messages?.inboundBytes);
  const outbound = filterFinite((r) => r.messages?.outboundBytes);
  const labelCounts = filterFinite((r) => r.messages?.labelMessageCount);
  const labelBytes = filterFinite((r) => r.messages?.labelBytes);

  const moduleMap = new Map();
  for (const rec of records) {
    if (!Array.isArray(rec.moduleTimings)) continue;
    for (const m of rec.moduleTimings) {
      let agg = moduleMap.get(m.id);
      if (!agg) {
        agg = {
          id: m.id,
          count: 0,
          totalMs: 0,
          advanceTotalMs: 0,
          advanceExclWriteMs: 0,
          writeMs: 0,
          wrapperMs: 0,
          threadCpuUs: 0,
          hasCpu: false,
        };
        moduleMap.set(m.id, agg);
      }
      agg.count += 1;
      agg.totalMs += m.totalMs;
      agg.advanceTotalMs += m.advanceTotalMs;
      agg.advanceExclWriteMs += m.advanceExclWriteMs;
      agg.writeMs += m.writeMs;
      agg.wrapperMs += m.wrapperMs;
      if (typeof m.threadCpuUs === 'number' && Number.isFinite(m.threadCpuUs)) {
        agg.threadCpuUs += m.threadCpuUs;
        agg.hasCpu = true;
      }
    }
  }
  const moduleHotspots = [...moduleMap.values()]
    .map((m) => ({
      id: m.id,
      count: m.count,
      meanTotalMs: m.totalMs / m.count,
      meanAdvanceTotalMs: m.advanceTotalMs / m.count,
      meanAdvanceExclWriteMs: m.advanceExclWriteMs / m.count,
      meanWriteMs: m.writeMs / m.count,
      meanWrapperMs: m.wrapperMs / m.count,
      meanThreadCpuUs: m.hasCpu ? m.threadCpuUs / m.count : null,
      sumTotalMs: m.totalMs,
    }))
    .sort((a, b) => b.meanTotalMs - a.meanTotalMs);

  const workerGcEvents = records
    .map((r) => r.workerGc)
    .filter(Boolean)
    .reduce((acc, item) => ({
      count: acc.count + item.count,
      totalDurationMs: acc.totalDurationMs + item.totalDurationMs,
    }), { count: 0, totalDurationMs: 0 });
  const lastWorkerHeap = [...records].reverse().find((r) => r.workerHeap)?.workerHeap ?? null;

  return {
    roundCount: records.length,
    quantilesNonAdditive: true,
    cpuScopesNonAdditive: true,
    ipcWindowNote: 'workerReceiveMs and workerReturnMs include OS scheduling, IPC queue, and structured-clone serialization/deserialization.',
    stages,
    totalRoundMs: totalSummary,
    unaccountedMs: {
      ...unaccountedSummary,
      shareOfTotalMeanPct: totalSummary.mean > 0 ? (unaccountedSummary.mean / totalSummary.mean) * 100 : null,
    },
    workerSpawnMs: spawnSummary,
    cpuMs: {
      note: 'Do NOT add mainProcessCpuDeltaMs with mainThreadCpuDeltaMs or workerThreadCpuDeltaMs; process CPU already includes all threads and V8 background workers.',
      mainProcessCpuDeltaMs: mainProc.length ? summarizeSamples(mainProc) : null,
      mainThreadCpuDeltaMs: mainThread.length ? summarizeSamples(mainThread) : null,
      workerThreadCpuDeltaMs: workerThread.length ? summarizeSamples(workerThread) : null,
    },
    messages: {
      inboundBytes: inbound.length ? summarizeSamples(inbound) : null,
      outboundBytes: outbound.length ? summarizeSamples(outbound) : null,
      labelMessageCount: labelCounts.length ? summarizeSamples(labelCounts) : null,
      labelBytes: labelBytes.length ? summarizeSamples(labelBytes) : null,
    },
    workerGc: workerGcEvents,
    lastWorkerHeap,
    moduleHotspots,
  };
}

function maybeWriteProfileFile(writeDir, name, data) {
  if (!writeDir || !data) return null;
  mkdirSync(writeDir, { recursive: true });
  const filePath = join(resolve(writeDir), name);
  writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

async function openMainInspector(enabledCpu, enabledHeap) {
  if (!enabledCpu && !enabledHeap) return null;
  let inspectorMod;
  try {
    inspectorMod = await import('node:inspector/promises');
  } catch (error) {
    return { supported: false, reason: error?.message ?? 'inspector-unavailable' };
  }
  const session = new inspectorMod.Session();
  session.connect();
  if (enabledCpu) {
    await session.post('Profiler.enable');
    await session.post('Profiler.start');
  }
  if (enabledHeap) {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling');
  }
  return {
    supported: true,
    async stopAndClose() {
      const out = { cpuProfile: null, heapProfile: null };
      if (enabledCpu) {
        const res = await session.post('Profiler.stop');
        out.cpuProfile = res.profile;
        await session.post('Profiler.disable').catch(() => {});
      }
      if (enabledHeap) {
        const res = await session.post('HeapProfiler.stopSampling');
        out.heapProfile = res.profile;
        await session.post('HeapProfiler.disable').catch(() => {});
      }
      session.disconnect();
      return out;
    },
  };
}

export async function runFullGatewayProfile({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  scenario = 'online-rest',
  rounds = 300,
  warmup = 30,
  catchUpRounds = 720,
  seed = DEFAULT_RNG_SEED,
  timezoneOffsetMin = 0,
  tempRoot = DEFAULT_TEMP_ROOT,
  bodyId = 'perf-profile',
  perModule = false,
  measureMessageBytes = false,
  trackGcHeap = false,
  inspectorCpu = false,
  inspectorHeap = false,
  writeProfilesDir = null,
} = {}) {
  const isCatchUp = scenario === 'catchup-720';
  const stageRecords = [];
  const lifecyclePhases = [];
  let recording = isCatchUp;
  let attachedRunner = null;
  const telemetry = {
    stages: true,
    perModule,
    measureMessageBytes,
    trackGcHeap,
    inspector: inspectorCpu || inspectorHeap,
    _attachRunner(runner) { attachedRunner = runner; },
    onStage(record) {
      if (recording) stageRecords.push(record);
    },
    onCatchUpLifecycle(event) {
      lifecyclePhases.push(event);
    },
  };

  const mainGc = createMainGcObserver(trackGcHeap);
  let mainInspector = null;
  let workerProfilerStarted = { cpu: false, heap: false };
  let ownedSeed = null;
  let handle = null;
  const startWallTimeMs = DEFAULT_START_WALL_TIME_MS;

  try {
    if (isCatchUp) {
      ownedSeed = await prepareSeedArchive({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot,
        startWallTimeMs,
        timezoneOffsetMin,
        catchUpMinutes: catchUpRounds,
      });
      const clock = createStepClock({ startWallTimeMs: startWallTimeMs + catchUpRounds * DEFAULT_HEARTBEAT_INTERVAL_MS });
      mainInspector = await openMainInspector(inspectorCpu, inspectorHeap);
      handle = await openIsolatedGateway({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot,
        clock,
        timezoneOffsetMin,
        catchUpMinutes: catchUpRounds,
        existingSeed: ownedSeed,
        bodyId,
        telemetry,
        measureBoot: true,
      });
    } else {
      const clock = createStepClock({ startWallTimeMs });
      handle = await openIsolatedGateway({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot,
        clock,
        timezoneOffsetMin,
        bodyId,
        telemetry,
        measureBoot: true,
      });
      for (let w = 1; w <= warmup; w++) {
        clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
        await handle.gateway.tick();
      }
      stageRecords.length = 0;
      mainGc.drain();
      if (attachedRunner) {
        if (inspectorCpu) {
          const res = await attachedRunner.profilerControl({ action: 'startCpu' });
          workerProfilerStarted.cpu = Boolean(res?.supported);
        }
        if (inspectorHeap) {
          const res = await attachedRunner.profilerControl({ action: 'startHeap' });
          workerProfilerStarted.heap = Boolean(res?.supported);
        }
      }
      mainInspector = await openMainInspector(inspectorCpu, inspectorHeap);
      recording = true;
      const schedule = buildWorkloadSchedule({
        workload: scenario === 'online-daily' ? 'daily' : 'rest',
        totalRounds: rounds,
        seed,
      });
      for (let round = 1; round <= rounds; round++) {
        const roundActions = schedule.actionsByRound.get(round);
        if (roundActions) {
          for (const action of roundActions) {
            const receipt = handle.gateway.submitAction(action);
            if (receipt.statusCode !== 202) {
              throw new Error(`Profile action failed enqueue at round ${round}: ${JSON.stringify(receipt)}`);
            }
          }
        }
        clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
        await handle.gateway.tick();
      }
      recording = false;
    }

    let workerCpuProfile = null;
    let workerHeapProfile = null;
    let workerGcDrain = null;
    if (attachedRunner) {
      if (workerProfilerStarted.cpu) {
        const res = await attachedRunner.profilerControl({ action: 'stopCpu' });
        workerCpuProfile = res?.profile ?? null;
      }
      if (workerProfilerStarted.heap) {
        const res = await attachedRunner.profilerControl({ action: 'stopHeap' });
        workerHeapProfile = res?.profile ?? null;
      }
      if (workerProfilerStarted.cpu || workerProfilerStarted.heap) {
        await attachedRunner.profilerControl({ action: 'close' }).catch(() => {});
      }
      if (trackGcHeap) {
        workerGcDrain = await attachedRunner.profilerControl({ action: 'drainGcHeap' }).catch(() => null);
      }
    }
    const mainInspectorData = mainInspector?.supported ? await mainInspector.stopAndClose() : null;
    const mainGcSummary = mainGc.drain();
    mainGc.stop();
    const mainHeap = trackGcHeap ? readMainHeapStats() : null;
    const metadata = await handle.collectMetadata({ seed, startWallTimeMs });

    const profileFiles = {
      mainCpu: maybeWriteProfileFile(writeProfilesDir, `${scenario}-main.cpuprofile`, mainInspectorData?.cpuProfile),
      mainHeap: maybeWriteProfileFile(writeProfilesDir, `${scenario}-main.heapprofile`, mainInspectorData?.heapProfile),
      workerCpu: maybeWriteProfileFile(writeProfilesDir, `${scenario}-worker.cpuprofile`, workerCpuProfile),
      workerHeap: maybeWriteProfileFile(writeProfilesDir, `${scenario}-worker.heapprofile`, workerHeapProfile),
    };

    const sampleCorrelations = stageRecords.slice(0, 5).map((r) => ({
      mode: r.mode,
      bodyId: r.bodyId,
      workerGeneration: r.workerGeneration,
      workerThreadId: r.workerThreadId,
      batchId: r.batchId,
      targetSimulatedSeconds: r.targetSimulatedSeconds,
      targetWallTimeMs: r.targetWallTimeMs,
      requestSeq: r.requestSeq,
      attempts: r.attempts,
      attemptNumber: r.attemptNumber,
      preCommitExecuted: r.preCommitExecuted,
    }));

    return {
      tier: 'full-gateway',
      scenario,
      isPureOrganCompute: false,
      includes: isCatchUp
        ? ['boot', 'in-memory-catchup-rounds', 'applyStartupScripts', 'finalUnifiedCommit', 'finalUnifiedLog']
        : ['pre-commit', 'worker-ipc', 'worker-prep', 'organs', 'read-tracking', 'io.write', 'applyHeartbeatResult', 'applyBatch', 'final-commit', 'logs', 'publishSettled'],
      excludes: isCatchUp ? ['per-round-disk-commit', 'per-round-notify-subscribers'] : [],
      stageAggregate: aggregateStageRecords(stageRecords),
      lifecyclePhases: isCatchUp ? lifecyclePhases : [],
      sampleCorrelations,
      mainGc: mainGcSummary,
      mainHeap,
      workerGcDrain,
      inspector: {
        mainCpu: summarizeCpuProfile(mainInspectorData?.cpuProfile),
        mainHeap: summarizeHeapProfile(mainInspectorData?.heapProfile),
        workerCpu: summarizeCpuProfile(workerCpuProfile),
        workerHeap: summarizeHeapProfile(workerHeapProfile),
        profileFiles,
        note: isCatchUp
          ? 'Catch-up Worker Inspector capture is not started before boot-time Worker spawn; main thread Inspector captured boot/catch-up.'
          : null,
      },
      metadata,
    };
  } finally {
    mainGc.stop();
    if (handle) await handle.cleanup();
    if (ownedSeed) {
      const { rmSync } = await import('node:fs');
      rmSync(ownedSeed.tempDir, { recursive: true, force: true });
    }
  }
}

export async function runManifestReplayProfile({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  rounds = 300,
  timezoneOffsetMin = 0,
  seed = DEFAULT_RNG_SEED,
} = {}) {
  const absManifest = resolve(repoRoot, manifestPath);
  const scenario = {
    id: 'perf-replay-alignment',
    durationMin: rounds,
    baseline: {},
    actions: [],
    observe: { signals: [] },
  };
  const cpuBefore = process.cpuUsage();
  const t0 = performance.now();
  const replay = await runManifestReplayCore(
    scenario,
    {
      manifestArg: absManifest,
      mergeNsfw: true,
      explicitSignals: ['thermoregulation.coreTemperatureC'],
      observeMinutes: [rounds],
    },
    {
      hasCustomOptions: true,
      startWallTimeMs: DEFAULT_START_WALL_TIME_MS,
      timezoneOffsetMin,
      timezoneLabel: null,
      profile: { timezoneOffsetMin },
      parameters: {},
    },
  );
  const totalMs = performance.now() - t0;
  const cpuDiff = process.cpuUsage(cpuBefore);
  return {
    tier: 'manifest-replay',
    isPureOrganCompute: false,
    includes: ['worker-ipc', 'worker-prep', 'organs', 'read-tracking', 'io.write', 'applyHeartbeatResult', 'publish', 'observe'],
    excludes: ['pre-commit', 'applyBatch', 'final-commit', 'logs', 'publishSettled', 'http', 'sqlite-lock'],
    warning: 'Manifest replay is NOT pure organ compute; do NOT subtract manifest-replay from full-gateway and attribute the difference solely to disk I/O or IPC.',
    rounds,
    totalMs,
    msPerRound: rounds > 0 ? totalMs / rounds : null,
    cpuPerRoundMs: rounds > 0 ? ((cpuDiff.user + cpuDiff.system) / 1000) / rounds : null,
    observationCount: replay.observations?.length ?? 0,
  };
}

export async function runPureWorkerProfile({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  rounds = 300,
  warmup = 30,
  timezoneOffsetMin = 0,
  perModule = true,
  measureMessageBytes = true,
  trackGcHeap = true,
} = {}) {
  const absManifest = resolve(repoRoot, manifestPath);
  const manifest = readManifest(absManifest, { mergeNsfw: true });
  const runner = createBodyRunner({
    ...manifest,
    telemetry: { stages: true, perModule, measureMessageBytes, trackGcHeap },
  });
  try {
    const modules = await runner.describe({
      profile: { timezoneOffsetMin },
      nsfw: false,
      nsfwSexual: false,
      nsfwLactation: false,
    });
    const baseParts = Object.fromEntries(modules.map(({ id, initialState }) => [id, structuredClone(initialState)]));
    let snapshot = { simulatedSeconds: 0, parts: baseParts };
    let publishedParts = {};
    let wallTimeMs = DEFAULT_START_WALL_TIME_MS;

    const runOne = async () => {
      const targetSim = snapshot.simulatedSeconds + 60;
      const targetWall = wallTimeMs + DEFAULT_HEARTBEAT_INTERVAL_MS;
      const t0 = process.hrtime.bigint();
      const result = await runner.heartbeat({
        snapshot,
        actions: [],
        cues: [],
        dt: 60,
        simulatedSeconds: targetSim,
        wallTimeMs: targetWall,
        suppressNotifications: true,
        boundSessionId: null,
        publishedParts,
      });
      const tEnd = process.hrtime.bigint();
      const tr = runner.getLastHeartbeatTrace();
      snapshot = { simulatedSeconds: targetSim, parts: { ...snapshot.parts, ...result.parts } };
      publishedParts = result.parts;
      wallTimeMs = targetWall;
      return { tr, totalMs: Number(tEnd - t0) / 1e6 };
    };

    for (let w = 0; w < warmup; w++) await runOne();
    const samples = [];
    const perRoundWorkerPrep = [];
    const perRoundOrganExec = [];
    const perRoundIpcIn = [];
    const perRoundIpcOut = [];
    const perRoundMainSend = [];
    const moduleMap = new Map();

    for (let r = 0; r < rounds; r++) {
      const { tr, totalMs } = await runOne();
      samples.push(totalMs);
      const w = tr?.worker;
      if (tr && w) {
        perRoundMainSend.push(Number(tr.tPostEnd - tr.tPostStart) / 1e6);
        perRoundIpcIn.push(Number(w.tWorkerRecv - tr.tPostEnd) / 1e6);
        perRoundWorkerPrep.push(Number(w.tWorkerPrepEnd - w.tWorkerRecv) / 1e6);
        perRoundOrganExec.push(Number(w.tWorkerExecEnd - w.tWorkerPrepEnd) / 1e6);
        perRoundIpcOut.push(Number(tr.tMainRecv - w.tWorkerExecEnd) / 1e6);
        for (const m of w.moduleTimings ?? []) {
          let agg = moduleMap.get(m.id);
          if (!agg) {
            agg = { id: m.id, count: 0, totalMs: 0, advanceExclWriteMs: 0, writeMs: 0, wrapperMs: 0 };
            moduleMap.set(m.id, agg);
          }
          agg.count += 1;
          agg.totalMs += m.totalMs;
          agg.advanceExclWriteMs += m.advanceExclWriteMs;
          agg.writeMs += m.writeMs;
          agg.wrapperMs += m.wrapperMs;
        }
      }
    }
    const moduleHotspots = [...moduleMap.values()]
      .map((m) => ({
        id: m.id,
        meanTotalMs: m.totalMs / m.count,
        meanAdvanceExclWriteMs: m.advanceExclWriteMs / m.count,
        meanWriteMs: m.writeMs / m.count,
        meanWrapperMs: m.wrapperMs / m.count,
      }))
      .sort((a, b) => b.meanTotalMs - a.meanTotalMs);

    return {
      tier: 'pure-worker',
      isPureOrganCompute: false,
      includes: ['worker-ipc', 'worker-prep', 'organs', 'read-tracking', 'io.write'],
      excludes: ['applyHeartbeatResult', 'applyOperations', 'applyBatch', 'pre-commit', 'final-commit', 'logs', 'publishSettled', 'http', 'sqlite-lock'],
      note: 'Still includes IPC round-trip and Worker wrapper; pure organ JS is approximated by moduleHotspots[].meanAdvanceExclWriteMs.',
      rounds,
      warmup,
      totalPerRoundMs: summarizeSamples(samples),
      breakdownMs: {
        mainSendMs: summarizeSamples(perRoundMainSend),
        workerReceiveMs: summarizeSamples(perRoundIpcIn),
        workerPrepMs: summarizeSamples(perRoundWorkerPrep),
        workerOrganExecMs: summarizeSamples(perRoundOrganExec),
        workerReturnMs: summarizeSamples(perRoundIpcOut),
      },
      moduleHotspots,
    };
  } finally {
    await runner.close();
  }
}
