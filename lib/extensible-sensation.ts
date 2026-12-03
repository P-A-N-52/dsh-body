import { isPlainObject } from '../json-safe.js';

type RawSensation = {
  readonly intensityMm?: unknown;
  readonly urgent?: unknown;
  readonly nsfw?: unknown;
  readonly contextText?: unknown;
  readonly wakeText?: unknown;
};

export function readExtensibleSensation(raw: unknown, nsfwEnabled: boolean) {
  if (!isPlainObject(raw)) return null;
  const { intensityMm, urgent, nsfw, contextText, wakeText } = raw as RawSensation;
  if (nsfw === true && !nsfwEnabled) return null;
  if (typeof intensityMm !== 'number' || !Number.isFinite(intensityMm)) return null;
  return { intensityMm, urgent: urgent === true, contextText, wakeText };
}
