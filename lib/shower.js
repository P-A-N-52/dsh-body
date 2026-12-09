import { GARMENT_ZONES } from './wardrobe.js';

export const SHOWER_ACTION_OPS = Object.freeze([
  'start_shower',
  'end_shower',
]);

export const SHOWER_END_REASONS = Object.freeze([
  'manual_stop',
  'interrupted_sleep',
  'interrupted_bed',
  'interrupted_outdoor',
  'interrupted_exercise',
  'interrupted_wear',
]);

const GARMENT_ZONE_SET = new Set(GARMENT_ZONES);
const DISALLOWED_TIMER_KEYS = Object.freeze(['durationMin', 'duration', 'timerMin']);

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeFinite(value) {
  return isFiniteNum(value) && value >= 0;
}

export function createDefaultShowerState() {
  return {
    active: false,
    startedAtSimSec: null,
    endedAtSimSec: null,
    elapsedMin: 0,
    endReason: null,
    skinWet: false,
    wetZones: [],
  };
}

export function normalizeWetZones(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !GARMENT_ZONE_SET.has(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function cloneShowerState(raw) {
  if (!isPlainRecord(raw)) return createDefaultShowerState();
  const active = raw.active === true;
  const wetZones = normalizeWetZones(raw.wetZones);
  const skinWet = active ? true : (raw.skinWet === true || wetZones.length > 0);
  const resolvedWetZones = skinWet && wetZones.length === 0 ? [...GARMENT_ZONES] : wetZones;
  return {
    active,
    startedAtSimSec: isNonNegativeFinite(raw.startedAtSimSec) ? raw.startedAtSimSec : null,
    endedAtSimSec: isNonNegativeFinite(raw.endedAtSimSec) ? raw.endedAtSimSec : null,
    elapsedMin: isNonNegativeFinite(raw.elapsedMin) ? raw.elapsedMin : 0,
    endReason: typeof raw.endReason === 'string' && SHOWER_END_REASONS.includes(raw.endReason)
      ? raw.endReason
      : null,
    skinWet,
    wetZones: resolvedWetZones,
  };
}

export function resolveShowerZones(rawZones) {
  if (rawZones === undefined) return [...GARMENT_ZONES];
  if (!Array.isArray(rawZones) || rawZones.length === 0) return null;
  const seen = new Set();
  const out = [];
  for (const item of rawZones) {
    if (typeof item !== 'string' || !GARMENT_ZONE_SET.has(item)) return null;
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out.length > 0 ? out : null;
}

/**
 * Validate explicit `start_shower` / `end_shower` payloads on `type === 'wardrobe'`.
 * Shower v0.1 intentionally has NO durationMin / countdown / auto-stop; ending is always explicit
 * (`end_shower`) or triggered by a valid interrupting action.
 */
export function validateShowerWardrobeAction(action) {
  if (!isPlainRecord(action) || action.type !== 'wardrobe') return null;
  const op = action.op;
  if (typeof op !== 'string' || !SHOWER_ACTION_OPS.includes(op)) return null;

  for (const key of DISALLOWED_TIMER_KEYS) {
    if (Object.hasOwn(action, key) && action[key] !== undefined) {
      return `${op}: shower does not accept ${key} or auto-stop timers; end explicitly with op "end_shower"`;
    }
  }

  if (op === 'start_shower') {
    if (Object.hasOwn(action, 'rinseWaterG') && action.rinseWaterG !== undefined) {
      if (!isNonNegativeFinite(action.rinseWaterG)) {
        return 'start_shower: rinseWaterG must be a finite non-negative number';
      }
    }
    if (Object.hasOwn(action, 'zones') && action.zones !== undefined) {
      if (resolveShowerZones(action.zones) === null) {
        return `start_shower: zones must be a non-empty array of valid zones (${GARMENT_ZONES.join(', ')})`;
      }
    }
    return null;
  }

  return null;
}

export function formatShowerShortLine(rawShower) {
  const shower = cloneShowerState(rawShower);
  return shower.active ? '洗澡：正在洗澡' : null;
}

export function formatShowerWetZonesLabel(wetZones, zoneLabels = {}) {
  const zones = normalizeWetZones(wetZones);
  if (zones.length === 0 || zones.length >= GARMENT_ZONES.length) return '身上';
  const labels = zones.slice(0, 2).map((z) => zoneLabels[z] ?? '上身');
  return labels.length > 0 ? labels.join('和') : '身上';
}

export function summarizeSkinSurface(rawSkinSurface, rawShower) {
  const shower = cloneShowerState(rawShower);
  const rawZones = isPlainRecord(rawSkinSurface?.zones) ? rawSkinSurface.zones : {};
  let totalSweatG = 0;
  let totalRinseG = 0;
  let totalOtherG = 0;
  const zones = {};
  for (const [zone, zw] of Object.entries(rawZones)) {
    if (!isPlainRecord(zw)) continue;
    const sweatG = isNonNegativeFinite(zw.sweatG) ? zw.sweatG : 0;
    const rinseG = isNonNegativeFinite(zw.rinseG) ? zw.rinseG : 0;
    const otherG = isNonNegativeFinite(zw.otherG) ? zw.otherG : 0;
    totalSweatG += sweatG;
    totalRinseG += rinseG;
    totalOtherG += otherG;
    zones[zone] = {
      sweatG,
      rinseG,
      otherG,
      totalG: sweatG + rinseG + otherG,
    };
  }
  return {
    totalSweatG,
    totalRinseG,
    totalOtherG,
    totalWaterG: totalSweatG + totalRinseG + totalOtherG,
    qualitativeWet: shower.skinWet || totalRinseG >= 1,
    wetZones: shower.skinWet ? [...shower.wetZones] : [],
    odor: rawSkinSurface?.odor ?? null,
    zones,
  };
}

export function formatShowerQualitativeDetail(rawShower, rawSkinSurface) {
  const shower = cloneShowerState(rawShower);
  const skin = summarizeSkinSurface(rawSkinSurface, shower);
  if (shower.active) {
    return '正在洗澡，水流持续淋在身上，皮肤湿润着。';
  }
  if (skin.qualitativeWet) {
    return '当前未在洗澡，但皮肤还湿着，留着冲洗后的清水湿意。';
  }
  return '当前未在洗澡，皮肤干爽。';
}

export function inspectWardrobeState(clothingState, summarizeWardrobe) {
  const state = isPlainRecord(clothingState) ? clothingState : {};
  return {
    status: 'inspected',
    domain: 'wardrobe',
    wornLayerIds: Array.isArray(state.wornLayerIds) ? [...state.wornLayerIds] : [],
    items: typeof summarizeWardrobe === 'function' ? summarizeWardrobe(state.wardrobe) : [],
    shower: cloneShowerState(state.shower),
    skinSurface: summarizeSkinSurface(state.skinSurface, state.shower),
  };
}
