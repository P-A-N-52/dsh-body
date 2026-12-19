import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  canonicalPath,
  formatError,
  isPlainObject,
  sha256Hex,
} from './util.js';

const originalConsole = {
  log: console.log,
  warn: console.warn,
  error: console.error,
  info: console.info,
  debug: console.debug,
};
const diagnostics = [];
function remember(args) {
  if (diagnostics.length >= 200) return;
  const line = args.map((value) => {
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }).join(' ');
  diagnostics.push(line.slice(0, 500));
}
for (const key of Object.keys(originalConsole)) {
  console[key] = (...args) => remember(args);
}

const DEFAULT_BODY_ID = 'main';
const DISALLOWED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LEGACY_SEXUAL_ACTIONS = ['sex', 'orgasm'];
const LEGACY_LACTATION_ACTIONS = ['express_milk', 'breastfeed'];
const NSFW_ACTION_CATEGORY_KEYS = ['nsfwSexual', 'nsfwLactation'];

function isRecord(value) {
  return isPlainObject(value);
}

function normalizeNsfwCategories(value, moduleId) {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new Error(`Body module "${moduleId}" nsfwActionCategories must be an object`);
  }
  const normalized = {};
  for (const [category, actionTypes] of Object.entries(value)) {
    if (!NSFW_ACTION_CATEGORY_KEYS.includes(category)) {
      throw new Error(`Body module "${moduleId}" nsfwActionCategories has unknown category "${category}"`);
    }
    if (!Array.isArray(actionTypes) || actionTypes.some((type) => typeof type !== 'string' || !type)) {
      throw new Error(`Body module "${moduleId}" nsfwActionCategories.${category} must be action type strings`);
    }
    normalized[category] = [...actionTypes];
  }
  return normalized;
}

function isValidBodyId(id) {
  return typeof id === 'string'
    && id !== ''
    && !DISALLOWED_KEYS.has(id)
    && !id.includes('/')
    && !id.includes('\\')
    && id !== '.'
    && id !== '..';
}

function readBodiesConfig(rootStatePath) {
  const file = join(dirname(resolve(rootStatePath)), 'bodies.json');
  let st;
  try {
    st = lstatSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    if (error?.code === 'ENOTDIR') throw new Error(`Invalid root state path: ${rootStatePath}`);
    throw error;
  }
  if (st.isSymbolicLink()) {
    try { statSync(file); } catch (error) {
      throw new Error(`Invalid bodies.json symlink at ${file}: ${error.message}`);
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid bodies.json at ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.bodies)) {
    throw new Error(`Invalid bodies.json at ${file}: expected an object with a bodies map`);
  }
  const rawIds = Object.keys(parsed.bodies);
  const ids = rawIds.filter((id) => isValidBodyId(id) && isRecord(parsed.bodies[id]));
  if (ids.length === 0 || ids.length !== rawIds.length) {
    throw new Error(`Invalid bodies.json at ${file}: expected nonempty valid body entries`);
  }
  if (parsed.default !== undefined && (typeof parsed.default !== 'string' || !ids.includes(parsed.default))) {
    throw new Error(`Invalid bodies.json at ${file}: default must match a declared body id`);
  }
  if (parsed.sessions !== undefined && !isRecord(parsed.sessions)) {
    throw new Error(`Invalid bodies.json at ${file}: sessions must be a plain object`);
  }
  for (const [pattern, targetId] of Object.entries(parsed.sessions ?? {})) {
    if (!pattern || DISALLOWED_KEYS.has(pattern) || typeof targetId !== 'string' || !ids.includes(targetId)) {
      throw new Error(`Invalid bodies.json at ${file}: invalid session mapping for ${pattern || '<empty>'}`);
    }
  }
  return {
    file,
    defaultId: typeof parsed.default === 'string' ? parsed.default : null,
    ids,
    bodies: parsed.bodies,
  };
}

function mapManifestPath(raw, request) {
  if (raw === null) return null;
  if (typeof raw === 'string' && raw !== '') {
    const resolved = resolve(request.hostCwd ?? process.cwd(), raw);
    if (request.originalPluginsDir) {
      const originalPluginDir = resolve(request.originalPluginsDir, 'dsh-body');
      const rel = relative(originalPluginDir, resolved);
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
        return rel === '' ? request.candidateDir : resolve(request.candidateDir, rel);
      }
    }
    return resolved;
  }
  return join(request.candidateDir, 'body-modules.json');
}

function resolveBodySpecs(request) {
  const rootStatePath = resolve(request.rootStatePath);
  const hostCwd = request.hostCwd ? resolve(request.hostCwd) : process.cwd();
  const config = readBodiesConfig(rootStatePath);
  if (!config) {
    return {
      rootStatePath,
      hasBodiesConfig: false,
      specs: [{
        id: DEFAULT_BODY_ID,
        statePath: rootStatePath,
        manifestPath: join(request.candidateDir, 'body-modules.json'),
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
      }],
    };
  }
  const baseDir = dirname(rootStatePath);
  const ownerByKey = new Map();
  const specs = config.ids.map((id) => {
    const spec = config.bodies[id];
    const explicitState = typeof spec.statePath === 'string' && spec.statePath !== '';
    const bodyStatePath = explicitState
      ? resolve(hostCwd, spec.statePath)
      : (id === config.defaultId
        ? rootStatePath
        : join(baseDir, 'bodies', id, 'body-state.json'));
    const key = canonicalPath(bodyStatePath);
    const owner = ownerByKey.get(key);
    if (owner !== undefined) {
      throw new Error(`Bodies "${owner.readId}" and "${id}" share the statePath: ${owner.readPath} and ${bodyStatePath}`);
    }
    ownerByKey.set(key, { readId: id, readPath: bodyStatePath });
    for (const flag of ['nsfw', 'nsfwSexual', 'nsfwLactation']) {
      if (spec[flag] !== undefined && typeof spec[flag] !== 'boolean') {
        throw new Error(`Invalid bodies.json at ${config.file}: body "${id}" ${flag} must be a boolean`);
      }
    }
    if (spec.config !== undefined && !isRecord(spec.config)) {
      throw new Error(`Invalid bodies.json at ${config.file}: body "${id}" config must be a plain object`);
    }
    return {
      id,
      statePath: bodyStatePath,
      manifestPath: mapManifestPath(spec.manifestPath, request),
      nsfw: Boolean(spec.nsfw ?? false),
      nsfwSexual: Boolean(spec.nsfwSexual ?? spec.nsfw ?? false),
      nsfwLactation: Boolean(spec.nsfwLactation ?? spec.nsfw ?? false),
    };
  });
  return { rootStatePath, hasBodiesConfig: true, specs };
}

function inspectScriptUrl(rawUrl, candidateDir) {
  const url = typeof rawUrl === 'string' ? rawUrl : String(rawUrl ?? '');
  let filePath;
  if (url.startsWith('file:')) {
    filePath = fileURLToPath(url);
  } else if (isAbsolute(url)) {
    filePath = url;
  } else {
    filePath = resolve(candidateDir, url);
  }
  let exists = false;
  try {
    const st = statSync(filePath);
    exists = st.isFile();
  } catch {
    exists = false;
  }
  let rel = '';
  try {
    rel = relative(candidateDir, filePath).split('\\').join('/');
  } catch {
    rel = filePath;
  }
  const relIsDlc = rel === 'organs/human-organs/sexual-response'
    || rel.startsWith('organs/human-organs/sexual-response/')
    || rel === 'body-modules-nsfw.json';
  const dlcHint = relIsDlc
    || filePath.includes('dsh-body-nsfw')
    || url.includes('sexual-response')
    || url.includes('body-modules-nsfw');
  return { url, filePath, rel, exists, isDlc: dlcHint };
}

function readCandidateBuildInfo(candidateDir) {
  try {
    const pkg = JSON.parse(readFileSync(join(candidateDir, 'package.json'), 'utf8'));
    if (!isRecord(pkg) || typeof pkg.name !== 'string' || typeof pkg.version !== 'string') return null;
    let gitCommit = typeof pkg.dshBodyBuild?.gitCommit === 'string' && pkg.dshBodyBuild.gitCommit.trim()
      ? pkg.dshBodyBuild.gitCommit.trim()
      : null;
    if (!gitCommit) {
      try {
        const rev = readFileSync(join(candidateDir, '.deployed-git-revision'), 'utf8').trim();
        if (rev) gitCommit = rev;
      } catch { /* optional */ }
    }
    return {
      packageName: pkg.name,
      packageVersion: pkg.version,
      ...(gitCommit ? { gitCommit } : {}),
    };
  } catch {
    return null;
  }
}

function classifyManifestError(error) {
  const text = formatError(error);
  if (/sexual-response|dsh-body-nsfw|body-modules-nsfw/i.test(text)) return 'dlc-link-broken';
  if (/Manifest script not found|脚本文件不存在/i.test(text)) return 'missing-module-script';
  return 'manifest-load-failed';
}

function classifyDescribeError(error) {
  const text = formatError(error);
  if (/SyntaxError|Expression expected|Unexpected token|Unexpected identifier|Unexpected end|Unexpected reserved word|Unexpected numeric literal|Invalid or unexpected token|Missing initializer|ERR_MODULE_NOT_FOUND|Cannot find module|Cannot find package|does not provide an export|does not export|ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|ERR_INVALID_TYPESCRIPT_SYNTAX|failed to parse|Transform failed/i.test(text)) {
    return 'candidate-import-failed';
  }
  if (/Saved body has no parameter data/i.test(text)) return 'missing-parameter-file';
  if (/Parameter files .* both resolve/i.test(text)) return 'parameter-file-conflict';
  return 'module-describe-failed';
}

function normalizeDiskParameterData(raw, fileRef) {
  if (!isRecord(raw)) throw new Error(`Parameter file ${fileRef} must be a JSON object`);
  if (raw.schemaVersion !== 1) throw new Error(`Unsupported parameter file schemaVersion at ${fileRef}`);
  if (!Array.isArray(raw.parameters)) throw new Error(`Parameter file ${fileRef} parameters must be an array`);
  const parameters = [];
  for (const entry of raw.parameters) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id || !Object.hasOwn(entry, 'value')) {
      throw new Error(`Invalid parameter entry in ${fileRef}`);
    }
    parameters.push({
      id: entry.id,
      value: entry.value,
      status: typeof entry.status === 'string' ? entry.status : null,
      unit: typeof entry.unit === 'string' ? entry.unit : null,
    });
  }
  return parameters;
}

function readDiskParameterFile(candidateDir, fileRef) {
  let filePath;
  if (fileRef.startsWith('file:')) filePath = fileURLToPath(fileRef);
  else if (isAbsolute(fileRef)) filePath = fileRef;
  else filePath = resolve(candidateDir, fileRef);
  let raw;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Candidate parameter file missing at ${fileRef}`);
    }
    throw error;
  }
  const parameters = normalizeDiskParameterData(raw, fileRef);
  return { fileRef, filePath, parameters };
}

function countFrozenKeys(parameterFiles) {
  if (!isRecord(parameterFiles)) return 0;
  let count = 0;
  for (const values of Object.values(parameterFiles)) {
    if (isRecord(values)) count += Object.keys(values).length;
  }
  return count;
}

function applyControlledBackfill(copyPath, patch) {
  const rawText = readFileSync(copyPath, 'utf8');
  const raw = JSON.parse(rawText);
  if (!isRecord(raw) || !isRecord(raw.bodyDefinition) || !isRecord(raw.bodyDefinition.parameterFiles)) {
    throw new Error('Checkpoint has no bodyDefinition.parameterFiles object');
  }
  const originalDefinition = structuredClone(raw.bodyDefinition);
  const originalFiles = originalDefinition.parameterFiles;
  const originalOverrides = originalDefinition.parameters;
  const parameterFiles = raw.bodyDefinition.parameterFiles;
  for (const [fileRef, additions] of Object.entries(patch)) {
    if (!isRecord(additions)) throw new Error(`Invalid backfill patch for ${fileRef}`);
    if (!isRecord(parameterFiles[fileRef])) {
      throw new Error(`Cannot backfill missing parameter file ${fileRef}`);
    }
    const target = parameterFiles[fileRef];
    for (const [id, value] of Object.entries(additions)) {
      if (Object.hasOwn(target, id)) {
        throw new Error(`Backfill refused to overwrite existing frozen parameter ${fileRef}:${id}`);
      }
      target[id] = value;
    }
  }
  for (const [fileRef, values] of Object.entries(originalFiles)) {
    if (!isRecord(parameterFiles[fileRef])) {
      throw new Error(`Backfill removed frozen parameter file ${fileRef}`);
    }
    for (const [id, value] of Object.entries(values)) {
      if (!Object.hasOwn(parameterFiles[fileRef], id)
        || !isDeepStrictEqual(parameterFiles[fileRef][id], value)) {
        throw new Error(`Backfill changed existing frozen parameter ${fileRef}:${id}`);
      }
    }
  }
  if (!isDeepStrictEqual(raw.bodyDefinition.parameters, originalOverrides)) {
    throw new Error('Backfill changed bodyDefinition.parameters overrides');
  }
  const originalRest = { ...originalDefinition };
  delete originalRest.parameterFiles;
  const nextRest = { ...raw.bodyDefinition };
  delete nextRest.parameterFiles;
  if (!isDeepStrictEqual(nextRest, originalRest)) {
    throw new Error('Backfill changed fields outside bodyDefinition.parameterFiles');
  }
  const temporary = `${copyPath}.backfill-${process.pid}-${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(raw, null, 2)}\n`);
    renameSync(temporary, copyPath);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* ignore */ }
    throw error;
  }
  return raw.bodyDefinition;
}

function buildActionAvailability(modules, flags) {
  const actionHandlers = new Map();
  const registeredModuleIds = new Set();
  const aggregated = { nsfwSexual: new Set(), nsfwLactation: new Set() };
  for (const mod of modules) {
    const id = mod?.id;
    if (typeof id !== 'string') continue;
    registeredModuleIds.add(id);
    const categories = normalizeNsfwCategories(mod?.nsfwActionCategories, id);
    for (const category of NSFW_ACTION_CATEGORY_KEYS) {
      for (const type of categories[category] ?? []) aggregated[category].add(type);
    }
    for (const type of Array.isArray(mod?.actionTypes) ? mod.actionTypes : []) {
      if (!actionHandlers.has(type)) actionHandlers.set(type, []);
      actionHandlers.get(type).push(id);
    }
  }
  const sexualActions = new Set([...LEGACY_SEXUAL_ACTIONS, ...aggregated.nsfwSexual]);
  const lactationActions = new Set([...LEGACY_LACTATION_ACTIONS, ...aggregated.nsfwLactation]);
  function nsfwPackHandlesAction(type) {
    if (registeredModuleIds.has('sexualResponse')) return true;
    return (actionHandlers.get(type) ?? []).some((moduleId) => moduleId !== 'physicalActivity');
  }
  return function evaluate(type) {
    if (sexualActions.has(type) && !nsfwPackHandlesAction(type)) {
      return { failedReason: 'no-handler', kind: 'nsfw-module-unloaded' };
    }
    if (sexualActions.has(type) && !flags.nsfwSexual) {
      return { failedReason: 'nsfwSexual-disabled', kind: 'category-disabled' };
    }
    if (lactationActions.has(type) && !flags.nsfwLactation) {
      return { failedReason: 'nsfwLactation-disabled', kind: 'category-disabled' };
    }
    if (!actionHandlers.has(type)) {
      return { failedReason: 'no-handler', kind: 'no-handler' };
    }
    return null;
  };
}

function checkPendingActions(saved, modules, flags, addBlocker, addWarning) {
  const pendingIds = Array.isArray(saved?.pendingActionIds) ? saved.pendingActionIds : [];
  const batchIds = Array.isArray(saved?.activeBatch?.actionIds) ? saved.activeBatch.actionIds : [];
  const records = isRecord(saved?.actions) ? saved.actions : {};
  const evaluate = buildActionAvailability(modules, flags);
  const checked = new Set();
  for (const id of [...pendingIds, ...batchIds]) {
    if (checked.has(id)) continue;
    checked.add(id);
    const record = Object.hasOwn(records, id) ? records[id] : null;
    if (!isRecord(record) || record.status !== 'queued') continue;
    const availability = evaluate(record.type);
    if (!availability) continue;
    if (availability.failedReason === 'no-handler') {
      addBlocker(
        'pending-action-loses-handler',
        `Pending action ${id} (${String(record.type)}) would lose its handler (${availability.kind}) in the candidate version`,
        { actionId: id, type: record.type ?? null, reason: availability.failedReason, availability: availability.kind },
      );
    } else {
      addWarning(
        'pending-action-gated',
        `Pending action ${id} (${String(record.type)}) will be cancelled by ${availability.failedReason} on startup`,
        { actionId: id, type: record.type ?? null, failedReason: availability.failedReason },
      );
    }
  }
}

function sameStringArray(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function summarizeHealth(health) {
  if (!isRecord(health)) return null;
  return {
    ok: health.ok ?? null,
    status: health.status ?? null,
    active: health.active ?? null,
    dormant: health.dormant ?? null,
    checkpointVersion: health.checkpointVersion ?? null,
    assemblyKind: health.assemblyKind ?? null,
    moduleIds: Array.isArray(health.moduleIds) ? [...health.moduleIds] : [],
    simulatedSeconds: health.simulatedSeconds ?? null,
    pendingActions: health.pendingActions ?? null,
    fatal: health.fatal ?? null,
    writeFrozen: health.writeFrozen ?? null,
  };
}

async function preflightBody(spec, request, candidate, preparedCheckpointVersion) {
  const body = {
    bodyId: spec.id,
    statePath: spec.statePath,
    manifestPath: spec.manifestPath ?? null,
    active: true,
    checkpointVersion: null,
    assemblyKind: 'manifest',
    moduleIds: [],
    savedFrozenKeyCount: 0,
    afterBackfillFrozenKeyCount: 0,
    overrideCount: 0,
    backfillableMissingKeys: [],
    backfillPatch: {},
    pendingActionsCount: 0,
    activeBatchActionIds: [],
    ok: false,
    blockers: [],
    warnings: [],
  };
  function addBlocker(code, message, extra = {}) {
    body.blockers.push({ code, bodyId: spec.id, message, ...extra });
  }
  function addWarning(code, message, extra = {}) {
    body.warnings.push({ code, bodyId: spec.id, message, ...extra });
  }
  const finish = () => {
    body.ok = body.blockers.length === 0;
    return body;
  };

  const copyPath = join(request.scratchDir, 'states', spec.id, 'body-state.json');
  let formalStat;
  try {
    formalStat = statSync(spec.statePath);
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
      addBlocker('checkpoint-load-failed', `Cannot inspect body state ${spec.statePath}: ${formatError(error)}`);
      return finish();
    }
    formalStat = null;
  }
  if (!formalStat) {
    addWarning('body-state-missing', `Body state file does not exist yet: ${spec.statePath}`);
  } else if (!formalStat.isFile()) {
    addBlocker('checkpoint-load-failed', `Body state path is not a regular file: ${spec.statePath}`);
    return finish();
  } else {
    try {
      const bytes = readFileSync(spec.statePath);
      mkdirSync(dirname(copyPath), { recursive: true });
      writeFileSync(copyPath, bytes);
    } catch (error) {
      addBlocker('checkpoint-load-failed', `Cannot copy body state ${spec.statePath}: ${formatError(error)}`);
      return finish();
    }
  }

  let saved;
  try {
    const store = candidate.checkpoint.createCheckpointStore({ statePath: copyPath });
    saved = store.load();
  } catch (error) {
    addBlocker('checkpoint-load-failed', `Candidate checkpoint validation failed: ${formatError(error)}`);
    return finish();
  }
  body.active = saved ? saved.active !== false : true;
  body.checkpointVersion = saved?.schemaVersion ?? null;
  const isV3 = Boolean(saved && saved.schemaVersion === preparedCheckpointVersion && isRecord(saved.bodyDefinition));
  body.assemblyKind = isV3 ? 'v3-checkpoint' : 'manifest';
  const bodyDefinition = isV3 ? saved.bodyDefinition : null;
  body.overrideCount = bodyDefinition && isRecord(bodyDefinition.parameters)
    ? Object.keys(bodyDefinition.parameters).length
    : 0;
  body.pendingActionsCount = Array.isArray(saved?.pendingActionIds) ? saved.pendingActionIds.length : 0;
  body.activeBatchActionIds = Array.isArray(saved?.activeBatch?.actionIds)
    ? [...saved.activeBatch.actionIds]
    : [];

  let manifest;
  if (isV3) {
    try {
      manifest = candidate.config.restoreBodyManifest(bodyDefinition);
    } catch (error) {
      addBlocker('invalid-body-definition', `Cannot restore bodyDefinition manifests: ${formatError(error)}`);
      return finish();
    }
  } else {
    const manifestPath = spec.manifestPath === null
      ? null
      : (spec.manifestPath || join(request.candidateDir, 'body-modules.json'));
    body.manifestPath = manifestPath;
    if (manifestPath === null) {
      addBlocker('legacy-manifest-missing', 'Legacy checkpoint has no manifestPath; runtime refuses to boot');
      return finish();
    }
    try {
      manifest = candidate.config.readManifest(manifestPath);
    } catch (error) {
      addBlocker(classifyManifestError(error), `Cannot load body manifest ${manifestPath}: ${formatError(error)}`);
      return finish();
    }
  }

  for (const script of manifest.scripts) {
    const info = inspectScriptUrl(script.url, request.candidateDir);
    if (!info.exists) {
      const code = info.isDlc ? 'dlc-link-broken' : 'missing-module-script';
      addBlocker(code, `${info.isDlc ? 'DLC module' : 'Module'} script is missing: ${info.rel || info.filePath}`, {
        scriptUrl: info.url,
        path: info.filePath,
        reference: info.rel,
      });
    }
  }
  for (const initializerUrl of manifest.initializers) {
    const info = inspectScriptUrl(initializerUrl, request.candidateDir);
    if (!info.exists) {
      const code = info.isDlc ? 'dlc-link-broken' : 'missing-module-script';
      addBlocker(code, `Startup script is missing: ${info.rel || info.filePath}`, {
        scriptUrl: info.url,
        path: info.filePath,
        reference: info.rel,
        startup: true,
      });
    }
  }
  if (body.blockers.length > 0) return finish();

  const effNsfwSexual = Boolean(saved?.nsfwSexual ?? saved?.nsfw ?? spec.nsfwSexual ?? spec.nsfw ?? false);
  const effNsfwLactation = Boolean(saved?.nsfwLactation ?? saved?.nsfw ?? spec.nsfwLactation ?? spec.nsfw ?? false);
  const effNsfw = effNsfwSexual || effNsfwLactation;
  const bodySettings = bodyDefinition ?? saved;
  const describeConfig = {
    profile: bodySettings?.profile ?? null,
    parameters: bodySettings?.parameters ?? null,
    nsfw: effNsfw,
    nsfwSexual: effNsfwSexual,
    nsfwLactation: effNsfwLactation,
  };

  let modules = null;
  let capturedParameterFiles = {};
  let captureRunner = null;
  try {
    captureRunner = candidate.runner.createBodyRunner({ ...manifest, captureParameterFiles: true });
    modules = await captureRunner.describe(describeConfig);
    capturedParameterFiles = await captureRunner.captureParameters();
  } catch (error) {
    const code = classifyDescribeError(error);
    addBlocker(code, `Candidate module describe failed (${code}): ${formatError(error)}`, { stage: 'describe' });
    modules = null;
  } finally {
    if (captureRunner) {
      try { await captureRunner.close(); } catch { /* ignore */ }
    }
  }
  if (modules === null) return finish();
  body.moduleIds = modules.map((mod) => mod.id);
  if (isV3 && !sameStringArray(body.moduleIds, bodyDefinition.moduleIds)) {
    addBlocker('module-ids-mismatch', 'Installed module IDs differ from the saved body definition', {
      expected: Array.isArray(bodyDefinition.moduleIds) ? [...bodyDefinition.moduleIds] : [],
      actual: [...body.moduleIds],
    });
  }
  try {
    candidate.operations.createFieldRegistry(modules);
  } catch (error) {
    addBlocker('field-registry-failed', `Candidate createFieldRegistry failed: ${formatError(error)}`);
  }

  const diskByRef = {};
  const diskCurrent = {};
  for (const fileRef of Object.keys(capturedParameterFiles).sort()) {
    try {
      const disk = readDiskParameterFile(request.candidateDir, fileRef);
      diskByRef[fileRef] = disk;
      diskCurrent[fileRef] = Object.fromEntries(disk.parameters.map((entry) => [entry.id, entry.value]));
    } catch (error) {
      addBlocker('parameter-file-load-failed', `Cannot read candidate parameter file ${fileRef}: ${formatError(error)}`, { reference: fileRef });
    }
  }

  const savedParameterFiles = isV3 && isRecord(bodyDefinition.parameterFiles)
    ? bodyDefinition.parameterFiles
    : {};
  body.savedFrozenKeyCount = isV3 ? countFrozenKeys(savedParameterFiles) : 0;
  let backfillableMissingKeys = [];
  const backfillPatch = {};
  if (isV3) {
    for (const fileRef of Object.keys(diskByRef).sort()) {
      const disk = diskByRef[fileRef];
      if (!Object.hasOwn(savedParameterFiles, fileRef)) {
        addBlocker('missing-parameter-file', `Frozen checkpoint is missing parameter file "${fileRef}" (${disk.parameters.length} parameter(s))`, {
          reference: fileRef,
          fileRef,
          parameterIds: disk.parameters.map((entry) => entry.id),
        });
        continue;
      }
      const savedValues = isRecord(savedParameterFiles[fileRef]) ? savedParameterFiles[fileRef] : {};
      for (const parameter of disk.parameters) {
        if (Object.hasOwn(savedValues, parameter.id)) continue;
        if (parameter.value === null || parameter.status === 'unset') {
          addBlocker('missing-unset-parameter', `Frozen checkpoint is missing unset parameter ${parameter.id} in "${fileRef}"; refusing to guess a value`, {
            reference: fileRef,
            fileRef,
            id: parameter.id,
            parameterId: parameter.id,
            status: parameter.status,
            unit: parameter.unit,
            defaultValue: parameter.value,
          });
        } else {
          const item = {
            fileRef,
            id: parameter.id,
            defaultValue: parameter.value,
            status: parameter.status,
            unit: parameter.unit,
          };
          backfillableMissingKeys.push(item);
          if (!isRecord(backfillPatch[fileRef])) backfillPatch[fileRef] = {};
          backfillPatch[fileRef][parameter.id] = parameter.value;
        }
      }
    }
    body.backfillableMissingKeys = backfillableMissingKeys;
    body.backfillPatch = backfillPatch;
    body.afterBackfillFrozenKeyCount = body.savedFrozenKeyCount + backfillableMissingKeys.length;
    if (backfillableMissingKeys.length > 0 && !request.allowBackfill) {
      addBlocker(
        'missing-frozen-parameters',
        `Frozen checkpoint is missing ${backfillableMissingKeys.length} parameter(s) present in the candidate; rerun with allowBackfill to fill defaults only`,
        {
          missing: structuredClone(backfillableMissingKeys),
          parameterIds: backfillableMissingKeys.map((entry) => entry.id),
          byFile: structuredClone(backfillPatch),
        },
      );
    }
    if (backfillableMissingKeys.length > 0 && request.allowBackfill) {
      try {
        applyControlledBackfill(copyPath, backfillPatch);
        const patchedStore = candidate.checkpoint.createCheckpointStore({ statePath: copyPath });
        saved = patchedStore.load();
        body.checkpointVersion = saved?.schemaVersion ?? body.checkpointVersion;
      } catch (error) {
        addBlocker('backfill-failed', `Controlled backfill failed: ${formatError(error)}`);
      }
    }

    // Run the candidate's pure compatibility preflight against the frozen snapshot.
    const currentDefinition = saved?.bodyDefinition ?? bodyDefinition;
    const compatSaved = isRecord(currentDefinition?.parameterFiles)
      ? structuredClone(currentDefinition.parameterFiles)
      : structuredClone(savedParameterFiles);
    if (!request.allowBackfill && backfillableMissingKeys.length > 0) {
      for (const item of backfillableMissingKeys) {
        if (!isRecord(compatSaved[item.fileRef])) compatSaved[item.fileRef] = {};
        if (!Object.hasOwn(compatSaved[item.fileRef], item.id)) {
          compatSaved[item.fileRef][item.id] = item.defaultValue;
        }
      }
    }
    const savedPartIds = [...new Set([
      ...Object.keys(saved?.snapshot?.parts ?? {}),
      ...Object.keys(saved?.retiredParts ?? {}),
    ])];
    try {
      const compat = candidate.migration.preflightFrozenCompatibility({
        savedParameterFiles: compatSaved,
        currentParameterFiles: diskCurrent,
        savedPartVersions: saved?.partVersions,
        savedPartIds,
        currentModules: modules,
      });
      for (const blocker of compat.blockers ?? []) {
        if (blocker.code === 'missing-parameter-id') continue;
        if (blocker.code === 'missing-parameter-file') {
          const duplicate = body.blockers.some((entry) => entry.code === 'missing-parameter-file'
            && (entry.reference === blocker.reference || entry.fileRef === blocker.reference));
          if (duplicate) continue;
        }
        addBlocker(blocker.code, blocker.message ?? `preflightFrozenCompatibility blocked: ${blocker.code}`, { ...blocker });
      }
      for (const warning of compat.warnings ?? []) {
        addWarning(warning.code, warning.message ?? warning.code, { ...warning });
      }
      body.frozenCompatibility = {
        ok: compat.ok,
        blockers: compat.blockers ?? [],
        warnings: compat.warnings ?? [],
        requiredMigrations: compat.requiredMigrations ?? [],
        versionDiffs: compat.versionDiffs ?? [],
      };
    } catch (error) {
      addBlocker('preflight-compatibility-failed', `preflightFrozenCompatibility threw: ${formatError(error)}`);
    }
  }

  if (saved) {
    checkPendingActions(saved, modules, {
      nsfwSexual: effNsfwSexual,
      nsfwLactation: effNsfwLactation,
    }, addBlocker, addWarning);
  }

  const structuralCodes = new Set([
    'missing-module-script',
    'dlc-link-broken',
    'invalid-body-definition',
    'manifest-load-failed',
    'checkpoint-load-failed',
    'module-describe-failed',
    'candidate-import-failed',
    'field-registry-failed',
    'module-ids-mismatch',
  ]);
  const frozenCodes = new Set([
    'missing-parameter-file',
    'missing-unset-parameter',
    'missing-frozen-parameters',
    'backfill-failed',
  ]);
  const cannotTrialBoot = body.blockers.some((entry) => structuralCodes.has(entry.code) || frozenCodes.has(entry.code));
  if (cannotTrialBoot) {
    body.trialBoot = { ok: false, skipped: true, reason: 'preflight-blockers' };
    return finish();
  }

  let runtime = null;
  try {
    const defaultNsfwSexual = Boolean(spec.nsfwSexual ?? spec.nsfw ?? false);
    const defaultNsfwLactation = Boolean(spec.nsfwLactation ?? spec.nsfw ?? false);
    runtime = candidate.runtime.startBodyRuntime({
      bodyId: spec.id,
      host: { platform: 'dsh', label: 'DSH' },
      manifestPath: isV3 ? null : body.manifestPath,
      statePath: copyPath,
      autoTick: false,
      requireBinding: true,
      demandDecisions: false,
      defaultNsfw: defaultNsfwSexual || defaultNsfwLactation,
      defaultNsfwSexual,
      defaultNsfwLactation,
      legacyStatePath: null,
    });
    const info = await runtime.ready;
    if (!info) throw new Error('Trial runtime stopped before becoming ready');
    const health = runtime.getHealth?.() ?? null;
    const fatal = typeof runtime.isFatal === 'function' ? runtime.isFatal() : health?.fatal ?? null;
    const fatalFailure = fatal ?? health?.fatal ?? null;
    if (fatalFailure || health?.status === 'fatal') {
      addBlocker('trial-boot-fatal', 'Trial runtime reported a fatal boot failure', {
        fatal: fatalFailure,
        health: summarizeHealth(health),
      });
      body.trialBoot = { ok: false, fatal: fatalFailure, health: summarizeHealth(health) };
    } else {
      body.trialBoot = { ok: true, health: summarizeHealth(health) };
    }
  } catch (error) {
    addBlocker('trial-boot-failed', `Trial runtime boot failed: ${formatError(error)}`);
    body.trialBoot = { ok: false, error: formatError(error) };
  } finally {
    if (runtime) {
      try { await runtime.stop(); } catch (error) {
        addWarning('trial-stop-failed', `Trial runtime stop failed: ${formatError(error)}`);
      }
    }
  }
  return finish();
}

let request = null;
let stdoutReport = null;

async function main() {
  const requestPath = process.argv[2];
  if (!requestPath) throw new Error('preflight-child requires a request JSON path');
  request = JSON.parse(readFileSync(requestPath, 'utf8'));
  if (!isRecord(request) || typeof request.candidateDir !== 'string' || typeof request.rootStatePath !== 'string') {
    throw new Error('Invalid preflight request');
  }
  if (request.scratchDir) {
    mkdirSync(join(request.scratchDir, 'states'), { recursive: true });
  }
  const candidateBuildInfo = request.candidateBuildInfo ?? readCandidateBuildInfo(request.candidateDir);
  const report = {
    ok: false,
    blockers: [],
    warnings: [],
    candidateBuildInfo,
    bodies: [],
  };
  function addGlobalBlocker(code, message, extra = {}) {
    report.blockers.push({ code, message, ...extra });
  }

  const candidate = {};
  const importSpecs = [
    ['index', 'index.js'],
    ['gateway', 'gateway.js'],
    ['checkpoint', 'gateway/checkpoint.js'],
    ['config', 'gateway/config.js'],
    ['runner', 'gateway/runner.js'],
    ['operations', 'gateway/operations.js'],
    ['migration', 'gateway/migration.js'],
    ['runtime', 'gateway/runtime.js'],
    ['bodyFiles', 'lib/body-files.js'],
  ];
  for (const [key, rel] of importSpecs) {
    try {
      candidate[key] = await import(pathToFileURL(join(request.candidateDir, ...rel.split('/'))).href);
    } catch (error) {
      addGlobalBlocker('candidate-import-failed', `Candidate ${rel} import failed: ${formatError(error)}`, {
        module: rel,
      });
      report.candidateBuildInfo = candidateBuildInfo;
      stdoutReport = report;
      return;
    }
  }

  let preparedCheckpointVersion = 3;
  if (typeof candidate.checkpoint.preparedCheckpointVersion === 'number') {
    preparedCheckpointVersion = candidate.checkpoint.preparedCheckpointVersion;
  }

  let resolution;
  try {
    resolution = resolveBodySpecs(request);
  } catch (error) {
    addGlobalBlocker('invalid-bodies-config', formatError(error));
    report.candidateBuildInfo = candidateBuildInfo;
    stdoutReport = report;
    return;
  }

  const childGlobalWarnings = [];
  for (const spec of resolution.specs) {
    let body;
    try {
      body = await preflightBody({ ...spec }, request, candidate, preparedCheckpointVersion);
    } catch (error) {
      body = {
        bodyId: spec.id,
        statePath: spec.statePath,
        manifestPath: spec.manifestPath ?? null,
        active: false,
        checkpointVersion: null,
        assemblyKind: 'manifest',
        moduleIds: [],
        savedFrozenKeyCount: 0,
        afterBackfillFrozenKeyCount: 0,
        overrideCount: 0,
        backfillableMissingKeys: [],
        backfillPatch: {},
        pendingActionsCount: 0,
        activeBatchActionIds: [],
        ok: false,
        blockers: [{
          code: 'body-preflight-failed',
          bodyId: spec.id,
          message: formatError(error),
        }],
        warnings: [],
      };
    }
    report.bodies.push(body);
    report.warnings.push(...body.warnings);
  }
  report.blockers.push(...childGlobalWarnings);
  for (const body of report.bodies) {
    for (const blocker of body.blockers) report.blockers.push({ ...blocker, bodyId: blocker.bodyId ?? body.bodyId });
  }
  report.ok = report.blockers.length === 0 && report.bodies.every((body) => body.ok);
  if (request.includeDiagnostics === true && diagnostics.length > 0) {
    report.diagnostics = diagnostics.slice(0, 200);
  }
  stdoutReport = report;
}

function writeFinalReport(report) {
  const text = `${JSON.stringify(report)}\n`;
  if (request && typeof request.responsePath === 'string' && request.responsePath) {
    try {
      writeFileSync(request.responsePath, text);
    } catch {
      // Parent falls back to stdout when the response file cannot be written.
    }
  }
  process.stdout.write(text);
}

main().catch((error) => {
  stdoutReport = {
    ok: false,
    blockers: [{
      code: 'preflight-child-error',
      message: formatError(error),
    }],
    warnings: [],
    candidateBuildInfo: request?.candidateBuildInfo ?? null,
    bodies: [],
  };
  process.exitCode = 0;
}).finally(() => {
  if (!stdoutReport) {
    stdoutReport = {
      ok: false,
      blockers: [{ code: 'preflight-child-error', message: 'Preflight child produced no report' }],
      warnings: [],
      candidateBuildInfo: request?.candidateBuildInfo ?? null,
      bodies: [],
    };
  }
  writeFinalReport(stdoutReport);
});
