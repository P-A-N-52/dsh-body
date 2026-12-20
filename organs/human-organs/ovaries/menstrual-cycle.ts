/*
 * 卵巢周期脚本（ovaries）：女性身体的周期钟与血清 E2/P4/LH/FSH 参考轨迹。
 * 部位 `ovaries` 的唯一写者；无动作、无 transfer。
 *
 * 证据：
 * - SRC-BULL-2019 (`bull-2019.md`): 周期长度 29.3 d、卵泡期 16.9 d、黄体期 12.4 d (`prior`)；
 * - SRC-STRICKER-2006 (`stricker-2006.md`): 健康女性排卵周期按 LH 峰日（Day 0）对齐的
 *   day `-15..+14` 每日血清 LH (`IU/L`), FSH (`IU/L`), E2 (`pmol/L`), P4 (`nmol/L`) 中位数轨迹；
 * - SRC-PAGEWILSON-2007 & SRC-HOSKOVA-2022: `highProlactinDays` 累计高 PRL 暴露，满 7 d 前
 *   不改变周期；慢性高 PRL 与已建立哺乳通过 `cycleSuppression` 慢时间常数（半衰期 5 d）
 *   压低激素高峰并延缓周期推进。
 * - SRC-FILICORI-1986 & SRC-ADAMS-1994（`references/notes/`，摘要级方向）：黄体期 P4 减慢
 *   LH 脉冲频率/幅度；排卵前 LH 峰主要来自 E2 正反馈放大垂体对 GnRH 的敏感性而非加快
 *   GnRH 频率。可选 HPG 闭环 ODE 仅在 `ovaries.hpgClosedLoopGainScale` 显式设为 [0,1]
 *   时启用，默认 null/unset 走下方原有 Stricker 查表 legacy 轨迹；全部新增动力学参数为
 *   `design` / `source: null` 工程占位，不是人体拟合或 `validated`。
 */
import {
  getNsfwLactationSetting,
  getProfileLactating,
  loadParameters,
  requireParameter,
} from '../../../lib/parameters.js';

export const id = 'ovaries';
export const actionTypes: string[] = [];

type Phase = 'follicular' | 'ovulatory' | 'luteal';

type OvariesState = {
  cycleDay: number;
  cycleLengthDays: number;
  phase: Phase;
  estradiolPmolL: number;
  progesteroneNmolL: number;
  lhIuL: number;
  fshIuL: number;
  cycleSuppression: number;
  highProlactinDays: number;
  follicularActivityRelative: number | null;
  lutealActivityRelative: number | null;
  pituitarySensitivityRelative: number | null;
  lutealAgeDays: number | null;
};

type SavedOvariesState = Partial<OvariesState>;

type IO = {
  read(partId: 'ovaries'): Readonly<SavedOvariesState> | undefined;
  read(partId: 'pituitary'): Readonly<{ prolactinNgMl?: unknown }> | undefined;
  read(partId: 'mammaryGlands'): Readonly<{ lactating?: unknown; stimulationMin?: unknown }> | undefined;
  readonly dt: number;
  write(next: OvariesState): void;
};

const parameters = loadParameters(
  new URL('./menstrual-cycle.parameters.json', import.meta.url),
);
const cycleLengthDays = requireParameter(parameters, 'ovaries.cycleLengthDays');
const follicularLengthDays = requireParameter(parameters, 'ovaries.follicularLengthDays');
const lutealLengthDays = requireParameter(parameters, 'ovaries.lutealLengthDays');
const startCycleDay = requireParameter(parameters, 'ovaries.startCycleDay');
const hyperprolactinemiaThresholdNgMl = requireParameter(
  parameters,
  'ovaries.hyperprolactinemiaThresholdNgMl',
);
const suppressionOnsetDays = requireParameter(parameters, 'ovaries.suppressionOnsetDays');
const suppressionHalfTimeDays = requireParameter(parameters, 'ovaries.suppressionHalfTimeDays');

function optionalHpgParameter(
  parameterId: string,
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new Error(`Parameter ${parameterId} must be a finite number in [${min}, ${max}]`);
  }
  return raw;
}

function optionalHpgGate(parameterId: string, raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new Error(
      `Parameter ${parameterId} must be null or a finite number in [0, 1]; got ${String(raw)}`,
    );
  }
  return raw;
}

// 新参数按可选读取：旧 v3 冻结参数文件缺这些键时按门控关闭或脚本内 design 默认回退。
const hpgClosedLoopGainScale = optionalHpgGate(
  'ovaries.hpgClosedLoopGainScale',
  parameters['ovaries.hpgClosedLoopGainScale'],
);
const hpgGnrhMinimum = optionalHpgParameter(
  'ovaries.hpgGnrhMinimum',
  parameters['ovaries.hpgGnrhMinimum'],
  0.2,
  0.05,
  1,
);
const hpgP4GnrhSuppressionGain = optionalHpgParameter(
  'ovaries.hpgP4GnrhSuppressionGain',
  parameters['ovaries.hpgP4GnrhSuppressionGain'],
  0.7,
  0,
  1,
);
const hpgProlactinGnrhSuppressionGain = optionalHpgParameter(
  'ovaries.hpgProlactinGnrhSuppressionGain',
  parameters['ovaries.hpgProlactinGnrhSuppressionGain'],
  0.5,
  0,
  1,
);
const hpgFollicleGrowthHalfTimeDays = optionalHpgParameter(
  'ovaries.hpgFollicleGrowthHalfTimeDays',
  parameters['ovaries.hpgFollicleGrowthHalfTimeDays'],
  8,
  0.5,
  30,
);
const hpgFollicleRegressionHalfTimeDays = optionalHpgParameter(
  'ovaries.hpgFollicleRegressionHalfTimeDays',
  parameters['ovaries.hpgFollicleRegressionHalfTimeDays'],
  2,
  0.1,
  15,
);
const hpgFollicleFshGain = optionalHpgParameter(
  'ovaries.hpgFollicleFshGain',
  parameters['ovaries.hpgFollicleFshGain'],
  1,
  0,
  3,
);
const hpgE2PositiveThresholdPmolL = optionalHpgParameter(
  'ovaries.hpgE2PositiveThresholdPmolL',
  parameters['ovaries.hpgE2PositiveThresholdPmolL'],
  600,
  200,
  1200,
);
const hpgE2PositiveReferencePmolL = optionalHpgParameter(
  'ovaries.hpgE2PositiveReferencePmolL',
  parameters['ovaries.hpgE2PositiveReferencePmolL'],
  900,
  400,
  1500,
);
const hpgE2SensitivityGain = optionalHpgParameter(
  'ovaries.hpgE2SensitivityGain',
  parameters['ovaries.hpgE2SensitivityGain'],
  1,
  0,
  2,
);
const hpgSensitivityHalfTimeDays = optionalHpgParameter(
  'ovaries.hpgSensitivityHalfTimeDays',
  parameters['ovaries.hpgSensitivityHalfTimeDays'],
  0.5,
  0.05,
  10,
);
const hpgSurgeSensitivityThreshold = optionalHpgParameter(
  'ovaries.hpgSurgeSensitivityThreshold',
  parameters['ovaries.hpgSurgeSensitivityThreshold'],
  0.35,
  0.05,
  1,
);
const hpgLutealRiseHalfTimeDays = optionalHpgParameter(
  'ovaries.hpgLutealRiseHalfTimeDays',
  parameters['ovaries.hpgLutealRiseHalfTimeDays'],
  1,
  0.1,
  5,
);
const hpgLutealSupportDays = optionalHpgParameter(
  'ovaries.hpgLutealSupportDays',
  parameters['ovaries.hpgLutealSupportDays'],
  6,
  1,
  15,
);
const hpgLutealFallHalfTimeDays = optionalHpgParameter(
  'ovaries.hpgLutealFallHalfTimeDays',
  parameters['ovaries.hpgLutealFallHalfTimeDays'],
  2,
  0.5,
  15,
);
const hpgLutealEndThreshold = optionalHpgParameter(
  'ovaries.hpgLutealEndThreshold',
  parameters['ovaries.hpgLutealEndThreshold'],
  0.08,
  0.01,
  0.3,
);
const hpgE2LutealGain = optionalHpgParameter(
  'ovaries.hpgE2LutealGain',
  parameters['ovaries.hpgE2LutealGain'],
  0.5,
  0,
  1,
);
const hpgFshE2SuppressionGain = optionalHpgParameter(
  'ovaries.hpgFshE2SuppressionGain',
  parameters['ovaries.hpgFshE2SuppressionGain'],
  0.2,
  0,
  1,
);
if (!(hpgE2PositiveReferencePmolL > hpgE2PositiveThresholdPmolL)) {
  throw new Error(
    'Parameter ovaries.hpgE2PositiveReferencePmolL must be greater than ovaries.hpgE2PositiveThresholdPmolL',
  );
}

// SRC-STRICKER-2006: dayOffset = -15..+14 每日中位数；末尾 +15 连续衔接回 -15。
const STRICKER_POINTS = [
  { lh: 2.28, fsh: 4.59, e2: 139.46, p4: 1.27 }, // -15
  { lh: 3.39, fsh: 6.45, e2: 149.00, p4: 1.27 }, // -14
  { lh: 3.47, fsh: 6.34, e2: 137.63, p4: 0.95 }, // -13
  { lh: 3.59, fsh: 6.26, e2: 128.45, p4: 0.64 }, // -12
  { lh: 3.82, fsh: 6.61, e2: 130.29, p4: 0.64 }, // -11
  { lh: 3.82, fsh: 6.88, e2: 145.15, p4: 0.64 }, // -10
  { lh: 4.26, fsh: 6.65, e2: 154.14, p4: 0.64 }, // -9
  { lh: 4.96, fsh: 6.46, e2: 162.76, p4: 0.48 }, // -8
  { lh: 4.54, fsh: 6.63, e2: 196.16, p4: 0.64 }, // -7
  { lh: 4.47, fsh: 5.65, e2: 215.06, p4: 0.32 }, // -6
  { lh: 4.18, fsh: 5.45, e2: 262.22, p4: 0.48 }, // -5
  { lh: 4.58, fsh: 4.59, e2: 363.15, p4: 0.64 }, // -4
  { lh: 5.12, fsh: 4.35, e2: 485.72, p4: 0.32 }, // -3
  { lh: 7.02, fsh: 4.32, e2: 651.06, p4: 0.64 }, // -2
  { lh: 12.36, fsh: 5.15, e2: 939.34, p4: 0.95 }, // -1
  { lh: 41.19, fsh: 12.82, e2: 671.06, p4: 2.54 }, // 0
  { lh: 14.92, fsh: 8.01, e2: 312.87, p4: 4.93 }, // +1
  { lh: 7.75, fsh: 5.19, e2: 260.57, p4: 12.72 }, // +2
  { lh: 6.26, fsh: 4.73, e2: 322.96, p4: 20.51 }, // +3
  { lh: 6.46, fsh: 4.36, e2: 403.52, p4: 30.85 }, // +4
  { lh: 4.32, fsh: 3.88, e2: 450.68, p4: 34.03 }, // +5
  { lh: 4.50, fsh: 3.34, e2: 486.64, p4: 35.30 }, // +6
  { lh: 4.29, fsh: 3.31, e2: 551.78, p4: 42.45 }, // +7
  { lh: 3.89, fsh: 2.97, e2: 491.23, p4: 37.05 }, // +8
  { lh: 3.07, fsh: 2.73, e2: 503.52, p4: 32.44 }, // +9
  { lh: 1.75, fsh: 2.55, e2: 495.45, p4: 32.75 }, // +10
  { lh: 2.52, fsh: 2.54, e2: 340.41, p4: 14.47 }, // +11
  { lh: 3.42, fsh: 3.08, e2: 314.52, p4: 13.04 }, // +12
  { lh: 2.55, fsh: 3.73, e2: 170.10, p4: 5.25 }, // +13
  { lh: 3.23, fsh: 3.81, e2: 151.20, p4: 4.13 }, // +14
  { lh: 2.28, fsh: 4.59, e2: 139.46, p4: 1.27 }, // +15 wrap
] as const;

const SUPPRESSED_BASAL = {
  e2: 140,
  p4: 0.8,
  lh: 3.3,
  fsh: 5.5,
};

const E2_BASE = SUPPRESSED_BASAL.e2;
const P4_BASE = SUPPRESSED_BASAL.p4;
const LH_BASE = SUPPRESSED_BASAL.lh;
const FSH_BASE = SUPPRESSED_BASAL.fsh;
const E2_MAX = Math.max(...STRICKER_POINTS.map((point) => point.e2));
const P4_MAX = Math.max(...STRICKER_POINTS.map((point) => point.p4));
const LH_MAX = Math.max(...STRICKER_POINTS.map((point) => point.lh));
const FSH_MAX = Math.max(...STRICKER_POINTS.map((point) => point.fsh));
const HPG_MAX_SUBSTEP_DAYS = 1 / 1440;

const ovulatoryLengthDays = 1;
const dayAfterOvulation = follicularLengthDays + ovulatoryLengthDays;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function finiteStateNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nextFirstOrder(
  state: number,
  target: number,
  dtDays: number,
  halfTimeDays: number,
): number {
  return target + (state - target) * 2 ** (-dtDays / halfTimeDays);
}

function wrapCycleDay(cycleDay: number): number {
  const mod = cycleDay % cycleLengthDays;
  return mod < 0 ? mod + cycleLengthDays : mod;
}

function phaseAt(cycleDay: number): Phase {
  if (cycleDay < follicularLengthDays) return 'follicular';
  if (cycleDay < dayAfterOvulation) return 'ovulatory';
  return 'luteal';
}

function isPhase(value: unknown): value is Phase {
  return value === 'follicular' || value === 'ovulatory' || value === 'luteal';
}

function sampleStricker(cycleDay: number): { lh: number; fsh: number; e2: number; p4: number } {
  const d = wrapCycleDay(cycleDay);
  const offset = d <= follicularLengthDays
    ? -15 + 15 * (d / follicularLengthDays)
    : 15 * ((d - follicularLengthDays) / Math.max(1e-6, cycleLengthDays - follicularLengthDays));
  const indexFloat = clamp(offset + 15, 0, 30);
  const lo = Math.floor(indexFloat);
  const hi = Math.min(30, lo + 1);
  const frac = indexFloat - lo;
  const a = STRICKER_POINTS[lo];
  const b = STRICKER_POINTS[hi];
  return {
    lh: a.lh + (b.lh - a.lh) * frac,
    fsh: a.fsh + (b.fsh - a.fsh) * frac,
    e2: a.e2 + (b.e2 - a.e2) * frac,
    p4: a.p4 + (b.p4 - a.p4) * frac,
  };
}

function computeHormones(cycleDay: number, suppression: number) {
  const raw = sampleStricker(cycleDay);
  const s = clamp(suppression, 0, 0.95);
  return {
    estradiolPmolL: SUPPRESSED_BASAL.e2 + (raw.e2 - SUPPRESSED_BASAL.e2) * (1 - s),
    progesteroneNmolL: SUPPRESSED_BASAL.p4 + (raw.p4 - SUPPRESSED_BASAL.p4) * (1 - s),
    lhIuL: SUPPRESSED_BASAL.lh + (raw.lh - SUPPRESSED_BASAL.lh) * (1 - s),
    fshIuL: SUPPRESSED_BASAL.fsh + (raw.fsh - SUPPRESSED_BASAL.fsh) * (1 - s),
  };
}

function stepSuppressionSegment(
  start: number,
  target: number,
  segmentDays: number,
): { end: number; suppressionIntegral: number } {
  if (segmentDays <= 0) {
    return { end: start, suppressionIntegral: 0 };
  }
  if (suppressionHalfTimeDays <= 0) {
    return { end: target, suppressionIntegral: target * segmentDays };
  }
  const end = clamp(
    target + (start - target) * 2 ** (-segmentDays / suppressionHalfTimeDays),
    0,
    0.95,
  );
  // 解析积分 ∫[0, Δ] (target + (start - target) * 2^(-τ / T)) dτ，使大 dt 的 cycleDay 与细步长一致。
  const suppressionIntegral = target * segmentDays
    + (suppressionHalfTimeDays / Math.LN2) * (start - end);
  return { end, suppressionIntegral };
}

const presetLactating = getNsfwLactationSetting() !== false && getProfileLactating();
const initialCycleDay = wrapCycleDay(startCycleDay);
const initialSuppression = presetLactating ? 0.75 : 0;
const initialHormones = computeHormones(initialCycleDay, initialSuppression);

export const initialState: OvariesState = {
  cycleDay: initialCycleDay,
  cycleLengthDays,
  phase: phaseAt(initialCycleDay),
  estradiolPmolL: initialHormones.estradiolPmolL,
  progesteroneNmolL: initialHormones.progesteroneNmolL,
  lhIuL: initialHormones.lhIuL,
  fshIuL: initialHormones.fshIuL,
  cycleSuppression: initialSuppression,
  highProlactinDays: 0,
  follicularActivityRelative: null,
  lutealActivityRelative: null,
  pituitarySensitivityRelative: null,
  lutealAgeDays: null,
};

export const fields = {
  cycleDay: { unit: 'd', mode: 'absolute' },
  cycleLengthDays: { unit: 'd', mode: 'absolute' },
  phase: { unit: '-', mode: 'absolute' },
  estradiolPmolL: { unit: 'pmol/L', mode: 'absolute' },
  progesteroneNmolL: { unit: 'nmol/L', mode: 'absolute' },
  lhIuL: { unit: 'IU/L', mode: 'absolute' },
  fshIuL: { unit: 'IU/L', mode: 'absolute' },
  cycleSuppression: { unit: '1', mode: 'absolute' },
  highProlactinDays: { unit: 'd', mode: 'absolute' },
  follicularActivityRelative: { unit: '1', mode: 'absolute' },
  lutealActivityRelative: { unit: '1', mode: 'absolute' },
  pituitarySensitivityRelative: { unit: '1', mode: 'absolute' },
  lutealAgeDays: { unit: 'd', mode: 'absolute' },
};

export function heartbeat(io: IO): void {
  if (hpgClosedLoopGainScale === null) {
    const prev = io.read(id);
    const prevDay = clamp(finiteOr(prev?.cycleDay, initialState.cycleDay), 0, cycleLengthDays);
    const prevSuppression = clamp(
      finiteOr(prev?.cycleSuppression, initialState.cycleSuppression),
      0,
      0.95,
    );
    const prevHighProlactinDays = Math.max(0, finiteOr(prev?.highProlactinDays, 0));
    const dtDays = Math.max(0, finiteOr(io.dt, 0) / 60 / 1440);

    const prolactinNgMl = Math.max(0, finiteOr(io.read('pituitary')?.prolactinNgMl, 8));
    const mammary = io.read('mammaryGlands');
    const nsfwEnabled = getNsfwLactationSetting() !== false;
    const mammaryLactating = nsfwEnabled && mammary?.lactating === true;
    const stimulationMin = Math.max(0, finiteOr(mammary?.stimulationMin, 0));

    const highProlactin = prolactinNgMl >= hyperprolactinemiaThresholdNgMl;
    const highProlactinDays = dtDays <= 0
      ? prevHighProlactinDays
      : (highProlactin ? prevHighProlactinDays + dtDays : 0);
    const postOnsetDays = highProlactin
      ? Math.min(dtDays, Math.max(0, highProlactinDays - suppressionOnsetDays))
      : 0;
    const preOnsetDays = dtDays - postOnsetDays;
    const prlExcess = postOnsetDays > 0
      ? Math.max(0, (prolactinNgMl - hyperprolactinemiaThresholdNgMl) / 65)
      : 0;
    const lactationDrive = mammaryLactating ? (stimulationMin > 0 ? 0.85 : 0.65) : 0;
    const preOnsetTarget = clamp(lactationDrive, 0, 0.95);
    const postOnsetTarget = clamp(Math.max(prlExcess, lactationDrive), 0, 0.95);
    const preSegment = stepSuppressionSegment(prevSuppression, preOnsetTarget, preOnsetDays);
    const postSegment = stepSuppressionSegment(preSegment.end, postOnsetTarget, postOnsetDays);
    const cycleSuppression = postSegment.end;

    const effectiveCycleAdvanceDays = Math.max(
      0,
      dtDays - 0.85 * (preSegment.suppressionIntegral + postSegment.suppressionIntegral),
    );
    const cycleDay = wrapCycleDay(prevDay + effectiveCycleAdvanceDays);
    const hormones = computeHormones(cycleDay, cycleSuppression);

    io.write({
      cycleDay,
      cycleLengthDays,
      phase: phaseAt(cycleDay),
      estradiolPmolL: hormones.estradiolPmolL,
      progesteroneNmolL: hormones.progesteroneNmolL,
      lhIuL: hormones.lhIuL,
      fshIuL: hormones.fshIuL,
      cycleSuppression,
      highProlactinDays,
      follicularActivityRelative: null,
      lutealActivityRelative: null,
      pituitarySensitivityRelative: null,
      lutealAgeDays: null,
    });
    return;
  }

  stepHpgClosedLoop(io, hpgClosedLoopGainScale);
}

function stepHpgClosedLoop(io: IO, scale: number): void {
  const prev = io.read(id);
  const prevDay = Math.max(0, finiteOr(prev?.cycleDay, initialState.cycleDay));
  const prevSuppression = clamp(
    finiteOr(prev?.cycleSuppression, initialState.cycleSuppression),
    0,
    0.95,
  );
  const prevHighProlactinDays = Math.max(0, finiteOr(prev?.highProlactinDays, 0));
  const prevPhase = isPhase(prev?.phase)
    ? prev.phase
    : phaseAt(wrapCycleDay(prevDay));
  const prevE2 = finiteOr(prev?.estradiolPmolL, initialState.estradiolPmolL);
  const prevP4 = finiteOr(prev?.progesteroneNmolL, initialState.progesteroneNmolL);
  const prevLh = finiteOr(prev?.lhIuL, initialState.lhIuL);
  const prevFsh = finiteOr(prev?.fshIuL, initialState.fshIuL);
  const dtDays = Math.max(0, finiteOr(io.dt, 0) / 60 / 1440);

  const prolactinNgMl = Math.max(0, finiteOr(io.read('pituitary')?.prolactinNgMl, 8));
  const mammary = io.read('mammaryGlands');
  const nsfwEnabled = getNsfwLactationSetting() !== false;
  const mammaryLactating = nsfwEnabled && mammary?.lactating === true;
  const stimulationMin = Math.max(0, finiteOr(mammary?.stimulationMin, 0));
  const highProlactin = prolactinNgMl >= hyperprolactinemiaThresholdNgMl;
  const lactationDrive = mammaryLactating ? (stimulationMin > 0 ? 0.85 : 0.65) : 0;
  const preOnsetTarget = clamp(lactationDrive, 0, 0.95);

  // 首次启用或旧档缺新字段时，从已提交的旧字段水化一次。
  const rawF = finiteStateNumber(prev?.follicularActivityRelative);
  const rawL = finiteStateNumber(prev?.lutealActivityRelative);
  const rawS = finiteStateNumber(prev?.pituitarySensitivityRelative);
  const rawAge = prev?.lutealAgeDays;
  let F = rawF === null
    ? clamp((prevE2 - E2_BASE) / (E2_MAX - E2_BASE), 0, 1)
    : clamp(rawF, 0, 1);
  let L = rawL === null
    ? clamp((prevP4 - P4_BASE) / (P4_MAX - P4_BASE), 0, 1)
    : clamp(rawL, 0, 1);
  let S = rawS === null ? 0 : clamp(rawS, 0, 1);
  let A = typeof rawAge === 'number' && Number.isFinite(rawAge) && rawAge >= 0
    ? rawAge
    : (prevPhase === 'luteal'
      ? Math.max(0, prevDay - (follicularLengthDays + ovulatoryLengthDays))
      : 0);

  if (!(dtDays > 0)) {
    io.write({
      cycleDay: prevDay,
      cycleLengthDays,
      phase: prevPhase,
      estradiolPmolL: Math.max(0, prevE2),
      progesteroneNmolL: Math.max(0, prevP4),
      lhIuL: Math.max(0, prevLh),
      fshIuL: Math.max(0, prevFsh),
      cycleSuppression: prevSuppression,
      highProlactinDays: prevHighProlactinDays,
      follicularActivityRelative: F,
      lutealActivityRelative: L,
      pituitarySensitivityRelative: S,
      lutealAgeDays: A,
    });
    return;
  }

  let cycleDay = prevDay;
  let cycleSuppression = prevSuppression;
  let highProlactinDays = prevHighProlactinDays;
  let phase = prevPhase;
  let e2 = Math.max(0, prevE2);
  let p4 = Math.max(0, prevP4);
  let lh = Math.max(0, prevLh);
  let fsh = Math.max(0, prevFsh);

  const substeps = Math.max(1, Math.ceil(dtDays / HPG_MAX_SUBSTEP_DAYS));
  const substepDays = dtDays / substeps;

  for (let step = 0; step < substeps; step += 1) {
    const highProlactinDaysNext = highProlactin
      ? highProlactinDays + substepDays
      : 0;
    const postOnsetDays = highProlactin
      ? Math.min(substepDays, Math.max(0, highProlactinDaysNext - suppressionOnsetDays))
      : 0;
    const preOnsetDays = substepDays - postOnsetDays;
    const prlExcess = postOnsetDays > 0
      ? Math.max(0, (prolactinNgMl - hyperprolactinemiaThresholdNgMl) / 65)
      : 0;
    const postOnsetTarget = clamp(Math.max(prlExcess, lactationDrive), 0, 0.95);
    const preSegment = stepSuppressionSegment(cycleSuppression, preOnsetTarget, preOnsetDays);
    const postSegment = stepSuppressionSegment(preSegment.end, postOnsetTarget, postOnsetDays);
    const nextSuppression = clamp(postSegment.end, 0, 0.95);

    const x = clamp(
      (e2 - hpgE2PositiveThresholdPmolL)
        / (hpgE2PositiveReferencePmolL - hpgE2PositiveThresholdPmolL),
      0,
      1,
    );
    const p4Frac = clamp((p4 - P4_BASE) / (P4_MAX - P4_BASE), 0, 1);
    const G = clamp(
      1 - scale * (
        hpgP4GnrhSuppressionGain * p4Frac
        + hpgProlactinGnrhSuppressionGain * nextSuppression
      ),
      hpgGnrhMinimum,
      1,
    );
    const S_target = clamp(scale * hpgE2SensitivityGain * x * x, 0, 1);
    const ovulates = phase === 'follicular'
      && S >= hpgSurgeSensitivityThreshold
      && e2 >= hpgE2PositiveThresholdPmolL;
    const F_target = phase === 'follicular' && !ovulates
      ? clamp((fsh / FSH_BASE) * hpgFollicleFshGain, 0, 1)
      : 0;
    const L_target = (ovulates || phase === 'ovulatory'
      || (phase === 'luteal' && A < hpgLutealSupportDays)) ? 1 : 0;
    const S_nextRaw = clamp(
      nextFirstOrder(S, S_target, substepDays, hpgSensitivityHalfTimeDays),
      0,
      1,
    );
    const F_nextRaw = clamp(
      nextFirstOrder(
        F,
        F_target,
        substepDays,
        F_target >= F ? hpgFollicleGrowthHalfTimeDays : hpgFollicleRegressionHalfTimeDays,
      ),
      0,
      1,
    );
    const L_nextRaw = clamp(
      nextFirstOrder(
        L,
        L_target,
        substepDays,
        L_target >= L ? hpgLutealRiseHalfTimeDays : hpgLutealFallHalfTimeDays,
      ),
      0,
      1,
    );
    const menses = phase === 'luteal'
      && A >= hpgLutealSupportDays
      && L_nextRaw <= hpgLutealEndThreshold;
    const A_next = menses || (phase === 'follicular' && !ovulates) || ovulates
      ? 0
      : A + substepDays;
    let phaseNext: Phase;
    if (menses) phaseNext = 'follicular';
    else if (ovulates) phaseNext = 'ovulatory';
    else if (phase === 'follicular') phaseNext = 'follicular';
    else if (phase === 'ovulatory') {
      phaseNext = A_next >= ovulatoryLengthDays ? 'luteal' : 'ovulatory';
    } else phaseNext = 'luteal';

    const cycleDayNext = menses ? 0 : cycleDay + substepDays;
    const FNext = menses ? 0 : F_nextRaw;
    const LNext = menses ? 0 : L_nextRaw;
    const SNext = menses ? 0 : S_nextRaw;
    const ANext = menses ? 0 : A_next;

    const e2Frac = clamp(FNext + hpgE2LutealGain * LNext, 0, 1);
    const rawE2 = E2_BASE + (E2_MAX - E2_BASE) * e2Frac;
    const rawP4 = P4_BASE + (P4_MAX - P4_BASE) * clamp(LNext, 0, 1);
    const rawLH = clamp((LH_BASE + (LH_MAX - LH_BASE) * SNext) * G, 0, LH_MAX);
    const rawFSH = clamp(
      FSH_BASE * G * (1 + hpgFshE2SuppressionGain * (1 - e2Frac))
        + (FSH_MAX - FSH_BASE) * SNext * G,
      0,
      FSH_MAX,
    );
    const sMix = clamp(nextSuppression, 0, 0.95);
    e2 = SUPPRESSED_BASAL.e2 + (rawE2 - SUPPRESSED_BASAL.e2) * (1 - sMix);
    p4 = SUPPRESSED_BASAL.p4 + (rawP4 - SUPPRESSED_BASAL.p4) * (1 - sMix);
    lh = SUPPRESSED_BASAL.lh + (rawLH - SUPPRESSED_BASAL.lh) * (1 - sMix);
    fsh = SUPPRESSED_BASAL.fsh + (rawFSH - SUPPRESSED_BASAL.fsh) * (1 - sMix);

    F = FNext;
    L = LNext;
    S = SNext;
    A = ANext;
    phase = phaseNext;
    cycleDay = cycleDayNext;
    cycleSuppression = nextSuppression;
    highProlactinDays = highProlactinDaysNext;
  }

  io.write({
    cycleDay,
    cycleLengthDays,
    phase,
    estradiolPmolL: e2,
    progesteroneNmolL: p4,
    lhIuL: lh,
    fshIuL: fsh,
    cycleSuppression,
    highProlactinDays,
    follicularActivityRelative: F,
    lutealActivityRelative: L,
    pituitarySensitivityRelative: S,
    lutealAgeDays: A,
  });
}
