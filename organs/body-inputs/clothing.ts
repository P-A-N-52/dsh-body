/*
 * 衣物部位（clothing）：单件衣物实例的穿脱、分区含水、晾晒干燥、洗衣与污染/异味状态
 * 管理；部位 `clothing` 的唯一写者。动作 `wear_layer` / `remove_layer` / `wardrobe` 见
 * `docs/gateway-and-scripts.md`；面料模板与含水账本在 `lib/wardrobe.js`，占槽词表校验
 * 同处完成；占槽占用、跨槽冲突与由内到外穿着顺序的即时派生在 `lib/wardrobe-slots.js`
 * （wearConflicts/wornInZone），三个穿入入口先检查后写，汗液转移按该顺序逐件结算。
 * `wear_layer`/`remove_layer` 与 `wardrobe` 的实例穿脱共用 applyInstanceWear/
 * applyInstanceRemoval（占槽拒绝、洗澡打断、晾晒目标与最后一件热层移除），
 * 旧 layerId 路径保留原语义；heartbeat 沿轮初快照按汗→雨→污染→干燥→动作→通知
 * 的顺序分阶段提交一次完整写回。
 * 头足配件含水位置（head/feet）与七区皮肤分区严格分开，不接收皮肤汗液。
 *
 * v0.3 双向暴露（design，参数见 clothing.parameters.json 的 clothing.exposure.* 与
 * moistureConfig.exposure）：汗水按逐区有限通量由内向外转移（未饱和层折返皮肤汗池、
 * 饱和层渗透外层；显式 0 的 transferFractionPerMin 为不透层、截断向外渗透，映射中
 * 未列出的层则跳过不参与链条）；户外露天雨水由外向内逐层渗入、同一分区只按雨强计
 * 一次输入；户外尘埃沉积在逐区最外层；皮脂皮屑按 design 速率转移到最内层。单件
 * `soil`（dust/sebum/flakes/sweatResidue，克）与 `odor`（0–1 无量纲 design 代理，由
 * 污染×含湿×时间积分驱动）随实例；汗渍只在水汗转入衣物的一刻入账一次，蒸发不重复
 * 记账。**兼容边界**：显式 moistureConfig 不含 exposure 键时维持冻结旧式定量回放
 * （数值逐位不变）；旧档缺 soil 键的实例保持 odor:null 且永不回溯获得土壤账。
 * 设计模式的显式 0 参数照实生效（如 transferFractionPerMin:0 = 不透）。
 *
 * 证据块（详见 `organs/body-inputs/references/notes/`）：
 * - SRC-MUNK-2001 / munk-2001（摘要与 DTU Orbit 书目）支撑把潮湿时长拆分为
 *   `wetDurationMin`、`sweatyWetDurationMin`（待洗汗湿）与 `rinseWetDurationMin`（洗后清水湿）
 *   三类分别记录，以及「潮湿只是异味风险条件、已洗清水湿与待洗汗湿必须分开、不存在
 *   统一发臭阈值或可登记的异味增长曲线」的边界：v0.3 的 `odor` 因此是无实测标定的
 *   **design 代理**（污染×含湿×时间积分），不冒充感官评分；皮肤侧 `skinSurface.odor`
 *   仍保持 `null`（未知），不建模皮肤气味。
 * - SRC-ISO-9920-2007 / iso-9920-2007 仅作保暖层兼容接口与术语参考；本仓未持有标准附表，
 *   单品设计热阻由 thermoregulation 消费，和衣物水账分别结算。
 * - SRC-FILINGERI-2015，../human-organs/skin/references/notes/filingeri-2015.md，Results
 *   (Perceptual Parameters) 支撑运动时衣物贴离对湿感的影响；提示节流为 policy。
 * - SRC-RACCUGLIA-2018 / raccuglia-2018（Table 1、Fig. 5–7、Table 2–3 转述摘录）仅作
 *   棉/涤分区留汗与全身失汗的独立对照目标，不支撑任何写入参数：不分母混算（BSA vs 布
 *   面积）、不外推通用材质留汗比例、不做混纺插值；晾晒干燥速率凡无标定来源时按
 *   `uncalibrated_unknown` 处理，不虚构干燥时长、湿度倍率或异味阈值。
 * 其余衣物模板、占槽细层次序、分区分配、暴露通量系数与洗护参数均为 design / policy。
 */
import { validateBedAcEnvironmentAction } from '../../lib/bed-ac.js';
import {
  cascadeAbsorb,
  DEFAULT_DRYING_MAX_WIND_MULTIPLIER,
  DEFAULT_DRYING_WIND_GAIN_PER_MS,
  DEFAULT_EXPOSURE_ZONE_AREA_M2,
  DEFAULT_EXPOSURE_ZONE_WEIGHTS,
  DEFAULT_SHELTERED_WIND_MULTIPLIER,
  DEFAULT_WIND_10M_TO_LOCAL_FACTOR,
  dustDepositG,
  exposureDryingFraction,
  resolveEffectiveLocalWindMs,
  skinSoilTransferG,
  stepOdor,
  sweatTransferStep,
  windDryingMultiplier,
} from '../../lib/garment-exposure.js';
import { getNumericParameterOverride, loadParameters, requireParameter } from '../../lib/parameters.js';
import {
  cloneShowerState,
  createDefaultShowerState,
  resolveShowerZones,
  validateShowerWardrobeAction,
} from '../../lib/shower.js';
import {
  GARMENT_ACCESSORY_ZONES,
  GARMENT_DRYING_CONTEXTS,
  GARMENT_LOCATIONS,
  GARMENT_ZONES,
  cloneZoneWater,
  createEmptyZoneWater,
  createGarmentInstance,
  deductWaterProportionally,
  getGarmentTemplate,
  getWardrobePackSpec,
  normalizeGarmentInstance,
  totalWaterInZone,
} from '../../lib/wardrobe.js';
import { wearConflicts, wornByZone } from '../../lib/wardrobe-slots.js';
import { advanceWearCue, wearingFeel } from '../../lib/wearing-feel.js';
import { resolveIndoorClimate } from './climate.ts';

export const id = 'clothing';
export const actionTypes = ['wear_layer', 'remove_layer', 'wardrobe'];

type ZoneWater = {
  sweatG: number;
  rinseG: number;
  otherG: number;
};

type DryingContext = 'indoor' | 'outdoor_sheltered' | 'outdoor_exposed' | null;
type DryingRateStatus = 'not_drying' | 'explicit_design_rate' | 'uncalibrated_unknown' | 'paused_rain_exposure';

type GarmentSoil = {
  dust: number;
  sebum: number;
  flakes: number;
  sweatResidue: number;
};

type GarmentInstance = {
  instanceId: string;
  templateId: string;
  label: string;
  location: 'stored' | 'worn' | 'laundry' | 'drying';
  cleanliness: 'clean' | 'worn_clean' | 'sweaty' | 'soiled' | 'washed_wet';
  dryingContext: DryingContext;
  dryingRateStatus: DryingRateStatus;
  wetDurationMin: number;
  sweatyWetDurationMin: number;
  rinseWetDurationMin: number;
  zoneWaterG: Record<string, ZoneWater>;
  // 旧档缺 soil 键的实例没有这两个字段（odor 恒 null，见 normalizeGarmentInstance）。
  soil?: GarmentSoil;
  odor: number | null;
  odorWetIntegralGMin?: number;
};

type MoistureLedger = {
  sweatInG: number;
  sweatUncoveredG: number;
  sweatEvaporatedG: number;
  sweatToClothingG: number;
  sweatClearedG: number;
  rinseAddedToSkinG: number;
  rinseRemovedFromSkinG: number;
  rinseAddedToGarmentG: number;
  rainAddedToGarmentG: number;
  garmentRinseClearedG: number;
  garmentOtherClearedG: number;
  garmentEvaporatedG: number;
  garmentSweatEvaporatedG: number;
  garmentRinseEvaporatedG: number;
  garmentOtherEvaporatedG: number;
  // v0.3 新增键：雨输入/到皮肤/丢失（设计模式）、皮肤外部水清除、四类土壤入账与洗除。
  rainInputG: number;
  rainToSkinG: number;
  rainLostG: number;
  skinOtherClearedG: number;
  skinOtherEvaporatedG: number;
  soilSebumInG: number;
  soilFlakesInG: number;
  soilDustInG: number;
  soilResidueInG: number;
  soilSebumClearedG: number;
  soilFlakesClearedG: number;
  soilDustClearedG: number;
  soilSweatResidueClearedG: number;
};

type DesignDryingRates = {
  status: 'design';
  indoor: number | Record<string, number> | null;
  outdoor_sheltered: number | Record<string, number> | null;
  outdoor_exposed: number | Record<string, number> | null;
};

type DesignRainCatch = {
  status: 'design';
  rateGPerMmPerMin: number;
};

type ExposureConfig = {
  transferFractionPerMin: number | Record<string, number>;
  absorptionFraction: number | Record<string, number>;
  passOnFraction: number;
  designSaturationCapacityGPerM2: number | Record<string, number>;
  saturationCapacityGPerM2: Record<string, number> | null;
  skinSweatEvaporationFractionPerMin: number;
  boundaryEvaporationFraction: number;
  rainCatchGPerMmPerMin: number;
  garmentEvaporationRateGPerMin: number | Record<string, number> | null;
  // 归一化后的分区权重/面积写回 exposure 自身，保证存档轮次间再归一化逐位一致；
  // 用户输入时这两个键也只从 exposure 内读取（顶层 moistureConfig 的同名键属冻结
  // 旧式定量回放路径）。
  zoneWeights: Record<string, number>;
  zoneAreaM2: Record<string, number>;
};

type MoistureConfig = {
  coveredBodyAreaFraction: number;
  zoneWeights: Record<string, number>;
  zoneAreaM2: Record<string, number> | null;
  skinEvaporationFraction: number;
  skinToGarmentTransferFraction: number | Record<string, number> | null;
  garmentEvaporationRateGPerMin: number | Record<string, number> | null;
  dryingRatesGPerMin: DesignDryingRates | null;
  outdoorRainCatchGPerMmPerMin: DesignRainCatch | null;
  // 存在即进入 v0.3 设计模式；缺省键（缺/undefined/null）并入 design 默认，显式 0 照实生效。
  // 无此键的显式配置维持冻结旧式定量回放。
  exposure?: ExposureConfig;
};

type ShowerEndReason =
  | 'manual_stop'
  | 'interrupted_sleep'
  | 'interrupted_bed'
  | 'interrupted_outdoor'
  | 'interrupted_exercise'
  | 'interrupted_wear';

type ShowerState = {
  active: boolean;
  startedAtSimSec: number | null;
  endedAtSimSec: number | null;
  elapsedMin: number;
  endReason: ShowerEndReason | null;
  skinWet: boolean;
  wetZones: string[];
};

type ClothingState = {
  wornLayerIds: string[];
  wardrobe: Record<string, GarmentInstance>;
  skinSurface: {
    zones: Record<string, ZoneWater>;
    odor: null;
  };
  moistureLedger: MoistureLedger;
  moistureConfig: MoistureConfig | null;
  wearCue: Record<string, unknown> | null;
  shower: ShowerState;
};

function emptyLedger(): MoistureLedger {
  return {
    sweatInG: 0,
    sweatUncoveredG: 0,
    sweatEvaporatedG: 0,
    sweatToClothingG: 0,
    sweatClearedG: 0,
    rinseAddedToSkinG: 0,
    rinseRemovedFromSkinG: 0,
    rinseAddedToGarmentG: 0,
    rainAddedToGarmentG: 0,
    garmentRinseClearedG: 0,
    garmentOtherClearedG: 0,
    garmentEvaporatedG: 0,
    garmentSweatEvaporatedG: 0,
    garmentRinseEvaporatedG: 0,
    garmentOtherEvaporatedG: 0,
    rainInputG: 0,
    rainToSkinG: 0,
    rainLostG: 0,
    skinOtherClearedG: 0,
    skinOtherEvaporatedG: 0,
    soilSebumInG: 0,
    soilFlakesInG: 0,
    soilDustInG: 0,
    soilResidueInG: 0,
    soilSebumClearedG: 0,
    soilFlakesClearedG: 0,
    soilDustClearedG: 0,
    soilSweatResidueClearedG: 0,
  };
}

export const initialState: ClothingState = {
  wornLayerIds: [],
  wardrobe: {},
  skinSurface: {
    zones: {},
    odor: null,
  },
  moistureLedger: emptyLedger(),
  moistureConfig: null,
  wearCue: null,
  shower: createDefaultShowerState() as ShowerState,
};

export const fields = {
  wornLayerIds: { unit: 'layerId[]', mode: 'absolute' },
  wardrobe: { unit: 'record', mode: 'absolute' },
  skinSurface: { unit: 'record', mode: 'absolute' },
  moistureLedger: { unit: 'g', mode: 'absolute' },
  moistureConfig: { unit: 'record', mode: 'absolute' },
  wearCue: { unit: 'record', mode: 'absolute' },
  shower: { unit: 'record', mode: 'absolute' },
};

type ClimateSnapshot = {
  airTemperatureC?: unknown;
  relativeHumidityPct?: unknown;
  indoor?: Readonly<Record<string, unknown>> | null;
  outdoor?: Readonly<{
    temperature2mC?: unknown;
    relativeHumidity2mPct?: unknown;
    windSpeed10mMs?: unknown;
    precipitationMm?: unknown;
    stale?: unknown;
  }> | null;
  exposure?: Readonly<{
    environment?: unknown;
    rainSheltered?: unknown;
  }> | null;
  bed?: Readonly<{
    inBed?: unknown;
  }> | null;
};

type IO = {
  read(id: 'clothing'): Readonly<Partial<ClothingState>> | undefined;
  read(id: 'skin'): Readonly<{ sweatVolumeMl?: unknown }> | undefined;
  read(id: 'climate'): Readonly<ClimateSnapshot> | undefined;
  read(id: 'sleep'): Readonly<{ sleeping?: unknown }> | undefined;
  read(id: 'physicalActivity'): Readonly<{ intensity?: number; remainingExerciseMin?: number }> | undefined;
  readonly actions: readonly Readonly<Record<string, unknown>>[];
  readonly dt?: number;
  readonly simulatedSeconds?: number;
  readonly suppressNotifications?: boolean;
  readonly boundSessionId?: string | null;
  notify?(notification: { mode: 'context' | 'wake'; sessionId: string; text: string }): void;
  write(next: ClothingState): void;
};

const parameters = loadParameters(new URL('./clothing.parameters.json', import.meta.url));
const layers = new Map(['tshirt', 'jacket'].map((layerId) => {
  const evaporation = requireParameter(parameters, `clothing.${layerId}.evaporationMultiplier`);
  if (!Number.isFinite(evaporation) || evaporation < 0 || evaporation > 1) {
    throw new Error(`clothing.${layerId}: expected evaporation multiplier in [0, 1]`);
  }
  return [layerId, { evaporation }] as const;
}));

// 旧 v3 冻结文件缺新键时允许身体单独指定；未指定则停用对应功能。
function parameter(values: Record<string, unknown>, id: string): number | null {
  const value = values[id];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const override = getNumericParameterOverride(id);
  return override !== undefined ? override : null;
}

const exposureCoefficients = Object.freeze({
  sebumGPerM2Min: parameter(parameters, 'clothing.exposure.sebumGPerM2Min'),
  flakesGPerM2Min: parameter(parameters, 'clothing.exposure.flakesGPerM2Min'),
  skinContactFraction: parameter(parameters, 'clothing.exposure.skinContactFraction'),
  dustGPerM2Min: parameter(parameters, 'clothing.exposure.dustGPerM2Min'),
  dustShelteredMultiplier: parameter(parameters, 'clothing.exposure.dustShelteredMultiplier'),
  sweatResidueFraction: parameter(parameters, 'clothing.exposure.sweatResidueFraction'),
  rinseWetMultiplier: parameter(parameters, 'clothing.exposure.rinseWetMultiplier'),
  wetHalfG: parameter(parameters, 'clothing.exposure.wetHalfG'),
  sebumOdorWeight: parameter(parameters, 'clothing.exposure.sebumOdorWeight'),
  flakesOdorWeight: parameter(parameters, 'clothing.exposure.flakesOdorWeight'),
  odorHalfIntegralGMin: parameter(parameters, 'clothing.exposure.odorHalfIntegralGMin'),
  soiledThresholdG: parameter(parameters, 'clothing.exposure.soiledThresholdG'),
});
const exposureChemistryEnabled = Object.values(exposureCoefficients).every(value => value !== null);
const wearCueCooldownMin = parameter(parameters, 'clothing.wearCueCooldownMin');
const wearAdaptationMin = parameter(parameters, 'clothing.wearAdaptationMin') ?? 5;
const dryingWind10mToLocalFactor = parameter(parameters, 'clothing.drying.wind10mToLocalFactor') ?? DEFAULT_WIND_10M_TO_LOCAL_FACTOR;
const dryingShelteredWindMultiplier = parameter(parameters, 'clothing.drying.shelteredWindMultiplier') ?? DEFAULT_SHELTERED_WIND_MULTIPLIER;
const dryingWindGainPerMs = parameter(parameters, 'clothing.drying.windGainPerMs') ?? DEFAULT_DRYING_WIND_GAIN_PER_MS;
const dryingMaxWindMultiplier = parameter(parameters, 'clothing.drying.maxWindMultiplier') ?? DEFAULT_DRYING_MAX_WIND_MULTIPLIER;
if (wearAdaptationMin <= 0) throw new Error('clothing.wearAdaptationMin must be positive');
if (dryingWind10mToLocalFactor < 0 || dryingShelteredWindMultiplier < 0 || dryingWindGainPerMs < 0 || dryingMaxWindMultiplier < 1) {
  throw new Error('clothing.drying: wind conversion/gain must be nonnegative and maxWindMultiplier >= 1');
}
if (exposureChemistryEnabled && (Object.values(exposureCoefficients).some(value => value < 0)
  || exposureCoefficients.wetHalfG === 0 || exposureCoefficients.odorHalfIntegralGMin === 0)) {
  throw new Error('clothing.exposure: rates must be nonnegative and both odor scales must be positive');
}
if (wearCueCooldownMin !== null && wearCueCooldownMin < 0) throw new Error('clothing.wearCueCooldownMin must be nonnegative');

export function clothingMultipliers(wornLayerIds: readonly string[] = []) {
  let evaporationMultiplier = 1;
  for (const layerId of new Set(wornLayerIds)) {
    const layer = layers.get(layerId);
    if (!layer) continue;
    evaporationMultiplier *= layer.evaporation;
  }
  return { evaporationMultiplier };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeKey(value: unknown): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && !['__proto__', 'constructor', 'prototype'].includes(value.trim());
}

function finiteNonNeg(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function cloneLedger(raw: unknown): MoistureLedger {
  const base = emptyLedger();
  if (!isPlainRecord(raw)) return base;
  for (const key of Object.keys(base) as (keyof MoistureLedger)[]) {
    base[key] = finiteNonNeg(raw[key]);
  }
  return base;
}

function cloneSkinSurface(raw: unknown): ClothingState['skinSurface'] {
  const zones: Record<string, ZoneWater> = {};
  if (isPlainRecord(raw) && isPlainRecord(raw.zones)) {
    for (const zone of GARMENT_ZONES) {
      if (Object.hasOwn(raw.zones, zone)) {
        zones[zone] = cloneZoneWater(raw.zones[zone]);
      }
    }
  }
  return { zones, odor: null };
}

function cloneWardrobe(raw: unknown): Record<string, GarmentInstance> {
  const copy: Record<string, GarmentInstance> = {};
  if (!isPlainRecord(raw)) return copy;
  for (const [key, value] of Object.entries(raw)) {
    if (!isSafeKey(key)) continue;
    const normalized = normalizeGarmentInstance(value);
    if (normalized) copy[normalized.instanceId] = normalized as GarmentInstance;
  }
  return copy;
}

function normalizeRateOrMap(
  raw: unknown,
  { max = Infinity }: { max?: number } = {},
): number | Record<string, number> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= max) {
    return raw;
  }
  if (isPlainRecord(raw)) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (isSafeKey(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max) {
        out[k] = v;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  return null;
}

function normalizeDesignDryingRates(raw: unknown): DesignDryingRates | null {
  if (!isPlainRecord(raw) || raw.status !== 'design') return null;
  const indoor = normalizeRateOrMap(raw.indoor);
  const outdoorSheltered = normalizeRateOrMap(raw.outdoor_sheltered);
  const outdoorExposed = normalizeRateOrMap(raw.outdoor_exposed);
  if (indoor === null && outdoorSheltered === null && outdoorExposed === null) return null;
  return {
    status: 'design',
    indoor,
    outdoor_sheltered: outdoorSheltered,
    outdoor_exposed: outdoorExposed,
  };
}

function normalizeDesignRainCatch(raw: unknown): DesignRainCatch | null {
  if (!isPlainRecord(raw) || raw.status !== 'design') return null;
  const rate = raw.rateGPerMmPerMin;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return null;
  return { status: 'design', rateGPerMmPerMin: rate };
}

function isValidNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// v0.3 design 模式的逐键合并：键缺失/undefined/null 用 design 默认；显式数值（含 0）照实生效。
// 分数键超界（> max）按无效输入处理、回落默认——分数物理上不能大于 1，否则蒸发/通量会
// 超出来源池破坏守恒。
function mergeExposureScalar(raw: unknown, fallback: number, { max = Infinity }: { max?: number } = {}): number {
  return isValidNonNegativeNumber(raw) && raw <= max ? raw : fallback;
}

function mergeExposureRateOrMap(
  raw: unknown,
  fallback: number | Record<string, number> | null,
  { max = Infinity }: { max?: number } = {},
): number | Record<string, number> | null {
  if (raw === undefined || raw === null) return fallback;
  const normalized = normalizeRateOrMap(raw, { max });
  return normalized === null ? fallback : normalized;
}

function normalizeExposureConfig(rawExposure: unknown, base: {
  coveredBodyAreaFraction: number | null;
  garmentEvaporationRateGPerMin: number | Record<string, number> | null;
}): { exposure: ExposureConfig; coveredBodyAreaFraction: number; zoneWeights: Record<string, number>; zoneAreaM2: Record<string, number> } | null {
  if (!isPlainRecord(rawExposure)) return null;

  // 面积（含头/足配件位）与汗液分区权重（七区）的合并语义：键缺失/undefined/null
  // 或根本不是对象时并入全套 design 默认；一旦显式给出对象，就只有显式列出的分区
  // 参与（未列出的分区面积=0/权重=0），显式 0 照实生效。稀疏显式表不与默认表逐键
  // 叠加——否则「只给 chest」会被静默稀释成全身分布。归一化后的完整表写回
  // exposure 自身（见 normalizeMoistureConfig），保证轮初快照再归一化逐位一致。
  let zoneAreaM2: Record<string, number>;
  if (isPlainRecord(rawExposure.zoneAreaM2)) {
    zoneAreaM2 = {};
    for (const zone of [...GARMENT_ZONES, ...GARMENT_ACCESSORY_ZONES]) {
      const value = rawExposure.zoneAreaM2[zone];
      zoneAreaM2[zone] = isValidNonNegativeNumber(value) ? value : 0;
    }
  } else {
    zoneAreaM2 = { ...DEFAULT_EXPOSURE_ZONE_AREA_M2 };
  }

  let weightEntries: Record<string, number>;
  if (isPlainRecord(rawExposure.zoneWeights)) {
    weightEntries = {};
    for (const zone of GARMENT_ZONES) {
      const value = rawExposure.zoneWeights[zone];
      weightEntries[zone] = isValidNonNegativeNumber(value) ? value : 0;
    }
  } else {
    weightEntries = { ...DEFAULT_EXPOSURE_ZONE_WEIGHTS };
  }
  let weightSum = 0;
  for (const zone of GARMENT_ZONES) weightSum += weightEntries[zone];
  // 权重和为 0 的配置无法把覆盖汗量分配到任何分区（守恒无出口），视为无效配置。
  if (weightSum <= 0) return null;
  const zoneWeights: Record<string, number> = {};
  for (const zone of GARMENT_ZONES) zoneWeights[zone] = weightEntries[zone] / weightSum;

  const coveredBodyAreaFraction = mergeExposureScalar(
    rawExposure.coveredBodyAreaFraction, base.coveredBodyAreaFraction ?? 0.5, { max: 1 },
  );

  const saturationCapacityGPerM2 = isPlainRecord(rawExposure.saturationCapacityGPerM2)
    ? normalizeRateOrMap(rawExposure.saturationCapacityGPerM2)
    : null;

  return {
    exposure: {
      transferFractionPerMin: mergeExposureRateOrMap(rawExposure.transferFractionPerMin, 0.5, { max: 1 }) ?? 0.5,
      absorptionFraction: mergeExposureRateOrMap(rawExposure.absorptionFraction, 0.8, { max: 1 }) ?? 0.8,
      passOnFraction: mergeExposureScalar(rawExposure.passOnFraction, 0.6, { max: 1 }),
      designSaturationCapacityGPerM2: mergeExposureRateOrMap(rawExposure.designSaturationCapacityGPerM2, 300) ?? 300,
      saturationCapacityGPerM2: typeof saturationCapacityGPerM2 === 'object' ? saturationCapacityGPerM2 : null,
      skinSweatEvaporationFractionPerMin: mergeExposureScalar(rawExposure.skinSweatEvaporationFractionPerMin, 0.05, { max: 1 }),
      boundaryEvaporationFraction: mergeExposureScalar(rawExposure.boundaryEvaporationFraction, 0.5, { max: 1 }),
      rainCatchGPerMmPerMin: mergeExposureScalar(rawExposure.rainCatchGPerMmPerMin, 0.5),
      garmentEvaporationRateGPerMin: mergeExposureRateOrMap(
        rawExposure.garmentEvaporationRateGPerMin,
        base.garmentEvaporationRateGPerMin ?? 0.05,
      ),
      zoneWeights,
      zoneAreaM2,
    },
    coveredBodyAreaFraction,
    zoneWeights,
    zoneAreaM2,
  };
}

function normalizeMoistureConfig(raw: unknown): MoistureConfig | null {
  if (!isPlainRecord(raw)) return null;
  const covered = typeof raw.coveredBodyAreaFraction === 'number'
    && Number.isFinite(raw.coveredBodyAreaFraction)
    && raw.coveredBodyAreaFraction >= 0
    && raw.coveredBodyAreaFraction <= 1
    ? raw.coveredBodyAreaFraction
    : null;

  const zoneWeights: Record<string, number> = {};
  let weightSum = 0;
  if (isPlainRecord(raw.zoneWeights)) {
    for (const zone of GARMENT_ZONES) {
      const w = raw.zoneWeights[zone];
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
        zoneWeights[zone] = w;
        weightSum += w;
      }
    }
  }
  const dryingRatesGPerMin = normalizeDesignDryingRates(raw.dryingRatesGPerMin);
  const outdoorRainCatchGPerMmPerMin = normalizeDesignRainCatch(raw.outdoorRainCatchGPerMmPerMin);
  const garmentEvaporationRateGPerMin = normalizeRateOrMap(raw.garmentEvaporationRateGPerMin);

  const designMerge = raw.exposure !== undefined && raw.exposure !== null
    ? normalizeExposureConfig(raw.exposure, {
      coveredBodyAreaFraction: covered,
      garmentEvaporationRateGPerMin,
    })
    : null;

  // Allow pure drying-only explicit design configs without forcing sweat transfer config.
  const hasSweatConfig = covered !== null && weightSum > 0;
  if (!hasSweatConfig && dryingRatesGPerMin === null && garmentEvaporationRateGPerMin === null && outdoorRainCatchGPerMmPerMin === null && designMerge === null) {
    return null;
  }
  if (designMerge === null && weightSum > 0) {
    for (const zone of Object.keys(zoneWeights)) {
      zoneWeights[zone] /= weightSum;
    }
  }

  let zoneAreaM2: Record<string, number> | null = null;
  if (isPlainRecord(raw.zoneAreaM2)) {
    const areas: Record<string, number> = {};
    for (const zone of GARMENT_ZONES) {
      const a = raw.zoneAreaM2[zone];
      if (typeof a === 'number' && Number.isFinite(a) && a > 0) areas[zone] = a;
    }
    if (Object.keys(areas).length > 0) zoneAreaM2 = areas;
  }

  const skinEvap = typeof raw.skinEvaporationFraction === 'number'
    && Number.isFinite(raw.skinEvaporationFraction)
    && raw.skinEvaporationFraction >= 0
    && raw.skinEvaporationFraction <= 1
    ? raw.skinEvaporationFraction
    : 0;

  const normalized: MoistureConfig = {
    coveredBodyAreaFraction: designMerge !== null ? designMerge.coveredBodyAreaFraction : (covered ?? 0),
    zoneWeights: designMerge !== null ? designMerge.zoneWeights : zoneWeights,
    zoneAreaM2: designMerge !== null ? designMerge.zoneAreaM2 : zoneAreaM2,
    skinEvaporationFraction: skinEvap,
    skinToGarmentTransferFraction: normalizeRateOrMap(raw.skinToGarmentTransferFraction, { max: 1 }),
    garmentEvaporationRateGPerMin: designMerge !== null
      ? designMerge.exposure.garmentEvaporationRateGPerMin
      : garmentEvaporationRateGPerMin,
    dryingRatesGPerMin,
    outdoorRainCatchGPerMmPerMin,
  };
  if (designMerge !== null) normalized.exposure = designMerge.exposure;
  return normalized;
}

function resolveGarmentSetting(
  setting: number | Record<string, number> | null,
  garment: GarmentInstance,
): number | null {
  if (setting === null) return null;
  if (typeof setting === 'number') return setting;
  if (Object.hasOwn(setting, garment.instanceId)) return setting[garment.instanceId];
  if (Object.hasOwn(setting, garment.templateId)) return setting[garment.templateId];
  const tpl = getGarmentTemplate(garment.templateId);
  if (tpl && tpl.materials.length === 1 && Object.hasOwn(setting, tpl.materials[0].fiber)) {
    return setting[tpl.materials[0].fiber];
  }
  return null;
}

function zoneCapacityFor(garment: GarmentInstance, zone: string, config: MoistureConfig | null): number | null {
  const tpl = getGarmentTemplate(garment.templateId);
  const sat = tpl?.fabricSpecs?.saturationCapacityGPerM2?.value;
  const area = config?.zoneAreaM2?.[zone];
  if (typeof sat !== 'number' || !Number.isFinite(sat) || sat <= 0) return null;
  if (typeof area !== 'number' || !Number.isFinite(area) || area <= 0) return null;
  return sat * area;
}

// v0.3 设计模式容量：优先模板实测浸泡容量，其次显式逐模板/实例覆盖，最后未定标衣物
// 走 design 默认容量（非实测、可在 exposure.designSaturationCapacityGPerM2 调整；显式 0
// = 无容量）。冻结旧式模式不使用本函数（未标定衣物容量保持未知、不吸汗）。
function designZoneCapacityFor(garment: GarmentInstance, zone: string, config: MoistureConfig): number {
  const area = config.zoneAreaM2?.[zone];
  if (typeof area !== 'number' || !Number.isFinite(area) || area <= 0) return 0;
  const tpl = getGarmentTemplate(garment.templateId);
  const prior = tpl?.fabricSpecs?.saturationCapacityGPerM2?.value;
  if (typeof prior === 'number' && Number.isFinite(prior) && prior > 0) return prior * area;
  const exposure = config.exposure;
  if (!exposure) return 0;
  const explicit = resolveGarmentSetting(exposure.saturationCapacityGPerM2, garment);
  if (explicit !== null && explicit >= 0) return explicit * area;
  const fallback = resolveGarmentSetting(exposure.designSaturationCapacityGPerM2, garment);
  if (fallback !== null && fallback >= 0) return fallback * area;
  return 0;
}

function defaultRemovalLocation(garment: GarmentInstance): 'stored' | 'laundry' | 'drying' {
  if (garment.cleanliness === 'washed_wet') return 'drying';
  if (garment.cleanliness === 'sweaty' || garment.cleanliness === 'soiled') return 'laundry';
  return 'stored';
}

function hasOtherWornWithLayer(
  wardrobe: Record<string, GarmentInstance>,
  excludeId: string,
  thermalLayerId: string,
): boolean {
  for (const [key, item] of Object.entries(wardrobe)) {
    if (key === excludeId || item.location !== 'worn') continue;
    const tpl = getGarmentTemplate(item.templateId);
    if (tpl?.thermalLayerId === thermalLayerId) return true;
  }
  return false;
}

function selectZones(rawZones: unknown, fallback: readonly string[]): string[] {
  if (Array.isArray(rawZones)) {
    const valid = rawZones.filter((z): z is string => typeof z === 'string' && GARMENT_ZONES.includes(z));
    if (valid.length > 0) return [...new Set(valid)];
  }
  return [...fallback];
}

function distributeAddToGarmentZones(
  garment: GarmentInstance,
  amountG: number,
  sourceKey: 'rinseG' | 'otherG',
  config: MoistureConfig | null,
): number {
  if (amountG <= 0) return 0;
  const zones = Object.keys(garment.zoneWaterG);
  if (zones.length === 0) return 0;
  const perZone = amountG / zones.length;
  let addedTotal = 0;
  for (const zone of zones) {
    const current = garment.zoneWaterG[zone];
    const cap = zoneCapacityFor(garment, zone, config);
    const room = cap === null ? perZone : Math.max(0, cap - totalWaterInZone(current));
    const added = Math.min(perZone, room);
    current[sourceKey] += added;
    addedTotal += added;
  }
  return addedTotal;
}

function evaporateGarmentTotal(
  garment: GarmentInstance,
  requestedEvapG: number,
  ledger: MoistureLedger,
): number {
  if (requestedEvapG <= 0) return 0;
  const zones = Object.keys(garment.zoneWaterG);
  let totalWater = 0;
  for (const zone of zones) totalWater += totalWaterInZone(garment.zoneWaterG[zone]);
  if (totalWater <= 0) return 0;
  const actualTotal = Math.min(totalWater, requestedEvapG);
  let evapSum = 0;
  for (const zone of zones) {
    const zWater = totalWaterInZone(garment.zoneWaterG[zone]);
    if (zWater <= 0) continue;
    const share = actualTotal * (zWater / totalWater);
    const res = deductWaterProportionally(garment.zoneWaterG[zone], share);
    garment.zoneWaterG[zone] = res.next;
    ledger.garmentEvaporatedG += res.evaporatedG;
    ledger.garmentSweatEvaporatedG += res.sweatEvapG;
    ledger.garmentRinseEvaporatedG += res.rinseEvapG;
    ledger.garmentOtherEvaporatedG += res.otherEvapG;
    evapSum += res.evaporatedG;
    // 汗渍只在水汗转入衣物的一刻入账一次（见汗转移路径）；蒸发只是水分离开，
    // 不再重复记账残留。
  }
  let remainingTotal = 0;
  for (const zone of zones) remainingTotal += totalWaterInZone(garment.zoneWaterG[zone]);
  if (garment.cleanliness === 'washed_wet' && remainingTotal <= 1e-9) {
    garment.cleanliness = 'clean';
  }
  if (remainingTotal <= 1e-9) {
    garment.wetDurationMin = 0;
    garment.sweatyWetDurationMin = 0;
    garment.rinseWetDurationMin = 0;
  }
  return evapSum;
}

function garmentWaterTotals(garment: GarmentInstance) {
  let sweatG = 0;
  let rinseG = 0;
  let otherG = 0;
  for (const zw of Object.values(garment.zoneWaterG)) {
    sweatG += zw.sweatG;
    rinseG += zw.rinseG;
    otherG += zw.otherG;
  }
  return { sweatG, rinseG, otherG, totalG: sweatG + rinseG + otherG };
}

function parseDryingContext(raw: unknown): DryingContext {
  return typeof raw === 'string' && GARMENT_DRYING_CONTEXTS.includes(raw)
    ? raw as Exclude<DryingContext, null>
    : null;
}

function hasValidOutdoorWeather(climate: Readonly<ClimateSnapshot> | undefined): boolean {
  const out = climate?.outdoor;
  return isPlainRecord(out)
    && typeof out.temperature2mC === 'number' && Number.isFinite(out.temperature2mC)
    && typeof out.relativeHumidity2mPct === 'number' && Number.isFinite(out.relativeHumidity2mPct);
}

function hasAnyWornGarment(
  worn: ReadonlySet<string>,
  wardrobe: Readonly<Record<string, GarmentInstance>>,
): boolean {
  if (worn.size > 0) return true;
  for (const item of Object.values(wardrobe)) {
    if (item.location === 'worn') return true;
  }
  return false;
}

function isValidExerciseAction(action: Readonly<Record<string, unknown>>): boolean {
  return action.type === 'exercise'
    && typeof action.intensity === 'number'
    && Number.isFinite(action.intensity)
    && action.intensity > 0
    && action.intensity <= 1
    && typeof action.durationMin === 'number'
    && Number.isFinite(action.durationMin)
    && action.durationMin > 0;
}

/**
 * Slot-checked wear application shared by `wear_layer(instanceId)`, `wardrobe(wear)`
 * and `wardrobe(add, location:'worn')` semantics. Rewearing an already worn instance
 * is idempotent; otherwise any exclusive wear-slot conflict with the current
 * round-progress wardrobe view rejects the wear entirely (result 'rejected') without
 * touching location, cleanliness, thermal layers, or the shower state.
 */
function applyWearWithSlotCheck(
  wardrobe: Record<string, GarmentInstance>,
  worn: Set<string>,
  garment: GarmentInstance,
): 'applied' | 'noop' | 'rejected' {
  let changed = false;
  if (garment.location !== 'worn') {
    const conflicts = wearConflicts(wardrobe, garment.templateId, garment.instanceId);
    if (!conflicts.ok) return 'rejected';
    garment.location = 'worn';
    garment.dryingContext = null;
    garment.dryingRateStatus = 'not_drying';
    if (garment.cleanliness === 'clean') garment.cleanliness = 'worn_clean';
    changed = true;
  }
  const tpl = getGarmentTemplate(garment.templateId);
  if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId) && !worn.has(tpl.thermalLayerId)) {
    worn.add(tpl.thermalLayerId);
    changed = true;
  }
  return changed ? 'applied' : 'noop';
}

function recordSweatDeposit(garment: GarmentInstance, grams: number, ledger: MoistureLedger) {
  garment.cleanliness = 'sweaty';
  ledger.sweatToClothingG += grams;
  if (garment.soil && exposureChemistryEnabled) {
    const residueG = grams * exposureCoefficients.sweatResidueFraction;
    garment.soil.sweatResidue += residueG;
    ledger.soilResidueInG += residueG;
  }
}

/**
 * One simulation round's working state: cloned round-start snapshots plus the
 * fixed reads every phase needs. Phases mutate these clones in place; the
 * entry point performs the single complete write-back at the end.
 * `designExposure` / `dryingFraction` are frozen at round start on purpose:
 * a same-round configure_moisture must not change the physics already settled.
 */
type Round = {
  prev: Readonly<Partial<ClothingState>> | undefined;
  worn: Set<string>;
  wardrobe: Record<string, GarmentInstance>;
  wornStacks: ReturnType<typeof wornByZone>;
  skinSurface: ClothingState['skinSurface'];
  moistureLedger: MoistureLedger;
  moistureConfig: MoistureConfig | null;
  shower: ShowerState;
  dtMin: number;
  simSec: number | null;
  climateSnapshot: Readonly<ClimateSnapshot> | undefined;
  sleepSnapshot: Readonly<{ sleeping?: unknown }> | undefined;
  roundIndoor: boolean;
  roundInBed: boolean;
  roundSleeping: boolean;
  wasShowerActive: boolean;
  startedSweatClearedG: number;
  changed: boolean;
  designExposure: ExposureConfig | null;
  dryingFraction: number;
  wornWindMultiplier: number;
  wearCue: Record<string, unknown> | null;
};

function createRound(io: IO): Round {
  const prev = io.read(id);
  const wardrobe = cloneWardrobe(prev?.wardrobe);
  const moistureConfig = normalizeMoistureConfig(prev?.moistureConfig);
  const climateSnapshot = io.read('climate');
  const shower = cloneShowerState(prev?.shower) as ShowerState;
  const designExposure = moistureConfig?.exposure ?? null;
  const sleepSnapshot = io.read('sleep');
  const wornWind = designExposure
    ? resolveEffectiveLocalWindMs(climateSnapshot, {
      wind10mToLocalFactor: dryingWind10mToLocalFactor,
      shelteredWindMultiplier: dryingShelteredWindMultiplier,
    })
    : { localWindMs: null };
  const wornWindMultiplier = designExposure
    ? windDryingMultiplier(wornWind.localWindMs, {
      windGainPerMs: dryingWindGainPerMs,
      maxWindMultiplier: dryingMaxWindMultiplier,
    })
    : 1;
  return {
    prev,
    worn: new Set(prev?.wornLayerIds ?? initialState.wornLayerIds),
    wardrobe,
    wornStacks: wornByZone(wardrobe),
    skinSurface: cloneSkinSurface(prev?.skinSurface),
    moistureLedger: cloneLedger(prev?.moistureLedger),
    moistureConfig,
    shower,
    dtMin: typeof io.dt === 'number' && Number.isFinite(io.dt) && io.dt > 0 ? io.dt / 60 : 1,
    simSec: typeof io.simulatedSeconds === 'number' && Number.isFinite(io.simulatedSeconds) && io.simulatedSeconds >= 0
      ? io.simulatedSeconds
      : null,
    climateSnapshot,
    sleepSnapshot,
    roundIndoor: (climateSnapshot?.exposure?.environment ?? 'indoor') === 'indoor',
    roundInBed: climateSnapshot?.bed?.inBed === true,
    roundSleeping: sleepSnapshot?.sleeping === true,
    wasShowerActive: shower.active,
    startedSweatClearedG: 0,
    changed: false,
    designExposure,
    dryingFraction: designExposure ? exposureDryingFraction(climateSnapshot) : 1,
    wornWindMultiplier,
    wearCue: prev?.wearCue ?? null,
  };
}

export function heartbeat(io: IO): void {
  const round = createRound(io);

  // 1. Round-start paid sweat moisture flow.
  applySweatMoistureFlow(round, io);

  // 1b. Rain ingress in design mode (outdoor exposed precipitation only).
  applyRainIngress(round);

  // 1c. Soil transfer (sebum/flakes to innermost, dust to outermost garment).
  applySoilTransfer(round);

  // 2. Natural drying per garment + wet-duration tracking + odor/cleanliness integration.
  applyDrying(round);

  // 3. Ongoing shower elapsed progression via Gateway's single io.dt clock.
  progressShowerElapsed(round);

  // 4. Process actions (preserve legacy layerId behavior; support instanceId, wardrobe ops, and shower).
  processActions(round, io.actions);

  // 5. Round-end notifications (shower start notice, then passive wearing feel).
  emitRoundNotifications(round, io);

  // 6. Single complete write-back of everything this round changed.
  if (round.changed) {
    io.write({
      wornLayerIds: [...round.worn],
      wardrobe: round.wardrobe,
      skinSurface: round.skinSurface,
      moistureLedger: round.moistureLedger,
      moistureConfig: round.moistureConfig,
      wearCue: round.wearCue,
      shower: round.shower,
    });
  }
}

function settleShowerEnd(round: Round, reason: ShowerEndReason): boolean {
  if (!round.shower.active) return false;
  round.shower.active = false;
  round.shower.endedAtSimSec = round.simSec;
  round.shower.endReason = reason;
  round.changed = true;
  return true;
}

/**
 * Instance wear state change shared by `wear_layer(instanceId)` and
 * `wardrobe` op `wear`: slot occupancy is checked first (a conflicting wear is
 * rejected entirely), an applied wear interrupts an active shower, and the
 * garment's thermal layer id joins the worn layer set. `wardrobe` op `add`
 * with location 'worn' shares the same conflict vocabulary but keeps its own
 * create-or-reject-entirely flow, so it is deliberately not routed here.
 */
function applyInstanceWear(round: Round, instanceId: string): void {
  const garment = round.wardrobe[instanceId];
  if (!garment) return;
  if (applyWearWithSlotCheck(round.wardrobe, round.worn, garment) === 'applied') {
    settleShowerEnd(round, 'interrupted_wear');
    round.changed = true;
  }
}

/**
 * Instance removal state change shared by `remove_layer(instanceId)` and
 * `wardrobe` op `remove`: the garment leaves 'worn' for the requested target
 * location (defaulting by cleanliness), a drying target parses the requested
 * context, and the worn thermal layer id is released only when this was the
 * last worn garment carrying it.
 */
function applyInstanceRemoval(round: Round, instanceId: string, action: Readonly<Record<string, unknown>>): void {
  const garment = round.wardrobe[instanceId];
  if (!garment || garment.location !== 'worn') return;
  const target = typeof action.targetLocation === 'string'
    && GARMENT_LOCATIONS.includes(action.targetLocation)
    && action.targetLocation !== 'worn'
    ? action.targetLocation as 'stored' | 'laundry' | 'drying'
    : defaultRemovalLocation(garment);
  garment.location = target;
  garment.dryingContext = target === 'drying' ? parseDryingContext(action.dryingContext) : null;
  if (target !== 'drying') garment.dryingRateStatus = 'not_drying';
  const tpl = getGarmentTemplate(garment.templateId);
  if (
    tpl?.thermalLayerId
    && !hasOtherWornWithLayer(round.wardrobe, garment.instanceId, tpl.thermalLayerId)
  ) {
    round.worn.delete(tpl.thermalLayerId);
  }
  round.changed = true;
}

// 1. Round-start paid sweat moisture flow. The design mode and the frozen legacy
//    replay mode are mutually exclusive per round (same dispatch as before).
function applySweatMoistureFlow(round: Round, io: IO): void {
  const rawSweatMl = io.read('skin')?.sweatVolumeMl;
  const paidSweatG = typeof rawSweatMl === 'number' && Number.isFinite(rawSweatMl) && rawSweatMl > 0
    ? rawSweatMl
    : 0;
  const moistureConfig = round.moistureConfig;
  if (round.designExposure !== null && moistureConfig !== null) {
    applyDesignSweatFlow(round, paidSweatG);
  } else if (moistureConfig !== null && Object.keys(moistureConfig.zoneWeights).length > 0 && paidSweatG > 0) {
    applyFrozenSweatFlow(round, paidSweatG);
  }
}

// v0.3 设计模式：逐区带方向有限通量与容量。汗由内向外（未饱和层折返汗池、饱和
// 层渗透）；边界蒸发与皮肤蒸发按 io.dt 积分；全部来源守恒。汗池转移在每轮进行，
// 不依赖本轮是否有新汗支付。
function applyDesignSweatFlow(round: Round, paidSweatG: number): void {
  const moistureConfig = round.moistureConfig;
  const designExposure = round.designExposure;
  if (moistureConfig === null || designExposure === null) return;
  const {
    wardrobe, wornStacks, skinSurface, moistureLedger, dtMin, dryingFraction, wornWindMultiplier, wasShowerActive, shower,
  } = round;
  if (paidSweatG > 0) {
    moistureLedger.sweatInG += paidSweatG;
    const uncoveredSweatG = Math.max(0, paidSweatG - paidSweatG * moistureConfig.coveredBodyAreaFraction);
    moistureLedger.sweatUncoveredG += uncoveredSweatG;
    round.changed = true;
  }
  const coveredSweatG = paidSweatG * moistureConfig.coveredBodyAreaFraction;
  const showerWetZoneSet = wasShowerActive ? new Set(shower.wetZones) : null;

  for (const zone of GARMENT_ZONES) {
    const weight = moistureConfig.zoneWeights[zone] ?? 0;
    const zoneInG = coveredSweatG * weight;
    // 淋浴冲刷分区：新汗直接冲走，不进皮肤也不进衣物（同旧语义）。
    if (zoneInG > 0 && showerWetZoneSet?.has(zone)) {
      moistureLedger.sweatClearedG += zoneInG;
      round.changed = true;
      continue;
    }
    const skinZone = skinSurface.zones[zone] ?? createEmptyZoneWater();
    skinZone.sweatG += zoneInG;
    if (skinZone.sweatG + skinZone.otherG <= 0) continue;
    skinSurface.zones[zone] = skinZone;
    const layers = [];
    let sealed = false;
    for (const { instanceId } of wornStacks[zone]) {
      const garment = wardrobe[instanceId];
      const transfer = resolveGarmentSetting(designExposure.transferFractionPerMin, garment);
      if (transfer === null) continue;
      if (transfer === 0) {
        sealed = true;
        break;
      }
      layers.push({
        key: instanceId, transfer,
        absorptionFraction: resolveGarmentSetting(designExposure.absorptionFraction, garment) ?? 0,
        roomG: Math.max(0, designZoneCapacityFor(garment, zone, moistureConfig) - totalWaterInZone(garment.zoneWaterG[zone])),
      });
    }
    // 皮肤旧雨水也能沾到干衣上；与汗共用衣料剩余容量，按来源分别核销。
    for (const source of ['sweatG', 'otherG'] as const) {
      const pool = skinZone[source];
      if (pool <= 0) continue;
      const surface = pool * Math.min(1, designExposure.skinSweatEvaporationFractionPerMin * dryingFraction * wornWindMultiplier * dtMin);
      const { absorbedByKey, poolLossG } = sweatTransferStep(
        pool - surface, layers, layers[0]?.transfer ?? 0, dtMin, designExposure.passOnFraction,
      );
      for (const layer of layers) {
        const absorbedG = absorbedByKey[layer.key] ?? 0;
        if (absorbedG <= 0) continue;
        const target = wardrobe[layer.key];
        target.zoneWaterG[zone][source] += absorbedG;
        layer.roomG -= absorbedG;
        if (source === 'sweatG') recordSweatDeposit(target, absorbedG, moistureLedger);
      }
      const remaining = Math.max(0, pool - surface - poolLossG);
      const boundary = sealed ? 0 : remaining * Math.min(1, designExposure.boundaryEvaporationFraction * dryingFraction * wornWindMultiplier * dtMin);
      skinZone[source] = remaining - boundary;
      const ledgerKey = source === 'sweatG' ? 'sweatEvaporatedG' : 'skinOtherEvaporatedG';
      moistureLedger[ledgerKey] += surface + boundary;
      if (skinZone[source] !== pool) round.changed = true;
    }
  }
}

// 冻结旧式定量回放（显式配置不含 exposure 键）：数值语义与 v0.3 之前逐位一致。
function applyFrozenSweatFlow(round: Round, paidSweatG: number): void {
  const moistureConfig = round.moistureConfig;
  if (moistureConfig === null) return;
  const {
    wardrobe, wornStacks, skinSurface, moistureLedger, wasShowerActive, shower,
  } = round;
  moistureLedger.sweatInG += paidSweatG;
  const coveredSweatG = paidSweatG * moistureConfig.coveredBodyAreaFraction;
  const uncoveredSweatG = Math.max(0, paidSweatG - coveredSweatG);
  moistureLedger.sweatUncoveredG += uncoveredSweatG;

  // Transfer order derives from wear slots inner-to-outer (see lib/wardrobe-slots.js),
  // independent of the order garments were put on.
  const showerWetZoneSet = wasShowerActive ? new Set(shower.wetZones) : null;

  for (const [zone, weight] of Object.entries(moistureConfig.zoneWeights)) {
    const zoneInG = coveredSweatG * weight;
    if (zoneInG <= 0) continue;
    // During an active shower, new sweat on showered skin zones is rinsed away immediately
    // into sweatClearedG without accumulating on skin or fabricating extra rinse water.
    if (showerWetZoneSet?.has(zone)) {
      moistureLedger.sweatClearedG += zoneInG;
      continue;
    }
    const skinZone = skinSurface.zones[zone] ?? createEmptyZoneWater();
    skinZone.sweatG += zoneInG;

    // Explicit skin-side evaporation (never double-counted into garment).
    if (moistureConfig.skinEvaporationFraction > 0 && skinZone.sweatG > 0) {
      const evapG = Math.min(skinZone.sweatG, zoneInG * moistureConfig.skinEvaporationFraction);
      skinZone.sweatG = Math.max(0, skinZone.sweatG - evapG);
      moistureLedger.sweatEvaporatedG += evapG;
    }

    // Skin -> garment contact transfer, inner-to-outer per the wear-slot order
    // (deducted from skin, added identically to garment). Stable insertion order
    // breaks ties between garments sharing the same fine layer.
    if (skinZone.sweatG > 0) {
      for (const stackEntry of wornStacks[zone]) {
        const garment = wardrobe[stackEntry.instanceId];
        if (!garment || garment.location !== 'worn') continue;
        if (!Object.hasOwn(garment.zoneWaterG, zone)) continue;
        const transferFrac = resolveGarmentSetting(moistureConfig.skinToGarmentTransferFraction, garment);
        if (transferFrac === null || transferFrac <= 0) continue;
        const cap = zoneCapacityFor(garment, zone, moistureConfig);
        // Unknown capacity (e.g. uncalibrated blend template) refuses to fabricate a transfer cap.
        if (cap === null) continue;
        const room = Math.max(0, cap - totalWaterInZone(garment.zoneWaterG[zone]));
        if (room <= 0) continue;
        const transferredG = Math.min(skinZone.sweatG * transferFrac, room);
        if (transferredG <= 0) continue;
        skinZone.sweatG = Math.max(0, skinZone.sweatG - transferredG);
        garment.zoneWaterG[zone].sweatG += transferredG;
        recordSweatDeposit(garment, transferredG, moistureLedger);
      }
    }

    skinSurface.zones[zone] = skinZone;
  }
  round.changed = true;
}

// 1b. v0.3 设计模式雨水：户外露天且降水 > 0 时，雨由外向内逐层渗入在穿衣物。
//     同一分区只按雨强 × 面积份额计一次输入（避免内外层重复接雨）；未被吸收的
//     通量继续向内，到达最内层后落到皮肤 otherG；头/足配件位无皮肤承接，余量
//     计 rainLostG。indoor / outdoor_sheltered / rainSheltered===true 无雨。
function applyRainIngress(round: Round): void {
  const moistureConfig = round.moistureConfig;
  const designExposure = round.designExposure;
  if (moistureConfig === null || designExposure === null) return;
  const {
    wardrobe, wornStacks, skinSurface, moistureLedger, dtMin, climateSnapshot,
  } = round;
  const outdoor = climateSnapshot?.outdoor;
  const exposureEnv = climateSnapshot?.exposure?.environment;
  const rainSheltered = climateSnapshot?.exposure?.rainSheltered === true;
  const precipMm = isPlainRecord(outdoor)
    && typeof outdoor.precipitationMm === 'number'
    && Number.isFinite(outdoor.precipitationMm)
    && outdoor.precipitationMm > 0
    ? outdoor.precipitationMm
    : 0;
  if (!(exposureEnv === 'outdoor_exposed' && !rainSheltered && precipMm > 0 && designExposure.rainCatchGPerMmPerMin > 0)) return;
  const totalInputG = precipMm * designExposure.rainCatchGPerMmPerMin * dtMin;
  let totalAreaM2 = 0;
  for (const zone of Object.keys(moistureConfig.zoneAreaM2 ?? {})) totalAreaM2 += moistureConfig.zoneAreaM2?.[zone] ?? 0;
  if (!(totalInputG > 0 && totalAreaM2 > 0)) return;
  moistureLedger.rainInputG += totalInputG;
  for (const zone of [...GARMENT_ZONES, ...GARMENT_ACCESSORY_ZONES]) {
    const area = moistureConfig.zoneAreaM2?.[zone] ?? 0;
    if (area <= 0) continue;
    const zoneInputG = totalInputG * (area / totalAreaM2);
    if (zoneInputG <= 0) continue;
    const outsideFirst = wornStacks[zone].toReversed().map(({ instanceId }) => {
      const garment = wardrobe[instanceId];
      const cap = designZoneCapacityFor(garment, zone, moistureConfig);
      return {
        key: instanceId,
        absorptionFraction: resolveGarmentSetting(designExposure.absorptionFraction, garment) ?? 0,
        roomG: Math.max(0, cap - totalWaterInZone(garment.zoneWaterG[zone])),
      };
    });
    const absorbed = cascadeAbsorb(zoneInputG, outsideFirst);
    for (const [key, grams] of Object.entries(absorbed.totalAbsorbedG)) {
      wardrobe[key].zoneWaterG[zone].otherG += grams;
    }
    if (absorbed.remainingG > 0) {
      if (GARMENT_ACCESSORY_ZONES.includes(zone)) {
        moistureLedger.rainLostG += absorbed.remainingG;
      } else {
        const skinZone = skinSurface.zones[zone] ?? createEmptyZoneWater();
        skinZone.otherG += absorbed.remainingG;
        skinSurface.zones[zone] = skinZone;
        moistureLedger.rainToSkinG += absorbed.remainingG;
      }
    }
  }
  round.changed = true;
}

// 1c. 污染转移（design，无配置也生效）：皮脂/皮屑转移到逐区最内层在穿衣物；
//     户外尘埃沉积在逐区最外层在穿衣物；配件位同法处理。
function applySoilTransfer(round: Round): void {
  if (!exposureChemistryEnabled) return;
  const {
    wardrobe, wornStacks, moistureLedger, dtMin, climateSnapshot, designExposure,
  } = round;
  const areas = designExposure?.zoneAreaM2 ?? DEFAULT_EXPOSURE_ZONE_AREA_M2;
  for (const zone of Object.keys(wornStacks)) {
    const stack = wornStacks[zone];
    const areaM2 = areas[zone] ?? 0;
    if (!stack.length || areaM2 <= 0) continue;
    const inner = wardrobe[stack[0].instanceId].soil;
    const outer = wardrobe[stack.at(-1).instanceId].soil;
    if (inner) {
      const skin = { dtMin, areaM2, contactFraction: exposureCoefficients.skinContactFraction };
      const sebum = skinSoilTransferG({ ...skin, rateGPerM2Min: exposureCoefficients.sebumGPerM2Min });
      const flakes = skinSoilTransferG({ ...skin, rateGPerM2Min: exposureCoefficients.flakesGPerM2Min });
      inner.sebum += sebum;
      inner.flakes += flakes;
      moistureLedger.soilSebumInG += sebum;
      moistureLedger.soilFlakesInG += flakes;
      if (sebum + flakes > 0) round.changed = true;
    }
    if (outer) {
      const dust = dustDepositG({
        dtMin, areaM2, environment: climateSnapshot?.exposure?.environment,
        rateGPerM2Min: exposureCoefficients.dustGPerM2Min,
        shelteredMultiplier: exposureCoefficients.dustShelteredMultiplier,
      });
      outer.dust += dust;
      moistureLedger.soilDustInG += dust;
      if (dust > 0) round.changed = true;
    }
  }
}

// 2. Natural drying on tick (indoor vs outdoor climate separated) + raw wet-duration tracking.
//    Auto-deduction happens ONLY when an explicit design-labeled rate applies and the required
//    environment is known; uncalibrated fabrics/environments stay unknown (0 deduction) without
//    fabricating drying times, humidity multipliers, or odor thresholds.
function applyDrying(round: Round): void {
  for (const garment of Object.values(round.wardrobe)) {
    stepGarmentDrying(round, garment);
    // Raw wet-duration tracking (separates clean washed rinse-wet from sweaty laundry-wet).
    const after = garmentWaterTotals(garment);
    trackGarmentWetDurations(round, garment, after);
    stepGarmentOdorAndCleanliness(round, garment, after);
  }
}

function stepGarmentDrying(round: Round, garment: GarmentInstance): void {
  const { moistureLedger, moistureConfig, designExposure, dtMin, dryingFraction, wornWindMultiplier, climateSnapshot } = round;
  const before = garmentWaterTotals(garment);

  if (garment.location === 'drying') {
    const ctx = garment.dryingContext;
    const outdoorReady = hasValidOutdoorWeather(climateSnapshot);
    const precipMm = outdoorReady
      && typeof climateSnapshot?.outdoor?.precipitationMm === 'number'
      && Number.isFinite(climateSnapshot.outdoor.precipitationMm)
      && climateSnapshot.outdoor.precipitationMm > 0
      ? climateSnapshot.outdoor.precipitationMm
      : null;

    if (ctx === 'outdoor_exposed' && precipMm !== null) {
      if (garment.dryingRateStatus !== 'paused_rain_exposure') {
        garment.dryingRateStatus = 'paused_rain_exposure';
        round.changed = true;
      }
      // Only add rain water (to `otherG`, never sweat/rinse) when caller supplied explicit design rain-catch rate.
      const rainCatch = moistureConfig?.outdoorRainCatchGPerMmPerMin ?? null;
      if (rainCatch !== null) {
        const addedRainG = distributeAddToGarmentZones(
          garment,
          precipMm * rainCatch.rateGPerMmPerMin * dtMin,
          'otherG',
          moistureConfig,
        );
        if (addedRainG > 0) {
          moistureLedger.rainAddedToGarmentG += addedRainG;
          round.changed = true;
        }
      }
    } else if (before.totalG > 1e-9) {
      const envKnown = ctx === 'indoor'
        ? Boolean(resolveIndoorClimate(climateSnapshot))
        : (ctx === 'outdoor_sheltered' || ctx === 'outdoor_exposed' ? outdoorReady : true);
      const contextRateSetting = ctx !== null && moistureConfig?.dryingRatesGPerMin
        ? moistureConfig.dryingRatesGPerMin[ctx]
        : null;
      const explicitRate = envKnown
        ? (resolveGarmentSetting(contextRateSetting, garment)
          ?? resolveGarmentSetting(moistureConfig?.garmentEvaporationRateGPerMin ?? null, garment))
        : null;

      if (explicitRate !== null && explicitRate > 0) {
        const dryWindMultiplier = designExposure !== null && ctx !== null
          ? windDryingMultiplier(
            resolveEffectiveLocalWindMs(climateSnapshot, {
              context: ctx,
              wind10mToLocalFactor: dryingWind10mToLocalFactor,
              shelteredWindMultiplier: dryingShelteredWindMultiplier,
            }).localWindMs,
            {
              windGainPerMs: dryingWindGainPerMs,
              maxWindMultiplier: dryingMaxWindMultiplier,
            },
          )
          : 1;
        const evap = evaporateGarmentTotal(garment, explicitRate * dryWindMultiplier * dtMin, moistureLedger);
        const nextStatus: DryingRateStatus = garmentWaterTotals(garment).totalG <= 1e-9
          ? 'not_drying'
          : 'explicit_design_rate';
        if (evap > 0 || garment.dryingRateStatus !== nextStatus) {
          garment.dryingRateStatus = nextStatus;
          round.changed = true;
        }
      } else if (garment.dryingRateStatus !== 'uncalibrated_unknown') {
        garment.dryingRateStatus = 'uncalibrated_unknown';
        round.changed = true;
      }
    } else if (garment.dryingRateStatus !== 'not_drying') {
      garment.dryingRateStatus = 'not_drying';
      round.changed = true;
    }
  } else if (garment.location === 'worn' && moistureConfig?.garmentEvaporationRateGPerMin !== null && before.totalG > 1e-9) {
    const rateGPerMin = resolveGarmentSetting(moistureConfig?.garmentEvaporationRateGPerMin ?? null, garment);
    if (rateGPerMin !== null && rateGPerMin > 0) {
      const evap = evaporateGarmentTotal(garment, rateGPerMin * dryingFraction * wornWindMultiplier * dtMin, moistureLedger);
      if (evap > 0) round.changed = true;
    }
  } else if (garment.dryingRateStatus !== 'not_drying') {
    garment.dryingRateStatus = 'not_drying';
    round.changed = true;
  }
}

function trackGarmentWetDurations(round: Round, garment: GarmentInstance, after: ReturnType<typeof garmentWaterTotals>): void {
  if (after.totalG > 1e-9) {
    garment.wetDurationMin += round.dtMin;
    if (after.sweatG > 1e-9) {
      garment.sweatyWetDurationMin += round.dtMin;
      garment.rinseWetDurationMin = 0;
    } else if (after.rinseG > 1e-9) {
      garment.rinseWetDurationMin += round.dtMin;
      garment.sweatyWetDurationMin = 0;
    } else {
      garment.sweatyWetDurationMin = 0;
      garment.rinseWetDurationMin = 0;
    }
    round.changed = true;
  } else if (garment.wetDurationMin > 0 || garment.sweatyWetDurationMin > 0 || garment.rinseWetDurationMin > 0) {
    garment.wetDurationMin = 0;
    garment.sweatyWetDurationMin = 0;
    garment.rinseWetDurationMin = 0;
    round.changed = true;
  }
}

// 异味 design 代理积分与污染驱动的清洁度迁移；旧档实例（无 soil 键）与
// 系数缺席（冻结 v0.3 前参数档）均跳过——后者退回无异味积分的旧行为。
function stepGarmentOdorAndCleanliness(round: Round, garment: GarmentInstance, after: ReturnType<typeof garmentWaterTotals>): void {
  if (!garment.soil || !exposureChemistryEnabled) return;
  const integralBefore = garment.odorWetIntegralGMin ?? 0;
  const stepped = stepOdor(
    { soil: garment.soil, waterTotals: after, odorWetIntegralGMin: integralBefore },
    exposureCoefficients,
    round.dtMin,
  );
  if (stepped.odorWetIntegralGMin !== integralBefore || stepped.odor !== garment.odor) {
    garment.odorWetIntegralGMin = stepped.odorWetIntegralGMin;
    garment.odor = stepped.odor;
    round.changed = true;
  }
  if (
    garment.cleanliness !== 'sweaty'
    && garment.cleanliness !== 'washed_wet'
    && garment.cleanliness !== 'soiled'
    && (garment.soil.dust + garment.soil.sebum + garment.soil.flakes + garment.soil.sweatResidue) >= exposureCoefficients.soiledThresholdG
  ) {
    garment.cleanliness = 'soiled';
    round.changed = true;
  }
}

// 3. Ongoing shower elapsed progression via Gateway's single io.dt clock (no countdown or auto-stop).
function progressShowerElapsed(round: Round): void {
  if (round.wasShowerActive) {
    round.shower.elapsedMin += round.dtMin;
    round.changed = true;
  }
}

// 4. Process actions (preserve legacy layerId behavior; support instanceId, wardrobe ops, and shower).
function processActions(round: Round, actions: readonly Readonly<Record<string, unknown>>[]): void {
  const { wardrobe, worn, skinSurface, moistureLedger, shower } = round;
  for (const action of actions) {
    const type = action?.type;

    if (type === 'set_environment') {
      const envOp = action.op;
      if (envOp === 'set_exposure') {
        if (action.environment === 'outdoor_sheltered' || action.environment === 'outdoor_exposed') {
          round.roundIndoor = false;
          round.roundInBed = false;
          settleShowerEnd(round, 'interrupted_outdoor');
        } else if (action.environment === 'indoor') {
          round.roundIndoor = true;
        }
      } else if (envOp === 'enter_bed') {
        if (round.roundIndoor && validateBedAcEnvironmentAction(action) === null) {
          round.roundInBed = true;
          settleShowerEnd(round, 'interrupted_bed');
        }
      } else if (envOp === 'leave_bed') {
        round.roundInBed = false;
      }
      continue;
    }

    if (type === 'sleep') {
      round.roundSleeping = true;
      settleShowerEnd(round, 'interrupted_sleep');
      continue;
    }

    if (type === 'wake_up') {
      round.roundSleeping = false;
      continue;
    }

    if (isValidExerciseAction(action)) {
      settleShowerEnd(round, 'interrupted_exercise');
      continue;
    }

    if (type === 'wear_layer') {
      if (isSafeKey(action.instanceId)) {
        applyInstanceWear(round, action.instanceId.trim());
        continue;
      }
      if (typeof action.layerId === 'string' && layers.has(action.layerId) && !worn.has(action.layerId)) {
        worn.add(action.layerId);
        settleShowerEnd(round, 'interrupted_wear');
        round.changed = true;
      }
      continue;
    }

    if (type === 'remove_layer') {
      if (isSafeKey(action.instanceId)) {
        applyInstanceRemoval(round, action.instanceId.trim(), action);
        continue;
      }
      if (
        typeof action.layerId === 'string'
        && layers.has(action.layerId)
        && !hasOtherWornWithLayer(wardrobe, '', action.layerId)
        && worn.delete(action.layerId)
      ) {
        round.changed = true;
      }
      continue;
    }

    if (type !== 'wardrobe') continue;
    const op = action.op;

    if (op === 'seed_starter') {
      const pack = action.pack === 'feminine' || action.pack === 'all' ? action.pack : 'starter';
      for (const spec of getWardrobePackSpec(pack)) {
        if (Object.hasOwn(wardrobe, spec.instanceId)) continue;
        if (!getGarmentTemplate(spec.templateId)) continue;
        wardrobe[spec.instanceId] = createGarmentInstance({
          instanceId: spec.instanceId,
          templateId: spec.templateId,
          label: spec.label,
          location: spec.location,
          cleanliness: spec.cleanliness,
        }) as GarmentInstance;
        round.changed = true;
      }
      continue;
    }

    if (op === 'add') {
      if (!isSafeKey(action.instanceId) || typeof action.templateId !== 'string') continue;
      const instanceId = action.instanceId.trim();
      if (Object.hasOwn(wardrobe, instanceId)) continue;
      if (!getGarmentTemplate(action.templateId)) continue;
      const location = typeof action.location === 'string' && GARMENT_LOCATIONS.includes(action.location)
        ? action.location as GarmentInstance['location']
        : 'stored';
      // 直接穿入的 add 同样先做占槽检查：冲突时不创建实例。
      if (location === 'worn' && !wearConflicts(wardrobe, action.templateId).ok) continue;
      const created = createGarmentInstance({
        instanceId,
        templateId: action.templateId,
        label: typeof action.label === 'string' ? action.label : undefined,
        location,
        dryingContext: location === 'drying' ? parseDryingContext(action.dryingContext) : null,
      }) as GarmentInstance;
      wardrobe[instanceId] = created;
      if (location === 'worn') {
        const tpl = getGarmentTemplate(created.templateId);
        if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId)) worn.add(tpl.thermalLayerId);
        settleShowerEnd(round, 'interrupted_wear');
      }
      round.changed = true;
      continue;
    }

    if (op === 'wear' && isSafeKey(action.instanceId)) {
      applyInstanceWear(round, action.instanceId.trim());
      continue;
    }

    if (op === 'remove' && isSafeKey(action.instanceId)) {
      applyInstanceRemoval(round, action.instanceId.trim(), action);
      continue;
    }

    if (op === 'hang' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment || garment.location === 'worn') continue;
      const nextContext = parseDryingContext(action.dryingContext);
      if (garment.location !== 'drying' || garment.dryingContext !== nextContext) {
        garment.location = 'drying';
        garment.dryingContext = nextContext;
        round.changed = true;
      }
      continue;
    }

    if (op === 'move' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      const target = action.location;
      if (!garment || garment.location === 'worn') continue;
      if (typeof target !== 'string' || !['stored', 'laundry', 'drying'].includes(target)) continue;
      const nextContext = target === 'drying' ? parseDryingContext(action.dryingContext) : null;
      if (garment.location !== target || garment.dryingContext !== nextContext) {
        garment.location = target as 'stored' | 'laundry' | 'drying';
        garment.dryingContext = nextContext;
        if (target !== 'drying') garment.dryingRateStatus = 'not_drying';
        round.changed = true;
      }
      continue;
    }

    if (op === 'wash' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment || garment.location === 'worn') continue;
      for (const zone of Object.keys(garment.zoneWaterG)) {
        const z = garment.zoneWaterG[zone];
        moistureLedger.sweatClearedG += z.sweatG;
        moistureLedger.garmentRinseClearedG += z.rinseG;
        moistureLedger.garmentOtherClearedG += z.otherG;
        z.sweatG = 0;
        z.rinseG = 0;
        z.otherG = 0;
      }
      // 清洗清污：土壤四账按原值转入 cleared 账本后清零；异味积分随之归零
      // （odor 是积分的纯函数，下一轮积分重新累积）。
      if (garment.soil) {
        moistureLedger.soilSebumClearedG += garment.soil.sebum;
        moistureLedger.soilFlakesClearedG += garment.soil.flakes;
        moistureLedger.soilDustClearedG += garment.soil.dust;
        moistureLedger.soilSweatResidueClearedG += garment.soil.sweatResidue;
        garment.soil.sebum = 0;
        garment.soil.flakes = 0;
        garment.soil.dust = 0;
        garment.soil.sweatResidue = 0;
        garment.odorWetIntegralGMin = 0;
        garment.odor = 0;
      }
      const rinseWaterG = finiteNonNeg(action.rinseWaterG);
      const addedRinse = distributeAddToGarmentZones(garment, rinseWaterG, 'rinseG', round.moistureConfig);
      moistureLedger.rinseAddedToGarmentG += addedRinse;
      garment.cleanliness = addedRinse > 0 ? 'washed_wet' : 'clean';
      garment.wetDurationMin = 0;
      garment.sweatyWetDurationMin = 0;
      garment.rinseWetDurationMin = 0;
      const target = typeof action.targetLocation === 'string'
        && ['stored', 'laundry', 'drying'].includes(action.targetLocation)
        ? action.targetLocation as 'stored' | 'laundry' | 'drying'
        : (addedRinse > 0 ? 'drying' : 'stored');
      garment.location = target;
      garment.dryingContext = target === 'drying' ? parseDryingContext(action.dryingContext) : null;
      garment.dryingRateStatus = 'not_drying';
      round.changed = true;
      continue;
    }

    if (op === 'dry_garment' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      const evaporateG = finiteNonNeg(action.evaporateG);
      if (!garment || evaporateG <= 0) continue;
      const evap = evaporateGarmentTotal(garment, evaporateG, moistureLedger);
      if (evap > 0) round.changed = true;
      continue;
    }

    if (op === 'rinse_skin') {
      const rinseWaterG = finiteNonNeg(action.rinseWaterG);
      const zones = selectZones(action.zones, GARMENT_ZONES);
      const perZone = zones.length > 0 ? rinseWaterG / zones.length : 0;
      for (const zone of zones) {
        const z = skinSurface.zones[zone] ?? createEmptyZoneWater();
        moistureLedger.sweatClearedG += z.sweatG;
        z.sweatG = 0;
        z.rinseG += perZone;
        skinSurface.zones[zone] = z;
      }
      moistureLedger.rinseAddedToSkinG += rinseWaterG;
      round.changed = true;
      continue;
    }

    if (op === 'start_shower') {
      if (validateShowerWardrobeAction(action) !== null) continue;
      if (shower.active) continue;
      if (!round.roundIndoor || round.roundInBed || round.roundSleeping) continue;
      if (hasAnyWornGarment(worn, wardrobe)) continue;

      const zones = resolveShowerZones(action.zones);
      if (!zones) continue;
      const explicitRinseWaterG = Object.hasOwn(action, 'rinseWaterG') && action.rinseWaterG !== undefined
        ? finiteNonNeg(action.rinseWaterG)
        : null;
      const perZone = explicitRinseWaterG !== null && explicitRinseWaterG > 0 && zones.length > 0
        ? explicitRinseWaterG / zones.length
        : 0;

      let clearedOnStart = 0;
      for (const zone of zones) {
        const existing = skinSurface.zones[zone];
        if (existing && existing.sweatG > 0) {
          clearedOnStart += existing.sweatG;
          moistureLedger.sweatClearedG += existing.sweatG;
          existing.sweatG = 0;
        }
        if (perZone > 0) {
          const z = existing ?? createEmptyZoneWater();
          z.rinseG += perZone;
          skinSurface.zones[zone] = z;
        }
      }
      if (explicitRinseWaterG !== null && explicitRinseWaterG > 0) {
        moistureLedger.rinseAddedToSkinG += explicitRinseWaterG;
      }
      round.startedSweatClearedG = clearedOnStart;

      shower.active = true;
      shower.startedAtSimSec = round.simSec;
      shower.endedAtSimSec = null;
      shower.elapsedMin = 0;
      shower.endReason = null;
      shower.skinWet = true;
      shower.wetZones = [...zones];
      round.changed = true;
      continue;
    }

    if (op === 'end_shower') {
      if (validateShowerWardrobeAction(action) !== null) continue;
      settleShowerEnd(round, 'manual_stop');
      continue;
    }

    if (op === 'wipe_skin') {
      if (shower.active) continue;
      const zones = selectZones(action.zones, Object.keys(skinSurface.zones));
      for (const zone of zones) {
        const z = skinSurface.zones[zone];
        if (!z) continue;
        moistureLedger.sweatClearedG += z.sweatG;
        moistureLedger.rinseRemovedFromSkinG += z.rinseG;
        moistureLedger.skinOtherClearedG += z.otherG;
        z.sweatG = 0;
        z.rinseG = 0;
        z.otherG = 0;
        round.changed = true;
      }
      if (shower.skinWet || shower.wetZones.length > 0) {
        if (action.zones === undefined) {
          shower.wetZones = [];
          shower.skinWet = false;
          round.changed = true;
        } else {
          const wipedSet = new Set(selectZones(action.zones, GARMENT_ZONES));
          const remaining = shower.wetZones.filter((z) => !wipedSet.has(z));
          if (remaining.length !== shower.wetZones.length) {
            shower.wetZones = remaining;
            shower.skinWet = remaining.length > 0;
            round.changed = true;
          }
        }
      }
      continue;
    }

    if (op === 'configure_moisture') {
      round.moistureConfig = action.config === null ? null : normalizeMoistureConfig(action.config);
      round.changed = true;
    }
  }
}

// 5. Round-end notifications in their original order: first the one-shot shower
//    start notice, then the passive wearing-feel cue with its cooldown/adaptation
//    bookkeeping against the round-start snapshot.
function emitRoundNotifications(round: Round, io: IO): void {
  const { shower, wardrobe, startedSweatClearedG, wasShowerActive, simSec, prev, sleepSnapshot } = round;
  if (
    !wasShowerActive
    && shower.active
    && typeof io.boundSessionId === 'string'
    && io.boundSessionId
    && !io.suppressNotifications
    && typeof io.notify === 'function'
  ) {
    io.notify({
      mode: 'context',
      sessionId: io.boundSessionId,
      text: startedSweatClearedG > 0.1
        ? '身体感受：水流淋湿皮肤，身上的汗湿已经冲掉，正在洗澡。'
        : '身体感受：水流淋在身上，皮肤已经湿润，正在洗澡。',
    });
  }

  if (wearCueCooldownMin !== null && simSec !== null && (round.wearCue || Object.keys(wardrobe).length > 0)) {
    const motion = io.read('physicalActivity');
    const activity = motion?.remainingExerciseMin > 0 ? motion.intensity : 0;
    const canNotify = Boolean(io.boundSessionId && io.notify && !io.suppressNotifications
      && !round.roundSleeping && !sleepSnapshot?.sleeping && !wasShowerActive && !shower.active);
    // 旧存档静默采纳轮初穿搭；同轮动作产生的变化仍可被注意到。
    const prior = round.wearCue ?? advanceWearCue(null, wearingFeel(prev?.wardrobe, activity), simSec, wearCueCooldownMin, false).state;
    const cue = advanceWearCue(prior, wearingFeel(wardrobe, activity), simSec, wearCueCooldownMin, canNotify, wearAdaptationMin);
    if (cue.text && io.boundSessionId) io.notify?.({ mode: 'context', sessionId: io.boundSessionId, text: cue.text });
    if (!round.changed && JSON.stringify(cue.state) !== JSON.stringify(round.wearCue)) round.changed = true;
    round.wearCue = cue.state;
  }
}
