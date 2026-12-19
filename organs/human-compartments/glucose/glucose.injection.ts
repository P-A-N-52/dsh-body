/*
 * 葡萄糖隔室（glucose）仿真注射兼容入口：委托 `glucose-module.ts` 默认启用 `fluidInjection` 功能。
 * design：仿真注射的葡萄糖按质量进入可及池，当轮浓度与各汇仍使用轮初余额。
 */
import { createGlucoseModule, glucoseFeatureCatalog } from './glucose-module.ts';

export const id = 'glucose';
export const featureCatalog = glucoseFeatureCatalog;
export const defaultFeatures: readonly string[] = ['fluidInjection'];

export function createModule({ features = [] }: { features?: readonly string[] } = {}) {
  return createGlucoseModule([...defaultFeatures, ...features]);
}

const glucose = createModule();

export const actionTypes = glucose.actionTypes;
export const actionContracts = glucose.actionContracts;
export const initialState = glucose.initialState;
export const fields = glucose.fields;
export const reads = glucose.reads;
export const heartbeat = glucose.heartbeat;
