import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPlainObject as isRecord } from '../../json-safe.js';
import { bodyFileUrl } from '../../lib/body-files.js';
import { inspectReconcilePendingActions } from '../actions.js';
import { createCheckpointStore, DISALLOWED_PART_KEYS, preparedCheckpointVersion } from '../checkpoint.js';
import { readManifest, restoreBodyManifest, saveBodyManifest } from '../config.js';
import { createBodyRunner } from '../runner.js';
import { acquireStateOwner } from '../state-owner.js';
import {
  buildUpdatedCheckpoint,
  validateConfigPatch,
  validateParametersInput,
  validateProfileInput,
  validateThermalDefaultsInput,
} from './config-patch.js';
import { createValidationError } from './errors.js';
import { atomicWriteJson, backupFileIfExists, pruneManagedBackups } from './files.js';
import { resolveBodyManifestPath } from './paths.js';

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

export function collectAllowedUrlsFromBody(rawCheckpoint, spec) {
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

export async function preflightReloadBody({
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
