/*
 * 部位 `hypothalamusAdh`：下丘脑神经内分泌脚本，把体液水量亏缺代理
 * `bodyFluid.waterDeficit` 与血容量亏缺映射成相对 ADH 水平 `relativeConcentration`。
 * 只写自己的部位，不读口渴部位，也不产出动作、通知或饮水行为；口渴由
 * `hypothalamus-thirst.ts` 独立写 `hypothalamusThirst`。
 *
 * 来源（方向与边界；不支撑本文件的方程系数或绝对浓度）：
 * - SRC-OTA-1994（`organs/human-organs/kidney/references/notes/ota-1994.md`）与
 *   SRC-ANDERSEN-1990（`organs/human-organs/kidney/references/notes/andersen-1990.md`）：
 *   水负荷后 AVP 下降/尿变稀方向、AVP 变化后肾反应可延迟；原文定位与边界见
 *   `hypothalamus-adh-core.ts` 头部。
 * - SRC-BEGLINGER-2017 / beglinger-2017（`references/notes/beglinger-2017.md`，
 *   §2 Methods、§3.2–3.3、Table 1）：19 名健康志愿者 24 h 每 30 min 采血，copeptin
 *   Cmax 5.9±1.0、Cmin 2.3±0.2、Caverage 3.7±0.3 pmol/L（mean±SEM），Tmax 04:42±0.6 h、
 *   Tmin 17:18±1.1 h；唯一全文定量锚点但未测 AVP，振幅 0.5 是由其推导的 design 宽分布值，
 *   不是 AVP 直接测量，不得标 validated。
 * - SRC-FORSLING-1998 / forsling-1998（`references/notes/forsling-1998.md`，摘要 Results）：
 *   年轻男性 n=15 均龄 25 血浆 AVP 峰 02:00、谷下午晚些；老年 n=9 均龄 70 峰显著减弱；
 *   无振幅/单位，自然睡眠未分离。支持 03:00 峰相窗口，不支撑振幅。
 * - SRC-GEORGE-1975 / george-1975（`references/notes/george-1975.md`，摘要 Results）：
 *   8 男 10 周期全程卧床，8/10 夜间 AVP 升高、5/10 峰 24:00 或约 03:00–04:00，
 *   夜间平均高于白天 P<0.001；无浓度/单位，睡眠+体位混杂。
 * - 边界/阴性证据：SRC-NADAL-1996（倒班峰不在当地夜间，不给所有人固定峰相）、
 *   SRC-KAMPERIS-2010（年轻队列睡眠剥夺夜尿量增多而血浆 AVP 不变，本支不拿睡眠或尿量比
 *   当 ADH 输入，也不做睡眠门控）、SRC-TYAGI-2023（老年恒定常规夜间峰减弱，仅老年无数值，
 *   G5 边界）、SRC-HVISTENDAHL-2007（年轻女性 AVP 节律减弱但夜间尿少保留）、
 *   SRC-DARZY-2010（相反登记 candidate，不能引数值）、SRC-ASPLUND-1991（老年个体差异）。
 * 参数在 `hypothalamus-adh.parameters.json`；工程值标 `design`，节律默认 α=0.5、φ=3.0 h 为
 * 可调 design 参考值（显式 null 或 0 关闭），可覆盖以适配时型/倒班；不是 validated。
 * 相对水平不是血浆 AVP 浓度、分泌速率或渗透压。
 *
 * 工程假设（design）：一阶滞后提供工程反应延迟；初值为参考水平 1；只读轮初快照，
 * 同一轮里 `bodyFluid` 的吸收/产尿下一轮才反映；缺失或非有限 `waterDeficit` 按 0。
 * 血容量项为 `volumeGain × (1 − blood.bloodVolumeMl / 5000)`，加在水量亏缺目标上后一起
 * 受 [relativeMinimum, relativeMaximum] 钳制；5000 mL 是 `blood.referenceBloodVolumeMl`
 * 的 `design` 基线，不是实测血容量或血浆容量。`blood` 未加载时该项为 0（与接入前一致）；
 * 已加载但 `bloodVolumeMl` 缺失、非有限或为负时抛错使本轮失败，不写状态。
 * 昼夜项在既有目标上叠加一个本地时钟相位余弦，仍只用现有一阶滞后、钳位及肾脏消费者。
 * 相位是本地钟表代理，不是实测内源相位；睡眠依赖在 `blood` 的 GFR 睡眠门控腿，本支不读
 * `sleep`、不读睡眠分期，也不按睡眠或尿量比调整 ADH。缺振幅、峰相、显式 null/0 或仿真钟
 * 时关闭；不使用环境照度。不建模真实渗透压化验/临床阈值、血压/RAAS、体位、年龄/性别分层、
 * 运动或疾病；不调用 io.notify，也不处理动作。
 * 新模型双驱动（design，不是实测 AVP 剂量反应）：当 `bodyFluid` 存在且提供
 * `plasmaOsmolalityMOsmKg` 字段时，不再读 `waterDeficit` 或 `blood`，改用
 *   osmTerm = max(0, plasmaOsmolalityMOsmKg - osmoticThresholdMOsmKg) × osmoticSlopeRelativePerMOsmKg
 *   volumeDeficit = 1 - plasmaVolumeMl / referencePlasmaVolumeMl
 *   volumeTerm = max(0, volumeDeficit - plasmaVolumeThresholdFraction) × volumePlasmaGainRelative
 *   target = clamp(1 + osmTerm + volumeTerm + circadianTargetOffset(io.wallTimeMs), relativeMinimum, relativeMaximum)
 * 并保留同一一阶滞后（timeConstantMin）与初值 1。Hughes 2018 的 AVP 阈值 284.3 mOsm/kg 与
 * Cheuvront 2013 的容量阈值方向只支撑阈值语义，增益/时间常数均为 design；容量项按
 * max(0, (1 - PV/参考PV) - 阈值) 实现（报告 §3 D3 字面式的笔误已由 tower 裁决更正）。
 * `plasmaOsmolalityMOsmKg` 存在但非数值、非有限或为负，或 `plasmaVolumeMl` 缺失/非法时抛错
 * 使本轮不写。旧清单/旧 stub 没有 `plasmaOsmolalityMOsmKg` 字段时完全保留旧的
 * `waterDeficit + volumeGain × (1 - blood.bloodVolumeMl / 5000)` 分支。
 */
import { resolveCircadianHour } from '../../../lib/circadian.js';
import {
  getNumericParameterOverride,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import {
  REFERENCE_RELATIVE_CONCENTRATION,
  adhTarget,
  advanceRelativeConcentration,
} from './hypothalamus-adh-core.ts';

export const id = 'hypothalamusAdh';
export const actionTypes: string[] = [];

type AdhState = {
  relativeConcentration: number;
};

type BodyFluidReading = {
  waterDeficit?: number;
  plasmaOsmolalityMOsmKg?: unknown;
  plasmaVolumeMl?: unknown;
};

type BloodReading = {
  bloodVolumeMl?: unknown;
};

type IO = {
  read(id: 'hypothalamusAdh'): Readonly<AdhState> | undefined;
  read(id: 'bodyFluid'): Readonly<BodyFluidReading> | undefined;
  read(id: 'blood'): Readonly<BloodReading> | undefined;
  readonly dt: number;
  readonly wallTimeMs?: number;
  write(next: AdhState): void;
};

function finiteParameter(id: string, raw: unknown, fallback: number): number {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}

const parameters = loadParameters(new URL('./hypothalamus-adh.parameters.json', import.meta.url));
const timeConstantMin = requireParameter(parameters, 'hypothalamusAdh.timeConstantMin');
const deficitGain = requireParameter(parameters, 'hypothalamusAdh.deficitGain');
const volumeGain = requireParameter(parameters, 'hypothalamusAdh.volumeGain');
const relativeMinimum = requireParameter(parameters, 'hypothalamusAdh.relativeMinimum');
const relativeMaximum = requireParameter(parameters, 'hypothalamusAdh.relativeMaximum');
const circadianAmplitudeRelative = parameters['hypothalamusAdh.circadianAmplitudeRelative'] ?? null;
const circadianPeakHour = parameters['hypothalamusAdh.circadianPeakHour'] ?? null;

if (
  circadianAmplitudeRelative !== null
  && (typeof circadianAmplitudeRelative !== 'number' || !Number.isFinite(circadianAmplitudeRelative) || circadianAmplitudeRelative < 0)
) {
  throw new Error('hypothalamusAdh.circadianAmplitudeRelative must be null or a non-negative finite number');
}
if (
  circadianPeakHour !== null
  && (typeof circadianPeakHour !== 'number' || !Number.isFinite(circadianPeakHour) || circadianPeakHour < 0 || circadianPeakHour >= 24)
) {
  throw new Error('hypothalamusAdh.circadianPeakHour must be null or a finite number in [0, 24)');
}

const osmoticThresholdMOsmKg = finiteParameter(
  'hypothalamusAdh.osmoticThresholdMOsmKg',
  parameters['hypothalamusAdh.osmoticThresholdMOsmKg'],
  284.3,
);
const osmoticSlopeRelativePerMOsmKg = finiteParameter(
  'hypothalamusAdh.osmoticSlopeRelativePerMOsmKg',
  parameters['hypothalamusAdh.osmoticSlopeRelativePerMOsmKg'],
  0.15,
);
const plasmaVolumeThresholdFraction = finiteParameter(
  'hypothalamusAdh.plasmaVolumeThresholdFraction',
  parameters['hypothalamusAdh.plasmaVolumeThresholdFraction'],
  0.08,
);
const volumePlasmaGainRelative = finiteParameter(
  'hypothalamusAdh.volumePlasmaGainRelative',
  parameters['hypothalamusAdh.volumePlasmaGainRelative'],
  2.0,
);
const referencePlasmaVolumeRaw = finiteParameter(
  'hypothalamusAdh.referencePlasmaVolumeMl',
  parameters['hypothalamusAdh.referencePlasmaVolumeMl'],
  2500,
);
const referencePlasmaVolumeMl = scaleByBodyWeight(
  referencePlasmaVolumeRaw,
  'hypothalamusAdh.referencePlasmaVolumeMl',
);

const REFERENCE_BLOOD_VOLUME_ML =
  getNumericParameterOverride('blood.referenceBloodVolumeMl') ?? scaleByBodyWeight(5000);

export const initialState: AdhState = {
  relativeConcentration: REFERENCE_RELATIVE_CONCENTRATION,
};

export const fields = {
  relativeConcentration: { unit: '1', mode: 'absolute' },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readBloodVolumeMl(blood: Readonly<BloodReading> | undefined): number {
  if (blood === undefined) return REFERENCE_BLOOD_VOLUME_ML;
  if (typeof blood !== 'object' || blood === null) {
    throw new Error('hypothalamusAdh: blood must be an object');
  }
  const bloodVolumeMl = blood.bloodVolumeMl;
  if (typeof bloodVolumeMl !== 'number' || !Number.isFinite(bloodVolumeMl) || bloodVolumeMl < 0) {
    throw new Error('hypothalamusAdh: blood.bloodVolumeMl must be a finite non-negative number');
  }
  return bloodVolumeMl;
}

function circadianTargetOffset(wallTimeMs: number | undefined): number {
  if (
    circadianAmplitudeRelative === null || circadianAmplitudeRelative === 0 || circadianPeakHour === null
    || typeof wallTimeMs !== 'number' || !Number.isFinite(wallTimeMs)
  ) return 0;
  const clockHour = resolveCircadianHour(wallTimeMs);
  return circadianAmplitudeRelative * Math.cos((2 * Math.PI * (clockHour - circadianPeakHour)) / 24);
}

function readNewDriveTarget(bodyFluid: Readonly<BodyFluidReading>): number {
  const rawOsmolality = bodyFluid.plasmaOsmolalityMOsmKg;
  if (typeof rawOsmolality !== 'number' || !Number.isFinite(rawOsmolality) || rawOsmolality < 0) {
    throw new Error(
      'hypothalamusAdh: bodyFluid.plasmaOsmolalityMOsmKg must be a finite non-negative number',
    );
  }
  const rawPlasmaVolume = bodyFluid.plasmaVolumeMl;
  if (typeof rawPlasmaVolume !== 'number' || !Number.isFinite(rawPlasmaVolume) || rawPlasmaVolume < 0) {
    throw new Error(
      'hypothalamusAdh: bodyFluid.plasmaVolumeMl must be a finite non-negative number',
    );
  }
  const osmTerm = Math.max(0, rawOsmolality - osmoticThresholdMOsmKg)
    * osmoticSlopeRelativePerMOsmKg;
  const volumeDeficit = referencePlasmaVolumeMl > 0
    ? 1 - rawPlasmaVolume / referencePlasmaVolumeMl
    : 0;
  const volumeTerm = Math.max(0, volumeDeficit - plasmaVolumeThresholdFraction)
    * volumePlasmaGainRelative;
  return 1 + osmTerm + volumeTerm;
}

export function heartbeat(io: IO): void {
  const prev = io.read(id) ?? initialState;
  const bodyFluid = io.read('bodyFluid');
  let baseTarget: number;
  if (bodyFluid !== undefined && bodyFluid !== null && bodyFluid.plasmaOsmolalityMOsmKg !== undefined) {
    baseTarget = readNewDriveTarget(bodyFluid);
  } else {
    const bloodVolumeMl = readBloodVolumeMl(io.read('blood'));
    const waterDeficit = bodyFluid?.waterDeficit;
    baseTarget = adhTarget(waterDeficit, { deficitGain, relativeMinimum, relativeMaximum })
      + volumeGain * (1 - bloodVolumeMl / REFERENCE_BLOOD_VOLUME_ML);
  }

  const target = clamp(
    baseTarget + circadianTargetOffset(io.wallTimeMs),
    relativeMinimum,
    relativeMaximum,
  );
  const current = Number.isFinite(prev.relativeConcentration)
    ? prev.relativeConcentration
    : REFERENCE_RELATIVE_CONCENTRATION;

  io.write({
    relativeConcentration: advanceRelativeConcentration(
      current,
      target,
      io.dt / 60,
      timeConstantMin,
    ),
  });
}
