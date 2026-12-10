import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActionQueue } from './gateway/actions.js';
import { createCheckpointStore, defaultMaxCheckpointBytes, preparedCheckpointVersion } from './gateway/checkpoint.js';
import { readManifest, restoreBodyManifest } from './gateway/config.js';
import { createBodyHttpServer, host as httpHost } from './gateway/http.js';
import { createBodyLogStore, jsonValuesEqual } from './gateway/logs.js';
import { createBodyRunner, formatError } from './gateway/runner.js';
import { createSexualCueMatcher, recordSexualCue } from './gateway/sexual-cues.js';
import { createBodySimulation } from './gateway/simulation.js';
import { isPlainObject as isRecord } from './json-safe.js';
import { bodyFileReference } from './lib/body-files.js';

const defaultHeartbeatIntervalMs = 60_000;
const defaultPort = 3210;
const defaultMaxActionRecords = 2000;
const defaultActionRetentionMs = 30 * 24 * 60 * 60 * 1000;
const defaultMaxNotifications = 200;
const defaultMaxStateHistory = 500;
const defaultMaxNotificationHistory = 500;
const defaultManifestPath = fileURLToPath(new URL('./body-modules.json', import.meta.url));

function resolveDefaultPort() {
  const configured = process.env.DSH_BODY_PORT;
  if (configured === undefined || configured === '') return defaultPort;
  return Number(configured);
}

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
  };
}

export function startGateway({
  bodyId = null,
  host = null,
  manifestPath = defaultManifestPath,
  statePath,
  port = resolveDefaultPort(),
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
  defaultNsfw = false,
  defaultNsfwSexual,
  defaultNsfwLactation,
  legacyStatePath,
  coordinateBind,
} = {}) {
  if (bodyId !== null && (typeof bodyId !== 'string' || !bodyId.trim())) {
    throw new TypeError('bodyId must be a nonempty string or null');
  }
  const normalizedBodyId = bodyId === null ? null : bodyId.trim();
  const normalizedHost = normalizeHostMeta(host);
  if (typeof requireBinding !== 'boolean') throw new TypeError('requireBinding must be a boolean');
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
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError('port must be an integer between 0 and 65535');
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
  const absoluteManifestPath = manifestPath === null ? null : resolve(manifestPath);
  const destination = resolve(statePath);
  const logStore = createBodyLogStore({
    statePath: destination,
    now,
    maxStateEntries: maxStateHistory,
    maxNotificationEntries: maxNotificationHistory,
  });
  const store = createCheckpointStore({
    statePath: destination,
    legacyStatePath: absoluteManifestPath === null ? null
      : legacyStatePath === undefined ? join(dirname(absoluteManifestPath), 'body-state.json') : legacyStatePath,
    maxCheckpointBytes,
    maxActionRecords,
    actionRetentionMs,
    now,
  });
  let saved;
  let bodyDefinition;
  let manifest;
  let loadError;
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
  if (!loadError && !manifest) manifest = readManifest(absoluteManifestPath);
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
  const runner = manifest && createBodyRunner({ ...manifest, parameterFiles: bodyDefinition?.parameterFiles });
  let stopping = false;
  let shutdown;
  let matchSexualCue;
  let assemblyInfo = {
    checkpointVersion: bodyDefinition ? preparedCheckpointVersion : (saved?.schemaVersion ?? 2),
    sourceKind: bodyDefinition ? 'v3-checkpoint' : 'manifest',
    manifestName: bodyDefinition || !absoluteManifestPath ? null : basename(absoluteManifestPath),
    host: normalizedHost,
  };
  let publicSchema = buildPublicSchema({
    bodyId: normalizedBodyId,
    active: false,
    loaded: false,
    modules: [],
    assembly: assemblyInfo,
  });
  let loadedModuleIds = [];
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
    getNsfw: activeNsfw,
    getNsfwSexual: activeNsfwSexual,
    getNsfwLactation: activeNsfwLactation,
  });
  async function bindSession(sessionId) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new TypeError('sessionId must be a nonempty string');
    }
    const normalized = sessionId.trim();
    const bind = () => simulation.bind(normalized);
    const updated = coordinateBind ? await coordinateBind(normalized, bind) : await bind();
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
  async function unbindSession(expectedSessionId = null) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
    const updated = await simulation.unbind(expectedSessionId);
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
  const http = createBodyHttpServer({
    store,
    getHealth: simulation.health,
    getSchema,
    getConfig,
    getCapabilities: actions.capabilities,
    listActions,
    enqueue,
    ackNotification,
    confirmNotificationInserted,
    getStateHistory,
    getNotificationHistory,
    bindSession,
    unbindSession,
  });

  function requireReady() {
    if (!store.current) throw new Error('Body Gateway is not ready');
    return store.current;
  }

  function getSchema() {
    requireReady();
    return structuredClone(publicSchema);
  }

  function getConfig() {
    const checkpoint = requireReady();
    return buildPublicConfig({
      checkpoint,
      bodyDefinition,
      manifest,
      absoluteManifestPath,
      bodyId: normalizedBodyId,
      host: normalizedHost,
      requireBinding,
      nsfw: activeNsfw(checkpoint),
      nsfwSexual: activeNsfwSexual(checkpoint),
      nsfwLactation: activeNsfwLactation(checkpoint),
    });
  }

  function listActions(options = {}) {
    requireReady();
    return actions.list(options);
  }

  function enqueue(payload) {
    if (stopping) return { statusCode: 503, body: { error: 'Body Gateway is stopping' } };
    return actions.enqueue(payload, { fatal: simulation.isFatal() });
  }

  function ackNotification(id, meta = {}) {
    requireReady();
    if (stopping) throw new Error('Body Gateway is stopping');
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
    const initial = await simulation.restore(saved, modules, manifest.initializers);
    if (stopping) return null;

    loadedModuleIds = initial.active ? modules.map(({ id }) => id) : [];
    assemblyInfo = {
      checkpointVersion: initial.schemaVersion ?? (bodyDefinition ? preparedCheckpointVersion : 2),
      sourceKind: bodyDefinition ? 'v3-checkpoint' : 'manifest',
      manifestName: bodyDefinition || !absoluteManifestPath ? null : basename(absoluteManifestPath),
      host: normalizedHost,
    };
    publicSchema = buildPublicSchema({
      bodyId: normalizedBodyId,
      active: initial.active,
      loaded: initial.active,
      modules: initial.active ? modules : [],
      assembly: assemblyInfo,
    });

    const address = await http.listen(port);
    if (stopping) {
      await http.close();
      return null;
    }
    store.commit(initial);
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
    const info = {
      bodyId: normalizedBodyId,
      port: address.port,
      host: httpHost,
      url: `http://${httpHost}:${address.port}`,
      statePath: destination,
      active: initial.active,
    };
    console.log(`DSH Body Gateway listening at ${info.url}`);
    if (!initial.active) {
      console.log('Body is paused (active=false); no body scripts were loaded');
    } else if (simulation.isDormant(initial)) {
      console.log(`Loaded ${modules.length} heartbeat script(s); body is dormant until bound to a session`);
    } else {
      console.log(`Loaded ${modules.length} heartbeat script(s) and ${manifest.initializers.length} startup script(s) configured`);
    }
    console.log(`Body startup ${JSON.stringify(initial.startup)}`);
    simulation.start();
    return info;
  }

  const ready = boot().catch(async (error) => {
    await Promise.allSettled([http.close(), runner?.close()]);
    if (!stopping) throw error;
    return null;
  });

  function stop() {
    stopping = true;
    shutdown ??= Promise.allSettled([ready, simulation.stop(), http.close(), runner?.close()])
      .then(() => undefined);
    return shutdown;
  }

  return {
    ready,
    stop,
    tick: simulation.tick,
    recordSexualCue(input) {
      const current = requireReady();
      if (stopping || !matchSexualCue || !activeNsfwSexual(current) || simulation.isFatal()) return false;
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
      return actions.enqueueTranslation(payloads, requestDigest, { fatal: simulation.isFatal() });
    },
    getTranslatedAction(primaryId, requestDigest) {
      requireReady();
      return actions.lookupTranslation(primaryId, requestDigest);
    },
    getState() {
      return structuredClone(requireReady().snapshot);
    },
    getSchema,
    getConfig,
    listActions,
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
    getNsfwActionCategories() {
      return actions.getNsfwCategories();
    },
    getNotifications() {
      return structuredClone(requireReady().notifications);
    },
    ackNotification,
    confirmNotificationInserted,
    getStateHistory,
    getNotificationHistory,
    bindSession,
    unbindSession,
    getHealth() {
      requireReady();
      return simulation.health(http.port);
    },
    isDormant() {
      return simulation.isDormant(requireReady());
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
    get port() { return http.port; },
  };
}
