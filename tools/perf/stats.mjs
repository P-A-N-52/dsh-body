const QUANTILE_KEYS = ['p50', 'p95', 'p99', 'mean'];

export function percentile(sortedValues, p) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) return null;
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
    throw new RangeError(`p must be in [0, 1]; got ${String(p)}`);
  }
  if (sortedValues.length === 1) return sortedValues[0];
  const rank = p * (sortedValues.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sortedValues[low];
  const weight = rank - low;
  return sortedValues[low] + (sortedValues[high] - sortedValues[low]) * weight;
}

export function summarizeSamples(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return {
      count: 0,
      min: null,
      p50: null,
      p95: null,
      p99: null,
      max: null,
      mean: null,
      stddev: null,
    };
  }
  for (let i = 0; i < values.length; i++) {
    if (typeof values[i] !== 'number' || !Number.isFinite(values[i])) {
      throw new TypeError(`Sample at index ${i} is not a finite number: ${String(values[i])}`);
    }
  }
  const sorted = values.slice().sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) sum += sorted[i];
  const mean = sum / sorted.length;
  let varianceSum = 0;
  for (let i = 0; i < sorted.length; i++) {
    const diff = sorted[i] - mean;
    varianceSum += diff * diff;
  }
  const stddev = Math.sqrt(varianceSum / sorted.length);
  return {
    count: sorted.length,
    min: sorted[0],
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted[sorted.length - 1],
    mean,
    stddev,
  };
}

function relativeDeltaPct(baseline, candidate) {
  if (typeof baseline !== 'number' || typeof candidate !== 'number' || !Number.isFinite(baseline) || !Number.isFinite(candidate)) {
    return null;
  }
  if (baseline === 0) return candidate === 0 ? 0 : null;
  return ((candidate - baseline) / baseline) * 100;
}

function medianOf(values) {
  const finite = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (finite.length === 0) return null;
  finite.sort((a, b) => a - b);
  return percentile(finite, 0.5);
}

export function summarizeAA(pairs, metricKeys = QUANTILE_KEYS) {
  const metrics = {};
  for (const key of metricKeys) {
    const deltasPct = [];
    const absDeltasPct = [];
    for (const pair of pairs) {
      const delta = relativeDeltaPct(pair.first?.[key], pair.second?.[key]);
      deltasPct.push(delta);
      if (delta !== null) absDeltasPct.push(Math.abs(delta));
    }
    const maxAbsDeltaPct = absDeltasPct.length > 0 ? Math.max(...absDeltasPct) : null;
    const medianAbsDeltaPct = medianOf(absDeltasPct);
    metrics[key] = {
      deltasPct,
      medianAbsDeltaPct,
      maxAbsDeltaPct,
    };
  }
  return {
    pairCount: pairs.length,
    orders: pairs.map((pair) => pair.order),
    metrics,
  };
}

export function summarizeAB(pairs, { noiseBandPctByMetric = null, minPracticalGainPct = 5, metricKeys = QUANTILE_KEYS } = {}) {
  const metrics = {};
  for (const key of metricKeys) {
    const deltasPct = [];
    for (const pair of pairs) {
      deltasPct.push(relativeDeltaPct(pair.baseline?.[key], pair.candidate?.[key]));
    }
    const finite = deltasPct.filter((value) => typeof value === 'number' && Number.isFinite(value));
    const allFaster = finite.length === pairs.length && finite.length > 0 && finite.every((value) => value < 0);
    const allSlower = finite.length === pairs.length && finite.length > 0 && finite.every((value) => value > 0);
    const medianDeltaPct = medianOf(finite);
    const noiseBandPct = typeof noiseBandPctByMetric === 'number'
      ? noiseBandPctByMetric
      : (noiseBandPctByMetric?.[key] ?? null);
    const thresholdPct = Math.max(minPracticalGainPct, noiseBandPct ?? 0);
    const exceedsThreshold = medianDeltaPct !== null && Math.abs(medianDeltaPct) > thresholdPct;
    metrics[key] = {
      deltasPct,
      medianDeltaPct,
      allFaster,
      allSlower,
      consistentDirection: allFaster || allSlower,
      noiseBandPct,
      thresholdPct,
      exceedsThreshold,
      meaningfulImprovement: allFaster && exceedsThreshold,
      meaningfulRegression: allSlower && exceedsThreshold,
    };
  }
  return {
    pairCount: pairs.length,
    orders: pairs.map((pair) => pair.order),
    metrics,
  };
}
