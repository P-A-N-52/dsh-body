import { readFileSync, realpathSync } from 'node:fs';
import { bodyFileReference } from './body-files.js';
import {
  baselineCoreParameterId, isThermalRangeParameter, resolveThermalProfile, thermalParametersUrl,
} from './thermal-profile.js';

const DEFAULT_PROFILE = Object.freeze({ weightKg: 75, heightCm: 170 });
const REFERENCE_WEIGHT_KG = 75;
const EMPTY_FAVORITE_FOOD_IDS = Object.freeze([]);
const MAX_FAVORITE_FOOD_IDS = 20;
export const ALLOWED_PARAMETER_STATUSES = Object.freeze([
  'design',
  'policy',
  'prior',
  'fitted_dev',
  'validated',
  'unset',
]);
export const SOURCED_PARAMETER_STATUSES = Object.freeze([
  'prior',
  'fitted_dev',
  'validated',
]);
const ALLOWED_STATUS_SET = new Set(ALLOWED_PARAMETER_STATUSES);
const SOURCED_STATUS_SET = new Set(SOURCED_PARAMETER_STATUSES);
let activeProfile = DEFAULT_PROFILE;
let activeBodyFatPercent = null;
let activeTimezoneOffsetMin = null;
let activeProfileLactating = false;
let activeFavoriteFoodIds = EMPTY_FAVORITE_FOOD_IDS;
let activeOverrides = null;
let activeNsfw = null;
let activeNsfwSexual = null;
let activeNsfwLactation = null;
let activeThermalDefaults = {};
let activeThermalProfile;
let thermalParameterDefaults;
let capturedParameterFiles = null;
let restoredParameterFiles = null;
let parameterFileReference = bodyFileReference;
let appliedOverrideIds = new Set();
let mountedParameterFiles = new Set();

function recordParameterFile(reference) {
  mountedParameterFiles.add(reference);
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Tests whether a value is a number between 0 and 100, inclusive. */
export function isPercent(value) {
  return typeof value === 'number' && value >= 0 && value <= 100;
}

function normalizeProfile(raw) {
  if (raw === undefined || raw === null) return DEFAULT_PROFILE;
  if (!isPlainObject(raw)) {
    throw new Error('Body profile must be a plain object');
  }
  const weightKg = raw.weightKg ?? DEFAULT_PROFILE.weightKg;
  const heightCm = raw.heightCm ?? DEFAULT_PROFILE.heightCm;
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg <= 0) {
    throw new Error('Body profile weightKg must be a positive finite number');
  }
  if (typeof heightCm !== 'number' || !Number.isFinite(heightCm) || heightCm <= 0) {
    throw new Error('Body profile heightCm must be a positive finite number');
  }
  return Object.freeze({ weightKg, heightCm });
}

function normalizeTimezoneOffsetMin(raw) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    throw new Error('Body profile must be a plain object');
  }
  const timezoneOffsetMin = raw.timezoneOffsetMin ?? null;
  if (
    timezoneOffsetMin !== null
    && (
      typeof timezoneOffsetMin !== 'number'
      || !Number.isFinite(timezoneOffsetMin)
      || timezoneOffsetMin < -720
      || timezoneOffsetMin > 840
    )
  ) {
    throw new Error('Body profile timezoneOffsetMin must be null or a finite number in [-720, 840]');
  }
  return timezoneOffsetMin;
}

function normalizeProfileLactating(raw) {
  if (raw === undefined || raw === null) return false;
  if (!isPlainObject(raw)) {
    throw new Error('Body profile must be a plain object');
  }
  const lactating = raw.lactating;
  if (lactating === undefined || lactating === null) return false;
  if (typeof lactating !== 'boolean') {
    throw new Error('Body profile lactating must be a boolean');
  }
  return lactating;
}

function normalizeFavoriteFoodIds(raw) {
  if (raw === undefined || raw === null) return EMPTY_FAVORITE_FOOD_IDS;
  if (!isPlainObject(raw)) {
    throw new Error('Body profile must be a plain object');
  }
  const list = raw.favoriteFoodIds;
  if (list === undefined || list === null) return EMPTY_FAVORITE_FOOD_IDS;
  if (!Array.isArray(list)) {
    throw new Error('Body profile favoriteFoodIds must be an array of catalog item ids or null');
  }
  const deduped = [];
  const seen = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string' || !entry.trim()) {
      throw new Error('Body profile favoriteFoodIds entries must be non-empty string ids');
    }
    const id = entry.trim();
    if (!seen.has(id)) {
      seen.add(id);
      deduped.push(id);
    }
  }
  if (deduped.length > MAX_FAVORITE_FOOD_IDS) {
    throw new Error(`Body profile favoriteFoodIds cannot exceed ${MAX_FAVORITE_FOOD_IDS} unique entries`);
  }
  return Object.freeze(deduped);
}

function normalizeOverrides(raw) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    throw new Error('Body parameters overrides must be a plain object');
  }
  const normalized = Object.create(null);
  for (const [id, value] of Object.entries(raw)) {
    if (!id || (value !== null && (typeof value !== 'number' || !Number.isFinite(value)))) {
      throw new Error(`Parameter override ${id || '<empty>'} must be null or a finite number`);
    }
    normalized[id] = value;
  }
  return Object.freeze(normalized);
}

function normalizeNsfw(raw, label = 'nsfw') {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'boolean') {
    throw new Error(`Body ${label} setting must be a boolean`);
  }
  return raw;
}

/**
 * Configures body profile, sparse overrides, manifest thermal defaults and the
 * NSFW gates for the current worker before organ modules call `loadParameters()`.
 *
 * `nsfwSexual` / `nsfwLactation` are the per-category switches; `nsfw` is the
 * legacy whole-body flag kept as fallback for archives and configs that predate
 * the split. A `null` category getter result means "unconfigured" (bare unit tests).
 */
export function setWorkerParameterConfig({
  profile,
  parameters,
  nsfw,
  nsfwSexual,
  nsfwLactation,
  thermalDefaults = {},
  captureParameterFiles = false,
  parameterFiles = null,
  referenceParameterFile = bodyFileReference,
} = {}) {
  const nextProfile = normalizeProfile(profile);
  const bodyFatPercent = profile?.bodyFatPercent ?? null;
  if (bodyFatPercent !== null && !isPercent(bodyFatPercent)) {
    throw new Error('Body profile bodyFatPercent must be null or a number in [0, 100]');
  }
  activeProfile = nextProfile;
  activeBodyFatPercent = bodyFatPercent;
  activeTimezoneOffsetMin = normalizeTimezoneOffsetMin(profile);
  activeProfileLactating = normalizeProfileLactating(profile);
  activeFavoriteFoodIds = normalizeFavoriteFoodIds(profile);
  activeOverrides = normalizeOverrides(parameters);
  activeNsfw = normalizeNsfw(nsfw);
  activeNsfwSexual = normalizeNsfw(nsfwSexual, 'nsfwSexual');
  activeNsfwLactation = normalizeNsfw(nsfwLactation, 'nsfwLactation');
  activeThermalDefaults = thermalDefaults;
  activeThermalProfile = undefined;
  thermalParameterDefaults = undefined;
  capturedParameterFiles = captureParameterFiles ? new Map() : null;
  restoredParameterFiles = parameterFiles;
  parameterFileReference = referenceParameterFile;
  appliedOverrideIds = new Set();
  mountedParameterFiles = new Set();
}

export function getCapturedParameterFiles() {
  const sourcesById = new Map();
  const files = [];
  for (const [reference, { sourcePath, values }] of capturedParameterFiles) {
    for (const id of Object.keys(values)) {
      const previous = sourcesById.get(id);
      if (previous && previous.sourcePath !== sourcePath) {
        throw new Error(`Parameter ${id} is declared in both ${previous.reference} and ${reference}`);
      }
      sourcesById.set(id, { sourcePath, reference });
    }
    files.push([reference, values]);
  }
  return Object.fromEntries(files);
}

/** Returns the frozen static thermal reference for this worker. */
export function getThermalProfile() {
  thermalParameterDefaults ??= readParameterDefaults(thermalParametersUrl);
  return activeThermalProfile ??= resolveThermalProfile(applyParameterConfig(thermalParameterDefaults));
}

/** Returns the authored thermal baseline before any preset or individual override. */
export function getDefaultCoreBaselineC() {
  thermalParameterDefaults ??= readParameterDefaults(thermalParametersUrl);
  return requireParameter(thermalParameterDefaults, baselineCoreParameterId);
}

/**
 * Returns the legacy whole-body NSFW flag (`null` when unconfigured).
 * @deprecated Use `getNsfwCategorySetting` per category; this legacy alias reads
 * `true` only when either category's dedicated switch is on.
 */
export function getNsfwSetting() {
  return getNsfwSexualSetting() || getNsfwLactationSetting();
}

/** Returns the dedicated `nsfwSexual` switch, falling back to the legacy `nsfw` flag (`null` when unconfigured). */
export function getNsfwSexualSetting() {
  return activeNsfwSexual ?? activeNsfw;
}

/** Returns the dedicated `nsfwLactation` switch, falling back to the legacy `nsfw` flag (`null` when unconfigured). */
export function getNsfwLactationSetting() {
  return activeNsfwLactation ?? activeNsfw;
}

export function getNsfwCategorySetting(category) {
  if (category === 'sexual') return getNsfwSexualSetting();
  if (category === 'lactation') return getNsfwLactationSetting();
  throw new Error(`Unknown nsfw category: ${String(category)}`);
}

/** Returns whether the active body profile presets steady-state lactation (`false` when unset). */
export function getProfileLactating() {
  return activeProfileLactating;
}

/** Returns frozen array of catalog food/drink item ids preferred by this character (empty when unset). */
export function getProfileFavoriteFoodIds() {
  return activeFavoriteFoodIds;
}

/** Returns the frozen body profile (`{ weightKg, heightCm }`) for the active worker. */
export function getBodyProfile() {
  return activeProfile;
}

/** Returns the configured whole-body fat mass percentage, or `null` when unknown. */
export function getProfileBodyFatPercent() {
  return activeBodyFatPercent;
}

/** Returns configured timezone offset in minutes from UTC, or `null` when using local host timezone. */
export function getTimezoneOffsetMin() {
  return activeTimezoneOffsetMin;
}

/** Returns whether an explicit per-body override was provided for `id`. */
export function hasParameterOverride(id) {
  return activeOverrides !== null && Object.hasOwn(activeOverrides, id);
}

/** Returns the explicit per-body override value for `id`, or `undefined` when not overridden. */
export function getParameterOverride(id) {
  return hasParameterOverride(id) ? activeOverrides[id] : undefined;
}

/**
 * Scales a baseline weight-dependent value by `weightKg / 75` unless `parameterId`
 * has an explicit per-body override in the active body checkpoint.
 */
export function scaleByBodyWeight(value, parameterId) {
  const { weightKg } = getBodyProfile();
  if (weightKg === REFERENCE_WEIGHT_KG) return value;
  if (parameterId !== undefined && hasParameterOverride(parameterId)) return value;
  return value * (weightKg / REFERENCE_WEIGHT_KG);
}

/** Returns a numeric per-body override for `id`, or `undefined` if unset/non-numeric. */
export function getNumericParameterOverride(id) {
  const override = getParameterOverride(id);
  return typeof override === 'number' ? override : undefined;
}

/** Returns configured override IDs that no imported heartbeat parameter file applied. */
export function getOverridesMissingFromParameterFiles() {
  if (activeOverrides === null) return [];
  return Object.keys(activeOverrides).filter((id) => !appliedOverrideIds.has(id));
}

/** Returns the parameter file references loaded through `loadParameters()` for this worker. */
export function getMountedParameterFiles() {
  return [...mountedParameterFiles];
}

/** Names the effective source of `id` from a body override or the file that was loaded. */
export function parameterSource(id, parametersUrl) {
  if (hasParameterOverride(id)) return 'body parameter override';
  if (parametersUrl === undefined) return 'no mounted parameter file';
  return parameterFileReference(parametersUrl);
}

/**
 * Applies a hard constraint to an effective parameter value. Unlike the
 * advisory `range` metadata in parameter files, a non-positive value is
 * rejected here so denominators cannot be zero or negative at import time.
 * `parametersUrl` only feeds the diagnostic; it is the file that supplied the
 * effective value.
 */
export function assertPositiveParameter(id, value, parametersUrl) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `Parameter ${id} must be a positive finite number; got ${String(value)} (source: ${parameterSource(id, parametersUrl)})`,
    );
  }
  return value;
}

function readParameterDefaults(parametersUrl) {
  const reference = parameterFileReference(parametersUrl);
  if (restoredParameterFiles !== null) {
    if (!Object.hasOwn(restoredParameterFiles, reference)) {
      throw new Error(`Saved body has no parameter data for ${reference}. Rebuild or migrate its checkpoint.`);
    }
    const restored = restoredParameterFiles[reference];
    recordParameterFile(reference);
    return restored;
  }
  const sourcePath = capturedParameterFiles ? realpathSync(parametersUrl) : parametersUrl;
  const captured = capturedParameterFiles?.get(reference);
  if (captured) {
    if (captured.sourcePath !== sourcePath) {
      throw new Error(`Parameter files ${captured.sourcePath} and ${sourcePath} both resolve to ${reference}`);
    }
    recordParameterFile(reference);
    return captured.values;
  }
  const { schemaVersion, owner, parameters } = JSON.parse(readFileSync(sourcePath, 'utf8'));
  if (schemaVersion !== 1) throw new Error(`Unsupported parameters schemaVersion: ${schemaVersion}`);
  if (typeof owner !== 'string' || !owner) throw new Error('Parameters owner must be a non-empty string');
  if (!Array.isArray(parameters)) throw new Error('parameters must be an array');

  const values = {};
  for (const parameter of parameters) {
    if (typeof parameter?.id !== 'string' || !parameter.id.startsWith(`${owner}.`)) {
      throw new Error(`Parameter id must start with ${owner}.`);
    }
    if (Object.hasOwn(values, parameter.id)) throw new Error(`Duplicate parameter ${parameter.id}`);
    if (parameter.value === undefined) {
      throw new Error(`Parameter ${parameter.id} is missing value`);
    }
    if (typeof parameter.status !== 'string' || !ALLOWED_STATUS_SET.has(parameter.status)) {
      throw new Error(
        `Parameter ${parameter.id}: unsupported status ${String(parameter.status)} (allowed: ${ALLOWED_PARAMETER_STATUSES.join(', ')})`,
      );
    }
    if ((parameter.value === null) !== (parameter.status === 'unset')) {
      throw new Error(`Parameter ${parameter.id}: status unset and value null must match`);
    }
    if (
      SOURCED_STATUS_SET.has(parameter.status)
      && (typeof parameter.source !== 'string' || parameter.source.trim() === '')
    ) {
      throw new Error(`Parameter ${parameter.id}: status ${parameter.status} requires a non-empty source`);
    }
    values[parameter.id] = parameter.value;
  }
  capturedParameterFiles?.set(reference, { sourcePath, values });
  recordParameterFile(reference);
  return values;
}

function applyParameterConfig(defaults) {
  return Object.fromEntries(Object.entries(defaults).map(([id, value]) => {
    const override = getParameterOverride(id);
    if (override !== undefined) appliedOverrideIds.add(id);
    // Null is a missing override only for the four optional thermal boundaries.
    if (isThermalRangeParameter(id)) return [id, override ?? activeThermalDefaults[id] ?? value];
    if (override !== undefined) return [id, override];
    return [id, activeThermalDefaults[id] ?? value];
  }));
}

export function loadParameters(parametersUrl) {
  return applyParameterConfig(readParameterDefaults(parametersUrl));
}

export function requireParameter(values, id) {
  if (!Object.hasOwn(values, id) || values[id] === null || values[id] === undefined) {
    throw new Error(`Parameter ${id} is unset; fill it before running the script`);
  }
  return values[id];
}

/**
 * 可选参数的有限数回退：raw 缺失（null/undefined）时取 fallback，结果非有限数则抛错。
 * 供各器官读取同目录可选参数（旧冻结快照缺键回退语义），与 requireParameter 的必填语义互补。
 * 错误文案与此前各器官内的局部逐字节相同实现一致。
 */
export function finiteParameter(id, raw, fallback) {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}

/** 非有限数回退为 fallback 的数值读取辅助（器官轮初软读用，非参数语义）。 */
export function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 非有限数回退为 0 的数值读取辅助；注意负值原样通过，需要钳制非负的场景不要用。 */
export function finiteOrZero(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
