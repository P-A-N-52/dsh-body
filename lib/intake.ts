export const NUTRITION_STATUSES = Object.freeze(['known', 'estimated', 'unknown'] as const);
export type NutritionStatus = (typeof NUTRITION_STATUSES)[number];

export const RECORDED_NUTRITION_SOURCES = Object.freeze(['catalog', 'llm', 'direct'] as const);
export type RecordedNutritionSource = (typeof RECORDED_NUTRITION_SOURCES)[number];

export const RECORDED_NUTRITION_FIELD_UNITS = Object.freeze({
  portionG: 'g',
  foodVolumeMl: 'mL',
  waterMl: 'mL',
  energyKcal: 'kcal',
  carbohydrateG: 'g',
  proteinG: 'g',
  fatG: 'g',
  fiberG: 'g',
  sodiumMg: 'mg',
  lactoseG: 'g',
  caffeineMg: 'mg',
} as const);

export type RecordedNutritionFieldName = keyof typeof RECORDED_NUTRITION_FIELD_UNITS;
export const RECORDED_NUTRITION_FIELD_NAMES = Object.freeze(
  Object.keys(RECORDED_NUTRITION_FIELD_UNITS) as RecordedNutritionFieldName[],
);

export type NutritionFieldEntry = {
  readonly value: number | null;
  readonly status: NutritionStatus;
  readonly unit: string;
};

export type RecordedNutritionFields = Record<RecordedNutritionFieldName, NutritionFieldEntry>;

export type RecordedNutrition = {
  readonly schemaVersion: 1;
  readonly source: RecordedNutritionSource;
  readonly catalogVersion?: string;
  readonly presetId?: string;
  readonly mealId?: string;
  readonly portionScale?: number;
  readonly portionLabel?: string;
  readonly fields: RecordedNutritionFields;
};

export type IntakeAction = {
  readonly type?: unknown;
  readonly volumeMl?: unknown;
  readonly energyKcal?: unknown;
  readonly mealKind?: unknown;
  readonly durationMin?: unknown;
  readonly carbohydrateG?: unknown;
  readonly fatG?: unknown;
  readonly fatGSource?: unknown;
  readonly recordedNutrition?: unknown;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function unknownNutritionField(name: RecordedNutritionFieldName): NutritionFieldEntry {
  return {
    value: null,
    status: 'unknown',
    unit: RECORDED_NUTRITION_FIELD_UNITS[name],
  };
}

export function createNutritionField(
  name: RecordedNutritionFieldName,
  value: number | null | undefined,
  status: NutritionStatus,
): NutritionFieldEntry {
  if (!Object.hasOwn(RECORDED_NUTRITION_FIELD_UNITS, name)) {
    throw new Error(`Unknown recorded nutrition field: ${String(name)}`);
  }
  if (!NUTRITION_STATUSES.includes(status)) {
    throw new Error(`Invalid nutrition status for ${name}: ${String(status)}`);
  }
  const unit = RECORDED_NUTRITION_FIELD_UNITS[name];
  if (status === 'unknown') {
    if (value !== null && value !== undefined) {
      throw new Error(`recordedNutrition.fields.${name} with status "unknown" must have value null`);
    }
    return { value: null, status: 'unknown', unit };
  }
  if (!isNonNegativeFinite(value)) {
    throw new Error(`recordedNutrition.fields.${name} with status "${status}" must be a non-negative finite number`);
  }
  return { value, status, unit };
}

export function validateRecordedNutrition(recorded: unknown): string | null {
  if (!isPlainRecord(recorded)) return 'recordedNutrition must be a plain object';
  if (recorded.schemaVersion !== 1) return 'recordedNutrition.schemaVersion must be 1';
  if (
    typeof recorded.source !== 'string'
    || !RECORDED_NUTRITION_SOURCES.includes(recorded.source as RecordedNutritionSource)
  ) {
    return `recordedNutrition.source must be one of ${RECORDED_NUTRITION_SOURCES.join(', ')}`;
  }
  if (recorded.catalogVersion !== undefined && !isNonEmptyString(recorded.catalogVersion)) {
    return 'recordedNutrition.catalogVersion must be a non-empty string';
  }
  if (recorded.presetId !== undefined && !isNonEmptyString(recorded.presetId)) {
    return 'recordedNutrition.presetId must be a non-empty string';
  }
  if (recorded.mealId !== undefined && !isNonEmptyString(recorded.mealId)) {
    return 'recordedNutrition.mealId must be a non-empty string';
  }
  if (recorded.portionScale !== undefined && !isPositiveFinite(recorded.portionScale)) {
    return 'recordedNutrition.portionScale must be a positive finite number';
  }
  if (recorded.portionLabel !== undefined && !isNonEmptyString(recorded.portionLabel)) {
    return 'recordedNutrition.portionLabel must be a non-empty string';
  }
  if (!isPlainRecord(recorded.fields)) {
    return 'recordedNutrition.fields must be a plain object';
  }
  for (const key of Object.keys(recorded.fields)) {
    if (!Object.hasOwn(RECORDED_NUTRITION_FIELD_UNITS, key)) {
      return `recordedNutrition.fields contains unknown field "${key}"`;
    }
  }
  for (const name of RECORDED_NUTRITION_FIELD_NAMES) {
    if (!Object.hasOwn(recorded.fields, name)) {
      return `recordedNutrition.fields.${name} is required (use status "unknown" and value null when unknown)`;
    }
    const entry = recorded.fields[name];
    if (!isPlainRecord(entry)) {
      return `recordedNutrition.fields.${name} must be a plain object`;
    }
    if (
      typeof entry.status !== 'string'
      || !NUTRITION_STATUSES.includes(entry.status as NutritionStatus)
    ) {
      return `recordedNutrition.fields.${name}.status must be one of ${NUTRITION_STATUSES.join(', ')}`;
    }
    if (entry.unit !== RECORDED_NUTRITION_FIELD_UNITS[name]) {
      return `recordedNutrition.fields.${name}.unit must be "${RECORDED_NUTRITION_FIELD_UNITS[name]}"`;
    }
    if (entry.status === 'unknown') {
      if (entry.value !== null) {
        return `recordedNutrition.fields.${name} with status "unknown" must have value null`;
      }
    } else if (!isNonNegativeFinite(entry.value)) {
      return `recordedNutrition.fields.${name} with status "${entry.status}" must be a non-negative finite number`;
    }
  }
  return null;
}

export function createRecordedNutrition({
  source,
  fields = {},
  catalogVersion,
  presetId,
  mealId,
  portionScale,
  portionLabel,
}: {
  readonly source: RecordedNutritionSource;
  readonly fields?: Partial<Record<RecordedNutritionFieldName, { readonly value?: number | null; readonly status: NutritionStatus }>>;
  readonly catalogVersion?: string;
  readonly presetId?: string;
  readonly mealId?: string;
  readonly portionScale?: number;
  readonly portionLabel?: string;
}): RecordedNutrition {
  const normalizedFields = {} as Record<RecordedNutritionFieldName, NutritionFieldEntry>;
  for (const name of RECORDED_NUTRITION_FIELD_NAMES) {
    const raw = Object.hasOwn(fields, name) ? fields[name] : undefined;
    normalizedFields[name] = raw === undefined
      ? unknownNutritionField(name)
      : createNutritionField(name, raw.value, raw.status);
  }
  const record: RecordedNutrition = {
    schemaVersion: 1,
    source,
    ...(catalogVersion !== undefined ? { catalogVersion } : {}),
    ...(presetId !== undefined ? { presetId } : {}),
    ...(mealId !== undefined ? { mealId } : {}),
    ...(portionScale !== undefined ? { portionScale } : {}),
    ...(portionLabel !== undefined ? { portionLabel } : {}),
    fields: normalizedFields,
  };
  const invalid = validateRecordedNutrition(record);
  if (invalid !== null) throw new Error(invalid);
  return record;
}

export function buildRecordedNutritionFromIntake(
  action: IntakeAction | null | undefined,
  {
    source = 'direct',
    explicitKeys = [],
  }: {
    readonly source?: RecordedNutritionSource;
    readonly explicitKeys?: readonly string[];
  } = {},
): RecordedNutrition {
  const explicitSet = new Set(explicitKeys);
  const statusFor = (key: string): NutritionStatus => (
    source === 'llm' ? (explicitSet.has(key) ? 'known' : 'estimated') : 'known'
  );
  const isDrink = action?.type === 'drink';
  const fields: Partial<Record<RecordedNutritionFieldName, { readonly value?: number | null; readonly status: NutritionStatus }>> = {};

  if (isDrink) {
    fields.foodVolumeMl = { value: 0, status: 'known' };
  } else if (isPositiveFinite(action?.volumeMl)) {
    fields.foodVolumeMl = { value: action.volumeMl, status: statusFor('volumeMl') };
  }

  if (isNonNegativeFinite(action?.energyKcal)) {
    fields.energyKcal = { value: action.energyKcal, status: statusFor('energyKcal') };
  }
  if (isNonNegativeFinite(action?.carbohydrateG)) {
    fields.carbohydrateG = { value: action.carbohydrateG, status: statusFor('carbohydrateG') };
  }
  if (isNonNegativeFinite(action?.fatG)) {
    fields.fatG = {
      value: action.fatG,
      status: action.fatGSource === 'estimate' ? 'estimated' : statusFor('fatG'),
    };
  }

  // Unsupplied nutrition/water/lactose/caffeine fields stay explicitly unknown (null), never 0.
  return createRecordedNutrition({ source, fields });
}

export function readRecordedNutrition(action: IntakeAction | null | undefined): RecordedNutrition | null {
  if (action?.recordedNutrition === undefined) return null;
  const invalid = validateRecordedNutrition(action.recordedNutrition);
  if (invalid !== null) return null;
  return action.recordedNutrition as RecordedNutrition;
}

// Only explicitly known lactose enters the physiological GI lactose chain;
// estimated, unknown, or missing lactose returns null so symptoms are never fabricated.
export function readKnownLactoseG(action: IntakeAction | null | undefined): number | null {
  const recorded = readRecordedNutrition(action);
  if (!recorded) return null;
  const entry = recorded.fields.lactoseG;
  if (entry.status !== 'known' || !isNonNegativeFinite(entry.value)) return null;
  return entry.value;
}

// The host surfaces the error. Heartbeat consumers ignore the whole invalid action.
// Modeled return fields stay unchanged so existing GI, hydration, and sleep math do not shift.
export function readIntakePayload(action: IntakeAction | null | undefined) {
  if (action?.type !== 'drink' && action?.type !== 'eat') return 'expected an eat or drink action';
  const { volumeMl, durationMin = 0, carbohydrateG = 0, fatG } = action;
  if (!isNonNegativeFinite(volumeMl) || volumeMl === 0) {
    return 'volumeMl must be a finite number greater than 0';
  }
  if (!isNonNegativeFinite(durationMin)) return 'durationMin must be a finite number greater than or equal to 0';
  if (!isNonNegativeFinite(carbohydrateG)) return 'carbohydrateG must be a finite number greater than or equal to 0';
  if (fatG !== undefined && !isNonNegativeFinite(fatG)) return 'fatG must be a finite number greater than or equal to 0';
  if (action.recordedNutrition !== undefined) {
    const nutritionError = validateRecordedNutrition(action.recordedNutrition);
    if (nutritionError !== null) return nutritionError;
  }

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

export function readIntakeRecord(action: IntakeAction | null | undefined) {
  const modeled = readIntakePayload(action);
  if (typeof modeled === 'string') return modeled;
  const recorded = readRecordedNutrition(action)
    ?? buildRecordedNutritionFromIntake(action, { source: 'direct' });
  return { modeled, recorded };
}

export function parseIntake(action: IntakeAction | null | undefined, dt: number) {
  const payload = readIntakePayload(action);
  if (typeof payload === 'string') return null;
  const { durationMin, ...intake } = payload;
  const rounds = durationMin > 0 ? Math.ceil((durationMin * 60) / dt) : 1;
  if (!Number.isFinite(rounds) || rounds < 1) return null;
  return { ...intake, rounds };
}
