import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { checkpoint, launch, makeTempDir, rawRequest, until } from '../test-support/harness.mjs';
import { blockingSource, counterSource } from '../test-support/models.mjs';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function bindingProbeSource() {
  return `
export const id = 'probe';
export const actionTypes = ['eat'];
export const initialState = { seenBoundIds: [], rounds: 0, appliedIds: [] };
export const fields = {
  seenBoundIds: { unit: '1', mode: 'absolute' },
  rounds: { unit: '1', mode: 'absolute' },
  appliedIds: { unit: '1', mode: 'absolute' },
};

export function heartbeat(io) {
  const prev = io.read('probe') ?? initialState;
  const rounds = (prev.rounds ?? 0) + 1;
  const seenBoundIds = [...(prev.seenBoundIds ?? []), io.boundSessionId ?? null];
  const appliedIds = [...(prev.appliedIds ?? []), ...io.actions.map((action) => action.id)];
  io.write({ seenBoundIds, rounds, appliedIds });
  if (io.boundSessionId) {
    io.notify({
      mode: 'context',
      sessionId: io.boundSessionId,
      text: '身体感到微渴。',
    });
  }
}
`;
}

test('requireBinding starts dormant, skips catchUp, halts heartbeats, and rejects POST /actions with 409', async (t) => {
  let nowMs = 1_000_000;
  const seed = checkpoint({
    wallTimeMs: 100_000,
    simulatedSeconds: 120,
    parts: {
      counter: { rounds: [], applied: [], volumeMl: 0 },
    },
  });

  const body = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    catchUpMinutes: 10,
    heartbeatIntervalMs: 60_000,
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
      defaultNsfw: false,
    },
  });

  assert.equal(body.gateway.isDormant(), true);
  assert.equal(body.gateway.getBoundSessionId(), null);
  assert.equal(body.gateway.getNsfw(), false);

  const healthRes = await body.get('/health');
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.active, true);
  assert.equal(health.dormant, true);
  assert.equal(health.boundSessionId, null);
  assert.equal(health.nsfw, false);
  assert.equal(health.simulatedSeconds, 120);
  assert.equal(health.wallTimeMs, 1_000_000);

  const saved = body.state();
  assert.equal(saved.startup.caughtUpSeconds, 0);
  assert.deepEqual(saved.snapshot.parts.counter.rounds, []);

  const tickOutcome = await body.tick();
  assert.deepEqual(tickOutcome, { ran: false, failed: false, dormant: true });
  assert.equal(body.gateway.getState().simulatedSeconds, 120);

  const actionRes = await body.post('/actions', {
    id: 'act-while-dormant',
    type: 'eat',
    volumeMl: 200,
    sessionId: 'session-a',
  });
  assert.equal(actionRes.status, 409);
  const actionBody = await actionRes.json();
  assert.equal(actionBody.dormant, true);
  assert.equal(actionBody.boundSessionId, null);
  assert.match(actionBody.error, /dormant/i);
  assert.deepEqual(body.state().pendingActionIds, []);
});

test('dormant Gateway with autoTick true does not advance heartbeats until bound', async (t) => {
  let nowMs = 5_000;
  const body = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    heartbeatIntervalMs: 10,
    autoTick: true,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(body.gateway.isDormant(), true);
  assert.equal(body.gateway.getState().simulatedSeconds, 0);
  assert.deepEqual(body.gateway.getState().parts.counter.rounds, []);
});

test('standalone Gateway keeps ticking after both kinds of unbind', async (t) => {
  let nowMs = 0;
  const intervalMs = 25;
  const body = await launch(t, {
    modules: { 'counter.mjs': counterSource() }, autoTick: true,
    heartbeatIntervalMs: intervalMs, gatewayOptions: { now: () => nowMs },
  });

  for (const sessionId of [null, 'session-a']) {
    if (sessionId) await body.gateway.bindSession(sessionId);
    const response = await body.post('/unbind', sessionId ? { sessionId } : {});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).dormant, false);
    const target = body.gateway.getState().simulatedSeconds + 180;
    nowMs += 3 * intervalMs;
    await until(() => body.gateway.getState().simulatedSeconds === target);
    const health = await (await body.get('/health')).json();
    assert.equal(health.ok, true);
    assert.equal(health.dormant, false);
    assert.equal(health.simulatedSeconds, target);
  }
});

test('unbinding during a heartbeat stops automatic scheduling when binding is required', async (t) => {
  const dir = makeTempDir();
  const startedPath = join(dir, 'started');
  const releasePath = join(dir, 'release');
  let nowMs = 0;
  let clockReads = 0;
  const body = await launch(t, {
    dir, modules: { 'blocking.mjs': blockingSource({ startedPath, releasePath }) },
    autoTick: true, scriptTimeoutMs: 6000, heartbeatIntervalMs: 25,
    gatewayOptions: { requireBinding: true, now() { clockReads++; return nowMs; } },
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await body.gateway.bindSession('session-a');
  nowMs = 75;
  let unbind;
  try {
    await until(() => existsSync(startedPath));
    unbind = body.gateway.unbindSession('session-a');
  } finally {
    writeFileSync(releasePath, '');
  }
  assert.equal((await unbind).dormant, true);
  const readsAfterUnbind = clockReads;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(clockReads, readsAfterUnbind);
  assert.equal(body.gateway.getState().simulatedSeconds, 60);
});

test('POST /bind and gateway.bindSession wake from dormancy, re-anchor wallTimeMs with zero catch-up, inject io.boundSessionId, and allow actions', async (t) => {
  let nowMs = 10_000;
  const body = await launch(t, {
    modules: { 'probe.mjs': bindingProbeSource() },
    catchUpMinutes: 10,
    heartbeatIntervalMs: 60_000,
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
      defaultNsfw: true,
    },
  });

  // Advance wall clock significantly while dormant; binding must not catch up.
  nowMs = 6_010_000;
  const bindRes = await body.post('/bind', { sessionId: '  session-alpha  ' });
  assert.equal(bindRes.status, 200);
  const bindJson = await bindRes.json();
  assert.deepEqual(bindJson, {
    ok: true,
    active: true,
    dormant: false,
    boundSessionId: 'session-alpha',
    nsfw: true,
    nsfwSexual: true,
    nsfwLactation: true,
  });

  const health = await (await body.get('/health')).json();
  assert.equal(health.dormant, false);
  assert.equal(health.boundSessionId, 'session-alpha');
  assert.equal(health.nsfw, true);
  assert.equal(health.wallTimeMs, 6_010_000);
  assert.equal(health.simulatedSeconds, 0);
  assert.equal(body.gateway.getState().parts.probe.rounds, 0);

  const actRes = await body.post('/actions', {
    id: 'act-1',
    type: 'eat',
    volumeMl: 150,
    sessionId: 'session-alpha',
  });
  assert.equal(actRes.status, 202);

  nowMs += 60_000;
  const tickOutcome = await body.tick();
  assert.deepEqual(tickOutcome, { ran: true, failed: false });

  const state = body.gateway.getState();
  assert.equal(state.simulatedSeconds, 60);
  assert.deepEqual(state.parts.probe, {
    seenBoundIds: ['session-alpha'],
    rounds: 1,
    appliedIds: ['act-1'],
  });
  const notifications = body.gateway.getNotifications();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].sessionId, 'session-alpha');
  assert.equal(notifications[0].text, '身体感到微渴。');

  // Re-binding via gateway.bindSession or POST /bind while bound to another session is rejected with 409.
  await assert.rejects(
    () => body.gateway.bindSession('session-beta'),
    (error) => error?.statusCode === 409 && /already bound/i.test(error.message),
  );
  const rebindHttp = await body.post('/bind', { sessionId: 'session-beta' });
  assert.equal(rebindHttp.status, 409);
  assert.equal(body.gateway.getBoundSessionId(), 'session-alpha');

  // Actions from another session or missing sessionId are rejected with 403 while bound.
  const spoofAct = await body.post('/actions', {
    id: 'act-spoof',
    type: 'eat',
    volumeMl: 100,
    sessionId: 'session-beta',
  });
  assert.equal(spoofAct.status, 403);
  const missingSessionAct = await body.post('/actions', {
    id: 'act-missing-session',
    type: 'eat',
    volumeMl: 100,
  });
  assert.equal(missingSessionAct.status, 403);

  // Unbinding with a mismatching expectedSessionId fails; matching unbind clears pending notifications for that session.
  await assert.rejects(
    () => body.gateway.unbindSession('session-beta'),
    (error) => error?.statusCode === 409,
  );
  const unbindHttpMismatch = await body.post('/unbind', { sessionId: 'session-beta' });
  assert.equal(unbindHttpMismatch.status, 409);
  assert.equal(body.gateway.getBoundSessionId(), 'session-alpha');

  await body.gateway.unbindSession('session-alpha');
  assert.equal(body.gateway.getBoundSessionId(), null);
  assert.deepEqual(body.gateway.getNotifications(), []);

  await body.gateway.bindSession('session-beta');
  nowMs += 60_000;
  await body.tick();
  const afterSecondTick = body.gateway.getState();
  assert.deepEqual(afterSecondTick.parts.probe.seenBoundIds, ['session-alpha', 'session-beta']);
});

test('POST /bind injects io.boundSessionId into real brainNotify on full human-organs manifest', async (t) => {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  let nowMs = 0;
  const gateway = startGateway({
    manifestPath: join(root, 'body-modules.json'),
    statePath,
    port: 0,
    autoTick: false,
    now: () => nowMs,
    requireBinding: true,
    defaultNsfw: false,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const info = await gateway.ready;
  assert.equal(gateway.isDormant(), true);

  // Trigger a clear sensation before binding? Since dormant blocks actions, bind first then fast-forward or enqueue.
  await gateway.bindSession('session-real-notify');
  assert.equal(gateway.isDormant(), false);

  // Enqueue a big solid meal to stimulate fullness notice or verify brainNotify tracks boundSessionId.
  const res = await fetch(`${info.url}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'big-meal-1',
      type: 'eat',
      volumeMl: 900,
      energyKcal: 800,
      mealKind: 'solid',
      sessionId: 'session-real-notify',
    }),
  });
  assert.equal(res.status, 202);

  nowMs += 60_000;
  await gateway.tick();

  const brainNotify = gateway.getState().parts.brainNotify;
  assert.equal(brainNotify.lastSessionId, 'session-real-notify');
  assert.ok(Object.hasOwn(brainNotify.sessions, 'session-real-notify'));
});

test('POST /unbind and gateway.unbindSession return Gateway to dormant without altering active or catching up on rebind', async (t) => {
  let nowMs = 1_000;
  const body = await launch(t, {
    modules: { 'probe.mjs': bindingProbeSource() },
    seed: {
      ...checkpoint({ wallTimeMs: 1_000, simulatedSeconds: 0 }),
      boundSessionId: 'session-initial',
    },
    catchUpMinutes: 10,
    heartbeatIntervalMs: 60_000,
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
    },
  });

  assert.equal(body.gateway.isDormant(), false);
  assert.equal(body.gateway.getBoundSessionId(), 'session-initial');

  const unbindRes = await body.post('/unbind', {});
  assert.equal(unbindRes.status, 200);
  const unbindJson = await unbindRes.json();
  assert.deepEqual(unbindJson, {
    ok: true,
    active: true,
    dormant: true,
    boundSessionId: null,
    nsfw: false,
    nsfwSexual: false,
    nsfwLactation: false,
  });

  assert.equal(body.gateway.isDormant(), true);
  assert.equal(body.gateway.getBoundSessionId(), null);

  const health = await (await body.get('/health')).json();
  assert.equal(health.active, true);
  assert.equal(health.dormant, true);
  assert.equal(health.boundSessionId, null);

  assert.deepEqual(await body.tick(), { ran: false, failed: false, dormant: true });
  const rejected = await body.post('/actions', {
    id: 'act-after-unbind',
    type: 'eat',
    volumeMl: 100,
    sessionId: 'session-initial',
  });
  assert.equal(rejected.status, 409);

  // Advance clock while dormant, re-bind via gateway.bindSession, ensure zero catch-up.
  nowMs = 900_000;
  const rebound = await body.gateway.bindSession('session-resumed');
  assert.equal(rebound.dormant, false);
  assert.equal(rebound.active, true);
  assert.equal(rebound.boundSessionId, 'session-resumed');
  assert.equal(body.state().wallTimeMs, 900_000);
  assert.equal(body.gateway.getState().simulatedSeconds, 0);

  // Also test gateway.unbindSession directly.
  const unboundAgain = await body.gateway.unbindSession();
  assert.equal(unboundAgain.dormant, true);
  assert.equal(unboundAgain.active, true);
  assert.equal(unboundAgain.boundSessionId, null);
});

test('bind/unbind preserve active: false when body is paused', async (t) => {
  let nowMs = 5_000;
  const body = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed: {
      ...checkpoint({ wallTimeMs: 1_000, simulatedSeconds: 300 }),
      active: false,
      nsfw: true,
    },
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
      defaultNsfw: false,
    },
  });

  const healthBefore = await (await body.get('/health')).json();
  assert.equal(healthBefore.active, false);
  assert.equal(healthBefore.dormant, true);
  assert.equal(healthBefore.boundSessionId, null);
  assert.equal(healthBefore.nsfw, true);

  const bindRes = await body.post('/bind', { sessionId: 'session-paused' });
  assert.equal(bindRes.status, 200);
  const bindJson = await bindRes.json();
  assert.deepEqual(bindJson, {
    ok: true,
    active: false,
    dormant: false,
    boundSessionId: 'session-paused',
    nsfw: true,
    nsfwSexual: true,
    nsfwLactation: true,
  });

  assert.deepEqual(await body.tick(), { ran: false, failed: false, paused: true });
  const actionRes = await body.post('/actions', {
    id: 'act-paused',
    type: 'eat',
    volumeMl: 100,
    sessionId: 'session-paused',
  });
  assert.equal(actionRes.status, 409);
  assert.equal((await actionRes.json()).active, false);

  const unbindRes = await body.post('/unbind', {});
  assert.equal(unbindRes.status, 200);
  const unbindJson = await unbindRes.json();
  assert.deepEqual(unbindJson, {
    ok: true,
    active: false,
    dormant: true,
    boundSessionId: null,
    nsfw: true,
    nsfwSexual: true,
    nsfwLactation: true,
  });
});

test('POST /bind and /unbind validate HTTP methods, content-type, and payloads', async (t) => {
  const body = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    autoTick: false,
    gatewayOptions: {
      now: () => 0,
      requireBinding: true,
    },
  });

  const getBind = await body.get('/bind');
  assert.equal(getBind.status, 405);
  assert.equal(getBind.headers.get('allow'), 'POST');

  const getUnbind = await body.get('/unbind');
  assert.equal(getUnbind.status, 405);
  assert.equal(getUnbind.headers.get('allow'), 'POST');

  const wrongContentType = await rawRequest(body.base, {
    method: 'POST',
    path: '/bind',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ sessionId: 'session-a' }),
  });
  assert.equal(wrongContentType.status, 415);

  const invalidJson = await rawRequest(body.base, {
    method: 'POST',
    path: '/bind',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(invalidJson.status, 400);

  for (const invalidPayload of [{}, { sessionId: '' }, { sessionId: '   ' }, { sessionId: 42 }, []]) {
    const res = await body.post('/bind', invalidPayload);
    assert.equal(res.status, 400);
    const err = await res.json();
    assert.equal(err.error, 'Expected a nonempty sessionId');
  }

  assert.equal(body.gateway.isDormant(), true);
  assert.equal(body.gateway.getBoundSessionId(), null);

  await assert.rejects(() => body.gateway.bindSession(''), TypeError);
  await assert.rejects(() => body.gateway.bindSession('   '), TypeError);

  await body.gateway.bindSession('session-a');
  const payload = JSON.stringify({ sessionId: 'session-other' });
  for (const headers of [
    { 'content-type': 'text/plain' },
    { 'content-length': Buffer.byteLength(payload) },
  ]) {
    const response = await rawRequest(body.base, { method: 'POST', path: '/unbind', headers, body: payload });
    assert.equal(response.status, 415);
    assert.equal(body.gateway.getBoundSessionId(), 'session-a');
  }
  assert.equal((await body.post('/unbind', { sessionId: 'session-other' })).status, 409);
  const empty = await rawRequest(body.base, { method: 'POST', path: '/unbind' });
  assert.equal(empty.status, 200);
  assert.equal(body.gateway.getBoundSessionId(), null);
});

test('handoverSession wakes dormant like bind, is idempotent on the same session, and stays off HTTP/tools', async (t) => {
  let nowMs = 1_000;
  const body = await launch(t, {
    modules: { 'probe.mjs': bindingProbeSource() },
    catchUpMinutes: 10,
    heartbeatIntervalMs: 60_000,
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
      defaultNsfw: true,
    },
  });
  assert.equal(body.gateway.isDormant(), true);

  nowMs = 6_010_000;
  const handed = await body.gateway.handoverSession('  session-hand  ', { expectedSessionId: null });
  assert.deepEqual(handed, {
    ok: true,
    active: true,
    dormant: false,
    boundSessionId: 'session-hand',
    nsfw: true,
    nsfwSexual: true,
    nsfwLactation: true,
  });
  const health = await (await body.get('/health')).json();
  assert.equal(health.dormant, false);
  assert.equal(health.boundSessionId, 'session-hand');
  assert.equal(health.wallTimeMs, 6_010_000);
  assert.equal(health.simulatedSeconds, 0);
  assert.equal(body.gateway.getState().parts.probe.rounds, 0);

  const beforeNoop = body.state();
  const noop = await body.gateway.handoverSession('session-hand');
  assert.equal(noop.boundSessionId, 'session-hand');
  assert.equal(noop.dormant, false);
  assert.deepEqual(body.state(), beforeNoop);

  const route = await rawRequest(body.base, {
    method: 'POST',
    path: '/handover',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-x' }),
  });
  assert.equal(route.status, 404);
  const bindHttp = await body.post('/bind', { sessionId: 'session-x' });
  assert.equal(bindHttp.status, 409);

  const adapter = body.gateway.createAdapter();
  assert.equal(typeof adapter.handoverSession, 'function');
  adapter.close();

  await assert.rejects(() => body.gateway.handoverSession(''), TypeError);
  await assert.rejects(() => body.gateway.handoverSession('   '), TypeError);
  await assert.rejects(() => body.gateway.handoverSession(42), TypeError);
  await assert.rejects(() => body.gateway.handoverSession('session-x', { expectedSessionId: '' }), TypeError);
  await assert.rejects(() => body.gateway.handoverSession('session-x', null), TypeError);
});

test('handoverSession atomically replaces binding with cleanup, preserves continuous clock/recovery, and enforces expected old session', async (t) => {
  let nowMs = 1_000_000;
  const interval = 60_000;
  const wallTimeMs = nowMs;
  const action = {
    id: 'a1',
    type: 'eat',
    action: { id: 'a1', type: 'eat', volumeMl: 100 },
    payloadDigest: 'sha256:test',
    status: 'queued',
    effectiveAt: 180,
    receivedAtWallTimeMs: wallTimeMs,
    queuedAtSimulatedSeconds: 120,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
  const makeNotification = (id, sessionId) => ({
    id,
    mode: 'context',
    sessionId,
    text: '身体感受：测试。',
    createdAtSimulatedSeconds: 120,
    createdAtWallTimeMs: wallTimeMs,
  });
  const seed = {
    ...checkpoint({
      wallTimeMs,
      simulatedSeconds: 120,
      pendingActionIds: ['a1'],
      actions: { a1: action },
      lastEffectiveAt: 180,
      activeBatch: {
        id: 180,
        targetSimulatedSeconds: 180,
        targetWallTimeMs: wallTimeMs + interval,
        actionIds: ['a1'],
        attempts: 0,
        lastError: null,
        startedAtWallTimeMs: wallTimeMs,
        sexualCue: true,
      },
      notifications: [
        makeNotification('n-a', 'session-a'),
        makeNotification('n-b', 'session-b'),
      ],
    }),
    boundSessionId: 'session-a',
    pendingSexualCue: true,
    demandDecisions: {
      sessionId: 'session-a',
      episodes: { thirst: { since: 60, handled: false, cooldownUntil: 0 } },
    },
    recovery: { remainingRounds: 1, cutoffWallTimeMs: wallTimeMs + 10 * interval },
    active: true,
    nsfw: true,
    nsfwSexual: true,
  };
  const body = await launch(t, {
    modules: { 'probe.mjs': bindingProbeSource() },
    seed,
    catchUpMinutes: 10,
    heartbeatIntervalMs: interval,
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
      defaultNsfw: false,
    },
  });
  const initial = body.state();
  assert.equal(initial.boundSessionId, 'session-a');
  assert.equal(initial.notifications.length, 2);
  assert.equal(initial.activeBatch.sexualCue, true);
  assert.deepEqual(initial.recovery, { remainingRounds: 1, cutoffWallTimeMs: wallTimeMs + 10 * interval });

  await assert.rejects(
    () => body.gateway.handoverSession('session-c', { expectedSessionId: 'session-b' }),
    (error) => error?.statusCode === 409,
  );
  assert.deepEqual(body.state(), initial);
  assert.equal(body.gateway.getBoundSessionId(), 'session-a');

  const replaced = await body.gateway.handoverSession('session-b', { expectedSessionId: 'session-a' });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.active, true);
  assert.equal(replaced.dormant, false);
  assert.equal(replaced.boundSessionId, 'session-b');
  assert.equal(replaced.nsfw, true);
  assert.equal(replaced.nsfwSexual, true);

  const saved = body.state();
  assert.equal(saved.boundSessionId, 'session-b');
  assert.deepEqual(saved.notifications.map((item) => item.id), ['n-b']);
  assert.equal(saved.pendingSexualCue, undefined);
  assert.equal(saved.demandDecisions, undefined);
  assert.equal(saved.activeBatch.sexualCue, undefined);
  assert.deepEqual(saved.activeBatch.actionIds, ['a1']);
  assert.equal(saved.activeBatch.targetWallTimeMs, wallTimeMs + interval);
  assert.equal(saved.activeBatch.targetSimulatedSeconds, 180);
  assert.deepEqual(saved.pendingActionIds, ['a1']);
  assert.equal(saved.actions.a1.status, 'queued');
  assert.deepEqual(saved.recovery, { remainingRounds: 1, cutoffWallTimeMs: wallTimeMs + 10 * interval });
  assert.equal(saved.wallTimeMs, wallTimeMs);
  assert.equal(saved.snapshot.simulatedSeconds, 120);
  assert.equal(saved.active, true);
  assert.equal(saved.nsfw, true);

  const oldAct = await body.post('/actions', {
    id: 'old-session-act',
    type: 'eat',
    volumeMl: 100,
    sessionId: 'session-a',
  });
  assert.equal(oldAct.status, 403);
  const newAct = await body.post('/actions', {
    id: 'new-session-act',
    type: 'eat',
    volumeMl: 100,
    sessionId: 'session-b',
  });
  assert.equal(newAct.status, 202);

  const unchanged = body.state();
  const noop = await body.gateway.handoverSession('session-b', { expectedSessionId: 'session-b' });
  assert.equal(noop.boundSessionId, 'session-b');
  assert.equal(body.state().wallTimeMs, unchanged.wallTimeMs);
  assert.equal(body.state().snapshot.simulatedSeconds, unchanged.snapshot.simulatedSeconds);
});

test('handoverSession failure paths are atomic: coordinateBind rejection, write freeze, and adapter delegation', async (t) => {
  let nowMs = 500_000;
  const seed = {
    ...checkpoint({
      wallTimeMs: nowMs,
      simulatedSeconds: 60,
      notifications: [{
        id: 'n-a',
        mode: 'context',
        sessionId: 'session-a',
        text: '身体感受：测试。',
        createdAtSimulatedSeconds: 60,
        createdAtWallTimeMs: nowMs,
      }],
    }),
    boundSessionId: 'session-a',
  };
  const body = await launch(t, {
    modules: { 'probe.mjs': bindingProbeSource() },
    seed,
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
      coordinateBind: async (sessionId, bind) => {
        if (sessionId === 'blocked-session') {
          const error = new Error('This session cannot bind to the requested body');
          error.statusCode = 409;
          throw error;
        }
        return bind();
      },
    },
  });
  const before = body.state();
  await assert.rejects(
    () => body.gateway.handoverSession('blocked-session', { expectedSessionId: 'session-a' }),
    (error) => error?.statusCode === 409,
  );
  assert.deepEqual(body.state(), before);
  assert.equal(body.gateway.getBoundSessionId(), 'session-a');

  await body.gateway.setWriteFrozen(true, 'frozen for handover test');
  await assert.rejects(
    () => body.gateway.handoverSession('session-b', { expectedSessionId: 'session-a' }),
    (error) => error?.statusCode === 503 && error?.code === 'DSH_WRITE_FROZEN',
  );
  assert.deepEqual(body.state(), before);
  assert.equal(body.gateway.getBoundSessionId(), 'session-a');
  await body.gateway.setWriteFrozen(false);

  const adapter = body.gateway.createAdapter();
  const delegated = await adapter.handoverSession('session-b', { expectedSessionId: 'session-a' });
  assert.equal(delegated.ok, true);
  assert.equal(delegated.boundSessionId, 'session-b');
  assert.equal(body.gateway.getBoundSessionId(), 'session-b');
  adapter.close();
});


test('handoverSession leaves memory and disk unchanged when the checkpoint commit fails', async (t) => {
  const nowMs = 400_000;
  const body = await launch(t, {
    modules: { 'probe.mjs': bindingProbeSource() },
    seed: {
      ...checkpoint({
        wallTimeMs: nowMs,
        simulatedSeconds: 60,
        notifications: [{
          id: 'n-a',
          mode: 'context',
          sessionId: 'session-a',
          text: '身体感受：测试。',
          createdAtSimulatedSeconds: 60,
          createdAtWallTimeMs: nowMs,
        }],
      }),
      boundSessionId: 'session-a',
    },
    autoTick: false,
    gatewayOptions: {
      now: () => nowMs,
      requireBinding: true,
    },
  });
  const beforeDisk = body.state();
  const beforeState = body.gateway.getState();
  const beforeNotifications = body.gateway.getNotifications();
  const stateDir = dirname(body.statePath);
  const blockedDir = `${stateDir}.blocked`;

  renameSync(stateDir, blockedDir);
  writeFileSync(stateDir, 'not a directory');
  try {
    await assert.rejects(
      () => body.gateway.handoverSession('session-b', { expectedSessionId: 'session-a' }),
      (error) => error instanceof Error && !error.statusCode,
    );
    assert.equal(body.gateway.getBoundSessionId(), 'session-a');
    assert.deepEqual(body.gateway.getState(), beforeState);
    assert.deepEqual(body.gateway.getNotifications(), beforeNotifications);
  } finally {
    rmSync(stateDir, { force: true });
    renameSync(blockedDir, stateDir);
  }
  assert.deepEqual(body.state(), beforeDisk);
});
