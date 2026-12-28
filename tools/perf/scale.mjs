import { mkdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as perfHooks from 'node:perf_hooks';
import { createManagedBodyRegistry } from '../../gateway/admin/registry.js';
import { acquireStateOwner } from '../../gateway/state-owner.js';
import { createBodyViewService } from '../../gateway/view/service.js';
import { createStepClock, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_START_WALL_TIME_MS } from './clock-rng.mjs';
import {
  createEventLoopMonitor,
  DEFAULT_REPO_ROOT,
  DEFAULT_TEMP_ROOT,
  openIsolatedGateway,
} from './harness.mjs';
import { inspectStorageMedium } from './metadata.mjs';
import { summarizeSamples } from './stats.mjs';

export const DEFAULT_PERSISTENT_DISK_ROOT = join(os.homedir(), '.cache', 'dsh-body-perf-disk');

function isInsideOrSame(parentDir, targetPath) {
  const rel = relative(parentDir, targetPath);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export function assertAllowedBenchmarkDir(dirPath, {
  repoRoot = DEFAULT_REPO_ROOT,
  requirePersistent = false,
} = {}) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    throw new TypeError('benchmark dirPath must be a non-empty string');
  }
  const abs = resolve(dirPath);
  const openclawDir = resolve(join(os.homedir(), '.openclaw'));
  const resolvedRepo = resolve(repoRoot);
  if (isInsideOrSame(openclawDir, abs) || abs.includes(`${sep}.openclaw${sep}`) || abs.endsWith(`${sep}.openclaw`)) {
    throw new Error(`Refusing to run performance benchmark inside ~/.openclaw: ${abs}`);
  }
  if (isInsideOrSame(resolvedRepo, abs)) {
    throw new Error(`Refusing to run performance benchmark inside repository root: ${abs}`);
  }
  mkdirSync(abs, { recursive: true });
  const storage = inspectStorageMedium(abs);
  if (requirePersistent && storage.isTmpfs === true) {
    throw new Error(`Expected persistent filesystem, but ${abs} is mounted on ${storage.fstype}`);
  }
  return { dir: abs, storage };
}

function makeIoTracker() {
  const buckets = {
    checkpoint: { count: 0, bytes: 0, durationsMs: [] },
    stateAppend: { count: 0, bytes: 0, durationsMs: [] },
    stateRotate: { count: 0, bytes: 0, durationsMs: [] },
    notificationRewrite: { count: 0, bytes: 0, durationsMs: [] },
  };
  let rotatedInCurrentTick = false;
  return {
    record(event) {
      let bucket = null;
      if (event.target === 'checkpoint') bucket = buckets.checkpoint;
      else if (event.target === 'state-history' && event.rotated) {
        bucket = buckets.stateRotate;
        rotatedInCurrentTick = true;
      } else if (event.target === 'state-history') bucket = buckets.stateAppend;
      else if (event.target === 'notification-history') bucket = buckets.notificationRewrite;
      if (!bucket) return;
      bucket.count += 1;
      bucket.bytes += event.bytes ?? 0;
      bucket.durationsMs.push(event.durationMs ?? 0);
    },
    consumeRotatedFlag() {
      const value = rotatedInCurrentTick;
      rotatedInCurrentTick = false;
      return value;
    },
    reset() {
      for (const b of Object.values(buckets)) {
        b.count = 0;
        b.bytes = 0;
        b.durationsMs.length = 0;
      }
      rotatedInCurrentTick = false;
    },
    summary() {
      const fmt = (b) => ({
        count: b.count,
        totalBytes: b.bytes,
        latencyMs: summarizeSamples(b.durationsMs),
      });
      return {
        checkpoint: fmt(buckets.checkpoint),
        stateAppend: fmt(buckets.stateAppend),
        stateRotate: fmt(buckets.stateRotate),
        notificationRewrite: fmt(buckets.notificationRewrite),
      };
    },
  };
}

function sleepMs(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function countActiveResources() {
  if (typeof process.getActiveResourcesInfo !== 'function') {
    return { supported: false, counts: null };
  }
  const counts = {};
  for (const name of process.getActiveResourcesInfo()) {
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return { supported: true, counts };
}

function cpuSummary(diff, denom) {
  const totalMs = (diff.user + diff.system) / 1000;
  return {
    userMs: diff.user / 1000,
    systemMs: diff.system / 1000,
    totalMs,
    perUnitMs: denom > 0 ? totalMs / denom : null,
  };
}

export async function runMultiBodyScenario({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  workRoot = DEFAULT_TEMP_ROOT,
  requirePersistent = false,
  bodyCount = 1,
  scheduleMode = 'sync',
  staggerMs = 5,
  warmup = 15,
  rounds = 100,
  timezoneOffsetMin = 0,
} = {}) {
  if (!Number.isInteger(bodyCount) || bodyCount < 1) {
    throw new RangeError(`bodyCount must be a positive integer; got ${String(bodyCount)}`);
  }
  const { storage } = assertAllowedBenchmarkDir(workRoot, { repoRoot, requirePersistent });
  const hasThreadCpuUsage = typeof process.threadCpuUsage === 'function';
  const bodies = [];
  const startWallTimeMs = DEFAULT_START_WALL_TIME_MS;

  try {
    const openOne = async (idx) => {
      const bodyId = `body-${idx + 1}`;
      const ioTracker = makeIoTracker();
      let attachedRunner = null;
      const clock = createStepClock({ startWallTimeMs });
      const handle = await openIsolatedGateway({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot: workRoot,
        clock,
        timezoneOffsetMin,
        bodyId,
        telemetry: {
          trackGcHeap: true,
          onIoWrite: (ev) => ioTracker.record(ev),
          _attachRunner: (r) => { attachedRunner = r; },
        },
      });
      return {
        bodyId,
        clock,
        handle,
        ioTracker,
        getRunner: () => attachedRunner,
        tickDurationsMs: [],
      };
    };

    if (scheduleMode === 'sync') {
      const opened = await Promise.all(Array.from({ length: bodyCount }, (_, i) => openOne(i)));
      bodies.push(...opened);
    } else {
      for (let i = 0; i < bodyCount; i++) {
        bodies.push(await openOne(i));
        if (i < bodyCount - 1 && staggerMs > 0) await sleepMs(staggerMs);
      }
    }

    const tickAllOnce = async (record) => {
      if (scheduleMode === 'sync') {
        await Promise.all(bodies.map(async (b) => {
          b.clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
          const t0 = performance.now();
          await b.handle.gateway.tick();
          const dt = performance.now() - t0;
          if (record) b.tickDurationsMs.push(dt);
        }));
      } else {
        const inflight = [];
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i];
          inflight.push((async () => {
            if (i > 0 && staggerMs > 0) await sleepMs(i * staggerMs);
            b.clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
            const t0 = performance.now();
            await b.handle.gateway.tick();
            const dt = performance.now() - t0;
            if (record) b.tickDurationsMs.push(dt);
          })());
        }
        await Promise.all(inflight);
      }
    };

    for (let w = 0; w < warmup; w++) await tickAllOnce(false);
    for (const b of bodies) {
      b.ioTracker.reset();
      await b.getRunner()?.profilerControl({ action: 'drainGcHeap', forceGc: false }).catch(() => {});
    }

    const rssBefore = process.memoryUsage().rss;
    let peakRssBytes = rssBefore;
    const cpuBefore = process.cpuUsage();
    const threadCpuBefore = hasThreadCpuUsage ? process.threadCpuUsage() : null;
    const loopDelay = createEventLoopMonitor();
    loopDelay.enable();
    const tRunStart = performance.now();

    for (let r = 0; r < rounds; r++) {
      await tickAllOnce(true);
      const rss = process.memoryUsage().rss;
      if (rss > peakRssBytes) peakRssBytes = rss;
    }

    const totalElapsedMs = performance.now() - tRunStart;
    loopDelay.disable();
    const procCpu = cpuSummary(process.cpuUsage(cpuBefore), bodyCount * rounds);
    const mainThreadCpu = threadCpuBefore ? cpuSummary(process.threadCpuUsage(threadCpuBefore), bodyCount * rounds) : null;
    const rssAfter = process.memoryUsage().rss;

    const perBody = [];
    for (const b of bodies) {
      const workerMem = await b.getRunner()?.profilerControl({ action: 'drainGcHeap', forceGc: true }).catch(() => null);
      await b.getRunner()?.profilerControl({ action: 'close' }).catch(() => {});
      const health = b.handle.gateway.getHealth();
      if (!health.ok || health.fatal !== null) {
        throw new Error(`Multi-body health failed for ${b.bodyId}: ${JSON.stringify(health)}`);
      }
      perBody.push({
        bodyId: b.bodyId,
        tickMs: summarizeSamples(b.tickDurationsMs),
        io: b.ioTracker.summary(),
        workerMemory: workerMem
          ? {
            heapUsedBytes: workerMem.heap?.usedHeapSizeBytes ?? null,
            externalBytes: workerMem.heap?.externalMemoryBytes ?? null,
            postGcLiveHeapBytes: workerMem.postGcLiveHeapBytes ?? null,
            postGcExternalBytes: workerMem.postGcExternalBytes ?? null,
            gc: workerMem.gc ?? null,
            gcMethod: workerMem.gcMethod ?? null,
          }
          : null,
      });
    }

    const pickSlowest = (metric) => {
      let best = perBody[0];
      for (const item of perBody.slice(1)) {
        if ((item.tickMs[metric] ?? -1) > (best.tickMs[metric] ?? -1)) best = item;
      }
      return { bodyId: best.bodyId, valueMs: best.tickMs[metric] };
    };

    const totalBodyTicks = bodyCount * rounds;
    return {
      scenario: 'multibody',
      storage,
      bodyCount,
      scheduleMode,
      staggerMs: scheduleMode === 'staggered' ? staggerMs : 0,
      warmup,
      rounds,
      perBody,
      slowestBody: {
        byP95: pickSlowest('p95'),
        byP99: pickSlowest('p99'),
        byMean: pickSlowest('mean'),
      },
      overallThroughput: {
        totalBodyTicks,
        totalElapsedMs,
        ticksPerSecond: totalElapsedMs > 0 ? (totalBodyTicks / totalElapsedMs) * 1000 : null,
      },
      processRss: {
        rssScope: 'process-wide',
        note: 'Process RSS is shared across all Workers; never sum RSS across Workers.',
        beforeBytes: rssBefore,
        afterBytes: rssAfter,
        peakBytes: peakRssBytes,
      },
      cpu: {
        processCpuTotalMs: procCpu.totalMs,
        processCpuPerBodyTickMs: procCpu.perUnitMs,
        mainThreadCpuTotalMs: mainThreadCpu?.totalMs ?? null,
        threadCpuSupported: hasThreadCpuUsage,
      },
      eventLoopDelay: loopDelay.summary(),
    };
  } finally {
    await Promise.allSettled(bodies.map((b) => b.handle.cleanup()));
  }
}

export async function runBacklogAndQueriesScenario({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  workRoot = DEFAULT_TEMP_ROOT,
  requirePersistent = false,
  backlogActions = 800,
  rounds = 60,
  timezoneOffsetMin = 0,
} = {}) {
  const { storage } = assertAllowedBenchmarkDir(workRoot, { repoRoot, requirePersistent });
  const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
  const ioTracker = makeIoTracker();
  const handle = await openIsolatedGateway({
    repoRoot,
    manifestPath,
    checkpointMode,
    tempRoot: workRoot,
    clock,
    timezoneOffsetMin,
    bodyId: 'main',
    boundSessionId: 'perf-query-session',
    telemetry: { onIoWrite: (ev) => ioTracker.record(ev) },
  });

  try {
    const { gateway } = handle;
    const retainedSeed = Math.floor(backlogActions * 0.75);
    const pendingSeed = Math.max(0, backlogActions - retainedSeed);

    for (let i = 0; i < retainedSeed; i++) {
      const res = gateway.submitAction({
        id: `bl-ret-${i}`,
        type: 'set_environment',
        op: 'set_light',
        lux: 200 + (i % 10),
        sessionId: 'perf-query-session',
      });
      if (res.statusCode !== 202) {
        throw new Error(`Backlog retained enqueue failed at ${i}: ${JSON.stringify(res)}`);
      }
    }
    if (retainedSeed > 0) {
      clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
      await gateway.tick();
    }
    for (let i = 0; i < pendingSeed; i++) {
      const res = gateway.submitAction({
        id: `bl-pend-${i}`,
        type: 'set_environment',
        op: 'set_light',
        lux: 300 + (i % 10),
        sessionId: 'perf-query-session',
      });
      if (res.statusCode !== 202) {
        throw new Error(`Backlog pending enqueue failed at ${i}: ${JSON.stringify(res)}`);
      }
    }

    const pendingBefore = gateway.getActions().pendingActionIds.length;
    const checkpointBytesBefore = statSync(handle.statePath).size;
    const viewService = createBodyViewService({
      gateways: [{ id: 'main', gateway }],
      defaultId: 'main',
      hasBodiesConfig: false,
      sessions: {},
    });
    const baseUrl = `http://127.0.0.1:${gateway.port}`;
    const endpoints = ['overview-rpc', '/health', '/state', '/config', '/graph', '/actions?limit=100', '/logs/state?limit=100'];
    const querySamples = Object.fromEntries(endpoints.map((ep) => [ep, []]));
    const queryErrors = Object.fromEntries(endpoints.map((ep) => [ep, 0]));
    const tickDurationsMs = [];

    ioTracker.reset();
    const rssBefore = process.memoryUsage().rss;
    const cpuBefore = process.cpuUsage();
    const loopDelay = createEventLoopMonitor();
    loopDelay.enable();

    for (let r = 0; r < rounds; r++) {
      clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
      const tickTask = (async () => {
        const t0 = performance.now();
        await gateway.tick();
        tickDurationsMs.push(performance.now() - t0);
      })();
      const queryTasks = endpoints.map(async (ep) => {
        const t0 = performance.now();
        try {
          if (ep === 'overview-rpc') {
            await viewService.getOverview({ bodyId: 'main' });
          } else {
            const resp = await fetch(`${baseUrl}${ep}`);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            await resp.text();
          }
          querySamples[ep].push(performance.now() - t0);
        } catch {
          queryErrors[ep] += 1;
        }
      });
      await Promise.all([tickTask, ...queryTasks]);
    }

    loopDelay.disable();
    const procCpu = cpuSummary(process.cpuUsage(cpuBefore), rounds);
    const rssAfter = process.memoryUsage().rss;
    const checkpointBytesAfter = statSync(handle.statePath).size;
    const queries = {};
    let totalQueryErrors = 0;
    for (const ep of endpoints) {
      totalQueryErrors += queryErrors[ep];
      queries[ep] = {
        ...summarizeSamples(querySamples[ep]),
        errors: queryErrors[ep],
      };
    }

    return {
      scenario: 'backlog-queries',
      storage,
      rounds,
      backlog: {
        backlogActionsRequested: backlogActions,
        retainedSeedCount: retainedSeed,
        pendingSeedCount: pendingSeed,
        pendingBeforeQueries: pendingBefore,
        retainedActionListReturned: (() => {
          const listed = gateway.listActions({ limit: 5000 });
          return Array.isArray(listed) ? listed.length : (listed?.entries?.length ?? 0);
        })(),
        checkpointBytesBefore,
        checkpointBytesAfter,
      },
      tickMs: summarizeSamples(tickDurationsMs),
      queries,
      totalQueryErrors,
      io: ioTracker.summary(),
      cpu: procCpu,
      processRss: {
        rssScope: 'process-wide',
        beforeBytes: rssBefore,
        afterBytes: rssAfter,
      },
      eventLoopDelay: loopDelay.summary(),
    };
  } finally {
    await handle.cleanup();
  }
}

export async function runLogRotationScenario({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  workRoot = DEFAULT_TEMP_ROOT,
  requirePersistent = false,
  maxStateHistory = 500,
  rotationsTarget = 3,
  rounds = null,
  timezoneOffsetMin = 0,
} = {}) {
  const { storage } = assertAllowedBenchmarkDir(workRoot, { repoRoot, requirePersistent });
  const totalRounds = rounds ?? (maxStateHistory * (rotationsTarget + 1) + 20);
  const ioTracker = makeIoTracker();
  let attachedRunner = null;
  const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
  const handle = await openIsolatedGateway({
    repoRoot,
    manifestPath,
    checkpointMode,
    tempRoot: workRoot,
    clock,
    timezoneOffsetMin,
    maxStateHistory,
    telemetry: {
      trackGcHeap: true,
      onIoWrite: (ev) => ioTracker.record(ev),
      _attachRunner: (r) => { attachedRunner = r; },
    },
  });

  try {
    const startMem = process.memoryUsage();
    const startWorkerMem = await attachedRunner?.profilerControl({ action: 'drainGcHeap', forceGc: true }).catch(() => null);
    const sampleInterval = Math.max(10, Math.floor(totalRounds / 8));
    const memoryTrend = [{
      round: 0,
      rssBytes: startMem.rss,
      mainHeapUsedBytes: startMem.heapUsed,
      workerHeapUsedBytes: startWorkerMem?.postGcLiveHeapBytes ?? null,
    }];
    const nonRotationTicksMs = [];
    const rotationTicksMs = [];
    const loopDelay = createEventLoopMonitor();
    loopDelay.enable();
    const cpuBefore = process.cpuUsage();

    for (let r = 1; r <= totalRounds; r++) {
      clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
      const t0 = performance.now();
      await handle.gateway.tick();
      const dt = performance.now() - t0;
      if (ioTracker.consumeRotatedFlag()) {
        rotationTicksMs.push(dt);
      } else {
        nonRotationTicksMs.push(dt);
      }
      if (r % sampleInterval === 0 || r === totalRounds) {
        const cur = process.memoryUsage();
        memoryTrend.push({
          round: r,
          rssBytes: cur.rss,
          mainHeapUsedBytes: cur.heapUsed,
          workerHeapUsedBytes: null,
        });
      }
    }

    loopDelay.disable();
    const procCpu = cpuSummary(process.cpuUsage(cpuBefore), totalRounds);
    const endWorkerMem = await attachedRunner?.profilerControl({ action: 'drainGcHeap', forceGc: true }).catch(() => null);
    await attachedRunner?.profilerControl({ action: 'close' }).catch(() => {});
    const ioSummary = ioTracker.summary();
    memoryTrend[memoryTrend.length - 1].workerHeapUsedBytes = endWorkerMem?.postGcLiveHeapBytes ?? null;

    if (ioSummary.stateRotate.count < rotationsTarget) {
      throw new Error(
        `Expected at least ${rotationsTarget} log rotations, observed ${ioSummary.stateRotate.count} over ${totalRounds} rounds (maxStateHistory=${maxStateHistory})`,
      );
    }

    return {
      scenario: 'log-rotation',
      storage,
      maxStateHistory,
      rotationsTarget,
      totalRounds,
      nonRotationTicks: summarizeSamples(nonRotationTicksMs),
      rotationTicks: {
        count: rotationTicksMs.length,
        tickDurationsMs: rotationTicksMs,
        summary: summarizeSamples(rotationTicksMs),
        peakTickMs: rotationTicksMs.length ? Math.max(...rotationTicksMs) : null,
        ioRotateDurationsMs: ioSummary.stateRotate.latencyMs,
        peakRotateIoMs: ioSummary.stateRotate.latencyMs.max,
        totalRotateBytes: ioSummary.stateRotate.totalBytes,
      },
      io: ioSummary,
      cpu: procCpu,
      memory: {
        rssScope: 'process-wide',
        trend: memoryTrend,
        startWorkerPostGcLiveHeapBytes: startWorkerMem?.postGcLiveHeapBytes ?? null,
        endWorkerPostGcLiveHeapBytes: endWorkerMem?.postGcLiveHeapBytes ?? null,
        workerPostGcGrowthBytes: (
          typeof startWorkerMem?.postGcLiveHeapBytes === 'number'
          && typeof endWorkerMem?.postGcLiveHeapBytes === 'number'
        )
          ? endWorkerMem.postGcLiveHeapBytes - startWorkerMem.postGcLiveHeapBytes
          : null,
      },
      eventLoopDelay: loopDelay.summary(),
    };
  } finally {
    await handle.cleanup();
  }
}

export async function runRealTimeIdleScenario({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  workRoot = DEFAULT_TEMP_ROOT,
  requirePersistent = false,
  idleSeconds = 10,
  timezoneOffsetMin = 0,
} = {}) {
  const { storage } = assertAllowedBenchmarkDir(workRoot, { repoRoot, requirePersistent });
  const { loadRepoModules, prepareIsolatedTempRoot, writeV3CreationSpec } = await import('./harness.mjs');
  const mods = await loadRepoModules(repoRoot);
  const tempDir = prepareIsolatedTempRoot(workRoot, 'perf-idle-');
  const statePath = join(tempDir, 'state', 'body-state.json');
  mkdirSync(join(tempDir, 'state'), { recursive: true });
  const sourceManifestPath = resolve(repoRoot, manifestPath);
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  let gateway = null;
  let attachedRunner = null;
  try {
    let manifestArg = null;
    if (checkpointMode === 'v3') {
      const sourceManifest = mods.readManifest(sourceManifestPath);
      const creationPath = writeV3CreationSpec(tempDir, sourceManifest, {
        profile: { timezoneOffsetMin },
        catchUpMinutes: 0,
      });
      await mods.createBody({ creationPath, statePath, now: Date.now });
    } else {
      manifestArg = mods.copyManifest(tempDir, sourceManifestPath);
    }
    gateway = mods.startGateway({
      manifestPath: manifestArg,
      statePath,
      port: 0,
      autoTick: true,
      heartbeatIntervalMs: 60_000,
      legacyStatePath: null,
      now: Date.now,
      telemetry: {
        trackGcHeap: true,
        _attachRunner: (r) => { attachedRunner = r; },
      },
    });
    await gateway.ready;

    const beforeWorker = await attachedRunner?.profilerControl({ action: 'drainGcHeap', forceGc: true }).catch(() => null);
    const beforeSim = gateway.getHealth().simulatedSeconds;
    const rssBefore = process.memoryUsage().rss;
    const cpuBefore = process.cpuUsage();
    const eluBefore = typeof perfHooks.performance?.eventLoopUtilization === 'function'
      ? perfHooks.performance.eventLoopUtilization()
      : null;
    const loopDelay = createEventLoopMonitor();
    loopDelay.enable();
    const t0 = performance.now();

    await sleepMs(Math.round(idleSeconds * 1000));

    const elapsedWallMs = performance.now() - t0;
    loopDelay.disable();
    const cpuDiff = process.cpuUsage(cpuBefore);
    const eluDelta = eluBefore ? perfHooks.performance.eventLoopUtilization(eluBefore) : null;
    const rssAfter = process.memoryUsage().rss;
    const afterSim = gateway.getHealth().simulatedSeconds;
    const afterWorker = await attachedRunner?.profilerControl({ action: 'drainGcHeap', forceGc: true }).catch(() => null);
    await attachedRunner?.profilerControl({ action: 'close' }).catch(() => {});

    if (afterSim !== beforeSim) {
      throw new Error(`Expected zero simulated ticks during real-time idle window, got ${beforeSim} -> ${afterSim}`);
    }
    const cpuTotalMs = (cpuDiff.user + cpuDiff.system) / 1000;
    return {
      scenario: 'idle-realtime',
      storage,
      idleSecondsRequested: idleSeconds,
      elapsedWallMs,
      simulatedSecondsDelta: afterSim - beforeSim,
      cpu: {
        totalMs: cpuTotalMs,
        userMs: cpuDiff.user / 1000,
        systemMs: cpuDiff.system / 1000,
        cpuPctOfSingleCore: elapsedWallMs > 0 ? (cpuTotalMs / elapsedWallMs) * 100 : null,
      },
      eventLoopUtilization: eluDelta ? { idle: eluDelta.idle, active: eluDelta.active, utilization: eluDelta.utilization } : null,
      eventLoopDelay: loopDelay.summary(),
      processRss: {
        rssScope: 'process-wide',
        beforeBytes: rssBefore,
        afterBytes: rssAfter,
      },
      workerMemory: {
        beforePostGcLiveHeapBytes: beforeWorker?.postGcLiveHeapBytes ?? null,
        afterPostGcLiveHeapBytes: afterWorker?.postGcLiveHeapBytes ?? null,
      },
    };
  } finally {
    await gateway?.stop().catch(() => {});
    console.log = origLog;
    console.warn = origWarn;
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function runResourceReleaseScenario({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  workRoot = DEFAULT_TEMP_ROOT,
  requirePersistent = false,
} = {}) {
  const { storage } = assertAllowedBenchmarkDir(workRoot, { repoRoot, requirePersistent });
  const { loadRepoModules, prepareIsolatedTempRoot } = await import('./harness.mjs');
  const mods = await loadRepoModules(repoRoot);
  const tempDir = prepareIsolatedTempRoot(workRoot, 'perf-release-');
  const statePath = join(tempDir, 'state', 'body-state.json');
  mkdirSync(join(tempDir, 'state'), { recursive: true });
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  let registry = null;
  let initialGateway = null;
  let postStopEvents = 0;

  try {
    const manifestCopy = mods.copyManifest(tempDir, resolve(repoRoot, manifestPath));
    await sleepMs(20);
    const baselineResources = countActiveResources();

    const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    initialGateway = mods.startGateway({
      bodyId: 'main',
      host: { platform: 'standalone', label: 'Standalone' },
      manifestPath: manifestCopy,
      statePath,
      port: 0,
      heartbeatIntervalMs: 60_000,
      autoTick: false,
      legacyStatePath: null,
      now: clock.now,
    });
    await initialGateway.ready;
    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    await initialGateway.tick();

    let stoppedFlag = false;
    const unsubscribe = initialGateway.subscribe(() => {
      if (stoppedFlag) postStopEvents += 1;
    });

    registry = createManagedBodyRegistry({
      entries: [{ id: 'main', gateway: initialGateway }],
      specs: [{ id: 'main', statePath, port: 0, manifestPath: manifestCopy }],
      rootStatePath: statePath,
      defaultId: 'main',
      hasBodiesConfig: false,
      sessions: {},
      host: { platform: 'standalone', label: 'Standalone' },
      requireBinding: false,
      autoTick: false,
    });

    let lockBlockedWhileRunning = false;
    try {
      const probe = acquireStateOwner(statePath);
      probe.release();
    } catch (error) {
      lockBlockedWhileRunning = error?.code === 'DSH_STATE_IN_USE';
    }

    const updated = await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 73 } });
    const duringReloadResources = countActiveResources();
    let lockBlockedAfterReload = false;
    try {
      const probe = acquireStateOwner(statePath);
      probe.release();
    } catch (error) {
      lockBlockedAfterReload = error?.code === 'DSH_STATE_IN_USE';
    }

    unsubscribe();
    stoppedFlag = true;
    await registry.stop();
    registry = null;
    await sleepMs(100);

    const afterStopResources = countActiveResources();
    let lockReleasedAfterStop = false;
    try {
      const probe = acquireStateOwner(statePath);
      probe.release();
      lockReleasedAfterStop = true;
    } catch {
      lockReleasedAfterStop = false;
    }

    const baseWorkers = baselineResources.counts?.Worker ?? 0;
    const afterWorkers = afterStopResources.counts?.Worker ?? 0;
    const baseServers = baselineResources.counts?.TCPSERVERWRAP ?? 0;
    const afterServers = afterStopResources.counts?.TCPSERVERWRAP ?? 0;
    const passed = lockBlockedWhileRunning
      && updated.restarted === true
      && lockBlockedAfterReload
      && lockReleasedAfterStop
      && afterWorkers <= baseWorkers
      && afterServers <= baseServers
      && postStopEvents === 0;

    return {
      scenario: 'resource-release',
      storage,
      passed,
      lockBlockedWhileRunning,
      reloaded: updated.restarted === true,
      lockBlockedAfterReload,
      lockReleasedAfterStop,
      postStopEvents,
      activeResources: {
        baseline: baselineResources,
        afterReload: duringReloadResources,
        afterStop: afterStopResources,
      },
    };
  } finally {
    if (registry) await registry.stop().catch(() => {});
    else if (initialGateway) await initialGateway.stop().catch(() => {});
    console.log = origLog;
    console.warn = origWarn;
    rmSync(tempDir, { recursive: true, force: true });
  }
}
