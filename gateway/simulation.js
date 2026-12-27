import { randomUUID } from 'node:crypto';
import { isPlainObject as isRecord } from '../json-safe.js';
import { defaultClimate, legacyAirTemperature } from '../organs/body-inputs/climate-state.js';
import { setAction } from './actions.js';
import { DISALLOWED_PART_KEYS, emptyCheckpoint, fromOwnEntries } from './checkpoint.js';
import { heartbeatSeconds } from './config.js';
import { clearDemandDecisions, scopeDemandDecisions, stepDemandDecisions } from './demand-decisions.js';
import { applyHeartbeatResult, createFieldRegistry, FatalOperationError } from './operations.js';
import { formatError } from './runner.js';
import { applyStartupScripts, startupRecord } from './startup.js';

function truncateError(error) {
  return formatError(error).slice(0, 500);
}

function withDefaults(defaults, saved, label = 'body part') {
  if (saved === undefined) return structuredClone(defaults);
  if (!isRecord(saved)) throw new Error(`${label} is not an object`);
  const result = { ...saved };
  for (const [key, value] of Object.entries(defaults)) {
    if (!Object.hasOwn(result, key)) {
      result[key] = structuredClone(value);
    } else if (isRecord(value) && isRecord(result[key])) {
      result[key] = withDefaults(value, result[key]);
    }
  }
  return result;
}

// 绑定入参归一化由 runtime 与 simulation 共用：null/undefined 表示不带预期会话，
// 其余情况必须是非空字符串，按修剪后的值比较。
export function normalizeExpectedSessionId(expectedSessionId) {
  if (expectedSessionId === null || expectedSessionId === undefined) return null;
  if (typeof expectedSessionId !== 'string' || !expectedSessionId.trim()) {
    throw new TypeError('expectedSessionId must be a nonempty string');
  }
  return expectedSessionId.trim();
}

export function createBodySimulation({
  store,
  actions,
  runner,
  logs = null,
  bodyId = null,
  host = null,
  getAssemblyInfo = () => null,
  getModuleIds = () => [],
  now,
  autoTick,
  heartbeatIntervalMs,
  catchUpMinutes,
  maxNotifications,
  isStopping,
  requireBinding = false,
  demandDecisions = false,
  isWriteFrozen = () => false,
  getNsfw = (checkpoint) => Boolean(checkpoint?.nsfw),
  getNsfwSexual = (checkpoint) => Boolean(checkpoint?.nsfwSexual ?? checkpoint?.nsfw),
  getNsfwLactation = (checkpoint) => Boolean(checkpoint?.nsfwLactation ?? checkpoint?.nsfw),
  onBatchCommitted = null,
  telemetry = null,
}) {
  const traceStages = Boolean(telemetry?.stages && typeof telemetry?.onStage === 'function');
  const captureArtifacts = typeof telemetry?.onRoundArtifacts === 'function';
  const traceLifecycle = typeof telemetry?.onCatchUpLifecycle === 'function';
  const hasThreadCpuUsage = typeof process.threadCpuUsage === 'function';
  const isDormant = (checkpoint = store.current) => Boolean(requireBinding && !checkpoint?.boundSessionId);
  const writeFrozenNow = () => Boolean(isWriteFrozen());
  let heartbeatWork;
  let lastRunnerTrace = null;
  let lastRoundArtifacts = null;
  let timer = null;
  let autoHeartbeat = false;
  let registry = new Map();
  // The last successful round's values, separate from startup patches and worker lifetime.
  let publishedParts = {};
  // Runtime-only read telemetry aggregated strictly after atomic batch commits (never written to checkpoint).
  let observedRounds = 0;
  let observedCommitEpoch = 0;
  let observedTopologyVersion = 0;
  let lastObservedSimulatedSeconds = null;
  let observedByModule = new Map();

  function resetObservedReads() {
    observedRounds = 0;
    observedCommitEpoch = 0;
    observedTopologyVersion += 1;
    lastObservedSimulatedSeconds = null;
    observedByModule = new Map();
  }

  function ensureObservedRecord(partId) {
    let rec = observedByModule.get(partId);
    if (!rec) {
      rec = {
        fieldsByTarget: new Map(),
        publishedByTarget: new Map(),
        probes: new Set(),
        calls: new Set(),
        functions: new Set(),
        scan: false,
      };
      observedByModule.set(partId, rec);
    }
    return rec;
  }

  function addGroupedProps(targetMap, grouped) {
    let changed = false;
    for (const targetId in grouped) {
      if (!Object.hasOwn(grouped, targetId)) continue;
      const props = grouped[targetId];
      if (!Array.isArray(props) || props.length === 0) continue;
      let set = targetMap.get(targetId);
      if (!set) {
        set = new Set();
        targetMap.set(targetId, set);
        changed = true;
      }
      for (let i = 0; i < props.length; i += 1) {
        const before = set.size;
        set.add(props[i]);
        if (set.size !== before) changed = true;
      }
    }
    return changed;
  }

  function addFlatFieldRefs(targetMap, refs) {
    let changed = false;
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      const dot = ref.indexOf('.');
      if (dot <= 0) continue;
      const targetId = ref.slice(0, dot);
      const prop = ref.slice(dot + 1);
      let set = targetMap.get(targetId);
      if (!set) {
        set = new Set();
        targetMap.set(targetId, set);
        changed = true;
      }
      const before = set.size;
      set.add(prop);
      if (set.size !== before) changed = true;
    }
    return changed;
  }

  function recordObservedReads(roundObserved, simSec, roundsIncrement = 1) {
    const prevRounds = observedRounds;
    observedRounds += roundsIncrement;
    observedCommitEpoch += roundsIncrement;
    lastObservedSimulatedSeconds = typeof simSec === 'number' && Number.isFinite(simSec) ? simSec : null;
    // observedRounds 0 -> >0 会翻转 graph.diagnostics.observedDiff.available，即使本轮无新边也必须失效图拓扑缓存。
    let topologyChanged = prevRounds === 0 && observedRounds > 0;
    if (isRecord(roundObserved)) {
      for (const partId in roundObserved) {
        if (!Object.hasOwn(roundObserved, partId)) continue;
        const entry = roundObserved[partId];
        if (!isRecord(entry)) continue;
        const rec = ensureObservedRecord(partId);
        if (entry.f) {
          if (addGroupedProps(rec.fieldsByTarget, entry.f)) topologyChanged = true;
        } else if (entry.fields?.length) {
          if (addFlatFieldRefs(rec.fieldsByTarget, entry.fields)) topologyChanged = true;
        }
        if (entry.p) {
          if (addGroupedProps(rec.publishedByTarget, entry.p)) topologyChanged = true;
        } else if (entry.published?.length) {
          if (addFlatFieldRefs(rec.publishedByTarget, entry.published)) topologyChanged = true;
        }
        const probes = entry.r ?? entry.probes;
        if (probes) {
          for (let i = 0; i < probes.length; i += 1) {
            const target = probes[i];
            const before = rec.probes.size;
            rec.probes.add(target);
            if (rec.probes.size !== before && !rec.fieldsByTarget.has(target)) {
              topologyChanged = true;
            }
          }
        }
        const calls = entry.c ?? entry.calls;
        if (calls) {
          for (let i = 0; i < calls.length; i += 1) {
            const before = rec.calls.size;
            rec.calls.add(calls[i]);
            if (rec.calls.size !== before) topologyChanged = true;
          }
        }
        const functions = entry.n ?? entry.functions;
        if (functions) {
          for (let i = 0; i < functions.length; i += 1) {
            const before = rec.functions.size;
            rec.functions.add(functions[i]);
            if (rec.functions.size !== before) topologyChanged = true;
          }
        }
        if ((entry.s === true || entry.scan === true) && !rec.scan) {
          rec.scan = true;
          topologyChanged = true;
        }
      }
    }
    if (topologyChanged) observedTopologyVersion += 1;
  }

  function getObservedMeta() {
    return {
      topologyVersion: observedTopologyVersion,
      observedRounds,
      lastObservedSimulatedSeconds,
    };
  }

  function formatGroupedRefsSorted(targetMap) {
    const out = [];
    for (const [targetId, props] of targetMap) {
      for (const prop of props) {
        out.push(`${targetId}.${prop}`);
      }
    }
    return out.sort();
  }

  function canonicalizeRoundObservedReads(roundObserved) {
    if (!isRecord(roundObserved)) return null;
    const out = {};
    const ids = new Set(registry.keys());
    for (const partId of getModuleIds()) ids.add(partId);
    for (const partId in roundObserved) {
      if (Object.hasOwn(roundObserved, partId)) ids.add(partId);
    }
    for (const partId of ids) {
      const entry = Object.hasOwn(roundObserved, partId) ? roundObserved[partId] : null;
      if (!isRecord(entry)) {
        out[partId] = { fields: [], published: [], probes: [], calls: [], functions: [], scan: false };
        continue;
      }
      const fieldTargets = new Set();
      const fields = [];
      if (entry.f) {
        for (const targetId in entry.f) {
          if (!Object.hasOwn(entry.f, targetId)) continue;
          fieldTargets.add(targetId);
          for (const prop of entry.f[targetId]) fields.push(`${targetId}.${prop}`);
        }
      } else if (entry.fields) {
        for (const ref of entry.fields) {
          fields.push(ref);
          const dot = ref.indexOf('.');
          if (dot > 0) fieldTargets.add(ref.slice(0, dot));
        }
      }
      const published = [];
      if (entry.p) {
        for (const targetId in entry.p) {
          if (!Object.hasOwn(entry.p, targetId)) continue;
          for (const prop of entry.p[targetId]) published.push(`${targetId}.${prop}`);
        }
      } else if (entry.published) {
        for (const ref of entry.published) published.push(ref);
      }
      const rawProbes = entry.r ?? entry.probes ?? [];
      const probes = rawProbes.filter((target) => !fieldTargets.has(target)).sort();
      out[partId] = {
        fields: fields.sort(),
        published: published.sort(),
        probes,
        calls: [...(entry.c ?? entry.calls ?? [])].sort(),
        functions: [...(entry.n ?? entry.functions ?? [])].sort(),
        scan: entry.s === true || entry.scan === true,
      };
    }
    return out;
  }

  function getObservedReads() {
    const modules = {};
    for (const [partId, rec] of observedByModule) {
      const probes = [];
      for (const target of rec.probes) {
        if (!rec.fieldsByTarget.has(target)) probes.push(target);
      }
      modules[partId] = {
        fields: formatGroupedRefsSorted(rec.fieldsByTarget),
        published: formatGroupedRefsSorted(rec.publishedByTarget),
        probes: probes.sort(),
        calls: [...rec.calls].sort(),
        functions: [...rec.functions].sort(),
        scan: rec.scan,
      };
    }
    return {
      observedRounds,
      lastObservedSimulatedSeconds,
      modules,
    };
  }
  let fatalFailure = null;
  let lastHeartbeat = {
    lastSuccessAtMs: null,
    lastErrorAtMs: null,
    lastError: null,
    consecutiveFailures: 0,
  };

  function remapPendingAfterWallSkip(current, skippedRounds) {
    if (!Number.isSafeInteger(skippedRounds) || skippedRounds <= 0) return current;
    const shiftSeconds = skippedRounds * heartbeatSeconds;
    const activeIds = new Set(current.activeBatch?.actionIds ?? []);
    const unlockedFloor = (current.activeBatch?.targetSimulatedSeconds ?? current.snapshot.simulatedSeconds) + heartbeatSeconds;
    let nextActions = null;
    let prevEffectiveAt = 0;

    for (const id of current.pendingActionIds) {
      const record = current.actions[id];
      if (activeIds.has(id)) {
        prevEffectiveAt = Math.max(prevEffectiveAt, record.effectiveAt);
        continue;
      }
      const target = Math.max(unlockedFloor, prevEffectiveAt, record.effectiveAt - shiftSeconds);
      const effectiveAt = Math.max(prevEffectiveAt, Math.min(record.effectiveAt, target));
      if (effectiveAt < record.effectiveAt) {
        nextActions ??= { ...current.actions };
        setAction(nextActions, id, {
          ...record,
          effectiveAt,
          originalEffectiveAt: record.originalEffectiveAt ?? record.effectiveAt,
        });
      }
      prevEffectiveAt = Math.max(prevEffectiveAt, effectiveAt);
    }

    const effectiveActions = nextActions ?? current.actions;
    const highestPending = current.pendingActionIds.length
      ? Math.max(...current.pendingActionIds.map((id) => effectiveActions[id].effectiveAt))
      : 0;
    const shiftedLast = Math.max(0, (current.lastEffectiveAt ?? 0) - shiftSeconds);
    const lastEffectiveAt = Math.max(highestPending, shiftedLast);

    if (!nextActions && lastEffectiveAt === current.lastEffectiveAt) return current;
    return {
      ...current,
      actions: effectiveActions,
      lastEffectiveAt,
    };
  }

  function makeBatch(current) {
    const targetSimulatedSeconds = current.snapshot.simulatedSeconds + heartbeatSeconds;
    const pending = current.pendingActionIds;
    let actionIds;
    if (pending.length === 0 || current.actions[pending[0]].effectiveAt > targetSimulatedSeconds) {
      actionIds = [];
    } else {
      actionIds = [];
      for (let i = 0; i < pending.length; i += 1) {
        const id = pending[i];
        if (current.actions[id].effectiveAt > targetSimulatedSeconds) break;
        actionIds.push(id);
      }
    }
    return {
      id: targetSimulatedSeconds,
      targetSimulatedSeconds,
      targetWallTimeMs: current.wallTimeMs + heartbeatIntervalMs,
      actionIds,
      attempts: 0,
      lastError: null,
      startedAtWallTimeMs: now(),
    };
  }

  async function runHeartbeat(current, batch) {
    const suppressNotifications = batch.suppressNotifications === true;
    const batchActions = batch.actionIds.length > 0
      ? batch.actionIds.map((id) => current.actions[id].action)
      : [];
    const result = await runner.heartbeat({
      snapshot: current.snapshot,
      actions: batchActions,
      cues: batch.sexualCue && getNsfwSexual(current) ? [{ category: 'nsfwSexual' }] : [],
      dt: heartbeatSeconds,
      simulatedSeconds: batch.targetSimulatedSeconds,
      wallTimeMs: batch.targetWallTimeMs,
      suppressNotifications,
      boundSessionId: current.boundSessionId ?? null,
      publishedParts,
      observedAckEpoch: observedCommitEpoch,
      fullObservedReads: captureArtifacts,
    });
    if (traceStages) {
      lastRunnerTrace = typeof runner.getLastHeartbeatTrace === 'function'
        ? runner.getLastHeartbeatTrace()
        : null;
    }
    const applied = applyHeartbeatResult(registry, current.snapshot, batch.targetSimulatedSeconds, result);
    const notifications = suppressNotifications || result.notifications.length === 0
      ? []
      : result.notifications.map((notification) => ({
        id: randomUUID(),
        ...notification,
        createdAtSimulatedSeconds: batch.targetSimulatedSeconds,
        createdAtWallTimeMs: batch.targetWallTimeMs,
      }));
    if (captureArtifacts) {
      lastRoundArtifacts = {
        mode: suppressNotifications ? 'catch-up' : 'online',
        batchId: batch.id,
        targetSimulatedSeconds: batch.targetSimulatedSeconds,
        targetWallTimeMs: batch.targetWallTimeMs,
        actionIds: [...batch.actionIds],
        adds: structuredClone(result.adds ?? []),
        transfers: structuredClone(result.transfers ?? []),
        publishedParts: structuredClone(applied.publishedParts ?? {}),
        observedReads: canonicalizeRoundObservedReads(result.observedReads),
        notifications: structuredClone(notifications),
      };
    }
    return {
      ...applied,
      observedReads: result.observedReads ?? null,
      notifications,
    };
  }

  function emitStageRecord({
    mode,
    batch,
    preCommitExecuted,
    tStart,
    tPreCommitEnd,
    tSettleEnd,
    tCommitEnd,
    tLogEnd,
    tEnd,
    processCpuBefore,
    threadCpuBefore,
    runnerTrace,
  }) {
    const worker = runnerTrace?.worker ?? null;
    const toMs = (a, b) => Number(b - a) / 1e6;
    const batchPreCommitMs = toMs(tStart, tPreCommitEnd);
    const workerSpawnMs = runnerTrace?.workerSpawnMs ?? 0;
    const mainSendMs = runnerTrace ? toMs(runnerTrace.tPostStart, runnerTrace.tPostEnd) : 0;
    const workerReceiveMs = runnerTrace && worker ? toMs(runnerTrace.tPostEnd, worker.tWorkerRecv) : 0;
    const workerPrepMs = worker ? toMs(worker.tWorkerRecv, worker.tWorkerPrepEnd) : 0;
    const workerOrganExecMs = worker ? toMs(worker.tWorkerPrepEnd, worker.tWorkerExecEnd) : 0;
    const workerReturnMs = runnerTrace && worker ? toMs(worker.tWorkerExecEnd, runnerTrace.tMainRecv) : 0;
    const mainSettleMs = runnerTrace ? toMs(runnerTrace.tMainRecv, tSettleEnd) : 0;
    const finalCommitMs = toMs(tSettleEnd, tCommitEnd);
    const publishAndLogMs = toMs(tCommitEnd, tLogEnd);
    const notifySubscribersMs = toMs(tLogEnd, tEnd);
    const totalRoundMs = toMs(tStart, tEnd);
    const sumStages = batchPreCommitMs + mainSendMs + workerReceiveMs + workerPrepMs
      + workerOrganExecMs + workerReturnMs + mainSettleMs + finalCommitMs
      + publishAndLogMs + notifySubscribersMs;
    const unaccountedMs = totalRoundMs - (sumStages + workerSpawnMs);
    const procCpuDiff = processCpuBefore ? process.cpuUsage(processCpuBefore) : null;
    const mainThreadCpuDiff = threadCpuBefore && hasThreadCpuUsage ? process.threadCpuUsage(threadCpuBefore) : null;
    telemetry.onStage({
      mode,
      bodyId,
      workerGeneration: runnerTrace?.workerGeneration ?? null,
      workerThreadId: runnerTrace?.workerThreadId ?? worker?.threadId ?? null,
      batchId: batch.id,
      targetSimulatedSeconds: batch.targetSimulatedSeconds,
      targetWallTimeMs: batch.targetWallTimeMs,
      requestSeq: runnerTrace?.requestSeq ?? null,
      attempts: batch.attempts ?? 0,
      attemptNumber: (batch.attempts ?? 0) + 1,
      preCommitExecuted,
      workerSpawnMs,
      totalRoundMs,
      unaccountedMs,
      stagesMs: {
        batchPreCommitMs,
        mainSendMs,
        workerReceiveMs,
        workerPrepMs,
        workerOrganExecMs,
        workerReturnMs,
        mainSettleMs,
        finalCommitMs,
        publishAndLogMs,
        notifySubscribersMs,
      },
      cpuMs: {
        mainProcessCpuDeltaMs: procCpuDiff ? (procCpuDiff.user + procCpuDiff.system) / 1000 : null,
        mainThreadCpuDeltaMs: mainThreadCpuDiff ? (mainThreadCpuDiff.user + mainThreadCpuDiff.system) / 1000 : null,
        workerThreadCpuDeltaMs: worker?.workerThreadCpuDeltaMs ?? null,
        mainThreadCpuSupported: hasThreadCpuUsage,
        workerThreadCpuSupported: worker?.workerThreadCpuSupported ?? false,
      },
      workerEluDelta: worker?.workerEluDelta ?? null,
      messages: {
        inboundBytes: runnerTrace?.inboundBytes ?? null,
        outboundBytes: worker?.outboundBytes ?? null,
        labelMessageCount: runnerTrace?.labelMessageCount ?? null,
        labelBytes: runnerTrace?.labelBytes ?? null,
      },
      moduleTimings: worker?.moduleTimings ?? null,
      workerHeap: worker?.heap ?? null,
      workerGc: worker?.gc ?? null,
    });
  }

  function recordFatal(error, batchTargetSimulatedSeconds) {
    const atMs = now();
    const { module = null, operation = null, partId = null, field = null, target = null, reason = null } = error.fatal;
    fatalFailure = {
      module,
      operation,
      partId,
      field,
      target,
      reason,
      message: truncateError(error),
      atWallTimeMs: atMs,
      batchTargetSimulatedSeconds,
    };
    lastHeartbeat = { ...lastHeartbeat, lastErrorAtMs: atMs, lastError: truncateError(error) };
  }

  function applyBatch(current, result, batch) {
    const appliedAtWallTimeMs = now();
    let actions;
    let pendingActionIds;
    if (batch.actionIds.length === 0) {
      actions = current.actions;
      pendingActionIds = current.pendingActionIds;
    } else {
      actions = { ...current.actions };
      for (let i = 0; i < batch.actionIds.length; i += 1) {
        const id = batch.actionIds[i];
        setAction(actions, id, {
          ...actions[id],
          status: 'applied',
          batchId: batch.id,
          attempts: batch.attempts,
          lastError: null,
          appliedAtSimulatedSeconds: batch.targetSimulatedSeconds,
          appliedAtWallTimeMs,
        });
      }
      const appliedIds = new Set(batch.actionIds);
      pendingActionIds = current.pendingActionIds.filter((id) => !appliedIds.has(id));
    }
    if (pendingActionIds.length > 0 && actions[pendingActionIds[0]].effectiveAt <= batch.targetSimulatedSeconds) {
      const overdue = [];
      for (let i = 0; i < pendingActionIds.length; i += 1) {
        const id = pendingActionIds[i];
        if (actions[id].effectiveAt > batch.targetSimulatedSeconds) break;
        overdue.push(id);
      }
      console.warn(
        `Batch ${batch.targetSimulatedSeconds}s committed with due actions outside the batch: ${overdue.join(', ')}`,
      );
    }
    let notifications;
    if (result.notifications.length === 0 && current.notifications.length <= maxNotifications) {
      notifications = current.notifications;
    } else {
      notifications = [...current.notifications, ...result.notifications];
      if (notifications.length > maxNotifications) {
        notifications = notifications.slice(-maxNotifications);
      }
    }
    // 预算在同一次检查点提交中随批次消耗：只有成功提交的恢复轮才减一档，
    // 失败轮不消耗；减到零即恢复结束，下一轮重新成为普通在线轮。
    let wallTimeMs = Math.min(batch.targetWallTimeMs, appliedAtWallTimeMs);
    let recovery = current.recovery;
    let skipped = 0;
    if (recovery) {
      const remainingRounds = recovery.remainingRounds - 1;
      if (remainingRounds > 0) {
        recovery = { ...recovery, remainingRounds };
      } else {
        // 最后一档恢复轮提交时，把截止墙钟前剩余的离线整轮一次性跳过，
        // 保留不足一轮的余量并以真实墙钟为上限；截止之后流逝的在线时间
        // 仍由调度器按普通在线轮推进。
        const rawSkipped = Math.floor((recovery.cutoffWallTimeMs - wallTimeMs) / heartbeatIntervalMs);
        if (rawSkipped > 0) {
          const nextWallTimeMs = Math.min(wallTimeMs + rawSkipped * heartbeatIntervalMs, appliedAtWallTimeMs);
          skipped = Math.max(0, Math.floor((nextWallTimeMs - wallTimeMs) / heartbeatIntervalMs));
          wallTimeMs = nextWallTimeMs;
        }
        recovery = undefined;
      }
    }
    const next = {
      ...current,
      wallTimeMs,
      snapshot: result.snapshot,
      pendingActionIds,
      actions,
      activeBatch: null,
      notifications,
    };
    if (recovery) next.recovery = recovery;
    else delete next.recovery;
    const withDemand = stepDemandDecisions(next, batch, demandDecisions);
    return skipped > 0 ? remapPendingAfterWallSkip(withDemand, skipped) : withDemand;
  }

  function failBatch(current, error) {
    if (!current.activeBatch) return current;
    const attempts = current.activeBatch.attempts + 1;
    const lastError = truncateError(error);
    let actions;
    if (current.activeBatch.actionIds.length === 0) {
      actions = current.actions;
    } else {
      actions = { ...current.actions };
      for (let i = 0; i < current.activeBatch.actionIds.length; i += 1) {
        const id = current.activeBatch.actionIds[i];
        setAction(actions, id, { ...actions[id], attempts, lastError });
      }
    }
    return {
      ...current,
      actions,
      activeBatch: {
        ...current.activeBatch,
        attempts,
        lastError,
      },
    };
  }

  // 暂停/休眠重锚放弃本次恢复：recovery 与在途批次上的补算抑制一起清除，
  // 重锚后重试的在途批次回到普通在线轮语义。
  function abandonRecovery(current) {
    const { recovery: _abandoned, ...rest } = current;
    if (rest.activeBatch?.suppressNotifications) {
      const { suppressNotifications: _stale, ...batch } = rest.activeBatch;
      return { ...rest, activeBatch: batch };
    }
    return rest;
  }

  async function catchUp(current, nowMs, limit) {
    if (nowMs < current.wallTimeMs) return { checkpoint: { ...current, wallTimeMs: nowMs }, catchUpError: null };
    const elapsed = Math.floor((nowMs - current.wallTimeMs) / heartbeatIntervalMs);
    if (elapsed === 0) return { checkpoint: current, catchUpError: null };

    let next = current;
    try {
      if (!next.recovery) {
        // 预算按本次离线窗口一次性拨出：跳过最旧的轮次，把墙钟预置到
        // “剩余预算刚好跑完回到现在”的位置，并写入可序列化的 recovery。
        // 在途批次优先且始终算第一档（保留上限 0 语义）。
        const budget = Math.min(elapsed, limit);
        const totalRounds = next.activeBatch ? Math.max(1, budget) : budget;
        if (totalRounds > 0) {
          const skipped = elapsed - totalRounds;
          next = {
            ...next,
            wallTimeMs: next.wallTimeMs + skipped * heartbeatIntervalMs,
            recovery: { remainingRounds: totalRounds, cutoffWallTimeMs: nowMs },
          };
          next = remapPendingAfterWallSkip(next, skipped);
        } else {
          next = { ...next, wallTimeMs: next.wallTimeMs + elapsed * heartbeatIntervalMs };
          next = remapPendingAfterWallSkip(next, elapsed);
        }
      } else if (nowMs > next.recovery.cutoffWallTimeMs) {
        // 恢复已在进行（重启或上次失败留下的 recovery）：不重发预算、不重新
        // 预置墙钟，只把截止延展到本次启动——新增的停机整轮在最后一档恢复
        // 轮提交时按新截止跳过，不留给在线循环当作普通轮重放。
        next = { ...next, recovery: { ...next.recovery, cutoffWallTimeMs: nowMs } };
      }

      const tLoopStart = traceLifecycle ? process.hrtime.bigint() : 0n;
      let catchUpRoundsExecuted = 0;
      while (next.recovery) {
        // 无在途批次、无待触发动作且无需逐轮阶段采样时，将连续空轮分块交由 Worker 批执行，
        // 消除轮间 13KB+21KB 重复 IPC 往返；保留最后一轮走 applyBatch 以复用截止墙钟跳过语义。
        if (
          !traceStages
          && typeof runner.heartbeatBatch === 'function'
          && !next.activeBatch
          && !demandDecisions
          && next.recovery.remainingRounds >= 3
        ) {
          const untilFinalRound = next.recovery.remainingRounds - 1;
          const untilPending = next.pendingActionIds.length === 0
            ? untilFinalRound
            : Math.max(
              0,
              Math.ceil((next.actions[next.pendingActionIds[0]].effectiveAt - next.snapshot.simulatedSeconds) / heartbeatSeconds) - 1,
            );
          const untilNow = Math.max(0, Math.floor((now() - next.wallTimeMs) / heartbeatIntervalMs));
          const batchRounds = Math.min(untilFinalRound, untilPending, untilNow, 60);
          if (batchRounds >= 2) {
            let batchRes;
            try {
              batchRes = await runner.heartbeatBatch({
                snapshot: next.snapshot,
                publishedParts,
                dt: heartbeatSeconds,
                heartbeatIntervalMs,
                wallTimeMs: next.wallTimeMs,
                rounds: batchRounds,
                boundSessionId: next.boundSessionId ?? null,
                observedAckEpoch: observedCommitEpoch,
                fullObservedReads: captureArtifacts,
                captureArtifacts,
              });
            } catch (error) {
              // Worker 超时或异常退出导致整批未返回时，为当前轮挂上 activeBatch 以复用 failBatch 重试语义。
              next = { ...next, activeBatch: { ...makeBatch(next), suppressNotifications: true } };
              throw error;
            }
            if (batchRes.completedRounds > 0) {
              const notifications = next.notifications.length > maxNotifications
                ? next.notifications.slice(-maxNotifications)
                : next.notifications;
              next = store.prune({
                ...next,
                wallTimeMs: Math.min(batchRes.wallTimeMs, now()),
                snapshot: batchRes.snapshot,
                activeBatch: null,
                notifications,
                recovery: {
                  ...next.recovery,
                  remainingRounds: next.recovery.remainingRounds - batchRes.completedRounds,
                },
              });
              publishedParts = batchRes.publishedParts;
              recordObservedReads(batchRes.observedReads, batchRes.snapshot.simulatedSeconds, batchRes.completedRounds);
              catchUpRoundsExecuted += batchRes.completedRounds;
              if (captureArtifacts && Array.isArray(batchRes.roundArtifacts)) {
                for (let i = 0; i < batchRes.roundArtifacts.length; i += 1) {
                  const art = batchRes.roundArtifacts[i];
                  telemetry.onRoundArtifacts({
                    mode: 'catch-up',
                    batchId: art.targetSimulatedSeconds,
                    targetSimulatedSeconds: art.targetSimulatedSeconds,
                    targetWallTimeMs: art.targetWallTimeMs,
                    actionIds: [],
                    adds: structuredClone(art.adds ?? []),
                    transfers: structuredClone(art.transfers ?? []),
                    publishedParts: structuredClone(art.publishedParts ?? {}),
                    observedReads: canonicalizeRoundObservedReads(art.observedReads),
                    notifications: [],
                  });
                }
              }
            }
            if (batchRes.failedAt) {
              const failedBatch = {
                id: batchRes.failedAt.targetSimulatedSeconds,
                targetSimulatedSeconds: batchRes.failedAt.targetSimulatedSeconds,
                targetWallTimeMs: batchRes.failedAt.targetWallTimeMs,
                actionIds: [],
                attempts: 0,
                lastError: null,
                startedAtWallTimeMs: now(),
                suppressNotifications: true,
              };
              next = { ...next, activeBatch: failedBatch };
              if (batchRes.failedAt.fatal) {
                throw new FatalOperationError(batchRes.failedAt.fatal);
              }
              throw new Error(batchRes.failedAt.message);
            }
            continue;
          }
        }
        const tStart = traceStages ? process.hrtime.bigint() : 0n;
        const procCpuBefore = traceStages ? process.cpuUsage() : null;
        const threadCpuBefore = traceStages && hasThreadCpuUsage ? process.threadCpuUsage() : null;
        lastRunnerTrace = null;
        lastRoundArtifacts = null;
        let batch;
        if (next.activeBatch) {
          // 在途批次优先：统一剥掉 cues、标记补算抑制，并把预定墙钟重锚到
          // 预置网格的下一轮，避免 applyBatch 的 min() 把墙钟退回跳过之前。
          const { sexualCue, ...inFlight } = next.activeBatch;
          batch = {
            ...inFlight,
            targetWallTimeMs: next.wallTimeMs + heartbeatIntervalMs,
            suppressNotifications: true,
          };
          next = {
            ...next,
            activeBatch: batch,
            ...(sexualCue ? { pendingSexualCue: true } : {}),
          };
        } else {
          batch = { ...makeBatch(next), suppressNotifications: true };
          next = { ...next, activeBatch: batch };
        }
        const tPreCommitEnd = traceStages ? process.hrtime.bigint() : 0n;
        const result = await runHeartbeat(next, batch);
        next = store.prune(applyBatch(next, result, batch));
        const tSettleEnd = traceStages ? process.hrtime.bigint() : 0n;
        publishedParts = result.publishedParts;
        recordObservedReads(result.observedReads, batch.targetSimulatedSeconds);
        const tLogEnd = traceStages ? process.hrtime.bigint() : 0n;
        catchUpRoundsExecuted += 1;
        if (captureArtifacts && lastRoundArtifacts) {
          telemetry.onRoundArtifacts(lastRoundArtifacts);
          lastRoundArtifacts = null;
        }
        if (traceStages) {
          emitStageRecord({
            mode: 'catch-up',
            batch,
            preCommitExecuted: false,
            tStart,
            tPreCommitEnd,
            tSettleEnd,
            tCommitEnd: tSettleEnd,
            tLogEnd,
            tEnd: tLogEnd,
            processCpuBefore: procCpuBefore,
            threadCpuBefore,
            runnerTrace: lastRunnerTrace,
          });
        }
      }
      if (traceLifecycle) {
        telemetry.onCatchUpLifecycle({
          phase: 'catchUpInMemoryLoop',
          rounds: catchUpRoundsExecuted,
          durationMs: Number(process.hrtime.bigint() - tLoopStart) / 1e6,
        });
      }

      return { checkpoint: next, catchUpError: null };
    } catch (error) {
      if (error?.fatal) {
        recordFatal(error, next.activeBatch?.targetSimulatedSeconds ?? null);
        return { checkpoint: { ...next, activeBatch: null }, catchUpError: truncateError(error) };
      }
      // 失败不消耗预算：预置墙钟、剩余档位和失败批次一起留在同一份检查点里，
      // 在线重试或重启都从这里继续。
      return { checkpoint: failBatch(next, error), catchUpError: truncateError(error) };
    }
  }

  async function restore(saved, modules, initializers) {
    const startedAtMs = now();
    registry = createFieldRegistry(modules);
    publishedParts = {};
    resetObservedReads();
    let current = scopeDemandDecisions(saved ?? emptyCheckpoint(startedAtMs), demandDecisions);
    if (current.demandDecisions && startedAtMs - current.wallTimeMs >= heartbeatIntervalMs) {
      current = stepDemandDecisions(current, { actionIds: [], suppressNotifications: true }, demandDecisions);
    }
    const { active } = current;
    const resumedFromPause = active && saved?.startup?.active === false;
    if (!active) {
      const { catchUpError: _ignored, ...cleanCurrent } = current;
      return {
        ...cleanCurrent,
        startup: startupRecord({
          startedAtMs,
          saved,
          active: false,
          resumedFromPause: false,
          caughtUpSeconds: 0,
          catchUpError: null,
        }),
      };
    }

    const { catchUpError: _ignored, ...reconciled } = actions.reconcile(current);
    const mountedIds = new Set(modules.map(({ id }) => id));
    const savedActive = reconciled.snapshot.parts;
    const savedRetired = isRecord(reconciled.retiredParts) ? reconciled.retiredParts : {};

    const nextRetiredMap = new Map();
    for (const [id, part] of Object.entries(savedRetired)) {
      if (id && !DISALLOWED_PART_KEYS.has(id) && !mountedIds.has(id)) nextRetiredMap.set(id, part);
    }
    for (const [id, part] of Object.entries(savedActive)) {
      if (id && !DISALLOWED_PART_KEYS.has(id) && !mountedIds.has(id)) nextRetiredMap.set(id, part);
    }
    const nextRetired = fromOwnEntries(nextRetiredMap.entries());

    const initialParts = Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState]));
    const loadedParts = fromOwnEntries(modules.map(({ id, initialState }) => {
      const existingPart = Object.hasOwn(savedActive, id)
        ? savedActive[id]
        : (Object.hasOwn(savedRetired, id) ? savedRetired[id] : undefined);
      return [id, withDefaults(initialState, existingPart, `Body part ${id}`)];
    }));
    let climateTemperatureMigration = null;
    if (saved !== null) {
      const savedClimate = (
        Object.hasOwn(savedActive, 'climate')
          ? savedActive.climate
          : (Object.hasOwn(savedRetired, 'climate') ? savedRetired.climate : undefined)
      ) ?? {};
      const savedClothing = (
        Object.hasOwn(savedActive, 'clothing')
          ? savedActive.clothing
          : (Object.hasOwn(savedRetired, 'clothing') ? savedRetired.clothing : undefined)
      ) ?? {};
      if (Object.hasOwn(initialParts.climate ?? {}, 'airTemperatureC') && !Object.hasOwn(savedClimate, 'airTemperatureC')) {
        const { airTemperatureC, conflict } = legacyAirTemperature(reconciled.parameters);
        loadedParts.climate.airTemperatureC = airTemperatureC;
        climateTemperatureMigration = conflict;
      }
      if (registry.get('climate')?.has('relativeHumidityPct') && !Object.hasOwn(savedClimate, 'relativeHumidityPct')) {
        loadedParts.climate.relativeHumidityPct = defaultClimate.relativeHumidityPct;
      }
      if (registry.get('clothing')?.has('wornLayerIds') && !Object.hasOwn(savedClothing, 'wornLayerIds')) {
        loadedParts.clothing.wornLayerIds = [];
      }
    }
    const thermo = loadedParts.thermoregulation;
    if (Object.hasOwn(initialParts.thermoregulation ?? {}, 'effectiveSetpointC')) {
      thermo.feverSetpointOffsetC = 0;
      thermo.effectiveSetpointC = Number.isFinite(thermo.setpointC)
        ? thermo.setpointC : initialParts.thermoregulation.setpointC;
    }
    const highestPendingEffectiveAt = reconciled.pendingActionIds.length
      ? Math.max(...reconciled.pendingActionIds.map((id) => reconciled.actions[id].effectiveAt))
      : 0;
    const { retiredParts: _oldRetired, ...reconciledBase } = reconciled;
    const seeded = {
      ...reconciledBase,
      notifications: reconciled.notifications ?? [],
      lastEffectiveAt: Math.max(reconciled.lastEffectiveAt ?? 0, highestPendingEffectiveAt, 0),
      ...(Object.keys(nextRetired).length > 0 ? { retiredParts: nextRetired } : {}),
      snapshot: {
        ...reconciled.snapshot,
        parts: loadedParts,
      },
    };

    const dormantOnBoot = isDormant(seeded);
    const tRestoreBeforeCatchUp = traceLifecycle ? process.hrtime.bigint() : 0n;
    const { checkpoint: restored, catchUpError } = (resumedFromPause || dormantOnBoot)
      ? {
        checkpoint: remapPendingAfterWallSkip(
          abandonRecovery({
            ...seeded,
            wallTimeMs: startedAtMs,
            activeBatch: seeded.activeBatch
              ? { ...seeded.activeBatch, targetWallTimeMs: startedAtMs + heartbeatIntervalMs }
              : null,
          }),
          Math.max(0, Math.floor((startedAtMs - seeded.wallTimeMs) / heartbeatIntervalMs)),
        ),
        catchUpError: null,
      }
      : await catchUp(seeded, startedAtMs, catchUpMinutes);
    const tAfterCatchUp = traceLifecycle ? process.hrtime.bigint() : 0n;

    const startup = startupRecord({
      startedAtMs,
      saved,
      active: true,
      resumedFromPause,
      caughtUpSeconds: restored.snapshot.simulatedSeconds - seeded.snapshot.simulatedSeconds,
      catchUpError,
    });

    let snapshot = restored.snapshot;
    if (!catchUpError && !restored.activeBatch) {
      snapshot = await applyStartupScripts(runner, initializers, snapshot, initialParts, modules, startup);
    }
    if (traceLifecycle) {
      telemetry.onCatchUpLifecycle({
        phase: 'applyStartupScripts',
        durationMs: Number(process.hrtime.bigint() - tAfterCatchUp) / 1e6,
        totalCatchUpCallMs: Number(tAfterCatchUp - tRestoreBeforeCatchUp) / 1e6,
      });
    }
    return {
      ...restored,
      snapshot,
      startup: climateTemperatureMigration ? { ...startup, climateTemperatureMigration } : startup,
    };
  }

  function health(port) {
    const checkpoint = store.current;
    const degraded = lastHeartbeat.consecutiveFailures > 0
      || (checkpoint.activeBatch?.attempts ?? 0) > 0;
    const status = fatalFailure ? 'fatal' : degraded ? 'degraded' : 'ok';
    const assembly = getAssemblyInfo();
    return {
      ok: status === 'ok',
      status,
      bodyId,
      host: host ? { ...host } : null,
      checkpointVersion: checkpoint.schemaVersion ?? 2,
      assemblyKind: assembly?.sourceKind ?? 'manifest',
      manifestName: assembly?.manifestName ?? null,
      active: checkpoint.active,
      dormant: isDormant(checkpoint),
      boundSessionId: checkpoint.boundSessionId ?? null,
      partCount: Object.keys(checkpoint.snapshot?.parts ?? {}).length,
      moduleIds: [...getModuleIds()],
      nsfw: Boolean(getNsfw(checkpoint)),
      nsfwSexual: Boolean(getNsfwSexual(checkpoint)),
      nsfwLactation: Boolean(getNsfwLactation(checkpoint)),
      port,
      simulatedSeconds: checkpoint.snapshot.simulatedSeconds,
      wallTimeMs: checkpoint.wallTimeMs,
      pendingActions: checkpoint.pendingActionIds.length,
      notifications: checkpoint.notifications.length,
      fatal: fatalFailure,
      heartbeat: {
        lastSuccessAtMs: lastHeartbeat.lastSuccessAtMs,
        lastErrorAtMs: lastHeartbeat.lastErrorAtMs,
        lastError: lastHeartbeat.lastError,
        consecutiveFailures: lastHeartbeat.consecutiveFailures,
        inFlight: checkpoint.activeBatch !== null,
      },
      history: logs?.getErrors() ?? null,
      batch: checkpoint.activeBatch
        ? {
          targetSimulatedSeconds: checkpoint.activeBatch.targetSimulatedSeconds,
          attempts: checkpoint.activeBatch.attempts,
        }
        : null,
    };
  }

  async function heartbeatOnce({ force = false } = {}) {
    if (isStopping() || !store.current) return { ran: false, failed: false };
    if (!store.current.active) return { ran: false, failed: false, paused: true };
    if (isDormant(store.current)) return { ran: false, failed: false, dormant: true };
    if (fatalFailure) return { ran: false, failed: true, fatal: true };
    let warning;
    let failed = false;
    let committed;
    const tStart = traceStages ? process.hrtime.bigint() : 0n;
    const procCpuBefore = traceStages ? process.cpuUsage() : null;
    const threadCpuBefore = traceStages && hasThreadCpuUsage ? process.threadCpuUsage() : null;
    let tPreCommitEnd = 0n;
    let tSettleEnd = 0n;
    let tCommitEnd = 0n;
    let tLogEnd = 0n;
    let activeBatchRef = null;
    let preCommitExecuted = false;
    lastRunnerTrace = null;
    lastRoundArtifacts = null;
    try {
      const nowMs = now();
      if (nowMs < store.current.wallTimeMs) {
        store.commit({ ...store.current, wallTimeMs: nowMs });
        if (!force) return { ran: false, failed: false };
      }
      if (!force && nowMs < store.current.wallTimeMs + heartbeatIntervalMs) {
        return { ran: false, failed: false };
      }

      let batch = store.current.activeBatch;
      if (!batch) {
        batch = makeBatch(store.current);
        const current = { ...store.current };
        if (current.recovery) {
          // 在线续跑恢复轮：同样的补算语义——抑制通知、不结算 cues（留到恢复
          // 结束后首个在线轮），预算在批次提交时由 applyBatch 统一消耗。
          batch.suppressNotifications = true;
        } else if (current.pendingSexualCue) {
          batch.sexualCue = true;
          delete current.pendingSexualCue;
        }
        store.commit({ ...current, activeBatch: batch });
        preCommitExecuted = true;
      }
      activeBatchRef = batch;
      if (traceStages) tPreCommitEnd = process.hrtime.bigint();
      warning = setTimeout(
        () => console.warn(`Heartbeat ${batch.targetSimulatedSeconds}s is still running after ${heartbeatIntervalMs}ms`),
        heartbeatIntervalMs,
      );

      const result = await runHeartbeat(store.current, batch);
      if (isStopping()) return { ran: true, failed: false };
      const settledCheckpoint = applyBatch(store.current, result, batch);
      if (traceStages) tSettleEnd = process.hrtime.bigint();
      store.commit(settledCheckpoint);
      if (traceStages) tCommitEnd = process.hrtime.bigint();
      publishedParts = result.publishedParts;
      recordObservedReads(result.observedReads, batch.targetSimulatedSeconds);
      lastHeartbeat = {
        lastSuccessAtMs: now(),
        lastErrorAtMs: lastHeartbeat.lastErrorAtMs,
        lastError: null,
        consecutiveFailures: 0,
      };
      committed = { actionIds: batch.actionIds, notifications: result.notifications, targetSimulatedSeconds: batch.targetSimulatedSeconds };
    } catch (error) {
      failed = true;
      if (!isStopping()) {
        console.error('Heartbeat failed', error);
        if (error?.fatal) {
          recordFatal(error, store.current.activeBatch?.targetSimulatedSeconds ?? null);
          try {
            if (store.current.activeBatch || store.current.demandDecisions) {
              store.commit(clearDemandDecisions({ ...store.current, activeBatch: null }));
            }
          } catch (commitError) {
            console.error('Failed to persist the state after a fatal operation', commitError);
          }
        } else {
          if (store.current.activeBatch) {
            try {
              store.commit(failBatch(store.current, error));
            } catch (commitError) {
              console.error('Failed to persist the failed batch', commitError);
            }
          }
          lastHeartbeat = {
            ...lastHeartbeat,
            lastErrorAtMs: now(),
            lastError: truncateError(error),
            consecutiveFailures: lastHeartbeat.consecutiveFailures + 1,
          };
        }
      }
    } finally {
      clearTimeout(warning);
    }
    if (committed) {
      logs?.recordStateCommit(store.current, { reason: 'heartbeat', actionIds: committed.actionIds });
      logs?.recordNotificationsQueued(committed.notifications);
      if (traceStages) tLogEnd = process.hrtime.bigint();
      // 订阅发布只挂在线心跳的提交点：恢复轮在启动时整体一次落盘，不逐轮发布。
      if (onBatchCommitted) {
        onBatchCommitted({
          actionIds: committed.actionIds,
          notifications: committed.notifications,
          simulatedSeconds: store.current.snapshot.simulatedSeconds,
          wallTimeMs: store.current.wallTimeMs,
          targetSimulatedSeconds: committed.targetSimulatedSeconds,
        });
      }
      if (captureArtifacts && lastRoundArtifacts) {
        telemetry.onRoundArtifacts(lastRoundArtifacts);
        lastRoundArtifacts = null;
      }
      if (traceStages && activeBatchRef) {
        emitStageRecord({
          mode: 'online',
          batch: activeBatchRef,
          preCommitExecuted,
          tStart,
          tPreCommitEnd,
          tSettleEnd,
          tCommitEnd,
          tLogEnd,
          tEnd: process.hrtime.bigint(),
          processCpuBefore: procCpuBefore,
          threadCpuBefore,
          runnerTrace: lastRunnerTrace,
        });
      }
    }
    return { ran: true, failed };
  }

  function tick() {
    if (heartbeatWork) return heartbeatWork;
    heartbeatWork = heartbeatOnce({ force: true }).finally(() => {
      heartbeatWork = null;
    });
    return heartbeatWork;
  }

  function scheduleHeartbeat(delay) {
    if (!autoHeartbeat || timer !== null || isStopping() || fatalFailure || writeFrozenNow()) return;
    const wait = delay ?? Math.max(0, store.current.wallTimeMs + heartbeatIntervalMs - now());
    timer = setTimeout(() => {
      timer = null;
      if (writeFrozenNow()) return;
      if (heartbeatWork) {
        scheduleHeartbeat(heartbeatIntervalMs);
        return;
      }
      heartbeatWork = heartbeatOnce()
        .then((outcome) => {
          scheduleHeartbeat(outcome.failed ? heartbeatIntervalMs : undefined);
          return outcome;
        })
        .finally(() => {
          heartbeatWork = null;
        });
    }, wait);
  }

  function pauseAutoHeartbeat() {
    autoHeartbeat = false;
    clearTimeout(timer);
    timer = null;
    return heartbeatWork ?? null;
  }

  function resumeAutoHeartbeat() {
    if (writeFrozenNow()) {
      pauseAutoHeartbeat();
      return;
    }
    if (!autoTick || !store.current.active || isDormant() || isStopping() || fatalFailure) {
      stop();
      return;
    }
    autoHeartbeat = true;
    scheduleHeartbeat();
  }

  function start() {
    const checkpoint = store.current;
    if (!checkpoint.active || isDormant(checkpoint) || fatalFailure) return;
    const lastError = checkpoint.startup.catchUpError;
    lastHeartbeat = {
      lastSuccessAtMs: lastError ? null : now(),
      lastErrorAtMs: lastError ? now() : null,
      lastError,
      consecutiveFailures: lastError ? 1 : 0,
    };
    resumeAutoHeartbeat();
  }

  function stop() {
    autoHeartbeat = false;
    clearTimeout(timer);
    timer = null;
    return heartbeatWork;
  }

  async function bind(sessionId) {
    const pendingWork = stop();
    if (pendingWork) await pendingWork.catch(() => undefined);
    if (isStopping()) throw new Error('Body Gateway is stopping');
    const current = store.current;
    if (!current) throw new Error('Body Gateway is not ready');
    const wasDormant = isDormant(current);
    if (current.boundSessionId === sessionId) {
      start();
      return current;
    }
    if (current.boundSessionId) {
      start();
      const error = new Error('Body Gateway is already bound to another session');
      error.statusCode = 409;
      throw error;
    }
    const nowMs = now();
    const skipped = wasDormant && current.active
      ? Math.max(0, Math.floor((nowMs - current.wallTimeMs) / heartbeatIntervalMs))
      : 0;
    let next = {
      ...current,
      boundSessionId: sessionId,
      ...(wasDormant && current.active
        ? {
          wallTimeMs: nowMs,
          activeBatch: current.activeBatch
            ? { ...current.activeBatch, targetWallTimeMs: nowMs + heartbeatIntervalMs }
            : null,
        }
        : {}),
    };
    if (wasDormant && current.active) {
      next = abandonRecovery(next);
      next = remapPendingAfterWallSkip(next, skipped);
    }
    try {
      store.commit(next);
      return next;
    } finally {
      start();
    }
  }

  function clearBoundSessionArtifacts(current, boundSessionId) {
    const remainingNotifications = Array.isArray(current.notifications)
      ? current.notifications.filter((notification) => notification?.sessionId !== boundSessionId)
      : [];
    const next = {
      ...current,
      notifications: remainingNotifications,
    };
    delete next.pendingSexualCue;
    delete next.demandDecisions;
    if (next.activeBatch?.sexualCue) {
      const { sexualCue: _discardedCue, ...batch } = next.activeBatch;
      next.activeBatch = batch;
    }
    return next;
  }

  async function handover(sessionId, { expectedSessionId = null } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new TypeError('sessionId must be a nonempty string');
    }
    const normalized = sessionId.trim();
    const expected = normalizeExpectedSessionId(expectedSessionId);
    const initial = store.current;
    if (!initial) throw new Error('Body Gateway is not ready');
    if (initial.boundSessionId === normalized) {
      start();
      return initial;
    }
    if (!initial.boundSessionId) {
      return bind(normalized);
    }
    if (expected !== null && initial.boundSessionId !== expected) {
      const error = new Error('Body Gateway is bound to a different session');
      error.statusCode = 409;
      throw error;
    }

    const pendingWork = stop();
    if (pendingWork) await pendingWork.catch(() => undefined);
    if (isStopping()) throw new Error('Body Gateway is stopping');
    const current = store.current;
    if (!current) throw new Error('Body Gateway is not ready');
    if (current.boundSessionId === normalized) {
      start();
      return current;
    }
    if (expected !== null && current.boundSessionId !== expected) {
      start();
      const error = new Error('Body Gateway is bound to a different session');
      error.statusCode = 409;
      throw error;
    }
    if (!current.boundSessionId) {
      return bind(normalized);
    }
    try {
      const next = {
        ...clearBoundSessionArtifacts(current, current.boundSessionId),
        boundSessionId: normalized,
      };
      store.commit(next);
      return next;
    } finally {
      start();
    }
  }

  async function unbind(expectedSessionId = null) {
    const expected = normalizeExpectedSessionId(expectedSessionId);
    if (!store.current) throw new Error('Body Gateway is not ready');
    if (!store.current.boundSessionId) return store.current;

    const pendingWork = stop();
    if (pendingWork) await pendingWork.catch(() => undefined);
    if (isStopping()) throw new Error('Body Gateway is stopping');
    const current = store.current;
    try {
      if (!current.boundSessionId) return current;
      if (expected !== null && current.boundSessionId !== expected) {
        const error = new Error('Body Gateway is bound to a different session');
        error.statusCode = 409;
        throw error;
      }
      const next = {
        ...clearBoundSessionArtifacts(current, current.boundSessionId),
        boundSessionId: null,
      };
      store.commit(next);
      return next;
    } finally {
      resumeAutoHeartbeat();
    }
  }

  return {
    restore,
    health,
    start,
    stop,
    pauseAutoHeartbeat,
    resumeAutoHeartbeat,
    tick,
    bind,
    handover,
    unbind,
    isDormant,
    isFatal: () => fatalFailure !== null,
    getObservedReads,
    getObservedMeta,
  };
}
