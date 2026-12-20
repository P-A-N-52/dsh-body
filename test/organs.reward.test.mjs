import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue } from '../json-safe.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/brain/reward.ts';

function round({
  state = initialState,
  sexualResponse,
  ovaries,
  testes,
  pituitary,
  physicalActivity,
  duodenum,
  stomachGhrelin,
  adrenal,
  interoception,
  uterus,
  sleep,
  energyBalance,
  actions = [],
  dt = 60,
  simulatedSeconds = 60,
} = {}) {
  let written;
  heartbeat({
    read: (partId) => {
      const parts = {
        reward: state,
        sexualResponse,
        ovaries,
        testes,
        pituitary,
        physicalActivity,
        duodenum,
        stomachGhrelin,
        adrenal,
        interoception,
        uterus,
        sleep,
        energyBalance,
      };
      return parts[partId];
    },
    actions,
    dt,
    simulatedSeconds,
    write: (next) => { written = next; },
  });
  return written;
}

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
}

function assertAllNumbersFinite(value, path = 'reward') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be finite, got ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllNumbersFinite(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      assert.notEqual(entry, undefined, `${path}.${key} must not be undefined`);
      assertAllNumbersFinite(entry, `${path}.${key}`);
    }
  }
}

const DEFAULT_FOOD_CRAVING = {
  active: false,
  foodId: null,
  displayName: null,
  intensityMm: 0,
  startedAtSimMin: null,
  expiresAtSimMin: null,
  cooldownUntilSimMin: 0,
  hungryStreakMin: 0,
  episodeCount: 0,
  lastFoodId: null,
  recentFoodIds: [],
};

test('reward exports the three design readouts, foodCraving state, and a stable baseline', () => {
  assert.equal(id, 'reward');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    wantingMm: { unit: 'mm', mode: 'absolute' },
    hedonicMm: { unit: 'mm', mode: 'absolute' },
    satietyMm: { unit: 'mm', mode: 'absolute' },
    foodCraving: { unit: 'record', mode: 'absolute' },
  });
  assert.deepEqual(initialState, {
    wantingMm: 25,
    hedonicMm: 15,
    satietyMm: 0,
    foodCraving: DEFAULT_FOOD_CRAVING,
  });
  assert.deepEqual(round({ dt: 0 }), initialState);
});

test('sexual release raises hedonic reward and satiety, then both decay', () => {
  const released = round({
    sexualResponse: { arousalMm: 80, phase: 'plateau', lastOrgasmAtSimMin: null },
    actions: [{ type: 'orgasm' }],
  });
  assert.equal(released.hedonicMm, 83);
  assert.equal(released.satietyMm, 78);

  const later = round({ state: released, dt: 25 * 60, simulatedSeconds: 26 * 60 });
  assertClose(later.hedonicMm, 49, 'hedonic 25 minute half-time');
  assertClose(later.satietyMm, 78 * 2 ** (-25 / 40), 'satiety 40 minute half-time');
});

test('an orgasm action wakes sleep and emits the reward pulse in the same round', () => {
  const released = round({
    sleep: {
      sleeping: true,
      sleepStage: 'light',
      sleepPressureMm: 80,
      sleepDurationMin: 10,
      wakeEvent: 'none',
    },
    sexualResponse: { arousalMm: 80, phase: 'plateau', lastOrgasmAtSimMin: null },
    actions: [{ type: 'orgasm' }],
  });
  assert.equal(released.hedonicMm, 83);
  assert.equal(released.satietyMm, 78);
});

test('a later sleep action suppresses the pulse from an earlier orgasm action', () => {
  const stillSleeping = round({
    sleep: {
      sleeping: false,
      sleepStage: 'awake',
      sleepPressureMm: 0,
      sleepDurationMin: 0,
      wakeEvent: 'none',
    },
    sexualResponse: { arousalMm: 80, phase: 'plateau', lastOrgasmAtSimMin: null },
    actions: [{ type: 'orgasm' }, { type: 'sleep' }],
  });
  assert.equal(stillSleeping.hedonicMm, 15);
  assert.equal(stillSleeping.satietyMm, 0);
});

test('duodenal nutrient exposure drives hedonic satiety and reduces wanting', () => {
  const baseline = round();
  const fed = round({ duodenum: { nutrientExposure: 8 } });
  assertClose(fed.hedonicMm, 33 + (15 - 33) * 2 ** (-1 / 25), 'meal hedonic target');
  assertClose(fed.satietyMm, 28 * (1 - 2 ** (-1 / 40)), 'meal satiety target');
  assert.ok(fed.wantingMm < baseline.wantingMm, 'post-meal satiety suppresses wanting');
});

test('only moderate exercise adds the hedonic exercise drive', () => {
  const baseline = round().hedonicMm;
  const moderate = round({ physicalActivity: { remainingExerciseMin: 20, intensity: 0.6 } });
  const light = round({ physicalActivity: { remainingExerciseMin: 20, intensity: 0.3 } });
  const maximal = round({ physicalActivity: { remainingExerciseMin: 20, intensity: 1 } });
  assert.ok(moderate.hedonicMm > baseline);
  assert.equal(light.hedonicMm, baseline);
  assert.equal(maximal.hedonicMm, baseline);
});

test('high cortisol and pain suppress reward without producing invalid values', () => {
  const drives = {
    duodenum: { nutrientExposure: 8 },
    physicalActivity: { remainingExerciseMin: 20, intensity: 0.6 },
  };
  const positive = round(drives);
  const stressed = round({
    ...drives,
    adrenal: { cortisolNmolL: 540 },
    interoception: { discomfort: 90 },
  });
  assert.ok(stressed.wantingMm < positive.wantingMm);
  assert.ok(stressed.hedonicMm < positive.hedonicMm);
  assertAllNumbersFinite(stressed);
  assertJsonValue(stressed);
  assert.deepEqual(JSON.parse(JSON.stringify(stressed)), stressed);
});

test('prlSatietyHold follows (nsfwSexual || nsfwLactation) across all switch combinations', (t) => {
  t.after(() => setWorkerParameterConfig());

  const highPrl = { pituitary: { prolactinNgMl: 32, oxytocinPgMl: 12 } }; // prlSatietyHold = (32 - 12) * 1.5 = 30 mm
  const expectedSatietyFromZero = 30 * (1 - 2 ** (-1 / 40));
  const expectedHoldFromHigh = 30 + (78 - 30) * 2 ** (-10 / 40);
  const expectedDecayWithoutHold = 78 * 2 ** (-10 / 40);

  // Both enabled: PRL holds satiety and sexual oxytocin bonus applies.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: true, nsfwLactation: true });
  const bothOn = round(highPrl);
  assertClose(bothOn.satietyMm, expectedSatietyFromZero, 'both on satiety target');

  // Sexual enabled, lactation disabled: PRL satiety hold must still apply.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: true, nsfwLactation: false });
  const sexualOnly = round(highPrl);
  assertClose(sexualOnly.satietyMm, expectedSatietyFromZero, 'sexual-only PRL satiety hold');
  assert.equal(sexualOnly.hedonicMm, bothOn.hedonicMm, 'sexual-only keeps oxytocin hedonic bonus');
  const sexualOnlyHold = round({
    state: { ...initialState, satietyMm: 78 },
    ...highPrl,
    dt: 10 * 60,
    simulatedSeconds: 11 * 60,
  });
  assertClose(sexualOnlyHold.satietyMm, expectedHoldFromHigh, 'sexual-only slows post-orgasm satiety decay');

  // Sexual disabled, lactation enabled: preserves existing lactation PRL satiety hold, silences sexual bonuses.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: false, nsfwLactation: true });
  const lactationOnly = round({ ...highPrl, sexualResponse: { arousalMm: 90 } });
  assertClose(lactationOnly.satietyMm, expectedSatietyFromZero, 'lactation-only PRL satiety hold');
  assert.equal(lactationOnly.hedonicMm, initialState.hedonicMm, 'lactation-only silences sexual oxytocin bonus');

  // Both disabled: prlSatietyHold is zero.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: false, nsfwLactation: false });
  const bothOff = round(highPrl);
  assert.equal(bothOff.satietyMm, 0, 'both off disables PRL satiety hold');
  const bothOffDecay = round({
    state: { ...initialState, satietyMm: 78 },
    ...highPrl,
    dt: 10 * 60,
    simulatedSeconds: 11 * 60,
  });
  assertClose(bothOffDecay.satietyMm, expectedDecayWithoutHold, 'both off decays toward zero');

  // Legacy nsfw=false fallback (both categories off) also disables prlSatietyHold.
  setWorkerParameterConfig({ nsfw: false });
  assert.equal(round(highPrl).satietyMm, 0, 'legacy nsfw=false disables PRL satiety hold');

  // Below threshold (<= 12 ng/mL) gives zero hold; very high PRL caps hold at 45 mm.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: true, nsfwLactation: false });
  assert.equal(round({ pituitary: { prolactinNgMl: 12 } }).satietyMm, 0);
  const capped = round({ pituitary: { prolactinNgMl: 120 } });
  assertClose(capped.satietyMm, 45 * (1 - 2 ** (-1 / 40)), 'PRL satiety hold clamps at 45 mm');
});

test('dsh-4g0: foodCraving activates deterministically under sustained hunger even when wantingMm is suppressed, respects favorites, and clears on food/satiety/sleep', (t) => {
  t.after(() => setWorkerParameterConfig());

  // 1. Baseline hunger (50 mm) never triggers craving
  let state = initialState;
  for (let m = 1; m <= 60; m += 1) {
    state = round({ state, interoception: { hunger: 50 }, simulatedSeconds: m * 60 });
  }
  assert.equal(state.foodCraving.active, false);
  assert.equal(state.sensations, undefined);

  // 2. Sustained marked hunger (>= 60 mm for 30 min) triggers a specific high-calorie craving
  //    EVEN when bladder/thirst discomfort suppresses wantingMm well below 70.
  setWorkerParameterConfig({
    profile: { favoriteFoodIds: ['french_fries_115g'] },
  });
  let fasted = initialState;
  for (let m = 1; m <= 30; m += 1) {
    fasted = round({
      state: fasted,
      interoception: { hunger: 65, discomfort: 95 },
      stomachGhrelin: { relativeConcentration: 1.75 },
      simulatedSeconds: m * 60,
    });
  }
  assert.ok(fasted.wantingMm < 35, `expected discomfort-suppressed wantingMm < 35, got ${fasted.wantingMm}`);
  assert.equal(fasted.foodCraving.active, true);
  assert.ok(typeof fasted.foodCraving.foodId === 'string' && fasted.foodCraving.foodId.length > 0);
  assert.ok(typeof fasted.foodCraving.displayName === 'string' && !/\d|\p{Nd}/u.test(fasted.foodCraving.displayName));
  assert.ok(fasted.foodCraving.intensityMm >= 68 && fasted.foodCraving.intensityMm < 85);
  assert.equal(fasted.foodCraving.startedAtSimMin, 30);
  assert.equal(fasted.foodCraving.expiresAtSimMin, 75);
  assert.ok(fasted.sensations?.foodCraving);
  assert.ok(fasted.sensations.foodCraving.contextText.includes(fasted.foodCraving.displayName));
  assert.equal(fasted.sensations.foodCraving.contextText.includes('饿'), false);
  assert.equal(/\d|\p{Nd}/u.test(fasted.sensations.foodCraving.contextText), false);

  // Determinism check: identical inputs replay identical foodId
  let replay = initialState;
  for (let m = 1; m <= 30; m += 1) {
    replay = round({
      state: replay,
      interoception: { hunger: 65, discomfort: 95 },
      stomachGhrelin: { relativeConcentration: 1.75 },
      simulatedSeconds: m * 60,
    });
  }
  assert.deepEqual(replay.foodCraving, fasted.foodCraving);

  // 3. Stays pinned to the same food across subsequent hungry rounds before expiration
  const nextMin = round({
    state: fasted,
    interoception: { hunger: 66 },
    simulatedSeconds: 31 * 60,
  });
  assert.equal(nextMin.foodCraving.active, true);
  assert.equal(nextMin.foodCraving.foodId, fasted.foodCraving.foodId);

  // 4. Caloric meal with catalog recordedNutrition clears active craving, records recentFoodIds, and starts cooldown
  const relieved = round({
    state: nextMin,
    interoception: { hunger: 62 },
    actions: [{
      type: 'eat',
      volumeMl: 135,
      energyKcal: 296,
      carbohydrateG: 16.3,
      fatG: 18.8,
      mealKind: 'solid',
      recordedNutrition: {
        schemaVersion: 1,
        source: 'catalog',
        catalogVersion: '2026-12-15.1',
        presetId: 'fried_chicken_nuggets_100g',
        portionScale: 1,
        portionLabel: '炸鸡',
        fields: {
          portionG: { value: 100, status: 'known', unit: 'g' },
          foodVolumeMl: { value: 135, status: 'estimated', unit: 'mL' },
          waterMl: { value: 47, status: 'estimated', unit: 'mL' },
          energyKcal: { value: 296, status: 'estimated', unit: 'kcal' },
          carbohydrateG: { value: 16.3, status: 'estimated', unit: 'g' },
          proteinG: { value: 15.6, status: 'estimated', unit: 'g' },
          fatG: { value: 18.8, status: 'estimated', unit: 'g' },
          fiberG: { value: 0.9, status: 'estimated', unit: 'g' },
          sodiumMg: { value: null, status: 'unknown', unit: 'mg' },
          lactoseG: { value: null, status: 'unknown', unit: 'g' },
          caffeineMg: { value: 0, status: 'known', unit: 'mg' },
        },
      },
    }],
    simulatedSeconds: 32 * 60,
  });
  assert.equal(relieved.foodCraving.active, false);
  assert.equal(relieved.foodCraving.foodId, null);
  assert.equal(relieved.sensations, undefined);
  assert.deepEqual(relieved.foodCraving.recentFoodIds, ['fried_chicken_nuggets_100g']);
  assert.equal(relieved.foodCraving.cooldownUntilSimMin, 212);

  // 5. Sleep clears active craving immediately
  const asleep = round({
    state: nextMin,
    interoception: { hunger: 65 },
    sleep: { sleeping: true, sleepStage: 'light', sleepPressureMm: 75, sleepDurationMin: 5 },
    simulatedSeconds: 32 * 60,
  });
  assert.equal(asleep.foodCraving.active, false);
  assert.equal(asleep.sensations, undefined);
});

test('default zero leptin meal gains keep energyBalance.leptinRelative neutral across valid and invalid inputs', () => {
  const baseline = round();
  assert.deepEqual(round({ energyBalance: { leptinRelative: 2 } }), baseline);
  assert.deepEqual(round({ energyBalance: { leptinRelative: 0 } }), baseline);
  const fed = round({ duodenum: { nutrientExposure: 8 } });
  assert.deepEqual(round({ duodenum: { nutrientExposure: 8 }, energyBalance: { leptinRelative: 2.75 } }), fed);
  for (const energyBalance of [
    undefined,
    null,
    {},
    { leptinRelative: null },
    { leptinRelative: 0 },
    { leptinRelative: 0.25 },
    { leptinRelative: 1 },
    { leptinRelative: 2 },
    { leptinRelative: 2.75 },
    { leptinRelative: '2' },
    { leptinRelative: Number.NaN },
    { leptinRelative: Number.POSITIVE_INFINITY },
    { leptinRelative: Number.NEGATIVE_INFINITY },
    { leptinRelative: -1 },
  ]) {
    const neutral = round({ duodenum: { nutrientExposure: 8 }, energyBalance });
    assert.deepEqual(neutral, fed, `default gains stay neutral for ${String(energyBalance?.leptinRelative ?? energyBalance)}`);
  }
  const high = round({ duodenum: { nutrientExposure: 8 }, energyBalance: { leptinRelative: 2 } });
  assertAllNumbersFinite(high);
  assertJsonValue(high);
});

test('leptin meal gains modulate satiety and hedonic targets with clamping and no direct wanting term', async (t) => {
  t.after(() => setWorkerParameterConfig());
  const roundWith = (mod, {
    state = mod.initialState,
    energyBalance,
    duodenum,
    dt = 60,
    simulatedSeconds = 60,
  } = {}) => {
    let written;
    mod.heartbeat({
      read: (partId) => {
        const parts = { reward: state, energyBalance, duodenum };
        return parts[partId];
      },
      actions: [],
      dt,
      simulatedSeconds,
      write: (next) => { written = next; },
    });
    return written;
  };
  const meal = { duodenum: { nutrientExposure: 8 } };

  setWorkerParameterConfig({
    parameters: {
      'reward.leptinMealSatietyGainMm': 20,
      'reward.leptinMealHedonicSuppressionGainMm': 15,
    },
  });
  const mod = await import('../organs/human-organs/brain/reward.ts?leptin-meal-gains');
  const neutral = roundWith(mod, meal);
  assert.deepEqual(neutral, round(meal), 'nonzero-gain module at L=1 reproduces the default trajectory');
  assert.deepEqual(roundWith(mod, { ...meal, energyBalance: { leptinRelative: 1 } }), neutral, 'L=1 is neutral');

  const high = roundWith(mod, { ...meal, energyBalance: { leptinRelative: 2 } });
  const highSatiety = 48 * (1 - 2 ** (-1 / 40));
  const highHedonic = 18 + (15 - 18) * 2 ** (-1 / 25);
  assertClose(high.satietyMm, highSatiety, 'L=2 raises effective meal satiety gain from 28 to 48');
  assertClose(high.hedonicMm, highHedonic, 'L=2 lowers effective meal hedonic gain from 18 to 3');
  const highWantingTarget = 25 - 0.55 * highSatiety;
  assertClose(
    high.wantingMm,
    highWantingTarget + (25 - highWantingTarget) * 2 ** (-1 / 8),
    'wanting follows satiety without a direct leptin term',
  );

  const low = roundWith(mod, { ...meal, energyBalance: { leptinRelative: 0.5 } });
  const lowSatiety = 18 * (1 - 2 ** (-1 / 40));
  const lowHedonic = 40.5 + (15 - 40.5) * 2 ** (-1 / 25);
  assertClose(low.satietyMm, lowSatiety, 'L=0.5 lowers effective meal satiety gain from 28 to 18');
  assertClose(low.hedonicMm, lowHedonic, 'L=0.5 raises effective meal hedonic gain from 18 to 25.5');
  assert.ok(high.satietyMm > neutral.satietyMm && neutral.satietyMm > low.satietyMm);
  assert.ok(high.hedonicMm < neutral.hedonicMm && neutral.hedonicMm < low.hedonicMm);
  assert.ok(high.wantingMm < neutral.wantingMm && neutral.wantingMm < low.wantingMm);
  assertAllNumbersFinite(high);
  assertAllNumbersFinite(low);
  assertJsonValue(high);
  assertJsonValue(low);

  for (const energyBalance of [
    undefined,
    null,
    {},
    { leptinRelative: null },
    { leptinRelative: '2' },
    { leptinRelative: Number.NaN },
    { leptinRelative: Number.POSITIVE_INFINITY },
    { leptinRelative: Number.NEGATIVE_INFINITY },
    { leptinRelative: -1 },
  ]) {
    assert.deepEqual(
      roundWith(mod, { ...meal, energyBalance }),
      neutral,
      `missing or invalid leptin stays neutral for ${String(energyBalance?.leptinRelative ?? energyBalance)}`,
    );
  }

  const fasting = roundWith(mod, { energyBalance: { leptinRelative: 2 } });
  assert.deepEqual(fasting, roundWith(mod), 'no duodenum exposure leaves high leptin without a meal effect');
  assert.equal(fasting.satietyMm, 0);
  assert.equal(fasting.hedonicMm, 15);
  const zeroMeal = roundWith(mod, { duodenum: { nutrientExposure: 0 }, energyBalance: { leptinRelative: 2 } });
  assert.deepEqual(zeroMeal, roundWith(mod, { duodenum: { nutrientExposure: 0 } }));

  setWorkerParameterConfig({
    parameters: {
      'reward.leptinMealSatietyGainMm': 40,
      'reward.leptinMealHedonicSuppressionGainMm': 15,
    },
  });
  const lowClamp = await import('../organs/human-organs/brain/reward.ts?leptin-meal-gains-low-clamp');
  const zeroSatiety = roundWith(lowClamp, { ...meal, energyBalance: { leptinRelative: 0 } });
  assert.equal(zeroSatiety.satietyMm, 0, 'negative effective satiety gain clamps to 0');
  assertClose(zeroSatiety.hedonicMm, 48 + (15 - 48) * 2 ** (-1 / 25), 'L=0 raises hedonic target independently');

  setWorkerParameterConfig({
    parameters: {
      'reward.leptinMealSatietyGainMm': 20,
      'reward.leptinMealHedonicSuppressionGainMm': 60,
    },
  });
  const highClamp = await import('../organs/human-organs/brain/reward.ts?leptin-meal-gains-high-clamp');
  const zeroHedonic = roundWith(highClamp, { ...meal, energyBalance: { leptinRelative: 20 } });
  assert.equal(zeroHedonic.hedonicMm, 15, 'negative effective hedonic gain clamps to 0');
  assertClose(zeroHedonic.satietyMm, 100 * (1 - 2 ** (-1 / 40)), 'satiety target clamps at 100');
});

test('reward rejects negative leptin meal gain overrides with the parameter id', async (t) => {
  t.after(() => setWorkerParameterConfig());
  for (const [parameterId, tag] of [
    ['reward.leptinMealSatietyGainMm', 'satiety'],
    ['reward.leptinMealHedonicSuppressionGainMm', 'hedonic'],
  ]) {
    setWorkerParameterConfig({ parameters: { [parameterId]: -1 } });
    await assert.rejects(
      import(`../organs/human-organs/brain/reward.ts?leptin-negative-${tag}`),
      new RegExp(`${parameterId.replaceAll('.', '\\.')}.*finite non-negative number`),
      parameterId,
    );
  }
});
