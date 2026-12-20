import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue } from '../json-safe.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';

const moduleUrl = new URL(
  '../organs/human-organs/skeletal-muscle/condition.ts',
  import.meta.url,
);

let moduleSequence = 0;

async function importModule(parameters = {}) {
  moduleSequence += 1;
  setWorkerParameterConfig({ parameters });
  return import(`${moduleUrl.href}?case=${moduleSequence}`);
}

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

const FULL_PARAMS = {
  'muscleCondition.trainingLoadHalfTimeMin': 60,
  'muscleCondition.trainingLoadGainPerStimulus': 0.01,
  'muscleCondition.recoveryDebtHalfTimeMin': 120,
  'muscleCondition.recoveryDebtGainPerStimulus': 0.005,
  'muscleCondition.strengthAdaptHalfTimeMin': 60,
  'muscleCondition.strengthGainPerLoad': 0.5,
  'muscleCondition.enduranceAdaptHalfTimeMin': 60,
  'muscleCondition.enduranceGainPerLoad': 0.4,
};

function round(heartbeat, {
  state,
  physicalActivity,
  dt = 60,
} = {}) {
  const writes = [];
  heartbeat({
    read: (partId) => {
      if (partId === 'muscleCondition') return state;
      if (partId === 'physicalActivity') return physicalActivity;
      return undefined;
    },
    dt,
    write: (next) => { writes.push(next); },
  });
  return { written: writes.at(-1), writes };
}

function activity(remainingExerciseMin, intensity, activityKind) {
  return {
    remainingExerciseMin,
    intensity,
    ...(activityKind === undefined ? {} : { activityKind }),
  };
}

test('muscleCondition exports the organ contract and stays at baseline without parameters', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule();
  assert.equal(module.id, 'muscleCondition');
  assert.deepEqual(module.actionTypes, []);
  assert.deepEqual(module.fields, {
    trainingLoad: { unit: '1', mode: 'absolute' },
    recoveryDebt: { unit: '1', mode: 'absolute' },
    strengthIndex: { unit: '1', mode: 'absolute' },
    enduranceIndex: { unit: '1', mode: 'absolute' },
    disuseMin: { unit: 'min', mode: 'absolute' },
  });
  assert.deepEqual(module.initialState, {
    trainingLoad: 0,
    recoveryDebt: 0,
    strengthIndex: 1,
    enduranceIndex: 1,
    disuseMin: null,
  });
  assert.deepEqual(module.reads, {
    fields: [
      { source: 'physicalActivity.remainingExerciseMin', unit: 'min', optionalPart: true, fallback: 0 },
      { source: 'physicalActivity.intensity', unit: '1', optionalPart: true, fallback: 0 },
      { source: 'physicalActivity.activityKind', unit: '-', optionalPart: true, fallback: null },
    ],
  });

  for (const physicalActivity of [
    undefined,
    activity(0, 0, null),
    activity(30, 1, 'resistance'),
    activity(30, 0.8, 'aerobic'),
    activity(30, 0.8, 'mixed'),
    activity(30, 0.8, 'unspecified'),
    activity(30, 0.8, 'sex'),
    activity(30, 0.8),
  ]) {
    assert.deepEqual(
      round(module.heartbeat, { physicalActivity }).written,
      module.initialState,
      'unconfigured dynamics must not create training state',
    );
  }

  const saved = {
    trainingLoad: 0.4,
    recoveryDebt: 0.2,
    strengthIndex: 1.1,
    enduranceIndex: 1.05,
    disuseMin: 15,
  };
  assert.deepEqual(
    round(module.heartbeat, { state: saved, physicalActivity: activity(30, 1, 'resistance') }).written,
    saved,
    'unconfigured dynamics write the saved state back unchanged',
  );
});

test('muscleCondition rejects non-null parameter values outside its hard bounds', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const invalidCases = [
    ['trainingLoadHalfTimeMin zero', { 'muscleCondition.trainingLoadHalfTimeMin': 0 }],
    ['trainingLoadHalfTimeMin negative', { 'muscleCondition.trainingLoadHalfTimeMin': -1 }],
    ['trainingLoadHalfTimeMin NaN', { 'muscleCondition.trainingLoadHalfTimeMin': Number.NaN }],
    ['trainingLoadHalfTimeMin Infinity', { 'muscleCondition.trainingLoadHalfTimeMin': Number.POSITIVE_INFINITY }],
    ['trainingLoadHalfTimeMin string', { 'muscleCondition.trainingLoadHalfTimeMin': '60' }],
    ['trainingLoadGainPerStimulus negative', { 'muscleCondition.trainingLoadGainPerStimulus': -0.01 }],
    ['trainingLoadGainPerStimulus NaN', { 'muscleCondition.trainingLoadGainPerStimulus': Number.NaN }],
    ['recoveryDebtHalfTimeMin zero', { 'muscleCondition.recoveryDebtHalfTimeMin': 0 }],
    ['recoveryDebtGainPerStimulus negative', { 'muscleCondition.recoveryDebtGainPerStimulus': -1 }],
    ['strengthAdaptHalfTimeMin zero', { 'muscleCondition.strengthAdaptHalfTimeMin': 0 }],
    ['strengthGainPerLoad negative', { 'muscleCondition.strengthGainPerLoad': -1 }],
    ['enduranceAdaptHalfTimeMin zero', { 'muscleCondition.enduranceAdaptHalfTimeMin': 0 }],
    ['enduranceGainPerLoad negative', { 'muscleCondition.enduranceGainPerLoad': -1 }],
    ['recoveryDebtAdaptationPenalty negative', { 'muscleCondition.recoveryDebtAdaptationPenalty': -0.01 }],
    ['recoveryDebtAdaptationPenalty above one', { 'muscleCondition.recoveryDebtAdaptationPenalty': 1.01 }],
    ['recoveryDebtAdaptationPenalty NaN', { 'muscleCondition.recoveryDebtAdaptationPenalty': Number.NaN }],
    ['recoveryDebtAdaptationPenalty Infinity', { 'muscleCondition.recoveryDebtAdaptationPenalty': Number.POSITIVE_INFINITY }],
    ['recoveryDebtAdaptationPenalty string', { 'muscleCondition.recoveryDebtAdaptationPenalty': '0.5' }],
  ];
  for (const [label, parameters] of invalidCases) {
    await assert.rejects(() => importModule(parameters), /muscleCondition/, label);
  }
});

test('partial parameter groups leave their field unchanged instead of throwing', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({
    'muscleCondition.trainingLoadHalfTimeMin': 60,
    'muscleCondition.strengthGainPerLoad': 2,
  });
  const saved = {
    trainingLoad: 0.2,
    recoveryDebt: 0.3,
    strengthIndex: 1.2,
    enduranceIndex: 1.4,
    disuseMin: 10,
  };
  assert.deepEqual(
    round(module.heartbeat, {
      state: saved,
      physicalActivity: activity(30, 1, 'resistance'),
    }).written,
    saved,
    'incomplete pairs disable every group and write the saved state back',
  );
});

test('recoveryDebtAdaptationPenalty stays inert when null or zero and lowers adaptation targets when debt is nonzero', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const baselineModule = await importModule(FULL_PARAMS);
  const explicitNullModule = await importModule({
    ...FULL_PARAMS,
    'muscleCondition.recoveryDebtAdaptationPenalty': null,
  });
  const zeroModule = await importModule({
    ...FULL_PARAMS,
    'muscleCondition.recoveryDebtAdaptationPenalty': 0,
  });
  const penaltyModule = await importModule({
    ...FULL_PARAMS,
    'muscleCondition.recoveryDebtAdaptationPenalty': 1,
  });
  const halfPenaltyModule = await importModule({
    ...FULL_PARAMS,
    'muscleCondition.recoveryDebtAdaptationPenalty': 0.5,
  });

  const input = { physicalActivity: activity(30, 1, 'mixed') };
  const baseline = round(baselineModule.heartbeat, input).written;
  assert.deepEqual(round(explicitNullModule.heartbeat, input).written, baseline, 'explicit null matches old formula');
  assert.deepEqual(round(zeroModule.heartbeat, input).written, baseline, 'zero penalty matches old formula');

  const penalized = round(penaltyModule.heartbeat, input).written;
  const halfPenalized = round(halfPenaltyModule.heartbeat, input).written;
  const adaptation = 1 - 2 ** (-1 / 60);
  const expectedDebt = 0.005;
  const expectedLoad = 0.01;
  const expectedEffectiveLoad = expectedLoad * (1 - 1 * expectedDebt);
  const expectedHalfEffectiveLoad = expectedLoad * (1 - 0.5 * expectedDebt);
  assertClose(penalized.trainingLoad, baseline.trainingLoad, 'penalty does not change trainingLoad');
  assertClose(penalized.recoveryDebt, baseline.recoveryDebt, 'penalty does not change recoveryDebt');
  assertClose(
    penalized.strengthIndex,
    1 + 0.5 * expectedEffectiveLoad * adaptation,
    'penalty scales strength target through effectiveLoad',
  );
  assertClose(
    penalized.enduranceIndex,
    1 + 0.4 * expectedEffectiveLoad * adaptation,
    'penalty scales endurance target through effectiveLoad',
  );
  assertClose(
    halfPenalized.strengthIndex,
    1 + 0.5 * expectedHalfEffectiveLoad * adaptation,
    'half penalty uses half the recovery-debt suppression',
  );
  assert.ok(penalized.strengthIndex < halfPenalized.strengthIndex);
  assert.ok(halfPenalized.strengthIndex < baseline.strengthIndex);
  assert.ok(penalized.enduranceIndex < baseline.enduranceIndex);
  assert.equal(penalized.disuseMin, 0);

  // Saved debt above one is normalized to the bounded [0, 1] contract before the penalty.
  const saved = {
    trainingLoad: 0.5,
    recoveryDebt: 1,
    strengthIndex: 1.2,
    enduranceIndex: 1.3,
    disuseMin: 10,
  };
  const savedInput = { state: saved, physicalActivity: activity(30, 1, 'mixed') };
  const nested = round(penaltyModule.heartbeat, savedInput).written;
  const nestedBaseline = round(baselineModule.heartbeat, savedInput).written;
  const nextLoad = Math.min(1, 0.5 * 2 ** (-1 / 60) + 0.01);
  const nextDebt = Math.min(1, 1 * 2 ** (-1 / 120) + 0.005);
  const effective = nextLoad * (1 - nextDebt);
  assertClose(nested.trainingLoad, nextLoad, 'load dynamics unchanged by the penalty');
  assertClose(nested.trainingLoad, nestedBaseline.trainingLoad, 'penalty does not change next trainingLoad');
  assertClose(nested.recoveryDebt, nextDebt, 'penalty does not change next recoveryDebt');
  assertClose(nested.recoveryDebt, nestedBaseline.recoveryDebt, 'debt dynamics match baseline');
  assertClose(
    nested.strengthIndex,
    saved.strengthIndex + ((1 + 0.5 * effective) - saved.strengthIndex) * (1 - 2 ** (-1 / 60)),
    'strength target applies the penalty to the next load and debt',
  );
  assertClose(
    nested.enduranceIndex,
    saved.enduranceIndex + ((1 + 0.4 * effective) - saved.enduranceIndex) * (1 - 2 ** (-1 / 60)),
    'endurance target applies the penalty to the next load and debt',
  );
  assert.ok(nested.strengthIndex < nestedBaseline.strengthIndex);
  assert.ok(nested.enduranceIndex < nestedBaseline.enduranceIndex);
  assert.equal(nested.disuseMin, 0);

  const clampedDebt = round(penaltyModule.heartbeat, {
    state: { ...saved, recoveryDebt: 3 },
    physicalActivity: activity(30, 1, 'mixed'),
  }).written;
  assertClose(clampedDebt.recoveryDebt, nextDebt, 'saved debt above one clamps before penalty');
  assertClose(clampedDebt.strengthIndex, nested.strengthIndex, 'clamped debt equals bounded debt=1');
  assert.ok(Number.isFinite(clampedDebt.strengthIndex) && clampedDebt.strengthIndex >= 0);
  assertJsonValue(clampedDebt);
  assertJsonValue(nested);

  // With no stimulus the penalty cannot manufacture adaptation from an all-default state.
  assert.deepEqual(round(penaltyModule.heartbeat, { physicalActivity: activity(0, 0, null) }).written, {
    trainingLoad: 0,
    recoveryDebt: 0,
    strengthIndex: 1,
    enduranceIndex: 1,
    disuseMin: null,
  });
});

test('resistance stimulus raises training load, recovery debt and strength without touching endurance', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(FULL_PARAMS);

  const first = round(module.heartbeat, {
    physicalActivity: activity(30, 0.8, 'resistance'),
  }).written;
  const stimulus = 1 * 0.8;
  const expectedLoad = FULL_PARAMS['muscleCondition.trainingLoadGainPerStimulus'] * stimulus;
  const expectedDebt = FULL_PARAMS['muscleCondition.recoveryDebtGainPerStimulus'] * stimulus;
  const expectedStrengthTarget = 1 + FULL_PARAMS['muscleCondition.strengthGainPerLoad'] * expectedLoad;
  const strengthAdaptation = 1 - 2 ** (-1 / 60);
  const expectedStrength = 1 + (expectedStrengthTarget - 1) * strengthAdaptation;
  assertClose(first.trainingLoad, expectedLoad, 'training load');
  assertClose(first.recoveryDebt, expectedDebt, 'recovery debt');
  assertClose(first.strengthIndex, expectedStrength, 'strength index');
  assert.equal(first.enduranceIndex, 1);
  assert.equal(first.disuseMin, 0);
  assertJsonValue(first);

  const rest = round(module.heartbeat, { state: first, physicalActivity: activity(0, 0, null) }).written;
  assertClose(rest.trainingLoad, expectedLoad * 2 ** (-1 / 60), 'training load decays with half-time');
  assertClose(rest.recoveryDebt, expectedDebt * 2 ** (-1 / 120), 'recovery debt decays with half-time');
  assertClose(
    rest.strengthIndex,
    1 + (expectedStrength - 1) * 2 ** (-1 / 60),
    'strength decays toward baseline without resistance stimulus',
  );
  assert.equal(rest.enduranceIndex, 1);
  assert.equal(rest.disuseMin, 1, 'rest counts disuse minutes after training');
});

test('aerobic and mixed stimuli drive endurance while unspecified only feeds generic load', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(FULL_PARAMS);

  const aerobic = round(module.heartbeat, {
    physicalActivity: activity(30, 1, 'aerobic'),
  }).written;
  const aerobicLoad = FULL_PARAMS['muscleCondition.trainingLoadGainPerStimulus'];
  const aerobicEnduranceTarget = 1 + FULL_PARAMS['muscleCondition.enduranceGainPerLoad'] * aerobicLoad;
  assertClose(aerobic.trainingLoad, aerobicLoad, 'aerobic training load');
  assert.equal(aerobic.strengthIndex, 1, 'aerobic does not raise strength');
  assertClose(
    aerobic.enduranceIndex,
    1 + (aerobicEnduranceTarget - 1) * (1 - 2 ** (-1 / 60)),
    'aerobic raises endurance',
  );
  assert.equal(aerobic.disuseMin, 0);

  const mixed = round(module.heartbeat, {
    physicalActivity: activity(30, 1, 'mixed'),
  }).written;
  assert.ok(mixed.strengthIndex > 1, 'mixed raises strength');
  assert.ok(mixed.enduranceIndex > 1, 'mixed raises endurance');

  const unspecified = round(module.heartbeat, {
    physicalActivity: activity(30, 1, 'unspecified'),
  }).written;
  assertClose(unspecified.trainingLoad, aerobicLoad, 'unspecified feeds generic training load');
  assert.ok(unspecified.recoveryDebt > 0, 'unspecified feeds recovery debt');
  assert.equal(unspecified.strengthIndex, 1);
  assert.equal(unspecified.enduranceIndex, 1);
  assert.equal(unspecified.disuseMin, 0, 'unspecified counts as structured stimulus for disuse');
});

test('sex, null, legacy missing activityKind and missing physicalActivity never create structured load', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(FULL_PARAMS);
  for (const [label, physicalActivity] of [
    ['sex', activity(30, 1, 'sex')],
    ['null kind', activity(30, 1, null)],
    ['legacy missing kind', activity(30, 1)],
    ['unknown persisted kind', activity(30, 1, 'cardio')],
    ['non-string persisted kind', activity(30, 1, 3)],
    ['missing part', undefined],
    ['zero remaining', activity(0, 1, 'resistance')],
    ['zero intensity', activity(30, 0, 'resistance')],
  ]) {
    assert.deepEqual(
      round(module.heartbeat, { physicalActivity }).written,
      module.initialState,
      label,
    );
  }

  const trained = round(module.heartbeat, {
    physicalActivity: activity(1, 1, 'aerobic'),
  }).written;
  const sexAfter = round(module.heartbeat, {
    state: trained,
    physicalActivity: activity(60, 0.5, 'sex'),
  }).written;
  assertClose(sexAfter.trainingLoad, trained.trainingLoad * 2 ** (-1 / 60), 'sex only decays training load');
  assertClose(
    sexAfter.enduranceIndex,
    1 + (trained.enduranceIndex - 1) * 2 ** (-1 / 60),
    'sex does not sustain endurance',
  );
  assert.equal(sexAfter.disuseMin, 1, 'sex time counts as no structured stimulus');
});

test('active minutes truncate stimulus to remaining activity and dt bounds', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(FULL_PARAMS);

  const partial = round(module.heartbeat, {
    physicalActivity: activity(0.5, 0.8, 'resistance'),
    dt: 60,
  }).written;
  assertClose(
    partial.trainingLoad,
    FULL_PARAMS['muscleCondition.trainingLoadGainPerStimulus'] * 0.5 * 0.8,
    'remaining minutes shorter than dt truncate the stimulus',
  );

  const halfRound = round(module.heartbeat, {
    physicalActivity: activity(30, 0.5, 'resistance'),
    dt: 30,
  }).written;
  assertClose(
    halfRound.trainingLoad,
    FULL_PARAMS['muscleCondition.trainingLoadGainPerStimulus'] * 0.5 * 0.5,
    'dt shorter than remaining activity uses dt minutes',
  );
  const adaptation = 1 - 2 ** (-0.5 / 60);
  const target = 1 + FULL_PARAMS['muscleCondition.strengthGainPerLoad'] * halfRound.trainingLoad;
  assertClose(halfRound.strengthIndex, 1 + (target - 1) * adaptation, 'adaptation uses dt minutes');
  assert.equal(halfRound.disuseMin, 0);
});

test('training load and recovery debt saturate at one and indices stay finite and non-negative', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({
    ...FULL_PARAMS,
    'muscleCondition.trainingLoadGainPerStimulus': 100,
    'muscleCondition.recoveryDebtGainPerStimulus': 100,
    'muscleCondition.strengthGainPerLoad': 100,
    'muscleCondition.enduranceGainPerLoad': 100,
  });
  let state = module.initialState;
  for (let index = 0; index < 5; index += 1) {
    state = round(module.heartbeat, {
      state,
      physicalActivity: activity(60, 1, 'mixed'),
    }).written;
    assert.ok(state.trainingLoad <= 1 && state.trainingLoad >= 0);
    assert.ok(state.recoveryDebt <= 1 && state.recoveryDebt >= 0);
    assert.ok(Number.isFinite(state.strengthIndex) && state.strengthIndex >= 0);
    assert.ok(Number.isFinite(state.enduranceIndex) && state.enduranceIndex >= 0);
    assertJsonValue(state);
  }
  assert.equal(state.trainingLoad, 1);
  assert.equal(state.recoveryDebt, 1);

  // A pre-existing saved value above one is normalized back into the bounded contract.
  const clamped = round(module.heartbeat, {
    state: { trainingLoad: 2, recoveryDebt: 2, strengthIndex: 5, enduranceIndex: 5, disuseMin: 0 },
    physicalActivity: activity(60, 1, 'mixed'),
  }).written;
  assert.equal(clamped.trainingLoad, 1);
  assert.equal(clamped.recoveryDebt, 1);
});

test('corrupted physicalActivity readings throw without writing; malformed saved state falls back', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule(FULL_PARAMS);

  const badReadings = [
    ['non-object', 'running'],
    ['array', []],
    ['missing remainingExerciseMin', { intensity: 0.5, activityKind: 'aerobic' }],
    ['negative remainingExerciseMin', { remainingExerciseMin: -1, intensity: 0.5, activityKind: 'aerobic' }],
    ['NaN remainingExerciseMin', { remainingExerciseMin: Number.NaN, intensity: 0.5, activityKind: 'aerobic' }],
    ['string remainingExerciseMin', { remainingExerciseMin: '30', intensity: 0.5, activityKind: 'aerobic' }],
    ['missing intensity', { remainingExerciseMin: 30, activityKind: 'aerobic' }],
    ['intensity above one', { remainingExerciseMin: 30, intensity: 1.1, activityKind: 'aerobic' }],
    ['negative intensity', { remainingExerciseMin: 30, intensity: -0.1, activityKind: 'aerobic' }],
    ['NaN intensity', { remainingExerciseMin: 30, intensity: Number.NaN, activityKind: 'aerobic' }],
  ];
  for (const [label, physicalActivity] of badReadings) {
    const writes = [];
    assert.throws(
      () => module.heartbeat({
        read: (partId) => (partId === 'physicalActivity' ? physicalActivity : undefined),
        dt: 60,
        write: (next) => { writes.push(next); },
      }),
      /muscleCondition/,
      label,
    );
    assert.equal(writes.length, 0, `${label}: must not write`);
  }

  // Persisted unknown or non-string activityKind is normalized to null instead of throwing.
  for (const kind of ['cardio', 3, true]) {
    const output = round(module.heartbeat, {
      physicalActivity: { remainingExerciseMin: 30, intensity: 1, activityKind: kind },
    }).written;
    assert.deepEqual(output, module.initialState, `unknown kind ${String(kind)} must be treated as null`);
  }

  const recovered = round(module.heartbeat, {
    state: {
      trainingLoad: 'bad',
      recoveryDebt: null,
      strengthIndex: -2,
      enduranceIndex: undefined,
      disuseMin: -5,
    },
    physicalActivity: activity(0, 0, null),
  }).written;
  assert.equal(recovered.trainingLoad, 0);
  assert.equal(recovered.recoveryDebt, 0);
  assertClose(
    recovered.strengthIndex,
    1 - 2 ** (-1 / 60),
    'invalid negative strengthIndex falls back to zero then relaxes toward baseline',
  );
  assert.equal(recovered.enduranceIndex, 1);
  assert.equal(recovered.disuseMin, null);
});
