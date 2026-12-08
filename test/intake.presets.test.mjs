import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import {
  FOOD_CATALOG_VERSION,
  getFoodCatalog,
  getFoodPreset,
  listFoodPresets,
  resolveCatalogIntake,
} from '../lib/food-catalog.js';
import {
  RECORDED_NUTRITION_FIELD_NAMES,
  buildRecordedNutritionFromIntake,
  createRecordedNutrition,
  parseIntake,
  readIntakePayload,
  readIntakeRecord,
  validateRecordedNutrition,
} from '../lib/intake.ts';
import { checkpoint } from '../test-support/harness.mjs';
import { createBodyTools } from '../tools.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function fakeExec({ sessionId = 'session-intake', callId = 'call-1' } = {}) {
  return {
    agent: { session: { id: sessionId } },
    callId,
    signal: new AbortController().signal,
  };
}

async function startRealBody(t, { wallTimeMs = Date.parse('2026-12-08T08:00:00+08:00'), profile = { timezoneOffsetMin: 480 } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-intake-presets-'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint({ wallTimeMs, simulatedSeconds: 0, profile })));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const gateway = startGateway({
    manifestPath: join(root, 'body-modules.json'),
    statePath,
    port: 0,
    autoTick: false,
    now: () => wallTimeMs,
    requireBinding: false,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return { gateway, statePath };
}

test('lib/intake.ts enforces known/estimated/unknown provenance and rejects unknown=0', () => {
  const valid = createRecordedNutrition({
    source: 'catalog',
    catalogVersion: FOOD_CATALOG_VERSION,
    presetId: 'plain_water_250ml',
    fields: {
      waterMl: { value: 250, status: 'known' },
      energyKcal: { value: 0, status: 'known' },
      lactoseG: { value: 0, status: 'known' },
      caffeineMg: { value: 0, status: 'known' },
    },
  });
  assert.equal(validateRecordedNutrition(valid), null);
  assert.equal(valid.fields.waterMl.status, 'known');
  assert.equal(valid.fields.sodiumMg.status, 'unknown');
  assert.equal(valid.fields.sodiumMg.value, null);
  assert.deepEqual(Object.keys(valid.fields), [...RECORDED_NUTRITION_FIELD_NAMES]);

  // Unknown must never be encoded as 0.
  assert.throws(
    () => createRecordedNutrition({
      source: 'direct',
      fields: { lactoseG: { value: 0, status: 'unknown' } },
    }),
    /must have value null/,
  );

  const badAction = {
    type: 'drink',
    volumeMl: 250,
    energyKcal: 0,
    recordedNutrition: {
      ...valid,
      fields: {
        ...valid.fields,
        sodiumMg: { value: 0, status: 'unknown', unit: 'mg' },
      },
    },
  };
  assert.match(String(readIntakePayload(badAction)), /unknown.*null/);
  assert.equal(parseIntake(badAction, 60), null);

  // Omitted nutrition fields stay unknown (null) in readIntakeRecord while modeled fields keep legacy defaults.
  const bareDrink = { type: 'drink', volumeMl: 250 };
  const record = readIntakeRecord(bareDrink);
  assert.equal(typeof record, 'object');
  assert.equal(record.modeled.volumeMl, 250);
  assert.equal(record.modeled.energyKcal, 0);
  assert.equal(record.modeled.carbohydrateG, 0);
  assert.equal(record.modeled.fatG, null);
  assert.equal(record.recorded.fields.waterMl.status, 'unknown');
  assert.equal(record.recorded.fields.waterMl.value, null);
  assert.equal(record.recorded.fields.energyKcal.status, 'unknown');
  assert.equal(record.recorded.fields.energyKcal.value, null);
  assert.equal(record.recorded.fields.lactoseG.status, 'unknown');
  assert.equal(record.recorded.fields.lactoseG.value, null);
  assert.equal(record.recorded.fields.caffeineMg.status, 'unknown');
  assert.equal(record.recorded.fields.caffeineMg.value, null);

  // LLM helper distinguishes explicit known vs LLM estimated vs unknown null.
  const llmRecord = buildRecordedNutritionFromIntake(
    { type: 'eat', volumeMl: 200, energyKcal: 350, carbohydrateG: 40, fatG: 12, fatGSource: 'estimate' },
    { source: 'llm', explicitKeys: ['carbohydrateG'] },
  );
  assert.equal(llmRecord.fields.carbohydrateG.status, 'known');
  assert.equal(llmRecord.fields.energyKcal.status, 'estimated');
  assert.equal(llmRecord.fields.fatG.status, 'estimated');
  assert.equal(llmRecord.fields.lactoseG.status, 'unknown');
  assert.equal(llmRecord.fields.lactoseG.value, null);
  assert.equal(llmRecord.fields.caffeineMg.status, 'unknown');
  assert.equal(llmRecord.fields.caffeineMg.value, null);
});

test('versioned food catalog resolves breakfast variants, portion scaling, and drink substitution without double-counting', () => {
  const catalog = getFoodCatalog();
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.catalogVersion, FOOD_CATALOG_VERSION);
  assert.ok(listFoodPresets({ kind: 'meal' }).presets.length >= 2);
  assert.ok(getFoodPreset('black_coffee_240ml'));
  assert.ok(getFoodPreset('plain_water_250ml'));

  const regular = resolveCatalogIntake({ presetId: 'breakfast_regular_milk' });
  const lactoseFree = resolveCatalogIntake({ presetId: 'breakfast_lactose_free_milk' });
  assert.equal(regular.status, 'hit');
  assert.equal(lactoseFree.status, 'hit');
  assert.equal(regular.actions.length, 2);
  assert.equal(lactoseFree.actions.length, 2);
  assert.deepEqual(regular.actions.map((a) => a.type), ['eat', 'drink']);

  // Regular vs lactose-free breakfast: identical modeled fields, only lactoseG differs.
  const [regEat, regDrink] = regular.actions;
  const [lfEat, lfDrink] = lactoseFree.actions;
  assert.equal(regEat.volumeMl, 180);
  assert.equal(regDrink.volumeMl, 250);
  assert.equal(regEat.energyKcal, 218);
  assert.equal(regDrink.energyKcal, 157);
  assert.equal(regEat.carbohydrateG, 24.6);
  assert.equal(regDrink.carbohydrateG, 12.4);
  assert.equal(regular.summary.modeled.totalVolumeMl, 430);
  assert.equal(regular.summary.modeled.energyKcal, 375);
  assert.equal(regular.summary.modeled.carbohydrateG, 37);

  assert.deepEqual(
    { v: lfEat.volumeMl, e: lfEat.energyKcal, c: lfEat.carbohydrateG, f: lfEat.fatG },
    { v: regEat.volumeMl, e: regEat.energyKcal, c: regEat.carbohydrateG, f: regEat.fatG },
  );
  assert.deepEqual(
    { v: lfDrink.volumeMl, e: lfDrink.energyKcal, c: lfDrink.carbohydrateG, f: lfDrink.fatG },
    { v: regDrink.volumeMl, e: regDrink.energyKcal, c: regDrink.carbohydrateG, f: regDrink.fatG },
  );
  assert.deepEqual(regDrink.recordedNutrition.fields.lactoseG, { value: 12.4, status: 'known', unit: 'g' });
  assert.deepEqual(lfDrink.recordedNutrition.fields.lactoseG, { value: 0, status: 'known', unit: 'g' });
  assert.deepEqual(regular.summary.recorded.fields.lactoseG, { value: 12.4, status: 'known', unit: 'g' });
  assert.deepEqual(lactoseFree.summary.recorded.fields.lactoseG, { value: 0, status: 'known', unit: 'g' });

  // Portion scaling (1.5x) + drink substitution to black coffee: milk is completely replaced, zero double-counting.
  const coffeeSub = resolveCatalogIntake({
    presetId: 'breakfast_regular_milk',
    portionScale: 1.5,
    drinkId: 'black_coffee_240ml',
  });
  assert.equal(coffeeSub.status, 'hit');
  assert.equal(coffeeSub.actions.length, 2);
  assert.equal(coffeeSub.actions[0].type, 'eat');
  assert.equal(coffeeSub.actions[0].volumeMl, 270);
  assert.equal(coffeeSub.actions[0].energyKcal, 327);
  assert.equal(coffeeSub.actions[0].carbohydrateG, 36.9);
  assert.equal(coffeeSub.actions[1].type, 'drink');
  assert.equal(coffeeSub.actions[1].volumeMl, 360);
  assert.equal(coffeeSub.actions[1].energyKcal, 3);
  assert.equal(coffeeSub.actions[1].carbohydrateG, 0);
  assert.deepEqual(coffeeSub.actions[1].recordedNutrition.fields.caffeineMg, {
    value: 142.5,
    status: 'estimated',
    unit: 'mg',
  });
  // Unknown sodium stays null even after scaling and meal aggregation!
  assert.deepEqual(coffeeSub.actions[1].recordedNutrition.fields.sodiumMg, {
    value: null,
    status: 'unknown',
    unit: 'mg',
  });
  assert.deepEqual(coffeeSub.summary.recorded.fields.sodiumMg, {
    value: null,
    status: 'unknown',
    unit: 'mg',
  });
  assert.deepEqual(coffeeSub.summary.recorded.fields.lactoseG, {
    value: 0,
    status: 'known',
    unit: 'g',
  });
  assert.equal(coffeeSub.summary.modeled.energyKcal, 330);
  assert.equal(coffeeSub.summary.modeled.carbohydrateG, 36.9);

  // Natural-language deterministic parsing: drink swap to plain water, scaling, and drink removal.
  const nlWater = resolveCatalogIntake({ description: '半份无乳糖奶早餐，饮品换成白水' });
  assert.equal(nlWater.status, 'hit');
  assert.equal(nlWater.actions[0].volumeMl, 90);
  assert.equal(nlWater.actions[0].energyKcal, 109);
  assert.equal(nlWater.actions[1].type, 'drink');
  assert.equal(nlWater.actions[1].volumeMl, 125);
  assert.equal(nlWater.actions[1].energyKcal, 0);
  assert.equal(nlWater.actions[1].recordedNutrition.fields.waterMl.value, 125);
  assert.equal(nlWater.actions[1].recordedNutrition.fields.sodiumMg.status, 'unknown');
  assert.equal(nlWater.actions[1].recordedNutrition.fields.sodiumMg.value, null);

  const noDrink = resolveCatalogIntake({ presetId: 'breakfast_regular_milk', drinkId: null });
  assert.equal(noDrink.status, 'hit');
  assert.equal(noDrink.actions.length, 1);
  assert.equal(noDrink.actions[0].type, 'eat');

  // Explicit misses & errors.
  assert.equal(resolveCatalogIntake({ description: '吃了一碗牛肉面' }).status, 'miss');
  assert.equal(resolveCatalogIntake({ description: '喝了两口温水' }).status, 'miss');
  assert.equal(resolveCatalogIntake({ presetId: 'unknown_meal_id' }).status, 'miss');
  assert.equal(resolveCatalogIntake({ presetId: 'breakfast_regular_milk', portionScale: 0 }).status, 'error');
  assert.equal(resolveCatalogIntake({ presetId: 'breakfast_regular_milk', portionScale: -1 }).status, 'error');
  assert.equal(resolveCatalogIntake({ presetId: 'breakfast_regular_milk', drinkId: 'matcha_latte' }).status, 'error');
  assert.equal(resolveCatalogIntake({ type: 'drink', presetId: 'breakfast_regular_milk' }).status, 'error');
  assert.equal(resolveCatalogIntake({ presetId: 'plain_water_250ml', drinkId: 'black_coffee_240ml' }).status, 'error');
});

test('real Gateway produces identical GI, hydration, and sleep states for regular vs lactose-free milk breakfast while bypassing LLM', async (t) => {
  let llmCalls = 0;
  const forbidLlmTranslator = {
    async translate() {
      llmCalls += 1;
      throw new Error('LLM translator must not be invoked for catalog hits');
    },
  };

  const bodyReg = await startRealBody(t);
  const bodyLf = await startRealBody(t);
  const toolsReg = createBodyTools(bodyReg.gateway, { translator: forbidLlmTranslator });
  const toolsLf = createBodyTools(bodyLf.gateway, { translator: forbidLlmTranslator });

  const resReg = await toolsReg.body_act.execute(
    { type: 'eat', presetId: 'breakfast_regular_milk' },
    fakeExec({ sessionId: 'sess-reg', callId: 'breakfast-1' }),
  );
  const resLf = await toolsLf.body_act.execute(
    { type: 'eat', description: '标准早餐（无乳糖奶）' },
    fakeExec({ sessionId: 'sess-lf', callId: 'breakfast-1' }),
  );
  assert.equal(resReg.ok, true);
  assert.equal(resReg.statusCode, 202);
  assert.equal(resLf.ok, true);
  assert.equal(resLf.statusCode, 202);
  assert.equal(llmCalls, 0);
  assert.equal(resReg.receipt.receipts.length, 2);
  assert.equal(resLf.receipt.receipts.length, 2);

  // Idempotent replay & conflict detection on catalog preset calls.
  const replay = await toolsReg.body_act.execute(
    { type: 'eat', presetId: 'breakfast_regular_milk' },
    fakeExec({ sessionId: 'sess-reg', callId: 'breakfast-1' }),
  );
  assert.equal(replay.ok, true);
  assert.equal(replay.statusCode, 200);
  const conflict = await toolsReg.body_act.execute(
    { type: 'eat', presetId: 'breakfast_regular_milk', drinkId: 'black_coffee_240ml' },
    fakeExec({ sessionId: 'sess-reg', callId: 'breakfast-1' }),
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.statusCode, 409);

  // Verify recordedNutrition is persisted separately on the actions.
  const regCheckpoint = JSON.parse(readFileSync(bodyReg.statePath, 'utf8'));
  const lfCheckpoint = JSON.parse(readFileSync(bodyLf.statePath, 'utf8'));
  const regDrinkAction = regCheckpoint.actions[resReg.receipt.receipts[1].id].action;
  const lfDrinkAction = lfCheckpoint.actions[resLf.receipt.receipts[1].id].action;
  assert.equal(regDrinkAction.recordedNutrition.fields.lactoseG.value, 12.4);
  assert.equal(lfDrinkAction.recordedNutrition.fields.lactoseG.value, 0);

  for (let round = 0; round < 30; round += 1) {
    await bodyReg.gateway.tick();
    await bodyLf.gateway.tick();
  }

  const regParts = bodyReg.gateway.getState().parts;
  const lfParts = bodyLf.gateway.getState().parts;
  for (const partId of [
    'stomachGhrelin',
    'duodenum',
    'bodyFluid',
    'kidney',
    'bladder',
    'sleep',
    'pineal',
    'interoception',
  ]) {
    assert.deepEqual(
      lfParts[partId],
      regParts[partId],
      `existing ${partId} calculation must be unchanged between regular and lactose-free milk`,
    );
  }
  for (const field of ['volumeMl', 'energyKcal', 'solidVolumeMl', 'solidEnergyKcal', 'waterVolumeMl', 'carbohydrateG', 'deliveredWaterMl']) {
    assert.equal(lfParts.stomach[field], regParts.stomach[field], `stomach.${field} unchanged`);
  }
  for (const field of ['waterVolumeMl', 'absorbedWaterMl', 'carbohydrateG', 'absorbedCarbohydrateG', 'incretinRelative']) {
    assert.equal(lfParts.smallIntestine[field], regParts.smallIntestine[field], `smallIntestine.${field} unchanged`);
  }
  assert.ok(regParts.stomach.lactoseG > 0 || regParts.smallIntestine.lactoseG > 0);
  assert.equal(lfParts.stomach.lactoseG, 0);
  assert.equal(lfParts.smallIntestine.lactoseG, 0);
  assert.equal(regParts.colon.bloatingMm, 0);
  assert.equal(lfParts.colon.bloatingMm, 0);
  // Confirm drink water (250 mL) entered hydration while food recorded moisture (58 mL) did not.
  assert.ok(regParts.stomach.deliveredWaterMl + regParts.stomach.waterVolumeMl <= 250.0001);
});

test('real Gateway gives identical state for black-coffee drink swap vs separate direct eat+drink actions', async (t) => {
  const bodyPreset = await startRealBody(t);
  const bodyDirect = await startRealBody(t);
  const toolsPreset = createBodyTools(bodyPreset.gateway);
  const toolsDirect = createBodyTools(bodyDirect.gateway);

  const presetRes = await toolsPreset.body_act.execute(
    { type: 'eat', presetId: 'breakfast_regular_milk', drinkId: 'black_coffee_240ml' },
    fakeExec({ sessionId: 'sess-p', callId: 'swap-1' }),
  );
  assert.equal(presetRes.ok, true);
  assert.equal(presetRes.statusCode, 202);

  const eatRes = await toolsDirect.body_act.execute(
    { type: 'eat', volumeMl: 180, energyKcal: 218, carbohydrateG: 24.6, fatG: 7.3, mealKind: 'solid', durationMin: 10 },
    fakeExec({ sessionId: 'sess-d', callId: 'direct-eat' }),
  );
  const drinkRes = await toolsDirect.body_act.execute(
    { type: 'drink', volumeMl: 240, energyKcal: 2, carbohydrateG: 0, fatG: 0, durationMin: 5 },
    fakeExec({ sessionId: 'sess-d', callId: 'direct-drink' }),
  );
  assert.equal(eatRes.statusCode, 202);
  assert.equal(drinkRes.statusCode, 202);

  for (let round = 0; round < 20; round += 1) {
    await bodyPreset.gateway.tick();
    await bodyDirect.gateway.tick();
  }

  for (const partId of ['stomach', 'smallIntestine', 'bodyFluid', 'sleep', 'pineal', 'interoception']) {
    assert.deepEqual(bodyPreset.gateway.getState().parts[partId], bodyDirect.gateway.getState().parts[partId]);
  }
});
