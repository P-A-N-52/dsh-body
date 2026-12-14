import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry } from '../gateway/body-admin.js';
import { createBodyViewService, createViewRpcDispatcher } from '../gateway/view-service.js';
import { createBodyTools, formatBodyFeelingsContext, readRetiredPartIds } from '../tools.js';
import { checkpoint, launch, makeTempDir } from '../test-support/harness.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REL_ACTIVITY = 'organs/human-organs/skeletal-muscle/activity.ts';
const REL_OXYGEN = 'organs/human-compartments/blood-oxygen/oxygen.ts';
const REL_INTEROCEPTION = 'organs/human-organs/brain/interoception.ts';
const REL_CLIMATE = 'organs/body-inputs/climate.ts';
const REL_CLOTHING = 'organs/body-inputs/clothing.ts';

function silenceLogs(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test context
    }
  }
}

async function startCustomManifestGateway(t, {
  dir,
  statePath,
  scripts,
  catchUpMinutes = 0,
  requireBinding = false,
  nowMs = 1_700_000_000_000,
}) {
  silenceLogs(t);
  const manifestPath = join(dir, `manifest-${Math.random().toString(16).slice(2)}.json`);
  const relocate = (entry) => (
    typeof entry === 'string'
      ? relative(dir, resolve(REPO_ROOT, entry))
      : { ...entry, path: relative(dir, resolve(REPO_ROOT, entry.path)) }
  );
  writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    startupScripts: [],
    scripts: scripts.map(relocate),
    catchUpMinutes,
    scriptTimeoutMs: 10_000,
  }, null, 2));

  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    heartbeatIntervalMs: 60_000,
    requireBinding,
    now: () => nowMs,
  });
  t.after(async () => {
    await gateway.stop();
  });
  await gateway.ready;
  return gateway;
}

test('dsh-7ih.7 (M1): removing activity restores resting bloodOxygen baseline across 5 rounds while isolating physicalActivity in retiredParts', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'body-state.json');
  let clock = 1_700_000_000_000;

  // Phase 1: boot v2 with activity + oxygen, run exercise (0.8 intensity, 3 min)
  const first = await startCustomManifestGateway(t, {
    dir,
    statePath,
    scripts: [REL_ACTIVITY, REL_OXYGEN],
    nowMs: clock,
  });
  const actRes = await fetch(`http://127.0.0.1:${first.port}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'ex-1', type: 'exercise', intensity: 0.8, durationMin: 3 }),
  });
  assert.equal(actRes.status, 202);
  await first.tick();
  await first.tick();
  assert.equal(first.getState().parts.bloodOxygen.oxygenConsumptionMlMin, 1050);
  const frozenActivity = first.getState().parts.physicalActivity;
  assert.equal(frozenActivity.remainingExerciseMin, 2);
  assert.equal(frozenActivity.intensity, 0.8);
  await first.stop();

  // Phase 2: remove activity.ts, reuse same checkpoint and advance 5 rounds -> oxygen must stay at 250 mL/min
  const second = await startCustomManifestGateway(t, {
    dir,
    statePath,
    scripts: [REL_OXYGEN],
    nowMs: clock,
  });
  assert.equal(second.getState().parts.physicalActivity, undefined);
  assert.deepEqual(second.getRetiredParts().physicalActivity, frozenActivity);
  for (let round = 1; round <= 5; round++) {
    await second.tick();
    assert.equal(
      second.getState().parts.bloodOxygen.oxygenConsumptionMlMin,
      250,
      `round ${round} must stay at resting 250 mL/min baseline`,
    );
    assert.equal(second.getState().parts.physicalActivity, undefined);
  }
  const disk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(disk.snapshot.parts.physicalActivity, undefined);
  assert.deepEqual(disk.retiredParts.physicalActivity, frozenActivity);

  // HTTP /state hides retiredParts by default and exposes them only with ?includeFrozen=1
  const defaultState = await (await fetch(`http://127.0.0.1:${second.port}/state`)).json();
  assert.equal(Object.hasOwn(defaultState, 'retiredParts'), false);
  assert.equal(defaultState.parts.physicalActivity, undefined);
  const withFrozen = await (await fetch(`http://127.0.0.1:${second.port}/state?includeFrozen=1`)).json();
  assert.deepEqual(withFrozen.retiredParts.physicalActivity, frozenActivity);
});

test('dsh-7ih.7 (M1): io.read() scan and host summaries stop seeing retired custom sensation modules from round 0', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wingsModPath = join(dir, 'wings.mjs');
  const interoModPath = join(dir, 'interoception-wrapper.mjs');
  const interoUrl = new URL('../organs/human-organs/brain/interoception.ts', import.meta.url).href;

  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(wingsModPath, `
export const id = 'wings';
export const actionTypes = [];
export const initialState = {
  sensations: {
    ache: { intensityMm: 80, contextText: '翼根酸胀发紧', wakeText: '翼根剧痛难忍' },
  },
};
export const fields = {};
export function heartbeat() {}
`);
  writeFileSync(interoModPath, `
export { id, actionTypes, initialState, fields, heartbeat } from ${JSON.stringify(interoUrl)};
`);

  const statePath = join(dir, 'state', 'body-state.json');
  const clock = 1_700_000_000_000;

  const firstManifest = join(dir, 'manifest-with-wings.json');
  writeFileSync(firstManifest, JSON.stringify({
    schemaVersion: 1,
    startupScripts: [],
    scripts: ['./wings.mjs', './interoception-wrapper.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 10_000,
  }));

  silenceLogs(t);
  const first = startGateway({
    manifestPath: firstManifest,
    statePath,
    port: 0,
    autoTick: false,
    now: () => clock,
  });
  t.after(async () => first.stop());
  await first.ready;
  await first.tick();
  assert.ok(first.getState().parts.interoception.sensations['wings.ache']);
  await first.stop();

  const secondManifest = join(dir, 'manifest-no-wings.json');
  writeFileSync(secondManifest, JSON.stringify({
    schemaVersion: 1,
    startupScripts: [],
    scripts: ['./interoception-wrapper.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 10_000,
  }));

  const second = startGateway({
    manifestPath: secondManifest,
    statePath,
    port: 0,
    autoTick: false,
    now: () => clock,
  });
  t.after(async () => second.stop());
  await second.ready;

  // Round 0 (before any tick after uninstall): stale interoception.sensations['wings.ache'] is still filtered out by retiredPartIds
  const tools = createBodyTools(second);
  const round0State = await tools.body_state.execute(
    {},
    { agent: { session: { id: 's1' } }, callId: 'c0', signal: new AbortController().signal },
  );
  assert.equal(round0State.feelings.some((f) => f.area === 'wings'), false);
  const round0Ctx = formatBodyFeelingsContext(second.getState(), {
    retiredPartIds: readRetiredPartIds(second),
  });
  assert.equal(round0Ctx.includes('翼根'), false);

  // After ticking once, io.read() inside interoception.ts no longer sees wings in snapshot.parts
  await second.tick();
  assert.equal(second.getState().parts.interoception.sensations, undefined);
  assert.ok(second.getRetiredParts().wings);
});

test('dsh-7ih.7 (M1): inject functions, legacy step(), direct io.read(id), and getSessionView block retired parts', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');

  const retiredMod = join(dir, 'retired-mod.mjs');
  const sleepMod = join(dir, 'sleep-mod.mjs');
  const consumerMod = join(dir, 'consumer.mjs');
  const legacyMod = join(dir, 'legacy.mjs');

  writeFileSync(retiredMod, `
export const id = 'retiredMod';
export const actionTypes = [];
export const initialState = { val: 42 };
export const fields = {};
export function heartbeat() {}
`);
  writeFileSync(sleepMod, `
export const id = 'sleep';
export const actionTypes = [];
export const initialState = { sleeping: true, sleepPressureMm: 10, sleepDurationMin: 30 };
export const fields = {};
export function heartbeat() {}
`);
  writeFileSync(consumerMod, `
export const id = 'consumer';
export const actionTypes = [];
export const reads = { functions: ['getRetiredVal'] };
export const initialState = { injectedSeen: null, directSeen: null };
export const fields = {};
export function heartbeat(io) {
  io.write({
    injectedSeen: io.functions.getRetiredVal() ?? null,
    directSeen: io.read('retiredMod')?.val ?? null,
  });
}
`);
  writeFileSync(legacyMod, `
export const id = 'legacyConsumer';
export const actionTypes = [];
export const initialState = { scanSawRetired: false };
export const fields = {};
export function step(snapshot) {
  return { scanSawRetired: Object.hasOwn(snapshot.parts, 'retiredMod') };
}
`);

  const statePath = join(dir, 'state', 'body-state.json');
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({
      wallTimeMs: 1_700_000_000_000,
      simulatedSeconds: 60,
      parts: {
        retiredMod: { val: 42 },
        sleep: { sleeping: true, sleepPressureMm: 10, sleepDurationMin: 30 },
        consumer: { injectedSeen: 42, directSeen: 42 },
        legacyConsumer: { scanSawRetired: true },
      },
    }),
    boundSessionId: 'sess-1',
  }));

  // Boot without retiredMod and without sleep, passing inject consumer + legacy step module
  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    startupScripts: [],
    scripts: [
      { path: './consumer.mjs', inject: { getRetiredVal: ['retiredMod', 'val'] } },
      './legacy.mjs',
    ],
    catchUpMinutes: 0,
    scriptTimeoutMs: 10_000,
  }));

  silenceLogs(t);
  const gw = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    requireBinding: true,
    now: () => 1_700_000_000_000,
  });
  t.after(async () => gw.stop());
  await gw.ready;

  // getSessionView ignores retired sleep
  const view = gw.getSessionView('sess-1');
  assert.equal(view.engaged, true);
  assert.equal(view.sleeping, false);
  assert.equal(view.snapshotSleeping, false);

  await gw.tick();
  const snap = gw.getState();
  assert.equal(snap.parts.consumer.injectedSeen, null);
  assert.equal(snap.parts.consumer.directSeen, null);
  assert.equal(snap.parts.legacyConsumer.scanSawRetired, false);
});

test('dsh-7ih.7 (M1): Strategy A reinstall recovers retired climate/clothing & activity cleanly, and purgeFrozenParts resets on next mount', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'body-state.json');

  silenceLogs(t);
  const gw = startGateway({
    bodyId: 'main',
    statePath,
    port: 0,
    autoTick: false,
  });
  const registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: gw }],
    specs: [{ id: 'main', statePath, port: 0 }],
    defaultId: 'main',
    sessions: {},
    hasBodiesConfig: false,
    rootStatePath: statePath,
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });
  t.after(async () => registry.stop());
  await gw.ready;

  const dispatch = createViewRpcDispatcher(
    createBodyViewService(registry.facade, {
      host: { platform: 'standalone', label: 'Standalone' },
      admin: registry,
    }),
  );

  // Modify climate indoor airTemperatureC and run activity exercise before retiring them
  const initialPort = registry.facade.gatewayById('main').port;
  assert.equal(
    (await fetch(`http://127.0.0.1:${initialPort}/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'clim-1', type: 'set_environment', op: 'set_indoor', airTemperatureC: 29, relativeHumidityPct: 70 }),
    })).status,
    202,
  );
  assert.equal(
    (await fetch(`http://127.0.0.1:${initialPort}/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'ex-1', type: 'exercise', intensity: 0.7, durationMin: 4 }),
    })).status,
    202,
  );
  await registry.facade.gatewayById('main').tick();
  assert.equal(registry.facade.gatewayById('main').getState().parts.climate.airTemperatureC, 29);

  // Switch assembly to omit climate, clothing, activity while keeping transfers closed (keep frozen)
  const retiredRelSet = new Set([
    REL_CLIMATE,
    REL_CLOTHING,
    REL_ACTIVITY,
  ]);
  const defaultManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'body-modules.json'), 'utf8'));
  const minimalScripts = defaultManifest.scripts
    .map((s) => (typeof s === 'string' ? s.replace(/^\.\//, '') : s))
    .filter((s) => typeof s !== 'string' || !retiredRelSet.has(s));
  const retireRes = await dispatch('updateBodyAssembly', {
    bodyId: 'main',
    scripts: minimalScripts,
    startupScripts: [],
    purgeFrozenParts: false,
  });
  assert.equal(retireRes.ok, true);
  assert.equal(retireRes.value.frozenPartIds.includes('climate'), true);
  assert.equal(retireRes.value.frozenPartIds.includes('physicalActivity'), true);
  assert.equal(registry.facade.gatewayById('main').getState().parts.climate, undefined);

  // Reinstall adult-default (Strategy A): climate 29C & clothing & physicalActivity recover from retiredParts without legacy overwrite
  const reinstallRes = await dispatch('updateBodyAssembly', {
    bodyId: 'main',
    presetId: 'adult-default',
    startupScripts: [],
    purgeFrozenParts: false,
  });
  assert.equal(reinstallRes.ok, true);
  assert.deepEqual(reinstallRes.value.frozenPartIds, []);
  const restoredState = registry.facade.gatewayById('main').getState();
  assert.equal(restoredState.parts.climate.airTemperatureC, 29);
  assert.equal(restoredState.parts.physicalActivity.intensity, 0.7);
  assert.equal(readFileSync(statePath, 'utf8').includes('"retiredParts"'), false);

  // Now retire testes via adult-male -> adult-default with keep, then verify validateBodyChange sees retired testes, then purge
  assert.equal((await dispatch('updateBodyAssembly', { bodyId: 'main', presetId: 'adult-male', startupScripts: [] })).ok, true);
  assert.equal((await dispatch('updateBodyAssembly', { bodyId: 'main', presetId: 'adult-default', startupScripts: [], purgeFrozenParts: false })).ok, true);
  const dryBeforePurge = await dispatch('validateBodyChange', {
    kind: 'assembly',
    bodyId: 'main',
    presetId: 'adult-default',
    startupScripts: [],
  });
  assert.equal(dryBeforePurge.ok, true);
  assert.equal(dryBeforePurge.value.frozenPartIds.includes('testes'), true);

  const purgeRes = await dispatch('updateBodyAssembly', {
    bodyId: 'main',
    presetId: 'adult-default',
    startupScripts: [],
    purgeFrozenParts: true,
  });
  assert.equal(purgeRes.ok, true);
  assert.deepEqual(purgeRes.value.frozenPartIds, []);
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).retiredParts, undefined);
});

test('dsh-7ih.7 (M1): checkpoint rejects invalid retiredParts and prototype pollution keys without altering disk file', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'state', 'body-state.json');

  const baseSeed = {
    ...checkpoint({ wallTimeMs: 1_700_000_000_000, simulatedSeconds: 0, parts: {} }),
  };

  for (const [label, rawJson] of [
    ['non-object retiredParts', JSON.stringify({ ...baseSeed, retiredParts: ['bad'] })],
    ['non-object retired entry', JSON.stringify({ ...baseSeed, retiredParts: { x: 123 } })],
    ['__proto__ key in retiredParts', `{"schemaVersion":2,"wallTimeMs":1700000000000,"snapshot":{"simulatedSeconds":0,"parts":{}},"pendingActionIds":[],"actions":{},"activeBatch":null,"lastEffectiveAt":0,"notifications":[],"startup":null,"retiredParts":{"__proto__":{"polluted":true}}}`],
    ['constructor key in retiredParts', JSON.stringify({ ...baseSeed, retiredParts: { constructor: { polluted: true } } })],
  ]) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, rawJson);
    const app = await launch(t, {
      modules: {},
      statePath,
      dir,
      expectReadyReject: true,
      gatewayOptions: { now: () => 1_700_000_000_000 },
    });
    assert.ok(app.readyError, `${label} must reject startup`);
    assert.equal(readFileSync(statePath, 'utf8'), rawJson, `${label} must leave disk untouched`);
  }
});
