/*
 * 骨骼肌训练条件脚本（M54）：部位 `muscleCondition`，字段 `trainingLoad`（`1`）、
 * `recoveryDebt`（`1`）、`strengthIndex`（`1`）、`enduranceIndex`（`1`）与
 * `disuseMin`（`min`，初值 `null`）。本脚本只写自身，不调用 transfer，不改写
 * `physicalActivity`、`interoception`、`body_state`/`feelings`、通知或任何其他部位。
 *
 * 模型定位（design）：本部位是小时—天级的慢训练状态，与 `interoception.muscleFatigueMm`
 * （分钟级急性体感，默认 30 min 半时）分开，不写体感、不发通知；`energyBalance`（M58）可选读取
 * 本部位的 `trainingLoad`（0–1 归一）作为脂肪氧化子账的训练负荷增益输入；`interoception`
 * （M90）可选读取轮初 `enduranceIndex` 与 `recoveryDebt`，仅在显式非 null 的
 * `interoception.muscleFatigue.enduranceRelief` / `recoveryDebtProlongation` 覆盖下改变
 * 急性肌肉疲劳的加荷缩放与恢复半时（默认参数 null 时逐位保持旧公式）。`strengthIndex` /
 * `enduranceIndex` 是相对基线 1 的模型指数，不是牛顿、VO2max、MET 或任何实测能力；
 * `trainingLoad` / `recoveryDebt` 是无量纲模型状态；`disuseMin` 是未收到结构化训练刺激的
 * 模型计时，不直接导致肌量/力量下降，也不把“没有 exercise 动作”当成卧床失用。本部位
 * 不建 DOMS、离心/新颖刺激、激素/性腺交互、蛋白合成、卧床失用、过训练阈值、慢质量耦合或
 * 肌量（`profile.skeletalMuscleMassKg` 未新增），也不把训练不足表示为低于基线的失训指数。
 *
 * 证据方向（均未登记为参数来源，参数默认全部 null/unset）：有氧与抗阻是运动适应连续谱的
 * 两端（Egan & Zierath 2013 方向）；早期力量变化与肌量/肥大并非同一过程（Gabriel 2006
 * 方向）；训练剂量与适应方向见 M54 调研；恢复不足限制适应仅方向参考 Meeusen 2013 /
 * Kreher 2012 候选。慢恢复/延迟酸痛只支持“跨小时—天”方向，本脚本不建 DOMS、离心/新颖
 * 刺激、睡眠恢复修正、过训练临床阈值或肌量/力量耦合。全部 9 项参数文件条目为
 * `unset` + `value: null` + `source: null`，只有显式参数覆盖（测试或个体配置）才启用
 * 对应动力学组或恢复债适应惩罚；无证据数值不得写成默认值或 `validated`。
 *
 * 读取（轮初快照）：
 *   上游 `physicalActivity` 缺席按无活动处理；已加载但 `remainingExerciseMin` 缺失/
 *   非有限/为负或 `intensity` 缺失/非有限/越出 `[0, 1]` 时抛错使本轮失败且不写状态。
 *   `activityKind` 合法值为 `aerobic` / `resistance` / `mixed` / `unspecified` / `sex`；
 *   缺失（旧档无该字段）、`null`、非字符串或未知持久化值一律按 `null` 处理（与
 *   `activity.ts` 的旧档归一一致，不反推历史，也不让持久化未知值反复触发整批失败）。
 *   `remainingExerciseMin` 必须为有限非负数，`intensity` 必须为有限数且在 `[0, 1]`。
 *
 * 动力学（全部为 design，`dtMin = max(0, io.dt / 60)`）：
 *   activeMin = min(dtMin, remainingExerciseMin)
 *   stimulus = activeMin × intensity
 *   structured = activityKind ∈ {aerobic, resistance, mixed, unspecified} 且 stimulus > 0
 *   strengthMode = structured 且 activityKind ∈ {resistance, mixed}
 *   enduranceMode = structured 且 activityKind ∈ {aerobic, mixed}
 *   （`activityKind = sex`、无活动、旧档 null/缺失均不计结构化刺激；`unspecified` 只进入
 *   通用训练负荷/恢复债，不分配力量或耐力适应。）
 *
 *   trainingLoad 组就绪（halfTime 与 gain 都非 null）：
 *     trainingLoadNext = clamp(prev × 2^(−dtMin / halfTime)
 *                              + gain × (structured ? stimulus : 0), 0, 1)
 *   recoveryDebt 组就绪：
 *     recoveryDebtNext = clamp(prev × 2^(−dtMin / halfTime)
 *                              + gain × (structured ? stimulus : 0), 0, 1)
 *   strengthIndex 组就绪：
 *     effectiveLoad = recoveryDebtAdaptationPenalty === null
 *       ? trainingLoadNext
 *       : trainingLoadNext × (1 − recoveryDebtAdaptationPenalty × clamp(recoveryDebtNext, 0, 1))
 *     strengthTarget = strengthMode ? 1 + strengthGainPerLoad × effectiveLoad : 1
 *     strengthIndexNext = max(0, prev + (strengthTarget − prev)
 *                                × (1 − 2^(−dtMin / strengthAdaptHalfTimeMin)))
 *   enduranceIndex 组就绪同理：仅 enduranceMode 时目标为
 *     1 + enduranceGainPerLoad × effectiveLoad，其余轮次向基线 1 回退。
 *   （`recoveryDebtAdaptationPenalty` 默认 null/unset：null 时 effectiveLoad 逐位等于
 *   trainingLoadNext，旧公式与轨迹不变；非 null 时按本轮 recoveryDebt 折减有效负荷，
 *   表达恢复不足限制长期适应。它只改目标输入，不改 trainingLoad/recoveryDebt/disuseMin
 *   自身动态或衰减。）
 *   disuseMin（任一组就绪时跟踪）：structured → 0；否则 prev 非 null → prev + dtMin；
 *     prev 为 null（从未收到结构化刺激）保持 null。
 * 组不完整（成对参数只设一项）时该组保持轮初值不变；全部参数未配置时五个字段逐项写回
 * 原状态（新档为 0/0/1/1/null），不改变任何既有部位轨迹。训练负荷与恢复债钳到 `[0, 1]`
 * 是模型归一界（配合 `energyBalance` 的 0–1 读取契约），不是过训练诊断阈值；力量/耐力指数
 * 只钳下界 0。所有输出为有限数字或显式 null，无 NaN/Infinity/undefined。
 *
 * 旧档与重启：本部位不在 `resetOnStart`；旧档缺 `muscleCondition` 时由 Gateway 用
 * `initialState` 补齐，不反推历史训练；已提交的慢状态跨重启/暂停保留，停用参数组或旧档
 * 缺失字段按轮初状态续接，不把无活动动作计为训练。冻结与暂停态不加载本脚本。
 */
import { loadParameters } from '../../../lib/parameters.js';

export const id = 'muscleCondition';
export const actionTypes = [];

type MuscleConditionState = {
  trainingLoad: number;
  recoveryDebt: number;
  strengthIndex: number;
  enduranceIndex: number;
  disuseMin: number | null;
};

type SavedMuscleConditionState = {
  readonly trainingLoad?: unknown;
  readonly recoveryDebt?: unknown;
  readonly strengthIndex?: unknown;
  readonly enduranceIndex?: unknown;
  readonly disuseMin?: unknown;
};

type ActivityReading = {
  readonly remainingExerciseMin?: unknown;
  readonly intensity?: unknown;
  readonly activityKind?: unknown;
};

type IO = {
  read(id: 'muscleCondition'): Readonly<SavedMuscleConditionState> | undefined;
  read(id: 'physicalActivity'): Readonly<ActivityReading> | undefined;
  readonly dt: number;
  write(next: MuscleConditionState): void;
};

const EXERCISE_ACTIVITY_KINDS = new Set(['aerobic', 'resistance', 'mixed', 'unspecified']);
const ALL_ACTIVITY_KINDS = new Set([...EXERCISE_ACTIVITY_KINDS, 'sex']);

const parameters = loadParameters(new URL('./condition.parameters.json', import.meta.url));

function optionalParameter(
  parameterId: string,
  value: unknown,
  { min = 0, exclusiveMin = false, max = Number.POSITIVE_INFINITY } = {},
): number | null {
  if (value === null) return null;
  if (
    typeof value !== 'number'
    || !Number.isFinite(value)
    || value < min
    || (exclusiveMin && value <= min)
    || value > max
  ) {
    throw new Error(
      `Parameter ${parameterId} must be null or a finite number in ${exclusiveMin ? '(' : '['}${min}, ${max}]`,
    );
  }
  return value;
}

const trainingLoadHalfTimeMin = optionalParameter(
  'muscleCondition.trainingLoadHalfTimeMin',
  parameters['muscleCondition.trainingLoadHalfTimeMin'],
  { min: 0, exclusiveMin: true },
);
const trainingLoadGainPerStimulus = optionalParameter(
  'muscleCondition.trainingLoadGainPerStimulus',
  parameters['muscleCondition.trainingLoadGainPerStimulus'],
  { min: 0 },
);
const recoveryDebtHalfTimeMin = optionalParameter(
  'muscleCondition.recoveryDebtHalfTimeMin',
  parameters['muscleCondition.recoveryDebtHalfTimeMin'],
  { min: 0, exclusiveMin: true },
);
const recoveryDebtGainPerStimulus = optionalParameter(
  'muscleCondition.recoveryDebtGainPerStimulus',
  parameters['muscleCondition.recoveryDebtGainPerStimulus'],
  { min: 0 },
);
const strengthAdaptHalfTimeMin = optionalParameter(
  'muscleCondition.strengthAdaptHalfTimeMin',
  parameters['muscleCondition.strengthAdaptHalfTimeMin'],
  { min: 0, exclusiveMin: true },
);
const strengthGainPerLoad = optionalParameter(
  'muscleCondition.strengthGainPerLoad',
  parameters['muscleCondition.strengthGainPerLoad'],
  { min: 0 },
);
const enduranceAdaptHalfTimeMin = optionalParameter(
  'muscleCondition.enduranceAdaptHalfTimeMin',
  parameters['muscleCondition.enduranceAdaptHalfTimeMin'],
  { min: 0, exclusiveMin: true },
);
const enduranceGainPerLoad = optionalParameter(
  'muscleCondition.enduranceGainPerLoad',
  parameters['muscleCondition.enduranceGainPerLoad'],
  { min: 0 },
);
const recoveryDebtAdaptationPenalty = optionalParameter(
  'muscleCondition.recoveryDebtAdaptationPenalty',
  parameters['muscleCondition.recoveryDebtAdaptationPenalty'],
  { min: 0, max: 1 },
);

const trainingLoadGroupReady = trainingLoadHalfTimeMin !== null && trainingLoadGainPerStimulus !== null;
const recoveryDebtGroupReady = recoveryDebtHalfTimeMin !== null && recoveryDebtGainPerStimulus !== null;
const strengthGroupReady = strengthAdaptHalfTimeMin !== null && strengthGainPerLoad !== null;
const enduranceGroupReady = enduranceAdaptHalfTimeMin !== null && enduranceGainPerLoad !== null;
const anyGroupReady = trainingLoadGroupReady
  || recoveryDebtGroupReady
  || strengthGroupReady
  || enduranceGroupReady;

export const initialState: MuscleConditionState = {
  trainingLoad: 0,
  recoveryDebt: 0,
  strengthIndex: 1,
  enduranceIndex: 1,
  disuseMin: null,
};

export const fields = {
  trainingLoad: { unit: '1', mode: 'absolute' },
  recoveryDebt: { unit: '1', mode: 'absolute' },
  strengthIndex: { unit: '1', mode: 'absolute' },
  enduranceIndex: { unit: '1', mode: 'absolute' },
  disuseMin: { unit: 'min', mode: 'absolute' },
};

export const reads = {
  fields: [
    { source: 'physicalActivity.remainingExerciseMin', unit: 'min', optionalPart: true, fallback: 0 },
    { source: 'physicalActivity.intensity', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'physicalActivity.activityKind', unit: '-', optionalPart: true, fallback: null },
  ],
};

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function previousBounded(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return clamp(value, 0, 1);
}

function previousIndex(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function previousDisuseMin(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function structuredStimulus(
  activity: Readonly<ActivityReading> | undefined,
  dtMin: number,
): {
  stimulus: number;
  structured: boolean;
  strengthMode: boolean;
  enduranceMode: boolean;
} {
  if (activity === undefined) {
    return { stimulus: 0, structured: false, strengthMode: false, enduranceMode: false };
  }
  if (typeof activity !== 'object' || activity === null || Array.isArray(activity)) {
    throw new Error('muscleCondition: physicalActivity must be an object');
  }
  const remainingExerciseMin = activity.remainingExerciseMin;
  const intensity = activity.intensity;
  if (
    typeof remainingExerciseMin !== 'number'
    || !Number.isFinite(remainingExerciseMin)
    || remainingExerciseMin < 0
  ) {
    throw new Error(
      'muscleCondition: physicalActivity.remainingExerciseMin must be a finite non-negative number',
    );
  }
  if (
    typeof intensity !== 'number'
    || !Number.isFinite(intensity)
    || intensity < 0
    || intensity > 1
  ) {
    throw new Error('muscleCondition: physicalActivity.intensity must be a finite number in [0, 1]');
  }
  const rawKind = activity.activityKind;
  const activityKind = typeof rawKind === 'string' && ALL_ACTIVITY_KINDS.has(rawKind)
    ? rawKind
    : null;
  const activeMin = Math.min(dtMin, remainingExerciseMin);
  const stimulus = activeMin * intensity;
  const structured = activityKind !== null
    && EXERCISE_ACTIVITY_KINDS.has(activityKind)
    && stimulus > 0;
  return {
    stimulus: structured ? stimulus : 0,
    structured,
    strengthMode: structured && (activityKind === 'resistance' || activityKind === 'mixed'),
    enduranceMode: structured && (activityKind === 'aerobic' || activityKind === 'mixed'),
  };
}

function decayFactor(dtMin: number, halfTimeMin: number): number {
  return 2 ** (-dtMin / halfTimeMin);
}

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const dtMin = Math.max(0, finiteOr(io.dt, 0) / 60);
  const activity = io.read('physicalActivity');
  const {
    stimulus,
    structured,
    strengthMode,
    enduranceMode,
  } = structuredStimulus(activity, dtMin);

  const prevTrainingLoad = previousBounded(prev?.trainingLoad, initialState.trainingLoad);
  const prevRecoveryDebt = previousBounded(prev?.recoveryDebt, initialState.recoveryDebt);
  const prevStrengthIndex = previousIndex(prev?.strengthIndex, initialState.strengthIndex);
  const prevEnduranceIndex = previousIndex(prev?.enduranceIndex, initialState.enduranceIndex);
  const prevDisuseMin = previousDisuseMin(prev?.disuseMin);

  let trainingLoad = prevTrainingLoad;
  if (trainingLoadGroupReady) {
    trainingLoad = clamp(
      prevTrainingLoad * decayFactor(dtMin, trainingLoadHalfTimeMin)
        + trainingLoadGainPerStimulus * stimulus,
      0,
      1,
    );
  }

  let recoveryDebt = prevRecoveryDebt;
  if (recoveryDebtGroupReady) {
    recoveryDebt = clamp(
      prevRecoveryDebt * decayFactor(dtMin, recoveryDebtHalfTimeMin)
        + recoveryDebtGainPerStimulus * stimulus,
      0,
      1,
    );
  }

  const adaptationLoad = recoveryDebtAdaptationPenalty === null
    ? trainingLoad
    : trainingLoad * (1 - recoveryDebtAdaptationPenalty * clamp(recoveryDebt, 0, 1));

  let strengthIndex = prevStrengthIndex;
  if (strengthGroupReady) {
    const target = strengthMode ? 1 + strengthGainPerLoad * adaptationLoad : 1;
    const adaptation = 1 - decayFactor(dtMin, strengthAdaptHalfTimeMin);
    strengthIndex = Math.max(0, prevStrengthIndex + (target - prevStrengthIndex) * adaptation);
  }

  let enduranceIndex = prevEnduranceIndex;
  if (enduranceGroupReady) {
    const target = enduranceMode ? 1 + enduranceGainPerLoad * adaptationLoad : 1;
    const adaptation = 1 - decayFactor(dtMin, enduranceAdaptHalfTimeMin);
    enduranceIndex = Math.max(0, prevEnduranceIndex + (target - prevEnduranceIndex) * adaptation);
  }

  let disuseMin = prevDisuseMin;
  if (anyGroupReady) {
    if (structured) {
      disuseMin = 0;
    } else if (disuseMin !== null) {
      disuseMin += dtMin;
    }
  }

  io.write({
    trainingLoad,
    recoveryDebt,
    strengthIndex,
    enduranceIndex,
    disuseMin,
  });
}
