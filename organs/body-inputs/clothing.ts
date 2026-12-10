/*
 * 衣物部位（clothing）：单件衣物实例的穿脱、分区含水、晾晒干燥与洗衣状态管理；部位
 * `clothing` 的唯一写者。动作 `wear_layer` / `remove_layer` / `wardrobe` 见
 * `docs/gateway-and-scripts.md`；面料模板与含水账本在 `lib/wardrobe.js`。
 *
 * 证据块（详见 `organs/body-inputs/references/notes/`）：
 * - SRC-MUNK-2001 / munk-2001（摘要与 DTU Orbit 书目）支撑把潮湿时长拆分为
 *   `wetDurationMin`、`sweatyWetDurationMin`（待洗汗湿）与 `rinseWetDurationMin`（洗后清水湿）
 *   三类分别记录，以及 `odor` 字段保持 `null`（未知）的边界：潮湿只是异味风险条件，
 *   不存在统一发臭阈值或可登记的异味增长曲线，本脚本不据此建模气味或微生物。
 * - SRC-ISO-9920-2007 / iso-9920-2007 仅作保暖层兼容接口与术语参考；本仓未持有标准附表，
 *   单件 `I_clu` / `R_e` 数值不取自该标准，衣物热阻经由 `lib/wardrobe-templates.json`
 *   的 design 模板进入热账。
 * - SRC-RACCUGLIA-2018 / raccuglia-2018（Table 1、Fig. 5–7、Table 2–3 转述摘录）仅作
 *   棉/涤分区留汗与全身失汗的独立对照目标，不支撑任何写入参数：不分母混算（BSA vs 布
 *   面积）、不外推通用材质留汗比例、不做混纺插值；晾晒干燥速率凡无标定来源时按
 *   `uncalibrated_unknown` 处理，不虚构干燥时长、湿度倍率或异味阈值。
 * 其余衣物模板、分区分配与洗护参数均为 design / policy。
 */
import { validateBedAcEnvironmentAction } from '../../lib/bed-ac.js';
import { loadParameters, requireParameter } from '../../lib/parameters.js';
import {
  cloneShowerState,
  createDefaultShowerState,
  resolveShowerZones,
  validateShowerWardrobeAction,
} from '../../lib/shower.js';
import {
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
  odor: null;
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

type MoistureConfig = {
  coveredBodyAreaFraction: number;
  zoneWeights: Record<string, number>;
  zoneAreaM2: Record<string, number> | null;
  skinEvaporationFraction: number;
  skinToGarmentTransferFraction: number | Record<string, number> | null;
  garmentEvaporationRateGPerMin: number | Record<string, number> | null;
  dryingRatesGPerMin: DesignDryingRates | null;
  outdoorRainCatchGPerMmPerMin: DesignRainCatch | null;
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
  shower: createDefaultShowerState() as ShowerState,
};

export const fields = {
  wornLayerIds: { unit: 'layerId[]', mode: 'absolute' },
  wardrobe: { unit: 'record', mode: 'absolute' },
  skinSurface: { unit: 'record', mode: 'absolute' },
  moistureLedger: { unit: 'g', mode: 'absolute' },
  moistureConfig: { unit: 'record', mode: 'absolute' },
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
  const dry = requireParameter(parameters, `clothing.${layerId}.dryExchangeMultiplier`);
  const evaporation = requireParameter(parameters, `clothing.${layerId}.evaporationMultiplier`);
  if (!Number.isFinite(dry) || dry <= 0 || dry > 1
    || !Number.isFinite(evaporation) || evaporation < 0 || evaporation > 1) {
    throw new Error(`clothing.${layerId}: expected dry multiplier in (0, 1] and evaporation multiplier in [0, 1]`);
  }
  return [layerId, { dry, evaporation }] as const;
}));

export function clothingMultipliers(wornLayerIds: readonly string[] = []) {
  let dryExchangeMultiplier = 1;
  let evaporationMultiplier = 1;
  for (const layerId of new Set(wornLayerIds)) {
    const layer = layers.get(layerId);
    if (!layer) continue;
    dryExchangeMultiplier *= layer.dry;
    evaporationMultiplier *= layer.evaporation;
  }
  return { dryExchangeMultiplier, evaporationMultiplier };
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

  // Allow pure drying-only explicit design configs without forcing sweat transfer config.
  const hasSweatConfig = covered !== null && weightSum > 0;
  if (!hasSweatConfig && dryingRatesGPerMin === null && garmentEvaporationRateGPerMin === null && outdoorRainCatchGPerMmPerMin === null) {
    return null;
  }
  if (weightSum > 0) {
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

  return {
    coveredBodyAreaFraction: covered ?? 0,
    zoneWeights,
    zoneAreaM2,
    skinEvaporationFraction: skinEvap,
    skinToGarmentTransferFraction: normalizeRateOrMap(raw.skinToGarmentTransferFraction, { max: 1 }),
    garmentEvaporationRateGPerMin,
    dryingRatesGPerMin,
    outdoorRainCatchGPerMmPerMin,
  };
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

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const worn = new Set(prev?.wornLayerIds ?? initialState.wornLayerIds);
  const wardrobe = cloneWardrobe(prev?.wardrobe);
  const skinSurface = cloneSkinSurface(prev?.skinSurface);
  const moistureLedger = cloneLedger(prev?.moistureLedger);
  let moistureConfig = normalizeMoistureConfig(prev?.moistureConfig);
  const shower = cloneShowerState(prev?.shower) as ShowerState;
  const dtMin = typeof io.dt === 'number' && Number.isFinite(io.dt) && io.dt > 0 ? io.dt / 60 : 1;
  const simSec = typeof io.simulatedSeconds === 'number' && Number.isFinite(io.simulatedSeconds) && io.simulatedSeconds >= 0
    ? io.simulatedSeconds
    : null;
  const climateSnapshot = io.read('climate');
  const sleepSnapshot = io.read('sleep');
  let roundIndoor = (climateSnapshot?.exposure?.environment ?? 'indoor') === 'indoor';
  let roundInBed = climateSnapshot?.bed?.inBed === true;
  let roundSleeping = sleepSnapshot?.sleeping === true;
  const wasShowerActive = shower.active;
  let startedSweatClearedG = 0;
  let changed = false;

  function settleShowerEnd(reason: ShowerEndReason): boolean {
    if (!shower.active) return false;
    shower.active = false;
    shower.endedAtSimSec = simSec;
    shower.endReason = reason;
    changed = true;
    return true;
  }

  // 1. Round-start paid sweat moisture flow (only when explicit design sweat transfer config is active).
  const rawSweatMl = io.read('skin')?.sweatVolumeMl;
  const paidSweatG = typeof rawSweatMl === 'number' && Number.isFinite(rawSweatMl) && rawSweatMl > 0
    ? rawSweatMl
    : 0;

  if (moistureConfig !== null && Object.keys(moistureConfig.zoneWeights).length > 0 && paidSweatG > 0) {
    moistureLedger.sweatInG += paidSweatG;
    const coveredSweatG = paidSweatG * moistureConfig.coveredBodyAreaFraction;
    const uncoveredSweatG = Math.max(0, paidSweatG - coveredSweatG);
    moistureLedger.sweatUncoveredG += uncoveredSweatG;

    // Pick worn base-first garments covering each zone (ordered by instance insertion).
    const wornGarments = Object.values(wardrobe).filter((item) => item.location === 'worn');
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

      // Skin -> garment contact transfer (deducted from skin, added identically to garment).
      if (skinZone.sweatG > 0) {
        for (const garment of wornGarments) {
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
          moistureLedger.sweatToClothingG += transferredG;
          garment.cleanliness = 'sweaty';
        }
      }

      skinSurface.zones[zone] = skinZone;
    }
    changed = true;
  }

  // 2. Natural drying on tick (indoor vs outdoor climate separated) + raw wet-duration tracking.
  //    Auto-deduction happens ONLY when an explicit design-labeled rate applies and the required
  //    environment is known; uncalibrated fabrics/environments stay unknown (0 deduction) without
  //    fabricating drying times, humidity multipliers, or odor thresholds.
  for (const garment of Object.values(wardrobe)) {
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
          changed = true;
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
            changed = true;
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
          const evap = evaporateGarmentTotal(garment, explicitRate * dtMin, moistureLedger);
          const nextStatus: DryingRateStatus = garmentWaterTotals(garment).totalG <= 1e-9
            ? 'not_drying'
            : 'explicit_design_rate';
          if (evap > 0 || garment.dryingRateStatus !== nextStatus) {
            garment.dryingRateStatus = nextStatus;
            changed = true;
          }
        } else if (garment.dryingRateStatus !== 'uncalibrated_unknown') {
          garment.dryingRateStatus = 'uncalibrated_unknown';
          changed = true;
        }
      } else if (garment.dryingRateStatus !== 'not_drying') {
        garment.dryingRateStatus = 'not_drying';
        changed = true;
      }
    } else if (garment.location === 'worn' && moistureConfig?.garmentEvaporationRateGPerMin !== null && before.totalG > 1e-9) {
      const rateGPerMin = resolveGarmentSetting(moistureConfig?.garmentEvaporationRateGPerMin ?? null, garment);
      if (rateGPerMin !== null && rateGPerMin > 0) {
        const evap = evaporateGarmentTotal(garment, rateGPerMin * dtMin, moistureLedger);
        if (evap > 0) changed = true;
      }
    } else if (garment.dryingRateStatus !== 'not_drying') {
      garment.dryingRateStatus = 'not_drying';
      changed = true;
    }

    // Raw wet-duration tracking (separates clean washed rinse-wet from sweaty laundry-wet; odor stays null).
    const after = garmentWaterTotals(garment);
    if (after.totalG > 1e-9) {
      garment.wetDurationMin += dtMin;
      if (after.sweatG > 1e-9) {
        garment.sweatyWetDurationMin += dtMin;
        garment.rinseWetDurationMin = 0;
      } else if (after.rinseG > 1e-9) {
        garment.rinseWetDurationMin += dtMin;
        garment.sweatyWetDurationMin = 0;
      } else {
        garment.sweatyWetDurationMin = 0;
        garment.rinseWetDurationMin = 0;
      }
      changed = true;
    } else if (garment.wetDurationMin > 0 || garment.sweatyWetDurationMin > 0 || garment.rinseWetDurationMin > 0) {
      garment.wetDurationMin = 0;
      garment.sweatyWetDurationMin = 0;
      garment.rinseWetDurationMin = 0;
      changed = true;
    }
  }

  // 3. Ongoing shower elapsed progression via Gateway's single io.dt clock (no countdown or auto-stop).
  if (wasShowerActive) {
    shower.elapsedMin += dtMin;
    changed = true;
  }

  // 4. Process actions (preserve legacy layerId behavior; support instanceId, wardrobe ops, and shower).
  for (const action of io.actions) {
    const type = action?.type;

    if (type === 'set_environment') {
      const envOp = action.op;
      if (envOp === 'set_exposure') {
        if (action.environment === 'outdoor_sheltered' || action.environment === 'outdoor_exposed') {
          roundIndoor = false;
          roundInBed = false;
          settleShowerEnd('interrupted_outdoor');
        } else if (action.environment === 'indoor') {
          roundIndoor = true;
        }
      } else if (envOp === 'enter_bed') {
        if (roundIndoor && validateBedAcEnvironmentAction(action) === null) {
          roundInBed = true;
          settleShowerEnd('interrupted_bed');
        }
      } else if (envOp === 'leave_bed') {
        roundInBed = false;
      }
      continue;
    }

    if (type === 'sleep') {
      roundSleeping = true;
      settleShowerEnd('interrupted_sleep');
      continue;
    }

    if (type === 'wake_up') {
      roundSleeping = false;
      continue;
    }

    if (isValidExerciseAction(action)) {
      settleShowerEnd('interrupted_exercise');
      continue;
    }

    if (type === 'wear_layer') {
      if (isSafeKey(action.instanceId)) {
        const garment = wardrobe[action.instanceId.trim()];
        if (!garment) continue;
        if (garment.location !== 'worn') {
          garment.location = 'worn';
          garment.dryingContext = null;
          garment.dryingRateStatus = 'not_drying';
          if (garment.cleanliness === 'clean') garment.cleanliness = 'worn_clean';
          settleShowerEnd('interrupted_wear');
          changed = true;
        }
        const tpl = getGarmentTemplate(garment.templateId);
        if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId) && !worn.has(tpl.thermalLayerId)) {
          worn.add(tpl.thermalLayerId);
          settleShowerEnd('interrupted_wear');
          changed = true;
        }
        continue;
      }
      if (typeof action.layerId === 'string' && layers.has(action.layerId) && !worn.has(action.layerId)) {
        worn.add(action.layerId);
        settleShowerEnd('interrupted_wear');
        changed = true;
      }
      continue;
    }

    if (type === 'remove_layer') {
      if (isSafeKey(action.instanceId)) {
        const garment = wardrobe[action.instanceId.trim()];
        if (!garment || garment.location !== 'worn') continue;
        const requestedTarget = typeof action.targetLocation === 'string'
          && GARMENT_LOCATIONS.includes(action.targetLocation)
          && action.targetLocation !== 'worn'
          ? action.targetLocation as 'stored' | 'laundry' | 'drying'
          : defaultRemovalLocation(garment);
        garment.location = requestedTarget;
        garment.dryingContext = requestedTarget === 'drying' ? parseDryingContext(action.dryingContext) : null;
        if (requestedTarget !== 'drying') garment.dryingRateStatus = 'not_drying';
        const tpl = getGarmentTemplate(garment.templateId);
        if (
          tpl?.thermalLayerId
          && !hasOtherWornWithLayer(wardrobe, garment.instanceId, tpl.thermalLayerId)
        ) {
          worn.delete(tpl.thermalLayerId);
        }
        changed = true;
        continue;
      }
      if (typeof action.layerId === 'string' && layers.has(action.layerId) && worn.delete(action.layerId)) {
        changed = true;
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
        changed = true;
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
        settleShowerEnd('interrupted_wear');
      }
      changed = true;
      continue;
    }

    if (op === 'wear' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment) continue;
      if (garment.location !== 'worn') {
        garment.location = 'worn';
        garment.dryingContext = null;
        garment.dryingRateStatus = 'not_drying';
        if (garment.cleanliness === 'clean') garment.cleanliness = 'worn_clean';
        settleShowerEnd('interrupted_wear');
        changed = true;
      }
      const tpl = getGarmentTemplate(garment.templateId);
      if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId) && !worn.has(tpl.thermalLayerId)) {
        worn.add(tpl.thermalLayerId);
        settleShowerEnd('interrupted_wear');
        changed = true;
      }
      continue;
    }

    if (op === 'remove' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment || garment.location !== 'worn') continue;
      const target = typeof action.targetLocation === 'string'
        && GARMENT_LOCATIONS.includes(action.targetLocation)
        && action.targetLocation !== 'worn'
        ? action.targetLocation as 'stored' | 'laundry' | 'drying'
        : defaultRemovalLocation(garment);
      garment.location = target;
      garment.dryingContext = target === 'drying' ? parseDryingContext(action.dryingContext) : null;
      if (target !== 'drying') garment.dryingRateStatus = 'not_drying';
      const tpl = getGarmentTemplate(garment.templateId);
      if (tpl?.thermalLayerId && !hasOtherWornWithLayer(wardrobe, garment.instanceId, tpl.thermalLayerId)) {
        worn.delete(tpl.thermalLayerId);
      }
      changed = true;
      continue;
    }

    if (op === 'hang' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment || garment.location === 'worn') continue;
      const nextContext = parseDryingContext(action.dryingContext);
      if (garment.location !== 'drying' || garment.dryingContext !== nextContext) {
        garment.location = 'drying';
        garment.dryingContext = nextContext;
        changed = true;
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
        changed = true;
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
      const rinseWaterG = finiteNonNeg(action.rinseWaterG);
      const addedRinse = distributeAddToGarmentZones(garment, rinseWaterG, 'rinseG', moistureConfig);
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
      changed = true;
      continue;
    }

    if (op === 'dry_garment' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      const evaporateG = finiteNonNeg(action.evaporateG);
      if (!garment || evaporateG <= 0) continue;
      const evap = evaporateGarmentTotal(garment, evaporateG, moistureLedger);
      if (evap > 0) changed = true;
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
      changed = true;
      continue;
    }

    if (op === 'start_shower') {
      if (validateShowerWardrobeAction(action) !== null) continue;
      if (shower.active) continue;
      if (!roundIndoor || roundInBed || roundSleeping) continue;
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
      startedSweatClearedG = clearedOnStart;

      shower.active = true;
      shower.startedAtSimSec = simSec;
      shower.endedAtSimSec = null;
      shower.elapsedMin = 0;
      shower.endReason = null;
      shower.skinWet = true;
      shower.wetZones = [...zones];
      changed = true;
      continue;
    }

    if (op === 'end_shower') {
      if (validateShowerWardrobeAction(action) !== null) continue;
      settleShowerEnd('manual_stop');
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
        z.sweatG = 0;
        z.rinseG = 0;
        z.otherG = 0;
        changed = true;
      }
      if (shower.skinWet || shower.wetZones.length > 0) {
        if (action.zones === undefined) {
          shower.wetZones = [];
          shower.skinWet = false;
          changed = true;
        } else {
          const wipedSet = new Set(selectZones(action.zones, GARMENT_ZONES));
          const remaining = shower.wetZones.filter((z) => !wipedSet.has(z));
          if (remaining.length !== shower.wetZones.length) {
            shower.wetZones = remaining;
            shower.skinWet = remaining.length > 0;
            changed = true;
          }
        }
      }
      continue;
    }

    if (op === 'configure_moisture') {
      moistureConfig = action.config === null ? null : normalizeMoistureConfig(action.config);
      changed = true;
    }
  }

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

  if (changed) {
    io.write({
      wornLayerIds: [...worn],
      wardrobe,
      skinSurface,
      moistureLedger,
      moistureConfig,
      shower,
    });
  }
}
