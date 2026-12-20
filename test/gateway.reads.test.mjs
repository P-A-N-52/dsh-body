import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { readManifest } from '../gateway/config.js';
import { createBody } from '../gateway/creation.js';
import { createFieldRegistry } from '../gateway/operations.js';
import { checkpoint } from '../test-support/harness.mjs';
import { loadParameters } from '../lib/parameters.js';
import * as bloodOxygen from '../organs/human-compartments/blood-oxygen/oxygen.ts';
import * as physicalActivity from '../organs/human-organs/skeletal-muscle/activity.ts';
import * as glucose from '../organs/human-compartments/glucose/glucose.ts';
import * as femaleGlucose from '../organs/human-compartments/glucose/glucose.female.ts';
import * as injectionGlucose from '../organs/human-compartments/glucose/glucose.injection.ts';
import * as interoception from '../organs/human-organs/brain/interoception.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const real = (path) => join(root, path);
const glucosePath = real('organs/human-compartments/glucose/glucose.ts');
const femaleGlucosePath = real('organs/human-compartments/glucose/glucose.female.ts');
const interoceptionPath = real('organs/human-organs/brain/interoception.ts');
const rewardPath = real('organs/human-organs/brain/reward.ts');
const activityPath = real('organs/human-organs/skeletal-muscle/activity.ts');
const oxygenPath = real('organs/human-compartments/blood-oxygen/oxygen.ts');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-reads.'));
  const gateways = [];
  t.after(async () => {
    for (const gateway of gateways) await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    track(gateway) {
      gateways.push(gateway);
      return gateway;
    },
  };
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
}

function scriptPath(dir, path) {
  return relative(dir, path).split('\\').join('/');
}

function writeManifest(dir, scripts, name = 'body-modules.json') {
  const manifestPath = join(dir, name);
  writeJson(manifestPath, {
    schemaVersion: 1,
    scripts,
    catchUpMinutes: 0,
    scriptTimeoutMs: 10_000,
  });
  return manifestPath;
}

function writeCreation(dir, name, scripts) {
  const creationPath = join(dir, `${name}.json`);
  writeJson(creationPath, { schemaVersion: 1, scripts });
  return creationPath;
}

function noopStub({ id, initialState, fields }) {
  return `export const id = ${JSON.stringify(id)};
export const initialState = ${JSON.stringify(initialState)};
export const fields = ${JSON.stringify(fields)};
export function heartbeat() {}
`;
}

function prepareGlucoseFixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-reads.'));
  const moduleDir = join(dir, 'stubs');
  const gateways = [];
  t.after(async () => {
    for (const gateway of gateways) await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  function write(name, source) {
    const path = join(moduleDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }

  write('small-intestine.mjs', noopStub({
    id: 'smallIntestine',
    initialState: { carbohydrateG: 0 },
    fields: {
      carbohydrateG: {
        unit: 'g',
        mode: 'absolute',
        transferOut: ['glucose.glucoseMassG'],
      },
    },
  }));
  write('kidney-gluconeogenesis.mjs', noopStub({
    id: 'kidneyGluconeogenesis',
    initialState: { glucoseOutputG: 0 },
    fields: {
      glucoseOutputG: {
        unit: 'g',
        mode: 'absolute',
        transferOut: ['glucose.glucoseMassG'],
      },
    },
  }));
  write('kidney-glucose.mjs', noopStub({
    id: 'kidneyGlucose',
    initialState: { excretionRequestG: 0, excretedGlucoseG: 0 },
    fields: {
      excretionRequestG: { unit: 'g', mode: 'absolute' },
      excretedGlucoseG: {
        unit: 'g',
        mode: 'absolute',
        transferIn: ['glucose.glucoseMassG'],
      },
    },
  }));
  const liverInitialState = {
    glycogenG: 80,
    storageG: 0,
    glycogenCapacityG: 100,
    ...(options.omitLiverRequest ? {} : { storageRequestG: 0 }),
  };
  const liverFields = {
    glycogenG: {
      unit: 'g',
      mode: 'absolute',
      transferOut: ['glucose.glucoseMassG'],
    },
    storageG: {
      unit: 'g',
      mode: 'absolute',
      transferIn: ['glucose.glucoseMassG'],
    },
    glycogenCapacityG: { unit: 'g', mode: 'absolute' },
    ...(options.omitLiverRequest
      ? {}
      : { storageRequestG: { unit: options.liverUnit ?? 'g', mode: 'absolute' } }),
  };
  write('liver.mjs', noopStub({ id: 'liver', initialState: liverInitialState, fields: liverFields }));
  write('muscle-glucose.mjs', noopStub({
    id: 'muscleGlucose',
    initialState: { uptakeG: 0, uptakeRequestG: 0 },
    fields: {
      uptakeG: {
        unit: 'g',
        mode: 'absolute',
        transferIn: ['glucose.glucoseMassG'],
      },
      uptakeRequestG: { unit: 'g', mode: 'absolute' },
    },
  }));
  if (options.mammary) {
    write('mammary-glands.mjs', noopStub({
      id: 'mammaryGlands',
      initialState: { lactoseRequestG: 0, lactoseG: 0 },
      fields: {
        lactoseRequestG: { unit: 'g', mode: 'absolute' },
        lactoseG: {
          unit: 'g',
          mode: 'absolute',
          transferIn: ['glucose.glucoseMassG'],
        },
      },
    }));
  }

  const scripts = [
    './stubs/small-intestine.mjs',
    './stubs/kidney-gluconeogenesis.mjs',
    './stubs/kidney-glucose.mjs',
    './stubs/liver.mjs',
    './stubs/muscle-glucose.mjs',
    ...(options.mammary ? ['./stubs/mammary-glands.mjs'] : []),
    scriptPath(dir, options.glucosePath ?? glucosePath),
  ];
  return {
    dir,
    scripts,
    creationPath: writeCreation(dir, 'body-create', scripts),
    manifestPath: writeManifest(dir, scripts),
    track(gateway) {
      gateways.push(gateway);
      return gateway;
    },
    rewriteLiver(fields, initialState = liverInitialState) {
      write('liver.mjs', noopStub({ id: 'liver', initialState, fields }));
    },
  };
}

function rejectReadContract(promise, { part, field }) {
  return assert.rejects(promise, (error) => {
    assert.match(error.message, /consumer.*source.*value/);
    assert.match(error.message, new RegExp(part));
    assert.match(error.message, new RegExp(field));
    return true;
  });
}

test('reads declarations reject malformed optional fallbacks and unknown sections', () => {
  const base = {
    id: 'probe',
    initialState: { value: 0 },
    fields: { value: { unit: '1', mode: 'absolute' } },
  };
  assert.throws(
    () => createFieldRegistry([{
      ...base,
      reads: { fields: [{ source: 'probe.value', unit: '1', optionalPart: true }] },
    }]),
    /fallback/,
  );
  assert.throws(
    () => createFieldRegistry([{
      ...base,
      reads: { fields: [{ source: 'probe.value', unit: '1', fallback: 0 }] },
    }]),
    /required reads must not declare a fallback/,
  );
  assert.throws(
    () => createFieldRegistry([{ ...base, reads: { scans: true } }]),
    /unknown key/,
  );
  for (const key of ['optionalPart', 'optionalField']) {
    assert.throws(
      () => createFieldRegistry([{
        ...base,
        reads: { fields: [{ source: 'probe.value', unit: '1', [key]: null, fallback: null }] },
      }]),
      new RegExp(`${key} must be a boolean`),
    );
  }
  assert.throws(
    () => createFieldRegistry([{ ...base, reads: { functions: ['missingFunction'] } }], {
      ioFunctions: new Set(['getThermalProfile']),
    }),
    /not exposed by the io interface/,
  );
  assert.doesNotThrow(() => createFieldRegistry([{
    ...base,
    reads: { functions: ['getThermalProfile'] },
  }], { ioFunctions: new Set(['getThermalProfile']) }));
  assert.throws(
    () => createFieldRegistry([{
      ...base,
      reads: { fields: [{ source: 'absent.value', unit: '1' }] },
    }]),
    /consumer.*source.*value/,
  );
  assert.doesNotThrow(() => createFieldRegistry([{
    ...base,
    reads: { fields: [{ source: 'probe.value', unit: '1', optionalPart: true, fallback: null }] },
  }]));
  assert.doesNotThrow(() => createFieldRegistry([{
    ...base,
    reads: { fields: [{ source: 'absent.value', unit: '1', optionalPart: true, fallback: 0 }] },
  }]));
});

test('assembly rejects a declared io function outside the actual io interface', async (t) => {
  const app = fixture(t);
  writeFileSync(join(app.dir, 'probe.mjs'), `
export const id = 'probe';
export const actionTypes = [];
export const initialState = { value: 0 };
export const fields = { value: { unit: '1', mode: 'absolute' } };
export const reads = { functions: ['missingFunction'] };
export function heartbeat() {}
`);
  const creationPath = writeCreation(app.dir, 'probe', ['./probe.mjs']);
  const statePath = join(app.dir, 'probe-state.json');
  await assert.rejects(
    createBody({ creationPath, statePath }),
    /missingFunction.*not exposed by the io interface/,
  );
  assert.equal(existsSync(statePath), false);
});

test('creation rejects a required read whose source field is missing', async (t) => {
  const app = prepareGlucoseFixture(t, { omitLiverRequest: true });
  const statePath = join(app.dir, 'body-state.json');
  await rejectReadContract(createBody({ creationPath: app.creationPath, statePath }), {
    part: 'glucose',
    field: 'liver.storageRequestG',
  });
  assert.equal(existsSync(statePath), false);
});

test('creation rejects a mounted source with the wrong read unit', async (t) => {
  const app = prepareGlucoseFixture(t, { liverUnit: 'kg' });
  const statePath = join(app.dir, 'body-state.json');
  await rejectReadContract(createBody({ creationPath: app.creationPath, statePath }), {
    part: 'glucose',
    field: 'liver.storageRequestG',
  });
});

test('v2 restore rejects the same required read contract', async (t) => {
  const app = prepareGlucoseFixture(t, { omitLiverRequest: true });
  const statePath = join(app.dir, 'body-state.json');
  writeJson(statePath, checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }));
  const gateway = app.track(startGateway({
    manifestPath: app.manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await rejectReadContract(gateway.ready, { part: 'glucose', field: 'liver.storageRequestG' });
});

test('v3 restore rejects a read unit conflict and keeps the checkpoint bytes', async (t) => {
  const app = prepareGlucoseFixture(t);
  const statePath = join(app.dir, 'body-state.json');
  await createBody({ creationPath: app.creationPath, statePath });
  app.rewriteLiver(
    {
      glycogenG: { unit: 'g', mode: 'absolute', transferOut: ['glucose.glucoseMassG'] },
      storageG: { unit: 'g', mode: 'absolute', transferIn: ['glucose.glucoseMassG'] },
      glycogenCapacityG: { unit: 'g', mode: 'absolute' },
      storageRequestG: { unit: 'kg', mode: 'absolute' },
    },
  );
  const saved = readFileSync(statePath, 'utf8');
  const gateway = app.track(startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await rejectReadContract(gateway.ready, { part: 'glucose', field: 'liver.storageRequestG' });
  assert.equal(readFileSync(statePath, 'utf8'), saved);
});

test('an optional source may be absent while a mounted source is still validated', async (t) => {
  const app = fixture(t);

  const absentCreation = writeCreation(app.dir, 'absent-interoception', [scriptPath(app.dir, interoceptionPath)]);
  const absentState = join(app.dir, 'absent-state.json');
  await createBody({ creationPath: absentCreation, statePath: absentState });
  const absentGateway = app.track(startGateway({
    manifestPath: null,
    statePath: absentState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await absentGateway.ready;
  assert.deepEqual(await absentGateway.tick(), { ran: true, failed: false });
  assert.ok(Number.isFinite(absentGateway.getState().parts.interoception.dyspneaMm));
  assert.equal(absentGateway.getState().parts.interoception.painMm, 0);
  assert.equal(absentGateway.getState().parts.interoception.acuteStressMm, 0);
  assert.equal(absentGateway.getState().parts.interoception.slowStressMm, 0);
  const absentSchema = absentGateway.getSchema();
  assert.deepEqual(absentSchema.reads.config, [
    { consumer: 'interoception', name: 'thermalProfile', validation: 'shape-only' },
    { consumer: 'interoception', name: 'nsfwSexual', validation: 'shape-only' },
    { consumer: 'interoception', name: 'nsfwLactation', validation: 'shape-only' },
    { consumer: 'interoception', name: 'parameterOverride', validation: 'shape-only' },
  ]);
  assert.deepEqual(absentSchema.reads.functions, [
    { consumer: 'interoception', name: 'getThermalProfile', validation: 'io-interface' },
  ]);
  assert.deepEqual(absentSchema.reads.scans, [
    { consumer: 'interoception', kind: 'snapshot', validation: 'shape-only' },
  ]);
  assert.deepEqual(
    absentSchema.reads.declared
      .filter((entry) => entry.timing === 'last-published')
      .map((entry) => entry.source),
    ['sexualDesire.cueDesireMm', 'thermoregulation.feverSetpointOffsetC', 'thermoregulation.lutealSetpointOffsetC', 'feverDrive.pyrogenicDrive'],
  );

  writeFileSync(join(app.dir, 'blood-oxygen-wrong.mjs'), noopStub({
    id: 'bloodOxygen',
    initialState: { oxygenDeficit: 0 },
    fields: { oxygenDeficit: { unit: 's', mode: 'absolute' } },
  }));
  const wrongUnitCreation = writeCreation(app.dir, 'wrong-unit-interoception', [
    './blood-oxygen-wrong.mjs',
    scriptPath(app.dir, interoceptionPath),
  ]);
  await rejectReadContract(createBody({
    creationPath: wrongUnitCreation,
    statePath: join(app.dir, 'wrong-unit-state.json'),
  }), { part: 'interoception', field: 'bloodOxygen.oxygenDeficit' });

  writeFileSync(join(app.dir, 'blood-oxygen-missing.mjs'), noopStub({
    id: 'bloodOxygen',
    initialState: { spo2Percent: 97 },
    fields: { spo2Percent: { unit: '%', mode: 'absolute' } },
  }));
  const missingFieldCreation = writeCreation(app.dir, 'missing-field-interoception', [
    './blood-oxygen-missing.mjs',
    scriptPath(app.dir, interoceptionPath),
  ]);
  await rejectReadContract(createBody({
    creationPath: missingFieldCreation,
    statePath: join(app.dir, 'missing-field-state.json'),
  }), { part: 'interoception', field: 'bloodOxygen.oxygenDeficit' });

  writeFileSync(join(app.dir, 'blood-oxygen-wrong.mjs'), noopStub({
    id: 'bloodOxygen',
    initialState: { oxygenDeficit: 0 },
    fields: { oxygenDeficit: { unit: 's', mode: 'absolute' } },
  }));
  const manifestPath = writeManifest(app.dir, [
    './blood-oxygen-wrong.mjs',
    scriptPath(app.dir, interoceptionPath),
  ], 'wrong-unit-manifest.json');
  const v2State = join(app.dir, 'wrong-unit-v2.json');
  writeJson(v2State, checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }));
  const v2Gateway = app.track(startGateway({
    manifestPath,
    statePath: v2State,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await rejectReadContract(v2Gateway.ready, {
    part: 'interoception',
    field: 'bloodOxygen.oxygenDeficit',
  });
});

test('interoception rejects mounted colon.discomfortMm or feverDrive.pyrogenicDrive sources with missing fields or wrong units', async (t) => {
  const app = fixture(t);
  const intero = scriptPath(app.dir, interoceptionPath);

  writeFileSync(join(app.dir, 'colon-missing-discomfort.mjs'), noopStub({
    id: 'colon',
    initialState: { stoolG: 0, bowelUrgencyMm: 0 },
    fields: {
      stoolG: { unit: 'g', mode: 'absolute' },
      bowelUrgencyMm: { unit: 'mm', mode: 'absolute' },
    },
  }));
  const colonMissingCreation = writeCreation(app.dir, 'colon-missing-discomfort', [
    './colon-missing-discomfort.mjs',
    intero,
  ]);
  await rejectReadContract(createBody({
    creationPath: colonMissingCreation,
    statePath: join(app.dir, 'colon-missing-state.json'),
  }), { part: 'colon', field: 'discomfortMm' });

  writeFileSync(join(app.dir, 'colon-wrong-discomfort.mjs'), noopStub({
    id: 'colon',
    initialState: { stoolG: 0, bowelUrgencyMm: 0, discomfortMm: 0 },
    fields: {
      stoolG: { unit: 'g', mode: 'absolute' },
      bowelUrgencyMm: { unit: 'mm', mode: 'absolute' },
      discomfortMm: { unit: '1', mode: 'absolute' },
    },
  }));
  const colonWrongCreation = writeCreation(app.dir, 'colon-wrong-discomfort', [
    './colon-wrong-discomfort.mjs',
    intero,
  ]);
  await rejectReadContract(createBody({
    creationPath: colonWrongCreation,
    statePath: join(app.dir, 'colon-wrong-state.json'),
  }), { part: 'colon', field: 'discomfortMm' });

  writeFileSync(join(app.dir, 'fever-missing-drive.mjs'), noopStub({
    id: 'feverDrive',
    initialState: { setpointOffsetC: 0 },
    fields: { setpointOffsetC: { unit: '°C', mode: 'absolute' } },
  }));
  const feverMissingCreation = writeCreation(app.dir, 'fever-missing-drive', [
    './fever-missing-drive.mjs',
    intero,
  ]);
  await rejectReadContract(createBody({
    creationPath: feverMissingCreation,
    statePath: join(app.dir, 'fever-missing-state.json'),
  }), { part: 'feverDrive', field: 'pyrogenicDrive' });

  writeFileSync(join(app.dir, 'fever-wrong-drive.mjs'), noopStub({
    id: 'feverDrive',
    initialState: { pyrogenicDrive: 0 },
    fields: { pyrogenicDrive: { unit: 'mm', mode: 'absolute' } },
  }));
  const feverWrongCreation = writeCreation(app.dir, 'fever-wrong-drive', [
    './fever-wrong-drive.mjs',
    intero,
  ]);
  await rejectReadContract(createBody({
    creationPath: feverWrongCreation,
    statePath: join(app.dir, 'fever-wrong-state.json'),
  }), { part: 'feverDrive', field: 'pyrogenicDrive' });
});

test('interoception validates optional muscleCondition reads and falls back when the part is absent', async (t) => {
  const app = fixture(t);

  const absentCreation = writeCreation(app.dir, 'absent-muscle-condition', [scriptPath(app.dir, interoceptionPath)]);
  const absentState = join(app.dir, 'absent-muscle-condition-state.json');
  await createBody({ creationPath: absentCreation, statePath: absentState });
  const absentGateway = app.track(startGateway({
    manifestPath: null,
    statePath: absentState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await absentGateway.ready;
  assert.deepEqual(await absentGateway.tick(), { ran: true, failed: false });
  assert.ok(Number.isFinite(absentGateway.getState().parts.interoception.muscleFatigueMm));
  const declared = absentGateway.getSchema().reads.declared
    .filter((entry) => entry.consumer === 'interoception' && entry.source.startsWith('muscleCondition.'))
    .map((entry) => ({
      source: entry.source,
      unit: entry.unit,
      timing: entry.timing,
      optionalPart: entry.optionalPart,
      fallback: entry.fallback,
    }));
  assert.deepEqual(declared, [
    {
      source: 'muscleCondition.enduranceIndex',
      unit: '1',
      timing: 'round-start',
      optionalPart: true,
      fallback: 1,
    },
    {
      source: 'muscleCondition.recoveryDebt',
      unit: '1',
      timing: 'round-start',
      optionalPart: true,
      fallback: 0,
    },
  ]);

  const writeMuscleCondition = (name, fields, initialState = { enduranceIndex: 1, recoveryDebt: 0 }) => {
    const file = join(app.dir, name);
    writeFileSync(file, noopStub({ id: 'muscleCondition', initialState, fields }));
    return file;
  };
  const wrongUnit = writeMuscleCondition('muscle-condition-wrong-unit.mjs', {
    enduranceIndex: { unit: 's', mode: 'absolute' },
    recoveryDebt: { unit: '1', mode: 'absolute' },
  });
  await rejectReadContract(createBody({
    creationPath: writeCreation(app.dir, 'wrong-unit-muscle-condition', [
      scriptPath(app.dir, wrongUnit),
      scriptPath(app.dir, interoceptionPath),
    ]),
    statePath: join(app.dir, 'wrong-unit-muscle-condition-state.json'),
  }), { part: 'interoception', field: 'muscleCondition.enduranceIndex' });

  const missingField = writeMuscleCondition('muscle-condition-missing-field.mjs', {
    enduranceIndex: { unit: '1', mode: 'absolute' },
  }, { enduranceIndex: 1 });
  await rejectReadContract(createBody({
    creationPath: writeCreation(app.dir, 'missing-field-muscle-condition', [
      scriptPath(app.dir, missingField),
      scriptPath(app.dir, interoceptionPath),
    ]),
    statePath: join(app.dir, 'missing-field-muscle-condition-state.json'),
  }), { part: 'interoception', field: 'muscleCondition.recoveryDebt' });

  const valid = writeMuscleCondition('muscle-condition-valid.mjs', {
    enduranceIndex: { unit: '1', mode: 'absolute' },
    recoveryDebt: { unit: '1', mode: 'absolute' },
  }, { enduranceIndex: 1.5, recoveryDebt: 0.25 });
  const validCreation = writeCreation(app.dir, 'valid-muscle-condition', [
    scriptPath(app.dir, valid),
    scriptPath(app.dir, interoceptionPath),
  ]);
  const validState = join(app.dir, 'valid-muscle-condition-state.json');
  await createBody({ creationPath: validCreation, statePath: validState });
  const validGateway = app.track(startGateway({
    manifestPath: null,
    statePath: validState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await validGateway.ready;
  assert.deepEqual(await validGateway.tick(), { ran: true, failed: false });
  assert.equal(validGateway.getState().parts.muscleCondition.enduranceIndex, 1.5);
});

test('interoception validates optional energyBalance.leptinRelative reads and falls back when absent or missing', async (t) => {
  const app = fixture(t);

  const absentCreation = writeCreation(app.dir, 'absent-energy-balance', [scriptPath(app.dir, interoceptionPath)]);
  const absentState = join(app.dir, 'absent-energy-balance-state.json');
  await createBody({ creationPath: absentCreation, statePath: absentState });
  const absentGateway = app.track(startGateway({
    manifestPath: null,
    statePath: absentState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await absentGateway.ready;
  assert.deepEqual(await absentGateway.tick(), { ran: true, failed: false });
  assert.ok(Number.isFinite(absentGateway.getState().parts.interoception.hunger));
  assert.ok(Number.isFinite(absentGateway.getState().parts.interoception.fullness));
  const declared = absentGateway.getSchema().reads.declared
    .filter((entry) => entry.consumer === 'interoception' && entry.source === 'energyBalance.leptinRelative');
  assert.deepEqual(declared, [{
    consumer: 'interoception',
    source: 'energyBalance.leptinRelative',
    unit: '1',
    timing: 'round-start',
    optionalPart: true,
    optionalField: true,
    fallback: null,
    validation: 'assembly',
  }]);

  const writeEnergyBalance = (name, fields, initialState) => {
    const file = join(app.dir, name);
    writeFileSync(file, noopStub({ id: 'energyBalance', initialState, fields }));
    return file;
  };
  const wrongUnit = writeEnergyBalance('energy-balance-wrong-unit.mjs', {
    leptinRelative: { unit: 'mm', mode: 'absolute' },
  }, { leptinRelative: 1 });
  await rejectReadContract(createBody({
    creationPath: writeCreation(app.dir, 'wrong-unit-energy-balance', [
      scriptPath(app.dir, wrongUnit),
      scriptPath(app.dir, interoceptionPath),
    ]),
    statePath: join(app.dir, 'wrong-unit-energy-balance-state.json'),
  }), { part: 'energyBalance', field: 'leptinRelative' });

  // optionalField allows a mounted energyBalance without the field; the reader treats it as neutral.
  const missingField = writeEnergyBalance('energy-balance-missing-field.mjs', {
    other: { unit: '1', mode: 'absolute' },
  }, { other: 0 });
  const missingState = join(app.dir, 'missing-field-energy-balance-state.json');
  await createBody({
    creationPath: writeCreation(app.dir, 'missing-field-energy-balance', [
      scriptPath(app.dir, missingField),
      scriptPath(app.dir, interoceptionPath),
    ]),
    statePath: missingState,
  });
  const missingGateway = app.track(startGateway({
    manifestPath: null,
    statePath: missingState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await missingGateway.ready;
  assert.deepEqual(await missingGateway.tick(), { ran: true, failed: false });
  assert.equal(missingGateway.getState().parts.interoception.hunger, 50);
  assert.equal(missingGateway.getState().parts.interoception.fullness, 0);

  const valid = writeEnergyBalance('energy-balance-valid.mjs', {
    leptinRelative: { unit: '1', mode: 'absolute' },
  }, { leptinRelative: 2 });
  const validCreationPath = join(app.dir, 'valid-energy-balance.json');
  writeJson(validCreationPath, {
    schemaVersion: 1,
    scripts: [scriptPath(app.dir, valid), scriptPath(app.dir, interoceptionPath)],
    parameters: {
      'interoception.hunger.leptinSuppressionGain': 10,
      'interoception.fullness.leptinGain': 12,
    },
  });
  const validState = join(app.dir, 'valid-energy-balance-state.json');
  await createBody({ creationPath: validCreationPath, statePath: validState });
  const validGateway = app.track(startGateway({
    manifestPath: null,
    statePath: validState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await validGateway.ready;
  assert.deepEqual(await validGateway.tick(), { ran: true, failed: false });
  assert.equal(validGateway.getState().parts.interoception.hunger, 40, 'L=2 lowers hunger with gain 10');
  assert.equal(validGateway.getState().parts.interoception.fullness, 12, 'L=2 raises fullness with gain 12');
});

test('reward validates optional energyBalance.leptinRelative reads and stays neutral when absent or missing', async (t) => {
  const app = fixture(t);

  const absentCreation = writeCreation(app.dir, 'reward-absent-energy-balance', [scriptPath(app.dir, rewardPath)]);
  const absentState = join(app.dir, 'reward-absent-energy-balance-state.json');
  await createBody({ creationPath: absentCreation, statePath: absentState });
  const absentGateway = app.track(startGateway({
    manifestPath: null,
    statePath: absentState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await absentGateway.ready;
  assert.deepEqual(await absentGateway.tick(), { ran: true, failed: false });
  const absentReward = absentGateway.getState().parts.reward;
  assert.ok(Number.isFinite(absentReward.wantingMm));
  assert.ok(Number.isFinite(absentReward.hedonicMm));
  assert.ok(Number.isFinite(absentReward.satietyMm));
  const declared = absentGateway.getSchema().reads.declared
    .filter((entry) => entry.consumer === 'reward' && entry.source === 'energyBalance.leptinRelative');
  assert.deepEqual(declared, [{
    consumer: 'reward',
    source: 'energyBalance.leptinRelative',
    unit: '1',
    timing: 'round-start',
    optionalPart: true,
    optionalField: true,
    fallback: null,
    validation: 'assembly',
  }]);

  const writeStub = (name, id, fields, initialState) => {
    const file = join(app.dir, name);
    writeFileSync(file, noopStub({ id, initialState, fields }));
    return file;
  };
  const writeEnergyBalance = (name, fields, initialState) => writeStub(name, 'energyBalance', fields, initialState);
  const duodenumExposure = () => writeStub('duodenum-exposure.mjs', 'duodenum', {
    nutrientExposure: { unit: 'kcal/min', mode: 'absolute' },
  }, { nutrientExposure: 8 });

  const wrongUnit = writeEnergyBalance('reward-energy-balance-wrong-unit.mjs', {
    leptinRelative: { unit: 'mm', mode: 'absolute' },
  }, { leptinRelative: 1 });
  await rejectReadContract(createBody({
    creationPath: writeCreation(app.dir, 'reward-wrong-unit-energy-balance', [
      scriptPath(app.dir, wrongUnit),
      scriptPath(app.dir, rewardPath),
    ]),
    statePath: join(app.dir, 'reward-wrong-unit-energy-balance-state.json'),
  }), { part: 'energyBalance', field: 'leptinRelative' });

  // optionalField allows a mounted energyBalance without the field; the reader treats it as neutral.
  const missingField = writeEnergyBalance('reward-energy-balance-missing-field.mjs', {
    other: { unit: '1', mode: 'absolute' },
  }, { other: 0 });
  const missingState = join(app.dir, 'reward-missing-field-energy-balance-state.json');
  await createBody({
    creationPath: writeCreation(app.dir, 'reward-missing-field-energy-balance', [
      scriptPath(app.dir, missingField),
      scriptPath(app.dir, rewardPath),
    ]),
    statePath: missingState,
  });
  const missingGateway = app.track(startGateway({
    manifestPath: null,
    statePath: missingState,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await missingGateway.ready;
  assert.deepEqual(await missingGateway.tick(), { ran: true, failed: false });
  const missingReward = missingGateway.getState().parts.reward;
  assert.equal(missingReward.wantingMm, 25);
  assert.equal(missingReward.hedonicMm, 15);
  assert.equal(missingReward.satietyMm, 0);

  const runWithLeptin = async (name, leptinRelative) => {
    const energyBalance = writeEnergyBalance(`${name}-energy-balance.mjs`, {
      leptinRelative: { unit: '1', mode: 'absolute' },
    }, { leptinRelative });
    const creationPath = join(app.dir, `${name}.json`);
    writeJson(creationPath, {
      schemaVersion: 1,
      scripts: [scriptPath(app.dir, energyBalance), scriptPath(app.dir, duodenumExposure()), scriptPath(app.dir, rewardPath)],
      parameters: {
        'reward.leptinMealSatietyGainMm': 20,
        'reward.leptinMealHedonicSuppressionGainMm': 15,
      },
    });
    const statePath = join(app.dir, `${name}-state.json`);
    await createBody({ creationPath, statePath });
    const gateway = app.track(startGateway({
      manifestPath: null,
      statePath,
      port: 0,
      autoTick: false,
      now: () => 0,
    }));
    await gateway.ready;
    assert.deepEqual(await gateway.tick(), { ran: true, failed: false });
    return gateway.getState().parts.reward;
  };

  const highLeptin = await runWithLeptin('reward-high-leptin', 2);
  const expectedHighSatiety = 48 * (1 - 2 ** (-1 / 40));
  const expectedHighHedonic = 18 + (15 - 18) * 2 ** (-1 / 25);
  assert.ok(Math.abs(highLeptin.satietyMm - expectedHighSatiety) < 1e-12, 'L=2 raises meal satiety target by 20');
  assert.ok(Math.abs(highLeptin.hedonicMm - expectedHighHedonic) < 1e-12, 'L=2 lowers meal hedonic target by 15');
  const highWantingTarget = Math.max(0, 25 - 0.55 * expectedHighSatiety);
  assert.ok(
    Math.abs(highLeptin.wantingMm - (highWantingTarget + (25 - highWantingTarget) * 2 ** (-1 / 8))) < 1e-12,
    'wanting follows updated satiety without a direct leptin term',
  );

  const lowLeptin = await runWithLeptin('reward-low-leptin', 0);
  const expectedLowSatiety = 8 * (1 - 2 ** (-1 / 40));
  const expectedLowHedonic = 48 + (15 - 48) * 2 ** (-1 / 25);
  assert.ok(Math.abs(lowLeptin.satietyMm - expectedLowSatiety) < 1e-12, 'L=0 lowers meal satiety target by 20');
  assert.ok(Math.abs(lowLeptin.hedonicMm - expectedLowHedonic) < 1e-12, 'L=0 raises meal hedonic target by 15');
  assert.ok(highLeptin.satietyMm > lowLeptin.satietyMm);
  assert.ok(highLeptin.hedonicMm < lowLeptin.hedonicMm);
  assert.ok(highLeptin.wantingMm < lowLeptin.wantingMm);
});

test('schema projects declared consumers, read timing and fields without declared consumers', async (t) => {
  const app = fixture(t);
  writeFileSync(join(app.dir, 'legacy.mjs'), `
export const id = 'legacy';
export const actionTypes = [];
export const initialState = { value: 0 };
export const fields = { value: { unit: '1', mode: 'absolute' } };
export function heartbeat(io) { io.write({ ...io.read('legacy') }); }
`);
  const manifestPath = writeManifest(app.dir, [
    scriptPath(app.dir, activityPath),
    scriptPath(app.dir, oxygenPath),
    './legacy.mjs',
  ]);
  const statePath = join(app.dir, 'schema-state.json');
  writeJson(statePath, checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }));
  const gateway = app.track(startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await gateway.ready;
  const schema = gateway.getSchema();

  assert.deepEqual(schema.reads.coverage.declaredModules, ['physicalActivity', 'bloodOxygen']);
  assert.match(schema.reads.coverage.note, /not proven unread/);
  assert.deepEqual(
    schema.reads.declared.filter((entry) => entry.consumer === 'physicalActivity'),
    [
      {
        consumer: 'physicalActivity',
        source: 'sexualResponse.remainingSexMin',
        unit: 'min',
        timing: 'round-start',
        optionalPart: true,
        optionalField: false,
        fallback: null,
        validation: 'assembly',
      },
      {
        consumer: 'physicalActivity',
        source: 'sexualResponse.arousalMm',
        unit: 'mm',
        timing: 'round-start',
        optionalPart: true,
        optionalField: false,
        fallback: null,
        validation: 'assembly',
      },
      {
        consumer: 'physicalActivity',
        source: 'sexualResponse.lastOrgasmAtSimMin',
        unit: 'min',
        timing: 'round-start',
        optionalPart: true,
        optionalField: false,
        fallback: null,
        validation: 'assembly',
      },
      {
        consumer: 'physicalActivity',
        source: 'pituitary.prolactinNgMl',
        unit: 'ng/mL',
        timing: 'round-start',
        optionalPart: true,
        optionalField: false,
        fallback: null,
        validation: 'assembly',
      },
    ],
  );
  assert.deepEqual(
    schema.reads.declared.filter((entry) => entry.consumer === 'bloodOxygen').map((entry) => entry.source),
    [
      'physicalActivity.remainingExerciseMin',
      'physicalActivity.intensity',
      'duodenum.nutrientExposure',
      'thyroid.thyroxineRelative',
      'sleep.sleeping',
      'sleep.sleepStage',
      'lungsVentilation.alveolarO2CapacityMlMin',
      'lungsVentilation.alveolarO2MlMin',
      'blood.maxOxygenDeliveryMlPerMin',
    ],
  );
  assert.deepEqual(schema.reads.config, [
    { consumer: 'physicalActivity', name: 'nsfwSexual', validation: 'shape-only' },
  ]);
  assert.deepEqual(schema.reads.functions, []);
  assert.deepEqual(schema.reads.scans, []);
  assert.deepEqual(schema.reads.fieldsWithoutDeclaredConsumer, [
    'physicalActivity.activityKind',
    'bloodOxygen.oxygenConsumptionMlMin',
    'bloodOxygen.oxygenSupplyMlMin',
    'bloodOxygen.spo2Percent',
    'bloodOxygen.oxygenDeficit',
    'bloodOxygen.basalOxygenDemandMlMin',
    'bloodOxygen.activityOxygenDemandMlMin',
    'bloodOxygen.digestionOxygenDemandMlMin',
    'bloodOxygen.basalOxygenModifier',
    'bloodOxygen.co2StoreMl',
    'bloodOxygen.co2ProductionMlMin',
    'bloodOxygen.co2EliminationMlMin',
    'bloodOxygen.paco2MmHg',
    'bloodOxygen.paco2DeviationMmHg',
    'bloodOxygen.hco3MmolL',
    'bloodOxygen.ph',
    'legacy.value',
  ]);
  assert.doesNotThrow(() => JSON.stringify(schema));
});

test('a female glucose body projects the generated sink reads through getSchema', async (t) => {
  const app = prepareGlucoseFixture(t, { mammary: true, glucosePath: femaleGlucosePath });
  const statePath = join(app.dir, 'female-state.json');
  await createBody({ creationPath: app.creationPath, statePath });
  const gateway = app.track(startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await gateway.ready;
  const schema = gateway.getSchema();
  assert.deepEqual(schema.reads.declared.filter((entry) => entry.consumer === 'glucose'), [
    {
      consumer: 'glucose',
      source: 'kidneyGlucose.excretionRequestG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: true,
      optionalField: false,
      fallback: 0,
      validation: 'assembly',
    },
    {
      consumer: 'glucose',
      source: 'liver.storageRequestG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: false,
      optionalField: false,
      validation: 'assembly',
    },
    {
      consumer: 'glucose',
      source: 'liver.glycogenCapacityG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: false,
      optionalField: true,
      fallback: null,
      validation: 'assembly',
    },
    {
      consumer: 'glucose',
      source: 'liver.glycogenG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: false,
      optionalField: true,
      fallback: null,
      validation: 'assembly',
    },
    {
      consumer: 'glucose',
      source: 'liver.storageG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: false,
      optionalField: true,
      fallback: null,
      validation: 'assembly',
    },
    {
      consumer: 'glucose',
      source: 'muscleGlucose.uptakeRequestG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: false,
      optionalField: false,
      validation: 'assembly',
    },
    {
      consumer: 'glucose',
      source: 'mammaryGlands.lactoseRequestG',
      unit: 'g',
      timing: 'round-start',
      optionalPart: true,
      optionalField: false,
      fallback: 0,
      validation: 'assembly',
    },
  ]);
  assert.equal(schema.reads.fieldsWithoutDeclaredConsumer.includes('liver.storageRequestG'), false);
});

test('the real blood oxygen script reads the declared fields in declaration order', () => {
  const parameters = loadParameters(new URL(
    '../organs/human-compartments/blood-oxygen/oxygen.parameters.json',
    import.meta.url,
  ));
  const seen = [];
  const writes = [];
  bloodOxygen.heartbeat({
    read(partId) {
      seen.push(partId);
      if (partId === 'physicalActivity') return { remainingExerciseMin: 30, intensity: 0.5 };
      return undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write(next) { writes.push(next); },
  });
  const expectedDemand = parameters['bloodOxygen.basalMlMin']
    + parameters['bloodOxygen.activityGainMlMin'] * 0.5;
  const expectedPh = parameters['bloodOxygen.carbonicPka'] + Math.log10(
    parameters['bloodOxygen.referenceHco3MmolL']
      / (parameters['bloodOxygen.co2SolubilityMmolPerLMmHg']
        * parameters['bloodOxygen.referencePaco2MmHg']),
  );
  assert.deepEqual(seen, [
    'bloodOxygen',
    'physicalActivity',
    'duodenum',
    'thyroid',
    'sleep',
    'lungsVentilation',
    'blood',
  ]);
  assert.deepEqual(bloodOxygen.reads.fields.map((entry) => entry.source), [
    'physicalActivity.remainingExerciseMin',
    'physicalActivity.intensity',
    'duodenum.nutrientExposure',
    'thyroid.thyroxineRelative',
    'sleep.sleeping',
    'sleep.sleepStage',
    'lungsVentilation.alveolarO2CapacityMlMin',
    'lungsVentilation.alveolarO2MlMin',
    'blood.maxOxygenDeliveryMlPerMin',
  ]);
  assert.deepEqual(writes, [{
    oxygenConsumptionMlMin: expectedDemand,
    oxygenSupplyMlMin: expectedDemand,
    spo2Percent: parameters['bloodOxygen.baselineSpo2Percent'],
    oxygenDeficit: 0,
    basalOxygenDemandMlMin: parameters['bloodOxygen.basalMlMin'],
    activityOxygenDemandMlMin: parameters['bloodOxygen.activityGainMlMin'] * 0.5,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    co2StoreMl: 0,
    co2ProductionMlMin: parameters['bloodOxygen.respiratoryQuotient'] * expectedDemand,
    co2EliminationMlMin: parameters['bloodOxygen.co2EliminationRatioAtReferencePaco2'] * expectedDemand,
    paco2MmHg: parameters['bloodOxygen.referencePaco2MmHg'],
    paco2DeviationMmHg: 0,
    hco3MmolL: parameters['bloodOxygen.referenceHco3MmolL'],
    ph: expectedPh,
  }]);
});

test('blood oxygen validates present sleep values instead of treating them as absent', () => {
  const parameters = loadParameters(new URL(
    '../organs/human-compartments/blood-oxygen/oxygen.parameters.json',
    import.meta.url,
  ));
  const basal = parameters['bloodOxygen.basalMlMin'];
  function round(sleep) {
    const writes = [];
    bloodOxygen.heartbeat({
      read(partId) {
        return partId === 'sleep' ? sleep : undefined;
      },
      actions: [],
      dt: 60,
      simulatedSeconds: 60,
      write(next) { writes.push(next); },
    });
    return writes.at(-1);
  }
  assert.equal(round({ sleeping: true, sleepStage: 'deep' }).oxygenConsumptionMlMin, basal * 0.85);
  assert.equal(round({ sleeping: true, sleepStage: 'light' }).oxygenConsumptionMlMin, basal * 0.9);
  assert.equal(round({ sleeping: false }).oxygenConsumptionMlMin, basal);
  // REM 与浅睡同属 0.9 档；awake 分期（模块写出的醒态）不进入睡眠代谢折减；
  // 旧档缺 sleepStage 时按兼容路径只凭 sleeping 折减，不抛错也不按未装载处理。
  assert.equal(round({ sleeping: true, sleepStage: 'rem' }).oxygenConsumptionMlMin, basal * 0.9);
  assert.equal(round({ sleeping: false, sleepStage: 'awake' }).oxygenConsumptionMlMin, basal);
  assert.equal(round({ sleeping: true }).oxygenConsumptionMlMin, basal * 0.9);
  assert.throws(() => round({ sleeping: 'yes', sleepStage: 'deep' }), /sleep\.sleeping/);
  assert.throws(() => round({ sleeping: true, sleepStage: 'dozing' }), /sleep\.sleepStage/);
  assert.throws(() => round('asleep'), /sleep must be an object/);
  assert.throws(() => round([]), /sleep must be an object/);
});

test('physical activity validates present sexual fields instead of treating them as absent', () => {
  function round(parts) {
    const writes = [];
    physicalActivity.heartbeat({
      read: (partId) => parts[partId],
      actions: [],
      dt: 60,
      simulatedSeconds: 60,
      write(next) { writes.push(next); },
    });
    return writes.at(-1);
  }

  assert.deepEqual(round({
    physicalActivity: { remainingExerciseMin: 30, intensity: 0.5 },
    sexualResponse: { remainingSexMin: 10, arousalMm: 50, lastOrgasmAtSimMin: null },
    pituitary: { prolactinNgMl: 20 },
  }), { remainingExerciseMin: 29, intensity: 0.5, activityKind: null });
  assert.deepEqual(round({
    physicalActivity: { remainingExerciseMin: 30, intensity: 0.5 },
  }), { remainingExerciseMin: 29, intensity: 0.5, activityKind: null });

  for (const parts of [
    {
      physicalActivity: { remainingExerciseMin: 30, intensity: 0.5 },
      sexualResponse: { remainingSexMin: 10, arousalMm: 'high', lastOrgasmAtSimMin: null },
    },
    {
      physicalActivity: { remainingExerciseMin: 30, intensity: 0.5 },
      sexualResponse: { remainingSexMin: 10, arousalMm: 50, lastOrgasmAtSimMin: 'never' },
    },
    {
      physicalActivity: { remainingExerciseMin: 30, intensity: 0.5 },
      pituitary: { prolactinNgMl: Number.NaN },
    },
    {
      physicalActivity: { remainingExerciseMin: 30, intensity: 0.5 },
      sexualResponse: { remainingSexMin: -1, arousalMm: 50, lastOrgasmAtSimMin: null },
    },
  ]) {
    assert.throws(() => round(parts), /physicalActivity:/);
  }
});

test('female and injection glucose variants run the declared sink reads', () => {
  const parts = {
    glucose: { glucoseMassG: 12.69 },
    kidneyGlucose: { excretionRequestG: 0 },
    liver: { glycogenCapacityG: 100, glycogenG: 80, storageG: 0, storageRequestG: 0 },
    muscleGlucose: { uptakeRequestG: 0 },
    mammaryGlands: { lactoseRequestG: 5 },
  };
  const transfers = [];
  const writes = [];
  femaleGlucose.heartbeat({
    read: (partId) => parts[partId],
    dt: 60,
    write(next) { writes.push(next); },
    transfer(...args) { transfers.push(args); },
  });
  assert.deepEqual(writes, [{
    glucoseMassG: 12.69 - 0.12,
    concentrationMgDl: 90,
    concentrationBasis: [1.88, 75],
    disposedGlucoseG: 0.12,
    excessMassG: 0,
  }]);
  assert.deepEqual(transfers, [['glucose', 'glucoseMassG', 'mammaryGlands', 'lactoseG', 5]]);

  assert.deepEqual(femaleGlucose.reads.fields, [
    {
      source: 'kidneyGlucose.excretionRequestG',
      unit: 'g',
      optionalPart: true,
      optionalField: false,
      fallback: 0,
    },
    {
      source: 'liver.storageRequestG',
      unit: 'g',
      optionalPart: false,
      optionalField: false,
    },
    {
      source: 'liver.glycogenCapacityG',
      unit: 'g',
      optionalPart: false,
      optionalField: true,
      fallback: null,
    },
    {
      source: 'liver.glycogenG',
      unit: 'g',
      optionalPart: false,
      optionalField: true,
      fallback: null,
    },
    {
      source: 'liver.storageG',
      unit: 'g',
      optionalPart: false,
      optionalField: true,
      fallback: null,
    },
    {
      source: 'muscleGlucose.uptakeRequestG',
      unit: 'g',
      optionalPart: false,
      optionalField: false,
    },
    {
      source: 'mammaryGlands.lactoseRequestG',
      unit: 'g',
      optionalPart: true,
      optionalField: false,
      fallback: 0,
    },
  ]);
  assert.deepEqual(glucose.reads.fields.map((entry) => entry.source), [
    'kidneyGlucose.excretionRequestG',
    'liver.storageRequestG',
    'liver.glycogenCapacityG',
    'liver.glycogenG',
    'liver.storageG',
    'muscleGlucose.uptakeRequestG',
  ]);
  assert.deepEqual(injectionGlucose.reads, glucose.reads);

  const injectionWrites = [];
  injectionGlucose.heartbeat({
    read: (partId) => (partId === 'glucose' ? { glucoseMassG: 12.69 } : parts[partId]),
    actions: [{ id: 'inject', type: 'inject_fluid', volumeMl: 100, glucoseG: 2 }],
    dt: 60,
    write(next) { injectionWrites.push(next); },
    transfer() {},
  });
  assert.equal(injectionWrites[0].glucoseMassG, 12.69 - 0.12 + 2);
});

test('interoception declares configuration, function, scan and last-published reads separately', () => {
  assert.equal(interoception.reads.scan, true);
  assert.deepEqual(interoception.reads.config, [
    'thermalProfile',
    'nsfwSexual',
    'nsfwLactation',
    'parameterOverride',
  ]);
  assert.deepEqual(interoception.reads.functions, ['getThermalProfile']);
  assert.deepEqual(interoception.reads.published, [
    {
      source: 'sexualDesire.cueDesireMm',
      unit: 'mm',
      optionalPart: true,
      fallback: 0,
    },
    {
      source: 'thermoregulation.feverSetpointOffsetC',
      unit: '°C',
      optionalPart: true,
      fallback: 0,
    },
    {
      source: 'thermoregulation.lutealSetpointOffsetC',
      unit: '°C',
      optionalPart: true,
      fallback: 0,
    },
    {
      source: 'feverDrive.pyrogenicDrive',
      unit: '1',
      optionalPart: true,
      fallback: 0,
    },
  ]);
});

test('interoception reads every declared published source with the real io', () => {
  const parts = {
    bloodOxygen: { oxygenDeficit: 0.2 },
    wings: {
      discomfortMm: 100,
      sensations: { ache: { intensityMm: 60, discomfort: true } },
    },
  };
  function round(cueDesireMm, scannedParts = parts) {
    const writes = [];
    const publishedReads = [];
    interoception.heartbeat({
      read(partId) {
        if (partId === undefined) return { simulatedSeconds: 60, parts: scannedParts };
        return scannedParts[partId];
      },
      readPublished(partId) {
        if (partId === 'sexualDesire') {
          return {
            get cueDesireMm() {
              publishedReads.push('sexualDesire.cueDesireMm');
              return cueDesireMm;
            },
          };
        }
        if (partId === 'thermoregulation') {
          return {
            get feverSetpointOffsetC() {
              publishedReads.push('thermoregulation.feverSetpointOffsetC');
              return 0.5;
            },
            get lutealSetpointOffsetC() {
              publishedReads.push('thermoregulation.lutealSetpointOffsetC');
              return 0.3;
            },
          };
        }
        if (partId === 'feverDrive') {
          return {
            get pyrogenicDrive() {
              publishedReads.push('feverDrive.pyrogenicDrive');
              return 0.5;
            },
          };
        }
        return undefined;
      },
      getThermalProfile: () => ({
        baselineCoreC: 37,
        coreBandRelative: false,
        normalCoreMinC: 36.5,
        normalCoreMaxC: 37.5,
      }),
      dt: 60,
      simulatedSeconds: 60,
      write(next) { writes.push(next); },
    });
    return { written: writes.at(-1), publishedReads };
  }
  const scanned = round(undefined);
  assert.deepEqual(
    scanned.publishedReads,
    interoception.reads.published.map((entry) => entry.source),
  );
  assert.deepEqual(
    { dyspneaMm: scanned.written.dyspneaMm, discomfort: scanned.written.discomfort, painMm: scanned.written.painMm },
    { dyspneaMm: 20, discomfort: 100, painMm: 20 },
  );
  const withoutCue = round(undefined, { bloodOxygen: { oxygenDeficit: 0.2 } });
  const withCue = round(10, { bloodOxygen: { oxygenDeficit: 0.2 } });
  assert.equal(withCue.written.libidoMm - withoutCue.written.libidoMm, 10);
});

test('dsh-7ih.11 (M4): meal-lipids runs with string manifest and rejects object entries missing io.call before creation', async (t) => {
  const { dir, track } = fixture(t);
  const lipidManifestPath = real('organs/presets/human-lipid/body-modules.json');
  const parsedLipid = readManifest(lipidManifestPath);
  const resolvedScripts = parsedLipid.scripts
    .map((entry) => fileURLToPath(entry.url))
    .filter((absPath) => existsSync(absPath));
  const resolvedStartup = parsedLipid.initializers
    .map((entry) => fileURLToPath(entry))
    .filter((absPath) => existsSync(absPath));
  const rel = (absPath) => relative(dir, absPath);
  const mealLipidsTarget = real('organs/human-compartments/lipid-circulation/meal-lipids.ts');
  const replaceMealLipids = (replacement) => resolvedScripts.map((s) => (s === mealLipidsTarget ? replacement : rel(s)));

  const createFromScripts = async (name, scripts) => {
    const manifestPath = join(dir, `${name}.manifest.json`);
    const creationPath = join(dir, `${name}.create.json`);
    const statePath = join(dir, `${name}.state.json`);
    const spec = {
      schemaVersion: 1,
      startupScripts: resolvedStartup.map(rel),
      scripts,
    };
    writeJson(manifestPath, spec);
    writeJson(creationPath, spec);
    await createBody({ creationPath, statePath, now: () => 0 });
    return { manifestPath, statePath };
  };

  // 1. String entry: creates archive, starts gateway, and advances two ticks cleanly.
  const valid = await createFromScripts('string', resolvedScripts.map(rel));
  const gateway = track(startGateway({
    manifestPath: valid.manifestPath,
    statePath: valid.statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await gateway.ready;
  assert.deepEqual(await gateway.tick(), { ran: true, failed: false });
  assert.deepEqual(await gateway.tick(), { ran: true, failed: false });
  assert.equal(gateway.getState().simulatedSeconds, 120);

  // 2. Object entry with { path } only, explicit DI inject, or spoofing inject: { call: ... }:
  //    all lack top-level io.call and must reject BEFORE creating an archive.
  const mealRel = rel(mealLipidsTarget);
  const rejectedConfigs = [
    ['path-only', { path: mealRel }],
    ['explicit-inject', { path: mealRel, inject: { storageCapacityG: ['adipose', 'storageCapacityG'] } }],
    ['spoof-call-alias', { path: mealRel, inject: { call: ['adipose', 'storageCapacityG'] } }],
  ];
  for (const [label, entry] of rejectedConfigs) {
    const statePath = join(dir, `${label}.state.json`);
    await assert.rejects(
      createFromScripts(label, replaceMealLipids(entry)),
      /Body module "lipidCirculation" reads\.functions "call" is not exposed by the io interface/,
    );
    assert.equal(existsSync(statePath), false, `${label}: must not write archive on failed assembly`);
  }

  // 3. Valid DI module declaring reads.functions: ['cap'] with inject: { cap: ['adipose', 'capacityG'] } succeeds on round 1.
  const diProbePath = join(dir, 'di-probe.mjs');
  writeFileSync(diProbePath, `
    export const id = 'diProbe';
    export const initialState = { seenCapacityG: null };
    export const fields = { seenCapacityG: { unit: 'g', mode: 'absolute' } };
    export const reads = { functions: ['cap'] };
    export function heartbeat(io) {
      io.write({ seenCapacityG: io.functions.cap() });
    }
  `);
  const diScripts = [...resolvedScripts.map(rel), { path: rel(diProbePath), inject: { cap: ['adipose', 'capacityG'] } }];
  const diValid = await createFromScripts('di-valid', diScripts);
  const diGateway = track(startGateway({
    manifestPath: diValid.manifestPath,
    statePath: diValid.statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  }));
  await diGateway.ready;
  assert.deepEqual(await diGateway.tick(), { ran: true, failed: false });
  assert.ok(diGateway.getState().parts.diProbe.seenCapacityG > 0);
});
