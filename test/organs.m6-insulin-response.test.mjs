import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createBody } from '../gateway/creation.js';
import {
  buildControlCreationSpec,
  defaultLowResponseCreationPath,
  defaultScenarioPath,
  repoRoot,
  runM6Comparison,
  runM6IncretinSwitchComparison,
} from '../tools/verify-m6-insulin-response.mjs';

function makeTempDir(t) {
  const base = join(tmpdir(), 'dsh-body');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'm6-test.'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

test('default body manifest and liver/muscle insulin sensitivity defaults remain untouched', () => {
  const defaultManifest = readJson(join(repoRoot, 'body-modules.json'));
  const lowCreate = readJson(defaultLowResponseCreationPath);
  const lowPresetDir = dirname(defaultLowResponseCreationPath);
  const liverParams = readJson(join(repoRoot, 'organs', 'human-organs', 'liver', 'glycogen.parameters.json'));
  const muscleParams = readJson(join(repoRoot, 'organs', 'human-organs', 'skeletal-muscle', 'glucose-uptake.parameters.json'));

  assert.deepEqual(
    lowCreate.startupScripts.map((entry) => resolve(lowPresetDir, entry)),
    (defaultManifest.startupScripts ?? []).map((entry) => resolve(repoRoot, entry)),
  );
  assert.deepEqual(
    lowCreate.scripts.map((entry) => resolve(lowPresetDir, typeof entry === 'string' ? entry : entry.path)),
    defaultManifest.scripts.map((entry) => resolve(repoRoot, typeof entry === 'string' ? entry : entry.path)),
  );
  assert.deepEqual(lowCreate.profile, { weightKg: 75, heightCm: 170 });
  assert.deepEqual(lowCreate.parameters, {
    'liver.insulinSensitivity': 0.125,
    'muscleGlucose.insulinSensitivity': 0.25,
  });

  const defaultLiverSensitivity = liverParams.parameters.find((p) => p.id === 'liver.insulinSensitivity');
  const defaultMuscleSensitivity = muscleParams.parameters.find((p) => p.id === 'muscleGlucose.insulinSensitivity');
  assert.equal(defaultLiverSensitivity?.value, 0.5);
  assert.equal(defaultLiverSensitivity?.status, 'design');
  assert.equal(defaultMuscleSensitivity?.value, 1);
  assert.equal(defaultMuscleSensitivity?.status, 'design');
  assert.equal(defaultManifest.scripts.length, 49);
});

test('low-insulin-response preset creates v3 checkpoint with identical initial state and expected parameter diff', async (t) => {
  const dir = makeTempDir(t);
  const controlCreatePath = join(dir, 'control.body-create.json');
  const controlStatePath = join(dir, 'control.body-state.json');
  const lowStatePath = join(dir, 'low.body-state.json');
  const controlSpec = buildControlCreationSpec(dir);

  writeFileSync(controlCreatePath, JSON.stringify(controlSpec, null, 2));

  const controlCreated = await createBody({ creationPath: controlCreatePath, statePath: controlStatePath });
  const lowCreated = await createBody({ creationPath: defaultLowResponseCreationPath, statePath: lowStatePath });

  assert.equal(controlCreated.moduleIds.length, 49);
  assert.deepEqual(lowCreated.moduleIds, controlCreated.moduleIds);

  const controlCheckpoint = readJson(controlStatePath);
  const lowCheckpoint = readJson(lowStatePath);
  assert.deepEqual(lowCheckpoint.snapshot.parts, controlCheckpoint.snapshot.parts);
  assert.deepEqual(lowCheckpoint.bodyDefinition.parameters, {
    'liver.insulinSensitivity': 0.125,
    'muscleGlucose.insulinSensitivity': 0.25,
  });
});

test('M6 360-minute standard 75g meal comparison diverges with mass conservation and documents hepatic output boundary', async () => {
  const result = await runM6Comparison({ scenarioPath: defaultScenarioPath, durationMin: 360 });
  const recorded = readJson(join(repoRoot, 'scenarios', 'm6-standard-meal-75g.result.json'));

  assert.equal(result.initialStateIdentical, true);
  assert.equal(result.moduleCount, 49);
  assert.deepEqual(result.parameterDiff, {
    'liver.insulinSensitivity': { control: 0.5, lowResponse: 0.125 },
    'muscleGlucose.insulinSensitivity': { control: 1, lowResponse: 0.25 },
  });

  const { control, lowResponse } = result.arms;
  assert.ok(control.summary.otherGlucoseFlux.maxPoolResidualG <= 1e-6);
  assert.ok(lowResponse.summary.otherGlucoseFlux.maxPoolResidualG <= 1e-6);
  assert.ok(control.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);
  assert.ok(lowResponse.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);

  // Higher and delayed postprandial glucose curve in the low insulin sensitivity preset
  assert.ok(lowResponse.summary.glucose.peakMgDl > control.summary.glucose.peakMgDl);
  assert.ok(lowResponse.summary.glucose.peakMin > control.summary.glucose.peakMin);
  assert.ok(lowResponse.summary.glucose.twoHourMgDl > control.summary.glucose.twoHourMgDl);
  assert.ok(lowResponse.summary.glucose.iAuc0to180MgMinDl > control.summary.glucose.iAuc0to180MgMinDl);
  assert.ok(lowResponse.summary.glucose.iAuc0to360MgMinDl > control.summary.glucose.iAuc0to360MgMinDl);

  // Compensatory insulin increase (intact pancreas response)
  assert.ok(lowResponse.summary.insulin.peakPmolL > control.summary.insulin.peakPmolL);
  assert.ok(lowResponse.summary.insulin.iAuc0to360PmolMinL > control.summary.insulin.iAuc0to360PmolMinL);

  // Lower insulin-stimulated muscle glucose uptake and hepatic net glycogen retention
  assert.ok(lowResponse.summary.muscle.cumulativeUptakeG < control.summary.muscle.cumulativeUptakeG);
  assert.ok(lowResponse.summary.muscle.uptake0to180G < control.summary.muscle.uptake0to180G);
  assert.ok(lowResponse.summary.muscle.netGlycogenGainG < control.summary.muscle.netGlycogenGainG);
  assert.ok(lowResponse.summary.liver.netGlycogenDeltaG < control.summary.liver.netGlycogenDeltaG);

  // Direct insulin suppression of hepatic glucose output: low insulin sensitivity yields higher 0-3h & 0-6h HGO
  assert.ok(lowResponse.summary.liver.output0to180G > control.summary.liver.output0to180G);
  assert.ok(lowResponse.summary.liver.cumulativeOutputG > control.summary.liver.cumulativeOutputG);
  assert.ok(lowResponse.summary.liver.nadirOutputGPerMin > control.summary.liver.nadirOutputGPerMin);
  assert.ok(lowResponse.summary.liver.maxOutputSuppressionPct < control.summary.liver.maxOutputSuppressionPct);
  assert.ok(control.summary.liver.output0to180G < 180 * 0.096);
  assert.ok(lowResponse.summary.liver.output0to180G < 180 * 0.096);

  // Saved result file matches reproducible run in full (including metadata and timeSeries)
  assert.deepEqual(result, recorded);
});

test('M6 low-response parameters preserve exact fasting baseline and mass conservation over 180 minutes', async (t) => {
  const dir = makeTempDir(t);
  const fastingScenarioPath = join(dir, 'fasting.json');
  writeFileSync(fastingScenarioPath, JSON.stringify({
    id: 'm6-fasting-baseline',
    protocol: { actions: [] },
    observe: { atMin: [0, 60, 120, 180] },
  }));

  const fasting = await runM6Comparison({ scenarioPath: fastingScenarioPath, durationMin: 180 });
  const { control, lowResponse } = fasting.arms;

  assert.equal(fasting.initialStateIdentical, true);
  assert.ok(control.summary.otherGlucoseFlux.maxPoolResidualG <= 1e-6);
  assert.ok(lowResponse.summary.otherGlucoseFlux.maxPoolResidualG <= 1e-6);
  assert.ok(control.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);
  assert.ok(lowResponse.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);

  assert.equal(control.summary.glucose.peakMgDl, 90);
  assert.equal(lowResponse.summary.glucose.peakMgDl, 90);
  assert.equal(control.summary.glucose.iAuc0to180MgMinDl, 0);
  assert.equal(lowResponse.summary.glucose.iAuc0to180MgMinDl, 0);
  assert.equal(control.summary.insulin.peakPmolL, 60);
  assert.equal(lowResponse.summary.insulin.peakPmolL, 60);

  assert.equal(control.summary.liver.cumulativeOutputG, 17.28);
  assert.equal(lowResponse.summary.liver.cumulativeOutputG, 17.28);
  assert.equal(control.summary.liver.cumulativeStorageG, 0);
  assert.equal(lowResponse.summary.liver.cumulativeStorageG, 0);
  assert.equal(control.summary.muscle.cumulativeUptakeG, 0);
  assert.equal(lowResponse.summary.muscle.cumulativeUptakeG, 0);
});

test('M6 low-response parameters persist identically across a mid-meal Gateway stop and restart', async () => {
  const continuous = await runM6Comparison({ scenarioPath: defaultScenarioPath, durationMin: 180 });
  const restarted = await runM6Comparison({
    scenarioPath: defaultScenarioPath,
    durationMin: 180,
    restartAtMinute: 60,
  });

  assert.deepEqual(restarted.comparison, continuous.comparison);
  assert.deepEqual(restarted.arms.lowResponse.summary, continuous.arms.lowResponse.summary);
  assert.deepEqual(restarted.arms.lowResponse.timeSeries, continuous.arms.lowResponse.timeSeries);
});

test('M6 75g mixed meal incretin switch ON vs OFF reproduces pre-incretin baseline when OFF and amplifies beta-cell insulin when ON', async () => {
  const result = await runM6IncretinSwitchComparison({ scenarioPath: defaultScenarioPath, durationMin: 360 });
  const recorded = readJson(join(repoRoot, 'scenarios', 'm6-incretin-switch-75g.result.json'));

  assert.equal(result.initialStateIdentical, true);
  assert.equal(result.moduleCount, 49);
  assert.deepEqual(result.parameterDiff, {
    'pancreasEndocrine.insulin.incretinGain': { incretinOff: 0, incretinOn: 2 },
  });

  const { incretinOff, incretinOn } = result.arms;
  assert.ok(incretinOff.summary.otherGlucoseFlux.maxPoolResidualG <= 1e-6);
  assert.ok(incretinOn.summary.otherGlucoseFlux.maxPoolResidualG <= 1e-6);
  assert.ok(incretinOff.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);
  assert.ok(incretinOn.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);

  // Switch OFF keeps the pre-incretin 75 g mixed meal shape; the exact 0-6 h
  // baseline values below include the default ADH/GFR circadian modulation.
  assert.equal(incretinOff.summary.glucose.peakMgDl, 118.29);
  assert.equal(incretinOff.summary.glucose.peakMin, 78);
  assert.equal(incretinOff.summary.glucose.twoHourMgDl, 115.7);
  assert.equal(incretinOff.summary.glucose.iAuc0to180MgMinDl, 3849.47);
  assert.equal(incretinOff.summary.glucose.iAuc0to360MgMinDl, 6333.48);
  assert.equal(incretinOff.summary.insulin.peakPmolL, 94.48);
  assert.equal(incretinOff.summary.insulin.peakMin, 99);
  assert.equal(incretinOff.summary.insulin.iAuc0to360PmolMinL, 7739.15);
  assert.equal(incretinOff.summary.liver.output0to180G, 12.6711);
  assert.equal(incretinOff.summary.muscle.uptake0to180G, 16.9296);

  // Switch ON raises postprandial insulin peak/AUCs and lowers glucose peak/AUCs
  assert.ok(incretinOn.summary.incretin.peakRelative > 1);
  assert.ok(incretinOn.summary.insulin.peakPmolL > incretinOff.summary.insulin.peakPmolL);
  assert.ok(incretinOn.summary.insulin.iAuc0to180PmolMinL > incretinOff.summary.insulin.iAuc0to180PmolMinL);
  assert.ok(incretinOn.summary.insulin.iAuc0to360PmolMinL > incretinOff.summary.insulin.iAuc0to360PmolMinL);
  assert.ok(incretinOn.summary.glucose.peakMgDl < incretinOff.summary.glucose.peakMgDl);
  assert.ok(incretinOn.summary.glucose.iAuc0to180MgMinDl < incretinOff.summary.glucose.iAuc0to180MgMinDl);
  assert.ok(incretinOn.summary.glucose.iAuc0to360MgMinDl < incretinOff.summary.glucose.iAuc0to360MgMinDl);
  assert.ok(incretinOn.summary.liver.output0to180G < incretinOff.summary.liver.output0to180G);
  assert.ok(incretinOn.summary.muscle.uptake0to180G > incretinOff.summary.muscle.uptake0to180G);

  // Saved result matches reproducible run in full (including metadata and timeSeries)
  assert.deepEqual(result, recorded);
});

test('incretin switch ON vs OFF preserves identical fasting baseline over 180 minutes and persists across restart', async (t) => {
  const dir = makeTempDir(t);
  const fastingScenarioPath = join(dir, 'fasting-incretin.json');
  writeFileSync(fastingScenarioPath, JSON.stringify({
    id: 'm6-incretin-fasting-baseline',
    protocol: { actions: [] },
    observe: { atMin: [0, 60, 120, 180] },
  }));

  const fasting = await runM6IncretinSwitchComparison({ scenarioPath: fastingScenarioPath, durationMin: 180 });
  const { incretinOff, incretinOn } = fasting.arms;
  assert.deepEqual(incretinOn.summary, incretinOff.summary);
  assert.equal(incretinOn.summary.incretin.peakRelative, 1);
  assert.equal(incretinOn.summary.glucose.peakMgDl, 90);
  assert.equal(incretinOn.summary.insulin.peakPmolL, 60);
  assert.equal(incretinOn.summary.liver.cumulativeOutputG, 17.28);

  const continuous = await runM6IncretinSwitchComparison({ scenarioPath: defaultScenarioPath, durationMin: 180 });
  const restarted = await runM6IncretinSwitchComparison({
    scenarioPath: defaultScenarioPath,
    durationMin: 180,
    restartAtMinute: 60,
  });
  assert.deepEqual(restarted.comparison, continuous.comparison);
  assert.deepEqual(restarted.arms.incretinOff.summary, continuous.arms.incretinOff.summary);
  assert.deepEqual(restarted.arms.incretinOn.summary, continuous.arms.incretinOn.summary);
  assert.deepEqual(restarted.arms.incretinOff.timeSeries, continuous.arms.incretinOff.timeSeries);
  assert.deepEqual(restarted.arms.incretinOn.timeSeries, continuous.arms.incretinOn.timeSeries);
});

test('dsh-ny2: M6 verifier expands catalog preset scenarios and consumes startTime/timezone instead of running zero-carb fasting', async () => {
  const breakfastPath = join(repoRoot, 'scenarios', 'breakfast-regular-milk.json');
  const res = await runM6Comparison({ scenarioPath: breakfastPath, durationMin: 180 });
  const { control, lowResponse } = res.arms;
  assert.ok(control.summary.glucose.peakMgDl > 100, `expected postprandial glucose rise, got ${control.summary.glucose.peakMgDl}`);
  assert.ok(control.summary.glucose.iAuc0to180MgMinDl > 1000);
  assert.ok(control.summary.insulin.peakPmolL > 90);
  assert.ok(lowResponse.summary.glucose.peakMgDl > control.summary.glucose.peakMgDl);
  assert.ok(control.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);
  assert.ok(lowResponse.summary.otherGlucoseFlux.maxWholeBodyResidualG <= 1e-6);
});

test('dsh-ny2: M6 verifier rejects out-of-window atMin and unsupported semantic top-level/observe keys', async (t) => {
  const dir = makeTempDir(t);
  const writeScenario = (name, data) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(data));
    return p;
  };

  for (const [label, data] of [
    ['out-of-window-atMin', {
      id: 'bad-win',
      protocol: { actions: [{ atMin: 10, type: 'eat', volumeMl: 200, energyKcal: 200, carbohydrateG: 30, mealKind: 'solid' }] },
      observe: { atMin: [0, 10] },
    }],
    ['negative-atMin', {
      id: 'bad-neg',
      protocol: { actions: [{ atMin: -1, type: 'eat', volumeMl: 200, energyKcal: 200, carbohydrateG: 30, mealKind: 'solid' }] },
      observe: { atMin: [0, 10] },
    }],
    ['baseline', {
      id: 'bad-baseline',
      baseline: { 'glucose.concentrationMgDl': 110 },
      protocol: { actions: [] },
      observe: { atMin: [0, 10] },
    }],
    ['profile', {
      id: 'bad-profile',
      profile: { weightKg: 60 },
      protocol: { actions: [] },
      observe: { atMin: [0, 10] },
    }],
    ['parameters', {
      id: 'bad-parameters',
      parameters: { 'glucose.baselineConcentrationMgDl': 95 },
      protocol: { actions: [] },
      observe: { atMin: [0, 10] },
    }],
    ['postMealMin', {
      id: 'bad-postmeal',
      protocol: { actions: [] },
      observe: { atMin: [0, 10], postMealMin: [10] },
    }],
    ['unknown-key', {
      id: 'bad-unknown',
      foo: 123,
      protocol: { actions: [] },
      observe: { atMin: [0, 10] },
    }],
    ['naive-start-time', {
      id: 'bad-naive-clock',
      startTime: '2026-12-08T08:00:00',
      protocol: { actions: [] },
      observe: { atMin: [0, 10] },
    }],
  ]) {
    const sPath = writeScenario(`${label}.json`, data);
    await assert.rejects(
      () => runM6Comparison({ scenarioPath: sPath, durationMin: 10 }),
      Error,
      `expected rejection for ${label}`,
    );
  }
});
