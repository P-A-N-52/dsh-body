import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJsonValue } from '../json-safe.js';
import { checkpoint, copyManifest, launch, makeTempDir } from '../test-support/harness.mjs';

const rootManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const roundMs = 60_000;
const activityUrl = new URL('../organs/human-organs/skeletal-muscle/activity.ts', import.meta.url).href;
const conditionUrl = new URL('../organs/human-organs/skeletal-muscle/condition.ts', import.meta.url).href;

const CONFIGURED = {
  'muscleCondition.trainingLoadHalfTimeMin': 2,
  'muscleCondition.trainingLoadGainPerStimulus': 0.1,
  'muscleCondition.recoveryDebtHalfTimeMin': 4,
  'muscleCondition.recoveryDebtGainPerStimulus': 0.05,
  'muscleCondition.strengthAdaptHalfTimeMin': 2,
  'muscleCondition.strengthGainPerLoad': 0.5,
  'muscleCondition.enduranceAdaptHalfTimeMin': 2,
  'muscleCondition.enduranceGainPerLoad': 0.4,
};

const BASELINE_CONDITION = {
  trainingLoad: 0,
  recoveryDebt: 0,
  strengthIndex: 1,
  enduranceIndex: 1,
  disuseMin: null,
};

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function boot(t, { manifestPath = rootManifestPath, statePath, seed, options = {} } = {}) {
  return launch(t, {
    ...options,
    ...(statePath === undefined ? {} : { statePath }),
    ...(seed === undefined ? {} : { seed }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath,
      legacyStatePath: null,
      now: () => 0,
      ...(options.gatewayOptions ?? {}),
    },
  });
}

function seedBody({ profile = { timezoneOffsetMin: 0 }, parts = {}, parameters } = {}) {
  return {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts, profile }),
    ...(parameters === undefined ? {} : { parameters }),
  };
}

async function postAction(app, action) {
  const response = await app.post('/actions', action);
  assert.equal(response.status, 202, `${action.id}: ${await response.text()}`);
}

async function tick(app, expected = { ran: true, failed: false }) {
  assert.deepEqual(await app.tick(), expected);
  return app.gateway.getState();
}

function bootCustom(t, { seed, modules, gatewayOptions = {} }) {
  return launch(t, {
    seed,
    modules,
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      legacyStatePath: null,
      now: () => 0,
      ...gatewayOptions,
    },
  });
}

function writeManifestWithoutCondition(dir) {
  return copyManifest(dir, rootManifestPath, {
    filterScripts: (entry) => !entry.endsWith('/muscleCondition.ts')
      && !entry.includes('/skeletal-muscle/condition.ts'),
  });
}

test('default root Gateway mounts muscleCondition at baseline without perturbing existing trajectories', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const withoutConditionManifest = writeManifestWithoutCondition(dir);
  const seed = seedBody();

  const body = await boot(t, { seed });
  const control = await boot(t, { manifestPath: withoutConditionManifest, seed });

  const initial = body.gateway.getState().parts;
  assert.deepEqual(initial.muscleCondition, BASELINE_CONDITION);
  assert.deepEqual(initial.physicalActivity, {
    remainingExerciseMin: 0,
    intensity: 0,
    activityKind: null,
  });
  assert.equal(control.gateway.getState().parts.muscleCondition, undefined);

  await postAction(body, {
    id: 'cond-default-exercise',
    type: 'exercise',
    intensity: 0.7,
    durationMin: 20,
    exerciseKind: 'resistance',
  });
  await postAction(control, {
    id: 'cond-default-exercise',
    type: 'exercise',
    intensity: 0.7,
    durationMin: 20,
    exerciseKind: 'resistance',
  });
  await postAction(body, { id: 'cond-default-eat', type: 'eat', volumeMl: 300, energyKcal: 420, mealKind: 'solid' });
  await postAction(control, { id: 'cond-default-eat', type: 'eat', volumeMl: 300, energyKcal: 420, mealKind: 'solid' });

  for (let round = 0; round < 4; round += 1) {
    const bodyState = await tick(body);
    const controlState = await tick(control);
    assert.deepEqual(bodyState.parts.muscleCondition, BASELINE_CONDITION, `round ${round}: default params stay inert`);
    if (round === 0) {
      assert.deepEqual(bodyState.parts.physicalActivity, {
        remainingExerciseMin: 20,
        intensity: 0.7,
        activityKind: 'resistance',
      });
    }
    const { muscleCondition, ...otherParts } = bodyState.parts;
    assert.deepEqual(otherParts, controlState.parts, `round ${round}: existing parts must match control`);
  }
  assertJsonValue(body.gateway.getState().parts.muscleCondition);
});

test('configured Gateway separates resistance, aerobic, mixed, unspecified, legacy and sex stimuli with round-start lag', async (t) => {
  const parameters = CONFIGURED;
  const resistance = await boot(t, { seed: seedBody({ parameters }) });
  const aerobic = await boot(t, { seed: seedBody({ parameters }) });
  const mixed = await boot(t, { seed: seedBody({ parameters }) });
  const unspecified = await boot(t, { seed: seedBody({ parameters }) });
  const legacy = await boot(t, { seed: seedBody({ parameters }) });

  await postAction(resistance, {
    id: 'ex-resistance',
    type: 'exercise',
    intensity: 0.8,
    durationMin: 30,
    exerciseKind: 'resistance',
  });
  await postAction(aerobic, {
    id: 'ex-aerobic',
    type: 'exercise',
    intensity: 0.8,
    durationMin: 30,
    exerciseKind: 'aerobic',
  });
  await postAction(mixed, {
    id: 'ex-mixed',
    type: 'exercise',
    intensity: 0.8,
    durationMin: 30,
    exerciseKind: 'mixed',
  });
  await postAction(unspecified, {
    id: 'ex-unspecified',
    type: 'exercise',
    intensity: 0.8,
    durationMin: 30,
    exerciseKind: 'unspecified',
  });
  await postAction(legacy, {
    id: 'ex-legacy',
    type: 'exercise',
    intensity: 0.8,
    durationMin: 30,
  });

  for (const app of [resistance, aerobic, mixed, unspecified, legacy]) {
    const round1 = await tick(app);
    assert.deepEqual(round1.parts.muscleCondition, BASELINE_CONDITION, 'action writes after the round-start snapshot');
    assert.equal(round1.parts.physicalActivity.remainingExerciseMin, 30);
  }
  assert.equal(resistance.gateway.getState().parts.physicalActivity.activityKind, 'resistance');
  assert.equal(legacy.gateway.getState().parts.physicalActivity.activityKind, 'unspecified');

  const resistance2 = (await tick(resistance)).parts.muscleCondition;
  const aerobic2 = (await tick(aerobic)).parts.muscleCondition;
  const mixed2 = (await tick(mixed)).parts.muscleCondition;
  const unspecified2 = (await tick(unspecified)).parts.muscleCondition;
  const legacy2 = (await tick(legacy)).parts.muscleCondition;

  const expectedLoad = 0.1 * 0.8;
  const expectedDebt = 0.05 * 0.8;
  const adaptFactor = 1 - 2 ** (-1 / 2);
  for (const state of [resistance2, aerobic2, mixed2, unspecified2, legacy2]) {
    assertClose(state.trainingLoad, expectedLoad, 'round 2 training load');
    assertClose(state.recoveryDebt, expectedDebt, 'round 2 recovery debt');
    assert.equal(state.disuseMin, 0);
  }

  assertClose(
    resistance2.strengthIndex,
    1 + 0.5 * expectedLoad * adaptFactor,
    'resistance raises strength',
  );
  assert.equal(resistance2.enduranceIndex, 1, 'resistance does not raise endurance');

  assert.equal(aerobic2.strengthIndex, 1, 'aerobic does not raise strength');
  assertClose(
    aerobic2.enduranceIndex,
    1 + 0.4 * expectedLoad * adaptFactor,
    'aerobic raises endurance',
  );

  assert.ok(mixed2.strengthIndex > 1, 'mixed raises strength');
  assert.ok(mixed2.enduranceIndex > 1, 'mixed raises endurance');

  for (const state of [unspecified2, legacy2]) {
    assert.equal(state.strengthIndex, 1, 'unspecified/legacy does not guess strength mode');
    assert.equal(state.enduranceIndex, 1, 'unspecified/legacy does not guess endurance mode');
  }
  assert.deepEqual(unspecified2, legacy2, 'legacy exercise without exerciseKind equals explicit unspecified');

  const resistance3 = (await tick(resistance)).parts;
  const expectedLoad3 = expectedLoad * 2 ** (-1 / 2) + expectedLoad;
  assertClose(resistance3.muscleCondition.trainingLoad, expectedLoad3, 'steady resistance accumulates across rounds');
  assert.equal(resistance3.physicalActivity.remainingExerciseMin, 28);
  assertJsonValue(resistance3.muscleCondition);
});

test('sleep and stop_exercise clear activity and stop new structured stimulus one round later', async (t) => {
  const parameters = CONFIGURED;
  const stopped = await boot(t, { seed: seedBody({ parameters }) });
  const slept = await boot(t, { seed: seedBody({ parameters }) });

  await postAction(stopped, {
    id: 'stop-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 60,
    exerciseKind: 'aerobic',
  });
  await postAction(slept, {
    id: 'sleep-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 60,
    exerciseKind: 'aerobic',
  });
  await tick(stopped);
  await tick(slept);
  const afterTwoStopped = (await tick(stopped)).parts;
  const afterTwoSlept = (await tick(slept)).parts;
  assert.ok(afterTwoStopped.muscleCondition.trainingLoad > 0);
  assert.deepEqual(afterTwoSlept.muscleCondition, afterTwoStopped.muscleCondition);

  await postAction(stopped, { id: 'stop-now', type: 'stop_exercise' });
  await postAction(slept, { id: 'sleep-now', type: 'sleep' });

  const thirdStopped = (await tick(stopped)).parts;
  const thirdSlept = (await tick(slept)).parts;
  assert.equal(thirdStopped.physicalActivity.remainingExerciseMin, 0);
  assert.equal(thirdStopped.physicalActivity.activityKind, null);
  assert.equal(thirdSlept.physicalActivity.remainingExerciseMin, 0);
  assert.equal(thirdSlept.physicalActivity.activityKind, null);
  assert.deepEqual(
    thirdStopped.muscleCondition,
    thirdSlept.muscleCondition,
    'stop_exercise and sleep clear the same activity state',
  );
  assertClose(
    thirdStopped.muscleCondition.trainingLoad,
    afterTwoStopped.muscleCondition.trainingLoad * 2 ** (-1 / 2) + 0.1,
    'round 3 still sees round-start activity once',
  );
  assert.equal(thirdStopped.muscleCondition.disuseMin, 0);

  const fourthStopped = (await tick(stopped)).parts.muscleCondition;
  const fourthSlept = (await tick(slept)).parts.muscleCondition;
  assertClose(
    fourthStopped.trainingLoad,
    thirdStopped.muscleCondition.trainingLoad * 2 ** (-1 / 2),
    'round 4 only decays after the cleared snapshot',
  );
  assert.equal(fourthStopped.disuseMin, 1);
  assert.deepEqual(fourthStopped, fourthSlept);
});

test('custom Gateway surfaces sex as activityKind sex and orgasm release clears it without structured load', async (t) => {
  const app = await bootCustom(t, {
    seed: seedBody({ parameters: CONFIGURED }),
    gatewayOptions: { defaultNsfw: true },
    modules: {
      'activity.mjs': `export * from '${activityUrl}';`,
      'condition.mjs': `export * from '${conditionUrl}';`,
      'sexual.mjs': `
        export const id = 'sexualResponse';
        export const actionTypes = ['sex', 'orgasm'];
        export const fields = {
          arousalMm: { unit: 'mm', mode: 'absolute' },
          lastOrgasmAtSimMin: { unit: 'min', mode: 'absolute' },
          remainingSexMin: { unit: 'min', mode: 'absolute' },
        };
        export const initialState = { arousalMm: 95, lastOrgasmAtSimMin: null, remainingSexMin: 0 };
        export function heartbeat(io) {
          const prev = io.read('sexualResponse') ?? initialState;
          const dtMin = Math.max(0, Number(io.dt) / 60 || 0);
          let remainingSexMin = Math.max(0, (typeof prev.remainingSexMin === 'number' ? prev.remainingSexMin : 0) - dtMin);
          for (const action of io.actions ?? []) {
            if (action?.type === 'sex' && typeof action.durationMin === 'number' && action.durationMin > 0) {
              remainingSexMin = action.durationMin;
            }
          }
          io.write({ arousalMm: prev.arousalMm, lastOrgasmAtSimMin: prev.lastOrgasmAtSimMin, remainingSexMin });
        }
      `,
    },
  });
  const initial = app.gateway.getState().parts;
  assert.deepEqual(initial.muscleCondition, BASELINE_CONDITION);
  assert.equal(initial.sexualResponse.arousalMm, 95);

  await postAction(app, { id: 'sex-session', type: 'sex', intensity: 0.5, durationMin: 30, exertion: 0.4 });
  const round1 = await tick(app);
  assert.deepEqual(round1.parts.muscleCondition, BASELINE_CONDITION);
  assert.equal(round1.parts.physicalActivity.activityKind, 'sex');
  assert.equal(round1.parts.physicalActivity.intensity, 0.4);

  const round2 = await tick(app);
  assert.deepEqual(round2.parts.muscleCondition, BASELINE_CONDITION, 'sex is not structured training');
  assert.equal(round2.parts.physicalActivity.remainingExerciseMin, 29);
  assert.equal(round2.parts.physicalActivity.activityKind, 'sex');

  await postAction(app, { id: 'orgasm-now', type: 'orgasm' });
  const round3 = await tick(app);
  assert.equal(round3.parts.physicalActivity.remainingExerciseMin, 0);
  assert.equal(round3.parts.physicalActivity.intensity, 0);
  assert.equal(round3.parts.physicalActivity.activityKind, null);
  assert.deepEqual(round3.parts.muscleCondition, BASELINE_CONDITION);

  const round4 = await tick(app);
  assert.deepEqual(round4.parts.muscleCondition, BASELINE_CONDITION);
  assert.equal(round4.parts.physicalActivity.activityKind, null);
});

test('legacy archives without activityKind or muscleCondition backfill without inventing structured training', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      parameters: CONFIGURED,
      parts: {
        physicalActivity: { remainingExerciseMin: 5, intensity: 0.6 },
      },
    }),
  });
  const initial = app.gateway.getState().parts;
  assert.deepEqual(initial.muscleCondition, BASELINE_CONDITION);
  assert.deepEqual(initial.physicalActivity, {
    remainingExerciseMin: 5,
    intensity: 0.6,
    activityKind: null,
  });

  const first = await tick(app);
  assert.deepEqual(first.parts.muscleCondition, BASELINE_CONDITION, 'old activity without kind is not guessed');
  assert.equal(first.parts.physicalActivity.remainingExerciseMin, 4);
  assert.equal(first.parts.physicalActivity.activityKind, null);

  const second = await tick(app);
  assert.deepEqual(second.parts.muscleCondition, BASELINE_CONDITION);
  assert.equal(second.parts.physicalActivity.remainingExerciseMin, 3);

  await postAction(app, { id: 'legacy-new-exercise', type: 'exercise', intensity: 1, durationMin: 10 });
  await tick(app);
  const afterAction = await tick(app);
  assert.equal(afterAction.parts.muscleCondition.disuseMin, 0);
  assert.ok(afterAction.parts.muscleCondition.trainingLoad > 0, 'new exercise without kind still counts as generic load');
  assert.equal(afterAction.parts.physicalActivity.activityKind, 'unspecified');
});

test('persisted unknown activityKind is normalized to null without repeated batch failure', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      parameters: CONFIGURED,
      parts: {
        physicalActivity: { remainingExerciseMin: 5, intensity: 1, activityKind: 'cardio' },
      },
    }),
  });
  const initial = app.gateway.getState().parts;
  assert.equal(initial.physicalActivity.activityKind, 'cardio');
  assert.deepEqual(initial.muscleCondition, BASELINE_CONDITION);

  const first = await tick(app);
  assert.equal(first.parts.physicalActivity.activityKind, null, 'activity normalizes the unknown kind on write');
  assert.equal(first.parts.physicalActivity.remainingExerciseMin, 4);
  assert.deepEqual(first.parts.muscleCondition, BASELINE_CONDITION, 'unknown persisted kind is not structured training');

  const second = await tick(app);
  assert.equal(second.parts.physicalActivity.activityKind, null);
  assert.deepEqual(second.parts.muscleCondition, BASELINE_CONDITION);

  await postAction(app, {
    id: 'unknown-kind-then-resistance',
    type: 'exercise',
    intensity: 1,
    durationMin: 10,
    exerciseKind: 'resistance',
  });
  const afterAction = await tick(app);
  assert.equal(afterAction.parts.physicalActivity.activityKind, 'resistance');
  assert.deepEqual(afterAction.parts.muscleCondition, BASELINE_CONDITION, 'round-start snapshot does not see new action yet');

  const afterLag = await tick(app);
  assert.ok(afterLag.parts.muscleCondition.trainingLoad > 0);
  assert.ok(afterLag.parts.muscleCondition.strengthIndex > 1);
});

test('muscleCondition state persists across restart and continues decaying from the saved snapshot', async (t) => {
  const app = await boot(t, { seed: seedBody({ parameters: CONFIGURED }) });
  await postAction(app, {
    id: 'restart-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 10,
    exerciseKind: 'mixed',
  });
  await tick(app);
  await tick(app);
  await tick(app);
  const beforeStop = app.gateway.getState();
  assert.ok(beforeStop.parts.muscleCondition.trainingLoad > 0);
  assert.ok(beforeStop.parts.muscleCondition.strengthIndex > 1);
  await app.gateway.stop();

  const saved = JSON.parse(readFileSync(app.statePath, 'utf8'));
  assert.deepEqual(saved.snapshot.parts.muscleCondition, beforeStop.parts.muscleCondition);
  assert.equal(saved.snapshot.parts.physicalActivity.activityKind, 'mixed');

  const restarted = await boot(t, { statePath: app.statePath });
  const resumed = restarted.gateway.getState();
  assert.deepEqual(resumed.parts.muscleCondition, saved.snapshot.parts.muscleCondition);
  assert.equal(resumed.parts.physicalActivity.remainingExerciseMin, 8);

  const next = await tick(restarted);
  assertClose(
    next.parts.muscleCondition.trainingLoad,
    Math.min(1, saved.snapshot.parts.muscleCondition.trainingLoad * 2 ** (-1 / 2) + 0.1),
    'restart continues the same formula from saved state',
  );
  assert.equal(next.parts.muscleCondition.disuseMin, 0);
});

test('a failed batch rolls back muscleCondition and physicalActivity together, and the retry applies once', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const countPath = join(dir, 'flaky-count');
  const app = await bootCustom(t, {
    seed: seedBody({ parameters: CONFIGURED }),
    modules: {
      'activity.mjs': `export * from '${activityUrl}';`,
      'condition.mjs': `export * from '${conditionUrl}';`,
      'flaky.mjs': `
        import { readFileSync, writeFileSync } from 'node:fs';
        export const id = 'flaky';
        export const actionTypes = [];
        export const fields = {};
        export const initialState = {};
        export function heartbeat() {
          let count = 0;
          try { count = Number(readFileSync(${JSON.stringify(countPath)}, 'utf8')) || 0; } catch {}
          count += 1;
          writeFileSync(${JSON.stringify(countPath)}, String(count));
          if (count === 1) throw new Error('planned muscleCondition retry failure');
        }
      `,
    },
  });

  await postAction(app, {
    id: 'retry-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 30,
    exerciseKind: 'resistance',
  });
  const failed = await app.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const afterFailure = JSON.parse(readFileSync(app.statePath, 'utf8'));
  assert.equal(afterFailure.snapshot.simulatedSeconds, 0);
  assert.deepEqual(afterFailure.snapshot.parts.muscleCondition, BASELINE_CONDITION);
  assert.equal(afterFailure.snapshot.parts.physicalActivity.remainingExerciseMin, 0);
  assert.equal(afterFailure.snapshot.parts.physicalActivity.activityKind, null);
  assert.equal(app.gateway.getReceipt('retry-exercise').status, 'queued');

  const retried = await tick(app);
  assert.deepEqual(retried.parts.muscleCondition, BASELINE_CONDITION, 'condition reads round-start baseline');
  assert.equal(retried.parts.physicalActivity.remainingExerciseMin, 30);
  assert.equal(retried.parts.physicalActivity.activityKind, 'resistance');
  assert.equal(retried.simulatedSeconds, 60);
  assert.equal(app.gateway.getReceipt('retry-exercise').status, 'applied');

  const next = await tick(app);
  assert.equal(next.parts.physicalActivity.remainingExerciseMin, 29);
  assert.equal(next.simulatedSeconds, 120);
  const expectedLoad = 0.1 * 1;
  assert.equal(next.parts.muscleCondition.trainingLoad, expectedLoad, 'retry counts the exercise once');
  assert.equal(next.parts.muscleCondition.disuseMin, 0);
});

test('recoveryDebtAdaptationPenalty suppresses strength and endurance adaptation without changing load or debt, and persists across restart', async (t) => {
  const penalizedParameters = {
    ...CONFIGURED,
    'muscleCondition.recoveryDebtAdaptationPenalty': 1,
  };
  const control = await boot(t, { seed: seedBody({ parameters: CONFIGURED }) });
  const penalized = await boot(t, { seed: seedBody({ parameters: penalizedParameters }) });

  for (const app of [control, penalized]) {
    await postAction(app, {
      id: 'penalty-exercise',
      type: 'exercise',
      intensity: 1,
      durationMin: 30,
      exerciseKind: 'mixed',
    });
  }
  assert.deepEqual((await tick(control)).parts.muscleCondition, BASELINE_CONDITION);
  assert.deepEqual((await tick(penalized)).parts.muscleCondition, BASELINE_CONDITION);

  const firstControl = (await tick(control)).parts.muscleCondition;
  const firstPenalized = (await tick(penalized)).parts.muscleCondition;
  const adaptation = 1 - 2 ** (-1 / 2);
  const effectiveLoad = 0.1 * (1 - 0.05);
  assert.equal(firstControl.trainingLoad, 0.1);
  assert.equal(firstControl.recoveryDebt, 0.05);
  assertClose(firstPenalized.trainingLoad, firstControl.trainingLoad, 'penalty never changes training load');
  assertClose(firstPenalized.recoveryDebt, firstControl.recoveryDebt, 'penalty never changes recovery debt');
  assertClose(
    firstControl.strengthIndex,
    1 + 0.5 * 0.1 * adaptation,
    'unpenalized strength uses raw training load',
  );
  assertClose(
    firstPenalized.strengthIndex,
    1 + 0.5 * effectiveLoad * adaptation,
    'penalized strength uses effective load',
  );
  assertClose(
    firstPenalized.enduranceIndex,
    1 + 0.4 * effectiveLoad * adaptation,
    'penalized endurance uses effective load',
  );
  assert.ok(firstPenalized.strengthIndex < firstControl.strengthIndex);
  assert.ok(firstPenalized.enduranceIndex < firstControl.enduranceIndex);

  for (let round = 0; round < 4; round += 1) {
    const controlState = (await tick(control)).parts.muscleCondition;
    const penalizedState = (await tick(penalized)).parts.muscleCondition;
    assertClose(penalizedState.trainingLoad, controlState.trainingLoad, `round ${round}: load matches`);
    assertClose(penalizedState.recoveryDebt, controlState.recoveryDebt, `round ${round}: debt matches`);
    assert.ok(penalizedState.strengthIndex < controlState.strengthIndex, `round ${round}: strength lower`);
    assert.ok(penalizedState.enduranceIndex < controlState.enduranceIndex, `round ${round}: endurance lower`);
    assertJsonValue(penalizedState);
  }

  const beforeStop = penalized.gateway.getState();
  await penalized.gateway.stop();
  const saved = JSON.parse(readFileSync(penalized.statePath, 'utf8'));
  assert.deepEqual(saved.snapshot.parts.muscleCondition, beforeStop.parts.muscleCondition);

  const restarted = await boot(t, { statePath: penalized.statePath });
  const resumed = restarted.gateway.getState();
  assert.deepEqual(resumed.parts.muscleCondition, saved.snapshot.parts.muscleCondition);
  const nextPenalized = (await tick(restarted)).parts.muscleCondition;
  const nextControl = (await tick(control)).parts.muscleCondition;
  assertClose(nextPenalized.trainingLoad, nextControl.trainingLoad, 'restart keeps load dynamics');
  assertClose(nextPenalized.recoveryDebt, nextControl.recoveryDebt, 'restart keeps debt dynamics');
  assert.ok(nextPenalized.strengthIndex < nextControl.strengthIndex, 'restart keeps penalty active');
  assert.ok(nextPenalized.enduranceIndex < nextControl.enduranceIndex, 'restart keeps penalty active');

  const legacy = await boot(t, {
    seed: seedBody({
      parameters: penalizedParameters,
      parts: {
        physicalActivity: { remainingExerciseMin: 5, intensity: 0.6 },
      },
    }),
  });
  assert.deepEqual(legacy.gateway.getState().parts.muscleCondition, BASELINE_CONDITION);
  const legacyTick = await tick(legacy);
  assert.deepEqual(legacyTick.parts.muscleCondition, BASELINE_CONDITION, 'legacy activity without kind stays inert');
});

test('recoveryDebtAdaptationPenalty failures roll back with the batch and retry applies the exercise once', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const countPath = join(dir, 'flaky-penalty-count');
  const app = await bootCustom(t, {
    seed: seedBody({
      parameters: {
        ...CONFIGURED,
        'muscleCondition.recoveryDebtAdaptationPenalty': 1,
      },
    }),
    modules: {
      'activity.mjs': `export * from '${activityUrl}';`,
      'condition.mjs': `export * from '${conditionUrl}';`,
      'flaky.mjs': `
        import { readFileSync, writeFileSync } from 'node:fs';
        export const id = 'flaky';
        export const actionTypes = [];
        export const fields = {};
        export const initialState = {};
        export function heartbeat() {
          let count = 0;
          try { count = Number(readFileSync(${JSON.stringify(countPath)}, 'utf8')) || 0; } catch {}
          count += 1;
          writeFileSync(${JSON.stringify(countPath)}, String(count));
          if (count === 1) throw new Error('planned penalized condition retry failure');
        }
      `,
    },
  });

  await postAction(app, {
    id: 'penalty-retry-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 30,
    exerciseKind: 'resistance',
  });
  const failed = await app.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const afterFailure = JSON.parse(readFileSync(app.statePath, 'utf8'));
  assert.deepEqual(afterFailure.snapshot.parts.muscleCondition, BASELINE_CONDITION);
  assert.equal(afterFailure.snapshot.parts.physicalActivity.remainingExerciseMin, 0);
  assert.equal(app.gateway.getReceipt('penalty-retry-exercise').status, 'queued');

  const retried = await tick(app);
  assert.deepEqual(retried.parts.muscleCondition, BASELINE_CONDITION, 'retry reads the rolled-back baseline');
  assert.equal(retried.parts.physicalActivity.remainingExerciseMin, 30);
  assert.equal(app.gateway.getReceipt('penalty-retry-exercise').status, 'applied');

  const applied = await tick(app);
  const condition = applied.parts.muscleCondition;
  const adaptation = 1 - 2 ** (-1 / 2);
  assertClose(condition.trainingLoad, 0.1, 'retry applies the resistance stimulus once');
  assertClose(condition.recoveryDebt, 0.05, 'retry applies the debt stimulus once');
  assertClose(
    condition.strengthIndex,
    1 + 0.5 * (0.1 * (1 - 0.05)) * adaptation,
    'penalty is applied once on the retried round without double counting',
  );
  assert.equal(condition.disuseMin, 0);
});

test('energyBalance can read bounded trainingLoad from muscleCondition without snapshot feedback', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: {
        ...CONFIGURED,
        'energyBalance.fatOxidationShareBase': 0.2,
        'energyBalance.fatOxidationTrainingLoadGain': 0.5,
        // Start muscleCondition high through a saved state to exercise the 0–1 reader bound.
        'muscleCondition.trainingLoadGainPerStimulus': 100,
      },
      parts: {
        muscleCondition: {
          trainingLoad: 0,
          recoveryDebt: 0,
          strengthIndex: 1,
          enduranceIndex: 1,
          disuseMin: null,
        },
      },
    }),
  });
  const initial = app.gateway.getState().parts;
  assert.equal(initial.energyBalance.fatOxidationShare, null, 'zero expenditure leaves share null');

  await postAction(app, {
    id: 'energy-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 30,
    exerciseKind: 'resistance',
  });
  await tick(app);
  const second = await tick(app);
  const condition = second.parts.muscleCondition;
  assert.equal(condition.trainingLoad, 1, 'training load saturates inside muscleCondition');
  assert.equal(second.parts.energyBalance.fatOxidationShare, 0.2, 'energyBalance reads round-start trainingLoad');

  const third = await tick(app);
  assertClose(
    third.parts.energyBalance.fatOxidationShare,
    0.2 + 0.5 * 1,
    'next round energyBalance sees the saturation at 1',
  );
  assert.equal(third.parts.energyBalance.fatOxidationShare <= 1, true);
  assertJsonValue(third.parts.muscleCondition);
});

test('long configured training stays finite, bounded, and JSON-safe', async (t) => {
  const app = await boot(t, { seed: seedBody({ parameters: CONFIGURED }) });
  await postAction(app, {
    id: 'long-exercise',
    type: 'exercise',
    intensity: 1,
    durationMin: 120,
    exerciseKind: 'mixed',
  });
  for (let round = 0; round < 130; round += 1) {
    if (round === 60) await postAction(app, { id: 'long-restart', type: 'exercise', intensity: 1, durationMin: 120, exerciseKind: 'mixed' });
    const state = await tick(app);
    const condition = state.parts.muscleCondition;
    assert.ok(condition.trainingLoad >= 0 && condition.trainingLoad <= 1);
    assert.ok(condition.recoveryDebt >= 0 && condition.recoveryDebt <= 1);
    assert.ok(Number.isFinite(condition.strengthIndex) && condition.strengthIndex >= 0);
    assert.ok(Number.isFinite(condition.enduranceIndex) && condition.enduranceIndex >= 0);
    assert.ok(condition.disuseMin === null || (Number.isFinite(condition.disuseMin) && condition.disuseMin >= 0));
    if (round === 118) assertJsonValue(condition);
  }
  const final = app.gateway.getState().parts.muscleCondition;
  assertJsonValue(final);
  assert.equal(Number.isFinite(final.strengthIndex), true);
});
