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

export function existsNormalized(path) {
  return lstatIfExists(path) !== null;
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

export function jsonClone(value) {
  return value === undefined ? undefined : structuredClone(value);
}
