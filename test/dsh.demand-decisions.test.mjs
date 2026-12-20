import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyDshBodyPlugin } from '../index.js';
import { startGateway } from '../gateway.js';
import { stepDemandDecisions, takeDemandDecision } from '../gateway/demand-decisions.js';
import { checkpoint } from '../test-support/harness.mjs';

const manifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const bound = 'isolated-test-agent';
const other = 'other-test-agent';
const marker = '[身体需求决策]';

function seed(t) {
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
  const parent = join(tmpdir(), 'dsh-body');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'demand-thirst.'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({
      wallTimeMs: 0,
      parts: {
        bodyFluid: {
          waterVolumeMl: 28400,
          waterDeficit: 1,
          sodiumPoolMmol: 1400,
          potassiumPoolMmol: 3000,
          ecfWaterMl: 28400 / 3,
          icfWaterMl: 56800 / 3,
          plasmaSodiumMmolL: 1400 / (28400 / 3 / 1000),
          plasmaPotassiumMmolL: 4 * (20000 / (56800 / 3)),
          plasmaOsmolalityMOsmKg: 8550 / 28.4,
          plasmaVolumeMl: 28400 / 12,
        },
      },
    }),
    boundSessionId: bound,
  }));
  return { statePath, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

// 宿主服务与 Agent 的选择使用替身；工具、插件入口、Gateway、轮次和状态文件是真实实现。
async function launchHost(statePath, { enabled = true, now = () => 0 } = {}) {
  const tools = new Map();
  const contexts = new Map();
  const listeners = new Map();
  const disposers = [];
  const delivered = [];
  const agents = new Map([bound, other].map((id) => [id, {
    session: { id },
    inject: (message) => delivered.push(message),
    followup: (message) => delivered.push(message),
  }]));
  const service = {
    section() {},
    context(entry) { contexts.set(entry.name, entry); },
  };
  const ctx = {
    get(name) { return { agents, systemPrompt: service }[name]; },
    effect(callback) { disposers.push(callback()); },
    on(name, handler) { listeners.set(name, handler); return () => listeners.delete(name); },
    tools: {
      register(tool) { tools.set(tool.name, tool); },
    },
  };
  let gateway;
  const close = async () => {
    for (const dispose of disposers.splice(0).reverse()) await dispose?.();
  };
  try {
    await applyDshBodyPlugin(ctx, {
      statePath, manifestPath, port: 0, demandDecisions: enabled, notificationIntervalMs: 60_000,
    }, {
      startGatewayImpl(options) {
        gateway = startGateway({ ...options, now, autoTick: false });
        return gateway;
      },
    });
  } catch (error) {
    await close();
    throw error;
  }
  return {
    gateway, tools, delivered, listeners, close,
    async prompt(id = bound, { preview = false } = {}) {
      const context = preview ? { sessionId: id } : { agent: agents.get(id), signal: new AbortController().signal };
      const assembly = {
        contexts: [...contexts.values()].map(({ name, text }) => ({ name, text: text(context) })),
        tools: [...tools.keys()].map((name) => ({ name })),
      };
      const handler = listeners.get('system-prompt/assemble');
      const accepted = handler ? await handler(assembly, context, async () => assembly) : assembly;
      // 真实 DSH 下一阶段会重新求值已注册 context；组装钩子新增的项保持原值。
      const refreshed = accepted.contexts.map((item) => ({
        ...item,
        text: contexts.get(item.name)?.text(context) ?? item.text,
      }));
      return refreshed.find(({ name }) => name === 'dsh-body:demand-decision')?.text ?? '';
    },
    act(params, id = bound, callId = 'decide-to-drink') {
      return tools.get('body_act').execute(params, { agent: agents.get(id), callId });
    },
    feel(focus = 'thirst') {
      return tools.get('body_state').execute({ focus }, { agent: agents.get(bound) });
    },
  };
}

async function advance(gateway, rounds) {
  for (let i = 0; i < rounds; ++i) {
    const tick = await gateway.tick();
    assert.equal(tick.ran, true);
    assert.equal(tick.failed, false);
  }
}

test('persistent simulated thirst gives one natural DSH prompt, then a chosen drink is verified in actual physiology', async (t) => {
  const { statePath, remove } = seed(t);
  let h;
  t.after(async () => { await h?.close(); remove(); });
  h = await launchHost(statePath);
  assert.equal(await h.prompt(), '', 'do not propose a drink before measuring any persistent thirst');
  await advance(h.gateway, 3);
  assert.ok(h.gateway.getState().parts.interoception.thirst >= 65, 'the real water-to-thirst chain is active');
  assert.equal(await h.prompt(), '', 'fewer than three high interoception samples');
  await advance(h.gateway, 1);

  assert.equal(await h.prompt(other), '', 'another live agent cannot consume the opportunity');
  assert.equal(await h.prompt(bound, { preview: true }), '', 'a session-only preview does not consume it');
  const chosenTurn = await h.prompt();
  assert.ok(chosenTurn.includes(marker));
  assert.match(chosenTurn, /也可以继续当前对话，稍后决定/u);
  assert.equal(await h.prompt(), '', 'same episode cannot add context again on a subsequent model request');
  assert.equal(h.delivered.length, 0, 'the demand did not inject or launch another turn');
  assert.ok(h.gateway.getNotifications().every(({ text }) => !text.includes(marker)));

  const before = h.gateway.getState();
  assert.equal(before.parts.stomach.waterVolumeMl, 0);
  assert.match((await h.feel()).summary, /口渴/u);
  // 模拟 Agent 在此自然回合选择喝水，而不是将背景文字当作已执行动作。
  const res = await h.act({ type: 'drink', volumeMl: 240 });
  assert.equal(res.statusCode, 202);
  assert.equal(h.gateway.getReceipt(res.receipt.id).status, 'queued');
  assert.equal(h.gateway.getState().parts.stomach.waterVolumeMl, 0);

  await advance(h.gateway, 1);
  const actionRound = h.gateway.getState();
  assert.equal(h.gateway.getReceipt(res.receipt.id).status, 'applied');
  assert.equal(actionRound.parts.stomach.waterVolumeMl, 240, 'physiology actually received the dose');
  assert.equal(actionRound.parts.smallIntestine.waterVolumeMl, 0, 'it was not already absorbed');
  await advance(h.gateway, 1);
  const oralRelief = h.gateway.getState();
  assert.ok(oralRelief.parts.interoception.oralThirstReliefFraction > 0);
  assert.ok(oralRelief.parts.interoception.thirst < before.parts.interoception.thirst);
  assert.ok(oralRelief.parts.hypothalamusThirst.thirst >= 65, 'early subjective relief is not systemic recovery');
  await advance(h.gateway, 10);
  assert.ok(h.gateway.getState().parts.bodyFluid.waterVolumeMl > actionRound.parts.bodyFluid.waterVolumeMl,
    'subsequent rounds absorb water into the fluid pool');
  assert.equal(await h.prompt(), '');
});

test('ignoring a demand does not drink or repeat after restart; manual pending actions and unbind suppress delivery', async (t) => {
  const { statePath, remove } = seed(t);
  let h;
  t.after(async () => { await h?.close(); remove(); });
  h = await launchHost(statePath);
  await advance(h.gateway, 4);
  const manual = await h.act({ type: 'drink', volumeMl: 1 }, bound, 'manual-drink');
  assert.equal(manual.statusCode, 202);
  assert.equal(await h.prompt(), '', 'an already queued manual drink takes precedence');
  await advance(h.gateway, 1);
  assert.equal(await h.prompt(), '', 'a drink is handled even if its volume cannot relieve the current thirst');
  assert.equal(h.gateway.getState().parts.stomach.waterVolumeMl, 1);

  await h.gateway.unbindSession(bound);
  assert.equal(await h.prompt(), '');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).demandDecisions, undefined);
  await h.gateway.bindSession(other);
  await advance(h.gateway, 4);
  assert.equal(await h.prompt(bound), '');
  assert.ok((await h.prompt(other)).includes(marker));
  const actionsBefore = h.gateway.listActions().map(({ id }) => id);
  await advance(h.gateway, 3);
  assert.equal(await h.prompt(other), '');
  assert.deepEqual(h.gateway.listActions().map(({ id }) => id), actionsBefore, 'ignore has no ingestion side effect');
  await h.close();

  h = await launchHost(statePath);
  assert.equal(await h.prompt(other), '', 'the consumed opportunity stays consumed after restart');
  assert.deepEqual(h.gateway.listActions().map(({ id }) => id), actionsBefore);
  await h.close();
  h = await launchHost(statePath, { enabled: false });
  assert.equal(h.listeners.has('system-prompt/assemble'), false, 'disabled by default or when explicitly off');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).demandDecisions, undefined);
});

test('demand policy ignores catch-up and enforces relief and cooldown before considering a new episode', () => {
  let current = {
    active: true, boundSessionId: bound, actions: {}, pendingActionIds: [],
    snapshot: { simulatedSeconds: 0, parts: { stomach: {}, hypothalamusThirst: { thirst: 70 } } },
  };
  const step = (simulatedSeconds, intensity, { offline = false, asleep = false } = {}) => {
    const parts = {
      ...current.snapshot.parts, sleep: { sleeping: asleep }, interoception: { thirst: intensity },
    };
    current = stepDemandDecisions(
      { ...current, snapshot: { simulatedSeconds, parts } },
      { actionIds: [], suppressNotifications: offline }, true,
    );
  };
  const take = () => takeDemandDecision(current, () => true);
  step(60, 70, { offline: true });
  step(120, 70, { offline: true });
  step(180, 70, { asleep: true });
  step(240, 70);
  step(300, 70);
  assert.equal(take(), null);
  step(360, 70);
  assert.equal(takeDemandDecision(current, () => false), null, 'no usable drink action');
  current = take().checkpoint;
  step(1200, 70);
  step(1260, 70);
  assert.equal(take(), null, 'ongoing handled thirst still does not repeat after time passes');
  step(1320, 35);
  step(1380, 70);
  step(1440, 70);
  step(1500, 70);
  current = take().checkpoint;
  step(1560, 35);
  step(1620, 70);
  step(1680, 70);
  step(1740, 70);
  assert.equal(take(), null, 'cooldown still applies to a genuinely new episode');
  step(2400, 70);
  assert.equal(take()?.opportunity.demand, 'thirst');
});
