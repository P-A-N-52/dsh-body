import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { act, now, startFullBody } from '../test-support/wardrobe.mjs';
import { createBody } from '../gateway/creation.js';
import {
  garmentWaterZones,
  getGarmentTemplate,
  getWardrobeTemplatesCatalog,
  summarizeGarmentInstance,
} from '../lib/wardrobe.js';
import {
  WEAR_PART_VOCABULARY,
  wearConflicts,
  wornByZone,
  wornInZone,
} from '../lib/wardrobe-slots.js';
import { inspectWardrobeState } from '../lib/shower.js';
import { sweatConservationErrorG } from '../tools/verify-raccuglia-2018-clothing.mjs';
import { buildControlCreationSpec } from '../tools/verify-m6-insulin-response.mjs';
import { createRecordedWeatherSnapshot, toOutdoorWeatherAction } from '../lib/weather.js';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';

function wornIds(gateway) {
  return Object.values(gateway.getState().parts.clothing.wardrobe)
    .filter((item) => item.location === 'worn')
    .map((item) => item.instanceId)
    .sort();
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
  return {
    sweatAbsErrorG: sweat.absErrorG,
    rinseAbsErrorG: Math.abs(ledger.rinseAddedToGarmentG - (garmentRinseG + ledger.garmentRinseEvaporatedG + ledger.garmentRinseClearedG)),
    otherAbsErrorG: Math.abs(ledger.rainAddedToGarmentG - (garmentOtherG + ledger.garmentOtherEvaporatedG + ledger.garmentOtherClearedG)),
  };
}

const MAID_OUTFIT = [
  ['maid-dress-1', 'maid_dress_design', '女仆裙一'],
  ['apron-1', 'apron_design', '围裙一'],
  ['hairband-1', 'hairband_design', '发箍一'],
  ['bodystocking-1', 'bodystocking_footed_thin_design', '含足连体黑丝一'],
  ['shoes-1', 'shoes_design', '鞋一'],
];

async function addMaidOutfitInstances(gateway, prefix = '') {
  for (const [instanceId, templateId, label] of MAID_OUTFIT) {
    act(gateway, {
      id: `add-${prefix}${instanceId}`,
      type: 'wardrobe',
      op: 'add',
      instanceId,
      templateId,
      label,
      location: 'stored',
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Catalog validation: every template must declare category / wearSlots / warmth,
//    with valid parts x sublayers, unknown fabric specs for design items, and
//    accessory water zones distinct from the seven skin zones.
// ---------------------------------------------------------------------------
test('catalog declares category/wearSlots/warmth per template with exact slot assignments from the spec table', () => {
  const catalog = getWardrobeTemplatesCatalog();
  assert.equal(catalog.templates.length, 28);
  assert.ok(Array.isArray(catalog.vocabularies.wearParts));
  assert.ok(Array.isArray(catalog.vocabularies.accessoryZones));

  const expectedSlots = {
    // 三款短袖共用上身·薄上衣
    cotton_tshirt_raccuglia2018: [['upper', 'thin_top']],
    polyester_sport_shirt_raccuglia2018: [['upper', 'thin_top']],
    blend_tshirt_uncalibrated: [['upper', 'thin_top']],
    // 长袖、衬衫、防晒上衣为上身·主衣
    blend_long_sleeve_uncalibrated: [['upper', 'main']],
    blouse_shirt_uncalibrated: [['upper', 'main']],
    sun_shirt_design: [['upper', 'main']],
    // 卫衣、开衫为上身·中间保温，夹克为上身·外套
    hoodie_uncalibrated: [['upper', 'mid_insulation']],
    knit_cardigan_uncalibrated: [['upper', 'mid_insulation']],
    jacket_design: [['upper', 'outerwear']],
    // 牛仔裤、短裤、半裙为胯·主衣
    denim_jeans_uncalibrated: [['crotch', 'main']],
    athletic_shorts_uncalibrated: [['crotch', 'main']],
    aline_skirt_uncalibrated: [['crotch', 'main']],
    // 连衣裙、睡裙、女仆裙占上身·主衣与胯·主衣
    one_piece_dress_uncalibrated: [['upper', 'main'], ['crotch', 'main']],
    nightgown_uncalibrated: [['upper', 'main'], ['crotch', 'main']],
    maid_dress_design: [['upper', 'main'], ['crotch', 'main']],
    // 连裤袜系列：连裤袜与加绒款占胯/腿·打底与足·袜底，含足连体黑丝另占上身·打底
    tights_uncalibrated: [['crotch', 'base'], ['legs', 'base'], ['feet', 'sockliner']],
    tights_fleece_design: [['crotch', 'base'], ['legs', 'base'], ['feet', 'sockliner']],
    bodystocking_footed_thin_design: [['upper', 'base'], ['crotch', 'base'], ['legs', 'base'], ['feet', 'sockliner']],
    // 内衣与泳装
    underwear_top_design: [['upper', 'underwear']],
    underwear_bottom_design: [['crotch', 'underwear']],
    bikini_top_design: [['upper', 'swimwear']],
    bikini_bottom_design: [['crotch', 'swimwear']],
    swimsuit_sport_onepiece_design: [['upper', 'swimwear'], ['crotch', 'swimwear']],
    swimsuit_skirt_onepiece_design: [['upper', 'swimwear'], ['crotch', 'swimwear']],
    // 配件
    apron_design: [['waist', 'overlay']],
    hairband_design: [['head', 'hairwear']],
    short_socks_design: [['feet', 'sock_outer']],
    shoes_design: [['feet', 'shoes']],
  };

  for (const tpl of catalog.templates) {
    assert.ok(typeof tpl.category === 'string' && tpl.category.length > 0, `${tpl.templateId} category`);
    assert.ok(Array.isArray(tpl.wearSlots) && tpl.wearSlots.length > 0, `${tpl.templateId} wearSlots`);
    assert.ok(tpl.warmth && typeof tpl.warmth.level === 'string', `${tpl.templateId} warmth.level`);
    assert.equal(tpl.warmth.status, 'design', `${tpl.templateId} warmth must be marked design`);
    const actual = tpl.wearSlots.map((slot) => [slot.part, slot.layer]).sort();
    const expected = (expectedSlots[tpl.templateId] ?? []).slice().sort();
    assert.deepEqual(actual, expected, `${tpl.templateId} wearSlots`);
  }
  assert.equal(Object.keys(expectedSlots).length, catalog.templates.length, 'expectedSlots table must cover every template');

  // 词表：部位 × 细层组合合法；占用词表与七区皮肤分区严格分开。
  for (const [part, layers] of Object.entries(WEAR_PART_VOCABULARY)) {
    assert.ok(layers.length > 0, part);
  }
  const skinZones = catalog.vocabularies.zones;
  for (const acc of catalog.vocabularies.accessoryZones) {
    assert.equal(skinZones.includes(acc), false, `accessory zone ${acc} must not be a skin zone`);
  }

  // 新增设计的物性一律 unknown/null，不冒用样衣参数。
  for (const tpl of catalog.templates) {
    if (tpl.templateId.endsWith('_design')) {
      assert.equal(tpl.fabricSpecs.massPerAreaGPerM2.value, null, tpl.templateId);
      assert.equal(tpl.fabricSpecs.massPerAreaGPerM2.status, 'unknown', tpl.templateId);
      assert.equal(tpl.fabricSpecs.saturationCapacityGPerM2.value, null, tpl.templateId);
      assert.equal(tpl.validationBenchmark, null, tpl.templateId);
    }
  }

  // 覆盖与水位：含足连体黑丝覆盖躯干四区+臀大腿+小腿并独占足部水位；配件只有配件水位。
  const bodystocking = getGarmentTemplate('bodystocking_footed_thin_design');
  assert.deepEqual(
    [...bodystocking.coveredZones].sort(),
    ['abdomen', 'chest', 'hipsThighs', 'lowerBack', 'lowerLegs', 'upperBack'].sort(),
  );
  assert.deepEqual(bodystocking.accessoryZones, ['feet']);
  assert.deepEqual(
    [...garmentWaterZones(bodystocking)].sort(),
    ['abdomen', 'chest', 'feet', 'hipsThighs', 'lowerBack', 'lowerLegs', 'upperBack'].sort(),
  );

  const fleeceTights = getGarmentTemplate('tights_fleece_design');
  assert.equal(fleeceTights.warmth.level, 'fleece');
  assert.deepEqual(fleeceTights.accessoryZones, ['feet']);

  for (const accId of ['hairband_design', 'short_socks_design', 'shoes_design']) {
    const tpl = getGarmentTemplate(accId);
    assert.deepEqual(tpl.coveredZones, [], `${accId} head/feet accessory has no skin-zone coverage`);
    assert.ok(tpl.accessoryZones.length > 0, `${accId} declares accessory water positions`);
  }
  // 围裙是腰·罩饰，不是头足配件：照常覆盖腹/臀腿皮肤分区、走七区口径。
  const apron = getGarmentTemplate('apron_design');
  assert.deepEqual(apron.coveredZones, ['abdomen', 'hipsThighs']);
  assert.deepEqual(apron.accessoryZones, []);
  assert.deepEqual(getGarmentTemplate('shoes_design').accessoryZones, ['feet']);
  assert.deepEqual(getGarmentTemplate('hairband_design').accessoryZones, ['head']);
});

// ---------------------------------------------------------------------------
// 2. Occupancy rules through the real Gateway: rejection keeps instance stored
//    (or uncreated), idempotent rewear, same-slot conflicts across all three
//    entries, same-round swap, and order-independent final occupancy.
// ---------------------------------------------------------------------------
test('wear conflicts reject whole actions across wardrobe.wear / wear_layer / wardrobe.add(worn); rewear is idempotent', async (t) => {
  const { gateway } = await startFullBody(t);

  act(gateway, { id: 'add-suit', type: 'wardrobe', op: 'add', instanceId: 'suit-1', templateId: 'swimsuit_sport_onepiece_design', location: 'stored' });
  act(gateway, { id: 'add-bikini-bottom', type: 'wardrobe', op: 'add', instanceId: 'bikini-b-1', templateId: 'bikini_bottom_design', location: 'stored' });
  act(gateway, { id: 'wear-suit', type: 'wardrobe', op: 'wear', instanceId: 'suit-1' });
  // Conflicting attempts across all three entries, submitted in the SAME round as the valid wear.
  act(gateway, { id: 'wear-bb-conflict', type: 'wardrobe', op: 'wear', instanceId: 'bikini-b-1' });
  act(gateway, { id: 'add-worn-conflict', type: 'wardrobe', op: 'add', instanceId: 'skirt-suit-1', templateId: 'swimsuit_skirt_onepiece_design', location: 'worn' });
  await gateway.tick();

  let wardrobe = gateway.getState().parts.clothing.wardrobe;
  assert.equal(wardrobe['suit-1'].location, 'worn');
  assert.equal(wardrobe['bikini-b-1'].location, 'stored', 'conflicting wear must be rejected entirely');
  assert.equal(wardrobe['skirt-suit-1'], undefined, 'conflicting wardrobe.add(location:worn) must not create the instance');

  // wear_layer shares the same slot check.
  act(gateway, { id: 'wear-layer-conflict', type: 'wear_layer', instanceId: 'bikini-b-1' });
  await gateway.tick();
  wardrobe = gateway.getState().parts.clothing.wardrobe;
  assert.equal(wardrobe['bikini-b-1'].location, 'stored', 'wear_layer must honor the same occupancy check');

  // Bikini top does NOT conflict with a one-piece already occupying crotch·swimwear
  // because its upper·swimwear slot IS occupied by the suit as well — verify partial overlap blocks.
  act(gateway, { id: 'add-bikini-top', type: 'wardrobe', op: 'add', instanceId: 'bikini-t-1', templateId: 'bikini_top_design', location: 'stored' });
  act(gateway, { id: 'wear-bt-conflict', type: 'wardrobe', op: 'wear', instanceId: 'bikini-t-1' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['bikini-t-1'].location, 'stored', 'partial slot overlap blocks the whole garment');

  // Same round: remove the suit then the bikini bottom/top can be worn (分体混搭).
  act(gateway, { id: 'rm-suit', type: 'wardrobe', op: 'remove', instanceId: 'suit-1', targetLocation: 'stored' });
  act(gateway, { id: 'wear-bb-ok', type: 'wardrobe', op: 'wear', instanceId: 'bikini-b-1' });
  act(gateway, { id: 'wear-bt-ok', type: 'wear_layer', instanceId: 'bikini-t-1' });
  await gateway.tick();
  wardrobe = gateway.getState().parts.clothing.wardrobe;
  assert.equal(wardrobe['suit-1'].location, 'stored');
  assert.equal(wardrobe['bikini-b-1'].location, 'worn', 'same-round remove-then-wear must be legal');
  assert.equal(wardrobe['bikini-t-1'].location, 'worn');
  assert.equal(wardrobe['bikini-b-1'].cleanliness, 'worn_clean');

  // Rewearing the same instance is idempotent even though it "conflicts" with itself.
  act(gateway, { id: 'rewear-bb', type: 'wardrobe', op: 'wear', instanceId: 'bikini-b-1' });
  act(gateway, { id: 'rewear-bt', type: 'wear_layer', instanceId: 'bikini-t-1' });
  await gateway.tick();
  wardrobe = gateway.getState().parts.clothing.wardrobe;
  assert.equal(wardrobe['bikini-b-1'].location, 'worn');
  assert.equal(wardrobe['bikini-t-1'].location, 'worn');
});

test('three hosiery styles are mutually exclusive while each layers with skirt, jeans, outer socks and shoes', async (t) => {
  const { gateway } = await startFullBody(t);

  for (const [instanceId, templateId] of [
    ['bodystocking-x', 'bodystocking_footed_thin_design'],
    ['tights-x', 'tights_uncalibrated'],
    ['fleece-x', 'tights_fleece_design'],
    ['skirt-x', 'aline_skirt_uncalibrated'],
    ['socks-x', 'short_socks_design'],
    ['shoes-x', 'shoes_design'],
  ]) {
    act(gateway, { id: `add-${instanceId}`, type: 'wardrobe', op: 'add', instanceId, templateId, location: 'stored' });
  }

  act(gateway, { id: 'wear-bs', type: 'wardrobe', op: 'wear', instanceId: 'bodystocking-x' });
  await gateway.tick();
  for (const other of ['tights-x', 'fleece-x']) {
    act(gateway, { id: `wear-${other}`, type: 'wardrobe', op: 'wear', instanceId: other });
  }
  await gateway.tick();
  const wardrobeAfter = gateway.getState().parts.clothing.wardrobe;
  assert.equal(wardrobeAfter['tights-x'].location, 'stored', 'tights conflict with footed bodystocking');
  assert.equal(wardrobeAfter['fleece-x'].location, 'stored', 'fleece tights conflict with footed bodystocking');

  // Skirt + outer socks + shoes legally stack on top of the bodystocking.
  act(gateway, { id: 'wear-skirt', type: 'wardrobe', op: 'wear', instanceId: 'skirt-x' });
  act(gateway, { id: 'wear-socks', type: 'wardrobe', op: 'wear', instanceId: 'socks-x' });
  act(gateway, { id: 'wear-shoes', type: 'wardrobe', op: 'wear', instanceId: 'shoes-x' });
  await gateway.tick();
  assert.deepEqual(wornIds(gateway), ['bodystocking-x', 'shoes-x', 'skirt-x', 'socks-x'].sort());
});

test('maid dress stacks with apron, hairband, footed bodystocking and shoes simultaneously; reversed order converges to same occupancy', async (t) => {
  const forward = await startFullBody(t);
  const reversed = await startFullBody(t);

  await addMaidOutfitInstances(forward.gateway);
  await addMaidOutfitInstances(reversed.gateway);

  for (const [instanceId] of MAID_OUTFIT) {
    act(forward.gateway, { id: `fw-${instanceId}`, type: 'wardrobe', op: 'wear', instanceId });
  }
  for (const [instanceId] of [...MAID_OUTFIT].reverse()) {
    act(reversed.gateway, { id: `rv-${instanceId}`, type: 'wardrobe', op: 'wear', instanceId });
  }
  await forward.gateway.tick();
  await reversed.gateway.tick();

  const expectWorn = ['maid-dress-1', 'apron-1', 'hairband-1', 'bodystocking-1', 'shoes-1'];
  assert.deepEqual(wornIds(forward.gateway), [...expectWorn].sort());
  assert.deepEqual(wornIds(reversed.gateway), [...expectWorn].sort());

  // Final occupancy identical across both orders: the derived slot map matches exactly.
  const conflictsForward = wearConflicts(forward.gateway.getState().parts.clothing.wardrobe, 'apron_design');
  const conflictsReversed = wearConflicts(reversed.gateway.getState().parts.clothing.wardrobe, 'apron_design');
  assert.equal(conflictsForward.ok, false, 'apron slot is occupied by apron-1');
  assert.deepEqual(conflictsForward.blockers, conflictsReversed.blockers);

  // A second apron conflicts; a second hairband conflicts; jeans conflicts with the maid dress (crotch·main).
  act(forward.gateway, { id: 'add-apron-2', type: 'wardrobe', op: 'add', instanceId: 'apron-2', templateId: 'apron_design', location: 'stored' });
  act(forward.gateway, { id: 'add-hb-2', type: 'wardrobe', op: 'add', instanceId: 'hb-2', templateId: 'hairband_design', location: 'stored' });
  act(forward.gateway, { id: 'add-jeans', type: 'wardrobe', op: 'add', instanceId: 'jeans-1', templateId: 'denim_jeans_uncalibrated', location: 'stored' });
  act(forward.gateway, { id: 'add-shorts', type: 'wardrobe', op: 'add', instanceId: 'shorts-1', templateId: 'athletic_shorts_uncalibrated', location: 'stored' });
  await forward.gateway.tick();
  for (const [id, instanceId] of [['w-apron-2', 'apron-2'], ['w-hb-2', 'hb-2'], ['w-jeans', 'jeans-1'], ['w-shorts', 'shorts-1']]) {
    act(forward.gateway, { id, type: 'wardrobe', op: 'wear', instanceId });
  }
  await forward.gateway.tick();
  const wardrobe = forward.gateway.getState().parts.clothing.wardrobe;
  assert.equal(wardrobe['apron-2'].location, 'stored');
  assert.equal(wardrobe['hb-2'].location, 'stored');
  assert.equal(wardrobe['jeans-1'].location, 'stored', 'jeans share crotch·main with the maid dress');
  assert.equal(wardrobe['shorts-1'].location, 'stored');

  // 改搭长裤：脱掉女仆裙（保留围裙等）即可穿牛仔裤。
  act(forward.gateway, { id: 'rm-maid', type: 'wardrobe', op: 'remove', instanceId: 'maid-dress-1', targetLocation: 'stored' });
  act(forward.gateway, { id: 'w-jeans-2', type: 'wardrobe', op: 'wear', instanceId: 'jeans-1' });
  await forward.gateway.tick();
  const after = forward.gateway.getState().parts.clothing.wardrobe;
  assert.equal(after['jeans-1'].location, 'worn', 'after removing the dress the jeans slot is free');
  assert.equal(after['apron-1'].location, 'worn', 'apron stays worn independently');
  assert.deepEqual(wornIds(forward.gateway), ['apron-1', 'hairband-1', 'bodystocking-1', 'shoes-1', 'jeans-1'].sort());
});

// ---------------------------------------------------------------------------
// 3. wornInZone exposure-order API + wearConflicts blocking details.
// ---------------------------------------------------------------------------
test('wornInZone lists worn instances inner-to-outer per zone and wearConflicts reports localized blocking details', async (t) => {
  const { gateway } = await startFullBody(t);

  for (const [instanceId, templateId] of [
    ['tights-z', 'tights_uncalibrated'],
    ['jeans-z', 'denim_jeans_uncalibrated'],
    ['tee-z', 'cotton_tshirt_raccuglia2018'],
    ['hoodie-z', 'hoodie_uncalibrated'],
    ['suit-z', 'swimsuit_sport_onepiece_design'],
    ['bb-z', 'bikini_bottom_design'],
  ]) {
    act(gateway, { id: `add-${instanceId}`, type: 'wardrobe', op: 'add', instanceId, templateId, location: 'stored' });
  }
  // 允许后穿内层：先穿牛仔裤再穿连裤袜，胯部从内到外仍是连裤袜在前。
  act(gateway, { id: 'w-jeans-z', type: 'wardrobe', op: 'wear', instanceId: 'jeans-z' });
  act(gateway, { id: 'w-tights-z', type: 'wardrobe', op: 'wear', instanceId: 'tights-z' });
  act(gateway, { id: 'w-hoodie-z', type: 'wardrobe', op: 'wear', instanceId: 'hoodie-z' });
  act(gateway, { id: 'w-tee-z', type: 'wardrobe', op: 'wear', instanceId: 'tee-z' });
  await gateway.tick();

  const wardrobe = gateway.getState().parts.clothing.wardrobe;
  assert.deepEqual(wornIds(gateway), ['hoodie-z', 'jeans-z', 'tee-z', 'tights-z'].sort());

  const stacks = wornByZone(wardrobe);
  assert.equal(Object.keys(stacks).length, 9);
  for (const [zone, stack] of Object.entries(stacks)) assert.deepEqual(stack, wornInZone(wardrobe, zone));
  const hipStack = stacks.hipsThighs.map((entry) => entry.instanceId);
  assert.deepEqual(hipStack, ['tights-z', 'jeans-z'], 'inner base hosiery before main jeans regardless of wear order');
  const chestStack = wornInZone(wardrobe, 'chest').map((entry) => entry.instanceId);
  assert.deepEqual(chestStack, ['tee-z', 'hoodie-z'], 'thin top before mid insulation');
  assert.deepEqual(wornInZone(wardrobe, 'lowerLegs').map((entry) => entry.instanceId), ['tights-z', 'jeans-z']);
  assert.deepEqual(wornInZone(wardrobe, 'upperBack').map((entry) => entry.instanceId), ['tee-z', 'hoodie-z']);
  assert.deepEqual(wornInZone(wardrobe, 'abdomen').map((entry) => entry.instanceId), ['tee-z', 'hoodie-z']);
  assert.equal(wornInZone(wardrobe, 'shouldersArms').length, 2);
  for (const entry of wornInZone(wardrobe, 'hipsThighs')) {
    assert.ok(typeof entry.templateId === 'string');
    assert.ok(typeof entry.name === 'string');
    assert.ok(Array.isArray(entry.wearSlots));
  }
  assert.deepEqual(wornInZone(wardrobe, 'not-a-zone'), [], 'unknown zones yield an empty stack');

  // wearConflicts against current occupancy: a one-piece swimsuit is blocked by jeans on crotch·main?
  // No — swimsuit uses crotch·swimwear; verify the real conflict pair: bikini bottom vs one-piece suit.
  act(gateway, { id: 'w-suit-z', type: 'wardrobe', op: 'wear', instanceId: 'suit-z' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['suit-z'].location, 'worn', 'swimwear slots are free so far');

  const wardrobeNow = gateway.getState().parts.clothing.wardrobe;
  const conflicts = wearConflicts(wardrobeNow, 'bikini_bottom_design');
  assert.equal(conflicts.ok, false);
  assert.equal(conflicts.blockers.length, 1);
  assert.equal(conflicts.blockers[0].instanceId, 'suit-z');
  assert.ok(conflicts.blockers[0].name.length > 0);
  assert.deepEqual(conflicts.blockers[0].slots, [{ part: 'crotch', layer: 'swimwear' }]);
  assert.match(conflicts.blockers[0].message, /占用了/);
  assert.match(conflicts.blockers[0].message, /泳装位/);

  // A second identical one-piece reports both shared slots in order.
  const dupSuit = wearConflicts(wardrobeNow, 'swimsuit_skirt_onepiece_design');
  assert.deepEqual(dupSuit.blockers[0].slots, [
    { part: 'upper', layer: 'swimwear' },
    { part: 'crotch', layer: 'swimwear' },
  ]);

  // Bikini top conflicts with the suit on upper·swimwear only.
  const topConflicts = wearConflicts(wardrobeNow, 'bikini_top_design');
  assert.equal(topConflicts.ok, false);
  assert.equal(topConflicts.blockers[0].instanceId, 'suit-z');
  assert.deepEqual(topConflicts.blockers[0].slots, [{ part: 'upper', layer: 'swimwear' }]);

  // Free templates report ok with empty blockers.
  const freeCheck = wearConflicts(wardrobeNow, 'underwear_top_design');
  assert.equal(freeCheck.ok, true);
  assert.deepEqual(freeCheck.blockers, []);
  assert.equal(freeCheck.templateFound, true);

  // exceptInstanceId excludes the instance itself (idempotent rewear check).
  const selfCheck = wearConflicts(wardrobeNow, 'swimsuit_sport_onepiece_design', 'suit-z');
  assert.equal(selfCheck.ok, true, 'excluding itself, the suit has no conflict');

  // Unknown template -> no conflict but flagged absent.
  const unknown = wearConflicts(wardrobeNow, 'not_a_template');
  assert.equal(unknown.templateFound, false);
});

// ---------------------------------------------------------------------------
// 4. Accessory water accounting: head/feet positions distinct from the seven
//    skin zones; wash/hang/dry/rain conservation; sweat never enters accessories.
// ---------------------------------------------------------------------------
test('accessory water positions carry wash/rain water with exact conservation and zero sweat transfer', async (t) => {
  const { gateway } = await startFullBody(t);

  const dryingConfig = {
    dryingRatesGPerMin: {
      status: 'design',
      indoor: { shoes_design: 4 },
    },
    outdoorRainCatchGPerMmPerMin: { status: 'design', rateGPerMmPerMin: 0.5 },
  };

  act(gateway, { id: 'env-in', type: 'set_environment', op: 'set_indoor', airTemperatureC: 24, relativeHumidityPct: 45 });
  act(gateway, toOutdoorWeatherAction(createRecordedWeatherSnapshot({
    temperature2mC: 11,
    relativeHumidity2mPct: 95,
    windSpeed10mMs: 8,
    precipitationMm: 2,
    source: 'recorded_snapshot',
  }), { id: 'wx-rain' }));
  for (const [instanceId, templateId] of [
    ['shoes-w', 'shoes_design'],
    ['hairband-w', 'hairband_design'],
    ['socks-w', 'short_socks_design'],
  ]) {
    act(gateway, { id: `add-${instanceId}`, type: 'wardrobe', op: 'add', instanceId, templateId, location: 'stored' });
  }
  act(gateway, { id: 'cfg-w', type: 'wardrobe', op: 'configure_moisture', config: dryingConfig });

  // Newly added shoes have exactly one water position: the accessory feet bucket (no skin zones).
  act(gateway, { id: 'wash-shoes', type: 'wardrobe', op: 'wash', instanceId: 'shoes-w', rinseWaterG: 10, dryingContext: 'indoor' });
  act(gateway, { id: 'wash-hb', type: 'wardrobe', op: 'wash', instanceId: 'hairband-w', rinseWaterG: 4 });
  await gateway.tick();

  let clothing = gateway.getState().parts.clothing;
  const shoes = clothing.wardrobe['shoes-w'];
  assert.deepEqual(Object.keys(shoes.zoneWaterG), ['feet'], 'shoes carry only the accessory feet water position');
  assert.ok(Math.abs(summarizeGarmentInstance(shoes).totalRinseG - 10) < 1e-9);
  const hb = clothing.wardrobe['hairband-w'];
  assert.deepEqual(Object.keys(hb.zoneWaterG), ['head']);
  assert.ok(Math.abs(summarizeGarmentInstance(hb).totalRinseG - 4) < 1e-9);
  assert.equal(hb.location, 'drying');

  // Shoes on indoor drying lose 4 g/min by explicit design rate.
  await gateway.tick();
  clothing = gateway.getState().parts.clothing;
  assert.ok(Math.abs(summarizeGarmentInstance(clothing.wardrobe['shoes-w']).totalRinseG - 6) < 1e-9, 'indoor design rate applies to accessory water');
  assert.equal(clothing.wardrobe['shoes-w'].dryingRateStatus, 'explicit_design_rate');

  // Hang shoes outdoor exposed: rain lands in the feet accessory bucket as otherG (2 mm * 0.5 = 1 g/tick).
  act(gateway, { id: 'hang-shoes-rain', type: 'wardrobe', op: 'hang', instanceId: 'shoes-w', dryingContext: 'outdoor_exposed' });
  await gateway.tick(); // hang settles
  await gateway.tick(); // first exposed rainy tick: +1 g otherG
  clothing = gateway.getState().parts.clothing;
  const shoesRain = summarizeGarmentInstance(clothing.wardrobe['shoes-w']);
  assert.ok(Math.abs(shoesRain.totalOtherG - 1) < 1e-9, `rain should add 1 g to accessory bucket, got ${shoesRain.totalOtherG}`);
  assert.equal(shoesRain.totalSweatG, 0);

  // Wear socks+shoes and exercise with a sweat transfer config: skin zones receive sweat,
  // accessory positions never do (they are not part of the seven skin zones).
  const sweatConfig = {
    coveredBodyAreaFraction: 0.6,
    zoneWeights: { chest: 1 },
    zoneAreaM2: { chest: 0.1 },
    skinEvaporationFraction: 0,
    skinToGarmentTransferFraction: { cotton_tshirt_raccuglia2018: 0.5 },
  };
  act(gateway, { id: 'add-tee-w', type: 'wardrobe', op: 'add', instanceId: 'tee-w', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
  act(gateway, { id: 'move-shoes-stored', type: 'wardrobe', op: 'move', instanceId: 'shoes-w', location: 'stored' });
  await gateway.tick();
  act(gateway, { id: 'wear-tee-w', type: 'wardrobe', op: 'wear', instanceId: 'tee-w' });
  act(gateway, { id: 'wear-socks-w', type: 'wardrobe', op: 'wear', instanceId: 'socks-w' });
  act(gateway, { id: 'wear-shoes-w', type: 'wardrobe', op: 'wear', instanceId: 'shoes-w' });
  act(gateway, { id: 'cfg-sweat', type: 'wardrobe', op: 'configure_moisture', config: sweatConfig });
  act(gateway, { id: 'ex-w', type: 'exercise', intensity: 0.7, durationMin: 10 });
  for (let i = 0; i < 12; i += 1) await gateway.tick();

  clothing = gateway.getState().parts.clothing;
  assert.ok(clothing.moistureLedger.sweatInG > 0);
  const socksSummary = summarizeGarmentInstance(clothing.wardrobe['socks-w']);
  assert.equal(socksSummary.totalSweatG, 0, 'accessory positions never receive skin sweat transfer');
  assert.deepEqual(Object.keys(clothing.wardrobe['socks-w'].zoneWaterG), ['feet']);
  const cons = fullWaterConservation(clothing);
  assert.ok(cons.sweatAbsErrorG < 1e-9, `sweat conservation ${cons.sweatAbsErrorG}`);
  assert.ok(cons.rinseAbsErrorG < 1e-9, `rinse conservation ${cons.rinseAbsErrorG}`);
  assert.ok(cons.otherAbsErrorG < 1e-9, `rain/other conservation ${cons.otherAbsErrorG}`);
});

test('mid-run restart preserves accessory water and worn combinations bit-for-bit', async (t) => {
  const continuous = await startFullBody(t);
  const splitFirst = await startFullBody(t);

  const actions = [
    { id: 'env-a', type: 'set_environment', airTemperatureC: 27.2, relativeHumidityPct: 49.7 },
    { id: 'add-shoes-r', type: 'wardrobe', op: 'add', instanceId: 'shoes-r', templateId: 'shoes_design', location: 'stored' },
    { id: 'add-bs-r', type: 'wardrobe', op: 'add', instanceId: 'bs-r', templateId: 'bodystocking_footed_thin_design', location: 'stored' },
    { id: 'wash-shoes-r', type: 'wardrobe', op: 'wash', instanceId: 'shoes-r', rinseWaterG: 12, dryingContext: 'indoor' },
    {
      id: 'cfg-r',
      type: 'wardrobe',
      op: 'configure_moisture',
      config: {
        coveredBodyAreaFraction: 0.6,
        zoneWeights: { chest: 1, upperBack: 1 },
        zoneAreaM2: { chest: 0.1, upperBack: 0.1 },
        skinEvaporationFraction: 0,
        skinToGarmentTransferFraction: { bodystocking_footed_thin_design: 0.5 },
        dryingRatesGPerMin: { status: 'design', indoor: { shoes_design: 1 } },
      },
    },
    { id: 'wear-bs-r', type: 'wardrobe', op: 'wear', instanceId: 'bs-r' },
    { id: 'ex-r', type: 'exercise', intensity: 0.7, durationMin: 10 },
  ];
  for (const action of actions) {
    continuous.gateway.submitAction(action);
    splitFirst.gateway.submitAction(action);
  }
  for (let i = 0; i < 10; i += 1) await continuous.gateway.tick();
  for (let i = 0; i < 4; i += 1) await splitFirst.gateway.tick();

  const savedFile = JSON.parse(readFileSync(splitFirst.statePath, 'utf8'));
  await splitFirst.gateway.stop();
  const splitSecond = await startFullBody(t, { seed: savedFile });
  for (let i = 0; i < 6; i += 1) await splitSecond.gateway.tick();

  assert.deepEqual(splitSecond.gateway.getState().parts.clothing, continuous.gateway.getState().parts.clothing);
  const clothing = splitSecond.gateway.getState().parts.clothing;
  assert.deepEqual(Object.keys(clothing.wardrobe['bs-r'].zoneWaterG).sort(), garmentWaterZones(getGarmentTemplate('bodystocking_footed_thin_design')).sort());
  // 连体黑丝未定标：皮肤汗液留在皮肤侧、衣物不虚构容量；足部配件桶恒无汗。
  assert.equal(summarizeGarmentInstance(clothing.wardrobe['bs-r']).totalSweatG, 0);
  assert.equal(clothing.wardrobe['bs-r'].zoneWaterG.feet.sweatG, 0, 'accessory feet bucket never receives skin sweat');
  assert.ok(clothing.moistureLedger.sweatInG > 0);
  const cons = fullWaterConservation(clothing);
  assert.ok(cons.sweatAbsErrorG < 1e-9);
  assert.ok(cons.rinseAbsErrorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 5. Inner-to-outer sweat transfer ordering: with an uncalibrated outer layer,
//    the calibrated inner tee absorbs exactly as much as when worn alone —
//    proving the transfer loop consumes innermost-first per wornInZone order.
// ---------------------------------------------------------------------------
test('sweat transfer consumes covering garments innermost-first per wornInZone order', async (t) => {
  // 固定产汗输入：本用例隔离传递顺序，排除卫衣热阻导致的产汗差异。
  const seed = { ...checkpoint({ wallTimeMs: now }), parameters: { 'thermoregulation.garmentResistance.hoodie_uncalibrated': 0 } };
  const solo = await startFullBody(t, { seed });
  const layered = await startFullBody(t, { seed });

  const transferConfig = {
    coveredBodyAreaFraction: 0.6,
    zoneWeights: { chest: 1 },
    zoneAreaM2: { chest: 0.1 },
    skinEvaporationFraction: 0,
    skinToGarmentTransferFraction: 0.9,
  };
  async function setup(gateway, extraHoodie) {
    act(gateway, { id: `env-${extraHoodie}`, type: 'set_environment', airTemperatureC: 30, relativeHumidityPct: 50 });
    act(gateway, { id: `add-tee-${extraHoodie}`, type: 'wardrobe', op: 'add', instanceId: 'tee-x', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
    act(gateway, { id: `wear-tee-${extraHoodie}`, type: 'wardrobe', op: 'wear', instanceId: 'tee-x' });
    if (extraHoodie) {
      act(gateway, { id: 'add-hoodie-x', type: 'wardrobe', op: 'add', instanceId: 'hoodie-x', templateId: 'hoodie_uncalibrated', location: 'stored' });
      act(gateway, { id: 'wear-hoodie-x', type: 'wardrobe', op: 'wear', instanceId: 'hoodie-x' });
    }
    act(gateway, { id: `cfg-${extraHoodie}`, type: 'wardrobe', op: 'configure_moisture', config: transferConfig });
    act(gateway, { id: `ex-${extraHoodie}`, type: 'exercise', intensity: 0.7, durationMin: 10 });
    for (let i = 0; i < 12; i += 1) await gateway.tick();
  }
  await setup(solo.gateway, false);
  await setup(layered.gateway, true);

  const soloTee = summarizeGarmentInstance(solo.gateway.getState().parts.clothing.wardrobe['tee-x']);
  const layeredTee = summarizeGarmentInstance(layered.gateway.getState().parts.clothing.wardrobe['tee-x']);
  const layeredHoodie = summarizeGarmentInstance(layered.gateway.getState().parts.clothing.wardrobe['hoodie-x']);
  assert.ok(soloTee.totalSweatG > 1, 'calibrated inner tee absorbs sweat');
  assert.equal(
    layeredTee.totalSweatG,
    soloTee.totalSweatG,
    'innermost tee absorbs first and identically regardless of an uncalibrated outer layer',
  );
  assert.equal(layeredHoodie.totalSweatG, 0, 'uncalibrated outer hoodie never fabricates capacity');

  // The transfer order is the wornInZone order: inner thin_top before outer mid_insulation.
  const chestOrder = wornInZone(layered.gateway.getState().parts.clothing.wardrobe, 'chest').map((entry) => entry.instanceId);
  assert.deepEqual(chestOrder, ['tee-x', 'hoodie-x']);
  assert.ok(sweatConservationErrorG(layered.gateway.getState().parts.clothing).absErrorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 6. inspect helper: per-item slots + localized blocking info, catalog mode
//    previewing blocking for candidate templates.
// ---------------------------------------------------------------------------
test('inspectWardrobeState exposes wear slots and blocking info per item and in catalog mode', async (t) => {
  const { gateway } = await startFullBody(t);

  await addMaidOutfitInstances(gateway);
  for (const [instanceId] of MAID_OUTFIT) {
    act(gateway, { id: `iw-${instanceId}`, type: 'wardrobe', op: 'wear', instanceId });
  }
  act(gateway, { id: 'add-suit-i', type: 'wardrobe', op: 'add', instanceId: 'suit-i', templateId: 'swimsuit_sport_onepiece_design', location: 'stored' });
  act(gateway, { id: 'add-bb-i', type: 'wardrobe', op: 'add', instanceId: 'bb-i', templateId: 'bikini_bottom_design', location: 'stored' });
  act(gateway, { id: 'w-suit-i', type: 'wardrobe', op: 'wear', instanceId: 'suit-i' });
  await gateway.tick();

  const clothing = gateway.getState().parts.clothing;
  const inspected = inspectWardrobeState(clothing);
  assert.equal(inspected.status, 'inspected');
  assert.equal(inspected.domain, 'wardrobe');
  assert.equal(Object.hasOwn(inspected, 'catalog'), false, 'catalog is opt-in');

  const itemsById = Object.fromEntries(inspected.items.map((item) => [item.instanceId, item]));
  assert.ok(itemsById['bb-i'], 'bikini bottom appears in items');
  assert.deepEqual(itemsById['bb-i'].wearSlots, [{ part: 'crotch', layer: 'swimwear' }]);
  assert.equal(itemsById['bb-i'].blockedBy.length, 1);
  assert.equal(itemsById['bb-i'].blockedBy[0].instanceId, 'suit-i');
  assert.match(itemsById['bb-i'].blockedBy[0].message, /占用了/);
  assert.match(itemsById['bb-i'].blockedBy[0].message, /泳装位/);
  assert.deepEqual(itemsById['bb-i'].blockedBy[0].slots, [{ part: 'crotch', layer: 'swimwear' }]);

  // The worn suit itself reports no blockers.
  assert.deepEqual(itemsById['suit-i'].blockedBy, []);
  assert.deepEqual(itemsById['suit-i'].wearSlots, [
    { part: 'upper', layer: 'swimwear' },
    { part: 'crotch', layer: 'swimwear' },
  ]);
  // A worn legal item never reports blockers.
  assert.deepEqual(itemsById['maid-dress-1'].blockedBy, []);

  // Zone stacks expose inner-to-outer order per skin zone and accessory positions.
  assert.ok(Array.isArray(inspected.wornByZone.chest));
  assert.deepEqual(inspected.wornByZone.head, ['hairband-1']);
  assert.deepEqual(inspected.wornByZone.feet, ['bodystocking-1', 'shoes-1'], 'footed bodystocking before shoes');

  // Catalog mode: every template listed with wearSlots, category, warmth and a blocking preview.
  const withCatalog = inspectWardrobeState(clothing, { includeCatalog: true });
  assert.ok(Array.isArray(withCatalog.catalog.templates));
  assert.equal(withCatalog.catalog.templates.length, 28);
  const catalogEntry = withCatalog.catalog.templates.find((tpl) => tpl.templateId === 'swimsuit_skirt_onepiece_design');
  assert.ok(catalogEntry);
  assert.equal(catalogEntry.category.length > 0, true);
  assert.ok(catalogEntry.warmth && typeof catalogEntry.warmth.level === 'string');
  assert.equal(catalogEntry.wearableNow, false, 'one-piece swimsuit conflicts with the worn sport suit');
  assert.equal(catalogEntry.blockedBy[0].instanceId, 'suit-i');
  assert.match(catalogEntry.blockedBy[0].message, /占用了/);
  const freeEntry = withCatalog.catalog.templates.find((tpl) => tpl.templateId === 'underwear_top_design');
  assert.equal(freeEntry.wearableNow, true, 'free slots preview as wearable');
  assert.deepEqual(freeEntry.blockedBy, []);

  // Legacy second-argument summarizeWardrobe callable still works.
  const legacyShape = inspectWardrobeState(clothing, (wardrobe) => Object.keys(wardrobe ?? {}));
  assert.ok(Array.isArray(legacyShape.items));
});

// ---------------------------------------------------------------------------
// 7. Old archives: v2 checkpoint with missing clothing keys boots; v3 archive
//    boots with legacy conflicting combination restored as-is; new conflicting
//    wear is rejected while piece-by-piece removal stays legal.
// ---------------------------------------------------------------------------
test('old v2/v3 archives boot with missing clothing keys and legacy conflicting combinations restore as-is', async (t) => {
  // v2 legacy checkpoint: clothing part only carries wornLayerIds (no wardrobe/skinSurface/ledger at all).
  const oldV2 = checkpoint({
    wallTimeMs: now,
    simulatedSeconds: 120,
    parts: { clothing: { wornLayerIds: ['tshirt'] } },
  });
  const bodyV2 = await startFullBody(t, { seed: oldV2 });
  await bodyV2.gateway.tick();
  const clothingV2 = bodyV2.gateway.getState().parts.clothing;
  assert.deepEqual(clothingV2.wornLayerIds, ['tshirt']);
  assert.deepEqual(clothingV2.wardrobe, {});
  assert.ok(clothingV2.moistureLedger);
  assert.ok(clothingV2.shower);

  // v3 archive created through the real creation entry, then surgically regressed:
  // strip moisture bookkeeping keys and drop newer zoneWaterG positions to mimic an older save.
  const createDir = makeTempDir();
  t.after(() => rmSync(createDir, { recursive: true, force: true }));
  const creationPath = join(createDir, 'body-create.json');
  const v3StatePath = join(createDir, 'v3-body-state.json');
  writeFileSync(creationPath, JSON.stringify(buildControlCreationSpec(createDir)));
  const created = await createBody({ creationPath, statePath: v3StatePath, now: () => now });
  assert.ok(created.moduleIds.includes('clothing'));

  const v3raw = JSON.parse(readFileSync(v3StatePath, 'utf8'));
  assert.equal(v3raw.schemaVersion, 3, 'creation writes v3 archives');
  const thermalFile = Object.values(v3raw.bodyDefinition.parameterFiles).find(file => 'thermoregulation.setpointC' in file);
  assert.ok(thermalFile['thermoregulation.garmentResistance.tights_uncalibrated'] > 0);
  for (const key of Object.keys(thermalFile)) {
    if (/^thermoregulation\.(garmentResistance|zone)\./.test(key)) delete thermalFile[key];
  }
  // Inject a legacy conflicting combination that predates slot enforcement:
  // cotton tee (upper·thin_top) worn together with blend long-sleeve (upper·main) is legal,
  // but two thin tops are not — emulate tee + blend tee both worn, plus a tights instance
  // whose zoneWaterG lacks the accessory feet bucket entirely.
  v3raw.snapshot.parts.clothing = {
    wornLayerIds: ['tshirt'],
    wardrobe: {
      'legacy-tee': {
        instanceId: 'legacy-tee',
        templateId: 'cotton_tshirt_raccuglia2018',
        label: '旧短袖',
        location: 'worn',
        cleanliness: 'worn_clean',
        dryingContext: null,
        dryingRateStatus: 'not_drying',
        wetDurationMin: 0,
        sweatyWetDurationMin: 0,
        rinseWetDurationMin: 0,
        zoneWaterG: {
          chest: { sweatG: 3, rinseG: 0, otherG: 0 },
        },
        odor: null,
      },
      'legacy-blend-tee': {
        instanceId: 'legacy-blend-tee',
        templateId: 'blend_tshirt_uncalibrated',
        label: '旧混纺短袖',
        location: 'worn',
        cleanliness: 'worn_clean',
        dryingContext: null,
        dryingRateStatus: 'not_drying',
        wetDurationMin: 0,
        sweatyWetDurationMin: 0,
        rinseWetDurationMin: 0,
        zoneWaterG: {},
        odor: null,
      },
      'legacy-tights': {
        instanceId: 'legacy-tights',
        templateId: 'tights_uncalibrated',
        label: '旧连裤袜',
        location: 'worn',
        cleanliness: 'worn_clean',
        dryingContext: null,
        dryingRateStatus: 'not_drying',
        wetDurationMin: 0,
        sweatyWetDurationMin: 0,
        rinseWetDurationMin: 0,
        zoneWaterG: {
          hipsThighs: { sweatG: 0, rinseG: 2, otherG: 0 },
        },
        odor: null,
      },
    },
    // 缺键：没有 skinSurface / moistureLedger / moistureConfig / shower。
  };
  writeFileSync(v3StatePath, JSON.stringify(v3raw));

  const bodyV3 = await startFullBody(t, { seed: v3raw });
  await bodyV3.gateway.tick();
  const { clothing: clothingV3, thermoregulation } = bodyV3.gateway.getState().parts;
  assert.ok(Number.isFinite(thermoregulation.regionalThermal.abdomen.coldMm));
  const audit = thermoregulation.heatBalance.garmentThermal;
  assert.ok(Math.abs(audit.sumResistanceM2KW - 0.04) < 1e-12);
  assert.deepEqual(audit.unknownInstanceIds, []);

  // Conflicting legacy combination restored as-is: both thin tops still worn.
  assert.equal(clothingV3.wardrobe['legacy-tee'].location, 'worn');
  assert.equal(clothingV3.wardrobe['legacy-blend-tee'].location, 'worn');
  // Missing keys backfilled by clone/normalize.
  assert.ok(clothingV3.skinSurface);
  assert.ok(clothingV3.moistureLedger);
  assert.ok(clothingV3.shower);
  // Retained sweat survives; template-covered zones are rebuilt without losing the chest sweat.
  assert.equal(clothingV3.wardrobe['legacy-tee'].zoneWaterG.chest.sweatG, 3);
  assert.ok(clothingV3.wardrobe['legacy-tee'].zoneWaterG.upperBack, 'covered zones rebuilt');
  // Tights now carry the accessory feet bucket, backfilled to zero while hipsThighs rinseG is preserved.
  assert.equal(clothingV3.wardrobe['legacy-tights'].zoneWaterG.hipsThighs.rinseG, 2);
  assert.deepEqual(clothingV3.wardrobe['legacy-tights'].zoneWaterG.feet, { sweatG: 0, rinseG: 0, otherG: 0 });

  // New conflicting wear is rejected against the legacy occupancy…
  act(bodyV3.gateway, { id: 'add-poly-tee', type: 'wardrobe', op: 'add', instanceId: 'poly-tee-v3', templateId: 'polyester_sport_shirt_raccuglia2018', location: 'stored' });
  act(bodyV3.gateway, { id: 'wear-poly-conflict', type: 'wardrobe', op: 'wear', instanceId: 'poly-tee-v3' });
  await bodyV3.gateway.tick();
  assert.equal(bodyV3.gateway.getState().parts.clothing.wardrobe['poly-tee-v3'].location, 'stored', 'new wear must respect current occupancy even for legacy conflicts');

  // …while piece-by-piece removal of the legacy conflicting items stays legal.
  act(bodyV3.gateway, { id: 'rm-legacy-blend', type: 'wardrobe', op: 'remove', instanceId: 'legacy-blend-tee', targetLocation: 'stored' });
  act(bodyV3.gateway, { id: 'wear-poly-after-rm', type: 'wardrobe', op: 'wear', instanceId: 'poly-tee-v3' });
  await bodyV3.gateway.tick();
  const afterRemoval = bodyV3.gateway.getState().parts.clothing.wardrobe;
  assert.equal(afterRemoval['legacy-blend-tee'].location, 'stored');
  assert.equal(afterRemoval['poly-tee-v3'].location, 'stored', 'still blocked by legacy-tee');
  act(bodyV3.gateway, { id: 'rm-legacy-tee', type: 'wardrobe', op: 'remove', instanceId: 'legacy-tee', targetLocation: 'stored' });
  act(bodyV3.gateway, { id: 'wear-poly-final', type: 'wardrobe', op: 'wear', instanceId: 'poly-tee-v3' });
  await bodyV3.gateway.tick();
  assert.equal(bodyV3.gateway.getState().parts.clothing.wardrobe['poly-tee-v3'].location, 'worn', 'after removing all conflicting legacy items the new wear succeeds');
});

// ---------------------------------------------------------------------------
// 8. Starter pack membership unchanged; template-uncalibrated moisture behavior
//    unchanged for existing items.
// ---------------------------------------------------------------------------
test('starter and feminine pack specs keep their original members with valid slot-bearing templates', async (t) => {
  const { gateway } = await startFullBody(t);
  act(gateway, { id: 'seed-all', type: 'wardrobe', op: 'seed_starter', pack: 'all' });
  await gateway.tick();
  const wardrobe = gateway.getState().parts.clothing.wardrobe;
  const expectedMembers = [
    'starter-cotton-tshirt', 'starter-polyester-shirt', 'starter-blend-long-sleeve',
    'starter-hoodie', 'starter-denim-jeans', 'starter-athletic-shorts',
    'everyday-blouse', 'everyday-cardigan', 'everyday-aline-skirt',
    'everyday-dress', 'everyday-tights', 'everyday-nightgown',
  ];
  assert.deepEqual(Object.keys(wardrobe).sort(), expectedMembers.sort());
  for (const instanceId of expectedMembers) {
    const tpl = getGarmentTemplate(wardrobe[instanceId].templateId);
    assert.ok(Array.isArray(tpl.wearSlots) && tpl.wearSlots.length > 0, `${tpl.templateId} has wearSlots`);
  }

  // Legit everyday combination still wearable in one round: blouse + skirt + cardigan + tights.
  for (const instanceId of ['everyday-tights', 'everyday-blouse', 'everyday-aline-skirt', 'everyday-cardigan']) {
    act(gateway, { id: `w-${instanceId}`, type: 'wardrobe', op: 'wear', instanceId });
  }
  await gateway.tick();
  assert.deepEqual(
    wornIds(gateway),
    ['everyday-tights', 'everyday-blouse', 'everyday-aline-skirt', 'everyday-cardigan'].sort(),
  );

  // But the dress conflicts with the blouse already worn (both upper·main).
  act(gateway, { id: 'w-dress-conflict', type: 'wardrobe', op: 'wear', instanceId: 'everyday-dress' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['everyday-dress'].location, 'stored');
});

// ---------------------------------------------------------------------------
// 9. dsh-wb0 acceptance: hoodie wear/remove, compatible stacking, old v3
//    fallback, and legacy remove_layer(layerId) guard.
// ---------------------------------------------------------------------------
test('dsh-wb0: fixed environment compares bare, hoodie, compatible stacking, and removal with wetness non-regression', async (t) => {
  const seed = {
    ...checkpoint({ wallTimeMs: now, parts: { climate: { airTemperatureC: 16, relativeHumidityPct: 50 } } }),
    parameters: {
      'thermoregulation.circadianAmplitudeC': 0,
      'bloodOxygen.basalMlMin': 250,
    },
  };
  const { gateway } = await startFullBody(t, { seed });
  act(gateway, { id: 'seed-all', type: 'wardrobe', op: 'seed_starter' });
  act(gateway, {
    id: 'add-jacket',
    type: 'wardrobe',
    op: 'add',
    instanceId: 'starter-jacket',
    templateId: 'jacket_design',
    location: 'stored',
  });
  // Round 1: bare baseline
  await gateway.tick();
  const bareHeat = gateway.getState().parts.thermoregulation.heatBalance;
  const bareChest = gateway.getState().parts.thermoregulation.regionalThermal.chest.targetSkinTemperatureC;
  assert.equal(bareHeat.dryExchangeMultiplier, 1);
  assert.equal(bareHeat.garmentThermal.sumResistanceM2KW, 0);

  // Round 2 -> 3: wear hoodie (action committed at round 2, settles into heatBalance at round 3)
  act(gateway, { id: 'wear-hoodie', type: 'wardrobe', op: 'wear', instanceId: 'starter-hoodie' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-hoodie'].location, 'worn');
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-hoodie'].cleanliness, 'worn_clean');
  await gateway.tick();
  const hoodieState = gateway.getState().parts;
  const hoodieHeat = hoodieState.thermoregulation.heatBalance;
  const hoodieChest = hoodieState.thermoregulation.regionalThermal.chest.targetSkinTemperatureC;
  assert.ok(Math.abs(hoodieHeat.garmentThermal.sumResistanceM2KW - 0.045) < 1e-12);
  assert.ok(hoodieHeat.dryExchangeMultiplier < 1);
  assert.ok(hoodieHeat.dryHeatLossKcal < bareHeat.dryHeatLossKcal, 'wearing hoodie must reduce dry heat loss');
  assert.ok(hoodieChest > bareChest, 'wearing hoodie must warm chest target skin temperature');
  assert.equal(hoodieHeat.evaporationMultiplier, 1);

  // Round 4 -> 5: stack compatible cotton tshirt + jacket on top of hoodie
  act(gateway, { id: 'wear-tee', type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' });
  act(gateway, { id: 'wear-jacket', type: 'wardrobe', op: 'wear', instanceId: 'starter-jacket' });
  await gateway.tick();
  await gateway.tick();
  const stackedState = gateway.getState().parts;
  const stackedHeat = stackedState.thermoregulation.heatBalance;
  assert.deepEqual(stackedState.clothing.wornLayerIds.slice().sort(), ['jacket', 'tshirt']);
  assert.ok(Math.abs(stackedHeat.garmentThermal.sumResistanceM2KW - (0.045 + 0.015 + 0.065)) < 1e-12);
  assert.ok(stackedHeat.dryHeatLossKcal < hoodieHeat.dryHeatLossKcal, 'compatible stacking must insulate more than hoodie alone');
  assert.ok(Math.abs(stackedHeat.evaporationMultiplier - 0.36) < 1e-12);

  // Legacy remove_layer({ layerId: 'tshirt' }) must NOT strip 'tshirt' while starter-cotton-tshirt stays worn!
  act(gateway, { id: 'rm-bare-tshirt', type: 'remove_layer', layerId: 'tshirt' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt'].location, 'worn');
  assert.ok(gateway.getState().parts.clothing.wornLayerIds.includes('tshirt'));
  await gateway.tick();
  assert.ok(Math.abs(gateway.getState().parts.thermoregulation.heatBalance.evaporationMultiplier - 0.36) < 1e-12);

  // Remove hoodie & jacket & tshirt -> insulation returns to bare baseline; cleanliness stays worn_clean/updated without regression
  act(gateway, { id: 'rm-hoodie', type: 'wardrobe', op: 'remove', instanceId: 'starter-hoodie', targetLocation: 'stored' });
  act(gateway, { id: 'rm-jacket', type: 'wardrobe', op: 'remove', instanceId: 'starter-jacket', targetLocation: 'stored' });
  act(gateway, { id: 'rm-tee', type: 'wardrobe', op: 'remove', instanceId: 'starter-cotton-tshirt', targetLocation: 'stored' });
  await gateway.tick();
  await gateway.tick();
  const afterRemove = gateway.getState().parts;
  assert.equal(afterRemove.clothing.wardrobe['starter-hoodie'].location, 'stored');
  assert.equal(afterRemove.clothing.wardrobe['starter-hoodie'].cleanliness, 'worn_clean');
  assert.equal(afterRemove.thermoregulation.heatBalance.garmentThermal.sumResistanceM2KW, 0);
  assert.equal(afterRemove.thermoregulation.heatBalance.dryExchangeMultiplier, 1);
  assert.equal(afterRemove.thermoregulation.heatBalance.evaporationMultiplier, 1);
});

test('dsh-wb0: old v3 frozen snapshot missing garmentResistance keys still warms on wearing hoodie and reverts on removal', async (t) => {
  const dir = makeTempDir();
  const creationPath = join(dir, 'body-create.json');
  const v3StatePath = join(dir, 'v3-hoodie.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(creationPath, JSON.stringify(buildControlCreationSpec(dir)));
  const created = await createBody({ creationPath, statePath: v3StatePath, now: () => now });
  assert.ok(created.moduleIds.includes('clothing'));

  const v3raw = JSON.parse(readFileSync(v3StatePath, 'utf8'));
  const thermalFile = Object.values(v3raw.bodyDefinition.parameterFiles).find(file => 'thermoregulation.setpointC' in file);
  for (const key of Object.keys(thermalFile)) {
    if (/^thermoregulation\.(garmentResistance|zone)\./.test(key)) delete thermalFile[key];
  }
  v3raw.snapshot.parts.climate.airTemperatureC = 16;
  v3raw.snapshot.parts.climate.relativeHumidityPct = 50;

  const body = await startFullBody(t, { seed: v3raw });
  act(body.gateway, { id: 'seed', type: 'wardrobe', op: 'seed_starter' });
  await body.gateway.tick();
  const bareLoss = body.gateway.getState().parts.thermoregulation.heatBalance.dryHeatLossKcal;

  act(body.gateway, { id: 'wear-hoodie', type: 'wardrobe', op: 'wear', instanceId: 'starter-hoodie' });
  await body.gateway.tick();
  await body.gateway.tick();
  const wornBalance = body.gateway.getState().parts.thermoregulation.heatBalance;
  assert.ok(Math.abs(wornBalance.garmentThermal.sumResistanceM2KW - 0.045) < 1e-12);
  assert.ok(wornBalance.dryExchangeMultiplier < 1);
  assert.ok(wornBalance.dryHeatLossKcal < bareLoss);

  act(body.gateway, { id: 'rm-hoodie', type: 'wardrobe', op: 'remove', instanceId: 'starter-hoodie', targetLocation: 'stored' });
  await body.gateway.tick();
  await body.gateway.tick();
  const removedBalance = body.gateway.getState().parts.thermoregulation.heatBalance;
  assert.equal(removedBalance.garmentThermal.sumResistanceM2KW, 0);
  assert.equal(removedBalance.dryExchangeMultiplier, 1);
});
