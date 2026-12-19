import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { resolveBodyLogDir } from '../../gateway/logs.js';
import { isPlainObject as isRecord } from '../../json-safe.js';
import {
  DEFAULT_MAX_HISTORY_PER_TYPE,
  DEFAULT_MIN_SIMILARITY_SCORE,
  DEFAULT_RECENT_REFERENCE_LIMIT,
  DEFAULT_SIMILAR_REFERENCE_LIMIT,
  TRANSLATOR_TOOL_NAME,
  exerciseKinds,
  mealKinds,
} from './validation.js';

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function resolveTranslationHistoryPath(gateway, options = {}) {
  if (isNonEmptyString(options?.historyPath)) {
    return options.historyPath.trim();
  }
  const statePath = typeof gateway?.getStatePath === 'function'
    ? gateway.getStatePath()
    : options?.statePath;
  if (isNonEmptyString(statePath)) {
    return join(resolveBodyLogDir(statePath), 'action-translations.json');
  }
  return null;
}

function normalizeDescriptionText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function tokenizeForSimilarity(text) {
  const normalized = normalizeDescriptionText(text);
  const unigrams = new Set();
  const bigrams = new Set();
  const segments = normalized.match(/[\p{Letter}\p{Number}]+/gu) ?? [];
  for (const segment of segments) {
    const chars = [...segment];
    for (const ch of chars) unigrams.add(ch);
    for (let i = 0; i < chars.length - 1; i += 1) {
      bigrams.add(`${chars[i]}${chars[i + 1]}`);
    }
    if (/[a-z0-9]/i.test(segment) && chars.length > 2) {
      bigrams.add(`w:${segment}`);
    }
  }
  return { normalized, unigrams, bigrams };
}

function setDiceSimilarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const item of smaller) {
    if (larger.has(item)) intersection += 1;
  }
  return (2 * intersection) / (setA.size + setB.size);
}

export function scoreDescriptionSimilarity(query, candidate) {
  const a = tokenizeForSimilarity(query);
  const b = tokenizeForSimilarity(candidate);
  if (!a.normalized || !b.normalized) return 0;
  if (a.normalized === b.normalized) return 1;
  const bigramDice = setDiceSimilarity(a.bigrams, b.bigrams);
  const unigramDice = setDiceSimilarity(a.unigrams, b.unigrams);
  const score = (a.bigrams.size > 0 && b.bigrams.size > 0)
    ? 0.7 * bigramDice + 0.3 * unigramDice
    : unigramDice;
  const shorterLen = Math.min(a.normalized.length, b.normalized.length);
  if (shorterLen >= 2 && (a.normalized.includes(b.normalized) || b.normalized.includes(a.normalized))) {
    return Math.min(1, Math.max(score, 0.55));
  }
  return score;
}

function emptyHistoryDocument() {
  return { version: 1, byType: {} };
}

function normalizeHistoryEntry(entry) {
  if (!isRecord(entry) || !isNonEmptyString(entry.type) || !isNonEmptyString(entry.description)) {
    return null;
  }
  if (!Array.isArray(entry.actions) || entry.actions.length === 0) return null;
  return {
    type: entry.type,
    description: entry.description.trim(),
    actions: entry.actions.map((action) => ({ ...action })),
    ...(isFiniteNumber(entry.simulatedSeconds) ? { simulatedSeconds: entry.simulatedSeconds } : {}),
    ...(isFiniteNumber(entry.wallTimeMs) ? { wallTimeMs: entry.wallTimeMs } : {}),
  };
}

const DISALLOWED_HISTORY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeHistoryDocument(raw, maxEntriesPerType) {
  if (!isRecord(raw) || !isRecord(raw.byType)) return emptyHistoryDocument();
  const byType = {};
  for (const type of Object.keys(raw.byType)) {
    if (DISALLOWED_HISTORY_KEYS.has(type)) continue;
    const rawList = raw.byType[type];
    if (!Array.isArray(rawList)) continue;
    const normalized = rawList
      .map(normalizeHistoryEntry)
      .filter((item) => item !== null && item.type === type);
    if (normalized.length > 0) {
      byType[type] = normalized.slice(-maxEntriesPerType);
    }
  }
  return { version: 1, byType };
}

export function selectReferenceTranslations(
  historyDoc,
  type,
  description,
  {
    scanLimit = DEFAULT_MAX_HISTORY_PER_TYPE,
    maxSimilar = DEFAULT_SIMILAR_REFERENCE_LIMIT,
    maxRecent = DEFAULT_RECENT_REFERENCE_LIMIT,
    minScore = DEFAULT_MIN_SIMILARITY_SCORE,
  } = {},
) {
  const entries = Array.isArray(historyDoc?.byType?.[type])
    ? historyDoc.byType[type].slice(-scanLimit)
    : [];
  if (entries.length === 0) {
    return { similar: [], recent: [] };
  }

  const scored = [];
  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx];
    const score = scoreDescriptionSimilarity(description, entry.description);
    if (score >= minScore) {
      scored.push({ entry, idx, score });
    }
  }
  scored.sort((a, b) => (b.score - a.score) || (b.idx - a.idx));

  const chosenIndices = new Set();
  const similar = [];
  for (const item of scored.slice(0, maxSimilar)) {
    chosenIndices.add(item.idx);
    similar.push({
      ...item.entry,
      similarity: Number(item.score.toFixed(3)),
    });
  }

  const recent = [];
  for (let idx = entries.length - 1; idx >= 0 && recent.length < maxRecent; idx -= 1) {
    if (chosenIndices.has(idx)) continue;
    recent.push({ ...entries[idx] });
  }
  recent.reverse();

  return { similar, recent };
}

export function createBodyTranslationStore(
  historyPath,
  { maxEntriesPerType = DEFAULT_MAX_HISTORY_PER_TYPE } = {},
) {
  if (!Number.isInteger(maxEntriesPerType) || maxEntriesPerType < 1) {
    throw new TypeError('maxEntriesPerType must be a positive integer');
  }
  let memoryDoc = emptyHistoryDocument();
  let writeQueue = Promise.resolve();

  function loadCurrentDoc() {
    if (!historyPath) return memoryDoc;
    if (!existsSync(historyPath)) return emptyHistoryDocument();
    try {
      const parsed = JSON.parse(readFileSync(historyPath, 'utf8'));
      return normalizeHistoryDocument(parsed, maxEntriesPerType);
    } catch {
      return emptyHistoryDocument();
    }
  }

  function saveDoc(doc) {
    if (!historyPath) {
      memoryDoc = doc;
      return;
    }
    const dir = dirname(historyPath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = join(dir, `.${basename(historyPath)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      writeFileSync(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      renameSync(tmpPath, historyPath);
    } catch (error) {
      rmSync(tmpPath, { force: true });
      throw error;
    }
  }

  async function withLock(fn) {
    const run = writeQueue.then(fn, fn);
    writeQueue = run.catch(() => {});
    return run;
  }

  return {
    historyPath,
    maxEntriesPerType,
    async getReferences(type, description, options = {}) {
      return withLock(() => selectReferenceTranslations(
        loadCurrentDoc(),
        type,
        description,
        { scanLimit: maxEntriesPerType, ...options },
      ));
    },
    async record(entry) {
      const normalized = normalizeHistoryEntry(entry);
      if (!normalized) return null;
      return withLock(() => {
        const doc = loadCurrentDoc();
        const current = Array.isArray(doc.byType[normalized.type]) ? doc.byType[normalized.type] : [];
        const updated = [...current, normalized].slice(-maxEntriesPerType);
        const nextDoc = {
          version: 1,
          byType: {
            ...doc.byType,
            [normalized.type]: updated,
          },
        };
        saveDoc(nextDoc);
        return nextDoc.byType[normalized.type].length;
      });
    },
  };
}

export function buildTranslatorToolSchema(allowedQuantitativeTypes) {
  const allowed = allowedQuantitativeTypes.length > 0
    ? [...allowedQuantitativeTypes]
    : ['eat', 'drink', 'exercise'];
  return {
    name: TRANSLATOR_TOOL_NAME,
    description: 'Submit 1 to 4 quantitative somatic action objects translated from the natural-language description.',
    parameters: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          description: 'Ordered list of 1 to 4 concrete physiological actions.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: allowed },
              volumeMl: { type: 'number', description: 'Intake volume in mL (> 0, required for eat/drink).' },
              energyKcal: { type: 'number', description: 'Intake energy in kcal (>= 0, required for eat, optional for drink).' },
              carbohydrateG: {
                type: 'number',
                description: 'Digestible carbohydrate in grams as glucose equivalents (>= 0; omit only if unknown).',
              },
              fatG: {
                type: 'number',
                description: 'Optional dietary long-chain fat in grams (>= 0; omit if unknown, zero only if known fat-free; never derive from kcal).',
              },
              mealKind: {
                type: 'string',
                enum: mealKinds,
                description: 'Required for eat: solid, liquid, or mixed.',
              },
              durationMin: {
                type: 'number',
                description: 'Duration in minutes (> 0 required for exercise/sex; > 0 optional for express_milk/breastfeed; >= 0 optional for eat/drink).',
              },
              exerciseKind: {
                type: 'string',
                enum: exerciseKinds,
                description: 'Optional for exercise: aerobic, resistance, mixed, or unspecified (unknown type; omit rather than guessing, never for sex).',
              },
              intensity: {
                type: 'number',
                description: 'Relative intensity in (0, 1] (required for exercise/sex; for sex this represents arousal/sensory stimulation intensity).',
              },
              exertion: {
                type: 'number',
                description: 'Optional whole-body skeletal-muscle exertion in [0, 1] for sex (0–0.08 for lying/solo stimulation or foreplay, 0.30–0.65 for active partnered intercourse).',
              },
              bilateral: {
                type: 'boolean',
                description: 'Optional for express_milk/breastfeed: true if expressing or nursing from both breasts.',
              },
            },
            required: ['type'],
            additionalProperties: false,
          },
        },
        tasteFeedback: {
          type: 'string',
          description: 'Optional only when eat or drink actions are included: short digit-free qualitative Chinese sensory/flavor/temperature/texture taste description. Omit for non-intake actions.',
        },
      },
      required: ['actions'],
      additionalProperties: false,
    },
  };
}

export function buildTranslatorSystemPrompt({
  nsfwSexualEnabled = false,
  nsfwLactationEnabled = false,
  allowedQuantitativeTypes = null,
} = {}) {
  // 段落可见性与 schema enum 同源：调用方给出已按模块装载过滤的类型清单时以它为准，
  // 否则回退纯开关口径（离线/测试场景没有 capabilities 可查）。
  const sexualVisible = Array.isArray(allowedQuantitativeTypes)
    ? allowedQuantitativeTypes.includes('sex')
    : nsfwSexualEnabled;
  const lactationVisible = Array.isArray(allowedQuantitativeTypes)
    ? allowedQuantitativeTypes.some((t) => t === 'express_milk' || t === 'breastfeed')
    : nsfwLactationEnabled;
  const lines = [
    '你是虚拟身体 Gateway 的“动作定量翻译官”。你的唯一职责是把自然语言身体动作描述精准翻译为客观生理参数，并通过调用 submit_translated_actions 工具提交。',
    '严禁直接回复正文或解释说明，必须调用 submit_translated_actions 一次。',
    '',
    '各动作类型与单位约定（全部仅填客观数值与枚举）：',
    '- eat：必填 volumeMl（> 0，食团总体积 mL）、energyKcal（>= 0，kcal）、mealKind（solid | liquid | mixed）；推荐填 carbohydrateG（>= 0，可消化葡萄糖当量克数 g）；可选 durationMin（>= 0，进食耗时 min，如一口约 0.5、加餐约 5、正餐约 15）。',
    '- drink：必填 volumeMl（> 0，mL）；纯水/无糖茶/黑咖啡等可设 energyKcal = 0 或省略，含糖/奶/酒饮品给出 energyKcal（>= 0）与 carbohydrateG（>= 0）；可选 durationMin（>= 0）。',
    '- eat / drink 可选 fatG（食物中膳食长链脂肪当量克数，>= 0）：只用明确成分或食物和份量足够可信的估值；不明就省略，确认不含脂肪才填 0。不从 kcal 反推，不额外增加 energyKcal。',
    '- exercise：必填 intensity（0 < intensity <= 1）与 durationMin（> 0，min）。可选 exerciseKind（aerobic | resistance | mixed | unspecified，分别代表有氧、抗阻力量、混合或无法判断；不明确就省略，不要臆测，sex 不填 exerciseKind）。强度参考：散步慢走 0.15–0.25，快走/家务 0.30–0.45，慢跑/中速骑行 0.50–0.65，高强度跑/HIIT 0.75–0.90，极限冲刺 0.95–1.0。',
  ];
  if (sexualVisible) {
    lines.push('- sex：必填 intensity（0 < intensity <= 1，代表局部/感官性刺激强度：温和 0.25–0.40、中等 0.45–0.65、剧烈 0.70–0.85）、durationMin（> 0，min）与 exertion（0 <= exertion <= 1，代表全身骨骼肌体力负荷：躺卧轻抚或单人轻柔自慰设 0–0.08，非插入伴侣爱抚设 0.08–0.20，主动伴侣性交设 0.30–0.65）。');
  }
  if (lactationVisible) {
    lines.push('- express_milk / breastfeed：可选 durationMin（0 < durationMin <= 120，单次吸奶/哺乳耗时 min，如简短 8–10、常规 15–20）与 bilateral（boolean，是否双侧）。');
  }
  lines.push(
    '',
    '常见份量锚点参考：',
    '- 一小口米饭 ≈ volumeMl: 25, energyKcal: 32, carbohydrateG: 7, mealKind: "solid", durationMin: 0.5',
    '- 一小碗米饭（~150 g 熟饭）≈ volumeMl: 180, energyKcal: 175, carbohydrateG: 40, mealKind: "solid", durationMin: 8',
    '- 一碗带汤牛肉面 ≈ volumeMl: 550, energyKcal: 520, carbohydrateG: 65, mealKind: "mixed", durationMin: 15',
    '- 一小口水/茶 ≈ volumeMl: 25, energyKcal: 0, durationMin: 0.2；一杯水 ≈ volumeMl: 220, energyKcal: 0, durationMin: 1',
    '- 半听/半瓶可乐（~165 mL）≈ volumeMl: 165, energyKcal: 70, carbohydrateG: 17.5, durationMin: 2',
    '',
    '一致性与拆分原则：',
    '1. 若提供了同身体“相似历史参考”或“近期连续参考”，在相同食物/习惯和连续指代（如“又吃了一口”“把剩下的喝完”）上保持量级与比例严格一致。',
    '2. 若单条吃喝描述里明显同时包含固体餐食和伴随饮品（如“吃了半碗饭，喝了两口可乐”），可拆为有序多条（如 eat + drink，最多 4 条）；单一动作不要无故拆分。',
    '3. 若调用方给出了 explicitConstraints（任何字段，包括显式 0 或仅 durationMin），输出须严格遵循。只有唯一一条摄入时可在 eat / drink 间改类，且不得用估计值替换调用方显式值；拆分时必须恰有一条与请求类型相同的摄入动作承接全部显式约束，不要分给配餐或重复分配，没有或有多条同类时会被拒绝并要求重译。',
    '4. 显式 mealKind 只适用于 eat：若调用方显式给了 mealKind 且请求类型为 drink，不要拆分，必须只返回一条 eat 并承接全部显式约束（无法返回 eat 则请求会被拒绝）；请求类型为 eat 时拆分仍须由唯一 eat 承接；若调用方未给 mealKind，转成 drink 时不要输出 mealKind。',
    '5. 仅当动作包含 eat 或 drink 时，顺手在顶层 tasteFeedback 给出一句简短纯定性、严禁包含任何阿拉伯或全角数字的中文味道与口感反馈（风味、酸甜苦辣咸鲜、冷热温度感、脆嫩滑腻与余味）；非吃喝动作不要填 tasteFeedback，也不要因味觉追加不存在的生理字段。',
  );
  return lines.join('\n');
}

export function buildTranslatorUserPrompt({
  type,
  description,
  explicitConstraints = {},
  similar = [],
  recent = [],
  retryError = null,
}) {
  const parts = [
    '请把以下身体动作描述翻译为定量动作参数，并立即调用 submit_translated_actions：',
    `当前请求动作类型：${type}`,
    `当前动作描述：${JSON.stringify(description)}`,
  ];
  if (Object.keys(explicitConstraints).length > 0) {
    parts.push(`调用方已明确的约束字段（须严格保持一致）：${JSON.stringify(explicitConstraints)}`);
  }
  if (similar.length > 0) {
    parts.push('同身体、同类型动作的相似历史参考（优先对齐估算口径）：');
    for (const ref of similar) {
      parts.push(`- 描述 ${JSON.stringify(ref.description)} (相似度 ${ref.similarity}) -> ${JSON.stringify(ref.actions)}`);
    }
  }
  if (recent.length > 0) {
    parts.push('同身体、同类型动作的最近连续记录（用于理解“又一口/剩下/继续”）：');
    for (const ref of recent) {
      parts.push(`- 描述 ${JSON.stringify(ref.description)} -> ${JSON.stringify(ref.actions)}`);
    }
  }
  if (isNonEmptyString(retryError)) {
    parts.push(`注意：上一次转换校验失败（${retryError}），请修正后严格按 schema 调用 submit_translated_actions。`);
  }
  return parts.join('\n');
}
