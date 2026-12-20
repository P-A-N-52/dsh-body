import assert from 'node:assert/strict';
import test from 'node:test';

import { assertJsonValue } from '../json-safe.js';
import { observeBodyTouch, SELF_TOUCH_ZONES } from '../lib/tools/body-touch-observation.js';

const ZONE_LABELS = {
  chest: '胸口',
  abdomen: '腹部',
  upperBack: '上背',
  lowerBack: '下背',
  shouldersArms: '肩臂',
  hipsThighs: '髋腿',
  lowerLegs: '小腿',
  head: '头部',
  face: '脸上',
  neck: '颈部',
  hands: '手上',
  feet: '脚部',
};

const GARMENT_ZONES = [
  'chest', 'abdomen', 'upperBack', 'lowerBack', 'shouldersArms',
  'hipsThighs', 'lowerLegs', 'head', 'feet',
];

const FORBIDDEN = /zoneWaterG|sweatG|rinseG|otherG|skinSurface|soil|odor|skinTemperatureC|coldMm|heatMm|wetness|resistance|bodyFatPercent|bodyComposition|°C|mL|\bmm\b|\bg\b/;

function baselineParts() {
  return {
    clothing: {
      wardrobe: {},
      skinSurface: { zones: {}, odor: null },
      shower: {
        active: false,
        startedAtSimSec: null,
        endedAtSimSec: null,
        elapsedMin: 0,
        endReason: null,
        skinWet: false,
        wetZones: [],
      },
      moistureConfig: null,
    },
    thermoregulation: {
      regionalThermal: Object.fromEntries(SELF_TOUCH_ZONES.map((zone) => [zone, { coldMm: 0, heatMm: 0 }])),
    },
    interoception: { sweatDampMm: 0 },
    skin: { sweatVolumeMl: 0, sweatRequestMl: 0 },
  };
}

function observe(parts, zone, extra = {}) {
  return observeBodyTouch(parts, { type: 'wardrobe', op: 'self_touch', zone, ...extra });
}

function addWorn(parts, instance) {
  parts.clothing.wardrobe[instance.instanceId] = { location: 'worn', ...instance };
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function assertCleanReceipt(receipt) {
  assertJsonValue(receipt);
  assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt);
  const json = JSON.stringify(receipt);
  assert.doesNotMatch(json, /[\d０-９]/, `receipt must be zero-digit: ${json}`);
  assert.doesNotMatch(json, FORBIDDEN, `receipt leaks internal field: ${json}`);
}

test('SELF_TOUCH_ZONES covers the 12 thermal zones and maps to Chinese labels', () => {
  assert.deepEqual([...SELF_TOUCH_ZONES], Object.keys(ZONE_LABELS));
});

test('T1/T2: regional cold/heat bands come only from regionalThermal with unknown fallback', () => {
  const warm = baselineParts();
  warm.thermoregulation.regionalThermal.chest.heatMm = 72;
  const heat = observe(warm, 'chest');
  assert.equal(heat.surface, 'skin');
  assert.deepEqual(heat.temperature, { cold: null, heat: 'marked', basis: 'regionalThermal' });
  assertCleanReceipt(heat);
  assert.doesNotMatch(heat.text, /°C/);

  const cold = baselineParts();
  cold.thermoregulation.regionalThermal.chest.coldMm = 88;
  assert.deepEqual(observe(cold, 'chest').temperature, { cold: 'strong', heat: null, basis: 'regionalThermal' });

  const neutral = baselineParts();
  assert.deepEqual(observe(neutral, 'chest').temperature, { cold: null, heat: null, basis: 'regionalThermal' });
  assert.match(observe(neutral, 'chest').text, /没有明显冷热感/);

  for (const mutate of [
    (p) => { delete p.thermoregulation; },
    (p) => { delete p.thermoregulation.regionalThermal.chest; },
    (p) => { p.thermoregulation.regionalThermal.chest.coldMm = Number.NaN; },
    (p) => { delete p.thermoregulation.regionalThermal.chest.heatMm; },
  ]) {
    const parts = baselineParts();
    parts.interoception.heatMm = 90;
    parts.interoception.coldMm = 90;
    mutate(parts);
    const result = observe(parts, 'chest');
    assert.deepEqual(result.temperature, { cold: null, heat: null, basis: 'unknown' });
    assert.match(result.text, /未知|说不准/);
    assertCleanReceipt(result);
  }
});

test('T3/T4: worn garment surface follows actual coveredZones, not garment names', () => {
  const tee = baselineParts();
  addWorn(tee, { instanceId: 'tee', templateId: 'cotton_tshirt_raccuglia2018' });
  const chest = observe(tee, 'chest');
  assert.equal(chest.surface, 'garment');
  assert.deepEqual(chest.outermost, { instanceId: 'tee', name: '纯棉短袖T恤' });
  assert.equal(chest.legacyLayer, null);
  assert.deepEqual(chest.garmentTouch, { contact: 'both', dampness: null, sticky: null, greasy: null });
  assert.equal(chest.skinMoisture, null);
  assert.match(chest.text, /干爽/);
  assertCleanReceipt(chest);

  const underwear = baselineParts();
  addWorn(underwear, { instanceId: 'top', templateId: 'underwear_top_design' });
  const shoulders = observe(underwear, 'shouldersArms');
  assert.equal(shoulders.surface, 'skin');
  assert.equal(shoulders.outermost, null);
  assert.equal(shoulders.garmentTouch, null);
  assert.ok(shoulders.skinMoisture);
  assertCleanReceipt(shoulders);

  const teeShoulders = observe(tee, 'shouldersArms');
  assert.equal(teeShoulders.surface, 'garment');
  assert.equal(teeShoulders.outermost.instanceId, 'tee');
});

test('T5: multi-layer stacks report only the actually touched outermost layer', () => {
  const layered = baselineParts();
  addWorn(layered, {
    instanceId: 'tee',
    templateId: 'cotton_tshirt_raccuglia2018',
    zoneWaterG: { chest: { sweatG: 8, rinseG: 0, otherG: 0 } },
  });
  addWorn(layered, {
    instanceId: 'jacket',
    templateId: 'jacket_design',
    zoneWaterG: { chest: { sweatG: 0, rinseG: 0, otherG: 15 } },
  });
  const outer = observe(layered, 'chest');
  assert.equal(outer.surface, 'garment');
  assert.deepEqual(outer.outermost, { instanceId: 'jacket', name: '夹克' });
  assert.deepEqual(outer.garmentTouch, { contact: 'surface', dampness: 'soaked', sticky: false, greasy: null });
  assert.equal(JSON.stringify(outer).includes('tee'), false);
  assert.equal(JSON.stringify(outer).includes('纯棉短袖T恤'), false);
  assertCleanReceipt(outer);

  const single = baselineParts();
  addWorn(single, {
    instanceId: 'tee',
    templateId: 'cotton_tshirt_raccuglia2018',
    zoneWaterG: { chest: { sweatG: 8, rinseG: 0, otherG: 0 } },
  });
  const innerAndOuter = observe(single, 'chest');
  assert.deepEqual(innerAndOuter.garmentTouch, { contact: 'both', dampness: 'wet', sticky: true, greasy: null });
  assertCleanReceipt(innerAndOuter);
});

test('T6/T7: explicit skinSurface zone water drives skin moisture and stickiness without greasy', () => {
  const sweat = baselineParts();
  sweat.clothing.skinSurface.zones.chest = { sweatG: 2, rinseG: 0, otherG: 0 };
  const damp = observe(sweat, 'chest');
  assert.equal(damp.surface, 'skin');
  assert.deepEqual(damp.skinMoisture, {
    level: 'damp', scope: 'zone', basis: 'zone_water', sticky: true, greasy: null,
  });
  assertCleanReceipt(damp);

  const rinse = baselineParts();
  rinse.clothing.skinSurface.zones.chest = { sweatG: 0, rinseG: 20, otherG: 0 };
  const soaked = observe(rinse, 'chest');
  assert.deepEqual(soaked.skinMoisture, {
    level: 'soaked', scope: 'zone', basis: 'zone_water', sticky: false, greasy: null,
  });
  assertCleanReceipt(soaked);
});

test('T8: shower wet zones are per zone and do not mark unlisted zones wet', () => {
  const parts = baselineParts();
  parts.clothing.shower = {
    active: true,
    startedAtSimSec: 0,
    endedAtSimSec: null,
    elapsedMin: 0,
    endReason: null,
    skinWet: true,
    wetZones: ['chest'],
  };
  const chest = observe(parts, 'chest');
  assert.deepEqual(chest.skinMoisture, {
    level: 'wet', scope: 'zone', basis: 'shower', sticky: null, greasy: null,
  });
  const abdomen = observe(parts, 'abdomen');
  assert.notEqual(abdomen.skinMoisture.basis, 'shower');
  assert.equal(abdomen.skinMoisture.basis, 'zero_no_water');

  const normalized = baselineParts();
  normalized.clothing.shower = { active: false, skinWet: true, wetZones: [] };
  assert.equal(observe(normalized, 'abdomen').skinMoisture.basis, 'shower');
});

test('T9: empty default skinSurface falls back to the whole-body sweat proxy and labels it', () => {
  const parts = baselineParts();
  parts.clothing.moistureConfig = null;
  parts.clothing.skinSurface = {};
  parts.interoception.sweatDampMm = 70;
  parts.skin.sweatVolumeMl = 2;
  for (const zone of ['chest', 'hands']) {
    const result = observe(parts, zone);
    assert.equal(result.surface, 'skin');
    assert.deepEqual(result.skinMoisture, {
      level: 'wet', scope: 'body', basis: 'whole_body_sweat_proxy', sticky: true, greasy: null,
    });
    assert.match(result.text, /全身/);
    assert.match(result.text, /未分区/);
    assert.doesNotMatch(result.text, /皮肤干爽/);
    assertCleanReceipt(result);
  }

  const fallback = baselineParts();
  delete fallback.interoception.sweatDampMm;
  fallback.skin.sweatVolumeMl = 6;
  const proxy = observe(fallback, 'chest');
  assert.deepEqual(proxy.skinMoisture, {
    level: 'soaked', scope: 'body', basis: 'whole_body_sweat_proxy', sticky: true, greasy: null,
  });
});

test('T10/T11/T12: untracked zones are unknown; default dry and config-mode zone zero differ', () => {
  const baseline = baselineParts();
  const hands = observe(baseline, 'hands');
  assert.deepEqual(hands.skinMoisture, {
    level: 'unknown', scope: null, basis: 'untracked', sticky: null, greasy: null,
  });
  assert.match(hands.text, /未知|说不准/);
  assertCleanReceipt(hands);

  const chest = observe(baseline, 'chest');
  assert.deepEqual(chest.skinMoisture, {
    level: 'dry', scope: 'zone', basis: 'zero_no_water', sticky: null, greasy: null,
  });

  const configured = baselineParts();
  configured.clothing.moistureConfig = { exposure: {} };
  configured.clothing.skinSurface.zones.chest = { sweatG: 0, rinseG: 0, otherG: 0 };
  configured.interoception.sweatDampMm = 70;
  const zero = observe(configured, 'chest');
  assert.deepEqual(zero.skinMoisture, {
    level: 'dry', scope: 'zone', basis: 'zone_zero', sticky: null, greasy: null,
  });
  assertCleanReceipt(zero);
});

test('T13: legacy wornLayerIds never misreport bare skin and hide once a matching worn instance exists', () => {
  const legacy = baselineParts();
  legacy.clothing.wornLayerIds = ['tshirt'];
  const teeshirt = observe(legacy, 'chest');
  assert.equal(teeshirt.surface, 'garment');
  assert.equal(teeshirt.outermost, null);
  assert.deepEqual(teeshirt.legacyLayer, { layerId: 'tshirt', name: '短袖内层' });
  assert.equal(teeshirt.garmentTouch, null);
  assert.equal(teeshirt.skinMoisture, null);
  assert.match(teeshirt.text, /未知|说不准/);
  assert.doesNotMatch(teeshirt.text, /裸露/);
  assertCleanReceipt(teeshirt);

  legacy.clothing.wornLayerIds = ['tshirt', 'jacket'];
  assert.deepEqual(observe(legacy, 'chest').legacyLayer, { layerId: 'jacket', name: '外套' });
  assert.equal(observe(legacy, 'hands').surface, 'skin');

  const wornTee = baselineParts();
  wornTee.clothing.wornLayerIds = ['tshirt'];
  addWorn(wornTee, { instanceId: 'tee', templateId: 'cotton_tshirt_raccuglia2018' });
  const covered = observe(wornTee, 'chest');
  assert.deepEqual(covered.outermost, { instanceId: 'tee', name: '纯棉短袖T恤' });
  assert.equal(covered.legacyLayer, null);
});

test('T14: accessory water zones map head/feet, and neck is never covered', () => {
  const parts = baselineParts();
  addWorn(parts, { instanceId: 'hairband', templateId: 'hairband_design' });
  addWorn(parts, { instanceId: 'socks', templateId: 'short_socks_design' });
  addWorn(parts, { instanceId: 'shoes', templateId: 'shoes_design' });

  const head = observe(parts, 'head');
  assert.equal(head.surface, 'garment');
  assert.deepEqual(head.outermost, { instanceId: 'hairband', name: '发箍' });
  assertCleanReceipt(head);

  const feet = observe(parts, 'feet');
  assert.equal(feet.surface, 'garment');
  assert.deepEqual(feet.outermost, { instanceId: 'shoes', name: '鞋' });
  assert.equal(JSON.stringify(feet).includes('socks'), false);
  assert.equal(JSON.stringify(feet).includes('短袜'), false);
  assertCleanReceipt(feet);

  assert.equal(observe(parts, 'neck').surface, 'skin');
});

test('all 12 thermal zones and 9 garment zones map through the same projection', () => {
  const parts = baselineParts();
  addWorn(parts, { instanceId: 'tee', templateId: 'cotton_tshirt_raccuglia2018' });
  addWorn(parts, { instanceId: 'tights', templateId: 'tights_uncalibrated' });
  addWorn(parts, { instanceId: 'hairband', templateId: 'hairband_design' });
  addWorn(parts, { instanceId: 'shoes', templateId: 'shoes_design' });

  for (const zone of SELF_TOUCH_ZONES) {
    const result = observe(parts, zone);
    assert.equal(result.zone, zone);
    assert.equal(result.zoneLabel, ZONE_LABELS[zone]);
    assert.equal(result.surface, GARMENT_ZONES.includes(zone) ? 'garment' : 'skin', zone);
    assertCleanReceipt(result);
  }
  assert.equal(observe(parts, 'upperBack').outermost.instanceId, 'tee');
  assert.equal(observe(parts, 'hipsThighs').outermost.instanceId, 'tights');
  assert.equal(observe(parts, 'lowerLegs').outermost.instanceId, 'tights');
  assert.equal(observe(parts, 'feet').outermost.instanceId, 'shoes');
  assert.equal(observe(parts, 'head').outermost.instanceId, 'hairband');
  for (const zone of ['face', 'neck', 'hands']) {
    const result = observe(parts, zone);
    assert.equal(result.outermost, null);
    assert.equal(result.garmentTouch, null);
  }
});

test('T15: old archive shape and empty parts never throw and stay JSON-safe across all zones', () => {
  const old = baselineParts();
  addWorn(old, { instanceId: 'tee', templateId: 'cotton_tshirt_raccuglia2018' });
  const oldResult = observe(old, 'chest');
  assert.deepEqual(oldResult.garmentTouch, { contact: 'both', dampness: null, sticky: null, greasy: null });
  assert.equal(oldResult.garmentTouch.greasy, null);

  for (const parts of [{}, { clothing: {} }, { thermoregulation: {} }, { clothing: {}, interoception: {} }]) {
    for (const zone of SELF_TOUCH_ZONES) {
      const result = observe(parts, zone);
      assert.equal(result.status, 'observed');
      assert.equal(result.op, 'self_touch');
      if (zone !== 'chest' && zone !== 'abdomen' && zone !== 'upperBack' && zone !== 'lowerBack'
        && zone !== 'shouldersArms' && zone !== 'hipsThighs' && zone !== 'lowerLegs') {
        assert.equal(result.skinMoisture.level, 'unknown');
      }
      assert.deepEqual(result.temperature, { cold: null, heat: null, basis: 'unknown' });
      assert.match(result.text, /未知|说不准/);
      assertCleanReceipt(result);
    }
  }
});

test('validation rejects missing/invalid zones with allowed zone hints and ignores extra fields', () => {
  const parts = baselineParts();
  for (const action of [
    null,
    {},
    { op: 'self_touch' },
    { op: 'self_touch', zone: 'elbow' },
    { op: 'self_touch', zone: 'Chest' },
    { op: 'self_touch', zone: 12 },
    { op: 'touch', zone: 'chest' },
  ]) {
    assert.throws(() => observeBodyTouch(parts, action), /zone|op|动作/);
  }
  assert.throws(
    () => observeBodyTouch(parts, { op: 'self_touch', zone: 'elbow' }),
    /允许：chest, abdomen, upperBack, lowerBack, shouldersArms, hipsThighs, lowerLegs, head, face, neck, hands, feet/,
  );
  const ignored = observe(parts, 'chest', { instanceId: 'not-a-real-garment', includeCatalog: true });
  assert.equal(ignored.zone, 'chest');
});

test('projection is pure: deep-frozen input is untouched and repeated calls are identical', () => {
  const parts = baselineParts();
  addWorn(parts, {
    instanceId: 'tee',
    templateId: 'cotton_tshirt_raccuglia2018',
    zoneWaterG: { chest: { sweatG: 3, rinseG: 0, otherG: 0 } },
  });
  parts.clothing.shower = { active: true, skinWet: true, wetZones: ['abdomen'] };
  parts.clothing.skinSurface.zones.hipsThighs = { sweatG: 1, rinseG: 0, otherG: 0 };
  parts.thermoregulation.regionalThermal.head = { coldMm: 44, heatMm: 0 };
  parts.clothing.wornLayerIds = ['jacket'];
  const before = JSON.stringify(parts);
  deepFreeze(parts);
  for (const zone of SELF_TOUCH_ZONES) {
    const first = observe(parts, zone);
    const second = observe(parts, zone);
    assert.deepEqual(first, second);
    assertCleanReceipt(first);
  }
  assert.equal(JSON.stringify(parts), before);
});
