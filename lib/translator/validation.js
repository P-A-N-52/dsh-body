import { isPlainObject as isRecord } from '../../json-safe.js';
import { buildRecordedNutritionFromIntake, readIntakePayload } from '../intake.js';

export const mealKinds = ['liquid', 'solid', 'mixed'];
export const exerciseKinds = ['aerobic', 'resistance', 'mixed', 'unspecified'];
export const BASE_ACTION_TYPES = [
  'drink',
  'eat',
  'urinate',
  'defecate',
  'exercise',
  'stop_exercise',
  'sleep',
  'wake_up',
];
// 宿主侧静态清单：只是「无模块元数据可用时」的缺省分类，镜像内置器官模块的
// nsfwActionCategories 声明（一致性校验见 gateway.js 与 test/dsh.action-translator.test.mjs）。
// 模块声明才是权威来源；不一致时以模块声明为准。
export const NSFW_SEXUAL_ACTION_TYPES = ['sex', 'orgasm'];
export const NSFW_LACTATION_ACTION_TYPES = ['express_milk', 'breastfeed'];
export const NSFW_ACTION_TYPES = [...NSFW_SEXUAL_ACTION_TYPES, ...NSFW_LACTATION_ACTION_TYPES];
export const ZERO_PAYLOAD_ACTION_TYPES = [
  'urinate',
  'defecate',
  'stop_exercise',
  'sleep',
  'wake_up',
];
export const TRANSLATABLE_ACTION_TYPES = [
  'eat',
  'drink',
  'exercise',
  'sex',
  'express_milk',
  'breastfeed',
];
export const DEFAULT_MAX_HISTORY_PER_TYPE = 100;
export const DEFAULT_SIMILAR_REFERENCE_LIMIT = 4;
export const DEFAULT_RECENT_REFERENCE_LIMIT = 2;
export const DEFAULT_MIN_SIMILARITY_SCORE = 0.15;
export const DEFAULT_TRANSLATOR_TIMEOUT_MS = 20_000;
export const DEFAULT_TRANSLATOR_MAX_ATTEMPTS = 2;
export const TRANSLATOR_TOOL_NAME = 'submit_translated_actions';

const QUANTITATIVE_OVERRIDE_KEYS = [
  'volumeMl',
  'energyKcal',
  'carbohydrateG',
  'fatG',
  'mealKind',
  'durationMin',
  'intensity',
  'exertion',
  'exerciseKind',
  'bilateral',
];

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function validateExercise(args) {
  if (!isFiniteNumber(args.intensity) || args.intensity <= 0 || args.intensity > 1) {
    return 'intensity must be a finite number greater than 0 and at most 1';
  }
  if (!isFiniteNumber(args.durationMin) || args.durationMin <= 0) {
    return 'durationMin must be a finite number greater than 0';
  }
  if (
    args.type === 'sex'
    && args.exertion !== undefined
    && (!isFiniteNumber(args.exertion) || args.exertion < 0 || args.exertion > 1)
  ) {
    return 'exertion must be a finite number between 0 and 1';
  }
  if (args.exerciseKind !== undefined) {
    if (args.type !== 'exercise') return 'exerciseKind is only valid for exercise';
    if (!exerciseKinds.includes(args.exerciseKind)) {
      return `exerciseKind must be one of ${exerciseKinds.join(', ')}`;
    }
  }
  return null;
}

export function validateLactationAction(args) {
  if (args.durationMin !== undefined && (!isFiniteNumber(args.durationMin) || args.durationMin <= 0 || args.durationMin > 120)) {
    return 'durationMin must be a finite number greater than 0 and at most 120';
  }
  if (args.bilateral !== undefined && typeof args.bilateral !== 'boolean') {
    return 'bilateral must be a boolean';
  }
  if (args.exerciseKind !== undefined) {
    if (!exerciseKinds.includes(args.exerciseKind)) {
      return `exerciseKind must be one of ${exerciseKinds.join(', ')}`;
    }
    if (args.type !== 'exercise') return 'exerciseKind is only valid for exercise';
  }
  return null;
}

export function nsfwCategoryBlocks(actionType, { nsfwSexual, nsfwLactation, nsfwCategories } = {}) {
  const categories = normalizeNsfwCategoryMap(nsfwCategories);
  if (categories.nsfwSexual.includes(actionType)) return !nsfwSexual;
  if (categories.nsfwLactation.includes(actionType)) return !nsfwLactation;
  return false;
}

export function nsfwCategoryOf(actionType, nsfwCategories = null) {
  const categories = normalizeNsfwCategoryMap(nsfwCategories);
  if (categories.nsfwSexual.includes(actionType)) return 'nsfwSexual';
  if (categories.nsfwLactation.includes(actionType)) return 'nsfwLactation';
  return null;
}

export function normalizeNsfwCategoryMap(nsfwCategories = null) {
  const fallback = {
    nsfwSexual: NSFW_SEXUAL_ACTION_TYPES,
    nsfwLactation: NSFW_LACTATION_ACTION_TYPES,
  };
  if (nsfwCategories === null || nsfwCategories === undefined) return fallback;
  if (!isRecord(nsfwCategories)) {
    throw new TypeError('nsfwCategories must be an object of category -> action types');
  }
  return {
    nsfwSexual: Array.isArray(nsfwCategories.nsfwSexual)
      ? [...nsfwCategories.nsfwSexual]
      : fallback.nsfwSexual,
    nsfwLactation: Array.isArray(nsfwCategories.nsfwLactation)
      ? [...nsfwCategories.nsfwLactation]
      : fallback.nsfwLactation,
  };
}

// 一次性一致性校验：模块聚合元数据与宿主侧静态清单不一致时以模块声明为准并报错。
// 供测试与宿主侧调用；translate() 运行期遵循 Gateway 聚合元数据而不硬失败。
export function assertNsfwCategoriesAligned(nsfwCategories) {
  const categories = normalizeNsfwCategoryMap(nsfwCategories);
  const mismatches = [];
  for (const category of ['nsfwSexual', 'nsfwLactation']) {
    const declared = [...categories[category]].sort();
    const mirrored = [...(category === 'nsfwSexual' ? NSFW_SEXUAL_ACTION_TYPES : NSFW_LACTATION_ACTION_TYPES)].sort();
    if (declared.join(',') !== mirrored.join(',')) {
      mismatches.push(`${category}: module metadata ${JSON.stringify(declared)} != static export ${JSON.stringify(mirrored)}`);
    }
  }
  if (mismatches.length > 0) {
    throw new Error(`Module nsfwActionCategories disagree with the static action-translator exports (module declarations win): ${mismatches.join('; ')}`);
  }
  return categories;
}

export function validateStructuredAction(args, extraActionTypes = [], { nsfwSexual = false, nsfwLactation = false, nsfwCategories = null } = {}) {
  if (!isRecord(args)) return 'action must be a plain object';
  if (nsfwCategoryBlocks(args.type, { nsfwSexual, nsfwLactation, nsfwCategories })) {
    const category = nsfwCategoryOf(args.type, nsfwCategories) ?? 'nsfwSexual';
    return `NSFW actions are disabled for this body (${category} is false)`;
  }
  if (args.exerciseKind !== undefined) {
    if (args.type !== 'exercise') return 'exerciseKind is only valid for exercise';
    if (!exerciseKinds.includes(args.exerciseKind)) {
      return `exerciseKind must be one of ${exerciseKinds.join(', ')}`;
    }
  }
  if (args.type === 'orgasm') {
    if (args.continueStimulation !== undefined && typeof args.continueStimulation !== 'boolean') {
      return 'continueStimulation must be a boolean';
    }
    return null;
  }
  if (ZERO_PAYLOAD_ACTION_TYPES.includes(args.type)) {
    return null;
  }
  if (args.type === 'exercise' || args.type === 'sex') return validateExercise(args);
  if (args.type === 'express_milk' || args.type === 'breastfeed') return validateLactationAction(args);
  if (extraActionTypes.includes(args.type)) return null;
  if (args.type !== 'drink' && args.type !== 'eat') {
    const categories = normalizeNsfwCategoryMap(nsfwCategories);
    const allowed = [
      ...BASE_ACTION_TYPES,
      ...(nsfwSexual ? categories.nsfwSexual : []),
      ...(nsfwLactation ? categories.nsfwLactation : []),
      ...extraActionTypes,
    ];
    return `type must be one of ${allowed.join(', ')}`;
  }
  const intake = readIntakePayload(args);
  return typeof intake === 'string' ? intake : null;
}

export function validateOptionalNumericOverrides(args) {
  if (!isRecord(args)) return null;
  if (args.volumeMl !== undefined && (!isFiniteNumber(args.volumeMl) || args.volumeMl <= 0)) {
    return 'volumeMl must be a finite number greater than 0';
  }
  if (args.energyKcal !== undefined && (!isFiniteNumber(args.energyKcal) || args.energyKcal < 0)) {
    return 'energyKcal must be a finite number greater than or equal to 0';
  }
  if (args.carbohydrateG !== undefined && (!isFiniteNumber(args.carbohydrateG) || args.carbohydrateG < 0)) {
    return 'carbohydrateG must be a finite number greater than or equal to 0';
  }
  if (args.fatG !== undefined && (!isFiniteNumber(args.fatG) || args.fatG < 0)) {
    return 'fatG must be a finite number greater than or equal to 0';
  }
  if (args.mealKind !== undefined && !mealKinds.includes(args.mealKind)) {
    return 'eat requires mealKind liquid, solid, or mixed';
  }
  if (args.durationMin !== undefined) {
    const isActivity = args.type === 'exercise' || args.type === 'sex';
    const isLactation = args.type === 'express_milk' || args.type === 'breastfeed';
    if (
      !isFiniteNumber(args.durationMin)
      || (isLactation
        ? (args.durationMin <= 0 || args.durationMin > 120)
        : (isActivity ? args.durationMin <= 0 : args.durationMin < 0))
    ) {
      return isLactation
        ? 'durationMin must be a finite number greater than 0 and at most 120'
        : isActivity
          ? 'durationMin must be a finite number greater than 0'
          : 'durationMin must be a finite number greater than or equal to 0';
    }
  }
  if (args.intensity !== undefined && (!isFiniteNumber(args.intensity) || args.intensity <= 0 || args.intensity > 1)) {
    return 'intensity must be a finite number greater than 0 and at most 1';
  }
  if (args.exertion !== undefined && (!isFiniteNumber(args.exertion) || args.exertion < 0 || args.exertion > 1)) {
    return 'exertion must be a finite number between 0 and 1';
  }
  if (args.exerciseKind !== undefined) {
    if (args.type !== 'exercise') return 'exerciseKind is only valid for exercise';
    if (!exerciseKinds.includes(args.exerciseKind)) {
      return `exerciseKind must be one of ${exerciseKinds.join(', ')}`;
    }
  }
  if (args.continueStimulation !== undefined && typeof args.continueStimulation !== 'boolean') {
    return 'continueStimulation must be a boolean';
  }
  if (args.bilateral !== undefined && typeof args.bilateral !== 'boolean') {
    return 'bilateral must be a boolean';
  }
  return null;
}

export function extractExplicitOverrides(args) {
  const overrides = {};
  if (!isRecord(args)) return overrides;
  for (const key of QUANTITATIVE_OVERRIDE_KEYS) {
    if (args[key] !== undefined) overrides[key] = args[key];
  }
  return overrides;
}

export function hasCompleteDirectFields(args, nsfwCategories = null) {
  if (!isRecord(args)) return false;
  if (args.type === 'drink') {
    return isFiniteNumber(args.volumeMl) && args.volumeMl > 0;
  }
  if (args.type === 'eat') {
    return isFiniteNumber(args.volumeMl) && args.volumeMl > 0
      && isFiniteNumber(args.energyKcal) && args.energyKcal >= 0
      && mealKinds.includes(args.mealKind);
  }
  if (args.type === 'exercise' || args.type === 'sex') {
    return isFiniteNumber(args.intensity) && args.intensity > 0 && args.intensity <= 1
      && isFiniteNumber(args.durationMin) && args.durationMin > 0;
  }
  if (normalizeNsfwCategoryMap(nsfwCategories).nsfwLactation.includes(args.type)) {
    return isFiniteNumber(args.durationMin) && args.durationMin > 0 && args.durationMin <= 120;
  }
  return true;
}

export function stripTranslatorInputFields(args) {
  const copy = { ...args };
  delete copy.description;
  delete copy.presetId;
  delete copy.mealId;
  delete copy.foodId;
  delete copy.portionScale;
  delete copy.foodScale;
  delete copy.drinkScale;
  delete copy.drinkId;
  delete copy.items;
  return copy;
}

function sanitizeTranslatedAction(rawAction, requestedType, nsfwSwitches, explicitOverrides) {
  if (!isRecord(rawAction)) {
    return { error: 'Each translated action must be an object' };
  }
  const type = rawAction.type;
  const allowedForTool = TRANSLATABLE_ACTION_TYPES.filter(
    (t) => !nsfwCategoryBlocks(t, nsfwSwitches),
  );
  if (!allowedForTool.includes(type)) {
    return { error: `Translated action type "${String(type)}" is not allowed` };
  }
  const isIntakeRequest = requestedType === 'eat' || requestedType === 'drink';
  if (isIntakeRequest && type !== 'eat' && type !== 'drink') {
    return { error: `Translated action type "${type}" is incompatible with requested type "${requestedType}"` };
  }
  if (!isIntakeRequest && type !== requestedType) {
    return { error: `Translated action type "${type}" must match requested type "${requestedType}"` };
  }
  if (type === 'drink' && explicitOverrides.mealKind !== undefined) {
    return {
      error: `Explicit mealKind "${String(explicitOverrides.mealKind)}" conflicts with a translated drink target; return eat for this request`,
    };
  }

  const categories = normalizeNsfwCategoryMap(nsfwSwitches.nsfwCategories);
  const clean = { type };
  for (const key of QUANTITATIVE_OVERRIDE_KEYS) {
    if (rawAction[key] !== undefined) clean[key] = rawAction[key];
  }
  for (const [key, value] of Object.entries(explicitOverrides)) {
    if (value !== undefined) clean[key] = value;
  }

  if (type === 'exercise' || type === 'sex') {
    delete clean.volumeMl;
    delete clean.energyKcal;
    delete clean.carbohydrateG;
    delete clean.fatG;
    delete clean.mealKind;
    delete clean.bilateral;
    if (type === 'exercise') delete clean.exertion;
    else delete clean.exerciseKind;
  } else if (categories.nsfwLactation.includes(type)) {
    delete clean.volumeMl;
    delete clean.energyKcal;
    delete clean.carbohydrateG;
    delete clean.fatG;
    delete clean.mealKind;
    delete clean.intensity;
    delete clean.exertion;
    delete clean.exerciseKind;
  } else if (type === 'drink') {
    delete clean.intensity;
    delete clean.exertion;
    delete clean.exerciseKind;
    delete clean.mealKind;
    delete clean.bilateral;
  } else if (type === 'eat') {
    delete clean.intensity;
    delete clean.exertion;
    delete clean.exerciseKind;
    delete clean.bilateral;
  }

  const invalid = validateStructuredAction(clean, [], nsfwSwitches);
  if (invalid !== null) {
    return { error: invalid };
  }
  if (clean.fatG !== undefined && explicitOverrides.fatG === undefined) {
    clean.fatGSource = 'estimate';
  }
  if (type === 'eat' || type === 'drink') {
    clean.recordedNutrition = buildRecordedNutritionFromIntake(clean, {
      source: 'llm',
      explicitKeys: Object.keys(explicitOverrides),
    });
  }
  return { action: clean };
}

export function parseTranslatedPayload(parsedArgs, requestedType, nsfwSwitches, explicitConstraints = {}) {
  if (!isRecord(parsedArgs)) {
    return { error: `${TRANSLATOR_TOOL_NAME} arguments must be a JSON object` };
  }

  const rawActions = parsedArgs?.actions;
  if (!Array.isArray(rawActions) || rawActions.length === 0) {
    return { error: `${TRANSLATOR_TOOL_NAME} requires a non-empty actions array` };
  }
  if (rawActions.length > 4) {
    return { error: `${TRANSLATOR_TOOL_NAME} returned too many actions (${rawActions.length} > 4)` };
  }

  const explicitKeys = Object.keys(explicitConstraints);
  const isIntakeRequest = requestedType === 'eat' || requestedType === 'drink';
  if (isIntakeRequest && rawActions.length > 1
    && requestedType === 'drink' && explicitConstraints.mealKind !== undefined) {
    return {
      error: `Explicit ${explicitKeys.join(', ')} cannot be carried by a requested-drink split with explicit mealKind; return one eat action for this request`,
    };
  }
  if (isIntakeRequest && rawActions.length > 1 && explicitKeys.length > 0) {
    const requestedMatchCount = rawActions.filter((action) => action?.type === requestedType).length;
    if (requestedMatchCount !== 1) {
      return {
        error: `Explicit ${explicitKeys.join(', ')} needs exactly one ${requestedType} action when splitting intake (got ${requestedMatchCount})`,
      };
    }
  }
  const overrideIndex = rawActions.length === 1
    ? 0
    : (explicitKeys.length > 0
      ? rawActions.findIndex((action) => action?.type === requestedType)
      : -1);

  const normalized = [];
  for (let i = 0; i < rawActions.length; i += 1) {
    const explicitOverrides = i === overrideIndex ? explicitConstraints : {};
    const checked = sanitizeTranslatedAction(rawActions[i], requestedType, nsfwSwitches, explicitOverrides);
    if (checked.error) {
      return { error: `actions[${i}]: ${checked.error}` };
    }
    normalized.push(checked.action);
  }

  const hasIntake = normalized.some((action) => action.type === 'eat' || action.type === 'drink');
  const rawTaste = typeof parsedArgs?.tasteFeedback === 'string' ? parsedArgs.tasteFeedback.trim() : '';
  const tasteFeedback = hasIntake && rawTaste !== '' && !/[\d０-９]/u.test(rawTaste)
    ? rawTaste
    : undefined;

  return tasteFeedback ? { actions: normalized, tasteFeedback } : { actions: normalized };
}

export function parseTranslatedResult({ blocks, finish }, requestedType, nsfwSwitches, explicitConstraints) {
  if (finish?.kind === 'error' || finish?.kind === 'aborted') {
    const message = finish.failure?.message || `LLM stream finished with ${finish.kind}`;
    return { error: message, terminalKind: finish.kind };
  }
  if (finish?.kind === 'max-tokens') {
    return { error: 'Translator output reached maxTokens before completing tool call' };
  }
  const toolCall = blocks.find(
    (block) => block?.type === 'tool-call' && block.name === TRANSLATOR_TOOL_NAME,
  );
  if (!toolCall) {
    return { error: `Translator did not invoke ${TRANSLATOR_TOOL_NAME}` };
  }

  let parsedArgs;
  if (typeof toolCall.arguments === 'string') {
    try {
      parsedArgs = JSON.parse(toolCall.arguments);
    } catch {
      return { error: `${TRANSLATOR_TOOL_NAME} arguments were not valid JSON` };
    }
  } else if (isRecord(toolCall.arguments)) {
    parsedArgs = toolCall.arguments;
  } else {
    return { error: `${TRANSLATOR_TOOL_NAME} arguments must be a JSON object` };
  }

  return parseTranslatedPayload(parsedArgs, requestedType, nsfwSwitches, explicitConstraints);
}
