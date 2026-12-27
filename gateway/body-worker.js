import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import * as perfHooks from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import { parentPort, threadId, workerData } from 'node:worker_threads';
import { assertJsonValue, cloneAndValidateJson, isPlainObject as isRecord } from '../json-safe.js';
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
import { applyHeartbeatResult, createFieldRegistry } from './operations.js';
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
let moduleList = [];
let hasAnyInject = false;
let fieldRegistry = null;
const frozenObjects = new WeakSet();
let descriptions;

// 跨轮增量观测状态：仅当主线程通过 observedAckEpoch 确认上一轮已成功提交时，
// 才把 pendingObserved 合并进 confirmedObserved；失败/重试/Worker 重建自动重发未确认边。
const confirmedObserved = new Map();
let pendingObserved = null;
let pendingObservedEpoch = -1;
const EMPTY_ARRAY = Object.freeze([]);

function ensureConfirmedEntry(partId) {
  let rec = confirmedObserved.get(partId);
  if (!rec) {
    rec = {
      f: new Map(),
      p: new Map(),
      r: new Set(),
      c: new Set(),
      n: new Set(),
      s: false,
    };
    confirmedObserved.set(partId, rec);
  }
  return rec;
}

function mergeCompactIntoConfirmed(compactMap) {
  for (const partId in compactMap) {
    if (!Object.hasOwn(compactMap, partId)) continue;
    const entry = compactMap[partId];
    const rec = ensureConfirmedEntry(partId);
    if (entry.f) {
      for (const targetId in entry.f) {
        if (!Object.hasOwn(entry.f, targetId)) continue;
        let set = rec.f.get(targetId);
        if (!set) {
          set = new Set();
          rec.f.set(targetId, set);
        }
        const props = entry.f[targetId];
        for (let i = 0; i < props.length; i += 1) set.add(props[i]);
      }
    }
    if (entry.p) {
      for (const targetId in entry.p) {
        if (!Object.hasOwn(entry.p, targetId)) continue;
        let set = rec.p.get(targetId);
        if (!set) {
          set = new Set();
          rec.p.set(targetId, set);
        }
        const props = entry.p[targetId];
        for (let i = 0; i < props.length; i += 1) set.add(props[i]);
      }
    }
    if (entry.r) {
      for (let i = 0; i < entry.r.length; i += 1) rec.r.add(entry.r[i]);
    }
    if (entry.c) {
      for (let i = 0; i < entry.c.length; i += 1) rec.c.add(entry.c[i]);
    }
    if (entry.n) {
      for (let i = 0; i < entry.n.length; i += 1) rec.n.add(entry.n[i]);
    }
    if (entry.s === true) rec.s = true;
  }
}

function formatErrorChain(error) {
  const parts = [];
  const seen = new Set();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (current.message) parts.push(String(current.message));
    current = current.cause;
  }
  return parts.length ? parts.join(': ') : String(error);
}

function ackObservedEpoch(epoch) {
  if (epoch === 0) {
    confirmedObserved.clear();
    pendingObserved = null;
    pendingObservedEpoch = -1;
    return;
  }
  if (typeof epoch === 'number' && epoch > 0 && epoch === pendingObservedEpoch && pendingObserved !== null) {
    mergeCompactIntoConfirmed(pendingObserved);
  }
  pendingObserved = null;
  pendingObservedEpoch = -1;
}

function filterDeltaObserved(roundObserved) {
  let delta = null;
  for (const partId in roundObserved) {
    if (!Object.hasOwn(roundObserved, partId)) continue;
    const entry = roundObserved[partId];
    const rec = confirmedObserved.get(partId);
    if (!rec) {
      if (delta === null) delta = {};
      delta[partId] = entry;
      continue;
    }
    let partDelta = null;
    if (entry.f) {
      let df = null;
      for (const targetId in entry.f) {
        if (!Object.hasOwn(entry.f, targetId)) continue;
        const confirmedProps = rec.f.get(targetId);
        const props = entry.f[targetId];
        if (!confirmedProps) {
          if (df === null) df = {};
          df[targetId] = props;
        } else {
          let newProps = null;
          for (let i = 0; i < props.length; i += 1) {
            if (!confirmedProps.has(props[i])) {
              if (newProps === null) newProps = [];
              newProps.push(props[i]);
            }
          }
          if (newProps !== null) {
            if (df === null) df = {};
            df[targetId] = newProps;
          }
        }
      }
      if (df !== null) partDelta = { f: df };
    }
    if (entry.p) {
      let dp = null;
      for (const targetId in entry.p) {
        if (!Object.hasOwn(entry.p, targetId)) continue;
        const confirmedProps = rec.p.get(targetId);
        const props = entry.p[targetId];
        if (!confirmedProps) {
          if (dp === null) dp = {};
          dp[targetId] = props;
        } else {
          let newProps = null;
          for (let i = 0; i < props.length; i += 1) {
            if (!confirmedProps.has(props[i])) {
              if (newProps === null) newProps = [];
              newProps.push(props[i]);
            }
          }
          if (newProps !== null) {
            if (dp === null) dp = {};
            dp[targetId] = newProps;
          }
        }
      }
      if (dp !== null) {
        if (partDelta === null) partDelta = { p: dp };
        else partDelta.p = dp;
      }
    }
    if (entry.r) {
      let dr = null;
      for (let i = 0; i < entry.r.length; i += 1) {
        const targetId = entry.r[i];
        if (!rec.r.has(targetId) && !rec.f.has(targetId)) {
          if (dr === null) dr = [];
          dr.push(targetId);
        }
      }
      if (dr !== null) {
        if (partDelta === null) partDelta = { r: dr };
        else partDelta.r = dr;
      }
    }
    if (entry.c) {
      let dc = null;
      for (let i = 0; i < entry.c.length; i += 1) {
        if (!rec.c.has(entry.c[i])) {
          if (dc === null) dc = [];
          dc.push(entry.c[i]);
        }
      }
      if (dc !== null) {
        if (partDelta === null) partDelta = { c: dc };
        else partDelta.c = dc;
      }
    }
    if (entry.n) {
      let dn = null;
      for (let i = 0; i < entry.n.length; i += 1) {
        if (!rec.n.has(entry.n[i])) {
          if (dn === null) dn = [];
          dn.push(entry.n[i]);
        }
      }
      if (dn !== null) {
        if (partDelta === null) partDelta = { n: dn };
        else partDelta.n = dn;
      }
    }
    if (entry.s === true && !rec.s) {
      if (partDelta === null) partDelta = { s: true };
      else partDelta.s = true;
    }
    if (partDelta !== null) {
      if (delta === null) delta = {};
      delta[partId] = partDelta;
    }
  }
  return delta;
}

function mergeCompactObservedInto(accum, roundObserved) {
  for (const partId in roundObserved) {
    if (!Object.hasOwn(roundObserved, partId)) continue;
    const entry = roundObserved[partId];
    let rec = accum.get(partId);
    if (!rec) {
      rec = { f: new Map(), p: new Map(), r: new Set(), c: new Set(), n: new Set(), s: false };
      accum.set(partId, rec);
    }
    if (entry.f) {
      for (const targetId in entry.f) {
        if (!Object.hasOwn(entry.f, targetId)) continue;
        let set = rec.f.get(targetId);
        if (!set) {
          set = new Set();
          rec.f.set(targetId, set);
        }
        const props = entry.f[targetId];
        for (let i = 0; i < props.length; i += 1) set.add(props[i]);
      }
    }
    if (entry.p) {
      for (const targetId in entry.p) {
        if (!Object.hasOwn(entry.p, targetId)) continue;
        let set = rec.p.get(targetId);
        if (!set) {
          set = new Set();
          rec.p.set(targetId, set);
        }
        const props = entry.p[targetId];
        for (let i = 0; i < props.length; i += 1) set.add(props[i]);
      }
    }
    if (entry.r) {
      for (let i = 0; i < entry.r.length; i += 1) rec.r.add(entry.r[i]);
    }
    if (entry.c) {
      for (let i = 0; i < entry.c.length; i += 1) rec.c.add(entry.c[i]);
    }
    if (entry.n) {
      for (let i = 0; i < entry.n.length; i += 1) rec.n.add(entry.n[i]);
    }
    if (entry.s === true) rec.s = true;
  }
}

function serializeAccumObserved(accum) {
  const out = {};
  for (const [partId, rec] of accum) {
    let compact = null;
    if (rec.f.size > 0) {
      const f = {};
      for (const [targetId, props] of rec.f) f[targetId] = [...props];
      compact = { f };
    }
    if (rec.p.size > 0) {
      const p = {};
      for (const [targetId, props] of rec.p) p[targetId] = [...props];
      if (compact === null) compact = { p };
      else compact.p = p;
    }
    if (rec.r.size > 0) {
      const pureProbes = [];
      for (const targetId of rec.r) {
        if (!rec.f.has(targetId)) pureProbes.push(targetId);
      }
      if (pureProbes.length > 0) {
        if (compact === null) compact = { r: pureProbes };
        else compact.r = pureProbes;
      }
    }
    if (rec.c.size > 0) {
      if (compact === null) compact = { c: [...rec.c] };
      else compact.c = [...rec.c];
    }
    if (rec.n.size > 0) {
      if (compact === null) compact = { n: [...rec.n] };
      else compact.n = [...rec.n];
    }
    if (rec.s) {
      if (compact === null) compact = { s: true };
      else compact.s = true;
    }
    if (compact !== null) out[partId] = compact;
  }
  return out;
}

function freezeJson(value) {
  if (value === null || typeof value !== 'object' || frozenObjects.has(value)) return value;
  frozenObjects.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) freezeJson(value[i]);
  } else {
    for (const key in value) {
      if (Object.hasOwn(value, key)) freezeJson(value[key]);
    }
  }
  return Object.freeze(value);
}

// 仅用于每轮 freshly structured-cloned 的 heartbeat IPC 输入：不存在外部浅冻结外壳，
// 可直接用 Object.isFrozen 跳过共享引用（如 publishedParts 复用 snapshot.parts），省去 WeakSet 写入。
function freezeHeartbeatInput(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) freezeHeartbeatInput(value[i]);
  } else {
    for (const key in value) {
      if (Object.hasOwn(value, key)) freezeHeartbeatInput(value[key]);
    }
  }
  return value;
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

async function runHeartbeatScript(scriptIndex, heartbeatLabel, run) {
  parentPort.postMessage({ scriptIndex });
  try {
    return await run();
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    throw new Error(`${heartbeatLabel} failed: ${cause.message}`, { cause });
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
  moduleList = [];
  hasAnyInject = false;
  for (let scriptIndex = 0; scriptIndex < workerData.scripts.length; scriptIndex += 1) {
    const { url, inject, features } = workerData.scripts[scriptIndex];
    if (inject !== null) hasAnyInject = true;
    const filePath = fileURLToPath(url);
    const heartbeatLabel = `heartbeat ${filePath}`;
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
      const entry = {
        id: description.id,
        url,
        filePath,
        heartbeatLabel,
        scriptIndex,
        heartbeat,
        step,
        functions,
        inject,
        description,
        versioning,
        createInitialState,
      };
      modules.set(description.id, entry);
      moduleList.push(entry);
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
  fieldRegistry = registry;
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

function wrapCrossPartRead(targetId, targetObj, targetPropsByPart, proxyCache) {
  if (!isRecord(targetObj)) return targetObj;
  const cached = proxyCache.get(targetId);
  if (cached) return cached;
  let propSet = targetPropsByPart.get(targetId);
  const proxy = new Proxy(targetObj, {
    get(target, prop, receiver) {
      if (propSet === undefined || !propSet.has(prop)) {
        if (
          typeof prop === 'string'
          && prop
          && prop !== 'then'
          && prop !== 'toJSON'
          && !(prop in Object.prototype)
        ) {
          if (propSet === undefined) {
            propSet = new Set();
            targetPropsByPart.set(targetId, propSet);
          }
          propSet.add(prop);
        }
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  proxyCache.set(targetId, proxy);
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

async function runHeartbeatRound({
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
  if (!descriptions) await describeModules();
  const mountedParts = {};
  const snapParts = snapshot.parts;
  for (let i = 0; i < moduleList.length; i += 1) {
    const partId = moduleList[i].id;
    if (Object.hasOwn(snapParts, partId)) {
      mountedParts[partId] = snapParts[partId];
    }
  }
  const mountedSnapshot = freezeHeartbeatInput({ ...snapshot, parts: mountedParts });
  freezeHeartbeatInput(actions);
  freezeHeartbeatInput(cues);
  freezeHeartbeatInput(publishedParts);

  function read(id) {
    if (id === undefined) return mountedSnapshot;
    return modules.has(id) && Object.hasOwn(mountedParts, id) ? mountedParts[id] : undefined;
  }

  function readPublished(id) {
    return modules.has(id) && Object.hasOwn(publishedParts, id) ? publishedParts[id] : undefined;
  }

  function getThermalProfileRaw() {
    return thermalProfile;
  }

  let contexts = null;
  function callTargetFunction(targetId, name, ...args) {
    const functions = modules.get(targetId)?.functions;
    if (!functions || !Object.hasOwn(functions, name)) throw new Error(`Unknown body function ${targetId}.${name}`);
    const targetCtx = contexts !== null ? contexts.get(targetId) : legacyContext;
    return functions[name](targetCtx, ...args);
  }

  const legacyContext = Object.freeze({
    read,
    readPublished,
    getThermalProfile: getThermalProfileRaw,
    actions,
    cues,
    dt,
    simulatedSeconds,
    wallTimeMs,
    suppressNotifications,
    boundSessionId,
    call: callTargetFunction,
  });

  if (hasAnyInject) {
    contexts = new Map();
    for (let i = 0; i < moduleList.length; i += 1) {
      const { id, inject } = moduleList[i];
      if (inject === null) {
        contexts.set(id, legacyContext);
        continue;
      }
      const functions = Object.create(null);
      for (let j = 0; j < inject.length; j += 1) {
        const [alias, path] = inject[j];
        const value = readStatePath(mountedParts, path);
        functions[alias] = () => value;
      }
      contexts.set(id, Object.freeze({
        read,
        readPublished,
        getThermalProfile: getThermalProfileRaw,
        actions,
        cues,
        dt,
        simulatedSeconds,
        wallTimeMs,
        suppressNotifications,
        boundSessionId,
        functions: Object.freeze(functions),
      }));
    }
  }

  const writeAncestors = new Set();
  const parts = {};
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

  for (let modIdx = 0; modIdx < moduleList.length; modIdx += 1) {
    const { id, scriptIndex, heartbeatLabel, heartbeat: advance, step, inject } = moduleList[modIdx];
    const tModStart = recordPerModule ? process.hrtime.bigint() : 0n;
    const modCpuBefore = recordPerModule && hasThreadCpuUsage ? process.threadCpuUsage() : null;
    let modAdvanceMs = 0;
    let modWriteMs = 0;
    await runHeartbeatScript(scriptIndex, heartbeatLabel, async () => {
      let part;
      function write(value) {
        const tW0 = recordPerModule ? process.hrtime.bigint() : 0n;
        if (!isRecord(value)) throw new Error('write expects the next state as an object');
        part = cloneAndValidateJson(value, 'part', writeAncestors, 0);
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

      let fieldsByTarget = null;
      let publishedByTarget = null;
      let probesSet = null;
      let callsSet = null;
      let functionsSet = null;
      let scan = false;
      let readProxyCache = null;
      let publishedProxyCache = null;

      function trackedRead(targetId) {
        if (targetId === undefined) {
          scan = true;
          return mountedSnapshot;
        }
        if (targetId === id) {
          return Object.hasOwn(mountedParts, id) ? mountedParts[id] : undefined;
        }
        if (typeof targetId === 'string' && targetId) {
          if (probesSet === null) probesSet = new Set();
          probesSet.add(targetId);
        }
        if (!modules.has(targetId) || !Object.hasOwn(mountedParts, targetId)) {
          return undefined;
        }
        if (fieldsByTarget === null) fieldsByTarget = new Map();
        if (readProxyCache === null) readProxyCache = new Map();
        return wrapCrossPartRead(targetId, mountedParts[targetId], fieldsByTarget, readProxyCache);
      }

      function trackedReadPublished(targetId) {
        if (targetId === id) {
          return Object.hasOwn(publishedParts, id) ? publishedParts[id] : undefined;
        }
        if (!modules.has(targetId) || !Object.hasOwn(publishedParts, targetId)) {
          return undefined;
        }
        if (publishedByTarget === null) publishedByTarget = new Map();
        if (publishedProxyCache === null) publishedProxyCache = new Map();
        return wrapCrossPartRead(targetId, publishedParts[targetId], publishedByTarget, publishedProxyCache);
      }

      function trackedGetThermalProfile() {
        if (functionsSet === null) functionsSet = new Set();
        functionsSet.add('getThermalProfile');
        return thermalProfile;
      }

      let moduleIo;
      if (inject === null) {
        moduleIo = Object.freeze({
          read: trackedRead,
          readPublished: trackedReadPublished,
          getThermalProfile: trackedGetThermalProfile,
          actions,
          cues,
          dt,
          simulatedSeconds,
          wallTimeMs,
          suppressNotifications,
          boundSessionId,
          call(targetId, name, ...args) {
            if (functionsSet === null) functionsSet = new Set();
            functionsSet.add('call');
            if (typeof targetId === 'string' && targetId && targetId !== id && typeof name === 'string' && name) {
              if (callsSet === null) callsSet = new Set();
              callsSet.add(`${targetId}.${name}`);
            }
            return callTargetFunction(targetId, name, ...args);
          },
          write,
          notify,
          add,
          transfer,
        });
      } else {
        const baseCtx = contexts.get(id);
        const trackedFunctions = Object.create(null);
        for (const [alias, fn] of Object.entries(baseCtx.functions)) {
          trackedFunctions[alias] = (...args) => {
            if (functionsSet === null) functionsSet = new Set();
            functionsSet.add(alias);
            return fn(...args);
          };
        }
        moduleIo = Object.freeze({
          read: trackedRead,
          readPublished: trackedReadPublished,
          getThermalProfile: trackedGetThermalProfile,
          actions,
          cues,
          dt,
          simulatedSeconds,
          wallTimeMs,
          suppressNotifications,
          boundSessionId,
          functions: Object.freeze(trackedFunctions),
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
        scan = true;
        write(await step(mountedSnapshot, dt, actions));
      }
      if (recordPerModule) {
        modAdvanceMs = Number(process.hrtime.bigint() - tAdv0) / 1e6;
      }
      if (part !== undefined) parts[id] = part;

      // 延迟排序到查询期（getObservedReads），按 targetId 分组并省略空段以降低 IPC 体积。
      let compact = null;
      if (fieldsByTarget !== null && fieldsByTarget.size > 0) {
        const f = {};
        for (const [targetId, props] of fieldsByTarget) {
          f[targetId] = [...props];
        }
        compact = { f };
      }
      if (publishedByTarget !== null && publishedByTarget.size > 0) {
        const p = {};
        for (const [targetId, props] of publishedByTarget) {
          p[targetId] = [...props];
        }
        if (compact === null) compact = { p };
        else compact.p = p;
      }
      if (probesSet !== null && probesSet.size > 0) {
        const pureProbes = [];
        for (const targetId of probesSet) {
          if (fieldsByTarget === null || !fieldsByTarget.has(targetId)) pureProbes.push(targetId);
        }
        if (pureProbes.length > 0) {
          if (compact === null) compact = { r: pureProbes };
          else compact.r = pureProbes;
        }
      }
      if (callsSet !== null && callsSet.size > 0) {
        if (compact === null) compact = { c: [...callsSet] };
        else compact.c = [...callsSet];
      }
      if (functionsSet !== null && functionsSet.size > 0) {
        if (compact === null) compact = { n: [...functionsSet] };
        else compact.n = [...functionsSet];
      }
      if (scan) {
        if (compact === null) compact = { s: true };
        else compact.s = true;
      }
      if (compact !== null) {
        observedReads[id] = compact;
      }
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
  return { parts, notifications, adds, transfers, observedReads };
}

async function heartbeat(input, traceState = null) {
  const ackEpoch = typeof input?.observedAckEpoch === 'number' ? input.observedAckEpoch : -1;
  ackObservedEpoch(ackEpoch);
  const result = await runHeartbeatRound(input, traceState);
  if (input?.fullObservedReads === true || ackEpoch < 0) {
    return result;
  }
  const delta = filterDeltaObserved(result.observedReads);
  if (delta !== null) {
    pendingObserved = delta;
    pendingObservedEpoch = ackEpoch + 1;
  }
  return {
    parts: result.parts,
    notifications: result.notifications,
    adds: result.adds,
    transfers: result.transfers,
    observedReads: delta,
  };
}

async function heartbeatBatch({
  snapshot,
  publishedParts = {},
  dt,
  heartbeatIntervalMs,
  wallTimeMs,
  rounds,
  boundSessionId = null,
  observedAckEpoch = -1,
  fullObservedReads = false,
  captureArtifacts = false,
}) {
  if (!descriptions) await describeModules();
  ackObservedEpoch(observedAckEpoch);
  let currentSnap = snapshot;
  let currentPublished = publishedParts;
  let currentWall = wallTimeMs;
  const accumObserved = new Map();
  const roundArtifacts = captureArtifacts ? [] : null;
  let completedRounds = 0;

  for (let r = 0; r < rounds; r += 1) {
    const targetSimulatedSeconds = currentSnap.simulatedSeconds + dt;
    const targetWallTimeMs = currentWall + heartbeatIntervalMs;
    try {
      const roundRes = await runHeartbeatRound({
        snapshot: currentSnap,
        actions: EMPTY_ARRAY,
        cues: EMPTY_ARRAY,
        dt,
        simulatedSeconds: targetSimulatedSeconds,
        wallTimeMs: targetWallTimeMs,
        suppressNotifications: true,
        boundSessionId,
        publishedParts: currentPublished,
      });
      const applied = applyHeartbeatResult(fieldRegistry, currentSnap, targetSimulatedSeconds, roundRes);
      currentSnap = applied.snapshot;
      currentPublished = applied.publishedParts;
      currentWall = targetWallTimeMs;
      completedRounds += 1;
      mergeCompactObservedInto(accumObserved, roundRes.observedReads);
      if (captureArtifacts) {
        roundArtifacts.push({
          targetSimulatedSeconds,
          targetWallTimeMs,
          adds: roundRes.adds,
          transfers: roundRes.transfers,
          publishedParts: applied.publishedParts,
          observedReads: roundRes.observedReads,
        });
      }
    } catch (error) {
      const merged = serializeAccumObserved(accumObserved);
      const observedOut = (fullObservedReads || observedAckEpoch < 0)
        ? merged
        : filterDeltaObserved(merged);
      if (!fullObservedReads && observedAckEpoch >= 0 && completedRounds > 0 && observedOut !== null) {
        pendingObserved = observedOut;
        pendingObservedEpoch = observedAckEpoch + completedRounds;
      }
      return {
        completedRounds,
        snapshot: currentSnap,
        wallTimeMs: currentWall,
        publishedParts: currentPublished,
        observedReads: completedRounds > 0 ? observedOut : null,
        roundArtifacts,
        failedAt: {
          roundIndex: r,
          targetSimulatedSeconds,
          targetWallTimeMs,
          message: formatErrorChain(error),
          fatal: error?.fatal ?? null,
        },
      };
    }
  }

  const merged = serializeAccumObserved(accumObserved);
  const observedOut = (fullObservedReads || observedAckEpoch < 0)
    ? merged
    : filterDeltaObserved(merged);
  if (!fullObservedReads && observedAckEpoch >= 0 && observedOut !== null) {
    pendingObserved = observedOut;
    pendingObservedEpoch = observedAckEpoch + completedRounds;
  }
  return {
    completedRounds,
    snapshot: currentSnap,
    wallTimeMs: currentWall,
    publishedParts: currentPublished,
    observedReads: observedOut,
    roundArtifacts,
    failedAt: null,
  };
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

const operations = { describe: describeModules, createInitialParts, captureParameters: getCapturedParameterFiles, migrateParts, initialize, heartbeat, heartbeatBatch, profilerControl };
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
