import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { createBodyTools } from '../tools.js';
import { SELF_TOUCH_ZONES } from '../lib/tools/body-touch-observation.js';
import { checkpoint, launch } from '../test-support/harness.mjs';
import { now, startFullBody } from '../test-support/wardrobe.mjs';

function execFor(sessionId = 'self-touch-session', callId = 'call-1') {
  return { agent: { session: { id: sessionId } }, callId };
}

function act(tools, args, sessionId = 'self-touch-session') {
  return tools.body_act.execute(args, execFor(sessionId));
}

async function snapshotReadOnly(gateway) {
  return {
    state: gateway.getState(),
    actions: gateway.getActions(),
    notifications: gateway.getNotifications(),
  };
}

test('self_touch returns 200, is deterministic, and leaves archive, queue, and notifications untouched', async (t) => {
  const { gateway, statePath } = await startFullBody(t);
  const tools = createBodyTools(gateway);
  const stateDir = dirname(statePath);
  const beforeBytes = existsSync(statePath) ? readFileSync(statePath) : null;
  const before = await snapshotReadOnly(gateway);
  const beforeFiles = readdirSync(stateDir).sort();

  const result = await act(tools, {
    type: 'wardrobe',
    op: 'self_touch',
    zone: 'chest',
    description: '顺手摸一下胸口',
  });
  assert.equal(result.ok, true);
  assert.equal(result.statusCode, 200);
  const receipt = result.receipt;
  assert.equal(receipt.status, 'observed');
  assert.equal(receipt.op, 'self_touch');
  assert.equal(receipt.zone, 'chest');
  assert.equal(receipt.zoneLabel, '胸口');
  assert.equal(typeof receipt.text, 'string');
  assert.doesNotMatch(JSON.stringify(receipt), /[\d０-９]/);

  const replay = await act(tools, { type: 'wardrobe', op: 'self_touch', zone: 'chest' });
  assert.equal(replay.ok, true);
  assert.deepEqual(replay.receipt, receipt);

  const after = await snapshotReadOnly(gateway);
  assert.deepEqual(after, before);
  assert.deepEqual(readdirSync(stateDir).sort(), beforeFiles);
  if (beforeBytes !== null) assert.deepEqual(readFileSync(statePath), beforeBytes);

  const described = await act(tools, { type: 'wardrobe', op: 'describe', name: 'self_touch' });
  assert.equal(described.ok, true);
  assert.equal(described.statusCode, 200);
  const spec = described.receipt;
  assert.equal(spec.readOnly, true);
  assert.equal(spec.executeVia, 'body_act');
  assert.deepEqual(spec.parameters.required, ['type', 'op', 'zone']);
  assert.deepEqual(spec.parameters.properties.zone.enum, [...SELF_TOUCH_ZONES]);
  assert.equal(spec.example.arguments.op, 'self_touch');
  assert.ok(SELF_TOUCH_ZONES.includes(spec.example.arguments.zone));
  assert.deepEqual(await snapshotReadOnly(gateway), before);

  const listed = await act(tools, { type: 'wardrobe', op: 'describe' });
  assert.equal(listed.ok, true);
  const names = listed.receipt.ops.map((op) => op.name);
  assert.equal(names.length, 18);
  assert.ok(names.includes('self_touch'));
  for (const op of ['inspect', 'look', 'touch', 'smell', 'seed_starter', 'configure_moisture']) {
    assert.ok(names.includes(op), `existing wardrobe op ${op} must stay listed`);
  }
});

test('self_touch validates zone and returns 400 without mutating state or queue', async (t) => {
  const { gateway, statePath } = await startFullBody(t);
  const tools = createBodyTools(gateway);
  const beforeBytes = readFileSync(statePath);
  const before = await snapshotReadOnly(gateway);

  for (const args of [
    { type: 'wardrobe', op: 'self_touch' },
    { type: 'wardrobe', op: 'self_touch', zone: 'elbow' },
    { type: 'wardrobe', op: 'self_touch', zone: 7 },
    { type: 'wardrobe', op: 'self_touch', description: '摸一下' },
  ]) {
    const result = await act(tools, args);
    assert.equal(result.ok, false);
    assert.equal(result.statusCode, 400);
    assert.match(result.receipt.error, /zone/);
  }
  const hint = await act(tools, { type: 'wardrobe', op: 'self_touch', zone: 'elbow' });
  assert.match(hint.receipt.error, /chest/);
  assert.match(hint.receipt.error, /hands/);
  assert.match(hint.receipt.error, /feet/);

  assert.deepEqual(await snapshotReadOnly(gateway), before);
  assert.deepEqual(readFileSync(statePath), beforeBytes);
});

test('self_touch keeps existing body_act gates for other sessions, dormant, and paused bodies', async (t) => {
  const boundSeed = { ...checkpoint({ wallTimeMs: now }), boundSessionId: 'self-touch-owner' };
  const bound = await startFullBody(t, { seed: boundSeed, requireBinding: true });
  const boundTools = createBodyTools(bound.gateway);
  const ok = await act(boundTools, { type: 'wardrobe', op: 'self_touch', zone: 'hands' }, 'self-touch-owner');
  assert.equal(ok.ok, true);
  assert.equal(ok.statusCode, 200);
  const boundBytes = readFileSync(bound.statePath);
  const other = await act(boundTools, { type: 'wardrobe', op: 'self_touch', zone: 'hands' }, 'self-touch-intruder');
  assert.equal(other.ok, false);
  assert.equal(other.statusCode, 403);
  assert.equal(other.receipt.error, 'Body Gateway is bound to another session');
  assert.deepEqual(readFileSync(bound.statePath), boundBytes);

  const dormant = await startFullBody(t, { requireBinding: true });
  const dormantTools = createBodyTools(dormant.gateway);
  const dormantRes = await act(dormantTools, { type: 'wardrobe', op: 'self_touch', zone: 'hands' });
  assert.equal(dormantRes.ok, false);
  assert.equal(dormantRes.statusCode, 409);
  assert.equal(dormantRes.receipt.dormant, true);
  assert.equal(dormantRes.receipt.boundSessionId, null);

  const paused = await startFullBody(t, { seed: { ...checkpoint({ wallTimeMs: now }), active: false } });
  const pausedTools = createBodyTools(paused.gateway);
  const pausedBytes = readFileSync(paused.statePath);
  const pausedRes = await act(pausedTools, { type: 'wardrobe', op: 'self_touch', zone: 'hands' });
  assert.equal(pausedRes.ok, false);
  assert.equal(pausedRes.statusCode, 409);
  assert.equal(pausedRes.receipt.error, 'Body Gateway is paused');
  assert.deepEqual(readFileSync(paused.statePath), pausedBytes);
});

test('self_touch while sleeping keeps the body asleep and queues no wake_up', async (t) => {
  const { gateway, statePath } = await startFullBody(t);
  const tools = createBodyTools(gateway);
  assert.equal(gateway.submitAction({ id: 'self-touch-sleep', type: 'sleep' }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.sleep.sleeping, true);
  const before = readFileSync(statePath);
  const beforeActions = gateway.getActions();

  const result = await act(tools, { type: 'wardrobe', op: 'self_touch', zone: 'head' });
  assert.equal(result.ok, true);
  assert.equal(result.statusCode, 200);
  assert.equal(gateway.getState().parts.sleep.sleeping, true);
  assert.deepEqual(gateway.getActions(), beforeActions);
  assert.deepEqual(gateway.getActions().pendingActionIds, []);
  assert.deepEqual(readFileSync(statePath), before);
});

test('self_touch works on old archive without skinSurface and with legacy wornLayerIds, read-only across restart', async (t) => {
  const first = await startFullBody(t);
  const seed = first.state();
  const clothing = seed.snapshot.parts.clothing;
  delete clothing.skinSurface;
  clothing.wardrobe = {};
  clothing.wornLayerIds = ['tshirt'];

  const second = await startFullBody(t, { seed });
  const secondTools = createBodyTools(second.gateway);
  const beforeBytes = readFileSync(second.statePath);
  const legacy = await act(secondTools, { type: 'wardrobe', op: 'self_touch', zone: 'chest' });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.statusCode, 200);
  assert.equal(legacy.receipt.surface, 'garment');
  assert.equal(legacy.receipt.outermost, null);
  assert.deepEqual(legacy.receipt.legacyLayer, { layerId: 'tshirt', name: '短袖内层' });
  assert.equal(legacy.receipt.garmentTouch, null);
  assert.equal(legacy.receipt.skinMoisture, null);
  assert.match(legacy.receipt.text, /未知|说不准/);
  assert.deepEqual(readFileSync(second.statePath), beforeBytes);

  const third = await startFullBody(t, { seed });
  const thirdTools = createBodyTools(third.gateway);
  const replay = await act(thirdTools, { type: 'wardrobe', op: 'self_touch', zone: 'chest' });
  assert.deepEqual(replay.receipt, legacy.receipt);
});

test('self_touch keeps the existing 400 when the body manifest does not enable wardrobe', async (t) => {
  const { gateway } = await launch(t, {
    modules: {
      'stub.mjs': `
        export const id = 'stub';
        export const actionTypes = [];
        export const initialState = { ready: true };
        export const fields = { ready: { unit: '1', mode: 'absolute' } };
        export function heartbeat(io) { io.write({ ready: true }); }
      `,
    },
    gatewayOptions: { now: () => now },
  });
  const tools = createBodyTools(gateway);
  const result = await tools.body_act.execute(
    { type: 'wardrobe', op: 'self_touch', zone: 'chest' },
    execFor('self-touch-stub'),
  );
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 400);
  assert.match(result.receipt.error, /not enabled/);
});
