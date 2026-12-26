import { createSeededRng, DEFAULT_RNG_SEED } from './clock-rng.mjs';

const MINUTES_PER_DAY = 1440;

function addAction(actionsByRound, round, action) {
  let list = actionsByRound.get(round);
  if (!list) {
    list = [];
    actionsByRound.set(round, list);
  }
  list.push(action);
}

/**
 * Generates a deterministic action schedule keyed by 1-based measured round number.
 * Every action strictly matches the runtime payload contracts and carries a deterministic ID.
 */
export function buildWorkloadSchedule({
  workload = 'rest',
  totalRounds,
  seed = DEFAULT_RNG_SEED,
  sessionId = null,
} = {}) {
  if (!Number.isSafeInteger(totalRounds) || totalRounds < 0) {
    throw new RangeError(`totalRounds must be a non-negative safe integer; got ${String(totalRounds)}`);
  }
  const actionsByRound = new Map();
  if (workload === 'rest' || totalRounds === 0) {
    return { workload, seed: seed >>> 0, actionsByRound, totalScheduledActions: 0 };
  }
  if (workload !== 'daily') {
    throw new RangeError(`Unsupported workload: ${String(workload)}`);
  }

  const rng = createSeededRng(seed);
  const baseTemplates = [
    { offset: 10, make: () => ({ type: 'drink', volumeMl: rng.nextInt(200, 350), durationMin: 2 }) },
    { offset: 45, make: () => ({ type: 'eat', volumeMl: rng.nextInt(320, 480), energyKcal: rng.nextInt(420, 620), carbohydrateG: rng.nextInt(50, 80), fatG: rng.nextInt(10, 22), mealKind: 'mixed', durationMin: 15 }) },
    { offset: 150, make: () => ({ type: 'urinate' }) },
    { offset: 210, make: () => ({ type: 'drink', volumeMl: rng.nextInt(180, 300), durationMin: 1 }) },
    { offset: 280, make: () => ({ type: 'set_environment', op: 'set_indoor', airTemperatureC: rng.nextInt(21, 27), relativeHumidityPct: rng.nextInt(40, 60) }) },
    { offset: 330, make: () => ({ type: 'eat', volumeMl: rng.nextInt(450, 650), energyKcal: rng.nextInt(600, 850), carbohydrateG: rng.nextInt(65, 105), fatG: rng.nextInt(16, 30), mealKind: 'solid', durationMin: 20 }) },
    { offset: 460, make: () => ({ type: 'urinate' }) },
    { offset: 540, make: () => ({ type: 'exercise', intensity: Number((0.4 + rng.next() * 0.3).toFixed(2)), durationMin: rng.nextInt(20, 35), exerciseKind: 'aerobic' }) },
    { offset: 590, make: () => ({ type: 'drink', volumeMl: rng.nextInt(250, 400), durationMin: 2 }) },
    { offset: 690, make: () => ({ type: 'eat', volumeMl: rng.nextInt(400, 600), energyKcal: rng.nextInt(550, 800), carbohydrateG: rng.nextInt(55, 95), fatG: rng.nextInt(15, 28), mealKind: 'mixed', durationMin: 20 }) },
    { offset: 810, make: () => ({ type: 'urinate' }) },
    { offset: 890, make: () => ({ type: 'sleep' }) },
    { offset: 1370, make: () => ({ type: 'wake_up' }) },
    { offset: 1410, make: () => ({ type: 'urinate' }) },
  ];

  let totalScheduledActions = 0;
  const days = Math.ceil(totalRounds / MINUTES_PER_DAY);
  for (let day = 0; day < days; day++) {
    const dayBase = day * MINUTES_PER_DAY;
    for (let idx = 0; idx < baseTemplates.length; idx++) {
      const tpl = baseTemplates[idx];
      const round = dayBase + tpl.offset;
      if (round > totalRounds) continue;
      const payload = tpl.make();
      const action = {
        ...payload,
        id: `perf-${seed >>> 0}-d${day}-r${round}-i${idx}`,
        ...(sessionId ? { sessionId } : {}),
      };
      addAction(actionsByRound, round, action);
      totalScheduledActions += 1;
    }
  }

  return {
    workload,
    seed: seed >>> 0,
    actionsByRound,
    totalScheduledActions,
  };
}
