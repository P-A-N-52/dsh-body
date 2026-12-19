import test from 'node:test';
import assert from 'node:assert/strict';

import * as toolsFacade from '../tools.js';
import { evaluateAllAreas } from '../lib/tools/feelings-evaluate.js';
import {
  buildBodyFeelingsSummary,
  formatBodyFeelingsContext,
} from '../lib/tools/feelings-summary.js';
import {
  currentBindStatus,
  sessionViewOf,
} from '../lib/tools/tool-runtime.js';
import { createBodyTools } from '../lib/tools/tool-definitions.js';

const EXPECTED_TOOLS_EXPORTS = [
  'buildActionPayload',
  'buildBodyFeelingsSummary',
  'createBodyTools',
  'formatBodyFeelingsContext',
  'isWardrobeQuery',
  'mealKinds',
  'readRetiredPartIds',
  'registerBodyTools',
].sort();

test('tools.js facade preserves exact 8 exports and tool definition order', () => {
  assert.deepEqual(Object.keys(toolsFacade).sort(), EXPECTED_TOOLS_EXPORTS);

  let extraCap = false;
  const fakeGateway = {
    getCapabilities: () => ({
      eat: ['stomach'],
      drink: ['stomach'],
      ...(extraCap ? { custom_hop: ['legs'] } : {}),
    }),
  };
  const tools = createBodyTools(fakeGateway);
  assert.deepEqual(Object.keys(tools), ['body_act', 'body_state', 'body_bind', 'body_intake']);
  assert.deepEqual(tools.body_act.parameters.properties.type.enum, ['drink', 'eat']);
  extraCap = true;
  assert.deepEqual(tools.body_act.parameters.properties.type.enum, ['drink', 'eat', 'custom_hop']);
});

test('feelings evaluation preserves equal-level push order and top-4 summary stability', () => {
  const snapshot = {
    simulatedSeconds: 600,
    parts: {
      interoception: {
        hunger: 70, // marked
        thirst: 50, // marked (threshold 40)
        urinaryUrgency: 70, // marked
        bowelUrgencyMm: 70, // marked
        muscleFatigueMm: 70, // marked
      },
    },
  };
  const evalResult = evaluateAllAreas(snapshot, {
    nsfwSexualEnabled: false,
    nsfwLactationEnabled: false,
  });
  const markedAreas = evalResult.feelings.filter((f) => f.level === 'marked').map((f) => f.area);
  assert.deepEqual(markedAreas, ['hunger', 'thirst', 'urinary', 'bowel', 'fatigue']);

  const summary = buildBodyFeelingsSummary(snapshot, { focus: 'all' });
  const parts = summary.summary.replace(/。$/, '').split('；');
  assert.equal(parts.length, 4);
  assert.ok(parts[0].includes('饿意'));
  assert.ok(parts[1].includes('口渴'));
  assert.ok(parts[2].includes('尿意'));
  assert.ok(parts[3].includes('便意'));

  const ctxLine = formatBodyFeelingsContext(snapshot);
  assert.ok(ctxLine.startsWith('[身体背景感受] '));
  assert.equal(/[\d０-９]/.test(ctxLine), false);
});

test('per-instance tool runtime isolates translatedCallCache across separate createBodyTools instances', async () => {
  let submitCountA = 0;
  let submitCountB = 0;

  function makeGateway(onSubmit) {
    return {
      getHealth: () => ({ active: true, dormant: false, boundSessionId: 'sess-1' }),
      getCapabilities: () => ({ exercise: ['physicalActivity'] }),
      getState: () => ({ simulatedSeconds: 120, parts: {} }),
      submitAction(payload) {
        onSubmit(payload);
        return { statusCode: 202, body: { id: payload.id, status: 'queued' } };
      },
    };
  }

  let translateCallsA = 0;
  let translateCallsB = 0;
  const toolsA = createBodyTools(makeGateway(() => { submitCountA += 1; }), {
    translator: {
      async translate() {
        translateCallsA += 1;
        return { ok: true, actions: [{ type: 'exercise', intensity: 0.4, durationMin: 15 }] };
      },
      async recordHistory() {},
    },
  });
  const toolsB = createBodyTools(makeGateway(() => { submitCountB += 1; }), {
    translator: {
      async translate() {
        translateCallsB += 1;
        return { ok: true, actions: [{ type: 'exercise', intensity: 0.6, durationMin: 20 }] };
      },
      async recordHistory() {},
    },
  });

  const exec = { sessionId: 'sess-1', callId: 'shared-call-1' };
  const resA = await toolsA.body_act.execute({ type: 'exercise', description: '快走一刻钟' }, exec);
  const resB = await toolsB.body_act.execute({ type: 'exercise', description: '慢跑二十分钟' }, exec);

  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);
  assert.equal(translateCallsA, 1);
  assert.equal(translateCallsB, 1);
  assert.equal(submitCountA, 1);
  assert.equal(submitCountB, 1);
});

test('same-callId retry submits once and records history once; history failure does not alter receipt', async () => {
  const stored = new Map();
  let submitCalls = 0;
  let historyCalls = 0;
  let failHistory = false;

  const gateway = {
    getHealth: () => ({ active: true, dormant: false, boundSessionId: 'sess-retry' }),
    getCapabilities: () => ({ exercise: ['physicalActivity'] }),
    getState: () => ({ simulatedSeconds: 300, parts: {} }),
    getTranslatedAction(primaryId, digest) {
      const hit = stored.get(primaryId);
      if (!hit) return null;
      if (hit.digest !== digest) {
        return { statusCode: 409, body: { error: 'Action id already used with a different payload' } };
      }
      return { statusCode: 200, body: hit.body };
    },
    submitTranslatedActions(payloads, digest) {
      submitCalls += 1;
      const body = { id: payloads[0].id, status: 'queued' };
      stored.set(payloads[0].id, { digest, body });
      return { statusCode: 202, body };
    },
  };

  const tools = createBodyTools(gateway, {
    translator: {
      async translate() {
        return {
          ok: true,
          actions: [{ type: 'exercise', intensity: 0.5, durationMin: 12 }],
        };
      },
      async recordHistory() {
        historyCalls += 1;
        if (failHistory) {
          const err = new Error('disk full');
          err.code = 'ENOSPC';
          throw err;
        }
      },
    },
  });

  const exec1 = { sessionId: 'sess-retry', callId: 'call-idempotent' };
  const first = await tools.body_act.execute({ type: 'exercise', description: '慢跑十二分钟' }, exec1);
  const second = await tools.body_act.execute({ type: 'exercise', description: '慢跑十二分钟' }, exec1);

  assert.equal(first.ok, true);
  assert.equal(first.statusCode, 202);
  assert.equal(second.ok, true);
  assert.equal(second.statusCode, 200);
  assert.equal(second.receipt.id, first.receipt.id);
  assert.equal(submitCalls, 1);
  assert.equal(historyCalls, 1);

  failHistory = true;
  const origError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const exec2 = { sessionId: 'sess-retry', callId: 'call-history-fail' };
    const res = await tools.body_act.execute({ type: 'exercise', description: '快走十分钟' }, exec2);
    assert.equal(res.ok, true);
    assert.equal(res.statusCode, 202);
    assert.equal(res.receipt.status, 'queued');
    assert.equal(logged.length, 1);
    assert.ok(logged[0].includes('ENOSPC'));
  } finally {
    console.error = origError;
  }
});

test('sessionViewOf and currentBindStatus prioritize getSessionView and fall back cleanly for legacy mocks', () => {
  const viewGateway = {
    getHealth: () => ({ active: true, dormant: true, boundSessionId: 's-other' }),
    getSessionView: (sid) => ({
      active: true,
      dormant: false,
      bound: sid === 's-me',
      boundToOther: sid !== 's-me',
      nsfw: true,
      nsfwSexual: true,
      nsfwLactation: false,
      fatal: false,
    }),
  };
  assert.ok(sessionViewOf(viewGateway, 's-me'));
  const statusFromView = currentBindStatus(viewGateway, 's-me');
  assert.equal(statusFromView.bound, true);
  assert.equal(statusFromView.dormant, false);
  assert.equal(statusFromView.nsfwSexual, true);
  assert.equal(statusFromView.nsfwLactation, false);

  const legacyGateway = {
    getHealth: () => ({ active: false, dormant: true, boundSessionId: null, nsfw: false }),
    getNsfwSexual: () => false,
    getNsfwLactation: () => true,
  };
  assert.equal(sessionViewOf(legacyGateway, 's-me'), null);
  const statusLegacy = currentBindStatus(legacyGateway, 's-me');
  assert.equal(statusLegacy.bound, false);
  assert.equal(statusLegacy.active, false);
  assert.equal(statusLegacy.dormant, true);
  assert.equal(statusLegacy.nsfwLactation, true);
});
