/*
 * 体液隔室（bodyFluid）女性变体兼容入口：委托 `water-module.ts` 默认启用 `female` 功能
 * （肾 → 肺 → 汗 → 子宫 → 乳腺五出口）。同一清单不能同时加载多个 `bodyFluid` 入口。
 */
import { createWaterModule, waterFeatureCatalog } from './water-module.ts';

export const id = 'bodyFluid';
export const featureCatalog = waterFeatureCatalog;
export const defaultFeatures: readonly string[] = ['female'];

export function createModule({ features = [] }: { features?: readonly string[] } = {}) {
  return createWaterModule([...defaultFeatures, ...features]);
}

const bodyWater = createModule();

export const actionTypes = bodyWater.actionTypes;
export const initialState = bodyWater.initialState;
export const fields = bodyWater.fields;
export const heartbeat = bodyWater.heartbeat;
