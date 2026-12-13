import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import {
  EVERYDAY_STARTER_WARDROBE,
  GARMENT_LOCATIONS,
  GARMENT_ZONES,
  WARDROBE_CATALOG_VERSION,
  buildStarterWardrobeAction,
  computeMostellerBsaM2,
  createGarmentInstance,
  evaluateGarmentRetentionPerFabricArea,
  getGarmentTemplate,
  getStarterWardrobeSpec,
  getWardrobeTemplatesCatalog,
  summarizeGarmentInstance,
} from '../lib/wardrobe.js';
import { createBodyTools } from '../tools.js';
import { seedStarterWardrobeArchive } from '../tools/seed-starter-wardrobe.mjs';
import {
  RACCUGLIA_DESIGN_SCENARIO_INPUTS,
  runRaccuglia2018Verification,
  runSingleGarmentReplay,
  sweatConservationErrorG,
} from '../tools/verify-raccuglia-2018-clothing.mjs';
import { makeTempDir } from '../test-support/harness.mjs';

const now = Date.parse('2026-12-09T09:00:00+08:00');
const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function fakeExec(overrides = {}) {
  const sessionId = overrides.sessionId ?? 'session-wardrobe';
  return {
    agent: { session: { id: sessionId } },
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
  const gateway = startGateway({
    manifestPath: fullManifest,
    statePath,
    port: 0,
    autoTick: false,
    now: () => now,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  const tools = createBodyTools(gateway, {
    defaultNsfw: false,
    ...(options.toolOptions ?? {}),
  });
  return { dir, statePath, gateway, tools };
}

test('wardrobe templates separate fixed specs from instances and keep unknown blend properties null', () => {
  const catalog = getWardrobeTemplatesCatalog();
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.catalogVersion, WARDROBE_CATALOG_VERSION);
  // v0.2: 13 original everyday/sample templates + 15 design wear-slot additions
  // (underwear, hosiery, swimwear, sun shirt, maid dress, jacket, apron, hairband, socks, shoes).
  assert.equal(catalog.templates.length, 28);

  const cotton = getGarmentTemplate('cotton_tshirt_raccuglia2018');
  const polyester = getGarmentTemplate('polyester_sport_shirt_raccuglia2018');
  const blend = getGarmentTemplate('blend_tshirt_uncalibrated');
  const blendLong = getGarmentTemplate('blend_long_sleeve_uncalibrated');
  const hoodie = getGarmentTemplate('hoodie_uncalibrated');
  const jeans = getGarmentTemplate('denim_jeans_uncalibrated');
  const shorts = getGarmentTemplate('athletic_shorts_uncalibrated');

  assert.ok(cotton && polyester && blend && blendLong && hoodie && jeans && shorts);
  assert.equal(cotton.fabricSpecs.massPerAreaGPerM2.value, 159);
  assert.equal(cotton.fabricSpecs.saturationCapacityGPerM2.value, 381);
  assert.equal(cotton.fabricSpecs.garmentAreaM2.value, null);
  assert.equal(cotton.fabricSpecs.garmentAreaM2.status, 'unknown');

  assert.equal(polyester.fabricSpecs.massPerAreaGPerM2.value, 127);
  assert.equal(polyester.fabricSpecs.saturationCapacityGPerM2.value, 368);
  assert.equal(polyester.fabricSpecs.garmentAreaM2.value, null);
  assert.equal(polyester.fabricSpecs.garmentAreaM2.status, 'unknown');

  // Uncalibrated blend and all 4 everyday templates must NOT copy sample specs, interpolate, or fill 0.
  assert.deepEqual(blend.materials, [
    { fiber: 'cotton', ratio: 0.5 },
    { fiber: 'polyester', ratio: 0.5 },
  ]);
  for (const uncal of [blend, blendLong, hoodie, jeans, shorts]) {
    assert.equal(uncal.fabricSpecs.massPerAreaGPerM2.value, null, uncal.templateId);
    assert.equal(uncal.fabricSpecs.massPerAreaGPerM2.status, 'unknown', uncal.templateId);
    assert.equal(uncal.fabricSpecs.saturationCapacityGPerM2.value, null, uncal.templateId);
    assert.equal(uncal.fabricSpecs.saturationCapacityGPerM2.status, 'unknown', uncal.templateId);
    assert.equal(uncal.fabricSpecs.garmentAreaM2.value, null, uncal.templateId);
    assert.equal(uncal.fabricSpecs.garmentAreaM2.status, 'unknown', uncal.templateId);
    assert.equal(uncal.validationBenchmark, null, uncal.templateId);
  }
  assert.equal(blendLong.thermalLayerId, null);
  assert.equal(hoodie.layer, 'mid');
  assert.equal(hoodie.thermalLayerId, null);
  assert.deepEqual(jeans.coveredZones, ['hipsThighs', 'lowerLegs']);
  assert.equal(jeans.thermalLayerId, null);
  assert.deepEqual(shorts.coveredZones, ['hipsThighs']);
  assert.equal(shorts.thermalLayerId, null);

  // Starter wardrobe spec has exactly 6 distinct everyday items backed by valid templates.
  const starterSpec = getStarterWardrobeSpec();
  assert.equal(starterSpec.length, 6);
  assert.deepEqual(starterSpec, EVERYDAY_STARTER_WARDROBE);
  assert.deepEqual(buildStarterWardrobeAction(), { type: 'wardrobe', op: 'seed_starter' });
  assert.equal(new Set(starterSpec.map((item) => item.instanceId)).size, 6);
  for (const item of starterSpec) {
    assert.ok(getGarmentTemplate(item.templateId), item.templateId);
    assert.equal(item.location, 'stored');
    assert.equal(item.cleanliness, 'clean');
  }

  // Benchmark targets stay independent and BSA != fabric area.
  assert.equal(cotton.validationBenchmark.wholeBodySweatLossGPerM2Bsa.mean, 586);
  assert.equal(cotton.validationBenchmark.garmentSweatRetentionGPerM2Fabric.mean, 126);
  assert.equal(cotton.validationBenchmark.garmentSweatRetentionGPerM2Fabric.sd, 57);
  assert.equal(cotton.validationBenchmark.garmentSweatRetentionGPerM2Fabric.n, 8);
  assert.equal(polyester.validationBenchmark.garmentSweatRetentionGPerM2Fabric.mean, 51.4);
  assert.equal(polyester.validationBenchmark.garmentSweatRetentionGPerM2Fabric.sd, 27.5);
  assert.equal(polyester.validationBenchmark.garmentSweatRetentionGPerM2Fabric.n, 4);

  // Two instances from the same template are completely independent objects; v0.3 gives
  // every new instance a zeroed soil ledger and odor=0 (old archives without soil keys
  // keep odor=null, covered by organs.garment-exposure tests).
  const a = createGarmentInstance({ instanceId: 'cotton-a', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  const b = createGarmentInstance({ instanceId: 'cotton-b', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
  a.zoneWaterG.upperBack.sweatG = 12;
  assert.equal(b.zoneWaterG.upperBack.sweatG, 0);
  assert.equal(a.location, 'worn');
  assert.equal(b.location, 'stored');
  assert.equal(a.odor, 0);
  assert.equal(b.odor, 0);
  assert.deepEqual(Object.keys(a.zoneWaterG), [...cotton.coveredZones]);
  assert.ok(GARMENT_ZONES.includes('hipsThighs') && GARMENT_ZONES.includes('lowerLegs'));
  assert.ok(GARMENT_LOCATIONS.includes('drying'));

  // Mosteller BSA for 75 kg / 170 cm is ~1.88 m², distinct from garment fabric area.
  const bsa = computeMostellerBsaM2(75, 170);
  assert.ok(Math.abs(bsa - 1.8819) < 0.01);
  assert.equal(evaluateGarmentRetentionPerFabricArea(a, null), null);
});

test('two same-template garments stay independent across wear, sweat, change, rinse, wash, and dry; no double counting', async (t) => {
  const { gateway, tools } = await startFullBody(t);

  // Add two identical cotton T-shirts; wear cotton-a, keep cotton-b stored; configure explicit design moisture flow.
  const setupActions = [
    { id: 'env-1', type: 'set_environment', airTemperatureC: 27.2, relativeHumidityPct: 49.7 },
    { id: 'add-a', type: 'wardrobe', op: 'add', instanceId: 'cotton-a', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
    { id: 'add-b', type: 'wardrobe', op: 'add', instanceId: 'cotton-b', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' },
    { id: 'cfg-1', type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig },
    { id: 'ex-1', type: 'exercise', intensity: 0.7, durationMin: 20 },
  ];
  for (const act of setupActions) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }

  for (let i = 0; i < 22; i += 1) {
    await gateway.tick();
  }

  let clothing = gateway.getState().parts.clothing;
  assert.deepEqual(clothing.wornLayerIds, ['tshirt']);
  const summaryA = summarizeGarmentInstance(clothing.wardrobe['cotton-a']);
  const summaryB = summarizeGarmentInstance(clothing.wardrobe['cotton-b']);
  assert.ok(summaryA.totalSweatG > 5, 'worn cotton-a should accumulate sweat');
  assert.equal(summaryA.totalRinseG, 0);
  assert.equal(summaryA.cleanliness, 'sweaty');
  assert.ok(typeof summaryA.odor === 'number' && summaryA.odor >= 0 && summaryA.odor <= 1, 'v0.3: worn sweaty garment tracks a 0-1 design odor proxy');
  assert.equal(summaryB.location, 'stored');
  assert.equal(summaryB.cleanliness, 'clean');
  assert.equal(summaryB.totalWaterG, 0, 'stored same-template cotton-b must stay completely dry');

  // Exact sweat mass conservation (no double-counting between skin and clothing).
  let cons = sweatConservationErrorG(clothing);
  assert.ok(cons.sweatInG > 0);
  assert.ok(cons.skinSweatG > 0);
  assert.ok(cons.garmentSweatG > 0);
  assert.ok(cons.absErrorG < 1e-9, `sweat conservation error too large: ${cons.absErrorG}`);

  // body_state gives concise qualitative clothing wetness with region & sweat source and no digits.
  const sweatyState = await tools.body_state.execute({ focus: 'clothing' }, fakeExec({ callId: 's-1' }));
  assert.equal(sweatyState.status, 'active');
  assert.equal(/\d/.test(sweatyState.summary), false);
  assert.ok(sweatyState.feelings.some((f) => f.area === 'clothing' && /汗/.test(f.feeling) && /(上背|胸口)/.test(f.feeling)));

  // Remove sweaty cotton-a and put on dry cotton-b:
  // 1) cotton-a keeps its sweat moisture and moves to laundry (no sweat cleared on removal)
  // 2) skinSurface sweat is NOT cleared by changing clothes (sweatClearedG stays 0)
  const shirtASweatBeforeRemove = summaryA.totalSweatG;
  assert.equal(gateway.submitAction({ id: 'rm-a', type: 'remove_layer', instanceId: 'cotton-a' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'wear-b', type: 'wear_layer', instanceId: 'cotton-b' }).statusCode, 202);
  // Cool down environment and rest until active post-exercise sweating subsides.
  assert.equal(gateway.submitAction({ id: 'env-cool', type: 'set_environment', airTemperatureC: 18, relativeHumidityPct: 45 }).statusCode, 202);
  await gateway.tick();

  clothing = gateway.getState().parts.clothing;
  assert.deepEqual(clothing.wornLayerIds, ['tshirt']);
  assert.equal(clothing.wardrobe['cotton-a'].location, 'laundry');
  assert.equal(clothing.wardrobe['cotton-a'].cleanliness, 'sweaty');
  const shirtASweatInLaundry = summarizeGarmentInstance(clothing.wardrobe['cotton-a']).totalSweatG;
  assert.ok(shirtASweatInLaundry >= shirtASweatBeforeRemove - 1e-9, 'removed garment must keep its sweat');
  assert.equal(clothing.wardrobe['cotton-b'].location, 'worn');
  assert.equal(clothing.wardrobe['cotton-b'].cleanliness, 'worn_clean');
  const skinSweatAfterChange = Object.values(clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0);
  assert.ok(skinSweatAfterChange > 0, 'changing clothes must NOT clear skin sweat');
  assert.equal(clothing.moistureLedger.sweatClearedG, 0, 'changing clothes must clear 0 g of skin/garment sweat');
  assert.equal(clothing.skinSurface.odor, null);
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);

  // Rest at 18 °C until post-exercise sweating stops; laundry cotton-a must keep exact sweatG throughout.
  for (let i = 0; i < 40 && gateway.getState().parts.skin.sweatVolumeMl > 0; i += 1) {
    await gateway.tick();
  }
  assert.equal(gateway.getState().parts.skin.sweatVolumeMl, 0, 'sweating should subside after resting at 18 °C');
  assert.ok(
    Math.abs(summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['cotton-a']).totalSweatG - shirtASweatInLaundry) < 1e-9,
    'laundry garment must retain its exact sweat moisture across resting ticks',
  );

  // Rinse skin: clears skin sweat and leaves rinse water on skin without touching laundry cotton-a.
  assert.equal(gateway.submitAction({ id: 'rinse-skin', type: 'wardrobe', op: 'rinse_skin', rinseWaterG: 12 }).statusCode, 202);
  await gateway.tick();
  clothing = gateway.getState().parts.clothing;
  const skinAfterRinse = Object.values(clothing.skinSurface.zones).reduce((acc, z) => ({
    sweat: acc.sweat + z.sweatG,
    rinse: acc.rinse + z.rinseG,
  }), { sweat: 0, rinse: 0 });
  assert.equal(skinAfterRinse.sweat, 0);
  assert.ok(Math.abs(skinAfterRinse.rinse - 12) < 1e-9);
  assert.ok(Math.abs(summarizeGarmentInstance(clothing.wardrobe['cotton-a']).totalSweatG - shirtASweatInLaundry) < 1e-9);
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);

  const rinsedSkinState = await tools.body_state.execute({ focus: 'temperature' }, fakeExec({ callId: 's-2' }));
  assert.ok(rinsedSkinState.feelings.some((f) => /冲洗后的清水湿意/.test(f.feeling)));
  assert.equal(/\d/.test(rinsedSkinState.summary), false);

  // Wipe skin clears rinse water without affecting bodyFluid.
  const waterBeforeWipe = gateway.getState().parts.bodyFluid.waterVolumeMl;
  assert.equal(gateway.submitAction({ id: 'wipe-skin', type: 'wardrobe', op: 'wipe_skin' }).statusCode, 202);
  await gateway.tick();
  clothing = gateway.getState().parts.clothing;
  const skinAfterWipe = Object.values(clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG + z.rinseG, 0);
  assert.equal(skinAfterWipe, 0);
  assert.ok(Math.abs(gateway.getState().parts.bodyFluid.waterVolumeMl - waterBeforeWipe) < 5);

  // Wash unworn cotton-a: clears sweatG, adds rinseG, moves to drying with cleanliness='washed_wet' (NOT sweat!).
  assert.equal(gateway.submitAction({ id: 'wash-a', type: 'wardrobe', op: 'wash', instanceId: 'cotton-a', rinseWaterG: 40 }).statusCode, 202);
  await gateway.tick();
  clothing = gateway.getState().parts.clothing;
  const washedA = summarizeGarmentInstance(clothing.wardrobe['cotton-a']);
  assert.equal(washedA.location, 'drying');
  assert.equal(washedA.cleanliness, 'washed_wet');
  assert.equal(washedA.totalSweatG, 0, 'washed garment must have 0 sweatG');
  assert.ok(Math.abs(washedA.totalRinseG - 40) < 1e-9, 'washed garment carries rinse water, distinct from sweat');
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);

  // Putting on washed_wet cotton-a reports clean rinse wetness (explicitly NOT sweat) in body_state.
  assert.equal(gateway.submitAction({ id: 'rm-b', type: 'wardrobe', op: 'remove', instanceId: 'cotton-b' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'wear-wet-a', type: 'wardrobe', op: 'wear', instanceId: 'cotton-a' }).statusCode, 202);
  await gateway.tick();
  const washedWearState = await tools.body_state.execute({ focus: 'clothing' }, fakeExec({ callId: 's-3' }));
  assert.ok(washedWearState.feelings.some((f) => f.area === 'clothing' && /清洗后的清水湿意，并非出汗/.test(f.feeling)));
  assert.equal(/\d/.test(washedWearState.summary), false);

  // Remove to drying and explicitly dry with design input until clean & dry.
  assert.equal(gateway.submitAction({ id: 'rm-a-dry', type: 'wardrobe', op: 'remove', instanceId: 'cotton-a' }).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['cotton-a'].location, 'drying');
  assert.equal(gateway.submitAction({ id: 'dry-a', type: 'wardrobe', op: 'dry_garment', instanceId: 'cotton-a', evaporateG: 40 }).statusCode, 202);
  await gateway.tick();
  const driedA = summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['cotton-a']);
  assert.equal(driedA.totalWaterG, 0);
  assert.equal(driedA.cleanliness, 'clean');
  assert.ok(sweatConservationErrorG(gateway.getState().parts.clothing).absErrorG < 1e-9);
});

test('uncalibrated blend template refuses fabricated sweat transfer capacity', async (t) => {
  const { gateway } = await startFullBody(t);
  for (const act of [
    { id: 'env', type: 'set_environment', airTemperatureC: 27.2, relativeHumidityPct: 49.7 },
    { id: 'add-blend', type: 'wardrobe', op: 'add', instanceId: 'blend-1', templateId: 'blend_tshirt_uncalibrated', location: 'worn' },
    { id: 'cfg', type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig },
    { id: 'ex', type: 'exercise', intensity: 0.7, durationMin: 15 },
  ]) {
    assert.equal(gateway.submitAction(act).statusCode, 202);
  }
  for (let i = 0; i < 17; i += 1) await gateway.tick();

  const clothing = gateway.getState().parts.clothing;
  const blendSummary = summarizeGarmentInstance(clothing.wardrobe['blend-1']);
  assert.equal(blendSummary.totalSweatG, 0, 'uncalibrated blend must not fabricate saturation capacity');
  assert.ok(clothing.moistureLedger.sweatInG > 0);
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);
});

test('mid-run restart from body-state.json matches continuous run bit-for-bit', async (t) => {
  const continuous = await startFullBody(t);
  const splitFirst = await startFullBody(t);

  const actions = [
    { id: 'env', type: 'set_environment', airTemperatureC: 27.2, relativeHumidityPct: 49.7 },
    { id: 'add', type: 'wardrobe', op: 'add', instanceId: 'cotton-1', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
    { id: 'cfg', type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig },
    { id: 'ex', type: 'exercise', intensity: 0.7, durationMin: 20 },
  ];
  for (const act of actions) {
    continuous.gateway.submitAction(act);
    splitFirst.gateway.submitAction(act);
  }

  for (let i = 0; i < 22; i += 1) await continuous.gateway.tick();
  for (let i = 0; i < 10; i += 1) await splitFirst.gateway.tick();

  const savedFile = JSON.parse(readFileSync(join(splitFirst.dir, 'body-state.json'), 'utf8'));
  await splitFirst.gateway.stop();

  const splitSecond = await startFullBody(t, {
    seed: savedFile,
  });
  for (let i = 0; i < 12; i += 1) await splitSecond.gateway.tick();

  assert.deepEqual(splitSecond.gateway.getState().parts.clothing, continuous.gateway.getState().parts.clothing);
  assert.ok(sweatConservationErrorG(splitSecond.gateway.getState().parts.clothing).absErrorG < 1e-9);
});

test('Raccuglia 2018 replay is deterministic, separates BSA vs fabric area, shows regional differences, and reports honest deviations', async () => {
  const report1 = await runRaccuglia2018Verification();
  const report2 = await runRaccuglia2018Verification();

  assert.deepEqual(report1, report2, 'offline replay must be bit-for-bit repeatable');
  assert.equal(report1.source, 'SRC-RACCUGLIA-2018');
  assert.equal(report1.cotton.wholeBodySweat.denominator, 'body_surface_area_m2');
  assert.equal(report1.cotton.garmentRetention.denominator, 'garment_fabric_area_m2');
  assert.ok(report1.cotton.bsaM2 > 1.8 && report1.cotton.garmentRetention.totalFabricAreaM2 < 1.0);
  assert.ok(report1.cotton.conservation.absErrorG < 1e-9);
  assert.ok(report1.polyester.conservation.absErrorG < 1e-9);

  // Per-zone regional differences on both sample garments:
  // upperBack > lowerBack > chest > abdomen > shouldersArms in g/m² fabric area.
  for (const sample of [report1.cotton, report1.polyester]) {
    const z = sample.garmentRetention.byZone;
    assert.ok(z.upperBack.sweatGPerM2Fabric > z.lowerBack.sweatGPerM2Fabric);
    assert.ok(z.lowerBack.sweatGPerM2Fabric > z.chest.sweatGPerM2Fabric);
    assert.ok(z.chest.sweatGPerM2Fabric > z.abdomen.sweatGPerM2Fabric);
    assert.ok(z.abdomen.sweatGPerM2Fabric > z.shouldersArms.sweatGPerM2Fabric);
    assert.ok(z.upperBack.sweatG > z.chest.sweatG);
    assert.ok(z.chest.sweatG > z.lowerBack.sweatG);
  }

  // Must NOT fake targets into output; neutral inputs expose fiber-kinetics deviation honestly.
  assert.notEqual(Math.round(report1.cotton.garmentRetention.simulatedGPerM2Fabric), 126);
  assert.notEqual(Math.round(report1.polyester.garmentRetention.simulatedGPerM2Fabric * 10) / 10, 51.4);
  assert.ok(report1.unidentifiedData.length >= 4);

  // Verify cotton (381 g/m²) vs polyester (368 g/m²) Table 1 immersion capacity ceilings diverge when heavily loaded.
  const heavyInputs = {
    ...RACCUGLIA_DESIGN_SCENARIO_INPUTS,
    exercise: { intensity: 1.0, durationMin: 120 },
    moistureConfig: {
      ...RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig,
      coveredBodyAreaFraction: 0.9,
      skinEvaporationFraction: 0,
      skinToGarmentTransferFraction: 1,
      zoneAreaM2: {
        chest: 0.08,
        abdomen: 0.08,
        upperBack: 0.08,
        lowerBack: 0.08,
        shouldersArms: 0.08,
      },
    },
  };
  const heavyCotton = await runSingleGarmentReplay({
    templateId: 'cotton_tshirt_raccuglia2018',
    instanceId: 'heavy-cotton',
    inputs: heavyInputs,
  });
  const heavyPoly = await runSingleGarmentReplay({
    templateId: 'polyester_sport_shirt_raccuglia2018',
    instanceId: 'heavy-poly',
    inputs: heavyInputs,
  });
  assert.ok(
    heavyCotton.garmentRetention.byZone.upperBack.sweatGPerM2Fabric > heavyPoly.garmentRetention.byZone.upperBack.sweatGPerM2Fabric,
    'cotton 381 g/m² immersion ceiling should hold more than polyester 368 g/m² ceiling at upperBack saturation',
  );
  assert.ok(heavyCotton.garmentRetention.byZone.upperBack.sweatGPerM2Fabric <= 381 + 1e-6);
  assert.ok(heavyPoly.garmentRetention.byZone.upperBack.sweatGPerM2Fabric <= 368 + 1e-6);
  assert.ok(heavyCotton.conservation.absErrorG < 1e-9);
  assert.ok(heavyPoly.conservation.absErrorG < 1e-9);
});

test('legacy behavior without wardrobe or moistureConfig stays unchanged', async (t) => {
  const { gateway, tools } = await startFullBody(t);

  assert.equal(gateway.submitAction({ id: 'legacy-wear', type: 'wear_layer', layerId: 'tshirt' }).statusCode, 202);
  assert.equal(gateway.submitAction({ id: 'legacy-ex', type: 'exercise', intensity: 0.6, durationMin: 10 }).statusCode, 202);
  for (let i = 0; i < 12; i += 1) await gateway.tick();

  const state = gateway.getState();
  assert.deepEqual(state.parts.clothing.wornLayerIds, ['tshirt']);
  assert.deepEqual(state.parts.clothing.wardrobe, {});
  assert.equal(state.parts.clothing.moistureConfig, null);
  assert.equal(state.parts.clothing.moistureLedger.sweatInG, 0);
  assert.equal(state.parts.clothing.moistureLedger.sweatToClothingG, 0);
  assert.deepEqual(state.parts.clothing.skinSurface, { zones: {}, odor: null });

  const allState = await tools.body_state.execute({}, fakeExec({ callId: 'legacy-check-all' }));
  assert.equal(allState.status, 'active');
  assert.equal(allState.feelings.some((f) => f.area === 'clothing'), false);
  const focusState = await tools.body_state.execute({ focus: 'clothing' }, fakeExec({ callId: 'legacy-check-focus' }));
  assert.equal(focusState.status, 'active');
  assert.equal(focusState.feelings.length, 1);
  assert.equal(focusState.feelings[0].level, 'steady');

  assert.equal(gateway.submitAction({ id: 'legacy-rm', type: 'remove_layer', layerId: 'tshirt' }).statusCode, 202);
  await gateway.tick();
  assert.deepEqual(gateway.getState().parts.clothing.wornLayerIds, []);
});

test('optional 6-item starter wardrobe seeds an isolated demo archive idempotently without touching existing items or legacy saves', async (t) => {
  const demoDir = makeTempDir();
  const demoStatePath = join(demoDir, 'body-state.json');
  t.after(() => rmSync(demoDir, { recursive: true, force: true }));

  // Guard: must require explicit isolated statePath and refuse repo-root body-state.json.
  await assert.rejects(() => seedStarterWardrobeArchive({ silent: true }), /explicit isolated statePath/);
  await assert.rejects(
    () => seedStarterWardrobeArchive({ statePath: fileURLToPath(new URL('../body-state.json', import.meta.url)), silent: true }),
    /Refusing to write starter wardrobe into repo-root archive/,
  );

  // First seed creates all 6 starter garments in the isolated demo archive.
  const firstSeed = await seedStarterWardrobeArchive({
    statePath: demoStatePath,
    now,
    silent: true,
  });
  assert.equal(firstSeed.addedInstanceIds.length, 6);
  assert.deepEqual(firstSeed.keptExistingInstanceIds, []);
  assert.equal(firstSeed.totalGarments, 6);

  const savedAfterFirst = JSON.parse(readFileSync(demoStatePath, 'utf8'));
  const savedWardrobe = savedAfterFirst.snapshot.parts.clothing.wardrobe;
  assert.equal(Object.keys(savedWardrobe).length, 6);
  assert.deepEqual(savedAfterFirst.snapshot.parts.clothing.wornLayerIds, []);
  for (const spec of EVERYDAY_STARTER_WARDROBE) {
    const item = savedWardrobe[spec.instanceId];
    assert.ok(item, spec.instanceId);
    assert.equal(item.templateId, spec.templateId);
    assert.equal(item.location, 'stored');
    assert.equal(item.cleanliness, 'clean');
    assert.equal(item.odor, 0, 'v0.3: freshly seeded instances start at odor 0');
  }

  // Boot the isolated demo archive in a real Gateway and run an everyday wear -> workout -> change -> wash flow,
  // plus add a second independent cotton T-shirt from the same template.
  const demo = await startFullBody(t, { seed: savedAfterFirst });
  const dayStartActions = [
    { id: 'env-am', type: 'set_environment', airTemperatureC: 22, relativeHumidityPct: 50 },
    { id: 'add-extra-tee', type: 'wardrobe', op: 'add', instanceId: 'extra-cotton-2', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored', label: '备用纯棉 T 恤' },
    { id: 'wear-am-tee', type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' },
    { id: 'wear-am-hoodie', type: 'wardrobe', op: 'wear', instanceId: 'starter-hoodie' },
    { id: 'wear-am-jeans', type: 'wardrobe', op: 'wear', instanceId: 'starter-denim-jeans' },
  ];
  for (const act of dayStartActions) {
    assert.equal(demo.gateway.submitAction(act).statusCode, 202);
  }
  await demo.gateway.tick();

  let clothing = demo.gateway.getState().parts.clothing;
  // Only starter-cotton-tshirt maps to thermalLayerId 'tshirt'; hoodie & jeans must NOT fake 'jacket' or 'tshirt'.
  assert.deepEqual(clothing.wornLayerIds, ['tshirt']);
  assert.equal(clothing.wardrobe['starter-cotton-tshirt'].location, 'worn');
  assert.equal(clothing.wardrobe['starter-hoodie'].location, 'worn');
  assert.equal(clothing.wardrobe['starter-denim-jeans'].location, 'worn');
  assert.equal(clothing.wardrobe['extra-cotton-2'].location, 'stored');
  assert.equal(clothing.wardrobe['extra-cotton-2'].cleanliness, 'clean');

  // Switch to workout outfit (polyester sport shirt + uncalibrated athletic shorts) and exercise.
  for (const act of [
    { id: 'rm-am-hoodie', type: 'wardrobe', op: 'remove', instanceId: 'starter-hoodie', targetLocation: 'stored' },
    { id: 'rm-am-jeans', type: 'wardrobe', op: 'remove', instanceId: 'starter-denim-jeans', targetLocation: 'stored' },
    { id: 'rm-am-tee', type: 'wardrobe', op: 'remove', instanceId: 'starter-cotton-tshirt', targetLocation: 'stored' },
    { id: 'wear-run-shirt', type: 'wardrobe', op: 'wear', instanceId: 'starter-polyester-shirt' },
    { id: 'wear-run-shorts', type: 'wardrobe', op: 'wear', instanceId: 'starter-athletic-shorts' },
    { id: 'env-run', type: 'set_environment', airTemperatureC: 27.2, relativeHumidityPct: 49.7 },
    { id: 'cfg-run', type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig },
    { id: 'ex-run', type: 'exercise', intensity: 0.7, durationMin: 15 },
  ]) {
    assert.equal(demo.gateway.submitAction(act).statusCode, 202);
  }
  for (let i = 0; i < 17; i += 1) await demo.gateway.tick();

  clothing = demo.gateway.getState().parts.clothing;
  const polySummary = summarizeGarmentInstance(clothing.wardrobe['starter-polyester-shirt']);
  const shortsSummary = summarizeGarmentInstance(clothing.wardrobe['starter-athletic-shorts']);
  const cottonSummary = summarizeGarmentInstance(clothing.wardrobe['starter-cotton-tshirt']);
  assert.ok(polySummary.totalSweatG > 2, 'worn calibrated polyester shirt should record sweat');
  assert.equal(shortsSummary.totalSweatG, 0, 'uncalibrated shorts must not fabricate sweat absorption');
  assert.equal(cottonSummary.totalWaterG, 0, 'stored cotton shirt must remain untouched and dry');
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);

  // Post-workout: remove sweaty polyester shirt (moves to laundry), rinse & wipe skin, wear blend long-sleeve + jeans.
  for (const act of [
    { id: 'rm-run-shirt', type: 'wardrobe', op: 'remove', instanceId: 'starter-polyester-shirt' },
    { id: 'rm-run-shorts', type: 'wardrobe', op: 'remove', instanceId: 'starter-athletic-shorts', targetLocation: 'laundry' },
    { id: 'env-post', type: 'set_environment', airTemperatureC: 20, relativeHumidityPct: 45 },
    { id: 'rinse-post', type: 'wardrobe', op: 'rinse_skin', rinseWaterG: 15 },
    { id: 'wipe-post', type: 'wardrobe', op: 'wipe_skin' },
    { id: 'wear-post-long', type: 'wardrobe', op: 'wear', instanceId: 'starter-blend-long-sleeve' },
    { id: 'wear-post-jeans', type: 'wardrobe', op: 'wear', instanceId: 'starter-denim-jeans' },
  ]) {
    assert.equal(demo.gateway.submitAction(act).statusCode, 202);
  }
  await demo.gateway.tick();

  clothing = demo.gateway.getState().parts.clothing;
  // Neither blend long-sleeve nor denim jeans carries a fake thermalLayerId.
  assert.deepEqual(clothing.wornLayerIds, []);
  assert.equal(clothing.wardrobe['starter-polyester-shirt'].location, 'laundry');
  assert.equal(clothing.wardrobe['starter-polyester-shirt'].cleanliness, 'sweaty');
  assert.equal(clothing.wardrobe['starter-blend-long-sleeve'].location, 'worn');
  assert.equal(clothing.wardrobe['starter-denim-jeans'].location, 'worn');
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);

  // Persist the modified demo archive to disk, then re-run seedStarterWardrobeArchive:
  // it MUST be idempotent and MUST NOT reset sweaty/laundry/worn items or drop extra-cotton-2!
  const beforeReseedSnapshot = JSON.parse(readFileSync(demo.statePath, 'utf8'));
  const polySweatBeforeReseed = summarizeGarmentInstance(
    beforeReseedSnapshot.snapshot.parts.clothing.wardrobe['starter-polyester-shirt'],
  ).totalSweatG;
  await demo.gateway.stop();

  const secondSeed = await seedStarterWardrobeArchive({
    statePath: demo.statePath,
    now: now + 3600_000,
    silent: true,
  });
  assert.deepEqual(secondSeed.addedInstanceIds, []);
  assert.equal(secondSeed.keptExistingInstanceIds.length, 6);
  assert.equal(secondSeed.totalGarments, 7, 'must preserve existing 6 starter items plus custom extra-cotton-2');

  const afterReseed = JSON.parse(readFileSync(demo.statePath, 'utf8'));
  const reseededWardrobe = afterReseed.snapshot.parts.clothing.wardrobe;
  assert.equal(reseededWardrobe['starter-polyester-shirt'].location, 'laundry');
  assert.equal(reseededWardrobe['starter-polyester-shirt'].cleanliness, 'sweaty');
  assert.ok(Math.abs(summarizeGarmentInstance(reseededWardrobe['starter-polyester-shirt']).totalSweatG - polySweatBeforeReseed) < 1e-9);
  assert.equal(reseededWardrobe['starter-blend-long-sleeve'].location, 'worn');
  assert.equal(reseededWardrobe['starter-denim-jeans'].location, 'worn');
  assert.equal(reseededWardrobe['extra-cotton-2'].label, '备用纯棉 T 恤');
  assert.equal(reseededWardrobe['extra-cotton-2'].location, 'stored');
});
