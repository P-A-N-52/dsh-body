import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  isPlainObject,
  readdirSorted,
  removePath,
  sha256File,
  walkRegularFiles,
} from './util.js';

export const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const MANIFEST_SCHEMA_VERSION = 1;

const EXCLUDED_TOP_LEVEL = new Set([
  '.git',
  'node_modules',
  'adapters',
  'test',
  'test-support',
  '.beads',
  '.tower',
  '.superpowers',
  '.worktrees',
]);
const EXCLUDED_SEGMENTS = new Set(['.git', 'node_modules', '.beads', '.tower', '.superpowers', '.worktrees', '.npmignore']);
const EXCLUDED_RUNTIME_FILES = [
  'body-modules-nsfw.json',
  'organs/human-organs/sexual-response',
];
const EXTRA_RUNTIME_ENTRIES = [
  'package.json',
  'openclaw.plugin.json',
  'cordis.patch.yml',
  'README.md',
];

export function validateBundleId(bundleId) {
  if (typeof bundleId !== 'string' || !BUNDLE_ID_PATTERN.test(bundleId)) {
    throw new TypeError('bundleId must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/');
  }
  return bundleId;
}

function normalizeEntry(entry) {
  if (typeof entry !== 'string') return null;
  let value = entry.trim();
  if (!value || value.startsWith('!')) return null;
  value = value.split('\\').join('/');
  while (value.startsWith('./')) value = value.slice(2);
  value = value.replace(/\/+$/, '');
  if (!value || value === '.' || isAbsolute(value)) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

function isExcludedRelative(rel) {
  if (!rel) return true;
  const segments = rel.split('/');
  if (EXCLUDED_TOP_LEVEL.has(segments[0])) return true;
  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) return true;
  if (segments[0] === '.deployed-git-revision') return true;
  if (segments[0] === 'organs' && segments.includes('references')) return true;
  if (segments[segments.length - 1].toLowerCase().endsWith('.pdf')) return true;
  if (/^body-state.*\.json$/i.test(segments[segments.length - 1])) return true;
  for (const excluded of EXCLUDED_RUNTIME_FILES) {
    if (rel === excluded || rel.startsWith(`${excluded}/`)) return true;
  }
  return false;
}

function resolveGitCommit(sourceDir) {
  try {
    const result = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: sourceDir,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status === 0) {
      const commit = String(result.stdout ?? '').trim();
      if (commit) return commit;
    }
  } catch {
    // Non-git source directories are valid; the commit field is simply absent.
  }
  return null;
}

export function readPackageBuildInfo(directory) {
  const packagePath = join(resolve(directory), 'package.json');
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${packagePath}: ${error.message}`, { cause: error });
  }
  if (!isPlainObject(pkg)) {
    throw new Error(`Invalid package.json at ${packagePath}`);
  }
  if (typeof pkg.name !== 'string' || !pkg.name.trim()) {
    throw new Error(`package.json name must be a nonempty string at ${packagePath}`);
  }
  if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error(`package.json version must be a nonempty string at ${packagePath}`);
  }
  let gitCommit = typeof pkg.dshBodyBuild?.gitCommit === 'string' && pkg.dshBodyBuild.gitCommit.trim()
    ? pkg.dshBodyBuild.gitCommit.trim()
    : null;
  if (!gitCommit) {
    try {
      const revision = readFileSync(join(dirname(packagePath), '.deployed-git-revision'), 'utf8').trim();
      if (revision) gitCommit = revision;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return {
    packageName: pkg.name.trim(),
    packageVersion: pkg.version.trim(),
    ...(gitCommit ? { gitCommit } : {}),
  };
}

function copySelectedFiles(sourceDir, bundleDir, packageJson) {
  const wanted = [];
  const hasFileList = Array.isArray(packageJson.files);
  if (hasFileList) {
    for (const entry of packageJson.files) {
      const normalized = normalizeEntry(entry);
      if (normalized) wanted.push(normalized);
    }
  }
  for (const entry of EXTRA_RUNTIME_ENTRIES) wanted.push(entry);

  const seenEntries = new Set();
  const copiedFiles = new Set();

  function copyFile(sourcePath, rel) {
    if (copiedFiles.has(rel)) return;
    const target = join(bundleDir, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(sourcePath));
    copiedFiles.add(rel);
  }

  function visitEntry(rel) {
    if (seenEntries.has(rel)) return;
    seenEntries.add(rel);
    if (isExcludedRelative(rel)) return;
    const sourcePath = resolve(sourceDir, ...rel.split('/'));
    const relCheck = relative(sourceDir, sourcePath);
    if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck)) return;
    let st;
    try {
      st = lstatSync(sourcePath);
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return;
      throw error;
    }
    // Never follow symlinks: the DLC links in a working checkout point outside the package.
    if (st.isSymbolicLink()) return;
    if (st.isFile()) {
      copyFile(sourcePath, rel);
      return;
    }
    if (!st.isDirectory()) return;
    for (const name of readdirSorted(sourcePath)) {
      const childRel = `${rel}/${name}`;
      if (isExcludedRelative(childRel)) continue;
      visitEntry(childRel);
    }
  }

  for (const entry of wanted) visitEntry(entry);
  if (!hasFileList) {
    // npm packaging fallback: without a `files` whitelist, copy the whole source
    // tree except the fixed exclusions above.
    for (const name of readdirSorted(sourceDir)) visitEntry(name);
  }
  if (!copiedFiles.has('package.json')) {
    throw new Error(`Source package.json missing from staged bundle at ${sourceDir}`);
  }
  return [...copiedFiles].sort();
}

function computeBundleFiles(bundleDir) {
  const files = [];
  const unexpected = [];
  const paths = walkRegularFiles(bundleDir, {
    onSymlink(rel) {
      unexpected.push(`symlink:${rel}`);
    },
    onOther(rel) {
      unexpected.push(`special:${rel}`);
    },
  });
  if (unexpected.length > 0) {
    throw new Error(`Staged bundle contains unsupported entries: ${unexpected.join(', ')}`);
  }
  for (const rel of paths) {
    const absolute = join(bundleDir, ...rel.split('/'));
    const st = lstatSync(absolute);
    files.push({
      path: rel,
      size: st.size,
      sha256: sha256File(absolute),
    });
  }
  return files;
}

function buildManifest({
  bundleId,
  bundleDir,
  packageName,
  packageVersion,
  gitCommit,
  now,
}) {
  const files = computeBundleFiles(bundleDir);
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    bundleId,
    packageName,
    packageVersion,
    gitCommit: gitCommit ?? null,
    createdAt: new Date(now).toISOString(),
    fileCount: files.length,
    files,
  };
}

/**
 * Stage a candidate dsh-body bundle into <updaterHome>/staging/<bundleId>/.
 * The source checkout is read-only; the staged copy is assembled in a temp
 * directory on the same filesystem and renamed into place.
 */
export function stageBundle({
  sourceDir,
  updaterHome = null,
  dshHome = null,
  bundleId,
  gitCommit,
  packageVersion,
  now = Date.now(),
} = {}) {
  validateBundleId(bundleId);
  if (typeof sourceDir !== 'string' || !sourceDir) {
    throw new TypeError('sourceDir is required');
  }
  if (!updaterHome && dshHome) updaterHome = join(resolve(dshHome), 'dsh-body-updater');
  if (typeof updaterHome !== 'string' || !updaterHome) {
    throw new TypeError('updaterHome is required');
  }
  const source = resolve(sourceDir);
  const home = resolve(updaterHome);
  if (!existsSync(source) || !lstatSync(source).isDirectory()) {
    throw new Error(`sourceDir is not a directory: ${source}`);
  }
  const sourcePackagePath = join(source, 'package.json');
  let sourcePackage;
  try {
    sourcePackage = JSON.parse(readFileSync(sourcePackagePath, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read source package.json at ${sourcePackagePath}: ${error.message}`, { cause: error });
  }
  if (!isPlainObject(sourcePackage)) {
    throw new Error(`Invalid source package.json at ${sourcePackagePath}`);
  }
  if (typeof sourcePackage.name !== 'string' || !sourcePackage.name.trim()) {
    throw new Error(`source package.json has no name at ${sourcePackagePath}`);
  }
  let resolvedCommit;
  if (gitCommit !== undefined && gitCommit !== null && gitCommit !== '') {
    if (typeof gitCommit !== 'string' || !gitCommit.trim()) {
      throw new TypeError('gitCommit must be a nonempty string when provided');
    }
    resolvedCommit = gitCommit.trim();
  } else {
    resolvedCommit = resolveGitCommit(source);
  }
  let resolvedVersion = typeof sourcePackage.version === 'string' ? sourcePackage.version.trim() : '';
  if (packageVersion !== undefined && packageVersion !== null && packageVersion !== '') {
    if (typeof packageVersion !== 'string' || !packageVersion.trim()) {
      throw new TypeError('packageVersion must be a nonempty string when provided');
    }
    resolvedVersion = packageVersion.trim();
  }
  if (!resolvedVersion) {
    throw new Error(`source package.json has no version at ${sourcePackagePath}`);
  }

  const stagingRoot = join(home, 'staging');
  mkdirSync(stagingRoot, { recursive: true });
  const tempRoot = mkdtempSync(join(stagingRoot, `.stage-${bundleId}-`));
  const tempBundle = join(tempRoot, 'bundle');
  const finalRoot = join(stagingRoot, bundleId);
  let backupRoot = null;
  try {
    mkdirSync(tempBundle, { recursive: true });
    copySelectedFiles(source, tempBundle, sourcePackage);

    const packagePath = join(tempBundle, 'package.json');
    const stagedPackage = JSON.parse(readFileSync(packagePath, 'utf8'));
    if (!isPlainObject(stagedPackage)) throw new Error('Staged package.json is not an object');
    stagedPackage.version = resolvedVersion;
    if (resolvedCommit) stagedPackage.dshBodyBuild = { gitCommit: resolvedCommit };
    else delete stagedPackage.dshBodyBuild;
    writeFileSync(packagePath, `${JSON.stringify(stagedPackage, null, 2)}\n`);
    const revisionPath = join(tempBundle, '.deployed-git-revision');
    if (resolvedCommit) writeFileSync(revisionPath, `${resolvedCommit}\n`);
    else rmSync(revisionPath, { force: true });

    const manifest = buildManifest({
      bundleId,
      bundleDir: tempBundle,
      packageName: stagedPackage.name,
      packageVersion: stagedPackage.version,
      gitCommit: resolvedCommit,
      now,
    });
    writeFileSync(join(tempRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    if (existsSync(finalRoot)) {
      backupRoot = join(stagingRoot, `.old-${bundleId}-${process.pid}-${Date.now()}`);
      renameSync(finalRoot, backupRoot);
    }
    try {
      renameSync(tempRoot, finalRoot);
    } catch (error) {
      if (backupRoot && existsSync(backupRoot) && !existsSync(finalRoot)) {
        try { renameSync(backupRoot, finalRoot); } catch { /* original error wins */ }
        backupRoot = null;
      }
      throw error;
    }
    if (backupRoot) {
      removePath(backupRoot);
      backupRoot = null;
    }
    const bundleDir = join(finalRoot, 'bundle');
    return {
      ok: true,
      bundleId,
      bundleDir,
      manifestPath: join(finalRoot, 'manifest.json'),
      manifest,
      packageName: manifest.packageName,
      packageVersion: manifest.packageVersion,
      gitCommit: manifest.gitCommit,
      createdAt: manifest.createdAt,
      fileCount: manifest.fileCount,
    };
  } catch (error) {
    if (existsSync(tempRoot)) removePath(tempRoot);
    if (backupRoot && existsSync(backupRoot) && !existsSync(finalRoot)) {
      try { renameSync(backupRoot, finalRoot); } catch { /* ignore */ }
    }
    throw error;
  }
}

export function verifyStagedBundle(updaterHome, bundleId) {
  let bundleDir = null;
  let parsedManifest = null;
  try {
    validateBundleId(bundleId);
    if (typeof updaterHome !== 'string' || !updaterHome) {
      throw new TypeError('updaterHome is required');
    }
    const root = join(resolve(updaterHome), 'staging', bundleId);
    bundleDir = join(root, 'bundle');
    const manifestPath = join(root, 'manifest.json');
    const manifestStat = lstatSync(manifestPath);
    if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
      throw new Error(`Staged manifest is not a regular file: ${manifestPath}`);
    }
    const bundleStat = lstatSync(bundleDir);
    if (!bundleStat.isDirectory() || bundleStat.isSymbolicLink()) {
      throw new Error(`Staged bundle directory is not a real directory: ${bundleDir}`);
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      throw new Error(`Invalid staged manifest JSON at ${manifestPath}: ${error.message}`, { cause: error });
    }
    if (isPlainObject(manifest)) parsedManifest = manifest;
    if (!isPlainObject(manifest) || manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
      throw new Error(`Unsupported staged manifest schemaVersion at ${manifestPath}`);
    }
    if (manifest.bundleId !== bundleId) {
      throw new Error(`Staged manifest bundleId mismatch: expected ${bundleId}, got ${String(manifest.bundleId)}`);
    }
    if (typeof manifest.packageName !== 'string' || !manifest.packageName
      || typeof manifest.packageVersion !== 'string' || !manifest.packageVersion) {
      throw new Error('Staged manifest is missing packageName/packageVersion');
    }
    if (manifest.gitCommit !== null && (typeof manifest.gitCommit !== 'string' || !manifest.gitCommit.trim())) {
      throw new Error('Staged manifest gitCommit must be null or a nonempty string');
    }
    if (!Array.isArray(manifest.files) || !Number.isSafeInteger(manifest.fileCount)
      || manifest.fileCount !== manifest.files.length) {
      throw new Error('Staged manifest file list/count is invalid');
    }
    const listed = new Map();
    for (const entry of manifest.files) {
      if (!isPlainObject(entry)
        || typeof entry.path !== 'string' || !entry.path
        || isAbsolute(entry.path) || entry.path.split('/').some((part) => part === '' || part === '.' || part === '..')
        || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.sha256)
        || !Number.isSafeInteger(entry.size) || entry.size < 0) {
        throw new Error('Staged manifest contains an invalid file entry');
      }
      if (listed.has(entry.path)) throw new Error(`Staged manifest lists duplicate file ${entry.path}`);
      listed.set(entry.path, entry);
    }
    const unexpected = [];
    const actualPaths = walkRegularFiles(bundleDir, {
      onSymlink(rel) { unexpected.push(`symlink:${rel}`); },
      onOther(rel) { unexpected.push(`special:${rel}`); },
    });
    if (unexpected.length > 0) {
      throw new Error(`Staged bundle contains unsupported entries: ${unexpected.join(', ')}`);
    }
    const actualSet = new Set(actualPaths);
    if (actualSet.size !== listed.size) {
      const missing = [...listed.keys()].filter((rel) => !actualSet.has(rel));
      const extra = [...actualSet].filter((rel) => !listed.has(rel));
      throw new Error(`Staged bundle file set differs from manifest (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`);
    }
    for (const rel of actualPaths) {
      const expected = listed.get(rel);
      if (!expected) throw new Error(`Staged bundle has unregistered file ${rel}`);
      const absolute = join(bundleDir, ...rel.split('/'));
      const st = lstatSync(absolute);
      if (st.size !== expected.size) {
        throw new Error(`Staged bundle file size mismatch for ${rel}`);
      }
      const digest = sha256File(absolute);
      if (digest !== expected.sha256) {
        throw new Error(`Staged bundle sha256 mismatch for ${rel}`);
      }
    }
    return { ok: true, manifest, bundleDir };
  } catch (error) {
    return {
      ok: false,
      manifest: parsedManifest,
      bundleDir,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function listStagedBundles(updaterHome) {
  if (typeof updaterHome !== 'string' || !updaterHome) return [];
  const stagingRoot = join(resolve(updaterHome), 'staging');
  let entries;
  try {
    entries = readdirSync(stagingRoot, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const bundles = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !BUNDLE_ID_PATTERN.test(entry.name)) continue;
    const result = verifyStagedBundle(updaterHome, entry.name);
    bundles.push({
      bundleId: entry.name,
      ...result,
    });
  }
  bundles.sort((left, right) => left.bundleId.localeCompare(right.bundleId));
  return bundles;
}
