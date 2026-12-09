import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import {
  FEMININE_EVERYDAY_WARDROBE,
  getGarmentTemplate,
  getWardrobePackSpec,
  resolveCurrentlyWornDisplayNames,
} from '../lib/wardrobe.js';
import { evaluateClothingThermalInterface } from '../lib/wardrobe-thermal.js';
import { clothingMultipliers } from '../organs/body-inputs/clothing.ts';
import { createBodyTools, formatBodyFeelingsContext } from '../tools.js';
import { seedStarterWardrobeArchive } from '../tools/seed-starter-wardrobe.mjs';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';

const now = Date.parse('2026-12-09T09:00:00+08:00');
const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const maleManifest = fileURLToPath(new URL('../body-modules.male.json', import.meta.url));

function fakeExec(overrides = {}) {
  return {
    agent: { session: { id: overrides.sessionId ?? 'session-outfits' } },
    call: { id: overrides.callId ?? 'call-1' },
  };
}

async function startBody(t, { manifestPath = fullManifest, seed = null } = {}) {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  if (seed) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(seed));
  }
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test.
    }
  }
  const gateway = startGateway({
    manifestPath,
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
  const tools = createBodyTools(gateway, { defaultNsfw: false });
  return { dir, statePath, gateway, tools };
}

function assertMatchesBodyStateSchema(tools, result) {
  const schema = tools.body_state.output.schema;
  const allowedKeys = new Set(Object.keys(schema.properties));
  for (const key of schema.required) {
    assert.ok(Object.hasOwn(result, key), `missing required key ${key}`);
  }
  for (const key of Object.keys(result)) {
    assert.ok(allowedKeys.has(key), `unexpected extra key ${key} (additionalProperties: false)`);
  }
  if (Object.hasOwn(result, 'wearing')) {
    assert.ok(Array.isArray(result.wearing));
    assert.ok(result.wearing.every((item) => typeof item === 'string' && !/[\d０-９]/.test(item)));
  }
  assert.equal(/[\d０-９]/.test(JSON.stringify(result)), false, 'body_state must remain strictly zero-digit');
}

test('6 new feminine-leaning everyday garments span base/mid/outer and zones with unknown fabric specs and no fake thermal multipliers', () => {
  assert.equal(FEMININE_EVERYDAY_WARDROBE.length, 6);
  assert.equal(getWardrobePackSpec('feminine').length, 6);
  assert.equal(getWardrobePackSpec('all').length, 12);

  const expectedTemplates = [
    ['blouse_shirt_uncalibrated', 'base', '衬衫式女式上衣'],
    ['knit_cardigan_uncalibrated', 'outer', '针织开衫'],
    ['aline_skirt_uncalibrated', 'mid', 'A字半裙'],
    ['one_piece_dress_uncalibrated', 'mid', '连衣裙'],
    ['tights_uncalibrated', 'base', '连裤袜'],
    ['nightgown_uncalibrated', 'base', '睡裙'],
  ];

  const layersSeen = new Set();
  const zonesSeen = new Set();
  for (const [templateId, expectedLayer, expectedShortName] of expectedTemplates) {
    const tpl = getGarmentTemplate(templateId);
    assert.ok(tpl, templateId);
    assert.equal(tpl.layer, expectedLayer, templateId);
    assert.equal(tpl.shortName, expectedShortName, templateId);
    assert.equal(tpl.thermalLayerId, null, `${templateId} must NOT reuse tshirt/jacket thermal multipliers`);
    assert.equal(tpl.validationBenchmark, null, templateId);
    assert.equal(tpl.fabricSpecs.massPerAreaGPerM2.value, null, templateId);
    assert.equal(tpl.fabricSpecs.massPerAreaGPerM2.status, 'unknown', templateId);
    assert.equal(tpl.fabricSpecs.saturationCapacityGPerM2.value, null, templateId);
    assert.equal(tpl.fabricSpecs.saturationCapacityGPerM2.status, 'unknown', templateId);
    assert.equal(tpl.fabricSpecs.garmentAreaM2.value, null, templateId);
    assert.equal(tpl.fabricSpecs.garmentAreaM2.status, 'unknown', templateId);
    layersSeen.add(tpl.layer);
    for (const z of tpl.coveredZones) zonesSeen.add(z);
  }

  assert.deepEqual([...layersSeen].sort(), ['base', 'mid', 'outer']);
  assert.ok(zonesSeen.has('chest') && zonesSeen.has('hipsThighs') && zonesSeen.has('lowerLegs'));
});

test('real mix-and-match outfits: blouse+skirt+cardigan -> remove cardigan -> swap skirt for jeans -> tights+dress+cardigan -> nightgown -> restart and read body_state', async (t) => {
  const demoDir = makeTempDir();
  const demoStatePath = join(demoDir, 'body-state.json');
  t.after(() => rmSync(demoDir, { recursive: true, force: true }));

  // Seed all 12 everyday garments (6 core + 6 feminine-leaning) into an isolated demo archive.
  const seeded = await seedStarterWardrobeArchive({
    statePath: demoStatePath,
    pack: 'all',
    now,
    silent: true,
  });
  assert.equal(seeded.addedInstanceIds.length, 12);
  assert.equal(seeded.totalGarments, 12);

  // Re-running pack='feminine' is idempotent (0 new items, preserves existing).
  const reseeded = await seedStarterWardrobeArchive({
    statePath: demoStatePath,
    pack: 'feminine',
    now: now + 60_000,
    silent: true,
  });
  assert.deepEqual(reseeded.addedInstanceIds, []);
  assert.equal(reseeded.keptExistingInstanceIds.length, 6);
  assert.equal(reseeded.totalGarments, 12);

  const savedSeed = JSON.parse(readFileSync(demoStatePath, 'utf8'));
  const body = await startBody(t, { seed: savedSeed });

  // Initially all 12 items are stored -> body_state must NOT list stored items or fabricate clothes!
  const beforeWear = await body.tools.body_state.execute({}, fakeExec({ callId: 'bs-0' }));
  assertMatchesBodyStateSchema(body.tools, beforeWear);
  assert.equal(Object.hasOwn(beforeWear, 'wearing'), false);
  assert.equal(beforeWear.summary.includes('穿着：'), false);

  // Outfit 1: blouse (base) + A-line skirt (mid) + knit cardigan (outer).
  // Put one stored item in laundry and one in drying to verify non-worn items are excluded from body_state.
  for (const act of [
    { id: 'wear-blouse', type: 'wardrobe', op: 'wear', instanceId: 'everyday-blouse' },
    { id: 'wear-skirt', type: 'wardrobe', op: 'wear', instanceId: 'everyday-aline-skirt' },
    { id: 'wear-cardigan', type: 'wardrobe', op: 'wear', instanceId: 'everyday-cardigan' },
    { id: 'move-hoodie-laundry', type: 'wardrobe', op: 'move', instanceId: 'starter-hoodie', location: 'laundry' },
    { id: 'wash-tee-drying', type: 'wardrobe', op: 'wash', instanceId: 'starter-cotton-tshirt', rinseWaterG: 15, dryingContext: 'indoor' },
  ]) {
    assert.equal(body.gateway.submitAction(act).statusCode, 202);
  }
  await body.gateway.tick();

  const outfit1State = await body.tools.body_state.execute({}, fakeExec({ callId: 'bs-1' }));
  assertMatchesBodyStateSchema(body.tools, outfit1State);
  assert.deepEqual(outfit1State.wearing, ['衬衫式女式上衣', 'A字半裙', '针织开衫']);
  assert.ok(outfit1State.summary.endsWith('\n穿着：衬衫式女式上衣、A字半裙、针织开衫'));
  // Must NOT list stored, laundry, or drying items, nor leak instanceId/materials/moisture into prompt!
  for (const forbidden of ['牛仔长裤', '连帽卫衣', '纯棉短袖T恤', '睡裙', 'everyday-blouse', 'cotton', 'hipsThighs']) {
    assert.equal(outfit1State.summary.includes(forbidden), false, `must not leak ${forbidden}`);
  }
  const promptCtx = formatBodyFeelingsContext(body.gateway.getState());
  assert.ok(promptCtx.includes('穿着：衬衫式女式上衣、A字半裙、针织开衫'));
  assert.equal(promptCtx.includes('连帽卫衣'), false);
  assert.equal(promptCtx.includes('牛仔长裤'), false);

  // Step 2: remove ONLY knit cardigan -> blouse & A-line skirt stay worn untouched.
  assert.equal(
    body.gateway.submitAction({ id: 'rm-cardigan', type: 'wardrobe', op: 'remove', instanceId: 'everyday-cardigan', targetLocation: 'stored' }).statusCode,
    202,
  );
  await body.gateway.tick();
  const afterRemoveCardigan = await body.tools.body_state.execute({}, fakeExec({ callId: 'bs-2' }));
  assertMatchesBodyStateSchema(body.tools, afterRemoveCardigan);
  assert.deepEqual(afterRemoveCardigan.wearing, ['衬衫式女式上衣', 'A字半裙']);
  assert.ok(afterRemoveCardigan.summary.endsWith('\n穿着：衬衫式女式上衣、A字半裙'));
  assert.equal(body.gateway.getState().parts.clothing.wardrobe['everyday-cardigan'].location, 'stored');

  // Step 3: replace ONLY A-line skirt with denim jeans (mix new feminine blouse + existing jeans by instanceId).
  assert.equal(
    body.gateway.submitAction({ id: 'rm-skirt', type: 'wardrobe', op: 'remove', instanceId: 'everyday-aline-skirt', targetLocation: 'stored' }).statusCode,
    202,
  );
  assert.equal(
    body.gateway.submitAction({ id: 'wear-jeans', type: 'wardrobe', op: 'wear', instanceId: 'starter-denim-jeans' }).statusCode,
    202,
  );
  await body.gateway.tick();
  const blouseAndJeans = await body.tools.body_state.execute({}, fakeExec({ callId: 'bs-3' }));
  assertMatchesBodyStateSchema(body.tools, blouseAndJeans);
  assert.deepEqual(blouseAndJeans.wearing, ['衬衫式女式上衣', '牛仔长裤']);
  assert.ok(blouseAndJeans.summary.endsWith('\n穿着：衬衫式女式上衣、牛仔长裤'));
  assert.equal(body.gateway.getState().parts.clothing.wardrobe['everyday-blouse'].location, 'worn');

  // Step 4: verify multi-layer overlap without mutual reset: tights (base) + one-piece dress (mid) + knit cardigan (outer).
  for (const act of [
    { id: 'rm-blouse', type: 'wardrobe', op: 'remove', instanceId: 'everyday-blouse', targetLocation: 'stored' },
    { id: 'rm-jeans', type: 'wardrobe', op: 'remove', instanceId: 'starter-denim-jeans', targetLocation: 'stored' },
    { id: 'wear-tights', type: 'wardrobe', op: 'wear', instanceId: 'everyday-tights' },
    { id: 'wear-dress', type: 'wardrobe', op: 'wear', instanceId: 'everyday-dress' },
    { id: 'wear-cardigan-2', type: 'wardrobe', op: 'wear', instanceId: 'everyday-cardigan' },
  ]) {
    assert.equal(body.gateway.submitAction(act).statusCode, 202);
  }
  await body.gateway.tick();

  const layeredState = await body.tools.body_state.execute({ focus: 'clothing' }, fakeExec({ callId: 'bs-4' }));
  assertMatchesBodyStateSchema(body.tools, layeredState);
  assert.deepEqual(layeredState.wearing, ['连裤袜', '连衣裙', '针织开衫']);
  assert.ok(layeredState.summary.endsWith('\n穿着：连裤袜、连衣裙、针织开衫'));
  const clothingNow = body.gateway.getState().parts.clothing;
  assert.deepEqual(clothingNow.wornLayerIds, [], 'uncalibrated items must not inject fake thermalLayerIds');
  const thermalIface = evaluateClothingThermalInterface({
    wornLayerIds: clothingNow.wornLayerIds,
    wardrobe: clothingNow.wardrobe,
    multipliersResolver: clothingMultipliers,
  });
  assert.deepEqual(thermalIface.byZone.hipsThighs.layersPresent, ['base', 'mid']);
  assert.deepEqual(thermalIface.byZone.chest.layersPresent, ['mid', 'outer']);
  assert.equal(thermalIface.activeWholeBodyMultipliers.dryExchangeMultiplier, 1);

  // Step 5: switch to nightgown -> stop Gateway -> restart from saved body-state.json -> body_state still reports nightgown!
  for (const act of [
    { id: 'rm-tights', type: 'wardrobe', op: 'remove', instanceId: 'everyday-tights', targetLocation: 'stored' },
    { id: 'rm-dress', type: 'wardrobe', op: 'remove', instanceId: 'everyday-dress', targetLocation: 'stored' },
    { id: 'rm-cardigan-2', type: 'wardrobe', op: 'remove', instanceId: 'everyday-cardigan', targetLocation: 'stored' },
    { id: 'wear-nightgown', type: 'wardrobe', op: 'wear', instanceId: 'everyday-nightgown' },
  ]) {
    assert.equal(body.gateway.submitAction(act).statusCode, 202);
  }
  await body.gateway.tick();

  const savedNight = JSON.parse(readFileSync(body.statePath, 'utf8'));
  await body.gateway.stop();
  const restarted = await startBody(t, { seed: savedNight });
  const afterRestart = await restarted.tools.body_state.execute({}, fakeExec({ callId: 'bs-5' }));
  assertMatchesBodyStateSchema(restarted.tools, afterRestart);
  assert.deepEqual(afterRestart.wearing, ['睡裙']);
  assert.ok(afterRestart.summary.endsWith('\n穿着：睡裙'));
});

test('style tags do not restrict who can wear any item (male manifest can freely wear skirt and cardigan)', async (t) => {
  const maleBody = await startBody(t, { manifestPath: maleManifest });
  for (const act of [
    { id: 'seed-f', type: 'wardrobe', op: 'seed_starter', pack: 'feminine' },
    { id: 'wear-m-skirt', type: 'wardrobe', op: 'wear', instanceId: 'everyday-aline-skirt' },
    { id: 'wear-m-cardigan', type: 'wardrobe', op: 'wear', instanceId: 'everyday-cardigan' },
  ]) {
    assert.equal(maleBody.gateway.submitAction(act).statusCode, 202);
  }
  await maleBody.gateway.tick();
  const state = await maleBody.tools.body_state.execute({}, fakeExec({ callId: 'male-check' }));
  assertMatchesBodyStateSchema(maleBody.tools, state);
  assert.deepEqual(state.wearing, ['A字半裙', '针织开衫']);
});

test('body_state deduplicates same-template instances and legacy wornLayerIds, keeps legacy saves unchanged, and omits wearing when empty', async (t) => {
  // Pure deduplication check: two worn cotton T-shirts + legacy 'tshirt' + legacy 'jacket'.
  const deduped = resolveCurrentlyWornDisplayNames({
    wornLayerIds: ['tshirt', 'jacket'],
    wardrobe: {
      'tee-1': { instanceId: 'tee-1', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
      'tee-2': { instanceId: 'tee-2', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
      'skirt-stored': { instanceId: 'skirt-stored', templateId: 'aline_skirt_uncalibrated', location: 'stored' },
    },
  });
  assert.deepEqual(deduped, ['纯棉短袖T恤', '外套']);

  // Legacy body with only wornLayerIds (empty wardrobe) reports legacy layer names cleanly without fabricating instances.
  const legacyBody = await startBody(t);
  legacyBody.gateway.submitAction({ id: 'leg-t', type: 'wear_layer', layerId: 'tshirt' });
  legacyBody.gateway.submitAction({ id: 'leg-j', type: 'wear_layer', layerId: 'jacket' });
  await legacyBody.gateway.tick();
  const legacyState = await legacyBody.tools.body_state.execute({}, fakeExec({ callId: 'leg-1' }));
  assertMatchesBodyStateSchema(legacyBody.tools, legacyState);
  assert.deepEqual(legacyState.wearing, ['短袖内层', '外套']);
  assert.ok(legacyState.summary.endsWith('\n穿着：短袖内层、外套'));
  assert.deepEqual(legacyBody.gateway.getState().parts.clothing.wardrobe, {});

  // Unrelated targeted focus (e.g. hunger) does NOT emit wearing key.
  const hungerOnly = await legacyBody.tools.body_state.execute({ focus: 'hunger' }, fakeExec({ callId: 'leg-2' }));
  assertMatchesBodyStateSchema(legacyBody.tools, hungerOnly);
  assert.equal(Object.hasOwn(hungerOnly, 'wearing'), false);

  // Old checkpoint without any wardrobe seed stays empty and never gets auto-injected!
  const oldSave = checkpoint({
    wallTimeMs: now,
    simulatedSeconds: 120,
    parts: { clothing: { wornLayerIds: [] } },
  });
  const oldBody = await startBody(t, { seed: oldSave });
  assert.deepEqual(oldBody.gateway.getState().parts.clothing.wardrobe, {});
  const oldState = await oldBody.tools.body_state.execute({}, fakeExec({ callId: 'old-1' }));
  assertMatchesBodyStateSchema(oldBody.tools, oldState);
  assert.equal(Object.hasOwn(oldState, 'wearing'), false);
  assert.equal(oldState.summary.includes('穿着：'), false);
});
