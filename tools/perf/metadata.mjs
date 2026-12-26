import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJsonString, sha256Json } from '../model-validation/version.mjs';

const DEFAULT_MAX_PENDING_ACTIONS = 1000;

function isOutside(rootDir, targetPath) {
  const rel = relative(rootDir, targetPath);
  return isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`);
}

function safeExec(command, args, cwd) {
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trimEnd();
  } catch {
    return null;
  }
}

export function inspectStorageMedium(dirPath) {
  const target = resolve(dirPath);
  const dfOut = safeExec('df', ['-T', target], target);
  if (dfOut) {
    const lines = dfOut.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length >= 2) {
      const cols = lines[lines.length - 1].split(/\s+/);
      if (cols.length >= 7) {
        const filesystem = cols[0];
        const fstype = cols[1];
        const mountpoint = cols.slice(6).join(' ');
        return {
          dir: target,
          filesystem,
          fstype,
          mountpoint,
          isTmpfs: fstype === 'tmpfs' || fstype === 'ramfs',
          source: 'df -T',
        };
      }
    }
  }
  try {
    const mounts = readFileSync('/proc/mounts', 'utf8').split('\n').filter(Boolean);
    let best = null;
    for (const line of mounts) {
      const parts = line.split(' ');
      if (parts.length < 3) continue;
      const [filesystem, mountpoint, fstype] = parts;
      const matches = mountpoint === '/' || target === mountpoint || target.startsWith(`${mountpoint}/`);
      if (matches && (!best || mountpoint.length > best.mountpoint.length)) {
        best = {
          dir: target,
          filesystem,
          fstype,
          mountpoint,
          isTmpfs: fstype === 'tmpfs' || fstype === 'ramfs',
          source: '/proc/mounts',
        };
      }
    }
    if (best) return best;
  } catch {
    // Non-Linux or unreadable /proc/mounts.
  }
  return {
    dir: target,
    filesystem: null,
    fstype: null,
    mountpoint: null,
    isTmpfs: null,
    source: null,
  };
}

export function inspectGitRepo(dirPath) {
  const cwd = resolve(dirPath);
  const topLevel = safeExec('git', ['rev-parse', '--show-toplevel'], cwd);
  if (!topLevel) {
    return {
      isGitRepo: false,
      root: null,
      head: null,
      branch: null,
      dirty: null,
      statusLines: [],
      diffSha256: null,
    };
  }
  const head = safeExec('git', ['rev-parse', 'HEAD'], topLevel);
  const branch = safeExec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], topLevel);
  const statusText = safeExec('git', ['status', '--porcelain'], topLevel) ?? '';
  const statusLines = statusText ? statusText.split('\n').filter(Boolean) : [];
  const dirty = statusLines.length > 0;
  let diffSha256 = null;
  if (dirty) {
    const hash = createHash('sha256');
    const diffTracked = safeExec('git', ['diff', 'HEAD'], topLevel) ?? '';
    hash.update('TRACKED\n', 'utf8');
    hash.update(diffTracked, 'utf8');
    hash.update('\nSTATUS\n', 'utf8');
    hash.update(statusLines.join('\n'), 'utf8');
    diffSha256 = hash.digest('hex');
  }
  return {
    isGitRepo: true,
    root: topLevel,
    head,
    branch,
    dirty,
    statusLines,
    diffSha256,
  };
}

export function inspectAddons(sourceManifestPath, loadedScriptUrls, mainRepoRoot) {
  const resolvedMainRoot = realpathSync(resolve(mainRepoRoot));
  const candidates = new Map();

  const recordCandidate = (realFilePath, role) => {
    if (!isOutside(resolvedMainRoot, realFilePath)) return;
    const repoTop = safeExec('git', ['rev-parse', '--show-toplevel'], dirname(realFilePath));
    const key = repoTop ? realpathSync(repoTop) : dirname(realFilePath);
    let entry = candidates.get(key);
    if (!entry) {
      entry = {
        path: key,
        git: repoTop ? inspectGitRepo(repoTop) : null,
        manifestFiles: new Set(),
        scripts: new Set(),
      };
      candidates.set(key, entry);
    }
    if (role === 'manifest') entry.manifestFiles.add(realFilePath);
    else entry.scripts.add(realFilePath);
  };

  if (sourceManifestPath) {
    const nsfwPath = join(dirname(resolve(sourceManifestPath)), 'body-modules-nsfw.json');
    if (existsSync(nsfwPath)) {
      recordCandidate(realpathSync(nsfwPath), 'manifest');
    }
  }
  for (const scriptUrl of loadedScriptUrls ?? []) {
    try {
      const absPath = scriptUrl.startsWith('file:') ? fileURLToPath(scriptUrl) : resolve(scriptUrl);
      if (existsSync(absPath)) {
        recordCandidate(realpathSync(absPath), 'script');
      }
    } catch {
      // Ignore unresolvable entries; module list still records scriptRef.
    }
  }

  return [...candidates.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((entry) => ({
      path: entry.path,
      git: entry.git,
      manifestFiles: [...entry.manifestFiles].sort(),
      scripts: [...entry.scripts].sort(),
    }));
}

export function computeParameterDigest({
  parameterFiles = null,
  parameterOverrides = {},
  thermalDefaults = {},
} = {}) {
  const filesObject = parameterFiles && typeof parameterFiles === 'object' ? parameterFiles : {};
  const fileKeys = Object.keys(filesObject).sort();
  return {
    parameterFileCount: fileKeys.length,
    parameterFilesDigest: fileKeys.length > 0 ? sha256Json(filesObject) : null,
    parameterOverridesDigest: sha256Json(parameterOverrides ?? {}),
    thermalDefaultsDigest: sha256Json(thermalDefaults ?? {}),
    combinedDigest: sha256Json({
      parameterFiles: filesObject,
      parameterOverrides: parameterOverrides ?? {},
      thermalDefaults: thermalDefaults ?? {},
    }),
    sampleKeysPreview: canonicalJsonString(fileKeys.slice(0, 5)),
  };
}

export function collectBenchmarkMetadata({
  repoRoot,
  stateDir,
  sourceManifestPath,
  checkpointMode,
  gateway,
  buildInfo,
  loadedManifest,
  parameterFiles,
  timezoneOffsetMin,
  requireBinding,
  seed,
  startWallTimeMs,
  loadavgBefore,
  loadavgAfter,
  runtimeCaps,
}) {
  const git = inspectGitRepo(repoRoot);
  const schema = gateway.getSchema();
  const config = gateway.getConfig();
  const health = gateway.getHealth();
  const loadedScriptUrls = (loadedManifest?.scripts ?? []).map((entry) => entry.url);
  const addons = inspectAddons(sourceManifestPath, loadedScriptUrls, repoRoot);
  const paramDigest = computeParameterDigest({
    parameterFiles,
    parameterOverrides: config.parameters,
    thermalDefaults: config.thermalDefaults,
  });
  const modules = (schema.modules ?? [])
    .map((mod) => ({
      id: mod.id,
      origin: mod.origin,
      scriptRef: mod.scriptRef ?? null,
      stateVersion: mod.stateVersion ?? null,
      modelVersion: mod.modelVersion ?? null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const cpus = os.cpus();

  return {
    git,
    buildInfo: buildInfo ?? null,
    assembly: {
      sourceManifestPath: sourceManifestPath ? resolve(sourceManifestPath) : null,
      sourceManifestRealpath: sourceManifestPath && existsSync(sourceManifestPath) ? realpathSync(sourceManifestPath) : null,
      checkpointMode,
      checkpointVersion: health.checkpointVersion,
      sourceKind: config.sourceKind,
      partCount: health.partCount,
      scriptCount: loadedManifest?.scripts?.length ?? modules.length,
      startupScriptCount: loadedManifest?.initializers?.length ?? 0,
      nsfw: config.nsfw,
      nsfwSexual: config.nsfwSexual,
      nsfwLactation: config.nsfwLactation,
      addons,
      modules,
    },
    parameters: {
      parameterFileCount: paramDigest.parameterFileCount,
      parameterFilesDigest: paramDigest.parameterFilesDigest,
      parameterOverridesDigest: paramDigest.parameterOverridesDigest,
      thermalDefaultsDigest: paramDigest.thermalDefaultsDigest,
      combinedDigest: paramDigest.combinedDigest,
    },
    timezone: {
      profileTimezoneOffsetMin: timezoneOffsetMin,
      effectiveProfileTimezoneOffsetMin: config.profile?.timezoneOffsetMin ?? null,
      hostTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
      envTZ: process.env.TZ ?? null,
    },
    binding: {
      requireBinding: Boolean(requireBinding),
      boundSessionId: health.boundSessionId ?? null,
      dormant: Boolean(health.dormant),
    },
    capacities: {
      heartbeatIntervalMs: runtimeCaps.heartbeatIntervalMs,
      catchUpMinutes: config.catchUpMinutes,
      scriptTimeoutMs: config.scriptTimeoutMs,
      maxActionRecords: runtimeCaps.maxActionRecords,
      actionRetentionMs: runtimeCaps.actionRetentionMs,
      maxNotifications: runtimeCaps.maxNotifications,
      maxCheckpointBytes: runtimeCaps.maxCheckpointBytes,
      maxStateHistory: runtimeCaps.maxStateHistory,
      maxNotificationHistory: runtimeCaps.maxNotificationHistory,
      maxPendingActions: DEFAULT_MAX_PENDING_ACTIONS,
    },
    runtime: {
      nodeVersion: process.version,
      v8Version: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
      cpuCount: cpus.length,
      cpuModel: cpus[0]?.model ?? null,
      cpuSpeedMhz: cpus[0]?.speed ?? null,
      totalMemBytes: os.totalmem(),
      freeMemBytes: os.freemem(),
      loadavgBefore: loadavgBefore ?? null,
      loadavgAfter: loadavgAfter ?? os.loadavg(),
    },
    storage: inspectStorageMedium(stateDir),
    reproducibility: {
      seed,
      startWallTimeMs,
      legacyStatePathIsolated: true,
      autoTick: false,
      port: 0,
    },
  };
}
