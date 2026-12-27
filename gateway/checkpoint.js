import { randomBytes } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertJsonValue, isPlainObject as isRecord } from '../json-safe.js';
import { isCatalogItemId } from '../lib/food-catalog.js';
import { isPercent } from '../lib/parameters.js';
import { digestAction, makeActionRecord, pruneActionsWithMeta, setAction } from './actions.js';
import { assertBuildInfo } from './build-info.js';
import { heartbeatSeconds, maxNotificationTextLength } from './config.js';
import { assertPartVersions } from './migration.js';
import { maxRecentSexualCues } from './sexual-cues.js';

export const preparedCheckpointVersion = 3;
export const defaultMaxCheckpointBytes = 2 * 1024 * 1024;
export const DISALLOWED_PART_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function fromOwnEntries(entries) {
  const target = {};
  for (const [key, value] of entries) {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return target;
}

class CheckpointTooLargeError extends Error {
  constructor(message) {
    super(message);
    this.code = 'CHECKPOINT_TOO_LARGE';
  }
}

function loadCheckpoint(statePath) {
  let contents;
  try {
    contents = readFileSync(statePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
  try {
    const parsed = JSON.parse(contents);
    if (!isRecord(parsed)) throw new Error('Expected a checkpoint object');
    return parsed;
  } catch (error) {
    throw new Error(`Invalid body checkpoint JSON at ${statePath}`, { cause: error });
  }
}

function migrateV1(saved, statePath) {
  if (!isRecord(saved)
    || !Number.isSafeInteger(saved.wallTimeMs)
    || !Number.isSafeInteger(saved.snapshot?.simulatedSeconds)
    || !isRecord(saved.snapshot.parts)
    || !Array.isArray(saved.pendingActions)
    || !isRecord(saved.receipts)) {
    throw new Error(`Invalid v1 body checkpoint at ${statePath}`);
  }
  if (saved.notifications !== undefined && !Array.isArray(saved.notifications)) {
    throw new Error(`Invalid notifications in body checkpoint at ${statePath}`);
  }
  for (const [id, part] of Object.entries(saved.snapshot.parts)) {
    if (!isRecord(part)) throw new Error(`Body part ${id} is not an object at ${statePath}`);
  }

  const actions = {};
  const pendingActionIds = [];
  for (const action of saved.pendingActions) {
    if (!isRecord(action) || typeof action.id !== 'string' || !action.id
      || typeof action.type !== 'string' || !action.type) {
      throw new Error(`Invalid pending action in body checkpoint at ${statePath}`);
    }
    if (pendingActionIds.includes(action.id)) {
      throw new Error(`Duplicate pending action ${action.id} in body checkpoint at ${statePath}`);
    }
    const receipt = saved.receipts[action.id];
    if (!isRecord(receipt) || !Number.isSafeInteger(receipt.effectiveAt) || receipt.effectiveAt < 0) {
      throw new Error(`Pending action ${action.id} has no valid receipt in body checkpoint at ${statePath}`);
    }
    setAction(actions, action.id, makeActionRecord(action, receipt.effectiveAt, {
      status: 'queued',
      receivedAtWallTimeMs: saved.wallTimeMs,
      queuedAtSimulatedSeconds: saved.snapshot.simulatedSeconds,
    }));
    pendingActionIds.push(action.id);
  }
  pendingActionIds.sort((left, right) => actions[left].effectiveAt - actions[right].effectiveAt);

  for (const [id, receipt] of Object.entries(saved.receipts)) {
    if (Object.hasOwn(actions, id)) continue;
    if (!isRecord(receipt) || !Number.isSafeInteger(receipt.effectiveAt) || receipt.effectiveAt < 0) {
      throw new Error(`Invalid receipt ${id} in body checkpoint at ${statePath}`);
    }
    const legacyAction = isRecord(receipt.action) ? structuredClone(receipt.action) : null;
    let payloadDigest = typeof receipt.payloadDigest === 'string' ? receipt.payloadDigest : null;
    if (payloadDigest === null && legacyAction) {
      try {
        payloadDigest = digestAction(legacyAction);
      } catch {
        payloadDigest = null;
      }
    }
    setAction(actions, id, {
      id,
      type: typeof receipt.type === 'string' ? receipt.type : null,
      action: legacyAction,
      payloadDigest,
      status: 'applied',
      effectiveAt: receipt.effectiveAt,
      receivedAtWallTimeMs: Number.isSafeInteger(receipt.receivedAtWallTimeMs)
        ? receipt.receivedAtWallTimeMs
        : saved.wallTimeMs,
      queuedAtSimulatedSeconds: Number.isSafeInteger(receipt.queuedAtSimulatedSeconds)
        ? receipt.queuedAtSimulatedSeconds
        : null,
      batchId: null,
      attempts: 0,
      lastError: null,
      appliedAtSimulatedSeconds: null,
      appliedAtWallTimeMs: null,
      failedReason: null,
    });
  }

  return {
    schemaVersion: 2,
    wallTimeMs: saved.wallTimeMs,
    snapshot: {
      simulatedSeconds: saved.snapshot.simulatedSeconds,
      parts: saved.snapshot.parts,
    },
    pendingActionIds,
    actions,
    activeBatch: null,
    lastEffectiveAt: pendingActionIds.length
      ? Math.max(...pendingActionIds.map((id) => actions[id].effectiveAt))
      : 0,
    notifications: saved.notifications ?? [],
    startup: saved.startup ?? null,
    ...(saved.profile !== undefined ? { profile: saved.profile } : {}),
    ...(saved.parameters !== undefined ? { parameters: saved.parameters } : {}),
    ...(saved.nsfw !== undefined ? { nsfw: saved.nsfw } : {}),
    ...(saved.nsfwSexual !== undefined ? { nsfwSexual: saved.nsfwSexual } : {}),
    ...(saved.nsfwLactation !== undefined ? { nsfwLactation: saved.nsfwLactation } : {}),
    ...(saved.boundSessionId !== undefined ? { boundSessionId: saved.boundSessionId } : {}),
    ...(saved.retiredParts !== undefined ? { retiredParts: saved.retiredParts } : {}),
  };
}

function assertPositiveFinite(value, label, statePath) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${label} in body checkpoint at ${statePath}`);
  }
}

function assertCheckpointProfile(profile, statePath) {
  if (profile === undefined) return;
  if (!isRecord(profile)) {
    throw new Error(`Invalid profile in body checkpoint at ${statePath}`);
  }
  if (profile.weightKg !== undefined) {
    assertPositiveFinite(profile.weightKg, 'profile.weightKg', statePath);
  }
  if (profile.heightCm !== undefined) {
    assertPositiveFinite(profile.heightCm, 'profile.heightCm', statePath);
  }
  const { bodyFatPercent } = profile;
  if (bodyFatPercent !== undefined && bodyFatPercent !== null && !isPercent(bodyFatPercent)) {
    throw new Error(`Invalid profile.bodyFatPercent in body checkpoint at ${statePath}: expected null or a number in [0, 100]`);
  }
  if (profile.timezoneOffsetMin !== undefined && profile.timezoneOffsetMin !== null) {
    if (
      typeof profile.timezoneOffsetMin !== 'number'
      || !Number.isFinite(profile.timezoneOffsetMin)
      || profile.timezoneOffsetMin < -720
      || profile.timezoneOffsetMin > 840
    ) {
      throw new Error(`Invalid profile.timezoneOffsetMin in body checkpoint at ${statePath}`);
    }
  }
  if (profile.lactating !== undefined && profile.lactating !== null && typeof profile.lactating !== 'boolean') {
    throw new Error(`Invalid profile.lactating in body checkpoint at ${statePath}`);
  }
  if (profile.favoriteFoodIds !== undefined && profile.favoriteFoodIds !== null) {
    if (
      !Array.isArray(profile.favoriteFoodIds)
      || profile.favoriteFoodIds.length > 20
      || profile.favoriteFoodIds.some((id) => typeof id !== 'string' || !isCatalogItemId(id))
    ) {
      throw new Error(`Invalid profile.favoriteFoodIds in body checkpoint at ${statePath}`);
    }
  }
}

function assertCheckpointParameters(parameters, statePath) {
  if (parameters === undefined) return;
  if (!isRecord(parameters)) {
    throw new Error(`Invalid parameters in body checkpoint at ${statePath}`);
  }
  for (const [id, value] of Object.entries(parameters)) {
    if (!id || (value !== null && (typeof value !== 'number' || !Number.isFinite(value)))) {
      throw new Error(`Invalid parameter override ${id || '<empty>'} in body checkpoint at ${statePath}`);
    }
  }
}

function checkpointActive(saved, statePath) {
  if (saved.active === undefined) return true;
  if (typeof saved.active !== 'boolean') {
    throw new Error(`Invalid active flag in body checkpoint at ${statePath}`);
  }
  return saved.active;
}

function assertCheckpointNsfw(nsfw, label, statePath) {
  if (nsfw === undefined) return;
  if (typeof nsfw !== 'boolean') {
    throw new Error(`Invalid body ${label} flag at ${statePath}`);
  }
}

function assertCheckpointBinding(boundSessionId, statePath) {
  if (boundSessionId === undefined || boundSessionId === null) return;
  if (typeof boundSessionId !== 'string' || !boundSessionId.trim()) {
    throw new Error(`Invalid body boundSessionId at ${statePath}`);
  }
}

function assertBodyDefinition(definition, statePath) {
  if (!isRecord(definition)
    || !Array.isArray(definition.scripts) || definition.scripts.length === 0
    || !Array.isArray(definition.startupScripts)
    || !isRecord(definition.thermalDefaults)
    || !Number.isSafeInteger(definition.catchUpMinutes)
    || !Number.isSafeInteger(definition.scriptTimeoutMs)
    || !Array.isArray(definition.moduleIds) || definition.moduleIds.length !== definition.scripts.length
    || definition.moduleIds.some((id) => typeof id !== 'string' || !id)
    || new Set(definition.moduleIds).size !== definition.moduleIds.length
    || !isRecord(definition.parameterFiles)
    || Object.values(definition.parameterFiles).some((values) => !isRecord(values))) {
    throw new Error(`Invalid bodyDefinition in body checkpoint at ${statePath}`);
  }
  assertCheckpointProfile(definition.profile, statePath);
  assertCheckpointParameters(definition.parameters, statePath);
  assertJsonValue(definition, 'bodyDefinition');
}

function migrateCheckpoint(saved, statePath) {
  if (!isRecord(saved)) throw new Error(`Invalid body checkpoint at ${statePath}`);
  const active = checkpointActive(saved, statePath);
  assertCheckpointProfile(saved.profile, statePath);
  assertCheckpointParameters(saved.parameters, statePath);
  assertCheckpointNsfw(saved.nsfw, 'nsfw', statePath);
  assertCheckpointNsfw(saved.nsfwSexual, 'nsfwSexual', statePath);
  assertCheckpointNsfw(saved.nsfwLactation, 'nsfwLactation', statePath);
  assertCheckpointBinding(saved.boundSessionId, statePath);
  const version = saved.schemaVersion ?? 1;
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(`Invalid body checkpoint schemaVersion ${String(saved.schemaVersion)} at ${statePath}`);
  }
  if (version > preparedCheckpointVersion) {
    throw new Error(`Unsupported body checkpoint schemaVersion ${version} at ${statePath}`);
  }
  if (version === preparedCheckpointVersion) {
    assertBodyDefinition(saved.bodyDefinition, statePath);
    assertPartVersions(saved.partVersions, `partVersions at ${statePath}`);
    assertBuildInfo(saved.buildInfo, `buildInfo at ${statePath}`);
  }
  const migrated = version === 1 ? migrateV1(saved, statePath) : saved;
  return { ...migrated, active };
}

function assertDemandDecisions(value, statePath) {
  if (value === undefined) return;
  const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
  if (!isRecord(value) || typeof value.sessionId !== 'string' || !value.sessionId
    || !isRecord(value.episodes) || Object.entries(value.episodes).some(([id, episode]) =>
      !/^[a-z][a-z0-9-]*$/u.test(id)
      || !isRecord(episode)
      || (episode.since !== null && !isTime(episode.since))
      || typeof episode.handled !== 'boolean'
      || !isTime(episode.cooldownUntil))) {
    throw new Error('Invalid demandDecisions in body checkpoint at ' + statePath);
  }
}

const HEX64_RE = /^[a-f0-9]{64}$/u;

function serializeCheckpointJson(checkpoint, fieldCache) {
  if (!fieldCache) {
    return { json: JSON.stringify(checkpoint), nextCache: null };
  }
  const nextCache = new Map();
  const parts = [];
  for (const key in checkpoint) {
    if (!Object.hasOwn(checkpoint, key)) continue;
    const value = checkpoint[key];
    if (value === undefined) continue;
    let valueJson;
    if (value !== null && typeof value === 'object') {
      const cached = fieldCache.get(key);
      if (cached !== undefined && cached.ref === value) {
        valueJson = cached.json;
        nextCache.set(key, cached);
      } else {
        valueJson = JSON.stringify(value);
        nextCache.set(key, { ref: value, json: valueJson });
      }
    } else {
      valueJson = JSON.stringify(value);
      if (valueJson === undefined) continue;
    }
    parts.push(`${JSON.stringify(key)}:${valueJson}`);
  }
  return { json: `{${parts.join(',')}}`, nextCache };
}

function encodeCheckpoint(checkpoint, statePath, limitBytes, {
  prev = null,
  prevMeta = null,
  fieldCache = null,
} = {}) {
  if (!isRecord(checkpoint) || (checkpoint.schemaVersion !== 2 && checkpoint.schemaVersion !== preparedCheckpointVersion)) {
    throw new Error(`Invalid body checkpoint at ${statePath}`);
  }
  if (typeof checkpoint.active !== 'boolean') {
    throw new Error(`Invalid active flag in body checkpoint at ${statePath}`);
  }
  if (!Number.isSafeInteger(checkpoint.wallTimeMs) || checkpoint.wallTimeMs < 0) {
    throw new Error(`Invalid wallTimeMs in body checkpoint at ${statePath}`);
  }
  if (!prev || checkpoint.profile !== prev.profile) {
    assertCheckpointProfile(checkpoint.profile, statePath);
  }
  if (!prev || checkpoint.parameters !== prev.parameters) {
    assertCheckpointParameters(checkpoint.parameters, statePath);
  }
  assertCheckpointNsfw(checkpoint.nsfw, 'nsfw', statePath);
  assertCheckpointNsfw(checkpoint.nsfwSexual, 'nsfwSexual', statePath);
  assertCheckpointNsfw(checkpoint.nsfwLactation, 'nsfwLactation', statePath);
  assertCheckpointBinding(checkpoint.boundSessionId, statePath);
  if (!prev || checkpoint.demandDecisions !== prev.demandDecisions) {
    assertDemandDecisions(checkpoint.demandDecisions, statePath);
  }
  if (!prev || checkpoint.partVersions !== prev.partVersions) {
    assertPartVersions(checkpoint.partVersions, `partVersions at ${statePath}`);
  }
  if (!prev || checkpoint.buildInfo !== prev.buildInfo) {
    assertBuildInfo(checkpoint.buildInfo, `buildInfo at ${statePath}`);
  }
  if (checkpoint.pendingSexualCue !== undefined && checkpoint.pendingSexualCue !== true) {
    throw new Error('Invalid sexual cue state in body checkpoint at ' + statePath);
  }
  if (!prev || checkpoint.recentSexualCueIds !== prev.recentSexualCueIds) {
    const recentCues = checkpoint.recentSexualCueIds ?? [];
    if (!Array.isArray(recentCues) || recentCues.length > maxRecentSexualCues
      || recentCues.some((id) => typeof id !== 'string' || !HEX64_RE.test(id))) {
      throw new Error('Invalid sexual cue state in body checkpoint at ' + statePath);
    }
  }
  const snapshot = checkpoint.snapshot;
  if (!isRecord(snapshot)
    || !Number.isSafeInteger(snapshot.simulatedSeconds)
    || snapshot.simulatedSeconds < 0
    || !isRecord(snapshot.parts)) {
    throw new Error(`Invalid snapshot in body checkpoint at ${statePath}`);
  }
  if (!prev || snapshot.parts !== prev.snapshot?.parts) {
    for (const id in snapshot.parts) {
      if (!Object.hasOwn(snapshot.parts, id)) continue;
      if (!id || DISALLOWED_PART_KEYS.has(id)) {
        throw new Error(`Invalid body part id ${id} in body checkpoint at ${statePath}`);
      }
      if (!isRecord(snapshot.parts[id])) throw new Error(`Body part ${id} is not an object at ${statePath}`);
    }
  }
  if (!prev || checkpoint.retiredParts !== prev.retiredParts) {
    if (checkpoint.retiredParts !== undefined) {
      if (!isRecord(checkpoint.retiredParts)) {
        throw new Error(`Invalid retiredParts in body checkpoint at ${statePath}`);
      }
      for (const id in checkpoint.retiredParts) {
        if (!Object.hasOwn(checkpoint.retiredParts, id)) continue;
        const part = checkpoint.retiredParts[id];
        if (!id || DISALLOWED_PART_KEYS.has(id)) {
          throw new Error(`Invalid retired part id ${id} in body checkpoint at ${statePath}`);
        }
        if (!isRecord(part)) {
          throw new Error(`Retired body part ${id} is not an object at ${statePath}`);
        }
        assertJsonValue(part, `retiredParts.${id}`);
      }
    }
  }

  let pendingIds;
  let maxPendingEffectiveAt;
  const actionsUnchanged = Boolean(
    prev
    && prevMeta
    && checkpoint.actions === prev.actions
    && checkpoint.pendingActionIds === prev.pendingActionIds,
  );
  if (actionsUnchanged) {
    pendingIds = prevMeta.pendingIds;
    maxPendingEffectiveAt = prevMeta.maxPendingEffectiveAt;
  } else {
    if (!Array.isArray(checkpoint.pendingActionIds)) {
      throw new Error(`Invalid pendingActionIds in body checkpoint at ${statePath}`);
    }
    pendingIds = new Set();
    for (let i = 0; i < checkpoint.pendingActionIds.length; i += 1) {
      const id = checkpoint.pendingActionIds[i];
      if (typeof id !== 'string' || !id) {
        throw new Error(`Invalid pendingActionIds in body checkpoint at ${statePath}`);
      }
      if (pendingIds.has(id)) {
        throw new Error(`Duplicate pending action IDs in body checkpoint at ${statePath}`);
      }
      pendingIds.add(id);
    }
    if (!isRecord(checkpoint.actions)) {
      throw new Error(`Invalid actions in body checkpoint at ${statePath}`);
    }

    let previousEffectiveAt = -Infinity;
    for (let i = 0; i < checkpoint.pendingActionIds.length; i += 1) {
      const id = checkpoint.pendingActionIds[i];
      const record = Object.hasOwn(checkpoint.actions, id) ? checkpoint.actions[id] : undefined;
      if (!isRecord(record) || record.id !== id) {
        throw new Error(`Pending action ${id} has no action record at ${statePath}`);
      }
      if (record.status !== 'queued') {
        throw new Error(`Pending action ${id} is not queued at ${statePath}`);
      }
      if (!Number.isSafeInteger(record.effectiveAt) || record.effectiveAt < 0) {
        throw new Error(`Pending action ${id} has an invalid effectiveAt at ${statePath}`);
      }
      if (record.effectiveAt < previousEffectiveAt) {
        throw new Error(`Pending action ${id} goes backwards in effectiveAt at ${statePath}`);
      }
      previousEffectiveAt = record.effectiveAt;
    }
    maxPendingEffectiveAt = previousEffectiveAt;

    for (const id in checkpoint.actions) {
      if (!Object.hasOwn(checkpoint.actions, id)) continue;
      const record = checkpoint.actions[id];
      if (!isRecord(record) || record.id !== id) {
        throw new Error(`Invalid action record ${id} at ${statePath}`);
      }
      if (record.status !== 'queued' && record.status !== 'applied' && record.status !== 'failed') {
        throw new Error(`Invalid action status for ${id} at ${statePath}`);
      }
      if (!Number.isSafeInteger(record.effectiveAt) || record.effectiveAt < 0) {
        throw new Error(`Invalid effectiveAt for action ${id} at ${statePath}`);
      }
      if (record.originalEffectiveAt !== undefined
        && (!Number.isSafeInteger(record.originalEffectiveAt) || record.originalEffectiveAt < 0)) {
        throw new Error(`Invalid originalEffectiveAt for action ${id} at ${statePath}`);
      }
      if (!Number.isSafeInteger(record.attempts) || record.attempts < 0) {
        throw new Error(`Invalid attempts for action ${id} at ${statePath}`);
      }
      if (record.lastError !== null && typeof record.lastError !== 'string') {
        throw new Error(`Invalid lastError for action ${id} at ${statePath}`);
      }
      if (record.failedReason !== undefined && record.failedReason !== null && typeof record.failedReason !== 'string') {
        throw new Error(`Invalid failedReason for action ${id} at ${statePath}`);
      }
      if (record.status === 'queued'
        && (typeof record.type !== 'string' || !record.type || !isRecord(record.action))) {
        throw new Error(`Queued action ${id} is missing its type or payload at ${statePath}`);
      }
      if (record.type !== null && typeof record.type !== 'string') {
        throw new Error(`Invalid type for action ${id} at ${statePath}`);
      }
      if (record.action !== null && !isRecord(record.action)) {
        throw new Error(`Invalid payload for action ${id} at ${statePath}`);
      }
      if (record.payloadDigest !== null && typeof record.payloadDigest !== 'string') {
        throw new Error(`Invalid payloadDigest for action ${id} at ${statePath}`);
      }
      const translation = record.translation;
      if (translation !== undefined && (!isRecord(translation)
        || typeof translation.requestDigest !== 'string' || !HEX64_RE.test(translation.requestDigest)
        || !Array.isArray(translation.actionIds) || translation.actionIds[0] !== id
        || translation.actionIds.some((actionId) => typeof actionId !== 'string' || !actionId)
        || new Set(translation.actionIds).size !== translation.actionIds.length)) {
        throw new Error(`Invalid translation metadata for action ${id} at ${statePath}`);
      }
      if (record.status !== 'queued' && pendingIds.has(id)) {
        throw new Error(`Action ${id} is ${record.status} but still pending at ${statePath}`);
      }
    }
  }

  const batch = checkpoint.activeBatch;
  if (batch !== null) {
    if (!isRecord(batch)
      || !Number.isSafeInteger(batch.id)
      || !Number.isSafeInteger(batch.targetSimulatedSeconds)
      || batch.targetSimulatedSeconds !== snapshot.simulatedSeconds + heartbeatSeconds
      || !Number.isSafeInteger(batch.targetWallTimeMs)
      || batch.targetWallTimeMs < 0
      || !Number.isSafeInteger(batch.startedAtWallTimeMs)
      || batch.startedAtWallTimeMs < 0
      || !Array.isArray(batch.actionIds)
      || (batch.sexualCue !== undefined && batch.sexualCue !== true)
      || !Number.isSafeInteger(batch.attempts)
      || batch.attempts < 0
      || (batch.lastError !== null && typeof batch.lastError !== 'string')) {
      throw new Error(`Invalid active batch in body checkpoint at ${statePath}`);
    }
    if (batch.actionIds.length > 0) {
      const seenBatchIds = new Set();
      for (let i = 0; i < batch.actionIds.length; i += 1) {
        const id = batch.actionIds[i];
        if (typeof id !== 'string' || !id || seenBatchIds.has(id)) {
          throw new Error(`Invalid active batch in body checkpoint at ${statePath}`);
        }
        seenBatchIds.add(id);
        if (!pendingIds.has(id)) {
          throw new Error(`Active batch action ${id} is not pending at ${statePath}`);
        }
      }
    }
  }

  if (!Number.isSafeInteger(checkpoint.lastEffectiveAt) || checkpoint.lastEffectiveAt < 0) {
    throw new Error(`Invalid lastEffectiveAt in body checkpoint at ${statePath}`);
  }
  if (checkpoint.pendingActionIds.length > 0 && checkpoint.lastEffectiveAt < maxPendingEffectiveAt) {
    throw new Error(`lastEffectiveAt is behind pending actions at ${statePath}`);
  }

  // 可选恢复进度：未完成的有界恢复用剩余轮数和截止墙钟续跑；旧档没有该字段照常恢复。
  const recovery = checkpoint.recovery;
  if (recovery !== undefined
    && (!isRecord(recovery)
      || !Number.isSafeInteger(recovery.remainingRounds)
      || recovery.remainingRounds < 1
      || !Number.isSafeInteger(recovery.cutoffWallTimeMs)
      || recovery.cutoffWallTimeMs < 0)) {
    throw new Error(`Invalid recovery state in body checkpoint at ${statePath}`);
  }

  if (!prev || checkpoint.notifications !== prev.notifications) {
    if (!Array.isArray(checkpoint.notifications)) {
      throw new Error(`Invalid notifications in body checkpoint at ${statePath}`);
    }
    if (checkpoint.notifications.length > 0) {
      const notificationIds = new Set();
      for (let i = 0; i < checkpoint.notifications.length; i += 1) {
        const notification = checkpoint.notifications[i];
        if (!isRecord(notification)
          || typeof notification.id !== 'string'
          || !notification.id
          || notificationIds.has(notification.id)
          || (notification.mode !== 'context' && notification.mode !== 'wake')
          || typeof notification.sessionId !== 'string'
          || !notification.sessionId
          || typeof notification.text !== 'string'
          || !notification.text.trim()
          || notification.text.length > maxNotificationTextLength) {
          throw new Error(`Invalid notification in body checkpoint at ${statePath}`);
        }
        notificationIds.add(notification.id);
      }
    }
  }

  const { json, nextCache } = serializeCheckpointJson(checkpoint, fieldCache);
  const bytes = assertSize(json, statePath, limitBytes);
  return {
    json,
    bytes,
    nextCache,
    meta: { pendingIds, maxPendingEffectiveAt },
  };
}

function assertSize(json, statePath, limitBytes) {
  const size = Buffer.byteLength(json) + 1;
  if (size > limitBytes) {
    throw new CheckpointTooLargeError(
      `Body checkpoint is ${size} bytes, over the ${limitBytes} byte limit at ${statePath}`,
    );
  }
  return size;
}

export function emptyCheckpoint(nowMs) {
  return {
    schemaVersion: 2,
    active: true,
    wallTimeMs: nowMs,
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActionIds: [],
    actions: {},
    activeBatch: null,
    lastEffectiveAt: 0,
    notifications: [],
    startup: null,
  };
}

export function createCheckpointStore({
  statePath,
  legacyStatePath,
  maxCheckpointBytes = defaultMaxCheckpointBytes,
  maxActionRecords,
  actionRetentionMs,
  now,
  telemetry = null,
}) {
  const onIoWrite = typeof telemetry?.onIoWrite === 'function' ? telemetry.onIoWrite : null;
  const directory = dirname(statePath);
  const actionReserveBytes = Math.min(64 * 1024, Math.floor(maxCheckpointBytes / 4));
  const tmpInstanceTag = `${process.pid}-${randomBytes(6).toString('hex')}`;
  let tmpSeq = 0;
  let dirEnsured = false;
  let current;
  let currentMeta = null;
  let pruneCache = null;
  let fieldJsonCache = new Map();

  function load() {
    const saved = loadCheckpoint(statePath)
      ?? (legacyStatePath && statePath !== legacyStatePath ? loadCheckpoint(legacyStatePath) : null);
    if (saved === null) return null;

    const checkpoint = migrateCheckpoint(saved, statePath);
    encodeCheckpoint(checkpoint, statePath, maxCheckpointBytes);
    return checkpoint;
  }

  function prune(next) {
    if (!next.active) return next;
    const result = pruneActionsWithMeta(next, now(), maxActionRecords, actionRetentionMs, pruneCache);
    pruneCache = result.meta;
    return result.checkpoint;
  }

  function write(next, { limitBytes = maxCheckpointBytes, exclusive = false } = {}) {
    const encoded = encodeCheckpoint(next, statePath, limitBytes, {
      prev: exclusive ? null : current ?? null,
      prevMeta: exclusive ? null : currentMeta,
      fieldCache: exclusive ? null : fieldJsonCache,
    });
    if (!dirEnsured) {
      mkdirSync(directory, { recursive: true });
      dirEnsured = true;
    }
    const temporaryPath = join(directory, `.dsh-checkpoint-${tmpInstanceTag}-${++tmpSeq}.tmp`);
    let file;
    try {
      file = openSync(temporaryPath, 'wx');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        dirEnsured = false;
        mkdirSync(directory, { recursive: true });
        dirEnsured = true;
        file = openSync(temporaryPath, 'wx');
      } else {
        throw error;
      }
    }
    const payload = `${encoded.json}\n`;
    const ioStart = onIoWrite ? process.hrtime.bigint() : 0n;
    try {
      try {
        writeFileSync(file, payload);
      } finally {
        closeSync(file);
      }
      if (exclusive) linkSync(temporaryPath, statePath);
      else renameSync(temporaryPath, statePath);
    } catch (error) {
      dirEnsured = false;
      rmSync(temporaryPath, { force: true });
      throw error;
    }
    if (onIoWrite) {
      onIoWrite({
        target: 'checkpoint',
        kind: exclusive ? 'create' : 'commit',
        bytes: encoded.bytes,
        durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
        rotated: false,
      });
    }
    current = next;
    currentMeta = encoded.meta;
    if (encoded.nextCache !== null) fieldJsonCache = encoded.nextCache;
    if (exclusive) {
      try { rmSync(temporaryPath, { force: true }); } catch (error) {
        console.warn(`Could not remove temporary body checkpoint at ${temporaryPath}`, error);
      }
    }
  }

  function commit(next, { reserveForAction = false } = {}) {
    const pruned = prune(next);
    const limitBytes = reserveForAction ? maxCheckpointBytes - actionReserveBytes : maxCheckpointBytes;
    write(pruned, { limitBytes });
  }

  function create(next) {
    write(migrateCheckpoint(next, statePath), { exclusive: true });
  }

  function ackNotification(id) {
    const notifications = current.notifications.filter((notification) => notification.id !== id);
    const acked = notifications.length !== current.notifications.length;
    if (acked) commit({ ...current, notifications });
    return { id, acked };
  }

  return {
    load,
    prune,
    create,
    commit,
    ackNotification,
    get current() { return current; },
  };
}
