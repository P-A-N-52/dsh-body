import { createHash } from 'node:crypto';
import { assertJsonValue, isPlainObject as isRecord } from '../json-safe.js';
import { collectActionPayloadContracts, validateActionPayload } from '../lib/module-features.js';
import { heartbeatSeconds } from './config.js';

const maxActionIdLength = 256;
const maxActionTypeLength = 64;
const maxPendingActions = 1000;
const validActionStatuses = new Set(['queued', 'applied', 'failed']);

export function digestAction(action) {
  return `sha256:${createHash('sha256').update(canonicalJson(action)).digest('hex')}`;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function setAction(actions, id, record) {
  Object.defineProperty(actions, id, {
    value: record,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export function makeActionRecord(action, effectiveAt, { status, receivedAtWallTimeMs, queuedAtSimulatedSeconds, payloadDigest = digestAction(action) }) {
  return {
    id: action.id,
    type: action.type,
    action,
    payloadDigest,
    status,
    effectiveAt,
    receivedAtWallTimeMs,
    queuedAtSimulatedSeconds,
    batchId: null,
    attempts: 0,
    lastError: null,
    appliedAtSimulatedSeconds: null,
    appliedAtWallTimeMs: null,
    failedReason: null,
  };
}

function buildPrunedActions(source, removeSet) {
  const actions = {};
  for (const id in source) {
    if (!Object.hasOwn(source, id) || removeSet.has(id)) continue;
    const record = source[id];
    if (id === '__proto__') setAction(actions, id, record);
    else actions[id] = record;
  }
  return actions;
}

export function pruneActionsWithMeta(current, nowMs, maxActionRecords, actionRetentionMs, cache = null) {
  const activeIds = current.activeBatch?.actionIds?.length ? current.activeBatch.actionIds : null;
  if (
    cache !== null
    && cache.actions === current.actions
    && cache.pendingActionIds === current.pendingActionIds
    && cache.activeIds === activeIds
    && cache.prunableCount <= maxActionRecords
    && (cache.minPrunableStamp === Number.POSITIVE_INFINITY || nowMs - cache.minPrunableStamp <= actionRetentionMs)
  ) {
    return { checkpoint: current, meta: cache };
  }

  let keep = null;
  if (current.pendingActionIds.length > 0 || activeIds !== null) {
    keep = new Set(current.pendingActionIds);
    if (activeIds !== null) {
      for (let i = 0; i < activeIds.length; i += 1) keep.add(activeIds[i]);
    }
  }

  let prunableCount = 0;
  let minPrunableStamp = Number.POSITIVE_INFINITY;
  let expiredIds = null;
  for (const id in current.actions) {
    if (!Object.hasOwn(current.actions, id)) continue;
    if (keep !== null && keep.has(id)) continue;
    prunableCount += 1;
    const record = current.actions[id];
    const rawStamp = record.appliedAtWallTimeMs ?? record.receivedAtWallTimeMs;
    if (rawStamp !== null && rawStamp !== undefined) {
      if (rawStamp < minPrunableStamp) minPrunableStamp = rawStamp;
      if (nowMs - rawStamp > actionRetentionMs) {
        if (expiredIds === null) expiredIds = new Set();
        expiredIds.add(id);
      }
    }
  }

  // 可裁剪记录数不超过上限时，不会触发 index >= maxActionRecords，无需 O(N log N) 排序。
  if (prunableCount <= maxActionRecords) {
    if (expiredIds === null) {
      return {
        checkpoint: current,
        meta: {
          actions: current.actions,
          pendingActionIds: current.pendingActionIds,
          activeIds,
          prunableCount,
          minPrunableStamp,
        },
      };
    }
    const actions = buildPrunedActions(current.actions, expiredIds);
    let nextMinStamp = Number.POSITIVE_INFINITY;
    for (const id in actions) {
      if (!Object.hasOwn(actions, id)) continue;
      if (keep !== null && keep.has(id)) continue;
      const rawStamp = actions[id].appliedAtWallTimeMs ?? actions[id].receivedAtWallTimeMs;
      if (rawStamp !== null && rawStamp !== undefined && rawStamp < nextMinStamp) {
        nextMinStamp = rawStamp;
      }
    }
    return {
      checkpoint: { ...current, actions },
      meta: {
        actions,
        pendingActionIds: current.pendingActionIds,
        activeIds,
        prunableCount: prunableCount - expiredIds.size,
        minPrunableStamp: nextMinStamp,
      },
    };
  }

  const candidates = [];
  for (const id in current.actions) {
    if (!Object.hasOwn(current.actions, id)) continue;
    if (keep !== null && keep.has(id)) continue;
    candidates.push([id, current.actions[id]]);
  }
  candidates.sort((left, right) => (
    (right[1].appliedAtWallTimeMs ?? right[1].receivedAtWallTimeMs ?? 0)
    - (left[1].appliedAtWallTimeMs ?? left[1].receivedAtWallTimeMs ?? 0)
  ));

  const remove = new Set();
  let remainingCount = 0;
  let remainingMinStamp = Number.POSITIVE_INFINITY;
  for (let index = 0; index < candidates.length; index += 1) {
    const [id, record] = candidates[index];
    const rawStamp = record.appliedAtWallTimeMs ?? record.receivedAtWallTimeMs;
    const stamp = rawStamp ?? nowMs;
    if (index >= maxActionRecords || nowMs - stamp > actionRetentionMs) {
      remove.add(id);
    } else {
      remainingCount += 1;
      if (rawStamp !== null && rawStamp !== undefined && rawStamp < remainingMinStamp) {
        remainingMinStamp = rawStamp;
      }
    }
  }
  if (remove.size === 0) {
    return {
      checkpoint: current,
      meta: {
        actions: current.actions,
        pendingActionIds: current.pendingActionIds,
        activeIds,
        prunableCount: remainingCount,
        minPrunableStamp: remainingMinStamp,
      },
    };
  }
  const actions = buildPrunedActions(current.actions, remove);
  return {
    checkpoint: { ...current, actions },
    meta: {
      actions,
      pendingActionIds: current.pendingActionIds,
      activeIds,
      prunableCount: remainingCount,
      minPrunableStamp: remainingMinStamp,
    },
  };
}

export function pruneActions(current, nowMs, maxActionRecords, actionRetentionMs) {
  return pruneActionsWithMeta(current, nowMs, maxActionRecords, actionRetentionMs).checkpoint;
}

// 内置 NSFW 动作基线：构造队列时的初始门控集合。register() 之后门控集合 =
// 基线 ∪ 已装载模块自带的 nsfwActionCategories 元数据；第三方模块只有显式
// 声明的动作才追加进对应类别，未声明的动作不受门控。
const LEGACY_SEXUAL_ACTIONS = ['sex', 'orgasm'];
const LEGACY_LACTATION_ACTIONS = ['express_milk', 'breastfeed'];

export const NSFW_ACTION_CATEGORY_KEYS = ['nsfwSexual', 'nsfwLactation'];
export const NSFW_BASELINE_ACTIONS = { nsfwSexual: LEGACY_SEXUAL_ACTIONS, nsfwLactation: LEGACY_LACTATION_ACTIONS };

export function normalizeNsfwActionCategories(value, moduleId) {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new Error(`Body module "${moduleId}" nsfwActionCategories must be an object of category -> action types`);
  }
  const normalized = {};
  for (const [category, actionTypes] of Object.entries(value)) {
    if (!NSFW_ACTION_CATEGORY_KEYS.includes(category)) {
      throw new Error(`Body module "${moduleId}" nsfwActionCategories has unknown category "${category}" (expected ${NSFW_ACTION_CATEGORY_KEYS.join(', ')})`);
    }
    if (!Array.isArray(actionTypes) || actionTypes.length === 0
      || actionTypes.some((type) => typeof type !== 'string' || !type || type.length > maxActionTypeLength)) {
      throw new Error(`Body module "${moduleId}" nsfwActionCategories.${category} must be a nonempty array of nonempty strings of at most ${maxActionTypeLength} characters`);
    }
    normalized[category] = [...actionTypes];
  }
  return normalized;
}

export function aggregateNsfwActions(moduleDescriptions) {
  const byCategory = { nsfwSexual: new Set(), nsfwLactation: new Set() };
  for (const description of moduleDescriptions) {
    const categories = normalizeNsfwActionCategories(description.nsfwActionCategories, description.id);
    for (const [category, actionTypes] of Object.entries(categories)) {
      for (const type of actionTypes) byCategory[category].add(type);
    }
  }
  return byCategory;
}

export function createCategoryGate({ sexualActions, lactationActions, isNsfwSexualEnabled, isNsfwLactationEnabled }) {
  const sexual = new Set(sexualActions);
  const lactation = new Set(lactationActions);
  return {
    sexualActions: sexual,
    lactationActions: lactation,
    categories: { nsfwSexual: sexual, nsfwLactation: lactation },
    blocks(type, checkpoint) {
      if (sexual.has(type) && !isNsfwSexualEnabled(checkpoint)) return 'nsfwSexual';
      if (lactation.has(type) && !isNsfwLactationEnabled(checkpoint)) return 'nsfwLactation';
      return null;
    },
  };
}

// `physicalActivity`（主清单常驻）也声明 `sex`，所以 handler 存在不代表 NSFW 包在：
// 以「sexualResponse 已装载，或存在常驻模块之外的声明者」判定可用性。
// capabilities、prepareAction、reconcileActions 与管理端预检共用同一判定源。
function nsfwPackHandlesAction(type, registeredModuleIds, actionHandlers) {
  if (registeredModuleIds.has('sexualResponse')) return true;
  return (actionHandlers.get(type) ?? []).some((moduleId) => moduleId !== 'physicalActivity');
}

function evaluateActionAvailability(type, checkpoint, { gate, actionHandlers, registeredModuleIds }) {
  if (gate.categories.nsfwSexual.has(type) && !nsfwPackHandlesAction(type, registeredModuleIds, actionHandlers)) {
    return { kind: 'nsfw-module-unloaded', failedReason: 'no-handler' };
  }
  const blockedCategory = gate.blocks(type, checkpoint);
  if (blockedCategory !== null) {
    return { kind: 'category-disabled', category: blockedCategory, failedReason: `${blockedCategory}-disabled` };
  }
  if (!actionHandlers.has(type)) {
    return { kind: 'no-handler', failedReason: 'no-handler' };
  }
  return null;
}

export function inspectReconcilePendingActions({
  checkpoint,
  modules,
  isNsfwSexualEnabled = () => false,
  isNsfwLactationEnabled = () => false,
}) {
  const registeredModuleIds = new Set();
  const actionHandlers = new Map();
  const payloadContracts = collectActionPayloadContracts(modules);
  const aggregated = aggregateNsfwActions(modules);
  const gate = createCategoryGate({
    sexualActions: [...LEGACY_SEXUAL_ACTIONS, ...aggregated.nsfwSexual],
    lactationActions: [...LEGACY_LACTATION_ACTIONS, ...aggregated.nsfwLactation],
    isNsfwSexualEnabled,
    isNsfwLactationEnabled,
  });
  for (const { id, actionTypes = [] } of modules) {
    registeredModuleIds.add(id);
    for (const type of actionTypes) {
      if (!actionHandlers.has(type)) actionHandlers.set(type, []);
      actionHandlers.get(type).push(id);
    }
  }
  const affected = [];
  for (const id of checkpoint?.pendingActionIds ?? []) {
    const record = isRecord(checkpoint?.actions) && Object.hasOwn(checkpoint.actions, id)
      ? checkpoint.actions[id]
      : null;
    if (!isRecord(record)) continue;
    const availability = evaluateActionAvailability(record.type, checkpoint, {
      gate,
      actionHandlers,
      registeredModuleIds,
    });
    const failedReason = availability?.failedReason
      ?? (validateActionPayload(record.action, payloadContracts.get(record.type)) !== null ? 'invalid-payload' : null);
    if (failedReason !== null) {
      affected.push({ id, type: record.type, failedReason });
    }
  }
  return affected;
}

export function createActionQueue({
  store,
  now,
  heartbeatIntervalMs,
  requireBinding = false,
  isNsfwSexualEnabled = () => false,
  isNsfwLactationEnabled = () => false,
}) {
  const actionHandlers = new Map();
  const payloadContracts = new Map();
  let gate = createCategoryGate({
    sexualActions: LEGACY_SEXUAL_ACTIONS,
    lactationActions: LEGACY_LACTATION_ACTIONS,
    isNsfwSexualEnabled,
    isNsfwLactationEnabled,
  });
  const registeredModuleIds = new Set();

  function register(modules) {
    const aggregated = aggregateNsfwActions(modules);
    // 元数据与内置基线取并集：内置模块声明恰好构成基线；第三方模块只有显式
    // 声明的动作才追加进对应类别，未声明的动作（含第三方新动作）不受门控。
    gate = createCategoryGate({
      sexualActions: [...gate.categories.nsfwSexual, ...aggregated.nsfwSexual],
      lactationActions: [...gate.categories.nsfwLactation, ...aggregated.nsfwLactation],
      isNsfwSexualEnabled,
      isNsfwLactationEnabled,
    });
    for (const [type, contract] of collectActionPayloadContracts(modules)) {
      payloadContracts.set(type, contract);
    }
    for (const { id, actionTypes } of modules) {
      registeredModuleIds.add(id);
      for (const type of actionTypes) {
        if (!actionHandlers.has(type)) actionHandlers.set(type, []);
        actionHandlers.get(type).push(id);
      }
    }
  }

  function capabilities() {
    const checkpoint = store.current;
    return Object.fromEntries(
      [...actionHandlers]
        .filter(([type]) => evaluateActionAvailability(type, checkpoint, { gate, actionHandlers, registeredModuleIds }) === null)
        .map(([type, ids]) => [type, [...ids]]),
    );
  }

  function receiptView(record) {
    return {
      id: record.id,
      type: record.type,
      status: record.status,
      effectiveAt: record.effectiveAt,
      ...(record.originalEffectiveAt !== undefined ? { originalEffectiveAt: record.originalEffectiveAt } : {}),
      attempts: record.attempts,
      lastError: record.lastError,
      appliedAtSimulatedSeconds: record.appliedAtSimulatedSeconds,
      appliedAtWallTimeMs: record.appliedAtWallTimeMs,
      failedReason: record.failedReason,
    };
  }

  function prepareAction(payload, checkpoint, fatal, nowMs = now()) {
    let action;
    try {
      action = structuredClone(payload);
    } catch {
      return { statusCode: 400, body: { error: 'Action must be JSON-safe' } };
    }
    if (!isRecord(action)) return { statusCode: 400, body: { error: 'Expected a JSON object' } };
    try {
      assertJsonValue(action, 'action');
    } catch {
      return { statusCode: 400, body: { error: 'Action must be JSON-safe' } };
    }
    if (typeof action.id !== 'string' || !action.id) {
      return { statusCode: 400, body: { error: 'Expected a nonempty id' } };
    }
    if (action.id.length > maxActionIdLength) {
      return { statusCode: 400, body: { error: `Action id must be at most ${maxActionIdLength} characters` } };
    }
    if (typeof action.type !== 'string' || !action.type) {
      return { statusCode: 400, body: { error: 'An action needs a nonempty type' } };
    }
    if (action.type.length > maxActionTypeLength) {
      return { statusCode: 400, body: { error: `Action type must be at most ${maxActionTypeLength} characters` } };
    }

    let digest;
    try {
      digest = digestAction(action);
    } catch {
      return { statusCode: 400, body: { error: 'Action must be JSON-safe' } };
    }

    const existing = Object.hasOwn(checkpoint.actions, action.id)
      ? checkpoint.actions[action.id]
      : undefined;
    if (existing) {
      let same = false;
      if (existing.payloadDigest !== null) {
        same = existing.payloadDigest === digest;
      } else if (isRecord(existing.action)) {
        try {
          same = digestAction(existing.action) === digest;
        } catch {
          same = false;
        }
      }
      if (same) return { statusCode: 200, body: receiptView(existing) };
      return {
        statusCode: 409,
        body: { error: 'Action id already used with a different payload', existing: receiptView(existing) },
      };
    }

    if (fatal) {
      return { statusCode: 503, body: { error: 'Body Gateway is halted after a fatal error' } };
    }

    if (!checkpoint.active) {
      return { statusCode: 409, body: { error: 'Body Gateway is paused', active: false } };
    }
    if (requireBinding && !checkpoint.boundSessionId) {
      return {
        statusCode: 409,
        body: { error: 'Body Gateway is dormant until bound to a session', dormant: true, boundSessionId: null },
      };
    }
    if (checkpoint.boundSessionId) {
      const actionSessionId = typeof action.sessionId === 'string' ? action.sessionId.trim() : '';
      if (!actionSessionId || actionSessionId !== checkpoint.boundSessionId) {
        return {
          statusCode: 403,
          body: { error: 'Action sessionId does not match the bound session' },
        };
      }
    }
    const availability = evaluateActionAvailability(action.type, checkpoint, {
      gate,
      actionHandlers,
      registeredModuleIds,
    });
    if (availability?.kind === 'nsfw-module-unloaded') {
      return {
        statusCode: 403,
        body: {
          error: `Action ${action.type} is unavailable because its module is not loaded (the optional NSFW manifest is absent)`,
          nsfwModuleLoaded: false,
        },
      };
    }
    if (availability?.kind === 'category-disabled') {
      return {
        statusCode: 403,
        body: {
          error: `Action ${action.type} is disabled when ${availability.category} is false`,
          [availability.category]: false,
        },
      };
    }
    if (availability?.kind === 'no-handler') {
      return {
        statusCode: 422,
        body: {
          error: 'No module handles this action type',
          type: action.type,
          supportedActionTypes: [...actionHandlers.keys()].sort(),
        },
      };
    }
    const payloadError = validateActionPayload(action, payloadContracts.get(action.type));
    if (payloadError !== null) {
      return {
        statusCode: 400,
        body: { error: payloadError },
      };
    }
    if (checkpoint.pendingActionIds.length >= maxPendingActions) {
      return { statusCode: 429, body: { error: 'Too many pending actions' } };
    }

    const elapsed = Math.max(0, Math.floor((nowMs - checkpoint.wallTimeMs) / heartbeatIntervalMs));
    const wallClockSimulatedSeconds = checkpoint.snapshot.simulatedSeconds + elapsed * heartbeatSeconds;
    const batchFloor = Math.max(
      wallClockSimulatedSeconds,
      checkpoint.activeBatch?.targetSimulatedSeconds ?? checkpoint.snapshot.simulatedSeconds,
    );
    const effectiveAt = Math.max(batchFloor + heartbeatSeconds, checkpoint.lastEffectiveAt ?? 0);
    const record = makeActionRecord(action, effectiveAt, {
      status: 'queued',
      receivedAtWallTimeMs: nowMs,
      payloadDigest: digest,
      queuedAtSimulatedSeconds: checkpoint.snapshot.simulatedSeconds,
    });
    const next = {
      ...checkpoint,
      pendingActionIds: [...checkpoint.pendingActionIds, action.id],
      actions: { ...checkpoint.actions, [action.id]: record },
      lastEffectiveAt: effectiveAt,
    };
    return { statusCode: 202, body: receiptView(record), next };
  }

  function commitActions(next) {
    try {
      store.commit(next, { reserveForAction: true });
    } catch (error) {
      if (error.code === 'CHECKPOINT_TOO_LARGE') {
        return { statusCode: 413, body: { error: 'Body checkpoint is too large' } };
      }
      throw error;
    }
    return null;
  }

  function enqueue(payload, { fatal = false } = {}) {
    const { next, ...response } = prepareAction(payload, store.current, fatal);
    return (next && commitActions(next)) || response;
  }

  function translatedReceipt(statusCode, receipts) {
    const body = receipts.length === 1 ? receipts[0] : { ...receipts[0], receipts };
    return { statusCode, body };
  }

  function lookupTranslation(primaryId, requestDigest) {
    const { actions } = store.current;
    const primary = Object.hasOwn(actions, primaryId) ? actions[primaryId] : undefined;
    if (!primary?.translation) return null;
    if (primary.translation.requestDigest !== requestDigest) {
      return {
        statusCode: 409,
        body: { error: 'Action id already used with a different payload', existing: receiptView(primary) },
      };
    }
    const records = primary.translation.actionIds.map((id) => Object.hasOwn(actions, id) ? actions[id] : null);
    if (records.includes(null)) {
      return { statusCode: 410, body: { error: 'Some translated action receipts have expired', existing: receiptView(primary) } };
    }
    return translatedReceipt(200, records.map(receiptView));
  }

  function enqueueTranslation(payloads, requestDigest, { fatal = false } = {}) {
    const primaryId = payloads[0].id;
    const previous = lookupTranslation(primaryId, requestDigest);
    if (previous) return previous;

    let checkpoint = store.current;
    const receipts = [];
    let statusCode = 200;
    const nowMs = now();
    for (const payload of payloads) {
      const prepared = prepareAction(payload, checkpoint, fatal, nowMs);
      if (prepared.statusCode !== 200 && prepared.statusCode !== 202) return prepared;
      if (prepared.next) {
        checkpoint = prepared.next;
        statusCode = 202;
      }
      receipts.push(prepared.body);
    }

    // The request digest and all generated actions become durable together.
    const records = { ...checkpoint.actions };
    setAction(records, primaryId, {
      ...records[primaryId],
      translation: { requestDigest, actionIds: payloads.map(({ id }) => id) },
    });
    return commitActions({ ...checkpoint, actions: records }) ?? translatedReceipt(statusCode, receipts);
  }

  function reconcileActions(current) {
    const pendingActionIds = [];
    const actions = { ...current.actions };
    let changed = false;
    for (const id of current.pendingActionIds) {
      const record = actions[id];
      const availability = evaluateActionAvailability(record.type, current, {
        gate,
        actionHandlers,
        registeredModuleIds,
      });
      let failedReason = availability?.failedReason ?? null;
      if (failedReason === null && validateActionPayload(record.action, payloadContracts.get(record.type)) !== null) {
        failedReason = 'invalid-payload';
      }
      if (failedReason !== null) {
        setAction(actions, id, {
          ...record,
          status: 'failed',
          failedReason,
          appliedAtSimulatedSeconds: null,
          appliedAtWallTimeMs: null,
        });
        changed = true;
      } else {
        pendingActionIds.push(id);
      }
    }
    let activeBatch = current.activeBatch;
    if (activeBatch) {
      const actionIds = activeBatch.actionIds.filter((id) => pendingActionIds.includes(id));
      if (actionIds.length !== activeBatch.actionIds.length) {
        activeBatch = { ...activeBatch, actionIds };
        changed = true;
      }
    }
    return changed ? { ...current, pendingActionIds, actions, activeBatch } : current;
  }

  // 按 store.current.actions 引用失效的排序索引与有界 HTTP JSON 缓冲缓存。
  // 写失败不替换 store.current，无动作心跳复用原 actions 引用，因此严格与已提交状态同步。
  const ACTIONS_JSON_CACHE_MAX_ENTRIES = 16;
  const ACTIONS_JSON_CACHE_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
  const ACTIONS_JSON_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
  let cachedActionsRef = null;
  let cachedSortedAll = null;
  let cachedByStatus = null;
  let actionsJsonCache = new Map();
  let actionsJsonCacheBytes = 0;

  function parseListOptions({ limit = 100, status } = {}) {
    let normalizedStatus = null;
    if (status !== undefined && status !== null && status !== '') {
      if (typeof status !== 'string' || !validActionStatuses.has(status)) {
        const error = new Error('Expected status to be one of queued, applied, failed');
        error.statusCode = 400;
        throw error;
      }
      normalizedStatus = status;
    }
    let maxCount = 100;
    if (limit !== undefined) {
      if (!Number.isSafeInteger(limit) || limit < 1) {
        const error = new Error('Expected limit to be a positive integer');
        error.statusCode = 400;
        throw error;
      }
      maxCount = limit;
    }
    return { normalizedStatus, maxCount };
  }

  function ensureSortedActionsCache() {
    const currentActions = store.current.actions;
    if (cachedActionsRef !== currentActions) {
      cachedActionsRef = currentActions;
      const records = Object.values(currentActions);
      records.sort((left, right) => {
        const rightStamp = right.appliedAtWallTimeMs ?? right.receivedAtWallTimeMs ?? 0;
        const leftStamp = left.appliedAtWallTimeMs ?? left.receivedAtWallTimeMs ?? 0;
        if (rightStamp !== leftStamp) return rightStamp - leftStamp;
        const rightEffective = right.effectiveAt ?? 0;
        const leftEffective = left.effectiveAt ?? 0;
        if (rightEffective !== leftEffective) return rightEffective - leftEffective;
        return String(left.id).localeCompare(String(right.id));
      });
      cachedSortedAll = records;
      cachedByStatus = new Map();
      actionsJsonCache = new Map();
      actionsJsonCacheBytes = 0;
    }
  }

  function getSortedSlice(normalizedStatus, maxCount) {
    ensureSortedActionsCache();
    let list;
    if (normalizedStatus === null) {
      list = cachedSortedAll;
    } else {
      list = cachedByStatus.get(normalizedStatus);
      if (!list) {
        list = cachedSortedAll.filter((record) => record?.status === normalizedStatus);
        cachedByStatus.set(normalizedStatus, list);
      }
    }
    return maxCount >= list.length ? list : list.slice(0, maxCount);
  }

  function list(options = {}) {
    const { normalizedStatus, maxCount } = parseListOptions(options);
    return structuredClone(getSortedSlice(normalizedStatus, maxCount));
  }

  function listJson(options = {}) {
    const { normalizedStatus, maxCount } = parseListOptions(options);
    ensureSortedActionsCache();
    const key = `${normalizedStatus ?? 'all'}:${maxCount}`;
    const hit = actionsJsonCache.get(key);
    if (hit !== undefined) {
      // LRU refresh
      actionsJsonCache.delete(key);
      actionsJsonCache.set(key, hit);
      return hit;
    }
    const slice = getSortedSlice(normalizedStatus, maxCount);
    const buf = Buffer.from(JSON.stringify({ entries: slice }), 'utf8');
    if (buf.byteLength <= ACTIONS_JSON_CACHE_MAX_ENTRY_BYTES) {
      while (
        actionsJsonCache.size > 0
        && (actionsJsonCache.size >= ACTIONS_JSON_CACHE_MAX_ENTRIES
          || actionsJsonCacheBytes + buf.byteLength > ACTIONS_JSON_CACHE_MAX_TOTAL_BYTES)
      ) {
        const oldestKey = actionsJsonCache.keys().next().value;
        const oldestBuf = actionsJsonCache.get(oldestKey);
        actionsJsonCache.delete(oldestKey);
        actionsJsonCacheBytes -= oldestBuf.byteLength;
      }
      if (actionsJsonCacheBytes + buf.byteLength <= ACTIONS_JSON_CACHE_MAX_TOTAL_BYTES) {
        actionsJsonCache.set(key, buf);
        actionsJsonCacheBytes += buf.byteLength;
      }
    }
    return buf;
  }

  return {
    register,
    getNsfwCategories: () => ({
      nsfwSexual: [...gate.categories.nsfwSexual].sort(),
      nsfwLactation: [...gate.categories.nsfwLactation].sort(),
    }),
    capabilities,
    list,
    listJson,
    enqueue,
    enqueueTranslation,
    lookupTranslation,
    reconcile: reconcileActions,
  };
}
