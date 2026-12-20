import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadParameters } from '../lib/parameters.js';
import { assertJsonValue } from '../json-safe.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/lungs/ventilation.ts';

const parametersUrl = new URL(
  '../organs/human-organs/lungs/ventilation.parameters.json',
  import.meta.url,
);

function round(bloodOxygen, thermoregulation, extras = {}) {
  const writes = [];
  heartbeat({
    read: (partId) => {
      if (partId === 'bloodOxygen') return bloodOxygen;
      if (partId === 'thermoregulation') return thermoregulation;
      if (Object.hasOwn(extras, partId)) return extras[partId];
      return undefined;
    },
    write: (next) => { writes.push(next); },
  });
  return { written: writes[writes.length - 1], writes };
}

function demand(value, chemical = {}) {
  return {
    oxygenConsumptionMlMin: value,
    spo2Percent: 97,
    paco2DeviationMmHg: 0,
    ...chemical,
  };
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

const extraction = 0.058333;
const deadSpace = 1.4;
const capacityO2 = 60000 * (extraction / deadSpace);
const restingO2 = 6000 * (extraction / deadSpace);

test('lungsVentilation exports the automatic ventilation contract without actions', () => {
  assert.equal(id, 'lungsVentilation');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    tidalVolumeMl: { unit: 'mL', mode: 'absolute' },
    respiratoryRatePerMin: { unit: '1/min', mode: 'absolute' },
    ventilationMlMin: { unit: 'mL/min', mode: 'absolute' },
    alveolarO2MlMin: { unit: 'mL/min', mode: 'absolute' },
    alveolarO2CapacityMlMin: { unit: 'mL/min', mode: 'absolute' },
  });
  assert.equal(initialState.tidalVolumeMl, 500);
  assert.equal(initialState.respiratoryRatePerMin, 12);
  assert.equal(initialState.ventilationMlMin, 6000);
  assertClose(initialState.alveolarO2MlMin, restingO2, 'initial alveolar oxygen');
  assertClose(initialState.alveolarO2CapacityMlMin, capacityO2, 'initial alveolar capacity');
  assertClose(initialState.alveolarO2CapacityMlMin, 2500, 'capacity matches ~2500 mL/min VO2max', 0.1);

  const { written, writes } = round(demand(250));
  assert.equal(writes.length, 1);
  assert.deepEqual(Object.keys(written).sort(), Object.keys(fields).sort());
  assertClose(written.tidalVolumeMl, 500, 'resting tidal volume ~500', 1e-2);
  assertClose(written.respiratoryRatePerMin, 12, 'resting rate ~12', 1e-3);
  assertClose(written.ventilationMlMin, 6000, 'resting ventilation ~6000', 0.1);
  assertClose(written.alveolarO2MlMin, 250, 'resting alveolar oxygen');
  assertClose(written.alveolarO2CapacityMlMin, capacityO2, 'capacity');
});

test('alveolar oxygen capacity is ~2500 mL/min independent of demand', () => {
  const cases = [
    ['basal fallback', undefined],
    ['zero demand', demand(0)],
    ['resting demand', demand(250)],
    ['at the capacity', demand(capacityO2)],
    ['above the capacity', demand(4000)],
  ];

  for (const [label, reading] of cases) {
    const { written } = round(reading);
    assertClose(written.alveolarO2CapacityMlMin, capacityO2, label);
    assert.ok(written.tidalVolumeMl >= 500 && written.tidalVolumeMl <= 2100, label);
  }
});

test('the ventilation parameters keep expected design defaults and sources', () => {
  const data = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.owner, 'lungsVentilation');

  const expected = {
    'lungsVentilation.restingTidalVolumeMl': { value: 500, unit: 'mL', source: null },
    'lungsVentilation.restingRatePerMin': { value: 12, unit: '1/min', source: null },
    'lungsVentilation.maxRatePerMin': { value: 40, unit: '1/min', source: null },
    'lungsVentilation.restingVentilationMlMin': { value: 6000, unit: 'mL/min', source: null },
    'lungsVentilation.maxVentilationMlMin': { value: 60000, unit: 'mL/min', source: null },
    'lungsVentilation.inspiredO2Fraction': { value: 0.058333, unit: '1', source: null },
    'lungsVentilation.deadSpaceFactor': { value: 1.4, unit: '1', source: null },
    'lungsVentilation.pantingGain': { value: 1500, unit: 'mL/(min·°C)', source: null },
    'lungsVentilation.deepSleepFloorFactor': { value: 0.82, unit: '1', source: null },
    'lungsVentilation.lightSleepFloorFactor': { value: 0.9, unit: '1', source: null },
    'lungsVentilation.sleepSympatheticBypassThresholdMm': { value: 20, unit: 'mm', source: null },
    'lungsVentilation.sympatheticVentilationGainMlPerMinPerMm': { value: 80, unit: 'mL/(min·mm)', source: null },
    'lungsVentilation.maxTidalVolumeMl': { value: 2100, unit: 'mL', source: 'SRC-LOE-2014' },
    'lungsVentilation.tidalScaleVentilationMlMin': { value: 30000, unit: 'mL/min', source: 'SRC-NEDER-2003' },
    'lungsVentilation.restThermalThresholdOffsetC': { value: 0.8, unit: '°C', source: 'SRC-TSUJI-2012' },
    'lungsVentilation.exercisePantingFactor': { value: 0.35, unit: '1', source: 'SRC-TSUJI-2012' },
    'lungsVentilation.sympatheticTidalCompressionFactor': { value: 0.25, unit: '1', source: null },
    'lungsVentilation.co2VentilationGainMlMinPerMmHg': { value: 500, unit: 'mL/(min·mmHg)', source: null },
    'lungsVentilation.hypoxicVentilationGainMlMinPerPercent': { value: 450, unit: 'mL/(min·%)', source: null },
    'lungsVentilation.hypoxiaThresholdSpo2Percent': { value: 90, unit: '%', source: null },
    'lungsVentilation.lowerVentilationFloorFactor': { value: 0.5, unit: '1', source: null },
    'lungsVentilation.minRatePerMin': { value: 6, unit: '1/min', source: null },
    'lungsVentilation.hypopneaTidalVolumeFloorFraction': { value: 0.7, unit: '1', source: null },
  };
  assert.deepEqual(
    data.parameters.map((parameter) => parameter.id),
    Object.keys(expected),
  );

  for (const [parameterId, { value, unit, source }] of Object.entries(expected)) {
    const parameter = data.parameters.find((entry) => entry.id === parameterId);
    assert.ok(parameter, `${parameterId} must be declared`);
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, 'design', `${parameterId}: status`);
    assert.equal(parameter.source, source, `${parameterId}: source`);
  }

  assert.deepEqual(
    loadParameters(parametersUrl),
    Object.fromEntries(
      Object.entries(expected).map(([parameterId, { value }]) => [parameterId, value]),
    ),
  );
});

test('a missing bloodOxygen part falls back to basal demand and resting ventilation', () => {
  for (const [label, reading] of [
    ['missing part', undefined],
    ['explicit basal demand', demand(250)],
  ]) {
    const { written, writes } = round(reading);
    assert.equal(writes.length, 1, label);
    assertClose(written.tidalVolumeMl, 500, label, 1e-2);
    assertClose(written.respiratoryRatePerMin, 12, label, 1e-3);
    assertClose(written.ventilationMlMin, 6000, label, 0.1);
    assertClose(written.alveolarO2MlMin, 250, `${label}: alveolar oxygen`);
  }

  const belowResting = round(demand(100)).written;
  assert.equal(belowResting.ventilationMlMin, 6000);
  assert.equal(belowResting.respiratoryRatePerMin, 12);
  assertClose(belowResting.alveolarO2MlMin, restingO2, 'below resting clamps to 6000');
});

test('rising demand raises both tidal volume and respiratory rate along Hey plot curve', () => {
  const moderate = round(demand(750)).written;
  const hard = round(demand(1250)).written;

  assert.ok(moderate.tidalVolumeMl > 900 && moderate.tidalVolumeMl < 1200, 'VT recruits first');
  assertClose(moderate.ventilationMlMin, 18000, 'moderate demand ventilation', 0.2);
  assertClose(
    moderate.respiratoryRatePerMin,
    moderate.ventilationMlMin / moderate.tidalVolumeMl,
    'moderate demand rate follows VE / VT',
    1e-6,
  );
  assertClose(moderate.alveolarO2MlMin, 750, 'moderate demand alveolar oxygen');

  assert.ok(hard.tidalVolumeMl > moderate.tidalVolumeMl && hard.tidalVolumeMl < 2100);
  assertClose(hard.ventilationMlMin, 30000, 'hard demand ventilation', 0.3);
  assertClose(
    hard.respiratoryRatePerMin,
    hard.ventilationMlMin / hard.tidalVolumeMl,
    'hard demand rate follows VE / VT',
    1e-6,
  );
  assertClose(hard.alveolarO2MlMin, 1250, 'hard demand alveolar oxygen');

  assert.ok(hard.ventilationMlMin > moderate.ventilationMlMin);
  assert.ok(hard.respiratoryRatePerMin > moderate.respiratoryRatePerMin);
  assert.ok(hard.alveolarO2MlMin > moderate.alveolarO2MlMin);
});

test('a hot core temperature adds exercise-attenuated or rest thermal panting above threshold', () => {
  const atSetpoint = round(demand(750), { coreTemperatureC: 37 }).written;
  const hotRest = round(demand(750), { coreTemperatureC: 38 }).written;
  const hotterRest = round(demand(750), { coreTemperatureC: 40 }).written;
  const cold = round(demand(750), { coreTemperatureC: 36 }).written;

  const base750 = (750 * deadSpace) / extraction;
  assertClose(atSetpoint.ventilationMlMin, base750, 'at the setpoint');
  assertClose(hotRest.ventilationMlMin, base750 + 300, 'rest threshold 37.8 C gives 0.2 * 1500');
  assertClose(
    hotRest.respiratoryRatePerMin,
    hotRest.ventilationMlMin / hotRest.tidalVolumeMl,
    'rate follows dynamic VE / VT',
  );
  assertClose(
    hotRest.alveolarO2MlMin,
    (base750 + 300) * (extraction / deadSpace),
    'alveolar oxygen follows ventilation',
  );
  assertClose(hotterRest.ventilationMlMin, base750 + 3300, '2.2 degrees above 37.8 C threshold');
  assertClose(cold.ventilationMlMin, base750, 'below the setpoint adds no panting');
});

test('resting hyperthermia crosses passive threshold above +0.8 C without false panting at +0.5 C', () => {
  const mildPostExercise = round(demand(250), { coreTemperatureC: 37.5 }).written;
  assertClose(mildPostExercise.ventilationMlMin, 6000, '37.5 C at rest does not falsely pant', 0.1);
  assertClose(mildPostExercise.respiratoryRatePerMin, 12, 'resting RR stays calm at 37.5 C', 1e-3);

  const restingHot = round(demand(250), { coreTemperatureC: 38 }).written;
  const expectedRest = (250 * deadSpace) / extraction + 300;
  assertClose(restingHot.ventilationMlMin, expectedRest, 'resting hyperthermia above 37.8 C adds 300 mL/min');
  assertClose(restingHot.respiratoryRatePerMin, restingHot.ventilationMlMin / restingHot.tidalVolumeMl, 'rate follows VE/VT');

  const lowDemandHot = round(demand(100), { coreTemperatureC: 40 }).written;
  assertClose(lowDemandHot.ventilationMlMin, 6000 + 3300, 'panting adds on top of resting floor');
  assertClose(lowDemandHot.respiratoryRatePerMin, lowDemandHot.ventilationMlMin / lowDemandHot.tidalVolumeMl);

  const capped = round(demand(2499), { coreTemperatureC: 200 }).written;
  assert.equal(capped.ventilationMlMin, 60000);
  assertClose(capped.respiratoryRatePerMin, 60000 / capped.tidalVolumeMl);
});

test('missing thermoregulation adds no panting term', () => {
  assert.deepEqual(
    round(demand(750)).written,
    round(demand(750), { coreTemperatureC: 37 }).written,
  );
});

test('a loaded thermoregulation with an invalid core temperature fails without writing', () => {
  const invalid = [
    ['empty part', {}],
    ['missing temperature', { setpointC: 37 }],
    ['null temperature', { coreTemperatureC: null }],
    ['NaN temperature', { coreTemperatureC: Number.NaN }],
    ['positive infinite temperature', { coreTemperatureC: Number.POSITIVE_INFINITY }],
    ['negative infinite temperature', { coreTemperatureC: Number.NEGATIVE_INFINITY }],
    ['string temperature', { coreTemperatureC: '38' }],
  ];

  for (const [label, thermoregulation] of invalid) {
    const writes = [];
    assert.throws(
      () => heartbeat({
        read: (partId) => {
          if (partId === 'bloodOxygen') return demand(750);
          if (partId === 'thermoregulation') return thermoregulation;
          return undefined;
        },
        write: (next) => { writes.push(next); },
      }),
      Error,
      label,
    );
    assert.equal(writes.length, 0, `${label}: the round must not write`);
  }
});

test('hitting maxVentilationMlMin caps alveolar oxygen supply', () => {
  const atCap = round(demand(capacityO2)).written;
  assert.equal(atCap.ventilationMlMin, 60000);
  assertClose(atCap.respiratoryRatePerMin, 60000 / atCap.tidalVolumeMl);
  assertClose(atCap.alveolarO2MlMin, capacityO2, 'oxygen at the ventilation cap');

  const aboveCap = round(demand(4000)).written;
  assert.equal(aboveCap.ventilationMlMin, 60000);
  assertClose(aboveCap.respiratoryRatePerMin, 60000 / aboveCap.tidalVolumeMl);
  assertClose(aboveCap.alveolarO2MlMin, capacityO2, 'oxygen above the ventilation cap');
  assert.ok(aboveCap.alveolarO2MlMin < 4000, 'supply stays below the unmet demand');
});

test('zero demand stays at resting ventilation without NaN', () => {
  const { written } = round(demand(0));

  assert.equal(written.tidalVolumeMl, 500);
  assert.equal(written.ventilationMlMin, 6000);
  assert.equal(written.respiratoryRatePerMin, 12);
  assertClose(written.alveolarO2MlMin, restingO2, 'zero demand alveolar oxygen');
  for (const [field, value] of Object.entries(written)) {
    assert.ok(Number.isFinite(value), `${field} must be finite`);
  }
});

test('a loaded bloodOxygen with invalid demand fails the round without writing', () => {
  const invalid = [
    ['empty part', {}],
    ['missing demand', { other: 1 }],
    ['NaN demand', { oxygenConsumptionMlMin: Number.NaN }],
    ['infinite demand', { oxygenConsumptionMlMin: Number.POSITIVE_INFINITY }],
    ['negative infinite demand', { oxygenConsumptionMlMin: Number.NEGATIVE_INFINITY }],
    ['negative demand', { oxygenConsumptionMlMin: -1 }],
    ['null demand', { oxygenConsumptionMlMin: null }],
    ['string demand', { oxygenConsumptionMlMin: '250' }],
    ['non-object part', 42],
  ];

  for (const [label, reading] of invalid) {
    const writes = [];
    assert.throws(
      () => heartbeat({
        read: (partId) => (partId === 'bloodOxygen' ? reading : undefined),
        write: (next) => { writes.push(next); },
      }),
      Error,
      label,
    );
    assert.equal(writes.length, 0, `${label}: the round must not write`);
  }
});

test('ventilation output is finite and JSON-safe', () => {
  const cases = [
    ['basal fallback', undefined],
    ['zero demand', demand(0)],
    ['below resting', demand(100)],
    ['between', demand(2000)],
    ['fractional', demand(1234.5)],
    ['at the cap', demand(9000)],
    ['above the cap', demand(12000)],
  ];

  for (const [label, reading] of cases) {
    const { written, writes } = round(reading);
    assert.equal(writes.length, 1, label);
    for (const [field, value] of Object.entries(written)) {
      assert.ok(Number.isFinite(value), `${label}: ${field} must be finite`);
    }
    assertJsonValue(written);
    assert.deepEqual(JSON.parse(JSON.stringify(written)), written, label);
  }

  assertJsonValue(initialState);
});


test('zero chemical drive preserves the legacy formula point by point', () => {
  const cases = [
    ['resting', demand(250)],
    ['below resting', demand(100)],
    ['moderate', demand(750)],
    ['hard', demand(1250)],
    ['zero', demand(0)],
  ];
  for (const [label, reading] of cases) {
    const withZero = round(reading).written;
    const legacy = round({
      oxygenConsumptionMlMin: reading.oxygenConsumptionMlMin,
      spo2Percent: 97,
      paco2DeviationMmHg: 0,
    }).written;
    assert.deepEqual(withZero, legacy, label);
    const explicitZero = round(demand(reading.oxygenConsumptionMlMin, { spo2Percent: 90 })).written;
    assert.deepEqual(explicitZero, legacy, `${label}: threshold SpO2 drives zero`);
    const aboveThreshold = round(demand(reading.oxygenConsumptionMlMin, { spo2Percent: 100 })).written;
    assert.deepEqual(aboveThreshold, legacy, `${label}: SpO2 100 drives zero`);
  }
});

test('PaCO2 deviation drives signed ventilation and recruits or lowers tidal volume', () => {
  const base = (250 * deadSpace) / extraction;
  const high = round(demand(250, { paco2DeviationMmHg: 10 })).written;
  const expectedHigh = base + 500 * 10;
  assertClose(high.ventilationMlMin, expectedHigh, 'hypercapnic drive adds gain x deviation');
  assert.ok(high.tidalVolumeMl > 500 && high.tidalVolumeMl < 2100);
  assertClose(high.respiratoryRatePerMin, high.ventilationMlMin / high.tidalVolumeMl, 'RR follows VE/VT');
  assert.ok(high.respiratoryRatePerMin > 12);

  const low = round(demand(250, { paco2DeviationMmHg: -5 })).written;
  const expectedLow = base - 500 * 5;
  assertClose(low.ventilationMlMin, expectedLow, 'hypocapnic drive subtracts gain x deviation');
  const lowRatio = expectedLow / base;
  const lowFactor = (1 + lowRatio) / 2;
  assertClose(low.tidalVolumeMl, 500 * lowFactor, 'hypopnea branch lowers tidal volume');
  assertClose(low.respiratoryRatePerMin, expectedLow / low.tidalVolumeMl, 'hypopnea RR follows VE/VT');
  assert.ok(low.tidalVolumeMl < 500);
  assert.ok(low.respiratoryRatePerMin < 12);

  const capped = round(demand(1250, { paco2DeviationMmHg: 120 })).written;
  assert.equal(capped.ventilationMlMin, 60000);
  assertClose(capped.respiratoryRatePerMin, 60000 / capped.tidalVolumeMl);
});

test('hypoxic drive activates only below the SpO2 threshold and scales with desaturation', () => {
  const base = (250 * deadSpace) / extraction;
  const hypoxic = round(demand(250, { spo2Percent: 85 })).written;
  assertClose(hypoxic.ventilationMlMin, base + 450 * (90 - 85), 'SpO2 85 adds 5% x 450');
  assert.ok(hypoxic.tidalVolumeMl > 500);
  assert.ok(hypoxic.respiratoryRatePerMin > 12);

  for (const spo2 of [90, 91, 97, 100]) {
    assertClose(round(demand(250, { spo2Percent: spo2 })).written.ventilationMlMin, base, `SpO2 ${spo2}`);
  }
  const severe = round(demand(250, { spo2Percent: 0 })).written;
  assertClose(severe.ventilationMlMin, base + 450 * 90, 'SpO2 0 keeps finite full drive');
  const clamped = round(demand(1250, { spo2Percent: 0 })).written;
  assert.equal(clamped.ventilationMlMin, 60000, 'combined drives clamp at max ventilation');

  const both = round(demand(250, {
    spo2Percent: 85,
    paco2DeviationMmHg: 2,
  })).written;
  assertClose(
    both.ventilationMlMin,
    base + 450 * 5 + 500 * 2,
    'hypoxic and CO2 drives add together',
  );
});

test('lower floor, hypopnea branch floor and sleep floors bound negative drive without NaN', () => {
  const awakeFloor = round(demand(250, { paco2DeviationMmHg: -40 })).written;
  assertClose(awakeFloor.ventilationMlMin, 6000 * 0.5, 'awake lower floor is 0.5 x resting floor');
  const awakeRatio = (6000 * 0.5) / ((250 * deadSpace) / extraction);
  const awakeFactor = Math.max(0.7, Math.min(1, (1 + awakeRatio) / 2));
  assertClose(awakeFloor.tidalVolumeMl, 500 * awakeFactor, 'awake hypopnea VT floor');
  assertClose(awakeFloor.respiratoryRatePerMin, awakeFloor.ventilationMlMin / awakeFloor.tidalVolumeMl);

  const deep = round(demand(100), undefined, {
    sleep: { sleeping: true, sleepStage: 'deep' },
  }).written;
  assertClose(deep.ventilationMlMin, 6000 * 0.82, 'deep sleep demand below floor holds min ventilation');
  assertClose(deep.tidalVolumeMl, 500, 'deep sleep VT stays resting');
  assertClose(deep.respiratoryRatePerMin, 9.84, 'deep sleep RR 9.84 via minRatePerMin=6 not old 9.84 clamp');

  const deepLow = round(demand(100, { paco2DeviationMmHg: -100 }), undefined, {
    sleep: { sleeping: true, sleepStage: 'deep' },
  }).written;
  assertClose(deepLow.ventilationMlMin, 6000 * 0.82 * 0.5, 'deep sleep floor scales by factor');
  assertClose(deepLow.tidalVolumeMl, 500 * 0.75, 'deep sleep hypopnea ratio 0.5 gives factor 0.75');
  assertClose(deepLow.respiratoryRatePerMin, deepLow.ventilationMlMin / deepLow.tidalVolumeMl);
  const lowDemandHypopnea = round(demand(1250, { paco2DeviationMmHg: -100 })).written;
  assertClose(lowDemandHypopnea.ventilationMlMin, 6000 * 0.5, 'awake floor binds for high baseline');
  assertClose(lowDemandHypopnea.tidalVolumeMl, 500 * 0.7, 'hypopnea VT floor fraction 0.7 binds');
  assertClose(
    lowDemandHypopnea.respiratoryRatePerMin,
    lowDemandHypopnea.ventilationMlMin / lowDemandHypopnea.tidalVolumeMl,
  );

  const light = round(demand(100, { paco2DeviationMmHg: -100 }), undefined, {
    sleep: { sleeping: true, sleepStage: 'light' },
  }).written;
  assertClose(light.ventilationMlMin, 6000 * 0.9 * 0.5, 'light sleep floor scales by factor');

  const highFloor = round(demand(250, { paco2DeviationMmHg: 1000 })).written;
  assert.equal(highFloor.ventilationMlMin, 60000, 'positive drive clamps to max ventilation');
  for (const value of [awakeFloor, deep, deepLow, light, highFloor]) {
    for (const [field, fieldValue] of Object.entries(value)) {
      assert.ok(Number.isFinite(fieldValue), `${field} must be finite`);
    }
  }
});

test('a loaded bloodOxygen with invalid chemical fields fails the round without writing', () => {
  const valid = { oxygenConsumptionMlMin: 250, spo2Percent: 97, paco2DeviationMmHg: 0 };
  const invalid = [
    ['missing SpO2', { oxygenConsumptionMlMin: 250, paco2DeviationMmHg: 0 }],
    ['null SpO2', { ...valid, spo2Percent: null }],
    ['NaN SpO2', { ...valid, spo2Percent: Number.NaN }],
    ['infinite SpO2', { ...valid, spo2Percent: Number.POSITIVE_INFINITY }],
    ['negative infinite SpO2', { ...valid, spo2Percent: Number.NEGATIVE_INFINITY }],
    ['string SpO2', { ...valid, spo2Percent: '97' }],
    ['SpO2 below zero', { ...valid, spo2Percent: -0.1 }],
    ['SpO2 above 100', { ...valid, spo2Percent: 100.1 }],
    ['missing PaCO2 deviation', { oxygenConsumptionMlMin: 250, spo2Percent: 97 }],
    ['null PaCO2 deviation', { ...valid, paco2DeviationMmHg: null }],
    ['NaN PaCO2 deviation', { ...valid, paco2DeviationMmHg: Number.NaN }],
    ['infinite PaCO2 deviation', { ...valid, paco2DeviationMmHg: Number.POSITIVE_INFINITY }],
    ['negative infinite PaCO2 deviation', { ...valid, paco2DeviationMmHg: Number.NEGATIVE_INFINITY }],
    ['string PaCO2 deviation', { ...valid, paco2DeviationMmHg: '0' }],
    ['array reading', []],
  ];
  for (const [label, reading] of invalid) {
    const writes = [];
    assert.throws(
      () => heartbeat({
        read: (partId) => (partId === 'bloodOxygen' ? reading : undefined),
        write: (next) => { writes.push(next); },
      }),
      Error,
      label,
    );
    assert.equal(writes.length, 0, `${label}: the round must not write`);
  }
});

test('a missing bloodOxygen keeps zero chemical drive and legacy fallback demand', () => {
  for (const reading of [undefined, demand(250), demand(250, { spo2Percent: 97, paco2DeviationMmHg: 0 })]) {
    const { written } = round(reading);
    assertClose(written.ventilationMlMin, (250 * deadSpace) / extraction, 'baseline ventilation');
    assertClose(written.tidalVolumeMl, 500, 'baseline VT');
    assertClose(written.respiratoryRatePerMin, 12, 'baseline RR', 1e-3);
  }
});
