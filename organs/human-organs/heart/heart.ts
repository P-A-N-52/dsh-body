/*
 * 心脏泵血薄切片（heart）：按轮初活动、自主神经交感张力（`autonomic.sympatheticMm`）与
 * 睡眠副交感下调合成驱动，写心率、搏出量与心输出；部位 `heart` 的唯一写者。消费者是 `blood`：
 * 下一轮读轮初 `cardiacOutputMlMin` 算氧输送与血压代理。
 *
 * 公式（design）：
 *   sleepBase = sleep.sleeping === true && !startleThisRound
 *     ? (sleepStage === 'deep' ? 0.78 : 0.86)
 *     : 1
 *   effectiveSympatheticMm = startleThisRound
 *     ? Math.max(autonomic.sympatheticMm, 85)
 *     : autonomic.sympatheticMm
 *   drive = sleepBase
 *         + activityGain × intensity（轮初 remainingExerciseMin > 0 时；否则 0）
 *         + sympatheticDriveGain × effectiveSympatheticMm
 *   minHeartRate = (sleep.sleeping === true && !startleThisRound) ? 42 : restingHeartRatePerMin
 *   heartRatePerMin = clamp(restingHeartRatePerMin × drive, minHeartRate, maxHeartRatePerMin)
 *   preloadFactor = blood 存在时 clamp(blood.bloodVolumeMl / 5000, 0.5, 1.15)；否则 1
 *   strokeVolumeMl = clamp(restingStrokeVolumeMl × (1 + 0.2 × (drive − 1)) × preloadFactor,
 *                          30, 140)
 *   cardiacOutputMlMin = heartRatePerMin × strokeVolumeMl
 *
 * 清醒静息且无应激时 `sleepBase = 1`、`effectiveSympatheticMm = 0`，保持 70 bpm / 70 mL 静息基线；
 * 睡眠期间心率生理性下调至 ~55–60 bpm；遭遇紧急惊醒时同轮感知危机并拉高心率与心输出。
 * 不再借用 `adrenal.cortisolRelative` 充当交感代理。
 *
 * 副交感心率制动（M93，`heart.parasympatheticRateGain` 默认 `null` 关闭 legacy；新参数全部 `design`/`unset`、
 * `source: null`，不是人体测量或 `validated`）：门控非 null 且轮初清醒且非有效睡眠时可选读轮初
 * `autonomic.parasympatheticMm`（缺失/未加载按 `parasympatheticReferenceMm` 20；存在但非有限或负抛错不写），
 * `paraFactor = clamp(1 − gain × max(0, parasympatheticMm − reference), 0.2, 1)` 单侧乘入 HR；清醒下限改用
 * `minAwakeHeartRatePerMin`（45，安全钳），睡眠仍用 42。睡眠/入睡/醒来轮跳过制动以避免与 `sleepBase`
 * 双计；`parasympatheticMm` 高于参考的同时心醒后交接由 `autonomic` 侧的 wake handoff 提供（轮初睡眠态
 * 上的副交感残留不在本脚本按阈值猜测）。门控关闭时不读取 `parasympatheticMm`，旧公式逐位不变。
 * 方向背景仅参考 heart/references/notes 的 katona-1982（静息乘法迷走制动与内在心率，仅相对参考的方向，
 * mm 映射不是该文测量）、brain/references/notes 的 perini-1989 / wang-2011（运动后交感撤退与残余时间尺度）及 autonomic 的血压反射
 * 笔记；不建血管阻力/静脉回流、不直接扩血管、不读舒张压，SV/CO/ANP 公式不变。
 *
 * 证据与未验证：全部参数标 `design`；三项睡眠底盘增益（`lightSleepDriveBase` /
 * `deepSleepDriveBase` / `remSleepDriveBase`）带 `source: SRC-SOMERS-1993`（仅借睡眠期心率/交感
 * 下调方向，数值本身是 design，笔记见 heart/references/notes/somers-1993.md），其余参数 `source: null`。
 * 不建模心电、瓣膜、心律、后负荷、运动性高血压或心衰。输出含四个泵血数字段（含
 * `maxCardiacOutputMlMin`）与 ANP 相对水平，JSON-safe；无 transfer、动作或通知。
 *
 * ANP 相对水平（`anpRelative`，全部 `design`，不是实测 pg/mL）：目标
 * `clamp(1 + anpPlasmaVolumeGain·(bodyFluid.plasmaVolumeMl / anpReferencePlasmaVolumeMl - 1), anpMin, anpMax)`，
 * 一阶滞后时间常数 `anpTimeConstantMin`（默认 1440 min，急性等渗负荷下近不变、多日容量扩张渐升）。
 * `bodyFluid` 未加载或 `plasmaVolumeMl` 缺失时按参考血浆容量（比值 1）；已加载且字段存在但非数值、
 * 非有限或为负时抛错使本轮不写。旧状态缺 `anpRelative` 时按 1 起步；`io.dt` 缺失按 0（不推进滞后）。
 * Sagnella 1990/1993、Andersen 1998 等只支撑容量/钠扩张与 ANP 的慢方向，不支撑本增益或时间常数。
 */
import {
  getNumericParameterOverride,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';

const ACTIVE_WAKING_ACTIONS = new Set([
  'eat',
  'drink',
  'urinate',
  'defecate',
  'exercise',
  'sex',
  'orgasm',
  'express_milk',
  'breastfeed',
]);

function readPos(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function readNum(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function hasEmergencyCrisis(io: IO): boolean {
  const bladder = io.read('bladder');
  if (readPos(bladder?.involuntaryVoidedMl) > 0) return true;
  const blood = io.read('blood');
  if (typeof blood?.systolicMmHg === 'number' && Number.isFinite(blood.systolicMmHg) && blood.systolicMmHg < 78) {
    return true;
  }
  const intero = io.read('interoception');
  if (!intero) return false;
  if (readNum(intero.dyspneaMm, 0) >= 90) return true;
  if (readNum(intero.hypoglycemiaMm, 0) >= 85) return true;
  if (readNum(intero.heatMm, 0) >= 85) return true;
  if (readNum(intero.coldMm, 0) >= 85) return true;
  const rawSensations = intero.sensations;
  if (rawSensations && typeof rawSensations === 'object' && !Array.isArray(rawSensations)) {
    for (const entry of Object.values(rawSensations as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as { urgent?: unknown; intensityMm?: unknown };
      if (rec.urgent === true && typeof rec.intensityMm === 'number' && rec.intensityMm >= 65) {
        return true;
      }
    }
  }
  return false;
}

export const id = 'heart';
export const actionTypes: string[] = [];

type SleepStage = 'awake' | 'light' | 'deep' | 'rem';

type HeartState = {
  heartRatePerMin: number;
  strokeVolumeMl: number;
  cardiacOutputMlMin: number;
  maxCardiacOutputMlMin: number;
  anpRelative: number;
};

type ActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

type AutonomicReading = {
  sympatheticMm?: unknown;
  parasympatheticMm?: unknown;
};

type SleepReading = {
  sleeping?: unknown;
  sleepStage?: unknown;
};

type BloodReading = {
  bloodVolumeMl?: unknown;
};

const parameters = loadParameters(new URL('./heart.parameters.json', import.meta.url));

function finiteParameter(id: string, raw: unknown, fallback: number): number {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}
const restingHeartRatePerMin = requireParameter(
  parameters,
  'heart.restingHeartRatePerMin',
);
const maxHeartRatePerMin = requireParameter(parameters, 'heart.maxHeartRatePerMin');
const restingStrokeVolumeMl = scaleByBodyWeight(
  requireParameter(parameters, 'heart.restingStrokeVolumeMl'),
  'heart.restingStrokeVolumeMl',
);
const activityGain = requireParameter(parameters, 'heart.activityGain');
void requireParameter(parameters, 'heart.catecholamineGain');

const sympatheticDriveGain = requireParameter(parameters, 'heart.sympatheticDriveGain');
const startleFloorSympatheticMm = requireParameter(parameters, 'heart.startleFloorSympatheticMm');
const lightSleepDriveBase = requireParameter(parameters, 'heart.lightSleepDriveBase');
const deepSleepDriveBase = requireParameter(parameters, 'heart.deepSleepDriveBase');
const remSleepDriveBase = requireParameter(parameters, 'heart.remSleepDriveBase');
const minSleepHeartRatePerMin = requireParameter(parameters, 'heart.minSleepHeartRatePerMin');

function optionalGateParameter(raw: unknown, parameterId: string): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new Error(
      `Parameter ${parameterId} must be null or a non-negative finite number; got ${String(raw)}`,
    );
  }
  return raw;
}

// 新参数按可选读取：旧 v3 冻结参数文件缺这些键时门控按 null（关闭），参考/下限按 design 默认值回退。
const parasympatheticRateGain = optionalGateParameter(
  parameters['heart.parasympatheticRateGain'],
  'heart.parasympatheticRateGain',
);
const parasympatheticReferenceMm = finiteParameter(
  'heart.parasympatheticReferenceMm',
  parameters['heart.parasympatheticReferenceMm'],
  20,
);
const minAwakeHeartRatePerMin = finiteParameter(
  'heart.minAwakeHeartRatePerMin',
  parameters['heart.minAwakeHeartRatePerMin'],
  45,
);
const strokeVolumeGain = requireParameter(parameters, 'heart.strokeVolumeGain');
const referenceBloodVolumeMl = getNumericParameterOverride('blood.referenceBloodVolumeMl')
  ?? scaleByBodyWeight(5000);
const anpPlasmaVolumeGain = finiteParameter(
  'heart.anpPlasmaVolumeGain',
  parameters['heart.anpPlasmaVolumeGain'],
  0.5,
);
const anpTimeConstantMin = finiteParameter(
  'heart.anpTimeConstantMin',
  parameters['heart.anpTimeConstantMin'],
  1440,
);
const anpMin = finiteParameter('heart.anpMin', parameters['heart.anpMin'], 0.2);
const anpMax = finiteParameter('heart.anpMax', parameters['heart.anpMax'], 3);
const anpReferencePlasmaVolumeRaw = finiteParameter(
  'heart.anpReferencePlasmaVolumeMl',
  parameters['heart.anpReferencePlasmaVolumeMl'],
  2500,
);
const anpReferencePlasmaVolumeMl = scaleByBodyWeight(
  anpReferencePlasmaVolumeRaw,
  'heart.anpReferencePlasmaVolumeMl',
);
const strokeVolumeRange = { min: scaleByBodyWeight(30), max: scaleByBodyWeight(140) };
const preloadFactorRange = { min: 0.5, max: 1.15 };
const maxDrive = 1 + Math.max(activityGain, sympatheticDriveGain * 100);
const maxStrokeVolumeMl = restingStrokeVolumeMl * (1 + strokeVolumeGain * (maxDrive - 1));
const maxCardiacOutputMlMin = maxHeartRatePerMin * maxStrokeVolumeMl;

export const initialState: HeartState = {
  heartRatePerMin: restingHeartRatePerMin,
  strokeVolumeMl: restingStrokeVolumeMl,
  cardiacOutputMlMin: restingHeartRatePerMin * restingStrokeVolumeMl,
  maxCardiacOutputMlMin,
  anpRelative: 1,
};

export const fields = {
  heartRatePerMin: { unit: '1/min', mode: 'absolute' },
  strokeVolumeMl: { unit: 'mL', mode: 'absolute' },
  cardiacOutputMlMin: { unit: 'mL/min', mode: 'absolute' },
  maxCardiacOutputMlMin: { unit: 'mL/min', mode: 'absolute' },
  anpRelative: { unit: '1', mode: 'absolute' },
};

type IO = {
  read(id: 'heart'): Readonly<HeartState> | undefined;
  read(id: 'bodyFluid'): Readonly<{ plasmaVolumeMl?: unknown }> | undefined;
  read(id: 'physicalActivity'): Readonly<ActivityReading> | undefined;
  read(id: 'autonomic'): Readonly<AutonomicReading> | undefined;
  read(id: 'sleep'): Readonly<SleepReading & { sleepPressureMm?: unknown; sleepDurationMin?: unknown }> | undefined;
  read(id: 'blood'): Readonly<BloodReading & { systolicMmHg?: unknown }> | undefined;
  read(id: 'pineal'): Readonly<{ melatoninRelative?: unknown }> | undefined;
  read(id: 'interoception'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'bladder'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'colon'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'uterus'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'mammaryGlands'): Readonly<Record<string, unknown>> | undefined;
  readonly dt?: number;
  readonly actions?: readonly Readonly<{ type?: unknown; reason?: unknown; startle?: unknown }>[];
  write(next: HeartState): void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function requireFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`heart: ${name} must be a finite number`);
  }
  return value;
}

function readIntensity(activity: Readonly<ActivityReading> | undefined): number {
  if (activity === undefined) return 0;
  const remainingExerciseMin = requireFinite(
    activity.remainingExerciseMin,
    'physicalActivity.remainingExerciseMin',
  );
  const intensity = requireFinite(activity.intensity, 'physicalActivity.intensity');
  if (remainingExerciseMin < 0) {
    throw new Error('heart: physicalActivity.remainingExerciseMin must not be negative');
  }
  if (intensity < 0 || intensity > 1) {
    throw new Error('heart: physicalActivity.intensity must be between 0 and 1');
  }
  return remainingExerciseMin > 0 ? intensity : 0;
}

function readSympatheticMm(autonomic: Readonly<AutonomicReading> | undefined): number {
  if (autonomic === undefined) return 0;
  const sympatheticMm = requireFinite(
    autonomic.sympatheticMm,
    'autonomic.sympatheticMm',
  );
  if (sympatheticMm < 0) {
    throw new Error('heart: autonomic.sympatheticMm must not be negative');
  }
  return clamp(sympatheticMm, 0, 100);
}

function readParasympatheticMm(
  autonomic: Readonly<AutonomicReading> | undefined,
  referenceMm: number,
): number {
  if (autonomic === undefined) return referenceMm;
  const parasympatheticMm = autonomic.parasympatheticMm;
  if (parasympatheticMm === undefined) return referenceMm;
  if (typeof parasympatheticMm !== 'number' || !Number.isFinite(parasympatheticMm)) {
    throw new Error('heart: autonomic.parasympatheticMm must be a finite number');
  }
  if (parasympatheticMm < 0) {
    throw new Error('heart: autonomic.parasympatheticMm must not be negative');
  }
  return parasympatheticMm;
}

function readPreloadFactor(blood: Readonly<BloodReading> | undefined): number {
  if (blood === undefined) return 1;
  const bloodVolumeMl = requireFinite(blood.bloodVolumeMl, 'blood.bloodVolumeMl');
  if (bloodVolumeMl < 0) {
    throw new Error('heart: blood.bloodVolumeMl must not be negative');
  }
  return clamp(
    bloodVolumeMl / referenceBloodVolumeMl,
    preloadFactorRange.min,
    preloadFactorRange.max,
  );
}

function readPlasmaVolumeMl(bodyFluid: unknown): number {
  if (bodyFluid === undefined) return anpReferencePlasmaVolumeMl;
  if (typeof bodyFluid !== 'object' || bodyFluid === null || Array.isArray(bodyFluid)) {
    throw new Error('heart: bodyFluid must be an object');
  }
  const value = (bodyFluid as Record<string, unknown>).plasmaVolumeMl;
  if (value === undefined) return anpReferencePlasmaVolumeMl;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('heart: bodyFluid.plasmaVolumeMl must be a finite non-negative number');
  }
  return value;
}

function resolvePrevAnp(state: Readonly<Partial<HeartState>> | undefined): number {
  if (state === undefined) return 1;
  const value = state.anpRelative;
  if (value === undefined) return 1;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return 1;
}

function readSleepStage(sleep: Readonly<SleepReading> | undefined): SleepStage {
  if (sleep?.sleeping !== true) return 'awake';
  if (sleep.sleepStage === 'light' || sleep.sleepStage === 'deep' || sleep.sleepStage === 'rem') {
    return sleep.sleepStage;
  }
  return 'light';
}

export function heartbeat(io: IO): void {
  const intensity = readIntensity(io.read('physicalActivity'));
  const autonomic = io.read('autonomic');
  const sympatheticMm = readSympatheticMm(autonomic);
  const preloadFactor = readPreloadFactor(io.read('blood'));
  const sleep = io.read('sleep');
  const bodyFluid = io.read('bodyFluid');
  const sleeping = sleep?.sleeping === true;
  const sleepStage = readSleepStage(sleep);

  const actions = io.actions ?? [];
  let finalIntent: 'sleep' | 'wake' | null = null;
  let explicitStartleRequested = false;
  for (const action of actions) {
    const type = action?.type;
    if (type === 'sleep') {
      finalIntent = 'sleep';
    } else if (type === 'wake_up') {
      finalIntent = 'wake';
      if (action?.startle === true) explicitStartleRequested = true;
    } else if (typeof type === 'string' && ACTIVE_WAKING_ACTIONS.has(type)) {
      finalIntent = 'wake';
    }
  }
  const startleThisRound = sleeping && (explicitStartleRequested || hasEmergencyCrisis(io));
  const wakingThisRound = startleThisRound || (sleeping && finalIntent === 'wake');

  const effectiveSleep = sleeping
    ? !wakingThisRound
    : finalIntent === 'sleep';
  const effectiveSleepStage = effectiveSleep
    ? (sleeping ? sleepStage : 'light')
    : 'awake';
  const sleepBase = !effectiveSleep
    ? 1
    : effectiveSleepStage === 'deep'
      ? deepSleepDriveBase
      : effectiveSleepStage === 'rem'
        ? remSleepDriveBase
        : lightSleepDriveBase;
  const effectiveSympatheticMm = startleThisRound
    ? Math.max(sympatheticMm, startleFloorSympatheticMm)
    : sympatheticMm;

  const extraDrive = Math.max(
    activityGain * intensity,
    sympatheticDriveGain * effectiveSympatheticMm,
  );
  const drive = sleepBase + extraDrive;
  const heartRateFactor = parasympatheticRateGain !== null && !sleeping && !effectiveSleep
    ? clamp(
      1 - parasympatheticRateGain * Math.max(
        0,
        readParasympatheticMm(autonomic, parasympatheticReferenceMm) - parasympatheticReferenceMm,
      ),
      0.2,
      1,
    )
    : 1;
  const minHr = effectiveSleep
    ? Math.min(restingHeartRatePerMin, minSleepHeartRatePerMin)
    : parasympatheticRateGain !== null
      ? minAwakeHeartRatePerMin
      : restingHeartRatePerMin;
  const heartRatePerMin = clamp(
    restingHeartRatePerMin * drive * heartRateFactor,
    minHr,
    maxHeartRatePerMin,
  );
  const strokeVolumeMl = clamp(
    restingStrokeVolumeMl * (1 + strokeVolumeGain * (drive - 1)) * preloadFactor,
    strokeVolumeRange.min,
    strokeVolumeRange.max,
  );
  const cardiacOutputMlMin = heartRatePerMin * strokeVolumeMl;

  const plasmaVolumeMl = readPlasmaVolumeMl(bodyFluid);
  const anpTarget = clamp(
    1 + anpPlasmaVolumeGain * (
      anpReferencePlasmaVolumeMl > 0
        ? plasmaVolumeMl / anpReferencePlasmaVolumeMl - 1
        : 0
    ),
    anpMin,
    anpMax,
  );
  const prevAnp = resolvePrevAnp(io.read('heart'));
  const dtSeconds = typeof io.dt === 'number' && Number.isFinite(io.dt) ? Math.max(0, io.dt) : 0;
  const dtMin = dtSeconds / 60;
  const anpLag = anpTimeConstantMin > 0 ? 1 - Math.exp(-dtMin / anpTimeConstantMin) : 1;
  const anpRelative = prevAnp + anpLag * (anpTarget - prevAnp);

  io.write({
    heartRatePerMin,
    strokeVolumeMl,
    cardiacOutputMlMin,
    maxCardiacOutputMlMin,
    anpRelative,
  });
}
