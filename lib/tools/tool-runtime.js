/*
 * DSH 会话工具运行时逻辑模块：
 * 负责会话归属裁决（T4 getSessionView 优先 + legacy 回退）、动作门禁与校验、
 * 幂等缓存与翻译历史写入、以及按 createBodyTools 实例隔离的运行时工厂。
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  describeIntakeFunction,
  invokeIntakeFunction,
  listIntakeFunctions,
  resolveCatalogIntake,
} from '../food-catalog.js';
import {
  describeEnvironmentOp,
  describeWardrobeOp,
  inspectBedAcState,
  listEnvironmentOps,
  listWardrobeOps,
  validateBedAcEnvironmentAction,
} from '../bed-ac.js';
import {
  cloneShowerState,
  summarizeSkinSurface,
  validateShowerWardrobeAction,
} from '../shower.js';
import { observeBodyTouch } from './body-touch-observation.js';
import { observeWardrobe } from '../wardrobe-observation.js';
import { containsRawIpFieldOrValue } from '../weather.js';
import {
  BASE_ACTION_TYPES,
  NSFW_ACTION_TYPES,
  NSFW_LACTATION_ACTION_TYPES,
  NSFW_SEXUAL_ACTION_TYPES,
  TRANSLATABLE_ACTION_TYPES,
  createBodyActionTranslator,
  extractExplicitOverrides,
  hasCompleteDirectFields,
  stripTranslatorInputFields,
  validateOptionalNumericOverrides,
  validateStructuredAction,
} from '../../action-translator.js';
import { isPlainRecord, sanitizeFocusLabel } from './feelings-evaluate.js';
import {
  buildBodyFeelingsSummary,
  formatBodyFeelingsContext,
  isWardrobeQuery,
  redactUnownedFocus,
} from './feelings-summary.js';

function isNsfwEnabled(gateway) {
  return Boolean(gateway?.getNsfw?.() ?? gateway?.getNsfwSexual?.() ?? gateway?.getNsfwLactation?.());
}

function isNsfwSexualEnabled(gateway) {
  if (typeof gateway?.getNsfwSexual === 'function') return Boolean(gateway.getNsfwSexual());
  return isNsfwEnabled(gateway);
}

function isNsfwLactationEnabled(gateway) {
  if (typeof gateway?.getNsfwLactation === 'function') return Boolean(gateway.getNsfwLactation());
  return isNsfwEnabled(gateway);
}

function getGatewayHealthSafe(gateway) {
  if (typeof gateway?.getHealth !== 'function') return null;
  try {
    return gateway.getHealth();
  } catch {
    return null;
  }
}

function resolveExecSessionId(exec) {
  const candidate = exec?.agent?.session?.id
    ?? exec?.agent?.id
    ?? exec?.session?.id
    ?? exec?.sessionId;
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : null;
}

function resolveBindTargetSessionId(args, exec) {
  const execSessionId = resolveExecSessionId(exec);
  const argSessionId = typeof args?.sessionId === 'string' && args.sessionId.trim() !== ''
    ? args.sessionId.trim()
    : null;
  if (execSessionId !== null) {
    if (argSessionId !== null && argSessionId !== execSessionId) {
      return { sessionId: null, mismatch: true };
    }
    return { sessionId: execSessionId, mismatch: false };
  }
  return { sessionId: argSessionId, mismatch: false };
}

export function buildActionPayload(args, { sessionId, callId }) {
  const digest = createHash('sha256').update(`${sessionId}\0${callId}`).digest('hex');
  return { ...args, id: `body-${digest.slice(0, 32)}`, sessionId };
}

// 枚举与提示的权威来源是 getCapabilities()（Gateway 已按 NSFW 开关与模块装载过滤）：
// 未装载模块的动作不广告。Gateway 未就绪或宿主侧 mock 拿不到 capabilities 时，
// 才回退静态拼装（BASE + 开关拼 NSFW），保证旧 mock 与启动期 schema 可用。
function getCapabilitiesTypes(gateway) {
  if (typeof gateway?.getCapabilities !== 'function') return null;
  let capabilities;
  try {
    capabilities = gateway.getCapabilities();
  } catch {
    return null;
  }
  if (!capabilities || typeof capabilities !== 'object') return null;
  const types = Object.keys(capabilities)
    .filter((type) => type && Array.isArray(capabilities[type]) && capabilities[type].length > 0);
  return types.length > 0 ? types : [];
}

function getExtraActionTypes(gateway) {
  const types = getCapabilitiesTypes(gateway) ?? [];
  return types
    .filter((type) => !BASE_ACTION_TYPES.includes(type) && !NSFW_ACTION_TYPES.includes(type))
    .sort();
}

export function getAllowedActionTypes(gateway) {
  const capabilityTypes = getCapabilitiesTypes(gateway);
  if (capabilityTypes !== null) {
    const base = BASE_ACTION_TYPES.filter((type) => capabilityTypes.includes(type));
    const rest = capabilityTypes.filter((type) => !BASE_ACTION_TYPES.includes(type)).sort();
    return [...base, ...rest];
  }
  const nsfwSexual = isNsfwSexualEnabled(gateway);
  const nsfwLactation = isNsfwLactationEnabled(gateway);
  return [
    ...BASE_ACTION_TYPES,
    ...((nsfwSexual ? NSFW_SEXUAL_ACTION_TYPES : [])),
    ...((nsfwLactation ? NSFW_LACTATION_ACTION_TYPES : [])),
  ];
}

// 提示语里「可翻译 / 时长 / 强度适用哪些动作」跟枚举同源：capabilities 在场时
// 以装载为准（裸仓不提 sex，非泌乳身体不提 express_milk），拿不到时回退开关口径。
export function getHintFlags(gateway) {
  const capabilityTypes = getCapabilitiesTypes(gateway);
  if (capabilityTypes !== null) {
    return {
      sexual: NSFW_SEXUAL_ACTION_TYPES.some((type) => capabilityTypes.includes(type)),
      lactation: NSFW_LACTATION_ACTION_TYPES.some((type) => capabilityTypes.includes(type)),
    };
  }
  return {
    sexual: isNsfwSexualEnabled(gateway),
    lactation: isNsfwLactationEnabled(gateway),
  };
}

function validateAction(args, extraActionTypes = [], { nsfwSexual = false, nsfwLactation = false } = {}) {
  if (args?.type === 'set_environment' && containsRawIpFieldOrValue(args)) {
    return 'set_environment must not include raw IP fields or IP addresses';
  }
  const bedAcInvalid = validateBedAcEnvironmentAction(args);
  if (bedAcInvalid !== null) return bedAcInvalid;
  const showerInvalid = validateShowerWardrobeAction(args);
  if (showerInvalid !== null) return showerInvalid;
  return validateStructuredAction(args, extraActionTypes, { nsfwSexual, nsfwLactation });
}

export function readRetiredPartIds(target) {
  if (typeof target?.getRetiredParts !== 'function') return null;
  const retired = target.getRetiredParts();
  return isPlainRecord(retired) ? new Set(Object.keys(retired)) : null;
}

export function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

// 会话视图优先：real gateway 的 getSessionView 把 active/dormant/fatal/绑定归属折叠成
// 与注入、唤醒完全同源的一份裁决；legacy fake 没有该方法时回退逐字段读取旧式口径，
// 两者语义对齐但视图优先——同一裁决只有一处事实来源，避免双通道漂移。
export function sessionViewOf(target, sessionId) {
  if (typeof target?.getSessionView !== 'function') return null;
  try {
    return target.getSessionView(sessionId) ?? null;
  } catch {
    return null;
  }
}

export function currentBindStatus(gateway, sessionId = null) {
  const health = getGatewayHealthSafe(gateway);
  const boundSessionId = health?.boundSessionId ?? gateway?.getBoundSessionId?.() ?? null;
  const view = sessionViewOf(gateway, sessionId);
  if (view) {
    return {
      // 视图刻意不暴露原始 boundSessionId：归属折叠为 bound/boundToOther，
      // 「有主与否」取两者并集（空 sessionId 时两者皆 false，bound 失真为 false，
      // 但所有调用点都带 sessionId，与视图本身的适用域一致）。
      bound: Boolean(view.bound || view.boundToOther),
      dormant: Boolean(view.dormant),
      active: view.active !== false,
      nsfw: Boolean(view.nsfw),
      nsfwSexual: Boolean(view.nsfwSexual),
      nsfwLactation: Boolean(view.nsfwLactation),
      boundSessionId,
    };
  }
  const dormant = Boolean(gateway?.isDormant?.() ?? health?.dormant ?? false);
  const active = health?.active !== false;
  const nsfwSexual = isNsfwSexualEnabled(gateway);
  const nsfwLactation = isNsfwLactationEnabled(gateway);
  const nsfw = Boolean(gateway?.getNsfw?.() ?? health?.nsfw ?? (nsfwSexual || nsfwLactation));
  return {
    bound: typeof boundSessionId === 'string' && boundSessionId !== '',
    dormant,
    active,
    nsfw,
    nsfwSexual,
    nsfwLactation,
    boundSessionId,
  };
}

function buildGateErrorResponse(gateway, sessionId = null) {
  const status = currentBindStatus(gateway, sessionId);
  if (!status.active) {
    return {
      ok: false,
      statusCode: 409,
      receipt: { error: 'Body Gateway is paused', active: false },
    };
  }
  if (status.bound && status.boundSessionId !== sessionId) {
    return {
      ok: false,
      statusCode: 403,
      receipt: {
        error: 'Body Gateway is bound to another session',
        boundToAnotherSession: true,
      },
    };
  }
  if (status.dormant) {
    return {
      ok: false,
      statusCode: 409,
      receipt: {
        error: 'Body Gateway is dormant because no session is bound',
        dormant: true,
        boundSessionId: null,
      },
    };
  }
  return null;
}

function actionIdsFromReceipt(receipt) {
  const receipts = Array.isArray(receipt?.receipts) ? receipt.receipts : [receipt];
  return receipts
    .map((item) => (typeof item?.id === 'string' && item.id !== '' ? item.id : null))
    .filter((id) => id !== null);
}

function historyFailureCode(error) {
  const code = error?.code ?? error?.name;
  return typeof code === 'string' && code !== '' ? code : 'UNKNOWN';
}

async function recordHistoryQuietly(translator, entry, actionIds) {
  if (typeof translator?.recordHistory !== 'function') return;
  try {
    await translator.recordHistory(entry);
  } catch (error) {
    console.error(
      `[dsh-body] post-submit translation history write failed (auxiliary) actionIds=${actionIds.join(',')} code=${historyFailureCode(error)}`,
    );
  }
}

function digestTranslatorCallInput(type, description, explicitConstraints, catalogRequest = null) {
  const payload = catalogRequest
    ? { type, description: description.trim(), explicitConstraints, catalogRequest }
    : { type, description: description.trim(), explicitConstraints };
  return createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
}

function rememberCallCache(cache, key, value, maxSize = 200) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function resolveScopedGateway(gateway, sessionId) {
  if (typeof gateway?.gatewayForSession === 'function') {
    return gateway.gatewayForSession(sessionId);
  }
  return gateway;
}

function buildBindResponse({
  ok,
  bound,
  dormant,
  active,
  nsfw,
  nsfwSexual,
  nsfwLactation,
  boundSessionId,
  error,
  feeling,
}) {
  const response = {
    ok: Boolean(ok),
    bound: Boolean(bound),
    dormant: Boolean(dormant),
    active: Boolean(active),
    nsfw: Boolean(nsfw),
    nsfwSexual: Boolean(nsfwSexual),
    nsfwLactation: Boolean(nsfwLactation),
    boundSessionId: typeof boundSessionId === 'string' && boundSessionId !== '' ? boundSessionId : null,
  };
  if (typeof error === 'string' && error !== '') response.error = error;
  if (typeof feeling === 'string' && feeling !== '') response.feeling = feeling;
  return response;
}

export function createToolRuntime(gateway, options = {}) {
  // 每个 createBodyTools 实例独立持有翻译器与幂等缓存，严禁提升为模块级全局。
  const translatorsByGateway = new Map();
  const translatedCallCache = new Map();

  function getTranslator(targetGateway) {
    if (typeof options?.translator?.translate === 'function') {
      return options.translator;
    }
    if (!translatorsByGateway.has(targetGateway)) {
      translatorsByGateway.set(targetGateway, createBodyActionTranslator({
        ctx: options?.ctx ?? null,
        gateway: targetGateway,
        config: isPlainRecord(options?.translatorConfig)
          ? options.translatorConfig
          : (isPlainRecord(options?.translator) ? options.translator : {}),
        historyPath: options?.historyPath ?? null,
      }));
    }
    return translatorsByGateway.get(targetGateway);
  }

  async function executeBodyAct(args = {}, exec) {
    const input = isPlainRecord(args) ? args : {};
    const sessionId = resolveExecSessionId(exec);
    if (sessionId === null) {
      return { ok: false, statusCode: 400, receipt: { error: 'body_act requires an agent session id' } };
    }
    const target = resolveScopedGateway(gateway, sessionId);
    if (!target) {
      const hasMappedTarget = typeof gateway?.resolveId === 'function' ? Boolean(gateway.resolveId(sessionId)) : true;
      return hasMappedTarget
        ? { ok: false, statusCode: 503, receipt: { error: 'Target body gateway is unavailable' } }
        : { ok: false, statusCode: 403, receipt: { error: 'No body is mapped to this session' } };
    }
    const gateError = buildGateErrorResponse(target, sessionId);
    if (gateError) return gateError;
    const nsfwSexualEnabled = isNsfwSexualEnabled(target);
    const nsfwLactationEnabled = isNsfwLactationEnabled(target);
    const extraActionTypes = getExtraActionTypes(target);
    if (NSFW_SEXUAL_ACTION_TYPES.includes(input.type) && !nsfwSexualEnabled) {
      return {
        ok: false,
        statusCode: 400,
        receipt: { error: 'NSFW actions are disabled for this body (nsfwSexual is false)' },
      };
    }
    if (NSFW_LACTATION_ACTION_TYPES.includes(input.type) && !nsfwLactationEnabled) {
      return {
        ok: false,
        statusCode: 400,
        receipt: { error: 'NSFW actions are disabled for this body (nsfwLactation is false)' },
      };
    }

    const explicitCallId = typeof exec?.callId === 'string' && exec.callId !== '' ? exec.callId : null;
    const callId = explicitCallId ?? randomUUID();
    const rawDescription = typeof input.description === 'string' ? input.description.trim() : '';
    const isTranslatable = TRANSLATABLE_ACTION_TYPES.includes(input.type);
    const isIntakeType = input.type === 'eat' || input.type === 'drink';
    const explicitPresetRaw = input.presetId ?? input.mealId ?? input.foodId;
    const hasExplicitPreset = explicitPresetRaw !== undefined;
    const hasExplicitItems = input.items !== undefined;
    const hasExplicitCatalog = hasExplicitPreset || hasExplicitItems;
    const hasDrinkId = Object.hasOwn(input, 'drinkId') && input.drinkId !== undefined;
    const hasCatalogModifier = input.portionScale !== undefined
      || input.foodScale !== undefined
      || input.drinkScale !== undefined
      || hasDrinkId;

    if ((hasExplicitCatalog || hasCatalogModifier) && !isIntakeType) {
      return {
        ok: false,
        statusCode: 400,
        receipt: { error: 'presetId, items, portionScale, and drinkId are only supported for eat or drink actions' },
      };
    }
    if (hasCatalogModifier && !hasExplicitCatalog && rawDescription === '') {
      return {
        ok: false,
        statusCode: 400,
        receipt: { error: 'portionScale and drinkId require presetId, items, or a matching catalog description' },
      };
    }

    if ((isIntakeType && hasExplicitCatalog) || (isTranslatable && rawDescription !== '' && !hasCompleteDirectFields(input))) {
      const overrideInvalid = validateOptionalNumericOverrides(input);
      if (overrideInvalid !== null) {
        return { ok: false, statusCode: 400, receipt: { error: overrideInvalid } };
      }

      const explicitConstraints = extractExplicitOverrides(input);
      const catalogRequest = (hasExplicitCatalog || hasCatalogModifier)
        ? {
          ...(hasExplicitPreset ? { presetId: explicitPresetRaw } : {}),
          ...(hasExplicitItems ? { items: input.items } : {}),
          ...(input.portionScale !== undefined ? { portionScale: input.portionScale } : {}),
          ...(input.foodScale !== undefined ? { foodScale: input.foodScale } : {}),
          ...(input.drinkScale !== undefined ? { drinkScale: input.drinkScale } : {}),
          ...(hasDrinkId ? { drinkId: input.drinkId } : {}),
        }
        : null;
      const cacheKey = explicitCallId ? `${sessionId}\0${explicitCallId}` : null;
      const requestDigest = digestTranslatorCallInput(
        input.type,
        rawDescription,
        explicitConstraints,
        catalogRequest,
      );
      const cached = cacheKey ? translatedCallCache.get(cacheKey) : null;
      const primaryId = buildActionPayload({}, { sessionId, callId }).id;
      const previous = target.getTranslatedAction?.(primaryId, requestDigest);
      if (previous) {
        const tasteFeedback = cached?.requestDigest === requestDigest ? cached.tasteFeedback : undefined;
        return {
          ok: previous.statusCode === 200,
          statusCode: previous.statusCode,
          receipt: previous.body,
          ...(previous.statusCode === 200 && tasteFeedback ? { tasteFeedback } : {}),
        };
      }
      if (cached && typeof target.getTranslatedAction !== 'function') {
        if (cached.requestDigest !== requestDigest) {
          const existingReceipt = target?.getReceipt?.(cached.primaryId) ?? cached.primaryReceipt;
          return {
            ok: false,
            statusCode: 409,
            receipt: { error: 'Action id already used with a different payload', existing: existingReceipt },
          };
        }
        const replayResults = cached.payloads.map((payload) => target.submitAction(payload));
        const replayFailed = replayResults.find((res) => res.statusCode < 200 || res.statusCode >= 300);
        if (replayFailed) {
          return { ok: false, statusCode: replayFailed.statusCode, receipt: replayFailed.body };
        }
        const replayReceipt = replayResults.length === 1
          ? replayResults[0].body
          : { ...replayResults[0].body, receipts: replayResults.map((res) => res.body) };
        return {
          ok: true,
          statusCode: replayResults[0].statusCode,
          receipt: replayReceipt,
          ...(cached.tasteFeedback ? { tasteFeedback: cached.tasteFeedback } : {}),
        };
      }

      let translation = null;
      let bodyTranslator = null;
      const hasConflictingNumericOverrides = Object.keys(explicitConstraints).some(
        (key) => key !== 'durationMin',
      );
      if (isIntakeType && (hasExplicitCatalog || (!hasConflictingNumericOverrides && rawDescription !== ''))) {
        if (hasExplicitCatalog && hasConflictingNumericOverrides) {
          return {
            ok: false,
            statusCode: 400,
            receipt: {
              error: 'Catalog preset calls cannot be combined with explicit volumeMl/energyKcal/carbohydrateG/fatG/mealKind overrides',
            },
          };
        }
        const catalogMatch = resolveCatalogIntake({
          type: input.type,
          ...(hasExplicitPreset ? { presetId: explicitPresetRaw } : {}),
          ...(hasExplicitItems ? { items: input.items } : {}),
          ...(rawDescription !== '' ? { description: rawDescription } : {}),
          portionScale: input.portionScale,
          foodScale: input.foodScale,
          drinkScale: input.drinkScale,
          ...(hasDrinkId ? { drinkId: input.drinkId } : {}),
          durationMin: explicitConstraints.durationMin,
        });
        if (catalogMatch.status === 'hit') {
          translation = { ok: true, source: 'catalog', actions: catalogMatch.actions };
        } else if (catalogMatch.status === 'error') {
          return {
            ok: false,
            statusCode: catalogMatch.statusCode ?? 400,
            receipt: { error: catalogMatch.error },
          };
        } else if (hasExplicitCatalog) {
          return {
            ok: false,
            statusCode: catalogMatch.statusCode ?? 404,
            receipt: { error: catalogMatch.error ?? `Unknown food/meal preset "${String(explicitPresetRaw ?? '')}"` },
          };
        } else if (hasCatalogModifier) {
          return {
            ok: false,
            statusCode: 400,
            receipt: { error: 'portionScale and drinkId modifiers require a known food/meal catalog preset' },
          };
        }
      }

      if (!translation) {
        bodyTranslator = getTranslator(target);
        translation = await bodyTranslator.translate({
          type: input.type,
          description: rawDescription,
          explicitConstraints,
          nsfwSexualEnabled,
          nsfwLactationEnabled,
        }, exec);
      }
      if (!translation.ok) {
        return {
          ok: false,
          statusCode: translation.statusCode ?? 502,
          receipt: { error: translation.error },
        };
      }

      const payloads = translation.actions.map((action, index) => buildActionPayload(
        action,
        { sessionId, callId: index === 0 ? callId : `${callId}#${index}` },
      ));
      let response;
      let accepted;
      if (typeof target.submitTranslatedActions === 'function') {
        response = target.submitTranslatedActions(payloads, requestDigest);
        if (response.statusCode !== 200 && response.statusCode !== 202) {
          return { ok: false, statusCode: response.statusCode, receipt: response.body };
        }
        accepted = response.statusCode === 202;
      } else {
        const submitResults = [];
        for (const payload of payloads) {
          const submitted = target.submitAction(payload);
          if (submitted.statusCode < 200 || submitted.statusCode >= 300) {
            if (cacheKey && submitResults.length > 0) {
              rememberCallCache(translatedCallCache, cacheKey, {
                requestDigest, payloads, primaryId, primaryReceipt: submitResults[0].body,
              });
            }
            return { ok: false, statusCode: submitted.statusCode, receipt: submitted.body };
          }
          submitResults.push(submitted);
        }
        const first = submitResults[0];
        response = submitResults.length === 1
          ? first
          : { statusCode: first.statusCode, body: { ...first.body, receipts: submitResults.map(({ body }) => body) } };
        accepted = submitResults.some(({ statusCode }) => statusCode === 202);
      }

      const tasteFeedback = accepted || typeof target.getTranslatedAction !== 'function'
        ? translation.tasteFeedback
        : (cacheKey ? translatedCallCache.get(cacheKey)?.tasteFeedback : undefined);
      if (cacheKey && (accepted || typeof target.getTranslatedAction !== 'function')) {
        rememberCallCache(translatedCallCache, cacheKey, {
          requestDigest,
          payloads,
          primaryId,
          primaryReceipt: response.body,
          tasteFeedback,
        });
      }

      if (accepted && translation.source !== 'catalog') {
        let simulatedSeconds;
        try {
          simulatedSeconds = target.getState?.()?.simulatedSeconds;
        } catch {
          simulatedSeconds = undefined;
        }
        await recordHistoryQuietly(bodyTranslator, {
          type: input.type,
          description: rawDescription,
          actions: translation.actions,
          ...(typeof simulatedSeconds === 'number' && Number.isFinite(simulatedSeconds) ? { simulatedSeconds } : {}),
          wallTimeMs: Date.now(),
        }, actionIdsFromReceipt(response.body));
      }

      return {
        ok: true,
        statusCode: response.statusCode,
        receipt: response.body,
        ...(tasteFeedback ? { tasteFeedback } : {}),
      };
    }

    if (isWardrobeQuery(input.type, input.op)
      || (input.type === 'set_environment' && (input.op === 'describe' || input.op === 'inspect'))) {
      if (!extraActionTypes.includes(input.type)) {
        return { ok: false, statusCode: 400, receipt: { error: `Action type "${input.type}" is not enabled on this body` } };
      }
      if (input.op === 'describe') {
        if (typeof input.name === 'string' && input.name.trim() !== '') {
          const desc = input.type === 'set_environment'
            ? describeEnvironmentOp(input.name)
            : describeWardrobeOp(input.name);
          return desc.ok
            ? { ok: true, statusCode: desc.statusCode, receipt: desc.receipt }
            : {
              ok: false,
              statusCode: desc.statusCode,
              receipt: {
                error: desc.error,
                ...(desc.unknownOp ? { unknownOp: desc.unknownOp } : {}),
                ...(desc.availableOps ? { availableOps: desc.availableOps } : {}),
              },
            };
        }
        const listed = input.type === 'set_environment'
          ? listEnvironmentOps(input.query)
          : listWardrobeOps(input.query);
        return { ok: true, statusCode: 200, receipt: listed };
      }

      const currentParts = target.getState?.()?.parts ?? {};
      if (input.type === 'set_environment') {
        return { ok: true, statusCode: 200, receipt: inspectBedAcState(currentParts.climate) };
      }
      if (input.type === 'wardrobe' && input.op === 'self_touch') {
        try {
          return { ok: true, statusCode: 200, receipt: observeBodyTouch(currentParts, input) };
        } catch (error) {
          return { ok: false, statusCode: 400, receipt: { error: error.message } };
        }
      }
      const clothing = currentParts.clothing ?? {};
      try {
        const receipt = observeWardrobe(clothing, input);
        if (input.op === 'inspect') {
          const { active, elapsedMin } = cloneShowerState(clothing.shower);
          const { qualitativeWet } = summarizeSkinSurface(clothing.skinSurface, clothing.shower);
          return { ok: true, statusCode: 200, receipt: { ...receipt, shower: { active, elapsedMin }, skinSurface: { qualitativeWet } } };
        }
        return { ok: true, statusCode: 200, receipt };
      } catch (error) {
        return { ok: false, statusCode: 400, receipt: { error: error.message } };
      }
    }

    const invalid = validateAction(input, extraActionTypes, {
      nsfwSexual: nsfwSexualEnabled,
      nsfwLactation: nsfwLactationEnabled,
    });
    if (invalid !== null) {
      return { ok: false, statusCode: 400, receipt: { error: invalid } };
    }
    const directInput = stripTranslatorInputFields(input);
    const payload = buildActionPayload(directInput, { sessionId, callId });
    const { statusCode, body } = target.submitAction(payload);
    const receipt = body;

    if (statusCode === 202 && isTranslatable && rawDescription !== '') {
      let simulatedSeconds;
      try {
        simulatedSeconds = target.getState?.()?.simulatedSeconds;
      } catch {
        simulatedSeconds = undefined;
      }
      const recordedAction = { type: directInput.type, ...extractExplicitOverrides(directInput) };
      await recordHistoryQuietly(getTranslator(target), {
        type: directInput.type,
        description: rawDescription,
        actions: [recordedAction],
        ...(typeof simulatedSeconds === 'number' && Number.isFinite(simulatedSeconds) ? { simulatedSeconds } : {}),
        wallTimeMs: Date.now(),
      }, actionIdsFromReceipt(receipt));
    }

    return {
      ok: statusCode >= 200 && statusCode < 300,
      statusCode,
      receipt,
    };
  }

  async function executeBodyState(args = {}, exec) {
    const input = isPlainRecord(args) ? args : {};
    const sessionId = resolveExecSessionId(exec);
    const rawFocus = input.focus ?? input.part;
    if (sessionId === null) {
      return {
        status: 'dormant',
        focus: redactUnownedFocus(rawFocus),
        feelings: [],
        summary: '当前会话缺少有效会话标识，无法感知身体状态。',
      };
    }
    const target = resolveScopedGateway(gateway, sessionId);
    if (!target) {
      const hasMappedTarget = typeof gateway?.resolveId === 'function' ? Boolean(gateway.resolveId(sessionId)) : true;
      return hasMappedTarget
        ? {
          status: 'paused',
          focus: sanitizeFocusLabel(rawFocus),
          feelings: null,
          summary: '当前身体网关暂不可用。',
        }
        : {
          status: 'dormant',
          focus: redactUnownedFocus(rawFocus),
          feelings: [],
          summary: '当前会话未绑定身体，无法感知身体状态。',
        };
    }
    const view = sessionViewOf(target, sessionId);
    const fatal = view ? Boolean(view.fatal) : Boolean(getGatewayHealthSafe(target)?.fatal);
    if (fatal) {
      return {
        status: 'paused',
        focus: sanitizeFocusLabel(rawFocus),
        feelings: [],
        summary: '身体因内部脚本异常已停机，当前无法读取实时体感。',
      };
    }
    const bindStatus = currentBindStatus(target, sessionId);
    const boundToOther = view ? Boolean(view.boundToOther) : (bindStatus.bound && bindStatus.boundSessionId !== sessionId);
    if (boundToOther) {
      return {
        status: 'dormant',
        focus: redactUnownedFocus(rawFocus),
        feelings: [],
        summary: '当前会话未绑定身体，无法感知身体状态。',
      };
    }
    const active = bindStatus.active;
    const dormant = bindStatus.dormant;
    const nsfw = bindStatus.nsfw;
    const snapshot = dormant || !active ? null : target.getState();
    return buildBodyFeelingsSummary(snapshot, {
      focus: input.focus,
      part: input.part,
      nsfw,
      nsfwSexual: bindStatus.nsfwSexual,
      nsfwLactation: bindStatus.nsfwLactation,
      dormant,
      active,
      retiredPartIds: readRetiredPartIds(target),
    });
  }

  async function executeBodyBind(args = {}, exec) {
    const input = isPlainRecord(args) ? args : {};
    const action = input.action ?? 'bind';
    const { sessionId, mismatch } = resolveBindTargetSessionId(input, exec);
    if (mismatch) {
      return buildBindResponse({
        ok: false,
        bound: false,
        dormant: true,
        active: true,
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
        boundSessionId: null,
        error: 'Cannot operate on another session',
      });
    }
    if (sessionId === null) {
      return buildBindResponse({
        ok: false,
        bound: false,
        dormant: true,
        active: true,
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
        boundSessionId: null,
        error: 'body_bind requires a nonempty sessionId',
      });
    }
    const target = resolveScopedGateway(gateway, sessionId);
    if (!target) {
      const hasMappedTarget = typeof gateway?.resolveId === 'function' ? Boolean(gateway.resolveId(sessionId)) : true;
      return buildBindResponse({
        ok: false,
        bound: false,
        dormant: true,
        active: false,
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
        boundSessionId: null,
        error: hasMappedTarget ? 'Target body gateway is unavailable' : 'No body is mapped to this session',
      });
    }
    const status = currentBindStatus(target, sessionId);

    if (status.bound && status.boundSessionId !== sessionId) {
      return buildBindResponse({
        ok: false,
        bound: false,
        dormant: true,
        active: status.active,
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
        boundSessionId: null,
        error: action === 'unbind'
          ? 'Cannot unbind a body bound to another session'
          : (action === 'bind' ? 'Body is already bound to another session' : 'Body is bound to another session'),
      });
    }

    if (action === 'status') {
      return buildBindResponse({ ok: true, ...status });
    }

    if (action === 'unbind') {
      if (typeof target?.unbindSession !== 'function') {
        return buildBindResponse({ ok: false, ...status, error: 'Binding is not supported by this Gateway' });
      }
      try {
        const updated = await target.unbindSession(sessionId);
        const boundSessionId = updated?.boundSessionId ?? null;
        const nsfwSexual = Boolean(updated?.nsfwSexual ?? isNsfwSexualEnabled(target));
        const nsfwLactation = Boolean(updated?.nsfwLactation ?? isNsfwLactationEnabled(target));
        const nsfw = Boolean(updated?.nsfw ?? (nsfwSexual || nsfwLactation));
        return buildBindResponse({
          ok: true,
          bound: typeof boundSessionId === 'string' && boundSessionId !== '',
          dormant: Boolean(updated?.dormant ?? target?.isDormant?.() ?? true),
          active: updated?.active !== false,
          nsfw,
          nsfwSexual,
          nsfwLactation,
          boundSessionId,
        });
      } catch (error) {
        const latest = currentBindStatus(target, sessionId);
        if (latest.bound && latest.boundSessionId !== sessionId) {
          return buildBindResponse({
            ok: false,
            bound: false,
            dormant: true,
            active: latest.active,
            nsfw: false,
            nsfwSexual: false,
            nsfwLactation: false,
            boundSessionId: null,
            error: 'Cannot unbind a body bound to another session',
          });
        }
        return buildBindResponse({
          ok: false,
          ...latest,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (action === 'bind') {
      if (typeof target?.bindSession !== 'function') {
        return buildBindResponse({ ok: false, ...status, error: 'Binding is not supported by this Gateway' });
      }
      if (!status.active) {
        return buildBindResponse({
          ok: false,
          ...status,
          error: 'Body Gateway is paused (active=false)',
        });
      }
      try {
        const updated = await target.bindSession(sessionId);
        const boundSessionId = updated?.boundSessionId ?? sessionId;
        const active = updated?.active !== false;
        const dormant = Boolean(updated?.dormant ?? target?.isDormant?.() ?? false);
        const nsfwSexual = Boolean(updated?.nsfwSexual ?? isNsfwSexualEnabled(target));
        const nsfwLactation = Boolean(updated?.nsfwLactation ?? isNsfwLactationEnabled(target));
        const nsfw = Boolean(updated?.nsfw ?? (nsfwSexual || nsfwLactation));
        let feeling;
        // fatal 停机后绑定仍可用于迁移/诊断，但不得再生成实时体感——与注入、唤醒同一口径。
        // 视图存在时 fatal 以视图为准（视图与 health 同源，但视图是宿主决策的唯一口径）。
        const bindView = sessionViewOf(target, sessionId);
        const fatal = bindView ? Boolean(bindView.fatal) : Boolean(getGatewayHealthSafe(target)?.fatal);
        if (active && !dormant && !fatal && typeof target?.getState === 'function') {
          try {
            const summary = formatBodyFeelingsContext(target.getState(), {
              nsfw,
              nsfwSexual,
              nsfwLactation,
              dormant,
              active,
            });
            if (summary) feeling = summary;
          } catch {
            feeling = undefined;
          }
        }
        return buildBindResponse({
          ok: true,
          bound: typeof boundSessionId === 'string' && boundSessionId !== '',
          dormant,
          active,
          nsfw,
          nsfwSexual,
          nsfwLactation,
          boundSessionId,
          feeling,
        });
      } catch (error) {
        const latest = currentBindStatus(target, sessionId);
        if (latest.bound && latest.boundSessionId !== sessionId) {
          return buildBindResponse({
            ok: false,
            bound: false,
            dormant: true,
            active: latest.active,
            nsfw: false,
            nsfwSexual: false,
            nsfwLactation: false,
            boundSessionId: null,
            error: 'Body is already bound to another session',
          });
        }
        return buildBindResponse({
          ok: false,
          ...latest,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return buildBindResponse({
      ok: false,
      ...status,
      error: "action must be 'bind', 'unbind', or 'status'",
    });
  }

  async function executeBodyIntake(args = {}) {
    const input = isPlainRecord(args) ? args : {};
    const explicitAction = input.action;
    const action = explicitAction ?? (typeof input.name === 'string' && input.name.trim() !== '' ? 'describe' : 'list');
    if (action === 'list') {
      return listIntakeFunctions({ query: input.query });
    }
    if (action === 'describe') {
      return describeIntakeFunction(input.name);
    }
    if (action === 'invoke') {
      return invokeIntakeFunction(input.name, input.input);
    }
    return {
      ok: false,
      statusCode: 400,
      error: "action must be 'list', 'describe', or 'invoke'",
    };
  }

  return {
    executeBodyAct,
    executeBodyState,
    executeBodyBind,
    executeBodyIntake,
  };
}
