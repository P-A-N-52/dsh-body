import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch, makeTempDir } from '../test-support/harness.mjs';
import { createStepClock, DEFAULT_START_WALL_TIME_MS } from '../tools/perf/clock-rng.mjs';
import { openIsolatedGateway } from '../tools/perf/harness.mjs';
import {
  aggregateStageRecords,
  detectDiagnosticCapabilities,
  runFullGatewayProfile,
  TEN_STAGE_KEYS,
} from '../tools/perf/profiler.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PROFILE_CLI = join(REPO_ROOT, 'tools/perf-profile.mjs');

test('detectDiagnosticCapabilities reports runtime diagnostic booleans cleanly', async () => {
  const caps = await detectDiagnosticCapabilities();
  assert.equal(caps.nodeVersion, process.version);
  assert.equal(caps.v8Version, process.versions.v8);
  assert.equal(caps.hrtimeBigint, true);
  assert.equal(caps.processCpuUsage, true);
  assert.equal(typeof caps.threadCpuUsage, 'boolean');
  assert.equal(typeof caps.inspectorPromises, 'boolean');
});

test('full-gateway online profile captures all 10 non-overlapping stages, bytes, modules, and correlation IDs', async () => {
  const result = await runFullGatewayProfile({
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    scenario: 'online-rest',
    rounds: 4,
    warmup: 1,
    perModule: true,
    measureMessageBytes: true,
    trackGcHeap: true,
    bodyId: 'prof-test-body',
  });
  assert.equal(result.tier, 'full-gateway');
  assert.equal(result.isPureOrganCompute, false);
  const agg = result.stageAggregate;
  assert.equal(agg.roundCount, 4);
  assert.equal(agg.quantilesNonAdditive, true);
  assert.equal(agg.cpuScopesNonAdditive, true);
  for (const key of TEN_STAGE_KEYS) {
    assert.ok(agg.stages[key], `missing stage ${key}`);
    assert.equal(agg.stages[key].count, 4);
    assert.ok(agg.stages[key].mean >= 0, `negative stage ${key}`);
  }
  const sumMeans = TEN_STAGE_KEYS.reduce((s, k) => s + agg.stages[k].mean, 0) + agg.workerSpawnMs.mean;
  assert.ok(Math.abs(sumMeans + agg.unaccountedMs.mean - agg.totalRoundMs.mean) < 1e-6);

  assert.equal(result.sampleCorrelations.length, 4);
  for (const corr of result.sampleCorrelations) {
    assert.equal(corr.bodyId, 'prof-test-body');
    assert.equal(corr.workerGeneration, 1);
    assert.ok(Number.isInteger(corr.workerThreadId));
    assert.ok(Number.isInteger(corr.requestSeq) && corr.requestSeq >= 1);
    assert.equal(corr.attempts, 0);
    assert.equal(corr.attemptNumber, 1);
    assert.equal(corr.preCommitExecuted, true);
  }
  assert.ok(agg.messages.inboundBytes.mean > 0);
  assert.ok(agg.messages.outboundBytes.mean > 0);
  assert.equal(agg.messages.labelMessageCount.mean, 49);
  assert.ok(agg.moduleHotspots.length === 49);
  const firstMod = agg.moduleHotspots[0];
  assert.ok(firstMod.meanTotalMs >= 0);
  assert.ok(firstMod.meanAdvanceExclWriteMs >= 0);
  assert.ok(firstMod.meanWriteMs >= 0);
  assert.ok(firstMod.meanWrapperMs >= 0);
  assert.ok(result.mainHeap.usedHeapSizeBytes > 0);
});

test('retry correlation tracks attempts and incremented workerGeneration after worker failure', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const flagFile = join(dir, 'failed-once.flag');
  const stageRecords = [];
  const telemetry = {
    stages: true,
    onStage: (rec) => stageRecords.push(rec),
  };
  const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
  const { gateway } = await launch(t, {
    gatewayOptions: {
      bodyId: 'retry-body',
      now: clock.now,
      telemetry,
    },
    modules: {
      'flaky.mjs': `
        import { existsSync, writeFileSync } from 'node:fs';
        export const id = 'flaky';
        export const fields = { count: { unit: '1', mode: 'absolute' } };
        export const initialState = { count: 0 };
        export function heartbeat(io) {
          if (!existsSync(${JSON.stringify(flagFile)})) {
            writeFileSync(${JSON.stringify(flagFile)}, '1');
            throw new Error('intentional first failure');
          }
          io.write({ count: (io.read('flaky')?.count ?? 0) + 1 });
        }
      `,
    },
  });

  clock.advance(60_000);
  const first = await gateway.tick();
  assert.equal(first.failed, true);
  assert.equal(stageRecords.length, 0);

  const second = await gateway.tick();
  assert.equal(second.failed, false);
  assert.equal(stageRecords.length, 1);
  assert.equal(stageRecords[0].attempts, 1);
  assert.equal(stageRecords[0].attemptNumber, 2);
  assert.equal(stageRecords[0].preCommitExecuted, false);
  assert.ok(stageRecords[0].workerGeneration >= 2);
  assert.equal(stageRecords[0].bodyId, 'retry-body');
});

test('catch-up profile separates in-memory rounds from unified final commit and log', async () => {
  const result = await runFullGatewayProfile({
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    scenario: 'catchup-720',
    catchUpRounds: 5,
    trackGcHeap: true,
  });
  assert.equal(result.stageAggregate.roundCount, 5);
  assert.equal(result.stageAggregate.stages.finalCommitMs.mean, 0);
  assert.equal(result.stageAggregate.stages.notifySubscribersMs.mean, 0);
  const phases = new Set(result.lifecyclePhases.map((p) => p.phase));
  assert.ok(phases.has('catchUpInMemoryLoop'));
  assert.ok(phases.has('finalUnifiedCommit'));
  assert.ok(phases.has('finalUnifiedLog'));
});

test('omitting telemetry produces zero _trace or telemetry keys in state/health/checkpoint', async (t) => {
  const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
  const handle = await openIsolatedGateway({
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    clock,
  });
  t.after(() => handle.cleanup());
  clock.advance(60_000);
  await handle.gateway.tick();
  const stateJson = JSON.stringify(handle.gateway.getState());
  const healthJson = JSON.stringify(handle.gateway.getHealth());
  const diskJson = readFileSync(handle.statePath, 'utf8');
  for (const text of [stateJson, healthJson, diskJson]) {
    assert.equal(text.includes('_trace'), false);
    assert.equal(text.includes('telemetry'), false);
  }
});

test('perf-profile CLI executes all 3 separated tiers cleanly', (t) => {
  const outDir = makeTempDir();
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const outFile = join(outDir, 'profile.json');
  const stdout = execFileSync(process.execPath, [
    PROFILE_CLI,
    '--scenario', 'online-rest',
    '--tier', 'all',
    '--rounds', '5',
    '--warmup', '1',
    '--per-module',
    '--message-bytes',
    '--gc-heap',
    '--out', outFile,
  ], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
  const brief = JSON.parse(stdout);
  assert.equal(brief.tier, 'all');
  const full = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(full.tiers.fullGateway.stageAggregate.roundCount, 5);
  assert.equal(full.tiers.manifestReplay.isPureOrganCompute, false);
  assert.equal(full.tiers.pureWorker.isPureOrganCompute, false);
  assert.ok(full.tiers.pureWorker.moduleHotspots.length === 49);
});
