import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatError(error) {
  if (error instanceof Error) {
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
  return String(error);
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath) {
  return sha256Hex(readFileSync(filePath));
}

export function writeFileAtomic(filePath, data, { mode } = {}) {
  const target = resolve(filePath);
  mkdirSync(dirname(target), { recursive: true });
  let effectiveMode = mode;
  if (effectiveMode === undefined) {
    try {
      effectiveMode = statSync(target).mode & 0o777;
    } catch {
      effectiveMode = 0o600;
    }
  }
  const temporary = join(
    dirname(target),
    `.${basename(target)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  let fd = null;
  try {
    fd = openSync(temporary, 'wx', effectiveMode);
    writeFileSync(fd, data);
    closeSync(fd);
    fd = null;
    renameSync(temporary, target);
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { rmSync(temporary, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

export function writeJsonAtomic(filePath, value, options = {}) {
  const text = `${JSON.stringify(value, null, options.space ?? 2)}\n`;
  writeFileAtomic(filePath, text, options);
}

/**
 * Canonicalize an existing-or-not path without depending on dsh-body.
 * Mirrors gateway/state-owner.js canonicalStatePath while tolerating broken finals.
 */
export function canonicalPath(input) {
  const absolute = resolve(input);
  let ancestor = absolute;
  for (;;) {
    try {
      lstatSync(ancestor);
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        throw error;
      }
      const parent = dirname(ancestor);
      if (parent === ancestor) return absolute;
      ancestor = parent;
    }
  }
  let canonicalAncestor;
  try {
    canonicalAncestor = realpathSync.native(ancestor);
  } catch {
    try {
      canonicalAncestor = resolve(realpathSync.native(dirname(ancestor)), basename(ancestor));
    } catch {
      canonicalAncestor = ancestor;
    }
  }
  const canonical = resolve(canonicalAncestor, relative(ancestor, absolute));
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export function lstatIfExists(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

export function statIfExists(path) {
  try {
    return statSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

export function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}


export function isPathInside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && rel !== '..';
}

export function toPosixRelative(root, filePath) {
  const rel = relative(root, filePath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Path ${filePath} is outside ${root}`);
  }
  return rel.split(sep).join('/');
}

export function readdirSorted(directory) {
  return [...readdirSync(directory)].sort();
}

/** Recursively list regular files (relative POSIX paths, sorted). Symlinks are reported separately. */
export function walkRegularFiles(root, { onSymlink = null, onOther = null } = {}) {
  const files = [];
  function visit(absolute, rel) {
    for (const name of readdirSorted(absolute)) {
      const childAbs = join(absolute, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const st = lstatSync(childAbs);
      if (st.isSymbolicLink()) {
        if (onSymlink) onSymlink(childRel, childAbs);
        continue;
      }
      if (st.isDirectory()) {
        visit(childAbs, childRel);
      } else if (st.isFile()) {
        files.push(childRel);
      } else if (onOther) {
        onOther(childRel, childAbs);
      }
    }
  }
  if (!existsSync(root)) return files;
  visit(root, '');
  files.sort();
  return files;
}

export function removePath(path) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Best effort cleanup.
  }
}

export function copyDirectoryDereference(sourceDir, targetDir, {
  filter = null,
  onSymlink = null,
} = {}) {
  mkdirSync(targetDir, { recursive: true });
  function visit(source, target, rel) {
    for (const name of readdirSorted(source)) {
      const sourcePath = join(source, name);
      const targetPath = join(target, name);
      const childRel = rel ? `${rel}/${name}` : name;
      if (filter && filter(childRel, sourcePath) === false) continue;
      const st = lstatSync(sourcePath);
      if (st.isSymbolicLink()) {
        let resolved;
        try {
          resolved = statSync(sourcePath);
        } catch (error) {
          throw new Error(`Cannot copy broken symlink ${sourcePath}: ${error.message}`, { cause: error });
        }
        if (resolved.isDirectory()) {
          if (onSymlink) onSymlink(childRel, sourcePath);
          visit(sourcePath, targetPath, childRel);
        } else if (resolved.isFile()) {
          if (onSymlink) onSymlink(childRel, sourcePath);
          mkdirSync(dirname(targetPath), { recursive: true });
          writeFileSync(targetPath, readFileSync(sourcePath));
        }
      } else if (st.isDirectory()) {
        mkdirSync(targetPath, { recursive: true });
        visit(sourcePath, targetPath, childRel);
      } else if (st.isFile()) {
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, readFileSync(sourcePath));
      }
    }
  }
  visit(sourceDir, targetDir, '');
}

export function utimesRecursive(root, date = new Date()) {
  function visit(path) {
    let st;
    try {
      st = lstatSync(path);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const name of readdirSorted(path)) visit(join(path, name));
    }
    try {
      utimesSync(path, date, date);
    } catch {
      // Best effort mtime refresh.
    }
  }
  visit(root);
}

const DISALLOWED_BODY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isValidBodyId(id) {
  return typeof id === 'string'
    && id !== ''
    && !DISALLOWED_BODY_KEYS.has(id)
    && !id.includes('/')
    && !id.includes('\\')
    && id !== '.'
    && id !== '..';
}

/**
 * Updater-local bodies.json reader (kept separate from dsh-body multibody.js to preserve
 * HMR isolation and avoid pulling node:sqlite / gateway/state-owner.js into the updater).
 */
export function readBodiesConfigFile(rootStatePath) {
  const file = join(dirname(resolve(rootStatePath)), 'bodies.json');
  let st;
  try {
    st = lstatSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return { file, exists: false, config: null };
    if (error?.code === 'ENOTDIR') throw new Error(`Invalid root state path: ${rootStatePath}`, { cause: error });
    throw error;
  }
  if (st.isSymbolicLink()) {
    try {
      statSync(file);
    } catch (error) {
      throw new Error(`Invalid bodies.json symlink at ${file}: ${error.message}`, { cause: error });
    }
  } else if (!st.isFile()) {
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
  const rawIds = Object.keys(parsed.bodies);
  const ids = rawIds.filter((id) => isValidBodyId(id) && isPlainObject(parsed.bodies[id]));
  if (ids.length === 0 || ids.length !== rawIds.length) {
    throw new Error(`Invalid bodies.json at ${file}: expected nonempty valid body entries`);
  }
  if (parsed.default !== undefined && (typeof parsed.default !== 'string' || !ids.includes(parsed.default))) {
    throw new Error(`Invalid bodies.json at ${file}: default must match a declared body id`);
  }
  if (parsed.sessions !== undefined && !isPlainObject(parsed.sessions)) {
    throw new Error(`Invalid bodies.json at ${file}: sessions must be a plain object`);
  }
  for (const [pattern, targetId] of Object.entries(parsed.sessions ?? {})) {
    if (!pattern || DISALLOWED_BODY_KEYS.has(pattern) || typeof targetId !== 'string' || !ids.includes(targetId)) {
      throw new Error(`Invalid bodies.json at ${file}: invalid session mapping for ${pattern || '<empty>'}`);
    }
  }
  return {
    file,
    exists: true,
    config: {
      file,
      defaultId: typeof parsed.default === 'string' ? parsed.default : null,
      ids,
      bodies: parsed.bodies,
    },
  };
}

export function resolveUpdaterBodySpecs(rootStatePath, {
  hostCwd = process.cwd(),
  defaultBodyId = 'main',
} = {}) {
  const root = resolve(rootStatePath);
  const cwd = hostCwd ? resolve(hostCwd) : process.cwd();
  const { file, exists, config } = readBodiesConfigFile(root);
  if (!exists || !config) {
    return {
      rootStatePath: root,
      bodiesJsonPath: file,
      hasBodiesConfig: false,
      specs: [{ id: defaultBodyId, statePath: root, rawSpec: null }],
    };
  }
  const baseDir = dirname(root);
  const ownerByKey = new Map();
  const specs = config.ids.map((id) => {
    const rawSpec = config.bodies[id];
    const explicitState = typeof rawSpec.statePath === 'string' && rawSpec.statePath !== '';
    const bodyStatePath = explicitState
      ? resolve(cwd, rawSpec.statePath)
      : (id === config.defaultId
        ? root
        : join(baseDir, 'bodies', id, 'body-state.json'));
    const key = canonicalPath(bodyStatePath);
    const owner = ownerByKey.get(key);
    if (owner !== undefined) {
      throw new Error(`Bodies "${owner.readId}" and "${id}" share the statePath: ${owner.readPath} and ${bodyStatePath}`);
    }
    ownerByKey.set(key, { readId: id, readPath: bodyStatePath });
    for (const flag of ['nsfw', 'nsfwSexual', 'nsfwLactation']) {
      if (rawSpec[flag] !== undefined && typeof rawSpec[flag] !== 'boolean') {
        throw new Error(`Invalid bodies.json at ${config.file}: body "${id}" ${flag} must be a boolean`);
      }
    }
    if (rawSpec.config !== undefined && !isPlainObject(rawSpec.config)) {
      throw new Error(`Invalid bodies.json at ${config.file}: body "${id}" config must be a plain object`);
    }
    return { id, statePath: bodyStatePath, rawSpec };
  });
  return { rootStatePath: root, bodiesJsonPath: file, hasBodiesConfig: true, specs };
}

/**
 * Controlled additive backfill of missing frozen parameter keys in bodyDefinition.parameterFiles.
 * Shared by coordinator (formal state) and preflight-child (staging copy); refuses overwrites
 * and null/unset values as defense-in-depth across the subprocess JSON boundary.
 */
export function applyControlledBackfillToFile(statePath, patch, { label = `Body state ${statePath}` } = {}) {
  const raw = JSON.parse(readFileSync(statePath, 'utf8'));
  if (!isPlainObject(raw) || !isPlainObject(raw.bodyDefinition)
    || !isPlainObject(raw.bodyDefinition.parameterFiles)) {
    throw new Error(`${label} has no bodyDefinition.parameterFiles object`);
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
    throw new Error('Backfill changed fields outside bodyDefinition.parameterFiles');
  }
  writeFileAtomic(statePath, `${JSON.stringify(raw, null, 2)}\n`);
  return raw.bodyDefinition;
}
