import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { isPlainObject as isRecord } from '../json-safe.js';

export const BINDING_MODES = Object.freeze(['manual', 'folder-latest', 'fixed-session']);

function fail(message) {
  throw new TypeError(message);
}

function isHostObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireExistingFolder(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail(`${label} must be a nonempty absolute directory path`);
  }
  const raw = value.trim();
  if (!isAbsolute(raw)) fail(`${label} must be an absolute path: ${raw}`);
  let canonical;
  try {
    canonical = realpathSync(raw);
  } catch {
    fail(`${label} must be an existing directory: ${raw}`);
  }
  let stats;
  try {
    stats = statSync(canonical);
  } catch {
    fail(`${label} must be an existing directory: ${raw}`);
  }
  if (!stats.isDirectory()) fail(`${label} must be a directory: ${raw}`);
  return canonical;
}

export function canonicalFolderPath(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || !isAbsolute(raw)) return null;
  try {
    return realpathSync(raw);
  } catch {
    return resolve(raw);
  }
}

export function resolveExplicitSessionTarget(sessionId, sessions) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
  const normalized = sessionId.trim();
  if (isRecord(sessions) && Object.hasOwn(sessions, normalized)
    && typeof sessions[normalized] === 'string') {
    return sessions[normalized];
  }
  const prefixRules = Object.keys(sessions ?? {})
    .filter((pattern) => pattern.endsWith('*') && Object.hasOwn(sessions, pattern))
    .sort((a, b) => b.length - a.length);
  for (const pattern of prefixRules) {
    if (normalized.startsWith(pattern.slice(0, -1)) && typeof sessions[pattern] === 'string') {
      return sessions[pattern];
    }
  }
  return null;
}

function normalizePolicy(raw, label) {
  if (raw === undefined) return { mode: 'manual', folderPath: null, sessionId: null };
  if (!isRecord(raw)) fail(`${label} must be an object`);
  const mode = raw.mode === undefined ? 'manual' : raw.mode;
  if (typeof mode !== 'string' || !BINDING_MODES.includes(mode)) {
    fail(`${label}.mode must be one of ${BINDING_MODES.join(' / ')}`);
  }
  const hasSession = raw.sessionId !== undefined && raw.sessionId !== null;
  const hasFolder = raw.folderPath !== undefined && raw.folderPath !== null;
  if (mode === 'manual') {
    if (hasSession) fail(`${label}.sessionId is not allowed in manual mode`);
    if (hasFolder) fail(`${label}.folderPath is not allowed in manual mode`);
    return { mode: 'manual', folderPath: null, sessionId: null };
  }
  if (mode === 'fixed-session') {
    if (hasFolder) fail(`${label}.folderPath is not allowed in fixed-session mode`);
    if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim()) {
      fail(`${label}.sessionId must be a nonempty string in fixed-session mode`);
    }
    return { mode: 'fixed-session', folderPath: null, sessionId: raw.sessionId.trim() };
  }
  if (hasSession) fail(`${label}.sessionId is not allowed in folder-latest mode`);
  return {
    mode: 'folder-latest',
    folderPath: hasFolder ? requireExistingFolder(raw.folderPath, `${label}.folderPath`) : null,
    sessionId: null,
  };
}

/**
 * 解析 DSH 插件配置中的 `binding`（及 `binding.perBody`）。省略 `binding` 时保持
 * 历史手动绑定（manual）默认；非法配置在启动 Gateway 前抛 TypeError。
 */
export function resolveDshBindingConfig(config, {
  specs = [],
  hasBodiesConfig = false,
  sessions = {},
} = {}) {
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new TypeError('resolveDshBindingConfig requires at least one body spec');
  }
  const bindingRaw = config?.binding;
  if (bindingRaw !== undefined && bindingRaw !== null && !isRecord(bindingRaw)) {
    fail('binding must be an object');
  }
  if (bindingRaw === null) fail('binding must be an object');
  const binding = bindingRaw ?? undefined;
  let perBody = null;
  if (binding && binding.perBody !== undefined && binding.perBody !== null) {
    if (!isRecord(binding.perBody)) fail('binding.perBody must be an object');
    perBody = binding.perBody;
  }
  const bodyIds = new Set(specs.map((spec) => spec.id));
  if (perBody) {
    for (const key of Object.keys(perBody)) {
      if (!bodyIds.has(key)) fail(`binding.perBody references unknown body "${key}"`);
    }
  }
  const policies = new Map();
  for (const spec of specs) {
    const hasOverride = perBody !== null && Object.hasOwn(perBody, spec.id);
    const raw = hasOverride ? perBody[spec.id] : binding;
    const label = hasOverride ? `binding.perBody.${spec.id}` : 'binding';
    policies.set(spec.id, normalizePolicy(raw, label));
  }

  const explicitRouting = Boolean(
    hasBodiesConfig
    || specs.length > 1
    || Object.keys(sessions ?? {}).length > 0,
  );
  const fixedBySession = new Map();
  const folderByPath = new Map();
  for (const [bodyId, policy] of policies) {
    if (policy.mode === 'fixed-session') {
      if (fixedBySession.has(policy.sessionId)) {
        fail(`binding fixed session "${policy.sessionId}" is configured for multiple bodies`);
      }
      fixedBySession.set(policy.sessionId, bodyId);
      if (explicitRouting) {
        const mapped = resolveExplicitSessionTarget(policy.sessionId, sessions);
        if (mapped !== bodyId) {
          fail(
            `binding for body "${bodyId}" fixed session "${policy.sessionId}" `
            + 'must be explicitly mapped to that body in bodies.json sessions',
          );
        }
      }
    } else if (policy.mode === 'folder-latest') {
      if (explicitRouting && !policy.folderPath) {
        fail(`binding folder-latest for body "${bodyId}" requires folderPath when explicit session routing is enabled`);
      }
      if (policy.folderPath) {
        if (folderByPath.has(policy.folderPath)) {
          fail(`binding folderPath "${policy.folderPath}" is configured for multiple bodies`);
        }
        folderByPath.set(policy.folderPath, bodyId);
      }
    }
  }
  return { policies, explicitRouting };
}

function normalizeTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function parseCandidateList(result) {
  if (Array.isArray(result)) return result;
  if (!isHostObject(result)) return null;
  for (const key of ['sessions', 'headers', 'items', 'records', 'entries', 'snapshots', 'persisted']) {
    if (Array.isArray(result[key])) return result[key];
  }
  const values = Object.values(result);
  return values.length > 0 && values.every((value) => isHostObject(value)) ? values : null;
}

function firstFinite(...values) {
  for (const value of values) {
    const normalized = normalizeTime(value);
    if (normalized !== null) return normalized;
  }
  return null;
}

function recordFromCandidate(item) {
  if (!isHostObject(item)) return null;
  const session = isHostObject(item.session) ? item.session : null;
  const header = isHostObject(item.header)
    ? item.header
    : (isHostObject(session?.header) ? session.header : (session ?? item));
  const idRaw = header?.id ?? item.id ?? item.sessionId ?? session?.id;
  if (typeof idRaw !== 'string' || !idRaw.trim()) return null;
  const cwdRaw = item.cwd ?? header?.cwd ?? session?.cwd;
  const originRaw = item.origin ?? header?.origin ?? session?.origin;
  return {
    id: idRaw.trim(),
    cwd: typeof cwdRaw === 'string' && cwdRaw ? cwdRaw : null,
    origin: typeof originRaw === 'string' && originRaw ? originRaw : null,
    createdAt: firstFinite(header?.createdAt, item.createdAt, session?.createdAt),
    updatedAt: firstFinite(item.updatedAt, item.updatedAtMs, header?.updatedAt, item.lastPromptAt, session?.updatedAt),
    blank: typeof item.blank === 'boolean'
      ? item.blank
      : (typeof header?.blank === 'boolean' ? header.blank : null),
    lastTurn: Number.isInteger(item.lastTurn)
      ? item.lastTurn
      : (Number.isInteger(session?.lastTurn) ? session.lastTurn : null),
  };
}

function extractInputInfo(input) {
  if (!input) return null;
  if (typeof input === 'string') {
    const id = input.trim();
    return id ? { id, cwd: null, origin: null, createdAt: null, blank: null, lastTurn: null } : null;
  }
  if (!isHostObject(input)) return null;
  const agent = isHostObject(input.agent) ? input.agent : null;
  const session = isHostObject(input.session)
    ? input.session
    : (isHostObject(agent?.session) ? agent.session : input);
  const header = isHostObject(session?.header) ? session.header : session;
  const idRaw = session?.id ?? header?.id ?? agent?.id ?? input.sessionId ?? input.id;
  if (typeof idRaw !== 'string' || !idRaw.trim()) return null;
  const cwdRaw = header?.cwd ?? session?.cwd ?? input.cwd;
  const originRaw = header?.origin ?? session?.origin ?? input.origin;
  const blankRaw = input.blank ?? session?.blank ?? header?.blank;
  const lastTurnRaw = input.lastTurn ?? session?.lastTurn;
  return {
    id: idRaw.trim(),
    cwd: typeof cwdRaw === 'string' && cwdRaw ? cwdRaw : null,
    origin: typeof originRaw === 'string' && originRaw ? originRaw : null,
    createdAt: firstFinite(header?.createdAt, session?.createdAt, input.createdAt),
    blank: typeof blankRaw === 'boolean' ? blankRaw : null,
    lastTurn: Number.isInteger(lastTurnRaw) ? lastTurnRaw : null,
    sessionRef: session,
  };
}

function warnOnceFactory(logger) {
  const seen = new Set();
  return (key, message) => {
    if (seen.has(key)) return;
    seen.add(key);
    try {
      logger?.warn?.(message);
    } catch {
      // Logging must never break binding evaluation.
    }
  };
}

/**
 * DSH 适配器绑定控制器：策略由插件配置决定，核心 Gateway 只执行单写者原子提交。
 * 所有对同一具身体的换绑/解绑都经 per-body 串行队列，并按当前状态重新求值。
 */
export function createDshBindingController({
  ctx,
  policies = new Map(),
  explicitRouting = false,
  isExplicitRouting = null,
  resolveSessionTarget = null,
  getEntries,
  logger = console,
  now = () => Date.now(),
} = {}) {
  const liveSessions = new Map();
  const lastActivity = new Map();
  const archivedByEvent = new Set();
  const folderByBody = new Map();
  const queues = new Map();
  const warnOnce = warnOnceFactory(logger);
  let disposed = false;
  let entries = typeof getEntries === 'function' ? (getEntries() ?? []) : [];

  function currentExplicitRouting() {
    if (typeof isExplicitRouting === 'function') {
      try {
        return Boolean(isExplicitRouting());
      } catch {
        return Boolean(explicitRouting);
      }
    }
    return Boolean(explicitRouting);
  }

  function getService(name) {
    try {
      return ctx?.get?.(name) ?? null;
    } catch {
      return null;
    }
  }

  function hasAutoPolicies() {
    for (const policy of policies.values()) {
      if (policy.mode !== 'manual') return true;
    }
    return false;
  }

  function isAutoBody(bodyId) {
    const policy = policies.get(bodyId);
    return Boolean(policy && policy.mode !== 'manual');
  }

  function resolveBodyIdForSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
    if (!currentExplicitRouting()) {
      const ids = [...policies.keys()];
      return ids.length === 1 ? ids[0] : (policies.has('main') ? 'main' : (ids[0] ?? null));
    }
    if (typeof resolveSessionTarget !== 'function') return null;
    let target;
    try {
      target = resolveSessionTarget(sessionId);
    } catch {
      return null;
    }
    if (!target?.explicitlyMapped || typeof target.id !== 'string') return null;
    return policies.has(target.id) ? target.id : null;
  }

  function isAutoForSession(sessionId) {
    const bodyId = resolveBodyIdForSession(sessionId);
    return bodyId ? isAutoBody(bodyId) : false;
  }

  function policyForSession(sessionId) {
    const bodyId = resolveBodyIdForSession(sessionId);
    return bodyId ? (policies.get(bodyId) ?? null) : null;
  }

  function gatewayForBody(bodyId) {
    const currentEntries = typeof getEntries === 'function' ? (getEntries() ?? entries) : entries;
    const entry = currentEntries.find((item) => item?.id === bodyId);
    return entry?.gateway ?? null;
  }

  function isExplicitlyMappedTo(bodyId, sessionId) {
    if (!currentExplicitRouting()) return true;
    if (typeof resolveSessionTarget !== 'function') return false;
    try {
      const target = resolveSessionTarget(sessionId);
      return Boolean(target?.explicitlyMapped && target.id === bodyId);
    } catch {
      return false;
    }
  }

  function computeLastTurn(sessionRef) {
    if (!sessionRef) return null;
    const agents = getService('agents');
    if (typeof agents?.turnBoundaryOf !== 'function') return null;
    try {
      const boundary = agents.turnBoundaryOf(sessionRef);
      return Number.isInteger(boundary?.lastTurn) ? boundary.lastTurn : null;
    } catch {
      return null;
    }
  }

  function observeSession(input) {
    const info = extractInputInfo(input);
    if (!info) return null;
    const previous = liveSessions.get(info.id) ?? {};
    const lastTurn = info.lastTurn ?? computeLastTurn(info.sessionRef);
    const next = { ...previous };
    if (info.cwd) next.cwd = info.cwd;
    if (info.origin) next.origin = info.origin;
    if (info.createdAt !== null) next.createdAt = info.createdAt;
    if (typeof info.blank === 'boolean') next.blank = info.blank;
    if (Number.isInteger(lastTurn)) next.lastTurn = lastTurn;
    liveSessions.set(info.id, next);
    return info;
  }

  function mergeLiveRecord(record) {
    const live = liveSessions.get(record.id);
    const merged = { ...record };
    if (!merged.cwd && live?.cwd) merged.cwd = live.cwd;
    if (!merged.origin && live?.origin) merged.origin = live.origin;
    if (merged.createdAt === null && normalizeTime(live?.createdAt) !== null) {
      merged.createdAt = normalizeTime(live.createdAt);
    }
    if (merged.blank === null && typeof live?.blank === 'boolean') merged.blank = live.blank;
    if (merged.lastTurn === null && Number.isInteger(live?.lastTurn)) merged.lastTurn = live.lastTurn;
    const activeAt = lastActivity.get(record.id) ?? null;
    const updatedAt = Math.max(
      merged.updatedAt ?? 0,
      merged.createdAt ?? 0,
      activeAt ?? 0,
    );
    merged.updatedAt = updatedAt > 0 ? updatedAt : null;
    return merged;
  }

  function recordsFromItems(items) {
    const records = [];
    for (const item of items) {
      const record = recordFromCandidate(item);
      if (!record) continue;
      if (record.blank === null && record.lastTurn === null && isHostObject(item)) {
        const sessionRef = isHostObject(item.session) ? item.session : item;
        if (isHostObject(sessionRef.header)) {
          const lastTurn = computeLastTurn(sessionRef);
          if (Number.isInteger(lastTurn)) record.lastTurn = lastTurn;
        }
      }
      records.push(record);
    }
    return records;
  }

  async function trySource(key, label, load) {
    try {
      const items = parseCandidateList(await load());
      if (items === null) {
        warnOnce(
          `source-shape:${key}`,
          `[dsh-body] ${label} returned an unrecognized list shape, falling back`,
        );
        return null;
      }
      if (items.length === 0) return { sourceAvailable: true, records: [] };
      const records = recordsFromItems(items);
      if (records.length === 0) {
        warnOnce(
          `source-items:${key}`,
          `[dsh-body] ${label} returned no usable session records, falling back`,
        );
        return null;
      }
      return { sourceAvailable: true, records };
    } catch (error) {
      warnOnce(
        `source:${key}`,
        `[dsh-body] ${label} failed, falling back: ${error?.message ?? error}`,
      );
      return null;
    }
  }

  async function loadServiceSource() {
    const sessionController = getService('sessionController');
    if (sessionController) {
      const fn = ['list', 'listSessions', 'summaries', 'getSessions']
        .map((name) => sessionController[name])
        .find((candidate) => typeof candidate === 'function');
      if (fn) {
        const result = await trySource(
          'sessionController',
          'sessionController list',
          () => fn.call(sessionController),
        );
        if (result) return result;
      }
    }
    const sessionQuery = getService('sessionQuery');
    if (sessionQuery && typeof sessionQuery.listSessions === 'function') {
      const result = await trySource(
        'sessionQuery',
        'sessionQuery.listSessions',
        () => sessionQuery.listSessions(),
      );
      if (result) return result;
    }
    const sessions = getService('sessions');
    if (sessions && typeof sessions.list === 'function') {
      const result = await trySource('sessions', 'sessions.list', () => sessions.list());
      if (result) return result;
    }
    const sessionPersistence = getService('sessionPersistence');
    if (sessionPersistence && typeof sessionPersistence.list === 'function') {
      const result = await trySource(
        'sessionPersistence',
        'sessionPersistence.list',
        () => sessionPersistence.list(),
      );
      if (result) return result;
    }
    return { sourceAvailable: false, records: [] };
  }

  async function collectRecords() {
    const { sourceAvailable, records } = await loadServiceSource();
    const byId = new Map();
    for (const record of records) {
      byId.set(record.id, mergeLiveRecord(record));
    }
    for (const [id, live] of liveSessions) {
      if (byId.has(id)) continue;
      if (!live.cwd && normalizeTime(live.createdAt) === null) continue;
      const record = mergeLiveRecord({
        id,
        cwd: live.cwd ?? null,
        origin: live.origin ?? null,
        createdAt: normalizeTime(live.createdAt),
        updatedAt: null,
        blank: typeof live.blank === 'boolean' ? live.blank : null,
        lastTurn: Number.isInteger(live.lastTurn) ? live.lastTurn : null,
      });
      byId.set(id, record);
    }
    return { sourceAvailable, records: [...byId.values()] };
  }

  async function collectArchivedIds() {
    const ids = new Set(archivedByEvent);
    const workspaceRegistry = getService('workspaceRegistry');
    if (workspaceRegistry) {
      try {
        const value = typeof workspaceRegistry.archivedSessionIds === 'function'
          ? await workspaceRegistry.archivedSessionIds()
          : workspaceRegistry.archivedSessionIds;
        const iterable = value instanceof Map ? value.keys()
          : (value && typeof value[Symbol.iterator] === 'function' ? value : []);
        for (const id of iterable) {
          if (typeof id === 'string' && id) ids.add(id);
        }
      } catch (error) {
        warnOnce('workspace:archived', `[dsh-body] workspaceRegistry archival state unavailable: ${error?.message ?? error}`);
      }
    }
    return ids;
  }

  function isBlankRecord(record) {
    if (lastActivity.has(record.id)) return false;
    if (record.blank === true) return true;
    if (record.blank === false) return false;
    return record.lastTurn === 0;
  }

  function selectLatest(records, { folder = null, archivedIds, bodyId, requireCwd = false }) {
    const candidates = [];
    for (const record of records) {
      if (!record || typeof record.id !== 'string' || !record.id) continue;
      if (record.origin === 'subagent') continue;
      if (archivedIds.has(record.id)) continue;
      if (isBlankRecord(record)) continue;
      const canonicalCwd = canonicalFolderPath(record.cwd);
      if (requireCwd && !canonicalCwd) continue;
      if (folder) {
        if (!canonicalCwd || canonicalCwd !== folder) continue;
      }
      if (!isExplicitlyMappedTo(bodyId, record.id)) {
        warnOnce(
          `mapping:${bodyId}:${record.id}`,
          `[dsh-body] binding skipped session "${record.id}" for body "${bodyId}": not explicitly mapped to this body`,
        );
        continue;
      }
      candidates.push({ record, updatedAt: record.updatedAt ?? record.createdAt ?? 0 });
    }
    candidates.sort((left, right) => {
      if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
      return left.record.id < right.record.id ? -1 : (left.record.id > right.record.id ? 1 : 0);
    });
    return candidates[0]?.record ?? null;
  }

  function inferFolder(gateway, records, archivedIds, bodyId) {
    const boundId = gateway.getBoundSessionId?.() ?? null;
    if (boundId) {
      const boundRecord = records.find((record) => record.id === boundId)
        ?? (liveSessions.has(boundId) ? mergeLiveRecord({
          id: boundId,
          cwd: liveSessions.get(boundId).cwd ?? null,
          origin: liveSessions.get(boundId).origin ?? null,
          createdAt: normalizeTime(liveSessions.get(boundId).createdAt),
          updatedAt: null,
          blank: null,
          lastTurn: null,
        }) : null);
      const boundFolder = canonicalFolderPath(boundRecord?.cwd);
      if (boundFolder) return boundFolder;
    }
    const latest = selectLatest(records, {
      folder: null,
      archivedIds,
      bodyId,
      requireCwd: true,
    });
    return latest ? canonicalFolderPath(latest.cwd) : null;
  }

  async function settleBinding(gateway, targetSessionId) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (disposed) return;
      const current = gateway.getBoundSessionId?.() ?? null;
      if (current === targetSessionId) return;
      try {
        if (typeof gateway.handoverSession !== 'function') {
          throw new Error('Body Gateway does not expose handoverSession');
        }
        if (current === null) await gateway.handoverSession(targetSessionId);
        else await gateway.handoverSession(targetSessionId, { expectedSessionId: current });
        return;
      } catch (error) {
        lastError = error;
        if (error?.statusCode === 409 && attempt === 0) continue;
        throw error;
      }
    }
    throw lastError;
  }

  async function unbindExpected(gateway, expectedSessionId) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (disposed) return;
      const current = gateway.getBoundSessionId?.() ?? null;
      if (current === null) return;
      try {
        if (typeof gateway.unbindSession !== 'function') {
          throw new Error('Body Gateway does not expose unbindSession');
        }
        await gateway.unbindSession(current);
        return;
      } catch (error) {
        lastError = error;
        if (error?.statusCode === 409 && attempt === 0) continue;
        throw error;
      }
    }
    throw lastError;
  }

  async function evaluateFixed(bodyId) {
    const policy = policies.get(bodyId);
    if (!policy || policy.mode !== 'fixed-session') return;
    const gateway = gatewayForBody(bodyId);
    if (!gateway) {
      warnOnce(`gateway:${bodyId}`, `[dsh-body] binding skipped for body "${bodyId}": gateway unavailable`);
      return;
    }
    if (!isExplicitlyMappedTo(bodyId, policy.sessionId)) {
      warnOnce(
        `fixed-map:${bodyId}:${policy.sessionId}`,
        `[dsh-body] binding skipped for body "${bodyId}": fixed session "${policy.sessionId}" is not explicitly mapped to this body`,
      );
      if (currentExplicitRouting()) {
        const current = gateway.getBoundSessionId?.() ?? null;
        if (current !== null) await unbindExpected(gateway, current);
      }
      return;
    }
    await settleBinding(gateway, policy.sessionId);
  }

  async function evaluateFolder(bodyId, { folderOverride = null, triggerSessionId = null } = {}) {
    const policy = policies.get(bodyId);
    if (!policy || policy.mode !== 'folder-latest') return;
    const gateway = gatewayForBody(bodyId);
    if (!gateway) {
      warnOnce(`gateway:${bodyId}`, `[dsh-body] binding skipped for body "${bodyId}": gateway unavailable`);
      return;
    }
    const archivedIds = await collectArchivedIds();
    const collected = await collectRecords();
    let folder = policy.folderPath ?? null;
    if (!folder) {
      let overrideFolder = canonicalFolderPath(folderOverride);
      if (!overrideFolder && triggerSessionId) {
        const triggerRecord = collected.records.find((record) => record.id === triggerSessionId);
        overrideFolder = canonicalFolderPath(triggerRecord?.cwd);
      }
      if (overrideFolder) {
        folderByBody.set(bodyId, overrideFolder);
        folder = overrideFolder;
      }
    }
    if (!folder) folder = folderByBody.get(bodyId) ?? null;
    if (!folder) {
      folder = inferFolder(gateway, collected.records, archivedIds, bodyId);
      if (folder) folderByBody.set(bodyId, folder);
    }
    if (!folder) return;
    if (disposed) return;
    const candidate = selectLatest(collected.records, {
      folder,
      archivedIds,
      bodyId,
    });
    if (candidate) {
      await settleBinding(gateway, candidate.id);
      return;
    }
    if (!collected.sourceAvailable) {
      warnOnce(
        `no-source:${bodyId}`,
        `[dsh-body] binding candidates unavailable for body "${bodyId}"; keeping current binding`,
      );
      return;
    }
    const current = gateway.getBoundSessionId?.() ?? null;
    if (current !== null) await unbindExpected(gateway, current);
  }

  function enqueue(bodyId, task) {
    if (disposed) return Promise.resolve();
    const previous = queues.get(bodyId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      if (disposed) return;
      await task();
    });
    const tracked = run.catch((error) => {
      try {
        logger?.warn?.(
          `[dsh-body] binding evaluation failed for body "${bodyId}": ${error?.message ?? error}`,
        );
      } catch {
        // Logging must never break binding evaluation.
      }
    });
    queues.set(bodyId, tracked);
    tracked.finally(() => {
      if (queues.get(bodyId) === tracked) queues.delete(bodyId);
    });
    return tracked;
  }

  async function applyStartup() {
    const tasks = [];
    for (const [bodyId, policy] of policies) {
      if (policy.mode === 'manual') continue;
      tasks.push(enqueue(bodyId, () => (
        policy.mode === 'fixed-session' ? evaluateFixed(bodyId) : evaluateFolder(bodyId)
      )));
    }
    await Promise.allSettled(tasks);
  }

  function handleSessionEvent(session, event) {
    const info = observeSession(session);
    if (!info?.id) return null;
    if (event?.type !== 'user/message' || event?.data?.source?.kind !== 'user') return null;
    const bodyId = resolveBodyIdForSession(info.id);
    const policy = bodyId ? policies.get(bodyId) : null;
    if (!policy || policy.mode === 'manual') return null;
    const eventTime = normalizeTime(event?.time);
    const stamp = eventTime ?? now();
    const previous = lastActivity.get(info.id) ?? 0;
    if (stamp > previous) lastActivity.set(info.id, stamp);
    if (policy.mode === 'fixed-session') {
      return enqueue(bodyId, () => evaluateFixed(bodyId));
    }
    let folderOverride = null;
    if (policy.folderPath) {
      const cwd = canonicalFolderPath(info.cwd ?? liveSessions.get(info.id)?.cwd);
      if (cwd && cwd !== policy.folderPath) return null;
    } else {
      folderOverride = canonicalFolderPath(info.cwd ?? liveSessions.get(info.id)?.cwd);
    }
    return enqueue(bodyId, () => evaluateFolder(bodyId, {
      folderOverride,
      triggerSessionId: info.id,
    }));
  }

  function scheduleCreated(input) {
    const info = observeSession(input);
    if (!info?.id) return null;
    const bodyId = resolveBodyIdForSession(info.id);
    const policy = bodyId ? policies.get(bodyId) : null;
    if (!policy || policy.mode === 'manual') return null;
    if (policy.mode === 'fixed-session') {
      return enqueue(bodyId, () => evaluateFixed(bodyId));
    }
    const live = liveSessions.get(info.id);
    const knownNonBlank = lastActivity.has(info.id)
      || live?.blank === false
      || (Number.isInteger(live?.lastTurn) && live.lastTurn > 0);
    if (!knownNonBlank) return null;
    return enqueue(bodyId, () => evaluateFolder(bodyId));
  }

  function handleSessionCreated(session) {
    return scheduleCreated(session);
  }

  function handleAgentCreated(event) {
    return scheduleCreated(event?.agent ?? event);
  }

  function handleSessionDisposed(session) {
    observeSession(session);
    return null;
  }

  function handleAgentDisposed(event) {
    observeSession(event?.agent ?? event);
    return null;
  }

  function handleArchived(event) {
    const id = typeof event === 'string'
      ? event.trim()
      : (extractInputInfo(event)?.id ?? (typeof event?.sessionId === 'string' ? event.sessionId.trim() : ''));
    if (!id) return null;
    archivedByEvent.add(id);
    if (event && typeof event === 'object') {
      const extra = extractInputInfo(event);
      if (extra) observeSession(extra);
    }
    const tasks = [];
    for (const [bodyId, policy] of policies) {
      if (policy.mode !== 'folder-latest') continue;
      tasks.push(enqueue(bodyId, () => evaluateFolder(bodyId)));
    }
    return Promise.allSettled(tasks);
  }

  function ensureForSession(sessionId, { cwd = null } = {}) {
    if (disposed) return null;
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
    const bodyId = resolveBodyIdForSession(sessionId);
    const policy = bodyId ? policies.get(bodyId) : null;
    if (!policy || policy.mode === 'manual') return null;
    if (cwd && typeof cwd === 'string') {
      const info = observeSession({
        id: sessionId,
        cwd,
      });
      if (!info) return null;
    }
    if (policy.mode === 'fixed-session') {
      return enqueue(bodyId, () => evaluateFixed(bodyId));
    }
    const resolvedCwd = cwd ?? liveSessions.get(sessionId)?.cwd;
    const folderOverride = policy.folderPath
      ? policy.folderPath
      : canonicalFolderPath(resolvedCwd);
    return enqueue(bodyId, () => evaluateFolder(bodyId, {
      folderOverride,
      triggerSessionId: sessionId,
    }));
  }

  function onFacadeChanged(nextEntries) {
    if (disposed) return Promise.resolve();
    if (Array.isArray(nextEntries)) entries = nextEntries;
    const tasks = [];
    for (const [bodyId, policy] of policies) {
      if (policy.mode === 'manual') continue;
      tasks.push(enqueue(bodyId, () => (
        policy.mode === 'fixed-session' ? evaluateFixed(bodyId) : evaluateFolder(bodyId)
      )));
    }
    return Promise.allSettled(tasks);
  }

  async function whenIdle() {
    while (queues.size > 0) {
      await Promise.allSettled([...queues.values()]);
    }
  }

  async function dispose() {
    disposed = true;
    await whenIdle();
  }

  return {
    applyStartup,
    handleAgentCreated,
    handleAgentDisposed,
    handleArchived,
    handleSessionCreated,
    handleSessionDisposed,
    handleSessionEvent,
    ensureForSession,
    onFacadeChanged,
    whenIdle,
    dispose,
    hasAutoPolicies,
    isAutoBody,
    isAutoForSession,
    policyForSession,
    isDisposed: () => disposed,
  };
}
