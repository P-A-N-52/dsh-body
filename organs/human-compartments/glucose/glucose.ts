/*
 * 葡萄糖表观分布隔室（glucose）规范与基础入口；部位 `glucose` 的唯一写者。
 * 通过 `glucose-module.ts` 复用 `createGlucose(sinks)`，默认装配基础三汇
 * （肾 → 肝 → 肌）；清单对象条目可通过 `features` 组合 `female`、`fluidInjection`。
 */
import { createGlucoseModule, glucoseFeatureCatalog } from './glucose-module.ts';

export const id = 'glucose';
export const featureCatalog = glucoseFeatureCatalog;
export const defaultFeatures: readonly string[] = [];

export function createModule({ features = [] }: { features?: readonly string[] } = {}) {
  return createGlucoseModule([...defaultFeatures, ...features]);
}

const glucose = createModule();

export const actionTypes = glucose.actionTypes;
export const initialState = glucose.initialState;
export const fields = glucose.fields;
export const reads = glucose.reads;
export const heartbeat = glucose.heartbeat;
