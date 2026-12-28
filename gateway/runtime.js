import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPlainObject as isRecord } from '../json-safe.js';
import { bodyFileReference } from '../lib/body-files.js';
import { createActionQueue } from './actions.js';
import { getBuildInfo } from './build-info.js';
import { createCheckpointStore, defaultMaxCheckpointBytes, fromOwnEntries, preparedCheckpointVersion } from './checkpoint.js';
import { readManifest, restoreBodyManifest } from './config.js';
import { takeDemandDecision } from './demand-decisions.js';
import { createBodyLogStore, jsonValuesEqual } from './logs.js';
import { buildPartVersions, DEFAULT_MODEL_VERSION, DEFAULT_STATE_VERSION } from './migration.js';
import { createPreMigrationBackup } from './migration-backup.js';
import { createBodyRunner, formatError } from './runner.js';
import { buildDependencyGraph } from './graph.js';
import { projectReads } from './reads.js';
import { computeSessionView } from './session-view.js';
import { createSexualCueMatcher, recordSexualCue } from './sexual-cues.js';
import { createBodySimulation, normalizeExpectedSessionId } from './simulation.js';
import { acquireStateOwner, canonicalStatePath, registerStateOwnerGateway } from './state-owner.js';

const defaultHeartbeatIntervalMs = 60_000;
const defaultMaxActionRecords = 2000;
const defaultActionRetentionMs = 30 * 24 * 60 * 60 * 1000;
const defaultMaxNotifications = 200;
const defaultMaxStateHistory = 500;
const defaultMaxNotificationHistory = 500;
const defaultManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const defaultWriteFreezeReason = 'Body Gateway writes are frozen for plugin update';

function normalizeHostMeta(rawHost) {
  if (rawHost === null || rawHost === undefined) return null;
  if (!isRecord(rawHost)) {
    throw new TypeError('host must be an object or null');
  }
  const platform = typeof rawHost.platform === 'string' && rawHost.platform.trim()
    ? rawHost.platform.trim()
    : 'standalone';
  const label = typeof rawHost.label === 'string' && rawHost.label.trim()
    ? rawHost.label.trim()
    : platform;
  return { platform, label };
}

function classifyModuleSource(mod) {
  let scriptRef = null;
  let origin = 'external';
  if (typeof mod.url === 'string' && mod.url) {
    try {
      const ref = bodyFileReference(mod.url);
      if (ref.startsWith('file:')) {
        scriptRef = `external:${basename(fileURLToPath(mod.url))}`;
        origin = 'external';
      } else {
        scriptRef = ref;
        if (ref.startsWith('organs/human-organs/sexual-response/')) {
          origin = 'nsfw-dlc';
        } else if (ref.startsWith('organs/human-organs/')) {
          origin = 'builtin-organ';
        } else if (ref.startsWith('organs/human-compartments/')) {
          origin = 'builtin-compartment';
        } else if (ref.startsWith('organs/body-inputs/')) {
          origin = 'builtin-input';
        } else if (ref.startsWith('organs/presets/')) {
          origin = 'builtin-preset';
        } else if (ref.startsWith('experiments/')) {
          origin = 'experiment';
        } else {
          origin = 'package';
        }
      }
    } catch {
      scriptRef = null;
      origin = 'external';
    }
  }
  if (origin !== 'nsfw-dlc' && mod.nsfwActionCategories && Object.keys(mod.nsfwActionCategories).length > 0
    && (origin === 'external' || scriptRef?.includes('sexual-response'))) {
    origin = 'nsfw-dlc';
  }
  return { origin, scriptRef };
}

function buildPublicConfig({
  checkpoint,
  bodyDefinition,
  manifest,
  absoluteManifestPath,
  bodyId,
  host,
  requireBinding,
  nsfw,
  nsfwSexual,
  nsfwLactation,
}) {
  const settings = bodyDefinition ?? checkpoint ?? {};
  const rawProfile = isRecord(settings?.profile) ? settings.profile : null;
  const profile = {
    weightKg: typeof rawProfile?.weightKg === 'number' && Number.isFinite(rawProfile.weightKg)
      ? rawProfile.weightKg
      : 75,
    heightCm: typeof rawProfile?.heightCm === 'number' && Number.isFinite(rawProfile.heightCm)
      ? rawProfile.heightCm
      : 170,
    bodyFatPercent: typeof rawProfile?.bodyFatPercent === 'number' && Number.isFinite(rawProfile.bodyFatPercent)
      ? rawProfile.bodyFatPercent
      : null,
    timezoneOffsetMin: typeof rawProfile?.timezoneOffsetMin === 'number' && Number.isFinite(rawProfile.timezoneOffsetMin)
      ? rawProfile.timezoneOffsetMin
      : null,
    lactating: Boolean(rawProfile?.lactating),
    ...(Array.isArray(rawProfile?.favoriteFoodIds) && rawProfile.favoriteFoodIds.length > 0
      ? { favoriteFoodIds: [...rawProfile.favoriteFoodIds] }
      : {}),
    isDefault: rawProfile === null,
  };
  const parameters = isRecord(settings?.parameters) ? structuredClone(settings.parameters) : {};
  const thermalDefaults = isRecord(manifest?.thermalDefaults) ? structuredClone(manifest.thermalDefaults) : {};
  return {
    bodyId: bodyId ?? null,
    host: host ? { ...host } : null,
    checkpointVersion: checkpoint?.schemaVersion ?? (bodyDefinition ? preparedCheckpointVersion : 2),
    sourceKind: bodyDefinition ? 'v3-checkpoint' : 'manifest',
    manifestName: bodyDefinition || !absoluteManifestPath ? null : basename(absoluteManifestPath),
    active: Boolean(checkpoint?.active),
    requireBinding: Boolean(requireBinding),
    catchUpMinutes: typeof manifest?.catchUpMinutes === 'number' ? manifest.catchUpMinutes : null,
    scriptTimeoutMs: typeof manifest?.scriptTimeoutMs === 'number' ? manifest.scriptTimeoutMs : null,
    profile,
    parameters,
    parameterOverrideCount: Object.keys(parameters).length,
    thermalDefaults,
    nsfw: Boolean(nsfw),
    nsfwSexual: Boolean(nsfwSexual),
    nsfwLactation: Boolean(nsfwLactation),
  };
}

function buildPublicSchema({ bodyId, active, loaded, modules, assembly }) {
  const sanitizedModules = modules.map((mod) => {
    const { origin, scriptRef } = classifyModuleSource(mod);
    return {
      id: mod.id,
      origin,
      ...(scriptRef ? { scriptRef } : {}),
      stateVersion: mod.stateVersion ?? DEFAULT_STATE_VERSION,
      modelVersion: mod.modelVersion ?? DEFAULT_MODEL_VERSION,
      actionTypes: [...(mod.actionTypes ?? [])],
      fields: structuredClone(mod.fields ?? {}),
      ...(mod.display !== undefined ? { display: structuredClone(mod.display) } : {}),
      ...(Array.isArray(mod.resetOnStart) && mod.resetOnStart.length > 0
        ? { resetOnStart: [...mod.resetOnStart] }
        : {}),
      ...(mod.nsfwActionCategories ? { nsfwActionCategories: structuredClone(mod.nsfwActionCategories) } : {}),
    };
  });
  const transfers = [];
  for (const mod of sanitizedModules) {
    for (const [fromField, decl] of Object.entries(mod.fields)) {
      if (!Array.isArray(decl?.transferOut)) continue;
      for (const ref of decl.transferOut) {
        if (typeof ref !== 'string') continue;
        const dot = ref.indexOf('.');
        if (dot <= 0 || dot === ref.length - 1) continue;
        transfers.push({
          fromPart: mod.id,
          fromField,
          toPart: ref.slice(0, dot),
          toField: ref.slice(dot + 1),
          unit: decl.unit ?? '',
        });
      }
    }
  }
  return {
    schemaVersion: 1,
    bodyId: bodyId ?? null,
    active: Boolean(active),
    loaded: Boolean(loaded),
    assembly: assembly ? structuredClone(assembly) : null,
    modules: sanitizedModules,
    transfers,
    reads: projectReads(modules),
  };
}

// 适配器真实性令牌：只有 startBodyRuntime 创建的 runtime 才能创建适配器，
// 防止外部把任意鸭子类型对象塞进共享数据面。
const genuineRuntimes = new WeakSet();

/**
 * 独立身体运行内核：时钟、动作队列、绑定、检查点提交与通知，不绑定任何监听端口。
 * 与 startGateway 共享同一份启动语义——唯一差别是 HTTP 外壳把监听动作注入
 * beforeCommit 钩子，保证「监听在首次提交之前」的失败语义一致保留。
 * 生命周期由创建者（owner）管理：stop 排空后清退全部订阅并释放写权。
 */
export function startBodyRuntime({
  bodyId = null,
  host = null,
  manifestPath = defaultManifestPath,
  statePath,
  heartbeatIntervalMs = defaultHeartbeatIntervalMs,
  autoTick = true,
  now = Date.now,
  maxActionRecords = defaultMaxActionRecords,
  actionRetentionMs = defaultActionRetentionMs,
  maxNotifications = defaultMaxNotifications,
  maxCheckpointBytes = defaultMaxCheckpointBytes,
  maxStateHistory = defaultMaxStateHistory,
  maxNotificationHistory = defaultMaxNotificationHistory,
  requireBinding = false,
  demandDecisions = false,
  initialWriteFrozen = false,
  initialWriteFreezeReason = null,
  defaultNsfw = false,
  defaultNsfwSexual,
  defaultNsfwLactation,
  legacyStatePath,
  coordinateBind,
  stateOwnerReservation = null,
  beforeCommit = null,
  telemetry = null,
} = {}) {
  if (bodyId !== null && (typeof bodyId !== 'string' || !bodyId.trim())) {
    throw new TypeError('bodyId must be a nonempty string or null');
  }
  const normalizedBodyId = bodyId === null ? null : bodyId.trim();
  const normalizedHost = normalizeHostMeta(host);
  if (typeof requireBinding !== 'boolean') throw new TypeError('requireBinding must be a boolean');
  if (typeof demandDecisions !== 'boolean') throw new TypeError('demandDecisions must be a boolean');
  if (typeof initialWriteFrozen !== 'boolean') throw new TypeError('initialWriteFrozen must be a boolean');
  if (initialWriteFreezeReason !== null && initialWriteFreezeReason !== undefined
    && typeof initialWriteFreezeReason !== 'string') {
    throw new TypeError('initialWriteFreezeReason must be a string or null');
  }
  if (typeof defaultNsfw !== 'boolean') throw new TypeError('defaultNsfw must be a boolean');
  if (defaultNsfwSexual !== undefined && typeof defaultNsfwSexual !== 'boolean') {
    throw new TypeError('defaultNsfwSexual must be a boolean');
  }
  if (defaultNsfwLactation !== undefined && typeof defaultNsfwLactation !== 'boolean') {
    throw new TypeError('defaultNsfwLactation must be a boolean');
  }
  const defaultNsfwSexualFallback = defaultNsfwSexual ?? defaultNsfw;
  const defaultNsfwLactationFallback = defaultNsfwLactation ?? defaultNsfw;
  if (legacyStatePath !== undefined && legacyStatePath !== null && typeof legacyStatePath !== 'string') {
    throw new TypeError('legacyStatePath must be a string or null');
  }
  if (typeof statePath !== 'string' || !statePath) {
    throw new TypeError('statePath is required');
  }
  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1 || heartbeatIntervalMs > 2_147_483_647) {
    throw new TypeError('heartbeatIntervalMs must be a positive integer within the timer range');
  }
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  if (!Number.isInteger(maxActionRecords) || maxActionRecords < 1) {
    throw new TypeError('maxActionRecords must be a positive integer');
  }
  if (!Number.isInteger(actionRetentionMs) || actionRetentionMs < 0) {
    throw new TypeError('actionRetentionMs must be a nonnegative integer');
  }
  if (!Number.isInteger(maxNotifications) || maxNotifications < 1) {
    throw new TypeError('maxNotifications must be a positive integer');
  }
  if (!Number.isInteger(maxCheckpointBytes) || maxCheckpointBytes < 1024) {
    throw new TypeError('maxCheckpointBytes must be an integer of at least 1024');
  }
  if (beforeCommit !== null && typeof beforeCommit !== 'function') {
    throw new TypeError('beforeCommit must be a function or null');
  }
  const absoluteManifestPath = manifestPath === null ? null : resolve(manifestPath);
  // 单写者：读档前独占规范存档（规范路径旁 sidecar 上的 SQLite BEGIN EXCLUSIVE）。
  // 占用或硬链接等获取失败延后到 boot 经 .ready 拒绝，保持构造函数同步返回；
  // 受控管理事务经 stateOwnerReservation 在原实例完全释放后显式交接同路径所有权。
  let owner = null;
  let ownerError = null;
  try {
    owner = acquireStateOwner(statePath, { reservation: stateOwnerReservation });
  } catch (error) {
    ownerError = error;
  }
  let destination;
  if (owner) {
    destination = owner.canonicalPath;
  } else {
    try {
      destination = canonicalStatePath(statePath);
    } catch (error) {
      ownerError ??= error;
      destination = resolve(statePath);
    }
  }
  const logStore = createBodyLogStore({
    statePath: destination,
    now,
    maxStateEntries: maxStateHistory,
    maxNotificationEntries: maxNotificationHistory,
    immutableSnapshots: true,
    telemetry,
  });
  const store = createCheckpointStore({
    statePath: destination,
    legacyStatePath: absoluteManifestPath === null ? null
      : legacyStatePath === undefined ? join(dirname(absoluteManifestPath), 'body-state.json') : legacyStatePath,
    maxCheckpointBytes,
    maxActionRecords,
    actionRetentionMs,
    now,
    telemetry,
  });
  let saved;
  let bodyDefinition;
  let manifest;
  let loadError;
  if (ownerError) {
    loadError = ownerError;
  } else {
    try {
      saved = store.load();
      if (saved?.schemaVersion === preparedCheckpointVersion) {
        bodyDefinition = saved.bodyDefinition;
        manifest = restoreBodyManifest(bodyDefinition);
      } else if (absoluteManifestPath === null) {
        if (saved === null) {
          throw new Error(`No prepared body checkpoint at ${destination}. Create one with tools/create-body.mjs.`);
        }
        throw new Error(`The checkpoint at ${destination} uses the legacy format. Set manifestPath to its manifest or create a v3 checkpoint at a new path.`);
      }
    } catch (error) {
      loadError = error;
    }
  }
  if (!loadError && !manifest) {
    try {
      manifest = readManifest(absoluteManifestPath);
    } catch (error) {
      owner?.release();
      throw error;
    }
  }
  const activeNsfw = (checkpoint) => activeNsfwSexual(checkpoint) || activeNsfwLactation(checkpoint);
  const activeNsfwSexual = (checkpoint) => Boolean(
    checkpoint?.nsfwSexual ?? checkpoint?.nsfw ?? defaultNsfwSexualFallback,
  );
  const activeNsfwLactation = (checkpoint) => Boolean(
    checkpoint?.nsfwLactation ?? checkpoint?.nsfw ?? defaultNsfwLactationFallback,
  );
  const actions = createActionQueue({
    store,
    now,
    heartbeatIntervalMs,
    requireBinding,
    isNsfwSexualEnabled: activeNsfwSexual,
    isNsfwLactationEnabled: activeNsfwLactation,
  });
  let runner;
  try {
    runner = manifest && createBodyRunner({
      ...manifest,
      parameterFiles: bodyDefinition?.parameterFiles,
      telemetry,
    });
    if (runner && telemetry?._attachRunner) telemetry._attachRunner(runner);
  } catch (error) {
    owner?.release();
    throw error;
  }
  let stopping = false;
  let writeFrozen = Boolean(initialWriteFrozen);
  let writeFreezeReason = writeFrozen
    ? (initialWriteFreezeReason || defaultWriteFreezeReason)
    : null;
  let booted = false;
  let shutdown;
  let matchSexualCue;
  const currentBuildInfo = getBuildInfo();
  let assemblyInfo = {
    checkpointVersion: bodyDefinition ? preparedCheckpointVersion : (saved?.schemaVersion ?? 2),
    sourceKind: bodyDefinition ? 'v3-checkpoint' : 'manifest',
    manifestName: bodyDefinition || !absoluteManifestPath ? null : basename(absoluteManifestPath),
    host: normalizedHost,
    buildInfo: currentBuildInfo,
  };
  let publicSchema = buildPublicSchema({
    bodyId: normalizedBodyId,
    active: false,
    loaded: false,
    modules: [],
    assembly: assemblyInfo,
  });
  let loadedGraphModules = [];
  let loadedModuleIds = [];

  // 订阅表：只在批次提交成功后按序同步发布；监听器异常相互隔离，绝不回流仿真。
  const listeners = new Map();
  let nextListenerId = 0;

  function publishSettled(detail) {
    if (listeners.size === 0) return;
    const event = {
      type: 'settled',
      actionIds: [...detail.actionIds],
      notifications: structuredClone(detail.notifications),
      simulatedSeconds: detail.simulatedSeconds,
      wallTimeMs: detail.wallTimeMs,
      targetSimulatedSeconds: detail.targetSimulatedSeconds,
    };
    // 发布时快照订阅表：本轮注册的监听器不级联接收同一事件；
    // 逐项调用前复查成员关系，前序监听器退订的后续监听器不再收到；
    // 每个监听器拿独立副本，篡改自己那份不影响其他监听器。
    const snapshot = [...listeners.entries()];
    for (const [id, listener] of snapshot) {
      if (listeners.get(id) !== listener) continue;
      try {
        const outcome = listener(structuredClone(event));
        if (outcome && typeof outcome.then === 'function') {
          outcome.catch((error) => {
            console.error('Body runtime listener rejected', error);
          });
        }
      } catch (error) {
        console.error('Body runtime listener failed', error);
      }
    }
  }

  const simulation = createBodySimulation({
    store,
    actions,
    runner,
    logs: logStore,
    bodyId: normalizedBodyId,
    host: normalizedHost,
    getAssemblyInfo: () => assemblyInfo,
    getModuleIds: () => loadedModuleIds,
    now,
    autoTick,
    heartbeatIntervalMs,
    catchUpMinutes: manifest?.catchUpMinutes,
    maxNotifications,
    isStopping: () => stopping,
    requireBinding,
    demandDecisions,
    isWriteFrozen: () => writeFrozen,
    getNsfw: activeNsfw,
    getNsfwSexual: activeNsfwSexual,
    getNsfwLactation: activeNsfwLactation,
    onBatchCommitted: publishSettled,
    telemetry,
  });

  function writeFrozenResponse() {
    const message = writeFreezeReason || defaultWriteFreezeReason;
    return {
      statusCode: 503,
      code: 'DSH_WRITE_FROZEN',
      body: { error: message, code: 'DSH_WRITE_FROZEN' },
    };
  }

  function createWriteFrozenError() {
    const error = new Error(writeFreezeReason || defaultWriteFreezeReason);
    error.code = 'DSH_WRITE_FROZEN';
    error.statusCode = 503;
    return error;
  }

  function requireWritable() {
    if (writeFrozen) throw createWriteFrozenError();
  }

  // 绑定三入口的成功返回结构相同；拒绝与会话已变更由 simulation 抛错，不在这里构造。
  function bindingResult(updated) {
    return {
      ok: true,
      active: updated.active,
      dormant: simulation.isDormant(updated),
      boundSessionId: updated.boundSessionId ?? null,
      nsfw: activeNsfw(updated),
      nsfwSexual: activeNsfwSexual(updated),
      nsfwLactation: activeNsfwLactation(updated),
    };
  }

  async function bindSession(sessionId) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    requireWritable();
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new TypeError('sessionId must be a nonempty string');
    }
    const normalized = sessionId.trim();
    const bind = () => simulation.bind(normalized);
    const updated = coordinateBind ? await coordinateBind(normalized, bind) : await bind();
    return bindingResult(updated);
  }

  async function unbindSession(expectedSessionId = null) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    requireWritable();
    const updated = await simulation.unbind(expectedSessionId);
    return bindingResult(updated);
  }

  async function handoverSession(sessionId, options = {}) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    requireWritable();
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new TypeError('sessionId must be a nonempty string');
    }
    if (!isRecord(options)) {
      throw new TypeError('options must be an object');
    }
    const { expectedSessionId = null } = options;
    const expected = normalizeExpectedSessionId(expectedSessionId);
    const normalized = sessionId.trim();
    const handover = () => simulation.handover(normalized, { expectedSessionId: expected });
    const updated = coordinateBind ? await coordinateBind(normalized, handover) : await handover();
    return bindingResult(updated);
  }

  function requireReady() {
    if (!store.current) throw new Error('Body Gateway is not ready');
    return store.current;
  }

  // 每实例有界只读缓存：全部位于 startBodyRuntime 闭包内（重启/热重载自动清空），
  // 以已提交对象引用或观测拓扑版本为键（写失败绝不进入缓存），JS getter 恒返回独立克隆。
  const MAX_JSON_CACHE_ENTRY_BYTES = 4 * 1024 * 1024;
  let stateJsonNormalCache = null; // { snapshotRef, buf }
  let stateJsonFrozenCache = null; // { snapshotRef, retiredRef, buf }
  let schemaJsonCache = null; // { schemaRef, buf }
  let configCache = null; // { schemaVersion, active, profileRef, parametersRef, nsfw, nsfwSexual, nsfwLactation, value, buf }
  let graphTopologyCache = null; // { active, loaded, modulesRef, topologyVersion, graph }
  let graphJsonCache = null; // { active, loaded, modulesRef, topologyVersion, observedRounds, lastObservedSimulatedSeconds, buf }

  function encodeBoundedJsonBuffer(value) {
    const buf = Buffer.from(JSON.stringify(value), 'utf8');
    return { buf, cacheable: buf.byteLength <= MAX_JSON_CACHE_ENTRY_BYTES };
  }

  function getStateJson({ includeFrozen = false } = {}) {
    const checkpoint = requireReady();
    const snapshotRef = checkpoint.snapshot;
    if (!includeFrozen) {
      if (stateJsonNormalCache && stateJsonNormalCache.snapshotRef === snapshotRef) {
        return stateJsonNormalCache.buf;
      }
      const { buf, cacheable } = encodeBoundedJsonBuffer(snapshotRef);
      stateJsonNormalCache = cacheable ? { snapshotRef, buf } : null;
      return buf;
    }
    const retiredRef = checkpoint.retiredParts ?? null;
    if (
      stateJsonFrozenCache
      && stateJsonFrozenCache.snapshotRef === snapshotRef
      && stateJsonFrozenCache.retiredRef === retiredRef
    ) {
      return stateJsonFrozenCache.buf;
    }
    const { buf, cacheable } = encodeBoundedJsonBuffer({
      ...snapshotRef,
      retiredParts: retiredRef ?? {},
    });
    stateJsonFrozenCache = cacheable ? { snapshotRef, retiredRef, buf } : null;
    return buf;
  }

  function getSchema() {
    requireReady();
    return structuredClone(publicSchema);
  }

  function getSchemaJson() {
    requireReady();
    if (schemaJsonCache && schemaJsonCache.schemaRef === publicSchema) {
      return schemaJsonCache.buf;
    }
    const { buf, cacheable } = encodeBoundedJsonBuffer(publicSchema);
    schemaJsonCache = cacheable ? { schemaRef: publicSchema, buf } : null;
    return buf;
  }

  function resolveCachedGraph() {
    const active = Boolean(publicSchema.active);
    const loaded = Boolean(publicSchema.loaded);
    const modulesRef = loadedGraphModules;
    const meta = loaded
      ? simulation.getObservedMeta()
      : { topologyVersion: -1, observedRounds: 0, lastObservedSimulatedSeconds: null };
    if (
      !graphTopologyCache
      || graphTopologyCache.active !== active
      || graphTopologyCache.loaded !== loaded
      || graphTopologyCache.modulesRef !== modulesRef
      || graphTopologyCache.topologyVersion !== meta.topologyVersion
    ) {
      const built = buildDependencyGraph({
        bodyId: normalizedBodyId,
        active,
        loaded,
        modules: modulesRef,
        observed: loaded ? simulation.getObservedReads() : null,
      });
      graphTopologyCache = {
        active,
        loaded,
        modulesRef,
        topologyVersion: meta.topologyVersion,
        graph: built,
      };
      graphJsonCache = null;
    } else {
      // 拓扑无新边时跳过 Tarjan SCC 与边集重排，仅同步 3 个轮次标量。
      const cached = graphTopologyCache.graph;
      cached.generatedFrom.observedRounds = meta.observedRounds;
      cached.generatedFrom.lastObservedSimulatedSeconds = meta.lastObservedSimulatedSeconds;
      cached.diagnostics.observedDiff.observedRounds = meta.observedRounds;
    }
    return { active, loaded, modulesRef, meta, graph: graphTopologyCache.graph };
  }

  function getGraph() {
    requireReady();
    return structuredClone(resolveCachedGraph().graph);
  }

  function getGraphJson() {
    requireReady();
    const { active, loaded, modulesRef, meta, graph } = resolveCachedGraph();
    if (
      graphJsonCache
      && graphJsonCache.active === active
      && graphJsonCache.loaded === loaded
      && graphJsonCache.modulesRef === modulesRef
      && graphJsonCache.topologyVersion === meta.topologyVersion
      && graphJsonCache.observedRounds === meta.observedRounds
      && graphJsonCache.lastObservedSimulatedSeconds === meta.lastObservedSimulatedSeconds
    ) {
      return graphJsonCache.buf;
    }
    const { buf, cacheable } = encodeBoundedJsonBuffer(graph);
    graphJsonCache = cacheable
      ? {
        active,
        loaded,
        modulesRef,
        topologyVersion: meta.topologyVersion,
        observedRounds: meta.observedRounds,
        lastObservedSimulatedSeconds: meta.lastObservedSimulatedSeconds,
        buf,
      }
      : null;
    return buf;
  }

  function resolveCachedConfig(checkpoint) {
    const schemaVersion = checkpoint?.schemaVersion;
    const active = Boolean(checkpoint?.active);
    const profileRef = bodyDefinition ? bodyDefinition.profile : checkpoint?.profile;
    const parametersRef = bodyDefinition ? bodyDefinition.parameters : checkpoint?.parameters;
    const nsfw = activeNsfw(checkpoint);
    const nsfwSexual = activeNsfwSexual(checkpoint);
    const nsfwLactation = activeNsfwLactation(checkpoint);
    if (
      configCache
      && configCache.schemaVersion === schemaVersion
      && configCache.active === active
      && configCache.profileRef === profileRef
      && configCache.parametersRef === parametersRef
      && configCache.nsfw === nsfw
      && configCache.nsfwSexual === nsfwSexual
      && configCache.nsfwLactation === nsfwLactation
    ) {
      return configCache;
    }
    const value = buildPublicConfig({
      checkpoint,
      bodyDefinition,
      manifest,
      absoluteManifestPath,
      bodyId: normalizedBodyId,
      host: normalizedHost,
      requireBinding,
      nsfw,
      nsfwSexual,
      nsfwLactation,
    });
    configCache = {
      schemaVersion,
      active,
      profileRef,
      parametersRef,
      nsfw,
      nsfwSexual,
      nsfwLactation,
      value,
      buf: null,
    };
    return configCache;
  }

  function getConfig() {
    const checkpoint = requireReady();
    return structuredClone(resolveCachedConfig(checkpoint).value);
  }

  function getConfigJson() {
    const checkpoint = requireReady();
    const entry = resolveCachedConfig(checkpoint);
    if (entry.buf !== null) return entry.buf;
    const { buf, cacheable } = encodeBoundedJsonBuffer(entry.value);
    if (cacheable) entry.buf = buf;
    return buf;
  }

  function listActions(options = {}) {
    requireReady();
    return actions.list(options);
  }

  function listActionsJson(options = {}) {
    requireReady();
    return actions.listJson(options);
  }

  function enqueue(payload) {
    if (stopping) return { statusCode: 503, body: { error: 'Body Gateway is stopping' } };
    if (writeFrozen) return writeFrozenResponse();
    return actions.enqueue(payload, { fatal: simulation.isFatal() });
  }

  function ackNotification(id, meta = {}) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    requireWritable();
    const existing = store.current.notifications.find((notification) => notification.id === id) ?? null;
    const result = store.ackNotification(id);
    if (result.acked || existing) {
      logStore.recordNotificationAck(existing ?? { id }, {
        messageId: typeof meta?.messageId === 'string' && meta.messageId ? meta.messageId : null,
        ackedAtWallTimeMs: now(),
        insertedAtWallTimeMs: Number.isSafeInteger(meta?.insertedAtWallTimeMs) && meta.insertedAtWallTimeMs >= 0
          ? meta.insertedAtWallTimeMs
          : null,
      });
    }
    return result;
  }

  function confirmNotificationInserted({
    messageId = null,
    notificationId = null,
    insertedAtWallTimeMs = null,
  } = {}) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    requireWritable();
    return logStore.recordNotificationInserted({
      messageId,
      notificationId,
      insertedAtWallTimeMs: Number.isSafeInteger(insertedAtWallTimeMs) && insertedAtWallTimeMs >= 0
        ? insertedAtWallTimeMs
        : now(),
    });
  }

  function getStateHistory(options = {}) {
    requireReady();
    return logStore.getStateHistory(options);
  }

  function getStateHistoryJson(options = {}) {
    requireReady();
    return logStore.getStateHistoryJson(options);
  }

  function getNotificationHistory(options = {}) {
    requireReady();
    return logStore.getNotificationHistory(options);
  }

  async function boot() {
    if (loadError) throw loadError;
    let modules = [];
    if (saved?.active !== false) {
      try {
        const bodySettings = bodyDefinition ?? saved;
        modules = await runner.describe({
          profile: bodySettings?.profile ?? null,
          parameters: bodySettings?.parameters ?? null,
          nsfw: activeNsfw(saved),
          nsfwSexual: activeNsfwSexual(saved),
          nsfwLactation: activeNsfwLactation(saved),
        });
        if (bodyDefinition && (modules.length !== bodyDefinition.moduleIds.length
          || modules.some(({ id }, index) => id !== bodyDefinition.moduleIds[index]))) {
          throw new Error('Installed module IDs differ from the saved body definition. Rebuild the body or reinstall its modules.');
        }
      } catch (error) {
        throw new Error(`Failed to load body modules: ${formatError(error)}`, { cause: error });
      }
      actions.register(modules);
      const phrases = modules.flatMap(({ sexualCuePhrases = [] }) => sexualCuePhrases);
      if (phrases.length) matchSexualCue = createSexualCueMatcher(phrases);
    }

    if (stopping) return null;
    let preparedSaved = saved;
    let migrationResult = { migratedParts: [] };
    if (saved !== null && saved.active !== false) {
      if (!bodyDefinition) {
        const savedActive = saved.snapshot?.parts ?? {};
        const savedRetired = isRecord(saved.retiredParts) ? saved.retiredParts : {};
        for (const mod of modules) {
          const existsInSaved = Object.hasOwn(savedActive, mod.id) || Object.hasOwn(savedRetired, mod.id);
          const sv = mod.stateVersion ?? DEFAULT_STATE_VERSION;
          const mv = mod.modelVersion ?? DEFAULT_MODEL_VERSION;
          if (existsInSaved && (sv !== DEFAULT_STATE_VERSION || mv !== DEFAULT_MODEL_VERSION)) {
            throw new Error(
              `Body part "${mod.id}" requires explicit state/model versioning (${sv}/${mv}), `
              + `which is unsupported on legacy schemaVersion ${saved.schemaVersion} checkpoint at ${destination}; `
              + 'convert to a v3 checkpoint first.',
            );
          }
        }
      } else {
        migrationResult = await runner.migrateParts({
          parts: saved.snapshot?.parts ?? {},
          retiredParts: isRecord(saved.retiredParts) ? saved.retiredParts : {},
          partVersions: saved.partVersions ?? null,
          statePath: destination,
          context: {
            simulatedSeconds: saved.snapshot?.simulatedSeconds ?? 0,
            wallTimeMs: saved.wallTimeMs ?? 0,
            profile: bodyDefinition.profile ?? null,
            parameters: bodyDefinition.parameters ?? null,
            parameterFiles: bodyDefinition.parameterFiles ?? {},
          },
        });
        const nextActiveParts = {
          ...(saved.snapshot?.parts ?? {}),
          ...migrationResult.activeUpdates,
        };
        const savedRetiredMap = isRecord(saved.retiredParts) ? saved.retiredParts : {};
        const nextRetiredParts = {
          ...savedRetiredMap,
          ...migrationResult.retiredUpdates,
        };
        const mountedIds = new Set(modules.map(({ id }) => id));
        const frozenPartIds = [...new Set([
          ...Object.keys(nextRetiredParts).filter((id) => !mountedIds.has(id)),
          ...Object.keys(nextActiveParts).filter((id) => !mountedIds.has(id)),
        ])];
        preparedSaved = {
          ...saved,
          partVersions: buildPartVersions({
            mounted: modules,
            frozenPartIds,
            savedPartVersions: saved.partVersions ?? null,
          }),
          buildInfo: currentBuildInfo,
          snapshot: {
            ...saved.snapshot,
            parts: fromOwnEntries(Object.entries(nextActiveParts)),
          },
          ...(Object.keys(nextRetiredParts).length > 0
            ? { retiredParts: fromOwnEntries(Object.entries(nextRetiredParts)) }
            : {}),
        };
      }
    }

    const traceLifecycle = typeof telemetry?.onCatchUpLifecycle === 'function';
    const tBootStart = traceLifecycle ? process.hrtime.bigint() : 0n;
    const initial = await simulation.restore(preparedSaved, modules, manifest.initializers);
    if (stopping) return null;
    const tAfterRestore = traceLifecycle ? process.hrtime.bigint() : 0n;

    loadedModuleIds = initial.active ? modules.map(({ id }) => id) : [];
    assemblyInfo = {
      checkpointVersion: initial.schemaVersion ?? (bodyDefinition ? preparedCheckpointVersion : 2),
      sourceKind: bodyDefinition ? 'v3-checkpoint' : 'manifest',
      manifestName: bodyDefinition || !absoluteManifestPath ? null : basename(absoluteManifestPath),
      host: normalizedHost,
      buildInfo: currentBuildInfo,
    };
    publicSchema = buildPublicSchema({
      bodyId: normalizedBodyId,
      active: initial.active,
      loaded: initial.active,
      modules: initial.active ? modules : [],
      assembly: assemblyInfo,
    });
    loadedGraphModules = initial.active
      ? modules.map((mod) => ({
        id: mod.id,
        origin: classifyModuleSource(mod).origin,
        fields: structuredClone(mod.fields ?? {}),
        ...(mod.reads === undefined ? {} : { reads: structuredClone(mod.reads) }),
        inject: Array.isArray(mod.inject) ? structuredClone(mod.inject) : [],
      }))
      : [];

    // 首次提交前的外壳钩子：HTTP 外壳在这里完成监听，监听失败则 boot 拒绝、
    // store.commit 不会执行，「启动失败不落盘」语义与监听顺序一起保留。
    if (beforeCommit) {
      await beforeCommit();
    }
    if (stopping) return null;
    const tBeforeCommit = traceLifecycle ? process.hrtime.bigint() : 0n;
    if (
      saved !== null
      && saved.active !== false
      && bodyDefinition
      && (migrationResult.migratedParts.length > 0
        || !jsonValuesEqual(saved.partVersions ?? null, initial.partVersions ?? null))
    ) {
      createPreMigrationBackup(destination, { stamp: now() });
    }
    store.commit(initial);
    const tAfterCommit = traceLifecycle ? process.hrtime.bigint() : 0n;
    if (saved === null || (bodyDefinition && saved.startup === null)) {
      logStore.recordStateCommit(store.current, { reason: 'boot' });
    } else if (
      initial.startup.caughtUpSeconds > 0
      || !jsonValuesEqual(saved.snapshot?.parts ?? {}, store.current.snapshot.parts)
    ) {
      logStore.seedBaseline(saved.snapshot);
      logStore.recordStateCommit(store.current, {
        reason: initial.startup.caughtUpSeconds > 0 ? 'catch-up' : 'startup',
      });
    } else {
      logStore.seedBaseline(store.current.snapshot);
    }
    if (traceLifecycle) {
      const tAfterLog = process.hrtime.bigint();
      telemetry.onCatchUpLifecycle({
        phase: 'bootPreAndRestore',
        durationMs: Number(tAfterRestore - tBootStart) / 1e6,
      });
      telemetry.onCatchUpLifecycle({
        phase: 'postCatchUpSchemaAndListen',
        durationMs: Number(tBeforeCommit - tAfterRestore) / 1e6,
      });
      telemetry.onCatchUpLifecycle({
        phase: 'finalUnifiedCommit',
        durationMs: Number(tAfterCommit - tBeforeCommit) / 1e6,
      });
      telemetry.onCatchUpLifecycle({
        phase: 'finalUnifiedLog',
        durationMs: Number(tAfterLog - tAfterCommit) / 1e6,
      });
    }
    const info = {
      bodyId: normalizedBodyId,
      port: null,
      statePath: destination,
      active: initial.active,
    };
    console.log(`DSH Body Runtime ready at ${info.statePath}`);
    if (!initial.active) {
      console.log('Body is paused (active=false); no body scripts were loaded');
    } else if (simulation.isDormant(initial)) {
      console.log(`Loaded ${modules.length} heartbeat script(s); body is dormant until bound to a session`);
    } else {
      console.log(`Loaded ${modules.length} heartbeat script(s) and ${manifest.initializers.length} startup script(s) configured`);
    }
    console.log(`Body startup ${JSON.stringify(initial.startup)}`);
    simulation.start();
    booted = true;
    return info;
  }

  const ready = boot().catch(async (error) => {
    await Promise.allSettled([runner?.close()]);
    // 启动失败即释放写权：继任实例（含受控管理事务的交接预留）可接管同一路径。
    owner?.release();
    if (!stopping) throw error;
    return null;
  });

  function stop() {
    stopping = true;
    shutdown ??= Promise.allSettled([ready, simulation.stop(), runner?.close()])
      .then(() => {
        // 排空完成后才释放写权并清退订阅；幂等，且停机窗口内铸造的交接预留会继续占住锁。
        listeners.clear();
        owner?.release();
      });
    return shutdown;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    if (stopping) throw new Error('Body Gateway is stopping');
    const id = ++nextListenerId;
    listeners.set(id, listener);
    let activeSubscription = true;
    return () => {
      if (!activeSubscription) return;
      activeSubscription = false;
      listeners.delete(id);
    };
  }

  function getSessionView(sessionId) {
    const checkpoint = requireReady();
    return computeSessionView({
      checkpoint,
      fatal: simulation.isFatal(),
      dormant: simulation.isDormant(checkpoint),
      requireBinding,
      sleepMounted: checkpoint.active === true ? loadedModuleIds.includes('sleep') : true,
      nsfw: activeNsfw(checkpoint),
      nsfwSexual: activeNsfwSexual(checkpoint),
      nsfwLactation: activeNsfwLactation(checkpoint),
    }, sessionId);
  }

  const runtime = {
    ready,
    stop,
    async tick() {
      if (writeFrozen) throw createWriteFrozenError();
      return simulation.tick();
    },
    subscribe,
    getSessionView,
    async setWriteFrozen(frozen, reason) {
      if (frozen) {
        writeFrozen = true;
        writeFreezeReason = reason || defaultWriteFreezeReason;
        const pendingHeartbeat = simulation.pauseAutoHeartbeat();
        if (pendingHeartbeat) await pendingHeartbeat.catch(() => undefined);
        return;
      }
      writeFrozen = false;
      writeFreezeReason = null;
      if (booted && !stopping && store.current?.active && !simulation.isDormant(store.current)) {
        simulation.resumeAutoHeartbeat();
      }
    },
    isWriteFrozen: () => writeFrozen,
    getWriteFreezeReason: () => writeFreezeReason,
    takeDemandOpportunity(sessionId) {
      if (stopping || writeFrozen || !demandDecisions) return null;
      const current = requireReady();
      const view = getSessionView(sessionId);
      if (!view.bound || !view.engaged || view.sleeping) return null;
      const decision = takeDemandDecision(current, (type) => Object.hasOwn(actions.capabilities(), type));
      if (!decision) return null;
      store.commit(decision.checkpoint);
      return decision.opportunity;
    },
    recordDemandDecision(input) {
      const sessionId = typeof input === 'string' ? input : input?.sessionId;
      if (typeof sessionId !== 'string' || !sessionId) return null;
      return runtime.takeDemandOpportunity(sessionId);
    },
    recordSexualCue(input) {
      const current = requireReady();
      if (stopping || writeFrozen || !matchSexualCue || !activeNsfwSexual(current) || simulation.isFatal()) return false;
      const next = recordSexualCue(current, input, matchSexualCue);
      if (!next) return false;
      store.commit(next);
      return true;
    },
    submitAction(payload) {
      requireReady();
      return enqueue(payload);
    },
    submitTranslatedActions(payloads, requestDigest) {
      requireReady();
      if (stopping) return { statusCode: 503, body: { error: 'Body Gateway is stopping' } };
      if (writeFrozen) return writeFrozenResponse();
      return actions.enqueueTranslation(payloads, requestDigest, { fatal: simulation.isFatal() });
    },
    getTranslatedAction(primaryId, requestDigest) {
      requireReady();
      return actions.lookupTranslation(primaryId, requestDigest);
    },
    getSnapshot() {
      return structuredClone(requireReady().snapshot);
    },
    getState() {
      return structuredClone(requireReady().snapshot);
    },
    getStateJson,
    getRetiredParts() {
      return structuredClone(requireReady().retiredParts ?? {});
    },
    getSchema,
    getSchemaJson,
    getGraph,
    getGraphJson,
    getConfig,
    getConfigJson,
    listActions,
    listActionsJson,
    getAction(id) {
      const { actions: records } = requireReady();
      return Object.hasOwn(records, id) ? structuredClone(records[id]) : null;
    },
    getReceipt(id) {
      const { actions: records } = requireReady();
      return Object.hasOwn(records, id) ? structuredClone(records[id]) : null;
    },
    getCapabilities() {
      requireReady();
      return actions.capabilities();
    },
    getActions() {
      const current = requireReady();
      return {
        pendingActionIds: [...current.pendingActionIds],
        activeBatchActionIds: [...(current.activeBatch?.actionIds ?? [])],
      };
    },
    getNsfwActionCategories() {
      return actions.getNsfwCategories();
    },
    getNotifications() {
      const list = requireReady().notifications;
      return list.length === 0 ? [] : structuredClone(list);
    },
    ackNotification,
    confirmNotificationInserted,
    getStateHistory,
    getStateHistoryJson,
    getNotificationHistory,
    bindSession,
    unbindSession,
    handoverSession,
    getHealth(port = null) {
      requireReady();
      return {
        ...simulation.health(port),
        buildInfo: { ...currentBuildInfo },
        writeFrozen,
      };
    },
    isDormant() {
      return simulation.isDormant(requireReady());
    },
    isFatal() {
      return simulation.isFatal();
    },
    getNsfw() {
      return activeNsfw(store.current);
    },
    getNsfwSexual() {
      return activeNsfwSexual(store.current);
    },
    getNsfwLactation() {
      return activeNsfwLactation(store.current);
    },
    getBoundSessionId() {
      return store.current?.boundSessionId ?? null;
    },
    getStatePath() {
      return destination;
    },
  };
  genuineRuntimes.add(runtime);
  registerStateOwnerGateway(runtime, owner);
  return runtime;
}

/**
 * 显式创建共享适配器：提交/读取/绑定/通知确认全部委托 runtime，
 * subscribe 登记自己的监听器，close 幂等且只摘除自己登记的订阅——
 * 生命周期始终由 runtime 的 owner 管理，close 后数据面仍可读取。
 */
export function createBodyAdapter(runtime) {
  if (!genuineRuntimes.has(runtime)) {
    throw new TypeError('createBodyAdapter expects a runtime created by startBodyRuntime');
  }
  const unsubscribers = new Set();
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      for (const unsubscribe of [...unsubscribers]) unsubscribe();
      unsubscribers.clear();
    },
    subscribe(listener) {
      if (closed) throw new Error('Body adapter is closed');
      const unsubscribe = runtime.subscribe(listener);
      let active = true;
      const wrapped = () => {
        if (!active) return;
        active = false;
        unsubscribers.delete(wrapped);
        unsubscribe();
      };
      unsubscribers.add(wrapped);
      return wrapped;
    },
    tick: () => runtime.tick(),
    submitAction: (payload) => runtime.submitAction(payload),
    recordSexualCue: (input) => runtime.recordSexualCue(input),
    submitTranslatedActions: (payloads, requestDigest) => runtime.submitTranslatedActions(payloads, requestDigest),
    getTranslatedAction: (primaryId, requestDigest) => runtime.getTranslatedAction(primaryId, requestDigest),
    getSnapshot: () => runtime.getSnapshot(),
    getState: () => runtime.getState(),
    getRetiredParts: () => runtime.getRetiredParts(),
    getSessionView: (sessionId) => runtime.getSessionView(sessionId),
    takeDemandOpportunity: (sessionId) => runtime.takeDemandOpportunity(sessionId),
    recordDemandDecision: (input) => runtime.recordDemandDecision(input),
    isWriteFrozen: () => runtime.isWriteFrozen(),
    getWriteFreezeReason: () => runtime.getWriteFreezeReason(),
    getReceipt: (id) => runtime.getReceipt(id),
    getAction: (id) => runtime.getAction(id),
    getSchema: () => runtime.getSchema(),
    getGraph: () => runtime.getGraph(),
    getConfig: () => runtime.getConfig(),
    getCapabilities: () => runtime.getCapabilities(),
    getNsfwActionCategories: () => runtime.getNsfwActionCategories(),
    listActions: (options) => runtime.listActions(options),
    getNotifications: () => runtime.getNotifications(),
    ackNotification: (id, meta) => runtime.ackNotification(id, meta),
    confirmNotificationInserted: (payload) => runtime.confirmNotificationInserted(payload),
    getStateHistory: (options) => runtime.getStateHistory(options),
    getNotificationHistory: (options) => runtime.getNotificationHistory(options),
    bindSession: (sessionId) => runtime.bindSession(sessionId),
    unbindSession: (sessionId) => runtime.unbindSession(sessionId),
    handoverSession: (sessionId, options) => runtime.handoverSession(sessionId, options),
    getHealth: (port) => runtime.getHealth(port),
    isDormant: () => runtime.isDormant(),
    isFatal: () => runtime.isFatal(),
    getBoundSessionId: () => runtime.getBoundSessionId(),
    getStatePath: () => runtime.getStatePath(),
    getNsfw: () => runtime.getNsfw(),
    getNsfwSexual: () => runtime.getNsfwSexual(),
    getNsfwLactation: () => runtime.getNsfwLactation(),
  };
}
