/*
 * `physicalActivity` 轮初读取的共享校验（部位写者见 `organs/human-organs/skeletal-muscle/activity.ts`）。
 * 审计证据见 `docs/superpowers/specs/2026-12-21-readactivity-validation-audit.md`（第四期）与
 * `docs/superpowers/specs/2026-12-28-soft-read-matrix-audit.md`（`dsh-cn5` 簇 U8a / U8b）。
 *
 * 两套校验对应审计确认的两派稳定契约（均只允许无行为分支的 `prefix` 参数，不混并守卫流派）：
 * 1. `readActivity(part, prefix = '')`（簇 U8a，流派 D1 两段式）：
 *    - 消费者：`skin/sweat.ts`（无前缀）、`skeletal-muscle/regions/region-core.ts`（无前缀）、
 *      `heart/heart.ts`（`prefix = 'heart'`）。
 *    - 部位缺席（`undefined`）返回 `undefined`；部位为 `null` 时无显式守卫，属性访问先抛裸 `TypeError`；
 *      原始值与数组落入 `remainingExerciseMin` 有限错；合法 0、`-0` 与边界值 1 原样通过。
 * 2. `readStrictActivity(part, prefix)`（簇 U8b，流派 A-req 严拒数组 + `in [0, 1]`）：
 *    - 消费者：`energy-balance/energy-balance.ts`（`prefix = 'energyBalance'`）、
 *      `skeletal-muscle/condition.ts`（`prefix = 'muscleCondition'`）。
 *    - 部位缺席（`undefined`）返回 `undefined`；`null`/原始值/数组抛 `${prefix}: physicalActivity must be an object`；
 *      先取两字段再分别报非负有限错与 `in [0, 1]` 错。
 *
 * 其余读取方（`glucose-uptake-core.ts` 文案不同、`lungs/respiratory-water-loss.ts` 流派 C-noarr、
 * `blood-oxygen/oxygen.ts` 流派 B-req，以及 7 处静默软读方）因语义不同刻意保留局部实现。
 */
export type ActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

function formatLabel(label: string, prefix: string): string {
  return prefix ? `${prefix}: ${label}` : label;
}

function requireFinite(value: unknown, name: string, prefix: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${formatLabel(`physicalActivity.${name}`, prefix)} must be a finite number`);
  }
  return value;
}

export function readActivity(
  part: Readonly<ActivityReading> | undefined,
  prefix = '',
): { remainingExerciseMin: number; intensity: number } | undefined {
  if (part === undefined) return undefined;
  const remainingExerciseMin = requireFinite(part.remainingExerciseMin, 'remainingExerciseMin', prefix);
  const intensity = requireFinite(part.intensity, 'intensity', prefix);
  if (remainingExerciseMin < 0) {
    throw new Error(`${formatLabel('physicalActivity.remainingExerciseMin', prefix)} must not be negative`);
  }
  if (intensity < 0 || intensity > 1) {
    throw new Error(`${formatLabel('physicalActivity.intensity', prefix)} must be between 0 and 1`);
  }
  return { remainingExerciseMin, intensity };
}

export function readStrictActivity(
  part: Readonly<ActivityReading> | undefined,
  prefix: string,
): { remainingExerciseMin: number; intensity: number } | undefined {
  if (part === undefined) return undefined;
  if (typeof part !== 'object' || part === null || Array.isArray(part)) {
    throw new Error(`${prefix}: physicalActivity must be an object`);
  }
  const remainingExerciseMin = part.remainingExerciseMin;
  const intensity = part.intensity;
  if (
    typeof remainingExerciseMin !== 'number'
    || !Number.isFinite(remainingExerciseMin)
    || remainingExerciseMin < 0
  ) {
    throw new Error(
      `${prefix}: physicalActivity.remainingExerciseMin must be a finite non-negative number`,
    );
  }
  if (
    typeof intensity !== 'number'
    || !Number.isFinite(intensity)
    || intensity < 0
    || intensity > 1
  ) {
    throw new Error(`${prefix}: physicalActivity.intensity must be a finite number in [0, 1]`);
  }
  return { remainingExerciseMin, intensity };
}
