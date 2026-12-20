/*
 * 体液隔室（bodyFluid）可组合功能装配层：复用 `createBodyWater(outlets)`，
 * 用声明式 `waterFeatureCatalog` 统一装配基础/女性/仿真注射四组合。
 * 参数仍由 `water-core.ts` 从同目录 `water.parameters.json` 加载。
 */
import { FLUID_INJECTION_ACTION, FLUID_INJECTION_PAYLOAD_CONTRACT } from '../../../lib/fluid-injection.js';
import { resolveFeatures, withExogenousInputs } from '../../../lib/module-features.js';
import { createBodyWater } from './water-core.ts';
import type { BodyWaterIO, WaterOutlet } from './water-core.ts';

const sodiumLossFields = new Set(['urineSodiumMmol', 'sweatSodiumMmol', 'bleedingSodiumMmol', 'milkSodiumMmol']);
const potassiumLossFields = new Set(['urinePotassiumMmol', 'sweatPotassiumMmol', 'bleedingPotassiumMmol', 'milkPotassiumMmol']);

function assertValidElectrolyteSource(
  outlet: WaterOutlet,
  key: 'sodium' | 'potassium',
  featureId: string,
  index: number,
  allowedLossFields: ReadonlySet<string>,
): void {
  const source = outlet[key];
  const lossField = key === 'sodium' ? outlet.sodiumLossField : outlet.potassiumLossField;
  if (source === undefined) {
    if (lossField !== undefined) {
      throw new Error(`bodyFluid feature "${featureId}" outlets[${index}].${key}LossField requires a ${key} source`);
    }
    return;
  }
  if (typeof source !== 'object' || source === null || Array.isArray(source)) {
    throw new Error(`bodyFluid feature "${featureId}" outlets[${index}].${key} must be an object`);
  }
  if (source.kind === 'none') {
    if (!allowedLossFields) return;
    if (lossField !== undefined) {
      throw new Error(`bodyFluid feature "${featureId}" outlets[${index}].${key}LossField must be omitted when ${key} is none`);
    }
    return;
  }
  if (source.kind !== 'request' && source.kind !== 'concentration') {
    throw new Error(`bodyFluid feature "${featureId}" outlets[${index}].${key}.kind must be "none", "request" or "concentration"`);
  }
  if (
    typeof source.part !== 'string' || !source.part
    || typeof source.field !== 'string' || !source.field
  ) {
    throw new Error(`bodyFluid feature "${featureId}" outlets[${index}].${key} must declare nonempty part and field`);
  }
  if (typeof lossField !== 'string' || !allowedLossFields.has(lossField)) {
    throw new Error(`bodyFluid feature "${featureId}" outlets[${index}].${key}LossField must be one of ${[...allowedLossFields].join(', ')}`);
  }
}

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
    assertValidElectrolyteSource(outlet, 'sodium', featureId, index, sodiumLossFields);
    assertValidElectrolyteSource(outlet, 'potassium', featureId, index, potassiumLossFields);
  }
}

export const waterFeatureCatalog = {
  version: 1 as const,
  features: [
    {
      id: 'base',
      priority: 0,
      always: true as const,
      actionTypes: ['eat', 'drink'],
      outlets: [
        {
          requestPart: 'kidney',
          requestField: 'urineProductionRequestMl',
          toPart: 'bladder',
          toField: 'volumeMl',
          sodium: { kind: 'request', part: 'kidney', field: 'urineSodiumRequestMmol' },
          potassium: { kind: 'request', part: 'kidney', field: 'urinePotassiumRequestMmol' },
          sodiumLossField: 'urineSodiumMmol',
          potassiumLossField: 'urinePotassiumMmol',
        },
        {
          requestPart: 'lungs',
          requestField: 'respiratoryWaterLossRequestMl',
          toPart: 'lungs',
          toField: 'respiratoryWaterLossMl',
          sodium: { kind: 'none' },
          potassium: { kind: 'none' },
        },
        {
          requestPart: 'skin',
          requestField: 'sweatRequestMl',
          toPart: 'skin',
          toField: 'sweatVolumeMl',
          sodium: { kind: 'concentration', part: 'skin', field: 'sweatSodiumMmolPerL' },
          potassium: { kind: 'concentration', part: 'skin', field: 'sweatPotassiumMmolPerL' },
          sodiumLossField: 'sweatSodiumMmol',
          potassiumLossField: 'sweatPotassiumMmol',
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
          sodium: { kind: 'concentration', part: 'uterus', field: 'bleedingSodiumMmolPerL' },
          potassium: { kind: 'concentration', part: 'uterus', field: 'bleedingPotassiumMmolPerL' },
          sodiumLossField: 'bleedingSodiumMmol',
          potassiumLossField: 'bleedingPotassiumMmol',
        },
        {
          requestPart: 'mammaryGlands',
          requestField: 'milkRequestMl',
          toPart: 'mammaryGlands',
          toField: 'milkMl',
          sodium: { kind: 'concentration', part: 'mammaryGlands', field: 'milkSodiumMmolPerL' },
          potassium: { kind: 'concentration', part: 'mammaryGlands', field: 'milkPotassiumMmolPerL' },
          sodiumLossField: 'milkSodiumMmol',
          potassiumLossField: 'milkPotassiumMmol',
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
