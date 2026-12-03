// design：仿真注射载液是体液水的外源流入，当轮出口仍按轮初余额分配。
import { FLUID_INJECTION_ACTION, sumFluidInjections } from '../../../lib/fluid-injection.js';
import type { BodyWaterIO } from './water-core.ts';
import { heartbeat as settleWater } from './water.ts';

export { fields, id, initialState } from './water.ts';
export const actionTypes = [FLUID_INJECTION_ACTION];

export function heartbeat(io: BodyWaterIO & { readonly actions: readonly unknown[] }): void {
  const { volumeMl } = sumFluidInjections(io.actions);
  settleWater({
    ...io,
    write(next) {
      io.write({ ...next, waterVolumeMl: next.waterVolumeMl + volumeMl });
    },
  });
}
