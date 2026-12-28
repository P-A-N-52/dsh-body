import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { launch, makeTempDir, rawRequest } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';

test('POST requires application/json', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const response = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'text/plain' },
    body: '{"id":"a1","type":"eat"}',
  });
  assert.equal(response.status, 415);
  assert.equal(app.state().pendingActionIds.length, 0);
});

test('a declared oversized body is rejected before it is read', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const response = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json', 'content-length': '70000' },
  });
  assert.equal(response.status, 413);
  assert.equal(app.state().pendingActionIds.length, 0);
});

test('unexpected Host and Origin headers are rejected', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const badHost = await rawRequest(app.base, {
    path: '/health',
    headers: { host: 'evil.example' },
  });
  assert.equal(badHost.status, 403);

  const badOrigin = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
    body: '{"id":"a1","type":"eat"}',
  });
  assert.equal(badOrigin.status, 403);

  const nullOrigin = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { origin: 'null', 'content-type': 'application/json' },
    body: '{"id":"a1","type":"eat"}',
  });
  assert.equal(nullOrigin.status, 403);
});

test('pathname routing, method rejection and health are observable', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const state = await rawRequest(app.base, { path: '/state?x=1' });
  assert.equal(state.status, 200);
  assert.equal(JSON.parse(state.body).simulatedSeconds, 0);

  const wrongMethod = await rawRequest(app.base, { method: 'DELETE', path: '/actions' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, 'GET, POST');

  const wrongBindMethod = await rawRequest(app.base, { path: '/bind' });
  assert.equal(wrongBindMethod.status, 405);
  assert.equal(wrongBindMethod.headers.allow, 'POST');

  const health = await app.get('/health');
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, 'ok');
  assert.equal(body.pendingActions, 0);
  assert.equal(body.batch, null);
  assert.equal(body.heartbeat.consecutiveFailures, 0);
});

test('same-origin JSON with charset is accepted', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const response = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: {
      'content-type': 'application/json; charset=utf-8',
      origin: app.base,
    },
    body: '{"id":"a1","type":"eat"}',
  });
  assert.equal(response.status, 202);
  assert.equal(app.state().pendingActionIds.length, 1);
});

test('malformed action encodings and empty ids return 400 and unknown ids return 404', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  for (const path of ['/actions/%E0%A4%A', '/actions/%ZZ', '/actions/', '/actions/?limit=10']) {
    const response = await rawRequest(app.base, { path });
    assert.equal(response.status, 400, path);
  }

  const missing = await rawRequest(app.base, { path: '/actions/missing' });
  assert.equal(missing.status, 404);
});

test('POST /actions rejects non-object JSON at the HTTP boundary without enqueueing', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  for (const body of ['null', '[]', '"text"', '123', 'true']) {
    const response = await rawRequest(app.base, {
      method: 'POST',
      path: '/actions',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(response.status, 400, body);
    assert.deepEqual(JSON.parse(response.body), { error: 'Expected a JSON object' });
  }
  assert.equal(app.state().pendingActionIds.length, 0);
  assert.equal(Object.keys(app.state().actions).length, 0);

  const queued = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json' },
    body: '{"id":"a1","type":"eat"}',
  });
  assert.equal(queued.status, 202);
  const receipt = await rawRequest(app.base, { path: '/actions/a1' });
  assert.equal(receipt.status, 200);
});

test('the action layer still rejects non-object payloads from non-HTTP callers', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  for (const payload of [null, [], 'text', 123, true]) {
    const result = app.gateway.submitAction(payload);
    assert.equal(result.statusCode, 400);
    assert.deepEqual(result.body, { error: 'Expected a JSON object' });
  }
  assert.equal(app.state().pendingActionIds.length, 0);
});

test('ACK for an unknown notification is still a successful idempotent call', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  const response = await app.post('/notifications/ack', { id: 'missing' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: 'missing', acked: false });
});

test('dsh-qz2.13 bounded HTTP caches: /state, /schema, /config, /actions LRU, invalidation on commit/write-failure/restart, and mutation isolation', async (t) => {
  const root = makeTempDir();
  const stateDir = join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  t.after(() => {
    try { chmodSync(stateDir, 0o755); } catch {}
    rmSync(root, { recursive: true, force: true });
  });

  let clock = 1_700_000_000_000;
  const app = await launch(t, {
    dir: root,
    statePath,
    modules: { 'counter.mjs': counterSource() },
    autoTick: false,
    gatewayOptions: { now: () => clock },
  });

  // Mutating JS getter outputs must not affect cached HTTP responses
  const jsState = app.gateway.getState();
  jsState.simulatedSeconds = -999;
  const jsSchema = app.gateway.getSchema();
  jsSchema.modules = [];
  const jsConfig = app.gateway.getConfig();
  jsConfig.active = false;

  const [s1, sf1, sc1, cfg1] = await Promise.all([
    fetch(`${app.base}/state`).then((r) => r.json()),
    fetch(`${app.base}/state?includeFrozen=1`).then((r) => r.json()),
    fetch(`${app.base}/schema`).then((r) => r.json()),
    fetch(`${app.base}/config`).then((r) => r.json()),
  ]);
  assert.equal(s1.simulatedSeconds, 0);
  assert.deepEqual(sf1.retiredParts, {});
  assert.equal(sc1.modules.length, 1);
  assert.equal(cfg1.active, true);

  // Submit 3 actions and query >16 distinct (status, limit) combinations to exercise bounded LRU
  for (let i = 1; i <= 3; i += 1) {
    assert.equal((await app.post('/actions', { id: `act-${i}`, type: 'eat' })).status, 202);
  }
  const jsActions = app.gateway.listActions({ limit: 10 });
  jsActions[0].id = 'mutated';
  for (let limit = 1; limit <= 20; limit += 1) {
    const resp = await fetch(`${app.base}/actions?limit=${limit}`);
    assert.equal(resp.status, 200);
    const body = await resp.json();
    assert.equal(body.entries.length, Math.min(limit, 3));
    assert.notEqual(body.entries[0].id, 'mutated');
  }
  // Validation still rejects invalid status/limit before cache lookup
  assert.equal((await fetch(`${app.base}/actions?status=invalid`)).status, 400);
  assert.equal((await fetch(`${app.base}/actions?limit=0`)).status, 400);

  // Write failure must NOT pollute cached /state or /actions
  chmodSync(stateDir, 0o555);
  const failedPost = await app.post('/actions', { id: 'act-fail', type: 'eat' });
  chmodSync(stateDir, 0o755);
  assert.equal(failedPost.status, 500);
  const afterFailActions = await (await fetch(`${app.base}/actions?limit=10`)).json();
  assert.equal(afterFailActions.entries.length, 3);
  assert.equal(afterFailActions.entries.some((e) => e.id === 'act-fail'), false);

  // Successful tick invalidates /state and /actions caches immediately
  clock += 60_000;
  assert.deepEqual(await app.tick(), { ran: true, failed: false });
  const s2 = await (await fetch(`${app.base}/state`)).json();
  const a2Queued = await (await fetch(`${app.base}/actions?status=queued&limit=10`)).json();
  const a2Applied = await (await fetch(`${app.base}/actions?status=applied&limit=10`)).json();
  assert.equal(s2.simulatedSeconds, 60);
  assert.equal(a2Queued.entries.length, 0);
  assert.equal(a2Applied.entries.length, 3);
  await app.gateway.stop();

  // Restart yields fresh instance caches (zero cross-instance leakage)
  const app2 = await launch(t, {
    dir: root,
    statePath,
    modules: { 'counter.mjs': counterSource() },
    autoTick: false,
    gatewayOptions: { now: () => clock, defaultNsfw: true },
  });
  const cfg2 = await (await fetch(`${app2.base}/config`)).json();
  assert.equal(cfg2.nsfw, true);
  assert.equal((await (await fetch(`${app2.base}/state`)).json()).simulatedSeconds, 60);
});
