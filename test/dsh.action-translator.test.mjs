import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_HISTORY_PER_TYPE,
  TRANSLATOR_TOOL_NAME,
  createBodyTranslationStore,
  resolveTranslationHistoryPath,
  scoreDescriptionSimilarity,
  selectReferenceTranslations,
} from '../action-translator.js';
import { startGateway } from '../gateway.js';
import { apply } from '../index.js';
import { checkpoint, nsfwPackPresent } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';
import { registerBodyTools } from '../tools.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function toolCallStream(argsJson, { callId = 'tc-1', toolName = TRANSLATOR_TOOL_NAME, finishReason = { kind: 'stop' } } = {}) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    const text = typeof argsJson === 'string' ? argsJson : JSON.stringify(argsJson);
    const half = Math.ceil(text.length / 2);
    yield { type: 'tool-call-delta', index: 0, id: callId, name: toolName, argumentsDelta: text.slice(0, half) };
    yield { type: 'tool-call-delta', index: 0, id: callId, name: toolName, argumentsDelta: text.slice(half) };
    yield { type: 'finish', reason: finishReason };
  })();
}

function textOnlyStream(text = '大约 25 mL') {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'finish', reason: { kind: 'stop' } };
  })();
}

function makeAgentExec({
  sessionId = 'session-translate',
  callId = 'call-1',
  headerRoute = { provider: 'deepseek', model: 'deepseek-chat' },
  signal,
} = {}) {
  return {
    agent: {
      session: {
        id: sessionId,
        requestHeader: () => (headerRoute ? { config: headerRoute } : undefined),
      },
      options: headerRoute ?? {},
    },
    callId,
    signal: signal ?? new AbortController().signal,
  };
}

function makeMockCtx({ llm, agentDefaultModel, agentsMap, home, extraServices = {} } = {}) {
  const registeredTools = new Map();
  const disposers = [];
  const ctx = {
    get(service) {
      if (service === 'llm' && llm) return llm;
      if (service === 'agentDefaultModel' && agentDefaultModel) return agentDefaultModel;
      if (service === 'agents' && agentsMap) return agentsMap;
      if (service === 'profileContext' && home) return { home };
      if (Object.hasOwn(extraServices, service)) return extraServices[service];
      throw new Error(`Unknown service: ${service}`);
    },
    effect(callback) {
      const disposer = callback();
      disposers.push(disposer);
      return disposer;
    },
    tools: {
      register(definition) {
        registeredTools.set(definition.name, definition);
        return () => registeredTools.delete(definition.name);
      },
    },
  };
  return {
    ctx,
    registeredTools,
    async disposeAll() {
      for (const disposer of [...disposers].reverse()) {
        await disposer?.();
      }
    },
  };
}

async function startBodyEnv(t, {
  manifestPath = join(root, 'body-modules.json'),
  llm = null,
  agentDefaultModel = null,
  requireBinding = false,
  defaultNsfw = false,
  translatorConfig = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-translator-'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint({ wallTimeMs: 0, simulatedSeconds: 0 })));
  const errorLogs = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', (...args) => errorLogs.push(args.map(String).join(' ')));

  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
    requireBinding,
    defaultNsfw,
  });
  await gateway.ready;

  const { ctx, registeredTools, disposeAll } = makeMockCtx({ llm, agentDefaultModel });
  const tools = registerBodyTools(ctx, gateway, { translator: translatorConfig });
  t.after(async () => {
    await disposeAll();
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, statePath, gateway, tools, registeredTools, errorLogs };
}

test('a translated bundle reuses every receipt across restart and rejects a changed request', async (t) => {
  const manifestPath = join(root, 'body-modules.json');
  let llmCalls = 0;
  const llm = {
    stream() {
      llmCalls++;
      return toolCallStream({ actions: [
        { type: 'eat', volumeMl: 100, energyKcal: 170, mealKind: 'solid' },
        { type: 'drink', volumeMl: 120 },
      ] });
    },
  };
  const { gateway, statePath, tools } = await startBodyEnv(t, { llm, manifestPath });
  const args = { type: 'eat', description: '吃了点米饭，喝了水' };
  const exec = makeAgentExec({ callId: 'restart-bundle' });
  const accepted = await tools.body_act.execute(args, exec);
  assert.equal(accepted.statusCode, 202);
  const ids = accepted.receipt.receipts.map(({ id }) => id);
  assert.equal(ids.length, 2);
  assert.equal(llmCalls, 1);
  await gateway.tick();
  await gateway.stop();

  const restarted = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => 0 });
  t.after(() => restarted.stop());
  await restarted.ready;
  const { ctx, disposeAll } = makeMockCtx({ llm });
  t.after(disposeAll);
  const restartedTools = registerBodyTools(ctx, restarted);

  const replay = await restartedTools.body_act.execute(args, exec);
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.receipt.receipts.map(({ id, status }) => [id, status]), ids.map((id) => [id, 'applied']));
  assert.equal((await restartedTools.body_act.execute({ ...args, description: '喝了更多水' }, exec)).statusCode, 409);
  assert.equal(llmCalls, 1);

  const rejected = restarted.submitTranslatedActions([
    { id: 'atomic-first', type: 'drink', volumeMl: 100 },
    { id: 'atomic-second', type: 'missing-module' },
  ], 'a'.repeat(64));
  assert.equal(rejected.statusCode, 422);
  assert.equal(restarted.getReceipt('atomic-first'), null);
  assert.equal(restarted.getReceipt('atomic-second'), null);
});

test('translation history store isolates per-body directory, stays separate from body-state.json, caps at 100 per type, and matches similar Chinese descriptions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const historyPathA = resolveTranslationHistoryPath({ getStatePath: () => join(dir, 'a.json') });
  const historyPathB = resolveTranslationHistoryPath({ getStatePath: () => join(dir, 'b.json') });
  assert.equal(historyPathA, join(dir, 'logs', 'by-state', 'a.json', 'action-translations.json'));
  assert.equal(historyPathB, join(dir, 'logs', 'by-state', 'b.json', 'action-translations.json'));

  const storeA = createBodyTranslationStore(historyPathA);
  const storeB = createBodyTranslationStore(historyPathB);

  for (let i = 0; i < 105; i += 1) {
    await storeA.record({
      type: 'eat',
      description: i === 50 ? '吃了一小口米饭配红烧肉' : `第${i}顿轻食样本`,
      actions: [{ type: 'eat', volumeMl: 30 + i, energyKcal: 40 + i, mealKind: 'solid' }],
      simulatedSeconds: i * 60,
      wallTimeMs: 1000 + i,
    });
  }
  await storeA.record({
    type: 'drink',
    description: '喝了两口冰可乐',
    actions: [{ type: 'drink', volumeMl: 45, energyKcal: 19, carbohydrateG: 4.7 }],
    simulatedSeconds: 7000,
    wallTimeMs: 9000,
  });
  await storeB.record({
    type: 'eat',
    description: '另一具身体的米饭记录',
    actions: [{ type: 'eat', volumeMl: 500, energyKcal: 800, mealKind: 'solid' }],
    simulatedSeconds: 60,
    wallTimeMs: 2000,
  });

  const persistedA = JSON.parse(readFileSync(historyPathA, 'utf8'));
  const persistedB = JSON.parse(readFileSync(historyPathB, 'utf8'));
  assert.equal(persistedA.byType.eat.length, DEFAULT_MAX_HISTORY_PER_TYPE);
  assert.equal(persistedA.byType.eat[0].description, '第5顿轻食样本');
  assert.equal(persistedA.byType.drink.length, 1);
  assert.equal(persistedB.byType.eat.length, 1);

  assert.ok(
    scoreDescriptionSimilarity('又吃了一口米饭配红烧肉', '吃了一小口米饭配红烧肉')
      > scoreDescriptionSimilarity('又吃了一口米饭配红烧肉', '喝了两口冰可乐'),
  );

  const refs = await createBodyTranslationStore(historyPathA).getReferences('eat', '又吃了一口米饭配红烧肉');
  const otherRefs = await createBodyTranslationStore(historyPathB).getReferences('eat', '又吃了一口米饭配红烧肉');
  assert.deepEqual([...otherRefs.similar, ...otherRefs.recent].map(({ description }) => description), [
    '另一具身体的米饭记录',
  ]);
  assert.equal(refs.similar[0].description, '吃了一小口米饭配红烧肉');
  assert.ok(refs.recent.length <= 2);
  assert.equal(refs.recent.some((item) => item.type !== 'eat'), false);
  assert.equal(refs.similar.some((item) => item.description.includes('另一具身体')), false);

  const manualSelection = selectReferenceTranslations(persistedA, 'eat', '又吃了一口米饭配红烧肉');
  assert.equal(manualSelection.similar[0].description, '吃了一小口米饭配红烧肉');
});

test('body_act translates qualitative eat description via ctx.llm.stream with single tool schema, feeds similar history on next call, and separates history from body-state.json', async (t) => {
  const calls = [];
  const llm = {
    async resolveModelInfo(provider, model) {
      assert.equal(provider, 'deepseek');
      assert.equal(model, 'deepseek-chat');
      return { supportedReasoningEfforts: ['off', 'high'] };
    },
    stream(options) {
      calls.push(options);
      if (calls.length === 1) {
        return toolCallStream({
          actions: [{ type: 'eat', volumeMl: 25, energyKcal: 32, carbohydrateG: 7, mealKind: 'solid', durationMin: 0.5 }],
        });
      }
      return toolCallStream({
        actions: [{ type: 'eat', volumeMl: 28, energyKcal: 36, carbohydrateG: 8, mealKind: 'solid', durationMin: 0.5 }],
      }, { callId: 'tc-2' });
    },
  };

  const { dir, statePath, gateway, tools } = await startBodyEnv(t, { llm });

  const first = await tools.body_act.execute(
    { type: 'eat', description: '吃了一口白米饭' },
    makeAgentExec({ sessionId: 'session-eat', callId: 'bite-1' }),
  );
  assert.equal(first.ok, true);
  assert.equal(first.statusCode, 202);
  assert.equal(first.receipt.type, 'eat');
  assert.equal(first.receipt.status, 'queued');
  assert.equal(/\d/.test(JSON.stringify({ id: first.receipt.id, type: first.receipt.type })), true);
  assert.equal(Object.hasOwn(first.receipt, 'volumeMl'), false);
  assert.equal(Object.hasOwn(first.receipt, 'energyKcal'), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, undefined);
  assert.equal(calls[0].reasoningEffort, 'off');
  assert.deepEqual(calls[0].tools.map((tool) => tool.name), [TRANSLATOR_TOOL_NAME]);
  assert.equal(calls[0].tools[0].parameters.properties.actions.items.properties.type.enum.includes('sex'), false);
  assert.match(calls[0].messages[0].content[0].text, /吃了一口白米饭/);

  const checkpointAfterQueue = JSON.parse(readFileSync(statePath, 'utf8'));
  const queuedRecord = checkpointAfterQueue.actions[first.receipt.id];
  assert.equal(queuedRecord.action.volumeMl, 25);
  assert.equal(queuedRecord.action.energyKcal, 32);
  assert.equal(queuedRecord.action.mealKind, 'solid');
  assert.equal(Object.hasOwn(queuedRecord.action, 'description'), false);
  assert.equal(Object.hasOwn(checkpointAfterQueue, 'translationHistory'), false);

  const historyPath = join(dir, 'logs', 'by-state', 'body-state.json', 'action-translations.json');
  assert.equal(existsSync(historyPath), true);

  await gateway.tick();
  assert.ok(gateway.getState().parts.stomach.volumeMl > 0);
  assert.ok(gateway.getState().parts.stomach.energyKcal > 0);

  const second = await tools.body_act.execute(
    { type: 'eat', description: '又吃了一大口白米饭' },
    makeAgentExec({ sessionId: 'session-eat-next', callId: 'bite-2' }),
  );
  assert.equal(second.ok, true);
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages[0].content[0].text, /吃了一口白米饭/);
  assert.match(calls[1].messages[0].content[0].text, /"energyKcal":32/);
});

test('body_act keeps translated fat estimates distinct from explicit zero and unknown intake', async (t) => {
  const calls = [];
  const estimates = [6.5, 6.5, undefined];
  const llm = {
    stream(options) {
      const fatG = estimates[calls.length];
      calls.push(options);
      return toolCallStream({ actions: [{
        type: 'drink', volumeMl: 180, energyKcal: 150,
        ...(fatG === undefined ? {} : { fatG }),
      }] });
    },
  };
  const { tools, statePath } = await startBodyEnv(t, { llm });
  const inputs = [
    { description: '喝了一小杯全脂奶' },
    { description: '喝了一小杯无脂饮料', fatG: 0 },
    { description: '喝了一杯配方不明的饮料' },
  ];
  const ids = [];
  for (const [i, input] of inputs.entries()) {
    const result = await tools.body_act.execute({ type: 'drink', ...input }, makeAgentExec({ callId: `fat-${i}` }));
    assert.equal(result.statusCode, 202);
    ids.push(result.receipt.id);
  }
  const queued = JSON.parse(readFileSync(statePath, 'utf8')).actions;
  assert.equal(queued[ids[0]].action.fatG, 6.5);
  assert.equal(queued[ids[0]].action.fatGSource, 'estimate');
  assert.equal(queued[ids[1]].action.fatG, 0);
  assert.equal(Object.hasOwn(queued[ids[1]].action, 'fatGSource'), false);
  assert.equal(Object.hasOwn(queued[ids[2]].action, 'fatG'), false);
  assert.ok(Object.hasOwn(calls[0].tools[0].parameters.properties.actions.items.properties, 'fatG'));
  assert.match(calls[0].system, /不从.*kcal.*反推/);

  const invalid = await tools.body_act.execute(
    { type: 'drink', description: '喝一杯奶', fatG: -1 },
    makeAgentExec({ callId: 'invalid-fat' }),
  );
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.receipt.error, /fatG/);
  assert.equal(calls.length, 3, 'invalid explicit fat stops before translation');
});

test('a single eat/drink reclassification preserves explicit fatG and records it as explicit in the lipid Gateway', async (t) => {
  const drink = { type: 'drink', volumeMl: 140, energyKcal: 120, fatG: 8 };
  const eat = { type: 'eat', volumeMl: 160, energyKcal: 180, mealKind: 'liquid', fatG: 10 };
  const cases = [
    [{ type: 'eat', description: '吃了一杯奶昔', fatG: 0 }, drink],
    [{ type: 'drink', description: '喝了一碗浓汤', fatG: 7.5 }, eat],
  ];
  let calls = 0;
  const llm = { stream: () => toolCallStream({ actions: [cases[calls++][1]] }) };
  const { tools, gateway, statePath } = await startBodyEnv(t, {
    llm, manifestPath: join(root, 'organs/presets/human-lipid/body-modules.json'),
  });
  for (const [i, [input, translated]] of cases.entries()) {
    const result = await tools.body_act.execute(input, makeAgentExec({ callId: `cross-fat-${i}` }));
    assert.equal(result.statusCode, 202);
    assert.equal(result.receipt.type, translated.type);
    const action = JSON.parse(readFileSync(statePath, 'utf8')).actions[result.receipt.id].action;
    assert.equal(action.fatG, input.fatG);
    assert.equal(Object.hasOwn(action, 'fatGSource'), false, 'explicit amount must not be marked as estimated');
    await gateway.tick();
    const { stomach } = gateway.getState().parts;
    assert.equal(gateway.getReceipt(result.receipt.id).status, 'applied');
    assert.equal(stomach.explicitFatIntakeG, input.fatG);
    assert.equal(stomach.estimatedFatIntakeG, null);
  }
});

test('single eat/drink reclassification keeps compatible explicit values, including zero, before target validation', async (t) => {
  const replies = [
    [{ type: 'drink', volumeMl: 140, energyKcal: 120, carbohydrateG: 18, fatG: 9, durationMin: 3 }],
    [{ type: 'eat', volumeMl: 160, energyKcal: 200, carbohydrateG: 25, fatG: 9, mealKind: 'solid', durationMin: 2 }],
    [
      { type: 'drink', volumeMl: 140, energyKcal: 120, carbohydrateG: 18, fatG: 9, durationMin: 3 },
      { type: 'eat', volumeMl: 110, energyKcal: 90, carbohydrateG: 15, fatG: 2, mealKind: 'solid', durationMin: 2 },
    ],
  ];
  let calls = 0;
  const llm = { stream: () => toolCallStream({ actions: replies[calls++] }) };
  const { tools, statePath } = await startBodyEnv(t, { llm });
  const queuedAction = (id) => JSON.parse(readFileSync(statePath, 'utf8')).actions[id].action;
  const intakeValues = ({ volumeMl, energyKcal, carbohydrateG, fatG, durationMin }) =>
    [volumeMl, energyKcal, carbohydrateG, fatG, durationMin];

  const eatToDrink = await tools.body_act.execute({
    type: 'eat',
    description: '喝了一杯营养标签齐全的奶昔',
    volumeMl: 250,
    energyKcal: 170,
    carbohydrateG: 30,
    fatG: 4,
    durationMin: 6,
  }, makeAgentExec({ callId: 'reclass-eat-drink' }));
  assert.equal(eatToDrink.statusCode, 202);
  assert.equal(eatToDrink.receipt.type, 'drink');
  const drinkAction = queuedAction(eatToDrink.receipt.id);
  assert.deepEqual(intakeValues(drinkAction), [250, 170, 30, 4, 6]);
  assert.equal(Object.hasOwn(drinkAction, 'fatGSource'), false);
  assert.equal(drinkAction.recordedNutrition.source, 'llm');
  assert.equal(drinkAction.recordedNutrition.fields.foodVolumeMl.status, 'known');
  for (const key of ['energyKcal', 'carbohydrateG', 'fatG']) {
    assert.equal(drinkAction.recordedNutrition.fields[key].status, 'known');
  }

  const drinkToEat = await tools.body_act.execute({
    type: 'drink',
    description: '吃了一块无脂蛋糕',
    energyKcal: 170,
    carbohydrateG: 30,
    fatG: 0,
    durationMin: 6,
  }, makeAgentExec({ callId: 'reclass-drink-eat' }));
  assert.equal(drinkToEat.statusCode, 202);
  assert.equal(drinkToEat.receipt.type, 'eat');
  const eatAction = queuedAction(drinkToEat.receipt.id);
  assert.deepEqual(intakeValues(eatAction), [160, 170, 30, 0, 6]);
  assert.equal(eatAction.mealKind, 'solid');
  assert.equal(Object.hasOwn(eatAction, 'fatGSource'), false);
  assert.equal(eatAction.recordedNutrition.fields.foodVolumeMl.status, 'estimated');
  assert.equal(eatAction.recordedNutrition.fields.fatG.value, 0);
  assert.equal(eatAction.recordedNutrition.fields.fatG.status, 'known');

  const split = await tools.body_act.execute({
    type: 'eat',
    description: '吃了点心还喝了饮品',
    volumeMl: 250,
    energyKcal: 170,
    carbohydrateG: 30,
    fatG: 4,
    durationMin: 6,
  }, makeAgentExec({ callId: 'reclass-split' }));
  assert.equal(split.statusCode, 202);
  assert.deepEqual(split.receipt.receipts.map(({ type }) => type), ['drink', 'eat']);
  assert.deepEqual(intakeValues(queuedAction(split.receipt.receipts[1].id)), [250, 170, 30, 4, 6]);
  assert.deepEqual(intakeValues(queuedAction(split.receipt.receipts[0].id)), [140, 120, 18, 9, 3]);
  assert.equal(calls, 3);
});

test('split intake explicit constraints require exactly one requested-type action without fatG', async (t) => {
  const replies = [
    [
      { type: 'drink', volumeMl: 120, energyKcal: 80, durationMin: 5 },
      { type: 'drink', volumeMl: 80, energyKcal: 40, durationMin: 4 },
    ],
    [
      { type: 'drink', volumeMl: 130, energyKcal: 90, durationMin: 6 },
      { type: 'drink', volumeMl: 70, energyKcal: 30, durationMin: 3 },
    ],
    [
      { type: 'eat', volumeMl: 90, energyKcal: 120, mealKind: 'solid', durationMin: 3 },
      { type: 'eat', volumeMl: 80, energyKcal: 100, mealKind: 'mixed', durationMin: 2 },
    ],
    [
      { type: 'drink', volumeMl: 100, energyKcal: 50, durationMin: 5 },
      { type: 'eat', volumeMl: 120, energyKcal: 180, mealKind: 'solid', durationMin: 4 },
    ],
  ];
  const prompts = [];
  const llm = {
    stream(options) {
      prompts.push(options.messages[0].content[0].text);
      return toolCallStream({ actions: replies[prompts.length - 1] });
    },
  };
  const { tools, statePath } = await startBodyEnv(t, { llm });
  const pending = () => JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds;

  const rejected = await tools.body_act.execute({
    type: 'eat',
    description: '吃了一份无法识别的点心',
    energyKcal: 0,
  }, makeAgentExec({ callId: 'split-zero-kcal' }));
  assert.equal(rejected.statusCode, 502);
  assert.match(rejected.receipt.error, /energyKcal/);
  assert.match(rejected.receipt.error, /exactly one eat/);
  assert.deepEqual(pending(), []);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /energyKcal/);

  const recovered = await tools.body_act.execute({
    type: 'eat',
    description: '吃了一份虚构的测试餐',
    durationMin: 2,
  }, makeAgentExec({ callId: 'split-duration' }));
  assert.equal(recovered.statusCode, 202);
  assert.equal(prompts.length, 4);
  assert.match(prompts[3], /durationMin/);
  const queued = JSON.parse(readFileSync(statePath, 'utf8'));
  const [drinkReceipt, eatReceipt] = recovered.receipt.receipts;
  assert.deepEqual(queued.pendingActionIds, [drinkReceipt.id, eatReceipt.id]);
  assert.equal(queued.actions[drinkReceipt.id].action.durationMin, 5);
  assert.equal(queued.actions[eatReceipt.id].action.durationMin, 2);
  assert.equal(queued.actions[eatReceipt.id].action.volumeMl, 120);
});

test('explicit mealKind conflicting with a translated drink retries and rejects without enqueue', async (t) => {
  const prompts = [];
  const llm = {
    stream(options) {
      prompts.push(options.messages[0].content[0].text);
      return toolCallStream({ actions: [{ type: 'drink', volumeMl: 120, energyKcal: 130, durationMin: 2 }] });
    },
  };
  const { tools, statePath } = await startBodyEnv(t, { llm });
  const result = await tools.body_act.execute({
    type: 'eat',
    description: '喝了一杯饮料',
    energyKcal: 170,
    carbohydrateG: 30,
    mealKind: 'solid',
    durationMin: 6,
  }, makeAgentExec({ callId: 'meal-kind-conflict' }));
  assert.equal(result.statusCode, 502);
  assert.match(result.receipt.error, /mealKind/);
  assert.match(result.receipt.error, /drink/);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /mealKind/);
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);
});

test('requested drink with explicit mealKind retries an ambiguous split to one compatible eat', async (t) => {
  const prompts = [];
  let calls = 0;
  const llm = {
    stream(options) {
      prompts.push(options.messages[0].content[0].text);
      calls += 1;
      if (calls === 1) {
        return toolCallStream({
          actions: [
            { type: 'eat', volumeMl: 90, energyKcal: 100, mealKind: 'solid', durationMin: 3 },
            { type: 'eat', volumeMl: 80, energyKcal: 90, mealKind: 'mixed', durationMin: 2 },
          ],
        });
      }
      return toolCallStream({
        actions: [
          { type: 'eat', volumeMl: 160, energyKcal: 200, carbohydrateG: 25, fatG: 9, mealKind: 'solid', durationMin: 2 },
        ],
      });
    },
  };
  const { tools, statePath } = await startBodyEnv(t, { llm });
  const result = await tools.body_act.execute({
    type: 'drink',
    description: '吃了一块蛋糕，还喝了一点东西',
    energyKcal: 170,
    carbohydrateG: 30,
    fatG: 4,
    mealKind: 'solid',
    durationMin: 6,
  }, makeAgentExec({ callId: 'meal-kind-drink-split' }));
  assert.equal(result.statusCode, 202);
  assert.equal(result.receipt.type, 'eat');
  assert.equal(calls, 2);
  assert.match(prompts[1], /mealKind/);
  assert.match(prompts[1], /one eat/);
  assert.doesNotMatch(prompts[1], /one drink/);

  const queued = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(queued.pendingActionIds, [result.receipt.id]);
  assert.deepEqual(Object.keys(queued.actions), [result.receipt.id]);
  const action = queued.actions[result.receipt.id].action;
  assert.deepEqual(
    [action.volumeMl, action.energyKcal, action.carbohydrateG, action.fatG, action.durationMin],
    [160, 170, 30, 4, 6],
  );
  assert.equal(action.mealKind, 'solid');
  assert.equal(Object.hasOwn(action, 'fatGSource'), false);
  assert.equal(action.recordedNutrition.fields.fatG.value, 4);
  assert.equal(action.recordedNutrition.fields.fatG.status, 'known');
});

test('body_act returns the committed receipt when translation history is unwritable on both paths', async (t) => {
  let llmCalls = 0;
  const llm = {
    stream() {
      llmCalls += 1;
      return toolCallStream({ actions: [{ type: 'drink', volumeMl: 150, energyKcal: 60 }] });
    },
  };
  const { dir, statePath, gateway, tools, errorLogs } = await startBodyEnv(t, { llm });
  const historyPath = join(dir, 'logs', 'by-state', 'body-state.json', 'action-translations.json');
  mkdirSync(historyPath, { recursive: true });

  const directArgs = { type: 'drink', description: '喝了一小杯水', volumeMl: 100 };
  const directExec = makeAgentExec({ callId: 'history-direct' });
  const direct = await tools.body_act.execute(directArgs, directExec);
  assert.equal(direct.statusCode, 202);
  const directRetry = await tools.body_act.execute(directArgs, directExec);
  assert.equal(directRetry.statusCode, 200);
  assert.equal(directRetry.receipt.id, direct.receipt.id);

  const translatedArgs = { type: 'drink', description: '喝了一杯淡茶' };
  const translatedExec = makeAgentExec({ callId: 'history-translated' });
  const translated = await tools.body_act.execute(translatedArgs, translatedExec);
  assert.equal(translated.statusCode, 202);
  const translatedRetry = await tools.body_act.execute(translatedArgs, translatedExec);
  assert.equal(translatedRetry.statusCode, 200);
  assert.equal(translatedRetry.receipt.id, translated.receipt.id);
  assert.equal(llmCalls, 1);

  const queued = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(queued.pendingActionIds, [direct.receipt.id, translated.receipt.id]);
  assert.deepEqual(Object.keys(queued.actions), [direct.receipt.id, translated.receipt.id]);
  const histories = errorLogs.filter((line) => line.includes(direct.receipt.id) || line.includes(translated.receipt.id));
  assert.equal(histories.length, 2, errorLogs.join('\n'));
  assert.ok(histories.some((line) => line.includes(direct.receipt.id) && line.includes('EISDIR')));
  assert.ok(histories.some((line) => line.includes(translated.receipt.id) && line.includes('EISDIR')));
  assert.equal(histories.some((line) => line.includes('喝了一小杯水') || line.includes('喝了一杯淡茶')), false);

  await gateway.tick();
  assert.equal(gateway.getReceipt(direct.receipt.id).status, 'applied');
  assert.equal(gateway.getReceipt(translated.receipt.id).status, 'applied');
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);
});

test('ambiguous multi-intake fatG translation retries without enqueuing; only a unique matching action can receive it', async (t) => {
  const drink = { type: 'drink', volumeMl: 140, energyKcal: 120, fatG: 3 };
  const eat = { type: 'eat', volumeMl: 160, energyKcal: 180, mealKind: 'solid', fatG: 8 };
  const replies = [[drink, drink], [drink, drink], [eat, eat], [drink, eat], [drink, drink]];
  const prompts = [];
  const llm = {
    stream(options) {
      prompts.push(options.messages[0].content[0].text);
      return toolCallStream({ actions: replies[prompts.length - 1] });
    },
  };
  const { tools, gateway, statePath } = await startBodyEnv(t, {
    llm, manifestPath: join(root, 'organs/presets/human-lipid/body-modules.json'),
  });
  const description = '吃喝了一份带饮品的点心';
  const explicit = { type: 'eat', description, fatG: 12 };
  const rejected = await tools.body_act.execute(explicit, makeAgentExec({ callId: 'ambiguous-fat' }));
  assert.equal(rejected.statusCode, 502);
  assert.match(rejected.receipt.error, /fatG/);
  assert.equal(prompts.length, 2);
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);
  await gateway.tick();
  assert.equal(gateway.getState().parts.stomach.explicitFatIntakeG, null);
  assert.equal(gateway.getState().parts.stomach.estimatedFatIntakeG, null);

  const retried = await tools.body_act.execute(explicit, makeAgentExec({ callId: 'disambiguated-fat' }));
  assert.equal(retried.statusCode, 202);
  assert.equal(prompts.length, 4, 'two matching eats must retry before the clear eat/drink pair');
  assert.match(prompts[3], /fatG/);
  assert.deepEqual(retried.receipt.receipts.map(({ type }) => type), ['drink', 'eat']);
  const queued = JSON.parse(readFileSync(statePath, 'utf8'));
  const ids = retried.receipt.receipts.map(({ id }) => id);
  assert.deepEqual(queued.pendingActionIds, ids);
  assert.equal(queued.actions[ids[0]].action.fatG, 3);
  assert.equal(queued.actions[ids[0]].action.fatGSource, 'estimate');
  assert.equal(queued.actions[ids[1]].action.fatG, 12);
  assert.equal(Object.hasOwn(queued.actions[ids[1]].action, 'fatGSource'), false);
  await gateway.tick();
  assert.equal(gateway.getState().parts.stomach.explicitFatIntakeG, 12);
  assert.equal(gateway.getState().parts.stomach.estimatedFatIntakeG, 3);

  const legacy = await tools.body_act.execute({ type: 'eat', description }, makeAgentExec({ callId: 'no-override' }));
  assert.equal(legacy.statusCode, 202);
  assert.deepEqual(legacy.receipt.receipts.map(({ type }) => type), ['drink', 'drink']);
});

test('body_act supports compound eat+drink translation splits, explicit numeric overrides, zero-arg passthrough, and omits unsupported reasoningEffort', async (t) => {
  const calls = [];
  const llm = {
    async resolveModelInfo() {
      return { supportedReasoningEfforts: ['medium', 'high'] };
    },
    stream(options) {
      calls.push(options);
      if (calls.length === 1) {
        return toolCallStream({
          actions: [
            { type: 'eat', volumeMl: 350, energyKcal: 420, carbohydrateG: 55, mealKind: 'mixed', durationMin: 12 },
            { type: 'drink', volumeMl: 60, energyKcal: 25, carbohydrateG: 6, durationMin: 1 },
          ],
        });
      }
      return toolCallStream({
        actions: [{ type: 'exercise', intensity: 0.55, durationMin: 5 }],
      });
    },
  };

  const { gateway, tools } = await startBodyEnv(t, { llm });

  const compound = await tools.body_act.execute(
    { type: 'eat', description: '吃了半碗牛肉面，还喝了两口冰可乐' },
    makeAgentExec({ callId: 'meal-combo' }),
  );
  assert.equal(compound.ok, true);
  assert.equal(compound.statusCode, 202);
  assert.equal(calls[0].reasoningEffort, undefined);
  assert.equal(compound.receipt.receipts.length, 2);
  assert.equal(compound.receipt.receipts[0].type, 'eat');
  assert.equal(compound.receipt.receipts[1].type, 'drink');

  await gateway.tick();
  const afterCombo = gateway.getState();
  assert.ok(afterCombo.parts.stomach.waterVolumeMl > 0);
  assert.ok(afterCombo.parts.stomach.energyKcal > 50);
  assert.equal(afterCombo.parts.stomach.mealQueue.length, 1);

  const runWithOverride = await tools.body_act.execute(
    { type: 'exercise', description: '轻松慢跑了一会', durationMin: 20 },
    makeAgentExec({ callId: 'run-override' }),
  );
  assert.equal(runWithOverride.ok, true);
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages[0].content[0].text, /"durationMin":20/);

  await gateway.tick();
  assert.equal(gateway.getState().parts.physicalActivity.remainingExerciseMin, 20);
  assert.equal(gateway.getState().parts.physicalActivity.intensity, 0.55);

  await tools.body_act.execute({ type: 'sleep' }, makeAgentExec({ callId: 'sleep-zero' }));
  await tools.body_act.execute({ type: 'drink', volumeMl: 150 }, makeAgentExec({ callId: 'direct-water' }));
  assert.equal(calls.length, 2);
});

test('body_act retries once on invalid LLM translator output, refuses without inventing values on persistent errors, and respects dormancy, NSFW, and idempotency', async (t) => {
  let attempt = 0;
  let mode = 'retry-then-ok';
  const llm = {
    stream() {
      attempt += 1;
      if (mode === 'retry-then-ok') {
        if (attempt === 1) return textOnlyStream('大概三百毫升吧');
        return toolCallStream({
          actions: [{ type: 'drink', volumeMl: 300, energyKcal: 0 }],
        });
      }
      if (mode === 'always-invalid') {
        return toolCallStream({
          actions: [{ type: 'eat', volumeMl: -5, energyKcal: 100, mealKind: 'solid' }],
        });
      }
      if (mode === 'nsfw-leak') {
        return toolCallStream({
          actions: [{ type: 'sex', intensity: 0.6, durationMin: 15 }],
        });
      }
      return (async function* () {
        await new Promise((resolve) => setTimeout(resolve, 120));
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };

  const { statePath, gateway, tools } = await startBodyEnv(t, {
    llm,
    requireBinding: true,
    defaultNsfw: false,
    translatorConfig: { timeoutMs: 40, maxAttempts: 2 },
  });

  const dormantBeforeBind = await tools.body_act.execute(
    { type: 'eat', description: '吃一口面包' },
    makeAgentExec({ sessionId: 's1', callId: 'dormant-eat' }),
  );
  assert.equal(dormantBeforeBind.ok, false);
  assert.equal(dormantBeforeBind.statusCode, 409);
  assert.equal(dormantBeforeBind.receipt.dormant, true);
  assert.equal(attempt, 0);

  await gateway.bindSession('s1');

  const nsfwBlocked = await tools.body_act.execute(
    { type: 'sex', description: '亲密互动' },
    makeAgentExec({ sessionId: 's1', callId: 'sex-blocked' }),
  );
  assert.equal(nsfwBlocked.ok, false);
  assert.equal(nsfwBlocked.statusCode, 400);
  assert.equal(attempt, 0);

  const recovered = await tools.body_act.execute(
    { type: 'drink', description: '喝了一大杯水' },
    makeAgentExec({ sessionId: 's1', callId: 'retry-drink' }),
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.statusCode, 202);
  assert.equal(attempt, 2);

  const idempotent = await tools.body_act.execute(
    { type: 'drink', description: '喝了一大杯水' },
    makeAgentExec({ sessionId: 's1', callId: 'retry-drink' }),
  );
  assert.equal(idempotent.ok, true);
  assert.equal(idempotent.statusCode, 200);
  assert.equal(idempotent.receipt.id, recovered.receipt.id);
  assert.equal(attempt, 2);

  const conflict = await tools.body_act.execute(
    { type: 'drink', description: '喝了两瓶水' },
    makeAgentExec({ sessionId: 's1', callId: 'retry-drink' }),
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.statusCode, 409);
  assert.equal(attempt, 2);

  mode = 'always-invalid';
  attempt = 0;
  const failed = await tools.body_act.execute(
    { type: 'eat', description: '吃了一块蛋糕' },
    makeAgentExec({ sessionId: 's1', callId: 'bad-eat' }),
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.statusCode, 502);
  assert.match(failed.receipt.error, /volumeMl/);
  assert.equal(attempt, 2);

  mode = 'nsfw-leak';
  const nsfwLeakRejected = await tools.body_act.execute(
    { type: 'eat', description: '奇怪输入' },
    makeAgentExec({ sessionId: 's1', callId: 'leak-eat' }),
  );
  assert.equal(nsfwLeakRejected.ok, false);
  assert.equal(nsfwLeakRejected.statusCode, 502);

  mode = 'timeout';
  const timedOut = await tools.body_act.execute(
    { type: 'eat', description: '吃了一碗蛋炒饭' },
    makeAgentExec({ sessionId: 's1', callId: 'timeout-eat' }),
  );
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.statusCode, 504);

  const checkpointAfterFailures = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(checkpointAfterFailures.pendingActionIds.length, 1);
});

test('body_act fails cleanly with 503 when ctx.llm or model route is unavailable without fabricating values', async (t) => {
  const { statePath, tools: noLlmTools } = await startBodyEnv(t, { llm: null });
  const missingLlm = await noLlmTools.body_act.execute(
    { type: 'eat', description: '吃了一口面包' },
    makeAgentExec({ callId: 'no-llm' }),
  );
  assert.equal(missingLlm.ok, false);
  assert.equal(missingLlm.statusCode, 503);
  assert.match(missingLlm.receipt.error, /ctx\.llm/);
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);

  const { tools: noRouteTools } = await startBodyEnv(t, {
    llm: {
      stream() {
        throw new Error('should not stream without route');
      },
    },
  });
  const missingRoute = await noRouteTools.body_act.execute(
    { type: 'drink', description: '喝了一口茶' },
    { agent: { session: { id: 'no-route-session' } }, callId: 'no-route', signal: new AbortController().signal },
  );
  assert.equal(missingRoute.ok, false);
  assert.equal(missingRoute.statusCode, 503);
  assert.match(missingRoute.receipt.error, /route/i);
});

test('apply(ctx) wires translator using agentDefaultModel fallback and stores history in body home logs/', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-index-translator-'));
  const home = join(dir, 'dsh-home');
  const modulesDir = join(dir, 'modules');
  mkdirSync(modulesDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(modulesDir, 'counter.mjs'), counterSource());
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));

  const agents = new Map([
    ['live-session', { async inject() {}, async followup() {} }],
  ]);
  const seenStreams = [];
  const llm = {
    stream(options) {
      seenStreams.push(options);
      return toolCallStream({
        actions: [{ type: 'eat', volumeMl: 180, energyKcal: 210, carbohydrateG: 42, mealKind: 'solid' }],
      });
    },
  };
  const agentDefaultModel = {
    currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
  };

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  const { ctx, registeredTools, disposeAll } = makeMockCtx({
    llm,
    agentDefaultModel,
    agentsMap: agents,
    home,
  });
  t.after(async () => {
    await disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(ctx, { manifestPath, port: 0 });
  await registeredTools.get('body_bind').execute(
    { action: 'bind' },
    { agent: { session: { id: 'live-session' } } },
  );

  const actResult = await registeredTools.get('body_act').execute(
    { type: 'eat', description: '吃了一碗红烧排骨盖饭' },
    { agent: { session: { id: 'live-session' } }, callId: 'meal-1', signal: new AbortController().signal },
  );
  assert.equal(actResult.ok, true);
  assert.equal(actResult.statusCode, 202);
  assert.equal(seenStreams.length, 1);
  assert.equal(seenStreams[0].provider, 'deepseek');
  assert.equal(seenStreams[0].model, 'deepseek-chat');

  const logPath = join(home, 'dsh-body', 'logs', 'by-state', 'body-state.json', 'action-translations.json');
  assert.equal(existsSync(logPath), true);
  const logDoc = JSON.parse(readFileSync(logPath, 'utf8'));
  assert.equal(logDoc.byType.eat.length, 1);
  assert.equal(logDoc.byType.eat[0].description, '吃了一碗红烧排骨盖饭');
});

test('body_act returns digit-free tasteFeedback on intake without storing it, drops digit-bearing tasteFeedback, and translates lactation actions when nsfw is enabled', async (t) => {
  let callIndex = 0;
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      callIndex += 1;
      if (callIndex === 1) {
        return toolCallStream({
          actions: [{ type: 'drink', volumeMl: 220, energyKcal: 85, carbohydrateG: 20 }],
          tasteFeedback: '冰凉清爽，气泡感很足，甜中带一点微酸。',
        }, { callId: 'tc-taste-1' });
      }
      if (callIndex === 2) {
        return toolCallStream({
          actions: [{ type: 'eat', volumeMl: 180, energyKcal: 260, mealKind: 'solid' }],
          tasteFeedback: '味道咸香，约3分熟，带一点胡椒辣味。',
        }, { callId: 'tc-taste-digits' });
      }
      if (callIndex === 3) {
        return toolCallStream({
          actions: [{ type: 'exercise', intensity: 0.4, durationMin: 15 }],
          tasteFeedback: '不应该出现在运动上',
        }, { callId: 'tc-non-intake' });
      }
      return toolCallStream({
        actions: [{ type: 'breastfeed', durationMin: 10, bilateral: true }],
        tasteFeedback: '不应该出现在哺乳上',
      }, { callId: 'tc-breastfeed' });
    },
  };

  const { dir, statePath, tools } = await startBodyEnv(t, {
    manifestPath: join(root, 'body-modules.female.json'),
    llm,
    defaultNsfw: true,
  });

  const drinkRes = await tools.body_act.execute(
    { type: 'drink', description: '喝了大半杯冰镇柠檬汽水' },
    makeAgentExec({ sessionId: 'taste-sess', callId: 'drink-taste' }),
  );
  assert.equal(drinkRes.ok, true);
  assert.equal(drinkRes.tasteFeedback, '冰凉清爽，气泡感很足，甜中带一点微酸。');
  assert.equal(Object.hasOwn(drinkRes.receipt, 'tasteFeedback'), false);

  const replayDrink = await tools.body_act.execute(
    { type: 'drink', description: '喝了大半杯冰镇柠檬汽水' },
    makeAgentExec({ sessionId: 'taste-sess', callId: 'drink-taste' }),
  );
  assert.equal(replayDrink.tasteFeedback, '冰凉清爽，气泡感很足，甜中带一点微酸。');

  const checkpointAfterDrink = JSON.parse(readFileSync(statePath, 'utf8'));
  const queuedDrink = checkpointAfterDrink.actions[drinkRes.receipt.id];
  assert.equal(Object.hasOwn(queuedDrink.action, 'tasteFeedback'), false);

  const historyDoc = JSON.parse(readFileSync(join(dir, 'logs', 'by-state', 'body-state.json', 'action-translations.json'), 'utf8'));
  assert.equal(Object.hasOwn(historyDoc.byType.drink[0], 'tasteFeedback'), false);

  const digitDropped = await tools.body_act.execute(
    { type: 'eat', description: '吃了一块黑椒牛排' },
    makeAgentExec({ sessionId: 'taste-sess', callId: 'eat-digit' }),
  );
  assert.equal(digitDropped.ok, true);
  assert.equal(Object.hasOwn(digitDropped, 'tasteFeedback'), false);

  const exerciseRes = await tools.body_act.execute(
    { type: 'exercise', description: '散了一会步' },
    makeAgentExec({ sessionId: 'taste-sess', callId: 'walk-1' }),
  );
  assert.equal(exerciseRes.ok, true);
  assert.equal(Object.hasOwn(exerciseRes, 'tasteFeedback'), false);

  const lactRes = await tools.body_act.execute(
    { type: 'breastfeed', description: '双侧亲喂了十分钟左右' },
    makeAgentExec({ sessionId: 'taste-sess', callId: 'feed-1' }),
  );
  assert.equal(lactRes.ok, true);
  assert.equal(lactRes.statusCode, 202);
  assert.equal(Object.hasOwn(lactRes, 'tasteFeedback'), false);
  const enumTypes = calls[3].tools[0].parameters.properties.actions.items.properties.type.enum;
  assert.equal(enumTypes.includes('express_milk'), true);
  assert.equal(enumTypes.includes('breastfeed'), true);
});

test('body_act exposes sex.exertion in translator schema/prompt and supports orgasm.continueStimulation', {
  skip: nsfwPackPresent() ? false : 'requires the dsh-body-nsfw pack (sexual-response organ not mounted)',
}, async (t) => {
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      return toolCallStream({
        actions: [{ type: 'sex', intensity: 0.35, exertion: 0.05, durationMin: 12 }],
      }, { callId: 'tc-sex-exertion' });
    },
  };

  const { gateway, tools } = await startBodyEnv(t, {
    manifestPath: join(root, 'body-modules.female.json'),
    llm,
    defaultNsfw: true,
  });

  const translated = await tools.body_act.execute(
    { type: 'sex', description: '躺着轻柔地自己抚摸十来分钟' },
    makeAgentExec({ sessionId: 'sex-sess', callId: 'sex-solo' }),
  );
  assert.equal(translated.ok, true);
  assert.equal(translated.statusCode, 202);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].system.includes('exertion'));
  assert.ok(Object.hasOwn(calls[0].tools[0].parameters.properties.actions.items.properties, 'exertion'));

  await gateway.tick();
  const stateAfterSex = gateway.getState().parts;
  assert.equal(stateAfterSex.sexualResponse.sexIntensity, 0.35);
  assert.equal(stateAfterSex.physicalActivity.intensity, 0.05);

  const orgasmToolSchema = tools.body_act.parameters;
  assert.ok(Object.hasOwn(orgasmToolSchema.properties, 'continueStimulation'));
  const badOrgasm = await tools.body_act.execute(
    { type: 'orgasm', continueStimulation: 'yes' },
    makeAgentExec({ sessionId: 'sex-sess', callId: 'bad-orgasm' }),
  );
  assert.equal(badOrgasm.ok, false);
  assert.equal(badOrgasm.statusCode, 400);
});

test('body_act exposes exerciseKind in translator schema/prompt, carries explicit overrides, and rejects invalid kinds before translation', async (t) => {
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      return toolCallStream({
        actions: [{ type: 'exercise', intensity: 0.45, durationMin: 25 }],
      }, { callId: 'tc-exercise-kind' });
    },
  };

  const { gateway, statePath, tools } = await startBodyEnv(t, { llm });
  const schema = tools.body_act.parameters.properties;
  assert.deepEqual(schema.exerciseKind.enum, ['aerobic', 'resistance', 'mixed', 'unspecified']);

  const translated = await tools.body_act.execute(
    { type: 'exercise', description: '骑车慢骑了二十多分钟', exerciseKind: 'aerobic' },
    makeAgentExec({ sessionId: 'exercise-kind-sess', callId: 'exercise-kind-translate' }),
  );
  assert.equal(translated.ok, true);
  assert.equal(translated.statusCode, 202);
  assert.equal(calls.length, 1);
  const translatorSchema = calls[0].tools[0].parameters.properties.actions.items.properties;
  assert.deepEqual(translatorSchema.exerciseKind.enum, ['aerobic', 'resistance', 'mixed', 'unspecified']);
  assert.match(calls[0].system, /exerciseKind/);
  assert.match(calls[0].messages[0].content[0].text, /exerciseKind.*aerobic|aerobic.*exerciseKind/);

  const queued = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(queued.actions[translated.receipt.id].action.exerciseKind, 'aerobic');
  await gateway.tick();
  assert.equal(gateway.getState().parts.physicalActivity.activityKind, 'aerobic');

  const invalid = await tools.body_act.execute(
    { type: 'exercise', description: '练了一会儿器械', exerciseKind: 'strength' },
    makeAgentExec({ sessionId: 'exercise-kind-sess', callId: 'exercise-kind-invalid' }),
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.receipt.error, /exerciseKind must be one of/);
  assert.equal(calls.length, 1, 'invalid explicit exerciseKind stops before calling the LLM');
});

test('catalog hits bypass ctx.llm, misses preserve LLM translation with provenance tags, and missing LLM still fails explicitly', async (t) => {
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      return toolCallStream({
        actions: [{ type: 'eat', volumeMl: 320, energyKcal: 480, carbohydrateG: 62, mealKind: 'mixed', durationMin: 15 }],
      }, { callId: 'tc-noodle-miss' });
    },
  };

  const { statePath, tools } = await startBodyEnv(t, { llm });

  // 1. Deterministic catalog hit via description & drink substitution bypasses LLM completely.
  const hitMeal = await tools.body_act.execute(
    { type: 'eat', description: '半份普通奶早餐，饮品换成黑咖啡' },
    makeAgentExec({ sessionId: 'sess-cat', callId: 'cat-hit-1' }),
  );
  assert.equal(hitMeal.ok, true);
  assert.equal(hitMeal.statusCode, 202);
  assert.equal(calls.length, 0);

  const hitDrink = await tools.body_act.execute(
    { type: 'drink', description: '白水' },
    makeAgentExec({ sessionId: 'sess-cat', callId: 'cat-hit-2' }),
  );
  assert.equal(hitDrink.ok, true);
  assert.equal(hitDrink.statusCode, 202);
  assert.equal(calls.length, 0);

  for (const [type, description, callId] of [
    ['eat', '吃二两面', 'cat-hiy-noodle'],
    ['eat', '一碗米饭', 'cat-hiy-rice'],
    ['drink', '一杯牛奶', 'cat-hiy-milk'],
    ['eat', '一碗米饭配一杯牛奶', 'cat-hiy-combo'],
  ]) {
    const hiyHit = await tools.body_act.execute(
      { type, description },
      makeAgentExec({ sessionId: 'sess-cat', callId }),
    );
    assert.equal(hiyHit.ok, true, description);
    assert.equal(hiyHit.statusCode, 202, description);
    assert.equal(calls.length, 0, `${description} must bypass ctx.llm`);
  }

  // Partial combo containing an unlisted dish must fall back to ctx.llm instead of dropping it
  const partialCombo = await tools.body_act.execute(
    { type: 'eat', description: '一碗米饭配红烧肉' },
    makeAgentExec({ sessionId: 'sess-cat', callId: 'cat-hiy-miss-combo' }),
  );
  assert.equal(partialCombo.ok, true);
  assert.equal(calls.length, 1);
  calls.length = 0;

  // Explicit unknown presetId fails explicitly (404) without calling LLM.
  const badPreset = await tools.body_act.execute(
    { type: 'eat', presetId: 'nonexistent_breakfast' },
    makeAgentExec({ sessionId: 'sess-cat', callId: 'cat-bad-preset' }),
  );
  assert.equal(badPreset.ok, false);
  assert.equal(badPreset.statusCode, 404);
  assert.equal(calls.length, 0);

  // 2. Unmatched description misses catalog and preserves existing LLM translation path.
  const missRes = await tools.body_act.execute(
    { type: 'eat', description: '吃了一碗红烧牛肉面', carbohydrateG: 62 },
    makeAgentExec({ sessionId: 'sess-cat', callId: 'cat-miss-llm' }),
  );
  assert.equal(missRes.ok, true);
  assert.equal(missRes.statusCode, 202);
  assert.equal(calls.length, 1);

  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  const llmAction = saved.actions[missRes.receipt.id].action;
  assert.equal(llmAction.recordedNutrition.source, 'llm');
  assert.equal(llmAction.recordedNutrition.fields.carbohydrateG.status, 'known');
  assert.equal(llmAction.recordedNutrition.fields.energyKcal.status, 'estimated');
  assert.equal(llmAction.recordedNutrition.fields.fatG.status, 'unknown');
  assert.equal(llmAction.recordedNutrition.fields.fatG.value, null);
  assert.equal(llmAction.recordedNutrition.fields.lactoseG.status, 'unknown');
  assert.equal(llmAction.recordedNutrition.fields.lactoseG.value, null);
  assert.equal(llmAction.recordedNutrition.fields.caffeineMg.status, 'unknown');
  assert.equal(llmAction.recordedNutrition.fields.caffeineMg.value, null);

  // 3. Without ctx.llm, catalog hits still succeed while misses fail explicitly with 503 (never fabricating values).
  const noLlmEnv = await startBodyEnv(t, { llm: null });
  const offlineHit = await noLlmEnv.tools.body_act.execute(
    { type: 'eat', description: '无乳糖奶早餐' },
    makeAgentExec({ sessionId: 'sess-nollm', callId: 'offline-hit' }),
  );
  assert.equal(offlineHit.ok, true);
  assert.equal(offlineHit.statusCode, 202);

  const offlineMiss = await noLlmEnv.tools.body_act.execute(
    { type: 'eat', description: '吃了一碗红烧牛肉面' },
    makeAgentExec({ sessionId: 'sess-nollm', callId: 'offline-miss' }),
  );
  assert.equal(offlineMiss.ok, false);
  assert.equal(offlineMiss.statusCode, 503);
});
