import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { readManifest } from '../gateway/config.js';
import { apply as applyDshPlugin, inject as dshTopLevelInject } from '../index.js';
import { createManagedBodyRegistry, dryRunAssembly, listParameterCatalog } from '../gateway/body-admin.js';
import { createBodyViewService, createRemoteGatewayClient, createViewRpcDispatcher } from '../gateway/view-service.js';
import { createBodyFacade } from '../multibody.js';
import { bodyFileUrl } from '../lib/body-files.js';
import { startViewServer } from '../tools/view-server.mjs';
import { checkpoint, launch, makeTempDir, rawRequest } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';

const FIXED_NOW = () => 1_700_000_000_000;

function makeDisplayModules() {
  const sourceMod = `
export const id = 'reservoir';
export const actionTypes = ['refill'];
export const display = { label: '储液囊', group: '自定义流向', order: 1 };
export const initialState = { levelMl: 200, activeFlag: true, optionalMetric: null };
export const fields = {
  levelMl: {
    unit: 'mL',
    mode: 'absolute',
    transferOut: ['sink.volumeMl'],
    display: { label: '储量', axisRange: [0, 500], order: 1 },
  },
  activeFlag: { unit: 'flag', mode: 'absolute' },
  optionalMetric: { unit: 'pct', mode: 'absolute' },
};
export const sexualCuePhrases = ['secret-phrase-must-not-leak'];
export function heartbeat(io) {
  const cur = io.read('reservoir');
  let levelMl = cur.levelMl;
  for (const act of io.actions) {
    if (act.type === 'refill') levelMl += Number(act.amount ?? 50);
  }
  io.write({ ...cur, levelMl });
  if (levelMl >= 20) io.transfer('reservoir', 'levelMl', 'sink', 'volumeMl', 20);
}
`;
  const sinkMod = `
export const id = 'sink';
export const actionTypes = [];
export const display = { label: '汇集槽', group: '自定义流向', order: 2 };
export const initialState = { volumeMl: 10 };
export const fields = {
  volumeMl: { unit: 'mL', mode: 'absolute', transferIn: ['reservoir.levelMl'] },
};
export function heartbeat() {}
`;
  return { 'reservoir.mjs': sourceMod, 'sink.mjs': sinkMod };
}

test('GET /schema, GET /actions, GET /health expose sanitized introspection and action history', async (t) => {
  const app = await launch(t, {
    modules: makeDisplayModules(),
    gatewayOptions: { bodyId: 'alpha', host: { platform: 'openclaw', label: 'OpenClaw' }, now: FIXED_NOW },
  });

  const healthRes = await app.get('/health');
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.bodyId, 'alpha');
  assert.deepEqual(health.host, { platform: 'openclaw', label: 'OpenClaw' });
  assert.equal(health.assemblyKind, 'manifest');
  assert.equal(health.manifestName, 'body-modules.json');
  assert.equal(health.partCount, 2);
  assert.deepEqual(health.moduleIds, ['reservoir', 'sink']);

  const schemaRes = await app.get('/schema');
  assert.equal(schemaRes.status, 200);
  const schema = await schemaRes.json();
  assert.equal(schema.schemaVersion, 1);
  assert.equal(schema.bodyId, 'alpha');
  assert.equal(schema.active, true);
  assert.equal(schema.loaded, true);
  assert.deepEqual(schema.assembly?.host, { platform: 'openclaw', label: 'OpenClaw' });
  assert.equal(schema.assembly?.sourceKind, 'manifest');
  assert.equal(schema.modules.length, 2);

  const configRes = await app.get('/config');
  assert.equal(configRes.status, 200);
  const config = await configRes.json();
  assert.equal(config.bodyId, 'alpha');
  assert.equal(config.profile.weightKg, 75);
  assert.equal(config.profile.heightCm, 170);
  assert.equal(config.profile.isDefault, true);
  assert.equal(config.parameterOverrideCount, 0);
  assert.equal(config.sourceKind, 'manifest');
  const reservoir = schema.modules.find((m) => m.id === 'reservoir');
  assert.equal(reservoir.origin, 'external');
  assert.equal(reservoir.scriptRef, 'external:reservoir.mjs');
  assert.deepEqual(reservoir.display, { label: '储液囊', group: '自定义流向', order: 1 });
  assert.deepEqual(reservoir.fields.levelMl.display, { label: '储量', axisRange: [0, 500], order: 1 });
  assert.equal(Object.hasOwn(reservoir, 'url'), false);
  assert.equal(Object.hasOwn(reservoir, 'sexualCuePhrases'), false);
  assert.deepEqual(schema.transfers, [
    { fromPart: 'reservoir', fromField: 'levelMl', toPart: 'sink', toField: 'volumeMl', unit: 'mL' },
  ]);

  const enqueueRes = await app.post('/actions', { id: 'a1', type: 'refill', amount: 40 });
  assert.equal(enqueueRes.status, 202);
  assert.equal(app.gateway.getAction('a1')?.status, 'queued');
  assert.deepEqual(app.gateway.getAction('a1'), app.gateway.getReceipt('a1'));

  const queuedListRes = await app.get('/actions?status=queued&limit=10');
  assert.equal(queuedListRes.status, 200);
  const queuedList = await queuedListRes.json();
  assert.equal(queuedList.entries.length, 1);
  assert.equal(queuedList.entries[0].id, 'a1');
  assert.equal(queuedList.entries[0].action.amount, 40);

  await app.tick();

  const appliedRes = await app.get('/actions?status=applied');
  assert.equal(appliedRes.status, 200);
  const applied = await appliedRes.json();
  assert.equal(applied.entries.length, 1);
  assert.equal(applied.entries[0].status, 'applied');
  assert.equal(applied.entries[0].appliedAtSimulatedSeconds, 60);

  const badStatus = await app.get('/actions?status=rejected');
  assert.equal(badStatus.status, 400);

  const badLimit = await app.get('/actions?limit=0');
  assert.equal(badLimit.status, 400);
});

test('paused body (active=false) reports unloaded schema without loading scripts', async (t) => {
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed: { ...checkpoint({ wallTimeMs: FIXED_NOW(), parts: { counter: { meals: 7 } } }), active: false },
    gatewayOptions: { bodyId: 'paused-body', now: FIXED_NOW },
  });

  const schemaRes = await app.get('/schema');
  assert.equal(schemaRes.status, 200);
  const schema = await schemaRes.json();
  assert.equal(schema.bodyId, 'paused-body');
  assert.equal(schema.active, false);
  assert.equal(schema.loaded, false);
  assert.deepEqual(schema.modules, []);
  assert.deepEqual(schema.transfers, []);
});

test('non-object module display fails startup validation', async (t) => {
  const badMod = `
export const id = 'bad';
export const display = 'not-an-object';
export const initialState = { x: 1 };
export const fields = { x: { unit: 'u', mode: 'absolute' } };
export function heartbeat() {}
`;
  const app = await launch(t, {
    modules: { 'bad.mjs': badMod },
    expectReadyReject: true,
    gatewayOptions: { now: FIXED_NOW },
  });
  assert.match(String(app.readyError?.message ?? ''), /display must be a plain object/);
});

test('view-service and standalone attach view-server aggregate multiple bodies safely over loopback HTTP', async (t) => {
  const alice = await launch(t, {
    modules: makeDisplayModules(),
    gatewayOptions: { bodyId: 'alice', host: { platform: 'dsh', label: 'DSH' }, now: FIXED_NOW },
  });
  const bob = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    gatewayOptions: { bodyId: 'bob', host: { platform: 'openclaw', label: 'OpenClaw' }, now: FIXED_NOW },
  });

  await alice.gateway.bindSession('sess-alice-live');
  await alice.post('/actions', { id: 'a-refill', type: 'refill', sessionId: 'sess-alice-live', amount: 30 });
  await alice.tick();

  // Direct in-process facade view service checks
  const facade = createBodyFacade({
    entries: [
      { id: 'alice', gateway: alice.gateway },
      { id: 'bob', gateway: bob.gateway },
    ],
    defaultId: 'alice',
    hasBodiesConfig: true,
    sessions: { 'sess-bob': 'bob', 'qq:*': 'alice' },
  });
  assert.equal(facade.gatewayById('alice'), alice.gateway);
  assert.equal(facade.gatewayById('missing'), null);

  const viewService = createBodyViewService(facade, {
    host: { platform: 'dsh', label: 'DSH' },
    resolveSessionMeta(sessionId) {
      if (sessionId === 'sess-alice-live') {
        return { agentId: 'dsh', agentLabel: 'DSH 主助理', sessionLabel: '早安对话', online: true };
      }
      return null;
    },
  });
  const dispatch = createViewRpcDispatcher(viewService);

  const topoRes = await dispatch('getTopology', { sessionId: 'sess-alice-live' });
  assert.equal(topoRes.ok, true);
  assert.deepEqual(topoRes.value.agents.map((a) => a.platform).sort(), ['dsh', 'openclaw']);
  const liveSession = topoRes.value.sessions.find((s) => s.id === 'sess-alice-live');
  assert.equal(liveSession.state, 'bound');
  assert.equal(liveSession.boundBodyId, 'alice');
  assert.equal(liveSession.sessionLabel, '早安对话');
  assert.equal(liveSession.isCurrent, true);
  const qqRule = topoRes.value.sessions.find((s) => s.id === 'qq:*');
  assert.equal(qqRule.kind, 'rule');
  assert.equal(qqRule.mappedBodyId, 'alice');
  const aliceTopoBody = topoRes.value.bodies.find((b) => b.id === 'alice');
  assert.deepEqual(aliceTopoBody.mappedRules, ['qq:*']);
  assert.equal(aliceTopoBody.organs.length, 2);
  assert.equal(aliceTopoBody.originCounts.external, 2);
  assert.equal(
    topoRes.value.edges.some((e) => e.fromId === 'sess-alice-live' && e.toId === 'alice' && e.relation === 'bound'),
    true,
  );
  assert.equal(
    topoRes.value.edges.some((e) => e.fromId === 'qq:*' && e.toId === 'alice' && e.relation === 'mapped'),
    true,
  );

  const resolvedBob = await dispatch('resolveSession', { sessionId: 'sess-bob' });
  assert.equal(resolvedBob.ok, true);
  assert.equal(resolvedBob.value.bodyId, 'bob');
  assert.equal(resolvedBob.value.reason, 'mapped');

  const resolvedUnmapped = await dispatch('resolveSession', { sessionId: 'sess-other' });
  assert.equal(resolvedUnmapped.ok, true);
  assert.equal(resolvedUnmapped.value.bodyId, null);
  assert.equal(resolvedUnmapped.value.reason, 'unmapped');
  assert.equal(resolvedUnmapped.value.fallbackBodyId, 'alice');

  const unknownRes = await dispatch('unknownEndpoint', {});
  assert.equal(unknownRes.ok, false);
  assert.equal(unknownRes.error.code, 'dsh-body/unknown-endpoint');
  assert.deepEqual(unknownRes.error.details, {});

  const missingBody = await dispatch('getOverview', { bodyId: 'nobody' });
  assert.equal(missingBody.ok, false);
  assert.equal(missingBody.error.code, 'dsh-body/not-found');
  assert.deepEqual(missingBody.error.details, {});

  // Standalone attach view-server over loopback HTTP (zero checkpoint touching)
  const viewer = await startViewServer({
    urls: [
      { id: 'alice', baseUrl: alice.base },
      { id: 'bob', baseUrl: bob.base },
    ],
    port: 0,
  });
  t.after(() => viewer.close());

  const htmlRes = await fetch(`${viewer.url}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /ui\/standalone\/main\.js/);

  const coreJsRes = await fetch(`${viewer.url}/ui/core/app.js`);
  assert.equal(coreJsRes.status, 200);
  assert.match(await coreJsRes.text(), /export function mountBodyMonitor/);

  const configFormJsRes = await fetch(`${viewer.url}/ui/core/config-form.js`);
  assert.equal(configFormJsRes.status, 200);
  assert.match(await configFormJsRes.text(), /export function buildConfigPayloadFromDraft/);

  const rpcListRes = await fetch(`${viewer.url}/rpc/listBodies`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(rpcListRes.status, 200);
  const rpcList = await rpcListRes.json();
  assert.equal(rpcList.ok, true);
  assert.deepEqual(rpcList.value.bodies.map((b) => b.id), ['alice', 'bob']);
  assert.equal(rpcList.value.bodies.every((b) => b.online), true);

  const rpcOverviewRes = await fetch(`${viewer.url}/rpc/getOverview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bodyId: 'alice' }),
  });
  assert.equal(rpcOverviewRes.status, 200);
  const rpcOverview = await rpcOverviewRes.json();
  assert.equal(rpcOverview.ok, true);
  assert.equal(rpcOverview.value.bodyId, 'alice');
  assert.equal(rpcOverview.value.schema.transfers.length, 1);
  assert.equal(rpcOverview.value.state.parts.reservoir.levelMl, 210);
  assert.equal(rpcOverview.value.state.parts.sink.volumeMl, 30);
  assert.equal(rpcOverview.value.actions.length, 1);
  assert.equal(rpcOverview.value.history.length >= 2, true);

  // Security: unexpected Host and Origin rejected
  const badHost = await rawRequest(viewer.url, { path: '/health', headers: { host: 'evil.example' } });
  assert.equal(badHost.status, 403);
  const badOrigin = await rawRequest(viewer.url, {
    method: 'POST',
    path: '/rpc/listBodies',
    headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(badOrigin.status, 403);
});

test('DSH index.js keeps top-level inject minimal and registers owner-only /dsh-body RPC via conditional ctx.inject', async (t) => {
  assert.equal(dshTopLevelInject.includes('connection'), false);
  assert.equal(dshTopLevelInject.includes('webServer'), false);

  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  const effects = [];
  const rpcHandlers = new Map();
  let unregistered = false;

  const mockConnection = {
    rpc: {
      handle(channel, handler) {
        rpcHandlers.set(channel, handler);
        return () => {
          unregistered = true;
          rpcHandlers.delete(channel);
        };
      },
    },
  };

  const ctx = {
    tools: {
      register() {
        return () => {};
      },
    },
    get(serviceName) {
      if (serviceName === 'agents') return { get() { return undefined; } };
      if (serviceName === 'connection') return mockConnection;
      return null;
    },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return cleanup;
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['connection', 'webServer']);
      callback(ctx);
    },
  };

  t.after(async () => {
    for (const cleanup of effects.splice(0).reverse()) await cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  await applyDshPlugin(ctx, { statePath, port: 0 });

  const handler = rpcHandlers.get('/dsh-body');
  assert.equal(typeof handler, 'function');

  const denied = await handler('listBodies', {}, new AbortController().signal, { principal: { kind: 'guest' } });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'dsh-body/forbidden');
  assert.deepEqual(denied.error.details, {});

  const allowed = await handler('listBodies', {}, new AbortController().signal, { principal: { kind: 'owner' } });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.value.bodies.length, 1);
  assert.equal(allowed.value.bodies[0].id, 'main');

  const overview = await handler('getOverview', { sessionId: 'sess-1' }, new AbortController().signal, { principal: { kind: 'owner' } });
  assert.equal(overview.ok, true);
  assert.equal(overview.value.bodyId, 'main');
  assert.equal(overview.value.schema.loaded, true);

  for (const cleanup of effects.splice(0).reverse()) await cleanup();
  assert.equal(unregistered, true);
});

test('body-admin control plane validates, backs up, persists config/assembly/create/routes, and attach mode enforces read-only', async (t) => {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');

  let registry = null;
  const initialGw = startGateway({
    bodyId: 'main',
    host: { platform: 'standalone', label: 'Standalone' },
    statePath,
    port: 0,
    autoTick: false,
    now: FIXED_NOW,
  });
  t.after(async () => {
    if (registry) await registry.stop();
    else await initialGw.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await initialGw.ready;

  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGw }],
    specs: [{ id: 'main', statePath, port: 0 }],
    defaultId: 'main',
    sessions: {},
    hasBodiesConfig: false,
    rootStatePath: statePath,
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });

  const editableView = createBodyViewService(registry.facade, {
    host: { platform: 'standalone', label: 'Standalone' },
    admin: registry,
  });
  const editableDispatch = createViewRpcDispatcher(editableView);

  // 1. Capabilities metadata exposes presets, modules with partId, and parameter catalog
  const metaRes = await editableDispatch('getCapabilitiesMeta', {});
  assert.equal(metaRes.ok, true);
  assert.equal(metaRes.value.editable, true);
  assert.equal(metaRes.value.presets.some((p) => p.id === 'adult-default'), true);
  assert.equal(metaRes.value.presets.some((p) => p.id === 'adult-male'), true);
  assert.equal(metaRes.value.availableModules.some((m) => m.partId === 'stomach'), true);
  assert.equal(metaRes.value.parametersCatalog.length > 20, true);

  // 2. Dry-run rejects broken transfer pairs & untrusted external paths
  const brokenDry = await dryRunAssembly({
    scripts: ['organs/human-organs/stomach/hydration.ts'],
  });
  assert.equal(brokenDry.ok, false);
  assert.equal(brokenDry.errors.length > 0, true);

  const untrustedDry = await dryRunAssembly({
    scripts: ['file:///etc/passwd'],
  });
  assert.equal(untrustedDry.ok, false);

  const outOfRangeCfg = await editableDispatch('validateBodyChange', {
    kind: 'config',
    bodyId: 'main',
    profile: { weightKg: 999, heightCm: 170 },
  });
  assert.equal(outOfRangeCfg.ok, true);
  assert.equal(outOfRangeCfg.value.ok, false);

  // 3. updateBodyConfig backs up checkpoint, writes profile + sparse parameter override, restarts cleanly
  const firstParam = metaRes.value.parametersCatalog.find(
    (p) => typeof p.defaultValue === 'number' && Array.isArray(p.range) && typeof p.range[0] === 'number',
  );
  assert.ok(firstParam);
  const cfgRes = await editableDispatch('updateBodyConfig', {
    bodyId: 'main',
    active: true,
    profile: { weightKg: 62, heightCm: 165, bodyFatPercent: 22, timezoneOffsetMin: 480, lactating: false },
    parameters: { [firstParam.id]: firstParam.defaultValue },
  });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.value.restarted, true);
  assert.match(cfgRes.value.backupName, /^body-state\.json\.bak\.\d+$/);
  assert.equal(readdirSync(dir).some((f) => f === cfgRes.value.backupName), true);
  assert.equal(cfgRes.value.config.profile.weightKg, 62);
  assert.equal(cfgRes.value.config.profile.heightCm, 165);
  assert.equal(cfgRes.value.config.profile.timezoneOffsetMin, 480);
  assert.equal(cfgRes.value.config.parameters[firstParam.id], firstParam.defaultValue);
  assert.equal(readdirSync(dir).some((name) => name.includes('.tmp')), false);

  // 4. updateBodyAssembly converts to v3 checkpoint, detects frozen parts on unload, and honors purgeFrozenParts
  const maleRes = await editableDispatch('updateBodyAssembly', {
    bodyId: 'main',
    presetId: 'adult-male',
  });
  assert.equal(maleRes.ok, true);
  assert.equal(maleRes.value.moduleIds.includes('testes'), true);

  const savedV3 = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(savedV3.schemaVersion, 3);
  assert.ok(savedV3.bodyDefinition);

  const revertKeepFrozen = await editableDispatch('updateBodyAssembly', {
    bodyId: 'main',
    presetId: 'adult-default',
    purgeFrozenParts: false,
  });
  assert.equal(revertKeepFrozen.ok, true);
  assert.equal(revertKeepFrozen.value.frozenPartIds.includes('testes'), true);
  const afterKeep = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(afterKeep.snapshot.parts.testes, undefined);
  assert.ok(afterKeep.retiredParts.testes);
  assert.equal(registry.facade.gatewayById('main').getState().parts.testes, undefined);
  const keepOverview = await editableDispatch('getOverview', { bodyId: 'main' });
  assert.equal(keepOverview.ok, true);
  assert.ok(keepOverview.value.retiredParts?.testes);

  const revertPurgeFrozen = await editableDispatch('updateBodyAssembly', {
    bodyId: 'main',
    presetId: 'adult-default',
    purgeFrozenParts: true,
  });
  assert.equal(revertPurgeFrozen.ok, true);
  assert.deepEqual(revertPurgeFrozen.value.frozenPartIds, []);
  const afterPurge = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(afterPurge.retiredParts, undefined);
  assert.equal(afterPurge.snapshot.parts.testes, undefined);

  // 5. createBody + updateSessionRoutes persist bodies.json cleanly
  const createRes = await editableDispatch('createBody', {
    bodyId: 'bob',
    presetId: 'adult-default',
    profile: { weightKg: 80, heightCm: 180 },
    sessionPattern: 'sess-bob*',
  });
  assert.equal(createRes.ok, true);
  assert.equal(createRes.value.bodyId, 'bob');
  assert.equal(existsSync(join(dir, 'bodies.json')), true);

  const routeRes = await editableDispatch('updateSessionRoutes', {
    defaultId: 'bob',
    sessions: { 'sess-main*': 'main', 'sess-bob*': 'bob' },
  });
  assert.equal(routeRes.ok, true);
  assert.equal(routeRes.value.defaultId, 'bob');
  assert.deepEqual(routeRes.value.sessions, { 'sess-main*': 'main', 'sess-bob*': 'bob' });
  assert.equal(readdirSync(dir).some((name) => name.includes('.tmp')), false);

  // 6. Read-only / attach mode strictly rejects every write RPC with dsh-body/read-only (HTTP 403)
  const readOnlyViewer = await startViewServer({
    urls: [`main=http://127.0.0.1:${registry.facade.gatewayById('main').port}`],
    port: 0,
  });
  t.after(async () => {
    await readOnlyViewer.close();
  });

  const roOverviewRes = await fetch(`${readOnlyViewer.url}/rpc/getOverview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bodyId: 'main' }),
  });
  const roOverview = await roOverviewRes.json();
  assert.equal(roOverview.ok, true);
  assert.equal(roOverview.value.editable, false);

  for (const endpoint of ['validateBodyChange', 'updateBodyConfig', 'updateBodyAssembly', 'createBody', 'updateSessionRoutes', 'reloadBody']) {
    const res = await fetch(`${readOnlyViewer.url}/rpc/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bodyId: 'main' }),
    });
    assert.equal(res.status, 403, `${endpoint} must return 403 in read-only attach mode`);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'dsh-body/read-only');
  }
});

test('parameter catalog exposes source parameter note text in notes so UI keyword search can match remarks', () => {
  const catalog = listParameterCatalog();
  assert.ok(catalog.length > 400, 'expected the real parameter catalog to cover hundreds of entries');

  // Every catalog entry must carry the singular `note` of its source *.parameters.json item in its output `notes` field.
  let checked = 0;
  for (const entry of catalog) {
    const source = JSON.parse(readFileSync(fileURLToPath(bodyFileUrl(entry.fileRef)), 'utf8'));
    const item = source.parameters.find((p) => p.id === entry.id);
    assert.ok(item, `catalog entry ${entry.id} must exist in ${entry.fileRef}`);
    assert.equal(entry.notes, typeof item.note === 'string' ? item.note : '', `notes mismatch for ${entry.id}`);
    if (entry.notes) checked += 1;
  }
  assert.ok(checked > 400, 'real parameter notes must survive the catalog mapping instead of collapsing to empty strings');

  // Regression for UI config panel search: a keyword quoted from a note must match through `notes`, not through id/owner.
  const target = catalog.find((c) => c.id === 'stomachSensory.referenceVolumeMl');
  assert.ok(target);
  const keyword = target.notes.slice(0, 8).toLowerCase();
  assert.ok(keyword.length >= 4);
  assert.equal(target.id.toLowerCase().includes(keyword), false);
  const matches = catalog.filter(
    (c) => c.id.toLowerCase().includes(keyword)
      || (c.owner && c.owner.toLowerCase().includes(keyword))
      || (c.notes && c.notes.toLowerCase().includes(keyword)),
  );
  assert.equal(matches.some((c) => c.id === target.id), true);
});

test('dsh-7ih.13: validateBodyChange and updateBodyConfig warn about pending actions cancelled by category switch changes', async (t) => {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  const femaleManifest = fileURLToPath(new URL('../body-modules.female.json', import.meta.url));
  let registry = null;
  const initialGw = startGateway({
    bodyId: 'main',
    manifestPath: femaleManifest,
    statePath,
    port: 0,
    autoTick: false,
    defaultNsfw: true,
    defaultNsfwSexual: true,
    defaultNsfwLactation: true,
  });
  t.after(async () => {
    if (registry) await registry.stop();
    else await initialGw.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await initialGw.ready;

  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGw }],
    specs: [{
      id: 'main',
      manifestPath: femaleManifest,
      statePath,
      port: 0,
      nsfw: true,
      nsfwSexual: true,
      nsfwLactation: true,
    }],
    defaultId: 'main',
    sessions: {},
    hasBodiesConfig: false,
    rootStatePath: statePath,
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });
  const editableView = createBodyViewService(registry.facade, {
    host: { platform: 'standalone', label: 'Standalone' },
    admin: registry,
  });
  const dispatch = createViewRpcDispatcher(editableView);

  const enqueueRes = await fetch(`http://127.0.0.1:${initialGw.port}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'milk-q1', type: 'express_milk' }),
  });
  assert.equal(enqueueRes.status, 202);

  // Assembly dry-run omitting nsfwSexual/nsfwLactation preserves saved enabled flags and does not emit false disable warning
  const assemblyDry = await dispatch('validateBodyChange', {
    kind: 'assembly',
    bodyId: 'main',
    presetId: 'adult-female',
  });
  assert.equal(assemblyDry.ok, true);
  assert.equal(assemblyDry.value.ok, true);
  assert.deepEqual(assemblyDry.value.affectedPendingActionIds, []);

  // Disabling nsfwLactation preflight warns about milk-q1
  const cfgDry = await dispatch('validateBodyChange', {
    kind: 'config',
    bodyId: 'main',
    nsfwLactation: false,
  });
  assert.equal(cfgDry.ok, true);
  assert.equal(cfgDry.value.ok, true);
  assert.deepEqual(cfgDry.value.affectedPendingActionIds, [
    { id: 'milk-q1', type: 'express_milk', failedReason: 'nsfwLactation-disabled' },
  ]);
  assert.equal(cfgDry.value.warnings.some((w) => w.includes('nsfwLactation-disabled')), true);

  // Applying updateBodyConfig surfaces the warning and restarts with milk-q1 cancelled
  const applied = await dispatch('updateBodyConfig', {
    bodyId: 'main',
    nsfwLactation: false,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.value.warnings.some((w) => w.includes('nsfwLactation-disabled')), true);
  const receipt = await (await fetch(`http://127.0.0.1:${registry.facade.gatewayById('main').port}/actions/milk-q1`)).json();
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.failedReason, 'nsfwLactation-disabled');
});

test('dsh-7ih.17: view-service serves read-only getGraph RPC and overview.graph with /schema fallback on legacy servers', async (t) => {
  const dir = makeTempDir(t);
  const statePath = join(dir, 'body-state.json');
  const manifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));

  const gw = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: FIXED_NOW,
  });
  t.after(async () => {
    await gw.stop();
  });
  await gw.ready;
  await gw.tick();

  // Remote client against live Gateway reads /graph directly
  const remote = createRemoteGatewayClient({ id: 'remote', baseUrl: `http://127.0.0.1:${gw.port}` });
  const remoteGraph = await remote.getGraph();
  assert.equal(remoteGraph.readonly, true);
  assert.equal(remoteGraph.summary.mountedNodeCount, readManifest(manifestPath).scripts.length);
  assert.equal(remoteGraph.generatedFrom.observedRounds, 1);

  // Read-only view service (admin: null) exposes getGraph and attaches graph inside getOverview
  const roRegistry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: gw }],
    specs: [{ id: 'main', statePath, port: gw.port }],
    defaultId: 'main',
    sessions: {},
    hasBodiesConfig: false,
    rootStatePath: statePath,
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });
  const roView = createBodyViewService(roRegistry.facade, {
    host: { platform: 'standalone', label: 'Standalone' },
    admin: null,
  });
  const dispatch = createViewRpcDispatcher(roView);

  const graphRpc = await dispatch('getGraph', { bodyId: 'main' });
  assert.equal(graphRpc.ok, true);
  assert.equal(graphRpc.value.graph.summary.mountedNodeCount, readManifest(manifestPath).scripts.length);
  assert.equal(graphRpc.value.graph.generatedFrom.observedRounds, 1);

  const overviewRpc = await dispatch('getOverview', { bodyId: 'main' });
  assert.equal(overviewRpc.ok, true);
  assert.equal(overviewRpc.value.editable, false);
  assert.equal(overviewRpc.value.graph.summary.transferEdgeCount, 19);

  // Legacy remote fallback: 404 from /graph falls back seamlessly to static graph built from /schema
  const legacyClient = createRemoteGatewayClient({
    id: 'legacy',
    baseUrl: 'http://127.0.0.1:65530',
    fetchImpl: async (url) => {
      if (url.endsWith('/graph')) {
        return new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/schema')) {
        return new Response(JSON.stringify(gw.getSchema()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
  const fallbackGraph = await legacyClient.getGraph();
  assert.equal(fallbackGraph.summary.mountedNodeCount, readManifest(manifestPath).scripts.length);
  assert.equal(fallbackGraph.summary.transferEdgeCount, 19);
  assert.equal(fallbackGraph.diagnostics.observedDiff.available, false);
});
