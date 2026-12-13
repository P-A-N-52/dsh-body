/*
 * 穿着感纯函数测试：`lib/wearing-feel.js` 的逐件情境感受合成与低频提示节流。
 * 覆盖：空档裙裤摆动/透风、接缝直接贴肤与隔层差异、运动刺激变化、湿衣黏贴随
 * 活动反复贴离、两件同款不同状态、稳定 60 分钟无重复、冷却与门控语义。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGarmentInstance,
  getGarmentTemplate,
  getWardrobeTemplatesCatalog,
} from '../lib/wardrobe.js';
import {
  advanceWearCue,
  wearingFeel,
} from '../lib/wearing-feel.js';

function makeWorn(instanceId, templateId, waterByZone = null) {
  const instance = createGarmentInstance({ instanceId, templateId });
  instance.location = 'worn';
  if (waterByZone) {
    for (const [zone, water] of Object.entries(waterByZone)) {
      if (!instance.zoneWaterG[zone]) continue;
      instance.zoneWaterG[zone] = { sweatG: 0, rinseG: 0, otherG: 0, ...water };
    }
  }
  return instance;
}

function wardrobeOf(...instances) {
  const wardrobe = {};
  for (const instance of instances) wardrobe[instance.instanceId] = instance;
  return wardrobe;
}

function entryFor(feelings, instanceId) {
  return feelings.find((entry) => entry.instanceId === instanceId) ?? null;
}

test('模板目录每款都带 design 级 wearFeel 词条', () => {
  const catalog = getWardrobeTemplatesCatalog();
  assert.ok(catalog.templates.length > 10);
  for (const tpl of catalog.templates) {
    assert.ok(tpl.wearFeel, `${tpl.templateId} missing wearFeel`);
    assert.equal(tpl.wearFeel.status, 'design');
    assert.ok(['regular', 'snug', 'tight', 'loose'].includes(tpl.wearFeel.fit), tpl.templateId);
    assert.ok(['smooth', 'soft', 'rough', 'slick'].includes(tpl.wearFeel.texture), tpl.templateId);
    assert.ok(['closed', 'open_hem', 'open_front'].includes(tpl.wearFeel.enclosure), tpl.templateId);
    assert.ok(['none', 'regular', 'heavy'].includes(tpl.wearFeel.seams), tpl.templateId);
  }
});

test('空档半裙：静止只有轻微垂坠，活动后下摆扫动与透风为显著感受', () => {
  const skirt = makeWorn('skirt-1', 'aline_skirt_uncalibrated');
  const wardrobe = wardrobeOf(skirt);

  const rest = wearingFeel(wardrobe, 0);
  const restEntry = entryFor(rest, 'skirt-1');
  assert.ok(restEntry, 'skirt entry exists at rest');
  assert.equal(restEntry.salient, false, 'resting loose skirt is mild, focus-query only');
  assert.match(restEntry.key, /^skirt-1:/);
  assert.ok(restEntry.text.length <= 40);

  const active = wearingFeel(wardrobe, 0.6);
  const activeEntry = entryFor(active, 'skirt-1');
  assert.equal(activeEntry.salient, true, 'moving in an open-hem skirt is salient');
  assert.match(activeEntry.text, /扫|拂|摆|晃/);
  assert.match(activeEntry.key, /swing|draft/);
  assert.ok(activeEntry.text.length <= 40);

  const breeze = wearingFeel(wardrobe, 0.2);
  const breezeEntry = entryFor(breeze, 'skirt-1');
  assert.equal(breezeEntry.salient, true);
  assert.match(breezeEntry.key, /draft/);
  assert.match(breezeEntry.text, /风|凉|透/);
});

test('隔着打底裤穿裙：摆动仍在但不再有贴肤透风', () => {
  const skirt = makeWorn('skirt-1', 'aline_skirt_uncalibrated');
  const tights = makeWorn('tights-1', 'tights_uncalibrated');
  const wardrobe = wardrobeOf(tights, skirt);

  const active = wearingFeel(wardrobe, 0.6);
  const skirtEntry = entryFor(active, 'skirt-1');
  assert.ok(skirtEntry);
  assert.doesNotMatch(skirtEntry.key, /draft/, 'draft requires bare skin under the hem');
  assert.match(skirtEntry.key, /swing:active:over/, 'skirt still swings over the base layer');
  assert.match(skirtEntry.text, /晃/);
  // 空档同款：摆动升级为贴肤扫动，键随贴肤性变化。
  const bare = wearingFeel(wardrobeOf(skirt), 0.6);
  assert.match(entryFor(bare, 'skirt-1').key, /swing:active:direct/);
  assert.notEqual(entryFor(bare, 'skirt-1').key, skirtEntry.key);
  const tightsEntry = entryFor(active, 'tights-1');
  assert.equal(tightsEntry.salient, true, 'tight compression garment stays noticeable');
});

test('直接穿牛仔裤：粗硬接缝贴肤，活动后升级为显著摩擦', () => {
  const jeans = makeWorn('jeans-1', 'denim_jeans_uncalibrated');
  const wardrobe = wardrobeOf(jeans);

  const rest = wearingFeel(wardrobe, 0);
  const restEntry = entryFor(rest, 'jeans-1');
  assert.match(restEntry.key, /seam/);
  assert.equal(restEntry.salient, true, 'heavy seams directly on skin are noticeable even at rest');
  assert.match(restEntry.text, /缝/);

  const active = wearingFeel(wardrobe, 0.5);
  const activeEntry = entryFor(active, 'jeans-1');
  assert.match(activeEntry.key, /seam/);
  assert.equal(activeEntry.salient, true, 'seams rubbing during movement are salient');
  assert.match(activeEntry.text, /缝/);
  assert.notEqual(restEntry.key, activeEntry.key, 'rest vs active keys differ');
});

test('隔着连体黑丝穿牛仔裤：接缝不直接贴肤，打底紧身包裹更显', () => {
  const stocking = makeWorn('stocking-1', 'bodystocking_footed_thin_design');
  const jeans = makeWorn('jeans-1', 'denim_jeans_uncalibrated');
  const wardrobe = wardrobeOf(stocking, jeans);

  const active = wearingFeel(wardrobe, 0.5);
  const jeansEntry = entryFor(active, 'jeans-1');
  assert.ok(jeansEntry);
  assert.doesNotMatch(jeansEntry.key, /seam/, 'seams muted when the base layer covers every jeans zone');
  const stockingEntry = entryFor(active, 'stocking-1');
  assert.equal(stockingEntry.salient, true);
  assert.match(stockingEntry.text, /裹|紧|包/);

  // 对照：连体泳衣不盖小腿，牛仔裤在小腿仍直接贴肤、缝感局限在未覆盖分区。
  const swimsuit = makeWorn('swim-1', 'swimsuit_sport_onepiece_design');
  const partial = wearingFeel(wardrobeOf(swimsuit, jeans), 0.5);
  const partialJeans = entryFor(partial, 'jeans-1');
  assert.match(partialJeans.key, /seam/, 'jeans still touch bare skin below the swimsuit hem');
  assert.match(partialJeans.text, /小腿/);
});

test('湿衣黏贴：静止湿感、活动反复贴离、强度分档与来源保密', () => {
  const wetShirt = makeWorn('shirt-wet', 'cotton_tshirt_raccuglia2018', {
    chest: { sweatG: 4 },
    abdomen: { sweatG: 4 },
  });
  const wardrobe = wardrobeOf(wetShirt);

  const rest = wearingFeel(wardrobe, 0);
  const wetEntry = entryFor(rest, 'shirt-wet');
  assert.ok(wetEntry);
  assert.match(wetEntry.key, /wet/);
  assert.match(wetEntry.text, /湿/);
  assert.equal(wetEntry.salient, true, 'wet cling against skin is always salient');
  assert.doesNotMatch(wetEntry.text, /汗|尿|雨|水洼/, 'wet source must not leak into text');
  assert.match(wetEntry.key, /light/, '4g+4g stays the light wet band');

  const active = wearingFeel(wardrobe, 0.6);
  const activeWet = entryFor(active, 'shirt-wet');
  assert.match(activeWet.key, /wet/);
  assert.match(activeWet.key, /active/);
  assert.match(activeWet.text, /动作|反复|贴上/);
  assert.notEqual(wetEntry.key, activeWet.key, 'resting cling vs moving flap are different keys');
});

test('两件同款不同状态：键按实例区分且排序以显著为先', () => {
  // 冲突叠穿在旧档可存在（占槽只拦新穿入）；先插入者算内层贴肤。
  const wetShirt = makeWorn('shirt-wet', 'cotton_tshirt_raccuglia2018', {
    chest: { sweatG: 30 },
    abdomen: { sweatG: 30 },
    upperBack: { sweatG: 30 },
  });
  const dryShirt = makeWorn('shirt-dry', 'cotton_tshirt_raccuglia2018');
  const wardrobe = wardrobeOf(wetShirt, dryShirt);
  const feelings = wearingFeel(wardrobe, 0);
  assert.equal(feelings.length, 2, 'both worn instances listed');
  assert.equal(feelings[0].instanceId, 'shirt-wet', 'salient wet garment sorts first');
  assert.match(feelings[0].key, /heavy/, 'heavy wet band at high water load');
  const dryEntry = entryFor(feelings, 'shirt-dry');
  assert.doesNotMatch(dryEntry.key, /wet/, 'outer dry layer stays non-wet');
  assert.ok(feelings.every((entry) => entry.text.length <= 40));
});

test('长自定义名称不进体感文本，文本全部不超 40 字', () => {
  const shirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018');
  shirt.label = '一件有着非常非常长名字的、用户自定义称呼的日常纯棉短袖上衣实例';
  const jeans = makeWorn('jeans-1', 'denim_jeans_uncalibrated');
  jeans.label = '另一条名字超长超长超长的深蓝色牛仔长裤';
  const wardrobe = wardrobeOf(shirt, jeans);
  for (const intensity of [0, 0.2, 0.7]) {
    const feelings = wearingFeel(wardrobe, intensity);
    for (const entry of feelings) {
      assert.ok(entry.text.length <= 40, `text within 40 chars: ${entry.text}`);
      assert.doesNotMatch(entry.text, /超长|自定义/, 'labels never leak into feel text');
      assert.doesNotMatch(entry.text, /\d|克|ml|汗渍|脏|臭/, 'no ledgers, cleanliness or source labels');
    }
  }
});

test('未穿着的实例不产生感受，未知模板被跳过', () => {
  const stored = createGarmentInstance({ instanceId: 'stored-1', templateId: 'hoodie_uncalibrated' });
  const wardrobe = wardrobeOf(stored);
  assert.deepEqual(wearingFeel(wardrobe, 0.5), []);
  wardrobe['ghost'] = {
    instanceId: 'ghost',
    templateId: 'no_such_template',
    location: 'worn',
    zoneWaterG: {},
  };
  assert.deepEqual(wearingFeel(wardrobe, 0.5), []);
});

test('advanceWearCue 首轮静默采纳，不补发存量感受', () => {
  const tights = makeWorn('tights-1', 'tights_uncalibrated');
  const feelings = wearingFeel(wardrobeOf(tights), 0);
  assert.ok(feelings.some((entry) => entry.salient), 'tights produce a salient feel');
  const result = advanceWearCue(null, feelings, 0, 20, true);
  assert.equal(result.text, null, 'first round adopts silently');
  assert.ok(result.state && typeof result.state === 'object');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(result.state)));
});

test('新出现的显著感受发一条提示，相同状态 60 分钟零重复', () => {
  const tights = makeWorn('tights-1', 'tights_uncalibrated');
  const wardrobe = wardrobeOf(tights);
  const seed = advanceWearCue(null, wearingFeel(wardrobe, 0), 0, 20, true);
  assert.equal(seed.text, null);

  // 首轮之后连裤袜一直在身：稳定 60 分钟不应有任何重复提示。
  let state = seed.state;
  const repeated = [];
  for (let minute = 1; minute <= 60; minute += 1) {
    const result = advanceWearCue(state, wearingFeel(wardrobe, 0), minute * 60, 20, true);
    if (result.text !== null) repeated.push({ minute, text: result.text });
    state = result.state;
  }
  assert.equal(repeated.length, 0, `stable wardrobe must stay silent: ${JSON.stringify(repeated)}`);

  // 新穿入（此前 state 为空时未出现过）——用一条重新出现的湿感验证新键即发。
  const wetShirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018', { chest: { sweatG: 30 } });
  const withShirt = wardrobeOf(tights, wetShirt);
  const first = advanceWearCue(state, wearingFeel(withShirt, 0), 61 * 60, 20, true);
  assert.ok(first.text !== null, 'a newly appeared salient sensation fires once');
  assert.ok(first.text.length <= 40);
  assert.doesNotMatch(first.text, /instanceId|shirt-1/, 'text carries no identifiers');

  const again = advanceWearCue(first.state, wearingFeel(withShirt, 0), 62 * 60, 20, true);
  assert.equal(again.text, null, 'same ongoing sensation is not re-triggered');
});

test('冷却内新感受被丢弃不补发，冷却后可发新键', () => {
  const tights = makeWorn('tights-1', 'tights_uncalibrated');
  const wetShirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018', { chest: { sweatG: 30 } });

  const base = advanceWearCue(null, wearingFeel(wardrobeOf(tights), 0), 0, 20, true);
  // 冷却开始前先发一条：换上湿衫。
  const first = advanceWearCue(base.state, wearingFeel(wardrobeOf(tights, wetShirt), 0), 60, 20, true);
  assert.ok(first.text !== null);

  // 冷却内开始运动（摆动/贴离变化）：被冷却吞掉且不补发。
  const duringCooldown = advanceWearCue(first.state, wearingFeel(wardrobeOf(tights, wetShirt), 0.6), 5 * 60, 20, true);
  assert.equal(duringCooldown.text, null, 'cooldown suppresses new sensations');
  const stillCooldown = advanceWearCue(duringCooldown.state, wearingFeel(wardrobeOf(tights, wetShirt), 0.6), 19 * 60, 20, true);
  assert.equal(stillCooldown.text, null, 'cooldown-dropped sensations are not reissued');
  const afterCooldown = advanceWearCue(stillCooldown.state, wearingFeel(wardrobeOf(tights, wetShirt), 0.6), 25 * 60, 20, true);
  assert.equal(afterCooldown.text, null, 'ongoing dropped sensation never fires late');

  // 冷却后出现真正的新键（运动停止回静止）——静止湿贴键此前未激活过则发出。
  const stopped = advanceWearCue(afterCooldown.state, wearingFeel(wardrobeOf(tights, wetShirt), 0), 26 * 60, 20, true);
  assert.ok(stopped.text !== null, 'a genuinely new key after cooldown fires');
  assert.match(stopped.text, /湿/);
});

test('canNotify 关闭时静默采纳状态，重开不补发', () => {
  const wetShirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018', { chest: { sweatG: 30 } });
  const wardrobe = wardrobeOf(wetShirt);
  const base = advanceWearCue(null, wearingFeel(wardrobe, 0), 0, 20, true);

  const suppressed = advanceWearCue(base.state, wearingFeel(wardrobe, 0), 61 * 60, 20, true);
  assert.equal(suppressed.text, null);
  const gated = advanceWearCue(base.state, wearingFeel(wardrobe, 0.6), 61 * 60, 20, false);
  assert.equal(gated.text, null, 'no emission while gate is closed');
  const reopened = advanceWearCue(gated.state, wearingFeel(wardrobe, 0.6), 62 * 60, 20, true);
  assert.equal(reopened.text, null, 'sensations arising during suppression are not backfilled');
});

test('运动开始后湿衣从静止贴附转为反复贴离，稳定活动不再重复', () => {
  const dryShirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018');
  const wetShirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018', {
    chest: { sweatG: 20 },
    abdomen: { sweatG: 20 },
  });

  // 首轮以干爽状态静默采纳；之后含水上身，静止湿贴作为新感受发出。
  let state = advanceWearCue(null, wearingFeel(wardrobeOf(dryShirt), 0), 0, 20, true).state;
  const restCue = advanceWearCue(state, wearingFeel(wardrobeOf(wetShirt), 0), 60, 20, true);
  assert.ok(restCue.text !== null, 'wet cling noticed when it first appears');
  assert.match(restCue.text, /湿/);
  state = restCue.state;

  const activeCue = advanceWearCue(state, wearingFeel(wardrobeOf(wetShirt), 0.7), 25 * 60, 20, true);
  assert.ok(activeCue.text !== null, 'stimulus change re-evaluates after cooldown');
  assert.match(activeCue.text, /湿/);
  state = activeCue.state;

  // 稳定活动 40 分钟：适应后无任何重复提示。
  for (let minute = 26; minute <= 65; minute += 1) {
    const result = advanceWearCue(state, wearingFeel(wardrobeOf(wetShirt), 0.7), minute * 60, 20, true);
    assert.equal(result.text, null, `minute ${minute} must stay silent`);
    state = result.state;
  }
});

test('足部配件位照实接触：湿袜有感，鞋在袜外不直接贴肤', () => {
  const socks = makeWorn('socks-1', 'short_socks_design', { feet: { otherG: 6 } });
  const shoes = makeWorn('shoes-1', 'shoes_design');
  const wardrobe = wardrobeOf(socks, shoes);

  const feelings = wearingFeel(wardrobe, 0);
  const socksEntry = entryFor(feelings, 'socks-1');
  assert.match(socksEntry.key, /wet/);
  assert.match(socksEntry.text, /湿/);
  assert.match(socksEntry.text, /双脚/);
  assert.doesNotMatch(socksEntry.text, /尿|汗|雨/, 'water source never leaks');
  const shoesEntry = entryFor(feelings, 'shoes-1');
  assert.ok(shoesEntry);
  assert.doesNotMatch(shoesEntry.key, /wet/, 'shoes sit outside the sockliner');
});

test('被动候选只取显著项，主动焦点取强度优先的前两条不同体感', () => {
  const tights = makeWorn('tights-1', 'tights_uncalibrated');
  const jeans = makeWorn('jeans-1', 'denim_jeans_uncalibrated');
  const wetShirt = makeWorn('shirt-1', 'cotton_tshirt_raccuglia2018', { chest: { sweatG: 30 } });
  const wardrobe = wardrobeOf(tights, wetShirt, jeans);
  const feelings = wearingFeel(wardrobe, 0.5);

  const salient = feelings.filter((entry) => entry.salient);
  assert.ok(salient.length >= 1);
  assert.match(salient[0].key, /wet/, 'wet cling outranks other sensations');
  // 焦点查询取前两条：调用方按序取即可，两条必须是不同实例的不同体感。
  const focus = feelings.slice(0, 2);
  assert.ok(focus.length <= 2);
  const keys = new Set(focus.map((entry) => entry.key));
  assert.equal(keys.size, focus.length, 'focus entries are distinct sensations');
  assert.ok(feelings.every((entry) => typeof entry.instanceId === 'string'
    && typeof entry.text === 'string'
    && typeof entry.key === 'string'
    && typeof entry.salient === 'boolean'), 'entry shape is exactly the documented interface');
});

test('模板数据驱动：空档裙式连体泳衣的下摆开口来自 wearFeel 而非款名硬编码', () => {
  const tpl = getGarmentTemplate('swimsuit_skirt_onepiece_design');
  assert.equal(tpl.wearFeel.fit, 'tight');
  const suit = makeWorn('suit-1', 'swimsuit_skirt_onepiece_design');
  const active = wearingFeel(wardrobeOf(suit), 0.6);
  const entry = entryFor(active, 'suit-1');
  assert.ok(entry);
  assert.match(entry.key, /wrap|swing|draft/, 'feel derives from fit/enclosure attributes');
});


test('湿感指向真实沾湿部位，贴身层随运动摩擦，宽松层反复贴离', () => {
  const wet = { hipsThighs: { otherG: 6 } };
  const skirt = makeWorn('loose', 'aline_skirt_uncalibrated', wet);
  const tights = makeWorn('tight', 'tights_uncalibrated', wet);
  const [loose] = wearingFeel(wardrobeOf(skirt), 0.5);
  const [tight] = wearingFeel(wardrobeOf(tights), 0.5);
  assert.match(loose.text, /贴上|贴离/);
  assert.doesNotMatch(tight.text, /双腿|贴上|贴离/);
  assert.match(tight.text, /蹭|摩擦/);
  assert.deepEqual(tight.zones, ['hipsThighs']);
  assert.equal(tight.kind, 'wet');
});


test('稳定刺激逐渐淡出注意，受抑制期间的不同刺激也不会恢复后补发', () => {
  const jeans = wardrobeOf(makeWorn('jeans', 'denim_jeans_uncalibrated'));
  const current = wearingFeel(jeans, 0);
  const start = advanceWearCue(null, [], 0).state;
  const first = advanceWearCue(start, current, 60);
  const middle = advanceWearCue(first.state, current, 120);
  const steady = advanceWearCue(middle.state, current, 600);
  assert.ok(first.state.attention > middle.state.attention);
  assert.equal(steady.state.attention, 0);
  const next = advanceWearCue(steady.state, wearingFeel(jeans, 0.5), 660, 20, false);
  assert.equal(next.text, null);
  assert.ok(next.state.attention > 0);
});
