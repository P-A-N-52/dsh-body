import { isPlainObject as isRecord } from '../json-safe.js';
import {
  FLUID_INJECTION_ACTION,
  FLUID_INJECTION_PAYLOAD_CONTRACT,
  parseFluidInjection,
  sumFluidInjections,
} from './fluid-injection.js';

const VALID_FIELD_MODES = new Set(['absolute', 'additive']);

const PAYLOAD_CONTRACTS = Object.freeze({
  [FLUID_INJECTION_PAYLOAD_CONTRACT]: Object.freeze({
    actionType: FLUID_INJECTION_ACTION,
    fields: Object.freeze(['volumeMl', 'glucoseG']),
    parse: parseFluidInjection,
    sum: sumFluidInjections,
    invalidMessage: 'inject_fluid requires a positive volumeMl and accepts an optional nonnegative glucoseG within the supported numeric range',
  }),
});

// 旧模块尚未导出 actionContracts 时的集中兼容表；新模块经由 actionContracts 声明。
const LEGACY_ACTION_CONTRACTS = Object.freeze({
  [FLUID_INJECTION_ACTION]: Object.freeze({
    payloadContract: FLUID_INJECTION_PAYLOAD_CONTRACT,
    handlers: Object.freeze([
      Object.freeze({ part: 'bodyFluid', field: 'waterVolumeMl', unit: 'mL', mode: 'absolute' }),
      Object.freeze({ part: 'glucose', field: 'glucoseMassG', unit: 'g', mode: 'absolute' }),
    ]),
  }),
});

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value || value.trim() !== value) {
    throw new Error(`${label} must be a nonempty trimmed string`);
  }
  return value;
}

function normalizeActionHandler(value, label) {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object with { part, field, unit, mode }`);
  }
  const part = assertNonEmptyString(value.part, `${label}.part`);
  const field = assertNonEmptyString(value.field, `${label}.field`);
  const unit = assertNonEmptyString(value.unit, `${label}.unit`);
  const mode = assertNonEmptyString(value.mode, `${label}.mode`);
  if (!VALID_FIELD_MODES.has(mode)) {
    throw new Error(`${label}.mode must be "absolute" or "additive"`);
  }
  return { part, field, unit, mode };
}

function handlerKey(handler) {
  return `${handler.part}.${handler.field}:${handler.unit}:${handler.mode}`;
}

function formatHandler(handler) {
  return `${handler.part}.${handler.field} (${handler.unit})`;
}

export function normalizeActionContracts(value, moduleId, actionTypes = []) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`Body module "${moduleId}" actionContracts must be an array`);
  }
  if (value.length === 0) return undefined;

  const declaredActionSet = new Set(actionTypes);
  const seenActionTypes = new Set();
  const normalized = [];

  for (let index = 0; index < value.length; index++) {
    const entry = value[index];
    const label = `Body module "${moduleId}" actionContracts[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${label} must be a plain object`);
    }
    const actionType = assertNonEmptyString(entry.actionType, `${label}.actionType`);
    if (!declaredActionSet.has(actionType)) {
      throw new Error(`${label}.actionType "${actionType}" must be declared in actionTypes`);
    }
    if (seenActionTypes.has(actionType)) {
      throw new Error(`Body module "${moduleId}" declares duplicate actionContract for "${actionType}"`);
    }
    seenActionTypes.add(actionType);

    const payloadContract = assertNonEmptyString(entry.payloadContract, `${label}.payloadContract`);
    if (!Object.hasOwn(PAYLOAD_CONTRACTS, payloadContract)) {
      throw new Error(`${label}.payloadContract "${payloadContract}" is unknown`);
    }
    if (PAYLOAD_CONTRACTS[payloadContract].actionType !== actionType) {
      throw new Error(`${label}.payloadContract "${payloadContract}" does not match actionType "${actionType}"`);
    }

    const handler = normalizeActionHandler(entry.handler, `${label}.handler`);
    if (handler.part !== moduleId) {
      throw new Error(`${label}.handler.part must equal module id "${moduleId}"`);
    }

    if (!Array.isArray(entry.requiredHandlers)) {
      throw new Error(`${label}.requiredHandlers must be an array`);
    }
    const requiredHandlers = entry.requiredHandlers.map((item, reqIndex) => (
      normalizeActionHandler(item, `${label}.requiredHandlers[${reqIndex}]`)
    ));

    const seenParts = new Set([handler.part]);
    for (const required of requiredHandlers) {
      if (seenParts.has(required.part)) {
        throw new Error(`${label} lists duplicate handler part "${required.part}"`);
      }
      seenParts.add(required.part);
    }

    normalized.push({
      actionType,
      payloadContract,
      handler,
      requiredHandlers,
    });
  }

  return normalized;
}

function validateExogenousInput(input, label, moduleId, featureActionTypes) {
  if (!isRecord(input)) {
    throw new Error(`${label} must be a plain object`);
  }
  const allowedKeys = new Set(['actionType', 'payloadContract', 'payloadField', 'targetPart', 'targetField', 'unit']);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`${label} has unknown key "${key}"`);
    }
  }
  const actionType = assertNonEmptyString(input.actionType, `${label}.actionType`);
  if (!featureActionTypes.has(actionType)) {
    throw new Error(`${label}.actionType "${actionType}" must appear in feature actionTypes`);
  }
  const payloadContract = assertNonEmptyString(input.payloadContract, `${label}.payloadContract`);
  if (!Object.hasOwn(PAYLOAD_CONTRACTS, payloadContract)) {
    throw new Error(`${label}.payloadContract "${payloadContract}" is unknown`);
  }
  const contractSpec = PAYLOAD_CONTRACTS[payloadContract];
  if (contractSpec.actionType !== actionType) {
    throw new Error(`${label}.payloadContract "${payloadContract}" does not match actionType "${actionType}"`);
  }
  const payloadField = assertNonEmptyString(input.payloadField, `${label}.payloadField`);
  if (!contractSpec.fields.includes(payloadField)) {
    throw new Error(`${label}.payloadField "${payloadField}" is not declared by payloadContract "${payloadContract}"`);
  }
  const targetPart = assertNonEmptyString(input.targetPart, `${label}.targetPart`);
  if (targetPart !== moduleId) {
    throw new Error(`${label}.targetPart must equal module id "${moduleId}"`);
  }
  const targetField = assertNonEmptyString(input.targetField, `${label}.targetField`);
  const unit = assertNonEmptyString(input.unit, `${label}.unit`);
  return { actionType, payloadContract, payloadField, targetPart, targetField, unit };
}

function validateCatalog(catalog, moduleId) {
  if (!isRecord(catalog) || catalog.version !== 1 || !Array.isArray(catalog.features) || catalog.features.length === 0) {
    throw new Error(`Body module "${moduleId}" featureCatalog must have version 1 and a nonempty features array`);
  }
  const byId = new Map();
  const seenPriorities = new Set();

  for (let index = 0; index < catalog.features.length; index++) {
    const feature = catalog.features[index];
    const label = `Body module "${moduleId}" featureCatalog.features[${index}]`;
    if (!isRecord(feature)) {
      throw new Error(`${label} must be a plain object`);
    }
    const id = assertNonEmptyString(feature.id, `${label}.id`);
    if (byId.has(id)) {
      throw new Error(`Body module "${moduleId}" featureCatalog has duplicate feature id "${id}"`);
    }
    if (!Number.isSafeInteger(feature.priority) || feature.priority < 0) {
      throw new Error(`${label}.priority must be a nonnegative safe integer`);
    }
    if (seenPriorities.has(feature.priority)) {
      throw new Error(`Body module "${moduleId}" featureCatalog has duplicate priority ${feature.priority}`);
    }
    seenPriorities.add(feature.priority);

    if (feature.always !== undefined && feature.always !== true) {
      throw new Error(`${label}.always must be true when provided`);
    }

    const actionTypes = feature.actionTypes ?? [];
    if (!Array.isArray(actionTypes)) {
      throw new Error(`${label}.actionTypes must be an array`);
    }
    const actionTypeSet = new Set();
    for (let i = 0; i < actionTypes.length; i++) {
      const actionType = assertNonEmptyString(actionTypes[i], `${label}.actionTypes[${i}]`);
      if (actionTypeSet.has(actionType)) {
        throw new Error(`${label}.actionTypes contains duplicate "${actionType}"`);
      }
      actionTypeSet.add(actionType);
    }

    if (feature.exogenousInputs !== undefined) {
      if (!Array.isArray(feature.exogenousInputs)) {
        throw new Error(`${label}.exogenousInputs must be an array`);
      }
      for (let i = 0; i < feature.exogenousInputs.length; i++) {
        validateExogenousInput(feature.exogenousInputs[i], `${label}.exogenousInputs[${i}]`, moduleId, actionTypeSet);
      }
    }

    if (feature.actionContracts !== undefined) {
      normalizeActionContracts(feature.actionContracts, moduleId, actionTypes);
    }

    byId.set(id, feature);
  }

  return byId;
}

export function resolveFeatures(catalog, featureIds = [], moduleId = 'module') {
  const byId = validateCatalog(catalog, moduleId);
  if (!Array.isArray(featureIds)) {
    throw new Error(`Body module "${moduleId}" features must be an array of strings`);
  }

  const selected = new Set();
  for (const feature of catalog.features) {
    if (feature.always === true) selected.add(feature.id);
  }

  const seenInput = new Set();
  for (let index = 0; index < featureIds.length; index++) {
    const raw = featureIds[index];
    const id = assertNonEmptyString(raw, `Body module "${moduleId}" features[${index}]`);
    if (seenInput.has(id)) {
      throw new Error(`Body module "${moduleId}" features contains duplicate "${id}"`);
    }
    seenInput.add(id);
    if (!byId.has(id)) {
      throw new Error(`Body module "${moduleId}" does not define feature "${id}"`);
    }
    selected.add(id);
  }

  return [...selected]
    .map((id) => byId.get(id))
    .sort((left, right) => left.priority - right.priority);
}

function checkHandlersAgainstExpected(actionType, handlerModules, expectedHandlers, getField) {
  const expectedSummary = expectedHandlers.map(formatHandler).join(' and ');
  const actualIds = new Set(handlerModules.map(({ id }) => id));
  const expectedIds = new Set(expectedHandlers.map(({ part }) => part));

  if (handlerModules.length !== expectedHandlers.length || actualIds.size !== expectedIds.size) {
    throw new Error(`${actionType} requires paired ${expectedSummary} handlers`);
  }
  for (const expected of expectedHandlers) {
    if (!actualIds.has(expected.part)) {
      throw new Error(`${actionType} requires paired ${expectedSummary} handlers`);
    }
    const field = getField(expected.part, expected.field);
    if (!field || field.mode !== expected.mode || field.unit !== expected.unit) {
      throw new Error(`${actionType} requires paired ${expectedSummary} handlers`);
    }
  }
}

export function validateActionContracts(descriptions, { getField }) {
  const byActionType = new Map();
  for (const description of descriptions) {
    const contractsByType = new Map();
    for (const contract of description.actionContracts ?? []) {
      contractsByType.set(contract.actionType, contract);
    }
    for (const actionType of description.actionTypes ?? []) {
      if (!byActionType.has(actionType)) byActionType.set(actionType, []);
      byActionType.get(actionType).push({
        module: description,
        contract: contractsByType.get(actionType) ?? null,
      });
    }
  }

  for (const [actionType, entries] of byActionType) {
    const withContract = entries.filter(({ contract }) => contract !== null);
    const handlerModules = entries.map(({ module }) => module);

    if (withContract.length === 0) {
      const legacy = Object.hasOwn(LEGACY_ACTION_CONTRACTS, actionType)
        ? LEGACY_ACTION_CONTRACTS[actionType]
        : null;
      if (legacy) {
        checkHandlersAgainstExpected(actionType, handlerModules, legacy.handlers, getField);
      }
      continue;
    }

    if (withContract.length !== entries.length) {
      throw new Error(
        `${actionType} requires paired handlers with consistent actionContracts (mixed declared and undeclared handlers)`,
      );
    }

    const reference = withContract[0].contract;
    const referenceExpected = [reference.handler, ...reference.requiredHandlers];
    const referenceKeys = new Set(referenceExpected.map(handlerKey));

    for (let index = 1; index < withContract.length; index++) {
      const candidate = withContract[index].contract;
      if (candidate.payloadContract !== reference.payloadContract) {
        throw new Error(
          `${actionType} requires paired handlers with matching payloadContract ("${reference.payloadContract}" vs "${candidate.payloadContract}")`,
        );
      }
      const candidateExpected = [candidate.handler, ...candidate.requiredHandlers];
      const candidateKeys = new Set(candidateExpected.map(handlerKey));
      if (candidateKeys.size !== referenceKeys.size || [...candidateKeys].some((key) => !referenceKeys.has(key))) {
        throw new Error(`${actionType} requires paired handlers with identical handler contract sets`);
      }
    }

    checkHandlersAgainstExpected(actionType, handlerModules, referenceExpected, getField);
  }
}

export function collectActionPayloadContracts(modules) {
  const contracts = new Map();
  const actionTypes = new Set();

  for (const module of modules ?? []) {
    for (const type of module?.actionTypes ?? []) {
      actionTypes.add(type);
    }
    for (const contract of module?.actionContracts ?? []) {
      if (contract?.actionType && contract?.payloadContract) {
        contracts.set(contract.actionType, contract.payloadContract);
      }
    }
  }

  for (const actionType of actionTypes) {
    if (!contracts.has(actionType) && Object.hasOwn(LEGACY_ACTION_CONTRACTS, actionType)) {
      contracts.set(actionType, LEGACY_ACTION_CONTRACTS[actionType].payloadContract);
    }
  }

  return contracts;
}

export function validateActionPayload(action, payloadContract) {
  if (!payloadContract) return null;
  const spec = Object.hasOwn(PAYLOAD_CONTRACTS, payloadContract) ? PAYLOAD_CONTRACTS[payloadContract] : null;
  if (!spec) {
    return `Unknown action payload contract "${payloadContract}"`;
  }
  return spec.parse(action) === null ? spec.invalidMessage : null;
}

export function withExogenousInputs({ partId, fields, inputs, heartbeat }) {
  if (!Array.isArray(inputs) || inputs.length === 0) return heartbeat;

  const validatedInputs = inputs.map((input, index) => {
    const label = `Body module "${partId}" exogenousInputs[${index}]`;
    const spec = Object.hasOwn(PAYLOAD_CONTRACTS, input.payloadContract)
      ? PAYLOAD_CONTRACTS[input.payloadContract]
      : null;
    if (!spec) {
      throw new Error(`${label}.payloadContract "${input.payloadContract}" is unknown`);
    }
    if (input.targetPart !== partId) {
      throw new Error(`${label}.targetPart must equal module id "${partId}"`);
    }
    const fieldDecl = fields?.[input.targetField];
    if (!isRecord(fieldDecl) || fieldDecl.unit !== input.unit) {
      throw new Error(`${label} target field "${input.targetField}" must exist with unit "${input.unit}"`);
    }
    return { ...input, sum: spec.sum };
  });

  return function heartbeatWithExogenousInputs(io) {
    const actions = Array.isArray(io?.actions) ? io.actions : [];
    const deltas = new Map();
    for (const input of validatedInputs) {
      const summed = input.sum(actions);
      const amount = summed[input.payloadField] ?? 0;
      if (amount !== 0) {
        deltas.set(input.targetField, (deltas.get(input.targetField) ?? 0) + amount);
      }
    }
    if (deltas.size === 0) {
      heartbeat(io);
      return;
    }
    heartbeat({
      ...io,
      write(next) {
        const updated = { ...next };
        for (const [fieldName, amount] of deltas) {
          updated[fieldName] = updated[fieldName] + amount;
        }
        io.write(updated);
      },
    });
  };
}
