/*
 * 体液隔室（bodyFluid）仿真注射兼容入口：委托 `water-module.ts` 默认启用 `fluidInjection` 功能。
 * design：仿真注射载液是体液水的外源流入，当轮出口仍按轮初余额分配。
 */
import { createWaterModule, waterFeatureCatalog } from './water-module.ts';

export const id = 'bodyFluid';
export const featureCatalog = waterFeatureCatalog;
export const defaultFeatures: readonly string[] = ['fluidInjection'];

export function createModule({ features = [] }: { features?: readonly string[] } = {}) {
  return createWaterModule([...defaultFeatures, ...features]);
}

const bodyWater = createModule();

export const actionTypes = bodyWater.actionTypes;
export const actionContracts = bodyWater.actionContracts;
export const initialState = bodyWater.initialState;
export const fields = bodyWater.fields;
export const heartbeat = bodyWater.heartbeat;
