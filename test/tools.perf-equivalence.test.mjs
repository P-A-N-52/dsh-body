import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeTempDir } from '../test-support/harness.mjs';
import {
  compareTrajectories,
  injectSyntheticDiff,
  normalizeTrajectoryForComparison,
  recordGatewayTrajectory,
} from '../tools/perf/equivalence.mjs';
import { runRecoverySuite } from '../tools/perf/recovery-suite.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EQ_CLI = join(REPO_ROOT, 'tools/perf-equivalence.mjs');

test('UUID first-appearance normalization maps random UUIDs while preserving model timestamps', () => {
  const mk = (uuid) => ({
    conservationOk: true,
    rounds: [{
      round: 1,
      phase: 'online',
      snapshot: { simulatedSeconds: 60, wallTimeMs: 1700000060000, parts: { a: { v: 0 } } },
      retiredParts: {},
      actions: { list: { entries: [] }, queue: { pendingActionIds: [], activeBatchActionIds: [] } },
      artifacts: { mode: 'online', batchId: 60, targetSimulatedSeconds: 60, targetWallTimeMs: 1700000060000, actionIds: [], adds: [], transfers: [], publishedParts: {}, observedReads: null, notifications: [{ id: uuid, mode: 'context', sessionId: 's', text: 'hi', createdAtWallTimeMs: 1700000060000 }] },
      notifications: { pending: [{ id: uuid, mode: 'context', sessionId: 's', text: 'hi', createdAtWallTimeMs: 1700000060000 }], settled: [] },
      graph: {},
      stateHistory: { entries: [] },
      notificationHistory: { entries: [{ id: uuid, status: 'queued', ackedAtWallTimeMs: null }] },
    }],
  });
  const a = mk('11111111-1111-4111-8111-111111111111');
  const b = mk('22222222-2222-4222-8222-222222222222');
  const normA = normalizeTrajectoryForComparison(a);
  assert.equal(normA.rounds[0].notifications.pending[0].id, 'notif#1');
  assert.equal(normA.rounds[0].notificationHistory.entries[0].id, 'notif#1');
  assert.equal(normA.rounds[0].snapshot.wallTimeMs, 1700000060000);
  const cmp = compareTrajectories(a, b);
  assert.equal(cmp.equal, true);
  assert.equal(cmp.diffCount, 0);
});

test('compareTrajectories distinguishes missing vs null vs 0 and enforces field tolerances strictly', () => {
  const base = {
    conservationOk: true,
    rounds: [{
      round: 1,
      phase: 'online',
      snapshot: { simulatedSeconds: 60, wallTimeMs: 1000, parts: { climate: { airTemperatureC: 25, lightLux: null } } },
      retiredParts: {},
      actions: {},
      artifacts: {},
      notifications: {},
      graph: {},
      stateHistory: {},
      notificationHistory: {},
    }],
  };

  const deleted = injectSyntheticDiff(base, { round: 1, surface: 'snapshot', path: ['parts', 'climate', 'lightLux'], kind: 'delete-key' });
  const d1 = compareTrajectories(base, deleted);
  assert.equal(d1.equal, false);
  assert.equal(d1.firstDiff.round, 1);
  assert.equal(d1.firstDiff.kind, 'missing-in-candidate');
  assert.equal(d1.firstDiff.before, null);
  assert.equal(d1.firstDiff.after, '<missing>');

  const nullToZero = injectSyntheticDiff(base, { round: 1, surface: 'snapshot', path: ['parts', 'climate', 'lightLux'], kind: 'null-to-zero' });
  const d2 = compareTrajectories(base, nullToZero);
  assert.equal(d2.equal, false);
  assert.equal(d2.firstDiff.kind, 'null-mismatch');
  assert.equal(d2.firstDiff.before, null);
  assert.equal(d2.firstDiff.after, 0);

  const nudged = injectSyntheticDiff(base, { round: 1, surface: 'snapshot', path: ['parts', 'climate', 'airTemperatureC'], kind: 'value', value: 25.005 });
  assert.equal(compareTrajectories(base, nudged).equal, false);
  const tolerated = compareTrajectories(base, nudged, {
    fieldTolerances: { 'snapshot.parts.climate.airTemperatureC': 0.01 },
  });
  assert.equal(tolerated.equal, true);
  assert.deepEqual(tolerated.tolerancesUsed, ['snapshot.parts.climate.airTemperatureC']);
});

test('same-version A/A trajectory recording yields zero domain diffs across full Gateway surfaces', async () => {
  const opts = {
    repoRoot: REPO_ROOT,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    workload: 'daily',
    rounds: 12,
    includeCatchUp: true,
    catchUpRounds: 3,
  };
  const a = await recordGatewayTrajectory(opts);
  const b = await recordGatewayTrajectory(opts);
  const cmp = compareTrajectories(a, b);
  assert.equal(cmp.equal, true, JSON.stringify(cmp.firstDiff));
  assert.equal(cmp.conservationOk, true);
  assert.equal(cmp.roundFingerprintsMatch, true);
});

test('recovery suite passes all 6 fault/recovery scenarios and discloses power-loss caveat', async () => {
  const res = await runRecoverySuite({ repoRoot: REPO_ROOT });
  assert.equal(res.durabilityScope.processTerminationRecoveryTested, true);
  assert.equal(res.durabilityScope.physicalPowerLossDurabilityTested, false);
  assert.match(res.durabilityScope.caveat, /fsync/i);
  assert.equal(res.scenarios.length, 6);
  for (const scenario of res.scenarios) {
    assert.equal(scenario.passed, true, `recovery scenario failed: ${scenario.scenario} -> ${JSON.stringify(scenario.details)}`);
  }
});

test('perf-equivalence CLI runs A/A, catch-up, recovery, and synthetic diff detection cleanly', (t) => {
  const outDir = makeTempDir();
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const outFile = join(outDir, 'eq.json');
  const stdout = execFileSync(process.execPath, [
    EQ_CLI,
    '--mode', 'aa',
    '--rounds', '10',
    '--include-catchup',
    '--include-recovery',
    '--inject-diff-check',
    '--out', outFile,
  ], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
  const brief = JSON.parse(stdout);
  assert.equal(brief.passed, true);
  assert.equal(brief.equal, true);
  assert.equal(brief.conservationOk, true);
  assert.equal(brief.syntheticDiffDetected, true);
  assert.equal(brief.recoveryPassed, true);
  assert.equal(brief.physicalPowerLossDurabilityTested, false);
  const full = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(full.comparison.diffCount, 0);
  assert.equal(full.syntheticDiffCheck.firstDiff.round, 1);
});
