export type IntakeAction = {
  readonly type?: unknown;
  readonly volumeMl?: unknown;
  readonly energyKcal?: unknown;
  readonly mealKind?: unknown;
  readonly durationMin?: unknown;
  readonly carbohydrateG?: unknown;
  readonly fatG?: unknown;
  readonly fatGSource?: unknown;
};

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// The host surfaces the error. Heartbeat consumers ignore the whole invalid action.
export function readIntakePayload(action: IntakeAction | null | undefined) {
  if (action?.type !== 'drink' && action?.type !== 'eat') return 'expected an eat or drink action';
  const { volumeMl, durationMin = 0, carbohydrateG = 0, fatG } = action;
  if (!isNonNegativeFinite(volumeMl) || volumeMl === 0) {
    return 'volumeMl must be a finite number greater than 0';
  }
  if (!isNonNegativeFinite(durationMin)) return 'durationMin must be a finite number greater than or equal to 0';
  if (!isNonNegativeFinite(carbohydrateG)) return 'carbohydrateG must be a finite number greater than or equal to 0';
  if (fatG !== undefined && !isNonNegativeFinite(fatG)) return 'fatG must be a finite number greater than or equal to 0';

  const isDrink = action.type === 'drink';
  const energyKcal = isDrink && action.energyKcal === undefined ? 0 : action.energyKcal;
  if (!isNonNegativeFinite(energyKcal)) {
    return isDrink
      ? 'energyKcal must be a finite number greater than or equal to 0'
      : 'eat requires a finite energyKcal greater than or equal to 0';
  }
  const mealKind = isDrink ? 'liquid' : action.mealKind;
  if (mealKind !== 'liquid' && mealKind !== 'solid' && mealKind !== 'mixed') {
    return 'eat requires mealKind liquid, solid, or mixed';
  }
  return {
    volumeMl,
    energyKcal,
    carbohydrateG,
    fatG: fatG ?? null,
    estimatedFat: action.fatGSource === 'estimate',
    durationMin,
    mealKind,
    isDrink,
  };
}

export function parseIntake(action: IntakeAction | null | undefined, dt: number) {
  const payload = readIntakePayload(action);
  if (typeof payload === 'string') return null;
  const { durationMin, ...intake } = payload;
  const rounds = durationMin > 0 ? Math.ceil((durationMin * 60) / dt) : 1;
  if (!Number.isFinite(rounds) || rounds < 1) return null;
  return { ...intake, rounds };
}
