/*
 * 衣柜占槽派生器：从在穿实例即时推导「部位 × 穿着层」占用、跨槽冲突阻挡信息与
 * 各分区由内到外的穿着顺序。占用表不落库、随用随算；旧档里历史形成的冲突组合
 * 原样保留（本模块只读），新穿入由 organs/body-inputs/clothing.ts 在写前调用
 * wearConflicts 拦截。词表本身在 lib/wardrobe.js 随模板目录校验。
 */
import {
  GARMENT_ZONES,
  GARMENT_ACCESSORY_ZONES,
  WEAR_PART_VOCABULARY,
  garmentWaterZones,
  getGarmentTemplate,
} from './wardrobe.js';

// 细层内->外次序（跨部位统一）：内衣、贴身打底、泳装、薄上衣、主衣、中间保温、外套、罩饰；
// 头、足另有发饰、袜底、外袜、鞋。同序号并列时保持实例插入次序（稳定）。
export const WEAR_SUBLAYER_ORDER = Object.freeze({
  underwear: 10,
  base: 20,
  swimwear: 30,
  thin_top: 40,
  main: 50,
  mid_insulation: 60,
  outerwear: 70,
  overlay: 80,
  hairwear: 80,
  sockliner: 10,
  sock_outer: 20,
  shoes: 30,
});

export const WEAR_PART_LABELS = Object.freeze({
  upper: '上身',
  crotch: '胯',
  legs: '腿',
  waist: '腰',
  head: '头',
  feet: '足',
});

export const WEAR_LAYER_LABELS = Object.freeze({
  underwear: '内衣',
  base: '打底',
  swimwear: '泳装',
  thin_top: '薄上衣',
  main: '主衣',
  mid_insulation: '中间保温',
  outerwear: '外套',
  overlay: '罩饰',
  hairwear: '发饰',
  sockliner: '袜底',
  sock_outer: '外袜',
  shoes: '鞋',
});

// 七区皮肤分区与占槽部位的映射：排名时取与分区相连部位的细层。
// 腰罩饰近似腹/臀腿前片（围裙）。脚部占槽不推导小腿覆盖。
const ZONE_TO_PARTS = Object.freeze({
  chest: Object.freeze(['upper']),
  abdomen: Object.freeze(['upper', 'waist']),
  upperBack: Object.freeze(['upper']),
  lowerBack: Object.freeze(['upper']),
  shouldersArms: Object.freeze(['upper']),
  hipsThighs: Object.freeze(['crotch', 'legs', 'waist']),
  lowerLegs: Object.freeze(['legs']),
  head: Object.freeze(['head']),
  feet: Object.freeze(['feet']),
});

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function displayNameOf(template, instance) {
  if (isPlainRecord(instance) && typeof instance.label === 'string' && instance.label.trim()) {
    return instance.label.trim();
  }
  if (template && typeof template.shortName === 'string' && template.shortName.trim()) return template.shortName.trim();
  if (template && typeof template.name === 'string' && template.name.trim()) return template.name.trim();
  return isPlainRecord(instance) ? String(instance.instanceId ?? '衣物') : '衣物';
}

function slotRank(slot) {
  return WEAR_SUBLAYER_ORDER[slot?.layer] ?? 999;
}

function templateSlots(template) {
  return Array.isArray(template?.wearSlots) ? template.wearSlots : [];
}

/**
 * Rank of a garment within a zone stack: the finest (innermost) sublayer among its
 * wear slots attached to the parts touching that zone. Falls back to the garment's
 * innermost slot overall for edge combinations. Lower rank = closer to skin.
 */
export function rankInZone(template, zone) {
  const parts = ZONE_TO_PARTS[zone];
  const slots = templateSlots(template);
  let best = null;
  for (const slot of slots) {
    if (parts && parts.includes(slot.part)) {
      const rank = slotRank(slot);
      if (best === null || rank < best) best = rank;
    }
  }
  if (best !== null) return best;
  for (const slot of slots) {
    const rank = slotRank(slot);
    if (best === null || rank < best) best = rank;
  }
  return best ?? 999;
}

function wornEntries(wardrobe) {
  const entries = [];
  if (!isPlainRecord(wardrobe)) return entries;
  for (const instance of Object.values(wardrobe)) {
    if (!isPlainRecord(instance) || instance.location !== 'worn') continue;
    const template = getGarmentTemplate(instance.templateId);
    if (template) entries.push({ instance, template });
  }
  return entries;
}

const ZONES = [...GARMENT_ZONES, ...GARMENT_ACCESSORY_ZONES];

// 一轮内汗、雨、污染共用同一份穿着快照。稳定排序保留旧档同层的实例次序。
export function wornByZone(wardrobe, zones = ZONES) {
  const stacks = Object.fromEntries(zones.map(zone => [zone, []]));
  for (const { instance, template } of wornEntries(wardrobe)) {
    for (const zone of garmentWaterZones(template)) {
      if (!stacks[zone]) continue;
      stacks[zone].push({
        instanceId: instance.instanceId,
        templateId: template.templateId,
        name: displayNameOf(template, instance),
        wearSlots: templateSlots(template).map(({ part, layer }) => ({ part, layer })),
        rank: rankInZone(template, zone),
      });
    }
  }
  for (const stack of Object.values(stacks)) stack.sort((a, b) => a.rank - b.rank);
  return stacks;
}

export function wornInZone(wardrobe, zone) {
  return ZONES.includes(zone) ? wornByZone(wardrobe, [zone])[zone] : [];
}

export function formatWearSlotLabel(slot) {
  const part = WEAR_PART_LABELS[slot?.part] ?? String(slot?.part ?? '?');
  const layer = WEAR_LAYER_LABELS[slot?.layer] ?? String(slot?.layer ?? '?');
  return `${part}·${layer}位`;
}

/**
 * Occupancy conflict check for putting on a template, derived from instances already
 * `location === 'worn'` in the given wardrobe view. `exceptInstanceId` excludes one
 * instance (idempotent rewear of the same garment). Returns blockers carrying the
 * occupying instance id/name, the conflicting slots, and a localized message, e.g.
 * 「连体泳衣穿不上：泳裤占用了下身泳装位。」-style phrasing per slot.
 */
export function wearConflicts(wardrobe, templateId, exceptInstanceId = null) {
  const template = getGarmentTemplate(templateId);
  if (!template) {
    return { ok: false, templateFound: false, blockers: [] };
  }
  const slots = templateSlots(template);
  const blockers = [];
  for (const entry of wornEntries(wardrobe)) {
    if (exceptInstanceId !== null && entry.instance.instanceId === exceptInstanceId) continue;
    const occupied = templateSlots(entry.template);
    const hits = slots.filter(({ part, layer }) => occupied.some(slot => slot.part === part && slot.layer === layer));
    if (hits.length === 0) continue;
    const name = displayNameOf(entry.template, entry.instance);
    const wearer = displayNameOf(template, null);
    const slotText = hits.map((slot) => formatWearSlotLabel(slot)).join('、');
    blockers.push({
      instanceId: entry.instance.instanceId,
      templateId: entry.template.templateId,
      name,
      slots: hits,
      message: `${wearer}穿不上：${name}占用了${slotText}。`,
    });
  }
  return { ok: blockers.length === 0, templateFound: true, blockers };
}

export { WEAR_PART_VOCABULARY };
