import test from 'node:test';
import assert from 'node:assert/strict';
import { readActivity } from '../organs/human-organs/skeletal-muscle/activity-reading.ts';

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
