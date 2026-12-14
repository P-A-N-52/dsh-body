// 局部冷热与全身热平衡（task 4）：分区体感、逐件热阻桥接、冷热暴露记录。
// 全部数值是工程回放（design 参数），不是人体协议对照。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertJsonValue } from '../json-safe.js';
import {
  THERMAL_ZONES,
  stepRegionalThermal,
} from '../lib/regional-thermal.js';
import { resolveGarmentThermal } from '../lib/wardrobe-thermal.js';
import { createGarmentInstance } from '../lib/wardrobe.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/brain/thermoregulation.ts';
import { startGateway } from '../gateway.js';
import { act, startFullBody } from '../test-support/wardrobe.mjs';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';

const parameterFile = JSON.parse(readFileSync(new URL(
  '../organs/human-organs/brain/thermoregulation.parameters.json', import.meta.url,
), 'utf8'));

// ---- helpers ---------------------------------------------------------------

function wornGarment(instanceId, templateId, water = {}) {
  const instance = createGarmentInstance({ instanceId, templateId, location: 'worn' });
  for (const [zone, patch] of Object.entries(water)) {
    if (instance.zoneWaterG[zone]) Object.assign(instance.zoneWaterG[zone], patch);
  }
  return instance;
}

function clothingState({ garments = [], wornLayerIds = [], skinZones = {} } = {}) {
  const wardrobe = Object.fromEntries(garments.map((g) => [g.instanceId, g]));
  const zones = {};
  for (const [zone, water] of Object.entries(skinZones)) {
    zones[zone] = { sweatG: 0, rinseG: 0, otherG: 0, ...water };
  }
  return {
    wornLayerIds,
    wardrobe,
    skinSurface: { zones, odor: null },
    moistureConfig: null,
  };
}

function climate(overrides = {}) {
  return {
    airTemperatureC: 25,
    relativeHumidityPct: 50,
    indoor: null,
    outdoor: null,
    exposure: { environment: 'indoor', rainSheltered: null },
    ...overrides,
  };
}

function round({ state, bloodOxygen, skin, sleep, climate: climatePart, clothing, physicalActivity, wallTimeMs, dt = 60, simulatedSeconds = 60, writes = [] } = {}) {
  heartbeat({
    read: (partId) => {
      if (partId === 'thermoregulation') return state;
      if (partId === 'bloodOxygen') return bloodOxygen ?? { oxygenConsumptionMlMin: 250 };
      if (partId === 'skin') return skin ?? { sweatVolumeMl: 0 };
      if (partId === 'sleep') return sleep;
      if (partId === 'climate') return climatePart;
      if (partId === 'clothing') return clothing;
      if (partId === 'physicalActivity') return physicalActivity;
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds,
    ...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
    write: (next) => { writes.push(next); },
    notify: () => { throw new Error('thermoregulation must not notify'); },
    transfer: () => { throw new Error('thermoregulation must not transfer'); },
  });
  return writes[writes.length - 1];
}

// 推进若干轮，返回最后一轮写出的完整状态。
function driveRounds(rounds, initialRound) {
  let state;
  let last;
  for (let i = 0; i < rounds; i++) {
    last = round({ ...initialRound, state, simulatedSeconds: 60 * (i + 1) });
    state = last;
  }
  return last;
}

// ---- contract --------------------------------------------------------------

test('regional thermal zone keys cover the seven skin zones plus head, face, neck, hands and feet', () => {
  assert.deepEqual(THERMAL_ZONES, [
    'chest', 'abdomen', 'upperBack', 'lowerBack', 'shouldersArms', 'hipsThighs', 'lowerLegs',
    'head', 'face', 'neck', 'hands', 'feet',
  ]);
});

test('contract exports include regionalThermal and thermalExposure fields', () => {
  assert.equal(id, 'thermoregulation');
  assert.deepEqual(actionTypes, []);
  assert.equal(fields.regionalThermal.unit, 'record');
  assert.equal(fields.thermalExposure.unit, 'record');
  assertJsonValue(initialState);
});

test('per-garment dry resistance parameters exist for all garment templates except hairband', () => {
  const ids = Object.fromEntries(parameterFile.parameters.map((p) => [p.id, p]));
  for (const templateId of [
    'cotton_tshirt_raccuglia2018', 'polyester_sport_shirt_raccuglia2018', 'blend_tshirt_uncalibrated', 'jacket_design',
    'blend_long_sleeve_uncalibrated', 'hoodie_uncalibrated', 'denim_jeans_uncalibrated',
    'bodystocking_footed_thin_design', 'tights_uncalibrated', 'tights_fleece_design',
    'underwear_top_design', 'short_socks_design', 'shoes_design',
  ]) {
    const key = `thermoregulation.garmentResistance.${templateId}`;
    assert.ok(ids[key], `${key} must be declared`);
    assert.equal(typeof ids[key].value, 'number', `${key} must carry a design default`);
    assert.equal(ids[key].status, 'design');
  }
  // 完全缺参照的条目仍是 null（unknown），不是 0。
  assert.equal(ids['thermoregulation.garmentResistance.hairband_design'].value, null);
  assert.equal(ids['thermoregulation.garmentResistance.hairband_design'].status, 'unset');
});

// ---- pure dry-path resolution ----------------------------------------------

test('all worn garments and uncovered legacy layers unify onto the resistance path without double counting', () => {
  const garments = [
    wornGarment('tee', 'cotton_tshirt_raccuglia2018'),
    wornGarment('jk', 'jacket_design'),
    wornGarment('jeans', 'denim_jeans_uncalibrated'),
  ];
  const resolved = resolveGarmentThermal({
    wardrobe: Object.fromEntries(garments.map((g) => [g.instanceId, g])),
    wornLayerIds: ['tshirt', 'jacket'],
    resistances: {
      denim_jeans_uncalibrated: 0.05,
      jacket_design: 0.065,
      cotton_tshirt_raccuglia2018: 0.015,
    },
  });
  // tee 和 jk 已在 wardrobe 中存在，wornLayerIds 里的 'tshirt'/'jacket' 不得重复计入。
  assert.equal(resolved.instances.length, 3);
  const tee = resolved.instances.find((entry) => entry.instanceId === 'tee');
  const jk = resolved.instances.find((entry) => entry.instanceId === 'jk');
  const jeans = resolved.instances.find((entry) => entry.instanceId === 'jeans');
  assert.equal(tee.path, 'resistance');
  assert.equal(jk.path, 'resistance');
  assert.equal(jeans.path, 'resistance');
  assert.equal(tee.resistanceWholeBodyM2KW, 0.015);
  assert.equal(jk.resistanceWholeBodyM2KW, 0.065);
  assert.equal(jeans.resistanceWholeBodyM2KW, 0.05);
  assert.ok(Math.abs(resolved.sumResistanceM2KW - 0.13) < 1e-12);

  // 无对应在穿实例的抽象 layerId 仍按虚拟层计入一次。
  const bareLayer = resolveGarmentThermal({
    wardrobe: {},
    wornLayerIds: ['tshirt'],
    resistances: { cotton_tshirt_raccuglia2018: 0.015 },
  });
  assert.equal(bareLayer.instances.length, 1);
  assert.equal(bareLayer.instances[0].instanceId, 'layer:tshirt');
  assert.equal(bareLayer.instances[0].isBareLayer, true);
  assert.equal(bareLayer.sumResistanceM2KW, 0.015);
});

test('a bodystocking spanning four slots contributes its resistance exactly once', () => {
  const garment = wornGarment('bs', 'bodystocking_footed_thin_design');
  const resolved = resolveGarmentThermal({
    wardrobe: { bs: garment },
    wornLayerIds: [],
    resistances: { bodystocking_footed_thin_design: 0.02 },
  });
  assert.equal(resolved.instances.length, 1);
  assert.equal(resolved.sumResistanceM2KW, 0.02);
  assert.equal(resolved.instances[0].countedOnce, true);
});

test('missing resistance keys report the garment as unknown instead of fabricating a value', () => {
  const garment = wornGarment('hoodie', 'hoodie_uncalibrated');
  const resolved = resolveGarmentThermal({
    wardrobe: { hoodie: garment },
    wornLayerIds: [],
    resistances: {}, // 老 v3 冻结快照没有任何 garmentResistance 键
  });
  assert.equal(resolved.instances[0].path, 'unknown');
  assert.equal(resolved.instances[0].resistanceWholeBodyM2KW, null);
  assert.equal(resolved.sumResistanceM2KW, 0);
  assert.deepEqual(resolved.unknownInstanceIds, ['hoodie']);
});

// ---- bare legacy heat balance stays bit-for-bit ----------------------------

test('bare body in still air keeps the bare heat balance bit-for-bit', () => {
  const written = round({ state: { coreTemperatureC: 37 }, climate: climate() });
  const restingLoss = 0.104167 * 12;
  assert.ok(Math.abs(written.coreTemperatureC - (37 + (1.25 - restingLoss) / 60)) < 1e-12);
  assert.equal(written.heatBalance.dryExchangeMultiplier, 1);
  assert.equal(written.heatBalance.windFactor, 1);
  assert.equal(written.heatBalance.garmentThermal.mode, 'bare');
  assert.equal(written.heatBalance.garmentThermal.sumResistanceM2KW, 0);
});

test('tshirt and jacket unify dry thermal resistance while preserving separate evaporation multipliers', () => {
  const clothing = clothingState({
    garments: [wornGarment('tee', 'cotton_tshirt_raccuglia2018'), wornGarment('jk', 'jacket_design')],
    wornLayerIds: ['tshirt', 'jacket'],
  });
  const written = round({
    state: { coreTemperatureC: 38 },
    climate: climate({ airTemperatureC: 16 }),
    clothing,
  });
  const heat = written.heatBalance;
  const expectedDryMult = 1 / (
    1 + (heat.baseConductanceKcalMinPerC + heat.vasodilationConductanceKcalMinPerC)
    * (4184 / 60) * 0.08 / heat.garmentThermal.bodySurfaceAreaM2
  );
  assert.ok(Math.abs(heat.dryExchangeMultiplier - expectedDryMult) < 1e-12);
  assert.ok(Math.abs(heat.evaporationMultiplier - 0.36) < 1e-12);
  assert.equal(heat.garmentThermal.mode, 'resistance');
  assert.ok(Math.abs(heat.garmentThermal.sumResistanceM2KW - 0.08) < 1e-12);
  assert.equal(heat.garmentThermal.contributions.length, 2);
});

test('only legacy moisture replay keeps the original whole-body multiplier for a wet shirt', () => {
  const clothing = clothingState({
    garments: [wornGarment('tee', 'cotton_tshirt_raccuglia2018', { chest: { sweatG: 20 } })],
    wornLayerIds: ['tshirt'],
  });
  const heat = moistureConfig => round({ climate: climate(), clothing: { ...clothing, moistureConfig } });
  const dry = round({ climate: climate(), clothing: clothingState({ wornLayerIds: ['tshirt'] }) });
  const replay = heat({ zoneWeights: { chest: 1 }, coveredBodyAreaFraction: 0.5 });
  assert.ok(replay.regionalThermal.chest.wetness > 0);
  assert.equal(replay.heatBalance.dryHeatLossKcal, dry.heatBalance.dryHeatLossKcal);
  for (const config of [null, { exposure: {} }]) {
    assert.ok(heat(config).heatBalance.dryHeatLossKcal > dry.heatBalance.dryHeatLossKcal);
  }
});

// ---- zero gradient and sign ------------------------------------------------

test('zero gradient yields zero dry loss and hot air yields signed heat gain', () => {
  const zero = round({ state: { coreTemperatureC: 25 }, climate: climate({ airTemperatureC: 25 }) });
  assert.equal(zero.heatBalance.dryHeatLossKcal, 0);
  const hot = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 42 }) });
  assert.ok(hot.heatBalance.dryHeatLossKcal < 0, 'hot air must add heat with a signed budget');
});

// ---- resistance bridge -----------------------------------------------------

test('explicit garment resistance bridges conductance in series and slows cooling', () => {
  const jeans = clothingState({ garments: [wornGarment('jeans', 'denim_jeans_uncalibrated')], wornLayerIds: [] });
  const bare = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 10 }), clothing: clothingState() });
  const dressed = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 10 }), clothing: jeans });
  assert.equal(dressed.heatBalance.garmentThermal.mode, 'resistance');
  assert.ok(dressed.heatBalance.dryHeatLossKcal < bare.heatBalance.dryHeatLossKcal,
    `clothed dry loss ${dressed.heatBalance.dryHeatLossKcal} < bare ${bare.heatBalance.dryHeatLossKcal}`);
  // 桥接算式审计字段齐全。
  const audit = dressed.heatBalance.garmentThermal;
  assert.ok(audit.bodySurfaceAreaM2 > 1.5 && audit.bodySurfaceAreaM2 < 2.2);
  assert.ok(audit.contributions.some((entry) => entry.instanceId === 'jeans'));
});

test('layering thin tights under fleece tights loses less heat than either alone', () => {
  // 薄/厚叠穿在占槽上互斥——用显式实例直接构造老档兼容的同穿快照。
  const thin = clothingState({ garments: [wornGarment('t', 'tights_uncalibrated')] });
  const fleece = clothingState({ garments: [wornGarment('f', 'tights_fleece_design')] });
  const both = clothingState({ garments: [wornGarment('t', 'tights_uncalibrated'), wornGarment('f', 'tights_fleece_design')] });
  const options = { state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 5 }) };
  const lossThin = round({ ...options, clothing: thin }).heatBalance.dryHeatLossKcal;
  const lossFleece = round({ ...options, clothing: fleece }).heatBalance.dryHeatLossKcal;
  const lossBoth = round({ ...options, clothing: both }).heatBalance.dryHeatLossKcal;
  assert.ok(lossFleece < lossThin, 'fleece tights insulate more than thin tights');
  assert.ok(lossBoth < lossFleece, 'layering must reduce dry loss further');
  const audit = round({ ...options, clothing: both }).heatBalance.garmentThermal;
  assert.equal(audit.contributions.length, 2, 'each garment counted once');
});

test('warmer clothing also slows dry heat gain in hot air (signed bridge)', () => {
  const jeans = clothingState({ garments: [wornGarment('jeans', 'denim_jeans_uncalibrated')] });
  const bare = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 45 }), clothing: clothingState() });
  const dressed = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 45 }), clothing: jeans });
  assert.ok(bare.heatBalance.dryHeatLossKcal < 0);
  assert.ok(dressed.heatBalance.dryHeatLossKcal < 0);
  assert.ok(dressed.heatBalance.dryHeatLossKcal > bare.heatBalance.dryHeatLossKcal,
    'same signed gradient, smaller magnitude when insulated');
});

// ---- regional sensation ----------------------------------------------------

test('regional coldMm/heatMm exist for all zones in 0-100 including abdomen, hands, feet and head', () => {
  const written = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 5 }) });
  assert.ok(written.regionalThermal);
  for (const zone of THERMAL_ZONES) {
    const entry = written.regionalThermal[zone];
    assert.ok(entry, `${zone} must exist`);
    assert.ok(entry.coldMm >= 0 && entry.coldMm <= 100, `${zone}.coldMm in range: ${entry.coldMm}`);
    assert.ok(entry.heatMm >= 0 && entry.heatMm <= 100, `${zone}.heatMm in range`);
    assert.ok(Number.isFinite(entry.skinTemperatureC));
  }
});

test('exposed abdomen feels colder than covered abdomen (spec acceptance)', () => {
  const options = { climate: climate({ airTemperatureC: 10 }) };
  const exposed = driveRounds(30, { ...options, clothing: clothingState() }).regionalThermal;
  const covered = driveRounds(30, {
    ...options,
    clothing: clothingState({ garments: [wornGarment('ls', 'blend_long_sleeve_uncalibrated')] }),
  }).regionalThermal;
  assert.ok(exposed.abdomen.coldMm > covered.abdomen.coldMm,
    `${exposed.abdomen.coldMm} > ${covered.abdomen.coldMm}`);
  assert.ok(exposed.abdomen.skinTemperatureC < covered.abdomen.skinTemperatureC);
});

test('bare hands cool faster and feel colder than a covered trunk in the same cold air', () => {
  const written = driveRounds(20, {
    climate: climate({ airTemperatureC: 0 }),
    clothing: clothingState({
      garments: [
        wornGarment('ls', 'blend_long_sleeve_uncalibrated'),
        wornGarment('jeans', 'denim_jeans_uncalibrated'),
      ],
    }),
  }).regionalThermal;
  assert.ok(written.hands.skinTemperatureC < written.chest.skinTemperatureC);
  assert.ok(written.hands.coldMm > written.chest.coldMm,
    `hands ${written.hands.coldMm} > chest ${written.chest.coldMm}`);
  assert.ok(written.chest.coldMm > 0, 'covered chest still feels some cold at 0 °C');
});

test('thin black tights feel colder than fleece tights on the legs; bare coldest', () => {
  const options = { climate: climate({ airTemperatureC: 5 }) };
  const bare = driveRounds(30, { ...options, clothing: clothingState() }).regionalThermal;
  const thin = driveRounds(30, { ...options, clothing: clothingState({ garments: [wornGarment('t', 'tights_uncalibrated')] }) }).regionalThermal;
  const fleece = driveRounds(30, { ...options, clothing: clothingState({ garments: [wornGarment('f', 'tights_fleece_design')] }) }).regionalThermal;
  assert.ok(bare.hipsThighs.coldMm > thin.hipsThighs.coldMm);
  assert.ok(thin.hipsThighs.coldMm > fleece.hipsThighs.coldMm,
    `${thin.hipsThighs.coldMm} > ${fleece.hipsThighs.coldMm}`);
});

test('wet clothing feels colder than the same garment dry (wet audit is visible)', () => {
  const options = { climate: climate({ airTemperatureC: 10 }) };
  const dry = driveRounds(30, {
    ...options,
    clothing: clothingState({ garments: [wornGarment('jeans', 'denim_jeans_uncalibrated')] }),
  }).regionalThermal;
  const wet = driveRounds(30, {
    ...options,
    clothing: clothingState({
      garments: [wornGarment('jeans', 'denim_jeans_uncalibrated', {
        hipsThighs: { otherG: 30 }, lowerLegs: { otherG: 20 },
      })],
    }),
  }).regionalThermal;
  assert.ok(wet.hipsThighs.coldMm > dry.hipsThighs.coldMm,
    `${wet.hipsThighs.coldMm} > ${dry.hipsThighs.coldMm}`);
  assert.ok(wet.hipsThighs.wetness > 0);
  assert.equal(dry.hipsThighs.wetness, 0);
  assert.ok(Array.isArray(wet.hipsThighs.wetGarments) && wet.hipsThighs.wetGarments.length === 1);
});

test('a humid-hot zone feels heat; dry air at same temperature feels less', () => {
  const muggy = driveRounds(15, {
    climate: climate({ airTemperatureC: 38, relativeHumidityPct: 95 }),
    clothing: clothingState(),
    skin: { sweatVolumeMl: 5 },
  }).regionalThermal;
  const dryHeat = driveRounds(15, {
    climate: climate({ airTemperatureC: 38, relativeHumidityPct: 20 }),
    clothing: clothingState(),
    skin: { sweatVolumeMl: 5 },
  }).regionalThermal;
  assert.ok(muggy.chest.heatMm > 0, 'hot humid air feels hot on the chest');
  assert.ok(muggy.chest.heatMm >= dryHeat.chest.heatMm);
});

test('skin zone wetness cools the skin feel even when air is mild', () => {
  const wetSkin = driveRounds(10, {
    climate: climate({ airTemperatureC: 22, relativeHumidityPct: 40 }),
    clothing: clothingState({ skinZones: { abdomen: { otherG: 15 } } }),
  }).regionalThermal;
  const drySkin = driveRounds(10, {
    climate: climate({ airTemperatureC: 22, relativeHumidityPct: 40 }),
    clothing: clothingState(),
  }).regionalThermal;
  assert.ok(wetSkin.abdomen.skinTemperatureC < drySkin.abdomen.skinTemperatureC);
  assert.ok(wetSkin.abdomen.coldMm > drySkin.abdomen.coldMm);
});

// ---- wind / activity / solar inputs -----------------------------------------

test('outdoor exposed wind increases whole-body evaporation capacity and is audited', () => {
  const windyClimate = climate({
    airTemperatureC: 30,
    relativeHumidityPct: 50,
    exposure: { environment: 'outdoor_exposed', rainSheltered: false },
    outdoor: {
      temperature2mC: 30,
      relativeHumidity2mPct: 50,
      windSpeed10mMs: 8,
      windReferenceHeightM: 10,
      precipitationMm: null,
      stale: false,
    },
  });
  const still = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 30 }), skin: { sweatVolumeMl: 3 } });
  const windy = round({ state: { coreTemperatureC: 37 }, climate: windyClimate, skin: { sweatVolumeMl: 3 } });
  assert.ok(windy.heatBalance.windFactor > 1);
  assert.ok(windy.heatBalance.evaporationLimitMl > still.heatBalance.evaporationLimitMl);
  assert.equal(windy.thermalExposure.inputs.windSpeed10mMs, 8);
  // 室内或缺观测时风修正为 null 且不改变热账。
  assert.equal(still.heatBalance.windFactor, 1);
  assert.equal(still.thermalExposure.inputs.windSpeed10mMs, null);
  // 日晒输入不存在：明确记 null 语义，不虚构。
  assert.equal(windy.thermalExposure.inputs.solarInputAvailable, false);
});

test('exercise raises core temperature through oxygen consumption as before', () => {
  const resting = driveRounds(10, { climate: climate(), clothing: clothingState() });
  const active = driveRounds(10, {
    climate: climate(), clothing: clothingState(),
    bloodOxygen: { oxygenConsumptionMlMin: 1500 },
    physicalActivity: { remainingExerciseMin: 60, intensity: 0.8 },
  });
  assert.ok(active.coreTemperatureC > resting.coreTemperatureC);
  assert.equal(active.heatBalance.activityIntensity, 0.8);
  assert.equal(resting.heatBalance.activityIntensity, null);
});

// ---- dynamics: rewarming lag and recovery -----------------------------------

function coldThenWarm({ clothing, coldRounds = 30, warmRounds = 30 }) {
  const history = [];
  let state;
  const step = (climatePart, seconds) => {
    const written = round({
      state,
      climate: climatePart,
      clothing,
      simulatedSeconds: seconds,
    });
    history.push(written);
    state = written;
  };
  for (let i = 0; i < coldRounds; i++) step(climate({ airTemperatureC: 5 }), 60 * (i + 1));
  for (let i = 0; i < warmRounds; i++) step(climate({ airTemperatureC: 25 }), 60 * (coldRounds + i + 1));
  return history;
}

test('after returning to warm air, skin and sensations recover gradually rather than jumping', () => {
  const history = coldThenWarm({ clothing: clothingState() });
  const switchIndex = 30;
  const atSwitch = history[switchIndex - 1].regionalThermal;
  const firstWarm = history[switchIndex].regionalThermal;
  // 皮温一阶滞后：回到 25 °C 的第一轮仍明显低于稳态，不瞬跳。
  assert.ok(firstWarm.hands.skinTemperatureC < 27,
    `rewarming lag: hands ${firstWarm.hands.skinTemperatureC}`);
  assert.ok(firstWarm.hands.skinTemperatureC > atSwitch.hands.skinTemperatureC,
    'but already recovering');
  // 回暖后冷感逐轮下降（恢复可审计）。
  const late = history[history.length - 1].regionalThermal;
  assert.ok(late.hands.coldMm < firstWarm.hands.coldMm);
  assert.ok(late.chest.coldMm < firstWarm.chest.coldMm);
});

test('core and air trends are recorded honestly around a warming switch', () => {
  const history = coldThenWarm({ clothing: clothingState() });
  const firstWarm = history[30];
  assert.ok(typeof firstWarm.thermalExposure.coreTrendCPerMin === 'number');
  assert.ok(typeof firstWarm.thermalExposure.airTrendCPerMin === 'number');
  assert.ok(firstWarm.thermalExposure.airTrendCPerMin > 0, 'air warmed');
  assert.equal(firstWarm.thermalExposure.startCoreC, firstWarm.heatBalance.coreTemperatureStartC);
  assert.equal(firstWarm.thermalExposure.endCoreC, firstWarm.coreTemperatureC);
});

test('hot-humid then cooling records turning honestly in the exposure segments', () => {
  const history = [];
  let state;
  const step = (climatePart, seconds) => {
    const written = round({ state, climate: climatePart, clothing: clothingState(), simulatedSeconds: seconds });
    history.push(written);
    state = written;
  };
  for (let i = 0; i < 10; i++) step(climate({ airTemperatureC: 38, relativeHumidityPct: 90 }), 60 * (i + 1));
  for (let i = 0; i < 10; i++) step(climate({ airTemperatureC: 22, relativeHumidityPct: 50 }), 60 * (10 + i + 1));
  const exposure = history[history.length - 1].thermalExposure;
  assert.ok(exposure.lastSegmentEnd);
  assert.equal(exposure.lastSegmentEnd.endReason, 'environment_changed');
  assert.ok(exposure.lastSegmentEnd.durationSec >= 540 && exposure.lastSegmentEnd.durationSec <= 660);
  assert.equal(exposure.currentSegment.environment, 'indoor');
});

// ---- thermal exposure accounting ---------------------------------------------

test('exposure segments accumulate duration with min/max air temperature', () => {
  const written = driveRounds(5, { climate: climate({ airTemperatureC: 18 }), clothing: clothingState() });
  const exposure = written.thermalExposure;
  assert.equal(exposure.currentSegment.durationSec, 300);
  assert.equal(exposure.currentSegment.startAirTemperatureC, 18);
  assert.equal(exposure.currentSegment.maxAirTemperatureC, 18);
  assert.equal(exposure.currentSegment.minAirTemperatureC, 18);
  // 缺空气舒适带：同侧秒数与定侧为 null，时长照计。
  assert.equal(exposure.side, null);
  assert.equal(exposure.sameSideContinuousSec, null);
});

// ---- wet-sweat payment separation --------------------------------------------

test('produced sweat and evaporation-limited sweat stay separately auditable', () => {
  const written = round({
    state: { coreTemperatureC: 38 },
    climate: climate({ airTemperatureC: 34, relativeHumidityPct: 95 }),
    skin: { sweatVolumeMl: 4 },
  });
  assert.equal(written.heatBalance.paidSweatMl, 4);
  assert.ok(written.heatBalance.evaporatedSweatMl < 4);
  assert.ok(Math.abs(
    written.heatBalance.paidSweatMl - written.heatBalance.evaporatedSweatMl - written.heatBalance.unevaporatedSweatMl,
  ) < 1e-12);
});

// ---- state hygiene -----------------------------------------------------------

test('written state stays JSON-safe in dressed, wet and windy scenarios', () => {
  const written = round({
    state: { coreTemperatureC: 37.5 },
    climate: climate({
      airTemperatureC: 8,
      exposure: { environment: 'outdoor_exposed', rainSheltered: false },
      outdoor: { windSpeed10mMs: 5, stale: false },
    }),
    clothing: clothingState({
      garments: [
        wornGarment('bs', 'bodystocking_footed_thin_design', { lowerLegs: { sweatG: 4 } }),
        wornGarment('jk', 'jacket_design'),
      ],
      wornLayerIds: ['jacket'],
      skinZones: { abdomen: { otherG: 3 } },
    }),
    skin: { sweatVolumeMl: 1 },
  });
  assertJsonValue(written);
  assert.deepEqual(JSON.parse(JSON.stringify(written)), written);
});

test('lib stepRegionalThermal is deterministic and clamped', () => {
  const params = {
    zones: Object.fromEntries(THERMAL_ZONES.map((zone) => [zone, {
      neutralC: 33, bandHalfC: 1, tauMin: 10, sensitivity: 1,
    }])),
    sensationGainMmPerC: 20,
    bareSurfaceResistanceM2KW: 0.1,
    tissueResistanceM2KW: 0.04,
    windGainPerMs: 0.15,
    wetRetentionAtSaturation: 0.4,
    garmentWetnessSaturationGPerM2: 100,
    skinWaterSaturationG: 5,
    wetSkinEvapCoolingMaxC: 2,
    vpdReferenceKpa: 2,
    extremityTissueResistanceWarmM2KW: 0.05,
    extremityTissueResistanceColdM2KW: 0.22,
    extremityVasomotorAirMinC: 15,
    extremityVasomotorAirMaxC: 28,
  };
  const zones = stepRegionalThermal({
    previous: null,
    coreTemperatureC: 37,
    airTemperatureC: -20,
    zoneInputs: {},
    dtMin: 1,
    params,
    comfortBand: null,
  });
  for (const zone of THERMAL_ZONES) {
    assert.ok(zones[zone].coldMm >= 0 && zones[zone].coldMm <= 100);
    assert.ok(zones[zone].heatMm >= 0 && zones[zone].heatMm <= 100);
    assert.ok(Number.isFinite(zones[zone].skinTemperatureC));
  }
});

// ---- gateway integration -----------------------------------------------------

test('real gateway: regional sensation continues across restart with the same archive', async (t) => {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({ wallTimeMs: 0, parts: {} }),
    parameters: { 'thermoregulation.circadianAmplitudeC': 0 },
  }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const method of ['log', 'error', 'warn']) {
    try { t.mock.method(console, method, () => {}); } catch { /* already mocked */ }
  }
  const options = {
    manifestPath: fileURLToPath(new URL('../body-modules.json', import.meta.url)),
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  };
  let gateway = startGateway(options);
  t.after(async () => { await gateway.stop().catch(() => {}); });
  await gateway.ready;

  await gateway.tick();
  act(gateway, { id: 'cold-room', type: 'set_environment', airTemperatureC: 8, relativeHumidityPct: 50 });
  act(gateway, { id: 'add-jeans', type: 'wardrobe', op: 'add', templateId: 'denim_jeans_uncalibrated', instanceId: 'jeans', location: 'worn' });
  for (let i = 0; i < 8; i++) await gateway.tick();
  const before = gateway.getState().parts.thermoregulation;
  assert.ok(before.regionalThermal.hands.coldMm > 0, 'cold room makes hands cold');
  assert.ok(before.regionalThermal.hands.coldMm > before.regionalThermal.hipsThighs.coldMm,
    `bare hands ${before.regionalThermal.hands.coldMm} colder than jeans-covered thighs ${before.regionalThermal.hipsThighs.coldMm}`);
  assert.ok(before.regionalThermal.abdomen.coldMm >= 0);
  await gateway.stop();

  gateway = startGateway(options);
  await gateway.ready;
  const restored = gateway.getState().parts.thermoregulation;
  assert.deepEqual(restored.regionalThermal, before.regionalThermal, 'archive round-trips regional state');
  for (let i = 0; i < 4; i++) await gateway.tick();
  const after = gateway.getState().parts.thermoregulation;
  // 重启后续算而不是重置：皮温从存档值继续接近目标，不跳回中性点。
  assert.ok(Math.abs(after.regionalThermal.hands.skinTemperatureC - restored.regionalThermal.hands.skinTemperatureC) < 3,
    'skin temperature continues rather than resetting');
  assert.ok(after.thermalExposure.currentSegment.durationSec > before.thermalExposure.currentSegment.durationSec,
    'segment duration keeps accumulating after restart');
});

test('real gateway: comfort band drives same-side exposure seconds', async (t) => {
  const seed = {
    ...checkpoint({ wallTimeMs: 0, parts: {} }),
    parameters: {
      'thermoregulation.circadianAmplitudeC': 0,
      'thermoregulation.ambientComfortMinC': 19,
      'thermoregulation.ambientComfortMaxC': 26,
    },
  };
  const { gateway } = await startFullBody(t, { seed });
  await gateway.tick();
  act(gateway, { id: 'cold', type: 'set_environment', airTemperatureC: 10, relativeHumidityPct: 50 });
  for (let i = 0; i < 5; i++) await gateway.tick();
  let exposure = gateway.getState().parts.thermoregulation.thermalExposure;
  assert.equal(exposure.side, 'cold');
  assert.ok(exposure.sameSideContinuousSec >= 240, `same-side seconds accumulate: ${exposure.sameSideContinuousSec}`);
  // 换到另一个仍然偏冷的环境：同侧继续累计。
  act(gateway, { id: 'colder', type: 'set_environment', airTemperatureC: 5, relativeHumidityPct: 50 });
  for (let i = 0; i < 3; i++) await gateway.tick();
  exposure = gateway.getState().parts.thermoregulation.thermalExposure;
  assert.equal(exposure.side, 'cold');
  assert.ok(exposure.sameSideContinuousSec >= 420, `continuous across segments: ${exposure.sameSideContinuousSec}`);
  // 回到舒适带内：同侧计时归零。
  act(gateway, { id: 'warm', type: 'set_environment', airTemperatureC: 22, relativeHumidityPct: 50 });
  for (let i = 0; i < 2; i++) await gateway.tick();
  exposure = gateway.getState().parts.thermoregulation.thermalExposure;
  assert.equal(exposure.side, 'neutral');
  assert.equal(exposure.sameSideContinuousSec, 0);
  // 末梢冷缩代理在有舒适带时是布尔值；缺带的默认身体为 null（见单元用例）。
  const vasoconstriction = gateway.getState().parts.thermoregulation.regionalThermal.hands.vasoconstriction;
  assert.ok(vasoconstriction === true || vasoconstriction === false);
});

test('unit driver without a comfort band leaves vasoconstriction null on extremities', () => {
  const written = round({ state: { coreTemperatureC: 37 }, climate: climate({ airTemperatureC: 5 }), clothing: clothingState() });
  assert.equal(written.regionalThermal.hands.vasoconstriction, null);
  assert.equal(written.regionalThermal.feet.vasoconstriction, null);
  assert.equal(written.regionalThermal.chest.vasoconstriction, null);
});

test('real gateway: explicit null resistance override still marks a garment unknown instead of falling back', async (t) => {
  const seed = {
    ...checkpoint({ wallTimeMs: 0, parts: {} }),
    parameters: {
      'thermoregulation.circadianAmplitudeC': 0,
      'thermoregulation.garmentResistance.hoodie_uncalibrated': null,
    },
  };
  const { gateway } = await startFullBody(t, { seed });
  act(gateway, { id: 'seed', type: 'wardrobe', op: 'seed_starter' });
  act(gateway, { id: 'wear', type: 'wardrobe', op: 'wear', instanceId: 'starter-hoodie' });
  await gateway.tick();
  await gateway.tick();
  const audit = gateway.getState().parts.thermoregulation.heatBalance.garmentThermal;
  assert.equal(audit.sumResistanceM2KW, 0);
  assert.deepEqual(audit.unknownInstanceIds, ['starter-hoodie']);
});
