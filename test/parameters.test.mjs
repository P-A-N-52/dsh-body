import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertPositiveParameter,
  getBodyProfile,
  getMountedParameterFiles,
  getNsfwCategorySetting,
  getNsfwLactationSetting,
  getNsfwSexualSetting,
  getNsfwSetting,
  getNumericParameterOverride,
  getParameterOverride,
  getProfileFavoriteFoodIds,
  getProfileLactating,
  getTimezoneOffsetMin,
  getOverridesMissingFromParameterFiles,
  hasParameterOverride,
  loadParameters,
  parameterSource,
  requireParameter,
  scaleByBodyWeight,
  setWorkerParameterConfig,
} from '../lib/parameters.js';

const parametersFiles = [
  { label: 'organs/body-inputs/clothing.parameters.json', url: new URL('../organs/body-inputs/clothing.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/stomach/motility.parameters.json', url: new URL('../organs/human-organs/stomach/motility.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/duodenum/nutrient-exposure.parameters.json', url: new URL('../organs/human-organs/duodenum/nutrient-exposure.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/salivary-glands/saliva.parameters.json', url: new URL('../organs/human-organs/salivary-glands/saliva.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/stomach/ghrelin.parameters.json', url: new URL('../organs/human-organs/stomach/ghrelin.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/stomach/gastric-sensory.parameters.json', url: new URL('../organs/human-organs/stomach/gastric-sensory.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/interoception.parameters.json', url: new URL('../organs/human-organs/brain/interoception.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/sleep.parameters.json', url: new URL('../organs/human-organs/brain/sleep.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/autonomic.parameters.json', url: new URL('../organs/human-organs/brain/autonomic.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/thermoregulation.parameters.json', url: new URL('../organs/human-organs/brain/thermoregulation.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/immune/fever-drive.parameters.json', url: new URL('../organs/human-organs/immune/fever-drive.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/reward.parameters.json', url: new URL('../organs/human-organs/brain/reward.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/notify.parameters.json', url: new URL('../organs/human-organs/brain/notify.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/small-intestine/water-absorption.parameters.json', url: new URL('../organs/human-organs/small-intestine/water-absorption.parameters.json', import.meta.url) },
  { label: 'organs/human-compartments/body-water/water.parameters.json', url: new URL('../organs/human-compartments/body-water/water.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/heart/heart.parameters.json', url: new URL('../organs/human-organs/heart/heart.parameters.json', import.meta.url) },
  { label: 'organs/human-compartments/blood/blood.parameters.json', url: new URL('../organs/human-compartments/blood/blood.parameters.json', import.meta.url) },
  { label: 'organs/human-compartments/blood-oxygen/oxygen.parameters.json', url: new URL('../organs/human-compartments/blood-oxygen/oxygen.parameters.json', import.meta.url) },
  { label: 'organs/human-compartments/energy-balance/energy-balance.parameters.json', url: new URL('../organs/human-compartments/energy-balance/energy-balance.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/skin/sweat.parameters.json', url: new URL('../organs/human-organs/skin/sweat.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/lungs/respiratory-water-loss.parameters.json', url: new URL('../organs/human-organs/lungs/respiratory-water-loss.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/lungs/ventilation.parameters.json', url: new URL('../organs/human-organs/lungs/ventilation.parameters.json', import.meta.url) },
  { label: 'organs/human-compartments/glucose/glucose.parameters.json', url: new URL('../organs/human-compartments/glucose/glucose.parameters.json', import.meta.url) },
  { label: 'organs/human-compartments/calcium/calcium.parameters.json', url: new URL('../organs/human-compartments/calcium/calcium.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/parathyroid/parathyroid.parameters.json', url: new URL('../organs/human-organs/parathyroid/parathyroid.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/esophagus/esophagus.parameters.json', url: new URL('../organs/human-organs/esophagus/esophagus.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/colon/colon.parameters.json', url: new URL('../organs/human-organs/colon/colon.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/liver/glycogen.parameters.json', url: new URL('../organs/human-organs/liver/glycogen.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/kidney/gluconeogenesis.parameters.json', url: new URL('../organs/human-organs/kidney/gluconeogenesis.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/skeletal-muscle/glucose-uptake.parameters.json', url: new URL('../organs/human-organs/skeletal-muscle/glucose-uptake.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/skeletal-muscle/condition.parameters.json', url: new URL('../organs/human-organs/skeletal-muscle/condition.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/pancreas/insulin.parameters.json', url: new URL('../organs/human-organs/pancreas/insulin.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/kidney/glucose-excretion.parameters.json', url: new URL('../organs/human-organs/kidney/glucose-excretion.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/kidney/urine-production.parameters.json', url: new URL('../organs/human-organs/kidney/urine-production.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/hypothalamus-adh.parameters.json', url: new URL('../organs/human-organs/brain/hypothalamus-adh.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/hypothalamus-thirst.parameters.json', url: new URL('../organs/human-organs/brain/hypothalamus-thirst.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/hypothalamus-endocrine.parameters.json', url: new URL('../organs/human-organs/brain/hypothalamus-endocrine.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/pituitary.parameters.json', url: new URL('../organs/human-organs/brain/pituitary.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/thyroid/thyroid.parameters.json', url: new URL('../organs/human-organs/thyroid/thyroid.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/adrenal/cortisol.parameters.json', url: new URL('../organs/human-organs/adrenal/cortisol.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/pineal/melatonin.parameters.json', url: new URL('../organs/human-organs/pineal/melatonin.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/bladder/storage.parameters.json', url: new URL('../organs/human-organs/bladder/storage.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/brain/hypothalamus-adh-di-central.parameters.json', url: new URL('../organs/human-organs/brain/hypothalamus-adh-di-central.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/kidney/urine-production-di-central.parameters.json', url: new URL('../organs/human-organs/kidney/urine-production-di-central.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/kidney/urine-production-di-nephrogenic.parameters.json', url: new URL('../organs/human-organs/kidney/urine-production-di-nephrogenic.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/ovaries/menstrual-cycle.parameters.json', url: new URL('../organs/human-organs/ovaries/menstrual-cycle.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/uterus/uterus.parameters.json', url: new URL('../organs/human-organs/uterus/uterus.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/mammary-glands/milk.parameters.json', url: new URL('../organs/human-organs/mammary-glands/milk.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/mammary-glands/composition.parameters.json', url: new URL('../organs/human-organs/mammary-glands/composition.parameters.json', import.meta.url) },
  // M55：response.parameters.json 随 sexual-response 迁到 dsh-body-nsfw 内容仓；主仓
  // 参数目录不再包含它（引用行同步移除，见下方 sexualResponse 参数归属测试）。
  { label: 'lib/sexual-release.parameters.json', url: new URL('../lib/sexual-release.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/testes/testosterone.parameters.json', url: new URL('../organs/human-organs/testes/testosterone.parameters.json', import.meta.url) },
  { label: 'organs/human-organs/epididymis/storage.parameters.json', url: new URL('../organs/human-organs/epididymis/storage.parameters.json', import.meta.url) },
  ...[
    'organs/human-organs/liver/bile.parameters.json',
    'organs/human-organs/gallbladder/bile-reserve.parameters.json',
    'organs/human-organs/pancreas/exocrine.parameters.json',
    'organs/human-organs/small-intestine/lipid-absorption.parameters.json',
    'organs/human-compartments/intestinal-lymph/meal-transit.parameters.json',
    'organs/human-compartments/lipid-circulation/meal-lipids.parameters.json',
    'organs/human-compartments/adipose/meal-storage.parameters.json',
  ].map((label) => ({ label, url: new URL(`../${label}`, import.meta.url) })),
];

const allowedStatuses = new Set(['design', 'policy', 'prior', 'fitted_dev', 'validated', 'unset']);
const sourcedStatuses = new Set(['prior', 'fitted_dev', 'validated']);

function readParameters(url) {
  return JSON.parse(readFileSync(url, 'utf8'));
}

test('setWorkerParameterConfig overrides loaded parameters and scales by weight unless overridden', (t) => {
  t.after(() => {
    setWorkerParameterConfig({});
  });

  setWorkerParameterConfig({});
  assert.deepEqual(getBodyProfile(), { weightKg: 75, heightCm: 170 });
  assert.equal(getProfileLactating(), false);
  assert.equal(scaleByBodyWeight(100), 100);
  assert.equal(hasParameterOverride('glucose.baselineConcentrationMgDl'), false);
  assert.equal(getParameterOverride('glucose.baselineConcentrationMgDl'), undefined);

  setWorkerParameterConfig({
    profile: { weightKg: 50, heightCm: 160, lactating: true },
    parameters: {
      'glucose.baselineConcentrationMgDl': 98,
      'bodyFluid.referenceVolumeMl': 22000,
    },
  });
  assert.deepEqual(getBodyProfile(), { weightKg: 50, heightCm: 160 });
  assert.equal(getProfileLactating(), true);
  assert.equal(hasParameterOverride('bodyFluid.referenceVolumeMl'), true);
  assert.equal(getNumericParameterOverride('bodyFluid.referenceVolumeMl'), 22000);
  assert.equal(scaleByBodyWeight(30000, 'bodyFluid.referenceVolumeMl'), 30000);
  assert.ok(Math.abs(scaleByBodyWeight(75, 'glucose.referenceBodyMassKg') - 50) < 1e-12);

  const glucoseUrl = new URL('../organs/human-compartments/glucose/glucose.parameters.json', import.meta.url);
  const loaded = loadParameters(glucoseUrl);
  assert.equal(loaded['glucose.baselineConcentrationMgDl'], 98);
  assert.equal(loaded['glucose.referenceBodyMassKg'], 75);
});

test('profile body fat uses an inclusive percent range and preserves existing getters', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (const bodyFatPercent of [-0.01, 100.01, NaN, Infinity, '20', true, {}]) {
    assert.throws(() => setWorkerParameterConfig({ profile: { bodyFatPercent } }), /bodyFatPercent/, String(bodyFatPercent));
  }

  for (const bodyFatPercent of [null, 0, 22.5, 100]) {
    setWorkerParameterConfig({ profile: { bodyFatPercent, timezoneOffsetMin: 480, lactating: true } });
    assert.deepEqual(getBodyProfile(), { weightKg: 75, heightCm: 170 });
    assert.equal(getTimezoneOffsetMin(), 480);
    assert.equal(getProfileLactating(), true);
  }
  setWorkerParameterConfig({ profile: { bodyFatPercent: 20 } });
  assert.equal(getTimezoneOffsetMin(), null);
  assert.equal(getProfileLactating(), false);
  assert.deepEqual(getProfileFavoriteFoodIds(), []);

  for (const badFavs of ['fried_chicken_nuggets_100g', [123], ['']]) {
    assert.throws(() => setWorkerParameterConfig({ profile: { favoriteFoodIds: badFavs } }), /favoriteFoodIds/);
  }
  setWorkerParameterConfig({
    profile: { favoriteFoodIds: ['fried_chicken_nuggets_100g', 'cola_can_330ml', 'fried_chicken_nuggets_100g'] },
  });
  assert.deepEqual(getProfileFavoriteFoodIds(), ['fried_chicken_nuggets_100g', 'cola_can_330ml']);
  assert.equal(Object.isFrozen(getProfileFavoriteFoodIds()), true);
  setWorkerParameterConfig({});
  assert.deepEqual(getProfileFavoriteFoodIds(), []);
});

for (const { label, url } of parametersFiles) {
  test(`${label}: schema, ids, unset/null and sources are consistent`, () => {
    const data = readParameters(url);
    assert.equal(data.schemaVersion, 1, 'schemaVersion must be 1');
    assert.equal(typeof data.owner, 'string', 'owner must be a string');
    assert.ok(data.owner.length > 0, 'owner must not be empty');

    const ids = data.parameters.map((parameter) => parameter.id);
    assert.equal(new Set(ids).size, ids.length, 'parameter ids must be unique');

    for (const parameter of data.parameters) {
      assert.ok(parameter.id.startsWith(`${data.owner}.`), `${parameter.id} must start with ${data.owner}.`);
      assert.ok(
        allowedStatuses.has(parameter.status),
        `${parameter.id}: unexpected status ${parameter.status}`,
      );
      assert.equal(parameter.status === 'unset', parameter.value === null, `${parameter.id}: unset status and null value must match`);
      if (sourcedStatuses.has(parameter.status)) {
        assert.ok(typeof parameter.source === 'string' && parameter.source.length > 0, `${parameter.id} needs a source`);
      }
    }

    const values = loadParameters(url);
    assert.deepEqual(Object.keys(values).sort(), [...ids].sort());
    for (const parameter of data.parameters) {
      assert.equal(values[parameter.id], parameter.value, `${parameter.id}: loader value`);
    }
  });
}

test('energy balance keeps only the design oxygen conversion constant and leaves evidence-gated parameters unset', () => {
  const url = new URL('../organs/human-compartments/energy-balance/energy-balance.parameters.json', import.meta.url);
  const data = readParameters(url);
  const byId = Object.fromEntries(data.parameters.map((entry) => [entry.id, entry]));
  assert.equal(data.parameters.length, 36);
  assert.equal(byId['energyBalance.kcalPerMlOxygen'].value, 0.005);
  assert.equal(byId['energyBalance.kcalPerMlOxygen'].unit, 'kcal/mL');
  assert.equal(byId['energyBalance.kcalPerMlOxygen'].status, 'design');
  assert.equal(byId['energyBalance.kcalPerMlOxygen'].source, null);
  for (const [id, entry] of Object.entries(byId)) {
    if (id === 'energyBalance.kcalPerMlOxygen') continue;
    assert.equal(entry.value, null, `${id} must default to null`);
    assert.equal(entry.status, 'unset', `${id} must default to unset`);
    assert.equal(entry.source, null, `${id} must not claim a source`);
  }
  const adaptive = {
    'energyBalance.adaptiveThermogenesisDownGainPerKg': { unit: '1/kg' },
    'energyBalance.adaptiveThermogenesisUpGainPerKg': { unit: '1/kg' },
    'energyBalance.adaptiveThermogenesisMaxDownFraction': { unit: '1', range: [0, 1] },
    'energyBalance.adaptiveThermogenesisMaxUpFraction': { unit: '1', range: [0, 1] },
  };
  for (const [id, spec] of Object.entries(adaptive)) {
    const entry = byId[id];
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.unit, spec.unit, `${id} unit`);
    if (spec.range !== undefined) assert.deepEqual(entry.range, spec.range, `${id} range`);
  }
  assert.deepEqual(loadParameters(url), Object.fromEntries(
    data.parameters.map((entry) => [entry.id, entry.id === 'energyBalance.kcalPerMlOxygen' ? 0.005 : null]),
  ));
});

test('muscle condition leaves all nine evidence-gated parameters unset', () => {
  const url = new URL('../organs/human-organs/skeletal-muscle/condition.parameters.json', import.meta.url);
  const data = readParameters(url);
  const expectedIds = [
    'muscleCondition.trainingLoadHalfTimeMin',
    'muscleCondition.trainingLoadGainPerStimulus',
    'muscleCondition.recoveryDebtHalfTimeMin',
    'muscleCondition.recoveryDebtGainPerStimulus',
    'muscleCondition.strengthAdaptHalfTimeMin',
    'muscleCondition.strengthGainPerLoad',
    'muscleCondition.enduranceAdaptHalfTimeMin',
    'muscleCondition.enduranceGainPerLoad',
    'muscleCondition.recoveryDebtAdaptationPenalty',
  ];
  assert.deepEqual(data.parameters.map((entry) => entry.id).sort(), [...expectedIds].sort());
  for (const entry of data.parameters) {
    assert.equal(entry.value, null, `${entry.id} must default to null`);
    assert.equal(entry.status, 'unset', `${entry.id} must default to unset`);
    assert.equal(entry.source, null, `${entry.id} must not claim a source`);
  }
  const penalty = data.parameters.find((entry) => entry.id === 'muscleCondition.recoveryDebtAdaptationPenalty');
  assert.equal(penalty.unit, '1');
  assert.deepEqual(penalty.range, [0, 1]);
  assert.deepEqual(loadParameters(url), Object.fromEntries(
    [...expectedIds].sort().map((id) => [id, null]),
  ));
});

test('interoception leaves its two muscle-fatigue adaptation parameters unset', () => {
  const url = new URL('../organs/human-organs/brain/interoception.parameters.json', import.meta.url);
  const data = readParameters(url);
  assert.equal(data.parameters.length, 75);
  const expected = {
    'interoception.muscleFatigue.enduranceRelief': { unit: '1', range: [0, 2] },
    'interoception.muscleFatigue.recoveryDebtProlongation': { unit: '1', range: [0, 4] },
  };
  for (const [id, { unit, range }] of Object.entries(expected)) {
    const entry = data.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.value, null, `${id} must default to null`);
    assert.equal(entry.status, 'unset', `${id} must default to unset`);
    assert.equal(entry.source, null, `${id} must not claim a source`);
    assert.equal(entry.unit, unit, `${id} unit`);
    assert.deepEqual(entry.range, range, `${id} range`);
  }
  const leptinModulation = {
    'interoception.hunger.leptinSuppressionGain': 'mm/1',
    'interoception.fullness.leptinGain': 'mm/1',
  };
  for (const [id, unit] of Object.entries(leptinModulation)) {
    const entry = data.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.value, 0, `${id} defaults to zero gain`);
    assert.equal(entry.status, 'design', `${id} status`);
    assert.equal(entry.source, null, `${id} must not claim a source`);
    assert.equal(entry.unit, unit, `${id} unit`);
  }
  const delayedSatiety = {
    'interoception.delayedSatiety.gainMm': { unit: 'mm', value: 0, range: [0, 100] },
    'interoception.delayedSatiety.referenceExposureKcalPerMin': { unit: 'kcal/min', value: 8, range: [0.1, 50] },
    'interoception.delayedSatiety.attackHalfTimeMin': { unit: 'min', value: 30, range: [1, 240] },
    'interoception.delayedSatiety.releaseHalfTimeMin': { unit: 'min', value: 90, range: [1, 240] },
    'interoception.delayedSatiety.fullnessGain': { unit: 'mm/mm', value: 0, range: [0, 2] },
    'interoception.mealTermination.onsetMm': { unit: 'mm', value: 30, range: [0, 100] },
    'interoception.mealTermination.gain': { unit: 'mm/mm', value: 1, range: [0, 10] },
  };
  for (const [id, { unit, value, range }] of Object.entries(delayedSatiety)) {
    const entry = data.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.value, value, `${id} default`);
    assert.equal(entry.status, 'design', `${id} status`);
    assert.equal(entry.source, null, `${id} must not claim a source`);
    assert.equal(entry.unit, unit, `${id} unit`);
    assert.deepEqual(entry.range, range, `${id} range`);
  }
  const phase3 = {
    'interoception.energyTone.baselineMm': { unit: 'mm', value: 50, range: [0, 100] },
    'interoception.energyTone.leptinGain': { unit: 'mm/1', value: 0 },
    'interoception.thermalSeeking.coldOnsetMm': { unit: 'mm', value: 20, range: [0, 100] },
    'interoception.thermalSeeking.coldGain': { unit: 'mm/mm', value: 1 },
    'interoception.thermalSeeking.heatOnsetMm': { unit: 'mm', value: 20, range: [0, 100] },
    'interoception.thermalSeeking.heatGain': { unit: 'mm/mm', value: 1 },
  };
  for (const [id, spec] of Object.entries(phase3)) {
    const entry = data.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.value, spec.value, `${id} default`);
    assert.equal(entry.status, 'design', `${id} status`);
    assert.equal(entry.source, null, `${id} must not claim a source`);
    assert.equal(entry.unit, spec.unit, `${id} unit`);
    if (spec.range !== undefined) assert.deepEqual(entry.range, spec.range, `${id} range`);
  }
  const thirstComponents = {
    'interoception.thirst.volumeMarkedMm': { unit: 'mm', value: 5, range: [0, 100] },
    'interoception.thirst.volumeShareThreshold': { unit: '1', value: 0.5, range: [0, 1] },
    'interoception.thirst.oralReliefMarkedMm': { unit: 'mm', value: 5, range: [0, 100] },
  };
  for (const [id, spec] of Object.entries(thirstComponents)) {
    const entry = data.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.value, spec.value, `${id} default`);
    assert.equal(entry.status, 'design', `${id} status`);
    assert.equal(entry.source, null, `${id} must not claim a source`);
    assert.equal(entry.unit, spec.unit, `${id} unit`);
    assert.deepEqual(entry.range, spec.range, `${id} range`);
  }
  const values = loadParameters(url);
  for (const [id, spec] of Object.entries(phase3)) {
    assert.equal(values[id], spec.value, `${id} loaded default`);
  }
  for (const [id, spec] of Object.entries(thirstComponents)) {
    assert.equal(values[id], spec.value, `${id} loaded default`);
  }
  assert.equal(values['interoception.muscleFatigue.enduranceRelief'], null);
  assert.equal(values['interoception.muscleFatigue.recoveryDebtProlongation'], null);
  assert.equal(values['interoception.muscleFatigue.halfTimeMin'], 30);
  assert.equal(values['interoception.muscleFatigue.exerciseGainMmPerMin'], 2.1);
  assert.equal(values['interoception.muscleFatigue.depletionWeight'], 0.5);
  assert.equal(values['interoception.hunger.leptinSuppressionGain'], 0);
  assert.equal(values['interoception.fullness.leptinGain'], 0);
  for (const [id, { value }] of Object.entries(delayedSatiety)) {
    assert.equal(values[id], value, `${id} loaded default`);
  }
});

test('breast composition has no default volume or fibroglandular percentage', () => {
  const url = new URL('../organs/human-organs/mammary-glands/composition.parameters.json', import.meta.url);
  assert.deepEqual(loadParameters(url), {
    'breastComposition.bilateralTissueVolumeMl': null,
    'breastComposition.fibroglandularVolumePct': null,
  });
});

test('small intestine declares the colon residue fraction as a design parameter', () => {
  const data = readParameters(new URL(
    '../organs/human-organs/small-intestine/water-absorption.parameters.json',
    import.meta.url,
  ));
  const parameter = data.parameters.find(
    (entry) => entry.id === 'smallIntestine.residueFraction',
  );
  assert.ok(parameter, 'smallIntestine.residueFraction must be declared');
  assert.equal(parameter.unit, '1');
  assert.equal(parameter.value, 0.05);
  assert.equal(parameter.status, 'design');
  assert.equal(parameter.source, null);
  assert.deepEqual(parameter.range, [0, 1]);
});

test('small intestine declares a separate carbohydrate absorption half-time', () => {
  const data = readParameters(new URL(
    '../organs/human-organs/small-intestine/water-absorption.parameters.json',
    import.meta.url,
  ));
  const parameter = data.parameters.find(
    (entry) => entry.id === 'smallIntestine.carbohydrateAbsorption.halfTimeMin',
  );
  assert.ok(parameter, 'smallIntestine.carbohydrateAbsorption.halfTimeMin must be declared');
  assert.equal(parameter.unit, 'min');
  assert.equal(parameter.value, 20);
  assert.equal(parameter.status, 'design');
  assert.equal(parameter.source, null);
});

test('glucose parameters keep the fixed design defaults', () => {
  const data = readParameters(new URL(
    '../organs/human-compartments/glucose/glucose.parameters.json',
    import.meta.url,
  ));
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'glucose.basalConsumptionGPerMin',
    'glucose.baselineConcentrationMgDl',
    'glucose.distributionVolumeDlPerKg',
    'glucose.referenceBodyMassKg',
    'glucose.residualDisposalHalfTimeMin',
  ]);

  assert.equal(byId['glucose.basalConsumptionGPerMin'].value, 0.12);
  assert.equal(byId['glucose.basalConsumptionGPerMin'].unit, 'g/min');
  assert.equal(byId['glucose.basalConsumptionGPerMin'].status, 'design');
  assert.equal(byId['glucose.basalConsumptionGPerMin'].source, null);
  assert.deepEqual(byId['glucose.basalConsumptionGPerMin'].range, [0, 0.5]);
  assert.equal(byId['glucose.referenceBodyMassKg'].value, 75);
  assert.equal(byId['glucose.referenceBodyMassKg'].unit, 'kg');
  assert.equal(byId['glucose.referenceBodyMassKg'].status, 'design');
  assert.equal(byId['glucose.distributionVolumeDlPerKg'].value, 1.88);
  assert.equal(byId['glucose.distributionVolumeDlPerKg'].unit, 'dL/kg');
  assert.equal(byId['glucose.distributionVolumeDlPerKg'].status, 'design');
  assert.equal(byId['glucose.distributionVolumeDlPerKg'].source, 'SRC-DALLAMAN-2007');
  assert.equal(byId['glucose.baselineConcentrationMgDl'].value, 90);
  assert.equal(byId['glucose.baselineConcentrationMgDl'].unit, 'mg/dL');
  assert.equal(byId['glucose.baselineConcentrationMgDl'].status, 'design');
  assert.equal(byId['glucose.baselineConcentrationMgDl'].source, null);
  assert.equal(byId['glucose.residualDisposalHalfTimeMin'].value, 60);
  assert.equal(byId['glucose.residualDisposalHalfTimeMin'].unit, 'min');
  assert.equal(byId['glucose.residualDisposalHalfTimeMin'].status, 'design');
  assert.equal(byId['glucose.residualDisposalHalfTimeMin'].source, null);
  assert.deepEqual(byId['glucose.residualDisposalHalfTimeMin'].range, [10, 300]);
});

test('the parameter inventory covers fifty-nine files across the adult manifests, optional chains, lib-level shared criteria, breast composition, energy balance, muscle condition and fever drive', () => {
  // M55：response.parameters.json 随 sexual-response 迁 dsh-body-nsfw（57 → 56）；
  // M58：新增 energyBalance 参数文件（56 → 57）；M61：新增 muscleCondition 参数文件（57 → 58）；
  // M69：新增 fever-drive 参数文件（58 → 59）。
  assert.equal(parametersFiles.length, 59);
  const labels = parametersFiles.map(({ label }) => label);
  assert.equal(
    labels.some((label) => label.includes('/skeletal-muscle/regions/')),
    false,
    'the three regional muscle parts reuse glucose-uptake.parameters.json; they add no parameter file',
  );
  assert.ok(labels.includes('organs/human-organs/salivary-glands/saliva.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/pancreas/insulin.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/kidney/glucose-excretion.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/kidney/gluconeogenesis.parameters.json'));
  assert.ok(labels.includes('organs/human-compartments/calcium/calcium.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/parathyroid/parathyroid.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/esophagus/esophagus.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/colon/colon.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/liver/glycogen.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/skin/sweat.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/lungs/respiratory-water-loss.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/lungs/ventilation.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/heart/heart.parameters.json'));
  assert.ok(labels.includes('organs/human-compartments/blood/blood.parameters.json'));
  assert.ok(labels.includes('organs/human-compartments/blood-oxygen/oxygen.parameters.json'));
  assert.ok(labels.includes('organs/human-compartments/energy-balance/energy-balance.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/brain/thermoregulation.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/immune/fever-drive.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/skeletal-muscle/glucose-uptake.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/skeletal-muscle/condition.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/ovaries/menstrual-cycle.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/uterus/uterus.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/mammary-glands/milk.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/mammary-glands/composition.parameters.json'));
  // M55：response.parameters.json 已迁 dsh-body-nsfw；主仓 labels 不再含它。
  assert.equal(labels.includes('organs/human-organs/sexual-response/response.parameters.json'), false);
  assert.ok(labels.includes('organs/human-organs/testes/testosterone.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/epididymis/storage.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/brain/hypothalamus-endocrine.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/brain/pituitary.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/brain/reward.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/thyroid/thyroid.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/adrenal/cortisol.parameters.json'));
  assert.ok(labels.includes('organs/human-organs/pineal/melatonin.parameters.json'));
});

test('heart, blood and thermoregulation parameters keep expected design defaults and sources', () => {
  const expected = {
    'organs/human-organs/heart/heart.parameters.json': {
      'heart.restingHeartRatePerMin': [70, '1/min'],
      'heart.maxHeartRatePerMin': [180, '1/min'],
      'heart.restingStrokeVolumeMl': [70, 'mL'],
      'heart.activityGain': [1.5, '1'],
      'heart.catecholamineGain': [0.5, '1'],
      'heart.sympatheticDriveGain': [0.012, '1/mm'],
      'heart.startleFloorSympatheticMm': [85, 'mm'],
      'heart.lightSleepDriveBase': [0.86, '1'],
      'heart.deepSleepDriveBase': [0.78, '1'],
      'heart.remSleepDriveBase': [0.94, '1'],
      'heart.minSleepHeartRatePerMin': [42, '1/min'],
      'heart.strokeVolumeGain': [0.2, '1'],
      'heart.anpPlasmaVolumeGain': [0.5, '1'],
      'heart.anpTimeConstantMin': [1440, 'min'],
      'heart.anpMin': [0.2, '1'],
      'heart.anpMax': [3, '1'],
      'heart.anpReferencePlasmaVolumeMl': [2500, 'mL'],
      'heart.parasympatheticRateGain': [null, '1/mm'],
      'heart.parasympatheticReferenceMm': [20, 'mm'],
      'heart.minAwakeHeartRatePerMin': [45, '1/min'],
    },
    'organs/human-compartments/blood/blood.parameters.json': {
      'blood.referenceBloodVolumeMl': [5000, 'mL'],
      'blood.baselineSystolicMmHg': [120, 'mmHg'],
      'blood.baselineDiastolicMmHg': [80, 'mmHg'],
      'blood.baselineGfrMlMin': [100, 'mL/min'],
      'blood.oxygenContentPerPercentMlPerL': [2, 'mL/L/%'],
      'blood.sympatheticSystolicGain': [0.002, '1/mm'],
      'blood.sympatheticDiastolicGain': [0.001, '1/mm'],
      'blood.referenceMaxCardiacOutputMlMin': [16380, 'mL/min'],
      'blood.gfrCircadianAmplitudeRelative': [0.165, '1'],
      'blood.gfrCircadianPeakHour': [3.0, 'h'],
      'blood.referencePlasmaVolumeMl': [2500, 'mL'],
    },
    'organs/human-organs/brain/thermoregulation.parameters.json': {
      'thermoregulation.setpointC': [37, '°C'],
      'thermoregulation.normalCoreMinC': [null, '°C'],
      'thermoregulation.normalCoreMaxC': [null, '°C'],
      'thermoregulation.ambientComfortMinC': [null, '°C'],
      'thermoregulation.ambientComfortMaxC': [null, '°C'],
      'thermoregulation.evaporationReferenceTemperatureC': [32, '°C'],
      'thermoregulation.evaporationConductanceMlMinPerKpa': [3, 'mL/(min·kPa)'],
      'thermoregulation.heatCapacityKcalPerC': [60, 'kcal/°C'],
      'thermoregulation.metabolicFactor': [0.005, 'kcal/mL'],
      'thermoregulation.shiveringGain': [2, 'kcal/(min·°C)'],
      'thermoregulation.lossGain': [0.104167, 'kcal/(min·°C)'],
      'thermoregulation.evaporationKcalPerMl': [0.58, 'kcal/mL'],
      'thermoregulation.circadianAmplitudeC': [0.25, '°C'],
      'thermoregulation.circadianPeakHour': [17, 'h'],
      'thermoregulation.sleepSetpointOffsetC': [0.2, '°C'],
      'thermoregulation.vasodilationGain': [0.5, 'kcal/(min·°C)'],
      'thermoregulation.maxVasodilationKcalMin': [0.55, 'kcal/min'],
      'thermoregulation.sensationGainMmPerC': [15, 'mm/°C'],
      'thermoregulation.bareSurfaceResistanceM2KW': [0.13, 'm²·K/W'],
      'thermoregulation.tissueResistanceM2KW': [0.06, 'm²·K/W'],
      'thermoregulation.windGainPerMs': [0.15, '1/(m/s)'],
      'thermoregulation.wind10mToLocalFactor': [0.6, '1'],
      'thermoregulation.shelteredWindMultiplier': [0.25, '1'],
      'thermoregulation.solarProjectedAreaFraction': [0.25, '1'],
      'thermoregulation.solarAbsorptanceBare': [0.65, '1'],
      'thermoregulation.solarClothingTransmittance': [0.35, '1'],
      'thermoregulation.solarRegionalHeatingCPerWm2': [0.004, '°C/(W/m²)'],
      'thermoregulation.extremityTissueResistanceWarmM2KW': [0.05, 'm²·K/W'],
      'thermoregulation.extremityTissueResistanceColdM2KW': [0.22, 'm²·K/W'],
      'thermoregulation.extremityVasomotorAirMinC': [15, '°C'],
      'thermoregulation.extremityVasomotorAirMaxC': [28, '°C'],
      'thermoregulation.wetRetentionAtSaturation': [0.4, '1'],
      'thermoregulation.garmentWetnessSaturationGPerM2': [100, 'g/m²'],
      'thermoregulation.skinWaterSaturationG': [5, 'g'],
      'thermoregulation.wetSkinEvapCoolingMaxC': [2, '°C'],
      'thermoregulation.vpdReferenceKpa': [2, 'kPa'],
      'thermoregulation.lutealSetpointOffsetMaxC': [0.3, '°C'],
      'thermoregulation.lutealProgesteroneFloorNmolL': [2.0, 'nmol/L'],
      'thermoregulation.lutealProgesteroneCeilingNmolL': [20.0, 'nmol/L'],
    },
  };
  const thermal = expected['organs/human-organs/brain/thermoregulation.parameters.json'];
  for (const [zone, neutral, halfBand, tau, gain] of [
    ['chest', 34, 1, 20, 1.2], ['abdomen', 34, 1, 20, 1.4], ['upperBack', 34, 1, 20, 1.1],
    ['lowerBack', 34, 1, 20, 1.1], ['shouldersArms', 33, 1.5, 15, 0.9], ['hipsThighs', 33, 1.5, 18, 1],
    ['lowerLegs', 32, 1.5, 12, 0.9], ['head', 34, 1, 10, 1.3],
    ['face', 34, 1, 9, 1.45], ['neck', 34, 1, 12, 1.4], ['hands', 31, 2.5, 8, 1.1], ['feet', 30, 2.5, 12, 1],
  ]) {
    const prefix = `thermoregulation.zone.${zone}`;
    thermal[`${prefix}.neutralC`] = [neutral, '°C'];
    thermal[`${prefix}.bandHalfC`] = [halfBand, '°C'];
    thermal[`${prefix}.tauMin`] = [tau, 'min'];
    thermal[`${prefix}.sensitivity`] = [gain, '1'];
  }
  for (const [templateId, value] of Object.entries({
    cotton_tshirt_raccuglia2018: 0.015, polyester_sport_shirt_raccuglia2018: 0.015,
    blend_tshirt_uncalibrated: 0.015, jacket_design: 0.065,
    blend_long_sleeve_uncalibrated: 0.03, hoodie_uncalibrated: 0.045, denim_jeans_uncalibrated: 0.04,
    athletic_shorts_uncalibrated: 0.012, blouse_shirt_uncalibrated: 0.015, knit_cardigan_uncalibrated: 0.035,
    aline_skirt_uncalibrated: 0.015, one_piece_dress_uncalibrated: 0.025, tights_uncalibrated: 0.01,
    nightgown_uncalibrated: 0.02, underwear_top_design: 0.005, underwear_bottom_design: 0.005,
    bodystocking_footed_thin_design: 0.02, tights_fleece_design: 0.045, bikini_top_design: 0.004,
    bikini_bottom_design: 0.004, swimsuit_sport_onepiece_design: 0.01, swimsuit_skirt_onepiece_design: 0.012,
    sun_shirt_design: 0.015, maid_dress_design: 0.03, apron_design: 0.008, hairband_design: null,
    short_socks_design: 0.01, shoes_design: 0.02,
  })) thermal[`thermoregulation.garmentResistance.${templateId}`] = [value, 'm²·K/W'];

  for (const [label, parameters] of Object.entries(expected)) {
    const data = readParameters(new URL(`../${label}`, import.meta.url));
    const byId = Object.fromEntries(
      data.parameters.map((parameter) => [parameter.id, parameter]),
    );
    assert.deepEqual(Object.keys(byId).sort(), Object.keys(parameters).sort(), label);
    for (const [parameterId, [value, unit]] of Object.entries(parameters)) {
      const parameter = byId[parameterId];
      assert.equal(parameter.value, value, `${parameterId}: value`);
      assert.equal(parameter.unit, unit, `${parameterId}: unit`);
      const expectedStatus = value === null
        ? 'unset'
        : parameterId === 'thermoregulation.lutealSetpointOffsetMaxC' ? 'prior' : 'design';
      assert.equal(parameter.status, expectedStatus, `${parameterId}: status`);
      if (parameterId.startsWith('heart.')) {
        assert.ok(parameter.source === null || parameter.source === 'SRC-SOMERS-1993', `${parameterId}: source`);
      } else if (parameterId === 'thermoregulation.vasodilationGain') {
        assert.equal(parameter.source, 'SRC-KRAUCHI-1994', `${parameterId}: source`);
      } else if (parameterId === 'blood.gfrCircadianAmplitudeRelative') {
        assert.equal(parameter.source, 'SRC-KOOPMAN-1989', `${parameterId}: source`);
      } else if (parameterId === 'thermoregulation.lutealSetpointOffsetMaxC') {
        assert.equal(parameter.source, 'SRC-STEPHENSON-1985', `${parameterId}: source`);
      } else {
        assert.equal(parameter.source, null, `${parameterId}: source`);
      }
    }
  }
});

test('endocrine and reward parameters keep expected values, units, statuses and sources', () => {
  const expected = {
    'organs/human-organs/brain/hypothalamus-endocrine.parameters.json': {
      'hypothalamusEndocrine.trhFeedbackGain': 1,
      'hypothalamusEndocrine.crhFeedbackGain': 1,
      'hypothalamusEndocrine.crhCircadianAmplitude': 0.35,
      'hypothalamusEndocrine.crhPeakHour': 7,
      'hypothalamusEndocrine.sympatheticCrhGain': 0.01,
      'hypothalamusEndocrine.carAmplitude': 0.45,
      'hypothalamusEndocrine.carLatentMin': 10,
      'hypothalamusEndocrine.sleepCrhSuppression': 0.15,
      'hypothalamusEndocrine.rewardBufferingGain': 0.25,
    },
    'organs/human-organs/brain/pituitary.parameters.json': {
      'pituitary.tshFeedbackGain': 1,
      'pituitary.tshHalfTimeMin': 53.9,
      'pituitary.acthBasalPgMl': 12,
      'pituitary.acthFeedbackGain': 1,
      'pituitary.acthHalfTimeMin': 20,
      'pituitary.prolactinBasalNgMl': 8,
      'pituitary.prolactinCircadianAmplitudeNgMl': 2.1,
      'pituitary.prolactinSleepBoostNgMl': 6,
      'pituitary.prolactinSucklingGainNgMl': 82,
      'pituitary.prolactinOrgasmBoostNgMl': 14,
      'pituitary.prolactinHalfTimeMin': 34.6,
      'pituitary.oxytocinBasalPgMl': 2,
      'pituitary.oxytocinSucklingBoostPgMl': 14,
      'pituitary.oxytocinArousalGainPgMl': 6,
      'pituitary.oxytocinOrgasmBoostPgMl': 22,
      'pituitary.oxytocinHalfTimeMin': 3.8,
    },
    'organs/human-organs/brain/reward.parameters.json': {
      'reward.basalWantingMm': 25,
      'reward.basalHedonicMm': 15,
      'reward.sexWantingGain': 0.5,
      'reward.ghrelinWantingGainMm': 18,
      'reward.orgasmHedonicBoostMm': 68,
      'reward.orgasmSatietyBoostMm': 78,
      'reward.exerciseHedonicGainMm': 32,
      'reward.mealHedonicGainMm': 18,
      'reward.mealSatietyGainMm': 28,
      'reward.oxytocinHedonicGainMmPerPgMl': 1.2,
      'reward.stressSuppressionGain': 0.35,
      'reward.wantingHalfTimeMin': 8,
      'reward.hedonicHalfTimeMin': 25,
      'reward.satietyHalfTimeMin': 40,
      'reward.cravingOnsetHungerMm': 60,
      'reward.cravingResetHungerMm': 52,
      'reward.cravingMinHungryDurationMin': 30,
      'reward.cravingMaxSatietyMm': 20,
      'reward.cravingMaxDuodenumExposure': 1,
      'reward.cravingReliefIntakeKcal': 30,
      'reward.cravingDurationMin': 45,
      'reward.cravingCooldownMin': 180,
      'reward.cravingBaseIntensityMm': 68,
      'reward.cravingPeakIntensityMm': 78,
      'reward.cravingFavoriteWeight': 4,
      'reward.cravingFamiliarWeight': 2.5,
      'reward.leptinMealSatietyGainMm': 0,
      'reward.leptinMealHedonicSuppressionGainMm': 0,
    },
    'organs/human-organs/thyroid/thyroid.parameters.json': {
      'thyroid.thyroxineHalfTimeMin': 1440,
    },
    'organs/human-organs/adrenal/cortisol.parameters.json': {
      'adrenal.referenceCortisolNmolL': 180,
      'adrenal.referenceActhPgMl': 12,
      'adrenal.acthEc50PgMl': 26,
      'adrenal.maxSecretionNmolLPerMin': 10,
      'adrenal.hillExponent': 1.85,
      'adrenal.eliminationHalfTimeMin': 49,
      'adrenal.aldosteroneAngiotensinIIGain': 0.8,
      'adrenal.aldosteronePotassiumGain': 0.5,
      'adrenal.aldosteroneTimeConstantMin': 30,
      'adrenal.aldosteroneMin': 0.1,
      'adrenal.aldosteroneMax': 5,
      'adrenal.referencePlasmaPotassiumMmolL': 4,
    },
    'organs/human-organs/pineal/melatonin.parameters.json': {
      'pineal.melatoninBaseRelative': 1,
      'pineal.melatoninAmplitudeRelative': 0.8,
      'pineal.melatoninPeakHour': 2,
      'pineal.melatoninPeriodHours': 24,
      'pineal.phaseShiftHours': 0,
      'pineal.photicHalfMaxLux': 100,
      'pineal.awakeNightRoomLux': 120,
      'pineal.daylightPeakLux': 1000,
      'pineal.eyelidTransmittance': 0.05,
      'pineal.responseHalfTimeMin': 39.4,
      'pineal.prcCriticalHour': 5,
      'pineal.prcGainMinPerHour': 67,
      'pineal.prcMaxCumulativeShiftMin': 180,
    },
  };

  const priorParams = new Set([
    'pituitary.tshHalfTimeMin',
    'pituitary.acthHalfTimeMin',
    'pituitary.prolactinCircadianAmplitudeNgMl',
    'thyroid.thyroxineHalfTimeMin',
    'adrenal.acthEc50PgMl',
    'adrenal.maxSecretionNmolLPerMin',
    'adrenal.eliminationHalfTimeMin',
  ]);
  const policyParams = new Set([
    'reward.cravingOnsetHungerMm',
    'reward.cravingResetHungerMm',
    'reward.cravingMinHungryDurationMin',
    'reward.cravingMaxSatietyMm',
    'reward.cravingMaxDuodenumExposure',
    'reward.cravingReliefIntakeKcal',
    'reward.cravingDurationMin',
    'reward.cravingCooldownMin',
    'reward.cravingBaseIntensityMm',
    'reward.cravingPeakIntensityMm',
    'reward.cravingFavoriteWeight',
    'reward.cravingFamiliarWeight',
  ]);
  const sourcedParams = new Set([
    'hypothalamusEndocrine.carAmplitude',
    'pituitary.tshHalfTimeMin',
    'pituitary.acthBasalPgMl',
    'pituitary.acthHalfTimeMin',
    'pituitary.prolactinBasalNgMl',
    'pituitary.prolactinCircadianAmplitudeNgMl',
    'pituitary.prolactinOrgasmBoostNgMl',
    'pituitary.prolactinHalfTimeMin',
    'pituitary.oxytocinBasalPgMl',
    'pituitary.oxytocinSucklingBoostPgMl',
    'pituitary.oxytocinOrgasmBoostPgMl',
    'pituitary.oxytocinHalfTimeMin',
    'reward.sexWantingGain',
    'reward.orgasmHedonicBoostMm',
    'reward.orgasmSatietyBoostMm',
    'reward.oxytocinHedonicGainMmPerPgMl',
    'reward.satietyHalfTimeMin',
    'thyroid.thyroxineHalfTimeMin',
    'adrenal.referenceCortisolNmolL',
    'adrenal.referenceActhPgMl',
    'adrenal.acthEc50PgMl',
    'adrenal.maxSecretionNmolLPerMin',
    'adrenal.eliminationHalfTimeMin',
    'pineal.photicHalfMaxLux',
    'pineal.prcGainMinPerHour',
  ]);
  for (const [label, values] of Object.entries(expected)) {
    const data = readParameters(new URL(`../${label}`, import.meta.url));
    assert.deepEqual(loadParameters(new URL(`../${label}`, import.meta.url)), values, label);
    for (const parameter of data.parameters) {
      assert.equal(
        parameter.status,
        priorParams.has(parameter.id)
          ? 'prior'
          : policyParams.has(parameter.id)
            ? 'policy'
            : 'design',
        `${parameter.id}: status`,
      );
      if (sourcedParams.has(parameter.id)) {
        assert.ok(typeof parameter.source === 'string' && parameter.source.startsWith('SRC-'), `${parameter.id}: source`);
      } else {
        assert.equal(parameter.source, null, `${parameter.id}: source`);
      }
    }
  }
});

test('sexualResponse keeps six design defaults in the organ and four shared release-criterion defaults in lib', () => {
  // M55：器官参数文件随 sexual-response 迁到 dsh-body-nsfw 内容仓；主仓只保留共享判据
  // 4 项（lib/sexual-release.parameters.json）。heartbeat 专属 6 项的值随包仓版本走。
  const data = readParameters(new URL('../lib/sexual-release.parameters.json', import.meta.url));
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));

  assert.deepEqual(Object.keys(byId).sort(), [
    'sexualResponse.femalePostOrgasmPauseMin',
    'sexualResponse.orgasmAllowedMm',
    'sexualResponse.orgasmForcedMm',
    'sexualResponse.refractoryMin',
  ]);

  const expected = {
    'sexualResponse.orgasmAllowedMm': 70,
    'sexualResponse.orgasmForcedMm': 95,
    'sexualResponse.refractoryMin': 20,
    'sexualResponse.femalePostOrgasmPauseMin': 2,
  };
  for (const [parameterId, value] of Object.entries(expected)) {
    assert.equal(byId[parameterId].value, value, `${parameterId}: value`);
    assert.equal(byId[parameterId].status, 'design', `${parameterId}: status`);
    assert.equal(byId[parameterId].source, null, `${parameterId}: source`);
  }
  assert.equal(byId['sexualResponse.orgasmAllowedMm'].unit, 'mm');
  assert.equal(byId['sexualResponse.refractoryMin'].unit, 'min');
});


test('ovaries carries the Bull cycle priors and hyperprolactinemia design entries, and uterus takes Bull/Hallberg/Bakos/Blaicher entries', () => {
  const ovaries = readParameters(new URL(
    '../organs/human-organs/ovaries/menstrual-cycle.parameters.json',
    import.meta.url,
  ));
  const ovariesById = Object.fromEntries(
    ovaries.parameters.map((parameter) => [parameter.id, parameter]),
  );

  for (const [parameterId, value] of [
    ['ovaries.cycleLengthDays', 29.3],
    ['ovaries.follicularLengthDays', 16.9],
    ['ovaries.lutealLengthDays', 12.4],
  ]) {
    const parameter = ovariesById[parameterId];
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, 'd', `${parameterId}: unit`);
    assert.equal(parameter.status, 'prior', `${parameterId}: status`);
    assert.equal(parameter.source, 'SRC-BULL-2019', `${parameterId}: source`);
  }
  assert.equal(ovariesById['ovaries.startCycleDay'].status, 'design');
  assert.equal(ovariesById['ovaries.startCycleDay'].source, null);
  assert.equal(ovariesById['ovaries.hyperprolactinemiaThresholdNgMl'].value, 35);
  assert.equal(ovariesById['ovaries.hyperprolactinemiaThresholdNgMl'].status, 'design');
  assert.equal(ovariesById['ovaries.hyperprolactinemiaThresholdNgMl'].source, 'SRC-HOSKOVA-2022');
  assert.equal(ovariesById['ovaries.suppressionOnsetDays'].value, 7);
  assert.equal(ovariesById['ovaries.suppressionOnsetDays'].status, 'design');
  assert.equal(ovariesById['ovaries.suppressionOnsetDays'].source, 'SRC-PAGEWILSON-2007');
  assert.equal(ovariesById['ovaries.suppressionHalfTimeDays'].value, 5);
  assert.equal(ovariesById['ovaries.suppressionHalfTimeDays'].status, 'design');
  assert.equal(ovariesById['ovaries.suppressionHalfTimeDays'].source, 'SRC-PAGEWILSON-2007');

  assert.equal(ovaries.parameters.length, 25);
  const hpgExpected = {
    'ovaries.hpgClosedLoopGainScale': [null, '1', 'unset', [0, 1]],
    'ovaries.hpgGnrhMinimum': [0.2, '1', 'design', [0.05, 1]],
    'ovaries.hpgP4GnrhSuppressionGain': [0.7, '1', 'design', [0, 1]],
    'ovaries.hpgProlactinGnrhSuppressionGain': [0.5, '1', 'design', [0, 1]],
    'ovaries.hpgFollicleGrowthHalfTimeDays': [8, 'd', 'design', [0.5, 30]],
    'ovaries.hpgFollicleRegressionHalfTimeDays': [2, 'd', 'design', [0.1, 15]],
    'ovaries.hpgFollicleFshGain': [1, '1', 'design', [0, 3]],
    'ovaries.hpgE2PositiveThresholdPmolL': [600, 'pmol/L', 'design', [200, 1200]],
    'ovaries.hpgE2PositiveReferencePmolL': [900, 'pmol/L', 'design', [400, 1500]],
    'ovaries.hpgE2SensitivityGain': [1, '1', 'design', [0, 2]],
    'ovaries.hpgSensitivityHalfTimeDays': [0.5, 'd', 'design', [0.05, 10]],
    'ovaries.hpgSurgeSensitivityThreshold': [0.35, '1', 'design', [0.05, 1]],
    'ovaries.hpgLutealRiseHalfTimeDays': [1, 'd', 'design', [0.1, 5]],
    'ovaries.hpgLutealSupportDays': [6, 'd', 'design', [1, 15]],
    'ovaries.hpgLutealFallHalfTimeDays': [2, 'd', 'design', [0.5, 15]],
    'ovaries.hpgLutealEndThreshold': [0.08, '1', 'design', [0.01, 0.3]],
    'ovaries.hpgE2LutealGain': [0.5, '1', 'design', [0, 1]],
    'ovaries.hpgFshE2SuppressionGain': [0.2, '1', 'design', [0, 1]],
  };
  assert.deepEqual(
    Object.keys(ovariesById).filter((parameterId) => parameterId.startsWith('ovaries.hpg')),
    Object.keys(hpgExpected),
  );
  for (const [parameterId, [value, unit, status, range]] of Object.entries(hpgExpected)) {
    const parameter = ovariesById[parameterId];
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, status, `${parameterId}: status`);
    assert.equal(parameter.source, null, `${parameterId}: source`);
    assert.deepEqual(parameter.range, range, `${parameterId}: range`);
  }

  const uterus = readParameters(new URL(
    '../organs/human-organs/uterus/uterus.parameters.json',
    import.meta.url,
  ));
  const uterusById = Object.fromEntries(
    uterus.parameters.map((parameter) => [parameter.id, parameter]),
  );
  const menses = uterusById['uterus.mensesDays'];
  assert.equal(menses.value, 4, 'Bull self-reported bleeding length');
  assert.equal(menses.unit, 'd');
  assert.equal(menses.status, 'prior');
  assert.equal(menses.source, 'SRC-BULL-2019');
  assert.match(menses.note, /Bull/);
  assert.equal(uterusById['uterus.flowMlPerCycle'].value, 30);
  assert.equal(uterusById['uterus.flowMlPerCycle'].status, 'design');
  assert.equal(uterusById['uterus.flowMlPerCycle'].source, 'SRC-HALLBERG-1966');
  assert.equal(uterusById['uterus.lutealEndometriumPlateau'].value, 0.9);
  assert.equal(uterusById['uterus.lutealEndometriumPlateau'].status, 'design');
  assert.equal(uterusById['uterus.lutealEndometriumPlateau'].source, 'SRC-BAKOS-1994');
  assert.equal(uterusById['uterus.orgasmContractionPeakMm'].value, 68);
  assert.equal(uterusById['uterus.orgasmContractionPeakMm'].status, 'design');
  assert.equal(uterusById['uterus.orgasmContractionPeakMm'].source, 'SRC-BLAICHER-1999');
  for (const parameterId of [
    'uterus.crampPeakMm',
    'uterus.crampDurationDays',
    'uterus.endometriumHalfTimeDays',
    'uterus.contractionHalfTimeMin',
    'uterus.congestionHalfTimeMin',
  ]) {
    assert.equal(uterusById[parameterId].status, 'design', `${parameterId}: status`);
    assert.equal(uterusById[parameterId].source, null, `${parameterId}: source`);
  }
});

test('skin sweat parameters keep the design defaults and units', () => {
  const data = readParameters(new URL(
    '../organs/human-organs/skin/sweat.parameters.json',
    import.meta.url,
  ));
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'skin.heatGain',
    'skin.interthresholdOffsetC',
    'skin.nocturnalDeadbandOffsetC',
    'skin.sweat.aldosteroneSodiumSensitivity',
    'skin.sweat.ambientGainPerC',
    'skin.sweat.maxRateMlPerMin',
    'skin.sweat.potassiumMmolPerL',
    'skin.sweat.referenceRateMlPerMin',
    'skin.sweat.referenceSodiumMmolPerL',
    'skin.sweat.sodiumMaxMmolPerL',
    'skin.sweat.sodiumMinMmolPerL',
    'skin.uv.clothingTransmittance',
    'skin.uv.decayHalfLifeMin',
    'skin.uv.loadMaxUviMin',
    'skin.uv.sensationFullUviMin',
    'skin.uv.sensationOnsetUviMin',
    'skin.uv.sunShirtTransmittance',
  ]);
  assert.equal(byId['skin.heatGain'].value, 5);
  assert.equal(byId['skin.heatGain'].unit, 'mL/(min·°C)');
  assert.equal(byId['skin.interthresholdOffsetC'].value, 0.25);
  assert.equal(byId['skin.interthresholdOffsetC'].unit, '°C');
  assert.equal(byId['skin.nocturnalDeadbandOffsetC'].value, 0.45);
  assert.equal(byId['skin.nocturnalDeadbandOffsetC'].unit, '°C');
  assert.equal(byId['skin.sweat.referenceRateMlPerMin'].value, 0.6);
  assert.equal(byId['skin.sweat.referenceRateMlPerMin'].unit, 'mL/min');
  assert.equal(byId['skin.sweat.ambientGainPerC'].value, 0.04);
  assert.equal(byId['skin.sweat.ambientGainPerC'].unit, '1/°C');
  assert.equal(byId['skin.sweat.maxRateMlPerMin'].value, 15);
  assert.equal(byId['skin.sweat.maxRateMlPerMin'].unit, 'mL/min');
  assert.equal(byId['skin.sweat.referenceSodiumMmolPerL'].value, 44);
  assert.equal(byId['skin.sweat.referenceSodiumMmolPerL'].unit, 'mmol/L');
  assert.equal(byId['skin.sweat.potassiumMmolPerL'].value, 5);
  assert.equal(byId['skin.sweat.potassiumMmolPerL'].unit, 'mmol/L');
  assert.equal(byId['skin.sweat.sodiumMinMmolPerL'].value, 10);
  assert.equal(byId['skin.sweat.sodiumMinMmolPerL'].unit, 'mmol/L');
  assert.equal(byId['skin.sweat.sodiumMaxMmolPerL'].value, 90);
  assert.equal(byId['skin.sweat.sodiumMaxMmolPerL'].unit, 'mmol/L');
  assert.equal(byId['skin.sweat.aldosteroneSodiumSensitivity'].value, 0.2);
  assert.equal(byId['skin.sweat.aldosteroneSodiumSensitivity'].unit, '1');
  for (const parameter of data.parameters) {
    assert.equal(parameter.status, 'design', `${parameter.id}: status`);
    assert.equal(parameter.source, null, `${parameter.id}: source`);
  }
});

test('lungs respiratory water loss keeps the design reference rate', () => {
  const data = readParameters(new URL(
    '../organs/human-organs/lungs/respiratory-water-loss.parameters.json',
    import.meta.url,
  ));
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'lungs.respiratoryWaterLoss.exerciseReferenceRateMlPerMin',
  ]);
  const parameter = byId['lungs.respiratoryWaterLoss.exerciseReferenceRateMlPerMin'];
  assert.equal(parameter.value, 0.3);
  assert.equal(parameter.unit, 'mL/min');
  assert.equal(parameter.status, 'design');
  assert.equal(parameter.source, null);
  assert.deepEqual(parameter.range, [0, 2]);
});

test('blood oxygen and lung ventilation parameters keep the design defaults', () => {
  const oxygen = readParameters(new URL(
    '../organs/human-compartments/blood-oxygen/oxygen.parameters.json',
    import.meta.url,
  ));
  const oxygenById = Object.fromEntries(oxygen.parameters.map((parameter) => [parameter.id, parameter]));
  assert.deepEqual(Object.keys(oxygenById).sort(), [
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
  for (const [parameterId, value, unit] of [
    ['bloodOxygen.basalMlMin', 250, 'mL/min'],
    ['bloodOxygen.activityGainMlMin', 1000, 'mL/min'],
    ['bloodOxygen.digestionGain', 0.1, '1'],
    ['bloodOxygen.baselineSpo2Percent', 97, '%'],
    ['bloodOxygen.respiratoryQuotient', 0.8, '1'],
    ['bloodOxygen.co2EliminationRatioAtReferencePaco2', 0.8, '1'],
    ['bloodOxygen.referencePaco2MmHg', 40, 'mmHg'],
    ['bloodOxygen.co2BufferMlPerMmHg', 400, 'mL/mmHg'],
    ['bloodOxygen.minimumPaco2MmHg', 1, 'mmHg'],
    ['bloodOxygen.referenceHco3MmolL', 24, 'mmol/L'],
    ['bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg', 0.1, 'mmol/(L·mmHg)'],
    ['bloodOxygen.carbonicPka', 6.1, '1'],
    ['bloodOxygen.co2SolubilityMmolPerLMmHg', 0.03, 'mmol/(L·mmHg)'],
  ]) {
    const parameter = oxygenById[parameterId];
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, 'design', `${parameterId}: status`);
    assert.equal(parameter.source, null, `${parameterId}: source`);
  }

  const ventilation = readParameters(new URL(
    '../organs/human-organs/lungs/ventilation.parameters.json',
    import.meta.url,
  ));
  const ventilationById = Object.fromEntries(
    ventilation.parameters.map((parameter) => [parameter.id, parameter]),
  );
  assert.deepEqual(Object.keys(ventilationById).sort(), [
    'lungsVentilation.co2VentilationGainMlMinPerMmHg',
    'lungsVentilation.deadSpaceFactor',
    'lungsVentilation.deepSleepFloorFactor',
    'lungsVentilation.exercisePantingFactor',
    'lungsVentilation.hypopneaTidalVolumeFloorFraction',
    'lungsVentilation.hypoxiaThresholdSpo2Percent',
    'lungsVentilation.hypoxicVentilationGainMlMinPerPercent',
    'lungsVentilation.inspiredO2Fraction',
    'lungsVentilation.lightSleepFloorFactor',
    'lungsVentilation.lowerVentilationFloorFactor',
    'lungsVentilation.maxRatePerMin',
    'lungsVentilation.maxTidalVolumeMl',
    'lungsVentilation.maxVentilationMlMin',
    'lungsVentilation.minRatePerMin',
    'lungsVentilation.pantingGain',
    'lungsVentilation.restThermalThresholdOffsetC',
    'lungsVentilation.restingRatePerMin',
    'lungsVentilation.restingTidalVolumeMl',
    'lungsVentilation.restingVentilationMlMin',
    'lungsVentilation.sleepSympatheticBypassThresholdMm',
    'lungsVentilation.sympatheticTidalCompressionFactor',
    'lungsVentilation.sympatheticVentilationGainMlPerMinPerMm',
    'lungsVentilation.tidalScaleVentilationMlMin',
  ]);
  for (const [parameterId, value, unit] of [
    ['lungsVentilation.restingTidalVolumeMl', 500, 'mL'],
    ['lungsVentilation.restingRatePerMin', 12, '1/min'],
    ['lungsVentilation.maxRatePerMin', 40, '1/min'],
    ['lungsVentilation.restingVentilationMlMin', 6000, 'mL/min'],
    ['lungsVentilation.maxVentilationMlMin', 60000, 'mL/min'],
    ['lungsVentilation.inspiredO2Fraction', 0.058333, '1'],
    ['lungsVentilation.deadSpaceFactor', 1.4, '1'],
    ['lungsVentilation.pantingGain', 1500, 'mL/(min·°C)'],
    ['lungsVentilation.deepSleepFloorFactor', 0.82, '1'],
    ['lungsVentilation.lightSleepFloorFactor', 0.9, '1'],
    ['lungsVentilation.sleepSympatheticBypassThresholdMm', 20, 'mm'],
    ['lungsVentilation.sympatheticVentilationGainMlPerMinPerMm', 80, 'mL/(min·mm)'],
    ['lungsVentilation.maxTidalVolumeMl', 2100, 'mL'],
    ['lungsVentilation.tidalScaleVentilationMlMin', 30000, 'mL/min'],
    ['lungsVentilation.restThermalThresholdOffsetC', 0.8, '°C'],
    ['lungsVentilation.exercisePantingFactor', 0.35, '1'],
    ['lungsVentilation.sympatheticTidalCompressionFactor', 0.25, '1'],
    ['lungsVentilation.co2VentilationGainMlMinPerMmHg', 500, 'mL/(min·mmHg)'],
    ['lungsVentilation.hypoxicVentilationGainMlMinPerPercent', 450, 'mL/(min·%)'],
    ['lungsVentilation.hypoxiaThresholdSpo2Percent', 90, '%'],
    ['lungsVentilation.lowerVentilationFloorFactor', 0.5, '1'],
    ['lungsVentilation.minRatePerMin', 6, '1/min'],
    ['lungsVentilation.hypopneaTidalVolumeFloorFraction', 0.7, '1'],
  ]) {
    const parameter = ventilationById[parameterId];
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, 'design', `${parameterId}: status`);
    const expectedSource = {
      'lungsVentilation.maxTidalVolumeMl': 'SRC-LOE-2014',
      'lungsVentilation.tidalScaleVentilationMlMin': 'SRC-NEDER-2003',
      'lungsVentilation.restThermalThresholdOffsetC': 'SRC-TSUJI-2012',
      'lungsVentilation.exercisePantingFactor': 'SRC-TSUJI-2012',
    }[parameterId] ?? null;
    assert.equal(parameter.source, expectedSource, `${parameterId}: source`);
  }
});

test('pancreas parameters reuse the glucose baseline and keep engineering defaults', () => {
  const glucose = readParameters(new URL(
    '../organs/human-compartments/glucose/glucose.parameters.json',
    import.meta.url,
  ));
  const glucoseById = Object.fromEntries(
    glucose.parameters.map((parameter) => [parameter.id, parameter]),
  );
  const pancreas = readParameters(new URL(
    '../organs/human-organs/pancreas/insulin.parameters.json',
    import.meta.url,
  ));
  const byId = Object.fromEntries(
    pancreas.parameters.map((parameter) => [parameter.id, parameter]),
  );

  assert.deepEqual(Object.keys(byId).sort(), [
    'pancreasEndocrine.glucagon.counterregGainPerMgDl',
    'pancreasEndocrine.glucagon.glucoseGainPerMgDl',
    'pancreasEndocrine.glucagon.hypoglycemiaThresholdMgDl',
    'pancreasEndocrine.glucagon.maxRelative',
    'pancreasEndocrine.glucagon.responseHalfTimeMin',
    'pancreasEndocrine.insulin.basalPmolL',
    'pancreasEndocrine.insulin.clearanceKmPmolL',
    'pancreasEndocrine.insulin.clearanceVmaxPmolLPerMin',
    'pancreasEndocrine.insulin.glucoseGainPmolLPerMinPerMgDl',
    'pancreasEndocrine.insulin.incretinGain',
    'pancreasEndocrine.insulin.maxPmolL',
    'pancreasEndocrine.referenceGlucoseMgDl',
  ]);

  const reference = byId['pancreasEndocrine.referenceGlucoseMgDl'];
  assert.equal(reference.value, glucoseById['glucose.baselineConcentrationMgDl'].value);
  assert.equal(reference.unit, 'mg/dL');
  assert.equal(reference.status, 'design');
  assert.equal(reference.source, null);

  for (const [parameterId, value, unit, expectedSource] of [
    ['pancreasEndocrine.insulin.basalPmolL', 60, 'pmol/L', null],
    ['pancreasEndocrine.insulin.glucoseGainPmolLPerMinPerMgDl', 0.085, 'pmol/(L·min·mg/dL)', null],
    ['pancreasEndocrine.insulin.incretinGain', 2, '1', 'SRC-BAGGER-2011'],
    ['pancreasEndocrine.insulin.clearanceKmPmolL', 3890, 'pmol/L', null],
    ['pancreasEndocrine.insulin.clearanceVmaxPmolLPerMin', 274, 'pmol/(L·min)', null],
    ['pancreasEndocrine.insulin.maxPmolL', 900, 'pmol/L', null],
    ['pancreasEndocrine.glucagon.hypoglycemiaThresholdMgDl', 68, 'mg/dL', null],
    ['pancreasEndocrine.glucagon.glucoseGainPerMgDl', 0.02, '1/(mg/dL)', null],
    ['pancreasEndocrine.glucagon.counterregGainPerMgDl', 0.06, '1/(mg/dL)', null],
    ['pancreasEndocrine.glucagon.responseHalfTimeMin', 10, 'min', null],
    ['pancreasEndocrine.glucagon.maxRelative', 5, '1', null],
  ]) {
    const parameter = byId[parameterId];
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, 'design', `${parameterId}: status`);
    assert.equal(parameter.source, expectedSource, `${parameterId}: source`);
  }
});

test('liver glycogen parameters keep design status with traceable human suppression sources', () => {
  const data = readParameters(new URL(
    '../organs/human-organs/liver/glycogen.parameters.json',
    import.meta.url,
  ));
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'liver.basalOutputRateGPerMin',
    'liver.glucagonOutputGainGPerMin',
    'liver.glycogenCapacityG',
    'liver.halfMaxExcessG',
    'liver.hypoglycemiaOutputGainGPerMinPerMgDl',
    'liver.initialGlycogenG',
    'liver.insulinSensitivity',
    'liver.maxOutputRateGPerMin',
    'liver.maxUptakeRateGPerMin',
    'liver.outputGlucoseSuppressionScaleMgDl',
    'liver.outputInsulinHalfSuppressionPmolL',
    'liver.sympatheticOutputGain',
  ]);
  for (const [parameterId, value, unit, expectedSource] of [
    ['liver.maxOutputRateGPerMin', 1, 'g/min', null],
    ['liver.basalOutputRateGPerMin', 0.096, 'g/min', null],
    ['liver.hypoglycemiaOutputGainGPerMinPerMgDl', 0.015, 'g/(min·mg/dL)', null],
    ['liver.glucagonOutputGainGPerMin', 0.15, 'g/min', null],
    ['liver.initialGlycogenG', 80, 'g', null],
    ['liver.glycogenCapacityG', 100, 'g', null],
    ['liver.maxUptakeRateGPerMin', 0.2, 'g/min', null],
    ['liver.halfMaxExcessG', 15, 'g', null],
    ['liver.insulinSensitivity', 0.5, '1', null],
    ['liver.sympatheticOutputGain', 0.005, '1/mm', null],
    ['liver.outputGlucoseSuppressionScaleMgDl', 124, 'mg/dL', 'SRC-MEVORACH-1998'],
    ['liver.outputInsulinHalfSuppressionPmolL', 174, 'pmol/L', 'SRC-RIZZA-1981'],
  ]) {
    const parameter = byId[parameterId];
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, 'design', `${parameterId}: status`);
    assert.equal(parameter.source, expectedSource, `${parameterId}: source`);
  }
});

test('muscleGlucose, kidneyGluconeogenesis, mammaryGlands, smallIntestine, colon and brainNotify keep expected baselines and policy statuses', () => {
  const muscle = loadParameters(new URL(
    '../organs/human-organs/skeletal-muscle/glucose-uptake.parameters.json',
    import.meta.url,
  ));
  assert.deepEqual(muscle, {
    'muscleGlucose.glycogenUseRateGPerMin': 0.5,
    'muscleGlucose.maxUptakeRateGPerMin': 0.5,
    'muscleGlucose.halfMaxExcessG': 20,
    'muscleGlucose.insulinSensitivity': 1,
    'muscleGlucose.exerciseUptakeRateGPerMin': 0.15,
  });

  const kidneyGng = loadParameters(new URL(
    '../organs/human-organs/kidney/gluconeogenesis.parameters.json',
    import.meta.url,
  ));
  assert.deepEqual(kidneyGng, {
    'kidneyGluconeogenesis.maxOutputRateGPerMin': 0.5,
    'kidneyGluconeogenesis.maxOutputPerRoundG': 0.6,
    'kidneyGluconeogenesis.baselineMgDl': 90,
    'kidneyGluconeogenesis.basalOutputRateGPerMin': 0.024,
    'kidneyGluconeogenesis.hypoglycemiaOutputGainGPerMinPerMgDl': 0.005,
    'kidneyGluconeogenesis.glucagonOutputGainGPerMin': 0.05,
  });

  const mammary = loadParameters(new URL(
    '../organs/human-organs/mammary-glands/milk.parameters.json',
    import.meta.url,
  ));
  assert.deepEqual(mammary, {
    'mammaryGlands.basalMilkRateMlPerMin': 0.54,
    'mammaryGlands.storageCapacityMl': 360,
    'mammaryGlands.lactoseGPerMl': 0.074,
    'mammaryGlands.galactorrheaRateMlPerMin': 0.012,
    'mammaryGlands.inductionPrlThresholdNgMl': 45,
    'mammaryGlands.galactorrheaThreshold': 0.25,
    'mammaryGlands.hormonalInductionPerDay': 0.05,
    'mammaryGlands.stimulatedInductionPerDay': 0.055,
    'mammaryGlands.involutionHalfTimeDays': 7,
    'mammaryGlands.breastfeedPamr': 0.673,
    'mammaryGlands.expressPamr': 0.75,
    'mammaryGlands.engorgementPamrPenaltyPer100Ml': 0.14,
    'mammaryGlands.letdownOxytocinThresholdPgMl': 5,
    'mammaryGlands.fullnessHalfTimeMin': 15,
    'mammaryGlands.milkSodiumMmolPerL': 4.83,
    'mammaryGlands.milkPotassiumMmolPerL': 13.86,
  });
  const mammaryRaw = readParameters(new URL(
    '../organs/human-organs/mammary-glands/milk.parameters.json',
    import.meta.url,
  ));
  const mammaryById = Object.fromEntries(mammaryRaw.parameters.map((p) => [p.id, p]));
  assert.equal(mammaryById['mammaryGlands.basalMilkRateMlPerMin'].status, 'prior');
  assert.equal(mammaryById['mammaryGlands.basalMilkRateMlPerMin'].source, 'SRC-KENT-2006');
  assert.equal(mammaryById['mammaryGlands.storageCapacityMl'].status, 'prior');
  assert.equal(mammaryById['mammaryGlands.storageCapacityMl'].source, 'SRC-KENT-2006');
  assert.equal(mammaryById['mammaryGlands.breastfeedPamr'].status, 'prior');
  assert.equal(mammaryById['mammaryGlands.breastfeedPamr'].source, 'SRC-KENT-2006');
  assert.equal(mammaryById['mammaryGlands.expressPamr'].status, 'prior');
  assert.equal(mammaryById['mammaryGlands.expressPamr'].source, 'SRC-PRIME-2012');

  const intestine = loadParameters(new URL(
    '../organs/human-organs/small-intestine/water-absorption.parameters.json',
    import.meta.url,
  ));
  assert.deepEqual(intestine, {
    'smallIntestine.absorption.halfTimeMin': 20,
    'smallIntestine.residueFraction': 0.05,
    'smallIntestine.carbohydrateAbsorption.halfTimeMin': 20,
    'smallIntestine.waterAbsorptionDehydrationFactor': 0.1,
    'smallIntestine.carbAbsorptionInsulinGain': 0,
    'smallIntestine.carbAbsorptionGradientGain': 0.2,
    'smallIntestine.incretin.halfMaxCarbRateGPerMin': 0.5,
    'smallIntestine.incretin.maxRelativeExcess': 4,
    'smallIntestine.incretin.responseHalfTimeMin': 10,
    'smallIntestine.lactoseTransit.halfTimeMin': 25,
    'smallIntestine.lactoseDigestionFraction': 0.95,
    'smallIntestine.lactoseDigestionCapacityGPerMin': 0.5,
  });
  const intestineRaw = readParameters(new URL(
    '../organs/human-organs/small-intestine/water-absorption.parameters.json',
    import.meta.url,
  ));
  const intestineById = Object.fromEntries(intestineRaw.parameters.map((p) => [p.id, p]));
  for (const [id, unit, source] of [
    ['smallIntestine.incretin.halfMaxCarbRateGPerMin', 'g/min', 'SRC-BAGGER-2011'],
    ['smallIntestine.incretin.maxRelativeExcess', '1', 'SRC-TOFTNIELSEN-2001'],
    ['smallIntestine.incretin.responseHalfTimeMin', 'min', 'SRC-NAUCK-1993'],
  ]) {
    assert.equal(intestineById[id].status, 'design', `${id}: status`);
    assert.equal(intestineById[id].unit, unit, `${id}: unit`);
    assert.equal(intestineById[id].source, source, `${id}: source`);
  }

  const colon = loadParameters(new URL(
    '../organs/human-organs/colon/colon.parameters.json',
    import.meta.url,
  ));
  assert.deepEqual(colon, {
    'colon.reclamationRatePerMin': 0.01,
    'colon.stoolFormationGPerMin': 0.01,
    'colon.referenceStoolG': 200,
    'colon.lactoseFermentationRatePerMin': 0.015,
    'colon.lactoseGasClearanceRatePerMin': 0.01,
    'colon.lactoseSymptomThresholdG': 0.8,
    'colon.lactoseSymptomReferenceG': 4,
    'colon.lactoseSymptomSensitivity': 1,
    'colon.coldAccumulationPerMin': 0.03,
    'colon.coldRewarmingDecayPerMin': 0.1,
    'colon.coldUrgencyGain': 0.5,
    'colon.coldDiscomfortGain': 0.4,
    'colon.coldReclaimSuppression': 0.8,
    'colon.coldSensitivity': 1,
    'colon.stoolWaterinessRatioRefMlPerG': 4,
  });

  const duodenum = loadParameters(new URL(
    '../organs/human-organs/duodenum/nutrient-exposure.parameters.json',
    import.meta.url,
  ));
  assert.deepEqual(duodenum, {
    'duodenum.exposure.timeConstantMin': 20,
    'duodenum.salivaryAmylaseGain': 0.05,
    'duodenum.referenceSalivaRateMlPerMin': 0.5,
  });

  const notify = readParameters(new URL(
    '../organs/human-organs/brain/notify.parameters.json',
    import.meta.url,
  ));
  for (const parameter of notify.parameters) {
    assert.equal(parameter.status, 'policy', `${parameter.id}: status`);
    assert.equal(parameter.source, null, `${parameter.id}: source`);
  }
});

test('kidney glucose parameters reuse the glucose body and carry the Dalla Man priors', () => {
  const glucose = readParameters(new URL(
    '../organs/human-compartments/glucose/glucose.parameters.json',
    import.meta.url,
  ));
  const glucoseById = Object.fromEntries(
    glucose.parameters.map((parameter) => [parameter.id, parameter]),
  );
  const kidney = readParameters(new URL(
    '../organs/human-organs/kidney/glucose-excretion.parameters.json',
    import.meta.url,
  ));
  const byId = Object.fromEntries(
    kidney.parameters.map((parameter) => [parameter.id, parameter]),
  );

  assert.deepEqual(Object.keys(byId).sort(), [
    'kidneyGlucose.distributionVolumeDlPerKg',
    'kidneyGlucose.filtrationRatePerMin',
    'kidneyGlucose.referenceBodyMassKg',
    'kidneyGlucose.renalThresholdMgKg',
  ]);

  const filtration = byId['kidneyGlucose.filtrationRatePerMin'];
  assert.equal(filtration.value, 0.0005);
  assert.equal(filtration.unit, 'min^-1');
  assert.equal(filtration.status, 'prior');
  assert.equal(filtration.source, 'SRC-DALLAMAN-2007');

  const threshold = byId['kidneyGlucose.renalThresholdMgKg'];
  assert.equal(threshold.value, 339);
  assert.equal(threshold.unit, 'mg/kg');
  assert.equal(threshold.status, 'prior');
  assert.equal(threshold.source, 'SRC-DALLAMAN-2007');

  const volume = byId['kidneyGlucose.distributionVolumeDlPerKg'];
  assert.equal(volume.value, glucoseById['glucose.distributionVolumeDlPerKg'].value);
  assert.equal(volume.unit, 'dL/kg');
  assert.equal(volume.status, 'design');

  const bodyMass = byId['kidneyGlucose.referenceBodyMassKg'];
  assert.equal(bodyMass.value, glucoseById['glucose.referenceBodyMassKg'].value);
  assert.equal(bodyMass.unit, 'kg');
  assert.equal(bodyMass.status, 'design');
});

test('parameter ids are unique across all parameter files', () => {
  const ids = parametersFiles.flatMap(({ url }) => readParameters(url).parameters.map((parameter) => parameter.id));
  assert.equal(new Set(ids).size, ids.length, 'parameter ids must be unique across files');
});

test('requireParameter rejects missing, unset and prototype-named ids with the id in the message', () => {
  const values = { 'interoception.unset': null };

  assert.throws(() => requireParameter(values, 'interoception.missing'), (error) => error.message.includes('interoception.missing'));
  assert.throws(() => requireParameter(values, 'interoception.unset'), (error) => error.message.includes('interoception.unset'));
  assert.throws(() => requireParameter(values, 'toString'), (error) => error.message.includes('toString'));
});

test('loadParameters validates schemaVersion, owner, parameters array, ids, duplicates, and values', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-params-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  function writeParams(name, data) {
    const path = join(dir, `${name}.json`);
    writeFileSync(path, JSON.stringify(data));
    return path;
  }

  assert.throws(
    () => loadParameters(writeParams('bad-version', { schemaVersion: 2, owner: 'x', parameters: [] })),
    /schemaVersion/,
  );
  assert.throws(
    () => loadParameters(writeParams('empty-owner', { schemaVersion: 1, owner: '', parameters: [] })),
    /owner/,
  );
  assert.throws(
    () => loadParameters(writeParams('bad-array', { schemaVersion: 1, owner: 'x', parameters: {} })),
    /array/,
  );
  assert.throws(
    () => loadParameters(writeParams('bad-prefix', {
      schemaVersion: 1,
      owner: 'x',
      parameters: [{ id: 'y.a', status: 'design', value: 1 }],
    })),
    /must start with x\./,
  );
  assert.throws(
    () => loadParameters(writeParams('dup', {
      schemaVersion: 1,
      owner: 'x',
      parameters: [
        { id: 'x.a', status: 'design', value: 1 },
        { id: 'x.a', status: 'design', value: 2 },
      ],
    })),
    /Duplicate parameter x\.a/,
  );
  assert.throws(
    () => loadParameters(writeParams('missing-value', {
      schemaVersion: 1,
      owner: 'x',
      parameters: [{ id: 'x.a', status: 'design' }],
    })),
    /missing value/,
  );
  assert.throws(
    () => loadParameters(writeParams('unset-mismatch', {
      schemaVersion: 1,
      owner: 'x',
      parameters: [{ id: 'x.a', status: 'unset', value: 1 }],
    })),
    /status unset and value null must match/,
  );
  assert.throws(
    () => loadParameters(writeParams('null-mismatch', {
      schemaVersion: 1,
      owner: 'x',
      parameters: [{ id: 'x.a', status: 'design', value: null }],
    })),
    /status unset and value null must match/,
  );
  assert.throws(
    () => loadParameters(writeParams('bad-status', {
      schemaVersion: 1,
      owner: 'x',
      parameters: [{ id: 'x.a', status: 'guessed', value: 1 }],
    })),
    /unsupported status guessed/,
  );
  for (const status of ['prior', 'fitted_dev', 'validated']) {
    assert.throws(
      () => loadParameters(writeParams(`missing-source-${status}`, {
        schemaVersion: 1,
        owner: 'x',
        parameters: [{ id: 'x.a', status, value: 1, source: null }],
      })),
      new RegExp(`status ${status} requires a non-empty source`),
    );
  }
});

test('positive parameter checks name their effective source and unused overrides stay diagnosable', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const waterUrl = new URL('../organs/human-compartments/body-water/water.parameters.json', import.meta.url);
  const reference = 'organs/human-compartments/body-water/water.parameters.json';

  setWorkerParameterConfig({
    parameters: {
      'bodyFluid.deficitScaleMl': 0,
      'bodyFluid.unknownKey': 1,
    },
  });
  const values = loadParameters(waterUrl);
  assert.deepEqual(getOverridesMissingFromParameterFiles(), ['bodyFluid.unknownKey']);
  assert.ok(getMountedParameterFiles().includes(reference));
  assert.equal(parameterSource('bodyFluid.deficitScaleMl', waterUrl), 'body parameter override');
  assert.throws(
    () => assertPositiveParameter('bodyFluid.deficitScaleMl', values['bodyFluid.deficitScaleMl'], waterUrl),
    /bodyFluid\.deficitScaleMl.*positive.*body parameter override/,
  );
  for (const value of [-1, NaN, Infinity, '1', null]) {
    assert.throws(
      () => assertPositiveParameter('bodyFluid.deficitScaleMl', value),
      /bodyFluid\.deficitScaleMl/,
      String(value),
    );
  }
  assert.equal(assertPositiveParameter('bodyFluid.deficitScaleMl', 0.0001, waterUrl), 0.0001);

  setWorkerParameterConfig({});
  loadParameters(waterUrl);
  assert.equal(parameterSource('bodyFluid.deficitScaleMl', waterUrl), reference);
});

test('setWorkerParameterConfig validates and exposes nsfw setting cleanly', () => {
  try {
    setWorkerParameterConfig();
    assert.equal(getNsfwSetting(), null);
    setWorkerParameterConfig({ nsfw: false });
    assert.equal(getNsfwSetting(), false);
    setWorkerParameterConfig({ nsfw: true });
    assert.equal(getNsfwSetting(), true);
    assert.throws(
      () => setWorkerParameterConfig({ nsfw: 'yes' }),
      /nsfw setting must be a boolean/,
    );
  } finally {
    setWorkerParameterConfig();
  }
});

test('per-category nsfw getters split independently and fall back to the legacy flag', () => {
  try {
    // legacy-only seed: both categories follow nsfw
    setWorkerParameterConfig({ nsfw: true });
    assert.equal(getNsfwSexualSetting(), true);
    assert.equal(getNsfwLactationSetting(), true);
    setWorkerParameterConfig({ nsfw: false });
    assert.equal(getNsfwSexualSetting(), false);
    assert.equal(getNsfwLactationSetting(), false);

    // a dedicated true switch wins over the legacy false flag
    setWorkerParameterConfig({ nsfw: false, nsfwSexual: true });
    assert.equal(getNsfwSexualSetting(), true);
    assert.equal(getNsfwLactationSetting(), false);

    // unconfigured categories resolve to null, not false
    setWorkerParameterConfig();
    assert.equal(getNsfwSexualSetting(), null);
    assert.equal(getNsfwLactationSetting(), null);

    // getNsfwCategorySetting routes by id and rejects unknown categories
    setWorkerParameterConfig({ nsfw: false, nsfwSexual: true });
    assert.equal(getNsfwCategorySetting('sexual'), true);
    assert.equal(getNsfwCategorySetting('lactation'), false);
    assert.throws(() => getNsfwCategorySetting('other'), /Unknown nsfw category/);

    // the deprecated union alias stays consistent under split keys
    setWorkerParameterConfig({ nsfw: false, nsfwSexual: true, nsfwLactation: false });
    assert.equal(getNsfwSetting(), true);
    setWorkerParameterConfig({ nsfw: false, nsfwSexual: false, nsfwLactation: true });
    assert.equal(getNsfwSetting(), true);
    setWorkerParameterConfig({ nsfw: false, nsfwSexual: false, nsfwLactation: false });
    assert.equal(getNsfwSetting(), false);
    setWorkerParameterConfig({ nsfwSexual: false, nsfwLactation: true });
    assert.equal(getNsfwSetting(), true);
  } finally {
    setWorkerParameterConfig();
  }
});


test('sleep thermal onset gains remain unset nulls with no source until explicitly overridden', () => {
  const url = new URL('../organs/human-organs/brain/sleep.parameters.json', import.meta.url);
  const data = readParameters(url);
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  for (const id of ['sleep.thermalOnsetDpgGainMmPerC', 'sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC']) {
    assert.equal(byId[id].value, null, `${id}: value`);
    assert.equal(byId[id].status, 'unset', `${id}: status`);
    assert.equal(byId[id].source, null, `${id}: source`);
  }
  assert.equal(byId['sleep.thermalOnsetDpgGainMmPerC'].unit, 'mm/°C');
  assert.equal(byId['sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC'].unit, 'mm/(kcal/(min·°C))');
});
