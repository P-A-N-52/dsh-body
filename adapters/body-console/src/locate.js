import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { readBodiesConfig } from '../../../multibody.js';

const DEFAULT_FILE = 'bodies.json';

class LocateError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

function fail(kind, message) {
  return { ok: false, error: { kind, message } };
}

function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

function containedIn(path, root) {
  if (path === root) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return path.startsWith(prefix);
}

// Canonical key mirroring multibody.js statePathKey, but lstat-based so that
// broken symlinks count as existing instead of being silently climbed past.
// Missing paths canonicalize through their nearest existing ancestor; the same
// algorithm canonicalizes the authorization roots so both sides agree whether
// or not the directories exist. Throws invalid-config when the path cannot
// even be inspected.
function canonicalKey(path) {
  let ancestor = path;
  for (;;) {
    try {
      lstatSync(ancestor);
      break;
    } catch (error) {
      const code = error && error.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new LocateError('invalid-config', `Cannot inspect ${ancestor}: ${describe(error)}`);
      }
      const parent = dirname(ancestor);
      if (parent === ancestor) return path;
      ancestor = parent;
    }
  }
  let canonicalAncestor;
  try {
    canonicalAncestor = realpathSync.native(ancestor);
  } catch (error) {
    throw new LocateError('invalid-config', `Cannot canonicalize ${ancestor}: ${describe(error)}`);
  }
  const canonical = resolve(canonicalAncestor, relative(ancestor, path));
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function normalizeInstance(instance) {
  if (typeof instance !== 'object' || instance === null || Array.isArray(instance)) {
    throw new LocateError('invalid-config', 'Instance registration must be a plain object');
  }
  const label = typeof instance.id === 'string' && instance.id !== '' ? instance.id : '<unknown>';
  const rawRoot = instance.statePath;
  if (typeof rawRoot !== 'string' || rawRoot === '' || !isAbsolute(rawRoot)) {
    throw new LocateError('invalid-config', `Instance "${label}" must register an absolute local statePath`);
  }
  const rootPath = resolve(rawRoot);
  const rootDir = dirname(rootPath);

  let hostCwd = null;
  if (instance.hostCwd !== undefined && instance.hostCwd !== null && instance.hostCwd !== '') {
    if (typeof instance.hostCwd !== 'string' || !isAbsolute(instance.hostCwd)) {
      throw new LocateError('invalid-config', `Instance "${label}" hostCwd must be an absolute host path`);
    }
    hostCwd = resolve(instance.hostCwd);
  }

  let mappings = [];
  if (instance.pathMappings !== undefined && instance.pathMappings !== null) {
    if (!Array.isArray(instance.pathMappings)) {
      throw new LocateError('invalid-config', `Instance "${label}" pathMappings must be an array`);
    }
    mappings = instance.pathMappings.map((entry, index) => {
      if (typeof entry !== 'object' || entry === null
        || typeof entry.hostPrefix !== 'string' || !isAbsolute(entry.hostPrefix)
        || typeof entry.localDir !== 'string' || !isAbsolute(entry.localDir)) {
        throw new LocateError('invalid-config', `Instance "${label}" pathMappings[${index}] needs absolute hostPrefix and localDir`);
      }
      return { hostPrefix: resolve(entry.hostPrefix), localDir: resolve(entry.localDir) };
    });
  }

  const lexicalRoots = [rootDir, ...mappings.map((m) => m.localDir)];
  // Authorization roots go through the same nearest-existing-ancestor realpath
  // canonicalization as the key side; resolving missing directories lexically
  // instead would misjudge trees whose ancestors are symlinks and make the
  // answer drift with whether the directory exists yet.
  const canonicalRoots = [canonicalKey(rootDir), ...mappings.map((m) => canonicalKey(m.localDir))];
  return { label, rootPath, rootDir, hostCwd, mappings, lexicalRoots, canonicalRoots };
}

// Canonical containment re-check: any symlink component resolving outside the
// authorization roots is rejected, whether the final path exists yet or not.
function verifyInsideAuthRoots(path, canonicalRoots, label) {
  const key = canonicalKey(path);
  if (!canonicalRoots.some((root) => containedIn(key, root))) {
    throw new LocateError('symlink-outside', `Instance "${label}" path ${path} escapes the authorized directories through a symlink`);
  }
  return key;
}

function loadBodiesConfig(inst) {
  const file = join(inst.rootDir, DEFAULT_FILE);
  try {
    lstatSync(file);
  } catch (error) {
    const code = error && error.code;
    if (code === 'ENOENT') return null;
    if (code === 'ENOTDIR') {
      throw new LocateError('invalid-config', `Instance "${inst.label}" has an impossible root: a component of ${file} is not a directory`);
    }
    throw new LocateError('invalid-config', `Instance "${inst.label}" cannot inspect ${file}: ${describe(error)}`);
  }
  verifyInsideAuthRoots(file, inst.canonicalRoots, inst.label);
  try {
    return readBodiesConfig(inst.rootPath);
  } catch (error) {
    throw new LocateError('invalid-config', `Instance "${inst.label}" ${describe(error)}`);
  }
}

function translateHostPath(hostAbs, inst) {
  if (inst.mappings.length > 0) {
    let best = null;
    for (const mapping of inst.mappings) {
      if (containedIn(hostAbs, mapping.hostPrefix)
        && (best === null || mapping.hostPrefix.length > best.hostPrefix.length)) {
        best = mapping;
      }
    }
    if (best === null) {
      throw new LocateError('unmapped-host-path', `Instance "${inst.label}" host path ${hostAbs} is not covered by any registered path mapping`);
    }
    const local = resolve(best.localDir, relative(best.hostPrefix, hostAbs));
    if (!containedIn(local, best.localDir)) {
      throw new LocateError('escape', `Instance "${inst.label}" host path ${hostAbs} escapes mapped directory ${best.localDir}`);
    }
    return local;
  }
  if (!inst.lexicalRoots.some((root) => containedIn(hostAbs, root))) {
    throw new LocateError('unmapped-host-path', `Instance "${inst.label}" host path ${hostAbs} is outside the authorized directories; register an explicit path mapping to allow it`);
  }
  return hostAbs;
}

function resolveBodyPath(inst, config, id, spec) {
  const explicit = typeof spec.statePath === 'string' && spec.statePath !== '';
  if (!explicit) {
    return resolve(id === config.defaultId ? inst.rootPath : join(inst.rootDir, 'bodies', id, 'body-state.json'));
  }
  const raw = spec.statePath;
  let hostAbs;
  if (isAbsolute(raw)) {
    hostAbs = resolve(raw);
  } else {
    if (inst.hostCwd === null) {
      throw new LocateError('missing-host-cwd', `Instance "${inst.label}" body "${id}" uses relative statePath ${raw} but no hostCwd is registered`);
    }
    hostAbs = resolve(inst.hostCwd, raw);
    if (!containedIn(hostAbs, inst.hostCwd)) {
      throw new LocateError('escape', `Instance "${inst.label}" body "${id}" relative statePath ${raw} escapes hostCwd ${inst.hostCwd}`);
    }
  }
  return translateHostPath(hostAbs, inst);
}

function resolveAll(instance) {
  const inst = normalizeInstance(instance);
  const config = loadBodiesConfig(inst);
  if (config === null) {
    verifyInsideAuthRoots(inst.rootPath, inst.canonicalRoots, inst.label);
    return [{ id: 'main', statePath: inst.rootPath }];
  }
  const ownerByKey = new Map();
  const bodies = [];
  for (const id of config.ids) {
    const local = resolveBodyPath(inst, config, id, config.bodies[id]);
    const key = verifyInsideAuthRoots(local, inst.canonicalRoots, inst.label);
    const owner = ownerByKey.get(key);
    if (owner !== undefined) {
      throw new LocateError('duplicate-state-path', `Instance "${inst.label}" bodies "${owner.id}" and "${id}" share the statePath: ${owner.path} and ${local}`);
    }
    ownerByKey.set(key, { id, path: local });
    bodies.push({ id, statePath: local });
  }
  return bodies;
}

function locateErrorResult(error) {
  if (error instanceof LocateError) return fail(error.kind, error.message);
  throw error;
}

/**
 * Enumerate the bodies of one registered instance, mirroring multibody.js
 * rules: missing bodies.json yields a single "main" inheriting the registered
 * root; an invalid bodies.json is an error, never a fallback.
 * instance = { id, statePath, hostCwd?, pathMappings?: [{ hostPrefix, localDir }] }
 * where statePath/localDir are local absolute paths and hostCwd/hostPrefix are
 * host-side absolute paths. One call reads bodies.json at most once.
 */
export function listBodies(instance) {
  try {
    return { ok: true, bodies: resolveAll(instance) };
  } catch (error) {
    return locateErrorResult(error);
  }
}

/**
 * Resolve one body of a registered instance to its local absolute statePath.
 * The whole enumeration is validated first so that a broken or ambiguous
 * instance never yields a partial answer; kinds: 'not-found',
 * 'invalid-config', 'unmapped-host-path', 'escape', 'symlink-outside',
 * 'duplicate-state-path', 'missing-host-cwd'.
 */
export function resolveTarget(instance, bodyId) {
  try {
    const bodies = resolveAll(instance);
    const hit = bodies.find((body) => body.id === bodyId);
    if (!hit) {
      const label = typeof instance === 'object' && instance !== null ? instance.id : undefined;
      return fail('not-found', `Instance "${typeof label === 'string' ? label : '<unknown>'}" has no body "${String(bodyId)}"`);
    }
    return { ok: true, statePath: hit.statePath };
  } catch (error) {
    return locateErrorResult(error);
  }
}
