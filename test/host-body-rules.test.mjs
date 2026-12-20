import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NSFW_LACTATION_CONTEXT_NOTICE,
  NSFW_SEXUAL_CONTEXT_NOTICE,
  SLEEP_CONTEXT_NOTICE,
  SLEEP_EXEMPT_TOOL_NAMES,
  composeBodyFeelingsParts,
  createWakeGuards,
  isSleepExemptBodyAction,
} from '../lib/host-body-rules.js';

test('shared notices and exempt tool names match both hosts verbatim', () => {
  assert.equal(SLEEP_CONTEXT_NOTICE, [
    '[睡眠状态行为规则]',
    '你当前正处于睡眠状态，请保持安静，不要主动在对话或群聊中搭话，也不要发起吃喝、运动等日常身体活动。',
    '若在睡眠状态下强行回复文本消息或调用非豁免操作工具，身体将会被自动唤醒并脱离睡眠状态。',
  ].join(' '));
  assert.equal(NSFW_SEXUAL_CONTEXT_NOTICE, '[亲密能力] 当前身体已开启亲密互动能力（body_act 支持 sex、orgasm，并可用 description 描述行为）。');
  assert.equal(NSFW_LACTATION_CONTEXT_NOTICE, '[泌乳能力] 当前身体已开启泌乳护理能力（body_act 支持 express_milk、breastfeed，并可用 description 描述行为）。');
  assert.deepEqual([...SLEEP_EXEMPT_TOOL_NAMES].sort(), ['body_bind', 'body_state']);
});

test('isSleepExemptBodyAction covers the shared wake/sleep/wardrobe-query rule only', () => {
  assert.equal(isSleepExemptBodyAction('sleep'), true);
  assert.equal(isSleepExemptBodyAction('wake_up'), true);
  assert.equal(isSleepExemptBodyAction('wardrobe', 'look'), true);
  assert.equal(isSleepExemptBodyAction('wardrobe', 'touch'), true);
  assert.equal(isSleepExemptBodyAction('wardrobe', 'wear'), false);
  assert.equal(isSleepExemptBodyAction('exercise'), false);
  assert.equal(isSleepExemptBodyAction('set_environment', 'describe'), false, 'set_environment exemptions are DSH-specific, not shared');
  assert.equal(isSleepExemptBodyAction('set_environment', 'kick_off_duvet'), false, 'kick_off_duvet exemption is DSH-specific, not shared');
  assert.equal(isSleepExemptBodyAction(undefined), false);
});

test('composeBodyFeelingsParts joins feelings, nsfw notices, and sleep notice in fixed order', () => {
  const parts = composeBodyFeelingsParts({
    feelingsText: '身体感受文本',
    nsfwSexual: true,
    nsfwLactation: true,
    sleeping: true,
  });
  assert.equal(parts, [
    '身体感受文本',
    NSFW_SEXUAL_CONTEXT_NOTICE,
    NSFW_LACTATION_CONTEXT_NOTICE,
    SLEEP_CONTEXT_NOTICE,
  ].join('\n'));
  assert.equal(composeBodyFeelingsParts({ feelingsText: 'x' }), 'x');
  assert.equal(composeBodyFeelingsParts({ feelingsText: '' }), '');
  assert.equal(composeBodyFeelingsParts({ sleeping: true }), SLEEP_CONTEXT_NOTICE);
});

test('createWakeGuards submits wake_up once per sleeping state and dedupes concurrent triggers', async () => {
  const submitted = [];
  let sleeping = true;
  let simSec = 42;
  const scoped = {
    getSessionView: () => ({ sleeping }),
    getBoundSessionId: () => 's1',
    getState: () => ({ simulatedSeconds: simSec }),
    async submitAction(action) {
      submitted.push(action);
      return { statusCode: 202, body: { status: 'queued' } };
    },
  };
  const guards = createWakeGuards({
    findBoundGateway: () => scoped,
  });

  await guards.wakeBoundSession('s1', 'action');
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].type, 'wake_up');
  assert.equal(submitted[0].sessionId, 's1');
  assert.equal(submitted[0].reason, 'action');
  assert.equal(typeof submitted[0].id, 'string');

  // Same session, same simSec: dedupe blocks the repeat.
  await guards.wakeBoundSession('s1', 'speech');
  assert.equal(submitted.length, 1);

  // Simulation advanced -> wake fires again.
  simSec = 43;
  await guards.wakeBoundSession('s1', 'speech');
  assert.equal(submitted.length, 2);

  // Not sleeping -> no submission.
  sleeping = false;
  simSec = 44;
  await guards.wakeBoundSession('s1', 'action');
  assert.equal(submitted.length, 2);
});

test('createWakeGuards respects queued-action dedupe and per-gateway state isolation', async () => {
  const submissions = [];
  const makeScoped = (boundId) => ({
    getSessionView: () => ({ sleeping: true }),
    getBoundSessionId: () => boundId,
    getState: () => ({ simulatedSeconds: 7 }),
    getAction: () => ({ status: 'queued' }),
    async submitAction(action) {
      submissions.push({ gateway: boundId, action });
      return { statusCode: 202, body: { status: 'queued' } };
    },
  });
  const a = makeScoped('sa');
  const b = makeScoped('sb');
  const guards = createWakeGuards({
    findBoundGateway: (sid) => (sid === 'sa' ? a : sid === 'sb' ? b : null),
  });

  await guards.wakeBoundSession('sa', 'action');
  assert.equal(submissions.length, 1);
  // The first wake action is still queued -> no duplicate even at a later simSec.
  await guards.wakeBoundSession('sa', 'speech');
  assert.equal(submissions.length, 1);
  // A different gateway holds independent wake state.
  await guards.wakeBoundSession('sb', 'action');
  assert.equal(submissions.length, 2);
  // Unbound session -> nothing.
  await guards.wakeBoundSession('unknown', 'action');
  assert.equal(submissions.length, 2);
});
