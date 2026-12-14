/*
 * DSH 会话工具：`body_bind` 管理身体与会话的显式绑定/休眠，
 * `body_state` 把已提交快照转为纯定性体感描述（零数字、零单位，受 nsfw 开关门控），
 * `body_act` 以自然语言 description 为主入口调用后台 LLM 翻译官转换为结构化生理动作提交 Gateway（也支持直接传入完整数值字段直通）。
 * 动作 id 由会话 ID 与工具调用 ID 稳定生成，同一调用重试复用同一个 id。
 * 回执里的 202 queued 只表示入队；动作在后续轮次提交后才反映到 `body_state`。
 */
import { createHash, randomUUID } from 'node:crypto';
import { readExtensibleSensation } from './lib/extensible-sensation.ts';
import {
  describeIntakeFunction,
  invokeIntakeFunction,
  listIntakeFunctions,
  resolveCatalogIntake,
} from './lib/food-catalog.js';
import {
  describeEnvironmentOp,
  describeWardrobeOp,
  formatAcQualitativeDetail,
  formatAcShortLine,
  formatBedQualitativeDetail,
  formatBedShortLine,
  inspectBedAcState,
  listEnvironmentOps,
  listWardrobeOps,
  validateBedAcEnvironmentAction,
} from './lib/bed-ac.js';
import {
  cloneShowerState,
  formatShowerQualitativeDetail,
  formatShowerShortLine,
  formatShowerWetZonesLabel,
  summarizeSkinSurface,
  validateShowerWardrobeAction,
} from './lib/shower.js';
import { resolveCurrentlyWornDisplayNames } from './lib/wardrobe.js';
import { observeWardrobe } from './lib/wardrobe-observation.js';
import { wearingFeel } from './lib/wearing-feel.js';
import { wornByZone } from './lib/wardrobe-slots.js';
import { containsRawIpFieldOrValue } from './lib/weather.js';
import {
  BASE_ACTION_TYPES,
  NSFW_ACTION_TYPES,
  NSFW_LACTATION_ACTION_TYPES,
  NSFW_SEXUAL_ACTION_TYPES,
  TRANSLATABLE_ACTION_TYPES,
  createBodyActionTranslator,
  extractExplicitOverrides,
  hasCompleteDirectFields,
  mealKinds,
  stripTranslatorInputFields,
  validateOptionalNumericOverrides,
  validateStructuredAction,
} from './action-translator.js';

export { mealKinds };

const DISALLOWED_PART_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const NSFW_SEXUAL_FOCUS_ALIASES = new Set([
  'sex',
  'orgasm',
  'sexual',
  'sexualresponse',
  'sexualdesire',
  'cuedesiremm',
  'testes',
  'epididymis',
  'arousal',
  'libido',
]);

const NSFW_LACTATION_FOCUS_ALIASES = new Set([
  'mammary',
  'mammaryglands',
  'milk',
  'breastfeed',
  'express_milk',
  'lactation',
]);

const NSFW_ONLY_FOCUS_ALIASES = new Set(['nsfw', ...NSFW_SEXUAL_FOCUS_ALIASES, ...NSFW_LACTATION_FOCUS_ALIASES]);

/**
 * A focus alias is redacted when the category it belongs to is switched off;
 * the bare `nsfw` alias is redacted only when both categories are off.
 */
function focusRedactedFor(lowerFocus, { nsfwSexualEnabled, nsfwLactationEnabled }) {
  const requiresSexual = NSFW_SEXUAL_FOCUS_ALIASES.has(lowerFocus);
  const requiresLactation = NSFW_LACTATION_FOCUS_ALIASES.has(lowerFocus);
  if (requiresSexual && !requiresLactation) return !nsfwSexualEnabled;
  if (requiresLactation && !requiresSexual) return !nsfwLactationEnabled;
  return NSFW_ONLY_FOCUS_ALIASES.has(lowerFocus) && !nsfwSexualEnabled && !nsfwLactationEnabled;
}

const FOCUS_AREA_ALIASES = new Map([
  ['all', 'all'],
  ['interoception', 'all'],
  ['brainnotify', 'all'],
  ['hunger', 'hunger'],
  ['fullness', 'hunger'],
  ['appetite', 'hunger'],
  ['stomach', 'hunger'],
  ['stomachghrelin', 'hunger'],
  ['stomachsensory', 'hunger'],
  ['duodenum', 'hunger'],
  ['digestion', 'hunger'],
  ['craving', 'hunger'],
  ['foodcraving', 'hunger'],
  ['thirst', 'thirst'],
  ['hydration', 'thirst'],
  ['water', 'thirst'],
  ['bodyfluid', 'thirst'],
  ['salivaryglands', 'thirst'],
  ['hypothalamusthirst', 'thirst'],
  ['hypothalamusadh', 'thirst'],
  ['smallintestine', 'thirst'],
  ['drymouth', 'thirst'],
  ['urinary', 'urinary'],
  ['bladder', 'urinary'],
  ['kidney', 'urinary'],
  ['urine', 'urinary'],
  ['bowel', 'bowel'],
  ['colon', 'bowel'],
  ['stool', 'bowel'],
  ['defecation', 'bowel'],
  ['respiration', 'respiration'],
  ['lungs', 'respiration'],
  ['lungsventilation', 'respiration'],
  ['bloodoxygen', 'respiration'],
  ['oxygen', 'respiration'],
  ['breathing', 'respiration'],
  ['dyspnea', 'respiration'],
  ['circulation', 'circulation'],
  ['heart', 'circulation'],
  ['blood', 'circulation'],
  ['cardiovascular', 'circulation'],
  ['pulse', 'circulation'],
  ['palpitation', 'circulation'],
  ['temperature', 'temperature'],
  ['thermoregulation', 'temperature'],
  ['heat', 'temperature'],
  ['cold', 'temperature'],
  ['skin', 'temperature'],
  ['sweat', 'temperature'],
  ['thermal', 'temperature'],
  ['clothing', 'clothing'],
  ['clothes', 'clothing'],
  ['wardrobe', 'clothing'],
  ['bed', 'bed'],
  ['bedding', 'bed'],
  ['duvet', 'bed'],
  ['ac', 'ac'],
  ['aircon', 'ac'],
  ['climate', 'ac'],
  ['shower', 'shower'],
  ['洗澡', 'shower'],
  ['淋浴', 'shower'],
  ['sleep', 'sleep'],
  ['sleepiness', 'sleep'],
  ['pineal', 'sleep'],
  ['rest', 'sleep'],
  ['activity', 'activity'],
  ['physicalactivity', 'activity'],
  ['exercise', 'activity'],
  ['fatigue', 'fatigue'],
  ['muscle', 'fatigue'],
  ['muscles', 'fatigue'],
  ['musclehead', 'fatigue'],
  ['muscletrunk', 'fatigue'],
  ['musclelimbs', 'fatigue'],
  ['muscleglucose', 'fatigue'],
  ['strength', 'fatigue'],
  ['metabolism', 'metabolism'],
  ['glucose', 'metabolism'],
  ['liver', 'metabolism'],
  ['pancreasendocrine', 'metabolism'],
  ['kidneyglucose', 'metabolism'],
  ['kidneygluconeogenesis', 'metabolism'],
  ['energy', 'metabolism'],
  ['bloodsugar', 'metabolism'],
  ['hypoglycemia', 'metabolism'],
  ['bloodcalcium', 'metabolism'],
  ['parathyroid', 'metabolism'],
  ['thyroid', 'metabolism'],
  ['endocrine', 'metabolism'],
  ['stress', 'stress'],
  ['adrenal', 'stress'],
  ['pituitary', 'stress'],
  ['autonomic', 'stress'],
  ['reward', 'stress'],
  ['hypothalamusendocrine', 'stress'],
  ['tension', 'stress'],
  ['cortisol', 'stress'],
  ['esophagus', 'discomfort'],
  ['discomfort', 'discomfort'],
  ['reproductive', 'reproductive'],
  ['uterus', 'reproductive'],
  ['ovaries', 'reproductive'],
  ['cramp', 'reproductive'],
  ['menstrual', 'reproductive'],
  ['nsfw', 'nsfw'],
  ['sex', 'sexual'],
  ['orgasm', 'sexual'],
  ['sexual', 'sexual'],
  ['sexualresponse', 'sexual'],
  ['sexualdesire', 'sexual'],
  ['cuedesiremm', 'sexual'],
  ['arousal', 'sexual'],
  ['libido', 'sexual'],
  ['testes', 'sexual'],
  ['epididymis', 'sexual'],
  ['mammary', 'mammary'],
  ['mammaryglands', 'mammary'],
  ['lactation', 'mammary'],
  ['milk', 'mammary'],
  ['breastfeed', 'mammary'],
  ['express_milk', 'mammary'],
]);

const LEVEL_RANK = {
  urgent: 4,
  strong: 3,
  marked: 2,
  steady: 1,
  mild: 0,
};

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sanitizeNoDigits(text, fallback = '身上泛起异样感受。') {
  if (typeof text !== 'string') return fallback;
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (!/[\d０-９]/.test(trimmed)) return trimmed;
  return fallback;
}

function sanitizeFocusLabel(rawFocus) {
  if (typeof rawFocus !== 'string') return 'all';
  const trimmed = rawFocus.trim();
  if (!trimmed) return 'all';
  return /[\d０-９]/.test(trimmed) ? 'unknown' : trimmed;
}

function isNsfwEnabled(gateway) {
  return Boolean(gateway?.getNsfw?.() ?? gateway?.getNsfwSexual?.() ?? gateway?.getNsfwLactation?.());
}

function isNsfwSexualEnabled(gateway) {
  if (typeof gateway?.getNsfwSexual === 'function') return Boolean(gateway.getNsfwSexual());
  return isNsfwEnabled(gateway);
}

function isNsfwLactationEnabled(gateway) {
  if (typeof gateway?.getNsfwLactation === 'function') return Boolean(gateway.getNsfwLactation());
  return isNsfwEnabled(gateway);
}

function getGatewayHealthSafe(gateway) {
  if (typeof gateway?.getHealth !== 'function') return null;
  try {
    return gateway.getHealth();
  } catch {
    return null;
  }
}

function readPart(parts, id) {
  if (!isPlainRecord(parts) || !Object.hasOwn(parts, id)) return undefined;
  return isPlainRecord(parts[id]) ? parts[id] : undefined;
}

function readMm(partObj, field) {
  if (!partObj || !Object.hasOwn(partObj, field)) return undefined;
  const value = partObj[field];
  return isFiniteNumber(value) ? clamp(value, 0, 100) : undefined;
}

function readNum(partObj, field) {
  if (!partObj || !Object.hasOwn(partObj, field)) return undefined;
  const value = partObj[field];
  return isFiniteNumber(value) ? value : undefined;
}

function bandOf(mm, marked = 65, strong = 85, mild = 40) {
  if (!isFiniteNumber(mm)) return 0;
  if (mm >= strong) return 3;
  if (mm >= marked) return 2;
  if (mm >= mild) return 1;
  return 0;
}

function bandToLevel(band) {
  if (band >= 3) return 'strong';
  if (band === 2) return 'marked';
  if (band === 1) return 'mild';
  return 'steady';
}

function resolveExecSessionId(exec) {
  const candidate = exec?.agent?.session?.id
    ?? exec?.agent?.id
    ?? exec?.session?.id
    ?? exec?.sessionId;
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : null;
}

function resolveBindTargetSessionId(args, exec) {
  const execSessionId = resolveExecSessionId(exec);
  const argSessionId = typeof args?.sessionId === 'string' && args.sessionId.trim() !== ''
    ? args.sessionId.trim()
    : null;
  if (execSessionId !== null) {
    if (argSessionId !== null && argSessionId !== execSessionId) {
      return { sessionId: null, mismatch: true };
    }
    return { sessionId: execSessionId, mismatch: false };
  }
  return { sessionId: argSessionId, mismatch: false };
}

function redactUnownedFocus(rawFocus) {
  const trimmed = typeof rawFocus === 'string' ? rawFocus.trim() : '';
  if (!trimmed) return 'all';
  if (NSFW_ONLY_FOCUS_ALIASES.has(trimmed.toLowerCase())) return 'redacted';
  return sanitizeFocusLabel(trimmed);
}

export function buildActionPayload(args, { sessionId, callId }) {
  const digest = createHash('sha256').update(`${sessionId}\0${callId}`).digest('hex');
  return { ...args, id: `body-${digest.slice(0, 32)}`, sessionId };
}

// 枚举与提示的权威来源是 getCapabilities()（Gateway 已按 NSFW 开关与模块装载过滤）：
// 未装载模块的动作不广告。Gateway 未就绪或宿主侧 mock 拿不到 capabilities 时，
// 才回退静态拼装（BASE + 开关拼 NSFW），保证旧 mock 与启动期 schema 可用。
function getCapabilitiesTypes(gateway) {
  if (typeof gateway?.getCapabilities !== 'function') return null;
  let capabilities;
  try {
    capabilities = gateway.getCapabilities();
  } catch {
    return null;
  }
  if (!capabilities || typeof capabilities !== 'object') return null;
  const types = Object.keys(capabilities)
    .filter((type) => type && Array.isArray(capabilities[type]) && capabilities[type].length > 0);
  return types.length > 0 ? types : [];
}

function getExtraActionTypes(gateway) {
  const types = getCapabilitiesTypes(gateway) ?? [];
  return types
    .filter((type) => !BASE_ACTION_TYPES.includes(type) && !NSFW_ACTION_TYPES.includes(type))
    .sort();
}

function getAllowedActionTypes(gateway) {
  const capabilityTypes = getCapabilitiesTypes(gateway);
  if (capabilityTypes !== null) {
    const base = BASE_ACTION_TYPES.filter((type) => capabilityTypes.includes(type));
    const rest = capabilityTypes.filter((type) => !BASE_ACTION_TYPES.includes(type)).sort();
    return [...base, ...rest];
  }
  const nsfwSexual = isNsfwSexualEnabled(gateway);
  const nsfwLactation = isNsfwLactationEnabled(gateway);
  return [
    ...BASE_ACTION_TYPES,
    ...((nsfwSexual ? NSFW_SEXUAL_ACTION_TYPES : [])),
    ...((nsfwLactation ? NSFW_LACTATION_ACTION_TYPES : [])),
  ];
}

// 提示语里「可翻译 / 时长 / 强度适用哪些动作」跟枚举同源：capabilities 在场时
// 以装载为准（裸仓不提 sex，非泌乳身体不提 express_milk），拿不到时回退开关口径。
function getHintFlags(gateway) {
  const capabilityTypes = getCapabilitiesTypes(gateway);
  if (capabilityTypes !== null) {
    return {
      sexual: NSFW_SEXUAL_ACTION_TYPES.some((type) => capabilityTypes.includes(type)),
      lactation: NSFW_LACTATION_ACTION_TYPES.some((type) => capabilityTypes.includes(type)),
    };
  }
  return {
    sexual: isNsfwSexualEnabled(gateway),
    lactation: isNsfwLactationEnabled(gateway),
  };
}

function validateAction(args, extraActionTypes = [], { nsfwSexual = false, nsfwLactation = false } = {}) {
  if (args?.type === 'set_environment' && containsRawIpFieldOrValue(args)) {
    return 'set_environment must not include raw IP fields or IP addresses';
  }
  const bedAcInvalid = validateBedAcEnvironmentAction(args);
  if (bedAcInvalid !== null) return bedAcInvalid;
  const showerInvalid = validateShowerWardrobeAction(args);
  if (showerInvalid !== null) return showerInvalid;
  return validateStructuredAction(args, extraActionTypes, { nsfwSexual, nsfwLactation });
}

export function readRetiredPartIds(target) {
  if (typeof target?.getRetiredParts !== 'function') return null;
  const retired = target.getRetiredParts();
  return isPlainRecord(retired) ? new Set(Object.keys(retired)) : null;
}

function collectCustomSensations(parts, nsfwEnabled, retiredPartIds = null) {
  const entries = new Map();
  const interoception = readPart(parts, 'interoception');
  const rawInteroSensations = interoception?.sensations;

  if (isPlainRecord(parts)) {
    for (const partId of Object.keys(parts).sort()) {
      if (partId === 'interoception' || DISALLOWED_PART_KEYS.has(partId) || retiredPartIds?.has(partId)) continue;
      const partObj = readPart(parts, partId);
      if (!partObj || !isPlainRecord(partObj.sensations)) continue;
      for (const key of Object.keys(partObj.sensations).sort()) {
        if (!key || DISALLOWED_PART_KEYS.has(key)) continue;
        const entry = readExtensibleSensation(partObj.sensations[key], nsfwEnabled);
        if (!entry) continue;
        entries.set(`${partId}.${key}`, {
          partId,
          key,
          intensityMm: clamp(entry.intensityMm, 0, 100),
          urgent: entry.urgent,
          contextText: entry.contextText,
          wakeText: entry.wakeText,
        });
      }
    }
  }

  if (isPlainRecord(rawInteroSensations)) {
    for (const fullKey of Object.keys(rawInteroSensations).sort()) {
      if (!fullKey || DISALLOWED_PART_KEYS.has(fullKey)) continue;
      const entry = readExtensibleSensation(rawInteroSensations[fullKey], nsfwEnabled);
      if (!entry) continue;
      const dotIndex = fullKey.indexOf('.');
      const partId = dotIndex > 0 ? fullKey.slice(0, dotIndex) : fullKey;
      const key = dotIndex > 0 ? fullKey.slice(dotIndex + 1) : fullKey;
      if (retiredPartIds?.has(partId)) continue;
      if (!entries.has(fullKey)) {
        entries.set(fullKey, {
          partId,
          key,
          intensityMm: clamp(entry.intensityMm, 0, 100),
          urgent: entry.urgent,
          contextText: entry.contextText,
          wakeText: entry.wakeText,
        });
      }
    }
  }

  return [...entries.values()];
}

function evaluateAllAreas(snapshot, { nsfwSexualEnabled, nsfwLactationEnabled, retiredPartIds = null }) {
  const parts = isPlainRecord(snapshot?.parts) ? snapshot.parts : {};
  const intero = readPart(parts, 'interoception');
  const sleepPart = readPart(parts, 'sleep');
  const activityPart = readPart(parts, 'physicalActivity');

  const sleeping = sleepPart?.sleeping === true;
  const sleepPressureMm = readMm(sleepPart, 'sleepPressureMm');
  const sleepStage = typeof sleepPart?.sleepStage === 'string' ? sleepPart.sleepStage : undefined;
  const sleepInertiaMm = readMm(sleepPart, 'sleepInertiaMm') ?? 0;
  const wakeEvent = typeof sleepPart?.wakeEvent === 'string' ? sleepPart.wakeEvent : 'none';
  const autonomicPart = readPart(parts, 'autonomic');
  const sympatheticMm = readMm(autonomicPart, 'sympatheticMm') ?? 0;
  const startleActive = autonomicPart?.startleActive === true;
  const remainingExerciseMin = Math.max(0, readNum(activityPart, 'remainingExerciseMin') ?? 0);
  const exerciseIntensity = clamp(readNum(activityPart, 'intensity') ?? 0, 0, 1);
  const exercising = remainingExerciseMin > 0 && exerciseIntensity > 0;

  const hungerMm = readMm(intero, 'hunger');
  const fullnessMm = readMm(intero, 'fullness');
  const thirstPart = readPart(parts, 'hypothalamusThirst');
  const subjectiveThirstMm = readMm(intero, 'thirst');
  const oralRelief = readNum(intero, 'oralThirstReliefFraction');
  const projectedAt = readNum(intero, 'thirstProjectionAtSimulatedSeconds');
  const hasCurrentThirstProjection = projectedAt !== undefined && projectedAt === snapshot?.simulatedSeconds
    && oralRelief !== undefined && oralRelief >= 0 && oralRelief <= 1;
  const thirstMm = (hasCurrentThirstProjection ? subjectiveThirstMm : undefined)
    ?? readMm(thirstPart, 'thirst') ?? subjectiveThirstMm;
  const salivaryPart = readPart(parts, 'salivaryGlands');
  const mouthMoistureMm = readMm(salivaryPart, 'mouthMoistureMm');
  const mealStimulusMin = readNum(salivaryPart, 'mealStimulusMin') ?? 0;
  const salivaRateMlMin = readNum(salivaryPart, 'salivaRateMlPerMin') ?? 0;
  const dryMouthMm = readMm(intero, 'dryMouthMm')
    ?? (mouthMoistureMm !== undefined ? clamp(100 - mouthMoistureMm, 0, 100) : undefined);

  const bladderPart = readPart(parts, 'bladder');
  const involuntaryVoid = (readNum(bladderPart, 'involuntaryVoidedMl') ?? 0) > 0;
  const voluntaryVoidMl = readNum(bladderPart, 'voluntaryVoidedMl') ?? 0;
  const bladderVol = readNum(bladderPart, 'volumeMl');
  const urinaryMm = readMm(intero, 'urinaryUrgency')
    ?? (bladderVol !== undefined ? clamp((100 * Math.max(0, bladderVol)) / 410, 0, 100) : undefined);

  const colonPart = readPart(parts, 'colon');
  const defecatedG = readNum(colonPart, 'defecatedG') ?? 0;
  const stoolG = readNum(colonPart, 'stoolG');
  const bowelMm = readMm(intero, 'bowelUrgencyMm')
    ?? readMm(colonPart, 'bowelUrgencyMm')
    ?? (stoolG !== undefined ? clamp((100 * Math.max(0, stoolG)) / 200, 0, 100) : undefined);
  const bloatingMm = readMm(colonPart, 'bloatingMm') ?? 0;
  const borborygmiMm = readMm(colonPart, 'borborygmiMm') ?? 0;

  const lungVentPart = readPart(parts, 'lungsVentilation');
  const respRatePerMin = readNum(lungVentPart, 'respiratoryRatePerMin');
  const ventilationMlMin = readNum(lungVentPart, 'ventilationMlMin');
  const oxygenDeficit = readNum(readPart(parts, 'bloodOxygen'), 'oxygenDeficit');
  const dyspneaMm = readMm(intero, 'dyspneaMm')
    ?? (oxygenDeficit !== undefined ? clamp(100 * oxygenDeficit, 0, 100) : undefined);

  const hr = readNum(readPart(parts, 'heart'), 'heartRatePerMin');
  const sbp = readNum(readPart(parts, 'blood'), 'systolicMmHg');
  const moderateOrHigherExercise = exercising && exerciseIntensity >= 0.2;
  const palpitationMm = readMm(intero, 'palpitationMm')
    ?? (hr !== undefined || sbp !== undefined || sympatheticMm > 25
      ? Math.max(
        !moderateOrHigherExercise && hr !== undefined ? clamp((hr - 115) * 1.5, 0, 100) : 0,
        sbp !== undefined ? clamp((95 - sbp) * 5, 0, 100) : 0,
        !moderateOrHigherExercise ? clamp((sympatheticMm - 25) * 1.2, 0, 100) : 0,
      )
      : undefined);
  const severeHypotension = sbp !== undefined && sbp < 78;

  const thermoPart = readPart(parts, 'thermoregulation');
  const coreTempC = readNum(thermoPart, 'coreTemperatureC');
  const thermoSetpointC = readNum(thermoPart, 'setpointC') ?? 37;
  const heatMm = readMm(intero, 'heatMm')
    ?? (coreTempC !== undefined ? clamp(50 * (coreTempC - thermoSetpointC), 0, 100) : undefined);
  const coldMm = readMm(intero, 'coldMm')
    ?? (coreTempC !== undefined ? clamp(50 * (thermoSetpointC - coreTempC), 0, 100) : undefined);
  const sweatVolumeMl = readNum(readPart(parts, 'skin'), 'sweatVolumeMl');
  const sweatDampMm = readMm(intero, 'sweatDampMm')
    ?? (sweatVolumeMl !== undefined ? clamp(15 * Math.max(0, sweatVolumeMl), 0, 100) : undefined);

  const melatonin = readNum(readPart(parts, 'pineal'), 'melatoninRelative');
  const sleepinessMm = readMm(intero, 'sleepinessMm')
    ?? (melatonin !== undefined || sleepPressureMm !== undefined
      ? (() => {
        const melatoninMm = melatonin !== undefined ? clamp((100 * (melatonin - 0.2)) / 1.6, 0, 100) : 0;
        const base = melatonin !== undefined && sleepPressureMm !== undefined
          ? clamp(0.4 * melatoninMm + 0.8 * sleepPressureMm, 0, 100)
          : (melatonin !== undefined ? melatoninMm : clamp(sleepPressureMm ?? 0, 0, 100));
        const antagonism = sleeping ? 0 : (0.55 * sympatheticMm + (exercising ? 25 * exerciseIntensity : 0));
        const effInertia = sleeping ? 0 : sleepInertiaMm * clamp(1 - sympatheticMm / 100, 0, 1) * (exercising ? 0.4 : 1);
        return clamp(base - antagonism + 0.6 * effInertia, 0, 100);
      })()
      : undefined);

  const muscleFatigueMm = readMm(intero, 'muscleFatigueMm')
    ?? (() => {
      const regions = ['muscleHead', 'muscleTrunk', 'muscleLimbs']
        .map((id) => readPart(parts, id))
        .filter(Boolean);
      if (regions.length === 0) return undefined;
      const totalGlycogen = regions.reduce(
        (sum, region) => sum + Math.max(0, readNum(region, 'glycogenG') ?? 0),
        0,
      );
      const depletion = clamp(1 - totalGlycogen / 300, 0, 1);
      return clamp(depletion * 120 + (exercising ? exerciseIntensity * 45 : 0), 0, 100);
    })();

  const glucoseMgDl = readNum(readPart(parts, 'glucose'), 'concentrationMgDl');
  const hypoglycemiaMm = readMm(intero, 'hypoglycemiaMm')
    ?? (glucoseMgDl !== undefined ? clamp((75 - glucoseMgDl) * 4, 0, 100) : undefined);
  const hypocalcemiaMm = readMm(intero, 'hypocalcemiaMm');
  const hypercalcemiaMm = readMm(intero, 'hypercalcemiaMm');

  const adrenalPart = readPart(parts, 'adrenal');
  const rawCortisolNmolL = readNum(adrenalPart, 'cortisolNmolL');
  const cortisol = rawCortisolNmolL !== undefined ? rawCortisolNmolL / 180 : undefined;
  const stressMm = readMm(intero, 'stressMm')
    ?? (cortisol !== undefined ? clamp((100 * (cortisol - 1)) / 2, 0, 100) : undefined);
  const rewardPart = readPart(parts, 'reward');
  const wantingMm = readMm(rewardPart, 'wantingMm');
  const rewardSatietyMm = readMm(rewardPart, 'satietyMm');
  const hedonicCalmMm = readMm(intero, 'hedonicCalmMm');

  const uterusPart = readPart(parts, 'uterus');
  const ovariesPart = readPart(parts, 'ovaries');
  const uterineCrampMm = readMm(uterusPart, 'crampMm') ?? readMm(intero, 'uterineCrampMm');

  const feelings = [];
  const push = (area, level, feeling) => {
    feelings.push({ area, level, feeling: sanitizeNoDigits(feeling) });
  };

  if (sleeping) {
    const sleepFeeling = sleepStage === 'deep'
      ? '正在沉沉熟睡中，意识沉得深，呼吸慢而沉。'
      : sleepStage === 'rem'
        ? '正浮在浅睡与梦境之间，睡意正慢慢变浅。'
        : (sleepPressureMm ?? 0) >= 65
          ? '正沉在深睡里，倦意一点点散开。'
          : (sleepPressureMm ?? 0) >= 30
            ? '正安稳睡着，呼吸平缓，睡意在慢慢退去。'
            : '正睡得轻浅，精神已养得差不多，快要自然转醒。';
    push('sleep', 'steady', sleepFeeling);
  } else {
    const sleepBand = bandOf(sleepinessMm);
    const wakeNoticeHandled = wakeEvent !== 'none' && wakeEvent !== 'startle';
    if (wakeEvent === 'important') {
      push('sleep', 'marked', '刚被一阵明显的身体不适从睡梦里弄醒，浑身还带着醒后的沉重。');
    } else if (wakeEvent === 'speech') {
      push('sleep', 'mild', '刚因为开口说话醒了过来，意识还有点发懵。');
    } else if (wakeEvent === 'action') {
      push('sleep', 'mild', '刚因为起身活动醒了过来，正从迷糊里慢慢回神。');
    } else if (wakeEvent === 'natural') {
      push('sleep', 'steady', '刚自然睡醒，神清气爽，精神养得挺足。');
    }
    if (sleepBand === 3) push('sleep', 'strong', '困意极重，上下眼皮直打架，几乎撑不住。');
    else if (sleepBand === 2) push('sleep', 'marked', '眼皮发沉，阵阵困意涌了上来。');
    else if (sleepInertiaMm >= 40 && wakeEvent !== 'important') {
      push('sleep', 'marked', '刚醒过来脑子还有些发懵发沉，一时缓不过神。');
    } else if (sleepBand === 1) push('sleep', 'mild', '眼皮微沉，略微有点犯困。');
    else if (sleepInertiaMm >= 12 && !wakeNoticeHandled) {
      push('sleep', 'mild', '刚醒来还有些轻微犯迷糊，正慢慢清醒过来。');
    }
  }

  const startleStressShown = !sleeping && (wakeEvent === 'startle' || (startleActive && sympatheticMm >= 35));
  if (startleStressShown) {
    push('stress', sympatheticMm >= 70 ? 'strong' : 'marked', '刚才猛地惊醒，心口砰砰直跳，全身瞬间绷紧警觉。');
  }

  if (exercising) {
    const activityFeeling = exerciseIntensity >= 0.75
      ? '浑身正使足劲活动着，身上发热、呼吸和心跳都明显加快。'
      : exerciseIntensity >= 0.4
        ? '四肢正稳步发力活动着，身上微微发热。'
        : exerciseIntensity >= 0.15
          ? '手脚正在轻缓活动，四肢微微发力。'
          : '正轻轻动着身子，四肢轻松，没什么体力负担。';
    push('activity', 'steady', activityFeeling);
  }

  const hungerBand = bandOf(hungerMm);
  if (hungerBand === 3) push('hunger', 'strong', '胃里空得发慌，饿得难受。');
  else if (hungerBand === 2) push('hunger', 'marked', '胃里有些发空，泛起明显的饿意。');
  else if (hungerBand === 1) push('hunger', 'mild', '胃里微微空荡，隐约有点想吃东西。');

  const fullnessBand = bandOf(fullnessMm);
  if (fullnessBand === 3) push('hunger', 'strong', '胃里塞得发胀，撑得难受。');
  else if (fullnessBand === 2) push('hunger', 'marked', '胃里沉甸甸的，饱胀感上来了。');
  else if (fullnessBand === 1) push('hunger', 'mild', '胃里踏实安稳，带着一点微饱的充实感。');

  const thirstBand = bandOf(thirstMm, 40, 65, 15);
  if (thirstBand === 3) push('thirst', 'strong', '嘴里和喉咙干得发紧，口渴得厉害。');
  else if (thirstBand === 2) push('thirst', 'marked', '喉咙微微发干，有些口渴。');
  else if (thirstBand === 1) push('thirst', 'mild', '喉咙隐约有一点微渴。');

  const dryMouthBand = bandOf(dryMouthMm);
  if (dryMouthBand === 3) push('thirst', 'strong', '嘴里干涩发紧，咽口水都不顺畅。');
  else if (dryMouthBand === 2) push('thirst', 'marked', '嘴里和舌头有些发干。');
  else if (dryMouthBand === 1) push('thirst', 'mild', '嘴里略微有点发干。');
  else if (!sleeping && mealStimulusMin > 0 && salivaRateMlMin >= 0.9) {
    push('thirst', 'steady', '嘴里涌出温润的口水，舌尖湿润生津。');
  }

  if (involuntaryVoid) {
    push('urinary', 'urgent', '刚才下身一阵失控的热流，意外漏尿了，腿间一片温热潮湿。');
  } else if (voluntaryVoidMl > 0) {
    push('urinary', 'steady', '刚排完尿，小腹一下子松快了下来。');
  } else {
    const urinaryBand = bandOf(urinaryMm);
    if (urinaryBand === 3) push('urinary', 'strong', '小腹胀满发紧，尿意迫切得快憋不住了。');
    else if (urinaryBand === 2) push('urinary', 'marked', '小腹微胀，尿意慢慢上来了。');
    else if (urinaryBand === 1) push('urinary', 'mild', '小腹隐约有一丝尿意。');
  }

  if (defecatedG > 0) {
    const loose = readNum(colonPart, 'defecatedWaterMl') > 0 && readMm(colonPart, 'stoolWaterinessMm') >= 50;
    push('bowel', 'steady', loose ? '刚排了稀便。' : '刚排完便，下腹的坠胀松快了许多。');
  } else {
    const cramps = bandOf(readMm(colonPart, 'discomfortMm'), 50, 80, 25);
    if (cramps && readMm(colonPart, 'coldStimulusMm') >= 25) {
      push('bowel', bandToLevel(cramps), cramps > 1 ? '肚子一阵阵抽紧，隐隐绞痛。' : '肚子有些抽紧。');
    }
    const bowelBand = bandOf(bowelMm);
    if (bowelBand === 3) push('bowel', 'strong', '下腹坠胀发紧，便意迫切得快忍不住了。');
    else if (bowelBand === 2) push('bowel', 'marked', '肚子有些发沉发胀，便意上来了。');
    else if (bowelBand === 1) push('bowel', 'mild', '下腹隐约有些微沉，略有一点便意。');
  }

  const gasBand = bandOf(Math.max(bloatingMm, borborygmiMm), 60, 82, 25);
  if (gasBand === 3) push('bowel', 'strong', '腹部胀得发紧难受，肠鸣频繁翻涌。');
  else if (gasBand === 2) push('bowel', 'marked', '腹部明显胀气，肠鸣一阵一阵的，有些闷胀不适。');
  else if (gasBand === 1) push('bowel', 'mild', '肚子微微发胀，肠子里隐约有些咕噜响。');

  if ((dyspneaMm ?? 0) >= 90) {
    push('respiration', 'urgent', '几乎喘不上气，胸口像被死死压住一样窒息发闷。');
  } else {
    const dyspneaBand = bandOf(dyspneaMm);
    if (dyspneaBand === 3) push('respiration', 'strong', '喘不上气，胸口闷得发紧。');
    else if (dyspneaBand === 2) push('respiration', 'marked', '呼吸有些发急，胸口微微发闷。');
    else if (dyspneaBand === 1) push('respiration', 'mild', '呼吸比平时略深略快，有一丝轻微气短。');
    else if (!sleeping && ((respRatePerMin !== undefined && respRatePerMin >= 24) || (ventilationMlMin !== undefined && ventilationMlMin >= 22000))) {
      if ((respRatePerMin ?? 0) >= 36 || (ventilationMlMin ?? 0) >= 45000) {
        push('respiration', 'strong', '呼吸又深又急，胸口大幅起伏着大口喘气。');
      } else if ((respRatePerMin ?? 0) >= 28 || (ventilationMlMin ?? 0) >= 28000) {
        push('respiration', 'marked', '呼吸明显加深加快，正大口喘着气。');
      } else {
        push('respiration', 'mild', '呼吸比平时更深更沉，气息加快了些。');
      }
    }
  }

  if (severeHypotension || (palpitationMm ?? 0) >= 90) {
    push('circulation', 'urgent', '心跳猛烈发慌，一阵阵头晕眼前发黑，几乎站不稳。');
  } else {
    const palpBand = bandOf(palpitationMm);
    if (palpBand === 3) push('circulation', 'strong', '心跳猛烈发慌，阵阵头晕乏力，脚下发飘站不稳。');
    else if (palpBand === 2) push('circulation', 'marked', '心跳有些发快发乱，头略微发沉。');
    else if (palpBand === 1) push('circulation', 'mild', '隐约觉出心跳比平时更重、更快了些。');
    else if (!moderateOrHigherExercise && !sleeping && hr !== undefined && hr >= 100) {
      push('circulation', 'mild', '明明没怎么动，心跳却偏快，胸口一下下跳得很清晰。');
    }
  }

  const heatBand = bandOf(heatMm);
  if (heatBand === 3) push('temperature', 'urgent', '浑身滚烫发昏，热得难受。');
  else if (heatBand === 2) push('temperature', 'marked', '身上有些燥热发烫。');
  else if (heatBand === 1) push('temperature', 'mild', '皮肤微微有些温热。');

  const coldBand = bandOf(coldMm);
  if (coldBand === 3) push('temperature', 'urgent', '浑身冰冷打颤，手脚发僵。');
  else if (coldBand === 2) push('temperature', 'marked', '身上泛起凉意，起了层鸡皮疙瘩。');
  else if (coldBand === 1) push('temperature', 'mild', '皮肤隐约有一点凉意。');

  const skinPart = readPart(parts, 'skin');
  const activelySweating = (readNum(skinPart, 'sweatVolumeMl') ?? 0) >= 0.5
    || (readNum(skinPart, 'sweatRequestMl') ?? 0) >= 0.5;
  const sweatBand = bandOf(sweatDampMm);
  if (sweatBand === 3) {
    push(
      'temperature',
      'strong',
      activelySweating
        ? '浑身被汗浸得湿透黏腻，汗水流个不停。'
        : '身上还是汗津津、湿漉漉的，潮意还没散透。',
    );
  } else if (sweatBand === 2) {
    push(
      'temperature',
      'marked',
      activelySweating
        ? '后背和脖颈渗出不少汗，皮肤潮湿黏腻。'
        : '皮肤上还带着刚才出汗留下的潮意，正慢慢散去。',
    );
  } else if (sweatBand === 1) {
    push(
      'temperature',
      'mild',
      activelySweating
        ? '皮肤微微泛潮，渗出些许薄汗。'
        : '皮肤还残留着一点微凉的湿意。',
    );
  }

  // Minimal qualitative clothing & skin-surface water hints: emitted ONLY when explicit moisture exists,
  // naming affected region(s) and water source (sweat vs rinse water) without digits.
  const clothingPart = readPart(parts, 'clothing');
  if (clothingPart) {
    const formatZones = (zoneTotals) => {
      const top = zoneTotals
        .filter((item) => item.total >= 1)
        .sort((a, b) => b.total - a.total)
        .slice(0, 2)
        .map((item) => REGION_LABELS[item.zone] ?? '上身');
      return top.length > 0 ? top.join('和') : '上身';
    };

    const wardrobeObj = isPlainRecord(clothingPart.wardrobe) ? clothingPart.wardrobe : null;
    // 旧式定量回放保留水源分档。新实例由 wearingFeel 按实际接触层生成体感。
    const legacyWater = clothingPart.moistureConfig && !clothingPart.moistureConfig.exposure;
    if (wardrobeObj && (legacyWater || !Object.hasOwn(clothingPart, 'moistureConfig'))) {
      let wornSweatG = 0;
      let wornRinseG = 0;
      let wornOtherG = 0;
      const byZone = new Map();
      const stacks = wornByZone(wardrobeObj);
      for (const item of Object.values(wardrobeObj)) {
        if (!isPlainRecord(item) || item.location !== 'worn' || !isPlainRecord(item.zoneWaterG)) continue;
        for (const [zone, zw] of Object.entries(item.zoneWaterG)) {
          const inside = stacks[zone]?.[0];
          if (!isPlainRecord(zw) || (inside && inside.instanceId !== item.instanceId)) continue;
          const s = readNum(zw, 'sweatG') ?? 0;
          const r = readNum(zw, 'rinseG') ?? 0;
          const o = readNum(zw, 'otherG') ?? 0;
          wornSweatG += s;
          wornRinseG += r;
          wornOtherG += o;
          byZone.set(zone, (byZone.get(zone) ?? 0) + s + r + o);
        }
      }
      const wornTotalG = wornSweatG + wornRinseG + wornOtherG;
      if (wornTotalG >= 2) {
        const areaText = formatZones(Array.from(byZone.entries(), ([zone, total]) => ({ zone, total })));
        const level = wornTotalG >= 75 ? 'strong' : wornTotalG >= 25 ? 'marked' : 'mild';
        if (wornSweatG <= 0.1 && wornRinseG <= 0.1 && wornOtherG > 0) {
          push('clothing', level, `${areaText}的衣物被外部水气打湿，贴着发凉，并非出汗。`);
        } else if (wornRinseG > 0 && wornSweatG <= 0.1) {
          push('clothing', level, `${areaText}贴身衣物带着清洗后的清水湿意，并非出汗。`);
        } else if (wornSweatG > 0 && wornRinseG > 0.1) {
          push('clothing', level, `${areaText}的衣物潮湿发凉，混有汗湿与冲洗残留的水气。`);
        } else if (wornSweatG > 0 && wornOtherG > 0.1) {
          push('clothing', level, `${areaText}的衣物潮湿发凉，混有汗湿与外部水气。`);
        } else if (level === 'strong') {
          push('clothing', 'strong', `${areaText}的衣物被汗水浸透贴在身上，沉甸甸地发凉。`);
        } else if (level === 'marked') {
          push('clothing', 'marked', `${areaText}的衣物被汗水明显浸湿，贴着皮肤发潮。`);
        } else {
          push('clothing', 'mild', `${areaText}的衣物微微带了点汗湿。`);
        }
      }
    }

    const showerState = cloneShowerState(clothingPart.shower);
    const skinZones = isPlainRecord(clothingPart.skinSurface?.zones) ? clothingPart.skinSurface.zones : null;
    let skinSweatG = 0;
    let skinRinseG = 0;
    const skinSweatByZone = [];
    const skinRinseByZone = [];
    if (skinZones) {
      for (const [zone, zw] of Object.entries(skinZones)) {
        if (!isPlainRecord(zw)) continue;
        const s = readNum(zw, 'sweatG') ?? 0;
        const r = readNum(zw, 'rinseG') ?? 0;
        skinSweatG += s;
        skinRinseG += r;
        if (s > 0) skinSweatByZone.push({ zone, total: s });
        if (r > 0) skinRinseByZone.push({ zone, total: r });
      }
    }
    if (showerState.active) {
      push('temperature', 'mild', '水流持续淋在身上，皮肤湿润着。');
    } else {
      const hasSkinRinseWet = skinRinseG >= 1 || showerState.skinWet;
      if (hasSkinRinseWet && skinSweatG >= 1) {
        const combined = [...skinRinseByZone, ...skinSweatByZone];
        const areaText = combined.length > 0
          ? formatZones(combined)
          : formatShowerWetZonesLabel(showerState.wetZones, REGION_LABELS);
        push(
          'temperature',
          Math.max(skinRinseG, skinSweatG) >= 15 ? 'marked' : 'mild',
          `${areaText}皮肤表面还湿着，混有冲洗后的清水与未擦干的汗湿。`,
        );
      } else if (hasSkinRinseWet) {
        const areaText = skinRinseG >= 1
          ? formatZones(skinRinseByZone)
          : formatShowerWetZonesLabel(showerState.wetZones, REGION_LABELS);
        push(
          'temperature',
          skinRinseG >= 15 ? 'marked' : 'mild',
          skinRinseG >= 1
            ? `${areaText}皮肤表面留着冲洗后的清水湿意。`
            : `${areaText}皮肤还湿着，留着冲洗后的清水湿意。`,
        );
      } else if (skinSweatG >= 1 && sweatBand === 0) {
        const areaText = formatZones(skinSweatByZone);
        push('temperature', skinSweatG >= 15 ? 'marked' : 'mild', `${areaText}皮肤表面仍残留着未擦干的汗湿。`);
      }
    }
  }

  const fatigueBand = bandOf(muscleFatigueMm);
  if (fatigueBand === 3) push('fatigue', 'strong', '肌肉酸痛发软，四肢沉得使不上力。');
  else if (fatigueBand === 2) push('fatigue', 'marked', '四肢和腰背有些发酸发沉，泛起疲累感。');
  else if (fatigueBand === 1) push('fatigue', 'mild', '肌肉略微有一点酸沉。');

  const hypoBand = bandOf(hypoglycemiaMm);
  if (hypoBand === 3) {
    push('metabolism', 'urgent', '脑子发昏、手脚发软发抖，浑身冒虚汗，发虚得厉害。');
  } else if (hypoBand === 2) {
    push('metabolism', 'marked', '心里发慌发虚，头微微发晕，馋着想吃点垫肚子的东西。');
  } else if (hypoBand === 1) {
    push('metabolism', 'mild', '身上隐约有些发虚，精力略微跟不上。');
  }

  if ((hypocalcemiaMm ?? 0) >= 85) push('metabolism', 'urgent', '四肢和嘴边麻木刺痛，肌肉一阵阵抽紧。');
  else if ((hypocalcemiaMm ?? 0) >= 65) push('metabolism', 'marked', '指尖和嘴边隐隐有些发麻发紧。');
  if ((hypercalcemiaMm ?? 0) >= 85) push('metabolism', 'urgent', '浑身沉重无力，脑子昏沉发懵、恶心烦躁。');
  else if ((hypercalcemiaMm ?? 0) >= 65) push('metabolism', 'marked', '浑身有些倦怠发沉，口干无力。');

  if (!startleStressShown) {
    const stressBand = bandOf(stressMm);
    if (stressBand === 3) push('stress', 'strong', '心头焦躁紧绷得很，难以平静下来。');
    else if (stressBand === 2) push('stress', 'marked', '心头紧绷发闷，带着明显的压迫感。');
    else if (stressBand === 1) push('stress', 'mild', '心头略微有些发紧，不算完全放松。');
    else if (!sleeping && (hedonicCalmMm ?? 0) >= 50) {
      push(
        'stress',
        'steady',
        hedonicCalmMm >= 75
          ? '浑身格外舒畅愉悦，紧绷感散得很快。'
          : '神清气爽，心绪柔和放松。',
      );
    } else if (!sleeping && (rewardSatietyMm ?? 0) >= 65) {
      push('stress', 'steady', '心里泛起一阵饱足惬意，先前的馋念平息了下来。');
    }
  }
  const foodCravingActive = readPart(parts, 'reward')?.foodCraving?.active === true;
  if (!sleeping && (wantingMm ?? 0) >= 70) {
    if ((hungerMm ?? 0) >= 60) {
      if (!foodCravingActive) {
        push('hunger', 'marked', '心里正涌起一阵馋意，很想吃点可口的东西。');
      }
    } else if (!nsfwSexualEnabled) {
      push('stress', 'marked', '心头升起一阵强烈的期待与悸动，隐隐按捺不住。');
    }
  }

  const crampBand = bandOf(uterineCrampMm);
  if (crampBand === 3) push('reproductive', 'strong', '小腹一阵阵绞痛得厉害，痛得快直不起腰。');
  else if (crampBand === 2) push('reproductive', 'marked', '下腹隐隐发坠发紧。');
  else if (crampBand === 1) push('reproductive', 'mild', '下腹略微有些沉胀发紧。');

  const bleedingMl = readNum(uterusPart, 'bleedingMl') ?? 0;
  if (bleedingMl > 0) {
    push('reproductive', 'mild', '正值经期，下身隐约有温热经血涌出的湿意。');
  }
  const ovaryPhase = typeof ovariesPart?.phase === 'string' ? ovariesPart.phase : undefined;
  if (ovaryPhase === 'ovulatory') {
    push('reproductive', 'steady', '小腹一侧隐约传来一点轻微的牵扯酸胀感。');
  }

  if (nsfwSexualEnabled) {
    const uterineContractionMm = readMm(uterusPart, 'contractionMm') ?? 0;
    if (uterineContractionMm >= 50) {
      push('reproductive', 'marked', '小腹深处伴随一阵阵有节奏的收紧抽动。');
    } else if (uterineContractionMm >= 22) {
      push('reproductive', 'mild', '下腹隐约传来轻微的收紧发颤。');
    }
    const pelvicCongestionMm = readMm(uterusPart, 'pelvicCongestionMm') ?? 0;
    if (pelvicCongestionMm >= 55) {
      push('reproductive', 'mild', '小腹深处和腿根一阵温热充盈、微微发胀。');
    }
  }

  if (nsfwSexualEnabled || nsfwLactationEnabled) {
    const sexualPart = readPart(parts, 'sexualResponse');
    const mammaryPart = readPart(parts, 'mammaryGlands');

    if (nsfwSexualEnabled) {
      const phase = typeof sexualPart?.phase === 'string' ? sexualPart.phase : undefined;
      const arousalMm = readMm(sexualPart, 'arousalMm') ?? readMm(intero, 'sexualArousalMm');
      const afterglowMm = readMm(sexualPart, 'afterglowMm') ?? 0;
      const epididymisPart = readPart(parts, 'epididymis');
      const ejaculatedMl = readNum(epididymisPart, 'ejaculatedMl') ?? 0;
      const testosterone = readNum(readPart(parts, 'testes'), 'testosteroneRelative');
      const libidoMm = readMm(intero, 'libidoMm')
        ?? (testosterone !== undefined ? clamp(100 * (testosterone - 0.5), 0, 100) : undefined);

      const lastOrgasmMin = readNum(sexualPart, 'lastOrgasmAtSimMin');
      const lastAttemptMin = readNum(sexualPart, 'lastAttemptedOrgasmAtSimMin');
      const blockReason = typeof sexualPart?.lastOrgasmBlockReason === 'string'
        ? sexualPart.lastOrgasmBlockReason
        : 'none';
      const currentSimSeconds = readNum(snapshot, 'simulatedSeconds');
      const recentBlockedOrgasm = lastAttemptMin !== undefined
        && currentSimSeconds !== undefined
        && (currentSimSeconds / 60) - lastAttemptMin <= 3
        && (lastOrgasmMin === undefined || lastAttemptMin > lastOrgasmMin)
        && (blockReason === 'below_threshold' || blockReason === 'refractory');

      if (ejaculatedMl > 0) {
        push('sexual', 'strong', '刚经历过一阵强烈的射精释放，下身阵阵抽动后渐渐松弛下来。');
      }
      if (phase === 'orgasm') {
        push('sexual', 'strong', '一阵强烈的快感波浪席卷全身，感官发烫发颤，呼吸彻底乱了节奏。');
      } else if (phase === 'refractory') {
        push('sexual', 'mild', '高潮过后的余韵还没散，周身慵懒发软、微微发热，感官暂时钝缓了下来。');
      } else if (phase === 'resolution') {
        if (afterglowMm >= 35) {
          push('sexual', 'mild', '兴奋退潮后温热余韵尚存，呼吸渐缓、周身松软舒适。');
        } else if ((arousalMm ?? 0) >= 65) {
          push('sexual', 'mild', '方才的燥热余波还没完全平息，感官仍有些敏锐发烫。');
        } else if ((arousalMm ?? 0) >= 25) {
          push('sexual', 'mild', '刚才积起的温热与敏感正慢慢回落散去。');
        }
      } else if (phase === 'plateau' || (arousalMm ?? 0) >= 85) {
        if ((arousalMm ?? 0) >= 75) {
          push('sexual', 'strong', '体内翻涌着炽热饱满的冲动，敏感得仿佛临近顶点，一触即发。');
        } else {
          push('sexual', 'marked', '燥热与紧绷已经积蓄到饱满紧实，敏锐处阵阵发麻发紧。');
        }
      } else if (phase === 'excitement' || (arousalMm ?? 0) >= 65) {
        if ((arousalMm ?? 0) >= 45) {
          push('sexual', 'marked', '阵阵燥热与悸动在蔓延，感官变得相当敏锐。');
        } else if ((arousalMm ?? 0) >= 25) {
          push('sexual', 'mild', '体内的温热与躁动正一点点往上涌，触感越来越敏感。');
        } else {
          push('sexual', 'mild', '身上刚刚泛起一点轻热与酥麻悸动，敏感才刚开始化开。');
        }
      } else if ((arousalMm ?? 0) >= 40) {
        push('sexual', 'mild', '隐约泛起一点温热悸动。');
      } else if ((libidoMm ?? 0) >= 85) {
        push('sexual', 'strong', '心底和身子里涌起很强的欲念，动不动就泛起冲动。');
      } else if ((libidoMm ?? 0) >= 65) {
        push('sexual', 'marked', '隐约有些欲念在心底浮动。');
      } else if ((libidoMm ?? 0) >= 45) {
        push('sexual', 'mild', '心底隐约浮现一丝温热渴望。');
      }

      if (recentBlockedOrgasm) {
        push(
          'sexual',
          'mild',
          blockReason === 'refractory'
            ? '刚才试着再往顶点推，但高潮后的余缓倦意还没退去，一时蓄不起劲。'
            : '刚才试着往顶点推，但体内的燥热与敏锐还不够深，没能跨过去。',
        );
      }
    }

    if (nsfwLactationEnabled) {
      const mammaryFullnessMm = readMm(mammaryPart, 'fullnessMm') ?? readMm(intero, 'mammaryFullnessMm');
      const ejectedMilkMl = readNum(mammaryPart, 'ejectedMilkMl') ?? 0;
      const pendingEjectionCount = Array.isArray(mammaryPart?.pendingEjections)
        ? mammaryPart.pendingEjections.length
        : 0;
      const mammaryLactating = mammaryPart?.lactating === true;
      const galactorrhea = mammaryPart?.galactorrhea === true;

      const mammaryBand = bandOf(mammaryFullnessMm);
      if (ejectedMilkMl > 0) {
        push('mammary', 'mild', '温热乳汁正顺畅涌出，胸部的胀重感随之松快了许多。');
      } else if (pendingEjectionCount > 0) {
        push('mammary', 'mild', '胸部伴随持续的牵拉刺激，深处泛起一阵发麻发涨的涌乳前兆。');
      } else if (mammaryBand === 3) {
        push('mammary', 'strong', '胸部胀痛沉重得厉害。');
      } else if (mammaryBand === 2) {
        push('mammary', 'marked', '胸部有些发胀发沉。');
      } else if (mammaryBand === 1) {
        push('mammary', 'mild', '胸部略微有一点发胀。');
      } else if (galactorrhea) {
        push('mammary', 'mild', '乳头偶尔渗出少许稀薄乳汁。');
      } else if (mammaryLactating) {
        push('mammary', 'steady', '胸部带着温和的充实感，目前没有发胀不适。');
      }
    }
  }

  const customSensations = collectCustomSensations(
    parts,
    nsfwSexualEnabled || nsfwLactationEnabled,
    retiredPartIds,
  );
  for (const item of customSensations) {
    const band = bandOf(item.intensityMm);
    if (!item.urgent && band === 0) continue;
    const level = item.urgent ? 'urgent' : bandToLevel(band);
    const rawText = (item.urgent || band >= 3)
      ? (item.wakeText ?? item.contextText)
      : item.contextText;
    const area = (item.partId === 'reward' && item.key === 'foodCraving') ? 'hunger' : item.partId;
    push(area, level, sanitizeNoDigits(rawText, '这处部位泛起明显的异样感。'));
  }

  const esophagealChokingMm = readMm(readPart(parts, 'esophagus'), 'chokingMm') ?? 0;
  if (esophagealChokingMm >= 70) {
    const chokingBand = bandOf(esophagealChokingMm);
    push(
      'discomfort',
      chokingBand >= 3 ? 'strong' : 'marked',
      chokingBand >= 3
        ? '咽喉和胸口深处卡着一阵明显的闷堵哽咽感。'
        : '咽喉和胸口深处隐约有些闷堵发紧。',
    );
  }

  feelings.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]);

  return {
    status: sleeping ? 'sleeping' : 'active',
    exercising,
    sleeping,
    feelings,
    customSensations,
  };
}

function steadyMessageForArea(area, { sleeping, exercising, nsfwSexualEnabled, nsfwLactationEnabled }) {
  switch (area) {
    case 'hunger': return '胃里舒坦安稳，不饿也不撑。';
    case 'thirst': return '嘴里温润，不觉得口渴。';
    case 'urinary': return '小腹轻松，没有尿意。';
    case 'bowel': return '肚子轻松，没有便意。';
    case 'respiration': return '呼吸顺畅平稳，胸口轻松。';
    case 'circulation':
      return exercising
        ? '活动时心跳有力地加快，节奏稳当。'
        : '心跳平稳有力，没有心慌或头晕。';
    case 'temperature': return '身上暖凉正好，皮肤干爽舒适，不冷也不热。';
    case 'clothing': return '身上的衣物干爽贴合，没有潮湿不适。';
    case 'bed': return '当前不在床上。';
    case 'ac': return '虚拟空调当前处于关闭状态。';
    case 'shower': return '当前未在洗澡，皮肤干爽。';
    case 'sleep': return sleeping ? '正安稳睡着。' : '头脑清醒，眼下不困。';
    case 'activity':
      return exercising ? '身子正在活动着。' : '身子正歇着，没在费力活动。';
    case 'fatigue': return '四肢轻松有力，没有酸痛发沉。';
    case 'metabolism': return '精力平稳踏实，没有发虚或头晕乏力。';
    case 'stress': return '心绪平缓放松，没有发紧或焦躁。';
    case 'discomfort': return '身上舒坦，没有呛咳、闷堵或其他不适。';
    case 'reproductive': return '下腹平稳舒适，没有坠胀或绞痛。';
    case 'sexual':
      return nsfwSexualEnabled
        ? '身子平静松弛，没有明显的躁动或悸动。'
        : '该感知功能当前未开启。';
    case 'mammary':
      return nsfwLactationEnabled
        ? '胸部轻松平稳，没有发胀。'
        : '该感知功能当前未开启。';
    case 'nsfw':
      return nsfwSexualEnabled || nsfwLactationEnabled
        ? '身子平静松弛，没有明显的躁动或胀痛。'
        : '该感知功能当前未开启。';
    default:
      return '这处目前感觉平稳，没有明显异样。';
  }
}

function buildSummaryLine(status, feelings, { sleeping, exercising, isTargeted }) {
  if (feelings.length === 0) {
    return status === 'sleeping'
      ? '正安稳睡着，全身舒缓平稳。'
      : exercising
        ? '身子正在活动着，其余感受平稳。'
        : '清醒放松，周身舒坦，没有明显不适。';
  }
  if (isTargeted) {
    return feelings.map((item) => item.feeling).join(' ');
  }
  const phrases = feelings.slice(0, 4).map((item) => item.feeling.replace(/[。；]+$/u, ''));
  if (sleeping) {
    const hasSleepEntry = feelings.some((item) => item.area === 'sleep');
    const body = phrases.join('；');
    return hasSleepEntry ? `${body}。` : `正睡着；${body}。`;
  }
  return `${phrases.join('；')}。`;
}

const REGION_LABELS = {
  head: '头部', face: '脸上', neck: '颈部', chest: '胸口', abdomen: '腹部',
  upperBack: '上背', lowerBack: '下背', shouldersArms: '肩臂', hands: '手上',
  hipsThighs: '髋腿', lowerLegs: '小腿', feet: '脚部',
};

function shortOutfitLine(wearing) {
  if (wearing.length === 0) return '';
  let names = '';
  for (let i = wearing.length - 1; i >= 0; i--) {
    const next = names ? `${wearing[i]}、${names}` : wearing[i];
    if (Array.from(next).length > (i === 0 ? 37 : 36)) return `穿着：${names}等`;
    names = next;
  }
  return `穿着：${names}`;
}

function regionalFeelings(regions) {
  if (!isPlainRecord(regions)) return [];
  const result = [];
  for (const [signal, text] of [['coldMm', '发凉'], ['heatMm', '发热']]) {
    let highest = 0;
    let label;
    for (const [zone, name] of Object.entries(REGION_LABELS)) {
      const strength = readMm(regions[zone], signal);
      if (strength > highest) {
        highest = strength;
        label = name;
      }
    }
    const band = bandOf(highest);
    if (band) result.push({ area: 'temperature', level: bandToLevel(band), feeling: `${label}${band > 1 ? '明显' : '有些'}${text}。` });
  }
  return result;
}

function thermalResponse(thermo) {
  const exposure = thermo?.thermalExposure;
  if (!exposure) return [];
  const balance = thermo.heatBalance;
  const cues = [];
  if (exposure.side === 'cold') cues.push('周围空气偏冷');
  else if (exposure.side === 'heat') cues.push('周围空气偏热');
  else if (exposure.airTrendCPerMin >= 1) cues.push('空气变暖了');
  else if (exposure.airTrendCPerMin <= -1) cues.push('空气变凉了');
  if (balance?.shiveringHeatKcal >= 0.1) cues.push('身子在发抖');
  else if (balance?.paidSweatMl >= 0.5 && balance.evaporatedSweatMl < balance.paidSweatMl / 2) cues.push('汗闷着散不去');
  else if (balance?.vasodilationConductanceKcalMinPerC >= 0.01) cues.push('皮肤有些发烫');
  if (exposure.coreTrendCPerMin <= -0.005) cues.push('身体还在变凉');
  else if (exposure.coreTrendCPerMin >= 0.005) cues.push('身体还在变热');
  return cues.length ? [{ area: 'temperature', level: 'mild', feeling: `${cues.join('，')}。` }] : [];
}

export function isWardrobeQuery(type, op) {
  return type === 'wardrobe' && ['describe', 'inspect', 'look', 'touch', 'smell'].includes(op);
}

export function buildBodyFeelingsSummary(
  snapshot,
  { focus = 'all', part, nsfw = false, nsfwSexual, nsfwLactation, dormant = false, active = true, retiredPartIds = null } = {},
) {
  const nsfwEnabled = Boolean(nsfwSexual ?? nsfw) || Boolean(nsfwLactation ?? nsfw);
  const nsfwSexualEnabled = Boolean(nsfwSexual ?? nsfw);
  const nsfwLactationEnabled = Boolean(nsfwLactation ?? nsfw);
  const rawFocus = typeof part === 'string' ? part : focus;
  const trimmedFocus = typeof rawFocus === 'string' ? rawFocus.trim() : '';
  const lowerFocus = trimmedFocus.toLowerCase();

  if (DISALLOWED_PART_KEYS.has(trimmedFocus) || DISALLOWED_PART_KEYS.has(lowerFocus)) {
    return {
      status: active ? (dormant ? 'dormant' : 'active') : 'paused',
      focus: trimmedFocus,
      feelings: null,
      summary: '没有感知到这个部位或区域。',
    };
  }

  const safeFocus = sanitizeFocusLabel(trimmedFocus || 'all');
  const resolvedFocus = safeFocus === 'all' ? 'all' : safeFocus;

  if (!active) {
    return {
      status: 'paused',
      focus: focusRedactedFor(lowerFocus, { nsfwSexualEnabled, nsfwLactationEnabled }) ? 'redacted' : resolvedFocus,
      feelings: [],
      summary: '身体当前处于手动暂停状态，生理时钟未在推进，无法感知实时变化。',
    };
  }

  if (dormant) {
    return {
      status: 'dormant',
      focus: focusRedactedFor(lowerFocus, { nsfwSexualEnabled, nsfwLactationEnabled }) ? 'redacted' : resolvedFocus,
      feelings: [],
      summary: '身体当前处于未绑定休眠状态，生理时钟已冻结，默认未绑定当前会话。',
    };
  }

  if (NSFW_ONLY_FOCUS_ALIASES.has(lowerFocus) && focusRedactedFor(lowerFocus, { nsfwSexualEnabled, nsfwLactationEnabled })) {
    return {
      status: snapshot?.parts?.sleep?.sleeping === true ? 'sleeping' : 'active',
      focus: resolvedFocus,
      feelings: null,
      summary: '该感知功能当前未开启。',
    };
  }

  const parts = isPlainRecord(snapshot?.parts) ? snapshot.parts : {};
  const mappedArea = lowerFocus ? FOCUS_AREA_ALIASES.get(lowerFocus) : 'all';
  const hasCustomPart = Boolean(trimmedFocus) && Object.hasOwn(parts, trimmedFocus);

  if (trimmedFocus !== '' && mappedArea === undefined && !hasCustomPart) {
    return {
      status: parts.sleep?.sleeping === true ? 'sleeping' : 'active',
      focus: resolvedFocus,
      feelings: null,
      summary: '没有感知到这个部位或区域。',
    };
  }

  const evaluation = evaluateAllAreas(snapshot, { nsfwSexualEnabled, nsfwLactationEnabled, retiredPartIds });
  const { status, exercising, sleeping, feelings } = evaluation;
  const clothingPart = readPart(parts, 'clothing');
  const climatePart = readPart(parts, 'climate');
  const wearing = clothingPart
    ? resolveCurrentlyWornDisplayNames({
      wornLayerIds: clothingPart.wornLayerIds,
      wardrobe: clothingPart.wardrobe,
    })
    : [];
  const showerShortLine = clothingPart ? formatShowerShortLine(clothingPart.shower) : null;
  const bedShortLine = climatePart ? formatBedShortLine(climatePart.bed) : null;
  const acShortLine = climatePart ? formatAcShortLine(climatePart.ac) : null;
  const outfitLine = shortOutfitLine(wearing);
  const withWearingLine = (baseSummary) => (
    outfitLine ? sanitizeNoDigits(`${baseSummary}\n${outfitLine}`, baseSummary) : baseSummary
  );
  const withDefaultShortLines = (baseSummary) => {
    const lines = [baseSummary];
    if (outfitLine) lines.push(outfitLine);
    if (showerShortLine) lines.push(showerShortLine);
    if (bedShortLine) lines.push(bedShortLine);
    if (acShortLine) lines.push(acShortLine);
    return lines.length > 1
      ? sanitizeNoDigits(lines.join('\n'), baseSummary)
      : baseSummary;
  };

  if (!mappedArea || mappedArea === 'all') {
    const baseSummary = sanitizeNoDigits(
      buildSummaryLine(status, feelings, { sleeping, exercising, isTargeted: false }),
      '浑身平稳舒坦。',
    );
    return {
      status,
      focus: 'all',
      feelings,
      summary: withDefaultShortLines(baseSummary),
      ...(wearing.length > 0 ? { wearing } : {}),
    };
  }

  if (mappedArea === 'shower') {
    const showerState = cloneShowerState(clothingPart?.shower);
    const showerText = sanitizeNoDigits(
      formatShowerQualitativeDetail(clothingPart?.shower, clothingPart?.skinSurface),
      '当前未在洗澡，皮肤干爽。',
    );
    const skinRinseG = isPlainRecord(clothingPart?.skinSurface?.zones)
      ? Object.values(clothingPart.skinSurface.zones).reduce((s, z) => s + (readNum(z, 'rinseG') ?? 0), 0)
      : 0;
    const isWetOrActive = showerState.active || showerState.skinWet || skinRinseG >= 1;
    return {
      status,
      focus: resolvedFocus,
      feelings: [{ area: 'shower', level: isWetOrActive ? 'mild' : 'steady', feeling: showerText }],
      summary: showerText,
    };
  }

  if (mappedArea === 'bed') {
    const bedText = sanitizeNoDigits(formatBedQualitativeDetail(climatePart?.bed), '当前不在床上。');
    const inBed = climatePart?.bed?.inBed === true;
    return {
      status,
      focus: resolvedFocus,
      feelings: [{ area: 'bed', level: inBed ? 'mild' : 'steady', feeling: bedText }],
      summary: bedText,
    };
  }

  if (mappedArea === 'ac') {
    const acText = sanitizeNoDigits(formatAcQualitativeDetail(climatePart?.ac), '虚拟空调当前处于关闭状态。');
    const acOn = climatePart?.ac?.on === true;
    return {
      status,
      focus: resolvedFocus,
      feelings: [{ area: 'ac', level: acOn ? 'mild' : 'steady', feeling: acText }],
      summary: acText,
    };
  }

  let matched;
  if (mappedArea) {
    if (mappedArea === 'nsfw') {
      matched = feelings.filter((item) => item.area === 'sexual' || item.area === 'mammary');
    } else if (mappedArea === 'reproductive' && nsfwEnabled) {
      matched = feelings.filter(
        (item) => item.area === 'reproductive' || item.area === 'sexual' || item.area === 'mammary',
      );
    } else if (mappedArea === 'discomfort') {
      const colonDiscomfortMm = readMm(readPart(parts, 'colon'), 'discomfortMm') ?? 0;
      const discomfortSources = new Set([
        'discomfort',
        'hunger',
        'thirst',
        'urinary',
        'reproductive',
        ...(colonDiscomfortMm >= 25 ? ['bowel'] : []),
        ...(nsfwLactationEnabled ? ['mammary'] : []),
      ]);
      const interoDiscomfortMm = readMm(readPart(parts, 'interoception'), 'discomfort') ?? 0;
      matched = feelings.filter(
        (item) => item.area === 'discomfort'
          || (colonDiscomfortMm >= 25 && item.area === 'bowel' && (item.level === 'marked' || item.level === 'strong' || item.level === 'urgent'))
          || (interoDiscomfortMm >= 25 && (item.level === 'strong' || item.level === 'urgent') && discomfortSources.has(item.area)),
      );
      if (matched.length === 0 && interoDiscomfortMm >= 25) {
        matched = [{
          area: 'discomfort',
          level: bandToLevel(bandOf(interoDiscomfortMm)),
          feeling: sanitizeNoDigits('身上泛起一阵说不清具体来处的闷胀不适。'),
        }];
      }
    } else {
      matched = feelings.filter((item) => item.area === mappedArea);
    }
  } else {
    matched = feelings.filter((item) => item.area === trimmedFocus);
  }

  if (mappedArea === 'temperature') {
    matched.push(...regionalFeelings(parts.thermoregulation?.regionalThermal), ...thermalResponse(parts.thermoregulation));
  }
  if (mappedArea === 'clothing') {
    const intensity = exercising ? readNum(readPart(parts, 'physicalActivity'), 'intensity') : 0;
    const cues = wearingFeel(clothingPart?.wardrobe, intensity);
    const described = new Set();
    const legacyWet = matched.length > 0;
    for (const cue of cues) {
      if (matched.length >= 2) break;
      if ((matched.length && cue.kind === 'neutral') || (legacyWet && cue.kind === 'wet')) continue;
      if (cue.zones.some(zone => described.has(zone)) || matched.some(item => item.feeling === cue.text)) continue;
      for (const zone of cue.zones) described.add(zone);
      const adapted = clothingPart?.wearCue?.attention === 0 && clothingPart.wearCue.activeKeys?.includes(cue.key);
      matched.push({ area: 'clothing', level: cue.salient && !adapted ? 'mild' : 'steady', feeling: sanitizeNoDigits(cue.text) });
    }
    if (!wearing.length && !matched.length && clothingPart) {
      matched.push({ area: 'clothing', level: 'steady', feeling: '身上没有穿衣物。' });
    }
  }
  if (matched.length === 0) {
    const steadyText = steadyMessageForArea(mappedArea ?? trimmedFocus, {
      sleeping,
      exercising,
      nsfwSexualEnabled,
      nsfwLactationEnabled,
    });
    const steadyEntry = {
      area: mappedArea ?? resolvedFocus,
      level: 'steady',
      feeling: sanitizeNoDigits(steadyText),
    };
    const steadySummary = mappedArea === 'clothing'
      ? withWearingLine(steadyEntry.feeling)
      : steadyEntry.feeling;
    return {
      status,
      focus: resolvedFocus,
      feelings: [steadyEntry],
      summary: steadySummary,
      ...(mappedArea === 'clothing' && wearing.length > 0 ? { wearing } : {}),
    };
  }

  const matchedSummary = sanitizeNoDigits(
    buildSummaryLine(status, matched, { sleeping, exercising, isTargeted: true }),
    '这处目前有明显感受。',
  );
  return {
    status,
    focus: resolvedFocus,
    feelings: matched,
    summary: mappedArea === 'clothing' ? withWearingLine(matchedSummary) : matchedSummary,
    ...(mappedArea === 'clothing' && wearing.length > 0 ? { wearing } : {}),
  };
}

export function formatBodyFeelingsContext(
  snapshot,
  { nsfw = false, nsfwSexual, nsfwLactation, dormant = false, active = true, retiredPartIds = null } = {},
) {
  const result = buildBodyFeelingsSummary(snapshot, {
    focus: 'all',
    nsfw,
    nsfwSexual,
    nsfwLactation,
    dormant,
    active,
    retiredPartIds,
  });
  if (result.status === 'dormant' || result.status === 'paused') return '';
  return sanitizeNoDigits(`[身体背景感受] ${result.summary}`, '[身体背景感受] 浑身平稳舒坦。');
}

function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

// 会话视图优先：real gateway 的 getSessionView 把 active/dormant/fatal/绑定归属折叠成
// 与注入、唤醒完全同源的一份裁决；legacy fake 没有该方法时回退逐字段读取旧式口径，
// 两者语义对齐但视图优先——同一裁决只有一处事实来源，避免双通道漂移。
function sessionViewOf(target, sessionId) {
  if (typeof target?.getSessionView !== 'function') return null;
  try {
    return target.getSessionView(sessionId) ?? null;
  } catch {
    return null;
  }
}

function currentBindStatus(gateway, sessionId = null) {
  const health = getGatewayHealthSafe(gateway);
  const boundSessionId = health?.boundSessionId ?? gateway?.getBoundSessionId?.() ?? null;
  const view = sessionViewOf(gateway, sessionId);
  if (view) {
    return {
      // 视图刻意不暴露原始 boundSessionId：归属折叠为 bound/boundToOther，
      // 「有主与否」取两者并集（空 sessionId 时两者皆 false，bound 失真为 false，
      // 但所有调用点都带 sessionId，与视图本身的适用域一致）。
      bound: Boolean(view.bound || view.boundToOther),
      dormant: Boolean(view.dormant),
      active: view.active !== false,
      nsfw: Boolean(view.nsfw),
      nsfwSexual: Boolean(view.nsfwSexual),
      nsfwLactation: Boolean(view.nsfwLactation),
      boundSessionId,
    };
  }
  const dormant = Boolean(gateway?.isDormant?.() ?? health?.dormant ?? false);
  const active = health?.active !== false;
  const nsfwSexual = isNsfwSexualEnabled(gateway);
  const nsfwLactation = isNsfwLactationEnabled(gateway);
  const nsfw = Boolean(gateway?.getNsfw?.() ?? health?.nsfw ?? (nsfwSexual || nsfwLactation));
  return {
    bound: typeof boundSessionId === 'string' && boundSessionId !== '',
    dormant,
    active,
    nsfw,
    nsfwSexual,
    nsfwLactation,
    boundSessionId,
  };
}

function buildGateErrorResponse(gateway, sessionId = null) {
  const status = currentBindStatus(gateway, sessionId);
  if (!status.active) {
    return {
      ok: false,
      statusCode: 409,
      receipt: { error: 'Body Gateway is paused', active: false },
    };
  }
  if (status.bound && status.boundSessionId !== sessionId) {
    return {
      ok: false,
      statusCode: 403,
      receipt: {
        error: 'Body Gateway is bound to another session',
        boundToAnotherSession: true,
      },
    };
  }
  if (status.dormant) {
    return {
      ok: false,
      statusCode: 409,
      receipt: {
        error: 'Body Gateway is dormant because no session is bound',
        dormant: true,
        boundSessionId: null,
      },
    };
  }
  return null;
}

function actionIdsFromReceipt(receipt) {
  const receipts = Array.isArray(receipt?.receipts) ? receipt.receipts : [receipt];
  return receipts
    .map((item) => (typeof item?.id === 'string' && item.id !== '' ? item.id : null))
    .filter((id) => id !== null);
}

function historyFailureCode(error) {
  const code = error?.code ?? error?.name;
  return typeof code === 'string' && code !== '' ? code : 'UNKNOWN';
}

async function recordHistoryQuietly(translator, entry, actionIds) {
  if (typeof translator?.recordHistory !== 'function') return;
  try {
    await translator.recordHistory(entry);
  } catch (error) {
    console.error(
      `[dsh-body] post-submit translation history write failed (auxiliary) actionIds=${actionIds.join(',')} code=${historyFailureCode(error)}`,
    );
  }
}

function digestTranslatorCallInput(type, description, explicitConstraints, catalogRequest = null) {
  const payload = catalogRequest
    ? { type, description: description.trim(), explicitConstraints, catalogRequest }
    : { type, description: description.trim(), explicitConstraints };
  return createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
}

function rememberCallCache(cache, key, value, maxSize = 200) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function resolveScopedGateway(gateway, sessionId) {
  if (typeof gateway?.gatewayForSession === 'function') {
    return gateway.gatewayForSession(sessionId);
  }
  return gateway;
}

export function createBodyTools(gateway, options = {}) {
  const translatorsByGateway = new Map();
  function getTranslator(targetGateway) {
    if (typeof options?.translator?.translate === 'function') {
      return options.translator;
    }
    if (!translatorsByGateway.has(targetGateway)) {
      translatorsByGateway.set(targetGateway, createBodyActionTranslator({
        ctx: options?.ctx ?? null,
        gateway: targetGateway,
        config: isPlainRecord(options?.translatorConfig)
          ? options.translatorConfig
          : (isPlainRecord(options?.translator) ? options.translator : {}),
        historyPath: options?.historyPath ?? null,
      }));
    }
    return translatorsByGateway.get(targetGateway);
  }
  const translatedCallCache = new Map();

  const typeProperty = { type: 'string' };
  Object.defineProperty(typeProperty, 'enum', {
    enumerable: true,
    configurable: true,
    get() {
      return getAllowedActionTypes(gateway);
    },
  });

  const durationMinProperty = { type: 'number' };
  Object.defineProperty(durationMinProperty, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      const hints = getHintFlags(gateway);
      const kinds = hints.sexual && hints.lactation
        ? 'exercise, sex, express_milk, or breastfeed'
        : hints.sexual
          ? 'exercise or sex'
          : hints.lactation
            ? 'exercise, express_milk, or breastfeed'
            : 'exercise';
      return `Optional explicit override: ${kinds} duration in minutes; intake duration otherwise. Omit when passing description.`;
    },
  });

  const intensityProperty = { type: 'number' };
  Object.defineProperty(intensityProperty, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      return getHintFlags(gateway).sexual
        ? 'Optional explicit override: relative exercise or sex intensity, greater than 0 and at most 1. Omit when passing description.'
        : 'Optional explicit override: relative exercise intensity, greater than 0 and at most 1. Omit when passing description.';
    },
  });

  const bodyAct = {
    name: 'body_act',
    parameters: {
      type: 'object',
      properties: {
        type: typeProperty,
        description: {
          type: 'string',
          description: 'Natural-language description of what you eat, drink, exercise, or do '
            + '(e.g. "吃了一口米饭配红烧肉", "喝了两口温水", "慢跑了二十分钟"). '
            + 'For quantitative actions, pass this qualitative description and omit numeric fields unless exact values are explicitly known.',
        },
        volumeMl: {
          type: 'number',
          description: 'Optional explicit override: intake volume in milliliters. Omit when passing description.',
        },
        energyKcal: {
          type: 'number',
          description: 'Optional explicit override: intake energy in kilocalories. Omit when passing description.',
        },
        carbohydrateG: {
          type: 'number',
          description: 'Optional explicit override: digestible carbohydrate intake in grams, as glucose equivalents; omit when unknown or passing description.',
        },
        fatG: {
          type: 'number',
          description: 'Optional known dietary long-chain fat in grams for eat/drink. Omit if unknown; use 0 only when known fat-free. Included in, not added to, any stated total energy.',
        },
        mealKind: {
          type: 'string',
          enum: mealKinds,
          description: 'Optional explicit override for eat meal texture (liquid, solid, or mixed); omit when passing description.',
        },
        durationMin: durationMinProperty,
        intensity: intensityProperty,
        exertion: {
          type: 'number',
          description: 'Optional explicit override for sex: whole-body skeletal-muscle exertion in [0, 1]. Omit when passing description.',
        },
        continueStimulation: {
          type: 'boolean',
          description: 'Optional boolean for orgasm: true to keep ongoing sex stimulation running after climax instead of ending it.',
        },
        bilateral: {
          type: 'boolean',
          description: 'Optional explicit override for express_milk or breastfeed: true when both breasts are stimulated; omit when passing description.',
        },
        reason: {
          type: 'string',
          description: "Optional string for wake_up: 'speech' when speech output woke the body, 'action' when some action did. Only meaningful on a transition out of sleep: 'speech' is then recorded as the wakeEvent unless startle also fires, and anything else counts as 'action'.",
        },
        startle: {
          type: 'boolean',
          description: 'Optional boolean for wake_up: true forces the startle wake path when waking from sleep, overriding any same-round sleep action and the reason field (sympathetic surge, wakeEvent startle). No effect while already awake.',
        },
      },
      required: ['type'],
      additionalProperties: true,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          statusCode: { type: 'number' },
          receipt: { type: 'object' },
          tasteFeedback: { type: 'string' },
        },
        required: ['ok', 'statusCode', 'receipt'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    async execute(args = {}, exec) {
      const input = isPlainRecord(args) ? args : {};
      const sessionId = resolveExecSessionId(exec);
      if (sessionId === null) {
        return { ok: false, statusCode: 400, receipt: { error: 'body_act requires an agent session id' } };
      }
      const target = resolveScopedGateway(gateway, sessionId);
      if (!target) {
        const hasMappedTarget = typeof gateway?.resolveId === 'function' ? Boolean(gateway.resolveId(sessionId)) : true;
        return hasMappedTarget
          ? { ok: false, statusCode: 503, receipt: { error: 'Target body gateway is unavailable' } }
          : { ok: false, statusCode: 403, receipt: { error: 'No body is mapped to this session' } };
      }
      const gateError = buildGateErrorResponse(target, sessionId);
      if (gateError) return gateError;
      const nsfwSexualEnabled = isNsfwSexualEnabled(target);
      const nsfwLactationEnabled = isNsfwLactationEnabled(target);
      const extraActionTypes = getExtraActionTypes(target);
      if (NSFW_SEXUAL_ACTION_TYPES.includes(input.type) && !nsfwSexualEnabled) {
        return {
          ok: false,
          statusCode: 400,
          receipt: { error: 'NSFW actions are disabled for this body (nsfwSexual is false)' },
        };
      }
      if (NSFW_LACTATION_ACTION_TYPES.includes(input.type) && !nsfwLactationEnabled) {
        return {
          ok: false,
          statusCode: 400,
          receipt: { error: 'NSFW actions are disabled for this body (nsfwLactation is false)' },
        };
      }

      const explicitCallId = typeof exec?.callId === 'string' && exec.callId !== '' ? exec.callId : null;
      const callId = explicitCallId ?? randomUUID();
      const rawDescription = typeof input.description === 'string' ? input.description.trim() : '';
      const isTranslatable = TRANSLATABLE_ACTION_TYPES.includes(input.type);
      const isIntakeType = input.type === 'eat' || input.type === 'drink';
      const explicitPresetRaw = input.presetId ?? input.mealId ?? input.foodId;
      const hasExplicitPreset = explicitPresetRaw !== undefined;
      const hasExplicitItems = input.items !== undefined;
      const hasExplicitCatalog = hasExplicitPreset || hasExplicitItems;
      const hasDrinkId = Object.hasOwn(input, 'drinkId') && input.drinkId !== undefined;
      const hasCatalogModifier = input.portionScale !== undefined
        || input.foodScale !== undefined
        || input.drinkScale !== undefined
        || hasDrinkId;

      if ((hasExplicitCatalog || hasCatalogModifier) && !isIntakeType) {
        return {
          ok: false,
          statusCode: 400,
          receipt: { error: 'presetId, items, portionScale, and drinkId are only supported for eat or drink actions' },
        };
      }
      if (hasCatalogModifier && !hasExplicitCatalog && rawDescription === '') {
        return {
          ok: false,
          statusCode: 400,
          receipt: { error: 'portionScale and drinkId require presetId, items, or a matching catalog description' },
        };
      }

      if ((isIntakeType && hasExplicitCatalog) || (isTranslatable && rawDescription !== '' && !hasCompleteDirectFields(input))) {
        const overrideInvalid = validateOptionalNumericOverrides(input);
        if (overrideInvalid !== null) {
          return { ok: false, statusCode: 400, receipt: { error: overrideInvalid } };
        }

        const explicitConstraints = extractExplicitOverrides(input);
        const catalogRequest = (hasExplicitCatalog || hasCatalogModifier)
          ? {
            ...(hasExplicitPreset ? { presetId: explicitPresetRaw } : {}),
            ...(hasExplicitItems ? { items: input.items } : {}),
            ...(input.portionScale !== undefined ? { portionScale: input.portionScale } : {}),
            ...(input.foodScale !== undefined ? { foodScale: input.foodScale } : {}),
            ...(input.drinkScale !== undefined ? { drinkScale: input.drinkScale } : {}),
            ...(hasDrinkId ? { drinkId: input.drinkId } : {}),
          }
          : null;
        const cacheKey = explicitCallId ? `${sessionId}\0${explicitCallId}` : null;
        const requestDigest = digestTranslatorCallInput(
          input.type,
          rawDescription,
          explicitConstraints,
          catalogRequest,
        );
        const cached = cacheKey ? translatedCallCache.get(cacheKey) : null;
        const primaryId = buildActionPayload({}, { sessionId, callId }).id;
        const previous = target.getTranslatedAction?.(primaryId, requestDigest);
        if (previous) {
          const tasteFeedback = cached?.requestDigest === requestDigest ? cached.tasteFeedback : undefined;
          return {
            ok: previous.statusCode === 200,
            statusCode: previous.statusCode,
            receipt: previous.body,
            ...(previous.statusCode === 200 && tasteFeedback ? { tasteFeedback } : {}),
          };
        }
        if (cached && typeof target.getTranslatedAction !== 'function') {
          if (cached.requestDigest !== requestDigest) {
            const existingReceipt = target?.getReceipt?.(cached.primaryId) ?? cached.primaryReceipt;
            return {
              ok: false,
              statusCode: 409,
              receipt: { error: 'Action id already used with a different payload', existing: existingReceipt },
            };
          }
          const replayResults = cached.payloads.map((payload) => target.submitAction(payload));
          const replayFailed = replayResults.find((res) => res.statusCode < 200 || res.statusCode >= 300);
          if (replayFailed) {
            return { ok: false, statusCode: replayFailed.statusCode, receipt: replayFailed.body };
          }
          const replayReceipt = replayResults.length === 1
            ? replayResults[0].body
            : { ...replayResults[0].body, receipts: replayResults.map((res) => res.body) };
          return {
            ok: true,
            statusCode: replayResults[0].statusCode,
            receipt: replayReceipt,
            ...(cached.tasteFeedback ? { tasteFeedback: cached.tasteFeedback } : {}),
          };
        }

        let translation = null;
        let bodyTranslator = null;
        const hasConflictingNumericOverrides = Object.keys(explicitConstraints).some(
          (key) => key !== 'durationMin',
        );
        if (isIntakeType && (hasExplicitCatalog || (!hasConflictingNumericOverrides && rawDescription !== ''))) {
          if (hasExplicitCatalog && hasConflictingNumericOverrides) {
            return {
              ok: false,
              statusCode: 400,
              receipt: {
                error: 'Catalog preset calls cannot be combined with explicit volumeMl/energyKcal/carbohydrateG/fatG/mealKind overrides',
              },
            };
          }
          const catalogMatch = resolveCatalogIntake({
            type: input.type,
            ...(hasExplicitPreset ? { presetId: explicitPresetRaw } : {}),
            ...(hasExplicitItems ? { items: input.items } : {}),
            ...(rawDescription !== '' ? { description: rawDescription } : {}),
            portionScale: input.portionScale,
            foodScale: input.foodScale,
            drinkScale: input.drinkScale,
            ...(hasDrinkId ? { drinkId: input.drinkId } : {}),
            durationMin: explicitConstraints.durationMin,
          });
          if (catalogMatch.status === 'hit') {
            translation = { ok: true, source: 'catalog', actions: catalogMatch.actions };
          } else if (catalogMatch.status === 'error') {
            return {
              ok: false,
              statusCode: catalogMatch.statusCode ?? 400,
              receipt: { error: catalogMatch.error },
            };
          } else if (hasExplicitCatalog) {
            return {
              ok: false,
              statusCode: catalogMatch.statusCode ?? 404,
              receipt: { error: catalogMatch.error ?? `Unknown food/meal preset "${String(explicitPresetRaw ?? '')}"` },
            };
          } else if (hasCatalogModifier) {
            return {
              ok: false,
              statusCode: 400,
              receipt: { error: 'portionScale and drinkId modifiers require a known food/meal catalog preset' },
            };
          }
        }

        if (!translation) {
          bodyTranslator = getTranslator(target);
          translation = await bodyTranslator.translate({
            type: input.type,
            description: rawDescription,
            explicitConstraints,
            nsfwSexualEnabled,
            nsfwLactationEnabled,
          }, exec);
        }
        if (!translation.ok) {
          return {
            ok: false,
            statusCode: translation.statusCode ?? 502,
            receipt: { error: translation.error },
          };
        }

        const payloads = translation.actions.map((action, index) => buildActionPayload(
          action,
          { sessionId, callId: index === 0 ? callId : `${callId}#${index}` },
        ));
        let response;
        let accepted;
        if (typeof target.submitTranslatedActions === 'function') {
          response = target.submitTranslatedActions(payloads, requestDigest);
          if (response.statusCode !== 200 && response.statusCode !== 202) {
            return { ok: false, statusCode: response.statusCode, receipt: response.body };
          }
          accepted = response.statusCode === 202;
        } else {
          const submitResults = [];
          for (const payload of payloads) {
            const submitted = target.submitAction(payload);
            if (submitted.statusCode < 200 || submitted.statusCode >= 300) {
              if (cacheKey && submitResults.length > 0) {
                rememberCallCache(translatedCallCache, cacheKey, {
                  requestDigest, payloads, primaryId, primaryReceipt: submitResults[0].body,
                });
              }
              return { ok: false, statusCode: submitted.statusCode, receipt: submitted.body };
            }
            submitResults.push(submitted);
          }
          const first = submitResults[0];
          response = submitResults.length === 1
            ? first
            : { statusCode: first.statusCode, body: { ...first.body, receipts: submitResults.map(({ body }) => body) } };
          accepted = submitResults.some(({ statusCode }) => statusCode === 202);
        }

        const tasteFeedback = accepted || typeof target.getTranslatedAction !== 'function'
          ? translation.tasteFeedback
          : (cacheKey ? translatedCallCache.get(cacheKey)?.tasteFeedback : undefined);
        if (cacheKey && (accepted || typeof target.getTranslatedAction !== 'function')) {
          rememberCallCache(translatedCallCache, cacheKey, {
            requestDigest,
            payloads,
            primaryId,
            primaryReceipt: response.body,
            tasteFeedback,
          });
        }

        if (accepted && translation.source !== 'catalog') {
          let simulatedSeconds;
          try {
            simulatedSeconds = target.getState?.()?.simulatedSeconds;
          } catch {
            simulatedSeconds = undefined;
          }
          await recordHistoryQuietly(bodyTranslator, {
            type: input.type,
            description: rawDescription,
            actions: translation.actions,
            ...(typeof simulatedSeconds === 'number' && Number.isFinite(simulatedSeconds) ? { simulatedSeconds } : {}),
            wallTimeMs: Date.now(),
          }, actionIdsFromReceipt(response.body));
        }

        return {
          ok: true,
          statusCode: response.statusCode,
          receipt: response.body,
          ...(tasteFeedback ? { tasteFeedback } : {}),
        };
      }

      if (isWardrobeQuery(input.type, input.op)
        || (input.type === 'set_environment' && (input.op === 'describe' || input.op === 'inspect'))) {
        if (!extraActionTypes.includes(input.type)) {
          return { ok: false, statusCode: 400, receipt: { error: `Action type "${input.type}" is not enabled on this body` } };
        }
        if (input.op === 'describe') {
          if (typeof input.name === 'string' && input.name.trim() !== '') {
            const desc = input.type === 'set_environment'
              ? describeEnvironmentOp(input.name)
              : describeWardrobeOp(input.name);
            return desc.ok
              ? { ok: true, statusCode: desc.statusCode, receipt: desc.receipt }
              : {
                ok: false,
                statusCode: desc.statusCode,
                receipt: {
                  error: desc.error,
                  ...(desc.unknownOp ? { unknownOp: desc.unknownOp } : {}),
                  ...(desc.availableOps ? { availableOps: desc.availableOps } : {}),
                },
              };
          }
          const listed = input.type === 'set_environment'
            ? listEnvironmentOps(input.query)
            : listWardrobeOps(input.query);
          return { ok: true, statusCode: 200, receipt: listed };
        }

        const currentParts = target.getState?.()?.parts ?? {};
        if (input.type === 'set_environment') {
          return { ok: true, statusCode: 200, receipt: inspectBedAcState(currentParts.climate) };
        }
        const clothing = currentParts.clothing ?? {};
        try {
          const receipt = observeWardrobe(clothing, input);
          if (input.op === 'inspect') {
            const { active, elapsedMin } = cloneShowerState(clothing.shower);
            const { qualitativeWet } = summarizeSkinSurface(clothing.skinSurface, clothing.shower);
            return { ok: true, statusCode: 200, receipt: { ...receipt, shower: { active, elapsedMin }, skinSurface: { qualitativeWet } } };
          }
          return { ok: true, statusCode: 200, receipt };
        } catch (error) {
          return { ok: false, statusCode: 400, receipt: { error: error.message } };
        }
      }

      const invalid = validateAction(input, extraActionTypes, {
        nsfwSexual: nsfwSexualEnabled,
        nsfwLactation: nsfwLactationEnabled,
      });
      if (invalid !== null) {
        return { ok: false, statusCode: 400, receipt: { error: invalid } };
      }
      const directInput = stripTranslatorInputFields(input);
      const payload = buildActionPayload(directInput, { sessionId, callId });
      const { statusCode, body } = target.submitAction(payload);
      const receipt = body;

      if (statusCode === 202 && isTranslatable && rawDescription !== '') {
        let simulatedSeconds;
        try {
          simulatedSeconds = target.getState?.()?.simulatedSeconds;
        } catch {
          simulatedSeconds = undefined;
        }
        const recordedAction = { type: directInput.type, ...extractExplicitOverrides(directInput) };
        await recordHistoryQuietly(getTranslator(target), {
          type: directInput.type,
          description: rawDescription,
          actions: [recordedAction],
          ...(typeof simulatedSeconds === 'number' && Number.isFinite(simulatedSeconds) ? { simulatedSeconds } : {}),
          wallTimeMs: Date.now(),
        }, actionIdsFromReceipt(receipt));
      }

      return {
        ok: statusCode >= 200 && statusCode < 300,
        statusCode,
        receipt,
      };
    },
  };

  Object.defineProperty(bodyAct, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      const allowed = getAllowedActionTypes(gateway).join(', ');
      const hints = getHintFlags(gateway);
      const translatableHint = hints.sexual && hints.lactation
        ? 'eat, drink, exercise, sex, express_milk, or breastfeed'
        : hints.sexual
          ? 'eat, drink, exercise, or sex'
          : hints.lactation
            ? 'eat, drink, exercise, express_milk, or breastfeed'
            : 'eat, drink, or exercise';
      return `Submit a body action (${allowed}) to the Gateway. `
        + `For ${translatableHint}, pass natural-language description and omit physiology numbers unless exact measurements are known; `
        + 'the background translator converts description into structured parameters using this body\'s recent references. '
        + 'Also supports any additional declared organ actions from gateway capabilities. '
        + 'For set_environment or wardrobe, use op:"describe" (optional name) or op:"inspect". Wardrobe also supports look, touch and smell on an instanceId. '
        + 'A 202 queued receipt only means the action is queued; it takes effect in a later heartbeat, '
        + 'so read body_state afterwards. Retrying the same session and tool call reuses the same action id.';
    },
  });

  const bodyState = {
    name: 'body_state',
    description: 'Sense your current subjective qualitative bodily feelings without raw numbers or measurements. '
      + 'Pass part or focus (such as all, hunger, thirst, urinary, bowel, respiration, circulation, '
      + 'temperature, clothing, shower, bed, ac, sleep, activity, fatigue, metabolism, stress, discomfort, reproductive, or a body part id) '
      + 'to focus on one sensation area, or omit it to sense the whole body. Default summary briefly includes currently worn clothes, ongoing shower, in-bed/duvet status, and active AC when present. Actions still queued with 202 take effect in a later heartbeat.',
    parameters: {
      type: 'object',
      properties: {
        part: {
          type: 'string',
          description: 'Optional sensation area or part id, for example all, hunger, thirst, bladder, or sleep.',
        },
        focus: {
          type: 'string',
          description: 'Alias of part: optional sensation area or part id.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['active', 'sleeping', 'dormant', 'paused'] },
          focus: { type: 'string' },
          feelings: {
            oneOf: [
              {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    area: { type: 'string' },
                    level: { type: 'string', enum: ['steady', 'mild', 'marked', 'strong', 'urgent'] },
                    feeling: { type: 'string' },
                  },
                  required: ['area', 'level', 'feeling'],
                  additionalProperties: false,
                },
              },
              { type: 'null' },
            ],
          },
          summary: { type: 'string' },
          wearing: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['status', 'focus', 'feelings', 'summary'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    async execute(args = {}, exec) {
      const input = isPlainRecord(args) ? args : {};
      const sessionId = resolveExecSessionId(exec);
      const rawFocus = input.focus ?? input.part;
      if (sessionId === null) {
        return {
          status: 'dormant',
          focus: redactUnownedFocus(rawFocus),
          feelings: [],
          summary: '当前会话缺少有效会话标识，无法感知身体状态。',
        };
      }
      const target = resolveScopedGateway(gateway, sessionId);
      if (!target) {
        const hasMappedTarget = typeof gateway?.resolveId === 'function' ? Boolean(gateway.resolveId(sessionId)) : true;
        return hasMappedTarget
          ? {
            status: 'paused',
            focus: sanitizeFocusLabel(rawFocus),
            feelings: null,
            summary: '当前身体网关暂不可用。',
          }
          : {
            status: 'dormant',
            focus: redactUnownedFocus(rawFocus),
            feelings: [],
            summary: '当前会话未绑定身体，无法感知身体状态。',
          };
      }
      const view = sessionViewOf(target, sessionId);
      const fatal = view ? Boolean(view.fatal) : Boolean(getGatewayHealthSafe(target)?.fatal);
      if (fatal) {
        return {
          status: 'paused',
          focus: sanitizeFocusLabel(rawFocus),
          feelings: [],
          summary: '身体因内部脚本异常已停机，当前无法读取实时体感。',
        };
      }
      const bindStatus = currentBindStatus(target, sessionId);
      const boundToOther = view ? Boolean(view.boundToOther) : (bindStatus.bound && bindStatus.boundSessionId !== sessionId);
      if (boundToOther) {
        return {
          status: 'dormant',
          focus: redactUnownedFocus(rawFocus),
          feelings: [],
          summary: '当前会话未绑定身体，无法感知身体状态。',
        };
      }
      const active = bindStatus.active;
      const dormant = bindStatus.dormant;
      const nsfw = bindStatus.nsfw;
      const snapshot = dormant || !active ? null : target.getState();
      return buildBodyFeelingsSummary(snapshot, {
        focus: input.focus,
        part: input.part,
        nsfw,
        nsfwSexual: bindStatus.nsfwSexual,
        nsfwLactation: bindStatus.nsfwLactation,
        dormant,
        active,
        retiredPartIds: readRetiredPartIds(target),
      });
    },
  };

  function buildBindResponse({
    ok,
    bound,
    dormant,
    active,
    nsfw,
    nsfwSexual,
    nsfwLactation,
    boundSessionId,
    error,
    feeling,
  }) {
    const response = {
      ok: Boolean(ok),
      bound: Boolean(bound),
      dormant: Boolean(dormant),
      active: Boolean(active),
      nsfw: Boolean(nsfw),
      nsfwSexual: Boolean(nsfwSexual),
      nsfwLactation: Boolean(nsfwLactation),
      boundSessionId: typeof boundSessionId === 'string' && boundSessionId !== '' ? boundSessionId : null,
    };
    if (typeof error === 'string' && error !== '') response.error = error;
    if (typeof feeling === 'string' && feeling !== '') response.feeling = feeling;
    return response;
  }

  const bodyBind = {
    name: 'body_bind',
    description: 'Bind, unbind, or inspect the conversation session attached to this body. '
      + 'Sessions stay unbound by default; do not call body_bind proactively unless the user explicitly asks to bind.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['bind', 'unbind', 'status'],
          description: "Operation to perform: 'bind' (default), 'unbind', or 'status'.",
        },
        sessionId: {
          type: 'string',
          description: 'Optional session id; must match the current tool context session id when present.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          bound: { type: 'boolean' },
          dormant: { type: 'boolean' },
          active: { type: 'boolean' },
          nsfw: { type: 'boolean' },
          nsfwSexual: { type: 'boolean' },
          nsfwLactation: { type: 'boolean' },
          boundSessionId: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          error: { type: 'string' },
          feeling: { type: 'string' },
        },
        required: ['ok', 'bound', 'dormant', 'active', 'nsfw', 'boundSessionId'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    async execute(args = {}, exec) {
      const input = isPlainRecord(args) ? args : {};
      const action = input.action ?? 'bind';
      const { sessionId, mismatch } = resolveBindTargetSessionId(input, exec);
      if (mismatch) {
        return buildBindResponse({
          ok: false,
          bound: false,
          dormant: true,
          active: true,
          nsfw: false,
          nsfwSexual: false,
          nsfwLactation: false,
          boundSessionId: null,
          error: 'Cannot operate on another session',
        });
      }
      if (sessionId === null) {
        return buildBindResponse({
          ok: false,
          bound: false,
          dormant: true,
          active: true,
          nsfw: false,
          nsfwSexual: false,
          nsfwLactation: false,
          boundSessionId: null,
          error: 'body_bind requires a nonempty sessionId',
        });
      }
      const target = resolveScopedGateway(gateway, sessionId);
      if (!target) {
        const hasMappedTarget = typeof gateway?.resolveId === 'function' ? Boolean(gateway.resolveId(sessionId)) : true;
        return buildBindResponse({
          ok: false,
          bound: false,
          dormant: true,
          active: false,
          nsfw: false,
          nsfwSexual: false,
          nsfwLactation: false,
          boundSessionId: null,
          error: hasMappedTarget ? 'Target body gateway is unavailable' : 'No body is mapped to this session',
        });
      }
      const status = currentBindStatus(target, sessionId);

      if (status.bound && status.boundSessionId !== sessionId) {
        return buildBindResponse({
          ok: false,
          bound: false,
          dormant: true,
          active: status.active,
          nsfw: false,
          nsfwSexual: false,
          nsfwLactation: false,
          boundSessionId: null,
          error: action === 'unbind'
            ? 'Cannot unbind a body bound to another session'
            : (action === 'bind' ? 'Body is already bound to another session' : 'Body is bound to another session'),
        });
      }

      if (action === 'status') {
        return buildBindResponse({ ok: true, ...status });
      }

      if (action === 'unbind') {
        if (typeof target?.unbindSession !== 'function') {
          return buildBindResponse({ ok: false, ...status, error: 'Binding is not supported by this Gateway' });
        }
        try {
          const updated = await target.unbindSession(sessionId);
          const boundSessionId = updated?.boundSessionId ?? null;
          const nsfwSexual = Boolean(updated?.nsfwSexual ?? isNsfwSexualEnabled(target));
          const nsfwLactation = Boolean(updated?.nsfwLactation ?? isNsfwLactationEnabled(target));
          const nsfw = Boolean(updated?.nsfw ?? (nsfwSexual || nsfwLactation));
          return buildBindResponse({
            ok: true,
            bound: typeof boundSessionId === 'string' && boundSessionId !== '',
            dormant: Boolean(updated?.dormant ?? target?.isDormant?.() ?? true),
            active: updated?.active !== false,
            nsfw,
            nsfwSexual,
            nsfwLactation,
            boundSessionId,
          });
        } catch (error) {
          const latest = currentBindStatus(target, sessionId);
          if (latest.bound && latest.boundSessionId !== sessionId) {
            return buildBindResponse({
              ok: false,
              bound: false,
              dormant: true,
              active: latest.active,
              nsfw: false,
              nsfwSexual: false,
              nsfwLactation: false,
              boundSessionId: null,
              error: 'Cannot unbind a body bound to another session',
            });
          }
          return buildBindResponse({
            ok: false,
            ...latest,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (action === 'bind') {
        if (typeof target?.bindSession !== 'function') {
          return buildBindResponse({ ok: false, ...status, error: 'Binding is not supported by this Gateway' });
        }
        if (!status.active) {
          return buildBindResponse({
            ok: false,
            ...status,
            error: 'Body Gateway is paused (active=false)',
          });
        }
        try {
          const updated = await target.bindSession(sessionId);
          const boundSessionId = updated?.boundSessionId ?? sessionId;
          const active = updated?.active !== false;
          const dormant = Boolean(updated?.dormant ?? target?.isDormant?.() ?? false);
          const nsfwSexual = Boolean(updated?.nsfwSexual ?? isNsfwSexualEnabled(target));
          const nsfwLactation = Boolean(updated?.nsfwLactation ?? isNsfwLactationEnabled(target));
          const nsfw = Boolean(updated?.nsfw ?? (nsfwSexual || nsfwLactation));
          let feeling;
          // fatal 停机后绑定仍可用于迁移/诊断，但不得再生成实时体感——与注入、唤醒同一口径。
          // 视图存在时 fatal 以视图为准（视图与 health 同源，但视图是宿主决策的唯一口径）。
          const bindView = sessionViewOf(target, sessionId);
          const fatal = bindView ? Boolean(bindView.fatal) : Boolean(getGatewayHealthSafe(target)?.fatal);
          if (active && !dormant && !fatal && typeof target?.getState === 'function') {
            try {
              const summary = formatBodyFeelingsContext(target.getState(), {
                nsfw,
                nsfwSexual,
                nsfwLactation,
                dormant,
                active,
              });
              if (summary) feeling = summary;
            } catch {
              feeling = undefined;
            }
          }
          return buildBindResponse({
            ok: true,
            bound: typeof boundSessionId === 'string' && boundSessionId !== '',
            dormant,
            active,
            nsfw,
            nsfwSexual,
            nsfwLactation,
            boundSessionId,
            feeling,
          });
        } catch (error) {
          const latest = currentBindStatus(target, sessionId);
          if (latest.bound && latest.boundSessionId !== sessionId) {
            return buildBindResponse({
              ok: false,
              bound: false,
              dormant: true,
              active: latest.active,
              nsfw: false,
              nsfwSexual: false,
              nsfwLactation: false,
              boundSessionId: null,
              error: 'Body is already bound to another session',
            });
          }
          return buildBindResponse({
            ok: false,
            ...latest,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      return buildBindResponse({
        ok: false,
        ...status,
        error: "action must be 'bind', 'unbind', or 'status'",
      });
    },
  };

  // Progressive-disclosure read-only entry for versioned food/meal presets and intake helpers.
  // DSH ctx.tools.register does not support deferred/lazy tool loading, so default exposure stays minimal.
  const bodyIntake = {
    name: 'body_intake',
    description: 'Read-only discovery and lookup for versioned food/meal presets and intake helpers. '
      + 'Omit name to list helper names; pass name for parameters and one example; '
      + 'pass action="invoke" with name and input for read-only lookup. Submit intake via body_act.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'describe', 'invoke'],
          description: 'list (default without name), describe (default with name), or invoke (read-only helper call).',
        },
        name: {
          type: 'string',
          description: 'Intake helper function name to inspect or invoke.',
        },
        query: {
          type: 'string',
          description: 'Optional keyword filter when listing helpers.',
        },
        input: {
          type: 'object',
          description: 'Arguments for read-only invoke.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          statusCode: { type: 'number' },
          catalogVersion: { type: 'string' },
          name: { type: 'string' },
          summary: { type: 'string' },
          readOnly: { type: 'boolean' },
          executeVia: { type: 'string' },
          parameters: { type: 'object' },
          example: { type: 'object' },
          functions: { type: 'array' },
          result: { type: 'object' },
          error: { type: 'string' },
          unknownFunction: { type: 'string' },
          availableFunctions: { type: 'array', items: { type: 'string' } },
        },
        required: ['ok', 'statusCode'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    async execute(args = {}) {
      const input = isPlainRecord(args) ? args : {};
      const explicitAction = input.action;
      const action = explicitAction ?? (typeof input.name === 'string' && input.name.trim() !== '' ? 'describe' : 'list');
      if (action === 'list') {
        return listIntakeFunctions({ query: input.query });
      }
      if (action === 'describe') {
        return describeIntakeFunction(input.name);
      }
      if (action === 'invoke') {
        return invokeIntakeFunction(input.name, input.input);
      }
      return {
        ok: false,
        statusCode: 400,
        error: "action must be 'list', 'describe', or 'invoke'",
      };
    },
  };

  return {
    body_act: bodyAct,
    body_state: bodyState,
    body_bind: bodyBind,
    body_intake: bodyIntake,
  };
}

export function registerBodyTools(ctx, gateway, options = {}) {
  const tools = createBodyTools(gateway, { ...options, ctx });
  for (const definition of Object.values(tools)) {
    ctx.effect(() => ctx.tools.register(definition));
  }
  return tools;
}
