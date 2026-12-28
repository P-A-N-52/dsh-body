import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isPlainObject as isRecord } from '../json-safe.js';
import { writeTextAtomically } from '../lib/atomic-write.js';

const defaultMaxStateEntries = 500;
const defaultMaxNotificationEntries = 500;
const defaultMaxStateCacheBytes = 16 * 1024 * 1024;
const NEWLINE_BYTE = 0x0a;
const COMMA_BYTE = 0x2c;
const ENTRIES_PREFIX = Buffer.from('{"entries":[');
const ENTRIES_SUFFIX = Buffer.from(']}');
const EMPTY_ENTRIES_JSON = Buffer.from('{"entries":[]}');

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
  if (nextParts) {
    for (const partId in nextParts) {
      if (!Object.hasOwn(nextParts, partId)) continue;
      const nextPart = nextParts[partId];
      const hasPrev = Boolean(prevParts && Object.hasOwn(prevParts, partId));
      const prevPart = hasPrev ? prevParts[partId] : undefined;
      if (hasPrev && Object.is(prevPart, nextPart)) continue;
      if (!isRecord(prevPart) || !isRecord(nextPart)) {
        if (!jsonValuesEqual(prevPart, nextPart)) {
          changed[partId] = nextPart;
        }
        continue;
      }
      let partDiff = null;
      for (const field in nextPart) {
        if (!Object.hasOwn(nextPart, field)) continue;
        const value = nextPart[field];
        if (!Object.hasOwn(prevPart, field) || !jsonValuesEqual(prevPart[field], value)) {
          if (partDiff === null) partDiff = {};
          partDiff[field] = value;
        }
      }
      for (const field in prevPart) {
        if (!Object.hasOwn(prevPart, field)) continue;
        if (!Object.hasOwn(nextPart, field)) {
          if (partDiff === null) partDiff = {};
          partDiff[field] = null;
        }
      }
      if (partDiff !== null) {
        changed[partId] = partDiff;
      }
    }
  }
  if (prevParts) {
    for (const partId in prevParts) {
      if (!Object.hasOwn(prevParts, partId)) continue;
      if (!nextParts || !Object.hasOwn(nextParts, partId)) {
        changed[partId] = null;
      }
    }
  }
  return changed;
}

function hasOwnKeys(object) {
  for (const key in object) {
    if (Object.hasOwn(object, key)) return true;
  }
  return false;
}

function scanNonEmptyLineSpans(rawBuf) {
  const spans = [];
  const len = rawBuf.length;
  let pos = 0;
  while (pos < len) {
    const nl = rawBuf.indexOf(NEWLINE_BYTE, pos);
    const end = nl === -1 ? len : nl;
    if (end > pos) {
      spans.push(pos, end);
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return spans;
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
  maxStateCacheBytes = defaultMaxStateCacheBytes,
  immutableSnapshots = false,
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
  if (!Number.isInteger(maxStateCacheBytes) || maxStateCacheBytes < 0) {
    throw new TypeError('maxStateCacheBytes must be a non-negative integer');
  }

  const logDir = resolveBodyLogDir(statePath);
  const stateHistoryPath = join(logDir, 'state-history.jsonl');
  const notificationHistoryPath = join(logDir, 'notification-history.json');
  const historyErrors = { state: null, notifications: null };
  // 默认 500 条要到 1000 行才轮转截回 500：条数上限必须取 2 * maxStateEntries，
  // 否则 501..999 行期间 limit=800 会错误截断；同时以 maxStateCacheBytes 兜底字节上限，
  // 超范围查询或轮转一律回退读取磁盘文件。
  const maxCachedStateEntries = maxStateEntries * 2;

  let logDirEnsured = false;
  let baselineSnapshot = null;
  let stateLineCount = null;
  let notificationHistory = null;
  const notificationById = new Map();
  const notificationIdByMessageId = new Map();

  let cacheValid = false;
  let cacheCompleteFromStart = false;
  let cacheEndsWithNewline = true;
  let cacheDev = null;
  let cacheIno = null;
  let cacheSize = null;
  let cacheMtimeNs = null;
  let cacheLines = [];
  let cacheLineBytes = [];
  let cacheHead = 0;
  let cacheBytes = 0;
  let cacheTrustedFromIndex = 0;
  let cacheHits = 0;
  let diskFallbacks = 0;

  function liveCacheCount() {
    return cacheLines.length - cacheHead;
  }

  function compactCacheIfNeeded() {
    if (cacheHead > 64 && cacheHead * 2 >= cacheLines.length) {
      cacheLines = cacheLines.slice(cacheHead);
      cacheLineBytes = cacheLineBytes.slice(cacheHead);
      cacheTrustedFromIndex = Math.max(0, cacheTrustedFromIndex - cacheHead);
      cacheHead = 0;
    }
  }

  function invalidateStateCache({ resetLineCount = false } = {}) {
    cacheValid = false;
    cacheCompleteFromStart = false;
    cacheEndsWithNewline = true;
    cacheDev = null;
    cacheIno = null;
    cacheSize = null;
    cacheMtimeNs = null;
    cacheLines = [];
    cacheLineBytes = [];
    cacheHead = 0;
    cacheBytes = 0;
    cacheTrustedFromIndex = 0;
    if (resetLineCount) stateLineCount = null;
  }

  function evictCacheToBudget() {
    while (
      cacheHead < cacheLines.length
      && (liveCacheCount() > maxCachedStateEntries || cacheBytes > maxStateCacheBytes)
    ) {
      cacheBytes -= cacheLineBytes[cacheHead];
      cacheLines[cacheHead] = null;
      cacheLineBytes[cacheHead] = 0;
      cacheHead += 1;
      cacheCompleteFromStart = false;
    }
    if (cacheHead === cacheLines.length) {
      cacheLines = [];
      cacheLineBytes = [];
      cacheHead = 0;
      cacheBytes = 0;
      cacheTrustedFromIndex = 0;
    } else {
      compactCacheIfNeeded();
    }
  }

  function safeStatStateHistory() {
    try {
      return statSync(stateHistoryPath, { bigint: true });
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
      throw error;
    }
  }

  function isCacheMatchingStat(stat) {
    return cacheValid
      && stat !== null
      && stat.isFile()
      && stat.dev === cacheDev
      && stat.ino === cacheIno
      && stat.size === cacheSize
      && stat.mtimeNs === cacheMtimeNs;
  }

  function readStateHistoryFromDisk() {
    let fd;
    try {
      fd = openSync(stateHistoryPath, 'r');
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
      throw error;
    }
    let stat;
    let rawBuf;
    try {
      stat = fstatSync(fd, { bigint: true });
      rawBuf = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
    const spans = scanNonEmptyLineSpans(rawBuf);
    const stableStat = stat.isFile() && stat.size === BigInt(rawBuf.length) ? stat : null;
    return { rawBuf, spans, stat: stableStat };
  }

  function populateCacheFromSpans(rawBuf, spans, stat, { trusted = false } = {}) {
    const totalLines = spans.length / 2;
    const selectedIndices = [];
    let selectedBytes = 0;
    for (let i = totalLines - 1; i >= 0 && selectedIndices.length < maxCachedStateEntries; i -= 1) {
      const start = spans[i * 2];
      const end = spans[i * 2 + 1];
      const lineLen = (end - start) + 1;
      if (selectedBytes + lineLen > maxStateCacheBytes) break;
      selectedIndices.push(i);
      selectedBytes += lineLen;
    }
    const lines = new Array(selectedIndices.length);
    const bytes = new Array(selectedIndices.length);
    for (let j = 0; j < selectedIndices.length; j += 1) {
      const lineIdx = selectedIndices[selectedIndices.length - 1 - j];
      const start = spans[lineIdx * 2];
      const end = spans[lineIdx * 2 + 1];
      lines[j] = rawBuf.toString('utf8', start, end);
      bytes[j] = (end - start) + 1;
    }
    cacheLines = lines;
    cacheLineBytes = bytes;
    cacheHead = 0;
    cacheBytes = selectedBytes;
    cacheCompleteFromStart = selectedIndices.length === totalLines;
    cacheEndsWithNewline = rawBuf.length === 0 || rawBuf[rawBuf.length - 1] === NEWLINE_BYTE;
    cacheTrustedFromIndex = trusted ? 0 : lines.length;
    cacheDev = stat.dev;
    cacheIno = stat.ino;
    cacheSize = stat.size;
    cacheMtimeNs = stat.mtimeNs;
    cacheValid = true;
  }

  function recordHistory(stream, record, required = false) {
    try {
      return record();
    } catch (error) {
      if (stream === 'state') {
        logDirEnsured = false;
        invalidateStateCache({ resetLineCount: true });
      }
      historyErrors[stream] = { atWallTimeMs: now(), message: error.message };
      console.error(`Body history write failed (${stream})`, error);
      if (required) throw error;
    }
  }

  function captureBaseline(snapshot) {
    if (!isRecord(snapshot)) return null;
    return immutableSnapshots ? snapshot : structuredClone(snapshot);
  }

  function seedBaseline(snapshot) {
    baselineSnapshot = captureBaseline(snapshot);
  }

  function ensureStateLineCount() {
    if (stateLineCount !== null) return;
    const loaded = readStateHistoryFromDisk();
    if (!loaded) {
      invalidateStateCache();
      stateLineCount = 0;
      return;
    }
    const { rawBuf, spans, stat } = loaded;
    stateLineCount = spans.length / 2;
    if (stat !== null) {
      populateCacheFromSpans(rawBuf, spans, stat);
    } else {
      invalidateStateCache();
    }
  }

  function trimStateHistoryIfNeeded() {
    if (stateLineCount < maxStateEntries * 2) return;
    const ioStart = onIoWrite ? process.hrtime.bigint() : 0n;
    const liveCount = liveCacheCount();
    if (cacheValid && liveCount >= maxStateEntries) {
      const retainedStart = cacheLines.length - maxStateEntries;
      const retainedLines = cacheLines.slice(retainedStart);
      const retainedBytesArr = cacheLineBytes.slice(retainedStart);
      const nextTrustedFromIndex = Math.max(0, cacheTrustedFromIndex - retainedStart);
      let totalBytes = 0;
      for (let i = 0; i < retainedBytesArr.length; i += 1) {
        totalBytes += retainedBytesArr[i];
      }
      const outBuf = Buffer.allocUnsafe(totalBytes);
      let offset = 0;
      for (let i = 0; i < retainedLines.length; i += 1) {
        offset += outBuf.write(retainedLines[i], offset, 'utf8');
        outBuf[offset] = NEWLINE_BYTE;
        offset += 1;
      }
      writeTextAtomically(stateHistoryPath, outBuf);
      stateLineCount = retainedLines.length;
      const postStat = safeStatStateHistory();
      if (postStat !== null && postStat.isFile() && postStat.size === BigInt(outBuf.length)) {
        cacheLines = retainedLines;
        cacheLineBytes = retainedBytesArr;
        cacheHead = 0;
        cacheBytes = totalBytes;
        cacheCompleteFromStart = true;
        cacheEndsWithNewline = true;
        cacheTrustedFromIndex = nextTrustedFromIndex;
        cacheDev = postStat.dev;
        cacheIno = postStat.ino;
        cacheSize = postStat.size;
        cacheMtimeNs = postStat.mtimeNs;
        cacheValid = true;
        evictCacheToBudget();
      } else {
        invalidateStateCache();
      }
      if (onIoWrite) {
        onIoWrite({
          target: 'state-history',
          kind: 'rotate',
          bytes: outBuf.length,
          durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
          rotated: true,
          retainedLines: retainedLines.length,
        });
      }
      return;
    }

    diskFallbacks += 1;
    const loaded = readStateHistoryFromDisk();
    const spans = loaded ? loaded.spans : [];
    const totalLines = spans.length / 2;
    const retainedCount = Math.min(totalLines, maxStateEntries);
    const startLine = totalLines - retainedCount;
    let totalBytes = 0;
    for (let i = startLine; i < totalLines; i += 1) {
      totalBytes += (spans[i * 2 + 1] - spans[i * 2]) + 1;
    }
    const outBuf = Buffer.allocUnsafe(totalBytes);
    const retainedSpans = new Array(retainedCount * 2);
    let offset = 0;
    for (let i = 0; i < retainedCount; i += 1) {
      const spanIdx = (startLine + i) * 2;
      const start = spans[spanIdx];
      const end = spans[spanIdx + 1];
      const len = end - start;
      retainedSpans[i * 2] = offset;
      retainedSpans[i * 2 + 1] = offset + len;
      loaded.rawBuf.copy(outBuf, offset, start, end);
      outBuf[offset + len] = NEWLINE_BYTE;
      offset += len + 1;
    }
    writeTextAtomically(stateHistoryPath, outBuf);
    stateLineCount = retainedCount;
    const postStat = safeStatStateHistory();
    if (postStat !== null && postStat.isFile() && postStat.size === BigInt(outBuf.length)) {
      populateCacheFromSpans(outBuf, retainedSpans, postStat);
    } else {
      invalidateStateCache();
    }
    if (onIoWrite) {
      onIoWrite({
        target: 'state-history',
        kind: 'rotate',
        bytes: outBuf.length,
        durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
        rotated: true,
        retainedLines: retainedCount,
      });
    }
  }

  function recordStateCommit(checkpoint, { reason = 'heartbeat', actionIds = [] } = {}) {
    const snapshot = checkpoint?.snapshot;
    if (!isRecord(snapshot) || !isRecord(snapshot.parts)) return false;

    const isInitial = baselineSnapshot === null;
    const changedParts = isInitial
      ? snapshot.parts
      : diffParts(baselineSnapshot.parts, snapshot.parts);
    const hasPartChanges = hasOwnKeys(changedParts);
    const hasActions = Array.isArray(actionIds) && actionIds.length > 0;

    if (!isInitial && !hasPartChanges && !hasActions) {
      baselineSnapshot = captureBaseline(snapshot);
      return false;
    }

    const entry = {
      timestampWallTimeMs: now(),
      reason,
      simulatedSeconds: snapshot.simulatedSeconds,
      wallTimeMs: checkpoint.wallTimeMs,
      actionIds: Array.isArray(actionIds) ? actionIds : [],
      changedParts,
    };

    if (cacheValid) {
      const preStat = safeStatStateHistory();
      if (!isCacheMatchingStat(preStat)) {
        invalidateStateCache({ resetLineCount: true });
      }
    }
    ensureStateLineCount();
    if (!logDirEnsured) {
      mkdirSync(logDir, { recursive: true });
      logDirEnsured = true;
    }
    const rawLine = JSON.stringify(entry);
    const lineText = `${rawLine}\n`;
    const lineByteLength = Buffer.byteLength(lineText, 'utf8');
    const prevValid = cacheValid && cacheEndsWithNewline;
    const prevDev = cacheDev;
    const prevIno = cacheIno;
    const prevSize = cacheSize;
    const wasEmptyBeforeAppend = stateLineCount === 0 && !cacheValid;
    const ioStart = onIoWrite ? process.hrtime.bigint() : 0n;
    try {
      appendFileSync(stateHistoryPath, lineText, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        logDirEnsured = false;
        invalidateStateCache({ resetLineCount: true });
        mkdirSync(logDir, { recursive: true });
        logDirEnsured = true;
        appendFileSync(stateHistoryPath, lineText, 'utf8');
      } else {
        throw error;
      }
    }
    if (onIoWrite) {
      onIoWrite({
        target: 'state-history',
        kind: 'append',
        bytes: lineByteLength,
        durationMs: Number(process.hrtime.bigint() - ioStart) / 1e6,
        rotated: false,
      });
    }
    const postStat = safeStatStateHistory();
    const lineBytesBig = BigInt(lineByteLength);
    if (postStat !== null && postStat.isFile()) {
      if (
        prevValid
        && postStat.dev === prevDev
        && postStat.ino === prevIno
        && postStat.size === prevSize + lineBytesBig
      ) {
        cacheLines.push(rawLine);
        cacheLineBytes.push(lineByteLength);
        cacheBytes += lineByteLength;
        cacheSize = postStat.size;
        cacheMtimeNs = postStat.mtimeNs;
        evictCacheToBudget();
      } else if (wasEmptyBeforeAppend && postStat.size === lineBytesBig) {
        cacheLines = [rawLine];
        cacheLineBytes = [lineByteLength];
        cacheHead = 0;
        cacheBytes = lineByteLength;
        cacheCompleteFromStart = true;
        cacheEndsWithNewline = true;
        cacheTrustedFromIndex = 0;
        cacheDev = postStat.dev;
        cacheIno = postStat.ino;
        cacheSize = postStat.size;
        cacheMtimeNs = postStat.mtimeNs;
        cacheValid = true;
        evictCacheToBudget();
      } else {
        invalidateStateCache({ resetLineCount: true });
      }
    } else {
      invalidateStateCache({ resetLineCount: true });
    }
    if (stateLineCount !== null) {
      stateLineCount += 1;
    } else {
      ensureStateLineCount();
    }
    baselineSnapshot = captureBaseline(snapshot);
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
    let anyValid = false;
    for (const notification of notifications) {
      if (!isRecord(notification) || typeof notification.id !== 'string' || !notification.id) continue;
      upsertNotificationEntry(notification);
      anyValid = true;
    }
    if (anyValid) flushNotificationHistory();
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
    const stat = safeStatStateHistory();
    if (stat === null) {
      invalidateStateCache({ resetLineCount: true });
      return [];
    }
    const liveCount = liveCacheCount();
    if (isCacheMatchingStat(stat) && (cacheCompleteFromStart || resolvedLimit <= liveCount)) {
      cacheHits += 1;
      const count = Math.min(resolvedLimit, liveCount);
      const startIdx = cacheLines.length - count;
      const result = new Array(count);
      for (let i = 0; i < count; i += 1) {
        result[i] = JSON.parse(cacheLines[startIdx + i]);
      }
      return result;
    }

    diskFallbacks += 1;
    const loaded = readStateHistoryFromDisk();
    if (!loaded) {
      invalidateStateCache({ resetLineCount: true });
      return [];
    }
    const { rawBuf, spans, stat: stableStat } = loaded;
    const totalLines = spans.length / 2;
    stateLineCount = totalLines;
    if (stableStat !== null) {
      populateCacheFromSpans(rawBuf, spans, stableStat);
    } else {
      invalidateStateCache();
    }
    const count = Math.min(resolvedLimit, totalLines);
    const startLine = totalLines - count;
    const result = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const spanIdx = (startLine + i) * 2;
      result[i] = JSON.parse(rawBuf.toString('utf8', spans[spanIdx], spans[spanIdx + 1]));
    }
    return result;
  }

  function getStateHistoryJson({ limit } = {}) {
    const resolvedLimit = normalizeLimit(limit, maxStateEntries);
    const stat = safeStatStateHistory();
    if (stat === null) {
      invalidateStateCache({ resetLineCount: true });
      return EMPTY_ENTRIES_JSON;
    }
    const liveCount = liveCacheCount();
    if (isCacheMatchingStat(stat) && (cacheCompleteFromStart || resolvedLimit <= liveCount)) {
      const count = Math.min(resolvedLimit, liveCount);
      if (count === 0) {
        cacheHits += 1;
        return EMPTY_ENTRIES_JSON;
      }
      const startIdx = cacheLines.length - count;
      if (startIdx >= cacheTrustedFromIndex) {
        cacheHits += 1;
        let totalBytes = ENTRIES_PREFIX.length + ENTRIES_SUFFIX.length + (count - 1);
        for (let i = startIdx; i < cacheLines.length; i += 1) {
          totalBytes += cacheLineBytes[i] - 1;
        }
        const out = Buffer.allocUnsafe(totalBytes);
        let offset = ENTRIES_PREFIX.copy(out, 0);
        for (let i = startIdx; i < cacheLines.length; i += 1) {
          if (i > startIdx) {
            out[offset] = COMMA_BYTE;
            offset += 1;
          }
          offset += out.write(cacheLines[i], offset, 'utf8');
        }
        ENTRIES_SUFFIX.copy(out, offset);
        return out;
      }
    }
    return null;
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
    getStateHistoryJson,
    getNotificationHistory,
    getStateCacheStats: () => ({
      valid: cacheValid,
      completeFromStart: cacheCompleteFromStart,
      cachedEntries: liveCacheCount(),
      cachedBytes: cacheBytes,
      maxCachedEntries: maxCachedStateEntries,
      maxCacheBytes: maxStateCacheBytes,
      cacheHits,
      diskFallbacks,
    }),
    getErrors: () => structuredClone(historyErrors),
  };
}
