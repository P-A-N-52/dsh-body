import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copyManifest, checkpoint as makeV2Checkpoint, makeTempDir } from '../test-support/harness.mjs';
import { createSeededRng, createStepClock, DEFAULT_START_WALL_TIME_MS } from '../tools/perf/clock-rng.mjs';
import {
  openIsolatedGateway,
  runCatchUpScenario,
  runOnlineScenario,
  runSingleBodyCoalesceScenario,
} from '../tools/perf/harness.mjs';
import { inspectStorageMedium } from '../tools/perf/metadata.mjs';
import { percentile, summarizeAA, summarizeAB, summarizeSamples } from '../tools/perf/stats.mjs';
import { buildWorkloadSchedule } from '../tools/perf/workloads.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BENCHMARK_CLI = join(REPO_ROOT, 'tools/perf-benchmark.mjs');

test('createStepClock rejects epoch zero by default, blocks backward jumps, and steps forward', () => {
  assert.throws(() => createStepClock({ startWallTimeMs: 0 }), /stalls wall clock/);
  const zeroAllowed = createStepClock({ startWallTimeMs: 0, allowEpochZero: true });
  assert.equal(zeroAllowed.now(), 0);

  const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS, stepMs: 60_000 });
  assert.equal(clock.now(), DEFAULT_START_WALL_TIME_MS);
  assert.equal(clock.advance(), DEFAULT_START_WALL_TIME_MS + 60_000);
  assert.equal(clock.current(), DEFAULT_START_WALL_TIME_MS + 60_000);
  assert.throws(() => clock.set(DEFAULT_START_WALL_TIME_MS), /backwards/);
  assert.equal(clock.set(DEFAULT_START_WALL_TIME_MS + 120_000), DEFAULT_START_WALL_TIME_MS + 120_000);
});

test('createSeededRng and buildWorkloadSchedule are deterministic', () => {
  const rngA = createSeededRng(12345);
  const rngB = createSeededRng(12345);
  const seqA = Array.from({ length: 5 }, () => rngA.next());
  const seqB = Array.from({ length: 5 }, () => rngB.next());
  assert.deepEqual(seqA, seqB);

  const dailyA = buildWorkloadSchedule({ workload: 'daily', totalRounds: 1440, seed: 42 });
  const dailyB = buildWorkloadSchedule({ workload: 'daily', totalRounds: 1440, seed: 42 });
  assert.equal(dailyA.totalScheduledActions, dailyB.totalScheduledActions);
  assert.ok(dailyA.totalScheduledActions >= 10);
  assert.deepEqual([...dailyA.actionsByRound.entries()], [...dailyB.actionsByRound.entries()]);
});

test('stats helpers compute quantiles, A/A noise band, and alternating A/B comparison', () => {
  assert.equal(percentile([10, 20, 30, 40], 0.5), 25);
  const summary = summarizeSamples([30, 10, 20, 40]);
  assert.equal(summary.count, 4);
  assert.equal(summary.min, 10);
  assert.equal(summary.max, 40);
  assert.equal(summary.mean, 25);

  const aa = summarizeAA([
    { order: 'A1,A2', first: { p50: 100, p95: 200, p99: 300, mean: 110 }, second: { p50: 102, p95: 196, p99: 306, mean: 112 } },
    { order: 'A2,A1', first: { p50: 100, p95: 200, p99: 300, mean: 110 }, second: { p50: 99, p95: 202, p99: 294, mean: 109 } },
  ]);
  assert.equal(aa.pairCount, 2);
  assert.deepEqual(aa.orders, ['A1,A2', 'A2,A1']);
  assert.equal(aa.metrics.p50.maxAbsDeltaPct, 2);

  const ab = summarizeAB([
    { order: 'A,B', baseline: { p50: 100, mean: 100 }, candidate: { p50: 88, mean: 88 } },
    { order: 'B,A', baseline: { p50: 100, mean: 100 }, candidate: { p50: 90, mean: 90 } },
  ], { noiseBandPctByMetric: { p50: 2, mean: 2 }, metricKeys: ['p50', 'mean'] });
  assert.equal(ab.metrics.p50.allFaster, true);
  assert.equal(ab.metrics.p50.meaningfulImprovement, true);
  assert.equal(ab.metrics.p50.thresholdPct, 5);
});

test('openIsolatedGateway isolates legacyStatePath next to manifest and collects metadata', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const copiedManifest = copyManifest(dir, join(REPO_ROOT, 'body-modules.json'));
  const sentinelPath = join(dir, 'body-state.json');
  writeFileSync(sentinelPath, JSON.stringify({
    ...makeV2Checkpoint({ wallTimeMs: DEFAULT_START_WALL_TIME_MS, simulatedSeconds: 99999 }),
    active: true,
  }));
  assert.equal(existsSync(sentinelPath), true);

  const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
  const handle = await openIsolatedGateway({
    repoRoot: REPO_ROOT,
    manifestPath: copiedManifest,
    checkpointMode: 'v2',
    clock,
    timezoneOffsetMin: 480,
    catchUpMinutes: 10,
  });
  t.after(() => handle.cleanup());

  assert.equal(handle.gateway.getHealth().simulatedSeconds, 0);
  const meta = await handle.collectMetadata({ seed: 20261226, startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
  assert.ok(meta.git.head);
  assert.ok(meta.assembly.partCount >= 49);
  assert.ok(meta.parameters.parameterFileCount > 0);
  assert.ok(meta.parameters.parameterFilesDigest);
  assert.equal(meta.timezone.profileTimezoneOffsetMin, 480);
  assert.equal(meta.timezone.effectiveProfileTimezoneOffsetMin, 480);
  assert.equal(meta.capacities.maxPendingActions, 1000);
  assert.equal(meta.runtime.nodeVersion, process.version);
  assert.equal(meta.runtime.v8Version, process.versions.v8);
  assert.equal(meta.reproducibility.legacyStatePathIsolated, true);
  assert.ok(inspectStorageMedium(dir).fstype !== undefined);
});

test('v3 online scenario advances sim/wall clocks and settles pre-enqueued actions in target round', async () => {
  const result = await runOnlineScenario({
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    workload: 'daily',
    warmup: 1,
    rounds: 15,
    seed: 20261226,
    timezoneOffsetMin: 0,
  });
  assert.equal(result.rawSamples.tickDurationMs.length, 15);
  assert.equal(result.invariants.deltaSimulatedSeconds, 15 * 60);
  assert.equal(result.invariants.deltaWallTimeMs, 15 * 60_000);
  assert.equal(result.invariants.scheduledActions, 1);
  assert.equal(result.invariants.appliedActions, 1);
  assert.equal(result.invariants.healthOk, true);
  assert.equal(result.memory.rssScope, 'process-wide');
  assert.equal(result.metadata.assembly.checkpointVersion, 3);
  assert.equal(result.metadata.assembly.sourceKind, 'v3-checkpoint');
  assert.ok(result.metadata.parameters.parameterFileCount > 0);
});

test('catch-up scenario and single-body coalesce scenario enforce exact invariants', async () => {
  const catchUp = await runCatchUpScenario({
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    catchUpRounds: 5,
    catchUpMinutes: 5,
    timezoneOffsetMin: 0,
  });
  assert.equal(catchUp.invariants.caughtUpSeconds, 300);
  assert.equal(catchUp.invariants.catchUpError, null);
  assert.equal(catchUp.invariants.hasResidualRecovery, false);
  assert.equal(catchUp.invariants.active, true);
  assert.equal(catchUp.invariants.dormant, false);

  const coalesce = await runSingleBodyCoalesceScenario({
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    concurrentCalls: 3,
  });
  assert.equal(coalesce.invariants.coalesced ?? coalesce.summary.coalesced, true);
  assert.equal(coalesce.invariants.deltaSimulatedSeconds, 60);
  assert.equal(coalesce.invariants.deltaWallTimeMs, 60_000);
});

test('perf-benchmark CLI runs multi-process A/A mode with independent PIDs and raw JSON output', (t) => {
  const outDir = makeTempDir();
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, 'aa.json');

  const stdout = execFileSync(process.execPath, [
    BENCHMARK_CLI,
    '--scenario', 'online-rest',
    '--mode', 'aa',
    '--rounds', '5',
    '--warmup', '1',
    '--repeats', '2',
    '--out', outFile,
  ], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });

  const brief = JSON.parse(stdout);
  assert.equal(brief.mode, 'aa');
  const full = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(full.runs.length, 4);
  assert.equal(new Set(full.runs.map((run) => run.pid)).size, 4);
  assert.deepEqual(full.aaNoise.orders, ['A1,A2', 'A2,A1']);
  assert.equal(full.runs[0].rawSamples.tickDurationMs.length, 5);
  assert.match(full.rerunCommand, /node tools\/perf-benchmark\.mjs/);
  assert.equal(full.decisionEligibility.onlineMin300x3, false);
  assert.equal(full.decisionEligibility.p99DecisionMin3000PerGroup, false);
});
