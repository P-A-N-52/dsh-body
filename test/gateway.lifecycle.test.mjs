import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../test-support/harness.mjs';
import { counterSource, hangSource } from '../test-support/models.mjs';

test('ready exposes the listening port and /health reports the body clock', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  assert.ok(app.info.port > 0);
  assert.match(app.info.url, /^http:\/\/127\.0\.0\.1:\d+$/);

  const healthResponse = await app.get('/health');
  assert.equal(healthResponse.status, 200);
  const health = await healthResponse.json();
  assert.equal(health.ok, true);
  assert.equal(health.simulatedSeconds, 0);
  assert.equal(health.pendingActions, 0);
  assert.equal(health.notifications, 0);

  const stateResponse = await app.get('/state');
  assert.equal(stateResponse.status, 200);
  const snapshot = await stateResponse.json();
  assert.equal(snapshot.simulatedSeconds, 0);
  assert.deepEqual(snapshot.parts.counter.rounds, []);
});

test('stop closes the listener and can be called twice', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
  });

  await app.gateway.stop();
  await assert.rejects(fetch(`${app.base}/health`));
  await app.gateway.stop();
});

test('a hanging module aborts the round without committing', async (t) => {
  const app = await launch(t, {
    modules: { 'hang.mjs': hangSource() },
    scriptTimeoutMs: 2000,
    heartbeatIntervalMs: 60_000,
  });

  const response = await app.post('/actions', { id: 'a1', type: 'eat' });
  assert.equal(response.status, 202);

  await app.tick();

  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 0);
  assert.equal(state.activeBatch.attempts, 1);
  assert.match(state.activeBatch.lastError, /heartbeat .*hang\.mjs timed out after 2000 ms/);
  assert.equal(state.actions.a1.status, 'queued');
  assert.equal(state.actions.a1.attempts, 1);
  assert.equal(state.actions.a1.lastError, state.activeBatch.lastError);
});

test('per-script deadline resets across modules so cumulative duration > scriptTimeoutMs succeeds while hanging script is localized', async (t) => {
  const slowSource = (id, delayMs) => `
export const id = '${id}';
export const actionTypes = [];
export const initialState = { count: 0 };
export const fields = { count: { unit: '1', mode: 'absolute' } };
export function heartbeat(io) {
  const prev = io.read('${id}') ?? initialState;
  return new Promise((resolve) => {
    setTimeout(() => {
      io.write({ count: prev.count + 1 });
      resolve();
    }, ${delayMs});
  });
}
`;
  // Two modules each take ~220ms (< 380ms timeout), sum ~440ms (> 380ms): MUST succeed via per-script reset
  const app = await launch(t, {
    modules: {
      'first.mjs': slowSource('first', 220),
      'second.mjs': slowSource('second', 220),
    },
    scriptTimeoutMs: 380,
    heartbeatIntervalMs: 60_000,
  });

  const outcome = await app.tick();
  assert.deepEqual(outcome, { ran: true, failed: false });
  assert.equal(app.state().snapshot.parts.first.count, 1);
  assert.equal(app.state().snapshot.parts.second.count, 1);

  // Second script hanging must report the second script filename specifically
  const appHang = await launch(t, {
    modules: {
      'ok-first.mjs': slowSource('okFirst', 20),
      'hang-second.mjs': hangSource(),
    },
    scriptTimeoutMs: 300,
    heartbeatIntervalMs: 60_000,
  });
  const failOutcome = await appHang.tick();
  assert.equal(failOutcome.failed, true);
  assert.match(appHang.state().activeBatch.lastError, /heartbeat .*hang-second\.mjs timed out after 300 ms/);
});
