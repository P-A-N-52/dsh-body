/*
 * 独立验证资格审计与预先固定计划门禁模块。
 * 核心原则：
 * - `results_seen` 或 `use_status !== "independent"` 一律阻止；
 * - 独立数据集 ID/哈希/sourceId/cohortId 严禁与开发训练集或拟合报告重叠；
 * - 计划固定摘要（dataset/case/manifest/parameterSet/overrides/rules）必须逐项一致；
 * - 即使通过门禁也不自动改写参数 JSON 或将 status 晋升为 `validated`。
 */
import { loadBenchmarkRegistry, runCaseEvaluation, defaultIndexRelPath, defaultRepoRoot, defaultSourceIndexRelPath } from './runner.mjs';
import { readStrictJson } from './schema.mjs';
import { canonicalizeJson, resolveRepoRelativePath, sha256File, sha256Json } from './version.mjs';

const ELIGIBLE_BLINDING = new Set(['methods_seen', 'unopened']);

const GATE_LIMITATIONS = Object.freeze([
  '门禁可以核验“计划固定之后未篡改输入、参数与阈值”，但无法在技术上证明分析者从未提前看过论文结果；blinding 与计划预指定时间先后依赖诚实的来源登记。',
  '本框架只管模型轨迹比较、开发拟合与独立验证门禁，不重复 dsh-0c1 的论文原文核验与 PDF 档案管理。',
  '即使在合格独立数据上通过全部规则，本工具也不会自动改写任何 *.parameters.json 或将参数晋升为 validated；状态晋升必须是独立人工审查变更并引用本报告及版本摘要。',
]);

function summarizeSourceIndex(sourceIndex, parameterCatalog) {
  let independentRows = 0;
  let resultsSeenRows = 0;
  let eligibleBlindingRows = 0;
  for (const row of sourceIndex.list) {
    if (row.use_status === 'independent') independentRows += 1;
    if (row.blinding === 'results_seen') resultsSeenRows += 1;
    if (ELIGIBLE_BLINDING.has(row.blinding)) eligibleBlindingRows += 1;
  }
  return {
    totalRows: sourceIndex.list.length,
    independentRows,
    resultsSeenRows,
    eligibleBlindingRows,
    parameterStatusCounts: parameterCatalog.statusCounts,
    validatedParameters: parameterCatalog.statusCounts.validated ?? 0,
  };
}

/**
 * 审计当前注册表与 source-index.csv 是否存在合格独立验证数据集。
 */
export function auditIndependentValidation({
  repoRoot = defaultRepoRoot,
  indexPath = defaultIndexRelPath,
  sourceIndexPath = defaultSourceIndexRelPath,
} = {}) {
  const registry = loadBenchmarkRegistry({ repoRoot, indexPath, sourceIndexPath });
  const summary = summarizeSourceIndex(registry.sourceIndex, registry.parameterCatalog);

  const eligibleDatasets = [];
  const rejectedDatasets = [];
  for (const ds of registry.datasetsById.values()) {
    if (ds.data.split !== 'independent_validation') continue;
    const row = registry.sourceIndex.byId.get(ds.data.source.sourceId);
    const reasons = [];
    if (!row || row.status !== 'registered') {
      reasons.push({ code: 'SOURCE_NOT_REGISTERED', message: `Source ${ds.data.source.sourceId} is not registered` });
    }
    if (!row || row.use_status !== 'independent') {
      reasons.push({ code: 'USE_STATUS_NOT_INDEPENDENT', message: `Source ${ds.data.source.sourceId} use_status is "${row?.use_status ?? 'missing'}"` });
    }
    if (!row || !ELIGIBLE_BLINDING.has(row.blinding)) {
      reasons.push({ code: 'BLINDING_RESULTS_SEEN', message: `Source ${ds.data.source.sourceId} blinding is "${row?.blinding ?? 'missing'}"` });
    }
    if (reasons.length === 0) {
      eligibleDatasets.push({
        datasetId: ds.id,
        path: ds.relPath,
        sha256: ds.sha256,
        sourceId: ds.data.source.sourceId,
        cohortId: ds.data.source.cohortId,
        blinding: row.blinding,
      });
    } else {
      rejectedDatasets.push({ datasetId: ds.id, path: ds.relPath, reasons });
    }
  }

  const reasons = [];
  if (eligibleDatasets.length === 0) {
    reasons.push({
      code: 'NO_ELIGIBLE_INDEPENDENT_DATASETS',
      message: `Repository currently has 0 eligible independent validation datasets (source-index.csv: ${summary.totalRows} rows, ${summary.independentRows} independent, ${summary.resultsSeenRows} results_seen; validated parameters: ${summary.validatedParameters}).`,
    });
  } else if (registry.plansById.size === 0) {
    reasons.push({
      code: 'NO_PRE_SPECIFIED_VALIDATION_PLANS',
      message: 'Eligible independent datasets exist, but no pre-specified validation plan is registered.',
    });
  }

  return {
    schemaVersion: 1,
    kind: 'independent_validation',
    mode: 'repository_audit',
    gateStatus: reasons.length > 0 ? 'blocked' : 'ready_for_plan_execution',
    reasons,
    eligibleDatasets: eligibleDatasets.length,
    eligibleDatasetList: eligibleDatasets,
    rejectedDatasets,
    registeredPlans: [...registry.plansById.keys()].sort(),
    sourceIndexSummary: summary,
    versions: {
      benchmarkIndexPath: registry.indexPath,
      benchmarkIndexSha256: registry.indexSha256,
      sourceIndexPath: registry.sourceIndex.relPath,
      parameterSetSha256: registry.parameterCatalog.setSha256,
    },
    evaluation: null,
    decision: null,
    parameterPromotion: 'none',
    limitations: [...GATE_LIMITATIONS],
  };
}

/**
 * 按预先固定的独立验证计划执行门禁与评估。
 */
export async function runIndependentValidationPlan({
  repoRoot = defaultRepoRoot,
  indexPath = defaultIndexRelPath,
  sourceIndexPath = defaultSourceIndexRelPath,
  planId,
}) {
  const registry = loadBenchmarkRegistry({ repoRoot, indexPath, sourceIndexPath });
  const planEntry = registry.plansById.get(planId);
  if (!planEntry) {
    throw new Error(`Unknown validation plan "${planId}"`);
  }
  const plan = planEntry.data;
  const datasetEntry = registry.datasetsById.get(plan.datasetId);
  const caseEntry = registry.casesById.get(plan.caseId);
  const sourceRow = registry.sourceIndex.byId.get(datasetEntry.data.source.sourceId);
  const summary = summarizeSourceIndex(registry.sourceIndex, registry.parameterCatalog);

  const reasons = [];

  // 门禁 1：数据集分割、来源登记与盲法资格
  if (datasetEntry.data.split !== 'independent_validation' || !datasetEntry.relPath.startsWith('benchmarks/datasets/independent_validation/')) {
    reasons.push({
      code: 'DATASET_NOT_INDEPENDENT_SPLIT',
      message: `Dataset "${datasetEntry.id}" has split="${datasetEntry.data.split}" at "${datasetEntry.relPath}"`,
    });
  }
  if (!sourceRow || sourceRow.status !== 'registered') {
    reasons.push({
      code: 'SOURCE_NOT_REGISTERED',
      message: `Source "${datasetEntry.data.source.sourceId}" is not status=registered in source-index.csv`,
    });
  }
  if (!sourceRow || sourceRow.use_status !== 'independent') {
    reasons.push({
      code: 'USE_STATUS_NOT_INDEPENDENT',
      message: `Source "${datasetEntry.data.source.sourceId}" has use_status="${sourceRow?.use_status ?? 'missing'}", required "independent"`,
    });
  }
  if (!sourceRow || !ELIGIBLE_BLINDING.has(sourceRow.blinding)) {
    reasons.push({
      code: 'BLINDING_RESULTS_SEEN',
      message: `Source "${datasetEntry.data.source.sourceId}" has blinding="${sourceRow?.blinding ?? 'missing'}"; results_seen sources are disqualified from independent validation`,
    });
  }

  // 门禁 2：训练集与验证集严格隔离（数据集 ID、哈希、来源 ID、队列 ID 均不得重叠）
  const trainingDatasetIds = new Set(plan.trainingDatasetIds);
  const trainingHashes = new Set();
  const trainingSourceIds = new Set();
  const trainingCohortIds = new Set();

  for (const trainId of plan.trainingDatasetIds) {
    const trainDs = registry.datasetsById.get(trainId);
    if (!trainDs) {
      reasons.push({
        code: 'UNKNOWN_TRAINING_DATASET',
        message: `Training dataset "${trainId}" declared in plan is not registered`,
      });
      continue;
    }
    if (trainDs.data.split !== 'development') {
      reasons.push({
        code: 'TRAINING_DATASET_NOT_DEVELOPMENT',
        message: `Training dataset "${trainId}" has split="${trainDs.data.split}", expected "development"`,
      });
    }
    trainingHashes.add(trainDs.sha256);
    trainingSourceIds.add(trainDs.data.source.sourceId);
    trainingCohortIds.add(trainDs.data.source.cohortId);
  }

  let fitReportOverrides = null;
  if (plan.candidate.fitReportPath) {
    const fitResolved = resolveRepoRelativePath(repoRoot, plan.candidate.fitReportPath, 'plan.candidate.fitReportPath');
    const fitReport = readStrictJson(fitResolved.absPath, `fit report ${fitResolved.relPath}`);
    if (fitReport.trainingDatasetId) trainingDatasetIds.add(fitReport.trainingDatasetId);
    if (fitReport.trainingDatasetSha256) trainingHashes.add(fitReport.trainingDatasetSha256);
    if (fitReport.trainingSourceId) trainingSourceIds.add(fitReport.trainingSourceId);
    if (fitReport.trainingCohortId) trainingCohortIds.add(fitReport.trainingCohortId);
    if (fitReport.best?.overrides) {
      fitReportOverrides = canonicalizeJson(fitReport.best.overrides);
    }
  }

  if (trainingDatasetIds.has(datasetEntry.id)) {
    reasons.push({
      code: 'DATA_LEAKAGE_DATASET_ID_OVERLAP',
      message: `Independent dataset "${datasetEntry.id}" appears in trainingDatasetIds`,
    });
  }
  if (trainingHashes.has(datasetEntry.sha256)) {
    reasons.push({
      code: 'DATA_LEAKAGE_DATASET_HASH_OVERLAP',
      message: `Independent dataset "${datasetEntry.id}" has identical content hash to a training dataset`,
    });
  }
  if (trainingSourceIds.has(datasetEntry.data.source.sourceId)) {
    reasons.push({
      code: 'DATA_LEAKAGE_SOURCE_OVERLAP',
      message: `Independent source "${datasetEntry.data.source.sourceId}" overlaps with training sources`,
    });
  }
  if (trainingCohortIds.has(datasetEntry.data.source.cohortId)) {
    reasons.push({
      code: 'DATA_LEAKAGE_COHORT_OVERLAP',
      message: `Independent cohort "${datasetEntry.data.source.cohortId}" overlaps with training cohorts`,
    });
  }

  // 检查候选覆盖值与拟合报告（如引用）是否一致
  const candidateOverrides = canonicalizeJson(plan.candidate.overrides);
  if (fitReportOverrides !== null && sha256Json(fitReportOverrides) !== sha256Json(candidateOverrides)) {
    reasons.push({
      code: 'CANDIDATE_OVERRIDES_FIT_REPORT_MISMATCH',
      message: 'plan.candidate.overrides does not match referenced fit report best.overrides',
    });
  }

  // 门禁 3：计划固定版本摘要检查（数据集、case、rules、overrides 先验静态核对）
  const rulesSha256 = sha256Json(plan.rules);
  const overridesSha256 = sha256Json(candidateOverrides);
  const manifestSha256 = sha256File(caseEntry.manifestAbsPath);
  if (plan.pinnedVersions.datasetSha256 !== datasetEntry.sha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `datasetSha256 mismatch: plan pinned ${plan.pinnedVersions.datasetSha256}, actual ${datasetEntry.sha256}`,
    });
  }
  if (plan.pinnedVersions.caseSha256 !== caseEntry.sha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `caseSha256 mismatch: plan pinned ${plan.pinnedVersions.caseSha256}, actual ${caseEntry.sha256}`,
    });
  }
  if (plan.pinnedVersions.manifestSha256 !== manifestSha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `manifestSha256 mismatch: plan pinned ${plan.pinnedVersions.manifestSha256}, actual ${manifestSha256}`,
    });
  }
  if (plan.pinnedVersions.overridesSha256 !== overridesSha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `overridesSha256 mismatch: plan pinned ${plan.pinnedVersions.overridesSha256}, actual ${overridesSha256}`,
    });
  }
  if (plan.pinnedVersions.rulesSha256 !== rulesSha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `rulesSha256 mismatch: plan pinned ${plan.pinnedVersions.rulesSha256}, actual ${rulesSha256}`,
    });
  }

  if (reasons.length > 0) {
    return {
      schemaVersion: 1,
      kind: 'independent_validation',
      mode: 'plan_execution',
      planId: plan.id,
      planPath: planEntry.relPath,
      caseId: plan.caseId,
      datasetId: plan.datasetId,
      gateStatus: 'blocked',
      reasons,
      eligibleDatasets: 0,
      sourceIndexSummary: summary,
      evaluation: null,
      decision: null,
      parameterPromotion: 'none',
      limitations: [...GATE_LIMITATIONS],
    };
  }

  // 执行独立回放并核对运行时 manifest 与 parameterSet 固定摘要
  const evaluation = await runCaseEvaluation({
    registry,
    caseId: plan.caseId,
    parameterOverrides: candidateOverrides,
  });

  if (plan.pinnedVersions.manifestSha256 !== evaluation.versions.code.manifestSha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `manifestSha256 mismatch: plan pinned ${plan.pinnedVersions.manifestSha256}, actual ${evaluation.versions.code.manifestSha256}`,
    });
  }
  if (plan.pinnedVersions.parameterSetSha256 !== evaluation.versions.parameters.setSha256) {
    reasons.push({
      code: 'PINNED_VERSION_MISMATCH',
      message: `parameterSetSha256 mismatch: plan pinned ${plan.pinnedVersions.parameterSetSha256}, actual ${evaluation.versions.parameters.setSha256}`,
    });
  }
  if (reasons.length > 0) {
    return {
      schemaVersion: 1,
      kind: 'independent_validation',
      mode: 'plan_execution',
      planId: plan.id,
      planPath: planEntry.relPath,
      caseId: plan.caseId,
      datasetId: plan.datasetId,
      gateStatus: 'blocked',
      reasons,
      eligibleDatasets: 1,
      sourceIndexSummary: summary,
      evaluation: null,
      decision: null,
      parameterPromotion: 'none',
      limitations: [...GATE_LIMITATIONS],
    };
  }

  // 按预先固定规则裁决 pass/fail（不自动改写参数 JSON）
  const targetSeries = evaluation.series.find((s) => s.signal === plan.targetSignal);
  const m = targetSeries.metrics;
  const ruleChecks = [];
  ruleChecks.push({
    rule: 'minPairs',
    threshold: plan.rules.minPairs,
    actual: m.nPairs,
    passed: m.nPairs >= plan.rules.minPairs,
  });
  if (plan.rules.maxRmse !== undefined) {
    ruleChecks.push({
      rule: 'maxRmse',
      threshold: plan.rules.maxRmse,
      actual: m.rmse,
      passed: typeof m.rmse === 'number' && m.rmse <= plan.rules.maxRmse,
    });
  }
  if (plan.rules.maxMae !== undefined) {
    ruleChecks.push({
      rule: 'maxMae',
      threshold: plan.rules.maxMae,
      actual: m.mae,
      passed: typeof m.mae === 'number' && m.mae <= plan.rules.maxMae,
    });
  }
  if (plan.rules.maxAbsBias !== undefined) {
    const absBias = typeof m.bias === 'number' ? Math.abs(m.bias) : null;
    ruleChecks.push({
      rule: 'maxAbsBias',
      threshold: plan.rules.maxAbsBias,
      actual: absBias,
      passed: typeof absBias === 'number' && absBias <= plan.rules.maxAbsBias,
    });
  }

  const allPassed = ruleChecks.every((c) => c.passed);
  const coverage = m.totalPoints > 0 ? m.nPairs / m.totalPoints : 0;

  return {
    schemaVersion: 1,
    kind: 'independent_validation',
    mode: 'plan_execution',
    planId: plan.id,
    planPath: planEntry.relPath,
    caseId: plan.caseId,
    datasetId: plan.datasetId,
    targetSignal: plan.targetSignal,
    gateStatus: 'evaluated',
    reasons: [],
    eligibleDatasets: 1,
    sourceIndexSummary: summary,
    evaluation: {
      replayKey: evaluation.replayKey,
      controls: evaluation.controls,
      versions: evaluation.versions,
      source: evaluation.source,
      coverage,
      series: evaluation.series,
    },
    decision: {
      verdict: allPassed ? 'pass' : 'fail',
      ruleChecks,
    },
    parameterPromotion: allPassed ? 'manual_review_required' : 'none',
    parameterFilesWritten: false,
    limitations: [...GATE_LIMITATIONS],
  };
}
