// design：仿真注射的葡萄糖按质量进入可及池，当轮浓度与各汇仍使用轮初余额。
import { FLUID_INJECTION_ACTION, sumFluidInjections } from '../../../lib/fluid-injection.js';
import type { GlucoseIO } from './glucose-core.ts';
import { heartbeat as settleGlucose } from './glucose.ts';

export { fields, id, initialState, reads } from './glucose.ts';
export const actionTypes = [FLUID_INJECTION_ACTION];

export function heartbeat(io: GlucoseIO & { readonly actions: readonly unknown[] }): void {
  const { glucoseG } = sumFluidInjections(io.actions);
  settleGlucose({
    ...io,
    write(next) {
      io.write({ ...next, glucoseMassG: next.glucoseMassG + glucoseG });
    },
  });
}
