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

test('reward exports the three design readouts and a stable baseline', () => {
  assert.equal(id, 'reward');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    wantingMm: { unit: 'mm', mode: 'absolute' },
    hedonicMm: { unit: 'mm', mode: 'absolute' },
    satietyMm: { unit: 'mm', mode: 'absolute' },
  });
  assert.deepEqual(initialState, { wantingMm: 25, hedonicMm: 15, satietyMm: 0 });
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
  for (const value of Object.values(stressed)) assert.ok(Number.isFinite(value));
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
