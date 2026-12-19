/*
 * 葡萄糖表观分布隔室（glucose）可组合功能装配层：复用 `createGlucose(sinks)`，
 * 用声明式 `glucoseFeatureCatalog` 统一装配基础/女性/仿真注射四组合。
 * 参数仍由 `glucose-core.ts` 从同目录 `glucose.parameters.json` 加载。
 */
import { FLUID_INJECTION_ACTION, FLUID_INJECTION_PAYLOAD_CONTRACT } from '../../../lib/fluid-injection.js';
import { resolveFeatures, withExogenousInputs } from '../../../lib/module-features.js';
import { createGlucose } from './glucose-core.ts';
import type { GlucoseIO, GlucoseSink } from './glucose-core.ts';

function assertValidSinks(sinks: readonly GlucoseSink[], featureId: string): void {
  for (let index = 0; index < sinks.length; index++) {
    const sink = sinks[index];
    if (
      typeof sink?.requestPart !== 'string' || !sink.requestPart
      || typeof sink?.requestField !== 'string' || !sink.requestField
      || typeof sink?.toPart !== 'string' || !sink.toPart
      || typeof sink?.toField !== 'string' || !sink.toField
      || typeof sink?.required !== 'boolean'
    ) {
      throw new Error(`glucose feature "${featureId}" sinks[${index}] must declare nonempty request/target strings and boolean required`);
    }
    if (sink.balance !== undefined) {
      if (
        typeof sink.balance?.capacityField !== 'string' || !sink.balance.capacityField
        || !Array.isArray(sink.balance?.storedFields)
        || sink.balance.storedFields.length === 0
        || sink.balance.storedFields.some((field) => typeof field !== 'string' || !field)
      ) {
        throw new Error(`glucose feature "${featureId}" sinks[${index}].balance must declare capacityField and nonempty storedFields`);
      }
    }
  }
}

export const glucoseFeatureCatalog = {
  version: 1 as const,
  features: [
    {
      id: 'base',
      priority: 0,
      always: true as const,
      sinks: [
        {
          requestPart: 'kidneyGlucose',
          requestField: 'excretionRequestG',
          toPart: 'kidneyGlucose',
          toField: 'excretedGlucoseG',
          required: false,
        },
        {
          requestPart: 'liver',
          requestField: 'storageRequestG',
          toPart: 'liver',
          toField: 'storageG',
          required: true,
          balance: {
            capacityField: 'glycogenCapacityG',
            storedFields: ['glycogenG', 'storageG'],
          },
        },
        {
          requestPart: 'muscleGlucose',
          requestField: 'uptakeRequestG',
          toPart: 'muscleGlucose',
          toField: 'uptakeG',
          required: true,
        },
      ] satisfies readonly GlucoseSink[],
    },
    {
      id: 'female',
      priority: 10,
      sinks: [
        {
          requestPart: 'mammaryGlands',
          requestField: 'lactoseRequestG',
          toPart: 'mammaryGlands',
          toField: 'lactoseG',
          required: false,
        },
      ] satisfies readonly GlucoseSink[],
    },
    {
      id: 'fluidInjection',
      priority: 20,
      actionTypes: [FLUID_INJECTION_ACTION],
      exogenousInputs: [
        {
          actionType: FLUID_INJECTION_ACTION,
          payloadContract: FLUID_INJECTION_PAYLOAD_CONTRACT,
          payloadField: 'glucoseG',
          targetPart: 'glucose',
          targetField: 'glucoseMassG',
          unit: 'g',
        },
      ],
      actionContracts: [
        {
          actionType: FLUID_INJECTION_ACTION,
          payloadContract: FLUID_INJECTION_PAYLOAD_CONTRACT,
          handler: {
            part: 'glucose',
            field: 'glucoseMassG',
            unit: 'g',
            mode: 'absolute' as const,
          },
          requiredHandlers: [
            {
              part: 'bodyFluid',
              field: 'waterVolumeMl',
              unit: 'mL',
              mode: 'absolute' as const,
            },
          ],
        },
      ],
    },
  ],
};

export function createGlucoseModule(featureIds: readonly string[] = []) {
  const features = resolveFeatures(glucoseFeatureCatalog, featureIds, 'glucose');
  const sinks: GlucoseSink[] = [];
  const actionTypes: string[] = [];
  const exogenousInputs: unknown[] = [];
  const actionContracts: unknown[] = [];

  for (const feature of features) {
    if (Array.isArray(feature.sinks)) {
      assertValidSinks(feature.sinks, feature.id);
      sinks.push(...feature.sinks);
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

  const glucose = createGlucose(sinks);
  const heartbeat = withExogenousInputs({
    partId: 'glucose',
    fields: glucose.fields,
    inputs: exogenousInputs,
    heartbeat: glucose.heartbeat,
  }) as (io: GlucoseIO & { readonly actions?: readonly unknown[] }) => void;

  return {
    id: 'glucose' as const,
    actionTypes,
    initialState: glucose.initialState,
    fields: glucose.fields,
    reads: glucose.reads,
    ...(actionContracts.length > 0 ? { actionContracts } : {}),
    heartbeat,
  };
}
