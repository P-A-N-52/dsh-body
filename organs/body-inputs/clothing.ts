import { loadParameters, requireParameter } from '../../lib/parameters.js';
import {
  EVERYDAY_STARTER_WARDROBE,
  GARMENT_LOCATIONS,
  GARMENT_ZONES,
  cloneZoneWater,
  createEmptyZoneWater,
  createGarmentInstance,
  deductWaterProportionally,
  getGarmentTemplate,
  normalizeGarmentInstance,
  totalWaterInZone,
} from '../../lib/wardrobe.js';

export const id = 'clothing';
export const actionTypes = ['wear_layer', 'remove_layer', 'wardrobe'];

type ZoneWater = {
  sweatG: number;
  rinseG: number;
  otherG: number;
};

type GarmentInstance = {
  instanceId: string;
  templateId: string;
  label: string;
  location: 'stored' | 'worn' | 'laundry' | 'drying';
  cleanliness: 'clean' | 'worn_clean' | 'sweaty' | 'soiled' | 'washed_wet';
  zoneWaterG: Record<string, ZoneWater>;
  odor: null;
};

type MoistureLedger = {
  sweatInG: number;
  sweatUncoveredG: number;
  sweatEvaporatedG: number;
  sweatToClothingG: number;
  sweatClearedG: number;
  rinseAddedToSkinG: number;
  rinseRemovedFromSkinG: number;
  rinseAddedToGarmentG: number;
  garmentEvaporatedG: number;
  garmentSweatEvaporatedG: number;
  garmentRinseEvaporatedG: number;
};

type MoistureConfig = {
  coveredBodyAreaFraction: number;
  zoneWeights: Record<string, number>;
  zoneAreaM2: Record<string, number> | null;
  skinEvaporationFraction: number;
  skinToGarmentTransferFraction: number | Record<string, number> | null;
  garmentEvaporationRateGPerMin: number | Record<string, number> | null;
};

type ClothingState = {
  wornLayerIds: string[];
  wardrobe: Record<string, GarmentInstance>;
  skinSurface: {
    zones: Record<string, ZoneWater>;
    odor: null;
  };
  moistureLedger: MoistureLedger;
  moistureConfig: MoistureConfig | null;
};

function emptyLedger(): MoistureLedger {
  return {
    sweatInG: 0,
    sweatUncoveredG: 0,
    sweatEvaporatedG: 0,
    sweatToClothingG: 0,
    sweatClearedG: 0,
    rinseAddedToSkinG: 0,
    rinseRemovedFromSkinG: 0,
    rinseAddedToGarmentG: 0,
    garmentEvaporatedG: 0,
    garmentSweatEvaporatedG: 0,
    garmentRinseEvaporatedG: 0,
  };
}

export const initialState: ClothingState = {
  wornLayerIds: [],
  wardrobe: {},
  skinSurface: {
    zones: {},
    odor: null,
  },
  moistureLedger: emptyLedger(),
  moistureConfig: null,
};

export const fields = {
  wornLayerIds: { unit: 'layerId[]', mode: 'absolute' },
  wardrobe: { unit: 'record', mode: 'absolute' },
  skinSurface: { unit: 'record', mode: 'absolute' },
  moistureLedger: { unit: 'g', mode: 'absolute' },
  moistureConfig: { unit: 'record', mode: 'absolute' },
};

type IO = {
  read(id: 'clothing'): Readonly<Partial<ClothingState>> | undefined;
  read(id: 'skin'): Readonly<{ sweatVolumeMl?: unknown }> | undefined;
  readonly actions: readonly Readonly<Record<string, unknown>>[];
  readonly dt?: number;
  write(next: ClothingState): void;
};

const parameters = loadParameters(new URL('./clothing.parameters.json', import.meta.url));
const layers = new Map(['tshirt', 'jacket'].map((layerId) => {
  const dry = requireParameter(parameters, `clothing.${layerId}.dryExchangeMultiplier`);
  const evaporation = requireParameter(parameters, `clothing.${layerId}.evaporationMultiplier`);
  if (!Number.isFinite(dry) || dry <= 0 || dry > 1
    || !Number.isFinite(evaporation) || evaporation < 0 || evaporation > 1) {
    throw new Error(`clothing.${layerId}: expected dry multiplier in (0, 1] and evaporation multiplier in [0, 1]`);
  }
  return [layerId, { dry, evaporation }] as const;
}));

export function clothingMultipliers(wornLayerIds: readonly string[] = []) {
  let dryExchangeMultiplier = 1;
  let evaporationMultiplier = 1;
  for (const layerId of new Set(wornLayerIds)) {
    const layer = layers.get(layerId);
    if (!layer) continue;
    dryExchangeMultiplier *= layer.dry;
    evaporationMultiplier *= layer.evaporation;
  }
  return { dryExchangeMultiplier, evaporationMultiplier };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeKey(value: unknown): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && !['__proto__', 'constructor', 'prototype'].includes(value.trim());
}

function finiteNonNeg(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function cloneLedger(raw: unknown): MoistureLedger {
  const base = emptyLedger();
  if (!isPlainRecord(raw)) return base;
  for (const key of Object.keys(base) as (keyof MoistureLedger)[]) {
    base[key] = finiteNonNeg(raw[key]);
  }
  return base;
}

function cloneSkinSurface(raw: unknown): ClothingState['skinSurface'] {
  const zones: Record<string, ZoneWater> = {};
  if (isPlainRecord(raw) && isPlainRecord(raw.zones)) {
    for (const zone of GARMENT_ZONES) {
      if (Object.hasOwn(raw.zones, zone)) {
        zones[zone] = cloneZoneWater(raw.zones[zone]);
      }
    }
  }
  return { zones, odor: null };
}

function cloneWardrobe(raw: unknown): Record<string, GarmentInstance> {
  const copy: Record<string, GarmentInstance> = {};
  if (!isPlainRecord(raw)) return copy;
  for (const [key, value] of Object.entries(raw)) {
    if (!isSafeKey(key)) continue;
    const normalized = normalizeGarmentInstance(value);
    if (normalized) copy[normalized.instanceId] = normalized as GarmentInstance;
  }
  return copy;
}

function normalizeRateOrMap(
  raw: unknown,
  { max = Infinity }: { max?: number } = {},
): number | Record<string, number> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= max) {
    return raw;
  }
  if (isPlainRecord(raw)) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (isSafeKey(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max) {
        out[k] = v;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  return null;
}

function normalizeMoistureConfig(raw: unknown): MoistureConfig | null {
  if (!isPlainRecord(raw)) return null;
  const covered = typeof raw.coveredBodyAreaFraction === 'number'
    && Number.isFinite(raw.coveredBodyAreaFraction)
    && raw.coveredBodyAreaFraction >= 0
    && raw.coveredBodyAreaFraction <= 1
    ? raw.coveredBodyAreaFraction
    : null;
  if (covered === null) return null;

  const zoneWeights: Record<string, number> = {};
  let weightSum = 0;
  if (isPlainRecord(raw.zoneWeights)) {
    for (const zone of GARMENT_ZONES) {
      const w = raw.zoneWeights[zone];
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
        zoneWeights[zone] = w;
        weightSum += w;
      }
    }
  }
  if (weightSum <= 0) return null;
  for (const zone of Object.keys(zoneWeights)) {
    zoneWeights[zone] /= weightSum;
  }

  let zoneAreaM2: Record<string, number> | null = null;
  if (isPlainRecord(raw.zoneAreaM2)) {
    const areas: Record<string, number> = {};
    for (const zone of GARMENT_ZONES) {
      const a = raw.zoneAreaM2[zone];
      if (typeof a === 'number' && Number.isFinite(a) && a > 0) areas[zone] = a;
    }
    if (Object.keys(areas).length > 0) zoneAreaM2 = areas;
  }

  const skinEvap = typeof raw.skinEvaporationFraction === 'number'
    && Number.isFinite(raw.skinEvaporationFraction)
    && raw.skinEvaporationFraction >= 0
    && raw.skinEvaporationFraction <= 1
    ? raw.skinEvaporationFraction
    : 0;

  return {
    coveredBodyAreaFraction: covered,
    zoneWeights,
    zoneAreaM2,
    skinEvaporationFraction: skinEvap,
    skinToGarmentTransferFraction: normalizeRateOrMap(raw.skinToGarmentTransferFraction, { max: 1 }),
    garmentEvaporationRateGPerMin: normalizeRateOrMap(raw.garmentEvaporationRateGPerMin),
  };
}

function resolveGarmentSetting(
  setting: number | Record<string, number> | null,
  garment: GarmentInstance,
): number | null {
  if (setting === null) return null;
  if (typeof setting === 'number') return setting;
  if (Object.hasOwn(setting, garment.instanceId)) return setting[garment.instanceId];
  if (Object.hasOwn(setting, garment.templateId)) return setting[garment.templateId];
  const tpl = getGarmentTemplate(garment.templateId);
  if (tpl && tpl.materials.length === 1 && Object.hasOwn(setting, tpl.materials[0].fiber)) {
    return setting[tpl.materials[0].fiber];
  }
  return null;
}

function zoneCapacityFor(garment: GarmentInstance, zone: string, config: MoistureConfig | null): number | null {
  const tpl = getGarmentTemplate(garment.templateId);
  const sat = tpl?.fabricSpecs?.saturationCapacityGPerM2?.value;
  const area = config?.zoneAreaM2?.[zone];
  if (typeof sat !== 'number' || !Number.isFinite(sat) || sat <= 0) return null;
  if (typeof area !== 'number' || !Number.isFinite(area) || area <= 0) return null;
  return sat * area;
}

function defaultRemovalLocation(garment: GarmentInstance): 'stored' | 'laundry' | 'drying' {
  if (garment.cleanliness === 'washed_wet') return 'drying';
  if (garment.cleanliness === 'sweaty' || garment.cleanliness === 'soiled') return 'laundry';
  return 'stored';
}

function hasOtherWornWithLayer(
  wardrobe: Record<string, GarmentInstance>,
  excludeId: string,
  thermalLayerId: string,
): boolean {
  for (const [key, item] of Object.entries(wardrobe)) {
    if (key === excludeId || item.location !== 'worn') continue;
    const tpl = getGarmentTemplate(item.templateId);
    if (tpl?.thermalLayerId === thermalLayerId) return true;
  }
  return false;
}

function selectZones(rawZones: unknown, fallback: readonly string[]): string[] {
  if (Array.isArray(rawZones)) {
    const valid = rawZones.filter((z): z is string => typeof z === 'string' && GARMENT_ZONES.includes(z));
    if (valid.length > 0) return [...new Set(valid)];
  }
  return [...fallback];
}

function distributeAddToGarmentZones(
  garment: GarmentInstance,
  amountG: number,
  sourceKey: 'rinseG' | 'otherG',
  config: MoistureConfig | null,
): number {
  if (amountG <= 0) return 0;
  const zones = Object.keys(garment.zoneWaterG);
  if (zones.length === 0) return 0;
  const perZone = amountG / zones.length;
  let addedTotal = 0;
  for (const zone of zones) {
    const current = garment.zoneWaterG[zone];
    const cap = zoneCapacityFor(garment, zone, config);
    const room = cap === null ? perZone : Math.max(0, cap - totalWaterInZone(current));
    const added = Math.min(perZone, room);
    current[sourceKey] += added;
    addedTotal += added;
  }
  return addedTotal;
}

function evaporateGarmentTotal(
  garment: GarmentInstance,
  requestedEvapG: number,
  ledger: MoistureLedger,
): number {
  if (requestedEvapG <= 0) return 0;
  const zones = Object.keys(garment.zoneWaterG);
  let totalWater = 0;
  for (const zone of zones) totalWater += totalWaterInZone(garment.zoneWaterG[zone]);
  if (totalWater <= 0) return 0;
  const actualTotal = Math.min(totalWater, requestedEvapG);
  let evapSum = 0;
  for (const zone of zones) {
    const zWater = totalWaterInZone(garment.zoneWaterG[zone]);
    if (zWater <= 0) continue;
    const share = actualTotal * (zWater / totalWater);
    const res = deductWaterProportionally(garment.zoneWaterG[zone], share);
    garment.zoneWaterG[zone] = res.next;
    ledger.garmentEvaporatedG += res.evaporatedG;
    ledger.garmentSweatEvaporatedG += res.sweatEvapG;
    ledger.garmentRinseEvaporatedG += res.rinseEvapG;
    evapSum += res.evaporatedG;
  }
  let remainingTotal = 0;
  for (const zone of zones) remainingTotal += totalWaterInZone(garment.zoneWaterG[zone]);
  if (garment.cleanliness === 'washed_wet' && remainingTotal <= 1e-9) {
    garment.cleanliness = 'clean';
  }
  return evapSum;
}

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const worn = new Set(prev?.wornLayerIds ?? initialState.wornLayerIds);
  const wardrobe = cloneWardrobe(prev?.wardrobe);
  const skinSurface = cloneSkinSurface(prev?.skinSurface);
  const moistureLedger = cloneLedger(prev?.moistureLedger);
  let moistureConfig = normalizeMoistureConfig(prev?.moistureConfig);
  const dtMin = typeof io.dt === 'number' && Number.isFinite(io.dt) && io.dt > 0 ? io.dt / 60 : 1;
  let changed = false;

  // 1. Round-start paid sweat moisture flow (only when explicit design moistureConfig is active).
  const rawSweatMl = io.read('skin')?.sweatVolumeMl;
  const paidSweatG = typeof rawSweatMl === 'number' && Number.isFinite(rawSweatMl) && rawSweatMl > 0
    ? rawSweatMl
    : 0;

  if (moistureConfig !== null && paidSweatG > 0) {
    moistureLedger.sweatInG += paidSweatG;
    const coveredSweatG = paidSweatG * moistureConfig.coveredBodyAreaFraction;
    const uncoveredSweatG = Math.max(0, paidSweatG - coveredSweatG);
    moistureLedger.sweatUncoveredG += uncoveredSweatG;

    // Pick worn base-first garments covering each zone (ordered by instance insertion).
    const wornGarments = Object.values(wardrobe).filter((item) => item.location === 'worn');

    for (const [zone, weight] of Object.entries(moistureConfig.zoneWeights)) {
      const zoneInG = coveredSweatG * weight;
      if (zoneInG <= 0) continue;
      const skinZone = skinSurface.zones[zone] ?? createEmptyZoneWater();
      skinZone.sweatG += zoneInG;

      // Explicit skin-side evaporation (never double-counted into garment).
      if (moistureConfig.skinEvaporationFraction > 0 && skinZone.sweatG > 0) {
        const evapG = Math.min(skinZone.sweatG, zoneInG * moistureConfig.skinEvaporationFraction);
        skinZone.sweatG = Math.max(0, skinZone.sweatG - evapG);
        moistureLedger.sweatEvaporatedG += evapG;
      }

      // Skin -> garment contact transfer (deducted from skin, added identically to garment).
      if (skinZone.sweatG > 0) {
        for (const garment of wornGarments) {
          if (!Object.hasOwn(garment.zoneWaterG, zone)) continue;
          const transferFrac = resolveGarmentSetting(moistureConfig.skinToGarmentTransferFraction, garment);
          if (transferFrac === null || transferFrac <= 0) continue;
          const cap = zoneCapacityFor(garment, zone, moistureConfig);
          // Unknown capacity (e.g. uncalibrated blend template) refuses to fabricate a transfer cap.
          if (cap === null) continue;
          const room = Math.max(0, cap - totalWaterInZone(garment.zoneWaterG[zone]));
          if (room <= 0) continue;
          const transferredG = Math.min(skinZone.sweatG * transferFrac, room);
          if (transferredG <= 0) continue;
          skinZone.sweatG = Math.max(0, skinZone.sweatG - transferredG);
          garment.zoneWaterG[zone].sweatG += transferredG;
          moistureLedger.sweatToClothingG += transferredG;
          garment.cleanliness = 'sweaty';
        }
      }

      skinSurface.zones[zone] = skinZone;
    }
    changed = true;
  }

  // 2. Explicit optional garment evaporation rate (design demo input only; no universal drying countdown).
  if (moistureConfig !== null && moistureConfig.garmentEvaporationRateGPerMin !== null) {
    for (const garment of Object.values(wardrobe)) {
      if (garment.location !== 'worn' && garment.location !== 'drying') continue;
      const rateGPerMin = resolveGarmentSetting(moistureConfig.garmentEvaporationRateGPerMin, garment);
      if (rateGPerMin === null || rateGPerMin <= 0) continue;
      const evap = evaporateGarmentTotal(garment, rateGPerMin * dtMin, moistureLedger);
      if (evap > 0) changed = true;
    }
  }

  // 3. Process actions (preserve legacy layerId behavior; support instanceId and wardrobe ops).
  for (const action of io.actions) {
    const type = action?.type;

    if (type === 'wear_layer') {
      if (isSafeKey(action.instanceId)) {
        const garment = wardrobe[action.instanceId.trim()];
        if (!garment) continue;
        if (garment.location !== 'worn') {
          garment.location = 'worn';
          if (garment.cleanliness === 'clean') garment.cleanliness = 'worn_clean';
          changed = true;
        }
        const tpl = getGarmentTemplate(garment.templateId);
        if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId) && !worn.has(tpl.thermalLayerId)) {
          worn.add(tpl.thermalLayerId);
          changed = true;
        }
        continue;
      }
      if (typeof action.layerId === 'string' && layers.has(action.layerId) && !worn.has(action.layerId)) {
        worn.add(action.layerId);
        changed = true;
      }
      continue;
    }

    if (type === 'remove_layer') {
      if (isSafeKey(action.instanceId)) {
        const garment = wardrobe[action.instanceId.trim()];
        if (!garment || garment.location !== 'worn') continue;
        const requestedTarget = typeof action.targetLocation === 'string'
          && GARMENT_LOCATIONS.includes(action.targetLocation)
          && action.targetLocation !== 'worn'
          ? action.targetLocation as 'stored' | 'laundry' | 'drying'
          : defaultRemovalLocation(garment);
        garment.location = requestedTarget;
        const tpl = getGarmentTemplate(garment.templateId);
        if (
          tpl?.thermalLayerId
          && !hasOtherWornWithLayer(wardrobe, garment.instanceId, tpl.thermalLayerId)
        ) {
          worn.delete(tpl.thermalLayerId);
        }
        changed = true;
        continue;
      }
      if (typeof action.layerId === 'string' && layers.has(action.layerId) && worn.delete(action.layerId)) {
        changed = true;
      }
      continue;
    }

    if (type !== 'wardrobe') continue;
    const op = action.op;

    if (op === 'seed_starter') {
      for (const spec of EVERYDAY_STARTER_WARDROBE) {
        if (Object.hasOwn(wardrobe, spec.instanceId)) continue;
        if (!getGarmentTemplate(spec.templateId)) continue;
        wardrobe[spec.instanceId] = createGarmentInstance({
          instanceId: spec.instanceId,
          templateId: spec.templateId,
          label: spec.label,
          location: spec.location,
          cleanliness: spec.cleanliness,
        }) as GarmentInstance;
        changed = true;
      }
      continue;
    }

    if (op === 'add') {
      if (!isSafeKey(action.instanceId) || typeof action.templateId !== 'string') continue;
      const instanceId = action.instanceId.trim();
      if (Object.hasOwn(wardrobe, instanceId)) continue;
      if (!getGarmentTemplate(action.templateId)) continue;
      const location = typeof action.location === 'string' && GARMENT_LOCATIONS.includes(action.location)
        ? action.location as GarmentInstance['location']
        : 'stored';
      const created = createGarmentInstance({
        instanceId,
        templateId: action.templateId,
        label: typeof action.label === 'string' ? action.label : undefined,
        location,
      }) as GarmentInstance;
      wardrobe[instanceId] = created;
      if (location === 'worn') {
        const tpl = getGarmentTemplate(created.templateId);
        if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId)) worn.add(tpl.thermalLayerId);
      }
      changed = true;
      continue;
    }

    if (op === 'wear' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment) continue;
      if (garment.location !== 'worn') {
        garment.location = 'worn';
        if (garment.cleanliness === 'clean') garment.cleanliness = 'worn_clean';
        changed = true;
      }
      const tpl = getGarmentTemplate(garment.templateId);
      if (tpl?.thermalLayerId && layers.has(tpl.thermalLayerId) && !worn.has(tpl.thermalLayerId)) {
        worn.add(tpl.thermalLayerId);
        changed = true;
      }
      continue;
    }

    if (op === 'remove' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment || garment.location !== 'worn') continue;
      const target = typeof action.targetLocation === 'string'
        && GARMENT_LOCATIONS.includes(action.targetLocation)
        && action.targetLocation !== 'worn'
        ? action.targetLocation as 'stored' | 'laundry' | 'drying'
        : defaultRemovalLocation(garment);
      garment.location = target;
      const tpl = getGarmentTemplate(garment.templateId);
      if (tpl?.thermalLayerId && !hasOtherWornWithLayer(wardrobe, garment.instanceId, tpl.thermalLayerId)) {
        worn.delete(tpl.thermalLayerId);
      }
      changed = true;
      continue;
    }

    if (op === 'move' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      const target = action.location;
      if (!garment || garment.location === 'worn') continue;
      if (typeof target !== 'string' || !['stored', 'laundry', 'drying'].includes(target)) continue;
      if (garment.location !== target) {
        garment.location = target as 'stored' | 'laundry' | 'drying';
        changed = true;
      }
      continue;
    }

    if (op === 'wash' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      if (!garment || garment.location === 'worn') continue;
      for (const zone of Object.keys(garment.zoneWaterG)) {
        const z = garment.zoneWaterG[zone];
        moistureLedger.sweatClearedG += z.sweatG;
        z.sweatG = 0;
        z.rinseG = 0;
        z.otherG = 0;
      }
      const rinseWaterG = finiteNonNeg(action.rinseWaterG);
      const addedRinse = distributeAddToGarmentZones(garment, rinseWaterG, 'rinseG', moistureConfig);
      moistureLedger.rinseAddedToGarmentG += addedRinse;
      garment.cleanliness = addedRinse > 0 ? 'washed_wet' : 'clean';
      const target = typeof action.targetLocation === 'string'
        && ['stored', 'laundry', 'drying'].includes(action.targetLocation)
        ? action.targetLocation as 'stored' | 'laundry' | 'drying'
        : (addedRinse > 0 ? 'drying' : 'stored');
      garment.location = target;
      changed = true;
      continue;
    }

    if (op === 'dry_garment' && isSafeKey(action.instanceId)) {
      const garment = wardrobe[action.instanceId.trim()];
      const evaporateG = finiteNonNeg(action.evaporateG);
      if (!garment || evaporateG <= 0) continue;
      const evap = evaporateGarmentTotal(garment, evaporateG, moistureLedger);
      if (evap > 0) changed = true;
      continue;
    }

    if (op === 'rinse_skin') {
      const rinseWaterG = finiteNonNeg(action.rinseWaterG);
      const zones = selectZones(action.zones, GARMENT_ZONES);
      const perZone = zones.length > 0 ? rinseWaterG / zones.length : 0;
      for (const zone of zones) {
        const z = skinSurface.zones[zone] ?? createEmptyZoneWater();
        moistureLedger.sweatClearedG += z.sweatG;
        z.sweatG = 0;
        z.rinseG += perZone;
        skinSurface.zones[zone] = z;
      }
      moistureLedger.rinseAddedToSkinG += rinseWaterG;
      changed = true;
      continue;
    }

    if (op === 'wipe_skin') {
      const zones = selectZones(action.zones, Object.keys(skinSurface.zones));
      for (const zone of zones) {
        const z = skinSurface.zones[zone];
        if (!z) continue;
        moistureLedger.sweatClearedG += z.sweatG;
        moistureLedger.rinseRemovedFromSkinG += z.rinseG;
        z.sweatG = 0;
        z.rinseG = 0;
        z.otherG = 0;
        changed = true;
      }
      continue;
    }

    if (op === 'configure_moisture') {
      moistureConfig = action.config === null ? null : normalizeMoistureConfig(action.config);
      changed = true;
    }
  }

  if (changed) {
    io.write({
      wornLayerIds: [...worn],
      wardrobe,
      skinSurface,
      moistureLedger,
      moistureConfig,
    });
  }
}
