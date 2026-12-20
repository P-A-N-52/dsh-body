/*
 * 身体定性体感聚焦、NSFW 脱敏与摘要/上下文格式化模块。
 */
import {
  formatAcQualitativeDetail,
  formatAcShortLine,
  formatBedQualitativeDetail,
  formatBedShortLine,
} from '../bed-ac.js';
import {
  cloneShowerState,
  formatShowerQualitativeDetail,
  formatShowerShortLine,
} from '../shower.js';
import { resolveCurrentlyWornDisplayNames } from '../wardrobe.js';
import { wearingFeel } from '../wearing-feel.js';
import {
  DISALLOWED_PART_KEYS,
  bandOf,
  bandToLevel,
  buildSummaryLine,
  evaluateAllAreas,
  hasCurrentThirstProjection,
  isPlainRecord,
  readFlag,
  readMm,
  readNum,
  readPart,
  regionalFeelings,
  sanitizeFocusLabel,
  sanitizeNoDigits,
  shortOutfitLine,
  steadyMessageForArea,
  thermalResponse,
} from './feelings-evaluate.js';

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

// 仅在显式 focus/part 查询时展示，不进入 all 全局摘要或背景上下文。
const FOCUS_ONLY_AREAS = new Set(['body', 'condition']);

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
  ['body', 'body'],
  ['weight', 'body'],
  ['bodyweight', 'body'],
  ['shape', 'body'],
  ['build', 'body'],
  ['bodycomposition', 'body'],
  ['energybalance', 'body'],
  ['体型', 'body'],
  ['体重', 'body'],
  ['胖瘦', 'body'],
  ['condition', 'condition'],
  ['fitness', 'condition'],
  ['training', 'condition'],
  ['recovery', 'condition'],
  ['endurance', 'condition'],
  ['musclecondition', 'condition'],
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
  ['pain', 'pain'],
  ['ache', 'pain'],
  ['疼痛', 'pain'],
  ['痛', 'pain'],
  ['酸痛', 'pain'],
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

export function redactUnownedFocus(rawFocus) {
  const trimmed = typeof rawFocus === 'string' ? rawFocus.trim() : '';
  if (!trimmed) return 'all';
  if (NSFW_ONLY_FOCUS_ALIASES.has(trimmed.toLowerCase())) return 'redacted';
  return sanitizeFocusLabel(trimmed);
}

export function isWardrobeQuery(type, op) {
  return type === 'wardrobe' && ['describe', 'inspect', 'look', 'touch', 'smell', 'self_touch'].includes(op);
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

  const evaluation = evaluateAllAreas(snapshot, {
    nsfwSexualEnabled,
    nsfwLactationEnabled,
    retiredPartIds,
    focus: mappedArea === 'thirst' ? 'thirst' : 'all',
  });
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
    const globalFeelings = feelings.filter((item) => !FOCUS_ONLY_AREAS.has(item.area));
    const baseSummary = sanitizeNoDigits(
      buildSummaryLine(status, globalFeelings, { sleeping, exercising, isTargeted: false }),
      '浑身平稳舒坦。',
    );
    return {
      status,
      focus: 'all',
      feelings: globalFeelings,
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
    const intero = readPart(parts, 'interoception');
    const oralThirstReliefActive = mappedArea === 'thirst'
      && hasCurrentThirstProjection(snapshot, intero)
      && readFlag(intero, 'oralThirstReliefActive') === true;
    const steadyText = steadyMessageForArea(mappedArea ?? trimmedFocus, {
      sleeping,
      exercising,
      nsfwSexualEnabled,
      nsfwLactationEnabled,
      oralThirstReliefActive,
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
