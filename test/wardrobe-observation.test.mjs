import assert from 'node:assert/strict';
import test from 'node:test';

import { observeWardrobe } from '../lib/wardrobe-observation.js';
import { createGarmentInstance } from '../lib/wardrobe.js';

// 全部量感的感知阈值均为 design（无感官测量标定）；测试只验证相对档位与遮挡规则。
// 私有事实正则：裸词只匹配客观账本/标签原文（不可能出现在定性投影里）；
// 带引号的精确键名防止把感知档位键（odorLevel/dustLevel）误判成泄漏。
const PRIVATE_FACTS = /cleanliness|zoneWaterG|sweatG|rinseG|otherG|wetDurationMin|sweatResidue|sebum|flakes|dryingRateStatus|moistureLedger|"soil"|"dust"|"odor"/;

function garment(templateId, overrides = {}) {
  const instance = createGarmentInstance({ instanceId: overrides.instanceId ?? templateId, templateId, ...overrides.instance });
  const waterZones = {};
  for (const [zone, amounts] of Object.entries(overrides.zoneWater ?? {})) {
    waterZones[zone] = { sweatG: amounts[0] ?? 0, rinseG: amounts[1] ?? 0, otherG: amounts[2] ?? 0 };
  }
  Object.assign(instance.zoneWaterG, waterZones);
  if (overrides.location) instance.location = overrides.location;
  if (overrides.label) instance.label = overrides.label;
  if (overrides.soil !== undefined) instance.soil = overrides.soil;
  if (overrides.odor !== undefined) instance.odor = overrides.odor;
  if (overrides.dropSoil === true) {
    delete instance.soil;
    delete instance.odor;
    delete instance.odorWetIntegralGMin;
  }
  return instance;
}

function clothingState(items) {
  const wardrobe = {};
  for (const item of items) wardrobe[item.instanceId] = item;
  return { wardrobe, wornLayerIds: [], shower: null, skinSurface: null };
}

function jsonString(result) {
  return JSON.stringify(result);
}

function collectDisplayStrings(value, acc = []) {
  if (typeof value === 'string') {
    acc.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectDisplayStrings(item, acc);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      // 标识符字段（实例/模板 id）是调用方给定的机器标识，不参与角色语言的无数字约束；
      // 其余字符串一律视为给模型看的展示文字。
      if (['instanceId', 'templateId'].includes(key)) continue;
      collectDisplayStrings(item, acc);
    }
  }
  return acc;
}

function assertRoleSafe(result, label) {
  const text = jsonString(result);
  assert.doesNotMatch(text, PRIVATE_FACTS, `${label}: must not leak objective ledgers`);
  const display = collectDisplayStrings(result).join('|');
  assert.doesNotMatch(display, /[\d０-９]/, `${label}: display strings must stay digit-free`);
}

// ---------- inspect ----------

test('inspect returns compact visible items with localized location, blocking info and short digit-free text', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', location: 'worn' }),
    garment('hoodie_uncalibrated', { instanceId: 'hoodie', location: 'worn' }),
    garment('maid_dress_design', { instanceId: 'maid' }),
    garment('jacket_design', { instanceId: 'jacket', location: 'laundry' }),
  ]);
  const result = observeWardrobe(state, { op: 'inspect' });
  assert.equal(result.status, 'inspected');
  assert.equal(result.op, 'inspect');
  const byId = Object.fromEntries(result.items.map((item) => [item.instanceId, item]));
  assert.deepEqual(Object.keys(byId).sort(), ['hoodie', 'jacket', 'maid', 'tee']);
  assert.equal(byId.tee.location, '穿着');
  assert.equal(byId.tee.name, '纯棉短袖T恤');
  assert.ok(byId.tee.position.includes('上身'), 'worn items expose wear position');
  assert.equal(byId.maid.location, '柜中');
  assert.equal(byId.jacket.location, '待洗');
  // 卫衣在穿占用上身中间保温位，连衣裙的上身主衣位不冲突但发箍不相关；挑选真正有冲突的验证：
  // 连帽卫衣占 mid_insulation，针织开衫同槽 → 柜中开衫应被阻挡。这里用外套验证无阻挡，目录测试再验阻挡。
  assert.equal(byId.maid.blockedBy, undefined, 'unblocked stored item carries no blocking info');
  assert.equal(typeof result.text, 'string');
  assert.ok(result.text.length < 400, 'inspect text stays compact');
  assertRoleSafe(result, 'inspect');
});

test('inspect marks stored items blocked by conflicting worn garments, worn items carry no blocking info', () => {
  const state = clothingState([
    garment('knit_cardigan_uncalibrated', { instanceId: 'cardigan', location: 'worn' }),
    garment('hoodie_uncalibrated', { instanceId: 'hoodie' }),
  ]);
  const result = observeWardrobe(state, { op: 'inspect' });
  const byId = Object.fromEntries(result.items.map((item) => [item.instanceId, item]));
  assert.ok(Array.isArray(byId.hoodie.blockedBy), 'stored hoodie conflicts with worn cardigan (same upper mid_insulation slot)');
  assert.equal(byId.hoodie.blockedBy[0].instanceId, 'cardigan');
  assert.equal(typeof byId.hoodie.blockedBy[0].name, 'string');
  assert.equal(byId.cardigan.blockedBy, undefined, 'worn item is already on, no blocking info');
  assertRoleSafe(result, 'inspect blocking');
});

test('inspect includeCatalog adds compact catalog entries with blocking preview; default omits catalog', () => {
  const state = clothingState([
    garment('tights_uncalibrated', { instanceId: 'tights', location: 'worn' }),
  ]);
  const plain = observeWardrobe(state, { op: 'inspect' });
  assert.equal(plain.catalog, undefined);
  const result = observeWardrobe(state, { op: 'inspect', includeCatalog: true });
  assert.ok(Array.isArray(result.catalog));
  const bikini = result.catalog.find((entry) => entry.templateId === 'bikini_bottom_design');
  assert.equal(bikini.name, '泳裤');
  assert.equal(bikini.wearableNow, true);
  // 连裤袜占胯部打底位不影响泳装位；找真冲突：泳装位空着 → 换内衣下件验证
  const stateConflict = clothingState([
    garment('underwear_bottom_design', { instanceId: 'under', location: 'worn' }),
  ]);
  const result2 = observeWardrobe(stateConflict, { op: 'inspect', includeCatalog: true });
  const bikini2 = result2.catalog.find((entry) => entry.templateId === 'bikini_bottom_design');
  assert.equal(bikini2.wearableNow, true, 'underwear slot does not block swimwear slot');
  const tightsEntry = result2.catalog.find((entry) => entry.templateId === 'tights_uncalibrated');
  assert.equal(tightsEntry.wearableNow, true, 'crotch underwear slot does not collide with crotch base slot');
  const stateBase = clothingState([
    garment('bodystocking_footed_thin_design', { instanceId: 'stocking', location: 'worn' }),
  ]);
  const result3 = observeWardrobe(stateBase, { op: 'inspect', includeCatalog: true });
  const tightsEntry3 = result3.catalog.find((entry) => entry.templateId === 'tights_uncalibrated');
  assert.equal(tightsEntry3.wearableNow, false, 'tights crotch base slot conflicts with worn bodystocking base slot');
  assert.equal(tightsEntry3.blockedBy[0].instanceId, 'stocking');
  for (const entry of result2.catalog) {
    assert.equal(typeof entry.name, 'string');
    assert.equal(typeof entry.position, 'string');
    assert.equal(entry.blockedBy === undefined || Array.isArray(entry.blockedBy), true);
  }
  assertRoleSafe(result2, 'inspect catalog');
});

test('explicit custom labels are shown verbatim while auto-generated labels lose digit-bearing template names', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'auto' }),
    garment('denim_jeans_uncalibrated', { instanceId: 'named', label: '旧牛仔裤' }),
  ]);
  const result = observeWardrobe(state, { op: 'inspect' });
  const byId = Object.fromEntries(result.items.map((item) => [item.instanceId, item]));
  assert.equal(byId.auto.name, '纯棉短袖T恤', 'auto label falls back to digit-free short name');
  assert.equal(byId.named.name, '旧牛仔裤', 'user label shows verbatim');
});

test('inspect on an empty wardrobe does not fabricate outfits', () => {
  const result = observeWardrobe(clothingState([]), { op: 'inspect' });
  assert.deepEqual(result.items, []);
  assert.ok(result.text.includes('衣柜'));
  assertRoleSafe(result, 'inspect empty');
});

// ---------- look ----------

test('look without instanceId opens the storage view and reports visible wet marks on unworn items only', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      zoneWater: { chest: [8, 0, 0] },
    }),
    garment('denim_jeans_uncalibrated', { instanceId: 'jeans' }),
    garment('hoodie_uncalibrated', { instanceId: 'hoodie', location: 'worn' }),
  ]);
  const result = observeWardrobe(state, { op: 'look' });
  assert.equal(result.status, 'observed');
  assert.equal(result.op, 'look');
  assert.ok(Array.isArray(result.items));
  const ids = result.items.map((item) => item.instanceId);
  assert.ok(ids.includes('tee') && ids.includes('jeans'), 'stored items appear in the open view');
  assert.equal(ids.includes('hoodie'), false, 'worn items are not inside the wardrobe');
  const tee = result.items.find((item) => item.instanceId === 'tee');
  assert.ok(Array.isArray(tee.cues) && tee.cues.length > 0, 'wet stored tee shows cues in open view');
  assert.match(result.text, /湿|潮/);
  assertRoleSafe(result, 'look open');
});

test('look at a stored item reports per-zone visible stains and wetness; clean item reports nothing special', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      zoneWater: { chest: [6, 0, 0], upperBack: [0, 30, 0] },
      soil: { dust: 0.4, sebum: 0.1, flakes: 0, sweatResidue: 0.2 },
    }),
    garment('athletic_shorts_uncalibrated', { instanceId: 'shorts' }),
  ]);
  const result = observeWardrobe(state, { op: 'look', instanceId: 'tee' });
  assert.equal(result.instanceId, 'tee');
  const byZone = Object.fromEntries(result.zones.map((z) => [z.zone, z]));
  assert.equal(byZone.chest.wetLevel, 'wet');
  assert.equal(byZone.upperBack.wetLevel, 'soaked');
  assert.equal(result.dustLevel, 'dusty');
  assert.equal(result.stainLevel, 'stained');
  assert.match(result.text, /湿|潮/);
  assert.match(result.text, /渍/);
  const clean = observeWardrobe(state, { op: 'look', instanceId: 'shorts' });
  assert.equal(clean.zones.every((z) => z.wetLevel === null), true);
  assert.equal(clean.stainLevel, null);
  assert.equal(clean.dustLevel, null);
  assert.match(clean.text, /看不出|没有/);
  assertRoleSafe(result, 'look single');
  assertRoleSafe(clean, 'look clean single');
});

test('look at a worn outer layer sees exterior cues only where the item is outermost in that zone', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      location: 'worn',
      zoneWater: { chest: [25, 0, 0] },
    }),
    garment('jacket_design', { instanceId: 'jacket', location: 'worn' }),
  ]);
  // T 恤在上身各区都被夹克盖着：湿痕不可见
  const teeLook = observeWardrobe(state, { op: 'look', instanceId: 'tee' });
  assert.equal(teeLook.zones.every((z) => z.wetLevel === null), true, 'fully covered inner layer hides wet marks');
  assert.match(teeLook.text, /遮|挡|看不出/);
  // 夹克是最外层：自身带水可见
  const stateWet = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', location: 'worn' }),
    garment('jacket_design', {
      instanceId: 'jacket',
      location: 'worn',
      zoneWater: { chest: [0, 0, 12] },
    }),
  ]);
  const jacketLook = observeWardrobe(stateWet, { op: 'look', instanceId: 'jacket' });
  const chest = jacketLook.zones.find((z) => z.zone === 'chest');
  assert.equal(chest.wetLevel, 'wet');
  assertRoleSafe(jacketLook, 'look outer');
});

test('look at a worn garment without covering outer layers exposes visible zones normally', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      location: 'worn',
      zoneWater: { chest: [25, 0, 0] },
    }),
  ]);
  const result = observeWardrobe(state, { op: 'look', instanceId: 'tee' });
  const chest = result.zones.find((z) => z.zone === 'chest');
  assert.equal(chest.wetLevel, 'soaked');
});

test('look zone filter limits single-item view to the requested zone', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      zoneWater: { chest: [6, 0, 0], upperBack: [0, 30, 0] },
    }),
  ]);
  const result = observeWardrobe(state, { op: 'look', instanceId: 'tee', zone: 'upperBack' });
  assert.deepEqual(result.zones.map((z) => z.zone), ['upperBack']);
  assert.equal(result.zones[0].wetLevel, 'soaked');
  assert.match(result.text, /上背/);
  assert.equal(result.text.includes('胸口'), false);
  assert.throws(() => observeWardrobe(state, { op: 'look', instanceId: 'tee', zone: 'feet' }), /不覆盖/);
  assertRoleSafe(result, 'look zone');
});

// ---------- touch ----------

test('touch requires instanceId and validates zone vocabulary and coverage', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee' }),
  ]);
  assert.throws(() => observeWardrobe(state, { op: 'touch' }), /instanceId/);
  assert.throws(() => observeWardrobe(state, { op: 'smell' }), /instanceId/);
  assert.throws(() => observeWardrobe(state, { op: 'touch', instanceId: 'missing' }), /找不到/);
  assert.throws(() => observeWardrobe(state, { op: 'touch', instanceId: 'tee', zone: 'elbow' }), /zone|分区/);
  assert.throws(() => observeWardrobe(state, { op: 'touch', instanceId: 'tee', zone: 'feet' }), /不覆盖/);
});

test('touch on a stored wet item reports dampness and stickiness per zone, dry zones stay smooth', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      zoneWater: { chest: [6, 0, 0], upperBack: [0, 25, 0] },
    }),
  ]);
  const result = observeWardrobe(state, { op: 'touch', instanceId: 'tee' });
  assert.equal(result.status, 'observed');
  assert.equal(result.op, 'touch');
  const byZone = Object.fromEntries(result.sensations.map((s) => [s.zone, s]));
  assert.equal(byZone.chest.dampness, 'wet');
  assert.equal(byZone.chest.sticky, true, 'sweat-dominated wetness feels sticky');
  assert.equal(byZone.upperBack.dampness, 'soaked');
  assert.equal(byZone.upperBack.sticky, false, 'pure rinse water is not sticky');
  assert.equal(byZone.abdomen.dampness, null);
  assert.equal(byZone.abdomen.sticky, null);
  assert.match(result.text, /湿|潮/);
  assert.match(result.text, /黏/);
  assertRoleSafe(result, 'touch stored');
});

test('touch zone filter limits output to the requested zone', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      zoneWater: { chest: [6, 0, 0], upperBack: [0, 25, 0] },
    }),
  ]);
  const result = observeWardrobe(state, { op: 'touch', instanceId: 'tee', zone: 'chest' });
  assert.deepEqual(result.sensations.map((s) => s.zone), ['chest']);
  assertRoleSafe(result, 'touch zone');
});

test('touch on worn items distinguishes skin contact from surface touch and respects layering', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      location: 'worn',
      zoneWater: { chest: [8, 0, 0] },
    }),
    garment('jacket_design', {
      instanceId: 'jacket',
      location: 'worn',
      zoneWater: { chest: [0, 0, 15] },
    }),
  ]);
  // T 恤是 chest 最内层：贴身湿黏感（汗）；手摸外表面被夹克挡住
  const teeTouch = observeWardrobe(state, { op: 'touch', instanceId: 'tee' });
  const teeChest = teeTouch.sensations.find((s) => s.zone === 'chest');
  assert.equal(teeChest.contact, 'skin');
  assert.equal(teeChest.dampness, 'wet');
  assert.equal(teeChest.sticky, true);
  assert.match(teeTouch.text, /黏|贴/);
  // 夹克是最外层：外表面摸到湿（15g 浸透档），不贴皮肤
  const jacketTouch = observeWardrobe(state, { op: 'touch', instanceId: 'jacket' });
  const jacketChest = jacketTouch.sensations.find((s) => s.zone === 'chest');
  assert.equal(jacketChest.contact, 'surface');
  assert.equal(jacketChest.dampness, 'soaked');
  assert.equal(jacketChest.sticky, false);
  // 中间层（既非最内也非最外）在穿着时摸不到该区
  const stateMiddle = clothingState([
    garment('underwear_top_design', { instanceId: 'bra', location: 'worn' }),
    garment('cotton_tshirt_raccuglia2018', {
      instanceId: 'tee',
      location: 'worn',
      zoneWater: { chest: [8, 0, 0] },
    }),
    garment('jacket_design', { instanceId: 'jacket', location: 'worn' }),
  ]);
  const midTouch = observeWardrobe(stateMiddle, { op: 'touch', instanceId: 'tee' });
  const midChest = midTouch.sensations.find((s) => s.zone === 'chest');
  assert.equal(midChest.contact, null);
  assert.equal(midChest.dampness, null, 'sandwiched layer cannot be touched in that zone while worn');
  assert.equal(midChest.sticky, null);
  const midState = clothingState([
    garment('underwear_top_design', { instanceId: 'bra', location: 'worn' }),
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', location: 'worn' }),
    garment('jacket_design', { instanceId: 'jacket', location: 'worn' }),
  ]);
  const midDry = observeWardrobe(midState, { op: 'touch', instanceId: 'tee' });
  const midDryChest = midDry.sensations.find((s) => s.zone === 'chest');
  assert.equal(midDryChest.contact, null, 'chest stays untouchable when sandwiched');
  assert.match(midDry.text, /干爽/, 'dry middle layer reads as an ordinary dry touch elsewhere');
  assertRoleSafe(teeTouch, 'touch skin');
  assertRoleSafe(jacketTouch, 'touch surface');
  assertRoleSafe(midTouch, 'touch middle');
});

// ---------- smell ----------

test('smell reports odor band and notes, attenuated for fully covered worn items, never exposes numbers', () => {
  const smelly = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', odor: 0.8 }),
  ]);
  const result = observeWardrobe(smelly, { op: 'smell', instanceId: 'tee' });
  assert.equal(result.status, 'observed');
  assert.equal(result.op, 'smell');
  assert.equal(result.odorLevel, 'strong');
  assert.match(result.text, /味/);
  assertRoleSafe(result, 'smell strong');

  const mild = observeWardrobe(smelly, { op: 'smell', instanceId: 'tee' });
  assert.notEqual(mild.odorLevel, 'none');

  const clean = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', odor: 0 }),
  ]);
  const cleanResult = observeWardrobe(clean, { op: 'smell', instanceId: 'tee' });
  assert.equal(cleanResult.odorLevel, 'none');
  assert.match(cleanResult.text, /没有|闻不出/);

  // 穿着且被完全覆盖的衣物气味减弱一档
  const covered = clothingState([
    garment('underwear_top_design', { instanceId: 'bra', location: 'worn', odor: 0.85 }),
    garment('jacket_design', { instanceId: 'jacket', location: 'worn' }),
  ]);
  const coveredResult = observeWardrobe(covered, { op: 'smell', instanceId: 'bra' });
  assert.equal(coveredResult.odorLevel, 'noticeable', 'fully covered inner layer odor attenuates one band');
  assertRoleSafe(coveredResult, 'smell covered');
});

test('smell odor bands scale monotonically and legacy null-odor instances read as no obvious smell', () => {
  const mk = (odor, dropSoil = false) => clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', odor, dropSoil }),
  ]);
  const levels = [0, 0.2, 0.5, 0.9].map((odor) => observeWardrobe(mk(odor), { op: 'smell', instanceId: 'tee' }).odorLevel);
  assert.deepEqual(levels, ['none', 'faint', 'noticeable', 'strong']);
  const legacy = observeWardrobe(mk(null, true), { op: 'smell', instanceId: 'tee' });
  assert.equal(legacy.odorLevel, 'none');
  assert.match(legacy.text, /没有|闻不出/);
});

test('smell zone must be covered by the garment when given', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', odor: 0.5 }),
  ]);
  assert.throws(() => observeWardrobe(state, { op: 'smell', instanceId: 'tee', zone: 'feet' }), /不覆盖/);
  const ok = observeWardrobe(state, { op: 'smell', instanceId: 'tee', zone: 'chest' });
  assert.equal(ok.odorLevel, 'noticeable');
});

// ---------- validation & safety ----------

test('invalid ops and malformed inputs throw short Chinese errors', () => {
  const state = clothingState([]);
  assert.throws(() => observeWardrobe(state, {}), /op/);
  assert.throws(() => observeWardrobe(state, { op: 'wear' }), /op/);
  assert.throws(() => observeWardrobe(null, { op: 'inspect' }), (error) => error instanceof Error);
  for (const op of ['inspect', 'look', 'touch', 'smell']) {
    try {
      observeWardrobe(state, { op, instanceId: 'x' });
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.ok(/^[\u4e00-\u9fff]/.test(error.message), `${op} error message starts in Chinese`);
      assert.ok(error.message.length < 80, 'error messages stay short');
    }
  }
});

test('results are plain JSON-safe clones detached from input state', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee', location: 'worn', zoneWater: { chest: [8, 0, 0] } }),
  ]);
  for (const action of [
    { op: 'inspect', includeCatalog: true },
    { op: 'look' },
    { op: 'look', instanceId: 'tee' },
    { op: 'touch', instanceId: 'tee' },
    { op: 'smell', instanceId: 'tee' },
  ]) {
    const result = observeWardrobe(state, action);
    assert.equal(typeof result, 'object');
    JSON.parse(JSON.stringify(result));
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
    assert.equal(result instanceof observeWardrobe, false);
  }
  // 输入状态不被修改
  assert.equal(state.wardrobe.tee.zoneWaterG.chest.sweatG, 8);
});

test('look open view includes laundry and drying items, and digit-free even with digit-bearing template ids', () => {
  const state = clothingState([
    garment('cotton_tshirt_raccuglia2018', { instanceId: 'tee-one', zoneWater: { chest: [6, 0, 0] } }),
    garment('tights_uncalibrated', { instanceId: 'tights', location: 'laundry' }),
    garment('short_socks_design', { instanceId: 'socks', location: 'drying' }),
  ]);
  const result = observeWardrobe(state, { op: 'look' });
  assert.deepEqual(result.items.map((item) => item.instanceId).sort(), ['socks', 'tee-one', 'tights']);
  assertRoleSafe(result, 'look open digits');
});
