/*
 * 体液隔室（bodyFluid）可组合功能装配层：复用 `createBodyWater(outlets)`，
 * 用声明式 `waterFeatureCatalog` 统一装配基础/女性/仿真注射四组合。
 * 参数仍由 `water-core.ts` 从同目录 `water.parameters.json` 加载。
 */
import { FLUID_INJECTION_ACTION, FLUID_INJECTION_PAYLOAD_CONTRACT } from '../../../lib/fluid-injection.js';
import { resolveFeatures, withExogenousInputs } from '../../../lib/module-features.js';
import { createBodyWater } from './water-core.ts';
import type { BodyWaterIO, WaterOutlet } from './water-core.ts';

function assertValidOutlets(outlets: readonly WaterOutlet[], featureId: string): void {
  for (let index = 0; index < outlets.length; index++) {
    const outlet = outlets[index];
    if (
      typeof outlet?.requestPart !== 'string' || !outlet.requestPart
      || typeof outlet?.requestField !== 'string' || !outlet.requestField
      || typeof outlet?.toPart !== 'string' || !outlet.toPart
      || typeof outlet?.toField !== 'string' || !outlet.toField
    ) {
      throw new Error(`bodyFluid feature "${featureId}" outlets[${index}] must declare nonempty request/target strings`);
    }
  }
}

export const waterFeatureCatalog = {
  version: 1 as const,
  features: [
    {
      id: 'base',
      priority: 0,
      always: true as const,
      outlets: [
        {
          requestPart: 'kidney',
          requestField: 'urineProductionRequestMl',
          toPart: 'bladder',
          toField: 'volumeMl',
        },
        {
          requestPart: 'lungs',
          requestField: 'respiratoryWaterLossRequestMl',
          toPart: 'lungs',
          toField: 'respiratoryWaterLossMl',
        },
        {
          requestPart: 'skin',
          requestField: 'sweatRequestMl',
          toPart: 'skin',
          toField: 'sweatVolumeMl',
        },
      ] satisfies readonly WaterOutlet[],
    },
    {
      id: 'female',
      priority: 10,
      outlets: [
        {
          requestPart: 'uterus',
          requestField: 'bleedingRequestMl',
          toPart: 'uterus',
          toField: 'bleedingMl',
        },
        {
          requestPart: 'mammaryGlands',
          requestField: 'milkRequestMl',
          toPart: 'mammaryGlands',
          toField: 'milkMl',
        },
      ] satisfies readonly WaterOutlet[],
    },
    {
      id: 'fluidInjection',
      priority: 20,
      actionTypes: [FLUID_INJECTION_ACTION],
      exogenousInputs: [
        {
          actionType: FLUID_INJECTION_ACTION,
          payloadContract: FLUID_INJECTION_PAYLOAD_CONTRACT,
          payloadField: 'volumeMl',
          targetPart: 'bodyFluid',
          targetField: 'waterVolumeMl',
          unit: 'mL',
        },
      ],
      actionContracts: [
        {
          actionType: FLUID_INJECTION_ACTION,
          payloadContract: FLUID_INJECTION_PAYLOAD_CONTRACT,
          handler: {
            part: 'bodyFluid',
            field: 'waterVolumeMl',
            unit: 'mL',
            mode: 'absolute' as const,
          },
          requiredHandlers: [
            {
              part: 'glucose',
              field: 'glucoseMassG',
              unit: 'g',
              mode: 'absolute' as const,
            },
          ],
        },
      ],
    },
  ],
};

export function createWaterModule(featureIds: readonly string[] = []) {
  const features = resolveFeatures(waterFeatureCatalog, featureIds, 'bodyFluid');
  const outlets: WaterOutlet[] = [];
  const actionTypes: string[] = [];
  const exogenousInputs: unknown[] = [];
  const actionContracts: unknown[] = [];

  for (const feature of features) {
    if (Array.isArray(feature.outlets)) {
      assertValidOutlets(feature.outlets, feature.id);
      outlets.push(...feature.outlets);
    }
    if (Array.isArray(feature.actionTypes)) {
      for (const actionType of feature.actionTypes) {
        if (!actionTypes.includes(actionType)) actionTypes.push(actionType);
      }
    }
    if (Array.isArray(feature.exogenousInputs)) {
      exogenousInputs.push(...feature.exogenousInputs);
    }
    if (Array.isArray(feature.actionContracts)) {
      actionContracts.push(...feature.actionContracts);
    }
  }

  const bodyWater = createBodyWater(outlets);
  const heartbeat = withExogenousInputs({
    partId: 'bodyFluid',
    fields: bodyWater.fields,
    inputs: exogenousInputs,
    heartbeat: bodyWater.heartbeat,
  }) as (io: BodyWaterIO & { readonly actions?: readonly unknown[] }) => void;

  return {
    id: 'bodyFluid' as const,
    actionTypes,
    initialState: bodyWater.initialState,
    fields: bodyWater.fields,
    ...(actionContracts.length > 0 ? { actionContracts } : {}),
    heartbeat,
  };
}
