/*
 * 血液隔室薄切片（blood）：血容量、心输出读数、血压代理、氧输送读数、循环最大氧输送
 * 能力与肾滤过代理；部位 `blood` 的唯一写者。消费者：`body_state` / `GET /state` 读出
 * 七个字段；`kidney` 与 `bloodCalcium` 读 `gfrMlMin`、`hypothalamusAdh` 读 `bloodVolumeMl`、
 * `heart` 读 `bloodVolumeMl`、`bloodOxygen` 把 `maxOxygenDeliveryMlPerMin` 当作组织供氧的
 * 能力上限、`interoception` 软读 `systolicMmHg`。本脚本不调用 transfer，不写其他部位，
 * 也没有动作或通知。
 *
 * 公式（design）：
 *   dtMin 不使用；全部按轮初快照计算
 *   referenceCardiacOutputMlMin = 4900（脚本内 design 常量，与 heart 静息 70×70 一致）
 *   cardiacOutputMlMin = heart.cardiacOutputMlMin（heart 未加载时回退 4900）
 *   bloodVolumeMl = bodyFluid 存在时优先按 plasmaVolumeMl 耦合：
 *                   clamp(referenceBloodVolumeMl × bodyFluid.plasmaVolumeMl / referencePlasmaVolumeMl, 2500, 6000)；
 *                   referencePlasmaVolumeMl 默认 scaleByBodyWeight(2500)。旧清单/旧 stub 缺
 *                   plasmaVolumeMl 时回退旧公式 clamp(referenceBloodVolumeMl × bodyFluid.waterVolumeMl
 *                   / referenceBodyWaterMl, 2500, 6000)；referenceBodyWaterMl 默认
 *                   scaleByBodyWeight(30000)，个体覆盖 `bodyFluid.referenceVolumeMl` 时跟随该覆盖值；
 *                   2500/6000 钳位边界按体重缩放。bodyFluid 未加载时原样带出轮初自身状态
 *                   （缺字段回退 referenceBloodVolumeMl）
 *   arterialContent = bloodOxygen.spo2Percent × oxygenContentPerPercentMlPerL
 *   oxygenDeliveryMlMin = cardiacOutputMlMin × arterialContent / 1000（读数）
 *   maxCardiacOutput = heart?.maxCardiacOutputMlMin ?? blood.referenceMaxCardiacOutputMlMin（未加载 heart 时回退）
 *   maxOxygenDeliveryMlPerMin = maxCardiacOutput × arterialContent / 1000
 *   systolicMmHg = clamp(baselineSystolicMmHg
 *                        × (cardiacOutputMlMin / referenceCardiacOutputMlMin) ^ 0.5
 *                        × (1 + sympatheticSystolicGain × sympatheticMm), 80, 200)
 *   diastolicMmHg = clamp(baselineDiastolicMmHg
 *                         × (cardiacOutputMlMin / referenceCardiacOutputMlMin) ^ 0.3
 *                         × (1 + sympatheticDiastolicGain × sympatheticMm), 40, 120)
 *   sleeping = 轮初 sleep.sleeping === true（sleep 未加载或字段缺失按 false/awake）
 *   localHour = resolveCircadianHour(io.wallTimeMs)（lib/circadian.js，与 hypothalamus-adh 同源）
 *   gfrCircadianFactor = sleeping
 *                      ? 1 − gfrCircadianAmplitudeRelative
 *                          × cos(2π × (localHour − gfrCircadianPeakHour) / 24)
 *                      : 1
 *   gfrMlMin = baselineGfrMlMin
 *              × clamp(bloodVolumeMl / referenceBloodVolumeMl, 0.5, 1.2)
 *              × gfrCircadianFactor
 *
 * `oxygenDeliveryMlMin` 是轮初心输出与轮初 SpO2 的乘积，含一轮滞后，只是读数；
 * `bloodOxygen` 用 `maxOxygenDeliveryMlPerMin` 判定供氧是否受限。后者使用 `heart`
 * 输出的能力上限 `heart.maxCardiacOutputMlMin`，与当前心输出无关，所以健康人在活动首轮
 * 不会因上一轮静息心输出而假性去饱和；若 `heart` 未加载或未提供该字段（如孤立 mock），
 * 则回退到 `blood.referenceMaxCardiacOutputMlMin`。
 *
 * `bodyFluid` 存在时 `bloodVolumeMl` 优先随 `plasmaVolumeMl / referencePlasmaVolumeMl`
 * （否则旧 `waterVolumeMl / referenceBodyWaterMl`）比例缩放并钳到 `[2500, 6000] mL`
 * （`design` 血管-体液耦合代理）；`plasmaVolumeMl` 字段存在但非数值、非有限或为负时抛错；
 * `bodyFluid` 未加载时原样带出轮初
 * 自身状态，旧档或缺字段回退到 `referenceBloodVolumeMl`。未加载 `heart` 时心输出按
 * 4900 回退，使静息态血压精确为 `120.0 / 80.0 mmHg`；未加载 `bloodOxygen` 时 SpO2 按
 * 97% 回退（与 `bloodOxygen.baselineSpo2Percent` 的 design 默认值同步，不另立参数）。已加载的
 * `heart` / `bloodOxygen` / `bodyFluid` 若缺字段、非数值、非有限或为负，抛错使本轮失败且不写状态。
 * 替换或简化 `heart` 脚本时只需保留 `cardiacOutputMlMin`（以及可选的 `maxCardiacOutputMlMin`），
 * `blood` 不再读取 `heart.parameters.json`。
 *
 * 睡眠门控 GFR 昼夜腿（`design`，非人体验证）：`sleep` 未加载按清醒（因子 1）；已加载但非
 * 对象、或 `sleeping` 已定义却非 boolean 时抛错使本轮失败且不写状态（照 bloodOxygen 约定）；
 * `sleeping` 缺失按 false 兼容旧档。`sleeping` 取轮初快照：本轮 sleep/wake_up 动作最早下一轮
 * 才改变因子。振幅为 null/0、峰相为 null 或 `io.wallTimeMs` 缺失/非有限时因子恒为 1（不调用
 * `resolveCircadianHour(undefined)`）；导入时非法覆盖（振幅不在 `[0, 1]` 有限数或峰相不在
 * `[0, 24)` 有限数）直接拒绝启动。时区沿用 `profile.timezoneOffsetMin`，未配置时与其他时钟脚本
 * 一样取宿主本地时区。旧 v3 冻结参数档缺键或显式为 null 仍关闭该腿；schemaVersion 2 旧档没有
 * 冻结参数文件，会采用当前默认值（新默认开启）。清醒分支与接入前逐点一致；睡眠中本地 15:00 的
 * 因子为 1.165（设计式余弦的谷相，不是睡眠抑制目标）。
 *
 * 证据与边界：`SRC-KOOPMAN-1989 / koopman-1989`（`organs/human-organs/kidney/references/notes/koopman-1989.md`，
 * 摘要 Results）11 名正常个体卧床+每 3 h 等量进食+保留睡眠，菊粉清除率 GFR 白天峰
 * 122(SD 22) / 夜间谷 86(SD 12) mL/min、相对振幅 33%(SD 15)（mean(SD)），尿量/钠与 GFR 同相；
 * 原文未写相对振幅定义、无钟点、睡眠未去除，是振幅量级来源与混合节律。`SRC-KAMPERIS-2010 /
 * kamperis-2010`（`human-organs/kidney/references/notes/kamperis-2010.md`，摘要）：20 名年轻
 * 志愿者（10 男 / 10 女）随机交叉睡眠剥夺夜，尿量与利钠增加、血浆 AVP 不变、肌酐清除率增加、
 * 夜间血压 dipping 减弱、RAAS 节律受扰；无任何数值，只支持睡眠依赖落在血流动力学/滤过腿而非
 * AVP 腿，GFR 代理是仅有通路（代理而非机制复现）。边界/阴性/方向证据：SRC-HVISTENDAHL-2007
 * （老年夜间多尿者节律倒置、年轻女性 AVP 节律减弱）、SRC-TYAGI-2023（老年恒定常规夜间升高
 * 减弱）、SRC-BUIJSEN-1994（去神经移植肾仍保留 GFR 节律，只作方向，不能当健康人参数）、
 * SRC-NADAL-1996（倒班峰移，钟表峰非通用）、SRC-ASPLUND-1991（老年/性别差异）、
 * SRC-VANHAARST-2012 与 SRC-VANKERREBROECK-2002（NPI 定义与人群量级对照，不是速率比）、
 * SRC-BLANKER-2002（年龄边界）、SRC-SIROTA-1950（仅历史登记，不引数值）、SRC-MUTTER-2021
 * （DI 量级对照）。新 GFR 参数 `blood.gfrCircadianAmplitudeRelative`（0.165，设计不确定区间
 * `[0.1, 0.35]`，source `SRC-KOOPMAN-1989`）与 `blood.gfrCircadianPeakHour`（3.0 h，与 AVP 峰相
 * 对齐是 design，source null）均为 `design`，不是 validated。
 *
 * 血压与 GFR 都是代理读数：血压不是袖带或动脉压测量，GFR 不是菊粉/肌酐清除率、肾血浆
 * 流量或临床肾功能，氧输送也不是血气或氧耗实测。除两项 GFR 昼夜参数外，其余参数来自同目录
 * `blood.parameters.json`，状态 `design`、`source: null`；4900 / 16380 / 30000 / 120 / 80 / 100 / 2、
 * 指数 0.5 与 0.3、钳位 2500–6000 / 80–200 / 40–120 / 0.5–1.2 都是工程占位，不是人体测量或拟合
 * 结果，不能称 `validated`。不建模血管分区、微循环、血细胞/血红蛋白、CO2/酸碱、血压分级诊断、
 * 运动性高血压、年龄/性别/时型（G5）、体位（G6）、RAAS/ANP/钠与渗透溶质/肾小管浓缩/自由水
 * 清除（G7）、纯时钟与睡眠门控比例拆分或睡眠分期。输出只含七个有限数字段，JSON-safe。
 */
import { resolveCircadianHour } from '../../../lib/circadian.js';
import {
  getNumericParameterOverride,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';

export const id = 'blood';
export const actionTypes: string[] = [];

type BloodState = {
  bloodVolumeMl: number;
  cardiacOutputMlMin: number;
  systolicMmHg: number;
  diastolicMmHg: number;
  oxygenDeliveryMlMin: number;
  maxOxygenDeliveryMlPerMin: number;
  gfrMlMin: number;
};

type HeartReading = {
  cardiacOutputMlMin?: unknown;
  maxCardiacOutputMlMin?: unknown;
};

type BloodOxygenReading = {
  spo2Percent?: unknown;
};

type BodyFluidReading = {
  waterVolumeMl?: unknown;
  plasmaVolumeMl?: unknown;
};

type AutonomicReading = {
  sympatheticMm?: unknown;
};

type SleepReading = {
  sleeping?: unknown;
};

const parameters = loadParameters(new URL('./blood.parameters.json', import.meta.url));
const referenceBloodVolumeMl = scaleByBodyWeight(
  requireParameter(parameters, 'blood.referenceBloodVolumeMl'),
  'blood.referenceBloodVolumeMl',
);
const baselineSystolicMmHg = requireParameter(parameters, 'blood.baselineSystolicMmHg');
const baselineDiastolicMmHg = requireParameter(parameters, 'blood.baselineDiastolicMmHg');
const baselineGfrMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'blood.baselineGfrMlMin'),
  'blood.baselineGfrMlMin',
);
const oxygenContentPerPercentMlPerL = requireParameter(
  parameters,
  'blood.oxygenContentPerPercentMlPerL',
);
const sympatheticSystolicGain = requireParameter(parameters, 'blood.sympatheticSystolicGain');
const sympatheticDiastolicGain = requireParameter(parameters, 'blood.sympatheticDiastolicGain');
const referenceMaxCardiacOutputMlMin = scaleByBodyWeight(
  requireParameter(parameters, 'blood.referenceMaxCardiacOutputMlMin'),
  'blood.referenceMaxCardiacOutputMlMin',
);
const gfrCircadianAmplitudeRelative = parameters['blood.gfrCircadianAmplitudeRelative'] ?? null;
const gfrCircadianPeakHour = parameters['blood.gfrCircadianPeakHour'] ?? null;

if (
  gfrCircadianAmplitudeRelative !== null
  && (
    typeof gfrCircadianAmplitudeRelative !== 'number'
    || !Number.isFinite(gfrCircadianAmplitudeRelative)
    || gfrCircadianAmplitudeRelative < 0
    || gfrCircadianAmplitudeRelative > 1
  )
) {
  throw new Error('blood.gfrCircadianAmplitudeRelative must be null or a finite number in [0, 1]');
}
if (
  gfrCircadianPeakHour !== null
  && (
    typeof gfrCircadianPeakHour !== 'number'
    || !Number.isFinite(gfrCircadianPeakHour)
    || gfrCircadianPeakHour < 0
    || gfrCircadianPeakHour >= 24
  )
) {
  throw new Error('blood.gfrCircadianPeakHour must be null or a finite number in [0, 24)');
}

const referenceCardiacOutputMlMin = scaleByBodyWeight(4900);
const referenceBodyWaterMl = getNumericParameterOverride('bodyFluid.referenceVolumeMl')
  ?? scaleByBodyWeight(30000);
const referencePlasmaVolumeRaw = parameters['blood.referencePlasmaVolumeMl'] ?? 2500;
if (
  typeof referencePlasmaVolumeRaw !== 'number'
  || !Number.isFinite(referencePlasmaVolumeRaw)
  || referencePlasmaVolumeRaw <= 0
) {
  throw new Error(
    `Parameter blood.referencePlasmaVolumeMl must be a positive finite number; got ${String(referencePlasmaVolumeRaw)}`,
  );
}
const referencePlasmaVolumeMl = scaleByBodyWeight(
  referencePlasmaVolumeRaw,
  'blood.referencePlasmaVolumeMl',
);
const bloodVolumeRange = { min: scaleByBodyWeight(2500), max: scaleByBodyWeight(6000) };
const fallbackSpo2Percent = 97;
const systolicRange = { min: 80, max: 200 };
const diastolicRange = { min: 40, max: 120 };
const gfrVolumeRatioRange = { min: 0.5, max: 1.2 };

function maxOxygenDeliveryAt(maxCardiacOutputMlMin: number, spo2Percent: number): number {
  return maxCardiacOutputMlMin * (spo2Percent * oxygenContentPerPercentMlPerL) / 1000;
}

export const initialState: BloodState = {
  bloodVolumeMl: referenceBloodVolumeMl,
  cardiacOutputMlMin: referenceCardiacOutputMlMin,
  systolicMmHg: baselineSystolicMmHg,
  diastolicMmHg: baselineDiastolicMmHg,
  oxygenDeliveryMlMin:
    referenceCardiacOutputMlMin * (fallbackSpo2Percent * oxygenContentPerPercentMlPerL) / 1000,
  maxOxygenDeliveryMlPerMin: maxOxygenDeliveryAt(referenceMaxCardiacOutputMlMin, fallbackSpo2Percent),
  gfrMlMin: baselineGfrMlMin,
};

export const fields = {
  bloodVolumeMl: { unit: 'mL', mode: 'absolute' },
  cardiacOutputMlMin: { unit: 'mL/min', mode: 'absolute' },
  systolicMmHg: { unit: 'mmHg', mode: 'absolute' },
  diastolicMmHg: { unit: 'mmHg', mode: 'absolute' },
  oxygenDeliveryMlMin: { unit: 'mL/min', mode: 'absolute' },
  maxOxygenDeliveryMlPerMin: { unit: 'mL/min', mode: 'absolute' },
  gfrMlMin: { unit: 'mL/min', mode: 'absolute' },
};

type IO = {
  read(id: 'blood'): Readonly<BloodState> | undefined;
  read(id: 'heart'): Readonly<HeartReading> | undefined;
  read(id: 'bloodOxygen'): Readonly<BloodOxygenReading> | undefined;
  read(id: 'bodyFluid'): Readonly<BodyFluidReading> | undefined;
  read(id: 'autonomic'): Readonly<AutonomicReading> | undefined;
  read(id: 'sleep'): Readonly<SleepReading> | undefined;
  readonly wallTimeMs?: number;
  write(next: BloodState): void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function requireFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`blood: ${name} must be a finite number`);
  }
  return value;
}

function readBloodVolume(
  prev: Readonly<BloodState>,
  bodyFluid: Readonly<BodyFluidReading> | undefined,
): number {
  if (bodyFluid !== undefined) {
    if (typeof bodyFluid !== 'object' || bodyFluid === null || Array.isArray(bodyFluid)) {
      throw new Error('blood: bodyFluid must be an object');
    }
    if (bodyFluid.plasmaVolumeMl !== undefined) {
      const plasmaVolumeMl = requireFinite(
        bodyFluid.plasmaVolumeMl,
        'bodyFluid.plasmaVolumeMl',
      );
      if (plasmaVolumeMl < 0) {
        throw new Error('blood: bodyFluid.plasmaVolumeMl must not be negative');
      }
      return clamp(
        referenceBloodVolumeMl * (plasmaVolumeMl / referencePlasmaVolumeMl),
        bloodVolumeRange.min,
        bloodVolumeRange.max,
      );
    }
    const waterVolumeMl = requireFinite(
      bodyFluid.waterVolumeMl,
      'bodyFluid.waterVolumeMl',
    );
    if (waterVolumeMl < 0) {
      throw new Error('blood: bodyFluid.waterVolumeMl must not be negative');
    }
    return clamp(
      referenceBloodVolumeMl * (waterVolumeMl / referenceBodyWaterMl),
      bloodVolumeRange.min,
      bloodVolumeRange.max,
    );
  }
  const value = prev.bloodVolumeMl;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return referenceBloodVolumeMl;
}

function readCardiacOutput(heart: Readonly<HeartReading> | undefined): number {
  if (heart === undefined) return referenceCardiacOutputMlMin;
  const cardiacOutputMlMin = requireFinite(
    heart.cardiacOutputMlMin,
    'heart.cardiacOutputMlMin',
  );
  if (cardiacOutputMlMin < 0) {
    throw new Error('blood: heart.cardiacOutputMlMin must not be negative');
  }
  return cardiacOutputMlMin;
}

function readMaxCardiacOutput(heart: Readonly<HeartReading> | undefined): number {
  if (heart === undefined || heart.maxCardiacOutputMlMin === undefined) {
    return referenceMaxCardiacOutputMlMin;
  }
  const maxCardiacOutputMlMin = requireFinite(
    heart.maxCardiacOutputMlMin,
    'heart.maxCardiacOutputMlMin',
  );
  if (maxCardiacOutputMlMin < 0) {
    throw new Error('blood: heart.maxCardiacOutputMlMin must not be negative');
  }
  return maxCardiacOutputMlMin;
}

function readSpo2Percent(bloodOxygen: Readonly<BloodOxygenReading> | undefined): number {
  if (bloodOxygen === undefined) return fallbackSpo2Percent;
  const spo2Percent = requireFinite(
    bloodOxygen.spo2Percent,
    'bloodOxygen.spo2Percent',
  );
  if (spo2Percent < 0) {
    throw new Error('blood: bloodOxygen.spo2Percent must not be negative');
  }
  return spo2Percent;
}

function readSleeping(sleep: Readonly<SleepReading> | undefined): boolean {
  if (sleep === undefined) return false;
  if (typeof sleep !== 'object' || sleep === null || Array.isArray(sleep)) {
    throw new Error('blood: sleep must be an object');
  }
  if (sleep.sleeping !== undefined && typeof sleep.sleeping !== 'boolean') {
    throw new Error('blood: sleep.sleeping must be a boolean');
  }
  return sleep.sleeping === true;
}

function gfrCircadianFactor(wallTimeMs: number | undefined, sleeping: boolean): number {
  if (
    !sleeping
    || gfrCircadianAmplitudeRelative === null
    || gfrCircadianAmplitudeRelative === 0
    || gfrCircadianPeakHour === null
    || typeof wallTimeMs !== 'number'
    || !Number.isFinite(wallTimeMs)
  ) return 1;
  const clockHour = resolveCircadianHour(wallTimeMs);
  return 1 - gfrCircadianAmplitudeRelative
    * Math.cos((2 * Math.PI * (clockHour - gfrCircadianPeakHour)) / 24);
}

export function heartbeat(io: IO): void {
  const bloodVolumeMl = readBloodVolume(io.read(id) ?? initialState, io.read('bodyFluid'));
  const heart = io.read('heart');
  const cardiacOutputMlMin = readCardiacOutput(heart);
  const maxCardiacOutputMlMin = readMaxCardiacOutput(heart);
  const spo2Percent = readSpo2Percent(io.read('bloodOxygen'));
  const sleeping = readSleeping(io.read('sleep'));
  const rawSympathetic = io.read('autonomic')?.sympatheticMm;
  const sympatheticMm = typeof rawSympathetic === 'number' && Number.isFinite(rawSympathetic)
    ? clamp(rawSympathetic, 0, 100)
    : 0;
  const sympatheticToneFactor = 1 + sympatheticSystolicGain * sympatheticMm;

  const cardiacOutputRatio = cardiacOutputMlMin / referenceCardiacOutputMlMin;
  const systolicMmHg = clamp(
    baselineSystolicMmHg * (cardiacOutputRatio ** 0.5) * sympatheticToneFactor,
    systolicRange.min,
    systolicRange.max,
  );
  const diastolicMmHg = clamp(
    baselineDiastolicMmHg * (cardiacOutputRatio ** 0.3) * (1 + sympatheticDiastolicGain * sympatheticMm),
    diastolicRange.min,
    diastolicRange.max,
  );
  const oxygenDeliveryMlMin =
    cardiacOutputMlMin * (spo2Percent * oxygenContentPerPercentMlPerL) / 1000;
  const maxOxygenDeliveryMlPerMin = maxOxygenDeliveryAt(maxCardiacOutputMlMin, spo2Percent);
  const gfrMlMin = baselineGfrMlMin * clamp(
    bloodVolumeMl / referenceBloodVolumeMl,
    gfrVolumeRatioRange.min,
    gfrVolumeRatioRange.max,
  ) * gfrCircadianFactor(io.wallTimeMs, sleeping);

  io.write({
    bloodVolumeMl,
    cardiacOutputMlMin,
    systolicMmHg,
    diastolicMmHg,
    oxygenDeliveryMlMin,
    maxOxygenDeliveryMlPerMin,
    gfrMlMin,
  });
}
