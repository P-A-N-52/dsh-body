import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { makeTempDir } from '../test-support/harness.mjs';
import { validateBenchmarks } from '../tools/validate-benchmark.mjs';
import { evaluateSeries } from '../tools/model-validation/metrics.mjs';
import {
  validateDataset,
  validateFitSpec,
  validateScenarioStrict,
} from '../tools/model-validation/schema.mjs';
import {
  canonicalJsonString,
  loadParameterCatalog,
  sha256File,
  sha256Json,
} from '../tools/model-validation/version.mjs';
import {
  loadBenchmarkRegistry,
  runCaseEvaluation,
  runDevelopmentFit,
  runTrajectoryComparison,
} from '../tools/model-validation/runner.mjs';
import {
  auditIndependentValidation,
  runIndependentValidationPlan,
} from '../tools/model-validation/gate.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(relPath) {
  return JSON.parse(readFileSync(join(repoRoot, relPath), 'utf8'));
}

test('schema rejects unknown keys, missing reasons on null, duplicate time points, and dsh-ny2 scenario drops', () => {
  const registry = loadBenchmarkRegistry({ repoRoot });
  const baseDataset = readJson('benchmarks/datasets/development/levine-2015-placebo-fullness.json');

  // Unknown top-level key
  assert.throws(
    () => validateDataset({ ...baseDataset, extraField: 1 }, {
      expectedId: baseDataset.id,
      relPath: 'benchmarks/datasets/development/levine-2015-placebo-fullness.json',
      sourceIndexById: registry.sourceIndex.byId,
      repoRoot,
    }),
    /\$\.extraField: unknown key/,
  );

  // Missing observation without missingReason is rejected
  const badNull = structuredClone(baseDataset);
  badNull.series[0].points[0] = {
    timeMin: 0,
    n: null,
    statistic: null,
    value: null,
    uncertainty: { type: 'unknown' },
  };
  assert.throws(
    () => validateDataset(badNull, {
      expectedId: baseDataset.id,
      relPath: 'benchmarks/datasets/development/levine-2015-placebo-fullness.json',
      sourceIndexById: registry.sourceIndex.byId,
      repoRoot,
    }),
    /missingReason/,
  );

  // Zero observation is a valid finite measurement (distinct from null)
  const zeroPoint = structuredClone(baseDataset);
  zeroPoint.series[0].points[0] = {
    timeMin: 0,
    n: 16,
    statistic: 'mean',
    value: 0,
    uncertainty: { type: 'sem', value: 0 },
  };
  assert.doesNotThrow(() => validateDataset(zeroPoint, {
    expectedId: baseDataset.id,
    relPath: 'benchmarks/datasets/development/levine-2015-placebo-fullness.json',
    sourceIndexById: registry.sourceIndex.byId,
    repoRoot,
  }));

  // Duplicate timeMin is rejected
  const dupTime = structuredClone(baseDataset);
  dupTime.series[0].points.push({ ...dupTime.series[0].points[0] });
  assert.throws(
    () => validateDataset(dupTime, {
      expectedId: baseDataset.id,
      relPath: 'benchmarks/datasets/development/levine-2015-placebo-fullness.json',
      sourceIndexById: registry.sourceIndex.byId,
      repoRoot,
    }),
    /duplicate timeMin/,
  );

  // Strict scenario validator catches unknown keys (dsh-ny2)
  const baseScenario = readJson('scenarios/m1-liquid-meal-levine-355.json');
  assert.throws(
    () => validateScenarioStrict({ ...baseScenario, silentExtra: true }),
    /\$\.silentExtra: unknown key/,
  );

  // results_seen source marked as independent_validation is rejected
  const fakeInd = structuredClone(baseDataset);
  fakeInd.split = 'independent_validation';
  assert.throws(
    () => validateDataset(fakeInd, {
      expectedId: fakeInd.id,
      relPath: 'benchmarks/datasets/independent_validation/levine-2015-placebo-fullness.json',
      sourceIndexById: registry.sourceIndex.byId,
      repoRoot,
    }),
    /results_seen/,
  );
});

test('fit spec validator forbids policy/validated/unset parameters, out-of-range candidates, and silent budget truncation', () => {
  const registry = loadBenchmarkRegistry({ repoRoot });
  const baseFit = readJson('benchmarks/fits/levine-2015-fullness-grid.json');

  const policyFit = structuredClone(baseFit);
  policyFit.parameters = [{ id: 'brainNotify.hunger.marked', unit: 'mm', candidates: [60, 65] }];
  assert.throws(
    () => validateFitSpec(policyFit, {
      expectedId: policyFit.id,
      casesById: registry.casesById,
      datasetsById: registry.datasetsById,
      parameterCatalog: registry.parameterCatalog,
    }),
    /status "policy" and cannot be optimized/,
  );

  const outOfRange = structuredClone(baseFit);
  outOfRange.parameters[0].candidates = [999];
  assert.throws(
    () => validateFitSpec(outOfRange, {
      expectedId: outOfRange.id,
      casesById: registry.casesById,
      datasetsById: registry.datasetsById,
      parameterCatalog: registry.parameterCatalog,
    }),
    /exceeds declared range max/,
  );

  const overBudget = structuredClone(baseFit);
  overBudget.maxEvaluations = 3;
  assert.throws(
    () => validateFitSpec(overBudget, {
      expectedId: overBudget.id,
      casesById: registry.casesById,
      datasetsById: registry.datasetsById,
      parameterCatalog: registry.parameterCatalog,
    }),
    /budget 3 is smaller than worst-case evaluations/,
  );
});

test('metrics enforce residual = model - observed, unit equality, missing exclusion, and null on zero pairs', () => {
  const series = {
    signal: 'interoception.fullness',
    unit: 'mm',
    points: [
      { timeMin: 0, n: 10, statistic: 'mean', value: 20, uncertainty: { type: 'sem', value: 2 } },
      { timeMin: 10, n: null, statistic: null, value: null, uncertainty: { type: 'unknown' }, missingReason: 'not_measured' },
      { timeMin: 20, n: 10, statistic: 'mean', value: 10, uncertainty: { type: 'sem', value: 1 } },
    ],
  };
  const timeMap = [
    { dataTimeMin: 0, simMin: 5 },
    { dataTimeMin: 10, simMin: 15 },
    { dataTimeMin: 20, simMin: 25 },
  ];
  const observations = [
    { simMin: 5, 'interoception.fullness': 23 },
    { simMin: 15, 'interoception.fullness': 19 },
    { simMin: 25, 'interoception.fullness': 6 },
  ];

  // Cross-unit mismatch rejected
  assert.throws(
    () => evaluateSeries({ series, observations, timeMap, modelUnit: 'mL' }),
    /Unit mismatch.*cross-unit conversion is forbidden/,
  );

  const res = evaluateSeries({ series, observations, timeMap, modelUnit: 'mm' });
  assert.equal(res.pairs.length, 2);
  assert.equal(res.pairs[0].residual, 3);
  assert.equal(res.pairs[1].residual, -4);
  assert.equal(res.excluded.length, 1);
  assert.equal(res.excluded[0].reason, 'observed_null');
  assert.equal(res.metrics.nPairs, 2);
  assert.equal(res.metrics.observedMissing, 1);
  assert.equal(res.metrics.mae, 3.5);
  assert.equal(res.metrics.bias, -0.5);
  assert.ok(Math.abs(res.metrics.rmse - Math.sqrt((9 + 16) / 2)) < 1e-12);

  // Zero valid pairs -> null metrics (never 0)
  const allMissing = {
    signal: 'interoception.fullness',
    unit: 'mm',
    points: [
      { timeMin: 0, n: null, statistic: null, value: null, uncertainty: { type: 'unknown' }, missingReason: 'omitted' },
    ],
  };
  const emptyRes = evaluateSeries({
    series: allMissing,
    observations,
    timeMap: [{ dataTimeMin: 0, simMin: 5 }],
    modelUnit: 'mm',
  });
  assert.equal(emptyRes.metrics.nPairs, 0);
  assert.equal(emptyRes.metrics.mae, null);
  assert.equal(emptyRes.metrics.rmse, null);
  assert.equal(emptyRes.metrics.bias, null);
  assert.equal(emptyRes.metrics.reason, 'no_valid_pairs');
});

test('version fingerprints are key-order invariant and sensitive to overrides', () => {
  assert.equal(
    sha256Json({ b: 2, a: { y: 1, x: [3, 2] } }),
    sha256Json({ a: { x: [3, 2], y: 1 }, b: 2 }),
  );
  assert.notEqual(
    canonicalJsonString({ a: [1, 2] }),
    canonicalJsonString({ a: [2, 1] }),
  );
});

test('repository benchmark registry, rerunnable examples, and blocked independent gate match current HEAD', async () => {
  const validated = validateBenchmarks({ repoRoot });
  assert.equal(validated.ok, true);
  assert.equal(validated.parameterStatusCounts.validated, 0);

  // Same replayKey reproduces identical trajectory
  const registry = loadBenchmarkRegistry({ repoRoot });
  const run1 = await runCaseEvaluation({ registry, caseId: 'levine-2015-placebo-fullness' });
  const run2 = await runCaseEvaluation({ registry, caseId: 'levine-2015-placebo-fullness' });
  assert.equal(run1.replayKey, run2.replayKey);
  assert.deepEqual(run1.observations, run2.observations);

  // Reject unmounted/unknown parameter override (anti-silent-drop)
  await assert.rejects(
    () => runCaseEvaluation({
      registry,
      caseId: 'levine-2015-placebo-fullness',
      parameterOverrides: { 'interoception.doesNotExist': 1 },
    }),
    /does not exist in parameter catalog/,
  );

  // Development fit matches committed example and leaves parameter files untouched
  const beforeCatalogSha = loadParameterCatalog(repoRoot).setSha256;
  const fitReport = await runDevelopmentFit({ repoRoot, fitId: 'levine-2015-fullness-grid' });
  const afterCatalogSha = loadParameterCatalog(repoRoot).setSha256;
  assert.equal(beforeCatalogSha, afterCatalogSha);
  assert.equal(fitReport.candidateStatus, 'fitted_dev');
  assert.equal(fitReport.inSample, true);
  assert.equal(fitReport.independentlyValidated, false);
  assert.equal(fitReport.parameterFilesWritten, false);

  const committedFit = readJson('docs/examples/model-validation/development-fit.example.json');
  assert.deepEqual(fitReport, committedFit);

  // Development A/B trajectory comparison matches committed example
  const comparison = await runTrajectoryComparison({
    repoRoot,
    caseId: 'levine-2015-placebo-fullness',
    candidateOverrides: fitReport.best.overrides,
  });
  assert.equal(comparison.comparison.controlsIdentical, true);
  assert.equal(comparison.comparison.initialStateIdentical, true);
  const committedComparison = readJson('docs/examples/model-validation/development-comparison.example.json');
  assert.deepEqual(comparison, committedComparison);

  // Repository independent validation audit matches committed blocked example
  const audit = auditIndependentValidation({ repoRoot });
  assert.equal(audit.gateStatus, 'blocked');
  assert.equal(audit.eligibleDatasets, 0);
  assert.equal(audit.evaluation, null);
  assert.equal(audit.decision, null);
  assert.equal(audit.parameterPromotion, 'none');
  assert.equal(audit.reasons[0].code, 'NO_ELIGIBLE_INDEPENDENT_DATASETS');
  const committedGate = readJson('docs/examples/model-validation/independent-validation-gate.example.json');
  assert.deepEqual(audit, committedGate);
});

test('independent validation gate evaluates eligible unseen synthetic fixture, blocks leakage and pin tampering, and never mutates parameter files', async (t) => {
  const tmp = makeTempDir('dsh-model-val.');
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  // Minimal isolated workspace referencing real runtime files via copy of tiny metadata/scripts
  for (const dir of ['gateway', 'lib', 'tools', 'organs', 'scenarios', 'benchmarks']) {
    cpSync(join(repoRoot, dir), join(tmp, dir), {
      recursive: true,
      filter: (src) => !src.includes('sexual-response'),
    });
  }
  for (const file of ['package.json', 'json-safe.js', 'body-modules.json']) {
    cpSync(join(repoRoot, file), join(tmp, file));
  }

  // Create a synthetic unseen independent source row & note strictly inside tmp
  const noteRel = 'organs/human-organs/stomach/references/notes/synthetic-unseen-2099.md';
  writeFileSync(join(tmp, noteRel), '# Synthetic unseen fixture (test-only)\n', 'utf8');
  const csvPath = join(tmp, 'organs/human-organs/references/source-index.csv');
  const csvRow = [
    'SRC-SYNTHETIC-2099',
    'synthetic-2099',
    'registered',
    '',
    '',
    'https://example.invalid/synthetic-2099',
    '"Synthetic Unseen Fullness Study"',
    '2099',
    'Test Journal',
    'C-SYNTHETIC-2099-20',
    'prospective',
    'healthy adults n=20',
    '20',
    '20',
    '20',
    'fasted',
    '237 mL 355 kcal liquid meal over 5 min',
    '100-mm VAS fullness',
    'free_fulltext',
    'abstract_read',
    'Table 1',
    noteRel,
    'independent',
    'methods_seen',
    '2099-01-01',
    'synthetic test fixture only',
  ].join(',');
  writeFileSync(csvPath, `${readFileSync(csvPath, 'utf8').trimEnd()}\n${csvRow}\n`, 'utf8');

  // Create synthetic scenario & independent dataset (using distinct sourceId and cohortId)
  const indScenarioRel = 'scenarios/synthetic-unseen-2099.json';
  const baseScenario = readJson('scenarios/m1-liquid-meal-levine-355.json');
  const indScenario = {
    ...baseScenario,
    id: 'synthetic-unseen-2099',
    source: 'SRC-SYNTHETIC-2099',
    expected: {
      'interoception.fullness': [18.0, 20.0, 19.0, 18.5, 18.0, 17.0],
    },
  };
  writeFileSync(join(tmp, indScenarioRel), `${JSON.stringify(indScenario, null, 2)}\n`, 'utf8');

  const indDatasetRel = 'benchmarks/datasets/independent_validation/synthetic-unseen-2099.json';
  mkdirSync(dirname(join(tmp, indDatasetRel)), { recursive: true });
  const indDataset = {
    schemaVersion: 1,
    id: 'synthetic-unseen-2099',
    title: 'Synthetic unseen independent fixture (test-only)',
    split: 'independent_validation',
    source: {
      sourceId: 'SRC-SYNTHETIC-2099',
      notePath: noteRel,
      useStatus: 'independent',
      blinding: 'methods_seen',
      population: 'healthy adults n=20',
      cohortId: 'C-SYNTHETIC-2099-20',
      conditions: 'synthetic test conditions',
      stimulus: '237 mL 355 kcal liquid meal over 5 min',
      measurement: '100-mm VAS fullness',
      timeOrigin: 'meal_end',
      timeOriginLocator: 'Table 1',
    },
    series: [
      {
        signal: 'interoception.fullness',
        unit: 'mm',
        points: [
          { timeMin: 0, n: 20, statistic: 'mean', value: 18.0, uncertainty: { type: 'sem', value: 2.0 } },
          { timeMin: 10, n: 20, statistic: 'mean', value: 20.0, uncertainty: { type: 'sem', value: 2.0 } },
          { timeMin: 20, n: 20, statistic: 'mean', value: 19.0, uncertainty: { type: 'sem', value: 2.0 } },
          { timeMin: 30, n: 20, statistic: 'mean', value: 18.5, uncertainty: { type: 'sem', value: 2.0 } },
          { timeMin: 45, n: 20, statistic: 'mean', value: 18.0, uncertainty: { type: 'sem', value: 2.0 } },
          { timeMin: 60, n: 20, statistic: 'mean', value: 17.0, uncertainty: { type: 'sem', value: 2.0 } },
        ],
      },
    ],
  };
  writeFileSync(join(tmp, indDatasetRel), `${JSON.stringify(indDataset, null, 2)}\n`, 'utf8');

  const indCaseRel = 'benchmarks/cases/synthetic-unseen-2099.json';
  const indCase = {
    schemaVersion: 1,
    id: 'synthetic-unseen-2099',
    datasetId: 'synthetic-unseen-2099',
    scenarioPath: indScenarioRel,
    manifestPath: 'body-modules.json',
    mergeNsfw: false,
    signals: ['interoception.fullness'],
    timeMap: [
      { dataTimeMin: 0, simMin: 5 },
      { dataTimeMin: 10, simMin: 15 },
      { dataTimeMin: 20, simMin: 25 },
      { dataTimeMin: 30, simMin: 35 },
      { dataTimeMin: 45, simMin: 50 },
      { dataTimeMin: 60, simMin: 65 },
    ],
  };
  writeFileSync(join(tmp, indCaseRel), `${JSON.stringify(indCase, null, 2)}\n`, 'utf8');

  const indexObj = readJson('benchmarks/index.json');
  indexObj.datasets.push({ id: 'synthetic-unseen-2099', path: indDatasetRel });
  indexObj.cases.push({ id: 'synthetic-unseen-2099', path: indCaseRel });
  writeFileSync(join(tmp, 'benchmarks/index.json'), `${JSON.stringify(indexObj, null, 2)}\n`, 'utf8');

  // Import runner/gate from tmp so body-worker.js and tmp organs share the exact same lib/parameters.js instance
  const tmpRunner = await import(pathToFileURL(join(tmp, 'tools/model-validation/runner.mjs')).href);
  const tmpGate = await import(pathToFileURL(join(tmp, 'tools/model-validation/gate.mjs')).href);

  // Verify compare-trajectory refuses independent_validation dataset
  await assert.rejects(
    () => tmpRunner.runTrajectoryComparison({ repoRoot: tmp, caseId: 'synthetic-unseen-2099' }),
    /only accepts "development" datasets/,
  );

  // Obtain exact parameterSetSha256 for body-modules.json via baseline run
  const tmpRegistry = tmpRunner.loadBenchmarkRegistry({ repoRoot: tmp });
  const candidateOverrides = {
    'interoception.fullness.mechanicalGain': 15,
    'interoception.fullness.nutrientGain': 0,
  };
  const probe = await tmpRunner.runCaseEvaluation({
    registry: tmpRegistry,
    caseId: 'synthetic-unseen-2099',
    parameterOverrides: candidateOverrides,
  });

  const rules = { minPairs: 6, maxRmse: 2.0, maxMae: 2.0, maxAbsBias: 2.0 };
  const validPlanRel = 'benchmarks/plans/synthetic-plan-pass.json';
  mkdirSync(dirname(join(tmp, validPlanRel)), { recursive: true });
  const validPlan = {
    schemaVersion: 1,
    id: 'synthetic-plan-pass',
    caseId: 'synthetic-unseen-2099',
    datasetId: 'synthetic-unseen-2099',
    targetSignal: 'interoception.fullness',
    candidate: { overrides: candidateOverrides },
    trainingDatasetIds: ['levine-2015-placebo-fullness'],
    pinnedVersions: {
      datasetSha256: sha256File(join(tmp, indDatasetRel)),
      caseSha256: sha256File(join(tmp, indCaseRel)),
      manifestSha256: probe.versions.code.manifestSha256,
      parameterSetSha256: probe.versions.parameters.setSha256,
      overridesSha256: sha256Json(candidateOverrides),
      rulesSha256: sha256Json(rules),
    },
    rules,
  };
  writeFileSync(join(tmp, validPlanRel), `${JSON.stringify(validPlan, null, 2)}\n`, 'utf8');

  // Tampered plan (rules modified after pinning)
  const tamperedPlanRel = 'benchmarks/plans/synthetic-plan-tampered.json';
  const tamperedPlan = structuredClone(validPlan);
  tamperedPlan.id = 'synthetic-plan-tampered';
  tamperedPlan.rules = { minPairs: 6, maxRmse: 99.0 };
  writeFileSync(join(tmp, tamperedPlanRel), `${JSON.stringify(tamperedPlan, null, 2)}\n`, 'utf8');

  // Leakage plan (trainingDatasetIds overlaps independent dataset)
  const leakPlanRel = 'benchmarks/plans/synthetic-plan-leak.json';
  const leakPlan = structuredClone(validPlan);
  leakPlan.id = 'synthetic-plan-leak';
  leakPlan.trainingDatasetIds = ['levine-2015-placebo-fullness', 'synthetic-unseen-2099'];
  writeFileSync(join(tmp, leakPlanRel), `${JSON.stringify(leakPlan, null, 2)}\n`, 'utf8');

  // Cohort-overlap leakage fixture: distinct sourceId, unseen blinding, but reuses Levine's cohortId C-LEVINE-2015-16
  const cohortNoteRel = 'organs/human-organs/stomach/references/notes/synthetic-cohort-overlap-2099.md';
  writeFileSync(join(tmp, cohortNoteRel), '# Synthetic cohort overlap fixture (test-only)\n', 'utf8');
  const cohortCsvRow = [
    'SRC-SYNCOHORT-2099',
    'syncohort-2099',
    'registered',
    '',
    '',
    'https://example.invalid/syncohort-2099',
    '"Synthetic Same-Cohort Arm"',
    '2099',
    'Test Journal',
    'C-LEVINE-2015-16',
    'crossover',
    'same 16 volunteers',
    '16',
    '16',
    '16',
    'fasted',
    '237 mL liquid meal',
    '100-mm VAS fullness',
    'free_fulltext',
    'abstract_read',
    'Table 1',
    cohortNoteRel,
    'independent',
    'unopened',
    '2099-01-01',
    'synthetic cohort overlap test fixture',
  ].join(',');
  writeFileSync(csvPath, `${readFileSync(csvPath, 'utf8').trimEnd()}\n${cohortCsvRow}\n`, 'utf8');

  const cohortDatasetRel = 'benchmarks/datasets/independent_validation/synthetic-cohort-overlap-2099.json';
  const cohortDataset = structuredClone(indDataset);
  cohortDataset.id = 'synthetic-cohort-overlap-2099';
  cohortDataset.source.sourceId = 'SRC-SYNCOHORT-2099';
  cohortDataset.source.notePath = cohortNoteRel;
  cohortDataset.source.blinding = 'unopened';
  cohortDataset.source.cohortId = 'C-LEVINE-2015-16';
  writeFileSync(join(tmp, cohortDatasetRel), `${JSON.stringify(cohortDataset, null, 2)}\n`, 'utf8');

  const cohortScenarioRel = 'scenarios/synthetic-cohort-overlap-2099.json';
  writeFileSync(
    join(tmp, cohortScenarioRel),
    `${JSON.stringify({ ...indScenario, id: 'synthetic-cohort-overlap-2099', source: 'SRC-SYNCOHORT-2099' }, null, 2)}\n`,
    'utf8',
  );
  const cohortCaseRel = 'benchmarks/cases/synthetic-cohort-overlap-2099.json';
  writeFileSync(
    join(tmp, cohortCaseRel),
    `${JSON.stringify({ ...indCase, id: 'synthetic-cohort-overlap-2099', datasetId: 'synthetic-cohort-overlap-2099', scenarioPath: cohortScenarioRel }, null, 2)}\n`,
    'utf8',
  );
  const cohortPlanRel = 'benchmarks/plans/synthetic-plan-cohort-leak.json';
  const cohortPlan = structuredClone(validPlan);
  cohortPlan.id = 'synthetic-plan-cohort-leak';
  cohortPlan.caseId = 'synthetic-cohort-overlap-2099';
  cohortPlan.datasetId = 'synthetic-cohort-overlap-2099';
  cohortPlan.pinnedVersions.datasetSha256 = sha256File(join(tmp, cohortDatasetRel));
  cohortPlan.pinnedVersions.caseSha256 = sha256File(join(tmp, cohortCaseRel));
  writeFileSync(join(tmp, cohortPlanRel), `${JSON.stringify(cohortPlan, null, 2)}\n`, 'utf8');

  indexObj.datasets.push({ id: 'synthetic-cohort-overlap-2099', path: cohortDatasetRel });
  indexObj.cases.push({ id: 'synthetic-cohort-overlap-2099', path: cohortCaseRel });
  indexObj.plans.push(
    { id: 'synthetic-plan-pass', path: validPlanRel },
    { id: 'synthetic-plan-tampered', path: tamperedPlanRel },
    { id: 'synthetic-plan-leak', path: leakPlanRel },
    { id: 'synthetic-plan-cohort-leak', path: cohortPlanRel },
  );
  writeFileSync(join(tmp, 'benchmarks/index.json'), `${JSON.stringify(indexObj, null, 2)}\n`, 'utf8');

  // 1. Valid pre-specified plan evaluates and passes without auto-promoting parameter JSON
  const beforeTmpParamSha = loadParameterCatalog(tmp).setSha256;
  const passReport = await tmpGate.runIndependentValidationPlan({ repoRoot: tmp, planId: 'synthetic-plan-pass' });
  const afterTmpParamSha = loadParameterCatalog(tmp).setSha256;
  assert.equal(beforeTmpParamSha, afterTmpParamSha);
  assert.equal(passReport.gateStatus, 'evaluated');
  assert.equal(passReport.decision.verdict, 'pass');
  assert.equal(passReport.parameterPromotion, 'manual_review_required');
  assert.equal(passReport.parameterFilesWritten, false);

  // 2. Tampered plan is blocked by PINNED_VERSION_MISMATCH
  const tamperedReport = await tmpGate.runIndependentValidationPlan({ repoRoot: tmp, planId: 'synthetic-plan-tampered' });
  assert.equal(tamperedReport.gateStatus, 'blocked');
  assert.equal(tamperedReport.evaluation, null);
  assert.ok(tamperedReport.reasons.some((r) => r.code === 'PINNED_VERSION_MISMATCH'));

  // 3. Leakage plan is blocked by DATA_LEAKAGE_DATASET_ID_OVERLAP & TRAINING_DATASET_NOT_DEVELOPMENT
  const leakReport = await tmpGate.runIndependentValidationPlan({ repoRoot: tmp, planId: 'synthetic-plan-leak' });
  assert.equal(leakReport.gateStatus, 'blocked');
  assert.equal(leakReport.evaluation, null);
  assert.ok(leakReport.reasons.some((r) => r.code === 'DATA_LEAKAGE_DATASET_ID_OVERLAP'));

  // 4. Same-cohort crossover arm reuse is blocked by DATA_LEAKAGE_COHORT_OVERLAP
  const cohortLeakReport = await tmpGate.runIndependentValidationPlan({ repoRoot: tmp, planId: 'synthetic-plan-cohort-leak' });
  assert.equal(cohortLeakReport.gateStatus, 'blocked');
  assert.equal(cohortLeakReport.evaluation, null);
  assert.ok(cohortLeakReport.reasons.some((r) => r.code === 'DATA_LEAKAGE_COHORT_OVERLAP'));
});
