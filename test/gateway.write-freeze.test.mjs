import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyDshBodyPlugin } from '../index.js';
import { getBuildInfo, readBuildInfo } from '../gateway/build-info.js';
import { checkpoint, launch, rawRequest, until } from '../test-support/harness.mjs';
import { blockingSource, counterSource } from '../test-support/models.mjs';

const UPDATE_GATE_KEY = Symbol.for('dsh-body.updateGate');
const RUNTIME_PROBES_KEY = Symbol.for('dsh-body.runtimeProbes');

function makeTempDir(t, prefix) {
  const root = join(tmpdir(), 'dsh-body');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setupSmallManifest(dir, { actionTypes = ['pulse'] } = {}) {
  const modulesDir = join(dir, 'modules');
  mkdirSync(modulesDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(modulesDir, 'pulse.mjs'), `
export const id = 'pulse';
export const actionTypes = ${JSON.stringify(actionTypes)};
export const initialState = { rounds: [], applied: [] };
export const fields = {};

export function heartbeat(io) {
  const prev = io.read('pulse') ?? {};
  const rounds = [...(prev.rounds ?? []), { t: io.simulatedSeconds, ids: io.actions.map((action) => action.id) }];
  const applied = [...(prev.applied ?? [])];
  for (const action of io.actions) applied.push(action.id);
  io.write({ ...prev, rounds, applied });
}
`);
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/pulse.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));
  return manifestPath;
}

function createPluginHost(home, { connection = null, webServer = null } = {}) {
  const registeredTools = new Map();
  const effects = [];
  const listeners = new Map();
  const rpcHandlers = new Map();
  const agents = new Map();

  const resolvedConnection = connection ?? (() => {
    const rpcConnection = {
      rpc: {
        handle(channel, handler) {
          rpcHandlers.set(channel, handler);
          return () => {
            if (rpcHandlers.get(channel) === handler) rpcHandlers.delete(channel);
          };
        },
      },
    };
    return rpcConnection;
  })();

  const ctx = {
    get(service) {
      if (service === 'profileContext') return { home };
      if (service === 'agents') return agents;
      if (service === 'connection') return resolvedConnection;
      if (service === 'webServer') return webServer;
      return null;
    },
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    inject(_deps, callback) {
      const webCtx = {
        get(service) {
          if (service === 'connection') return resolvedConnection;
          if (service === 'webServer') return webServer;
          return null;
        },
        connection: resolvedConnection,
        webServer,
        effect: ctx.effect,
      };
      callback(webCtx);
    },
    tools: {
      register(definition) {
        registeredTools.set(definition.name, definition);
        return () => {
          if (registeredTools.get(definition.name) === definition) {
            registeredTools.delete(definition.name);
          }
        };
      },
    },
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => listeners.get(eventName)?.delete(handler);
    },
  };

  return {
    ctx,
    registeredTools,
    rpcHandlers,
    effects,
    async disposeAll() {
      for (const disposer of effects.splice(0).reverse()) {
        await disposer?.();
      }
    },
    callOwnerRpc(endpoint, payload = {}) {
      const handler = rpcHandlers.get('/dsh-body');
      assert.ok(handler, 'owner-only /dsh-body RPC handler should be registered');
      return handler(endpoint, payload, null, { principal: { kind: 'owner' } });
    },
  };
}

function findProbe(statePath) {
  const probes = globalThis[RUNTIME_PROBES_KEY];
  if (!probes) return null;
  const target = resolve(statePath);
  for (const probe of probes.values()) {
    if (probe?.rootStatePath === target) return probe;
  }
  return null;
}

function queuedBatchState({ nowMs, actionId = 'queued-pulse-1', simulatedSeconds = 600 } = {}) {
  const targetSimulatedSeconds = simulatedSeconds + 60;
  return {
    schemaVersion: 2,
    active: true,
    wallTimeMs: nowMs,
    snapshot: { simulatedSeconds, parts: {} },
    pendingActionIds: [actionId],
    actions: {
      [actionId]: {
        id: actionId,
        type: 'pulse',
        action: { id: actionId, type: 'pulse', sessionId: 'sess-main' },
        payloadDigest: null,
        status: 'queued',
        effectiveAt: targetSimulatedSeconds,
        receivedAtWallTimeMs: nowMs,
        queuedAtSimulatedSeconds: simulatedSeconds,
        batchId: null,
        attempts: 0,
        lastError: null,
        appliedAtSimulatedSeconds: null,
        appliedAtWallTimeMs: null,
        failedReason: null,
      },
    },
    activeBatch: {
      id: targetSimulatedSeconds,
      targetSimulatedSeconds,
      targetWallTimeMs: nowMs + 60_000,
      startedAtWallTimeMs: nowMs,
      actionIds: [actionId],
      attempts: 0,
      lastError: null,
    },
    lastEffectiveAt: targetSimulatedSeconds,
    notifications: [],
    startup: null,
    boundSessionId: 'sess-main',
  };
}

test('write freeze blocks every loopback HTTP write route while health/state/schema stay readable and unfreeze restores writes', async (t) => {
  const dir = makeTempDir(t, 'write-freeze-http-');
  const app = await launch(t, {
    dir,
    modules: { 'counter.mjs': counterSource() },
  });

  const beforeBytes = readFileSync(app.statePath);
  await app.gateway.setWriteFrozen(true, 'updating');
  assert.equal(app.gateway.isWriteFrozen(), true);

  const writeRoutes = [
    ['/actions', { id: 'frozen-act', type: 'eat', volumeMl: 100 }],
    ['/bind', { sessionId: 'sess-frozen' }],
    ['/unbind', { sessionId: 'sess-frozen' }],
    ['/tick', {}],
    ['/notifications/ack', { id: 'missing-notification' }],
  ];
  for (const [path, body] of writeRoutes) {
    const response = await rawRequest(app.base, {
      method: 'POST',
      path,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 503, `${path} must be rejected while frozen`);
    const parsed = JSON.parse(response.body);
    assert.equal(parsed.code, 'DSH_WRITE_FROZEN', path);
    assert.equal(parsed.error, 'updating', path);
  }
  assert.deepEqual(readFileSync(app.statePath), beforeBytes, 'frozen write attempts must leave the checkpoint bytes untouched');

  const healthResponse = await rawRequest(app.base, { path: '/health' });
  assert.equal(healthResponse.status, 200);
  const health = JSON.parse(healthResponse.body);
  assert.equal(health.writeFrozen, true);
  assert.deepEqual(health.buildInfo, getBuildInfo());
  assert.equal(health.buildInfo.packageName, 'dsh-body');

  const stateResponse = await rawRequest(app.base, { path: '/state' });
  assert.equal(stateResponse.status, 200);
  assert.equal(JSON.parse(stateResponse.body).simulatedSeconds, 0);
  const schemaResponse = await rawRequest(app.base, { path: '/schema' });
  assert.equal(schemaResponse.status, 200);
  assert.equal(JSON.parse(schemaResponse.body).schemaVersion, 1);

  await app.gateway.setWriteFrozen(false);
  assert.equal(app.gateway.isWriteFrozen(), false);

  const bindResponse = await rawRequest(app.base, {
    method: 'POST',
    path: '/bind',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'sess-active' }),
  });
  assert.equal(bindResponse.status, 200);
  const bound = JSON.parse(bindResponse.body);
  assert.equal(bound.ok, true);
  assert.equal(bound.boundSessionId, 'sess-active');

  const actionResponse = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'after-unfreeze', type: 'eat', sessionId: 'sess-active' }),
  });
  assert.equal(actionResponse.status, 202);
  assert.equal(JSON.parse(actionResponse.body).status, 'queued');
  const saved = app.state();
  assert.equal(saved.boundSessionId, 'sess-active');
  assert.deepEqual(saved.pendingActionIds, ['after-unfreeze']);
});

test('setWriteFrozen drains an in-flight 60s heartbeat before completing and unfreeze resumes heartbeats', async (t) => {
  const dir = makeTempDir(t, 'write-freeze-drain-');
  const startedPath = join(dir, 'started.txt');
  const releasePath = join(dir, 'release.txt');
  const app = await launch(t, {
    dir,
    modules: { 'blocking.mjs': blockingSource({ startedPath, releasePath }) },
    seed: checkpoint(),
  });

  const tickPromise = app.gateway.tick();
  await until(() => existsSync(startedPath), { timeout: 2000 });

  let freezeResolved = false;
  const freezePromise = app.gateway.setWriteFrozen(true, 'updating').then(() => {
    freezeResolved = true;
  });
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 40));
  assert.equal(freezeResolved, false, 'freeze must wait for the in-flight heartbeat to drain');

  writeFileSync(releasePath, 'go');
  await tickPromise;
  await freezePromise;
  assert.equal(freezeResolved, true);
  assert.equal(app.gateway.isWriteFrozen(), true);
  assert.equal(app.state().snapshot.simulatedSeconds, 60);

  const frozenAction = await rawRequest(app.base, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'blocked-after-drain', type: 'eat' }),
  });
  assert.equal(frozenAction.status, 503);
  assert.equal(JSON.parse(frozenAction.body).code, 'DSH_WRITE_FROZEN');

  await assert.rejects(
    () => app.gateway.tick(),
    (error) => error?.code === 'DSH_WRITE_FROZEN' && error?.statusCode === 503,
  );

  await app.gateway.setWriteFrozen(false);
  await app.gateway.tick();
  assert.equal(app.state().snapshot.simulatedSeconds, 120);
  assert.equal(app.state().snapshot.parts.blocking.rounds.length, 2);
});

test('initial update gate freezes tools, admin RPC and HTTP on boot, registers the runtime probe, and unfreeze restores writes and heartbeat', async (t) => {
  const dir = makeTempDir(t, 'write-freeze-plugin-');
  const home = join(dir, 'home');
  mkdirSync(join(dir, 'state'), { recursive: true });
  const manifestPath = setupSmallManifest(dir);
  const statePath = join(dir, 'state', 'body-state.json');
  const actionId = 'queued-pulse-1';
  const nowMs = Date.now();
  writeFileSync(statePath, JSON.stringify(queuedBatchState({ nowMs, actionId }), null, 2));

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const previousGate = globalThis[UPDATE_GATE_KEY];
  globalThis[UPDATE_GATE_KEY] = { frozen: true, reason: 'gate' };
  const host = createPluginHost(home);
  t.after(async () => {
    await host.disposeAll();
    if (previousGate === undefined) delete globalThis[UPDATE_GATE_KEY];
    else globalThis[UPDATE_GATE_KEY] = previousGate;
  });

  await applyDshBodyPlugin(host.ctx, { manifestPath, statePath, port: 0 });

  const probe = findProbe(statePath);
  assert.ok(probe, 'runtime probe must be registered for the body state path');
  assert.equal(probe.isWriteFrozen(), true);

  const status = probe.getStatus();
  assert.deepEqual(status.buildInfo, getBuildInfo());
  assert.equal(status.writeFrozen, true);
  assert.equal(status.writeFreezeReason, 'gate');
  assert.deepEqual(status.configuredBodyIds, ['main']);
  assert.deepEqual(status.bootFailures, []);
  assert.equal(status.bodies.length, 1);
  const bodyStatus = status.bodies[0];
  assert.equal(bodyStatus.id, 'main');
  assert.equal(bodyStatus.ready, true);
  assert.equal(bodyStatus.active, true);
  assert.equal(bodyStatus.simulatedSeconds, 600);
  assert.equal(bodyStatus.boundSessionId, 'sess-main');
  assert.deepEqual(bodyStatus.pendingActionIds, [actionId]);
  assert.deepEqual(bodyStatus.activeBatchActionIds, [actionId]);
  assert.ok(Number.isInteger(bodyStatus.port) && bodyStatus.port > 0);
  const port = bodyStatus.port;

  const beforeBytes = readFileSync(statePath);
  const tools = host.registeredTools;
  assert.ok(tools.has('body_act'));
  assert.ok(tools.has('body_bind'));

  const actResult = await tools.get('body_act').execute(
    { type: 'pulse' },
    { name: 'body_act', callId: 'call-frozen', agent: { session: { id: 'sess-main' } } },
  );
  assert.equal(actResult.ok, false);
  assert.equal(actResult.statusCode, 503);
  assert.equal(actResult.receipt.code, 'DSH_WRITE_FROZEN');
  assert.equal(actResult.receipt.error, 'gate');

  const bindResult = await tools.get('body_bind').execute(
    { action: 'unbind' },
    { name: 'body_bind', callId: 'call-unbind', agent: { session: { id: 'sess-main' } } },
  );
  assert.equal(bindResult.ok, false);
  assert.equal(bindResult.bound, true);
  assert.equal(bindResult.error, 'gate');

  const adminConfig = await host.callOwnerRpc('updateBodyConfig', {
    bodyId: 'main',
    profile: { weightKg: 70 },
  });
  assert.equal(adminConfig.ok, false);
  assert.equal(adminConfig.error.code, 'DSH_WRITE_FROZEN');
  const adminReload = await host.callOwnerRpc('reloadBody', { bodyId: 'main' });
  assert.equal(adminReload.ok, false);
  assert.equal(adminReload.error.code, 'DSH_WRITE_FROZEN');

  const httpAction = await rawRequest(`http://127.0.0.1:${port}`, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'http-frozen', type: 'pulse', sessionId: 'sess-main' }),
  });
  assert.equal(httpAction.status, 503);
  assert.equal(JSON.parse(httpAction.body).code, 'DSH_WRITE_FROZEN');

  const httpUnbind = await rawRequest(`http://127.0.0.1:${port}`, {
    method: 'POST',
    path: '/unbind',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'sess-main' }),
  });
  assert.equal(httpUnbind.status, 503);
  assert.equal(JSON.parse(httpUnbind.body).code, 'DSH_WRITE_FROZEN');
  assert.deepEqual(readFileSync(statePath), beforeBytes, 'blocked tool/RPC/HTTP writes must not change formal state');

  await probe.unfreezeWrites();
  assert.equal(probe.isWriteFrozen(), false);
  assert.equal(probe.getStatus().writeFrozen, false);

  const unfrozenAction = await rawRequest(`http://127.0.0.1:${port}`, {
    method: 'POST',
    path: '/actions',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'after-unfreeze', type: 'pulse', sessionId: 'sess-main' }),
  });
  assert.equal(unfrozenAction.status, 202);
  assert.equal(JSON.parse(unfrozenAction.body).status, 'queued');
  let saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(saved.pendingActionIds, [actionId, 'after-unfreeze']);

  const tickResponse = await rawRequest(`http://127.0.0.1:${port}`, {
    method: 'POST',
    path: '/tick',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(tickResponse.status, 200);
  saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.snapshot.simulatedSeconds, 660);
  assert.equal(saved.actions[actionId].status, 'applied');
  assert.equal(saved.actions[actionId].appliedAtSimulatedSeconds, 660);
  assert.deepEqual(saved.pendingActionIds, ['after-unfreeze']);
  assert.deepEqual(saved.snapshot.parts.pulse.applied, [actionId]);
  assert.equal(saved.boundSessionId, 'sess-main');

  const secondTick = await rawRequest(`http://127.0.0.1:${port}`, {
    method: 'POST',
    path: '/tick',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(secondTick.status, 200);
  saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.snapshot.simulatedSeconds, 720);
  assert.deepEqual(saved.pendingActionIds, []);
  assert.equal(saved.actions['after-unfreeze'].status, 'applied');
  assert.deepEqual(saved.snapshot.parts.pulse.applied, [actionId, 'after-unfreeze']);
});

test('owner-only /dsh-body RPC over real webServer.register + connection.admit works without touching connection.rpc and unregisters on fiber dispose', async (t) => {
  const dir = makeTempDir(t, 'write-freeze-webserver-');
  const home = join(dir, 'home');
  const manifestPath = setupSmallManifest(dir);
  const statePath = join(dir, 'state', 'body-state.json');
  mkdirSync(join(dir, 'state'), { recursive: true });

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const routes = new Map();
  const webServer = {
    register({ kind, path, handler }) {
      assert.equal(kind, 'prefix');
      routes.set(path, { handler, path });
      return () => {
        const current = routes.get(path);
        if (current?.handler === handler) routes.delete(path);
      };
    },
  };
  const connection = {
    admit(req) {
      const mode = req.headers['x-auth-mode'];
      if (!mode) return { rejection: 401 };
      if (mode === 'guest') return { peer: { principal: { kind: 'guest' } } };
      return { peer: { principal: { kind: 'owner' } } };
    },
    get rpc() {
      throw new Error('cannot get property "webServer" without inject');
    },
  };

  const host = createPluginHost(home, { connection, webServer });
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const route = routes.get('/dsh-body');
    if (!route || !pathname.startsWith('/dsh-body/')) {
      req.resume();
      res.writeHead(404);
      res.end('not found');
      return;
    }
    Promise.resolve(route.handler(req, res)).catch((error) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(error));
    });
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolvePromise) => server.close(resolvePromise));
    await host.disposeAll();
  });

  await applyDshBodyPlugin(host.ctx, { manifestPath, statePath, port: 0 });
  assert.ok(routes.has('/dsh-body'), 'webServer.register must receive the /dsh-body prefix route');

  const envelope = (rpcId) => JSON.stringify({
    type: 'client-request',
    rpcId,
    method: 'getOverview',
    payload: {},
  });

  const unauthenticated = await rawRequest(base, {
    method: 'POST',
    path: '/dsh-body/getOverview',
    headers: { 'content-type': 'application/json' },
    body: envelope('rpc-unauth'),
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.body, 'unauthorized');

  const guestResponse = await rawRequest(base, {
    method: 'POST',
    path: '/dsh-body/getOverview',
    headers: { 'content-type': 'application/json', 'x-auth-mode': 'guest' },
    body: envelope('rpc-guest'),
  });
  assert.equal(guestResponse.status, 200);
  const guestBody = JSON.parse(guestResponse.body);
  assert.equal(guestBody.type, 'server-response');
  assert.equal(guestBody.rpcId, 'rpc-guest');
  assert.equal(guestBody.result.ok, false);
  assert.equal(guestBody.result.error.code, 'dsh-body/forbidden');

  const ownerResponse = await rawRequest(base, {
    method: 'POST',
    path: '/dsh-body/getOverview',
    headers: { 'content-type': 'application/json', 'x-auth-mode': 'owner' },
    body: envelope('rpc-owner'),
  });
  assert.equal(ownerResponse.status, 200);
  const ownerBody = JSON.parse(ownerResponse.body);
  assert.equal(ownerBody.type, 'server-response');
  assert.equal(ownerBody.rpcId, 'rpc-owner');
  assert.equal(ownerBody.result.ok, true);
  assert.equal(ownerBody.result.value.bodyId, 'main');
  assert.equal(ownerBody.result.value.schema.loaded, true);
  assert.equal(ownerBody.result.value.state.simulatedSeconds, 0);

  await host.disposeAll();
  assert.equal(routes.size, 0, 'fiber dispose must unregister the prefix route');
  const afterDispose = await rawRequest(base, {
    method: 'POST',
    path: '/dsh-body/getOverview',
    headers: { 'content-type': 'application/json', 'x-auth-mode': 'owner' },
    body: envelope('rpc-after'),
  });
  assert.equal(afterDispose.status, 404);
});

test('readBuildInfo falls back to .deployed-git-revision when package.json has no dshBodyBuild', (t) => {
  const dir = makeTempDir(t, 'build-info-');
  const pkgPath = join(dir, 'package.json');
  writeFileSync(pkgPath, JSON.stringify({ name: 'dsh-body', version: '9.9.9' }));
  writeFileSync(join(dir, '.deployed-git-revision'), '0123456789abcdef0123456789abcdef01234567\n');

  const info = readBuildInfo(pkgPath);
  assert.deepEqual(info, {
    packageName: 'dsh-body',
    packageVersion: '9.9.9',
    gitCommit: '0123456789abcdef0123456789abcdef01234567',
  });

  writeFileSync(pkgPath, JSON.stringify({
    name: 'dsh-body',
    version: '9.9.9',
    dshBodyBuild: { gitCommit: 'static-commit' },
  }));
  assert.deepEqual(readBuildInfo(pkgPath), {
    packageName: 'dsh-body',
    packageVersion: '9.9.9',
    gitCommit: 'static-commit',
  });

  const plainDir = makeTempDir(t, 'build-info-plain-');
  const plainPkg = join(plainDir, 'package.json');
  writeFileSync(plainPkg, JSON.stringify({ name: 'dsh-body', version: '1.0.0' }));
  assert.deepEqual(readBuildInfo(plainPkg), { packageName: 'dsh-body', packageVersion: '1.0.0' });
});
