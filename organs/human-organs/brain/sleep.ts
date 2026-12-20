/**
 * 大脑睡眠节律脚本（sleep）：维护清醒/睡眠双稳态、睡眠周期分期（light/deep/rem）、
 * Process S 睡眠压力、睡眠惯性（sleepInertiaMm）与同轮醒因（wakeEvent）。
 *
 * 模型边界（design）：
 * - 清醒累积率（wakePressureRateMmMin = 0.08 mm/min）与按分期加权的睡眠半衰期恢复
 *   （sleepRecoveryHalfTimeMin = 150 min，深睡 1.3x、REM 0.9x）；
 * - 按 90 min 周期演进 `sleepStage`（前夜/高压力期深睡占比更高，后半程 REM 占比更高）；
 * - 醒后触发 `sleepInertiaMm`（深睡打断 65 > 浅睡/REM 打断 40 > 惊醒 25 > 自然醒 15），
 *   按 20 min 半衰期回落；
 * - 睡眠期间若命中 `wake-evaluation` 紧急惊醒（`startle`）、重要睡眠阈值（`important`）、
 *   主动行为（吃/喝/如厕/运动/性行为）或 `wake_up`（含 `reason: 'speech'`），同轮将
 *   `sleeping` 置为 `false` 并写出 `wakeEvent`；
 * - 未建模：真实脑电波形、REM 梦境内容、呼吸暂停与睡眠剥夺长期损伤。
 *
 * 科学方向（均标 design，无独立人体 PSG/EEG 标定）：
 * - `SRC-BORBELY-2016` (borbely-2016.md)：Process S（清醒积累 / 睡期回落）× Process C 联合门控自然醒；
 * - `SRC-DIJK-1995` (dijk-1995.md)：深睡优先受高睡眠压力与生物夜早期驱动，后期与低压力期向 REM 迁移；
 * - `SRC-PHILLIPS-2007` (phillips-2007.md)：高交感张力入睡期先驻留浅睡再平稳转深睡的开关滞回方向。
 * - S05 入睡驱动热调制（默认关闭，`sleepOnsetDriveMm`）：方向依据 `SRC-KRAUCHI-2000` / `SRC-KRAUCHI-2007`
 *   （远端-近端皮温梯度代理 DPG 或血管舒张/热失增大 → 更短入睡潜伏期，冷肢/血管舒张受损 → SOL 延长；
 *   `SRC-PACHE-2001`、`SRC-HAGHAYEGH-2019` 同向，`SRC-RAYMANN-2008` 仅睡眠中皮肤操控旁证）。
 *   两个热增益参数默认 unset/null（关闭）；开启后仅在清醒轮把 `clamp(sleepPressureMm + modifier, 0, 100)`
 *   写入独立代理 `sleepOnsetDriveMm`，不改 `sleepPressureMm`、分期或自然醒语义；摘要无定量斜率。
 */
import { loadParameters, requireParameter } from '../../../lib/parameters.js';
import { settleSleepRound, type SleepStage, type WakeEvent } from './wake-evaluation.ts';

export interface SleepState {
  sleeping: boolean;
  sleepPressureMm: number;
  sleepDurationMin: number;
  sleepStage: SleepStage;
  sleepInertiaMm: number;
  wakeEvent: WakeEvent;
  sleepOnsetDriveMm: number;
}

interface PinealRead {
  readonly melatoninRelative?: unknown;
}

interface BodyAction {
  readonly type?: unknown;
  readonly reason?: unknown;
  readonly startle?: unknown;
}

interface SleepIo {
  read(id: 'sleep'): Readonly<Partial<SleepState>> | undefined;
  read(id: 'pineal'): PinealRead | undefined;
  read(id: 'autonomic'): Readonly<{ sympatheticMm?: unknown }> | undefined;
  read(id: 'interoception'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'bladder'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'colon'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'blood'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'uterus'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'mammaryGlands'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'thermoregulation'): Readonly<Record<string, unknown>> | undefined;
  readonly actions: readonly BodyAction[];
  readonly dt: number;
  write(next: SleepState): void;
}

const PARAMS = loadParameters(new URL('./sleep.parameters.json', import.meta.url));
const INERTIA_NATURAL_WAKE_MM = requireParameter(PARAMS, 'sleep.inertiaNaturalWakeMm');
const INERTIA_LIGHT_WAKE_MM = requireParameter(PARAMS, 'sleep.inertiaLightWakeMm');
const INERTIA_DEEP_WAKE_MM = requireParameter(PARAMS, 'sleep.inertiaDeepWakeMm');
const INERTIA_STARTLE_WAKE_MM = requireParameter(PARAMS, 'sleep.inertiaStartleWakeMm');
const INERTIA_HALF_TIME_MIN = requireParameter(PARAMS, 'sleep.inertiaHalfTimeMin');

function optionalNonNegativeParameter(value: unknown, parameterId: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `Parameter ${parameterId} must be null or a non-negative finite number; got ${String(value)}`,
    );
  }
  return value;
}

// 新参数按可选读取并兜底：旧 v3 冻结参数文件缺键时按关闭（null）处理，不用 requireParameter。
const THERMAL_ONSET_DPG_GAIN_MM_PER_C = optionalNonNegativeParameter(
  PARAMS['sleep.thermalOnsetDpgGainMmPerC'], 'sleep.thermalOnsetDpgGainMmPerC',
);
const THERMAL_ONSET_VASODILATION_GAIN_MM_PER_KCAL_MIN_PER_C = optionalNonNegativeParameter(
  PARAMS['sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC'],
  'sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC',
);

export const id = 'sleep';

export const actionTypes = ['sleep', 'wake_up'];

export const initialState: SleepState = {
  sleeping: false,
  sleepPressureMm: 0,
  sleepDurationMin: 0,
  sleepStage: 'awake',
  sleepInertiaMm: 0,
  wakeEvent: 'none',
  sleepOnsetDriveMm: 0,
};

export const fields = {
  sleeping: { unit: '1', mode: 'absolute' },
  sleepPressureMm: { unit: 'mm', mode: 'absolute' },
  sleepDurationMin: { unit: 'min', mode: 'absolute' },
  sleepStage: { unit: '1', mode: 'absolute' },
  sleepInertiaMm: { unit: 'mm', mode: 'absolute' },
  wakeEvent: { unit: '1', mode: 'absolute' },
  sleepOnsetDriveMm: { unit: 'mm', mode: 'absolute' },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null;
}

function finiteField(record: Record<string, unknown> | null, key: string): number | null {
  if (record === null) return null;
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function thermalOnsetModifierMm(io: SleepIo): number {
  if (
    THERMAL_ONSET_DPG_GAIN_MM_PER_C === null
    && THERMAL_ONSET_VASODILATION_GAIN_MM_PER_KCAL_MIN_PER_C === null
  ) return 0;
  const thermo = asRecord(io.read('thermoregulation'));
  if (thermo === null) return 0;
  let modifier = 0;
  if (THERMAL_ONSET_DPG_GAIN_MM_PER_C !== null) {
    const regional = asRecord(thermo.regionalThermal);
    const handsC = finiteField(asRecord(regional?.hands), 'skinTemperatureC');
    const feetC = finiteField(asRecord(regional?.feet), 'skinTemperatureC');
    const chestC = finiteField(asRecord(regional?.chest), 'skinTemperatureC');
    if (handsC !== null && feetC !== null && chestC !== null) {
      const dpgProxyC = (handsC + feetC) / 2 - chestC;
      modifier += THERMAL_ONSET_DPG_GAIN_MM_PER_C * dpgProxyC;
    }
  }
  if (THERMAL_ONSET_VASODILATION_GAIN_MM_PER_KCAL_MIN_PER_C !== null) {
    const heatBalance = asRecord(thermo.heatBalance);
    const vasodilation = finiteField(heatBalance, 'vasodilationConductanceKcalMinPerC');
    if (vasodilation !== null && vasodilation >= 0) {
      modifier += THERMAL_ONSET_VASODILATION_GAIN_MM_PER_KCAL_MIN_PER_C * vasodilation;
    }
  }
  return modifier;
}

function normalizeStage(value: unknown, sleeping: boolean): SleepStage {
  if (!sleeping) return 'awake';
  if (value === 'light' || value === 'deep' || value === 'rem') return value;
  return 'light';
}

export function heartbeat(io: SleepIo): void {
  const prev = io.read('sleep');
  const prevSleeping = prev?.sleeping === true;
  const prevStage = normalizeStage(prev?.sleepStage, prevSleeping);
  const dtMin = Math.max(0, finiteOr(io.dt, 60) / 60);
  const pineal = io.read('pineal');
  const next = settleSleepRound(io, {
    prevSleeping,
    sleepStage: prevStage,
    sleepPressureMm: prev?.sleepPressureMm,
    sleepDurationMin: prev?.sleepDurationMin,
    pinealMelatoninRelative: pineal?.melatoninRelative,
    hasPineal: pineal !== undefined,
    dtMin,
  });

  let sleepInertiaMm = 0;
  if (next.wakeEvent === 'natural') {
    sleepInertiaMm = INERTIA_NATURAL_WAKE_MM;
  } else if (!next.sleeping) {
    if (prevSleeping) {
      if (next.wakeEvent === 'startle') {
        sleepInertiaMm = INERTIA_STARTLE_WAKE_MM;
      } else if (prevStage === 'deep') {
        sleepInertiaMm = INERTIA_DEEP_WAKE_MM;
      } else {
        sleepInertiaMm = INERTIA_LIGHT_WAKE_MM;
      }
    } else {
      const prevInertia = clamp(finiteOr(prev?.sleepInertiaMm, 0), 0, 100);
      const inertiaRetention = INERTIA_HALF_TIME_MIN > 0 ? Math.pow(0.5, dtMin / INERTIA_HALF_TIME_MIN) : 0;
      sleepInertiaMm = clamp(prevInertia * inertiaRetention, 0, 100);
    }
  }

  io.write({
    ...next,
    sleepInertiaMm,
    sleepOnsetDriveMm: clamp(
      next.sleepPressureMm + (next.sleeping ? 0 : clamp(thermalOnsetModifierMm(io), -100, 100)),
      0,
      100,
    ),
  });
}
