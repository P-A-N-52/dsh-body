export const DEFAULT_HEARTBEAT_INTERVAL_MS = 60_000;
export const DEFAULT_START_WALL_TIME_MS = Date.parse('2026-06-15T08:00:00.000Z');
export const DEFAULT_RNG_SEED = 20261226;

export function createStepClock({
  startWallTimeMs = DEFAULT_START_WALL_TIME_MS,
  stepMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  allowEpochZero = false,
} = {}) {
  if (!Number.isSafeInteger(startWallTimeMs) || startWallTimeMs < 0) {
    throw new RangeError(`startWallTimeMs must be a non-negative safe integer; got ${String(startWallTimeMs)}`);
  }
  if (startWallTimeMs === 0 && !allowEpochZero) {
    throw new RangeError('startWallTimeMs=0 stalls wall clock unless allowEpochZero=true is explicitly passed');
  }
  if (!Number.isSafeInteger(stepMs) || stepMs <= 0) {
    throw new RangeError(`stepMs must be a positive safe integer; got ${String(stepMs)}`);
  }

  let currentMs = startWallTimeMs;

  return {
    now: () => currentMs,
    current: () => currentMs,
    stepMs,
    advance(ms = stepMs) {
      if (!Number.isSafeInteger(ms) || ms <= 0) {
        throw new RangeError(`advance(ms) requires a positive safe integer; got ${String(ms)}`);
      }
      const nextMs = currentMs + ms;
      if (!Number.isSafeInteger(nextMs)) {
        throw new RangeError(`Clock overflow advancing by ${ms} ms`);
      }
      currentMs = nextMs;
      return currentMs;
    },
    set(nextMs) {
      if (!Number.isSafeInteger(nextMs) || nextMs < 0) {
        throw new RangeError(`set(nextMs) requires a non-negative safe integer; got ${String(nextMs)}`);
      }
      if (nextMs < currentMs) {
        throw new RangeError(`Clock cannot move backwards from ${currentMs} to ${nextMs}`);
      }
      currentMs = nextMs;
      return currentMs;
    },
  };
}

export function createSeededRng(seed = DEFAULT_RNG_SEED) {
  if (!Number.isInteger(seed)) {
    throw new RangeError(`seed must be an integer; got ${String(seed)}`);
  }
  let state = seed >>> 0;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    seed: seed >>> 0,
    next,
    nextInt(minInclusive, maxInclusive) {
      if (!Number.isSafeInteger(minInclusive) || !Number.isSafeInteger(maxInclusive) || maxInclusive < minInclusive) {
        throw new RangeError(`Invalid integer range [${minInclusive}, ${maxInclusive}]`);
      }
      const span = maxInclusive - minInclusive + 1;
      return minInclusive + Math.floor(next() * span);
    },
    pick(list) {
      if (!Array.isArray(list) || list.length === 0) {
        throw new RangeError('pick(list) requires a non-empty array');
      }
      return list[Math.floor(next() * list.length)];
    },
  };
}
