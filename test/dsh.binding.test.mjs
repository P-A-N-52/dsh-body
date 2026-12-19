import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
import { checkpoint, until } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';

const PENDING_SHUTDOWNS_KEY = Symbol.for('dsh-body.pendingShutdowns');
const RUNTIME_PROBES_KEY = Symbol.for('dsh-body.runtimeProbes');

function quiet(t) {
  for (const method of ['log', 'warn', 'error']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Another test in the same process may already have mocked console.
    }
  }
}

function setupManifest(dir, { phrases = [] } = {}) {
  const modulesDir = join(dir, 'modules');
  mkdirSync(modulesDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const suffix = phrases.length
    ? `\nexport const sexualCuePhrases = ${JSON.stringify(phrases)};\n`
    : '';
  writeFileSync(
    join(modulesDir, 'counter.mjs'),
    counterSource({ actionTypes: ['eat', 'drink', 'sleep', 'wake_up'] }) + suffix,
  );
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));
  return manifestPath;
}

function makeSystemPromptMock() {
  const sections = new Map();
  const contexts = new Map();
  return {
    sections,
    contexts,
    service: {
      section(entry) {
        sections.set(entry.name, entry);
        return () => sections.delete(entry.name);
      },
      context(entry) {
        contexts.set(entry.name, entry);
        return () => contexts.delete(entry.name);
      },
    },
  };
}

function makeHost(home, {
  agents = new Map(),
  services = {},
  systemPrompt = null,
  connection = null,
} = {}) {
  const registeredTools = new Map();
  const disposers = [];
  const listeners = new Map();
  let rpcHandler = null;
  const getService = (name) => {
    if (name === 'profileContext') return { home };
    if (name === 'agents') return agents;
    if (name === 'systemPrompt' && systemPrompt) return systemPrompt;
    if (name === 'connection' && connection) return connection;
    if (Object.hasOwn(services, name)) return services[name];
    throw new Error(`Unknown service: ${name}`);
  };
  const ctx = {
    get: getService,
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') disposers.push(disposer);
      return disposer;
    },
    tools: {
      register(definition) {
        registeredTools.set(definition.name, definition);
        return () => registeredTools.delete(definition.name);
      },
    },
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => listeners.get(eventName)?.delete(handler);
    },
    inject(deps, callback) {
      if (deps.includes('connection')) {
        callback({
          get: getService,
          effect: ctx.effect,
        });
      }
    },
  };
  return {
    ctx,
    registeredTools,
    listeners,
    sections: systemPrompt?.sections ?? null,
    contexts: systemPrompt?.contexts ?? null,
    get rpcHandler() { return rpcHandler; },
    handlerCount(name) { return listeners.get(name)?.size ?? 0; },
    emit(name, ...args) {
      const results = [];
      for (const handler of [...(listeners.get(name) ?? [])]) {
        results.push(handler(...args));
      }
      return results;
    },
    async callRpc(endpoint, payload = {}) {
      assert.equal(typeof rpcHandler, 'function', `RPC handler for ${endpoint}`);
      return rpcHandler(endpoint, payload, null, { principal: { kind: 'owner' } });
    },
    async callAssemble(context, accepted) {
      let current = accepted;
      for (const handler of [...(listeners.get('system-prompt/assemble') ?? [])]) {
        current = await handler({}, context, async () => current);
      }
      return current;
    },
    async callPreStep(payload) {
      let nextCalls = 0;
      for (const handler of [...(listeners.get('agent/pre-step') ?? [])]) {
        await handler(payload, async () => {
          nextCalls += 1;
          return { kind: 'allow' };
        });
      }
      return nextCalls;
    },
    async callPreExecute(exec) {
      let nextCalls = 0;
      for (const handler of [...(listeners.get('tools/pre-execute') ?? [])]) {
        await handler(exec, async () => {
          nextCalls += 1;
          return { kind: 'allow' };
        });
      }
      return nextCalls;
    },
    async disposeAll() {
      for (const handler of [...(listeners.get('dispose') ?? [])]) handler();
      for (const disposer of [...disposers].reverse()) await disposer?.();
    },
    connectRpc() {
      connection = {
        rpc: {
          handle(path, handler) {
            assert.equal(path, '/dsh-body');
            rpcHandler = handler;
            return () => {
              if (rpcHandler === handler) rpcHandler = null;
            };
          },
        },
      };
      ctx.get = (name) => {
        if (name === 'connection' && connection) return connection;
        return getService(name);
      };
    },
  };
}

function readState(statePath) {
  return JSON.parse(readFileSync(statePath, 'utf8'));
}

function writeSeed(statePath, value) {
  mkdirSync(join(statePath, '..'), { recursive: true });
  writeFileSync(statePath, JSON.stringify(value, null, 2));
}

function notification(id, sessionId, wallTimeMs) {
  return {
    id,
    mode: 'context',
    sessionId,
    text: '身体感受：测试。',
    createdAtSimulatedSeconds: 60,
    createdAtWallTimeMs: wallTimeMs,
  };
}

function summaryRecord(id, cwd, updatedAt, extra = {}) {
  return { id, cwd, updatedAt, blank: false, ...extra };
}

class FakeHeader {
  constructor(id, cwd, createdAt, extra = {}) {
    Object.assign(this, { id, cwd, createdAt, ...extra });
  }
}

class FakeSession {
  constructor(id, cwd, createdAt, extra = {}) {
    this.id = id;
    this.header = new FakeHeader(id, cwd, createdAt, extra);
    Object.assign(this, extra);
  }
}

class FakeSummary {
  constructor(id, cwd, updatedAt, extra = {}) {
    Object.assign(this, { id, cwd, updatedAt, blank: false, ...extra });
  }
}

class FakeAgent {
  constructor(session) {
    this.session = session;
  }
}

function probeForPath(statePath) {
  const probes = globalThis[RUNTIME_PROBES_KEY];
  const root = join(realpathSync(join(statePath, '..')), statePath.split('/').pop());
  for (const probe of probes?.values?.() ?? []) {
    try {
      if (probe.rootStatePath === root) return probe;
    } catch {
      // Ignore probes from concurrent tests.
    }
  }
  return null;
}

test('resolveDshBindingConfig rejects invalid binding shapes before any gateway starts', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-config-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const manifestPath = setupManifest(dir);
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const filePath = join(dir, 'not-a-folder');
  writeFileSync(filePath, 'x');
  const host = makeHost(home);
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const base = { manifestPath, statePath, port: 0 };
  const cases = [
    [{ binding: 'bad' }, /binding must be an object/],
    [{ binding: [] }, /binding must be an object/],
    [{ binding: null }, /binding must be an object/],
    [{ binding: { mode: 'invalid' } }, /must be one of/],
    [{ binding: { mode: 'fixed-session' } }, /sessionId must be a nonempty string/],
    [{ binding: { mode: 'fixed-session', sessionId: '   ' } }, /sessionId must be a nonempty string/],
    [{ binding: { mode: 'fixed-session', sessionId: 's', folderPath: folder } }, /folderPath is not allowed/],
    [{ binding: { mode: 'folder-latest', sessionId: 's' } }, /sessionId is not allowed/],
    [{ binding: { mode: 'folder-latest', folderPath: 'relative/path' } }, /must be an absolute path/],
    [{ binding: { mode: 'folder-latest', folderPath: join(dir, 'missing') } }, /must be an existing directory/],
    [{ binding: { mode: 'folder-latest', folderPath: filePath } }, /must be a directory/],
    [{ binding: { mode: 'manual', sessionId: 's' } }, /sessionId is not allowed/],
    [{ binding: { mode: 'manual', folderPath: folder } }, /folderPath is not allowed/],
    [{ binding: { mode: 'manual', perBody: [] } }, /perBody must be an object/],
    [{ binding: { mode: 'manual', perBody: { unknown: { mode: 'manual' } } } }, /unknown body/],
  ];
  for (const [config, pattern] of cases) {
    await assert.rejects(() => apply(host.ctx, { ...base, ...config }), pattern);
    assert.equal(existsSync(statePath), false, `no state file for ${JSON.stringify(config)}`);
  }

  const bodiesPath = join(stateDir, 'bodies.json');
  const alphaState = join(stateDir, 'alpha.json');
  const betaState = join(stateDir, 'beta.json');
  const multiBase = {
    bodies: {
      alpha: { port: 0, statePath: alphaState },
      beta: { port: 0, statePath: betaState },
    },
    sessions: { 'mapped-alpha': 'alpha' },
  };
  writeFileSync(bodiesPath, JSON.stringify(multiBase));
  await assert.rejects(
    () => apply(host.ctx, {
      ...base,
      binding: { mode: 'folder-latest' },
    }),
    /requires folderPath/,
  );
  await assert.rejects(
    () => apply(host.ctx, {
      ...base,
      binding: { perBody: { alpha: { mode: 'fixed-session', sessionId: 'unmapped' } } },
    }),
    /must be explicitly mapped/,
  );
  await assert.rejects(
    () => apply(host.ctx, {
      ...base,
      binding: {
        perBody: {
          alpha: { mode: 'fixed-session', sessionId: 'mapped-alpha' },
          beta: { mode: 'fixed-session', sessionId: 'mapped-alpha' },
        },
      },
    }),
    /configured for multiple bodies/,
  );
  await assert.rejects(
    () => apply(host.ctx, {
      ...base,
      binding: { mode: 'folder-latest', perBody: {} },
    }),
    /requires folderPath/,
  );
  writeFileSync(join(stateDir, 'bodies.json'), JSON.stringify({
    ...multiBase,
    sessions: { 'mapped-alpha': 'alpha', 'mapped-beta': 'beta' },
  }));
  await assert.rejects(
    () => apply(host.ctx, {
      ...base,
      binding: {
        perBody: {
          alpha: { mode: 'folder-latest', folderPath: folder },
          beta: { mode: 'folder-latest', folderPath: folder },
        },
      },
    }),
    /configured for multiple bodies/,
  );
  assert.equal(existsSync(alphaState), false);
  assert.equal(existsSync(betaState), false);
  assert.equal(existsSync(statePath), false);
});

test('manual binding stays the default: auto sessions do not bind, body_bind and agent/disposed keep legacy behavior', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-manual-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const manifestPath = setupManifest(dir);
  const sessionController = {
    async list() {
      return [summaryRecord('s-recent', dir, 9000)];
    },
  };
  const agents = new Map([['s-recent', { async inject() {}, async followup() {} }]]);
  const host = makeHost(home, { agents, services: { sessionController } });
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, { manifestPath, statePath, port: 0 });
  assert.equal(readState(statePath).boundSessionId ?? null, null);
  const dormant = await host.registeredTools.get('body_state').execute(
    { part: 'counter' },
    { agent: { session: { id: 's-recent' } } },
  );
  assert.equal(dormant.status, 'dormant');

  host.emit('session/event', { id: 's-recent' }, {
    type: 'user/message',
    time: 10_000,
    data: {
      id: 'm1',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello' }],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(readState(statePath).boundSessionId ?? null, null);

  const bound = await host.registeredTools.get('body_bind').execute(
    { action: 'bind' },
    { agent: { session: { id: 's-recent' } } },
  );
  assert.equal(bound.ok, true);
  assert.equal(bound.boundSessionId, 's-recent');
  assert.equal(host.handlerCount('session/created'), 0);
  assert.equal(host.handlerCount('agent/pre-step'), 0);

  host.emit('agent/disposed', { agent: { session: { id: 's-recent' } } });
  await until(() => (readState(statePath).boundSessionId ?? null) === null);
});

test('fixed-session aligns startup and restart, cleans the old binding, keeps on live dispose/archive, and restores after explicit unbind', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-fixed-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const manifestPath = setupManifest(dir);
  const seedWall = Date.now();
  writeSeed(statePath, {
    ...checkpoint({
      wallTimeMs: seedWall,
      simulatedSeconds: 120,
      notifications: [
        notification('n-old', 'session-old', seedWall),
        notification('n-fixed', 'session-fixed', seedWall),
      ],
    }),
    boundSessionId: 'session-old',
    pendingSexualCue: true,
    demandDecisions: {
      sessionId: 'session-old',
      episodes: { thirst: { since: 60, handled: false, cooldownUntil: 0 } },
    },
  });
  const agents = new Map();
  const config = {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'fixed-session', sessionId: 'session-fixed' },
  };
  const host1 = makeHost(home, { agents });
  let disposed1 = false;
  t.after(async () => {
    if (!disposed1) await host1.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host1.ctx, config);
  const afterStart = readState(statePath);
  assert.equal(afterStart.boundSessionId, 'session-fixed');
  assert.deepEqual(afterStart.notifications.map((item) => item.id), ['n-fixed']);
  assert.equal(afterStart.pendingSexualCue, undefined);
  assert.equal(afterStart.demandDecisions, undefined);
  assert.equal(afterStart.snapshot.simulatedSeconds, 120);
  assert.equal(afterStart.wallTimeMs, seedWall);

  const fixedAct = await host1.registeredTools.get('body_act').execute(
    { type: 'eat', volumeMl: 100, energyKcal: 50, mealKind: 'liquid' },
    { agent: { session: { id: 'session-fixed' } }, callId: 'fixed-1' },
  );
  assert.equal(fixedAct.ok, true);
  assert.equal(fixedAct.statusCode, 202);
  const oldAct = await host1.registeredTools.get('body_act').execute(
    { type: 'eat', volumeMl: 100, energyKcal: 50, mealKind: 'liquid' },
    { agent: { session: { id: 'session-old' } }, callId: 'old-1' },
  );
  assert.equal(oldAct.ok, false);
  assert.equal(oldAct.statusCode, 403);

  const wallBeforeRestart = readState(statePath).wallTimeMs;
  await host1.disposeAll();
  disposed1 = true;

  const host2 = makeHost(home, {
    agents,
    systemPrompt: makeSystemPromptMock().service,
  });
  t.after(() => host2.disposeAll());
  await apply(host2.ctx, config);
  const afterRestart = readState(statePath);
  assert.equal(afterRestart.boundSessionId, 'session-fixed');
  assert.equal(afterRestart.wallTimeMs, wallBeforeRestart);
  assert.deepEqual(afterRestart.notifications.map((item) => item.id), ['n-fixed']);

  host2.emit('agent/disposed', { agent: { session: { id: 'session-fixed' } } });
  host2.emit('session/disposed', { id: 'session-fixed' });
  host2.emit('workspace/session-archived', { sessionId: 'session-fixed' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(readState(statePath).boundSessionId, 'session-fixed');

  const unbound = await host2.registeredTools.get('body_bind').execute(
    { action: 'unbind' },
    { agent: { session: { id: 'session-fixed' } } },
  );
  assert.equal(unbound.ok, true);
  assert.equal(unbound.boundSessionId, null);
  assert.equal(await host2.callPreStep({ agent: { session: { id: 'other-session' } } }), 1);
  assert.equal(readState(statePath).boundSessionId, 'session-fixed');

  const unboundAgain = await host2.registeredTools.get('body_bind').execute(
    { action: 'unbind' },
    { agent: { session: { id: 'session-fixed' } } },
  );
  assert.equal(unboundAgain.ok, true);
  assert.equal(await host2.callPreExecute({
    name: 'body_state',
    arguments: {},
    agent: { session: { id: 'other-session' } },
  }), 1);
  assert.equal(readState(statePath).boundSessionId, 'session-fixed');

  // 固定会话不在宿主列表中也保持绑定；归档事件不改变固定策略。
  host2.emit('workspace/session-archived', { sessionId: 'session-fixed' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(readState(statePath).boundSessionId, 'session-fixed');
  await host2.disposeAll();
});

test('folder-latest startup picks the latest eligible session in folder, filters subagent/archived/blank/other-folder, and re-evaluates on archive and messages', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-folder-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const folderA = join(dir, 'project-a');
  const folderB = join(dir, 'project-b');
  mkdirSync(folderA, { recursive: true });
  mkdirSync(folderB, { recursive: true });
  const manifestPath = setupManifest(dir);
  const summaries = [
    summaryRecord('s-latest', folderA, 8000),
    summaryRecord('s-other', folderA, 7000),
    summaryRecord('s-blank', folderA, 9500, { blank: true }),
    summaryRecord('s-sub', folderA, 9600, { origin: 'subagent' }),
    summaryRecord('s-arch', folderA, 9700),
    summaryRecord('s-other-folder', folderB, 9900),
    summaryRecord('s-missing', undefined, 9950),
    summaryRecord('s-relative', 'relative/folder', 9960),
  ];
  const archived = new Set(['s-arch']);
  const seedWall = Date.now();
  writeSeed(statePath, {
    ...checkpoint({
      wallTimeMs: seedWall,
      simulatedSeconds: 300,
      notifications: [
        notification('n-arch', 's-arch', seedWall),
        notification('n-next', 's-latest', seedWall),
      ],
    }),
    boundSessionId: 's-arch',
    pendingSexualCue: true,
    demandDecisions: {
      sessionId: 's-arch',
      episodes: { thirst: { since: 60, handled: false, cooldownUntil: 0 } },
    },
  });
  const services = {
    sessionController: { async list() { return [...summaries]; } },
    workspaceRegistry: { async archivedSessionIds() { return [...archived]; } },
  };
  const host = makeHost(home, { services });
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folderA },
  });
  const afterStart = readState(statePath);
  assert.equal(afterStart.boundSessionId, 's-latest');
  assert.deepEqual(afterStart.notifications.map((item) => item.id), ['n-next']);
  assert.equal(afterStart.pendingSexualCue, undefined);
  assert.equal(afterStart.demandDecisions, undefined);
  assert.equal(afterStart.snapshot.simulatedSeconds, 300);
  assert.equal(afterStart.wallTimeMs, seedWall);

  host.emit('workspace/session-archived', { sessionId: 's-latest' });
  await until(() => readState(statePath).boundSessionId === 's-other');

  host.emit('workspace/session-archived', { sessionId: 's-other' });
  await until(() => (readState(statePath).boundSessionId ?? null) === null);

  // 配置文件夹之外的用户消息不会把身体切到别的文件夹。
  host.emit('session/event', { id: 's-other-folder', header: { id: 's-other-folder', cwd: folderB } }, {
    type: 'user/message',
    time: 20_000,
    data: {
      id: 'm-other-folder',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'other folder' }],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(readState(statePath).boundSessionId ?? null, null);

  summaries.push(summaryRecord('s-fresh', folderA, 30_000));
  host.emit('session/event', { id: 's-fresh', header: { id: 's-fresh', cwd: folderA } }, {
    type: 'user/message',
    time: 40_000,
    data: {
      id: 'm-fresh',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'fresh' }],
    },
  });
  await until(() => readState(statePath).boundSessionId === 's-fresh');
});

test('folder-latest without folderPath follows the triggering session folder, records cues after handover, and waits for blank created sessions', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-dynamic-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const folderA = join(dir, 'project-a');
  const folderB = join(dir, 'project-b');
  mkdirSync(folderA, { recursive: true });
  mkdirSync(folderB, { recursive: true });
  const phrase = 'I want sexual intimacy with you';
  const manifestPath = setupManifest(dir, { phrases: [phrase] });
  const records = [
    new FakeHeader('s-a', folderA, 1000),
    new FakeHeader('s-b', folderB, 2000),
  ];
  const services = {
    sessionQuery: { async listSessions() { return records; } },
  };
  const agents = new Map();
  const host = makeHost(home, { agents, services });
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    notificationIntervalMs: 1000,
    nsfwSexual: true,
    binding: { mode: 'folder-latest' },
  });
  assert.equal(readState(statePath).boundSessionId, 's-b');

  host.emit('session/event', { id: 's-a', header: { id: 's-a', cwd: folderA, createdAt: 1000 } }, {
    type: 'user/message',
    time: 5000,
    data: {
      id: 'msg-cue',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: phrase }],
    },
  });
  await until(() => readState(statePath).boundSessionId === 's-a');
  await until(() => readState(statePath).pendingSexualCue === true);
  const stateWithCue = readState(statePath);
  assert.equal(stateWithCue.recentSexualCueIds.length, 1);
  assert.equal(JSON.stringify(stateWithCue).includes(phrase), false);

  host.emit('session/created', {
    id: 's-new',
    header: { id: 's-new', cwd: folderB, createdAt: 9999 },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(readState(statePath).boundSessionId, 's-a');

  host.emit('session/event', { id: 's-new', header: { id: 's-new', cwd: folderB, createdAt: 9999 } }, {
    type: 'user/message',
    time: 10_000,
    data: {
      id: 'msg-new',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello from b' }],
    },
  });
  await until(() => readState(statePath).boundSessionId === 's-new');

  host.emit('session/disposed', { id: 's-new' });
  host.emit('agent/disposed', { agent: { session: { id: 's-new' } } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(readState(statePath).boundSessionId, 's-new');
});

test('folder-latest unbinds stale binding when the explicit folder has no candidates, and preserves binding when no session service is available', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-empty-'));
  const home = join(dir, 'profile');
  const manifestPath = setupManifest(dir);
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const statePath = join(dir, 'state', 'body-state.json');
  writeSeed(statePath, {
    ...checkpoint({ wallTimeMs: Date.now(), simulatedSeconds: 60 }),
    boundSessionId: 'stale-session',
  });
  const host1 = makeHost(home, {
    services: { sessionQuery: { async listSessions() { return []; } } },
  });
  let disposed1 = false;
  t.after(async () => {
    if (!disposed1) await host1.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  await apply(host1.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath).boundSessionId ?? null, null);
  await host1.disposeAll();
  disposed1 = true;

  const statePath2 = join(dir, 'state2', 'body-state.json');
  const seedWall = Date.now();
  writeSeed(statePath2, {
    ...checkpoint({ wallTimeMs: seedWall }),
    boundSessionId: 'keep-session',
  });
  const host2 = makeHost(home);
  t.after(() => host2.disposeAll());
  await apply(host2.ctx, {
    manifestPath,
    statePath: statePath2,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath2).boundSessionId, 'keep-session');
  assert.equal(readState(statePath2).wallTimeMs, seedWall);
  await host2.disposeAll();
});

test('optional host services degrade: sessions.list and sessionPersistence sources work without sessionController/sessionQuery', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-fallback-'));
  const home = join(dir, 'profile');
  const manifestPath = setupManifest(dir);
  const folder = join(dir, 'folder');
  const folder2 = join(dir, 'folder2');
  mkdirSync(folder, { recursive: true });
  mkdirSync(folder2, { recursive: true });

  const statePath = join(dir, 'state', 'body-state.json');
  const liveSessions = [
    new FakeSession('live-blank', folder, 9000),
    new FakeSession('live-ok', folder, 1000),
  ];
  const agents = new Map();
  agents.turnBoundaryOf = (session) => ({
    lastTurn: session?.id === 'live-blank' ? 0 : 2,
  });
  const host1 = makeHost(home, {
    agents,
    services: { sessions: { list() { return liveSessions; } } },
  });
  let disposed1 = false;
  t.after(async () => {
    if (!disposed1) await host1.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  await apply(host1.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath).boundSessionId, 'live-ok');
  await host1.disposeAll();
  disposed1 = true;

  const statePath2 = join(dir, 'state2', 'body-state.json');
  const persisted = { headers: [
    new FakeHeader('cold-1', folder, 100),
    new FakeHeader('cold-2', folder, 200),
  ] };
  const host2 = makeHost(home, {
    services: { sessionPersistence: { async list() { return persisted; } } },
  });
  t.after(() => host2.disposeAll());
  await apply(host2.ctx, {
    manifestPath,
    statePath: statePath2,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath2).boundSessionId, 'cold-2');
  await host2.disposeAll();
});

test('class-instance host sessions are accepted from sessionController and session/created, agent/created, and session/event', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-class-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const manifestPath = setupManifest(dir);
  const summaries = [new FakeSummary('s-start', folder, 1000)];
  const host = makeHost(home, {
    services: { sessionController: { async list() { return [...summaries]; } } },
  });
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath).boundSessionId, 's-start');

  host.emit('session/event', new FakeSession('s-event', folder, 2000), {
    type: 'user/message',
    time: 3000,
    data: {
      id: 'm-event',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hello' }],
    },
  });
  await until(() => readState(statePath).boundSessionId === 's-event');

  host.emit('session/created', new FakeSession('s-created', folder, 4000, { blank: false }));
  await until(() => readState(statePath).boundSessionId === 's-created');

  host.emit('agent/created', {
    agent: new FakeAgent(new FakeSession('s-agent', folder, 5000, { blank: false })),
  });
  await until(() => readState(statePath).boundSessionId === 's-agent');
});

test('folder-latest preserves the current binding on malformed or unusable list results and degrades to the next valid source', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-unusable-'));
  const home = join(dir, 'profile');
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const manifestPath = setupManifest(dir);
  const wall = Date.now();

  function seedPreservedBinding(statePath) {
    writeSeed(statePath, {
      ...checkpoint({
        wallTimeMs: wall,
        simulatedSeconds: 120,
        activeBatch: {
          id: 180,
          targetSimulatedSeconds: 180,
          targetWallTimeMs: wall + 60_000,
          actionIds: [],
          attempts: 0,
          lastError: null,
          startedAtWallTimeMs: wall,
          sexualCue: true,
        },
        notifications: [notification('n-keep', 'keep-session', wall)],
      }),
      boundSessionId: 'keep-session',
      pendingSexualCue: true,
      demandDecisions: {
        sessionId: 'keep-session',
        episodes: { thirst: { since: 60, handled: false, cooldownUntil: 0 } },
      },
    });
  }

  const unusableCases = [
    ['unrecognized wrapper', () => ({ data: [] })],
    ['primitive result', () => 'not-a-list'],
    ['all invalid array items', () => [{ foo: 'bar' }, { id: '   ' }]],
    ['wrapper with invalid items', () => ({ sessions: [{ nope: true }] })],
  ];
  for (const [index, [label, loadResult]] of unusableCases.entries()) {
    const statePath = join(dir, 'state', `preserve-${index}`, 'body-state.json');
    seedPreservedBinding(statePath);
    const host = makeHost(home, {
      services: { sessionController: { async list() { return loadResult(); } } },
    });
    try {
      await apply(host.ctx, {
        manifestPath,
        statePath,
        port: 0,
        demandDecisions: true,
        binding: { mode: 'folder-latest', folderPath: folder },
      });
      const state = readState(statePath);
      assert.equal(state.boundSessionId, 'keep-session', label);
      assert.deepEqual(state.notifications.map((item) => item.id), ['n-keep'], label);
      assert.equal(state.pendingSexualCue, true, label);
      assert.deepEqual(state.demandDecisions, {
        sessionId: 'keep-session',
        episodes: { thirst: { since: 60, handled: false, cooldownUntil: 0 } },
      }, label);
      assert.equal(state.activeBatch?.sexualCue, true, label);
    } finally {
      await host.disposeAll();
    }
  }

  const degradeCases = [
    ['malformed shape', () => ({ data: [] })],
    ['all unusable items', () => [{ nope: true }, { id: '' }]],
  ];
  for (const [index, [label, loadResult]] of degradeCases.entries()) {
    const statePath = join(dir, 'state', `degrade-${index}`, 'body-state.json');
    seedPreservedBinding(statePath);
    const host = makeHost(home, {
      services: {
        sessionController: { async list() { return loadResult(); } },
        sessionQuery: {
          async listSessions() { return [new FakeSummary(`s-good-${index}`, folder, 5000)]; },
        },
      },
    });
    try {
      await apply(host.ctx, {
        manifestPath,
        statePath,
        port: 0,
        binding: { mode: 'folder-latest', folderPath: folder },
      });
      assert.equal(readState(statePath).boundSessionId, `s-good-${index}`, label);
    } finally {
      await host.disposeAll();
    }
  }

  const emptyStatePath = join(dir, 'state', 'empty', 'body-state.json');
  seedPreservedBinding(emptyStatePath);
  const emptyHost = makeHost(home, {
    services: {
      sessionController: { async list() { return { data: [] }; } },
      sessionQuery: { async listSessions() { return []; } },
    },
  });
  try {
    await apply(emptyHost.ctx, {
      manifestPath,
      statePath: emptyStatePath,
      port: 0,
      binding: { mode: 'folder-latest', folderPath: folder },
    });
    assert.equal(readState(emptyStatePath).boundSessionId ?? null, null);
  } finally {
    await emptyHost.disposeAll();
  }
});

test('multi-body binding honors explicit bodies.json mapping for folder-latest and fixed-session and rejects unmapped candidates', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-multi-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const manifestPath = setupManifest(dir);
  const folderA = join(dir, 'folder-a');
  const folderB = join(dir, 'folder-b');
  mkdirSync(folderA, { recursive: true });
  mkdirSync(folderB, { recursive: true });
  const alphaState = join(stateDir, 'alpha.json');
  const betaState = join(stateDir, 'beta.json');
  const wall = Date.now();
  writeSeed(alphaState, {
    ...checkpoint({ wallTimeMs: wall }),
    boundSessionId: 'old-alpha',
  });
  writeSeed(betaState, {
    ...checkpoint({ wallTimeMs: wall }),
    boundSessionId: 'old-beta',
  });
  writeFileSync(join(stateDir, 'bodies.json'), JSON.stringify({
    default: 'alpha',
    bodies: {
      alpha: { port: 0, statePath: alphaState },
      beta: { port: 0, statePath: betaState },
    },
    sessions: {
      'exact-alpha': 'alpha',
      'pref-*': 'beta',
    },
  }));
  const summaries = [
    summaryRecord('s-unmapped-newest', folderA, 9900),
    summaryRecord('exact-alpha', folderA, 8000),
    summaryRecord('unmapped-beta', folderB, 9800),
    summaryRecord('pref-1', folderB, 7000),
  ];
  const services = {
    sessionController: { async list() { return [...summaries]; } },
  };
  const host = makeHost(home, { services });
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath: join(stateDir, 'body-state.json'),
    port: 0,
    binding: {
      perBody: {
        alpha: { mode: 'folder-latest', folderPath: folderA },
        beta: { mode: 'fixed-session', sessionId: 'pref-1' },
      },
    },
  });
  assert.equal(readState(alphaState).boundSessionId, 'exact-alpha');
  assert.equal(readState(betaState).boundSessionId, 'pref-1');

  host.emit('workspace/session-archived', { sessionId: 'exact-alpha' });
  await until(() => readState(alphaState).boundSessionId === null);
  assert.equal(readState(betaState).boundSessionId, 'pref-1');
});

test('onFacadeChanged re-evaluates folder-latest after updateSessionRoutes changes explicit mapping', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-facade-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const manifestPath = setupManifest(dir);
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const alphaState = join(stateDir, 'alpha.json');
  const betaState = join(stateDir, 'beta.json');
  const wall = Date.now();
  writeSeed(alphaState, checkpoint({ wallTimeMs: wall }));
  writeSeed(betaState, checkpoint({ wallTimeMs: wall }));
  writeFileSync(join(stateDir, 'bodies.json'), JSON.stringify({
    default: 'alpha',
    bodies: {
      alpha: { port: 0, statePath: alphaState },
      beta: { port: 0, statePath: betaState },
    },
    sessions: { 's-alpha': 'alpha' },
  }));
  const summaries = [
    summaryRecord('s-alpha', folder, 1000),
    summaryRecord('s-beta', folder, 2000),
  ];
  const host = makeHost(home, {
    services: { sessionController: { async list() { return [...summaries]; } } },
  });
  host.connectRpc();
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  await apply(host.ctx, {
    manifestPath,
    statePath: join(stateDir, 'body-state.json'),
    port: 0,
    binding: { perBody: { alpha: { mode: 'folder-latest', folderPath: folder } } },
  });
  assert.equal(readState(alphaState).boundSessionId, 's-alpha');

  const routeRes = await host.callRpc('updateSessionRoutes', {
    sessions: { 's-beta': 'alpha' },
  });
  assert.equal(routeRes.ok, true);
  await until(() => readState(alphaState).boundSessionId === 's-beta');
});

test('multi-body fixed-session unbinds when routing no longer explicitly maps the fixed session to that body', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-fixed-route-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const manifestPath = setupManifest(dir);
  const alphaState = join(stateDir, 'alpha.json');
  const betaState = join(stateDir, 'beta.json');
  const wall = Date.now();
  writeSeed(alphaState, checkpoint({ wallTimeMs: wall }));
  writeSeed(betaState, checkpoint({ wallTimeMs: wall }));
  writeFileSync(join(stateDir, 'bodies.json'), JSON.stringify({
    default: 'alpha',
    bodies: {
      alpha: { port: 0, statePath: alphaState },
      beta: { port: 0, statePath: betaState },
    },
    sessions: { 's-fixed': 'alpha' },
  }));
  const host = makeHost(home);
  host.connectRpc();
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  await apply(host.ctx, {
    manifestPath,
    statePath: join(stateDir, 'body-state.json'),
    port: 0,
    binding: { perBody: { alpha: { mode: 'fixed-session', sessionId: 's-fixed' } } },
  });
  assert.equal(readState(alphaState).boundSessionId, 's-fixed');
  const routeRes = await host.callRpc('updateSessionRoutes', {
    sessions: { 's-fixed': 'beta' },
  });
  assert.equal(routeRes.ok, true);
  await until(() => (readState(alphaState).boundSessionId ?? null) === null);
  assert.equal(readState(betaState).boundSessionId ?? null, null);
});

test('folder-latest follows live routing when bodies.json is enabled at runtime', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-route-live-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const manifestPath = setupManifest(dir);
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const summaries = [
    summaryRecord('s-newest', folder, 3000),
    summaryRecord('s-target', folder, 2000),
    summaryRecord('s-other', folder, 1000),
  ];
  const host = makeHost(home, {
    services: { sessionController: { async list() { return [...summaries]; } } },
  });
  host.connectRpc();
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath).boundSessionId, 's-newest');

  let route = await host.callRpc('updateSessionRoutes', { sessions: { 's-target': 'main' } });
  assert.equal(route.ok, true);
  await until(() => readState(statePath).boundSessionId === 's-target');

  route = await host.callRpc('updateSessionRoutes', { sessions: { 's-other': 'main' } });
  assert.equal(route.ok, true);
  await until(() => readState(statePath).boundSessionId === 's-other');

  route = await host.callRpc('updateSessionRoutes', { sessions: {} });
  assert.equal(route.ok, true);
  await until(() => (readState(statePath).boundSessionId ?? null) === null);
});

test('fixed-session follows live routing when bodies.json is enabled at runtime', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-fixed-live-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const manifestPath = setupManifest(dir);
  const statePath = join(stateDir, 'body-state.json');
  const host = makeHost(home);
  host.connectRpc();
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'fixed-session', sessionId: 's-fixed' },
  });
  assert.equal(readState(statePath).boundSessionId, 's-fixed');

  let route = await host.callRpc('updateSessionRoutes', { sessions: { 's-other': 'main' } });
  assert.equal(route.ok, true);
  await until(() => (readState(statePath).boundSessionId ?? null) === null);

  route = await host.callRpc('updateSessionRoutes', { sessions: { 's-fixed': 'main' } });
  assert.equal(route.ok, true);
  await until(() => readState(statePath).boundSessionId === 's-fixed');
});

test('auto binding prompt wording and system-prompt/assemble refresh feelings context after ensuring binding', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-prompt-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const manifestPath = setupManifest(dir);
  const promptMock = makeSystemPromptMock();
  const summaries = [summaryRecord('s-one', folder, 1000)];
  const host = makeHost(home, {
    systemPrompt: promptMock.service,
    services: { sessionController: { async list() { return [...summaries]; } } },
  });
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    nsfwSexual: true,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath).boundSessionId, 's-one');
  const cognition = promptMock.sections.get('dsh-body:cognition').text;
  assert.match(cognition, /自动绑定/);
  assert.match(cognition, /不要主动调用 body_bind/);
  assert.equal(promptMock.contexts.has('dsh-body:feelings'), true);
  const feelings = promptMock.contexts.get('dsh-body:feelings').text;
  const expected = feelings({ agent: { session: { id: 's-one' } } });
  assert.ok(expected.includes('[亲密能力]'));

  // 显式解绑后，assemble 瀑布流先确保自动绑定，再用新绑定刷新之前解析过的 feelings 上下文。
  const unbound = await host.registeredTools.get('body_bind').execute(
    { action: 'unbind' },
    { agent: { session: { id: 's-one' } } },
  );
  assert.equal(unbound.ok, true);
  assert.equal(readState(statePath).boundSessionId, null);

  const accepted = {
    contexts: [
      { name: 'dsh-body:feelings', text: 'stale' },
      { name: 'other', text: 'keep' },
    ],
    tools: [{ name: 'body_act' }],
  };
  const assembled = await host.callAssemble(
    { agent: { session: { id: 's-one' } }, signal: new AbortController().signal },
    accepted,
  );
  assert.equal(readState(statePath).boundSessionId, 's-one');
  const refreshed = assembled.contexts.find((entry) => entry.name === 'dsh-body:feelings');
  assert.equal(refreshed.text, expected);
  assert.notEqual(refreshed.text, 'stale');
  assert.equal(assembled.contexts.some((entry) => entry.name === 'other'), true);
});

test('HMR cleanup disposes the binding controller and removes auto-binding listeners', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-binding-hmr-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  const folder = join(dir, 'folder');
  mkdirSync(folder, { recursive: true });
  const manifestPath = setupManifest(dir);
  const summaries = [summaryRecord('s-one', folder, 1000)];
  const services = { sessionController: { async list() { return [...summaries]; } } };
  const host = makeHost(home, { services });
  t.after(async () => {
    rmSync(dir, { recursive: true, force: true });
  });
  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    binding: { mode: 'folder-latest', folderPath: folder },
  });
  assert.equal(readState(statePath).boundSessionId, 's-one');
  for (const eventName of [
    'session/event',
    'session/created',
    'session/disposed',
    'agent/created',
    'agent/disposed',
    'agent/pre-step',
    'tools/pre-execute',
    'system-prompt/assemble',
    'workspace/session-archived',
  ]) {
    assert.ok(host.handlerCount(eventName) >= 1, `${eventName} listener registered`);
  }
  const probe = probeForPath(statePath);
  assert.ok(probe, 'runtime probe registered');
  await probe.prepareForPluginSwap();
  assert.equal(host.handlerCount('session/event'), 0);
  assert.equal(host.handlerCount('session/created'), 0);
  assert.equal(host.handlerCount('agent/pre-step'), 0);
  assert.equal(host.handlerCount('workspace/session-archived'), 0);
  assert.equal(readState(statePath).boundSessionId, 's-one');
  const afterSwap = readState(statePath);
  summaries.push(summaryRecord('s-two', folder, 2000));
  host.emit('session/event', { id: 's-two', header: { id: 's-two', cwd: folder } }, {
    type: 'user/message',
    time: 5000,
    data: {
      id: 'msg-after-swap',
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'after swap' }],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(readState(statePath).boundSessionId, afterSwap.boundSessionId);
  await host.disposeAll();
});

test('binding controller retries a 409 handover and serializes per-body evaluations', async () => {
  const { createDshBindingController } = await import('../lib/dsh-binding.js');
  let bound = null;
  let attempts = 0;
  const gateway = {
    getBoundSessionId: () => bound,
    async handoverSession(target, options = {}) {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('Body Gateway is bound to a different session');
        error.statusCode = 409;
        throw error;
      }
      if (options.expectedSessionId !== undefined
        && options.expectedSessionId !== null
        && options.expectedSessionId !== bound) {
        const error = new Error('Body Gateway is bound to a different session');
        error.statusCode = 409;
        throw error;
      }
      bound = target;
      return { ok: true, boundSessionId: bound };
    },
    async unbindSession(expected) {
      if (expected !== undefined && expected !== null && expected !== bound) {
        const error = new Error('Body Gateway is bound to a different session');
        error.statusCode = 409;
        throw error;
      }
      bound = null;
      return { ok: true, boundSessionId: null };
    },
  };
  const policies = new Map([
    ['main', { mode: 'fixed-session', folderPath: null, sessionId: 'fixed-session' }],
  ]);
  const controller = createDshBindingController({
    ctx: { get: () => null },
    policies,
    explicitRouting: false,
    getEntries: () => [{ id: 'main', gateway }],
    logger: { warn() {} },
  });
  const first = controller.ensureForSession('any-session');
  const second = controller.ensureForSession('any-session');
  await Promise.all([first, second]);
  await controller.whenIdle();
  assert.equal(bound, 'fixed-session');
  assert.equal(attempts, 2);
  await controller.dispose();
  assert.equal(controller.isDisposed(), true);
  assert.equal(controller.ensureForSession('any-session'), null);
});

test('binding controller logs every failed evaluation, not only the first', async () => {
  const { createDshBindingController } = await import('../lib/dsh-binding.js');
  const warnings = [];
  let attempts = 0;
  const gateway = {
    getBoundSessionId: () => null,
    async handoverSession() {
      attempts += 1;
      const error = new Error('Body Gateway is bound to a different session');
      error.statusCode = 409;
      throw error;
    },
    async unbindSession() {
      return { ok: true, boundSessionId: null };
    },
  };
  const controller = createDshBindingController({
    ctx: { get: () => null },
    policies: new Map([
      ['main', { mode: 'fixed-session', folderPath: null, sessionId: 'fixed-session' }],
    ]),
    explicitRouting: false,
    getEntries: () => [{ id: 'main', gateway }],
    logger: { warn(message) { warnings.push(message); } },
  });
  await controller.ensureForSession('any-session');
  await controller.ensureForSession('any-session');
  await controller.whenIdle();
  assert.equal(attempts, 4);
  assert.equal(
    warnings.filter((message) => message.includes('binding evaluation failed for body "main"')).length,
    2,
  );
  await controller.dispose();
});
