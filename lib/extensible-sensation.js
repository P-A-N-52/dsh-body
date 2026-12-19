import { isPlainObject } from '../json-safe.js';

export function readExtensibleSensation(raw, nsfwEnabled) {
  if (!isPlainObject(raw)) return null;
  const { intensityMm, urgent, nsfw, contextText, wakeText } = raw;
  if (nsfw === true && !nsfwEnabled) return null;
  if (typeof intensityMm !== 'number' || !Number.isFinite(intensityMm)) return null;
  return { intensityMm, urgent: urgent === true, contextText, wakeText };
}
