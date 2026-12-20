import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJsonValue } from '../json-safe.js';
import { createBody } from '../gateway/creation.js';
import { buildRecordedNutritionFromIntake } from '../lib/intake.js';
import { buildControlCreationSpec } from '../tools/verify-m6-insulin-response.mjs';
import { checkpoint, copyManifest, launch, makeTempDir } from '../test-support/harness.mjs';

const rootManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const lipidManifestPath = fileURLToPath(new URL('../organs/presets/human-lipid/body-modules.json', import.meta.url));
const roundMs = 60_000;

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
    },
  });
}

function seedBody({
  profile = { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
  parts = {},
  parameters,
} = {}) {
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

const eatKnown = (id, energyKcal = 500, extra = {}) => ({
  id,
  type: 'eat',
  volumeMl: 300,
  energyKcal,
  mealKind: 'solid',
  ...extra,
});

function eatEstimated(id, energyKcal = 300) {
  const base = { id, type: 'eat', volumeMl: 250, energyKcal, mealKind: 'mixed' };
  return {
    ...base,
    recordedNutrition: buildRecordedNutritionFromIntake(base, { source: 'llm' }),
  };
}

function writeManifestWithoutEnergyBalance(dir) {
  return copyManifest(dir, rootManifestPath, {
    filterScripts: (entry) => !entry.endsWith('/energyBalance.ts')
      && !entry.includes('/energy-balance/energy-balance.ts'),
  });
}

test('default root Gateway records intake and expenditure without inventing slow mass or fat oxidation', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const withoutEnergyManifest = writeManifestWithoutEnergyBalance(dir);

  const body = await boot(t, {
    seed: seedBody({ profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 } }),
  });
  const control = await boot(t, {
    manifestPath: withoutEnergyManifest,
    seed: seedBody({ profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 } }),
  });

  const initial = body.gateway.getState().parts;
  assert.deepEqual(initial.energyBalance, {
    intakeEnergyKcal: 0,
    estimatedIntakeEnergyKcal: 0,
    unaccountedIntakeCount: 0,
    expenditureEnergyKcal: 0,
    adaptiveThermogenesisKcal: null,
    totalExpenditureEnergyKcal: 0,
    netEnergyKcal: 0,
    cumulativeEnergyBalanceKcal: 0,
    unallocatedEnergyKcal: 0,
    restingEnergyKcal: null,
    activityEnergyKcal: null,
    digestionEnergyKcal: null,
    slowFatMassKg: 15,
    slowLeanMassKg: 60,
    slowBodyMassKg: 75,
    slowMassChangeKg: 0,
    leptinRelative: null,
    fatOxidationKcal: null,
    fatOxidationShare: null,
    substrateUnassignedKcal: 0,
    fatOxidizedG: null,
    rqProxy: null,
    cumulativeFatOxidationKcal: null,
  });

  const startOxygen = initial.bloodOxygen.oxygenConsumptionMlMin;
  const actions = [
    eatKnown('known-meal', 500, { durationMin: 12 }),
    eatEstimated('estimated-meal', 300),
    { id: 'plain-water', type: 'drink', volumeMl: 250 },
    { id: 'zero-drink', type: 'drink', volumeMl: 250, energyKcal: 0 },
    { id: 'bad-meal', type: 'eat', volumeMl: 100, energyKcal: -5, mealKind: 'solid' },
  ];
  for (const action of actions) {
    await postAction(body, action);
    await postAction(control, action);
  }

  const round1 = await tick(body);
  await tick(control);
  const energy1 = round1.parts.energyBalance;
  assertJsonValue(energy1);
  assert.equal(energy1.intakeEnergyKcal, 800);
  assert.equal(energy1.estimatedIntakeEnergyKcal, 300);
  assert.equal(energy1.unaccountedIntakeCount, 1);
  const expenditure1 = startOxygen * 0.005 * 1;
  assertClose(energy1.expenditureEnergyKcal, expenditure1, 'round 1 expenditure');
  assert.equal(energy1.adaptiveThermogenesisKcal, null, 'adaptive thermogenesis disabled by default');
  assertClose(energy1.totalExpenditureEnergyKcal, expenditure1, 'round 1 total equals raw expenditure');
  assertClose(energy1.netEnergyKcal, 800 - expenditure1, 'round 1 net');
  assertClose(energy1.cumulativeEnergyBalanceKcal, 800 - expenditure1, 'round 1 cumulative');
  assertClose(energy1.unallocatedEnergyKcal, 800 - expenditure1, 'round 1 unallocated');
  assert.equal(energy1.slowFatMassKg, 15);
  assert.equal(energy1.slowLeanMassKg, 60);
  assert.equal(energy1.slowBodyMassKg, 75);
  assert.equal(energy1.slowMassChangeKg, 0);
  assert.equal(energy1.leptinRelative, null, 'unconfigured leptin proxy is null');
  assert.equal(energy1.restingEnergyKcal, null);
  assert.equal(energy1.activityEnergyKcal, null);
  assert.equal(energy1.digestionEnergyKcal, null);
  assert.equal(energy1.fatOxidationKcal, null);
  assert.equal(energy1.fatOxidationShare, null);
  assertClose(energy1.substrateUnassignedKcal, expenditure1, 'round 1 substrate unassigned');
  assert.equal(energy1.fatOxidizedG, null);
  assert.equal(energy1.rqProxy, null);
  assert.equal(energy1.cumulativeFatOxidationKcal, null);

  const round2 = await tick(body);
  await tick(control);
  const energy2 = round2.parts.energyBalance;
  assert.equal(energy2.intakeEnergyKcal, 0, 'durationMin meal is counted only in its first effective round');
  assert.equal(energy2.estimatedIntakeEnergyKcal, 0);
  assert.equal(energy2.unaccountedIntakeCount, 0);
  const expenditure2 = round1.parts.bloodOxygen.oxygenConsumptionMlMin * 0.005 * 1;
  assertClose(energy2.expenditureEnergyKcal, expenditure2, 'round 2 expenditure');
  assert.equal(energy2.adaptiveThermogenesisKcal, null, 'adaptive thermogenesis stays disabled');
  assertClose(energy2.totalExpenditureEnergyKcal, expenditure2, 'round 2 total equals raw expenditure');
  assertClose(energy2.netEnergyKcal, -expenditure2, 'round 2 net');
  assertClose(
    energy2.cumulativeEnergyBalanceKcal,
    energy1.cumulativeEnergyBalanceKcal - expenditure2,
    'round 2 cumulative',
  );
  assert.equal(energy2.slowFatMassKg, 15);
  assert.equal(energy2.slowLeanMassKg, 60);
  assert.equal(energy2.slowMassChangeKg, 0);
  assert.equal(energy2.leptinRelative, null, 'unconfigured leptin proxy stays null');
  assert.equal(energy2.restingEnergyKcal, null);
  assert.equal(energy2.activityEnergyKcal, null);
  assert.equal(energy2.digestionEnergyKcal, null);
  assert.equal(energy2.fatOxidationKcal, null);
  assert.equal(energy2.cumulativeFatOxidationKcal, null);

  const { energyBalance: _energyBalance, ...existingParts } = round2.parts;
  assert.deepEqual(
    existingParts,
    control.gateway.getState().parts,
    'the energyBalance module must not perturb any existing part trajectory',
  );

  const state = await body.get('/state');
  assert.equal(state.status, 200);
  assert.deepEqual((await state.json()).parts.energyBalance, energy2);
  const capabilities = body.gateway.getCapabilities();
  assert.ok(capabilities.eat.includes('energyBalance'));
  assert.ok(capabilities.drink.includes('energyBalance'));
  assert.deepEqual(body.gateway.getNotifications(), []);
});

test('legacy archive backfills energyBalance, durations count once, and restart preserves cumulative state', async (t) => {
  const legacy = {
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parts: {
        bodyFluid: { waterVolumeMl: 28750 },
        glucose: { glucoseMassG: 12, concentrationMgDl: 85 },
      },
    }),
  };
  let app = await boot(t, { seed: legacy });
  const start = app.gateway.getState();
  assert.equal(start.simulatedSeconds, 0);
  assert.equal(start.parts.energyBalance.slowFatMassKg, 15);
  assert.equal(start.parts.energyBalance.slowLeanMassKg, 60);
  assert.equal(start.parts.energyBalance.slowBodyMassKg, 75);
  assert.equal(start.parts.energyBalance.slowMassChangeKg, 0);
  assert.equal(start.parts.energyBalance.leptinRelative, null);
  assert.equal(start.parts.energyBalance.adaptiveThermogenesisKcal, null);
  assert.equal(start.parts.energyBalance.totalExpenditureEnergyKcal, 0);
  assert.equal(start.parts.bodyFluid.waterVolumeMl, 28750);
  assert.equal(start.parts.glucose.glucoseMassG, 12);
  assert.equal(start.parts.glucose.concentrationMgDl, 85);

  await postAction(app, eatKnown('legacy-meal', 600, { durationMin: 15 }));
  const first = await tick(app);
  const energy1 = first.parts.energyBalance;
  assert.equal(energy1.intakeEnergyKcal, 600);
  assert.equal(energy1.unaccountedIntakeCount, 0);
  const expenditure1 = start.parts.bloodOxygen.oxygenConsumptionMlMin * 0.005 * 1;
  assertClose(energy1.expenditureEnergyKcal, expenditure1, 'legacy first expenditure');
  assert.equal(energy1.adaptiveThermogenesisKcal, null);
  assertClose(energy1.totalExpenditureEnergyKcal, expenditure1, 'legacy first total equals raw expenditure');
  assertClose(energy1.cumulativeEnergyBalanceKcal, 600 - expenditure1, 'legacy first cumulative');
  assert.equal(energy1.slowFatMassKg, 15);
  assert.equal(energy1.slowMassChangeKg, 0);
  assert.equal(energy1.fatOxidationKcal, null);

  const second = await tick(app);
  const energy2 = second.parts.energyBalance;
  assert.equal(energy2.intakeEnergyKcal, 0, 'durationMin action must not re-count on the next round');
  assert.equal(energy2.unaccountedIntakeCount, 0);
  assertClose(
    energy2.cumulativeEnergyBalanceKcal,
    energy1.cumulativeEnergyBalanceKcal - first.parts.bloodOxygen.oxygenConsumptionMlMin * 0.005 * 1,
    'legacy second cumulative uses committed round-start blood oxygen',
  );

  const savedBeforeRestart = JSON.parse(readFileSync(app.statePath, 'utf8'));
  await app.gateway.stop();
  app = await boot(t, { statePath: app.statePath });
  const restarted = app.gateway.getState();
  assert.equal(restarted.simulatedSeconds, 120);
  assert.deepEqual(restarted.parts.energyBalance, savedBeforeRestart.snapshot.parts.energyBalance);

  const third = await tick(app);
  const energy3 = third.parts.energyBalance;
  assert.equal(energy3.intakeEnergyKcal, 0);
  assert.equal(energy3.fatOxidationKcal, null);
  assert.ok(energy3.cumulativeEnergyBalanceKcal < energy2.cumulativeEnergyBalanceKcal);
  assert.equal(energy3.slowFatMassKg, 15);
});

test('slow tissue conversion in the real Gateway is bounded by configured rates, conserves energy, and survives restart', async (t) => {
  const parameters = {
    'energyBalance.kcalPerKgFatMass': 9000,
    'energyBalance.kcalPerKgLeanMass': 1800,
    'energyBalance.fatShareOfSurplus': 0.7,
    'energyBalance.fatShareOfDeficit': 0.8,
    'energyBalance.maxFatGainKgPerDay': 1000,
    'energyBalance.maxFatLossKgPerDay': 1000,
    'energyBalance.maxLeanGainKgPerDay': 1000,
    'energyBalance.maxLeanLossKgPerDay': 1000,
  };
  const app = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters,
    }),
  });
  const startOxygen = app.gateway.getState().parts.bloodOxygen.oxygenConsumptionMlMin;
  await postAction(app, eatKnown('surplus-meal', 500));
  const round1 = await tick(app);
  const energy1 = round1.parts.energyBalance;
  const net1 = 500 - startOxygen * 0.005;
  const fatGain = net1 * 0.7 / 9000;
  const leanGain = net1 * 0.3 / 1800;
  assertClose(energy1.netEnergyKcal, net1, 'slow net');
  assertClose(energy1.slowFatMassKg, 15 + fatGain, 'slow fat gain');
  assertClose(energy1.slowLeanMassKg, 60 + leanGain, 'slow lean gain');
  assertClose(energy1.slowBodyMassKg, 75 + fatGain + leanGain, 'slow body mass');
  assertClose(energy1.slowMassChangeKg, fatGain + leanGain, 'slow mass change');
  assertClose(energy1.unallocatedEnergyKcal, 0, 'unlimited slow allocation fully allocates', 1e-8);
  assertClose(
    energy1.unallocatedEnergyKcal
      + (energy1.slowFatMassKg - 15) * 9000
      + (energy1.slowLeanMassKg - 60) * 1800,
    energy1.netEnergyKcal,
    'gateway slow conservation',
  );
  assertJsonValue(energy1);

  const limitedApp = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: {
        ...parameters,
        'energyBalance.maxFatGainKgPerDay': 0.001,
        'energyBalance.maxLeanGainKgPerDay': 0.002,
      },
    }),
  });
  await postAction(limitedApp, eatKnown('limited-meal', 500));
  const limited = (await tick(limitedApp)).parts.energyBalance;
  const dtDay = 1 / 1440;
  assertClose(limited.slowFatMassKg - 15, 0.001 * dtDay, 'fat rate limit in gateway');
  assertClose(limited.slowLeanMassKg - 60, 0.002 * dtDay, 'lean rate limit in gateway');
  const allocated = 0.001 * dtDay * 9000 + 0.002 * dtDay * 1800;
  assertClose(limited.unallocatedEnergyKcal, limited.netEnergyKcal - allocated, 'rate-limited unallocated');
  assert.ok(limited.unallocatedEnergyKcal > 0);

  const saved = JSON.parse(readFileSync(app.statePath, 'utf8'));
  await app.gateway.stop();
  const restarted = await boot(t, { statePath: app.statePath });
  const restartedState = restarted.gateway.getState();
  assert.deepEqual(restartedState.parts.energyBalance, saved.snapshot.parts.energyBalance);
  const next = await tick(restarted);
  assert.ok(next.parts.energyBalance.slowMassChangeKg < energy1.slowMassChangeKg, 'deficit round reduces slow mass');
  assertClose(
    next.parts.energyBalance.unallocatedEnergyKcal
      + (next.parts.energyBalance.slowFatMassKg - energy1.slowFatMassKg) * 9000
      + (next.parts.energyBalance.slowLeanMassKg - energy1.slowLeanMassKg) * 1800,
    next.parts.energyBalance.netEnergyKcal,
    'restarted conservation',
  );

  const unknownBodyFat = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: null, timezoneOffsetMin: 0 },
      parameters,
    }),
  });
  await postAction(unknownBodyFat, eatKnown('unknown-bf-meal', 400));
  const unknown = (await tick(unknownBodyFat)).parts.energyBalance;
  assert.equal(unknown.slowFatMassKg, null);
  assert.equal(unknown.slowLeanMassKg, null);
  assert.equal(unknown.slowBodyMassKg, null);
  assert.equal(unknown.slowMassChangeKg, null);
  assertClose(unknown.unallocatedEnergyKcal, unknown.netEnergyKcal, 'unknown body fat unallocated = net');
});

test('fat oxidation in the real Gateway decomposes expenditure, follows round-start drivers, and keeps RQ and cumulative across restart', async (t) => {
  const parameters = {
    'energyBalance.fatOxidationShareBase': 0.2,
    'energyBalance.fatOxidationActivityPeakIntensity': 0.5,
    'energyBalance.fatOxidationActivityGainBelowPeak': 0.4,
    'energyBalance.fatOxidationActivityLossAbovePeak': 0.2,
    'energyBalance.kcalPerKgFatMass': 9000,
    'energyBalance.weirO2KcalPerL': 3.941,
    'energyBalance.weirCo2KcalPerL': 1.106,
    'energyBalance.rqFat': 0.7,
    'energyBalance.rqCarb': 1,
  };
  const app = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters,
    }),
  });
  const initial = app.gateway.getState().parts;
  assert.equal(initial.bloodOxygen.oxygenConsumptionMlMin, 250);

  const rqFor = (share) => {
    const eFat = 3.941 + 1.106 * 0.7;
    const eCarb = 3.941 + 1.106 * 1;
    const fatWeight = share / eFat;
    const carbWeight = (1 - share) / eCarb;
    const o2FatShare = fatWeight / (fatWeight + carbWeight);
    return 0.7 * o2FatShare + 1 * (1 - o2FatShare);
  };

  const round1 = await tick(app);
  const energy1 = round1.parts.energyBalance;
  assertClose(energy1.expenditureEnergyKcal, 1.25, 'round 1 expenditure');
  assertClose(energy1.fatOxidationShare, 0.2, 'round 1 share');
  assertClose(energy1.fatOxidationKcal, 0.25, 'round 1 fat kcal');
  assertClose(energy1.substrateUnassignedKcal, 1, 'round 1 unassigned');
  assertClose(energy1.fatOxidizedG, 0.25 / 9, 'round 1 fat grams');
  assertClose(energy1.rqProxy, rqFor(0.2), 'round 1 rq');
  assert.ok(energy1.rqProxy > 0.7 && energy1.rqProxy < 1);
  assertClose(energy1.cumulativeFatOxidationKcal, 0.25, 'round 1 cumulative fat oxidation');
  assertClose(energy1.netEnergyKcal, -1.25, 'fat oxidation does not change net energy');
  assertClose(energy1.unallocatedEnergyKcal, -1.25, 'fat oxidation does not change unallocated');
  assert.equal(energy1.slowFatMassKg, 15);
  assert.equal(energy1.slowLeanMassKg, 60);

  await postAction(app, { id: 'exercise-1', type: 'exercise', intensity: 1, durationMin: 5 });
  const round2 = await tick(app);
  assert.equal(round2.parts.physicalActivity.remainingExerciseMin, 5);
  assert.equal(round2.parts.physicalActivity.intensity, 1);
  assertClose(round2.parts.energyBalance.fatOxidationShare, 0.2, 'exercise writes after the round-start snapshot');
  assertClose(round2.parts.bloodOxygen.oxygenConsumptionMlMin, 250, 'oxygen demand also lags one round');

  const round3 = await tick(app);
  const energy3 = round3.parts.energyBalance;
  const activeShare = 0.2 + (0.4 * 0.5 - 0.2 * 0.5);
  assertClose(energy3.fatOxidationShare, activeShare, 'activity above peak share');
  assertClose(energy3.substrateUnassignedKcal, 1.25 - 1.25 * activeShare, 'activity unassigned');
  assertClose(energy3.rqProxy, rqFor(activeShare), 'activity rq');
  assertClose(energy3.expenditureEnergyKcal, 1.25, 'oxygen demand still from prior round');
  assertClose(round3.parts.bloodOxygen.oxygenConsumptionMlMin, 1250, 'activity increases oxygen demand');

  const round4 = await tick(app);
  const energy4 = round4.parts.energyBalance;
  assertClose(energy4.expenditureEnergyKcal, 1250 * 0.005, 'increased oxygen demand reaches expenditure');
  assertClose(energy4.fatOxidationKcal, 6.25 * activeShare, 'increased expenditure fat kcal');
  assertClose(
    energy4.cumulativeFatOxidationKcal,
    round1.parts.energyBalance.cumulativeFatOxidationKcal
      + round2.parts.energyBalance.fatOxidationKcal
      + energy3.fatOxidationKcal
      + energy4.fatOxidationKcal,
    'cumulative fat oxidation through activity',
  );

  await postAction(app, { id: 'stop-1', type: 'stop_exercise' });
  const round5 = await tick(app);
  assert.equal(round5.parts.physicalActivity.remainingExerciseMin, 0);
  assertClose(round5.parts.energyBalance.fatOxidationShare, activeShare, 'stop action writes after round-start');
  const round6 = await tick(app);
  const energy6 = round6.parts.energyBalance;
  assertClose(energy6.fatOxidationShare, 0.2, 'share returns to base after activity clears');
  assertClose(energy6.expenditureEnergyKcal, 6.25, 'oxygen demand still carries one round of activity');
  assertClose(round6.parts.bloodOxygen.oxygenConsumptionMlMin, 250, 'oxygen demand returns to rest');
  const round7 = await tick(app);
  assertClose(round7.parts.energyBalance.expenditureEnergyKcal, 1.25, 'expenditure returns to rest');

  const saved = JSON.parse(readFileSync(app.statePath, 'utf8'));
  await app.gateway.stop();
  const restarted = await boot(t, { statePath: app.statePath });
  assert.deepEqual(restarted.gateway.getState().parts.energyBalance, saved.snapshot.parts.energyBalance);
  const afterRestart = await tick(restarted);
  assertClose(
    afterRestart.parts.energyBalance.cumulativeFatOxidationKcal,
    saved.snapshot.parts.energyBalance.cumulativeFatOxidationKcal + afterRestart.parts.energyBalance.fatOxidationKcal,
    'cumulative fat oxidation continues after restart',
  );
});

test('a failed batch retry rolls back energyBalance and counts the same meal only once', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const countPath = join(dir, 'flaky-count');
  const energyUrl = new URL(
    '../organs/human-compartments/energy-balance/energy-balance.ts',
    import.meta.url,
  ).href;
  const app = await launch(t, {
    seed: checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      profile: { timezoneOffsetMin: 0 },
    }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    modules: {
      'energy.mjs': `export * from '${energyUrl}';`,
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
          if (count === 1) throw new Error('planned energyBalance retry failure');
        }
      `,
    },
    gatewayOptions: { now: () => 0 },
  });

  await postAction(app, eatKnown('retry-meal', 500));
  const failed = await app.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const afterFailure = JSON.parse(readFileSync(app.statePath, 'utf8'));
  assert.equal(afterFailure.snapshot.simulatedSeconds, 0);
  assert.equal(afterFailure.snapshot.parts.energyBalance.cumulativeEnergyBalanceKcal, 0);
  assert.equal(app.gateway.getReceipt('retry-meal').status, 'queued');

  const retried = await tick(app);
  const energy = retried.parts.energyBalance;
  assertJsonValue(energy);
  assert.equal(energy.intakeEnergyKcal, 500);
  assert.equal(energy.expenditureEnergyKcal, 0);
  assert.equal(energy.netEnergyKcal, 500);
  assert.equal(energy.cumulativeEnergyBalanceKcal, 500, 'retry commits the meal once, not twice');
  assert.equal(energy.unallocatedEnergyKcal, 500);
  assert.equal(energy.fatOxidationKcal, null);
  assert.equal(retried.simulatedSeconds, 60);
  assert.equal(app.gateway.getReceipt('retry-meal').status, 'applied');

  const next = await tick(app);
  assert.equal(next.parts.energyBalance.intakeEnergyKcal, 0);
  assert.equal(next.parts.energyBalance.cumulativeEnergyBalanceKcal, 500);
  assert.equal(next.simulatedSeconds, 120);
});

test('human-lipid preset mounts energyBalance alongside the short-term adipose ledger without linking them', async (t) => {
  const app = await boot(t, {
    manifestPath: lipidManifestPath,
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: { 'thermoregulation.circadianAmplitudeC': 0 },
    }),
  });
  const state = app.gateway.getState().parts;
  assert.equal(state.energyBalance.slowFatMassKg, 15);
  assert.equal(state.energyBalance.slowLeanMassKg, 60);
  const startOxygen = state.bloodOxygen.oxygenConsumptionMlMin;
  await postAction(app, {
    id: 'lipid-drink',
    type: 'drink',
    volumeMl: 240,
    energyKcal: 220,
    carbohydrateG: 6,
    fatG: 18,
    durationMin: 3,
  });
  const round1 = await tick(app);
  const energy1 = round1.parts.energyBalance;
  assert.equal(energy1.intakeEnergyKcal, 220);
  assert.equal(energy1.fatOxidationKcal, null);
  assertClose(energy1.expenditureEnergyKcal, startOxygen * 0.005, 'lipid expenditure');
  assertClose(energy1.netEnergyKcal, 220 - startOxygen * 0.005, 'lipid net');
  assert.ok(round1.parts.stomach.explicitFatIntakeG > 0);
  assert.ok(round1.parts.adipose.storedTgG > 0 && round1.parts.adipose.storedTgG <= 60);

  const round2 = await tick(app);
  assert.equal(round2.parts.energyBalance.intakeEnergyKcal, 0);
  assert.equal(round2.parts.energyBalance.fatOxidationKcal, null);
  assert.equal(round2.parts.energyBalance.slowFatMassKg, 15);
  assert.equal(round2.parts.energyBalance.slowLeanMassKg, 60);
  assert.ok(round2.parts.intestinalLipid.lumenTgG > 0);
});

const RESTING_PARAMS = {
  'energyBalance.restingKcalPerKgFfmPerDay': 30,
  'energyBalance.restingKcalPerKgFatMassPerDay': 5,
  'energyBalance.restingInterceptKcalPerDay': 100,
};

const LEPTIN_PARAMS = {
  'energyBalance.leptinReferenceFatKg': 16,
  'energyBalance.leptinAdiposityGain': 0.75,
  'energyBalance.leptinMaxRelative': 2.5,
};

function structuredResting(fatMassKg, leanMassKg, modifier = 1) {
  return (30 * leanMassKg + 5 * fatMassKg + 100) * (1 / 1440) * modifier;
}

test('structured resting in the real Gateway conserves components and leaves unrelated trajectories unchanged', async (t) => {
  const profile = { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 };
  const structured = await boot(t, {
    seed: seedBody({ profile, parameters: RESTING_PARAMS }),
  });
  const legacy = await boot(t, {
    seed: seedBody({ profile }),
  });
  const initial = structured.gateway.getState().parts.energyBalance;
  assert.equal(initial.slowFatMassKg, 15);
  assert.equal(initial.slowLeanMassKg, 60);
  assert.equal(initial.restingEnergyKcal, null, 'initial state keeps legacy nulls');

  const actions = [
    eatKnown('structured-mode-meal', 500, { durationMin: 10 }),
    { id: 'structured-mode-exercise', type: 'exercise', intensity: 0.5, durationMin: 20 },
  ];
  for (const action of actions) {
    await postAction(structured, action);
    await postAction(legacy, action);
  }

  for (let round = 1; round <= 8; round += 1) {
    const previousOxygen = structured.gateway.getState().parts.bloodOxygen;
    const structuredRound = await tick(structured);
    const legacyRound = await tick(legacy);
    const energy = structuredRound.parts.energyBalance;
    assertJsonValue(energy);
    const expectedResting = structuredResting(15, 60, previousOxygen.basalOxygenModifier);
    const expectedActivity = previousOxygen.activityOxygenDemandMlMin * 0.005;
    const expectedDigestion = previousOxygen.digestionOxygenDemandMlMin * 0.005;
    assertClose(energy.restingEnergyKcal, expectedResting, `round ${round} resting`);
    assertClose(energy.activityEnergyKcal, expectedActivity, `round ${round} activity`);
    assertClose(energy.digestionEnergyKcal, expectedDigestion, `round ${round} digestion`);
    assertClose(
      energy.restingEnergyKcal + energy.activityEnergyKcal + energy.digestionEnergyKcal,
      energy.expenditureEnergyKcal,
      `round ${round} component sum`,
    );
    assertClose(
      energy.expenditureEnergyKcal,
      expectedResting + expectedActivity + expectedDigestion,
      `round ${round} expenditure`,
    );
    assertClose(
      energy.netEnergyKcal,
      energy.intakeEnergyKcal - energy.expenditureEnergyKcal,
      `round ${round} net`,
    );
    assertClose(energy.unallocatedEnergyKcal, energy.netEnergyKcal, `round ${round} unallocated`);
    assertClose(energy.substrateUnassignedKcal, energy.expenditureEnergyKcal, `round ${round} substrate unassigned`);
    assert.equal(energy.slowFatMassKg, 15, `round ${round} slow fat`);
    assert.equal(energy.slowLeanMassKg, 60, `round ${round} slow lean`);
    assert.equal(energy.fatOxidationKcal, null, `round ${round} fat oxidation disabled`);

    const legacyEnergy = legacyRound.parts.energyBalance;
    assert.equal(legacyEnergy.restingEnergyKcal, null, `round ${round} legacy resting null`);
    assert.equal(legacyEnergy.activityEnergyKcal, null, `round ${round} legacy activity null`);
    assert.equal(legacyEnergy.digestionEnergyKcal, null, `round ${round} legacy digestion null`);
    assertClose(
      legacyEnergy.netEnergyKcal,
      legacyEnergy.intakeEnergyKcal - legacyEnergy.expenditureEnergyKcal,
      `round ${round} legacy net`,
    );

    for (const part of [
      'bloodOxygen',
      'thermoregulation',
      'lungsVentilation',
      'heart',
      'blood',
      'bodyComposition',
      'bodyFluid',
      'sleep',
      'thyroid',
    ]) {
      assert.deepEqual(
        structuredRound.parts[part],
        legacyRound.parts[part],
        `round ${round}: ${part} must not change with energyBalance mode`,
      );
    }
  }

  assert.equal(structured.gateway.getState().parts.energyBalance.intakeEnergyKcal, 0, 'meal counted once');
  assert.deepEqual(structured.gateway.getNotifications(), []);
});

test('structured resting reflects equal-weight profiles with different body fat split', async (t) => {
  const leanApp = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: RESTING_PARAMS,
    }),
  });
  const fattyApp = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 30, timezoneOffsetMin: 0 },
      parameters: RESTING_PARAMS,
    }),
  });
  const leanRound = await tick(leanApp);
  const fattyRound = await tick(fattyApp);
  const lean = leanRound.parts.energyBalance;
  const fatty = fattyRound.parts.energyBalance;
  assert.equal(lean.slowFatMassKg, 15);
  assert.equal(lean.slowLeanMassKg, 60);
  assert.equal(fatty.slowFatMassKg, 22.5);
  assert.equal(fatty.slowLeanMassKg, 52.5);
  assertClose(lean.restingEnergyKcal, structuredResting(15, 60), 'lean resting');
  assertClose(fatty.restingEnergyKcal, structuredResting(22.5, 52.5), 'fatty resting');
  assertClose(lean.activityEnergyKcal, 0, 'lean activity');
  assertClose(fatty.digestionEnergyKcal, 0, 'fatty digestion');
  assertClose(lean.expenditureEnergyKcal, lean.restingEnergyKcal, 'lean expenditure');
  assertClose(fatty.expenditureEnergyKcal, fatty.restingEnergyKcal, 'fatty expenditure');
  assert.ok(
    lean.restingEnergyKcal > fatty.restingEnergyKcal,
    'with a higher FFM coefficient, the leaner profile has the higher resting expenditure',
  );
  assert.equal(
    leanRound.parts.bodyFluid.waterVolumeMl,
    fattyRound.parts.bodyFluid.waterVolumeMl,
    'structured energy expenditure does not alter body water',
  );
  assert.equal(leanRound.parts.bodyComposition.fatFreeMassKg, 60);
  assert.equal(fattyRound.parts.bodyComposition.fatFreeMassKg, 52.5);
  assert.equal(leanRound.parts.bodyComposition.fatMassKg, 15);
  assert.equal(fattyRound.parts.bodyComposition.fatMassKg, 22.5);
});

test('structured resting applies seeded T4 and sleep modulation once without touching thermoregulation', async (t) => {
  const profile = { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 };
  const seededParts = () => ({
    thyroid: { thyroxineRelative: 2 },
    sleep: {
      sleeping: true,
      sleepPressureMm: 80,
      sleepDurationMin: 180,
      sleepStage: 'deep',
      sleepInertiaMm: 0,
      wakeEvent: 'none',
      sleepOnsetDriveMm: 0,
    },
    bloodOxygen: {
      oxygenConsumptionMlMin: 250,
      oxygenSupplyMlMin: 250,
      spo2Percent: 97,
      oxygenDeficit: 0,
      basalOxygenDemandMlMin: 250,
      activityOxygenDemandMlMin: 0,
      digestionOxygenDemandMlMin: 0,
      basalOxygenModifier: 1,
    },
  });
  const structured = await boot(t, {
    seed: seedBody({ profile, parts: seededParts(), parameters: RESTING_PARAMS }),
  });
  const legacy = await boot(t, {
    seed: seedBody({ profile, parts: seededParts() }),
  });
  await postAction(structured, { id: 'mod-exercise', type: 'exercise', intensity: 1, durationMin: 10 });
  await postAction(legacy, { id: 'mod-exercise', type: 'exercise', intensity: 1, durationMin: 10 });

  let sawScaledResting = false;
  for (let round = 1; round <= 6; round += 1) {
    const previousOxygen = structured.gateway.getState().parts.bloodOxygen;
    const structuredRound = await tick(structured);
    const legacyRound = await tick(legacy);
    const energy = structuredRound.parts.energyBalance;
    assertClose(
      energy.restingEnergyKcal,
      structuredResting(15, 60, previousOxygen.basalOxygenModifier),
      `round ${round} resting uses round-start modifier`,
    );
    assertClose(
      energy.activityEnergyKcal,
      previousOxygen.activityOxygenDemandMlMin * 0.005,
      `round ${round} activity not scaled by modifier`,
    );
    assertClose(
      energy.digestionEnergyKcal,
      previousOxygen.digestionOxygenDemandMlMin * 0.005,
      `round ${round} digestion not scaled by modifier`,
    );
    if (round === 1 && Math.abs(previousOxygen.basalOxygenModifier - 1.4 * 0.85) < 1e-9) {
      sawScaledResting = true;
    }
    if (round === 1 && Math.abs(structuredRound.parts.bloodOxygen.basalOxygenModifier - 1.4 * 0.85) < 1e-9) {
      sawScaledResting = true;
    }
    assert.deepEqual(
      structuredRound.parts.thermoregulation,
      legacyRound.parts.thermoregulation,
      `round ${round}: thermoregulation must not sync to structured resting`,
    );
    assert.deepEqual(
      structuredRound.parts.bloodOxygen,
      legacyRound.parts.bloodOxygen,
      `round ${round}: blood oxygen must not change with energyBalance mode`,
    );
    assert.deepEqual(
      structuredRound.parts.lungsVentilation,
      legacyRound.parts.lungsVentilation,
      `round ${round}: ventilation must not change with energyBalance mode`,
    );
  }
  assert.equal(sawScaledResting, true, 'round-start blood oxygen carried T4 2 × deep sleep 0.85');
});

test('old archive energyBalance part missing new fields backfills nulls without rewriting history', async (t) => {
  const oldEnergyBalance = {
    intakeEnergyKcal: 0,
    estimatedIntakeEnergyKcal: 0,
    unaccountedIntakeCount: 0,
    expenditureEnergyKcal: 5,
    netEnergyKcal: -5,
    cumulativeEnergyBalanceKcal: 42,
    unallocatedEnergyKcal: -5,
    slowFatMassKg: 15,
    slowLeanMassKg: 60,
    slowBodyMassKg: 75,
    slowMassChangeKg: 0,
    fatOxidationKcal: null,
    fatOxidationShare: null,
    substrateUnassignedKcal: 5,
    fatOxidizedG: null,
    rqProxy: null,
    cumulativeFatOxidationKcal: null,
  };
  const app = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parts: { energyBalance: oldEnergyBalance },
    }),
  });
  const restored = app.gateway.getState().parts.energyBalance;
  assert.equal(restored.cumulativeEnergyBalanceKcal, 42, 'restored cumulative kept');
  assert.equal(restored.slowFatMassKg, 15);
  assert.equal(restored.leptinRelative, null, 'missing leptinRelative backfills null');
  assert.equal(restored.restingEnergyKcal, null);
  assert.equal(restored.activityEnergyKcal, null);
  assert.equal(restored.digestionEnergyKcal, null);

  const round = await tick(app);
  const energy = round.parts.energyBalance;
  assert.equal(energy.restingEnergyKcal, null);
  assert.equal(energy.activityEnergyKcal, null);
  assert.equal(energy.digestionEnergyKcal, null);
  assert.equal(energy.leptinRelative, null, 'legacy lease round keeps leptinRelative null');
  assertClose(energy.expenditureEnergyKcal, 250 * 0.005, 'legacy expenditure after backfill');
  assertClose(energy.cumulativeEnergyBalanceKcal, 42 - 1.25, 'legacy cumulative continues from restored value');
});

test('old v3 frozen parameter files without resting keys boot in legacy mode', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const creationPath = join(dir, 'body-create.json');
  const v3StatePath = join(dir, 'v3-body-state.json');
  const spec = buildControlCreationSpec(dir);
  spec.profile = { ...spec.profile, bodyFatPercent: 20, timezoneOffsetMin: 0 };
  writeFileSync(creationPath, JSON.stringify(spec));
  const created = await createBody({ creationPath, statePath: v3StatePath, now: () => 0 });
  assert.ok(created.moduleIds.includes('energyBalance'));

  const raw = JSON.parse(readFileSync(v3StatePath, 'utf8'));
  assert.equal(raw.schemaVersion, 3, 'real archive is schemaVersion 3');
  const energyReference = Object.keys(raw.bodyDefinition.parameterFiles ?? {})
    .find((reference) => reference.endsWith('energy-balance.parameters.json'));
  assert.ok(energyReference, 'frozen parameterFiles includes energyBalance');
  const frozenValues = raw.bodyDefinition.parameterFiles[energyReference];
  for (const key of [
    'energyBalance.restingKcalPerKgFfmPerDay',
    'energyBalance.restingKcalPerKgFatMassPerDay',
    'energyBalance.restingInterceptKcalPerDay',
    'energyBalance.leptinReferenceFatKg',
    'energyBalance.leptinAdiposityGain',
    'energyBalance.leptinMaxRelative',
  ]) {
    assert.equal(frozenValues[key], null, `${key} defaults null before regression`);
    delete frozenValues[key];
  }
  writeFileSync(v3StatePath, JSON.stringify(raw));

  const app = await launch(t, {
    seed: JSON.parse(readFileSync(v3StatePath, 'utf8')),
    gatewayOptions: { manifestPath: rootManifestPath, now: () => 0 },
  });
  const booted = app.gateway.getState().parts.energyBalance;
  assert.equal(booted.slowFatMassKg, 15);
  assert.equal(booted.slowLeanMassKg, 60);
  assert.equal(booted.restingEnergyKcal, null);
  assert.equal(booted.leptinRelative, null);

  await postAction(app, eatKnown('v3-legacy-meal', 500));
  const round = await tick(app);
  const energy = round.parts.energyBalance;
  assertClose(energy.expenditureEnergyKcal, 250 * 0.005, 'legacy expenditure with missing frozen keys');
  assertClose(energy.netEnergyKcal, 500 - 1.25, 'legacy net with missing frozen keys');
  assert.equal(energy.restingEnergyKcal, null);
  assert.equal(energy.activityEnergyKcal, null);
  assert.equal(energy.digestionEnergyKcal, null);
  assert.equal(energy.leptinRelative, null, 'missing frozen leptin keys stay null');
  await app.gateway.stop();
});

test('structured resting falls back cleanly and rejects missing body fat or invalid oxygen readings atomically', async (t) => {
  // Missing profile body fat: structured heartbeat fails and the round is rolled back.
  const unknownFat = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, timezoneOffsetMin: 0 },
      parameters: RESTING_PARAMS,
    }),
  });
  await postAction(unknownFat, eatKnown('unknown-fat-meal', 500));
  const failed = await unknownFat.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const savedAfterFailure = JSON.parse(readFileSync(unknownFat.statePath, 'utf8'));
  assert.equal(savedAfterFailure.snapshot.simulatedSeconds, 0);
  assert.equal(savedAfterFailure.snapshot.parts.energyBalance.intakeEnergyKcal, 0, 'failed meal not committed');
  assert.equal(savedAfterFailure.snapshot.parts.energyBalance.restingEnergyKcal, null);
  assert.equal(savedAfterFailure.snapshot.parts.energyBalance.expenditureEnergyKcal, 0);
  assert.equal(unknownFat.gateway.getReceipt('unknown-fat-meal').status, 'queued');
  const failedAgain = await unknownFat.tick();
  assert.deepEqual(failedAgain, { ran: true, failed: true });
  assert.equal(unknownFat.gateway.getState().parts.energyBalance.intakeEnergyKcal, 0);
  await unknownFat.gateway.stop();

  // Loaded bloodOxygen with an invalid component rejects the round without partial writes.
  const invalidOxygen = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: RESTING_PARAMS,
      parts: {
        bloodOxygen: {
          oxygenConsumptionMlMin: 250,
          oxygenSupplyMlMin: 250,
          spo2Percent: 97,
          oxygenDeficit: 0,
          basalOxygenDemandMlMin: 250,
          activityOxygenDemandMlMin: 0,
          digestionOxygenDemandMlMin: 0,
          basalOxygenModifier: 0,
        },
      },
    }),
  });
  await postAction(invalidOxygen, eatKnown('invalid-oxygen-meal', 300));
  const oxygenFailed = await invalidOxygen.tick();
  assert.deepEqual(oxygenFailed, { ran: true, failed: true });
  const savedOxygenFailure = JSON.parse(readFileSync(invalidOxygen.statePath, 'utf8'));
  assert.equal(savedOxygenFailure.snapshot.simulatedSeconds, 0);
  assert.equal(savedOxygenFailure.snapshot.parts.energyBalance.intakeEnergyKcal, 0);
  assert.equal(savedOxygenFailure.snapshot.parts.energyBalance.restingEnergyKcal, null);
  assert.equal(savedOxygenFailure.snapshot.parts.bloodOxygen.basalOxygenModifier, 0);
  await invalidOxygen.gateway.stop();
});

test('structured resting with slow conversion survives restart and keeps one-round lag', async (t) => {
  const parameters = {
    ...RESTING_PARAMS,
    'energyBalance.kcalPerKgFatMass': 9000,
    'energyBalance.kcalPerKgLeanMass': 1800,
    'energyBalance.fatShareOfSurplus': 0.7,
    'energyBalance.fatShareOfDeficit': 0.8,
    'energyBalance.maxFatGainKgPerDay': 1000,
    'energyBalance.maxFatLossKgPerDay': 1000,
    'energyBalance.maxLeanGainKgPerDay': 1000,
    'energyBalance.maxLeanLossKgPerDay': 1000,
  };
  let app = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters,
    }),
  });
  await postAction(app, eatKnown('structured-slow-meal', 500));
  const first = await tick(app);
  const energy1 = first.parts.energyBalance;
  const resting1 = structuredResting(15, 60, 1);
  assertClose(energy1.restingEnergyKcal, resting1, 'round 1 resting from initial slow masses');
  assertClose(energy1.expenditureEnergyKcal, resting1, 'round 1 expenditure');
  const net1 = 500 - resting1;
  assertClose(energy1.netEnergyKcal, net1, 'round 1 net');
  const fatGain = net1 * 0.7 / 9000;
  const leanGain = net1 * 0.3 / 1800;
  assertClose(energy1.slowFatMassKg, 15 + fatGain, 'round 1 slow fat');
  assertClose(energy1.slowLeanMassKg, 60 + leanGain, 'round 1 slow lean');
  assertClose(
    energy1.unallocatedEnergyKcal + fatGain * 9000 + leanGain * 1800,
    energy1.netEnergyKcal,
    'round 1 slow conservation',
  );

  const saved = JSON.parse(readFileSync(app.statePath, 'utf8'));
  await app.gateway.stop();
  app = await boot(t, { statePath: app.statePath });
  const restarted = app.gateway.getState();
  assert.deepEqual(restarted.parts.energyBalance, saved.snapshot.parts.energyBalance);

  const second = await tick(app);
  const energy2 = second.parts.energyBalance;
  assertClose(
    energy2.restingEnergyKcal,
    structuredResting(energy1.slowFatMassKg, energy1.slowLeanMassKg, 1),
    'round 2 resting uses round 1 slow masses',
  );
  assert.ok(energy2.restingEnergyKcal > energy1.restingEnergyKcal, 'surplus increases next-round resting');
  assertClose(
    energy2.cumulativeEnergyBalanceKcal,
    energy1.cumulativeEnergyBalanceKcal + energy2.netEnergyKcal,
    'cumulative continues after restart',
  );
  assertClose(
    energy2.unallocatedEnergyKcal
      + (energy2.slowFatMassKg - energy1.slowFatMassKg) * 9000
      + (energy2.slowLeanMassKg - energy1.slowLeanMassKg) * 1800,
    energy2.netEnergyKcal,
    'restarted slow conservation',
  );
});

test('leptinRelative in the real Gateway follows slow fat mass and drives optional interoception modulation one round later', async (t) => {
  const modulationParams = {
    ...LEPTIN_PARAMS,
    'interoception.hunger.leptinSuppressionGain': 25,
    'interoception.fullness.leptinGain': 25,
  };
  const ghrelinParts = { stomachGhrelin: { relativeConcentration: 0.8 } };
  const deficit = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 10, timezoneOffsetMin: 0 },
      parameters: modulationParams,
      parts: ghrelinParts,
    }),
  });
  const surplus = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 30, timezoneOffsetMin: 0 },
      parameters: modulationParams,
      parts: ghrelinParts,
    }),
  });
  const control = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parts: ghrelinParts,
    }),
  });
  const expectedDeficit = 1 + 0.75 * (7.5 / 16 - 1);
  const expectedSurplus = 1 + 0.75 * (22.5 / 16 - 1);

  const deficit1 = await tick(deficit);
  const surplus1 = await tick(surplus);
  const control1 = await tick(control);
  assertClose(deficit1.parts.energyBalance.leptinRelative, expectedDeficit, 'deficit leptin proxy');
  assertClose(surplus1.parts.energyBalance.leptinRelative, expectedSurplus, 'surplus leptin proxy');
  assert.ok(deficit1.parts.energyBalance.leptinRelative < 1);
  assert.ok(surplus1.parts.energyBalance.leptinRelative > 1);
  assert.equal(control1.parts.energyBalance.leptinRelative, null, 'control has no leptin params');
  assert.equal(
    deficit1.parts.interoception.hunger,
    control1.parts.interoception.hunger,
    'round 1 interoception reads initial null leptinRelative',
  );
  assert.equal(
    surplus1.parts.interoception.fullness,
    control1.parts.interoception.fullness,
    'round 1 fullness unaffected before leptinRelative is committed',
  );

  const deficit2 = await tick(deficit);
  const surplus2 = await tick(surplus);
  const control2 = await tick(control);
  assertClose(deficit2.parts.energyBalance.leptinRelative, expectedDeficit, 'deficit leptin proxy round 2');
  assertClose(surplus2.parts.energyBalance.leptinRelative, expectedSurplus, 'surplus leptin proxy round 2');
  assert.equal(control2.parts.energyBalance.leptinRelative, null, 'control leptin proxy round 2');
  assertJsonValue(deficit2.parts.energyBalance);
  assertJsonValue(surplus2.parts.energyBalance);
  assert.ok(
    deficit2.parts.interoception.hunger > surplus2.parts.interoception.hunger,
    'low leptin raises hunger relative to high leptin',
  );
  assert.ok(
    deficit2.parts.interoception.fullness < surplus2.parts.interoception.fullness,
    'low leptin lowers fullness relative to high leptin',
  );
  assert.equal(
    deficit2.parts.interoception.hunger > control2.parts.interoception.hunger,
    true,
    'deficit increases hunger above unmodulated control',
  );
  assert.equal(
    surplus2.parts.interoception.hunger < control2.parts.interoception.hunger,
    true,
    'surplus decreases hunger below unmodulated control',
  );
  assert.ok(
    deficit2.parts.interoception.fullness < control2.parts.interoception.fullness
      || deficit2.parts.interoception.fullness === 0,
    'deficit lowers fullness toward clamp floor',
  );
  assert.ok(
    surplus2.parts.interoception.fullness > control2.parts.interoception.fullness,
    'surplus raises fullness above unmodulated control',
  );
  const deltaHunger = 25 * (expectedSurplus - expectedDeficit);
  assertClose(
    deficit2.parts.interoception.hunger - surplus2.parts.interoception.hunger,
    deltaHunger,
    'hunger difference matches leptin modulation without saturation',
    1e-9,
  );
});

test('leptin proxy in the real Gateway rolls back an invalid round atomically', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: LEPTIN_PARAMS,
      parts: { bloodOxygen: { oxygenConsumptionMlMin: -1 } },
    }),
  });
  await postAction(app, eatKnown('bad-leptin-meal', 500));
  const failed = await app.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const saved = JSON.parse(readFileSync(app.statePath, 'utf8'));
  assert.equal(saved.snapshot.simulatedSeconds, 0);
  assert.equal(saved.snapshot.parts.energyBalance.intakeEnergyKcal, 0, 'failed meal not committed');
  assert.equal(saved.snapshot.parts.energyBalance.leptinRelative, null, 'failed leptin proxy not committed');
  assert.equal(app.gateway.getReceipt('bad-leptin-meal').status, 'queued');
  await app.gateway.stop();
});

const ADAPTIVE_PARAMS = {
  'energyBalance.adaptiveThermogenesisDownGainPerKg': 0.02,
  'energyBalance.adaptiveThermogenesisUpGainPerKg': 0.01,
  'energyBalance.adaptiveThermogenesisMaxDownFraction': 0.25,
  'energyBalance.adaptiveThermogenesisMaxUpFraction': 0.2,
};

test('adaptive thermogenesis in the real Gateway adjusts total expenditure from round-start slow mass change and survives restart', async (t) => {
  const profile = { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 };
  const app = await boot(t, {
    seed: seedBody({
      profile,
      parts: { energyBalance: { slowMassChangeKg: -4 } },
      parameters: ADAPTIVE_PARAMS,
    }),
  });
  const start = app.gateway.getState();
  const startEnergy = start.parts.energyBalance;
  assert.equal(startEnergy.slowFatMassKg, 15);
  assert.equal(startEnergy.slowLeanMassKg, 60);
  assert.equal(startEnergy.slowMassChangeKg, -4);
  assert.equal(startEnergy.adaptiveThermogenesisKcal, null, 'initial state stays null');
  assert.equal(startEnergy.totalExpenditureEnergyKcal, 0);

  const raw1 = start.parts.bloodOxygen.oxygenConsumptionMlMin * 0.005;
  const round1 = await tick(app);
  const energy1 = round1.parts.energyBalance;
  const expectedAdaptive = raw1 * -(0.02 * 4);
  assertClose(energy1.expenditureEnergyKcal, raw1, 'round 1 raw expenditure');
  assertClose(energy1.adaptiveThermogenesisKcal, expectedAdaptive, 'round 1 adaptive uses seeded slow mass change');
  assertClose(energy1.totalExpenditureEnergyKcal, raw1 + expectedAdaptive, 'round 1 total expenditure');
  assertClose(energy1.netEnergyKcal, -energy1.totalExpenditureEnergyKcal, 'round 1 net uses total expenditure');
  assertClose(energy1.cumulativeEnergyBalanceKcal, energy1.netEnergyKcal, 'round 1 cumulative');
  assertClose(energy1.unallocatedEnergyKcal, energy1.netEnergyKcal, 'round 1 unallocated follows net');
  assertJsonValue(energy1);

  const saved = JSON.parse(readFileSync(app.statePath, 'utf8'));
  await app.gateway.stop();
  const restarted = await boot(t, { statePath: app.statePath });
  assert.deepEqual(restarted.gateway.getState().parts.energyBalance, saved.snapshot.parts.energyBalance);
  const round2 = await tick(restarted);
  const energy2 = round2.parts.energyBalance;
  const raw2 = saved.snapshot.parts.bloodOxygen.oxygenConsumptionMlMin * 0.005;
  assertClose(energy2.expenditureEnergyKcal, raw2, 'restarted raw expenditure');
  assertClose(energy2.adaptiveThermogenesisKcal, raw2 * -(0.02 * 4), 'restarted adaptive stays negative');
  assertClose(energy2.totalExpenditureEnergyKcal, raw2 + energy2.adaptiveThermogenesisKcal, 'restarted total');
  assertJsonValue(energy2);

  const legacy = {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {}, profile }),
    parameters: ADAPTIVE_PARAMS,
  };
  const legacyApp = await boot(t, { seed: legacy });
  const legacyStart = legacyApp.gateway.getState().parts.energyBalance;
  assert.equal(legacyStart.slowMassChangeKg, 0);
  assert.equal(legacyStart.adaptiveThermogenesisKcal, null);
  assert.equal(legacyStart.totalExpenditureEnergyKcal, 0);
  const legacyRound = (await tick(legacyApp)).parts.energyBalance;
  assert.equal(legacyRound.adaptiveThermogenesisKcal, 0, 'legacy archive hydrates zero delta and yields zero adjustment');
  assertClose(legacyRound.totalExpenditureEnergyKcal, legacyRound.expenditureEnergyKcal, 'legacy total equals raw');
});

test('adaptive thermogenesis Gateway boot rejects a partial parameter group', async (t) => {
  const app = await launch(t, {
    seed: seedBody({
      profile: { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 },
      parameters: { 'energyBalance.adaptiveThermogenesisDownGainPerKg': 0.02 },
    }),
    expectReadyReject: true,
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath: rootManifestPath,
      legacyStatePath: null,
      now: () => 0,
    },
  });
  assert.match(
    String(app.readyError?.message),
    /Parameter group energyBalance\.adaptiveThermogenesis adaptiveThermogenesisKcal must be entirely unset or fully configured/,
  );
});
