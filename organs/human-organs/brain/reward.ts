/*
 * 部位 `brain/reward`（id: `'reward'`）：大脑中枢奖赏、愉悦余韵、饱足与具体高热量食物渴望模块。
 * 本部位唯一写者；三清单均挂载；不新增 actionTypes（仅只读观察 io.actions）；无 transfer、不发通知。
 *
 * 科学方向：
 * - `wantingMm`：趋近动机代理（受性唤起 `SRC-OEI-2012` 与空腹饥饿素驱动，受餐后/性后饱足及
 *   高皮质醇/剧痛抑制，睡眠期回落）；
 * - `hedonicMm`：中枢愉悦与性后/运动后弛豫缓冲（响应性高潮与催产素 `SRC-BLAICHER-1999`/
 *   `SRC-UVNASMOBERG-2020`、进食营养暴露、中等强度运动，温和缓冲 `hypothalamusEndocrine` 应激与
 *   `interoception.stressMm`，增强 `autonomic` 副交感放松）；
 * - `satietyMm`：享乐饱足抑制（响应高潮与高催乳素 `SRC-KRUGER-2003` 及十二指肠餐后营养暴露）；
 *   可选轮初瘦素代理 `energyBalance.leptinRelative`（M95 二期）经两个默认 `0` / `design` 增益
 *   调制餐食饱和/愉悦目标，不新增直接 leptin→wanting 项，不改 `mealDrive`、胃饥饿素或胰岛素；
 * - `foodCraving`：明显持续饥饿期间偶发产生的具体高热量食物渴望（`SRC-GOLDSTONE-2009` 见
 *   `references/notes/goldstone-2009.md` 与 `SRC-REENTS-2020` 见 `references/notes/reents-2020.md` 支撑
 *   空腹偏向高热量食物且饱腹/进食后迅速消退的方向；具体阈值、持续时长、冷却期、强度与偏好权重均
 *   标 `policy`，`source: null`，不直接触发进食动作、不激活 discomfort/urgent 也不惊醒睡眠）。
 */
import {
  getFoodDisplayName,
  isCatalogItemId,
  listHighCalorieCravingCandidates,
} from '../../../lib/food-catalog.js';
import { readIntakePayload, readRecordedNutrition } from '../../../lib/intake.js';
import {
  getNsfwLactationSetting,
  getNsfwSexualSetting,
  getProfileFavoriteFoodIds,
  loadParameters,
  requireParameter,
} from '../../../lib/parameters.js';
import { evaluateSexualRelease } from '../../../lib/sexual-release.js';
import { evaluateSleepTransition } from './wake-evaluation.ts';

export const id = 'reward';
export const actionTypes: string[] = [];

export type FoodCravingState = {
  active: boolean;
  foodId: string | null;
  displayName: string | null;
  intensityMm: number;
  startedAtSimMin: number | null;
  expiresAtSimMin: number | null;
  cooldownUntilSimMin: number;
  hungryStreakMin: number;
  episodeCount: number;
  lastFoodId: string | null;
  recentFoodIds: string[];
};

export type RewardSensationEntry = {
  intensityMm: number;
  contextText: string;
};

export type RewardState = {
  wantingMm: number;
  hedonicMm: number;
  satietyMm: number;
  foodCraving: FoodCravingState;
  sensations?: {
    foodCraving: RewardSensationEntry;
  };
};

type IO = {
  read(id: 'reward'): Readonly<Partial<RewardState>> | undefined;
  read(id: 'sexualResponse'): Readonly<{
    arousalMm?: unknown;
    lastOrgasmAtSimMin?: unknown;
  }> | undefined;
  read(id: 'ovaries'): unknown;
  read(id: 'testes'): unknown;
  read(id: 'pituitary'): Readonly<{ prolactinNgMl?: unknown; oxytocinPgMl?: unknown }> | undefined;
  read(id: 'physicalActivity'): Readonly<{ remainingExerciseMin?: unknown; intensity?: unknown }> | undefined;
  read(id: 'autonomic'): Readonly<{ sympatheticMm?: unknown }> | undefined;
  read(id: 'duodenum'): Readonly<{ nutrientExposure?: unknown }> | undefined;
  read(id: 'stomachGhrelin'): Readonly<{ relativeConcentration?: unknown }> | undefined;
  read(id: 'adrenal'): Readonly<{ cortisolNmolL?: unknown }> | undefined;
  read(id: 'energyBalance'): Readonly<{ leptinRelative?: unknown }> | null | undefined;
  read(id: 'interoception'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'bladder' | 'colon' | 'blood' | 'mammaryGlands'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'uterus'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'pineal'): Readonly<{ melatoninRelative?: unknown }> | undefined;
  read(id: 'sleep'): Readonly<{
    sleeping?: unknown;
    sleepStage?: unknown;
    sleepPressureMm?: unknown;
    sleepDurationMin?: unknown;
  }> | undefined;
  readonly actions: readonly Readonly<{
    type?: unknown;
    reason?: unknown;
    startle?: unknown;
    intensity?: unknown;
    durationMin?: unknown;
    volumeMl?: unknown;
    energyKcal?: unknown;
    carbohydrateG?: unknown;
    fatG?: unknown;
    fatGSource?: unknown;
    mealKind?: unknown;
    recordedNutrition?: unknown;
  }>[];
  readonly dt: number;
  readonly simulatedSeconds: number;
  write(next: RewardState): void;
};

const PARAMS = loadParameters(new URL('./reward.parameters.json', import.meta.url));
const basalWantingMm = requireParameter(PARAMS, 'reward.basalWantingMm');
const basalHedonicMm = requireParameter(PARAMS, 'reward.basalHedonicMm');
const sexWantingGain = requireParameter(PARAMS, 'reward.sexWantingGain');
const ghrelinWantingGainMm = requireParameter(PARAMS, 'reward.ghrelinWantingGainMm');
const orgasmHedonicBoostMm = requireParameter(PARAMS, 'reward.orgasmHedonicBoostMm');
const orgasmSatietyBoostMm = requireParameter(PARAMS, 'reward.orgasmSatietyBoostMm');
const exerciseHedonicGainMm = requireParameter(PARAMS, 'reward.exerciseHedonicGainMm');
const mealHedonicGainMm = requireParameter(PARAMS, 'reward.mealHedonicGainMm');
const mealSatietyGainMm = requireParameter(PARAMS, 'reward.mealSatietyGainMm');
const oxytocinHedonicGainMmPerPgMl = requireParameter(PARAMS, 'reward.oxytocinHedonicGainMmPerPgMl');
const stressSuppressionGain = requireParameter(PARAMS, 'reward.stressSuppressionGain');
const wantingHalfTimeMin = requireParameter(PARAMS, 'reward.wantingHalfTimeMin');
const hedonicHalfTimeMin = requireParameter(PARAMS, 'reward.hedonicHalfTimeMin');
const satietyHalfTimeMin = requireParameter(PARAMS, 'reward.satietyHalfTimeMin');
const cravingOnsetHungerMm = requireParameter(PARAMS, 'reward.cravingOnsetHungerMm');
const cravingResetHungerMm = requireParameter(PARAMS, 'reward.cravingResetHungerMm');
const cravingMinHungryDurationMin = requireParameter(PARAMS, 'reward.cravingMinHungryDurationMin');
const cravingMaxSatietyMm = requireParameter(PARAMS, 'reward.cravingMaxSatietyMm');
const cravingMaxDuodenumExposure = requireParameter(PARAMS, 'reward.cravingMaxDuodenumExposure');
const cravingReliefIntakeKcal = requireParameter(PARAMS, 'reward.cravingReliefIntakeKcal');
const cravingDurationMin = requireParameter(PARAMS, 'reward.cravingDurationMin');
const cravingCooldownMin = requireParameter(PARAMS, 'reward.cravingCooldownMin');
const cravingBaseIntensityMm = requireParameter(PARAMS, 'reward.cravingBaseIntensityMm');
const cravingPeakIntensityMm = requireParameter(PARAMS, 'reward.cravingPeakIntensityMm');
const cravingFavoriteWeight = requireParameter(PARAMS, 'reward.cravingFavoriteWeight');
const cravingFamiliarWeight = requireParameter(PARAMS, 'reward.cravingFamiliarWeight');

function requireNonNegativeParameter(parameterId: string): number {
  const value = requireParameter(PARAMS, parameterId);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Parameter ${parameterId} must be a finite non-negative number`);
  }
  return value;
}

const leptinMealSatietyGainMm = requireNonNegativeParameter('reward.leptinMealSatietyGainMm');
const leptinMealHedonicSuppressionGainMm = requireNonNegativeParameter('reward.leptinMealHedonicSuppressionGainMm');

const REFERENCE_CORTISOL_NMOL_L = 180;
const MAX_RECENT_FOOD_IDS = 12;

function createDefaultFoodCraving(): FoodCravingState {
  return {
    active: false,
    foodId: null,
    displayName: null,
    intensityMm: 0,
    startedAtSimMin: null,
    expiresAtSimMin: null,
    cooldownUntilSimMin: 0,
    hungryStreakMin: 0,
    episodeCount: 0,
    lastFoodId: null,
    recentFoodIds: [],
  };
}

export const initialState: RewardState = {
  wantingMm: basalWantingMm,
  hedonicMm: basalHedonicMm,
  satietyMm: 0,
  foodCraving: createDefaultFoodCraving(),
};

export const fields = {
  wantingMm: { unit: 'mm', mode: 'absolute' },
  hedonicMm: { unit: 'mm', mode: 'absolute' },
  satietyMm: { unit: 'mm', mode: 'absolute' },
  foodCraving: { unit: 'record', mode: 'absolute' },
};

export const reads = {
  fields: [
    { source: 'energyBalance.leptinRelative', unit: '1', optionalPart: true, optionalField: true, fallback: null },
  ],
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNegIntOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function approach(current: number, target: number, dtMin: number, halfTimeMin: number): number {
  if (dtMin <= 0 || halfTimeMin <= 0) return dtMin <= 0 ? current : target;
  return target + (current - target) * 2 ** (-dtMin / halfTimeMin);
}

function normalizeRecentFoodIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry === 'string' && isCatalogItemId(entry) && !seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
      if (out.length >= MAX_RECENT_FOOD_IDS) break;
    }
  }
  return out;
}

function normalizeFoodCraving(raw: unknown): FoodCravingState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultFoodCraving();
  }
  const src = raw as Record<string, unknown>;
  const rawFoodId = typeof src.foodId === 'string' && isCatalogItemId(src.foodId) ? src.foodId : null;
  const resolvedDisplay = rawFoodId
    ? (typeof src.displayName === 'string' && src.displayName.trim()
      ? src.displayName.trim()
      : getFoodDisplayName(rawFoodId))
    : null;
  const active = src.active === true && rawFoodId !== null && resolvedDisplay !== null;
  const lastFoodId = typeof src.lastFoodId === 'string' && isCatalogItemId(src.lastFoodId) ? src.lastFoodId : null;
  return {
    active,
    foodId: active ? rawFoodId : null,
    displayName: active ? resolvedDisplay : null,
    intensityMm: active ? clamp(finiteOr(src.intensityMm, cravingBaseIntensityMm), 0, 84) : 0,
    startedAtSimMin: active && typeof src.startedAtSimMin === 'number' && Number.isFinite(src.startedAtSimMin)
      ? Math.max(0, src.startedAtSimMin)
      : null,
    expiresAtSimMin: active && typeof src.expiresAtSimMin === 'number' && Number.isFinite(src.expiresAtSimMin)
      ? Math.max(0, src.expiresAtSimMin)
      : null,
    cooldownUntilSimMin: Math.max(0, finiteOr(src.cooldownUntilSimMin, 0)),
    hungryStreakMin: Math.max(0, finiteOr(src.hungryStreakMin, 0)),
    episodeCount: nonNegIntOr(src.episodeCount, 0),
    lastFoodId,
    recentFoodIds: normalizeRecentFoodIds(src.recentFoodIds),
  };
}

function computeCravingIntensityMm(hungerMm: number): number {
  const base = clamp(cravingBaseIntensityMm, 40, 84);
  const peak = clamp(Math.max(base, cravingPeakIntensityMm), base, 84);
  const frac = clamp((hungerMm - cravingOnsetHungerMm) / Math.max(1, 70 - cravingOnsetHungerMm), 0, 1);
  return Number((base + (peak - base) * frac).toFixed(2));
}

function fnv1a32(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function pickCravingCandidate({
  episodeNumber,
  currentSimMin,
  lastFoodId,
  favoriteFoodIds,
  recentFoodIds,
}: {
  episodeNumber: number;
  currentSimMin: number;
  lastFoodId: string | null;
  favoriteFoodIds: readonly string[];
  recentFoodIds: readonly string[];
}) {
  const candidates = listHighCalorieCravingCandidates();
  if (candidates.length === 0) return null;

  const favoriteSet = new Set(favoriteFoodIds);
  const recentSet = new Set(recentFoodIds);
  const favW = Math.max(1, cravingFavoriteWeight);
  const famW = Math.max(1, cravingFamiliarWeight);

  const weighted = candidates.map((candidate) => {
    const isFav = favoriteSet.has(candidate.id);
    const isFam = recentSet.has(candidate.id);
    let weight = 1;
    if (isFav && isFam) weight = favW + famW - 1;
    else if (isFav) weight = favW;
    else if (isFam) weight = famW;
    if (candidates.length > 1 && candidate.id === lastFoodId) {
      weight *= 0.25;
    }
    return { candidate, weight };
  });

  const totalWeight = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  const seed = `${episodeNumber}|${Math.floor(currentSimMin)}|${lastFoodId ?? ''}|${[...favoriteFoodIds].sort().join(',')}|${recentFoodIds.join(',')}`;
  const threshold = (fnv1a32(seed) / 4294967296) * totalWeight;

  let cumulative = 0;
  for (const entry of weighted) {
    cumulative += entry.weight;
    if (threshold < cumulative) return entry.candidate;
  }
  return weighted[weighted.length - 1].candidate;
}

function buildCravingContextText(foodId: string, displayName: string): string {
  const candidate = listHighCalorieCravingCandidates().find((entry) => entry.id === foodId);
  if (candidate?.actionType === 'drink') {
    return `脑海里突然冒出${displayName}的甜香，嘴里一阵发馋，特别想喝${displayName}。`;
  }
  return `脑海里突然冒出${displayName}的香味，心里一阵发馋，特别想吃${displayName}。`;
}

function withCravingSensation(
  wantingMm: number,
  hedonicMm: number,
  satietyMm: number,
  foodCraving: FoodCravingState,
): RewardState {
  if (foodCraving.active && foodCraving.foodId && foodCraving.displayName) {
    return {
      wantingMm,
      hedonicMm,
      satietyMm,
      foodCraving,
      sensations: {
        foodCraving: {
          intensityMm: clamp(foodCraving.intensityMm, 0, 84),
          contextText: buildCravingContextText(foodCraving.foodId, foodCraving.displayName),
        },
      },
    };
  }
  return { wantingMm, hedonicMm, satietyMm, foodCraving };
}

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const prevWanting = clamp(finiteOr(prev?.wantingMm, basalWantingMm), 0, 100);
  const prevHedonic = clamp(finiteOr(prev?.hedonicMm, basalHedonicMm), 0, 100);
  const prevSatiety = clamp(finiteOr(prev?.satietyMm, 0), 0, 100);
  const prevCraving = normalizeFoodCraving(prev?.foodCraving);
  const dtMin = Math.max(0, finiteOr(io.dt, 60) / 60);
  const nsfwSexualEnabled = getNsfwSexualSetting() !== false;
  const nsfwLactationEnabled = getNsfwLactationSetting() !== false;

  const sleep = io.read('sleep');
  const prevSleeping = sleep?.sleeping === true;
  const sleepStage = !prevSleeping
    ? 'awake'
    : sleep?.sleepStage === 'deep' || sleep?.sleepStage === 'rem'
      ? sleep.sleepStage
      : 'light';
  const pineal = sleep === undefined ? undefined : io.read('pineal');
  const transition = sleep === undefined
    ? { sleeping: false, wakeEvent: 'none' as const }
    : evaluateSleepTransition(io, {
      prevSleeping,
      sleepStage,
      sleepPressureMm: sleep.sleepPressureMm,
      sleepDurationMin: sleep.sleepDurationMin,
      pinealMelatoninRelative: pineal?.melatoninRelative,
      hasPineal: pineal !== undefined,
      dtMin,
      nsfwSexualEnabled,
      nsfwLactationEnabled,
    });
  const sleeping = transition.sleeping;
  const sexual = io.read('sexualResponse');
  const ovaries = io.read('ovaries');
  const testes = io.read('testes');
  const pituitary = io.read('pituitary');

  const releaseInfo = evaluateSexualRelease({
    prevSexual: sexual,
    ovaries,
    testes,
    pituitary,
    actions: io.actions ?? [],
    simulatedSeconds: io.simulatedSeconds,
  });
  const releasedThisRound = nsfwSexualEnabled && !sleeping && releaseInfo.released;

  const arousalMm = nsfwSexualEnabled ? clamp(finiteOr(sexual?.arousalMm, 0), 0, 100) : 0;
  const prolactinNgMl = Math.max(0, finiteOr(pituitary?.prolactinNgMl, 8));
  const oxytocinPgMl = Math.max(0, finiteOr(pituitary?.oxytocinPgMl, 2));

  const activity = io.read('physicalActivity');
  const remainingExerciseMin = Math.max(0, finiteOr(activity?.remainingExerciseMin, 0));
  const intensity = clamp(finiteOr(activity?.intensity, 0), 0, 1);
  const moderateExerciseDrive = !sleeping
    && remainingExerciseMin > 0
    && intensity >= 0.4
    && intensity <= 0.88
    ? 1
    : 0;

  const duodenumExposure = Math.max(0, finiteOr(io.read('duodenum')?.nutrientExposure, 0));
  const mealDrive = clamp(duodenumExposure / 8, 0, 1);
  const ghrelinRel = Math.max(0, finiteOr(io.read('stomachGhrelin')?.relativeConcentration, 1));

  const cortisolNmolL = Math.max(0, finiteOr(io.read('adrenal')?.cortisolNmolL, REFERENCE_CORTISOL_NMOL_L));
  const cortisolStressMm = clamp((cortisolNmolL / REFERENCE_CORTISOL_NMOL_L - 1.3) * 50, 0, 100);
  const interoception = io.read('interoception');
  const painMm = Math.max(
    clamp(finiteOr(interoception?.discomfort, 0), 0, 100),
    clamp(finiteOr(io.read('uterus')?.crampMm, 0), 0, 100),
  );
  const stressPenalty = stressSuppressionGain * Math.max(cortisolStressMm, painMm);

  const oxytocinBonus = nsfwSexualEnabled ? oxytocinHedonicGainMmPerPgMl * Math.max(0, oxytocinPgMl - 2) : 0;
  const prlSatietyHold = (nsfwSexualEnabled || nsfwLactationEnabled)
    ? clamp((prolactinNgMl - 12) * 1.5, 0, 45)
    : 0;

  const rawLeptinRelative = io.read('energyBalance')?.leptinRelative;
  const leptinDelta = typeof rawLeptinRelative === 'number'
    && Number.isFinite(rawLeptinRelative)
    && rawLeptinRelative >= 0
    ? rawLeptinRelative - 1
    : 0;
  const effectiveMealHedonicGainMm = Math.max(
    0,
    mealHedonicGainMm - leptinMealHedonicSuppressionGainMm * leptinDelta,
  );
  const effectiveMealSatietyGainMm = Math.max(
    0,
    mealSatietyGainMm + leptinMealSatietyGainMm * leptinDelta,
  );

  const hedonicTarget = sleeping
    ? basalHedonicMm
    : clamp(
      basalHedonicMm
        + effectiveMealHedonicGainMm * mealDrive
        + exerciseHedonicGainMm * moderateExerciseDrive
        + oxytocinBonus
        - 0.5 * stressPenalty,
      0,
      100,
    );
  const satietyTarget = clamp(effectiveMealSatietyGainMm * mealDrive + prlSatietyHold, 0, 100);

  const hedonicMm = releasedThisRound
    ? clamp(Math.max(prevHedonic, basalHedonicMm + orgasmHedonicBoostMm), 0, 100)
    : clamp(approach(prevHedonic, hedonicTarget, dtMin, hedonicHalfTimeMin), 0, 100);

  const satietyMm = releasedThisRound
    ? clamp(Math.max(prevSatiety, orgasmSatietyBoostMm), 0, 100)
    : clamp(approach(prevSatiety, satietyTarget, dtMin, satietyHalfTimeMin), 0, 100);

  const wantingTarget = sleeping
    ? 0
    : clamp(
      basalWantingMm
        + (nsfwSexualEnabled ? sexWantingGain * arousalMm : 0)
        + ghrelinWantingGainMm * Math.max(0, ghrelinRel - 1)
        - 0.55 * satietyMm
        - 0.6 * stressPenalty,
      0,
      100,
    );
  const wantingMm = clamp(approach(prevWanting, wantingTarget, dtMin, wantingHalfTimeMin), 0, 100);

  if (dtMin <= 0) {
    io.write(withCravingSensation(wantingMm, hedonicMm, satietyMm, prevCraving));
    return;
  }

  let roundIntakeKcal = 0;
  let nextRecentFoodIds = [...prevCraving.recentFoodIds];
  for (const action of io.actions ?? []) {
    if (action?.type !== 'eat' && action?.type !== 'drink') continue;
    const payload = readIntakePayload(action as Parameters<typeof readIntakePayload>[0]);
    if (typeof payload !== 'string') {
      roundIntakeKcal += payload.energyKcal;
    }
    const recorded = readRecordedNutrition(action as Parameters<typeof readRecordedNutrition>[0]);
    if (recorded?.source === 'catalog' && typeof recorded.presetId === 'string' && isCatalogItemId(recorded.presetId)) {
      nextRecentFoodIds = [
        recorded.presetId,
        ...nextRecentFoodIds.filter((existing) => existing !== recorded.presetId),
      ].slice(0, MAX_RECENT_FOOD_IDS);
    }
  }

  const hungerMm = clamp(finiteOr(interoception?.hunger, 50), 0, 100);
  const currentSimMin = Math.max(0, finiteOr(io.simulatedSeconds, 0) / 60);
  const hadCaloricRelief = roundIntakeKcal >= cravingReliefIntakeKcal;
  const satiatedOrFed = hadCaloricRelief
    || satietyMm >= cravingMaxSatietyMm
    || duodenumExposure >= cravingMaxDuodenumExposure;
  const stillHungryEnough = !sleeping && !satiatedOrFed && hungerMm >= cravingResetHungerMm;
  const qualifiesForTrigger = !sleeping && !satiatedOrFed && hungerMm >= cravingOnsetHungerMm;

  let nextCraving: FoodCravingState = {
    ...prevCraving,
    recentFoodIds: nextRecentFoodIds,
  };

  if (prevCraving.active) {
    const expired = prevCraving.expiresAtSimMin !== null && currentSimMin >= prevCraving.expiresAtSimMin;
    if (!stillHungryEnough || expired) {
      nextCraving = {
        ...nextCraving,
        active: false,
        foodId: null,
        displayName: null,
        intensityMm: 0,
        startedAtSimMin: null,
        expiresAtSimMin: null,
        cooldownUntilSimMin: Math.max(prevCraving.cooldownUntilSimMin, currentSimMin + cravingCooldownMin),
        hungryStreakMin: !stillHungryEnough ? 0 : prevCraving.hungryStreakMin,
      };
    } else {
      nextCraving = {
        ...nextCraving,
        intensityMm: computeCravingIntensityMm(hungerMm),
      };
    }
  } else {
    let hungryStreakMin = prevCraving.hungryStreakMin;
    if (qualifiesForTrigger) {
      hungryStreakMin += dtMin;
    } else if (!stillHungryEnough) {
      hungryStreakMin = 0;
    }
    nextCraving.hungryStreakMin = hungryStreakMin;

    if (
      qualifiesForTrigger
      && hungryStreakMin >= cravingMinHungryDurationMin
      && currentSimMin >= prevCraving.cooldownUntilSimMin
    ) {
      const favoriteFoodIds = getProfileFavoriteFoodIds();
      const picked = pickCravingCandidate({
        episodeNumber: prevCraving.episodeCount + 1,
        currentSimMin,
        lastFoodId: prevCraving.lastFoodId,
        favoriteFoodIds,
        recentFoodIds: nextRecentFoodIds,
      });
      if (picked) {
        nextCraving = {
          ...nextCraving,
          active: true,
          foodId: picked.id,
          displayName: picked.displayName,
          intensityMm: computeCravingIntensityMm(hungerMm),
          startedAtSimMin: currentSimMin,
          expiresAtSimMin: currentSimMin + cravingDurationMin,
          episodeCount: prevCraving.episodeCount + 1,
          lastFoodId: picked.id,
        };
      }
    }
  }

  io.write(withCravingSensation(wantingMm, hedonicMm, satietyMm, nextCraving));
}
