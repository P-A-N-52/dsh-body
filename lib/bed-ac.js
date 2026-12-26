import { THERMAL_ZONES } from './regional-thermal.js';
import { sanitizeWeatherSnapshot } from './weather.js';

const DUVET_TYPES = Object.freeze(['thin_duvet', 'thick_duvet']);
const BED_COVERAGES = Object.freeze(['none', 'partial_legs', 'full']);
const BED_EVENTS = Object.freeze([
  'entered_bed',
  'left_bed',
  'covered',
  'pulled_back',
  'uncovered',
  'kicked_off',
  'changed_duvet',
]);

const AC_MODES = Object.freeze(['cool', 'heat', 'fan', 'dry', 'auto']);
const AC_FAN_LEVELS = Object.freeze(['low', 'medium', 'high', 'auto']);
const AC_TARGET_TEMP_MIN_C = 16;
const AC_TARGET_TEMP_MAX_C = 30;
const AC_TIMER_MAX_MIN = 1440;

export const BEDDING_CATALOG = Object.freeze({
  thin_duvet: Object.freeze({
    id: 'thin_duvet',
    shortName: '薄被',
    thickness: 'thin',
    thermalResistanceClo: Object.freeze({ value: null, unit: 'clo', status: 'unknown', source: null }),
    evaporativeResistance: Object.freeze({ value: null, unit: 'm²·kPa/W', status: 'unknown', source: null }),
  }),
  thick_duvet: Object.freeze({
    id: 'thick_duvet',
    shortName: '厚被',
    thickness: 'thick',
    thermalResistanceClo: Object.freeze({ value: null, unit: 'clo', status: 'unknown', source: null }),
    evaporativeResistance: Object.freeze({ value: null, unit: 'm²·kPa/W', status: 'unknown', source: null }),
  }),
});

const BED_AC_ACTION_OPS = Object.freeze([
  'enter_bed',
  'leave_bed',
  'select_duvet',
  'change_duvet',
  'cover_duvet',
  'pull_back_duvet',
  'uncover_duvet',
  'kick_off_duvet',
  'set_ac',
]);

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function createDefaultBedState() {
  return {
    inBed: false,
    duvetType: null,
    coverage: 'none',
    lastEvent: null,
    lastEventAtSimSec: null,
  };
}

export function createDefaultAcState() {
  return {
    on: false,
    mode: null,
    targetTemperatureC: null,
    fanLevel: null,
    timerMin: null,
  };
}

export function cloneBedState(raw) {
  const base = createDefaultBedState();
  if (!isPlainRecord(raw)) return base;
  const inBed = raw.inBed === true;
  const duvetType = DUVET_TYPES.includes(raw.duvetType) ? raw.duvetType : null;
  let coverage = BED_COVERAGES.includes(raw.coverage) ? raw.coverage : 'none';
  if (!inBed || duvetType === null) coverage = 'none';
  const lastEvent = BED_EVENTS.includes(raw.lastEvent) ? raw.lastEvent : null;
  const lastEventAtSimSec = isFiniteNum(raw.lastEventAtSimSec) && raw.lastEventAtSimSec >= 0
    ? raw.lastEventAtSimSec
    : null;
  return {
    inBed,
    duvetType,
    coverage,
    lastEvent,
    lastEventAtSimSec,
  };
}

export function cloneAcState(raw) {
  const base = createDefaultAcState();
  if (!isPlainRecord(raw)) return base;
  const on = raw.on === true;
  const mode = AC_MODES.includes(raw.mode) ? raw.mode : null;
  const targetTemperatureC = isFiniteNum(raw.targetTemperatureC)
    && raw.targetTemperatureC >= AC_TARGET_TEMP_MIN_C
    && raw.targetTemperatureC <= AC_TARGET_TEMP_MAX_C
    ? raw.targetTemperatureC
    : null;
  const fanLevel = AC_FAN_LEVELS.includes(raw.fanLevel) ? raw.fanLevel : null;
  const timerMin = isFiniteNum(raw.timerMin) && raw.timerMin >= 0 && raw.timerMin <= AC_TIMER_MAX_MIN
    ? raw.timerMin
    : null;
  return {
    on,
    mode,
    targetTemperatureC,
    fanLevel,
    timerMin,
  };
}

/**
 * Validate explicit bed, duvet, and virtual AC actions on `type === 'set_environment'`.
 * Returns `null` for valid actions (or non-bed/AC set_environment ops) and an error string for invalid inputs.
 */
export function validateBedAcEnvironmentAction(action) {
  if (!isPlainRecord(action) || action.type !== 'set_environment') return null;
  const op = action.op;
  if (typeof op !== 'string') return null;
  if (!BED_AC_ACTION_OPS.includes(op)) return null;

  if (op === 'enter_bed') {
    if (Object.hasOwn(action, 'duvetType') && action.duvetType !== null && !DUVET_TYPES.includes(action.duvetType)) {
      return `enter_bed: invalid duvetType "${String(action.duvetType)}"`;
    }
    if (Object.hasOwn(action, 'coverage') && !BED_COVERAGES.includes(action.coverage)) {
      return `enter_bed: invalid coverage "${String(action.coverage)}"`;
    }
    if ((action.coverage === 'full' || action.coverage === 'partial_legs') && action.duvetType === null) {
      return 'enter_bed: non-empty coverage cannot be combined with duvetType null';
    }
    return null;
  }

  if (op === 'leave_bed' || op === 'uncover_duvet' || op === 'kick_off_duvet') {
    return null;
  }

  if (op === 'select_duvet' || op === 'change_duvet') {
    if (!Object.hasOwn(action, 'duvetType')) {
      return `${op}: duvetType is required (thin_duvet, thick_duvet, or null)`;
    }
    if (action.duvetType !== null && !DUVET_TYPES.includes(action.duvetType)) {
      return `${op}: invalid duvetType "${String(action.duvetType)}"`;
    }
    if (Object.hasOwn(action, 'coverage') && !BED_COVERAGES.includes(action.coverage)) {
      return `${op}: invalid coverage "${String(action.coverage)}"`;
    }
    if (action.duvetType === null && action.coverage && action.coverage !== 'none') {
      return `${op}: coverage must be "none" when duvetType is null`;
    }
    return null;
  }

  if (op === 'cover_duvet' || op === 'pull_back_duvet') {
    if (action.coverage !== 'full' && action.coverage !== 'partial_legs') {
      return `${op}: coverage must be "full" or "partial_legs"`;
    }
    if (Object.hasOwn(action, 'duvetType') && !DUVET_TYPES.includes(action.duvetType)) {
      return `${op}: invalid duvetType "${String(action.duvetType)}"`;
    }
    return null;
  }

  if (op === 'set_ac') {
    const keys = ['on', 'mode', 'targetTemperatureC', 'fanLevel', 'timerMin'];
    const presentKeys = keys.filter((k) => Object.hasOwn(action, k) && action[k] !== undefined);
    if (presentKeys.length === 0) {
      return 'set_ac: provide at least one field (on, mode, targetTemperatureC, fanLevel, timerMin)';
    }
    if (Object.hasOwn(action, 'on') && action.on !== undefined && typeof action.on !== 'boolean') {
      return 'set_ac: on must be a boolean';
    }
    if (Object.hasOwn(action, 'mode') && action.mode !== undefined && action.mode !== null && !AC_MODES.includes(action.mode)) {
      return `set_ac: mode must be one of ${AC_MODES.join(', ')} or null`;
    }
    if (Object.hasOwn(action, 'targetTemperatureC') && action.targetTemperatureC !== undefined && action.targetTemperatureC !== null) {
      if (!isFiniteNum(action.targetTemperatureC)
        || action.targetTemperatureC < AC_TARGET_TEMP_MIN_C
        || action.targetTemperatureC > AC_TARGET_TEMP_MAX_C) {
        return `set_ac: targetTemperatureC must be a finite number in [${AC_TARGET_TEMP_MIN_C}, ${AC_TARGET_TEMP_MAX_C}] °C or null`;
      }
    }
    if (Object.hasOwn(action, 'fanLevel') && action.fanLevel !== undefined && action.fanLevel !== null && !AC_FAN_LEVELS.includes(action.fanLevel)) {
      return `set_ac: fanLevel must be one of ${AC_FAN_LEVELS.join(', ')} or null`;
    }
    if (Object.hasOwn(action, 'timerMin') && action.timerMin !== undefined && action.timerMin !== null) {
      if (!isFiniteNum(action.timerMin) || action.timerMin < 0 || action.timerMin > AC_TIMER_MAX_MIN) {
        return `set_ac: timerMin must be a finite number in [0, ${AC_TIMER_MAX_MIN}] min or null`;
      }
    }
    return null;
  }

  return null;
}

/**
 * Pure deterministic reducer for bed, duvet, and virtual AC actions inside `climate.heartbeat`.
 * Rejects invalid inputs cleanly without mutating state; never modifies room temperature, sleep, or wardrobe.
 */
export function applyBedAcAction(currentBed, currentAc, action, { simulatedSeconds = null, exposureEnvironment = 'indoor' } = {}) {
  if (!isPlainRecord(action) || action.type !== 'set_environment' || typeof action.op !== 'string') {
    return { handled: false, changed: false, bed: currentBed, ac: currentAc };
  }
  const op = action.op;
  if (!BED_AC_ACTION_OPS.includes(op)) {
    return { handled: false, changed: false, bed: currentBed, ac: currentAc };
  }
  if (validateBedAcEnvironmentAction(action) !== null) {
    return { handled: true, changed: false, bed: currentBed, ac: currentAc };
  }

  const simSec = isFiniteNum(simulatedSeconds) && simulatedSeconds >= 0 ? simulatedSeconds : null;

  if (op === 'enter_bed') {
    if (exposureEnvironment !== 'indoor') {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    const nextDuvet = Object.hasOwn(action, 'duvetType') ? action.duvetType : currentBed.duvetType;
    const nextCoverage = Object.hasOwn(action, 'coverage') ? action.coverage : currentBed.coverage;
    if ((nextCoverage === 'full' || nextCoverage === 'partial_legs') && nextDuvet === null) {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    return {
      handled: true,
      changed: true,
      bed: {
        inBed: true,
        duvetType: nextDuvet,
        coverage: nextDuvet === null ? 'none' : nextCoverage,
        lastEvent: 'entered_bed',
        lastEventAtSimSec: simSec,
      },
      ac: currentAc,
    };
  }

  if (op === 'leave_bed') {
    if (!currentBed.inBed && currentBed.coverage === 'none') {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    return {
      handled: true,
      changed: true,
      bed: {
        inBed: false,
        duvetType: currentBed.duvetType,
        coverage: 'none',
        lastEvent: 'left_bed',
        lastEventAtSimSec: simSec,
      },
      ac: currentAc,
    };
  }

  if (op === 'select_duvet' || op === 'change_duvet') {
    const nextDuvet = action.duvetType;
    let nextCoverage = Object.hasOwn(action, 'coverage') ? action.coverage : currentBed.coverage;
    if (nextDuvet === null) {
      nextCoverage = 'none';
    } else if (!currentBed.inBed) {
      if (Object.hasOwn(action, 'coverage') && action.coverage !== 'none') {
        return { handled: true, changed: false, bed: currentBed, ac: currentAc };
      }
      nextCoverage = 'none';
    }
    return {
      handled: true,
      changed: true,
      bed: {
        inBed: currentBed.inBed,
        duvetType: nextDuvet,
        coverage: nextCoverage,
        lastEvent: 'changed_duvet',
        lastEventAtSimSec: simSec,
      },
      ac: currentAc,
    };
  }

  if (op === 'cover_duvet' || op === 'pull_back_duvet') {
    if (!currentBed.inBed) {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    const nextDuvet = Object.hasOwn(action, 'duvetType') ? action.duvetType : currentBed.duvetType;
    if (!DUVET_TYPES.includes(nextDuvet)) {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    return {
      handled: true,
      changed: true,
      bed: {
        inBed: true,
        duvetType: nextDuvet,
        coverage: action.coverage,
        lastEvent: op === 'pull_back_duvet' ? 'pulled_back' : 'covered',
        lastEventAtSimSec: simSec,
      },
      ac: currentAc,
    };
  }

  if (op === 'uncover_duvet') {
    if (!currentBed.inBed) {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    return {
      handled: true,
      changed: true,
      bed: {
        inBed: true,
        duvetType: currentBed.duvetType,
        coverage: 'none',
        lastEvent: 'uncovered',
        lastEventAtSimSec: simSec,
      },
      ac: currentAc,
    };
  }

  if (op === 'kick_off_duvet') {
    if (!currentBed.inBed || (currentBed.duvetType === null && currentBed.coverage === 'none')) {
      return { handled: true, changed: false, bed: currentBed, ac: currentAc };
    }
    return {
      handled: true,
      changed: true,
      bed: {
        inBed: true,
        duvetType: currentBed.duvetType,
        coverage: 'none',
        lastEvent: 'kicked_off',
        lastEventAtSimSec: simSec,
      },
      ac: currentAc,
    };
  }

  if (op === 'set_ac') {
    const nextAc = {
      on: Object.hasOwn(action, 'on') && action.on !== undefined ? action.on : currentAc.on,
      mode: Object.hasOwn(action, 'mode') && action.mode !== undefined ? action.mode : currentAc.mode,
      targetTemperatureC: Object.hasOwn(action, 'targetTemperatureC') && action.targetTemperatureC !== undefined
        ? action.targetTemperatureC
        : currentAc.targetTemperatureC,
      fanLevel: Object.hasOwn(action, 'fanLevel') && action.fanLevel !== undefined ? action.fanLevel : currentAc.fanLevel,
      timerMin: Object.hasOwn(action, 'timerMin') && action.timerMin !== undefined ? action.timerMin : currentAc.timerMin,
    };
    const same = nextAc.on === currentAc.on
      && nextAc.mode === currentAc.mode
      && nextAc.targetTemperatureC === currentAc.targetTemperatureC
      && nextAc.fanLevel === currentAc.fanLevel
      && nextAc.timerMin === currentAc.timerMin;
    return {
      handled: true,
      changed: !same,
      bed: currentBed,
      ac: nextAc,
    };
  }

  return { handled: false, changed: false, bed: currentBed, ac: currentAc };
}

export function formatBedShortLine(bed) {
  const b = cloneBedState(bed);
  if (!b.inBed) return null;
  const duvetName = b.duvetType ? BEDDING_CATALOG[b.duvetType]?.shortName ?? '被子' : null;
  if (b.coverage === 'full' && duvetName) return `在床：盖着${duvetName}`;
  if (b.coverage === 'partial_legs' && duvetName) return `在床：${duvetName}仅盖着腿部`;
  if (b.lastEvent === 'kicked_off') return '在床：被子已踢开';
  return '在床：未盖被';
}

export function formatBedQualitativeDetail(bed) {
  const b = cloneBedState(bed);
  const duvetName = b.duvetType ? BEDDING_CATALOG[b.duvetType]?.shortName ?? '被子' : null;
  if (!b.inBed) {
    return duvetName ? `当前不在床上，床上备着${duvetName}。` : '当前不在床上。';
  }
  if (b.coverage === 'full' && duvetName) return `正躺在床上，全身盖着${duvetName}。`;
  if (b.coverage === 'partial_legs' && duvetName) return `正躺在床上，${duvetName}只盖在腿部。`;
  if (b.lastEvent === 'kicked_off') {
    return duvetName ? `正躺在床上，刚才把${duvetName}踢开了，目前未盖被。` : '正躺在床上，被子已踢开。';
  }
  if (b.lastEvent === 'uncovered') {
    return duvetName ? `正躺在床上，已掀开${duvetName}，目前未盖被。` : '正躺在床上，目前未盖被。';
  }
  return duvetName ? `正躺在床上，手边有${duvetName}，目前未盖被。` : '正躺在床上，目前未盖被。';
}

const AC_MODE_LABELS = Object.freeze({
  cool: '制冷',
  heat: '制热',
  dry: '除湿',
  fan: '送风',
  auto: '自动模式',
});

const AC_FAN_LABELS = Object.freeze({
  low: '低风量',
  medium: '中风量',
  high: '高风量',
  auto: '自动风量',
});

export function formatAcShortLine(ac) {
  const a = cloneAcState(ac);
  if (!a.on) return null;
  const modeLabel = a.mode ? AC_MODE_LABELS[a.mode] : null;
  return modeLabel ? `空调：${modeLabel}开启` : '空调：已开启';
}

export function formatAcQualitativeDetail(ac) {
  const a = cloneAcState(ac);
  if (!a.on) return '虚拟空调当前处于关闭状态。';
  const parts = [];
  parts.push(a.mode ? `虚拟空调正处于${AC_MODE_LABELS[a.mode]}开启状态` : '虚拟空调当前已开启');
  if (a.fanLevel) parts.push(`风量为${AC_FAN_LABELS[a.fanLevel]}`);
  if (a.targetTemperatureC !== null) parts.push('已配置设定温度');
  if (a.timerMin !== null && a.timerMin > 0) parts.push('已设置定时');
  return `${parts.join('，')}（仅记录配置，不直接改写实际室温）。`;
}

// Progressive disclosure specs for set_environment (bed, duvet, virtual AC, room/outdoor climate).
// Schemas mirror the real consumers in organs/body-inputs/climate.ts and organs/body-inputs/clothing.ts;
// LLMs discover every consumable op via `op:"describe"` instead of the body_act JSON schema.

// Per-field nullish-fallback contract of lib/weather.js sanitizeWeatherSnapshot: for each canonical key K
// with legacy alias A, the consumer reads `raw[K] ?? raw[A]` — a null or absent K genuinely falls back to
// A, while any non-null K shadows A completely (A is then never read and never validated). The allOf pair
// of clauses expresses exactly that: constraints apply only to the form actually consumed. Reused verbatim
// for the nested weather object and for the flat top-level fields.
function weatherFieldPairClause(canonical, alias, rule) {
  return Object.freeze({
    if: Object.freeze({ properties: Object.freeze({ [canonical]: Object.freeze({ type: 'null' }) }) }),
    then: Object.freeze({ required: Object.freeze([alias]), properties: Object.freeze({ [alias]: rule }) }),
    else: Object.freeze({ required: Object.freeze([canonical]), properties: Object.freeze({ [canonical]: rule }) }),
  });
}
const WEATHER_TEMP_PAIR_CLAUSE = weatherFieldPairClause('temperature2mC', 'airTemperatureC', Object.freeze({ type: 'number' }));
const WEATHER_RH_PAIR_CLAUSE = weatherFieldPairClause('relativeHumidity2mPct', 'relativeHumidityPct', Object.freeze({ type: 'number', minimum: 0, maximum: 100 }));

const ENVIRONMENT_OP_SPECS = Object.freeze([
  Object.freeze({
    name: 'enter_bed',
    summary: '上床（不强制脱衣、不自动入睡、不清空汗湿）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'enter_bed' }),
        duvetType: Object.freeze({ type: ['string', 'null'], enum: ['thin_duvet', 'thick_duvet', null] }),
        coverage: Object.freeze({ type: 'string', enum: ['none', 'partial_legs', 'full'] }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'enter_bed' } }),
  }),
  Object.freeze({
    name: 'leave_bed',
    summary: '起床/离床（自动清除覆盖态，保留床品与穿着/汗湿）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'leave_bed' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'leave_bed' } }),
  }),
  Object.freeze({
    name: 'select_duvet',
    summary: '选择或更换薄被/厚被（change_duvet 为别名）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ enum: ['select_duvet', 'change_duvet'] }),
        duvetType: Object.freeze({ type: ['string', 'null'], enum: ['thin_duvet', 'thick_duvet', null] }),
        coverage: Object.freeze({ type: 'string', enum: ['none', 'partial_legs', 'full'] }),
      }),
      required: Object.freeze(['type', 'op', 'duvetType']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'change_duvet', duvetType: 'thick_duvet' } }),
  }),
  Object.freeze({
    name: 'cover_duvet',
    summary: '在床时盖被（全身 full 或仅腿部 partial_legs）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'cover_duvet' }),
        coverage: Object.freeze({ type: 'string', enum: ['full', 'partial_legs'] }),
        duvetType: Object.freeze({ type: 'string', enum: ['thin_duvet', 'thick_duvet'] }),
      }),
      required: Object.freeze(['type', 'op', 'coverage']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'cover_duvet', duvetType: 'thin_duvet', coverage: 'full' } }),
  }),
  Object.freeze({
    name: 'pull_back_duvet',
    summary: '在床时将被子拉回至全身或仅腿部覆盖',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'pull_back_duvet' }),
        coverage: Object.freeze({ type: 'string', enum: ['full', 'partial_legs'] }),
        duvetType: Object.freeze({ type: 'string', enum: ['thin_duvet', 'thick_duvet'] }),
      }),
      required: Object.freeze(['type', 'op', 'coverage']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'pull_back_duvet', coverage: 'partial_legs' } }),
  }),
  Object.freeze({
    name: 'uncover_duvet',
    summary: '在床时主动掀开被子（coverage 归 none）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'uncover_duvet' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'uncover_duvet' } }),
  }),
  Object.freeze({
    name: 'kick_off_duvet',
    summary: '显式确定性踢被事件（不随机触发，保留床上被子待拉回）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'kick_off_duvet' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'kick_off_duvet' } }),
  }),
  Object.freeze({
    name: 'set_ac',
    summary: '配置虚拟空调开关、模式、设定温度(16-30°C)、风量与定时（仅状态配置，不改实际室温）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'set_ac' }),
        on: Object.freeze({ type: 'boolean' }),
        mode: Object.freeze({ type: ['string', 'null'], enum: ['cool', 'heat', 'fan', 'dry', 'auto', null] }),
        targetTemperatureC: Object.freeze({ type: ['number', 'null'], minimum: 16, maximum: 30 }),
        fanLevel: Object.freeze({ type: ['string', 'null'], enum: ['low', 'medium', 'high', 'auto', null] }),
        timerMin: Object.freeze({ type: ['number', 'null'], minimum: 0, maximum: 1440 }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'set_ac', on: true, mode: 'cool', targetTemperatureC: 24, fanLevel: 'low', timerMin: 120 } }),
  }),
  Object.freeze({
    name: 'set_outdoor_weather',
    summary: '写入室外天气快照（仅限字段、经脱敏；室内微环境与不被在室时的室温都不被覆盖，暴露到室外时有效温湿切换到室外观测值）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      description: '完整温湿对必须齐备：weather 是普通对象时它是唯一数据源（优先于一切平铺字段，嵌套缺半对不能靠平铺补齐）；仅当 weather 省略或为 null 时才改读动作顶层平铺字段，非 null 的非对象值（false/0/字符串/数组等）使整动作无效。温、湿各自按字段独立取 `规范名 ?? 别名`（temperature2mC/airTemperatureC、relativeHumidity2mPct/relativeHumidityPct）：规范名缺失或为 null 时回退别名，非 null 的规范名完全遮蔽别名（别名不再被读取或校验）。非法值（NaN、湿度超 0–100、布尔/字符串）使整动作无效。',
      if: Object.freeze({
        properties: Object.freeze({ weather: Object.freeze({ type: 'object' }) }),
        required: Object.freeze(['weather']),
      }),
      else: Object.freeze({
        allOf: Object.freeze([WEATHER_TEMP_PAIR_CLAUSE, WEATHER_RH_PAIR_CLAUSE]),
      }),
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'set_outdoor_weather' }),
        temperature2mC: Object.freeze({ description: '平铺形 2 m 气温 °C（规范名）；仅当没有嵌套 weather 对象时参与取值' }),
        relativeHumidity2mPct: Object.freeze({ description: '平铺形 2 m 相对湿度 %（规范名）；仅当没有嵌套 weather 对象时参与取值' }),
        airTemperatureC: Object.freeze({ description: '平铺形气温旧别名；仅当规范名缺失或为 null 时被读取' }),
        relativeHumidityPct: Object.freeze({ description: '平铺形相对湿度旧别名；仅当规范名缺失或为 null 时被读取' }),
        weather: Object.freeze({
          type: ['object', 'null'],
          allOf: Object.freeze([WEATHER_TEMP_PAIR_CLAUSE, WEATHER_RH_PAIR_CLAUSE]),
          description: '嵌套天气快照；为普通对象时是唯一数据源并优先于平铺字段。温湿对必填（各按 `规范名 ?? 别名` 取值），其余可选；raw IP 一律拒绝入库',
          properties: Object.freeze({
            temperature2mC: Object.freeze({ description: '2 m 高度气温 °C（规范名）' }),
            airTemperatureC: Object.freeze({ description: '气温旧别名；仅当规范名缺失或为 null 时被读取' }),
            relativeHumidity2mPct: Object.freeze({ description: '2 m 高度相对湿度 %（规范名）' }),
            relativeHumidityPct: Object.freeze({ description: '相对湿度旧别名；仅当规范名缺失或为 null 时被读取' }),
            windSpeed10mMs: Object.freeze({ type: 'number', minimum: 0, description: '10 m 高度风速 m/s' }),
            precipitationMm: Object.freeze({ type: 'number', minimum: 0, description: '降水 mm' }),
            uvIndex: Object.freeze({ type: 'number', minimum: 0, description: '室外紫外线指数 UVI（仅用于皮肤日晒代理与展示，不换算为辐射热或照度）' }),
            shortwaveRadiationWm2: Object.freeze({ type: 'number', minimum: 0, description: '室外水平面短波太阳辐射 W/m²（仅用于露天热平衡与分区日晒增温）' }),
            observationTimeIso: Object.freeze({ type: 'string', description: '观测时间 ISO 字符串' }),
            fetchedAtMs: Object.freeze({ type: 'number', description: '抓取时刻 wallTime 毫秒' }),
            ttlMs: Object.freeze({ type: 'number', description: '缓存有效期毫秒，过期后 stale 自动置真' }),
            stale: Object.freeze({ type: 'boolean' }),
            source: Object.freeze({ type: 'string', enum: ['open-meteo', 'manual', 'recorded_snapshot', 'simulated'] }),
            location: Object.freeze({
              type: ['object', 'null'],
              description: '{ label, latitude, longitude, resolution }。resolution 省略或为 "coordinates" 时经纬度按原精度保留（四位小数，约十米级）；仅显式 resolution:"city" 才舍入到两位小数城市级。经纬度本身不校验隐私级别，不要传入不愿入档的精确坐标',
            }),
          }),
        }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'set_outdoor_weather', weather: { temperature2mC: 8, relativeHumidity2mPct: 92, windSpeed10mMs: 9.5, precipitationMm: 3.4, source: 'manual' } } }),
  }),
  Object.freeze({
    name: 'clear_outdoor_weather',
    summary: '清除室外天气快照（暴露在外时有效温湿回落到室内值，不改晾晒上下文）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'clear_outdoor_weather' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'clear_outdoor_weather' } }),
  }),
  Object.freeze({
    name: 'set_indoor',
    summary: '覆写室内房间微环境（温湿必填成对，可选风速；在室时立即生效，室外天气永不覆盖它）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'set_indoor' }),
        airTemperatureC: Object.freeze({ type: 'number', description: '室内空气温度 °C（必填，与相对湿度成对）' }),
        relativeHumidityPct: Object.freeze({ type: 'number', minimum: 0, maximum: 100, description: '室内相对湿度 %（必填，与气温成对）' }),
        airSpeedMs: Object.freeze({ type: 'number', minimum: 0, description: '可选室内风速 m/s' }),
      }),
      required: Object.freeze(['type', 'op', 'airTemperatureC', 'relativeHumidityPct']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'set_indoor', airTemperatureC: 23, relativeHumidityPct: 48 } }),
  }),
  Object.freeze({
    name: 'set_exposure',
    summary: '切换室内/室外遮蔽/室外露天暴露（外出时强制离床；有天气快照则有效温湿切换到室外值）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'set_exposure' }),
        environment: Object.freeze({ type: 'string', enum: ['indoor', 'outdoor_sheltered', 'outdoor_exposed'] }),
        rainSheltered: Object.freeze({ type: 'boolean', description: '可选遮雨布尔；缺省时 indoor/outdoor_sheltered 为 true，outdoor_exposed 为 null（缺数据不默认淋雨）' }),
      }),
      required: Object.freeze(['type', 'op', 'environment']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'set_exposure', environment: 'outdoor_sheltered' } }),
  }),
  Object.freeze({
    name: 'set_light',
    summary: '显式设置眼位环境照度 lightLux（lx；有限非负数，0 为显式黑暗，null 清除回未提供）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'set_light' }),
        lux: Object.freeze({
          type: ['number', 'null'],
          minimum: 0,
          description: '眼位环境照度 lx：有限非负数，0 为显式黑暗；null 清除显式输入回到未提供（缺省走旧代理）；非法值动作被忽略',
        }),
      }),
      required: Object.freeze(['type', 'op', 'lux']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'set_light', lux: 300 } }),
  }),
  Object.freeze({
    name: 'inspect',
    summary: '只读查看当前床位/被子、虚拟空调与室内外环境精确配置',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'set_environment' }),
        op: Object.freeze({ const: 'inspect' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'set_environment', op: 'inspect' } }),
  }),
]);

const WARDROBE_DRYING_CONTEXT_ENUM = Object.freeze(['indoor', 'outdoor_sheltered', 'outdoor_exposed']);
const WARDROBE_DRYING_CONTEXT_PARAM = Object.freeze({
  type: 'string',
  enum: WARDROBE_DRYING_CONTEXT_ENUM,
  description: '晾晒环境，仅在目标落位为 drying 时生效；缺省为 null（未知环境，未标定面料不自动干燥）',
});
const WARDROBE_TARGET_LOCATION_PARAM = Object.freeze({
  type: 'string',
  enum: ['stored', 'laundry', 'drying'],
  description: '脱下后的落位；缺省按清洁度决定（washed_wet → drying，sweaty/soiled → laundry，其余 → stored）',
});

const WARDROBE_OP_SPECS = Object.freeze([
  Object.freeze({
    name: 'seed_starter',
    summary: '幂等写入可选入门衣物分组（已有 instanceId 跳过，不覆盖现状）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'seed_starter' }),
        pack: Object.freeze({ type: 'string', enum: ['starter', 'feminine', 'all'], description: '缺省 starter；无效值回落 starter' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'seed_starter', pack: 'all' } }),
  }),
  Object.freeze({
    name: 'add',
    summary: '向衣柜登记一件新的衣物实例（instanceId 已存在或模板未知则跳过；可落成穿着/收纳/待洗/晾晒；直接落成穿着时若任一独占穿着槽被占用则不创建实例）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'add' }),
        instanceId: Object.freeze({ type: 'string' }),
        templateId: Object.freeze({ type: 'string', description: 'lib/wardrobe-templates.json 里的固定模板 ID；inspect(includeCatalog) 可列出合法目录' }),
        label: Object.freeze({ type: 'string' }),
        location: Object.freeze({ type: 'string', enum: ['stored', 'worn', 'laundry', 'drying'], description: '缺省 stored' }),
        dryingContext: WARDROBE_DRYING_CONTEXT_PARAM,
      }),
      required: Object.freeze(['type', 'op', 'instanceId', 'templateId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'add', instanceId: 'my-towel', templateId: 'cotton_tshirt_raccuglia2018', label: '毛巾', location: 'stored' } }),
  }),
  Object.freeze({
    name: 'wear',
    summary: '按 instanceId 穿上已有单件衣物（重复穿同一件为幂等；任一独占穿着槽被其他在穿件占用时整体拒绝该动作，先入队回执不代表穿上，可用 inspect 查询阻挡；同轮先脱后穿合法）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'wear' }),
        instanceId: Object.freeze({ type: 'string' }),
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'wear', instanceId: 'everyday-nightgown' } }),
  }),
  Object.freeze({
    name: 'remove',
    summary: '按 instanceId 脱下在穿单件衣物（不清空皮肤汗湿；washed_wet 缺省落晾晒、sweaty/soiled 缺省落待洗、其余缺省回收纳）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'remove' }),
        instanceId: Object.freeze({ type: 'string' }),
        targetLocation: WARDROBE_TARGET_LOCATION_PARAM,
        dryingContext: WARDROBE_DRYING_CONTEXT_PARAM,
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'remove', instanceId: 'everyday-cardigan', targetLocation: 'stored' } }),
  }),
  Object.freeze({
    name: 'hang',
    summary: '把非在穿衣物挂上晾晒（无论此前落位；重复挂晾可更换晾晒环境）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'hang' }),
        instanceId: Object.freeze({ type: 'string' }),
        dryingContext: WARDROBE_DRYING_CONTEXT_PARAM,
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'hang', instanceId: 'starter-polyester-shirt', dryingContext: 'outdoor_sheltered' } }),
  }),
  Object.freeze({
    name: 'move',
    summary: '移动非在穿衣物的落位（stored/laundry/drying；移出晾晒即停止干燥）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'move' }),
        instanceId: Object.freeze({ type: 'string' }),
        location: Object.freeze({ type: 'string', enum: ['stored', 'laundry', 'drying'] }),
        dryingContext: WARDROBE_DRYING_CONTEXT_PARAM,
      }),
      required: Object.freeze(['type', 'op', 'instanceId', 'location']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'move', instanceId: 'starter-denim-jeans', location: 'drying', dryingContext: 'indoor' } }),
  }),
  Object.freeze({
    name: 'wash',
    summary: '洗涤非在穿衣物（清空分区汗湿/清水/其他水并按 rinseWaterG 注入清水；有清水缺省落晾晒，无清水缺省落收纳）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'wash' }),
        instanceId: Object.freeze({ type: 'string' }),
        rinseWaterG: Object.freeze({ type: 'number', minimum: 0, description: '洗后残留清水 g；省略或 0 则洗后干净无水' }),
        targetLocation: Object.freeze({ type: 'string', enum: ['stored', 'laundry', 'drying'] }),
        dryingContext: WARDROBE_DRYING_CONTEXT_PARAM,
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'wash', instanceId: 'starter-cotton-tshirt', rinseWaterG: 30, dryingContext: 'outdoor_sheltered' } }),
  }),
  Object.freeze({
    name: 'dry_garment',
    summary: '显式结算任意落位衣物的干燥量（手动干预蒸发，不影响自然晾干速率状态）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'dry_garment' }),
        instanceId: Object.freeze({ type: 'string' }),
        evaporateG: Object.freeze({ type: 'number', minimum: 0, exclusiveMinimum: 0, description: '本轮蒸发掉的水量 g，超出存量按存量结算' }),
      }),
      required: Object.freeze(['type', 'op', 'instanceId', 'evaporateG']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'dry_garment', instanceId: 'starter-cotton-tshirt', evaporateG: 8 } }),
  }),
  Object.freeze({
    name: 'configure_moisture',
    summary: '配置显式 design 湿度/干燥参数（汗液传递、干燥速率、淋雨捕获；config 为 null 时清空配置恢复默认关闭）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'configure_moisture' }),
        config: Object.freeze({
          type: ['object', 'null'],
          description: '湿度配置对象；null 清空恢复默认关闭。含 exposure 键（哪怕 {}）即进入 v0.3 双向暴露模式：汗内→外级联（transferFractionPerMin 显式 0=不透层截断渗透、映射未列出的层跳过不参与；absorptionFraction/passOnFraction）、雨外→内（rainCatchGPerMmPerMin）、分区容量（designSaturationCapacityGPerM2 × zoneAreaM2）、皮肤/边界蒸发（skinSweatEvaporationFractionPerMin/boundaryEvaporationFraction）与 garmentEvaporationRateGPerMin；exposure 内标量键缺失并入 design 默认、显式 0 照实生效，zoneWeights/zoneAreaM2 一旦显式给出对象就只有列出的分区参与（未列出分区权重/面积为 0）。不含 exposure 时维持冻结旧式定量回放：比例字段只收裸数值：coveredBodyAreaFraction(0–1)、skinEvaporationFraction(0–1)；zoneWeights 与 zoneAreaM2 只收逐分区映射（{分区:正数权重}/{分区:正数面积 m²}，裸数值无效被丢弃）。速率字段 skinToGarmentTransferFraction 与 garmentEvaporationRateGPerMin 可给裸数值或映射；映射按键解析的顺序为 instanceId → templateId → 单一纤维，无效条目（如包成 {status,value}）只被忽略、不影响后续键命中——例如实例键无效时仍可命中模板或单纤维速率。仅 dryingRatesGPerMin 与 outdoorRainCatchGPerMmPerMin 两个子对象必须带 status:"design" 标注（如 { status: "design", indoor: {...} }）。注意：冻结模式下汗液传递要求 coveredBodyAreaFraction 与 zoneWeights 成对有效，缺一即整组不生效；误把比例包成 {status:"design",value:...} 会被当作无效输入丢弃。若最终没有任何有效键组（成对的汗液传递、干燥速率、通用蒸发速率、淋雨捕获或 exposure），整个配置回落 null（等同清空）。结构细节见 docs/2026-12-09-wardrobe-v01-and-moisture.md 与 docs/2026-12-09-weather-drying-odor-and-thermal-layers.md',
        }),
      }),
      required: Object.freeze(['type', 'op', 'config']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'configure_moisture', config: { dryingRatesGPerMin: { status: 'design', indoor: { cotton_tshirt_raccuglia2018: 5 } } } } }),
  }),
  Object.freeze({
    name: 'start_shower',
    summary: '开始淋浴（需室内、离床且先显式脱衣；不设时长或倒计时，持续至显式 end_shower 或打断）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'start_shower' }),
        rinseWaterG: Object.freeze({ type: 'number', minimum: 0, description: '可选；仅在调用方显式指定水量时单次计入皮肤清水账，省略则只记定性湿态' }),
        zones: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }), description: '可选皮肤分区子集，省略为全部身体皮肤分区' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'start_shower' } }),
  }),
  Object.freeze({
    name: 'end_shower',
    summary: '显式结束进行中的淋浴（只结算一次，保留已冲洗与皮肤湿态，不自动擦干或穿衣）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'end_shower' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'end_shower' } }),
  }),
  Object.freeze({
    name: 'wipe_skin',
    summary: '擦干皮肤表面的清水与汗湿（结束淋浴后用于擦干，可按 zones 局部擦干）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'wipe_skin' }),
        zones: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'wipe_skin' } }),
  }),
  Object.freeze({
    name: 'rinse_skin',
    summary: '单次清水冲洗皮肤分区（保留旧用法，不进入持续淋浴态）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'rinse_skin' }),
        rinseWaterG: Object.freeze({ type: 'number', minimum: 0 }),
        zones: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string' }) }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'rinse_skin', rinseWaterG: 35 } }),
  }),
  Object.freeze({
    name: 'inspect',
    summary: '角色视角查看衣柜：在穿与收纳/待洗/晾晒的简短清单（名称、落位、穿搭阻挡），附淋浴与否与皮肤干湿定性；精确水量、清洁度与污渍克数等管理面读数已移出角色投影，库层 inspectWardrobeState 保留精确管理用途；includeCatalog:true 主动展开精简模板目录（名称/类别/占槽/当前可穿性与阻挡）',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'inspect' }),
        includeCatalog: Object.freeze({ type: 'boolean', description: 'true 时附精简模板目录及每件模板的当前阻挡预览' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'inspect' } }),
  }),
  Object.freeze({
    name: 'look',
    summary: '角色视觉观察：不带 instanceId 时翻看收纳衣物并报告可见湿痕与污渍；带 instanceId 时凑近看单件（在穿衣只看未被外层遮挡的外露面），zone 可选限定分区',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'look' }),
        instanceId: Object.freeze({ type: 'string', description: '可选；省略则翻看柜内收纳/待洗/晾晒衣物' }),
        zone: Object.freeze({ type: 'string', description: '可选身体分区，仅在看单件时生效；必须被该衣物覆盖' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'look', instanceId: 'starter-cotton-tshirt' } }),
  }),
  Object.freeze({
    name: 'touch',
    summary: '按 instanceId 触摸单件衣物：报告摸到的干湿与黏感；在穿衣的最内层给出贴身湿黏感、最外层给出外表面手感，夹在中间的层摸不着；zone 可选限定分区',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'touch' }),
        instanceId: Object.freeze({ type: 'string' }),
        zone: Object.freeze({ type: 'string', description: '可选身体分区；必须被该衣物覆盖' }),
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'touch', instanceId: 'starter-cotton-tshirt', zone: 'chest' } }),
  }),
  Object.freeze({
    name: 'smell',
    summary: '按 instanceId 凑近闻单件衣物：报告气味浓淡与注脚（汗味/土腥味）；在穿且被外层完全盖住的衣物气味衰减一档；zone 可选但必须被该衣物覆盖',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'smell' }),
        instanceId: Object.freeze({ type: 'string' }),
        zone: Object.freeze({ type: 'string', description: '可选身体分区；必须被该衣物覆盖' }),
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'smell', instanceId: 'starter-cotton-tshirt' } }),
  }),
  Object.freeze({
    name: 'self_touch',
    summary: '只读触摸自己的一处身体分区：按最外层实际接触（在穿最外层衣料或裸皮）给冷热、干湿与黏贴的定性线索；多层衣物只反馈最外层，旧式热层记为未知触感，缺局部数据标未知，回退全身出汗代理时标明全身未分区',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'self_touch' }),
        zone: Object.freeze({
          type: 'string',
          enum: THERMAL_ZONES,
          description: '必填身体分区（THERMAL_ZONES 英文键：chest/abdomen/upperBack/lowerBack/shouldersArms/hipsThighs/lowerLegs/head/face/neck/hands/feet）',
        }),
      }),
      required: Object.freeze(['type', 'op', 'zone']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'self_touch', zone: 'hands' } }),
  }),
]);

const ENV_SPEC_BY_NAME = new Map(ENVIRONMENT_OP_SPECS.map((s) => [s.name, s]));
ENV_SPEC_BY_NAME.set('change_duvet', ENV_SPEC_BY_NAME.get('select_duvet'));
const WARDROBE_SPEC_BY_NAME = new Map(WARDROBE_OP_SPECS.map((s) => [s.name, s]));

export function getFullBedAcExposureSpecs() {
  return ENVIRONMENT_OP_SPECS;
}

export function listEnvironmentOps(query = null) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const items = ENVIRONMENT_OP_SPECS
    .filter((s) => !q || s.name.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q))
    // 无过滤词 = 一次性暴露整类完整规格（parameters + example），LLM 一次调用即可发动作，
    // 不必再逐条 describe；带过滤词只回轻量摘要，命中后再 describe 单条。
    .map((s) => (q
      ? { name: s.name, summary: s.summary, readOnly: s.readOnly, executeVia: s.executeVia }
      : { ...s }));
  return {
    status: 'described',
    domain: 'set_environment',
    ops: items,
  };
}

export function describeEnvironmentOp(name) {
  if (typeof name !== 'string' || !name.trim()) return { ok: false, statusCode: 400, error: 'name must be a non-empty string' };
  const key = name.trim();
  const spec = ENV_SPEC_BY_NAME.get(key);
  if (!spec) {
    return {
      ok: false,
      statusCode: 404,
      error: `Unknown set_environment op "${key}"`,
      unknownOp: key,
      availableOps: ENVIRONMENT_OP_SPECS.map((s) => s.name),
    };
  }
  return {
    ok: true,
    statusCode: 200,
    receipt: {
      status: 'described',
      domain: 'set_environment',
      name: key,
      summary: spec.summary,
      readOnly: spec.readOnly,
      executeVia: spec.executeVia,
      parameters: spec.parameters,
      example: spec.example,
    },
  };
}

export function listWardrobeOps(query = null) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const items = WARDROBE_OP_SPECS
    .filter((s) => !q || s.name.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q))
    // 同 listEnvironmentOps：无过滤词一次暴露整类完整规格，带过滤词只回轻量摘要。
    .map((s) => (q
      ? { name: s.name, summary: s.summary, readOnly: s.readOnly, executeVia: s.executeVia }
      : { ...s }));
  return {
    status: 'described',
    domain: 'wardrobe',
    ops: items,
  };
}

export function describeWardrobeOp(name) {
  if (typeof name !== 'string' || !name.trim()) return { ok: false, statusCode: 400, error: 'name must be a non-empty string' };
  const key = name.trim();
  const spec = WARDROBE_SPEC_BY_NAME.get(key);
  if (!spec) {
    return {
      ok: false,
      statusCode: 404,
      error: `Unknown wardrobe op "${key}"`,
      unknownOp: key,
      availableOps: WARDROBE_OP_SPECS.map((s) => s.name),
    };
  }
  return {
    ok: true,
    statusCode: 200,
    receipt: {
      status: 'described',
      domain: 'wardrobe',
      name: key,
      summary: spec.summary,
      readOnly: spec.readOnly,
      executeVia: spec.executeVia,
      parameters: spec.parameters,
      example: spec.example,
    },
  };
}

function cloneIndoorInspect(raw) {
  if (!isPlainRecord(raw)) return null;
  if (!isFiniteNum(raw.airTemperatureC) || !isFiniteNum(raw.relativeHumidityPct)) return null;
  return {
    airTemperatureC: raw.airTemperatureC,
    relativeHumidityPct: raw.relativeHumidityPct,
    airSpeedMs: isFiniteNum(raw.airSpeedMs) && raw.airSpeedMs >= 0 ? raw.airSpeedMs : null,
    source: typeof raw.source === 'string' ? raw.source : 'manual',
  };
}

export function inspectBedAcState(climatePart) {
  const bed = cloneBedState(climatePart?.bed);
  const ac = cloneAcState(climatePart?.ac);
  return {
    status: 'inspected',
    domain: 'set_environment',
    airTemperatureC: isFiniteNum(climatePart?.airTemperatureC) ? climatePart.airTemperatureC : null,
    relativeHumidityPct: isFiniteNum(climatePart?.relativeHumidityPct) ? climatePart.relativeHumidityPct : null,
    lightLux: isFiniteNum(climatePart?.lightLux) && climatePart.lightLux >= 0 ? climatePart.lightLux : null,
    indoor: cloneIndoorInspect(climatePart?.indoor),
    outdoor: sanitizeWeatherSnapshot(climatePart?.outdoor),
    exposure: isPlainRecord(climatePart?.exposure) ? climatePart.exposure : { environment: 'indoor', rainSheltered: null },
    bed,
    ac,
    beddingCatalog: BEDDING_CATALOG,
  };
}
