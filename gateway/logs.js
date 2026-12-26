import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isPlainObject as isRecord } from '../json-safe.js';
import { writeTextAtomically } from '../lib/atomic-write.js';

const defaultMaxStateEntries = 500;
const defaultMaxNotificationEntries = 500;

export function resolveBodyLogDir(statePath) {
  const absoluteStatePath = resolve(statePath);
  return join(dirname(absoluteStatePath), 'logs', 'by-state', basename(absoluteStatePath));
}

export function jsonValuesEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!jsonValuesEqual(left[index], right[index])) return false;
    }
    return true;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !jsonValuesEqual(left[key], right[key])) return false;
  }
  return true;
}

function diffParts(prevParts, nextParts) {
  const changed = {};
  for (const [partId, nextPart] of Object.entries(nextParts ?? {})) {
    const prevPart = prevParts && Object.hasOwn(prevParts, partId) ? prevParts[partId] : undefined;
    if (!isRecord(prevPart) || !isRecord(nextPart)) {
      if (!jsonValuesEqual(prevPart, nextPart)) {
        changed[partId] = structuredClone(nextPart);
      }
      continue;
    }
    const partDiff = {};
    for (const [field, value] of Object.entries(nextPart)) {
      if (!Object.hasOwn(prevPart, field) || !jsonValuesEqual(prevPart[field], value)) {
        partDiff[field] = structuredClone(value);
      }
    }
    for (const field of Object.keys(prevPart)) {
      if (!Object.hasOwn(nextPart, field)) {
        partDiff[field] = null;
      }
    }
    if (Object.keys(partDiff).length > 0) {
      changed[partId] = partDiff;
    }
  }
  for (const partId of Object.keys(prevParts ?? {})) {
    if (!nextParts || !Object.hasOwn(nextParts, partId)) {
      changed[partId] = null;
    }
  }
  return changed;
}

function emptyNotificationHistory() {
  return { schemaVersion: 1, entries: [] };
}

function normalizeLimit(limit, fallback) {
  if (limit === undefined || limit === null) return fallback;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError('limit must be a positive integer');
  }
  return limit;
}

export function createBodyLogStore({
  statePath,
  now = Date.now,
  maxStateEntries = defaultMaxStateEntries,
  maxNotificationEntries = defaultMaxNotificationEntries,
  telemetry = null,
}) {
  const onIoWrite = typeof telemetry?.onIoWrite === 'function' ? telemetry.onIoWrite : null;
  if (typeof statePath !== 'string' || !statePath) {
    throw new TypeError('statePath is required');
  }
  if (!Number.isInteger(maxStateEntries) || maxStateEntries < 1) {
    throw new TypeError('maxStateEntries must be a positive integer');
  }
  if (!Number.isInteger(maxNotificationEntries) || maxNotificationEntries < 1) {
    throw new TypeError('maxNotificationEntries must be a positive integer');
  }

  const logDir = resolveBodyLogDir(statePath);
  const stateHistoryPath = join(logDir, 'state-history.jsonl');
  const notificationHistoryPath = join(logDir, 'notification-history.json');
  const historyErrors = { state: null, notifications: null };

  let baselineSnapshot = null;
  let stateLineCount = null;
  let notificationHistory = null;
  const notificationById = new Map();
  const notificationIdByMessageId = new Map();

  function recordHistory(stream, record, required = false) {
    try {
      return record();
    } catch (error) {
      historyErrors[stream] = { atWallTimeMs: now(), message: error.message };
      console.error(`Body history write failed (${stream})`, error);
      if (required) throw error;
    }
  }

  function seedBaseline(snapshot) {
    baselineSnapshot = isRecord(snapshot) ? structuredClone(snapshot) : null;
  }

  function ensureStateLineCount() {
    if (stateLineCount !== null) return;
    if (!existsSync(stateHistoryPath)) {
      stateLineCount = 0;
      return;
    }
    const raw = readFileSync(stateHistoryPath, 'utf8');
    stateLineCount = raw ? raw.split('\n').filter(Boolean).length : 0;
  }

  function trimStateHistoryIfNeeded() {
    if (stateLineCount < maxStateEntries * 2) return;
    const ioStart = onIoWrite ? process.hrtime.bigint() : 0n;
    const raw = readFileSync(stateHistoryPath, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    const trimmed = lines.slice(-maxStateEntries);
    const outText = trimmed.length ? `${trimmed.join('\n')}\n` : '';
    writeTextAtomically(stateHistoryPath, outText);
    stateLineCount = trimmed.length;
    if (onIoWrite) {
      onIoWrite({
        target: 'state-history',
        kind: 'rotate',
        bytes: Buffer.byteLength(outText, 'utf8'),
        durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
        rotated: true,
        retainedLines: trimmed.length,
      });
    }
  }

  function recordStateCommit(checkpoint, { reason = 'heartbeat', actionIds = [] } = {}) {
    const snapshot = checkpoint?.snapshot;
    if (!isRecord(snapshot) || !isRecord(snapshot.parts)) return false;

    const isInitial = baselineSnapshot === null;
    const changedParts = isInitial
      ? structuredClone(snapshot.parts)
      : diffParts(baselineSnapshot.parts, snapshot.parts);
    const hasPartChanges = Object.keys(changedParts).length > 0;
    const hasActions = Array.isArray(actionIds) && actionIds.length > 0;

    if (!isInitial && !hasPartChanges && !hasActions) {
      baselineSnapshot = structuredClone(snapshot);
      return false;
    }

    const entry = {
      timestampWallTimeMs: now(),
      reason,
      simulatedSeconds: snapshot.simulatedSeconds,
      wallTimeMs: checkpoint.wallTimeMs,
      actionIds: Array.isArray(actionIds) ? [...actionIds] : [],
      changedParts,
    };

    ensureStateLineCount();
    mkdirSync(dirname(stateHistoryPath), { recursive: true });
    const line = `${JSON.stringify(entry)}\n`;
    const ioStart = onIoWrite ? process.hrtime.bigint() : 0n;
    appendFileSync(stateHistoryPath, line, 'utf8');
    if (onIoWrite) {
      onIoWrite({
        target: 'state-history',
        kind: 'append',
        bytes: Buffer.byteLength(line, 'utf8'),
        durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
        rotated: false,
      });
    }
    stateLineCount += 1;
    baselineSnapshot = structuredClone(snapshot);
    trimStateHistoryIfNeeded();
    historyErrors.state = null;
    return true;
  }

  function rebuildNotificationIndices() {
    notificationById.clear();
    notificationIdByMessageId.clear();
    for (const entry of notificationHistory.entries) {
      notificationById.set(entry.id, entry);
      if (typeof entry.messageId === 'string' && entry.messageId) {
        notificationIdByMessageId.set(entry.messageId, entry.id);
      }
    }
  }

  function ensureNotificationHistoryLoaded() {
    if (notificationHistory !== null) return;
    try {
      const parsed = JSON.parse(readFileSync(notificationHistoryPath, 'utf8'));
      const entries = Array.isArray(parsed?.entries)
        ? parsed.entries.filter((entry) => isRecord(entry) && typeof entry.id === 'string' && entry.id)
        : [];
      notificationHistory = {
        schemaVersion: 1,
        entries: entries.slice(-maxNotificationEntries),
      };
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      notificationHistory = emptyNotificationHistory();
    }
    rebuildNotificationIndices();
  }

  function flushNotificationHistory() {
    if (notificationHistory.entries.length > maxNotificationEntries) {
      notificationHistory.entries = notificationHistory.entries.slice(-maxNotificationEntries);
      rebuildNotificationIndices();
    }
    try {
      const text = `${JSON.stringify(notificationHistory, null, 2)}\n`;
      const ioStart = onIoWrite ? process.hrtime.bigint() : 0n;
      writeTextAtomically(notificationHistoryPath, text);
      if (onIoWrite) {
        onIoWrite({
          target: 'notification-history',
          kind: 'rewrite',
          bytes: Buffer.byteLength(text, 'utf8'),
          durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
          rotated: false,
        });
      }
      historyErrors.notifications = null;
    } catch (error) {
      // Reload the last committed history and indices before serving reads or retries.
      notificationHistory = null;
      throw error;
    }
  }

  function upsertNotificationEntry(source) {
    let entry = notificationById.get(source.id);
    if (!entry) {
      entry = {
        id: source.id,
        mode: source.mode === 'wake' || source.mode === 'context' ? source.mode : null,
        sessionId: typeof source.sessionId === 'string' ? source.sessionId : null,
        text: typeof source.text === 'string' ? source.text : null,
        createdAtSimulatedSeconds: Number.isSafeInteger(source.createdAtSimulatedSeconds)
          ? source.createdAtSimulatedSeconds
          : null,
        createdAtWallTimeMs: Number.isSafeInteger(source.createdAtWallTimeMs)
          ? source.createdAtWallTimeMs
          : null,
        status: 'queued',
        messageId: null,
        ackedAtWallTimeMs: null,
        insertedAtWallTimeMs: null,
      };
      notificationHistory.entries.push(entry);
      notificationById.set(entry.id, entry);
    } else {
      if (entry.mode === null && (source.mode === 'wake' || source.mode === 'context')) {
        entry.mode = source.mode;
      }
      if (entry.sessionId === null && typeof source.sessionId === 'string') {
        entry.sessionId = source.sessionId;
      }
      if (entry.text === null && typeof source.text === 'string') {
        entry.text = source.text;
      }
      if (entry.createdAtSimulatedSeconds === null && Number.isSafeInteger(source.createdAtSimulatedSeconds)) {
        entry.createdAtSimulatedSeconds = source.createdAtSimulatedSeconds;
      }
      if (entry.createdAtWallTimeMs === null && Number.isSafeInteger(source.createdAtWallTimeMs)) {
        entry.createdAtWallTimeMs = source.createdAtWallTimeMs;
      }
    }
    return entry;
  }

  function recordNotificationsQueued(notifications) {
    if (!Array.isArray(notifications) || notifications.length === 0) return;
    ensureNotificationHistoryLoaded();
    for (const notification of notifications) {
      if (!isRecord(notification) || typeof notification.id !== 'string' || !notification.id) continue;
      upsertNotificationEntry(notification);
    }
    flushNotificationHistory();
  }

  function recordNotificationAck(
    notificationSnapshot,
    { messageId = null, ackedAtWallTimeMs = now(), insertedAtWallTimeMs = null } = {},
  ) {
    if (!isRecord(notificationSnapshot) || typeof notificationSnapshot.id !== 'string' || !notificationSnapshot.id) {
      return null;
    }
    ensureNotificationHistoryLoaded();
    const entry = upsertNotificationEntry(notificationSnapshot);
    if (typeof messageId === 'string' && messageId) {
      entry.messageId = messageId;
      notificationIdByMessageId.set(messageId, entry.id);
    }
    if (entry.ackedAtWallTimeMs === null && Number.isSafeInteger(ackedAtWallTimeMs) && ackedAtWallTimeMs >= 0) {
      entry.ackedAtWallTimeMs = ackedAtWallTimeMs;
    }
    if (
      entry.insertedAtWallTimeMs === null
      && Number.isSafeInteger(insertedAtWallTimeMs)
      && insertedAtWallTimeMs >= 0
    ) {
      entry.insertedAtWallTimeMs = insertedAtWallTimeMs;
    }
    entry.status = entry.insertedAtWallTimeMs !== null ? 'inserted' : 'acked';
    flushNotificationHistory();
    return structuredClone(entry);
  }

  function recordNotificationInserted({
    messageId = null,
    notificationId = null,
    insertedAtWallTimeMs = now(),
  } = {}) {
    ensureNotificationHistoryLoaded();
    const resolvedNotificationId = (typeof notificationId === 'string' && notificationId)
      ? notificationId
      : (typeof messageId === 'string' && messageId ? notificationIdByMessageId.get(messageId) ?? null : null);

    // messageId 在内存中只有 recordNotificationAck 一个写入点，且与索引同步更新；
    // 磁盘加载/截断/写盘失败三条路径都经 rebuildNotificationIndices 全量重建，
    // 不存在 entries 命中而索引缺失的状态，无需线性扫描回退。
    const entry = resolvedNotificationId ? notificationById.get(resolvedNotificationId) ?? null : null;
    if (!entry) {
      return {
        matched: false,
        notificationId: resolvedNotificationId,
        messageId: typeof messageId === 'string' && messageId ? messageId : null,
        insertedAtWallTimeMs: null,
      };
    }

    const alreadyInserted = entry.status === 'inserted' && entry.insertedAtWallTimeMs !== null;
    if (!alreadyInserted) {
      entry.insertedAtWallTimeMs = Number.isSafeInteger(insertedAtWallTimeMs) && insertedAtWallTimeMs >= 0
        ? insertedAtWallTimeMs
        : now();
      entry.status = 'inserted';
      flushNotificationHistory();
    }
    return {
      matched: true,
      alreadyInserted,
      notificationId: entry.id,
      messageId: entry.messageId,
      insertedAtWallTimeMs: entry.insertedAtWallTimeMs,
    };
  }

  function getStateHistory({ limit } = {}) {
    const resolvedLimit = normalizeLimit(limit, maxStateEntries);
    if (!existsSync(stateHistoryPath)) return [];
    const lines = readFileSync(stateHistoryPath, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-resolvedLimit).map((line) => JSON.parse(line));
  }

  function getNotificationHistory({ limit } = {}) {
    const resolvedLimit = normalizeLimit(limit, maxNotificationEntries);
    ensureNotificationHistoryLoaded();
    return structuredClone(notificationHistory.entries.slice(-resolvedLimit));
  }

  return {
    stateHistoryPath,
    notificationHistoryPath,
    seedBaseline,
    recordStateCommit: (...args) => recordHistory('state', () => recordStateCommit(...args)),
    recordNotificationsQueued: (notifications) => recordHistory('notifications', () => recordNotificationsQueued(notifications)),
    recordNotificationAck: (...args) => recordHistory('notifications', () => recordNotificationAck(...args)),
    recordNotificationInserted: (receipt) => recordHistory('notifications', () => recordNotificationInserted(receipt), true),
    getStateHistory,
    getNotificationHistory,
    getErrors: () => structuredClone(historyErrors),
  };
}
