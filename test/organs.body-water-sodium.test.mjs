import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue } from '../json-safe.js';
import { createRecordedNutrition } from '../lib/intake.js';
import * as baseWater from '../organs/human-compartments/body-water/water.ts';
import * as femaleWater from '../organs/human-compartments/body-water/water.female.ts';

const initial = baseWater.initialState;

function eatAction(recordedNutrition, overrides = {}) {
  return {
    type: 'eat',
    volumeMl: 200,
    energyKcal: 300,
    carbohydrateG: 30,
    mealKind: 'solid',
    durationMin: 0,
    ...(recordedNutrition === undefined ? {} : { recordedNutrition }),
    ...overrides,
  };
}

function run(module, {
  fluid = initial,
  kidney = {},
  skin = {},
  lungs = {},
  uterus = {},
  mammaryGlands = {},
  actions = [],
  dt = 60,
} = {}) {
  const transfers = [];
  let written;
  module.heartbeat({
    read: (partId) => {
      if (partId === 'bodyFluid') return fluid;
      if (partId === 'kidney') return kidney;
      if (partId === 'skin') return skin;
      if (partId === 'lungs') return lungs;
      if (partId === 'uterus') return uterus;
      if (partId === 'mammaryGlands') return mammaryGlands;
      return undefined;
    },
    actions,
    dt,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
    transfer: (...args) => transfers.push(args),
  });
  assertJsonValue(written);
  return { written, transfers };
}

function totalWaterTransfer(transfers) {
  return transfers.reduce((sum, [, , , , amount]) => sum + amount, 0);
}

test('initial compartment readings reproduce the reference concentrations and volumes', () => {
  assert.equal(initial.sodiumPoolMmol, 1400);
  assert.equal(initial.potassiumPoolMmol, 3000);
  assert.equal(initial.ecfWaterMl, 10000);
  assert.equal(initial.icfWaterMl, 20000);
  assert.equal(initial.plasmaSodiumMmolL, 140);
  assert.equal(initial.plasmaPotassiumMmolL, 4);
  assert.equal(initial.plasmaOsmolalityMOsmKg, 285);
  assert.equal(initial.plasmaVolumeMl, 2500);
  for (const [key, field] of Object.entries(baseWater.fields)) {
    assert.equal(field.mode, 'absolute', key);
    assert.equal(typeof field.unit, 'string', key);
    assert.ok(Object.hasOwn(initial, key), key);
  }
  assert.equal(Object.keys(baseWater.fields).length, Object.keys(initial).length);
});

test('legacy water-only bodyFluid state bootstraps to consistent pool concentrations without history', () => {
  const { written } = run(baseWater, {
    fluid: { waterVolumeMl: 28400, waterDeficit: 1 },
    dt: 0,
  });
  const scale = 28400 / 30000;
  assert.ok(Math.abs(written.sodiumPoolMmol - 1400 * scale) < 1e-9);
  assert.ok(Math.abs(written.potassiumPoolMmol - 3000 * scale) < 1e-9);
  assert.ok(Math.abs(written.ecfWaterMl + written.icfWaterMl - 28400) < 1e-6);
  assert.ok(written.plasmaSodiumMmolL > 139 && written.plasmaSodiumMmolL < 141);
  assert.ok(written.plasmaPotassiumMmolL > 3.9 && written.plasmaPotassiumMmolL < 4.1);
  assert.ok(written.plasmaOsmolalityMOsmKg > 284 && written.plasmaOsmolalityMOsmKg < 286);
  assert.ok(Math.abs(written.plasmaVolumeMl - written.ecfWaterMl * 0.25) < 1e-9);
});

test('stated new-model pools are not rescaled as legacy state on later rounds', () => {
  const first = run(baseWater, { fluid: initial, dt: 60 });
  const secondFluid = {
    ...first.written,
    waterVolumeMl: first.written.waterVolumeMl - totalWaterTransfer(
      run(baseWater, { fluid: initial, kidney: { urineProductionRequestMl: 100 } }).transfers,
    ),
  };
  const second = run(baseWater, {
    fluid: secondFluid,
    kidney: { urineProductionRequestMl: 100, urineSodiumRequestMmol: 1 },
    dt: 60,
  });
  assert.ok(Math.abs(second.written.sodiumPoolMmol - (1400 - 1)) < 1e-9);
  assert.ok(Math.abs(second.written.potassiumPoolMmol - (3000 + 2 * (67.5 / 1440))) < 1e-9);
});

test('pure water loss raises osmolality while isotonic loss keeps it near reference', () => {
  const pureWater = {
    ...initial,
    waterVolumeMl: 27000,
    waterDeficit: 0.6,
    ecfWaterMl: 9000,
  };
  const isotonic = {
    ...initial,
    waterVolumeMl: 27000,
    waterDeficit: 0.6,
    sodiumPoolMmol: 1260,
    potassiumPoolMmol: 2700,
  };
  const pure = run(baseWater, { fluid: pureWater, dt: 0 }).written;
  const iso = run(baseWater, { fluid: isotonic, dt: 0 }).written;

  assert.ok(pure.plasmaOsmolalityMOsmKg > 315, String(pure.plasmaOsmolalityMOsmKg));
  assert.ok(pure.plasmaSodiumMmolL > 155, String(pure.plasmaSodiumMmolL));
  assert.ok(Math.abs(iso.plasmaOsmolalityMOsmKg - 285.7) < 0.2, String(iso.plasmaOsmolalityMOsmKg));
  assert.ok(iso.plasmaSodiumMmolL < 140, String(iso.plasmaSodiumMmolL));
  assert.ok(pure.plasmaOsmolalityMOsmKg - iso.plasmaOsmolalityMOsmKg > 20);
  assert.ok(Math.abs((pure.ecfWaterMl + pure.icfWaterMl) - 27000) < 1e-6);
  assert.ok(Math.abs((iso.ecfWaterMl + iso.icfWaterMl) - 27000) < 1e-6);
  assert.ok(Math.abs(pure.plasmaVolumeMl - pure.ecfWaterMl * 0.25) < 1e-9);
});

test('sodium intake reads only recordedNutrition.fields.sodiumMg and counts unknown without zero-filling', () => {
  const knownAction = eatAction(createRecordedNutrition({
    source: 'direct',
    fields: { sodiumMg: { value: 1000, status: 'known' } },
  }));
  const estimatedAction = eatAction(createRecordedNutrition({
    source: 'direct',
    fields: { sodiumMg: { value: 230, status: 'estimated' } },
  }));
  const unknownAction = eatAction(createRecordedNutrition({ source: 'direct' }));
  const topLevelOnly = eatAction(undefined, { sodiumMg: 5000, durationMin: 10 });
  const invalidAction = { type: 'eat', volumeMl: 200 }; // parseIntake → null
  const drinkUnknown = { type: 'drink', volumeMl: 240, durationMin: 0 };
  const { written } = run(baseWater, {
    fluid: initial,
    actions: [knownAction, estimatedAction, unknownAction, topLevelOnly, invalidAction, drinkUnknown],
    dt: 60,
  });
  assert.ok(Math.abs(written.sodiumIntakeMmol - (1230 / 22.99)) < 1e-9);
  assert.ok(Math.abs(written.estimatedSodiumIntakeMmol - (230 / 22.99)) < 1e-9);
  assert.equal(written.unaccountedSodiumIntakeCount, 3);
  assert.ok(Math.abs(written.potassiumIntakeMmol - 67.5 / 1440) < 1e-12);
  assert.ok(Math.abs(written.sodiumPoolMmol - (1400 + 1230 / 22.99)) < 1e-9);
  assert.ok(Math.abs(written.potassiumPoolMmol - (3000 + 67.5 / 1440)) < 1e-9);
});

test('a multi-round meal action is counted once per heartbeat invocation, not per round', () => {
  const meal = eatAction(createRecordedNutrition({
    source: 'direct',
    fields: { sodiumMg: { value: 1200, status: 'known' } },
  }), { durationMin: 10 });
  const first = run(baseWater, { fluid: initial, actions: [meal], dt: 60 }).written;
  const second = run(baseWater, { fluid: first, actions: [], dt: 60 }).written;
  assert.ok(Math.abs(first.sodiumIntakeMmol - 1200 / 22.99) < 1e-9);
  assert.equal(first.unaccountedSodiumIntakeCount, 0);
  assert.equal(second.sodiumIntakeMmol, 0);
  assert.ok(Math.abs(second.sodiumPoolMmol - first.sodiumPoolMmol) < 1e-9);
});

test('request-type and concentration-type electrolyte losses are paid from the round-start pools', () => {
  const { written } = run(baseWater, {
    fluid: initial,
    kidney: {
      urineProductionRequestMl: 100,
      urineSodiumRequestMmol: 10,
      urinePotassiumRequestMmol: 20,
    },
    lungs: { respiratoryWaterLossRequestMl: 30 },
    skin: {
      sweatRequestMl: 50,
      sweatSodiumMmolPerL: 40,
      sweatPotassiumMmolPerL: 5,
    },
    dt: 60,
  });
  assert.ok(Math.abs(written.urineSodiumMmol - 10) < 1e-12);
  assert.ok(Math.abs(written.urinePotassiumMmol - 20) < 1e-12);
  assert.ok(Math.abs(written.sweatSodiumMmol - 2) < 1e-12);
  assert.ok(Math.abs(written.sweatPotassiumMmol - 0.25) < 1e-12);
  assert.equal(written.bleedingSodiumMmol, 0);
  assert.equal(written.milkSodiumMmol, 0);
  assert.ok(Math.abs(written.sodiumPoolMmol - (1400 - 12)) < 1e-9);
  assert.ok(Math.abs(written.potassiumPoolMmol - (3000 - 20.25 + 67.5 / 1440)) < 1e-9);
});

test('electrolyte losses scale with paid water when an earlier outlet starves the request', () => {
  const { written, transfers } = run(baseWater, {
    fluid: { ...initial, waterVolumeMl: 40, ecfWaterMl: 40 / 3 },
    kidney: {
      urineProductionRequestMl: 100,
      urineSodiumRequestMmol: 10,
      urinePotassiumRequestMmol: 20,
    },
    skin: {
      sweatRequestMl: 50,
      sweatSodiumMmolPerL: 40,
      sweatPotassiumMmolPerL: 5,
    },
    dt: 0,
  });
  assert.equal(transfers[0][4], 40);
  assert.equal(transfers[2][4], 0);
  assert.ok(Math.abs(written.urineSodiumMmol - 4) < 1e-12);
  assert.ok(Math.abs(written.urinePotassiumMmol - 8) < 1e-12);
  assert.equal(written.sweatSodiumMmol, 0);
  assert.ok(Math.abs(written.sodiumPoolMmol - 1396) < 1e-9);
  assert.ok(Math.abs(written.potassiumPoolMmol - 2992) < 1e-9);
});

test('electrolyte losses clamp to the available pool without double charging and missing upstream concentrations fall back to zero', () => {
  const clamped = run(baseWater, {
    fluid: { ...initial, sodiumPoolMmol: 1, potassiumPoolMmol: 0.5 },
    kidney: {
      urineProductionRequestMl: 100,
      urineSodiumRequestMmol: 10,
      urinePotassiumRequestMmol: 20,
    },
    skin: {
      sweatRequestMl: 50,
      sweatSodiumMmolPerL: 40,
      sweatPotassiumMmolPerL: 5,
    },
    dt: 0,
  }).written;
  assert.ok(Math.abs(clamped.urineSodiumMmol - 1) < 1e-12);
  assert.equal(clamped.sweatSodiumMmol, 0);
  assert.ok(Math.abs(clamped.urinePotassiumMmol - 0.5) < 1e-12);
  assert.equal(clamped.sweatPotassiumMmol, 0);
  assert.equal(clamped.sodiumPoolMmol, 0);
  assert.equal(clamped.potassiumPoolMmol, 0);

  const legacyUpstream = run(baseWater, {
    fluid: { ...initial, waterVolumeMl: 30000 },
    kidney: { urineProductionRequestMl: 10, urineSodiumRequestMmol: Number.NaN },
    skin: { sweatRequestMl: 10 },
    dt: 0,
  }).written;
  assert.equal(legacyUpstream.urineSodiumMmol, 0);
  assert.equal(legacyUpstream.sweatSodiumMmol, 0);
  assert.equal(legacyUpstream.sweatPotassiumMmol, 0);
  assert.ok(Math.abs(legacyUpstream.sodiumPoolMmol - 1400) < 1e-9);
});

test('female bleeding and milk electrolyte losses are charged once in the water-transfer round', () => {
  const { written, transfers } = run(femaleWater, {
    fluid: initial,
    kidney: { urineProductionRequestMl: 10 },
    uterus: {
      bleedingRequestMl: 4,
      bleedingSodiumMmolPerL: 140,
      bleedingPotassiumMmolPerL: 4,
    },
    mammaryGlands: {
      milkRequestMl: 100,
      milkSodiumMmolPerL: 4.83,
      milkPotassiumMmolPerL: 13.86,
    },
    dt: 0,
  });
  assert.equal(transfers[3][4], 4);
  assert.equal(transfers[4][4], 100);
  assert.ok(Math.abs(written.bleedingSodiumMmol - 0.56) < 1e-12);
  assert.ok(Math.abs(written.bleedingPotassiumMmol - 0.016) < 1e-12);
  assert.ok(Math.abs(written.milkSodiumMmol - 0.483) < 1e-12);
  assert.ok(Math.abs(written.milkPotassiumMmol - 1.386) < 1e-12);
  assert.ok(Math.abs(written.sodiumPoolMmol - (1400 - 0.56 - 0.483)) < 1e-9);
  assert.ok(Math.abs(written.potassiumPoolMmol - (3000 - 0.016 - 1.386)) < 1e-9);

  const pureWaterBleed = run(femaleWater, {
    fluid: initial,
    uterus: { bleedingRequestMl: 4, bleedingMl: 0 },
    mammaryGlands: { milkRequestMl: 100 },
    dt: 0,
  }).written;
  assert.equal(pureWaterBleed.bleedingSodiumMmol, 0);
  assert.equal(pureWaterBleed.milkSodiumMmol, 0);
  assert.equal(pureWaterBleed.sodiumPoolMmol, 1400);
});

test('readings are derived from the round-start snapshot and lag one round behind transfers', () => {
  const first = run(baseWater, {
    fluid: { ...initial, waterVolumeMl: 27000, waterDeficit: 0.6, ecfWaterMl: 9000 },
    kidney: { urineProductionRequestMl: 1000 },
    dt: 0,
  });
  assert.equal(first.written.waterVolumeMl, 27000);
  assert.ok(first.written.plasmaOsmolalityMOsmKg > 315);
  const nextWater = 27000 - totalWaterTransfer(first.transfers);
  const second = run(baseWater, {
    fluid: { ...first.written, waterVolumeMl: nextWater },
    dt: 0,
  }).written;
  assert.ok(second.plasmaOsmolalityMOsmKg > first.written.plasmaOsmolalityMOsmKg);
  assert.ok(second.ecfWaterMl + second.icfWaterMl <= nextWater + 1e-6);
});

test('zero water or zero pools fall back to reference concentrations and zero compartments', () => {
  const { written } = run(baseWater, {
    fluid: {
      ...initial,
      waterVolumeMl: 0,
      waterDeficit: 1,
      sodiumPoolMmol: 0,
      potassiumPoolMmol: 0,
    },
    dt: 0,
  });
  assert.equal(written.ecfWaterMl, 0);
  assert.equal(written.icfWaterMl, 0);
  assert.equal(written.plasmaVolumeMl, 0);
  assert.equal(written.plasmaSodiumMmolL, 140);
  assert.equal(written.plasmaPotassiumMmolL, 4);
  assert.equal(written.plasmaOsmolalityMOsmKg, 285);
});

test('sodium and potassium ledger stay conserved across mixed intake, losses and water inflows', () => {
  let fluid = initial;
  let cumulativeSodiumIntake = 0;
  let cumulativePotassiumIntake = 0;
  let cumulativeSodiumLoss = 0;
  let cumulativePotassiumLoss = 0;
  for (let round = 0; round < 30; round++) {
    const actions = round % 5 === 0
      ? [eatAction(createRecordedNutrition({
        source: 'direct',
        fields: { sodiumMg: { value: 600, status: 'known' } },
      }))]
      : [];
    const { written, transfers } = run(baseWater, {
      fluid,
      kidney: {
        urineProductionRequestMl: 1,
        urineSodiumRequestMmol: 0.02,
        urinePotassiumRequestMmol: 67.5 / 1440,
      },
      skin: {
        sweatRequestMl: round % 3 === 0 ? 1 : 0,
        sweatSodiumMmolPerL: 44,
        sweatPotassiumMmolPerL: 5,
      },
      actions,
      dt: 60,
    });
    const nextWater = fluid.waterVolumeMl - totalWaterTransfer(transfers)
      + (round % 2 === 0 ? 25 : 0);
    fluid = { ...written, waterVolumeMl: nextWater };
    cumulativeSodiumIntake += written.sodiumIntakeMmol;
    cumulativePotassiumIntake += written.potassiumIntakeMmol;
    cumulativeSodiumLoss += written.urineSodiumMmol + written.sweatSodiumMmol
      + written.bleedingSodiumMmol + written.milkSodiumMmol;
    cumulativePotassiumLoss += written.urinePotassiumMmol + written.sweatPotassiumMmol
      + written.bleedingPotassiumMmol + written.milkPotassiumMmol;
    assert.ok(fluid.sodiumPoolMmol >= 0 && fluid.potassiumPoolMmol >= 0);
    assert.ok(
      Math.abs(initial.sodiumPoolMmol + cumulativeSodiumIntake - cumulativeSodiumLoss - fluid.sodiumPoolMmol) < 1e-6,
      `sodium round ${round}`,
    );
    assert.ok(
      Math.abs(initial.potassiumPoolMmol + cumulativePotassiumIntake - cumulativePotassiumLoss - fluid.potassiumPoolMmol) < 1e-6,
      `potassium round ${round}`,
    );
  }
  assert.ok(cumulativeSodiumIntake > 0);
  assert.ok(cumulativePotassiumIntake > 0);
});
