import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { runPreflight as runOfflinePreflight } from './preflight.js';
import {
  listStagedBundles,
  readPackageBuildInfo,
  verifyStagedBundle,
} from './staging.js';
import {
  canonicalPath,
  copyDirectoryDereference,
  formatError,
  isDirectory,
  isPathInside,
  isPlainObject,
  lstatIfExists,
  readdirSorted,
  removePath,
  sha256File,
  sha256Hex,
  statIfExists,
  utimesRecursive,
  walkRegularFiles,
  writeFileAtomic,
  writeJsonAtomic,
} from './util.js';

export const UPDATE_GATE_KEY = Symbol.for('dsh-body.updateGate');
export const RUNTIME_PROBES_KEY = Symbol.for('dsh-body.runtimeProbes');
export const MAX_OPERATIONS = 50;
export const UPDATE_FREEZE_REASON = 'Updating dsh-body plugin';
export const IMPORT_FREEZE_REASON = 'Importing dsh-body plugin baseline';

const DLC_ALLOWED_SYMLINKS = new Set([
  'body-modules-nsfw.json',
  'organs/human-organs/sexual-response',
]);

function isValidOperationId(opId) {
  return typeof opId === 'string'
    && opId.length > 0
    && opId.length <= 200
    && opId.trim() === opId
    && !opId.includes('/')
    && !opId.includes('\\')
    && !opId.includes('\0');
}

function loadStateFile(statePath) {
  let text;
  try {
    text = readFileSync(statePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        schemaVersion: 1,
        activeTransaction: null,
        lastReload: null,
        operations: {},
      };
    }
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid updater state JSON at ${statePath}: ${error.message}`, { cause: error });
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid updater state at ${statePath}: expected a JSON object`);
  }
  const operations = isPlainObject(parsed.operations) ? parsed.operations : {};
  return {
    ...parsed,
    schemaVersion: 1,
    activeTransaction: isPlainObject(parsed.activeTransaction) ? parsed.activeTransaction : null,
    lastReload: isPlainObject(parsed.lastReload) ? parsed.lastReload : null,
    operations,
  };
}

/** Canonical probe map key mirroring the host plugin's canonicalStateKey. */
function hostProbeKey(statePath) {
  const absolute = resolve(statePath);
  try {
    const parent = dirname(absolute);
    if (existsSync(parent)) {
      return join(realpathSync(parent), basename(absolute));
    }
  } catch {
    // fall through to lexical absolute path
  }
  return absolute;
}

function getProbeMap() {
  const map = globalThis[RUNTIME_PROBES_KEY];
  if (!map || typeof map.get !== 'function' || typeof map.entries !== 'function') return null;
  return map;
}

export function findRuntimeProbe(rootStatePath) {
  const map = getProbeMap();
  if (!map || typeof map.size !== 'number' || map.size === 0) return null;
  const target = hostProbeKey(rootStatePath);
  const fallbackTarget = canonicalPath(rootStatePath);
  const candidateKeys = [
    target,
    resolve(rootStatePath),
    fallbackTarget,
  ];
  for (const key of candidateKeys) {
    try {
      const found = map.get(key);
      if (found && typeof found === 'object') return found;
    } catch { /* ignore */ }
  }
  let soleEntry = null;
  if (map.size === 1) {
    for (const entry of map.entries()) soleEntry = entry;
  }
  for (const [key, probe] of map.entries()) {
    if (!probe || typeof probe !== 'object') continue;
    let matchesKey = false;
    try {
      matchesKey = hostProbeKey(key) === target
        || canonicalPath(key) === fallbackTarget
        || resolve(String(key)) === resolve(rootStatePath);
    } catch {
      matchesKey = false;
    }
    if (matchesKey) return probe;
    if (typeof probe.rootStatePath === 'string' && probe.rootStatePath) {
      try {
        if (hostProbeKey(probe.rootStatePath) === target
          || canonicalPath(probe.rootStatePath) === fallbackTarget) {
          return probe;
        }
      } catch { /* ignore */ }
    }
  }
  if (soleEntry && soleEntry[1] && typeof soleEntry[1] === 'object') {
    const [key, probe] = soleEntry;
    try {
      if (typeof probe.rootStatePath === 'string' && probe.rootStatePath
        && (hostProbeKey(probe.rootStatePath) === target || canonicalPath(probe.rootStatePath) === fallbackTarget)) {
        return probe;
      }
      if (hostProbeKey(key) === target || canonicalPath(key) === fallbackTarget) {
        return probe;
      }
    } catch { /* ignore */ }
  }
  return null;
}

function normalizeBodies(rawBodies) {
  if (Array.isArray(rawBodies)) {
    return rawBodies
      .filter((entry) => isPlainObject(entry))
      .map((entry) => ({
        ...entry,
        bodyId: typeof entry.bodyId === 'string'
          ? entry.bodyId
          : (typeof entry.id === 'string' ? entry.id : null),
        id: typeof entry.id === 'string'
          ? entry.id
          : (typeof entry.bodyId === 'string' ? entry.bodyId : null),
      }));
  }
  if (isPlainObject(rawBodies)) {
    return Object.entries(rawBodies).map(([id, entry]) => ({
      ...(isPlainObject(entry) ? entry : {}),
      bodyId: isPlainObject(entry) && typeof entry.bodyId === 'string' ? entry.bodyId : id,
      id: isPlainObject(entry) && typeof entry.id === 'string' ? entry.id : id,
    }));
  }
  return [];
}

function normalizeBootFailures(raw) {
  if (Array.isArray(raw)) return raw.map((entry) => (isPlainObject(entry) ? { ...entry } : entry));
  if (isPlainObject(raw)) {
    return Object.entries(raw).map(([id, entry]) => (
      isPlainObject(entry) ? { id, ...entry } : { id, message: String(entry) }
    ));
  }
  return [];
}

function readProbeStatusSync(probe) {
  if (!probe || typeof probe !== 'object') return null;
  let raw = {};
  if (typeof probe.getStatus === 'function') {
    try {
      const value = probe.getStatus();
      if (isPlainObject(value)) raw = value;
      else raw = { getStatusError: `getStatus returned ${typeof value}` };
    } catch (error) {
      raw = { getStatusError: formatError(error) };
    }
  }
  const status = { ...raw };
  status.buildInfo = probe.buildInfo ?? raw.buildInfo ?? null;
  status.generationId = probe.generationId ?? raw.generationId ?? null;
  status.bootedAtMs = probe.bootedAtMs ?? raw.bootedAtMs ?? null;
  if (typeof probe.isWriteFrozen === 'function') {
    try {
      status.writeFrozen = probe.isWriteFrozen() === true;
    } catch { /* keep raw */ }
  }
  if (status.writeFrozen === undefined) status.writeFrozen = Boolean(raw.writeFrozen);
  status.writeFreezeReason = raw.writeFreezeReason ?? null;
  status.bodies = normalizeBodies(raw.bodies ?? probe.bodies);
  status.bootFailures = normalizeBootFailures(raw.bootFailures ?? probe.bootFailures);
  if (Array.isArray(raw.configuredBodyIds)) status.configuredBodyIds = [...raw.configuredBodyIds];
  return status;
}

async function readProbeStatus(probe) {
  if (!probe || typeof probe !== 'object') return null;
  let raw = {};
  if (typeof probe.getStatus === 'function') {
    try {
      const value = await probe.getStatus();
      if (isPlainObject(value)) raw = value;
      else raw = { getStatusError: `getStatus returned ${typeof value}` };
    } catch (error) {
      raw = { getStatusError: formatError(error) };
    }
  }
  const status = { ...raw };
  status.buildInfo = probe.buildInfo ?? raw.buildInfo ?? null;
  status.generationId = probe.generationId ?? raw.generationId ?? null;
  status.bootedAtMs = probe.bootedAtMs ?? raw.bootedAtMs ?? null;
  if (typeof probe.isWriteFrozen === 'function') {
    try {
      status.writeFrozen = probe.isWriteFrozen() === true;
    } catch { /* keep raw */ }
  }
  if (status.writeFrozen === undefined) status.writeFrozen = Boolean(raw.writeFrozen);
  status.writeFreezeReason = raw.writeFreezeReason ?? null;
  status.bodies = normalizeBodies(raw.bodies ?? probe.bodies);
  status.bootFailures = normalizeBootFailures(raw.bootFailures ?? probe.bootFailures);
  if (Array.isArray(raw.configuredBodyIds)) status.configuredBodyIds = [...raw.configuredBodyIds];
  return status;
}

function normalizeBuildInfo(value) {
  if (!isPlainObject(value)) return null;
  if (typeof value.packageName !== 'string' || !value.packageName
    || typeof value.packageVersion !== 'string' || !value.packageVersion) return null;
  return {
    packageName: value.packageName,
    packageVersion: value.packageVersion,
    ...(typeof value.gitCommit === 'string' && value.gitCommit ? { gitCommit: value.gitCommit } : {}),
  };
}

function buildInfoMatches(actual, expected) {
  const left = normalizeBuildInfo(actual);
  const right = normalizeBuildInfo(expected);
  if (!left || !right) return false;
  return left.packageName === right.packageName
    && left.packageVersion === right.packageVersion
    && (left.gitCommit ?? null) === (right.gitCommit ?? null);
}

function describeBuildInfo(value) {
  return isPlainObject(value) ? value : null;
}

function inspectDlcStatus(pluginsDir, pluginDir) {
  const dlcDir = join(pluginsDir, 'dsh-body-nsfw');
  const dlcPresent = isDirectory(dlcDir);
  const readLinkInfo = (path, expectedTarget = null) => {
    const st = lstatIfExists(path);
    if (!st) return { exists: false, symlink: false, target: null, valid: false, path };
    if (!st.isSymbolicLink()) {
      return {
        exists: true,
        symlink: false,
        target: null,
        valid: expectedTarget === null ? true : false,
        path,
        existsTarget: true,
      };
    }
    let target = null;
    try { target = readlinkSync(path); } catch { /* ignore */ }
    let existsTarget = false;
    try { existsTarget = statIfExists(path) !== null; } catch { /* ignore */ }
    return {
      exists: true,
      symlink: true,
      target,
      valid: expectedTarget === null ? existsTarget : target === expectedTarget && existsTarget,
      path,
      existsTarget,
      ...(expectedTarget !== null ? { expected: expectedTarget } : {}),
    };
  };
  const manifest = readLinkInfo(join(pluginDir, 'body-modules-nsfw.json'));
  const sexualResponse = readLinkInfo(join(pluginDir, 'organs', 'human-organs', 'sexual-response'));
  const lib = readLinkInfo(join(dlcDir, 'lib'), '../dsh-body/lib');
  const jsonSafe = readLinkInfo(join(dlcDir, 'json-safe.js'), '../dsh-body/json-safe.js');
  const linksValid = (!manifest.exists || manifest.valid) && (!sexualResponse.exists || sexualResponse.valid)
    && (!lib.exists || lib.valid) && (!jsonSafe.exists || jsonSafe.valid);
  return {
    present: dlcPresent,
    manifest,
    sexualResponse,
    lib,
    jsonSafe,
    manifestExists: manifest.exists,
    sexualResponseExists: sexualResponse.exists,
    linksValid,
    valid: linksValid,
    broken: !linksValid,
  };
}

function findUnexpectedSymlinks(root) {
  const unexpected = [];
  function visit(dir, rel) {
    let entries;
    try {
      entries = readdirSorted(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const absolute = join(dir, name);
      const childRel = rel ? `${rel}/${name}` : name;
      let st;
      try { st = lstatSync(absolute); } catch { continue; }
      if (st.isSymbolicLink()) {
        if (!DLC_ALLOWED_SYMLINKS.has(childRel)) unexpected.push(childRel);
        continue;
      }
      if (st.isDirectory()) visit(absolute, childRel);
    }
  }
  visit(root, '');
  return unexpected;
}

function readInstalledInfo(pluginsDir) {
  const pluginPath = join(pluginsDir, 'dsh-body');
  const st = lstatIfExists(pluginPath);
  let form = 'missing';
  let symlinkTarget = null;
  if (st) {
    if (st.isSymbolicLink()) {
      form = 'symlink';
      try { symlinkTarget = readlinkSync(pluginPath); } catch { /* ignore */ }
    } else if (st.isDirectory()) {
      form = 'managed-directory';
    } else {
      form = 'other';
    }
  }
  let installedBuildInfo = null;
  let installedBuildError = null;
  if (st && (st.isDirectory() || st.isSymbolicLink())) {
    try {
      installedBuildInfo = readPackageBuildInfo(pluginPath);
    } catch (error) {
      installedBuildError = formatError(error);
    }
  }
  const unexpectedSymlinks = form === 'managed-directory' ? findUnexpectedSymlinks(pluginPath) : [];
  return {
    path: pluginPath,
    form,
    kind: form,
    installForm: form,
    symlinkTarget,
    installedBuildInfo,
    buildInfo: installedBuildInfo,
    ...(installedBuildError ? { error: installedBuildError } : {}),
    sharedInstall: unexpectedSymlinks.length > 0,
    ...(unexpectedSymlinks.length > 0 ? { unexpectedSymlinks } : {}),
    dlc: inspectDlcStatus(pluginsDir, pluginPath),
  };
}

function frameBodyStateSpecs(rootStatePath, hostCwd = process.cwd()) {
  const root = resolve(rootStatePath);
  const file = join(dirname(root), 'bodies.json');
  let st;
  try {
    st = lstatSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        bodiesJsonPath: file,
        bodiesJsonExists: false,
        bodies: [{ id: 'main', statePath: root }],
      };
    }
    throw error;
  }
  if (!st.isFile() && !st.isSymbolicLink()) {
    throw new Error(`Invalid bodies.json at ${file}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid bodies.json at ${file}: ${error.message}`, { cause: error });
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.bodies)) {
    throw new Error(`Invalid bodies.json at ${file}: expected an object with a bodies map`);
  }
  const ids = Object.keys(parsed.bodies);
  const validId = (id) => typeof id === 'string' && id !== '' && !['__proto__', 'constructor', 'prototype'].includes(id)
    && !id.includes('/') && !id.includes('\\') && id !== '.' && id !== '..';
  if (ids.length === 0 || ids.some((id) => !validId(id) || !isPlainObject(parsed.bodies[id]))) {
    throw new Error(`Invalid bodies.json at ${file}: expected nonempty valid body entries`);
  }
  if (parsed.default !== undefined
    && (typeof parsed.default !== 'string' || !ids.includes(parsed.default))) {
    throw new Error(`Invalid bodies.json at ${file}: default must match a declared body id`);
  }
  const baseDir = dirname(root);
  const bodies = ids.map((id) => {
    const spec = parsed.bodies[id];
    const explicitState = typeof spec.statePath === 'string' && spec.statePath !== '';
    const bodyStatePath = explicitState
      ? resolve(hostCwd, spec.statePath)
      : (id === parsed.default ? root : join(baseDir, 'bodies', id, 'body-state.json'));
    return { id, statePath: bodyStatePath };
  });
  return { bodiesJsonPath: file, bodiesJsonExists: true, bodies };
}

function flattenBackfillableKeys(preflight) {
  const result = [];
  for (const body of Array.isArray(preflight?.bodies) ? preflight.bodies : []) {
    for (const key of Array.isArray(body?.backfillableMissingKeys) ? body.backfillableMissingKeys : []) {
      result.push({ ...key, bodyId: body.bodyId ?? null });
    }
  }
  return result;
}

function summarizeReconcile(recon) {
  if (recon === undefined || recon === null) return null;
  const pending = Array.isArray(recon.pending) ? recon.pending : [];
  return {
    warnings: Array.isArray(recon.warnings) ? recon.warnings.map(String) : [],
    pending: pending.map((entry) => (isPlainObject(entry) ? { ...entry } : String(entry))),
    restartReason: recon.restartReason ?? null,
  };
}

function summarizeBuildInfo(buildInfo) {
  const normalized = normalizeBuildInfo(buildInfo);
  return normalized ?? describeBuildInfo(buildInfo);
}

function isDlcPath(rel) {
  return rel === 'body-modules-nsfw.json' || rel === 'organs/human-organs/sexual-response'
    || rel.startsWith('organs/human-organs/sexual-response/');
}

function inspectDlcForDeploy(pluginsDir, pluginDir) {
  const dlcDir = join(pluginsDir, 'dsh-body-nsfw');
  const oldManifest = lstatIfExists(join(pluginDir, 'body-modules-nsfw.json')) !== null;
  const oldSexual = lstatIfExists(join(pluginDir, 'organs', 'human-organs', 'sexual-response')) !== null;
  const dlcPresent = isDirectory(dlcDir);
  return {
    dlcDir,
    dlcPresent,
    needed: dlcPresent || oldManifest || oldSexual,
    oldManifest,
    oldSexual,
  };
}

function ensureDlcSupportLinks(dlcDir) {
  const links = [
    ['lib', '../dsh-body/lib'],
    ['json-safe.js', '../dsh-body/json-safe.js'],
  ];
  for (const [name, expected] of links) {
    const linkPath = join(dlcDir, name);
    const st = lstatIfExists(linkPath);
    if (st) {
      if (!st.isSymbolicLink()) {
        throw new UpdateStepError('dlc-link-broken', `DLC support path ${linkPath} is not a symbolic link`);
      }
      const actual = readlinkSync(linkPath).replace(/\/+$/, '');
      if (actual !== expected) {
        throw new UpdateStepError(
          'dlc-link-broken',
          `DLC support link ${linkPath} points to ${actual}, expected ${expected}`,
        );
      }
      continue;
    }
    mkdirSync(dirname(linkPath), { recursive: true });
    symlinkSync(expected, linkPath);
  }
}

class UpdateStepError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'UpdateStepError';
    this.code = code;
    this.stage = extra.stage ?? null;
    this.blockers = Array.isArray(extra.blockers)
      ? extra.blockers
      : [{ code, message, ...(extra.details ?? {}) }];
    this.details = extra.details ?? {};
  }
}

function errorToFailure(error, stage = null) {
  if (error instanceof UpdateStepError) {
    if (stage && !error.stage) error.stage = stage;
    return error;
  }
  const code = typeof error?.code === 'string' && error.code ? error.code : 'update-failed';
  return new UpdateStepError(code, formatError(error), { stage });
}

function archiveEntriesForBodies(rootStatePath, backupRoot, archivesDir, hostCwd = process.cwd()) {
  const bodySpecs = frameBodyStateSpecs(rootStatePath, hostCwd);
  const entries = [];
  const createdAt = Date.now();
  if (bodySpecs.bodiesJsonExists) {
    const source = bodySpecs.bodiesJsonPath;
    const backupFile = 'bodies.json';
    const bytes = readFileSync(source);
    writeFileSync(join(archivesDir, backupFile), bytes);
    const sha256 = sha256Hex(bytes);
    if (sha256File(join(archivesDir, backupFile)) !== sha256) {
      throw new Error(`Backup checksum mismatch for ${source}`);
    }
    entries.push({
      kind: 'bodies-json',
      originalPath: resolve(source),
      backupFile,
      sha256,
      size: bytes.length,
    });
  }
  const usedNames = new Set(entries.map((entry) => entry.backupFile));
  for (const body of bodySpecs.bodies) {
    let st;
    try { st = statSync(body.statePath); } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue;
      throw error;
    }
    if (!st.isFile()) continue;
    const bytes = readFileSync(body.statePath);
    let backupFile = `${encodeURIComponent(body.id)}.body-state.json`;
    let suffix = 1;
    while (usedNames.has(backupFile)) {
      backupFile = `${encodeURIComponent(body.id)}-${suffix}.body-state.json`;
      suffix += 1;
    }
    usedNames.add(backupFile);
    writeFileSync(join(archivesDir, backupFile), bytes);
    const sha256 = sha256Hex(bytes);
    if (sha256File(join(archivesDir, backupFile)) !== sha256) {
      throw new Error(`Backup checksum mismatch for ${body.statePath}`);
    }
    entries.push({
      kind: 'body-state',
      bodyId: body.id,
      originalPath: resolve(body.statePath),
      backupFile,
      sha256,
      size: bytes.length,
    });
  }
  const index = {
    schemaVersion: 1,
    createdAtMs: createdAt,
    backupRoot,
    archivesDir,
    files: entries,
  };
  writeJsonAtomic(join(archivesDir, 'index.json'), index);
  return index;
}

function restoreArchiveIndex(archivesDir, fallbackEntries = null) {
  let index = null;
  const indexPath = join(archivesDir, 'index.json');
  if (existsSync(indexPath)) {
    try {
      index = JSON.parse(readFileSync(indexPath, 'utf8'));
    } catch (error) {
      throw new Error(`Cannot read archive index at ${indexPath}: ${error.message}`, { cause: error });
    }
  }
  const entries = Array.isArray(index?.files) ? index.files : (Array.isArray(fallbackEntries) ? fallbackEntries : []);
  const restored = [];
  for (const entry of entries) {
    if (!isPlainObject(entry) || typeof entry.originalPath !== 'string'
      || typeof entry.backupFile !== 'string' || !isSafeRelativeBackupFile(entry.backupFile)) {
      throw new Error('Invalid archive entry while restoring rollback backup');
    }
    const backupPath = join(archivesDir, ...entry.backupFile.split('/'));
    if (!statIfExists(backupPath)?.isFile()) {
      throw new Error(`Rollback archive file missing: ${backupPath}`);
    }
    const bytes = readFileSync(backupPath);
    const digest = sha256Hex(bytes);
    if (typeof entry.sha256 === 'string' && digest !== entry.sha256) {
      throw new Error(`Rollback archive checksum mismatch for ${entry.originalPath}`);
    }
    const target = resolve(entry.originalPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileAtomic(target, bytes);
    restored.push({
      originalPath: target,
      kind: entry.kind ?? null,
      bodyId: entry.bodyId ?? null,
      sha256: digest,
      size: bytes.length,
    });
  }
  return restored;
}

function isSafeRelativeBackupFile(name) {
  if (typeof name !== 'string' || !name || isAbsolute(name)) return false;
  const parts = name.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..');
}

function applyBackfillToFormalState(statePath, patch) {
  const rawText = readFileSync(statePath, 'utf8');
  const raw = JSON.parse(rawText);
  if (!isPlainObject(raw) || !isPlainObject(raw.bodyDefinition)
    || !isPlainObject(raw.bodyDefinition.parameterFiles)) {
    throw new Error(`Body state ${statePath} has no bodyDefinition.parameterFiles`);
  }
  const originalDefinition = structuredClone(raw.bodyDefinition);
  const originalFiles = originalDefinition.parameterFiles;
  const originalOverrides = originalDefinition.parameters;
  const files = raw.bodyDefinition.parameterFiles;
  for (const [fileRef, additions] of Object.entries(patch)) {
    if (!isPlainObject(additions)) throw new Error(`Invalid backfill patch for ${fileRef}`);
    if (!isPlainObject(files[fileRef])) {
      throw new Error(`Cannot backfill missing frozen parameter file ${fileRef}`);
    }
    const target = files[fileRef];
    for (const [id, value] of Object.entries(additions)) {
      if (Object.hasOwn(target, id)) {
        throw new Error(`Refusing to overwrite frozen parameter ${fileRef}:${id}`);
      }
      if (value === null) {
        throw new Error(`Refusing to backfill null/unset parameter ${fileRef}:${id}`);
      }
      target[id] = value;
    }
  }
  for (const [fileRef, values] of Object.entries(originalFiles)) {
    if (!isPlainObject(files[fileRef])) {
      throw new Error(`Backfill removed frozen parameter file ${fileRef}`);
    }
    for (const [id, value] of Object.entries(values)) {
      if (!Object.hasOwn(files[fileRef], id)
        || !isDeepStrictEqual(files[fileRef][id], value)) {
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
    throw new Error('Backfill changed fields other than bodyDefinition.parameterFiles');
  }
  writeFileAtomic(statePath, `${JSON.stringify(raw, null, 2)}\n`);
  return raw.bodyDefinition;
}

function findNestedValue(entry, keys) {
  if (!isPlainObject(entry)) return undefined;
  for (const key of keys) {
    if (entry[key] !== undefined) return entry[key];
  }
  for (const nestedKey of ['health', 'status', 'state', 'schema', 'assembly', 'gateway']) {
    const nested = entry[nestedKey];
    if (isPlainObject(nested)) {
      for (const key of keys) {
        if (nested[key] !== undefined) return nested[key];
      }
    }
  }
  return undefined;
}

function readFormalCheckpointSummary(statePath) {
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'));
    if (!isPlainObject(raw)) return null;
    return {
      checkpointVersion: raw.schemaVersion ?? null,
      assemblyKind: raw.bodyDefinition ? 'v3-checkpoint' : 'manifest',
      moduleIds: Array.isArray(raw.bodyDefinition?.moduleIds) ? [...raw.bodyDefinition.moduleIds] : [],
      simulatedSeconds: raw.snapshot?.simulatedSeconds ?? null,
      pendingActionIds: Array.isArray(raw.pendingActionIds) ? [...raw.pendingActionIds] : [],
    };
  } catch {
    return null;
  }
}

function buildBodySnapshot(entry, stateSpecsById) {
  const bodyId = entry?.bodyId ?? entry?.id ?? null;
  let formal = null;
  if (bodyId !== null && stateSpecsById.has(bodyId)) {
    formal = readFormalCheckpointSummary(stateSpecsById.get(bodyId).statePath);
  }
  const checkpointVersion = findNestedValue(entry, ['checkpointVersion']) ?? formal?.checkpointVersion ?? null;
  const assemblyKind = findNestedValue(entry, ['assemblyKind', 'sourceKind']) ?? formal?.assemblyKind ?? null;
  const moduleIdsRaw = findNestedValue(entry, ['moduleIds']);
  const moduleIds = Array.isArray(moduleIdsRaw) ? [...moduleIdsRaw] : (formal?.moduleIds ?? []);
  const simulatedSeconds = findNestedValue(entry, ['simulatedSeconds']) ?? formal?.simulatedSeconds ?? null;
  const pendingRaw = findNestedValue(entry, ['pendingActionIds']);
  const pendingActionIds = Array.isArray(pendingRaw) ? [...pendingRaw] : (formal?.pendingActionIds ?? []);
  return {
    bodyId,
    checkpointVersion,
    assemblyKind,
    moduleIds,
    simulatedSeconds,
    pendingActionIds,
  };
}

function captureBodySnapshots(status, rootStatePath) {
  let stateSpecs = [];
  try {
    stateSpecs = frameBodyStateSpecs(rootStatePath).bodies;
  } catch {
    stateSpecs = [];
  }
  const stateSpecsById = new Map(stateSpecs.map((spec) => [spec.id, spec]));
  const fromProbe = normalizeBodies(status?.bodies).map((entry) => buildBodySnapshot(entry, stateSpecsById));
  if (fromProbe.length > 0) return fromProbe;
  return stateSpecs.map((spec) => ({
    bodyId: spec.id,
    ...(readFormalCheckpointSummary(spec.statePath) ?? {
      checkpointVersion: null,
      assemblyKind: null,
      moduleIds: [],
      simulatedSeconds: null,
      pendingActionIds: [],
    }),
  }));
}

function compareBodySnapshots(before, after) {
  const afterById = new Map(after.map((entry) => [entry.bodyId, entry]));
  return before.map((beforeEntry) => {
    const afterEntry = afterById.get(beforeEntry.bodyId) ?? null;
    return {
      bodyId: beforeEntry.bodyId,
      before: beforeEntry,
      after: afterEntry,
      preserved: afterEntry !== null
        && isDeepStrictEqual(beforeEntry.moduleIds, afterEntry.moduleIds)
        && beforeEntry.checkpointVersion === afterEntry.checkpointVersion
        && beforeEntry.assemblyKind === afterEntry.assemblyKind,
    };
  });
}

function checkProbeCapabilities(probe, reconcileFn) {
  const problems = [];
  if (!probe) {
    return { ok: false, code: 'runtime-probe-unavailable', message: 'No running dsh-body runtime probe is registered for this instance' };
  }
  for (const method of ['freezeWrites', 'unfreezeWrites', 'isWriteFrozen', 'prepareForPluginSwap']) {
    if (typeof probe[method] !== 'function') problems.push(`probe.${method}`);
  }
  if (typeof reconcileFn !== 'function') problems.push('reconcileFn');
  if (problems.length > 0) {
    return {
      ok: false,
      code: 'runtime-probe-incomplete',
      message: `Required host capabilities are missing: ${problems.join(', ')}`,
      missing: problems,
    };
  }
  return { ok: true };
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readHttpJson(response) {
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { text, json };
}

async function verifyBodyWriteFreeze(port, probe, timeoutMs) {
  const base = `http://127.0.0.1:${port}`;
  let beforeHealth = null;
  try {
    const res = await fetchWithTimeout(`${base}/health`, { method: 'GET' }, timeoutMs);
    if (res.ok) beforeHealth = await res.json().catch(() => null);
  } catch { /* health optional */ }
  let response;
  let payload;
  try {
    response = await fetchWithTimeout(`${base}/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }, timeoutMs);
    payload = await readHttpJson(response);
  } catch (error) {
    return {
      ok: false,
      port,
      error: `Cannot reach frozen body gateway at ${base}: ${formatError(error)}`,
    };
  }
  const json = payload.json;
  const frozenMarker = response.status === 503 && (
    json?.code === 'DSH_WRITE_FROZEN'
    || json?.error === 'DSH_WRITE_FROZEN'
    || (typeof json?.error === 'string' && json.error.includes('DSH_WRITE_FROZEN'))
    || payload.text.includes('DSH_WRITE_FROZEN')
  );
  let probeFrozen = false;
  try { probeFrozen = probe.isWriteFrozen() === true; } catch { probeFrozen = false; }
  if (!frozenMarker || !probeFrozen) {
    return {
      ok: false,
      port,
      statusCode: response.status,
      body: json ?? payload.text,
      probeFrozen,
      error: `Write freeze verification failed for port ${port}: status=${response.status}, probeFrozen=${probeFrozen}`,
    };
  }
  let afterHealth = null;
  try {
    const res = await fetchWithTimeout(`${base}/health`, { method: 'GET' }, timeoutMs);
    if (res.ok) afterHealth = await res.json().catch(() => null);
  } catch { /* health optional */ }
  if (beforeHealth && afterHealth
    && Number.isSafeInteger(beforeHealth.pendingActions)
    && Number.isSafeInteger(afterHealth.pendingActions)
    && beforeHealth.pendingActions !== afterHealth.pendingActions) {
    return {
      ok: false,
      port,
      statusCode: response.status,
      error: `Write probe changed pending action count on port ${port}: ${beforeHealth.pendingActions} -> ${afterHealth.pendingActions}`,
    };
  }
  return {
    ok: true,
    port,
    statusCode: response.status,
    code: json?.code ?? 'DSH_WRITE_FROZEN',
    probeFrozen,
  };
}

function readReconcileEvidence(recon) {
  return {
    restartReason: recon?.restartReason ?? null,
    pending: Array.isArray(recon?.pending) ? recon.pending : [],
    warnings: Array.isArray(recon?.warnings) ? recon.warnings : [],
  };
}

function bodySnapshotsForResponse(snapshots) {
  return snapshots.map((entry) => ({ ...entry }));
}

function cloneJsonSafe(value) {
  if (value === undefined) return null;
  try {
    return structuredClone(value);
  } catch {
    return null;
  }
}

/**
 * Transactional coordinator for a single DSH instance. It never imports the
 * dsh-body plugin; it only talks to the in-process worker-core via the two
 * documented global symbols and to the host via the injected reconcileFn.
 */
export class UpdateCoordinator {
  constructor({
    dshHome = null,
    profileDir = null,
    pluginsDir = null,
    rootStatePath = null,
    updaterHome = null,
    reconcileFn = null,
    hmr = null,
    now = Date.now,
    logger = console,
    preflightRunner = null,
    httpProbeTimeoutMs = 5000,
  } = {}) {
    const resolvedDshHome = dshHome ? resolve(dshHome) : null;
    this.dshHome = resolvedDshHome;
    this.profileDir = profileDir ? resolve(profileDir) : null;
    this.pluginsDir = resolve(pluginsDir ?? join(resolvedDshHome ?? '', 'plugins'));
    this.rootStatePath = resolve(rootStatePath ?? join(resolvedDshHome ?? '', 'dsh-body', 'body-state.json'));
    this.updaterHome = resolve(updaterHome ?? join(resolvedDshHome ?? '', 'dsh-body-updater'));
    this.statePath = join(this.updaterHome, 'state.json');
    this.now = typeof now === 'function' ? now : Date.now;
    this.logger = logger;
    this.preflightRunner = preflightRunner;
    this.httpProbeTimeoutMs = httpProbeTimeoutMs;
    if (typeof reconcileFn === 'function') {
      this.reconcileFn = reconcileFn;
    } else if (hmr && typeof hmr.reconcileProfile === 'function') {
      this.reconcileFn = (ids) => {
        if (typeof hmr.runExclusive === 'function') {
          return hmr.runExclusive(() => hmr.reconcileProfile(ids));
        }
        return hmr.reconcileProfile(ids);
      };
    } else {
      this.reconcileFn = null;
    }
    this.state = loadStateFile(this.statePath);
    this._inFlight = new Map();
  }

  _persist() {
    writeJsonAtomic(this.statePath, this.state);
  }

  _recordOperation(opId, result) {
    if (!isValidOperationId(opId)) return;
    const operations = { ...this.state.operations };
    delete operations[opId];
    operations[opId] = result;
    const keys = Object.keys(operations);
    while (keys.length > MAX_OPERATIONS) {
      const oldest = keys.shift();
      delete operations[oldest];
    }
    this.state.operations = operations;
  }

  _clearGate() {
    try {
      delete globalThis[UPDATE_GATE_KEY];
      return true;
    } catch {
      globalThis[UPDATE_GATE_KEY] = { frozen: false };
      return false;
    }
  }

  _releaseGate() {
    globalThis[UPDATE_GATE_KEY] = { frozen: false };
  }

  _makeOperationResult(report, extra = {}) {
    return {
      ...report,
      ...extra,
      lastReload: report,
    };
  }

  _completeRejected(opId, bundleId, reason, blockers, extra = {}) {
    const atMs = this.now();
    const report = {
      ok: false,
      outcome: 'rejected',
      opId,
      bundleId,
      reason,
      atMs,
      completedAtMs: atMs,
      blockers: blockers ?? [],
      ...extra,
    };
    const result = this._makeOperationResult(report);
    this.state.activeTransaction = null;
    this.state.lastReload = report;
    this._recordOperation(opId, result);
    this._persist();
    return result;
  }

  /**
   * Recover a transaction left behind by a crashed host process. Called on
   * plugin startup; idempotent.
   */
  recoverInterruptedState() {
    this.state = loadStateFile(this.statePath);
    const gateWasSet = globalThis[UPDATE_GATE_KEY] !== undefined;
    this._clearGate();
    const transaction = this.state.activeTransaction;
    if (!isPlainObject(transaction)) {
      return {
        recovered: false,
        restoredPlugin: false,
        restoredArchives: [],
        transaction: null,
        gateWasSet,
      };
    }
    const opId = typeof transaction.opId === 'string' ? transaction.opId : null;
    const bundleId = typeof transaction.bundleId === 'string' ? transaction.bundleId : null;
    const pluginPath = join(this.pluginsDir, 'dsh-body');
    const backupRoot = transaction.backupRoot
      ? resolve(transaction.backupRoot)
      : (opId ? join(this.updaterHome, 'backups', opId) : null);
    const archiveCandidates = [
      transaction.pluginPrevPath,
      transaction.prevTemp,
      backupRoot ? join(backupRoot, 'plugin-prev') : null,
      backupRoot ? join(backupRoot, 'plugin-old') : null,
      opId ? join(this.pluginsDir, `.dsh-body.prev-${opId}`) : null,
    ].filter((candidate) => typeof candidate === 'string' && candidate)
      .map((candidate) => resolve(candidate));
    const archivedDir = transaction.archivesDir
      ? resolve(transaction.archivesDir)
      : (backupRoot ? join(backupRoot, 'archives') : null);

    let restoredPlugin = false;
    let restoredArchives = [];
    const errors = [];
    const missingCurrent = lstatIfExists(pluginPath) === null;
    if (missingCurrent) {
      const oldDir = archiveCandidates.find((candidate) => lstatIfExists(candidate) !== null);
      if (oldDir) {
        try {
          mkdirSync(dirname(pluginPath), { recursive: true });
          renameSync(oldDir, pluginPath);
          restoredPlugin = true;
          try { utimesRecursive(pluginPath, new Date()); } catch { /* best effort */ }
        } catch (error) {
          errors.push(`Could not restore plugin directory: ${formatError(error)}`);
        }
      }
    }
    if (archivedDir && isDirectory(archivedDir)) {
      try {
        restoredArchives = restoreArchiveIndex(archivedDir, transaction.archives);
      } catch (error) {
        errors.push(`Could not restore rollback archives: ${formatError(error)}`);
      }
    }
    const staged = opId ? join(this.pluginsDir, `.dsh-body.staged-${opId}`) : null;
    if (staged) removePath(staged);

    const recoveredAtMs = this.now();
    const aborted = {
      ...transaction,
      status: 'aborted-by-crash',
      outcome: 'aborted-by-crash',
      ok: false,
      recoveredAtMs,
      restoredPlugin,
      restoredArchives,
      errors,
    };
    const report = {
      ok: false,
      outcome: 'aborted-by-crash',
      status: 'aborted-by-crash',
      opId,
      bundleId,
      reason: 'interrupted-transaction-recovered',
      atMs: recoveredAtMs,
      completedAtMs: recoveredAtMs,
      originalPhase: transaction.phase ?? null,
      restoredPlugin,
      restoredArchives,
      errors,
      blockers: [],
    };
    const result = this._makeOperationResult(report, {
      status: 'aborted-by-crash',
      recoveredAtMs,
      restoredPlugin,
      restoredArchives,
      errors,
      transaction: aborted,
    });
    this.state.activeTransaction = null;
    this.state.lastReload = report;
    if (opId) this._recordOperation(opId, result);
    this._persist();
    return {
      recovered: true,
      restoredPlugin,
      restoredArchives,
      errors,
      transaction: aborted,
      result,
      gateWasSet,
    };
  }

  getStatus() {
    const probe = findRuntimeProbe(this.rootStatePath);
    let running = { loaded: false };
    if (probe) {
      const status = readProbeStatusSync(probe);
      running = {
        loaded: true,
        buildInfo: status?.buildInfo ?? normalizeBuildInfo(probe.buildInfo),
        generationId: status?.generationId ?? probe.generationId ?? null,
        bootedAtMs: status?.bootedAtMs ?? probe.bootedAtMs ?? null,
        writeFrozen: Boolean(status?.writeFrozen),
        writeFreezeReason: status?.writeFreezeReason ?? null,
        bodies: status?.bodies ?? [],
        bootFailures: status?.bootFailures ?? [],
        ...(Array.isArray(status?.configuredBodyIds) ? { configuredBodyIds: status.configuredBodyIds } : {}),
        ...(status?.getStatusError ? { statusError: status.getStatusError } : {}),
      };
    }
    let stagedBundles = [];
    try {
      stagedBundles = listStagedBundles(this.updaterHome);
    } catch (error) {
      stagedBundles = [];
    }
    return {
      hostPid: process.pid,
      running,
      installed: readInstalledInfo(this.pluginsDir),
      stagedBundles,
      activeTransaction: this.state.activeTransaction,
      lastReload: this.state.lastReload,
      updateGate: globalThis[UPDATE_GATE_KEY] ?? null,
    };
  }

  async runPreflight({ bundleId, allowBackfill = false } = {}) {
    if (typeof this.preflightRunner === 'function') {
      return this.preflightRunner({ bundleId, allowBackfill: Boolean(allowBackfill) });
    }
    return runOfflinePreflight({
      updaterHome: this.updaterHome,
      dshHome: this.dshHome,
      pluginsDir: this.pluginsDir,
      rootStatePath: this.rootStatePath,
      bundleId,
      allowBackfill: Boolean(allowBackfill),
    });
  }

  _inProgressResult(opId, bundleId, activeOpId) {
    const message = `Another update transaction is in progress (opId: ${activeOpId ?? 'unknown'})`;
    return {
      ok: false,
      outcome: 'rejected',
      statusCode: 409,
      reason: 'update-in-progress',
      error: {
        code: 'update-in-progress',
        message,
        details: { activeOpId: activeOpId ?? null },
      },
      blockers: [{ code: 'update-in-progress', message, activeOpId: activeOpId ?? null }],
      opId: opId ?? null,
      bundleId: bundleId ?? null,
      atMs: this.now(),
    };
  }

  _checkInstallFormForUpdate({ importBaseline = false } = {}) {
    const pluginPath = join(this.pluginsDir, 'dsh-body');
    const st = lstatIfExists(pluginPath);
    if (!st) {
      return {
        ok: false,
        blocker: {
          code: 'plugin-not-installed',
          message: `Installed plugin directory does not exist: ${pluginPath}`,
        },
      };
    }
    if (st.isSymbolicLink()) {
      if (importBaseline) return { ok: true, form: 'symlink', importBaseline: true };
      return {
        ok: false,
        form: 'symlink',
        blocker: {
          code: 'shared-or-symlink-install',
          message: 'Symbolic-link installs are refused by regular updates; rerun with --import-baseline for explicit one-time baseline import',
        },
      };
    }
    if (!st.isDirectory()) {
      return {
        ok: false,
        blocker: {
          code: 'shared-or-symlink-install',
          message: `Unsupported plugin install form at ${pluginPath}`,
        },
      };
    }
    const unexpected = findUnexpectedSymlinks(pluginPath);
    if (unexpected.length > 0) {
      return {
        ok: false,
        form: 'managed-directory',
        blockers: [{
          code: 'shared-or-symlink-install',
          message: `Plugin directory contains non-managed shared symlinks: ${unexpected.join(', ')}`,
          symlinks: unexpected,
        }],
      };
    }
    return { ok: true, form: 'managed-directory' };
  }

  runUpdate(args = {}) {
    const opId = args?.opId;
    const bundleId = args?.bundleId;
    if (!isValidOperationId(opId)) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        reason: 'invalid-op-id',
        error: { code: 'invalid-op-id', message: 'opId must be a nonempty path-free string', details: {} },
        blockers: [{ code: 'invalid-op-id', message: 'opId must be a nonempty path-free string' }],
      });
    }
    if (typeof bundleId !== 'string' || !bundleId) {
      const result = this._completeRejected(opId, bundleId ?? null, 'invalid-bundle-id', [{
        code: 'invalid-bundle-id',
        message: 'bundleId is required',
      }]);
      return Promise.resolve(result);
    }
    if (this._inFlight.has(opId)) return this._inFlight.get(opId);
    if (Object.hasOwn(this.state.operations, opId)) {
      return Promise.resolve(this.state.operations[opId]);
    }
    if (this._inFlight.size > 0) {
      const activeOpId = this._inFlight.keys().next().value;
      return Promise.resolve(this._inProgressResult(opId, bundleId, activeOpId));
    }
    if (this.state.activeTransaction && this.state.activeTransaction.opId !== opId) {
      return Promise.resolve(this._inProgressResult(opId, bundleId, this.state.activeTransaction.opId ?? null));
    }
    const promise = this._runUpdateImpl({
      opId,
      bundleId,
      allowBackfill: args?.allowBackfill === true,
      importBaseline: args?.importBaseline === true,
    }).finally(() => {
      if (this._inFlight.get(opId) === promise) this._inFlight.delete(opId);
    });
    this._inFlight.set(opId, promise);
    return promise;
  }

  async _runUpdateImpl({ opId, bundleId, allowBackfill, importBaseline }) {
    const startedAtMs = this.now();
    const pluginPath = join(this.pluginsDir, 'dsh-body');
    const backupRoot = join(this.updaterHome, 'backups', opId);
    const archivesDir = join(backupRoot, 'archives');
    const verified = verifyStagedBundle(this.updaterHome, bundleId);
    const installCheck = this._checkInstallFormForUpdate({ importBaseline });
    if (!verified.ok) {
      return this._completeRejected(opId, bundleId, 'invalid-staged-bundle', [{
        code: 'invalid-staged-bundle',
        message: verified.error ?? 'Staged bundle verification failed',
      }], { preflight: null });
    }
    if (!installCheck.ok) {
      return this._completeRejected(
        opId,
        bundleId,
        installCheck.blocker?.code ?? 'shared-or-symlink-install',
        installCheck.blockers ?? [installCheck.blocker],
        { installForm: installCheck.form ?? null },
      );
    }
    const targetBuildInfo = {
      packageName: verified.manifest.packageName,
      packageVersion: verified.manifest.packageVersion,
      ...(verified.manifest.gitCommit ? { gitCommit: verified.manifest.gitCommit } : {}),
    };
    let transaction = {
      opId,
      bundleId,
      phase: 'preflight',
      startedAtMs,
      updatedAtMs: startedAtMs,
      allowBackfill,
      importBaseline,
      fromBuildInfo: null,
      toBuildInfo: targetBuildInfo,
      backupRoot,
      archivesDir,
      pluginPath,
      archives: [],
      pluginPrevPath: join(backupRoot, 'plugin-prev'),
    };
    this.state.activeTransaction = transaction;
    this._persist();
    const updateTxn = (patch = {}) => {
      transaction = { ...transaction, ...patch, updatedAtMs: this.now() };
      this.state.activeTransaction = transaction;
      this._persist();
    };

    let preflight;
    try {
      preflight = await this.runPreflight({ bundleId, allowBackfill });
    } catch (error) {
      preflight = {
        ok: false,
        blockers: [{ code: 'preflight-failed', message: formatError(error) }],
        warnings: [],
        candidateBuildInfo: targetBuildInfo,
        bodies: [],
      };
    }
    if (!isPlainObject(preflight)) {
      preflight = {
        ok: false,
        blockers: [{ code: 'preflight-failed', message: 'Preflight returned no report' }],
        warnings: [],
        candidateBuildInfo: targetBuildInfo,
        bodies: [],
      };
    }
    if (!preflight.ok) {
      return this._completeRejected(
        opId,
        bundleId,
        'preflight-failed',
        preflight.blockers ?? [],
        {
          preflight,
          backfillableMissingKeys: flattenBackfillableKeys(preflight),
          fromBuildInfo: readInstalledInfo(this.pluginsDir).installedBuildInfo,
          toBuildInfo: targetBuildInfo,
        },
      );
    }

    const probe = findRuntimeProbe(this.rootStatePath);
    const capability = checkProbeCapabilities(probe, this.reconcileFn);
    if (!capability.ok) {
      return this._completeRejected(opId, bundleId, capability.code, [{
        code: capability.code,
        message: capability.message,
        ...(capability.missing ? { missing: capability.missing } : {}),
      }], { preflight, toBuildInfo: targetBuildInfo });
    }
    const prevStatus = await readProbeStatus(probe);
    const fromBuildInfo = normalizeBuildInfo(probe.buildInfo ?? prevStatus?.buildInfo);
    if (!fromBuildInfo) {
      return this._completeRejected(opId, bundleId, 'runtime-probe-incomplete', [{
        code: 'runtime-probe-incomplete',
        message: 'Running runtime probe did not expose buildInfo',
      }], { preflight, toBuildInfo: targetBuildInfo });
    }
    const prevGenerationId = probe.generationId ?? prevStatus?.generationId ?? null;
    const beforeBodies = captureBodySnapshots(prevStatus, this.rootStatePath);
    let stateSpecs;
    try {
      stateSpecs = frameBodyStateSpecs(this.rootStatePath);
    } catch (error) {
      return this._completeRejected(opId, bundleId, 'invalid-bodies-config', [{
        code: 'invalid-bodies-config',
        message: formatError(error),
      }], { preflight, fromBuildInfo, toBuildInfo: targetBuildInfo });
    }
    updateTxn({
      phase: 'preflight-passed',
      fromBuildInfo,
      prevGenerationId,
      beforeBodies,
    });

    // Step 2: freeze every write entry via both the in-process gate and probe.
    const gate = {
      frozen: true,
      opId,
      reason: UPDATE_FREEZE_REASON,
      sinceMs: this.now(),
    };
    globalThis[UPDATE_GATE_KEY] = gate;
    let frozen = false;
    updateTxn({ phase: 'freezing' });
    try {
      await probe.freezeWrites(UPDATE_FREEZE_REASON);
      frozen = true;
    } catch (error) {
      this._releaseGate();
      try { await probe.unfreezeWrites(); } catch { /* ignore */ }
      return this._completeRejected(opId, bundleId, 'write-freeze-failed', [{
        code: 'write-freeze-failed',
        message: `Could not freeze writes: ${formatError(error)}`,
      }], { preflight, fromBuildInfo, toBuildInfo: targetBuildInfo });
    }
    let probeFrozen = false;
    try { probeFrozen = probe.isWriteFrozen() === true; } catch { probeFrozen = false; }
    if (!probeFrozen) {
      this._releaseGate();
      try { await probe.unfreezeWrites(); } catch { /* ignore */ }
      return this._completeRejected(opId, bundleId, 'write-freeze-failed', [{
        code: 'write-freeze-failed',
        message: 'probe.isWriteFrozen() stayed false after freezeWrites()',
      }], { preflight, fromBuildInfo, toBuildInfo: targetBuildInfo });
    }
    const activeBodiesWithPort = normalizeBodies(prevStatus?.bodies)
      .filter((entry) => {
        const active = entry.active === true || (entry.active === undefined && entry.ready === true);
        const port = entry.port;
        return active && Number.isInteger(port) && port > 0;
      });
    const seenPorts = new Set();
    const httpChecks = [];
    for (const bodyEntry of activeBodiesWithPort) {
      if (seenPorts.has(bodyEntry.port)) continue;
      seenPorts.add(bodyEntry.port);
      const check = await verifyBodyWriteFreeze(bodyEntry.port, probe, this.httpProbeTimeoutMs);
      httpChecks.push(check);
      if (!check.ok) {
        this._releaseGate();
        try { await probe.unfreezeWrites(); } catch { /* ignore */ }
        return this._completeRejected(opId, bundleId, 'write-freeze-verification-failed', [{
          code: 'write-freeze-verification-failed',
          message: check.error ?? `Write freeze verification failed on port ${bodyEntry.port}`,
          port: check.port,
          statusCode: check.statusCode ?? null,
          probeFrozen: check.probeFrozen ?? null,
        }], {
          preflight,
          fromBuildInfo,
          toBuildInfo: targetBuildInfo,
          httpChecks,
        });
      }
    }
    updateTxn({ phase: 'writes-frozen', httpChecks });

    // Step 3: stop the old workers, HTTP listeners and state-owner locks.
    updateTxn({ phase: 'stopping' });
    try {
      await probe.prepareForPluginSwap();
    } catch (error) {
      let restarted = false;
      let restartError = null;
      try {
        await this.reconcileFn(['dsh-body']);
        restarted = true;
      } catch (reconcileError) {
        restartError = formatError(reconcileError);
      }
      const recoveredProbe = findRuntimeProbe(this.rootStatePath);
      this._releaseGate();
      if (recoveredProbe && typeof recoveredProbe.unfreezeWrites === 'function') {
        try { await recoveredProbe.unfreezeWrites(); } catch { /* ignore */ }
      }
      return this._completeRejected(opId, bundleId, 'prepare-for-swap-failed', [{
        code: 'prepare-for-swap-failed',
        message: `Could not stop old plugin for swap: ${formatError(error)}`,
        restarted,
        ...(restartError ? { restartError } : {}),
      }], { preflight, fromBuildInfo, toBuildInfo: targetBuildInfo });
    }

    let backupIndex = null;
    let oldPluginMoved = false;
    let newPluginSwapped = false;
    let prevFinalPath = null;
    let backfilledAny = false;
    let recheck = null;
    let stagedDir = null;
    let currentProbe = probe;

    const restoredOldFromBackup = async (failure) => {
      const errors = [];
      const restoredArchives = [];
      let restoredPlugin = false;
      let pluginFailedPath = null;
      // Stop partially started new plugin if a new probe is active.
      try {
        const activeProbe = findRuntimeProbe(this.rootStatePath);
        if (activeProbe && activeProbe !== probe && typeof activeProbe.prepareForPluginSwap === 'function') {
          try { await activeProbe.prepareForPluginSwap(); } catch (error) {
            errors.push(`Stopping failed new plugin: ${formatError(error)}`);
          }
        }
      } catch (error) {
        errors.push(`Stopping failed new plugin: ${formatError(error)}`);
      }
      // Restore archives (consistent old states, including bodies.json).
      try {
        restoredArchives.push(...restoreArchiveIndex(archivesDir, transaction.archives));
      } catch (error) {
        errors.push(`Restoring archives: ${formatError(error)}`);
      }
      // Swap code back.
      try {
        if (oldPluginMoved) {
          if (lstatIfExists(pluginPath) !== null) {
            mkdirSync(backupRoot, { recursive: true });
            pluginFailedPath = join(backupRoot, 'plugin-failed');
            removePath(pluginFailedPath);
            renameSync(pluginPath, pluginFailedPath);
          }
          const candidates = [
            prevFinalPath,
            transaction.prevTemp,
            join(backupRoot, 'plugin-prev'),
            join(this.pluginsDir, `.dsh-body.prev-${opId}`),
            prevFinalPath ? join(this.pluginsDir, `.dsh-body.prev-${opId}`) : null,
          ].filter((candidate) => typeof candidate === 'string' && candidate);
          const oldPath = [...new Set(candidates.map((candidate) => resolve(candidate)))]
            .find((candidate) => lstatIfExists(candidate) !== null);
          if (!oldPath) {
            errors.push('Old plugin backup directory could not be found for rollback');
          } else if (lstatIfExists(pluginPath) === null) {
            renameSync(oldPath, pluginPath);
            restoredPlugin = true;
            try { utimesRecursive(pluginPath, new Date()); } catch { /* best effort */ }
          }
        } else if (lstatIfExists(pluginPath) === null) {
          // Failure between moving old away and moving new in.
          const oldPath = [...new Set([
            prevFinalPath,
            transaction.prevTemp,
            join(backupRoot, 'plugin-prev'),
            join(this.pluginsDir, `.dsh-body.prev-${opId}`),
          ].filter(Boolean))].map((candidate) => resolve(candidate))
            .find((candidate) => lstatIfExists(candidate) !== null);
          if (oldPath) {
            renameSync(oldPath, pluginPath);
            restoredPlugin = true;
            try { utimesRecursive(pluginPath, new Date()); } catch { /* best effort */ }
          }
        } else {
          restoredPlugin = true;
        }
      } catch (error) {
        errors.push(`Restoring old plugin directory: ${formatError(error)}`);
      }
      // Reload old code and verify.
      let rollbackReconcile = null;
      let restoredProbe = null;
      let restoredStatus = null;
      try {
        rollbackReconcile = await this.reconcileFn(['dsh-body']);
      } catch (error) {
        errors.push(`Reconcile old code failed: ${formatError(error)}`);
      }
      restoredProbe = findRuntimeProbe(this.rootStatePath);
      if (restoredProbe) {
        restoredStatus = await readProbeStatus(restoredProbe);
        if (!buildInfoMatches(restoredProbe.buildInfo ?? restoredStatus?.buildInfo, fromBuildInfo)) {
          errors.push('Restored probe buildInfo does not match the previous running build');
        }
        if ((restoredStatus?.bootFailures ?? []).length > 0) {
          errors.push(`Restored plugin still has ${restoredStatus.bootFailures.length} boot failure(s)`);
        }
      } else {
        errors.push('Restored runtime probe is not available');
      }
      this._releaseGate();
      if (restoredProbe && typeof restoredProbe.unfreezeWrites === 'function') {
        try { await restoredProbe.unfreezeWrites(); } catch (error) {
          errors.push(`Unfreezing restored plugin: ${formatError(error)}`);
        }
      }
      const rollbackOk = errors.length === 0;
      const failureStage = failure.stage ?? transaction.phase ?? 'update';
      const report = {
        ok: false,
        outcome: 'rolled-back',
        ...(rollbackOk ? {} : { status: 'rollback-failed' }),
        opId,
        bundleId,
        reason: failure.code ?? 'update-failed',
        atMs: startedAtMs,
        completedAtMs: this.now(),
        failureStage,
        error: {
          code: failure.code ?? 'update-failed',
          message: failure.message ?? String(failure),
          details: failure.details ?? {},
        },
        blockers: failure.blockers ?? [{
          code: failure.code ?? 'update-failed',
          message: failure.message ?? String(failure),
          stage: failureStage,
        }],
        fromBuildInfo,
        toBuildInfo: targetBuildInfo,
        preflight,
        recheck,
        rollback: {
          ok: rollbackOk,
          restoredPlugin,
          restoredArchives,
          pluginFailedPath,
          errors,
          reconcile: summarizeReconcile(rollbackReconcile),
          restoredProbe: restoredProbe ? {
            buildInfo: normalizeBuildInfo(restoredProbe.buildInfo ?? restoredStatus?.buildInfo),
            generationId: restoredProbe.generationId ?? restoredStatus?.generationId ?? null,
            bootFailures: restoredStatus?.bootFailures ?? [],
          } : null,
        },
        beforeBodies: bodySnapshotsForResponse(beforeBodies),
        backfilled: backfilledAny,
      };
      const result = this._makeOperationResult(report);
      this.state.activeTransaction = null;
      this.state.lastReload = report;
      this._recordOperation(opId, result);
      this._persist();
      return result;
    };

    try {
      // Step 4a: consistent archive backup after the old plugin is fully stopped.
      updateTxn({ phase: 'backup' });
      mkdirSync(archivesDir, { recursive: true });
      try {
        backupIndex = archiveEntriesForBodies(this.rootStatePath, backupRoot, archivesDir);
      } catch (error) {
        const message = formatError(error);
        throw new UpdateStepError(
          /Invalid bodies\.json/i.test(message) ? 'invalid-bodies-config' : 'backup-failed',
          `Could not archive body states: ${message}`,
          { stage: 'backup' },
        );
      }
      updateTxn({
        phase: 'backup-complete',
        archives: backupIndex.files,
      });

      // Step 4b: re-run offline preflight on the post-stop snapshot.
      updateTxn({ phase: 'rechecking' });
      try {
        recheck = await this.runPreflight({ bundleId, allowBackfill });
      } catch (error) {
        recheck = {
          ok: false,
          blockers: [{ code: 'preflight-failed', message: formatError(error) }],
          warnings: [],
          candidateBuildInfo: targetBuildInfo,
          bodies: [],
        };
      }
      if (!recheck || recheck.ok !== true) {
        let restartReconcile = null;
        const restartErrors = [];
        try {
          restartReconcile = await this.reconcileFn(['dsh-body']);
        } catch (error) {
          restartErrors.push(`Reconcile old code failed: ${formatError(error)}`);
        }
        const restoredProbe = findRuntimeProbe(this.rootStatePath);
        let restoredStatus = null;
        if (restoredProbe) {
          try { restoredStatus = await readProbeStatus(restoredProbe); } catch { /* ignore */ }
        }
        this._releaseGate();
        if (restoredProbe && typeof restoredProbe.unfreezeWrites === 'function') {
          try { await restoredProbe.unfreezeWrites(); } catch (error) {
            restartErrors.push(`Unfreezing old plugin: ${formatError(error)}`);
          }
        }
        return this._completeRejected(
          opId,
          bundleId,
          'post-stop-preflight-failed',
          recheck?.blockers ?? [],
          {
            preflight,
            recheck,
            fromBuildInfo,
            toBuildInfo: targetBuildInfo,
            backfillableMissingKeys: flattenBackfillableKeys(recheck),
            restart: {
              reconciled: restartErrors.length === 0,
              errors: restartErrors,
              reconcile: summarizeReconcile(restartReconcile),
              buildInfo: restoredProbe ? normalizeBuildInfo(restoredProbe.buildInfo ?? restoredStatus?.buildInfo) : null,
              bootFailures: restoredStatus?.bootFailures ?? [],
            },
          },
        );
      }

      // Step 4c: controlled backfill on formal states when explicitly allowed.
      if (allowBackfill) {
        const patchBodies = (recheck.bodies ?? []).filter((body) => (
          isPlainObject(body.backfillPatch) && Object.keys(body.backfillPatch).length > 0
        ));
        if (patchBodies.length > 0) {
          updateTxn({ phase: 'backfilling' });
          const stateById = new Map(stateSpecs.bodies.map((body) => [body.id, body]));
          for (const bodyPatch of patchBodies) {
            const spec = stateById.get(bodyPatch.bodyId)
              ?? { id: bodyPatch.bodyId, statePath: bodyPatch.statePath };
            if (!spec?.statePath || !statIfExists(spec.statePath)?.isFile()) {
              throw new UpdateStepError('backfill-failed', `Cannot backfill missing body state for ${bodyPatch.bodyId}`);
            }
            applyBackfillToFormalState(spec.statePath, bodyPatch.backfillPatch);
            backfilledAny = true;
          }
          updateTxn({ phase: 'backfilled', backfilled: true });
        }
      }

      // Step 4d: build the staged managed plugin directory.
      updateTxn({ phase: 'staging-plugin' });
      stagedDir = join(this.pluginsDir, `.dsh-body.staged-${opId}`);
      removePath(stagedDir);
      mkdirSync(stagedDir, { recursive: true });
      copyDirectoryDereference(verified.bundleDir, stagedDir, {
        filter: (rel) => !isDlcPath(rel),
      });
      const dlcDeploy = inspectDlcForDeploy(this.pluginsDir, pluginPath);
      if (dlcDeploy.needed) {
        if (!dlcDeploy.dlcPresent) {
          throw new UpdateStepError('dlc-link-broken', `NSFW DLC directory is missing: ${dlcDeploy.dlcDir}`);
        }
        if (!statIfExists(join(dlcDeploy.dlcDir, 'body-modules-nsfw.json'))?.isFile()
          || !isDirectory(join(dlcDeploy.dlcDir, 'organs', 'human-organs', 'sexual-response'))) {
          throw new UpdateStepError('dlc-link-broken', 'NSFW DLC manifest or organs/human-organs/sexual-response is missing');
        }
        ensureDlcSupportLinks(dlcDeploy.dlcDir);
        const stagedManifestLink = join(stagedDir, 'body-modules-nsfw.json');
        const stagedSexualLink = join(stagedDir, 'organs', 'human-organs', 'sexual-response');
        removePath(stagedManifestLink);
        removePath(stagedSexualLink);
        symlinkSync('../dsh-body-nsfw/body-modules-nsfw.json', stagedManifestLink);
        mkdirSync(dirname(stagedSexualLink), { recursive: true });
        symlinkSync('../../../dsh-body-nsfw/organs/human-organs/sexual-response', stagedSexualLink);
        if (!statIfExists(stagedManifestLink)?.isFile() || !isDirectory(stagedSexualLink)) {
          throw new UpdateStepError('dlc-link-broken', 'New DLC relative links do not resolve inside the instance');
        }
      }
      utimesRecursive(stagedDir, new Date());

      // Step 4e: same-path two-step atomic rename.
      const prevTemp = join(this.pluginsDir, `.dsh-body.prev-${opId}`);
      removePath(prevTemp);
      updateTxn({
        phase: 'swapping',
        stagedDir,
        prevTemp,
        oldPluginMoved: false,
        newPluginSwapped: false,
      });
      renameSync(pluginPath, prevTemp);
      oldPluginMoved = true;
      transaction = { ...transaction, oldPluginMoved: true };
      let prevArchive = join(backupRoot, 'plugin-prev');
      removePath(prevArchive);
      try {
        mkdirSync(backupRoot, { recursive: true });
        renameSync(prevTemp, prevArchive);
        prevFinalPath = prevArchive;
      } catch (error) {
        if (error?.code === 'EXDEV') {
          prevFinalPath = prevTemp;
        } else {
          throw error;
        }
      }
      updateTxn({
        phase: 'swapping',
        pluginPrevPath: prevFinalPath,
        oldPluginMoved: true,
        oldArchived: prevFinalPath === prevArchive,
      });
      renameSync(stagedDir, pluginPath);
      newPluginSwapped = true;
      stagedDir = null;
      updateTxn({
        phase: 'swapped',
        pluginPrevPath: prevFinalPath,
        oldPluginMoved: true,
        newPluginSwapped: true,
      });

      // Step 5: trigger a host reload of dsh-body only and verify while frozen.
      updateTxn({ phase: 'reloading' });
      let recon;
      try {
        recon = await this.reconcileFn(['dsh-body']);
      } catch (error) {
        throw new UpdateStepError('reconcile-failed', `Host reconcile failed: ${formatError(error)}`, {
          stage: 'reloading',
        });
      }
      const evidence = readReconcileEvidence(recon);
      if (evidence.restartReason) {
        throw new UpdateStepError('restart-required', `Host reported restart required: ${evidence.restartReason}`, {
          stage: 'reloading',
          details: { restartReason: evidence.restartReason },
        });
      }
      if (evidence.pending.length > 0) {
        throw new UpdateStepError('pending-modules', `Host reported ${evidence.pending.length} pending module(s) requiring restart`, {
          stage: 'reloading',
          details: { pending: evidence.pending },
        });
      }
      const newProbe = findRuntimeProbe(this.rootStatePath);
      if (!newProbe) {
        throw new UpdateStepError('new-runtime-probe-missing', 'Reloaded dsh-body did not register a runtime probe', {
          stage: 'verifying',
        });
      }
      currentProbe = newProbe;
      const newStatus = await readProbeStatus(newProbe);
      const newGenerationId = newProbe.generationId ?? newStatus?.generationId ?? null;
      if (newGenerationId === null || newGenerationId === prevGenerationId) {
        throw new UpdateStepError('runtime-not-reloaded', 'Runtime probe generation did not change after reconcile', {
          stage: 'verifying',
          details: { previousGenerationId: prevGenerationId, currentGenerationId: newGenerationId },
        });
      }
      const newBuildInfo = normalizeBuildInfo(newProbe.buildInfo ?? newStatus?.buildInfo);
      if (!buildInfoMatches(newBuildInfo, targetBuildInfo)) {
        throw new UpdateStepError('running-build-mismatch', 'Running runtime buildInfo does not match the staged candidate', {
          stage: 'verifying',
          details: {
            expectedBuildInfo: targetBuildInfo,
            actualBuildInfo: newBuildInfo,
          },
        });
      }
      const bootFailures = normalizeBootFailures(newStatus?.bootFailures);
      if (bootFailures.length > 0) {
        throw new UpdateStepError('boot-failures', `Reloaded dsh-body reported ${bootFailures.length} boot failure(s)`, {
          stage: 'verifying',
          details: { bootFailures },
        });
      }
      const newBodies = normalizeBodies(newStatus?.bodies);
      const activeBodies = newBodies.filter((body) => body.active === true);
      const badBodies = activeBodies.filter((body) => (
        body.ready !== true || (body.fatalFailure ?? null) !== null
      ));
      if (badBodies.length > 0) {
        throw new UpdateStepError('body-not-ready', 'One or more active bodies are not ready or reported a fatal failure', {
          stage: 'verifying',
          details: {
            bodies: badBodies.map((body) => ({
              bodyId: body.bodyId ?? body.id ?? null,
              ready: body.ready ?? null,
              fatalFailure: body.fatalFailure ?? null,
            })),
          },
        });
      }
      // Verify every previously existing body is still represented when the probe reports bodies.
      const newBodyIds = new Set(newBodies.map((body) => body.bodyId ?? body.id));
      const missingBodies = beforeBodies
        .filter((entry) => entry.bodyId !== null && !newBodyIds.has(entry.bodyId))
        .map((entry) => entry.bodyId);
      if (beforeBodies.length > 0 && newBodies.length === 0) {
        throw new UpdateStepError('bodies-missing', 'Reloaded runtime probe reported no bodies', {
          stage: 'verifying',
        });
      }
      if (missingBodies.length > 0) {
        throw new UpdateStepError('bodies-missing', `Reloaded runtime probe is missing bodies: ${missingBodies.join(', ')}`, {
          stage: 'verifying',
          details: { missingBodies },
        });
      }
      const afterBodies = captureBodySnapshots(newStatus, this.rootStatePath);
      const bodyComparisons = compareBodySnapshots(beforeBodies, afterBodies);
      const completedAtMs = this.now();
      // Advance the persisted transaction to the release phase before releasing
      // the write gate, so a crash during unfreeze is recorded as released.
      this.state.activeTransaction = { ...transaction, phase: 'released', completedAtMs };
      this._persist();
      this._releaseGate();
      let unfreezeError = null;
      try {
        await newProbe.unfreezeWrites();
      } catch (error) {
        unfreezeError = formatError(error);
      }
      const report = {
        ok: true,
        outcome: 'succeeded',
        opId,
        bundleId,
        atMs: startedAtMs,
        completedAtMs,
        fromBuildInfo,
        toBuildInfo: targetBuildInfo,
        runningBuildInfo: newBuildInfo,
        generationId: newGenerationId,
        previousGenerationId: prevGenerationId,
        preflight,
        recheck,
        reconcile: evidence,
        bodyComparisons,
        beforeBodies: bodySnapshotsForResponse(beforeBodies),
        afterBodies: bodySnapshotsForResponse(afterBodies),
        backups: {
          root: backupRoot,
          archives: archivesDir,
          archiveFiles: backupIndex?.files ?? [],
          pluginPrevPath: prevFinalPath,
        },
        backfilled: backfilledAny,
        ...(unfreezeError ? { unfreezeError } : {}),
      };
      this.state.activeTransaction = null;
      this.state.lastReload = report;
      const result = this._makeOperationResult(report);
      this._recordOperation(opId, result);
      this._persist();
      return result;
    } catch (error) {
      const failure = errorToFailure(error, transaction.phase);
      if (!oldPluginMoved && !newPluginSwapped && !backfilledAny) {
        // Nothing on disk changed; restart the stopped old plugin and reject.
        let restartReconcile = null;
        const restartErrors = [];
        try {
          restartReconcile = await this.reconcileFn(['dsh-body']);
        } catch (reconcileError) {
          restartErrors.push(`Reconcile old code failed: ${formatError(reconcileError)}`);
        }
        const restoredProbe = findRuntimeProbe(this.rootStatePath);
        let restoredStatus = null;
        if (restoredProbe) {
          try { restoredStatus = await readProbeStatus(restoredProbe); } catch { /* ignore */ }
        }
        this._releaseGate();
        if (restoredProbe && typeof restoredProbe.unfreezeWrites === 'function') {
          try { await restoredProbe.unfreezeWrites(); } catch (unfreezeError) {
            restartErrors.push(`Unfreezing old plugin: ${formatError(unfreezeError)}`);
          }
        }
        if (stagedDir) removePath(stagedDir);
        return this._completeRejected(
          opId,
          bundleId,
          failure.code ?? 'update-failed',
          failure.blockers,
          {
            preflight,
            recheck,
            fromBuildInfo,
            toBuildInfo: targetBuildInfo,
            failureStage: failure.stage ?? transaction.phase ?? null,
            error: { code: failure.code ?? 'update-failed', message: failure.message },
            restart: {
              reconciled: restartErrors.length === 0,
              errors: restartErrors,
              reconcile: summarizeReconcile(restartReconcile),
              buildInfo: restoredProbe ? normalizeBuildInfo(restoredProbe.buildInfo ?? restoredStatus?.buildInfo) : null,
              bootFailures: restoredStatus?.bootFailures ?? [],
            },
          },
        );
      }
      return restoredOldFromBackup(failure);
    }
  }

  importBaseline(args = {}) {
    const opId = args?.opId;
    if (!isValidOperationId(opId)) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        reason: 'invalid-op-id',
        error: { code: 'invalid-op-id', message: 'opId must be a nonempty path-free string', details: {} },
        blockers: [{ code: 'invalid-op-id', message: 'opId must be a nonempty path-free string' }],
      });
    }
    if (this._inFlight.has(opId)) return this._inFlight.get(opId);
    if (Object.hasOwn(this.state.operations, opId)) {
      return Promise.resolve(this.state.operations[opId]);
    }
    if (this._inFlight.size > 0) {
      const activeOpId = this._inFlight.keys().next().value;
      return Promise.resolve(this._inProgressResult(opId, null, activeOpId));
    }
    if (this.state.activeTransaction && this.state.activeTransaction.opId !== opId) {
      return Promise.resolve(this._inProgressResult(opId, null, this.state.activeTransaction.opId ?? null));
    }
    const promise = this._importBaselineImpl({ opId }).finally(() => {
      if (this._inFlight.get(opId) === promise) this._inFlight.delete(opId);
    });
    this._inFlight.set(opId, promise);
    return promise;
  }

  async _importBaselineImpl({ opId }) {
    const startedAtMs = this.now();
    const pluginPath = join(this.pluginsDir, 'dsh-body');
    const backupRoot = join(this.updaterHome, 'backups', opId);
    const st = lstatIfExists(pluginPath);
    if (!st) {
      return this._completeRejected(opId, null, 'plugin-not-installed', [{
        code: 'plugin-not-installed',
        message: `Installed plugin path is missing: ${pluginPath}`,
      }], { kind: 'import-baseline' });
    }
    if (!st.isSymbolicLink()) {
      return this._completeRejected(opId, null, 'not-symlink-install', [{
        code: 'not-symlink-install',
        message: 'Baseline import only applies to a symlink-installed plugin',
      }], { kind: 'import-baseline' });
    }
    let sourceDir;
    try {
      sourceDir = realpathSync(pluginPath);
      if (!statSync(sourceDir).isDirectory()) throw new Error('symlink target is not a directory');
    } catch (error) {
      return this._completeRejected(opId, null, 'symlink-target-missing', [{
        code: 'symlink-target-missing',
        message: `Cannot resolve symlink target ${pluginPath}: ${formatError(error)}`,
      }], { kind: 'import-baseline' });
    }
    let baselineBuildInfo;
    try {
      baselineBuildInfo = readPackageBuildInfo(sourceDir);
    } catch (error) {
      return this._completeRejected(opId, null, 'invalid-candidate-package', [{
        code: 'invalid-candidate-package',
        message: `Cannot read external baseline package metadata: ${formatError(error)}`,
      }], { kind: 'import-baseline' });
    }
    const tempDir = join(this.pluginsDir, `.dsh-body.import-${opId}`);
    removePath(tempDir);
    let transaction = {
      opId,
      kind: 'import-baseline',
      phase: 'import-baseline-preflight',
      startedAtMs,
      updatedAtMs: startedAtMs,
      fromBuildInfo: baselineBuildInfo,
      toBuildInfo: baselineBuildInfo,
      backupRoot,
      archivesDir: join(backupRoot, 'archives'),
      pluginPath,
      sourceDir,
      pluginPrevPath: join(backupRoot, 'plugin-prev'),
    };
    this.state.activeTransaction = transaction;
    this._persist();
    const updateTxn = (patch = {}) => {
      transaction = { ...transaction, ...patch, updatedAtMs: this.now() };
      this.state.activeTransaction = transaction;
      this._persist();
    };
    let preflight;
    let pluginLinkMoved = false;
    let pluginImported = false;
    try {
      mkdirSync(tempDir, { recursive: true });
      copyDirectoryDereference(sourceDir, tempDir, {
        filter: (rel) => {
          if (rel === '.git' || rel.startsWith('.git/')) return false;
          if (isDlcPath(rel)) return false;
          return true;
        },
      });
      const materializedBuildInfo = readPackageBuildInfo(tempDir);
      const dlcDeploy = inspectDlcForDeploy(this.pluginsDir, pluginPath);
      try {
        if (typeof this.preflightRunner === 'function') {
          preflight = await this.preflightRunner({
            bundleId: null,
            candidateDir: tempDir,
            candidateBuildInfo: materializedBuildInfo,
            allowBackfill: false,
          });
        } else {
          preflight = await runOfflinePreflight({
            updaterHome: this.updaterHome,
            dshHome: this.dshHome,
            pluginsDir: this.pluginsDir,
            rootStatePath: this.rootStatePath,
            candidateDir: tempDir,
            candidateBuildInfo: materializedBuildInfo,
            allowBackfill: false,
          });
        }
      } catch (error) {
        preflight = {
          ok: false,
          blockers: [{ code: 'preflight-failed', message: formatError(error) }],
          warnings: [],
          candidateBuildInfo: materializedBuildInfo,
          bodies: [],
        };
      }
      if (!preflight || preflight.ok !== true) {
        removePath(tempDir);
        return this._completeRejected(
          opId,
          null,
          'preflight-failed',
          preflight?.blockers ?? [],
          {
            kind: 'import-baseline',
            preflight,
            fromBuildInfo: baselineBuildInfo,
            toBuildInfo: baselineBuildInfo,
          },
        );
      }
      if (dlcDeploy.needed) {
        if (!dlcDeploy.dlcPresent) {
          throw new UpdateStepError('dlc-link-broken', `NSFW DLC directory is missing: ${dlcDeploy.dlcDir}`);
        }
        ensureDlcSupportLinks(dlcDeploy.dlcDir);
        const manifestLink = join(tempDir, 'body-modules-nsfw.json');
        const sexualLink = join(tempDir, 'organs', 'human-organs', 'sexual-response');
        removePath(manifestLink);
        removePath(sexualLink);
        symlinkSync('../dsh-body-nsfw/body-modules-nsfw.json', manifestLink);
        mkdirSync(dirname(sexualLink), { recursive: true });
        symlinkSync('../../../dsh-body-nsfw/organs/human-organs/sexual-response', sexualLink);
        if (!statIfExists(manifestLink)?.isFile() || !isDirectory(sexualLink)) {
          throw new UpdateStepError('dlc-link-broken', 'Rebuilt DLC relative links do not resolve');
        }
      }
      utimesRecursive(tempDir, new Date());

      const probe = findRuntimeProbe(this.rootStatePath);
      const completeProbe = Boolean(probe
        && typeof probe.freezeWrites === 'function'
        && typeof probe.unfreezeWrites === 'function'
        && typeof probe.isWriteFrozen === 'function'
        && typeof probe.prepareForPluginSwap === 'function');
      const prevStatus = probe ? await readProbeStatus(probe) : null;
      const fromBuildInfo = baselineBuildInfo;
      const prevGenerationId = probe?.generationId ?? prevStatus?.generationId ?? null;
      const beforeBodies = probe ? captureBodySnapshots(prevStatus, this.rootStatePath) : [];
      let gateSet = false;
      if (completeProbe && typeof this.reconcileFn === 'function') {
        globalThis[UPDATE_GATE_KEY] = {
          frozen: true,
          opId,
          reason: IMPORT_FREEZE_REASON,
          sinceMs: this.now(),
        };
        gateSet = true;
        updateTxn({ phase: 'import-baseline-freezing' });
        try {
          await probe.freezeWrites(IMPORT_FREEZE_REASON);
          if (probe.isWriteFrozen() !== true) {
            throw new Error('probe.isWriteFrozen() stayed false');
          }
          await probe.prepareForPluginSwap();
        } catch (error) {
          this._releaseGate();
          try { await probe.unfreezeWrites(); } catch { /* ignore */ }
          removePath(tempDir);
          return this._completeRejected(opId, null, 'write-freeze-failed', [{
            code: 'write-freeze-failed',
            message: `Could not freeze/stop old plugin for baseline import: ${formatError(error)}`,
          }], { kind: 'import-baseline', preflight });
        }
      }
      updateTxn({ phase: 'swapping' });
      mkdirSync(backupRoot, { recursive: true });
      const prevLinkPath = join(backupRoot, 'plugin-prev');
      removePath(prevLinkPath);
      renameSync(pluginPath, prevLinkPath);
      pluginLinkMoved = true;
      try {
        renameSync(tempDir, pluginPath);
        pluginImported = true;
      } catch (error) {
        if (lstatIfExists(pluginPath) === null) renameSync(prevLinkPath, pluginPath);
        throw error;
      }
      updateTxn({ phase: 'swapped' });
      let recon = null;
      let newProbe = null;
      let newStatus = null;
      const verifyError = async () => {
        try {
          if (typeof this.reconcileFn === 'function') {
            recon = await this.reconcileFn(['dsh-body']);
          }
        } catch (error) {
          throw new UpdateStepError('reconcile-failed', `Host reconcile failed: ${formatError(error)}`);
        }
        const evidence = readReconcileEvidence(recon);
        if (evidence.restartReason) {
          throw new UpdateStepError('restart-required', `Host reported restart required: ${evidence.restartReason}`);
        }
        if (evidence.pending.length > 0) {
          throw new UpdateStepError('pending-modules', `Host reported ${evidence.pending.length} pending module(s)`);
        }
        if (probe && typeof this.reconcileFn === 'function') {
          newProbe = findRuntimeProbe(this.rootStatePath);
          if (!newProbe) throw new UpdateStepError('new-runtime-probe-missing', 'Reloaded runtime did not register a probe');
          newStatus = await readProbeStatus(newProbe);
          const newGen = newProbe.generationId ?? newStatus?.generationId ?? null;
          if (newGen === null || newGen === prevGenerationId) {
            throw new UpdateStepError('runtime-not-reloaded', 'Runtime probe generation did not change');
          }
          if (!buildInfoMatches(newProbe.buildInfo ?? newStatus?.buildInfo, baselineBuildInfo)) {
            throw new UpdateStepError('running-build-mismatch', 'Running buildInfo does not match the imported baseline');
          }
          if ((newStatus.bootFailures ?? []).length > 0) {
            throw new UpdateStepError('boot-failures', 'Reloaded plugin reported boot failures');
          }
          const bodies = normalizeBodies(newStatus.bodies);
          const bad = bodies.filter((body) => body.active === true
            && (body.ready !== true || (body.fatalFailure ?? null) !== null));
          if (bad.length > 0) throw new UpdateStepError('body-not-ready', 'Imported plugin has bodies that are not ready');
        }
      };
      try {
        await verifyError();
      } catch (error) {
        const failure = errorToFailure(error, 'import-baseline');
        const errors = [];
        let restoredArchive = false;
        try {
          const activeProbe = findRuntimeProbe(this.rootStatePath);
          if (activeProbe && activeProbe !== probe && typeof activeProbe.prepareForPluginSwap === 'function') {
            await activeProbe.prepareForPluginSwap();
          }
          if (lstatIfExists(pluginPath) !== null) {
            const failedPath = join(backupRoot, 'plugin-failed');
            removePath(failedPath);
            renameSync(pluginPath, failedPath);
          }
          if (lstatIfExists(prevLinkPath) !== null) {
            renameSync(prevLinkPath, pluginPath);
            pluginLinkMoved = false;
            restoredArchive = true;
          }
          try { recon = await this.reconcileFn(['dsh-body']); } catch (err) {
            errors.push(`Reconcile old plugin failed: ${formatError(err)}`);
          }
          const restoredProbe = findRuntimeProbe(this.rootStatePath);
          if (restoredProbe) {
            const status = await readProbeStatus(restoredProbe);
            if (!buildInfoMatches(restoredProbe.buildInfo ?? status?.buildInfo, baselineBuildInfo)) {
              errors.push('Restored baseline buildInfo mismatch');
            }
            if ((status.bootFailures ?? []).length > 0) errors.push('Restored baseline has boot failures');
          } else {
            errors.push('Restored runtime probe missing');
          }
          this._releaseGate();
          if (restoredProbe && typeof restoredProbe.unfreezeWrites === 'function') {
            try { await restoredProbe.unfreezeWrites(); } catch (err) { errors.push(formatError(err)); }
          }
        } catch (rollbackError) {
          errors.push(formatError(rollbackError));
        }
        const report = {
          ok: false,
          outcome: 'rolled-back',
          kind: 'import-baseline',
          opId,
          atMs: startedAtMs,
          completedAtMs: this.now(),
          error: { code: failure.code, message: failure.message },
          blockers: failure.blockers,
          preflight,
          rollback: {
            ok: errors.length === 0,
            restoredSymlink: restoredArchive,
            errors,
          },
        };
        const result = this._makeOperationResult(report);
        this.state.activeTransaction = null;
        this.state.lastReload = report;
        this._recordOperation(opId, result);
        this._persist();
        return result;
      }
      updateTxn({ phase: 'releasing' });
      this._releaseGate();
      let unfreezeError = null;
      if (newProbe && typeof newProbe.unfreezeWrites === 'function') {
        try { await newProbe.unfreezeWrites(); } catch (error) { unfreezeError = formatError(error); }
      } else if (gateSet && probe && typeof probe.unfreezeWrites === 'function') {
        try { await probe.unfreezeWrites(); } catch (error) { unfreezeError = formatError(error); }
      }
      const completedAtMs = this.now();
      const report = {
        ok: true,
        outcome: 'succeeded',
        kind: 'import-baseline',
        opId,
        atMs: startedAtMs,
        completedAtMs,
        fromBuildInfo,
        toBuildInfo: baselineBuildInfo,
        preflight,
        reconcile: summarizeReconcile(recon),
        installedForm: 'managed-directory',
        ...(unfreezeError ? { unfreezeError } : {}),
      };
      this.state.activeTransaction = null;
      this.state.lastReload = report;
      const result = this._makeOperationResult(report, {
        beforeBodies: bodySnapshotsForResponse(beforeBodies),
      });
      this._recordOperation(opId, result);
      this._persist();
      return result;
    } catch (error) {
      const failure = errorToFailure(error, 'import-baseline');
      if (stagedDirLikeExists(tempDir)) removePath(tempDir);
      if (pluginLinkMoved && !pluginImported) {
        try {
          const prevLinkPath = join(backupRoot, 'plugin-prev');
          if (lstatIfExists(pluginPath) === null && lstatIfExists(prevLinkPath) !== null) {
            renameSync(prevLinkPath, pluginPath);
          }
        } catch { /* ignore */ }
      }
      this._releaseGate();
      const probe = findRuntimeProbe(this.rootStatePath);
      if (probe && typeof probe.unfreezeWrites === 'function') {
        try { await probe.unfreezeWrites(); } catch { /* ignore */ }
      }
      return this._completeRejected(opId, null, failure.code ?? 'import-baseline-failed', failure.blockers, {
        kind: 'import-baseline',
        preflight,
        error: { code: failure.code ?? 'import-baseline-failed', message: failure.message },
      });
    }
  }
}

function stagedDirLikeExists(path) {
  return Boolean(path) && lstatIfExists(path) !== null;
}

export function createUpdateCoordinator(options = {}) {
  return new UpdateCoordinator(options);
}

export const createCoordinator = createUpdateCoordinator;
export default createUpdateCoordinator;

export { readInstalledInfo, normalizeBuildInfo as _normalizeBuildInfo };
