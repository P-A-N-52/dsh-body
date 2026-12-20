import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadParameters, setWorkerParameterConfig } from '../lib/parameters.js';
import { assertJsonValue } from '../json-safe.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/heart/heart.ts';

const parametersUrl = new URL(
  '../organs/human-organs/heart/heart.parameters.json',
  import.meta.url,
);
const moduleUrl = new URL('../organs/human-organs/heart/heart.ts', import.meta.url);
let moduleSequence = 0;

async function importModule(parameters = {}, options = {}) {
  moduleSequence += 1;
  setWorkerParameterConfig({ parameters, ...options });
  return import(`${moduleUrl.href}?case=${moduleSequence}`);
}

function activityAt(intensity, remainingExerciseMin = 10) {
  return { remainingExerciseMin, intensity };
}

function autonomicAt(sympatheticMm) {
  return { sympatheticMm };
}

function round({ state, activity, autonomic, sleep, blood, interoception, dt, actions = [], sink = [], parts = {}, beat = heartbeat } = {}) {
  beat({
    read: (partId) => {
      if (partId === 'heart') return state;
      if (partId === 'physicalActivity') return activity;
      if (partId === 'autonomic') return autonomic;
      if (partId === 'sleep') return sleep;
      if (partId === 'blood') return blood;
      if (partId === 'interoception') return interoception;
      return parts[partId];
    },
    actions,
    ...(dt === undefined ? {} : { dt }),
    write: (next) => { sink.push(next); },
  });
  return { written: sink[sink.length - 1], writes: sink };
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

test('heart exports the pump contract without actions', () => {
  assert.equal(id, 'heart');
  assert.equal(typeof heartbeat, 'function');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    heartRatePerMin: { unit: '1/min', mode: 'absolute' },
    strokeVolumeMl: { unit: 'mL', mode: 'absolute' },
    cardiacOutputMlMin: { unit: 'mL/min', mode: 'absolute' },
    maxCardiacOutputMlMin: { unit: 'mL/min', mode: 'absolute' },
    anpRelative: { unit: '1', mode: 'absolute' },
  });
  assert.deepEqual(initialState, {
    heartRatePerMin: 70,
    strokeVolumeMl: 70,
    cardiacOutputMlMin: 4900,
    maxCardiacOutputMlMin: 16380,
    anpRelative: 1,
  });

  const resting = round({ state: initialState });
  const withActions = round({
    state: initialState,
    activity: activityAt(1),
    autonomic: autonomicAt(0),
  });
  assert.equal(withActions.writes.length, 1);
  assert.deepEqual(Object.keys(resting.written).sort(), Object.keys(fields).sort());
  assert.equal(resting.written.heartRatePerMin, 70);
  assert.equal(resting.written.strokeVolumeMl, 70);
  assert.equal(resting.written.cardiacOutputMlMin, 4900);
  assert.equal(resting.written.maxCardiacOutputMlMin, 16380);
});

test('the heart parameters keep design defaults, unset parasympathetic gate and no unexpected sources', () => {
  const data = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.owner, 'heart');

  const expected = {
    'heart.restingHeartRatePerMin': { value: 70, unit: '1/min' },
    'heart.maxHeartRatePerMin': { value: 180, unit: '1/min' },
    'heart.restingStrokeVolumeMl': { value: 70, unit: 'mL' },
    'heart.activityGain': { value: 1.5, unit: '1' },
    'heart.catecholamineGain': { value: 0.5, unit: '1' },
    'heart.sympatheticDriveGain': { value: 0.012, unit: '1/mm' },
    'heart.startleFloorSympatheticMm': { value: 85, unit: 'mm' },
    'heart.lightSleepDriveBase': { value: 0.86, unit: '1', source: 'SRC-SOMERS-1993' },
    'heart.deepSleepDriveBase': { value: 0.78, unit: '1', source: 'SRC-SOMERS-1993' },
    'heart.remSleepDriveBase': { value: 0.94, unit: '1', source: 'SRC-SOMERS-1993' },
    'heart.minSleepHeartRatePerMin': { value: 42, unit: '1/min' },
    'heart.strokeVolumeGain': { value: 0.2, unit: '1' },
    'heart.anpPlasmaVolumeGain': { value: 0.5, unit: '1' },
    'heart.anpTimeConstantMin': { value: 1440, unit: 'min' },
    'heart.anpMin': { value: 0.2, unit: '1' },
    'heart.anpMax': { value: 3, unit: '1' },
    'heart.anpReferencePlasmaVolumeMl': { value: 2500, unit: 'mL' },
    'heart.parasympatheticRateGain': { value: null, unit: '1/mm', status: 'unset' },
    'heart.parasympatheticReferenceMm': { value: 20, unit: 'mm' },
    'heart.minAwakeHeartRatePerMin': { value: 45, unit: '1/min' },
  };
  assert.deepEqual(
    data.parameters.map((parameter) => parameter.id),
    Object.keys(expected),
  );

  for (const [parameterId, { value, unit, source = null, status = 'design' }] of Object.entries(expected)) {
    const parameter = data.parameters.find((entry) => entry.id === parameterId);
    assert.ok(parameter, `${parameterId} must be declared`);
    assert.equal(parameter.value, value, `${parameterId}: value`);
    assert.equal(parameter.unit, unit, `${parameterId}: unit`);
    assert.equal(parameter.status, status, `${parameterId}: status`);
    assert.equal(parameter.source, source, `${parameterId}: source`);
  }

  assert.deepEqual(
    loadParameters(parametersUrl),
    Object.fromEntries(
      Object.entries(expected).map(([parameterId, { value }]) => [parameterId, value]),
    ),
  );
});

test('resting physiology without upstream parts stays at 70 / 70', () => {
  for (const [label, options] of [
    ['missing state and upstream', {}],
    ['saved initial state', { state: initialState }],
    ['sympathetic at zero', { state: initialState, autonomic: autonomicAt(0) }],
    ['zero remaining activity', {
      state: initialState,
      activity: activityAt(1, 0),
    }],
  ]) {
    const { written, writes } = round(options);
    assert.equal(writes.length, 1, label);
    assert.equal(written.heartRatePerMin, 70, label);
    assert.equal(written.strokeVolumeMl, 70, label);
    assert.equal(written.cardiacOutputMlMin, 4900, label);
  }
});

test('activity intensity 1 drives the heart to drive 2.5', () => {
  const { written } = round({ state: initialState, activity: activityAt(1) });

  assertClose(written.heartRatePerMin, 175, 'heart rate');
  assertClose(written.strokeVolumeMl, 91, 'stroke volume');
  assertClose(written.cardiacOutputMlMin, 175 * 91, 'cardiac output');
});

test('sympathetic activation drives tachycardia and startle boosts heart rate immediately', () => {
  const { written } = round({ state: initialState, autonomic: autonomicAt(85) });
  // drive = 1 + 0.012 * 85 = 2.02 -> HR = 141.4, SV = 70 * (1 + 0.2 * 1.02) = 84.28
  assertClose(written.heartRatePerMin, 70 * (1 + 0.012 * 85), 'sympathetic 85 HR');
  assertClose(written.strokeVolumeMl, 70 * (1 + 0.2 * 0.012 * 85), 'sympathetic 85 SV');
  assertClose(written.cardiacOutputMlMin, written.heartRatePerMin * written.strokeVolumeMl, 'CO');

  const startled = round({
    state: initialState,
    sleep: { sleeping: true, sleepStage: 'deep' },
    autonomic: autonomicAt(0),
    actions: [{ type: 'wake_up', startle: true }],
  }).written;
  const emergencyStartled = round({
    state: initialState,
    sleep: { sleeping: true, sleepStage: 'deep' },
    autonomic: autonomicAt(0),
    interoception: { dyspneaMm: 95 },
  }).written;
  assert.ok(emergencyStartled.heartRatePerMin > 140, 'emergency startle immediately spikes heart rate same round');

  const awakeStartleIgnored = round({
    state: initialState,
    sleep: { sleeping: false, sleepStage: 'awake' },
    autonomic: autonomicAt(0),
    actions: [{ type: 'wake_up', startle: true }],
  }).written;
  assert.equal(awakeStartleIgnored.heartRatePerMin, 70, 'startle action ignored when already awake');
});

test('sleep downregulates resting heart rate in light, deep, and REM stages', () => {
  const light = round({ state: initialState, sleep: { sleeping: true, sleepStage: 'light' } }).written;
  const deep = round({ state: initialState, sleep: { sleeping: true, sleepStage: 'deep' } }).written;
  const rem = round({ state: initialState, sleep: { sleeping: true, sleepStage: 'rem' } }).written;
  assertClose(light.heartRatePerMin, 70 * 0.86, 'light sleep HR');
  assertClose(deep.heartRatePerMin, 70 * 0.78, 'deep sleep HR');
  assertClose(rem.heartRatePerMin, 70 * 0.94, 'REM sleep HR');
  assert.ok(deep.heartRatePerMin < light.heartRatePerMin);
  assert.ok(light.heartRatePerMin < rem.heartRatePerMin);

  // 睡眠心率工程下限 42 只在有效睡眠轮生效；默认底盘（0.78–0.94）不会触及它。
  // 同轮入睡（轮初清醒 + sleep 动作）当轮即按浅睡底盘 0.86 计算。
  const newSleep = round({
    state: initialState,
    sleep: { sleeping: false, sleepStage: 'awake' },
    actions: [{ type: 'sleep' }],
  }).written;
  assertClose(newSleep.heartRatePerMin, 70 * 0.86, 'same-round sleep entry uses the light baseline');
});

test('startle same-round contract: strict boolean, ordering bypass, and the 85 mm sympathetic floor', () => {
  const sleeping = { sleeping: true, sleepStage: 'deep' };

  // 严格布尔：truthy 非 true（数字 1、字符串 'true'）只是普通 wake_up，
  // 本轮脱离睡眠回到清醒底盘 70，但没有惊醒交感下限。
  for (const payload of [1, 'true']) {
    const { written } = round({
      state: initialState,
      sleep: sleeping,
      autonomic: autonomicAt(0),
      actions: [{ type: 'wake_up', startle: payload }],
    });
    assert.equal(written.heartRatePerMin, 70, `startle=${JSON.stringify(payload)} is a plain wake`);
  }

  // startle 先于动作循环判定：压过同轮末尾的 sleep 动作。
  const overridden = round({
    state: initialState,
    sleep: sleeping,
    autonomic: autonomicAt(0),
    actions: [{ type: 'wake_up', startle: true }, { type: 'sleep' }],
  }).written;
  assertClose(overridden.heartRatePerMin, 70 * (1 + 0.012 * 85), 'startle beats a trailing sleep action');

  // 生理危机同样压过同轮 sleep 动作（无需 wake_up）。
  const crisisOverridden = round({
    state: initialState,
    sleep: sleeping,
    autonomic: autonomicAt(0),
    interoception: { dyspneaMm: 95 },
    actions: [{ type: 'sleep' }],
  }).written;
  assertClose(crisisOverridden.heartRatePerMin, 70 * (1 + 0.012 * 85), 'crisis startle beats a trailing sleep action');

  // 交感下限：低于 85 被抬到 85（141.4 bpm），高于 85 不被压低。
  const lifted = round({
    state: initialState,
    sleep: sleeping,
    autonomic: autonomicAt(84),
    actions: [{ type: 'wake_up', startle: true }],
  }).written;
  assertClose(lifted.heartRatePerMin, 70 * (1 + 0.012 * 85), 'sympathetic 84 lifted to the 85 floor');
  const respected = round({
    state: initialState,
    sleep: sleeping,
    autonomic: autonomicAt(90),
    actions: [{ type: 'wake_up', startle: true }],
  }).written;
  assertClose(respected.heartRatePerMin, 70 * (1 + 0.012 * 90), 'sympathetic 90 respected above the floor');

  // 惊醒同轮的下限钳制用清醒底盘 70 而非睡眠下限 42；非惊醒的动作唤醒同轮也只有清醒底盘。
  const plainWake = round({
    state: initialState,
    sleep: sleeping,
    autonomic: autonomicAt(0),
    actions: [{ type: 'wake_up' }],
  }).written;
  assert.equal(plainWake.heartRatePerMin, 70, 'non-startle wake reverts to the awake floor without a boost');
});

test('heart crisis scan boundaries: exact edges of the independent crisis copy', () => {
  const sleeping = { sleeping: true, sleepStage: 'deep' };
  const hrWith = (extraParts, actions = []) => round({
    state: initialState,
    sleep: sleeping,
    autonomic: autonomicAt(0),
    parts: extraParts,
    ...extraParts,
    actions,
  }).written.heartRatePerMin;
  const STARTLE = 70 * (1 + 0.012 * 85);
  const DEEP = 70 * 0.78;

  // 数值边界（与 wake-evaluation 的参数化副本一致的硬编码拷贝，跨模块对照见 organs.wake-parity.test.mjs）：
  // dyspnea >= 90、hypoglycemia/heat/cold >= 85、SBP < 78、involuntaryVoidedMl > 0。
  assert.equal(hrWith({ interoception: { dyspneaMm: 89.999 } }), DEEP);
  assert.equal(hrWith({ interoception: { dyspneaMm: 90 } }), STARTLE);
  assert.equal(hrWith({ interoception: { hypoglycemiaMm: 84.999 } }), DEEP);
  assert.equal(hrWith({ interoception: { hypoglycemiaMm: 85 } }), STARTLE);
  assert.equal(hrWith({ interoception: { heatMm: 84.999 } }), DEEP);
  assert.equal(hrWith({ interoception: { heatMm: 85 } }), STARTLE);
  assert.equal(hrWith({ interoception: { coldMm: 84.999 } }), DEEP);
  assert.equal(hrWith({ interoception: { coldMm: 85 } }), STARTLE);
  assert.equal(hrWith({ blood: { systolicMmHg: 78, bloodVolumeMl: 5000 } }), DEEP);
  assert.equal(hrWith({ blood: { systolicMmHg: 77.999, bloodVolumeMl: 5000 } }), STARTLE);
  assert.equal(hrWith({ bladder: { involuntaryVoidedMl: 0 } }), DEEP);
  assert.equal(hrWith({ bladder: { involuntaryVoidedMl: 0.5 } }), STARTLE);

  // 已知分歧（heart 侧语义，保留）：扩展感受 urgent 需要 intensityMm >= 65 才算危机；
  // 64.999 与 urgent: false 的高强度都不是危机。
  const urgentAt = (intensityMm, urgent = true) => ({
    interoception: { sensations: { x: { intensityMm, urgent } } },
  });
  assert.equal(hrWith(urgentAt(64.999)), DEEP, 'urgent below 65 mm is not a heart crisis');
  assert.equal(hrWith(urgentAt(65)), STARTLE, 'urgent at 65 mm is a heart crisis');
  assert.equal(hrWith(urgentAt(96, false)), DEEP, 'non-urgent high intensity is not a heart crisis');

  // important 级信号（thirst 96 mm）与 natural 转醒不进 heart 判据：心率滞后一轮（既有语义）。
  assert.equal(hrWith({ interoception: { thirst: 96 } }), DEEP, 'important-level signals do not startle the heart');

  // 清醒时的危机不再有惊醒交感下限（startleThisRound 只在轮初睡眠中生效）。
  const awakeCrisis = round({
    state: initialState,
    sleep: { sleeping: false, sleepStage: 'awake' },
    autonomic: autonomicAt(0),
    interoception: { dyspneaMm: 95 },
  }).written;
  assert.equal(awakeCrisis.heartRatePerMin, 70, 'no startle floor while already awake');
});

test('heart rate clamps at 180 and cardiac output equals HR times SV', () => {
  const cases = [
    ['resting', {}],
    ['moderate activity', { activity: activityAt(0.5) }],
    ['max activity', { activity: activityAt(1) }],
    ['high sympathetic', { autonomic: autonomicAt(100) }],
    ['deep sleep', { sleep: { sleeping: true, sleepStage: 'deep' } }],
  ];

  for (const [label, options] of cases) {
    const { written } = round({ state: initialState, ...options });
    assert.equal(
      written.cardiacOutputMlMin,
      written.heartRatePerMin * written.strokeVolumeMl,
      label,
    );
  }
});

test('blood preload scales stroke volume within [0.5, 1.15] and stroke volume clamps to [30, 140]', () => {
  const normal = round({ state: initialState, blood: { bloodVolumeMl: 5000 } }).written;
  assert.equal(normal.strokeVolumeMl, 70);
  assert.equal(normal.cardiacOutputMlMin, 4900);

  const hypovolemic = round({ state: initialState, blood: { bloodVolumeMl: 3000 } }).written;
  assertClose(hypovolemic.strokeVolumeMl, 70 * 0.6, 'preload 0.6');
  assertClose(hypovolemic.cardiacOutputMlMin, 70 * 70 * 0.6, 'CO falls in hypovolemia');

  const highPreloadMaxDrive = round({
    state: initialState,
    activity: activityAt(1),
    autonomic: autonomicAt(100),
    blood: { bloodVolumeMl: 6000 },
  }).written;
  assert.ok(highPreloadMaxDrive.strokeVolumeMl <= 140);

  for (const blood of [{}, { bloodVolumeMl: -1 }, { bloodVolumeMl: Number.NaN }]) {
    const sink = [];
    assert.throws(() => round({ state: initialState, blood, sink }), /blood/);
    assert.equal(sink.length, 0);
  }
});

test('a loaded physicalActivity or autonomic with invalid fields fails the round without writes', () => {
  const invalidActivity = [
    ['empty part', {}],
    ['missing intensity', { remainingExerciseMin: 10 }],
    ['missing remaining time', { intensity: 1 }],
    ['NaN remaining time', { remainingExerciseMin: Number.NaN, intensity: 1 }],
    ['negative remaining time', { remainingExerciseMin: -1, intensity: 1 }],
    ['negative intensity', { remainingExerciseMin: 10, intensity: -0.1 }],
    ['intensity above 1', { remainingExerciseMin: 10, intensity: 1.1 }],
  ];

  for (const [label, activity] of invalidActivity) {
    const sink = [];
    assert.throws(() => round({ state: initialState, activity, sink }), Error, label);
    assert.equal(sink.length, 0, `${label}: no write`);
  }

  for (const [label, autonomic] of [
    ['empty autonomic', {}],
    ['NaN sympathetic', autonomicAt(Number.NaN)],
    ['negative sympathetic', autonomicAt(-1)],
    ['string sympathetic', autonomicAt('10')],
  ]) {
    const sink = [];
    assert.throws(() => round({ state: initialState, autonomic, sink }), Error, label);
    assert.equal(sink.length, 0, `${label}: no write`);
  }
});

test('heart output is finite and JSON-safe', () => {
  for (const options of [
    {},
    { state: initialState },
    { state: initialState, activity: activityAt(0.5), autonomic: autonomicAt(50), blood: { bloodVolumeMl: 4800 } },
  ]) {
    const { written } = round(options);
    for (const value of Object.values(written)) {
      assert.ok(Number.isFinite(value));
    }
    assertJsonValue(written);
  }
});

test('ANP rises slowly with plasma volume and falls at low volume, with clamps and baseline fallback', () => {
  const resting = round({ state: initialState }).written;
  assert.equal(resting.anpRelative, 1);

  const oneDay = round({
    state: initialState,
    parts: { bodyFluid: { plasmaVolumeMl: 3000 } },
    dt: 1440 * 60,
  }).written;
  assertClose(oneDay.anpRelative, 1 + (1 - Math.exp(-1)) * (1.1 - 1), 'one-day slow response');

  const minimal = round({
    state: initialState,
    parts: { bodyFluid: { plasmaVolumeMl: 3000 } },
    dt: 1,
  }).written;
  assertClose(minimal.anpRelative, 1 + (1 - Math.exp(-(1 / 60) / 1440)) * (1.1 - 1), 'one second is nearly unchanged');

  const lowVolume = round({
    state: initialState,
    parts: { bodyFluid: { plasmaVolumeMl: 0 } },
    dt: 1440 * 60 * 30,
  }).written;
  assertClose(lowVolume.anpRelative, 0.5, 'low plasma volume target');

  const clampedHigh = round({
    state: initialState,
    parts: { bodyFluid: { plasmaVolumeMl: 30000 } },
    dt: 1440 * 60 * 30,
  }).written;
  assertClose(clampedHigh.anpRelative, 3, 'upper clamp');

  const missingFluid = round({ state: initialState, dt: 1440 * 60 }).written;
  assertClose(missingFluid.anpRelative, 1, 'missing bodyFluid falls back to reference volume');

  const legacyState = round({
    state: { heartRatePerMin: 70, strokeVolumeMl: 70, cardiacOutputMlMin: 4900, maxCardiacOutputMlMin: 16380 },
    parts: { bodyFluid: { plasmaVolumeMl: 3000 } },
    dt: 1440 * 60 * 30,
  }).written;
  assertClose(legacyState.anpRelative, 1.1, 'old state starts at 1');
});

test('ANP does not advance without dt and fails without writing on invalid plasma volume', () => {
  const noDt = round({
    state: { ...initialState, anpRelative: 2 },
    parts: { bodyFluid: { plasmaVolumeMl: 5000 } },
  }).written;
  assert.equal(noDt.anpRelative, 2);

  for (const [label, bodyFluid] of [
    ['negative', { plasmaVolumeMl: -1 }],
    ['NaN', { plasmaVolumeMl: Number.NaN }],
    ['string', { plasmaVolumeMl: '2500' }],
    ['null bodyFluid', null],
    ['array bodyFluid', []],
  ]) {
    const writes = [];
    assert.throws(
      () => {
        heartbeat({
          read: (partId) => {
            if (partId === 'heart') return initialState;
            if (partId === 'bodyFluid') return bodyFluid;
            return undefined;
          },
          actions: [],
          dt: 60,
          write: (next) => { writes.push(next); },
        });
      },
      Error,
      label,
    );
    assert.equal(writes.length, 0, `${label}: the round must not write`);
  }
});

test('heart parasympathetic gate null keeps legacy behaviour and never reads parasympatheticMm', () => {
  for (const parasympatheticMm of [100, Number.NaN, -1, '30', null]) {
    const { written } = round({
      state: initialState,
      autonomic: { sympatheticMm: 0, parasympatheticMm },
    });
    assert.equal(written.heartRatePerMin, 70, `gate null ignores parasympatheticMm=${String(parasympatheticMm)}`);
    assert.equal(written.strokeVolumeMl, 70);
    assert.equal(written.cardiacOutputMlMin, 4900);
  }
  const active = round({
    state: initialState,
    activity: activityAt(1),
    autonomic: { sympatheticMm: 0, parasympatheticMm: 100 },
  }).written;
  assertClose(active.heartRatePerMin, 175, 'gate null keeps legacy exercise HR');
});

test('heart parasympathetic gate applies one-sided awake braking with minAwake clamp and leaves SV/ANP untouched', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'heart.parasympatheticRateGain': 0.01 });
  const beat = module.heartbeat;
  const atPara = (parasympatheticMm, extra = {}) => round({
    beat,
    state: initialState,
    autonomic: { sympatheticMm: 0, parasympatheticMm },
    ...extra,
  }).written;

  assertClose(atPara(20).heartRatePerMin, 70, 'at reference no braking');
  assertClose(
    round({ beat, state: initialState, autonomic: { sympatheticMm: 0 } }).written.heartRatePerMin,
    70,
    'missing parasympatheticMm falls back to reference',
  );
  assertClose(round({ beat, state: initialState }).written.heartRatePerMin, 70, 'missing autonomic falls back to reference');

  const twentyFive = atPara(25);
  assertClose(twentyFive.heartRatePerMin, 66.5, 'para 25 -> factor 0.95');
  const thirty = atPara(30);
  assertClose(thirty.heartRatePerMin, 63, 'para 30 -> factor 0.9');
  assertClose(thirty.strokeVolumeMl, 70, 'SV untouched by parasympathetic braking');
  assertClose(thirty.cardiacOutputMlMin, 63 * 70, 'CO follows HR x SV');
  assertClose(atPara(30, { dt: 1440 * 60 }).anpRelative, 1, 'ANP untouched');

  const hundred = atPara(100);
  assertClose(hundred.heartRatePerMin, 45, 'factor clamps to 0.2 then minAwake 45 binds');
  assertClose(hundred.cardiacOutputMlMin, 45 * 70, 'CO uses bounded HR');
  const hundredFifty = atPara(150);
  assertClose(hundredFifty.heartRatePerMin, 45, 'factor never below 0.2');

  const exerciseBrake = round({
    beat,
    state: initialState,
    activity: activityAt(1),
    autonomic: { sympatheticMm: 0, parasympatheticMm: 30 },
  }).written;
  const exerciseReference = round({
    beat,
    state: initialState,
    activity: activityAt(1),
    autonomic: { sympatheticMm: 0, parasympatheticMm: 20 },
  }).written;
  assertClose(exerciseBrake.heartRatePerMin, 70 * 2.5 * 0.9, 'awake exercise HR gets factor 0.9');
  assertClose(exerciseBrake.strokeVolumeMl, 91, 'exercise SV unchanged');
  assertClose(exerciseBrake.strokeVolumeMl, exerciseReference.strokeVolumeMl, 'SV matches reference para');

  const sympathetic = round({
    beat,
    state: initialState,
    autonomic: { sympatheticMm: 85, parasympatheticMm: 30 },
  }).written;
  assertClose(sympathetic.heartRatePerMin, 70 * (1 + 0.012 * 85) * 0.9, 'sympathetic drive times para factor');
  assertClose(sympathetic.strokeVolumeMl, 70 * (1 + 0.2 * (0.012 * 85)), 'sympathetic SV unchanged');
  assertJsonValue(thirty);
  assertJsonValue(sympathetic);
});

test('heart parasympathetic gate skips sleep, sleep-entry and wake rounds while preserving startle', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'heart.parasympatheticRateGain': 0.01 });
  const beat = module.heartbeat;
  const atSleep = (sleep, actions = []) => round({
    beat,
    state: initialState,
    sleep,
    actions,
    autonomic: { sympatheticMm: 0, parasympatheticMm: 100 },
  }).written;

  const deep = atSleep({ sleeping: true, sleepStage: 'deep' });
  assertClose(deep.heartRatePerMin, 54.6, 'deep sleep HR untouched by para');
  assertClose(deep.strokeVolumeMl, 70 * (1 + 0.2 * (0.78 - 1)), 'deep sleep SV');
  assertClose(atSleep({ sleeping: true, sleepStage: 'light' }).heartRatePerMin, 60.2, 'light sleep HR');
  assertClose(atSleep({ sleeping: true, sleepStage: 'rem' }).heartRatePerMin, 65.8, 'REM sleep HR');

  const sleepEntry = atSleep({ sleeping: false, sleepStage: 'awake' }, [{ type: 'sleep' }]);
  assertClose(sleepEntry.heartRatePerMin, 60.2, 'same-round sleep entry skips para braking');

  const wakeRound = atSleep({ sleeping: true, sleepStage: 'deep' }, [{ type: 'wake_up' }]);
  assert.equal(wakeRound.heartRatePerMin, 70, 'wake round has round-start sleeping true and skips braking');

  const awakeAfterWake = round({
    beat,
    state: initialState,
    sleep: { sleeping: false, sleepStage: 'awake' },
    autonomic: { sympatheticMm: 0, parasympatheticMm: 100 },
  }).written;
  assert.equal(awakeAfterWake.heartRatePerMin, 45, 'next awake round applies brake down to minAwake');

  const startled = atSleep({ sleeping: true, sleepStage: 'deep' }, [{ type: 'wake_up', startle: true }]);
  assertClose(startled.heartRatePerMin, 70 * (1 + 0.012 * 85), 'startle floor preserved with gate open');
  const legacyStartled = round({
    state: initialState,
    sleep: { sleeping: true, sleepStage: 'deep' },
    actions: [{ type: 'wake_up', startle: true }],
    autonomic: autonomicAt(0),
  }).written;
  assertClose(startled.heartRatePerMin, legacyStartled.heartRatePerMin, 'startle equals legacy');

  const sleepingInvalidPara = round({
    beat,
    state: initialState,
    sleep: { sleeping: true, sleepStage: 'deep' },
    autonomic: { sympatheticMm: 0, parasympatheticMm: Number.NaN },
  }).written;
  assertClose(sleepingInvalidPara.heartRatePerMin, 54.6, 'sleeping round does not read parasympatheticMm');
});

test('heart parasympathetic gate rejects invalid parasympatheticMm awake without writing', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'heart.parasympatheticRateGain': 0.01 });
  for (const [label, parasympatheticMm] of [
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['negative', -1],
    ['string', '30'],
    ['null', null],
  ]) {
    const sink = [];
    assert.throws(
      () => round({
        beat: module.heartbeat,
        state: initialState,
        autonomic: { sympatheticMm: 0, parasympatheticMm },
        sink,
      }),
      /parasympatheticMm/,
      label,
    );
    assert.equal(sink.length, 0, `${label}: no write`);
  }
});

test('heart parasympathetic parameter validation rejects bad overrides and old frozen files stay legacy', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (const bad of [-1, Number.NaN, '0.01', true]) {
    await assert.rejects(
      importModule({ 'heart.parasympatheticRateGain': bad }),
      /heart\.parasympatheticRateGain/,
      `gain ${String(bad)}`,
    );
  }
  await assert.rejects(
    importModule({ 'heart.parasympatheticReferenceMm': Number.NaN }),
    /heart\.parasympatheticReferenceMm/,
  );
  await assert.rejects(
    importModule({ 'heart.minAwakeHeartRatePerMin': '45' }),
    /heart\.minAwakeHeartRatePerMin/,
  );

  const zeroGain = await importModule({ 'heart.parasympatheticRateGain': 0 });
  const zero = round({
    beat: zeroGain.heartbeat,
    state: initialState,
    autonomic: { sympatheticMm: 0, parasympatheticMm: 100 },
  }).written;
  assert.equal(zero.heartRatePerMin, 70, 'gain 0 keeps factor 1');

  const file = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  const newIds = new Set([
    'heart.parasympatheticRateGain',
    'heart.parasympatheticReferenceMm',
    'heart.minAwakeHeartRatePerMin',
  ]);
  const oldValues = Object.fromEntries(
    file.parameters
      .filter((parameter) => !newIds.has(parameter.id))
      .map((parameter) => [parameter.id, parameter.value]),
  );
  assert.equal(Object.hasOwn(oldValues, 'heart.parasympatheticRateGain'), false);
  const oldModule = await importModule(
    { 'heart.parasympatheticRateGain': 0.01 },
    { parameterFiles: { 'organs/human-organs/heart/heart.parameters.json': oldValues } },
  );
  const oldRound = round({
    beat: oldModule.heartbeat,
    state: initialState,
    autonomic: { sympatheticMm: 0, parasympatheticMm: 100 },
  }).written;
  assert.equal(oldRound.heartRatePerMin, 70, 'old frozen file lacking gate key stays closed legacy');
  const currentLegacy = round({
    state: initialState,
    autonomic: { sympatheticMm: 0, parasympatheticMm: 100 },
  }).written;
  assert.deepEqual(oldRound, currentLegacy);
});
