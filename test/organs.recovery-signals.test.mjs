import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpoint, launch } from '../test-support/harness.mjs';
import { createBodyTools } from '../tools.js';

function organ(path) {
  return `export * from ${JSON.stringify(new URL(`../organs/${path}`, import.meta.url).href)};`;
}

const fatigueModules = {
  'interoception.mjs': organ('human-organs/brain/interoception.ts'),
  'activity.mjs': organ('human-organs/skeletal-muscle/activity.ts'),
};

function launchFatigue(t, { parts, statePath, parameters, expectReadyReject = false } = {}) {
  return launch(t, {
    modules: fatigueModules,
    seed: parts === undefined && parameters === undefined ? null : {
      ...checkpoint({ wallTimeMs: 0, parts, profile: { timezoneOffsetMin: 0 } }),
      ...(parameters === undefined ? {} : { parameters }),
    },
    statePath,
    expectReadyReject,
    gatewayOptions: { now: () => 0 },
  });
}

async function advance(app, minutes = 1) {
  const before = app.gateway.getState().simulatedSeconds;
  for (let minute = 0; minute < minutes; minute += 1) await app.tick();
  const snapshot = app.gateway.getState();
  assert.equal(snapshot.simulatedSeconds, before + minutes * 60);
  return snapshot.parts;
}

function closeTo(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}

test('a legacy 45 mm reading with fixed 10% depletion recovers to 30.2 mm across a restart', async (t) => {
  // Hold one region at 90% of its 15 g baseline to isolate decay from glycogen turnover.
  const muscleHeadStub = `
export const id = 'muscleHead';
export const actionTypes = [];
export const initialState = { glycogenG: 13.5 };
export const fields = { glycogenG: { unit: 'g', mode: 'absolute' } };
export function heartbeat() {}
`;
  const modules = { ...fatigueModules, 'muscle-head.mjs': muscleHeadStub };
  const parts = { muscleHead: { glycogenG: 13.5 } };
  const legacy = await launch(t, {
    modules,
    seed: checkpoint({ wallTimeMs: 0, parts: { ...parts, interoception: { muscleFatigueMm: 45 } }, profile: { timezoneOffsetMin: 0 } }),
    gatewayOptions: { now: () => 0 },
  });
  const control = await launch(t, {
    // A stored acute burden takes precedence even when the old readout differs.
    modules,
    seed: checkpoint({ wallTimeMs: 0, parts: { ...parts, interoception: { muscleFatigueAcuteMm: 40, muscleFatigueMm: 100 } }, profile: { timezoneOffsetMin: 0 } }),
    gatewayOptions: { now: () => 0 },
  });
  const halfway = (await advance(legacy, 10)).interoception;
  await legacy.gateway.stop();
  const restarted = await launch(t, {
    modules,
    statePath: legacy.statePath,
    gatewayOptions: { now: () => 0 },
  });
  const recovered = (await advance(restarted, 10)).interoception;
  closeTo(recovered.muscleFatigueMm, 30.1984209979);
  closeTo(halfway.muscleFatigueMm, 36.7480210394);
  assert.deepEqual(restarted.state().snapshot.parts.interoception, recovered);
  assert.deepEqual(recovered, (await advance(control, 20)).interoception);
});

test('a real exercise action builds acute fatigue for the active fraction of the minute even without muscle regions', async (t) => {
  const app = await launchFatigue(t);
  const queued = app.gateway.submitAction({ id: 'short-activity', type: 'exercise', intensity: 1, durationMin: 1.5 });
  assert.equal(queued.statusCode, 202);
  const started = await advance(app);
  assert.equal(app.gateway.getReceipt('short-activity').status, 'applied');
  assert.equal(started.interoception.muscleFatigueMm, 0, 'activity becomes visible in the following round');
  const active = (await advance(app)).interoception;
  closeTo(active.muscleFatigueMm, 2.07592561724);
  assert.equal(active.muscleFatigueMm, active.muscleFatigueAcuteMm, 'no regions means no depletion contribution');
  const finished = await advance(app);
  assert.equal(finished.physicalActivity.remainingExerciseMin, 0);
  closeTo(finished.interoception.muscleFatigueMm, 3.06047877763);
});

const manifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function pureWaterDehydratedBodyFluid(waterVolumeMl, waterDeficit) {
  const ecfWaterMl = waterVolumeMl * 2850 / 8550;
  const icfWaterMl = waterVolumeMl * 5700 / 8550;
  return {
    waterVolumeMl,
    waterDeficit,
    sodiumPoolMmol: 1400,
    potassiumPoolMmol: 3000,
    ecfWaterMl,
    icfWaterMl,
    plasmaSodiumMmolL: 1400 / (ecfWaterMl / 1000),
    plasmaPotassiumMmolL: 4 * (20000 / icfWaterMl),
    plasmaOsmolalityMOsmKg: 8550 / (waterVolumeMl / 1000),
    plasmaVolumeMl: ecfWaterMl / 4,
  };
}

const dehydrated = {
  bodyFluid: pureWaterDehydratedBodyFluid(28_000, 1),
  hypothalamusThirst: { thirst: 100 },
  interoception: { thirst: 0 }, // Old save: no committed subjective-thirst projection.
};

function launchThirst(t, { statePath = null, parts = dehydrated, manifest = manifestPath } = {}) {
  return launch(t, {
    seed: statePath === null ? checkpoint({ wallTimeMs: 0, parts, profile: { timezoneOffsetMin: 0 } }) : null,
    statePath,
    gatewayOptions: { manifestPath: manifest, now: () => 0 },
  });
}

async function thirstBand(app) {
  const { body_state } = createBodyTools(app.gateway);
  const { feelings } = await body_state.execute(
    { focus: 'thirst' }, { agent: { session: { id: 'recovery' } } },
  );
  return feelings.find(({ feeling }) => feeling.includes('渴'))?.level;
}

function enqueue(app, action) {
  assert.equal(app.gateway.submitAction({ id: 'intake', ...action }).statusCode, 202);
}

test('a committed sip is felt before hydration, and thirst returns as the quick relief fades', async (t) => {
  const drinking = await launchThirst(t);
  const control = await launchThirst(t);
  assert.equal(await thirstBand(drinking), 'strong', 'before the first new projection, use the legacy slow readout');
  await advance(drinking, 2);
  await advance(control, 2);

  enqueue(drinking, { type: 'drink', volumeMl: 20 });
  // The same volume of liquid food stimulates saliva without counting as water in the existing model.
  enqueue(control, { type: 'eat', volumeMl: 20, energyKcal: 0, mealKind: 'liquid' });
  const delivered = await advance(drinking);
  await advance(control);
  assert.equal(drinking.gateway.getReceipt('intake').status, 'applied');
  assert.equal(delivered.interoception.thirst, 100, 'no action-round shortcut');

  const relieved = await advance(drinking);
  const plain = await advance(control);
  closeTo(relieved.interoception.thirst, 64.6446609407);
  closeTo(relieved.interoception.oralThirstReliefFraction, 0.3535533906);
  assert.equal(delivered.stomach.deliveredWaterMl, 20);
  assert.equal(relieved.stomach.deliveredWaterMl, 0);
  assert.equal(plain.stomach.deliveredWaterMl, 0);
  for (const part of ['hypothalamusThirst', 'hypothalamusAdh', 'bodyFluid', 'kidney']) {
    assert.deepEqual(relieved[part], plain[part], `${part} does not react to the sensation`);
  }
  assert.equal(relieved.interoception.dryMouthMm, plain.interoception.dryMouthMm);
  assert.equal(await thirstBand(drinking), 'marked', 'the existing body_state shows subjective relief, not the slow drive');

  const rebound = await advance(drinking, 8);
  assert.ok(rebound.interoception.thirst > 95, 'a sip cannot satisfy sustained dehydration');
  assert.equal(rebound.interoception.dryMouthMm, 50, 'residual quick relief does not suppress dry mouth');
  assert.equal(await thirstBand(drinking), 'strong');
  assert.deepEqual(Object.keys(drinking.state().actions), ['intake'], 'no automatic intake or new action');
});

test('equal-dose instant and paced drinks use only each settled slice, including across restart', async (t) => {
  const instant = await launchThirst(t);
  let paced = await launchThirst(t);
  enqueue(instant, { type: 'drink', volumeMl: 20 });
  enqueue(paced, { type: 'drink', volumeMl: 20, durationMin: 2 });
  for (const [index, [instantMl, pacedMl, instantRelief, pacedRelief]] of [
    [20, 10, 0, 0],
    [0, 10, 0.3535533906, 0.2071067812],
    [0, 0, 0.25, 0.3106601718],
    [0, 0, 0.1767766953, 0.2196699141],
  ].entries()) {
    const a = await advance(instant);
    const b = await advance(paced);
    assert.equal(a.stomach.deliveredWaterMl, instantMl);
    assert.equal(b.stomach.deliveredWaterMl, pacedMl);
    closeTo(a.interoception.oralThirstReliefFraction, instantRelief);
    closeTo(b.interoception.oralThirstReliefFraction, pacedRelief);
    if (index === 1) {
      // Save with both nonzero relief and a newly committed 10 mL slice still to be read.
      await paced.gateway.stop();
      paced = await launchThirst(t, { statePath: paced.statePath });
    }
  }
});

test('body_state rejects a frozen thirst projection and resumes without stale relief', async (t) => {
  const drinking = await launchThirst(t, { parts: {
    bodyFluid: pureWaterDehydratedBodyFluid(28_400, 1),
    hypothalamusThirst: { thirst: 30 },
    interoception: { thirst: 100, oralThirstReliefFraction: 0 }, // Pre-stamp save.
  } });
  const legacyBand = await thirstBand(drinking);

  const fresh = await advance(drinking);
  assert.equal(fresh.interoception.oralThirstReliefFraction, 0);
  assert.equal(fresh.interoception.thirst, 30);
  assert.ok(fresh.hypothalamusThirst.thirst > 65);
  assert.equal(await thirstBand(drinking), 'mild', 'a current projection at R=0 still wins over slow thirst');

  enqueue(drinking, { type: 'drink', volumeMl: 200 });
  const frozen = await advance(drinking, 2);
  assert.equal(await thirstBand(drinking), 'mild');
  const projectedAt = drinking.gateway.getState().simulatedSeconds;
  assert.equal(projectedAt, 180);
  await drinking.gateway.stop();
  const continuous = await launch(t, {
    seed: drinking.state(),
    gatewayOptions: { manifestPath, now: () => 0 },
  });

  // Keep the actual body and water chain, changing just the manifest that supplied the projection.
  const rootManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const withoutInteroception = join(drinking.dir, 'without-interoception.json');
  const relocate = (script) => relative(drinking.dir, resolve(dirname(manifestPath), script));
  writeFileSync(withoutInteroception, JSON.stringify({
    ...rootManifest,
    startupScripts: rootManifest.startupScripts.map(relocate),
    scripts: rootManifest.scripts
      .filter((script) => script !== './organs/human-organs/brain/interoception.ts')
      .map(relocate),
  }));
  const restarted = await launchThirst(t, { statePath: drinking.statePath, manifest: withoutInteroception });
  assert.equal(await thirstBand(restarted), 'strong', 'retiring interoception stops masking hypothalamusThirst immediately on reboot');
  await advance(restarted);
  assert.equal(await thirstBand(restarted), 'strong', 'the projection remains absent while unmounted');
  const later = await advance(restarted, 14);
  assert.equal(later.interoception, undefined, 'retired interoception is isolated from snapshot.parts');
  assert.deepEqual(restarted.state().retiredParts.interoception, frozen.interoception, 'retired interoception stays frozen in retiredParts');
  assert.notEqual(later.hypothalamusThirst.thirst, frozen.hypothalamusThirst.thirst, 'slow drive still updates');
  assert.ok(later.hypothalamusThirst.thirst > 65);
  assert.equal(await thirstBand(restarted), 'strong',
    `${projectedAt}s projection (${frozen.interoception.thirst} mm) must not mask slow thirst (${later.hypothalamusThirst.thirst} mm) at ${projectedAt + 900}s`);
  assert.equal(legacyBand, 'mild', 'a save with numeric relief but no timestamp keeps the old fallback');
  assert.equal(frozen.interoception.thirstProjectionAtSimulatedSeconds, projectedAt);
  assert.equal(later.stomach.deliveredWaterMl, 0);

  await restarted.gateway.stop();
  const reenabled = await launchThirst(t, { statePath: restarted.statePath });
  const resumed = await advance(reenabled);
  const reference = await advance(continuous, 16);
  const { simulatedSeconds } = reenabled.gateway.getState();
  assert.equal(simulatedSeconds, 1140);
  assert.equal(continuous.gateway.getState().simulatedSeconds, simulatedSeconds);
  assert.deepEqual(resumed.hypothalamusThirst, reference.hypothalamusThirst);
  assert.equal(resumed.stomach.deliveredWaterMl, 0);
  assert.equal(reference.stomach.deliveredWaterMl, 0);

  const { oralThirstReliefFraction: r, thirst } = resumed.interoception;
  const { oralThirstReliefFraction: controlR, thirst: controlThirst } = reference.interoception;
  assert.ok(Math.abs(r - controlR) < 1e-12 && Math.abs(thirst - controlThirst) < 1e-9,
    `${simulatedSeconds}s: R=${r.toFixed(6)} (continuous ${controlR.toFixed(6)}), T=${thirst.toFixed(6)} (continuous ${controlThirst.toFixed(6)})`);
  assert.equal(resumed.interoception.thirstProjectionAtSimulatedSeconds, simulatedSeconds);
  assert.equal(await thirstBand(reenabled), 'strong', 'the old sip must not reappear as relief');
});

test('nonpositive recovery denominators reject Gateway startup with the owning parameter ID', async (t) => {
  for (const parameterId of [
    'interoception.thirst.oralReliefHalfDoseMl',
    'interoception.thirst.oralReliefHalfTimeMin',
    'interoception.muscleFatigue.halfTimeMin',
  ]) {
    for (const value of [0, -1]) {
      await t.test(`${parameterId}=${value}`, async (t) => {
        const app = await launchFatigue(t, { parameters: { [parameterId]: value }, expectReadyReject: true });
        if (app.readyError === null) {
          const first = await app.tick();
          const second = await app.tick();
          const { simulatedSeconds, heartbeat } = app.gateway.getHealth();
          assert.fail(`ready accepted the save: tick failures=${first.failed}/${second.failed}, ${simulatedSeconds}s; ${heartbeat.lastError ?? 'no error'}`);
        }
        assert.equal(app.info, null);
        assert.ok(app.readyError.message.includes(`Parameter ${parameterId} must be a finite positive number`),
          app.readyError.message);
      });
    }
  }
});

test('positive fatigue half-times keep a real activity round finite at both floating-point limits', async (t) => {
  for (const [halfTimeMin, expected] of [[Number.MIN_VALUE, 0], [Number.MAX_VALUE, 2.1]]) {
    await t.test(`half-time ${halfTimeMin}`, async (t) => {
      const app = await launchFatigue(t, {
        parts: { physicalActivity: { remainingExerciseMin: 2, intensity: 1 } },
        parameters: { 'interoception.muscleFatigue.halfTimeMin': halfTimeMin },
      });
      closeTo((await advance(app)).interoception.muscleFatigueMm, expected);
    });
  }
});
