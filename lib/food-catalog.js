import { readFileSync } from 'node:fs';
import {
  RECORDED_NUTRITION_FIELD_NAMES,
  RECORDED_NUTRITION_FIELD_UNITS,
  createRecordedNutrition,
  unknownNutritionField,
} from './intake.ts';

const PRESETS_URL = new URL('./food-presets.json', import.meta.url);

export const FOOD_PORTION_BASES = Object.freeze([
  'dry_raw',
  'wet_raw',
  'cooked_as_served',
  'raw_as_eaten',
  'liquid_volume',
]);
const FOOD_PORTION_UNITS = new Set(['g', 'mL']);
const HAS_DIGITS_RE = /\d|\p{Nd}/u;
const READY_FOOD_BASES = new Set(['cooked_as_served', 'raw_as_eaten']);
const UNIT_QUANTIFIERS = '份|杯|碗|个|只|片|根|瓶|听|盒|罐|盘|袋|倍';
const MAX_COMBO_ITEMS = 10;

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function roundMetric(value) {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

function normalizeLookupKey(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replaceAll('（', '(')
    .replaceAll('）', ')')
    .replace(/\s+/g, ' ');
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function loadRawCatalog() {
  const raw = JSON.parse(readFileSync(PRESETS_URL, 'utf8'));
  if (!isPlainRecord(raw) || raw.schemaVersion !== 1 || typeof raw.catalogVersion !== 'string' || !raw.catalogVersion) {
    throw new Error('food-presets.json must have schemaVersion 1 and non-empty catalogVersion');
  }
  if (!Array.isArray(raw.items) || !Array.isArray(raw.meals)) {
    throw new Error('food-presets.json must define items and meals arrays');
  }

  const itemsById = new Map();
  const mealsById = new Map();
  const lookupMap = new Map();

  function registerAlias(alias, target) {
    const key = normalizeLookupKey(alias);
    if (!key) return;
    if (lookupMap.has(key) && lookupMap.get(key) !== target) {
      throw new Error(`Duplicate food catalog alias "${alias}"`);
    }
    lookupMap.set(key, target);
  }

  for (const item of raw.items) {
    if (!isPlainRecord(item) || typeof item.id !== 'string' || !item.id) {
      throw new Error('Catalog item must have a non-empty id');
    }
    if (itemsById.has(item.id)) {
      throw new Error(`Duplicate food catalog item id "${item.id}"`);
    }
    if (!isPlainRecord(item.portion)
      || typeof item.portion.amount !== 'number'
      || !Number.isFinite(item.portion.amount)
      || item.portion.amount <= 0
      || !FOOD_PORTION_UNITS.has(item.portion.unit)
      || !FOOD_PORTION_BASES.includes(item.portion.basis)
      || typeof item.portion.basisLabel !== 'string'
      || !item.portion.basisLabel.trim()
      || (item.portion.servedWeightNote !== undefined
        && (typeof item.portion.servedWeightNote !== 'string' || !item.portion.servedWeightNote.trim()))) {
      throw new Error(`Catalog item "${item.id}" must declare valid portion { amount, unit, basis, basisLabel }`);
    }
    const recorded = createRecordedNutrition({
      source: 'catalog',
      catalogVersion: raw.catalogVersion,
      presetId: item.id,
      portionScale: 1,
      portionLabel: item.portionLabel ?? item.name,
      fields: item.nutrition,
    });
    let resolvedDisplayName;
    if (item.displayName !== undefined) {
      if (typeof item.displayName !== 'string' || !item.displayName.trim() || HAS_DIGITS_RE.test(item.displayName)) {
        throw new Error(`Catalog item "${item.id}" displayName must be a non-empty digit-free string`);
      }
      resolvedDisplayName = item.displayName.trim();
    } else {
      const aliasCandidate = (item.aliases ?? []).find(
        (alias) => typeof alias === 'string' && alias.trim() && !HAS_DIGITS_RE.test(alias),
      );
      resolvedDisplayName = aliasCandidate?.trim() ?? (HAS_DIGITS_RE.test(item.name) ? item.id : item.name);
    }
    const normalizedItem = {
      ...item,
      displayName: resolvedDisplayName,
      aliases: [...(item.aliases ?? [])],
      recordedNutrition: recorded,
    };
    itemsById.set(item.id, normalizedItem);
    const ref = { entryType: 'item', id: item.id, item: normalizedItem };
    registerAlias(item.id, ref);
    registerAlias(item.name, ref);
    for (const alias of normalizedItem.aliases) registerAlias(alias, ref);
  }

  for (const meal of raw.meals) {
    if (!isPlainRecord(meal) || typeof meal.id !== 'string' || !meal.id) {
      throw new Error('Catalog meal must have a non-empty id');
    }
    if (itemsById.has(meal.id) || mealsById.has(meal.id)) {
      throw new Error(`Duplicate food catalog meal id "${meal.id}"`);
    }
    let normalizedComponents;
    if (Array.isArray(meal.components)) {
      if (meal.components.length === 0) {
        throw new Error(`Meal "${meal.id}" components must be a nonempty array`);
      }
      normalizedComponents = meal.components.map((comp, index) => {
        if (!isPlainRecord(comp) || typeof comp.itemId !== 'string' || !comp.itemId) {
          throw new Error(`Meal "${meal.id}" component #${index} requires itemId`);
        }
        const targetItem = itemsById.get(comp.itemId);
        if (!targetItem) {
          throw new Error(`Meal "${meal.id}" references unknown component itemId "${comp.itemId}"`);
        }
        const scale = comp.scale ?? 1;
        if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
          throw new Error(`Meal "${meal.id}" component "${comp.itemId}" scale must be > 0`);
        }
        return { itemId: comp.itemId, scale };
      });
    } else {
      const food = itemsById.get(meal.foodItemId);
      const drink = meal.drinkItemId === null ? null : itemsById.get(meal.drinkItemId);
      if (!food || food.kind !== 'food') {
        throw new Error(`Meal "${meal.id}" references invalid foodItemId "${meal.foodItemId}"`);
      }
      if (meal.drinkItemId !== null && (!drink || drink.kind !== 'drink')) {
        throw new Error(`Meal "${meal.id}" references invalid drinkItemId "${meal.drinkItemId}"`);
      }
      normalizedComponents = [
        { itemId: food.id, scale: 1 },
        ...(drink ? [{ itemId: drink.id, scale: 1 }] : []),
      ];
    }
    const primaryFoodComp = normalizedComponents.find((c) => itemsById.get(c.itemId).kind === 'food');
    const primaryDrinkComp = normalizedComponents.find((c) => itemsById.get(c.itemId).kind === 'drink');
    const normalizedMeal = {
      ...meal,
      kind: 'meal',
      components: normalizedComponents,
      foodItemId: primaryFoodComp?.itemId ?? null,
      drinkItemId: primaryDrinkComp?.itemId ?? null,
      aliases: [...(meal.aliases ?? [])],
    };
    mealsById.set(meal.id, normalizedMeal);
    const ref = { entryType: 'meal', id: meal.id, meal: normalizedMeal };
    registerAlias(meal.id, ref);
    registerAlias(meal.name, ref);
    for (const alias of normalizedMeal.aliases) registerAlias(alias, ref);
  }

  return {
    schemaVersion: raw.schemaVersion,
    catalogVersion: raw.catalogVersion,
    note: raw.note ?? '',
    items: deepFreeze(Array.from(itemsById.values())),
    meals: deepFreeze(Array.from(mealsById.values())),
    itemsById,
    mealsById,
    lookupMap,
  };
}

const CATALOG = loadRawCatalog();

export const FOOD_CATALOG_VERSION = CATALOG.catalogVersion;

const HIGH_CALORIE_CRAVING_CANDIDATES = deepFreeze(
  CATALOG.items
    .filter((item) => {
      if (item.kind === 'food') {
        if (!READY_FOOD_BASES.has(item.portion.basis)) return false;
        const density = item.modeled.energyKcal / item.portion.amount;
        const fatG = item.modeled.fatG ?? 0;
        return density >= 2.25 && (fatG >= 6 || density >= 2.5);
      }
      if (item.kind === 'drink') {
        return item.portion.basis === 'liquid_volume'
          && item.modeled.energyKcal >= 140
          && item.modeled.carbohydrateG >= 30;
      }
      return false;
    })
    .map((item) => ({
      id: item.id,
      displayName: item.displayName,
      kind: item.kind,
      actionType: item.actionType,
      energyKcal: item.modeled.energyKcal,
      fatG: item.modeled.fatG ?? null,
      carbohydrateG: item.modeled.carbohydrateG,
    })),
);

export function isCatalogItemId(id) {
  return typeof id === 'string' && CATALOG.itemsById.has(id);
}

export function getFoodDisplayName(id) {
  return typeof id === 'string' ? (CATALOG.itemsById.get(id)?.displayName ?? null) : null;
}

export function listHighCalorieCravingCandidates() {
  return HIGH_CALORIE_CRAVING_CANDIDATES;
}

export function getFoodCatalog() {
  return {
    schemaVersion: CATALOG.schemaVersion,
    catalogVersion: CATALOG.catalogVersion,
    note: CATALOG.note,
    items: CATALOG.items,
    meals: CATALOG.meals,
  };
}

function scaleNutritionRecord(baseRecord, scale, { mealId } = {}) {
  const scaledFields = {};
  for (const name of RECORDED_NUTRITION_FIELD_NAMES) {
    const entry = baseRecord.fields[name];
    if (entry.status === 'unknown') {
      scaledFields[name] = { value: null, status: 'unknown' };
    } else {
      scaledFields[name] = {
        value: roundMetric(entry.value * scale),
        status: entry.status,
      };
    }
  }
  return createRecordedNutrition({
    source: 'catalog',
    catalogVersion: CATALOG.catalogVersion,
    presetId: baseRecord.presetId,
    ...(mealId ? { mealId } : {}),
    portionScale: roundMetric(scale),
    portionLabel: scale === 1
      ? baseRecord.portionLabel
      : `${baseRecord.portionLabel} × ${roundMetric(scale)}`,
    fields: scaledFields,
  });
}

function aggregateRecordedNutrition(records, { presetId, mealId, portionScale, portionLabel } = {}) {
  const fields = {};
  for (const name of RECORDED_NUTRITION_FIELD_NAMES) {
    let anyUnknown = false;
    let anyEstimated = false;
    let total = 0;
    for (const record of records) {
      const entry = record.fields[name];
      if (!entry || entry.status === 'unknown') {
        anyUnknown = true;
        break;
      }
      if (entry.status === 'estimated') anyEstimated = true;
      total += entry.value;
    }
    fields[name] = anyUnknown
      ? unknownNutritionField(name)
      : {
        value: roundMetric(total),
        status: anyEstimated ? 'estimated' : 'known',
        unit: RECORDED_NUTRITION_FIELD_UNITS[name],
      };
  }
  return createRecordedNutrition({
    source: 'catalog',
    catalogVersion: CATALOG.catalogVersion,
    ...(presetId ? { presetId } : {}),
    ...(mealId ? { mealId } : {}),
    ...(portionScale !== undefined ? { portionScale: roundMetric(portionScale) } : {}),
    ...(portionLabel ? { portionLabel } : {}),
    fields,
  });
}

function buildItemAction(item, scale, { mealId, durationMin } = {}) {
  const scaledVolume = roundMetric(item.modeled.volumeMl * scale);
  const scaledEnergy = roundMetric(item.modeled.energyKcal * scale);
  const scaledCarb = roundMetric(item.modeled.carbohydrateG * scale);
  const scaledFat = item.modeled.fatG === null || item.modeled.fatG === undefined
    ? undefined
    : roundMetric(item.modeled.fatG * scale);
  const effectiveDuration = durationMin !== undefined ? durationMin : item.defaultDurationMin;

  const action = {
    type: item.actionType,
    volumeMl: scaledVolume,
    energyKcal: scaledEnergy,
    carbohydrateG: scaledCarb,
    ...(scaledFat !== undefined ? { fatG: scaledFat } : {}),
    ...(item.actionType === 'eat' ? { mealKind: item.mealKind } : {}),
    ...(effectiveDuration > 0 ? { durationMin: effectiveDuration } : {}),
    recordedNutrition: scaleNutritionRecord(item.recordedNutrition, scale, { mealId }),
  };
  return action;
}

function summarizeModeledActions(actions) {
  let foodVolumeMl = 0;
  let drinkVolumeMl = 0;
  let energyKcal = 0;
  let carbohydrateG = 0;
  let fatG = 0;
  let anyUnknownFat = false;

  for (const action of actions) {
    if (action.type === 'drink') drinkVolumeMl += action.volumeMl;
    else foodVolumeMl += action.volumeMl;
    energyKcal += action.energyKcal ?? 0;
    carbohydrateG += action.carbohydrateG ?? 0;
    if (typeof action.fatG === 'number') fatG += action.fatG;
    else anyUnknownFat = true;
  }

  return {
    foodVolumeMl: roundMetric(foodVolumeMl),
    drinkVolumeMl: roundMetric(drinkVolumeMl),
    totalVolumeMl: roundMetric(foodVolumeMl + drinkVolumeMl),
    energyKcal: roundMetric(energyKcal),
    carbohydrateG: roundMetric(carbohydrateG),
    fatG: anyUnknownFat ? null : roundMetric(fatG),
  };
}

function lookupEntry(raw) {
  const key = normalizeLookupKey(raw);
  if (!key) return null;
  return CATALOG.lookupMap.get(key) ?? null;
}

function lookupDrinkItem(raw) {
  const ref = lookupEntry(raw);
  if (!ref || ref.entryType !== 'item' || ref.item.kind !== 'drink') return null;
  return ref.item;
}

function parsePositiveScale(value, label) {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return { ok: false, error: `${label} must be a finite number greater than 0` };
  }
  return { ok: true, value };
}

function stripLeadingVerbs(text) {
  return text
    .trim()
    .replace(/^(?:我?(?:刚|刚刚|想|要)?)?(?:吃了|吃点|吃|喝了|喝点|喝|来一份|来|点了|点)\s*/u, '')
    .replace(/[。！!？?]+$/u, '')
    .trim();
}

const INVALID_NUM_PREFIX_RE = new RegExp(`^(0|-?\\d+(?:\\.\\d+)?)\\s*(?:${UNIT_QUANTIFIERS}|x|×)\\s*(.+)$`, 'iu');
const CN_PREFIX_SCALE_RE = new RegExp(`^(半|一半|一|两|双|二)\\s*(?:${UNIT_QUANTIFIERS})?\\s*(.+)$`, 'u');
const SUFFIX_SCALE_RE = new RegExp(`^(.+?)\\s*(?:(半|双|两)(?:份|杯|碗|个|只|片|根|瓶|听|盒|罐|盘|袋)|(0|-?\\d+(?:\\.\\d+)?)\\s*(?:${UNIT_QUANTIFIERS}|x|×))$`, 'iu');

function extractScaleFromText(rawText) {
  const text = rawText.trim();
  const invalidNumPrefix = text.match(INVALID_NUM_PREFIX_RE);
  if (invalidNumPrefix) {
    const parsed = Number(invalidNumPrefix[1]);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { error: 'portionScale must be a finite number greater than 0' };
    }
    return { scale: parsed, remainder: invalidNumPrefix[2].trim() };
  }

  const invalidNumSuffix = text.match(/^(.+?)\s*(?:×|x|\*)\s*(-?\d+(?:\.\d+)?)$/iu);
  if (invalidNumSuffix) {
    const parsed = Number(invalidNumSuffix[2]);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { error: 'portionScale must be a finite number greater than 0' };
    }
    return { scale: parsed, remainder: invalidNumSuffix[1].trim() };
  }

  const cnPrefix = text.match(CN_PREFIX_SCALE_RE);
  if (cnPrefix) {
    const word = cnPrefix[1];
    const map = { 半: 0.5, 一半: 0.5, 一: 1, 两: 2, 双: 2, 二: 2 };
    const rest = cnPrefix[2].trim();
    if (rest && lookupEntry(rest)) {
      return { scale: map[word], remainder: rest };
    }
  }

  const enPrefix = text.match(/^(half|double)\s+(?:a\s+|an\s+)?(.+)$/i);
  if (enPrefix) {
    const scale = enPrefix[1].toLowerCase() === 'half' ? 0.5 : 2;
    const rest = enPrefix[2].trim();
    if (rest && lookupEntry(rest)) {
      return { scale, remainder: rest };
    }
  }

  const suffixScale = text.match(SUFFIX_SCALE_RE);
  if (suffixScale) {
    const rest = suffixScale[1].trim();
    let scale;
    if (suffixScale[2]) {
      scale = suffixScale[2] === '半' ? 0.5 : 2;
    } else {
      scale = Number(suffixScale[3]);
    }
    if (rest && lookupEntry(rest)) {
      if (!Number.isFinite(scale) || scale <= 0) {
        return { error: 'portionScale must be a finite number greater than 0' };
      }
      return { scale, remainder: rest };
    }
  }

  return { scale: undefined, remainder: text };
}

function parseSingleSegmentWithScale(rawSegment) {
  const seg = stripLeadingVerbs(rawSegment);
  if (!seg) return null;
  const direct = lookupEntry(seg);
  if (direct) return { ref: direct, scale: 1 };
  const scaled = extractScaleFromText(seg);
  if (scaled.error) return { error: scaled.error };
  const ref = lookupEntry(scaled.remainder);
  if (!ref) return null;
  return { ref, scale: scaled.scale ?? 1 };
}

function parseDescriptionDeterministically(rawDescription) {
  const cleaned = stripLeadingVerbs(rawDescription);
  if (!cleaned) return { status: 'miss', reason: 'empty_description' };

  // 1. Direct exact alias/ID match first (e.g. "标准早餐（普通奶）", "二两面", "一杯牛奶").
  const directRef = lookupEntry(cleaned);
  if (directRef) {
    return { status: 'parsed', ref: directRef, scale: undefined, drinkAction: 'keep' };
  }

  // 2. Check explicit drink removal clause.
  const noDrinkMatch = cleaned.match(
    /^(.+?)\s*[，,、 ]*(?:不要饮品|去掉饮品|不配饮品|无饮品|不要牛奶|去掉牛奶|without drink|no drink)$/iu,
  );
  if (noDrinkMatch) {
    const scaled = extractScaleFromText(noDrinkMatch[1]);
    if (scaled.error) return { status: 'error', error: scaled.error };
    const ref = lookupEntry(scaled.remainder);
    if (!ref) return { status: 'miss', reason: 'not_found' };
    return { status: 'parsed', ref, scale: scaled.scale, drinkAction: 'remove' };
  }

  // 3. Check explicit drink substitution clause (CN or EN).
  const replaceMatch = cleaned.match(
    /^(.+?)\s*[，,、 ]*(?:(?:把)?(?:饮品|饮料|牛奶|普通奶|无乳糖奶|配饮)?)?(?:换成|替换为|改成|换为|改为|改配)\s*(.+)$/u,
  ) ?? cleaned.match(
    /^(.+?)\s+(?:with drink replaced by|replace drink with|swap drink to|substitute drink with)\s+(.+)$/i,
  );
  if (replaceMatch) {
    const scaled = extractScaleFromText(replaceMatch[1]);
    if (scaled.error) return { status: 'error', error: scaled.error };
    const baseRef = lookupEntry(scaled.remainder);
    if (!baseRef) return { status: 'miss', reason: 'not_found' };
    const drinkRaw = replaceMatch[2].trim();
    const drinkScaled = extractScaleFromText(drinkRaw);
    if (drinkScaled.error) return { status: 'error', error: drinkScaled.error };
    const drinkItem = lookupDrinkItem(drinkScaled.remainder);
    if (!drinkItem) {
      return { status: 'miss', reason: 'drink_not_found', drinkQuery: drinkRaw };
    }
    return {
      status: 'parsed',
      ref: baseRef,
      scale: scaled.scale,
      drinkAction: 'replace',
      drinkItem,
      drinkScale: drinkScaled.scale,
    };
  }

  // 4. Scale-only match (e.g. "半份普通奶早餐", "2碗米饭", "米饭半碗", "2杯白水").
  const scaledOnly = extractScaleFromText(cleaned);
  if (scaledOnly.error) return { status: 'error', error: scaledOnly.error };
  const scaledRef = lookupEntry(scaledOnly.remainder);
  if (scaledRef) {
    return { status: 'parsed', ref: scaledRef, scale: scaledOnly.scale, drinkAction: 'keep' };
  }

  // 5. All-or-nothing multi-item combo parsing (e.g. "二两面加一个水煮蛋配一杯豆浆").
  const rawSegments = cleaned.split(/\s*(?:\+|＋|配上一?[个份杯碗]?|加上|配|加|以及|再配|再加|和|[，,、])\s*/u);
  if (rawSegments.length >= 2 && rawSegments.length <= 6 && rawSegments.every((seg) => seg.trim().length > 0)) {
    const parts = [];
    for (const seg of rawSegments) {
      const resolvedSeg = parseSingleSegmentWithScale(seg);
      if (!resolvedSeg) return { status: 'miss', reason: 'not_found' };
      if (resolvedSeg.error) return { status: 'error', error: resolvedSeg.error };
      parts.push(resolvedSeg);
    }
    return { status: 'parsed_combo', parts };
  }

  return { status: 'miss', reason: 'not_found' };
}

export function listFoodPresets({ kind, query } = {}) {
  const validKinds = ['food', 'drink', 'meal'];
  if (kind !== undefined && !validKinds.includes(kind)) {
    return {
      ok: false,
      statusCode: 400,
      error: `kind must be one of ${validKinds.join(', ')}`,
    };
  }
  const needle = typeof query === 'string' ? normalizeLookupKey(query) : '';
  const all = [
    ...CATALOG.meals.map((meal) => ({
      presetId: meal.id,
      name: meal.name,
      kind: 'meal',
      actionType: meal.actionType,
      portionLabel: meal.portionLabel,
      components: meal.components,
      foodItemId: meal.foodItemId,
      defaultDrinkId: meal.drinkItemId,
      aliases: meal.aliases,
    })),
    ...CATALOG.items.map((item) => ({
      presetId: item.id,
      name: item.name,
      kind: item.kind,
      actionType: item.actionType,
      portionLabel: item.portionLabel,
      portion: item.portion,
      aliases: item.aliases,
    })),
  ];

  const presets = all.filter((entry) => {
    if (kind !== undefined && entry.kind !== kind) return false;
    if (!needle) return true;
    const haystack = [entry.presetId, entry.name, entry.portionLabel, ...entry.aliases]
      .map(normalizeLookupKey)
      .join(' ');
    return haystack.includes(needle);
  });

  return {
    ok: true,
    statusCode: 200,
    catalogVersion: CATALOG.catalogVersion,
    presets,
  };
}

export function getFoodPreset(presetId) {
  if (typeof presetId !== 'string' || !presetId.trim()) return null;
  const ref = lookupEntry(presetId);
  if (!ref) return null;

  if (ref.entryType === 'item') {
    const { item } = ref;
    const action = buildItemAction(item, 1);
    return {
      catalogVersion: CATALOG.catalogVersion,
      presetId: item.id,
      name: item.name,
      kind: item.kind,
      actionType: item.actionType,
      mealKind: item.mealKind,
      defaultDurationMin: item.defaultDurationMin,
      portionLabel: item.portionLabel,
      portion: item.portion,
      aliases: item.aliases,
      sourceNote: item.sourceNote,
      modeled: item.modeled,
      recordedNutrition: action.recordedNutrition,
    };
  }

  const { meal } = ref;
  const resolved = resolveCatalogIntake({ presetId: meal.id });
  return {
    catalogVersion: CATALOG.catalogVersion,
    presetId: meal.id,
    name: meal.name,
    kind: 'meal',
    actionType: meal.actionType,
    portionLabel: meal.portionLabel,
    components: meal.components,
    foodItemId: meal.foodItemId,
    defaultDrinkId: meal.drinkItemId,
    aliases: meal.aliases,
    sourceNote: meal.sourceNote,
    modeledSummary: resolved.summary.modeled,
    recordedNutrition: resolved.summary.recorded,
    actions: resolved.actions,
  };
}

function buildComboResult({
  requestType,
  expandedEntries,
  foodScale,
  drinkScale,
  baseScale,
  durationMin,
  matchedBy,
  presetId = null,
  kind = 'combo',
  mealMeta = null,
}) {
  if (requestType === 'drink' && expandedEntries.some(({ item }) => item.actionType !== 'drink')) {
    const bad = expandedEntries.find(({ item }) => item.actionType !== 'drink').item;
    const subject = mealMeta ? `Meal preset "${mealMeta.id}"` : `Combo entry "${bad.id}"`;
    return {
      status: 'error',
      statusCode: 400,
      error: `${subject} includes solid food; submit with type="eat"`,
    };
  }

  const actions = [];
  const labelParts = [];
  expandedEntries.forEach(({ item, scale }, index) => {
    const groupScale = item.kind === 'drink' ? drinkScale : foodScale;
    const effectiveScale = roundMetric(scale * groupScale);
    actions.push(buildItemAction(item, effectiveScale, {
      ...(mealMeta ? { mealId: mealMeta.id } : {}),
      ...(index === 0 && durationMin !== undefined ? { durationMin } : {}),
    }));
    labelParts.push(`${item.name} × ${effectiveScale}`);
  });

  const portionLabel = mealMeta?.removedDrinkFromNonEmpty && labelParts.length > 0
    ? `${labelParts.join(' + ')}（无饮品）`
    : labelParts.join(' + ');

  return {
    status: 'hit',
    statusCode: 200,
    source: 'catalog',
    matchedBy,
    catalogVersion: CATALOG.catalogVersion,
    presetId,
    kind,
    portionScale: roundMetric(baseScale),
    ...(mealMeta
      ? {
        foodItemId: mealMeta.foodItemId,
        drinkItemId: mealMeta.drinkItemId,
        ...(mealMeta.substitutedDrinkId !== null ? { substitutedDrinkId: mealMeta.substitutedDrinkId } : {}),
      }
      : { itemIds: expandedEntries.map(({ item }) => item.id) }),
    actions,
    summary: {
      modeled: summarizeModeledActions(actions),
      recorded: aggregateRecordedNutrition(
        actions.map((action) => action.recordedNutrition),
        {
          ...(presetId ? { presetId, mealId: presetId } : {}),
          portionScale: baseScale,
          portionLabel,
        },
      ),
    },
  };
}

export function resolveCatalogIntake(request = {}) {
  if (!isPlainRecord(request)) {
    return { status: 'error', statusCode: 400, error: 'Catalog intake request must be a plain object' };
  }

  const explicitPresetRaw = request.presetId ?? request.mealId ?? request.foodId;
  const hasExplicitPreset = explicitPresetRaw !== undefined;
  const hasExplicitItems = request.items !== undefined;
  const hasExplicitDrink = Object.hasOwn(request, 'drinkId') && request.drinkId !== undefined;

  if (hasExplicitItems && (hasExplicitPreset || hasExplicitDrink)) {
    return {
      status: 'error',
      statusCode: 400,
      error: 'items cannot be combined with presetId or drinkId',
    };
  }

  const portionScaleCheck = parsePositiveScale(request.portionScale, 'portionScale');
  if (!portionScaleCheck.ok) return { status: 'error', statusCode: 400, error: portionScaleCheck.error };
  const foodScaleCheck = parsePositiveScale(request.foodScale, 'foodScale');
  if (!foodScaleCheck.ok) return { status: 'error', statusCode: 400, error: foodScaleCheck.error };
  const drinkScaleCheck = parsePositiveScale(request.drinkScale, 'drinkScale');
  if (!drinkScaleCheck.ok) return { status: 'error', statusCode: 400, error: drinkScaleCheck.error };

  if (
    request.durationMin !== undefined
    && (typeof request.durationMin !== 'number' || !Number.isFinite(request.durationMin) || request.durationMin < 0)
  ) {
    return { status: 'error', statusCode: 400, error: 'durationMin must be a finite number greater than or equal to 0' };
  }

  const baseScale = portionScaleCheck.value ?? 1;

  if (hasExplicitItems) {
    if (!Array.isArray(request.items) || request.items.length === 0 || request.items.length > MAX_COMBO_ITEMS) {
      return {
        status: 'error',
        statusCode: 400,
        error: `items must be an array of 1 to ${MAX_COMBO_ITEMS} preset entries`,
      };
    }
    const expandedEntries = [];
    for (let index = 0; index < request.items.length; index += 1) {
      const entry = request.items[index];
      if (!isPlainRecord(entry)) {
        return { status: 'error', statusCode: 400, error: `items[${index}] must be a plain object` };
      }
      const entryPreset = entry.presetId ?? entry.foodId ?? entry.mealId;
      if (typeof entryPreset !== 'string' || !entryPreset.trim()) {
        return { status: 'error', statusCode: 400, error: `items[${index}].presetId must be a non-empty string` };
      }
      const scaleCheck = parsePositiveScale(entry.portionScale, `items[${index}].portionScale`);
      if (!scaleCheck.ok) return { status: 'error', statusCode: 400, error: scaleCheck.error };
      const entryScale = scaleCheck.value ?? 1;
      const entryRef = lookupEntry(entryPreset);
      if (!entryRef) {
        return {
          status: 'miss',
          statusCode: 404,
          reason: 'preset_not_found',
          query: entryPreset.trim(),
          error: `Unknown food/meal preset "${entryPreset.trim()}"`,
        };
      }
      if (entryRef.entryType === 'item') {
        expandedEntries.push({ item: entryRef.item, scale: entryScale });
      } else {
        for (const comp of entryRef.meal.components) {
          expandedEntries.push({
            item: CATALOG.itemsById.get(comp.itemId),
            scale: roundMetric(comp.scale * entryScale),
          });
        }
      }
    }
    return buildComboResult({
      requestType: request.type,
      expandedEntries,
      foodScale: foodScaleCheck.value ?? baseScale,
      drinkScale: drinkScaleCheck.value ?? baseScale,
      baseScale,
      durationMin: request.durationMin,
      matchedBy: 'items',
    });
  }

  let ref = null;
  let parsedScale;
  let parsedDrinkAction = 'keep';
  let parsedDrinkItem = null;
  let parsedDrinkScale;
  let matchedBy = 'presetId';

  if (hasExplicitPreset) {
    if (typeof explicitPresetRaw !== 'string' || !explicitPresetRaw.trim()) {
      return { status: 'error', statusCode: 400, error: 'presetId must be a non-empty string' };
    }
    ref = lookupEntry(explicitPresetRaw);
    if (!ref) {
      return {
        status: 'miss',
        statusCode: 404,
        reason: 'preset_not_found',
        query: explicitPresetRaw.trim(),
        error: `Unknown food/meal preset "${explicitPresetRaw.trim()}"`,
      };
    }
  } else if (typeof request.description === 'string' && request.description.trim()) {
    matchedBy = 'description';
    const parsed = parseDescriptionDeterministically(request.description);
    if (parsed.status === 'error') {
      return { status: 'error', statusCode: 400, error: parsed.error };
    }
    if (parsed.status === 'miss') {
      return {
        status: 'miss',
        statusCode: 404,
        reason: parsed.reason,
        query: request.description.trim(),
        ...(parsed.drinkQuery ? { drinkQuery: parsed.drinkQuery } : {}),
      };
    }
    if (parsed.status === 'parsed_combo') {
      if (hasExplicitDrink) {
        return {
          status: 'error',
          statusCode: 400,
          error: 'Drink substitution is only supported on single meals, not multi-item combinations',
        };
      }
      const expandedEntries = [];
      for (const { ref: segRef, scale: segScale } of parsed.parts) {
        if (segRef.entryType === 'item') {
          expandedEntries.push({ item: segRef.item, scale: segScale });
        } else {
          for (const comp of segRef.meal.components) {
            expandedEntries.push({
              item: CATALOG.itemsById.get(comp.itemId),
              scale: roundMetric(comp.scale * segScale),
            });
          }
        }
      }
      return buildComboResult({
        requestType: request.type,
        expandedEntries,
        foodScale: foodScaleCheck.value ?? baseScale,
        drinkScale: drinkScaleCheck.value ?? baseScale,
        baseScale,
        durationMin: request.durationMin,
        matchedBy,
      });
    }
    ref = parsed.ref;
    parsedScale = parsed.scale;
    parsedDrinkAction = parsed.drinkAction;
    parsedDrinkItem = parsed.drinkItem ?? null;
    parsedDrinkScale = parsed.drinkScale;
  } else {
    return {
      status: 'miss',
      statusCode: 404,
      reason: 'empty_query',
      error: 'Provide presetId or description to resolve a food/meal preset',
    };
  }

  const effectiveBaseScale = portionScaleCheck.value ?? parsedScale ?? 1;

  if (ref.entryType === 'item') {
    const { item } = ref;
    if (hasExplicitDrink || parsedDrinkAction !== 'keep') {
      return {
        status: 'error',
        statusCode: 400,
        error: `Drink substitution is only supported on meals with a drink slot, not item "${item.id}"`,
      };
    }
    if (request.type === 'drink' && item.actionType !== 'drink') {
      return {
        status: 'error',
        statusCode: 400,
        error: `Preset "${item.id}" is a food item; submit with type="eat"`,
      };
    }
    if (hasExplicitPreset && request.type === 'eat' && item.actionType === 'drink') {
      return {
        status: 'error',
        statusCode: 400,
        error: `Preset "${item.id}" is a drink item; submit with type="drink"`,
      };
    }
    const itemScale = item.kind === 'drink'
      ? (drinkScaleCheck.value ?? effectiveBaseScale)
      : (foodScaleCheck.value ?? effectiveBaseScale);
    const action = buildItemAction(item, itemScale, { durationMin: request.durationMin });
    return {
      status: 'hit',
      statusCode: 200,
      source: 'catalog',
      matchedBy,
      catalogVersion: CATALOG.catalogVersion,
      presetId: item.id,
      kind: item.kind,
      portion: item.portion,
      portionScale: roundMetric(itemScale),
      actions: [action],
      summary: {
        modeled: summarizeModeledActions([action]),
        recorded: action.recordedNutrition,
      },
    };
  }

  // Meal resolution: split components cleanly to prevent double-counting.
  const { meal } = ref;
  const origEntries = meal.components.map((comp) => ({
    item: CATALOG.itemsById.get(comp.itemId),
    scale: comp.scale,
  }));
  const foodEntries = origEntries.filter(({ item }) => item.kind === 'food');
  let drinkEntries = origEntries.filter(({ item }) => item.kind === 'drink');
  let substitutedDrinkId = null;
  let removedDrinkFromNonEmpty = false;

  if (hasExplicitDrink) {
    if (request.drinkId === null || request.drinkId === '' || request.drinkId === 'none') {
      if (drinkEntries.length === 0) {
        return {
          status: 'error',
          statusCode: 400,
          error: `Meal "${meal.id}" has no drink slot to remove`,
        };
      }
      drinkEntries = [];
      substitutedDrinkId = 'none';
      removedDrinkFromNonEmpty = true;
    } else if (typeof request.drinkId !== 'string') {
      return { status: 'error', statusCode: 400, error: 'drinkId must be a string preset id, "none", or null' };
    } else {
      const replacement = lookupDrinkItem(request.drinkId);
      if (!replacement) {
        return {
          status: 'error',
          statusCode: 400,
          error: `Unknown drink preset for substitution: "${request.drinkId}"`,
        };
      }
      drinkEntries = [{ item: replacement, scale: 1 }];
      substitutedDrinkId = replacement.id;
    }
  } else if (parsedDrinkAction === 'remove') {
    if (drinkEntries.length === 0) {
      return {
        status: 'error',
        statusCode: 400,
        error: `Meal "${meal.id}" has no drink slot to remove`,
      };
    }
    drinkEntries = [];
    substitutedDrinkId = 'none';
    removedDrinkFromNonEmpty = true;
  } else if (parsedDrinkAction === 'replace') {
    drinkEntries = [{ item: parsedDrinkItem, scale: 1 }];
    substitutedDrinkId = parsedDrinkItem.id;
  }

  const expandedEntries = [...foodEntries, ...drinkEntries];
  return buildComboResult({
    requestType: request.type,
    expandedEntries,
    foodScale: foodScaleCheck.value ?? effectiveBaseScale,
    drinkScale: drinkScaleCheck.value ?? parsedDrinkScale ?? effectiveBaseScale,
    baseScale: effectiveBaseScale,
    durationMin: request.durationMin,
    matchedBy,
    presetId: meal.id,
    kind: 'meal',
    mealMeta: {
      id: meal.id,
      foodItemId: foodEntries[0]?.item.id ?? null,
      drinkItemId: drinkEntries[0]?.item.id ?? null,
      substitutedDrinkId,
      removedDrinkFromNonEmpty,
    },
  });
}

// Progressive disclosure registry for meal/intake tools.
// Default model exposure only advertises the read-only entry tool, not this full table.
const INTAKE_FUNCTION_SPECS = deepFreeze([
  {
    name: 'list_food_presets',
    summary: 'List versioned food, drink, and meal presets with ids and aliases.',
    keywords: ['list', 'catalog', 'preset', 'meal', 'food', 'drink', '套餐', '食物', '饮品', '目录'],
    readOnly: true,
    executeVia: 'body_intake',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['food', 'drink', 'meal'],
          description: 'Optional category filter.',
        },
        query: {
          type: 'string',
          description: 'Optional substring filter over preset ids, names, or aliases.',
        },
      },
      additionalProperties: false,
    },
    example: {
      tool: 'body_intake',
      arguments: {
        action: 'invoke',
        name: 'list_food_presets',
        input: { kind: 'meal' },
      },
    },
  },
  {
    name: 'get_food_preset',
    summary: 'Inspect one food, drink, or meal preset including modeled values and known/estimated/unknown nutrition.',
    keywords: ['get', 'inspect', 'nutrition', 'lactose', 'caffeine', 'detail', '营养', '乳糖', '咖啡因', '详情'],
    readOnly: true,
    executeVia: 'body_intake',
    parameters: {
      type: 'object',
      properties: {
        presetId: {
          type: 'string',
          description: 'Preset id or exact alias (e.g. breakfast_regular_milk, black_coffee_240ml).',
        },
      },
      required: ['presetId'],
      additionalProperties: false,
    },
    example: {
      tool: 'body_intake',
      arguments: {
        action: 'invoke',
        name: 'get_food_preset',
        input: { presetId: 'breakfast_lactose_free_milk' },
      },
    },
  },
  {
    name: 'resolve_meal_preset',
    summary: 'Dry-run deterministic meal/drink parsing with portion scaling and drink substitution without mutating body state.',
    keywords: ['resolve', 'preview', 'scale', 'substitute', 'drink', '缩放', '替换', '饮品', '解析'],
    readOnly: true,
    executeVia: 'body_intake',
    parameters: {
      type: 'object',
      properties: {
        presetId: { type: 'string', description: 'Catalog preset id or alias.' },
        items: {
          type: 'array',
          description: 'Optional multi-item combo array of { presetId, portionScale? }.',
          items: {
            type: 'object',
            properties: {
              presetId: { type: 'string' },
              portionScale: { type: 'number' },
            },
            required: ['presetId'],
          },
        },
        description: { type: 'string', description: 'Deterministic meal/drink phrase (e.g. "二两面加一个水煮蛋配一杯豆浆").' },
        portionScale: { type: 'number', description: 'Positive portion multiplier (default 1).' },
        drinkId: {
          oneOf: [{ type: 'string' }, { type: 'null' }],
          description: 'Replacement drink preset id/alias, or null/"none" to omit the drink.',
        },
        durationMin: { type: 'number', description: 'Optional non-negative intake duration override in minutes.' },
      },
      additionalProperties: false,
    },
    example: {
      tool: 'body_intake',
      arguments: {
        action: 'invoke',
        name: 'resolve_meal_preset',
        input: {
          presetId: 'breakfast_regular_milk',
          portionScale: 1.5,
          drinkId: 'black_coffee_240ml',
        },
      },
    },
  },
  {
    name: 'submit_preset_intake',
    summary: 'Submit a deterministic food/meal preset through body_act (bypasses LLM, keeps body_act permissions).',
    keywords: ['submit', 'eat', 'drink', 'act', 'body_act', '提交', '进食', '喝', '套餐'],
    readOnly: false,
    executeVia: 'body_act',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['eat', 'drink'], description: 'Use "eat" for meals/foods and "drink" for drinks.' },
        presetId: { type: 'string', description: 'Versioned preset id or exact alias.' },
        items: {
          type: 'array',
          description: 'Optional ad-hoc combo array of { presetId, portionScale? } instead of single presetId.',
          items: {
            type: 'object',
            properties: {
              presetId: { type: 'string' },
              portionScale: { type: 'number' },
            },
            required: ['presetId'],
          },
        },
        portionScale: { type: 'number', description: 'Optional positive portion multiplier (default 1).' },
        drinkId: {
          oneOf: [{ type: 'string' }, { type: 'null' }],
          description: 'Optional meal drink replacement id/alias, or null/"none" to omit the drink.',
        },
        durationMin: { type: 'number', description: 'Optional non-negative intake duration override in minutes.' },
      },
      required: ['type', 'presetId'],
      additionalProperties: false,
    },
    example: {
      tool: 'body_act',
      arguments: {
        type: 'eat',
        presetId: 'breakfast_regular_milk',
        portionScale: 1,
        drinkId: 'plain_water_250ml',
      },
    },
  },
]);

const INTAKE_FUNCTIONS_BY_NAME = new Map(
  INTAKE_FUNCTION_SPECS.map((spec) => [spec.name, spec]),
);

export function getFullIntakeExposureSpecs() {
  return INTAKE_FUNCTION_SPECS;
}

export function listIntakeFunctions({ query } = {}) {
  const needle = typeof query === 'string' ? normalizeLookupKey(query) : '';
  const functions = INTAKE_FUNCTION_SPECS
    .filter((spec) => {
      if (!needle) return true;
      const haystack = [spec.name, spec.summary, ...spec.keywords].map(normalizeLookupKey).join(' ');
      return haystack.includes(needle);
    })
    // 无过滤词 = 一次性暴露整类完整规格（parameters + example），省去逐条 describe；
    // 带过滤词只回轻量摘要，命中后再 describe 单条。
    .map((spec) => (needle
      ? { name: spec.name, summary: spec.summary, readOnly: spec.readOnly, executeVia: spec.executeVia }
      : { ...spec }));

  return {
    ok: true,
    statusCode: 200,
    catalogVersion: CATALOG.catalogVersion,
    functions,
  };
}

export function describeIntakeFunction(name) {
  if (typeof name !== 'string' || !name.trim()) {
    return {
      ok: false,
      statusCode: 400,
      error: 'name must be a non-empty intake function name',
      availableFunctions: INTAKE_FUNCTION_SPECS.map((spec) => spec.name),
    };
  }
  const trimmed = name.trim();
  const spec = INTAKE_FUNCTIONS_BY_NAME.get(trimmed);
  if (!spec) {
    return {
      ok: false,
      statusCode: 404,
      error: `Unknown intake function "${trimmed}". Call body_intake with action="list" to see available helpers.`,
      unknownFunction: trimmed,
      availableFunctions: INTAKE_FUNCTION_SPECS.map((item) => item.name),
    };
  }
  return {
    ok: true,
    statusCode: 200,
    catalogVersion: CATALOG.catalogVersion,
    name: spec.name,
    summary: spec.summary,
    readOnly: spec.readOnly,
    executeVia: spec.executeVia,
    parameters: spec.parameters,
    example: spec.example,
  };
}

export function invokeIntakeFunction(name, input = {}) {
  if (typeof name !== 'string' || !name.trim()) {
    return {
      ok: false,
      statusCode: 400,
      error: 'name must be a non-empty intake function name',
      availableFunctions: INTAKE_FUNCTION_SPECS.map((spec) => spec.name),
    };
  }
  const trimmed = name.trim();
  const spec = INTAKE_FUNCTIONS_BY_NAME.get(trimmed);
  if (!spec) {
    return {
      ok: false,
      statusCode: 404,
      error: `Unknown intake function "${trimmed}". Call body_intake with action="list" to see available helpers.`,
      unknownFunction: trimmed,
      availableFunctions: INTAKE_FUNCTION_SPECS.map((item) => item.name),
    };
  }
  if (!spec.readOnly) {
    return {
      ok: false,
      statusCode: 403,
      error: `Intake function "${trimmed}" mutates body state and cannot run via read-only body_intake. Call ${spec.executeVia} directly.`,
      executeVia: spec.executeVia,
    };
  }
  if (input !== undefined && !isPlainRecord(input)) {
    return {
      ok: false,
      statusCode: 400,
      error: 'input must be a plain object',
    };
  }
  const args = input ?? {};

  if (trimmed === 'list_food_presets') {
    const listed = listFoodPresets({ kind: args.kind, query: args.query });
    return listed.ok
      ? { ok: true, statusCode: 200, name: trimmed, result: listed }
      : { ok: false, statusCode: listed.statusCode, name: trimmed, error: listed.error };
  }

  if (trimmed === 'get_food_preset') {
    if (typeof args.presetId !== 'string' || !args.presetId.trim()) {
      return { ok: false, statusCode: 400, name: trimmed, error: 'presetId must be a non-empty string' };
    }
    const preset = getFoodPreset(args.presetId);
    if (!preset) {
      return {
        ok: false,
        statusCode: 404,
        name: trimmed,
        error: `Unknown food/meal preset "${args.presetId.trim()}"`,
      };
    }
    return { ok: true, statusCode: 200, name: trimmed, result: preset };
  }

  if (trimmed === 'resolve_meal_preset') {
    const resolved = resolveCatalogIntake({
      presetId: args.presetId,
      items: args.items,
      description: args.description,
      portionScale: args.portionScale,
      foodScale: args.foodScale,
      drinkScale: args.drinkScale,
      drinkId: args.drinkId,
      durationMin: args.durationMin,
    });
    if (resolved.status !== 'hit') {
      return {
        ok: false,
        statusCode: resolved.statusCode ?? 400,
        name: trimmed,
        error: resolved.error ?? `No deterministic catalog match for "${args.description ?? args.presetId ?? ''}"`,
        result: resolved,
      };
    }
    return { ok: true, statusCode: 200, name: trimmed, result: resolved };
  }

  return {
    ok: false,
    statusCode: 500,
    error: `Unhandled intake function "${trimmed}"`,
  };
}
