/*
 * 体液隔室（bodyFluid）规范与基础入口；部位 `bodyFluid` 的唯一写者。
 * 通过 `water-module.ts` 复用 `createBodyWater(outlets)`，默认装配基础三出口
 * （肾 → 肺 → 汗）；清单对象条目可通过 `features` 组合 `female`、`fluidInjection`。
 */
import { createWaterModule, waterFeatureCatalog } from './water-module.ts';

export const id = 'bodyFluid';
export const featureCatalog = waterFeatureCatalog;
export const defaultFeatures: readonly string[] = [];

export function createModule({ features = [] }: { features?: readonly string[] } = {}) {
  return createWaterModule([...defaultFeatures, ...features]);
}

const bodyWater = createModule();

export const actionTypes = bodyWater.actionTypes;
export const initialState = bodyWater.initialState;
export const fields = bodyWater.fields;
export const heartbeat = bodyWater.heartbeat;
