import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertJsonValue } from '../json-safe.js';
import { loadParameters, setWorkerParameterConfig } from '../lib/parameters.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/brain/autonomic.ts';

const parametersUrl = new URL(
  '../organs/human-organs/brain/autonomic.parameters.json',
  import.meta.url,
);
const moduleUrl = new URL('../organs/human-organs/brain/autonomic.ts', import.meta.url);
let moduleSequence = 0;

async function importModule(parameters = {}, options = {}) {
  moduleSequence += 1;
  setWorkerParameterConfig({ parameters, ...options });
  return import(`${moduleUrl.href}?case=${moduleSequence}`);
}

function close(actual, expected, label, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
}

function round({
  state = initialState,
  sleep,
  physicalActivity,
  glucose,
  bloodOxygen,
  blood,
  bodyFluid,
  thermoregulation,
  interoception,
  bladder,
  colon,
  sexualResponse,
  ovaries,
  testes,
  pituitary,
  reward,
  actions = [],
  dt = 60,
  simulatedSeconds = 60,
  beat = heartbeat,
  sink = null,
} = {}) {
  let written;
  beat({
    read: (partId) => {
      if (partId === 'autonomic') return state;
      if (partId === 'sleep') return sleep;
      if (partId === 'physicalActivity') return physicalActivity;
      if (partId === 'glucose') return glucose;
      if (partId === 'bloodOxygen') return bloodOxygen;
      if (partId === 'blood') return blood;
      if (partId === 'bodyFluid') return bodyFluid;
      if (partId === 'thermoregulation') return thermoregulation;
      if (partId === 'interoception') return interoception;
      if (partId === 'bladder') return bladder;
      if (partId === 'colon') return colon;
      if (partId === 'sexualResponse') return sexualResponse;
      if (partId === 'ovaries') return ovaries;
      if (partId === 'testes') return testes;
      if (partId === 'pituitary') return pituitary;
      if (partId === 'reward') return reward;
      return undefined;
    },
    actions,
    dt,
    simulatedSeconds,
    write: (next) => {
      written = next;
      if (sink !== null) sink.push(next);
    },
  });
  return written;
}

test('autonomic exports contract including set_posture and posture field, with unset gate and design parameters', () => {
  assert.equal(id, 'autonomic');
  assert.deepEqual(actionTypes, ['set_posture']);
  assert.deepEqual(initialState, {
    sympatheticMm: 0,
    parasympatheticMm: 20,
    startleActive: false,
    posture: null,
  });
  assert.deepEqual(fields, {
    sympatheticMm: { unit: 'mm', mode: 'absolute' },
    parasympatheticMm: { unit: 'mm', mode: 'absolute' },
    startleActive: { unit: '1', mode: 'absolute' },
    posture: { unit: '1', mode: 'absolute' },
  });

  const file = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  assert.equal(file.owner, 'autonomic');
  assert.equal(file.parameters.length, 32);
  for (const param of file.parameters) {
    assert.ok(param.source === null || param.source === 'SRC-SOMERS-1993', `${param.id}: source`);
    if (param.id === 'autonomic.baroreflexGainScale') {
      assert.equal(param.status, 'unset');
      assert.equal(param.value, null);
    } else {
      assert.equal(param.status, 'design', `${param.id}: status`);
    }
  }
  const newDefaults = {
    'autonomic.baroreflexSetpointSystolicMmHg': [120, 'mmHg'],
    'autonomic.baroreflexSystolicGainMmPerMmHg': [0.9, 'mm/mmHg'],
    'autonomic.baroreflexParasympatheticGainMmPerMmHg': [0.5, 'mm/mmHg'],
    'autonomic.baroreflexVolumeGainMmHgPerRelative': [80, 'mmHg/1'],
    'autonomic.baroreflexReferencePlasmaVolumeMl': [2500, 'mL'],
    'autonomic.baroreflexExerciseSetpointGainMmHg': [80, 'mmHg'],
    'autonomic.baroreflexSleepSetpointOffsetMmHg': [17, 'mmHg'],
    'autonomic.baroreflexPostureVolumeEquivalentRelative': [0.15, '1'],
    'autonomic.postureSittingStressRelative': [0.5, '1'],
  };
  for (const [paramId, [value, unit]] of Object.entries(newDefaults)) {
    const parameter = file.parameters.find((entry) => entry.id === paramId);
    assert.ok(parameter, `${paramId} must be declared`);
    assert.equal(parameter.value, value, `${paramId}: value`);
    assert.equal(parameter.unit, unit, `${paramId}: unit`);
    assert.equal(parameter.status, 'design', `${paramId}: status`);
    assert.equal(parameter.source, null, `${paramId}: source`);
  }
  const loaded = loadParameters(parametersUrl);
  assert.equal(loaded['autonomic.startleBurstMm'], 85);
  assert.equal(loaded['autonomic.baroreflexGainScale'], null);
});

test('awake resting baseline stays at zero sympatheticMm while sleep elevates parasympatheticMm', () => {
  const resting = round();
  assert.equal(resting.sympatheticMm, 0);
  assert.equal(resting.parasympatheticMm, 20);
  assert.equal(resting.startleActive, false);

  const deepSleeping = round({
    sleep: { sleeping: true, sleepStage: 'deep' },
  });
  assert.equal(deepSleeping.sympatheticMm, 0);
  assert.ok(deepSleeping.parasympatheticMm > 20, 'deep sleep raises parasympathetic tone');
});

test('emergency crisis during sleep triggers immediate startle burst and decays gradually after crisis clears', () => {
  const startled = round({
    state: { sympatheticMm: 0, parasympatheticMm: 70, startleActive: false },
    sleep: { sleeping: true, sleepStage: 'deep' },
    interoception: { dyspneaMm: 95 },
  });
  assert.ok(startled.sympatheticMm >= 85);
  assert.equal(startled.startleActive, true);
  assert.ok(startled.parasympatheticMm < 70);

  const afterDecay = round({
    state: startled,
    sleep: { sleeping: false, sleepStage: 'awake' },
    dt: 12 * 60,
  });
  assert.ok(afterDecay.sympatheticMm < startled.sympatheticMm);
  assert.ok(afterDecay.sympatheticMm >= 10);
  assert.equal(afterDecay.startleActive, true);

  const cleared = round({
    state: { sympatheticMm: 12, parasympatheticMm: 18, startleActive: true },
    sleep: { sleeping: false, sleepStage: 'awake' },
    dt: 30 * 60,
  });
  assert.ok(cleared.sympatheticMm < 10);
  assert.equal(cleared.startleActive, false);
});

test('physiological stressors (exercise, hypoglycemia, hypoxia, hypotension, cold) drive sympatheticMm and stay JSON-safe', () => {
  const exercise = round({ physicalActivity: { remainingExerciseMin: 15, intensity: 1 }, dt: 5 * 60 });
  const hypo = round({ glucose: { concentrationMgDl: 55 }, dt: 5 * 60 });
  const hypoxia = round({ bloodOxygen: { oxygenDeficit: 0.5 }, dt: 5 * 60 });
  const hypotension = round({ blood: { systolicMmHg: 75 }, dt: 5 * 60 });
  const cold = round({ thermoregulation: { coreTemperatureC: 35 }, dt: 5 * 60 });

  for (const state of [exercise, hypo, hypoxia, hypotension, cold]) {
    assert.ok(state.sympatheticMm > 20, `expected sympatheticMm > 20, got ${state.sympatheticMm}`);
    assert.ok(Number.isFinite(state.sympatheticMm));
    assert.ok(Number.isFinite(state.parasympatheticMm));
    assertJsonValue(state);
  }
});

test('autonomic timing: ignores startle when awake, avoids overnight 74 mg/dL & 36.55 C false triggers, and differentiates sleep entry & REM', () => {
  const awakeStartleIgnored = round({
    sleep: { sleeping: false, sleepStage: 'awake' },
    actions: [{ type: 'wake_up', startle: true }],
  });
  assert.equal(awakeStartleIgnored.sympatheticMm, 0);
  assert.equal(awakeStartleIgnored.startleActive, false);

  const overnightSteadySleep = round({
    sleep: { sleeping: true, sleepStage: 'deep' },
    glucose: { concentrationMgDl: 74 },
    thermoregulation: { coreTemperatureC: 36.55, setpointC: 36.55 },
    blood: { systolicMmHg: 103 },
  });
  assert.equal(overnightSteadySleep.sympatheticMm, 0, 'overnight fasting 74 mg/dL and 36.55 C sleep must not spike sympathetic');

  const remSleep = round({
    state: { sympatheticMm: 0, parasympatheticMm: 70, startleActive: false },
    sleep: { sleeping: true, sleepStage: 'rem' },
    dt: 5 * 60,
  });
  assert.ok(remSleep.sympatheticMm > 5 && remSleep.sympatheticMm <= 10);
  assert.equal(remSleep.startleActive, false);

  const enteringSleep = round({
    state: { sympatheticMm: 50, parasympatheticMm: 20, startleActive: false },
    sleep: { sleeping: false, sleepStage: 'awake' },
    physicalActivity: { remainingExerciseMin: 10, intensity: 0.8 },
    actions: [{ type: 'sleep' }],
    dt: 60,
  });
  assert.ok(enteringSleep.sympatheticMm < 50, 'sleep entry stops exercise drive immediately');
  assert.ok(enteringSleep.parasympatheticMm > 20, 'sleep entry immediately begins shifting parasympathetic upward');
});


test('only a valid orgasm triggers sympathetic burst and afterglow raises parasympathetic tone', () => {
  const belowThreshold = round({
    sexualResponse: { arousalMm: 60, lastOrgasmAtSimMin: null, afterglowMm: 0 },
    actions: [{ type: 'orgasm' }],
  });
  assert.equal(belowThreshold.sympatheticMm, 0);

  const released = round({
    sexualResponse: { arousalMm: 80, lastOrgasmAtSimMin: null, afterglowMm: 0 },
    actions: [{ type: 'orgasm' }],
  });
  assert.equal(released.sympatheticMm, 70);

  const resting = round({
    sexualResponse: { arousalMm: 0, lastOrgasmAtSimMin: null, afterglowMm: 0 },
    pituitary: { oxytocinPgMl: 2 },
    reward: { hedonicMm: 15 },
  });
  const afterglow = round({
    sexualResponse: { arousalMm: 0, lastOrgasmAtSimMin: 1, afterglowMm: 80 },
    pituitary: { oxytocinPgMl: 2 },
    reward: { hedonicMm: 15 },
  });
  assert.ok(afterglow.parasympatheticMm > resting.parasympatheticMm);
});

const HALF_MINUS = (minutes, halfTimeMin) => Math.pow(0.5, minutes / halfTimeMin);
const RISE = HALF_MINUS(1, 2);
const SLEEP_RISE = 1 - RISE;
const PROGRESS = 1 - RISE;

test('baroreflex gate off keeps legacy hypotension drive and ignores reflex inputs', () => {
  const legacy = round({ blood: { systolicMmHg: 75 }, dt: 60 });
  const expectedSymp = (2.5 * (90 - 75)) * PROGRESS;
  const paraTarget = 20 * (1 - 0.8 * (expectedSymp / 100));
  const expectedPara = paraTarget + (20 - paraTarget) * RISE;
  close(legacy.sympatheticMm, expectedSymp, 'legacy hypotension sympathetic');
  close(legacy.parasympatheticMm, expectedPara, 'legacy hypotension parasympathetic');
  assert.equal(legacy.posture, null);

  const garbageFluid = round({
    blood: { systolicMmHg: 75 },
    bodyFluid: { plasmaVolumeMl: Number.NaN },
    dt: 60,
  });
  assert.deepEqual(garbageFluid, legacy);

  const standingIgnored = round({
    blood: { systolicMmHg: 75 },
    state: { ...initialState, posture: 'standing' },
    dt: 60,
  });
  assert.equal(standingIgnored.sympatheticMm, legacy.sympatheticMm);
  assert.equal(standingIgnored.parasympatheticMm, legacy.parasympatheticMm);
  assert.equal(standingIgnored.posture, 'standing');
});

test('baroreflex gate open computes intake error, replaces legacy hypotension drive, and applies posture/volume/sleep/exercise setpoints', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'autonomic.baroreflexGainScale': 1 });
  const beat = module.heartbeat;

  // low BP 75 mmHg, PV 2500 -> error 45 -> sympDelta 40.5, paraDelta -22.5 (target 0); legacy hypotensionDrive is 0.
  const lowBp = round({ beat, blood: { systolicMmHg: 75 }, bodyFluid: { plasmaVolumeMl: 2500 }, dt: 60 });
  close(lowBp.sympatheticMm, 40.5 * PROGRESS, 'low BP sympDelta target');
  close(lowBp.parasympatheticMm, 20 * RISE, 'low BP para target zero');
  const legacyLow = round({ blood: { systolicMmHg: 75 }, dt: 60 });
  assert.ok(lowBp.sympatheticMm > legacyLow.sympatheticMm, 'no double count of old hypotensionDrive');
  assert.ok(lowBp.sympatheticMm < 22.8, 'would exceed if legacy drive were also added');

  // PV 2250 (10% deficit): error 8 -> sympDelta 7.2, paraDelta -4 (para inner 16)
  const deficit = round({ beat, blood: { systolicMmHg: 120 }, bodyFluid: { plasmaVolumeMl: 2250 }, dt: 60 });
  close(deficit.sympatheticMm, 7.2 * PROGRESS, 'volume deficit symp');
  const deficitParaTarget = 16 * (1 - 0.8 * (deficit.sympatheticMm / 100));
  close(deficit.parasympatheticMm, deficitParaTarget + (20 - deficitParaTarget) * RISE, 'volume deficit para');

  // PV 3000 (20% load): error -16 -> symp target 0, paraDelta +8 (para inner 28)
  const load = round({ beat, blood: { systolicMmHg: 120 }, bodyFluid: { plasmaVolumeMl: 3000 }, dt: 60 });
  assert.equal(load.sympatheticMm, 0);
  close(load.parasympatheticMm, 28 + (20 - 28) * RISE, 'volume load para');

  // posture stress: standing 1 * 0.15 -> error 12; sitting 0.5 * 0.15 -> error 6
  const standing = round({
    beat,
    state: { ...initialState, posture: 'standing' },
    blood: { systolicMmHg: 120 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    dt: 60,
  });
  close(standing.sympatheticMm, 10.8 * PROGRESS, 'standing symp');
  const standingParaTarget = 14 * (1 - 0.8 * (standing.sympatheticMm / 100));
  close(standing.parasympatheticMm, standingParaTarget + (20 - standingParaTarget) * RISE, 'standing para');
  const sitting = round({
    beat,
    state: { ...initialState, posture: 'sitting' },
    blood: { systolicMmHg: 120 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    dt: 60,
  });
  close(sitting.sympatheticMm, 5.4 * PROGRESS, 'sitting symp');
  const sittingParaTarget = 17 * (1 - 0.8 * (sitting.sympatheticMm / 100));
  close(sitting.parasympatheticMm, sittingParaTarget + (20 - sittingParaTarget) * RISE, 'sitting para');
  assert.ok(standing.sympatheticMm > sitting.sympatheticMm);
  const unknownPosture = round({
    beat,
    state: { ...initialState, posture: 'prone' },
    blood: { systolicMmHg: 120 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    dt: 60,
  });
  assert.equal(unknownPosture.sympatheticMm, 0);
  assert.equal(unknownPosture.parasympatheticMm, 20);

  // sleep setpoint 120 - 17 = 103: SBP 103 yields zero error (awake SBP 103 would yield positive error)
  const sleeping = round({
    beat,
    sleep: { sleeping: true, sleepStage: 'deep' },
    blood: { systolicMmHg: 103 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    dt: 60,
  });
  assert.equal(sleeping.sympatheticMm, 0);
  close(sleeping.parasympatheticMm, 75 + (20 - 75) * RISE, 'deep sleep base para without error');
  const awakeAt103 = round({
    beat,
    blood: { systolicMmHg: 103 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    dt: 60,
  });
  assert.ok(awakeAt103.sympatheticMm > 0, 'awake SBP 103 is below the awake setpoint');

  // exercise I=1: setpoint 120 + 80 = 200, SBP 120 -> sympDelta 72 + exerciseDrive 65 -> clamped 100
  const exercise = round({
    beat,
    physicalActivity: { remainingExerciseMin: 10, intensity: 1 },
    blood: { systolicMmHg: 120 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    dt: 60,
  });
  close(exercise.sympatheticMm, 100 * PROGRESS, 'exercise clamped target');
  close(exercise.parasympatheticMm, 20 * RISE, 'exercise para target zero');

  // same-round sleep action suppresses exercise drive and uses sleep setpoint 103 with light-sleep para base 60
  const sleepEntryWithExercise = round({
    beat,
    sleep: { sleeping: false, sleepStage: 'awake' },
    physicalActivity: { remainingExerciseMin: 10, intensity: 1 },
    blood: { systolicMmHg: 120 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    actions: [{ type: 'sleep' }],
    dt: 60,
  });
  assert.equal(sleepEntryWithExercise.sympatheticMm, 0);
  close(sleepEntryWithExercise.parasympatheticMm, 68.5 + (20 - 68.5) * RISE, 'sleep entry para with error -17');
  assertJsonValue(lowBp);
  assertJsonValue(standing);
  assertJsonValue(exercise);
});

test('baroreflex wake handoff snaps parasympatheticMm to the awake target only when the gate is open', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'autonomic.baroreflexGainScale': 1 });
  const wakeState = { sympatheticMm: 0, parasympatheticMm: 60, startleActive: false, posture: null };
  const options = {
    state: wakeState,
    sleep: { sleeping: true, sleepStage: 'light' },
    blood: { systolicMmHg: 103 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    actions: [{ type: 'wake_up' }],
    dt: 60,
  };
  const gated = round({ ...options, beat: module.heartbeat });
  assert.equal(gated.sympatheticMm, 0);
  assert.equal(gated.parasympatheticMm, 20, 'wake handoff snaps to awake target 20 instead of filtering from 60');

  const legacy = round(options);
  close(legacy.parasympatheticMm, 20 + (60 - 20) * RISE, 'gate off keeps legacy filter');

  const sleepEntry = round({
    beat: module.heartbeat,
    state: { ...wakeState, parasympatheticMm: 20 },
    sleep: { sleeping: false, sleepStage: 'awake' },
    blood: { systolicMmHg: 103 },
    bodyFluid: { plasmaVolumeMl: 2500 },
    actions: [{ type: 'sleep' }],
    dt: 60,
  });
  close(sleepEntry.parasympatheticMm, 60 + (20 - 60) * RISE, 'sleep entry uses normal filter, not handoff');
});

test('baroreflex gate open rejects invalid bodyFluid plasmaVolume without writing and treats zero volume as valid', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'autonomic.baroreflexGainScale': 1 });
  for (const [label, bodyFluid] of [
    ['NaN plasmaVolume', { plasmaVolumeMl: Number.NaN }],
    ['negative plasmaVolume', { plasmaVolumeMl: -1 }],
    ['string plasmaVolume', { plasmaVolumeMl: '2500' }],
    ['null bodyFluid', null],
    ['array bodyFluid', []],
  ]) {
    const sink = [];
    assert.throws(
      () => round({ beat: module.heartbeat, bodyFluid, blood: { systolicMmHg: 120 }, sink }),
      /bodyFluid/,
      label,
    );
    assert.equal(sink.length, 0, `${label}: no write`);
  }

  const missing = round({ beat: module.heartbeat, blood: { systolicMmHg: 120 }, dt: 60 });
  assert.equal(missing.sympatheticMm, 0);
  assert.equal(missing.parasympatheticMm, 20);
  const missingField = round({
    beat: module.heartbeat,
    bodyFluid: {},
    blood: { systolicMmHg: 120 },
    dt: 60,
  });
  assert.equal(missingField.sympatheticMm, 0);

  const zeroVolume = round({
    beat: module.heartbeat,
    bodyFluid: { plasmaVolumeMl: 0 },
    blood: { systolicMmHg: 120 },
    dt: 60,
  });
  close(zeroVolume.sympatheticMm, 72 * PROGRESS, 'zero PV is full relative deficit');
  assertJsonValue(zeroVolume);
});

test('set_posture updates only valid enum payloads and old archives without posture default to null', () => {
  const oldArchive = round({
    state: { sympatheticMm: 0, parasympatheticMm: 20, startleActive: false },
  });
  assert.equal(oldArchive.posture, null);

  const standing = round({
    state: oldArchive,
    actions: [{ type: 'set_posture', posture: 'standing' }],
  });
  assert.equal(standing.posture, 'standing');

  const invalidOnly = round({
    state: oldArchive,
    actions: [
      { type: 'set_posture', posture: 'prone' },
      { type: 'set_posture' },
      { type: 'set_posture', posture: 'SUPINE' },
      { type: 'wake_up' },
    ],
  });
  assert.equal(invalidOnly.posture, null);

  const validThenInvalid = round({
    state: oldArchive,
    actions: [
      { type: 'set_posture', posture: 'sitting' },
      { type: 'set_posture', posture: 'prone' },
    ],
  });
  assert.equal(validThenInvalid.posture, 'sitting');

  const lastValidWins = round({
    state: standing,
    actions: [
      { type: 'set_posture', posture: 'supine' },
      { type: 'set_posture', posture: 'sitting' },
    ],
  });
  assert.equal(lastValidWins.posture, 'sitting');

  const resetSupine = round({
    state: lastValidWins,
    actions: [{ type: 'set_posture', posture: 'supine' }],
  });
  assert.equal(resetSupine.posture, 'supine');
  assertJsonValue(resetSupine);
});

test('baroreflex parameter validation rejects bad gate overrides and old frozen parameter files fall back to closed legacy', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (const bad of [-1, Number.NaN, '1', true]) {
    await assert.rejects(
      importModule({ 'autonomic.baroreflexGainScale': bad }),
      /autonomic\.baroreflexGainScale/,
      `gate ${String(bad)}`,
    );
  }

  const file = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  const newIds = new Set([
    'autonomic.baroreflexGainScale',
    'autonomic.baroreflexSetpointSystolicMmHg',
    'autonomic.baroreflexSystolicGainMmPerMmHg',
    'autonomic.baroreflexParasympatheticGainMmPerMmHg',
    'autonomic.baroreflexVolumeGainMmHgPerRelative',
    'autonomic.baroreflexReferencePlasmaVolumeMl',
    'autonomic.baroreflexExerciseSetpointGainMmHg',
    'autonomic.baroreflexSleepSetpointOffsetMmHg',
    'autonomic.baroreflexPostureVolumeEquivalentRelative',
    'autonomic.postureSittingStressRelative',
  ]);
  const oldValues = Object.fromEntries(
    file.parameters
      .filter((parameter) => !newIds.has(parameter.id))
      .map((parameter) => [parameter.id, parameter.value]),
  );
  assert.equal(Object.hasOwn(oldValues, 'autonomic.baroreflexGainScale'), false);
  const thermalFile = JSON.parse(readFileSync(
    new URL('../organs/human-organs/brain/thermoregulation.parameters.json', import.meta.url),
    'utf8',
  ));
  const thermalValues = Object.fromEntries(
    thermalFile.parameters.map((parameter) => [parameter.id, parameter.value]),
  );
  const oldModule = await importModule({}, {
    parameterFiles: {
      'organs/human-organs/brain/autonomic.parameters.json': oldValues,
      'organs/human-organs/brain/thermoregulation.parameters.json': thermalValues,
    },
  });
  const frozenLegacy = round({
    beat: oldModule.heartbeat,
    blood: { systolicMmHg: 75 },
    dt: 60,
  });
  const currentLegacy = round({ blood: { systolicMmHg: 75 }, dt: 60 });
  assert.deepEqual(frozenLegacy, currentLegacy);
});
