/*
 * 部位 `brainNotify` 阈值、分级、滞回退避、动作缓解与睡眠堆积策略模块。
 * 参数集中经 `lib/parameters.js` 只读加载自 `notify.parameters.json`。
 */
import { readExtensibleSensation } from '../../../lib/extensible-sensation.js';
import { loadParameters, requireParameter } from '../../../lib/parameters.js';
import {
  DYSPNEA_CRISIS_MM,
  SEVERE_HYPOTENSION_SBP_MMHG,
} from './wake-evaluation.ts';
import {
  CORE_CLAUSES,
  CORE_ORDER,
  EXPANDED_CLAUSES,
  EXPANDED_KEYS,
  INVOLUNTARY_VOID_CLAUSE,
  RESOLVED_EPISODE_LABELS,
  SEXUAL_ORGASM_CLAUSE,
  SIGNAL_PRIORITY,
  THIRST_VOLUME_CLAUSES,
  hasDigits,
  qualitativeTextOf,
  stripClauseAffixes,
  type CoreKind,
  type ExpandedKey,
  type Mode,
} from './notify-text.ts';

export type Level = 0 | 1 | 2 | 3;
export type WaterLevel = 0 | 2 | 3;
export const EMERGENCY_WATERMARK = 4;
export type ExtensibleWatermark = WaterLevel | typeof EMERGENCY_WATERMARK;
export type Tier = 'normal' | 'important' | 'emergency';

export type Levels = Record<CoreKind, WaterLevel>;

export type SleepBacklogEntry = {
  id: string;
  tier: 'normal' | 'important';
  level: WaterLevel;
  clause: string;
  resolvedClause: string;
  stillActive: boolean;
  order: number;
  coreKind?: CoreKind;
  expandedKey?: ExpandedKey;
  extensibleKey?: string;
};

export type SessionState = {
  lastSentAt: number | null;
  backoffStep: number;
  lastUrgentSentAt: number | null;
  urgentBackoffStep: number;
  lastInvoluntaryVoidedMl: number;
  lastOrgasmAtSimMin?: number | null;
  lastAttemptedOrgasmAtSimMin?: number | null;
  lastLevel: Level;
  lastKind: CoreKind | null;
  lastSeenAt: number;
  levels: Levels;
  sensations: Record<string, WaterLevel>;
  sensationLevels?: Record<string, ExtensibleWatermark>;
  wasSleeping?: boolean;
  sleepBacklog?: Record<string, SleepBacklogEntry>;
};

export type StoredSessionState = Partial<Omit<SessionState, 'levels' | 'sensations' | 'sensationLevels' | 'sleepBacklog'>> & {
  levels?: Partial<Record<CoreKind, unknown>>;
  sensations?: Record<string, unknown>;
  sensationLevels?: Record<string, unknown>;
  sleepBacklog?: Record<string, unknown>;
};

export type BrainNotifyState = {
  lastSessionId: string | null;
  sessions: Record<string, StoredSessionState>;
};

export type InteroceptionReading = {
  hunger?: number;
  fullness?: number;
  thirst?: number;
  volumeThirstMarked?: unknown;
  urinaryUrgency?: number;
  dryMouthMm?: number;
  bowelUrgencyMm?: number;
  dyspneaMm?: number;
  heatMm?: number;
  coldMm?: number;
  hypoglycemiaMm?: number;
  hypocalcemiaMm?: number;
  hypercalcemiaMm?: number;
  palpitationMm?: number;
  sweatDampMm?: number;
  muscleFatigueMm?: number;
  stressMm?: number;
  sleepinessMm?: number;
  uterineCrampMm?: number;
  sexualArousalMm?: number;
  libidoMm?: number;
  mammaryFullnessMm?: number;
  hedonicCalmMm?: number;
  sensations?: Readonly<Record<string, unknown>>;
};

export type BladderReading = {
  voidedMl?: number;
  involuntaryVoidedMl?: number;
};

export type ColonReading = {
  defecatedG?: number;
};

export type SleepReading = {
  sleeping?: unknown;
  sleepStage?: unknown;
  sleepPressureMm?: unknown;
  sleepDurationMin?: unknown;
  sleepInertiaMm?: unknown;
  wakeEvent?: unknown;
};

export type PinealReading = {
  melatoninRelative?: unknown;
};

export type BloodReading = {
  systolicMmHg?: unknown;
};

export type UterusReading = {
  crampMm?: unknown;
};

export type MammaryGlandsReading = {
  fullnessMm?: unknown;
  ejectedMilkMl?: unknown;
  lactating?: unknown;
};

export type SexualResponseReading = {
  phase?: unknown;
  lastOrgasmAtSimMin?: unknown;
  lastAttemptedOrgasmAtSimMin?: unknown;
  lastOrgasmBlockReason?: unknown;
};

export type Action = {
  readonly type?: unknown;
  readonly sessionId?: unknown;
  readonly reason?: unknown;
  readonly startle?: unknown;
};

export type IO = {
  read(id: 'brainNotify'): Readonly<BrainNotifyState> | undefined;
  read(id: 'interoception'): Readonly<InteroceptionReading> | undefined;
  read(id: 'bladder'): Readonly<BladderReading> | undefined;
  read(id: 'colon'): Readonly<ColonReading> | undefined;
  read(id: 'sleep'): Readonly<SleepReading> | undefined;
  read(id: 'pineal'): Readonly<PinealReading> | undefined;
  read(id: 'autonomic'): Readonly<{ sympatheticMm?: unknown }> | undefined;
  read(id: 'blood'): Readonly<BloodReading> | undefined;
  read(id: 'uterus'): Readonly<UterusReading> | undefined;
  read(id: 'mammaryGlands'): Readonly<MammaryGlandsReading> | undefined;
  read(id: 'sexualResponse'): Readonly<SexualResponseReading> | undefined;
  readonly actions: readonly Action[];
  readonly dt?: number;
  readonly simulatedSeconds: number;
  readonly suppressNotifications?: boolean;
  readonly boundSessionId?: string | null;
  notify(notification: { mode: Mode; sessionId: string; text: string }): void;
  write(next: BrainNotifyState): void;
};

export type ObservedCore = Record<CoreKind, { level: Level; raw: number; volumeQualified?: boolean }>;

export type ObservedExpanded = Record<ExpandedKey, {
  level: Level;
  raw: number;
  isCrisis: boolean;
}>;

export type ObservedExtensible = {
  key: string;
  level: Level;
  raw: number;
  urgent: boolean;
  text: string;
};

export type Candidate = {
  id: string;
  source: 'core' | 'expanded' | 'extensible';
  coreKind?: CoreKind;
  expandedKey?: ExpandedKey;
  extensibleKey?: string;
  level: WaterLevel;
  rawMm: number;
  isCrisis: boolean;
  isUrgent: boolean;
  tier: Tier;
  order: number;
  singleText?: string;
  clause: string;
  resolvedClause: string;
};

const parameters = loadParameters(new URL('./notify.parameters.json', import.meta.url));
export const hungerMarked = requireParameter(parameters, 'brainNotify.hunger.marked');
export const hungerStrong = requireParameter(parameters, 'brainNotify.hunger.strong');
export const fullnessMarked = requireParameter(parameters, 'brainNotify.fullness.marked');
export const fullnessStrong = requireParameter(parameters, 'brainNotify.fullness.strong');
export const urinaryMarked = requireParameter(parameters, 'brainNotify.urinary.marked');
export const urinaryStrong = requireParameter(parameters, 'brainNotify.urinary.strong');
export const thirstMarked = requireParameter(parameters, 'brainNotify.thirst.marked');
export const thirstStrong = requireParameter(parameters, 'brainNotify.thirst.strong');
export const defaultMarked = requireParameter(parameters, 'brainNotify.default.marked');
export const defaultStrong = requireParameter(parameters, 'brainNotify.default.strong');
export const resetBelow = requireParameter(parameters, 'brainNotify.resetBelow');
export const baseIntervalMin = requireParameter(parameters, 'brainNotify.baseIntervalMin');
export const maxIntervalMin = requireParameter(parameters, 'brainNotify.maxIntervalMin');
export const urgentBaseIntervalMin = requireParameter(parameters, 'brainNotify.urgentBaseIntervalMin');
export const urgentMaxIntervalMin = requireParameter(parameters, 'brainNotify.urgentMaxIntervalMin');
export const wakeAtLevel = requireParameter(parameters, 'brainNotify.wakeAtLevel');
export const maxTrackedSessions = requireParameter(parameters, 'brainNotify.maxTrackedSessions');

export const MAX_SESSION_ID_LENGTH = 256;
export const MAX_SLEEP_BACKLOG_ENTRIES = 24;
const HUNGER_FALLBACK = 50;
const FULLNESS_FALLBACK = 0;
const URINARY_FALLBACK = 0;
const THIRST_FALLBACK = 0;

const DISALLOWED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeKey(key: string): boolean {
  return key.length > 0 && !DISALLOWED_KEYS.has(key);
}

export function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function nonNegativeOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function stepOrZero(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

export function waterLevelOrZero(value: unknown): WaterLevel {
  return value === 2 || value === 3 ? value : 0;
}

function validSessionString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function isCoreKind(value: unknown): value is CoreKind {
  return value === 'hunger' || value === 'fullness' || value === 'urinary' || value === 'thirst';
}

export function levelOf(value: number, marked: number, strong: number): Level {
  if (value >= strong) return 3;
  if (value >= marked) return 2;
  if (value >= resetBelow) return 1;
  return 0;
}

function normalizeLevels(
  raw: Readonly<StoredSessionState> | undefined,
  legacyKind: CoreKind | null,
  legacyLevel: Level,
): Levels {
  const levels: Levels = {
    hunger: waterLevelOrZero(raw?.levels?.hunger),
    fullness: waterLevelOrZero(raw?.levels?.fullness),
    urinary: waterLevelOrZero(raw?.levels?.urinary),
    thirst: waterLevelOrZero(raw?.levels?.thirst),
  };
  if (raw?.levels === undefined && legacyKind !== null && (legacyLevel === 2 || legacyLevel === 3)) {
    levels[legacyKind] = legacyLevel;
  }
  return levels;
}

function normalizeWatermarkMap<T extends ExtensibleWatermark>(
  raw: Record<string, unknown> | undefined,
  readLevel: (value: unknown) => T,
): Record<string, T> {
  const levels: Record<string, T> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (!isSafeKey(key)) continue;
      const level = readLevel(value);
      if (level > 0) levels[key] = level;
    }
  }
  return levels;
}

export function normalizeSleepBacklog(raw: Record<string, unknown> | undefined): Record<string, SleepBacklogEntry> {
  const result: Record<string, SleepBacklogEntry> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [key, value] of Object.entries(raw)) {
    if (!isSafeKey(key) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    const level = waterLevelOrZero(rec.level);
    if (level === 0) continue;
    const clause = typeof rec.clause === 'string' && !hasDigits(rec.clause) ? rec.clause : '';
    const resolvedClause = typeof rec.resolvedClause === 'string' && !hasDigits(rec.resolvedClause)
      ? rec.resolvedClause
      : '';
    if (!clause) continue;
    result[key] = {
      id: key,
      tier: rec.tier === 'important' ? 'important' : 'normal',
      level,
      clause,
      resolvedClause: resolvedClause || clause,
      stillActive: rec.stillActive === true,
      order: typeof rec.order === 'number' && Number.isFinite(rec.order) ? rec.order : 100,
      ...(isCoreKind(rec.coreKind) ? { coreKind: rec.coreKind } : {}),
      ...(typeof rec.expandedKey === 'string' && EXPANDED_KEYS.includes(rec.expandedKey as ExpandedKey)
        ? { expandedKey: rec.expandedKey as ExpandedKey }
        : {}),
      ...(typeof rec.extensibleKey === 'string' && isSafeKey(rec.extensibleKey)
        ? { extensibleKey: rec.extensibleKey }
        : {}),
    };
  }
  return result;
}

export function pruneSleepBacklog(backlog: Record<string, SleepBacklogEntry>): Record<string, SleepBacklogEntry> {
  const entries = Object.entries(backlog);
  if (entries.length <= MAX_SLEEP_BACKLOG_ENTRIES) return backlog;
  entries.sort((a, b) => {
    if (a[1].stillActive !== b[1].stillActive) return a[1].stillActive ? -1 : 1;
    if (b[1].level !== a[1].level) return b[1].level - a[1].level;
    if (a[1].order !== b[1].order) return a[1].order - b[1].order;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return Object.fromEntries(entries.slice(0, MAX_SLEEP_BACKLOG_ENTRIES));
}

export function normalizeSession(raw: Readonly<StoredSessionState> | undefined, now: number): SessionState {
  const lastLevel = raw?.lastLevel;
  const normalizedLevel: Level = lastLevel === 1 || lastLevel === 2 || lastLevel === 3 ? lastLevel : 0;
  const lastKind = isCoreKind(raw?.lastKind) ? raw.lastKind : null;
  const sensationLevels = normalizeWatermarkMap(raw?.sensationLevels, (value) => (
    value === EMERGENCY_WATERMARK ? EMERGENCY_WATERMARK : waterLevelOrZero(value)
  ));
  const sleepBacklog = normalizeSleepBacklog(raw?.sleepBacklog);
  const lastOrgasmAtSimMin = finiteOrNull(raw?.lastOrgasmAtSimMin);
  const lastAttemptedOrgasmAtSimMin = finiteOrNull(raw?.lastAttemptedOrgasmAtSimMin);
  return {
    lastSentAt: finiteOrNull(raw?.lastSentAt),
    backoffStep: stepOrZero(raw?.backoffStep),
    lastUrgentSentAt: finiteOrNull(raw?.lastUrgentSentAt),
    urgentBackoffStep: stepOrZero(raw?.urgentBackoffStep),
    lastInvoluntaryVoidedMl: nonNegativeOrZero(raw?.lastInvoluntaryVoidedMl),
    ...(lastOrgasmAtSimMin !== null ? { lastOrgasmAtSimMin } : {}),
    ...(lastAttemptedOrgasmAtSimMin !== null ? { lastAttemptedOrgasmAtSimMin } : {}),
    lastLevel: normalizedLevel,
    lastKind,
    lastSeenAt: finiteOr(raw?.lastSeenAt, now),
    levels: normalizeLevels(raw, lastKind, normalizedLevel),
    sensations: normalizeWatermarkMap(raw?.sensations, waterLevelOrZero),
    ...(Object.keys(sensationLevels).length > 0 ? { sensationLevels } : {}),
    ...(raw?.wasSleeping === true ? { wasSleeping: true } : {}),
    ...(Object.keys(sleepBacklog).length > 0 ? { sleepBacklog } : {}),
  };
}

export function requiredIntervalSec(step: number, baseMin: number, maxMin: number): number {
  const safeBase = Math.max(0, baseMin);
  const safeMax = Math.max(safeBase, maxMin);
  const minutes = Math.min(safeMax, safeBase * (2 ** Math.max(0, step)));
  return minutes * 60;
}

export function maxBackoffStep(baseMin: number, maxMin: number): number {
  if (baseMin <= 0 || maxMin <= baseMin) return 0;
  return Math.ceil(Math.log2(maxMin / baseMin));
}

export function latestSessionId(
  actions: readonly Action[],
  boundSessionId: unknown,
  previous: string | null | undefined,
): string | null {
  const bound = validSessionString(boundSessionId);
  if (bound !== null) return bound;
  let fromAction: string | null = null;
  for (const action of actions) {
    const candidate = validSessionString(action?.sessionId);
    if (candidate !== null) fromAction = candidate;
  }
  return fromAction ?? validSessionString(previous);
}

export function collectActionTypes(actions: readonly Action[]): Set<string> {
  const types = new Set<string>();
  for (const action of actions) {
    if (typeof action?.type === 'string' && action.type.length > 0) {
      types.add(action.type);
    }
  }
  return types;
}

export function observeCoreSignals(
  io: IO,
  suppressUrinary: boolean,
): ObservedCore {
  const reading = io.read('interoception');
  const rawHunger = finiteOr(reading?.hunger, HUNGER_FALLBACK);
  const rawFullness = finiteOr(reading?.fullness, FULLNESS_FALLBACK);
  const rawThirst = finiteOr(reading?.thirst, THIRST_FALLBACK);
  const rawUrinary = suppressUrinary ? 0 : finiteOr(reading?.urinaryUrgency, URINARY_FALLBACK);

  return {
    hunger: { raw: rawHunger, level: levelOf(rawHunger, hungerMarked, hungerStrong) },
    fullness: { raw: rawFullness, level: levelOf(rawFullness, fullnessMarked, fullnessStrong) },
    thirst: {
      raw: rawThirst,
      level: levelOf(rawThirst, thirstMarked, thirstStrong),
      volumeQualified: reading?.volumeThirstMarked === true,
    },
    urinary: { raw: rawUrinary, level: suppressUrinary ? 0 : levelOf(rawUrinary, urinaryMarked, urinaryStrong) },
  };
}

export function observeExpandedSignals(
  io: IO,
  options: {
    nsfwSexualEnabled: boolean;
    nsfwLactationEnabled: boolean;
    suppressBowel: boolean;
    suppressSleepiness: boolean;
    suppressMammary: boolean;
  },
): ObservedExpanded {
  const reading = io.read('interoception');
  const rawUterineCramp = reading?.uterineCrampMm ?? io.read('uterus')?.crampMm;
  const rawMammaryFullness = reading?.mammaryFullnessMm ?? io.read('mammaryGlands')?.fullnessMm;
  const systolicMmHg = io.read('blood')?.systolicMmHg;
  const severeHypotension = typeof systolicMmHg === 'number'
    && Number.isFinite(systolicMmHg)
    && systolicMmHg < SEVERE_HYPOTENSION_SBP_MMHG;

  const rawByKey: Record<ExpandedKey, number> = {
    dyspnea: finiteOr(reading?.dyspneaMm, 0),
    palpitation: finiteOr(reading?.palpitationMm, 0),
    hypoglycemia: finiteOr(reading?.hypoglycemiaMm, 0),
    hypocalcemia: finiteOr(reading?.hypocalcemiaMm, 0),
    hypercalcemia: finiteOr(reading?.hypercalcemiaMm, 0),
    heat: finiteOr(reading?.heatMm, 0),
    cold: finiteOr(reading?.coldMm, 0),
    bowelUrgency: options.suppressBowel ? 0 : finiteOr(reading?.bowelUrgencyMm, 0),
    dryMouth: finiteOr(reading?.dryMouthMm, 0),
    uterineCramp: finiteOr(rawUterineCramp, 0),
    muscleFatigue: finiteOr(reading?.muscleFatigueMm, 0),
    sweatDamp: finiteOr(reading?.sweatDampMm, 0),
    stress: finiteOr(reading?.stressMm, 0),
    sleepiness: options.suppressSleepiness ? 0 : finiteOr(reading?.sleepinessMm, 0),
    mammaryFullness: !options.nsfwLactationEnabled || options.suppressMammary
      ? 0
      : finiteOr(rawMammaryFullness, 0),
    sexualArousal: options.nsfwSexualEnabled ? finiteOr(reading?.sexualArousalMm, 0) : 0,
    libido: options.nsfwSexualEnabled ? finiteOr(reading?.libidoMm, 0) : 0,
  };

  const result = {} as ObservedExpanded;
  for (const key of EXPANDED_KEYS) {
    const raw = rawByKey[key];
    let level = levelOf(raw, defaultMarked, defaultStrong);
    let isCrisis = false;
    if (key === 'dyspnea' && raw >= DYSPNEA_CRISIS_MM) {
      isCrisis = true;
    } else if (key === 'palpitation' && severeHypotension) {
      isCrisis = true;
      if (level < 3) level = 3;
    } else if ((key === 'heat' || key === 'cold' || key === 'hypoglycemia') && raw >= defaultStrong) {
      isCrisis = true;
    }
    result[key] = { level, raw, isCrisis };
  }
  return result;
}

export function observeExtensibleSensations(io: IO, nsfwEnabled: boolean): ObservedExtensible[] {
  const rawSensations = io.read('interoception')?.sensations;
  if (!rawSensations || typeof rawSensations !== 'object' || Array.isArray(rawSensations)) {
    return [];
  }
  const observed: ObservedExtensible[] = [];
  for (const key of Object.keys(rawSensations).sort()) {
    if (!isSafeKey(key)) continue;
    const record = readExtensibleSensation(rawSensations[key], nsfwEnabled);
    if (!record) continue;
    const { intensityMm, urgent } = record;
    const level = urgent ? 3 : levelOf(intensityMm, defaultMarked, defaultStrong);
    const rawText = level >= 3
      ? (record.wakeText ?? record.contextText)
      : level === 2
        ? record.contextText
        : undefined;
    observed.push({
      key,
      level,
      raw: intensityMm,
      urgent,
      text: level === 2 || level === 3 ? qualitativeTextOf(rawText, level) : '',
    });
  }
  return observed;
}

export function reconcileWatermark(
  prevLevel: WaterLevel,
  observedLevel: Level,
): { next: WaterLevel; normalRelieved: boolean; urgentRelieved: boolean } {
  if (observedLevel === 0) {
    return {
      next: 0,
      normalRelieved: prevLevel > 0,
      urgentRelieved: prevLevel >= wakeAtLevel,
    };
  }
  if (observedLevel === 2 && prevLevel > 2) {
    return {
      next: 2,
      normalRelieved: false,
      urgentRelieved: prevLevel >= wakeAtLevel,
    };
  }
  return {
    next: prevLevel,
    normalRelieved: false,
    urgentRelieved: false,
  };
}

export function resetNormalBackoff(session: SessionState): void {
  session.backoffStep = 0;
  session.lastSentAt = null;
}

export function resetUrgentBackoff(session: SessionState): void {
  session.urgentBackoffStep = 0;
  session.lastUrgentSentAt = null;
}

export function applyActionRelief(
  session: SessionState,
  actionTypesInRound: ReadonlySet<string>,
  prevLevels: Readonly<Levels>,
  prevSensations: Readonly<Record<string, WaterLevel>>,
  prevInvoluntaryVoidedMl: number,
  options: { isSleeping: boolean; voidedMl: number; defecatedG: number; ejectedMilkMl: number },
): void {
  if (actionTypesInRound.has('urinate') || options.voidedMl > 0) {
    session.levels.urinary = 0;
    if (prevLevels.urinary > 0 || (actionTypesInRound.has('urinate') && prevInvoluntaryVoidedMl > 0)) {
      resetNormalBackoff(session);
      if (prevLevels.urinary >= wakeAtLevel || prevInvoluntaryVoidedMl > 0) {
        resetUrgentBackoff(session);
      }
    }
  }

  if (actionTypesInRound.has('defecate') || options.defecatedG > 0) {
    delete session.sensations.bowelUrgency;
    const prevBowel = prevSensations.bowelUrgency ?? 0;
    if (prevBowel > 0) {
      resetNormalBackoff(session);
      if (prevBowel >= wakeAtLevel) resetUrgentBackoff(session);
    }
  }

  if (actionTypesInRound.has('sleep') || options.isSleeping) {
    delete session.sensations.sleepiness;
    const prevSleepiness = prevSensations.sleepiness ?? 0;
    if (prevSleepiness > 0) {
      resetNormalBackoff(session);
      if (prevSleepiness >= wakeAtLevel) resetUrgentBackoff(session);
    }
  }

  if (actionTypesInRound.has('wake_up')) {
    delete session.sensations.sleepiness;
    const prevSleepiness = prevSensations.sleepiness ?? 0;
    if (prevSleepiness > 0 || options.isSleeping) {
      resetNormalBackoff(session);
      if (prevSleepiness >= wakeAtLevel) resetUrgentBackoff(session);
    }
  }

  if (actionTypesInRound.has('eat')) {
    const prevHypo = prevSensations.hypoglycemia ?? 0;
    if (prevLevels.hunger > 0 || prevHypo > 0) {
      resetNormalBackoff(session);
      if (prevLevels.hunger >= wakeAtLevel || prevHypo >= wakeAtLevel) {
        resetUrgentBackoff(session);
      }
    }
  }

  if (actionTypesInRound.has('drink')) {
    const prevDryMouth = prevSensations.dryMouth ?? 0;
    if (prevLevels.thirst > 0 || prevDryMouth > 0) {
      resetNormalBackoff(session);
      if (prevLevels.thirst >= wakeAtLevel || prevDryMouth >= wakeAtLevel) {
        resetUrgentBackoff(session);
      }
    }
  }

  if (actionTypesInRound.has('stop_exercise')) {
    const exerciseChannels: readonly ExpandedKey[] = [
      'muscleFatigue',
      'sweatDamp',
      'dyspnea',
      'palpitation',
    ];
    let relievedNormal = false;
    let relievedUrgent = false;
    for (const key of exerciseChannels) {
      const prevLevel = prevSensations[key] ?? 0;
      if (prevLevel > 0) relievedNormal = true;
      if (prevLevel >= wakeAtLevel) relievedUrgent = true;
    }
    if (relievedNormal) resetNormalBackoff(session);
    if (relievedUrgent) resetUrgentBackoff(session);
  }

  if (
    actionTypesInRound.has('express_milk')
    || actionTypesInRound.has('breastfeed')
    || options.ejectedMilkMl > 0
  ) {
    delete session.sensations.mammaryFullness;
    const prevMammary = prevSensations.mammaryFullness ?? 0;
    if (prevMammary > 0) {
      resetNormalBackoff(session);
      if (prevMammary >= wakeAtLevel) resetUrgentBackoff(session);
    }
  }
}

export function buildCandidates(
  session: Readonly<SessionState>,
  nextSensationLevels: Readonly<Record<string, ExtensibleWatermark>>,
  observedCore: Readonly<ObservedCore>,
  observedExpanded: Readonly<ObservedExpanded>,
  observedExtensible: readonly ObservedExtensible[],
  involuntaryVoidTriggered: boolean,
  sexualOrgasmPhase: boolean,
  orgasmEventTriggered: boolean,
): Candidate[] {
  const candidates: Candidate[] = [];

  if (involuntaryVoidTriggered) {
    candidates.push({
      id: 'involuntaryVoid',
      source: 'expanded',
      level: 3,
      rawMm: 100,
      isCrisis: true,
      isUrgent: true,
      tier: 'emergency',
      order: SIGNAL_PRIORITY.involuntaryVoid,
      clause: INVOLUNTARY_VOID_CLAUSE,
      resolvedClause: '半梦半醒间意外漏尿',
    });
  }

  if (orgasmEventTriggered) {
    candidates.push({
      id: 'sexualOrgasm',
      source: 'expanded',
      level: 3,
      rawMm: 95,
      isCrisis: false,
      isUrgent: true,
      tier: 'important',
      order: SIGNAL_PRIORITY.sexualOrgasm,
      clause: SEXUAL_ORGASM_CLAUSE,
      resolvedClause: '一阵释放后的温热余韵',
    });
  }

  for (const kind of CORE_ORDER) {
    const { level, raw } = observedCore[kind];
    if (level !== 2 && level !== 3) continue;
    if (level <= session.levels[kind]) continue;
    const isUrgent = level >= wakeAtLevel;
    const clause = kind === 'thirst' && observedCore.thirst.volumeQualified === true
      ? THIRST_VOLUME_CLAUSES[level]
      : CORE_CLAUSES[kind][level];
    candidates.push({
      id: kind,
      source: 'core',
      coreKind: kind,
      level,
      rawMm: raw,
      isCrisis: false,
      isUrgent,
      tier: isUrgent ? 'important' : 'normal',
      order: SIGNAL_PRIORITY[kind],
      clause,
      resolvedClause: RESOLVED_EPISODE_LABELS[kind] ?? CORE_CLAUSES[kind][level],
    });
  }

  for (const key of EXPANDED_KEYS) {
    if (key === 'sexualArousal' && orgasmEventTriggered) continue;
    const { level, raw, isCrisis } = observedExpanded[key];
    if (level !== 2 && level !== 3) continue;
    if (level <= (session.sensations[key] ?? 0)) continue;
    const clause = key === 'sexualArousal' && level === 3 && sexualOrgasmPhase
      ? SEXUAL_ORGASM_CLAUSE
      : EXPANDED_CLAUSES[key][level];
    const isUrgent = isCrisis || level >= wakeAtLevel;
    const tier: Tier = isCrisis ? 'emergency' : isUrgent ? 'important' : 'normal';
    candidates.push({
      id: key,
      source: 'expanded',
      expandedKey: key,
      level,
      rawMm: raw,
      isCrisis,
      isUrgent,
      tier,
      order: SIGNAL_PRIORITY[key],
      clause,
      resolvedClause: RESOLVED_EPISODE_LABELS[key] ?? clause,
    });
  }

  for (const entry of observedExtensible) {
    if (entry.level !== 2 && entry.level !== 3) continue;
    const watermark = entry.urgent ? EMERGENCY_WATERMARK : entry.level;
    if (watermark <= (nextSensationLevels[entry.key] ?? 0)) continue;
    const isUrgent = entry.urgent || entry.level >= wakeAtLevel;
    const tier: Tier = entry.urgent ? 'emergency' : isUrgent ? 'important' : 'normal';
    const stripped = stripClauseAffixes(entry.text);
    candidates.push({
      id: `ext:${entry.key}`,
      source: 'extensible',
      extensibleKey: entry.key,
      level: entry.level,
      rawMm: entry.raw,
      isCrisis: entry.urgent,
      isUrgent,
      tier,
      order: 100,
      singleText: entry.text,
      clause: stripped,
      resolvedClause: stripped,
    });
  }

  candidates.sort((a, b) => {
    if (a.isCrisis !== b.isCrisis) return a.isCrisis ? -1 : 1;
    if (b.level !== a.level) return b.level - a.level;
    if (a.order !== b.order) return a.order - b.order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return candidates;
}

export function highestObservedLevel(
  observedCore: Readonly<ObservedCore>,
  observedExpanded: Readonly<ObservedExpanded>,
  observedExtensible: readonly ObservedExtensible[],
): Level {
  let highest: Level = 0;
  for (const kind of CORE_ORDER) {
    if (observedCore[kind].level > highest) highest = observedCore[kind].level;
  }
  for (const key of EXPANDED_KEYS) {
    if (observedExpanded[key].level > highest) highest = observedExpanded[key].level;
  }
  for (const entry of observedExtensible) {
    if (entry.level > highest) highest = entry.level;
  }
  return highest;
}

export function pruneSessions(
  sessions: Record<string, SessionState>,
  activeId: string,
  max: number,
): Record<string, SessionState> {
  const entries = Object.entries(sessions);
  if (entries.length <= max) return sessions;
  entries.sort((a, b) => {
    if (b[1].lastSeenAt !== a[1].lastSeenAt) return b[1].lastSeenAt - a[1].lastSeenAt;
    if (a[0] === activeId) return -1;
    if (b[0] === activeId) return 1;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  return Object.fromEntries(entries.slice(0, max));
}

export function applyCandidateWatermark(
  session: SessionState,
  nextSensationLevels: Record<string, ExtensibleWatermark>,
  candidate: {
    id: string;
    level: WaterLevel;
    coreKind?: CoreKind;
    expandedKey?: ExpandedKey;
    extensibleKey?: string;
    isCrisis?: boolean;
  },
  involuntaryVoidedMl: number,
  curLastOrgasmAtSimMin: number | null,
  curLastAttemptedAtSimMin: number | null = null,
): void {
  if (candidate.id === 'involuntaryVoid') {
    session.lastInvoluntaryVoidedMl = involuntaryVoidedMl;
  } else if (candidate.id === 'sexualOrgasm') {
    if (curLastOrgasmAtSimMin !== null) {
      session.lastOrgasmAtSimMin = curLastOrgasmAtSimMin;
    }
  } else if (candidate.id === 'sexualOrgasmBlocked') {
    if (curLastAttemptedAtSimMin !== null) {
      session.lastAttemptedOrgasmAtSimMin = curLastAttemptedAtSimMin;
    }
  } else if (candidate.coreKind !== undefined) {
    session.levels[candidate.coreKind] = candidate.level;
  } else if (candidate.expandedKey !== undefined) {
    session.sensations[candidate.expandedKey] = candidate.level;
  } else if (candidate.extensibleKey !== undefined) {
    nextSensationLevels[candidate.extensibleKey] = candidate.isCrisis ? EMERGENCY_WATERMARK : candidate.level;
  }
}
