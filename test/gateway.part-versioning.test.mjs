import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { assertBuildInfo, getBuildInfo, readBuildInfo } from '../gateway/build-info.js';
import {
  assertPartVersions,
  buildPartVersions,
  carryPartVersions,
  DEFAULT_MODEL_VERSION,
  DEFAULT_STATE_VERSION,
  getSavedPartVersion,
  migratePartState,
  normalizePartVersioning,
  planPartMigration,
  preflightFrozenCompatibility,
} from '../gateway/migration.js';
import { makeTempDir } from '../test-support/harness.mjs';

test('dsh-7ih.16: normalizePartVersioning defaults to 1/"1" and validates migration declarations', () => {
  const baseline = normalizePartVersioning({}, 'tank');
  assert.equal(baseline.stateVersion, DEFAULT_STATE_VERSION);
  assert.equal(baseline.modelVersion, DEFAULT_MODEL_VERSION);
  assert.deepEqual(baseline.migrations, []);
  assert.deepEqual(baseline.migrationSteps, []);

  const versioned = normalizePartVersioning({
    stateVersion: 3,
    modelVersion: '3-ml',
    migrations: [
      { from: 2, to: 3, migrate: (s) => s },
      { from: 1, to: 2, migrate: (s) => s },
    ],
  }, 'tank');
  assert.deepEqual(versioned.migrationSteps, [{ from: 1, to: 2 }, { from: 2, to: 3 }]);

  assert.throws(() => normalizePartVersioning({ stateVersion: 0 }, 'tank'), /positive safe integer/);
  assert.throws(() => normalizePartVersioning({ modelVersion: '' }, 'tank'), /nonempty trimmed string/);
  assert.throws(() => normalizePartVersioning({ stateVersion: 2, migrations: [{ from: 2, to: 2, migrate: (s) => s }] }, 'tank'), /greater than from/);
  assert.throws(() => normalizePartVersioning({ stateVersion: 2, migrations: [{ from: 1, to: 3, migrate: (s) => s }] }, 'tank'), /cannot exceed/);
  assert.throws(() => normalizePartVersioning({
    stateVersion: 3,
    migrations: [
      { from: 1, to: 2, migrate: (s) => s },
      { from: 1, to: 3, migrate: (s) => s },
    ],
  }, 'tank'), /duplicate from version/);
  assert.throws(() => normalizePartVersioning({ stateVersion: 2, migrations: [{ from: 1, to: 2, migrate: 'nope' }] }, 'tank'), /synchronous function/);
});

test('dsh-7ih.16: migratePartState runs pure deterministic chains, freezes inputs, and rejects invalid outputs', () => {
  const moduleVersion = normalizePartVersioning({
    stateVersion: 3,
    modelVersion: '3-ml-sec',
    migrations: [
      {
        from: 1,
        to: 2,
        migrate(partState, context) {
          assert.throws(() => { partState.volume = 999; }, TypeError);
          assert.throws(() => { context.profile.weightKg = 1; }, TypeError);
          return { volume: partState.volume * 1000, elapsedSec: partState.elapsedMin * 60 };
        },
      },
      {
        from: 2,
        to: 3,
        migrate(partState, context) {
          return {
            volume: partState.volume,
            elapsedSec: partState.elapsedSec,
            migratedAtSimSec: context.simulatedSeconds,
          };
        },
      },
    ],
  }, 'tank');

  const input = { volume: 1.5, elapsedMin: 2 };
  const context = {
    simulatedSeconds: 180,
    wallTimeMs: 1_700_000_000_000,
    profile: { weightKg: 70 },
    parameters: null,
    parameterFiles: {},
  };

  const first = migratePartState({
    partId: 'tank',
    partState: input,
    savedVersion: { stateVersion: 1, modelVersion: '1' },
    moduleVersion,
    context,
  });
  const second = migratePartState({
    partId: 'tank',
    partState: input,
    savedVersion: { stateVersion: 1, modelVersion: '1' },
    moduleVersion,
    context,
  });
  assert.deepEqual(first, second);
  assert.equal(first.migrated, true);
  assert.deepEqual(first.steps, ['1->2', '2->3']);
  assert.deepEqual(first.partState, { volume: 1500, elapsedSec: 120, migratedAtSimSec: 180 });
  assert.deepEqual(input, { volume: 1.5, elapsedMin: 2 });

  // Same version -> no-op
  const noop = migratePartState({
    partId: 'tank',
    partState: first.partState,
    savedVersion: { stateVersion: 3, modelVersion: '3-ml-sec' },
    moduleVersion,
    context,
  });
  assert.equal(noop.migrated, false);
  assert.deepEqual(noop.steps, []);

  // Reject async, non-object, non-finite, throwing
  for (const [label, migrate] of [
    ['async', async (s) => s],
    ['array', () => [1, 2]],
    ['non-finite', () => ({ volume: Number.NaN })],
    ['throw', () => { throw new Error('boom'); }],
  ]) {
    const badModule = normalizePartVersioning({ stateVersion: 2, modelVersion: '2', migrations: [{ from: 1, to: 2, migrate }] }, 'tank');
    assert.throws(
      () => migratePartState({
        partId: 'tank',
        partState: { volume: 1 },
        savedVersion: { stateVersion: 1, modelVersion: '1' },
        moduleVersion: badModule,
        context,
      }),
      /migration 1->2/,
      `case ${label}`,
    );
  }
});

test('dsh-7ih.16: planPartMigration enforces anti-silent-reinterpretation rules and partVersions helpers stay sorted', () => {
  assertPartVersions({ a: { stateVersion: 1, modelVersion: '1' } });
  assert.throws(() => assertPartVersions({ a: { stateVersion: 0, modelVersion: '1' } }), /positive safe integer/);
  assert.throws(() => assertPartVersions({ a: { stateVersion: 1, modelVersion: '1', extra: true } }), /unknown key/);

  assert.deepEqual(getSavedPartVersion(null, 'missing'), { stateVersion: 1, modelVersion: '1' });

  // Unsupported version (saved > installed)
  const tooNew = planPartMigration({
    partId: 'tank',
    saved: { stateVersion: 3, modelVersion: '3' },
    current: { stateVersion: 2, modelVersion: '2', migrationSteps: [{ from: 1, to: 2 }] },
  });
  assert.equal(tooNew.ok, false);
  assert.equal(tooNew.code, 'unsupported-version');
  assert.match(tooNew.message, /Unsupported body part stateVersion/);

  // Same stateVersion but different modelVersion without migration
  const modelChanged = planPartMigration({
    partId: 'tank',
    saved: { stateVersion: 2, modelVersion: '2-a' },
    current: { stateVersion: 2, modelVersion: '2-b', migrationSteps: [] },
  });
  assert.equal(modelChanged.ok, false);
  assert.equal(modelChanged.code, 'model-version-mismatch');
  assert.match(modelChanged.message, /Model version changed/);

  // Missing intermediate step 2->3
  const missingStep = planPartMigration({
    partId: 'tank',
    saved: { stateVersion: 1, modelVersion: '1' },
    current: { stateVersion: 3, modelVersion: '3', migrationSteps: [{ from: 1, to: 2 }] },
  });
  assert.equal(missingStep.ok, false);
  assert.equal(missingStep.code, 'missing-migration');
  assert.deepEqual(missingStep.missingStep, { from: 2, to: 3 });

  // buildPartVersions and carryPartVersions
  const built = buildPartVersions({
    mounted: [{ id: 'b', stateVersion: 2, modelVersion: '2' }, { id: 'a', stateVersion: 1, modelVersion: '1' }],
    frozenPartIds: ['retired'],
    savedPartVersions: { retired: { stateVersion: 3, modelVersion: '3' } },
  });
  assert.deepEqual(Object.keys(built), ['a', 'b', 'retired']);
  assert.deepEqual(built.retired, { stateVersion: 3, modelVersion: '3' });

  const carried = carryPartVersions({
    previousPartVersions: { a: { stateVersion: 1, modelVersion: '1' } },
    existingPartIds: ['a'],
    mounted: [
      { id: 'a', stateVersion: 2, modelVersion: '2' },
      { id: 'brandNew', stateVersion: 2, modelVersion: '2' },
    ],
    activePartIds: ['a', 'brandNew'],
    retiredPartIds: [],
  });
  // Existing part 'a' keeps its saved version 1 so boot migration still runs; brandNew starts at 2.
  assert.deepEqual(carried.a, { stateVersion: 1, modelVersion: '1' });
  assert.deepEqual(carried.brandNew, { stateVersion: 2, modelVersion: '2' });
});

test('dsh-7ih.16: readBuildInfo reads static package metadata deterministically without invoking git', () => {
  const dir = makeTempDir();
  try {
    const pkgPath = join(dir, 'package.json');
    writeFileSync(pkgPath, JSON.stringify({
      name: 'test-body',
      version: '1.2.3',
      dshBodyBuild: { gitCommit: 'abc1234' },
    }));
    const withCommit = readBuildInfo(pathToFileURL(pkgPath));
    assert.deepEqual(withCommit, { packageName: 'test-body', packageVersion: '1.2.3', gitCommit: 'abc1234' });
    assertBuildInfo(withCommit);

    const repoInfo = getBuildInfo();
    assert.equal(repoInfo.packageName, 'dsh-body');
    assert.ok(repoInfo.packageVersion.length > 0);
    assertBuildInfo(repoInfo);
    assert.throws(() => assertBuildInfo({ packageName: 'x', packageVersion: '1', bogus: 1 }), /unknown key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dsh-7ih.16: preflightFrozenCompatibility reports missing parameter files/IDs, version diffs, and blockers purely', () => {
  const report = preflightFrozenCompatibility({
    savedParameterFiles: {
      'organs/a.parameters.json': { 'a.p1': 1, 'a.legacy': 2 },
      'organs/old.parameters.json': { 'old.p1': 5 },
    },
    currentParameterFiles: {
      'organs/a.parameters.json': { 'a.p1': 1, 'a.p2': 3 },
      'organs/new.parameters.json': { 'new.p1': 4 },
    },
    savedPartVersions: {
      upgradable: { stateVersion: 1, modelVersion: '1' },
      blockedGap: { stateVersion: 1, modelVersion: '1' },
      same: { stateVersion: 1, modelVersion: '1' },
    },
    savedPartIds: ['upgradable', 'blockedGap', 'same'],
    currentModules: [
      { id: 'upgradable', stateVersion: 2, modelVersion: '2', migrationSteps: [{ from: 1, to: 2 }] },
      { id: 'blockedGap', stateVersion: 3, modelVersion: '3', migrationSteps: [{ from: 1, to: 2 }] },
      { id: 'same', stateVersion: 1, modelVersion: '1', migrationSteps: [] },
      { id: 'fresh', stateVersion: 2, modelVersion: '2', migrationSteps: [{ from: 1, to: 2 }] },
    ],
  });

  assert.equal(report.ok, false);
  assert.deepEqual(report.missingParameterIds, {
    'organs/a.parameters.json': ['a.p2'],
    'organs/new.parameters.json': ['new.p1'],
  });
  assert.ok(report.blockers.some((b) => b.code === 'missing-parameter-id' && b.reference === 'organs/a.parameters.json'));
  assert.ok(report.blockers.some((b) => b.code === 'missing-parameter-file' && b.reference === 'organs/new.parameters.json'));
  assert.ok(report.blockers.some((b) => b.code === 'missing-migration' && b.partId === 'blockedGap'));
  assert.ok(report.warnings.some((w) => w.code === 'extra-parameter-file' && w.reference === 'organs/old.parameters.json'));
  assert.ok(report.warnings.some((w) => w.code === 'extra-parameter-id' && w.reference === 'organs/a.parameters.json'));

  assert.deepEqual(report.requiredMigrations, [
    {
      partId: 'upgradable',
      from: 1,
      to: 2,
      steps: ['1->2'],
      saved: { stateVersion: 1, modelVersion: '1' },
      current: { stateVersion: 2, modelVersion: '2' },
    },
  ]);
  const freshDiff = report.versionDiffs.find((d) => d.partId === 'fresh');
  assert.equal(freshDiff.status, 'new-part');
  assert.equal(freshDiff.saved, null);

  // Clean matching case -> ok: true
  const clean = preflightFrozenCompatibility({
    savedParameterFiles: { 'organs/a.parameters.json': { 'a.p1': 1 } },
    currentParameterFiles: { 'organs/a.parameters.json': { 'a.p1': 1 } },
    savedPartVersions: { upgradable: { stateVersion: 1, modelVersion: '1' } },
    savedPartIds: ['upgradable'],
    currentModules: [{ id: 'upgradable', stateVersion: 2, modelVersion: '2', migrationSteps: [{ from: 1, to: 2 }] }],
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.blockers.length, 0);
  assert.equal(clean.requiredMigrations.length, 1);
});
