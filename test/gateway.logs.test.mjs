import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGateway } from '../gateway.js';
import { createBodyLogStore, resolveBodyLogDir } from '../gateway/logs.js';
import { checkpoint, launch } from '../test-support/harness.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-body-logs-'));
}

function makeGatewayFixture(t) {
  const dir = makeTempDir();
  const started = [];
  t.after(async () => {
    for (const instance of started) await instance.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, started };
}

function tickerModuleSource() {
  return `
export const id = 'ticker';
export const actionTypes = ['poke'];
export const initialState = { ticks: 0, pokes: 0 };
export const fields = {
  ticks: { unit: '1', mode: 'absolute' },
  pokes: { unit: '1', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read('ticker') ?? initialState;
  const ticks = prev.ticks + 1;
  const pokes = prev.pokes + io.actions.filter((action) => action?.type === 'poke').length;
  if (ticks % 2 === 0) {
    io.notify({ mode: 'context', sessionId: 's1', text: '周期提醒' });
  }
  io.write({ ticks, pokes });
}
`;
}

function quietModuleSource() {
  return `
export const id = 'quiet';
export const actionTypes = [];
export const initialState = { level: 1 };
export const fields = { level: { unit: '1', mode: 'absolute' } };
export function heartbeat(io) {
  io.write(io.read('quiet') ?? initialState);
}
`;
}

test('history failures preserve committed rounds and ACKs, and recovered receipts are retryable', async (t) => {
  const dir = makeTempDir();
  // t.after 按注册顺序（FIFO）执行：launch 的 stop 钩子先注册，清目录钩子必须在其后注册，
  // 否则先删目录再释放 owner 锁，SQLite COMMIT 报 disk I/O。
  const statePath = join(dir, 'body-state.json');
  const logDir = resolveBodyLogDir(statePath);
  const stateLog = join(logDir, 'state-history.jsonl');
  const notificationLog = join(logDir, 'notification-history.json');
  mkdirSync(stateLog, { recursive: true });
  mkdirSync(notificationLog);
  let clock = 0;
  const { gateway, state } = await launch(t, {
    dir, statePath, modules: { 'ticker.mjs': tickerModuleSource() },
    gatewayOptions: { now: () => clock, heartbeatIntervalMs: 60_000 },
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tick = () => { clock += 60_000; return gateway.tick(); };
  assert.equal(gateway.getHealth().status, 'ok');
  assert.match(gateway.getHealth().history.state.message, /EISDIR/u);

  assert.equal(gateway.submitAction({ id: 'p1', type: 'poke' }).statusCode, 202);
  assert.deepEqual(await tick(), { ran: true, failed: false });
  assert.equal(state().snapshot.simulatedSeconds, 60);
  assert.equal(state().actions.p1.status, 'applied');
  assert.equal(gateway.getHealth().heartbeat.consecutiveFailures, 0);
  assert.deepEqual(await tick(), { ran: true, failed: false });
  const [first] = gateway.getNotifications();
  assert.match(gateway.getHealth().history.notifications.message, /EISDIR/u);
  assert.deepEqual(gateway.ackNotification(first.id), { id: first.id, acked: true });
  assert.deepEqual(state().notifications, []);

  rmSync(stateLog, { recursive: true });
  rmSync(notificationLog, { recursive: true });
  await tick();
  await tick();
  assert.deepEqual(gateway.getHealth().history, { state: null, notifications: null });
  const [second] = gateway.getNotifications();
  gateway.ackNotification(second.id, { messageId: 'm2' });

  const savedHistory = join(logDir, 'notification-history.backup');
  renameSync(notificationLog, savedHistory);
  mkdirSync(notificationLog);
  assert.throws(() => gateway.confirmNotificationInserted({ messageId: 'm2' }), /EISDIR/u);
  rmSync(notificationLog, { recursive: true });
  renameSync(savedHistory, notificationLog);
  assert.equal(gateway.getNotificationHistory()[0].status, 'acked');
  assert.equal(gateway.confirmNotificationInserted({ messageId: 'm2' }).alreadyInserted, false);
  assert.equal(gateway.getNotificationHistory()[0].status, 'inserted');
  assert.equal(gateway.getHealth().history.notifications, null);
});

test('logs/ records state deltas and notification lifecycle and rolls at configured bounds', async (t) => {
  const { dir, started } = makeGatewayFixture(t);
  writeFileSync(join(dir, 'ticker.mjs'), tickerModuleSource());
  writeFileSync(join(dir, 'quiet.mjs'), quietModuleSource());
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./ticker.mjs', './quiet.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));
  const statePath = join(dir, 'body-state.json');

  let clock = 1_760_000_000_000;
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => clock,
    maxStateHistory: 3,
    maxNotificationHistory: 2,
  });
  started.push(gateway);
  const info = await gateway.ready;

  const logsDir = join(dir, 'logs', 'by-state', 'body-state.json');
  const stateLogPath = join(logsDir, 'state-history.jsonl');
  const notificationLogPath = join(logsDir, 'notification-history.json');
  assert.equal(existsSync(stateLogPath), true);
  assert.equal(existsSync(notificationLogPath), false);

  let stateHistory = gateway.getStateHistory();
  assert.equal(stateHistory.length, 1);
  assert.equal(stateHistory[0].reason, 'boot');
  assert.equal(stateHistory[0].simulatedSeconds, 0);
  assert.deepEqual(stateHistory[0].changedParts.quiet, { level: 1 });

  const poke = await fetch(`${info.url}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'p1', type: 'poke' }),
  });
  assert.equal(poke.status, 202);
  clock += 60_000;
  await gateway.tick();

  clock += 60_000;
  await gateway.tick();

  stateHistory = gateway.getStateHistory();
  assert.equal(stateHistory.length, 3);
  assert.equal(stateHistory[1].reason, 'heartbeat');
  assert.deepEqual(stateHistory[1].actionIds, ['p1']);
  assert.deepEqual(stateHistory[1].changedParts, { ticker: { ticks: 1, pokes: 1 } });
  assert.equal(Object.hasOwn(stateHistory[1].changedParts, 'quiet'), false);
  assert.deepEqual(stateHistory[2].changedParts, { ticker: { ticks: 2 } });

  // Notifications logged on commit -> ack -> receipt
  const pending = await (await fetch(`${info.url}/notifications`)).json();
  assert.equal(pending.length, 1);
  const n1 = pending[0];

  let notifHistory = gateway.getNotificationHistory();
  assert.equal(notifHistory.length, 1);
  assert.equal(notifHistory[0].id, n1.id);
  assert.equal(notifHistory[0].status, 'queued');
  assert.equal(notifHistory[0].messageId, null);

  clock += 1_000;
  const ack = await fetch(`${info.url}/notifications/ack`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: n1.id, messageId: 'msg-1' }),
  });
  assert.equal(ack.status, 200);
  assert.deepEqual(await ack.json(), { id: n1.id, acked: true });

  notifHistory = gateway.getNotificationHistory();
  assert.equal(notifHistory[0].status, 'acked');
  assert.equal(notifHistory[0].messageId, 'msg-1');
  assert.equal(notifHistory[0].ackedAtWallTimeMs, clock);
  assert.equal(notifHistory[0].insertedAtWallTimeMs, null);

  clock += 500;
  const receipt = await fetch(`${info.url}/notifications/receipt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId: 'msg-1' }),
  });
  assert.equal(receipt.status, 200);
  const receiptJson = await receipt.json();
  assert.equal(receiptJson.matched, true);
  assert.equal(receiptJson.notificationId, n1.id);
  assert.equal(receiptJson.insertedAtWallTimeMs, clock);

  notifHistory = gateway.getNotificationHistory();
  assert.equal(notifHistory[0].status, 'inserted');
  assert.equal(notifHistory[0].insertedAtWallTimeMs, clock);

  // Unknown ACKs must not pollute notification history
  const unknownAck = await fetch(`${info.url}/notifications/ack`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'does-not-exist' }),
  });
  assert.deepEqual(await unknownAck.json(), { id: 'does-not-exist', acked: false });
  assert.equal(gateway.getNotificationHistory().length, 1);

  // HTTP /logs/state & /logs/notifications respect ?limit and validate bad limit
  const limitedState = await (await fetch(`${info.url}/logs/state?limit=1`)).json();
  assert.equal(limitedState.entries.length, 1);
  assert.equal(limitedState.entries[0].simulatedSeconds, 120);
  assert.equal((await fetch(`${info.url}/logs/state?limit=0`)).status, 400);
  assert.equal((await fetch(`${info.url}/logs/notifications?limit=abc`)).status, 400);

  // Advance enough ticks to trigger rolling compaction (>= 2 * maxStateHistory = 6)
  for (let i = 0; i < 6; i++) {
    clock += 60_000;
    await gateway.tick();
  }
  const rawLines = readFileSync(join(logsDir, 'state-history.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.ok(rawLines.length <= 5, `expected compacted line count < 6, got ${rawLines.length}`);
  assert.equal(gateway.getStateHistory().length, 3);
  assert.equal(gateway.getNotificationHistory().length, 2);

  // Restart does not emit duplicate state entry when nothing changed on boot
  await gateway.stop();
  const restarted = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => clock,
    maxStateHistory: 3,
    maxNotificationHistory: 2,
  });
  started.push(restarted);
  await restarted.ready;
  assert.equal(restarted.getStateHistory().length, 3);
  assert.equal(restarted.getStateHistory().at(-1).simulatedSeconds, 480);
  assert.equal(restarted.getNotificationHistory().length, 2);
});

test('same-directory checkpoints keep state and notification history separate across restarts', async (t) => {
  const { dir, started } = makeGatewayFixture(t);
  t.mock.method(console, 'log', () => {});
  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(join(dir, 'ticker.mjs'), tickerModuleSource());
  writeFileSync(manifestPath, JSON.stringify({ scripts: ['./ticker.mjs'], catchUpMinutes: 0 }));
  const legacyLogDir = join(dir, 'logs');
  mkdirSync(legacyLogDir);
  const legacyLog = join(legacyLogDir, 'state-history.jsonl');
  const legacyEntry = '{"actionIds":["legacy-unknown"]}\n';
  writeFileSync(legacyLog, legacyEntry);

  let clock = 0;
  async function boot(name) {
    const gateway = startGateway({
      manifestPath, statePath: join(dir, name === 'alice' ? 'alice.json' : 'alice.json.tmp'), port: 0,
      autoTick: false, now: () => clock, legacyStatePath: null,
    });
    started.push(gateway);
    const { url } = await gateway.ready;
    return { gateway, url };
  }
  async function entries({ url }, type) {
    const response = await fetch(`${url}/logs/${type}`);
    assert.equal(response.status, 200);
    return (await response.json()).entries;
  }

  const names = ['alice', 'bob'];
  const bodies = await Promise.all(names.map(boot));
  for (const [index, { gateway }] of bodies.entries()) {
    assert.deepEqual(gateway.getNotificationHistory(), []);
    assert.equal(gateway.submitAction({ id: names[index], type: 'poke' }).statusCode, 202);
  }
  for (let round = 0; round < 2; round++) {
    clock += 60_000;
    for (const { gateway } of bodies) await gateway.tick();
  }
  const noticeIds = bodies.map(({ gateway }) => gateway.getNotifications()[0].id);
  assert.notEqual(...noticeIds);

  async function assertIsolated(gateways) {
    for (const [index, body] of gateways.entries()) {
      assert.equal(body.gateway.getReceipt(names[index]).status, 'applied');
      assert.equal(body.gateway.getState().parts.ticker.pokes, 1);
      assert.deepEqual((await entries(body, 'state')).flatMap(({ actionIds }) => actionIds), [names[index]]);
      assert.deepEqual((await entries(body, 'notifications')).map(({ id }) => id), [noticeIds[index]]);
    }
  }
  await assertIsolated(bodies);
  await Promise.all(bodies.map(({ gateway }) => gateway.stop()));
  await assertIsolated(await Promise.all(names.map(boot)));
  assert.equal(readFileSync(legacyLog, 'utf8'), legacyEntry);
});

test('logs/ state-history is skipped when a heartbeat commit fails and catchUp logs delta', async (t) => {
  const { dir, started } = makeGatewayFixture(t);

  const modulePath = join(dir, 'flaky.mjs');
  writeFileSync(modulePath, `
export const id = 'flaky';
export const actionTypes = [];
export const initialState = { count: 0, blob: '' };
export const fields = {
  count: { unit: '1', mode: 'absolute' },
  blob: { unit: '1', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read('flaky') ?? initialState;
  if (prev.count === 1) {
    io.write({ count: 2, blob: 'x'.repeat(2500) });
    return;
  }
  io.write({ count: prev.count + 1, blob: '' });
}
`);
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./flaky.mjs'],
    catchUpMinutes: 5,
    scriptTimeoutMs: 2000,
  }));
  const statePath = join(dir, 'body-state.json');
  let clock = 60_000;
  writeFileSync(statePath, JSON.stringify(checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts: { flaky: { count: 0, blob: '' } },
  })));

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  const gw = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => clock,
    maxCheckpointBytes: 2048,
  });
  started.push(gw);
  await gw.ready;

  // Boot ran 1 catch-up tick (failed at tick 2 because blob exceeded 2048 -> catchUpError at count=1)
  const historyBeforeFail = gw.getStateHistory();
  assert.equal(historyBeforeFail.length, 1);
  assert.equal(historyBeforeFail[0].reason, 'catch-up');
  assert.equal(historyBeforeFail[0].simulatedSeconds, 60);
  assert.deepEqual(historyBeforeFail[0].changedParts, { flaky: { count: 1 } });

  // Online tick also fails CHECKPOINT_TOO_LARGE -> must not write to logs/
  const outcome = await gw.tick();
  assert.equal(outcome.failed, true);
  assert.equal(gw.getStateHistory().length, 1);
});

test('sync pre-ack receipt via ackNotification metadata marks notification inserted immediately', async (t) => {
  const { dir, started } = makeGatewayFixture(t);
  const modulePath = join(dir, 'quiet.mjs');
  writeFileSync(modulePath, quietModuleSource());
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./quiet.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));
  const statePath = join(dir, 'state', 'body-state.json');
  mkdirSync(join(dir, 'state'), { recursive: true });
  writeFileSync(statePath, JSON.stringify(checkpoint({
    wallTimeMs: 1_000,
    notifications: [{
      id: 'pre-seeded-n1',
      mode: 'context',
      sessionId: 's1',
      text: '已存在于存档的通知。',
      createdAtSimulatedSeconds: 60,
      createdAtWallTimeMs: 1_000,
    }],
  })));

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  const gw = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => 2_000 });
  started.push(gw);
  await gw.ready;

  const ack = gw.ackNotification('pre-seeded-n1', {
    messageId: 'msg-pre-1',
    insertedAtWallTimeMs: 1_950,
  });
  assert.deepEqual(ack, { id: 'pre-seeded-n1', acked: true });

  const history = gw.getNotificationHistory();
  assert.equal(history.length, 1);
  assert.equal(history[0].id, 'pre-seeded-n1');
  assert.equal(history[0].status, 'inserted');
  assert.equal(history[0].messageId, 'msg-pre-1');
  assert.equal(history[0].insertedAtWallTimeMs, 1_950);
  assert.equal(history[0].ackedAtWallTimeMs, 2_000);
});

function readDiskJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('state-history cache preserves 999->1000->500 semantics across limit=1/120/500/800 and raw HTTP JSON matches', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'body-state.json');
  let clock = 1_760_000_000_000;
  const store = createBodyLogStore({
    statePath,
    now: () => clock,
    maxStateEntries: 500,
    immutableSnapshots: true,
  });

  // Append 999 entries (no rotation yet; file has 999 lines)
  for (let i = 1; i <= 999; i += 1) {
    clock += 60_000;
    const written = store.recordStateCommit({
      wallTimeMs: clock,
      snapshot: { simulatedSeconds: i * 60, parts: { ticker: { ticks: i, note: `step-${i}` } } },
    }, { reason: i === 1 ? 'boot' : 'heartbeat' });
    assert.equal(written, true);
  }

  const diskAt999 = readDiskJsonl(store.stateHistoryPath);
  assert.equal(diskAt999.length, 999);
  const statsAt999 = store.getStateCacheStats();
  assert.equal(statsAt999.valid, true);
  assert.equal(statsAt999.completeFromStart, true);
  assert.equal(statsAt999.cachedEntries, 999);
  assert.equal(statsAt999.maxCachedEntries, 1000);
  assert.ok(statsAt999.cachedBytes <= statsAt999.maxCacheBytes);
  assert.equal(statsAt999.diskFallbacks, 0);

  for (const limit of [1, 120, 500, 800]) {
    const expected = diskAt999.slice(-limit);
    const actual = store.getStateHistory({ limit });
    assert.equal(actual.length, limit);
    assert.deepEqual(actual, expected);

    const rawBuf = store.getStateHistoryJson({ limit });
    assert.ok(Buffer.isBuffer(rawBuf), `expected raw JSON buffer hit for limit=${limit}`);
    assert.equal(rawBuf.toString('utf8'), JSON.stringify({ entries: expected }));
  }
  assert.equal(store.getStateCacheStats().diskFallbacks, 0);
  assert.ok(store.getStateCacheStats().cacheHits >= 8);

  // Commit #1000 triggers rotation: 1000 -> 500 served from cache without disk fallback
  clock += 60_000;
  store.recordStateCommit({
    wallTimeMs: clock,
    snapshot: { simulatedSeconds: 1000 * 60, parts: { ticker: { ticks: 1000, note: 'step-1000' } } },
  }, { reason: 'heartbeat' });

  const diskAt500 = readDiskJsonl(store.stateHistoryPath);
  assert.equal(diskAt500.length, 500);
  assert.equal(diskAt500[0].simulatedSeconds, 501 * 60);
  assert.equal(diskAt500.at(-1).simulatedSeconds, 1000 * 60);
  const statsAt500 = store.getStateCacheStats();
  assert.equal(statsAt500.valid, true);
  assert.equal(statsAt500.completeFromStart, true);
  assert.equal(statsAt500.cachedEntries, 500);
  assert.equal(statsAt500.diskFallbacks, 0);

  for (const [limit, expectedLen] of [[1, 1], [120, 120], [500, 500], [800, 500]]) {
    const expected = diskAt500.slice(-limit);
    const actual = store.getStateHistory({ limit });
    assert.equal(actual.length, expectedLen);
    assert.deepEqual(actual, expected);

    const rawBuf = store.getStateHistoryJson({ limit });
    assert.ok(Buffer.isBuffer(rawBuf));
    assert.equal(rawBuf.toString('utf8'), JSON.stringify({ entries: expected }));
  }
  assert.equal(store.getStateCacheStats().diskFallbacks, 0);
});

test('state-history cache enforces byte budget and falls back cleanly to disk on queries, rotation, and zero budget', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'body-state.json');
  let clock = 1_760_000_000_000;

  // Small byte cap: holds only a few entries (~220 bytes/line -> ~5 lines max), far below maxStateEntries=20
  const maxStateCacheBytes = 1200;
  const store = createBodyLogStore({
    statePath,
    now: () => clock,
    maxStateEntries: 20,
    maxStateCacheBytes,
  });

  // Commit 39 entries (just before rotation at 40)
  for (let i = 1; i <= 39; i += 1) {
    clock += 60_000;
    store.recordStateCommit({
      wallTimeMs: clock,
      snapshot: { simulatedSeconds: i * 60, parts: { ticker: { ticks: i, pad: 'x'.repeat(80) } } },
    });
    const stats = store.getStateCacheStats();
    assert.ok(stats.cachedBytes <= maxStateCacheBytes, `cachedBytes ${stats.cachedBytes} exceeded ${maxStateCacheBytes}`);
  }

  const diskAt39 = readDiskJsonl(store.stateHistoryPath);
  assert.equal(diskAt39.length, 39);
  const statsBeforeQuery = store.getStateCacheStats();
  assert.equal(statsBeforeQuery.completeFromStart, false);
  assert.ok(statsBeforeQuery.cachedEntries > 0 && statsBeforeQuery.cachedEntries < 20);

  // Small in-range query hits cache
  const hitsBefore = statsBeforeQuery.cacheHits;
  assert.deepEqual(store.getStateHistory({ limit: 1 }), diskAt39.slice(-1));
  assert.equal(store.getStateCacheStats().cacheHits, hitsBefore + 1);
  assert.equal(store.getStateCacheStats().diskFallbacks, 0);

  // Out-of-range query falls back to disk while keeping cache strictly bounded
  const all35 = store.getStateHistory({ limit: 35 });
  assert.equal(all35.length, 35);
  assert.deepEqual(all35, diskAt39.slice(-35));
  assert.equal(store.getStateCacheStats().diskFallbacks, 1);
  assert.ok(store.getStateCacheStats().cachedBytes <= maxStateCacheBytes);
  // Raw JSON shortcut returns null for out-of-range cached slice so HTTP falls back cleanly
  assert.equal(store.getStateHistoryJson({ limit: 35 }), null);

  // Commit #40 triggers rotation: cache has < 20 entries so rotation falls back to disk and trims 40 -> 20
  clock += 60_000;
  store.recordStateCommit({
    wallTimeMs: clock,
    snapshot: { simulatedSeconds: 40 * 60, parts: { ticker: { ticks: 40, pad: 'x'.repeat(80) } } },
  });
  const diskAt20 = readDiskJsonl(store.stateHistoryPath);
  assert.equal(diskAt20.length, 20);
  assert.equal(diskAt20[0].simulatedSeconds, 21 * 60);
  assert.equal(diskAt20.at(-1).simulatedSeconds, 40 * 60);
  assert.equal(store.getStateCacheStats().diskFallbacks, 2);
  assert.ok(store.getStateCacheStats().cachedBytes <= maxStateCacheBytes);
  assert.deepEqual(store.getStateHistory({ limit: 20 }), diskAt20);

  // Zero-byte cache budget disables caching completely without breaking queries or rotation
  const zeroStore = createBodyLogStore({
    statePath: join(dir, 'zero-cache.json'),
    now: () => clock,
    maxStateEntries: 3,
    maxStateCacheBytes: 0,
  });
  for (let i = 1; i <= 7; i += 1) {
    clock += 60_000;
    zeroStore.recordStateCommit({
      wallTimeMs: clock,
      snapshot: { simulatedSeconds: i * 60, parts: { ticker: { ticks: i } } },
    });
    assert.equal(zeroStore.getStateCacheStats().cachedBytes, 0);
    assert.equal(zeroStore.getStateCacheStats().cachedEntries, 0);
  }
  const zeroDisk = readDiskJsonl(zeroStore.stateHistoryPath);
  assert.equal(zeroDisk.length, 4);
  assert.deepEqual(zeroStore.getStateHistory({ limit: 10 }), zeroDisk);
});

test('state-history cache handles restarts, external file mutations, directory deletion, and write-failure invalidation', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const statePath = join(dir, 'body-state.json');
  let clock = 1_760_000_000_000;

  // 1. Seed 9 entries (maxStateEntries=5 -> rotates at 10)
  const first = createBodyLogStore({ statePath, now: () => clock, maxStateEntries: 5 });
  for (let i = 1; i <= 9; i += 1) {
    clock += 60_000;
    first.recordStateCommit({
      wallTimeMs: clock,
      snapshot: { simulatedSeconds: i * 60, parts: { ticker: { ticks: i } } },
    });
  }
  assert.equal(readDiskJsonl(first.stateHistoryPath).length, 9);

  // 2. Restart (read before write): serves all 9 entries from disk then caches them; disk lines are not raw-spliced
  const restartedRead = createBodyLogStore({ statePath, now: () => clock, maxStateEntries: 5 });
  assert.equal(restartedRead.getStateHistoryJson({ limit: 8 }), null);
  const readAfterRestart = restartedRead.getStateHistory({ limit: 8 });
  assert.equal(readAfterRestart.length, 8);
  assert.equal(readAfterRestart[0].simulatedSeconds, 2 * 60);
  assert.equal(readAfterRestart.at(-1).simulatedSeconds, 9 * 60);
  assert.equal(restartedRead.getStateCacheStats().valid, true);
  assert.equal(restartedRead.getStateCacheStats().cachedEntries, 9);

  // 3. Restart (write before read): commit #10 triggers exact 9->10->5 rotation across restart
  const restartedWrite = createBodyLogStore({ statePath, now: () => clock, maxStateEntries: 5 });
  restartedWrite.seedBaseline({ simulatedSeconds: 9 * 60, parts: { ticker: { ticks: 9 } } });
  clock += 60_000;
  restartedWrite.recordStateCommit({
    wallTimeMs: clock,
    snapshot: { simulatedSeconds: 10 * 60, parts: { ticker: { ticks: 10 } } },
  });
  const afterRestartRot = readDiskJsonl(restartedWrite.stateHistoryPath);
  assert.equal(afterRestartRot.length, 5);
  assert.equal(afterRestartRot[0].simulatedSeconds, 6 * 60);
  assert.equal(afterRestartRot.at(-1).simulatedSeconds, 10 * 60);
  assert.deepEqual(restartedWrite.getStateHistory({ limit: 10 }), afterRestartRot);

  // 4. External in-place overwrite with same byte length is detected via stat mtimeNs/size
  const currentRaw = readFileSync(restartedWrite.stateHistoryPath, 'utf8');
  const modifiedRaw = currentRaw.replace('"ticks":10', '"ticks":99');
  assert.equal(Buffer.byteLength(modifiedRaw, 'utf8'), Buffer.byteLength(currentRaw, 'utf8'));
  writeFileSync(restartedWrite.stateHistoryPath, modifiedRaw, 'utf8');
  const afterExternalOverwrite = restartedWrite.getStateHistory({ limit: 1 });
  assert.equal(afterExternalOverwrite[0].changedParts.ticker.ticks, 99);

  // 5. External file deletion returns [] and invalidates cache
  rmSync(restartedWrite.stateHistoryPath, { force: true });
  assert.deepEqual(restartedWrite.getStateHistory({ limit: 5 }), []);
  assert.equal(restartedWrite.getStateCacheStats().valid, false);

  // 6. External log directory removal is recreated seamlessly on next append
  rmSync(resolveBodyLogDir(statePath), { recursive: true, force: true });
  clock += 60_000;
  restartedWrite.recordStateCommit({
    wallTimeMs: clock,
    snapshot: { simulatedSeconds: 11 * 60, parts: { ticker: { ticks: 11 } } },
  });
  assert.equal(restartedWrite.getErrors().state, null);
  assert.equal(restartedWrite.getStateHistory({ limit: 5 }).length, 1);

  // 7. Write failure (EISDIR) invalidates state cache, records historyErrors.state without throwing, and recovers
  rmSync(restartedWrite.stateHistoryPath, { force: true });
  mkdirSync(restartedWrite.stateHistoryPath);
  clock += 60_000;
  assert.doesNotThrow(() => {
    restartedWrite.recordStateCommit({
      wallTimeMs: clock,
      snapshot: { simulatedSeconds: 12 * 60, parts: { ticker: { ticks: 12 } } },
    });
  });
  assert.match(restartedWrite.getErrors().state.message, /EISDIR/u);
  assert.equal(restartedWrite.getStateCacheStats().valid, false);
  assert.equal(restartedWrite.getStateCacheStats().cachedEntries, 0);
  rmSync(restartedWrite.stateHistoryPath, { recursive: true, force: true });
  clock += 60_000;
  restartedWrite.recordStateCommit({
    wallTimeMs: clock,
    snapshot: { simulatedSeconds: 13 * 60, parts: { ticker: { ticks: 13 } } },
  });
  assert.equal(restartedWrite.getErrors().state, null);
  assert.equal(restartedWrite.getStateHistory({ limit: 5 }).at(-1).changedParts.ticker.ticks, 13);

  // 8. Default immutableSnapshots=false protects baseline against caller mutation
  const mutableStore = createBodyLogStore({ statePath: join(dir, 'mutable.json'), now: () => clock });
  const sharedSnap = { simulatedSeconds: 60, parts: { ticker: { ticks: 1 } } };
  mutableStore.recordStateCommit({ wallTimeMs: clock, snapshot: sharedSnap });
  sharedSnap.parts.ticker.ticks = 2; // mutate caller object in place
  clock += 60_000;
  const wroteAfterMutation = mutableStore.recordStateCommit({
    wallTimeMs: clock,
    snapshot: { simulatedSeconds: 120, parts: { ticker: { ticks: 2 } } },
  });
  assert.equal(wroteAfterMutation, true);
  assert.equal(mutableStore.getStateHistory({ limit: 5 }).at(-1).changedParts.ticker.ticks, 2);
});

test('notification history keeps separate error contracts for queued, ack, and required receipt confirmation', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const statePath = join(dir, 'body-state.json');
  let clock = 1_760_000_000_000;
  const store = createBodyLogStore({ statePath, now: () => clock, maxNotificationEntries: 5 });

  // Seed one committed queued + acked notification
  store.recordNotificationsQueued([{
    id: 'n1',
    mode: 'context',
    sessionId: 's1',
    text: 'hello',
    createdAtSimulatedSeconds: 60,
    createdAtWallTimeMs: clock,
  }]);
  store.recordNotificationAck({ id: 'n1' }, { messageId: 'm1', ackedAtWallTimeMs: clock + 10 });
  assert.equal(store.getErrors().notifications, null);

  // Replace notification file with directory to force EISDIR
  const backup = `${store.notificationHistoryPath}.bak`;
  renameSync(store.notificationHistoryPath, backup);
  mkdirSync(store.notificationHistoryPath);

  // Queued and ACK failures are swallowed and recorded in historyErrors.notifications
  assert.doesNotThrow(() => store.recordNotificationsQueued([{ id: 'n2', mode: 'wake', sessionId: 's1', text: 'x' }]));
  assert.match(store.getErrors().notifications.message, /EISDIR/u);

  assert.doesNotThrow(() => store.recordNotificationAck({ id: 'n2' }, { messageId: 'm2' }));
  assert.match(store.getErrors().notifications.message, /EISDIR/u);

  // Insertion confirmation failure MUST rethrow and record historyErrors.notifications
  assert.throws(() => store.recordNotificationInserted({ messageId: 'm1' }), /EISDIR/u);
  assert.match(store.getErrors().notifications.message, /EISDIR/u);

  // Restore committed file: memory cache was invalidated so n1 reloads cleanly as 'acked' and insert succeeds
  rmSync(store.notificationHistoryPath, { recursive: true, force: true });
  renameSync(backup, store.notificationHistoryPath);
  const reloaded = store.getNotificationHistory();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].id, 'n1');
  assert.equal(reloaded[0].status, 'acked');

  const receipt = store.recordNotificationInserted({ messageId: 'm1', insertedAtWallTimeMs: clock + 20 });
  assert.equal(receipt.matched, true);
  assert.equal(receipt.alreadyInserted, false);
  assert.equal(store.getErrors().notifications, null);
  assert.equal(store.getNotificationHistory()[0].status, 'inserted');
});
