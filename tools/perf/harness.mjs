import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import * as perfHooks from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStepClock, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_RNG_SEED, DEFAULT_START_WALL_TIME_MS } from './clock-rng.mjs';
import { collectBenchmarkMetadata } from './metadata.mjs';
import { summarizeSamples } from './stats.mjs';
import { buildWorkloadSchedule } from './workloads.mjs';

export const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_TEMP_ROOT = '/tmp/dsh-body';

const DEFAULT_RUNTIME_CAPS = Object.freeze({
  heartbeatIntervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
  maxActionRecords: 2000,
  actionRetentionMs: 30 * 24 * 60 * 60 * 1000,
  maxNotifications: 200,
  maxCheckpointBytes: 2 * 1024 * 1024,
  maxStateHistory: 500,
  maxNotificationHistory: 500,
});

function toPosix(relPath) {
  return relPath.split(sep).join('/');
}

function cpuDeltaMs(diff) {
  const userMs = diff.user / 1000;
  const systemMs = diff.system / 1000;
  return { userMs, systemMs, totalMs: userMs + systemMs };
}

function snapshotMemory() {
  const mem = process.memoryUsage();
  return {
    rssScope: 'process-wide',
    rssBytes: mem.rss,
    heapTotalBytes: mem.heapTotal,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers,
  };
}

export function createEventLoopMonitor() {
  if (typeof perfHooks.monitorEventLoopDelay !== 'function') {
    return {
      supported: false,
      enable() {},
      disable() {},
      summary() {
        return { supported: false };
      },
    };
  }
  const histogram = perfHooks.monitorEventLoopDelay({ resolution: 10 });
  return {
    supported: true,
    enable() {
      histogram.reset();
      histogram.enable();
    },
    disable() {
      histogram.disable();
    },
    summary() {
      return {
        supported: true,
        resolutionMs: 10,
        minMs: histogram.min / 1e6,
        p50Ms: histogram.percentile(50) / 1e6,
        p95Ms: histogram.percentile(95) / 1e6,
        p99Ms: histogram.percentile(99) / 1e6,
        maxMs: histogram.max / 1e6,
        meanMs: histogram.mean / 1e6,
        stddevMs: histogram.stddev / 1e6,
        exceeds: histogram.exceeds,
      };
    },
  };
}

function withSilencedConsole(enabled, fn) {
  if (!enabled) return fn();
  const orig = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  const restore = () => {
    console.log = orig.log;
    console.warn = orig.warn;
    console.error = orig.error;
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

export async function loadRepoModules(repoRoot = DEFAULT_REPO_ROOT) {
  const root = resolve(repoRoot);
  const importFrom = (rel) => import(pathToFileURL(join(root, rel)).href);
  const [gatewayMod, creationMod, configMod, runnerMod, buildInfoMod, harnessMod] = await Promise.all([
    importFrom('gateway.js'),
    importFrom('gateway/creation.js'),
    importFrom('gateway/config.js'),
    importFrom('gateway/runner.js'),
    importFrom('gateway/build-info.js'),
    importFrom('test-support/harness.mjs'),
  ]);
  return {
    repoRoot: root,
    startGateway: gatewayMod.startGateway,
    createBody: creationMod.createBody,
    readManifest: configMod.readManifest,
    restoreBodyManifest: configMod.restoreBodyManifest,
    createBodyRunner: runnerMod.createBodyRunner,
    getBuildInfo: buildInfoMod.getBuildInfo,
    copyManifest: harnessMod.copyManifest,
    makeV2Checkpoint: harnessMod.checkpoint,
  };
}

export function prepareIsolatedTempRoot(tempRoot = DEFAULT_TEMP_ROOT, prefix = 'perf-p0-') {
  mkdirSync(tempRoot, { recursive: true });
  return mkdtempSync(join(tempRoot, prefix));
}

function toRelativeEntry(fromDir, scriptUrl) {
  const absPath = fileURLToPath(scriptUrl);
  return toPosix(relative(fromDir, absPath));
}

export function writeV3CreationSpec(tempDir, sourceManifest, {
  profile = {},
  catchUpMinutes = 720,
  nsfwSexual = false,
  nsfwLactation = false,
} = {}) {
  const creationPath = join(tempDir, 'body-creation.json');
  const scripts = sourceManifest.scripts.map((entry) => {
    const relPath = toRelativeEntry(tempDir, entry.url);
    if (entry.inject === null && entry.features === undefined) return relPath;
    return {
      path: relPath,
      ...(entry.inject === null ? {} : { inject: Object.fromEntries(entry.inject) }),
      ...(entry.features === undefined ? {} : { features: [...entry.features] }),
    };
  });
  const startupScripts = (sourceManifest.initializers ?? []).map((url) => toRelativeEntry(tempDir, url));
  const spec = {
    schemaVersion: 1,
    scripts,
    startupScripts,
    ...(sourceManifest.thermalDefaults ? { thermalDefaults: sourceManifest.thermalDefaults } : {}),
    catchUpMinutes,
    scriptTimeoutMs: sourceManifest.scriptTimeoutMs,
    profile,
    nsfwSexual,
    nsfwLactation,
  };
  writeFileSync(creationPath, JSON.stringify(spec, null, 2));
  return creationPath;
}

function patchCopiedManifestCatchUp(manifestPath, catchUpMinutes) {
  if (catchUpMinutes === undefined) return;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.catchUpMinutes = catchUpMinutes;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

function resolveManifestPath(repoRoot, manifestArg = 'body-modules.json') {
  return resolve(repoRoot, manifestArg);
}

async function captureV2ParameterFiles(mods, loadedManifest, { profile, nsfwSexual, nsfwLactation }) {
  const runner = mods.createBodyRunner({ ...loadedManifest, captureParameterFiles: true });
  try {
    await runner.describe({
      profile,
      nsfw: nsfwSexual || nsfwLactation,
      nsfwSexual,
      nsfwLactation,
    });
    return await runner.captureParameters();
  } finally {
    await runner.close();
  }
}

export async function prepareSeedArchive({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  tempRoot = DEFAULT_TEMP_ROOT,
  startWallTimeMs = DEFAULT_START_WALL_TIME_MS,
  timezoneOffsetMin = 0,
  catchUpMinutes = 720,
  nsfwSexual = false,
  nsfwLactation = false,
  boundSessionId = null,
  silenceLogs = true,
} = {}) {
  const mods = await loadRepoModules(repoRoot);
  const sourceManifestPath = resolveManifestPath(mods.repoRoot, manifestPath);
  const tempDir = prepareIsolatedTempRoot(tempRoot, 'perf-seed-');
  const stateDir = join(tempDir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const profile = { timezoneOffsetMin };
  const seedClock = createStepClock({ startWallTimeMs });

  let copiedManifestPath = null;
  if (checkpointMode === 'v3') {
    const sourceManifest = mods.readManifest(sourceManifestPath);
    const creationPath = writeV3CreationSpec(tempDir, sourceManifest, {
      profile,
      catchUpMinutes,
      nsfwSexual,
      nsfwLactation,
    });
    await withSilencedConsole(silenceLogs, () => mods.createBody({
      creationPath,
      statePath,
      now: seedClock.now,
    }));
    if (boundSessionId !== null) {
      const saved = JSON.parse(readFileSync(statePath, 'utf8'));
      saved.boundSessionId = boundSessionId;
      writeFileSync(statePath, JSON.stringify(saved, null, 2));
    }
  } else if (checkpointMode === 'v2') {
    copiedManifestPath = mods.copyManifest(tempDir, sourceManifestPath);
    patchCopiedManifestCatchUp(copiedManifestPath, catchUpMinutes);
    const seed = {
      ...mods.makeV2Checkpoint({
        wallTimeMs: seedClock.current(),
        simulatedSeconds: 0,
        profile,
      }),
      active: true,
      nsfwSexual,
      nsfwLactation,
      ...(boundSessionId !== null ? { boundSessionId } : {}),
    };
    writeFileSync(statePath, JSON.stringify(seed, null, 2));
  } else {
    rmSync(tempDir, { recursive: true, force: true });
    throw new RangeError(`Unsupported checkpointMode: ${String(checkpointMode)}`);
  }

  return {
    tempDir,
    stateDir,
    statePath,
    sourceManifestPath,
    copiedManifestPath,
    checkpointMode,
    startWallTimeMs,
    timezoneOffsetMin,
    catchUpMinutes,
    nsfwSexual,
    nsfwLactation,
    boundSessionId,
  };
}

function cloneSeedIntoTempDir(seedArchive, tempRoot) {
  const tempDir = prepareIsolatedTempRoot(tempRoot, 'perf-run-');
  const stateDir = join(tempDir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  cpSync(seedArchive.statePath, statePath);
  let copiedManifestPath = null;
  if (seedArchive.checkpointMode === 'v2') {
    const manifestDir = dirname(seedArchive.copiedManifestPath);
    copiedManifestPath = join(tempDir, 'body-modules.json');
    cpSync(seedArchive.copiedManifestPath, copiedManifestPath);
    const nsfwCopy = join(manifestDir, 'body-modules-nsfw.json');
    if (existsSync(nsfwCopy)) cpSync(nsfwCopy, join(tempDir, 'body-modules-nsfw.json'));
  }
  return { tempDir, stateDir, statePath, copiedManifestPath };
}

export async function openIsolatedGateway({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  tempRoot = DEFAULT_TEMP_ROOT,
  clock,
  timezoneOffsetMin = 0,
  catchUpMinutes = 720,
  requireBinding = false,
  boundSessionId = null,
  nsfwSexual = false,
  nsfwLactation = false,
  existingSeed = null,
  silenceLogs = true,
  keepTemp = false,
  measureBoot = false,
  telemetry = null,
  bodyId = null,
  maxStateHistory = undefined,
} = {}) {
  if (!clock || typeof clock.now !== 'function') {
    throw new TypeError('openIsolatedGateway requires a step clock');
  }
  const mods = await loadRepoModules(repoRoot);
  const sourceManifestPath = existingSeed?.sourceManifestPath ?? resolveManifestPath(mods.repoRoot, manifestPath);
  const profile = { timezoneOffsetMin };

  let tempDir;
  let stateDir;
  let statePath;
  let copiedManifestPath = null;
  let loadedManifest = null;
  let v3ParameterFiles = null;

  if (existingSeed) {
    const cloned = cloneSeedIntoTempDir(existingSeed, tempRoot);
    tempDir = cloned.tempDir;
    stateDir = cloned.stateDir;
    statePath = cloned.statePath;
    copiedManifestPath = cloned.copiedManifestPath;
  } else {
    tempDir = prepareIsolatedTempRoot(tempRoot, 'perf-gw-');
    stateDir = join(tempDir, 'state');
    mkdirSync(stateDir, { recursive: true });
    statePath = join(stateDir, 'body-state.json');

    if (checkpointMode === 'v3') {
      const sourceManifest = mods.readManifest(sourceManifestPath);
      const creationPath = writeV3CreationSpec(tempDir, sourceManifest, {
        profile,
        catchUpMinutes,
        nsfwSexual,
        nsfwLactation,
      });
      await withSilencedConsole(silenceLogs, () => mods.createBody({
        creationPath,
        statePath,
        now: clock.now,
      }));
      if (boundSessionId !== null) {
        const saved = JSON.parse(readFileSync(statePath, 'utf8'));
        saved.boundSessionId = boundSessionId;
        writeFileSync(statePath, JSON.stringify(saved, null, 2));
      }
    } else if (checkpointMode === 'v2') {
      copiedManifestPath = mods.copyManifest(tempDir, sourceManifestPath);
      patchCopiedManifestCatchUp(copiedManifestPath, catchUpMinutes);
      const seed = {
        ...mods.makeV2Checkpoint({
          wallTimeMs: clock.current(),
          simulatedSeconds: 0,
          profile,
        }),
        active: true,
        nsfwSexual,
        nsfwLactation,
        ...(boundSessionId !== null ? { boundSessionId } : {}),
      };
      writeFileSync(statePath, JSON.stringify(seed, null, 2));
    } else {
      rmSync(tempDir, { recursive: true, force: true });
      throw new RangeError(`Unsupported checkpointMode: ${String(checkpointMode)}`);
    }
  }

  let gateway = null;
  let bootTiming = null;
  const loadavgBefore = os.loadavg();
  const loopDelay = measureBoot ? createEventLoopMonitor() : null;
  try {
    const startOpts = {
      manifestPath: checkpointMode === 'v3' ? null : copiedManifestPath,
      statePath,
      port: 0,
      autoTick: false,
      legacyStatePath: null,
      now: clock.now,
      requireBinding,
      defaultNsfwSexual: nsfwSexual,
      defaultNsfwLactation: nsfwLactation,
      ...(bodyId !== null ? { bodyId } : {}),
      ...(telemetry !== null ? { telemetry } : {}),
      ...(maxStateHistory !== undefined ? { maxStateHistory } : {}),
    };
    const memBefore = measureBoot ? snapshotMemory() : null;
    const cpuBefore = measureBoot ? process.cpuUsage() : null;
    const t0 = measureBoot ? performance.now() : 0;
    loopDelay?.enable();
    gateway = mods.startGateway(startOpts);
    await withSilencedConsole(silenceLogs, () => gateway.ready);
    loopDelay?.disable();
    if (measureBoot) {
      const durationMs = performance.now() - t0;
      const cpu = cpuDeltaMs(process.cpuUsage(cpuBefore));
      const memAfter = snapshotMemory();
      bootTiming = {
        durationMs,
        cpu,
        memBefore,
        memAfter,
        eventLoopDelay: loopDelay.summary(),
      };
    }

    if (checkpointMode === 'v3') {
      const saved = JSON.parse(readFileSync(statePath, 'utf8'));
      v3ParameterFiles = saved.bodyDefinition?.parameterFiles ?? null;
      loadedManifest = mods.restoreBodyManifest(saved.bodyDefinition);
    } else {
      loadedManifest = mods.readManifest(copiedManifestPath);
    }
  } catch (error) {
    loopDelay?.disable();
    if (gateway) await gateway.stop().catch(() => {});
    if (!keepTemp) rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }

  async function collectMetadata({ seed = DEFAULT_RNG_SEED, startWallTimeMs = clock.current() } = {}) {
    const parameterFiles = checkpointMode === 'v3'
      ? v3ParameterFiles
      : await captureV2ParameterFiles(mods, loadedManifest, { profile, nsfwSexual, nsfwLactation });
    return collectBenchmarkMetadata({
      repoRoot: mods.repoRoot,
      stateDir,
      sourceManifestPath,
      checkpointMode,
      gateway,
      buildInfo: mods.getBuildInfo(),
      loadedManifest,
      parameterFiles,
      timezoneOffsetMin,
      requireBinding,
      seed,
      startWallTimeMs,
      loadavgBefore,
      loadavgAfter: os.loadavg(),
      runtimeCaps: DEFAULT_RUNTIME_CAPS,
    });
  }

  async function cleanup() {
    if (gateway) await gateway.stop().catch(() => {});
    if (!keepTemp) rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    mods,
    gateway,
    tempDir,
    stateDir,
    statePath,
    sourceManifestPath,
    loadedManifest,
    bootTiming,
    loadavgBefore,
    collectMetadata,
    cleanup,
  };
}

export async function runColdWarmScenario(options = {}) {
  const startWallTimeMs = options.startWallTimeMs ?? DEFAULT_START_WALL_TIME_MS;
  const seed = options.seed ?? DEFAULT_RNG_SEED;
  const coldSeed = await prepareSeedArchive({ ...options, startWallTimeMs });
  const warmSeed = await prepareSeedArchive({ ...options, startWallTimeMs });
  try {
    const coldClock = createStepClock({ startWallTimeMs });
    const coldHandle = await openIsolatedGateway({
      ...options,
      clock: coldClock,
      existingSeed: coldSeed,
      measureBoot: true,
    });
    const coldHealth = coldHandle.gateway.getHealth();
    const coldBoot = coldHandle.bootTiming;
    await coldHandle.cleanup();

    const warmClock = createStepClock({ startWallTimeMs });
    const warmHandle = await openIsolatedGateway({
      ...options,
      clock: warmClock,
      existingSeed: warmSeed,
      measureBoot: true,
    });
    const warmHealth = warmHandle.gateway.getHealth();
    const warmBoot = warmHandle.bootTiming;
    const metadata = await warmHandle.collectMetadata({ seed, startWallTimeMs });
    await warmHandle.cleanup();

    if (!coldHealth.ok || coldHealth.fatal !== null) {
      throw new Error(`Cold boot health failed: ${JSON.stringify(coldHealth)}`);
    }
    if (!warmHealth.ok || warmHealth.fatal !== null) {
      throw new Error(`Warm boot health failed: ${JSON.stringify(warmHealth)}`);
    }

    return {
      scenario: 'cold-warm',
      pid: process.pid,
      coldStart: coldBoot,
      warmStart: warmBoot,
      summary: {
        coldStartMs: coldBoot.durationMs,
        warmStartMs: warmBoot.durationMs,
        coldCpuMs: coldBoot.cpu.totalMs,
        warmCpuMs: warmBoot.cpu.totalMs,
      },
      invariants: {
        coldOk: coldHealth.ok,
        warmOk: warmHealth.ok,
        coldFatal: coldHealth.fatal,
        warmFatal: warmHealth.fatal,
      },
      metadata,
    };
  } finally {
    if (!options.keepTemp) {
      rmSync(coldSeed.tempDir, { recursive: true, force: true });
      rmSync(warmSeed.tempDir, { recursive: true, force: true });
    }
  }
}

export async function runOnlineScenario(options = {}) {
  const workload = options.workload ?? 'rest';
  const warmupRounds = options.warmup ?? 30;
  const measuredRounds = options.rounds ?? 300;
  const seed = options.seed ?? DEFAULT_RNG_SEED;
  const startWallTimeMs = options.startWallTimeMs ?? DEFAULT_START_WALL_TIME_MS;
  const clock = createStepClock({ startWallTimeMs });

  const handle = await openIsolatedGateway({
    ...options,
    clock,
    measureBoot: true,
  });

  try {
    const { gateway } = handle;
    for (let w = 1; w <= warmupRounds; w++) {
      clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
      await gateway.tick();
    }

    const schedule = buildWorkloadSchedule({
      workload,
      totalRounds: measuredRounds,
      seed,
      sessionId: options.boundSessionId ?? null,
    });
    const healthBefore = gateway.getHealth();
    const startSimSec = healthBefore.simulatedSeconds;
    const startWallMs = healthBefore.wallTimeMs;
    const memBefore = snapshotMemory();
    let peakRssBytes = memBefore.rssBytes;
    let peakHeapUsedBytes = memBefore.heapUsedBytes;
    const loopDelay = createEventLoopMonitor();
    const submittedActions = [];
    const tickDurationMs = new Array(measuredRounds);
    let failures = 0;

    const cpuBefore = process.cpuUsage();
    loopDelay.enable();
    for (let round = 1; round <= measuredRounds; round++) {
      const roundActions = schedule.actionsByRound.get(round);
      if (roundActions) {
        const expectedEffectiveAt = startSimSec + round * 60;
        for (const action of roundActions) {
          const receipt = gateway.submitAction(action);
          if (receipt.statusCode !== 202 || receipt.body?.status !== 'queued') {
            throw new Error(`Action ${action.id} failed to enqueue at round ${round}: ${JSON.stringify(receipt)}`);
          }
          if (receipt.body.effectiveAt !== expectedEffectiveAt) {
            throw new Error(
              `Action ${action.id} effectiveAt mismatch at round ${round}: got ${receipt.body.effectiveAt}, expected ${expectedEffectiveAt}`,
            );
          }
          submittedActions.push({ id: action.id, expectedEffectiveAt, round });
        }
      }

      clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
      const t0 = performance.now();
      await gateway.tick();
      const elapsedMs = performance.now() - t0;
      tickDurationMs[round - 1] = elapsedMs;

      const curMem = process.memoryUsage();
      if (curMem.rss > peakRssBytes) peakRssBytes = curMem.rss;
      if (curMem.heapUsed > peakHeapUsedBytes) peakHeapUsedBytes = curMem.heapUsed;
    }
    loopDelay.disable();
    const cpu = cpuDeltaMs(process.cpuUsage(cpuBefore));
    const memAfter = snapshotMemory();
    const healthAfter = gateway.getHealth();

    if (!healthAfter.ok || healthAfter.fatal !== null || (healthAfter.heartbeat?.consecutiveFailures ?? 0) > 0) {
      failures += 1;
    }

    const deltaSimulatedSeconds = healthAfter.simulatedSeconds - startSimSec;
    const deltaWallTimeMs = healthAfter.wallTimeMs - startWallMs;
    const expectedDeltaSimSec = measuredRounds * 60;
    const expectedDeltaWallMs = measuredRounds * DEFAULT_HEARTBEAT_INTERVAL_MS;

    let appliedCount = 0;
    const nonApplied = [];
    for (const item of submittedActions) {
      const record = gateway.getReceipt(item.id);
      if (record?.status === 'applied') {
        appliedCount += 1;
      } else {
        nonApplied.push({ id: item.id, status: record?.status ?? 'missing', expectedEffectiveAt: item.expectedEffectiveAt });
      }
    }

    if (deltaSimulatedSeconds !== expectedDeltaSimSec) {
      throw new Error(`Simulated clock mismatch: delta=${deltaSimulatedSeconds}, expected=${expectedDeltaSimSec}`);
    }
    if (deltaWallTimeMs !== expectedDeltaWallMs) {
      throw new Error(`Wall clock mismatch: delta=${deltaWallTimeMs}, expected=${expectedDeltaWallMs}`);
    }
    if (nonApplied.length > 0) {
      throw new Error(`Some scheduled actions did not settle as applied: ${JSON.stringify(nonApplied.slice(0, 5))}`);
    }
    if (failures > 0) {
      throw new Error(`Gateway health not ok after online scenario: ${JSON.stringify(healthAfter)}`);
    }

    const tickStats = summarizeSamples(tickDurationMs);
    const metadata = await handle.collectMetadata({ seed, startWallTimeMs });

    return {
      scenario: workload === 'daily' ? 'online-daily' : 'online-rest',
      workload,
      pid: process.pid,
      warmupRounds,
      measuredRounds,
      bootTiming: handle.bootTiming,
      rawSamples: {
        tickDurationMs,
      },
      summary: {
        ...tickStats,
        cpuTotalMs: cpu.totalMs,
        cpuUserMs: cpu.userMs,
        cpuSystemMs: cpu.systemMs,
        cpuPerRoundMs: measuredRounds > 0 ? cpu.totalMs / measuredRounds : null,
      },
      memory: {
        rssScope: 'process-wide',
        before: memBefore,
        after: memAfter,
        peakRssBytes,
        peakHeapUsedBytes,
      },
      eventLoopDelay: loopDelay.summary(),
      invariants: {
        deltaSimulatedSeconds,
        expectedDeltaSimSec,
        deltaWallTimeMs,
        expectedDeltaWallMs,
        scheduledActions: submittedActions.length,
        appliedActions: appliedCount,
        nonAppliedCount: nonApplied.length,
        failures,
        healthOk: healthAfter.ok,
        fatal: healthAfter.fatal,
        consecutiveFailures: healthAfter.heartbeat?.consecutiveFailures ?? 0,
      },
      metadata,
    };
  } finally {
    await handle.cleanup();
  }
}

export async function runCatchUpScenario(options = {}) {
  const catchUpRounds = options.catchUpRounds ?? 720;
  const startWallTimeMs = options.startWallTimeMs ?? DEFAULT_START_WALL_TIME_MS;
  const seed = options.seed ?? DEFAULT_RNG_SEED;
  const catchUpMinutes = options.catchUpMinutes ?? catchUpRounds;
  const existingSeed = options.existingSeed ?? null;
  const ownedSeed = existingSeed ? null : await prepareSeedArchive({
    ...options,
    startWallTimeMs,
    catchUpMinutes,
  });
  const seedToUse = existingSeed ?? ownedSeed;
  const targetWallTimeMs = seedToUse.startWallTimeMs + catchUpRounds * DEFAULT_HEARTBEAT_INTERVAL_MS;
  const clock = createStepClock({ startWallTimeMs: targetWallTimeMs });

  let handle = null;
  try {
    handle = await openIsolatedGateway({
      ...options,
      catchUpMinutes,
      clock,
      existingSeed: seedToUse,
      measureBoot: true,
    });
    const health = handle.gateway.getHealth();
    const persisted = JSON.parse(readFileSync(handle.statePath, 'utf8'));
    const expectedCaughtUpSeconds = catchUpRounds * 60;
    const caughtUpSeconds = persisted.startup?.caughtUpSeconds ?? null;
    const catchUpError = persisted.startup?.catchUpError ?? null;
    const hasResidualRecovery = Object.hasOwn(persisted, 'recovery') && persisted.recovery !== undefined;

    if (caughtUpSeconds !== expectedCaughtUpSeconds) {
      throw new Error(`Catch-up seconds mismatch: got ${String(caughtUpSeconds)}, expected ${expectedCaughtUpSeconds}`);
    }
    if (catchUpError !== null) {
      throw new Error(`Catch-up reported error: ${String(catchUpError)}`);
    }
    if (hasResidualRecovery) {
      throw new Error(`Catch-up left residual recovery budget: ${JSON.stringify(persisted.recovery)}`);
    }
    if (persisted.active !== true || health.dormant !== false || !health.ok || health.fatal !== null) {
      throw new Error(`Catch-up post-health invalid: active=${persisted.active}, dormant=${health.dormant}, ok=${health.ok}, fatal=${health.fatal}`);
    }
    if (health.simulatedSeconds !== expectedCaughtUpSeconds || health.wallTimeMs !== targetWallTimeMs) {
      throw new Error(
        `Catch-up final clock mismatch: sim=${health.simulatedSeconds} (exp ${expectedCaughtUpSeconds}), wall=${health.wallTimeMs} (exp ${targetWallTimeMs})`,
      );
    }

    const metadata = await handle.collectMetadata({ seed, startWallTimeMs: seedToUse.startWallTimeMs });

    return {
      scenario: catchUpRounds === 720 ? 'catchup-720' : `catchup-${catchUpRounds}`,
      pid: process.pid,
      catchUpRounds,
      bootTiming: handle.bootTiming,
      summary: {
        durationMs: handle.bootTiming.durationMs,
        msPerRound: catchUpRounds > 0 ? handle.bootTiming.durationMs / catchUpRounds : null,
        cpuTotalMs: handle.bootTiming.cpu.totalMs,
        cpuPerRoundMs: catchUpRounds > 0 ? handle.bootTiming.cpu.totalMs / catchUpRounds : null,
      },
      memory: {
        rssScope: 'process-wide',
        before: handle.bootTiming.memBefore,
        after: handle.bootTiming.memAfter,
      },
      eventLoopDelay: handle.bootTiming.eventLoopDelay,
      invariants: {
        caughtUpSeconds,
        expectedCaughtUpSeconds,
        catchUpError,
        hasResidualRecovery,
        active: persisted.active,
        dormant: health.dormant,
        healthOk: health.ok,
        fatal: health.fatal,
        finalSimulatedSeconds: health.simulatedSeconds,
        finalWallTimeMs: health.wallTimeMs,
      },
      metadata,
    };
  } finally {
    if (handle) await handle.cleanup();
    if (ownedSeed && !options.keepTemp) {
      rmSync(ownedSeed.tempDir, { recursive: true, force: true });
    }
  }
}

export async function runSingleBodyCoalesceScenario(options = {}) {
  const startWallTimeMs = options.startWallTimeMs ?? DEFAULT_START_WALL_TIME_MS;
  const seed = options.seed ?? DEFAULT_RNG_SEED;
  const concurrentCalls = options.concurrentCalls ?? 3;
  const clock = createStepClock({ startWallTimeMs });
  const handle = await openIsolatedGateway({ ...options, clock });
  try {
    const { gateway } = handle;
    const before = gateway.getHealth();
    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    const promises = Array.from({ length: concurrentCalls }, () => gateway.tick());
    const t0 = performance.now();
    await Promise.all(promises);
    const durationMs = performance.now() - t0;
    const after = gateway.getHealth();
    const deltaSimulatedSeconds = after.simulatedSeconds - before.simulatedSeconds;
    const deltaWallTimeMs = after.wallTimeMs - before.wallTimeMs;
    if (deltaSimulatedSeconds !== 60 || deltaWallTimeMs !== DEFAULT_HEARTBEAT_INTERVAL_MS || !after.ok || after.fatal !== null) {
      throw new Error(
        `Single-body coalesce invariant failed: sim+=${deltaSimulatedSeconds}, wall+=${deltaWallTimeMs}, ok=${after.ok}, fatal=${after.fatal}`,
      );
    }
    const metadata = await handle.collectMetadata({ seed, startWallTimeMs });
    return {
      scenario: 'single-body-coalesce',
      pid: process.pid,
      summary: {
        concurrentCalls,
        durationMs,
        coalesced: true,
      },
      invariants: {
        concurrentCalls,
        deltaSimulatedSeconds,
        deltaWallTimeMs,
        healthOk: after.ok,
        fatal: after.fatal,
        note: 'Single-body concurrent tick() coalesces onto one round; does not substitute for multi-body concurrency (see dsh-qz2.9).',
      },
      metadata,
    };
  } finally {
    await handle.cleanup();
  }
}
