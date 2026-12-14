import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { startGateway } from '../gateway.js';
import { createBodyAdapter, startBodyRuntime } from '../gateway/runtime.js';
import { checkpoint } from '../test-support/harness.mjs';

const NOW = 1_700_000_000_000;
const fixedNow = () => NOW;

const counterSource = `
export const id = 'counter';
export const actionTypes = ['drink'];
export const initialState = { count: 0, volumeMl: 0 };
export const fields = {
  count: { unit: '1', mode: 'absolute' },
  volumeMl: { unit: 'mL', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read('counter');
  let count = prev.count;
  let volumeMl = prev.volumeMl;
  for (const action of io.actions ?? []) {
    if (action?.type === 'drink') {
      count += 1;
      volumeMl += action.volumeMl ?? 0;
    }
  }
  io.write({ count, volumeMl });
}
`;

const sleepSource = `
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
  let sleeping = prev.sleeping === true;
  for (const action of io.actions ?? []) {
    if (action?.type === 'sleep') sleeping = true;
    if (action?.type === 'wake_up') sleeping = false;
  }
  io.write({ sleeping, sleepStage: sleeping ? 'light' : 'awake', sleepInertiaMm: 0, wakeEvent: 'none' });
}
`;

const fatalSleepSource = `
export const id = 'sleep';
export const actionTypes = [];
export const initialState = { sleeping: false, sleepStage: 'awake', sleepInertiaMm: 0, wakeEvent: 'none' };
export const fields = {
  sleeping: { unit: '1', mode: 'absolute' },
  sleepStage: { unit: '1', mode: 'absolute' },
  sleepInertiaMm: { unit: 'mm', mode: 'absolute' },
  wakeEvent: { unit: '1', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read('sleep') ?? initialState;
  io.write({ ...prev });
  io.add('sleep', 'sleeping', 1);
}
`;

const flakySource = `
export const id = 'flaky';
export const actionTypes = [];
export const initialState = { beats: 0 };
export const fields = { beats: { unit: '1', mode: 'absolute' } };
export function heartbeat() {
  throw new Error('transient fixture failure');
}
`;

const notifierSource = `
export const id = 'notifier';
export const actionTypes = ['ping'];
export const initialState = { count: 0 };
export const fields = { count: { unit: '1', mode: 'absolute' } };
export function heartbeat(io) {
  let count = io.read('notifier').count;
  for (const action of io.actions ?? []) {
    if (action?.type === 'ping') {
      count += 1;
      io.notify({ mode: 'context', sessionId: action.sessionId ?? 's1', text: '胃里微微发空' });
    }
  }
  io.write({ count });
}
`;

// 文件级清理在各用例的 t.after(stop) 释放存档锁之后执行。
const fixtureRoot = mkdtempSync(join(tmpdir(), 'dsh-runtime-'));
after(() => rmSync(fixtureRoot, { recursive: true, force: true }));

function makeTempDir(prefix = 'body-') {
  return mkdtempSync(join(fixtureRoot, prefix));
}

function writeBody(root, { modules, seed = null, manifestOverrides = {} }) {
  const moduleDir = join(root, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  for (const [name, source] of Object.entries(modules)) {
    writeFileSync(join(moduleDir, name), source);
  }
  const manifestPath = join(root, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: Object.keys(modules).map((name) => `./modules/${name}`),
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
    ...manifestOverrides,
  }));
  const statePath = join(root, 'state', 'body-state.json');
  if (seed) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(seed));
  }
  return { manifestPath, statePath };
}

function silenceConsole(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // 同一测试内重复启动时该方法可能已被 mock。
    }
  }
}

function startRuntime(t, fixture, options = {}) {
  silenceConsole(t);
  const runtime = startBodyRuntime({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
    ...options,
  });
  t.after(async () => {
    await runtime.stop();
  });
  return runtime;
}

function counterSeed(overrides = {}) {
  return checkpoint({
    wallTimeMs: NOW,
    simulatedSeconds: 0,
    parts: { counter: { count: 0, volumeMl: 0 } },
    ...overrides,
  });
}

test('startBodyRuntime boots without any listener and drives tick/submit/getSnapshot in process', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'counter.mjs': counterSource },
    seed: counterSeed(),
  });
  const runtime = startRuntime(t, fixture);
  const info = await runtime.ready;
  assert.equal(info.active, true);
  assert.equal(info.port, null);

  const submitted = runtime.submitAction({ id: 'a1', type: 'drink', volumeMl: 200 });
  assert.equal(submitted.statusCode, 202);
  await runtime.tick();
  const snapshot = runtime.getSnapshot();
  assert.equal(snapshot.parts.counter.count, 1);
  assert.equal(snapshot.parts.counter.volumeMl, 200);
  assert.equal(snapshot.simulatedSeconds, 60);
  // getState 保持与现有 Gateway 读接口同义的别名。
  assert.deepEqual(runtime.getState(), snapshot);
  assert.notEqual(runtime.getSnapshot(), snapshot, 'each read returns an independent clone');

  const receipt = runtime.getReceipt('a1');
  assert.equal(receipt.status, 'applied');
  assert.deepEqual(runtime.getAction('a1'), receipt);
  assert.equal(runtime.getReceipt('missing'), null);

  // 无监听端口：不占用任何 TCP 端口。
  assert.equal(typeof runtime.subscribe, 'function');
  assert.equal(typeof runtime.getSessionView, 'function');
  assert.equal(typeof runtime.bindSession, 'function');
  assert.equal(typeof runtime.getSchema, 'function');
  assert.equal(typeof runtime.getConfig, 'function');
  assert.equal(typeof runtime.getCapabilities, 'function');
  assert.equal(typeof runtime.listActions, 'function');
  assert.equal(typeof runtime.getNotifications, 'function');
  assert.equal(typeof runtime.ackNotification, 'function');
  assert.equal(typeof runtime.confirmNotificationInserted, 'function');
  assert.equal(typeof runtime.getStateHistory, 'function');
  assert.equal(typeof runtime.getNotificationHistory, 'function');
  assert.equal(typeof runtime.submitTranslatedActions, 'function');
  assert.equal(typeof runtime.getTranslatedAction, 'function');
  assert.equal(typeof runtime.isDormant, 'function');
  assert.equal(typeof runtime.isFatal, 'function');
  assert.equal(typeof runtime.getBoundSessionId, 'function');
  assert.equal(typeof runtime.getStatePath, 'function');
  assert.equal(runtime.getStatePath(), fixture.statePath);
});

test('in-process runtime and HTTP gateway produce identical snapshots and receipts for the same seed and inputs', async (t) => {
  const seed = counterSeed();
  const dirHttp = makeTempDir('dsh-parity-http-');
  const dirProc = makeTempDir('dsh-parity-proc-');
  const fixtureHttp = writeBody(dirHttp, { modules: { 'counter.mjs': counterSource }, seed });
  const fixtureProc = writeBody(dirProc, { modules: { 'counter.mjs': counterSource }, seed });

  silenceConsole(t);
  const gateway = startGateway({
    manifestPath: fixtureHttp.manifestPath,
    statePath: fixtureHttp.statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await gateway.stop();
  });
  const info = await gateway.ready;
  const base = `http://127.0.0.1:${info.port}`;

  const runtime = startRuntime(t, fixtureProc);
  await runtime.ready;
  const adapter = createBodyAdapter(runtime);

  // 不要求绑定且未绑定的开放身体把任意会话视作参与方。
  const openView = adapter.getSessionView('anyone');
  assert.equal(openView.engaged, true);
  assert.equal(openView.bound, false);

  const payload = { id: 'a1', type: 'drink', volumeMl: 240 };
  const inProcess = adapter.submitAction(structuredClone(payload));
  assert.equal(inProcess.statusCode, 202);
  const overHttp = await fetch(`${base}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(overHttp.status, 202);
  assert.deepEqual(inProcess.body, await overHttp.json());

  await adapter.tick();
  await gateway.tick();

  const snapshotHttp = await (await fetch(`${base}/state`)).json();
  assert.deepEqual(adapter.getSnapshot(), snapshotHttp);

  const receiptHttp = await (await fetch(`${base}/actions/a1`)).json();
  assert.deepEqual(adapter.getReceipt('a1'), receiptHttp);
});

test('session view reports fatal/dormant/paused/bound states and never reports sleeping while halted', async (t) => {
  // fatal：启动补算中模块对 absolute 字段 io.add，身体停机但 active 仍为 true。
  const dirFatal = makeTempDir('dsh-view-fatal-');
  const fatalFixture = writeBody(dirFatal, {
    modules: { 'sleep.mjs': fatalSleepSource },
    seed: {
      ...checkpoint({
        wallTimeMs: NOW - 1000,
        parts: { sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' } },
      }),
      boundSessionId: 's1',
    },
    manifestOverrides: { catchUpMinutes: 5 },
  });
  const fatalRuntime = startRuntime(t, fatalFixture);
  await fatalRuntime.ready;
  assert.equal(fatalRuntime.isFatal(), true);
  assert.ok(fatalRuntime.getHealth().fatal);
  const fatalView = fatalRuntime.getSessionView('s1');
  assert.equal(fatalView.fatal, true);
  assert.equal(fatalView.active, true);
  // 验收硬断言：fatal 停机时即使快照里 sleeping 仍为 true，视图也不得报告 sleeping。
  assert.equal(fatalView.sleeping, false);
  assert.equal(fatalView.engaged, false);
  const fatalSubmit = fatalRuntime.submitAction({ id: 'late', type: 'wake_up' });
  assert.equal(fatalSubmit.statusCode, 503);
  await fatalRuntime.stop();

  // 修复模块后重启同一存档：fatal 不落盘，存档里保留的恢复档位与绑定照常接管——
  // 会话视图恢复、重新接入（绑定关系随存档续上）、新动作允许提交并正常结算。
  writeFileSync(join(dirFatal, 'modules', 'sleep.mjs'), sleepSource);
  const recoveredRuntime = startRuntime(t, fatalFixture);
  await recoveredRuntime.ready;
  assert.equal(recoveredRuntime.isFatal(), false);
  assert.equal(recoveredRuntime.getHealth().fatal, null);
  const recoveredView = recoveredRuntime.getSessionView('s1');
  assert.equal(recoveredView.fatal, false);
  assert.equal(recoveredView.active, true);
  assert.equal(recoveredView.engaged, true);
  assert.equal(recoveredView.sleeping, true);
  assert.equal(recoveredView.bound, true);
  assert.equal(recoveredRuntime.getBoundSessionId(), 's1');
  const recoveredBind = await recoveredRuntime.bindSession('s1');
  assert.equal(recoveredBind.ok, true);
  // 存档仍绑定 s1：动作必须携带绑定 sessionId 才受理——绑定随存档续上，不需要重新绑定。
  const resumed = recoveredRuntime.submitAction({ id: 'post-recovery-wake', type: 'wake_up', sessionId: 's1' });
  assert.equal(resumed.statusCode, 202);
  await recoveredRuntime.tick();
  assert.equal(recoveredRuntime.getReceipt('post-recovery-wake').status, 'applied');

  // 休眠：requireBinding 且未绑定，快照 sleeping 不生效。
  const dirDormant = makeTempDir('dsh-view-dormant-');
  const dormantFixture = writeBody(dirDormant, {
    modules: { 'sleep.mjs': sleepSource },
    seed: checkpoint({
      wallTimeMs: NOW,
      parts: { sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' } },
    }),
  });
  const dormantRuntime = startRuntime(t, dormantFixture, { requireBinding: true });
  await dormantRuntime.ready;
  const dormantView = dormantRuntime.getSessionView('s1');
  assert.equal(dormantView.dormant, true);
  assert.equal(dormantView.sleeping, false);
  assert.equal(dormantView.engaged, false);
  assert.equal(dormantView.snapshotSleeping, true);
  assert.equal(dormantView.fatal, false);

  await dormantRuntime.bindSession('s1');
  const boundView = dormantRuntime.getSessionView('s1');
  assert.equal(boundView.dormant, false);
  assert.equal(boundView.engaged, true);
  assert.equal(boundView.sleeping, true);
  assert.equal(boundView.bound, true);
  assert.equal(boundView.boundToOther, false);
  const otherView = dormantRuntime.getSessionView('s2');
  assert.equal(otherView.engaged, false);
  assert.equal(otherView.sleeping, false);
  assert.equal(otherView.bound, false);
  assert.equal(otherView.boundToOther, true);
  const emptyView = dormantRuntime.getSessionView(null);
  assert.equal(emptyView.engaged, false);
  assert.equal(emptyView.sleeping, false);

  await dormantRuntime.unbindSession('s1');
  assert.equal(dormantRuntime.getSessionView('s1').dormant, true);
  assert.equal(dormantRuntime.getSessionView('s1').sleeping, false);

  // 暂停：active=false 时不参与任何会话。
  const dirPaused = makeTempDir('dsh-view-paused-');
  const pausedFixture = writeBody(dirPaused, {
    modules: { 'sleep.mjs': sleepSource },
    seed: {
      ...checkpoint({
        wallTimeMs: NOW,
        parts: { sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' } },
      }),
      active: false,
      boundSessionId: 's1',
    },
  });
  const pausedRuntime = startRuntime(t, pausedFixture);
  await pausedRuntime.ready;
  const pausedView = pausedRuntime.getSessionView('s1');
  assert.equal(pausedView.active, false);
  assert.equal(pausedView.engaged, false);
  assert.equal(pausedView.sleeping, false);
  assert.equal(pausedView.fatal, false);

  // 普通降级（瞬时失败重试中）：不停机也不休眠，绑定会话的睡眠视图仍然有效。
  const dirDegraded = makeTempDir('dsh-view-degraded-');
  const degradedFixture = writeBody(dirDegraded, {
    modules: { 'sleep.mjs': sleepSource, 'flaky.mjs': flakySource },
    seed: {
      ...checkpoint({
        wallTimeMs: NOW,
        parts: {
          sleep: { sleeping: true, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none' },
          flaky: { beats: 0 },
        },
      }),
      boundSessionId: 's1',
    },
  });
  const degradedRuntime = startRuntime(t, degradedFixture, { requireBinding: true });
  await degradedRuntime.ready;
  await degradedRuntime.tick();
  assert.equal(degradedRuntime.getHealth().status, 'degraded');
  const degradedView = degradedRuntime.getSessionView('s1');
  assert.equal(degradedView.fatal, false);
  assert.equal(degradedView.engaged, true);
  assert.equal(degradedView.sleeping, true);
});

test('subscribe publishes settled events only after commit and isolates listener failures', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'counter.mjs': counterSource },
    seed: counterSeed(),
  });
  const runtime = startRuntime(t, fixture);
  await runtime.ready;
  const adapterA = createBodyAdapter(runtime);
  const adapterB = createBodyAdapter(runtime);

  const eventsA = [];
  const eventsB = [];
  const receiptsAtPublish = [];
  adapterA.subscribe((event) => {
    eventsA.push(event);
    receiptsAtPublish.push(adapterA.getReceipt('a1')?.status ?? null);
  });
  adapterB.subscribe((event) => eventsB.push(event));

  adapterA.close();
  adapterA.close();
  assert.throws(() => adapterA.subscribe(() => {}), /closed/);
  // close 只摘掉自己的订阅：数据面仍可读，另一适配器不受影响。
  assert.equal(typeof adapterA.getSnapshot().simulatedSeconds, 'number');

  const submitted = adapterB.submitAction({ id: 'a1', type: 'drink', volumeMl: 100 });
  assert.equal(submitted.statusCode, 202);
  await runtime.tick();

  assert.equal(eventsA.length, 0, 'closed adapter subscriptions must not receive events');
  assert.equal(eventsB.length, 1);
  const settled = eventsB[0];
  assert.equal(settled.type, 'settled');
  assert.ok(Array.isArray(settled.actionIds));
  assert.ok(settled.actionIds.includes('a1'));
  assert.ok(Array.isArray(settled.notifications));
  assert.equal(typeof settled.simulatedSeconds, 'number');
  assert.equal(typeof settled.targetSimulatedSeconds, 'number');
  assert.equal(typeof settled.wallTimeMs, 'number');

  // 监听器异常（同步 throw 与异步 reject）相互隔离，且不阻断后续轮次发布。
  const healthy = [];
  adapterB.subscribe(() => {
    throw new Error('sync listener failure');
  });
  adapterB.subscribe(async () => {
    throw new Error('async listener failure');
  });
  adapterB.subscribe((event) => healthy.push(event));
  adapterB.submitAction({ id: 'a2', type: 'drink', volumeMl: 50 });
  await runtime.tick();
  assert.equal(healthy.length, 1);
  assert.ok(healthy[0].actionIds.includes('a2'));

  adapterB.submitAction({ id: 'a3', type: 'drink', volumeMl: 50 });
  await runtime.tick();
  assert.equal(healthy.length, 2);

  // runtime 仍由 owner 管理生命周期：stop 幂等，排空后订阅不再触发。
  await runtime.stop();
  await runtime.stop();
  adapterB.submitAction({ id: 'late', type: 'drink' });
});

test('settled events are published after the commit with receipts already applied', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'counter.mjs': counterSource },
    seed: counterSeed(),
  });
  const runtime = startRuntime(t, fixture);
  await runtime.ready;
  const adapter = createBodyAdapter(runtime);
  const statuses = [];
  adapter.subscribe((event) => {
    if (event.actionIds.includes('a1')) statuses.push(adapter.getReceipt('a1')?.status ?? null);
  });
  adapter.submitAction({ id: 'a1', type: 'drink', volumeMl: 10 });
  await runtime.tick();
  assert.deepEqual(statuses, ['applied'], 'subscribers must observe the batch only after it committed');
});

test('failed batches do not publish settled events', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'flaky.mjs': flakySource },
    seed: checkpoint({ wallTimeMs: NOW, parts: { flaky: { beats: 0 } } }),
  });
  const runtime = startRuntime(t, fixture);
  await runtime.ready;
  const adapter = createBodyAdapter(runtime);
  const events = [];
  adapter.subscribe((event) => events.push(event));
  await runtime.tick();
  assert.equal(events.length, 0);
  assert.equal(runtime.getHealth().heartbeat.consecutiveFailures > 0, true);
});

test('notification acknowledgment and receipt confirmation are shared through adapters', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'notifier.mjs': notifierSource },
    seed: checkpoint({ wallTimeMs: NOW, parts: { notifier: { count: 0 } } }),
  });
  const runtime = startRuntime(t, fixture);
  await runtime.ready;
  const adapter = createBodyAdapter(runtime);
  adapter.submitAction({ id: 'p1', type: 'ping', sessionId: 's1' });
  await runtime.tick();

  const notifications = adapter.getNotifications();
  assert.equal(notifications.length, 1);
  const ack = adapter.ackNotification(notifications[0].id, { messageId: 'msg-1' });
  assert.equal(ack.acked, true);
  assert.equal(adapter.getNotifications().length, 0);
  const receipt = adapter.confirmNotificationInserted({ messageId: 'msg-1', notificationId: notifications[0].id });
  assert.equal(typeof receipt, 'object');
  assert.ok(Array.isArray(adapter.getNotificationHistory()));
  assert.ok(Array.isArray(adapter.getStateHistory()));
});

test('a second independent in-process mount of the same state is rejected with DSH_STATE_IN_USE', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'counter.mjs': counterSource },
    seed: counterSeed(),
  });
  const first = startRuntime(t, fixture);
  await first.ready;

  const second = startBodyRuntime({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await second.stop();
  });
  await assert.rejects(second.ready, (error) => error?.code === 'DSH_STATE_IN_USE');
  // 原实例不受占用冲突影响，继续可用。
  const submitted = first.submitAction({ id: 'a1', type: 'drink', volumeMl: 5 });
  assert.equal(submitted.statusCode, 202);

  // HTTP Gateway 与独立 runtime 混合挂载同一存档同样拒绝。
  silenceConsole(t);
  const gateway = startGateway({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await gateway.stop();
  });
  await assert.rejects(gateway.ready, (error) => error?.code === 'DSH_STATE_IN_USE');
});

test('startGateway keeps listen-before-commit semantics: a port conflict rejects ready without committing', async (t) => {
  silenceConsole(t);
  const dirA = makeTempDir('dsh-port-a-');
  const dirB = makeTempDir('dsh-port-b-');
  const fixtureA = writeBody(dirA, { modules: { 'counter.mjs': counterSource }, seed: counterSeed() });
  const fixtureB = writeBody(dirB, { modules: { 'counter.mjs': counterSource }, seed: counterSeed() });

  const first = startGateway({
    manifestPath: fixtureA.manifestPath,
    statePath: fixtureA.statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await first.stop();
  });
  const info = await first.ready;

  const seedBefore = readFileSync(fixtureB.statePath, 'utf8');
  const second = startGateway({
    manifestPath: fixtureB.manifestPath,
    statePath: fixtureB.statePath,
    port: info.port,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await second.stop();
  });
  await assert.rejects(second.ready, (error) => error?.code === 'EADDRINUSE');
  // 监听失败发生在首次提交之前：存档字节保持种子原样，绝不写成半成品。
  assert.equal(readFileSync(fixtureB.statePath, 'utf8'), seedBefore);
  assert.equal(existsSync(`${fixtureB.statePath}.owner-lock`), true, 'owner lock sidecar may exist; the checkpoint itself must not be rewritten');
});

test('a failed first commit releases the port and the lock: same port and path can be remounted without stopping the failed instance', async (t) => {
  silenceConsole(t);
  const { createServer } = await import('node:net');
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const fixedPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const dir = makeTempDir('dsh-zombie-');
  // 让种子字节贴近上限：boot 追加 startup 记录后的首次提交必然超限失败，
  // 而 listen 已经成功——复现「提交失败遗留僵尸监听」的窗口。
  const paddedSeed = counterSeed();
  paddedSeed.snapshot.parts.pad = { filler: 'x'.repeat(1800) };
  const seedBytes = Buffer.byteLength(JSON.stringify(paddedSeed), 'utf8') + 1;
  const fixture = writeBody(dir, { modules: { 'counter.mjs': counterSource }, seed: paddedSeed });

  const failed = startGateway({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    port: fixedPort,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
    maxCheckpointBytes: seedBytes + 100,
  });
  await assert.rejects(failed.ready, (error) => error?.code === 'CHECKPOINT_TOO_LARGE');
  // 故意不调用 failed.stop()：原实现此时同时遗留监听端口与 owner 锁。

  const second = startGateway({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    port: fixedPort,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await failed.stop();
    await second.stop();
  });
  const info = await second.ready;
  assert.equal(info.port, fixedPort, 'same port must be free again after the failed boot cleaned up its listener');
  const response = await fetch(`http://127.0.0.1:${fixedPort}/health`);
  assert.equal(response.status, 200);
});

test('startGateway exposes the shared runtime surface: getSnapshot, getSessionView and subscribe', async (t) => {
  silenceConsole(t);
  const dir = makeTempDir();
  const fixture = writeBody(dir, { modules: { 'counter.mjs': counterSource }, seed: counterSeed() });
  const gateway = startGateway({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(async () => {
    await gateway.stop();
  });
  await gateway.ready;

  assert.equal(typeof gateway.getSnapshot, 'function');
  assert.deepEqual(gateway.getSnapshot(), gateway.getState());
  assert.equal(typeof gateway.getSessionView, 'function');
  const view = gateway.getSessionView('s1');
  assert.equal(view.active, true);
  assert.equal(view.fatal, false);
  assert.equal(typeof gateway.subscribe, 'function');
  const events = [];
  const unsubscribe = gateway.subscribe((event) => events.push(event));
  gateway.submitAction({ id: 'a1', type: 'drink', volumeMl: 30 });
  await gateway.tick();
  assert.equal(events.length, 1);
  unsubscribe();
  gateway.submitAction({ id: 'a2', type: 'drink', volumeMl: 30 });
  await gateway.tick();
  assert.equal(events.length, 1);

  // 公开面不暴露活对象引用：既不泄漏 runtime 内核，也不泄漏检查点活引用。
  assert.equal(gateway.runtime, undefined);
  assert.equal(gateway.checkpointCurrent, undefined);
  // HTTP getHealth 必须携带真实监听端口而非 null。
  assert.equal(gateway.getHealth().port, gateway.port);
  assert.notEqual(gateway.getHealth().port, null);

  // gateway 可创建共享适配器：与 runtime 适配器同一共享语义。
  const adapter = gateway.createAdapter();
  assert.equal(typeof adapter.submitAction, 'function');
  assert.equal(typeof adapter.subscribe, 'function');
  assert.equal(typeof adapter.close, 'function');
  assert.equal(typeof adapter.recordSexualCue, 'function');
  assert.equal(typeof adapter.getNsfwActionCategories, 'function');
  adapter.close();
});

test('runtime does not expose checkpoint live references in its public surface', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, { modules: { 'counter.mjs': counterSource }, seed: counterSeed() });
  const runtime = startRuntime(t, fixture);
  await runtime.ready;
  assert.equal(runtime.checkpointCurrent, undefined);
  assert.equal(typeof runtime.createAdapter, 'undefined', 'adapter creation is explicit, not a runtime method');
});

test('settled listeners receive isolated event copies; mid-publish unsubscribe and self-registration do not cascade', async (t) => {
  const dir = makeTempDir();
  const fixture = writeBody(dir, {
    modules: { 'counter.mjs': counterSource },
    seed: counterSeed(),
  });
  const runtime = startRuntime(t, fixture);
  await runtime.ready;
  const adapter = createBodyAdapter(runtime);

  const pristineReads = [];
  let unsubscribeThird = null;
  const thirdCalls = [];
  adapter.subscribe((event) => {
    // 第一个监听器篡改共享事件：不得影响后续监听器。
    event.actionIds.push('tampered');
    event.notifications.push({ id: 'tampered' });
    event.simulatedSeconds = -1;
  });
  adapter.subscribe((event) => {
    // 第二个监听器读取原样事件，并中途退订第三个监听器、注册新监听器。
    pristineReads.push({
      actionIds: [...event.actionIds],
      notifications: [...event.notifications],
      simulatedSeconds: event.simulatedSeconds,
    });
    unsubscribeThird?.();
    adapter.subscribe(() => {
      throw new Error('late subscriber must never fire');
    });
  });
  unsubscribeThird = adapter.subscribe((event) => thirdCalls.push(event));

  adapter.submitAction({ id: 'a1', type: 'drink', volumeMl: 10 });
  await runtime.tick();

  assert.equal(pristineReads.length, 1);
  assert.deepEqual(pristineReads[0].actionIds, ['a1'], 'listener mutation must not leak into other listeners');
  assert.deepEqual(pristineReads[0].notifications, []);
  assert.equal(pristineReads[0].simulatedSeconds, 60);
  assert.equal(thirdCalls.length, 0, 'unsubscribing mid-publish must skip the listener in the same round');
});

test('createBodyAdapter rejects foreign objects', () => {
  assert.throws(() => createBodyAdapter({}), TypeError);
  assert.throws(() => createBodyAdapter(null), TypeError);
});

test('dsh-body/runtime self-reference resolves to the in-repo runtime module', async (t) => {
  // package.json exports 的 './runtime' 子路径：宿主与集成方按包名导入进程内内核，
  // 与相对路径导入同一模块实例，包内测试即覆盖该入口可用性。
  const selfReferenced = await import('dsh-body/runtime');
  assert.equal(selfReferenced.startBodyRuntime, startBodyRuntime);
  assert.equal(selfReferenced.createBodyAdapter, createBodyAdapter);

  const dir = makeTempDir();
  const fixture = writeBody(dir, { modules: { 'counter.mjs': counterSource }, seed: counterSeed() });
  silenceConsole(t);
  const runtime = selfReferenced.startBodyRuntime({
    manifestPath: fixture.manifestPath,
    statePath: fixture.statePath,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });
  t.after(() => runtime.stop());
  await runtime.ready;
  const adapter = selfReferenced.createBodyAdapter(runtime);
  assert.equal(adapter.submitAction({ id: 'sr1', type: 'drink', volumeMl: 10 }).statusCode, 202);
  await runtime.tick();
  assert.equal(adapter.getReceipt('sr1').status, 'applied');
});
