/*
 * 离线轨迹与观测对比指标模块：
 * 严格按显式时点映射配对；不做时间插值、不把缺失值补零、不跨单位汇总。
 * 残差固定定义为 model - observed。
 */

export function evaluateSeries({ series, observations, timeMap, modelUnit }) {
  if (typeof modelUnit !== 'string' || modelUnit.trim() === '') {
    throw new Error(`Signal "${series.signal}" has no declared model unit`);
  }
  if (modelUnit !== series.unit) {
    throw new Error(
      `Unit mismatch for signal "${series.signal}": dataset declares "${series.unit}", model declares "${modelUnit}" (cross-unit conversion is forbidden)`,
    );
  }

  const obsBySimMin = new Map();
  for (const row of observations) {
    obsBySimMin.set(row.simMin, row);
  }
  const simMinByDataTime = new Map();
  for (const entry of timeMap) {
    simMinByDataTime.set(entry.dataTimeMin, entry.simMin);
  }

  const pairs = [];
  const excluded = [];
  let observedMissing = 0;
  let modelMissing = 0;

  for (const point of series.points) {
    const simMin = simMinByDataTime.get(point.timeMin);
    if (simMin === undefined) {
      throw new Error(
        `Signal "${series.signal}" point at dataTimeMin=${point.timeMin} has no explicit timeMap entry`,
      );
    }
    if (point.value === null) {
      observedMissing += 1;
      excluded.push({
        dataTimeMin: point.timeMin,
        simMin,
        reason: 'observed_null',
        missingReason: point.missingReason,
      });
      continue;
    }

    const row = obsBySimMin.get(simMin);
    const model = row ? row[series.signal] : undefined;
    if (typeof model !== 'number' || !Number.isFinite(model)) {
      modelMissing += 1;
      excluded.push({
        dataTimeMin: point.timeMin,
        simMin,
        reason: 'model_missing',
      });
      continue;
    }

    const residual = model - point.value;
    pairs.push({
      dataTimeMin: point.timeMin,
      simMin,
      observed: point.value,
      model,
      residual,
      n: point.n,
      statistic: point.statistic,
      observedUncertainty: point.uncertainty,
    });
  }

  let metrics;
  if (pairs.length === 0) {
    metrics = {
      nPairs: 0,
      totalPoints: series.points.length,
      observedMissing,
      modelMissing,
      mae: null,
      rmse: null,
      bias: null,
      reason: 'no_valid_pairs',
    };
  } else {
    let absSum = 0;
    let sqSum = 0;
    let signedSum = 0;
    for (const pair of pairs) {
      absSum += Math.abs(pair.residual);
      sqSum += pair.residual * pair.residual;
      signedSum += pair.residual;
    }
    metrics = {
      nPairs: pairs.length,
      totalPoints: series.points.length,
      observedMissing,
      modelMissing,
      mae: absSum / pairs.length,
      rmse: Math.sqrt(sqSum / pairs.length),
      bias: signedSum / pairs.length,
    };
  }

  return {
    signal: series.signal,
    unit: series.unit,
    pairs,
    excluded,
    metrics,
  };
}

export function diffSeriesEvaluations(baselineSeriesList, candidateSeriesList) {
  const bySignal = new Map(candidateSeriesList.map((entry) => [entry.signal, entry]));
  const diffs = [];
  for (const base of baselineSeriesList) {
    const cand = bySignal.get(base.signal);
    if (!cand) {
      throw new Error(`Candidate evaluation is missing signal "${base.signal}"`);
    }
    if (base.unit !== cand.unit) {
      throw new Error(`Unit mismatch while diffing signal "${base.signal}": ${base.unit} vs ${cand.unit}`);
    }
    const candPairsByTime = new Map(cand.pairs.map((p) => [p.dataTimeMin, p]));
    const points = [];
    for (const bp of base.pairs) {
      const cp = candPairsByTime.get(bp.dataTimeMin);
      if (!cp) {
        points.push({
          dataTimeMin: bp.dataTimeMin,
          simMin: bp.simMin,
          baselineModel: bp.model,
          candidateModel: null,
          modelDelta: null,
        });
        continue;
      }
      points.push({
        dataTimeMin: bp.dataTimeMin,
        simMin: bp.simMin,
        observed: bp.observed,
        baselineModel: bp.model,
        candidateModel: cp.model,
        modelDelta: cp.model - bp.model,
        baselineResidual: bp.residual,
        candidateResidual: cp.residual,
      });
    }
    const deltaOrNull = (a, b) => (typeof a === 'number' && typeof b === 'number' ? b - a : null);
    diffs.push({
      signal: base.signal,
      unit: base.unit,
      points,
      metricsDelta: {
        mae: deltaOrNull(base.metrics.mae, cand.metrics.mae),
        rmse: deltaOrNull(base.metrics.rmse, cand.metrics.rmse),
        bias: deltaOrNull(base.metrics.bias, cand.metrics.bias),
      },
    });
  }
  return diffs;
}
