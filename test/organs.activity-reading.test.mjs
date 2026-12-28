import test from 'node:test';
import assert from 'node:assert/strict';
import { readActivity, readStrictActivity } from '../lib/activity-reading.ts';

test('an absent physicalActivity part reads as no activity', () => {
  assert.equal(readActivity(undefined), undefined);
});

test('a valid activity part returns both validated fields', () => {
  assert.deepEqual(readActivity({ remainingExerciseMin: 10, intensity: 0.5 }), {
    remainingExerciseMin: 10,
    intensity: 0.5,
  });
});

test('zero remaining minutes, zero intensity and the intensity boundary are valid', () => {
  assert.deepEqual(readActivity({ remainingExerciseMin: 0, intensity: 0 }), {
    remainingExerciseMin: 0,
    intensity: 0,
  });
  assert.deepEqual(readActivity({ remainingExerciseMin: 30, intensity: 1 }), {
    remainingExerciseMin: 30,
    intensity: 1,
  });
  assert.deepEqual(readActivity({ remainingExerciseMin: -0, intensity: 0 }), {
    remainingExerciseMin: -0,
    intensity: 0,
  });
});

test('missing, null or non-finite fields are rejected with the shared messages', () => {
  const cases = [
    [{}, 'physicalActivity.remainingExerciseMin must be a finite number'],
    [{ intensity: 1 }, 'physicalActivity.remainingExerciseMin must be a finite number'],
    [
      { remainingExerciseMin: null, intensity: 1 },
      'physicalActivity.remainingExerciseMin must be a finite number',
    ],
    [
      { remainingExerciseMin: Number.NaN, intensity: 1 },
      'physicalActivity.remainingExerciseMin must be a finite number',
    ],
    [
      { remainingExerciseMin: Number.POSITIVE_INFINITY, intensity: 1 },
      'physicalActivity.remainingExerciseMin must be a finite number',
    ],
    [{ remainingExerciseMin: 10 }, 'physicalActivity.intensity must be a finite number'],
    [
      { remainingExerciseMin: 10, intensity: null },
      'physicalActivity.intensity must be a finite number',
    ],
    [
      { remainingExerciseMin: 10, intensity: Number.NaN },
      'physicalActivity.intensity must be a finite number',
    ],
    [
      { remainingExerciseMin: 10, intensity: '1' },
      'physicalActivity.intensity must be a finite number',
    ],
  ];
  for (const [part, message] of cases) {
    assert.throws(
      () => readActivity(part),
      (error) => error instanceof Error && error.message === message,
      `${JSON.stringify(part)} must throw exactly "${message}"`,
    );
  }
});

test('negative remaining minutes and out-of-range intensity are rejected with the shared messages', () => {
  assert.throws(
    () => readActivity({ remainingExerciseMin: -1, intensity: 1 }),
    (error) => error instanceof Error
      && error.message === 'physicalActivity.remainingExerciseMin must not be negative',
  );
  assert.throws(
    () => readActivity({ remainingExerciseMin: 10, intensity: -0.1 }),
    (error) => error instanceof Error
      && error.message === 'physicalActivity.intensity must be between 0 and 1',
  );
  assert.throws(
    () => readActivity({ remainingExerciseMin: 10, intensity: 1.0001 }),
    (error) => error instanceof Error
      && error.message === 'physicalActivity.intensity must be between 0 and 1',
  );
});

test('a null part surfaces a bare TypeError without organ-specific guarding', () => {
  assert.throws(
    () => readActivity(null),
    (error) => error instanceof TypeError && !(error instanceof RangeError),
  );
});

test('non-object primitives and arrays fall through to the field-missing message', () => {
  for (const part of [5, 'x', true, []]) {
    assert.throws(
      () => readActivity(part),
      (error) => error instanceof Error
        && error.message === 'physicalActivity.remainingExerciseMin must be a finite number',
      `${String(part)} must fall through to the field-missing message`,
    );
  }
});


test('readActivity formats optional organ prefix without altering guard semantics', () => {
  assert.equal(readActivity(undefined, 'heart'), undefined);
  assert.deepEqual(readActivity({ remainingExerciseMin: 15, intensity: 0.7 }, 'heart'), {
    remainingExerciseMin: 15,
    intensity: 0.7,
  });
  assert.throws(
    () => readActivity(null, 'heart'),
    (error) => error instanceof TypeError && !(error instanceof RangeError),
  );
  assert.throws(
    () => readActivity({}, 'heart'),
    (error) => error instanceof Error
      && error.message === 'heart: physicalActivity.remainingExerciseMin must be a finite number',
  );
  assert.throws(
    () => readActivity({ remainingExerciseMin: -1, intensity: 0.5 }, 'heart'),
    (error) => error instanceof Error
      && error.message === 'heart: physicalActivity.remainingExerciseMin must not be negative',
  );
  assert.throws(
    () => readActivity({ remainingExerciseMin: 5, intensity: 1.2 }, 'heart'),
    (error) => error instanceof Error
      && error.message === 'heart: physicalActivity.intensity must be between 0 and 1',
  );
});

test('readStrictActivity (A-req / U8b) rejects null, primitives and arrays and keeps exact wording', () => {
  assert.equal(readStrictActivity(undefined, 'energyBalance'), undefined);
  assert.deepEqual(readStrictActivity({ remainingExerciseMin: 20, intensity: 0.6 }, 'muscleCondition'), {
    remainingExerciseMin: 20,
    intensity: 0.6,
  });
  assert.deepEqual(readStrictActivity({ remainingExerciseMin: -0, intensity: 1 }, 'energyBalance'), {
    remainingExerciseMin: -0,
    intensity: 1,
  });
  for (const badPart of [null, 42, 'running', true, []]) {
    assert.throws(
      () => readStrictActivity(badPart, 'muscleCondition'),
      (error) => error instanceof Error && error.message === 'muscleCondition: physicalActivity must be an object',
    );
  }
  for (const badMin of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -1, '5']) {
    assert.throws(
      () => readStrictActivity({ remainingExerciseMin: badMin, intensity: 0.5 }, 'energyBalance'),
      (error) => error instanceof Error
        && error.message === 'energyBalance: physicalActivity.remainingExerciseMin must be a finite non-negative number',
    );
  }
  for (const badInt of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.1, '0.5']) {
    assert.throws(
      () => readStrictActivity({ remainingExerciseMin: 5, intensity: badInt }, 'muscleCondition'),
      (error) => error instanceof Error
        && error.message === 'muscleCondition: physicalActivity.intensity must be a finite number in [0, 1]',
    );
  }
});
