import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertJsonValue } from '../json-safe.js';
import { buildRecordedNutritionFromIntake } from '../lib/intake.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';

const moduleUrl = new URL(
  '../organs/human-compartments/energy-balance/energy-balance.ts',
  import.meta.url,
);

let moduleSequence = 0;

async function importModule(parameters = {}, profile, options = {}) {
  moduleSequence += 1;
  setWorkerParameterConfig({
    parameters,
    ...(profile === undefined ? {} : { profile }),
    ...options,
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

const RESTING_PARAMS = {
  'energyBalance.restingKcalPerKgFfmPerDay': 30,
  'energyBalance.restingKcalPerKgFatMassPerDay': 5,
  'energyBalance.restingInterceptKcalPerDay': 100,
};

const LEPTIN_PARAMS = {
  'energyBalance.leptinReferenceFatKg': 16,
  'energyBalance.leptinAdiposityGain': 0.75,
  'energyBalance.leptinMaxRelative': 2.5,
};

const ADAPTIVE_PARAMS = {
  'energyBalance.adaptiveThermogenesisDownGainPerKg': 0.02,
  'energyBalance.adaptiveThermogenesisUpGainPerKg': 0.01,
  'energyBalance.adaptiveThermogenesisMaxDownFraction': 0.3,
  'energyBalance.adaptiveThermogenesisMaxUpFraction': 0.25,
};

function expectedAdaptiveFraction(
  deltaKg,
  { down = 0.02, up = 0.01, maxDown = 0.3, maxUp = 0.25 } = {},
) {
  return Math.min(
    maxUp,
    Math.max(-maxDown, up * Math.max(0, deltaKg) - down * Math.max(0, -deltaKg)),
  );
}

function expectedLeptin(slowFatMassKg, { reference = 16, gain = 0.75, max = 2.5 } = {}) {
  return Math.min(max, Math.max(0, 1 + gain * (slowFatMassKg / reference - 1)));
}

function structuredOxygen({
  activity = 0,
  digestion = 0,
  modifier = 1,
  oxygenConsumptionMlMin = -1,
} = {}) {
  return {
    oxygenConsumptionMlMin,
    activityOxygenDemandMlMin: activity,
    digestionOxygenDemandMlMin: digestion,
    basalOxygenModifier: modifier,
  };
}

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
    adaptiveThermogenesisKcal: null,
    totalExpenditureEnergyKcal: 0,
    netEnergyKcal: 0,
    cumulativeEnergyBalanceKcal: 0,
    unallocatedEnergyKcal: 0,
    restingEnergyKcal: null,
    activityEnergyKcal: null,
    digestionEnergyKcal: null,
    slowFatMassKg: null,
    slowLeanMassKg: null,
    slowBodyMassKg: null,
    slowMassChangeKg: null,
    leptinRelative: null,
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
      ['bloodOxygen.activityOxygenDemandMlMin', 'mL/min', true],
      ['bloodOxygen.digestionOxygenDemandMlMin', 'mL/min', true],
      ['bloodOxygen.basalOxygenModifier', '1', true],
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
  assert.equal(written.adaptiveThermogenesisKcal, null, 'adaptive thermogenesis disabled is null');
  assertClose(written.totalExpenditureEnergyKcal, written.expenditureEnergyKcal, 'total equals raw expenditure when disabled');
  assertClose(written.netEnergyKcal, 500 - 1.25, 'net');
  assertClose(written.cumulativeEnergyBalanceKcal, 498.75, 'cumulative');
  assertClose(written.unallocatedEnergyKcal, 498.75, 'unallocated');
  assert.equal(written.restingEnergyKcal, null, 'legacy resting is null');
  assert.equal(written.activityEnergyKcal, null, 'legacy activity is null');
  assert.equal(written.digestionEnergyKcal, null, 'legacy digestion is null');
  assert.equal(written.slowFatMassKg, null);
  assert.equal(written.slowLeanMassKg, null);
  assert.equal(written.slowBodyMassKg, null);
  assert.equal(written.slowMassChangeKg, null);
  assert.equal(written.leptinRelative, null);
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

test('structured resting replaces the basal oxygen term with FFM/FM/intercept and keeps conservation', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  const module = await importModule(RESTING_PARAMS, profile);
  assert.equal(module.initialState.slowFatMassKg, 15);
  assert.equal(module.initialState.slowLeanMassKg, 60);
  assert.equal(module.initialState.restingEnergyKcal, null);

  const oxygen = structuredOxygen({ activity: 200, digestion: 50, modifier: 1.19 });
  const { written } = runRound(module.heartbeat, {
    bloodOxygen: oxygen,
    actions: [eatKnown(500)],
  });
  const resting = ((30 * 60 + 5 * 15 + 100) / 1440) * 1.19;
  const activity = 200 * 0.005;
  const digestion = 50 * 0.005;
  assertClose(written.restingEnergyKcal, resting, 'resting kcal');
  assertClose(written.activityEnergyKcal, activity, 'activity kcal');
  assertClose(written.digestionEnergyKcal, digestion, 'digestion kcal');
  assertClose(
    written.restingEnergyKcal + written.activityEnergyKcal + written.digestionEnergyKcal,
    written.expenditureEnergyKcal,
    'component sum equals expenditure',
  );
  assertClose(written.expenditureEnergyKcal, resting + activity + digestion, 'total');
  assertClose(written.netEnergyKcal, 500 - written.expenditureEnergyKcal, 'net');
  assertClose(written.unallocatedEnergyKcal, written.netEnergyKcal, 'unallocated without slow conversion');
  assertClose(written.cumulativeEnergyBalanceKcal, written.netEnergyKcal, 'cumulative');
  assert.equal(written.fatOxidationKcal, null, 'fat oxidation stays disabled');
  assertClose(written.substrateUnassignedKcal, written.expenditureEnergyKcal, 'unassigned substrate');
  assert.equal(written.slowFatMassKg, 15);
  assert.equal(written.slowLeanMassKg, 60);
  assertJsonValue(written);

  const unmodified = runRound(module.heartbeat, {
    bloodOxygen: structuredOxygen({ activity: 200, digestion: 50, modifier: 1 }),
  }).written;
  assertClose(
    unmodified.restingEnergyKcal * 1.19,
    written.restingEnergyKcal,
    'modifier scales resting only',
  );
  assertClose(unmodified.activityEnergyKcal, activity, 'activity is not scaled by modifier');
  assertClose(unmodified.digestionEnergyKcal, digestion, 'digestion is not scaled by modifier');
  assertClose(
    unmodified.expenditureEnergyKcal,
    resting / 1.19 + activity + digestion,
    'unmodified total',
  );
});

test('structured resting replaces legacy basal demand instead of stacking on it', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  const structured = await importModule(RESTING_PARAMS, profile);
  const legacy = await importModule({}, profile);
  const oxygen = structuredOxygen({ activity: 200, digestion: 50, modifier: 1.19 });
  const legacyRound = runRound(legacy.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 250 * 1.19 + 200 + 50 },
  }).written;
  const structuredRound = runRound(structured.heartbeat, { bloodOxygen: oxygen }).written;
  assert.equal(legacyRound.restingEnergyKcal, null);
  assert.equal(legacyRound.activityEnergyKcal, null);
  assert.equal(legacyRound.digestionEnergyKcal, null);
  assertClose(legacyRound.expenditureEnergyKcal, (250 * 1.19 + 250) * 0.005, 'legacy total');
  assertClose(structuredRound.digestionEnergyKcal, 0.25, 'digestion counted once');
  const componentActivity = 200 * 0.005;
  assertClose(
    structuredRound.expenditureEnergyKcal,
    structuredRound.restingEnergyKcal + componentActivity + 0.25,
    'no extra TEF term beyond the single digestion component',
  );
  assert.ok(
    Math.abs(
      legacyRound.expenditureEnergyKcal + structuredRound.restingEnergyKcal
        - structuredRound.expenditureEnergyKcal,
    ) > 1e-6,
    'structured total is not legacy plus another resting term',
  );
});

test('structured resting follows the profile FFM and fat mass split at fixed weight', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const leanBody = await importModule(RESTING_PARAMS, { weightKg: 75, bodyFatPercent: 20 });
  const fattyBody = await importModule(RESTING_PARAMS, { weightKg: 75, bodyFatPercent: 30 });
  const lean = runRound(leanBody.heartbeat, { bloodOxygen: structuredOxygen() }).written;
  const fatty = runRound(fattyBody.heartbeat, { bloodOxygen: structuredOxygen() }).written;
  const dtDay = 1 / 1440;
  assertClose(lean.restingEnergyKcal, (30 * 60 + 5 * 15 + 100) * dtDay, 'lean resting');
  assertClose(fatty.restingEnergyKcal, (30 * 52.5 + 5 * 22.5 + 100) * dtDay, 'fatty resting');
  assert.ok(
    lean.restingEnergyKcal > fatty.restingEnergyKcal,
    'with FFM coefficient above fat coefficient, higher FFM has higher resting',
  );
  assertClose(lean.activityEnergyKcal, 0, 'zero activity component');
  assertClose(fatty.digestionEnergyKcal, 0, 'zero digestion component');
  assert.equal(lean.expenditureEnergyKcal, lean.restingEnergyKcal);
  assert.equal(fatty.expenditureEnergyKcal, fatty.restingEnergyKcal);

  // Component form supports fat coefficient 0 and intercept 0; regression form expressed by fat coefficient 0.
  const regression = await importModule({
    'energyBalance.restingKcalPerKgFfmPerDay': 26.5,
    'energyBalance.restingKcalPerKgFatMassPerDay': 0,
    'energyBalance.restingInterceptKcalPerDay': 597,
  }, { weightKg: 75, bodyFatPercent: 20 });
  const regressionRound = runRound(regression.heartbeat, { bloodOxygen: structuredOxygen() }).written;
  assertClose(regressionRound.restingEnergyKcal, (26.5 * 60 + 597) * dtDay, 'regression form');
});

test('structured resting reads slow masses at round start and lags slow conversion by one round', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const params = {
    ...SLOW_PARAMS,
    ...RESTING_PARAMS,
    'energyBalance.maxFatGainKgPerDay': 1000,
    'energyBalance.maxFatLossKgPerDay': 1000,
    'energyBalance.maxLeanGainKgPerDay': 1000,
    'energyBalance.maxLeanLossKgPerDay': 1000,
  };
  const module = await importModule(params, { weightKg: 75, bodyFatPercent: 20 });
  const dtDay = 1 / 1440;
  const oxygen = structuredOxygen({ activity: 100, modifier: 1 });
  const first = runRound(module.heartbeat, {
    bloodOxygen: oxygen,
    actions: [eatKnown(500)],
  }).written;
  const restingFromInitial = (30 * 60 + 5 * 15 + 100) * dtDay;
  assertClose(first.restingEnergyKcal, restingFromInitial, 'round 1 resting from initial slow masses');
  assertClose(first.activityEnergyKcal, 0.5, 'round 1 activity');
  assertClose(first.expenditureEnergyKcal, restingFromInitial + 0.5, 'round 1 expenditure');
  const net1 = 500 - first.expenditureEnergyKcal;
  assertClose(first.netEnergyKcal, net1, 'round 1 net');
  const fatGain = net1 * 0.7 / 9000;
  const leanGain = net1 * 0.3 / 1800;
  assertClose(first.slowFatMassKg, 15 + fatGain, 'slow fat after round 1');
  assertClose(first.slowLeanMassKg, 60 + leanGain, 'slow lean after round 1');
  assertClose(first.unallocatedEnergyKcal, 0, 'slow allocation uses unlimited rates', 1e-8);
  assertClose(
    first.unallocatedEnergyKcal + fatGain * 9000 + leanGain * 1800,
    first.netEnergyKcal,
    'net conservation with slow allocation',
  );
  assertJsonValue(first);

  const second = runRound(module.heartbeat, { state: first, bloodOxygen: oxygen }).written;
  const restingFromUpdated = (30 * first.slowLeanMassKg + 5 * first.slowFatMassKg + 100) * dtDay;
  assertClose(second.restingEnergyKcal, restingFromUpdated, 'round 2 resting uses round 1 slow masses');
  assert.ok(second.restingEnergyKcal > first.restingEnergyKcal, 'surplus raises next-round resting');
  assertClose(second.expenditureEnergyKcal, restingFromUpdated + 0.5, 'round 2 expenditure');
  assertClose(
    second.restingEnergyKcal,
    (30 * 60 + 5 * 15 + 100) * dtDay + (30 * leanGain + 5 * fatGain) * dtDay,
    'one-round lag delta',
  );
});

test('structured resting feeds the fat oxidation subaccount without breaking its split', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(
    { ...RESTING_PARAMS, 'energyBalance.fatOxidationShareBase': 0.25 },
    { weightKg: 75, bodyFatPercent: 20 },
  );
  const written = runRound(module.heartbeat, {
    bloodOxygen: structuredOxygen({ activity: 200, digestion: 50, modifier: 1 }),
  }).written;
  const resting = (30 * 60 + 5 * 15 + 100) / 1440;
  const expenditure = resting + 200 * 0.005 + 50 * 0.005;
  assertClose(written.expenditureEnergyKcal, expenditure, 'expenditure');
  assertClose(written.fatOxidationKcal, expenditure * 0.25, 'fat oxidation');
  assertClose(written.substrateUnassignedKcal, expenditure * 0.75, 'unassigned substrate');
  assertClose(
    written.fatOxidationKcal + written.substrateUnassignedKcal,
    written.expenditureEnergyKcal,
    'subaccount sum',
  );
  assertClose(written.cumulativeFatOxidationKcal, written.fatOxidationKcal, 'cumulative fat oxidation');
  assertClose(written.netEnergyKcal, -expenditure, 'net unchanged by decomposition');
});

test('structured resting parameters must be all null or fully configured with valid bounds', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  for (const [label, overrides, pattern] of [
    ['only FFM', { 'energyBalance.restingKcalPerKgFfmPerDay': 30 }, /restingEnergy/],
    ['only fat mass', { 'energyBalance.restingKcalPerKgFatMassPerDay': 5 }, /restingEnergy/],
    ['only intercept', { 'energyBalance.restingInterceptKcalPerDay': 100 }, /restingEnergy/],
    ['FFM and fat mass', {
      'energyBalance.restingKcalPerKgFfmPerDay': 30,
      'energyBalance.restingKcalPerKgFatMassPerDay': 5,
    }, /restingEnergy/],
    ['FFM and intercept', {
      'energyBalance.restingKcalPerKgFfmPerDay': 30,
      'energyBalance.restingInterceptKcalPerDay': 100,
    }, /restingEnergy/],
    ['fat mass and intercept', {
      'energyBalance.restingKcalPerKgFatMassPerDay': 5,
      'energyBalance.restingInterceptKcalPerDay': 100,
    }, /restingEnergy/],
    ['zero FFM coefficient', {
      ...RESTING_PARAMS,
      'energyBalance.restingKcalPerKgFfmPerDay': 0,
    }, /restingKcalPerKgFfmPerDay/],
    ['negative FFM coefficient', {
      ...RESTING_PARAMS,
      'energyBalance.restingKcalPerKgFfmPerDay': -1,
    }, /restingKcalPerKgFfmPerDay/],
    ['negative fat mass coefficient', {
      ...RESTING_PARAMS,
      'energyBalance.restingKcalPerKgFatMassPerDay': -1,
    }, /restingKcalPerKgFatMassPerDay/],
    ['negative intercept', {
      ...RESTING_PARAMS,
      'energyBalance.restingInterceptKcalPerDay': -1,
    }, /restingInterceptKcalPerDay/],
  ]) {
    await assert.rejects(importModule(overrides, profile), pattern, label);
  }
  await importModule(RESTING_PARAMS, profile);
  await importModule({
    'energyBalance.restingKcalPerKgFfmPerDay': 30,
    'energyBalance.restingKcalPerKgFatMassPerDay': 0,
    'energyBalance.restingInterceptKcalPerDay': 0,
  }, profile);
});

test('old frozen parameter files without resting or leptin keys fall back to legacy and null leptin without throwing', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const parametersPath = new URL(
    '../organs/human-compartments/energy-balance/energy-balance.parameters.json',
    import.meta.url,
  );
  const data = JSON.parse(readFileSync(parametersPath, 'utf8'));
  const oldValues = Object.fromEntries(
    data.parameters
      .filter((parameter) => !parameter.id.startsWith('energyBalance.resting'))
      .map((parameter) => [parameter.id, parameter.value]),
  );
  assert.equal(oldValues['energyBalance.kcalPerMlOxygen'], 0.005);
  assert.equal(Object.hasOwn(oldValues, 'energyBalance.restingKcalPerKgFfmPerDay'), false);
  for (const key of [
    'energyBalance.leptinReferenceFatKg',
    'energyBalance.leptinAdiposityGain',
    'energyBalance.leptinMaxRelative',
    'energyBalance.adaptiveThermogenesisDownGainPerKg',
    'energyBalance.adaptiveThermogenesisUpGainPerKg',
    'energyBalance.adaptiveThermogenesisMaxDownFraction',
    'energyBalance.adaptiveThermogenesisMaxUpFraction',
  ]) {
    assert.equal(Object.hasOwn(oldValues, key), true, `${key} present before simulating old v3 file`);
    if (key.startsWith('energyBalance.leptin')) {
      assert.equal(oldValues[key], null, `${key} defaults null`);
    }
    delete oldValues[key];
    assert.equal(Object.hasOwn(oldValues, key), false, `${key} removed for old v3 file`);
  }
  const module = await importModule({}, { weightKg: 75, bodyFatPercent: 20 }, {
    parameterFiles: {
      'organs/human-compartments/energy-balance/energy-balance.parameters.json': oldValues,
    },
  });
  const written = runRound(module.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  assertClose(written.expenditureEnergyKcal, 1.25, 'legacy expenditure from frozen old parameters');
  assert.equal(written.restingEnergyKcal, null);
  assert.equal(written.activityEnergyKcal, null);
  assert.equal(written.digestionEnergyKcal, null);
  assert.equal(written.leptinRelative, null, 'missing frozen leptin keys fall back to null');
  assert.equal(written.adaptiveThermogenesisKcal, null, 'missing frozen adaptive keys fall back to disabled');
  assertClose(written.totalExpenditureEnergyKcal, written.expenditureEnergyKcal, 'missing frozen adaptive keys keep total raw');
  assertJsonValue(written);
});

test('structured resting fails without writing when slow masses or oxygen components are invalid', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const unknownBodyFat = await importModule(RESTING_PARAMS, { weightKg: 75, bodyFatPercent: null });
  {
    const writes = [];
    assert.throws(
      () => unknownBodyFat.heartbeat({
        read: (partId) => (partId === 'bloodOxygen' ? structuredOxygen() : undefined),
        actions: [],
        dt: 60,
        simulatedSeconds: 60,
        write: (next) => { writes.push(next); },
      }),
      /energyBalance: structured resting/,
      'unknown body fat must reject the round',
    );
    assert.equal(writes.length, 0);
  }

  const module = await importModule(RESTING_PARAMS, { weightKg: 75, bodyFatPercent: 20 });
  for (const [label, state] of [
    ['negative slow fat mass', { ...module.initialState, slowFatMassKg: -1 }],
    ['negative slow lean mass', { ...module.initialState, slowLeanMassKg: -1 }],
    ['NaN slow fat mass', { ...module.initialState, slowFatMassKg: Number.NaN }],
    ['string slow lean mass', { ...module.initialState, slowLeanMassKg: '60' }],
    ['null slow fat mass', { ...module.initialState, slowFatMassKg: null }],
  ]) {
    expectRoundThrows(module.heartbeat, { state, bloodOxygen: structuredOxygen() }, label);
  }

  // Absent bloodOxygen part is treated as unloaded optional part with neutral fallbacks.
  const writes = [];
  module.heartbeat({
    read: () => undefined,
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { writes.push(next); },
  });
  const fallback = writes.at(-1);
  const resting = (30 * 60 + 5 * 15 + 100) / 1440;
  assertClose(fallback.restingEnergyKcal, resting, 'resting with absent bloodOxygen');
  assert.equal(fallback.activityEnergyKcal, 0, 'absent bloodOxygen activity fallback');
  assert.equal(fallback.digestionEnergyKcal, 0, 'absent bloodOxygen digestion fallback');
  assertClose(fallback.expenditureEnergyKcal, resting, 'absent bloodOxygen total');

  for (const [label, bloodOxygen] of [
    ['missing activity', { digestionOxygenDemandMlMin: 0, basalOxygenModifier: 1 }],
    ['missing digestion', { activityOxygenDemandMlMin: 0, basalOxygenModifier: 1 }],
    ['missing modifier', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: 0 }],
    ['negative activity', { activityOxygenDemandMlMin: -1, digestionOxygenDemandMlMin: 0, basalOxygenModifier: 1 }],
    ['negative digestion', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: -1, basalOxygenModifier: 1 }],
    ['zero modifier', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: 0, basalOxygenModifier: 0 }],
    ['negative modifier', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: 0, basalOxygenModifier: -1 }],
    ['NaN activity', { activityOxygenDemandMlMin: Number.NaN, digestionOxygenDemandMlMin: 0, basalOxygenModifier: 1 }],
    ['infinite digestion', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: Number.POSITIVE_INFINITY, basalOxygenModifier: 1 }],
    ['infinite modifier', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: 0, basalOxygenModifier: Number.POSITIVE_INFINITY }],
    ['string digestion', { activityOxygenDemandMlMin: 0, digestionOxygenDemandMlMin: '0', basalOxygenModifier: 1 }],
    ['null part', null],
    ['array part', []],
  ]) {
    expectRoundThrows(module.heartbeat, { bloodOxygen }, label);
  }
});

test('leptinRelative is a parameter-gated slow-fat proxy with clamp bounds and neutral fallbacks', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  const defaultModule = await importModule({}, profile);
  const defaultWritten = runRound(defaultModule.heartbeat, {
    state: defaultModule.initialState,
    actions: [eatKnown(500)],
  }).written;
  assert.equal(defaultWritten.leptinRelative, null, 'unconfigured leptin proxy stays null');
  assert.equal(defaultWritten.slowFatMassKg, 15);
  assertJsonValue(defaultWritten);

  const module = await importModule(LEPTIN_PARAMS, profile);
  assert.equal(module.initialState.leptinRelative, null);
  const first = runRound(module.heartbeat, {
    state: module.initialState,
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  assertClose(first.leptinRelative, expectedLeptin(15), 'leptin from slow fat 15');
  assertClose(first.slowFatMassKg, 15, 'slow conversion disabled keeps slow fat');
  assertClose(first.netEnergyKcal, 500 - 1.25, 'net energy unchanged by leptin proxy');
  assertClose(first.unallocatedEnergyKcal, first.netEnergyKcal, 'unallocated unchanged');
  assert.equal(first.fatOxidationKcal, null);
  assertJsonValue(first);

  let previous = -Infinity;
  for (const slowFatMassKg of [0, 4, 15, 30, 100]) {
    const state = {
      ...module.initialState,
      slowFatMassKg,
      slowLeanMassKg: 60,
      slowBodyMassKg: 60 + slowFatMassKg,
    };
    const written = runRound(module.heartbeat, { state }).written;
    assertClose(written.leptinRelative, expectedLeptin(slowFatMassKg), `leptin at slow fat ${slowFatMassKg}`);
    assert.ok(written.leptinRelative > previous, `monotone increasing at slow fat ${slowFatMassKg}`);
    previous = written.leptinRelative;
  }

  const clamped = await importModule({
    'energyBalance.leptinReferenceFatKg': 16,
    'energyBalance.leptinAdiposityGain': 3,
    'energyBalance.leptinMaxRelative': 2,
  }, profile);
  const low = runRound(clamped.heartbeat, {
    state: { ...clamped.initialState, slowFatMassKg: 0 },
  }).written;
  assert.equal(low.leptinRelative, 0, 'lower clamp zero');
  const high = runRound(clamped.heartbeat, {
    state: { ...clamped.initialState, slowFatMassKg: 100 },
  }).written;
  assert.equal(high.leptinRelative, 2, 'upper clamp maxRelative');

  const zeroGain = await importModule({
    'energyBalance.leptinReferenceFatKg': 16,
    'energyBalance.leptinAdiposityGain': 0,
    'energyBalance.leptinMaxRelative': 0.5,
  }, profile);
  const zeroWritten = runRound(zeroGain.heartbeat, {
    state: { ...zeroGain.initialState, slowFatMassKg: 40 },
  }).written;
  assert.equal(zeroWritten.leptinRelative, 0.5, 'zero gain is 1 clamped by maxRelative');

  const unknownProfile = await importModule(LEPTIN_PARAMS, { weightKg: 75, bodyFatPercent: null });
  assert.equal(unknownProfile.initialState.slowFatMassKg, null);
  assert.equal(
    runRound(unknownProfile.heartbeat, { state: unknownProfile.initialState }).written.leptinRelative,
    null,
    'unknown slow fat from profile stays null',
  );
  for (const [label, slowFatMassKg] of [
    ['null slow fat', null],
    ['negative slow fat', -5],
    ['NaN slow fat', Number.NaN],
    ['infinite slow fat', Number.POSITIVE_INFINITY],
    ['string slow fat', '15'],
  ]) {
    const written = runRound(module.heartbeat, {
      state: { ...module.initialState, slowFatMassKg },
    }).written;
    assert.equal(written.leptinRelative, null, `${label} -> null`);
  }
});

test('leptinRelative tracks same-round slow conversion without changing energy ledger conservation', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  const slow = await importModule(SLOW_PARAMS, profile);
  const slowLeptin = await importModule({ ...SLOW_PARAMS, ...LEPTIN_PARAMS }, profile);
  const surplusBase = runRound(slow.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 0 },
    actions: [eatKnown(100)],
  }).written;
  const surplus = runRound(slowLeptin.heartbeat, {
    bloodOxygen: { oxygenConsumptionMlMin: 0 },
    actions: [eatKnown(100)],
  }).written;
  for (const field of [
    'intakeEnergyKcal',
    'expenditureEnergyKcal',
    'netEnergyKcal',
    'cumulativeEnergyBalanceKcal',
    'unallocatedEnergyKcal',
    'slowFatMassKg',
    'slowLeanMassKg',
    'slowBodyMassKg',
    'slowMassChangeKg',
  ]) {
    assertClose(surplus[field], surplusBase[field], `${field} unchanged by leptin proxy`);
  }
  assertClose(surplus.leptinRelative, expectedLeptin(surplus.slowFatMassKg), 'same-round updated slow fat');
  assert.ok(surplus.slowFatMassKg > 15);
  assert.ok(surplus.leptinRelative > expectedLeptin(15), 'surplus raises leptin proxy');

  const deficit = runRound(slowLeptin.heartbeat, {
    state: surplus,
    bloodOxygen: { oxygenConsumptionMlMin: 20000 },
  }).written;
  assertClose(deficit.leptinRelative, expectedLeptin(deficit.slowFatMassKg), 'deficit round uses updated slow fat');
  assert.ok(deficit.slowFatMassKg < surplus.slowFatMassKg);
  assert.ok(deficit.leptinRelative < surplus.leptinRelative, 'deficit lowers leptin proxy');
  assertJsonValue(deficit);
});

test('leptin proxy parameters require all three or none and reject invalid bounds', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (const [label, overrides, pattern] of [
    ['only reference', { 'energyBalance.leptinReferenceFatKg': 16 }, /energyBalance\.leptin/],
    ['only gain', { 'energyBalance.leptinAdiposityGain': 0.75 }, /energyBalance\.leptin/],
    ['only max', { 'energyBalance.leptinMaxRelative': 2.5 }, /energyBalance\.leptin/],
    ['reference and gain', {
      'energyBalance.leptinReferenceFatKg': 16,
      'energyBalance.leptinAdiposityGain': 0.75,
    }, /energyBalance\.leptin/],
    ['reference and max', {
      'energyBalance.leptinReferenceFatKg': 16,
      'energyBalance.leptinMaxRelative': 2.5,
    }, /energyBalance\.leptin/],
    ['gain and max', {
      'energyBalance.leptinAdiposityGain': 0.75,
      'energyBalance.leptinMaxRelative': 2.5,
    }, /energyBalance\.leptin/],
    ['zero reference', { ...LEPTIN_PARAMS, 'energyBalance.leptinReferenceFatKg': 0 }, /leptinReferenceFatKg/],
    ['negative reference', { ...LEPTIN_PARAMS, 'energyBalance.leptinReferenceFatKg': -1 }, /leptinReferenceFatKg/],
    ['negative gain', { ...LEPTIN_PARAMS, 'energyBalance.leptinAdiposityGain': -0.1 }, /leptinAdiposityGain/],
    ['zero max', { ...LEPTIN_PARAMS, 'energyBalance.leptinMaxRelative': 0 }, /leptinMaxRelative/],
    ['negative max', { ...LEPTIN_PARAMS, 'energyBalance.leptinMaxRelative': -1 }, /leptinMaxRelative/],
  ]) {
    await assert.rejects(importModule(overrides), pattern, label);
  }
  await importModule(LEPTIN_PARAMS);
});

test('leptin proxy enabled round fails atomically when a legacy upstream reading is invalid', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(LEPTIN_PARAMS, { weightKg: 75, bodyFatPercent: 20 });
  for (const [label, bloodOxygen] of [
    ['negative oxygen', { oxygenConsumptionMlMin: -1 }],
    ['missing oxygen', {}],
    ['null oxygen part', null],
  ]) {
    expectRoundThrows(module.heartbeat, {
      state: module.initialState,
      bloodOxygen,
      actions: [eatKnown(500)],
    }, label);
  }
});

test('adaptive thermogenesis is a grouped parameter-gated expenditure adjustment with bidirectional clamp and ledger conservation', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  const rawExpenditure = 250 * 0.005;

  const disabled = await importModule({}, profile);
  const disabledWritten = runRound(disabled.heartbeat, {
    state: disabled.initialState,
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  assert.equal(disabledWritten.adaptiveThermogenesisKcal, null, 'disabled adaptive is null');
  assertClose(disabledWritten.totalExpenditureEnergyKcal, rawExpenditure, 'disabled total equals raw expenditure');
  assertClose(disabledWritten.netEnergyKcal, 500 - rawExpenditure, 'disabled net unchanged');
  assertClose(disabledWritten.cumulativeEnergyBalanceKcal, 500 - rawExpenditure, 'disabled cumulative unchanged');
  assertJsonValue(disabledWritten);

  const enabled = await importModule(ADAPTIVE_PARAMS, profile);
  assert.equal(enabled.initialState.adaptiveThermogenesisKcal, null);
  assert.equal(enabled.initialState.totalExpenditureEnergyKcal, 0);
  for (const [label, deltaKg, expectedFraction] of [
    ['zero change', 0, 0],
    ['surplus', 4, expectedAdaptiveFraction(4)],
    ['deficit', -4, expectedAdaptiveFraction(-4)],
    ['positive clamp', 100, expectedAdaptiveFraction(100)],
    ['negative clamp', -100, expectedAdaptiveFraction(-100)],
  ]) {
    const written = runRound(enabled.heartbeat, {
      state: { ...enabled.initialState, slowMassChangeKg: deltaKg },
      bloodOxygen: { oxygenConsumptionMlMin: 250 },
      actions: [eatKnown(500)],
    }).written;
    const expectedAdaptive = rawExpenditure * expectedFraction;
    assertClose(written.expenditureEnergyKcal, rawExpenditure, `${label}: raw expenditure unchanged`);
    assertClose(written.adaptiveThermogenesisKcal, expectedAdaptive, `${label}: adaptive`);
    assertClose(written.totalExpenditureEnergyKcal, rawExpenditure + expectedAdaptive, `${label}: total`);
    assertClose(written.netEnergyKcal, 500 - (rawExpenditure + expectedAdaptive), `${label}: net`);
    assertClose(written.cumulativeEnergyBalanceKcal, written.netEnergyKcal, `${label}: cumulative`);
    assertClose(written.unallocatedEnergyKcal, written.netEnergyKcal, `${label}: unallocated`);
    assert.equal(written.slowMassChangeKg, deltaKg, `${label}: slow mass change untouched when conversion is off`);
    assertJsonValue(written);
  }
  const surplus = runRound(enabled.heartbeat, {
    state: { ...enabled.initialState, slowMassChangeKg: 4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  const deficit = runRound(enabled.heartbeat, {
    state: { ...enabled.initialState, slowMassChangeKg: -4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  assert.ok(surplus.adaptiveThermogenesisKcal > 0, 'positive change raises expenditure');
  assert.ok(deficit.adaptiveThermogenesisKcal < 0, 'negative change lowers expenditure');
  assert.ok(surplus.totalExpenditureEnergyKcal > rawExpenditure);
  assert.ok(deficit.totalExpenditureEnergyKcal < rawExpenditure);

  const clampedZeroTotal = await importModule({
    ...ADAPTIVE_PARAMS,
    'energyBalance.adaptiveThermogenesisDownGainPerKg': 10,
    'energyBalance.adaptiveThermogenesisMaxDownFraction': 1,
  }, profile);
  const zeroTotal = runRound(clampedZeroTotal.heartbeat, {
    state: { ...clampedZeroTotal.initialState, slowMassChangeKg: -1 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  assertClose(zeroTotal.adaptiveThermogenesisKcal, -rawExpenditure, 'maxDown fraction 1 caps at -1');
  assert.equal(zeroTotal.totalExpenditureEnergyKcal, 0, 'total clamps at zero');
  assertClose(zeroTotal.netEnergyKcal, 500, 'net uses clamped total');
  assertClose(zeroTotal.cumulativeEnergyBalanceKcal, 500, 'cumulative uses clamped net');
  assertJsonValue(zeroTotal);

  const zeroGains = await importModule({
    'energyBalance.adaptiveThermogenesisDownGainPerKg': 0,
    'energyBalance.adaptiveThermogenesisUpGainPerKg': 0,
    'energyBalance.adaptiveThermogenesisMaxDownFraction': 0.5,
    'energyBalance.adaptiveThermogenesisMaxUpFraction': 0.5,
  }, profile);
  const zeroGainRound = runRound(zeroGains.heartbeat, {
    state: { ...zeroGains.initialState, slowMassChangeKg: 50 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  assert.equal(zeroGainRound.adaptiveThermogenesisKcal, 0, 'zero gains enabled yield zero adjustment');
  assertClose(zeroGainRound.totalExpenditureEnergyKcal, rawExpenditure, 'zero gains keep total raw');

  for (const slowMassChangeKg of [null, '4', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const written = runRound(enabled.heartbeat, {
      state: { ...enabled.initialState, slowMassChangeKg },
      bloodOxygen: { oxygenConsumptionMlMin: 250 },
    }).written;
    assert.equal(written.adaptiveThermogenesisKcal, null, `invalid delta ${String(slowMassChangeKg)} -> null`);
    assertClose(written.totalExpenditureEnergyKcal, rawExpenditure, `invalid delta ${String(slowMassChangeKg)} keeps total raw`);
  }
  const unknownProfile = await importModule(ADAPTIVE_PARAMS, { weightKg: 75, bodyFatPercent: null });
  assert.equal(unknownProfile.initialState.slowMassChangeKg, null);
  const unknownRound = runRound(unknownProfile.heartbeat, {
    state: unknownProfile.initialState,
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  assert.equal(unknownRound.adaptiveThermogenesisKcal, null, 'unknown slow mass change keeps adaptive null');
  assertClose(unknownRound.totalExpenditureEnergyKcal, rawExpenditure, 'unknown slow mass change keeps total raw');
});

test('adaptive thermogenesis normalizes negative zero at zero clamp and zero expenditure boundaries', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };
  const rawExpenditure = 250 * 0.005;

  const zeroMaxDown = await importModule({
    ...ADAPTIVE_PARAMS,
    'energyBalance.adaptiveThermogenesisMaxDownFraction': 0,
  }, profile);
  const clamped = runRound(zeroMaxDown.heartbeat, {
    state: { ...zeroMaxDown.initialState, slowMassChangeKg: -4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  assert.equal(Object.is(clamped.adaptiveThermogenesisKcal, 0), true, 'maxDown 0 with deficit yields +0');
  assert.equal(Object.is(clamped.adaptiveThermogenesisKcal, -0), false, 'maxDown 0 with deficit is not -0');
  assertClose(clamped.expenditureEnergyKcal, rawExpenditure, 'zero clamp keeps raw expenditure');
  assertClose(clamped.totalExpenditureEnergyKcal, rawExpenditure, 'zero clamp total equals raw expenditure');
  assertClose(clamped.netEnergyKcal, 500 - rawExpenditure, 'zero clamp net');
  assertClose(clamped.cumulativeEnergyBalanceKcal, 500 - rawExpenditure, 'zero clamp cumulative');
  assertClose(clamped.unallocatedEnergyKcal, 500 - rawExpenditure, 'zero clamp unallocated');
  assertJsonValue(clamped);

  const enabled = await importModule(ADAPTIVE_PARAMS, profile);
  const zeroExpenditure = runRound(enabled.heartbeat, {
    state: { ...enabled.initialState, slowMassChangeKg: -4 },
    bloodOxygen: { oxygenConsumptionMlMin: 0 },
    actions: [eatKnown(500)],
  }).written;
  assert.equal(Object.is(zeroExpenditure.adaptiveThermogenesisKcal, 0), true, 'zero expenditure with negative fraction yields +0');
  assert.equal(Object.is(zeroExpenditure.adaptiveThermogenesisKcal, -0), false, 'zero expenditure with negative fraction is not -0');
  assert.equal(zeroExpenditure.expenditureEnergyKcal, 0, 'zero expenditure raw');
  assert.equal(zeroExpenditure.totalExpenditureEnergyKcal, 0, 'zero expenditure total');
  assertClose(zeroExpenditure.netEnergyKcal, 500, 'zero expenditure net');
  assertClose(zeroExpenditure.cumulativeEnergyBalanceKcal, 500, 'zero expenditure cumulative');
  assertClose(zeroExpenditure.unallocatedEnergyKcal, 500, 'zero expenditure unallocated');
  assertJsonValue(zeroExpenditure);
});

test('adaptive thermogenesis conserves net unallocated energy, stays out of fat oxidation, and is not leptin-driven', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const profile = { weightKg: 75, bodyFatPercent: 20 };

  const slow = await importModule({ ...SLOW_PARAMS, ...ADAPTIVE_PARAMS }, profile);
  const first = runRound(slow.heartbeat, {
    state: slow.initialState,
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  assert.equal(first.adaptiveThermogenesisKcal, 0, 'round 1 uses initial slowMassChangeKg 0');
  assert.ok(first.slowMassChangeKg > 0, 'round 1 allocates slow mass and changes slowMassChangeKg');
  const second = runRound(slow.heartbeat, {
    state: first,
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  const expectedSecondAdaptive = second.expenditureEnergyKcal * expectedAdaptiveFraction(first.slowMassChangeKg);
  assertClose(second.adaptiveThermogenesisKcal, expectedSecondAdaptive, 'round 2 uses prior committed slowMassChangeKg');
  assertClose(
    second.totalExpenditureEnergyKcal,
    second.expenditureEnergyKcal + second.adaptiveThermogenesisKcal,
    'net uses total expenditure',
  );
  assertClose(second.netEnergyKcal, -second.totalExpenditureEnergyKcal, 'deficit net uses total expenditure');
  const allocatedKcal = (second.slowFatMassKg - first.slowFatMassKg) * SLOW_PARAMS['energyBalance.kcalPerKgFatMass']
    + (second.slowLeanMassKg - first.slowLeanMassKg) * SLOW_PARAMS['energyBalance.kcalPerKgLeanMass'];
  assertClose(
    second.unallocatedEnergyKcal,
    second.netEnergyKcal - allocatedKcal,
    'unallocated = net − allocated with adaptive total',
  );
  assertClose(
    second.unallocatedEnergyKcal + allocatedKcal,
    second.netEnergyKcal,
    'net conservation holds with adaptive total',
  );
  assertClose(
    second.slowMassChangeKg,
    first.slowMassChangeKg
      + (second.slowFatMassKg - first.slowFatMassKg)
      + (second.slowLeanMassKg - first.slowLeanMassKg),
    'slow mass change accumulates under the net-driven allocation',
  );
  assertJsonValue(second);

  const fatOx = await importModule({ ...FAT_OX_PARAMS, ...ADAPTIVE_PARAMS }, profile);
  const oxDeficit = runRound(fatOx.heartbeat, {
    state: { ...fatOx.initialState, slowMassChangeKg: -4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  const oxSurplus = runRound(fatOx.heartbeat, {
    state: { ...fatOx.initialState, slowMassChangeKg: 4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
    actions: [eatKnown(500)],
  }).written;
  assert.ok(oxDeficit.adaptiveThermogenesisKcal < 0 && oxSurplus.adaptiveThermogenesisKcal > 0);
  for (const field of [
    'expenditureEnergyKcal',
    'fatOxidationKcal',
    'fatOxidationShare',
    'substrateUnassignedKcal',
    'fatOxidizedG',
    'rqProxy',
  ]) {
    assertClose(oxDeficit[field], oxSurplus[field], `${field} unchanged by adaptive thermogenesis`);
  }
  assertClose(
    oxDeficit.fatOxidationKcal + oxDeficit.substrateUnassignedKcal,
    oxDeficit.expenditureEnergyKcal,
    'fat oxidation ledger decomposes raw expenditure only',
  );
  assertClose(
    oxDeficit.totalExpenditureEnergyKcal,
    oxDeficit.expenditureEnergyKcal + oxDeficit.adaptiveThermogenesisKcal,
    'adaptive sits outside the substrate split',
  );
  assert.ok(oxDeficit.netEnergyKcal > oxSurplus.netEnergyKcal, 'negative adaptive raises net relative to positive');

  const leptinAdaptive = await importModule({ ...LEPTIN_PARAMS, ...ADAPTIVE_PARAMS }, profile);
  const lowFat = runRound(leptinAdaptive.heartbeat, {
    state: { ...leptinAdaptive.initialState, slowFatMassKg: 5, slowMassChangeKg: -4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  const highFat = runRound(leptinAdaptive.heartbeat, {
    state: { ...leptinAdaptive.initialState, slowFatMassKg: 40, slowMassChangeKg: -4 },
    bloodOxygen: { oxygenConsumptionMlMin: 250 },
  }).written;
  assert.ok(lowFat.leptinRelative < highFat.leptinRelative, 'leptin proxy differs with slow fat mass');
  assertClose(lowFat.adaptiveThermogenesisKcal, highFat.adaptiveThermogenesisKcal, 'adaptive does not read leptin');
  assertClose(lowFat.totalExpenditureEnergyKcal, highFat.totalExpenditureEnergyKcal);
  assertClose(lowFat.netEnergyKcal, highFat.netEnergyKcal);
  assertJsonValue(lowFat);
});

test('adaptive thermogenesis parameters require all four or none and reject invalid bounds', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const partials = [
    ['only down gain', { 'energyBalance.adaptiveThermogenesisDownGainPerKg': 0.02 }],
    ['only up gain', { 'energyBalance.adaptiveThermogenesisUpGainPerKg': 0.01 }],
    ['only max down', { 'energyBalance.adaptiveThermogenesisMaxDownFraction': 0.3 }],
    ['only max up', { 'energyBalance.adaptiveThermogenesisMaxUpFraction': 0.25 }],
    ['down and up only', {
      'energyBalance.adaptiveThermogenesisDownGainPerKg': 0.02,
      'energyBalance.adaptiveThermogenesisUpGainPerKg': 0.01,
    }],
    ['three configured', {
      'energyBalance.adaptiveThermogenesisDownGainPerKg': 0.02,
      'energyBalance.adaptiveThermogenesisUpGainPerKg': 0.01,
      'energyBalance.adaptiveThermogenesisMaxDownFraction': 0.3,
    }],
  ];
  for (const [label, overrides] of partials) {
    await assert.rejects(
      importModule(overrides),
      /Parameter group energyBalance\.adaptiveThermogenesis adaptiveThermogenesisKcal must be entirely unset or fully configured/,
      label,
    );
  }
  const invalid = [
    ['negative down gain', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisDownGainPerKg': -0.01 }, /adaptiveThermogenesisDownGainPerKg/],
    ['negative up gain', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisUpGainPerKg': -0.01 }, /adaptiveThermogenesisUpGainPerKg/],
    ['negative max down', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisMaxDownFraction': -0.01 }, /adaptiveThermogenesisMaxDownFraction/],
    ['max down above one', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisMaxDownFraction': 1.01 }, /adaptiveThermogenesisMaxDownFraction/],
    ['negative max up', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisMaxUpFraction': -0.01 }, /adaptiveThermogenesisMaxUpFraction/],
    ['max up above one', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisMaxUpFraction': 1.01 }, /adaptiveThermogenesisMaxUpFraction/],
    ['string down gain', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisDownGainPerKg': '0.02' }, /adaptiveThermogenesisDownGainPerKg/],
    ['NaN up gain', { ...ADAPTIVE_PARAMS, 'energyBalance.adaptiveThermogenesisUpGainPerKg': Number.NaN }, /adaptiveThermogenesisUpGainPerKg/],
  ];
  for (const [label, overrides, pattern] of invalid) {
    await assert.rejects(importModule(overrides), pattern, label);
  }
  await importModule(ADAPTIVE_PARAMS);
});

test('adaptive thermogenesis enabled round fails atomically when a legacy upstream reading is invalid', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(ADAPTIVE_PARAMS, { weightKg: 75, bodyFatPercent: 20 });
  for (const [label, bloodOxygen] of [
    ['negative oxygen', { oxygenConsumptionMlMin: -1 }],
    ['missing oxygen', {}],
    ['null oxygen part', null],
  ]) {
    expectRoundThrows(module.heartbeat, {
      state: { ...module.initialState, slowMassChangeKg: -4 },
      bloodOxygen,
      actions: [eatKnown(500)],
    }, label);
  }
});
