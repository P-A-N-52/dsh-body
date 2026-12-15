import { isPlainObject as isRecord } from '../json-safe.js';
import { buildStaticGraphFromSchema } from './graph.js';

const DEFAULT_HISTORY_LIMIT = 120;
const DEFAULT_ACTIONS_LIMIT = 80;
const DEFAULT_NOTIFICATIONS_LIMIT = 80;
const MAX_QUERY_LIMIT = 500;
const DEFAULT_REMOTE_TIMEOUT_MS = 5_000;
const VALID_ACTION_STATUSES = new Set(['queued', 'applied', 'failed']);

export class ViewServiceError extends Error {
  constructor(code, message, statusCode = 400, details = {}) {
    super(message);
    this.name = 'ViewServiceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = isRecord(details) ? details : {};
  }
}

function normalizeLimit(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ViewServiceError('dsh-body/bad-request', 'Expected limit to be a positive integer', 400);
  }
  return Math.min(parsed, MAX_QUERY_LIMIT);
}

function normalizeStatus(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !VALID_ACTION_STATUSES.has(value)) {
    throw new ViewServiceError(
      'dsh-body/bad-request',
      'Expected status to be one of queued, applied, failed',
      400,
    );
  }
  return value;
}

function normalizeOptionalString(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new ViewServiceError('dsh-body/bad-request', `Expected ${fieldName} to be a nonempty string`, 400);
  }
  return value.trim();
}

function normalizeFacade(facade) {
  if (!facade || typeof facade !== 'object') {
    throw new TypeError('createBodyViewService requires a body facade or gateway');
  }
  if (Array.isArray(facade.gateways)) {
    return facade;
  }
  const id = typeof facade.bodyId === 'string' && facade.bodyId.trim() ? facade.bodyId.trim() : 'main';
  return {
    ids: [id],
    gateways: [{ id, gateway: facade }],
    defaultId: id,
    hasBodiesConfig: false,
    sessions: {},
    gatewayById(bodyId) {
      return bodyId === id ? facade : null;
    },
    resolveSessionTarget() {
      return { id, explicitlyMapped: false };
    },
  };
}

function validateLoopbackBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TypeError(`Invalid gateway baseUrl: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new TypeError(`Gateway baseUrl must use http://127.0.0.1 or http://localhost: ${rawUrl}`);
  }
  return parsed.origin;
}

/**
 * 将运行中的回环 Body Gateway HTTP 服务封装为只读异步句柄，
 * 供独立多身体查看器或外部 Agent 平台在不接触磁盘存档的情况下安全观测。
 */
export function createRemoteGatewayClient({
  id = null,
  baseUrl,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REMOTE_TIMEOUT_MS,
} = {}) {
  const origin = validateLoopbackBaseUrl(baseUrl);
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }
  let cachedBoundSessionId = null;

  async function requestJson(pathname) {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;
    const response = await fetchImpl(`${origin}${pathname}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const message = isRecord(body) && typeof body.error === 'string'
        ? body.error
        : `HTTP ${response.status} from ${pathname}`;
      throw new ViewServiceError('dsh-body/upstream-error', message, response.status);
    }
    return body;
  }

  return {
    id,
    baseUrl: origin,
    async getHealth() {
      const health = await requestJson('/health');
      cachedBoundSessionId = typeof health?.boundSessionId === 'string' ? health.boundSessionId : null;
      return health;
    },
    async getState({ includeFrozen = false } = {}) {
      return requestJson(includeFrozen ? '/state?includeFrozen=1' : '/state');
    },
    async getRetiredParts() {
      const state = await requestJson('/state?includeFrozen=1');
      return isRecord(state?.retiredParts) ? state.retiredParts : {};
    },
    async getSchema() {
      return requestJson('/schema');
    },
    async getGraph() {
      try {
        return await requestJson('/graph');
      } catch (error) {
        if (error?.statusCode === 404 || error?.statusCode === 501) {
          return buildStaticGraphFromSchema(await requestJson('/schema'));
        }
        throw error;
      }
    },
    async getConfig() {
      return requestJson('/config');
    },
    async getCapabilities() {
      return requestJson('/capabilities');
    },
    async getNotifications() {
      return requestJson('/notifications');
    },
    async listActions({ limit, status } = {}) {
      const params = new URLSearchParams();
      if (limit !== undefined) params.set('limit', String(limit));
      if (status !== undefined) params.set('status', status);
      const query = params.toString();
      const result = await requestJson(`/actions${query ? `?${query}` : ''}`);
      return Array.isArray(result?.entries) ? result.entries : [];
    },
    async getStateHistory({ limit } = {}) {
      const query = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : '';
      const result = await requestJson(`/logs/state${query}`);
      return Array.isArray(result?.entries) ? result.entries : [];
    },
    async getNotificationHistory({ limit } = {}) {
      const query = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : '';
      const result = await requestJson(`/logs/notifications${query}`);
      return Array.isArray(result?.entries) ? result.entries : [];
    },
    getBoundSessionId() {
      return cachedBoundSessionId;
    },
  };
}

function emptySchema(bodyId, active = false) {
  return {
    schemaVersion: 1,
    bodyId,
    active: Boolean(active),
    loaded: false,
    modules: [],
    transfers: [],
  };
}

function safeErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? 'Unknown error');
}

function normalizeHost(rawHost, fallback = { platform: 'standalone', label: 'Standalone' }) {
  if (!isRecord(rawHost)) return { ...fallback };
  const platform = typeof rawHost.platform === 'string' && rawHost.platform.trim()
    ? rawHost.platform.trim()
    : fallback.platform;
  const label = typeof rawHost.label === 'string' && rawHost.label.trim()
    ? rawHost.label.trim()
    : platform;
  return { platform, label };
}

function summarizeModuleOrgans(schema, stateParts = null) {
  const modules = Array.isArray(schema?.modules) ? schema.modules : [];
  const originCounts = {};
  const organs = [];

  if (modules.length > 0) {
    for (const mod of modules) {
      const origin = typeof mod.origin === 'string' && mod.origin ? mod.origin : 'external';
      originCounts[origin] = (originCounts[origin] ?? 0) + 1;
      const fieldsObj = isRecord(mod.fields) ? mod.fields : {};
      let transferOutCount = 0;
      let transferInCount = 0;
      for (const decl of Object.values(fieldsObj)) {
        if (Array.isArray(decl?.transferOut)) transferOutCount += decl.transferOut.length;
        if (Array.isArray(decl?.transferIn)) transferInCount += decl.transferIn.length;
      }
      organs.push({
        id: mod.id,
        label: typeof mod.display?.label === 'string' && mod.display.label.trim()
          ? mod.display.label.trim()
          : mod.id,
        group: typeof mod.display?.group === 'string' && mod.display.group.trim()
          ? mod.display.group.trim()
          : null,
        origin,
        scriptRef: typeof mod.scriptRef === 'string' ? mod.scriptRef : null,
        fieldCount: Object.keys(fieldsObj).length,
        actionTypes: Array.isArray(mod.actionTypes) ? [...mod.actionTypes] : [],
        sensitive: Boolean(
          mod.display?.sensitive === true
          || (mod.nsfwActionCategories && Object.keys(mod.nsfwActionCategories).length > 0),
        ),
        transferOutCount,
        transferInCount,
      });
    }
  } else if (isRecord(stateParts)) {
    for (const [partId, partVal] of Object.entries(stateParts)) {
      originCounts.snapshot = (originCounts.snapshot ?? 0) + 1;
      organs.push({
        id: partId,
        label: partId,
        group: null,
        origin: 'snapshot',
        scriptRef: null,
        fieldCount: isRecord(partVal) ? Object.keys(partVal).length : 0,
        actionTypes: [],
        sensitive: false,
        transferOutCount: 0,
        transferInCount: 0,
      });
    }
  }

  return {
    organs,
    originCounts,
    transferCount: Array.isArray(schema?.transfers) ? schema.transfers.length : 0,
  };
}

export function createBodyViewService(rawFacade, {
  now = Date.now,
  host = null,
  resolveSessionMeta = null,
  admin = null,
} = {}) {
  const facade = normalizeFacade(rawFacade);
  const serviceHost = normalizeHost(host);

  function requireAdmin() {
    if (!admin) {
      throw new ViewServiceError(
        'dsh-body/read-only',
        '当前为只读模式（attach / 未启用控制面），禁止修改配置或挂载',
        403,
      );
    }
    return admin;
  }

  function entries() {
    return Array.isArray(facade.gateways) ? facade.gateways : [];
  }

  function findEntryById(bodyId) {
    if (typeof bodyId !== 'string' || !bodyId) return null;
    return entries().find((entry) => entry.id === bodyId) ?? null;
  }

  function rulesForBody(bodyId) {
    const sessionsMap = isRecord(facade.sessions) ? facade.sessions : {};
    return Object.entries(sessionsMap)
      .filter(([, targetId]) => targetId === bodyId)
      .map(([pattern]) => pattern);
  }

  function readOptionalSessionMeta(sessionId) {
    if (typeof resolveSessionMeta !== 'function' || !sessionId) return null;
    try {
      const meta = resolveSessionMeta(sessionId);
      if (!isRecord(meta)) return null;
      return {
        agentId: typeof meta.agentId === 'string' && meta.agentId.trim() ? meta.agentId.trim() : null,
        agentLabel: typeof meta.agentLabel === 'string' && meta.agentLabel.trim() ? meta.agentLabel.trim() : null,
        sessionLabel: typeof meta.sessionLabel === 'string' && meta.sessionLabel.trim() ? meta.sessionLabel.trim() : null,
        online: typeof meta.online === 'boolean' ? meta.online : null,
      };
    } catch {
      return null;
    }
  }

  async function readBoundSessionId(entry) {
    if (typeof entry.gateway.getBoundSessionId === 'function') {
      const direct = await entry.gateway.getBoundSessionId();
      if (typeof direct === 'string' && direct) return direct;
    }
    if (typeof entry.gateway.getHealth === 'function') {
      try {
        const health = await entry.gateway.getHealth();
        return typeof health?.boundSessionId === 'string' ? health.boundSessionId : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  async function summarizeBody(entry) {
    const isDefault = entry.id === facade.defaultId;
    const mappedRules = rulesForBody(entry.id);
    try {
      const health = typeof entry.gateway.getHealth === 'function'
        ? await entry.gateway.getHealth()
        : null;
      if (!isRecord(health)) {
        return {
          id: entry.id,
          isDefault,
          online: false,
          error: 'Health endpoint unavailable',
          status: 'offline',
          host: serviceHost,
          checkpointVersion: null,
          assemblyKind: null,
          manifestName: null,
          mappedRules,
          active: false,
          dormant: false,
          boundSessionId: null,
          simulatedSeconds: null,
          wallTimeMs: null,
          partCount: 0,
          moduleIds: [],
          nsfw: false,
          nsfwSexual: false,
          nsfwLactation: false,
          pendingActions: 0,
          notifications: 0,
        };
      }
      return {
        id: entry.id,
        isDefault,
        online: true,
        error: null,
        status: health.status ?? 'ok',
        host: normalizeHost(health.host, serviceHost),
        checkpointVersion: typeof health.checkpointVersion === 'number' ? health.checkpointVersion : null,
        assemblyKind: typeof health.assemblyKind === 'string' ? health.assemblyKind : null,
        manifestName: typeof health.manifestName === 'string' ? health.manifestName : null,
        mappedRules,
        active: Boolean(health.active),
        dormant: Boolean(health.dormant),
        boundSessionId: health.boundSessionId ?? null,
        simulatedSeconds: typeof health.simulatedSeconds === 'number' ? health.simulatedSeconds : null,
        wallTimeMs: typeof health.wallTimeMs === 'number' ? health.wallTimeMs : null,
        partCount: typeof health.partCount === 'number' ? health.partCount : 0,
        moduleIds: Array.isArray(health.moduleIds) ? [...health.moduleIds] : [],
        nsfw: Boolean(health.nsfw),
        nsfwSexual: Boolean(health.nsfwSexual),
        nsfwLactation: Boolean(health.nsfwLactation),
        pendingActions: typeof health.pendingActions === 'number' ? health.pendingActions : 0,
        notifications: typeof health.notifications === 'number' ? health.notifications : 0,
      };
    } catch (error) {
      return {
        id: entry.id,
        isDefault,
        online: false,
        error: safeErrorMessage(error),
        status: 'offline',
        host: serviceHost,
        checkpointVersion: null,
        assemblyKind: null,
        manifestName: null,
        mappedRules,
        active: false,
        dormant: false,
        boundSessionId: null,
        simulatedSeconds: null,
        wallTimeMs: null,
        partCount: 0,
        moduleIds: [],
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
        pendingActions: 0,
        notifications: 0,
      };
    }
  }

  async function listBodies() {
    const list = await Promise.all(entries().map((entry) => summarizeBody(entry)));
    return {
      defaultId: facade.defaultId ?? null,
      hasBodiesConfig: Boolean(facade.hasBodiesConfig),
      sessions: isRecord(facade.sessions) ? { ...facade.sessions } : {},
      bodies: list,
    };
  }

  async function resolveSession(params = {}) {
    const sessionId = normalizeOptionalString(params?.sessionId, 'sessionId');
    const availableBodyIds = entries().map((entry) => entry.id);
    const fallbackBodyId = (facade.defaultId && findEntryById(facade.defaultId)?.id)
      ?? availableBodyIds[0]
      ?? null;

    if (!sessionId) {
      const single = !facade.hasBodiesConfig && availableBodyIds.length === 1;
      return {
        sessionId: null,
        bodyId: single ? availableBodyIds[0] : null,
        reason: single ? 'single' : 'no-session',
        explicitMapping: false,
        boundBodyId: null,
        fallbackBodyId,
        defaultId: facade.defaultId ?? null,
        hasBodiesConfig: Boolean(facade.hasBodiesConfig),
        availableBodyIds,
      };
    }

    let boundBodyId = null;
    for (const entry of entries()) {
      const bound = await readBoundSessionId(entry);
      if (bound === sessionId) {
        boundBodyId = entry.id;
        break;
      }
    }

    const target = typeof facade.resolveSessionTarget === 'function'
      ? facade.resolveSessionTarget(sessionId)
      : { id: null, explicitlyMapped: false };

    if (target?.explicitlyMapped && target.id && findEntryById(target.id)) {
      return {
        sessionId,
        bodyId: target.id,
        reason: boundBodyId === target.id ? 'bound' : 'mapped',
        explicitMapping: true,
        boundBodyId,
        fallbackBodyId,
        defaultId: facade.defaultId ?? null,
        hasBodiesConfig: Boolean(facade.hasBodiesConfig),
        availableBodyIds,
      };
    }

    if (boundBodyId) {
      return {
        sessionId,
        bodyId: boundBodyId,
        reason: 'bound',
        explicitMapping: false,
        boundBodyId,
        fallbackBodyId,
        defaultId: facade.defaultId ?? null,
        hasBodiesConfig: Boolean(facade.hasBodiesConfig),
        availableBodyIds,
      };
    }

    if (!facade.hasBodiesConfig && availableBodyIds.length === 1) {
      return {
        sessionId,
        bodyId: availableBodyIds[0],
        reason: 'single',
        explicitMapping: false,
        boundBodyId: null,
        fallbackBodyId,
        defaultId: facade.defaultId ?? null,
        hasBodiesConfig: false,
        availableBodyIds,
      };
    }

    return {
      sessionId,
      bodyId: null,
      reason: 'unmapped',
      explicitMapping: false,
      boundBodyId: null,
      fallbackBodyId,
      defaultId: facade.defaultId ?? null,
      hasBodiesConfig: Boolean(facade.hasBodiesConfig),
      availableBodyIds,
    };
  }

  async function resolveEntry({ bodyId, sessionId, allowFallback = true } = {}) {
    const requestedId = normalizeOptionalString(bodyId, 'bodyId');
    if (requestedId) {
      const entry = findEntryById(requestedId);
      if (!entry) {
        throw new ViewServiceError('dsh-body/not-found', `Unknown body "${requestedId}"`, 404);
      }
      return { entry, resolvedBy: 'explicit', resolution: null };
    }

    const resolution = await resolveSession({ sessionId });
    if (resolution.bodyId) {
      const entry = findEntryById(resolution.bodyId);
      if (entry) {
        return { entry, resolvedBy: resolution.reason, resolution };
      }
    }

    if (allowFallback && resolution.fallbackBodyId) {
      const entry = findEntryById(resolution.fallbackBodyId);
      if (entry) {
        return { entry, resolvedBy: 'fallback', resolution };
      }
    }

    throw new ViewServiceError('dsh-body/not-found', 'No body gateway is available', 404);
  }

  async function readSchema(entry, health = null) {
    if (typeof entry.gateway.getSchema !== 'function') {
      return emptySchema(entry.id, health?.active);
    }
    const schema = await entry.gateway.getSchema();
    if (!isRecord(schema)) return emptySchema(entry.id, health?.active);
    return {
      ...schema,
      bodyId: schema.bodyId ?? entry.id,
    };
  }

  async function readConfig(entry) {
    if (typeof entry.gateway.getConfig !== 'function') return null;
    try {
      const cfg = await entry.gateway.getConfig();
      return isRecord(cfg) ? { ...cfg, bodyId: cfg.bodyId ?? entry.id } : null;
    } catch {
      return null;
    }
  }

  async function getConfig(params = {}) {
    const { entry, resolvedBy } = await resolveEntry(params);
    const config = await readConfig(entry);
    return { bodyId: entry.id, resolvedBy, config };
  }

  async function getSchema(params = {}) {
    const { entry, resolvedBy } = await resolveEntry(params);
    const schema = await readSchema(entry);
    return { bodyId: entry.id, resolvedBy, schema };
  }

  async function readGraph(entry, fallbackSchema = null) {
    if (typeof entry.gateway.getGraph === 'function') {
      const graph = await entry.gateway.getGraph();
      if (isRecord(graph)) {
        return { ...graph, bodyId: graph.bodyId ?? entry.id };
      }
    }
    const schema = fallbackSchema ?? await readSchema(entry);
    return buildStaticGraphFromSchema(schema);
  }

  async function getGraph(params = {}) {
    const { entry, resolvedBy } = await resolveEntry(params);
    const graph = await readGraph(entry);
    return { bodyId: entry.id, resolvedBy, graph };
  }

  async function getState(params = {}) {
    const { entry, resolvedBy } = await resolveEntry(params);
    const state = await entry.gateway.getState();
    return { bodyId: entry.id, resolvedBy, state };
  }

  async function getHistory(params = {}) {
    const limit = normalizeLimit(params?.limit, DEFAULT_HISTORY_LIMIT);
    const { entry, resolvedBy } = await resolveEntry(params);
    const raw = typeof entry.gateway.getStateHistory === 'function'
      ? await entry.gateway.getStateHistory({ limit })
      : [];
    return {
      bodyId: entry.id,
      resolvedBy,
      entries: Array.isArray(raw) ? raw : [],
    };
  }

  async function getActions(params = {}) {
    const limit = normalizeLimit(params?.limit, DEFAULT_ACTIONS_LIMIT);
    const status = normalizeStatus(params?.status);
    const { entry, resolvedBy } = await resolveEntry(params);
    const raw = typeof entry.gateway.listActions === 'function'
      ? await entry.gateway.listActions({ limit, status })
      : [];
    return {
      bodyId: entry.id,
      resolvedBy,
      entries: Array.isArray(raw) ? raw : [],
    };
  }

  async function getNotifications(params = {}) {
    const limit = normalizeLimit(params?.limit, DEFAULT_NOTIFICATIONS_LIMIT);
    const { entry, resolvedBy } = await resolveEntry(params);
    const [pending, history] = await Promise.all([
      typeof entry.gateway.getNotifications === 'function'
        ? entry.gateway.getNotifications()
        : [],
      typeof entry.gateway.getNotificationHistory === 'function'
        ? entry.gateway.getNotificationHistory({ limit })
        : [],
    ]);
    return {
      bodyId: entry.id,
      resolvedBy,
      pending: Array.isArray(pending) ? pending : [],
      history: Array.isArray(history) ? history : [],
    };
  }

  async function getTopology(params = {}) {
    const currentSessionId = normalizeOptionalString(params?.sessionId, 'sessionId');
    const sessionsMap = isRecord(facade.sessions) ? facade.sessions : {};

    const detailedBodies = await Promise.all(entries().map(async (entry) => {
      const summary = await summarizeBody(entry);
      if (!summary.online) {
        return {
          ...summary,
          originCounts: {},
          organs: [],
          transferCount: 0,
        };
      }
      let schema = null;
      let state = null;
      let config = null;
      try {
        [schema, config] = await Promise.all([
          readSchema(entry, summary),
          readConfig(entry),
        ]);
      } catch {
        schema = emptySchema(entry.id, summary.active);
      }
      if (!schema.loaded) {
        try {
          state = await entry.gateway.getState?.();
        } catch {
          state = null;
        }
      }
      const organSummary = summarizeModuleOrgans(schema, state?.parts ?? null);
      return {
        ...summary,
        checkpointVersion: schema.assembly?.checkpointVersion ?? summary.checkpointVersion,
        assemblyKind: schema.assembly?.sourceKind ?? summary.assemblyKind,
        manifestName: schema.assembly?.manifestName ?? summary.manifestName,
        host: normalizeHost(schema.assembly?.host ?? summary.host, serviceHost),
        config,
        ...organSummary,
      };
    }));

    const agentsById = new Map();
    function ensureAgent(agentId, platform, label) {
      if (!agentsById.has(agentId)) {
        agentsById.set(agentId, {
          id: agentId,
          platform,
          label,
          sessionIds: [],
          bodyIds: [],
        });
      }
      return agentsById.get(agentId);
    }

    const defaultAgent = ensureAgent(serviceHost.platform, serviceHost.platform, serviceHost.label);
    for (const body of detailedBodies) {
      const agent = ensureAgent(body.host.platform, body.host.platform, body.host.label);
      if (!agent.bodyIds.includes(body.id)) agent.bodyIds.push(body.id);
    }

    const sessionsById = new Map();
    const edges = [];

    function upsertSessionNode(id, { kind, bodyIdForHost = null, mappedBodyId = null, boundBodyId = null }) {
      const existing = sessionsById.get(id);
      const isCurrent = Boolean(currentSessionId && id === currentSessionId && kind === 'session');
      const meta = kind === 'session' ? readOptionalSessionMeta(id) : null;
      const targetBody = detailedBodies.find((b) => b.id === (boundBodyId ?? mappedBodyId ?? bodyIdForHost));
      const hostInfo = targetBody?.host ?? serviceHost;
      const agentId = meta?.agentId ?? hostInfo.platform;
      const agentLabel = meta?.agentLabel ?? hostInfo.label;
      const agent = ensureAgent(agentId, hostInfo.platform, agentLabel);
      if (!agent.sessionIds.includes(id)) agent.sessionIds.push(id);

      const nextMapped = mappedBodyId ?? existing?.mappedBodyId ?? null;
      const nextBound = boundBodyId ?? existing?.boundBodyId ?? null;
      const state = nextBound
        ? 'bound'
        : kind === 'rule'
          ? 'rule'
          : nextMapped
            ? 'mapped-idle'
            : 'unmapped';

      sessionsById.set(id, {
        id,
        kind: existing?.kind === 'session' ? 'session' : kind,
        isCurrent: Boolean(existing?.isCurrent || isCurrent),
        agentId: existing?.agentId ?? agentId,
        agentLabel: existing?.agentLabel ?? agentLabel,
        sessionLabel: meta?.sessionLabel ?? existing?.sessionLabel ?? null,
        online: meta?.online ?? existing?.online ?? null,
        mappedBodyId: nextMapped,
        boundBodyId: nextBound,
        state,
      });
    }

    // 1. Static routing rules from bodies.json
    for (const [pattern, targetBodyId] of Object.entries(sessionsMap)) {
      const isWildcard = pattern.endsWith('*');
      upsertSessionNode(pattern, {
        kind: isWildcard ? 'rule' : 'session',
        mappedBodyId: targetBodyId,
      });
    }

    // 2. Live bound sessions on every body
    for (const body of detailedBodies) {
      if (!body.boundSessionId) continue;
      const resolvedTarget = typeof facade.resolveSessionTarget === 'function'
        ? facade.resolveSessionTarget(body.boundSessionId)
        : { id: null, explicitlyMapped: false };
      upsertSessionNode(body.boundSessionId, {
        kind: 'session',
        bodyIdForHost: body.id,
        mappedBodyId: resolvedTarget?.explicitlyMapped ? resolvedTarget.id : null,
        boundBodyId: body.id,
      });
    }

    // 3. Current active UI session (even if unmapped / unbound)
    if (currentSessionId) {
      const resolvedCurrent = await resolveSession({ sessionId: currentSessionId });
      upsertSessionNode(currentSessionId, {
        kind: 'session',
        mappedBodyId: resolvedCurrent.explicitMapping ? resolvedCurrent.bodyId : null,
        boundBodyId: resolvedCurrent.boundBodyId,
      });
    }

    const sessionsList = [...sessionsById.values()];
    for (const sess of sessionsList) {
      edges.push({
        fromType: 'agent',
        fromId: sess.agentId,
        toType: 'session',
        toId: sess.id,
        relation: 'owns',
      });
      if (sess.boundBodyId) {
        edges.push({
          fromType: 'session',
          fromId: sess.id,
          toType: 'body',
          toId: sess.boundBodyId,
          relation: 'bound',
        });
      }
      if (sess.mappedBodyId && sess.mappedBodyId !== sess.boundBodyId) {
        edges.push({
          fromType: 'session',
          fromId: sess.id,
          toType: 'body',
          toId: sess.mappedBodyId,
          relation: 'mapped',
        });
      }
    }

    // Keep default agent even if there are no sessions yet
    if (agentsById.size === 0) {
      agentsById.set(defaultAgent.id, defaultAgent);
    }

    return {
      host: serviceHost,
      defaultBodyId: facade.defaultId ?? null,
      hasBodiesConfig: Boolean(facade.hasBodiesConfig),
      currentSessionId,
      agents: [...agentsById.values()],
      sessions: sessionsList,
      bodies: detailedBodies,
      edges,
    };
  }

  async function getOverview(params = {}) {
    const historyLimit = normalizeLimit(params?.historyLimit, DEFAULT_HISTORY_LIMIT);
    const actionsLimit = normalizeLimit(params?.actionsLimit, DEFAULT_ACTIONS_LIMIT);
    const notificationsLimit = normalizeLimit(params?.notificationsLimit, DEFAULT_NOTIFICATIONS_LIMIT);
    const sessionId = normalizeOptionalString(params?.sessionId, 'sessionId');

    const [bodiesInfo, topology, target] = await Promise.all([
      listBodies(),
      getTopology({ sessionId }),
      resolveEntry({ bodyId: params?.bodyId, sessionId }),
    ]);
    const resolution = target.resolution ?? await resolveSession({ sessionId });
    const { entry, resolvedBy } = target;

    const health = typeof entry.gateway.getHealth === 'function'
      ? await entry.gateway.getHealth()
      : null;
    const [schema, directGraph, config, state, retiredParts, capabilities, history, actions, pendingNotifications, notificationHistory] = await Promise.all([
      readSchema(entry, health),
      typeof entry.gateway.getGraph === 'function' ? readGraph(entry) : null,
      readConfig(entry),
      entry.gateway.getState(),
      typeof entry.gateway.getRetiredParts === 'function' ? entry.gateway.getRetiredParts() : {},
      typeof entry.gateway.getCapabilities === 'function' ? entry.gateway.getCapabilities() : {},
      typeof entry.gateway.getStateHistory === 'function'
        ? entry.gateway.getStateHistory({ limit: historyLimit })
        : [],
      typeof entry.gateway.listActions === 'function'
        ? entry.gateway.listActions({ limit: actionsLimit })
        : [],
      typeof entry.gateway.getNotifications === 'function'
        ? entry.gateway.getNotifications()
        : [],
      typeof entry.gateway.getNotificationHistory === 'function'
        ? entry.gateway.getNotificationHistory({ limit: notificationsLimit })
        : [],
    ]);
    const graph = directGraph ?? buildStaticGraphFromSchema(schema);

    const historyList = Array.isArray(history) ? history : [];
    const retiredMap = isRecord(retiredParts) ? retiredParts : {};
    const actionsList = Array.isArray(actions) ? actions : [];
    const pendingList = Array.isArray(pendingNotifications) ? pendingNotifications : [];
    const notifHistList = Array.isArray(notificationHistory) ? notificationHistory : [];
    const lastHist = historyList[historyList.length - 1];
    const fingerprint = [
      entry.id,
      health?.simulatedSeconds ?? 'x',
      health?.active ? '1' : '0',
      health?.dormant ? '1' : '0',
      health?.nsfwSexual ? '1' : '0',
      health?.nsfwLactation ? '1' : '0',
      health?.boundSessionId ?? '',
      health?.moduleIds?.length ?? 0,
      Object.keys(retiredMap).sort().join(','),
      historyList.length,
      lastHist?.simulatedSeconds ?? '',
      actionsList.length,
      actionsList[0]?.id ?? '',
      actionsList[0]?.status ?? '',
      pendingList.length,
      notifHistList.length,
      config?.parameterOverrideCount ?? 0,
      config?.profile?.weightKg ?? '',
      config?.profile?.lactating ? '1' : '0',
      JSON.stringify(config?.parameters ?? {}),
      bodiesInfo?.bodies?.length ?? 0,
      graph?.generatedFrom?.moduleCount ?? 0,
      graph?.generatedFrom?.observedRounds ?? 0,
    ].join('|');

    return {
      bodyId: entry.id,
      resolvedBy,
      editable: Boolean(admin),
      fingerprint,
      serverTimeMs: now(),
      bodies: bodiesInfo,
      topology,
      resolution,
      health: isRecord(health) ? { ...health, bodyId: health.bodyId ?? entry.id } : null,
      schema,
      graph,
      config,
      state,
      retiredParts: retiredMap,
      capabilities: isRecord(capabilities) ? capabilities : {},
      history: historyList,
      actions: actionsList,
      notifications: {
        pending: pendingList,
        history: notifHistList,
      },
    };
  }

  async function getCapabilitiesMeta() {
    if (admin && typeof admin.getCapabilitiesMeta === 'function') {
      return await admin.getCapabilitiesMeta();
    }
    return {
      editable: false,
      host: serviceHost,
      presets: [],
      nsfwPackPresent: false,
      availableModules: [],
      parametersCatalog: [],
    };
  }

  async function validateBodyChange(params = {}) {
    const ctrl = requireAdmin();
    return await ctrl.validateBodyChange(params);
  }

  async function updateBodyConfig(params = {}) {
    const ctrl = requireAdmin();
    return await ctrl.updateBodyConfig(params);
  }

  async function updateBodyAssembly(params = {}) {
    const ctrl = requireAdmin();
    return await ctrl.updateBodyAssembly(params);
  }

  async function createBody(params = {}) {
    const ctrl = requireAdmin();
    return await ctrl.createManagedBody(params);
  }

  async function updateSessionRoutes(params = {}) {
    const ctrl = requireAdmin();
    return await ctrl.updateSessionRoutes(params);
  }

  async function reloadBody(params = {}) {
    const ctrl = requireAdmin();
    return await ctrl.reloadBody(params);
  }

  return {
    listBodies,
    resolveSession,
    getTopology,
    getSchema,
    getGraph,
    getConfig,
    getCapabilitiesMeta,
    getOverview,
    getState,
    getHistory,
    getActions,
    getNotifications,
    validateBodyChange,
    updateBodyConfig,
    updateBodyAssembly,
    createBody,
    updateSessionRoutes,
    reloadBody,
  };
}

const RPC_ENDPOINTS = new Set([
  'listBodies',
  'resolveSession',
  'getTopology',
  'getSchema',
  'getGraph',
  'getConfig',
  'getCapabilitiesMeta',
  'getOverview',
  'getState',
  'getHistory',
  'getActions',
  'getNotifications',
  'validateBodyChange',
  'updateBodyConfig',
  'updateBodyAssembly',
  'createBody',
  'updateSessionRoutes',
  'reloadBody',
]);

/**
 * 统一 View 协议 RPC 派发器：返回值严格遵循 DSH ConnectionRpcHandlerResult
 * ({ ok: true, value } / { ok: false, error: { code, message, details: {} } })，
 * 同时可供 Standalone HTTP 服务或未来 OpenClaw / MCP 适配器直接复用。
 */
export function createViewRpcDispatcher(viewService) {
  return async function dispatchViewRpc(endpoint, payload) {
    if (typeof endpoint !== 'string' || !RPC_ENDPOINTS.has(endpoint)) {
      return {
        ok: false,
        error: {
          code: 'dsh-body/unknown-endpoint',
          message: `Unknown dsh-body view endpoint: ${String(endpoint)}`,
          details: {},
        },
      };
    }
    if (payload !== undefined && payload !== null && !isRecord(payload)) {
      return {
        ok: false,
        error: {
          code: 'dsh-body/bad-request',
          message: 'RPC payload must be a JSON object',
          details: {},
        },
      };
    }
    try {
      const value = await viewService[endpoint](payload ?? {});
      return { ok: true, value };
    } catch (error) {
      if (error instanceof ViewServiceError) {
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        };
      }
      const structuredCode = typeof error?.code === 'string' && error.code.startsWith('dsh-body/')
        ? error.code
        : 'dsh-body/internal-error';
      return {
        ok: false,
        error: {
          code: structuredCode,
          message: safeErrorMessage(error),
          details: {},
        },
      };
    }
  };
}
