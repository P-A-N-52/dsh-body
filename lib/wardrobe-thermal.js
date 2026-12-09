import { GARMENT_LAYERS, GARMENT_ZONES, getGarmentTemplate } from './wardrobe.js';

export const ISO_9920_REFERENCE = Object.freeze({
  standard: 'ISO 9920:2007',
  title: 'Ergonomics of the thermal environment — Estimation of thermal insulation and water vapour resistance of a clothing ensemble',
  url: 'https://www.iso.org/standard/39257.html',
  note: 'Interface schema only in v0.1; no garment intrinsic insulation (I_cl / I_clu) or water vapour resistance (R_e / i_m) is fabricated without primary calibration.',
});

/**
 * Audit inventory of existing whole-body thermal multipliers defined in
 * `organs/body-inputs/clothing.parameters.json`.
 * Kept untouched so legacy thermoregulation heat balance remains bit-for-bit identical.
 */
export const LEGACY_WHOLE_BODY_THERMAL_AUDIT = Object.freeze({
  parameterFile: 'organs/body-inputs/clothing.parameters.json',
  layers: Object.freeze({
    tshirt: Object.freeze({
      dryExchangeMultiplier: 0.85,
      evaporationMultiplier: 0.8,
      status: 'design',
      scope: 'whole_body_multiplicative_proxy',
      notIso9920Clo: true,
    }),
    jacket: Object.freeze({
      dryExchangeMultiplier: 0.55,
      evaporationMultiplier: 0.45,
      status: 'design',
      scope: 'whole_body_multiplicative_proxy',
      notIso9920Clo: true,
    }),
  }),
  stackedTshirtAndJacket: Object.freeze({
    dryExchangeMultiplier: 0.85 * 0.55,
    evaporationMultiplier: 0.8 * 0.45,
  }),
});

function unknownIso9920Specs() {
  return {
    intrinsicInsulationClo: { value: null, unit: 'clo', status: 'unknown', source: null },
    evaporativeResistanceM2KpaPerW: { value: null, unit: 'm²·kPa/W', status: 'unknown', source: null },
    moisturePermeabilityIndexIm: { value: null, unit: '1', status: 'unknown', source: null },
  };
}

function legacyWholeBodyMultipliers(wornLayerIds = []) {
  let dryExchangeMultiplier = 1;
  let evaporationMultiplier = 1;
  for (const layerId of new Set(Array.isArray(wornLayerIds) ? wornLayerIds : [])) {
    const entry = LEGACY_WHOLE_BODY_THERMAL_AUDIT.layers[layerId];
    if (!entry) continue;
    dryExchangeMultiplier *= entry.dryExchangeMultiplier;
    evaporationMultiplier *= entry.evaporationMultiplier;
  }
  return { dryExchangeMultiplier, evaporationMultiplier };
}

/**
 * Backward-compatible clothing thermal insulation interface preparing base/mid/outer
 * and regional coverage descriptors per ISO 9920 while preserving legacy whole-body
 * heat balance bit-for-bit and refusing to assign fabricated thermal multipliers
 * to uncalibrated everyday garments.
 */
export function evaluateClothingThermalInterface({
  wornLayerIds = [],
  wardrobe = null,
  multipliersResolver = null,
} = {}) {
  const safeWornLayerIds = Array.isArray(wornLayerIds) ? [...wornLayerIds] : [];
  const activeMultipliers = typeof multipliersResolver === 'function'
    ? multipliersResolver(safeWornLayerIds)
    : legacyWholeBodyMultipliers(safeWornLayerIds);

  const byLayer = Object.fromEntries(GARMENT_LAYERS.map((layer) => [layer, []]));
  const byZone = Object.fromEntries(
    GARMENT_ZONES.map((zone) => [zone, { layersPresent: [], instanceIds: [], calibratedThermalCount: 0 }]),
  );
  const uncalibratedWornInstanceIds = [];
  const legacyMappedWornInstanceIds = [];

  if (wardrobe && typeof wardrobe === 'object' && !Array.isArray(wardrobe)) {
    for (const item of Object.values(wardrobe)) {
      if (!item || item.location !== 'worn') continue;
      const tpl = getGarmentTemplate(item.templateId);
      if (!tpl) continue;

      const hasLegacyLayer = typeof tpl.thermalLayerId === 'string'
        && Object.hasOwn(LEGACY_WHOLE_BODY_THERMAL_AUDIT.layers, tpl.thermalLayerId);
      if (hasLegacyLayer) {
        legacyMappedWornInstanceIds.push(item.instanceId);
      } else {
        uncalibratedWornInstanceIds.push(item.instanceId);
      }

      byLayer[tpl.layer].push({
        instanceId: item.instanceId,
        templateId: tpl.templateId,
        layer: tpl.layer,
        thickness: tpl.thickness,
        coveredZones: [...tpl.coveredZones],
        thermalLayerId: tpl.thermalLayerId ?? null,
        iso9920: unknownIso9920Specs(),
      });

      for (const zone of tpl.coveredZones) {
        const zEntry = byZone[zone];
        if (!zEntry) continue;
        if (!zEntry.layersPresent.includes(tpl.layer)) {
          zEntry.layersPresent.push(tpl.layer);
          zEntry.layersPresent.sort((a, b) => GARMENT_LAYERS.indexOf(a) - GARMENT_LAYERS.indexOf(b));
        }
        zEntry.instanceIds.push(item.instanceId);
      }
    }
  }

  return {
    compatibilityMode: 'legacy_whole_body_multipliers',
    legacyWornLayerIds: safeWornLayerIds,
    activeWholeBodyMultipliers: {
      dryExchangeMultiplier: activeMultipliers.dryExchangeMultiplier,
      evaporationMultiplier: activeMultipliers.evaporationMultiplier,
      source: 'clothing.parameters.json',
      status: 'design',
    },
    legacyMappedWornInstanceIds,
    uncalibratedWornInstanceIds,
    byLayer,
    byZone,
    iso9920: {
      standard: ISO_9920_REFERENCE.standard,
      url: ISO_9920_REFERENCE.url,
      status: 'uncalibrated_interface_only',
      ensembleIntrinsicInsulationClo: null,
      ensembleTotalInsulationClo: null,
      ensembleEvaporativeResistanceM2KpaPerW: null,
      ensemblePermeabilityIndexIm: null,
    },
  };
}
