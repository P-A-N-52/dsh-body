/*
 * 血氧池（bloodOxygen）：供—需平衡代理 + CO2/PaCO2 守恒账与最小酸碱读数；
 * 部位 `bloodOxygen` 的唯一写者。本脚本每轮按轮初快照合成需氧，并读取轮初通气能力
 * 上限、循环能力上限与肺泡通气代理：
 *
 *   basalOxygenModifier = (thyroid 未加载 ? 1 : max(0.2, 0.6 + 0.4 × thyroxineRelative))
 *                         × sleepMetabolicFactor
 *                         （sleepMetabolicFactor：醒 1 / 深睡 0.85 / 其他睡眠 0.9；无量纲修正系数）
 *   basalOxygenDemandMlMin = basalMlMin × basalOxygenModifier
 *   activityOxygenDemandMlMin = activityGainMlMin × intensity（轮初 remainingExerciseMin > 0 时）
 *   digestionOxygenDemandMlMin = digestionGain × nutrientExposure × basalMlMin
 *   demand = basalOxygenDemandMlMin + activityOxygenDemandMlMin + digestionOxygenDemandMlMin
 *   capacity = min(lungsVentilation.alveolarO2CapacityMlMin（通气能力上限）,
 *                  blood.maxOxygenDeliveryMlPerMin（循环最大氧输送能力）)
 *              未加载的选项不参与 min；两者都未加载时按 demand 全额供给
 *   supply = min(demand, capacity)
 *   deficit = demand > 0 ? clamp((demand − supply) / demand, 0, 1) : 0
 *   spo2Percent = baselineSpo2Percent × (1 − deficit)
 *
 *   proxy = lungsVentilation.alveolarO2MlMin（未加载 lungsVentilation 时回退 demand）
 *   co2Production = respiratoryQuotient × demand（按需氧而非供给，不用供氧不足掩盖）
 *   paco2Prev = max(minimumPaco2MmHg, referencePaco2MmHg + co2StorePrev / co2BufferMlPerMmHg)
 *   co2Elimination = co2EliminationRatioAtReferencePaco2 × proxy × paco2Prev / referencePaco2MmHg
 *   co2StoreNext = co2StorePrev + (co2Production − co2Elimination) × dtMin
 *                  dtMin = (finite non-negative io.dt，缺失/非有限按 60 s) / 60；不对 store clamp
 *   paco2 = max(minimumPaco2MmHg, referencePaco2MmHg + co2StoreNext / co2BufferMlPerMmHg)
 *   paco2Deviation = paco2 − referencePaco2MmHg（signed；下限只钳读数不改 store）
 *   hco3 = max(1e-6, referenceHco3MmolL + hco3RespiratoryBufferGainMmolLPerMmHg × paco2Deviation)
 *   ph = carbonicPka + log10(hco3 / (co2SolubilityMmolPerLMmHg × paco2))
 *
 * SpO2 由需求与能力上限决定，不由上一轮实际通气量决定：自动调节假定在一轮之内跟上
 * 需求，只有需求超过能力才去饱和。若用上一轮实际供氧算 SpO2，活动首轮会出现假性缺口。
 * `lungsVentilation.alveolarO2MlMin` 只作为 CO2 排出侧的**肺泡通气代理**（不是 O2 供给或
 * SpO2 依据），与 `lungsVentilation` 的 `alveolarO2CapacityMlMin` 同读；部位存在但字段缺失、
 * 非有限或为负时抛错，不写状态。`blood.maxOxygenDeliveryMlPerMin` 是 `blood` 按最大驱动与
 * 轮初 SpO2 算出的循环能力上限，与当前心输出无关；`blood.oxygenDeliveryMlMin` 是含一轮滞后
 * 的实际氧输送读数，本脚本不读，避免活动首轮用上一轮静息心输出判定去饱和。`blood` 未加载时
 * 退回只用通气能力上限，与接入前行为一致；已加载但能力字段缺失、非有限或为负时抛错使本轮失败。
 *
 * 旧有氧合供需输出只反映本轮供需，不累计历史氧债；CO2 守恒账是唯一逐轮累积的状态
 * `co2StoreMl`（相对参考存量的偏移，mL，可正可负，不钳制）。不调用 transfer。
 * 消费者：`lungsVentilation` 读 `oxygenConsumptionMlMin` 自动调通气（并读 `spo2Percent`
 * 与 `paco2DeviationMmHg` 形成低氧/PaCO2 驱动闭环），`interoception` 读 `oxygenDeficit` 产出
 * 气促读数。两者都只读本轮快照，存在一轮滞后。`hco3MmolL`、`ph`、`paco2MmHg` 是酸碱代理读数，
 * 当前无器官模块消费者，只供场景/Gateway/观察读取。
 * `thyroid.thyroxineRelative` 只缩放基础氧耗项：`1` 是相对基线，不代表 T4 浓度；0.6 + 0.4 × T4
 * （下限 0.2）的系数是 `design`，`thyroid` 未加载时基础项保持 `basalMlMin` 不变。活动附加氧耗与
 * 消化项仍按原公式，不随 T4 缩放。
 * 四个附加输出字段是同一需氧公式的只读分解，不新增供需要素、不改变旧 4 字段：
 *   basalOxygenDemandMlMin / activityOxygenDemandMlMin / digestionOxygenDemandMlMin 三者之和恒等于
 *   oxygenConsumptionMlMin；basalOxygenModifier 是无量纲修正系数（T4 × 睡眠因子），不是氧耗量，
 *   不能与三个氧耗分量相加。下游（如 energyBalance 结构化静息模式）只复用 modifier 与分量一次。
 * 可选部位未加载时按缺失处理；已加载但字段缺失、非有限或为负时抛错使本轮失败。
 * `sleep` 已加载时对已存在的 `sleeping` / `sleepStage` 做类型与枚举校验（`awake`/`light`/
 * `deep`/`rem`），不把非法值当成“未睡眠”；字段缺失仍按旧档兼容路径处理。
 *
 * 证据：无直接人体来源。250 mL/min 静息氧耗量级、intensity=1 时 1000 mL/min 的附加氧耗、
 * 0.1 的餐后产热占基础氧耗比例、0.6 + 0.4 × T4 的缩放曲线、97% 基线 SpO2，以及全部
 * CO2/PaCO2/HCO3/pH 参数（RQ=0.8、排出比=0.8、参考 PaCO2=40 mmHg、CO2 缓冲=400 mL/mmHg、
 * 参考 HCO3=24 mmol/L、急性 HCO3 增益=0.1、pKa=6.1、溶解度=0.03）全部是 `design`、
 * `source: null`（同目录 `oxygen.parameters.json`）；睡眠代谢因子（醒 1 / 深睡 0.85 / 浅睡或
 * REM 0.9）是脚本内联 `design` 值，不在参数文件中，同样不是人体测量。这些值不是人体测量、
 * 血气、血红蛋白或心肺功能模型。CO2 守恒仅用需氧×RQ 与肺泡通气代理，不做 PaO2/Hb/氧合解离曲线、
 * 乳酸/代谢性酸碱/阴离子间隙、肾 HCO3 重吸收或慢性代偿、CO2 溶解化学、通气动作或气促通知；
 * 心输出与氧输送由 `blood` 以 `design` 常数给出。不能称 validated。
 */
import {
  assertPositiveParameter,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';

export const id = 'bloodOxygen';
export const actionTypes: string[] = [];

type BloodOxygenState = {
  oxygenConsumptionMlMin: number;
  oxygenSupplyMlMin: number;
  spo2Percent: number;
  oxygenDeficit: number;
  basalOxygenDemandMlMin: number;
  activityOxygenDemandMlMin: number;
  digestionOxygenDemandMlMin: number;
  basalOxygenModifier: number;
  co2StoreMl: number;
  co2ProductionMlMin: number;
  co2EliminationMlMin: number;
  paco2MmHg: number;
  paco2DeviationMmHg: number;
  hco3MmolL: number;
  ph: number;
};

type ActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

type DuodenumReading = {
  nutrientExposure?: unknown;
};

type LungsVentilationReading = {
  alveolarO2CapacityMlMin?: unknown;
  alveolarO2MlMin?: unknown;
};

type ThyroidReading = {
  thyroxineRelative?: unknown;
};

type BloodReading = {
  maxOxygenDeliveryMlPerMin?: unknown;
};

type SleepReading = {
  sleeping?: unknown;
  sleepStage?: unknown;
};

const sleepStages = new Set(['awake', 'light', 'deep', 'rem']);

const parametersUrl = new URL('./oxygen.parameters.json', import.meta.url);
const parameters = loadParameters(new URL('./oxygen.parameters.json', import.meta.url));
const basalMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'bloodOxygen.basalMlMin'),
  'bloodOxygen.basalMlMin',
);
const activityGainMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'bloodOxygen.activityGainMlMin'),
  'bloodOxygen.activityGainMlMin',
);
const digestionGain = requireParameter(parameters, 'bloodOxygen.digestionGain');
const baselineSpo2Percent = requireParameter(parameters, 'bloodOxygen.baselineSpo2Percent');

function requireNonNegativeParameter(parameterId: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `Parameter ${parameterId} must be a non-negative finite number; got ${String(value)}`,
    );
  }
  return value;
}

const respiratoryQuotient = requireNonNegativeParameter(
  'bloodOxygen.respiratoryQuotient',
  requireParameter(parameters, 'bloodOxygen.respiratoryQuotient'),
);
const co2EliminationRatioAtReferencePaco2 = requireNonNegativeParameter(
  'bloodOxygen.co2EliminationRatioAtReferencePaco2',
  requireParameter(parameters, 'bloodOxygen.co2EliminationRatioAtReferencePaco2'),
);
const referencePaco2MmHg = assertPositiveParameter(
  'bloodOxygen.referencePaco2MmHg',
  requireParameter(parameters, 'bloodOxygen.referencePaco2MmHg'),
  parametersUrl,
);
const co2BufferMlPerMmHg = assertPositiveParameter(
  'bloodOxygen.co2BufferMlPerMmHg',
  requireParameter(parameters, 'bloodOxygen.co2BufferMlPerMmHg'),
  parametersUrl,
);
const minimumPaco2MmHg = assertPositiveParameter(
  'bloodOxygen.minimumPaco2MmHg',
  requireParameter(parameters, 'bloodOxygen.minimumPaco2MmHg'),
  parametersUrl,
);
const referenceHco3MmolL = assertPositiveParameter(
  'bloodOxygen.referenceHco3MmolL',
  requireParameter(parameters, 'bloodOxygen.referenceHco3MmolL'),
  parametersUrl,
);
const hco3RespiratoryBufferGainMmolLPerMmHg = requireNonNegativeParameter(
  'bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg',
  requireParameter(parameters, 'bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg'),
);
const carbonicPka = assertPositiveParameter(
  'bloodOxygen.carbonicPka',
  requireParameter(parameters, 'bloodOxygen.carbonicPka'),
  parametersUrl,
);
const co2SolubilityMmolPerLMmHg = assertPositiveParameter(
  'bloodOxygen.co2SolubilityMmolPerLMmHg',
  requireParameter(parameters, 'bloodOxygen.co2SolubilityMmolPerLMmHg'),
  parametersUrl,
);

function carbonicPh(hco3MmolL: number, paco2MmHg: number): number {
  return carbonicPka + Math.log10(
    hco3MmolL / (co2SolubilityMmolPerLMmHg * paco2MmHg),
  );
}

const initialCo2ProductionMlMin = respiratoryQuotient * basalMlMin;
const initialCo2EliminationMlMin = co2EliminationRatioAtReferencePaco2 * basalMlMin;
const initialPh = carbonicPh(referenceHco3MmolL, referencePaco2MmHg);

export const initialState: BloodOxygenState = {
  oxygenConsumptionMlMin: basalMlMin,
  oxygenSupplyMlMin: basalMlMin,
  spo2Percent: baselineSpo2Percent,
  oxygenDeficit: 0,
  basalOxygenDemandMlMin: basalMlMin,
  activityOxygenDemandMlMin: 0,
  digestionOxygenDemandMlMin: 0,
  basalOxygenModifier: 1,
  co2StoreMl: 0,
  co2ProductionMlMin: initialCo2ProductionMlMin,
  co2EliminationMlMin: initialCo2EliminationMlMin,
  paco2MmHg: referencePaco2MmHg,
  paco2DeviationMmHg: 0,
  hco3MmolL: referenceHco3MmolL,
  ph: initialPh,
};

export const fields = {
  oxygenConsumptionMlMin: { unit: 'mL/min', mode: 'absolute' },
  oxygenSupplyMlMin: { unit: 'mL/min', mode: 'absolute' },
  spo2Percent: { unit: '%', mode: 'absolute' },
  oxygenDeficit: { unit: '1', mode: 'absolute' },
  basalOxygenDemandMlMin: { unit: 'mL/min', mode: 'absolute' },
  activityOxygenDemandMlMin: { unit: 'mL/min', mode: 'absolute' },
  digestionOxygenDemandMlMin: { unit: 'mL/min', mode: 'absolute' },
  basalOxygenModifier: { unit: '1', mode: 'absolute' },
  co2StoreMl: { unit: 'mL', mode: 'absolute' },
  co2ProductionMlMin: { unit: 'mL/min', mode: 'absolute' },
  co2EliminationMlMin: { unit: 'mL/min', mode: 'absolute' },
  paco2MmHg: { unit: 'mmHg', mode: 'absolute' },
  paco2DeviationMmHg: { unit: 'mmHg', mode: 'absolute' },
  hco3MmolL: { unit: 'mmol/L', mode: 'absolute' },
  ph: { unit: '1', mode: 'absolute' },
};

// 读取契约（试点）：装配期按写侧字段注册表校验来源部位、字段与单位。
// 所有来源都是可选部位；部位缺席时按无该项处理，来源已加载但字段缺失或单位不符拒绝装配。
// 轮初字段按下列顺序读取；本模块没有上次发布、长期配置或全快照扫描依赖。
export const reads = {
  fields: [
    { source: 'physicalActivity.remainingExerciseMin', unit: 'min', optionalPart: true, fallback: null },
    { source: 'physicalActivity.intensity', unit: '1', optionalPart: true, fallback: null },
    { source: 'duodenum.nutrientExposure', unit: 'kcal/min', optionalPart: true, fallback: 0 },
    { source: 'thyroid.thyroxineRelative', unit: '1', optionalPart: true, fallback: null },
    { source: 'sleep.sleeping', unit: '1', optionalPart: true, fallback: null },
    { source: 'sleep.sleepStage', unit: '1', optionalPart: true, fallback: null },
    { source: 'lungsVentilation.alveolarO2CapacityMlMin', unit: 'mL/min', optionalPart: true, fallback: null },
    { source: 'lungsVentilation.alveolarO2MlMin', unit: 'mL/min', optionalPart: true, fallback: null },
    { source: 'blood.maxOxygenDeliveryMlPerMin', unit: 'mL/min', optionalPart: true, fallback: null },
  ],
};

type IO = {
  read(id: 'bloodOxygen'): Readonly<Partial<BloodOxygenState>> | undefined;
  read(id: 'physicalActivity'): Readonly<ActivityReading> | undefined;
  read(id: 'duodenum'): Readonly<DuodenumReading> | undefined;
  read(id: 'lungsVentilation'): Readonly<LungsVentilationReading> | undefined;
  read(id: 'thyroid'): Readonly<ThyroidReading> | undefined;
  read(id: 'sleep'): Readonly<SleepReading> | undefined;
  read(id: 'blood'): Readonly<BloodReading> | undefined;
  dt?: number;
  write(next: BloodOxygenState): void;
};

export function balanceOxygen(
  demandMlMin: number,
  supplyMlMin: number,
): { oxygenDeficit: number; spo2Percent: number } {
  const oxygenDeficit = demandMlMin > 0
    ? Math.min(1, Math.max(0, (demandMlMin - supplyMlMin) / demandMlMin))
    : 0;
  return {
    oxygenDeficit,
    spo2Percent: baselineSpo2Percent * (1 - oxygenDeficit),
  };
}

function requireFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`bloodOxygen: ${name} must be a finite number`);
  }
  return value;
}

function readActivity(
  activity: Readonly<ActivityReading> | undefined,
): { remainingExerciseMin: number; intensity: number } | undefined {
  if (activity === undefined) return undefined;
  if (typeof activity !== 'object' || activity === null) {
    throw new Error('bloodOxygen: physicalActivity must be an object');
  }
  const remainingExerciseMin = requireFinite(
    activity.remainingExerciseMin,
    'physicalActivity.remainingExerciseMin',
  );
  const intensity = requireFinite(activity.intensity, 'physicalActivity.intensity');
  if (remainingExerciseMin < 0) {
    throw new Error('bloodOxygen: physicalActivity.remainingExerciseMin must not be negative');
  }
  if (intensity < 0 || intensity > 1) {
    throw new Error('bloodOxygen: physicalActivity.intensity must be between 0 and 1');
  }
  return { remainingExerciseMin, intensity };
}

function readNutrientExposure(duodenum: Readonly<DuodenumReading> | undefined): number {
  if (duodenum === undefined) return 0;
  if (typeof duodenum !== 'object' || duodenum === null) {
    throw new Error('bloodOxygen: duodenum must be an object');
  }
  const nutrientExposure = duodenum.nutrientExposure;
  if (
    typeof nutrientExposure !== 'number'
    || !Number.isFinite(nutrientExposure)
    || nutrientExposure < 0
  ) {
    throw new Error('bloodOxygen: duodenum.nutrientExposure must be a finite non-negative number');
  }
  return nutrientExposure;
}

function readLungsVentilation(
  lungsVentilation: Readonly<LungsVentilationReading> | undefined,
): { alveolarO2CapacityMlMin: number | undefined; alveolarO2MlMin: number | undefined } {
  if (lungsVentilation === undefined) {
    return { alveolarO2CapacityMlMin: undefined, alveolarO2MlMin: undefined };
  }
  if (typeof lungsVentilation !== 'object' || lungsVentilation === null) {
    throw new Error('bloodOxygen: lungsVentilation must be an object');
  }
  const alveolarO2CapacityMlMin = lungsVentilation.alveolarO2CapacityMlMin;
  if (
    typeof alveolarO2CapacityMlMin !== 'number'
    || !Number.isFinite(alveolarO2CapacityMlMin)
    || alveolarO2CapacityMlMin < 0
  ) {
    throw new Error(
      'bloodOxygen: lungsVentilation.alveolarO2CapacityMlMin must be a finite non-negative number',
    );
  }
  const alveolarO2MlMin = lungsVentilation.alveolarO2MlMin;
  if (
    typeof alveolarO2MlMin !== 'number'
    || !Number.isFinite(alveolarO2MlMin)
    || alveolarO2MlMin < 0
  ) {
    throw new Error(
      'bloodOxygen: lungsVentilation.alveolarO2MlMin must be a finite non-negative number',
    );
  }
  return { alveolarO2CapacityMlMin, alveolarO2MlMin };
}

function readPreviousCo2StoreMl(prev: Readonly<Partial<BloodOxygenState>> | undefined): number {
  if (prev === undefined) return initialState.co2StoreMl;
  if (typeof prev !== 'object' || prev === null || Array.isArray(prev)) {
    throw new Error('bloodOxygen: previous bloodOxygen state must be an object');
  }
  const co2StoreMl = prev.co2StoreMl;
  if (co2StoreMl === undefined) return initialState.co2StoreMl;
  if (typeof co2StoreMl !== 'number' || !Number.isFinite(co2StoreMl)) {
    throw new Error('bloodOxygen: co2StoreMl must be a finite number');
  }
  return co2StoreMl;
}

function readThyroxineRelative(
  thyroid: Readonly<ThyroidReading> | undefined,
): number | undefined {
  if (thyroid === undefined) return undefined;
  if (typeof thyroid !== 'object' || thyroid === null) {
    throw new Error('bloodOxygen: thyroid must be an object');
  }
  const thyroxineRelative = thyroid.thyroxineRelative;
  if (
    typeof thyroxineRelative !== 'number'
    || !Number.isFinite(thyroxineRelative)
    || thyroxineRelative < 0
  ) {
    throw new Error(
      'bloodOxygen: thyroid.thyroxineRelative must be a finite non-negative number',
    );
  }
  return thyroxineRelative;
}

function readMaxOxygenDelivery(
  blood: Readonly<BloodReading> | undefined,
): number | undefined {
  if (blood === undefined) return undefined;
  if (typeof blood !== 'object' || blood === null) {
    throw new Error('bloodOxygen: blood must be an object');
  }
  const maxOxygenDeliveryMlPerMin = blood.maxOxygenDeliveryMlPerMin;
  if (
    typeof maxOxygenDeliveryMlPerMin !== 'number'
    || !Number.isFinite(maxOxygenDeliveryMlPerMin)
    || maxOxygenDeliveryMlPerMin < 0
  ) {
    throw new Error(
      'bloodOxygen: blood.maxOxygenDeliveryMlPerMin must be a finite non-negative number',
    );
  }
  return maxOxygenDeliveryMlPerMin;
}

export function readSleepMetabolicFactor(
  sleep: Readonly<SleepReading> | undefined,
): number {
  if (sleep === undefined) return 1;
  if (typeof sleep !== 'object' || sleep === null || Array.isArray(sleep)) {
    throw new Error('bloodOxygen: sleep must be an object');
  }
  if (sleep.sleeping !== undefined && typeof sleep.sleeping !== 'boolean') {
    throw new Error('bloodOxygen: sleep.sleeping must be a boolean');
  }
  if (sleep.sleepStage !== undefined
    && (typeof sleep.sleepStage !== 'string' || !sleepStages.has(sleep.sleepStage))) {
    throw new Error('bloodOxygen: sleep.sleepStage must be awake, light, deep or rem');
  }
  return sleep.sleeping === true
    ? sleep.sleepStage === 'deep' ? 0.85 : 0.9
    : 1;
}

export function heartbeat(io: IO): void {
  const co2StorePrevMl = readPreviousCo2StoreMl(io.read('bloodOxygen'));
  const activity = readActivity(io.read('physicalActivity'));
  const nutrientExposure = readNutrientExposure(io.read('duodenum'));
  const thyroxineRelative = readThyroxineRelative(io.read('thyroid'));
  const sleepMetabolicFactor = readSleepMetabolicFactor(io.read('sleep'));

  const thyroxineFactor = thyroxineRelative === undefined
    ? 1
    : Math.max(0.2, 0.6 + 0.4 * thyroxineRelative);
  const basalOxygenModifier = thyroxineFactor * sleepMetabolicFactor;
  const basalOxygenDemandMlMin = (thyroxineRelative === undefined
    ? basalMlMin
    : basalMlMin * thyroxineFactor) * sleepMetabolicFactor;
  const activityOxygenDemandMlMin = activity !== undefined && activity.remainingExerciseMin > 0
    ? activityGainMlMin * activity.intensity
    : 0;
  const digestionOxygenDemandMlMin = digestionGain * nutrientExposure * basalMlMin;
  const demandMlMin = basalOxygenDemandMlMin
    + activityOxygenDemandMlMin
    + digestionOxygenDemandMlMin;

  const { alveolarO2CapacityMlMin, alveolarO2MlMin } = readLungsVentilation(
    io.read('lungsVentilation'),
  );
  const maxOxygenDeliveryMlPerMin = readMaxOxygenDelivery(io.read('blood'));
  const capacityMlMin = Math.min(
    alveolarO2CapacityMlMin ?? demandMlMin,
    maxOxygenDeliveryMlPerMin ?? demandMlMin,
  );
  const supplyMlMin = Math.min(demandMlMin, capacityMlMin);
  const { oxygenDeficit, spo2Percent } = balanceOxygen(demandMlMin, supplyMlMin);

  const alveolarVentilationProxyMlMin = alveolarO2MlMin ?? demandMlMin;
  const dtRaw = io.dt;
  const dt = typeof dtRaw === 'number' && Number.isFinite(dtRaw)
    ? Math.max(0, dtRaw)
    : 60;
  const dtMin = dt / 60;
  const co2ProductionMlMin = respiratoryQuotient * demandMlMin;
  const paco2PrevMmHg = Math.max(
    minimumPaco2MmHg,
    referencePaco2MmHg + co2StorePrevMl / co2BufferMlPerMmHg,
  );
  const co2EliminationMlMin = co2EliminationRatioAtReferencePaco2
    * alveolarVentilationProxyMlMin
    * (paco2PrevMmHg / referencePaco2MmHg);
  const co2StoreMl = co2StorePrevMl
    + (co2ProductionMlMin - co2EliminationMlMin) * dtMin;
  const paco2MmHg = Math.max(
    minimumPaco2MmHg,
    referencePaco2MmHg + co2StoreMl / co2BufferMlPerMmHg,
  );
  const paco2DeviationMmHg = paco2MmHg - referencePaco2MmHg;
  const hco3MmolL = Math.max(
    1e-6,
    referenceHco3MmolL + hco3RespiratoryBufferGainMmolLPerMmHg * paco2DeviationMmHg,
  );
  const ph = carbonicPh(hco3MmolL, paco2MmHg);

  io.write({
    oxygenConsumptionMlMin: demandMlMin,
    oxygenSupplyMlMin: supplyMlMin,
    spo2Percent,
    oxygenDeficit,
    basalOxygenDemandMlMin,
    activityOxygenDemandMlMin,
    digestionOxygenDemandMlMin,
    basalOxygenModifier,
    co2StoreMl,
    co2ProductionMlMin,
    co2EliminationMlMin,
    paco2MmHg,
    paco2DeviationMmHg,
    hco3MmolL,
    ph,
  });
}
