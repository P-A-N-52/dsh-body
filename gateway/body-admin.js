import {
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startGateway } from '../gateway.js';
import { isPlainObject as isRecord } from '../json-safe.js';
import { writeJsonAtomically, writeTextAtomically } from '../lib/atomic-write.js';
import { isCatalogItemId } from '../lib/food-catalog.js';
import { bodyFileReference, bodyFileUrl } from '../lib/body-files.js';
import { createBodyFacade, readBodiesConfig, resolveBodySpecs } from '../multibody.js';
import {
  createCheckpointStore,
  DISALLOWED_PART_KEYS,
  emptyCheckpoint,
  fromOwnEntries,
  preparedCheckpointVersion,
} from './checkpoint.js';
import { inspectReconcilePendingActions } from './actions.js';
import { getBuildInfo } from './build-info.js';
import { readManifest, readManifestFile, restoreBodyManifest, saveBodyManifest } from './config.js';
import { jsonValuesEqual } from './logs.js';
import { buildPartVersions, carryPartVersions } from './migration.js';
import { createBodyRunner } from './runner.js';
import { acquireStateOwner, canonicalStatePath, reserveStateOwner } from './state-owner.js';
import { applyStartupScripts, startupRecord } from './startup.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_MANIFEST_PATH = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const ALLOWED_THERMAL_KEYS = new Set([
  'thermoregulation.setpointC',
  'normalCoreMinC',
  'normalCoreMaxC',
  'ambientComfortMinC',
  'ambientComfortMaxC',
]);
const VALID_BODY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const DEFAULT_WRITE_FREEZE_REASON = 'Body Gateway writes are frozen for plugin update';

const BUILTIN_PRESETS = [
  { id: 'adult-default', label: '标准成人（46 部位）', relPath: 'body-modules.json' },
  { id: 'adult-female', label: '女性成人（49 部位）', relPath: 'body-modules.female.json' },
  { id: 'adult-male', label: '男性成人（48 部位）', relPath: 'body-modules.male.json' },
  { id: 'adult-lipid', label: '脂质代谢扩展（53 部位）', relPath: 'organs/presets/human-lipid/body-modules.json' },
];

let cachedParameterCatalog = null;
let cachedModuleCatalog = null;

export function invalidateCatalogCaches() {
  cachedParameterCatalog = null;
  cachedModuleCatalog = null;
}

function createStoppingError() {
  const error = new Error('Body registry is stopping');
  error.code = 'dsh-body/stopping';
  return error;
}

function createWriteFrozenError(reason) {
  const error = new Error(reason || DEFAULT_WRITE_FREEZE_REASON);
  error.code = 'DSH_WRITE_FROZEN';
  error.statusCode = 503;
  return error;
}

function createValidationError(message) {
  const error = new Error(message);
  error.code = 'dsh-body/validation-failed';
  return error;
}

function formatPreflightError(error) {
  const msg = error instanceof Error ? error.message : String(error);
  const causeMsg = error?.cause instanceof Error ? error.cause.message : '';
  return causeMsg && !msg.includes(causeMsg) ? `${msg}: ${causeMsg}` : msg;
}

function atomicWriteJson(filePath, data) {
  writeJsonAtomically(filePath, data);
}

const MANAGED_BACKUP_KEEP = 5;

function backupFileIfExists(filePath, stamp) {
  if (!existsSync(filePath)) return null;
  const backupPath = `${filePath}.bak.${stamp}`;
  copyFileSync(filePath, backupPath);
  return backupPath;
}

function warnManagedBackupError(message, error) {
  try {
    console.warn(message, error);
  } catch {
    // Backup maintenance warnings must never fail the managed write.
  }
}

function pruneManagedBackups(filePath, { keep = MANAGED_BACKUP_KEEP, protect = [] } = {}) {
  try {
    const target = resolve(filePath);
    const directory = dirname(target);
    const prefix = `${basename(target)}.bak.`;
    const keepCount = Number.isInteger(keep) && keep > 0 ? keep : MANAGED_BACKUP_KEEP;
    const protectedPaths = new Set(
      [target, ...(Array.isArray(protect) ? protect : [protect])]
        .filter((entry) => typeof entry === 'string' && entry)
        .map((entry) => resolve(entry)),
    );
    const entries = [];
    for (const name of readdirSync(directory)) {
      if (!name.startsWith(prefix)) continue;
      const suffix = name.slice(prefix.length);
      if (!/^\d+$/.test(suffix)) continue;
      const candidate = join(directory, name);
      if (candidate === target) continue;
      let stats;
      try {
        stats = lstatSync(candidate);
      } catch (error) {
        warnManagedBackupError(`Could not inspect managed backup ${candidate}`, error);
        continue;
      }
      if (!stats.isFile()) continue;
      entries.push({ path: candidate, stamp: BigInt(suffix) });
    }
    entries.sort((a, b) => {
      if (a.stamp !== b.stamp) return a.stamp > b.stamp ? -1 : 1;
      return a.path.localeCompare(b.path);
    });
    const retained = new Set();
    if (entries.length > 0) retained.add(entries[0].path);
    for (const entry of entries) {
      if (protectedPaths.has(entry.path)) retained.add(entry.path);
    }
    const capacity = Math.max(keepCount, retained.size);
    for (const entry of entries) {
      if (retained.size >= capacity) break;
      retained.add(entry.path);
    }
    for (const entry of entries) {
      if (retained.has(entry.path)) continue;
      try {
        unlinkSync(entry.path);
      } catch (error) {
        warnManagedBackupError(`Could not delete expired managed backup ${entry.path}`, error);
      }
    }
  } catch (error) {
    warnManagedBackupError(`Could not prune managed backups for ${filePath}`, error);
  }
}

function walkParameterFiles(dirPath, out = []) {
  if (!existsSync(dirPath)) return out;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'references') continue;
      walkParameterFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.parameters.json')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 只读扫描仓库全部 *.parameters.json 字典（绝不修改参数文件），供配置表单检索与范围校验。
 */
export function listParameterCatalog() {
  if (cachedParameterCatalog) return cachedParameterCatalog;
  const files = [
    ...walkParameterFiles(join(PACKAGE_ROOT, 'organs')),
    ...walkParameterFiles(join(PACKAGE_ROOT, 'lib')),
  ];
  const entries = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(parsed?.parameters)) continue;
      const fileRef = bodyFileReference(file);
      for (const item of parsed.parameters) {
        if (!isRecord(item) || typeof item.id !== 'string') continue;
        entries.push({
          id: item.id,
          owner: typeof parsed.owner === 'string' ? parsed.owner : null,
          fileRef,
          defaultValue: item.value ?? null,
          unit: typeof item.unit === 'string' ? item.unit : '',
          status: typeof item.status === 'string' ? item.status : 'design',
          range: Array.isArray(item.range) && item.range.length === 2 ? item.range : null,
          notes: typeof item.note === 'string' ? item.note : '',
        });
      }
    } catch {
      // ignore unreadable non-standard files
    }
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  cachedParameterCatalog = entries;
  return entries;
}

const KNOWN_FACTORY_PART_IDS = {
  'organs/human-organs/skeletal-muscle/glucose-uptake.ts': 'muscleGlucose',
  'organs/human-organs/skeletal-muscle/regions/head.ts': 'muscleHead',
  'organs/human-organs/skeletal-muscle/regions/trunk.ts': 'muscleTrunk',
  'organs/human-organs/skeletal-muscle/regions/limbs.ts': 'muscleLimbs',
  'organs/human-organs/stomach/hydration-lipid.ts': 'stomach',
  'organs/human-compartments/body-water/water.injection.ts': 'bodyFluid',
  'organs/human-compartments/glucose/glucose.injection.ts': 'glucose',
};

function inferPartIdFromRef(ref) {
  if (Object.hasOwn(KNOWN_FACTORY_PART_IDS, ref)) return KNOWN_FACTORY_PART_IDS[ref];
  try {
    const absPath = fileURLToPath(bodyFileUrl(ref));
    const src = readFileSync(absPath, 'utf8');
    const match = src.match(/export\s+const\s+id(?:\s*:\s*[^=]+)?\s*=\s*['"]([^'"]+)['"]/);
    if (match?.[1]) return match[1];
  } catch {
    // ignore unreadable
  }
  return basename(ref).replace(/\.[^.]+$/, '');
}

/**
 * 只读收集受信任的内置预设与可选模块清单（不含宿主机越权路径）。
 */
export function listAvailablePresetsAndModules() {
  if (cachedModuleCatalog) return cachedModuleCatalog;
  const presets = [];
  const modulesByRef = new Map();

  for (const preset of BUILTIN_PRESETS) {
    const fullPath = join(PACKAGE_ROOT, preset.relPath);
    if (!existsSync(fullPath)) continue;
    try {
      const manifest = readManifest(fullPath);
      const saved = saveBodyManifest(manifest);
      const scriptRefs = saved.scripts.map((s) => (typeof s === 'string' ? s : s.path));
      presets.push({
        id: preset.id,
        label: preset.label,
        relPath: preset.relPath,
        scriptCount: scriptRefs.length,
        scripts: saved.scripts,
        startupScripts: saved.startupScripts,
      });
      for (const entry of saved.scripts) {
        const ref = typeof entry === 'string' ? entry : entry.path;
        if (!modulesByRef.has(ref)) {
          modulesByRef.set(ref, {
            ref,
            partId: inferPartIdFromRef(ref),
            fileName: basename(ref),
            entry,
            presets: [preset.id],
          });
        } else {
          modulesByRef.get(ref).presets.push(preset.id);
        }
      }
    } catch {
      // ignore invalid preset
    }
  }

  // Optional NSFW DLC manifest if linked
  const nsfwManifestPath = join(PACKAGE_ROOT, 'body-modules-nsfw.json');
  const nsfwPresent = existsSync(nsfwManifestPath);
  if (nsfwPresent) {
    try {
      const nsfwManifest = readManifestFile(nsfwManifestPath);
      const saved = saveBodyManifest(nsfwManifest);
      for (const entry of saved.scripts) {
        const ref = typeof entry === 'string' ? entry : entry.path;
        if (!modulesByRef.has(ref)) {
          modulesByRef.set(ref, {
            ref,
            partId: inferPartIdFromRef(ref),
            fileName: basename(ref),
            entry,
            presets: ['nsfw-dlc'],
          });
        }
      }
    } catch {
      // ignore
    }
  }

  // Optional fluid-injection paired scripts
  const injRefs = [
    'organs/human-compartments/body-water/water.injection.ts',
    'organs/human-compartments/glucose/glucose.injection.ts',
  ];
  for (const ref of injRefs) {
    if (existsSync(join(PACKAGE_ROOT, ref)) && !modulesByRef.has(ref)) {
      modulesByRef.set(ref, {
        ref,
        partId: inferPartIdFromRef(ref),
        fileName: basename(ref),
        entry: ref,
        presets: ['injection-variant'],
      });
    }
  }

  cachedModuleCatalog = {
    presets,
    nsfwPackPresent: nsfwPresent,
    modules: [...modulesByRef.values()],
  };
  return cachedModuleCatalog;
}

const ALLOWED_PROFILE_KEYS = new Set([
  'weightKg',
  'heightCm',
  'bodyFatPercent',
  'timezoneOffsetMin',
  'lactating',
  'favoriteFoodIds',
]);
const ALLOWED_CONFIG_KEYS = new Set([
  'active',
  'nsfw',
  'nsfwSexual',
  'nsfwLactation',
  'profile',
  'parameters',
  'parametersPatch',
  'deleteParameters',
  'thermalDefaults',
]);
const CONFIG_ENVELOPE_KEYS = new Set(['bodyId', 'kind']);

function validateProfileInput(rawProfile, { rejectUnknown = false } = {}) {
  const errors = [];
  if (rawProfile === null || rawProfile === undefined) {
    return { profile: null, errors };
  }
  if (!isRecord(rawProfile)) {
    return { profile: null, errors: ['profile 必须是对象'] };
  }
  if (rejectUnknown) {
    for (const key of Object.keys(rawProfile)) {
      if (!ALLOWED_PROFILE_KEYS.has(key)) {
        errors.push(`不支持的 profile 字段: ${key}`);
      }
    }
  }
  const out = {};
  if (rawProfile.weightKg !== undefined && rawProfile.weightKg !== null) {
    const w = Number(rawProfile.weightKg);
    if (!Number.isFinite(w) || w < 20 || w > 300) {
      errors.push('weightKg 必须为 20–300 kg 之间的有限数字');
    } else {
      out.weightKg = w;
    }
  }
  if (rawProfile.heightCm !== undefined && rawProfile.heightCm !== null) {
    const h = Number(rawProfile.heightCm);
    if (!Number.isFinite(h) || h < 80 || h > 250) {
      errors.push('heightCm 必须为 80–250 cm 之间的有限数字');
    } else {
      out.heightCm = h;
    }
  }
  if (rawProfile.bodyFatPercent !== undefined) {
    if (rawProfile.bodyFatPercent === null || rawProfile.bodyFatPercent === '') {
      out.bodyFatPercent = null;
    } else {
      const bf = Number(rawProfile.bodyFatPercent);
      if (!Number.isFinite(bf) || bf < 0 || bf > 100) {
        errors.push('bodyFatPercent 必须为 0–100 之间的有限数字或 null');
      } else {
        out.bodyFatPercent = bf;
      }
    }
  }
  if (rawProfile.timezoneOffsetMin !== undefined) {
    if (rawProfile.timezoneOffsetMin === null || rawProfile.timezoneOffsetMin === '') {
      out.timezoneOffsetMin = null;
    } else {
      const tz = Number(rawProfile.timezoneOffsetMin);
      if (!Number.isInteger(tz) || tz < -720 || tz > 840) {
        errors.push('timezoneOffsetMin 必须为 -720 到 840 分钟的整数或 null');
      } else {
        out.timezoneOffsetMin = tz;
      }
    }
  }
  if (rawProfile.lactating !== undefined) {
    if (typeof rawProfile.lactating !== 'boolean') {
      errors.push('lactating 必须为布尔值');
    } else {
      out.lactating = rawProfile.lactating;
    }
  }
  if (rawProfile.favoriteFoodIds !== undefined) {
    if (rawProfile.favoriteFoodIds === null) {
      out.favoriteFoodIds = [];
    } else if (!Array.isArray(rawProfile.favoriteFoodIds)) {
      errors.push('favoriteFoodIds 必须为目录单品 ID 数组或 null');
    } else {
      const deduped = [];
      const seen = new Set();
      let valid = true;
      for (const entry of rawProfile.favoriteFoodIds) {
        if (typeof entry !== 'string' || !entry.trim()) {
          errors.push('favoriteFoodIds 条目必须为非空字符串 ID');
          valid = false;
          break;
        }
        const id = entry.trim();
        if (!isCatalogItemId(id)) {
          errors.push(`favoriteFoodIds 包含未知目录单品 ID: ${id}`);
          valid = false;
          break;
        }
        if (!seen.has(id)) {
          seen.add(id);
          deduped.push(id);
        }
      }
      if (valid) {
        if (deduped.length > 20) {
          errors.push('favoriteFoodIds 最多保留 20 项');
        } else {
          out.favoriteFoodIds = deduped;
        }
      }
    }
  }
  return { profile: out, errors };
}

function validateParametersInput(rawParameters) {
  const errors = [];
  const warnings = [];
  if (rawParameters === null || rawParameters === undefined) {
    return { parameters: {}, errors, warnings };
  }
  if (!isRecord(rawParameters)) {
    return { parameters: {}, errors: ['parameters 必须是键值对对象'], warnings };
  }
  const catalogMap = new Map(listParameterCatalog().map((p) => [p.id, p]));
  const out = {};
  for (const [id, rawVal] of Object.entries(rawParameters)) {
    if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      errors.push(`非法参数键名: ${id}`);
      continue;
    }
    if (rawVal === null) {
      out[id] = null;
      continue;
    }
    const num = Number(rawVal);
    if (typeof rawVal !== 'number' || !Number.isFinite(num)) {
      errors.push(`参数 ${id} 必须是有限数字或 null`);
      continue;
    }
    const meta = catalogMap.get(id);
    if (!meta) {
      warnings.push(`参数 ${id} 未在内置参数字典中登记，仍按稀疏覆盖写入`);
    } else if (Array.isArray(meta.range)) {
      const [lo, hi] = meta.range;
      if ((typeof lo === 'number' && num < lo) || (typeof hi === 'number' && num > hi)) {
        errors.push(`参数 ${id}=${num} 超出建议范围 [${lo ?? '-∞'}, ${hi ?? '+∞'}]`);
        continue;
      }
    }
    out[id] = num;
  }
  return { parameters: out, errors, warnings };
}

function validateThermalDefaultsInput(rawThermal) {
  const errors = [];
  if (rawThermal === null || rawThermal === undefined) return { thermalDefaults: {}, errors };
  if (!isRecord(rawThermal)) return { thermalDefaults: {}, errors: ['thermalDefaults 必须是对象'] };
  const out = {};
  for (const [k, v] of Object.entries(rawThermal)) {
    if (!ALLOWED_THERMAL_KEYS.has(k)) {
      errors.push(`不支持的体温参考键: ${k}`);
      continue;
    }
    if (v === null || v === undefined || v === '') continue;
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0 || num > 60) {
      errors.push(`体温参考 ${k} 必须是 0–60 °C 之间的有限数字`);
      continue;
    }
    out[k] = num;
  }
  return { thermalDefaults: out, errors };
}

function resolveTrustedScriptEntry(entry, allowedExtraUrls = new Set()) {
  const ref = typeof entry === 'string' ? entry : entry?.path;
  if (typeof ref !== 'string' || !ref.trim()) {
    throw new Error('脚本条目缺少有效路径');
  }
  const normalizedRef = ref.trim();
  if (normalizedRef.startsWith('file:')) {
    const resolvedUrl = bodyFileUrl(normalizedRef);
    if (!allowedExtraUrls.has(resolvedUrl)) {
      throw new Error(`不允许挂载未受信任的外部路径: ${basename(fileURLToPath(resolvedUrl))}`);
    }
    return typeof entry === 'string' ? normalizedRef : { ...entry, path: normalizedRef };
  }
  // Package-relative reference verified via bodyFileUrl (rejects path traversal)
  const resolvedUrl = bodyFileUrl(normalizedRef);
  const absPath = fileURLToPath(resolvedUrl);
  if (!existsSync(absPath)) {
    throw new Error(`脚本文件不存在: ${normalizedRef}`);
  }
  return typeof entry === 'string' ? normalizedRef : { ...entry, path: normalizedRef };
}

function formatPendingActionWarnings(affected) {
  if (!Array.isArray(affected) || affected.length === 0) return [];
  const warnings = [];
  let noHandlerCount = 0;
  let invalidPayloadCount = 0;
  const disabledReasons = [];
  let disabledCount = 0;
  for (const item of affected) {
    if (item.failedReason === 'invalid-payload') {
      invalidPayloadCount += 1;
    } else if (typeof item.failedReason === 'string' && item.failedReason.endsWith('-disabled')) {
      disabledCount += 1;
      if (!disabledReasons.includes(item.failedReason)) disabledReasons.push(item.failedReason);
    } else {
      noHandlerCount += 1;
    }
  }
  if (noHandlerCount > 0) {
    warnings.push(`当前有 ${noHandlerCount} 条待执行动作在重启后将失去处理者（标为 failed/no-handler）`);
  }
  if (disabledCount > 0) {
    warnings.push(`当前有 ${disabledCount} 条待执行动作因类别开关关闭，重启后将被取消（标为 failed/${disabledReasons.join(', ')}）`);
  }
  if (invalidPayloadCount > 0) {
    warnings.push(`当前有 ${invalidPayloadCount} 条待执行动作因载荷无效，重启后将标为 failed/invalid-payload`);
  }
  return warnings;
}

/**
 * Dry-run 装配预演：在独立临时 Worker 中运行 describe + createFieldRegistry + inject_fluid 配对检查，
 * 并扫描对既有存档冻结部位和待处理动作的影响，完全不修改磁盘文件或运行中 Gateway。
 */
export async function dryRunAssembly({
  scripts,
  startupScripts = ['startup/reset-parts.js'],
  thermalDefaults = {},
  profile = null,
  parameters = {},
  nsfwSexual = false,
  nsfwLactation = false,
  existingCheckpoint = null,
  allowedExtraUrls = new Set(),
}) {
  const errors = [];
  const warnings = [];

  const profCheck = validateProfileInput(profile);
  errors.push(...profCheck.errors);
  const paramCheck = validateParametersInput(parameters);
  errors.push(...paramCheck.errors);
  warnings.push(...paramCheck.warnings);
  const thermCheck = validateThermalDefaultsInput(thermalDefaults);
  errors.push(...thermCheck.errors);

  if (!Array.isArray(scripts) || scripts.length === 0) {
    errors.push('至少需要挂载 1 个器官/部位脚本');
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  let normalizedScripts;
  let normalizedStartup;
  try {
    normalizedScripts = scripts.map((s) => resolveTrustedScriptEntry(s, allowedExtraUrls));
    normalizedStartup = (Array.isArray(startupScripts) ? startupScripts : []).map((s) => {
      const ref = resolveTrustedScriptEntry(s, allowedExtraUrls);
      return typeof ref === 'string' ? ref : ref.path;
    });
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)], warnings };
  }

  let manifest;
  try {
    manifest = restoreBodyManifest({
      scripts: normalizedScripts,
      startupScripts: normalizedStartup,
      thermalDefaults: thermCheck.thermalDefaults,
      catchUpMinutes: 720,
      scriptTimeoutMs: 10_000,
    });
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)], warnings };
  }

  const runner = createBodyRunner({ ...manifest, captureParameterFiles: true });
  try {
    const modules = await runner.describe({
      profile: profCheck.profile,
      parameters: paramCheck.parameters,
      nsfw: Boolean(nsfwSexual || nsfwLactation),
      nsfwSexual: Boolean(nsfwSexual),
      nsfwLactation: Boolean(nsfwLactation),
    });
    const parameterFiles = await runner.captureParameters();
    const { parts: initialParts, profile: effectiveProfile } = await runner.createInitialParts();
    const moduleIds = modules.map((m) => m.id);
    const moduleIdSet = new Set(moduleIds);

    const seenFrozenIds = new Set();
    const frozenPartIds = [];
    for (const container of [existingCheckpoint?.snapshot?.parts, existingCheckpoint?.retiredParts]) {
      if (!isRecord(container)) continue;
      for (const partId of Object.keys(container)) {
        if (!partId || DISALLOWED_PART_KEYS.has(partId) || moduleIdSet.has(partId) || seenFrozenIds.has(partId)) {
          continue;
        }
        seenFrozenIds.add(partId);
        frozenPartIds.push(partId);
      }
    }
    const affectedPendingActionIds = existingCheckpoint
      ? inspectReconcilePendingActions({
          checkpoint: existingCheckpoint,
          modules,
          isNsfwSexualEnabled: () => Boolean(nsfwSexual),
          isNsfwLactationEnabled: () => Boolean(nsfwLactation),
        })
      : [];
    if (frozenPartIds.length > 0) {
      warnings.push(`以下 ${frozenPartIds.length} 个部位卸载后将保留为 [已卸载 · 冻结历史]：${frozenPartIds.join(', ')}`);
    }
    warnings.push(...formatPendingActionWarnings(affectedPendingActionIds));

    return {
      ok: true,
      errors: [],
      warnings,
      moduleIds,
      frozenPartIds,
      affectedPendingActionIds,
      normalizedDefinition: {
        ...saveBodyManifest(manifest),
        moduleIds,
        profile: effectiveProfile,
        ...(Object.keys(paramCheck.parameters).length > 0 ? { parameters: paramCheck.parameters } : {}),
        parameterFiles,
      },
      initialParts,
      manifest,
      modules,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const causeMsg = error?.cause instanceof Error ? error.cause.message : '';
    const detail = causeMsg && !msg.includes(causeMsg) ? `${msg}: ${causeMsg}` : msg;
    return { ok: false, errors: [detail], warnings };
  } finally {
    await runner.close();
  }
}

function readRawCheckpoint(statePath) {
  if (!existsSync(statePath)) return null;
  return JSON.parse(readFileSync(statePath, 'utf8'));
}

function collectAllowedUrlsFromBody(rawCheckpoint, spec) {
  const allowed = new Set();
  if (Array.isArray(rawCheckpoint?.bodyDefinition?.scripts)) {
    for (const entry of rawCheckpoint.bodyDefinition.scripts) {
      const ref = typeof entry === 'string' ? entry : entry?.path;
      if (typeof ref === 'string') {
        try { allowed.add(bodyFileUrl(ref)); } catch { /* ignore */ }
      }
    }
  }
  if (typeof spec?.manifestPath === 'string' && existsSync(spec.manifestPath)) {
    try {
      const manifest = readManifest(spec.manifestPath);
      for (const s of manifest.scripts) allowed.add(s.url);
      for (const u of manifest.initializers) allowed.add(u);
    } catch { /* ignore */ }
  }
  return allowed;
}

function validateConfigPatch(rawPatch, { allowEnvelopeKeys = false } = {}) {
  const errors = [];
  const warnings = [];
  if (!isRecord(rawPatch)) {
    return { ok: false, errors: ['config 必须是对象'], warnings, normalized: null };
  }

  for (const key of Object.keys(rawPatch)) {
    if (ALLOWED_CONFIG_KEYS.has(key)) continue;
    if (allowEnvelopeKeys && CONFIG_ENVELOPE_KEYS.has(key)) continue;
    errors.push(`不支持的配置字段: ${key}`);
  }

  for (const boolKey of ['active', 'nsfw', 'nsfwSexual', 'nsfwLactation']) {
    if (rawPatch[boolKey] !== undefined && typeof rawPatch[boolKey] !== 'boolean') {
      errors.push(`${boolKey} 必须为布尔值`);
    }
  }

  if (rawPatch.parameters !== undefined && rawPatch.parametersPatch !== undefined) {
    errors.push('parameters 与 parametersPatch 不能同时传入');
  }

  const prof = validateProfileInput(rawPatch.profile, { rejectUnknown: true });
  errors.push(...prof.errors);

  const fullParams = rawPatch.parameters !== undefined
    ? validateParametersInput(rawPatch.parameters)
    : { parameters: null, errors: [], warnings: [] };
  errors.push(...fullParams.errors);
  warnings.push(...fullParams.warnings);

  const patchParams = rawPatch.parametersPatch !== undefined
    ? validateParametersInput(rawPatch.parametersPatch)
    : { parameters: null, errors: [], warnings: [] };
  errors.push(...patchParams.errors);
  warnings.push(...patchParams.warnings);

  const deleteParameters = [];
  if (rawPatch.deleteParameters !== undefined) {
    if (!Array.isArray(rawPatch.deleteParameters)) {
      errors.push('deleteParameters 必须是参数 ID 字符串数组');
    } else {
      for (const id of rawPatch.deleteParameters) {
        if (typeof id !== 'string' || !id.trim() || id === '__proto__' || id === 'constructor' || id === 'prototype') {
          errors.push(`非法待删除参数键名: ${String(id)}`);
        } else {
          deleteParameters.push(id.trim());
        }
      }
    }
  }

  const therm = validateThermalDefaultsInput(rawPatch.thermalDefaults);
  errors.push(...therm.errors);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalized: {
      ...(typeof rawPatch.active === 'boolean' ? { active: rawPatch.active } : {}),
      ...(typeof rawPatch.nsfw === 'boolean' ? { nsfw: rawPatch.nsfw } : {}),
      ...(typeof rawPatch.nsfwSexual === 'boolean' ? { nsfwSexual: rawPatch.nsfwSexual } : {}),
      ...(typeof rawPatch.nsfwLactation === 'boolean' ? { nsfwLactation: rawPatch.nsfwLactation } : {}),
      profile: prof.profile,
      hasParameters: rawPatch.parameters !== undefined,
      parameters: fullParams.parameters,
      hasParametersPatch: rawPatch.parametersPatch !== undefined,
      parametersPatch: patchParams.parameters,
      deleteParameters,
      hasThermalDefaults: rawPatch.thermalDefaults !== undefined,
      thermalDefaults: therm.thermalDefaults,
    },
  };
}

function buildUpdatedCheckpoint({ raw, spec = null, patch }) {
  const nextRaw = structuredClone(raw);
  const isV3 = nextRaw.schemaVersion === preparedCheckpointVersion && isRecord(nextRaw.bodyDefinition);

  if (typeof patch.active === 'boolean') {
    nextRaw.active = patch.active;
  }

  const defaultNsfwSexual = Boolean(spec?.nsfwSexual ?? spec?.nsfw);
  const defaultNsfwLactation = Boolean(spec?.nsfwLactation ?? spec?.nsfw);
  const curNsfwSexual = Boolean(nextRaw.nsfwSexual ?? nextRaw.nsfw ?? defaultNsfwSexual);
  const curNsfwLactation = Boolean(nextRaw.nsfwLactation ?? nextRaw.nsfw ?? defaultNsfwLactation);

  const hasNsfwUpdate = patch.nsfw !== undefined
    || patch.nsfwSexual !== undefined
    || patch.nsfwLactation !== undefined;
  let effectiveNsfwSexual = curNsfwSexual;
  let effectiveNsfwLactation = curNsfwLactation;
  if (hasNsfwUpdate) {
    effectiveNsfwSexual = typeof patch.nsfwSexual === 'boolean'
      ? patch.nsfwSexual
      : (typeof patch.nsfw === 'boolean' ? patch.nsfw : curNsfwSexual);
    effectiveNsfwLactation = typeof patch.nsfwLactation === 'boolean'
      ? patch.nsfwLactation
      : (typeof patch.nsfw === 'boolean' ? patch.nsfw : curNsfwLactation);
    nextRaw.nsfwSexual = effectiveNsfwSexual;
    nextRaw.nsfwLactation = effectiveNsfwLactation;
    nextRaw.nsfw = Boolean(effectiveNsfwSexual || effectiveNsfwLactation);
  }
  const effectiveNsfw = Boolean(effectiveNsfwSexual || effectiveNsfwLactation);

  if (isV3) {
    if (patch.profile !== null) {
      nextRaw.bodyDefinition.profile = {
        weightKg: 75,
        heightCm: 170,
        bodyFatPercent: null,
        timezoneOffsetMin: null,
        lactating: false,
        ...(isRecord(nextRaw.bodyDefinition.profile) ? nextRaw.bodyDefinition.profile : {}),
        ...patch.profile,
      };
    }
    if (patch.hasParameters) {
      const nextParams = { ...(patch.parameters ?? {}) };
      for (const key of patch.deleteParameters) delete nextParams[key];
      if (Object.keys(nextParams).length > 0) nextRaw.bodyDefinition.parameters = nextParams;
      else delete nextRaw.bodyDefinition.parameters;
    } else if (patch.hasParametersPatch || patch.deleteParameters.length > 0) {
      const merged = {
        ...(isRecord(nextRaw.bodyDefinition.parameters) ? nextRaw.bodyDefinition.parameters : {}),
        ...(patch.parametersPatch ?? {}),
      };
      for (const key of patch.deleteParameters) delete merged[key];
      if (Object.keys(merged).length > 0) nextRaw.bodyDefinition.parameters = merged;
      else delete nextRaw.bodyDefinition.parameters;
    }
    if (patch.hasThermalDefaults) {
      nextRaw.bodyDefinition.thermalDefaults = patch.thermalDefaults;
    }
    delete nextRaw.profile;
    delete nextRaw.parameters;
  } else {
    if (patch.profile !== null) {
      nextRaw.profile = {
        ...(isRecord(nextRaw.profile) ? nextRaw.profile : {}),
        ...patch.profile,
      };
    }
    if (patch.hasParameters) {
      const nextParams = { ...(patch.parameters ?? {}) };
      for (const key of patch.deleteParameters) delete nextParams[key];
      if (Object.keys(nextParams).length > 0) nextRaw.parameters = nextParams;
      else delete nextRaw.parameters;
    } else if (patch.hasParametersPatch || patch.deleteParameters.length > 0) {
      const merged = {
        ...(isRecord(nextRaw.parameters) ? nextRaw.parameters : {}),
        ...(patch.parametersPatch ?? {}),
      };
      for (const key of patch.deleteParameters) delete merged[key];
      if (Object.keys(merged).length > 0) nextRaw.parameters = merged;
      else delete nextRaw.parameters;
    }
  }

  return {
    nextRaw,
    isV3,
    changed: !jsonValuesEqual(raw, nextRaw),
    effectiveNsfw,
    effectiveNsfwSexual,
    effectiveNsfwLactation,
  };
}

function resolveBodyManifestPath(spec) {
  if (spec?.manifestPath === null) return null;
  if (typeof spec?.manifestPath === 'string' && spec.manifestPath.trim()) {
    return resolve(spec.manifestPath);
  }
  return DEFAULT_MANIFEST_PATH;
}

async function preflightReloadBody({
  spec,
  activeOverride = undefined,
  configPatch = null,
  refreshParameters = false,
}) {
  if (!spec?.statePath) {
    throw createValidationError(`Body "${spec?.id ?? '<unknown>'}" is missing statePath`);
  }
  const destination = resolve(spec.statePath);
  const store = createCheckpointStore({ statePath: destination });
  const diskSaved = store.load();

  let validatedConfig = null;
  let effectiveSaved = diskSaved;
  let configChanged = false;
  let configWarnings = [];
  if (configPatch !== null && configPatch !== undefined) {
    const check = validateConfigPatch(configPatch, { allowEnvelopeKeys: false });
    if (!check.ok) {
      throw createValidationError(check.errors.join('；'));
    }
    validatedConfig = check.normalized;
    configWarnings = check.warnings;
    if (diskSaved !== null) {
      const updated = buildUpdatedCheckpoint({ raw: diskSaved, spec, patch: validatedConfig });
      effectiveSaved = updated.nextRaw;
      configChanged = updated.changed;
    }
  }

  const isV3 = effectiveSaved?.schemaVersion === preparedCheckpointVersion;
  const bodyDefinition = isV3 ? effectiveSaved.bodyDefinition : null;
  const absoluteManifestPath = resolveBodyManifestPath(spec);

  let manifest;
  if (isV3) {
    manifest = restoreBodyManifest(bodyDefinition);
  } else if (absoluteManifestPath === null) {
    if (effectiveSaved === null) {
      throw new Error(`No prepared body checkpoint at ${destination}. Create one with tools/create-body.mjs.`);
    }
    throw new Error(`The checkpoint at ${destination} uses the legacy format. Set manifestPath to its manifest or create a v3 checkpoint at a new path.`);
  } else {
    manifest = readManifest(absoluteManifestPath);
  }

  const effectiveActive = typeof activeOverride === 'boolean'
    ? activeOverride
    : (effectiveSaved !== null
      ? effectiveSaved.active !== false
      : (typeof validatedConfig?.active === 'boolean' ? validatedConfig.active : true));
  const defaultNsfwSexual = Boolean(spec.nsfwSexual ?? spec.nsfw);
  const defaultNsfwLactation = Boolean(spec.nsfwLactation ?? spec.nsfw);
  const effNsfwSexual = Boolean(
    effectiveSaved !== null
      ? (effectiveSaved.nsfwSexual ?? effectiveSaved.nsfw ?? defaultNsfwSexual)
      : (validatedConfig?.nsfwSexual ?? validatedConfig?.nsfw ?? defaultNsfwSexual),
  );
  const effNsfwLactation = Boolean(
    effectiveSaved !== null
      ? (effectiveSaved.nsfwLactation ?? effectiveSaved.nsfw ?? defaultNsfwLactation)
      : (validatedConfig?.nsfwLactation ?? validatedConfig?.nsfw ?? defaultNsfwLactation),
  );
  const effNsfw = effNsfwSexual || effNsfwLactation;

  if (!effectiveActive && !(isV3 && refreshParameters)) {
    return {
      isV3,
      saved: diskSaved,
      candidateCheckpoint: effectiveSaved,
      validatedConfig,
      configChanged,
      configWarnings,
      manifest,
      modules: [],
      moduleIds: [],
      affectedPendingActionIds: [],
      active: false,
      nextParameterFiles: null,
    };
  }

  const captureFromDisk = isV3 && refreshParameters;
  const runner = createBodyRunner(
    captureFromDisk
      ? { ...manifest, captureParameterFiles: true }
      : { ...manifest, parameterFiles: bodyDefinition?.parameterFiles },
  );
  try {
    const bodySettings = bodyDefinition ?? effectiveSaved;
    const describeProfile = bodySettings?.profile ?? validatedConfig?.profile ?? null;
    const describeParameters = bodySettings?.parameters
      ?? validatedConfig?.parameters
      ?? validatedConfig?.parametersPatch
      ?? null;
    const modules = await runner.describe({
      profile: describeProfile,
      parameters: describeParameters,
      nsfw: effNsfw,
      nsfwSexual: effNsfwSexual,
      nsfwLactation: effNsfwLactation,
    });
    if (bodyDefinition && (modules.length !== bodyDefinition.moduleIds.length
      || modules.some(({ id }, index) => id !== bodyDefinition.moduleIds[index]))) {
      throw new Error('Installed module IDs differ from the saved body definition. Rebuild the body or reinstall its modules.');
    }
    const nextParameterFiles = captureFromDisk ? await runner.captureParameters() : null;
    const affectedPendingActionIds = effectiveSaved?.pendingActionIds?.length
      ? inspectReconcilePendingActions({
          checkpoint: effectiveSaved,
          modules,
          isNsfwSexualEnabled: () => effNsfwSexual,
          isNsfwLactationEnabled: () => effNsfwLactation,
        })
      : [];
    configWarnings = [...configWarnings, ...formatPendingActionWarnings(affectedPendingActionIds)];
    return {
      isV3,
      saved: diskSaved,
      candidateCheckpoint: effectiveSaved,
      validatedConfig,
      configChanged,
      configWarnings,
      manifest,
      modules,
      moduleIds: modules.map(({ id }) => id),
      affectedPendingActionIds,
      active: effectiveActive,
      nextParameterFiles,
    };
  } finally {
    await runner.close();
  }
}

/**
 * 冷启动前同步 bodies.json 中声明的 bodies[id].config（独立 Worker 预检通过后才备份并原子写盘）。
 * 直接改档须持写权：写回前独占规范存档，写完释放交给随后的首次启动获取。
 */
export async function syncSpecConfigBeforeBoot(spec) {
  if (!spec?.config) return { changed: false };
  const preflight = await preflightReloadBody({ spec, configPatch: spec.config });
  if (!preflight.saved || !preflight.configChanged) {
    return { changed: false };
  }
  const owner = acquireStateOwner(spec.statePath);
  try {
    const stamp = Date.now();
    const backupPath = backupFileIfExists(owner.canonicalPath, stamp);
    atomicWriteJson(owner.canonicalPath, preflight.candidateCheckpoint);
    pruneManagedBackups(owner.canonicalPath, { protect: backupPath ? [backupPath] : [] });
    return { changed: true, backupPath };
  } finally {
    owner.release();
  }
}

/**
 * 单个受控事务的存档写权预留集合，按规范路径索引。预留从铸造到 dispose 持续占住
 * 写权（与是否已 attach 无关），覆盖排空、替换、回滚与重启全程；事务结束统一
 * dispose。新目标在写盘/启动前先 acquireTarget 独占保护；同一路径复用同一预留。
 * 事务互不共享实例，不存在全局清扫，并发事务彼此不可见。
 */
function createOwnerReservations() {
  const reservations = new Map();
  return {
    reserveGateway(gateway) {
      const canonical = gateway.getStatePath?.();
      if (!canonical) throw new Error('Cannot reserve a state owner for a gateway without a state path');
      if (!reservations.has(canonical)) {
        reservations.set(canonical, reserveStateOwner(gateway));
      }
      return reservations.get(canonical);
    },
    acquireTarget(statePath) {
      const canonical = canonicalStatePath(statePath);
      if (reservations.has(canonical)) return reservations.get(canonical);
      const owner = acquireStateOwner(canonical);
      const reservation = owner.reserve();
      owner.release();
      reservations.set(canonical, reservation);
      return reservation;
    },
    forPath(statePath) {
      return reservations.get(canonicalStatePath(statePath)) ?? null;
    },
    disposeAll() {
      for (const reservation of reservations.values()) reservation.dispose();
      reservations.clear();
    },
  };
}

/**
 * 可变多身体运行期协调器（BodyRegistry）：
 * 支持安全互斥锁（reconfiguring）下的单身体配置/挂载受控重启、受控重载（含 bodies.json 重读）、新建 v3 身体与会话路由更新，
 * 同时向外部提供动态读最新句柄的 Facade，彻底消除原启动期静态闭包的不可变限制。
 */
export function createManagedBodyRegistry({
  entries: initialEntries,
  specs: initialSpecs = [],
  rootStatePath = null,
  specDefaults = null,
  defaultId: initialDefaultId = null,
  hasBodiesConfig: initialHasBodiesConfig = false,
  sessions: initialSessions = {},
  host = { platform: 'standalone', label: 'Standalone' },
  requireBinding = false,
  autoTick = true,
  demandDecisions = false,
  initialWriteFrozen = false,
  initialWriteFreezeReason = null,
  onFacadeChanged = null,
} = {}) {
  let entries = [...initialEntries];
  const specsById = new Map(initialSpecs.map((s) => [s.id, { ...s }]));
  for (const e of entries) {
    if (!specsById.has(e.id)) {
      specsById.set(e.id, {
        id: e.id,
        statePath: e.gateway.getStatePath?.() ?? null,
        port: e.gateway.port ?? 0,
        manifestPath: null,
        nsfw: Boolean(e.gateway.getNsfw?.()),
        nsfwSexual: Boolean(e.gateway.getNsfwSexual?.()),
        nsfwLactation: Boolean(e.gateway.getNsfwLactation?.()),
      });
    }
  }
  const resolvedSpecDefaults = {
    resolvedPort: specDefaults && 'resolvedPort' in specDefaults
      ? specDefaults.resolvedPort
      : (initialSpecs.length > 0 && initialSpecs.every((s) => s.port === 0) ? 0 : undefined),
    manifestPath: specDefaults && 'manifestPath' in specDefaults
      ? specDefaults.manifestPath
      : (!initialHasBodiesConfig ? initialSpecs[0]?.manifestPath : undefined),
    nsfw: specDefaults && 'nsfw' in specDefaults
      ? specDefaults.nsfw
      : (!initialHasBodiesConfig ? Boolean(initialSpecs[0]?.nsfw) : false),
    nsfwSexual: specDefaults && 'nsfwSexual' in specDefaults
      ? specDefaults.nsfwSexual
      : (!initialHasBodiesConfig ? Boolean(initialSpecs[0]?.nsfwSexual ?? initialSpecs[0]?.nsfw) : false),
    nsfwLactation: specDefaults && 'nsfwLactation' in specDefaults
      ? specDefaults.nsfwLactation
      : (!initialHasBodiesConfig ? Boolean(initialSpecs[0]?.nsfwLactation ?? initialSpecs[0]?.nsfw) : false),
  };
  let defaultId = initialDefaultId ?? entries[0]?.id ?? null;
  let hasBodiesConfig = Boolean(initialHasBodiesConfig);
  let sessions = { ...initialSessions };
  let stopped = false;
  let stopPromise = null;
  let globalLock = false;
  let writeFrozen = Boolean(initialWriteFrozen);
  let writeFreezeReason = writeFrozen
    ? (initialWriteFreezeReason || DEFAULT_WRITE_FREEZE_REASON)
    : null;
  if (writeFrozen) {
    for (const entry of entries) {
      const gateway = entry?.gateway;
      if (typeof gateway?.setWriteFrozen !== 'function') continue;
      try {
        Promise.resolve(gateway.setWriteFrozen(true, writeFreezeReason)).catch(() => undefined);
      } catch {
        // Initial write freeze should not prevent registry construction.
      }
    }
  }
  const activeLocks = new Set();
  const inFlightOps = new Set();
  const bootingGateways = new Set();

  function buildFacade() {
    return createBodyFacade({
      entries,
      defaultId,
      hasBodiesConfig,
      sessions,
    });
  }

  let currentFacade = buildFacade();

  function refreshFacade() {
    currentFacade = buildFacade();
    onFacadeChanged?.(currentFacade, entries);
    return currentFacade;
  }

  // Dynamic proxy facade so existing consumers (view-service / tools) always see live gateways
  const dynamicFacade = new Proxy({}, {
    get(_target, prop) {
      const val = currentFacade[prop];
      return typeof val === 'function' ? val.bind(currentFacade) : val;
    },
    ownKeys() {
      return Reflect.ownKeys(currentFacade);
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Object.getOwnPropertyDescriptor(currentFacade, prop);
    },
  });

  function resolveBodiesJsonPath() {
    const baseState = rootStatePath ?? entries[0]?.gateway?.getStatePath?.();
    if (!baseState) return null;
    return join(dirname(resolve(baseState)), 'bodies.json');
  }

  let lastInternalBodiesJsonWrite = null;

  function writeBodiesJsonAtomically({ bodiesMap, nextDefaultId, nextSessions, stamp }) {
    const file = resolveBodiesJsonPath();
    if (!file) return null;
    const backupPath = backupFileIfExists(file, stamp);
    const data = {
      ...(nextDefaultId ? { default: nextDefaultId } : {}),
      bodies: bodiesMap,
      sessions: nextSessions,
    };
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    writeTextAtomically(file, serialized);
    lastInternalBodiesJsonWrite = { content: serialized, atMs: Date.now() };
    pruneManagedBackups(file, { protect: backupPath ? [backupPath] : [] });
    return file;
  }

  function snapshotCurrentBodiesMap() {
    const file = resolveBodiesJsonPath();
    if (file && existsSync(file)) {
      try {
        const existing = JSON.parse(readFileSync(file, 'utf8'));
        if (isRecord(existing?.bodies)) return structuredClone(existing.bodies);
      } catch { /* fall through */ }
    }
    const map = {};
    for (const entry of entries) {
      const spec = specsById.get(entry.id);
      const statePath = spec?.statePath ?? entry.gateway.getStatePath?.();
      const port = Number.isInteger(spec?.port) && spec.port > 0
        ? spec.port
        : (entry.gateway.port ?? 3210);
      map[entry.id] = {
        ...(statePath ? { statePath } : {}),
        port,
        ...(spec?.manifestPath !== undefined ? { manifestPath: spec.manifestPath } : {}),
      };
    }
    return map;
  }

  function trackInFlight(promise) {
    inFlightOps.add(promise);
    return promise.finally(() => {
      inFlightOps.delete(promise);
    });
  }

  function isWriteFrozen() {
    return writeFrozen;
  }

  function getWriteFreezeReason() {
    return writeFreezeReason;
  }

  function assertWriteAllowed() {
    if (writeFrozen) throw createWriteFrozenError(writeFreezeReason);
  }

  async function freezeWrites(reason) {
    writeFrozen = true;
    writeFreezeReason = reason || DEFAULT_WRITE_FREEZE_REASON;
    while (inFlightOps.size > 0) {
      await Promise.allSettled([...inFlightOps]);
    }
    const gateways = new Set([
      ...entries.map((entry) => entry.gateway),
      ...bootingGateways,
    ]);
    await Promise.all([...gateways].map(async (gateway) => {
      if (typeof gateway?.setWriteFrozen === 'function') {
        await gateway.setWriteFrozen(true, writeFreezeReason);
      }
    }));
  }

  async function unfreezeWrites() {
    const gateways = new Set([
      ...entries.map((entry) => entry.gateway),
      ...bootingGateways,
    ]);
    await Promise.all([...gateways].map(async (gateway) => {
      if (typeof gateway?.setWriteFrozen === 'function') {
        await gateway.setWriteFrozen(false);
      }
    }));
    writeFrozen = false;
    writeFreezeReason = null;
  }

  async function withBodyLock(bodyId, fn) {
    if (stopped) throw createStoppingError();
    if (globalLock || activeLocks.has(bodyId)) {
      const error = new Error(`身体 "${bodyId}" 正在应用配置/重启，请稍后再试`);
      error.code = 'dsh-body/busy';
      throw error;
    }
    activeLocks.add(bodyId);
    const owners = createOwnerReservations();
    const work = Promise.resolve().then(() => fn(owners)).finally(() => {
      owners.disposeAll();
      activeLocks.delete(bodyId);
    });
    return trackInFlight(work);
  }

  async function withGlobalLock(fn) {
    if (stopped) throw createStoppingError();
    if (globalLock || activeLocks.size > 0) {
      const error = new Error('当前有身体正在应用配置/重载，请稍后再试');
      error.code = 'dsh-body/busy';
      throw error;
    }
    globalLock = true;
    const owners = createOwnerReservations();
    const work = Promise.resolve().then(() => fn(owners)).finally(() => {
      owners.disposeAll();
      globalLock = false;
    });
    return trackInFlight(work);
  }

  function getEntry(bodyId) {
    return entries.find((e) => e.id === bodyId) ?? null;
  }

  async function startManagedGateway({
    bodyId,
    manifestPath,
    statePath,
    port,
    defaultNsfw,
    defaultNsfwSexual,
    defaultNsfwLactation,
    stateOwnerReservation = null,
  }) {
    if (stopped) throw createStoppingError();
    const gw = startGateway({
      bodyId,
      host,
      manifestPath,
      statePath,
      port,
      requireBinding,
      autoTick,
      demandDecisions,
      initialWriteFrozen: writeFrozen,
      initialWriteFreezeReason: writeFreezeReason,
      defaultNsfw: Boolean(defaultNsfw),
      defaultNsfwSexual: Boolean(defaultNsfwSexual ?? defaultNsfw),
      defaultNsfwLactation: Boolean(defaultNsfwLactation ?? defaultNsfw),
      legacyStatePath: null,
      stateOwnerReservation,
      coordinateBind(sessionId, bind) {
        if (!entries.some((e) => e.id === bodyId)) {
          const error = new Error('Body bindings are still starting');
          error.statusCode = 503;
          throw error;
        }
        return dynamicFacade.coordinateBodyBind(bodyId, sessionId, bind);
      },
    });
    bootingGateways.add(gw);
    try {
      const info = await gw.ready;
      if (stopped || !info) {
        await gw.stop?.();
        throw createStoppingError();
      }
      return gw;
    } catch (error) {
      await gw.stop?.().catch(() => undefined);
      throw error;
    } finally {
      bootingGateways.delete(gw);
    }
  }

  function resolveReusePort(nextSpec, prevSpec, prevEntry, reservedPorts = null) {
    if (Number.isInteger(nextSpec?.port) && nextSpec.port > 0) {
      return nextSpec.port;
    }
    const prevPort = prevEntry?.gateway?.port;
    const sameStatePath = !prevSpec?.statePath || !nextSpec?.statePath
      || resolve(prevSpec.statePath) === resolve(nextSpec.statePath);
    if (sameStatePath && Number.isInteger(prevPort) && prevPort > 0 && !reservedPorts?.has(prevPort)) {
      reservedPorts?.add(prevPort);
      return prevPort;
    }
    if (nextSpec?.port === 0) return 0;
    if (Number.isInteger(prevSpec?.port) && prevSpec.port > 0 && !reservedPorts?.has(prevSpec.port)) {
      reservedPorts?.add(prevSpec.port);
      return prevSpec.port;
    }
    return nextSpec?.port === undefined ? 0 : nextSpec.port;
  }

  async function restartSingleBody(bodyId, owners, nextSpecOverride = null) {
    const idx = entries.findIndex((e) => e.id === bodyId);
    if (idx < 0) throw new Error(`Unknown body "${bodyId}"`);
    const prevEntry = entries[idx];
    const prevSpec = specsById.get(bodyId);
    const nextSpec = { ...prevSpec, ...(nextSpecOverride ?? {}) };
    const reusePort = resolveReusePort(nextSpec, prevSpec, prevEntry);

    // 停机前预留原实例写权：排空窗口内锁不落地，继任实例凭预留交接同一路径。
    owners.reserveGateway(prevEntry.gateway);

    // 存档切换时新目标在停机前先独占保护；同一路径复用原实例的预留。
    const sameState = prevEntry.gateway.getStatePath?.() === canonicalStatePath(nextSpec.statePath);
    if (!sameState) owners.acquireTarget(nextSpec.statePath);

    await prevEntry.gateway.stop();
    if (stopped) throw createStoppingError();

    const nextGw = await startManagedGateway({
      bodyId,
      manifestPath: nextSpec.manifestPath === undefined ? undefined : nextSpec.manifestPath,
      statePath: nextSpec.statePath,
      port: reusePort,
      defaultNsfw: nextSpec.nsfw,
      defaultNsfwSexual: nextSpec.nsfwSexual ?? nextSpec.nsfw,
      defaultNsfwLactation: nextSpec.nsfwLactation ?? nextSpec.nsfw,
      stateOwnerReservation: owners.forPath(nextSpec.statePath),
    });

    specsById.set(bodyId, { ...nextSpec, port: nextGw.port });
    entries = entries.map((e, i) => (i === idx ? { id: bodyId, gateway: nextGw } : e));
    refreshFacade();
    return nextGw;
  }

  function getCapabilitiesMeta() {
    const catalog = listAvailablePresetsAndModules();
    return {
      editable: true,
      host,
      presets: catalog.presets,
      nsfwPackPresent: catalog.nsfwPackPresent,
      availableModules: catalog.modules,
      parametersCatalog: listParameterCatalog(),
    };
  }

  async function validateBodyChange(payload = {}) {
    const kind = payload.kind ?? 'config';
    const existingEntry = payload.bodyId ? getEntry(payload.bodyId) : null;
    const spec = payload.bodyId ? specsById.get(payload.bodyId) : null;
    const statePath = existingEntry?.gateway?.getStatePath?.() ?? spec?.statePath ?? null;
    const existingCheckpoint = statePath ? readRawCheckpoint(statePath) : null;

    if (kind === 'config') {
      const check = validateConfigPatch(payload, { allowEnvelopeKeys: true });
      if (!check.ok || !payload.bodyId || !statePath || !existsSync(statePath)) {
        return { ok: check.ok, errors: check.errors, warnings: check.warnings };
      }
      const touchesGateOrEnable = payload.nsfw !== undefined
        || payload.nsfwSexual !== undefined
        || payload.nsfwLactation !== undefined
        || payload.active === true;
      if ((existingCheckpoint?.pendingActionIds?.length ?? 0) > 0 && touchesGateOrEnable) {
        const configPatch = {};
        for (const [k, v] of Object.entries(payload)) {
          if (ALLOWED_CONFIG_KEYS.has(k) && v !== undefined) configPatch[k] = v;
        }
        try {
          const preflight = await preflightReloadBody({
            spec: { ...spec, id: payload.bodyId, statePath },
            configPatch,
          });
          const mergedWarnings = [...new Set([...check.warnings, ...(preflight.configWarnings ?? [])])];
          return {
            ok: true,
            errors: check.errors,
            warnings: mergedWarnings,
            ...(preflight.affectedPendingActionIds?.length
              ? { affectedPendingActionIds: preflight.affectedPendingActionIds }
              : {}),
          };
        } catch (error) {
          return {
            ok: false,
            errors: [formatPreflightError(error)],
            warnings: check.warnings,
          };
        }
      }
      return { ok: check.ok, errors: check.errors, warnings: check.warnings };
    }

    const allowedExtraUrls = collectAllowedUrlsFromBody(existingCheckpoint, spec);

    let scripts = payload.scripts;
    let startupScripts = payload.startupScripts;
    if (typeof payload.presetId === 'string' && payload.presetId) {
      const preset = listAvailablePresetsAndModules().presets.find((p) => p.id === payload.presetId);
      if (!preset) return { ok: false, errors: [`未知预设: ${payload.presetId}`], warnings: [] };
      scripts = scripts ?? preset.scripts;
      startupScripts = startupScripts ?? preset.startupScripts;
    }

    const curCfg = existingEntry?.gateway?.getConfig?.();
    const resolvedNsfwSexual = payload.nsfwSexual !== undefined
      ? Boolean(payload.nsfwSexual)
      : Boolean(
          existingCheckpoint?.nsfwSexual
          ?? existingCheckpoint?.nsfw
          ?? curCfg?.nsfwSexual
          ?? spec?.nsfwSexual
          ?? spec?.nsfw
          ?? false,
        );
    const resolvedNsfwLactation = payload.nsfwLactation !== undefined
      ? Boolean(payload.nsfwLactation)
      : Boolean(
          existingCheckpoint?.nsfwLactation
          ?? existingCheckpoint?.nsfw
          ?? curCfg?.nsfwLactation
          ?? spec?.nsfwLactation
          ?? spec?.nsfw
          ?? false,
        );

    const dry = await dryRunAssembly({
      scripts,
      startupScripts: startupScripts ?? ['startup/reset-parts.js'],
      thermalDefaults: payload.thermalDefaults ?? {},
      profile: payload.profile ?? null,
      parameters: payload.parameters ?? {},
      nsfwSexual: resolvedNsfwSexual,
      nsfwLactation: resolvedNsfwLactation,
      existingCheckpoint,
      allowedExtraUrls,
    });
    return {
      ok: dry.ok,
      errors: dry.errors,
      warnings: dry.warnings,
      moduleIds: dry.moduleIds ?? [],
      frozenPartIds: dry.frozenPartIds ?? [],
      affectedPendingActionIds: dry.affectedPendingActionIds ?? [],
    };
  }

  async function updateBodyConfig(payload = {}) {
    assertWriteAllowed();
    const bodyId = typeof payload.bodyId === 'string' ? payload.bodyId.trim() : '';
    const entry = getEntry(bodyId);
    if (!entry) throw new Error(`Unknown body "${bodyId}"`);

    const check = validateConfigPatch(payload, { allowEnvelopeKeys: true });
    if (!check.ok) {
      throw createValidationError(check.errors.join('；'));
    }

    const configPatch = {};
    for (const [k, v] of Object.entries(payload)) {
      if (ALLOWED_CONFIG_KEYS.has(k) && v !== undefined) configPatch[k] = v;
    }

    return withBodyLock(bodyId, async (owners) => {
      const spec = specsById.get(bodyId);
      const statePath = spec?.statePath ?? entry.gateway.getStatePath?.();
      if (!statePath || !existsSync(statePath)) {
        throw new Error(`找不到身体 "${bodyId}" 的存档文件`);
      }

      // Preflight in temporary worker BEFORE stopping live gateway so invalid values never pollute state or interrupt service
      let preflight;
      try {
        preflight = await preflightReloadBody({
          spec: { ...spec, id: bodyId, statePath },
          configPatch,
        });
      } catch (error) {
        throw createValidationError(formatPreflightError(error));
      }

      const stamp = Date.now();
      const prevEntry = entry;
      const prevPort = prevEntry.gateway.port;
      const reusePort = Number.isInteger(spec?.port) && spec.port > 0
        ? spec.port
        : (Number.isInteger(prevPort) && prevPort > 0 ? prevPort : 0);

      // Transaction: stop old gateway first so activeBatch drains & no concurrent writes occur.
      // 停机前预留写权，排空、备份写回与回滚全程持有；原子替换落在规范路径。
      owners.reserveGateway(prevEntry.gateway);
      const canonicalTarget = canonicalStatePath(statePath);
      await prevEntry.gateway.stop();
      if (stopped) throw createStoppingError();
      const backupPath = backupFileIfExists(canonicalTarget, stamp);
      try {
        const raw = readRawCheckpoint(canonicalTarget);
        const updated = buildUpdatedCheckpoint({ raw, spec, patch: check.normalized });
        atomicWriteJson(canonicalTarget, updated.nextRaw);

        // If bodies.json explicitly declares bodies[bodyId].config, keep overlapping declarative keys in sync
        const bodiesFile = resolveBodiesJsonPath();
        if (bodiesFile && existsSync(bodiesFile)) {
          const bodiesMap = snapshotCurrentBodiesMap();
          if (isRecord(bodiesMap[bodyId]) && isRecord(bodiesMap[bodyId].config)) {
            const nextDeclConfig = { ...bodiesMap[bodyId].config };
            if (typeof payload.active === 'boolean') nextDeclConfig.active = payload.active;
            if (payload.nsfw !== undefined || payload.nsfwSexual !== undefined || payload.nsfwLactation !== undefined) {
              nextDeclConfig.nsfwSexual = updated.effectiveNsfwSexual;
              nextDeclConfig.nsfwLactation = updated.effectiveNsfwLactation;
              if ('nsfw' in nextDeclConfig) nextDeclConfig.nsfw = updated.effectiveNsfw;
            }
            if (check.normalized.profile !== null) {
              nextDeclConfig.profile = {
                ...(isRecord(nextDeclConfig.profile) ? nextDeclConfig.profile : {}),
                ...check.normalized.profile,
              };
            }
            if (check.normalized.hasParameters) {
              nextDeclConfig.parameters = updated.isV3
                ? (updated.nextRaw.bodyDefinition?.parameters ?? {})
                : (updated.nextRaw.parameters ?? {});
              delete nextDeclConfig.parametersPatch;
              delete nextDeclConfig.deleteParameters;
            } else if (check.normalized.hasParametersPatch || check.normalized.deleteParameters.length > 0) {
              const targetKey = isRecord(nextDeclConfig.parameters) ? 'parameters' : 'parametersPatch';
              const base = isRecord(nextDeclConfig[targetKey]) ? { ...nextDeclConfig[targetKey] } : {};
              Object.assign(base, check.normalized.parametersPatch ?? {});
              for (const k of check.normalized.deleteParameters) delete base[k];
              if (Object.keys(base).length > 0) nextDeclConfig[targetKey] = base;
              else delete nextDeclConfig[targetKey];
            }
            if (check.normalized.hasThermalDefaults) {
              nextDeclConfig.thermalDefaults = check.normalized.thermalDefaults;
            }
            bodiesMap[bodyId] = { ...bodiesMap[bodyId], config: nextDeclConfig };
            writeBodiesJsonAtomically({ bodiesMap, nextDefaultId: defaultId, nextSessions: sessions, stamp });
          }
        }

        const nextGw = await startManagedGateway({
          bodyId,
          manifestPath: updated.isV3 ? null : spec?.manifestPath,
          statePath: canonicalTarget,
          port: reusePort,
          defaultNsfw: updated.effectiveNsfw,
          defaultNsfwSexual: updated.effectiveNsfwSexual,
          defaultNsfwLactation: updated.effectiveNsfwLactation,
          stateOwnerReservation: owners.forPath(canonicalTarget),
        });

        const idx = entries.findIndex((e) => e.id === bodyId);
        specsById.set(bodyId, {
          ...spec,
          port: nextGw.port,
          manifestPath: updated.isV3 ? null : spec?.manifestPath,
          nsfw: updated.effectiveNsfw,
          nsfwSexual: updated.effectiveNsfwSexual,
          nsfwLactation: updated.effectiveNsfwLactation,
        });
        entries = entries.map((e, i) => (i === idx ? { id: bodyId, gateway: nextGw } : e));
        refreshFacade();
        pruneManagedBackups(canonicalTarget, { protect: backupPath ? [backupPath] : [] });

        const mergedWarnings = [...new Set([...check.warnings, ...(preflight.configWarnings ?? [])])];
        return {
          bodyId,
          restarted: true,
          backupName: backupPath ? basename(backupPath) : null,
          warnings: mergedWarnings,
          config: nextGw.getConfig(),
        };
      } catch (error) {
        if (backupPath && existsSync(backupPath)) {
          copyFileSync(backupPath, canonicalTarget);
        }
        // Best-effort restore previous gateway
        if (!stopped) {
          try {
            await restartSingleBody(bodyId, owners);
          } catch { /* ignore */ }
        }
        throw error;
      }
    });
  }

  function updateBodyAssembly(payload = {}) {
    if (writeFrozen) return Promise.reject(createWriteFrozenError(writeFreezeReason));
    return trackInFlight(updateBodyAssemblyImpl(payload));
  }

  async function updateBodyAssemblyImpl(payload = {}) {
    const bodyId = typeof payload.bodyId === 'string' ? payload.bodyId.trim() : '';
    const entry = getEntry(bodyId);
    if (!entry) throw new Error(`Unknown body "${bodyId}"`);

    const spec = specsById.get(bodyId);
    const statePath = spec?.statePath ?? entry.gateway.getStatePath?.();
    if (!statePath || !existsSync(statePath)) {
      throw new Error(`找不到身体 "${bodyId}" 的存档文件`);
    }

    const currentRaw = readRawCheckpoint(statePath);
    const allowedExtraUrls = collectAllowedUrlsFromBody(currentRaw, spec);

    let scripts = payload.scripts;
    let startupScripts = payload.startupScripts;
    if (typeof payload.presetId === 'string' && payload.presetId) {
      const preset = listAvailablePresetsAndModules().presets.find((p) => p.id === payload.presetId);
      if (!preset) throw new Error(`未知预设: ${payload.presetId}`);
      scripts = scripts ?? preset.scripts;
      startupScripts = startupScripts ?? preset.startupScripts;
    }

    const curCfg = entry.gateway.getConfig?.();
    const dry = await dryRunAssembly({
      scripts,
      startupScripts: startupScripts ?? ['startup/reset-parts.js'],
      thermalDefaults: payload.thermalDefaults ?? curCfg?.thermalDefaults ?? {},
      profile: payload.profile ?? curCfg?.profile ?? null,
      parameters: payload.parameters ?? curCfg?.parameters ?? {},
      nsfwSexual: payload.nsfwSexual ?? curCfg?.nsfwSexual ?? false,
      nsfwLactation: payload.nsfwLactation ?? curCfg?.nsfwLactation ?? false,
      existingCheckpoint: currentRaw,
      allowedExtraUrls,
    });
    if (!dry.ok) {
      const err = new Error(dry.errors.join('；'));
      err.code = 'dsh-body/validation-failed';
      throw err;
    }

    return withBodyLock(bodyId, async (owners) => {
      const stamp = Date.now();
      const prevPort = entry.gateway.port;
      const reusePort = Number.isInteger(spec?.port) && spec.port > 0
        ? spec.port
        : (Number.isInteger(prevPort) && prevPort > 0 ? prevPort : 0);

      owners.reserveGateway(entry.gateway);
      const canonicalTarget = canonicalStatePath(statePath);
      await entry.gateway.stop();
      const backupPath = backupFileIfExists(canonicalTarget, stamp);
      try {
        const latestRaw = readRawCheckpoint(canonicalTarget);
        const newModuleIdSet = new Set(dry.moduleIds);
        const rawActive = isRecord(latestRaw.snapshot?.parts) ? latestRaw.snapshot.parts : {};
        const rawRetired = isRecord(latestRaw.retiredParts) ? latestRaw.retiredParts : {};
        const nextPartsMap = new Map();
        for (const [pid, part] of Object.entries(rawActive)) {
          if (pid && !DISALLOWED_PART_KEYS.has(pid) && newModuleIdSet.has(pid)) {
            nextPartsMap.set(pid, part);
          }
        }
        for (const [pid, part] of Object.entries(rawRetired)) {
          if (pid && !DISALLOWED_PART_KEYS.has(pid) && newModuleIdSet.has(pid) && !nextPartsMap.has(pid)) {
            nextPartsMap.set(pid, part);
          }
        }
        const nextParts = fromOwnEntries(nextPartsMap.entries());

        let nextRetired = {};
        if (payload.purgeFrozenParts !== true) {
          const nextRetiredMap = new Map();
          for (const [pid, part] of Object.entries(rawRetired)) {
            if (pid && !DISALLOWED_PART_KEYS.has(pid) && !newModuleIdSet.has(pid)) {
              nextRetiredMap.set(pid, part);
            }
          }
          for (const [pid, part] of Object.entries(rawActive)) {
            if (pid && !DISALLOWED_PART_KEYS.has(pid) && !newModuleIdSet.has(pid)) {
              nextRetiredMap.set(pid, part);
            }
          }
          nextRetired = fromOwnEntries(nextRetiredMap.entries());
        }

        const nextFrozenPartIds = Object.keys(nextRetired);
        const existingPartIds = [...new Set([...Object.keys(rawActive), ...Object.keys(rawRetired)])];
        const nextCheckpoint = {
          ...latestRaw,
          schemaVersion: preparedCheckpointVersion,
          bodyDefinition: dry.normalizedDefinition,
          partVersions: carryPartVersions({
            previousPartVersions: latestRaw.partVersions ?? null,
            existingPartIds,
            mounted: dry.modules,
            activePartIds: Object.keys(nextParts),
            retiredPartIds: nextFrozenPartIds,
          }),
          buildInfo: getBuildInfo(),
          nsfwSexual: Boolean(payload.nsfwSexual ?? latestRaw.nsfwSexual ?? latestRaw.nsfw),
          nsfwLactation: Boolean(payload.nsfwLactation ?? latestRaw.nsfwLactation ?? latestRaw.nsfw),
          snapshot: {
            ...(latestRaw.snapshot ?? { simulatedSeconds: 0 }),
            parts: nextParts,
          },
        };
        if (nextFrozenPartIds.length > 0) nextCheckpoint.retiredParts = nextRetired;
        else delete nextCheckpoint.retiredParts;
        nextCheckpoint.nsfw = Boolean(nextCheckpoint.nsfwSexual || nextCheckpoint.nsfwLactation);
        delete nextCheckpoint.profile;
        delete nextCheckpoint.parameters;

        atomicWriteJson(canonicalTarget, nextCheckpoint);

        // If bodies.json exists, clear manifestPath -> null & preserve explicit port
        const bodiesFile = resolveBodiesJsonPath();
        if (bodiesFile && existsSync(bodiesFile)) {
          const bodiesMap = snapshotCurrentBodiesMap();
          if (isRecord(bodiesMap[bodyId])) {
            bodiesMap[bodyId] = {
              ...bodiesMap[bodyId],
              manifestPath: null,
              port: reusePort || bodiesMap[bodyId].port,
            };
            writeBodiesJsonAtomically({ bodiesMap, nextDefaultId: defaultId, nextSessions: sessions, stamp });
          }
        }

        const nextGw = await startManagedGateway({
          bodyId,
          manifestPath: null,
          statePath: canonicalTarget,
          port: reusePort,
          defaultNsfw: nextCheckpoint.nsfw,
          defaultNsfwSexual: nextCheckpoint.nsfwSexual,
          defaultNsfwLactation: nextCheckpoint.nsfwLactation,
          stateOwnerReservation: owners.forPath(canonicalTarget),
        });

        const idx = entries.findIndex((e) => e.id === bodyId);
        specsById.set(bodyId, {
          ...spec,
          manifestPath: null,
          port: nextGw.port,
          nsfw: nextCheckpoint.nsfw,
          nsfwSexual: nextCheckpoint.nsfwSexual,
          nsfwLactation: nextCheckpoint.nsfwLactation,
        });
        entries = entries.map((e, i) => (i === idx ? { id: bodyId, gateway: nextGw } : e));
        refreshFacade();
        pruneManagedBackups(canonicalTarget, { protect: backupPath ? [backupPath] : [] });

        return {
          bodyId,
          restarted: true,
          backupName: backupPath ? basename(backupPath) : null,
          moduleIds: dry.moduleIds,
          frozenPartIds: nextFrozenPartIds,
          warnings: dry.warnings,
        };
      } catch (error) {
        if (backupPath && existsSync(backupPath)) {
          copyFileSync(backupPath, canonicalTarget);
        }
        if (!stopped) {
          try {
            await restartSingleBody(bodyId, owners);
          } catch { /* ignore */ }
        }
        throw error;
      }
    });
  }

  function createManagedBody(payload = {}) {
    if (writeFrozen) return Promise.reject(createWriteFrozenError(writeFreezeReason));
    return trackInFlight(createManagedBodyImpl(payload));
  }

  async function createManagedBodyImpl(payload = {}) {
    const bodyId = typeof payload.bodyId === 'string' ? payload.bodyId.trim() : '';
    if (!VALID_BODY_ID_RE.test(bodyId)) {
      throw new Error('bodyId 必须以字母或数字开头，长度 1–48，仅含字母/数字/./_/-');
    }
    if (getEntry(bodyId)) {
      throw new Error(`身体 "${bodyId}" 已存在`);
    }

    const baseState = rootStatePath ?? entries[0]?.gateway?.getStatePath?.();
    if (!baseState) throw new Error('无法确定存档根目录');
    const baseDir = dirname(resolve(baseState));
    const targetStatePath = join(baseDir, 'bodies', bodyId, 'body-state.json');
    if (existsSync(targetStatePath)) {
      throw new Error(`目标存档路径已存在: bodies/${bodyId}/body-state.json`);
    }

    const presetId = typeof payload.presetId === 'string' && payload.presetId
      ? payload.presetId
      : 'adult-default';
    const preset = listAvailablePresetsAndModules().presets.find((p) => p.id === presetId);
    const scripts = Array.isArray(payload.scripts) && payload.scripts.length > 0
      ? payload.scripts
      : preset?.scripts;
    const startupScripts = Array.isArray(payload.startupScripts)
      ? payload.startupScripts
      : (preset?.startupScripts ?? ['startup/reset-parts.js']);

    const dry = await dryRunAssembly({
      scripts,
      startupScripts,
      thermalDefaults: payload.thermalDefaults ?? {},
      profile: payload.profile ?? null,
      parameters: payload.parameters ?? {},
      nsfwSexual: Boolean(payload.nsfwSexual),
      nsfwLactation: Boolean(payload.nsfwLactation),
    });
    if (!dry.ok) {
      const err = new Error(dry.errors.join('；'));
      err.code = 'dsh-body/validation-failed';
      throw err;
    }

    return withBodyLock(bodyId, async (owners) => {
      const stamp = Date.now();
      // 新建存档先保护目标：写入前先独占规范路径的写权并持为预留，交接给首个实例。
      const targetReservation = owners.acquireTarget(targetStatePath);
      const canonicalTarget = canonicalStatePath(targetStatePath);
      let nextGw = null;
      {
        const runner = createBodyRunner({ ...dry.manifest, parameterFiles: dry.normalizedDefinition.parameterFiles });
        let snapshot;
        try {
          const startup = startupRecord({ startedAtMs: stamp, saved: null, active: true });
          snapshot = await applyStartupScripts(
            runner,
            dry.manifest.initializers,
            { simulatedSeconds: 0, parts: dry.initialParts },
            dry.initialParts,
            dry.modules,
            startup,
          );
        } finally {
          await runner.close();
        }

        const store = createCheckpointStore({ statePath: canonicalTarget });
        store.create({
          ...emptyCheckpoint(stamp),
          schemaVersion: preparedCheckpointVersion,
          bodyDefinition: dry.normalizedDefinition,
          partVersions: buildPartVersions({ mounted: dry.modules }),
          buildInfo: getBuildInfo(),
          nsfw: Boolean(payload.nsfwSexual || payload.nsfwLactation),
          nsfwSexual: Boolean(payload.nsfwSexual),
          nsfwLactation: Boolean(payload.nsfwLactation),
          snapshot,
        });

        // Allocate explicit non-colliding port (0 when running in ephemeral test mode)
        const existingPorts = new Set(entries.map((e) => e.gateway.port).filter((p) => Number.isInteger(p) && p > 0));
        let newPort = 0;
        if (Number.isInteger(payload.port) && payload.port > 0 && !existingPorts.has(payload.port)) {
          newPort = payload.port;
        }

        nextGw = await startManagedGateway({
          bodyId,
          manifestPath: null,
          statePath: canonicalTarget,
          port: newPort,
          defaultNsfw: Boolean(payload.nsfwSexual || payload.nsfwLactation),
          defaultNsfwSexual: Boolean(payload.nsfwSexual),
          defaultNsfwLactation: Boolean(payload.nsfwLactation),
          stateOwnerReservation: targetReservation,
        });
      }

      const bodiesMap = snapshotCurrentBodiesMap();
      bodiesMap[bodyId] = {
        statePath: targetStatePath,
        port: nextGw.port,
        manifestPath: null,
      };
      const nextSessions = { ...sessions };
      // Preserve bound sessions on first migration to multi-body bodies.json
      if (!hasBodiesConfig) {
        for (const e of entries) {
          const bound = e.gateway.getBoundSessionId?.();
          if (bound && !Object.hasOwn(nextSessions, bound)) {
            nextSessions[bound] = e.id;
          }
        }
      }
      if (typeof payload.sessionPattern === 'string' && payload.sessionPattern.trim()) {
        nextSessions[payload.sessionPattern.trim()] = bodyId;
      }
      writeBodiesJsonAtomically({
        bodiesMap,
        nextDefaultId: defaultId ?? entries[0]?.id ?? bodyId,
        nextSessions,
        stamp,
      });

      hasBodiesConfig = true;
      sessions = nextSessions;
      specsById.set(bodyId, {
        id: bodyId,
        statePath: targetStatePath,
        port: nextGw.port,
        manifestPath: null,
        nsfw: Boolean(payload.nsfwSexual || payload.nsfwLactation),
        nsfwSexual: Boolean(payload.nsfwSexual),
        nsfwLactation: Boolean(payload.nsfwLactation),
      });
      entries = [...entries, { id: bodyId, gateway: nextGw }];
      refreshFacade();

      return {
        bodyId,
        port: nextGw.port,
        moduleIds: dry.moduleIds,
        warnings: dry.warnings,
      };
    });
  }

  async function updateSessionRoutes(payload = {}) {
    assertWriteAllowed();
    return withGlobalLock(async () => {
      if (!isRecord(payload.sessions)) {
        throw new Error('sessions 必须是 { [pattern]: bodyId } 对象');
      }
      const validIds = new Set(entries.map((e) => e.id));
      const nextSessions = {};
      for (const [pattern, targetId] of Object.entries(payload.sessions)) {
        const cleanPattern = String(pattern ?? '').trim();
        if (!cleanPattern || cleanPattern === '__proto__' || cleanPattern === 'constructor' || cleanPattern === 'prototype') {
          throw new Error(`非法会话规则: ${pattern}`);
        }
        if (typeof targetId !== 'string' || !validIds.has(targetId)) {
          throw new Error(`会话规则 "${cleanPattern}" 指向不存在的身体 "${targetId}"`);
        }
        nextSessions[cleanPattern] = targetId;
      }

      const stamp = Date.now();
      const bodiesMap = snapshotCurrentBodiesMap();
      const nextDefault = typeof payload.defaultId === 'string' && validIds.has(payload.defaultId)
        ? payload.defaultId
        : defaultId;
      writeBodiesJsonAtomically({
        bodiesMap,
        nextDefaultId: nextDefault,
        nextSessions,
        stamp,
      });

      defaultId = nextDefault;
      sessions = nextSessions;
      hasBodiesConfig = true;
      refreshFacade();

      return {
        defaultId,
        sessions: { ...sessions },
      };
    });
  }

  function resolveTopologyFromDisk() {
    const baseState = rootStatePath ?? entries[0]?.gateway?.getStatePath?.();
    if (!baseState) {
      return {
        defaultId,
        hasBodiesConfig,
        sessions: { ...sessions },
        specs: entries.map((e) => ({ ...specsById.get(e.id) })),
      };
    }
    const resolved = resolveBodySpecs({
      resolvedStatePath: baseState,
      resolvedPort: resolvedSpecDefaults.resolvedPort,
      manifestPath: resolvedSpecDefaults.manifestPath,
      nsfw: resolvedSpecDefaults.nsfw,
      nsfwSexual: resolvedSpecDefaults.nsfwSexual,
      nsfwLactation: resolvedSpecDefaults.nsfwLactation,
    });
    if (!resolved.hasBodiesConfig && entries.length === 1 && entries[0].id !== 'main') {
      const onlySpec = specsById.get(entries[0].id);
      return {
        defaultId: entries[0].id,
        hasBodiesConfig: false,
        sessions: {},
        specs: [{ ...resolved.specs[0], ...onlySpec, id: entries[0].id }],
      };
    }
    return resolved;
  }

  function assertNoDuplicateExplicitPorts(specsList) {
    const ownerByPort = new Map();
    for (const spec of specsList) {
      if (Number.isInteger(spec.port) && spec.port > 0) {
        const existing = ownerByPort.get(spec.port);
        if (existing) {
          throw createValidationError(`Bodies "${existing}" and "${spec.id}" share port ${spec.port}`);
        }
        ownerByPort.set(spec.port, spec.id);
      }
    }
  }

  function applyReloadCheckpointUpdates({ statePath, spec, preflight, activeOverride, stamp }) {
    const hasConfigPatch = Boolean(preflight.validatedConfig);
    const needsActive = typeof activeOverride === 'boolean';
    const needsParams = Boolean(preflight.isV3 && preflight.nextParameterFiles);
    if (!hasConfigPatch && !needsActive && !needsParams) return null;
    if (!statePath || !existsSync(statePath)) return null;
    const latestRaw = readRawCheckpoint(statePath);
    let nextRaw = structuredClone(latestRaw);
    if (hasConfigPatch) {
      nextRaw = buildUpdatedCheckpoint({ raw: nextRaw, spec, patch: preflight.validatedConfig }).nextRaw;
    }
    if (needsActive) nextRaw.active = activeOverride;
    if (needsParams && nextRaw.schemaVersion === preparedCheckpointVersion && isRecord(nextRaw.bodyDefinition)) {
      nextRaw.bodyDefinition = {
        ...nextRaw.bodyDefinition,
        parameterFiles: preflight.nextParameterFiles,
      };
    }
    if (jsonValuesEqual(latestRaw, nextRaw)) return null;
    const backupPath = backupFileIfExists(statePath, stamp);
    atomicWriteJson(statePath, nextRaw);
    return { statePath, backupPath };
  }

  async function reconcileBoundSessions(targetEntries, facadeRef) {
    const claimedSessions = new Map();
    for (const entry of targetEntries) {
      const initialBoundId = entry.gateway.getBoundSessionId?.();
      if (!initialBoundId) continue;
      const mappedTarget = facadeRef.resolveSessionTarget?.(initialBoundId);
      const conflictsExplicitMapping = mappedTarget?.explicitlyMapped && mappedTarget.id !== entry.id;
      const duplicateOwner = claimedSessions.has(initialBoundId);
      if (conflictsExplicitMapping || duplicateOwner) {
        await entry.gateway.unbindSession?.(initialBoundId);
      } else {
        claimedSessions.set(initialBoundId, entry.id);
      }
    }
  }

  /**
   * 受控热重载（停旧 Gateway → 启新 Gateway，新 Worker 全量重读脚本/参数，停旧前独立 Worker 预检零中断）。
   * - 传 bodyId（且 reloadTopology !== true）：重载单具身体，并同步 bodies.json 中该身体的配置。
   * - 省略 bodyId（或 all/reloadTopology 为 true）：重读 bodies.json 全量同步增删身体、端口与会话路由，并重载全部身体。
   */
  async function reloadBody(payload = {}) {
    assertWriteAllowed();
    if (!isRecord(payload)) {
      throw createValidationError('reloadBody payload must be an object');
    }
    if (payload.active !== undefined && typeof payload.active !== 'boolean') {
      throw createValidationError('active 必须为布尔值');
    }
    if (payload.refreshParameters !== undefined && typeof payload.refreshParameters !== 'boolean') {
      throw createValidationError('refreshParameters 必须为布尔值');
    }
    if (payload.reloadTopology !== undefined && typeof payload.reloadTopology !== 'boolean') {
      throw createValidationError('reloadTopology 必须为布尔值');
    }
    if (payload.all !== undefined && typeof payload.all !== 'boolean') {
      throw createValidationError('all 必须为布尔值');
    }

    const bodyId = typeof payload.bodyId === 'string' && payload.bodyId.trim()
      ? payload.bodyId.trim()
      : null;
    const fullReload = !bodyId || payload.all === true || payload.reloadTopology === true;
    const refreshParameters = payload.refreshParameters === true;
    const activeOverride = typeof payload.active === 'boolean' ? payload.active : undefined;

    invalidateCatalogCaches();

    if (!fullReload) {
      return withBodyLock(bodyId, async (owners) => {
        const idx = entries.findIndex((e) => e.id === bodyId);
        if (idx < 0) throw new Error(`Unknown body "${bodyId}"`);
        const prevEntry = entries[idx];
        const prevSpec = specsById.get(bodyId);

        let resolved;
        try {
          resolved = resolveTopologyFromDisk();
          assertNoDuplicateExplicitPorts(resolved.specs);
        } catch (error) {
          throw createValidationError(formatPreflightError(error));
        }

        let targetSpec = { ...prevSpec };
        let topologyChanged = false;
        let sameBodyIdSet = false;
        if (resolved.hasBodiesConfig) {
          const diskSpec = resolved.specs.find((s) => s.id === bodyId);
          if (!diskSpec) {
            throw createValidationError(
              `身体 "${bodyId}" 已从 bodies.json 移除；请不传 bodyId（或设置 reloadTopology: true）执行全量重载`,
            );
          }
          targetSpec = { ...diskSpec };
          const currentIds = new Set(entries.map((e) => e.id));
          const diskIds = new Set(resolved.specs.map((s) => s.id));
          sameBodyIdSet = currentIds.size === diskIds.size && [...currentIds].every((id) => diskIds.has(id));
          topologyChanged = !sameBodyIdSet;

          if (Number.isInteger(targetSpec.port) && targetSpec.port > 0) {
            const portConflict = entries.find((e) => e.id !== bodyId && e.gateway.port === targetSpec.port);
            if (portConflict) {
              throw createValidationError(
                `端口 ${targetSpec.port} 正被身体 "${portConflict.id}" 占用；请执行全量重载以切换端口`,
              );
            }
          }
          const targetStateKey = resolve(targetSpec.statePath);
          const stateConflict = entries.find(
            (e) => e.id !== bodyId && e.gateway.getStatePath?.() && resolve(e.gateway.getStatePath()) === targetStateKey,
          );
          if (stateConflict) {
            throw createValidationError(
              `存档路径 ${targetSpec.statePath} 正被身体 "${stateConflict.id}" 占用`,
            );
          }
        }

        let preflight;
        try {
          preflight = await preflightReloadBody({
            spec: targetSpec,
            activeOverride,
            configPatch: targetSpec.config ?? null,
            refreshParameters,
          });
        } catch (error) {
          throw createValidationError(formatPreflightError(error));
        }

        const bindPort = resolveReusePort(targetSpec, prevSpec, prevEntry);
        // 停机前预留原实例写权；存档切换时新目标在停机与写盘前先独占保护，
        // 占用冲突在此时失败，服务与文件都尚未被触碰。
        owners.reserveGateway(prevEntry.gateway);
        const canonicalTarget = canonicalStatePath(targetSpec.statePath);
        const sameState = prevEntry.gateway.getStatePath?.() === canonicalTarget;
        if (!sameState) owners.acquireTarget(canonicalTarget);
        await prevEntry.gateway.stop();
        if (stopped) throw createStoppingError();

        const stamp = Date.now();
        let written = null;
        try {
          written = applyReloadCheckpointUpdates({
            statePath: canonicalTarget,
            spec: targetSpec,
            preflight,
            activeOverride,
            stamp,
          });
          const nextGw = await startManagedGateway({
            bodyId,
            manifestPath: preflight.isV3 ? null : targetSpec.manifestPath,
            statePath: canonicalTarget,
            port: bindPort,
            defaultNsfw: targetSpec.nsfw,
            defaultNsfwSexual: targetSpec.nsfwSexual ?? targetSpec.nsfw,
            defaultNsfwLactation: targetSpec.nsfwLactation ?? targetSpec.nsfw,
            stateOwnerReservation: owners.forPath(canonicalTarget),
          });

          specsById.set(bodyId, { ...targetSpec, port: nextGw.port });
          entries = entries.map((e, i) => (i === idx ? { id: bodyId, gateway: nextGw } : e));
          if (resolved.hasBodiesConfig && sameBodyIdSet) {
            defaultId = resolved.defaultId ?? entries[0]?.id ?? null;
            hasBodiesConfig = true;
            sessions = { ...resolved.sessions };
          }
          currentFacade = buildFacade();
          await reconcileBoundSessions(entries, currentFacade);
          refreshFacade();
          if (written) {
            pruneManagedBackups(written.statePath, { protect: written.backupPath ? [written.backupPath] : [] });
          }

          return {
            mode: 'single',
            bodyId,
            restarted: true,
            topologyReloaded: Boolean(resolved.hasBodiesConfig && sameBodyIdSet),
            topologyChanged,
            reloaded: [bodyId],
            added: [],
            removed: [],
            port: nextGw.port,
            active: nextGw.getHealth?.()?.active ?? null,
            moduleIds: preflight.moduleIds,
            backupNames: written?.backupPath ? [basename(written.backupPath)] : [],
          };
        } catch (error) {
          if (written?.backupPath && existsSync(written.backupPath)) {
            copyFileSync(written.backupPath, written.statePath);
          }
          if (!stopped) {
            try {
              await restartSingleBody(bodyId, owners, prevSpec);
            } catch { /* ignore */ }
          }
          throw error;
        }
      });
    }

    return withGlobalLock(async (owners) => {
      let resolved;
      try {
        resolved = resolveTopologyFromDisk();
        assertNoDuplicateExplicitPorts(resolved.specs);
      } catch (error) {
        throw createValidationError(formatPreflightError(error));
      }

      const preflights = new Map();
      const preflightErrors = [];
      for (const spec of resolved.specs) {
        try {
          preflights.set(
            spec.id,
            await preflightReloadBody({
              spec,
              activeOverride,
              configPatch: spec.config ?? null,
              refreshParameters,
            }),
          );
        } catch (error) {
          preflightErrors.push(`${spec.id}: ${formatPreflightError(error)}`);
        }
      }
      if (preflightErrors.length > 0) {
        throw createValidationError(preflightErrors.join('；'));
      }

      const reservedPorts = new Set(
        resolved.specs
          .filter((s) => Number.isInteger(s.port) && s.port > 0)
          .map((s) => s.port),
      );
      const plannedSpecs = resolved.specs.map((spec) => ({
        spec,
        bindPort: resolveReusePort(spec, specsById.get(spec.id), getEntry(spec.id), reservedPorts),
      }));

      const prevEntries = [...entries];
      const prevSpecsSnapshot = new Map([...specsById.entries()].map(([id, s]) => [id, { ...s }]));
      const prevDefaultId = defaultId;
      const prevHasBodiesConfig = hasBodiesConfig;
      const prevSessions = { ...sessions };

      const prevIds = new Set(prevEntries.map((e) => e.id));
      const nextIds = new Set(resolved.specs.map((s) => s.id));
      const removed = [...prevIds].filter((id) => !nextIds.has(id));
      const added = resolved.specs.filter((s) => !prevIds.has(s.id)).map((s) => s.id);
      const reloaded = resolved.specs.filter((s) => prevIds.has(s.id)).map((s) => s.id);

      // 全部停机前为每具在役身体预留写权；新目标在停机与写盘前逐个独占保护，
      // 占用冲突在此处失败，一切服务与文件尚未被触碰。
      for (const entry of prevEntries) {
        if (entry.gateway.getStatePath?.()) owners.reserveGateway(entry.gateway);
      }
      const currentCanonicals = new Set(
        prevEntries.map((entry) => entry.gateway.getStatePath?.()).filter(Boolean),
      );
      for (const { spec } of plannedSpecs) {
        if (!currentCanonicals.has(canonicalStatePath(spec.statePath))) {
          owners.acquireTarget(spec.statePath);
        }
      }
      await Promise.allSettled(prevEntries.map((e) => e.gateway.stop?.()));
      if (stopped) throw createStoppingError();

      const stamp = Date.now();
      const writtenBackups = [];
      const startedNext = [];
      try {
        for (const { spec, bindPort } of plannedSpecs) {
          const preflight = preflights.get(spec.id);
          const canonicalTarget = canonicalStatePath(spec.statePath);
          const written = applyReloadCheckpointUpdates({
            statePath: canonicalTarget,
            spec,
            preflight,
            activeOverride,
            stamp,
          });
          if (written) writtenBackups.push(written);

          const nextGw = await startManagedGateway({
            bodyId: spec.id,
            manifestPath: preflight.isV3 ? null : spec.manifestPath,
            statePath: canonicalTarget,
            port: bindPort,
            defaultNsfw: spec.nsfw,
            defaultNsfwSexual: spec.nsfwSexual ?? spec.nsfw,
            defaultNsfwLactation: spec.nsfwLactation ?? spec.nsfw,
            stateOwnerReservation: owners.forPath(canonicalTarget),
          });
          startedNext.push({ id: spec.id, gateway: nextGw, spec: { ...spec, port: nextGw.port } });
        }

        entries = startedNext.map(({ id, gateway }) => ({ id, gateway }));
        specsById.clear();
        for (const { id, spec } of startedNext) {
          specsById.set(id, spec);
        }
        defaultId = resolved.defaultId ?? entries[0]?.id ?? null;
        hasBodiesConfig = Boolean(resolved.hasBodiesConfig);
        sessions = { ...resolved.sessions };
        currentFacade = buildFacade();
        await reconcileBoundSessions(entries, currentFacade);
        refreshFacade();
        for (const written of writtenBackups) {
          pruneManagedBackups(written.statePath, { protect: written.backupPath ? [written.backupPath] : [] });
        }

        return {
          mode: 'full',
          restarted: true,
          topologyReloaded: true,
          defaultId,
          hasBodiesConfig,
          sessions: { ...sessions },
          reloaded,
          added,
          removed,
          bodies: entries.map((e) => ({
            id: e.id,
            port: e.gateway.port,
            active: e.gateway.getHealth?.()?.active ?? null,
            moduleIds: preflights.get(e.id)?.moduleIds ?? [],
          })),
          backupNames: writtenBackups
            .filter((b) => b.backupPath)
            .map((b) => basename(b.backupPath)),
        };
      } catch (error) {
        await Promise.allSettled(startedNext.map((item) => item.gateway.stop?.()));
        for (const written of writtenBackups) {
          if (written.backupPath && existsSync(written.backupPath)) {
            copyFileSync(written.backupPath, written.statePath);
          }
        }
        if (!stopped) {
          const restoredEntries = [];
          for (const prev of prevEntries) {
            const oldSpec = prevSpecsSnapshot.get(prev.id);
            if (!oldSpec) continue;
            try {
              const restoreCanonical = canonicalStatePath(oldSpec.statePath);
              const oldGw = await startManagedGateway({
                bodyId: prev.id,
                manifestPath: oldSpec.manifestPath === undefined ? undefined : oldSpec.manifestPath,
                statePath: restoreCanonical,
                port: Number.isInteger(oldSpec.port) && oldSpec.port > 0 ? oldSpec.port : 0,
                defaultNsfw: oldSpec.nsfw,
                defaultNsfwSexual: oldSpec.nsfwSexual ?? oldSpec.nsfw,
                defaultNsfwLactation: oldSpec.nsfwLactation ?? oldSpec.nsfw,
                stateOwnerReservation: owners.forPath(restoreCanonical),
              });
              restoredEntries.push({ id: prev.id, gateway: oldGw });
              specsById.set(prev.id, { ...oldSpec, port: oldGw.port });
            } catch { /* ignore individual restore error */ }
          }
          if (restoredEntries.length > 0) {
            entries = restoredEntries;
            defaultId = prevDefaultId;
            hasBodiesConfig = prevHasBodiesConfig;
            sessions = prevSessions;
            refreshFacade();
          }
        }
        throw error;
      }
    });
  }

  function getWatchTargets() {
    const bodiesJsonPath = resolveBodiesJsonPath();
    const bodies = [];
    for (const entry of entries) {
      const spec = specsById.get(entry.id) ?? {};
      const statePath = spec.statePath ?? entry.gateway.getStatePath?.() ?? null;
      const manifestPaths = new Set();
      const watchDirs = new Set();
      let touchesPackage = false;

      let raw = null;
      if (statePath && existsSync(statePath)) {
        try { raw = readRawCheckpoint(statePath); } catch { /* ignore */ }
      }
      const isV3 = raw?.schemaVersion === preparedCheckpointVersion && isRecord(raw.bodyDefinition);
      if (isV3) {
        for (const scriptEntry of raw.bodyDefinition.scripts ?? []) {
          const ref = typeof scriptEntry === 'string' ? scriptEntry : scriptEntry?.path;
          if (typeof ref !== 'string') continue;
          try {
            const absPath = fileURLToPath(bodyFileUrl(ref));
            watchDirs.add(dirname(absPath));
            if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
          } catch { /* ignore */ }
        }
        for (const initRef of raw.bodyDefinition.startupScripts ?? []) {
          if (typeof initRef !== 'string') continue;
          try {
            const absPath = fileURLToPath(bodyFileUrl(initRef));
            watchDirs.add(dirname(absPath));
            if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
          } catch { /* ignore */ }
        }
      } else {
        const manifestPath = resolveBodyManifestPath(spec);
        if (manifestPath) {
          manifestPaths.add(manifestPath);
          const nsfwPath = join(PACKAGE_ROOT, 'body-modules-nsfw.json');
          if (manifestPath === DEFAULT_MANIFEST_PATH || manifestPath.startsWith(PACKAGE_ROOT)) {
            manifestPaths.add(nsfwPath);
          }
          if (existsSync(manifestPath)) {
            try {
              const manifest = readManifest(manifestPath);
              for (const s of manifest.scripts) {
                const absPath = fileURLToPath(s.url);
                watchDirs.add(dirname(absPath));
                if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
              }
              for (const u of manifest.initializers) {
                const absPath = fileURLToPath(u);
                watchDirs.add(dirname(absPath));
                if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
              }
            } catch { /* ignore */ }
          }
        }
      }
      if (touchesPackage) {
        watchDirs.add(join(PACKAGE_ROOT, 'lib'));
      }
      bodies.push({
        id: entry.id,
        manifestPaths: [...manifestPaths],
        watchDirs: [...watchDirs],
      });
    }
    return { bodiesJsonPath, bodies };
  }

  function stop() {
    stopped = true;
    stopPromise ??= (async () => {
      const immediateStops = [
        ...entries.map((e) => e.gateway.stop?.()),
        ...[...bootingGateways].map((gw) => gw.stop?.()),
      ];
      await Promise.allSettled(immediateStops);
      await Promise.allSettled([...inFlightOps]);
      await Promise.allSettled([
        ...entries.map((e) => e.gateway.stop?.()),
        ...[...bootingGateways].map((gw) => gw.stop?.()),
      ]);
    })();
    return stopPromise;
  }

  return {
    facade: dynamicFacade,
    getEntries: () => entries,
    getCapabilitiesMeta,
    validateBodyChange,
    updateBodyConfig,
    updateBodyAssembly,
    createManagedBody,
    updateSessionRoutes,
    reloadBody,
    getWatchTargets,
    getLastInternalBodiesJsonWrite: () => lastInternalBodiesJsonWrite,
    isWriteFrozen,
    getWriteFreezeReason,
    freezeWrites,
    unfreezeWrites,
    stop,
  };
}
