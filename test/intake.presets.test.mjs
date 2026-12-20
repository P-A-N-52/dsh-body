import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import {
  FOOD_CATALOG_VERSION,
  FOOD_PORTION_BASES,
  getFoodCatalog,
  getFoodDisplayName,
  getFoodPreset,
  isCatalogItemId,
  listFoodPresets,
  listHighCalorieCravingCandidates,
  resolveCatalogIntake,
} from '../lib/food-catalog.js';
import {
  RECORDED_NUTRITION_FIELD_NAMES,
  buildRecordedNutritionFromIntake,
  createRecordedNutrition,
  parseIntake,
  readIntakePayload,
  readIntakeRecord,
  readKnownLactoseG,
  validateRecordedNutrition,
} from '../lib/intake.js';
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

test('lib/intake.js enforces known/estimated/unknown provenance and rejects unknown=0', () => {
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

  const [presetEat, presetDrink] = resolveCatalogIntake({
    presetId: 'breakfast_regular_milk',
    drinkId: 'black_coffee_240ml',
  }).actions;
  const eatRes = await toolsDirect.body_act.execute(
    {
      type: 'eat', volumeMl: 180, energyKcal: 218, carbohydrateG: 24.6, fatG: 7.3, mealKind: 'solid', durationMin: 10,
      recordedNutrition: presetEat.recordedNutrition,
    },
    fakeExec({ sessionId: 'sess-d', callId: 'direct-eat' }),
  );
  const drinkRes = await toolsDirect.body_act.execute(
    {
      type: 'drink', volumeMl: 240, energyKcal: 2, carbohydrateG: 0, fatG: 0, durationMin: 5,
      recordedNutrition: presetDrink.recordedNutrition,
    },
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

test('dsh-hiy: fixed-portion presets enforce weight/volume basis, distinguish noodle weights, mark unknowns as null, and support multi-item combos', async (t) => {
  const catalog = getFoodCatalog();
  assert.ok(catalog.items.length >= 20);
  assert.ok(catalog.meals.length >= 5);

  for (const item of catalog.items) {
    assert.ok(item.portion && typeof item.portion.amount === 'number' && item.portion.amount > 0, item.id);
    assert.ok(['g', 'mL'].includes(item.portion.unit), item.id);
    assert.ok(FOOD_PORTION_BASES.includes(item.portion.basis), item.id);
    assert.ok(typeof item.portion.basisLabel === 'string' && item.portion.basisLabel.length > 0, item.id);
  }

  // 1. 「二两面」区分干挂面生重、鲜湿面生重与熟重清面，绝不混算
  const dryNoodles = resolveCatalogIntake({ description: '吃了二两面' });
  const freshNoodles = resolveCatalogIntake({ description: '二两鲜面' });
  const cookedNoodles = resolveCatalogIntake({ description: '一碗清面' });
  assert.equal(dryNoodles.status, 'hit');
  assert.equal(dryNoodles.presetId, 'dry_noodles_100g');
  assert.equal(dryNoodles.portion.basis, 'dry_raw');
  assert.equal(dryNoodles.portion.amount, 100);
  assert.equal(dryNoodles.actions[0].energyKcal, 350);
  assert.equal(dryNoodles.actions[0].carbohydrateG, 72);
  assert.equal(dryNoodles.actions[0].recordedNutrition.fields.sodiumMg.status, 'unknown');
  assert.equal(dryNoodles.actions[0].recordedNutrition.fields.sodiumMg.value, null);

  assert.equal(freshNoodles.status, 'hit');
  assert.equal(freshNoodles.presetId, 'fresh_wet_noodles_100g');
  assert.equal(freshNoodles.portion.basis, 'wet_raw');
  assert.equal(freshNoodles.actions[0].energyKcal, 284);

  assert.equal(cookedNoodles.status, 'hit');
  assert.equal(cookedNoodles.presetId, 'cooked_plain_noodles_200g');
  assert.equal(cookedNoodles.portion.basis, 'cooked_as_served');
  assert.equal(cookedNoodles.actions[0].energyKcal, 276);

  // 2. 「一碗米饭」「一杯牛奶」「水煮蛋」与中文量词缩放（含半碗/两碗/无空格后缀）
  const rice = resolveCatalogIntake({ description: '想吃一碗米饭' });
  assert.equal(rice.status, 'hit');
  assert.equal(rice.presetId, 'steamed_rice_bowl_150g');
  assert.equal(rice.portion.amount, 150);
  assert.equal(rice.portion.basis, 'cooked_as_served');

  for (const [phrase, expectedId, expectedScale] of [
    ['半碗米饭', 'steamed_rice_bowl_150g', 0.5],
    ['米饭半碗', 'steamed_rice_bowl_150g', 0.5],
    ['2碗米饭', 'steamed_rice_bowl_150g', 2],
    ['两个水煮蛋', 'boiled_egg_50g', 2],
    ['水煮蛋2个', 'boiled_egg_50g', 2],
    ['喝了一杯牛奶', 'whole_milk_250ml', 1],
    ['2份二两面', 'dry_noodles_100g', 2],
  ]) {
    const res = resolveCatalogIntake({ description: phrase });
    assert.equal(res.status, 'hit', phrase);
    assert.equal(res.presetId, expectedId, phrase);
    assert.equal(res.portionScale, expectedScale, phrase);
  }
  assert.equal(resolveCatalogIntake({ description: '米饭0碗' }).status, 'error');

  // 3. 「一杯牛奶」走 whole_milk_250ml（known 乳糖）；「原味酸奶」标 estimated，不驱动精确乳糖链；高热量快餐缺项标 unknown
  const milkHit = resolveCatalogIntake({ description: '一杯牛奶' });
  assert.equal(readKnownLactoseG(milkHit.actions[0]), 12.4);
  const yogurtHit = resolveCatalogIntake({ description: '一杯酸奶' });
  assert.equal(yogurtHit.actions[0].recordedNutrition.fields.lactoseG.status, 'estimated');
  assert.equal(readKnownLactoseG(yogurtHit.actions[0]), null);
  const nuggetsHit = resolveCatalogIntake({ description: '一份炸鸡块' });
  assert.equal(nuggetsHit.actions[0].recordedNutrition.fields.sodiumMg.status, 'unknown');
  assert.equal(nuggetsHit.actions[0].recordedNutrition.fields.sodiumMg.value, null);
  assert.equal(nuggetsHit.actions[0].recordedNutrition.fields.lactoseG.status, 'unknown');
  assert.equal(nuggetsHit.actions[0].recordedNutrition.fields.lactoseG.value, null);

  // 4. 多组分套餐（components）与自由组合 items + 自然语言全命中组合
  const baoziMeal = resolveCatalogIntake({ presetId: 'breakfast_chinese_baozi_soymilk' });
  assert.equal(baoziMeal.status, 'hit');
  assert.equal(baoziMeal.actions.length, 3);
  assert.deepEqual(baoziMeal.actions.map((a) => a.type), ['eat', 'eat', 'drink']);
  assert.equal(baoziMeal.summary.modeled.energyKcal, 182 * 2 + 78 + 82);
  assert.equal(baoziMeal.summary.recorded.fields.sodiumMg.status, 'unknown');
  assert.equal(baoziMeal.summary.recorded.fields.sodiumMg.value, null);

  const noodleEggWithSoy = resolveCatalogIntake({ presetId: 'noodle_egg_meal', drinkId: 'unsweetened_soy_milk_250ml' });
  assert.equal(noodleEggWithSoy.status, 'hit');
  assert.equal(noodleEggWithSoy.actions.length, 3);
  assert.equal(noodleEggWithSoy.substitutedDrinkId, 'unsweetened_soy_milk_250ml');
  assert.equal(resolveCatalogIntake({ presetId: 'noodle_egg_meal', drinkId: null }).status, 'error');

  const itemsCombo = resolveCatalogIntake({
    type: 'eat',
    items: [
      { presetId: 'dry_noodles_100g' },
      { presetId: 'boiled_egg_50g' },
      { presetId: 'unsweetened_soy_milk_250ml' },
    ],
  });
  assert.equal(itemsCombo.status, 'hit');
  assert.equal(itemsCombo.kind, 'combo');
  assert.equal(itemsCombo.matchedBy, 'items');
  assert.equal(itemsCombo.actions.length, 3);
  assert.equal(itemsCombo.summary.modeled.energyKcal, 350 + 78 + 82);
  assert.equal(itemsCombo.summary.modeled.drinkVolumeMl, 250);
  assert.equal(itemsCombo.summary.modeled.foodVolumeMl, 335);

  const nlCombo = resolveCatalogIntake({ type: 'eat', description: '吃了二两面加两个水煮蛋配一杯豆浆' });
  assert.equal(nlCombo.status, 'hit');
  assert.equal(nlCombo.kind, 'combo');
  assert.equal(nlCombo.matchedBy, 'description');
  assert.equal(nlCombo.actions.length, 3);
  assert.equal(nlCombo.summary.modeled.energyKcal, 350 + 78 * 2 + 82);

  // All-or-nothing safety: partial match with unknown dish misses cleanly rather than dropping items
  assert.equal(resolveCatalogIntake({ description: '一碗米饭配红烧肉' }).status, 'miss');
  assert.equal(resolveCatalogIntake({ description: '吃了一碗牛肉面' }).status, 'miss');
  assert.equal(resolveCatalogIntake({ description: '喝了两口温水' }).status, 'miss');

  // 5. Real Gateway execution via body_act with NL combo and structured items[] bypasses LLM
  let llmCalls = 0;
  const { gateway } = await startRealBody(t);
  const tools = createBodyTools(gateway, {
    translator: {
      async translate() {
        llmCalls += 1;
        throw new Error('LLM should not be called for combo catalog hits');
      },
    },
  });
  const actNl = await tools.body_act.execute(
    { type: 'eat', description: '二两面加一个水煮蛋配一杯牛奶' },
    fakeExec({ sessionId: 'sess-hiy', callId: 'nl-combo-1' }),
  );
  assert.equal(actNl.ok, true);
  assert.equal(actNl.statusCode, 202);
  assert.equal(actNl.receipt.receipts.length, 3);
  assert.equal(llmCalls, 0);

  const actItems = await tools.body_act.execute(
    {
      type: 'eat',
      items: [{ presetId: 'steamed_rice_bowl_150g' }, { presetId: 'whole_milk_250ml' }],
    },
    fakeExec({ sessionId: 'sess-hiy', callId: 'items-combo-1' }),
  );
  assert.equal(actItems.ok, true);
  assert.equal(actItems.statusCode, 202);
  assert.equal(actItems.receipt.receipts.length, 2);
  assert.equal(llmCalls, 0);
});

test('dsh-4g0: catalog validates digit-free displayName, expands high-calorie items, and excludes raw noodles/low-kcal foods from craving pool', () => {
  const catalog = getFoodCatalog();
  assert.ok(catalog.items.length >= 24);
  for (const item of catalog.items) {
    assert.equal(isCatalogItemId(item.id), true, item.id);
    const displayName = getFoodDisplayName(item.id);
    assert.ok(typeof displayName === 'string' && displayName.length > 0, item.id);
    assert.equal(/\d|\p{Nd}/u.test(displayName), false, `${item.id} displayName "${displayName}" must be digit-free`);
  }
  assert.equal(isCatalogItemId('breakfast_regular_milk'), false);
  assert.equal(getFoodDisplayName('nonexistent'), null);

  for (const [phrase, expectedId, expectedType] of [
    ['吃了炸薯条', 'french_fries_115g', 'eat'],
    ['一片芝士披萨', 'cheese_pizza_slice_110g', 'eat'],
    ['巧克力甜甜圈', 'chocolate_donut_65g', 'eat'],
    ['喝了一杯珍珠奶茶', 'bubble_milk_tea_500ml', 'drink'],
  ]) {
    const res = resolveCatalogIntake({ description: phrase });
    assert.equal(res.status, 'hit', phrase);
    assert.equal(res.presetId, expectedId, phrase);
    assert.equal(res.actions[0].type, expectedType, phrase);
  }

  const candidates = listHighCalorieCravingCandidates();
  const ids = new Set(candidates.map((c) => c.id));
  for (const requiredId of [
    'fried_chicken_nuggets_100g',
    'beef_burger_150g',
    'french_fries_115g',
    'cheese_pizza_slice_110g',
    'chocolate_donut_65g',
    'bubble_milk_tea_500ml',
    'pork_baozi_80g',
    'cola_can_330ml',
  ]) {
    assert.equal(ids.has(requiredId), true, `missing craving candidate ${requiredId}`);
  }
  for (const excludedId of [
    'dry_noodles_100g',
    'fresh_wet_noodles_100g',
    'plain_water_250ml',
    'black_coffee_240ml',
    'apple_medium_180g',
    'plain_congee_300g',
  ]) {
    assert.equal(ids.has(excludedId), false, `unexpected craving candidate ${excludedId}`);
  }
});
