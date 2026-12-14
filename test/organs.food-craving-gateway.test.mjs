import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry } from '../gateway/body-admin.js';
import { createBody } from '../gateway/creation.js';
import { createBodyViewService, createViewRpcDispatcher } from '../gateway/view-service.js';
import { listHighCalorieCravingCandidates } from '../lib/food-catalog.js';
import { checkpoint } from '../test-support/harness.mjs';
import { createBodyTools } from '../tools.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const cravingCandidateIds = new Set(listHighCalorieCravingCandidates().map((c) => c.id));
const cravingDisplayNames = new Set(listHighCalorieCravingCandidates().map((c) => c.displayName));

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test context.
    }
  }
}

function fakeExec(sessionId, callId) {
  return {
    agent: { session: { id: sessionId } },
    callId,
    signal: new AbortController().signal,
  };
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-food-craving-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('dsh-4g0: 20h fasting triggers specific high-calorie food craving in context/body_state without auto-eating', async (t) => {
  silence(t);
  const dir = makeTempDir(t);
  const statePath = join(dir, 'body-state.json');
  const sessionId = 'craving-fasting-session';
  const startNowMs = 0;
  writeFileSync(statePath, JSON.stringify(checkpoint({ wallTimeMs: startNowMs, simulatedSeconds: 0 })));

  const gateway = startGateway({
    manifestPath: rootManifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => startNowMs,
  });
  t.after(async () => {
    await gateway.stop();
  });
  await gateway.ready;

  const tools = createBodyTools(gateway);
  const bound = await tools.body_bind.execute({ action: 'bind' }, fakeExec(sessionId, 'bind-1'));
  assert.equal(bound.ok, true);

  assert.equal(
    gateway.submitAction({
      id: 'water-seed',
      type: 'drink',
      volumeMl: 240,
      energyKcal: 0,
      sessionId,
    }).statusCode,
    202,
  );

  let firstActiveRound = null;
  let cravingAtTrigger = null;
  for (let round = 1; round <= 1200; round += 1) {
    await gateway.tick();
    const parts = gateway.getState().parts;
    if (parts.reward.foodCraving.active && firstActiveRound === null) {
      firstActiveRound = round;
      cravingAtTrigger = structuredClone(parts.reward.foodCraving);
      // Run two more rounds so interoception -> brainNotify finishes propagation.
      await gateway.tick();
      await gateway.tick();
      break;
    }
  }

  assert.ok(firstActiveRound !== null, 'foodCraving should activate during 20h fast');
  assert.equal(cravingCandidateIds.has(cravingAtTrigger.foodId), true);
  assert.equal(cravingDisplayNames.has(cravingAtTrigger.displayName), true);
  assert.equal(/\d|\p{Nd}/u.test(cravingAtTrigger.displayName), false);
  assert.ok(cravingAtTrigger.intensityMm >= 65 && cravingAtTrigger.intensityMm < 85);

  const afterProp = gateway.getState().parts;
  assert.ok(afterProp.reward.sensations?.foodCraving);
  assert.ok(afterProp.interoception.sensations?.['reward.foodCraving']);

  // Brain notify emitted a digit-free context notice naming the specific food
  const notifications = gateway.getNotifications();
  const cravingNotifs = notifications.filter((n) => n.text.includes(cravingAtTrigger.displayName));
  assert.ok(cravingNotifs.length > 0, 'expected brainNotify context notice for specific craving');
  assert.equal(cravingNotifs.every((n) => n.mode === 'context'), true);
  assert.equal(cravingNotifs.every((n) => !/\d|\p{Nd}/u.test(n.text)), true);

  // body_state surfaces the specific food craving in both all and hunger focus (digit-free)
  const allState = await tools.body_state.execute({ focus: 'all' }, fakeExec(sessionId, 'state-all'));
  const hungerState = await tools.body_state.execute({ focus: 'hunger' }, fakeExec(sessionId, 'state-hunger'));
  assert.ok(allState.feelings.some((f) => f.area === 'hunger' && f.feeling.includes(cravingAtTrigger.displayName)));
  assert.ok(hungerState.feelings.some((f) => f.area === 'hunger' && f.feeling.includes(cravingAtTrigger.displayName)));
  assert.equal(/\d|\p{Nd}/u.test(hungerState.summary), false);

  // No auto-eat/drink action was submitted by reward or gateway
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(Object.keys(saved.actions), ['water-seed']);
});

test('dsh-4g0: foodCraving persists across Gateway restart, clears cleanly on meal intake, and enforces cooldown', async (t) => {
  silence(t);
  const dir = makeTempDir(t);
  const statePath = join(dir, 'body-state.json');
  const sessionId = 'craving-restart-session';
  writeFileSync(
    statePath,
    JSON.stringify(
      checkpoint({
        wallTimeMs: 0,
        simulatedSeconds: 0,
        parameters: { 'reward.cravingMinHungryDurationMin': 10 },
      }),
    ),
  );

  const boot = () => startGateway({
    manifestPath: rootManifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  });

  const gw1 = boot();
  await gw1.ready;
  let activeSnapshot = null;
  for (let round = 1; round <= 700; round += 1) {
    await gw1.tick();
    const parts = gw1.getState().parts;
    if (parts.reward.foodCraving.active) {
      activeSnapshot = structuredClone(parts.reward.foodCraving);
      break;
    }
  }
  assert.ok(activeSnapshot !== null, 'expected craving before 700 min');
  await gw1.stop();

  // Restart Gateway and confirm craving persists identically
  const gw2 = boot();
  t.after(async () => {
    await gw2.stop();
  });
  await gw2.ready;
  assert.deepEqual(gw2.getState().parts.reward.foodCraving, activeSnapshot);

  // Submit energetic catalog food -> immediate relief & clears sensation & records recentFoodIds
  const tools = createBodyTools(gw2);
  await tools.body_bind.execute({ action: 'bind' }, fakeExec(sessionId, 'bind-restart'));
  const eatRes = await tools.body_act.execute(
    { type: 'eat', presetId: 'fried_chicken_nuggets_100g' },
    fakeExec(sessionId, 'eat-nuggets'),
  );
  assert.equal(eatRes.ok, true);
  assert.equal(eatRes.statusCode, 202);

  await gw2.tick();
  const afterEat = gw2.getState().parts;
  assert.equal(afterEat.reward.foodCraving.active, false);
  assert.equal(afterEat.reward.foodCraving.foodId, null);
  assert.equal(afterEat.reward.sensations, undefined);
  assert.deepEqual(afterEat.reward.foodCraving.recentFoodIds, ['fried_chicken_nuggets_100g']);
  const cooldownUntil = afterEat.reward.foodCraving.cooldownUntilSimMin;
  assert.ok(cooldownUntil > gw2.getState().simulatedSeconds / 60);

  // One more tick propagates empty sensations out of interoception and cooldown blocks re-trigger
  await gw2.tick();
  assert.equal(gw2.getState().parts.interoception.sensations, undefined);
  assert.equal(gw2.getState().parts.reward.foodCraving.active, false);
});

test('dsh-4g0: profile.favoriteFoodIds persists through creation, runtime config, checkpoint validation, and body-admin', async (t) => {
  silence(t);
  const dir = makeTempDir(t);
  const manifest = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
  const createPath = join(dir, 'body-create.json');
  const statePath = join(dir, 'body-state.json');
  const toRel = (entry) => (
    typeof entry === 'string'
      ? relative(dir, resolve(root, entry))
      : { ...entry, path: relative(dir, resolve(root, entry.path)) }
  );
  writeFileSync(createPath, JSON.stringify({
    schemaVersion: 1,
    startupScripts: manifest.startupScripts.map((p) => relative(dir, resolve(root, p))),
    scripts: manifest.scripts.map(toRel),
    profile: { weightKg: 60, heightCm: 165, favoriteFoodIds: ['cheese_pizza_slice_110g', 'bubble_milk_tea_500ml'] },
    catchUpMinutes: 720,
    scriptTimeoutMs: 10_000,
  }));

  await createBody({ creationPath: createPath, statePath, now: () => 0 });
  const createdCheckpoint = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(createdCheckpoint.bodyDefinition.profile.favoriteFoodIds, [
    'cheese_pizza_slice_110g',
    'bubble_milk_tea_500ml',
  ]);

  const badCheckpointPath = join(dir, 'bad-checkpoint.body-state.json');
  writeFileSync(badCheckpointPath, JSON.stringify({
    ...createdCheckpoint,
    bodyDefinition: {
      ...createdCheckpoint.bodyDefinition,
      profile: { ...createdCheckpoint.bodyDefinition.profile, favoriteFoodIds: ['unknown_food_xyz'] },
    },
  }));
  const badGw = startGateway({ manifestPath: null, statePath: badCheckpointPath, port: 0, autoTick: false, now: () => 0 });
  await assert.rejects(() => badGw.ready, /favoriteFoodIds/i);
  await badGw.stop().catch(() => {});

  const initialGw = startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  });
  let registry = null;
  t.after(async () => {
    if (registry) await registry.stop();
    else await initialGw.stop();
  });
  await initialGw.ready;

  assert.deepEqual(initialGw.getConfig().profile.favoriteFoodIds, [
    'cheese_pizza_slice_110g',
    'bubble_milk_tea_500ml',
  ]);

  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGw }],
    specs: [{ id: 'main', statePath, port: 0 }],
    defaultId: 'main',
    sessions: {},
    hasBodiesConfig: false,
    rootStatePath: statePath,
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
    now: () => 0,
  });

  const editableView = createBodyViewService(registry.facade, {
    host: { platform: 'standalone', label: 'Standalone' },
    admin: registry,
  });
  const dispatch = createViewRpcDispatcher(editableView);

  const badPatch = await dispatch('updateBodyConfig', {
    bodyId: 'main',
    profile: { favoriteFoodIds: ['nonexistent_dish'] },
  });
  assert.equal(badPatch.ok, false);

  const validPatch = await dispatch('updateBodyConfig', {
    bodyId: 'main',
    profile: { favoriteFoodIds: ['fried_chicken_nuggets_100g'] },
  });
  assert.equal(validPatch.ok, true);
  assert.deepEqual(validPatch.value.config.profile.favoriteFoodIds, ['fried_chicken_nuggets_100g']);
});

test('dsh-4g0: sleep suppresses foodCraving activation and clears active craving without waking sleep', async (t) => {
  silence(t);
  const dir = makeTempDir(t);
  const statePath = join(dir, 'body-state.json');
  writeFileSync(
    statePath,
    JSON.stringify(
      checkpoint({
        wallTimeMs: 0,
        simulatedSeconds: 0,
        parameters: { 'reward.cravingMinHungryDurationMin': 10 },
      }),
    ),
  );

  const gw = startGateway({
    manifestPath: rootManifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  });
  t.after(async () => {
    await gw.stop();
  });
  await gw.ready;

  // Fast until active craving starts while awake
  for (let round = 1; round <= 700; round += 1) {
    await gw.tick();
    if (gw.getState().parts.reward.foodCraving.active) break;
  }
  assert.equal(gw.getState().parts.reward.foodCraving.active, true);

  // Enter sleep -> active craving clears without causing startle/important wake
  assert.equal(gw.submitAction({ id: 'sleep-now', type: 'sleep' }).statusCode, 202);
  await gw.tick();
  await gw.tick();
  const asleepParts = gw.getState().parts;
  assert.equal(asleepParts.sleep.sleeping, true);
  assert.equal(asleepParts.sleep.wakeEvent, 'none');
  assert.equal(asleepParts.reward.foodCraving.active, false);
  assert.equal(asleepParts.reward.sensations, undefined);
});
