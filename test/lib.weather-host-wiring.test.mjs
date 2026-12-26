import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { applyDshBodyPlugin } from '../index.js';
import { startGateway } from '../gateway.js';
import {
  buildOpenMeteoUrl,
  containsRawIpFieldOrValue,
  createRecordedWeatherSnapshot,
  parseOpenMeteoCurrent,
  resolveCoarseLocation,
} from '../lib/weather.js';
import { createWeatherPoller, resolveWeatherConfig } from '../lib/weather-poller.js';
import { createOpenClawBodyPlugin } from '../openclaw/index.js';
import { makeTempDir, until } from '../test-support/harness.mjs';
import { runWeatherSyncOnce } from '../tools/sync-weather.mjs';

const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const baseNow = Date.parse('2026-12-26T12:00:00+08:00');

function mockOpenMeteoResponse(overrides = {}) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        current: {
          time: '2026-12-26T12:00',
          temperature_2m: 16.5,
          relative_humidity_2m: 58,
          wind_speed_10m: 5.2,
          precipitation: 0,
          uv_index: 4.8,
          shortwave_radiation: 520,
          ...overrides,
        },
      };
    },
  };
}

function makeDshContext(home, agentsMap = new Map()) {
  const registeredTools = new Map();
  const disposers = [];
  const ctx = {
    get(service) {
      if (service === 'profileContext') return { home };
      if (service === 'agents') return agentsMap;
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
        return () => {
          registeredTools.delete(definition.name);
        };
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

function makeOpenClawApi({ pluginConfig = {}, stateDir }) {
  const services = [];
  const toolRegistrations = [];
  const api = {
    id: 'dsh-body',
    name: 'DSH Virtual Body',
    registrationMode: 'full',
    pluginConfig,
    logger: { info() {}, warn() {}, error() {} },
    resolvePath: (p) => p,
    runtime: {
      state: { resolveStateDir: () => stateDir },
      llm: { complete: async () => ({ text: '{}' }) },
      system: {
        enqueueSystemEvent: () => true,
        enqueueSessionEvent: () => ({ id: 'evt', cancel: () => false, accepted: Promise.resolve({ ok: true }), settled: Promise.resolve({ ok: true }) }),
      },
    },
    registerTool(factory, opts) {
      toolRegistrations.push({ factory, opts });
    },
    on() {},
    registerService(service) {
      services.push(service);
    },
  };
  return { api, services };
}

test('resolveCoarseLocation defaults omitted resolution to coordinates (4 decimals) and only rounds to 2 decimals when resolution is explicitly city', async () => {
  const coordDefault = await resolveCoarseLocation({
    manualLocation: { label: 'Hangzhou', latitude: 30.27416, longitude: 120.15514 },
  });
  assert.equal(coordDefault.status, 'resolved');
  assert.deepEqual(coordDefault.location, {
    label: 'Hangzhou',
    latitude: 30.2742,
    longitude: 120.1551,
    resolution: 'coordinates',
  });

  const explicitCity = await resolveCoarseLocation({
    manualLocation: { label: 'Hangzhou', latitude: 30.27416, longitude: 120.15514, resolution: 'city' },
  });
  assert.equal(explicitCity.status, 'resolved');
  assert.deepEqual(explicitCity.location, {
    label: 'Hangzhou',
    latitude: 30.27,
    longitude: 120.16,
    resolution: 'city',
  });

  const url = buildOpenMeteoUrl(coordDefault.location);
  assert.ok(url.includes('uv_index'));
  assert.ok(url.includes('shortwave_radiation'));
  assert.equal(url.includes('apparent_temperature'), false);
  assert.equal(url.includes('pollen'), false);

  const parsed = parseOpenMeteoCurrent({
    current: {
      time: '2026-12-26T12:00',
      temperature_2m: 18,
      relative_humidity_2m: 55,
      wind_speed_10m: 3.4,
      precipitation: 0.2,
      uv_index: 6.1,
      shortwave_radiation: 640,
      apparent_temperature: 17.2,
    },
  }, { fetchedAtMs: baseNow, ttlMs: 900_000, location: coordDefault.location });
  assert.equal(parsed.uvIndex, 6.1);
  assert.equal(parsed.shortwaveRadiationWm2, 640);
  assert.equal(Object.hasOwn(parsed, 'apparentTemperatureC'), false);
  assert.equal(Object.hasOwn(parsed, 'pollen'), false);
});

test('resolveWeatherConfig enforces explicit coarse coordinates, perBody overrides, and rejects raw IP or allowIpLocation', () => {
  const off = resolveWeatherConfig({}, { specs: [{ id: 'main' }] });
  assert.equal(off.enabled, false);
  assert.equal(off.policies.size, 0);

  const valid = resolveWeatherConfig({
    weather: {
      location: { label: 'Hangzhou', latitude: 30.27416, longitude: 120.15514 },
      ttlMs: 600_000,
      perBody: {
        bodyB: { enabled: false },
      },
    },
  }, { specs: [{ id: 'main' }, { id: 'bodyB' }] });
  assert.equal(valid.enabled, true);
  assert.equal(valid.policies.has('main'), true);
  assert.equal(valid.policies.has('bodyB'), false);
  assert.equal(valid.policies.get('main').location.latitude, 30.2742);
  assert.equal(valid.policies.get('main').location.resolution, 'coordinates');

  assert.throws(
    () => resolveWeatherConfig({ weather: { allowIpLocation: true, location: { latitude: 30, longitude: 120 } } }, { specs: [{ id: 'main' }] }),
    /allowIpLocation/,
  );
  assert.throws(
    () => resolveWeatherConfig({ weather: { location: { label: '203.0.113.9', latitude: 30, longitude: 120 } } }, { specs: [{ id: 'main' }] }),
    /raw IP/,
  );
  assert.throws(
    () => resolveWeatherConfig({ weather: { location: { latitude: 30, longitude: 120 }, perBody: { ghost: { enabled: false } } } }, { specs: [{ id: 'main' }] }),
    /unknown body/,
  );
  assert.throws(
    () => resolveWeatherConfig({ weather: { enabled: true } }, { specs: [{ id: 'main' }] }),
    /requires location/,
  );
});

test('createWeatherPoller caches while dormant, injects upon bind without duplicates, and preserves stale cache offline', async (t) => {
  const dir = makeTempDir();
  let clockMs = baseNow;
  let fetchCount = 0;
  let offline = false;

  const gateway = startGateway({
    bodyId: 'main',
    manifestPath: fullManifest,
    statePath: join(dir, 'body-state.json'),
    port: 0,
    autoTick: false,
    requireBinding: true,
    now: () => clockMs,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;

  const { policies } = resolveWeatherConfig({
    weather: {
      location: { label: 'Hangzhou', latitude: 30.2741, longitude: 120.1551 },
      ttlMs: 60_000,
      refreshIntervalMs: 60_000,
    },
  }, { specs: [{ id: 'main' }] });

  const poller = createWeatherPoller({
    policies,
    getEntries: () => [{ id: 'main', gateway }],
    now: () => clockMs,
    fetchImpl: async (url) => {
      fetchCount += 1;
      assert.equal(containsRawIpFieldOrValue(url), false);
      if (offline) throw new Error('offline from 198.51.100.12');
      return mockOpenMeteoResponse();
    },
  });
  t.after(() => poller.stop());

  // 1. While dormant/unbound: fetches and caches in memory, does not enqueue 409 actions.
  const dormantRes = await poller.runOnce();
  assert.equal(dormantRes[0].status, 'cached_dormant');
  assert.equal(fetchCount, 1);
  assert.equal(gateway.getState().parts.climate.outdoor, null);

  // 2. After binding: syncBound hits fresh cache (zero extra fetch) and enqueues set_outdoor_weather with boundSessionId.
  await gateway.bindSession('sess-weather-1');
  const boundRes = await poller.syncBound('main');
  assert.equal(boundRes.status, 'injected');
  assert.equal(boundRes.fromCache, true);
  assert.equal(fetchCount, 1);
  await gateway.tick();

  let outdoor = gateway.getState().parts.climate.outdoor;
  assert.ok(outdoor);
  assert.equal(outdoor.temperature2mC, 16.5);
  assert.equal(outdoor.relativeHumidity2mPct, 58);
  assert.equal(outdoor.windSpeed10mMs, 5.2);
  assert.equal(outdoor.uvIndex, 4.8);
  assert.equal(outdoor.shortwaveRadiationWm2, 520);
  assert.equal(outdoor.stale, false);
  assert.equal(containsRawIpFieldOrValue(gateway.getState()), false);

  // 3. Running again within TTL does not enqueue duplicate actions.
  const repeatRes = await poller.runOnce();
  assert.equal(repeatRes[0].status, 'unchanged');
  assert.equal(fetchCount, 1);

  // 4. After TTL expires + offline error: stale snapshot is preserved without raw IP leakage.
  clockMs += 120_000;
  offline = true;
  const offlineRes = await poller.runOnce();
  assert.equal(fetchCount, 2);
  assert.equal(offlineRes[0].status, 'injected');
  assert.equal(offlineRes[0].stale, true);
  assert.equal(containsRawIpFieldOrValue(offlineRes), false);
  // Clock jumped 2 minutes ahead of checkpoint wallTimeMs, so tick through the due round.
  await gateway.tick();
  await gateway.tick();
  outdoor = gateway.getState().parts.climate.outdoor;
  assert.equal(outdoor.stale, true);
  assert.equal(outdoor.temperature2mC, 16.5);
});

test('DSH plugin wires weather poller into real gateway lifecycle without manual set_outdoor_weather', async (t) => {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  let clockMs = baseNow;
  let gatewayRef = null;
  let fetchCalls = 0;

  const host = makeDshContext(dir);
  t.after(async () => {
    await host.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  await applyDshBodyPlugin(
    host.ctx,
    {
      manifestPath: fullManifest,
      statePath,
      port: 0,
      weather: {
        location: { label: 'Hangzhou', latitude: 30.2741, longitude: 120.1551 },
        ttlMs: 60_000,
        refreshIntervalMs: 60_000,
      },
    },
    {
      startGatewayImpl(opts) {
        gatewayRef = startGateway({ ...opts, autoTick: false, now: () => clockMs });
        return gatewayRef;
      },
      weatherNow: () => clockMs,
      weatherFetchImpl: async (url) => {
        fetchCalls += 1;
        assert.ok(url.startsWith('https://api.open-meteo.com/v1/forecast?'));
        return mockOpenMeteoResponse({ temperature_2m: 21.4, relative_humidity_2m: 47, wind_speed_10m: 3.1, uv_index: 5.5, shortwave_radiation: 610 });
      },
    },
  );

  assert.ok(gatewayRef);
  await until(() => fetchCalls >= 1);
  // Bind session after startup -> coordinateBind notifies weatherPoller.syncBound immediately!
  await gatewayRef.bindSession('sess-dsh-wx');
  await until(() => gatewayRef.listActions().some((a) => a.type === 'set_environment' && a.action?.op === 'set_outdoor_weather'));
  await gatewayRef.tick();

  const outdoor = gatewayRef.getState().parts.climate.outdoor;
  assert.ok(outdoor);
  assert.equal(outdoor.temperature2mC, 21.4);
  assert.equal(outdoor.relativeHumidity2mPct, 47);
  assert.equal(outdoor.windSpeed10mMs, 3.1);
  assert.equal(outdoor.uvIndex, 5.5);
  assert.equal(outdoor.shortwaveRadiationWm2, 610);
  assert.equal(outdoor.stale, false);
  const rawSaved = readFileSync(statePath, 'utf8');
  assert.equal(containsRawIpFieldOrValue(JSON.parse(rawSaved)), false);
});

test('OpenClaw plugin declares weather schema and auto-injects sanitized outdoor weather into bound gateway', async (t) => {
  const manifest = JSON.parse(readFileSync(new URL('../openclaw.plugin.json', import.meta.url), 'utf8'));
  assert.ok(manifest.configSchema.properties.weather);
  assert.equal(manifest.configSchema.properties.weather.additionalProperties, false);

  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  let clockMs = baseNow;
  let gatewayRef = null;

  const harness = makeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      manifestPath: fullManifest,
      port: 0,
      autoBindSessionKey: 'agent:main:main',
      weather: {
        location: { label: 'Suzhou', latitude: 31.2989, longitude: 120.5853 },
        ttlMs: 60_000,
        refreshIntervalMs: 60_000,
      },
    },
  });

  const plugin = createOpenClawBodyPlugin({
    autoTick: false,
    startGatewayImpl(opts) {
      gatewayRef = startGateway({ ...opts, now: () => clockMs });
      return gatewayRef;
    },
    weatherNow: () => clockMs,
    weatherFetchImpl: async () => mockOpenMeteoResponse({ temperature_2m: 19.2, relative_humidity_2m: 62, wind_speed_10m: 2.8, uv_index: 3.3, shortwave_radiation: 410 }),
  });
  plugin.register(harness.api);

  t.after(async () => {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  });

  await harness.services[0].start();
  await until(() => gatewayRef.listActions().some((a) => a.type === 'set_environment' && a.action?.op === 'set_outdoor_weather'));
  await gatewayRef.tick();

  const outdoor = gatewayRef.getState().parts.climate.outdoor;
  assert.ok(outdoor);
  assert.equal(outdoor.temperature2mC, 19.2);
  assert.equal(outdoor.relativeHumidity2mPct, 62);
  assert.equal(outdoor.uvIndex, 3.3);
  assert.equal(outdoor.shortwaveRadiationWm2, 410);
  assert.equal(outdoor.location.label, 'Suzhou');
  assert.equal(outdoor.location.resolution, 'coordinates');
});

test('standalone tools/sync-weather.mjs discovers boundSessionId from /health and injects outdoor snapshot via HTTP', async (t) => {
  const dir = makeTempDir();
  const gateway = startGateway({
    manifestPath: fullManifest,
    statePath: join(dir, 'body-state.json'),
    port: 0,
    autoTick: false,
    requireBinding: true,
    now: () => baseNow,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  await gateway.bindSession('sess-cli-wx');

  const result = await runWeatherSyncOnce({
    url: `http://127.0.0.1:${gateway.port}`,
    location: { label: 'Nanjing', latitude: 32.0603, longitude: 118.7969 },
    now: () => baseNow,
    weatherFetchImpl: async () => mockOpenMeteoResponse({ temperature_2m: 13.5, relative_humidity_2m: 70, wind_speed_10m: 6.0, uv_index: 2.5, shortwave_radiation: 280 }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.injected, true);
  assert.equal(result.statusCode, 202);
  await gateway.tick();

  const outdoor = gateway.getState().parts.climate.outdoor;
  assert.equal(outdoor.temperature2mC, 13.5);
  assert.equal(outdoor.windSpeed10mMs, 6.0);
  assert.equal(outdoor.uvIndex, 2.5);
  assert.equal(outdoor.shortwaveRadiationWm2, 280);

  // Raw IP in CLI label is rejected before any fetch or HTTP call.
  await assert.rejects(
    () => runWeatherSyncOnce({
      url: `http://127.0.0.1:${gateway.port}`,
      location: { label: '203.0.113.5', latitude: 32.06, longitude: 118.8 },
    }),
    /raw IP/,
  );

  // Fallback snapshot helper still works with new optional fields.
  const rec = createRecordedWeatherSnapshot({
    temperature2mC: 15,
    relativeHumidity2mPct: 50,
    uvIndex: 4,
    shortwaveRadiationWm2: 350,
  });
  assert.equal(rec.uvIndex, 4);
  assert.equal(rec.shortwaveRadiationWm2, 350);
});

test('OpenClaw plugin handles dormant->bind syncBound, perBody weather isolation, and synced runtime packaging', async (t) => {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  const bodyBStatePath = join(dir, 'body-b-state.json');
  writeFileSync(join(dir, 'bodies.json'), JSON.stringify({
    default: 'main',
    bodies: {
      main: { statePath, manifestPath: fullManifest, port: 0 },
      bodyB: { statePath: bodyBStatePath, manifestPath: fullManifest, port: 0 },
    },
    sessions: {
      'agent:main:main': 'main',
      'agent:beta:main': 'bodyB',
    },
  }));

  let clockMs = baseNow;
  const gatewaysByBody = new Map();
  let fetchCount = 0;

  const harness = makeOpenClawApi({
    stateDir: dir,
    pluginConfig: {
      statePath,
      manifestPath: fullManifest,
      port: 0,
      weather: {
        location: { label: 'Hangzhou', latitude: 30.2741, longitude: 120.1551 },
        ttlMs: 60_000,
        refreshIntervalMs: 60_000,
        perBody: {
          bodyB: { enabled: false },
        },
      },
    },
  });

  const plugin = createOpenClawBodyPlugin({
    autoTick: false,
    startGatewayImpl(opts) {
      const gw = startGateway({ ...opts, now: () => clockMs });
      gatewaysByBody.set(opts.bodyId, gw);
      return gw;
    },
    weatherNow: () => clockMs,
    weatherFetchImpl: async () => {
      fetchCount += 1;
      return mockOpenMeteoResponse({ temperature_2m: 20.5, relative_humidity_2m: 52, wind_speed_10m: 3.7, uv_index: 4.2, shortwave_radiation: 480 });
    },
  });
  plugin.register(harness.api);

  t.after(async () => {
    await harness.services[0].stop();
    rmSync(dir, { recursive: true, force: true });
  });

  await harness.services[0].start();
  await until(() => fetchCount >= 1);

  const mainGw = gatewaysByBody.get('main');
  const bodyBGw = gatewaysByBody.get('bodyB');
  assert.ok(mainGw && bodyBGw);
  assert.equal(mainGw.getState().parts.climate.outdoor, null, 'dormant main caches without 409 injection');

  // Bind both bodies after startup -> main receives cached weather via coordinateBind->syncBound, bodyB stays disabled.
  await mainGw.bindSession('agent:main:main');
  await bodyBGw.bindSession('agent:beta:main');
  await until(() => mainGw.listActions().some((a) => a.type === 'set_environment' && a.action?.op === 'set_outdoor_weather'));
  await mainGw.tick();
  await bodyBGw.tick();

  assert.equal(mainGw.getState().parts.climate.outdoor.temperature2mC, 20.5);
  assert.equal(mainGw.getState().parts.climate.outdoor.uvIndex, 4.2);
  assert.equal(bodyBGw.getState().parts.climate.outdoor, null, 'perBody.bodyB.enabled=false must stay disabled');

  // Synced OpenClaw package includes weather-poller and imports cleanly.
  const syncTarget = join(dir, 'synced-openclaw-plugin');
  const syncScript = fileURLToPath(new URL('../tools/sync-openclaw-plugin.mjs', import.meta.url));
  execFileSync(process.execPath, [syncScript, syncTarget], { stdio: 'pipe' });
  assert.equal(existsSync(join(syncTarget, 'lib', 'weather-poller.js')), true);
  assert.equal(existsSync(join(syncTarget, 'openclaw.plugin.json')), true);
  const syncedMod = await import(pathToFileURL(join(syncTarget, 'openclaw', 'index.js')).href);
  assert.equal(typeof syncedMod.default?.register, 'function');
});
