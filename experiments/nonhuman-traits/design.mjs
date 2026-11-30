import { loadParameters, requireParameter } from '../../lib/parameters.js';

const values = loadParameters(new URL('./traits.parameters.json', import.meta.url));
export const design = (key) => requireParameter(values, `nonhumanTraits.${key}`);
export const absolute = (unit) => ({ unit, mode: 'absolute' });
export const validIntensity = (value) => Number.isFinite(value) && value > 0 && value <= 1;
export const clampMm = (value) => Math.min(100, Math.max(0, value));
