/*
 * 衣柜观感投影（v0.1，role-facing）：把 clothing 部位状态投影为角色以看/摸/闻能获得的
 * 简短定性信息。所有感知阈值均为无量纲或克级 **design 工程假设**（无任何感官测量标定，
 * 见文件末 OBSERVATION_BANDS），不冒充人体感知评分。
 *
 * 投影规则（design 简化，非完整视线模型）：
 * - 收纳/待洗/晾晒的衣物：整体可翻看，内外两面都可看可摸，全部覆盖分区参与观察。
 * - 在穿衣物的视觉：只有某分区「最外层」的那件，其表面水湿/污渍在该区可见；被外层完全
 *   盖住的内层在穿着状态下看不出污迹与湿痕（不建模领口/下摆的掀开窥看）。
 * - 在穿衣物的触觉：分区「最内层」的含水以贴身湿黏感被皮肤觉察（contact:'skin'）；
 *   「最外层」可用手从外表面摸（contact:'surface'）；夹在中间的层在穿着时该分区摸不着。
 * - 嗅觉：异味是整件衣物的 0–1 design 代理，不分区；在穿且在所有分区都被覆盖的衣物
 *   气味衰减一档（隔着外层隐约可闻）；旧档缺污物账的实例 odor:null（未知）按
 *   「闻不出明显气味」处理，不声称干净。
 * - 水量方向不明（zoneWaterG 不记录内外面）：视觉一律以「浸到可见面」近似，触觉贴身侧
 *   以汗占比给出黏感，不反推水源、不暴露克数、清洁度标签、污物明细与时长账。
 *
 * 输出必须是纯 JSON-safe 对象：全部数值转为中文档位词，正文不携带数字；
 * text 字段是给模型的唯一文本来源，结构化字段只承载同一份定性信息。
 */
import {
  GARMENT_ZONES,
  GARMENT_ACCESSORY_ZONES,
  garmentWaterZones,
  getGarmentTemplate,
  getWardrobeTemplatesCatalog,
  totalWaterInZone,
} from './wardrobe.js';
import { WEAR_SUBLAYER_ORDER, formatWearSlotLabel, wearConflicts, wornByZone } from './wardrobe-slots.js';

// 感知档位阈值（design，无标定）：克数按分区含水总量，污渍按整件污物账。
export const OBSERVATION_BANDS = Object.freeze({
  dampG: 1.5,
  wetG: 6,
  soakedG: 15,
  dustyG: 0.25,
  veryDustyG: 1,
  stainedG: 0.15,
  heavyStainedG: 0.6,
  stickySweatG: 1.5,
  greasyG: 0.3,
  odorNone: 0.1,
  odorFaint: 0.35,
  odorNoticeable: 0.65,
});

export const OBSERVATION_ZONE_LABELS = Object.freeze({
  chest: '胸口',
  abdomen: '腹部',
  upperBack: '上背',
  lowerBack: '下背',
  shouldersArms: '肩臂',
  hipsThighs: '臀腿',
  lowerLegs: '小腿',
  head: '头部',
  feet: '脚部',
});

const ALL_ZONES = Object.freeze([...GARMENT_ZONES, ...GARMENT_ACCESSORY_ZONES]);

const LOCATION_LABELS = Object.freeze({
  worn: '穿着',
  stored: '柜中',
  laundry: '待洗',
  drying: '晾晒',
});

const CATEGORY_LABELS = Object.freeze({
  underwear: '内衣',
  hosiery: '袜类',
  swimwear: '泳装',
  top: '上衣',
  outerwear: '外套',
  bottom: '下装',
  dress: '连衣裙',
  accessory: '配件',
});

const WET_PHRASES = Object.freeze({
  damp: '有点潮',
  wet: '湿了一片',
  soaked: '湿透了',
});

const DUST_PHRASES = Object.freeze({
  dusty: '沾着层薄灰',
  veryDusty: '落了明显一层灰',
});

const STAIN_PHRASES = Object.freeze({
  stained: '有些渍痕',
  heavyStained: '渍痕明显',
});

const ODOR_LEVELS = Object.freeze(['none', 'faint', 'noticeable', 'strong']);

const ODOR_PHRASES = Object.freeze({
  none: '没有闻到什么特别的气味',
  faint: '一丝淡淡的气味',
  noticeable: '一股明显的气味',
  strong: '很重的气味',
});

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

const DIGIT_RE = /[\d０-９]/g;

function stripDigits(text) {
  return text.replace(DIGIT_RE, '').replace(/\s+/g, ' ').trim();
}

function templateDisplayName(template) {
  const candidate = typeof template?.shortName === 'string' && template.shortName.trim()
    ? template.shortName.trim()
    : (typeof template?.name === 'string' ? template.name.trim() : '');
  return stripDigits(candidate);
}

// 展示名解析：用户显式自起的标签原样保留；createGarmentInstance 自动拼出的默认标签
// （模板长名 + 实例 id 后缀，长名里往往带文献年份数字）不算用户起名，回落到
// 模板的去数字短名，保证投影文本整体无数字。
function displayNameOf(template, instance) {
  const label = isPlainRecord(instance) && typeof instance.label === 'string' ? instance.label.trim() : '';
  const instanceId = isPlainRecord(instance) ? String(instance.instanceId ?? '') : '';
  const autoLabel = template && typeof template.name === 'string' && instanceId !== ''
    ? `${template.name} (${instanceId})`
    : '';
  if (label !== '' && label !== autoLabel) return label;
  const fromTemplate = templateDisplayName(template);
  if (fromTemplate) return fromTemplate;
  return isPlainRecord(instance) ? String(instance.instanceId ?? '衣物') : '衣物';
}

function zoneWaterOf(instance, zone) {
  const raw = isPlainRecord(instance?.zoneWaterG?.[zone]) ? instance.zoneWaterG[zone] : null;
  return {
    sweatG: finiteNonNeg(raw?.sweatG),
    rinseG: finiteNonNeg(raw?.rinseG),
    otherG: finiteNonNeg(raw?.otherG),
  };
}

function zoneTotalG(instance, zone) {
  return totalWaterInZone(zoneWaterOf(instance, zone));
}

function wetLevelOf(totalG) {
  if (totalG >= OBSERVATION_BANDS.soakedG) return 'soaked';
  if (totalG >= OBSERVATION_BANDS.wetG) return 'wet';
  if (totalG >= OBSERVATION_BANDS.dampG) return 'damp';
  return null;
}

function soilOf(instance) {
  return isPlainRecord(instance?.soil) ? instance.soil : null;
}

function dustLevelOf(instance) {
  const soil = soilOf(instance);
  if (!soil) return null;
  const dust = finiteNonNeg(soil.dust);
  if (dust >= OBSERVATION_BANDS.veryDustyG) return 'veryDusty';
  if (dust >= OBSERVATION_BANDS.dustyG) return 'dusty';
  return null;
}

function stainLevelOf(instance) {
  const soil = soilOf(instance);
  if (!soil) return null;
  const body = finiteNonNeg(soil.sebum) + finiteNonNeg(soil.flakes) + finiteNonNeg(soil.sweatResidue);
  if (body >= OBSERVATION_BANDS.heavyStainedG) return 'heavyStained';
  if (body >= OBSERVATION_BANDS.stainedG) return 'stained';
  return null;
}

function slotPositionText(template) {
  const slots = Array.isArray(template?.wearSlots) ? template.wearSlots : [];
  const seen = new Set();
  const parts = [];
  for (const slot of slots) {
    const label = formatWearSlotLabel(slot);
    if (!seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  return parts.join('、');
}

function stackPosition(stacks, zone, instanceId) {
  const stack = stacks[zone] ?? [];
  const index = stack.findIndex((entry) => entry.instanceId === instanceId);
  if (index < 0) return null;
  return {
    index,
    count: stack.length,
    innermost: index === 0,
    outermost: index === stack.length - 1,
  };
}

function isWorn(item) {
  return item?.location === 'worn';
}

// 视觉：非在穿整体可看；在穿时某分区只有最外层可见。
function zoneVisible(item, template, stacks, zone) {
  if (!isWorn(item)) return true;
  const pos = stackPosition(stacks, zone, item.instanceId);
  return pos !== null && pos.outermost;
}

// 在穿时整件是否在所有覆盖分区都被盖住（用于气味衰减与「完全挡住」文案）。
function fullyCoveredWhileWorn(item, template, stacks) {
  if (!isWorn(item)) return false;
  let anyZone = false;
  for (const zone of garmentWaterZones(template)) {
    const pos = stackPosition(stacks, zone, item.instanceId);
    if (pos === null) continue;
    anyZone = true;
    if (pos.outermost) return false;
  }
  return anyZone;
}

function blockedByProjection(wardrobe, templateId) {
  const conflicts = wearConflicts(wardrobe, templateId);
  if (!conflicts.templateFound || conflicts.ok) return [];
  return conflicts.blockers.map((blocker) => {
    // 阻挡者展示名走观感投影自身的解析（去掉自动拼标签里的数字长名），
    // 不复用 wearConflicts 的原样标签。
    const instance = isPlainRecord(wardrobe) ? wardrobe[blocker.instanceId] : null;
    const template = instance ? getGarmentTemplate(instance.templateId) : null;
    return {
      instanceId: blocker.instanceId,
      name: template ? displayNameOf(template, instance) : String(blocker.instanceId),
    };
  });
}

function collectItems(clothing) {
  const wardrobe = isPlainRecord(clothing?.wardrobe) ? clothing.wardrobe : {};
  const items = [];
  for (const key of Object.keys(wardrobe)) {
    const instance = wardrobe[key];
    if (!isPlainRecord(instance) || typeof instance.instanceId !== 'string') continue;
    const template = getGarmentTemplate(instance.templateId);
    if (!template) continue;
    items.push({ instance, template });
  }
  return { wardrobe, items };
}

function innernessRank(template) {
  let best = 999;
  for (const slot of Array.isArray(template?.wearSlots) ? template.wearSlots : []) {
    const rank = WEAR_SUBLAYER_ORDER[slot.layer] ?? 999;
    if (rank < best) best = rank;
  }
  return best;
}

function validateActionShape(action) {
  if (!isPlainRecord(action)) throw new Error('动作格式不对');
  const op = action.op;
  if (!['inspect', 'look', 'touch', 'smell'].includes(op)) {
    throw new Error('op 只能是 inspect、look、touch 或 smell');
  }
  return op;
}

function validateZone(action) {
  if (!Object.hasOwn(action, 'zone') || action.zone === undefined || action.zone === null) return null;
  if (typeof action.zone !== 'string' || !ALL_ZONES.includes(action.zone)) {
    throw new Error('zone 不是有效的身体分区');
  }
  return action.zone;
}

function requireInstance(clothing, action) {
  if (typeof action.instanceId !== 'string' || !action.instanceId.trim()) {
    throw new Error('需要指定 instanceId');
  }
  const wardrobe = isPlainRecord(clothing?.wardrobe) ? clothing.wardrobe : {};
  const instanceId = action.instanceId.trim();
  const instance = wardrobe[instanceId];
  const template = isPlainRecord(instance) ? getGarmentTemplate(instance.templateId) : null;
  if (!instance || !template) {
    throw new Error('衣柜里找不到这件衣物');
  }
  return { instanceId, instance, template };
}

function zoneLabel(zone) {
  return OBSERVATION_ZONE_LABELS[zone] ?? zone;
}

// ---------- inspect ----------

function inspectItems(items) {
  const worn = items.filter((entry) => isWorn(entry.instance));
  const rest = items.filter((entry) => !isWorn(entry.instance));
  worn.sort((a, b) => innernessRank(a.template) - innernessRank(b.template));
  const order = { stored: 0, laundry: 1, drying: 2 };
  rest.sort((a, b) => (order[a.instance.location] ?? 3) - (order[b.instance.location] ?? 3));
  return [...worn, ...rest];
}

function buildInspectText(itemEntries) {
  if (itemEntries.length === 0) return '衣柜里空空的，什么也没有。';
  const wornEntries = itemEntries.filter((entry) => isWorn(entry.instance));
  const storedEntries = itemEntries.filter((entry) => entry.instance.location === 'stored');
  const laundryEntries = itemEntries.filter((entry) => entry.instance.location === 'laundry');
  const dryingEntries = itemEntries.filter((entry) => entry.instance.location === 'drying');
  const sentences = [];
  if (wornEntries.length > 0) {
    sentences.push(`身上穿着${wornEntries.map((entry) => entry.name).join('、')}`);
  } else {
    sentences.push('身上没有穿衣');
  }
  const parts = [];
  if (storedEntries.length > 0) parts.push(`柜里收着${storedEntries.map((entry) => entry.name).join('、')}`);
  if (laundryEntries.length > 0) parts.push(`待洗的有${laundryEntries.map((entry) => entry.name).join('、')}`);
  if (dryingEntries.length > 0) parts.push(`晾着${dryingEntries.map((entry) => entry.name).join('、')}`);
  if (parts.length > 0) sentences.push(parts.join('；'));
  return `${sentences.join('。')}。`;
}

function observeInspect(clothing, action) {
  const { wardrobe, items } = collectItems(clothing);
  const ordered = inspectItems(items);
  const byTemplate = new Map();
  const blockers = id => {
    if (!byTemplate.has(id)) byTemplate.set(id, blockedByProjection(wardrobe, id));
    return byTemplate.get(id);
  };
  const entries = ordered.map(({ instance, template }) => {
    const entry = {
      instanceId: instance.instanceId,
      name: displayNameOf(template, instance),
      location: LOCATION_LABELS[instance.location] ?? '柜中',
    };
    if (isWorn(instance)) {
      entry.position = slotPositionText(template);
    } else {
      const blockedBy = blockers(template.templateId);
      if (blockedBy.length > 0) entry.blockedBy = blockedBy;
    }
    return entry;
  });

  const result = {
    status: 'inspected',
    op: 'inspect',
    items: entries,
    text: buildInspectText(ordered.map(({ instance }, i) => ({ instance, name: entries[i].name }))),
  };

  if (action.includeCatalog === true) {
    const catalog = getWardrobeTemplatesCatalog();
    result.catalog = catalog.templates.map((tpl) => {
      const blockedBy = blockers(tpl.templateId);
      const entry = {
        templateId: tpl.templateId,
        name: templateDisplayName(tpl),
        category: CATEGORY_LABELS[tpl.category] ?? String(tpl.category ?? ''),
        position: slotPositionText(tpl),
        wearableNow: blockedBy.length === 0,
      };
      if (blockedBy.length > 0) entry.blockedBy = blockedBy;
      return entry;
    });
  }
  return result;
}

// ---------- look ----------

function visualCues(instance, template, stacks, zone) {
  const visible = zoneVisible(instance, template, stacks, zone);
  if (!visible) return { zone, visible: false, wetLevel: null };
  return { zone, visible: true, wetLevel: wetLevelOf(zoneTotalG(instance, zone)) };
}

function lookAtSingle(clothing, action) {
  const { wardrobe } = collectItems(clothing);
  const { instanceId, instance, template } = requireInstance(clothing, action);
  const zone = validateZone(action);
  const stacks = wornByZone(wardrobe);
  const zones = garmentWaterZones(template);
  if (zone !== null && !zones.includes(zone)) {
    throw new Error('这件衣物不覆盖这个分区');
  }
  const targetZones = zone !== null ? [zone] : zones;
  const zoneEntries = targetZones.map((z) => {
    const cue = visualCues(instance, template, stacks, z);
    return { zone: cue.zone, zoneLabel: zoneLabel(cue.zone), wetLevel: cue.wetLevel, visible: cue.visible };
  });

  const anyVisibleZone = zoneEntries.some((entry) => entry.visible);
  // 污渍与灰尘是整件账：非在穿翻看可见；在穿时只要任一区外露即按可见处理（design 简化）。
  const showSoil = !isWorn(instance) || anyVisibleZone;
  const stainLevel = showSoil ? stainLevelOf(instance) : null;
  const dustLevel = showSoil ? dustLevelOf(instance) : null;

  const phrases = [];
  const wetZones = zoneEntries.filter((entry) => entry.wetLevel !== null);
  for (const entry of wetZones.slice(0, 3)) {
    phrases.push(`${entry.zoneLabel}${WET_PHRASES[entry.wetLevel]}`);
  }
  if (wetZones.length > 3) phrases.push('别处也带着湿意');
  if (dustLevel) phrases.push(DUST_PHRASES[dustLevel]);
  if (stainLevel) phrases.push(STAIN_PHRASES[stainLevel]);

  const name = displayNameOf(template, instance);
  const locationText = LOCATION_LABELS[instance.location] ?? '柜中';
  let text;
  if (isWorn(instance) && !anyVisibleZone) {
    text = `${name}正穿在身上，被外层衣物挡着，看不出什么。`;
  } else if (phrases.length === 0) {
    text = `${name}（${locationText}）看不出什么特别的痕迹。`;
  } else {
    text = `${name}（${locationText}）：${phrases.join('，')}。`;
  }

  return {
    status: 'observed',
    op: 'look',
    instanceId,
    name,
    location: locationText,
    zones: zoneEntries,
    stainLevel,
    dustLevel,
    text,
  };
}

function lookOpenView(clothing) {
  const { items } = collectItems(clothing);
  const unworn = items.filter((entry) => !isWorn(entry.instance));
  const order = { stored: 0, laundry: 1, drying: 2 };
  unworn.sort((a, b) => (order[a.instance.location] ?? 3) - (order[b.instance.location] ?? 3));
  const entries = unworn.map(({ instance, template }) => {
    const cues = [];
    for (const zone of garmentWaterZones(template)) {
      const level = wetLevelOf(zoneTotalG(instance, zone));
      if (level !== null && cues.filter((cue) => cue.includes('湿') || cue.includes('潮')).length === 0) {
        cues.push(`${zoneLabel(zone)}${WET_PHRASES[level]}`);
      }
    }
    const dust = dustLevelOf(instance);
    const stain = stainLevelOf(instance);
    if (dust) cues.push(DUST_PHRASES[dust]);
    if (stain) cues.push(STAIN_PHRASES[stain]);
    return {
      instanceId: instance.instanceId,
      name: displayNameOf(template, instance),
      location: LOCATION_LABELS[instance.location] ?? '柜中',
      cues,
    };
  });

  let text;
  if (entries.length === 0) {
    text = '衣柜里空空的，没有收纳的衣物。';
  } else {
    const describe = entries.map((entry) => {
      const suffix = entry.cues.length > 0 ? `（${entry.cues.join('，')}）` : '';
      return `${entry.name}${suffix}`;
    });
    text = `翻开的衣物里有${describe.join('、')}。`;
  }
  return {
    status: 'observed',
    op: 'look',
    items: entries,
    text,
  };
}

// ---------- touch ----------

function touchZoneEntry(instance, template, stacks, zone) {
  const label = zoneLabel(zone);
  const water = zoneWaterOf(instance, zone);
  const total = water.sweatG + water.rinseG + water.otherG;
  const dampness = wetLevelOf(total);
  const sticky = total >= OBSERVATION_BANDS.dampG
    && water.sweatG >= OBSERVATION_BANDS.stickySweatG
    && water.sweatG >= water.rinseG + water.otherG;
  const soil = soilOf(instance);
  const greasy = soil !== null
    && finiteNonNeg(soil.sebum) + finiteNonNeg(soil.flakes) >= OBSERVATION_BANDS.greasyG;

  if (!isWorn(instance)) {
    return {
      zone,
      zoneLabel: label,
      contact: null,
      dampness,
      sticky: dampness === null ? null : sticky,
      greasy: greasy || null,
    };
  }
  const pos = stackPosition(stacks, zone, instance.instanceId);
  if (pos === null || (!pos.innermost && !pos.outermost)) {
    // 中间层：穿着时该区既摸不着外表面也贴不到皮肤。
    return { zone, zoneLabel: label, contact: null, dampness: null, sticky: null, greasy: null };
  }
  const contact = pos.innermost && pos.outermost ? 'both' : (pos.innermost ? 'skin' : 'surface');
  const touchesSkin = contact === 'skin' || contact === 'both';
  return {
    zone,
    zoneLabel: label,
    contact,
    dampness,
    sticky: dampness === null ? null : sticky,
    greasy: touchesSkin ? (greasy || null) : null,
  };
}

function observeTouch(clothing, action) {
  const { wardrobe } = collectItems(clothing);
  const { instanceId, instance, template } = requireInstance(clothing, action);
  const zone = validateZone(action);
  const zones = garmentWaterZones(template);
  if (zone !== null && !zones.includes(zone)) {
    throw new Error('这件衣物不覆盖这个分区');
  }
  const stacks = wornByZone(wardrobe);
  const targetZones = zone !== null ? [zone] : zones;
  const sensations = targetZones.map((z) => touchZoneEntry(instance, template, stacks, z));

  const name = displayNameOf(template, instance);
  const phrases = [];
  for (const entry of sensations) {
    if (entry.dampness === null && !entry.greasy) continue;
    const bits = [];
    if (entry.dampness !== null) {
      if (entry.contact === 'skin' || entry.contact === 'both') {
        bits.push(`${entry.zoneLabel}内侧${entry.dampness === 'damp' ? '潮乎乎地' : '湿湿地'}贴在皮肤上`);
      } else if (entry.contact === 'surface') {
        bits.push(`${entry.zoneLabel}表面摸着${WET_PHRASES[entry.dampness]}`);
      } else {
        bits.push(`${entry.zoneLabel}摸起来${WET_PHRASES[entry.dampness]}`);
      }
      if (entry.sticky === true) {
        bits.push(entry.contact === 'skin' || entry.contact === 'both' ? '带着汗的黏意' : '有点黏手');
      }
    }
    if (entry.greasy === true) bits.push(`${entry.zoneLabel}摸着有点发腻`);
    if (bits.length > 0) phrases.push(bits.join('，'));
    if (phrases.length >= 3) break;
  }
  let text;
  if (phrases.length === 0) {
    const untouchable = isWorn(instance) && sensations.every((entry) => entry.contact === null);
    if (untouchable) {
      text = `${name}正穿在身上，隔着里外层的衣物，摸不到它的布料。`;
    } else {
      text = `摸了摸${name}，布料干爽，没有特别的感觉。`;
    }
  } else {
    text = `摸了摸${name}：${phrases.join('；')}。`;
  }
  return {
    status: 'observed',
    op: 'touch',
    instanceId,
    name,
    sensations,
    text,
  };
}

// ---------- smell ----------

function odorLevelOf(instance) {
  const odor = typeof instance?.odor === 'number' && Number.isFinite(instance.odor) ? instance.odor : 0;
  if (odor > OBSERVATION_BANDS.odorNoticeable) return 'strong';
  if (odor > OBSERVATION_BANDS.odorFaint) return 'noticeable';
  if (odor > OBSERVATION_BANDS.odorNone) return 'faint';
  return 'none';
}

function odorNotes(instance) {
  const notes = [];
  const soil = soilOf(instance);
  if (soil) {
    const sweatish = finiteNonNeg(soil.sweatResidue) + finiteNonNeg(soil.sebum) + finiteNonNeg(soil.flakes);
    const dust = finiteNonNeg(soil.dust);
    if (dust >= OBSERVATION_BANDS.dustyG && dust > sweatish) {
      notes.push('土腥味');
    } else if (sweatish >= OBSERVATION_BANDS.stainedG) {
      notes.push('汗味');
    }
  }
  return notes;
}

function observeSmell(clothing, action) {
  const { wardrobe } = collectItems(clothing);
  const { instanceId, instance, template } = requireInstance(clothing, action);
  const zone = validateZone(action);
  const zones = garmentWaterZones(template);
  if (zone !== null && !zones.includes(zone)) {
    throw new Error('这件衣物不覆盖这个分区');
  }
  const stacks = wornByZone(wardrobe);
  let level = odorLevelOf(instance);
  // 在穿且被外层完全盖住：气味衰减一档（design）。
  const covered = fullyCoveredWhileWorn(instance, template, stacks);
  if (covered) {
    const index = ODOR_LEVELS.indexOf(level);
    level = ODOR_LEVELS[Math.max(0, index - 1)];
  }

  const notes = level === 'none' ? [] : odorNotes(instance);
  const name = displayNameOf(template, instance);
  let text;
  if (level === 'none') {
    text = `凑近闻了闻${name}，没有闻到什么特别的气味。`;
  } else {
    const noteText = notes.length > 0 ? `，像是${notes.join('和')}` : '';
    const coveredText = covered ? '，隔着外层的衣物若隐若现' : '';
    text = `凑近闻了闻${name}，${ODOR_PHRASES[level]}${noteText}${coveredText}。`;
  }
  return {
    status: 'observed',
    op: 'smell',
    instanceId,
    name,
    odorLevel: level,
    notes,
    text,
  };
}

/**
 * 角色观感投影。`clothing` 是 clothing 部位状态（含 wardrobe），`action` 形如
 * { op: 'inspect'|'look'|'touch'|'smell', instanceId?, zone?, includeCatalog? }。
 * 返回纯 JSON-safe 的定性投影；输入非法时抛 Error（简短中文）。不修改输入状态。
 */
export function observeWardrobe(clothing, action) {
  const op = validateActionShape(action);
  if (!isPlainRecord(clothing)) throw new Error('衣物状态格式不对');

  if (op === 'inspect') return observeInspect(clothing, action);
  if (op === 'look') {
    if (typeof action.instanceId === 'string' && action.instanceId.trim()) {
      return lookAtSingle(clothing, action);
    }
    return lookOpenView(clothing);
  }
  if (op === 'touch') return observeTouch(clothing, action);
  return observeSmell(clothing, action);
}
