import { readFileSync } from 'node:fs';

const TEMPLATES_URL = new URL('./wardrobe-templates.json', import.meta.url);

export const GARMENT_LAYERS = Object.freeze(['base', 'mid', 'outer']);
export const GARMENT_THICKNESSES = Object.freeze(['thin', 'medium', 'thick']);
export const GARMENT_ZONES = Object.freeze([
  'chest',
  'abdomen',
  'upperBack',
  'lowerBack',
  'shouldersArms',
  'hipsThighs',
  'lowerLegs',
]);
export const GARMENT_LOCATIONS = Object.freeze(['stored', 'worn', 'laundry', 'drying']);
export const GARMENT_DRYING_CONTEXTS = Object.freeze(['indoor', 'outdoor_sheltered', 'outdoor_exposed']);
export const GARMENT_DRYING_RATE_STATUSES = Object.freeze([
  'not_drying',
  'explicit_design_rate',
  'uncalibrated_unknown',
  'paused_rain_exposure',
]);
export const GARMENT_CLEANLINESS = Object.freeze([
  'clean',
  'worn_clean',
  'sweaty',
  'soiled',
  'washed_wet',
]);

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPositiveFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function validateSpecField(spec, label) {
  if (!isPlainRecord(spec)) throw new Error(`${label} must be a plain object`);
  if (!['prior', 'design', 'unknown'].includes(spec.status)) {
    throw new Error(`${label}.status must be prior, design, or unknown`);
  }
  if (spec.status === 'unknown') {
    if (spec.value !== null) {
      throw new Error(`${label} with status "unknown" must have value null (never 0)`);
    }
  } else if (!isPositiveFinite(spec.value)) {
    throw new Error(`${label} with status "${spec.status}" must have positive finite value`);
  }
}

function loadTemplatesCatalog() {
  const raw = JSON.parse(readFileSync(TEMPLATES_URL, 'utf8'));
  if (!isPlainRecord(raw) || raw.schemaVersion !== 1 || typeof raw.catalogVersion !== 'string') {
    throw new Error('wardrobe-templates.json must have schemaVersion 1 and catalogVersion');
  }
  if (!Array.isArray(raw.templates)) {
    throw new Error('wardrobe-templates.json must define templates array');
  }
  const byId = new Map();
  for (const tpl of raw.templates) {
    if (!isPlainRecord(tpl) || typeof tpl.templateId !== 'string' || !tpl.templateId) {
      throw new Error('Each garment template must have a non-empty templateId');
    }
    if (byId.has(tpl.templateId)) {
      throw new Error(`Duplicate garment templateId "${tpl.templateId}"`);
    }
    if (!GARMENT_LAYERS.includes(tpl.layer)) {
      throw new Error(`Template "${tpl.templateId}" has invalid layer "${tpl.layer}"`);
    }
    if (!GARMENT_THICKNESSES.includes(tpl.thickness)) {
      throw new Error(`Template "${tpl.templateId}" has invalid thickness "${tpl.thickness}"`);
    }
    if (!Array.isArray(tpl.materials) || tpl.materials.length === 0) {
      throw new Error(`Template "${tpl.templateId}" must declare materials array`);
    }
    const ratioSum = tpl.materials.reduce((acc, m) => acc + (typeof m?.ratio === 'number' ? m.ratio : NaN), 0);
    if (!Number.isFinite(ratioSum) || Math.abs(ratioSum - 1) > 1e-6) {
      throw new Error(`Template "${tpl.templateId}" material ratios must sum to 1`);
    }
    if (!Array.isArray(tpl.coveredZones) || tpl.coveredZones.length === 0
      || tpl.coveredZones.some((z) => !GARMENT_ZONES.includes(z))) {
      throw new Error(`Template "${tpl.templateId}" has invalid coveredZones`);
    }
    validateSpecField(tpl.fabricSpecs?.massPerAreaGPerM2, `${tpl.templateId}.massPerAreaGPerM2`);
    validateSpecField(tpl.fabricSpecs?.saturationCapacityGPerM2, `${tpl.templateId}.saturationCapacityGPerM2`);
    validateSpecField(tpl.fabricSpecs?.garmentAreaM2, `${tpl.templateId}.garmentAreaM2`);
    byId.set(tpl.templateId, deepFreeze(structuredClone(tpl)));
  }
  return {
    schemaVersion: raw.schemaVersion,
    catalogVersion: raw.catalogVersion,
    note: raw.note ?? '',
    templates: deepFreeze(Array.from(byId.values())),
    byId,
  };
}

const CATALOG = loadTemplatesCatalog();

export const WARDROBE_CATALOG_VERSION = CATALOG.catalogVersion;

export const EVERYDAY_STARTER_WARDROBE = deepFreeze([
  {
    instanceId: 'starter-cotton-tshirt',
    templateId: 'cotton_tshirt_raccuglia2018',
    label: '日常纯棉 T 恤',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'starter-polyester-shirt',
    templateId: 'polyester_sport_shirt_raccuglia2018',
    label: '日常涤纶运动衫',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'starter-blend-long-sleeve',
    templateId: 'blend_long_sleeve_uncalibrated',
    label: '日常混纺长袖',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'starter-hoodie',
    templateId: 'hoodie_uncalibrated',
    label: '日常连帽卫衣',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'starter-denim-jeans',
    templateId: 'denim_jeans_uncalibrated',
    label: '日常牛仔长裤',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'starter-athletic-shorts',
    templateId: 'athletic_shorts_uncalibrated',
    label: '日常运动短裤',
    location: 'stored',
    cleanliness: 'clean',
  },
]);

export const FEMININE_EVERYDAY_WARDROBE = deepFreeze([
  {
    instanceId: 'everyday-blouse',
    templateId: 'blouse_shirt_uncalibrated',
    label: '日常衬衫式女式上衣',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'everyday-cardigan',
    templateId: 'knit_cardigan_uncalibrated',
    label: '日常针织开衫',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'everyday-aline-skirt',
    templateId: 'aline_skirt_uncalibrated',
    label: '日常A字半裙',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'everyday-dress',
    templateId: 'one_piece_dress_uncalibrated',
    label: '日常连衣裙',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'everyday-tights',
    templateId: 'tights_uncalibrated',
    label: '日常连裤袜',
    location: 'stored',
    cleanliness: 'clean',
  },
  {
    instanceId: 'everyday-nightgown',
    templateId: 'nightgown_uncalibrated',
    label: '日常睡裙',
    location: 'stored',
    cleanliness: 'clean',
  },
]);

export const LEGACY_THERMAL_LAYER_DISPLAY = Object.freeze({
  tshirt: Object.freeze({ layer: 'base', displayName: '短袖内层' }),
  jacket: Object.freeze({ layer: 'outer', displayName: '外套' }),
});

const DIGIT_RE = /[\d０-９]/g;

export function getStarterWardrobeSpec() {
  return EVERYDAY_STARTER_WARDROBE;
}

export function getWardrobePackSpec(pack = 'starter') {
  if (pack === 'feminine') return FEMININE_EVERYDAY_WARDROBE;
  if (pack === 'all') return deepFreeze([...EVERYDAY_STARTER_WARDROBE, ...FEMININE_EVERYDAY_WARDROBE]);
  return EVERYDAY_STARTER_WARDROBE;
}

export function buildStarterWardrobeAction(pack = 'starter') {
  if (pack === 'feminine' || pack === 'all') {
    return { type: 'wardrobe', op: 'seed_starter', pack };
  }
  return { type: 'wardrobe', op: 'seed_starter' };
}

function resolveTemplateShortName(template) {
  const candidate = typeof template?.shortName === 'string' && template.shortName.trim() !== ''
    ? template.shortName.trim()
    : (typeof template?.name === 'string' ? template.name.trim() : '');
  return candidate.replace(DIGIT_RE, '').replace(/\s+/g, ' ').trim();
}

/**
 * Resolve concise, digit-free local-language names of currently worn items only
 * (`location === 'worn'` plus uncovered legacy `wornLayerIds`), ordered by layer
 * (`base` -> `mid` -> `outer`) and deduplicated across same-name instances and
 * legacy thermal layer proxies. Returns `[]` when nothing is worn (never fabricates).
 */
export function resolveCurrentlyWornDisplayNames({ wornLayerIds = [], wardrobe = null } = {}) {
  const UPPER_ZONES = new Set(['chest', 'abdomen', 'upperBack', 'lowerBack', 'shouldersArms']);
  const buckets = {
    base: { upper: [], lower: [] },
    mid: { upper: [], lower: [] },
    outer: { upper: [], lower: [] },
  };
  const coveredThermalLayerIds = new Set();

  if (isPlainRecord(wardrobe)) {
    for (const item of Object.values(wardrobe)) {
      if (!isPlainRecord(item) || item.location !== 'worn') continue;
      const tpl = getGarmentTemplate(item.templateId);
      if (!tpl) continue;
      if (typeof tpl.thermalLayerId === 'string' && tpl.thermalLayerId) {
        coveredThermalLayerIds.add(tpl.thermalLayerId);
      }
      const displayName = resolveTemplateShortName(tpl);
      if (displayName) {
        const bucket = buckets[tpl.layer] ?? buckets.base;
        const coversUpper = tpl.coveredZones.some((z) => UPPER_ZONES.has(z));
        (coversUpper ? bucket.upper : bucket.lower).push(displayName);
      }
    }
  }

  if (Array.isArray(wornLayerIds)) {
    for (const layerId of wornLayerIds) {
      if (typeof layerId !== 'string' || coveredThermalLayerIds.has(layerId)) continue;
      const legacy = LEGACY_THERMAL_LAYER_DISPLAY[layerId];
      if (!legacy) continue;
      buckets[legacy.layer].upper.push(legacy.displayName);
    }
  }

  const seen = new Set();
  const ordered = [];
  for (const layer of GARMENT_LAYERS) {
    for (const name of [...buckets[layer].upper, ...buckets[layer].lower]) {
      if (seen.has(name)) continue;
      seen.add(name);
      ordered.push(name);
    }
  }
  return ordered;
}

export function getWardrobeTemplatesCatalog() {
  return {
    schemaVersion: CATALOG.schemaVersion,
    catalogVersion: CATALOG.catalogVersion,
    note: CATALOG.note,
    templates: CATALOG.templates,
  };
}

export function getGarmentTemplate(templateId) {
  if (typeof templateId !== 'string' || !templateId) return null;
  return CATALOG.byId.get(templateId) ?? null;
}

export function createEmptyZoneWater() {
  return { sweatG: 0, rinseG: 0, otherG: 0 };
}

export function cloneZoneWater(raw) {
  return {
    sweatG: isNonNegativeFinite(raw?.sweatG) ? raw.sweatG : 0,
    rinseG: isNonNegativeFinite(raw?.rinseG) ? raw.rinseG : 0,
    otherG: isNonNegativeFinite(raw?.otherG) ? raw.otherG : 0,
  };
}

export function totalWaterInZone(zoneWater) {
  if (!zoneWater) return 0;
  return (isNonNegativeFinite(zoneWater.sweatG) ? zoneWater.sweatG : 0)
    + (isNonNegativeFinite(zoneWater.rinseG) ? zoneWater.rinseG : 0)
    + (isNonNegativeFinite(zoneWater.otherG) ? zoneWater.otherG : 0);
}

export function createGarmentInstance({
  instanceId,
  templateId,
  label,
  location = 'stored',
  cleanliness = 'clean',
  dryingContext = null,
}) {
  if (typeof instanceId !== 'string' || !instanceId.trim() || ['__proto__', 'constructor', 'prototype'].includes(instanceId)) {
    throw new Error('instanceId must be a safe non-empty string');
  }
  const template = getGarmentTemplate(templateId);
  if (!template) {
    throw new Error(`Unknown garment templateId "${String(templateId)}"`);
  }
  if (!GARMENT_LOCATIONS.includes(location)) {
    throw new Error(`Invalid garment location "${String(location)}"`);
  }
  if (!GARMENT_CLEANLINESS.includes(cleanliness)) {
    throw new Error(`Invalid garment cleanliness "${String(cleanliness)}"`);
  }
  const validDryingContext = location === 'drying' && GARMENT_DRYING_CONTEXTS.includes(dryingContext)
    ? dryingContext
    : null;
  const zoneWaterG = {};
  for (const zone of template.coveredZones) {
    zoneWaterG[zone] = createEmptyZoneWater();
  }
  return {
    instanceId: instanceId.trim(),
    templateId: template.templateId,
    label: typeof label === 'string' && label.trim() ? label.trim() : `${template.name} (${instanceId.trim()})`,
    location,
    cleanliness,
    dryingContext: validDryingContext,
    dryingRateStatus: 'not_drying',
    wetDurationMin: 0,
    sweatyWetDurationMin: 0,
    rinseWetDurationMin: 0,
    zoneWaterG,
    odor: null,
  };
}

export function normalizeGarmentInstance(raw) {
  if (!isPlainRecord(raw)) return null;
  const template = getGarmentTemplate(raw.templateId);
  if (!template || typeof raw.instanceId !== 'string' || !raw.instanceId.trim()) return null;
  const location = GARMENT_LOCATIONS.includes(raw.location) ? raw.location : 'stored';
  const cleanliness = GARMENT_CLEANLINESS.includes(raw.cleanliness) ? raw.cleanliness : 'clean';
  const dryingContext = location === 'drying' && GARMENT_DRYING_CONTEXTS.includes(raw.dryingContext)
    ? raw.dryingContext
    : null;
  const dryingRateStatus = GARMENT_DRYING_RATE_STATUSES.includes(raw.dryingRateStatus)
    ? raw.dryingRateStatus
    : 'not_drying';
  const zoneWaterG = {};
  for (const zone of template.coveredZones) {
    zoneWaterG[zone] = cloneZoneWater(raw.zoneWaterG?.[zone]);
  }
  return {
    instanceId: raw.instanceId.trim(),
    templateId: template.templateId,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : template.name,
    location,
    cleanliness,
    dryingContext,
    dryingRateStatus,
    wetDurationMin: isNonNegativeFinite(raw.wetDurationMin) ? raw.wetDurationMin : 0,
    sweatyWetDurationMin: isNonNegativeFinite(raw.sweatyWetDurationMin) ? raw.sweatyWetDurationMin : 0,
    rinseWetDurationMin: isNonNegativeFinite(raw.rinseWetDurationMin) ? raw.rinseWetDurationMin : 0,
    zoneWaterG,
    odor: null,
  };
}

export function summarizeGarmentInstance(instance) {
  const template = getGarmentTemplate(instance?.templateId);
  if (!template) return null;
  let sweatG = 0;
  let rinseG = 0;
  let otherG = 0;
  const zones = {};
  for (const zone of template.coveredZones) {
    const z = cloneZoneWater(instance.zoneWaterG?.[zone]);
    const totalG = totalWaterInZone(z);
    sweatG += z.sweatG;
    rinseG += z.rinseG;
    otherG += z.otherG;
    zones[zone] = { ...z, totalG };
  }
  return {
    instanceId: instance.instanceId,
    templateId: instance.templateId,
    label: instance.label,
    layer: template.layer,
    thermalLayerId: template.thermalLayerId,
    location: instance.location,
    cleanliness: instance.cleanliness,
    dryingContext: GARMENT_DRYING_CONTEXTS.includes(instance.dryingContext) ? instance.dryingContext : null,
    dryingRateStatus: GARMENT_DRYING_RATE_STATUSES.includes(instance.dryingRateStatus) ? instance.dryingRateStatus : 'not_drying',
    wetDurationMin: isNonNegativeFinite(instance.wetDurationMin) ? instance.wetDurationMin : 0,
    sweatyWetDurationMin: isNonNegativeFinite(instance.sweatyWetDurationMin) ? instance.sweatyWetDurationMin : 0,
    rinseWetDurationMin: isNonNegativeFinite(instance.rinseWetDurationMin) ? instance.rinseWetDurationMin : 0,
    totalSweatG: sweatG,
    totalRinseG: rinseG,
    totalOtherG: otherG,
    totalWaterG: sweatG + rinseG + otherG,
    zones,
    odor: null,
  };
}

export function summarizeWardrobe(wardrobe) {
  if (!isPlainRecord(wardrobe)) return [];
  const list = [];
  for (const key of Object.keys(wardrobe)) {
    const summary = summarizeGarmentInstance(wardrobe[key]);
    if (summary) list.push(summary);
  }
  return list;
}

export function computeMostellerBsaM2(weightKg, heightCm) {
  if (!isPositiveFinite(weightKg) || !isPositiveFinite(heightCm)) return null;
  return Math.sqrt((weightKg * heightCm) / 3600);
}

// Compute garment moisture retention per fabric area ONLY when explicit fabric area is supplied.
// Never confuses body surface area (BSA) with garment fabric area.
export function evaluateGarmentRetentionPerFabricArea(instance, zoneAreaM2) {
  const summary = summarizeGarmentInstance(instance);
  const template = getGarmentTemplate(instance?.templateId);
  if (!summary || !template || !isPlainRecord(zoneAreaM2)) return null;

  let totalFabricAreaM2 = 0;
  const byZone = {};
  for (const zone of template.coveredZones) {
    const area = zoneAreaM2[zone];
    if (!isPositiveFinite(area)) return null;
    totalFabricAreaM2 += area;
    const z = summary.zones[zone];
    byZone[zone] = {
      fabricAreaM2: area,
      sweatG: z.sweatG,
      rinseG: z.rinseG,
      totalWaterG: z.totalG,
      sweatGPerM2Fabric: z.sweatG / area,
      totalGPerM2Fabric: z.totalG / area,
    };
  }
  return {
    instanceId: summary.instanceId,
    templateId: summary.templateId,
    totalFabricAreaM2,
    totalSweatG: summary.totalSweatG,
    totalWaterG: summary.totalWaterG,
    sweatGPerM2Fabric: summary.totalSweatG / totalFabricAreaM2,
    totalGPerM2Fabric: summary.totalWaterG / totalFabricAreaM2,
    byZone,
  };
}

export function deductWaterProportionally(zoneWater, requestedEvapG) {
  const z = cloneZoneWater(zoneWater);
  const total = totalWaterInZone(z);
  if (total <= 0 || !isPositiveFinite(requestedEvapG)) {
    return { next: z, evaporatedG: 0, sweatEvapG: 0, rinseEvapG: 0, otherEvapG: 0 };
  }
  const actual = Math.min(total, requestedEvapG);
  const ratio = actual / total;
  const sweatEvapG = z.sweatG * ratio;
  const rinseEvapG = z.rinseG * ratio;
  const otherEvapG = z.otherG * ratio;
  return {
    next: {
      sweatG: Math.max(0, z.sweatG - sweatEvapG),
      rinseG: Math.max(0, z.rinseG - rinseEvapG),
      otherG: Math.max(0, z.otherG - otherEvapG),
    },
    evaporatedG: actual,
    sweatEvapG,
    rinseEvapG,
    otherEvapG,
  };
}
