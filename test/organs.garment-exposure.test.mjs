import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { act, now, startFullBody } from '../test-support/wardrobe.mjs';
import { createBody } from '../gateway/creation.js';
import { createGarmentInstance, summarizeGarmentInstance, normalizeGarmentInstance } from '../lib/wardrobe.js';
import {
  RACCUGLIA_DESIGN_SCENARIO_INPUTS,
  runRaccuglia2018Verification,
  runSingleGarmentReplay,
  sweatConservationErrorG,
} from '../tools/verify-raccuglia-2018-clothing.mjs';
import { createRecordedWeatherSnapshot, toOutdoorWeatherAction } from '../lib/weather.js';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';
import { buildControlCreationSpec } from '../tools/verify-m6-insulin-response.mjs';

function garment(gateway, instanceId) {
  return gateway.getState().parts.clothing.wardrobe[instanceId];
}

function summary(gateway, instanceId) {
  return summarizeGarmentInstance(garment(gateway, instanceId));
}

function clothingOf(gateway) {
  return gateway.getState().parts.clothing;
}

function garmentWaterTotals(wardrobe) {
  const totals = { sweatG: 0, rinseG: 0, otherG: 0 };
  for (const item of Object.values(wardrobe ?? {})) {
    for (const zw of Object.values(item?.zoneWaterG ?? {})) {
      totals.sweatG += zw?.sweatG ?? 0;
      totals.rinseG += zw?.rinseG ?? 0;
      totals.otherG += zw?.otherG ?? 0;
    }
  }
  totals.totalG = totals.sweatG + totals.rinseG + totals.otherG;
  return totals;
}

function skinWaterTotals(clothing) {
  const totals = { sweatG: 0, rinseG: 0, otherG: 0 };
  for (const zw of Object.values(clothing.skinSurface?.zones ?? {})) {
    totals.sweatG += zw?.sweatG ?? 0;
    totals.rinseG += zw?.rinseG ?? 0;
    totals.otherG += zw?.otherG ?? 0;
  }
  return totals;
}

function garmentSoilTotals(wardrobe) {
  const totals = { dust: 0, sebum: 0, flakes: 0, sweatResidue: 0 };
  for (const item of Object.values(wardrobe ?? {})) {
    if (!item?.soil) continue;
    totals.dust += item.soil.dust ?? 0;
    totals.sebum += item.soil.sebum ?? 0;
    totals.flakes += item.soil.flakes ?? 0;
    totals.sweatResidue += item.soil.sweatResidue ?? 0;
  }
  return totals;
}

// Sweat balance: input == output + retained, exact within float error.
function sweatBalance(clothing) {
  const ledger = clothing.moistureLedger;
  const inputG = ledger.sweatInG;
  const outputG = ledger.sweatUncoveredG + ledger.sweatEvaporatedG + ledger.garmentSweatEvaporatedG + ledger.sweatClearedG;
  const retainedG = skinWaterTotals(clothing).sweatG + garmentWaterTotals(clothing.wardrobe).sweatG;
  return { inputG, outputG, retainedG, errorG: Math.abs(inputG - outputG - retainedG) };
}

// Rain balance (design path): input == output + retained.
function rainBalance(clothing) {
  const ledger = clothing.moistureLedger;
  const inputG = ledger.rainInputG;
  const outputG = ledger.garmentOtherEvaporatedG + ledger.garmentOtherClearedG + ledger.rainLostG + ledger.skinOtherClearedG + ledger.skinOtherEvaporatedG;
  const retainedG = skinWaterTotals(clothing).otherG + garmentWaterTotals(clothing.wardrobe).otherG;
  return { inputG, outputG, retainedG, errorG: Math.abs(inputG - outputG - retainedG) };
}

function soilBalance(clothing) {
  const ledger = clothing.moistureLedger;
  const soil = garmentSoilTotals(clothing.wardrobe);
  const out = {};
  for (const [key, inKey, clearedKey] of [
    ['sebum', 'soilSebumInG', 'soilSebumClearedG'],
    ['flakes', 'soilFlakesInG', 'soilFlakesClearedG'],
    ['dust', 'soilDustInG', 'soilDustClearedG'],
    ['sweatResidue', 'soilResidueInG', 'soilSweatResidueClearedG'],
  ]) {
    const inputG = ledger[inKey];
    const outputG = ledger[clearedKey];
    const retainedG = soil[key];
    out[key] = { inputG, outputG, retainedG, errorG: Math.abs(inputG - outputG - retainedG) };
  }
  return out;
}

test('rain on exposed skin dries indoors, and can wet a fresh layer without creating sweat', async t => {
  const { gateway } = await startFullBody(t);
  act(gateway, rainWeather(10));
  act(gateway, { id: 'outside', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });
  act(gateway, { id: 'enable', type: 'wardrobe', op: 'configure_moisture', config: { exposure: { zoneAreaM2: { chest: 1 } } } });
  await gateway.tick();
  act(gateway, { id: 'home', type: 'set_environment', op: 'set_exposure', environment: 'indoor' });
  await gateway.tick();
  const initial = skinWaterTotals(clothingOf(gateway)).otherG;
  assert.ok(initial > 0);
  act(gateway, { id: 'wear', type: 'wardrobe', op: 'add', templateId: 'underwear_top_design', instanceId: 'top', location: 'worn' });
  await gateway.tick();
  assert.ok(skinWaterTotals(clothingOf(gateway)).otherG < initial);
  await gateway.tick();
  assert.ok(summary(gateway, 'top').totalOtherG > 0);
  assert.equal(summary(gateway, 'top').totalSweatG, 0);
  assert.ok(rainBalance(clothingOf(gateway)).errorG < 1e-9);
});

test('sweat, rain and returned skin water compete for one capacity in each round', async t => {
  const { gateway } = await startFullBody(t);
  const exposure = {
    zoneWeights: { chest: 1 }, zoneAreaM2: { chest: 0.1 }, coveredBodyAreaFraction: 1,
    designSaturationCapacityGPerM2: 10, garmentEvaporationRateGPerMin: 0,
    transferFractionPerMin: 1, absorptionFraction: 1,
  };
  act(gateway, { id: 'cfg', type: 'wardrobe', op: 'configure_moisture', config: { exposure } });
  act(gateway, { id: 'wear', type: 'wardrobe', op: 'add', instanceId: 'inner', templateId: 'underwear_top_design', location: 'worn' });
  act(gateway, { id: 'run', type: 'exercise', intensity: 1, durationMin: 10 });
  for (let i = 0; i < 3; i++) await gateway.tick();
  act(gateway, rainWeather(5));
  act(gateway, { id: 'out', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });
  await gateway.tick();
  for (let i = 0; i < 5; i++) {
    await gateway.tick();
    const clothing = clothingOf(gateway);
    assert.ok(summary(gateway, 'inner').totalWaterG <= 1 + 1e-9);
    assert.ok(sweatBalance(clothing).errorG < 1e-9 && rainBalance(clothing).errorG < 1e-9);
  }
  assert.ok(summary(gateway, 'inner').totalSweatG > 0);
  assert.ok(clothingOf(gateway).moistureLedger.rainToSkinG > 0);
});

test('an uncovered sweat pool evaporates at least as fast as under a nonabsorbent garment', async t => {
  const remaining = async worn => {
    const seed = checkpoint({ wallTimeMs: now, parts: { clothing: {
      skinSurface: { zones: { chest: { sweatG: 5 } } },
      moistureConfig: { exposure: { absorptionFraction: 0 } },
    } } });
    const { gateway } = await startFullBody(t, { seed });
    if (worn) act(gateway, { id: 'top', type: 'wardrobe', op: 'add', templateId: 'underwear_top_design', instanceId: 'top', location: 'worn' });
    await gateway.tick();
    await gateway.tick();
    return skinWaterTotals(clothingOf(gateway)).sweatG;
  };
  assert.ok(await remaining(false) <= await remaining(true));
});

test('nonabsorbing permeable layers pass the same flux before and after saturation', async () => {
  const { sweatTransferStep } = await import('../lib/garment-exposure.js');
  const flow = roomG => sweatTransferStep(10, [
    { key: 'thin', roomG, absorptionFraction: 0 }, { key: 'outer', roomG: 10, absorptionFraction: 1 },
  ], 1, 1, 0.6);
  assert.deepEqual(flow(10), flow(0));
});

function rainWeather(precipitationMm = 2) {
  return toOutdoorWeatherAction(createRecordedWeatherSnapshot({
    temperature2mC: 12,
    relativeHumidity2mPct: 95,
    windSpeed10mMs: 6,
    precipitationMm,
    source: 'recorded_snapshot',
  }), { id: `wx-${precipitationMm}` });
}

// ---------------------------------------------------------------------------
// 1. Design-mode config normalization: exposure defaults merged, explicit zero
//    honored verbatim, legacy configs stay without an exposure key.
// ---------------------------------------------------------------------------
test('exposure config merges design defaults, honors explicit zero, and round-trips through normalization', async (t) => {
  const { gateway } = await startFullBody(t);

  act(gateway, { id: 'cfg-design', type: 'wardrobe', op: 'configure_moisture', config: { exposure: {} } });
  await gateway.tick();
  let config = clothingOf(gateway).moistureConfig;
  assert.ok(config, 'exposure-only config must normalize to a design-mode config');
  assert.ok(config.exposure, 'exposure key present after normalization');
  assert.ok(config.exposure.transferFractionPerMin > 0, 'design default transfer fraction merged in');
  assert.ok(config.zoneAreaM2.chest > 0, 'design default zone areas merged into the moisture config');
  assert.ok(config.zoneAreaM2.feet > 0, 'accessory water positions have design areas');
  assert.ok(config.exposure.rainCatchGPerMmPerMin > 0);

  // Round-trip: persisting the normalized config and normalizing again is idempotent.
  act(gateway, { id: 'cfg-zero', type: 'wardrobe', op: 'configure_moisture', config: { exposure: { transferFractionPerMin: 0, absorptionFraction: 0 } } });
  await gateway.tick();
  config = clothingOf(gateway).moistureConfig;
  assert.equal(config.exposure.transferFractionPerMin, 0, 'explicit zero transfer fraction must survive normalization verbatim');
  assert.equal(config.exposure.absorptionFraction, 0, 'explicit zero absorption fraction must survive verbatim');

  // Explicit zero genuinely disables sweat transfer: sweat stays on skin / uncovered, clothing stays dry.
  act(gateway, { id: 'add-tee-z0', type: 'wardrobe', op: 'add', instanceId: 'tee-z0', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(gateway, { id: 'env-hot-z0', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(gateway, { id: 'ex-z0', type: 'exercise', intensity: 0.9, durationMin: 15 });
  for (let i = 0; i < 18; i += 1) await gateway.tick();
  const clothing = clothingOf(gateway);
  assert.ok(clothing.moistureLedger.sweatInG > 0, 'sweat was paid');
  assert.equal(summary(gateway, 'tee-z0').totalSweatG, 0, 'explicit zero transfer fraction means zero garment absorption');
  assert.equal(clothing.moistureLedger.sweatToClothingG, 0);
  assert.ok(sweatBalance(clothing).errorG < 1e-9, 'conservation must still hold exactly with zero transfer');

  // Legacy bare configs (no exposure key) never gain an exposure section.
  act(gateway, { id: 'cfg-legacy', type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig });
  await gateway.tick();
  config = clothingOf(gateway).moistureConfig;
  assert.equal(config.exposure, undefined, 'legacy explicit config must stay in frozen legacy mode');
});

// ---------------------------------------------------------------------------
// 2. Sweat cascade: inner layer first, order derives from wear slots (not wear
//    order), both layers able to absorb, exact conservation.
// ---------------------------------------------------------------------------
test('sweat transfers inner-first with real absorption in both layers regardless of wear order; exact conservation', async (t) => {
  const forward = await startFullBody(t);
  const reversed = await startFullBody(t);

  const config = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      skinSweatEvaporationFractionPerMin: 0,
      boundaryEvaporationFraction: 0,
      garmentEvaporationRateGPerMin: 0,
    },
  };

  async function setup(gateway, reverseWear) {
    act(gateway, { id: 'env', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
    act(gateway, { id: 'add-und', type: 'wardrobe', op: 'add', instanceId: 'und-1', templateId: 'underwear_top_design', location: 'stored' });
    act(gateway, { id: 'add-tee', type: 'wardrobe', op: 'add', instanceId: 'tee-1', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
    const order = reverseWear ? ['tee-1', 'und-1'] : ['und-1', 'tee-1'];
    for (const instanceId of order) {
      act(gateway, { id: `wear-${instanceId}`, type: 'wardrobe', op: 'wear', instanceId });
    }
    act(gateway, { id: 'cfg', type: 'wardrobe', op: 'configure_moisture', config });
    act(gateway, { id: 'ex', type: 'exercise', intensity: 0.9, durationMin: 15 });
    for (let i = 0; i < 18; i += 1) await gateway.tick();
  }
  await setup(forward.gateway, false);
  await setup(reversed.gateway, true);

  for (const [label, gw] of [['forward', forward.gateway], ['reversed', reversed.gateway]]) {
    const und = summary(gw, 'und-1');
    const tee = summary(gw, 'tee-1');
    assert.ok(und.totalSweatG > 0.5, `${label}: innermost underwear absorbs real sweat first (got ${und.totalSweatG})`);
    assert.ok(tee.totalSweatG > 0, `${label}: outer tee also absorbs (both layers able to absorb, got ${tee.totalSweatG})`);
    assert.ok(und.totalSweatG > tee.totalSweatG, `${label}: sweat wets inner before outer`);
    const balance = sweatBalance(clothingOf(gw));
    assert.ok(Math.abs(balance.inputG - balance.outputG - balance.retainedG) < 1e-9, `${label}: input==output+retained, err ${balance.errorG}`);
  }

  // Wear order must not matter: the slot-derived inner-to-outer order decides.
  assert.equal(
    summary(forward.gateway, 'und-1').totalSweatG,
    summary(reversed.gateway, 'und-1').totalSweatG,
    'reversed wear order yields bit-identical inner sweat',
  );
  assert.equal(
    summary(forward.gateway, 'tee-1').totalSweatG,
    summary(reversed.gateway, 'tee-1').totalSweatG,
    'reversed wear order yields bit-identical outer sweat',
  );
});

// ---------------------------------------------------------------------------
// 3. Saturation penetration: the inner layer caps at its design capacity and
//    the overflow reaches the next layer outwards; capacity is never exceeded.
// ---------------------------------------------------------------------------
test('saturated inner layer stops absorbing and the remaining sweat penetrates outward', async (t) => {
  const { gateway } = await startFullBody(t);

  // Tiny chest area -> tiny capacities; explicit absorption 1 + zero evaporation
  // make the cap exact. Underwear fallback capacity is the uncalibrated design
  // fallback (300 g/m² x 0.05 m² = 15 g); cotton tee cap is 381 x 0.05 = 19.05 g.
  const config = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      zoneAreaM2: { chest: 0.05 },
      absorptionFraction: 1,
      skinSweatEvaporationFractionPerMin: 0,
      boundaryEvaporationFraction: 0,
      garmentEvaporationRateGPerMin: 0,
    },
  };
  act(gateway, { id: 'env-sat', type: 'set_environment', airTemperatureC: 34, relativeHumidityPct: 50 });
  act(gateway, { id: 'add-und-s', type: 'wardrobe', op: 'add', instanceId: 'und-s', templateId: 'underwear_top_design', location: 'worn' });
  act(gateway, { id: 'add-tee-s', type: 'wardrobe', op: 'add', instanceId: 'tee-s', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
  await gateway.tick();
  act(gateway, { id: 'wear-tee-s', type: 'wardrobe', op: 'wear', instanceId: 'tee-s' });
  act(gateway, { id: 'cfg-sat', type: 'wardrobe', op: 'configure_moisture', config });
  act(gateway, { id: 'ex-sat', type: 'exercise', intensity: 1, durationMin: 60 });
  for (let i = 0; i < 64; i += 1) await gateway.tick();

  const und = summary(gateway, 'und-s');
  const tee = summary(gateway, 'tee-s');
  const undCapG = 300 * 0.05;
  const teeCapG = 381 * 0.05;
  assert.ok(und.totalSweatG <= undCapG + 1e-9, `inner layer never exceeds capacity: ${und.totalSweatG} <= ${undCapG}`);
  assert.ok(tee.totalSweatG <= teeCapG + 1e-9, `outer layer never exceeds capacity: ${tee.totalSweatG} <= ${teeCapG}`);
  assert.ok(Math.abs(und.totalSweatG - undCapG) < 0.5, `inner layer is saturated (~${undCapG} g), got ${und.totalSweatG}`);
  assert.ok(tee.totalSweatG > 1, `saturation overflow penetrates outward into the tee, got ${tee.totalSweatG}`);
  assert.ok(sweatBalance(clothingOf(gateway)).errorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 4. Rain falls outer-first; an unsaturated middle layer shields inner layers;
//    indoor and sheltered controls stay dry; rain counted once per zone.
// ---------------------------------------------------------------------------
test('rain wets the outermost layer first, a middle layer shields inner layers, and indoor/sheltered controls stay dry', async (t) => {
  const exposed = await startFullBody(t);
  const indoor = await startFullBody(t);
  const sheltered = await startFullBody(t);

  const config = { exposure: {} };

  async function setup(gateway, environment) {
    act(gateway, rainWeather(2));
    act(gateway, { id: 'exp', type: 'set_environment', op: 'set_exposure', environment });
    act(gateway, { id: 'add-tee-r', type: 'wardrobe', op: 'add', instanceId: 'tee-r', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
    act(gateway, { id: 'add-hood-r', type: 'wardrobe', op: 'add', instanceId: 'hood-r', templateId: 'hoodie_uncalibrated', location: 'stored' });
    act(gateway, { id: 'cfg-r', type: 'wardrobe', op: 'configure_moisture', config });
    await gateway.tick();
    act(gateway, { id: 'wear-hood-r', type: 'wardrobe', op: 'wear', instanceId: 'hood-r' });
    await gateway.tick();
    for (let i = 0; i < 12; i += 1) await gateway.tick();
  }
  await setup(exposed.gateway, 'outdoor_exposed');
  await setup(indoor.gateway, 'indoor');
  await setup(sheltered.gateway, 'outdoor_sheltered');

  // Exposed: rain arrived exactly once per zone across the whole stack.
  const exposedClothing = clothingOf(exposed.gateway);
  assert.ok(exposedClothing.moistureLedger.rainInputG > 0, 'rain input booked in design mode');
  const hood = summary(exposed.gateway, 'hood-r');
  const tee = summary(exposed.gateway, 'tee-r');
  assert.ok(hood.totalOtherG > 0, `outer hoodie catches rain first (got ${hood.totalOtherG})`);
  assert.ok(hood.totalOtherG > tee.totalOtherG, 'outer layer wetter than inner layer');
  assert.equal(exposedClothing.moistureLedger.rainInputG, 13, 'one rain input per minute regardless of layer count');
  assert.equal(hood.totalSweatG, 0, 'rain never lands in the sweat source bucket');
  assert.equal(tee.totalSweatG, 0);
  const balance = rainBalance(exposedClothing);
  assert.ok(Math.abs(balance.inputG - balance.outputG - balance.retainedG) < 1e-9, `rain input==output+retained exactly once, err ${balance.errorG}`);

  // Indoor & sheltered controls: zero rain anywhere even with valid outdoor precipitation.
  for (const [label, gw] of [['indoor', indoor.gateway], ['sheltered', sheltered.gateway]]) {
    const clothing = clothingOf(gw);
    assert.equal(clothing.moistureLedger.rainInputG, 0, `${label}: no rain input`);
    assert.equal(summary(gw, 'hood-r').totalOtherG, 0, `${label}: outer garment stays dry`);
    assert.equal(summary(gw, 'tee-r').totalOtherG, 0, `${label}: inner garment stays dry`);
    assert.equal(skinWaterTotals(clothing).otherG, 0, `${label}: skin stays dry`);
  }
});

// ---------------------------------------------------------------------------
// 5. Wash cleans soil and resets odor; drying leaves sweat residue stains;
//    a damp sweaty garment develops stronger odor than a damp washed one.
// ---------------------------------------------------------------------------
test('washing clears soil and odor, drying leaves sweat residue, damp sweaty clothes smell stronger than damp washed ones', async (t) => {
  const { gateway } = await startFullBody(t);

  const config = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      garmentEvaporationRateGPerMin: 0,
      boundaryEvaporationFraction: 0,
    },
  };
  act(gateway, { id: 'env-w', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(gateway, { id: 'add-tee-w1', type: 'wardrobe', op: 'add', instanceId: 'tee-w1', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(gateway, { id: 'cfg-w', type: 'wardrobe', op: 'configure_moisture', config });
  act(gateway, { id: 'ex-w', type: 'exercise', intensity: 0.9, durationMin: 20 });
  for (let i = 0; i < 24; i += 1) await gateway.tick();

  const sweaty = summary(gateway, 'tee-w1');
  assert.ok(sweaty.totalSweatG > 2, `tee absorbed sweat (${sweaty.totalSweatG})`);
  assert.equal(sweaty.cleanliness, 'sweaty');
  assert.ok(sweaty.odor !== null && sweaty.odor > 0, `damp sweaty garment develops odor (got ${sweaty.odor})`);

  // Wear a second clean tee in parallel is impossible (same slot) — compare against
  // a washed-and-rewetted control garment with the same water load instead.
  act(gateway, { id: 'rm-w1', type: 'wardrobe', op: 'remove', instanceId: 'tee-w1', targetLocation: 'laundry' });
  act(gateway, { id: 'add-tee-w2', type: 'wardrobe', op: 'add', instanceId: 'tee-w2', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
  await gateway.tick();
  // Wash the control with the same amount of water the sweaty one carries, keep both damp indoors.
  const sweatLoad = summary(gateway, 'tee-w1').totalSweatG;
  act(gateway, { id: 'wash-w2', type: 'wardrobe', op: 'wash', instanceId: 'tee-w2', rinseWaterG: sweatLoad, targetLocation: 'stored' });
  await gateway.tick();
  const dampWashed = summary(gateway, 'tee-w2');
  assert.ok(Math.abs(dampWashed.totalRinseG - sweatLoad) < 1e-9, 'control carries equal water as clean rinse');
  assert.equal(dampWashed.cleanliness, 'washed_wet');

  // Let both sit damp for two hours: sweaty one must smell strictly stronger.
  for (let i = 0; i < 120; i += 1) await gateway.tick();
  const odorSweaty = summary(gateway, 'tee-w1').odor;
  const odorWashed = summary(gateway, 'tee-w2').odor;
  assert.ok(odorSweaty > 0.05, `damp sweaty garment odor builds up (got ${odorSweaty})`);
  assert.ok(odorSweaty > odorWashed * 3 + 0.02, `damp sweaty smells much stronger than damp washed (${odorSweaty} vs ${odorWashed})`);

  // Dry the sweaty garment fully: water evaporates but sweat residue stain remains.
  act(gateway, { id: 'dry-w1', type: 'wardrobe', op: 'dry_garment', instanceId: 'tee-w1', evaporateG: 500 });
  await gateway.tick();
  const dried = summary(gateway, 'tee-w1');
  assert.equal(dried.totalWaterG, 0, 'garment fully dried');
  assert.ok(dried.soil.sweatResidue > 0, `drying leaves sweat residue stain (got ${dried.soil.sweatResidue})`);
  assert.ok(dried.odor > 0, 'dried-in sweat stain keeps residual odor');

  // Wash the stained garment: soil fully cleared, odor resets toward zero.
  const odorBeforeWash = summary(gateway, 'tee-w1').odor;
  act(gateway, { id: 'wash-w1', type: 'wardrobe', op: 'wash', instanceId: 'tee-w1', rinseWaterG: 20, targetLocation: 'stored' });
  await gateway.tick();
  const washed = summary(gateway, 'tee-w1');
  assert.equal(washed.soil.sweatResidue, 0, 'wash clears sweat residue');
  assert.equal(washed.soil.sebum, 0, 'wash clears sebum');
  assert.equal(washed.soil.flakes, 0, 'wash clears flakes');
  assert.equal(washed.soil.dust, 0, 'wash clears dust');
  assert.equal(washed.cleanliness, 'washed_wet');
  // Odor relaxes toward zero while clean; after drying and waiting it must be far below the sweaty peak.
  act(gateway, { id: 'dry-w1b', type: 'wardrobe', op: 'dry_garment', instanceId: 'tee-w1', evaporateG: 500 });
  await gateway.tick();
  for (let i = 0; i < 30; i += 1) await gateway.tick();
  const afterWash = summary(gateway, 'tee-w1');
  assert.ok(afterWash.odor < odorBeforeWash * 0.5 + 0.01, `washing resets odor (${afterWash.odor} << ${odorBeforeWash})`);

  const soil = soilBalance(clothingOf(gateway));
  assert.ok(soil.sweatResidue.errorG < 1e-9, `residue conservation ${soil.sweatResidue.errorG}`);
  assert.ok(soil.sebum.errorG < 1e-9, `sebum conservation ${soil.sebum.errorG}`);
  assert.ok(soil.flakes.errorG < 1e-9, `flakes conservation ${soil.flakes.errorG}`);
});

// ---------------------------------------------------------------------------
// 6. Outdoor exposure deposits dust on the outer layer; indoor control and
//    shielded inner layers stay clean; soil masses conserve exactly.
// ---------------------------------------------------------------------------
test('dust settles on the outermost layer outdoors, sparing shielded inner layers and indoor controls', async (t) => {
  const outdoor = await startFullBody(t);
  const indoor = await startFullBody(t);

  async function setup(gateway, environment) {
    act(gateway, { id: 'exp-d', type: 'set_environment', op: 'set_exposure', environment });
    act(gateway, { id: 'add-tee-d', type: 'wardrobe', op: 'add', instanceId: 'tee-d', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
    act(gateway, { id: 'add-hood-d', type: 'wardrobe', op: 'add', instanceId: 'hood-d', templateId: 'hoodie_uncalibrated', location: 'stored' });
    act(gateway, { id: 'wear-tee-d', type: 'wardrobe', op: 'wear', instanceId: 'tee-d' });
    act(gateway, { id: 'wear-hood-d', type: 'wardrobe', op: 'wear', instanceId: 'hood-d' });
    await gateway.tick();
    for (let i = 0; i < 240; i += 1) await gateway.tick();
  }
  await setup(outdoor.gateway, 'outdoor_exposed');
  await setup(indoor.gateway, 'indoor');

  const hoodOut = summary(outdoor.gateway, 'hood-d');
  const teeOut = summary(outdoor.gateway, 'tee-d');
  assert.ok(hoodOut.soil.dust > 0, `outer garment accumulates dust outdoors (got ${hoodOut.soil.dust})`);
  assert.equal(teeOut.soil.dust, 0, 'shielded inner layer stays dust-free');

  const hoodIn = summary(indoor.gateway, 'hood-d');
  assert.equal(hoodIn.soil.dust, 0, 'indoor control accumulates no dust');

  const soil = soilBalance(clothingOf(outdoor.gateway));
  assert.ok(soil.dust.inputG > 0);
  assert.ok(soil.dust.errorG < 1e-9, `dust conservation ${soil.dust.errorG}`);
});

// ---------------------------------------------------------------------------
// 7. Sebum and skin flakes transfer to the innermost worn garment only, even
//    without any moisture configuration (default new-body behavior).
// ---------------------------------------------------------------------------
test('sebum and flakes deposit on the innermost layer by default without any moisture config', async (t) => {
  const { gateway } = await startFullBody(t);
  assert.equal(clothingOf(gateway).moistureConfig, null, 'fresh body has no moisture config');

  act(gateway, { id: 'add-tee-n', type: 'wardrobe', op: 'add', instanceId: 'tee-n', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(gateway, { id: 'add-hood-n', type: 'wardrobe', op: 'add', instanceId: 'hood-n', templateId: 'hoodie_uncalibrated', location: 'stored' });
  act(gateway, { id: 'add-tee-stored', type: 'wardrobe', op: 'add', instanceId: 'tee-stored', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
  await gateway.tick();
  act(gateway, { id: 'wear-hood-n', type: 'wardrobe', op: 'wear', instanceId: 'hood-n' });
  await gateway.tick();
  for (let i = 0; i < 300; i += 1) await gateway.tick();

  const tee = summary(gateway, 'tee-n');
  const hood = summary(gateway, 'hood-n');
  const stored = summary(gateway, 'tee-stored');
  assert.ok(tee.soil.sebum > 0, `innermost layer collects sebum by default (got ${tee.soil.sebum})`);
  assert.ok(tee.soil.flakes > 0, 'innermost layer collects skin flakes');
  assert.equal(hood.soil.sebum, 0, 'outer layer is shielded from skin transfer');
  assert.equal(hood.soil.flakes, 0);
  assert.equal(stored.soil.sebum, 0, 'stored garments never accumulate skin soil');
  assert.equal(stored.odor, 0, 'clean stored garment stays odorless');
  assert.ok(tee.odor >= 0 && tee.odor <= 1, 'odor is a bounded 0-1 design proxy');

  const soil = soilBalance(clothingOf(gateway));
  assert.ok(soil.sebum.errorG < 1e-9);
  assert.ok(soil.flakes.errorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 8. Legacy frozen compatibility: the explicit Raccuglia moisture replay is
//    bit-for-bit identical to the pre-change golden values and no design-path
//    ledger keys move.
// ---------------------------------------------------------------------------
test('legacy explicit moistureConfig replay stays bit-for-bit frozen without exposure keys', async () => {
  const report = await runRaccuglia2018Verification();

  // Golden values updated for dsh-wb0 unified 0.015 m²·K/W T-shirt dry resistance (cotton === polyester).
  assert.equal(report.cotton.conservation.sweatInG, 196.467144285763);
  assert.equal(report.cotton.garmentRetention.simulatedTotalSweatG, 33.443903432706975);
  assert.equal(report.polyester.garmentRetention.simulatedTotalSweatG, 33.443903432706975);
  assert.ok(report.cotton.conservation.absErrorG < 1e-9);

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
  assert.equal(heavyCotton.garmentRetention.byZone.upperBack.sweatGPerM2Fabric, 381, 'legacy saturation ceiling stays exact');
  assert.equal(heavyCotton.garmentRetention.simulatedTotalSweatG, 152.4);
});

test('legacy explicit config never moves design-only ledger keys and uncalibrated garments stay dry', async (t) => {
  const { gateway } = await startFullBody(t);
  act(gateway, { id: 'env-l', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(gateway, { id: 'add-blend-l', type: 'wardrobe', op: 'add', instanceId: 'blend-l', templateId: 'blend_tshirt_uncalibrated', location: 'worn' });
  act(gateway, rainWeather(3));
  act(gateway, { id: 'exp-l', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });
  act(gateway, { id: 'cfg-l', type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig });
  act(gateway, { id: 'ex-l', type: 'exercise', intensity: 0.8, durationMin: 10 });
  for (let i = 0; i < 12; i += 1) await gateway.tick();

  const clothing = clothingOf(gateway);
  const ledger = clothing.moistureLedger;
  assert.equal(ledger.rainInputG, 0, 'frozen legacy mode never books design rain input');
  assert.equal(ledger.rainToSkinG, 0);
  assert.equal(ledger.rainLostG, 0);
  assert.equal(summary(gateway, 'blend-l').totalSweatG, 0, 'uncalibrated blend fabric never fabricates capacity in legacy mode');
  assert.equal(summary(gateway, 'blend-l').totalOtherG, 0, 'frozen legacy mode never wets worn garments with rain');
  assert.ok(sweatConservationErrorG(clothing).absErrorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 9. Old archives: legacy items keep odor null and never gain soil keys; new
//    instances carry soil + numeric odor in the same body; v3 boots cleanly.
// ---------------------------------------------------------------------------
test('legacy archive instances keep odor null without soil while new instances track soil and odor', async (t) => {
  const seed = checkpoint({
    wallTimeMs: now,
    simulatedSeconds: 120,
    parts: {
      clothing: {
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
            zoneWaterG: { chest: { sweatG: 2, rinseG: 0, otherG: 0 } },
            odor: null,
          },
        },
      },
    },
  });
  const { gateway } = await startFullBody(t, { seed });
  act(gateway, { id: 'add-new-n', type: 'wardrobe', op: 'add', instanceId: 'new-tee', templateId: 'cotton_tshirt_raccuglia2018', location: 'stored' });
  await gateway.tick();
  for (let i = 0; i < 200; i += 1) await gateway.tick();

  const legacy = garment(gateway, 'legacy-tee');
  assert.equal(legacy.odor, null, 'archive item missing soil keys keeps legacy null odor');
  assert.equal(legacy.soil, undefined, 'archive item never gains soil bookkeeping retroactively');
  assert.equal(legacy.zoneWaterG.chest.sweatG, 2, 'legacy sweat water preserved');

  const fresh = summary(gateway, 'new-tee');
  assert.ok(fresh.soil, 'new instances carry soil bookkeeping');
  assert.equal(typeof fresh.odor, 'number', 'new instances carry a numeric 0-1 odor proxy');
  const legacySummary = summary(gateway, 'legacy-tee');
  assert.equal(legacySummary.odor, null, 'summaries preserve legacy null odor');
  assert.equal(legacySummary.soil, null, 'summaries expose null soil for legacy items');

  // A legacy item worn for a long time still never accumulates soil (frozen legacy item).
  assert.equal(garment(gateway, 'legacy-tee').soil, undefined);
});

// ---------------------------------------------------------------------------
// 10. Restart mid-exposure reproduces the continuous run bit-for-bit.
// ---------------------------------------------------------------------------
test('mid-exposure restart matches the continuous run bit-for-bit', async (t) => {
  const continuous = await startFullBody(t);
  const splitFirst = await startFullBody(t);

  const actions = [
    { id: 'env-r', type: 'set_environment', airTemperatureC: 31, relativeHumidityPct: 55 },
    rainWeather(1.5),
    { id: 'exp-r', type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' },
    { id: 'add-tee-rs', type: 'wardrobe', op: 'add', instanceId: 'tee-rs', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
    { id: 'add-hood-rs', type: 'wardrobe', op: 'add', instanceId: 'hood-rs', templateId: 'hoodie_uncalibrated', location: 'stored' },
    { id: 'cfg-rs', type: 'wardrobe', op: 'configure_moisture', config: { exposure: {} } },
    { id: 'ex-rs', type: 'exercise', intensity: 0.8, durationMin: 30 },
  ];
  for (const action of actions) {
    continuous.gateway.submitAction(action);
    splitFirst.gateway.submitAction(action);
  }
  for (let i = 0; i < 20; i += 1) await continuous.gateway.tick();
  for (let i = 0; i < 8; i += 1) await splitFirst.gateway.tick();

  const savedFile = JSON.parse(readFileSync(splitFirst.statePath, 'utf8'));
  await splitFirst.gateway.stop();
  const splitSecond = await startFullBody(t, { seed: savedFile });
  for (let i = 0; i < 12; i += 1) await splitSecond.gateway.tick();

  assert.deepEqual(splitSecond.gateway.getState().parts.clothing, continuous.gateway.getState().parts.clothing);
  const clothing = splitSecond.gateway.getState().parts.clothing;
  assert.ok(sweatBalance(clothing).errorG < 1e-9);
  assert.ok(rainBalance(clothing).errorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 11. Library-level normalization: soil/odor round-trip; legacy items frozen.
// ---------------------------------------------------------------------------
test('garment normalization round-trips soil and odor; instances missing soil stay legacy-null', () => {
  const fresh = createGarmentInstance({ instanceId: 'norm-1', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  assert.ok(fresh.soil, 'new instances are created with soil bookkeeping');
  assert.deepEqual(fresh.soil, { dust: 0, sebum: 0, flakes: 0, sweatResidue: 0 });
  assert.equal(fresh.odor, 0, 'fresh garments start odorless (numeric zero, not null)');
  assert.equal(fresh.odorWetIntegralGMin, 0);

  fresh.soil.sebum = 0.02;
  fresh.odor = 0.4;
  fresh.odorWetIntegralGMin = 5;
  const roundTrip = normalizeGarmentInstance(JSON.parse(JSON.stringify(fresh)));
  assert.equal(roundTrip.soil.sebum, 0.02);
  assert.equal(roundTrip.odor, 0.4);
  assert.equal(roundTrip.odorWetIntegralGMin, 5);

  // Serialized legacy item without soil keys stays legacy: odor null, no soil key at all.
  const legacyRaw = JSON.parse(JSON.stringify(fresh));
  delete legacyRaw.soil;
  delete legacyRaw.odorWetIntegralGMin;
  legacyRaw.odor = null;
  const legacy = normalizeGarmentInstance(legacyRaw);
  assert.equal(legacy.odor, null);
  assert.equal(Object.hasOwn(legacy, 'soil'), false, 'legacy items never gain retroactive soil keys');

  // Odor clamped to the 0-1 proxy range for new-style items.
  const wild = JSON.parse(JSON.stringify(fresh));
  wild.odor = 7;
  const clamped = normalizeGarmentInstance(wild);
  assert.ok(clamped.odor <= 1 && clamped.odor >= 0);
});

// ---------------------------------------------------------------------------
// 12. (Review round 1) Sweat residue must be booked exactly once, at transfer
//     time: later evaporation of the same sweat must NOT book residue again.
// ---------------------------------------------------------------------------
test('sweat residue is booked once at transfer, never again at evaporation', async (t) => {
  const { gateway } = await startFullBody(t);

  // transfer 1 + absorption 1 drains the skin pool fully each round; the explicit
  // garment evaporation rate keeps eating the very same sweat for many rounds
  // after sweating stops. Residue is a fixed fraction of the sweat that entered
  // the garment — evaporation of that sweat adds nothing new.
  const config = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      transferFractionPerMin: 1,
      absorptionFraction: 1,
      skinSweatEvaporationFractionPerMin: 0,
      boundaryEvaporationFraction: 0,
      garmentEvaporationRateGPerMin: 0.5,
    },
  };
  act(gateway, { id: 'env-rs', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(gateway, { id: 'add-tee-rs', type: 'wardrobe', op: 'add', instanceId: 'tee-rs', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(gateway, { id: 'cfg-rs', type: 'wardrobe', op: 'configure_moisture', config });
  act(gateway, { id: 'ex-rs', type: 'exercise', intensity: 0.9, durationMin: 6 });
  for (let i = 0; i < 9; i += 1) await gateway.tick();

  const transferredBefore = clothingOf(gateway).moistureLedger.sweatToClothingG;
  assert.ok(transferredBefore > 1, 'real sweat entered the garment');
  const ledgerBefore = clothingOf(gateway).moistureLedger.soilResidueInG;
  assert.ok(ledgerBefore > 0, 'residue already booked at transfer time');

  // The body keeps sweating while hot, so residue keeps growing with new transfer —
  // but it must grow ONLY with new transfer: over the next 20 rounds the garment
  // evaporates sweat at 0.5 g/min, and the residue increment must equal exactly the
  // residue fraction of the transfer increment, with zero evaporation contribution.
  for (let i = 0; i < 20; i += 1) await gateway.tick();
  const ledgerAfter = clothingOf(gateway).moistureLedger;
  assert.ok(ledgerAfter.garmentSweatEvaporatedG > 0.5, `evaporation really happened in the meantime (${ledgerAfter.garmentSweatEvaporatedG})`);
  const residueDelta = ledgerAfter.soilResidueInG - ledgerBefore;
  const transferDelta = ledgerAfter.sweatToClothingG - transferredBefore;
  assert.ok(
    Math.abs(residueDelta - transferDelta * 0.01) < 1e-9,
    `residue grows only with new transfer, never with evaporation of the same sweat (Δresidue ${residueDelta} vs 1% of Δtransfer ${transferDelta * 0.01}; evaporation contributed ${residueDelta - transferDelta * 0.01})`,
  );
  assert.ok(sweatBalance(clothingOf(gateway)).errorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 13. (Review round 1) An explicit zero transferFractionPerMin is impermeable,
//     not absent: an inner zero layer blocks all sweat transfer, and a mid zero
//     layer stops penetration to outer layers. Layers missing from a mapping
//     (null) keep the pass-through skip semantics.
// ---------------------------------------------------------------------------
test('explicit zero transfer fraction makes a layer impermeable in layered outfits', async (t) => {
  // Case A: innermost explicit zero — the outer layer's own fraction must NOT
  // take over driving the skin flux; both layers stay dry.
  const caseA = await startFullBody(t);
  const cfgA = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      transferFractionPerMin: { 'und-z': 0, 'tee-z': 0.5 },
      absorptionFraction: 1,
      skinSweatEvaporationFractionPerMin: 0,
      boundaryEvaporationFraction: 0,
      garmentEvaporationRateGPerMin: 0,
    },
  };
  act(caseA.gateway, { id: 'env-za', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(caseA.gateway, { id: 'add-und-z', type: 'wardrobe', op: 'add', instanceId: 'und-z', templateId: 'underwear_top_design', location: 'worn' });
  act(caseA.gateway, { id: 'add-tee-z', type: 'wardrobe', op: 'add', instanceId: 'tee-z', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(caseA.gateway, { id: 'cfg-za', type: 'wardrobe', op: 'configure_moisture', config: cfgA });
  act(caseA.gateway, { id: 'ex-za', type: 'exercise', intensity: 0.9, durationMin: 15 });
  for (let i = 0; i < 16; i += 1) await caseA.gateway.tick();
  const clothingA = clothingOf(caseA.gateway);
  assert.ok(clothingA.moistureLedger.sweatInG > 0.5, 'sweat was paid');
  assert.equal(summary(caseA.gateway, 'und-z').totalSweatG, 0, 'impermeable inner layer absorbs nothing');
  assert.equal(
    summary(caseA.gateway, 'tee-z').totalSweatG,
    0,
    `outer layer fraction must not drive skin flux through an impermeable inner layer (got ${summary(caseA.gateway, 'tee-z').totalSweatG})`,
  );
  assert.equal(clothingA.moistureLedger.sweatToClothingG, 0, 'zero transfer through an impermeable inner barrier');
  assert.ok(sweatBalance(clothingA).errorG < 1e-9, 'conservation holds with sweat retained on skin');

  // Case B: mid explicit zero — the inner layer absorbs, penetration stops at the
  // impermeable mid layer, the outer hoodie stays dry even when the inner layer
  // saturates and overflows.
  const caseB = await startFullBody(t);
  const cfgB = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      transferFractionPerMin: { 'und-b': 0.5, 'tee-b': 0, 'hood-b': 0.5 },
      absorptionFraction: 1,
      skinSweatEvaporationFractionPerMin: 0,
      boundaryEvaporationFraction: 0,
      garmentEvaporationRateGPerMin: 0,
    },
  };
  act(caseB.gateway, { id: 'env-zb', type: 'set_environment', airTemperatureC: 34, relativeHumidityPct: 50 });
  act(caseB.gateway, { id: 'add-und-b', type: 'wardrobe', op: 'add', instanceId: 'und-b', templateId: 'underwear_top_design', location: 'worn' });
  act(caseB.gateway, { id: 'add-tee-b', type: 'wardrobe', op: 'add', instanceId: 'tee-b', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(caseB.gateway, { id: 'add-hood-b', type: 'wardrobe', op: 'add', instanceId: 'hood-b', templateId: 'hoodie_uncalibrated', location: 'worn' });
  act(caseB.gateway, { id: 'cfg-zb', type: 'wardrobe', op: 'configure_moisture', config: cfgB });
  act(caseB.gateway, { id: 'ex-zb', type: 'exercise', intensity: 1, durationMin: 60 });
  for (let i = 0; i < 64; i += 1) await caseB.gateway.tick();
  const undB = summary(caseB.gateway, 'und-b');
  assert.ok(undB.totalSweatG >= 15 - 1e-9, `inner layer fills to its saturation cap (got ${undB.totalSweatG})`);
  assert.equal(
    summary(caseB.gateway, 'hood-b').totalSweatG,
    0,
    `saturation overflow must not penetrate through the impermeable mid layer (got ${summary(caseB.gateway, 'hood-b').totalSweatG})`,
  );
  assert.equal(summary(caseB.gateway, 'tee-b').totalSweatG, 0, 'impermeable layer itself absorbs nothing');
  assert.ok(sweatBalance(clothingOf(caseB.gateway)).errorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 14. (Review round 1) A v2 checkpoint seed (checkpoint() writes schemaVersion 2;
//     NOT a real v3 archive — see test 15 for the frozen-parameterFiles case) whose
//     garments miss every new key stays loadable and functional: boots, sweats in
//     design mode, washes, and survives a restart.
// ---------------------------------------------------------------------------
test('v2-era garments missing all new keys stay loadable and functional across design-mode use and restart', async (t) => {
  // Hand-built legacy clothing part: garments carry only pre-v0.3 keys.
  const seed = checkpoint({
    wallTimeMs: now,
    simulatedSeconds: 60,
    parts: {
      clothing: {
        wornLayerIds: ['tshirt'],
        wardrobe: {
          'frozen-tee': {
            instanceId: 'frozen-tee',
            templateId: 'cotton_tshirt_raccuglia2018',
            label: '冻结旧短袖',
            location: 'worn',
            cleanliness: 'worn_clean',
            dryingContext: null,
            dryingRateStatus: 'not_drying',
            wetDurationMin: 0,
            sweatyWetDurationMin: 0,
            rinseWetDurationMin: 0,
            zoneWaterG: { chest: { sweatG: 0, rinseG: 0, otherG: 0 } },
            odor: null,
          },
        },
      },
    },
  });
  const first = await startFullBody(t, { seed });
  const config = {
    exposure: {
      coveredBodyAreaFraction: 1,
      zoneWeights: { chest: 1 },
      garmentEvaporationRateGPerMin: 0,
      boundaryEvaporationFraction: 0,
    },
  };
  act(first.gateway, { id: 'env-f3', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(first.gateway, { id: 'cfg-f3', type: 'wardrobe', op: 'configure_moisture', config });
  act(first.gateway, { id: 'ex-f3', type: 'exercise', intensity: 0.9, durationMin: 10 });
  for (let i = 0; i < 12; i += 1) await first.gateway.tick();

  let clothing = clothingOf(first.gateway);
  const frozen = clothing.wardrobe['frozen-tee'];
  assert.ok(frozen, 'frozen garment still present');
  assert.ok((frozen.zoneWaterG.chest?.sweatG ?? 0) > 0, 'legacy garment participates in design-mode sweat cascade');
  assert.equal(Object.hasOwn(frozen, 'soil'), false, 'legacy garment never gains a soil key');
  assert.equal(frozen.odor, null, 'legacy garment odor stays null');
  assert.ok(Object.hasOwn(clothing.moistureLedger, 'rainInputG'), 'boot fills missing v0.3 ledger keys');

  // Wash the legacy garment: must not crash and must not invent soil keys.
  act(first.gateway, { id: 'rm-f3', type: 'wardrobe', op: 'remove', instanceId: 'frozen-tee', targetLocation: 'laundry' });
  await first.gateway.tick();
  act(first.gateway, { id: 'wash-f3', type: 'wardrobe', op: 'wash', instanceId: 'frozen-tee', rinseWaterG: 20, targetLocation: 'stored' });
  await first.gateway.tick();
  clothing = clothingOf(first.gateway);
  assert.equal(Object.hasOwn(clothing.wardrobe['frozen-tee'], 'soil'), false, 'washing a legacy garment invents no soil key');
  assert.equal(clothing.wardrobe['frozen-tee'].cleanliness, 'washed_wet');

  // Persist and restart: the archive loads again and the legacy shape survives normalization.
  await first.gateway.stop();
  const saved = JSON.parse(readFileSync(first.statePath, 'utf8'));
  const second = await startFullBody(t, { seed: saved });
  for (let i = 0; i < 3; i += 1) await second.gateway.tick();
  const reloaded = clothingOf(second.gateway).wardrobe['frozen-tee'];
  assert.ok(reloaded, 'frozen garment survives restart');
  assert.equal(Object.hasOwn(reloaded, 'soil'), false, 'restart keeps legacy shape');
  assert.equal(reloaded.odor, null);
  assert.ok(sweatBalance(clothingOf(second.gateway)).errorG < 1e-9);
});

// ---------------------------------------------------------------------------
// 15. (Review round 2) A REAL schemaVersion-3 archive whose frozen
//     bodyDefinition.parameterFiles predates v0.3 (all clothing.exposure.*
//     keys absent) must still boot: additive parameter keys feature-gate the
//     soil/odor chemistry instead of throwing at worker import. Water cascade
//     keeps working; per-body sparse overrides revive the gate.
// ---------------------------------------------------------------------------
test('real v3 archive missing frozen exposure parameter keys boots with feature-gated soil chemistry', async (t) => {
  // Build a genuine v3 archive through the real creation entry.
  const createDir = makeTempDir();
  t.after(() => rmSync(createDir, { recursive: true, force: true }));
  const creationPath = join(createDir, 'body-create.json');
  const v3StatePath = join(createDir, 'v3-body-state.json');
  writeFileSync(creationPath, JSON.stringify(buildControlCreationSpec(createDir)));
  const created = await createBody({ creationPath, statePath: v3StatePath, now: () => now });
  assert.ok(created.moduleIds.includes('clothing'));

  // Surgically regress the frozen parameter snapshot to a pre-v0.3 state:
  // drop every clothing.exposure.* key from the captured clothing parameter file.
  const raw = JSON.parse(readFileSync(v3StatePath, 'utf8'));
  assert.equal(raw.schemaVersion, 3, 'real archive is schemaVersion 3');
  const paramRefs = Object.keys(raw.bodyDefinition.parameterFiles ?? {});
  const clothingRef = paramRefs.find((ref) => ref.endsWith('clothing.parameters.json'));
  assert.ok(clothingRef, `frozen parameterFiles includes clothing (refs: ${paramRefs.length})`);
  const frozenValues = raw.bodyDefinition.parameterFiles[clothingRef];
  const exposureKeysBefore = Object.keys(frozenValues).filter((id) => id.startsWith('clothing.exposure.'));
  assert.ok(exposureKeysBefore.length >= 12, 'fresh archive carries the v0.3 exposure keys');
  for (const id of exposureKeysBefore) delete frozenValues[id];
  delete frozenValues['clothing.wearCueCooldownMin'];
  delete frozenValues['clothing.wearAdaptationMin'];
  assert.equal(
    Object.keys(frozenValues).filter((id) => id.startsWith('clothing.exposure.')).length,
    0,
    'regressed frozen parameter file has NO clothing.exposure.* keys at all',
  );
  writeFileSync(v3StatePath, JSON.stringify(raw));

  // Boot the regressed archive: the worker must not die at requireParameter.
  const regressed = JSON.parse(readFileSync(v3StatePath, 'utf8'));
  const body = await startFullBody(t, { seed: regressed });
  act(body.gateway, { id: 'add-tee-v3p', type: 'wardrobe', op: 'add', instanceId: 'tee-v3p', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(body.gateway, { id: 'env-v3p', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(body.gateway, { id: 'cfg-v3p', type: 'wardrobe', op: 'configure_moisture', config: { exposure: {} } });
  act(body.gateway, { id: 'ex-v3p', type: 'exercise', intensity: 0.9, durationMin: 10 });
  for (let i = 0; i < 12; i += 1) await body.gateway.tick();

  const clothing = clothingOf(body.gateway);
  const tee = clothing.wardrobe['tee-v3p'];
  // Water cascade still runs (config-driven, no coefficient needed); but with the
  // frozen keys absent the soil chemistry is gated off — pre-v0.3 behavior.
  assert.ok((tee.zoneWaterG.chest?.sweatG ?? 0) > 0, 'design-mode sweat cascade still runs without exposure coefficients');
  assert.equal(tee.soil.sweatResidue, 0, 'gated: no residue accrual without sweatResidueFraction');
  assert.equal(tee.soil.sebum, 0, 'gated: no sebum deposit');
  assert.equal(clothing.moistureLedger.soilResidueInG, 0, 'gated: residue ledger stays zero');
  assert.equal(clothing.moistureLedger.soilSebumInG, 0, 'gated: sebum ledger stays zero');
  assert.ok(sweatBalance(clothing).errorG < 1e-9, 'water conservation unaffected');
  await body.gateway.stop();

  // Per-body sparse overrides in the SAME frozen archive revive the chemistry:
  // overrides are part of the body, not of the frozen defaults.
  const revived = JSON.parse(readFileSync(v3StatePath, 'utf8'));
  assert.equal(typeof revived.bodyDefinition.parameters, 'object', 'creation spec carries a parameters map');
  for (const id of exposureKeysBefore) {
    // Any explicit non-null numeric override revives the key even though the frozen
    // parameter file lacks it entirely.
    revived.bodyDefinition.parameters[id] = 0.01;
  }
  writeFileSync(v3StatePath, JSON.stringify(revived));
  const bodyB = await startFullBody(t, { seed: revived });
  act(bodyB.gateway, { id: 'add-tee-v3q', type: 'wardrobe', op: 'add', instanceId: 'tee-v3q', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' });
  act(bodyB.gateway, { id: 'env-v3q', type: 'set_environment', airTemperatureC: 32, relativeHumidityPct: 50 });
  act(bodyB.gateway, { id: 'cfg-v3q', type: 'wardrobe', op: 'configure_moisture', config: { exposure: {} } });
  act(bodyB.gateway, { id: 'ex-v3q', type: 'exercise', intensity: 0.9, durationMin: 10 });
  for (let i = 0; i < 12; i += 1) await bodyB.gateway.tick();
  const clothingB = clothingOf(bodyB.gateway);
  assert.ok(
    clothingB.moistureLedger.soilSebumInG > 0 || clothingB.moistureLedger.soilResidueInG > 0,
    'explicit per-body overrides revive the soil chemistry even when frozen defaults lack the keys',
  );
});
