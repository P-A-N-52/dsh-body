import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readManifestFile, restoreBodyManifest, saveBodyManifest } from '../gateway/config.js';
import { createBody } from '../gateway/creation.js';
import { startGateway } from '../gateway.js';
import { makeTempDir } from '../test-support/harness.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const femaleManifestPath = join(repoRoot, 'body-modules.female.json');
const rootManifestPath = join(repoRoot, 'body-modules.json');
const interval = 60_000;

function silence(t) {
  for (const method of ['log', 'warn', 'error']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test.
    }
  }
}

function buildCreationScripts(dir, baseManifestPath, transform) {
  const base = JSON.parse(readFileSync(baseManifestPath, 'utf8'));
  return {
    startupScripts: base.startupScripts.map((p) => relative(dir, resolve(dirname(baseManifestPath), p))),
    scripts: base.scripts.map((entry) => {
      const rel = relative(dir, resolve(dirname(baseManifestPath), entry));
      return transform ? transform(entry, rel) : rel;
    }),
  };
}

test('dsh-7ih.15: config preserves legacy strings/inject entries and round-trips object features in v3 checkpoints', async (t) => {
  silence(t);
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const manifestPath = join(dir, 'manifest.json');
  const waterRel = relative(dir, join(repoRoot, 'organs/human-compartments/body-water/water.ts'));
  const glucoseRel = relative(dir, join(repoRoot, 'organs/human-compartments/glucose/glucose.ts'));
  const climateRel = relative(dir, join(repoRoot, 'organs/body-inputs/climate.ts'));

  writeFileSync(manifestPath, JSON.stringify({
    scripts: [
      climateRel,
      { path: waterRel, inject: { temp: ['climate', 'airTemperatureC'] } },
      { path: glucoseRel, features: ['female', 'fluidInjection'] },
    ],
    startupScripts: [],
  }));

  const parsed = readManifestFile(manifestPath);
  assert.equal(parsed.scripts[0].inject, null);
  assert.equal(parsed.scripts[0].features, undefined);
  assert.deepEqual(parsed.scripts[1].inject, [['temp', ['climate', 'airTemperatureC']]]);
  assert.equal(parsed.scripts[1].features, undefined);
  assert.deepEqual(parsed.scripts[2].inject, []);
  assert.deepEqual(parsed.scripts[2].features, ['female', 'fluidInjection']);

  const saved = saveBodyManifest(parsed);
  assert.equal(typeof saved.scripts[0], 'string');
  assert.deepEqual(saved.scripts[1], {
    path: saved.scripts[1].path,
    inject: { temp: ['climate', 'airTemperatureC'] },
  });
  assert.equal(Object.hasOwn(saved.scripts[1], 'features'), false);
  assert.deepEqual(saved.scripts[2], {
    path: saved.scripts[2].path,
    inject: {},
    features: ['female', 'fluidInjection'],
  });

  const restored = restoreBodyManifest(saved);
  assert.equal(restored.scripts[0].inject, null);
  assert.equal(restored.scripts[0].features, undefined);
  assert.deepEqual(restored.scripts[1].inject, [['temp', ['climate', 'airTemperatureC']]]);
  assert.deepEqual(restored.scripts[2].inject, []);
  assert.deepEqual(restored.scripts[2].features, ['female', 'fluidInjection']);
});

test('dsh-7ih.15: v3 checkpoint persists features and restarts identically after deleting creation JSON', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const { scripts, startupScripts } = buildCreationScripts(dir, femaleManifestPath, (entry, rel) => {
    if (entry.endsWith('/body-water/water.female.ts')) {
      return {
        path: relative(dir, join(repoRoot, 'organs/human-compartments/body-water/water.ts')),
        features: ['fluidInjection', 'female'],
      };
    }
    if (entry.endsWith('/glucose/glucose.female.ts')) {
      return {
        path: relative(dir, join(repoRoot, 'organs/human-compartments/glucose/glucose.ts')),
        features: ['fluidInjection', 'female'],
      };
    }
    return rel;
  });

  const creationPath = join(dir, 'create-female-injection.json');
  const statePath = join(dir, 'body', 'body-state.json');
  writeFileSync(creationPath, JSON.stringify({
    schemaVersion: 1,
    scripts,
    startupScripts,
    catchUpMinutes: 0,
  }));

  await createBody({ creationPath, statePath, now: () => 0 });
  const checkpoint = JSON.parse(readFileSync(statePath, 'utf8'));
  const waterDef = checkpoint.bodyDefinition.scripts.find(
    (item) => typeof item === 'object' && item.path.endsWith('body-water/water.ts'),
  );
  const glucoseDef = checkpoint.bodyDefinition.scripts.find(
    (item) => typeof item === 'object' && item.path.endsWith('glucose/glucose.ts'),
  );
  assert.deepEqual(waterDef?.features, ['fluidInjection', 'female']);
  assert.deepEqual(glucoseDef?.features, ['fluidInjection', 'female']);

  // Delete creation JSON and verify v3 checkpoint alone restores the same female + injection body.
  rmSync(creationPath);
  assert.equal(existsSync(creationPath), false);

  let clock = 0;
  const gateway = startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    heartbeatIntervalMs: interval,
    now: () => clock,
  });
  gateways.push(gateway);
  await gateway.ready;

  assert.deepEqual(gateway.getCapabilities().inject_fluid, ['bodyFluid', 'glucose']);
  const schema = gateway.getSchema();
  const waterSchema = schema.modules.find((m) => m.id === 'bodyFluid');
  const glucoseSchema = schema.modules.find((m) => m.id === 'glucose');
  assert.deepEqual(waterSchema.fields.waterVolumeMl.transferOut, [
    'bladder.volumeMl',
    'lungs.respiratoryWaterLossMl',
    'skin.sweatVolumeMl',
    'uterus.bleedingMl',
    'mammaryGlands.milkMl',
  ]);
  assert.deepEqual(glucoseSchema.fields.glucoseMassG.transferOut, [
    'kidneyGlucose.excretedGlucoseG',
    'liver.storageG',
    'muscleGlucose.uptakeG',
    'mammaryGlands.lactoseG',
  ]);
  assert.ok(
    schema.reads.declared.some((entry) => entry.consumer === 'glucose' && entry.source === 'mammaryGlands.lactoseRequestG'),
  );
});

test('dsh-7ih.15: invalid features, unknown features, and non-factory feature selection fail before creating state', async (t) => {
  silence(t);
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const base = buildCreationScripts(dir, rootManifestPath);

  // 1. Malformed features array (duplicate / non-string / whitespace)
  for (const [label, badFeatures] of [
    ['not-array', 'female'],
    ['empty-item', ['']],
    ['whitespace', [' female ']],
    ['duplicate', ['female', 'female']],
  ]) {
    const creationPath = join(dir, `bad-${label}.json`);
    const statePath = join(dir, `bad-${label}`, 'body-state.json');
    writeFileSync(creationPath, JSON.stringify({
      schemaVersion: 1,
      scripts: base.scripts.map((rel) => (
        rel.endsWith('body-water/water.ts') ? { path: rel, features: badFeatures } : rel
      )),
      startupScripts: base.startupScripts,
    }));
    await assert.rejects(createBody({ creationPath, statePath, now: () => 0 }), /features/);
    assert.equal(existsSync(statePath), false);
  }

  // 2. Unknown feature id on a factory module
  {
    const creationPath = join(dir, 'unknown-feature.json');
    const statePath = join(dir, 'unknown-feature', 'body-state.json');
    writeFileSync(creationPath, JSON.stringify({
      schemaVersion: 1,
      scripts: base.scripts.map((rel) => (
        rel.endsWith('body-water/water.ts') ? { path: rel, features: ['nonexistentFeature'] } : rel
      )),
      startupScripts: base.startupScripts,
    }));
    await assert.rejects(
      createBody({ creationPath, statePath, now: () => 0 }),
      /does not define feature "nonexistentFeature"/,
    );
    assert.equal(existsSync(statePath), false);
  }

  // 3. Non-factory module declaring features must fail loudly
  {
    const creationPath = join(dir, 'non-factory.json');
    const statePath = join(dir, 'non-factory', 'body-state.json');
    writeFileSync(creationPath, JSON.stringify({
      schemaVersion: 1,
      scripts: base.scripts.map((rel) => (
        rel.endsWith('body-inputs/climate.ts') ? { path: rel, features: ['anything'] } : rel
      )),
      startupScripts: base.startupScripts,
    }));
    await assert.rejects(
      createBody({ creationPath, statePath, now: () => 0 }),
      /does not support feature selection/,
    );
    assert.equal(existsSync(statePath), false);
  }

  // 4. Object entry with features still keeps DI context (no io.call exposed)
  {
    const probePath = join(dir, 'call-probe.mjs');
    writeFileSync(probePath, `
export const id = 'callProbe';
export const fields = { ok: { unit: '1', mode: 'absolute' } };
export const initialState = { ok: 0 };
export const reads = { functions: ['call'] };
export function createModule() {
  return { id, fields, initialState, reads, heartbeat(io) { io.write({ ok: typeof io.call === 'function' ? 1 : 0 }); } };
}
`);
    const creationPath = join(dir, 'no-io-call.json');
    const statePath = join(dir, 'no-io-call', 'body-state.json');
    writeFileSync(creationPath, JSON.stringify({
      schemaVersion: 1,
      scripts: [{ path: './call-probe.mjs', features: [] }],
      startupScripts: [],
    }));
    await assert.rejects(createBody({ creationPath, statePath, now: () => 0 }), /io\.call|call/);
    assert.equal(existsSync(statePath), false);
  }
});
