/*
 * 骨骼肌活动 P0 脚本：部位 `physicalActivity`，字段 `remainingExerciseMin`（单位 `min`）与
 * `intensity`（单位 `1`，模型内相对强度，不是 MET）。无新动作时按 `io.dt` 递减剩余时间，
 * 归零时强度归 0；同一轮只取最后一条合法 `exercise` 或 `sex`（性活动按体力活动计入），用其
 * `durationMin`/`intensity` 替换剩余活动，不累加时长；两类动作共用同一校验与字段。非法动作
 * 不改变活动状态；其他类型动作无影响。本脚本不自动运动、不发通知、不写其他部位；
 * `skin/sweat.ts` 后续读取本部位的轮初快照。
 *
 * design（不是人体测量、拟合或独立验证）
 * - “按 dt 递减、归零清强度、最后一条有效动作替换”是动作策略（design/policy），
 *   不是运动生理规律；同轮多条动作的取舍不影响幂等语义，只决定本轮终值。
 * - `sex` 计入体力活动是 design：不区分动作类型、姿势、伴侣或性别差异，也不代表已测能量
 *   消耗；`intensity` 仍是模型内相对强度，不是 MET、心率、耗氧量或能量消耗。
 * - `sex` 支持可选 `exertion`（`[0, 1]`）以区分局部/温和性刺激（如单人躺卧自慰可设 `0–0.08`）
 *   与伴侣全身性体力负荷（`SRC-BOHLEN-1984`, `SRC-FRAPPIER-2013`）；缺省 `exertion` 时沿用
 *   `intensity` 保持结构化调用向后兼容。高潮达成且未指定 `continueStimulation: true`（或后续无
 *   新 `sex`/`exercise`）时同步收尾配对的性活动体力计时，防止高潮后仍虚挂发力状态。
 * - 不建模运动类型、姿势、肌糖原、疲劳、心肺反应、核心/皮肤温度、体温调节或个体差异。
 * - 旧存档缺字段按 0，不反推过去活动；剩余时间与强度随存档保留，重启可续用。
 */
import { evaluateSexualRelease } from '../../../lib/sexual-release.js';

export const id = 'physicalActivity';
export const actionTypes = ['exercise', 'sex', 'stop_exercise'];

type ActivityState = {
  remainingExerciseMin: number;
  intensity: number;
};

type SavedActivityState = {
  readonly remainingExerciseMin?: unknown;
  readonly intensity?: unknown;
};

type Action = {
  readonly type?: unknown;
  readonly intensity?: unknown;
  readonly exertion?: unknown;
  readonly durationMin?: unknown;
  readonly continueStimulation?: unknown;
};

type IO = {
  read(id: 'physicalActivity'): Readonly<SavedActivityState> | undefined;
  read(id: 'sexualResponse'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'ovaries'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'testes'): Readonly<Record<string, unknown>> | undefined;
  read(id: 'pituitary'): Readonly<{ prolactinNgMl?: unknown }> | undefined;
  readonly actions: readonly Action[];
  readonly dt: number;
  readonly simulatedSeconds?: number;
  write(next: ActivityState): void;
};

export const initialState: ActivityState = {
  remainingExerciseMin: 0,
  intensity: 0,
};

export const fields = {
  remainingExerciseMin: { unit: 'min', mode: 'absolute' },
  intensity: { unit: '1', mode: 'absolute' },
};

// 读取契约（试点）：装配期校验其他部位的字段与单位。这些部位都是可选的（NSFW 包可未安装），
// 缺席时按无性活动上下文处理；已加载但字段缺失或单位不符拒绝装配。运行期对已存在的数值字段
// 显式校验，避免共享判据把它们当作缺失值静默回退。`ovaries` / `testes` 只作部位存在性探测
// （区分女性/男性路径），不是字段读取，因此不为它们伪造字段声明。
export const reads = {
  fields: [
    { source: 'sexualResponse.remainingSexMin', unit: 'min', optionalPart: true, fallback: null },
    { source: 'sexualResponse.arousalMm', unit: 'mm', optionalPart: true, fallback: null },
    { source: 'sexualResponse.lastOrgasmAtSimMin', unit: 'min', optionalPart: true, fallback: null },
    { source: 'pituitary.prolactinNgMl', unit: 'ng/mL', optionalPart: true, fallback: null },
  ],
  config: ['nsfwSexual'],
};

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionalPart(
  value: Readonly<Record<string, unknown>> | undefined | null,
  name: string,
): Readonly<Record<string, unknown>> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`physicalActivity: ${name} must be an object`);
  }
  return value;
}

function checkPresentFinite(
  part: Readonly<Record<string, unknown>> | undefined,
  field: string,
  name: string,
  { allowNull = false, nonNegative = false } = {},
): void {
  if (part === undefined) return;
  const value = part[field];
  if (value === undefined) return;
  if (allowNull && value === null) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || (nonNegative && value < 0)) {
    throw new Error(
      `physicalActivity: ${name} must be a finite${nonNegative ? ' non-negative' : ''} number${allowNull ? ' or null' : ''}`,
    );
  }
}

function readSexualContext(io: IO): {
  sexualResponse: Readonly<Record<string, unknown>> | undefined;
  pituitary: Readonly<Record<string, unknown>> | undefined;
  ovaries: Readonly<Record<string, unknown>> | undefined;
  testes: Readonly<Record<string, unknown>> | undefined;
} {
  const sexualResponse = optionalPart(io.read('sexualResponse'), 'sexualResponse');
  const pituitary = optionalPart(io.read('pituitary'), 'pituitary');
  const ovaries = optionalPart(io.read('ovaries'), 'ovaries');
  const testes = optionalPart(io.read('testes'), 'testes');
  checkPresentFinite(sexualResponse, 'remainingSexMin', 'sexualResponse.remainingSexMin', {
    nonNegative: true,
  });
  checkPresentFinite(sexualResponse, 'arousalMm', 'sexualResponse.arousalMm', { nonNegative: true });
  checkPresentFinite(sexualResponse, 'lastOrgasmAtSimMin', 'sexualResponse.lastOrgasmAtSimMin', {
    allowNull: true,
    nonNegative: true,
  });
  checkPresentFinite(pituitary, 'prolactinNgMl', 'pituitary.prolactinNgMl', { nonNegative: true });
  return { sexualResponse, pituitary, ovaries, testes };
}

function activityReplacement(
  action: Action,
): { state: ActivityState; isSex: boolean } | undefined {
  if (action.type !== 'exercise' && action.type !== 'sex') return undefined;

  const { intensity, exertion, durationMin } = action;
  if (typeof intensity !== 'number'
    || !Number.isFinite(intensity)
    || intensity <= 0
    || intensity > 1) {
    return undefined;
  }
  if (typeof durationMin !== 'number' || !Number.isFinite(durationMin) || durationMin <= 0) {
    return undefined;
  }

  if (action.type === 'sex' && exertion !== undefined) {
    if (typeof exertion !== 'number' || !Number.isFinite(exertion) || exertion < 0 || exertion > 1) {
      return undefined;
    }
    return exertion === 0
      ? { state: { remainingExerciseMin: 0, intensity: 0 }, isSex: false }
      : { state: { remainingExerciseMin: durationMin, intensity: exertion }, isSex: true };
  }

  return {
    state: { remainingExerciseMin: durationMin, intensity },
    isSex: action.type === 'sex',
  };
}

export function heartbeat(io: IO): void {
  const prev = io.read(id) ?? initialState;
  const { sexualResponse: prevSexual, ovaries, testes, pituitary } = readSexualContext(io);
  const dtMin = Math.max(0, finiteOr(io.dt, 0) / 60);
  const remainingExerciseMin = Math.max(0, finiteOr(prev.remainingExerciseMin, 0) - dtMin);

  let next: ActivityState = {
    remainingExerciseMin,
    intensity: remainingExerciseMin > 0 ? finiteOr(prev.intensity, 0) : 0,
  };
  let hasSexContext = finiteOr(prevSexual?.remainingSexMin, 0) > 0;

  const releaseInfo = evaluateSexualRelease({
    prevSexual,
    ovaries,
    testes,
    pituitary,
    actions: io.actions,
    simulatedSeconds: finiteOr(io.simulatedSeconds, 0),
  });

  for (const action of io.actions) {
    if (action.type === 'stop_exercise' || action.type === 'sleep') {
      next = { remainingExerciseMin: 0, intensity: 0 };
      hasSexContext = false;
      continue;
    }
    if (action.type === 'orgasm') {
      if (releaseInfo.released && action.continueStimulation !== true && hasSexContext) {
        next = { remainingExerciseMin: 0, intensity: 0 };
        hasSexContext = false;
      }
      continue;
    }
    const replacement = activityReplacement(action);
    if (replacement !== undefined) {
      next = replacement.state;
      hasSexContext = replacement.isSex;
    }
  }

  io.write(next);
}
