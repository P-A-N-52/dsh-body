/*
 * 部位 `hypothalamusAdh`：下丘脑神经内分泌脚本，把体液水量亏缺代理
 * `bodyFluid.waterDeficit` 与血容量亏缺映射成相对 ADH 水平 `relativeConcentration`。
 * 只写自己的部位，不读口渴部位，也不产出动作、通知或饮水行为；口渴由
 * `hypothalamus-thirst.ts` 独立写 `hypothalamusThirst`。
 *
 * 来源：`SRC-OTA-1994`（`organs/human-organs/kidney/references/notes/ota-1994.md`）与
 * `SRC-ANDERSEN-1990`（`organs/human-organs/kidney/references/notes/andersen-1990.md`）；
 * 原文定位、支撑的方向与不能推出什么见 `hypothalamus-adh-core.ts` 头部。
 * - SRC-FORSLING-1998 / forsling-1998（references/notes/forsling-1998.md，摘要 Results）：
 *   只支持按昼夜相位比较血浆 AVP；未提供可标定此相对池的振幅，不能把自然昼夜当纯内源相位。
 * - SRC-NADAL-1996 / nadal-1996（references/notes/nadal-1996.md，摘要）：
 *   倒班队列的峰值不在当地夜间；不给所有人固定峰相，不把睡眠与内源相位作因果归因。
 * - SRC-KAMPERIS-2010 / kamperis-2010（kidney/references/notes/kamperis-2010.md，摘要）：
 *   年轻人睡眠剥夺增多夜间产尿，却无显著 AVP 改变；本支不拿睡眠或尿量比当 ADH 输入。
 * 参数在 `hypothalamus-adh.parameters.json`；工程值标 `design`，未标定节律值标 `unset`。
 * 相对水平不是血浆 AVP 浓度、分泌速率或渗透压。
 *
 * 工程假设（design）：一阶滞后提供工程反应延迟；初值为参考水平 1；只读轮初快照，
 * 同一轮里 `bodyFluid` 的吸收/产尿下一轮才反映；缺失或非有限 `waterDeficit` 按 0。
 * 血容量项为 `volumeGain × (1 − blood.bloodVolumeMl / 5000)`，加在水量亏缺目标上后一起
 * 受 [relativeMinimum, relativeMaximum] 钳制；5000 mL 是 `blood.referenceBloodVolumeMl`
 * 的 `design` 基线，不是实测血容量或血浆容量。`blood` 未加载时该项为 0（与接入前一致）；
 * 已加载但 `bloodVolumeMl` 缺失、非有限或为负时抛错使本轮失败，不写状态。
 * 可选节律对既有目标附加一个本地时钟相位余弦，仍只用现有一阶滞后、钳位及肾脏消费者。
 * 相位是钟表代理，不是实测生物相位。缺振幅、峰相或仿真钟时关闭；不使用环境照度或睡眠门控。
 * 不建模渗透压、血压/RAAS、运动或疾病；不调用 io.notify，也不处理动作。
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

export function heartbeat(io: IO): void {
  const prev = io.read(id) ?? initialState;
  const bloodVolumeMl = readBloodVolumeMl(io.read('blood'));
  const waterDeficit = io.read('bodyFluid')?.waterDeficit;

  const target = clamp(
    adhTarget(waterDeficit, { deficitGain, relativeMinimum, relativeMaximum })
      + volumeGain * (1 - bloodVolumeMl / REFERENCE_BLOOD_VOLUME_ML)
      + circadianTargetOffset(io.wallTimeMs),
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
