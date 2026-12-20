/*
 * `physicalActivity` 轮初读取的共享校验（部位写者见 `organs/human-organs/skeletal-muscle/activity.ts`）。
 * 当前消费者：`skin/sweat.ts` 与 `skeletal-muscle/regions/region-core.ts`，两者原先的实现
 * 逐字节相同，审计见 `docs/superpowers/specs/2026-12-21-readactivity-validation-audit.md`。
 * 其他读取方（`glucose-uptake-core.ts`、`lungs/respiratory-water-loss.ts`、`bloodOxygen`、
 * `energyBalance`）的错误文案、`null` 部位语义或返回形状不同，刻意不使用本共享实现。
 *
 * 语义（design，不是人体测量）：部位缺席（`undefined`）返回 `undefined`，由各器官自行
 * 解释（都是按无活动处理，不抛错）；部位已加载但 `remainingExerciseMin` / `intensity`
 * 字段缺失、为 `null`、非数字或非有限时抛错使本轮失败不写状态，不用 0 或健康常量顶替
 * 缺失观测；剩余时间负值与 intensity 越出 [0, 1] 同样抛错。合法 0、`-0` 与边界值 1
 * 原样通过。部位为 `null` 时无显式守卫，属性访问先抛裸 `TypeError`；数字、字符串、
 * 布尔与数组无守卫，属性读到 `undefined` 后落入字段缺失消息。错误消息不带器官前缀：
 * 本函数不知道也不应知道调用器官，调用方需要前缀时必须保留自己的局部实现。
 */
export type ActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

function requireFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`physicalActivity.${name} must be a finite number`);
  }
  return value;
}

export function readActivity(
  part: Readonly<ActivityReading> | undefined,
): { remainingExerciseMin: number; intensity: number } | undefined {
  if (part === undefined) return undefined;
  const remainingExerciseMin = requireFinite(part.remainingExerciseMin, 'remainingExerciseMin');
  const intensity = requireFinite(part.intensity, 'intensity');
  if (remainingExerciseMin < 0) {
    throw new Error('physicalActivity.remainingExerciseMin must not be negative');
  }
  if (intensity < 0 || intensity > 1) {
    throw new Error('physicalActivity.intensity must be between 0 and 1');
  }
  return { remainingExerciseMin, intensity };
}
