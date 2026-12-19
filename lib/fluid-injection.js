import { isPlainObject } from '../json-safe.js';

export const FLUID_INJECTION_ACTION = 'inject_fluid';
export const FLUID_INJECTION_PAYLOAD_CONTRACT = 'fluid-injection';

const payloadFields = new Set(['id', 'type', 'sessionId', 'volumeMl', 'glucoseG']);
const maxAmount = Number.MAX_SAFE_INTEGER;

export function parseFluidInjection(action) {
  if (!isPlainObject(action) || action.type !== FLUID_INJECTION_ACTION
    || Object.keys(action).some((key) => !payloadFields.has(key))) {
    return null;
  }
  const { volumeMl } = action;
  const glucoseG = Object.hasOwn(action, 'glucoseG') ? action.glucoseG : 0;
  if (!Number.isFinite(volumeMl) || volumeMl <= 0 || volumeMl > maxAmount
    || !Number.isFinite(glucoseG) || glucoseG < 0 || glucoseG > maxAmount) {
    return null;
  }
  return { volumeMl, glucoseG };
}

export function sumFluidInjections(actions) {
  let volumeMl = 0;
  let glucoseG = 0;
  for (const action of actions) {
    const injection = parseFluidInjection(action);
    if (injection === null) continue;
    volumeMl += injection.volumeMl;
    glucoseG += injection.glucoseG;
  }
  return { volumeMl, glucoseG };
}
