import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeTempDir } from '../test-support/harness.mjs';
import {
  assertAllowedBenchmarkDir,
  runBacklogAndQueriesScenario,
  runLogRotationScenario,
  runMultiBodyScenario,
  runRealTimeIdleScenario,
  runResourceReleaseScenario,
} from '../tools/perf/scale.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCALE_CLI = join(REPO_ROOT, 'tools/perf-scale.mjs');

test('assertAllowedBenchmarkDir blocks ~/.openclaw and repo root', () => {
  assert.throws(() => assertAllowedBenchmarkDir(join(os.homedir(), '.openclaw', 'dsh-body')), /openclaw/i);
  assert.throws(() => assertAllowedBenchmarkDir(join(REPO_ROOT, 'tmp-bench')), /repository root/i);
  const ok = assertAllowedBenchmarkDir('/tmp/dsh-body');
  assert.ok(ok.storage.fstype !== undefined);
});

test('multi-body sync and staggered scenarios report perBody, slowestBody, throughput, post-GC heap, and process RSS', async () => {
  for (const scheduleMode of ['sync', 'staggered']) {
    const res = await runMultiBodyScenario({
      repoRoot: REPO_ROOT,
      bodyCount: 2,
      scheduleMode,
      staggerMs: 2,
      warmup: 1,
      rounds: 4,
    });
    assert.equal(res.perBody.length, 2);
    assert.ok(res.slowestBody.byP95.bodyId);
    assert.ok(res.overallThroughput.ticksPerSecond > 0);
    assert.equal(res.processRss.rssScope, 'process-wide');
    assert.ok(res.perBody[0].io.checkpoint.count >= 4);
    assert.ok(res.perBody[0].workerMemory.postGcLiveHeapBytes > 0);
  }
});

test('backlog-queries scenario serves concurrent RPC and HTTP reads without errors', async () => {
  const res = await runBacklogAndQueriesScenario({
    repoRoot: REPO_ROOT,
    backlogActions: 40,
    rounds: 4,
  });
  assert.equal(res.totalQueryErrors, 0);
  assert.ok(res.queries['overview-rpc'].p95 >= 0);
  assert.ok(res.queries['/graph'].p95 >= 0);
  assert.ok(res.backlog.retainedActionListReturned >= 30);
});

test('log-rotation scenario crosses 3 rotations and separates rotation peaks', async () => {
  const res = await runLogRotationScenario({
    repoRoot: REPO_ROOT,
    maxStateHistory: 10,
    rotationsTarget: 3,
  });
  assert.ok(res.rotationTicks.count >= 3);
  assert.ok(res.rotationTicks.peakRotateIoMs >= 0);
  assert.ok(res.nonRotationTicks.count > 0);
  assert.equal(res.memory.rssScope, 'process-wide');
});

test('idle-realtime measures real wall clock without simulated ticks', async () => {
  const res = await runRealTimeIdleScenario({
    repoRoot: REPO_ROOT,
    idleSeconds: 0.3,
  });
  assert.ok(res.elapsedWallMs >= 250);
  assert.equal(res.simulatedSecondsDelta, 0);
});

test('resource-release verifies lock, Worker, server, and listener cleanup across reload and stop', async () => {
  const res = await runResourceReleaseScenario({ repoRoot: REPO_ROOT });
  assert.equal(res.passed, true, JSON.stringify(res));
  assert.equal(res.lockBlockedWhileRunning, true);
  assert.equal(res.reloaded, true);
  assert.equal(res.lockReleasedAfterStop, true);
  assert.equal(res.postStopEvents, 0);
});

test('perf-scale CLI runs resource-release cleanly', (t) => {
  const outDir = makeTempDir();
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const outFile = join(outDir, 'scale.json');
  execFileSync(process.execPath, [
    SCALE_CLI,
    '--scenario', 'resource-release',
    '--media', 'tmpfs',
    '--out', outFile,
  ], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
  const parsed = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(parsed.results.tmpfs.resourceRelease.passed, true);
});
