import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createBody } from '../gateway/creation.js';
import { isPlainObject as isRecord } from '../json-safe.js';
import { heartbeat as produceRenalGlucose } from '../organs/human-organs/kidney/gluconeogenesis.ts';
import { parseStartTimeAndTimezone } from './replay.mjs';
import { buildScenarioActionsByMinute } from './scenario-actions.mjs';

export const repoRoot = fileURLToPath(new URL('..', import.meta.url));
export const defaultScenarioPath = join(repoRoot, 'scenarios', 'm6-standard-meal-75g.json');
export const defaultLowResponseCreationPath = join(
  repoRoot,
  'organs',
  'presets',
  'low-insulin-response',
  'body-create.json',
);

const ROUND_SECONDS = 60;
const DEFAULT_NOW_MS = Date.UTC(2026, 11, 1, 8, 0, 0);
const BALANCE_TOLERANCE_G = 1e-6;
const MUSCLE_REGION_IDS = ['muscleHead', 'muscleTrunk', 'muscleLimbs'];

export function loadScenario(scenarioPath = defaultScenarioPath) {
  return JSON.parse(readFileSync(scenarioPath, 'utf8'));
}

export function buildControlCreationSpec(targetDir, parameterOverrides = {}, timezoneOffsetMin = null) {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'body-modules.json'), 'utf8'));
  const toCreationPath = (entry) => relative(targetDir, resolve(repoRoot, entry));
  return {
    schemaVersion: 1,
    startupScripts: (manifest.startupScripts ?? []).map(toCreationPath),
    scripts: manifest.scripts.map((entry) => (
      typeof entry === 'string'
        ? toCreationPath(entry)
        : { ...entry, path: toCreationPath(entry.path) }
    )),
    profile: {
      weightKg: 75,
      heightCm: 170,
      ...(timezoneOffsetMin !== null ? { timezoneOffsetMin } : {}),
    },
    parameters: { ...parameterOverrides },
    catchUpMinutes: manifest.catchUpMinutes ?? 720,
    scriptTimeoutMs: manifest.scriptTimeoutMs ?? 10_000,
  };
}

const M6_ALLOWED_SCENARIO_KEYS = new Set([
  'id',
  'protocol',
  'observe',
  'source',
  'note',
  'expected',
  'startTime',
  'timezone',
]);
const M6_UNSUPPORTED_SEMANTIC_KEYS = new Set(['baseline', 'profile', 'parameters']);
const M6_ALLOWED_OBSERVE_KEYS = new Set(['atMin', 'signals']);

function validateM6Scenario(scenario) {
  if (!isRecord(scenario)) {
    throw new Error('M6 scenario must be a plain JSON object');
  }
  if (typeof scenario.id !== 'string' || !scenario.id.trim()) {
    throw new Error('M6 scenario requires a non-empty string id');
  }
  for (const key of Object.keys(scenario)) {
    if (M6_UNSUPPORTED_SEMANTIC_KEYS.has(key)) {
      throw new Error(
        `M6 verifier does not support scenario.${key} (controlled comparison arms fix creation profile/parameters/baseline); use tools/replay.mjs instead`,
      );
    }
    if (!M6_ALLOWED_SCENARIO_KEYS.has(key)) {
      throw new Error(`Unsupported top-level key "${key}" in M6 scenario "${scenario.id}"`);
    }
  }
  if (!isRecord(scenario.protocol)) {
    throw new Error(`M6 scenario "${scenario.id}" requires a protocol object`);
  }
  if (!isRecord(scenario.observe)) {
    throw new Error(`M6 scenario "${scenario.id}" requires an observe object`);
  }
  for (const key of Object.keys(scenario.observe)) {
    if (key === 'postMealMin') {
      throw new Error(
        `M6 verifier does not support scenario.observe.postMealMin in "${scenario.id}"; use scenario.observe.atMin`,
      );
    }
    if (!M6_ALLOWED_OBSERVE_KEYS.has(key)) {
      throw new Error(`Unsupported key "observe.${key}" in M6 scenario "${scenario.id}"`);
    }
  }
  if (!Array.isArray(scenario.observe.atMin)) {
    throw new Error(`M6 scenario "${scenario.id}" requires observe.atMin array`);
  }
  for (const minute of scenario.observe.atMin) {
    if (typeof minute !== 'number' || !Number.isInteger(minute) || minute < 0) {
      throw new Error(`M6 scenario "${scenario.id}" observe.atMin entries must be non-negative integers`);
    }
  }
  if (scenario.startTime !== undefined || scenario.timezone !== undefined) {
    return parseStartTimeAndTimezone(scenario.startTime, scenario.timezone, undefined);
  }
  return null;
}

function buildLowResponseCreationSpecWithTimezone(sourceCreationPath, targetDir, timezoneOffsetMin) {
  if (timezoneOffsetMin === null || timezoneOffsetMin === undefined) {
    return sourceCreationPath;
  }
  const sourceDir = dirname(resolve(sourceCreationPath));
  const raw = JSON.parse(readFileSync(sourceCreationPath, 'utf8'));
  const toTargetRelative = (entry) => relative(targetDir, resolve(sourceDir, entry));
  const patched = {
    ...raw,
    startupScripts: (raw.startupScripts ?? []).map(toTargetRelative),
    scripts: (raw.scripts ?? []).map((entry) => (
      typeof entry === 'string'
        ? toTargetRelative(entry)
        : { ...entry, path: toTargetRelative(entry.path) }
    )),
    profile: {
      ...(isRecord(raw.profile) ? raw.profile : {}),
      timezoneOffsetMin,
    },
  };
  const patchedPath = join(targetDir, 'low-response.body-create.json');
  writeFileSync(patchedPath, JSON.stringify(patched, null, 2));
  return patchedPath;
}

function sumMuscleRegionField(parts, field) {
  return MUSCLE_REGION_IDS.reduce((sum, regionId) => sum + (parts[regionId]?.[field] ?? 0), 0);
}

function queueCarbohydrateG(parts) {
  const queue = parts.stomach?.mealQueue ?? [];
  return queue.reduce((sum, slice) => sum + (slice.remainingCarbohydrateG ?? 0), 0);
}

function renalGlucoseInG(previousParts) {
  let outputG = 0;
  produceRenalGlucose({
    read: (partId) => previousParts[partId],
    dt: ROUND_SECONDS,
    write() {},
    transfer(_fromPart, _fromField, _toPart, _toField, amount) {
      outputG = amount;
    },
  });
  return outputG;
}

function assertAllFinite(value, path = 'parts') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be finite, got ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllFinite(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      assert.notEqual(entry, undefined, `${path}.${key} must not be undefined`);
      assertAllFinite(entry, `${path}.${key}`);
    }
  }
}

function flattenEffectiveParameters(checkpoint) {
  const parameterFiles = checkpoint.bodyDefinition?.parameterFiles ?? {};
  const flat = {};
  for (const entries of Object.values(parameterFiles)) {
    if (entries && typeof entries === 'object') {
      for (const [id, value] of Object.entries(entries)) {
        flat[id] = value;
      }
    }
  }
  const overrides = checkpoint.bodyDefinition?.parameters ?? {};
  for (const [id, value] of Object.entries(overrides)) {
    flat[id] = value;
  }
  return flat;
}

function resolveParameterDiff(leftCheckpoint, rightCheckpoint) {
  const leftParams = flattenEffectiveParameters(leftCheckpoint);
  const rightParams = flattenEffectiveParameters(rightCheckpoint);
  assert.ok(Object.keys(leftParams).length > 0, 'control checkpoint must record bodyDefinition.parameterFiles');
  assert.ok(Object.keys(rightParams).length > 0, 'low-response checkpoint must record bodyDefinition.parameterFiles');
  const allKeys = [...new Set([...Object.keys(leftParams), ...Object.keys(rightParams)])].sort();
  const diffs = {};
  for (const key of allKeys) {
    if (leftParams[key] !== rightParams[key]) {
      diffs[key] = { control: leftParams[key] ?? null, lowResponse: rightParams[key] ?? null };
    }
  }
  return diffs;
}

function roundNum(value, digits = 4) {
  return Number(value.toFixed(digits));
}

function sampleObservation(minute, parts, totals) {
  return {
    simMin: minute,
    glucoseMgDl: roundNum(parts.glucose.concentrationMgDl, 4),
    glucoseMassG: roundNum(parts.glucose.glucoseMassG, 4),
    excessMassG: roundNum(parts.glucose.excessMassG, 4),
    incretinRelative: roundNum(parts.smallIntestine.incretinRelative ?? 1, 4),
    insulinPmolL: roundNum(parts.pancreasEndocrine.insulinPmolL, 4),
    glucagonRelative: roundNum(parts.pancreasEndocrine.glucagonRelative, 4),
    liverOutputGPerMin: roundNum(parts.liver.outputG, 6),
    liverStorageRequestGPerMin: roundNum(parts.liver.storageRequestG, 6),
    liverStorageGPerMin: roundNum(parts.liver.storageG, 6),
    liverGlycogenG: roundNum(parts.liver.glycogenG, 4),
    muscleUptakeRequestGPerMin: roundNum(parts.muscleGlucose.uptakeRequestG, 6),
    muscleUptakeGPerMin: roundNum(parts.muscleGlucose.uptakeG, 6),
    muscleGlycogenTotalG: roundNum(sumMuscleRegionField(parts, 'glycogenG'), 4),
    renalExcretedG: roundNum(parts.kidneyGlucose.excretedGlucoseG, 6),
    disposedGlucoseG: roundNum(parts.glucose.disposedGlucoseG, 6),
    cumLiverOutputG: roundNum(totals.liverOutputG, 4),
    cumLiverStorageG: roundNum(totals.liverStorageG, 4),
    cumMuscleUptakeG: roundNum(totals.muscleUptakeG, 4),
    cumRenalGngG: roundNum(totals.renalGngG, 4),
    cumDisposedG: roundNum(totals.disposedG, 4),
  };
}

function computeTrapezoidalIAuc(values, baseline) {
  if (values.length < 2) return 0;
  let area = 0;
  for (let i = 1; i < values.length; i += 1) {
    const prevExcess = Math.max(0, values[i - 1] - baseline);
    const currExcess = Math.max(0, values[i] - baseline);
    area += 0.5 * (prevExcess + currExcess);
  }
  return area;
}

function computeTrapezoidalTotalAuc(values) {
  if (values.length < 2) return 0;
  let area = 0;
  for (let i = 1; i < values.length; i += 1) {
    area += 0.5 * (values[i - 1] + values[i]);
  }
  return area;
}

async function runSingleArm({
  name,
  creationPath,
  statePath,
  scenario,
  totalMinutes,
  nowMs,
  restartAtMinute = null,
}) {
  let clockMs = nowMs;
  const now = () => clockMs;
  const created = await createBody({ creationPath, statePath, now });
  const checkpointData = JSON.parse(readFileSync(statePath, 'utf8'));

  const boot = () => startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    heartbeatIntervalMs: ROUND_SECONDS * 1000,
    now,
  });

  let gateway = boot();
  try {
    await gateway.ready;
    const initial = gateway.getState().parts;
    const initialMuscleGlycogenG = sumMuscleRegionField(initial, 'glycogenG');
    const initialLiverGlycogenG = initial.liver.glycogenG;
    const initialGlucoseMassG = initial.glucose.glucoseMassG;
    const baselineGlucoseMgDl = initial.glucose.concentrationMgDl;
    const baselineInsulinPmolL = initial.pancreasEndocrine.insulinPmolL;

    const actionsByMinute = buildScenarioActionsByMinute(scenario.protocol?.actions, {
      maxRound: totalMinutes,
      assignIdPrefix: scenario.id,
    });

    const observeSet = new Set(scenario.observe?.atMin ?? []);
    const totals = {
      ingestedCarbG: 0,
      liverOutputG: 0,
      liverStorageG: 0,
      muscleUptakeG: 0,
      renalGngG: 0,
      renalExcretedG: 0,
      disposedG: 0,
      regionConsumedG: 0,
    };

    const timeSeries = [];
    if (observeSet.has(0)) {
      timeSeries.push(sampleObservation(0, initial, totals));
    }

    const glucoseCurve = [initial.glucose.concentrationMgDl];
    const insulinCurve = [initial.pancreasEndocrine.insulinPmolL];
    const incretinCurve = [initial.smallIntestine.incretinRelative ?? 1];
    const liverOutputSeries = [initial.liver.outputG];
    const liverStorageSeries = [initial.liver.storageG];
    const muscleUptakeSeries = [initial.muscleGlucose.uptakeG];

    let previous = initial;
    let maxPoolResidualG = 0;
    let maxWholeBodyResidualG = 0;
    const submittedIds = [];

    for (let round = 1; round <= totalMinutes; round += 1) {
      const due = actionsByMinute.get(round - 1) ?? [];
      for (const action of due) {
        const { atMin: _atMin, ...payload } = action;
        const response = gateway.submitAction(payload);
        assert.equal(response.statusCode, 202, `${name} submit ${action.id}`);
        submittedIds.push(action.id);
        totals.ingestedCarbG += payload.carbohydrateG ?? 0;
      }

      clockMs += ROUND_SECONDS * 1000;
      const tickResult = await gateway.tick();
      assert.deepEqual(tickResult, { ran: true, failed: false }, `${name} round ${round}`);

      const snapshot = gateway.getState();
      assert.equal(snapshot.simulatedSeconds, round * ROUND_SECONDS);
      const parts = snapshot.parts;
      assertAllFinite(parts, `${name}.round${round}`);

      const renalInG = renalGlucoseInG(previous);
      const glucoseInG = parts.smallIntestine.absorbedCarbohydrateG + parts.liver.outputG + renalInG;
      const glucoseOutG = parts.glucose.disposedGlucoseG
        + parts.liver.storageG
        + parts.muscleGlucose.uptakeG
        + parts.kidneyGlucose.excretedGlucoseG;
      const poolResidual = Math.abs(
        (parts.glucose.glucoseMassG - previous.glucose.glucoseMassG) + glucoseOutG - glucoseInG,
      );
      assert.ok(
        poolResidual <= BALANCE_TOLERANCE_G,
        `${name} round ${round}: glucose pool residual ${poolResidual}`,
      );
      maxPoolResidualG = Math.max(maxPoolResidualG, poolResidual);

      totals.liverOutputG += parts.liver.outputG;
      totals.liverStorageG += parts.liver.storageG;
      totals.muscleUptakeG += parts.muscleGlucose.uptakeG;
      totals.renalGngG += renalInG;
      totals.renalExcretedG += parts.kidneyGlucose.excretedGlucoseG;
      totals.disposedG += parts.glucose.disposedGlucoseG;
      totals.regionConsumedG += sumMuscleRegionField(parts, 'glycogenConsumedG');

      const wholeBodyLeft = totals.ingestedCarbG + totals.renalGngG;
      const wholeBodyRight = parts.stomach.carbohydrateG
        + queueCarbohydrateG(parts)
        + parts.smallIntestine.carbohydrateG
        + (parts.glucose.glucoseMassG - initialGlucoseMassG)
        + totals.disposedG
        + totals.renalExcretedG
        + (sumMuscleRegionField(parts, 'glycogenG') - initialMuscleGlycogenG)
        + sumMuscleRegionField(parts, 'uptakeG')
        + parts.muscleGlucose.uptakeG
        + totals.regionConsumedG
        + (parts.liver.glycogenG - initialLiverGlycogenG)
        + parts.liver.storageG;
      const wholeBodyResidual = Math.abs(wholeBodyRight - wholeBodyLeft);
      assert.ok(
        wholeBodyResidual <= BALANCE_TOLERANCE_G,
        `${name} round ${round}: whole-body carb residual ${wholeBodyResidual}`,
      );
      maxWholeBodyResidualG = Math.max(maxWholeBodyResidualG, wholeBodyResidual);

      glucoseCurve.push(parts.glucose.concentrationMgDl);
      insulinCurve.push(parts.pancreasEndocrine.insulinPmolL);
      incretinCurve.push(parts.smallIntestine.incretinRelative ?? 1);
      liverOutputSeries.push(parts.liver.outputG);
      liverStorageSeries.push(parts.liver.storageG);
      muscleUptakeSeries.push(parts.muscleGlucose.uptakeG);

      if (observeSet.has(round)) {
        timeSeries.push(sampleObservation(round, parts, totals));
      }

      if (restartAtMinute !== null && round === restartAtMinute) {
        await gateway.stop();
        gateway = boot();
        await gateway.ready;
        assert.deepEqual(gateway.getState().parts, parts, `${name} restart state at ${round} min`);
      }

      previous = parts;
    }

    for (const actionId of submittedIds) {
      const receipt = gateway.getReceipt(actionId);
      assert.equal(receipt?.status, 'applied', `${name} receipt ${actionId}`);
    }

    let peakGlucoseMgDl = -Infinity;
    let peakGlucoseMin = 0;
    let peakInsulinPmolL = -Infinity;
    let peakInsulinMin = 0;
    let peakIncretinRelative = -Infinity;
    let peakIncretinMin = 0;
    let nadirLiverOutputGPerMin = Infinity;
    let nadirLiverOutputMin = 0;
    let peakLiverStorageGPerMin = -Infinity;
    let peakLiverStorageMin = 0;
    let peakMuscleUptakeGPerMin = -Infinity;
    let peakMuscleUptakeMin = 0;

    for (let m = 1; m <= totalMinutes; m += 1) {
      if (glucoseCurve[m] > peakGlucoseMgDl) {
        peakGlucoseMgDl = glucoseCurve[m];
        peakGlucoseMin = m;
      }
      if (insulinCurve[m] > peakInsulinPmolL) {
        peakInsulinPmolL = insulinCurve[m];
        peakInsulinMin = m;
      }
      if (incretinCurve[m] > peakIncretinRelative) {
        peakIncretinRelative = incretinCurve[m];
        peakIncretinMin = m;
      }
      if (liverOutputSeries[m] < nadirLiverOutputGPerMin) {
        nadirLiverOutputGPerMin = liverOutputSeries[m];
        nadirLiverOutputMin = m;
      }
      if (liverStorageSeries[m] > peakLiverStorageGPerMin) {
        peakLiverStorageGPerMin = liverStorageSeries[m];
        peakLiverStorageMin = m;
      }
      if (muscleUptakeSeries[m] > peakMuscleUptakeGPerMin) {
        peakMuscleUptakeGPerMin = muscleUptakeSeries[m];
        peakMuscleUptakeMin = m;
      }
    }

    const sumSlice = (series, endMin) => series.slice(1, endMin + 1).reduce((a, b) => a + b, 0);
    const fastingLiverBaselineRate = 0.096;
    const endParts = previous;

    return {
      name,
      moduleCount: created.moduleIds.length,
      initialParts: initial,
      checkpointData,
      timeSeries,
      summary: {
        baseline: {
          glucoseMgDl: roundNum(baselineGlucoseMgDl, 4),
          insulinPmolL: roundNum(baselineInsulinPmolL, 4),
          glucagonRelative: roundNum(initial.pancreasEndocrine.glucagonRelative, 4),
          incretinRelative: roundNum(initial.smallIntestine.incretinRelative ?? 1, 4),
          liverGlycogenG: roundNum(initialLiverGlycogenG, 4),
          muscleGlycogenTotalG: roundNum(initialMuscleGlycogenG, 4),
        },
        incretin: {
          peakRelative: roundNum(peakIncretinRelative, 4),
          peakMin: peakIncretinMin,
          endRelative: roundNum(endParts.smallIntestine.incretinRelative ?? 1, 4),
          iAuc0to180Min: roundNum(computeTrapezoidalIAuc(incretinCurve.slice(0, 181), 1), 2),
          iAuc0to360Min: roundNum(computeTrapezoidalIAuc(incretinCurve, 1), 2),
        },
        glucose: {
          peakMgDl: roundNum(peakGlucoseMgDl, 2),
          peakMin: peakGlucoseMin,
          peakDeltaMgDl: roundNum(peakGlucoseMgDl - baselineGlucoseMgDl, 2),
          twoHourMgDl: roundNum(glucoseCurve[Math.min(120, totalMinutes)], 2),
          endMgDl: roundNum(endParts.glucose.concentrationMgDl, 2),
          iAuc0to180MgMinDl: roundNum(computeTrapezoidalIAuc(glucoseCurve.slice(0, 181), baselineGlucoseMgDl), 2),
          iAuc0to360MgMinDl: roundNum(computeTrapezoidalIAuc(glucoseCurve, baselineGlucoseMgDl), 2),
          totalAuc0to180MgMinDl: roundNum(computeTrapezoidalTotalAuc(glucoseCurve.slice(0, 181)), 2),
          totalAuc0to360MgMinDl: roundNum(computeTrapezoidalTotalAuc(glucoseCurve), 2),
        },
        insulin: {
          peakPmolL: roundNum(peakInsulinPmolL, 2),
          peakMin: peakInsulinMin,
          peakFoldBasal: roundNum(peakInsulinPmolL / baselineInsulinPmolL, 3),
          twoHourPmolL: roundNum(insulinCurve[Math.min(120, totalMinutes)], 2),
          endPmolL: roundNum(endParts.pancreasEndocrine.insulinPmolL, 2),
          iAuc0to180PmolMinL: roundNum(computeTrapezoidalIAuc(insulinCurve.slice(0, 181), baselineInsulinPmolL), 2),
          iAuc0to360PmolMinL: roundNum(computeTrapezoidalIAuc(insulinCurve, baselineInsulinPmolL), 2),
          totalAuc0to180PmolMinL: roundNum(computeTrapezoidalTotalAuc(insulinCurve.slice(0, 181)), 2),
          totalAuc0to360PmolMinL: roundNum(computeTrapezoidalTotalAuc(insulinCurve), 2),
        },
        liver: {
          cumulativeOutputG: roundNum(totals.liverOutputG, 4),
          output0to180G: roundNum(sumSlice(liverOutputSeries, Math.min(180, totalMinutes)), 4),
          nadirOutputGPerMin: roundNum(nadirLiverOutputGPerMin, 6),
          nadirOutputMin: nadirLiverOutputMin,
          maxOutputSuppressionPct: roundNum(
            (1 - nadirLiverOutputGPerMin / fastingLiverBaselineRate) * 100,
            2,
          ),
          cumulativeStorageG: roundNum(totals.liverStorageG, 4),
          storage0to180G: roundNum(sumSlice(liverStorageSeries, Math.min(180, totalMinutes)), 4),
          peakStorageRateGPerMin: roundNum(peakLiverStorageGPerMin, 6),
          peakStorageMin: peakLiverStorageMin,
          endGlycogenG: roundNum(endParts.liver.glycogenG, 4),
          netGlycogenDeltaG: roundNum(endParts.liver.glycogenG - initialLiverGlycogenG, 4),
        },
        muscle: {
          cumulativeUptakeG: roundNum(totals.muscleUptakeG, 4),
          uptake0to180G: roundNum(sumSlice(muscleUptakeSeries, Math.min(180, totalMinutes)), 4),
          peakUptakeRateGPerMin: roundNum(peakMuscleUptakeGPerMin, 6),
          peakUptakeMin: peakMuscleUptakeMin,
          endGlycogenTotalG: roundNum(sumMuscleRegionField(endParts, 'glycogenG'), 4),
          netGlycogenGainG: roundNum(
            sumMuscleRegionField(endParts, 'glycogenG') - initialMuscleGlycogenG,
            4,
          ),
        },
        otherGlucoseFlux: {
          cumulativeRenalGngG: roundNum(totals.renalGngG, 4),
          cumulativeRenalExcretedG: roundNum(totals.renalExcretedG, 4),
          cumulativeResidualDisposedG: roundNum(totals.disposedG, 4),
          maxPoolResidualG,
          maxWholeBodyResidualG,
        },
      },
    };
  } finally {
    await gateway.stop();
  }
}

function buildComparisonDeltas(controlSummary, lowSummary) {
  const delta = (a, b, digits = 4) => ({
    control: a,
    lowResponse: b,
    delta: roundNum(b - a, digits),
    pctChange: a !== 0 ? roundNum(((b - a) / Math.abs(a)) * 100, 2) : null,
  });
  return {
    glucosePeakMgDl: delta(controlSummary.glucose.peakMgDl, lowSummary.glucose.peakMgDl, 2),
    glucosePeakMin: delta(controlSummary.glucose.peakMin, lowSummary.glucose.peakMin, 0),
    glucoseIAuc0to180MgMinDl: delta(
      controlSummary.glucose.iAuc0to180MgMinDl,
      lowSummary.glucose.iAuc0to180MgMinDl,
      2,
    ),
    glucoseIAuc0to360MgMinDl: delta(
      controlSummary.glucose.iAuc0to360MgMinDl,
      lowSummary.glucose.iAuc0to360MgMinDl,
      2,
    ),
    insulinPeakPmolL: delta(controlSummary.insulin.peakPmolL, lowSummary.insulin.peakPmolL, 2),
    insulinIAuc0to360PmolMinL: delta(
      controlSummary.insulin.iAuc0to360PmolMinL,
      lowSummary.insulin.iAuc0to360PmolMinL,
      2,
    ),
    liverCumulativeOutputG: delta(
      controlSummary.liver.cumulativeOutputG,
      lowSummary.liver.cumulativeOutputG,
      4,
    ),
    liverOutput0to180G: delta(controlSummary.liver.output0to180G, lowSummary.liver.output0to180G, 4),
    liverCumulativeStorageG: delta(
      controlSummary.liver.cumulativeStorageG,
      lowSummary.liver.cumulativeStorageG,
      4,
    ),
    liverStorage0to180G: delta(
      controlSummary.liver.storage0to180G,
      lowSummary.liver.storage0to180G,
      4,
    ),
    muscleCumulativeUptakeG: delta(
      controlSummary.muscle.cumulativeUptakeG,
      lowSummary.muscle.cumulativeUptakeG,
      4,
    ),
    muscleUptake0to180G: delta(
      controlSummary.muscle.uptake0to180G,
      lowSummary.muscle.uptake0to180G,
      4,
    ),
    muscleNetGlycogenGainG: delta(
      controlSummary.muscle.netGlycogenGainG,
      lowSummary.muscle.netGlycogenGainG,
      4,
    ),
    residualDisposedG: delta(
      controlSummary.otherGlucoseFlux.cumulativeResidualDisposedG,
      lowSummary.otherGlucoseFlux.cumulativeResidualDisposedG,
      4,
    ),
  };
}

export async function runM6Comparison({
  scenarioPath = defaultScenarioPath,
  lowResponseCreationPath = defaultLowResponseCreationPath,
  durationMin = 360,
  nowMs = DEFAULT_NOW_MS,
  restartAtMinute = null,
} = {}) {
  const scratchBase = join(tmpdir(), 'dsh-body');
  mkdirSync(scratchBase, { recursive: true });
  const workDir = mkdtempSync(join(scratchBase, 'm6-compare.'));
  try {
    const scenario = loadScenario(scenarioPath);
    const clock = validateM6Scenario(scenario);
    const effectiveNowMs = clock?.hasExplicitStartTime ? clock.startWallTimeMs : nowMs;
    const timezoneOffsetMin = clock?.timezoneOffsetMin ?? null;
    const controlCreationPath = join(workDir, 'control.body-create.json');
    writeFileSync(
      controlCreationPath,
      JSON.stringify(buildControlCreationSpec(workDir, {}, timezoneOffsetMin), null, 2),
    );
    const effectiveLowCreationPath = buildLowResponseCreationSpecWithTimezone(
      lowResponseCreationPath,
      workDir,
      timezoneOffsetMin,
    );

    const controlArm = await runSingleArm({
      name: 'control',
      creationPath: controlCreationPath,
      statePath: join(workDir, 'control', 'body-state.json'),
      scenario,
      totalMinutes: durationMin,
      nowMs: effectiveNowMs,
      restartAtMinute,
    });
    const lowArm = await runSingleArm({
      name: 'lowResponse',
      creationPath: effectiveLowCreationPath,
      statePath: join(workDir, 'low-response', 'body-state.json'),
      scenario,
      totalMinutes: durationMin,
      nowMs: effectiveNowMs,
      restartAtMinute,
    });

    assert.equal(controlArm.moduleCount, lowArm.moduleCount);
    assert.deepEqual(
      controlArm.initialParts,
      lowArm.initialParts,
      'control and low-response bodies must share the exact same initial parts snapshot',
    );
    const parameterDiff = resolveParameterDiff(controlArm.checkpointData, lowArm.checkpointData);
    assert.deepEqual(Object.keys(parameterDiff).sort(), [
      'liver.insulinSensitivity',
      'muscleGlucose.insulinSensitivity',
    ]);

    return {
      schemaVersion: 1,
      scenario: {
        id: scenario.id,
        durationMin,
        actions: scenario.protocol.actions,
        observeAtMin: scenario.observe.atMin,
      },
      initialStateIdentical: true,
      moduleCount: controlArm.moduleCount,
      parameterDiff,
      comparison: buildComparisonDeltas(controlArm.summary, lowArm.summary),
      arms: {
        control: {
          summary: controlArm.summary,
          timeSeries: controlArm.timeSeries,
        },
        lowResponse: {
          summary: lowArm.summary,
          timeSeries: lowArm.timeSeries,
        },
      },
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function buildSwitchComparisonDeltas(offSummary, onSummary) {
  const delta = (a, b, digits = 4) => ({
    incretinOff: a,
    incretinOn: b,
    delta: roundNum(b - a, digits),
    pctChange: a !== 0 ? roundNum(((b - a) / Math.abs(a)) * 100, 2) : null,
  });
  return {
    glucosePeakMgDl: delta(offSummary.glucose.peakMgDl, onSummary.glucose.peakMgDl, 2),
    glucosePeakMin: delta(offSummary.glucose.peakMin, onSummary.glucose.peakMin, 0),
    glucoseTwoHourMgDl: delta(offSummary.glucose.twoHourMgDl, onSummary.glucose.twoHourMgDl, 2),
    glucoseIAuc0to180MgMinDl: delta(
      offSummary.glucose.iAuc0to180MgMinDl,
      onSummary.glucose.iAuc0to180MgMinDl,
      2,
    ),
    glucoseIAuc0to360MgMinDl: delta(
      offSummary.glucose.iAuc0to360MgMinDl,
      onSummary.glucose.iAuc0to360MgMinDl,
      2,
    ),
    glucoseTotalAuc0to180MgMinDl: delta(
      offSummary.glucose.totalAuc0to180MgMinDl,
      onSummary.glucose.totalAuc0to180MgMinDl,
      2,
    ),
    glucoseTotalAuc0to360MgMinDl: delta(
      offSummary.glucose.totalAuc0to360MgMinDl,
      onSummary.glucose.totalAuc0to360MgMinDl,
      2,
    ),
    insulinPeakPmolL: delta(offSummary.insulin.peakPmolL, onSummary.insulin.peakPmolL, 2),
    insulinPeakMin: delta(offSummary.insulin.peakMin, onSummary.insulin.peakMin, 0),
    insulinIAuc0to180PmolMinL: delta(
      offSummary.insulin.iAuc0to180PmolMinL,
      onSummary.insulin.iAuc0to180PmolMinL,
      2,
    ),
    insulinIAuc0to360PmolMinL: delta(
      offSummary.insulin.iAuc0to360PmolMinL,
      onSummary.insulin.iAuc0to360PmolMinL,
      2,
    ),
    insulinTotalAuc0to180PmolMinL: delta(
      offSummary.insulin.totalAuc0to180PmolMinL,
      onSummary.insulin.totalAuc0to180PmolMinL,
      2,
    ),
    insulinTotalAuc0to360PmolMinL: delta(
      offSummary.insulin.totalAuc0to360PmolMinL,
      onSummary.insulin.totalAuc0to360PmolMinL,
      2,
    ),
    liverOutput0to180G: delta(offSummary.liver.output0to180G, onSummary.liver.output0to180G, 4),
    liverCumulativeOutputG: delta(
      offSummary.liver.cumulativeOutputG,
      onSummary.liver.cumulativeOutputG,
      4,
    ),
    muscleUptake0to180G: delta(offSummary.muscle.uptake0to180G, onSummary.muscle.uptake0to180G, 4),
    muscleCumulativeUptakeG: delta(
      offSummary.muscle.cumulativeUptakeG,
      onSummary.muscle.cumulativeUptakeG,
      4,
    ),
  };
}

export async function runM6IncretinSwitchComparison({
  scenarioPath = defaultScenarioPath,
  durationMin = 360,
  nowMs = DEFAULT_NOW_MS,
  restartAtMinute = null,
} = {}) {
  const scratchBase = join(tmpdir(), 'dsh-body');
  mkdirSync(scratchBase, { recursive: true });
  const workDir = mkdtempSync(join(scratchBase, 'm6-incretin-switch.'));
  try {
    const scenario = loadScenario(scenarioPath);
    const clock = validateM6Scenario(scenario);
    const effectiveNowMs = clock?.hasExplicitStartTime ? clock.startWallTimeMs : nowMs;
    const timezoneOffsetMin = clock?.timezoneOffsetMin ?? null;
    const offCreationPath = join(workDir, 'incretin-off.body-create.json');
    const onCreationPath = join(workDir, 'incretin-on.body-create.json');
    writeFileSync(
      offCreationPath,
      JSON.stringify(
        buildControlCreationSpec(workDir, { 'pancreasEndocrine.insulin.incretinGain': 0 }, timezoneOffsetMin),
        null,
        2,
      ),
    );
    writeFileSync(
      onCreationPath,
      JSON.stringify(buildControlCreationSpec(workDir, {}, timezoneOffsetMin), null, 2),
    );

    const offArm = await runSingleArm({
      name: 'incretinOff',
      creationPath: offCreationPath,
      statePath: join(workDir, 'incretin-off', 'body-state.json'),
      scenario,
      totalMinutes: durationMin,
      nowMs: effectiveNowMs,
      restartAtMinute,
    });
    const onArm = await runSingleArm({
      name: 'incretinOn',
      creationPath: onCreationPath,
      statePath: join(workDir, 'incretin-on', 'body-state.json'),
      scenario,
      totalMinutes: durationMin,
      nowMs: effectiveNowMs,
      restartAtMinute,
    });

    assert.equal(offArm.moduleCount, onArm.moduleCount);
    assert.deepEqual(
      offArm.initialParts,
      onArm.initialParts,
      'incretinOff and incretinOn bodies must share the exact same initial parts snapshot',
    );
    const rawDiff = resolveParameterDiff(offArm.checkpointData, onArm.checkpointData);
    assert.deepEqual(Object.keys(rawDiff), ['pancreasEndocrine.insulin.incretinGain']);
    const parameterDiff = {
      'pancreasEndocrine.insulin.incretinGain': {
        incretinOff: rawDiff['pancreasEndocrine.insulin.incretinGain'].control,
        incretinOn: rawDiff['pancreasEndocrine.insulin.incretinGain'].lowResponse,
      },
    };

    return {
      schemaVersion: 1,
      scenario: {
        id: scenario.id,
        durationMin,
        actions: scenario.protocol.actions,
        observeAtMin: scenario.observe.atMin,
      },
      initialStateIdentical: true,
      moduleCount: onArm.moduleCount,
      parameterDiff,
      comparison: buildSwitchComparisonDeltas(offArm.summary, onArm.summary),
      arms: {
        incretinOff: {
          summary: offArm.summary,
          timeSeries: offArm.timeSeries,
        },
        incretinOn: {
          summary: onArm.summary,
          timeSeries: onArm.timeSeries,
        },
      },
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let outPath = null;
  let mode = 'insulin-response';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') {
      if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
        throw new Error('--out requires a file path');
      }
      outPath = resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--incretin-switch') {
      mode = 'incretin-switch';
    }
  }
  return { outPath, mode };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { outPath, mode } = parseCliArgs(process.argv.slice(2));
  const result = mode === 'incretin-switch'
    ? await runM6IncretinSwitchComparison()
    : await runM6Comparison();
  const rendered = `${JSON.stringify(result, null, 2)}\n`;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, rendered, 'utf8');
  }
  process.stdout.write(rendered);
}
