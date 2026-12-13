// design：整身等效附加热阻只算一次；局部体感按覆盖率和本区湿度折算。
import { getGarmentTemplate, totalWaterInZone } from './wardrobe.js';
import { ZONE_AREA_FRACTIONS } from './regional-thermal.js';
import { resolveGarmentThermal, templateCoverageFraction } from './wardrobe-thermal.js';

export function garmentInsulation(clothing, resistances, params, areaM2, layerMultiplier) {
  const wardrobe = clothing?.wardrobe;
  const legacyReplay = clothing?.moistureConfig != null && !clothing.moistureConfig.exposure;
  const resolution = resolveGarmentThermal({ wardrobe, wornLayerIds: clothing?.wornLayerIds, resistances });
  const zoneInputs = {};
  for (const zone of Object.keys(ZONE_AREA_FRACTIONS)) {
    zoneInputs[zone] = {
      resistanceM2KW: 0, hasUnknownGarments: false,
      skinWaterG: totalWaterInZone(clothing?.skinSurface?.zones?.[zone]),
      garmentWaterG: 0, wetness: 0, wetGarments: [],
    };
  }
  const contributions = [];
  const legacyLayers = new Set();
  let effectiveResistanceM2KW = 0;
  let wetMultiplier = 1;
  for (const entry of resolution.instances) {
    const { instanceId, templateId, legacyLayerId, path, resistanceWholeBodyM2KW, ignoredResistance } = entry;
    const template = getGarmentTemplate(templateId);
    const coverage = templateCoverageFraction(template, ZONE_AREA_FRACTIONS);
    const useLayer = legacyLayerId && !legacyLayers.has(legacyLayerId);
    // 将旧倍率反解为局部阻力，只用于感觉。历史同层重复着装不再叠乘。
    const multiplier = useLayer ? layerMultiplier(legacyLayerId) : 1;
    const localDry = path === 'resistance' ? resistanceWholeBodyM2KW / coverage
      : params.bareSurfaceResistanceM2KW * (1 / multiplier - 1);
    let averageWetness = 0;
    for (const zone of entry.waterZones) {
      const input = zoneInputs[zone];
      const fraction = ZONE_AREA_FRACTIONS[zone];
      const capacityG = params.garmentWetnessSaturationGPerM2 * fraction * areaM2;
      const waterG = totalWaterInZone(wardrobe[instanceId].zoneWaterG?.[zone]);
      const wet = Math.min(1, waterG / capacityG);
      input.garmentWaterG += waterG;
      input.wetness = Math.min(1, input.garmentWaterG / capacityG);
      if (waterG > 0) input.wetGarments.push({ instanceId, templateId, waterG });
      if (path === 'unknown') input.hasUnknownGarments = true;
      input.resistanceM2KW += localDry * (1 - (1 - params.wetRetentionAtSaturation) * wet);
      averageWetness += wet * fraction / coverage;
    }
    const retention = 1 - (1 - params.wetRetentionAtSaturation) * averageWetness;
    if (useLayer) {
      legacyLayers.add(legacyLayerId);
      // 旧定量回放的整身倍率固定；局部湿感仍按实际含水更新。
      if (!legacyReplay && retention < 1) wetMultiplier /= multiplier + (1 - multiplier) * retention;
    }
    const effective = path === 'resistance' ? resistanceWholeBodyM2KW * retention : null;
    if (effective !== null) effectiveResistanceM2KW += effective;
    contributions.push({ instanceId, templateId, path, resistanceWholeBodyM2KW, ignoredResistance, effectiveResistanceM2KW: effective });
  }
  return {
    zoneInputs, wetMultiplier,
    garmentThermal: {
      mode: resolution.hasResistancePath ? 'resistance' : 'legacy',
      sumResistanceM2KW: resolution.sumResistanceM2KW, effectiveResistanceM2KW,
      bodySurfaceAreaM2: areaM2, contributions, unknownInstanceIds: resolution.unknownInstanceIds,
    },
  };
}
