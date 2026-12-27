import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruneActionsWithMeta, setAction } from '../gateway/actions.js';
import { checkpoint, launch, makeTempDir, until } from '../test-support/harness.mjs';
import {
  blockingSource,
  counterSource,
  flakySource,
} from '../test-support/models.mjs';

test('an action type with no handler is rejected without writing a receipt', async (t) => {
  const app = await launch(t, { modules: {} });

  const response = await app.post('/actions', { id: 'a1', type: 'eat' });
  assert.equal(response.status, 422);
  const body = await response.json();
  assert.deepEqual(body.supportedActionTypes, []);

  const state = app.state();
  assert.deepEqual(state.pendingActionIds, []);
  assert.equal(state.actions.a1, undefined);
});

test('a declared action type is queued and queryable', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    heartbeatIntervalMs: 60_000,
  });

  const capabilities = await (await app.get('/capabilities')).json();
  assert.deepEqual(capabilities, { eat: ['counter'] });

  const accepted = await app.post('/actions', {
    id: 'a1',
    type: 'eat',
    volumeMl: 120,
  });
  assert.equal(accepted.status, 202);
  const receipt = await accepted.json();
  assert.equal(receipt.status, 'queued');
  assert.equal(receipt.effectiveAt, 60);

  const detail = await (await app.get('/actions/a1')).json();
  assert.equal(detail.type, 'eat');
  assert.equal(detail.action.volumeMl, 120);
  assert.equal(detail.status, 'queued');

  const unknown = await app.post('/actions', { id: 'a2', type: 'drink' });
  assert.equal(unknown.status, 422);
});

test('the same id and payload is idempotent, a different payload conflicts', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    heartbeatIntervalMs: 60_000,
  });

  const first = await app.post('/actions', { id: 'a1', type: 'eat', volumeMl: 120 });
  const firstBody = await first.json();
  assert.equal(first.status, 202);

  const second = await app.post('/actions', { id: 'a1', type: 'eat', volumeMl: 120 });
  const secondBody = await second.json();
  assert.equal(second.status, 200);
  assert.equal(secondBody.effectiveAt, firstBody.effectiveAt);

  const conflict = await app.post('/actions', { id: 'a1', type: 'eat', volumeMl: 240 });
  assert.equal(conflict.status, 409);

  await app.tick();
  let state = app.state();
  assert.deepEqual(state.snapshot.parts.counter.applied, ['a1']);
  assert.equal(state.snapshot.parts.counter.volumeMl, 120);
  assert.equal(state.actions.a1.status, 'applied');
  assert.equal(state.actions.a1.appliedAtSimulatedSeconds, 60);

  const replay = await app.post('/actions', { id: 'a1', type: 'eat', volumeMl: 120 });
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.status, 'applied');

  await app.tick();
  state = app.state();
  assert.deepEqual(state.snapshot.parts.counter.applied, ['a1']);
  assert.equal(state.snapshot.parts.counter.volumeMl, 120);
});

test('an action submitted while a heartbeat is running lands in the next batch', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const startedPath = join(root, 'control', 'started');
  const releasePath = join(root, 'control', 'release');
  const app = await launch(t, {
    dir: root,
    modules: {
      'blocking.mjs': blockingSource({ startedPath, releasePath }),
    },
    heartbeatIntervalMs: 60_000,
  });

  await app.post('/actions', { id: 'a1', type: 'eat' });
  const running = app.tick();
  await until(() => app.exists(startedPath));

  const during = await app.post('/actions', { id: 'a2', type: 'eat' });
  assert.equal(during.status, 202);
  assert.equal((await during.json()).effectiveAt, 120);

  await import('node:fs').then(({ writeFileSync }) => writeFileSync(releasePath, ''));
  await running;

  let state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.deepEqual(state.snapshot.parts.blocking.rounds, [{ t: 60, ids: ['a1'] }]);
  assert.equal(state.actions.a2.status, 'queued');

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 120);
  assert.deepEqual(state.snapshot.parts.blocking.rounds, [
    { t: 60, ids: ['a1'] },
    { t: 120, ids: ['a2'] },
  ]);
});

test('a failed retry keeps the original batch and does not let a later action overtake it', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const startedPath = join(root, 'control', 'started');
  const releasePath = join(root, 'control', 'release');
  const countPath = join(root, 'control', 'count');
  const app = await launch(t, {
    dir: root,
    modules: {
      'flaky.mjs': flakySource({ startedPath, releasePath, countPath }),
    },
    heartbeatIntervalMs: 60_000,
  });

  await app.post('/actions', { id: 'a1', type: 'eat' });
  const firstAttempt = app.tick();
  await until(() => app.exists(startedPath));

  const during = await app.post('/actions', { id: 'a2', type: 'eat' });
  assert.equal((await during.json()).effectiveAt, 120);

  await import('node:fs').then(({ writeFileSync }) => writeFileSync(releasePath, ''));
  await firstAttempt;

  let state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 0);
  assert.equal(state.activeBatch.targetSimulatedSeconds, 60);
  assert.deepEqual(state.activeBatch.actionIds, ['a1']);
  assert.equal(state.activeBatch.attempts, 1);
  assert.match(state.activeBatch.lastError, /planned failure/);
  assert.equal(state.actions.a1.attempts, 1);
  assert.match(state.actions.a1.lastError, /planned failure/);

  const afterFailure = await app.post('/actions', { id: 'a3', type: 'eat' });
  assert.equal((await afterFailure.json()).effectiveAt, 120);

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.deepEqual(state.snapshot.parts.flaky.rounds, [{ t: 60, ids: ['a1'] }]);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 120);
  assert.deepEqual(state.snapshot.parts.flaky.rounds, [
    { t: 60, ids: ['a1'] },
    { t: 120, ids: ['a2', 'a3'] },
  ]);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1', 'a2', 'a3']);
});

test('a failed batch survives restart and is applied exactly once', async (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const startedPath = join(root, 'control', 'started');
  const releasePath = join(root, 'control', 'release');
  const countPath = join(root, 'control', 'count');
  const modules = {
    'flaky.mjs': flakySource({ startedPath, releasePath, countPath }),
  };
  const interval = 25;
  let currentNow = Date.now();
  const gatewayOptions = { now: () => currentNow };

  const first = await launch(t, {
    dir: root,
    modules,
    heartbeatIntervalMs: interval,
    expectReadyReject: false,
    gatewayOptions,
  });
  const accepted = await first.post('/actions', { id: 'a1', type: 'eat' });
  assert.equal(accepted.status, 202);
  const attempt = first.tick();
  await until(() => first.exists(startedPath));
  await import('node:fs').then(({ writeFileSync }) => writeFileSync(releasePath, ''));
  await attempt;
  await first.gateway.stop();
  currentNow += interval;

  const saved = first.state();
  assert.equal(saved.activeBatch.targetSimulatedSeconds, 60);
  assert.deepEqual(saved.activeBatch.actionIds, ['a1']);
  assert.equal(saved.activeBatch.attempts, 1);

  const second = await launch(t, {
    dir: root,
    modules,
    heartbeatIntervalMs: interval,
    expectReadyReject: false,
    gatewayOptions,
  });
  let state = second.state();
  assert.equal(state.snapshot.simulatedSeconds, 60);
  assert.equal(state.activeBatch, null);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);
  assert.equal(state.actions.a1.status, 'applied');

  await second.tick();
  state = second.state();
  assert.equal(state.snapshot.simulatedSeconds, 120);
  assert.deepEqual(state.snapshot.parts.flaky.applied, ['a1']);
});

test('nsfw action gating is per category with the legacy nsfw flag as fallback', async (t) => {
  const modules = { 'counter.mjs': counterSource({ actionTypes: ['eat', 'sex', 'orgasm', 'express_milk', 'breastfeed'] }) };
  const baseSeed = { ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }) };

  const scenarios = [
    // [seed extras, expected: {sex, express_milk}] — value-independent on/off matrix
    [{ nsfw: true }, { sex: 202, express_milk: 202 }],
    [{ nsfw: false }, { sex: 403, express_milk: 403 }],
    [{}, { sex: 403, express_milk: 403 }],
    [{ nsfw: false, nsfwSexual: true }, { sex: 202, express_milk: 403 }],
    [{ nsfw: false, nsfwLactation: true }, { sex: 403, express_milk: 202 }],
    [{ nsfw: true, nsfwSexual: false }, { sex: 403, express_milk: 202 }],
  ];

  for (const [extras, expected] of scenarios) {
    const app = await launch(t, {
      modules,
      seed: { ...baseSeed, ...extras },
      gatewayOptions: { defaultNsfw: false },
    });
    const capabilities = await (await app.get('/capabilities')).json();
    for (const [type, expectedStatus] of Object.entries(expected)) {
      const response = await app.post('/actions', { id: `a-${type}`, type });
      assert.equal(response.status, expectedStatus, `${JSON.stringify(extras)} -> ${type}`);
      if (expectedStatus === 403) {
        const body = await response.json();
        const expectedKey = type === 'sex' || type === 'orgasm' ? 'nsfwSexual' : 'nsfwLactation';
        assert.equal(body[expectedKey], false, `${JSON.stringify(extras)} -> ${type} body`);
        assert.match(body.error, new RegExp(`is disabled when ${expectedKey} is false`));
      }
    }
    const listedSex = Object.hasOwn(capabilities, 'sex');
    const listedMilk = Object.hasOwn(capabilities, 'express_milk');
    assert.equal(listedSex, expected.sex === 202, `${JSON.stringify(extras)} -> capabilities sex`);
    assert.equal(listedMilk, expected.express_milk === 202, `${JSON.stringify(extras)} -> capabilities express_milk`);
  }
});

test('dsh-7ih.13: restarting with a disabled nsfw category cancels queued actions (including custom DLC & sex) with receipts and idempotency', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(rootCleanup(dir), { recursive: true, force: true }));
  function rootCleanup(p) { return p; }
  const modules = {
    'sexual-response.mjs': `
export const id = 'sexualResponse';
export const actionTypes = ['sex', 'orgasm', 'cuddle_dlc'];
export const nsfwActionCategories = { nsfwSexual: ['sex', 'orgasm', 'cuddle_dlc'] };
export const initialState = { rounds: [] };
export const fields = {};
export function heartbeat(io) {
  const prev = io.read('sexualResponse') ?? {};
  io.write({ ...prev, rounds: [...(prev.rounds ?? []), { t: io.simulatedSeconds, ids: io.actions.map((a) => a.id) }] });
}
`,
    'lactation.mjs': counterSource({ id: 'lactation', actionTypes: ['eat', 'express_milk'] }),
  };

  let clock = 1_700_000_000_000;
  const first = await launch(t, {
    dir,
    modules,
    heartbeatIntervalMs: 60_000,
    gatewayOptions: { now: () => clock, defaultNsfw: true, defaultNsfwSexual: true, defaultNsfwLactation: true },
  });

  const qEat = await first.post('/actions', { id: 'q-eat', type: 'eat' });
  const qSex = await first.post('/actions', { id: 'q-sex', type: 'sex' });
  const qDlc = await first.post('/actions', { id: 'q-dlc', type: 'cuddle_dlc' });
  const qMilk = await first.post('/actions', { id: 'q-milk', type: 'express_milk' });
  assert.equal(qEat.status, 202);
  assert.equal(qSex.status, 202);
  assert.equal(qDlc.status, 202);
  assert.equal(qMilk.status, 202);
  await first.gateway.stop();

  const cpPath = first.statePath;
  const saved = JSON.parse(readFileSync(cpPath, 'utf8'));
  saved.nsfw = false;
  saved.nsfwSexual = false;
  saved.nsfwLactation = false;
  writeFileSync(cpPath, JSON.stringify(saved));

  const second = await launch(t, {
    dir,
    modules,
    heartbeatIntervalMs: 60_000,
    gatewayOptions: { now: () => clock },
  });

  // New gated requests are rejected with 403 while cancelled queued actions return failed receipts
  const newSex = await second.post('/actions', { id: 'new-sex', type: 'sex' });
  assert.equal(newSex.status, 403);
  const newMilk = await second.post('/actions', { id: 'new-milk', type: 'express_milk' });
  assert.equal(newMilk.status, 403);

  for (const [id, expectedReason] of [
    ['q-sex', 'nsfwSexual-disabled'],
    ['q-dlc', 'nsfwSexual-disabled'],
    ['q-milk', 'nsfwLactation-disabled'],
  ]) {
    const receiptRes = await second.get(`/actions/${id}`);
    assert.equal(receiptRes.status, 200);
    const receipt = await receiptRes.json();
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.failedReason, expectedReason);
    assert.equal(receipt.appliedAtSimulatedSeconds, null);
    assert.equal(receipt.appliedAtWallTimeMs, null);

    // Same id + same payload hits idempotency cache with 200 and failed receipt (not 403)
    const type = id === 'q-sex' ? 'sex' : id === 'q-dlc' ? 'cuddle_dlc' : 'express_milk';
    const replay = await second.post('/actions', { id, type });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.status, 'failed');
    assert.equal(replayBody.failedReason, expectedReason);

    // Different payload conflicts (409)
    const conflict = await second.post('/actions', { id, type, extra: 1 });
    assert.equal(conflict.status, 409);
  }

  assert.deepEqual(second.state().pendingActionIds, ['q-eat']);
  await second.tick();
  const after = second.state();
  assert.equal(after.snapshot.simulatedSeconds, 60);
  assert.deepEqual(after.snapshot.parts.lactation.rounds, [{ t: 60, ids: ['q-eat'] }]);
  assert.deepEqual(after.snapshot.parts.sexualResponse.rounds, [{ t: 60, ids: ['q-eat'] }]);
  assert.equal(after.actions['q-eat'].status, 'applied');
});

test('dsh-7ih.13: restarting with a disabled category prunes blocked actions from failed activeBatch without blocking round completion', async (t) => {
  // Subcase A: mixed batch [eat, express_milk] -> express_milk cancelled & pruned, eat survives and commits
  {
    const dir = makeTempDir();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const startedPath = join(dir, 'control', 'started');
    const releasePath = join(dir, 'control', 'release');
    const countPath = join(dir, 'control', 'count');
    const modules = {
      'flaky.mjs': flakySource({ actionTypes: ['eat', 'express_milk'], startedPath, releasePath, countPath, failures: 1 }),
    };
    const clock = 1_700_000_000_000;
    const first = await launch(t, {
      dir,
      modules,
      heartbeatIntervalMs: 60_000,
      gatewayOptions: { now: () => clock, defaultNsfw: true, defaultNsfwLactation: true },
    });
    assert.equal((await first.post('/actions', { id: 'mix-eat', type: 'eat' })).status, 202);
    assert.equal((await first.post('/actions', { id: 'mix-milk', type: 'express_milk' })).status, 202);
    const attempt = first.tick();
    await until(() => first.exists(startedPath));
    writeFileSync(releasePath, '');
    await attempt;
    await first.gateway.stop();
    assert.deepEqual(first.state().activeBatch.actionIds, ['mix-eat', 'mix-milk']);

    const cpPath = first.statePath;
    const saved = JSON.parse(readFileSync(cpPath, 'utf8'));
    saved.nsfwLactation = false;
    saved.nsfw = false;
    writeFileSync(cpPath, JSON.stringify(saved));

    const second = await launch(t, {
      dir,
      modules,
      catchUpMinutes: 0,
      heartbeatIntervalMs: 60_000,
      gatewayOptions: { now: () => clock },
    });
    const reconciled = second.state();
    assert.equal(reconciled.actions['mix-milk'].status, 'failed');
    assert.equal(reconciled.actions['mix-milk'].failedReason, 'nsfwLactation-disabled');
    assert.deepEqual(reconciled.activeBatch.actionIds, ['mix-eat']);
    assert.deepEqual(reconciled.pendingActionIds, ['mix-eat']);

    await second.tick();
    const after = second.state();
    assert.equal(after.snapshot.simulatedSeconds, 60);
    assert.deepEqual(after.snapshot.parts.flaky.applied, ['mix-eat']);
    assert.equal(after.actions['mix-eat'].status, 'applied');
  }

  // Subcase B: batch containing ONLY [express_milk] -> pruned to [] and round still advances to 60s
  {
    const dir = makeTempDir();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const startedPath = join(dir, 'control', 'started');
    const releasePath = join(dir, 'control', 'release');
    const countPath = join(dir, 'control', 'count');
    const modules = {
      'flaky.mjs': flakySource({ actionTypes: ['express_milk'], startedPath, releasePath, countPath, failures: 1 }),
    };
    const clock = 1_700_000_000_000;
    const first = await launch(t, {
      dir,
      modules,
      heartbeatIntervalMs: 60_000,
      gatewayOptions: { now: () => clock, defaultNsfw: true, defaultNsfwLactation: true },
    });
    assert.equal((await first.post('/actions', { id: 'only-milk', type: 'express_milk' })).status, 202);
    const attempt = first.tick();
    await until(() => first.exists(startedPath));
    writeFileSync(releasePath, '');
    await attempt;
    await first.gateway.stop();

    const cpPath = first.statePath;
    const saved = JSON.parse(readFileSync(cpPath, 'utf8'));
    saved.nsfwLactation = false;
    saved.nsfw = false;
    writeFileSync(cpPath, JSON.stringify(saved));

    const second = await launch(t, {
      dir,
      modules,
      catchUpMinutes: 0,
      heartbeatIntervalMs: 60_000,
      gatewayOptions: { now: () => clock },
    });
    assert.deepEqual(second.state().activeBatch.actionIds, []);
    assert.equal(second.state().actions['only-milk'].status, 'failed');
    assert.equal(second.state().actions['only-milk'].failedReason, 'nsfwLactation-disabled');

    await second.tick();
    const after = second.state();
    assert.equal(after.snapshot.simulatedSeconds, 60);
    assert.deepEqual(after.snapshot.parts.flaky.applied, []);
  }
});

test('dsh-7ih.13: uninstalling NSFW pack cancels queued sex with no-handler even when physicalActivity stays mounted', async (t) => {
  const physicalActivitySource = counterSource({ id: 'physicalActivity', actionTypes: ['eat', 'sex'] });
  const sexualResponseSource = counterSource({ id: 'sexualResponse', actionTypes: ['sex', 'orgasm'] });
  const clock = 1_700_000_000_000;

  for (const nextNsfwSexual of [true, false]) {
    const dir = makeTempDir();
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const first = await launch(t, {
      dir,
      modules: { 'activity.mjs': physicalActivitySource, 'sexual-response.mjs': sexualResponseSource },
      heartbeatIntervalMs: 60_000,
      gatewayOptions: { now: () => clock, defaultNsfw: true, defaultNsfwSexual: true },
    });
    assert.equal((await first.post('/actions', { id: 's1', type: 'sex', intensity: 0.6 })).status, 202);
    await first.gateway.stop();

    const cpPath = first.statePath;
    const saved = JSON.parse(readFileSync(cpPath, 'utf8'));
    saved.nsfwSexual = nextNsfwSexual;
    saved.nsfw = nextNsfwSexual;
    writeFileSync(cpPath, JSON.stringify(saved));

    const second = await launch(t, {
      dir,
      modules: { 'activity.mjs': physicalActivitySource },
      heartbeatIntervalMs: 60_000,
      gatewayOptions: { now: () => clock },
    });
    const state = second.state();
    assert.equal(state.actions.s1.status, 'failed');
    assert.equal(state.actions.s1.failedReason, 'no-handler');
    assert.deepEqual(state.pendingActionIds, []);
    await second.tick();
    assert.deepEqual(second.state().snapshot.parts.physicalActivity.rounds, [{ t: 60, ids: [] }]);
  }
});

test('dsh-7ih.13: paused restart preserves queued gated actions until re-enabled', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const modules = {
    'sexual-response.mjs': counterSource({ id: 'sexualResponse', actionTypes: ['eat', 'sex'] }),
  };
  const clock = 1_700_000_000_000;
  const first = await launch(t, {
    dir,
    modules,
    heartbeatIntervalMs: 60_000,
    gatewayOptions: { now: () => clock, defaultNsfw: true, defaultNsfwSexual: true },
  });
  assert.equal((await first.post('/actions', { id: 'p-sex', type: 'sex' })).status, 202);
  await first.gateway.stop();

  const cpPath = first.statePath;
  const pausedSaved = JSON.parse(readFileSync(cpPath, 'utf8'));
  pausedSaved.active = false;
  pausedSaved.nsfwSexual = false;
  pausedSaved.nsfw = false;
  writeFileSync(cpPath, JSON.stringify(pausedSaved));

  const paused = await launch(t, {
    dir,
    modules,
    heartbeatIntervalMs: 60_000,
    gatewayOptions: { now: () => clock },
  });
  assert.equal(paused.state().actions['p-sex'].status, 'queued');
  assert.deepEqual(paused.state().pendingActionIds, ['p-sex']);
  assert.equal((await paused.post('/actions', { id: 'new-while-paused', type: 'eat' })).status, 409);
  await paused.gateway.stop();

  const enabledSaved = JSON.parse(readFileSync(cpPath, 'utf8'));
  enabledSaved.active = true;
  writeFileSync(cpPath, JSON.stringify(enabledSaved));

  const resumed = await launch(t, {
    dir,
    modules,
    heartbeatIntervalMs: 60_000,
    gatewayOptions: { now: () => clock },
  });
  const receipt = await (await resumed.get('/actions/p-sex')).json();
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.failedReason, 'nsfwSexual-disabled');
  assert.equal(receipt.appliedAtSimulatedSeconds, null);
  assert.equal(receipt.appliedAtWallTimeMs, null);
  assert.deepEqual(resumed.state().pendingActionIds, []);
});

test('pruneActionsWithMeta enforces exact TTL boundary, maxActionRecords cap, pending/active protection, and __proto__ own-key preservation', () => {
  const actions = {};
  setAction(actions, '__proto__', {
    id: '__proto__',
    status: 'applied',
    appliedAtWallTimeMs: 1_500,
    receivedAtWallTimeMs: 1_400,
  });
  actions.old = { id: 'old', status: 'applied', appliedAtWallTimeMs: 1_000, receivedAtWallTimeMs: 900 };
  actions.newest = { id: 'newest', status: 'applied', appliedAtWallTimeMs: 2_000, receivedAtWallTimeMs: 1_900 };
  actions.pendingOld = { id: 'pendingOld', status: 'queued', appliedAtWallTimeMs: null, receivedAtWallTimeMs: 100 };
  actions.activeOld = { id: 'activeOld', status: 'queued', appliedAtWallTimeMs: null, receivedAtWallTimeMs: 50 };

  const base = {
    actions,
    pendingActionIds: ['pendingOld'],
    activeBatch: { actionIds: ['activeOld'] },
  };

  // Exactly at TTL boundary (nowMs - 1000 === 1000 <= 1000): nothing removed, cache hit on repeat
  const r1 = pruneActionsWithMeta(base, 2_000, 3, 1_000, null);
  assert.equal(r1.checkpoint, base);
  assert.equal(r1.meta.prunableCount, 3);
  assert.equal(r1.meta.minPrunableStamp, 1_000);
  const r1Hit = pruneActionsWithMeta(base, 2_000, 3, 1_000, r1.meta);
  assert.equal(r1Hit.checkpoint, base);
  assert.equal(r1Hit.meta, r1.meta);

  // 1 ms past TTL (nowMs - 1000 = 1001 > 1000): MUST miss O(1) cache even with identical refs and prune 'old' while keeping pending/active/__proto__
  const r2 = pruneActionsWithMeta(base, 2_001, 3, 1_000, r1.meta);
  assert.notEqual(r2.checkpoint, base);
  assert.equal(Object.hasOwn(r2.checkpoint.actions, 'old'), false);
  assert.equal(Object.hasOwn(r2.checkpoint.actions, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(r2.checkpoint.actions), Object.prototype);
  assert.equal(Object.hasOwn(r2.checkpoint.actions, 'pendingOld'), true);
  assert.equal(Object.hasOwn(r2.checkpoint.actions, 'activeOld'), true);
  assert.equal(r2.meta.prunableCount, 2);
  assert.equal(r2.meta.minPrunableStamp, 1_500);

  // Count cap (maxActionRecords = 2 < 3 prunable): triggers descending sort keeping newest & __proto__, dropping old
  const rCap = pruneActionsWithMeta(base, 2_000, 2, 10_000, null);
  assert.equal(Object.hasOwn(rCap.checkpoint.actions, 'old'), false);
  assert.equal(Object.hasOwn(rCap.checkpoint.actions, '__proto__'), true);
  assert.equal(Object.hasOwn(rCap.checkpoint.actions, 'newest'), true);
  assert.equal(Object.hasOwn(rCap.checkpoint.actions, 'pendingOld'), true);
  assert.equal(Object.hasOwn(rCap.checkpoint.actions, 'activeOld'), true);
  assert.equal(rCap.meta.prunableCount, 2);
});
