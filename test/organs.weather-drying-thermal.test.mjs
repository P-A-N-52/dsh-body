import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { heartbeatSeconds, readManifest } from '../gateway/config.js';
import { applyHeartbeatResult, createFieldRegistry } from '../gateway/operations.js';
import { createBodyRunner } from '../gateway/runner.js';
import { summarizeGarmentInstance } from '../lib/wardrobe.js';
import {
  ISO_9920_REFERENCE,
  LEGACY_WHOLE_BODY_THERMAL_AUDIT,
  evaluateClothingThermalInterface,
} from '../lib/wardrobe-thermal.js';
import {
  buildOpenMeteoUrl,
  containsRawIpFieldOrValue,
  createRecordedWeatherSnapshot,
  createWeatherService,
  parseOpenMeteoCurrent,
  resolveCoarseLocation,
  toOutdoorWeatherAction,
} from '../lib/weather.js';
import { clothingMultipliers } from '../organs/body-inputs/clothing.ts';
import { createBodyTools } from '../tools.js';
import { RACCUGLIA_DESIGN_SCENARIO_INPUTS, sweatConservationErrorG } from '../tools/verify-raccuglia-2018-clothing.mjs';
import { makeTempDir } from '../test-support/harness.mjs';

const now = Date.parse('2026-12-09T09:00:00+08:00');
const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function fakeExec(overrides = {}) {
  return {
    agent: { session: { id: overrides.sessionId ?? 'session-weather-dry' } },
    call: { id: overrides.callId ?? 'call-1' },
  };
}

async function startFullBody(t, options = {}) {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  if (options.seed) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(options.seed));
  }
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test.
    }
  }
  let clockMs = options.nowMs ?? now;
  const gateway = startGateway({
    manifestPath: fullManifest,
    statePath,
    port: 0,
    autoTick: false,
    now: () => clockMs,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  const tools = createBodyTools(gateway, { defaultNsfw: false });
  return {
    dir,
    statePath,
    gateway,
    tools,
    advanceClockMs(deltaMs) {
      clockMs += deltaMs;
    },
  };
}

function fullWaterConservation(clothingPart) {
  const sweat = sweatConservationErrorG(clothingPart);
  const ledger = clothingPart.moistureLedger;
  let garmentRinseG = 0;
  let garmentOtherG = 0;
  for (const item of Object.values(clothingPart.wardrobe ?? {})) {
    for (const zw of Object.values(item?.zoneWaterG ?? {})) {
      garmentRinseG += zw?.rinseG ?? 0;
      garmentOtherG += zw?.otherG ?? 0;
    }
  }
  const rinseAccounted = garmentRinseG + ledger.garmentRinseEvaporatedG + ledger.garmentRinseClearedG;
  const otherAccounted = garmentOtherG + ledger.garmentOtherEvaporatedG + ledger.garmentOtherClearedG;
  return {
    sweatAbsErrorG: sweat.absErrorG,
    rinseAbsErrorG: Math.abs(ledger.rinseAddedToGarmentG - rinseAccounted),
    otherAbsErrorG: Math.abs(ledger.rainAddedToGarmentG - otherAccounted),
  };
}

test('weather location enforces manual priority, default-off IP, local-only resolver, no city guessing, and zero raw IP leakage', async () => {
  // 1. Missing manual location + default allowIpLocation=false -> unconfigured, never guesses a city.
  let resolverCalled = false;
  const offResult = await resolveCoarseLocation({
    localIpResolver: () => {
      resolverCalled = true;
      return { city: 'Shanghai', latitude: 31.2304, longitude: 121.4737 };
    },
    rawExitIp: '203.0.113.42',
  });
  assert.equal(offResult.status, 'unconfigured');
  assert.equal(offResult.location, null);
  assert.equal(resolverCalled, false);

  // 2. Manual city ALWAYS takes priority over IP even when allowIpLocation=true.
  const manualWins = await resolveCoarseLocation({
    manualLocation: { label: 'Hangzhou', latitude: 30.2741, longitude: 120.1551 },
    allowIpLocation: true,
    localIpResolver: () => {
      resolverCalled = true;
      return { city: 'Beijing', latitude: 39.9042, longitude: 116.4074 };
    },
    rawExitIp: '203.0.113.42',
  });
  assert.equal(manualWins.status, 'resolved');
  assert.equal(manualWins.source, 'manual');
  assert.equal(manualWins.location.label, 'Hangzhou');
  assert.equal(resolverCalled, false);

  // 3. Enabled IP without localIpResolver -> unavailable, does NOT call network or guess a city.
  const noLocalDb = await resolveCoarseLocation({ allowIpLocation: true, rawExitIp: '203.0.113.42' });
  assert.equal(noLocalDb.status, 'unavailable');
  assert.equal(noLocalDb.location, null);

  // 4. Enabled IP WITH local resolver -> coarse city rounding (~0.01 deg) and raw IP discarded immediately.
  const localHit = await resolveCoarseLocation({
    allowIpLocation: true,
    rawExitIp: '203.0.113.42',
    localIpResolver: (ip) => ({
      city: 'Shanghai',
      latitude: 31.23456,
      longitude: 121.47891,
      ip, // Even if local resolver echoes raw IP, normalizer must drop it!
    }),
  });
  assert.equal(localHit.status, 'resolved');
  assert.equal(localHit.source, 'local_ip_coarse');
  assert.deepEqual(localHit.location, {
    label: 'Shanghai',
    latitude: 31.23,
    longitude: 121.48,
    resolution: 'city',
  });
  assert.equal(containsRawIpFieldOrValue(localHit), false);
  assert.equal(JSON.stringify(localHit).includes('203.0.113.42'), false);

  // 5. Open-Meteo official URL never carries IP and requests wind_speed_unit=ms.
  const url = buildOpenMeteoUrl(localHit.location);
  assert.ok(url.startsWith('https://api.open-meteo.com/v1/forecast?'));
  assert.ok(url.includes('current=temperature_2m%2Crelative_humidity_2m%2Cwind_speed_10m%2Cprecipitation'));
  assert.ok(url.includes('wind_speed_unit=ms'));
  assert.equal(url.includes('203.0.113.42'), false);

  // 6. Error redaction strips raw IP from resolver failures.
  const localErr = await resolveCoarseLocation({
    allowIpLocation: true,
    rawExitIp: '203.0.113.42',
    localIpResolver: () => {
      throw new Error('Lookup failed for 203.0.113.42');
    },
  });
  assert.equal(localErr.status, 'error');
  assert.equal(localErr.reason.includes('203.0.113.42'), false);
  assert.ok(localErr.reason.includes('[redacted-ip]'));
});

test('tick-external Open-Meteo weather service caches, times out, and preserves valid cache or manual fallback offline without blocking', async () => {
  let clockMs = now;
  let fetchCalls = 0;
  let mode = 'ok';
  const fetchImpl = async (url, { signal }) => {
    fetchCalls += 1;
    assert.ok(url.includes('api.open-meteo.com/v1/forecast'));
    if (mode === 'offline') throw new Error('ENETUNREACH from 198.51.100.7');
    if (mode === 'timeout') {
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')));
      });
    }
    return {
      ok: true,
      async json() {
        return {
          current: {
            time: '2026-12-09T09:00',
            temperature_2m: 14.2,
            relative_humidity_2m: 68,
            wind_speed_10m: 4.6,
            precipitation: 0,
          },
        };
      },
    };
  };

  const svc = createWeatherService({
    manualLocation: { label: 'Hangzhou', latitude: 30.27, longitude: 120.16 },
    fetchImpl,
    ttlMs: 60_000,
    timeoutMs: 30,
    now: () => clockMs,
  });

  // First fetch populates cache.
  const r1 = await svc.refresh();
  assert.equal(r1.ok, true);
  assert.equal(r1.fromCache, false);
  assert.equal(fetchCalls, 1);
  assert.equal(r1.weather.temperature2mC, 14.2);
  assert.equal(r1.weather.relativeHumidity2mPct, 68);
  assert.equal(r1.weather.windSpeed10mMs, 4.6);
  assert.equal(r1.weather.windReferenceHeightM, 10);
  assert.equal(r1.weather.precipitationMm, 0);
  assert.equal(r1.weather.observationTimeIso, '2026-12-09T09:00');
  assert.equal(r1.weather.source, 'open-meteo');
  assert.equal(r1.weather.stale, false);

  // Within TTL: served from cache without calling fetch.
  clockMs += 30_000;
  const r2 = await svc.refresh();
  assert.equal(r2.ok, true);
  assert.equal(r2.fromCache, true);
  assert.equal(fetchCalls, 1);
  assert.equal(r2.weather.stale, false);

  // After TTL expires + offline error: retains valid cached weather marked stale=true and redacts IP in error.
  clockMs += 60_000;
  mode = 'offline';
  const r3 = await svc.refresh();
  assert.equal(r3.ok, true);
  assert.equal(r3.fromCache, true);
  assert.equal(r3.weather.stale, true);
  assert.equal(r3.weather.temperature2mC, 14.2);
  assert.equal(r3.error.includes('198.51.100.7'), false);
  assert.equal(containsRawIpFieldOrValue(r3), false);

  // Timeout aborts cleanly and still preserves cached weather.
  mode = 'timeout';
  const r4 = await svc.refresh();
  assert.equal(r4.ok, true);
  assert.equal(r4.weather.stale, true);
  assert.equal(r4.weather.temperature2mC, 14.2);

  // Service with no cache + offline falls back to explicit manual weather snapshot cleanly.
  const offlineFallbackSvc = createWeatherService({
    manualLocation: { label: 'Nanjing', latitude: 32.06, longitude: 118.80 },
    fetchImpl: async () => { throw new Error('offline'); },
    fallbackWeather: createRecordedWeatherSnapshot({
      temperature2mC: 12,
      relativeHumidity2mPct: 60,
      source: 'manual',
    }),
    now: () => clockMs,
  });
  const r5 = await offlineFallbackSvc.refresh();
  assert.equal(r5.ok, true);
  assert.equal(r5.usedFallback, true);
  assert.equal(r5.weather.temperature2mC, 12);
  assert.equal(r5.weather.source, 'manual');

  // Parse sanity: rejects invalid Open-Meteo response explicitly.
  assert.throws(() => parseOpenMeteoCurrent({}), /missing current/);
});

test('indoor climate is never overwritten by outdoor weather or 10m wind, and body_act rejects raw IP payloads', async (t) => {
  const { gateway, tools, statePath } = await startFullBody(t);

  // Reject raw IP field or IPv4 address at body_act boundary before enqueue so checkpoint.actions never stores it.
  const ipKeyReject = await tools.body_act.execute(
    { type: 'set_environment', airTemperatureC: 22, relativeHumidityPct: 50, rawIp: '203.0.113.5' },
    fakeExec({ callId: 'ip-key' }),
  );
  assert.equal(ipKeyReject.ok, false);
  assert.equal(ipKeyReject.statusCode, 400);

  const ipValReject = await tools.body_act.execute(
    { type: 'set_environment', op: 'set_outdoor_weather', weather: { temperature2mC: 10, relativeHumidity2mPct: 80, location: { label: '203.0.113.5', latitude: 30, longitude: 120 } } },
    fakeExec({ callId: 'ip-val' }),
  );
  assert.equal(ipValReject.ok, false);
  assert.equal(ipValReject.statusCode, 400);

  // Set explicit indoor room climate, then ingest a cold windy rainy outdoor snapshot.
  assert.equal(gateway.submitAction({
    id: 'indoor-room',
    type: 'set_environment',
    op: 'set_indoor',
    airTemperatureC: 23,
    relativeHumidityPct: 48,
  }).statusCode, 202);
  const outdoorSnap = createRecordedWeatherSnapshot({
    temperature2mC: 8,
    relativeHumidity2mPct: 92,
    windSpeed10mMs: 9.5,
    precipitationMm: 3.4,
    observationTimeIso: '2026-12-09T09:00',
    fetchedAtMs: now,
    ttlMs: 120_000,
    source: 'open-meteo',
    location: { label: 'Hangzhou', latitude: 30.27, longitude: 120.16, resolution: 'city' },
  });
  assert.equal(gateway.submitAction(toOutdoorWeatherAction(outdoorSnap, { id: 'outdoor-1' })).statusCode, 202);
  await gateway.tick();

  const state = gateway.getState();
  // Indoor microclimate and active body climate MUST stay 23 °C / 48% RH (NOT overwritten by 8 °C / 92% / 9.5 m/s!).
  assert.equal(state.parts.climate.airTemperatureC, 23);
  assert.equal(state.parts.climate.relativeHumidityPct, 48);
  assert.equal(state.parts.climate.indoor.airTemperatureC, 23);
  assert.equal(state.parts.climate.indoor.relativeHumidityPct, 48);
  assert.equal(state.parts.climate.indoor.airSpeedMs, null);
  assert.equal(state.parts.climate.outdoor.temperature2mC, 8);
  assert.equal(state.parts.climate.outdoor.windSpeed10mMs, 9.5);
  assert.equal(state.parts.climate.outdoor.windReferenceHeightM, 10);
  assert.equal(state.parts.climate.outdoor.precipitationMm, 3.4);
  assert.equal(state.parts.climate.exposure.environment, 'indoor');

  // Switch body outdoors -> active airTemperatureC switches to outdoor 2m value, while indoor stays 23/48 intact.
  assert.equal(gateway.submitAction({
    id: 'go-out',
    type: 'set_environment',
    op: 'set_exposure',
    environment: 'outdoor_sheltered',
  }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.climate.airTemperatureC, 8);
  assert.equal(gateway.getState().parts.climate.relativeHumidityPct, 92);
  assert.equal(gateway.getState().parts.climate.indoor.airTemperatureC, 23);
  assert.equal(gateway.getState().parts.climate.exposure.rainSheltered, true);

  // Return indoors -> restores indoor room climate cleanly.
  assert.equal(gateway.submitAction({
    id: 'go-in',
    type: 'set_environment',
    op: 'set_exposure',
    environment: 'indoor',
  }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.climate.airTemperatureC, 23);
  assert.equal(gateway.getState().parts.climate.relativeHumidityPct, 48);

  // Confirm raw IP string never landed in saved body-state.json.
  const rawStateText = readFileSync(statePath, 'utf8');
  assert.equal(rawStateText.includes('203.0.113.5'), false);
});

test('natural drying separates indoor/outdoor/sheltered/rain, keeps uncalibrated drying unknown, separates washed vs sweaty wet duration, and completes wash->hang->dry->rewear with exact conservation', async (t) => {
  const { gateway } = await startFullBody(t);

  // Seed 6 starter garments and configure sweat + explicit design drying rates ONLY for cotton/polyester (NOT blend!).
  const dryingConfig = {
    ...RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig,
    dryingRatesGPerMin: {
      status: 'design',
      indoor: {
        cotton_tshirt_raccuglia2018: 5,
        polyester_sport_shirt_raccuglia2018: 8,
      },
      outdoor_sheltered: {
        polyester_sport_shirt_raccuglia2018: 10,
      },
      outdoor_exposed: {
        cotton_tshirt_raccuglia2018: 6,
      },
    },
  };

  for (const act of [
    { id: 'seed', type: 'wardrobe', op: 'seed_starter' },
    { id: 'env-in', type: 'set_environment', op: 'set_indoor', airTemperatureC: 24, relativeHumidityPct: 45 },
    { id: 'wear-cot', type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' },
    { id: 'cfg', type: 'wardrobe', op: 'configure_moisture', config: dryingConfig },
    { id: 'ex-1', type: 'exercise', intensity: 0.7, durationMin: 10 },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  for (let i = 0; i < 12; i += 1) await gateway.tick();

  // Remove sweaty cotton T-shirt -> moves to laundry; cool down.
  assert.equal(gateway.submitAction({ id: 'rm-cot', type: 'wardrobe', op: 'remove', instanceId: 'starter-cotton-tshirt' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'cool', type: 'set_environment', op: 'set_indoor', airTemperatureC: 19, relativeHumidityPct: 45 }).statusCode, 202);
  await gateway.tick();

  // Meanwhile:
  // 1) Wash polyester shirt (30 g rinse) and hang indoor -> explicit design rate 8 g/min.
  // 2) Wash blend long-sleeve (20 g rinse) and hang indoor -> NO design rate for blend -> MUST stay uncalibrated_unknown (0 deduction)!
  // 3) Leave sweaty cotton T-shirt in laundry -> tracks sweatyWetDurationMin separately from washed rinseWetDurationMin!
  for (const act of [
    { id: 'wash-poly', type: 'wardrobe', op: 'wash', instanceId: 'starter-polyester-shirt', rinseWaterG: 30, dryingContext: 'indoor' },
    { id: 'wash-blend', type: 'wardrobe', op: 'wash', instanceId: 'starter-blend-long-sleeve', rinseWaterG: 20, dryingContext: 'indoor' },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  await gateway.tick();

  // Set stormy outdoor weather with precipitationMm=5 (NO design rainCatch -> must not fabricate rain, and must NOT affect indoor hanging!).
  const rainyOutdoor = createRecordedWeatherSnapshot({
    temperature2mC: 11,
    relativeHumidity2mPct: 95,
    windSpeed10mMs: 12,
    precipitationMm: 5,
    source: 'recorded_snapshot',
  });
  assert.equal(gateway.submitAction(toOutdoorWeatherAction(rainyOutdoor, { id: 'rain-out' })).statusCode, 202);
  await gateway.tick(); // Tick 1 of drying: poly drops 30 -> 22 g; blend stays 20 g (unknown); cotton stays sweaty in laundry.

  let clothing = gateway.getState().parts.clothing;
  let poly = summarizeGarmentInstance(clothing.wardrobe['starter-polyester-shirt']);
  let blend = summarizeGarmentInstance(clothing.wardrobe['starter-blend-long-sleeve']);
  let cotton = summarizeGarmentInstance(clothing.wardrobe['starter-cotton-tshirt']);

  assert.ok(Math.abs(poly.totalRinseG - 22) < 1e-9, `indoor drying should deduct 8 g despite outdoor rain: got ${poly.totalRinseG}`);
  assert.equal(poly.dryingRateStatus, 'explicit_design_rate');
  assert.equal(poly.rinseWetDurationMin, 1);
  assert.equal(poly.sweatyWetDurationMin, 0);
  assert.ok(typeof poly.odor === 'number' && poly.odor >= 0 && poly.odor <= 1, 'v0.3: new instances track a 0-1 design odor proxy');

  assert.ok(Math.abs(blend.totalRinseG - 20) < 1e-9, 'uncalibrated blend must NOT auto-deduct water');
  assert.equal(blend.dryingRateStatus, 'uncalibrated_unknown');
  assert.equal(blend.rinseWetDurationMin, 1);
  assert.equal(blend.sweatyWetDurationMin, 0);
  assert.ok(typeof blend.odor === 'number' && blend.odor >= 0 && blend.odor <= 1, 'v0.3: new instances track a 0-1 design odor proxy');

  assert.equal(cotton.location, 'laundry');
  assert.equal(cotton.cleanliness, 'sweaty');
  assert.ok(cotton.sweatyWetDurationMin > 0, 'sweaty laundry tracks sweatyWetDurationMin');
  assert.equal(cotton.rinseWetDurationMin, 0, 'sweaty laundry must stay separate from washed rinseWetDurationMin');
  assert.ok(typeof cotton.odor === 'number' && cotton.odor >= 0 && cotton.odor <= 1, 'v0.3: new instances track a 0-1 design odor proxy');

  // Move washed blend to outdoor_exposed during rain WITHOUT explicit design rainCatch -> pauses drying & adds 0 g rain!
  assert.equal(gateway.submitAction({ id: 'hang-blend-rain', type: 'wardrobe', op: 'hang', instanceId: 'starter-blend-long-sleeve', dryingContext: 'outdoor_exposed' }).statusCode, 202);
  // Move washed poly to outdoor_sheltered during rain -> sheltered from rain, dries at 10 g/min (22 -> 12 -> 2 -> 0)!
  assert.equal(gateway.submitAction({ id: 'hang-poly-sh', type: 'wardrobe', op: 'hang', instanceId: 'starter-polyester-shirt', dryingContext: 'outdoor_sheltered' }).statusCode, 202);
  await gateway.tick(); // action settles (poly was still indoor for this tick: 22 -> 14 g)
  await gateway.tick(); // poly outdoor_sheltered: 14 -> 4 g; blend outdoor_exposed in rain: paused_rain_exposure, 0 g rain added!

  clothing = gateway.getState().parts.clothing;
  poly = summarizeGarmentInstance(clothing.wardrobe['starter-polyester-shirt']);
  blend = summarizeGarmentInstance(clothing.wardrobe['starter-blend-long-sleeve']);
  assert.ok(Math.abs(poly.totalRinseG - 4) < 1e-9);
  assert.equal(poly.totalOtherG, 0, 'outdoor_sheltered must not receive rain');
  assert.equal(blend.dryingRateStatus, 'paused_rain_exposure');
  assert.equal(blend.totalOtherG, 0, 'missing design rain catch must NOT fabricate rain water');

  // With explicit design outdoorRainCatchGPerMmPerMin, outdoor_exposed adds rain ONLY to otherG (never sweat/rinse),
  // while outdoor_sheltered stays shielded and conservation stays exact.
  assert.equal(gateway.submitAction({
    id: 'cfg-rain-catch',
    type: 'wardrobe',
    op: 'configure_moisture',
    config: {
      ...dryingConfig,
      outdoorRainCatchGPerMmPerMin: { status: 'design', rateGPerMmPerMin: 0.4 },
    },
  }).statusCode, 202);
  await gateway.tick(); // config commits, poly finishes drying (4 -> 0 g) on round-start config!
  await gateway.tick(); // next tick: blend outdoor_exposed catches 5 mm * 0.4 = 2.0 g into otherG (sweatG stays 0)
  clothing = gateway.getState().parts.clothing;
  blend = summarizeGarmentInstance(clothing.wardrobe['starter-blend-long-sleeve']);
  poly = summarizeGarmentInstance(clothing.wardrobe['starter-polyester-shirt']);
  assert.ok(Math.abs(blend.totalOtherG - 2.0) < 1e-9, `expected 2.0 g rain in otherG, got ${blend.totalOtherG}`);
  assert.equal(blend.totalSweatG, 0);
  assert.ok(Math.abs(blend.totalRinseG - 20) < 1e-9);
  assert.equal(poly.totalOtherG, 0, 'outdoor_sheltered garment must remain shielded from rain');
  assert.equal(poly.totalWaterG, 0);
  assert.equal(poly.cleanliness, 'clean');
  assert.equal(poly.wetDurationMin, 0);
  assert.equal(poly.rinseWetDurationMin, 0);

  // Re-wear the freshly washed & naturally dried polyester shirt!
  assert.equal(gateway.submitAction({ id: 'rewear-poly', type: 'wardrobe', op: 'wear', instanceId: 'starter-polyester-shirt' }).statusCode, 202);
  await gateway.tick();
  clothing = gateway.getState().parts.clothing;
  assert.equal(clothing.wardrobe['starter-polyester-shirt'].location, 'worn');
  assert.equal(clothing.wardrobe['starter-polyester-shirt'].cleanliness, 'worn_clean');
  assert.equal(clothing.wardrobe['starter-polyester-shirt'].dryingContext, null);

  // Full conservation across sweat, rinse, and rain/other (< 1e-9 g).
  const cons = fullWaterConservation(clothing);
  assert.ok(cons.sweatAbsErrorG < 1e-9);
  assert.ok(cons.rinseAbsErrorG < 1e-9);
  assert.ok(cons.otherAbsErrorG < 1e-9);
});

test('mid-drying restart and offline recorded-weather replay are bit-for-bit reproducible and conserve mass', async (t) => {
  const continuous = await startFullBody(t);
  const splitFirst = await startFullBody(t);

  const actions = [
    { id: 'seed', type: 'wardrobe', op: 'seed_starter' },
    toOutdoorWeatherAction(createRecordedWeatherSnapshot({
      temperature2mC: 26,
      relativeHumidity2mPct: 40,
      windSpeed10mMs: 2.1,
      precipitationMm: 0,
      source: 'recorded_snapshot',
    }), { id: 'out-snap' }),
    {
      id: 'cfg',
      type: 'wardrobe',
      op: 'configure_moisture',
      config: {
        dryingRatesGPerMin: {
          status: 'design',
          outdoor_sheltered: { cotton_tshirt_raccuglia2018: 4 },
        },
      },
    },
    { id: 'wash-c', type: 'wardrobe', op: 'wash', instanceId: 'starter-cotton-tshirt', rinseWaterG: 30, dryingContext: 'outdoor_sheltered' },
  ];

  for (const act of actions) {
    continuous.gateway.submitAction(act);
    splitFirst.gateway.submitAction(act);
  }
  for (let i = 0; i < 6; i += 1) await continuous.gateway.tick();
  for (let i = 0; i < 3; i += 1) await splitFirst.gateway.tick();

  const saved = JSON.parse(readFileSync(splitFirst.statePath, 'utf8'));
  await splitFirst.gateway.stop();
  const splitSecond = await startFullBody(t, { seed: saved });
  for (let i = 0; i < 3; i += 1) await splitSecond.gateway.tick();

  assert.deepEqual(splitSecond.gateway.getState().parts.clothing, continuous.gateway.getState().parts.clothing);
  assert.deepEqual(splitSecond.gateway.getState().parts.climate, continuous.gateway.getState().parts.climate);
  const cons = fullWaterConservation(splitSecond.gateway.getState().parts.clothing);
  assert.ok(cons.rinseAbsErrorG < 1e-9);

  // Offline replay runner with recorded weather snapshot (zero network calls) is deterministic.
  async function runOfflineSnapshotReplay() {
    const runner = createBodyRunner(readManifest(fullManifest));
    try {
      const modules = await runner.describe({ profile: { weightKg: 75, heightCm: 170, timezoneOffsetMin: 480 }, nsfw: null });
      const registry = createFieldRegistry(modules);
      let snapshot = { simulatedSeconds: 0, parts: Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState])) };
      let publishedParts = {};
      for (let round = 1; round <= 5; round += 1) {
        const simSec = round * heartbeatSeconds;
        const res = await runner.heartbeat({
          snapshot,
          publishedParts,
          actions: round === 1 ? actions : [],
          dt: heartbeatSeconds,
          simulatedSeconds: simSec,
          wallTimeMs: now + simSec * 1000,
        });
        ({ snapshot, publishedParts } = applyHeartbeatResult(registry, snapshot, simSec, res));
      }
      return { climate: snapshot.parts.climate, clothing: snapshot.parts.clothing };
    } finally {
      await runner.close();
    }
  }
  const rep1 = await runOfflineSnapshotReplay();
  const rep2 = await runOfflineSnapshotReplay();
  assert.deepEqual(rep1, rep2);
  assert.ok(fullWaterConservation(rep1.clothing).rinseAbsErrorG < 1e-9);
});

test('clear_outdoor_weather restores indoor climate while hanging garments keep their drying context, and remove/remove_layer honor explicit drying targetLocation+dryingContext', async (t) => {
  const { gateway } = await startFullBody(t);

  // Setup: warm rainy outdoor weather, stable indoor room, and outdoor-sheltered drying garment.
  const rainySnap = createRecordedWeatherSnapshot({
    temperature2mC: 10,
    relativeHumidity2mPct: 95,
    windSpeed10mMs: 8,
    precipitationMm: 4,
    source: 'recorded_snapshot',
  });
  for (const act of [
    { id: 'seed', type: 'wardrobe', op: 'seed_starter' },
    { id: 'room', type: 'set_environment', op: 'set_indoor', airTemperatureC: 22, relativeHumidityPct: 45 },
    toOutdoorWeatherAction(rainySnap, { id: 'wx-in' }),
    {
      id: 'cfg-dry',
      type: 'wardrobe',
      op: 'configure_moisture',
      config: {
        dryingRatesGPerMin: { status: 'design', outdoor_sheltered: { cotton_tshirt_raccuglia2018: 4 } },
        garmentEvaporationRateGPerMin: { cotton_tshirt_raccuglia2018: 1 },
      },
    },
    // wash defaults wet laundry to location drying; explicit dryingContext: outdoor_sheltered is honored.
    { id: 'wash-c', type: 'wardrobe', op: 'wash', instanceId: 'starter-cotton-tshirt', rinseWaterG: 20, dryingContext: 'outdoor_sheltered' },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  await gateway.tick();

  let state = gateway.getState();
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].location, 'drying');
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].dryingContext, 'outdoor_sheltered');

  // Body outside in the rain: active climate mirrors outdoor snapshot.
  assert.equal(gateway.submitAction({ id: 'go-out', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' }).statusCode, 202);
  await gateway.tick();
  state = gateway.getState();
  assert.equal(state.parts.climate.airTemperatureC, 10);
  assert.equal(state.parts.climate.exposure.environment, 'outdoor_exposed');
  assert.equal(state.parts.climate.exposure.rainSheltered, null);

  // clear_outdoor_weather: outdoor snapshot gone, active climate restores indoor room values,
  // and the garment's recorded drying context is NOT rewritten by the weather change.
  // Tick accounting so far: wash tick -> 20 g (drying pass precedes actions); go-out tick -> 16 g (sheltered 4 g/min).
  assert.equal(gateway.submitAction({ id: 'wx-clear', type: 'set_environment', op: 'clear_outdoor_weather' }).statusCode, 202);
  await gateway.tick();
  state = gateway.getState();
  assert.equal(state.parts.climate.outdoor, null);
  assert.equal(state.parts.climate.airTemperatureC, 22);
  assert.equal(state.parts.climate.relativeHumidityPct, 45);
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].dryingContext, 'outdoor_sheltered');
  // Round-start snapshot lag: clothing reads the PRE-clear climate on this round, so one last sheltered
  // deduction (16 -> 12 g) and explicit_design_rate are expected HERE — this is pipeline ordering,
  // not the generic fallback rate applying without weather.
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].dryingRateStatus, 'explicit_design_rate', 'pre-clear round-start snapshot still applies for exactly this one round');
  const cottonAfterClear = summarizeGarmentInstance(state.parts.clothing.wardrobe['starter-cotton-tshirt']);
  assert.ok(Math.abs(cottonAfterClear.totalRinseG - 12) < 1e-9, `one lagged sheltered deduction should leave exactly 12 g, got ${cottonAfterClear.totalRinseG}`);

  // Next tick: the cleared snapshot reaches clothing. Both the context rate AND the generic
  // garmentEvaporationRateGPerMin fallback are environment-gated (envKnown false for outdoor contexts
  // without valid weather), so water must NOT keep evaporating and status must fall to uncalibrated_unknown.
  await gateway.tick();
  state = gateway.getState();
  const cottonAfterLag = summarizeGarmentInstance(state.parts.clothing.wardrobe['starter-cotton-tshirt']);
  assert.ok(Math.abs(cottonAfterLag.totalRinseG - 12) < 1e-9, `no drying without valid outdoor weather even with a generic fallback rate configured, got ${cottonAfterLag.totalRinseG}`);
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].dryingRateStatus, 'uncalibrated_unknown');
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].dryingContext, 'outdoor_sheltered', 'drying context is never rewritten by weather changes');
  assert.equal(state.parts.clothing.wardrobe['starter-cotton-tshirt'].location, 'drying');

  // wardrobe(remove) with explicit targetLocation=drying + dryingContext=indoor.
  assert.equal(gateway.submitAction({ id: 'wear-poly', type: 'wardrobe', op: 'wear', instanceId: 'starter-polyester-shirt' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'wear-hoodie', type: 'wardrobe', op: 'wear', instanceId: 'starter-hoodie' }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.submitAction({
    id: 'rm-poly',
    type: 'wardrobe',
    op: 'remove',
    instanceId: 'starter-polyester-shirt',
    targetLocation: 'drying',
    dryingContext: 'indoor',
  }).statusCode, 202);
  // Independent remove_layer action type honors the same instanceId/targetLocation/dryingContext payload.
  assert.equal(gateway.submitAction({
    id: 'rm-hoodie',
    type: 'remove_layer',
    instanceId: 'starter-hoodie',
    targetLocation: 'drying',
    dryingContext: 'outdoor_exposed',
  }).statusCode, 202);
  await gateway.tick();

  state = gateway.getState();
  const poly = state.parts.clothing.wardrobe['starter-polyester-shirt'];
  assert.equal(poly.location, 'drying');
  assert.equal(poly.dryingContext, 'indoor');
  const hoodie = state.parts.clothing.wardrobe['starter-hoodie'];
  assert.equal(hoodie.location, 'drying');
  assert.equal(hoodie.dryingContext, 'outdoor_exposed');

  // Invalid dryingContext sanitizes to null (never coerced into a fabricated context).
  assert.equal(gateway.submitAction({ id: 'wear-blend', type: 'wardrobe', op: 'wear', instanceId: 'starter-blend-long-sleeve' }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.submitAction({
    id: 'rm-blend',
    type: 'remove_layer',
    instanceId: 'starter-blend-long-sleeve',
    targetLocation: 'drying',
    dryingContext: 'balcony',
  }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-blend-long-sleeve'].location, 'drying');
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-blend-long-sleeve'].dryingContext, null);
});

test('weather action requires a complete pair in nested or flat form, location precision follows resolution, configure_moisture bare-number contract, and explicit wash/dry ledger writes are config-independent', async (t) => {
  const { gateway } = await startFullBody(t);

  // --- Finding 3: set_outdoor_weather without any pair, or with only half a pair, is silently ineffective (202 but no state).
  for (const act of [
    { id: 'wx-empty', type: 'set_environment', op: 'set_outdoor_weather' },
    { id: 'wx-half', type: 'set_environment', op: 'set_outdoor_weather', temperature2mC: 5 },
    { id: 'wx-half-nested', type: 'set_environment', op: 'set_outdoor_weather', weather: { relativeHumidity2mPct: 70 } },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  await gateway.tick();
  assert.equal(gateway.getState().parts.climate.outdoor, null, 'missing or half temperature/RH pair must never fabricate outdoor weather');

  // Flat form (no nested weather object) works with the canonical field names.
  assert.equal(gateway.submitAction({
    id: 'wx-flat',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    temperature2mC: 6,
    relativeHumidity2mPct: 55,
    precipitationMm: 0,
  }).statusCode, 202);
  await gateway.tick();
  let outdoor = gateway.getState().parts.climate.outdoor;
  assert.equal(outdoor.temperature2mC, 6);
  assert.equal(outdoor.relativeHumidity2mPct, 55);

  // Flat form also accepts the legacy airTemperatureC/relativeHumidityPct aliases.
  assert.equal(gateway.submitAction({
    id: 'wx-alias',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    airTemperatureC: 7.5,
    relativeHumidityPct: 60,
  }).statusCode, 202);
  await gateway.tick();
  outdoor = gateway.getState().parts.climate.outdoor;
  assert.equal(outdoor.temperature2mC, 7.5, 'flat legacy aliases map onto canonical 2m fields');
  assert.equal(outdoor.relativeHumidity2mPct, 60);

  // Nested weather object takes precedence over flat fields in the same action — even when the flat
  // values are invalid (they are shadowed and never validated by the consumer).
  assert.equal(gateway.submitAction({
    id: 'wx-precedence',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    temperature2mC: 'hot',
    relativeHumidity2mPct: 101,
    weather: { temperature2mC: 8, relativeHumidity2mPct: 70 },
  }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.climate.outdoor.temperature2mC, 8, 'nested weather must win over flat fields');
  assert.equal(gateway.getState().parts.climate.outdoor.relativeHumidity2mPct, 70);

  // Mixed canonical/alias shapes are legal within one data source; nested non-empty weather missing
  // half its pair can NOT be completed by flat fields (the nested object is the sole data source);
  // weather:null explicitly falls back to flat fields.
  const shapeCases = [
    { id: 'wx-mixed', payload: { temperature2mC: 9, relativeHumidityPct: 61 }, expectTemp: 9, expectRh: 61 },
    { id: 'wx-nested-alias', payload: { weather: { airTemperatureC: 10, relativeHumidity2mPct: 62 } }, expectTemp: 10, expectRh: 62 },
    { id: 'wx-null-flat', payload: { weather: null, temperature2mC: 11, relativeHumidity2mPct: 63 }, expectTemp: 11, expectRh: 63 },
  ];
  for (const { id, payload, expectTemp, expectRh } of shapeCases) {
    assert.equal(gateway.submitAction({ id, type: 'set_environment', op: 'set_outdoor_weather', ...payload }).statusCode, 202);
    await gateway.tick();
    const out = gateway.getState().parts.climate.outdoor;
    assert.equal(out.temperature2mC, expectTemp, `${id} temperature`);
    assert.equal(out.relativeHumidity2mPct, expectRh, `${id} humidity`);
  }
  // Negative shapes: nested object missing half the pair invalidates the whole action even with a valid flat pair present.
  for (const act of [
    { id: 'wx-half-nested-shadow', type: 'set_environment', op: 'set_outdoor_weather', weather: { temperature2mC: 12 }, temperature2mC: 20, relativeHumidity2mPct: 60 },
    { id: 'wx-nested-empty', type: 'set_environment', op: 'set_outdoor_weather', weather: {}, temperature2mC: 20, relativeHumidity2mPct: 60 },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  await gateway.tick();
  const outAfterNeg = gateway.getState().parts.climate.outdoor;
  assert.equal(outAfterNeg.temperature2mC, 11, 'nested objects missing half the pair must not fall back to flat fields (weather stays at previous snapshot)');
  assert.equal(outAfterNeg.relativeHumidity2mPct, 63);

  // Non-null non-object weather never falls back to flat fields either: sanitize receives the non-object
  // and rejects it, so the whole action is a no-op even with a complete valid flat pair alongside.
  // Only absent/null weather reads the flat shape.
  for (const act of [
    { id: 'wx-false', type: 'set_environment', op: 'set_outdoor_weather', weather: false, temperature2mC: 8, relativeHumidity2mPct: 70 },
    { id: 'wx-zero', type: 'set_environment', op: 'set_outdoor_weather', weather: 0, temperature2mC: 8, relativeHumidity2mPct: 70 },
    { id: 'wx-str', type: 'set_environment', op: 'set_outdoor_weather', weather: 'bad', temperature2mC: 8, relativeHumidity2mPct: 70 },
    { id: 'wx-arr', type: 'set_environment', op: 'set_outdoor_weather', weather: [], temperature2mC: 8, relativeHumidity2mPct: 70 },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  await gateway.tick();
  const outAfterNonObj = gateway.getState().parts.climate.outdoor;
  assert.equal(outAfterNonObj.temperature2mC, 11, 'weather false/0/string/array must not fall back to flat fields (only null/absent does)');
  assert.equal(outAfterNonObj.relativeHumidity2mPct, 63);

  // Canonical keys shadow their aliases bidirectionally: a valid canonical pair is written verbatim
  // even when the aliases alongside are garbage, because the consumer never reads a shadowed alias.
  assert.equal(gateway.submitAction({
    id: 'wx-shadow-alias',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    temperature2mC: 12,
    relativeHumidity2mPct: 64,
    airTemperatureC: 'hot',
    relativeHumidityPct: 101,
  }).statusCode, 202);
  await gateway.tick();
  const outShadow = gateway.getState().parts.climate.outdoor;
  assert.equal(outShadow.temperature2mC, 12, 'valid canonical pair wins regardless of shadowed alias values');
  assert.equal(outShadow.relativeHumidity2mPct, 64);
  // Canonical null genuinely falls back to the alias per field.
  assert.equal(gateway.submitAction({
    id: 'wx-null-fallback',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    temperature2mC: null,
    airTemperatureC: 13,
    relativeHumidity2mPct: null,
    relativeHumidityPct: 65,
  }).statusCode, 202);
  await gateway.tick();
  const outFallback = gateway.getState().parts.climate.outdoor;
  assert.equal(outFallback.temperature2mC, 13, 'canonical null falls back to alias per field');
  assert.equal(outFallback.relativeHumidity2mPct, 65);

  // --- Finding 2: location precision — omitted resolution keeps coordinates precision (~4 decimals), explicit city rounds to 2.
  assert.equal(gateway.submitAction({
    id: 'wx-coords',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    weather: {
      temperature2mC: 9,
      relativeHumidity2mPct: 65,
      location: { label: 'Xuhui', latitude: 31.23456, longitude: 121.47891 },
    },
  }).statusCode, 202);
  await gateway.tick();
  let loc = gateway.getState().parts.climate.outdoor.location;
  assert.equal(loc.resolution, 'coordinates', 'omitted resolution defaults to coordinates precision');
  assert.equal(loc.latitude, 31.2346, 'coordinates resolution keeps ~4-decimal precision, not city-level rounding');
  assert.equal(loc.longitude, 121.4789);

  assert.equal(gateway.submitAction({
    id: 'wx-city',
    type: 'set_environment',
    op: 'set_outdoor_weather',
    weather: {
      temperature2mC: 9,
      relativeHumidity2mPct: 65,
      location: { label: 'Shanghai', latitude: 31.23456, longitude: 121.47891, resolution: 'city' },
    },
  }).statusCode, 202);
  await gateway.tick();
  loc = gateway.getState().parts.climate.outdoor.location;
  assert.equal(loc.resolution, 'city');
  assert.equal(loc.latitude, 31.23, 'explicit city resolution rounds to 2 decimals');
  assert.equal(loc.longitude, 121.48);

  // --- Finding 5: explicit wash/dry_garment ledger writes happen with moistureConfig entirely null.
  assert.equal(gateway.getState().parts.clothing.moistureConfig, null);
  assert.equal(gateway.submitAction({ id: 'seed', type: 'wardrobe', op: 'seed_starter' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'wash-c', type: 'wardrobe', op: 'wash', instanceId: 'starter-cotton-tshirt', rinseWaterG: 30, dryingContext: 'indoor' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'dry-c', type: 'wardrobe', op: 'dry_garment', instanceId: 'starter-cotton-tshirt', evaporateG: 8 }).statusCode, 202);
  await gateway.tick();
  let clothing = gateway.getState().parts.clothing;
  assert.equal(clothing.moistureConfig, null);
  assert.ok(Math.abs(clothing.moistureLedger.rinseAddedToGarmentG - 30) < 1e-9, 'wash bookkeeping does not require moistureConfig');
  assert.ok(Math.abs(clothing.moistureLedger.garmentRinseEvaporatedG - 8) < 1e-9, 'dry_garment bookkeeping does not require moistureConfig');

  // --- Finding 1: bare numbers are the valid form; wrapping them in {status:"design",...} silently drops the input.
  assert.equal(gateway.submitAction({
    id: 'cfg-bare',
    type: 'wardrobe',
    op: 'configure_moisture',
    config: { coveredBodyAreaFraction: 0.3, zoneWeights: { chest: 1 } },
  }).statusCode, 202);
  await gateway.tick();
  clothing = gateway.getState().parts.clothing;
  assert.ok(clothing.moistureConfig !== null, 'bare numeric sweat config must be accepted');
  assert.equal(clothing.moistureConfig.coveredBodyAreaFraction, 0.3);
  assert.equal(clothing.moistureConfig.zoneWeights.chest, 1);

  assert.equal(gateway.submitAction({
    id: 'cfg-wrapped',
    type: 'wardrobe',
    op: 'configure_moisture',
    config: { coveredBodyAreaFraction: { status: 'design', value: 0.3 }, zoneWeights: { chest: 1 } },
  }).statusCode, 202);
  await gateway.tick();
  assert.equal(
    gateway.getState().parts.clothing.moistureConfig,
    null,
    'wrapped proportions are not design objects: without any other valid key the whole config falls back to null instead of half-applying',
  );

  // --- Finding 3 (r3): zoneAreaM2 is a per-zone positive-area map, not a scalar; an invalid wrapped
  // instance entry in a rate map is ignored WITHOUT killing the garment's rate — resolution continues
  // instanceId -> templateId -> single-fiber. The cotton tshirt template is single-fiber cotton, so a
  // wrapped instance entry falls through to the template rate.
  assert.equal(gateway.submitAction({
    id: 'cfg-area-shape',
    type: 'wardrobe',
    op: 'configure_moisture',
    config: { coveredBodyAreaFraction: 0.3, zoneWeights: { chest: 1 }, zoneAreaM2: 0.1 },
  }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.moistureConfig.zoneAreaM2, null, 'scalar zoneAreaM2 must be dropped; only per-zone maps survive');

  // Garment currently drying indoor at 30 - 8 = 22 g after the explicit dry_garment (no config rates so far).
  const cottonBeforeRate = summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']);
  assert.ok(Math.abs(cottonBeforeRate.totalRinseG - 22) < 1e-9, `expected 22 g before rate config, got ${cottonBeforeRate.totalRinseG}`);
  assert.equal(gateway.submitAction({
    id: 'cfg-rate-order',
    type: 'wardrobe',
    op: 'configure_moisture',
    config: {
      dryingRatesGPerMin: {
        status: 'design',
        indoor: {
          'starter-cotton-tshirt': { status: 'design', value: 99 },
          cotton_tshirt_raccuglia2018: 2,
        },
      },
    },
  }).statusCode, 202);
  await gateway.tick(); // settles the config
  await gateway.tick(); // first drying round under the new config
  const cottonRated = summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']);
  assert.ok(Math.abs(cottonRated.totalRinseG - 20) < 1e-9, `invalid wrapped instance entry must fall through to the template rate 2 (22 -> 20), got ${cottonRated.totalRinseG}`);
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt'].dryingRateStatus, 'explicit_design_rate');
});

test('design resistances reduce dry heat loss alongside the legacy multiplier and leave ISO 9920 values uncalibrated', async (t) => {
  assert.equal(ISO_9920_REFERENCE.standard, 'ISO 9920:2007');
  assert.equal(LEGACY_WHOLE_BODY_THERMAL_AUDIT.layers.tshirt.dryExchangeMultiplier, 0.85);
  assert.equal(LEGACY_WHOLE_BODY_THERMAL_AUDIT.layers.jacket.evaporationMultiplier, 0.45);

  const legacyOnly = await startFullBody(t);
  const withUncalibrated = await startFullBody(t);

  // Body A: legacy tshirt only.
  legacyOnly.gateway.submitAction({ id: 'env-a', type: 'set_environment', airTemperatureC: 16, relativeHumidityPct: 50 });
  legacyOnly.gateway.submitAction({ id: 'wear-a', type: 'wear_layer', layerId: 'tshirt' });

  // Body B: starter cotton tshirt + uncalibrated hoodie + uncalibrated jeans + uncalibrated blend long-sleeve.
  for (const act of [
    { id: 'env-b', type: 'set_environment', airTemperatureC: 16, relativeHumidityPct: 50 },
    { id: 'seed-b', type: 'wardrobe', op: 'seed_starter' },
    { id: 'wear-b1', type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' },
    { id: 'wear-b2', type: 'wardrobe', op: 'wear', instanceId: 'starter-hoodie' },
    { id: 'wear-b3', type: 'wardrobe', op: 'wear', instanceId: 'starter-denim-jeans' },
    { id: 'wear-b4', type: 'wardrobe', op: 'wear', instanceId: 'starter-blend-long-sleeve' },
  ]) {
    withUncalibrated.gateway.submitAction(act);
  }

  for (let i = 0; i < 5; i += 1) {
    await legacyOnly.gateway.tick();
    await withUncalibrated.gateway.tick();
  }

  const dressed = withUncalibrated.gateway.getState().parts.thermoregulation.heatBalance;
  const legacy = legacyOnly.gateway.getState().parts.thermoregulation.heatBalance;
  assert.equal(dressed.dryExchangeMultiplier, legacy.dryExchangeMultiplier);
  assert.equal(dressed.evaporationMultiplier, legacy.evaporationMultiplier);
  assert.equal(dressed.garmentThermal.contributions.filter(entry => entry.path === 'legacy').length, 1);
  assert.equal(dressed.garmentThermal.contributions.filter(entry => entry.path === 'resistance').length, 3);
  assert.ok(dressed.dryHeatLossKcal < legacy.dryHeatLossKcal);

  // Inspect compatible ISO 9920 ensemble interface.
  const clothingB = withUncalibrated.gateway.getState().parts.clothing;
  const iface = evaluateClothingThermalInterface({
    wornLayerIds: clothingB.wornLayerIds,
    wardrobe: clothingB.wardrobe,
    multipliersResolver: clothingMultipliers,
  });
  assert.equal(iface.compatibilityMode, 'legacy_whole_body_multipliers');
  assert.equal(iface.activeWholeBodyMultipliers.dryExchangeMultiplier, 0.85);
  assert.equal(iface.activeWholeBodyMultipliers.evaporationMultiplier, 0.8);
  assert.deepEqual(iface.legacyMappedWornInstanceIds, ['starter-cotton-tshirt']);
  assert.deepEqual(
    iface.uncalibratedWornInstanceIds.sort(),
    ['starter-blend-long-sleeve', 'starter-denim-jeans', 'starter-hoodie'],
  );
  assert.equal(iface.byLayer.mid.length, 1);
  assert.equal(iface.byLayer.mid[0].iso9920.intrinsicInsulationClo.value, null);
  assert.equal(iface.byLayer.mid[0].iso9920.intrinsicInsulationClo.status, 'unknown');
  assert.ok(iface.byZone.hipsThighs.instanceIds.includes('starter-denim-jeans'));
  assert.ok(iface.byZone.lowerLegs.instanceIds.includes('starter-denim-jeans'));
  assert.equal(iface.iso9920.ensembleIntrinsicInsulationClo, null);

  // Stacked tshirt + jacket preserves exact 0.4675 / 0.36.
  const stacked = evaluateClothingThermalInterface({ wornLayerIds: ['tshirt', 'jacket'], multipliersResolver: clothingMultipliers });
  assert.ok(Math.abs(stacked.activeWholeBodyMultipliers.dryExchangeMultiplier - 0.4675) < 1e-12);
  assert.ok(Math.abs(stacked.activeWholeBodyMultipliers.evaporationMultiplier - 0.36) < 1e-12);
});
