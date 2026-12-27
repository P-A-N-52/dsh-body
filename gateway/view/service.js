import { isPlainObject as isRecord } from '../../json-safe.js';
import { buildStaticGraphFromSchema } from '../graph.js';
import {
  DEFAULT_ACTIONS_LIMIT,
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_NOTIFICATIONS_LIMIT,
  ViewServiceError,
  emptySchema,
  normalizeFacade,
  normalizeHost,
  normalizeLimit,
  normalizeOptionalString,
  normalizeStatus,
  safeErrorMessage,
  summarizeModuleOrgans,
} from './common.js';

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

  function createReadScope() {
    const byGateway = new Map();
    const sessionResolutions = new Map();

    function flight(gateway, key, loader) {
      let gwMap = byGateway.get(gateway);
      if (!gwMap) {
        gwMap = new Map();
        byGateway.set(gateway, gwMap);
      }
      let entry = gwMap.get(key);
      if (!entry) {
        // 统一转为 settled outcome 存入同请求作用域：既允许 summarizeBody / getTopology 安全降级，
        // 又避免共享 rejecting promise 触发未捕获异常，同时让 getOverview 目标读取原样重抛错误。
        entry = Promise.resolve()
          .then(loader)
          .then(
            (value) => ({ ok: true, value }),
            (error) => ({ ok: false, error }),
          );
        gwMap.set(key, entry);
      }
      return entry;
    }

    return {
      async readSafe(gateway, key, loader) {
        return flight(gateway, key, loader);
      },
      async readOrThrow(gateway, key, loader) {
        const outcome = await flight(gateway, key, loader);
        if (!outcome.ok) throw outcome.error;
        return outcome.value;
      },
      resolveSessionCached(sessionId, loader) {
        const cacheKey = sessionId ?? '';
        let pending = sessionResolutions.get(cacheKey);
        if (!pending) {
          pending = loader();
          sessionResolutions.set(cacheKey, pending);
        }
        return pending;
      },
    };
  }

  async function readHealthOutcome(entry, scope) {
    if (typeof entry.gateway.getHealth !== 'function') return { ok: true, value: null };
    if (scope) {
      return scope.readSafe(entry.gateway, 'health', () => entry.gateway.getHealth());
    }
    try {
      return { ok: true, value: await entry.gateway.getHealth() };
    } catch (error) {
      return { ok: false, error };
    }
  }

  async function readBoundSessionId(entry, scope = null) {
    if (typeof entry.gateway.getBoundSessionId === 'function') {
      const outcome = scope
        ? await scope.readSafe(entry.gateway, 'boundSessionId', () => entry.gateway.getBoundSessionId())
        : { ok: true, value: await entry.gateway.getBoundSessionId() };
      if (!outcome.ok) throw outcome.error;
      if (typeof outcome.value === 'string' && outcome.value) return outcome.value;
    }
    if (typeof entry.gateway.getHealth === 'function') {
      const healthOutcome = await readHealthOutcome(entry, scope);
      if (healthOutcome.ok && typeof healthOutcome.value?.boundSessionId === 'string') {
        return healthOutcome.value.boundSessionId;
      }
      return null;
    }
    return null;
  }

  async function summarizeBody(entry, scope = null) {
    const isDefault = entry.id === facade.defaultId;
    const mappedRules = rulesForBody(entry.id);
    const healthOutcome = await readHealthOutcome(entry, scope);
    if (!healthOutcome.ok) {
      return {
        id: entry.id,
        isDefault,
        online: false,
        error: safeErrorMessage(healthOutcome.error),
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
    const health = healthOutcome.value;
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
  }

  async function listBodies(scope = null) {
    const list = await Promise.all(entries().map((entry) => summarizeBody(entry, scope)));
    return {
      defaultId: facade.defaultId ?? null,
      hasBodiesConfig: Boolean(facade.hasBodiesConfig),
      sessions: isRecord(facade.sessions) ? { ...facade.sessions } : {},
      bodies: list,
    };
  }

  async function resolveSession(params = {}, scope = null) {
    const sessionId = normalizeOptionalString(params?.sessionId, 'sessionId');
    const run = async () => {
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
        const bound = await readBoundSessionId(entry, scope);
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
    };
    if (scope) {
      return scope.resolveSessionCached(sessionId, run);
    }
    return run();
  }

  async function resolveEntry({ bodyId, sessionId, allowFallback = true } = {}, scope = null) {
    const requestedId = normalizeOptionalString(bodyId, 'bodyId');
    if (requestedId) {
      const entry = findEntryById(requestedId);
      if (!entry) {
        throw new ViewServiceError('dsh-body/not-found', `Unknown body "${requestedId}"`, 404);
      }
      return { entry, resolvedBy: 'explicit', resolution: null };
    }

    const resolution = await resolveSession({ sessionId }, scope);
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

  async function readSchema(entry, health = null, scope = null) {
    if (typeof entry.gateway.getSchema !== 'function') {
      return emptySchema(entry.id, health?.active);
    }
    const schema = scope
      ? await scope.readOrThrow(entry.gateway, 'schema', () => entry.gateway.getSchema())
      : await entry.gateway.getSchema();
    if (!isRecord(schema)) return emptySchema(entry.id, health?.active);
    return {
      ...schema,
      bodyId: schema.bodyId ?? entry.id,
    };
  }

  async function readConfig(entry, scope = null) {
    if (typeof entry.gateway.getConfig !== 'function') return null;
    if (scope) {
      const outcome = await scope.readSafe(entry.gateway, 'config', () => entry.gateway.getConfig());
      if (!outcome.ok || !isRecord(outcome.value)) return null;
      const cloned = structuredClone(outcome.value);
      return { ...cloned, bodyId: cloned.bodyId ?? entry.id };
    }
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

  async function readGraph(entry, fallbackSchema = null, scope = null) {
    if (typeof entry.gateway.getGraph === 'function') {
      const graph = await entry.gateway.getGraph();
      if (isRecord(graph)) {
        return { ...graph, bodyId: graph.bodyId ?? entry.id };
      }
    }
    const schema = fallbackSchema ?? await readSchema(entry, null, scope);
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

  async function getTopology(params = {}, parentScope = null) {
    const currentSessionId = normalizeOptionalString(params?.sessionId, 'sessionId');
    const sessionsMap = isRecord(facade.sessions) ? facade.sessions : {};
    const scope = parentScope ?? createReadScope();

    const detailedBodies = await Promise.all(entries().map(async (entry) => {
      const summary = await summarizeBody(entry, scope);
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
          readSchema(entry, summary, scope),
          readConfig(entry, scope),
        ]);
      } catch {
        schema = emptySchema(entry.id, summary.active);
      }
      if (!schema.loaded && typeof entry.gateway.getState === 'function') {
        const stateOutcome = await scope.readSafe(entry.gateway, 'state', () => entry.gateway.getState());
        state = stateOutcome.ok ? stateOutcome.value : null;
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

    ensureAgent(serviceHost.platform, serviceHost.platform, serviceHost.label);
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
      const resolvedCurrent = await resolveSession({ sessionId: currentSessionId }, scope);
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
    const scope = createReadScope();

    const [bodiesInfo, topology, target] = await Promise.all([
      listBodies(scope),
      getTopology({ sessionId }, scope),
      resolveEntry({ bodyId: params?.bodyId, sessionId }, scope),
    ]);
    const resolution = target.resolution ?? await resolveSession({ sessionId }, scope);
    const { entry, resolvedBy } = target;

    const health = typeof entry.gateway.getHealth === 'function'
      ? await scope.readOrThrow(entry.gateway, 'health', () => entry.gateway.getHealth())
      : null;
    const [schema, directGraph, config, state, retiredParts, capabilities, history, actions, pendingNotifications, notificationHistory] = await Promise.all([
      readSchema(entry, health, scope),
      typeof entry.gateway.getGraph === 'function' ? readGraph(entry, null, scope) : null,
      readConfig(entry, scope),
      scope.readOrThrow(entry.gateway, 'state', () => entry.gateway.getState()),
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
    listBodies: () => listBodies(),
    resolveSession: (params) => resolveSession(params),
    getTopology: (params) => getTopology(params),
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
