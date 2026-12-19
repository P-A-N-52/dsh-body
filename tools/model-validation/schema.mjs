/*
 * 基准注册表、数据集、case、场景、开发拟合规格与独立验证计划的严格 schema 校验。
 * 所有层采用显式键白名单（防 dsh-ny2 类静默丢键），所有错误带具体 JSON 路径。
 */
import { existsSync, readFileSync } from 'node:fs';
import { isPlainObject as isRecord } from '../../json-safe.js';
import { splitTwoPartRef } from './replay-manifest.mjs';
import { resolveRepoRelativePath } from './version.mjs';

const VALID_SPLITS = new Set(['development', 'independent_validation']);
const VALID_STATISTICS = new Set(['mean', 'median']);
const VALID_UNCERTAINTY_TYPES = new Set(['sd', 'sem', 'iqr', 'none', 'unknown']);
const VALID_OBJECTIVES = new Set(['rmse', 'mae']);
const NON_OPTIMIZABLE_STATUSES = new Set(['policy', 'validated', 'unset']);

function assertPlainObject(value, path) {
  if (!isRecord(value)) {
    throw new Error(`${path}: must be a plain object`);
  }
}

function assertExactKeys(obj, allowedKeys, requiredKeys, path) {
  assertPlainObject(obj, path);
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${path}.${key}: unknown key (allowed: ${allowedKeys.join(', ')})`);
    }
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(obj, key)) {
      throw new Error(`${path}.${key}: missing required key`);
    }
  }
}

function assertNonEmptyString(value, path) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${path}: must be a non-empty string`);
  }
}

function assertFiniteNumber(value, path) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${path}: must be a finite number`);
  }
}

function assertPositiveInt(value, path) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`${path}: must be a positive integer`);
  }
}

function assertNonNegativeInt(value, path) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${path}: must be a non-negative integer`);
  }
}

function assertSchemaVersionOne(value, path) {
  if (value !== 1) {
    throw new Error(`${path}.schemaVersion: must be 1, got ${String(value)}`);
  }
}

export function readStrictJson(absPath, label) {
  if (!existsSync(absPath)) {
    throw new Error(`${label}: file not found (${absPath})`);
  }
  try {
    return JSON.parse(readFileSync(absPath, 'utf8'));
  } catch (error) {
    throw new Error(`${label}: invalid JSON (${error.message})`);
  }
}

export function validateBenchmarkIndex(raw, { repoRoot }) {
  assertExactKeys(
    raw,
    ['schemaVersion', 'datasets', 'cases', 'fits', 'plans'],
    ['schemaVersion', 'datasets', 'cases', 'fits', 'plans'],
    '$',
  );
  assertSchemaVersionOne(raw.schemaVersion, '$');

  const validateRegistryArray = (arr, section, allowedSplitCheck = false) => {
    if (!Array.isArray(arr)) {
      throw new Error(`$.${section}: must be an array`);
    }
    const seenIds = new Set();
    const seenPaths = new Set();
    const out = [];
    for (let i = 0; i < arr.length; i += 1) {
      const item = arr[i];
      const itemPath = `$.${section}[${i}]`;
      assertExactKeys(item, ['id', 'path'], ['id', 'path'], itemPath);
      assertNonEmptyString(item.id, `${itemPath}.id`);
      assertNonEmptyString(item.path, `${itemPath}.path`);
      if (seenIds.has(item.id)) {
        throw new Error(`${itemPath}.id: duplicate id "${item.id}"`);
      }
      const resolved = resolveRepoRelativePath(repoRoot, item.path, `${itemPath}.path`);
      if (seenPaths.has(resolved.relPath)) {
        throw new Error(`${itemPath}.path: duplicate path "${resolved.relPath}"`);
      }
      if (!existsSync(resolved.absPath)) {
        throw new Error(`${itemPath}.path: file not found "${resolved.relPath}"`);
      }
      if (allowedSplitCheck) {
        const inDev = resolved.relPath.startsWith('benchmarks/datasets/development/');
        const inInd = resolved.relPath.startsWith('benchmarks/datasets/independent_validation/');
        if (!inDev && !inInd) {
          throw new Error(
            `${itemPath}.path: dataset must live under benchmarks/datasets/development/ or benchmarks/datasets/independent_validation/`,
          );
        }
      }
      seenIds.add(item.id);
      seenPaths.add(resolved.relPath);
      out.push({ id: item.id, relPath: resolved.relPath, absPath: resolved.absPath });
    }
    return out;
  };

  return {
    schemaVersion: 1,
    datasets: validateRegistryArray(raw.datasets, 'datasets', true),
    cases: validateRegistryArray(raw.cases, 'cases'),
    fits: validateRegistryArray(raw.fits, 'fits'),
    plans: validateRegistryArray(raw.plans, 'plans'),
  };
}

export function validateUncertainty(raw, path, { isMissing }) {
  assertPlainObject(raw, path);
  if (!Object.hasOwn(raw, 'type') || !VALID_UNCERTAINTY_TYPES.has(raw.type)) {
    throw new Error(`${path}.type: must be one of ${[...VALID_UNCERTAINTY_TYPES].join(', ')}`);
  }
  if (isMissing && raw.type !== 'unknown') {
    throw new Error(`${path}.type: missing observation must use uncertainty.type "unknown"`);
  }
  if (raw.type === 'sd' || raw.type === 'sem') {
    assertExactKeys(raw, ['type', 'value'], ['type', 'value'], path);
    assertFiniteNumber(raw.value, `${path}.value`);
    if (raw.value < 0) {
      throw new Error(`${path}.value: must be non-negative`);
    }
    return;
  }
  if (raw.type === 'iqr') {
    assertExactKeys(raw, ['type', 'lower', 'upper'], ['type', 'lower', 'upper'], path);
    assertFiniteNumber(raw.lower, `${path}.lower`);
    assertFiniteNumber(raw.upper, `${path}.upper`);
    if (raw.lower > raw.upper) {
      throw new Error(`${path}: iqr lower (${raw.lower}) cannot exceed upper (${raw.upper})`);
    }
    return;
  }
  assertExactKeys(raw, ['type'], ['type'], path);
}

export function validateDataset(raw, { expectedId, relPath, sourceIndexById, repoRoot }) {
  assertExactKeys(
    raw,
    ['schemaVersion', 'id', 'title', 'split', 'source', 'series', 'note'],
    ['schemaVersion', 'id', 'title', 'split', 'source', 'series'],
    '$',
  );
  assertSchemaVersionOne(raw.schemaVersion, '$');
  assertNonEmptyString(raw.id, '$.id');
  if (expectedId !== undefined && raw.id !== expectedId) {
    throw new Error(`$.id: expected "${expectedId}" to match registry id, got "${raw.id}"`);
  }
  assertNonEmptyString(raw.title, '$.title');
  if (!VALID_SPLITS.has(raw.split)) {
    throw new Error(`$.split: must be one of ${[...VALID_SPLITS].join(', ')}`);
  }
  if (relPath) {
    const dirMatchesDev = relPath.startsWith('benchmarks/datasets/development/');
    const dirMatchesInd = relPath.startsWith('benchmarks/datasets/independent_validation/');
    if (raw.split === 'development' && !dirMatchesDev) {
      throw new Error(`$.split: "development" dataset must reside in benchmarks/datasets/development/ (got "${relPath}")`);
    }
    if (raw.split === 'independent_validation' && !dirMatchesInd) {
      throw new Error(`$.split: "independent_validation" dataset must reside in benchmarks/datasets/independent_validation/ (got "${relPath}")`);
    }
  }
  if (raw.note !== undefined) {
    assertNonEmptyString(raw.note, '$.note');
  }

  assertExactKeys(
    raw.source,
    [
      'sourceId',
      'notePath',
      'useStatus',
      'blinding',
      'population',
      'cohortId',
      'conditions',
      'stimulus',
      'measurement',
      'timeOrigin',
      'timeOriginLocator',
      'premealBaselineNote',
    ],
    [
      'sourceId',
      'notePath',
      'useStatus',
      'blinding',
      'population',
      'cohortId',
      'conditions',
      'stimulus',
      'measurement',
      'timeOrigin',
      'timeOriginLocator',
    ],
    '$.source',
  );
  for (const field of [
    'sourceId',
    'notePath',
    'useStatus',
    'blinding',
    'population',
    'cohortId',
    'conditions',
    'stimulus',
    'measurement',
    'timeOrigin',
    'timeOriginLocator',
  ]) {
    assertNonEmptyString(raw.source[field], `$.source.${field}`);
  }
  if (raw.source.premealBaselineNote !== undefined) {
    assertNonEmptyString(raw.source.premealBaselineNote, '$.source.premealBaselineNote');
  }

  const noteResolved = resolveRepoRelativePath(repoRoot, raw.source.notePath, '$.source.notePath');
  if (!existsSync(noteResolved.absPath)) {
    throw new Error(`$.source.notePath: evidence note not found ("${noteResolved.relPath}")`);
  }

  if (sourceIndexById) {
    const indexRow = sourceIndexById.get(raw.source.sourceId);
    if (!indexRow) {
      throw new Error(`$.source.sourceId: "${raw.source.sourceId}" is not registered in source-index.csv`);
    }
    if (indexRow.use_status !== raw.source.useStatus) {
      throw new Error(
        `$.source.useStatus: "${raw.source.useStatus}" does not match source-index.csv "${indexRow.use_status}" for ${raw.source.sourceId}`,
      );
    }
    if (indexRow.blinding !== raw.source.blinding) {
      throw new Error(
        `$.source.blinding: "${raw.source.blinding}" does not match source-index.csv "${indexRow.blinding}" for ${raw.source.sourceId}`,
      );
    }
    if (indexRow.note_path !== noteResolved.relPath) {
      throw new Error(
        `$.source.notePath: "${noteResolved.relPath}" does not match source-index.csv "${indexRow.note_path}" for ${raw.source.sourceId}`,
      );
    }
    if (indexRow.cohort_id !== raw.source.cohortId) {
      throw new Error(
        `$.source.cohortId: "${raw.source.cohortId}" does not match source-index.csv "${indexRow.cohort_id}" for ${raw.source.sourceId}`,
      );
    }
  }

  if (raw.split === 'independent_validation' && raw.source.blinding === 'results_seen') {
    throw new Error(
      `$.split: independent_validation dataset "${raw.id}" cannot use a results_seen source (${raw.source.sourceId})`,
    );
  }
  if (raw.split === 'independent_validation' && raw.source.useStatus !== 'independent') {
    throw new Error(
      `$.split: independent_validation dataset "${raw.id}" requires source.useStatus="independent" (got "${raw.source.useStatus}")`,
    );
  }

  if (!Array.isArray(raw.series) || raw.series.length === 0) {
    throw new Error('$.series: must be a non-empty array');
  }
  const seenSignals = new Set();
  for (let sIdx = 0; sIdx < raw.series.length; sIdx += 1) {
    const series = raw.series[sIdx];
    const sPath = `$.series[${sIdx}]`;
    assertExactKeys(series, ['signal', 'unit', 'points'], ['signal', 'unit', 'points'], sPath);
    splitTwoPartRef(series.signal, `${sPath}.signal`);
    if (seenSignals.has(series.signal)) {
      throw new Error(`${sPath}.signal: duplicate signal "${series.signal}"`);
    }
    seenSignals.add(series.signal);
    assertNonEmptyString(series.unit, `${sPath}.unit`);
    if (!Array.isArray(series.points) || series.points.length === 0) {
      throw new Error(`${sPath}.points: must be a non-empty array`);
    }
    const seenTimes = new Set();
    for (let pIdx = 0; pIdx < series.points.length; pIdx += 1) {
      const point = series.points[pIdx];
      const pPath = `${sPath}.points[${pIdx}]`;
      assertExactKeys(
        point,
        ['timeMin', 'n', 'statistic', 'value', 'uncertainty', 'missingReason'],
        ['timeMin', 'n', 'statistic', 'value', 'uncertainty'],
        pPath,
      );
      assertFiniteNumber(point.timeMin, `${pPath}.timeMin`);
      if (seenTimes.has(point.timeMin)) {
        throw new Error(`${pPath}.timeMin: duplicate timeMin ${point.timeMin}`);
      }
      seenTimes.add(point.timeMin);

      const isMissing = point.value === null;
      if (isMissing) {
        if (point.n !== null) {
          throw new Error(`${pPath}.n: missing observation must have n=null`);
        }
        if (point.statistic !== null) {
          throw new Error(`${pPath}.statistic: missing observation must have statistic=null`);
        }
        assertNonEmptyString(point.missingReason, `${pPath}.missingReason`);
      } else {
        assertFiniteNumber(point.value, `${pPath}.value`);
        if (point.n !== null) {
          assertPositiveInt(point.n, `${pPath}.n`);
        }
        if (!VALID_STATISTICS.has(point.statistic)) {
          throw new Error(`${pPath}.statistic: must be one of ${[...VALID_STATISTICS].join(', ')}`);
        }
        if (point.missingReason !== undefined) {
          throw new Error(`${pPath}.missingReason: only allowed when value is null`);
        }
      }
      validateUncertainty(point.uncertainty, `${pPath}.uncertainty`, { isMissing });
    }
  }

  return raw;
}

export function validateScenarioStrict(raw, path = '$') {
  assertExactKeys(
    raw,
    ['id', 'source', 'protocol', 'baseline', 'observe', 'expected', 'startTime', 'timezone', 'profile', 'parameters', 'note'],
    ['id', 'protocol', 'observe'],
    path,
  );
  assertNonEmptyString(raw.id, `${path}.id`);
  if (raw.source !== undefined && raw.source !== null) {
    assertNonEmptyString(raw.source, `${path}.source`);
  }
  assertExactKeys(raw.protocol, ['actions'], ['actions'], `${path}.protocol`);
  if (!Array.isArray(raw.protocol.actions)) {
    throw new Error(`${path}.protocol.actions: must be an array`);
  }
  assertExactKeys(
    raw.observe,
    ['atMin', 'postMealMin', 'signals'],
    ['signals'],
    `${path}.observe`,
  );
  if (!Array.isArray(raw.observe.signals) || raw.observe.signals.length === 0) {
    throw new Error(`${path}.observe.signals: must be a non-empty array`);
  }
  for (let i = 0; i < raw.observe.signals.length; i += 1) {
    splitTwoPartRef(raw.observe.signals[i], `${path}.observe.signals[${i}]`);
  }
  for (const key of ['atMin', 'postMealMin']) {
    if (raw.observe[key] !== undefined) {
      if (!Array.isArray(raw.observe[key])) {
        throw new Error(`${path}.observe.${key}: must be an array`);
      }
      for (let i = 0; i < raw.observe[key].length; i += 1) {
        assertNonNegativeInt(raw.observe[key][i], `${path}.observe.${key}[${i}]`);
      }
    }
  }
  if (raw.observe.atMin === undefined && raw.observe.postMealMin === undefined) {
    throw new Error(`${path}.observe: must specify atMin or postMealMin`);
  }
  if (raw.baseline !== undefined && raw.baseline !== null) {
    assertPlainObject(raw.baseline, `${path}.baseline`);
    for (const [k, v] of Object.entries(raw.baseline)) {
      splitTwoPartRef(k, `${path}.baseline.${k}`);
      if (v === undefined) throw new Error(`${path}.baseline.${k}: must not be undefined`);
    }
  }
  if (raw.expected !== undefined) {
    assertPlainObject(raw.expected, `${path}.expected`);
    for (const [sig, arr] of Object.entries(raw.expected)) {
      splitTwoPartRef(sig, `${path}.expected.${sig}`);
      if (!Array.isArray(arr)) {
        throw new Error(`${path}.expected.${sig}: must be an array`);
      }
    }
  }
  return raw;
}

export function validateCase(raw, { expectedId, datasetsById, repoRoot }) {
  assertExactKeys(
    raw,
    ['schemaVersion', 'id', 'datasetId', 'scenarioPath', 'manifestPath', 'mergeNsfw', 'signals', 'timeMap', 'note'],
    ['schemaVersion', 'id', 'datasetId', 'scenarioPath', 'manifestPath', 'mergeNsfw', 'signals', 'timeMap'],
    '$',
  );
  assertSchemaVersionOne(raw.schemaVersion, '$');
  assertNonEmptyString(raw.id, '$.id');
  if (expectedId !== undefined && raw.id !== expectedId) {
    throw new Error(`$.id: expected "${expectedId}" to match registry id, got "${raw.id}"`);
  }
  assertNonEmptyString(raw.datasetId, '$.datasetId');
  const datasetEntry = datasetsById.get(raw.datasetId);
  if (!datasetEntry) {
    throw new Error(`$.datasetId: unknown dataset "${raw.datasetId}"`);
  }
  const scenarioResolved = resolveRepoRelativePath(repoRoot, raw.scenarioPath, '$.scenarioPath');
  const manifestResolved = resolveRepoRelativePath(repoRoot, raw.manifestPath, '$.manifestPath');
  if (!existsSync(scenarioResolved.absPath)) {
    throw new Error(`$.scenarioPath: file not found "${scenarioResolved.relPath}"`);
  }
  if (!existsSync(manifestResolved.absPath)) {
    throw new Error(`$.manifestPath: file not found "${manifestResolved.relPath}"`);
  }
  if (typeof raw.mergeNsfw !== 'boolean') {
    throw new Error('$.mergeNsfw: must be a boolean');
  }
  if (!Array.isArray(raw.signals) || raw.signals.length === 0) {
    throw new Error('$.signals: must be a non-empty array');
  }
  const seenSignals = new Set();
  for (let i = 0; i < raw.signals.length; i += 1) {
    splitTwoPartRef(raw.signals[i], `$.signals[${i}]`);
    if (seenSignals.has(raw.signals[i])) {
      throw new Error(`$.signals[${i}]: duplicate signal "${raw.signals[i]}"`);
    }
    seenSignals.add(raw.signals[i]);
  }
  if (!Array.isArray(raw.timeMap) || raw.timeMap.length === 0) {
    throw new Error('$.timeMap: must be a non-empty array');
  }

  const dataTimes = new Set();
  const simTimes = new Set();
  for (let i = 0; i < raw.timeMap.length; i += 1) {
    const entry = raw.timeMap[i];
    const tPath = `$.timeMap[${i}]`;
    assertExactKeys(entry, ['dataTimeMin', 'simMin'], ['dataTimeMin', 'simMin'], tPath);
    assertFiniteNumber(entry.dataTimeMin, `${tPath}.dataTimeMin`);
    assertNonNegativeInt(entry.simMin, `${tPath}.simMin`);
    if (dataTimes.has(entry.dataTimeMin)) {
      throw new Error(`${tPath}.dataTimeMin: duplicate dataTimeMin ${entry.dataTimeMin}`);
    }
    if (simTimes.has(entry.simMin)) {
      throw new Error(`${tPath}.simMin: duplicate simMin ${entry.simMin}`);
    }
    dataTimes.add(entry.dataTimeMin);
    simTimes.add(entry.simMin);
  }
  if (raw.note !== undefined) {
    assertNonEmptyString(raw.note, '$.note');
  }

  const scenario = validateScenarioStrict(readStrictJson(scenarioResolved.absPath, `scenario ${scenarioResolved.relPath}`), '$.scenario');

  // 核对场景 source（如存在）与数据集一致
  if (scenario.source !== undefined && scenario.source !== null && scenario.source !== datasetEntry.data.source.sourceId) {
    throw new Error(
      `$.scenarioPath: scenario source "${scenario.source}" disagrees with dataset source "${datasetEntry.data.source.sourceId}"`,
    );
  }

  // 核对数据集每条序列都在 case.signals 中，且每个观测时点都有显式 timeMap
  const datasetSignals = new Set();
  for (const series of datasetEntry.data.series) {
    datasetSignals.add(series.signal);
    if (!seenSignals.has(series.signal)) {
      throw new Error(`$.signals: missing dataset signal "${series.signal}"`);
    }
    for (const point of series.points) {
      if (!dataTimes.has(point.timeMin)) {
        throw new Error(`$.timeMap: missing explicit mapping for dataset timeMin=${point.timeMin}`);
      }
    }
  }

  // 核对 scenario.observe 不被静默忽略
  for (const sig of scenario.observe.signals) {
    if (!seenSignals.has(sig)) {
      throw new Error(`$.signals: scenario.observe.signals includes "${sig}" not declared in case.signals`);
    }
  }
  const scenarioObserveTimes = [
    ...(scenario.observe.atMin ?? []),
    ...(scenario.observe.postMealMin ?? []),
  ];
  for (const t of scenarioObserveTimes) {
    if (!dataTimes.has(t)) {
      throw new Error(`$.timeMap: scenario.observe time ${t} is not mapped in case.timeMap`);
    }
  }

  // 核对旧场景 expected 与数据集观测值严格一致（不允许漂移）
  if (scenario.expected) {
    const seriesBySignal = new Map(datasetEntry.data.series.map((s) => [s.signal, s]));
    for (const [sig, expectedValues] of Object.entries(scenario.expected)) {
      const series = seriesBySignal.get(sig);
      if (!series) {
        throw new Error(`$.scenario.expected.${sig}: signal is not present in dataset "${raw.datasetId}"`);
      }
      if (expectedValues.length !== series.points.length) {
        throw new Error(
          `$.scenario.expected.${sig}: length ${expectedValues.length} disagrees with dataset points length ${series.points.length}`,
        );
      }
      for (let i = 0; i < expectedValues.length; i += 1) {
        if (expectedValues[i] !== series.points[i].value) {
          throw new Error(
            `$.scenario.expected.${sig}[${i}]: scenario expected ${String(expectedValues[i])} disagrees with dataset value ${String(series.points[i].value)}`,
          );
        }
      }
    }
  }

  return {
    data: raw,
    scenario,
    scenarioRelPath: scenarioResolved.relPath,
    manifestRelPath: manifestResolved.relPath,
    manifestAbsPath: manifestResolved.absPath,
  };
}

export function validateFitSpec(raw, { expectedId, casesById, datasetsById, parameterCatalog }) {
  assertExactKeys(
    raw,
    ['schemaVersion', 'id', 'caseId', 'datasetId', 'targetSignal', 'objective', 'maxEvaluations', 'maxRounds', 'parameters', 'note'],
    ['schemaVersion', 'id', 'caseId', 'datasetId', 'targetSignal', 'objective', 'maxEvaluations', 'maxRounds', 'parameters'],
    '$',
  );
  assertSchemaVersionOne(raw.schemaVersion, '$');
  assertNonEmptyString(raw.id, '$.id');
  if (expectedId !== undefined && raw.id !== expectedId) {
    throw new Error(`$.id: expected "${expectedId}" to match registry id, got "${raw.id}"`);
  }
  const caseEntry = casesById.get(raw.caseId);
  if (!caseEntry) {
    throw new Error(`$.caseId: unknown case "${raw.caseId}"`);
  }
  const datasetEntry = datasetsById.get(raw.datasetId);
  if (!datasetEntry) {
    throw new Error(`$.datasetId: unknown dataset "${raw.datasetId}"`);
  }
  if (caseEntry.data.datasetId !== raw.datasetId) {
    throw new Error(`$.datasetId: case "${raw.caseId}" binds dataset "${caseEntry.data.datasetId}", got "${raw.datasetId}"`);
  }
  if (datasetEntry.data.split !== 'development') {
    throw new Error(
      `$.datasetId: fit specification "${raw.id}" must only use a "development" dataset, refused split="${datasetEntry.data.split}"`,
    );
  }
  splitTwoPartRef(raw.targetSignal, '$.targetSignal');
  if (!datasetEntry.data.series.some((s) => s.signal === raw.targetSignal)) {
    throw new Error(`$.targetSignal: "${raw.targetSignal}" not found in dataset "${raw.datasetId}"`);
  }
  if (!VALID_OBJECTIVES.has(raw.objective)) {
    throw new Error(`$.objective: must be one of ${[...VALID_OBJECTIVES].join(', ')}`);
  }
  assertPositiveInt(raw.maxEvaluations, '$.maxEvaluations');
  assertPositiveInt(raw.maxRounds, '$.maxRounds');
  if (!Array.isArray(raw.parameters) || raw.parameters.length === 0) {
    throw new Error('$.parameters: must be a non-empty array');
  }

  const seenParamIds = new Set();
  for (let i = 0; i < raw.parameters.length; i += 1) {
    const param = raw.parameters[i];
    const pPath = `$.parameters[${i}]`;
    assertExactKeys(param, ['id', 'unit', 'candidates'], ['id', 'unit', 'candidates'], pPath);
    assertNonEmptyString(param.id, `${pPath}.id`);
    if (seenParamIds.has(param.id)) {
      throw new Error(`${pPath}.id: duplicate parameter "${param.id}"`);
    }
    seenParamIds.add(param.id);
    assertNonEmptyString(param.unit, `${pPath}.unit`);
    if (!Array.isArray(param.candidates) || param.candidates.length === 0) {
      throw new Error(`${pPath}.candidates: must be a non-empty array`);
    }

    const meta = parameterCatalog.byId.get(param.id);
    if (!meta) {
      throw new Error(`${pPath}.id: parameter "${param.id}" does not exist in repository parameter catalog`);
    }
    if (NON_OPTIMIZABLE_STATUSES.has(meta.status)) {
      throw new Error(
        `${pPath}.id: parameter "${param.id}" has status "${meta.status}" and cannot be optimized`,
      );
    }
    if (meta.unit !== param.unit) {
      throw new Error(
        `${pPath}.unit: declared "${param.unit}" disagrees with parameter catalog unit "${String(meta.unit)}"`,
      );
    }

    const seenCandidates = new Set();
    for (let cIdx = 0; cIdx < param.candidates.length; cIdx += 1) {
      const value = param.candidates[cIdx];
      const cPath = `${pPath}.candidates[${cIdx}]`;
      assertFiniteNumber(value, cPath);
      if (seenCandidates.has(value)) {
        throw new Error(`${cPath}: duplicate candidate value ${value}`);
      }
      seenCandidates.add(value);
      if (Array.isArray(meta.range) && meta.range.length === 2) {
        const [min, max] = meta.range;
        if (typeof min === 'number' && value < min) {
          throw new Error(`${cPath}: candidate ${value} is below declared range min ${min}`);
        }
        if (typeof max === 'number' && value > max) {
          throw new Error(`${cPath}: candidate ${value} exceeds declared range max ${max}`);
        }
      }
    }
  }

  // 预算上限按最坏情况（基线 1 次 + 每轮每参数全部候选值）静态预检，禁止中途静默截断
  const perRoundWorstCase = raw.parameters.reduce((sum, p) => sum + p.candidates.length, 0);
  const worstCaseEvals = 1 + raw.maxRounds * perRoundWorstCase;
  if (worstCaseEvals > raw.maxEvaluations) {
    throw new Error(
      `$.maxEvaluations: budget ${raw.maxEvaluations} is smaller than worst-case evaluations ${worstCaseEvals} (1 + ${raw.maxRounds} rounds * ${perRoundWorstCase} candidates); raise maxEvaluations or shrink search grid instead of truncating`,
    );
  }
  if (raw.note !== undefined) {
    assertNonEmptyString(raw.note, '$.note');
  }

  return raw;
}

export function validateValidationPlan(raw, { expectedId, casesById, datasetsById }) {
  assertExactKeys(
    raw,
    [
      'schemaVersion',
      'id',
      'caseId',
      'datasetId',
      'targetSignal',
      'candidate',
      'trainingDatasetIds',
      'pinnedVersions',
      'rules',
      'note',
    ],
    [
      'schemaVersion',
      'id',
      'caseId',
      'datasetId',
      'targetSignal',
      'candidate',
      'trainingDatasetIds',
      'pinnedVersions',
      'rules',
    ],
    '$',
  );
  assertSchemaVersionOne(raw.schemaVersion, '$');
  assertNonEmptyString(raw.id, '$.id');
  if (expectedId !== undefined && raw.id !== expectedId) {
    throw new Error(`$.id: expected "${expectedId}" to match registry id, got "${raw.id}"`);
  }
  const caseEntry = casesById.get(raw.caseId);
  if (!caseEntry) {
    throw new Error(`$.caseId: unknown case "${raw.caseId}"`);
  }
  const datasetEntry = datasetsById.get(raw.datasetId);
  if (!datasetEntry) {
    throw new Error(`$.datasetId: unknown dataset "${raw.datasetId}"`);
  }
  if (caseEntry.data.datasetId !== raw.datasetId) {
    throw new Error(`$.datasetId: case "${raw.caseId}" binds dataset "${caseEntry.data.datasetId}", got "${raw.datasetId}"`);
  }
  splitTwoPartRef(raw.targetSignal, '$.targetSignal');
  if (!datasetEntry.data.series.some((s) => s.signal === raw.targetSignal)) {
    throw new Error(`$.targetSignal: "${raw.targetSignal}" not found in dataset "${raw.datasetId}"`);
  }

  assertExactKeys(raw.candidate, ['overrides', 'fitReportPath'], ['overrides'], '$.candidate');
  assertPlainObject(raw.candidate.overrides, '$.candidate.overrides');
  for (const [k, v] of Object.entries(raw.candidate.overrides)) {
    assertNonEmptyString(k, `$.candidate.overrides.${k}`);
    assertFiniteNumber(v, `$.candidate.overrides.${k}`);
  }
  if (raw.candidate.fitReportPath !== undefined && raw.candidate.fitReportPath !== null) {
    assertNonEmptyString(raw.candidate.fitReportPath, '$.candidate.fitReportPath');
  }

  if (!Array.isArray(raw.trainingDatasetIds)) {
    throw new Error('$.trainingDatasetIds: must be an array');
  }
  for (let i = 0; i < raw.trainingDatasetIds.length; i += 1) {
    assertNonEmptyString(raw.trainingDatasetIds[i], `$.trainingDatasetIds[${i}]`);
  }

  assertExactKeys(
    raw.pinnedVersions,
    ['datasetSha256', 'caseSha256', 'manifestSha256', 'parameterSetSha256', 'overridesSha256', 'rulesSha256'],
    ['datasetSha256', 'caseSha256', 'manifestSha256', 'parameterSetSha256', 'overridesSha256', 'rulesSha256'],
    '$.pinnedVersions',
  );
  for (const key of Object.keys(raw.pinnedVersions)) {
    assertNonEmptyString(raw.pinnedVersions[key], `$.pinnedVersions.${key}`);
  }

  assertExactKeys(
    raw.rules,
    ['minPairs', 'maxRmse', 'maxMae', 'maxAbsBias'],
    ['minPairs'],
    '$.rules',
  );
  assertPositiveInt(raw.rules.minPairs, '$.rules.minPairs');
  let hasAtLeastOneThreshold = false;
  for (const key of ['maxRmse', 'maxMae', 'maxAbsBias']) {
    if (raw.rules[key] !== undefined) {
      assertFiniteNumber(raw.rules[key], `$.rules.${key}`);
      if (raw.rules[key] < 0) {
        throw new Error(`$.rules.${key}: must be non-negative`);
      }
      hasAtLeastOneThreshold = true;
    }
  }
  if (!hasAtLeastOneThreshold) {
    throw new Error('$.rules: must specify at least one of maxRmse, maxMae, maxAbsBias');
  }
  if (raw.note !== undefined) {
    assertNonEmptyString(raw.note, '$.note');
  }

  return raw;
}
