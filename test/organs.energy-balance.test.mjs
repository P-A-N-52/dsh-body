import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue } from '../json-safe.js';
import { buildRecordedNutritionFromIntake } from '../lib/intake.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';

const moduleUrl = new URL(
  '../organs/human-compartments/energy-balance/energy-balance.ts',
  import.meta.url,
);

let moduleSequence = 0;

async function importModule(parameters = {}, profile) {
  moduleSequence += 1;
  setWorkerParameterConfig({
    parameters,
    ...(profile === undefined ? {} : { profile }),
  });
  return import(`${moduleUrl.href}?case=${moduleSequence}`);
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

const SLOW_PARAMS = {
  'energyBalance.kcalPerKgFatMass': 9000,
  'energyBalance.kcalPerKgLeanMass': 1800,
  'energyBalance.fatShareOfSurplus': 0.7,
  'energyBalance.fatShareOfDeficit': 0.8,
  'energyBalance.maxFatGainKgPerDay': 100,
  'energyBalance.maxFatLossKgPerDay': 100,
  'energyBalance.maxLeanGainKgPerDay': 100,
  'energyBalance.maxLeanLossKgPerDay': 100,
};

const FAT_OX_PARAMS = {
  'energyBalance.fatOxidationShareBase': 0.2,
  'energyBalance.fatOxidationActivityPeakIntensity': 0.5,
  'energyBalance.fatOxidationActivityGainBelowPeak': 0.4,
  'energyBalance.fatOxidationActivityLossAbovePeak': 0.8,
  'energyBalance.fatOxidationFastingGain': 0.5,
  'energyBalance.fatOxidationFastingHalfTimeMin': 100,
  'energyBalance.fatOxidationInsulinReferencePmolL': 60,
  'energyBalance.fatOxidationInsulinSuppressionGain': 0.2,
  'energyBalance.fatOxidationCortisolReferenceNmolL': 180,
  'energyBalance.fatOxidationCortisolGain': 0.1,
  'energyBalance.fatOxidationSympatheticGain': 0.2,
  'energyBalance.fatOxidationThyroxineGain': 0.1,
  'energyBalance.fatOxidationTrainingLoadGain': 0.3,
  'energyBalance.weirO2KcalPerL': 3.941,
  'energyBalance.weirCo2KcalPerL': 1.106,
  'energyBalance.rqFat': 0.7,
  'energyBalance.rqCarb': 1,
};

function runRound(heartbeat, {
  state,
  bloodOxygen = { oxygenConsumptionMlMin: 0 },
  physicalActivity,
  stomachGhrelin,
  pancreasEndocrine,
  adrenal,
  thyroid,
  autonomic,
  muscleCondition,
  actions = [],
  dt = 60,
} = {}) {
  const writes = [];
  const parts = {
    energyBalance: state,
    bloodOxygen,
    physicalActivity,
    stomachGhrelin,
    pancreasEndocrine,
    adrenal,
    thyroid,
    autonomic,
    muscleCondition,
  };
  heartbeat({
    read: (partId) => parts[partId],
    actions,
    dt,
    simulatedSeconds: 60,
    write: (next) => { writes.push(next); },
  });
  return { written: writes.at(-1), writes };
}

function expectRoundThrows(heartbeat, options, label) {
  const writes = [];
  const parts = {
    energyBalance: options.state,
    bloodOxygen: options.bloodOxygen !== undefined ? options.bloodOxygen : { oxygenConsumptionMlMin: 0 },
    physicalActivity: options.physicalActivity,
    stomachGhrelin: options.stomachGhrelin,
    pancreasEndocrine: options.pancreasEndocrine,
    adrenal: options.adrenal,
    thyroid: options.thyroid,
    autonomic: options.autonomic,
    muscleCondition: options.muscleCondition,
  };
  assert.throws(
    () => heartbeat({
      read: (partId) => parts[partId],
      actions: options.actions ?? [],
      dt: options.dt ?? 60,
      simulatedSeconds: 60,
      write: (next) => { writes.push(next); },
    }),
    /energyBalance/,
    label,
  );
  assert.equal(writes.length, 0, `${label}: must not write`);
}

const eatKnown = (energyKcal = 500, extra = {}) => ({
  type: 'eat',
  volumeMl: 300,
  energyKcal,
  mealKind: 'solid',
  ...extra,
});

function eatEstimated(energyKcal = 420) {
  const action = { type: 'eat', volumeMl: 250, energyKcal, mealKind: 'mixed' };
  return {
    ...action,
    recordedNutrition: buildRecordedNutritionFromIntake(action, { source: 'llm' }),
  };
}

test('energyBalance exports the compartment contract and default unconfigured state', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule();
  assert.equal(module.id, 'energyBalance');
  assert.deepEqual(module.actionTypes, ['eat', 'drink']);
  assert.deepEqual(Object.keys(module.fields).sort(), Object.keys(module.initialState).sort());
  for (const [field, declaration] of Object.entries(module.fields)) {
    assert.equal(declaration.mode, 'absolute', `${field} mode`);
    assert.equal(typeof declaration.unit, 'string', `${field} unit`);
    assert.equal(Object.hasOwn(declaration, 'transferIn'), false, `${field} has no transferIn`);
    assert.equal(Object.hasOwn(declaration, 'transferOut'), false, `${field} has no transferOut`);
    assert.equal(Object.hasOwn(module.initialState, field), true);
  }
  assert.equal(Object.hasOwn(module, 'resetOnStart'), false);
  assert.deepEqual(module.initialState, {
    intakeEnergyKcal: 0,
    estimatedIntakeEnergyKcal: 0,
    unaccountedIntakeCount: 0,
    expenditureEnergyKcal: 0,
    netEnergyKcal: 0,
    cumulativeEnergyBalanceKcal: 0,
    unallocatedEnergyKcal: 0,
    slowFatMassKg: null,
    slowLeanMassKg: null,
    slowBodyMassKg: null,
    slowMassChangeKg: null,
    fatOxidationKcal: null,
    fatOxidationShare: null,
    substrateUnassignedKcal: 0,
    fatOxidizedG: null,
    rqProxy: null,
    cumulativeFatOxidationKcal: null,
  });
  assert.deepEqual(
    module.reads.fields.map((entry) => [entry.source, entry.unit, entry.optionalPart]),
    [
      ['bloodOxygen.oxygenConsumptionMlMin', 'mL/min', true],
      ['physicalActivity.remainingExerciseMin', 'min', true],
      ['physicalActivity.intensity', '1', true],
      ['stomachGhrelin.minutesSinceEnergyIntake', 'min', true],
      ['pancreasEndocrine.insulinPmolL', 'pmol/L', true],
      ['adrenal.cortisolNmolL', 'nmol/L', true],
      ['thyroid.thyroxineRelative', '1', true],
      ['autonomic.sympatheticMm', 'mm', true],
      ['muscleCondition.trainingLoad', '1', true],
    ],
  );

  const { written } = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    // Feature is disabled, so malformed driver parts are never read.
    physicalActivity: 'not-an-object',
    stomachGhrelin: { minutesSinceEnergyIntake: Number.NaN },
    actions: [eatKnown(500), { type: 'drink', volumeMl: 250 }],
  });
  assertJsonValue(written);
  assert.equal(written.intakeEnergyKcal, 500);
  assert.equal(written.estimatedIntakeEnergyKcal, 0);
  assert.equal(written.unaccountedIntakeCount, 1);
  assertClose(written.expenditureEnergyKcal, 250 * 0.005 * 1, 'expenditure');
  assertClose(written.netEnergyKcal, 500 - 1.25, 'net');
  assertClose(written.cumulativeEnergyBalanceKcal, 498.75, 'cumulative');
  assertClose(written.unallocatedEnergyKcal, 498.75, 'unallocated');
  assert.equal(written.slowFatMassKg, null);
  assert.equal(written.slowLeanMassKg, null);
  assert.equal(written.slowBodyMassKg, null);
  assert.equal(written.slowMassChangeKg, null);
  assert.equal(written.fatOxidationKcal, null);
  assert.equal(written.fatOxidationShare, null);
  assertClose(written.substrateUnassignedKcal, 1.25, 'substrate unassigned');
  assert.equal(written.fatOxidizedG, null);
  assert.equal(written.rqProxy, null);
  assert.equal(written.cumulativeFatOxidationKcal, null);
});

test('intake sources distinguish known, estimated and unknown and count each valid action once', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule();
  const recordedUnknown = buildRecordedNutritionFromIntake(
    { type: 'eat', volumeMl: 200, mealKind: 'solid' },
    { source: 'llm' },
  );
  const actions = [
    eatKnown(500, { durationMin: 12 }),
    eatEstimated(300),
    { type: 'drink', volumeMl: 250, energyKcal: 0 },
    { type: 'drink', volumeMl: 250 },
    { type: 'eat', volumeMl: 200, energyKcal: 250, mealKind: 'solid', recordedNutrition: recordedUnknown },
    { type: 'eat', volumeMl: 100, energyKcal: -5, mealKind: 'solid' },
    { type: 'drink', volumeMl: 0, energyKcal: 100 },
  ];
  const first = runRound(module.heartbeat, { actions }).written;
  assert.equal(first.intakeEnergyKcal, 800);
  assert.equal(first.estimatedIntakeEnergyKcal, 300);
  assert.equal(first.unaccountedIntakeCount, 2);
  assert.equal(first.expenditureEnergyKcal, 0);
  assert.equal(first.netEnergyKcal, 800);

  const second = runRound(module.heartbeat, { state: first, actions: [] }).written;
  assert.equal(second.intakeEnergyKcal, 0);
  assert.equal(second.estimatedIntakeEnergyKcal, 0);
  assert.equal(second.unaccountedIntakeCount, 0);
  assert.equal(second.netEnergyKcal, 0);
  assert.equal(second.cumulativeEnergyBalanceKcal, 800);

  const recordedKnown = {
    ...eatKnown(999),
    recordedNutrition: buildRecordedNutritionFromIntake(
      { type: 'eat', volumeMl: 300, energyKcal: 200, mealKind: 'solid' },
      { source: 'direct' },
    ),
  };
  const preferred = runRound(module.heartbeat, { actions: [recordedKnown] }).written;
  assert.equal(preferred.intakeEnergyKcal, 200, 'recordedNutrition takes precedence over raw action energy');
  assert.equal(preferred.estimatedIntakeEnergyKcal, 0);
  assert.equal(preferred.unaccountedIntakeCount, 0);
});

test('bloodOxygen is optional but a loaded invalid reading rejects the round without writing', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule();
  const missing = runRound(module.heartbeat, { bloodOxygen: undefined }).written;
  assert.equal(missing.expenditureEnergyKcal, 0);

  for (const [label, bloodOxygen] of [
    ['missing field', {}],
    ['negative', { oxygenConsumptionMlMin: -1 }],
    ['NaN', { oxygenConsumptionMlMin: Number.NaN }],
    ['infinite', { oxygenConsumptionMlMin: Number.POSITIVE_INFINITY }],
    ['string', { oxygenConsumptionMlMin: '250' }],
    ['null part', null],
    ['array part', []],
  ]) {
    expectRoundThrows(module.heartbeat, { bloodOxygen }, label);
  }
});

test('slow tissue conversion updates fat and lean with conservation and rate limits', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(SLOW_PARAMS, { weightKg: 75, bodyFatPercent: 20 });
  assert.equal(module.initialState.slowFatMassKg, 15);
  assert.equal(module.initialState.slowLeanMassKg, 60);
  assert.equal(module.initialState.slowBodyMassKg, 75);
  assert.equal(module.initialState.slowMassChangeKg, 0);

  const surplus = runRound(module.heartbeat, { actions: [eatKnown(100)] }).written;
  const fatGain = 100 * 0.7 / 9000;
  const leanGain = 100 * 0.3 / 1800;
  assertClose(surplus.slowFatMassKg, 15 + fatGain, 'fat gain');
  assertClose(surplus.slowLeanMassKg, 60 + leanGain, 'lean gain');
  assertClose(surplus.slowBodyMassKg, 75 + fatGain + leanGain, 'body mass');
  assertClose(surplus.slowMassChangeKg, fatGain + leanGain, 'mass change');
  assertClose(surplus.unallocatedEnergyKcal, 0, 'no unallocated energy', 1e-9);
  assertClose(
    surplus.unallocatedEnergyKcal + (surplus.slowFatMassKg - 15) * 9000
      + (surplus.slowLeanMassKg - 60) * 1800,
    surplus.netEnergyKcal,
    'conservation on surplus',
  );
  assertJsonValue(surplus);

  const deficit = runRound(module.heartbeat, {
    state: surplus,
    bloodOxygen: { oxygenConsumptionMlMin: 20000 },
  }).written;
  const deficitKcal = -deficit.netEnergyKcal;
  assertClose(deficitKcal, 100, '100 kcal deficit');
  const fatLoss = deficitKcal * 0.8 / 9000;
  const leanLoss = deficitKcal * 0.2 / 1800;
  assertClose(deficit.slowFatMassKg, surplus.slowFatMassKg - fatLoss, 'fat loss');
  assertClose(deficit.slowLeanMassKg, surplus.slowLeanMassKg - leanLoss, 'lean loss');
  assertClose(deficit.unallocatedEnergyKcal, 0, 'no unallocated deficit', 1e-9);
  assertClose(
    (deficit.slowFatMassKg - surplus.slowFatMassKg) * 9000
      + (deficit.slowLeanMassKg - surplus.slowLeanMassKg) * 1800,
    deficit.netEnergyKcal,
    'conservation on deficit',
  );

  const limitedParams = {
    ...SLOW_PARAMS,
    'energyBalance.maxFatGainKgPerDay': 0.6,
    'energyBalance.maxLeanGainKgPerDay': 0.3,
  };
  const limited = await importModule(limitedParams, { weightKg: 75, bodyFatPercent: 20 });
  const clamped = runRound(limited.heartbeat, { actions: [eatKnown(100)] }).written;
  const dtDay = 1 / 1440;
  assertClose(clamped.slowFatMassKg - 15, 0.6 * dtDay, 'fat rate limit');
  assertClose(clamped.slowLeanMassKg - 60, 0.3 * dtDay, 'lean rate limit');
  const allocatedKcal = 0.6 * dtDay * 9000 + 0.3 * dtDay * 1800;
  assertClose(clamped.unallocatedEnergyKcal, 100 - allocatedKcal, 'rate-limit unallocated');
  assertClose(
    allocatedKcal + clamped.unallocatedEnergyKcal,
    clamped.netEnergyKcal,
    'conservation under rate limits',
  );

  const floorState = {
    ...module.initialState,
    slowFatMassKg: 0.001,
    slowLeanMassKg: 0.001,
    slowBodyMassKg: 0.002,
    slowMassChangeKg: 0,
  };
  const floored = runRound(limited.heartbeat, {
    state: floorState,
    bloodOxygen: { oxygenConsumptionMlMin: 200000 },
    actions: [],
  }).written;
  assertClose(floored.netEnergyKcal, -1000, 'large deficit');
  assert.equal(floored.slowFatMassKg, 0);
  assert.equal(floored.slowLeanMassKg, 0);
  assert.equal(floored.slowBodyMassKg, 0);
  assertClose(floored.unallocatedEnergyKcal, -1000 + 0.001 * 9000 + 0.001 * 1800, 'floor unallocated');
  assertClose(
    floored.unallocatedEnergyKcal + (floored.slowFatMassKg - 0.001) * 9000
      + (floored.slowLeanMassKg - 0.001) * 1800,
    floored.netEnergyKcal,
    'conservation at inventory floor',
  );
  assertJsonValue(floored);
});

test('slow tissue conversion stays disabled unless all eight parameters and body fat are known', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const partial = await importModule(
    { ...SLOW_PARAMS, 'energyBalance.maxLeanLossKgPerDay': null },
    { weightKg: 75, bodyFatPercent: 20 },
  );
  const partialResult = runRound(partial.heartbeat, {
    state: partial.initialState,
    actions: [eatKnown(500)],
  }).written;
  assert.deepEqual(partialResult.slowFatMassKg, 15);
  assert.deepEqual(partialResult.slowLeanMassKg, 60);
  assert.deepEqual(partialResult.slowBodyMassKg, 75);
  assert.equal(partialResult.slowMassChangeKg, 0);
  assertClose(partialResult.unallocatedEnergyKcal, 500, 'partial params unallocated = net');

  const unknownBodyFat = await importModule(SLOW_PARAMS, { weightKg: 75, bodyFatPercent: null });
  assert.equal(unknownBodyFat.initialState.slowFatMassKg, null);
  assert.equal(unknownBodyFat.initialState.slowLeanMassKg, null);
  assert.equal(unknownBodyFat.initialState.slowBodyMassKg, null);
  assert.equal(unknownBodyFat.initialState.slowMassChangeKg, null);
  const unknownResult = runRound(unknownBodyFat.heartbeat, {
    actions: [eatKnown(500)],
  }).written;
  assert.equal(unknownResult.slowFatMassKg, null);
  assert.equal(unknownResult.slowLeanMassKg, null);
  assert.equal(unknownResult.slowBodyMassKg, null);
  assert.equal(unknownResult.slowMassChangeKg, null);
  assertClose(unknownResult.unallocatedEnergyKcal, 500, 'unknown body fat unallocated = net');
});

test('fat oxidation decomposes expenditure with conservation, density conversion and cumulative sums', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(
    { 'energyBalance.fatOxidationShareBase': 0.4 },
    { weightKg: 75, bodyFatPercent: 20 },
  );
  const first = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
  }).written;
  assertClose(first.expenditureEnergyKcal, 5, 'expenditure');
  assertClose(first.fatOxidationKcal, 2, 'fat oxidation');
  assertClose(first.fatOxidationShare, 0.4, 'fat share');
  assertClose(first.substrateUnassignedKcal, 3, 'unassigned substrate');
  assertClose(first.fatOxidationKcal + first.substrateUnassignedKcal, first.expenditureEnergyKcal, 'sum');
  assert.equal(first.fatOxidizedG, null);
  assert.equal(first.rqProxy, null);
  assertClose(first.cumulativeFatOxidationKcal, 2, 'cumulative first');
  assertClose(first.netEnergyKcal, -5, 'net unchanged by decomposition');
  assertClose(first.unallocatedEnergyKcal, -5, 'unallocated unchanged');

  const second = runRound(module.heartbeat, {
    state: first,
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
  }).written;
  assertClose(second.cumulativeFatOxidationKcal, 4, 'cumulative second');

  const zeroExpenditure = runRound(module.heartbeat, {
    state: second,
    bloodOxygen: { oxygenConsumptionMlMin: 0 },
  }).written;
  assert.equal(zeroExpenditure.fatOxidationKcal, 0);
  assert.equal(zeroExpenditure.fatOxidationShare, null);
  assert.equal(zeroExpenditure.substrateUnassignedKcal, 0);
  assert.equal(zeroExpenditure.fatOxidizedG, null);
  assert.equal(zeroExpenditure.rqProxy, null);
  assertClose(zeroExpenditure.cumulativeFatOxidationKcal, 4, 'zero expenditure preserves cumulative');

  const disabled = await importModule();
  const disabledRound = runRound(disabled.heartbeat, {
    state: { ...second, cumulativeFatOxidationKcal: 12 },
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
  }).written;
  assert.equal(disabledRound.fatOxidationKcal, null);
  assert.equal(disabledRound.fatOxidationShare, null);
  assert.equal(disabledRound.fatOxidizedG, null);
  assert.equal(disabledRound.rqProxy, null);
  assertClose(disabledRound.substrateUnassignedKcal, 5, 'disabled unassigned = expenditure');
  assert.equal(disabledRound.cumulativeFatOxidationKcal, 12, 'disabled preserves prior cumulative');

  const withDensity = await importModule({
    'energyBalance.fatOxidationShareBase': 0.5,
    'energyBalance.kcalPerKgFatMass': 9000,
  });
  const converted = runRound(withDensity.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 2000 },
  }).written;
  assertClose(converted.expenditureEnergyKcal, 10, 'expenditure for density');
  assertClose(converted.fatOxidationKcal, 5, 'fat kcal for density');
  assertClose(converted.fatOxidizedG, 5 / 9, 'fat grams conversion');
  assert.equal(converted.rqProxy, null);
  const convertedZero = runRound(withDensity.heartbeat, {
    state: converted,
    bloodOxygen: { oxygenConsumptionMlMin: 0 },
  }).written;
  assert.equal(convertedZero.fatOxidizedG, 0, 'zero expenditure yields zero grams when density configured');
  assertClose(convertedZero.cumulativeFatOxidationKcal, 5, 'converted zero expenditure cumulative');
});

test('activity, fasting and hormone drivers tune fat oxidation share and clamp to [0, 1]', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const parameters = {
    ...FAT_OX_PARAMS,
    'energyBalance.fatOxidationShareBase': 0.1,
  };
  delete parameters['energyBalance.weirO2KcalPerL'];
  delete parameters['energyBalance.weirCo2KcalPerL'];
  delete parameters['energyBalance.rqFat'];
  delete parameters['energyBalance.rqCarb'];
  const module = await importModule(parameters);

  const rest = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
  }).written;
  assertClose(rest.fatOxidationShare, 0.1, 'missing optional drivers are neutral');

  const active = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    physicalActivity: { remainingExerciseMin: 5, intensity: 0.25 },
  }).written;
  assertClose(active.fatOxidationShare, 0.1 + 0.4 * 0.25, 'activity below peak');
  assertClose(active.fatOxidationKcal, 5 * (0.1 + 0.1), 'activity fat kcal');

  const abovePeak = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    physicalActivity: { remainingExerciseMin: 5, intensity: 0.75 },
  }).written;
  assertClose(abovePeak.fatOxidationShare, 0.1 + 0.4 * 0.5 - 0.8 * 0.25, 'activity above peak');

  const notExercising = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    physicalActivity: { remainingExerciseMin: 0, intensity: 1 },
  }).written;
  assertClose(notExercising.fatOxidationShare, 0.1, 'zero remaining exercise ignores intensity');

  const fasting = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    stomachGhrelin: { minutesSinceEnergyIntake: 100 },
  }).written;
  assertClose(fasting.fatOxidationShare, 0.1 + 0.5 * (100 / 200), 'fasting driver');

  const hormoneDriven = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    pancreasEndocrine: { insulinPmolL: 120 },
    adrenal: { cortisolNmolL: 360 },
    autonomic: { sympatheticMm: 50 },
    thyroid: { thyroxineRelative: 2 },
    muscleCondition: { trainingLoad: 0.5 },
  }).written;
  assertClose(
    hormoneDriven.fatOxidationShare,
    0.1 - 0.2 + 0.1 + 0.1 + 0.1 + 0.15,
    'combined hormone and training drivers',
  );

  const neutralZero = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    pancreasEndocrine: { insulinPmolL: 0 },
    adrenal: { cortisolNmolL: 0 },
    autonomic: { sympatheticMm: 0 },
    thyroid: { thyroxineRelative: 0.5 },
    muscleCondition: { trainingLoad: 0 },
  }).written;
  assertClose(neutralZero.fatOxidationShare, 0.1, 'zero/low drivers do not misbehave');

  const clampedHigh = await importModule({
    'energyBalance.fatOxidationShareBase': 0.9,
    'energyBalance.fatOxidationSympatheticGain': 0.5,
  });
  const high = runRound(clampedHigh.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    autonomic: { sympatheticMm: 100 },
  }).written;
  assert.equal(high.fatOxidationShare, 1);
  assertClose(high.fatOxidationKcal, 5, 'clamped share fat kcal');
  assertClose(high.substrateUnassignedKcal, 0, 'clamped share unassigned zero');

  const clampedLow = await importModule({
    'energyBalance.fatOxidationShareBase': 0.1,
    'energyBalance.fatOxidationInsulinReferencePmolL': 60,
    'energyBalance.fatOxidationInsulinSuppressionGain': 0.5,
  });
  const low = runRound(clampedLow.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
    pancreasEndocrine: { insulinPmolL: 600 },
  }).written;
  assert.equal(low.fatOxidationShare, 0);
  assert.equal(low.fatOxidationKcal, 0);
  assertClose(low.substrateUnassignedKcal, 5, 'share zero unassigned = expenditure');

  for (const [label, overrides] of [
    ['activity intensity > 1', { physicalActivity: { remainingExerciseMin: 1, intensity: 1.2 } }],
    ['activity missing remaining', { physicalActivity: { intensity: 0.5 } }],
    ['fasting negative', { stomachGhrelin: { minutesSinceEnergyIntake: -1 } }],
    ['insulin negative', { pancreasEndocrine: { insulinPmolL: -1 } }],
    ['cortisol missing field', { adrenal: {} }],
    ['thyroid negative', { thyroid: { thyroxineRelative: -0.1 } }],
    ['sympathetic > 100', { autonomic: { sympatheticMm: 100.1 } }],
    ['training > 1', { muscleCondition: { trainingLoad: 1.1 } }],
  ]) {
    expectRoundThrows(module.heartbeat, {
      bloodOxygen: { oxygenConsumptionMlMin: 1000 },
      ...overrides,
    }, label);
  }
});

test('rqProxy uses the two-substrate Weir approximation and stays between its endpoints', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const rqParams = {
    'energyBalance.weirO2KcalPerL': 3.941,
    'energyBalance.weirCo2KcalPerL': 1.106,
    'energyBalance.rqFat': 0.7,
    'energyBalance.rqCarb': 1,
  };
  const module = await importModule({ 'energyBalance.fatOxidationShareBase': 0.25, ...rqParams });
  const round = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 1000 },
  }).written;
  assertClose(round.fatOxidationShare, 0.25, 'share');
  assertClose(round.substrateUnassignedKcal, 3.75, 'unassigned');
  const eFat = 3.941 + 1.106 * 0.7;
  const eCarb = 3.941 + 1.106 * 1;
  const fatWeight = 0.25 / eFat;
  const carbWeight = 0.75 / eCarb;
  const o2FatShare = fatWeight / (fatWeight + carbWeight);
  const expectedRq = 0.7 * o2FatShare + 1 * (1 - o2FatShare);
  assertClose(round.rqProxy, expectedRq, 'rq proxy');
  assert.ok(round.rqProxy > 0.7 && round.rqProxy < 1);
  assertClose(round.expenditureEnergyKcal, 5, 'rq proxy does not change expenditure');

  const fatOnly = await importModule({
    'energyBalance.fatOxidationShareBase': 1,
    ...rqParams,
  });
  assertClose(
    runRound(fatOnly.heartbeat, { bloodOxygen: { oxygenConsumptionMlMin: 1000 } }).written.rqProxy,
    0.7,
    'share 1 approaches rqFat',
  );
  const carbOnly = await importModule({
    'energyBalance.fatOxidationShareBase': 0,
    ...rqParams,
  });
  assertClose(
    runRound(carbOnly.heartbeat, { bloodOxygen: { oxygenConsumptionMlMin: 1000 } }).written.rqProxy,
    1,
    'share 0 approaches rqCarb',
  );
  const rqZeroExpenditure = runRound(module.heartbeat, {
    state: round,
    bloodOxygen: { oxygenConsumptionMlMin: 0 },
  }).written;
  assert.equal(rqZeroExpenditure.rqProxy, null);
});

test('parameter validation rejects invalid values, partial groups and drivers without the switch', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const validAll = {
    ...SLOW_PARAMS,
    ...FAT_OX_PARAMS,
  };
  const base = {
    ...validAll,
    'energyBalance.fatOxidationShareBase': 0.5,
  };

  for (const [label, overrides, pattern] of [
    ['missing kcalPerMlOxygen', { 'energyBalance.kcalPerMlOxygen': null }, /kcalPerMlOxygen/],
    ['zero kcalPerMlOxygen', { 'energyBalance.kcalPerMlOxygen': 0 }, /kcalPerMlOxygen/],
    ['negative fat density', { 'energyBalance.kcalPerKgFatMass': -1 }, /kcalPerKgFatMass/],
    ['zero fat density', { 'energyBalance.kcalPerKgFatMass': 0 }, /kcalPerKgFatMass/],
    ['negative lean density', { 'energyBalance.kcalPerKgLeanMass': -1 }, /kcalPerKgLeanMass/],
    ['fat share surplus > 1', { 'energyBalance.fatShareOfSurplus': 1.1 }, /fatShareOfSurplus/],
    ['fat share deficit < 0', { 'energyBalance.fatShareOfDeficit': -0.1 }, /fatShareOfDeficit/],
    ['zero max fat gain', { 'energyBalance.maxFatGainKgPerDay': 0 }, /maxFatGainKgPerDay/],
    ['negative max fat loss', { 'energyBalance.maxFatLossKgPerDay': -1 }, /maxFatLossKgPerDay/],
    ['zero max lean gain', { 'energyBalance.maxLeanGainKgPerDay': 0 }, /maxLeanGainKgPerDay/],
    ['negative max lean loss', { 'energyBalance.maxLeanLossKgPerDay': -1 }, /maxLeanLossKgPerDay/],
    ['share base > 1', { 'energyBalance.fatOxidationShareBase': 1.1 }, /fatOxidationShareBase/],
    ['share base < 0', { 'energyBalance.fatOxidationShareBase': -0.1 }, /fatOxidationShareBase/],
    ['activity peak > 1', { 'energyBalance.fatOxidationActivityPeakIntensity': 1.1 }, /ActivityPeakIntensity/],
    ['activity below < 0', { 'energyBalance.fatOxidationActivityGainBelowPeak': -0.1 }, /ActivityGainBelowPeak/],
    ['activity above < 0', { 'energyBalance.fatOxidationActivityLossAbovePeak': -0.1 }, /ActivityLossAbovePeak/],
    ['fasting gain < 0', { 'energyBalance.fatOxidationFastingGain': -0.1 }, /FastingGain/],
    ['fasting half-time <= 0', { 'energyBalance.fatOxidationFastingHalfTimeMin': 0 }, /FastingHalfTimeMin/],
    ['insulin reference <= 0', { 'energyBalance.fatOxidationInsulinReferencePmolL': 0 }, /InsulinReferencePmolL/],
    ['insulin gain < 0', { 'energyBalance.fatOxidationInsulinSuppressionGain': -0.1 }, /InsulinSuppressionGain/],
    ['cortisol reference <= 0', { 'energyBalance.fatOxidationCortisolReferenceNmolL': 0 }, /CortisolReferenceNmolL/],
    ['cortisol gain < 0', { 'energyBalance.fatOxidationCortisolGain': -0.1 }, /CortisolGain/],
    ['sympathetic gain < 0', { 'energyBalance.fatOxidationSympatheticGain': -0.1 }, /SympatheticGain/],
    ['thyroxine gain < 0', { 'energyBalance.fatOxidationThyroxineGain': -0.1 }, /ThyroxineGain/],
    ['training gain < 0', { 'energyBalance.fatOxidationTrainingLoadGain': -0.1 }, /TrainingLoadGain/],
    ['weir O2 <= 0', { 'energyBalance.weirO2KcalPerL': 0 }, /weirO2KcalPerL/],
    ['weir CO2 <= 0', { 'energyBalance.weirCo2KcalPerL': -1 }, /weirCo2KcalPerL/],
    ['rqFat > 1', { 'energyBalance.rqFat': 1.1 }, /rqFat/],
    ['rqCarb < 0', { 'energyBalance.rqCarb': -0.1 }, /rqCarb/],
  ]) {
    await assert.rejects(importModule({ ...base, ...overrides }), pattern, label);
  }

  await assert.rejects(
    importModule({ 'energyBalance.fatOxidationActivityGainBelowPeak': 0.1 }),
    /fatOxidationShareBase/,
    'driver without switch',
  );
  await assert.rejects(
    importModule({ 'energyBalance.rqFat': 0.7 }),
    /fatOxidationShareBase/,
    'rq parameter without switch',
  );

  for (const [label, overrides, pattern] of [
    ['partial activity', {
      'energyBalance.fatOxidationShareBase': 0.2,
      'energyBalance.fatOxidationActivityPeakIntensity': 0.5,
    }, /activity/],
    ['partial fasting', {
      'energyBalance.fatOxidationShareBase': 0.2,
      'energyBalance.fatOxidationFastingGain': 0.1,
    }, /fasting/],
    ['partial insulin', {
      'energyBalance.fatOxidationShareBase': 0.2,
      'energyBalance.fatOxidationInsulinReferencePmolL': 60,
    }, /insulin/],
    ['partial cortisol', {
      'energyBalance.fatOxidationShareBase': 0.2,
      'energyBalance.fatOxidationCortisolReferenceNmolL': 180,
    }, /cortisol/],
    ['partial rq', {
      'energyBalance.fatOxidationShareBase': 0.2,
      'energyBalance.rqFat': 0.7,
    }, /rq/],
  ]) {
    await assert.rejects(importModule(overrides), pattern, label);
  }

  await importModule({ 'energyBalance.fatOxidationShareBase': 0 });
  await importModule({
    'energyBalance.fatOxidationShareBase': 0,
    'energyBalance.fatOxidationSympatheticGain': 0,
    'energyBalance.kcalPerKgFatMass': 9000,
  });
});
