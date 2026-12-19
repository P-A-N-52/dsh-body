import { randomUUID } from 'node:crypto';
import { resolveCatalogIntake } from '../food-catalog.js';
import {
  DEFAULT_MAX_HISTORY_PER_TYPE,
  DEFAULT_RECENT_REFERENCE_LIMIT,
  DEFAULT_SIMILAR_REFERENCE_LIMIT,
  DEFAULT_TRANSLATOR_MAX_ATTEMPTS,
  DEFAULT_TRANSLATOR_TIMEOUT_MS,
  TRANSLATABLE_ACTION_TYPES,
  nsfwCategoryBlocks,
  parseTranslatedResult,
} from './validation.js';
import {
  buildTranslatorSystemPrompt,
  buildTranslatorToolSchema,
  buildTranslatorUserPrompt,
  createBodyTranslationStore,
  resolveTranslationHistoryPath,
} from './history-prompts.js';

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function tryGetService(ctx, serviceName) {
  try {
    return ctx?.get?.(serviceName) ?? null;
  } catch {
    return null;
  }
}

export function resolveLlmRoute(ctx, exec, config = {}) {
  if (isNonEmptyString(config?.provider) && isNonEmptyString(config?.model)) {
    return { provider: config.provider.trim(), model: config.model.trim() };
  }
  const headerConfig = exec?.agent?.session?.requestHeader?.()?.config;
  if (isNonEmptyString(headerConfig?.provider) && isNonEmptyString(headerConfig?.model)) {
    return { provider: headerConfig.provider.trim(), model: headerConfig.model.trim() };
  }
  const agentOptions = exec?.agent?.options;
  if (isNonEmptyString(agentOptions?.provider) && isNonEmptyString(agentOptions?.model)) {
    return { provider: agentOptions.provider.trim(), model: agentOptions.model.trim() };
  }
  const defaultModel = tryGetService(ctx, 'agentDefaultModel');
  const selection = typeof defaultModel?.currentSelection === 'function'
    ? defaultModel.currentSelection()
    : null;
  if (isNonEmptyString(selection?.provider) && isNonEmptyString(selection?.model)) {
    return { provider: selection.provider.trim(), model: selection.model.trim() };
  }
  return null;
}

async function resolveOptionalReasoningEffort(llm, route, config, signal) {
  if (isNonEmptyString(config?.reasoningEffort)) {
    return config.reasoningEffort.trim();
  }
  if (typeof llm?.resolveModelInfo !== 'function') {
    return undefined;
  }
  try {
    const info = await llm.resolveModelInfo(route.provider, route.model, signal);
    if (Array.isArray(info?.supportedReasoningEfforts) && info.supportedReasoningEfforts.includes('off')) {
      return 'off';
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function collectStreamBlocks(stream, signal) {
  const order = [];
  const partials = new Map();
  let finish = { kind: 'stop' };

  function ensure(index, blockType) {
    let partial = partials.get(index);
    if (!partial) {
      partial = { blockType, text: '', toolCallName: '', toolCallArguments: '' };
      partials.set(index, partial);
      order.push(index);
    }
    return partial;
  }

  for await (const chunk of stream) {
    if (signal?.aborted) {
      const err = new Error('Action translation aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (!chunk || typeof chunk !== 'object') continue;
    switch (chunk.type) {
      case 'block-start': {
        if (!partials.has(chunk.index)) {
          order.push(chunk.index);
          partials.set(chunk.index, {
            blockType: chunk.blockType,
            text: '',
            toolCallName: '',
            toolCallArguments: '',
          });
        }
        break;
      }
      case 'text-delta':
      case 'reasoning-delta': {
        const partial = ensure(chunk.index, chunk.type === 'text-delta' ? 'text' : 'reasoning');
        if (!partial.block && typeof chunk.text === 'string') partial.text += chunk.text;
        break;
      }
      case 'tool-call-delta': {
        const partial = ensure(chunk.index, 'tool-call');
        if (!partial.block) {
          if (chunk.id !== undefined) partial.toolCallId = chunk.id;
          if (typeof chunk.name === 'string' && chunk.name) partial.toolCallName = chunk.name;
          if (typeof chunk.argumentsDelta === 'string') partial.toolCallArguments += chunk.argumentsDelta;
        }
        break;
      }
      case 'block-end': {
        const partial = ensure(chunk.index, chunk.block?.type ?? 'text');
        if (!partial.block && chunk.block) partial.block = chunk.block;
        break;
      }
      case 'finish': {
        if (chunk.reason) finish = chunk.reason;
        break;
      }
      default:
        break;
    }
  }

  const blocks = order.map((index) => {
    const partial = partials.get(index);
    if (partial.block) return partial.block;
    if (partial.blockType === 'tool-call') {
      return {
        type: 'tool-call',
        id: partial.toolCallId ?? `call-${index}`,
        name: partial.toolCallName ?? '',
        arguments: partial.toolCallArguments ?? '',
      };
    }
    return { type: partial.blockType, text: partial.text ?? '' };
  });

  return { finish, blocks };
}

export function createAbortSignal(parentSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Body action translation timed out after ${timeoutMs} ms`));
  }, timeoutMs);
  timer.unref?.();

  let cleanupParent = null;
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      const onParentAbort = () => controller.abort(parentSignal.reason);
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
      cleanupParent = () => parentSignal.removeEventListener('abort', onParentAbort);
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    dispose() {
      clearTimeout(timer);
      cleanupParent?.();
    },
  };
}

const RATE_LIMIT_ERROR_RE = /\b429\b|rate[_\s-]?limit|overloaded|too many requests/i;

function sleepAbortable(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export function createBodyActionTranslator({
  ctx = null,
  gateway,
  config = {},
  historyStore = null,
  historyPath = null,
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
    presetId,
    items,
    portionScale,
    foodScale,
    drinkScale,
    drinkId,
    explicitConstraints = {},
    nsfwSexualEnabled = false,
    nsfwLactationEnabled = false,
    nsfwCategories = null,
  }, exec) {
    const isIntake = type === 'eat' || type === 'drink';
    const hasExplicitPreset = presetId !== undefined;
    const hasExplicitItems = items !== undefined;
    const hasExplicitCatalog = hasExplicitPreset || hasExplicitItems;
    const hasConflictingNumericOverrides = Object.keys(explicitConstraints).some(
      (key) => key !== 'durationMin',
    );
    if (isIntake && (hasExplicitCatalog || (!hasConflictingNumericOverrides && isNonEmptyString(description)))) {
      if (hasExplicitCatalog && hasConflictingNumericOverrides) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Catalog preset calls cannot be combined with explicit volumeMl/energyKcal/carbohydrateG/fatG/mealKind overrides',
        };
      }
      const catalogMatch = resolveCatalogIntake({
        type,
        presetId,
        ...(hasExplicitItems ? { items } : {}),
        description,
        portionScale,
        foodScale,
        drinkScale,
        ...(drinkId !== undefined ? { drinkId } : {}),
        durationMin: explicitConstraints.durationMin,
      });
      if (catalogMatch.status === 'hit') {
        return {
          ok: true,
          source: 'catalog',
          actions: catalogMatch.actions,
          catalog: {
            catalogVersion: catalogMatch.catalogVersion,
            presetId: catalogMatch.presetId,
            portionScale: catalogMatch.portionScale,
          },
        };
      }
      if (catalogMatch.status === 'error') {
        return {
          ok: false,
          statusCode: catalogMatch.statusCode ?? 400,
          error: catalogMatch.error,
        };
      }
      if (hasExplicitCatalog) {
        return {
          ok: false,
          statusCode: catalogMatch.statusCode ?? 404,
          error: catalogMatch.error ?? `Unknown food/meal preset "${String(presetId ?? '')}"`,
        };
      }
    }

    const llm = tryGetService(ctx, 'llm');
    if (!llm || typeof llm.stream !== 'function') {
      return {
        ok: false,
        statusCode: 503,
        error: 'Body action translator requires ctx.llm service; refusing to fabricate numeric values',
      };
    }
    const route = resolveLlmRoute(ctx, exec, config);
    if (!route) {
      return {
        ok: false,
        statusCode: 503,
        error: 'No LLM provider/model route available for body action translation',
      };
    }

    // 分类来源：已装载模块聚合的 nsfwActionCategories（经 Gateway 暴露）；
    // 宿主拿不到元数据时回退调用方传入或静态导出。与静态导出的一致性由
    // assertNsfwCategoriesAligned 校验（测试与宿主侧使用，模块声明为准），
    // 不在此处硬失败：模块卸载或 DLC 追加动作都不应让翻译官拒绝服务。
    const categories = gateway?.getNsfwActionCategories?.() ?? (nsfwCategories ?? null);

    const { similar, recent } = await store.getReferences(type, description, {
      maxSimilar: config?.maxSimilarReferences ?? DEFAULT_SIMILAR_REFERENCE_LIMIT,
      maxRecent: config?.maxRecentReferences ?? DEFAULT_RECENT_REFERENCE_LIMIT,
    });

    const allowedBySwitch = TRANSLATABLE_ACTION_TYPES.filter(
      (t) => !nsfwCategoryBlocks(t, {
        nsfwSexual: nsfwSexualEnabled,
        nsfwLactation: nsfwLactationEnabled,
        nsfwCategories: categories,
      }),
    );
    // 翻译官 schema 与 body_act 枚举同源：模块未装载的动作（含开关开但 DLC 缺席的
    // sex、非泌乳身体的 express_milk/breastfeed）不进枚举，否则翻译产物注定入队失败。
    // Gateway 未暴露 getCapabilities（单元测试 mock 等）时回退纯开关口径。
    let capabilityTypes = null;
    if (typeof gateway?.getCapabilities === 'function') {
      try {
        const caps = gateway.getCapabilities();
        if (caps && typeof caps === 'object') {
          capabilityTypes = Object.keys(caps)
            .filter((t) => t && Array.isArray(caps[t]) && caps[t].length > 0);
        }
      } catch {
        capabilityTypes = null;
      }
    }
    const allowedQuantitativeTypes = capabilityTypes !== null
      ? allowedBySwitch.filter((t) => capabilityTypes.includes(t))
      : allowedBySwitch;
    const system = buildTranslatorSystemPrompt({
      nsfwSexualEnabled,
      nsfwLactationEnabled,
      allowedQuantitativeTypes,
    });
    const tools = [buildTranslatorToolSchema(allowedQuantitativeTypes)];
    const deadline = createAbortSignal(exec?.signal, timeoutMs);

    try {
      const reasoningEffort = await resolveOptionalReasoningEffort(llm, route, config, deadline.signal);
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

        const userText = buildTranslatorUserPrompt({
          type,
          description,
          explicitConstraints,
          similar,
          recent,
          retryError: attempt > 1 ? lastError : null,
        });

        const options = {
          provider: route.provider,
          model: route.model,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          system,
          messages: [{
            id: randomUUID(),
            role: 'user',
            content: [{ type: 'text', text: userText }],
            source: { kind: 'plugin', plugin: 'dsh-body' },
          }],
          tools,
          temperature: typeof config?.temperature === 'number' ? config.temperature : 0.1,
          maxTokens: Number.isInteger(config?.maxTokens) && config.maxTokens > 0 ? config.maxTokens : 512,
          signal: deadline.signal,
        };

        let collected;
        try {
          collected = await collectStreamBlocks(llm.stream(options), deadline.signal);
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
          lastError = error?.message || String(error);
          if (attempt < maxAttempts) {
            if (RATE_LIMIT_ERROR_RE.test(lastError)) {
              await sleepAbortable(1500 * attempt, deadline.signal);
              if (deadline.signal.aborted) {
                return {
                  ok: false,
                  statusCode: deadline.wasTimedOut() ? 504 : 499,
                  error: deadline.wasTimedOut()
                    ? `Body action translation timed out after ${timeoutMs} ms`
                    : 'Body action translation was aborted',
                };
              }
            }
            continue;
          }
          return {
            ok: false,
            statusCode: RATE_LIMIT_ERROR_RE.test(lastError) ? 429 : 502,
            error: `Body action translation failed: ${lastError}`,
          };
        }

        const parsed = parseTranslatedResult(collected, type, {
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
        if (attempt < maxAttempts && parsed.terminalKind === 'error' && RATE_LIMIT_ERROR_RE.test(String(lastError))) {
          await sleepAbortable(1500 * attempt, deadline.signal);
          if (deadline.signal.aborted) {
            return {
              ok: false,
              statusCode: deadline.wasTimedOut() ? 504 : 499,
              error: deadline.wasTimedOut()
                ? `Body action translation timed out after ${timeoutMs} ms`
                : 'Body action translation was aborted',
            };
          }
        }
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
