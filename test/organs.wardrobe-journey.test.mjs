import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { startGateway } from '../gateway.js';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';
import { act, now, startFullBody } from '../test-support/wardrobe.mjs';
import { createRecordedWeatherSnapshot, toOutdoorWeatherAction } from '../lib/weather.js';
import { createBodyTools, buildBodyFeelingsSummary } from '../tools.js';

test('temperature focus selects opposing local sensations, preserves the global warning and hides regional data in routine context', () => {
  const snapshot = { parts: {
    interoception: { coldMm: 90 },
    thermoregulation: { regionalThermal: {
      chest: { heatMm: 78, coldMm: 0 },
      lowerLegs: { heatMm: 0, coldMm: 92 },
      abdomen: { heatMm: 0, coldMm: 44 },
    } },
  } };
  const feeling = focus => buildBodyFeelingsSummary(snapshot, { focus }).summary;
  assert.match(feeling('temperature'), /浑身冰冷/);
  assert.match(feeling('temperature'), /小腿.*[凉冷]/);
  assert.match(feeling('temperature'), /胸.*[暖热]/);
  assert.doesNotMatch(feeling('all'), /胸口|小腿|regional|abdomen|\d/);
});

test('temperature focus reports the real response separately from air change and the direction of recovery', () => {
  const thermoregulation = {
    thermalExposure: { side: null, airTrendCPerMin: 10, coreTrendCPerMin: -0.02 },
    heatBalance: { shiveringHeatKcal: 0.5, paidSweatMl: 0, evaporatedSweatMl: 0 },
  };
  const focus = () => buildBodyFeelingsSummary({ parts: { thermoregulation } }, { focus: 'temperature' }).summary;
  assert.match(focus(), /空气.*暖/);
  assert.match(focus(), /打颤|发抖/);
  assert.match(focus(), /还在变凉/);
  assert.doesNotMatch(focus(), /冷空气|气温偏冷|\d/);
  thermoregulation.thermalExposure = { side: 'heat', coreTrendCPerMin: 0.015, airTrendCPerMin: 0 };
  thermoregulation.heatBalance = { shiveringHeatKcal: 0, paidSweatMl: 5, evaporatedSweatMl: 0.1 };
  assert.match(focus(), /空气.*热/);
  assert.match(focus(), /汗.*散不去/);
  assert.doesNotMatch(focus(), /打颤|发抖|\d/);
});

test('bowel focus distinguishes discomfort from actually passing loose stool', () => {
  const colon = { coldStimulusMm: 85, discomfortMm: 63, stoolWaterinessMm: 92, bowelUrgencyMm: 88 };
  const feeling = () => buildBodyFeelingsSummary({ parts: { colon } }, { focus: 'bowel' }).summary;
  assert.match(feeling(), /便意/);
  assert.match(feeling(), /绞|抽紧/);
  assert.doesNotMatch(feeling(), /稀便|排完|\d/);
  colon.defecatedG = 25;
  assert.doesNotMatch(feeling(), /稀便/);
  colon.defecatedWaterMl = 60;
  assert.match(feeling(), /稀便/);
  assert.doesNotMatch(feeling(), /\d|腹泻|cold|Ml/);
});

test('zero sweat coverage survives normalization and a real restart', async (t) => {
  const first = await startFullBody(t);
  act(first.gateway, { id: 'dry', type: 'wardrobe', op: 'configure_moisture', config: { exposure: { coveredBodyAreaFraction: 0 } } });
  act(first.gateway, { id: 'shirt', type: 'wardrobe', op: 'add', templateId: 'jacket_design', instanceId: 'j', location: 'worn' });
  act(first.gateway, { id: 'run', type: 'exercise', intensity: 1, durationMin: 10 });
  await first.gateway.tick();
  const initial = first.gateway.getState().parts.clothing.moistureConfig;
  assert.equal(initial.coveredBodyAreaFraction, 0);
  await first.gateway.stop();
  const { gateway } = await startFullBody(t, { seed: first.state() });
  for (let i = 0; i < 6; i++) await gateway.tick();
  const { moistureLedger, moistureConfig } = gateway.getState().parts.clothing;
  assert.deepEqual(moistureConfig, initial);
  assert.ok(moistureLedger.sweatInG > 0);
  assert.equal(moistureLedger.sweatUncoveredG, moistureLedger.sweatInG);
});

test('cold air reaches the abdomen and bowel through the default body; a loose bowel movement spends real water once', async (t) => {
  const seed = checkpoint({ wallTimeMs: now, parts: { colon: { stoolG: 30, residueWaterMl: 98 } } });
  seed.parameters = { 'smallIntestine.residueFraction': 0 }; // 隔离已有残渣水池，另有同轮小肠转入的对照。
  const { gateway } = await startFullBody(t, { seed });
  const { body_act, body_state } = createBodyTools(gateway);
  const exec = { agent: { session: { id: 'winter' } } };
  const perform = async input => assert.equal((await body_act.execute(input, exec)).statusCode, 202);
  await perform({ type: 'set_environment', op: 'set_indoor', airTemperatureC: 4, relativeHumidityPct: 55 });
  for (let i = 0; i < 55; i++) await gateway.tick();
  const { thermoregulation, colon } = gateway.getState().parts;
  assert.ok(thermoregulation.regionalThermal.abdomen.coldMm > 0);
  assert.ok(colon.coldStimulusMm > 0 && colon.bowelUrgencyMm > 15);
  await perform({ type: 'defecate' });
  await gateway.tick();
  const passed = gateway.getState().parts.colon;
  assert.ok(passed.defecatedWaterMl > 0);
  const reclaimed = colon.residueWaterMl * (1 - Math.exp(-0.01)) * (1 - 0.8 * passed.coldStimulusMm / 100);
  assert.equal(passed.reclaimedWaterMl, 0, 'reclaimed water has already transferred to bodyFluid');
  assert.ok(Math.abs(colon.residueWaterMl - reclaimed - passed.defecatedWaterMl - passed.residueWaterMl) < 1e-9);
  assert.match((await body_state.execute({ focus: 'bowel' }, exec)).summary, /稀便/);
  await perform({ type: 'defecate' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.colon.defecatedWaterTotalMl, passed.defecatedWaterTotalMl);

  const warm = await startFullBody(t, { seed });
  act(warm.gateway, { id: 'warm', type: 'set_environment', op: 'set_indoor', airTemperatureC: 24, relativeHumidityPct: 55 });
  for (let i = 0; i < 55; i++) await warm.gateway.tick();
  assert.ok(colon.bowelUrgencyMm > warm.gateway.getState().parts.colon.bowelUrgencyMm);
  act(warm.gateway, { id: 'pass', type: 'defecate' });
  await warm.gateway.tick();
  const normal = warm.gateway.getState().parts.colon;
  assert.ok(normal.stoolWaterinessMm < 50 && normal.defecatedWaterMl < passed.defecatedWaterMl);
});

async function weatherJourney(t, restart) {
  const dir = makeTempDir();
  const options = {
    manifestPath: fileURLToPath(new URL('../body-modules.json', import.meta.url)),
    statePath: join(dir, 'body-state.json'), port: 0, autoTick: false,
    now: () => Date.parse('2026-12-09T09:00:00+08:00'),
  };
  let gateway = startGateway(options);
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  let tools = createBodyTools(gateway);
  const session = { agent: { session: { id: 'journey' } } };
  const act = async (type, op, input = {}) => {
    const result = await tools.body_act.execute({ type, op, ...input }, session);
    assert.equal(result.statusCode, 202, JSON.stringify(result));
  };
  const weather = (op, input) => act('set_environment', op, input);
  const jacket = { instanceId: 'coat' };
  const tick = async count => {
    for (let i = 0; i < count; i++) await gateway.tick();
    return gateway.getState().parts;
  };
  await act('wardrobe', 'add', { ...jacket, templateId: 'jacket_design', location: 'worn' });
  await act('wardrobe', 'configure_moisture', { config: { exposure: { rainCatchGPerMmPerMin: 1 } } });
  await weather('set_indoor', { airTemperatureC: 26, relativeHumidityPct: 45 });
  const rain = createRecordedWeatherSnapshot({
    temperature2mC: 5, relativeHumidity2mPct: 92, windSpeed10mMs: 3,
    precipitationMm: 4, source: 'recorded_snapshot',
  });
  await weather('set_outdoor_weather', toOutdoorWeatherAction(rain));
  await weather('set_exposure', { environment: 'outdoor_exposed' });
  const submitted = await tick(1);
  assert.equal(submitted.clothing.moistureLedger.rainInputG, 0);
  const wet = await tick(10);
  assert.ok(wet.clothing.moistureLedger.rainInputG > 0);
  assert.ok(wet.thermoregulation.regionalThermal.lowerLegs.coldMm > 0);
  const touch = await tools.body_act.execute({ type: 'wardrobe', op: 'touch', ...jacket }, session);
  assert.equal(touch.statusCode, 200);
  assert.match(JSON.stringify(touch.receipt), /湿|潮/);
  await weather('set_exposure', { environment: 'indoor' });
  await act('wardrobe', 'remove', jacket);
  await act('wardrobe', 'wash', { ...jacket, rinseWaterG: 20, dryingContext: 'indoor' });
  await tick(1);
  if (restart) {
    await gateway.stop();
    gateway = startGateway(options);
    await gateway.ready;
    tools = createBodyTools(gateway);
  }
  await act('wardrobe', 'dry_garment', { ...jacket, evaporateG: 20 });
  const warm = await tick(20);
  assert.equal(warm.clothing.wardrobe.coat.cleanliness, 'clean');
  assert.ok(warm.thermoregulation.regionalThermal.lowerLegs.coldMm < wet.thermoregulation.regionalThermal.lowerLegs.coldMm);
  await weather('set_indoor', { airTemperatureC: 39, relativeHumidityPct: 90 });
  const hot = await tick(18);
  assert.ok(hot.thermoregulation.regionalThermal.chest.heatMm > 0);
  await weather('set_indoor', { airTemperatureC: 23, relativeHumidityPct: 45 });
  const { clothing, thermoregulation, colon } = await tick(35);
  assert.ok(thermoregulation.regionalThermal.chest.heatMm < hot.thermoregulation.regionalThermal.chest.heatMm);
  return { clothing, thermoregulation, colon };
}

test('wardrobe, cold rain, touch, wash, dry, warm, humid heat and recovery replay identically around restart', async (t) => {
  const continuous = await weatherJourney(t, false);
  const restarted = await weatherJourney(t, true);
  assert.deepEqual(restarted, continuous);
});

test('invalid thermal settings cannot produce non-finite or inverted wet insulation', async t => {
  for (const [key, value] of [['garmentWetnessSaturationGPerM2', 0], ['wetRetentionAtSaturation', 1.2], ['zone.abdomen.tauMin', -2]]) {
    const seed = checkpoint({ wallTimeMs: now });
    seed.parameters = { [`thermoregulation.${key}`]: value };
    await assert.rejects(startFullBody(t, { seed }), error => error.message.includes(`thermoregulation.${key}`));
  }
});

test('whole-body insulation uses this body’s surface area, a single serial resistance per garment, and real local coverage', async t => {
  const seed = checkpoint({ wallTimeMs: now, profile: { weightKg: 54, heightCm: 150 } });
  const { gateway } = await startFullBody(t, { seed });
  act(gateway, { id: 'room', type: 'set_environment', op: 'set_indoor', airTemperatureC: 14, relativeHumidityPct: 50 });
  act(gateway, { id: 'j', type: 'wardrobe', op: 'add', instanceId: 'j', templateId: 'jacket_design', location: 'worn' });
  act(gateway, { id: 'b', type: 'wardrobe', op: 'add', instanceId: 'b', templateId: 'bodystocking_footed_thin_design', location: 'worn' });
  await gateway.tick();
  await gateway.tick();
  const { heatBalance: heat, regionalThermal: regions } = gateway.getState().parts.thermoregulation;
  assert.equal(heat.garmentThermal.bodySurfaceAreaM2, 1.5);
  assert.equal(heat.garmentThermal.sumResistanceM2KW, 0.02);
  const base = heat.dryExchangeMultiplier * (heat.baseConductanceKcalMinPerC + heat.vasodilationConductanceKcalMinPerC);
  const expected = base / (1 + base * (4184 / 60) * 0.02 / 1.5) * (heat.coreTemperatureStartC - heat.airTemperatureC);
  assert.ok(Math.abs(heat.dryHeatLossKcal - expected) < 1e-10);
  assert.ok(regions.chest.garmentResistanceM2KW > regions.lowerLegs.garmentResistanceM2KW);
  assert.ok(regions.face && regions.neck && regions.head);
});

test('cold sensitivity zero preserves warm water reclamation, urgency and comfort despite abdominal exposure', async t => {
  const seed = checkpoint({ wallTimeMs: now, parts: { colon: { stoolG: 20, residueWaterMl: 100, coldStimulusMm: 80 } } });
  seed.parameters = { 'colon.coldSensitivity': 0 };
  const { gateway } = await startFullBody(t, { seed });
  await gateway.tick();
  const { colon } = gateway.getState().parts;
  assert.ok(colon.coldStimulusMm > 0);
  assert.ok(Math.abs(colon.residueWaterMl - 100 * Math.exp(-0.01)) < 1e-9);
  assert.equal(colon.discomfortMm, 0);
  assert.equal(colon.bowelUrgencyMm, 100 * (colon.stoolG / 200));
});

test('humid heat limits passive evaporation from wet garments as well as cooling by sweat', async t => {
  async function dry(relativeHumidityPct) {
    const { gateway } = await startFullBody(t);
    const outfit = { type: 'wardrobe', instanceId: 'shirt' };
    act(gateway, { id: 'room', type: 'set_environment', op: 'set_indoor', airTemperatureC: 38, relativeHumidityPct });
    act(gateway, { id: 'shirt', ...outfit, op: 'add', templateId: 'cotton_tshirt_raccuglia2018' });
    act(gateway, { id: 'wash', ...outfit, op: 'wash', rinseWaterG: 30 });
    act(gateway, { id: 'wear', ...outfit, op: 'wear' });
    act(gateway, { id: 'auto', type: 'wardrobe', op: 'configure_moisture', config: { exposure: {} } });
    for (let i = 0; i < 10; i++) await gateway.tick();
    const { clothing, thermoregulation } = gateway.getState().parts;
    return [clothing.moistureLedger.garmentRinseEvaporatedG, thermoregulation.heatBalance.evaporationLimitMl];
  }
  const [dryG, dryMl] = await dry(30);
  const [humidG, humidMl] = await dry(98);
  assert.ok(dryMl > humidMl);
  assert.ok(dryG > humidG);
});
