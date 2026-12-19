import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBody } from '../gateway/creation.js';
import { startGateway } from '../gateway.js';
import * as waterBase from '../organs/human-compartments/body-water/water.ts';
import * as waterFemale from '../organs/human-compartments/body-water/water.female.ts';
import * as waterInjection from '../organs/human-compartments/body-water/water.injection.ts';
import * as glucoseBase from '../organs/human-compartments/glucose/glucose.ts';
import * as glucoseFemale from '../organs/human-compartments/glucose/glucose.female.ts';
import * as glucoseInjection from '../organs/human-compartments/glucose/glucose.injection.ts';
import { checkpoint, makeTempDir, rawRequest } from '../test-support/harness.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const rootManifestPath = join(repoRoot, 'body-modules.json');
const femaleManifestPath = join(repoRoot, 'body-modules.female.json');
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

function buildScripts(dir, manifestPath, { female, injection, extra = [] }) {
  const base = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const features = [
    ...(female ? ['female'] : []),
    ...(injection ? ['fluidInjection'] : []),
  ];
  const waterRel = relative(dir, join(repoRoot, 'organs/human-compartments/body-water/water.ts'));
  const glucoseRel = relative(dir, join(repoRoot, 'organs/human-compartments/glucose/glucose.ts'));
  const scripts = base.scripts.map((entry) => {
    if (entry.includes('/body-water/water')) {
      return features.length > 0 ? { path: waterRel, features } : waterRel;
    }
    if (entry.includes('/glucose/glucose')) {
      return features.length > 0 ? { path: glucoseRel, features } : glucoseRel;
    }
    return relative(dir, resolve(dirname(manifestPath), entry));
  });
  return {
    scripts: [...scripts, ...extra],
    startupScripts: base.startupScripts.map((p) => relative(dir, resolve(dirname(manifestPath), p))),
  };
}

function postAction(url, action) {
  return rawRequest(url, {
    method: 'POST',
    path: '/actions',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  });
}

test('dsh-7ih.15: createModule matches legacy water/glucose wrappers and is invariant to feature order', () => {
  // Base
  assert.deepEqual(waterBase.createModule().fields, waterBase.fields);
  assert.deepEqual(waterBase.createModule().initialState, waterBase.initialState);
  assert.deepEqual(waterBase.createModule().actionTypes, waterBase.actionTypes);
  assert.deepEqual(glucoseBase.createModule().fields, glucoseBase.fields);
  assert.deepEqual(glucoseBase.createModule().reads, glucoseBase.reads);
  assert.deepEqual(glucoseBase.createModule().actionTypes, glucoseBase.actionTypes);

  // Female
  const composedFemaleWater = waterBase.createModule({ features: ['female'] });
  assert.deepEqual(composedFemaleWater.fields, waterFemale.fields);
  assert.deepEqual(composedFemaleWater.actionTypes, waterFemale.actionTypes);
  const composedFemaleGlucose = glucoseBase.createModule({ features: ['female'] });
  assert.deepEqual(composedFemaleGlucose.fields, glucoseFemale.fields);
  assert.deepEqual(composedFemaleGlucose.reads, glucoseFemale.reads);

  // Base + Injection
  const composedInjWater = waterBase.createModule({ features: ['fluidInjection'] });
  assert.deepEqual(composedInjWater.fields, waterInjection.fields);
  assert.deepEqual(composedInjWater.actionTypes, waterInjection.actionTypes);
  assert.deepEqual(composedInjWater.actionContracts, waterInjection.actionContracts);
  const composedInjGlucose = glucoseBase.createModule({ features: ['fluidInjection'] });
  assert.deepEqual(composedInjGlucose.fields, glucoseInjection.fields);
  assert.deepEqual(composedInjGlucose.reads, glucoseInjection.reads);
  assert.deepEqual(composedInjGlucose.actionTypes, glucoseInjection.actionTypes);
  assert.deepEqual(composedInjGlucose.actionContracts, glucoseInjection.actionContracts);

  // Female + Injection (both feature orders yield identical priority-ordered fields & reads)
  const fwForward = waterBase.createModule({ features: ['female', 'fluidInjection'] });
  const fwReverse = waterBase.createModule({ features: ['fluidInjection', 'female'] });
  assert.deepEqual(fwForward.fields, fwReverse.fields);
  assert.deepEqual(fwForward.actionTypes, fwReverse.actionTypes);
  assert.deepEqual(fwForward.actionContracts, fwReverse.actionContracts);
  assert.deepEqual(fwForward.fields.waterVolumeMl.transferOut, [
    'bladder.volumeMl',
    'lungs.respiratoryWaterLossMl',
    'skin.sweatVolumeMl',
    'uterus.bleedingMl',
    'mammaryGlands.milkMl',
  ]);

  const fgForward = glucoseBase.createModule({ features: ['female', 'fluidInjection'] });
  const fgReverse = glucoseBase.createModule({ features: ['fluidInjection', 'female'] });
  assert.deepEqual(fgForward.fields, fgReverse.fields);
  assert.deepEqual(fgForward.reads, fgReverse.reads);
  assert.deepEqual(fgForward.actionContracts, fgReverse.actionContracts);
  assert.deepEqual(fgForward.fields.glucoseMassG.transferOut, [
    'kidneyGlucose.excretedGlucoseG',
    'liver.storageG',
    'muscleGlucose.uptakeG',
    'mammaryGlands.lactoseG',
  ]);
  assert.ok(fgForward.reads.fields.some((f) => f.source === 'mammaryGlands.lactoseRequestG'));
});

test('dsh-7ih.15: all four combinations (base/female x injection off/on) boot with single writers and matching trajectories', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const combos = [
    { name: 'base-off', manifest: rootManifestPath, female: false, injection: false },
    { name: 'base-on', manifest: rootManifestPath, female: false, injection: true },
    { name: 'female-off', manifest: femaleManifestPath, female: true, injection: false },
    { name: 'female-on', manifest: femaleManifestPath, female: true, injection: true },
  ];

  const booted = {};
  for (const combo of combos) {
    const { scripts, startupScripts } = buildScripts(dir, combo.manifest, combo);
    const creationPath = join(dir, `${combo.name}.json`);
    const statePath = join(dir, combo.name, 'body-state.json');
    writeFileSync(creationPath, JSON.stringify({
      schemaVersion: 1,
      scripts,
      startupScripts,
      catchUpMinutes: 0,
    }));
    await createBody({ creationPath, statePath, now: () => 0 });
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
    const { url } = await gateway.ready;
    booted[combo.name] = { gateway, url, advance: () => { clock += interval; } };
  }

  for (const combo of combos) {
    const { gateway } = booted[combo.name];
    const schema = gateway.getSchema();
    assert.equal(schema.modules.filter((m) => m.id === 'bodyFluid').length, 1);
    assert.equal(schema.modules.filter((m) => m.id === 'glucose').length, 1);
    if (combo.injection) {
      assert.deepEqual(gateway.getCapabilities().inject_fluid, ['bodyFluid', 'glucose']);
    } else {
      assert.equal(gateway.getCapabilities().inject_fluid, undefined);
      assert.equal(gateway.submitAction({ id: `no-inj-${combo.name}`, type: 'inject_fluid', volumeMl: 10 }).statusCode, 422);
    }
  }

  // Zero-injection round: injection-on matches injection-off bit-for-bit for both base and female.
  for (const [onName, offName] of [['base-on', 'base-off'], ['female-on', 'female-off']]) {
    booted[onName].advance();
    booted[offName].advance();
    await Promise.all([booted[onName].gateway.tick(), booted[offName].gateway.tick()]);
    assert.deepEqual(booted[onName].gateway.getState().parts.bodyFluid, booted[offName].gateway.getState().parts.bodyFluid);
    assert.deepEqual(booted[onName].gateway.getState().parts.glucose, booted[offName].gateway.getState().parts.glucose);
  }

  // Female + injection payload validation (400) and paired delivery (+50 mL, +2.5 g) without altering same-round outflows.
  const invalid = await postAction(booted['female-on'].url, { id: 'bad-payload', type: 'inject_fluid', volumeMl: -5 });
  assert.equal(invalid.status, 400);

  const injAction = { id: 'female-iv-1', type: 'inject_fluid', volumeMl: 50, glucoseG: 2.5 };
  assert.equal((await postAction(booted['female-on'].url, injAction)).status, 202);
  booted['female-on'].advance();
  booted['female-off'].advance();
  await Promise.all([booted['female-on'].gateway.tick(), booted['female-off'].gateway.tick()]);

  const fOn = booted['female-on'].gateway.getState().parts;
  const fOff = booted['female-off'].gateway.getState().parts;
  assert.ok(Math.abs((fOn.bodyFluid.waterVolumeMl - fOff.bodyFluid.waterVolumeMl) - 50) < 1e-9);
  assert.ok(Math.abs((fOn.glucose.glucoseMassG - fOff.glucose.glucoseMassG) - 2.5) < 1e-9);
  assert.equal(fOn.bodyFluid.waterDeficit, fOff.bodyFluid.waterDeficit);
  assert.equal(fOn.glucose.concentrationMgDl, fOff.glucose.concentrationMgDl);
  assert.equal(fOn.bladder.volumeMl, fOff.bladder.volumeMl);
  assert.equal(fOn.uterus.bleedingMl, fOff.uterus.bleedingMl);
  assert.equal(fOn.mammaryGlands.milkMl, fOff.mammaryGlands.milkMl);
  assert.equal(fOn.mammaryGlands.lactoseG, fOff.mammaryGlands.lactoseG);
});

test('dsh-7ih.15: female + injection enforces outlet/sink order, liver capacity, and conservation under scarcity', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  // Minimal deterministic harness around the real composed female+injection water & glucose modules.
  const waterRel = relative(dir, join(repoRoot, 'organs/human-compartments/body-water/water.ts'));
  const glucoseRel = relative(dir, join(repoRoot, 'organs/human-compartments/glucose/glucose.ts'));

  writeFileSync(join(dir, 'water-stubs.mjs'), `
export const id = 'smallIntestine';
export const initialState = { waterVolumeMl: 0, carbohydrateG: 0 };
export const fields = {
  waterVolumeMl: { unit: 'mL', mode: 'absolute', transferOut: ['bodyFluid.waterVolumeMl'] },
  carbohydrateG: { unit: 'g', mode: 'absolute', transferOut: ['glucose.glucoseMassG'] },
};
export function heartbeat(io) { io.write(io.read(id)); }
`);
  writeFileSync(join(dir, 'colon-stub.mjs'), `
export const id = 'colon';
export const initialState = { reclaimedWaterMl: 0 };
export const fields = { reclaimedWaterMl: { unit: 'mL', mode: 'absolute', transferOut: ['bodyFluid.waterVolumeMl'] } };
export function heartbeat(io) { io.write(io.read(id)); }
`);
  writeFileSync(join(dir, 'kidney-stub.mjs'), `
export const id = 'kidney';
export const initialState = { urineProductionRequestMl: 40 };
export const fields = { urineProductionRequestMl: { unit: 'mL', mode: 'absolute' } };
export function heartbeat(io) { io.write(io.read(id)); }
`);
  writeFileSync(join(dir, 'bladder-stub.mjs'), `
export const id = 'bladder';
export const initialState = { volumeMl: 0 };
export const fields = { volumeMl: { unit: 'mL', mode: 'absolute', transferIn: ['bodyFluid.waterVolumeMl'] } };
export function heartbeat(io) { io.write(io.read(id)); }
`);
  writeFileSync(join(dir, 'lungs-stub.mjs'), `
export const id = 'lungs';
export const initialState = { respiratoryWaterLossRequestMl: 30, respiratoryWaterLossMl: 0 };
export const fields = {
  respiratoryWaterLossRequestMl: { unit: 'mL', mode: 'absolute' },
  respiratoryWaterLossMl: { unit: 'mL', mode: 'absolute', transferIn: ['bodyFluid.waterVolumeMl'] },
};
export function heartbeat(io) { io.write({ ...io.read(id), respiratoryWaterLossMl: 0 }); }
`);
  writeFileSync(join(dir, 'skin-stub.mjs'), `
export const id = 'skin';
export const initialState = { sweatRequestMl: 20, sweatVolumeMl: 0 };
export const fields = {
  sweatRequestMl: { unit: 'mL', mode: 'absolute' },
  sweatVolumeMl: { unit: 'mL', mode: 'absolute', transferIn: ['bodyFluid.waterVolumeMl'] },
};
export function heartbeat(io) { io.write({ ...io.read(id), sweatVolumeMl: 0 }); }
`);
  writeFileSync(join(dir, 'uterus-stub.mjs'), `
export const id = 'uterus';
export const initialState = { bleedingRequestMl: 15, bleedingMl: 0 };
export const fields = {
  bleedingRequestMl: { unit: 'mL', mode: 'absolute' },
  bleedingMl: { unit: 'mL', mode: 'absolute', transferIn: ['bodyFluid.waterVolumeMl'] },
};
export function heartbeat(io) { io.write({ ...io.read(id), bleedingMl: 0 }); }
`);
  writeFileSync(join(dir, 'mammary-stub.mjs'), `
export const id = 'mammaryGlands';
export const initialState = { milkRequestMl: 10, milkMl: 0, lactoseRequestG: 4, lactoseG: 0 };
export const fields = {
  milkRequestMl: { unit: 'mL', mode: 'absolute' },
  milkMl: { unit: 'mL', mode: 'absolute', transferIn: ['bodyFluid.waterVolumeMl'] },
  lactoseRequestG: { unit: 'g', mode: 'absolute' },
  lactoseG: { unit: 'g', mode: 'absolute', transferIn: ['glucose.glucoseMassG'] },
};
export function heartbeat(io) { io.write({ ...io.read(id), milkMl: 0, lactoseG: 0 }); }
`);
  writeFileSync(join(dir, 'kglu-stub.mjs'), `
export const id = 'kidneyGlucose';
export const initialState = { excretionRequestG: 2, excretedGlucoseG: 0 };
export const fields = {
  excretionRequestG: { unit: 'g', mode: 'absolute' },
  excretedGlucoseG: { unit: 'g', mode: 'absolute', transferIn: ['glucose.glucoseMassG'] },
};
export function heartbeat(io) { io.write({ ...io.read(id), excretedGlucoseG: 0 }); }
`);
  writeFileSync(join(dir, 'kng-stub.mjs'), `
export const id = 'kidneyGluconeogenesis';
export const initialState = { glucoseOutputG: 0 };
export const fields = { glucoseOutputG: { unit: 'g', mode: 'absolute', transferOut: ['glucose.glucoseMassG'] } };
export function heartbeat(io) { io.write(io.read(id)); }
`);
  writeFileSync(join(dir, 'liver-stub.mjs'), `
export const id = 'liver';
export const initialState = { glycogenCapacityG: 100, glycogenG: 98, storageG: 0, storageRequestG: 5, outputG: 0 };
export const fields = {
  glycogenCapacityG: { unit: 'g', mode: 'absolute' },
  glycogenG: { unit: 'g', mode: 'absolute', transferOut: ['glucose.glucoseMassG'] },
  storageG: { unit: 'g', mode: 'absolute', transferIn: ['glucose.glucoseMassG'] },
  storageRequestG: { unit: 'g', mode: 'absolute' },
  outputG: { unit: 'g', mode: 'absolute' },
};
export function heartbeat(io) { io.write({ ...io.read(id), storageG: 0 }); }
`);
  writeFileSync(join(dir, 'muscle-stub.mjs'), `
export const id = 'muscleGlucose';
export const initialState = { uptakeRequestG: 6, uptakeG: 0 };
export const fields = {
  uptakeRequestG: { unit: 'g', mode: 'absolute' },
  uptakeG: { unit: 'g', mode: 'absolute', transferIn: ['glucose.glucoseMassG'] },
};
export function heartbeat(io) { io.write({ ...io.read(id), uptakeG: 0 }); }
`);

  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify({
    scripts: [
      './water-stubs.mjs',
      './colon-stub.mjs',
      './kidney-stub.mjs',
      './bladder-stub.mjs',
      './lungs-stub.mjs',
      './skin-stub.mjs',
      './uterus-stub.mjs',
      './mammary-stub.mjs',
      './kglu-stub.mjs',
      './kng-stub.mjs',
      './liver-stub.mjs',
      './muscle-stub.mjs',
      { path: waterRel, features: ['female', 'fluidInjection'] },
      { path: glucoseRel, features: ['female', 'fluidInjection'] },
    ],
    startupScripts: [],
    catchUpMinutes: 0,
  }));

  // Seed scarce water (100 mL vs 40+30+20+15+10=115 mL) and scarce glucose (12 g vs 2 + min(5, cap 2) + 6 + 4).
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts: {
      bodyFluid: { waterVolumeMl: 100, waterDeficit: 0 },
      glucose: { glucoseMassG: 12, concentrationMgDl: 120, disposedGlucoseG: 0, excessMassG: 3 },
    },
  })));

  let clock = 0;
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    heartbeatIntervalMs: interval,
    now: () => clock,
  });
  gateways.push(gateway);
  await gateway.ready;

  // Enqueue injection: +500 mL water and +20 g glucose. Must NOT fund same-round scarce outflows!
  assert.equal(gateway.submitAction({ id: 'iv-scarce', type: 'inject_fluid', volumeMl: 500, glucoseG: 20 }).statusCode, 202);
  clock += interval;
  assert.deepEqual(await gateway.tick(), { ran: true, failed: false });

  const parts = gateway.getState().parts;
  // Water outlet priority from 100 mL round-start stock: kidney 40 -> lungs 30 -> skin 20 -> uterus 10 (clamped) -> mammary 0.
  assert.equal(parts.bladder.volumeMl, 40);
  assert.equal(parts.lungs.respiratoryWaterLossMl, 30);
  assert.equal(parts.skin.sweatVolumeMl, 20);
  assert.equal(parts.uterus.bleedingMl, 10);
  assert.equal(parts.mammaryGlands.milkMl, 0);
  // Water conservation: 100 - 100 paid + 500 injected = 500 mL.
  const paidWater = parts.bladder.volumeMl + parts.lungs.respiratoryWaterLossMl
    + parts.skin.sweatVolumeMl + parts.uterus.bleedingMl + parts.mammaryGlands.milkMl;
  assert.ok(Math.abs((parts.bodyFluid.waterVolumeMl + paidWater) - (100 + 500)) < 1e-9);

  // Glucose sink priority from round-start 12 g (after basal 0.12 + residual):
  // kidneyGlucose takes 2 g, liver capped to freeCapacity 100 - 98 = 2 g, muscleGlucose takes 6 g, mammary gets remainder (< 4 g).
  assert.equal(parts.kidneyGlucose.excretedGlucoseG, 2);
  assert.equal(parts.liver.storageG, 2);
  assert.equal(parts.muscleGlucose.uptakeG, 6);
  assert.ok(parts.mammaryGlands.lactoseG > 0 && parts.mammaryGlands.lactoseG < 4);
  // Glucose conservation: final mass + disposed + all sink transfers == initial 12 + injected 20.
  const paidGlucose = parts.kidneyGlucose.excretedGlucoseG + parts.liver.storageG
    + parts.muscleGlucose.uptakeG + parts.mammaryGlands.lactoseG;
  assert.ok(Math.abs((parts.glucose.glucoseMassG + parts.glucose.disposedGlucoseG + paidGlucose) - (12 + 20)) < 1e-9);
});

test('dsh-7ih.15: pairing validation enforces single writers, rejects lone/third/mismatched handlers, and supports legacy pairs', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. Duplicate bodyFluid writer (water.ts + water.female.ts) rejected
  {
    const base = buildScripts(dir, rootManifestPath, { female: false, injection: false });
    const dupPath = join(dir, 'dup-water.json');
    const statePath = join(dir, 'dup-water', 'body-state.json');
    writeFileSync(dupPath, JSON.stringify({
      schemaVersion: 1,
      scripts: [...base.scripts, relative(dir, join(repoRoot, 'organs/human-compartments/body-water/water.female.ts'))],
      startupScripts: base.startupScripts,
    }));
    await assert.rejects(createBody({ creationPath: dupPath, statePath, now: () => 0 }), /ids must be unique/);
    assert.equal(existsSync(statePath), false);
  }

  // 2. Female water with fluidInjection but glucose without fluidInjection rejected
  {
    const base = JSON.parse(readFileSync(femaleManifestPath, 'utf8'));
    const waterRel = relative(dir, join(repoRoot, 'organs/human-compartments/body-water/water.ts'));
    const scripts = base.scripts.map((entry) => (
      entry.includes('/body-water/water')
        ? { path: waterRel, features: ['female', 'fluidInjection'] }
        : relative(dir, resolve(dirname(femaleManifestPath), entry))
    ));
    const lonePath = join(dir, 'lone-female-water.json');
    const statePath = join(dir, 'lone-female-water', 'body-state.json');
    writeFileSync(lonePath, JSON.stringify({
      schemaVersion: 1,
      scripts,
      startupScripts: base.startupScripts.map((p) => relative(dir, resolve(dirname(femaleManifestPath), p))),
    }));
    await assert.rejects(createBody({ creationPath: lonePath, statePath, now: () => 0 }), /inject_fluid requires paired/);
    assert.equal(existsSync(statePath), false);
  }

  // 3. Third inject_fluid handler rejected
  {
    writeFileSync(join(dir, 'third-handler.mjs'), `
export const id = 'thirdInjector';
export const actionTypes = ['inject_fluid'];
export const fields = { extra: { unit: 'mL', mode: 'absolute' } };
export const initialState = { extra: 0 };
export function heartbeat(io) { io.write(io.read(id)); }
`);
    const base = buildScripts(dir, femaleManifestPath, { female: true, injection: true, extra: ['./third-handler.mjs'] });
    const thirdPath = join(dir, 'third-handler.json');
    const statePath = join(dir, 'third-handler', 'body-state.json');
    writeFileSync(thirdPath, JSON.stringify({ schemaVersion: 1, ...base }));
    await assert.rejects(createBody({ creationPath: thirdPath, statePath, now: () => 0 }), /inject_fluid requires paired/);
    assert.equal(existsSync(statePath), false);
  }

  // 4. Legacy custom bodyFluid + glucose handlers without actionContracts still pair and validate payloads
  {
    writeFileSync(join(dir, 'legacy-water.mjs'), `
export const id = 'bodyFluid';
export const actionTypes = ['inject_fluid'];
export const fields = { waterVolumeMl: { unit: 'mL', mode: 'absolute' } };
export const initialState = { waterVolumeMl: 100 };
export function heartbeat(io) { io.write(io.read(id)); }
`);
    writeFileSync(join(dir, 'legacy-glucose.mjs'), `
export const id = 'glucose';
export const actionTypes = ['inject_fluid'];
export const fields = { glucoseMassG: { unit: 'g', mode: 'absolute' } };
export const initialState = { glucoseMassG: 10 };
export function heartbeat(io) { io.write(io.read(id)); }
`);
    const manifestPath = join(dir, 'legacy-pair.json');
    writeFileSync(manifestPath, JSON.stringify({
      scripts: ['./legacy-water.mjs', './legacy-glucose.mjs'],
      startupScripts: [],
      catchUpMinutes: 0,
    }));
    const statePath = join(dir, 'legacy-pair', 'body-state.json');
    const gateway = startGateway({
      manifestPath,
      statePath,
      port: 0,
      autoTick: false,
      heartbeatIntervalMs: interval,
      now: () => 0,
    });
    gateways.push(gateway);
    await gateway.ready;
    assert.deepEqual(gateway.getCapabilities().inject_fluid, ['bodyFluid', 'glucose']);
    assert.equal(gateway.submitAction({ id: 'legacy-bad', type: 'inject_fluid', volumeMl: 0 }).statusCode, 400);
    assert.equal(gateway.submitAction({ id: 'legacy-ok', type: 'inject_fluid', volumeMl: 25 }).statusCode, 202);
  }

  // 5. Legacy handler with wrong unit rejected
  {
    writeFileSync(join(dir, 'bad-unit-glucose.mjs'), `
export const id = 'glucose';
export const actionTypes = ['inject_fluid'];
export const fields = { glucoseMassG: { unit: 'mg', mode: 'absolute' } };
export const initialState = { glucoseMassG: 10 };
export function heartbeat(io) { io.write(io.read(id)); }
`);
    const manifestPath = join(dir, 'bad-unit-pair.json');
    writeFileSync(manifestPath, JSON.stringify({
      scripts: ['./legacy-water.mjs', './bad-unit-glucose.mjs'],
      startupScripts: [],
    }));
    const gateway = startGateway({
      manifestPath,
      statePath: join(dir, 'bad-unit', 'body-state.json'),
      port: 0,
      autoTick: false,
      now: () => 0,
    });
    gateways.push(gateway);
    await assert.rejects(gateway.ready, /inject_fluid requires paired/);
  }
});

test('dsh-7ih.15: female + injection rolls back atomically on failure and applies once after restart', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const marker = join(dir, 'fail-marker');
  writeFileSync(marker, '');
  writeFileSync(join(dir, 'fail-probe.mjs'), `
import { existsSync } from 'node:fs';
export const id = 'failProbe';
export const fields = {};
export const initialState = {};
export function heartbeat(io) {
  if (existsSync(${JSON.stringify(marker)})) throw new Error('planned female injection failure');
  io.write({});
}
`);

  const treatedSpec = buildScripts(dir, femaleManifestPath, { female: true, injection: true, extra: ['./fail-probe.mjs'] });
  const controlSpec = buildScripts(dir, femaleManifestPath, { female: true, injection: false });
  const treatedCreate = join(dir, 'female-fail.json');
  const controlCreate = join(dir, 'female-ctrl.json');
  const treatedState = join(dir, 'female-fail', 'body-state.json');
  const controlState = join(dir, 'female-ctrl', 'body-state.json');
  writeFileSync(treatedCreate, JSON.stringify({ schemaVersion: 1, ...treatedSpec, catchUpMinutes: 0 }));
  writeFileSync(controlCreate, JSON.stringify({ schemaVersion: 1, ...controlSpec, catchUpMinutes: 0 }));
  await Promise.all([
    createBody({ creationPath: treatedCreate, statePath: treatedState, now: () => 0 }),
    createBody({ creationPath: controlCreate, statePath: controlState, now: () => 0 }),
  ]);

  let clock = 0;
  const boot = async (statePath) => {
    const gw = startGateway({
      manifestPath: null,
      statePath,
      port: 0,
      autoTick: false,
      heartbeatIntervalMs: interval,
      now: () => clock,
    });
    gateways.push(gw);
    await gw.ready;
    return gw;
  };

  const [treated, control] = await Promise.all([boot(treatedState), boot(controlState)]);
  const beforeDisk = readFileSync(treatedState, 'utf8');
  const action = { id: 'female-retry-1', type: 'inject_fluid', volumeMl: 60, glucoseG: 3 };
  assert.equal(treated.submitAction(action).statusCode, 202);
  const afterQueueSnapshot = structuredClone(treated.getState());

  // Tick fails -> state and simulatedSeconds roll back atomically.
  const failedOutcome = await treated.tick();
  assert.equal(failedOutcome.failed, true);
  assert.equal(treated.getState().simulatedSeconds, 0);
  assert.deepEqual(treated.getState().parts, afterQueueSnapshot.parts);
  assert.equal(treated.getReceipt(action.id).attempts, 1);
  assert.match(treated.getReceipt(action.id).lastError, /planned female injection failure/);
  assert.notEqual(beforeDisk, '');

  await treated.stop();
  rmSync(marker);
  clock += interval;

  const restarted = await boot(treatedState);
  await control.tick();
  assert.equal(restarted.getState().simulatedSeconds, 60);
  const tParts = restarted.getState().parts;
  const cParts = control.getState().parts;
  assert.ok(Math.abs((tParts.bodyFluid.waterVolumeMl - cParts.bodyFluid.waterVolumeMl) - 60) < 1e-9);
  assert.ok(Math.abs((tParts.glucose.glucoseMassG - cParts.glucose.glucoseMassG) - 3) < 1e-9);
  assert.equal(restarted.getReceipt(action.id).status, 'applied');
  assert.equal(restarted.getReceipt(action.id).attempts, 1);
  // Duplicate submission replays receipt without double delivery.
  const replay = restarted.submitAction(action);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.status, 'applied');
});
