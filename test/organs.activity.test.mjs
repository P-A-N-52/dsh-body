import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue } from '../json-safe.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/skeletal-muscle/activity.ts';

function round({ state, actions = [], dt = 60, simulatedSeconds = 60 } = {}) {
  const writes = [];
  heartbeat({
    read: (partId) => (partId === 'physicalActivity' ? state : undefined),
    actions,
    dt,
    simulatedSeconds,
    write: (next) => { writes.push(next); },
  });
  return { written: writes[writes.length - 1], writes };
}

function exercise(intensity, durationMin, exerciseKind) {
  return {
    type: 'exercise',
    intensity,
    durationMin,
    ...(exerciseKind === undefined ? {} : { exerciseKind }),
  };
}

function sex(intensity, durationMin) {
  return { type: 'sex', intensity, durationMin };
}

test('physicalActivity exports the activity module contract', () => {
  assert.equal(id, 'physicalActivity');
  assert.deepEqual(actionTypes, ['exercise', 'sex', 'stop_exercise']);
  assert.deepEqual(fields, {
    remainingExerciseMin: { unit: 'min', mode: 'absolute' },
    intensity: { unit: '1', mode: 'absolute' },
    activityKind: { unit: '-', mode: 'absolute' },
  });
  assert.deepEqual(initialState, { remainingExerciseMin: 0, intensity: 0, activityKind: null });
  assert.deepEqual(round().written, { remainingExerciseMin: 0, intensity: 0, activityKind: null });
});

test('a saved activity loses io.dt minutes and keeps its intensity and kind', () => {
  const state = { remainingExerciseMin: 10, intensity: 0.5, activityKind: 'aerobic' };
  const cases = [
    { label: 'one minute', dt: 60, simulatedSeconds: 60, expected: { remainingExerciseMin: 9, intensity: 0.5, activityKind: 'aerobic' } },
    { label: 'two minutes', dt: 120, simulatedSeconds: 60, expected: { remainingExerciseMin: 8, intensity: 0.5, activityKind: 'aerobic' } },
    { label: 'ninety seconds', dt: 90, simulatedSeconds: 60, expected: { remainingExerciseMin: 8.5, intensity: 0.5, activityKind: 'aerobic' } },
    { label: 'later simulated clock', dt: 60, simulatedSeconds: 6000, expected: { remainingExerciseMin: 9, intensity: 0.5, activityKind: 'aerobic' } },
  ];

  for (const { label, dt, simulatedSeconds, expected } of cases) {
    assert.deepEqual(round({ state, dt, simulatedSeconds }).written, expected, label);
  }
});

test('remaining exercise reaches zero exactly and clears intensity and activityKind', () => {
  const cases = [
    { state: { remainingExerciseMin: 1, intensity: 0.5, activityKind: 'aerobic' }, dt: 60 },
    { state: { remainingExerciseMin: 0.25, intensity: 0.5, activityKind: 'resistance' }, dt: 60 },
    { state: { remainingExerciseMin: 0, intensity: 0, activityKind: null }, dt: 60 },
  ];

  for (const { state, dt } of cases) {
    assert.deepEqual(
      round({ state, dt }).written,
      { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    );
  }

  let state = { remainingExerciseMin: 2, intensity: 0.7, activityKind: 'mixed' };
  state = round({ state }).written;
  assert.deepEqual(state, { remainingExerciseMin: 1, intensity: 0.7, activityKind: 'mixed' });
  state = round({ state }).written;
  assert.deepEqual(state, { remainingExerciseMin: 0, intensity: 0, activityKind: null });
  state = round({ state }).written;
  assert.deepEqual(state, { remainingExerciseMin: 0, intensity: 0, activityKind: null });
});

test('a valid exercise replaces the remaining activity and the last valid action wins', () => {
  const state = { remainingExerciseMin: 5, intensity: 0.5, activityKind: 'aerobic' };
  const cases = [
    {
      label: 'replace instead of adding; missing exerciseKind stores unspecified',
      actions: [exercise(0.8, 30)],
      expected: { remainingExerciseMin: 30, intensity: 0.8, activityKind: 'unspecified' },
    },
    {
      label: 'last valid exercise wins',
      actions: [exercise(0.2, 10, 'aerobic'), { type: 'drink', volumeMl: 240 }, exercise(0.9, 20, 'resistance')],
      expected: { remainingExerciseMin: 20, intensity: 0.9, activityKind: 'resistance' },
    },
    {
      label: 'every explicit exerciseKind is stored verbatim',
      actions: [exercise(0.4, 7, 'mixed')],
      expected: { remainingExerciseMin: 7, intensity: 0.4, activityKind: 'mixed' },
    },
    {
      label: 'explicit unspecified stays unspecified',
      actions: [exercise(0.4, 7, 'unspecified')],
      expected: { remainingExerciseMin: 7, intensity: 0.4, activityKind: 'unspecified' },
    },
    {
      label: 'intake and energy payload are ignored',
      actions: [{ type: 'exercise', intensity: 0.4, durationMin: 7, volumeMl: 500, energyKcal: 40 }],
      expected: { remainingExerciseMin: 7, intensity: 0.4, activityKind: 'unspecified' },
    },
    {
      label: 'fractional duration replaces the remainder',
      actions: [exercise(1, 0.5, 'aerobic')],
      expected: { remainingExerciseMin: 0.5, intensity: 1, activityKind: 'aerobic' },
    },
  ];

  for (const { label, actions, expected } of cases) {
    assert.deepEqual(round({ state, actions }).written, expected, label);
  }
});

test('a valid sex action replaces the remaining activity and records activityKind sex', () => {
  const state = { remainingExerciseMin: 5, intensity: 0.5, activityKind: 'aerobic' };
  const cases = [
    { label: 'replace instead of adding', payload: { intensity: 0.8, durationMin: 30 } },
    { label: 'fractional duration', payload: { intensity: 1, durationMin: 0.5 } },
    { label: 'low intensity', payload: { intensity: 0.01, durationMin: 2 } },
  ];

  for (const { label, payload } of cases) {
    const sexRound = round({ state, actions: [{ type: 'sex', ...payload }] });
    assert.deepEqual(
      sexRound.written,
      { remainingExerciseMin: payload.durationMin, intensity: payload.intensity, activityKind: 'sex' },
      label,
    );
  }

  assert.deepEqual(
    round({ state, actions: [{ type: 'sex', intensity: 0.6, durationMin: 10, exertion: 0.05 }] }).written,
    { remainingExerciseMin: 10, intensity: 0.05, activityKind: 'sex' },
  );
  assert.deepEqual(
    round({ state, actions: [{ type: 'sex', intensity: 0.6, durationMin: 10, exertion: 0 }] }).written,
    { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    'zero exertion clears both load and activityKind',
  );
  assert.deepEqual(
    round({ state, actions: [{ type: 'sex', intensity: 0.6, durationMin: 10, exerciseKind: 'aerobic' }] }).written,
    { remainingExerciseMin: 10, intensity: 0.6, activityKind: 'sex' },
    'sex ignores an extraneous exerciseKind and never becomes structured exercise',
  );
});

test('with sex and exercise in the same round the last valid action wins', () => {
  const state = { remainingExerciseMin: 5, intensity: 0.5, activityKind: 'aerobic' };
  const cases = [
    {
      label: 'sex after exercise',
      actions: [exercise(0.2, 10, 'aerobic'), sex(0.9, 20)],
      expected: { remainingExerciseMin: 20, intensity: 0.9, activityKind: 'sex' },
    },
    {
      label: 'exercise after sex',
      actions: [sex(0.9, 20), exercise(0.2, 10, 'resistance')],
      expected: { remainingExerciseMin: 10, intensity: 0.2, activityKind: 'resistance' },
    },
    {
      label: 'interleaved actions keep document order',
      actions: [sex(0.4, 8), { type: 'drink', volumeMl: 240 }, exercise(0.6, 15, 'mixed'), sex(0.7, 6)],
      expected: { remainingExerciseMin: 6, intensity: 0.7, activityKind: 'sex' },
    },
  ];

  for (const { label, actions, expected } of cases) {
    assert.deepEqual(round({ state, actions }).written, expected, label);
  }
});

test('invalid exercise or sex fields leave the decremented activity unchanged', () => {
  const state = { remainingExerciseMin: 12, intensity: 0.4, activityKind: 'aerobic' };
  const invalid = [
    ['missing intensity', { durationMin: 30 }],
    ['missing duration', { intensity: 1 }],
    ['zero intensity', { intensity: 0, durationMin: 30 }],
    ['negative intensity', { intensity: -0.1, durationMin: 30 }],
    ['intensity above one', { intensity: 1.0001, durationMin: 30 }],
    ['NaN intensity', { intensity: Number.NaN, durationMin: 30 }],
    ['positive infinite intensity', { intensity: Number.POSITIVE_INFINITY, durationMin: 30 }],
    ['negative infinite intensity', { intensity: Number.NEGATIVE_INFINITY, durationMin: 30 }],
    ['string intensity', { intensity: '1', durationMin: 30 }],
    ['zero duration', { intensity: 1, durationMin: 0 }],
    ['negative duration', { intensity: 1, durationMin: -1 }],
    ['NaN duration', { intensity: 1, durationMin: Number.NaN }],
    ['positive infinite duration', { intensity: 1, durationMin: Number.POSITIVE_INFINITY }],
    ['negative infinite duration', { intensity: 1, durationMin: Number.NEGATIVE_INFINITY }],
    ['string duration', { intensity: 1, durationMin: '30' }],
  ];

  for (const type of ['exercise', 'sex']) {
    for (const [label, payload] of invalid) {
      const { written, writes } = round({ state, actions: [{ type, ...payload }] });
      assert.equal(writes.length, 1, `${type}: ${label}`);
      assert.deepEqual(
        written,
        { remainingExerciseMin: 11, intensity: 0.4, activityKind: 'aerobic' },
        `${type}: ${label}`,
      );
    }
  }
});

test('invalid exerciseKind leaves the decremented activity unchanged and never guesses a type', () => {
  const state = { remainingExerciseMin: 12, intensity: 0.4, activityKind: 'resistance' };
  const invalidKinds = [
    ['sex value', 'sex'],
    ['unknown string', 'cardio'],
    ['empty string', ''],
    ['number', 1],
    ['null', null],
    ['boolean', true],
  ];
  for (const [label, kind] of invalidKinds) {
    const { written, writes } = round({
      state,
      actions: [{ type: 'exercise', intensity: 0.8, durationMin: 20, exerciseKind: kind }],
    });
    assert.equal(writes.length, 1, label);
    assert.deepEqual(written, { remainingExerciseMin: 11, intensity: 0.4, activityKind: 'resistance' }, label);
  }
});

test('an invalid activity does not override an earlier valid one in the same round', () => {
  const state = { remainingExerciseMin: 12, intensity: 0.4, activityKind: 'aerobic' };
  const cases = [
    ['invalid exercise after exercise', [exercise(0.7, 15, 'resistance'), exercise(0, 30)]],
    ['invalid sex after exercise', [exercise(0.7, 15, 'resistance'), sex(0, 30)]],
    ['invalid sex after sex', [sex(0.7, 15), sex(0, 30)]],
    ['invalid exercise after sex', [sex(0.7, 15), exercise(1.5, 30, 'aerobic')]],
    ['invalid exerciseKind after exercise', [exercise(0.7, 15, 'mixed'), exercise(0.6, 20, 'bogus')]],
  ];

  for (const [label, actions] of cases) {
    const expectedKind = label.includes('after sex') && !label.includes('invalid exerciseKind')
      ? 'sex'
      : label.includes('invalid exerciseKind')
        ? 'mixed'
        : 'resistance';
    assert.deepEqual(
      round({ state, actions }).written,
      { remainingExerciseMin: 15, intensity: 0.7, activityKind: expectedKind },
      label,
    );
  }
});

test('actions other than exercise, sex, stop_exercise, and sleep never change the activity', () => {
  const state = { remainingExerciseMin: 12, intensity: 0.4, activityKind: 'resistance' };
  const actions = [
    { type: 'drink', volumeMl: 240 },
    { type: 'eat', volumeMl: 300, energyKcal: 400, mealKind: 'solid' },
    { type: 'urinate' },
  ];
  assert.deepEqual(
    round({ state, actions }).written,
    { remainingExerciseMin: 11, intensity: 0.4, activityKind: 'resistance' },
  );
});

test('stop_exercise and sleep clear ongoing activity, intensity and activityKind cleanly', () => {
  const state = { remainingExerciseMin: 12, intensity: 0.6, activityKind: 'aerobic' };
  const cases = [
    {
      label: 'stop_exercise clears saved activity',
      actions: [{ type: 'stop_exercise' }],
      expected: { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    },
    {
      label: 'sleep clears saved activity',
      actions: [{ type: 'sleep' }],
      expected: { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    },
    {
      label: 'stop_exercise clears an earlier exercise in the same round',
      actions: [exercise(0.9, 25, 'resistance'), { type: 'stop_exercise' }],
      expected: { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    },
    {
      label: 'sleep clears an earlier sex action in the same round',
      actions: [sex(0.8, 15), { type: 'sleep' }],
      expected: { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    },
    {
      label: 'exercise after stop_exercise in the same round starts the new exercise',
      actions: [{ type: 'stop_exercise' }, exercise(0.5, 10, 'aerobic')],
      expected: { remainingExerciseMin: 10, intensity: 0.5, activityKind: 'aerobic' },
    },
  ];

  for (const { label, actions, expected } of cases) {
    assert.deepEqual(round({ state, actions }).written, expected, label);
  }
  assert.deepEqual(
    round({ state: { remainingExerciseMin: 0, intensity: 0, activityKind: null }, actions: [{ type: 'stop_exercise' }] }).written,
    { remainingExerciseMin: 0, intensity: 0, activityKind: null },
    'stop_exercise at rest stays zero',
  );
});

test('legacy archives without activityKind stay compatible and clear to null', () => {
  assert.deepEqual(
    round({ state: { remainingExerciseMin: 5, intensity: 0.5 } }).written,
    { remainingExerciseMin: 4, intensity: 0.5, activityKind: null },
    'missing activityKind is read as null, not guessed',
  );
  assert.deepEqual(
    round({ state: { remainingExerciseMin: 5, intensity: 0.5, activityKind: 'future-kind' } }).written,
    { remainingExerciseMin: 4, intensity: 0.5, activityKind: null },
    'unrecognized saved kind degrades to null',
  );
  assert.deepEqual(
    round({ state: { remainingExerciseMin: 0.5, intensity: 0.5, activityKind: 'aerobic' }, dt: 60 }).written,
    { remainingExerciseMin: 0, intensity: 0, activityKind: null },
  );
});

test('activity output is finite and JSON-safe', () => {
  const cases = [
    { label: 'missing state', options: {} },
    { label: 'saved state and fractional dt', options: { state: { remainingExerciseMin: 3.5, intensity: 0.25, activityKind: 'mixed' }, dt: 90 } },
    { label: 'finished state', options: { state: { remainingExerciseMin: 0, intensity: 0, activityKind: null } } },
    { label: 'valid action', options: { actions: [exercise(1, 30, 'resistance')] } },
    { label: 'valid sex action', options: { actions: [sex(0.8, 30)] } },
    { label: 'stop_exercise action', options: { state: { remainingExerciseMin: 4, intensity: 0.5, activityKind: 'aerobic' }, actions: [{ type: 'stop_exercise' }] } },
    { label: 'sleep action', options: { state: { remainingExerciseMin: 4, intensity: 0.5, activityKind: 'aerobic' }, actions: [{ type: 'sleep' }] } },
    { label: 'invalid action', options: { state: { remainingExerciseMin: 4, intensity: 0.5, activityKind: 'aerobic' }, actions: [exercise(0, 30)] } },
    { label: 'invalid sex action', options: { state: { remainingExerciseMin: 4, intensity: 0.5, activityKind: 'aerobic' }, actions: [sex(0, 30)] } },
  ];

  for (const { label, options } of cases) {
    const { written, writes } = round(options);
    assert.equal(writes.length, 1, label);
    for (const [field, value] of Object.entries(written)) {
      if (field === 'activityKind') {
        assert.ok(value === null || typeof value === 'string', `${label}: activityKind must be string or null`);
      } else {
        assert.ok(Number.isFinite(value), `${label}: ${field} must be finite`);
      }
    }
    assertJsonValue(written);
    assert.deepEqual(JSON.parse(JSON.stringify(written)), written, label);
  }
});
