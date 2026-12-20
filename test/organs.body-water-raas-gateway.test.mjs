import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createRecordedNutrition } from '../lib/intake.js';
import { validateScenarioStrict } from '../tools/model-validation/schema.mjs';
import { checkpoint } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const femaleManifestPath = join(root, 'body-modules.female.json');
const INITIAL_BODY_WATER_ML = 30000;
const INITIAL_SODIUM_MMOL = 1400;
const INITIAL_POTASSIUM_MMOL = 3000;
const POTASSIUM_INTAKE_PER_ROUND = 67.5 / 1440;

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // A previous gateway in the same test already mocked this method.
    }
  }
}

function bodyFluidState(waterMl, sodiumPoolMmol, potassiumPoolMmol, waterDeficit) {
  const ecfOsmoles = 1.9 * sodiumPoolMmol + 190;
  const icfOsmoles = 1.9 * potassiumPoolMmol;
  const totalOsmoles = ecfOsmoles + icfOsmoles;
  const ecfWaterMl = (waterMl * ecfOsmoles) / totalOsmoles;
  const icfWaterMl = (waterMl * icfOsmoles) / totalOsmoles;
  return {
    waterVolumeMl: waterMl,
    waterDeficit: waterDeficit ?? Math.max(-1, Math.min(1, (INITIAL_BODY_WATER_ML - waterMl) / 500)),
    sodiumPoolMmol,
    potassiumPoolMmol,
    ecfWaterMl,
    icfWaterMl,
    plasmaSodiumMmolL: sodiumPoolMmol / (ecfWaterMl / 1000),
    plasmaPotassiumMmolL: 4 * (potassiumPoolMmol / 3000) * (20000 / icfWaterMl),
    plasmaOsmolalityMOsmKg: totalOsmoles / (waterMl / 1000),
    plasmaVolumeMl: ecfWaterMl / 4,
  };
}

function stateAtOsmolality(ecfWaterMl, icfWaterMl, osmolality = 285) {
  const ecfOsmoles = (osmolality * ecfWaterMl) / 1000;
  const icfOsmoles = (osmolality * icfWaterMl) / 1000;
  const sodiumPoolMmol = (ecfOsmoles - 190) / 1.9;
  const potassiumPoolMmol = icfOsmoles / 1.9;
  return bodyFluidState(
    ecfWaterMl + icfWaterMl,
    sodiumPoolMmol,
    potassiumPoolMmol,
  );
}

function pureWaterDeficitState(waterMl) {
  return bodyFluidState(waterMl, INITIAL_SODIUM_MMOL, INITIAL_POTASSIUM_MMOL);
}

function recordedNutritionWithSodium(sodiumMg, status = 'known') {
  return createRecordedNutrition({
    source: 'direct',
    fields: { sodiumMg: { value: sodiumMg, status } },
  });
}

async function startBody(t, {
  manifestPath = rootManifestPath,
  parts = {},
  parameters,
  profile,
  defaultNsfw = false,
} = {}) {
  silence(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-water-raas-'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts, ...(profile === undefined ? {} : { profile }) }),
    ...(parameters === undefined ? {} : { parameters }),
  }));
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
    defaultNsfw,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return gateway;
}

function queuedWaterMl(stomach) {
  return stomach.mealQueue.reduce((sum, meal) => sum + (meal.remainingWaterMl ?? 0), 0);
}

function emptyWaterAccumulator() {
  return { voidedMl: 0, sweatMl: 0, lungsMl: 0, bleedingMl: 0, milkMl: 0 };
}

function accumulateWater(accumulator, parts) {
  accumulator.voidedMl += parts.bladder.voidedMl;
  accumulator.sweatMl += parts.skin.sweatVolumeMl;
  accumulator.lungsMl += parts.lungs.respiratoryWaterLossMl;
  accumulator.bleedingMl += parts.uterus?.bleedingMl ?? 0;
  accumulator.milkMl += parts.mammaryGlands?.milkMl ?? 0;
}

function waterLedgerMl(parts, initialWaterMl, accumulator) {
  return parts.stomach.waterVolumeMl
    + queuedWaterMl(parts.stomach)
    + parts.smallIntestine.waterVolumeMl
    + (parts.colon?.residueWaterMl ?? 0)
    + (parts.bodyFluid.waterVolumeMl - initialWaterMl)
    + parts.bladder.volumeMl
    + accumulator.voidedMl
    + accumulator.sweatMl
    + accumulator.lungsMl
    + accumulator.bleedingMl
    + accumulator.milkMl;
}

function electrolyteLosses(parts) {
  const fluid = parts.bodyFluid;
  return {
    sodium: fluid.urineSodiumMmol + fluid.sweatSodiumMmol
      + fluid.bleedingSodiumMmol + fluid.milkSodiumMmol,
    potassium: fluid.urinePotassiumMmol + fluid.sweatPotassiumMmol
      + fluid.bleedingPotassiumMmol + fluid.milkPotassiumMmol,
  };
}

test('pure water loss and isotonic loss diverge in osmolality, ADH, thirst and urine while both conserve water and electrolytes', async (t) => {
  const pure = await startBody(t, { parts: { bodyFluid: pureWaterDeficitState(27000) } });
  // 旧式纯水 seed（仅 waterVolumeMl）按迁移契约 bootstrap 为一致浓度池，此处代表等渗失水。
  const isotonic = await startBody(t, { parts: { bodyFluid: { waterVolumeMl: 27000 } } });

  const ledgers = new Map([
    [pure, { water: emptyWaterAccumulator(), sodium: 1400, potassium: 3000 }],
    [isotonic, { water: emptyWaterAccumulator(), sodium: 1260, potassium: 2700 }],
  ]);
  let pureFinal;
  let isotonicFinal;
  for (let round = 1; round <= 5; round++) {
    for (const gateway of [pure, isotonic]) {
      await gateway.tick();
      const parts = gateway.getState().parts;
      const ledger = ledgers.get(gateway);
      accumulateWater(ledger.water, parts);
      const losses = electrolyteLosses(parts);
      ledger.sodium = ledger.sodium - losses.sodium + parts.bodyFluid.sodiumIntakeMmol;
      ledger.potassium = ledger.potassium - losses.potassium + parts.bodyFluid.potassiumIntakeMmol;
      assertClose(parts.bodyFluid.sodiumPoolMmol, ledger.sodium, `sodium ledger round ${round}`);
      assertClose(parts.bodyFluid.potassiumPoolMmol, ledger.potassium, `potassium ledger round ${round}`);
      assertClose(
        parts.bodyFluid.potassiumIntakeMmol,
        POTASSIUM_INTAKE_PER_ROUND,
        `potassium maintenance intake round ${round}`,
        1e-12,
      );
      assertClose(
        waterLedgerMl(parts, 27000, ledger.water),
        0,
        `water ledger round ${round}`,
        1e-6,
      );
      assert.ok(parts.bodyFluid.sodiumPoolMmol >= 0 && parts.bodyFluid.potassiumPoolMmol >= 0);
    }
    pureFinal = pure.getState().parts;
    isotonicFinal = isotonic.getState().parts;
  }

  assert.ok(pureFinal.bodyFluid.plasmaOsmolalityMOsmKg > 310);
  assert.ok(pureFinal.bodyFluid.plasmaSodiumMmolL > 150);
  assert.ok(
    isotonicFinal.bodyFluid.plasmaOsmolalityMOsmKg > 283 && isotonicFinal.bodyFluid.plasmaOsmolalityMOsmKg < 290,
    String(isotonicFinal.bodyFluid.plasmaOsmolalityMOsmKg),
  );
  assert.ok(Math.abs(isotonicFinal.bodyFluid.plasmaSodiumMmolL - 140) < 2);
  assert.ok(pureFinal.bodyFluid.plasmaOsmolalityMOsmKg - isotonicFinal.bodyFluid.plasmaOsmolalityMOsmKg > 20);
  assert.ok(pureFinal.bodyFluid.plasmaSodiumMmolL - isotonicFinal.bodyFluid.plasmaSodiumMmolL > 10);
  assert.ok(pureFinal.hypothalamusAdh.relativeConcentration > isotonicFinal.hypothalamusAdh.relativeConcentration);
  assert.ok(pureFinal.hypothalamusThirst.thirst > isotonicFinal.hypothalamusThirst.thirst);
  assert.ok(pureFinal.kidney.urineOsmolalityRequestMOsmKg > isotonicFinal.kidney.urineOsmolalityRequestMOsmKg);
  assert.ok(pureFinal.kidney.urineProductionRequestMl < isotonicFinal.kidney.urineProductionRequestMl);
  assert.ok(pureFinal.bodyFluid.plasmaVolumeMl < 2500);
  assert.ok(isotonicFinal.bodyFluid.plasmaVolumeMl < 2500);
  assert.ok(Math.abs(pureFinal.bodyFluid.plasmaVolumeMl - pureFinal.bodyFluid.ecfWaterMl / 4) < 1e-9);
});

test('high-salt meal raises sodium/posmotic drives and natriuresis, differs from plain water, and counts duration meals once', async (t) => {
  const salt = await startBody(t);
  const water = await startBody(t);

  const saltMeal = recordedNutritionWithSodium(3000, 'known');
  const submittedSalt = salt.submitAction({
    id: 'high-salt-meal',
    type: 'eat',
    volumeMl: 300,
    energyKcal: 500,
    carbohydrateG: 50,
    fatG: 15,
    mealKind: 'mixed',
    durationMin: 3,
    recordedNutrition: saltMeal,
  });
  assert.equal(submittedSalt.statusCode, 202);
  const submittedWater = water.submitAction({
    id: 'plain-water',
    type: 'drink',
    volumeMl: 240,
    energyKcal: 0,
    durationMin: 0,
    recordedNutrition: recordedNutritionWithSodium(0, 'known'),
  });
  assert.equal(submittedWater.statusCode, 202);

  const saltLedger = { water: emptyWaterAccumulator(), sodium: 1400, potassium: 3000 };
  const waterLedger = { water: emptyWaterAccumulator(), sodium: 1400, potassium: 3000 };
  let saltParts;
  let waterParts;
  for (let round = 1; round <= 5; round++) {
    await salt.tick();
    await water.tick();
    saltParts = salt.getState().parts;
    waterParts = water.getState().parts;
    for (const [parts, ledger, label] of [
      [saltParts, saltLedger, 'salt'],
      [waterParts, waterLedger, 'water'],
    ]) {
      accumulateWater(ledger.water, parts);
      const losses = electrolyteLosses(parts);
      ledger.sodium = ledger.sodium - losses.sodium + parts.bodyFluid.sodiumIntakeMmol;
      ledger.potassium = ledger.potassium - losses.potassium + parts.bodyFluid.potassiumIntakeMmol;
      assertClose(parts.bodyFluid.sodiumPoolMmol, ledger.sodium, `${label} sodium ledger round ${round}`);
      assertClose(parts.bodyFluid.potassiumPoolMmol, ledger.potassium, `${label} potassium ledger round ${round}`);
      const expectedLedgerMl = label === 'salt' ? 0 : 240;
      assertClose(waterLedgerMl(parts, INITIAL_BODY_WATER_ML, ledger.water), expectedLedgerMl, `${label} water ledger round ${round}`, 1e-6);
    }
    if (round === 1) {
      assertClose(saltParts.bodyFluid.sodiumIntakeMmol, 3000 / 22.99, 'known sodium intake counted in round 1');
      assert.equal(saltParts.bodyFluid.estimatedSodiumIntakeMmol, 0);
      assert.equal(saltParts.bodyFluid.unaccountedSodiumIntakeCount, 0);
      assertClose(
        saltParts.bodyFluid.sodiumPoolMmol,
        INITIAL_SODIUM_MMOL + 3000 / 22.99,
        'first round pool only gains the recorded sodium',
      );
    } else {
      assert.equal(saltParts.bodyFluid.sodiumIntakeMmol, 0, `durationMin meal must not be recounted in round ${round}`);
      assert.equal(saltParts.bodyFluid.unaccountedSodiumIntakeCount, 0);
    }
    assert.equal(waterParts.bodyFluid.sodiumIntakeMmol, 0);
    assert.equal(waterParts.bodyFluid.unaccountedSodiumIntakeCount, 0);
  }

  assert.ok(saltParts.bodyFluid.plasmaSodiumMmolL > 144, String(saltParts.bodyFluid.plasmaSodiumMmolL));
  assert.ok(saltParts.bodyFluid.plasmaOsmolalityMOsmKg > 292);
  assert.ok(saltParts.hypothalamusAdh.relativeConcentration > 1.3);
  assert.ok(saltParts.hypothalamusThirst.thirst > 30, String(saltParts.hypothalamusThirst.thirst));
  assert.ok(saltParts.kidney.urineSodiumRequestMmol > 0.04);
  assert.ok(saltParts.kidney.reninRelative < 1);
  assert.ok(saltParts.kidney.angiotensinIIRelative < 1);
  assert.ok(waterParts.bodyFluid.plasmaOsmolalityMOsmKg < saltParts.bodyFluid.plasmaOsmolalityMOsmKg);
  assert.ok(waterParts.hypothalamusThirst.thirst < saltParts.hypothalamusThirst.thirst);
  assert.ok(waterParts.hypothalamusAdh.relativeConcentration < saltParts.hypothalamusAdh.relativeConcentration);

  // 估算与未知钠摄入走同一真实 Gateway 路径；未知只计数，不冒充 0。
  const estimated = salt.submitAction({
    id: 'estimated-sodium-meal',
    type: 'eat',
    volumeMl: 100,
    energyKcal: 150,
    carbohydrateG: 10,
    mealKind: 'solid',
    durationMin: 2,
    recordedNutrition: recordedNutritionWithSodium(230, 'estimated'),
  });
  assert.equal(estimated.statusCode, 202);
  await salt.tick();
  let parts = salt.getState().parts;
  assertClose(parts.bodyFluid.sodiumIntakeMmol, 230 / 22.99, 'estimated sodium enters total intake');
  assertClose(parts.bodyFluid.estimatedSodiumIntakeMmol, 230 / 22.99, 'estimated sodium is flagged estimated');
  assert.equal(parts.bodyFluid.unaccountedSodiumIntakeCount, 0);
  await salt.tick();
  parts = salt.getState().parts;
  assert.equal(parts.bodyFluid.sodiumIntakeMmol, 0, 'estimated durationMin meal is counted once');

  const unknown = salt.submitAction({
    id: 'unknown-sodium-meal',
    type: 'eat',
    volumeMl: 100,
    energyKcal: 150,
    carbohydrateG: 10,
    mealKind: 'solid',
    durationMin: 0,
  });
  assert.equal(unknown.statusCode, 202);
  await salt.tick();
  parts = salt.getState().parts;
  assert.equal(parts.bodyFluid.sodiumIntakeMmol, 0);
  assert.equal(parts.bodyFluid.unaccountedSodiumIntakeCount, 1, 'missing recorded sodium is counted as unaccounted');
});

test('isotonic volume expansion and depletion move RAAS, ANP, GFR and the preload-CO-BP chain in one direction', async (t) => {
  const normal = await startBody(t);
  const low = await startBody(t, { parts: { bodyFluid: stateAtOsmolality(8000, 16000) } });
  const high = await startBody(t, { parts: { bodyFluid: stateAtOsmolality(12000, 24000) } });
  const highAnp = await startBody(t, {
    parts: {
      heart: {
        heartRatePerMin: 70,
        strokeVolumeMl: 70,
        cardiacOutputMlMin: 4900,
        maxCardiacOutputMlMin: 16380,
        anpRelative: 2,
      },
    },
  });

  for (let round = 1; round <= 3; round++) {
    for (const gateway of [normal, low, high, highAnp]) await gateway.tick();
  }
  const n = normal.getState().parts;
  const lo = low.getState().parts;
  const hi = high.getState().parts;
  const anp = highAnp.getState().parts;

  for (const parts of [n, lo, hi]) {
    assert.ok(Math.abs(parts.bodyFluid.plasmaOsmolalityMOsmKg - 285) < 0.1);
  }
  assert.ok(lo.bodyFluid.ecfWaterMl < n.bodyFluid.ecfWaterMl);
  assert.ok(n.bodyFluid.ecfWaterMl < hi.bodyFluid.ecfWaterMl);
  assert.ok(lo.bodyFluid.plasmaVolumeMl < n.bodyFluid.plasmaVolumeMl);
  assert.ok(n.bodyFluid.plasmaVolumeMl < hi.bodyFluid.plasmaVolumeMl);

  assert.ok(lo.kidney.reninRelative > n.kidney.reninRelative);
  assert.ok(n.kidney.reninRelative > hi.kidney.reninRelative);
  assert.ok(lo.kidney.angiotensinIIRelative > n.kidney.angiotensinIIRelative);
  assert.ok(n.kidney.angiotensinIIRelative > hi.kidney.angiotensinIIRelative);
  assert.ok(lo.adrenal.aldosteroneRelative > n.adrenal.aldosteroneRelative);
  assert.ok(n.adrenal.aldosteroneRelative > hi.adrenal.aldosteroneRelative);
  assert.ok(lo.kidney.urineSodiumRequestMmol < n.kidney.urineSodiumRequestMmol);
  assert.ok(n.kidney.urineSodiumRequestMmol < hi.kidney.urineSodiumRequestMmol);
  assert.ok(lo.kidney.urinePotassiumRequestMmol < hi.kidney.urinePotassiumRequestMmol);

  assert.ok(lo.heart.anpRelative < n.heart.anpRelative);
  assert.ok(n.heart.anpRelative < hi.heart.anpRelative);
  assert.ok(hi.heart.anpRelative - 1 < 0.001, 'ANP moves slowly in a few acute rounds');
  assert.ok(lo.hypothalamusThirst.thirst > 30, 'volume-only thirst below the osmolality threshold');
  assert.equal(n.hypothalamusThirst.thirst, 0);
  assert.equal(hi.hypothalamusThirst.thirst, 0);
  assert.ok(lo.hypothalamusAdh.relativeConcentration > n.hypothalamusAdh.relativeConcentration);

  assert.ok(lo.blood.bloodVolumeMl < n.blood.bloodVolumeMl);
  assert.ok(n.blood.bloodVolumeMl < hi.blood.bloodVolumeMl);
  assert.ok(lo.heart.cardiacOutputMlMin < n.heart.cardiacOutputMlMin);
  assert.ok(n.heart.cardiacOutputMlMin < hi.heart.cardiacOutputMlMin);
  assert.ok(lo.blood.systolicMmHg < n.blood.systolicMmHg);
  assert.ok(n.blood.systolicMmHg < hi.blood.systolicMmHg);
  assert.equal(n.blood.systolicMmHg, 120);
  assert.equal(n.blood.diastolicMmHg, 80);
  assert.ok(lo.blood.gfrMlMin < n.blood.gfrMlMin);
  assert.ok(n.blood.gfrMlMin < hi.blood.gfrMlMin);

  assert.ok(anp.kidney.reninRelative < n.kidney.reninRelative, 'ANP suppresses renin');
  assert.ok(anp.kidney.urineSodiumRequestMmol > n.kidney.urineSodiumRequestMmol, 'ANP promotes natriuresis');
  assert.equal(anp.blood.systolicMmHg, n.blood.systolicMmHg, 'ANP does not alter the MAP proxy');
  assert.equal(anp.blood.gfrMlMin, n.blood.gfrMlMin, 'ANP does not alter the GFR proxy');
});

test('ADH concentration and urine dilution direction are visible through the gateway', async (t) => {
  const normal = await startBody(t);
  const lowAdh = await startBody(t, { parts: { hypothalamusAdh: { relativeConcentration: 0.1 } } });
  const highAdh = await startBody(t, { parts: { hypothalamusAdh: { relativeConcentration: 3 } } });
  await normal.tick();
  await lowAdh.tick();
  await highAdh.tick();
  const n = normal.getState().parts;
  const lo = lowAdh.getState().parts;
  const hi = highAdh.getState().parts;

  assert.equal(lo.kidney.urineOsmolalityRequestMOsmKg, 60);
  assert.equal(n.kidney.urineOsmolalityRequestMOsmKg, 600);
  assert.equal(hi.kidney.urineOsmolalityRequestMOsmKg, 1200);
  assert.ok(lo.kidney.urineProductionRequestMl > n.kidney.urineProductionRequestMl);
  assert.ok(n.kidney.urineProductionRequestMl > hi.kidney.urineProductionRequestMl);
  assert.ok(lo.kidney.urineOsmolalityRequestMOsmKg >= 50 && hi.kidney.urineOsmolalityRequestMOsmKg <= 1200);
});

test('female bleeding defaults to water-only, explicit concentrations charge once, and milk ejection never double-charges', async (t) => {
  const mensesDefault = await startBody(t, {
    manifestPath: femaleManifestPath,
    parts: { ovaries: { cycleDay: 0 } },
  });
  const mensesOverride = await startBody(t, {
    manifestPath: femaleManifestPath,
    parts: { ovaries: { cycleDay: 0 } },
    parameters: {
      'uterus.bleedingSodiumMmolPerL': 140,
      'uterus.bleedingPotassiumMmolPerL': 4,
    },
  });

  for (const [gateway, label, sodiumConcentration, potassiumConcentration] of [
    [mensesDefault, 'default', 0, 0],
    [mensesOverride, 'override', 140, 4],
  ]) {
    const accumulator = emptyWaterAccumulator();
    let sodiumPool = 1400;
    let potassiumPool = 3000;
    for (let round = 1; round <= 4; round++) {
      await gateway.tick();
      const parts = gateway.getState().parts;
      assert.ok(parts.uterus.bleedingRequestMl > 0, `${label} round ${round}: bleeding request`);
      if (round === 1) {
        assert.equal(parts.uterus.bleedingMl, 0, `${label}: round 1 writes request only`);
      } else {
        assert.ok(parts.uterus.bleedingMl > 0, `${label} round ${round}: previous request is paid`);
        assertClose(
          parts.bodyFluid.bleedingSodiumMmol,
          parts.uterus.bleedingMl * sodiumConcentration / 1000,
          `${label} round ${round}: bleeding sodium charged once`,
          1e-12,
        );
        assertClose(
          parts.bodyFluid.bleedingPotassiumMmol,
          parts.uterus.bleedingMl * potassiumConcentration / 1000,
          `${label} round ${round}: bleeding potassium charged once`,
          1e-12,
        );
      }
      assertClose(parts.uterus.bleedingSodiumMmolPerL, sodiumConcentration, `${label}: uterus sodium concentration field`);
      assertClose(parts.uterus.bleedingPotassiumMmolPerL, potassiumConcentration, `${label}: uterus potassium concentration field`);
      accumulateWater(accumulator, parts);
      const losses = electrolyteLosses(parts);
      sodiumPool = sodiumPool - losses.sodium + parts.bodyFluid.sodiumIntakeMmol;
      potassiumPool = potassiumPool - losses.potassium + parts.bodyFluid.potassiumIntakeMmol;
      assertClose(parts.bodyFluid.sodiumPoolMmol, sodiumPool, `${label} sodium ledger round ${round}`);
      assertClose(parts.bodyFluid.potassiumPoolMmol, potassiumPool, `${label} potassium ledger round ${round}`);
      assertClose(waterLedgerMl(parts, INITIAL_BODY_WATER_ML, accumulator), 0, `${label} water ledger round ${round}`, 1e-6);
    }
  }

  const lactating = await startBody(t, {
    manifestPath: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 10 },
      mammaryGlands: { lactating: true },
    },
    profile: { lactating: true },
    defaultNsfw: true,
  });
  assert.equal(
    lactating.submitAction({ id: 'express-lactation', type: 'express_milk', durationMin: 15, bilateral: true }).statusCode,
    202,
  );
  const accumulator = emptyWaterAccumulator();
  let sodiumPool = 1400;
  let potassiumPool = 3000;
  let sawMilk = false;
  let sawEjection = false;
  for (let round = 1; round <= 8; round++) {
    await lactating.tick();
    const parts = lactating.getState().parts;
    const milkMl = parts.mammaryGlands.milkMl;
    assertClose(
      parts.bodyFluid.milkSodiumMmol,
      milkMl * 4.83 / 1000,
      `milk sodium follows paid milk only round ${round}`,
      1e-12,
    );
    assertClose(
      parts.bodyFluid.milkPotassiumMmol,
      milkMl * 13.86 / 1000,
      `milk potassium follows paid milk only round ${round}`,
      1e-12,
    );
    if (milkMl > 0) sawMilk = true;
    if (parts.mammaryGlands.ejectedMilkMl > 0) {
      sawEjection = true;
      assert.ok(parts.mammaryGlands.ejectedMilkMl > 1, 'ejection moves a meaningful volume');
      assert.ok(
        Math.abs(
          parts.bodyFluid.milkSodiumMmol
            - (milkMl + parts.mammaryGlands.ejectedMilkMl) * 4.83 / 1000,
        ) > 1e-6,
        'ejectedMilkMl is not charged to bodyFluid sodium a second time',
      );
    }
    accumulateWater(accumulator, parts);
    const losses = electrolyteLosses(parts);
    sodiumPool = sodiumPool - losses.sodium + parts.bodyFluid.sodiumIntakeMmol;
    potassiumPool = potassiumPool - losses.potassium + parts.bodyFluid.potassiumIntakeMmol;
    assertClose(parts.bodyFluid.sodiumPoolMmol, sodiumPool, `lactation sodium ledger round ${round}`);
    assertClose(parts.bodyFluid.potassiumPoolMmol, potassiumPool, `lactation potassium ledger round ${round}`);
    assertClose(waterLedgerMl(parts, INITIAL_BODY_WATER_ML, accumulator), 0, `lactation water ledger round ${round}`, 1e-6);
  }
  assert.equal(sawMilk, true, 'lactating body pays milk');
  assert.equal(sawEjection, true, 'oxytocin let-down ejects stored milk within the window');
});

test('a failed heartbeat aborts the round without committing any partial water or electrolyte state', async (t) => {
  const gateway = await startBody(t, {
    parts: { adrenal: { cortisolNmolL: 180, aldosteroneRelative: -1 } },
  });
  const before = gateway.getState();
  const tick = await gateway.tick();
  assert.equal(tick.failed, true);
  const after = gateway.getState();
  assert.deepEqual(after, before);
});

test('water-sodium scenarios replay with distinct high-salt and pure-water directions', () => {
  const saltPath = join(root, 'scenarios/water-sodium-high-salt-meal.json');
  const purePath = join(root, 'scenarios/water-sodium-pure-water-deficit.json');
  for (const file of [saltPath, purePath]) {
    validateScenarioStrict(JSON.parse(readFileSync(file, 'utf8')));
  }
  const salt = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/water-sodium-high-salt-meal.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  const pure = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/water-sodium-pure-water-deficit.json'],
    { cwd: root, encoding: 'utf8' },
  ));

  const saltAt = (minute) => salt.observations.find((entry) => entry.simMin === minute);
  const pureAt = (minute) => pure.observations.find((entry) => entry.simMin === minute);
  assertClose(saltAt(1)['bodyFluid.sodiumIntakeMmol'], 3000 / 22.99, 'scenario known sodium intake');
  assert.equal(saltAt(1)['bodyFluid.unaccountedSodiumIntakeCount'], 0);
  assert.equal(saltAt(10)['bodyFluid.sodiumIntakeMmol'], 0, 'scenario durationMin meal counted once');

  assert.ok(pureAt(0)['bodyFluid.plasmaOsmolalityMOsmKg'] > 310);
  assert.ok(pureAt(10)['hypothalamusThirst.thirst'] > 90);
  assert.ok(pureAt(10)['hypothalamusAdh.relativeConcentration'] > 1.5);
  assert.ok(pureAt(10)['kidney.reninRelative'] > 1);
  assert.equal(pureAt(10)['kidney.urineSodiumRequestMmol'], 0);

  assert.ok(saltAt(10)['bodyFluid.plasmaOsmolalityMOsmKg'] > 292);
  assert.ok(saltAt(10)['hypothalamusThirst.thirst'] > 40);
  assert.ok(saltAt(10)['hypothalamusAdh.relativeConcentration'] > 1.5);
  assert.ok(saltAt(10)['kidney.reninRelative'] < 1);
  assert.ok(saltAt(10)['kidney.angiotensinIIRelative'] < 1);
  assert.ok(saltAt(10)['kidney.urineSodiumRequestMmol'] > 0.05);
  assert.ok(saltAt(10)['bodyFluid.plasmaOsmolalityMOsmKg'] < pureAt(10)['bodyFluid.plasmaOsmolalityMOsmKg'] - 20);
  assert.ok(saltAt(10)['bodyFluid.plasmaVolumeMl'] > pureAt(10)['bodyFluid.plasmaVolumeMl']);
});
