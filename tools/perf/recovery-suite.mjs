import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStepClock, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_START_WALL_TIME_MS } from './clock-rng.mjs';
import { DEFAULT_REPO_ROOT, DEFAULT_TEMP_ROOT, prepareIsolatedTempRoot } from './harness.mjs';

const SIGKILL_CHILD = fileURLToPath(new URL('./sigkill-child.mjs', import.meta.url));

function silenceConsole() {
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  return () => {
    console.log = orig.log;
    console.warn = orig.warn;
    console.error = orig.error;
  };
}

function writeSyntheticFixture(dir, { modules, extraModules = {}, startupScripts = [], catchUpMinutes = 0, scriptTimeoutMs = 2000 }) {
  const modDir = join(dir, 'modules');
  mkdirSync(modDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  for (const [name, source] of Object.entries({ ...modules, ...extraModules })) {
    writeFileSync(join(modDir, name), source);
  }
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts,
    scripts: Object.keys(modules).map((name) => `./modules/${name}`),
    catchUpMinutes,
    scriptTimeoutMs,
  }, null, 2));
  return manifestPath;
}

function waitForJsonLine(stream, predicate, timeoutMs = 15_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    let buffer = '';
    const timer = setTimeout(() => rejectPromise(new Error('Timed out waiting for child JSON line')), timeoutMs);
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith('{')) {
          try {
            const msg = JSON.parse(line);
            if (predicate(msg)) {
              clearTimeout(timer);
              stream.off('data', onData);
              resolvePromise(msg);
              return;
            }
          } catch {
            // Ignore non-JSON lines.
          }
        }
        nl = buffer.indexOf('\n');
      }
    };
    stream.on('data', onData);
    stream.once('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
  });
}

async function runScriptThrowAndTimeoutScenario(startGateway, tempRoot) {
  const dir = prepareIsolatedTempRoot(tempRoot, 'perf-rec-throw-');
  const restore = silenceConsole();
  const flagThrow = join(dir, 'throw.flag');
  const flagHang = join(dir, 'hang.flag');
  let gwThrow = null;
  let gwControl = null;
  let gwTimeout = null;
  try {
    const buildModules = (flagFile, mode) => ({
      'source.mjs': `
        import { existsSync, writeFileSync } from 'node:fs';
        export const id = 'src';
        export const actionTypes = ['inc'];
        export const fields = { pool: { unit: '1', mode: 'absolute', transferOut: ['dst.pool'] } };
        export const initialState = { pool: 100 };
        export function heartbeat(io) {
          const prev = io.read('src')?.pool ?? 100;
          const bump = io.actions.some((a) => a.type === 'inc') ? 10 : 0;
          const next = prev + bump;
          io.write({ pool: next });
          io.transfer('src', 'pool', 'dst', 'pool', 5);
          if (io.boundSessionId && bump > 0) {
            io.notify({ mode: 'context', sessionId: io.boundSessionId, text: 'bumped' });
          }
          if (${JSON.stringify(mode)} === 'throw' && !existsSync(${JSON.stringify(flagFile)})) {
            writeFileSync(${JSON.stringify(flagFile)}, '1');
            throw new Error('synthetic throw rollback');
          }
          if (${JSON.stringify(mode)} === 'hang' && !existsSync(${JSON.stringify(flagFile)})) {
            writeFileSync(${JSON.stringify(flagFile)}, '1');
            return new Promise(() => {});
          }
        }
      `,
      'dst.mjs': `
        export const id = 'dst';
        export const fields = { pool: { unit: '1', mode: 'absolute', transferIn: ['src.pool'] } };
        export const initialState = { pool: 0 };
        export function heartbeat(io) {
          io.write({ pool: io.read('dst')?.pool ?? 0 });
        }
      `,
    });

    const throwDir = join(dir, 'throw');
    const controlDir = join(dir, 'control');
    const timeoutDir = join(dir, 'timeout');
    mkdirSync(throwDir, { recursive: true });
    mkdirSync(controlDir, { recursive: true });
    mkdirSync(timeoutDir, { recursive: true });

    const throwManifest = writeSyntheticFixture(throwDir, { modules: buildModules(flagThrow, 'throw') });
    const controlManifest = writeSyntheticFixture(controlDir, { modules: buildModules(flagThrow, 'clean') });
    const timeoutManifest = writeSyntheticFixture(timeoutDir, { modules: buildModules(flagHang, 'hang'), scriptTimeoutMs: 250 });

    const clockT = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    const clockC = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    const clockH = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });

    gwThrow = startGateway({ manifestPath: throwManifest, statePath: join(throwDir, 'state/body-state.json'), port: 0, autoTick: false, legacyStatePath: null, now: clockT.now });
    gwControl = startGateway({ manifestPath: controlManifest, statePath: join(controlDir, 'state/body-state.json'), port: 0, autoTick: false, legacyStatePath: null, now: clockC.now });
    gwTimeout = startGateway({ manifestPath: timeoutManifest, statePath: join(timeoutDir, 'state/body-state.json'), port: 0, autoTick: false, legacyStatePath: null, now: clockH.now });
    await Promise.all([gwThrow.ready, gwControl.ready, gwTimeout.ready]);
    gwThrow.bindSession('s1');
    gwControl.bindSession('s1');
    gwTimeout.bindSession('s1');

    gwThrow.submitAction({ id: 'a1', type: 'inc', sessionId: 's1' });
    gwControl.submitAction({ id: 'a1', type: 'inc', sessionId: 's1' });
    gwTimeout.submitAction({ id: 'a1', type: 'inc', sessionId: 's1' });

    clockT.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    clockC.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    clockH.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);

    const throwFail = await gwThrow.tick();
    const timeoutFail = await gwTimeout.tick();
    const afterThrowFail = gwThrow.getSnapshot();
    const afterTimeoutFail = gwTimeout.getSnapshot();
    const throwHistAfterFail = gwThrow.getStateHistory({ limit: 50 }).length;
    const throwNotifsAfterFail = gwThrow.getNotifications().length;
    const throwGraphAfterFail = gwThrow.getGraph().generatedFrom.observedRounds;

    const throwRetry = await gwThrow.tick();
    const timeoutRetry = await gwTimeout.tick();
    await gwControl.tick();

    const ok = throwFail.failed === true
      && timeoutFail.failed === true
      && afterThrowFail.parts.src.pool === 100
      && afterThrowFail.parts.dst.pool === 0
      && afterTimeoutFail.parts.src.pool === 100
      && throwNotifsAfterFail === 0
      && throwGraphAfterFail === 0
      && throwRetry.failed === false
      && timeoutRetry.failed === false
      && gwThrow.getSnapshot().parts.src.pool === gwControl.getSnapshot().parts.src.pool
      && gwThrow.getSnapshot().parts.dst.pool === gwControl.getSnapshot().parts.dst.pool
      && gwTimeout.getSnapshot().parts.src.pool === gwControl.getSnapshot().parts.src.pool
      && gwThrow.getNotifications().length === 1
      && gwThrow.getReceipt('a1')?.status === 'applied'
      && gwThrow.getReceipt('a1')?.attempts === 1
      && gwTimeout.getReceipt('a1')?.status === 'applied';

    return {
      scenario: 'script-throw-and-timeout-rollback',
      passed: ok,
      details: {
        throwFailed: throwFail.failed,
        timeoutFailed: timeoutFail.failed,
        rolledBackSrcPool: afterThrowFail.parts.src.pool,
        rolledBackDstPool: afterThrowFail.parts.dst.pool,
        stateHistoryCountAfterFail: throwHistAfterFail,
        notifsAfterFail: throwNotifsAfterFail,
        graphObservedRoundsAfterFail: throwGraphAfterFail,
        retryAttempts: gwThrow.getReceipt('a1')?.attempts ?? null,
        finalMatchedControl: gwThrow.getSnapshot().parts.src.pool === gwControl.getSnapshot().parts.src.pool,
      },
    };
  } finally {
    await Promise.allSettled([gwThrow?.stop(), gwControl?.stop(), gwTimeout?.stop()]);
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runCommitFailureScenario(startGateway, tempRoot) {
  const dir = prepareIsolatedTempRoot(tempRoot, 'perf-rec-commit-');
  const restore = silenceConsole();
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  let gateway = null;
  try {
    const manifestPath = writeSyntheticFixture(dir, {
      modules: {
        'counter.mjs': `
          export const id = 'counter';
          export const fields = { n: { unit: '1', mode: 'absolute' } };
          export const initialState = { n: 0 };
          export function heartbeat(io) { io.write({ n: (io.read('counter')?.n ?? 0) + 1 }); }
        `,
      },
    });
    const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    const statePath = join(stateDir, 'body-state.json');
    gateway = startGateway({ manifestPath, statePath, port: 0, autoTick: false, legacyStatePath: null, now: clock.now });
    await gateway.ready;

    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    const r1 = await gateway.tick();
    const beforeFail = gateway.getSnapshot();
    const histBefore = gateway.getStateHistory({ limit: 50 }).length;

    // Make stateDir read-only to trigger real checkpoint write failure during commit.
    chmodSync(stateDir, 0o555);
    let r2;
    try {
      clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
      r2 = await gateway.tick();
    } finally {
      chmodSync(stateDir, 0o755);
    }
    const afterFail = gateway.getSnapshot();
    const histAfterFail = gateway.getStateHistory({ limit: 50 }).length;

    const r3 = await gateway.tick();
    const afterRecover = gateway.getSnapshot();
    const ok = r1.failed === false
      && r2.failed === true
      && afterFail.parts.counter.n === beforeFail.parts.counter.n
      && histAfterFail === histBefore
      && r3.failed === false
      && afterRecover.parts.counter.n === beforeFail.parts.counter.n + 1;

    return {
      scenario: 'commit-failure-rollback',
      passed: ok,
      details: {
        firstTickFailed: r1.failed,
        commitFailTickFailed: r2.failed,
        statePreservedAtFail: afterFail.parts.counter.n === beforeFail.parts.counter.n,
        historyUnchangedAtFail: histAfterFail === histBefore,
        recoveredTickFailed: r3.failed,
        recoveredValue: afterRecover.parts.counter.n,
        note: process.getuid?.() === 0 ? 'Warning: running as root bypasses chmod 0o555.' : null,
      },
    };
  } finally {
    try { chmodSync(stateDir, 0o755); } catch {}
    await gateway?.stop().catch(() => {});
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runSigkillActiveBatchScenario(gatewayPath, startGateway, tempRoot) {
  const dir = prepareIsolatedTempRoot(tempRoot, 'perf-rec-sigkill-');
  const restore = silenceConsole();
  let child = null;
  let takeover = null;
  let control = null;
  try {
    const flagPath = join(dir, 'in-worker.flag');
    const statePath = join(dir, 'state/body-state.json');
    const controlDir = join(dir, 'control');
    mkdirSync(controlDir, { recursive: true });
    const stalledManifest = writeSyntheticFixture(dir, {
      modules: {
        'bump.mjs': `
          import { writeFileSync } from 'node:fs';
          export const id = 'bump';
          export const actionTypes = ['bump'];
          export const fields = { value: { unit: '1', mode: 'absolute' } };
          export const initialState = { value: 0 };
          export function heartbeat(io) {
            const delta = io.actions.reduce((s, a) => s + (a.type === 'bump' ? (a.amount ?? 1) : 0), 0);
            io.write({ value: (io.read('bump')?.value ?? 0) + delta });
            writeFileSync(${JSON.stringify(flagPath)}, '1');
            return new Promise(() => {});
          }
        `,
      },
      scriptTimeoutMs: 60_000,
    });
    const cleanSource = `
      export const id = 'bump';
      export const actionTypes = ['bump'];
      export const fields = { value: { unit: '1', mode: 'absolute' } };
      export const initialState = { value: 0 };
      export function heartbeat(io) {
        const delta = io.actions.reduce((s, a) => s + (a.type === 'bump' ? (a.amount ?? 1) : 0), 0);
        io.write({ value: (io.read('bump')?.value ?? 0) + delta });
      }
    `;
    const cleanManifest = writeSyntheticFixture(controlDir, { modules: { 'bump.mjs': cleanSource } });

    child = spawn(
      process.execPath,
      [SIGKILL_CHILD, gatewayPath, stalledManifest, statePath, String(DEFAULT_START_WALL_TIME_MS), 'sig-act-1', flagPath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    await waitForJsonLine(child.stdout, (m) => m.status === 'in_heartbeat');
    const midCrashDisk = JSON.parse(readFileSync(statePath, 'utf8'));
    const activeBatchPresentOnDisk = Boolean(midCrashDisk.activeBatch?.actionIds?.includes('sig-act-1'));

    child.kill('SIGKILL');
    const exitInfo = await new Promise((resolvePromise) => child.once('exit', (code, signal) => resolvePromise({ code, signal })));

    // Rewrite module to clean version on same statePath to simulate restart after crash.
    writeFileSync(join(dir, 'modules/bump.mjs'), cleanSource);
    const clockTakeover = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS + DEFAULT_HEARTBEAT_INTERVAL_MS });
    takeover = startGateway({ manifestPath: stalledManifest, statePath, port: 0, autoTick: false, legacyStatePath: null, now: clockTakeover.now });
    const clockControl = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    control = startGateway({ manifestPath: cleanManifest, statePath: join(controlDir, 'state/body-state.json'), port: 0, autoTick: false, legacyStatePath: null, now: clockControl.now });
    await Promise.all([takeover.ready, control.ready]);

    control.submitAction({ id: 'sig-act-1', type: 'bump', amount: 1 });
    clockControl.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    await control.tick();

    const receiptAfterBoot = takeover.getReceipt('sig-act-1');
    const snapTakeover = takeover.getSnapshot();
    const snapControl = control.getSnapshot();
    const ok = activeBatchPresentOnDisk
      && exitInfo.signal === 'SIGKILL'
      && receiptAfterBoot?.status === 'applied'
      && snapTakeover.parts.bump.value === 1
      && snapTakeover.parts.bump.value === snapControl.parts.bump.value
      && snapTakeover.simulatedSeconds === snapControl.simulatedSeconds;

    return {
      scenario: 'sigkill-activebatch-recovery',
      passed: ok,
      details: {
        activeBatchPresentOnDisk,
        exitSignal: exitInfo.signal,
        receiptStatus: receiptAfterBoot?.status ?? null,
        takeoverValue: snapTakeover.parts.bump.value,
        controlValue: snapControl.parts.bump.value,
        takeoverSimSec: snapTakeover.simulatedSeconds,
      },
    };
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled([takeover?.stop(), control?.stop()]);
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runManagedReloadRollbackScenario(repoRoot, startGateway, tempRoot) {
  const { createManagedBodyRegistry } = await import(pathToFileURL(join(repoRoot, 'gateway/admin/registry.js')).href);
  const dir = prepareIsolatedTempRoot(tempRoot, 'perf-rec-reload-');
  const restore = silenceConsole();
  const statePath = join(dir, 'state/body-state.json');
  const markerPath = join(dir, 'fail-once.marker');
  let registry = null;
  let initialGateway = null;
  try {
    const manifestPath = writeSyntheticFixture(dir, {
      startupScripts: ['./modules/fail-once.mjs'],
      modules: {
        'counter.mjs': `
          export const id = 'counter';
          export const fields = { n: { unit: '1', mode: 'absolute' } };
          export const initialState = { n: 0 };
          export function heartbeat(io) { io.write({ n: (io.read('counter')?.n ?? 0) + 1 }); }
        `,
      },
      extraModules: {
        'fail-once.mjs': `
          import { existsSync, rmSync } from 'node:fs';
          export function initialize() {
            if (existsSync(${JSON.stringify(markerPath)})) {
              rmSync(${JSON.stringify(markerPath)});
              throw new Error('injected reload failure');
            }
            return {};
          }
        `,
      },
    });
    initialGateway = startGateway({
      bodyId: 'main',
      host: { platform: 'standalone', label: 'Standalone' },
      manifestPath,
      statePath,
      port: 0,
      heartbeatIntervalMs: 25,
      autoTick: false,
      legacyStatePath: null,
    });
    await initialGateway.ready;
    registry = createManagedBodyRegistry({
      entries: [{ id: 'main', gateway: initialGateway }],
      specs: [{ id: 'main', statePath, port: 0, manifestPath }],
      rootStatePath: statePath,
      defaultId: 'main',
      hasBodiesConfig: false,
      sessions: {},
      host: { platform: 'standalone', label: 'Standalone' },
      requireBinding: false,
      autoTick: false,
    });
    const updated = await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 72 } });
    writeFileSync(markerPath, '1');
    let caught = null;
    try {
      await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 88 } });
    } catch (error) {
      caught = error;
    }
    const restoredGw = registry.facade.gatewayById('main');
    const restoredWeight = restoredGw?.getConfig()?.profile?.weightKg ?? null;
    const diskWeight = JSON.parse(readFileSync(statePath, 'utf8'))?.profile?.weightKg ?? null;
    const ok = updated.restarted === true
      && caught !== null
      && restoredGw?.getHealth()?.active === true
      && restoredWeight === 72
      && diskWeight === 72;

    return {
      scenario: 'managed-reload-rollback',
      passed: ok,
      details: {
        caughtFailure: Boolean(caught),
        restoredActive: restoredGw?.getHealth()?.active ?? null,
        restoredWeight,
        diskWeight,
      },
    };
  } finally {
    if (registry) await registry.stop().catch(() => {});
    else await initialGateway?.stop().catch(() => {});
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runConcurrentActionsScenario(startGateway, tempRoot) {
  const dir = prepareIsolatedTempRoot(tempRoot, 'perf-rec-conc-');
  const restore = silenceConsole();
  let gateway = null;
  try {
    const manifestPath = writeSyntheticFixture(dir, {
      modules: {
        'log.mjs': `
          export const id = 'log';
          export const actionTypes = ['append'];
          export const fields = { items: { unit: '1', mode: 'absolute' } };
          export const initialState = { items: [] };
          export async function heartbeat(io) {
            await new Promise((r) => setTimeout(r, 80));
            const prev = io.read('log')?.items ?? [];
            const added = io.actions.filter((a) => a.type === 'append').map((a) => a.label);
            io.write({ items: [...prev, ...added] });
          }
        `,
      },
    });
    const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    gateway = startGateway({ manifestPath, statePath: join(dir, 'state/body-state.json'), port: 0, autoTick: false, legacyStatePath: null, now: clock.now });
    await gateway.ready;

    const first = gateway.submitAction({ id: 'dup-1', type: 'append', label: 'A' });
    const dupSame = gateway.submitAction({ id: 'dup-1', type: 'append', label: 'A' });
    const dupConflict = gateway.submitAction({ id: 'dup-1', type: 'append', label: 'X' });

    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    const inFlight = gateway.tick();
    const lateB = gateway.submitAction({ id: 'late-b', type: 'append', label: 'B' });
    const lateC = gateway.submitAction({ id: 'late-c', type: 'append', label: 'C' });
    await inFlight;
    const afterRound1 = gateway.getSnapshot().parts.log.items;

    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    await gateway.tick();
    const afterRound2 = gateway.getSnapshot().parts.log.items;

    const ok = first.statusCode === 202
      && dupSame.statusCode === 200
      && dupConflict.statusCode === 409
      && lateB.statusCode === 202
      && lateC.statusCode === 202
      && JSON.stringify(afterRound1) === JSON.stringify(['A'])
      && JSON.stringify(afterRound2) === JSON.stringify(['A', 'B', 'C']);

    return {
      scenario: 'concurrent-actions-and-idempotency',
      passed: ok,
      details: {
        firstStatus: first.statusCode,
        dupSameStatus: dupSame.statusCode,
        dupConflictStatus: dupConflict.statusCode,
        afterRound1,
        afterRound2,
      },
    };
  } finally {
    await gateway?.stop().catch(() => {});
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runNotificationAckAndInsertScenario(startGateway, tempRoot) {
  const dir = prepareIsolatedTempRoot(tempRoot, 'perf-rec-notif-');
  const restore = silenceConsole();
  let gateway = null;
  try {
    const manifestPath = writeSyntheticFixture(dir, {
      modules: {
        'ping.mjs': `
          export const id = 'ping';
          export const actionTypes = ['ping'];
          export const fields = { count: { unit: '1', mode: 'absolute' } };
          export const initialState = { count: 0 };
          export function heartbeat(io) {
            const pings = io.actions.filter((a) => a.type === 'ping');
            if (pings.length > 0 && io.boundSessionId && !io.suppressNotifications) {
              io.notify({ mode: 'context', sessionId: io.boundSessionId, text: 'hello-' + pings.length });
            }
            io.write({ count: (io.read('ping')?.count ?? 0) + pings.length });
          }
        `,
      },
    });
    const clock = createStepClock({ startWallTimeMs: DEFAULT_START_WALL_TIME_MS });
    gateway = startGateway({ manifestPath, statePath: join(dir, 'state/body-state.json'), port: 0, autoTick: false, legacyStatePath: null, now: clock.now });
    await gateway.ready;
    gateway.bindSession('notif-sess');
    gateway.submitAction({ id: 'p1', type: 'ping', sessionId: 'notif-sess' });
    clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
    await gateway.tick();
    const pending = gateway.getNotifications();
    const id = pending[0]?.id;
    const ack1 = gateway.ackNotification(id, { messageId: 'm-1', insertedAtWallTimeMs: clock.current() });
    const ack2 = gateway.ackNotification(id, { messageId: 'm-1', insertedAtWallTimeMs: clock.current() });
    gateway.confirmNotificationInserted({ messageId: 'm-1', notificationId: id, insertedAtWallTimeMs: clock.current() });
    gateway.confirmNotificationInserted({ messageId: 'm-1', notificationId: id, insertedAtWallTimeMs: clock.current() });
    const rawHistory = gateway.getNotificationHistory({ limit: 50 });
    const history = Array.isArray(rawHistory) ? rawHistory : (rawHistory?.entries ?? []);
    const entry = history.find((e) => e.id === id);

    const ok = pending.length === 1
      && ack1.acked === true
      && ack2.acked === false
      && history.length === 1
      && entry?.status === 'inserted'
      && entry?.messageId === 'm-1';

    return {
      scenario: 'notification-ack-and-insert-concurrency',
      passed: ok,
      details: {
        emitted: pending.length,
        ack1: ack1.acked,
        ack2: ack2.acked,
        historyCount: history.length,
        finalStatus: entry?.status ?? null,
      },
    };
  } finally {
    await gateway?.stop().catch(() => {});
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runRecoverySuite({
  repoRoot = DEFAULT_REPO_ROOT,
  tempRoot = DEFAULT_TEMP_ROOT,
} = {}) {
  const root = resolve(repoRoot);
  const gatewayPath = join(root, 'gateway.js');
  const { startGateway } = await import(pathToFileURL(gatewayPath).href);

  const scenarios = [
    await runScriptThrowAndTimeoutScenario(startGateway, tempRoot),
    await runCommitFailureScenario(startGateway, tempRoot),
    await runSigkillActiveBatchScenario(gatewayPath, startGateway, tempRoot),
    await runManagedReloadRollbackScenario(root, startGateway, tempRoot),
    await runConcurrentActionsScenario(startGateway, tempRoot),
    await runNotificationAckAndInsertScenario(startGateway, tempRoot),
  ];

  return {
    passed: scenarios.every((s) => s.passed),
    durabilityScope: {
      processTerminationRecoveryTested: true,
      physicalPowerLossDurabilityTested: false,
      caveat: 'gateway/checkpoint.js uses temp-file write + renameSync without explicit file/directory fsyncSync; OS process-termination recovery (SIGKILL) does NOT prove physical power-loss durability.',
    },
    scenarios,
  };
}
