/*
 * 部位 `brainNotify` 无数字文案与格式化纯模块（不加载参数、不持有会话状态）。
 */
import type { WakeEvent } from './wake-evaluation.ts';

export type CoreKind = 'hunger' | 'fullness' | 'urinary' | 'thirst';
export type ExpandedKey =
  | 'dryMouth'
  | 'bowelUrgency'
  | 'dyspnea'
  | 'heat'
  | 'cold'
  | 'hypoglycemia'
  | 'hypocalcemia'
  | 'hypercalcemia'
  | 'palpitation'
  | 'sweatDamp'
  | 'muscleFatigue'
  | 'stress'
  | 'sleepiness'
  | 'uterineCramp'
  | 'sexualArousal'
  | 'libido'
  | 'mammaryFullness';

export type Mode = 'context' | 'wake';

export type FormattableCandidate = {
  readonly singleText?: string;
  readonly clause: string;
};

export const MAX_AGGREGATED_TEXT_LENGTH = 280;
export const MAX_WAKE_SUMMARY_TEXT_LENGTH = 420;

export const CORE_ORDER: readonly CoreKind[] = ['urinary', 'thirst', 'fullness', 'hunger'];

export const EXPANDED_KEYS: readonly ExpandedKey[] = [
  'dyspnea',
  'palpitation',
  'hypoglycemia',
  'heat',
  'cold',
  'hypocalcemia',
  'hypercalcemia',
  'bowelUrgency',
  'dryMouth',
  'uterineCramp',
  'muscleFatigue',
  'sweatDamp',
  'stress',
  'sleepiness',
  'mammaryFullness',
  'sexualArousal',
  'libido',
];

export const THIRST_VOLUME_CLAUSES: Record<2 | 3, string> = {
  2: '身上隐隐发紧，喉咙发干，觉得有些缺水',
  3: '身上发紧发沉，嘴里和喉咙干得厉害，很想喝水',
};

export const CORE_CLAUSES: Record<CoreKind, Record<2 | 3, string>> = {
  hunger: {
    2: '胃里有些发空，泛起明显的饿意',
    3: '胃里空得发慌，饿得难受',
  },
  fullness: {
    2: '胃里沉甸甸的，饱胀感上来了',
    3: '胃里塞得发胀，撑得难受',
  },
  urinary: {
    2: '小腹微胀，尿意慢慢上来了',
    3: '小腹胀满发紧，尿意迫切得快憋不住了',
  },
  thirst: {
    2: '喉咙微微发干，有些口渴',
    3: '嘴里和喉咙干得发紧，口渴得厉害',
  },
};

export const EXPANDED_CLAUSES: Record<ExpandedKey, Record<2 | 3, string>> = {
  dyspnea: {
    2: '呼吸有些发急，胸口微微发闷',
    3: '喘不上气，胸口闷得发紧',
  },
  palpitation: {
    2: '心跳有些发快发乱，头略微发沉',
    3: '心跳猛烈发慌，一阵阵头晕站不稳',
  },
  hypoglycemia: {
    2: '心里有些发虚乏力，头微微发晕',
    3: '脑子发昏、手脚发软发抖，浑身虚脱冒虚汗',
  },
  hypocalcemia: {
    2: '指尖和嘴边隐隐发麻，肌肉微微抽紧',
    3: '四肢和嘴边麻木刺痛，肌肉一阵阵抽搐发紧',
  },
  hypercalcemia: {
    2: '浑身发沉倦怠，隐隐乏力口干',
    3: '浑身沉重无力，脑子昏沉发懵、阵阵反胃',
  },
  heat: {
    2: '身上有些燥热发烫',
    3: '浑身滚烫发昏，热得难受',
  },
  cold: {
    2: '身上泛起凉意，有点发冷',
    3: '浑身冰冷打颤，手脚发僵',
  },
  bowelUrgency: {
    2: '肚子有些发沉发胀，便意上来了',
    3: '下腹坠胀发紧，便意迫切得快忍不住了',
  },
  dryMouth: {
    2: '嘴里和舌头有些发干',
    3: '嘴里干涩发紧，咽口水都不顺畅',
  },
  uterineCramp: {
    2: '下腹隐隐发坠发紧',
    3: '小腹一阵阵绞痛得厉害，痛得快直不起腰',
  },
  muscleFatigue: {
    2: '四肢肌肉有些发酸发沉',
    3: '肌肉酸痛发软，沉得使不上力',
  },
  sweatDamp: {
    2: '后背和脖颈渗出不少汗，皮肤潮湿黏腻',
    3: '浑身被汗浸得湿透黏腻，汗水流个不停',
  },
  stress: {
    2: '心头紧绷发闷，静不太下来',
    3: '心头焦躁紧绷得很，难以平静下来',
  },
  sleepiness: {
    2: '眼皮发沉，阵阵困意涌了上来',
    3: '困意极重，上下眼皮直打架，几乎撑不住',
  },
  mammaryFullness: {
    2: '胸部有些发胀发沉',
    3: '胸部胀痛沉重得厉害',
  },
  sexualArousal: {
    2: '身体深处泛起阵阵燥热与悸动',
    3: '炽热的冲动与酥麻感阵阵翻涌上来',
  },
  libido: {
    2: '心底泛起隐约的悸动与渴望',
    3: '心底的渴望与冲动涌得很强烈',
  },
};

export const RESOLVED_EPISODE_LABELS: Readonly<Record<string, string>> = {
  hunger: '胃里一阵发空',
  fullness: '胃里一阵饱胀',
  urinary: '小腹一阵轻微憋胀',
  thirst: '一阵口渴发干',
  bowelUrgency: '肚子里一阵翻腾沉胀',
  dryMouth: '嘴里发干发涩',
  dyspnea: '胸口一阵发闷气短',
  palpitation: '一阵心慌心跳加快',
  hypoglycemia: '一阵发虚乏力',
  hypocalcemia: '手脚嘴边一阵发麻发紧',
  hypercalcemia: '浑身一阵沉重发倦',
  heat: '一阵燥热发烫',
  cold: '一阵发凉打冷战',
  uterineCramp: '小腹一阵隐隐坠痛',
  muscleFatigue: '四肢一阵酸沉',
  sweatDamp: '一阵出汗发潮',
  stress: '心头一阵紧绷发慌',
  mammaryFullness: '胸部一阵发胀',
  sexualArousal: '一阵燥热悸动',
  libido: '心底一阵隐约悸动',
};

export const INVOLUNTARY_VOID_CLAUSE = '下身一阵失控的热流，刚才意外漏尿了';
export const SEXUAL_ORGASM_CLAUSE = '一阵强烈的释放快感席卷全身后渐渐退潮，余韵仍在阵阵轻颤';
export const BLOCKED_ORGASM_CLAUSES: Readonly<Record<'below_threshold' | 'refractory', string>> = {
  refractory: '刚才试着再往顶点推，但高潮后的余缓倦意还没退去，一时蓄不起劲',
  below_threshold: '刚才试着往顶点推，但体内的燥热与敏锐还不够深，没能跨过去',
};

export const FALLBACK_SENSATION_TEXTS: Readonly<Record<2 | 3, string>> = {
  2: '身体感受：身上泛起一阵异样感。',
  3: '身体感受：身上涌起强烈的异样不适。',
};

export const SIGNAL_PRIORITY: Readonly<Record<string, number>> = {
  involuntaryVoid: 0,
  dyspnea: 1,
  palpitation: 2,
  hypoglycemia: 3,
  heat: 4,
  cold: 5,
  hypocalcemia: 5.5,
  hypercalcemia: 5.6,
  urinary: 6,
  bowelUrgency: 7,
  thirst: 8,
  dryMouth: 9,
  fullness: 10,
  hunger: 11,
  uterineCramp: 12,
  muscleFatigue: 13,
  sweatDamp: 14,
  stress: 15,
  sleepiness: 16,
  mammaryFullness: 17,
  sexualOrgasm: 17.5,
  sexualOrgasmBlocked: 17.8,
  sexualArousal: 18,
  libido: 19,
};

export function hasDigits(text: string): boolean {
  return /\d|\p{Nd}/u.test(text);
}

export function stripClauseAffixes(text: string): string {
  return text.trim().replace(/^身体感受[：:]\s*/u, '').replace(/[。！？!?.]+$/u, '').trim();
}

export function qualitativeTextOf(rawText: unknown, level: 2 | 3): string {
  if (typeof rawText !== 'string') return FALLBACK_SENSATION_TEXTS[level];
  const trimmed = rawText.trim();
  if (!trimmed || hasDigits(trimmed)) return FALLBACK_SENSATION_TEXTS[level];
  return trimmed;
}

export function formatBoundedText(
  prefix: string,
  clauses: readonly string[],
  maxLen: number,
  fallbackText: string,
): string {
  const suffix = '。';
  let body = '';
  for (const rawClause of clauses) {
    const clause = stripClauseAffixes(rawClause);
    if (!clause) continue;
    const next = body ? `${body}；${clause}` : clause;
    if (prefix.length + next.length + suffix.length <= maxLen) {
      body = next;
    } else if (!body) {
      const budget = Math.max(1, maxLen - prefix.length - suffix.length);
      body = clause.slice(0, budget);
      break;
    } else {
      break;
    }
  }
  const text = body ? `${prefix}${body}${suffix}` : fallbackText;
  if (hasDigits(text) || !text.trim()) return fallbackText;
  return text;
}

export function formatNotificationText(
  candidates: readonly FormattableCandidate[],
  mode: Mode,
  options: { startleWake?: boolean } = {},
): string {
  if (options.startleWake) {
    const clauses: string[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const clause = stripClauseAffixes(candidate.clause);
      if (!clause || seen.has(clause)) continue;
      seen.add(clause);
      clauses.push(clause);
    }
    return formatBoundedText(
      '身体感受：睡梦中被猛地惊醒，心跳骤然加快——',
      clauses,
      MAX_AGGREGATED_TEXT_LENGTH,
      '身体感受：睡梦中被猛地惊醒，心跳骤然加快。',
    );
  }

  if (candidates.length === 1) {
    const only = candidates[0];
    const single = only.singleText !== undefined
      ? only.singleText
      : `身体感受：${stripClauseAffixes(only.clause)}。`;
    return hasDigits(single) || !single.trim()
      ? FALLBACK_SENSATION_TEXTS[mode === 'wake' ? 3 : 2]
      : single;
  }

  const clauses: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const clause = stripClauseAffixes(candidate.clause);
    if (!clause || seen.has(clause)) continue;
    seen.add(clause);
    clauses.push(clause);
  }
  return formatBoundedText(
    '身体感受：',
    clauses,
    MAX_AGGREGATED_TEXT_LENGTH,
    FALLBACK_SENSATION_TEXTS[mode === 'wake' ? 3 : 2],
  );
}

export function wakeHeaderFor(reason: Exclude<WakeEvent, 'none'>): string {
  switch (reason) {
    case 'natural':
      return '自然睡醒，意识慢慢浮了上来';
    case 'important':
      return '睡梦中被一阵强烈的不适感弄醒了';
    case 'speech':
      return '开口说话时醒了过来';
    case 'action':
      return '起身活动时醒了过来';
    case 'startle':
      return '睡梦中被猛地惊醒，心跳还没平复';
  }
}

export function formatWakeSummaryText(
  wakeReason: Exclude<WakeEvent, 'none'>,
  activeClauses: readonly string[],
  resolvedEpisodes: readonly string[],
  sleepInertiaMm = 0,
): string {
  const parts: string[] = [wakeHeaderFor(wakeReason)];
  if (sleepInertiaMm >= 35 && wakeReason !== 'startle') {
    parts.push('刚醒来脑子还有点发懵犯迷糊');
  }
  const seen = new Set<string>();
  for (const clause of activeClauses) {
    const cleaned = stripClauseAffixes(clause);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    parts.push(cleaned);
  }
  const uniqueResolved: string[] = [];
  const seenResolved = new Set<string>();
  for (const ep of resolvedEpisodes) {
    const cleaned = stripClauseAffixes(ep);
    if (!cleaned || seenResolved.has(cleaned)) continue;
    seenResolved.add(cleaned);
    uniqueResolved.push(cleaned);
  }
  if (uniqueResolved.length > 0) {
    parts.push(`睡着时隐约有过${uniqueResolved.join('、')}，这会儿已经退下去了`);
  }
  return formatBoundedText(
    '身体感受：',
    parts,
    MAX_WAKE_SUMMARY_TEXT_LENGTH,
    `身体感受：${wakeHeaderFor(wakeReason)}。`,
  );
}
