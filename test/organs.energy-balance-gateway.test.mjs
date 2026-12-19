import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJsonValue } from '../json-safe.js';
import { buildRecordedNutritionFromIntake } from '../lib/intake.js';
import { checkpoint, launch, makeTempDir } from '../test-support/harness.mjs';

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
  const source = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
  const resolveEntry = (entry) => {
    const raw = typeof entry === 'string' ? entry : entry.path;
    return fileURLToPath(new URL(`../${raw.replace(/^\.\//, '')}`, import.meta.url));
  };
  const toEntry = (entry) => {
    if (typeof entry !== 'string') {
      return { ...entry, path: relative(dir, resolveEntry(entry)) };
    }
    return relative(dir, resolveEntry(entry));
  };
  const scripts = source.scripts
    .filter((entry) => !String(typeof entry === 'string' ? entry : entry.path).endsWith('/energyBalance.ts')
      && !String(typeof entry === 'string' ? entry : entry.path).includes('/energy-balance/energy-balance.ts'))
    .map(toEntry);
  writeFileSync(join(dir, 'body-modules.json'), JSON.stringify({
    ...source,
    startupScripts: (source.startupScripts ?? []).map(toEntry),
    scripts,
  }, null, 2));
  return join(dir, 'body-modules.json');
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
    netEnergyKcal: 0,
    cumulativeEnergyBalanceKcal: 0,
    unallocatedEnergyKcal: 0,
    slowFatMassKg: 15,
    slowLeanMassKg: 60,
    slowBodyMassKg: 75,
    slowMassChangeKg: 0,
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
  assertClose(energy1.netEnergyKcal, 800 - expenditure1, 'round 1 net');
  assertClose(energy1.cumulativeEnergyBalanceKcal, 800 - expenditure1, 'round 1 cumulative');
  assertClose(energy1.unallocatedEnergyKcal, 800 - expenditure1, 'round 1 unallocated');
  assert.equal(energy1.slowFatMassKg, 15);
  assert.equal(energy1.slowLeanMassKg, 60);
  assert.equal(energy1.slowBodyMassKg, 75);
  assert.equal(energy1.slowMassChangeKg, 0);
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
  assertClose(energy2.netEnergyKcal, -expenditure2, 'round 2 net');
  assertClose(
    energy2.cumulativeEnergyBalanceKcal,
    energy1.cumulativeEnergyBalanceKcal - expenditure2,
    'round 2 cumulative',
  );
  assert.equal(energy2.slowFatMassKg, 15);
  assert.equal(energy2.slowLeanMassKg, 60);
  assert.equal(energy2.slowMassChangeKg, 0);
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
