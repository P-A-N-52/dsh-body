/*
 * 皮肤出汗脚本（skin）：只计算出汗请求；部位 `skin` 的唯一写者，不持有体液水，也不调用
 * transfer。消费者是 `bodyFluid`：其水账读取上一轮 `skin.sweatRequestMl` 作为向皮肤的转出
 * 上限，Gateway 在 transfer 阶段再把实际汗液加入 `skin.sweatVolumeMl`。本脚本每轮 write 先把
 * `sweatVolumeMl` 归 0，实际汗液只由 transferIn 增加。
 *
 * `climate.airTemperatureC` 改变轮初活动请求的温度因子（缺省 25°C）。热致请求先依据活动与
 * 原昼夜/睡眠设定点选阈值，再加本次运行已采用的发热增量与黄体增量各一次；阈值的静态参照是
 * 本体基线 `baselineCoreC`（不再固定 37 °C），夜间死区按动态目标是否低于本体基线选择（不切
 * 基线档），空气舒适带不进入出汗请求。湿度与衣层限制的是体温脚本的蒸发量，不改本脚本的
 * 请求曲线。不建皮温、湿润度或蒸发残余。参数见 `sweat.parameters.json`（全部 `design`、
 * `source: null`）。
 * 注意：Wenger 1976（`SRC-WENGER-1976`）记载的是夜间出汗与血管舒张阈值随调定点整体
 * **下移**（-0.57/-0.63 °C），不是阈间带加宽，不支持本脚本的死区偏置取值；两项死区
 * 偏置均为无登记来源的工程占位。
 *
 * 汗液钠钾浓度读数（全部 `design`，不是实测个体汗液成分）：
 * - `sweatSodiumMmolPerL = clamp(referenceSodiumMmolPerL
 *   × (1 - aldosteroneSodiumSensitivity × (adrenal.aldosteroneRelative - 1)), sodiumMinMmolPerL, sodiumMaxMmolPerL)`；
 *   `sweatPotassiumMmolPerL = potassiumMmolPerL`（固定设计值，范围 2–8 mmol/L 中点）。
 * - `adrenal` 未加载或 `aldosteroneRelative` 缺失时按 1；已加载且字段存在但非数值、非有限或为负时
 *   抛错使本轮不写。Kaptein 2016（汗钠 44±17 mEq/L）、Baker-Wolfe 2020（汗钠 10–90、汗钾 2–8 mmol/L）、
 *   Kirby 1986 / Allsopp 1998 / Braconnier 2020（醛固酮升高与汗钠降低方向）只支撑中央锚点、范围与
 *   方向，不支撑本增益或个体值。旧上游缺失浓度字段时 `bodyFluid` 按 0 扣电解质（纯水汗）。
 *
 * 室外紫外线暴露代理（全部 `design`，`source: null`，不建临床红斑/晒伤/维生素 D/色素）：
 * - 仅在 `climate.exposure.environment === 'outdoor_exposed'`、室外快照未过期（`stale !== true`）且
 *   存在显式有限非负 `climate.outdoor.uvIndex` 时累积；绝不从 `shortwaveRadiationWm2` 或 `lightLux`
 *   跨量纲换算，室内/遮蔽/过期时有效暴露 `uvExposureIndex = 0`。
 * - 在穿衣物按分区表面积权重与透射率（常规衣物 `clothingTransmittance`、`sun_shirt_design` 更低
 *   `sunShirtTransmittance`）折减暴露面；当 `uvExposureLoad` 越过 `sensationOnsetUviMin` 时通过
 *   可扩展通道 `sensations.sunExposure` 向 `interoception` 输出日晒刺激代理，未越阈时不写 `sensations`。
 */
import {
  finiteParameter,
  getThermalProfile,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import { ZONE_AREA_FRACTIONS } from '../../../lib/regional-thermal.js';
import { getGarmentTemplate } from '../../../lib/wardrobe.js';
import { defaultClimate } from '../../body-inputs/climate-state.js';
import {
  appliedFeverOffsetC,
  appliedLutealOffsetC,
  type PublishedThermalInput,
} from '../brain/thermoregulation-fever.ts';
import { readActivity } from '../../../lib/activity-reading.ts';

export const id = 'skin';
export const actionTypes: string[] = [];

type SkinUvSensationEntry = {
  intensityMm: number;
  discomfort?: boolean;
  contextText: string;
  wakeText: string;
};

type SkinState = {
  sweatRequestMl: number;
  sweatVolumeMl: number;
  sweatSodiumMmolPerL: number;
  sweatPotassiumMmolPerL: number;
  uvExposureIndex: number;
  uvExposureLoad: number;
  sensations?: {
    sunExposure: SkinUvSensationEntry;
  };
};

type ActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

type ThermoregulationReading = {
  coreTemperatureC?: unknown;
  setpointC?: unknown;
};

type AdrenalReading = {
  aldosteroneRelative?: unknown;
};

type ClimateReading = Partial<typeof defaultClimate> & {
  exposure?: Readonly<{ environment?: unknown }> | null;
  outdoor?: Readonly<{ uvIndex?: unknown; stale?: unknown }> | null;
};

type ClothingReading = {
  wornLayerIds?: readonly string[];
  wardrobe?: Readonly<Record<string, {
    templateId?: unknown;
    location?: unknown;
  }>>;
};

type IO = PublishedThermalInput & {
  getThermalProfile?: typeof getThermalProfile;
  read(partId: 'skin'): Readonly<Partial<SkinState>> | undefined;
  read(partId: 'physicalActivity'): Readonly<ActivityReading> | undefined;
  read(partId: 'thermoregulation'): Readonly<ThermoregulationReading> | null | undefined;
  read(partId: 'climate'): Readonly<ClimateReading> | undefined;
  read(partId: 'clothing'): Readonly<ClothingReading> | undefined;
  read(partId: 'adrenal'): Readonly<AdrenalReading> | undefined;
  readonly dt: number;
  write(next: SkinState): void;
};

const parameters = loadParameters(new URL('./sweat.parameters.json', import.meta.url));
const referenceRateMlPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'skin.sweat.referenceRateMlPerMin'),
  'skin.sweat.referenceRateMlPerMin',
);
const ambientGainPerC = requireParameter(parameters, 'skin.sweat.ambientGainPerC');
const maxRateMlPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'skin.sweat.maxRateMlPerMin'),
  'skin.sweat.maxRateMlPerMin',
);
const heatGain = scaleByBodyWeight(
  requireParameter(parameters, 'skin.heatGain'),
  'skin.heatGain',
);
const interthresholdOffsetC = requireParameter(parameters, 'skin.interthresholdOffsetC');
const nocturnalDeadbandOffsetC = requireParameter(parameters, 'skin.nocturnalDeadbandOffsetC');

const referenceSweatSodiumMmolPerL = finiteParameter(
  'skin.sweat.referenceSodiumMmolPerL',
  parameters['skin.sweat.referenceSodiumMmolPerL'],
  44,
);
const sweatPotassiumMmolPerL = finiteParameter(
  'skin.sweat.potassiumMmolPerL',
  parameters['skin.sweat.potassiumMmolPerL'],
  5,
);
const sweatSodiumMinMmolPerL = finiteParameter(
  'skin.sweat.sodiumMinMmolPerL',
  parameters['skin.sweat.sodiumMinMmolPerL'],
  10,
);
const sweatSodiumMaxMmolPerL = finiteParameter(
  'skin.sweat.sodiumMaxMmolPerL',
  parameters['skin.sweat.sodiumMaxMmolPerL'],
  90,
);
const aldosteroneSodiumSensitivity = finiteParameter(
  'skin.sweat.aldosteroneSodiumSensitivity',
  parameters['skin.sweat.aldosteroneSodiumSensitivity'],
  0.2,
);
const uvClothingTransmittance = clamp(finiteParameter(
  'skin.uv.clothingTransmittance',
  parameters['skin.uv.clothingTransmittance'],
  0.15,
), 0, 1);
const uvSunShirtTransmittance = clamp(finiteParameter(
  'skin.uv.sunShirtTransmittance',
  parameters['skin.uv.sunShirtTransmittance'],
  0.02,
), 0, 1);
const uvDecayHalfLifeMin = Math.max(1e-6, finiteParameter(
  'skin.uv.decayHalfLifeMin',
  parameters['skin.uv.decayHalfLifeMin'],
  360,
));
const uvLoadMaxUviMin = Math.max(0, finiteParameter(
  'skin.uv.loadMaxUviMin',
  parameters['skin.uv.loadMaxUviMin'],
  1200,
));
const uvSensationOnsetUviMin = Math.max(0, finiteParameter(
  'skin.uv.sensationOnsetUviMin',
  parameters['skin.uv.sensationOnsetUviMin'],
  120,
));
const uvSensationFullUviMin = Math.max(uvSensationOnsetUviMin + 1e-6, finiteParameter(
  'skin.uv.sensationFullUviMin',
  parameters['skin.uv.sensationFullUviMin'],
  600,
));

export const initialState: SkinState = {
  sweatRequestMl: 0,
  sweatVolumeMl: 0,
  sweatSodiumMmolPerL: referenceSweatSodiumMmolPerL,
  sweatPotassiumMmolPerL,
  uvExposureIndex: 0,
  uvExposureLoad: 0,
};

export const fields = {
  sweatRequestMl: { unit: 'mL', mode: 'absolute' },
  sweatVolumeMl: {
    unit: 'mL',
    mode: 'absolute',
    transferIn: ['bodyFluid.waterVolumeMl'],
  },
  sweatSodiumMmolPerL: { unit: 'mmol/L', mode: 'absolute' },
  sweatPotassiumMmolPerL: { unit: 'mmol/L', mode: 'absolute' },
  uvExposureIndex: { unit: 'UVI', mode: 'absolute' },
  uvExposureLoad: { unit: 'UVI·min', mode: 'absolute' },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const referenceTemperatureC = 25;
const thermoregulationSetpointC = 37;

type SweatRequestInput = {
  remainingExerciseMin: number;
  intensity: number;
  dtMin: number;
  ambientTemperatureC: number;
  baselineCoreC?: number;
  coreBandRelative?: boolean;
  coreTemperatureC?: number;
  setpointC?: number;
  feverSetpointOffsetC?: number;
  lutealSetpointOffsetC?: number;
};

export function sweatRequestMl({
  remainingExerciseMin,
  intensity,
  dtMin,
  ambientTemperatureC: temperatureC,
  baselineCoreC = getThermalProfile().baselineCoreC,
  coreBandRelative = true,
  coreTemperatureC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC,
  setpointC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC,
  feverSetpointOffsetC = 0,
  lutealSetpointOffsetC = 0,
}: SweatRequestInput): number {
  const temperatureFactor = Math.max(0, 1 + ambientGainPerC * (temperatureC - referenceTemperatureC));
  const exercising = remainingExerciseMin > 0 && intensity > 0;
  const exerciseRateMlPerMin = exercising
    ? referenceRateMlPerMin * intensity * temperatureFactor
    : 0;
  // 相对模式以本体基线为静态参照选死区与运动热阈；legacy 模式保持固定 37 °C 旧轨迹。
  const staticReferenceC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC;
  // 非运动静息（含刚停运动压力反射卸载期）保留阈间带死区，避免轻度微热或夜间昼夜谷值时误出汗
  const deadbandC = exercising
    ? 0
    : (setpointC < staticReferenceC ? nocturnalDeadbandOffsetC : interthresholdOffsetC);
  const thermalThresholdC = (exercising
    ? Math.max(staticReferenceC, setpointC)
    : setpointC + deadbandC) + feverSetpointOffsetC + lutealSetpointOffsetC;
  const thermalRateMlPerMin = heatGain * Math.max(0, coreTemperatureC - thermalThresholdC);
  const rateMlPerMin = Math.min(maxRateMlPerMin, exerciseRateMlPerMin + thermalRateMlPerMin);
  return dtMin > 0 ? rateMlPerMin * dtMin : 0;
}

function readThermoregulation(io: IO, baselineCoreC: number): { coreTemperatureC: number; setpointC: number } {
  const thermoregulation = io.read('thermoregulation');
  if (thermoregulation === undefined) return { coreTemperatureC: baselineCoreC, setpointC: baselineCoreC };
  const coreTemperatureC = thermoregulation?.coreTemperatureC;
  if (typeof coreTemperatureC !== 'number' || !Number.isFinite(coreTemperatureC)) {
    throw new Error('skin: thermoregulation.coreTemperatureC must be a finite number');
  }
  const setpointC = typeof thermoregulation.setpointC === 'number'
    && Number.isFinite(thermoregulation.setpointC)
    ? thermoregulation.setpointC
    : baselineCoreC;
  return { coreTemperatureC, setpointC };
}

function readAldosteroneRelative(part: unknown): number {
  if (part === undefined) return 1;
  if (typeof part !== 'object' || part === null || Array.isArray(part)) {
    throw new Error('skin: adrenal must be an object');
  }
  const value = (part as Record<string, unknown>).aldosteroneRelative;
  if (value === undefined) return 1;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('skin: adrenal.aldosteroneRelative must be a finite non-negative number');
  }
  return value;
}

const LEGACY_LAYER_TEMPLATES: Readonly<Record<string, string>> = Object.freeze({
  tshirt: 'cotton_tshirt_raccuglia2018',
  jacket: 'jacket_design',
});

function computeClothingUvExposureFactor(clothing: Readonly<ClothingReading> | undefined): number {
  if (!clothing || typeof clothing !== 'object') return 1;
  const zoneTransmittance: Record<string, number> = {};
  for (const zone of Object.keys(ZONE_AREA_FRACTIONS)) {
    zoneTransmittance[zone] = 1;
  }

  const coveredLegacyLayers = new Set<string>();
  const applyTemplate = (templateId: string) => {
    const template = getGarmentTemplate(templateId);
    if (!template) return;
    if (typeof template.thermalLayerId === 'string') {
      coveredLegacyLayers.add(template.thermalLayerId);
    }
    const factor = templateId === 'sun_shirt_design'
      ? uvSunShirtTransmittance
      : uvClothingTransmittance;
    const zones = [
      ...(Array.isArray(template.coveredZones) ? template.coveredZones : []),
      ...(Array.isArray(template.accessoryZones) ? template.accessoryZones : []),
    ];
    for (const zone of zones) {
      if (Object.hasOwn(zoneTransmittance, zone)) {
        zoneTransmittance[zone] *= factor;
      }
    }
  };

  if (clothing.wardrobe && typeof clothing.wardrobe === 'object') {
    for (const item of Object.values(clothing.wardrobe)) {
      if (!item || item.location !== 'worn' || typeof item.templateId !== 'string') continue;
      applyTemplate(item.templateId);
    }
  }
  if (Array.isArray(clothing.wornLayerIds)) {
    for (const layerId of clothing.wornLayerIds) {
      if (typeof layerId !== 'string' || coveredLegacyLayers.has(layerId)) continue;
      const mapped = LEGACY_LAYER_TEMPLATES[layerId];
      if (mapped) applyTemplate(mapped);
    }
  }

  let exposedSum = 0;
  let totalArea = 0;
  for (const [zone, fraction] of Object.entries(ZONE_AREA_FRACTIONS)) {
    exposedSum += fraction * zoneTransmittance[zone];
    totalArea += fraction;
  }
  return totalArea > 0 ? clamp(exposedSum / totalArea, 0, 1) : 1;
}

export function heartbeat(io: IO): void {
  const prevSkin = io.read(id);
  const activity = readActivity(io.read('physicalActivity'));
  const climate = io.read('climate');
  const { baselineCoreC, coreBandRelative } = io.getThermalProfile?.() ?? getThermalProfile();
  const staticReferenceC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC;
  const { coreTemperatureC, setpointC } = readThermoregulation(io, staticReferenceC);
  const dtMin = Math.max(0, io.dt / 60);
  const requestMl = sweatRequestMl({
    remainingExerciseMin: activity?.remainingExerciseMin ?? 0,
    intensity: activity?.intensity ?? 0,
    dtMin,
    ambientTemperatureC: climate?.airTemperatureC ?? defaultClimate.airTemperatureC,
    baselineCoreC: staticReferenceC,
    coreBandRelative,
    coreTemperatureC,
    setpointC,
    feverSetpointOffsetC: appliedFeverOffsetC(io),
    lutealSetpointOffsetC: appliedLutealOffsetC(io),
  });

  const aldosteroneRelative = readAldosteroneRelative(io.read('adrenal'));
  const sweatSodiumMmolPerL = clamp(
    referenceSweatSodiumMmolPerL * (1 - aldosteroneSodiumSensitivity * (aldosteroneRelative - 1)),
    sweatSodiumMinMmolPerL,
    sweatSodiumMaxMmolPerL,
  );

  // 室外紫外线暴露代理（仅 outdoor_exposed 且非 stale、有显式 uvIndex 时累积，绝不跨量纲推导）。
  const rawUv = climate?.outdoor?.uvIndex;
  const outdoorUvIndex = climate?.exposure?.environment === 'outdoor_exposed'
    && climate?.outdoor?.stale !== true
    && typeof rawUv === 'number' && Number.isFinite(rawUv) && rawUv > 0
    ? rawUv
    : 0;
  const uvExposureIndex = outdoorUvIndex > 0
    ? outdoorUvIndex * computeClothingUvExposureFactor(io.read('clothing'))
    : 0;
  const prevUvLoad = typeof prevSkin?.uvExposureLoad === 'number'
    && Number.isFinite(prevSkin.uvExposureLoad) && prevSkin.uvExposureLoad > 0
    ? prevSkin.uvExposureLoad
    : 0;
  const decay = dtMin > 0 ? Math.pow(0.5, dtMin / uvDecayHalfLifeMin) : 1;
  const rawNextUvLoad = clamp(prevUvLoad * decay + uvExposureIndex * dtMin, 0, uvLoadMaxUviMin);
  const uvExposureLoad = rawNextUvLoad < 1e-9 ? 0 : rawNextUvLoad;

  const uvSensationIntensityMm = uvExposureLoad > uvSensationOnsetUviMin
    ? clamp(
      100 * (uvExposureLoad - uvSensationOnsetUviMin) / (uvSensationFullUviMin - uvSensationOnsetUviMin),
      0,
      100,
    )
    : 0;

  const nextState: SkinState = {
    sweatRequestMl: requestMl,
    sweatVolumeMl: 0,
    sweatSodiumMmolPerL,
    sweatPotassiumMmolPerL,
    uvExposureIndex,
    uvExposureLoad,
    ...(uvSensationIntensityMm > 0
      ? {
        sensations: {
          sunExposure: {
            intensityMm: uvSensationIntensityMm,
            ...(uvSensationIntensityMm >= 35 ? { discomfort: true } : {}),
            contextText: uvSensationIntensityMm >= 65
              ? '裸露皮肤持续受较强日晒，发烫发紧的感觉很明显。'
              : '裸露皮肤晒得发暖发紧，有轻度日晒刺激感。',
            wakeText: '裸露皮肤日晒发烫发紧，需要尽快避晒。',
          },
        },
      }
      : {}),
  };

  io.write(nextState);
}
