import { isPlainObject as isRecord } from '../json-safe.js';
import { resolveCatalogIntake } from '../lib/food-catalog.js';
import { readIntakePayload } from '../lib/intake.js';

const CATALOG_TRIGGER_KEYS = ['presetId', 'mealId', 'foodId', 'items', 'description'];
const CATALOG_MODIFIER_KEYS = ['portionScale', 'foodScale', 'drinkScale', 'drinkId'];
const CATALOG_PRIMARY_SELECTOR_KEYS = ['presetId', 'mealId', 'foodId'];
const CATALOG_ALLOWED_KEYS = new Set([
  'atMin',
  'id',
  'sessionId',
  'type',
  'durationMin',
  ...CATALOG_TRIGGER_KEYS,
  ...CATALOG_MODIFIER_KEYS,
]);
const CATALOG_ITEM_ALLOWED_KEYS = new Set(['presetId', 'mealId', 'foodId', 'portionScale']);
const DIRECT_INTAKE_ALLOWED_KEYS = new Set([
  'atMin',
  'id',
  'sessionId',
  'type',
  'volumeMl',
  'energyKcal',
  'carbohydrateG',
  'fatG',
  'fatGSource',
  'mealKind',
  'durationMin',
  'recordedNutrition',
]);

function hasOwnDefined(obj, key) {
  return Object.hasOwn(obj, key) && obj[key] !== undefined;
}

function buildExpandedActionIds(rawAction, expandedActions, index, assignIdPrefix) {
  const hasExplicitId = rawAction.id !== undefined;
  const hasSessionId = rawAction.sessionId !== undefined;
  if (hasExplicitId && (typeof rawAction.id !== 'string' || !rawAction.id.trim())) {
    throw new Error(`Scenario action #${index} id must be a non-empty string`);
  }
  if (hasSessionId && (typeof rawAction.sessionId !== 'string' || !rawAction.sessionId.trim())) {
    throw new Error(`Scenario action #${index} sessionId must be a non-empty string`);
  }

  return expandedActions.map((item, subIndex) => {
    const out = { ...item };
    if (hasSessionId) out.sessionId = rawAction.sessionId;
    if (hasExplicitId) {
      out.id = expandedActions.length === 1 ? rawAction.id : `${rawAction.id}#${subIndex + 1}`;
    } else if (assignIdPrefix) {
      out.id = expandedActions.length === 1
        ? `${assignIdPrefix}-act-${index + 1}`
        : `${assignIdPrefix}-act-${index + 1}#${subIndex + 1}`;
    }
    return out;
  });
}

function expandValidatedScenarioAction(rawAction, index, assignIdPrefix) {
  const atMin = rawAction.atMin;
  const isIntakeOrOmitted = rawAction.type === undefined || rawAction.type === 'eat' || rawAction.type === 'drink';
  const hasNonDescCatalogKey = ['presetId', 'mealId', 'foodId', 'items', 'portionScale', 'foodScale', 'drinkScale']
    .some((key) => hasOwnDefined(rawAction, key))
    || hasOwnDefined(rawAction, 'drinkId');

  if (!isIntakeOrOmitted && hasNonDescCatalogKey) {
    throw new Error(
      `Scenario action #${index} (atMin=${atMin}, type=${String(rawAction.type)}) cannot carry food catalog keys`,
    );
  }

  if (isIntakeOrOmitted && (hasNonDescCatalogKey || hasOwnDefined(rawAction, 'description'))) {
    const hasTrigger = CATALOG_TRIGGER_KEYS.some((key) => hasOwnDefined(rawAction, key));
    if (!hasTrigger) {
      throw new Error(
        `Scenario action #${index} (atMin=${atMin}) specifies catalog modifiers without presetId/mealId/foodId/items/description`,
      );
    }

    const unknownKeys = Object.keys(rawAction).filter((key) => !CATALOG_ALLOWED_KEYS.has(key));
    if (unknownKeys.length > 0) {
      throw new Error(
        `Scenario catalog action #${index} (atMin=${atMin}) contains unsupported or conflicting keys: ${unknownKeys.join(', ')}`,
      );
    }

    const presentPrimarySelectors = CATALOG_PRIMARY_SELECTOR_KEYS.filter((key) => hasOwnDefined(rawAction, key));
    if (presentPrimarySelectors.length > 1) {
      throw new Error(
        `Scenario action #${index} (atMin=${atMin}) cannot specify multiple preset selectors: ${presentPrimarySelectors.join(', ')}`,
      );
    }
    if (hasOwnDefined(rawAction, 'items') && (presentPrimarySelectors.length > 0 || hasOwnDefined(rawAction, 'description'))) {
      throw new Error(
        `Scenario action #${index} (atMin=${atMin}) cannot combine items with presetId/mealId/foodId/description`,
      );
    }
    if (hasOwnDefined(rawAction, 'description') && presentPrimarySelectors.length > 0) {
      throw new Error(
        `Scenario action #${index} (atMin=${atMin}) cannot combine description with presetId/mealId/foodId`,
      );
    }
    if (Array.isArray(rawAction.items)) {
      for (let itemIdx = 0; itemIdx < rawAction.items.length; itemIdx += 1) {
        const entry = rawAction.items[itemIdx];
        if (isRecord(entry)) {
          const badItemKeys = Object.keys(entry).filter((key) => !CATALOG_ITEM_ALLOWED_KEYS.has(key));
          if (badItemKeys.length > 0) {
            throw new Error(
              `Scenario action #${index} (atMin=${atMin}) items[${itemIdx}] contains unsupported keys: ${badItemKeys.join(', ')}`,
            );
          }
          const entrySelectors = CATALOG_PRIMARY_SELECTOR_KEYS.filter((key) => hasOwnDefined(entry, key));
          if (entrySelectors.length > 1) {
            throw new Error(
              `Scenario action #${index} (atMin=${atMin}) items[${itemIdx}] cannot specify multiple selectors: ${entrySelectors.join(', ')}`,
            );
          }
        }
      }
    }

    const resolved = resolveCatalogIntake({
      type: rawAction.type,
      presetId: rawAction.presetId ?? rawAction.mealId ?? rawAction.foodId,
      items: rawAction.items,
      description: rawAction.description,
      portionScale: rawAction.portionScale,
      foodScale: rawAction.foodScale,
      drinkScale: rawAction.drinkScale,
      ...(Object.hasOwn(rawAction, 'drinkId') ? { drinkId: rawAction.drinkId } : {}),
      durationMin: rawAction.durationMin,
    });
    if (resolved.status !== 'hit') {
      throw new Error(
        `Failed to resolve scenario catalog action #${index} at atMin=${atMin}: ${resolved.error ?? resolved.reason}`,
      );
    }
    return buildExpandedActionIds(rawAction, resolved.actions, index, assignIdPrefix);
  }

  if (rawAction.type === 'eat' || rawAction.type === 'drink') {
    const unknownKeys = Object.keys(rawAction).filter((key) => !DIRECT_INTAKE_ALLOWED_KEYS.has(key));
    if (unknownKeys.length > 0) {
      throw new Error(
        `Scenario direct intake action #${index} (atMin=${atMin}, type=${rawAction.type}) contains unsupported keys: ${unknownKeys.join(', ')}`,
      );
    }
    const payloadError = readIntakePayload(rawAction);
    if (typeof payloadError === 'string') {
      throw new Error(
        `Invalid scenario ${rawAction.type} action #${index} at atMin=${atMin}: ${payloadError}`,
      );
    }
    const { atMin: _atMin, ...rest } = rawAction;
    return buildExpandedActionIds(rawAction, [rest], index, assignIdPrefix);
  }

  if (typeof rawAction.type !== 'string' || !rawAction.type.trim()) {
    throw new Error(`Scenario action #${index} at atMin=${atMin} must declare a non-empty string type`);
  }

  const { atMin: _atMin, ...rest } = rawAction;
  return buildExpandedActionIds(rawAction, [rest], index, assignIdPrefix);
}

/**
 * Validates `scenario.protocol.actions` against the scheduled simulation window
 * `[0, maxRound - 1]`, expands catalog intake entries, validates direct intake
 * payloads, and groups the resulting actions by `atMin`.
 */
export function buildScenarioActionsByMinute(actions, { maxRound, assignIdPrefix = null } = {}) {
  if (!Number.isInteger(maxRound) || maxRound < 0) {
    throw new Error(`maxRound must be a non-negative integer, got ${String(maxRound)}`);
  }
  if (actions !== undefined && actions !== null && !Array.isArray(actions)) {
    throw new Error('scenario.protocol.actions must be an array');
  }

  const actionsByMinute = new Map();
  const list = actions ?? [];
  for (let index = 0; index < list.length; index += 1) {
    const rawAction = list[index];
    if (!isRecord(rawAction)) {
      throw new Error(`Scenario action #${index} must be a plain object`);
    }
    const { atMin } = rawAction;
    if (typeof atMin !== 'number' || !Number.isInteger(atMin)) {
      throw new Error(`Scenario action #${index} requires an integer atMin, got ${String(atMin)}`);
    }
    if (maxRound === 0 || atMin < 0 || atMin >= maxRound) {
      throw new Error(
        maxRound === 0
          ? `Scenario action #${index} has atMin=${atMin}, but simulation window has 0 rounds`
          : `Scenario action #${index} has atMin=${atMin} outside valid round window [0, ${maxRound - 1}]`,
      );
    }

    const expanded = expandValidatedScenarioAction(rawAction, index, assignIdPrefix);
    const bucket = actionsByMinute.get(atMin) ?? [];
    bucket.push(...expanded);
    actionsByMinute.set(atMin, bucket);
  }

  return actionsByMinute;
}
