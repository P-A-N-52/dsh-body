import test from 'node:test';
import assert from 'node:assert/strict';
import * as viewServiceModule from '../gateway/view-service.js';
import { createBodyViewService as createBodyViewServiceImpl } from '../gateway/view/service.js';
import { ViewServiceError as CommonViewServiceError } from '../gateway/view/common.js';
import { createRemoteGatewayClient as remoteClientImpl } from '../gateway/view/remote-client.js';
import { createViewRpcDispatcher as viewRpcDispatcherImpl } from '../gateway/view/rpc.js';
import {
  ViewServiceError,
  createBodyViewService,
  createRemoteGatewayClient,
  createViewRpcDispatcher,
} from '../gateway/view-service.js';

function makeGateway({
  id = 'main',
  boundSessionId = null,
  health = {},
  schema = null,
  config = null,
  graph = null,
} = {}) {
  const state = {
    boundSessionId,
    health: {
      status: 'ok',
      active: true,
      simulatedSeconds: 5,
      moduleIds: ['m1'],
      nsfwSexual: false,
      nsfwLactation: false,
      ...health,
    },
    schema: schema ?? {
      schemaVersion: 1,
      bodyId: id,
      active: true,
      loaded: true,
      modules: [{ id: 'm1', fields: {} }],
      transfers: [],
    },
    config: config ?? {
      bodyId: id,
      profile: { weightKg: 70 },
      parameters: {},
      parameterOverrideCount: 0,
    },
    state: { parts: { m1: { value: 1 } } },
    history: [{ simulatedSeconds: 1 }],
    actions: [{ id: 'a1', status: 'queued' }],
    pending: [{ id: 'n1' }],
    notificationHistory: [{ id: 'nh1' }],
    retiredParts: {},
    capabilities: { nsfw: false },
    graph: graph ?? {
      bodyId: id,
      summary: { mountedNodeCount: 1 },
      generatedFrom: { moduleCount: 1, observedRounds: 0 },
    },
  };
  const calls = [];
  return {
    port: 3210,
    state,
    calls,
    async getHealth() {
      return { ...state.health };
    },
    async getSchema() {
      return structuredClone(state.schema);
    },
    async getConfig() {
      return structuredClone(state.config);
    },
    async getState() {
      return structuredClone(state.state);
    },
    async getGraph() {
      return structuredClone(state.graph);
    },
    async getStateHistory(options) {
      calls.push({ method: 'getStateHistory', options });
      return state.history;
    },
    async listActions(options) {
      calls.push({ method: 'listActions', options });
      return state.actions;
    },
    async getNotifications() {
      return state.pending;
    },
    async getNotificationHistory(options) {
      calls.push({ method: 'getNotificationHistory', options });
      return state.notificationHistory;
    },
    async getRetiredParts() {
      return state.retiredParts;
    },
    async getCapabilities() {
      return state.capabilities;
    },
    async getBoundSessionId() {
      return state.boundSessionId;
    },
  };
}

test('view-service compatibility barrel exposes exact four exports backed by view modules', () => {
  assert.deepEqual(Object.keys(viewServiceModule).sort(), [
    'ViewServiceError',
    'createBodyViewService',
    'createRemoteGatewayClient',
    'createViewRpcDispatcher',
  ]);
  assert.equal('default' in viewServiceModule, false);
  assert.equal(ViewServiceError, CommonViewServiceError);
  assert.equal(createBodyViewService, createBodyViewServiceImpl);
  assert.equal(createRemoteGatewayClient, remoteClientImpl);
  assert.equal(createViewRpcDispatcher, viewRpcDispatcherImpl);
  assert.equal(new ViewServiceError('c', 'm', 400, []).details.constructor, Object);
});

test('read-only view service exposes non-editable metadata and rejects every admin endpoint', async () => {
  const gateway = makeGateway();
  const view = createBodyViewService(gateway, {
    host: { platform: 'custom', label: 'Custom Host' },
  });
  assert.deepEqual(await view.getCapabilitiesMeta(), {
    editable: false,
    host: { platform: 'custom', label: 'Custom Host' },
    presets: [],
    nsfwPackPresent: false,
    availableModules: [],
    parametersCatalog: [],
  });
  for (const method of [
    'validateBodyChange',
    'updateBodyConfig',
    'updateBodyAssembly',
    'createBody',
    'updateSessionRoutes',
    'reloadBody',
  ]) {
    await assert.rejects(
      () => view[method]({}),
      (error) => (
        error instanceof ViewServiceError
        && error.code === 'dsh-body/read-only'
        && error.statusCode === 403
      ),
    );
  }
  const dispatch = createViewRpcDispatcher(view);
  const rpc = await dispatch('updateBodyConfig', { bodyId: 'main' });
  assert.equal(rpc.ok, false);
  assert.equal(rpc.error.code, 'dsh-body/read-only');
  assert.equal(rpc.error.details.constructor, Object);
});

test('view service forwards admin endpoints and proxies admin capabilities metadata', async () => {
  const gateway = makeGateway();
  const meta = {
    editable: true,
    host: { platform: 'standalone', label: 'Standalone' },
    presets: [],
    nsfwPackPresent: false,
    availableModules: [],
    parametersCatalog: [],
  };
  const calls = [];
  const admin = {
    async getCapabilitiesMeta() {
      return meta;
    },
    async validateBodyChange(payload) {
      calls.push(['validateBodyChange', payload]);
      return { ok: true, errors: [], warnings: [] };
    },
    async updateBodyConfig(payload) {
      calls.push(['updateBodyConfig', payload]);
      return { bodyId: payload.bodyId, restarted: true };
    },
    async updateBodyAssembly(payload) {
      calls.push(['updateBodyAssembly', payload]);
      return { bodyId: payload.bodyId, restarted: true };
    },
    async createManagedBody(payload) {
      calls.push(['createManagedBody', payload]);
      return { bodyId: payload.bodyId };
    },
    async updateSessionRoutes(payload) {
      calls.push(['updateSessionRoutes', payload]);
      return { defaultId: 'main', sessions: payload.sessions };
    },
    async reloadBody(payload) {
      calls.push(['reloadBody', payload]);
      return { mode: 'single', bodyId: payload.bodyId };
    },
  };
  const view = createBodyViewService(gateway, { admin });
  assert.equal(await view.getCapabilitiesMeta(), meta);
  assert.deepEqual(await view.validateBodyChange({ bodyId: 'main' }), { ok: true, errors: [], warnings: [] });
  assert.deepEqual(await view.updateBodyConfig({ bodyId: 'main' }), { bodyId: 'main', restarted: true });
  assert.deepEqual(await view.updateBodyAssembly({ bodyId: 'main' }), { bodyId: 'main', restarted: true });
  assert.deepEqual(await view.createBody({ bodyId: 'new' }), { bodyId: 'new' });
  assert.deepEqual(await view.updateSessionRoutes({ sessions: {} }), { defaultId: 'main', sessions: {} });
  assert.deepEqual(await view.reloadBody({ bodyId: 'main' }), { mode: 'single', bodyId: 'main' });
  assert.deepEqual(calls.map(([name]) => name), [
    'validateBodyChange',
    'updateBodyConfig',
    'updateBodyAssembly',
    'createManagedBody',
    'updateSessionRoutes',
    'reloadBody',
  ]);
  assert.equal((await view.getOverview({ bodyId: 'main' })).editable, true);
});

test('list limits, action status filters, and notifications apply defaults and validation', async () => {
  const gateway = makeGateway();
  const view = createBodyViewService(gateway);

  const history = await view.getHistory({});
  assert.deepEqual(history.entries, [{ simulatedSeconds: 1 }]);
  assert.deepEqual(gateway.calls.at(-1), { method: 'getStateHistory', options: { limit: 120 } });
  await view.getHistory({ limit: '2' });
  assert.deepEqual(gateway.calls.at(-1).options, { limit: 2 });
  await assert.rejects(
    () => view.getHistory({ limit: 0 }),
    (error) => error.code === 'dsh-body/bad-request' && error.statusCode === 400,
  );
  await assert.rejects(
    () => view.getHistory({ limit: 'abc' }),
    (error) => error.code === 'dsh-body/bad-request',
  );

  const actions = await view.getActions({});
  assert.deepEqual(actions.entries, [{ id: 'a1', status: 'queued' }]);
  assert.deepEqual(gateway.calls.at(-1), { method: 'listActions', options: { limit: 80, status: undefined } });
  await view.getActions({ limit: 9999, status: 'applied' });
  assert.deepEqual(gateway.calls.at(-1).options, { limit: 500, status: 'applied' });
  await assert.rejects(
    () => view.getActions({ status: 'done' }),
    (error) => error.code === 'dsh-body/bad-request' && /Expected status/.test(error.message),
  );

  const notifications = await view.getNotifications({});
  assert.deepEqual(notifications.pending, [{ id: 'n1' }]);
  assert.deepEqual(notifications.history, [{ id: 'nh1' }]);
  assert.deepEqual(gateway.calls.at(-1), { method: 'getNotificationHistory', options: { limit: 80 } });
  await view.getNotifications({ limit: 3 });
  assert.deepEqual(gateway.calls.at(-1).options, { limit: 3 });
});

test('resolveSession covers single, bound, mapped, unmapped, and missing-body branches', async () => {
  const singleView = createBodyViewService(makeGateway());
  const singleNoSession = await singleView.resolveSession({});
  assert.equal(singleNoSession.reason, 'single');
  assert.equal(singleNoSession.bodyId, 'main');
  const singleWithSession = await singleView.resolveSession({ sessionId: 'sess-any' });
  assert.equal(singleWithSession.reason, 'single');
  assert.equal(singleWithSession.bodyId, 'main');

  const gatewayA = makeGateway({ id: 'a', boundSessionId: 'sess-bound' });
  const gatewayB = makeGateway({ id: 'b' });
  const multiFacade = {
    ids: ['a', 'b'],
    gateways: [
      { id: 'a', gateway: gatewayA },
      { id: 'b', gateway: gatewayB },
    ],
    defaultId: 'a',
    hasBodiesConfig: true,
    sessions: { 'sess-a*': 'a' },
    gatewayById(bodyId) {
      if (bodyId === 'a') return gatewayA;
      if (bodyId === 'b') return gatewayB;
      return null;
    },
    resolveSessionTarget(sessionId) {
      if (sessionId === 'sess-mapped') return { id: 'b', explicitlyMapped: true };
      return { id: null, explicitlyMapped: false };
    },
  };
  const multiView = createBodyViewService(multiFacade);
  const noSession = await multiView.resolveSession({});
  assert.equal(noSession.reason, 'no-session');
  assert.equal(noSession.bodyId, null);
  assert.equal(noSession.fallbackBodyId, 'a');

  const bound = await multiView.resolveSession({ sessionId: 'sess-bound' });
  assert.equal(bound.reason, 'bound');
  assert.equal(bound.bodyId, 'a');
  assert.equal(bound.boundBodyId, 'a');

  const mapped = await multiView.resolveSession({ sessionId: 'sess-mapped' });
  assert.equal(mapped.reason, 'mapped');
  assert.equal(mapped.bodyId, 'b');
  assert.equal(mapped.explicitMapping, true);

  const unmapped = await multiView.resolveSession({ sessionId: 'sess-unmapped' });
  assert.equal(unmapped.reason, 'unmapped');
  assert.equal(unmapped.bodyId, null);
  assert.equal(unmapped.fallbackBodyId, 'a');

  await assert.rejects(
    () => multiView.getSchema({ bodyId: 'missing' }),
    (error) => error.code === 'dsh-body/not-found' && error.statusCode === 404,
  );
  const schemaResult = await multiView.getSchema({ bodyId: 'a' });
  assert.equal(schemaResult.bodyId, 'a');
  assert.equal(schemaResult.schema.bodyId, 'a');
  const topology = await multiView.getTopology({ sessionId: 'sess-bound' });
  assert.ok(topology.sessions.some((session) => session.id === 'sess-a*' && session.kind === 'rule'));
  assert.ok(topology.sessions.some((session) => session.id === 'sess-bound' && session.state === 'bound'));
  assert.equal(topology.bodies.length, 2);
});

test('getOverview fingerprint is stable without changes and changes with live state', async () => {
  const gateway = makeGateway();
  const view = createBodyViewService(gateway, { now: () => 123 });
  const first = await view.getOverview({ bodyId: 'main' });
  assert.equal(first.bodyId, 'main');
  assert.equal(first.editable, false);
  assert.equal(first.serverTimeMs, 123);
  const second = await view.getOverview({ bodyId: 'main' });
  assert.equal(second.fingerprint, first.fingerprint);

  gateway.state.health.simulatedSeconds = 99;
  const changed = await view.getOverview({ bodyId: 'main' });
  assert.notEqual(changed.fingerprint, first.fingerprint);
  gateway.state.health.simulatedSeconds = 5;
  gateway.state.config.parameters = { extra: 1 };
  const changedConfig = await view.getOverview({ bodyId: 'main' });
  assert.notEqual(changedConfig.fingerprint, first.fingerprint);

  await assert.rejects(
    () => view.getOverview({ bodyId: 'main', actionsLimit: 0 }),
    (error) => error.code === 'dsh-body/bad-request',
  );
});

test('remote gateway client validates loopback HTTP, maps requests, and reports upstream errors', async () => {
  assert.throws(() => createRemoteGatewayClient({ baseUrl: 'https://127.0.0.1:3210' }), TypeError);
  assert.throws(() => createRemoteGatewayClient({ baseUrl: 'http://192.168.1.2:3210' }), TypeError);
  assert.throws(() => createRemoteGatewayClient({ baseUrl: 'http://127.0.0.1.example:3210' }), TypeError);
  assert.throws(() => createRemoteGatewayClient({ baseUrl: 'not a url' }), TypeError);
  assert.throws(
    () => createRemoteGatewayClient({ baseUrl: 'http://localhost:3210', fetchImpl: null }),
    /fetchImpl must be a function/,
  );
  assert.equal(
    createRemoteGatewayClient({ baseUrl: 'http://localhost:3210/mount', fetchImpl: async () => new Response('{}') }).baseUrl,
    'http://localhost:3210',
  );

  const requests = [];
  let bound = 'sess-1';
  let graphStatus = 404;
  const client = createRemoteGatewayClient({
    id: 'remote',
    baseUrl: 'http://127.0.0.1:3210',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'ok', boundSessionId: bound }), { status: 200 });
      }
      if (url.endsWith('/state?includeFrozen=1')) {
        return new Response(JSON.stringify({ parts: {}, retiredParts: { old: { value: 1 } } }), { status: 200 });
      }
      if (url.endsWith('/state')) return new Response(JSON.stringify({ parts: {} }), { status: 200 });
      if (url.endsWith('/actions?limit=5&status=queued')) {
        return new Response(JSON.stringify({ entries: [{ id: 'a1' }] }), { status: 200 });
      }
      if (url.endsWith('/logs/state?limit=10')) {
        return new Response(JSON.stringify({ entries: [{ simulatedSeconds: 1 }] }), { status: 200 });
      }
      if (url.endsWith('/logs/notifications?limit=7')) {
        return new Response(JSON.stringify({ entries: [{ id: 'n1' }] }), { status: 200 });
      }
      if (url.endsWith('/graph')) {
        return new Response(JSON.stringify({ error: 'graph failure' }), { status: graphStatus });
      }
      if (url.endsWith('/schema')) {
        return new Response(JSON.stringify({
          schemaVersion: 1,
          bodyId: 'legacy',
          active: true,
          loaded: true,
          modules: [{ id: 'm1', fields: {} }],
          transfers: [],
        }), { status: 200 });
      }
      if (url.endsWith('/config')) {
        return new Response(JSON.stringify({ error: 'server exploded' }), { status: 500 });
      }
      return new Response('plain failure', { status: 404 });
    },
  });

  assert.equal(client.getBoundSessionId(), null);
  await client.getHealth();
  assert.equal(client.getBoundSessionId(), 'sess-1');
  const healthRequest = requests.at(-1);
  assert.equal(healthRequest.options.method, 'GET');
  assert.equal(healthRequest.options.headers.accept, 'application/json');
  assert.equal(healthRequest.options.signal instanceof AbortSignal, true);
  bound = null;
  await client.getHealth();
  assert.equal(client.getBoundSessionId(), null);

  assert.deepEqual(await client.getRetiredParts(), { old: { value: 1 } });
  assert.ok(requests.some((entry) => entry.url === 'http://127.0.0.1:3210/state?includeFrozen=1'));
  assert.deepEqual(await client.listActions({ limit: 5, status: 'queued' }), [{ id: 'a1' }]);
  assert.deepEqual(await client.getStateHistory({ limit: 10 }), [{ simulatedSeconds: 1 }]);
  assert.deepEqual(await client.getNotificationHistory({ limit: 7 }), [{ id: 'n1' }]);

  const fallbackGraph = await client.getGraph();
  assert.equal(fallbackGraph.summary.mountedNodeCount, 1);
  graphStatus = 501;
  assert.equal((await client.getGraph()).summary.mountedNodeCount, 1);
  graphStatus = 500;
  await assert.rejects(
    () => client.getGraph(),
    (error) => error instanceof ViewServiceError && error.code === 'dsh-body/upstream-error' && error.statusCode === 500,
  );

  await assert.rejects(
    () => client.getConfig(),
    (error) => (
      error instanceof ViewServiceError
      && error.code === 'dsh-body/upstream-error'
      && error.statusCode === 500
      && error.message === 'server exploded'
    ),
  );
  const rawClient = createRemoteGatewayClient({
    baseUrl: 'http://127.0.0.1:3210',
    fetchImpl: async () => new Response('plain failure', { status: 503 }),
  });
  await assert.rejects(
    () => rawClient.getConfig(),
    (error) => (
      error instanceof ViewServiceError
      && error.code === 'dsh-body/upstream-error'
      && error.statusCode === 503
      && error.message === 'HTTP 503 from /config'
    ),
  );
});

test('view RPC dispatcher routes all 18 endpoints and normalizes payload and error shapes', async () => {
  const endpoints = [
    'listBodies',
    'resolveSession',
    'getTopology',
    'getSchema',
    'getGraph',
    'getConfig',
    'getCapabilitiesMeta',
    'getOverview',
    'getState',
    'getHistory',
    'getActions',
    'getNotifications',
    'validateBodyChange',
    'updateBodyConfig',
    'updateBodyAssembly',
    'createBody',
    'updateSessionRoutes',
    'reloadBody',
  ];
  const service = Object.fromEntries(endpoints.map((name) => [
    name,
    async (payload) => ({ endpoint: name, payload }),
  ]));
  const dispatch = createViewRpcDispatcher(service);
  for (const name of endpoints) {
    const result = await dispatch(name, { probe: 1 });
    assert.deepEqual(result, { ok: true, value: { endpoint: name, payload: { probe: 1 } } });
  }
  assert.deepEqual(await dispatch('getState'), { ok: true, value: { endpoint: 'getState', payload: {} } });
  assert.deepEqual(await dispatch('getState', null), { ok: true, value: { endpoint: 'getState', payload: {} } });

  assert.deepEqual(await dispatch('unknownEndpoint', {}), {
    ok: false,
    error: {
      code: 'dsh-body/unknown-endpoint',
      message: 'Unknown dsh-body view endpoint: unknownEndpoint',
      details: {},
    },
  });
  assert.deepEqual(await dispatch('getState', ['bad']), {
    ok: false,
    error: {
      code: 'dsh-body/bad-request',
      message: 'RPC payload must be a JSON object',
      details: {},
    },
  });
  assert.deepEqual(await dispatch('getState', 'bad'), {
    ok: false,
    error: {
      code: 'dsh-body/bad-request',
      message: 'RPC payload must be a JSON object',
      details: {},
    },
  });

  const throwingService = {
    async listBodies() {
      throw new ViewServiceError('dsh-body/not-found', 'missing body', 404, { bodyId: 'x' });
    },
    async getState() {
      const error = new Error('invalid config');
      error.code = 'dsh-body/validation-failed';
      throw error;
    },
    async getHistory() {
      throw new Error('unexpected crash');
    },
    async getActions() {
      throw 'plain failure';
    },
  };
  const failingDispatch = createViewRpcDispatcher(throwingService);
  assert.deepEqual(await failingDispatch('listBodies', {}), {
    ok: false,
    error: { code: 'dsh-body/not-found', message: 'missing body', details: { bodyId: 'x' } },
  });
  assert.deepEqual(await failingDispatch('getState', {}), {
    ok: false,
    error: { code: 'dsh-body/validation-failed', message: 'invalid config', details: {} },
  });
  assert.deepEqual(await failingDispatch('getHistory', {}), {
    ok: false,
    error: { code: 'dsh-body/internal-error', message: 'unexpected crash', details: {} },
  });
  assert.deepEqual(await failingDispatch('getActions', {}), {
    ok: false,
    error: { code: 'dsh-body/internal-error', message: 'plain failure', details: {} },
  });
});

test('getOverview deduplicates per-gateway health/schema/config/state within one request with zero cross-request caching and preserved error degradation', async () => {
  function makeCountingGateway(id, { failHealth = false, failSchema = false, active = true, loaded = true, boundSessionId = null } = {}) {
    const counts = { getHealth: 0, getSchema: 0, getConfig: 0, getState: 0, getBoundSessionId: 0 };
    let simSec = 60;
    return {
      counts,
      bump() { simSec += 60; },
      gateway: {
        async getBoundSessionId() {
          counts.getBoundSessionId += 1;
          return boundSessionId;
        },
        async getHealth() {
          counts.getHealth += 1;
          if (failHealth) throw new Error(`${id} health offline`);
          return {
            status: 'ok', active, dormant: false, boundSessionId,
            simulatedSeconds: simSec, wallTimeMs: 1000 + simSec, partCount: 1, moduleIds: ['m1'],
            nsfw: false, nsfwSexual: false, nsfwLactation: false, pendingActions: 0, notifications: 0,
          };
        },
        async getSchema() {
          counts.getSchema += 1;
          if (failSchema) throw new Error(`${id} schema failure`);
          return { schemaVersion: 1, bodyId: id, active, loaded, modules: [] };
        },
        async getConfig() {
          counts.getConfig += 1;
          return { bodyId: id, profile: { weightKg: 65, lactating: false }, parameters: { 'a.b': simSec }, parameterOverrideCount: 1 };
        },
        async getState() {
          counts.getState += 1;
          return { simulatedSeconds: simSec, parts: { m1: { v: simSec } } };
        },
        async getRetiredParts() { return {}; },
        async getCapabilities() { return {}; },
        async getStateHistory() { return []; },
        async listActions() { return []; },
        async getNotifications() { return []; },
        async getNotificationHistory() { return []; },
      },
    };
  }

  const b1 = makeCountingGateway('b1', { boundSessionId: null });
  const b2 = makeCountingGateway('b2', { boundSessionId: null, active: false, loaded: false });
  const b3 = makeCountingGateway('b3', { failHealth: true });
  const b4 = makeCountingGateway('b4', { boundSessionId: 'sess-x' });

  const entries = [
    { id: 'b1', gateway: b1.gateway },
    { id: 'b2', gateway: b2.gateway },
    { id: 'b3', gateway: b3.gateway },
    { id: 'b4', gateway: b4.gateway },
  ];
  const facade = {
    defaultId: 'b1',
    hasBodiesConfig: true,
    sessions: { 'sess-x': 'b4' },
    gateways: entries,
    resolveSessionTarget: (sid) => (sid === 'sess-x' ? { id: 'b4', explicitlyMapped: true } : { id: null, explicitlyMapped: false }),
  };

  const service = createBodyViewService(facade, { now: () => 5000 });
  const dispatch = createViewRpcDispatcher(service);

  // 1. Single overview via RPC on unbound session: every gateway read is called <= 1x, offline b3 degrades cleanly
  const rpcRes = await dispatch('getOverview', { bodyId: 'b2', sessionId: 'sess-unbound' });
  assert.equal(rpcRes.ok, true);
  assert.equal(rpcRes.value.bodyId, 'b2');
  assert.equal(rpcRes.value.bodies.bodies.find((b) => b.id === 'b3').online, false);
  for (const b of [b1, b2, b3, b4]) {
    assert.ok(b.counts.getHealth <= 1, `expected getHealth <= 1 for ${JSON.stringify(b.counts)}`);
    assert.ok(b.counts.getSchema <= 1, `expected getSchema <= 1 for ${JSON.stringify(b.counts)}`);
    assert.ok(b.counts.getConfig <= 1, `expected getConfig <= 1 for ${JSON.stringify(b.counts)}`);
    assert.ok(b.counts.getState <= 1, `expected getState <= 1 for ${JSON.stringify(b.counts)}`);
  }
  assert.equal(b2.counts.getHealth, 1);
  assert.equal(b2.counts.getSchema, 1);
  assert.equal(b2.counts.getConfig, 1);
  assert.equal(b2.counts.getState, 1); // paused body read in BOTH topology & overview -> deduped to 1!

  // 2. Zero cross-request caching: mutating state between calls immediately updates fingerprint & increments counts by 1
  const fp1 = rpcRes.value.fingerprint;
  b2.bump();
  const second = await service.getOverview({ bodyId: 'b2', sessionId: 'sess-unbound' });
  assert.notEqual(second.fingerprint, fp1);
  assert.equal(second.health.simulatedSeconds, 120);
  assert.equal(b2.counts.getHealth, 2);
  assert.equal(b2.counts.getSchema, 2);
  assert.equal(b2.counts.getConfig, 2);
  assert.equal(b2.counts.getState, 2);

  // 3. Asymmetric error degradation: targeting offline b3 MUST still reject getOverview
  await assert.rejects(() => service.getOverview({ bodyId: 'b3' }), /b3 health offline/);
  // And schema failure on target still rejects getOverview while degrading inside getTopology
  const badSchema = makeCountingGateway('bad', { failSchema: true });
  const badService = createBodyViewService(
    { defaultId: 'bad', hasBodiesConfig: false, sessions: {}, gateways: [{ id: 'bad', gateway: badSchema.gateway }] },
    { now: () => 5000 },
  );
  const topo = await badService.getTopology();
  assert.equal(topo.bodies[0].online, true);
  assert.equal(badSchema.counts.getSchema, 1);
  await assert.rejects(() => badService.getOverview({ bodyId: 'bad' }), /bad schema failure/);
  assert.equal(badSchema.counts.getSchema, 2);
});
