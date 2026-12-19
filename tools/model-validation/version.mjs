/*
 * 离线验证与参数/证据版本指纹模块（仅使用 node:crypto / node:fs / node:path）。
 * 所有摘要均基于“对象键排序、数组保序”的规范化 JSON 计算 SHA-256，
 * 不包含时间戳与绝对路径，确保跨环境确定性重现。
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPlainObject as isRecord } from '../../json-safe.js';
import { ALLOWED_PARAMETER_STATUSES, SOURCED_PARAMETER_STATUSES } from '../../lib/parameters.js';

const ALLOWED_STATUS_SET = new Set(ALLOWED_PARAMETER_STATUSES);
const SOURCED_STATUS_SET = new Set(SOURCED_PARAMETER_STATUSES);

export const DEFAULT_EXCLUDED_PREFIXES = Object.freeze([
  'organs/human-organs/sexual-response/',
]);

export function canonicalizeJson(value, path = '$') {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`${path}: non-finite number cannot be serialized deterministically`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => canonicalizeJson(item, `${path}[${idx}]`));
  }
  if (isRecord(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const val = value[key];
      if (val === undefined) {
        throw new Error(`${path}.${key}: undefined is not JSON-safe`);
      }
      out[key] = canonicalizeJson(val, `${path}.${key}`);
    }
    return out;
  }
  throw new Error(`${path}: unsupported value type "${typeof value}"`);
}

export function canonicalJsonString(value) {
  return JSON.stringify(canonicalizeJson(value));
}

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sha256Json(value) {
  return sha256Text(canonicalJsonString(value));
}

export function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

export function toPosixPath(p) {
  return p.split('\\').join('/');
}

export function resolveRepoRelativePath(repoRoot, relPath, label = 'path') {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new Error(`${label} must be a non-empty relative path`);
  }
  if (isAbsolute(relPath) || relPath.startsWith('file:')) {
    throw new Error(`${label} must be a repository-relative path, got "${relPath}"`);
  }
  const normalized = toPosixPath(relPath.trim());
  const absPath = resolve(repoRoot, normalized);
  const rel = toPosixPath(relative(repoRoot, absPath));
  if (rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`${label} "${relPath}" escapes repository root`);
  }
  return { absPath, relPath: rel };
}

function walkFiles(dirPath, predicate, { repoRoot, excludePrefixes }) {
  if (!existsSync(dirPath)) return [];
  const results = [];
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      const rel = toPosixPath(relative(repoRoot, fullPath));
      if (excludePrefixes.some((prefix) => rel === prefix.replace(/\/$/, '') || rel.startsWith(prefix))) {
        continue;
      }
      if (entry.isSymbolicLink()) {
        // 避免追踪指向外部包（如 dsh-body-nsfw）的符号链接造成环境漂移。
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && predicate(rel)) {
        results.push({ relPath: rel, absPath: fullPath });
      }
    }
  }
  results.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return results;
}

/**
 * 读取仓库核心参数清单（`organs/**` 与 `lib/**` 的 `*.parameters.json`，默认排除外挂 NSFW 符号链接）。
 */
export function loadParameterCatalog(
  repoRoot,
  { excludePrefixes = DEFAULT_EXCLUDED_PREFIXES } = {},
) {
  const files = [
    ...walkFiles(join(repoRoot, 'organs'), (rel) => rel.endsWith('.parameters.json'), { repoRoot, excludePrefixes }),
    ...walkFiles(join(repoRoot, 'lib'), (rel) => rel.endsWith('.parameters.json'), { repoRoot, excludePrefixes }),
  ].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const byId = new Map();
  const fileDigests = [];
  const statusCounts = Object.fromEntries(ALLOWED_PARAMETER_STATUSES.map((status) => [status, 0]));

  for (const file of files) {
    const raw = JSON.parse(readFileSync(file.absPath, 'utf8'));
    if (raw?.schemaVersion !== 1 || typeof raw?.owner !== 'string' || !Array.isArray(raw?.parameters)) {
      throw new Error(`Invalid parameter file ${file.relPath}`);
    }
    fileDigests.push({ path: file.relPath, sha256: sha256File(file.absPath) });
    for (const entry of raw.parameters) {
      if (typeof entry?.id !== 'string' || !entry.id.startsWith(`${raw.owner}.`)) {
        throw new Error(`${file.relPath}: invalid parameter id "${String(entry?.id)}"`);
      }
      if (!ALLOWED_STATUS_SET.has(entry.status)) {
        throw new Error(`${file.relPath}: parameter ${entry.id} has invalid status "${String(entry.status)}"`);
      }
      if (SOURCED_STATUS_SET.has(entry.status) && (typeof entry.source !== 'string' || entry.source.trim() === '')) {
        throw new Error(`${file.relPath}: parameter ${entry.id} with status "${entry.status}" requires a source`);
      }
      if (byId.has(entry.id)) {
        throw new Error(`Duplicate parameter id ${entry.id} across ${byId.get(entry.id).file} and ${file.relPath}`);
      }
      statusCounts[entry.status] += 1;
      byId.set(entry.id, {
        id: entry.id,
        file: file.relPath,
        owner: raw.owner,
        unit: entry.unit ?? null,
        value: entry.value,
        status: entry.status,
        range: Array.isArray(entry.range) ? [...entry.range] : null,
        source: entry.source ?? null,
        note: entry.note ?? null,
      });
    }
  }

  return {
    byId,
    files: fileDigests,
    setSha256: sha256Json(fileDigests),
    statusCounts,
  };
}

function collectRuntimeCodeFiles(repoRoot, scriptUrls, { excludePrefixes = DEFAULT_EXCLUDED_PREFIXES } = {}) {
  const byRel = new Map();
  const addFile = (absPath) => {
    if (!existsSync(absPath)) return;
    if (!statSync(absPath).isFile()) return;
    const rel = toPosixPath(relative(repoRoot, absPath));
    if (rel.startsWith('..') || isAbsolute(rel)) return;
    if (excludePrefixes.some((prefix) => rel === prefix.replace(/\/$/, '') || rel.startsWith(prefix))) return;
    byRel.set(rel, absPath);
  };

  addFile(join(repoRoot, 'json-safe.js'));
  addFile(join(repoRoot, 'tools/scenario-actions.mjs'));
  for (const dir of ['gateway', 'lib', 'tools/model-validation']) {
    for (const file of walkFiles(
      join(repoRoot, dir),
      (rel) => rel.endsWith('.js') || rel.endsWith('.mjs') || rel.endsWith('.ts'),
      { repoRoot, excludePrefixes },
    )) {
      byRel.set(file.relPath, file.absPath);
    }
  }

  const scriptDirs = new Set();
  for (const url of scriptUrls ?? []) {
    const absScript = url.startsWith('file:') ? fileURLToPath(url) : resolve(repoRoot, url);
    addFile(absScript);
    scriptDirs.add(dirname(absScript));
  }
  for (const dir of scriptDirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs') || entry.name.endsWith('.ts')) {
        addFile(join(dir, entry.name));
      }
    }
  }

  const entries = [...byRel.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, absPath]) => ({ path, sha256: sha256File(absPath) }));
  return entries;
}

export function computeVersions({
  repoRoot,
  manifestPath,
  scriptUrls = [],
  mountedParameterPaths = null,
  parameterOverrides = {},
  sourceIndexPath = 'organs/human-organs/references/source-index.csv',
  notePaths = [],
  scenarioPath = null,
  datasetPath = null,
  excludePrefixes = DEFAULT_EXCLUDED_PREFIXES,
}) {
  const sortedOverrides = canonicalizeJson(parameterOverrides ?? {});

  let parameterFiles;
  if (Array.isArray(mountedParameterPaths)) {
    const unique = [...new Set(mountedParameterPaths)].sort();
    parameterFiles = unique.map((relPath) => {
      const { absPath, relPath: normalized } = resolveRepoRelativePath(repoRoot, relPath, 'mountedParameterPath');
      return { path: normalized, sha256: sha256File(absPath) };
    });
  } else {
    parameterFiles = loadParameterCatalog(repoRoot, { excludePrefixes }).files;
  }

  const srcIdx = resolveRepoRelativePath(repoRoot, sourceIndexPath, 'sourceIndexPath');
  const sourceIndexSha256 = sha256File(srcIdx.absPath);
  const uniqueNotes = [...new Set(notePaths.filter(Boolean))].sort();
  const noteDigests = uniqueNotes.map((relPath) => {
    const { absPath, relPath: normalized } = resolveRepoRelativePath(repoRoot, relPath, 'notePath');
    return { path: normalized, sha256: sha256File(absPath) };
  });
  const evidenceSha256 = sha256Json({ sourceIndexSha256, notes: noteDigests });

  const manifestResolved = manifestPath
    ? resolveRepoRelativePath(repoRoot, manifestPath, 'manifestPath')
    : null;
  const manifestSha256 = manifestResolved ? sha256File(manifestResolved.absPath) : null;
  const runtimeEntries = collectRuntimeCodeFiles(repoRoot, scriptUrls, { excludePrefixes });
  const runtimeSha256 = sha256Json(runtimeEntries);

  const scenarioResolved = scenarioPath
    ? resolveRepoRelativePath(repoRoot, scenarioPath, 'scenarioPath')
    : null;
  const datasetResolved = datasetPath
    ? resolveRepoRelativePath(repoRoot, datasetPath, 'datasetPath')
    : null;

  return {
    parameters: {
      setSha256: sha256Json(parameterFiles),
      files: parameterFiles,
      overrides: sortedOverrides,
      overridesSha256: sha256Json(sortedOverrides),
    },
    evidence: {
      sourceIndexPath: srcIdx.relPath,
      sourceIndexSha256,
      notes: noteDigests,
      sha256: evidenceSha256,
    },
    code: {
      manifestPath: manifestResolved?.relPath ?? null,
      manifestSha256,
      runtimeSha256,
    },
    ...(scenarioResolved ? {
      scenario: {
        path: scenarioResolved.relPath,
        sha256: sha256File(scenarioResolved.absPath),
      },
    } : {}),
    ...(datasetResolved ? {
      dataset: {
        path: datasetResolved.relPath,
        sha256: sha256File(datasetResolved.absPath),
      },
    } : {}),
  };
}

export function computeControls({
  initialSnapshot,
  normalizedActionsByMinute,
  replayOptions,
  manifestSha256,
  scenarioSha256,
  heartbeatSeconds = 60,
  actionLagRounds = 1,
}) {
  const initialStateSha256 = sha256Json(initialSnapshot);
  const actionsSha256 = sha256Json(normalizedActionsByMinute);
  const payload = {
    initialStateSha256,
    actionsSha256,
    startWallTimeMs: replayOptions.startWallTimeMs,
    timezoneOffsetMin: replayOptions.timezoneOffsetMin,
    profile: replayOptions.profile,
    heartbeatSeconds,
    actionLagRounds,
    manifestSha256,
    scenarioSha256,
  };
  return {
    ...payload,
    controlSha256: sha256Json(payload),
  };
}

export function computeReplayKey(controls, parametersVersion) {
  return sha256Json({
    controlSha256: controls.controlSha256,
    parameterSetSha256: parametersVersion.setSha256,
    overridesSha256: parametersVersion.overridesSha256,
  });
}
