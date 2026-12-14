import { garmentWaterZones, getGarmentTemplate } from './wardrobe.js';

// ---------------------------------------------------------------------------
// 统一逐件干热阻桥接（design）
//
// 语义：resistanceWholeBodyM2KW（Rᵢ，m²·K/W）是单件衣物的**整身等效**附加干热阻——
// ISO 9920 的 I_clu 口径同样按全身表面积归一，跨四槽的连体黑丝只在 ΣRᵢ 出现一次。
// 局部使用时以覆盖面积分数反解 r_local = Rᵢ / coverageFraction（design；见
// lib/regional-thermal.js 与 brain README 未建模清单）。
//
// 统一边界：
// - 所有在穿衣柜实例均按 templateId 读取 `thermoregulation.garmentResistance.<templateId>`，
//   不再拆出 legacy 干交换乘率路径；蒸发透湿倍率仍独立由 clothing.parameters.json 维护。
// - 仅有 `wornLayerIds` 而无对应在穿实例的抽象层（`tshirt` / `jacket`），按映射模板
//   计入一次，避免重复算两次也避免在局部体感中隐身。
// - 值为 null（如 hairband_design 或显式 null 覆盖）= 未知，不算 0、不算贡献。
// ---------------------------------------------------------------------------

export const BARE_LAYER_TEMPLATE_IDS = Object.freeze({
  tshirt: 'cotton_tshirt_raccuglia2018',
  jacket: 'jacket_design',
});

function readTemplateResistance(resistances, templateId) {
  if (!resistances || !Object.hasOwn(resistances, templateId)) return null;
  const raw = resistances[templateId];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
}

/**
 * Resolves per-garment dry thermal paths for the currently worn wardrobe and
 * any uncovered legacy `wornLayerIds`.
 *
 * @param {object} options
 * @param {object} options.wardrobe clothing.wardrobe snapshot (instanceId -> instance)
 * @param {string[]} options.wornLayerIds clothing.wornLayerIds snapshot
 * @param {object} options.resistances flat { templateId: number|null } resolved from
 *   `thermoregulation.garmentResistance.<templateId>`; null = unknown
 * @returns resolution with per-instance audit and ΣRᵢ
 */
export function resolveGarmentThermal({ wardrobe = null, wornLayerIds = [], resistances = {} } = {}) {
  const instances = [];
  const unknownInstanceIds = [];
  const coveredLegacyLayers = new Set();
  let sumResistanceM2KW = 0;

  if (wardrobe && typeof wardrobe === 'object' && !Array.isArray(wardrobe)) {
    for (const item of Object.values(wardrobe)) {
      if (!item || item.location !== 'worn') continue;
      const template = getGarmentTemplate(item.templateId);
      if (!template) continue;
      const templateId = template.templateId;

      if (typeof template.thermalLayerId === 'string' && Object.hasOwn(BARE_LAYER_TEMPLATE_IDS, template.thermalLayerId)) {
        coveredLegacyLayers.add(template.thermalLayerId);
      }

      const resistance = readTemplateResistance(resistances, templateId);
      const path = resistance !== null ? 'resistance' : 'unknown';
      if (path === 'resistance') {
        // 跨槽连体衣只计一次：instances 每件至多一行，ΣRᵢ 逐件累加。
        sumResistanceM2KW += resistance;
      } else {
        unknownInstanceIds.push(item.instanceId);
      }

      instances.push({
        instanceId: item.instanceId,
        templateId,
        isBareLayer: false,
        path,
        resistanceWholeBodyM2KW: resistance,
        countedOnce: true,
        coveredZones: Array.isArray(template.coveredZones) ? [...template.coveredZones] : [],
        accessoryZones: Array.isArray(template.accessoryZones) ? [...template.accessoryZones] : [],
        waterZones: garmentWaterZones(template),
      });
    }
  }

  for (const layerId of new Set(Array.isArray(wornLayerIds) ? wornLayerIds : [])) {
    if (!Object.hasOwn(BARE_LAYER_TEMPLATE_IDS, layerId) || coveredLegacyLayers.has(layerId)) continue;
    const templateId = BARE_LAYER_TEMPLATE_IDS[layerId];
    const template = getGarmentTemplate(templateId);
    if (!template) continue;
    const resistance = readTemplateResistance(resistances, templateId);
    const path = resistance !== null ? 'resistance' : 'unknown';
    const syntheticId = `layer:${layerId}`;
    if (path === 'resistance') {
      sumResistanceM2KW += resistance;
    } else {
      unknownInstanceIds.push(syntheticId);
    }

    instances.push({
      instanceId: syntheticId,
      templateId,
      isBareLayer: true,
      path,
      resistanceWholeBodyM2KW: resistance,
      countedOnce: true,
      coveredZones: Array.isArray(template.coveredZones) ? [...template.coveredZones] : [],
      accessoryZones: Array.isArray(template.accessoryZones) ? [...template.accessoryZones] : [],
      waterZones: garmentWaterZones(template),
    });
  }

  return {
    instances,
    unknownInstanceIds,
    sumResistanceM2KW,
  };
}

/**
 * Coverage fraction of one template over the body surface for the whole-body
 * bridge: share of total area fractions covered by any of its zones. Skin zones
 * use the Lund-Browder-flavoured `areaFractions` map; accessory zones use their
 * own entries. A garment never exceeds fraction 1.
 */
export function templateCoverageFraction(template, areaFractions) {
  const zones = garmentWaterZones(template);
  let coverage = 0;
  for (const zone of zones) {
    coverage += areaFractions[zone] ?? 0;
  }
  return Math.min(1, coverage);
}
