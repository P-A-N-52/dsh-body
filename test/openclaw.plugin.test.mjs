import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOpenClawBodyPlugin, createOpenClawActionTranslator, extractJsonObject } from '../openclaw/index.js';
import { startGateway } from '../gateway.js';
import { resolveBodyLogDir } from '../gateway/logs.js';

function createTempDir(prefix = 'dsh-body-openclaw-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createFakeOpenClawApi({
  pluginConfig = {},
  registrationMode = 'full',
  stateDir,
  llmComplete,
  systemEvents = [],
  sessionEvents = [],
} = {}) {
  const toolRegistrations = [];
  const hooks = new Map();
  const services = [];

  const api = {
    id: 'dsh-body',
    name: 'DSH Virtual Body',
    registrationMode,
    pluginConfig,
    logger: {
      info() {},
      warn() {},
      error() {},
    },
    resolvePath: (p) => p,
    runtime: {
      state: {
        resolveStateDir: () => stateDir,
      },
      llm: {
        complete: llmComplete,
      },
      system: {
        enqueueSystemEvent(text, options) {
          systemEvents.push({ text, options });
          return true;
        },
        enqueueSessionEvent(text, options) {
          sessionEvents.push({ text, options });
          return {
            id: `evt-${sessionEvents.length}`,
            cancel: () => false,
            accepted: Promise.resolve({ ok: true }),
            settled: Promise.resolve({ ok: true }),
          };
        },
      },
    },
    registerTool(factory, opts) {
      toolRegistrations.push({ factory, opts });
    },
    on(hookName, handler) {
      if (!hooks.has(hookName)) hooks.set(hookName, []);
      hooks.get(hookName).push(handler);
    },
    registerService(service) {
      services.push(service);
    },
  };

  return {
    api,
    toolRegistrations,
    hooks,
    services,
    getTools(ctx = {}) {
      const list = [];
      for (const reg of toolRegistrations) {
        const created = typeof reg.factory === 'function' ? reg.factory(ctx) : reg.factory;
        if (Array.isArray(created)) list.push(...created);
        else if (created) list.push(created);
      }
      return Object.fromEntries(list.map((tool) => [tool.name, tool]));
    },
    async emit(hookName, event, ctx) {
      const handlers = hooks.get(hookName) ?? [];
      let last;
      for (const handler of handlers) {
        last = await handler(event, ctx);
      }
      return last;
    },
  };
}

test('openclaw manifest and package.json declare openclaw extension cleanly', () => {
  const manifest = JSON.parse(readFileSync(new URL('../openclaw.plugin.json', import.meta.url), 'utf8'));
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.id, 'dsh-body');
  assert.equal(manifest.activation?.onStartup, true);
  assert.deepEqual(manifest.contracts?.tools, ['body_act', 'body_state', 'body_bind']);
  assert.deepEqual(pkg.openclaw?.extensions, ['./openclaw/index.js']);
  assert.ok(pkg.files.includes('openclaw/'));
  assert.ok(pkg.files.includes('openclaw.plugin.json'));
});

test('extractJsonObject parses plain JSON, fenced JSON, and rejects invalid output', () => {
  assert.deepEqual(extractJsonObject('{"actions":[{"type":"drink","volumeMl":120}]}'), {
    value: { actions: [{ type: 'drink', volumeMl: 120 }] },
  });
  assert.deepEqual(
    extractJsonObject('```json\n{"actions":[{"type":"drink","volumeMl":150}],"tasteFeedback":"清爽温润"}\n```'),
    { value: { actions: [{ type: 'drink', volumeMl: 150 }], tasteFeedback: '清爽温润' } },
  );
  assert.ok(extractJsonObject('not json').error);
});

test('tool-discovery registrationMode registers tools without services or hooks', () => {
  const dir = createTempDir();
  try {
    const harness = createFakeOpenClawApi({ registrationMode: 'tool-discovery', stateDir: dir });
    const plugin = createOpenClawBodyPlugin({ autoTick: false });
    plugin.register(harness.api);

    assert.equal(harness.services.length, 0);
    assert.equal(harness.hooks.size, 0);
    const tools = harness.getTools({ sessionKey: 'agent:main:main' });
    assert.deepEqual(Object.keys(tools).sort(), ['body_act', 'body_bind', 'body_state']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OpenClaw plugin integrates real gateway: autoBind, tools, translator, prompt build, and sleep guards', async () => {
  const dir = createTempDir();
  const statePath = join(dir, 'body-state.json');
  const llmCalls = [];
  let gatewayRef = null;

  const harness = createFakeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      nsfwLactation: false,
      nsfwSexual: false,
      notificationIntervalMs: 5000,
    },
    async llmComplete(params) {
      llmCalls.push(params);
      if (llmCalls.length === 1) {
        // 首次故意返回缺字段，验证自动重试
        return { text: '{"actions":[{"type":"drink"}]}' };
      }
      return {
        text: '```json\n{"actions":[{"type":"drink","volumeMl":180,"energyKcal":0,"durationMin":1}],"tasteFeedback":"温水顺喉，润口清爽"}\n```',
      };
    },
  });

  const plugin = createOpenClawBodyPlugin({
    autoTick: false,
    startGatewayImpl(opts) {
      gatewayRef = startGateway(opts);
      return gatewayRef;
    },
  });

  plugin.register(harness.api);
  assert.equal(harness.services.length, 1);

  try {
    await harness.services[0].start();
    assert.ok(gatewayRef);
    assert.equal(gatewayRef.getBoundSessionId(), 'agent:main:main');
    assert.equal(gatewayRef.getHealth().host.platform, 'openclaw');

    // 1. 工具调用：body_state 返回纯定性感受
    const tools = harness.getTools({ sessionKey: 'agent:main:main', agentId: 'main' });
    assert.ok(Array.isArray(tools.body_act.parameters.properties.type.enum));
    assert.ok(tools.body_act.parameters.properties.type.enum.includes('drink'));

    const stateRes = await tools.body_state.execute('call-state-1', { focus: 'all' });
    assert.equal(stateRes.details.status, 'active');
    assert.ok(typeof stateRes.details.summary === 'string' && stateRes.details.summary.length > 0);
    assert.doesNotMatch(stateRes.details.summary, /\d/);

    // 2. before_prompt_build 默认模式把认知准则与动态体感合并进 prependContext，不改 systemPrompt
    const promptRes = await harness.emit('before_prompt_build', {
      prompt: '你好',
      currentUserMessage: '你好',
      currentUserMessageId: 'msg-1',
      messages: [],
    }, { sessionKey: 'agent:main:main', agentId: 'main' });
    assert.equal(promptRes.systemPrompt, undefined);
    assert.ok(promptRes.prependContext.includes('身体认知与纯感觉交互准则'));
    assert.ok(promptRes.prependContext.includes('[身体背景感受]'));

    // 3. body_act 自然语言翻译官（走 runtime.llm.complete，含校验重试与味觉反馈）
    const actRes = await tools.body_act.execute('call-drink-1', {
      type: 'drink',
      description: '喝了一小杯温水',
    });
    assert.equal(actRes.details.ok, true);
    assert.equal(actRes.details.statusCode, 202);
    assert.equal(actRes.details.tasteFeedback, '温水顺喉，润口清爽');
    assert.equal(llmCalls.length, 2);
    assert.equal(llmCalls[0].agentId, undefined); // 不覆盖 OpenClaw 绑定目标 agent，避免权限拒绝
    assert.equal(llmCalls[0].model, undefined); // 默认复用主模型
    assert.equal(llmCalls[0].reasoning, 'off');

    // 4. 睡眠防梦游 Hook：先让身体入睡并 tick 一轮进入睡眠态
    const sleepRes = await tools.body_act.execute('call-sleep-1', { type: 'sleep' });
    assert.equal(sleepRes.details.ok, true);
    await gatewayRef.tick();
    assert.equal(gatewayRef.getState().parts.sleep.sleeping, true);

    for (const op of ['inspect', 'look', 'touch', 'smell', 'self_touch']) {
      await harness.emit('before_tool_call', {
        toolName: 'body_act', params: { type: 'wardrobe', op, instanceId: 'shirt' },
      }, { sessionKey: 'agent:main:main' });
    }
    // 4a. 睡眠中调用豁免工具 body_state 不触发 wake_up
    await harness.emit('before_tool_call', {
      toolName: 'body_state',
      params: {},
    }, { sessionKey: 'agent:main:main' });
    await gatewayRef.tick();
    assert.equal(gatewayRef.getState().parts.sleep.sleeping, true);

    // 4b. 睡眠中调用非豁免工具触发 wake_up(reason: 'action')
    await harness.emit('before_tool_call', {
      toolName: 'read_file',
      params: { path: 'a.txt' },
    }, { sessionKey: 'agent:main:main' });
    await gatewayRef.tick();
    assert.equal(gatewayRef.getState().parts.sleep.sleeping, false);

    // 4c. 再次入睡，AI 输出文本时触发 wake_up(reason: 'speech')
    await tools.body_act.execute('call-sleep-2', { type: 'sleep' });
    await gatewayRef.tick();
    assert.equal(gatewayRef.getState().parts.sleep.sleeping, true);

    await harness.emit('llm_output', {
      assistantTexts: ['嗯，我醒着呢'],
    }, { sessionKey: 'agent:main:main' });
    await gatewayRef.tick();
    assert.equal(gatewayRef.getState().parts.sleep.sleeping, false);
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OpenClaw notification pump routes context to enqueueSystemEvent and wake to enqueueSessionEvent', async () => {
  const dir = createTempDir();
  const statePath = join(dir, 'body-state.json');
  const scriptPath = join(dir, 'notify-organ.mjs');
  const manifestPath = join(dir, 'manifest.json');

  writeFileSync(scriptPath, `
export const id = 'notifyProbe';
export const actionTypes = ['trigger_ctx', 'trigger_wake'];
export const initialState = Object.freeze({ count: 0 });
export const fields = { count: { unit: '1', mode: 'absolute' } };
export function heartbeat(io) {
  let count = io.read('notifyProbe').count;
  for (const action of io.actions) {
    if (action.type === 'trigger_ctx') {
      count += 1;
      io.notify({ mode: 'context', sessionId: action.sessionId, text: '胃里微微发空' });
    }
    if (action.type === 'trigger_wake') {
      count += 1;
      io.notify({ mode: 'wake', sessionId: action.sessionId, text: '尿意明显，需要去洗手间' });
    }
  }
  io.write({ count });
}
`, 'utf8');
  writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    scripts: ['./notify-organ.mjs'],
  }), 'utf8');

  const systemEvents = [];
  const sessionEvents = [];
  let gatewayRef = null;

  const harness = createFakeOpenClawApi({
    stateDir: dir,
    systemEvents,
    sessionEvents,
    pluginConfig: {
      statePath,
      manifestPath,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      notificationIntervalMs: 100,
    },
  });

  const plugin = createOpenClawBodyPlugin({
    autoTick: false,
    startGatewayImpl(opts) {
      gatewayRef = startGateway(opts);
      return gatewayRef;
    },
  });

  plugin.register(harness.api);

  try {
    await harness.services[0].start();
    const tools = harness.getTools({ sessionKey: 'agent:main:main', agentId: 'main' });

    const r1 = await tools.body_act.execute('c1', { type: 'trigger_ctx' });
    const r2 = await tools.body_act.execute('c2', { type: 'trigger_wake' });
    assert.equal(r1.details.ok, true);
    assert.equal(r2.details.ok, true);
    await gatewayRef.tick();

    // 等轮询泵投递完成
    const deadline = Date.now() + 2000;
    while ((systemEvents.length < 1 || sessionEvents.length < 1) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    assert.equal(systemEvents.length, 1);
    assert.ok(systemEvents[0].text.includes('[身体通知 / body-notify]'));
    assert.ok(systemEvents[0].text.includes('胃里微微发空'));
    assert.equal(systemEvents[0].options.sessionKey, 'agent:main:main');
    assert.equal(systemEvents[0].options.agentId, 'main');

    assert.equal(sessionEvents.length, 1);
    assert.ok(sessionEvents[0].text.includes('[身体通知 / body-notify]'));
    assert.ok(sessionEvents[0].text.includes('尿意明显'));
    assert.equal(sessionEvents[0].options.sessionKey, 'agent:main:main');
    assert.equal(sessionEvents[0].options.agentId, 'main');

    // 确认通知均已被 ack
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(gatewayRef.getNotifications().length, 0);
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('promptInjectionMode systemContext splits cognition into appendSystemContext and keeps feelings in prependContext', async () => {
  const dir = createTempDir();
  const statePath = join(dir, 'body-state.json');
  let gatewayRef = null;

  const harness = createFakeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      promptInjectionMode: 'systemContext',
      notificationIntervalMs: 5000,
    },
  });

  const plugin = createOpenClawBodyPlugin({
    autoTick: false,
    startGatewayImpl(opts) {
      gatewayRef = startGateway(opts);
      return gatewayRef;
    },
  });
  plugin.register(harness.api);

  try {
    await harness.services[0].start();
    assert.equal(gatewayRef.getBoundSessionId(), 'agent:main:main');

    const promptRes = await harness.emit('before_prompt_build', {
      prompt: '你好',
      currentUserMessage: '你好',
      currentUserMessageId: 'sys-msg-1',
      messages: [],
    }, { sessionKey: 'agent:main:main', agentId: 'main' });

    // systemContext 分支：认知准则走 appendSystemContext，动态体感留在 prependContext，互不合并。
    // 注意准则文本自身就提及 [身体背景感受] 字样，这里按首行标题区分两块内容，不按子串否定。
    assert.equal(promptRes.systemPrompt, undefined);
    assert.equal(typeof promptRes.appendSystemContext, 'string');
    assert.ok(promptRes.appendSystemContext.startsWith('【身体认知与纯感觉交互准则】'));
    assert.match(promptRes.appendSystemContext, /focus "metabolism"/);
    assert.match(promptRes.appendSystemContext, /focus "temperature"/);
    assert.match(promptRes.appendSystemContext, /系统不会自动穿衣、调温、进食或执行动作/);
    assert.equal(typeof promptRes.prependContext, 'string');
    assert.ok(promptRes.prependContext.includes('[身体背景感受]'));
    assert.ok(!promptRes.prependContext.includes('【身体认知与纯感觉交互准则】'));
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown promptInjectionMode values silently fall back to merged prependContext', async () => {
  const dir = createTempDir();
  try {
    // 'system-prompt-owner' 不是合法值（字面值不匹配 systemContext），静默回落到默认 prependContext
    const harness = createFakeOpenClawApi({
      stateDir: dir,
      pluginConfig: { promptInjectionMode: 'system-prompt-owner' },
    });
    const plugin = createOpenClawBodyPlugin({ autoTick: false });
    plugin.register(harness.api);

    const promptRes = await harness.emit('before_prompt_build', {
      prompt: '你好',
      currentUserMessage: '你好',
      currentUserMessageId: 'fb-msg-1',
      messages: [],
    }, { sessionKey: 'agent:main:main', agentId: 'main' });

    assert.equal(promptRes.appendSystemContext, undefined);
    assert.ok(promptRes.prependContext.includes('身体认知与纯感觉交互准则'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OpenClaw plugin stays silent after a fatal halt during startup catch-up', async () => {
  const dir = createTempDir();
  const statePath = join(dir, 'body-state.json');
  const scriptPath = join(dir, 'sleep-fatal-stub.mjs');
  const manifestPath = join(dir, 'manifest.json');

  // 同 dsh.index 测试：每轮对 absolute 字段 io.add，启动补算第一轮即 fatal。
  writeFileSync(scriptPath, `
export const id = 'sleep';
export const actionTypes = ['sleep', 'wake_up'];
export const initialState = { sleeping: false, sleepStage: 'awake', sleepInertiaMm: 0, wakeEvent: 'none' };
export const fields = {
  sleeping: { unit: '1', mode: 'absolute' },
  sleepStage: { unit: '1', mode: 'absolute' },
  sleepInertiaMm: { unit: 'mm', mode: 'absolute' },
  wakeEvent: { unit: '1', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read('sleep') ?? initialState;
  io.write({ ...prev, sleeping: prev.sleeping === true });
  io.add('sleep', 'sleeping', 1);
}
`, 'utf8');
  writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    scripts: ['./sleep-fatal-stub.mjs'],
    catchUpMinutes: 5,
  }), 'utf8');
  writeFileSync(statePath, JSON.stringify({
    schemaVersion: 2,
    wallTimeMs: Date.now() - 10 * 60 * 1000,
    snapshot: {
      simulatedSeconds: 0,
      parts: {
        sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' },
      },
    },
    pendingActionIds: [],
    actions: {},
    activeBatch: null,
    lastEffectiveAt: 0,
    notifications: [],
    startup: null,
    boundSessionId: 'agent:main:main',
  }), 'utf8');

  let gatewayRef = null;
  const harness = createFakeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      manifestPath,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      notificationIntervalMs: 5000,
    },
  });

  const plugin = createOpenClawBodyPlugin({
    autoTick: false,
    startGatewayImpl(opts) {
      gatewayRef = startGateway(opts);
      return gatewayRef;
    },
  });

  plugin.register(harness.api);

  try {
    await harness.services[0].start();
    // 诊断仍可用：fatal 停机记录完整暴露在 /health。
    const health = gatewayRef.getHealth();
    assert.equal(health.status, 'fatal');
    assert.ok(health.fatal);

    // 停机后 before_prompt_build 只保留认知准则，不再注入实时体感或睡眠行为规则。
    const promptRes = await harness.emit('before_prompt_build', {
      prompt: '你好',
      currentUserMessage: '你好',
      currentUserMessageId: 'fatal-msg-1',
      messages: [],
    }, { sessionKey: 'agent:main:main', agentId: 'main' });
    assert.equal(typeof promptRes.prependContext, 'string');
    assert.ok(promptRes.prependContext.includes('身体认知与纯感觉交互准则'));
    // 体感注入是独立的行首文本块；认知准则句中对该词的字面提及不算注入。
    assert.ok(!/^\[身体背景感受\]/m.test(promptRes.prependContext));
    assert.ok(!promptRes.prependContext.includes('[睡眠状态行为规则]'));

    // 非豁免工具与发言不再试图唤醒停机身体：直接监视 submitAction 调用面，
    // fatal 下 /actions 本就 503，查队列不足以证明「从未尝试」。
    const submitCalls = [];
    const originalSubmit = gatewayRef.submitAction.bind(gatewayRef);
    gatewayRef.submitAction = (payload) => {
      submitCalls.push(payload);
      return originalSubmit(payload);
    };
    await harness.emit('before_tool_call', {
      toolName: 'read_file',
      params: { path: 'a.txt' },
    }, { sessionKey: 'agent:main:main' });
    await harness.emit('llm_output', {
      assistantTexts: '嗯',
    }, { sessionKey: 'agent:main:main' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(submitCalls.length, 0, 'no wake_up submission must even be attempted after a fatal halt');
    const saved = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(saved.pendingActionIds.length, 0);
    assert.equal(Object.keys(saved.actions).length, 0);
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('default prompt mode separates dynamic feelings parts with blank lines as before the shared-rules extraction', async () => {
  const dir = createTempDir();
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    schemaVersion: 2,
    wallTimeMs: Date.now(),
    snapshot: {
      simulatedSeconds: 0,
      parts: {
        sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' },
      },
    },
    pendingActionIds: [],
    actions: {},
    activeBatch: null,
    lastEffectiveAt: 0,
    notifications: [],
    startup: null,
    boundSessionId: 'agent:main:main',
    nsfwSexual: true,
    nsfwLactation: true,
  }), 'utf8');

  const harness = createFakeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      notificationIntervalMs: 5000,
    },
  });

  const plugin = createOpenClawBodyPlugin({ autoTick: false });
  plugin.register(harness.api);

  try {
    await harness.services[0].start();

    const promptRes = await harness.emit('before_prompt_build', {
      prompt: '你好',
      currentUserMessage: '你好',
      currentUserMessageId: 'sep-msg-1',
      messages: [],
    }, { sessionKey: 'agent:main:main', agentId: 'main' });

    assert.equal(promptRes.systemPrompt, undefined);
    const ctx = promptRes.prependContext;
    assert.ok(ctx.includes('[身体背景感受]'));
    assert.ok(ctx.includes('[亲密能力]'));
    assert.ok(ctx.includes('[泌乳能力]'));
    assert.ok(ctx.includes('[睡眠状态行为规则]'));
    // 四个动态部分两两之间以空行分隔（\n\n），认知准则与体感首块之间也是空行；
    // 单换行仅出现在同一块内部的行与行之间。
    // 体感块以行首 [身体背景感受] 开始；认知准则文本内嵌提及该词，必须按行首定位。
    const feelingsIdx = ctx.indexOf('\n[身体背景感受]') + 1;
    const sexualIdx = ctx.indexOf('[亲密能力]');
    const lactationIdx = ctx.indexOf('[泌乳能力]');
    const sleepIdx = ctx.indexOf('[睡眠状态行为规则]');
    assert.ok(feelingsIdx !== -1 && sexualIdx !== -1 && lactationIdx !== -1 && sleepIdx !== -1);
    assert.ok(feelingsIdx < sexualIdx && sexualIdx < lactationIdx && lactationIdx < sleepIdx);
    assert.equal(ctx.slice(sexualIdx - 2, sexualIdx), '\n\n', 'feelings base → sexual notice');
    assert.equal(ctx.slice(lactationIdx - 2, lactationIdx), '\n\n', 'sexual notice → lactation notice');
    assert.equal(ctx.slice(sleepIdx - 2, sleepIdx), '\n\n', 'lactation notice → sleep notice');
    assert.equal(ctx.slice(feelingsIdx - 2, feelingsIdx), '\n\n', 'cognition prompt → feelings base');
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('systemContext prompt mode separates dynamic feelings parts with single newlines as before the extraction', async () => {
  const dir = createTempDir();
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    schemaVersion: 2,
    wallTimeMs: Date.now(),
    snapshot: {
      simulatedSeconds: 0,
      parts: {
        sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' },
      },
    },
    pendingActionIds: [],
    actions: {},
    activeBatch: null,
    lastEffectiveAt: 0,
    notifications: [],
    startup: null,
    boundSessionId: 'agent:main:main',
    nsfwSexual: true,
    nsfwLactation: true,
  }), 'utf8');

  const harness = createFakeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      promptInjectionMode: 'systemContext',
      notificationIntervalMs: 5000,
    },
  });

  const plugin = createOpenClawBodyPlugin({ autoTick: false });
  plugin.register(harness.api);

  try {
    await harness.services[0].start();

    const promptRes = await harness.emit('before_prompt_build', {
      prompt: '你好',
      currentUserMessage: '你好',
      currentUserMessageId: 'sep-msg-2',
      messages: [],
    }, { sessionKey: 'agent:main:main', agentId: 'main' });

    const ctx = promptRes.prependContext;
    const sexualIdx = ctx.indexOf('[亲密能力]');
    const lactationIdx = ctx.indexOf('[泌乳能力]');
    const sleepIdx = ctx.indexOf('[睡眠状态行为规则]');
    assert.ok(sexualIdx !== -1 && lactationIdx !== -1 && sleepIdx !== -1);
    // systemContext 模式下动态部分之间是单换行（\n），而非空行。
    assert.equal(ctx.slice(sexualIdx - 1, sexualIdx), '\n', 'feelings base → sexual notice');
    assert.notEqual(ctx.slice(sexualIdx - 2, sexualIdx), '\n\n', 'no blank line between parts');
    assert.equal(ctx.slice(lactationIdx - 1, lactationIdx), '\n', 'sexual → lactation notice');
    assert.notEqual(ctx.slice(lactationIdx - 2, lactationIdx), '\n\n');
    assert.equal(ctx.slice(sleepIdx - 1, sleepIdx), '\n', 'lactation → sleep notice');
    assert.notEqual(ctx.slice(sleepIdx - 2, sleepIdx), '\n\n');
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createOpenClawActionTranslator returns 503 when runtime.llm.complete is missing', async () => {
  const dir = createTempDir();
  try {
    const translator = createOpenClawActionTranslator({
      api: { runtime: {} },
      gateway: {},
      historyPath: join(dir, 'history.json'),
    });
    const res = await translator.translate({ type: 'drink', description: '喝口水' }, {});
    assert.equal(res.ok, false);
    assert.equal(res.statusCode, 503);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('OpenClaw multi-body handles tool discovery, unmapped sessions, and per-body translation history without throwing', async () => {
  const dir = createTempDir('dsh-body-openclaw-multi-');
  const rootStatePath = join(dir, 'body-state.json');
  const alphaDir = join(dir, 'bodies', 'alpha');
  const betaDir = join(dir, 'bodies', 'beta');
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  const alphaStatePath = join(alphaDir, 'body-state.json');
  const betaStatePath = join(betaDir, 'body-state.json');

  writeFileSync(join(dir, 'bodies.json'), JSON.stringify({
    bodies: {
      alpha: { statePath: alphaStatePath, port: 0 },
      beta: { statePath: betaStatePath, port: 0 },
    },
    sessions: {
      'agent:main:alpha': 'alpha',
      'agent:main:beta': 'beta',
    },
  }, null, 2), 'utf8');

  const llmCalls = [];
  const harness = createFakeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath: rootStatePath,
      port: 0,
      notificationIntervalMs: 5000,
    },
    async llmComplete(params) {
      llmCalls.push(params);
      return {
        text: JSON.stringify({
          actions: [{ type: 'drink', volumeMl: 150, energyKcal: 0, durationMin: 1 }],
          tasteFeedback: '微凉解渴',
        }),
      };
    },
  });

  const plugin = createOpenClawBodyPlugin({ autoTick: false });
  plugin.register(harness.api);

  try {
    await harness.services[0].start();

    // 1. 无 sessionKey 的工具发现与未映射会话均不应因门面 getStatePath() 无参抛错
    const discoveryTools = harness.getTools({});
    assert.deepEqual(Object.keys(discoveryTools).sort(), ['body_act', 'body_bind', 'body_state']);

    const unmappedTools = harness.getTools({ sessionKey: 'agent:main:unmapped', agentId: 'main' });
    assert.deepEqual(Object.keys(unmappedTools).sort(), ['body_act', 'body_bind', 'body_state']);
    const unmappedAct = await unmappedTools.body_act.execute('call-unmapped-1', {
      type: 'drink',
      description: '喝口水',
    });
    assert.equal(unmappedAct.details.ok, false);
    assert.equal(unmappedAct.details.statusCode, 403);
    assert.equal(llmCalls.length, 0);

    // 2. 两个已映射会话各自绑定并走翻译官，历史各自落入所属身体的日志目录
    const alphaTools = harness.getTools({ sessionKey: 'agent:main:alpha', agentId: 'main' });
    const betaTools = harness.getTools({ sessionKey: 'agent:main:beta', agentId: 'main' });
    assert.equal((await alphaTools.body_bind.execute('bind-a', { action: 'bind' })).details.ok, true);
    assert.equal((await betaTools.body_bind.execute('bind-b', { action: 'bind' })).details.ok, true);

    const alphaAct = await alphaTools.body_act.execute('call-alpha-1', {
      type: 'drink',
      description: '喝半杯冰水',
    });
    assert.equal(alphaAct.details.ok, true);
    assert.equal(alphaAct.details.statusCode, 202);

    const betaAct = await betaTools.body_act.execute('call-beta-1', {
      type: 'drink',
      description: '喝一杯温水',
    });
    assert.equal(betaAct.details.ok, true);
    assert.equal(betaAct.details.statusCode, 202);
    assert.equal(llmCalls.length, 2);

    const alphaHistoryPath = join(resolveBodyLogDir(alphaStatePath), 'action-translations.json');
    const betaHistoryPath = join(resolveBodyLogDir(betaStatePath), 'action-translations.json');
    assert.equal(existsSync(alphaHistoryPath), true, 'alpha translation history must exist');
    assert.equal(existsSync(betaHistoryPath), true, 'beta translation history must exist');

    const alphaHistory = JSON.parse(readFileSync(alphaHistoryPath, 'utf8'));
    const betaHistory = JSON.parse(readFileSync(betaHistoryPath, 'utf8'));
    assert.equal(alphaHistory.byType.drink.length, 1);
    assert.equal(alphaHistory.byType.drink[0].description, '喝半杯冰水');
    assert.equal(betaHistory.byType.drink.length, 1);
    assert.equal(betaHistory.byType.drink[0].description, '喝一杯温水');
  } finally {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
