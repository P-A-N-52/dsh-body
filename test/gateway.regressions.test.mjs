import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkpoint, launch, makeTempDir, rawRequest, until } from '../test-support/harness.mjs';
import {
  counterSource,
  flakySource,
  getterSource,
  sharedSource,
  sparseActionTypesSource,
} from '../test-support/models.mjs';

const brainNotifyUrl = new URL('../organs/human-organs/brain/notify.ts', import.meta.url).href;

function brainNotifySource() {
  return `
export { id, actionTypes, initialState, fields, heartbeat } from ${JSON.stringify(brainNotifyUrl)};
`;
}

function interoceptionStubSource() {
  return `
export const id = 'interoception';
export const actionTypes = [];
export const initialState = { hunger: 0, fullness: 0, thirst: 0, urinaryUrgency: 0 };
export const fields = {};
export function heartbeat() {}
`;
}

// Counts every heartbeat invocation in a file (worker restarts included) and
// throws 'planned failure' on the configured invocation numbers.
function roundFlakySource({ countPath, failures = 0, failOn = [] } = {}) {
  return `
import { readFileSync, writeFileSync } from 'node:fs';

export const id = 'flaky';
export const actionTypes = ['eat'];
export const initialState = { rounds: [], applied: [] };
export const fields = {};

export function heartbeat(io) {
  let count = 0;
  try {
    count = Number(readFileSync(${JSON.stringify(countPath)}, 'utf8')) || 0;
  } catch {}
  count += 1;
  writeFileSync(${JSON.stringify(countPath)}, String(count));
  const failOn = ${JSON.stringify(failOn)};
  if (count <= ${failures} || failOn.includes(count)) {
    throw new Error('planned failure');
  }
  const prev = io.read('flaky') ?? {};
  const rounds = [...(prev.rounds ?? []), { t: io.simulatedSeconds, ids: io.actions.map((action) => action.id) }];
  io.write({ ...prev, rounds, applied: [...(prev.applied ?? []), ...io.actions.map((action) => action.id)] });
}
`;
}

function recoveryEatAction({ id = 'a1', effectiveAt = 60, wallTimeMs, sessionId = 'session-a' }) {
  return {
    id,
    type: 'eat',
    action: { id, type: 'eat', sessionId },
    payloadDigest: 'sha256:test',
    status: 'queued',
    effectiveAt,
    receivedAtWallTimeMs: wallTimeMs,
    queuedAtSimulatedSeconds: 0,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
}

// Ten elapsed rounds offline, a catch-up budget of two and an in-flight batch
// carrying a1: the exact shape the bounded-recovery contract must bound.
function recoverySeed({ clock, interval, withInFlight = true }) {
  const wallTimeMs = clock - 10 * interval;
  const action = recoveryEatAction({ wallTimeMs });
  return checkpoint({
    wallTimeMs,
    simulatedSeconds: 0,
    parts: {
      interoception: { hunger: 70, fullness: 0, thirst: 0, urinaryUrgency: 0 },
    },
    pendingActionIds: ['a1'],
    actions: { a1: action },
    lastEffectiveAt: 60,
    activeBatch: withInFlight
      ? {
        id: 60,
        targetSimulatedSeconds: 60,
        targetWallTimeMs: wallTimeMs + interval,
        actionIds: ['a1'],
        attempts: 0,
        lastError: null,
        startedAtWallTimeMs: wallTimeMs,
      }
      : null,
  });
}

// Polls the committed checkpoint until it stops changing for `quietMs`, then
// returns the settled state. Real auto scheduling is left running the whole time.
async function waitForSettled(read, { quietMs = 400, timeout = 8000 } = {}) {
  const deadline = Date.now() + timeout;
  let lastKey = null;
  let lastChangeAt = Date.now();
  for (;;) {
    const state = read();
    const key = JSON.stringify([
      state.snapshot.simulatedSeconds,
      state.activeBatch === null ? 0 : 1,
      state.activeBatch?.attempts ?? 0,
      state.wallTimeMs,
    ]);
    if (key !== lastKey) {
      lastKey = key;
      lastChangeAt = Date.now();
    } else if (Date.now() - lastChangeAt >= quietMs) {
      return state;
    }
    if (Date.now() > deadline) throw new Error('timed out waiting for the auto scheduler to settle');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function setActiveFlag(statePath, active) {
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  saved.active = active;
  writeFileSync(statePath, JSON.stringify(saved));
}

test('v1 migration sorts pending actions by effectiveAt', async (t) => {
  const fixedNow = 1_700_000_000_000;
  const seed = {
    wallTimeMs: fixedNow,
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActions: [{ id: 'a', type: 'eat' }, { id: 'b', type: 'eat' }],
    receipts: {
      a: { id: 'a', effectiveAt: 120 },
      b: { id: 'b', effectiveAt: 60 },
    },
    notifications: [],
  };
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    gatewayOptions: { now: () => fixedNow },
  });

  assert.deepEqual(app.state().pendingActionIds, ['b', 'a']);
  await app.tick();
  await app.tick();
  const rounds = app.state().snapshot.parts.counter.rounds;
  assert.deepEqual(rounds[0].ids, ['b']);
  assert.deepEqual(rounds[1].ids, ['a']);
});

test('a legacy applied receipt without a digest is not treated as idempotent', async (t) => {
  const seed = {
    wallTimeMs: Date.now(),
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActions: [],
    receipts: { a1: { id: 'a1', type: 'eat', effectiveAt: 60 } },
    notifications: [],
  };
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
  });

  const response = await app.post('/actions', { id: 'a1', type: 'eat', volumeMl: 999 });
  assert.equal(response.status, 409);
  assert.equal(app.state().pendingActionIds.length, 0);
});

test('a v2 checkpoint with a missing action record is rejected with the id', async (t) => {
  const seed = checkpoint({ pendingActionIds: ['x'] });
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /x/);
});

test('a v2 checkpoint with a non-object body part is rejected', async (t) => {
  const seed = checkpoint({ parts: { counter: 'broken' } });
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /counter/);
});

test('a v2 active batch without targetWallTimeMs is rejected at load', async (t) => {
  const action = {
    id: 'a1',
    type: 'eat',
    action: { id: 'a1', type: 'eat' },
    payloadDigest: 'sha256:test',
    status: 'queued',
    effectiveAt: 60,
    receivedAtWallTimeMs: Date.now(),
    queuedAtSimulatedSeconds: 0,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
  const seed = checkpoint({
    pendingActionIds: ['a1'],
    actions: { a1: action },
    lastEffectiveAt: 60,
    activeBatch: {
      id: 60,
      targetSimulatedSeconds: 60,
      actionIds: ['a1'],
      attempts: 0,
      lastError: null,
      startedAtWallTimeMs: Date.now(),
    },
  });
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /active batch|targetWallTimeMs/i);
});

test('an action that would exceed the checkpoint budget is rejected before writing', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    gatewayOptions: { maxCheckpointBytes: 2500 },
  });

  const big = await app.post('/actions', {
    id: 'big',
    type: 'eat',
    text: 'x'.repeat(3000),
  });
  assert.equal(big.status, 413);
  assert.equal(app.state().pendingActionIds.length, 0);

  const small = await app.post('/actions', { id: 'small', type: 'eat', volumeMl: 1 });
  assert.equal(small.status, 202);
});

test('prototype-named action ids are stored as own properties', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const named = await app.post('/actions', { id: 'toString', type: 'eat' });
  assert.equal(named.status, 202);
  const detail = await app.get('/actions/toString');
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).id, 'toString');

  const proto = await app.post('/actions', { id: '__proto__', type: 'eat' });
  assert.equal(proto.status, 202);
  await app.tick();
  assert.equal(Object.hasOwn(app.state().actions, '__proto__'), true);
});

test('an inbound non-finite number is rejected before enqueue', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const response = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json' },
    body: '{"id":"a1","type":"eat","volumeMl":1e999}',
  });
  assert.equal(response.status, 400);
  assert.equal(app.state().pendingActionIds.length, 0);
});

test('a worker getter is cloned once and cannot substitute a Map', async (t) => {
  const app = await launch(t, {
    modules: { 'getter.mjs': getterSource() },
  });

  await app.tick();
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.equal(state.snapshot.parts.getter.v, 1);
});

test('shared references are allowed and cycles are still rejected', async (t) => {
  const app = await launch(t, {
    modules: { 'shared.mjs': sharedSource() },
  });

  await app.tick();
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.deepEqual(state.snapshot.parts.shared.a, { x: 1 });
  assert.deepEqual(state.snapshot.parts.shared.b, { x: 1 });
});

test('a failed resume batch leaves the gateway reachable and retries online', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const startedPath = join(root, 'control', 'started');
  const releasePath = join(root, 'control', 'release');
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(releasePath, '');
  const action = {
    id: 'a1',
    type: 'eat',
    action: { id: 'a1', type: 'eat' },
    payloadDigest: 'sha256:test',
    status: 'queued',
    effectiveAt: 60,
    receivedAtWallTimeMs: Date.now(),
    queuedAtSimulatedSeconds: 0,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
  const wallTimeMs = Date.now() - 2 * interval;
  const seed = checkpoint({
    wallTimeMs,
    pendingActionIds: ['a1'],
    actions: { a1: action },
    lastEffectiveAt: 60,
    activeBatch: {
      id: 60,
      targetSimulatedSeconds: 60,
      targetWallTimeMs: wallTimeMs + interval,
      actionIds: ['a1'],
      attempts: 0,
      lastError: null,
      startedAtWallTimeMs: wallTimeMs,
    },
  });
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': flakySource({ startedPath, releasePath, countPath }),
    },
    seed,
    catchUpMinutes: 1,
    heartbeatIntervalMs: interval,
    expectReadyReject: false,
  });

  assert.equal(app.readyError, null);
  let health = await (await app.get('/health')).json();
  assert.equal(health.status, 'degraded');
  assert.equal(health.batch.attempts, 1);
  assert.match(health.heartbeat.lastError, /planned failure/);

  await app.tick();
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.equal(state.activeBatch, null);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);
  health = await (await app.get('/health')).json();
  assert.equal(health.status, 'ok');
});

test('a failed catch-up batch retries online without delivering its historical notification', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  let clock = 1_700_000_000_000;
  const startedPath = join(root, 'control', 'started');
  const releasePath = join(root, 'control', 'release');
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(releasePath, '');
  const wallTimeMs = clock - 2 * interval;
  const action = {
    id: 'a1',
    type: 'eat',
    action: { id: 'a1', type: 'eat', sessionId: 'session-a' },
    payloadDigest: 'sha256:test',
    status: 'queued',
    effectiveAt: 60,
    receivedAtWallTimeMs: wallTimeMs,
    queuedAtSimulatedSeconds: 0,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
  const seed = checkpoint({
    wallTimeMs,
    simulatedSeconds: 0,
    parts: {
      interoception: { hunger: 70, fullness: 0, thirst: 0, urinaryUrgency: 0 },
    },
    pendingActionIds: ['a1'],
    actions: { a1: action },
    lastEffectiveAt: 60,
    activeBatch: {
      id: 60,
      targetSimulatedSeconds: 60,
      targetWallTimeMs: wallTimeMs + interval,
      actionIds: ['a1'],
      attempts: 0,
      lastError: null,
      startedAtWallTimeMs: wallTimeMs,
    },
  });
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': flakySource({ startedPath, releasePath, countPath, failures: 2 }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed,
    catchUpMinutes: 1,
    heartbeatIntervalMs: interval,
    gatewayOptions: { now: () => clock },
  });

  assert.equal(app.readyError, null);
  let state = app.state();
  const afterFailedCatchUp = state;
  assert.equal(state.activeBatch.attempts, 1);
  assert.match(state.activeBatch.lastError, /planned failure/);
  assert.deepEqual(state.notifications, []);

  await app.tick();
  state = app.state();
  const afterFailedRetry = state;
  assert.equal(state.snapshot.simulatedSeconds, 0);
  assert.equal(state.activeBatch.attempts, 2);
  assert.match(state.activeBatch.lastError, /planned failure/);
  assert.deepEqual(state.notifications, []);

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.equal(state.activeBatch, null);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);
  assert.deepEqual(state.notifications, []);
  assert.equal(afterFailedCatchUp.activeBatch.suppressNotifications, true);
  assert.equal(afterFailedRetry.activeBatch.suppressNotifications, true);
  let stored = state.snapshot.parts.brainNotify.sessions['session-a'];
  assert.equal(stored.lastSentAt, null);
  assert.equal(stored.backoffStep, 0);
  assert.equal(stored.lastUrgentSentAt, null);
  assert.equal(stored.urgentBackoffStep, 0);
  assert.deepEqual(stored.levels, { hunger: 0, fullness: 0, urinary: 0, thirst: 0 });

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 120);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');
  assert.equal(state.notifications[0].mode, 'context');
  stored = state.snapshot.parts.brainNotify.sessions['session-a'];
  assert.equal(stored.lastSentAt, 120);
  assert.equal(stored.backoffStep, 1);
  assert.equal(stored.lastUrgentSentAt, null);
  assert.equal(stored.urgentBackoffStep, 0);
  assert.deepEqual(stored.levels, { hunger: 2, fullness: 0, urinary: 0, thirst: 0 });

  await app.tick();
  state = app.state();
  assert.equal(state.notifications.length, 1);
});

test('a sparse actionTypes array is rejected', async (t) => {
  const app = await launch(t, {
    modules: { 'sparse.mjs': sparseActionTypesSource() },
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /actionTypes/);
});

test('catchUp with activeBatch and elapsed exceeding catchUpMinutes advances wallTimeMs without spamming online heartbeats', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const interval = 60_000;
  let clock = 1_700_000_000_000;
  const seedWallTimeMs = clock - 10 * interval;
  const action = {
    id: 'a1',
    type: 'eat',
    action: { id: 'a1', type: 'eat' },
    payloadDigest: 'sha256:test',
    status: 'queued',
    effectiveAt: 60,
    receivedAtWallTimeMs: seedWallTimeMs,
    queuedAtSimulatedSeconds: 0,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
  const seed = checkpoint({
    wallTimeMs: seedWallTimeMs,
    simulatedSeconds: 0,
    pendingActionIds: ['a1'],
    actions: { a1: action },
    lastEffectiveAt: 60,
    activeBatch: {
      id: 60,
      targetSimulatedSeconds: 60,
      targetWallTimeMs: seedWallTimeMs + interval,
      actionIds: ['a1'],
      attempts: 0,
      lastError: null,
      startedAtWallTimeMs: seedWallTimeMs,
    },
  });

  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    catchUpMinutes: 1,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });

  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.equal(state.wallTimeMs, clock);
  assert.equal(Object.hasOwn(state, 'catchUpError'), false);
  assert.equal(state.startup.catchUpError, null);

  t.mock.timers.tick(0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.state().snapshot.simulatedSeconds, 60);
  assert.equal(app.state().snapshot.parts.counter.rounds.length, 1);

  clock += interval;
  t.mock.timers.tick(interval);
  const deadline = Date.now() + 4000;
  while (app.state().snapshot.simulatedSeconds !== 120) {
    if (Date.now() > deadline) throw new Error('timed out waiting for heartbeat to reach 120s');
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(app.state().snapshot.simulatedSeconds, 120);
});

test('FatalOperationError during catchUp keeps /health fatal and consecutiveFailures 0 without root catchUpError', async (t) => {
  const interval = 25;
  const clock = 1_700_000_000_000;
  const badAddSource = `
export const id = 'source';
export const actionTypes = [];
export const initialState = { volumeMl: 0 };
export const fields = { volumeMl: { unit: 'mL', mode: 'absolute' } };

export function heartbeat(io) {
  io.add('source', 'volumeMl', 1);
}
`;
  const app = await launch(t, {
    modules: { 'source.mjs': badAddSource },
    seed: checkpoint({ wallTimeMs: clock - 2 * interval }),
    catchUpMinutes: 1,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });

  const state = app.state();
  assert.equal(Object.hasOwn(state, 'catchUpError'), false);
  assert.match(state.startup.catchUpError, /absolute/);

  const health = await (await app.get('/health')).json();
  assert.equal(health.status, 'fatal');
  assert.equal(health.ok, false);
  assert.equal(health.heartbeat.consecutiveFailures, 0);
  assert.equal(health.heartbeat.lastSuccessAtMs, null);
  assert.match(health.heartbeat.lastError, /absolute/);
});

test('expired action records are pruned before checking reserveForAction checkpoint budget', async (t) => {
  const clock = 1_700_000_000_000;
  const expired = {};
  for (let i = 0; i < 4; i++) {
    const id = `old-${i}`;
    expired[id] = {
      id,
      type: 'eat',
      action: { id, type: 'eat', note: 'x'.repeat(160) },
      payloadDigest: 'sha256:test',
      status: 'applied',
      effectiveAt: 60,
      receivedAtWallTimeMs: clock - 10_000,
      queuedAtSimulatedSeconds: 0,
      batchId: 60,
      attempts: 1,
      lastError: null,
      appliedAtSimulatedSeconds: 60,
      appliedAtWallTimeMs: clock - 5_000,
      failedReason: null,
    };
  }
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed: checkpoint({ wallTimeMs: clock, simulatedSeconds: 60, actions: expired, lastEffectiveAt: 60 }),
    gatewayOptions: {
      now: () => clock,
      actionRetentionMs: 1000,
      maxCheckpointBytes: 2500,
    },
  });

  const response = await app.post('/actions', { id: 'fresh', type: 'eat', volumeMl: 10 });
  assert.equal(response.status, 202);
  const state = app.state();
  assert.equal(Object.hasOwn(state.actions, 'old-0'), false);
  assert.equal(Object.hasOwn(state.actions, 'fresh'), true);
});

test('bounded recovery: a failed in-flight retry stays within budget while the real auto scheduler settles', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failures: 1 }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed: recoverySeed({ clock, interval }),
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });

  const settled = await waitForSettled(() => app.state());
  assert.equal(settled.snapshot.simulatedSeconds, 120);
  assert.deepEqual(settled.notifications, []);
  assert.deepEqual(settled.snapshot.parts.flaky.applied, ['a1']);
  assert.equal(settled.recovery, undefined);

  for (let attempt = 0; attempt < 10 && app.state().snapshot.simulatedSeconds < 180; attempt++) {
    await app.tick();
  }
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');
});

test('bounded recovery: consecutive retry failures neither consume budget nor leak notifications', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failures: 2 }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed: recoverySeed({ clock, interval }),
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });

  assert.equal(app.state().activeBatch.attempts, 1);
  const settled = await waitForSettled(() => app.state());
  assert.equal(settled.snapshot.simulatedSeconds, 120);
  assert.deepEqual(settled.notifications, []);
  assert.deepEqual(settled.snapshot.parts.flaky.applied, ['a1']);

  for (let attempt = 0; attempt < 10 && app.state().snapshot.simulatedSeconds < 180; attempt++) {
    await app.tick();
  }
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.notifications.length, 1);
});

test('bounded recovery: a failure in the second replay round keeps the remaining round suppressed', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failOn: [2] }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed: recoverySeed({ clock, interval }),
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });

  assert.equal(app.state().activeBatch.attempts, 1);
  assert.equal(app.state().activeBatch.targetSimulatedSeconds, 120);
  const settled = await waitForSettled(() => app.state());
  assert.equal(settled.snapshot.simulatedSeconds, 120);
  assert.deepEqual(settled.notifications, []);
  assert.deepEqual(settled.snapshot.parts.flaky.applied, ['a1']);

  for (let attempt = 0; attempt < 10 && app.state().snapshot.simulatedSeconds < 180; attempt++) {
    await app.tick();
  }
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.notifications.length, 1);
});

// Seeds the exact state a partial recovery persists: round one committed with
// a1, the second round failed once, the wall clock pre-positioned two rounds
// behind the cutoff and one round of budget left. Old checkpoints ignore the
// unknown recovery key, so this fixture boots on either implementation.
function midRecoverySeed({ clock, interval }) {
  const cutoff = clock;
  const wallTimeMs = cutoff - 2 * interval;
  const applied = {
    ...recoveryEatAction({ wallTimeMs: cutoff - 10 * interval }),
    status: 'applied',
    batchId: 60,
    attempts: 1,
    appliedAtSimulatedSeconds: 60,
    appliedAtWallTimeMs: cutoff,
  };
  return {
    ...checkpoint({
      wallTimeMs,
      simulatedSeconds: 60,
      parts: {
        interoception: { hunger: 70, fullness: 0, thirst: 0, urinaryUrgency: 0 },
        flaky: { rounds: [{ t: 60, ids: ['a1'] }], applied: ['a1'] },
        brainNotify: {
          lastSessionId: 'session-a',
          sessions: {
            'session-a': {
              lastSentAt: null,
              backoffStep: 1,
              lastUrgentSentAt: null,
              urgentBackoffStep: 0,
              levels: { hunger: 0, fullness: 0, urinary: 0, thirst: 0 },
              sensations: {},
            },
          },
        },
      },
      lastEffectiveAt: 60,
      activeBatch: {
        id: 120,
        targetSimulatedSeconds: 120,
        targetWallTimeMs: wallTimeMs + 2 * interval,
        actionIds: [],
        attempts: 1,
        lastError: 'planned failure',
        startedAtWallTimeMs: cutoff,
        suppressNotifications: true,
      },
    }),
    actions: { a1: applied },
    recovery: { remainingRounds: 1, cutoffWallTimeMs: cutoff },
  };
}

test('bounded recovery: a restart mid-recovery continues with the persisted remaining budget', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  let clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  // More downtime passes before the restart: the rounds beyond the cutoff are
  // skipped, never replayed under a re-granted budget. The seeded recovery
  // cutoff is the original boot time, five rounds earlier.
  const seed = midRecoverySeed({ clock, interval });
  clock += 5 * interval;
  const second = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed,
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });
  const settled = await waitForSettled(() => second.state());
  assert.equal(settled.snapshot.simulatedSeconds, 120);
  assert.deepEqual(settled.notifications, []);
  assert.deepEqual(settled.snapshot.parts.flaky.applied, ['a1']);
  assert.equal(settled.recovery, undefined);

  for (let attempt = 0; attempt < 10 && second.state().snapshot.simulatedSeconds < 180; attempt++) {
    await second.tick();
  }
  const state = second.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.notifications.length, 1);
});

// The checkpoint a failed recovery persists with its full remaining budget:
// the wall clock parked two rounds behind the original cutoff and the a1
// in-flight batch first in line. The later restart happens five rounds after
// that cutoff, and its boot retry fails once before the scheduler takes over.
function laterRestartRecoverySeed({ cutoff, interval }) {
  const wallTimeMs = cutoff - 2 * interval;
  return {
    ...checkpoint({
      wallTimeMs,
      simulatedSeconds: 0,
      parts: {
        interoception: { hunger: 70, fullness: 0, thirst: 0, urinaryUrgency: 0 },
      },
      pendingActionIds: ['a1'],
      actions: { a1: recoveryEatAction({ wallTimeMs }) },
      lastEffectiveAt: 60,
      activeBatch: {
        id: 60,
        targetSimulatedSeconds: 60,
        targetWallTimeMs: wallTimeMs + interval,
        actionIds: ['a1'],
        attempts: 0,
        lastError: null,
        startedAtWallTimeMs: wallTimeMs,
      },
    }),
    recovery: { remainingRounds: 2, cutoffWallTimeMs: cutoff },
  };
}

test('bounded recovery: a later restart extends the cutoff without re-granting budget and skips the added downtime', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const cutoff = 1_700_000_000_000;
  const clock = cutoff + 5 * interval;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failOn: [1] }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed: laterRestartRecoverySeed({ cutoff, interval }),
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: true,
    gatewayOptions: { now: () => clock },
  });

  const afterBoot = app.state();
  const settled = await waitForSettled(() => app.state());
  assert.equal(settled.snapshot.simulatedSeconds, 120);
  assert.equal(settled.wallTimeMs, clock);
  assert.deepEqual(settled.notifications, []);
  assert.deepEqual(settled.snapshot.parts.flaky.applied, ['a1']);
  assert.equal(settled.recovery, undefined);
  assert.equal(afterBoot.activeBatch.attempts, 1);
  assert.equal(afterBoot.recovery.cutoffWallTimeMs, clock);

  await app.tick();
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');
});

test('bounded recovery: a forced tick advances one round even with a frozen clock and spends the persisted budget', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failures: 1 }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed: recoverySeed({ clock, interval }),
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  });

  assert.equal(app.state().activeBatch.attempts, 1);

  await app.tick();
  let state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);
  assert.deepEqual(state.notifications, []);

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 120);
  assert.deepEqual(state.notifications, []);
  assert.equal(state.recovery, undefined);

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 240);
});

test('invalid recovery metadata is rejected at load', async (t) => {
  const valid = { remainingRounds: 1, cutoffWallTimeMs: 1_700_000_000_000 };
  for (const recovery of [
    { ...valid, remainingRounds: 0 },
    { ...valid, remainingRounds: -1 },
    { ...valid, remainingRounds: 1.5 },
    { ...valid, remainingRounds: '2' },
    { ...valid, cutoffWallTimeMs: -5 },
    { ...valid, cutoffWallTimeMs: null },
    { remainingRounds: 1 },
    'yes',
  ]) {
    const seed = { ...checkpoint(), recovery };
    const app = await launch(t, {
      modules: { 'counter.mjs': counterSource() },
      seed,
      expectReadyReject: true,
    });
    assert.ok(app.readyError, String(JSON.stringify(recovery)));
    assert.match(app.readyError.message, /recovery/i, String(JSON.stringify(recovery)));
  }
});

test('resuming from a pause abandons recovery metadata and suppression', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = join(root, 'state', 'body-state.json');
  const interval = 25;
  const clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const launchOptions = {
    dir: root,
    statePath,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failures: 1 }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  };
  const first = await launch(t, {
    ...launchOptions,
    seed: recoverySeed({ clock, interval }),
  });
  assert.equal(first.state().activeBatch.attempts, 1);
  assert.equal(first.state().activeBatch.suppressNotifications, true);

  await first.gateway.stop();
  setActiveFlag(statePath, false);
  const paused = await launch(t, launchOptions);
  await paused.gateway.stop();

  setActiveFlag(statePath, true);
  const resumed = await launch(t, launchOptions);
  const restored = resumed.state();
  assert.equal(restored.snapshot.simulatedSeconds, 0);
  assert.equal(restored.recovery, undefined);
  assert.equal(restored.activeBatch.suppressNotifications, undefined);

  await resumed.tick();
  const state = resumed.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');
});

test('binding out of dormancy abandons recovery metadata and suppression', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const clock = 1_700_000_000_000;
  const countPath = join(root, 'control', 'count');
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control', 'release'), '');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': roundFlakySource({ countPath, failures: 1 }),
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed: { ...recoverySeed({ clock, interval }), boundSessionId: 'session-a' },
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock, requireBinding: true },
  });

  assert.equal(app.state().activeBatch.attempts, 1);
  assert.equal(app.state().recovery !== undefined, true);

  const unbound = await app.post('/unbind', {});
  assert.equal(unbound.status, 200);

  const bound = await app.post('/bind', { sessionId: 'session-a' });
  assert.equal(bound.status, 200);
  const rebound = app.state();
  assert.equal(rebound.recovery, undefined);
  assert.equal(rebound.activeBatch.suppressNotifications, undefined);

  await app.tick();
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');
});

test('dsh-7ih.10 (G3): skipping old rounds remaps unlocked queued actions and lastEffectiveAt without delaying new actions', async (t) => {
  const interval = 25;
  const startClock = 1_700_000_000_000;
  let clock = startClock;
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = join(root, 'body-state.json');
  const launchOpts = {
    dir: root,
    statePath,
    modules: { 'flaky.mjs': roundFlakySource({ countPath: join(root, 'c1') }) },
    catchUpMinutes: 3,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  };
  const first = await launch(t, launchOpts);
  assert.equal(first.state().snapshot.simulatedSeconds, 0);

  // Backlog 10 intervals without ticking, accept a1 (effectiveAt = 660), then stop before catch-up.
  clock = startClock + 10 * interval;
  const a1Res = await first.post('/actions', { id: 'a1', type: 'eat' });
  assert.equal(a1Res.status, 202);
  assert.equal((await a1Res.json()).effectiveAt, 660);
  await first.gateway.stop();

  // Restart at the same wall clock with catchUpMinutes=3: skips 7 intervals, runs 3 (sim = 180).
  const restarted = await launch(t, launchOpts);
  const afterCatchUp = restarted.state();
  assert.equal(afterCatchUp.snapshot.simulatedSeconds, 180);
  assert.equal(afterCatchUp.wallTimeMs, startClock + 10 * interval);
  assert.equal(afterCatchUp.actions.a1.effectiveAt, 240);
  assert.equal(afterCatchUp.actions.a1.originalEffectiveAt, 660);
  assert.equal(afterCatchUp.lastEffectiveAt, 240);

  // Idempotent retry of a1 reflects the remapped effectiveAt and originalEffectiveAt.
  const retryA1 = await restarted.post('/actions', { id: 'a1', type: 'eat' });
  assert.equal(retryA1.status, 200);
  const retryBody = await retryA1.json();
  assert.equal(retryBody.effectiveAt, 240);
  assert.equal(retryBody.originalEffectiveAt, 660);

  // New action a2 submitted right after restart schedules at 240 (zero 8-round delay) and settles after a1 in FIFO order.
  const a2Res = await restarted.post('/actions', { id: 'a2', type: 'eat' });
  assert.equal(a2Res.status, 202);
  assert.equal((await a2Res.json()).effectiveAt, 240);

  clock += interval;
  assert.deepEqual(await restarted.tick(), { ran: true, failed: false });
  const finalState = restarted.state();
  assert.equal(finalState.snapshot.simulatedSeconds, 240);
  assert.deepEqual(finalState.snapshot.parts.flaky.applied, ['a1', 'a2']);
});

test('dsh-7ih.10 (G3): mid-window action, restart idempotency across failed recovery, and empty-queue catchUpMinutes=0', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const startClock = 1_700_000_000_000;
  let clock = startClock;

  // Case A: a0 queued at +2 intervals (180), a1 queued at +10 intervals (660), restart with catchUpMinutes=3 (skip 7).
  // a0 remaps to 60 (runs in catch-up round 1), a1 remaps to 240; order & monotonicity preserved.
  const dirA = join(root, 'a');
  mkdirSync(dirA, { recursive: true });
  const optsA = {
    dir: dirA,
    modules: { 'flaky.mjs': roundFlakySource({ countPath: join(dirA, 'c') }) },
    catchUpMinutes: 3,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  };
  const bodyA = await launch(t, optsA);
  clock = startClock + 2 * interval;
  assert.equal((await bodyA.post('/actions', { id: 'a0', type: 'eat' })).status, 202);
  clock = startClock + 10 * interval;
  assert.equal((await bodyA.post('/actions', { id: 'a1', type: 'eat' })).status, 202);
  await bodyA.gateway.stop();

  const resumedA = await launch(t, optsA);
  assert.equal(resumedA.state().snapshot.simulatedSeconds, 180);
  assert.deepEqual(resumedA.state().snapshot.parts.flaky.applied, ['a0']);
  assert.equal(resumedA.state().actions.a0.originalEffectiveAt, 180);
  assert.equal(resumedA.state().actions.a1.effectiveAt, 240);
  assert.equal(resumedA.state().actions.a1.originalEffectiveAt, 660);

  // Case B: failed recovery restart keeps locked activeBatch intact, never double-subtracts initial skip,
  // and keeps originalEffectiveAt from the first remap across a second skip at final recovery commit.
  const dirB = join(root, 'b');
  mkdirSync(join(dirB, 'control'), { recursive: true });
  const countB = join(dirB, 'control', 'count');
  const startB = startClock;
  clock = startB;
  const optsB = {
    dir: dirB,
    modules: { 'flaky.mjs': roundFlakySource({ countPath: countB, failures: 1 }) },
    catchUpMinutes: 2,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  };
  // Seed: activeBatch a1 locked at 60, unlocked a2 queued at 660, wallTimeMs = startB, elapsed = 10 -> catchUp=2 skips 8 (480s).
  // a1 stays locked at 60, a2 remaps to max(120, 660 - 480) = 180 (originalEffectiveAt = 660).
  const seedB = {
    ...recoverySeed({ clock: startB, interval }),
    wallTimeMs: startB,
    pendingActionIds: ['a1', 'a2'],
    actions: {
      ...recoverySeed({ clock: startB, interval }).actions,
      a2: {
        id: 'a2',
        type: 'eat',
        status: 'queued',
        effectiveAt: 660,
        receivedAtWallTimeMs: startB + 10 * interval,
        payloadDigest: null,
        queuedAtSimulatedSeconds: 0,
        attempts: 0,
        lastError: null,
        appliedAtSimulatedSeconds: null,
        appliedAtWallTimeMs: null,
        failedReason: null,
        action: { id: 'a2', type: 'eat' },
      },
    },
    lastEffectiveAt: 660,
  };
  clock = startB + 10 * interval;
  const firstB = await launch(t, { ...optsB, seed: seedB });
  assert.equal(firstB.state().activeBatch.targetSimulatedSeconds, 60);
  assert.equal(firstB.state().actions.a2.effectiveAt, 180);
  assert.equal(firstB.state().actions.a2.originalEffectiveAt, 660);
  await firstB.gateway.stop();

  // Restart again 4 intervals later: recovery extends cutoff by 4 intervals; initial 8 skipped rounds are NOT subtracted again.
  clock = startB + 14 * interval;
  const secondB = await launch(t, optsB);
  // 1st recovery round commits a1 (sim=60, 1 remaining); 2nd round commits sim=120 and skips the 4 extra intervals (240s).
  assert.equal(secondB.state().snapshot.simulatedSeconds, 120);
  assert.deepEqual(secondB.state().snapshot.parts.flaky.applied, ['a1']);
  // a2 was 180, skipped 4 intervals -> remapped to max(180, 180 - 240) = 180, preserving first originalEffectiveAt = 660.
  assert.equal(secondB.state().actions.a2.effectiveAt, 180);
  assert.equal(secondB.state().actions.a2.originalEffectiveAt, 660);
  clock += interval;
  await secondB.tick();
  assert.deepEqual(secondB.state().snapshot.parts.flaky.applied, ['a1', 'a2']);

  // Case C: catchUpMinutes=0 when the only backlogged action becomes failed/no-handler on restart:
  // empty queue must still shift lastEffectiveAt down so the next action runs at 60s, not 660s.
  const dirC = join(root, 'c');
  mkdirSync(dirC, { recursive: true });
  clock = startClock;
  const cSeedBody = await launch(t, {
    dir: dirC,
    modules: { 'flaky.mjs': roundFlakySource({ countPath: join(dirC, 'c') }) },
    catchUpMinutes: 0,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  });
  clock = startClock + 10 * interval;
  assert.equal((await cSeedBody.post('/actions', { id: 'gone', type: 'eat' })).status, 202);
  await cSeedBody.gateway.stop();

  const cRestarted = await launch(t, {
    dir: dirC,
    modules: { 'other.mjs': `export const id = 'other'; export const initialState = {}; export const actionTypes = ['drink']; export const fields = {}; export function heartbeat() {}` },
    catchUpMinutes: 0,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: { now: () => clock },
  });
  assert.equal(cRestarted.state().actions.gone.status, 'failed');
  assert.equal(cRestarted.state().lastEffectiveAt, 60);
  const nextAct = await cRestarted.post('/actions', { id: 'next', type: 'drink' });
  assert.equal(nextAct.status, 202);
  assert.equal((await nextAct.json()).effectiveAt, 60);
});

test('dsh-qz2.12 heartbeatBatch catch-up: multi-round prefix, mid-batch throw/fatal/timeout, and pending-action split', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const interval = 25;
  const startClock = 1_700_000_000_000;

  // Case 1: 12-round action-free catch-up executes via heartbeatBatch and records observedRounds + edges
  const dir1 = join(root, 'ok');
  mkdirSync(dir1, { recursive: true });
  let clock1 = startClock;
  const okModules = {
    'src.mjs': `
      export const id = 'src';
      export const actionTypes = ['eat'];
      export const initialState = { level: 100, applied: [] };
      export const fields = {
        level: { unit: '1', mode: 'absolute', transferOut: ['sink.level'] },
        applied: { unit: '1', mode: 'absolute' },
      };
      export function heartbeat(io) {
        const own = io.read('src');
        io.transfer('src', 'level', 'sink', 'level', 1);
        io.write({ level: own.level, applied: [...own.applied, ...io.actions.map((a) => a.id)] });
      }
    `,
    'sink.mjs': `
      export const id = 'sink';
      export const actionTypes = [];
      export const initialState = { level: 0, seen: 0 };
      export const fields = {
        level: { unit: '1', mode: 'absolute', transferIn: ['src.level'] },
        seen: { unit: '1', mode: 'absolute' },
      };
      export function heartbeat(io) {
        const s = io.read('src');
        const own = io.read('sink');
        io.write({ level: own.level, seen: s.level });
      }
    `,
  };
  const body1 = await launch(t, { dir: dir1, modules: okModules, catchUpMinutes: 20, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock1 } });
  await body1.gateway.stop();
  clock1 = startClock + 12 * interval;
  const resumed1 = await launch(t, { dir: dir1, modules: okModules, catchUpMinutes: 20, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock1 } });
  assert.equal(resumed1.state().snapshot.simulatedSeconds, 720);
  assert.equal(resumed1.state().snapshot.parts.src.level, 88);
  assert.equal(resumed1.state().snapshot.parts.sink.level, 12);
  assert.equal(resumed1.gateway.getGraph().generatedFrom.observedRounds, 12);
  assert.ok(resumed1.gateway.getGraph().edges.reads.some((e) => e.fromPart === 'sink' && e.toPart === 'src' && e.toField === 'level'));
  await resumed1.gateway.stop();

  // Case 2: Mid-batch script throw on round 4 (sim=240) preserves first 3 rounds & retries online cleanly
  const dir2 = join(root, 'throw');
  mkdirSync(dir2, { recursive: true });
  const failFlag = join(dir2, 'fail-once');
  writeFileSync(failFlag, '1');
  const throwModules = {
    'worker.mjs': `
      import { existsSync, unlinkSync } from 'node:fs';
      export const id = 'worker';
      export const actionTypes = [];
      export const initialState = { count: 0 };
      export const fields = { count: { unit: '1', mode: 'absolute' } };
      export function heartbeat(io) {
        if (io.simulatedSeconds === 240 && existsSync(${JSON.stringify(failFlag)})) {
          unlinkSync(${JSON.stringify(failFlag)});
          throw new Error('mid-batch boom at 240s');
        }
        io.write({ count: io.read('worker').count + 1 });
      }
    `,
  };
  let clock2 = startClock;
  const seed2 = await launch(t, { dir: dir2, modules: throwModules, catchUpMinutes: 10, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock2 } });
  await seed2.gateway.stop();
  clock2 = startClock + 10 * interval;
  const resumed2 = await launch(t, { dir: dir2, modules: throwModules, catchUpMinutes: 10, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock2 } });
  assert.equal(resumed2.state().snapshot.simulatedSeconds, 180);
  assert.equal(resumed2.state().snapshot.parts.worker.count, 3);
  assert.equal(resumed2.state().recovery.remainingRounds, 7);
  assert.equal(resumed2.state().activeBatch.targetSimulatedSeconds, 240);
  assert.equal(resumed2.state().activeBatch.attempts, 1);
  assert.match(resumed2.state().activeBatch.lastError, /mid-batch boom at 240s/);
  assert.equal(resumed2.state().activeBatch.suppressNotifications, true);
  assert.deepEqual(await resumed2.tick(), { ran: true, failed: false });
  assert.equal(resumed2.state().snapshot.simulatedSeconds, 240);
  assert.equal(resumed2.state().recovery.remainingRounds, 6);
  await resumed2.gateway.stop();

  // Case 3: Mid-batch FatalOperationError on round 4 preserves first 3 rounds and sets /health fatal
  const dir3 = join(root, 'fatal');
  mkdirSync(dir3, { recursive: true });
  const fatalModules = {
    'src.mjs': `
      export const id = 'src';
      export const actionTypes = [];
      export const initialState = { level: 3 };
      export const fields = { level: { unit: '1', mode: 'absolute', transferOut: ['sink.level'] } };
      export function heartbeat(io) {
        io.transfer('src', 'level', 'sink', 'level', 1);
        io.write({ level: io.read('src').level });
      }
    `,
    'sink.mjs': `
      export const id = 'sink';
      export const actionTypes = [];
      export const initialState = { level: 0 };
      export const fields = { level: { unit: '1', mode: 'absolute', transferIn: ['src.level'] } };
      export function heartbeat(io) {
        io.write({ level: io.read('sink').level });
      }
    `,
  };
  let clock3 = startClock;
  const seed3 = await launch(t, { dir: dir3, modules: fatalModules, catchUpMinutes: 10, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock3 } });
  await seed3.gateway.stop();
  clock3 = startClock + 10 * interval;
  const resumed3 = await launch(t, { dir: dir3, modules: fatalModules, catchUpMinutes: 10, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock3 } });
  assert.equal(resumed3.state().snapshot.simulatedSeconds, 180);
  assert.equal(resumed3.state().activeBatch, null);
  const health3 = resumed3.gateway.getHealth();
  assert.equal(health3.status, 'fatal');
  assert.equal(health3.fatal.batchTargetSimulatedSeconds, 240);
  await resumed3.gateway.stop();

  // Case 4: Mid-window pending action splits heartbeatBatch so action runs on exact target round
  const dir4 = join(root, 'pending');
  mkdirSync(dir4, { recursive: true });
  let clock4 = startClock;
  const seed4 = await launch(t, { dir: dir4, modules: okModules, catchUpMinutes: 10, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock4 } });
  clock4 = startClock + 4 * interval;
  assert.equal((await seed4.post('/actions', { id: 'mid-eat', type: 'eat' })).status, 202);
  await seed4.gateway.stop();
  clock4 = startClock + 10 * interval;
  const resumed4 = await launch(t, { dir: dir4, modules: okModules, catchUpMinutes: 10, heartbeatIntervalMs: interval, autoTick: false, gatewayOptions: { now: () => clock4 } });
  assert.equal(resumed4.state().snapshot.simulatedSeconds, 600);
  assert.equal(resumed4.state().actions['mid-eat'].status, 'applied');
  assert.equal(resumed4.state().actions['mid-eat'].appliedAtSimulatedSeconds, 300);
  assert.deepEqual(resumed4.state().snapshot.parts.src.applied, ['mid-eat']);
  await resumed4.gateway.stop();

  // Case 5: Mid-batch script timeout aborts batch atomically and persists activeBatch with attempts=1
  const dir5 = join(root, 'timeout');
  mkdirSync(dir5, { recursive: true });
  const hangModules = {
    'hanger.mjs': `
      export const id = 'hanger';
      export const actionTypes = [];
      export const initialState = { count: 0 };
      export const fields = { count: { unit: '1', mode: 'absolute' } };
      export function heartbeat(io) {
        if (io.simulatedSeconds === 180) {
          while (true) {}
        }
        io.write({ count: io.read('hanger').count + 1 });
      }
    `,
  };
  let clock5 = startClock;
  const seed5 = await launch(t, { dir: dir5, modules: hangModules, catchUpMinutes: 6, heartbeatIntervalMs: interval, scriptTimeoutMs: 2000, autoTick: false, gatewayOptions: { now: () => clock5 } });
  await seed5.gateway.stop();
  clock5 = startClock + 6 * interval;
  const resumed5 = await launch(t, { dir: dir5, modules: hangModules, catchUpMinutes: 6, heartbeatIntervalMs: interval, scriptTimeoutMs: 400, autoTick: false, gatewayOptions: { now: () => clock5 } });
  assert.equal(resumed5.state().snapshot.simulatedSeconds, 0);
  assert.equal(resumed5.state().activeBatch.targetSimulatedSeconds, 60);
  assert.equal(resumed5.state().activeBatch.attempts, 1);
  assert.match(resumed5.state().activeBatch.lastError, /timed out/);
  await resumed5.gateway.stop();
});
