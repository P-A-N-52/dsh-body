import { assertJsonValue, isPlainObject as isRecord } from '../json-safe.js';

export const DEFAULT_STATE_VERSION = 1;
export const DEFAULT_MODEL_VERSION = '1';

const DISALLOWED_PART_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

function assertPositiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return value;
}

function assertModelVersion(value, label) {
  if (typeof value !== 'string' || !value || value.trim() !== value) {
    throw new Error(`${label} must be a nonempty trimmed string`);
  }
  return value;
}

function assertPartVersionEntry(entry, label) {
  if (!isRecord(entry)) {
    throw new Error(`Invalid ${label}: expected { stateVersion, modelVersion }`);
  }
  for (const key of Object.keys(entry)) {
    if (key !== 'stateVersion' && key !== 'modelVersion') {
      throw new Error(`Invalid ${label}: unknown key "${key}"`);
    }
  }
  const stateVersion = assertPositiveSafeInteger(entry.stateVersion, `${label}.stateVersion`);
  const modelVersion = assertModelVersion(entry.modelVersion, `${label}.modelVersion`);
  return { stateVersion, modelVersion };
}

export function normalizePartVersioning(declaration, partId) {
  const label = `Body module "${partId}"`;
  const stateVersion = declaration?.stateVersion === undefined
    ? DEFAULT_STATE_VERSION
    : assertPositiveSafeInteger(declaration.stateVersion, `${label} stateVersion`);
  const modelVersion = declaration?.modelVersion === undefined
    ? DEFAULT_MODEL_VERSION
    : assertModelVersion(declaration.modelVersion, `${label} modelVersion`);

  const rawMigrations = declaration?.migrations;
  if (rawMigrations !== undefined && !Array.isArray(rawMigrations)) {
    throw new Error(`${label} migrations must be an array`);
  }

  const seenFrom = new Set();
  const migrations = [];
  const migrationSteps = [];
  for (let index = 0; index < (rawMigrations?.length ?? 0); index++) {
    const entry = rawMigrations[index];
    const entryLabel = `${label} migrations[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${entryLabel} must be an object with { from, to, migrate }`);
    }
    const from = assertPositiveSafeInteger(entry.from, `${entryLabel}.from`);
    const to = assertPositiveSafeInteger(entry.to, `${entryLabel}.to`);
    if (to <= from) {
      throw new Error(`${entryLabel}: to (${to}) must be greater than from (${from})`);
    }
    if (to > stateVersion) {
      throw new Error(`${entryLabel}: to (${to}) cannot exceed module stateVersion (${stateVersion})`);
    }
    if (seenFrom.has(from)) {
      throw new Error(`${label} migrations declares duplicate from version ${from}`);
    }
    if (typeof entry.migrate !== 'function') {
      throw new Error(`${entryLabel}.migrate must be a synchronous function`);
    }
    seenFrom.add(from);
    migrations.push({ from, to, migrate: entry.migrate });
    migrationSteps.push({ from, to });
  }

  migrations.sort((left, right) => left.from - right.from);
  migrationSteps.sort((left, right) => left.from - right.from);

  return {
    stateVersion,
    modelVersion,
    migrations,
    migrationSteps,
  };
}

export function assertPartVersions(partVersions, path = 'partVersions') {
  if (partVersions === undefined) return;
  if (!isRecord(partVersions)) {
    throw new Error(`Invalid ${path}: expected a plain object`);
  }
  for (const [partId, entry] of Object.entries(partVersions)) {
    if (!partId || DISALLOWED_PART_KEYS.has(partId)) {
      throw new Error(`Invalid ${path}: disallowed part id "${partId}"`);
    }
    assertPartVersionEntry(entry, `${path}.${partId}`);
  }
  assertJsonValue(partVersions, path);
}

export function getSavedPartVersion(partVersions, partId) {
  if (!isRecord(partVersions) || !Object.hasOwn(partVersions, partId)) {
    return { stateVersion: DEFAULT_STATE_VERSION, modelVersion: DEFAULT_MODEL_VERSION };
  }
  return assertPartVersionEntry(partVersions[partId], `partVersions.${partId}`);
}

export function planPartMigration({ partId, saved, current, statePath = null }) {
  const location = statePath ? ` at ${statePath}` : '';
  let savedEntry;
  try {
    savedEntry = assertPartVersionEntry(saved, `partVersions.${partId}`);
  } catch (error) {
    return {
      ok: false,
      code: 'invalid-saved-version',
      message: error.message,
      missingStep: null,
    };
  }
  const targetStateVersion = assertPositiveSafeInteger(current?.stateVersion ?? DEFAULT_STATE_VERSION, `module "${partId}" stateVersion`);
  const targetModelVersion = assertModelVersion(current?.modelVersion ?? DEFAULT_MODEL_VERSION, `module "${partId}" modelVersion`);

  if (savedEntry.stateVersion > targetStateVersion) {
    return {
      ok: false,
      code: 'unsupported-version',
      message: `Unsupported body part stateVersion for "${partId}"${location}: saved ${savedEntry.stateVersion}, installed ${targetStateVersion}`,
      missingStep: null,
    };
  }

  if (savedEntry.stateVersion === targetStateVersion) {
    if (savedEntry.modelVersion !== targetModelVersion) {
      return {
        ok: false,
        code: 'model-version-mismatch',
        message: `Model version changed for body part "${partId}"${location} without state migration: saved "${savedEntry.modelVersion}", installed "${targetModelVersion}"`,
        missingStep: null,
      };
    }
    return { ok: true, required: false, steps: [] };
  }

  const rawSteps = Array.isArray(current?.migrationSteps)
    ? current.migrationSteps
    : (Array.isArray(current?.migrations) ? current.migrations.map(({ from, to }) => ({ from, to })) : []);
  const byFrom = new Map();
  for (const step of rawSteps) {
    if (Number.isSafeInteger(step?.from) && Number.isSafeInteger(step?.to) && step.to > step.from && step.to <= targetStateVersion) {
      byFrom.set(step.from, step.to);
    }
  }

  const steps = [];
  let cursor = savedEntry.stateVersion;
  const visited = new Set();
  while (cursor < targetStateVersion) {
    if (visited.has(cursor) || !byFrom.has(cursor)) {
      const nextExpected = cursor + 1;
      return {
        ok: false,
        code: 'missing-migration',
        message: `Missing state migration for body part "${partId}"${location}: ${cursor}->${nextExpected} (saved ${savedEntry.stateVersion}, installed ${targetStateVersion})`,
        missingStep: { from: cursor, to: nextExpected },
      };
    }
    visited.add(cursor);
    const next = byFrom.get(cursor);
    steps.push({ from: cursor, to: next });
    cursor = next;
  }

  return { ok: true, required: true, steps };
}

export function migratePartState({
  partId,
  partState,
  savedVersion,
  moduleVersion,
  context = {},
  statePath = null,
}) {
  const plan = planPartMigration({ partId, saved: savedVersion, current: moduleVersion, statePath });
  if (!plan.ok) {
    const error = new Error(plan.message);
    error.code = plan.code;
    throw error;
  }
  if (!plan.required) {
    return {
      partState: structuredClone(partState),
      version: {
        stateVersion: moduleVersion.stateVersion,
        modelVersion: moduleVersion.modelVersion,
      },
      migrated: false,
      steps: [],
    };
  }

  const byFrom = new Map((moduleVersion.migrations ?? []).map((entry) => [entry.from, entry]));
  let currentState = structuredClone(partState);
  const executedSteps = [];

  for (const { from, to } of plan.steps) {
    const step = byFrom.get(from);
    if (!step || step.to !== to || typeof step.migrate !== 'function') {
      throw new Error(`Missing state migration for body part "${partId}": ${from}->${to}`);
    }
    const frozenInput = deepFreeze(structuredClone(currentState));
    const stepContext = deepFreeze(structuredClone({
      partId,
      fromVersion: from,
      toVersion: to,
      savedVersion: {
        stateVersion: savedVersion.stateVersion,
        modelVersion: savedVersion.modelVersion,
      },
      targetVersion: {
        stateVersion: moduleVersion.stateVersion,
        modelVersion: moduleVersion.modelVersion,
      },
      simulatedSeconds: context.simulatedSeconds ?? 0,
      wallTimeMs: context.wallTimeMs ?? 0,
      profile: context.profile ?? null,
      parameters: context.parameters ?? null,
      parameterFiles: context.parameterFiles ?? {},
    }));

    let result;
    try {
      result = step.migrate(frozenInput, stepContext);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Body part "${partId}" migration ${from}->${to} failed: ${reason}`, { cause });
    }

    if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
      throw new Error(`Body part "${partId}" migration ${from}->${to} returned invalid state: async migrations are not supported`);
    }
    if (!isRecord(result)) {
      throw new Error(`Body part "${partId}" migration ${from}->${to} returned invalid state: expected a plain object`);
    }
    let cloned;
    try {
      cloned = structuredClone(result);
      assertJsonValue(cloned, `Body part "${partId}" migration ${from}->${to}`);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Body part "${partId}" migration ${from}->${to} returned invalid state: ${reason}`, { cause });
    }
    currentState = cloned;
    executedSteps.push(`${from}->${to}`);
  }

  return {
    partState: currentState,
    version: {
      stateVersion: moduleVersion.stateVersion,
      modelVersion: moduleVersion.modelVersion,
    },
    migrated: true,
    steps: executedSteps,
  };
}

export function buildPartVersions({
  mounted = [],
  frozenPartIds = [],
  savedPartVersions = null,
}) {
  const entries = new Map();
  for (const mod of mounted) {
    entries.set(mod.id, {
      stateVersion: mod.stateVersion ?? DEFAULT_STATE_VERSION,
      modelVersion: mod.modelVersion ?? DEFAULT_MODEL_VERSION,
    });
  }
  for (const partId of frozenPartIds) {
    if (!partId || DISALLOWED_PART_KEYS.has(partId) || entries.has(partId)) continue;
    entries.set(partId, getSavedPartVersion(savedPartVersions, partId));
  }
  const sorted = [...entries.entries()].sort(([left], [right]) => left.localeCompare(right));
  const result = {};
  for (const [partId, version] of sorted) {
    Object.defineProperty(result, partId, {
      value: version,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export function carryPartVersions({
  previousPartVersions = null,
  existingPartIds = [],
  mounted = [],
  activePartIds = [],
  retiredPartIds = [],
}) {
  const existingSet = new Set(existingPartIds);
  const mountedById = new Map(mounted.map((mod) => [mod.id, mod]));
  const keepIds = new Set([...activePartIds, ...retiredPartIds]);
  const entries = [];

  for (const partId of [...keepIds].sort()) {
    if (!partId || DISALLOWED_PART_KEYS.has(partId)) continue;
    if (existingSet.has(partId)) {
      entries.push([partId, getSavedPartVersion(previousPartVersions, partId)]);
    } else if (mountedById.has(partId)) {
      const mod = mountedById.get(partId);
      entries.push([partId, {
        stateVersion: mod.stateVersion ?? DEFAULT_STATE_VERSION,
        modelVersion: mod.modelVersion ?? DEFAULT_MODEL_VERSION,
      }]);
    } else {
      entries.push([partId, getSavedPartVersion(previousPartVersions, partId)]);
    }
  }

  const result = {};
  for (const [partId, version] of entries) {
    Object.defineProperty(result, partId, {
      value: version,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export function preflightFrozenCompatibility({
  savedParameterFiles = {},
  currentParameterFiles = {},
  savedPartVersions = undefined,
  savedPartIds = undefined,
  currentModules = [],
} = {}) {
  const blockers = [];
  const warnings = [];
  const parameterFiles = [];
  const missingParameterIds = {};

  const savedFilesMap = isRecord(savedParameterFiles) ? savedParameterFiles : {};
  const currentFilesMap = isRecord(currentParameterFiles) ? currentParameterFiles : {};
  const allRefs = [...new Set([...Object.keys(savedFilesMap), ...Object.keys(currentFilesMap)])].sort();

  for (const reference of allRefs) {
    const hasSaved = Object.hasOwn(savedFilesMap, reference);
    const hasCurrent = Object.hasOwn(currentFilesMap, reference);
    const savedKeys = hasSaved && isRecord(savedFilesMap[reference]) ? Object.keys(savedFilesMap[reference]).sort() : [];
    const currentKeys = hasCurrent && isRecord(currentFilesMap[reference]) ? Object.keys(currentFilesMap[reference]).sort() : [];

    if (hasCurrent && !hasSaved) {
      parameterFiles.push({
        reference,
        status: 'current-only',
        missingParameterIds: currentKeys,
        extraParameterIds: [],
        savedCount: 0,
        currentCount: currentKeys.length,
      });
      if (currentKeys.length > 0) missingParameterIds[reference] = [...currentKeys];
      blockers.push({
        code: 'missing-parameter-file',
        reference,
        parameterIds: [...currentKeys],
        message: `Frozen checkpoint is missing parameter file "${reference}" (${currentKeys.length} parameter(s))`,
      });
      continue;
    }

    if (hasSaved && !hasCurrent) {
      parameterFiles.push({
        reference,
        status: 'saved-only',
        missingParameterIds: [],
        extraParameterIds: savedKeys,
        savedCount: savedKeys.length,
        currentCount: 0,
      });
      warnings.push({
        code: 'extra-parameter-file',
        reference,
        message: `Frozen checkpoint retains unmounted parameter file "${reference}" (${savedKeys.length} parameter(s))`,
      });
      continue;
    }

    const savedSet = new Set(savedKeys);
    const currentSet = new Set(currentKeys);
    const missing = currentKeys.filter((id) => !savedSet.has(id));
    const extra = savedKeys.filter((id) => !currentSet.has(id));
    parameterFiles.push({
      reference,
      status: 'matched',
      missingParameterIds: missing,
      extraParameterIds: extra,
      savedCount: savedKeys.length,
      currentCount: currentKeys.length,
    });
    if (missing.length > 0) {
      missingParameterIds[reference] = missing;
      blockers.push({
        code: 'missing-parameter-id',
        reference,
        parameterIds: missing,
        message: `Frozen parameter file "${reference}" is missing parameter ID(s): ${missing.join(', ')}`,
      });
    }
    if (extra.length > 0) {
      warnings.push({
        code: 'extra-parameter-id',
        reference,
        message: `Frozen parameter file "${reference}" has extra parameter ID(s) not in current file: ${extra.join(', ')}`,
      });
    }
  }

  const savedPartSet = savedPartIds === undefined
    ? null
    : new Set(savedPartIds);
  const versionDiffs = [];
  const requiredMigrations = [];

  for (const mod of currentModules) {
    const partId = mod.id;
    const current = {
      stateVersion: mod.stateVersion ?? DEFAULT_STATE_VERSION,
      modelVersion: mod.modelVersion ?? DEFAULT_MODEL_VERSION,
    };
    const isExistingPart = savedPartSet === null
      ? (isRecord(savedPartVersions) && Object.hasOwn(savedPartVersions, partId))
      : savedPartSet.has(partId);

    if (!isExistingPart) {
      versionDiffs.push({
        partId,
        saved: null,
        current,
        status: 'new-part',
        requiredSteps: [],
        missingStep: null,
      });
      continue;
    }

    let saved;
    try {
      saved = getSavedPartVersion(savedPartVersions, partId);
    } catch (error) {
      versionDiffs.push({
        partId,
        saved: null,
        current,
        status: 'blocked',
        requiredSteps: [],
        missingStep: null,
      });
      blockers.push({
        code: 'invalid-saved-version',
        partId,
        message: error.message,
      });
      continue;
    }

    const plan = planPartMigration({ partId, saved, current: mod });
    if (!plan.ok) {
      versionDiffs.push({
        partId,
        saved,
        current,
        status: 'blocked',
        requiredSteps: [],
        missingStep: plan.missingStep ?? null,
      });
      blockers.push({
        code: plan.code,
        partId,
        message: plan.message,
      });
      continue;
    }

    if (plan.required) {
      const requiredSteps = plan.steps.map(({ from, to }) => `${from}->${to}`);
      versionDiffs.push({
        partId,
        saved,
        current,
        status: 'migration-required',
        requiredSteps,
        missingStep: null,
      });
      requiredMigrations.push({
        partId,
        from: saved.stateVersion,
        to: current.stateVersion,
        steps: requiredSteps,
        saved,
        current,
      });
    } else {
      versionDiffs.push({
        partId,
        saved,
        current,
        status: 'same',
        requiredSteps: [],
        missingStep: null,
      });
    }
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    parameterFiles,
    missingParameterIds,
    versionDiffs,
    requiredMigrations,
  };
}
