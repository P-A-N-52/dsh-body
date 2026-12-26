import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { createBodyViewService } from '../gateway/view-service.js';
import {
  resolveEffectiveLocalWindMs,
  windDryingMultiplier,
} from '../lib/garment-exposure.js';
import { summarizeGarmentInstance } from '../lib/wardrobe.js';
import { createRecordedWeatherSnapshot, toOutdoorWeatherAction } from '../lib/weather.js';
import { createBodyFacade } from '../multibody.js';
import { makeTempDir } from '../test-support/harness.mjs';
import { createBodyTools } from '../tools.js';
import { mountBodyMonitor } from '../ui/core/app.js';
import { buildHistoryTimeline, buildPartsCatalog, collectVitalCards } from '../ui/core/format.js';

const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const baseNow = Date.parse('2026-12-26T12:00:00+08:00');

async function bootFullBody(t, options = {}) {
  const dir = makeTempDir();
  let clockMs = options.nowMs ?? baseNow;
  const gateway = startGateway({
    manifestPath: fullManifest,
    statePath: join(dir, 'body-state.json'),
    port: 0,
    autoTick: false,
    now: () => clockMs,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return {
    dir,
    gateway,
    tools: createBodyTools(gateway, { defaultNsfw: false }),
    advanceClockMs(ms) {
      clockMs += ms;
    },
  };
}

function createMiniDom() {
  class MiniNode {
    constructor(doc, tag, ns = null) {
      this.ownerDocument = doc;
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns;
      this.className = '';
      this.dataset = {};
      this.style = { setProperty() {} };
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.type = '';
      this.disabled = false;
      this.selected = false;
      this.title = '';
      this.placeholder = '';
      this.classList = {
        toggle: (cls, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const shouldAdd = force === undefined ? !set.has(cls) : Boolean(force);
          if (shouldAdd) set.add(cls);
          else set.delete(cls);
          this.className = [...set].join(' ');
        },
        add: (cls) => this.classList.toggle(cls, true),
        contains: (cls) => this.className.split(/\s+/).includes(cls),
      };
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? '');
    }

    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }

    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }

    appendChild(child) {
      if (child.tagName === '#FRAGMENT') {
        for (const nested of child.children) this.children.push(nested);
        child.children = [];
      } else {
        this.children.push(child);
      }
      return child;
    }

    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }

    replaceChildren(...nodes) {
      this.children = [];
      this._textContent = '';
      for (const n of nodes) this.appendChild(n);
    }

    addEventListener(event, handler) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(handler);
    }

    dispatch(event) {
      for (const fn of this.listeners.get(event) ?? []) fn({ target: this });
    }

    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const c of this.children) {
        if (typeof c.findAll === 'function') c.findAll(predicate, out);
      }
      return out;
    }

    querySelector() {
      return null;
    }
  }

  const doc = {
    activeElement: null,
    head: null,
    createElement(tag) {
      return new MiniNode(doc, tag);
    },
    createElementNS(ns, tag) {
      return new MiniNode(doc, tag, ns);
    },
    createDocumentFragment() {
      return new MiniNode(doc, '#fragment');
    },
    createTextNode(text) {
      const node = new MiniNode(doc, '#text');
      node._textContent = String(text);
      return node;
    },
  };
  doc.head = new MiniNode(doc, 'head');
  const container = new MiniNode(doc, 'div');
  return { doc, container };
}

test('resolveEffectiveLocalWindMs enforces indoor/outdoor isolation, 10m->local & sheltered scaling, and stale gating', () => {
  const climate = {
    exposure: { environment: 'indoor' },
    indoor: { airTemperatureC: 24, relativeHumidityPct: 50, airSpeedMs: 1.2 },
    outdoor: { temperature2mC: 15, relativeHumidity2mPct: 60, windSpeed10mMs: 10, stale: false },
  };
  // Indoor reads indoor.airSpeedMs ONLY, never outdoor 10 m wind.
  assert.deepEqual(resolveEffectiveLocalWindMs(climate), {
    localWindMs: 1.2,
    source: 'indoor_air_speed',
    windSpeed10mMs: null,
  });
  // Outdoor exposed scales 10 m wind by 0.6 -> 6.0 m/s.
  assert.deepEqual(resolveEffectiveLocalWindMs(climate, { context: 'outdoor_exposed' }), {
    localWindMs: 6,
    source: 'outdoor_exposed_10m',
    windSpeed10mMs: 10,
  });
  // Outdoor sheltered scales by 0.6 * 0.25 -> 1.5 m/s.
  assert.deepEqual(resolveEffectiveLocalWindMs(climate, { context: 'outdoor_sheltered' }), {
    localWindMs: 1.5,
    source: 'outdoor_sheltered_10m',
    windSpeed10mMs: 10,
  });
  // Stale outdoor snapshot suppresses outdoor wind cleanly.
  assert.deepEqual(resolveEffectiveLocalWindMs({
    ...climate,
    outdoor: { ...climate.outdoor, stale: true },
  }, { context: 'outdoor_exposed' }), {
    localWindMs: null,
    source: 'none',
    windSpeed10mMs: null,
  });

  // Drying wind multiplier is bounded.
  assert.equal(windDryingMultiplier(null), 1);
  assert.equal(windDryingMultiplier(0), 1);
  assert.ok(Math.abs(windDryingMultiplier(2) - 1.4) < 1e-12);
  assert.equal(windDryingMultiplier(20), 2.5);
});

test('thermoregulation consumes indoor airSpeedMs, sheltered/exposed local wind, and outdoor shortwave solar load without cross-converting UV or touching pineal lightLux', async (t) => {
  const calmIndoor = await bootFullBody(t);
  const breezyIndoor = await bootFullBody(t);
  const sunnyOutdoor = await bootFullBody(t);
  const sunnyDressed = await bootFullBody(t);
  const uvOnlyOutdoor = await bootFullBody(t);

  // 1. Indoor breeze (climate.indoor.airSpeedMs) raises windFactor without outdoor wind.
  calmIndoor.gateway.submitAction({
    id: 'in-calm',
    type: 'set_environment',
    op: 'set_indoor',
    airTemperatureC: 20,
    relativeHumidityPct: 50,
    airSpeedMs: 0,
  });
  breezyIndoor.gateway.submitAction({
    id: 'in-fan',
    type: 'set_environment',
    op: 'set_indoor',
    airTemperatureC: 20,
    relativeHumidityPct: 50,
    airSpeedMs: 2.0,
  });
  await calmIndoor.gateway.tick();
  await breezyIndoor.gateway.tick();
  await calmIndoor.gateway.tick();
  await breezyIndoor.gateway.tick();

  const calmTh = calmIndoor.gateway.getState().parts.thermoregulation;
  const breezyTh = breezyIndoor.gateway.getState().parts.thermoregulation;
  assert.equal(calmTh.thermalExposure.inputs.windSource, 'indoor_air_speed');
  assert.equal(calmTh.heatBalance.windFactor, 1);
  assert.equal(breezyTh.thermalExposure.inputs.windSource, 'indoor_air_speed');
  assert.equal(breezyTh.thermalExposure.inputs.windSpeed10mMs, null);
  assert.equal(breezyTh.thermalExposure.inputs.localWindSpeedMs, 2.0);
  assert.ok(breezyTh.heatBalance.windFactor > 1);
  assert.ok(breezyTh.regionalThermal.face.skinTemperatureC < calmTh.regionalThermal.face.skinTemperatureC);

  // 2. Outdoor shortwave radiation adds solar heat load & regional warming; clothing attenuates it.
  const sunnySnap = createRecordedWeatherSnapshot({
    temperature2mC: 25,
    relativeHumidity2mPct: 50,
    windSpeed10mMs: 2,
    uvIndex: 7,
    shortwaveRadiationWm2: 750,
    fetchedAtMs: baseNow,
    ttlMs: 900_000,
    source: 'recorded_snapshot',
  });
  for (const body of [sunnyOutdoor, sunnyDressed]) {
    body.gateway.submitAction(toOutdoorWeatherAction(sunnySnap, { id: 'wx-sun' }));
    body.gateway.submitAction({ id: 'exp-out', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });
  }
  sunnyDressed.gateway.submitAction({ id: 'seed', type: 'wardrobe', op: 'seed_starter' });
  sunnyDressed.gateway.submitAction({ id: 'wear-tee', type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' });
  sunnyDressed.gateway.submitAction({ id: 'wear-jeans', type: 'wardrobe', op: 'wear', instanceId: 'starter-jeans' });

  // UV-only outdoor snapshot (shortwaveRadiationWm2: null): must NOT fabricate solar heat gain!
  const uvOnlySnap = createRecordedWeatherSnapshot({
    temperature2mC: 25,
    relativeHumidity2mPct: 50,
    windSpeed10mMs: 2,
    uvIndex: 9,
    shortwaveRadiationWm2: null,
    fetchedAtMs: baseNow,
    ttlMs: 900_000,
    source: 'recorded_snapshot',
  });
  uvOnlyOutdoor.gateway.submitAction(toOutdoorWeatherAction(uvOnlySnap, { id: 'wx-uv-only' }));
  uvOnlyOutdoor.gateway.submitAction({ id: 'exp-uv', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });

  for (let i = 0; i < 4; i += 1) {
    await sunnyOutdoor.gateway.tick();
    await sunnyDressed.gateway.tick();
    await uvOnlyOutdoor.gateway.tick();
  }

  const sunTh = sunnyOutdoor.gateway.getState().parts.thermoregulation;
  const dressedTh = sunnyDressed.gateway.getState().parts.thermoregulation;
  const uvOnlyTh = uvOnlyOutdoor.gateway.getState().parts.thermoregulation;

  assert.equal(sunTh.thermalExposure.inputs.solarInputAvailable, true);
  assert.equal(sunTh.thermalExposure.inputs.shortwaveRadiationWm2, 750);
  assert.ok(sunTh.heatBalance.solarHeatGainKcal > 0);
  assert.ok(dressedTh.heatBalance.solarHeatGainKcal > 0);
  assert.ok(dressedTh.heatBalance.solarHeatGainKcal < sunTh.heatBalance.solarHeatGainKcal, 'clothing reduces solar load');
  assert.ok(sunTh.regionalThermal.chest.skinTemperatureC > uvOnlyTh.regionalThermal.chest.skinTemperatureC);

  assert.equal(uvOnlyTh.thermalExposure.inputs.solarInputAvailable, false);
  assert.equal(uvOnlyTh.thermalExposure.inputs.shortwaveRadiationWm2, null);
  assert.equal(uvOnlyTh.heatBalance.solarHeatGainKcal, 0);

  // Pineal lightLux remains strictly untouched (no weather -> lightLux double-counting).
  assert.equal(sunnyOutdoor.gateway.getState().parts.climate.lightLux, null);
  assert.equal(sunnyOutdoor.gateway.getState().parts.pineal.circadianPhaseShiftMin, 0);

  // Sheltered outdoor gets reduced wind and no direct solar beam.
  sunnyOutdoor.gateway.submitAction({ id: 'exp-sh', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_sheltered' });
  await sunnyOutdoor.gateway.tick();
  await sunnyOutdoor.gateway.tick();
  const shTh = sunnyOutdoor.gateway.getState().parts.thermoregulation;
  assert.equal(shTh.thermalExposure.inputs.windSource, 'outdoor_sheltered_10m');
  assert.ok(shTh.thermalExposure.inputs.localWindSpeedMs < sunTh.thermalExposure.inputs.localWindSpeedMs);
  assert.equal(shTh.thermalExposure.inputs.solarInputAvailable, false);
  assert.equal(shTh.heatBalance.solarHeatGainKcal, 0);
});

test('clothing v0.3 exposure drying consumes local wind for hanging and worn garments with stale gate and exact conservation', async (t) => {
  const calmOut = await bootFullBody(t);
  const windyOut = await bootFullBody(t);
  const staleOut = await bootFullBody(t);

  const setup = async (body, snap) => {
    for (const act of [
      { id: 'seed', type: 'wardrobe', op: 'seed_starter' },
      toOutdoorWeatherAction(snap, { id: 'wx' }),
      {
        id: 'cfg',
        type: 'wardrobe',
        op: 'configure_moisture',
        config: {
          exposure: {},
          dryingRatesGPerMin: {
            status: 'design',
            outdoor_exposed: { cotton_tshirt_raccuglia2018: 2 },
            outdoor_sheltered: { polyester_sport_shirt_raccuglia2018: 2 },
          },
        },
      },
      { id: 'wash-c', type: 'wardrobe', op: 'wash', instanceId: 'starter-cotton-tshirt', rinseWaterG: 30, dryingContext: 'outdoor_exposed' },
      { id: 'wash-p', type: 'wardrobe', op: 'wash', instanceId: 'starter-polyester-shirt', rinseWaterG: 30, dryingContext: 'outdoor_sheltered' },
    ]) {
      assert.equal(body.gateway.submitAction(act).statusCode, 202);
    }
    await body.gateway.tick(); // settle actions
    await body.gateway.tick(); // drying tick 1
    await body.gateway.tick(); // drying tick 2
  };

  await setup(calmOut, createRecordedWeatherSnapshot({
    temperature2mC: 24, relativeHumidity2mPct: 45, windSpeed10mMs: 0, precipitationMm: 0, fetchedAtMs: baseNow, ttlMs: 900_000,
  }));
  await setup(windyOut, createRecordedWeatherSnapshot({
    temperature2mC: 24, relativeHumidity2mPct: 45, windSpeed10mMs: 8, precipitationMm: 0, fetchedAtMs: baseNow, ttlMs: 900_000,
  }));
  await setup(staleOut, createRecordedWeatherSnapshot({
    temperature2mC: 24, relativeHumidity2mPct: 45, windSpeed10mMs: 8, precipitationMm: 0, stale: true,
  }));

  const calmCotton = summarizeGarmentInstance(calmOut.gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']);
  const windyCotton = summarizeGarmentInstance(windyOut.gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']);
  const windyPoly = summarizeGarmentInstance(windyOut.gateway.getState().parts.clothing.wardrobe['starter-polyester-shirt']);
  const staleCotton = summarizeGarmentInstance(staleOut.gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']);

  assert.ok(windyCotton.totalRinseG < calmCotton.totalRinseG, 'outdoor_exposed wind accelerates drying');
  assert.ok(windyPoly.totalRinseG < calmCotton.totalRinseG, 'outdoor_sheltered wind accelerates drying modestly');
  assert.ok(windyCotton.totalRinseG < windyPoly.totalRinseG, 'outdoor_exposed wind accelerates drying more than sheltered');
  assert.ok(Math.abs(staleCotton.totalRinseG - calmCotton.totalRinseG) < 1e-9, 'stale outdoor weather disables wind boost');
});

test('skin UV exposure tracks outdoor uvIndex with clothing/sun_shirt shielding, decays indoors, and emits interoception sensation without solar->UV conversion', async (t) => {
  const bare = await bootFullBody(t);
  const sunShirt = await bootFullBody(t);
  const solarOnly = await bootFullBody(t);

  const highUvSnap = createRecordedWeatherSnapshot({
    temperature2mC: 27,
    relativeHumidity2mPct: 45,
    windSpeed10mMs: 2,
    uvIndex: 9,
    shortwaveRadiationWm2: 700,
    fetchedAtMs: baseNow,
    ttlMs: 3_600_000,
  });

  for (const body of [bare, sunShirt]) {
    body.gateway.submitAction(toOutdoorWeatherAction(highUvSnap, { id: 'wx-uv' }));
    body.gateway.submitAction({ id: 'exp-out', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });
  }
  sunShirt.gateway.submitAction({ id: 'add-ss', type: 'wardrobe', op: 'add', instanceId: 'ss-1', templateId: 'sun_shirt_design', location: 'worn' });

  const solarOnlySnap = createRecordedWeatherSnapshot({
    temperature2mC: 27,
    relativeHumidity2mPct: 45,
    uvIndex: null,
    shortwaveRadiationWm2: 800,
    fetchedAtMs: baseNow,
    ttlMs: 3_600_000,
  });
  solarOnly.gateway.submitAction(toOutdoorWeatherAction(solarOnlySnap, { id: 'wx-sol' }));
  solarOnly.gateway.submitAction({ id: 'exp-sol', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });

  // Run 20 ticks (20 min at UVI=9 -> ~175 UVI·min bare > 120 onset -> triggers sensations.sunExposure).
  for (let i = 0; i < 20; i += 1) {
    await bare.gateway.tick();
    await sunShirt.gateway.tick();
    await solarOnly.gateway.tick();
  }

  const bareSkin = bare.gateway.getState().parts.skin;
  const sunShirtSkin = sunShirt.gateway.getState().parts.skin;
  const solarOnlySkin = solarOnly.gateway.getState().parts.skin;

  assert.equal(bareSkin.uvExposureIndex, 9);
  assert.ok(bareSkin.uvExposureLoad > 120);
  assert.ok(bareSkin.sensations?.sunExposure?.intensityMm > 0);
  assert.ok(bare.gateway.getState().parts.interoception.sensations?.['skin.sunExposure']?.intensityMm > 0);

  assert.ok(sunShirtSkin.uvExposureIndex < bareSkin.uvExposureIndex * 0.6, 'sun_shirt_design shields torso/arms from UV');
  assert.ok(sunShirtSkin.uvExposureLoad < bareSkin.uvExposureLoad);

  assert.equal(solarOnlySkin.uvExposureIndex, 0, 'shortwaveRadiationWm2 must NEVER fabricate UV exposure');
  assert.equal(solarOnlySkin.uvExposureLoad, 0);
  assert.equal(solarOnlySkin.sensations, undefined);

  // Return indoors -> tick 1 settles climate.exposure='indoor' (skin still reads round-start outdoor),
  // tick 2 reads indoor -> zero effective UV and decaying load.
  bare.gateway.submitAction({ id: 'back-in', type: 'set_environment', op: 'set_exposure', environment: 'indoor' });
  await bare.gateway.tick();
  const loadAtIndoorSwitch = bare.gateway.getState().parts.skin.uvExposureLoad;
  await bare.gateway.tick();
  const afterIndoorSkin = bare.gateway.getState().parts.skin;
  assert.equal(afterIndoorSkin.uvExposureIndex, 0);
  assert.ok(afterIndoorSkin.uvExposureLoad < loadAtIndoorSwitch);
});

test('set_environment(inspect) and Web UI display outdoor weather fields with units and stale badge', async (t) => {
  const { gateway, tools } = await bootFullBody(t);
  await gateway.bindSession('sess-ui-wx');

  const outdoorSnap = createRecordedWeatherSnapshot({
    temperature2mC: 14.5,
    relativeHumidity2mPct: 72,
    windSpeed10mMs: 6.4,
    precipitationMm: 1.2,
    uvIndex: 3.6,
    shortwaveRadiationWm2: 310,
    observationTimeIso: '2026-12-26T12:00',
    fetchedAtMs: baseNow - 3_600_000,
    ttlMs: 900_000,
    stale: true,
    source: 'open-meteo',
    location: { label: 'Hangzhou', latitude: 30.2741, longitude: 120.1551 },
  });
  gateway.submitAction({ id: 'set-in', type: 'set_environment', op: 'set_indoor', sessionId: 'sess-ui-wx', airTemperatureC: 23, relativeHumidityPct: 48, airSpeedMs: 0.4 });
  gateway.submitAction({ ...toOutdoorWeatherAction(outdoorSnap, { id: 'set-out' }), sessionId: 'sess-ui-wx' });
  await gateway.tick();

  // 1. inspect exposes indoor & outdoor (and neither apparentTemperatureC nor pollen).
  const inspected = await tools.body_act.execute(
    { type: 'set_environment', op: 'inspect' },
    { agent: { session: { id: 'sess-ui-wx' } }, call: { id: 'c-inspect' } },
  );
  assert.equal(inspected.ok, true);
  assert.equal(inspected.receipt.indoor.airTemperatureC, 23);
  assert.equal(inspected.receipt.indoor.airSpeedMs, 0.4);
  assert.equal(inspected.receipt.outdoor.temperature2mC, 14.5);
  assert.equal(inspected.receipt.outdoor.uvIndex, 3.6);
  assert.equal(inspected.receipt.outdoor.shortwaveRadiationWm2, 310);
  assert.equal(inspected.receipt.outdoor.stale, true);
  assert.equal(Object.hasOwn(inspected.receipt.outdoor, 'apparentTemperatureC'), false);
  assert.equal(Object.hasOwn(inspected.receipt.outdoor, 'pollen'), false);

  // 2. vital-climate sub summarizes outdoor weather & stale flag.
  const state = gateway.getState();
  const schema = gateway.getSchema();
  const timeline = buildHistoryTimeline([], state);
  const catalog = buildPartsCatalog(schema, state, timeline);
  const vitals = collectVitalCards(catalog, state, timeline);
  const climateVital = vitals.find((v) => v.partId === 'climate');
  assert.ok(climateVital);
  assert.match(climateVital.sub, /室外 14\.5°C/);
  assert.match(climateVital.sub, /风 6\.4 m\/s/);
  assert.match(climateVital.sub, /UV 3\.6/);
  assert.match(climateVital.sub, /已过期/);

  // 3. mountBodyMonitor renders dedicated outdoor weather card with units and stale marker.
  const facade = createBodyFacade({ entries: [{ id: 'main', gateway }], defaultId: 'main' });
  const viewService = createBodyViewService(facade, { host: { platform: 'dsh', label: 'DSH' } });
  const { container } = createMiniDom();
  const controller = mountBodyMonitor(container, {
    transport: viewService,
    hostOptions: { hostKind: 'dsh', sessionId: 'sess-ui-wx', visible: false },
  });
  t.after(() => controller.destroy());
  await controller.refresh();

  const root = container.children[0];
  const weatherCards = root.findAll((n) => n.classList?.contains('vb-outdoor-weather'));
  assert.equal(weatherCards.length, 1);
  assert.equal(weatherCards[0].classList.contains('vb-outdoor-weather-stale'), true);
  assert.match(weatherCards[0].textContent, /室外天气快照/);
  assert.match(weatherCards[0].textContent, /已过期 \(stale\)/);
  assert.match(weatherCards[0].textContent, /14\.5 °C/);
  assert.match(weatherCards[0].textContent, /72 %/);
  assert.match(weatherCards[0].textContent, /6\.4 m\/s/);
  assert.match(weatherCards[0].textContent, /1\.2 mm/);
  assert.match(weatherCards[0].textContent, /3\.6 UVI/);
  assert.match(weatherCards[0].textContent, /310 W\/m²/);
  assert.match(weatherCards[0].textContent, /Hangzhou/);
});
