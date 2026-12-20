/*
 * 肺通气部位 `lungsVentilation`：按轮初 `bloodOxygen` 需氧、PaCO2 偏差与低氧 SpO2
 * 自动调节每分通气量与呼吸频率，并输出肺泡氧供给量。呼吸是身体自动调节，不是 LLM 动作：
 * `actionTypes = []`，不读 `io.actions`，也没有任何通气动作；LLM 只能通过活动、进食等
 * 上游行为间接改变需氧或血气读数，不能直接控制呼吸。
 *
 * 与同目录 `lungs`（`respiratory-water-loss.ts`）分工：`lungs` 是呼吸失水薄切片的部位，
 * 只处理运动相关失水请求与实际通量；本部位是独立的 `lungsVentilation`，只处理通气与
 * 肺泡供氧。两者不共享状态、不互相 transfer，也不互相写字段；同目录只是解剖归类，
 * 不表示同一个部位。
 *
 * 公式（demand 为轮初需氧，mL/min；coreTemperatureC 为轮初核心温度，未加载按缺失）：
 *   metabolicVentilation = demand × deadSpaceFactor / inspiredO2Fraction
 *   thermalThresholdC = max(baselineCoreC, setpointC) + (exercising ? 0 : restThermalThresholdOffsetC)
 *                       + feverOffsetC + lutealOffsetC
 *   pantingMlMin = (exercising ? pantingGain × exercisePantingFactor : pantingGain)
 *                  × max(0, coreTemperatureC − thermalThresholdC)
 *   co2DriveMlMin = co2VentilationGainMlMinPerMmHg × paco2DeviationMmHg（signed）
 *   hypoxicDriveMlMin = hypoxicVentilationGainMlMinPerPercent
 *                       × max(0, hypoxiaThresholdSpo2Percent − spo2Percent)
 *   baselineVentilation = max(minVentilationMlMin, metabolicVentilation)
 *   targetVentilation = baselineVentilation + pantingMlMin + sympatheticVentilationMlMin
 *                       + co2DriveMlMin + hypoxicDriveMlMin
 *   lowerVentilationFloor = minVentilationMlMin × lowerVentilationFloorFactor
 *   ventilationMlMin = clamp(targetVentilation, lowerVentilationFloor, maxVentilationMlMin)
 *   // 低通气分支（targetVentilation < baselineVentilation；上限截断的高需求仍走 Hey Plot）：
 *   //   ratio = clamp(ventilationMlMin / max(1, baselineVentilation), 0, 1)
 *   //   factor = clamp((1 + ratio) / 2, hypopneaTidalVolumeFloorFraction, 1)
 *   //   tidalVolumeMl = clamp(restingVT × factor × sympatheticTidalFactor,
 *   //                         restingVT × hypopneaTidalVolumeFloorFraction, maxVT)
 *   // 否则沿用 Hey Plot（SRC-HEY-1966 / SRC-NEDER-2003 / SRC-LOE-2014）：
 *   //   excess = VE ≤ restingVE + 1 ? 0 : VE − restingVE
 *   //   recruitedVT = restingVT + (maxVT − restingVT) × (1 − exp(−excess / tidalScale))
 *   //   tidalVolumeMl = clamp(recruitedVT × sympatheticTidalFactor,
 *   //                         restingVT × hypopneaTidalVolumeFloorFraction, maxVT)
 *   respiratoryRatePerMin = clamp(ventilationMlMin / tidalVolumeMl, minRatePerMin, maxRatePerMin)
 *   alveolarO2MlMin = ventilationMlMin × inspiredO2Fraction / deadSpaceFactor
 *   alveolarO2CapacityMlMin = maxVentilationMlMin × inspiredO2Fraction / deadSpaceFactor
 * `metabolicVentilation` 是满足该需氧所需的通气量；低于静息通气时先回到静息基线，核心温度
 * 高于设定点时再在其上叠加喘息项，再加上 PaCO2 偏差与低氧驱动的化学通气项，最后钳位到
 * 下限（静息下限 × lowerVentilationFloorFactor）与上限区间；`thermoregulation` 未加载时喘息
 * 项为 0。只在旧静息/运动阈值算完后各加一次轮初已采用的发热与黄体增量；未有本次运行的发布
 * 时增量为 0。`baselineCoreC` 取本体静态温度参考（不再固定 37 °C）；空气舒适带不进入喘息
 * 或失水计算。
 * `alveolarO2MlMin` 是本轮实际通气量对应的供氧读数，受轮初需氧与一轮滞后影响；
 * `alveolarO2CapacityMlMin` 是通气能力上限（默认约 2500 mL/min），
 * 由参数直接决定、与需氧无关。`bloodOxygen` 用能力上限判定 SpO2
 * （supply = min(demand, capacity)），避免活动首轮把上一轮通气量误当成供氧不足；
 * `alveolarO2MlMin` 也作为 `bloodOxygen` 的 CO2 排出侧肺泡通气代理（一轮滞后）。
 * `respiratoryRatePerMin` 是由通气量除以潮气量得到的读数，再单独钳到 `maxRatePerMin`，
 * 所以频率触顶后它不再等于 `ventilationMlMin / tidalVolumeMl`；这是固定潮气量近似，
 * 不是呼吸力学。
 *
 * `bloodOxygen` 未加载时按基础需氧 250 mL/min 计算、化学驱动为 0。250 是血氧池
 * `bloodOxygen.basalMlMin` 的工程默认值，这里作为回退常量，不另立第二个参数；两个默认
 * 值都由 `design` 参数维护，若日后调整需同步。`thermoregulation` 未加载时喘息项为 0。
 * `bloodOxygen` 已加载但字段缺失、非有限或为负时抛错，使本轮失败，不用固定值掩盖；
 * 已加载时还必须读取有限 `spo2Percent ∈ [0, 100]` 与有限 signed `paco2DeviationMmHg`，
 * 缺失/非法抛错且不写状态。`thermoregulation` 已加载但 `coreTemperatureC` 缺失、非有限或
 * 非对象时同样抛错，不写状态。只读轮初快照，所以需氧、核心温度、SpO2 与 PaCO2 偏差变化
 * 与通气反应之间有一轮滞后，与既有反馈链一致。
 *
 * 参数全部来自同目录 `ventilation.parameters.json`，状态全部 `design`；其中 4 项带
 * source 但仅借方向或量级、数值本身仍是 design 标定：`maxTidalVolumeMl`（SRC-LOE-2014）、
 * `tidalScaleVentilationMlMin`（SRC-NEDER-2003）、`restThermalThresholdOffsetC` 与
 * `exercisePantingFactor`（SRC-TSUJI-2012），其余 `source: null`；
 * 500 mL / 12 次/min / 40 次/min / 6000 mL/min / 60000 mL/min / 0.058333 / 1.4 与喘息增益
 * 1500 mL/(min·°C) 都是工程默认值，不是人体测量、不是实测最大通气量或体温—通气斜率。
 * 新增化学驱动/低通气参数（co2VentilationGain=500 mL/(min·mmHg)、hypoxicVentilationGain=450
 * mL/(min·%)、hypoxiaThresholdSpo2=90%、lowerVentilationFloorFactor=0.5、minRatePerMin=6、
 * hypopneaTidalVolumeFloorFraction=0.7）同样是 `design`、`source: null`：人体 HCVR 量级
 * （Burgess 1984 约 2.5–3.0 L/(min·mmHg)、Xie 2006 约 1.1–1.8）与 HVR 斜率（Dahan 1996
 * 0.45 L/(min·%)）仅作背景，500/450 是适配 60 s 步长的工程设计代理，不称 validated。
 * 本切片不建 PaO2/血红蛋白/氧合曲线、呼吸力学、解剖死腔/VQ、高原或病理缺氧、酸碱肾代偿、
 * 通气动作或气促通知（气促读数由 `interoception` 从血氧池读取）。
 */
import {
  getNumericParameterOverride,
  getThermalProfile,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import {
  appliedFeverOffsetC,
  appliedLutealOffsetC,
  type PublishedThermalInput,
} from '../brain/thermoregulation-fever.ts';

export const id = 'lungsVentilation';
export const actionTypes: string[] = [];

type LungsVentilationState = {
  tidalVolumeMl: number;
  respiratoryRatePerMin: number;
  ventilationMlMin: number;
  alveolarO2MlMin: number;
  alveolarO2CapacityMlMin: number;
};

type BloodOxygenReading = {
  oxygenConsumptionMlMin?: unknown;
  spo2Percent?: unknown;
  paco2DeviationMmHg?: unknown;
};

type ThermoregulationReading = {
  coreTemperatureC?: unknown;
  setpointC?: unknown;
};

type IO = PublishedThermalInput & {
  getThermalProfile?: typeof getThermalProfile;
  read(partId: 'bloodOxygen'): Readonly<BloodOxygenReading> | null | undefined;
  read(partId: 'thermoregulation'): Readonly<ThermoregulationReading> | null | undefined;
  write(next: LungsVentilationState): void;
};

const parameters = loadParameters(new URL('./ventilation.parameters.json', import.meta.url));
const restingTidalVolumeMl = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.restingTidalVolumeMl'),
  'lungsVentilation.restingTidalVolumeMl',
);
const restingRatePerMin = requireParameter(parameters, 'lungsVentilation.restingRatePerMin');
const maxRatePerMin = requireParameter(parameters, 'lungsVentilation.maxRatePerMin');
const restingVentilationMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.restingVentilationMlMin'),
  'lungsVentilation.restingVentilationMlMin',
);
const maxVentilationMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.maxVentilationMlMin'),
  'lungsVentilation.maxVentilationMlMin',
);
const inspiredO2Fraction = requireParameter(parameters, 'lungsVentilation.inspiredO2Fraction');
const deadSpaceFactor = requireParameter(parameters, 'lungsVentilation.deadSpaceFactor');
const pantingGain = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.pantingGain'),
  'lungsVentilation.pantingGain',
);
const deepSleepFloorFactor = requireParameter(parameters, 'lungsVentilation.deepSleepFloorFactor');
const lightSleepFloorFactor = requireParameter(parameters, 'lungsVentilation.lightSleepFloorFactor');
const sleepSympatheticBypassThresholdMm = requireParameter(
  parameters,
  'lungsVentilation.sleepSympatheticBypassThresholdMm',
);
const sympatheticVentilationGainMlPerMinPerMm = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.sympatheticVentilationGainMlPerMinPerMm'),
  'lungsVentilation.sympatheticVentilationGainMlPerMinPerMm',
);
const maxTidalVolumeMl = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.maxTidalVolumeMl'),
  'lungsVentilation.maxTidalVolumeMl',
);
const tidalScaleVentilationMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'lungsVentilation.tidalScaleVentilationMlMin'),
  'lungsVentilation.tidalScaleVentilationMlMin',
);
const restThermalThresholdOffsetC = requireParameter(
  parameters,
  'lungsVentilation.restThermalThresholdOffsetC',
);
const exercisePantingFactor = requireParameter(
  parameters,
  'lungsVentilation.exercisePantingFactor',
);
const sympatheticTidalCompressionFactor = requireParameter(
  parameters,
  'lungsVentilation.sympatheticTidalCompressionFactor',
);

function requireFiniteNonNegative(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
  return value;
}

function requireFinitePositive(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
  return value;
}

function requireFraction(value: number, name: string): number {
  requireFinitePositive(value, name);
  if (value > 1) throw new Error(`${name} must not exceed 1`);
  return value;
}

const co2VentilationGainMlMinPerMmHg = requireFiniteNonNegative(
  requireParameter(parameters, 'lungsVentilation.co2VentilationGainMlMinPerMmHg'),
  'lungsVentilation.co2VentilationGainMlMinPerMmHg',
);
const hypoxicVentilationGainMlMinPerPercent = requireFiniteNonNegative(
  requireParameter(parameters, 'lungsVentilation.hypoxicVentilationGainMlMinPerPercent'),
  'lungsVentilation.hypoxicVentilationGainMlMinPerPercent',
);
const hypoxiaThresholdSpo2Percent = requireFiniteNonNegative(
  requireParameter(parameters, 'lungsVentilation.hypoxiaThresholdSpo2Percent'),
  'lungsVentilation.hypoxiaThresholdSpo2Percent',
);
if (hypoxiaThresholdSpo2Percent > 100) {
  throw new Error('lungsVentilation.hypoxiaThresholdSpo2Percent must be between 0 and 100');
}
const lowerVentilationFloorFactor = requireFraction(
  requireParameter(parameters, 'lungsVentilation.lowerVentilationFloorFactor'),
  'lungsVentilation.lowerVentilationFloorFactor',
);
const minRatePerMin = requireFinitePositive(
  requireParameter(parameters, 'lungsVentilation.minRatePerMin'),
  'lungsVentilation.minRatePerMin',
);
const hypopneaTidalVolumeFloorFraction = requireFraction(
  requireParameter(parameters, 'lungsVentilation.hypopneaTidalVolumeFloorFraction'),
  'lungsVentilation.hypopneaTidalVolumeFloorFraction',
);

const fallbackBasalDemandMlMin =
  getNumericParameterOverride('bloodOxygen.basalMlMin') ?? scaleByBodyWeight(250);
const thermoregulationSetpointC = 37;
const alveolarO2CapacityMlMin = maxVentilationMlMin * (inspiredO2Fraction / deadSpaceFactor);

export const initialState: LungsVentilationState = {
  tidalVolumeMl: restingTidalVolumeMl,
  respiratoryRatePerMin: restingRatePerMin,
  ventilationMlMin: restingVentilationMlMin,
  alveolarO2MlMin: restingVentilationMlMin * (inspiredO2Fraction / deadSpaceFactor),
  alveolarO2CapacityMlMin,
};

export const fields = {
  tidalVolumeMl: { unit: 'mL', mode: 'absolute' },
  respiratoryRatePerMin: { unit: '1/min', mode: 'absolute' },
  ventilationMlMin: { unit: 'mL/min', mode: 'absolute' },
  alveolarO2MlMin: { unit: 'mL/min', mode: 'absolute' },
  alveolarO2CapacityMlMin: { unit: 'mL/min', mode: 'absolute' },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

type ChemicalInputs = {
  demandMlMin: number;
  spo2Percent?: number;
  paco2DeviationMmHg?: number;
};

function readBloodOxygen(io: IO): ChemicalInputs {
  const bloodOxygen = io.read('bloodOxygen');
  if (bloodOxygen === undefined) return { demandMlMin: fallbackBasalDemandMlMin };
  if (typeof bloodOxygen !== 'object' || bloodOxygen === null || Array.isArray(bloodOxygen)) {
    throw new Error('bloodOxygen must be an object');
  }
  const demand = bloodOxygen.oxygenConsumptionMlMin;
  if (typeof demand !== 'number' || !Number.isFinite(demand)) {
    throw new Error('bloodOxygen.oxygenConsumptionMlMin must be a finite number');
  }
  if (demand < 0) {
    throw new Error('bloodOxygen.oxygenConsumptionMlMin must not be negative');
  }
  const spo2Percent = bloodOxygen.spo2Percent;
  if (
    typeof spo2Percent !== 'number'
    || !Number.isFinite(spo2Percent)
    || spo2Percent < 0
    || spo2Percent > 100
  ) {
    throw new Error('bloodOxygen.spo2Percent must be a finite number between 0 and 100');
  }
  const paco2DeviationMmHg = bloodOxygen.paco2DeviationMmHg;
  if (typeof paco2DeviationMmHg !== 'number' || !Number.isFinite(paco2DeviationMmHg)) {
    throw new Error('bloodOxygen.paco2DeviationMmHg must be a finite number');
  }
  return { demandMlMin: demand, spo2Percent, paco2DeviationMmHg };
}

function readThermoregulation(io: IO, staticReferenceC: number): { coreTemperatureC: number; setpointC: number } | undefined {
  const thermoregulation = io.read('thermoregulation');
  if (thermoregulation === undefined) return undefined;
  const coreTemperatureC = thermoregulation?.coreTemperatureC;
  if (typeof coreTemperatureC !== 'number' || !Number.isFinite(coreTemperatureC)) {
    throw new Error(
      'lungsVentilation: thermoregulation.coreTemperatureC must be a finite number',
    );
  }
  const setpointC = typeof thermoregulation.setpointC === 'number'
    && Number.isFinite(thermoregulation.setpointC)
    ? thermoregulation.setpointC
    : staticReferenceC;
  return { coreTemperatureC, setpointC };
}

export function heartbeat(io: IO): void {
  const { demandMlMin, spo2Percent, paco2DeviationMmHg } = readBloodOxygen(io);
  const co2DriveMlMin = paco2DeviationMmHg === undefined
    ? 0
    : co2VentilationGainMlMinPerMmHg * paco2DeviationMmHg;
  const hypoxicDriveMlMin = spo2Percent === undefined
    ? 0
    : hypoxicVentilationGainMlMinPerPercent
      * Math.max(0, hypoxiaThresholdSpo2Percent - spo2Percent);
  const { baselineCoreC, coreBandRelative } = io.getThermalProfile?.() ?? getThermalProfile();
  // 相对模式以本体基线为静态参照；legacy 模式保持固定 37 °C 旧轨迹。
  const staticReferenceC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC;
  const thermoregulation = readThermoregulation(io, staticReferenceC);
  const readAny = (partId: string) => (io as { read(id: string): Readonly<Record<string, unknown>> | undefined }).read(partId);
  const sleep = readAny('sleep');
  const sleeping = sleep?.sleeping === true;
  const sleepStage = sleep?.sleepStage;
  const activity = readAny('physicalActivity');
  const exercising = typeof activity?.remainingExerciseMin === 'number'
    && activity.remainingExerciseMin > 0
    && typeof activity?.intensity === 'number'
    && activity.intensity > 0;
  const rawSympathetic = readAny('autonomic')?.sympatheticMm;
  const sympatheticMm = typeof rawSympathetic === 'number' && Number.isFinite(rawSympathetic)
    ? clamp(rawSympathetic, 0, 100)
    : 0;
  const sleepFloorFactor = sleeping && sympatheticMm < sleepSympatheticBypassThresholdMm
    ? (sleepStage === 'deep' ? deepSleepFloorFactor : lightSleepFloorFactor)
    : 1;
  const minVentilationMlMin = restingVentilationMlMin * sleepFloorFactor;

  const baseThermalThresholdC = Math.max(staticReferenceC, thermoregulation?.setpointC ?? staticReferenceC);
  const feverOffsetC = appliedFeverOffsetC(io);
  const lutealOffsetC = appliedLutealOffsetC(io);
  const thermalThresholdC = baseThermalThresholdC
    + (exercising ? 0 : restThermalThresholdOffsetC)
    + feverOffsetC
    + lutealOffsetC;
  const effectivePantingGain = exercising ? pantingGain * exercisePantingFactor : pantingGain;
  const pantingMlMin = thermoregulation === undefined
    ? 0
    : effectivePantingGain * Math.max(0, thermoregulation.coreTemperatureC - thermalThresholdC);
  const sympatheticVentilationMlMin = exercising
    ? 0
    : sympatheticVentilationGainMlPerMinPerMm * sympatheticMm;
  const metabolicVentilationMlMin = (demandMlMin * deadSpaceFactor) / inspiredO2Fraction;
  const baselineVentilationMlMin = Math.max(minVentilationMlMin, metabolicVentilationMlMin);
  const targetVentilationMlMin = baselineVentilationMlMin
    + pantingMlMin
    + sympatheticVentilationMlMin
    + co2DriveMlMin
    + hypoxicDriveMlMin;
  const lowerVentilationFloorMlMin = minVentilationMlMin * lowerVentilationFloorFactor;
  const ventilationMlMin = clamp(
    targetVentilationMlMin,
    lowerVentilationFloorMlMin,
    maxVentilationMlMin,
  );
  const sympatheticTidalFactor = exercising
    ? 1
    : clamp(1 - sympatheticTidalCompressionFactor * (sympatheticMm / 100), 0.72, 1);
  let tidalVolumeMl: number;
  if (targetVentilationMlMin < baselineVentilationMlMin) {
    const ventilationRatio = clamp(
      ventilationMlMin / Math.max(1, baselineVentilationMlMin),
      0,
      1,
    );
    const hypopneaFactor = clamp(
      (1 + ventilationRatio) / 2,
      hypopneaTidalVolumeFloorFraction,
      1,
    );
    tidalVolumeMl = clamp(
      restingTidalVolumeMl * hypopneaFactor * sympatheticTidalFactor,
      restingTidalVolumeMl * hypopneaTidalVolumeFloorFraction,
      maxTidalVolumeMl,
    );
  } else {
    const excessVentilationMlMin = ventilationMlMin <= restingVentilationMlMin + 1
      ? 0
      : ventilationMlMin - restingVentilationMlMin;
    const recruitedTidalVolumeMl = restingTidalVolumeMl
      + (maxTidalVolumeMl - restingTidalVolumeMl)
        * (1 - Math.exp(-excessVentilationMlMin / Math.max(1, tidalScaleVentilationMlMin)));
    tidalVolumeMl = clamp(
      recruitedTidalVolumeMl * sympatheticTidalFactor,
      restingTidalVolumeMl * hypopneaTidalVolumeFloorFraction,
      maxTidalVolumeMl,
    );
  }
  const respiratoryRatePerMin = clamp(
    ventilationMlMin / tidalVolumeMl,
    minRatePerMin,
    maxRatePerMin,
  );
  const alveolarO2MlMin = ventilationMlMin * (inspiredO2Fraction / deadSpaceFactor);

  io.write({
    tidalVolumeMl,
    respiratoryRatePerMin,
    ventilationMlMin,
    alveolarO2MlMin,
    alveolarO2CapacityMlMin,
  });
}
