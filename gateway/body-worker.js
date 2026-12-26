import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import * as perfHooks from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import { parentPort, threadId, workerData } from 'node:worker_threads';
import { assertJsonValue, isPlainObject as isRecord } from '../json-safe.js';
import { createParameterFileReference } from '../lib/body-files.js';
import { normalizeActionContracts, validateActionContracts } from '../lib/module-features.js';
import {
  getBodyProfile,
  getCapturedParameterFiles,
  getMountedParameterFiles,
  getProfileBodyFatPercent,
  getProfileFavoriteFoodIds,
  getProfileLactating,
  getThermalProfile,
  getTimezoneOffsetMin,
  getOverridesMissingFromParameterFiles,
  setWorkerParameterConfig,
} from '../lib/parameters.js';
import { maxNotificationTextLength } from './config.js';
import { getSavedPartVersion, migratePartState, normalizePartVersioning } from './migration.js';
import { createFieldRegistry } from './operations.js';
import { normalizeReads } from './reads.js';
import { normalizeNsfwActionCategories } from './actions.js';

// 当本包被宿主安装/打包在含 node_modules 的路径下时，Node 原生类型擦除默认拒绝加载
// node_modules 下的 .ts 文件；在独立器官 Worker 内用 Node 内置 stripTypeScriptTypes 承接。
if (typeof registerHooks === 'function' && typeof stripTypeScriptTypes === 'function') {
  registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith('file://') && url.includes('/node_modules/') && url.endsWith('.ts')) {
        const filePath = fileURLToPath(url);
        const source = stripTypeScriptTypes(readFileSync(filePath, 'utf8'), {
          mode: 'strip',
          sourceUrl: url,
        });
        return { format: 'module', source, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

setWorkerParameterConfig({
  profile: workerData.profile,
  parameters: workerData.parameters,
  thermalDefaults: workerData.thermalDefaults,
  nsfw: workerData.nsfw,
  nsfwSexual: workerData.nsfwSexual,
  nsfwLactation: workerData.nsfwLactation,
  captureParameterFiles: workerData.captureParameterFiles,
  parameterFiles: workerData.parameterFiles,
  referenceParameterFile: workerData.captureParameterFiles || workerData.parameterFiles
    ? createParameterFileReference(workerData.scripts)
    : undefined,
});
const thermalProfile = getThermalProfile();

const modules = new Map();
const frozenObjects = new WeakSet();
let descriptions;

function freezeJson(value) {
  if (value === null || typeof value !== 'object' || frozenObjects.has(value)) return value;
  frozenObjects.add(value);
  for (const child of Object.values(value)) freezeJson(child);
  return Object.freeze(value);
}

function describe({
  id, heartbeat, step, actionTypes = [], actionContracts, functions = {}, initialState = {}, resetOnStart = [], fields, reads, display, nsfwActionCategories, sexualCuePhrases, stateVersion, modelVersion, migrations,
}) {
  if (typeof id !== 'string' || !id || typeof (heartbeat ?? step) !== 'function' || !isRecord(initialState)) {
    throw new Error('Expected an id, a heartbeat function (or legacy step) and an object for initialState');
  }
  if (!isRecord(fields)) {
    throw new Error(`Body module "${id}" must export a fields object`);
  }
  if (!isRecord(functions) || !Object.values(functions).every((fn) => typeof fn === 'function')) {
    throw new Error('functions must be an object of functions');
  }
  if (!Array.isArray(actionTypes) || actionTypes.length > 32) {
    throw new Error('actionTypes must be an array of unique nonempty strings');
  }
  for (let index = 0; index < actionTypes.length; index++) {
    const type = actionTypes[index];
    if (!(index in actionTypes) || typeof type !== 'string' || !type || type.length > 64) {
      throw new Error('actionTypes must be an array of unique nonempty strings');
    }
  }
  if (new Set(actionTypes).size !== actionTypes.length) {
    throw new Error('actionTypes must be an array of unique nonempty strings');
  }
  if (!Array.isArray(resetOnStart) || resetOnStart.some((field) => typeof field !== 'string' || !Object.hasOwn(initialState, field))) {
    throw new Error('resetOnStart must list fields defined in initialState');
  }
  const categories = normalizeNsfwActionCategories(nsfwActionCategories, id);
  for (const categoryActionTypes of Object.values(categories)) {
    const undeclared = categoryActionTypes.filter((type) => !actionTypes.includes(type));
    if (undeclared.length > 0) {
      throw new Error(`Body module "${id}" nsfwActionCategories lists actions not in its actionTypes: ${undeclared.join(', ')}`);
    }
  }

  const initialStateCopy = structuredClone(initialState);
  assertJsonValue(initialStateCopy, 'initialState');
  const fieldsCopy = structuredClone(fields);
  assertJsonValue(fieldsCopy, 'fields');
  for (const [fieldName, declaration] of Object.entries(fieldsCopy)) {
    if (isRecord(declaration) && declaration.display !== undefined && !isRecord(declaration.display)) {
      throw new Error(`Body module "${id}" field "${fieldName}" display must be a plain object`);
    }
  }
  let displayCopy;
  if (display !== undefined) {
    if (!isRecord(display)) {
      throw new Error(`Body module "${id}" display must be a plain object`);
    }
    displayCopy = structuredClone(display);
    assertJsonValue(displayCopy, 'display');
  }
  const readsCopy = normalizeReads(reads, id);
  const contractsCopy = normalizeActionContracts(actionContracts, id, actionTypes);
  const versioning = normalizePartVersioning({ stateVersion, modelVersion, migrations }, id);
  if (sexualCuePhrases !== undefined && (!Array.isArray(sexualCuePhrases)
    || sexualCuePhrases.some((phrase) => typeof phrase !== 'string' || !phrase.trim()))) {
    throw new Error('sexualCuePhrases must be an array of nonempty strings');
  }
  return {
    description: {
      id,
      initialState: initialStateCopy,
      resetOnStart,
      actionTypes,
      fields: fieldsCopy,
      stateVersion: versioning.stateVersion,
      modelVersion: versioning.modelVersion,
      ...(versioning.migrationSteps.length > 0 ? { migrationSteps: versioning.migrationSteps } : {}),
      ...(contractsCopy === undefined ? {} : { actionContracts: contractsCopy }),
      ...(readsCopy === undefined ? {} : { reads: readsCopy }),
      ...(displayCopy === undefined ? {} : { display: displayCopy }),
      ...(sexualCuePhrases === undefined ? {} : { sexualCuePhrases }),
      ...(Object.keys(categories).length > 0 ? { nsfwActionCategories: categories } : {}),
    },
    versioning,
  };
}

function initialPatches(script, snapshot, context) {
  const { initialize } = script;
  if (typeof initialize !== 'function') throw new Error('Expected an initialize function');
  const patches = initialize(freezeJson(snapshot), freezeJson(context)) ?? {};
  const patchesCopy = structuredClone(patches);
  if (!isRecord(patchesCopy) || !Object.values(patchesCopy).every(isRecord)) {
    throw new Error('initialize must return an object of body part patches');
  }
  assertJsonValue(patchesCopy, 'initialize patches');
  return patchesCopy;
}

async function runScript(operation, url, run) {
  const label = `${operation} ${fileURLToPath(url)}`;
  parentPort.postMessage({ label });
  try {
    return await run();
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new Error(`${label} failed: ${cause.message}`, { cause });
  }
}

function warnOverridesMissingFromParameterFiles() {
  const missing = getOverridesMissingFromParameterFiles();
  if (missing.length === 0) return;
  const mounted = getMountedParameterFiles();
  parentPort.postMessage({
    diagnostic: `Parameter override(s) not found in imported heartbeat parameter files: ${missing.join(', ')}. `
      + `Mounted parameter files: ${mounted.join(', ') || '(none)'}.`,
  });
}

async function describeModules() {
  if (descriptions) return descriptions;
  for (const { url, inject, features } of workerData.scripts) {
    await runScript('describe', url, async () => {
      const namespace = await import(url);
      let script = namespace;
      if (typeof namespace.createModule === 'function') {
        script = namespace.createModule({ features: features ?? [] });
        if (!isRecord(script)) throw new Error('createModule must return a module object');
      } else if (features !== undefined) {
        throw new Error(`Body module at ${url} does not support feature selection`);
      }
      const { description, versioning } = describe(script);
      if (modules.has(description.id)) throw new Error('Heartbeat script ids must be unique');
      const { heartbeat, step, functions = {}, createInitialState } = script;
      modules.set(description.id, { url, heartbeat, step, functions, inject, description, versioning, createInitialState });
    });
  }
  warnOverridesMissingFromParameterFiles();

  const loaded = [...modules.values()].map(({ url, description, inject }) => ({
    ...description,
    url,
    inject: Array.isArray(inject)
      ? inject.map(([alias, path]) => ({
        alias,
        partId: path[0],
        field: path.slice(1).join('.'),
      }))
      : [],
  }));
  // The declared io functions are checked against the interface actually
  // exposed to each module: read/readPublished/getThermalProfile are common,
  // legacy modules also get call, and injected modules get their aliases.
  const BUILTIN_IO_FUNCTIONS = new Set(['read', 'readPublished', 'getThermalProfile', 'call']);
  const ioFunctions = new Map([...modules.values()].map(({ description, inject }) => [
    description.id,
    new Set([
      'read',
      'readPublished',
      'getThermalProfile',
      ...(inject === null
        ? ['call']
        : inject.map(([alias]) => alias).filter((alias) => !BUILTIN_IO_FUNCTIONS.has(alias))),
    ]),
  ]));
  const registry = createFieldRegistry(loaded, { ioFunctions });
  validateActionContracts(loaded, {
    getField: (partId, fieldName) => registry.get(partId)?.get(fieldName),
  });
  descriptions = loaded;
  return descriptions;
}

async function createInitialParts() {
  const descriptions = await describeModules();
  const parts = Object.fromEntries(descriptions.map(({ id, initialState }) => [id, initialState]));
  const initialSnapshot = freezeJson({ simulatedSeconds: 0, parts });
  const updates = { ...parts };
  for (const [id, { url, createInitialState }] of modules) {
    if (createInitialState === undefined) continue;
    updates[id] = await runScript('createInitialState', url, () => {
      if (typeof createInitialState !== 'function') throw new Error('Expected a createInitialState function');
      const patch = createInitialState(initialSnapshot);
      if (!isRecord(patch)) throw new Error('createInitialState must return its own part patch');
      assertJsonValue(patch, `${id} initial patch`);
      return { ...parts[id], ...patch };
    });
  }
  const favoriteFoodIds = getProfileFavoriteFoodIds();
  return {
    parts: updates,
    profile: {
      ...getBodyProfile(),
      bodyFatPercent: getProfileBodyFatPercent(),
      timezoneOffsetMin: getTimezoneOffsetMin(),
      lactating: getProfileLactating(),
      ...(favoriteFoodIds.length > 0 ? { favoriteFoodIds: [...favoriteFoodIds] } : {}),
    },
  };
}

async function initialize({ url, snapshot, context }) {
  return runScript('initialize', url, async () => initialPatches(await import(url), snapshot, context));
}

function wrapCrossPartRead(targetId, targetObj, targetSet, proxyCache) {
  if (!isRecord(targetObj)) return targetObj;
  let perSet = proxyCache.get(targetId);
  if (!perSet) {
    perSet = new WeakMap();
    proxyCache.set(targetId, perSet);
  }
  const cached = perSet.get(targetSet);
  if (cached) return cached;
  const proxy = new Proxy(targetObj, {
    get(target, prop, receiver) {
      if (
        typeof prop === 'string'
        && prop
        && prop !== 'then'
        && prop !== 'toJSON'
        && !(prop in Object.prototype)
      ) {
        targetSet.add(`${targetId}.${prop}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  perSet.set(targetSet, proxy);
  return proxy;
}

function readStatePath(parts, path) {
  let value = parts;
  for (const key of path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

const traceConfig = workerData?.trace ?? null;
const hasThreadCpuUsage = typeof process.threadCpuUsage === 'function';
const hasElu = typeof perfHooks.performance?.eventLoopUtilization === 'function';
let workerGcStats = null;
let workerGcObserver = null;
let workerInspectorSession = null;
let lastPostGcHeap = null;

function ensureGcObserver() {
  if (!traceConfig?.trackGcHeap || workerGcObserver) return;
  if (typeof perfHooks.PerformanceObserver !== 'function') return;
  workerGcStats = { count: 0, totalDurationMs: 0, byKind: {} };
  try {
    workerGcObserver = new perfHooks.PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        workerGcStats.count += 1;
        workerGcStats.totalDurationMs += entry.duration;
        const kind = String(entry.detail?.kind ?? entry.kind ?? 'unknown');
        workerGcStats.byKind[kind] = (workerGcStats.byKind[kind] ?? 0) + 1;
      }
      if (typeof v8.getHeapStatistics === 'function') {
        const hs = v8.getHeapStatistics();
        lastPostGcHeap = {
          usedHeapSizeBytes: hs.used_heap_size,
          externalMemoryBytes: hs.external_memory,
        };
      }
    });
    workerGcObserver.observe({ entryTypes: ['gc'] });
  } catch {
    workerGcObserver = null;
    workerGcStats = null;
  }
}

function drainGcStats() {
  if (!workerGcStats) return null;
  const snapshot = {
    count: workerGcStats.count,
    totalDurationMs: workerGcStats.totalDurationMs,
    byKind: { ...workerGcStats.byKind },
  };
  workerGcStats.count = 0;
  workerGcStats.totalDurationMs = 0;
  workerGcStats.byKind = {};
  return snapshot;
}

ensureGcObserver();

function readWorkerHeapStats() {
  if (!traceConfig?.trackGcHeap || typeof v8.getHeapStatistics !== 'function') return null;
  const hs = v8.getHeapStatistics();
  return {
    usedHeapSizeBytes: hs.used_heap_size,
    totalHeapSizeBytes: hs.total_heap_size,
    externalMemoryBytes: hs.external_memory,
    mallocedMemoryBytes: hs.malloced_memory,
    heapSizeLimitBytes: hs.heap_size_limit,
  };
}

async function profilerControl(command = {}) {
  const action = command?.action;
  if (action === 'drainGcHeap') {
    let gcMethod = 'passive';
    let postGcLiveHeapBytes = lastPostGcHeap?.usedHeapSizeBytes ?? null;
    let postGcExternalBytes = lastPostGcHeap?.externalMemoryBytes ?? null;
    if (command?.forceGc === true) {
      if (typeof globalThis.gc === 'function') {
        globalThis.gc();
        gcMethod = 'global-gc';
      } else {
        try {
          const inspectorMod = await import('node:inspector/promises');
          if (!workerInspectorSession) {
            workerInspectorSession = new inspectorMod.Session();
            workerInspectorSession.connect();
          }
          await workerInspectorSession.post('HeapProfiler.enable');
          await workerInspectorSession.post('HeapProfiler.collectGarbage');
          await workerInspectorSession.post('HeapProfiler.disable').catch(() => {});
          gcMethod = 'inspector-collectGarbage';
        } catch {
          gcMethod = lastPostGcHeap ? 'passive-last-gc' : 'unavailable';
        }
      }
      if (typeof v8.getHeapStatistics === 'function') {
        const hs = v8.getHeapStatistics();
        postGcLiveHeapBytes = hs.used_heap_size;
        postGcExternalBytes = hs.external_memory;
        lastPostGcHeap = {
          usedHeapSizeBytes: hs.used_heap_size,
          externalMemoryBytes: hs.external_memory,
        };
      }
    }
    return {
      supported: Boolean(workerGcObserver || traceConfig?.trackGcHeap),
      threadId,
      gc: drainGcStats(),
      heap: readWorkerHeapStats(),
      postGcLiveHeapBytes,
      postGcExternalBytes,
      gcMethod,
    };
  }
  let inspectorMod;
  try {
    inspectorMod = await import('node:inspector/promises');
  } catch (error) {
    return { supported: false, reason: error?.message ?? 'inspector-unavailable' };
  }
  if (!workerInspectorSession) {
    workerInspectorSession = new inspectorMod.Session();
    workerInspectorSession.connect();
  }
  if (action === 'startCpu') {
    await workerInspectorSession.post('Profiler.enable');
    await workerInspectorSession.post('Profiler.start');
    return { supported: true, threadId, started: 'cpu' };
  }
  if (action === 'stopCpu') {
    const { profile } = await workerInspectorSession.post('Profiler.stop');
    await workerInspectorSession.post('Profiler.disable').catch(() => {});
    return { supported: true, threadId, profile };
  }
  if (action === 'startHeap') {
    await workerInspectorSession.post('HeapProfiler.enable');
    await workerInspectorSession.post('HeapProfiler.startSampling');
    return { supported: true, threadId, started: 'heap' };
  }
  if (action === 'stopHeap') {
    const { profile } = await workerInspectorSession.post('HeapProfiler.stopSampling');
    await workerInspectorSession.post('HeapProfiler.disable').catch(() => {});
    return { supported: true, threadId, profile };
  }
  if (action === 'close') {
    if (workerInspectorSession) {
      workerInspectorSession.disconnect();
      workerInspectorSession = null;
    }
    return { supported: true, threadId, closed: true };
  }
  return { supported: false, reason: `unknown profilerControl action: ${String(action)}` };
}

async function heartbeat({
  snapshot,
  actions,
  cues = [],
  dt,
  simulatedSeconds,
  wallTimeMs,
  suppressNotifications = false,
  boundSessionId = null,
  publishedParts = {},
}, traceState = null) {
  await describeModules();
  const mountedParts = Object.fromEntries(
    Object.entries(snapshot.parts).filter(([partId]) => modules.has(partId)),
  );
  const mountedSnapshot = freezeJson({ ...snapshot, parts: mountedParts });
  freezeJson(actions);
  freezeJson(cues);
  freezeJson(publishedParts);

  function read(id) {
    if (id === undefined) return mountedSnapshot;
    return modules.has(id) && Object.hasOwn(mountedParts, id) ? mountedParts[id] : undefined;
  }

  const contexts = new Map();
  const common = {
    read,
    readPublished(id) {
      return modules.has(id) && Object.hasOwn(publishedParts, id) ? publishedParts[id] : undefined;
    },
    getThermalProfile: () => thermalProfile,
    actions,
    cues,
    dt,
    simulatedSeconds,
    wallTimeMs,
    suppressNotifications,
    boundSessionId,
  };
  const legacyContext = Object.freeze({
    ...common,
    call(id, name, ...args) {
      const functions = modules.get(id)?.functions;
      if (!functions || !Object.hasOwn(functions, name)) throw new Error(`Unknown body function ${id}.${name}`);
      return functions[name](contexts.get(id), ...args);
    },
  });
  for (const [id, { inject }] of modules) {
    if (inject === null) {
      contexts.set(id, legacyContext);
      continue;
    }
    const functions = Object.create(null);
    for (const [alias, path] of inject) {
      const value = readStatePath(mountedParts, path);
      functions[alias] = () => value;
    }
    contexts.set(id, Object.freeze({ ...common, functions: Object.freeze(functions) }));
  }

  const updates = [];
  const notifications = [];
  const adds = [];
  const transfers = [];
  const observedReads = {};
  const recordPerModule = Boolean(traceState && traceConfig?.perModule);
  const moduleTimings = recordPerModule ? [] : null;
  if (traceState) {
    traceState.tWorkerPrepEnd = process.hrtime.bigint();
  }

  function notify({ mode, sessionId, text }) {
    if ((mode !== 'context' && mode !== 'wake') || typeof sessionId !== 'string' || !sessionId
      || typeof text !== 'string' || !text.trim()) {
      throw new Error('notify expects a mode, sessionId and nonempty text');
    }
    if (sessionId.length > 256) throw new Error('notify sessionId is too long');
    if (text.length > maxNotificationTextLength) {
      throw new Error(`notify text is too long (maximum ${maxNotificationTextLength} characters)`);
    }
    notifications.push({ mode, sessionId, text });
  }

  for (const [id, { url, heartbeat: advance, step, inject }] of modules) {
    const tModStart = recordPerModule ? process.hrtime.bigint() : 0n;
    const modCpuBefore = recordPerModule && hasThreadCpuUsage ? process.threadCpuUsage() : null;
    let modAdvanceMs = 0;
    let modWriteMs = 0;
    await runScript('heartbeat', url, async () => {
      let part;
      function write(value) {
        const tW0 = recordPerModule ? process.hrtime.bigint() : 0n;
        const copy = structuredClone(value);
        if (!isRecord(copy)) throw new Error('write expects the next state as an object');
        assertJsonValue(copy, 'part');
        part = copy;
        if (recordPerModule) {
          modWriteMs += Number(process.hrtime.bigint() - tW0) / 1e6;
        }
      }

      function add(partId, field, delta) {
        adds.push({ caller: id, partId, field, delta });
      }

      function transfer(fromPart, fromField, toPart, toField, amount) {
        transfers.push({ caller: id, fromPart, fromField, toPart, toField, amount });
      }

      const obs = {
        fields: new Set(),
        published: new Set(),
        probes: new Set(),
        calls: new Set(),
        functions: new Set(),
        scan: false,
      };
      const proxyCache = new Map();

      function trackedRead(targetId) {
        if (targetId === undefined) {
          obs.scan = true;
          return mountedSnapshot;
        }
        if (targetId === id) {
          return modules.has(id) && Object.hasOwn(mountedParts, id) ? mountedParts[id] : undefined;
        }
        if (typeof targetId === 'string' && targetId) {
          obs.probes.add(targetId);
        }
        if (!modules.has(targetId) || !Object.hasOwn(mountedParts, targetId)) {
          return undefined;
        }
        return wrapCrossPartRead(targetId, mountedParts[targetId], obs.fields, proxyCache);
      }

      function trackedReadPublished(targetId) {
        if (targetId === id) {
          return modules.has(id) && Object.hasOwn(publishedParts, id) ? publishedParts[id] : undefined;
        }
        if (!modules.has(targetId) || !Object.hasOwn(publishedParts, targetId)) {
          return undefined;
        }
        return wrapCrossPartRead(targetId, publishedParts[targetId], obs.published, proxyCache);
      }

      function trackedGetThermalProfile() {
        obs.functions.add('getThermalProfile');
        return thermalProfile;
      }

      const baseCtx = contexts.get(id);
      let moduleIo;
      if (inject === null) {
        moduleIo = Object.freeze({
          ...baseCtx,
          read: trackedRead,
          readPublished: trackedReadPublished,
          getThermalProfile: trackedGetThermalProfile,
          call(targetId, name, ...args) {
            obs.functions.add('call');
            if (typeof targetId === 'string' && targetId && targetId !== id && typeof name === 'string' && name) {
              obs.calls.add(`${targetId}.${name}`);
            }
            return baseCtx.call(targetId, name, ...args);
          },
          write,
          notify,
          add,
          transfer,
        });
      } else {
        const trackedFunctions = Object.create(null);
        for (const [alias, fn] of Object.entries(baseCtx.functions)) {
          trackedFunctions[alias] = (...args) => {
            obs.functions.add(alias);
            return fn(...args);
          };
        }
        moduleIo = Object.freeze({
          ...baseCtx,
          functions: Object.freeze(trackedFunctions),
          read: trackedRead,
          readPublished: trackedReadPublished,
          getThermalProfile: trackedGetThermalProfile,
          write,
          notify,
          add,
          transfer,
        });
      }

      const tAdv0 = recordPerModule ? process.hrtime.bigint() : 0n;
      if (advance != null) {
        await advance(moduleIo);
      } else {
        obs.scan = true;
        write(await step(mountedSnapshot, dt, actions));
      }
      if (recordPerModule) {
        modAdvanceMs = Number(process.hrtime.bigint() - tAdv0) / 1e6;
      }
      if (part !== undefined) updates.push([id, part]);

      const fieldTargetParts = new Set();
      for (const ref of obs.fields) {
        const dot = ref.indexOf('.');
        if (dot > 0) fieldTargetParts.add(ref.slice(0, dot));
      }
      const pureProbes = [...obs.probes].filter((targetId) => !fieldTargetParts.has(targetId)).sort();
      observedReads[id] = {
        fields: [...obs.fields].sort(),
        published: [...obs.published].sort(),
        probes: pureProbes,
        calls: [...obs.calls].sort(),
        functions: [...obs.functions].sort(),
        scan: obs.scan,
      };
    });
    if (recordPerModule) {
      const totalMs = Number(process.hrtime.bigint() - tModStart) / 1e6;
      const cpuDelta = modCpuBefore ? process.threadCpuUsage(modCpuBefore) : null;
      moduleTimings.push({
        id,
        totalMs,
        advanceTotalMs: modAdvanceMs,
        advanceExclWriteMs: Math.max(0, modAdvanceMs - modWriteMs),
        writeMs: modWriteMs,
        wrapperMs: Math.max(0, totalMs - modAdvanceMs),
        threadCpuUs: cpuDelta ? cpuDelta.user + cpuDelta.system : null,
      });
    }
  }
  if (traceState) {
    traceState.tWorkerExecEnd = process.hrtime.bigint();
    if (recordPerModule) traceState.moduleTimings = moduleTimings;
  }
  return { parts: Object.fromEntries(updates), notifications, adds, transfers, observedReads };
}

async function migrateParts({
  parts = {},
  retiredParts = {},
  partVersions = null,
  statePath = null,
  context = {},
} = {}) {
  await describeModules();
  const activeUpdates = {};
  const retiredUpdates = {};
  const migratedParts = [];

  for (const [id, { url, versioning }] of modules) {
    const hasActive = isRecord(parts) && Object.hasOwn(parts, id);
    const hasRetired = !hasActive && isRecord(retiredParts) && Object.hasOwn(retiredParts, id);
    if (!hasActive && !hasRetired) continue;

    const savedState = hasActive ? parts[id] : retiredParts[id];
    const savedVersion = getSavedPartVersion(partVersions, id);
    const outcome = await runScript('migrate', url, () => migratePartState({
      partId: id,
      partState: savedState,
      savedVersion,
      moduleVersion: versioning,
      context,
      statePath,
    }));
    if (outcome.migrated) {
      if (hasActive) {
        Object.defineProperty(activeUpdates, id, {
          value: outcome.partState,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      } else {
        Object.defineProperty(retiredUpdates, id, {
          value: outcome.partState,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      migratedParts.push({
        partId: id,
        from: savedVersion.stateVersion,
        to: outcome.version.stateVersion,
        steps: outcome.steps,
      });
    }
  }

  return { activeUpdates, retiredUpdates, migratedParts };
}

const operations = { describe: describeModules, createInitialParts, captureParameters: getCapturedParameterFiles, migrateParts, initialize, heartbeat, profilerControl };
parentPort.on('message', async ({ operation, input }) => {
  try {
    if (traceConfig?.stages && operation === 'heartbeat') {
      const traceState = {
        tWorkerRecv: process.hrtime.bigint(),
        tWorkerPrepEnd: 0n,
        tWorkerExecEnd: 0n,
        moduleTimings: null,
      };
      const cpuBefore = hasThreadCpuUsage ? process.threadCpuUsage() : null;
      const eluBefore = hasElu ? perfHooks.performance.eventLoopUtilization() : null;
      const result = await heartbeat(input, traceState);
      const threadCpuDelta = cpuBefore ? process.threadCpuUsage(cpuBefore) : null;
      const eluDelta = eluBefore ? perfHooks.performance.eventLoopUtilization(eluBefore) : null;
      const outboundBytes = traceConfig.measureMessageBytes ? v8.serialize(result).byteLength : null;
      parentPort.postMessage({
        result,
        _trace: {
          threadId,
          tWorkerRecv: traceState.tWorkerRecv,
          tWorkerPrepEnd: traceState.tWorkerPrepEnd,
          tWorkerExecEnd: traceState.tWorkerExecEnd,
          workerThreadCpuDeltaMs: threadCpuDelta ? (threadCpuDelta.user + threadCpuDelta.system) / 1000 : null,
          workerThreadCpuSupported: hasThreadCpuUsage,
          workerEluDelta: eluDelta ? { idle: eluDelta.idle, active: eluDelta.active, utilization: eluDelta.utilization } : null,
          outboundBytes,
          moduleTimings: traceState.moduleTimings,
          heap: readWorkerHeapStats(),
          gc: drainGcStats(),
        },
      });
      return;
    }
    parentPort.postMessage({ result: await operations[operation](input) });
  } catch (error) {
    parentPort.postMessage({ error });
  }
});
