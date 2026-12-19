/*
 * 离线模型轨迹比较与开发集确定性坐标搜索拟合执行器。
 * 约束：
 * - 只走全清单（manifest）真实 Gateway 60 秒回放；
 * - 轨迹比较与开发拟合只允许消费 `split === "development"` 数据集；
 * - 所有参数覆盖值必须命中已装载参数文件，拒绝静默丢弃；
 * - 拟合最高产出 `candidateStatus: "fitted_dev"` 报告，绝不改写参数文件或宣称 `validated`。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXPECTED_COLUMNS, parseCsv } from '../validate-source-index.mjs';
import { diffSeriesEvaluations, evaluateSeries } from './metrics.mjs';
import { resolveReplayOptions, runManifestReplayCore } from './replay-manifest.mjs';
import {
  readStrictJson,
  validateBenchmarkIndex,
  validateCase,
  validateDataset,
  validateFitSpec,
  validateValidationPlan,
} from './schema.mjs';
import {
  canonicalJsonString,
  canonicalizeJson,
  computeControls,
  computeReplayKey,
  computeVersions,
  loadParameterCatalog,
  resolveRepoRelativePath,
  sha256File,
} from './version.mjs';

export const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const defaultIndexRelPath = 'benchmarks/index.json';
export const defaultSourceIndexRelPath = 'organs/human-organs/references/source-index.csv';

export function loadSourceIndexMap(repoRoot, sourceIndexPath = defaultSourceIndexRelPath) {
  const resolved = resolveRepoRelativePath(repoRoot, sourceIndexPath, 'sourceIndexPath');
  const rows = parseCsv(readFileSync(resolved.absPath, 'utf8'));
  if (rows.length === 0) {
    throw new Error(`${resolved.relPath}: CSV is empty`);
  }
  const header = rows[0].values;
  if (header.length !== EXPECTED_COLUMNS.length || header.some((col, i) => col !== EXPECTED_COLUMNS[i])) {
    throw new Error(`${resolved.relPath}: header does not match EXPECTED_COLUMNS`);
  }
  const byId = new Map();
  const list = [];
  for (let i = 1; i < rows.length; i += 1) {
    const { line, values } = rows[i];
    if (values.length !== EXPECTED_COLUMNS.length) {
      throw new Error(`${resolved.relPath}:${line}: expected ${EXPECTED_COLUMNS.length} columns, got ${values.length}`);
    }
    const row = Object.fromEntries(EXPECTED_COLUMNS.map((col, idx) => [col, values[idx]]));
    byId.set(row.source_id, row);
    list.push(row);
  }
  return { byId, list, relPath: resolved.relPath, absPath: resolved.absPath };
}

export function loadBenchmarkRegistry({
  repoRoot = defaultRepoRoot,
  indexPath = defaultIndexRelPath,
  sourceIndexPath = defaultSourceIndexRelPath,
} = {}) {
  const indexResolved = resolveRepoRelativePath(repoRoot, indexPath, 'indexPath');
  const indexRaw = readStrictJson(indexResolved.absPath, `benchmark index ${indexResolved.relPath}`);
  const index = validateBenchmarkIndex(indexRaw, { repoRoot });
  const sourceIndex = loadSourceIndexMap(repoRoot, sourceIndexPath);
  const parameterCatalog = loadParameterCatalog(repoRoot);

  const datasetsById = new Map();
  for (const entry of index.datasets) {
    const raw = readStrictJson(entry.absPath, `dataset ${entry.relPath}`);
    const data = validateDataset(raw, {
      expectedId: entry.id,
      relPath: entry.relPath,
      sourceIndexById: sourceIndex.byId,
      repoRoot,
    });
    datasetsById.set(entry.id, {
      id: entry.id,
      relPath: entry.relPath,
      absPath: entry.absPath,
      sha256: sha256File(entry.absPath),
      data,
    });
  }

  const casesById = new Map();
  for (const entry of index.cases) {
    const raw = readStrictJson(entry.absPath, `case ${entry.relPath}`);
    const validated = validateCase(raw, {
      expectedId: entry.id,
      datasetsById,
      repoRoot,
    });
    casesById.set(entry.id, {
      id: entry.id,
      relPath: entry.relPath,
      absPath: entry.absPath,
      sha256: sha256File(entry.absPath),
      ...validated,
    });
  }

  const fitsById = new Map();
  for (const entry of index.fits) {
    const raw = readStrictJson(entry.absPath, `fit spec ${entry.relPath}`);
    const data = validateFitSpec(raw, {
      expectedId: entry.id,
      casesById,
      datasetsById,
      parameterCatalog,
    });
    fitsById.set(entry.id, {
      id: entry.id,
      relPath: entry.relPath,
      absPath: entry.absPath,
      sha256: sha256File(entry.absPath),
      data,
    });
  }

  const plansById = new Map();
  for (const entry of index.plans) {
    const raw = readStrictJson(entry.absPath, `validation plan ${entry.relPath}`);
    const data = validateValidationPlan(raw, {
      expectedId: entry.id,
      casesById,
      datasetsById,
    });
    plansById.set(entry.id, {
      id: entry.id,
      relPath: entry.relPath,
      absPath: entry.absPath,
      sha256: sha256File(entry.absPath),
      data,
    });
  }

  return {
    repoRoot,
    indexPath: indexResolved.relPath,
    indexSha256: sha256File(indexResolved.absPath),
    sourceIndex,
    parameterCatalog,
    datasetsById,
    casesById,
    fitsById,
    plansById,
  };
}

function assertOverridesConsumed(parameterOverrides, capturedParameters, parameterCatalog) {
  const mountedParamIds = new Set();
  for (const values of Object.values(capturedParameters ?? {})) {
    for (const key of Object.keys(values)) {
      mountedParamIds.add(key);
    }
  }
  for (const [id, value] of Object.entries(parameterOverrides ?? {})) {
    if (!parameterCatalog.byId.has(id)) {
      throw new Error(`Parameter override "${id}" does not exist in parameter catalog`);
    }
    if (!mountedParamIds.has(id)) {
      throw new Error(`Parameter override "${id}" is not consumed by any module in the selected manifest`);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`Parameter override "${id}" must be a finite number`);
    }
  }
}

export async function runCaseEvaluation({
  registry,
  caseId,
  parameterOverrides = {},
}) {
  const caseEntry = registry.casesById.get(caseId);
  if (!caseEntry) {
    throw new Error(`Unknown benchmark case "${caseId}"`);
  }
  const datasetEntry = registry.datasetsById.get(caseEntry.data.datasetId);
  const scenario = caseEntry.scenario;
  const effectiveOverrides = canonicalizeJson({
    ...(scenario.parameters ?? {}),
    ...(parameterOverrides ?? {}),
  });

  const replayOptions = resolveReplayOptions(scenario, {
    parametersArg: Object.keys(effectiveOverrides).length > 0 ? effectiveOverrides : undefined,
  });

  const observeMinutes = caseEntry.data.timeMap.map((entry) => entry.simMin);
  const replay = await runManifestReplayCore(
    scenario,
    {
      manifestArg: caseEntry.manifestAbsPath,
      mergeNsfw: caseEntry.data.mergeNsfw,
      explicitSignals: caseEntry.data.signals,
      observeMinutes,
      captureParameterFiles: true,
      includeDiagnostics: true,
    },
    replayOptions,
  );

  assertOverridesConsumed(effectiveOverrides, replay.diagnostics.capturedParameters, registry.parameterCatalog);

  const mountedParameterPaths = Object.keys(replay.diagnostics.capturedParameters ?? {}).sort();
  const versions = computeVersions({
    repoRoot: registry.repoRoot,
    manifestPath: caseEntry.manifestRelPath,
    scriptUrls: replay.diagnostics.scriptUrls,
    mountedParameterPaths,
    parameterOverrides: effectiveOverrides,
    sourceIndexPath: registry.sourceIndex.relPath,
    notePaths: [datasetEntry.data.source.notePath],
    scenarioPath: caseEntry.scenarioRelPath,
    datasetPath: datasetEntry.relPath,
  });

  const controls = computeControls({
    initialSnapshot: replay.diagnostics.initialSnapshot,
    normalizedActionsByMinute: replay.diagnostics.normalizedActionsByMinute,
    replayOptions,
    manifestSha256: versions.code.manifestSha256,
    scenarioSha256: versions.scenario.sha256,
    heartbeatSeconds: replay.diagnostics.heartbeatSeconds,
    actionLagRounds: replay.actionLagRounds,
  });

  const replayKey = computeReplayKey(controls, versions.parameters);

  const series = datasetEntry.data.series.map((s) => evaluateSeries({
    series: s,
    observations: replay.observations,
    timeMap: caseEntry.data.timeMap,
    modelUnit: replay.diagnostics.fieldUnitsBySignal[s.signal],
  }));

  return {
    caseId: caseEntry.id,
    casePath: caseEntry.relPath,
    caseSha256: caseEntry.sha256,
    datasetId: datasetEntry.id,
    split: datasetEntry.data.split,
    source: datasetEntry.data.source,
    manifest: {
      path: caseEntry.manifestRelPath,
      mergeNsfw: caseEntry.data.mergeNsfw,
      scriptCount: replay.manifest.scriptCount,
    },
    timeMap: caseEntry.data.timeMap,
    versions,
    controls,
    replayKey,
    observations: replay.observations,
    series,
  };
}

function buildParameterDiff(baselineOverrides, candidateOverrides, parameterCatalog) {
  const keys = [...new Set([
    ...Object.keys(baselineOverrides ?? {}),
    ...Object.keys(candidateOverrides ?? {}),
  ])].sort();
  const diff = [];
  for (const id of keys) {
    const meta = parameterCatalog.byId.get(id);
    const defaultVal = meta ? meta.value : null;
    const before = Object.hasOwn(baselineOverrides ?? {}, id) ? baselineOverrides[id] : defaultVal;
    const after = Object.hasOwn(candidateOverrides ?? {}, id) ? candidateOverrides[id] : defaultVal;
    if (before !== after) {
      diff.push({
        id,
        unit: meta?.unit ?? null,
        status: meta?.status ?? null,
        baselineValue: before,
        candidateValue: after,
      });
    }
  }
  return diff;
}

export async function runTrajectoryComparison({
  repoRoot = defaultRepoRoot,
  indexPath = defaultIndexRelPath,
  sourceIndexPath = defaultSourceIndexRelPath,
  caseId,
  candidateOverrides = null,
}) {
  const registry = loadBenchmarkRegistry({ repoRoot, indexPath, sourceIndexPath });
  const caseEntry = registry.casesById.get(caseId);
  if (!caseEntry) {
    throw new Error(`Unknown benchmark case "${caseId}"`);
  }
  const datasetEntry = registry.datasetsById.get(caseEntry.data.datasetId);
  if (datasetEntry.data.split !== 'development') {
    throw new Error(
      `compare-trajectory only accepts "development" datasets; refused "${datasetEntry.id}" (split="${datasetEntry.data.split}")`,
    );
  }

  const baseline = await runCaseEvaluation({ registry, caseId, parameterOverrides: {} });
  let candidate = null;
  let comparison = null;

  if (candidateOverrides !== null && candidateOverrides !== undefined) {
    candidate = await runCaseEvaluation({ registry, caseId, parameterOverrides: candidateOverrides });
    if (baseline.controls.controlSha256 !== candidate.controls.controlSha256) {
      throw new Error(
        `A/B comparison control mismatch: baseline controlSha256=${baseline.controls.controlSha256} != candidate controlSha256=${candidate.controls.controlSha256} (initial state, actions, time basis, and manifest must remain identical)`,
      );
    }
    const parameterDiff = buildParameterDiff(
      baseline.versions.parameters.overrides,
      candidate.versions.parameters.overrides,
      registry.parameterCatalog,
    );
    comparison = {
      controlsIdentical: true,
      initialStateIdentical: baseline.controls.initialStateSha256 === candidate.controls.initialStateSha256,
      parameterDiff,
      series: diffSeriesEvaluations(baseline.series, candidate.series),
    };
  }

  return {
    schemaVersion: 1,
    kind: 'development_comparison',
    inSample: true,
    independentlyValidated: false,
    caseId: baseline.caseId,
    datasetId: baseline.datasetId,
    split: baseline.split,
    source: baseline.source,
    manifest: baseline.manifest,
    timeMap: baseline.timeMap,
    baseline: {
      replayKey: baseline.replayKey,
      controls: baseline.controls,
      versions: baseline.versions,
      series: baseline.series,
    },
    ...(candidate ? {
      candidate: {
        replayKey: candidate.replayKey,
        controls: candidate.controls,
        versions: candidate.versions,
        series: candidate.series,
      },
      comparison,
    } : {}),
  };
}

function objectiveScoreOf(evaluation, targetSignal, objective) {
  const target = evaluation.series.find((entry) => entry.signal === targetSignal);
  if (!target) {
    throw new Error(`Target signal "${targetSignal}" missing from evaluation`);
  }
  const value = target.metrics[objective];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Target signal "${targetSignal}" produced non-finite ${objective} (${String(value)})`);
  }
  return value;
}

function countChangedFromBaseline(overrides, baselineDefaults) {
  let count = 0;
  for (const [id, val] of Object.entries(overrides)) {
    if (val !== baselineDefaults.get(id)) count += 1;
  }
  return count;
}

function isStrictlyBetterCandidate(cand, best, baselineDefaults) {
  if (cand.score < best.score - 1e-12) return true;
  if (cand.score > best.score + 1e-12) return false;
  const candChanges = countChangedFromBaseline(cand.overrides, baselineDefaults);
  const bestChanges = countChangedFromBaseline(best.overrides, baselineDefaults);
  if (candChanges !== bestChanges) return candChanges < bestChanges;
  return canonicalJsonString(cand.overrides) < canonicalJsonString(best.overrides);
}

/**
 * 在开发集上执行确定性离散坐标搜索。
 * 严禁读取独立验证集，严禁改写仓库参数 JSON，结果固定标注为 `fitted_dev` + `inSample: true`。
 */
export async function runDevelopmentFit({
  repoRoot = defaultRepoRoot,
  indexPath = defaultIndexRelPath,
  sourceIndexPath = defaultSourceIndexRelPath,
  fitId,
}) {
  const registry = loadBenchmarkRegistry({ repoRoot, indexPath, sourceIndexPath });
  const fitEntry = registry.fitsById.get(fitId);
  if (!fitEntry) {
    throw new Error(`Unknown fit specification "${fitId}"`);
  }
  const spec = fitEntry.data;
  const datasetEntry = registry.datasetsById.get(spec.datasetId);
  if (datasetEntry.data.split !== 'development') {
    throw new Error(`Refused to fit on non-development dataset "${datasetEntry.id}"`);
  }

  const baselineDefaults = new Map();
  for (const param of spec.parameters) {
    baselineDefaults.set(param.id, registry.parameterCatalog.byId.get(param.id).value);
  }

  const evalCache = new Map();
  const evaluations = [];

  async function evaluatePoint(rawOverrides, meta) {
    const cleanOverrides = {};
    for (const [id, val] of Object.entries(rawOverrides)) {
      if (val !== baselineDefaults.get(id)) {
        cleanOverrides[id] = val;
      }
    }
    const sorted = canonicalizeJson(cleanOverrides);
    const cacheKey = canonicalJsonString(sorted);
    if (evalCache.has(cacheKey)) {
      return evalCache.get(cacheKey);
    }
    if (evaluations.length >= spec.maxEvaluations) {
      throw new Error(`Fit "${spec.id}" exceeded maxEvaluations (${spec.maxEvaluations})`);
    }
    const run = await runCaseEvaluation({
      registry,
      caseId: spec.caseId,
      parameterOverrides: sorted,
    });
    const score = objectiveScoreOf(run, spec.targetSignal, spec.objective);
    const record = {
      evalIndex: evaluations.length,
      round: meta.round,
      parameterId: meta.parameterId,
      overrides: sorted,
      replayKey: run.replayKey,
      score,
      metrics: run.series.find((s) => s.signal === spec.targetSignal).metrics,
    };
    evaluations.push(record);
    const result = { ...record, run };
    evalCache.set(cacheKey, result);
    return result;
  }

  const baselineResult = await evaluatePoint({}, { round: 0, parameterId: null });
  let best = baselineResult;
  const currentValues = Object.fromEntries(spec.parameters.map((p) => [p.id, baselineDefaults.get(p.id)]));

  let completedRounds = 0;
  for (let round = 1; round <= spec.maxRounds; round += 1) {
    completedRounds = round;
    let improvedInRound = false;
    for (const param of spec.parameters) {
      let bestForParam = best;
      let chosenValue = currentValues[param.id];
      for (const candidateValue of param.candidates) {
        const trialValues = { ...currentValues, [param.id]: candidateValue };
        const evaluated = await evaluatePoint(trialValues, { round, parameterId: param.id });
        if (evaluated.run.controls.controlSha256 !== baselineResult.run.controls.controlSha256) {
          throw new Error(
            `Fit "${spec.id}" altered simulation controls on parameter "${param.id}"=${candidateValue}; initial state, actions, and time basis must stay fixed`,
          );
        }
        if (isStrictlyBetterCandidate(evaluated, bestForParam, baselineDefaults)) {
          bestForParam = evaluated;
          chosenValue = candidateValue;
        }
      }
      if (bestForParam !== best) {
        best = bestForParam;
        currentValues[param.id] = chosenValue;
        improvedInRound = true;
      }
    }
    if (!improvedInRound) break;
  }

  const improved = best.score < baselineResult.score - 1e-12;
  const finalBest = improved ? best : baselineResult;

  return {
    schemaVersion: 1,
    kind: 'development_fit',
    fitId: spec.id,
    fitSpecPath: fitEntry.relPath,
    fitSpecSha256: fitEntry.sha256,
    caseId: spec.caseId,
    trainingDatasetId: spec.datasetId,
    trainingDatasetSha256: datasetEntry.sha256,
    trainingSourceId: datasetEntry.data.source.sourceId,
    trainingCohortId: datasetEntry.data.source.cohortId,
    split: 'development',
    targetSignal: spec.targetSignal,
    objective: spec.objective,
    candidateStatus: 'fitted_dev',
    inSample: true,
    independentlyValidated: false,
    parameterFilesWritten: false,
    uncertaintyNote: '离散坐标搜索在单一开发集组均值上做样本内最小化，不提供参数置信区间、不修正乐观偏差、不代表个体预测误差分布。',
    searchSummary: {
      algorithm: 'deterministic_coordinate_search',
      tieBreakRule: ['smaller_objective', 'fewer_changed_parameters', 'lexicographic_canonical_overrides'],
      completedRounds,
      maxRounds: spec.maxRounds,
      evaluationsRun: evaluations.length,
      maxEvaluations: spec.maxEvaluations,
      improvedOverBaseline: improved,
    },
    baseline: {
      replayKey: baselineResult.replayKey,
      score: baselineResult.score,
      metrics: baselineResult.metrics,
      versions: baselineResult.run.versions,
      controls: baselineResult.run.controls,
    },
    best: {
      replayKey: finalBest.replayKey,
      score: finalBest.score,
      metrics: finalBest.metrics,
      overrides: finalBest.overrides,
      parameterDiff: buildParameterDiff({}, finalBest.overrides, registry.parameterCatalog),
      versions: finalBest.run.versions,
      controls: finalBest.run.controls,
      series: finalBest.run.series,
    },
    evaluations,
  };
}
