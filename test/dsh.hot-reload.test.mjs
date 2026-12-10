import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apply } from '../index.js';
import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry, dryRunAssembly } from '../gateway/body-admin.js';
import { createBodyViewService, createViewRpcDispatcher } from '../gateway/view-service.js';
import { createBodyHotReloader } from '../gateway/watcher.js';
import { readManifest, saveBodyManifest } from '../gateway/config.js';
import { checkpoint, until } from '../test-support/harness.mjs';

const PARAMETERS_MODULE_URL = pathToFileURL(
  fileURLToPath(new URL('../lib/parameters.js', import.meta.url)),
).href;

function makePluginHost(home, agentsMap = new Map()) {
  const registeredTools = new Map();
  const disposers = [];
  const listeners = new Map();
  const sections = new Map();
  const contexts = new Map();
  let rpcHandler = null;

  const ctx = {
    get(service) {
      if (service === 'profileContext') return { home };
      if (service === 'agents') return agentsMap;
      if (service === 'systemPrompt') {
        return {
          section(entry) {
            sections.set(entry.name, entry);
            return () => sections.delete(entry.name);
          },
          context(entry) {
            contexts.set(entry.name, entry);
            return () => contexts.delete(entry.name);
          },
        };
      }
      if (service === 'connection') {
        return {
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
      }
      throw new Error(`Unknown service: ${service}`);
    },
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') disposers.push(disposer);
      return disposer;
    },
    inject(deps, callback) {
      if (deps.includes('connection')) {
        callback({
          get: ctx.get,
          effect: ctx.effect,
        });
      }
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
  };

  return {
    ctx,
    registeredTools,
    listeners,
    sections,
    contexts,
    get rpcHandler() {
      return rpcHandler;
    },
    callOwnerRpc(endpoint, payload = {}) {
      assert.ok(rpcHandler, 'RPC handler should be registered');
      return rpcHandler(endpoint, payload, null, { principal: { kind: 'owner' } });
    },
    disposeSyncFireAndForget() {
      const promises = [];
      for (const disposer of [...disposers].reverse()) {
        const res = disposer?.();
        if (res && typeof res.then === 'function') promises.push(res);
      }
      return Promise.allSettled(promises);
    },
    async disposeAll() {
      for (const disposer of [...disposers].reverse()) {
        await disposer?.();
      }
    },
  };
}

async function allocateFreePort() {
  const srv = createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

function versionedOrganSource(versionTag, stepDelta = 1, extraInitialField = null) {
  const extraInitial = extraInitialField ? `, ${extraInitialField}: ${JSON.stringify(versionTag)}` : '';
  const extraFieldDecl = extraInitialField ? `\n  ${extraInitialField}: { unit: 'label', mode: 'absolute' },` : '';
  return `
export const id = 'counter';
export const initialState = { count: 0, version: ${JSON.stringify(versionTag)}${extraInitial} };
export const fields = {
  count: { unit: 'count', mode: 'absolute' },
  version: { unit: 'label', mode: 'absolute' },${extraFieldDecl}
};
export function heartbeat(io) {
  const cur = io.read('counter');
  io.write({ ...cur, count: cur.count + ${stepDelta}, version: ${JSON.stringify(versionTag)} });
}
`;
}

function setupVersionedManifest(dir, versionTag = 'v1', extraSource = '') {
  const modulesDir = join(dir, 'modules');
  mkdirSync(modulesDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const scriptPath = join(modulesDir, 'counter.mjs');
  writeFileSync(scriptPath, `${versionedOrganSource(versionTag)}\n${extraSource}`);
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));
  return { manifestPath, scriptPath };
}

test('rapid non-awaited dispose -> apply reuses the same fixed port and statePath without EADDRINUSE', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-port-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'body-state.json');
  const { manifestPath } = setupVersionedManifest(dir, 'v1');
  const fixedPort = await allocateFreePort();

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const host1 = makePluginHost(home);
  const host2 = makePluginHost(home);
  let disposed2 = false;
  t.after(async () => {
    await host1.disposeAll();
    if (!disposed2) await host2.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host1.ctx, { manifestPath, statePath, port: fixedPort });
  const health1 = await fetch(`http://127.0.0.1:${fixedPort}/health`).then((r) => r.json());
  assert.equal(health1.active, true);

  // Simulate a Cordis host reload that triggers dispose synchronously without awaiting async teardown.
  const firstCleanup = host1.disposeSyncFireAndForget();
  await apply(host2.ctx, { manifestPath, statePath, port: fixedPort });
  await firstCleanup;

  const health2 = await fetch(`http://127.0.0.1:${fixedPort}/health`).then((r) => r.json());
  assert.equal(health2.active, true);
  assert.equal(host1.registeredTools.size, 0);
  assert.equal(host2.registeredTools.size, 4);

  await host2.disposeAll();
  disposed2 = true;
});

test('disposing during boot aborts cleanly with zero leaked listeners, tools, or systemPrompt hooks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-early-dispose-'));
  const home = join(dir, 'profile');
  const statePath = join(dir, 'body-state.json');
  const { manifestPath } = setupVersionedManifest(
    dir,
    'slow',
    'await new Promise((r) => setTimeout(r, 150));',
  );

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const host = makePluginHost(home);
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const bootPromise = apply(host.ctx, { manifestPath, statePath, port: 0 });
  await new Promise((r) => setTimeout(r, 30));
  await host.disposeAll();

  // Must settle cleanly without throwing "stopped before becoming ready"
  await assert.doesNotReject(bootPromise);
  assert.equal(host.registeredTools.size, 0);
  assert.equal(host.sections.size, 0);
  assert.equal(host.contexts.size, 0);
  assert.equal(host.rpcHandler, null);
  for (const set of host.listeners.values()) {
    assert.equal(set.size, 0);
  }
});

test('reloadBody RPC validates in temp worker before stopping, reloads edited scripts, toggles active, and syncs bodies.json', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-rpc-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const { manifestPath, scriptPath } = setupVersionedManifest(dir, 'v1');
  writeFileSync(statePath, JSON.stringify({ ...checkpoint(), boundSessionId: 'sess-main' }));

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const host = makePluginHost(home);
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const mainPort = await allocateFreePort();
  await apply(host.ctx, { manifestPath, statePath, port: mainPort });

  // Verify initial v1
  const initialState = await host.callOwnerRpc('getState', { bodyId: 'main' });
  assert.equal(initialState.ok, true);
  assert.equal(initialState.value.state.parts.counter.version, 'v1');
  const beforePort = mainPort;

  // 1. Write broken syntax to script -> preflight fails with ZERO downtime
  writeFileSync(scriptPath, 'export const id = "counter"; export function run( { broken syntax');
  const badReload = await host.callOwnerRpc('reloadBody', { bodyId: 'main' });
  assert.equal(badReload.ok, false);
  assert.equal(badReload.error.code, 'dsh-body/validation-failed');

  // Existing gateway must still be alive on its original port
  const stillAlive = await fetch(`http://127.0.0.1:${beforePort}/health`).then((r) => r.json());
  assert.equal(stillAlive.active, true);

  // 2. Write valid v2 script -> reloadBody picks up fresh Worker ESM code on main itself
  writeFileSync(scriptPath, versionedOrganSource('v2', 5, 'reloadedTag'));
  const goodReload = await host.callOwnerRpc('reloadBody', { bodyId: 'main' });
  assert.equal(goodReload.ok, true);
  assert.equal(goodReload.value.restarted, true);
  assert.equal(goodReload.value.mode, 'single');
  const mainAfterReload = await host.callOwnerRpc('getState', { bodyId: 'main' });
  assert.equal(mainAfterReload.ok, true);
  assert.equal(mainAfterReload.value.state.parts.counter.reloadedTag, 'v2');

  // Verify new script runs (fresh startup does not overwrite existing count, so verify via v2 on new body or active toggle)
  const pauseRes = await host.callOwnerRpc('reloadBody', { bodyId: 'main', active: false });
  assert.equal(pauseRes.ok, true);
  assert.equal(pauseRes.value.active, false);
  assert.equal(pauseRes.value.backupNames.length, 1);

  const resumeRes = await host.callOwnerRpc('reloadBody', { bodyId: 'main', active: true });
  assert.equal(resumeRes.ok, true);
  assert.equal(resumeRes.value.active, true);

  // 3. Re-read bodies.json: malformed JSON rejects before stopping anything
  const bodiesJsonPath = join(stateDir, 'bodies.json');
  writeFileSync(bodiesJsonPath, '{ not valid json');
  const badTopo = await host.callOwnerRpc('reloadBody', {});
  assert.equal(badTopo.ok, false);
  assert.equal(badTopo.error.code, 'dsh-body/validation-failed');
  assert.equal((await host.callOwnerRpc('listBodies')).value.bodies.length, 1);

  // 4. Write valid bodies.json adding body "alice" with session routing
  const aliceStatePath = join(stateDir, 'bodies', 'alice', 'body-state.json');
  writeFileSync(bodiesJsonPath, JSON.stringify({
    default: 'main',
    bodies: {
      main: { statePath, manifestPath },
      alice: { statePath: aliceStatePath, manifestPath },
    },
    sessions: {
      'sess-main': 'main',
      'sess-alice': 'alice',
    },
  }, null, 2));

  const addTopo = await host.callOwnerRpc('reloadBody', {});
  assert.equal(addTopo.ok, true);
  assert.equal(addTopo.value.mode, 'full');
  assert.equal(addTopo.value.topologyReloaded, true);
  assert.deepEqual(addTopo.value.added, ['alice']);
  assert.deepEqual(addTopo.value.reloaded, ['main']);
  assert.deepEqual(addTopo.value.removed, []);

  // Alice boots fresh with v2 script!
  const aliceState = await host.callOwnerRpc('getState', { bodyId: 'alice' });
  assert.equal(aliceState.ok, true);
  assert.equal(aliceState.value.state.parts.counter.version, 'v2');

  // Verify coordinateBind is wired on reloaded/added bodies (sess-main cannot bind to alice over HTTP)
  const alicePort = addTopo.value.bodies.find((b) => b.id === 'alice').port;
  const conflictBind = await fetch(`http://127.0.0.1:${alicePort}/bind`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'sess-main' }),
  });
  assert.equal(conflictBind.status, 409);

  // 5. Edit bodies.json to remove alice -> full reload stops alice and closes its port
  writeFileSync(bodiesJsonPath, JSON.stringify({
    default: 'main',
    bodies: {
      main: { statePath, manifestPath },
    },
    sessions: {
      'sess-main': 'main',
    },
  }, null, 2));

  const removeTopo = await host.callOwnerRpc('reloadBody', {});
  assert.equal(removeTopo.ok, true);
  assert.deepEqual(removeTopo.value.removed, ['alice']);
  assert.equal((await host.callOwnerRpc('listBodies')).value.bodies.length, 1);
  await assert.rejects(() => fetch(`http://127.0.0.1:${alicePort}/health`));
});

test('reloadBody respects v3 frozen parameterFiles by default and refreshes them when refreshParameters is true', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-v3-params-'));
  const modulesDir = join(dir, 'modules');
  mkdirSync(modulesDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');

  const paramFile = join(modulesDir, 'sensor.parameters.json');
  const writeParam = (val) => writeFileSync(paramFile, JSON.stringify({
    schemaVersion: 1,
    owner: 'sensor',
    parameters: [
      { id: 'sensor.gain', value: val, unit: 'ratio', status: 'design', source: null, note: 'test gain' },
    ],
  }, null, 2));
  writeParam(1);

  const scriptPath = join(modulesDir, 'sensor.mjs');
  writeFileSync(scriptPath, `
import { loadParameters } from ${JSON.stringify(PARAMETERS_MODULE_URL)};
const params = loadParameters(new URL('./sensor.parameters.json', import.meta.url));
export const id = 'sensor';
export const initialState = { gainSeen: params['sensor.gain'], ticks: 0 };
export const fields = {
  gainSeen: { unit: 'ratio', mode: 'absolute' },
  ticks: { unit: 'count', mode: 'absolute' },
};
export function heartbeat(io) {
  const cur = io.read('sensor');
  io.write({ gainSeen: params['sensor.gain'], ticks: cur.ticks + 1 });
}
`);

  const scriptUrl = pathToFileURL(scriptPath).href;
  const dry = await dryRunAssembly({
    scripts: [scriptUrl],
    startupScripts: [],
    allowedExtraUrls: new Set([scriptUrl]),
  });
  assert.equal(dry.ok, true, dry.errors?.join('; '));

  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint(),
    schemaVersion: 3,
    bodyDefinition: {
      ...dry.normalizedDefinition,
      catchUpMinutes: 0,
      scriptTimeoutMs: 2000,
    },
    snapshot: {
      simulatedSeconds: 0,
      parts: { sensor: { gainSeen: 1, ticks: 0 } },
    },
  }, null, 2));

  t.mock.method(console, 'log', () => {});

  const initialGw = startGateway({
    bodyId: 'main',
    host: { platform: 'standalone', label: 'Standalone' },
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
  });
  let registry = null;
  t.after(async () => {
    if (registry) await registry.stop();
    else await initialGw.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await initialGw.ready;

  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGw }],
    specs: [{ id: 'main', statePath, port: 0, manifestPath: null }],
    rootStatePath: statePath,
    defaultId: 'main',
    hasBodiesConfig: false,
    sessions: {},
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });
  const dispatch = createViewRpcDispatcher(createBodyViewService(registry.facade, { admin: registry }));

  // Change parameter file on disk from 1 -> 7
  writeParam(7);

  // Default reloadBody keeps frozen v3 parameterFiles (gain stays 1)
  const keepRes = await dispatch('reloadBody', { bodyId: 'main' });
  assert.equal(keepRes.ok, true);
  await registry.facade.gatewayById('main').tick();
  assert.equal(registry.facade.gatewayById('main').getState().parts.sensor.gainSeen, 1);

  // Explicit refreshParameters: true backs up and refreshes v3 parameterFiles (gain becomes 7)
  const refreshRes = await dispatch('reloadBody', { bodyId: 'main', refreshParameters: true });
  assert.equal(refreshRes.ok, true);
  assert.equal(refreshRes.value.backupNames.length, 1);
  await registry.facade.gatewayById('main').tick();
  assert.equal(registry.facade.gatewayById('main').getState().parts.sensor.gainSeen, 7);
});

test('opt-in watch mode auto-reloads edited organ scripts and bodies.json additions cleanly', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-watch-'));
  const home = join(dir, 'profile');
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const { manifestPath, scriptPath } = setupVersionedManifest(dir, 'v1');

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const host = makePluginHost(home);
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(host.ctx, {
    manifestPath,
    statePath,
    port: 0,
    watch: { debounceMs: 50 },
  });

  assert.equal((await host.callOwnerRpc('getState', { bodyId: 'main' })).value.state.parts.counter.version, 'v1');

  // Edit script on disk and also add a second body via bodies.json
  writeFileSync(scriptPath, versionedOrganSource('v3', 1));
  const bodiesJsonPath = join(stateDir, 'bodies.json');
  const secondStatePath = join(stateDir, 'bodies', 'beta', 'body-state.json');
  writeFileSync(bodiesJsonPath, JSON.stringify({
    default: 'main',
    bodies: {
      main: { statePath, manifestPath },
      beta: { statePath: secondStatePath, manifestPath },
    },
    sessions: {
      'sess-beta': 'beta',
    },
  }, null, 2));

  await until(async () => {
    const list = await host.callOwnerRpc('listBodies');
    return list.ok && list.value.bodies.some((b) => b.id === 'beta');
  }, 5000);

  const betaState = await host.callOwnerRpc('getState', { bodyId: 'beta' });
  assert.equal(betaState.ok, true);
  assert.equal(betaState.value.state.parts.counter.version, 'v3');
  assert.equal(existsSync(secondStatePath), true);
});

async function seedFemaleLactatingV3Copy(dir, {
  legacyNsfwOnly = false,
} = {}) {
  const femaleManifestPath = fileURLToPath(new URL('../body-modules.female.json', import.meta.url));
  const femaleManifest = readManifest(femaleManifestPath);
  const savedManifest = saveBodyManifest(femaleManifest);
  const initialParams = {
    'breastComposition.bilateralTissueVolumeMl': 520,
    'breastComposition.fibroglandularVolumePct': 50,
    'mammaryGlands.basalMilkRateMlPerMin': 0.8,
    'mammaryGlands.galactorrheaRateMlPerMin': 0,
  };
  const dry = await dryRunAssembly({
    scripts: savedManifest.scripts,
    startupScripts: savedManifest.startupScripts,
    profile: { weightKg: 50, heightCm: 155, bodyFatPercent: null, timezoneOffsetMin: null, lactating: true },
    parameters: initialParams,
    nsfwSexual: true,
    nsfwLactation: true,
  });
  assert.equal(dry.ok, true, dry.errors?.join('; '));

  const parts = structuredClone(dry.initialParts);
  parts.mammaryGlands = {
    ...parts.mammaryGlands,
    lactating: true,
    galactorrhea: false,
    inductionProgress: 0.998,
    storedMilkMl: 26.73,
    fullnessMm: 9.35,
  };
  parts.pituitary = {
    ...parts.pituitary,
    prolactinNgMl: 36.8,
  };

  const statePath = join(dir, 'body-state.milk.v3.json');
  const cp = {
    ...checkpoint(),
    schemaVersion: 3,
    boundSessionId: 'sess-pan',
    ...(legacyNsfwOnly
      ? { nsfw: true }
      : { nsfw: true, nsfwSexual: true, nsfwLactation: true }),
    bodyDefinition: {
      ...dry.normalizedDefinition,
      catchUpMinutes: 0,
      scriptTimeoutMs: 5000,
    },
    snapshot: {
      simulatedSeconds: 600,
      parts,
    },
  };
  writeFileSync(statePath, JSON.stringify(cp, null, 2));

  const bodiesJsonPath = join(dir, 'bodies.json');
  writeFileSync(bodiesJsonPath, JSON.stringify({
    default: 'main',
    bodies: {
      main: {
        port: 0,
        statePath,
        nsfw: true,
        manifestPath: null,
      },
    },
    sessions: {
      'sess-pan': 'main',
    },
  }, null, 2));

  return { statePath, bodiesJsonPath };
}

test('controlled updateBodyConfig turns off lactation while preserving size 520 and nsfwSexual across 2 write-backs and reloads, rejecting invalid edits without state pollution', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-lactation-rpc-'));
  const { statePath } = await seedFemaleLactatingV3Copy(dir, { legacyNsfwOnly: true });

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const initialGw = startGateway({
    bodyId: 'main',
    host: { platform: 'dsh', label: 'DSH' },
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    requireBinding: true,
    defaultNsfw: true,
    defaultNsfwSexual: true,
    defaultNsfwLactation: true,
  });
  let registry = null;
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
      statePath,
      port: 0,
      manifestPath: null,
      nsfw: true,
      nsfwSexual: true,
      nsfwLactation: true,
    }],
    rootStatePath: statePath,
    specDefaults: { resolvedPort: 0, nsfw: true, nsfwSexual: true, nsfwLactation: true },
    defaultId: 'main',
    hasBodiesConfig: true,
    sessions: { 'sess-pan': 'main' },
    host: { platform: 'dsh', label: 'DSH' },
    requireBinding: true,
    autoTick: false,
  });
  const dispatch = createViewRpcDispatcher(createBodyViewService(registry.facade, { admin: registry }));

  // Confirm initial state: lactation on, breast size 520
  assert.equal(registry.facade.gatewayById('main').getHealth().nsfwLactation, true);
  assert.equal(registry.facade.gatewayById('main').getHealth().nsfwSexual, true);
  assert.equal(registry.facade.gatewayById('main').getState().parts.breastComposition.bilateralTissueVolumeMl, 520);

  // 1. Invalid changes must be rejected BEFORE stopping gateway or creating backups or polluting disk
  const beforeDisk = readFileSync(statePath, 'utf8');
  const beforeBaks = readdirSync(dir).filter((f) => f.includes('.bak.'));
  const beforeGw = registry.facade.gatewayById('main');

  for (const invalidPayload of [
    { bodyId: 'main', nsfwLactation: 'false' },
    { bodyId: 'main', lactation: false },
    { bodyId: 'main', profile: { weightKg: 999 } },
    { bodyId: 'main', parametersPatch: { 'breastComposition.bilateralTissueVolumeMl': -5 } },
  ]) {
    const bad = await dispatch('updateBodyConfig', invalidPayload);
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'dsh-body/validation-failed');
  }
  assert.equal(registry.facade.gatewayById('main'), beforeGw, 'gateway must never restart on invalid config');
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.bak.')), beforeBaks, 'no backup should be created on invalid config');
  assert.equal(readFileSync(statePath, 'utf8'), beforeDisk, 'checkpoint on disk must stay untouched on invalid config');

  // 2. Controlled update: turn off lactation via updateBodyConfig + parametersPatch (preserving size 520 & nsfwSexual!)
  const updateRes = await dispatch('updateBodyConfig', {
    bodyId: 'main',
    nsfwLactation: false,
    profile: { lactating: false },
    parametersPatch: { 'mammaryGlands.basalMilkRateMlPerMin': 0 },
  });
  assert.equal(updateRes.ok, true);
  assert.equal(updateRes.value.restarted, true);
  assert.equal(updateRes.value.config.nsfwLactation, false);
  assert.equal(updateRes.value.config.nsfwSexual, true);
  assert.equal(updateRes.value.config.profile.lactating, false);
  assert.equal(updateRes.value.config.parameters['breastComposition.bilateralTissueVolumeMl'], 520);

  // Express milk action is immediately blocked
  const blockedMilk = await registry.facade.gatewayById('main').submitAction({
    id: 'act-milk-blocked',
    type: 'express_milk',
    sessionId: 'sess-pan',
  });
  assert.equal(blockedMilk.statusCode, 403);

  // 3. Survives 2 real heartbeat write-backs (disk commit #1 and #2)
  for (let round = 1; round <= 2; round += 1) {
    await registry.facade.gatewayById('main').tick();
    const gw = registry.facade.gatewayById('main');
    assert.equal(gw.getHealth().nsfwLactation, false, `write-back #${round}: memory nsfwLactation`);
    assert.equal(gw.getHealth().nsfwSexual, true, `write-back #${round}: memory nsfwSexual`);
    assert.equal(gw.getState().parts.mammaryGlands.lactating, false, `write-back #${round}: mammaryGlands.lactating`);
    assert.equal(gw.getState().parts.mammaryGlands.storedMilkMl, 0, `write-back #${round}: storedMilkMl`);
    assert.equal(gw.getState().parts.breastComposition.bilateralTissueVolumeMl, 520, `write-back #${round}: size 520`);

    const onDisk = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(onDisk.nsfwLactation, false, `write-back #${round}: disk nsfwLactation`);
    assert.equal(onDisk.nsfwSexual, true, `write-back #${round}: disk nsfwSexual`);
    assert.equal(onDisk.bodyDefinition.profile.lactating, false, `write-back #${round}: disk profile.lactating`);
    assert.equal(onDisk.bodyDefinition.parameters['breastComposition.bilateralTissueVolumeMl'], 520, `write-back #${round}: disk size 520`);
    assert.equal(onDisk.snapshot.parts.mammaryGlands.lactating, false, `write-back #${round}: disk mammaryGlands.lactating`);
    assert.equal(onDisk.snapshot.parts.mammaryGlands.storedMilkMl, 0, `write-back #${round}: disk storedMilkMl`);
  }

  // 4. Survives single reload AND full topology reload (even though bodies.json still has nsfw: true)
  const singleReload = await dispatch('reloadBody', { bodyId: 'main' });
  assert.equal(singleReload.ok, true);
  const fullReload = await dispatch('reloadBody', {});
  assert.equal(fullReload.ok, true);
  await registry.facade.gatewayById('main').tick();

  const finalGw = registry.facade.gatewayById('main');
  assert.equal(finalGw.getHealth().nsfwLactation, false);
  assert.equal(finalGw.getHealth().nsfwSexual, true);
  assert.equal(finalGw.getConfig().profile.lactating, false);
  assert.equal(finalGw.getConfig().parameters['breastComposition.bilateralTissueVolumeMl'], 520);
  assert.equal(finalGw.getState().parts.mammaryGlands.lactating, false);
  assert.equal(finalGw.getState().parts.mammaryGlands.storedMilkMl, 0);
  assert.equal(finalGw.getState().parts.breastComposition.bilateralTissueVolumeMl, 520);
});

test('declarative bodies.json config turns off lactation via watch without watching checkpoint or looping, and rejects invalid config cleanly', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-hot-lactation-watch-'));
  const { statePath, bodiesJsonPath } = await seedFemaleLactatingV3Copy(dir);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});

  const initialGw = startGateway({
    bodyId: 'main',
    host: { platform: 'dsh', label: 'DSH' },
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    requireBinding: true,
    defaultNsfw: true,
    defaultNsfwSexual: true,
    defaultNsfwLactation: true,
  });
  let registry = null;
  let reloader = null;
  t.after(async () => {
    await reloader?.close();
    if (registry) await registry.stop();
    else await initialGw.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await initialGw.ready;

  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGw }],
    specs: [{
      id: 'main',
      statePath,
      port: 0,
      manifestPath: null,
      nsfw: true,
      nsfwSexual: true,
      nsfwLactation: true,
    }],
    rootStatePath: statePath,
    specDefaults: { resolvedPort: 0, nsfw: true, nsfwSexual: true, nsfwLactation: true },
    defaultId: 'main',
    hasBodiesConfig: true,
    sessions: { 'sess-pan': 'main' },
    host: { platform: 'dsh', label: 'DSH' },
    requireBinding: true,
    autoTick: false,
  });

  // Verify watch targets NEVER include runtime checkpoint
  const watchTargets = registry.getWatchTargets();
  assert.equal(watchTargets.bodiesJsonPath, bodiesJsonPath);
  for (const b of watchTargets.bodies) {
    assert.equal(b.manifestPaths.includes(statePath), false);
    assert.equal(b.watchDirs.includes(dir), false);
  }

  let reloadCount = 0;
  const watchErrors = [];
  reloader = createBodyHotReloader({
    registry,
    debounceMs: 50,
    onReload() { reloadCount += 1; },
    onError(err) { watchErrors.push(err); },
  });

  // 1. Update declarative bodies.json config to turn off lactation (keep size 520 & nsfwSexual: true)
  const validBodies = {
    default: 'main',
    bodies: {
      main: {
        port: 0,
        statePath,
        nsfw: true,
        manifestPath: null,
        config: {
          nsfwLactation: false,
          profile: { lactating: false },
          parametersPatch: { 'mammaryGlands.basalMilkRateMlPerMin': 0 },
        },
      },
    },
    sessions: { 'sess-pan': 'main' },
  };
  writeFileSync(bodiesJsonPath, JSON.stringify(validBodies, null, 2));
  await until(() => reloadCount === 1, 5000);

  // 2. Two runtime checkpoint write-backs must NOT trigger any reload loop, and must keep lactation off & size 520
  await registry.facade.gatewayById('main').tick();
  await registry.facade.gatewayById('main').tick();
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(reloadCount, 1, 'runtime checkpoint write-backs must never trigger watch reload');

  // 3. Controlled RPC update that also syncs bodies.json must NOT bounce-trigger watch reload
  await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 50 } });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(reloadCount, 1, 'internal bodies.json sync must not bounce-trigger reload loop');

  // 4. Invalid declarative edit in bodies.json triggers one validation error, does not pollute state, does not loop
  const gwBeforeInvalid = registry.facade.gatewayById('main');
  const invalidBodies = structuredClone(validBodies);
  invalidBodies.bodies.main.config = {
    nsfwLactation: false,
    parametersPatch: { 'breastComposition.bilateralTissueVolumeMl': -10 },
  };
  writeFileSync(bodiesJsonPath, JSON.stringify(invalidBodies, null, 2));
  await until(() => watchErrors.length === 1, 5000);
  await new Promise((r) => setTimeout(r, 250));

  assert.equal(watchErrors.length, 1, 'invalid bodies.json must not loop');
  assert.equal(reloadCount, 1, 'invalid bodies.json must not perform reload');
  assert.equal(registry.facade.gatewayById('main'), gwBeforeInvalid, 'live gateway must stay untouched on invalid edit');

  // Restore valid bodies.json & run explicit reloadBody -> still closed & size 520
  writeFileSync(bodiesJsonPath, JSON.stringify(validBodies, null, 2));
  await until(() => reloadCount === 2, 5000);
  await registry.facade.gatewayById('main').tick();

  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(onDisk.nsfwLactation, false);
  assert.equal(onDisk.nsfwSexual, true);
  assert.equal(onDisk.bodyDefinition.profile.lactating, false);
  assert.equal(onDisk.bodyDefinition.parameters['breastComposition.bilateralTissueVolumeMl'], 520);
  assert.equal(onDisk.snapshot.parts.mammaryGlands.lactating, false);
  assert.equal(onDisk.snapshot.parts.mammaryGlands.storedMilkMl, 0);
  assert.equal(onDisk.snapshot.parts.breastComposition.bilateralTissueVolumeMl, 520);
});
