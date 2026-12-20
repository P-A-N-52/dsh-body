/*
 * 部位 `pineal`：松果体薄切片，按本地时钟（太阳光周期 + SCN 生物夜相位 + 光输入累积的相位偏移）
 * 与当前睡眠/自主状态联合计算褪黑素相对量 `melatoninRelative`（`1` 为工程基线，0–2 的无量纲相对
 * 尺度），并在显式照度输入下累积有界相位状态 `circadianPhaseShiftMin`（min，+ 提前 / − 延迟）。
 *
 * 科学方向（notes: organs/human-organs/pineal/references/notes/）：
 * - `SRC-ZEITZER-2000` (zeitzer-2000.md, 摘要 Results)：夜间光照对血浆褪黑素的急性抑制呈
 *   logistic 剂量-反应，~100 lx 昏暗室内光约为 ~9000 lx 强光最大响应的一半；现行急性抑制与
 *   PRC 光敏 drive 复用同一 logistic（`photicHalfMaxLux`）。
 * - `SRC-KHALSA-2003` (khalsa-2003.md) 与 `SRC-ST-HILAIRE-2012` (st-hilaire-2012.md)：
 *   人体强光 PRC 为 Type 1，关键相位前延迟、之后提前、关键相位≈0；本脚本以 `prcCriticalHour`
 *   映射关键相位（design），PRC 幅度以 1 h ~8000 lux 峰谷 2.20 h 折算为 `prcGainMinPerHour`
 *   默认 67 min/h（design，非拟合）；`SRC-CHANG-2012` (chang-2012.md) 支持时长-反应亚线性
 *   （线性时间积分仅为工程近似）；`SRC-HEBERT-2002` (hebert-2002.md) 仅作光史敏感性方向，
 *   首版未建光史适应；`SRC-BOIVIN-1996` (boivin-1996.md) 支持低照度压缩非线性。
 * - `responseHalfTimeMin = 39.4 min`（`design`，`source: null`）：未加载
 *   `sleep` 时以纯时钟 SCN 余弦曲线为目标；加载 `sleep` 时结合清醒/入睡状态推导环境入眼照度
 *   （夜间清醒维持室内光 `120 lx` 部分抑制褪黑素，闭眼入睡撤除室内人工光照），并受
 *   `autonomic.sympatheticMm` 高交感轻微抑控；上一轮 `melatoninRelative` 存在时始终按 `39.4 min`
 *   半衰期一阶平滑趋近目标（首次无历史直接落到目标）。39.4 min 是工程占位，
 *   无已登记来源支撑（审计 2026-12-10 曾误挂 SRC-DIJK-1995，该研究不含褪黑素内容，已更正）。
 * - 显式照度输入：`climate.lightLux` 为有限且 ≥0 时作为眼位照度（睡中乘 `eyelidTransmittance`），
 *   完全替代太阳/室内光合成代理（不叠加），同步更新相位状态并控制急性抑制；缺省（null/缺失/非法）
 *   时完全走旧分支且不更新相位（旧存档 `circadianPhaseShiftMin` 视为 0，输出与旧实现逐位一致）。
 *   0 lx 是显式黑暗：无抑制、无 PRC drive；null 是“未提供”，与 0 可区分。
 *
 * design / 未建模（不是人体血浆 pg/mL 实测、光史拟合或独立验证）
 * - 曲线形状、照度代理、半衰期、PRC 正弦形状与线性时间积分、关键相位映射和累积限幅均为工程
 *   design 参数，具体见同目录 `melatonin.parameters.json`；未建光谱/波长/视网膜通路、天气→照度换算、
 *   光史敏感度适应、自由运行周期/时差/轮班、绝对浓度与个体 CBTmin 拟合。
 */
import { resolveCircadianHour } from '../../../lib/circadian.js';
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export const id = 'pineal';
export const actionTypes: string[] = [];

type PinealState = {
  melatoninRelative: number;
  circadianPhaseShiftMin: number;
};

type IO = {
  read(partId: 'pineal'): Readonly<Partial<PinealState>> | undefined;
  read(partId: 'sleep'): Readonly<{ sleeping?: unknown }> | undefined;
  read(partId: 'autonomic'): Readonly<{ sympatheticMm?: unknown }> | undefined;
  read(partId: 'climate'): Readonly<{ lightLux?: unknown }> | undefined;
  readonly dt?: number;
  readonly simulatedSeconds: number;
  readonly wallTimeMs?: number;
  write(next: PinealState): void;
};

const parameters = loadParameters(new URL('./melatonin.parameters.json', import.meta.url));
const baseRelative = requireParameter(parameters, 'pineal.melatoninBaseRelative');
const amplitudeRelative = requireParameter(parameters, 'pineal.melatoninAmplitudeRelative');
const peakHour = requireParameter(parameters, 'pineal.melatoninPeakHour');
const periodHours = requireParameter(parameters, 'pineal.melatoninPeriodHours');
const phaseShiftHours = requireParameter(parameters, 'pineal.phaseShiftHours');
const photicHalfMaxLux = requireParameter(parameters, 'pineal.photicHalfMaxLux');
const awakeNightRoomLux = requireParameter(parameters, 'pineal.awakeNightRoomLux');
const daylightPeakLux = requireParameter(parameters, 'pineal.daylightPeakLux');
const eyelidTransmittance = requireParameter(parameters, 'pineal.eyelidTransmittance');
const responseHalfTimeMin = requireParameter(parameters, 'pineal.responseHalfTimeMin');

function optionalFiniteParameter(
  value: unknown,
  fallback: number,
  parameterId: string,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(
      `Parameter ${parameterId} must be a finite number in [${min}, ${max}]; got ${String(value)}`,
    );
  }
  return value;
}

// 新参数按可选读取并兜底：旧 v3 冻结参数文件缺键时仍用默认值，不因 requireParameter 报 unset。
const prcCriticalHour = optionalFiniteParameter(
  parameters['pineal.prcCriticalHour'], 5, 'pineal.prcCriticalHour', 0, 24,
);
const prcGainMinPerHour = optionalFiniteParameter(
  parameters['pineal.prcGainMinPerHour'], 67, 'pineal.prcGainMinPerHour', 0, 720,
);
const prcMaxCumulativeShiftMin = optionalFiniteParameter(
  parameters['pineal.prcMaxCumulativeShiftMin'], 180, 'pineal.prcMaxCumulativeShiftMin', 0, 720,
);

const MIN_RELATIVE = 0;
const MAX_RELATIVE = 2;
const DAWN_HOUR = 6.5;
const DUSK_HOUR = 18.5;

export const initialState: PinealState = {
  melatoninRelative: 1,
  circadianPhaseShiftMin: 0,
};

export const fields = {
  melatoninRelative: { unit: '1', mode: 'absolute' },
  circadianPhaseShiftMin: { unit: 'min', mode: 'absolute' },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function wrapPeriodHour(hour: number): number {
  const wrapped = ((hour % periodHours) + periodHours) % periodHours;
  return wrapped === periodHours ? 0 : wrapped;
}

function biologicalHourFrom(baseHour: number, shiftMin: number): number {
  return shiftMin === 0 ? baseHour : wrapPeriodHour(baseHour + shiftMin / 60);
}

function solarAmbientLux(hour: number): number {
  const dayHour = ((hour % 24) + 24) % 24;
  if (dayHour <= DAWN_HOUR || dayHour >= DUSK_HOUR) return 0;
  const fraction = (dayHour - DAWN_HOUR) / (DUSK_HOUR - DAWN_HOUR);
  return daylightPeakLux * Math.sin(Math.PI * fraction);
}

export function heartbeat(io: IO): void {
  const baseHour = typeof io.wallTimeMs === 'number' && Number.isFinite(io.wallTimeMs)
    ? resolveCircadianHour(io.wallTimeMs, { periodHours, phaseShiftHours })
    : resolveCircadianHour((io.simulatedSeconds ?? 0) * 1000, {
      periodHours,
      phaseShiftHours,
      timezoneOffsetMin: 0,
    });

  const prev = io.read(id);
  const rawPrevShift = prev?.circadianPhaseShiftMin;
  const prevShift = clamp(
    typeof rawPrevShift === 'number' && Number.isFinite(rawPrevShift) ? rawPrevShift : 0,
    -prcMaxCumulativeShiftMin,
    prcMaxCumulativeShiftMin,
  );

  const rawLightLux = io.read('climate')?.lightLux;
  const explicitLux = typeof rawLightLux === 'number' && Number.isFinite(rawLightLux) && rawLightLux >= 0
    ? rawLightLux
    : null;
  const sleep = io.read('sleep');
  const sleeping = sleep?.sleeping === true;
  const dtMin = typeof io.dt === 'number' && Number.isFinite(io.dt) ? Math.max(0, io.dt / 60) : 0;

  const explicitRetinalLux = explicitLux === null
    ? null
    : explicitLux * (sleeping ? eyelidTransmittance : 1);
  const explicitPhoticDrive = explicitRetinalLux !== null
    && explicitRetinalLux > 0
    && photicHalfMaxLux > 0
    ? explicitRetinalLux / (explicitRetinalLux + photicHalfMaxLux)
    : 0;

  let nextShift = prevShift;
  if (explicitLux !== null) {
    const prevBiologicalHour = biologicalHourFrom(baseHour, prevShift);
    const prcWave = Math.sin((2 * Math.PI * (prevBiologicalHour - prcCriticalHour)) / periodHours);
    const deltaShiftMin = prcGainMinPerHour * explicitPhoticDrive * prcWave * (dtMin / 60);
    nextShift = clamp(
      prevShift + deltaShiftMin,
      -prcMaxCumulativeShiftMin,
      prcMaxCumulativeShiftMin,
    );
  }

  const biologicalHour = biologicalHourFrom(baseHour, nextShift);
  const circadianCurve = clamp(
    baseRelative
      + amplitudeRelative * Math.cos((2 * Math.PI * (biologicalHour - peakHour)) / periodHours),
    MIN_RELATIVE,
    MAX_RELATIVE,
  );

  let target = circadianCurve;
  if (sleep !== undefined) {
    let photicSuppression: number;
    if (explicitLux !== null) {
      photicSuppression = explicitPhoticDrive;
    } else {
      const solarLux = solarAmbientLux(baseHour);
      const retinalLux = sleeping
        ? solarLux * eyelidTransmittance
        : Math.max(solarLux, awakeNightRoomLux);
      photicSuppression = retinalLux > 0 && photicHalfMaxLux > 0
        ? retinalLux / (retinalLux + photicHalfMaxLux)
        : 0;
    }
    const rawSympathetic = io.read('autonomic')?.sympatheticMm;
    const sympatheticMm = typeof rawSympathetic === 'number' && Number.isFinite(rawSympathetic)
      ? clamp(rawSympathetic, 0, 100)
      : 0;
    const sympatheticFactor = 1 - 0.35 * (sympatheticMm / 100);

    const minFloor = Math.max(MIN_RELATIVE, baseRelative - amplitudeRelative);
    const nightDrive = Math.max(0, circadianCurve - minFloor);
    target = clamp(
      minFloor + nightDrive * (1 - photicSuppression) * sympatheticFactor,
      MIN_RELATIVE,
      MAX_RELATIVE,
    );
  }

  const prevValue = prev?.melatoninRelative;
  const melatoninRelative = typeof prevValue === 'number' && Number.isFinite(prevValue)
    ? (dtMin <= 0
      ? clamp(prevValue, MIN_RELATIVE, MAX_RELATIVE)
      : clamp(
        target + (prevValue - target) * 2 ** (-dtMin / responseHalfTimeMin),
        MIN_RELATIVE,
        MAX_RELATIVE,
      ))
    : target;

  io.write({ melatoninRelative, circadianPhaseShiftMin: nextShift });
}
