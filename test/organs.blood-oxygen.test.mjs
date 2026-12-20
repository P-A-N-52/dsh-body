import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadParameters } from '../lib/parameters.js';
import { assertJsonValue } from '../json-safe.js';
import {
  actionTypes,
  balanceOxygen,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-compartments/blood-oxygen/oxygen.ts';

const parametersUrl = new URL(
  '../organs/human-compartments/blood-oxygen/oxygen.parameters.json',
  import.meta.url,
);

const PH_BASE = 6.1 + Math.log10(24 / (0.03 * 40));
const CO2_BASE = {
  co2StoreMl: 0,
  co2ProductionMlMin: 200,
  co2EliminationMlMin: 200,
  paco2MmHg: 40,
  paco2DeviationMmHg: 0,
  hco3MmolL: 24,
  ph: PH_BASE,
};
const BASELINE = {
  oxygenConsumptionMlMin: 250,
  oxygenSupplyMlMin: 250,
  spo2Percent: 97,
  oxygenDeficit: 0,
  basalOxygenDemandMlMin: 250,
  activityOxygenDemandMlMin: 0,
  digestionOxygenDemandMlMin: 0,
  basalOxygenModifier: 1,
  ...CO2_BASE,
};

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function round({
  activity,
  duodenum,
  lungsVentilation,
  thyroid,
  blood,
  sleep,
  ownState,
  dt = 60,
} = {}) {
  const writes = [];
  const io = {
    read: (partId) => {
      if (partId === 'bloodOxygen') return ownState;
      if (partId === 'physicalActivity') return activity;
      if (partId === 'duodenum') return duodenum;
      if (partId === 'lungsVentilation') return lungsVentilation;
      if (partId === 'thyroid') return thyroid;
      if (partId === 'blood') return blood;
      if (partId === 'sleep') return sleep;
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    write: (next) => { writes.push(next); },
  };
  if (dt === undefined) delete io.dt;
  heartbeat(io);
  return { written: writes.at(-1), writes };
}

function expectUpstreamError(
  { activity, duodenum, lungsVentilation, thyroid, blood, sleep },
  label,
) {
  const writes = [];
  assert.throws(
    () => heartbeat({
      read: (partId) => {
        if (partId === 'physicalActivity') return activity;
        if (partId === 'duodenum') return duodenum;
        if (partId === 'lungsVentilation') return lungsVentilation;
        if (partId === 'thyroid') return thyroid;
        if (partId === 'blood') return blood;
        if (partId === 'sleep') return sleep;
        return undefined;
      },
      actions: [],
      dt: 60,
      simulatedSeconds: 60,
      write: (next) => { writes.push(next); },
    }),
    Error,
    label,
  );
  assert.equal(writes.length, 0, `${label}: the round must not write`);
}

test('bloodOxygen exports the compartment contract at the resting baseline', () => {
  assert.equal(id, 'bloodOxygen');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    oxygenConsumptionMlMin: { unit: 'mL/min', mode: 'absolute' },
    oxygenSupplyMlMin: { unit: 'mL/min', mode: 'absolute' },
    spo2Percent: { unit: '%', mode: 'absolute' },
    oxygenDeficit: { unit: '1', mode: 'absolute' },
    basalOxygenDemandMlMin: { unit: 'mL/min', mode: 'absolute' },
    activityOxygenDemandMlMin: { unit: 'mL/min', mode: 'absolute' },
    digestionOxygenDemandMlMin: { unit: 'mL/min', mode: 'absolute' },
    basalOxygenModifier: { unit: '1', mode: 'absolute' },
    co2StoreMl: { unit: 'mL', mode: 'absolute' },
    co2ProductionMlMin: { unit: 'mL/min', mode: 'absolute' },
    co2EliminationMlMin: { unit: 'mL/min', mode: 'absolute' },
    paco2MmHg: { unit: 'mmHg', mode: 'absolute' },
    paco2DeviationMmHg: { unit: 'mmHg', mode: 'absolute' },
    hco3MmolL: { unit: 'mmol/L', mode: 'absolute' },
    ph: { unit: '1', mode: 'absolute' },
  });
  assert.deepEqual(initialState, BASELINE);
});

test('the blood oxygen parameters are design defaults with no source', () => {
  const data = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.owner, 'bloodOxygen');

  const byId = Object.fromEntries(
    data.parameters.map((parameter) => [parameter.id, parameter]),
  );
  assert.deepEqual(Object.keys(byId).sort(), [
    'bloodOxygen.activityGainMlMin',
    'bloodOxygen.basalMlMin',
    'bloodOxygen.baselineSpo2Percent',
    'bloodOxygen.carbonicPka',
    'bloodOxygen.co2BufferMlPerMmHg',
    'bloodOxygen.co2EliminationRatioAtReferencePaco2',
    'bloodOxygen.co2SolubilityMmolPerLMmHg',
    'bloodOxygen.digestionGain',
    'bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg',
    'bloodOxygen.minimumPaco2MmHg',
    'bloodOxygen.referenceHco3MmolL',
    'bloodOxygen.referencePaco2MmHg',
    'bloodOxygen.respiratoryQuotient',
  ]);
  for (const parameter of data.parameters) {
    assert.equal(parameter.status, 'design', `${parameter.id}: status`);
    assert.equal(parameter.source, null, `${parameter.id}: source`);
  }
  assert.equal(byId['bloodOxygen.basalMlMin'].unit, 'mL/min');
  assert.equal(byId['bloodOxygen.activityGainMlMin'].unit, 'mL/min');
  assert.equal(byId['bloodOxygen.digestionGain'].unit, '1');
  assert.equal(byId['bloodOxygen.baselineSpo2Percent'].unit, '%');
  assert.equal(byId['bloodOxygen.respiratoryQuotient'].unit, '1');
  assert.equal(byId['bloodOxygen.co2EliminationRatioAtReferencePaco2'].unit, '1');
  assert.equal(byId['bloodOxygen.referencePaco2MmHg'].unit, 'mmHg');
  assert.equal(byId['bloodOxygen.co2BufferMlPerMmHg'].unit, 'mL/mmHg');
  assert.equal(byId['bloodOxygen.minimumPaco2MmHg'].unit, 'mmHg');
  assert.equal(byId['bloodOxygen.referenceHco3MmolL'].unit, 'mmol/L');
  assert.equal(byId['bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg'].unit, 'mmol/(L·mmHg)');
  assert.equal(byId['bloodOxygen.carbonicPka'].unit, '1');
  assert.equal(byId['bloodOxygen.co2SolubilityMmolPerLMmHg'].unit, 'mmol/(L·mmHg)');

  assert.deepEqual(loadParameters(parametersUrl), {
    'bloodOxygen.activityGainMlMin': 1000,
    'bloodOxygen.basalMlMin': 250,
    'bloodOxygen.baselineSpo2Percent': 97,
    'bloodOxygen.carbonicPka': 6.1,
    'bloodOxygen.co2BufferMlPerMmHg': 400,
    'bloodOxygen.co2EliminationRatioAtReferencePaco2': 0.8,
    'bloodOxygen.co2SolubilityMmolPerLMmHg': 0.03,
    'bloodOxygen.digestionGain': 0.1,
    'bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg': 0.1,
    'bloodOxygen.minimumPaco2MmHg': 1,
    'bloodOxygen.referenceHco3MmolL': 24,
    'bloodOxygen.referencePaco2MmHg': 40,
    'bloodOxygen.respiratoryQuotient': 0.8,
  });
});

test('resting demand is basal plus the digestion term', () => {
  assert.deepEqual(round().written, BASELINE);
  assert.equal(
    round({ duodenum: { nutrientExposure: 0 } }).written.oxygenConsumptionMlMin,
    250,
    'zero exposure adds nothing',
  );
  const digested = round({ duodenum: { nutrientExposure: 0.5 } }).written;
  assert.equal(digested.oxygenConsumptionMlMin, 262.5);
  assert.equal(digested.oxygenSupplyMlMin, 262.5);
  assert.equal(digested.oxygenDeficit, 0);
  assert.equal(digested.spo2Percent, 97);
});

test('thyroid T4 scales basal demand and a missing thyroid keeps the neutral factor', () => {
  assert.equal(round().written.oxygenConsumptionMlMin, 250, 'missing thyroid is neutral');
  assertClose(
    round({ thyroid: { thyroxineRelative: 0 } }).written.oxygenConsumptionMlMin,
    150,
    'T4 0 gives factor 0.6',
  );
  assertClose(
    round({ thyroid: { thyroxineRelative: 0.5 } }).written.oxygenConsumptionMlMin,
    200,
    'T4 0.5 gives factor 0.8',
  );
  assertClose(
    round({ thyroid: { thyroxineRelative: 1 } }).written.oxygenConsumptionMlMin,
    250,
    'T4 1 gives factor 1.0 by the design formula',
  );
  assertClose(
    round({ thyroid: { thyroxineRelative: 2 } }).written.oxygenConsumptionMlMin,
    350,
    'T4 2 gives factor 1.4',
  );
  assertClose(
    round({ thyroid: { thyroxineRelative: 3 } }).written.oxygenConsumptionMlMin,
    450,
    'T4 3 gives factor 1.8',
  );

  const active = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    thyroid: { thyroxineRelative: 2 },
  }).written;
  assertClose(active.oxygenConsumptionMlMin, 1350, 'activity gain is not T4-scaled');
  assertClose(active.oxygenSupplyMlMin, 1350, 'supply follows demand');
  assert.equal(active.spo2Percent, 97);

  const digested = round({
    duodenum: { nutrientExposure: 0.5 },
    thyroid: { thyroxineRelative: 2 },
  }).written;
  assertClose(digested.oxygenConsumptionMlMin, 362.5, 'digestion term stays on basalMlMin');
});

test('T4-scaled demand follows the same capacity and SpO2 logic', () => {
  const capped = round({
    thyroid: { thyroxineRelative: 2 },
    lungsVentilation: { alveolarO2CapacityMlMin: 200, alveolarO2MlMin: 350 },
  }).written;
  assertClose(capped.oxygenConsumptionMlMin, 350, 'capped demand');
  assertClose(capped.oxygenSupplyMlMin, 200, 'capped supply');
  assertClose(capped.oxygenDeficit, 150 / 350, 'capped deficit');
  assertClose(capped.spo2Percent, 97 * (200 / 350), 'capped SpO2');

  const adequate = round({
    thyroid: { thyroxineRelative: 2 },
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 350 },
  }).written;
  assertClose(adequate.oxygenConsumptionMlMin, 350, 'adequate demand');
  assertClose(adequate.oxygenSupplyMlMin, 350, 'adequate supply');
  assert.equal(adequate.oxygenDeficit, 0);
  assert.equal(adequate.spo2Percent, 97);
});

test('activity adds the intensity-scaled oxygen gain only while exercise remains', () => {
  const active = round({ activity: { remainingExerciseMin: 10, intensity: 1 } }).written;
  assert.equal(active.oxygenConsumptionMlMin, 1250);
  assert.equal(active.oxygenSupplyMlMin, 1250);
  assert.equal(active.oxygenDeficit, 0);
  assert.equal(active.spo2Percent, 97);

  assert.equal(
    round({ activity: { remainingExerciseMin: 10, intensity: 0.5 } }).written
      .oxygenConsumptionMlMin,
    750,
  );
  assert.equal(
    round({ activity: { remainingExerciseMin: 0, intensity: 1 } }).written
      .oxygenConsumptionMlMin,
    250,
    'finished exercise adds nothing even if intensity is stale',
  );
  assert.equal(
    round({ activity: { remainingExerciseMin: 10, intensity: 0 } }).written
      .oxygenConsumptionMlMin,
    250,
    'zero intensity adds nothing',
  );

  const combined = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    duodenum: { nutrientExposure: 0.5 },
  }).written;
  assert.equal(combined.oxygenConsumptionMlMin, 1262.5);
});

test('capacity at or above demand keeps SpO2 at baseline and caps supply at demand', () => {
  const adequate = round({
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 250 },
  }).written;
  assert.deepEqual(adequate, BASELINE);

  const active = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 1250 },
  }).written;
  assert.deepEqual(active, {
    oxygenConsumptionMlMin: 1250,
    oxygenSupplyMlMin: 1250,
    spo2Percent: 97,
    oxygenDeficit: 0,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 1000,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    ...CO2_BASE,
    co2ProductionMlMin: 1000,
    co2EliminationMlMin: 1000,
  });

  const exact = round({
    lungsVentilation: { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: 250 },
  }).written;
  assert.deepEqual(exact, BASELINE);
});

test('capacity below demand produces a proportional deficit and SpO2 drop', () => {
  const half = round({
    lungsVentilation: { alveolarO2CapacityMlMin: 125, alveolarO2MlMin: 250 },
  }).written;
  assert.deepEqual(half, {
    oxygenConsumptionMlMin: 250,
    oxygenSupplyMlMin: 125,
    spo2Percent: 48.5,
    oxygenDeficit: 0.5,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 0,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    ...CO2_BASE,
  });
  assert.equal(half.basalOxygenDemandMlMin, half.oxygenConsumptionMlMin);

  const cappedAtActivityStart = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 900, alveolarO2MlMin: 1250 },
  }).written;
  assert.deepEqual(cappedAtActivityStart, {
    oxygenConsumptionMlMin: 1250,
    oxygenSupplyMlMin: 900,
    spo2Percent: 69.84,
    oxygenDeficit: 0.28,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 1000,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    ...CO2_BASE,
    co2ProductionMlMin: 1000,
    co2EliminationMlMin: 1000,
  });

  const activeHalf = round({
    activity: { remainingExerciseMin: 5, intensity: 0.5 },
    lungsVentilation: { alveolarO2CapacityMlMin: 375, alveolarO2MlMin: 750 },
  }).written;
  assert.equal(activeHalf.oxygenConsumptionMlMin, 750);
  assert.equal(activeHalf.oxygenSupplyMlMin, 375);
  assert.equal(activeHalf.oxygenDeficit, 0.5);
  assert.equal(activeHalf.spo2Percent, 48.5);

  const starved = round({
    lungsVentilation: { alveolarO2CapacityMlMin: 0, alveolarO2MlMin: 250 },
  }).written;
  assert.equal(starved.oxygenSupplyMlMin, 0);
  assert.equal(starved.oxygenDeficit, 1);
  assert.equal(starved.spo2Percent, 0);
});

test('a lagged low delivery readout does not desaturate at activity start', () => {
  const active = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    blood: {
      oxygenDeliveryMlMin: 970,
      maxOxygenDeliveryMlPerMin: 3177.72,
    },
  }).written;
  assert.deepEqual(active, {
    oxygenConsumptionMlMin: 1250,
    oxygenSupplyMlMin: 1250,
    spo2Percent: 97,
    oxygenDeficit: 0,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 1000,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    ...CO2_BASE,
    co2ProductionMlMin: 1000,
    co2EliminationMlMin: 1000,
  });

  const withVentilation = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 1250 },
    blood: {
      oxygenDeliveryMlMin: 970,
      maxOxygenDeliveryMlPerMin: 3177.72,
    },
  }).written;
  assert.deepEqual(withVentilation, active);
});

test('maximum oxygen delivery caps supply as a third limit', () => {
  const half = round({ blood: { maxOxygenDeliveryMlPerMin: 125 } }).written;
  assert.deepEqual(half, {
    oxygenConsumptionMlMin: 250,
    oxygenSupplyMlMin: 125,
    spo2Percent: 48.5,
    oxygenDeficit: 0.5,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 0,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    ...CO2_BASE,
  });

  const starved = round({ blood: { maxOxygenDeliveryMlPerMin: 0 } }).written;
  assert.equal(starved.oxygenSupplyMlMin, 0);
  assert.equal(starved.oxygenDeficit, 1);
  assert.equal(starved.spo2Percent, 0);

  const ample = round({ blood: { maxOxygenDeliveryMlPerMin: 9000 } }).written;
  assert.deepEqual(ample, BASELINE);

  const active = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    blood: { maxOxygenDeliveryMlPerMin: 900 },
  }).written;
  assert.equal(active.oxygenSupplyMlMin, 900);
  assert.equal(active.oxygenDeficit, 0.28);
  assertClose(active.spo2Percent, 69.84, 'circulation-limited SpO2');
});

test('the tightest of ventilation and circulation caps the supply', () => {
  const ventilationTight = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 1000, alveolarO2MlMin: 1250 },
    blood: { maxOxygenDeliveryMlPerMin: 2000 },
  }).written;
  assert.equal(ventilationTight.oxygenSupplyMlMin, 1000);
  assertClose(ventilationTight.oxygenDeficit, 0.2, 'ventilation-limited deficit');
  assertClose(ventilationTight.spo2Percent, 77.6, 'ventilation-limited SpO2');

  const circulationTight = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 5000, alveolarO2MlMin: 1250 },
    blood: { maxOxygenDeliveryMlPerMin: 250 },
  }).written;
  assert.equal(circulationTight.oxygenSupplyMlMin, 250);
  assertClose(circulationTight.oxygenDeficit, 0.8, 'circulation-limited deficit');
  assertClose(circulationTight.spo2Percent, 19.4, 'circulation-limited SpO2');
});

test('a missing blood part keeps the ventilation-only cap', () => {
  const cappedByLungs = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 900, alveolarO2MlMin: 1250 },
  }).written;
  assert.equal(cappedByLungs.oxygenSupplyMlMin, 900);
  assert.equal(cappedByLungs.oxygenDeficit, 0.28);

  const uncapped = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
  }).written;
  assert.equal(uncapped.oxygenSupplyMlMin, 1250);
  assert.equal(uncapped.spo2Percent, 97);
});

test('zero demand is a balanced edge and never produces NaN', () => {
  assert.deepEqual(balanceOxygen(0, 0), { oxygenDeficit: 0, spo2Percent: 97 });
  assert.deepEqual(balanceOxygen(0, 100), { oxygenDeficit: 0, spo2Percent: 97 });
});

test('a missing lungsVentilation means full supply from demand and baseline SpO2', () => {
  for (const written of [
    round().written,
    round({ activity: { remainingExerciseMin: 10, intensity: 1 } }).written,
    round({ duodenum: { nutrientExposure: 0.5 } }).written,
  ]) {
    assert.equal(written.oxygenSupplyMlMin, written.oxygenConsumptionMlMin);
    assert.equal(written.oxygenDeficit, 0);
    assert.equal(written.spo2Percent, 97);
  }
});

test('invalid loaded upstream fields fail the round without writing', () => {
  const invalidActivity = [
    ['empty activity', {}],
    ['missing intensity', { remainingExerciseMin: 10 }],
    ['missing remaining minutes', { intensity: 1 }],
    ['non-finite remaining minutes', { remainingExerciseMin: Number.NaN, intensity: 1 }],
    ['negative remaining minutes', { remainingExerciseMin: -1, intensity: 1 }],
    ['intensity below zero', { remainingExerciseMin: 10, intensity: -0.1 }],
    ['intensity above one', { remainingExerciseMin: 10, intensity: 1.0001 }],
    ['non-numeric intensity', { remainingExerciseMin: 10, intensity: '1' }],
  ];
  for (const [label, activity] of invalidActivity) {
    expectUpstreamError({ activity }, label);
  }

  const invalidDuodenum = [
    ['empty duodenum', {}],
    ['non-finite exposure', { nutrientExposure: Number.NaN }],
    ['infinite exposure', { nutrientExposure: Number.POSITIVE_INFINITY }],
    ['negative exposure', { nutrientExposure: -0.1 }],
    ['non-numeric exposure', { nutrientExposure: '0.5' }],
  ];
  for (const [label, duodenum] of invalidDuodenum) {
    expectUpstreamError({ duodenum }, label);
  }

  const invalidLungs = [
    ['empty lungs ventilation', {}],
    ['old supply readout without capacity', { alveolarO2MlMin: 125 }],
    ['non-finite capacity', { alveolarO2CapacityMlMin: Number.NaN }],
    ['infinite capacity', { alveolarO2CapacityMlMin: Number.POSITIVE_INFINITY }],
    ['negative capacity', { alveolarO2CapacityMlMin: -1 }],
    ['non-numeric capacity', { alveolarO2CapacityMlMin: '9000' }],
    ['missing alveolar oxygen', { alveolarO2CapacityMlMin: 250 }],
    ['NaN alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: Number.NaN }],
    ['infinite alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: Number.POSITIVE_INFINITY }],
    ['negative alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: -1 }],
    ['non-numeric alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: '250' }],
    ['null alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: null }],
  ];
  for (const [label, lungsVentilation] of invalidLungs) {
    expectUpstreamError({ lungsVentilation }, label);
  }

  const invalidThyroid = [
    ['empty thyroid', {}],
    ['NaN T4', { thyroxineRelative: Number.NaN }],
    ['positive infinity T4', { thyroxineRelative: Number.POSITIVE_INFINITY }],
    ['negative infinity T4', { thyroxineRelative: Number.NEGATIVE_INFINITY }],
    ['negative T4', { thyroxineRelative: -0.1 }],
    ['non-numeric T4', { thyroxineRelative: '1' }],
  ];
  for (const [label, thyroid] of invalidThyroid) {
    expectUpstreamError({ thyroid }, label);
  }

  const invalidBlood = [
    ['empty blood', {}],
    ['old delivery readout without capacity', {
      oxygenDeliveryMlMin: 970,
      cardiacOutputMlMin: 5000,
      spo2Percent: 97,
    }],
    ['NaN capacity', { maxOxygenDeliveryMlPerMin: Number.NaN }],
    ['infinite capacity', { maxOxygenDeliveryMlPerMin: Number.POSITIVE_INFINITY }],
    ['negative infinity capacity', { maxOxygenDeliveryMlPerMin: Number.NEGATIVE_INFINITY }],
    ['negative capacity', { maxOxygenDeliveryMlPerMin: -1 }],
    ['non-numeric capacity', { maxOxygenDeliveryMlPerMin: '900' }],
    ['null capacity', { maxOxygenDeliveryMlPerMin: null }],
    ['null blood', null],
    ['non-object blood', 42],
  ];
  for (const [label, blood] of invalidBlood) {
    expectUpstreamError({ blood }, label);
  }
});

test('blood oxygen output is finite and JSON-safe', () => {
  const cases = [
    ['no upstream parts', {}],
    [
      'activity, digestion and adequate capacity',
      {
        activity: { remainingExerciseMin: 10, intensity: 0.37 },
        duodenum: { nutrientExposure: 0.5 },
        lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 250 },
        thyroid: { thyroxineRelative: 1.5 },
      },
    ],
    ['high T4 and zero capacity', {
      thyroid: { thyroxineRelative: 2 },
      lungsVentilation: { alveolarO2CapacityMlMin: 0, alveolarO2MlMin: 0 },
    }],
    [
      'capacity below active demand',
      {
        activity: { remainingExerciseMin: 0.5, intensity: 1 },
        lungsVentilation: { alveolarO2CapacityMlMin: 900, alveolarO2MlMin: 900 },
      },
    ],
    [
      'circulation below active demand',
      {
        activity: { remainingExerciseMin: 0.5, intensity: 1 },
        blood: { maxOxygenDeliveryMlPerMin: 400 },
      },
    ],
  ];

  for (const [label, input] of cases) {
    const { written, writes } = round(input);
    assert.equal(writes.length, 1, label);
    for (const [field, value] of Object.entries(written)) {
      assert.ok(Number.isFinite(value), `${label}: ${field} must be finite`);
    }
    assertJsonValue(written);
    assert.deepEqual(JSON.parse(JSON.stringify(written)), written, label);
  }
});


test('CO2 conservation follows production minus elimination times dtMin and never clamps the store', () => {
  const lungs = { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 250 };
  const active = { activity: { remainingExerciseMin: 10, intensity: 1 }, lungsVentilation: lungs };
  const cases = [
    ['dt 60', 60, 800],
    ['dt 30', 30, 400],
    ['dt 120', 120, 1600],
    ['dt omitted defaults to 60', undefined, 800],
    ['dt NaN defaults to 60', Number.NaN, 800],
    ['dt Infinity defaults to 60', Number.POSITIVE_INFINITY, 800],
    ['dt 0 leaves store unchanged', 0, 0],
    ['negative dt clamps to zero', -60, 0],
  ];
  for (const [label, dt, expectedDelta] of cases) {
    const { written } = round({ ...active, dt });
    const dtMin = dt === undefined || Number.isNaN(dt) || dt === Number.POSITIVE_INFINITY
      ? 1
      : Math.max(0, dt) / 60;
    assert.equal(written.co2ProductionMlMin, 1000, `${label}: production`);
    assert.equal(written.co2EliminationMlMin, 200, `${label}: elimination uses proxy 250 at reference`);
    assertClose(
      written.co2StoreMl,
      0 + (written.co2ProductionMlMin - written.co2EliminationMlMin) * dtMin,
      `${label}: conservation`,
    );
    assertClose(written.co2StoreMl, expectedDelta, `${label}: store delta`);
    assertClose(written.paco2MmHg, 40 + written.co2StoreMl / 400, `${label}: PaCO2`);
    assertClose(written.paco2DeviationMmHg, written.paco2MmHg - 40, `${label}: deviation`);
  }

  const negative = round({
    ownState: { co2StoreMl: -500 },
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 1000 },
    dt: 60,
  }).written;
  const paco2Prev = 40 - 500 / 400;
  const elimination = 0.8 * 1000 * (paco2Prev / 40);
  assertClose(negative.co2EliminationMlMin, elimination, 'elimination uses previous negative-store PaCO2');
  assertClose(
    negative.co2StoreMl,
    -500 + (200 - elimination),
    'negative store is conserved without clamping',
  );
  assertClose(negative.paco2MmHg, 40 + negative.co2StoreMl / 400, 'PaCO2 follows the negative store');
});

test('imbalanced CO2 production and elimination move PaCO2, HCO3 and pH in the expected directions', () => {
  const highStore = round({
    activity: { remainingExerciseMin: 10, intensity: 1 },
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 250 },
    dt: 60,
  }).written;
  assert.equal(highStore.co2ProductionMlMin, 1000);
  assert.equal(highStore.co2EliminationMlMin, 200);
  assert.ok(highStore.paco2MmHg > 40);
  assert.ok(highStore.paco2DeviationMmHg > 0);
  assert.equal(highStore.hco3MmolL, 24 + 0.1 * (highStore.paco2MmHg - 40));
  assert.ok(highStore.ph < PH_BASE);
  assert.ok(highStore.hco3MmolL > 24);

  const lowStore = round({
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 1000 },
    dt: 60,
  }).written;
  assert.equal(lowStore.co2ProductionMlMin, 200);
  assert.equal(lowStore.co2EliminationMlMin, 800);
  assert.equal(lowStore.co2StoreMl, -600);
  assert.ok(lowStore.paco2MmHg < 40);
  assert.ok(lowStore.paco2DeviationMmHg < 0);
  assert.ok(lowStore.hco3MmolL < 24);
  assert.ok(lowStore.ph > PH_BASE);

  // Next round uses the updated store in paco2Prev for elimination and retains direction.
  const continued = round({
    ownState: lowStore,
    lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 1000 },
    dt: 60,
  }).written;
  assertClose(continued.co2EliminationMlMin, 0.8 * 1000 * ((40 - 600 / 400) / 40), 'next elimination uses previous PaCO2');
  assertClose(continued.co2StoreMl, -600 + (200 - continued.co2EliminationMlMin), 'conservation round 2');
  assert.ok(continued.paco2MmHg < lowStore.paco2MmHg);
});

test('pH and bicarbonate readouts match the design Henderson-Hasselbalch values and clamp safely', () => {
  assertClose(PH_BASE, 7.401, 'reference pH ~7.4010', 0.001);
  const high = round({
    ownState: { co2StoreMl: 8000 },
    dt: 0,
  }).written;
  assert.equal(high.paco2MmHg, 60, 'store 8000 / 400 gives PaCO2 60');
  assert.equal(high.hco3MmolL, 26, 'linear acute HCO3 gain 0.1 x +20');
  assertClose(
    high.ph,
    6.1 + Math.log10(26 / (0.03 * 60)),
    'pH from HCO3 and PaCO2',
    1e-12,
  );

  const low = round({
    ownState: { co2StoreMl: -4000 },
    dt: 0,
  }).written;
  assert.equal(low.paco2MmHg, 30, 'store -4000 / 400 gives PaCO2 30');
  assert.equal(low.hco3MmolL, 23, 'linear acute HCO3 gain 0.1 x -10');
  assertClose(low.ph, 6.1 + Math.log10(23 / (0.03 * 30)), 'low PaCO2 pH', 1e-12);
  assertClose(low.ph, 7.508, 'PaCO2 30 pH ~7.508', 0.001);

  const clamped = round({
    ownState: { co2StoreMl: -100000 },
    dt: 0,
  }).written;
  assert.equal(clamped.paco2MmHg, 1, 'readout clamps at minimumPaco2MmHg');
  assert.equal(clamped.paco2DeviationMmHg, -39, 'deviation reports clamped readout');
  assert.equal(clamped.hco3MmolL, 24 - 0.1 * 39, 'HCO3 uses clamped deviation');
  assert.ok(Number.isFinite(clamped.ph), 'pH stays finite at clamped PaCO2');
  assert.equal(clamped.co2StoreMl, -100000, 'store itself is not clamped');

  const zeroGain = round({
    ownState: { co2StoreMl: -100000 },
    dt: 0,
  }).written;
  assert.ok(zeroGain.hco3MmolL > 0, 'HCO3 stays positive');
});

test('a missing lungsVentilation falls back to demand as the alveolar proxy while present invalid fields fail', () => {
  const digested = round({ duodenum: { nutrientExposure: 0.5 } }).written;
  assert.equal(digested.oxygenConsumptionMlMin, 262.5);
  assertClose(digested.co2ProductionMlMin, 0.8 * 262.5, 'production from demand');
  assertClose(digested.co2EliminationMlMin, 0.8 * 262.5, 'missing lungs proxy falls back to demand');
  assert.equal(digested.co2StoreMl, 0);
  assert.equal(digested.paco2MmHg, 40);

  for (const [label, lungsVentilation] of [
    ['missing alveolar oxygen', { alveolarO2CapacityMlMin: 250 }],
    ['negative alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: -0.1 }],
    ['NaN alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: Number.NaN }],
    ['infinite alveolar oxygen', { alveolarO2CapacityMlMin: 250, alveolarO2MlMin: Number.POSITIVE_INFINITY }],
  ]) {
    assert.throws(() => round({ lungsVentilation }), Error, label);
  }
});

test('old direct states without the CO2 fields backfill the store from initialState and reject invalid stores', () => {
  const oldState = {
    oxygenConsumptionMlMin: 300,
    oxygenSupplyMlMin: 300,
    spo2Percent: 97,
    oxygenDeficit: 0,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 0,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
  };
  const migrated = round({ ownState: oldState }).written;
  assert.equal(migrated.co2StoreMl, 0, 'missing store starts at reference offset 0');
  assert.equal(migrated.co2ProductionMlMin, 200);
  assert.equal(migrated.paco2MmHg, 40);
  assert.equal(migrated.ph, PH_BASE);

  for (const [label, ownState] of [
    ['NaN store', { co2StoreMl: Number.NaN }],
    ['infinite store', { co2StoreMl: Number.POSITIVE_INFINITY }],
    ['string store', { co2StoreMl: '0' }],
    ['non-object state', 42],
  ]) {
    assert.throws(() => round({ ownState }), Error, label);
  }
});

test('CO2 and acid-base output stays finite and JSON-safe across extreme stores', () => {
  for (const ownState of [
    undefined,
    { co2StoreMl: 1e9 },
    { co2StoreMl: -1e9 },
  ]) {
    const { written, writes } = round({
      ownState,
      activity: { remainingExerciseMin: 10, intensity: 1 },
      lungsVentilation: { alveolarO2CapacityMlMin: 9000, alveolarO2MlMin: 0 },
      dt: 60,
    });
    assert.equal(writes.length, 1);
    for (const [field, value] of Object.entries(written)) {
      assert.ok(Number.isFinite(value), `${field} must be finite`);
    }
    assertJsonValue(written);
    assert.deepEqual(JSON.parse(JSON.stringify(written)), written);
  }
});
