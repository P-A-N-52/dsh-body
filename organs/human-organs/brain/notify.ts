/*
 * 部位 `brainNotify`：大脑三档无数字感觉通知策略（普通 / 重要 / 紧急）。
 *
 * 策略与状态边界（均标 `policy`，不是人体测量）：
 * - 三级通知：
 *   1. **普通 (`normal`, `mode: 'context'`)**：清醒时 `[65, 85)` mm 静默注入；睡眠中隐藏不发，
 *      存入会话 `sleepBacklog`。
 *   2. **重要 (`important`, `mode: 'wake'`)**：清醒时 `>= 85 mm` 触发唤醒；**睡眠时抬高门槛**
 *      （浅睡/REM 默认 `92 mm`、深睡默认 `95 mm`），低于睡眠门槛者同样存入 `sleepBacklog`，
 *      跨过门槛则触发常规唤醒脱离睡眠（不触发剧烈交感惊跳）。
 *   3. **紧急 (`emergency`, `mode: 'wake'`)**：高危危机（严重缺氧 >= 90、高热/失温/低血糖 >= 85、
 *      休克 SBP < 78、漏尿边沿、扩展 `urgent: true`），无视睡眠门槛直接惊醒并触发交感活跃；
 *      **紧急压过普通与重要两级**，触发紧急的当条通知暂不显示普通与重要信号。
 * - 睡眠堆积与醒来集中发：
 *   - 睡眠中达标但未触发惊醒的普通/未过门槛重要感受累计进 `sleepBacklog`（含醒来仍明显与
 *     睡着中途曾出现并已平复的小插曲）；
 *   - 脱离睡眠瞬间（自然醒 / `wake_up` / 重要唤醒 / 动作或说话唤醒），强制发一条 `mode: 'wake'`
 *     通知明确告知已脱离睡眠并汇总注入 `sleepBacklog`；若为紧急惊醒，优先只发紧急警报，
 *     被压住的 `sleepBacklog` 顺延至随后非紧急轮次补发。
 * - 严格无数字输出与滞回指数退避（普通 20→240 min、紧急/重要 5→60 min）。
 * - 实现按职责拆分到 `notify-text.ts`（无数字文案/格式化）与 `notify-policy.ts`（阈值/退避/堆积策略）。
 */
import {
  finiteOr,
  getNsfwLactationSetting,
  getNsfwSexualSetting,
} from '../../../lib/parameters.js';
import {
  evaluateSleepTransition,
  evaluateSleepWakeSignals,
  resolveSleepImportantThresholdMm,
  type SleepStage,
  type WakeEvent,
} from './wake-evaluation.ts';
import {
  BLOCKED_ORGASM_CLAUSES,
  CORE_ORDER,
  EXPANDED_KEYS,
  FALLBACK_SENSATION_TEXTS,
  MAX_WAKE_SUMMARY_TEXT_LENGTH,
  SIGNAL_PRIORITY,
  formatBoundedText,
  formatNotificationText,
  formatWakeSummaryText,
  type CoreKind,
  type ExpandedKey,
} from './notify-text.ts';
import {
  EMERGENCY_WATERMARK,
  MAX_SESSION_ID_LENGTH,
  applyActionRelief,
  applyCandidateWatermark,
  baseIntervalMin,
  buildCandidates,
  collectActionTypes,
  finiteOrNull,
  highestObservedLevel,
  isSafeKey,
  latestSessionId,
  maxBackoffStep,
  maxIntervalMin,
  maxTrackedSessions,
  nonNegativeOrZero,
  normalizeSession,
  observeCoreSignals,
  observeExpandedSignals,
  observeExtensibleSensations,
  pruneSessions,
  pruneSleepBacklog,
  reconcileWatermark,
  requiredIntervalSec,
  resetNormalBackoff,
  resetUrgentBackoff,
  urgentBaseIntervalMin,
  urgentMaxIntervalMin,
  wakeAtLevel,
  waterLevelOrZero,
  type BrainNotifyState,
  type ExtensibleWatermark,
  type IO,
  type Level,
  type Levels,
  type SessionState,
  type SleepBacklogEntry,
  type WaterLevel,
} from './notify-policy.ts';

export const id = 'brainNotify';
export const actionTypes: string[] = [];

export const initialState: BrainNotifyState = {
  lastSessionId: null,
  sessions: {},
};

export const fields = {
  lastSessionId: { unit: '1', mode: 'absolute' },
  sessions: { unit: '1', mode: 'absolute' },
};

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const now = finiteOr(io.simulatedSeconds, 0);
  const sessionId = latestSessionId(io.actions, io.boundSessionId, prev?.lastSessionId);

  if (sessionId === null) {
    io.write({
      lastSessionId: prev?.lastSessionId ?? null,
      sessions: prev?.sessions ?? {},
    });
    return;
  }

  const sessions: Record<string, SessionState> = {};
  for (const [key, raw] of Object.entries(prev?.sessions ?? {})) {
    if (!isSafeKey(key)) continue;
    sessions[key] = normalizeSession(raw, now);
  }

  const session = sessions[sessionId] ?? normalizeSession(undefined, now);
  session.lastSeenAt = now;

  const prevLevels: Levels = { ...session.levels };
  const prevSensations: Record<string, WaterLevel> = { ...session.sensations };
  const prevInvoluntaryVoidedMl = session.lastInvoluntaryVoidedMl;

  const actionTypesInRound = collectActionTypes(io.actions);
  const bladder = io.read('bladder');
  const voidedMl = nonNegativeOrZero(bladder?.voidedMl);
  const involuntaryVoidedMl = nonNegativeOrZero(bladder?.involuntaryVoidedMl);
  const defecatedG = nonNegativeOrZero(io.read('colon')?.defecatedG);
  const mammary = io.read('mammaryGlands');
  const ejectedMilkMl = nonNegativeOrZero(mammary?.ejectedMilkMl);
  const mammaryLactating = mammary?.lactating === true;

  const sleep = io.read('sleep');
  const prevSleeping = sleep?.sleeping === true;
  const sleepStage: SleepStage = !prevSleeping
    ? 'awake'
    : sleep?.sleepStage === 'light' || sleep?.sleepStage === 'deep' || sleep?.sleepStage === 'rem'
      ? sleep.sleepStage
      : 'light';

  const evalIo = {
    read: (partId: string) => io.read(partId as never) as Readonly<Record<string, unknown>> | undefined,
    actions: io.actions,
  };
  const nsfwSexualEnabled = getNsfwSexualSetting() !== false;
  const nsfwLactationEnabled = getNsfwLactationSetting() !== false;
  const evalResult = evaluateSleepWakeSignals(evalIo, {
    sleepStage,
    nsfwSexualEnabled,
    nsfwLactationEnabled,
  });
  let wakeReason: Exclude<WakeEvent, 'none'> | null = null;
  if (prevSleeping) {
    const pineal = io.read('pineal');
    const transition = evaluateSleepTransition(evalIo, {
      prevSleeping,
      sleepStage,
      sleepPressureMm: sleep?.sleepPressureMm,
      sleepDurationMin: sleep?.sleepDurationMin,
      pinealMelatoninRelative: pineal?.melatoninRelative,
      hasPineal: pineal !== undefined,
      dtMin: Math.max(0, finiteOr(io.dt, 60) / 60),
      nsfwSexualEnabled,
      nsfwLactationEnabled,
      signals: evalResult,
    });
    wakeReason = transition.sleeping || transition.wakeEvent === 'none'
      ? null
      : transition.wakeEvent;
  } else if (session.wasSleeping === true) {
    const rawWakeEvent = sleep?.wakeEvent;
    wakeReason = rawWakeEvent === 'startle'
      || rawWakeEvent === 'important'
      || rawWakeEvent === 'speech'
      || rawWakeEvent === 'action'
      || rawWakeEvent === 'natural'
      ? rawWakeEvent
      : 'natural';
  }

  const stillSleeping = prevSleeping && wakeReason === null;
  const suppressUrinary = voidedMl > 0 || involuntaryVoidedMl > 0 || actionTypesInRound.has('urinate');
  const suppressBowel = defecatedG > 0 || actionTypesInRound.has('defecate');
  const suppressSleepiness = stillSleeping || prevSleeping || actionTypesInRound.has('sleep');
  const suppressMammary = ejectedMilkMl > 0
    || (mammaryLactating && (actionTypesInRound.has('express_milk') || actionTypesInRound.has('breastfeed')));

  const observedCore = observeCoreSignals(io, suppressUrinary);
  const observedExpanded = observeExpandedSignals(io, {
    nsfwSexualEnabled,
    nsfwLactationEnabled,
    suppressBowel,
    suppressSleepiness,
    suppressMammary,
  });
  const observedExtensible = observeExtensibleSensations(io, nsfwSexualEnabled || nsfwLactationEnabled);

  let normalRelieved = false;
  let urgentRelieved = false;

  for (const kind of CORE_ORDER) {
    const res = reconcileWatermark(session.levels[kind], observedCore[kind].level);
    session.levels[kind] = res.next;
    if (res.normalRelieved) normalRelieved = true;
    if (res.urgentRelieved) urgentRelieved = true;
  }

  const nextExpanded: Record<string, WaterLevel> = {};
  for (const key of EXPANDED_KEYS) {
    const prevWater = waterLevelOrZero(session.sensations[key]);
    const obs = observedExpanded[key];
    const res = reconcileWatermark(prevWater, obs.level);
    if (res.next > 0) nextExpanded[key] = res.next;
    if (res.normalRelieved) normalRelieved = true;
    if (res.urgentRelieved) urgentRelieved = true;
  }
  session.sensations = nextExpanded;

  const nextSensationLevels: Record<string, ExtensibleWatermark> = {};
  for (const entry of observedExtensible) {
    const prevWater = session.sensationLevels?.[entry.key] ?? 0;
    if (prevWater === EMERGENCY_WATERMARK && entry.urgent) {
      nextSensationLevels[entry.key] = EMERGENCY_WATERMARK;
      continue;
    }
    const res = reconcileWatermark(prevWater === EMERGENCY_WATERMARK ? 3 : prevWater, entry.level);
    if (res.next > 0) nextSensationLevels[entry.key] = res.next;
    if (res.normalRelieved) normalRelieved = true;
    if (res.urgentRelieved || prevWater === EMERGENCY_WATERMARK) urgentRelieved = true;
  }

  if (involuntaryVoidedMl <= 0) {
    session.lastInvoluntaryVoidedMl = 0;
  }

  if (normalRelieved) resetNormalBackoff(session);
  if (urgentRelieved) resetUrgentBackoff(session);

  applyActionRelief(session, actionTypesInRound, prevLevels, prevSensations, prevInvoluntaryVoidedMl, {
    isSleeping: stillSleeping,
    voidedMl: voidedMl + involuntaryVoidedMl,
    defecatedG,
    ejectedMilkMl,
  });

  const involuntaryVoidTriggered = involuntaryVoidedMl > 0 && prevInvoluntaryVoidedMl <= 0;
  const sexualResponse = io.read('sexualResponse');
  const sexualOrgasmPhase = nsfwSexualEnabled && sexualResponse?.phase === 'orgasm';
  const curLastOrgasmAtSimMin = nsfwSexualEnabled
    ? finiteOrNull(sexualResponse?.lastOrgasmAtSimMin)
    : null;
  if (
    curLastOrgasmAtSimMin !== null
    && (now / 60) - curLastOrgasmAtSimMin > 5
    && session.lastOrgasmAtSimMin !== curLastOrgasmAtSimMin
  ) {
    session.lastOrgasmAtSimMin = curLastOrgasmAtSimMin;
  }
  const orgasmEventTriggered = nsfwSexualEnabled
    && !stillSleeping
    && curLastOrgasmAtSimMin !== null
    && curLastOrgasmAtSimMin !== (session.lastOrgasmAtSimMin ?? null);

  if (orgasmEventTriggered && actionTypesInRound.has('orgasm')) {
    const hadPostActivitySensation = (prevSensations.sexualArousal ?? 0) > 0
      || (prevSensations.sweatDamp ?? 0) > 0
      || (prevSensations.palpitation ?? 0) > 0
      || (prevSensations.dyspnea ?? 0) > 0;
    if (hadPostActivitySensation) {
      resetNormalBackoff(session);
      if (
        (prevSensations.sexualArousal ?? 0) >= wakeAtLevel
        || (prevSensations.sweatDamp ?? 0) >= wakeAtLevel
        || (prevSensations.palpitation ?? 0) >= wakeAtLevel
        || (prevSensations.dyspnea ?? 0) >= wakeAtLevel
      ) {
        resetUrgentBackoff(session);
      }
    }
  }

  const curLastAttemptedAt = nsfwSexualEnabled
    ? finiteOrNull(sexualResponse?.lastAttemptedOrgasmAtSimMin)
    : null;
  if (
    curLastAttemptedAt !== null
    && (now / 60) - curLastAttemptedAt > 5
    && session.lastAttemptedOrgasmAtSimMin !== curLastAttemptedAt
  ) {
    session.lastAttemptedOrgasmAtSimMin = curLastAttemptedAt;
  }
  const curBlockReason = sexualResponse?.lastOrgasmBlockReason;
  const blockedOrgasmReason: 'below_threshold' | 'refractory' | null = nsfwSexualEnabled
    && !stillSleeping
    && curLastAttemptedAt !== null
    && curLastAttemptedAt !== (session.lastAttemptedOrgasmAtSimMin ?? null)
    && (curLastOrgasmAtSimMin === null || curLastAttemptedAt > curLastOrgasmAtSimMin)
    && (curBlockReason === 'below_threshold' || curBlockReason === 'refractory')
    ? curBlockReason
    : null;

  const candidates = buildCandidates(
    session,
    nextSensationLevels,
    observedCore,
    observedExpanded,
    observedExtensible,
    involuntaryVoidTriggered,
    sexualOrgasmPhase,
    orgasmEventTriggered,
  );
  if (blockedOrgasmReason !== null) {
    candidates.push({
      id: 'sexualOrgasmBlocked',
      source: 'expanded',
      level: 2,
      rawMm: 50,
      isCrisis: false,
      isUrgent: false,
      tier: 'normal',
      order: SIGNAL_PRIORITY.sexualOrgasmBlocked,
      clause: BLOCKED_ORGASM_CLAUSES[blockedOrgasmReason],
      resolvedClause: '一阵未尽的燥热悸动',
    });
  }

  const backlog: Record<string, SleepBacklogEntry> = { ...(session.sleepBacklog ?? {}) };
  const observedLevelById = new Map<string, Level>();
  for (const kind of CORE_ORDER) observedLevelById.set(kind, observedCore[kind].level);
  for (const key of EXPANDED_KEYS) observedLevelById.set(key, observedExpanded[key].level);
  for (const entry of observedExtensible) observedLevelById.set(`ext:${entry.key}`, entry.level);

  for (const [key, entry] of Object.entries(backlog)) {
    const curLevel = observedLevelById.get(key) ?? 0;
    if (curLevel < 2) {
      backlog[key] = { ...entry, stillActive: false };
    } else {
      backlog[key] = { ...entry, stillActive: true };
    }
  }

  const sleepThreshold = resolveSleepImportantThresholdMm(sleepStage);
  if (stillSleeping) {
    for (const candidate of candidates) {
      if (candidate.tier === 'emergency') continue;
      if (candidate.expandedKey === 'sleepiness') continue;
      if (candidate.tier === 'important' && candidate.rawMm >= sleepThreshold) continue;
      const existing = backlog[candidate.id];
      const nextLevel = existing && existing.level > candidate.level ? existing.level : candidate.level;
      const useExistingClause = existing && existing.level > candidate.level;
      backlog[candidate.id] = {
        id: candidate.id,
        tier: candidate.tier,
        level: nextLevel,
        clause: useExistingClause ? existing.clause : candidate.clause,
        resolvedClause: useExistingClause ? existing.resolvedClause : candidate.resolvedClause,
        stillActive: true,
        order: candidate.order,
        ...(candidate.coreKind !== undefined ? { coreKind: candidate.coreKind } : {}),
        ...(candidate.expandedKey !== undefined ? { expandedKey: candidate.expandedKey } : {}),
        ...(candidate.extensibleKey !== undefined ? { extensibleKey: candidate.extensibleKey } : {}),
      };
    }
  }

  const emergencyCandidates = candidates.filter((candidate) => candidate.tier === 'emergency');
  const importantCandidates = candidates.filter((candidate) => candidate.tier === 'important');
  const normalCandidates = candidates.filter((candidate) => candidate.tier === 'normal');

  const urgentCooldownReady = session.lastUrgentSentAt === null
    || now - session.lastUrgentSentAt >= requiredIntervalSec(
      session.urgentBackoffStep,
      urgentBaseIntervalMin,
      urgentMaxIntervalMin,
    );
  const normalCooldownReady = session.lastSentAt === null
    || now - session.lastSentAt >= requiredIntervalSec(
      session.backoffStep,
      baseIntervalMin,
      maxIntervalMin,
    );

  const canDeliver = io.suppressNotifications !== true && sessionId.length <= MAX_SESSION_ID_LENGTH;

  let sent = false;

  if (canDeliver && emergencyCandidates.length > 0 && (wakeReason === 'startle' || urgentCooldownReady)) {
    const text = formatNotificationText(emergencyCandidates, 'wake', {
      startleWake: wakeReason === 'startle',
    });
    io.notify({ mode: 'wake', sessionId, text });
    sent = true;

    let maxSentLevel: WaterLevel = 2;
    for (const candidate of emergencyCandidates) {
      if (candidate.level > maxSentLevel) maxSentLevel = candidate.level;
      applyCandidateWatermark(
        session,
        nextSensationLevels,
        candidate,
        involuntaryVoidedMl,
        curLastOrgasmAtSimMin,
      );
    }
    session.lastLevel = maxSentLevel;
    session.lastKind = null;
    session.lastUrgentSentAt = now;
    session.urgentBackoffStep = Math.min(
      maxBackoffStep(urgentBaseIntervalMin, urgentMaxIntervalMin),
      session.urgentBackoffStep + 1,
    );
    if (!prevSleeping || Object.keys(backlog).length === 0) {
      session.lastSentAt = now;
    }
  } else if (canDeliver && wakeReason !== null) {
    // 非紧急脱离睡眠：强制以 mode: 'wake' 明确告知已醒来并集中消化 sleepBacklog
    const backlogList = Object.values(backlog).sort((a, b) => {
      if (b.level !== a.level) return b.level - a.level;
      if (a.order !== b.order) return a.order - b.order;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const activeEntriesById = new Map<string, {
      id: string;
      level: WaterLevel;
      order: number;
      clause: string;
      coreKind?: CoreKind;
      expandedKey?: ExpandedKey;
      extensibleKey?: string;
    }>();

    for (const entry of backlogList) {
      if (!entry.stillActive) continue;
      activeEntriesById.set(entry.id, entry);
    }
    for (const candidate of [...importantCandidates, ...normalCandidates]) {
      if (candidate.expandedKey === 'sleepiness') continue;
      const prevEntry = activeEntriesById.get(candidate.id);
      if (!prevEntry || candidate.level >= prevEntry.level) {
        activeEntriesById.set(candidate.id, candidate);
      }
    }

    const activeEntries = [...activeEntriesById.values()].sort((a, b) => {
      if (b.level !== a.level) return b.level - a.level;
      if (a.order !== b.order) return a.order - b.order;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const resolvedEpisodes = backlogList
      .filter((entry) => !entry.stillActive && !activeEntriesById.has(entry.id))
      .map((entry) => entry.resolvedClause);

    const wakeInertiaMm = prevSleeping
      ? (wakeReason === 'natural' ? 15 : sleepStage === 'deep' ? 65 : 40)
      : finiteOr(sleep?.sleepInertiaMm, 0);
    const text = formatWakeSummaryText(
      wakeReason,
      activeEntries.map((entry) => entry.clause),
      resolvedEpisodes,
      wakeInertiaMm,
    );
    io.notify({ mode: 'wake', sessionId, text });
    sent = true;

    let maxSentLevel: WaterLevel = 2;
    let hasImportantInSummary = false;
    for (const entry of activeEntries) {
      if (entry.level > maxSentLevel) maxSentLevel = entry.level;
      if (entry.level >= 3) hasImportantInSummary = true;
      applyCandidateWatermark(
        session,
        nextSensationLevels,
        entry,
        involuntaryVoidedMl,
        curLastOrgasmAtSimMin,
      );
    }
    session.lastLevel = activeEntries.length > 0 ? maxSentLevel : 0;
    session.lastKind = null;
    if (hasImportantInSummary) {
      session.lastUrgentSentAt = now;
    }
    if (activeEntries.length > 0 || resolvedEpisodes.length > 0) {
      session.lastSentAt = now;
    }
    for (const key of Object.keys(backlog)) delete backlog[key];
  } else if (canDeliver && !stillSleeping) {
    const deferredBacklog = Object.values(backlog);
    if (importantCandidates.length > 0 && urgentCooldownReady) {
      const sentCandidates = [...importantCandidates, ...normalCandidates];
      const text = formatNotificationText(sentCandidates, 'wake');
      io.notify({ mode: 'wake', sessionId, text });
      sent = true;

      let maxSentLevel: WaterLevel = 2;
      for (const candidate of sentCandidates) {
        if (candidate.level > maxSentLevel) maxSentLevel = candidate.level;
        applyCandidateWatermark(
          session,
          nextSensationLevels,
          candidate,
          involuntaryVoidedMl,
          curLastOrgasmAtSimMin,
          curLastAttemptedAt,
        );
      }
      session.lastLevel = maxSentLevel;
      session.lastKind = sentCandidates.length === 1 && sentCandidates[0].coreKind !== undefined
        ? sentCandidates[0].coreKind
        : null;
      session.lastUrgentSentAt = now;
      session.urgentBackoffStep = Math.min(
        maxBackoffStep(urgentBaseIntervalMin, urgentMaxIntervalMin),
        session.urgentBackoffStep + 1,
      );
      session.lastSentAt = now;
      for (const key of Object.keys(backlog)) delete backlog[key];
    } else if (
      (normalCandidates.length > 0 || deferredBacklog.length > 0)
      && normalCooldownReady
    ) {
      if (deferredBacklog.length > 0) {
        const activeList = deferredBacklog
          .filter((e) => e.stillActive)
          .map((e) => e.clause);
        const normalClauses = normalCandidates.map((c) => c.clause);
        const resolved = deferredBacklog
          .filter((e) => !e.stillActive)
          .map((e) => e.resolvedClause);
        const allClauses = [...activeList, ...normalClauses];
        if (resolved.length > 0) {
          allClauses.push(`刚才睡着时隐约有过${resolved.join('、')}，这会儿已经退下去了`);
        }
        const text = formatBoundedText(
          '身体感受：',
          allClauses,
          MAX_WAKE_SUMMARY_TEXT_LENGTH,
          FALLBACK_SENSATION_TEXTS[2],
        );
        io.notify({ mode: 'context', sessionId, text });
        for (const entry of deferredBacklog.filter((e) => e.stillActive)) {
          applyCandidateWatermark(
            session,
            nextSensationLevels,
            entry,
            involuntaryVoidedMl,
            curLastOrgasmAtSimMin,
          );
        }
        for (const candidate of normalCandidates) {
          applyCandidateWatermark(
            session,
            nextSensationLevels,
            candidate,
            involuntaryVoidedMl,
            curLastOrgasmAtSimMin,
            curLastAttemptedAt,
          );
        }
        for (const key of Object.keys(backlog)) delete backlog[key];
      } else {
        const text = formatNotificationText(normalCandidates, 'context');
        io.notify({ mode: 'context', sessionId, text });
        for (const candidate of normalCandidates) {
          applyCandidateWatermark(
            session,
            nextSensationLevels,
            candidate,
            involuntaryVoidedMl,
            curLastOrgasmAtSimMin,
            curLastAttemptedAt,
          );
        }
      }
      sent = true;
      session.lastLevel = 2;
      session.lastKind = normalCandidates.length === 1 && normalCandidates[0].coreKind !== undefined
        ? normalCandidates[0].coreKind
        : null;
      session.lastSentAt = now;
      session.backoffStep = Math.min(
        maxBackoffStep(baseIntervalMin, maxIntervalMin),
        session.backoffStep + 1,
      );
    } else if (blockedOrgasmReason !== null && curLastAttemptedAt !== null) {
      const blockedCandidate = normalCandidates.find((c) => c.id === 'sexualOrgasmBlocked');
      if (blockedCandidate) {
        io.notify({
          mode: 'context',
          sessionId,
          text: formatNotificationText([blockedCandidate], 'context'),
        });
        applyCandidateWatermark(
          session,
          nextSensationLevels,
          blockedCandidate,
          involuntaryVoidedMl,
          curLastOrgasmAtSimMin,
          curLastAttemptedAt,
        );
        sent = true;
      }
    }
  }

  if (!sent) {
    const highest = highestObservedLevel(observedCore, observedExpanded, observedExtensible);
    if (highest < session.lastLevel) session.lastLevel = highest;
  }

  if (stillSleeping || (actionTypesInRound.has('sleep') && !prevSleeping && wakeReason === null)) {
    session.wasSleeping = true;
  } else {
    delete session.wasSleeping;
  }

  const prunedBacklog = pruneSleepBacklog(backlog);
  if (Object.keys(prunedBacklog).length > 0) {
    session.sleepBacklog = prunedBacklog;
  } else {
    delete session.sleepBacklog;
  }

  if (Object.keys(nextSensationLevels).length > 0) {
    session.sensationLevels = nextSensationLevels;
  } else {
    delete session.sensationLevels;
  }

  sessions[sessionId] = session;
  io.write({
    lastSessionId: sessionId,
    sessions: pruneSessions(sessions, sessionId, maxTrackedSessions),
  });
}
