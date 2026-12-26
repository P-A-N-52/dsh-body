/*
 * 核心温度的唯一写者 + 分区冷热体感与冷热暴露记录。轮初的氧耗和低于有效设定点的寒战供热，
 * 带符号的干交换和实际蒸发分账。只读取上轮已支付的皮肤汗液，本轮不扣水；空气温湿度/衣层
 * 改变交换速率，不直接改温度。
 * SRC-CRAMER-2019 / cramer-2019（skin/references/notes，§§2–3）支持热量分账和压差上限；
 * SRC-ALBERWALLERSTROM-1985 / alber-wallerstrom-1985（同目录，§§2–3、原文摘要）支持湿热下
 * 汗液实际分泌量不等于蒸发量；SRC-KRAUCHI-1994 与 SRC-WENGER-1976 经
 * `thermoregulation.vasodilationGain` 的 source/机制方向仅支撑外周血管舒张散热方向，
 * 数值本身为 design。这不是量热法复刻：参考面温度、传导系数与衣层倍率均为 design。
 *
 * `thermoregulation.setpointC` 配置静态正常基线，可经清单预设与个体参数覆盖；正常核心带与
 * 空气舒适带不进入热账。轮末写出的 `setpointC` 是含昼夜/睡眠调整的动态目标，永不含发热或
 * 黄体偏移；`feverSetpointOffsetC` 是当轮从 `feverDrive` 一次采用的有效偏移，
 * `lutealSetpointOffsetC` 由轮初 `ovaries.progesteroneNmolL` 经自身三参数即时计算（可选部位，
 * 无卵巢/非有限/负值按 0，无 phase 门控），`effectiveSetpointC = setpointC +
 * feverSetpointOffsetC + lutealSetpointOffsetC`；两偏移均不写回参数配置。
 * 黄体期证据：SRC-STEPHENSON-1985（健康有排卵女性 n=4，静息食管温黄体期较卵泡期平均高
 * 0.3 °C，仅摘要；支撑清醒静息保守锚）与 SRC-BAKER-2020 / SRC-HESSEMER-1985 /
 * SRC-STACHENFELD-2000 / SRC-CAGNACCI-1996 / SRC-ECOCHARD-2022 / SRC-SHILAIH-2018
 * （见 `organs/human-organs/ovaries/references/notes/`，范围 0.3–0.7 °C 与孕酮单调/饱和方向）；
 * 参数 `lutealSetpointOffsetMaxC = 0.3 °C` 为 `prior`，孕酮 floor/ceiling 为 `design`，
 * 均非 `validated`。
 *
 * 分区体感（design）：`regionalThermal` 按 12 个分区（七个皮肤分区 + 头、面、颈、手、足）
 * 输出皮温代理与方向分开的 coldMm/heatMm（0–100），详见 lib/regional-thermal.js。
 * 分区皮温供体感与腹冷反应读取，不回灌全身热账。逐件干热阻 Rᵢ（整身等效，m²·K/W）经
 * `thermoregulation.garmentResistance.<templateId>` 注入，所有单件及未覆盖的抽象
 * `tshirt`/`jacket` 统一按整身等效串联热阻计算，蒸发倍率仍独立由 `clothing.parameters.json` 维护。
 * 湿衣保温折减系数为 design。
 * SRC-LUO-2020（skin/references/notes/luo-2020.md，摘要）仅支持局部冷热感受有差异；
 * SRC-HELLAND-2025（skeletal-muscle/references/notes/helland-2025.md，结果）仅支持湿衣冷暴露方向。
 * 室外 10 m 风速按 `wind10mToLocalFactor` / `shelteredWindMultiplier` 折算为局部风速，室内仅消费
 * `climate.indoor.airSpeedMs`（绝不让室外风覆盖室内）；短波太阳辐射热负荷仅在 `outdoor_exposed` 且
 * 非 `stale`、存在显式 `shortwaveRadiationWm2` 时生效（严禁由 UV 指数或 `lightLux` 跨量纲推算）。
 * 全部风/辐射换算与增益均为 design。
 * `thermalExposure` 按轮初气温/湿度/暴露类型划分环境段，累计段时长与极值、同侧冷/热
 * 暴露秒数（需成对的空气舒适带，缺带为 null）、核心温起止/趋势与相对正常带的偏离；
 * 转暖后仍下降、转凉后仍升温照实记录。参数证据见同目录
 * `thermoregulation.parameters.json`；昼夜振幅与睡眠下调为工程假设，不建皮肤分区真实
 * 组织温度、寒战肌肉做功、临床发热或低温症、黄体期昼夜振幅减弱/低谷延迟/夜间放大或
 * 雌激素修饰；HPA 与自主神经冷响应仍只读 `setpointC` 基线，本次不接发热/黄体偏移，
 * 也不接心率/困倦；分区体感不能称 validated。
 */
import { resolveCircadianHour } from '../../../lib/circadian.js';
import {
  finiteOr,
  getBodyProfile,
  getNumericParameterOverride,
  getParameterOverride,
  getThermalProfile,
  hasParameterOverride,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import { stepRegionalThermal, ZONE_AREA_FRACTIONS } from '../../../lib/regional-thermal.js';
import { computeMostellerBsaM2 } from '../../../lib/wardrobe.js';
import { garmentInsulation } from '../../../lib/garment-insulation.js';
import {
  DEFAULT_SHELTERED_WIND_MULTIPLIER,
  DEFAULT_WIND_10M_TO_LOCAL_FACTOR,
  resolveEffectiveLocalWindMs,
  saturationPressureKpa,
} from '../../../lib/garment-exposure.js';
import { defaultClimate } from '../../body-inputs/climate-state.js';
import { clothingMultipliers } from '../../body-inputs/clothing.ts';
import { nonnegativeFeverOffsetC, type PublishedThermalInput } from './thermoregulation-fever.ts';

export const id = 'thermoregulation';
export const actionTypes: string[] = [];

type ZoneThermal = {
  skinTemperatureC: number;
  targetSkinTemperatureC: number;
  deviationC: number;
  coldMm: number;
  heatMm: number;
  vasoconstriction: boolean | null;
  wetness: number;
  skinWaterG: number;
  garmentWaterG: number;
  wetGarments: { instanceId: string; templateId: string; waterG: number }[];
  garmentResistanceM2KW: number | null;
  hasUnknownGarments: boolean;
};

type ExposureSegment = {
  environment: string;
  startSimSec: number;
  durationSec: number;
  startAirTemperatureC: number;
  startRelativeHumidityPct: number;
  minAirTemperatureC: number;
  maxAirTemperatureC: number;
  minRelativeHumidityPct: number;
  maxRelativeHumidityPct: number;
};

type EndedSegment = ExposureSegment & {
  endSimSec: number;
  endAirTemperatureC: number;
  endRelativeHumidityPct: number;
  endReason: 'environment_changed';
};

type ThermalExposure = {
  currentSegment: ExposureSegment | null;
  lastSegmentEnd: EndedSegment | null;
  side: 'cold' | 'heat' | 'neutral' | null;
  sameSideContinuousSec: number | null;
  startCoreC: number;
  endCoreC: number;
  coreTrendCPerMin: number;
  airTrendCPerMin: number;
  coreDeviationFromNormalBandC: number;
  coreRegressingToNormalBand: boolean;
  inputs: {
    windSpeed10mMs: number | null;
    localWindSpeedMs: number | null;
    windSource: 'none' | 'indoor_air_speed' | 'outdoor_sheltered_10m' | 'outdoor_exposed_10m';
    windFactor: number;
    solarInputAvailable: boolean;
    shortwaveRadiationWm2: number | null;
    activityIntensity: number | null;
    comfortBandAvailable: boolean;
  };
};

type HeatBalance = {
  dtMin: number;
  coreTemperatureStartC: number;
  effectiveSetpointC: number;
  heatCapacityKcalPerC: number;
  airTemperatureC: number;
  relativeHumidityPct: number;
  dryExchangeMultiplier: number;
  evaporationMultiplier: number;
  baseConductanceKcalMinPerC: number;
  vasodilationConductanceKcalMinPerC: number;
  vaporPressureDeficitKpa: number;
  paidSweatMl: number;
  evaporationLimitMl: number;
  evaporatedSweatMl: number;
  unevaporatedSweatMl: number;
  metabolicHeatKcal: number;
  shiveringHeatKcal: number;
  solarHeatGainKcal: number;
  dryHeatLossKcal: number;
  evaporativeHeatLossKcal: number;
  netHeatKcal: number;
  clamped: boolean;
  windFactor: number;
  activityIntensity: number | null;
  garmentThermal: ReturnType<typeof garmentInsulation>['garmentThermal'];
};

type ThermoregulationState = {
  coreTemperatureC: number;
  setpointC: number;
  feverSetpointOffsetC: number;
  lutealSetpointOffsetC: number;
  effectiveSetpointC: number;
  heatBalance: HeatBalance | null;
  regionalThermal: Record<string, ZoneThermal> | null;
  thermalExposure: ThermalExposure | null;
};

type ClimateSnapshot = {
  airTemperatureC?: unknown;
  relativeHumidityPct?: unknown;
  exposure?: Readonly<{ environment?: unknown }> | null;
  indoor?: Readonly<{ airSpeedMs?: unknown }> | null;
  outdoor?: Readonly<{
    windSpeed10mMs?: unknown;
    shortwaveRadiationWm2?: unknown;
    stale?: unknown;
  }> | null;
};

type ClothingSnapshot = {
  wornLayerIds?: readonly string[];
  moistureConfig?: Readonly<{ exposure?: unknown }> | null;
  wardrobe?: Readonly<Record<string, {
    instanceId?: unknown;
    templateId?: unknown;
    location?: unknown;
    zoneWaterG?: unknown;
  }>>;
  skinSurface?: Readonly<{ zones?: unknown }> | null;
};

type IO = PublishedThermalInput & {
  read(id: 'thermoregulation'): Readonly<Partial<ThermoregulationState>> | undefined;
  read(id: 'bloodOxygen'): Readonly<{ oxygenConsumptionMlMin?: unknown }> | undefined;
  read(id: 'skin'): Readonly<{ sweatVolumeMl?: unknown }> | undefined;
  read(id: 'sleep'): Readonly<{ sleeping?: unknown }> | undefined;
  read(id: 'climate'): Readonly<ClimateSnapshot> | undefined;
  read(id: 'clothing'): Readonly<ClothingSnapshot> | undefined;
  read(id: 'physicalActivity'): Readonly<{ intensity?: unknown; remainingExerciseMin?: unknown }> | undefined;
  read(id: 'ovaries'): Readonly<{ progesteroneNmolL?: unknown; phase?: unknown }> | undefined;
  readonly dt: number;
  readonly simulatedSeconds?: number;
  readonly wallTimeMs?: number;
  getThermalProfile?: typeof getThermalProfile;
  write(next: ThermoregulationState): void;
};

const parameters = loadParameters(new URL('./thermoregulation.parameters.json', import.meta.url));
const setpointC = requireParameter(parameters, 'thermoregulation.setpointC');
const heatCapacityKcalPerC = scaleByBodyWeight(
  requireParameter(parameters, 'thermoregulation.heatCapacityKcalPerC'),
  'thermoregulation.heatCapacityKcalPerC',
);
const metabolicFactor = requireParameter(parameters, 'thermoregulation.metabolicFactor');
const shiveringGain = scaleByBodyWeight(
  requireParameter(parameters, 'thermoregulation.shiveringGain'),
  'thermoregulation.shiveringGain',
);
const baseConductanceKcalMinPerC = Math.max(0, scaleByBodyWeight(
  requireParameter(parameters, 'thermoregulation.lossGain'),
  'thermoregulation.lossGain',
));
const evaporationKcalPerMl = requireParameter(parameters, 'thermoregulation.evaporationKcalPerMl');
const evaporationReferenceTemperatureC = requireParameter(parameters, 'thermoregulation.evaporationReferenceTemperatureC');
const evaporationConductanceMlMinPerKpa = Math.max(0, scaleByBodyWeight(
  requireParameter(parameters, 'thermoregulation.evaporationConductanceMlMinPerKpa'),
  'thermoregulation.evaporationConductanceMlMinPerKpa',
));
const circadianAmplitudeC = requireParameter(parameters, 'thermoregulation.circadianAmplitudeC');
const circadianPeakHour = requireParameter(parameters, 'thermoregulation.circadianPeakHour');
const sleepSetpointOffsetC = requireParameter(parameters, 'thermoregulation.sleepSetpointOffsetC');
const vasodilationGain = scaleByBodyWeight(
  requireParameter(parameters, 'thermoregulation.vasodilationGain'),
  'thermoregulation.vasodilationGain',
);
const maxVasodilationKcalMin = Math.max(0, scaleByBodyWeight(
  requireParameter(parameters, 'thermoregulation.maxVasodilationKcalMin'),
  'thermoregulation.maxVasodilationKcalMin',
));
const lutealSetpointOffsetMaxC = requireParameter(parameters, 'thermoregulation.lutealSetpointOffsetMaxC');
const lutealProgesteroneFloorNmolL = requireParameter(parameters, 'thermoregulation.lutealProgesteroneFloorNmolL');
const lutealProgesteroneCeilingNmolL = requireParameter(parameters, 'thermoregulation.lutealProgesteroneCeilingNmolL');
if (typeof lutealSetpointOffsetMaxC !== 'number' || !Number.isFinite(lutealSetpointOffsetMaxC) || lutealSetpointOffsetMaxC < 0) {
  throw new RangeError('thermoregulation.lutealSetpointOffsetMaxC must be a finite non-negative number');
}
if (typeof lutealProgesteroneFloorNmolL !== 'number' || !Number.isFinite(lutealProgesteroneFloorNmolL) || lutealProgesteroneFloorNmolL < 0) {
  throw new RangeError('thermoregulation.lutealProgesteroneFloorNmolL must be a finite non-negative number');
}
if (typeof lutealProgesteroneCeilingNmolL !== 'number' || !Number.isFinite(lutealProgesteroneCeilingNmolL)
  || lutealProgesteroneCeilingNmolL <= lutealProgesteroneFloorNmolL) {
  throw new RangeError('thermoregulation.lutealProgesteroneCeilingNmolL must be a finite number greater than lutealProgesteroneFloorNmolL');
}

const fallbackBasalOxygenConsumptionMlMin =
  getNumericParameterOverride('bloodOxygen.basalMlMin') ?? scaleByBodyWeight(250);
const vasodilationReferenceGradientC = 12;
const minCoreTemperatureC = 25;
const maxCoreTemperatureC = 45;
const kcalPerMinToWatt = 4184 / 60;

// ---------------------------------------------------------------------------
// 分区/热阻模型参数。老 v3 冻结快照缺这些键时回落到下列 design 冻结值，新体可在参数
// 文件或个体覆盖中调整；显式 null 覆盖或 unset（如 hairband_design）照实保持 null。
// ---------------------------------------------------------------------------
function parameter(values: Record<string, unknown>, key: string, fallback: number): number;
function parameter(values: Record<string, unknown>, key: string, fallback: number | null, allowNull: true): number | null;
function parameter(values: Record<string, unknown>, key: string, fallback: number | null = null, allowNull = false): number | null {
  if (hasParameterOverride(key)) {
    const override = getParameterOverride(key);
    if (typeof override === 'number' && Number.isFinite(override)) return override;
    return allowNull ? null : fallback;
  }
  if (Object.hasOwn(values, key)) {
    const value = values[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return allowNull ? null : fallback;
  }
  return fallback;
}

const zoneParams = {
  sensationGainMmPerC: parameter(parameters, 'thermoregulation.sensationGainMmPerC', 15),
  bareSurfaceResistanceM2KW: parameter(parameters, 'thermoregulation.bareSurfaceResistanceM2KW', 0.13),
  tissueResistanceM2KW: parameter(parameters, 'thermoregulation.tissueResistanceM2KW', 0.06),
  extremityTissueResistanceWarmM2KW: parameter(parameters, 'thermoregulation.extremityTissueResistanceWarmM2KW', 0.05),
  extremityTissueResistanceColdM2KW: parameter(parameters, 'thermoregulation.extremityTissueResistanceColdM2KW', 0.22),
  extremityVasomotorAirMinC: parameter(parameters, 'thermoregulation.extremityVasomotorAirMinC', 15),
  extremityVasomotorAirMaxC: parameter(parameters, 'thermoregulation.extremityVasomotorAirMaxC', 28),
  windGainPerMs: parameter(parameters, 'thermoregulation.windGainPerMs', 0.15),
  wind10mToLocalFactor: parameter(parameters, 'thermoregulation.wind10mToLocalFactor', DEFAULT_WIND_10M_TO_LOCAL_FACTOR),
  shelteredWindMultiplier: parameter(parameters, 'thermoregulation.shelteredWindMultiplier', DEFAULT_SHELTERED_WIND_MULTIPLIER),
  solarProjectedAreaFraction: parameter(parameters, 'thermoregulation.solarProjectedAreaFraction', 0.25),
  solarAbsorptanceBare: parameter(parameters, 'thermoregulation.solarAbsorptanceBare', 0.65),
  solarClothingTransmittance: parameter(parameters, 'thermoregulation.solarClothingTransmittance', 0.35),
  solarRegionalHeatingCPerWm2: parameter(parameters, 'thermoregulation.solarRegionalHeatingCPerWm2', 0.004),
  wetRetentionAtSaturation: parameter(parameters, 'thermoregulation.wetRetentionAtSaturation', 0.4),
  garmentWetnessSaturationGPerM2: parameter(parameters, 'thermoregulation.garmentWetnessSaturationGPerM2', 100),
  skinWaterSaturationG: parameter(parameters, 'thermoregulation.skinWaterSaturationG', 5),
  wetSkinEvapCoolingMaxC: parameter(parameters, 'thermoregulation.wetSkinEvapCoolingMaxC', 2),
  vpdReferenceKpa: parameter(parameters, 'thermoregulation.vpdReferenceKpa', 2),
  zones: {
    chest: {
      neutralC: parameter(parameters, 'thermoregulation.zone.chest.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.chest.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.chest.tauMin', 20),
      sensitivity: parameter(parameters, 'thermoregulation.zone.chest.sensitivity', 1.2),
    },
    abdomen: {
      neutralC: parameter(parameters, 'thermoregulation.zone.abdomen.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.abdomen.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.abdomen.tauMin', 20),
      sensitivity: parameter(parameters, 'thermoregulation.zone.abdomen.sensitivity', 1.4),
    },
    upperBack: {
      neutralC: parameter(parameters, 'thermoregulation.zone.upperBack.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.upperBack.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.upperBack.tauMin', 20),
      sensitivity: parameter(parameters, 'thermoregulation.zone.upperBack.sensitivity', 1.1),
    },
    lowerBack: {
      neutralC: parameter(parameters, 'thermoregulation.zone.lowerBack.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.lowerBack.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.lowerBack.tauMin', 20),
      sensitivity: parameter(parameters, 'thermoregulation.zone.lowerBack.sensitivity', 1.1),
    },
    shouldersArms: {
      neutralC: parameter(parameters, 'thermoregulation.zone.shouldersArms.neutralC', 33),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.shouldersArms.bandHalfC', 1.5),
      tauMin: parameter(parameters, 'thermoregulation.zone.shouldersArms.tauMin', 15),
      sensitivity: parameter(parameters, 'thermoregulation.zone.shouldersArms.sensitivity', 0.9),
    },
    hipsThighs: {
      neutralC: parameter(parameters, 'thermoregulation.zone.hipsThighs.neutralC', 33),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.hipsThighs.bandHalfC', 1.5),
      tauMin: parameter(parameters, 'thermoregulation.zone.hipsThighs.tauMin', 18),
      sensitivity: parameter(parameters, 'thermoregulation.zone.hipsThighs.sensitivity', 1),
    },
    lowerLegs: {
      neutralC: parameter(parameters, 'thermoregulation.zone.lowerLegs.neutralC', 32),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.lowerLegs.bandHalfC', 1.5),
      tauMin: parameter(parameters, 'thermoregulation.zone.lowerLegs.tauMin', 12),
      sensitivity: parameter(parameters, 'thermoregulation.zone.lowerLegs.sensitivity', 0.9),
    },
    head: {
      neutralC: parameter(parameters, 'thermoregulation.zone.head.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.head.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.head.tauMin', 10),
      sensitivity: parameter(parameters, 'thermoregulation.zone.head.sensitivity', 1.3),
    },
    hands: {
      neutralC: parameter(parameters, 'thermoregulation.zone.hands.neutralC', 31),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.hands.bandHalfC', 2.5),
      tauMin: parameter(parameters, 'thermoregulation.zone.hands.tauMin', 8),
      sensitivity: parameter(parameters, 'thermoregulation.zone.hands.sensitivity', 1.1),
    },
    feet: {
      neutralC: parameter(parameters, 'thermoregulation.zone.feet.neutralC', 30),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.feet.bandHalfC', 2.5),
      tauMin: parameter(parameters, 'thermoregulation.zone.feet.tauMin', 12),
      sensitivity: parameter(parameters, 'thermoregulation.zone.feet.sensitivity', 1),
    },
    face: {
      neutralC: parameter(parameters, 'thermoregulation.zone.face.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.face.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.face.tauMin', 9),
      sensitivity: parameter(parameters, 'thermoregulation.zone.face.sensitivity', 1.45),
    },
    neck: {
      neutralC: parameter(parameters, 'thermoregulation.zone.neck.neutralC', 34),
      bandHalfC: parameter(parameters, 'thermoregulation.zone.neck.bandHalfC', 1),
      tauMin: parameter(parameters, 'thermoregulation.zone.neck.tauMin', 12),
      sensitivity: parameter(parameters, 'thermoregulation.zone.neck.sensitivity', 1.4),
    },
  },
};

// 分母和衰减系数在载入时检查，避免失效配置等到穿上湿衣后才破坏热账。
for (const key of [
  'bareSurfaceResistanceM2KW', 'tissueResistanceM2KW', 'extremityTissueResistanceWarmM2KW',
  'extremityTissueResistanceColdM2KW', 'garmentWetnessSaturationGPerM2', 'skinWaterSaturationG', 'vpdReferenceKpa',
] as const) {
  if (zoneParams[key] <= 0) throw new RangeError(`thermoregulation.${key} must be positive`);
}
for (const [zone, settings] of Object.entries(zoneParams.zones)) {
  if (settings.tauMin <= 0) throw new RangeError(`thermoregulation.zone.${zone}.tauMin must be positive`);
}
if (zoneParams.wetRetentionAtSaturation < 0 || zoneParams.wetRetentionAtSaturation > 1) {
  throw new RangeError('thermoregulation.wetRetentionAtSaturation must be between 0 and 1');
}
if (zoneParams.windGainPerMs < 0) throw new RangeError('thermoregulation.windGainPerMs must be non-negative');
if (zoneParams.wind10mToLocalFactor < 0 || zoneParams.wind10mToLocalFactor > 1) {
  throw new RangeError('thermoregulation.wind10mToLocalFactor must be between 0 and 1');
}
if (zoneParams.shelteredWindMultiplier < 0 || zoneParams.shelteredWindMultiplier > 1) {
  throw new RangeError('thermoregulation.shelteredWindMultiplier must be between 0 and 1');
}
if (zoneParams.solarProjectedAreaFraction < 0 || zoneParams.solarProjectedAreaFraction > 1) {
  throw new RangeError('thermoregulation.solarProjectedAreaFraction must be between 0 and 1');
}
if (zoneParams.solarAbsorptanceBare < 0 || zoneParams.solarAbsorptanceBare > 1) {
  throw new RangeError('thermoregulation.solarAbsorptanceBare must be between 0 and 1');
}
if (zoneParams.solarClothingTransmittance < 0 || zoneParams.solarClothingTransmittance > 1) {
  throw new RangeError('thermoregulation.solarClothingTransmittance must be between 0 and 1');
}
if (zoneParams.solarRegionalHeatingCPerWm2 < 0) {
  throw new RangeError('thermoregulation.solarRegionalHeatingCPerWm2 must be non-negative');
}

const resistances = {
  cotton_tshirt_raccuglia2018: parameter(parameters, 'thermoregulation.garmentResistance.cotton_tshirt_raccuglia2018', 0.015, true),
  polyester_sport_shirt_raccuglia2018: parameter(parameters, 'thermoregulation.garmentResistance.polyester_sport_shirt_raccuglia2018', 0.015, true),
  blend_tshirt_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.blend_tshirt_uncalibrated', 0.015, true),
  jacket_design: parameter(parameters, 'thermoregulation.garmentResistance.jacket_design', 0.065, true),
  blend_long_sleeve_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.blend_long_sleeve_uncalibrated', 0.03, true),
  hoodie_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.hoodie_uncalibrated', 0.045, true),
  denim_jeans_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.denim_jeans_uncalibrated', 0.04, true),
  athletic_shorts_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.athletic_shorts_uncalibrated', 0.012, true),
  blouse_shirt_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.blouse_shirt_uncalibrated', 0.015, true),
  knit_cardigan_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.knit_cardigan_uncalibrated', 0.035, true),
  aline_skirt_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.aline_skirt_uncalibrated', 0.015, true),
  one_piece_dress_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.one_piece_dress_uncalibrated', 0.025, true),
  tights_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.tights_uncalibrated', 0.01, true),
  nightgown_uncalibrated: parameter(parameters, 'thermoregulation.garmentResistance.nightgown_uncalibrated', 0.02, true),
  underwear_top_design: parameter(parameters, 'thermoregulation.garmentResistance.underwear_top_design', 0.005, true),
  underwear_bottom_design: parameter(parameters, 'thermoregulation.garmentResistance.underwear_bottom_design', 0.005, true),
  bodystocking_footed_thin_design: parameter(parameters, 'thermoregulation.garmentResistance.bodystocking_footed_thin_design', 0.02, true),
  tights_fleece_design: parameter(parameters, 'thermoregulation.garmentResistance.tights_fleece_design', 0.045, true),
  bikini_top_design: parameter(parameters, 'thermoregulation.garmentResistance.bikini_top_design', 0.004, true),
  bikini_bottom_design: parameter(parameters, 'thermoregulation.garmentResistance.bikini_bottom_design', 0.004, true),
  swimsuit_sport_onepiece_design: parameter(parameters, 'thermoregulation.garmentResistance.swimsuit_sport_onepiece_design', 0.01, true),
  swimsuit_skirt_onepiece_design: parameter(parameters, 'thermoregulation.garmentResistance.swimsuit_skirt_onepiece_design', 0.012, true),
  sun_shirt_design: parameter(parameters, 'thermoregulation.garmentResistance.sun_shirt_design', 0.015, true),
  maid_dress_design: parameter(parameters, 'thermoregulation.garmentResistance.maid_dress_design', 0.03, true),
  apron_design: parameter(parameters, 'thermoregulation.garmentResistance.apron_design', 0.008, true),
  hairband_design: parameter(parameters, 'thermoregulation.garmentResistance.hairband_design', null, true),
  short_socks_design: parameter(parameters, 'thermoregulation.garmentResistance.short_socks_design', 0.01, true),
  shoes_design: parameter(parameters, 'thermoregulation.garmentResistance.shoes_design', 0.02, true),
};
const { weightKg, heightCm } = getBodyProfile();
const bodySurfaceAreaM2 = computeMostellerBsaM2(weightKg, heightCm);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export const initialState: ThermoregulationState = {
  coreTemperatureC: setpointC,
  setpointC,
  feverSetpointOffsetC: 0,
  lutealSetpointOffsetC: 0,
  effectiveSetpointC: setpointC,
  heatBalance: null,
  regionalThermal: null,
  thermalExposure: null,
};

export const fields = {
  coreTemperatureC: { unit: '°C', mode: 'absolute' },
  setpointC: { unit: '°C', mode: 'absolute' },
  feverSetpointOffsetC: { unit: '°C', mode: 'absolute' },
  lutealSetpointOffsetC: { unit: '°C', mode: 'absolute' },
  effectiveSetpointC: { unit: '°C', mode: 'absolute' },
  heatBalance: { unit: 'record', mode: 'absolute' },
  regionalThermal: { unit: 'record', mode: 'absolute' },
  thermalExposure: { unit: 'record', mode: 'absolute' },
};

function baselineSetpointC(wallTimeMs: number | undefined, sleeping: boolean): number {
  const circadianDelta = typeof wallTimeMs === 'number' && Number.isFinite(wallTimeMs)
    ? circadianAmplitudeC
      * Math.cos((2 * Math.PI * (resolveCircadianHour(wallTimeMs) - circadianPeakHour)) / 24)
    : 0;
  return setpointC + circadianDelta - (sleeping ? sleepSetpointOffsetC : 0);
}

function shiveringKcalMin(coreTemperatureC: number, targetSetpointC: number): number {
  return shiveringGain * Math.max(0, targetSetpointC - coreTemperatureC);
}

function requireNonnegative(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`thermoregulation: ${field} must be a finite non-negative number`);
  }
  return value;
}

function computeSide(airTemperatureC: number, band: { minC: number; maxC: number } | null): 'cold' | 'heat' | 'neutral' | null {
  if (band === null) return null;
  if (airTemperatureC < band.minC) return 'cold';
  if (airTemperatureC > band.maxC) return 'heat';
  return 'neutral';
}

function isEnvironment(record: unknown): record is 'indoor' | 'outdoor_sheltered' | 'outdoor_exposed' {
  return record === 'indoor' || record === 'outdoor_sheltered' || record === 'outdoor_exposed';
}

export function heartbeat(io: IO): void {
  const bloodOxygen = io.read('bloodOxygen');
  const oxygenConsumptionMlMin = bloodOxygen === undefined
    ? fallbackBasalOxygenConsumptionMlMin
    : requireNonnegative(bloodOxygen?.oxygenConsumptionMlMin, 'bloodOxygen.oxygenConsumptionMlMin');
  const skin = io.read('skin');
  const paidSweatMl = skin === undefined ? 0 : requireNonnegative(skin?.sweatVolumeMl, 'skin.sweatVolumeMl');
  const previous = io.read(id);
  const coreTemperatureStartC = typeof previous?.coreTemperatureC === 'number' && Number.isFinite(previous.coreTemperatureC)
    ? previous.coreTemperatureC : setpointC;
  const baseline = baselineSetpointC(io.wallTimeMs, io.read('sleep')?.sleeping === true);
  const feverSetpointOffsetC = nonnegativeFeverOffsetC(io.readPublished?.('feverDrive')?.setpointOffsetC);
  const progesteroneNmolL = io.read('ovaries')?.progesteroneNmolL;
  const safeProgesteroneNmolL = typeof progesteroneNmolL === 'number'
    && Number.isFinite(progesteroneNmolL) && progesteroneNmolL > 0
    ? progesteroneNmolL : 0;
  const lutealDrive = clamp(
    (safeProgesteroneNmolL - lutealProgesteroneFloorNmolL)
      / (lutealProgesteroneCeilingNmolL - lutealProgesteroneFloorNmolL),
    0,
    1,
  );
  const lutealSetpointOffsetC = lutealSetpointOffsetMaxC * lutealDrive;
  const effectiveSetpointC = baseline + feverSetpointOffsetC + lutealSetpointOffsetC;

  const climate = io.read('climate');
  const airTemperatureC = typeof climate?.airTemperatureC === 'number' && Number.isFinite(climate.airTemperatureC)
    ? climate.airTemperatureC : defaultClimate.airTemperatureC;
  const relativeHumidityPct = typeof climate?.relativeHumidityPct === 'number' && Number.isFinite(climate.relativeHumidityPct)
    ? clamp(climate.relativeHumidityPct, 0, 100) : defaultClimate.relativeHumidityPct;
  const clothing = io.read('clothing');
  const wornLayerIds = Array.isArray(clothing?.wornLayerIds) ? clothing.wornLayerIds : [];
  const { evaporationMultiplier } = clothingMultipliers(wornLayerIds);
  const physicalActivity = io.read('physicalActivity');
  const activityIntensity = physicalActivity && finiteOr(physicalActivity.intensity, 0) > 0
    && finiteOr(physicalActivity.remainingExerciseMin, 0) > 0
    ? clamp(finiteOr(physicalActivity.intensity, 0), 0, 1)
    : null;
  const dtMin = Math.max(0, io.dt / 60);

  // ---- 风与短波太阳辐射输入：遵守室内外隔离与 stale 门控，不跨量纲换算 ----
  const environment = isEnvironment(climate?.exposure?.environment) ? climate.exposure.environment : 'indoor';
  const windResolution = resolveEffectiveLocalWindMs(climate, {
    context: environment,
    wind10mToLocalFactor: zoneParams.wind10mToLocalFactor,
    shelteredWindMultiplier: zoneParams.shelteredWindMultiplier,
  });
  const windSpeed10mMs = windResolution.windSpeed10mMs;
  const localWindSpeedMs = windResolution.localWindMs;
  const windSource = windResolution.source as ThermalExposure['inputs']['windSource'];
  const windFactor = localWindSpeedMs === null ? 1 : 1 + zoneParams.windGainPerMs * localWindSpeedMs;

  const rawShortwave = climate?.outdoor?.shortwaveRadiationWm2;
  const shortwaveRadiationWm2 = environment === 'outdoor_exposed'
    && climate?.outdoor?.stale !== true
    && typeof rawShortwave === 'number' && Number.isFinite(rawShortwave) && rawShortwave >= 0
    ? rawShortwave
    : null;
  const solarInputAvailable = shortwaveRadiationWm2 !== null;

  const { zoneInputs, garmentThermal } = garmentInsulation(
    clothing, resistances, zoneParams, bodySurfaceAreaM2,
  );
  let coveredAreaFraction = 0;
  for (const [zone, fraction] of Object.entries(ZONE_AREA_FRACTIONS)) {
    const zi = zoneInputs[zone];
    if (zi && (zi.resistanceM2KW > 0 || zi.hasUnknownGarments)) {
      coveredAreaFraction += fraction;
    }
  }
  coveredAreaFraction = clamp(coveredAreaFraction, 0, 1);
  const effectiveSolarTransmission = (1 - coveredAreaFraction)
    + coveredAreaFraction * zoneParams.solarClothingTransmittance;
  const solarHeatGainWatts = shortwaveRadiationWm2 !== null && shortwaveRadiationWm2 > 0
    ? shortwaveRadiationWm2 * bodySurfaceAreaM2 * zoneParams.solarProjectedAreaFraction
      * zoneParams.solarAbsorptanceBare * effectiveSolarTransmission
    : 0;
  const solarHeatGainKcal = (solarHeatGainWatts / kcalPerMinToWatt) * dtMin;

  const vaporPressureDeficitKpa = Math.max(0,
    saturationPressureKpa(evaporationReferenceTemperatureC)
      - relativeHumidityPct / 100 * saturationPressureKpa(airTemperatureC),
  );
  const evaporationLimitMl = vaporPressureDeficitKpa * evaporationConductanceMlMinPerKpa
    * evaporationMultiplier * windFactor * dtMin;
  const evaporatedSweatMl = Math.min(paidSweatMl, evaporationLimitMl);
  const evaporativeHeatLossKcal = evaporatedSweatMl * evaporationKcalPerMl;
  const vasodilationConductanceKcalMinPerC = clamp(
    vasodilationGain * Math.max(0, coreTemperatureStartC - effectiveSetpointC), 0, maxVasodilationKcalMin,
  ) / vasodilationReferenceGradientC;

  // 整身等效热阻以 m²·K/W 计，统一与裸体基础/舒张导度串联，保留温差符号；无附加热阻时倍率精确为 1。
  const bareConductance = baseConductanceKcalMinPerC + vasodilationConductanceKcalMinPerC;
  const series = 1 + bareConductance * kcalPerMinToWatt * garmentThermal.effectiveResistanceM2KW / bodySurfaceAreaM2;
  const dryExchangeMultiplier = 1 / series;
  const dryHeatLossKcal = bareConductance * dryExchangeMultiplier * (coreTemperatureStartC - airTemperatureC) * dtMin;
  const shiveringHeatKcal = shiveringKcalMin(coreTemperatureStartC, effectiveSetpointC) * dtMin;
  const metabolicHeatKcal = metabolicFactor * oxygenConsumptionMlMin * dtMin;
  const netHeatKcal = metabolicHeatKcal + shiveringHeatKcal + solarHeatGainKcal - dryHeatLossKcal - evaporativeHeatLossKcal;
  const unboundedCoreC = coreTemperatureStartC + netHeatKcal / heatCapacityKcalPerC;
  const coreTemperatureC = clamp(unboundedCoreC, minCoreTemperatureC, maxCoreTemperatureC);

  // ---- 分区体感 ----
  const coreVasodilationWPerM2K = vasodilationConductanceKcalMinPerC * kcalPerMinToWatt
    / Math.max(1e-9, bodySurfaceAreaM2);
  const thermalProfile = io.getThermalProfile?.() ?? getThermalProfile();
  const comfortBand = thermalProfile.ambientComfortMinC !== null && thermalProfile.ambientComfortMaxC !== null
    ? { minC: thermalProfile.ambientComfortMinC, maxC: thermalProfile.ambientComfortMaxC }
    : null;
  const regionalThermal = stepRegionalThermal({
    previous: previous?.regionalThermal ?? null,
    coreTemperatureC: coreTemperatureStartC,
    airTemperatureC,
    zoneInputs,
    dtMin,
    params: zoneParams,
    vaporPressureDeficitKpa,
    windSpeedMs: localWindSpeedMs,
    shortwaveRadiationWm2,
    coreVasodilationWPerM2K,
    comfortBand,
    effectiveSetpointC,
  });

  // ---- 冷热暴露记录：环境段由轮初实际气温/湿度/暴露类型变化划分 ----
  const dtSec = Math.max(0, io.dt);
  const previousExposure = previous?.thermalExposure ?? null;
  const previousSegment = previousExposure?.currentSegment ?? null;
  const unchangedEnvironment = previousSegment !== null
    && previousSegment.environment === environment
    && previousSegment.startAirTemperatureC === airTemperatureC
    && previousSegment.startRelativeHumidityPct === relativeHumidityPct
    && previousSegment.maxAirTemperatureC === airTemperatureC
    && previousSegment.minAirTemperatureC === airTemperatureC
    && previousSegment.maxRelativeHumidityPct === relativeHumidityPct
    && previousSegment.minRelativeHumidityPct === relativeHumidityPct;
  let currentSegment: ExposureSegment;
  let lastSegmentEnd = previousExposure?.lastSegmentEnd ?? null;
  if (previousSegment !== null && unchangedEnvironment) {
    currentSegment = {
      ...previousSegment,
      durationSec: previousSegment.durationSec + dtSec,
    };
  } else {
    if (previousSegment !== null) {
      lastSegmentEnd = {
        ...previousSegment,
        endSimSec: previousSegment.startSimSec + previousSegment.durationSec,
        endAirTemperatureC: previousSegment.startAirTemperatureC,
        endRelativeHumidityPct: previousSegment.startRelativeHumidityPct,
        endReason: 'environment_changed',
      };
    }
    currentSegment = {
      environment,
      startSimSec: previousSegment !== null
        ? previousSegment.startSimSec + previousSegment.durationSec
        : typeof io.simulatedSeconds === 'number' && Number.isFinite(io.simulatedSeconds)
          ? Math.max(0, io.simulatedSeconds - dtSec)
          : 0,
      durationSec: dtSec,
      startAirTemperatureC: airTemperatureC,
      startRelativeHumidityPct: relativeHumidityPct,
      minAirTemperatureC: airTemperatureC,
      maxAirTemperatureC: airTemperatureC,
      minRelativeHumidityPct: relativeHumidityPct,
      maxRelativeHumidityPct: relativeHumidityPct,
    };
  }

  const side = computeSide(airTemperatureC, comfortBand);
  const previousSide = previousExposure?.side ?? null;
  const previousContinuous = typeof previousExposure?.sameSideContinuousSec === 'number'
    ? previousExposure.sameSideContinuousSec
    : null;
  const sameSideContinuousSec = comfortBand === null
    ? null
    : side === 'neutral'
      ? 0
      : side === previousSide && previousContinuous !== null
        ? previousContinuous + dtSec
        : dtSec;

  const normalMin = thermalProfile.normalCoreMinC;
  const normalMax = thermalProfile.normalCoreMaxC;
  const coreDeviationFromNormalBandC = coreTemperatureC > normalMax
    ? coreTemperatureC - normalMax
    : coreTemperatureC < normalMin
      ? coreTemperatureC - normalMin
      : 0;
  const previousDeviation = coreTemperatureStartC > normalMax
    ? coreTemperatureStartC - normalMax
    : coreTemperatureStartC < normalMin
      ? coreTemperatureStartC - normalMin
      : 0;
  const coreRegressingToNormalBand = Math.abs(coreDeviationFromNormalBandC) < Math.abs(previousDeviation) - 1e-15;
  const previousAirC = typeof previous?.heatBalance?.airTemperatureC === 'number'
    && Number.isFinite(previous.heatBalance.airTemperatureC)
    ? previous.heatBalance.airTemperatureC
    : airTemperatureC;

  const thermalExposure: ThermalExposure = {
    currentSegment,
    lastSegmentEnd,
    side,
    sameSideContinuousSec,
    startCoreC: coreTemperatureStartC,
    endCoreC: coreTemperatureC,
    coreTrendCPerMin: dtMin > 0 ? (coreTemperatureC - coreTemperatureStartC) / dtMin : 0,
    airTrendCPerMin: dtMin > 0 ? (airTemperatureC - previousAirC) / dtMin : 0,
    coreDeviationFromNormalBandC,
    coreRegressingToNormalBand,
    inputs: {
      windSpeed10mMs,
      localWindSpeedMs,
      windSource,
      windFactor,
      solarInputAvailable,
      shortwaveRadiationWm2,
      activityIntensity,
      comfortBandAvailable: comfortBand !== null,
    },
  };

  io.write({
    coreTemperatureC,
    setpointC: baseline,
    feverSetpointOffsetC,
    lutealSetpointOffsetC,
    effectiveSetpointC,
    heatBalance: {
      dtMin,
      coreTemperatureStartC,
      effectiveSetpointC,
      heatCapacityKcalPerC,
      airTemperatureC,
      relativeHumidityPct,
      dryExchangeMultiplier,
      evaporationMultiplier,
      baseConductanceKcalMinPerC,
      vasodilationConductanceKcalMinPerC,
      vaporPressureDeficitKpa,
      paidSweatMl,
      evaporationLimitMl,
      evaporatedSweatMl,
      unevaporatedSweatMl: Math.max(0, paidSweatMl - evaporatedSweatMl),
      metabolicHeatKcal,
      shiveringHeatKcal,
      solarHeatGainKcal,
      dryHeatLossKcal,
      evaporativeHeatLossKcal,
      netHeatKcal,
      clamped: coreTemperatureC !== unboundedCoreC,
      windFactor,
      activityIntensity,
      garmentThermal,
    },
    regionalThermal,
    thermalExposure,
  });
}
