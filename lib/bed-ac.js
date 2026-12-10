export const DUVET_TYPES = Object.freeze(['thin_duvet', 'thick_duvet']);
export const BED_COVERAGES = Object.freeze(['none', 'partial_legs', 'full']);
export const BED_EVENTS = Object.freeze([
  'entered_bed',
  'left_bed',
  'covered',
  'pulled_back',
  'uncovered',
  'kicked_off',
  'changed_duvet',
]);

export const AC_MODES = Object.freeze(['cool', 'heat', 'fan', 'dry', 'auto']);
export const AC_FAN_LEVELS = Object.freeze(['low', 'medium', 'high', 'auto']);
export const AC_TARGET_TEMP_MIN_C = 16;
export const AC_TARGET_TEMP_MAX_C = 30;
export const AC_TIMER_MAX_MIN = 1440;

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

export const BED_AC_ACTION_OPS = Object.freeze([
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

const WARDROBE_OP_SPECS = Object.freeze([
  Object.freeze({
    name: 'wear',
    summary: '按 instanceId 穿上已有单件衣物',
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
    summary: '按 instanceId 脱下在穿单件衣物（不清空皮肤汗湿）',
    readOnly: false,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'remove' }),
        instanceId: Object.freeze({ type: 'string' }),
        targetLocation: Object.freeze({ type: 'string', enum: ['stored', 'laundry', 'drying'] }),
      }),
      required: Object.freeze(['type', 'op', 'instanceId']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'remove', instanceId: 'everyday-cardigan', targetLocation: 'stored' } }),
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
    summary: '只读查看当前衣柜实例、淋浴状态与皮肤表面水分细节',
    readOnly: true,
    executeVia: 'body_act',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        type: Object.freeze({ const: 'wardrobe' }),
        op: Object.freeze({ const: 'inspect' }),
      }),
      required: Object.freeze(['type', 'op']),
    }),
    example: Object.freeze({ tool: 'body_act', arguments: { type: 'wardrobe', op: 'inspect' } }),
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

export function inspectBedAcState(climatePart) {
  const bed = cloneBedState(climatePart?.bed);
  const ac = cloneAcState(climatePart?.ac);
  return {
    status: 'inspected',
    domain: 'set_environment',
    airTemperatureC: isFiniteNum(climatePart?.airTemperatureC) ? climatePart.airTemperatureC : null,
    relativeHumidityPct: isFiniteNum(climatePart?.relativeHumidityPct) ? climatePart.relativeHumidityPct : null,
    exposure: isPlainRecord(climatePart?.exposure) ? climatePart.exposure : { environment: 'indoor', rainSheltered: null },
    bed,
    ac,
    beddingCatalog: BEDDING_CATALOG,
  };
}
