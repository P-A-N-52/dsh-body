import { copyFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { startGateway } from '../../gateway.js';
import { isPlainObject as isRecord } from '../../json-safe.js';
import { createBodyFacade, resolveBodySpecs } from '../../multibody.js';
import {
  createCheckpointStore,
  DISALLOWED_PART_KEYS,
  emptyCheckpoint,
  fromOwnEntries,
  preparedCheckpointVersion,
} from '../checkpoint.js';
import { getBuildInfo } from '../build-info.js';
import { jsonValuesEqual } from '../logs.js';
import { buildPartVersions, carryPartVersions } from '../migration.js';
import { createBodyRunner } from '../runner.js';
import { acquireStateOwner, canonicalStatePath, reserveStateOwner } from '../state-owner.js';
import { applyStartupScripts, startupRecord } from '../startup.js';
import { resolveBodiesJsonPath, snapshotCurrentBodiesMap, writeBodiesJsonAtomically as writeBodiesJsonFile } from './bodies-file.js';
import { invalidateCatalogCaches, listAvailablePresetsAndModules, listParameterCatalog } from './catalog.js';
import {
  ALLOWED_CONFIG_KEYS,
  VALID_BODY_ID_RE,
  buildUpdatedCheckpoint,
  validateConfigPatch,
} from './config-patch.js';
import {
  DEFAULT_WRITE_FREEZE_REASON,
  createStoppingError,
  createValidationError,
  createWriteFrozenError,
  formatPreflightError,
} from './errors.js';
import { atomicWriteJson, backupFileIfExists, pruneManagedBackups, readRawCheckpoint } from './files.js';
import { collectAllowedUrlsFromBody, dryRunAssembly, preflightReloadBody } from './preflight.js';
import { computeWatchTargets } from './watch-targets.js';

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

  let lastInternalBodiesJsonWrite = null;

  function writeBodiesJsonAtomically({ bodiesMap, nextDefaultId, nextSessions, stamp }) {
    const file = resolveBodiesJsonPath({ rootStatePath, entries });
    if (!file) return null;
    return writeBodiesJsonFile({
      file,
      bodiesMap,
      nextDefaultId,
      nextSessions,
      stamp,
      onWrite: (lastWrite) => {
        lastInternalBodiesJsonWrite = lastWrite;
      },
    }).file;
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
        const bodiesFile = resolveBodiesJsonPath({ rootStatePath, entries });
        if (bodiesFile && existsSync(bodiesFile)) {
          const bodiesMap = snapshotCurrentBodiesMap({ rootStatePath, entries, specsById });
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
        const bodiesFile = resolveBodiesJsonPath({ rootStatePath, entries });
        if (bodiesFile && existsSync(bodiesFile)) {
          const bodiesMap = snapshotCurrentBodiesMap({ rootStatePath, entries, specsById });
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

      const bodiesMap = snapshotCurrentBodiesMap({ rootStatePath, entries, specsById });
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
      const bodiesMap = snapshotCurrentBodiesMap({ rootStatePath, entries, specsById });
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
    return computeWatchTargets({ rootStatePath, entries, specsById });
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
