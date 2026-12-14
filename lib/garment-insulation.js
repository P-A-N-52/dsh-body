// design：所有衣物统一走串联干热阻，整身等效附加热阻只算一次；局部体感按覆盖率和本区湿度折算。
import { getGarmentTemplate, totalWaterInZone } from './wardrobe.js';
import { ZONE_AREA_FRACTIONS } from './regional-thermal.js';
import { resolveGarmentThermal, templateCoverageFraction } from './wardrobe-thermal.js';

export function garmentInsulation(clothing, resistances, params, areaM2) {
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
  let effectiveResistanceM2KW = 0;
  for (const entry of resolution.instances) {
    const { instanceId, templateId, isBareLayer, path, resistanceWholeBodyM2KW } = entry;
    const template = getGarmentTemplate(templateId);
    const coverage = templateCoverageFraction(template, ZONE_AREA_FRACTIONS);
    const localDry = path === 'resistance' && coverage > 0 ? resistanceWholeBodyM2KW / coverage : 0;
    let averageWetness = 0;
    for (const zone of entry.waterZones) {
      const input = zoneInputs[zone];
      const fraction = ZONE_AREA_FRACTIONS[zone];
      const capacityG = params.garmentWetnessSaturationGPerM2 * fraction * areaM2;
      const waterG = isBareLayer ? 0 : totalWaterInZone(wardrobe?.[instanceId]?.zoneWaterG?.[zone]);
      const wet = Math.min(1, waterG / capacityG);
      input.garmentWaterG += waterG;
      input.wetness = Math.min(1, input.garmentWaterG / capacityG);
      if (waterG > 0) input.wetGarments.push({ instanceId, templateId, waterG });
      if (path === 'unknown') input.hasUnknownGarments = true;
      input.resistanceM2KW += localDry * (1 - (1 - params.wetRetentionAtSaturation) * wet);
      averageWetness += coverage > 0 ? wet * fraction / coverage : 0;
    }
    const retention = 1 - (1 - params.wetRetentionAtSaturation) * averageWetness;
    // 旧定量回放的整身干热阻固定；局部湿感仍按实际含水更新。
    const wholeBodyRetention = legacyReplay ? 1 : retention;
    const effective = path === 'resistance' ? resistanceWholeBodyM2KW * wholeBodyRetention : null;
    if (effective !== null) effectiveResistanceM2KW += effective;
    contributions.push({ instanceId, templateId, path, resistanceWholeBodyM2KW, effectiveResistanceM2KW: effective });
  }
  return {
    zoneInputs,
    garmentThermal: {
      mode: resolution.sumResistanceM2KW > 0 ? 'resistance' : 'bare',
      sumResistanceM2KW: resolution.sumResistanceM2KW,
      effectiveResistanceM2KW,
      bodySurfaceAreaM2: areaM2,
      contributions,
      unknownInstanceIds: resolution.unknownInstanceIds,
    },
  };
}
