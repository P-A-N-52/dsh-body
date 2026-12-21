import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { checkpoint, launch } from '../test-support/harness.mjs';
import { counterSource, defaultsSource, notifySource } from '../test-support/models.mjs';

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

test('a v1 checkpoint migrates to v2 without losing a pending action', async (t) => {
  const seed = {
    wallTimeMs: Date.now(),
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActions: [{ id: 'a1', type: 'eat', volumeMl: 10 }],
    receipts: { a1: { id: 'a1', effectiveAt: 60 } },
    notifications: [],
  };
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
  });

  let state = app.state();
  assert.equal(state.schemaVersion, 2);
  assert.deepEqual(state.pendingActionIds, ['a1']);
  assert.equal(state.actions.a1.status, 'queued');
  assert.equal(state.actions.a1.effectiveAt, 60);

  await app.tick();
  state = app.state();
  assert.equal(state.actions.a1.status, 'applied');
  assert.deepEqual(state.snapshot.parts.counter.applied, ['a1']);
});

test('a pending action without a receipt fails startup with the action id', async (t) => {
  const seed = {
    wallTimeMs: Date.now(),
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActions: [{ id: 'a1', type: 'eat' }],
    receipts: {},
    notifications: [],
  };
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /a1/);
});

test('non-array notifications fail startup instead of wedging the heartbeat', async (t) => {
  const seed = {
    wallTimeMs: Date.now(),
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActions: [],
    receipts: {},
    notifications: {},
  };
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /notifications/);
});

test('a future schema version is rejected without touching the file', async (t) => {
  const seed = { ...checkpoint(), schemaVersion: 99 };
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    expectReadyReject: true,
  });

  assert.ok(app.readyError);
  assert.match(app.readyError.message, /schemaVersion 99/);
});

test('nested missing defaults are filled without overwriting saved values', async (t) => {
  const seed = checkpoint({
    parts: { defaults: { nested: { a: 5 } } },
  });
  const app = await launch(t, {
    modules: { 'defaults.mjs': defaultsSource() },
    seed,
  });

  const part = app.state().snapshot.parts.defaults;
  assert.equal(part.nested.a, 5);
  assert.equal(part.nested.b, 2);
  assert.equal(part.flat, 3);
});

test('notifications are capped and ACK is idempotent', async (t) => {
  const app = await launch(t, {
    modules: { 'notify.mjs': notifySource({ every: 1 }) },
    gatewayOptions: { maxNotifications: 2 },
  });

  await app.tick();
  await app.tick();
  await app.tick();

  let state = app.state();
  assert.equal(state.notifications.length, 2);
  const first = state.notifications[0];

  const ack = await app.post('/notifications/ack', { id: first.id });
  assert.equal(ack.status, 200);
  assert.deepEqual(await ack.json(), { id: first.id, acked: true });

  state = app.state();
  assert.equal(state.notifications.length, 1);

  const unknown = await app.post('/notifications/ack', { id: 'missing' });
  assert.deepEqual(await unknown.json(), { id: 'missing', acked: false });

  const repeat = await app.post('/notifications/ack', { id: first.id });
  assert.deepEqual(await repeat.json(), { id: first.id, acked: false });
});

test('catch-up notifications are suppressed', async (t) => {
  const interval = 25;
  const seed = checkpoint({
    wallTimeMs: Date.now() - 3 * interval - 10,
    simulatedSeconds: 0,
  });
  const app = await launch(t, {
    modules: { 'notify.mjs': notifySource({ every: 1 }) },
    seed,
    catchUpMinutes: 3,
    heartbeatIntervalMs: interval,
  });

  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.startup.caughtUpSeconds, 180);
  assert.equal(state.notifications.length, 0);
});

test('catch-up does not spend the online notification chance or backoff step', async (t) => {
  const interval = 25;
  const session = {
    lastSentAt: null,
    backoffStep: 1,
    lastUrgentSentAt: null,
    urgentBackoffStep: 0,
    lastInvoluntaryVoidedMl: 0,
    lastLevel: 0,
    lastKind: null,
    lastSeenAt: 0,
    levels: { hunger: 0, fullness: 0, urinary: 0, thirst: 0 },
    sensations: {},
  };
  const seed = checkpoint({
    wallTimeMs: Date.now() - 3 * interval - 10,
    simulatedSeconds: 0,
    parts: {
      interoception: { hunger: 70, fullness: 0, thirst: 0, urinaryUrgency: 0 },
      brainNotify: { lastSessionId: 'session-a', sessions: { 'session-a': session } },
    },
  });
  const app = await launch(t, {
    modules: {
      'brain-notify.mjs': brainNotifySource(),
      'interoception.mjs': interoceptionStubSource(),
    },
    seed,
    catchUpMinutes: 3,
    heartbeatIntervalMs: interval,
  });

  let state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.startup.caughtUpSeconds, 180);
  assert.deepEqual(state.notifications, []);
  let stored = state.snapshot.parts.brainNotify.sessions['session-a'];
  assert.equal(stored.lastSentAt, null);
  assert.equal(stored.backoffStep, 1);
  assert.equal(stored.lastUrgentSentAt, null);
  assert.equal(stored.urgentBackoffStep, 0);
  assert.deepEqual(stored.levels, { hunger: 0, fullness: 0, urinary: 0, thirst: 0 });

  await app.tick();
  state = app.state();
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].sessionId, 'session-a');
  assert.equal(state.notifications[0].mode, 'context');
  stored = state.snapshot.parts.brainNotify.sessions['session-a'];
  assert.equal(stored.lastSentAt, 240);
  assert.equal(stored.backoffStep, 2);
  assert.equal(stored.lastUrgentSentAt, null);
  assert.equal(stored.urgentBackoffStep, 0);
  assert.deepEqual(stored.levels, { hunger: 2, fullness: 0, urinary: 0, thirst: 0 });

  await app.tick();
  state = app.state();
  assert.equal(state.notifications.length, 1);
});

test('checkpoint preserves valid profile and sparse parameters across restarts and rejects invalid ones', async (t) => {
  const seed = {
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts: {},
    }),
    profile: { weightKg: 55, heightCm: 162 },
    parameters: {
      'glucose.baselineConcentrationMgDl': 95,
      'futureOrgan.unloadedParam': 1.5,
    },
  };
  const app = await launch(t, { seed });
  await app.tick();
  const saved = app.state();
  assert.deepEqual(saved.profile, { weightKg: 55, heightCm: 162 });
  assert.deepEqual(saved.parameters, {
    'glucose.baselineConcentrationMgDl': 95,
    'futureOrgan.unloadedParam': 1.5,
  });

  const restarted = await launch(t, { seed: saved });
  assert.deepEqual(restarted.state().profile, { weightKg: 55, heightCm: 162 });
  assert.deepEqual(restarted.state().parameters, {
    'glucose.baselineConcentrationMgDl': 95,
    'futureOrgan.unloadedParam': 1.5,
  });

  await assert.rejects(
    launch(t, {
      seed: {
        ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
        profile: { weightKg: -5 },
      },
    }),
    /Invalid profile\.weightKg/,
  );

  await assert.rejects(
    launch(t, {
      seed: {
        ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
        parameters: { 'glucose.baselineConcentrationMgDl': 'bad' },
      },
    }),
    /Invalid parameter override/,
  );
});

test('checkpoint validates bodyFatPercent even before loading an organ module', async (t) => {
  for (const bodyFatPercent of [-0.01, 100.01, '20', true]) {
    const seed = { ...checkpoint({ profile: { bodyFatPercent } }), active: false };
    const app = await launch(t, { seed, expectReadyReject: true });
    assert.match(app.readyError?.message ?? '', /Invalid profile\.bodyFatPercent/, String(bodyFatPercent));
    assert.deepEqual(app.state(), seed, 'invalid config must not replace the save');
  }
});

test('checkpoint preserves valid nsfw and boundSessionId across restarts and rejects invalid ones', async (t) => {
  const seed = {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
    nsfw: true,
    boundSessionId: 'session-bound-1',
  };
  const app = await launch(t, { seed });
  await app.tick();
  const saved = app.state();
  assert.equal(saved.nsfw, true);
  assert.equal(saved.boundSessionId, 'session-bound-1');

  const restarted = await launch(t, { seed: saved });
  assert.equal(restarted.state().nsfw, true);
  assert.equal(restarted.state().boundSessionId, 'session-bound-1');

  const nullableSeed = {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
    nsfw: false,
    boundSessionId: null,
  };
  const nullableApp = await launch(t, { seed: nullableSeed });
  assert.equal(nullableApp.state().nsfw, false);
  assert.equal(nullableApp.state().boundSessionId, null);

  for (const invalidNsfw of ['true', 1, {}]) {
    await assert.rejects(
      launch(t, {
        seed: {
          ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
          nsfw: invalidNsfw,
        },
      }),
      /Invalid body nsfw flag/,
    );
  }

  const categorySeed = {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
    nsfwSexual: true,
    nsfwLactation: false,
  };
  const categoryApp = await launch(t, { seed: categorySeed });
  assert.equal(categoryApp.state().nsfwSexual, true);
  assert.equal(categoryApp.state().nsfwLactation, false);

  for (const invalidCategory of ['nsfwSexual', 'nsfwLactation']) {
    await assert.rejects(
      launch(t, {
        seed: {
          ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
          [invalidCategory]: 'yes',
        },
      }),
      /Invalid body nsfwSexual flag|Invalid body nsfwLactation flag/,
    );
  }

  for (const invalidBinding of ['', '   ', 123, {}]) {
    await assert.rejects(
      launch(t, {
        seed: {
          ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }),
          boundSessionId: invalidBinding,
        },
      }),
      /Invalid body boundSessionId/,
    );
  }
});

test('an omitted legacyStatePath falls back to the manifest-dir body-state.json when the target statePath is absent', async (t) => {
  const probe = await launch(t, { modules: { 'counter.mjs': counterSource() } });
  const root = probe.root;
  await probe.gateway.stop();

  // 清单同目录的旧存档（默认回退位置），目标 statePath 刻意不存在。
  const legacySeed = checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 42,
    parts: { counter: { applied: ['legacy-a1'], count: 7 } },
  });
  writeFileSync(join(root, 'body-state.json'), JSON.stringify(legacySeed));

  const elsewhere = join(root, 'elsewhere', 'body-state.json');
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    dir: root,
    statePath: elsewhere,
  });

  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 42);
  assert.deepEqual(state.snapshot.parts.counter.applied, ['legacy-a1']);
  assert.equal(state.snapshot.parts.counter.count, 7);
});

test('an explicit legacyStatePath null never falls back to the manifest-dir archive', async (t) => {
  const probe = await launch(t, { modules: { 'counter.mjs': counterSource() } });
  const root = probe.root;
  await probe.gateway.stop();

  const legacySeed = checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 42,
    parts: { counter: { applied: ['legacy-a1'], count: 7 } },
  });
  writeFileSync(join(root, 'body-state.json'), JSON.stringify(legacySeed));

  const elsewhere = join(root, 'elsewhere2', 'body-state.json');
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    dir: root,
    statePath: elsewhere,
    gatewayOptions: { legacyStatePath: null },
  });

  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 0);
  // 模块全新挂载有 initialState，但绝不携带旧档内容。
  assert.deepEqual(state.snapshot.parts.counter.applied, []);
  assert.notEqual(state.snapshot.parts.counter.count, 7);
});
