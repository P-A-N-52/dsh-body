/*
 * 葡萄糖隔室（glucose）女性变体兼容入口：委托 `glucose-module.ts` 默认启用 `female` 功能
 * （肾 → 肝 → 肌 → 乳腺四汇）。同一清单不能同时加载多个 `glucose` 入口。
 */
import { createGlucoseModule, glucoseFeatureCatalog } from './glucose-module.ts';

export const id = 'glucose';
export const featureCatalog = glucoseFeatureCatalog;
export const defaultFeatures: readonly string[] = ['female'];

export function createModule({ features = [] }: { features?: readonly string[] } = {}) {
  return createGlucoseModule([...defaultFeatures, ...features]);
}

const glucose = createModule();

export const actionTypes = glucose.actionTypes;
export const initialState = glucose.initialState;
export const fields = glucose.fields;
export const reads = glucose.reads;
export const heartbeat = glucose.heartbeat;
