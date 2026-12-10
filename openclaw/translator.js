import {
  DEFAULT_MAX_HISTORY_PER_TYPE,
  DEFAULT_RECENT_REFERENCE_LIMIT,
  DEFAULT_SIMILAR_REFERENCE_LIMIT,
  DEFAULT_TRANSLATOR_MAX_ATTEMPTS,
  DEFAULT_TRANSLATOR_TIMEOUT_MS,
  TRANSLATABLE_ACTION_TYPES,
  buildTranslatorSystemPrompt,
  buildTranslatorToolSchema,
  buildTranslatorUserPrompt,
  createAbortSignal,
  createBodyTranslationStore,
  nsfwCategoryBlocks,
  parseTranslatedPayload,
  resolveTranslationHistoryPath,
} from '../action-translator.js';
import { isPlainObject } from '../json-safe.js';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function extractJsonObject(text) {
  if (typeof text !== 'string') return { error: 'Translator output was not a string' };
  const trimmed = text.trim();
  if (!trimmed) return { error: 'Translator returned empty output' };

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (isPlainObject(parsed)) return { value: parsed };
  } catch {
    // 尝试提取最外层 JSON 对象
  }

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (isPlainObject(parsed)) return { value: parsed };
    } catch {
      // 落入下方错误返回
    }
  }
  return { error: 'Translator output did not contain a valid JSON object' };
}

function buildJsonSystemPrompt({ nsfwSexualEnabled, nsfwLactationEnabled, allowedQuantitativeTypes }) {
  const basePrompt = buildTranslatorSystemPrompt({
    nsfwSexualEnabled,
    nsfwLactationEnabled,
  });
  const toolSchema = buildTranslatorToolSchema(allowedQuantitativeTypes);
  return [
    basePrompt,
    '',
    '输出格式要求（OpenClaw 文本直出模式）：',
    '当前调用不提供外部工具，请直接输出一个严格合法的 JSON 对象（不要加 Markdown 解释或额外文字），结构必须符合以下 JSON Schema：',
    JSON.stringify(toolSchema.parameters),
  ].join('\n');
}

function buildJsonUserPrompt(args) {
  const base = buildTranslatorUserPrompt(args);
  return `${base}\n\n请仅输出严格合法的 JSON 对象（包含 actions 数组，吃喝时可带纯定性中文 tasteFeedback）。`;
}

export function createOpenClawActionTranslator({
  api,
  gateway,
  config = {},
  historyStore = null,
  historyPath = null,
  defaultAgentId = 'main',
} = {}) {
  const resolvedHistoryPath = historyStore
    ? historyStore.historyPath
    : (historyPath ?? resolveTranslationHistoryPath(gateway, config));
  const store = historyStore ?? createBodyTranslationStore(resolvedHistoryPath, {
    maxEntriesPerType: Number.isInteger(config?.maxHistoryPerType) && config.maxHistoryPerType > 0
      ? config.maxHistoryPerType
      : DEFAULT_MAX_HISTORY_PER_TYPE,
  });

  const timeoutMs = Number.isInteger(config?.timeoutMs) && config.timeoutMs > 0
    ? config.timeoutMs
    : DEFAULT_TRANSLATOR_TIMEOUT_MS;
  const maxAttempts = Number.isInteger(config?.maxAttempts) && config.maxAttempts > 0
    ? config.maxAttempts
    : DEFAULT_TRANSLATOR_MAX_ATTEMPTS;

  async function translate({
    type,
    description,
    explicitConstraints = {},
    nsfwSexualEnabled = false,
    nsfwLactationEnabled = false,
    nsfwCategories = null,
  }, exec) {
    const complete = api?.runtime?.llm?.complete;
    if (typeof complete !== 'function') {
      return {
        ok: false,
        statusCode: 503,
        error: 'Body action translator requires OpenClaw runtime.llm.complete; refusing to fabricate numeric values',
      };
    }

    const categories = gateway?.getNsfwActionCategories?.() ?? (nsfwCategories ?? null);
    const { similar, recent } = await store.getReferences(type, description, {
      maxSimilar: config?.maxSimilarReferences ?? DEFAULT_SIMILAR_REFERENCE_LIMIT,
      maxRecent: config?.maxRecentReferences ?? DEFAULT_RECENT_REFERENCE_LIMIT,
    });

    const allowedQuantitativeTypes = TRANSLATABLE_ACTION_TYPES.filter(
      (item) => !nsfwCategoryBlocks(item, {
        nsfwSexual: nsfwSexualEnabled,
        nsfwLactation: nsfwLactationEnabled,
        nsfwCategories: categories,
      }),
    );

    const systemPrompt = buildJsonSystemPrompt({
      nsfwSexualEnabled,
      nsfwLactationEnabled,
      allowedQuantitativeTypes,
    });
    const deadline = createAbortSignal(exec?.signal, timeoutMs);
    const agentId = isNonEmptyString(config?.agentId) ? config.agentId.trim() : undefined;
    const model = isNonEmptyString(config?.model) ? config.model.trim() : undefined;
    const reasoning = isNonEmptyString(config?.reasoning) ? config.reasoning.trim() : 'off';
    const temperature = typeof config?.temperature === 'number' ? config.temperature : 0.1;
    const maxTokens = Number.isInteger(config?.maxTokens) && config.maxTokens > 0 ? config.maxTokens : 1024;

    try {
      let lastError = 'Translation failed';

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (deadline.signal.aborted) {
          return {
            ok: false,
            statusCode: deadline.wasTimedOut() ? 504 : 499,
            error: deadline.wasTimedOut()
              ? `Body action translation timed out after ${timeoutMs} ms`
              : 'Body action translation was aborted',
          };
        }

        const userText = buildJsonUserPrompt({
          type,
          description,
          explicitConstraints,
          similar,
          recent,
          retryError: attempt > 1 ? lastError : null,
        });

        let result;
        try {
          result = await complete({
            ...(model ? { model } : {}),
            ...(agentId ? { agentId } : {}),
            ...(reasoning ? { reasoning } : {}),
            systemPrompt,
            messages: [{ role: 'user', content: userText }],
            temperature,
            maxTokens,
            purpose: 'dsh-body:action-translation',
            signal: deadline.signal,
          });
        } catch (error) {
          if (deadline.signal.aborted) {
            return {
              ok: false,
              statusCode: deadline.wasTimedOut() ? 504 : 499,
              error: deadline.wasTimedOut()
                ? `Body action translation timed out after ${timeoutMs} ms`
                : 'Body action translation was aborted',
            };
          }
          lastError = error instanceof Error ? error.message : String(error);
          if (attempt < maxAttempts) continue;
          return {
            ok: false,
            statusCode: 502,
            error: `Body action translation failed: ${lastError}`,
          };
        }

        const extracted = extractJsonObject(result?.text);
        if (extracted.error) {
          lastError = extracted.error;
          continue;
        }

        const parsed = parseTranslatedPayload(extracted.value, type, {
          nsfwSexual: nsfwSexualEnabled,
          nsfwLactation: nsfwLactationEnabled,
          nsfwCategories: categories,
        }, explicitConstraints);
        if (parsed.actions) {
          return parsed.tasteFeedback
            ? { ok: true, actions: parsed.actions, tasteFeedback: parsed.tasteFeedback }
            : { ok: true, actions: parsed.actions };
        }
        lastError = parsed.error;
      }

      return {
        ok: false,
        statusCode: 502,
        error: `Body action translation failed validation after ${maxAttempts} attempts: ${lastError}`,
      };
    } finally {
      deadline.dispose();
    }
  }

  return {
    historyStore: store,
    translate,
    async recordHistory(entry) {
      return store.record(entry);
    },
  };
}
