import { GARMENT_LAYERS, GARMENT_ZONES, garmentWaterZones, getGarmentTemplate } from './wardrobe.js';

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

// ---------------------------------------------------------------------------
// 逐件干热阻桥接（design，spec §「每层如何影响冷热」第 2–3 条）
//
// 语义：resistanceWholeBodyM2KW（Rᵢ，m²·K/W）是单件衣物的**整身等效**附加干热阻——
// ISO 9920 的 I_clu 口径同样按全身表面积归一，跨四槽的连体黑丝只在 ΣRᵢ 出现一次。
// 局部使用时以覆盖面积分数反解 r_local = Rᵢ / coverageFraction（double approximation，
// design；见 lib/regional-thermal.js 与 brain README 未建模清单）。
//
// 兼容边界：
// - `thermalLayerId` 命中 legacy 通道（tshirt/jacket）的实例永远走乘率路径，参数里
//   即使存在同名 resistance 键也只进审计 ignoredResistance，不双计。
// - 键缺失或值为 null = 未知（老 v3 冻结快照缺键时保持未知），不算 0、不算贡献。
// - 无额外干热阻且旧衣干燥时，干交换沿用原倍率。湿衣的倍率折减在 garment-insulation.js 计算。
// ---------------------------------------------------------------------------

/**
 * Resolves per-garment dry thermal paths for the currently worn wardrobe.
 *
 * @param {object} options
 * @param {object} options.wardrobe clothing.wardrobe snapshot (instanceId -> instance)
 * @param {string[]} options.wornLayerIds clothing.wornLayerIds snapshot
 * @param {object} options.resistances flat { templateId: number|null } resolved from
 *   `thermoregulation.garmentResistance.<templateId>`; missing key or null = unknown
 * @returns resolution with per-instance audit, ΣRᵢ and stacking order helpers
 */
export function resolveGarmentThermal({ wardrobe = null, wornLayerIds = [], resistances = {} } = {}) {
  const legacyLayerIds = new Set(Array.isArray(wornLayerIds) ? wornLayerIds : []);
  const instances = [];
  const unknownInstanceIds = [];
  let sumResistanceM2KW = 0;

  if (wardrobe && typeof wardrobe === 'object' && !Array.isArray(wardrobe)) {
    for (const item of Object.values(wardrobe)) {
      if (!item || item.location !== 'worn') continue;
      const template = getGarmentTemplate(item.templateId);
      if (!template) continue;
      const templateId = template.templateId;

      const legacyLayer = typeof template.thermalLayerId === 'string'
        && legacyLayerIds.has(template.thermalLayerId)
        && Object.hasOwn(LEGACY_WHOLE_BODY_THERMAL_AUDIT.layers, template.thermalLayerId)
        ? template.thermalLayerId
        : null;
      const keyPresent = Object.hasOwn(resistances, templateId);
      const raw = keyPresent ? resistances[templateId] : null;
      const resistance = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;

      let path;
      if (legacyLayer !== null) {
        path = 'legacy';
      } else if (resistance !== null) {
        path = 'resistance';
      } else {
        path = 'unknown';
      }
      if (path === 'resistance') {
        // 跨槽连体衣只计一次：instances 每件至多一行，ΣRᵢ 逐件累加。
        sumResistanceM2KW += resistance;
      } else if (path === 'unknown') {
        unknownInstanceIds.push(item.instanceId);
      }

      instances.push({
        instanceId: item.instanceId,
        templateId,
        path,
        // legacy 命中时键即使存在也被遮蔽，照实记录以便审计「不双计」。
        ignoredResistance: path === 'legacy' && resistance !== null,
        resistanceWholeBodyM2KW: path === 'resistance' ? resistance : null,
        legacyLayerId: legacyLayer,
        countedOnce: true,
        coveredZones: Array.isArray(template.coveredZones) ? [...template.coveredZones] : [],
        accessoryZones: Array.isArray(template.accessoryZones) ? [...template.accessoryZones] : [],
        waterZones: garmentWaterZones(template),
      });
    }
  }

  return {
    instances,
    unknownInstanceIds,
    sumResistanceM2KW,
    hasResistancePath: instances.some((entry) => entry.path === 'resistance'),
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
