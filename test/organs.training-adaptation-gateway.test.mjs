import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpoint, launch } from '../test-support/harness.mjs';
import { loadParameters } from '../lib/parameters.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const rootManifestPath = join(root, 'body-modules.json');
const roundMs = 60_000;
const sessionId = 'training-adaptation-session';

const BASELINE_CONDITION = {
  trainingLoad: 0,
  recoveryDebt: 0,
  strengthIndex: 1,
  enduranceIndex: 1,
  disuseMin: null,
};

const organ = (path) => `export * from ${JSON.stringify(new URL(`../organs/${path}`, import.meta.url).href)};`;

function scenario(name) {
  return JSON.parse(readFileSync(join(root, 'scenarios', `training-adaptation-${name}.json`), 'utf8'));
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function seedWith({ parameters, parts = {} } = {}) {
  return {
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts,
      profile: { weightKg: 75, heightCm: 170, timezoneOffsetMin: 0 },
    }),
    ...(parameters === undefined ? {} : { parameters }),
  };
}

function bootScenario(t, arm, { parameters = arm.parameters, statePath } = {}) {
  const startMs = Date.parse(arm.startTime);
  return launch(t, {
    ...(statePath === undefined
      ? {
        seed: {
          ...checkpoint({
            wallTimeMs: startMs,
            simulatedSeconds: 0,
            parts: {},
            profile: { weightKg: 75, heightCm: 170, timezoneOffsetMin: 0 },
          }),
          parameters: { ...parameters },
        },
      }
      : { statePath }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath: rootManifestPath,
      legacyStatePath: null,
      now: () => startMs,
    },
  });
}

async function runScenario(app, arm, { record = new Set(), upto = 360 } = {}) {
  const actionsByMinute = new Map();
  for (const action of arm.protocol?.actions ?? []) {
    const bucket = actionsByMinute.get(action.atMin) ?? [];
    bucket.push(action);
    actionsByMinute.set(action.atMin, bucket);
  }
  const observed = new Map();
  if (record.has(0)) observed.set(0, structuredClone(app.gateway.getState().parts));
  for (let round = 1; round <= upto; round += 1) {
    for (const action of actionsByMinute.get(round - 1) ?? []) {
      const response = await app.post('/actions', {
        ...action,
        id: `ta-${action.type}-${round}`,
        sessionId,
      });
      assert.equal(response.status, 202, await response.text());
    }
    assert.deepEqual(await app.tick(), { ran: true, failed: false }, `round ${round}`);
    if (record.has(round)) observed.set(round, structuredClone(app.gateway.getState().parts));
  }
  return observed;
}

test('three synthetic training-adaptation arms diverge during exercise, recovery and sustained adaptation in a real Gateway', async (t) => {
  const controlArm = scenario('control');
  const moderateArm = scenario('moderate');
  const excessArm = scenario('excess');
  for (const arm of [controlArm, moderateArm, excessArm]) {
    assert.equal(arm.source, null);
    assert.match(arm.note, /test-only/i);
    for (const id of [
      'muscleCondition.recoveryDebtAdaptationPenalty',
      'interoception.muscleFatigue.enduranceRelief',
      'interoception.muscleFatigue.recoveryDebtProlongation',
    ]) {
      assert.equal(typeof arm.parameters[id], 'number', `${arm.id}: ${id} explicit test-only override`);
    }
  }
  const observeMinutes = new Set(controlArm.observe.atMin);
  const control = await bootScenario(t, controlArm);
  const moderate = await bootScenario(t, moderateArm);
  const excess = await bootScenario(t, excessArm);
  const [controlStates, moderateStates, excessStates] = await Promise.all([
    runScenario(control, controlArm, { record: observeMinutes }),
    runScenario(moderate, moderateArm, { record: observeMinutes }),
    runScenario(excess, excessArm, { record: observeMinutes }),
  ]);

  // Initial state: all arms start from the same baseline and no exercise.
  for (const [label, states] of [['control', controlStates], ['moderate', moderateStates], ['excess', excessStates]]) {
    const initial = states.get(0);
    assert.deepEqual(initial.muscleCondition, BASELINE_CONDITION, `${label} initial condition`);
    assert.equal(initial.interoception.muscleFatigueMm, 0, `${label} initial fatigue`);
    assert.equal(initial.interoception.muscleFatigueAcuteMm, null, `${label} initial acute unset`);
    assert.equal(initial.physicalActivity.remainingExerciseMin, 0, `${label} initial activity`);
  }

  // Control arm stays inert during and after the 8 h window.
  for (const [minute, parts] of controlStates) {
    assert.deepEqual(parts.muscleCondition, BASELINE_CONDITION, `control minute ${minute}`);
    assert.equal(parts.interoception.muscleFatigueMm, 0, `control fatigue minute ${minute}`);
    assert.equal(parts.interoception.muscleFatigueAcuteMm, minute === 0 ? null : 0, `control acute minute ${minute}`);
    assert.equal(parts.physicalActivity.remainingExerciseMin, 0);
  }

  // During exercise: single-bout burden is reused (oxygen, energy, sweat, lung water,
  // glycogen, core temperature) and excess is larger than moderate on the same clock.
  const c11 = controlStates.get(11);
  const m11 = moderateStates.get(11);
  const e11 = excessStates.get(11);
  assert.ok(m11.muscleCondition.trainingLoad > 0 && m11.muscleCondition.recoveryDebt > 0);
  assert.ok(m11.muscleCondition.enduranceIndex > 1, 'moderate aerobic training raises enduranceIndex');
  assert.equal(m11.muscleCondition.strengthIndex, 1, 'aerobic-only training does not raise strengthIndex');
  assert.equal(m11.muscleCondition.disuseMin, 0);
  assert.ok(m11.interoception.muscleFatigueMm > 0);
  assert.ok(e11.muscleCondition.trainingLoad > m11.muscleCondition.trainingLoad);
  assert.ok(e11.muscleCondition.recoveryDebt > m11.muscleCondition.recoveryDebt);
  assert.ok(e11.interoception.muscleFatigueMm > m11.interoception.muscleFatigueMm);
  assert.ok(e11.physicalActivity.remainingExerciseMin > 0, 'excess 20-min bout is still active at minute 11');

  for (const [label, parts, baselineParts, factor] of [
    ['moderate', m11, c11, 1],
    ['excess', e11, c11, 1.5],
  ]) {
    assert.ok(parts.bloodOxygen.oxygenConsumptionMlMin > baselineParts.bloodOxygen.oxygenConsumptionMlMin, `${label} oxygen demand`);
    assert.ok(parts.energyBalance.expenditureEnergyKcal > baselineParts.energyBalance.expenditureEnergyKcal, `${label} energy expenditure`);
    assert.ok(parts.skin.sweatRequestMl > 0, `${label} sweat request`);
    assert.ok(parts.lungs.respiratoryWaterLossRequestMl > 0, `${label} lung water request`);
    assert.ok(parts.thermoregulation.coreTemperatureC > baselineParts.thermoregulation.coreTemperatureC, `${label} core temperature`);
    assert.ok(parts.muscleLimbs.glycogenConsumedG > 0, `${label} regional glycogen consumption`);
    assert.ok(parts.bodyFluid.waterVolumeMl < baselineParts.bodyFluid.waterVolumeMl, `${label} water loss`);
    assert.ok(parts.heart.heartRatePerMin > baselineParts.heart.heartRatePerMin, `${label} heart rate`);
    assertClose(parts.muscleLimbs.glycogenConsumedG, 0.15 * factor, `${label} glycogen consumed scales with load`);
  }
  assertClose(m11.bloodOxygen.oxygenConsumptionMlMin, 850, 'moderate oxygen demand');
  assertClose(e11.bloodOxygen.oxygenConsumptionMlMin, 1150, 'excess oxygen demand');
  assert.ok(e11.skin.sweatRequestMl > m11.skin.sweatRequestMl);
  assert.ok(e11.lungs.respiratoryWaterLossRequestMl > m11.lungs.respiratoryWaterLossRequestMl);
  assert.ok(e11.thermoregulation.coreTemperatureC > m11.thermoregulation.coreTemperatureC);
  assert.ok(e11.bodyFluid.waterVolumeMl < m11.bodyFluid.waterVolumeMl);

  // After the final bout and across sustained training: excess debt saturates, feedback
  // prolongs recovery, and adaptation is lower than the moderate arm.
  const m240 = moderateStates.get(240);
  const e240 = excessStates.get(240);
  assert.ok(e240.muscleCondition.recoveryDebt > m240.muscleCondition.recoveryDebt);
  assert.ok(e240.muscleCondition.trainingLoad > m240.muscleCondition.trainingLoad);
  assert.ok(e240.muscleCondition.enduranceIndex > 1 && m240.muscleCondition.enduranceIndex > 1);

  const m321 = moderateStates.get(321);
  const e321 = excessStates.get(321);
  assert.ok(e321.muscleCondition.trainingLoad > 0.9, 'excess load approaches saturation');
  assert.ok(e321.muscleCondition.recoveryDebt > 0.9, 'excess recovery debt approaches saturation');
  assert.ok(e321.interoception.muscleFatigueMm > 85, 'excess fatigue crosses the strong policy threshold');
  assert.ok(m321.interoception.muscleFatigueMm > 0 && m321.interoception.muscleFatigueMm < 40,
    'moderate fatigue stays well below the marked threshold');
  assert.ok(m321.muscleCondition.enduranceIndex > e321.muscleCondition.enduranceIndex,
    'recovery-debt adaptation penalty keeps excess long-term endurance below moderate');
  assert.ok(e321.muscleCondition.enduranceIndex > 1);
  assert.equal(e321.muscleCondition.strengthIndex, 1);
  assert.ok(e321.interoception.muscleFatigueMm > e321.interoception.muscleFatigueAcuteMm,
    'glycogen-depletion readout is added on top of stored acute fatigue');
  assert.equal(e321.physicalActivity.remainingExerciseMin, 0, 'final excess bout has completed');

  const m340 = moderateStates.get(340);
  const e340 = excessStates.get(340);
  const m360 = moderateStates.get(360);
  const e360 = excessStates.get(360);
  assert.ok(e340.interoception.muscleFatigueAcuteMm < e321.interoception.muscleFatigueAcuteMm,
    'next rounds consume the stored acute fatigue state to decay');
  assert.ok(e340.interoception.muscleFatigueAcuteMm > 0);
  assert.ok(e360.interoception.muscleFatigueMm > 65,
    'prolonged recovery leaves excess fatigue above the marked policy threshold after 39 min rest');
  assert.ok(m360.interoception.muscleFatigueMm < 40);
  assert.ok(e360.muscleCondition.recoveryDebt > m360.muscleCondition.recoveryDebt);
  assert.ok(m360.muscleCondition.enduranceIndex > e360.muscleCondition.enduranceIndex);
  assert.ok(e360.muscleCondition.enduranceIndex > 1);
  assert.ok(e360.muscleCondition.trainingLoad > m360.muscleCondition.trainingLoad);
  assert.equal(e360.physicalActivity.remainingExerciseMin, 0, 'no automatic exercise continues');
  assert.equal(e360.physicalActivity.activityKind, null);
  assert.equal(Object.keys(excess.state().actions).length, 6, 'only the six explicit actions were submitted');

  // Downstream consumer: the existing brainNotify policy reacts to the excess arm.
  const fatigueNotifications = (app) => app.gateway.getNotifications().filter((n) => n.text.includes('肌肉'));
  assert.equal(fatigueNotifications(control).length, 0);
  assert.equal(fatigueNotifications(moderate).length, 0);
  const excessFatigueNotifications = fatigueNotifications(excess);
  assert.ok(excessFatigueNotifications.length > 0, 'excess fatigue triggers brainNotify muscle-fatigue notices');
  assert.ok(excessFatigueNotifications.some((n) => n.mode === 'wake'), 'strong fatigue triggers a wake notice');

  // Persistence across restart: saved state continues without resetting or re-applying actions.
  const saved = structuredClone(excess.gateway.getState());
  await excess.gateway.stop();
  const restarted = await bootScenario(t, excessArm, { statePath: excess.statePath });
  const resumed = restarted.gateway.getState();
  assert.deepEqual(resumed.parts.muscleCondition, saved.parts.muscleCondition);
  assert.deepEqual(resumed.parts.interoception, saved.parts.interoception);
  assert.deepEqual(await restarted.tick(), { ran: true, failed: false });
  const next = restarted.gateway.getState().parts;
  assert.ok(next.muscleCondition.trainingLoad < saved.parts.muscleCondition.trainingLoad);
  assert.ok(next.muscleCondition.recoveryDebt < saved.parts.muscleCondition.recoveryDebt);
  assert.ok(next.interoception.muscleFatigueMm < saved.parts.interoception.muscleFatigueMm);
  assert.ok(next.interoception.muscleFatigueMm > 60);
});

test('feedback overrides act only through round-start muscleCondition readings and fall back neutral when absent', async (t) => {
  const modules = {
    'activity.mjs': organ('human-organs/skeletal-muscle/activity.ts'),
    'condition.mjs': organ('human-organs/skeletal-muscle/condition.ts'),
    'interoception.mjs': organ('human-organs/brain/interoception.ts'),
  };
  const bootFeedback = (t, { modules: mods = modules, parameters, parts = {} }) => launch(t, {
    modules: mods,
    seed: seedWith({ parameters, parts }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: { legacyStatePath: null, now: () => 0 },
  });
  const tickN = async (app, rounds) => {
    let result;
    for (let i = 0; i < rounds; i += 1) {
      result = await app.tick();
      assert.deepEqual(result, { ran: true, failed: false }, `round ${i + 1}`);
    }
    return app.gateway.getState().parts;
  };

  // enduranceRelief: a seeded high enduranceIndex halves the exercise gain with relief=1.
  const enduranceParts = {
    muscleCondition: {
      trainingLoad: 0,
      recoveryDebt: 0,
      strengthIndex: 1,
      enduranceIndex: 1.5,
      disuseMin: null,
    },
  };
  const reliefOff = await bootFeedback(t, {
    parameters: {},
    parts: enduranceParts,
  });
  const reliefOn = await bootFeedback(t, {
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': 1,
      'interoception.muscleFatigue.recoveryDebtProlongation': null,
    },
    parts: enduranceParts,
  });
  for (const app of [reliefOff, reliefOn]) {
    assert.equal(app.gateway.submitAction({
      id: 'relief-exercise',
      type: 'exercise',
      intensity: 1,
      durationMin: 10,
      exerciseKind: 'resistance',
    }).statusCode, 202);
  }
  const offParts = await tickN(reliefOff, 11);
  const onParts = await tickN(reliefOn, 11);
  assert.ok(offParts.interoception.muscleFatigueMm > 0);
  assertClose(
    onParts.interoception.muscleFatigueMm,
    offParts.interoception.muscleFatigueMm * 0.5,
    'relief=1 at enduranceIndex 1.5 halves acute fatigue gain',
    1e-9,
  );
  assert.deepEqual(onParts.muscleCondition, enduranceParts.muscleCondition,
    'unconfigured condition dynamics keep the seeded index unchanged');

  // recoveryDebtProlongation: a seeded debt of 1 doubles the 30-min half-time to 60 min.
  const debtParts = {
    muscleCondition: {
      trainingLoad: 0,
      recoveryDebt: 1,
      strengthIndex: 1,
      enduranceIndex: 1,
      disuseMin: null,
    },
    interoception: { muscleFatigueMm: 80, muscleFatigueAcuteMm: 80 },
  };
  const decayOff = await bootFeedback(t, { parameters: {}, parts: debtParts });
  const decayOn = await bootFeedback(t, {
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': null,
      'interoception.muscleFatigue.recoveryDebtProlongation': 1,
    },
    parts: debtParts,
  });
  const decayOff30 = await tickN(decayOff, 30);
  const decayOn30 = await tickN(decayOn, 30);
  assertClose(decayOff30.interoception.muscleFatigueAcuteMm, 40, 'null prolongation keeps 30-min half-time');
  assertClose(
    decayOn30.interoception.muscleFatigueAcuteMm,
    80 * Math.pow(0.5, 30 / 60),
    'prolongation=1 at debt 1 uses a 60-min half-time',
    1e-9,
  );
  assert.deepEqual(decayOn30.muscleCondition, debtParts.muscleCondition,
    'seeded debt persists when condition parameters are unset');

  // Missing muscleCondition (legacy/partial manifest): fallback index=1, debt=0 leaves old formula intact.
  const partialModules = {
    'activity.mjs': organ('human-organs/skeletal-muscle/activity.ts'),
    'interoception.mjs': organ('human-organs/brain/interoception.ts'),
  };
  const fallbackOff = await bootFeedback(t, {
    modules: partialModules,
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': null,
      'interoception.muscleFatigue.recoveryDebtProlongation': null,
    },
  });
  const fallbackOn = await bootFeedback(t, {
    modules: partialModules,
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': 1,
      'interoception.muscleFatigue.recoveryDebtProlongation': 1,
    },
  });
  for (const app of [fallbackOff, fallbackOn]) {
    assert.equal(app.gateway.submitAction({
      id: 'fallback-exercise',
      type: 'exercise',
      intensity: 0.8,
      durationMin: 10,
      exerciseKind: 'aerobic',
    }).statusCode, 202);
  }
  const fallbackOffParts = await tickN(fallbackOff, 12);
  const fallbackOnParts = await tickN(fallbackOn, 12);
  assert.ok(fallbackOffParts.interoception.muscleFatigueMm > 0);
  assert.deepEqual(fallbackOnParts.interoception, fallbackOffParts.interoception,
    'absent muscleCondition uses neutral fallback and preserves the old fatigue trajectory');
});

test('default root Gateway keeps the new parameters unset and matches explicit null overrides', async (t) => {
  const bootDefault = async (parameters) => {
    const seed = parameters === undefined
      ? checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {}, profile: { timezoneOffsetMin: 0 } })
      : seedWith({ parameters });
    const app = await launch(t, {
      seed,
      heartbeatIntervalMs: roundMs,
      autoTick: false,
      gatewayOptions: {
        manifestPath: rootManifestPath,
        legacyStatePath: null,
        now: () => 0,
      },
    });
    assert.equal(app.gateway.submitAction({
      id: 'default-exercise',
      type: 'exercise',
      intensity: 0.8,
      durationMin: 10,
      exerciseKind: 'aerobic',
    }).statusCode, 202);
    for (let round = 0; round < 12; round += 1) {
      assert.deepEqual(await app.tick(), { ran: true, failed: false });
    }
    return app.gateway.getState().parts;
  };

  const defaultParts = await bootDefault(undefined);
  const nullParts = await bootDefault({
    'muscleCondition.recoveryDebtAdaptationPenalty': null,
    'interoception.muscleFatigue.enduranceRelief': null,
    'interoception.muscleFatigue.recoveryDebtProlongation': null,
  });
  assert.deepEqual(defaultParts.muscleCondition, BASELINE_CONDITION,
    'unset condition parameters leave baseline state');
  assert.ok(defaultParts.interoception.muscleFatigueMm > 0);
  assert.deepEqual(nullParts.muscleCondition, defaultParts.muscleCondition);
  assert.deepEqual(nullParts.interoception, defaultParts.interoception);
  assert.deepEqual(defaultParts.physicalActivity, nullParts.physicalActivity);
  assert.equal(loadParameters(new URL('../organs/human-organs/brain/interoception.parameters.json', import.meta.url))['interoception.muscleFatigue.enduranceRelief'], null);
  assert.equal(loadParameters(new URL('../organs/human-organs/skeletal-muscle/condition.parameters.json', import.meta.url))['muscleCondition.recoveryDebtAdaptationPenalty'], null);
});
