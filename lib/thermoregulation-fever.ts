/*
 * 发热/黄体期体温设定点偏移的发布态（`io.readPublished`）共享读取助手。
 * 原位于 `organs/human-organs/brain/thermoregulation-fever.ts`，`dsh-cn5` 专项 S1 迁入 `lib/`
 * 以消除 `skin/sweat.ts` 与 `lungs/ventilation.ts` 对 `brain/` 目录的跨器官源码耦合。
 *
 * 契约：严禁回退 `io.read('thermoregulation')`；必须通过可选链 `io.readPublished?.('thermoregulation')`
 * 读取本次运行上一成功提交轮实际采用的偏移（首轮/重启/失败轮/缺少 readPublished 的单测桩均回退 0）。
 */

export type PublishedThermalInput = {
  readPublished?(id: 'feverDrive' | 'thermoregulation'): Readonly<{
    setpointOffsetC?: unknown;
    pyrogenicDrive?: unknown;
    feverSetpointOffsetC?: unknown;
    lutealSetpointOffsetC?: unknown;
  }> | undefined;
};

export function nonnegativeFeverOffsetC(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function appliedFeverOffsetC(io: PublishedThermalInput): number {
  return nonnegativeFeverOffsetC(io.readPublished?.('thermoregulation')?.feverSetpointOffsetC);
}

export function appliedLutealOffsetC(io: PublishedThermalInput): number {
  return nonnegativeFeverOffsetC(io.readPublished?.('thermoregulation')?.lutealSetpointOffsetC);
}

/** 单次 `io.readPublished?.('thermoregulation')` 按固定顺序读取发热与黄体期两项偏移。 */
export function appliedThermalOffsetsC(io: PublishedThermalInput): {
  feverSetpointOffsetC: number;
  lutealSetpointOffsetC: number;
} {
  const published = io.readPublished?.('thermoregulation');
  return {
    feverSetpointOffsetC: nonnegativeFeverOffsetC(published?.feverSetpointOffsetC),
    lutealSetpointOffsetC: nonnegativeFeverOffsetC(published?.lutealSetpointOffsetC),
  };
}
