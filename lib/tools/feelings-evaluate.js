/*
 * 身体定性体感评估纯模块：将已提交快照各部位读数映射为无数字体感条目。
 * 注意：evaluateAllAreas 的 feelings.push 顺序与按 LEVEL_RANK 稳定排序共同决定
 * 默认摘要前 4 条的语义顺序，必须保持稳定。
 */
import { readExtensibleSensation } from '../extensible-sensation.js';
import {
  cloneShowerState,
  formatShowerWetZonesLabel,
} from '../shower.js';
import { wornByZone } from '../wardrobe-slots.js';

export const DISALLOWED_PART_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const LEVEL_RANK = {
  urgent: 4,
  strong: 3,
  marked: 2,
  steady: 1,
  mild: 0,
};

export const REGION_LABELS = {
  head: '头部', face: '脸上', neck: '颈部', chest: '胸口', abdomen: '腹部',
  upperBack: '上背', lowerBack: '下背', shouldersArms: '肩臂', hands: '手上',
  hipsThighs: '髋腿', lowerLegs: '小腿', feet: '脚部',
};

export function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function sanitizeNoDigits(text, fallback = '身上泛起异样感受。') {
  if (typeof text !== 'string') return fallback;
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (!/[\d０-９]/.test(trimmed)) return trimmed;
  return fallback;
}

export function sanitizeFocusLabel(rawFocus) {
  if (typeof rawFocus !== 'string') return 'all';
  const trimmed = rawFocus.trim();
  if (!trimmed) return 'all';
  return /[\d０-９]/.test(trimmed) ? 'unknown' : trimmed;
}

export function readPart(parts, id) {
  if (!isPlainRecord(parts) || !Object.hasOwn(parts, id)) return undefined;
  return isPlainRecord(parts[id]) ? parts[id] : undefined;
}

export function readMm(partObj, field) {
  if (!partObj || !Object.hasOwn(partObj, field)) return undefined;
  const value = partObj[field];
  return isFiniteNumber(value) ? clamp(value, 0, 100) : undefined;
}

export function readNum(partObj, field) {
  if (!partObj || !Object.hasOwn(partObj, field)) return undefined;
  const value = partObj[field];
  return isFiniteNumber(value) ? value : undefined;
}

export function readFlag(partObj, field) {
  if (!partObj || !Object.hasOwn(partObj, field)) return undefined;
  const value = partObj[field];
  return typeof value === 'boolean' ? value : undefined;
}

export function hasCurrentThirstProjection(snapshot, intero) {
  const oralRelief = readNum(intero, 'oralThirstReliefFraction');
  const projectedAt = readNum(intero, 'thirstProjectionAtSimulatedSeconds');
  return projectedAt !== undefined && projectedAt === snapshot?.simulatedSeconds
    && oralRelief !== undefined && oralRelief >= 0 && oralRelief <= 1;
}

export function bandOf(mm, marked = 65, strong = 85, mild = 40) {
  if (!isFiniteNumber(mm)) return 0;
  if (mm >= strong) return 3;
  if (mm >= marked) return 2;
  if (mm >= mild) return 1;
  return 0;
}

export function bandToLevel(band) {
  if (band >= 3) return 'strong';
  if (band === 2) return 'marked';
  if (band === 1) return 'mild';
  return 'steady';
}

export function collectCustomSensations(parts, nsfwEnabled, retiredPartIds = null) {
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

export function evaluateAllAreas(snapshot, { nsfwSexualEnabled, nsfwLactationEnabled, retiredPartIds = null, focus = 'all' }) {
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
  const mealTerminationDriveMm = readMm(intero, 'mealTerminationDriveMm');
  const energyToneMm = readMm(intero, 'energyToneMm');
  const thirstPart = readPart(parts, 'hypothalamusThirst');
  const subjectiveThirstMm = readMm(intero, 'thirst');
  const hasThirstProjection = hasCurrentThirstProjection(snapshot, intero);
  const volumeQualified = focus === 'thirst' && hasThirstProjection && readFlag(intero, 'volumeThirstMarked') === true;
  const thirstMm = (hasThirstProjection ? subjectiveThirstMm : undefined)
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
  const warmthSeekingMm = readMm(intero, 'warmthSeekingMm');
  const coolingSeekingMm = readMm(intero, 'coolingSeekingMm');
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
  const acuteStressMm = readMm(intero, 'acuteStressMm');
  const slowStressMm = readMm(intero, 'slowStressMm');
  const painMm = readMm(intero, 'painMm');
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

  // 体型与训练条件只按方向做零数字定性表达；全局摘要过滤由 feelings-summary.js 负责。
  const energyBalance = readPart(parts, 'energyBalance');
  const slowMassChangeKg = readNum(energyBalance, 'slowMassChangeKg');
  if (slowMassChangeKg !== undefined && slowMassChangeKg > 0) {
    push('body', 'mild', '身形比先前厚实了些，贴身衣物似乎紧了一点，活动时身子也稍显沉。');
  } else if (slowMassChangeKg !== undefined && slowMassChangeKg < 0) {
    push('body', 'mild', '身形比先前清减了些，衣服穿着宽松了些，活动起来觉得轻快。');
  }

  const muscleCondition = readPart(parts, 'muscleCondition');
  const strengthIndex = readNum(muscleCondition, 'strengthIndex');
  const enduranceIndex = readNum(muscleCondition, 'enduranceIndex');
  const recoveryDebt = readNum(muscleCondition, 'recoveryDebt');
  if (strengthIndex !== undefined && strengthIndex > 1) {
    push('condition', 'mild', '身上似乎更有劲了些。');
  } else if (strengthIndex !== undefined && strengthIndex < 1) {
    push('condition', 'mild', '身上似乎没先前那么有劲了。');
  }
  if (enduranceIndex !== undefined && enduranceIndex > 1) {
    push('condition', 'mild', '活动起来似乎更耐得住些了。');
  } else if (enduranceIndex !== undefined && enduranceIndex < 1) {
    push('condition', 'mild', '活动起来似乎比先前容易乏些。');
  }
  if (recoveryDebt !== undefined && recoveryDebt > 0) {
    push('condition', 'mild', '发力后的恢复感比先前慢了些。');
  }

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

  if (mealTerminationDriveMm !== undefined && mealTerminationDriveMm > 60) {
    push('hunger', 'marked', '已经明显吃够了，再往嘴里送有点勉强，只想着就此停筷。');
  } else if (mealTerminationDriveMm !== undefined && mealTerminationDriveMm > 20) {
    push('hunger', 'mild', '吃着吃着渐渐有些够了，筷子慢下来，心里觉得差不多可以收一收。');
  }

  const thirstBand = bandOf(thirstMm, 40, 65, 15);
  if (thirstBand === 3) {
    push('thirst', 'strong', volumeQualified
      ? '身上发紧发沉，嘴里和喉咙干得厉害，渴得难受。'
      : '嘴里和喉咙干得发紧，口渴得厉害。');
  } else if (thirstBand === 2) {
    push('thirst', 'marked', volumeQualified
      ? '身上隐隐发紧，喉咙发干，觉得有些缺水。'
      : '喉咙微微发干，有些口渴。');
  } else if (thirstBand === 1) {
    push('thirst', 'mild', volumeQualified
      ? '身上隐约有点发干发紧，微微想喝点水。'
      : '喉咙隐约有一点微渴。');
  }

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

  if (warmthSeekingMm !== undefined && warmthSeekingMm >= 60) {
    push('temperature', 'marked', '寒意一阵阵催着人添衣保暖，只想往暖和的地方靠一靠。');
  } else if (warmthSeekingMm !== undefined && warmthSeekingMm >= 20) {
    push('temperature', 'mild', '凉意让人有点想添件衣服，或者往暖和地方挪一挪。');
  }
  if (coolingSeekingMm !== undefined && coolingSeekingMm >= 60) {
    push('temperature', 'marked', '暑热闷得人想脱掉些衣物，或者赶紧躲到阴凉处透透气。');
  } else if (coolingSeekingMm !== undefined && coolingSeekingMm >= 20) {
    push('temperature', 'mild', '热气让人有点想减件衣裳，或者寻个凉快地方。');
  }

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

  if (energyToneMm !== undefined && energyToneMm >= 85) {
    push('metabolism', 'strong', '精力格外充沛，浑身有使不完的劲。');
  } else if (energyToneMm !== undefined && energyToneMm >= 70) {
    push('metabolism', 'marked', '精力明显充沛，整个人轻快有神。');
  } else if (energyToneMm !== undefined && energyToneMm >= 60) {
    push('metabolism', 'mild', '精力比平时足一些，精神挺不错。');
  } else if (energyToneMm !== undefined && energyToneMm <= 15) {
    push('metabolism', 'strong', '精力几乎耗空了，浑身发懒提不起劲。');
  } else if (energyToneMm !== undefined && energyToneMm <= 30) {
    push('metabolism', 'marked', '精力明显不足，做点事就觉得累。');
  } else if (energyToneMm !== undefined && energyToneMm <= 40) {
    push('metabolism', 'mild', '精力比平时略差，有点提不起精神。');
  }

  if (!startleStressShown) {
    const stressBand = bandOf(stressMm);
    const acuteDominant = acuteStressMm !== undefined
      && slowStressMm !== undefined
      && acuteStressMm - slowStressMm > 0.5;
    const slowDominant = acuteStressMm !== undefined
      && slowStressMm !== undefined
      && slowStressMm - acuteStressMm > 0.5;
    if (stressBand === 3) {
      push('stress', 'strong', acuteDominant
        ? '心头骤然一紧，心慌得厉害，整个人绷得发颤。'
        : slowDominant
          ? '心头一直持续绷着，怎么也松不下来，压得人透不过气。'
          : '心头焦躁紧绷得很，难以平静下来。');
    } else if (stressBand === 2) {
      push('stress', 'marked', acuteDominant
        ? '心头骤然一紧，心慌明显，胸口跟着发闷。'
        : slowDominant
          ? '心头持续绷着，松不下来，闷得有些发沉。'
          : '心头紧绷发闷，带着明显的压迫感。');
    } else if (stressBand === 1) {
      push('stress', 'mild', acuteDominant
        ? '心头骤然一紧，微微有些心慌。'
        : slowDominant
          ? '心头持续绷着，一时有些松不下来。'
          : '心头略微有些发紧，不算完全放松。');
    } else if (!sleeping && (hedonicCalmMm ?? 0) >= 50) {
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
  const painBand = bandOf(painMm);
  if (painBand === 3) push('pain', 'strong', '身上疼得厉害，一阵阵发紧，很难忽视。');
  else if (painBand === 2) push('pain', 'marked', '身上酸胀发痛的感觉明显起来，让人有些分神。');
  else if (painBand === 1) push('pain', 'mild', '身上隐隐有些发酸发痛。');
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

export function steadyMessageForArea(area, { sleeping, exercising, nsfwSexualEnabled, nsfwLactationEnabled, oralThirstReliefActive = false }) {
  switch (area) {
    case 'hunger': return '胃里舒坦安稳，不饿也不撑。';
    case 'thirst': return oralThirstReliefActive
      ? '刚喝下去的水润了润嘴里和喉咙，渴意缓了些。'
      : '嘴里温润，不觉得口渴。';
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
    case 'body': return '身形和之前相比没有明显变化。';
    case 'condition': return '力量与耐力感受和往常差不多。';
    case 'metabolism': return '精力平稳踏实，没有发虚或头晕乏力。';
    case 'stress': return '心绪平缓放松，没有发紧或焦躁。';
    case 'pain': return '身上没有明显的疼痛或酸痛。';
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

export function buildSummaryLine(status, feelings, { sleeping, exercising, isTargeted }) {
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

export function shortOutfitLine(wearing) {
  if (wearing.length === 0) return '';
  let names = '';
  for (let i = wearing.length - 1; i >= 0; i--) {
    const next = names ? `${wearing[i]}、${names}` : wearing[i];
    if (Array.from(next).length > (i === 0 ? 37 : 36)) return `穿着：${names}等`;
    names = next;
  }
  return `穿着：${names}`;
}

export function regionalFeelings(regions) {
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

export function thermalResponse(thermo) {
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
