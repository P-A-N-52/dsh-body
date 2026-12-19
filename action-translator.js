// 动作定量翻译官兼容入口：按职责拆分到 lib/translator/{validation,history-prompts,llm}.js。
export {
  mealKinds,
  exerciseKinds,
  BASE_ACTION_TYPES,
  NSFW_SEXUAL_ACTION_TYPES,
  NSFW_LACTATION_ACTION_TYPES,
  NSFW_ACTION_TYPES,
  ZERO_PAYLOAD_ACTION_TYPES,
  TRANSLATABLE_ACTION_TYPES,
  DEFAULT_MAX_HISTORY_PER_TYPE,
  DEFAULT_SIMILAR_REFERENCE_LIMIT,
  DEFAULT_RECENT_REFERENCE_LIMIT,
  DEFAULT_MIN_SIMILARITY_SCORE,
  DEFAULT_TRANSLATOR_TIMEOUT_MS,
  DEFAULT_TRANSLATOR_MAX_ATTEMPTS,
  TRANSLATOR_TOOL_NAME,
  validateExercise,
  validateLactationAction,
  nsfwCategoryBlocks,
  nsfwCategoryOf,
  normalizeNsfwCategoryMap,
  assertNsfwCategoriesAligned,
  validateStructuredAction,
  validateOptionalNumericOverrides,
  extractExplicitOverrides,
  hasCompleteDirectFields,
  stripTranslatorInputFields,
  parseTranslatedPayload,
} from './lib/translator/validation.js';

export {
  resolveTranslationHistoryPath,
  scoreDescriptionSimilarity,
  selectReferenceTranslations,
  createBodyTranslationStore,
  buildTranslatorToolSchema,
  buildTranslatorSystemPrompt,
  buildTranslatorUserPrompt,
} from './lib/translator/history-prompts.js';

export {
  resolveLlmRoute,
  createAbortSignal,
  createBodyActionTranslator,
} from './lib/translator/llm.js';
