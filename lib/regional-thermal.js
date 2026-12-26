/*
 * 分区冷热体感引擎（纯函数，design）。把逐件在穿衣物的干热阻、分区含水、温湿度、风
 * 和轮初核心温合成 12 个分区的皮温代理与冷/热感觉（0–100 mm，方向分开）。
 * 七个皮肤水量区外，头、面、颈、手、足分别计算。局部皮温供体感和腹冷反应读取，
 * 不反写核心温，避免与全身热账重复计热。
 *
 * 模型（全部为 design 工程假设，无可登记的人体标定）：
 * - 分区皮温向目标值一阶趋近：T' = T + (Ttarget − T) × (1 − exp(−dtMin/τ))；
 *   Ttarget = (Tcore×g_tissue + Tair_eff×g_env) / (g_tissue + g_env)，g 为单位面积导度。
 *   g_env = 1/(R_bare + R_garments)；g_tissue 取 R_tissue 的倒数并叠加核心区血管舒张
 *   导度（风/活动经核心温与氧耗已入全身账，分区不再另建泵吸模型）。
 * - 分区局部热阻 r_local = Rᵢ / coverageFraction（由整身等效 Rᵢ 反解的 design 近似）；
 *   湿衣保留率 wetRetention 折减，皮肤含水分区额外蒸发性冷却 wetSkinEvapCoolingMaxC
 *   按饱和比 × 湿度势缩放。
 * - 感觉增益 sensationGainMmPerC × zoneSensitivity × 越带偏差，钳 0–100 mm；冷带下界
 *   与热带上界共用 neutralC ± bandHalfC 的死区。末梢冷缩只在有空气舒适带时给出
 *   定性布尔（缺带为 null）。
 *
 * 本模块不持有参数文件；全部系数由调用方（thermoregulation.ts）解析后注入，
 * 缺键回退在调用方完成并标 design。
 */

export const THERMAL_ZONES = Object.freeze([
  'chest',
  'abdomen',
  'upperBack',
  'lowerBack',
  'shouldersArms',
  'hipsThighs',
  'lowerLegs',
  'head',
  'face',
  'neck',
  'hands',
  'feet',
]);

// 分区占全身表面积分数（design， Lund–Browder 量级取整；和为 1）。
export const ZONE_AREA_FRACTIONS = Object.freeze({
  chest: 0.09,
  abdomen: 0.09,
  upperBack: 0.09,
  lowerBack: 0.09,
  shouldersArms: 0.18,
  hipsThighs: 0.18,
  lowerLegs: 0.11,
  head: 0.035,
  face: 0.025,
  neck: 0.01,
  hands: 0.03,
  feet: 0.07,
});

const EXTREMITY_ZONES = Object.freeze(['hands', 'feet']);

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Advance every thermal zone by one round.
 *
 * @param {object} options
 * @param {object|null} options.previous previous regionalThermal record (per zone
 *   objects carrying skinTemperatureC); null/absent zones initialize at neutralC
 * @param {number} options.coreTemperatureC round-start core temperature
 * @param {number} options.airTemperatureC effective air temperature (°C)
 * @param {object} options.zoneInputs per-zone inputs:
 *   { resistanceM2KW (Σ wet-adjusted local garment resistance, known garments only),
 *     hasUnknownGarments (bool), skinWaterG, garmentWaterG,
 *     wetGarments: [{ instanceId, templateId, waterG }] }
 * @param {number} options.dtMin round length in minutes
 * @param {object} options.params resolved zone model parameters:
 *   { zones: { [zone]: { neutralC, bandHalfC, tauMin, sensitivity } },
 *     sensationGainMmPerC, bareSurfaceResistanceM2KW, tissueResistanceM2KW,
 *     windGainPerMs, wetRetentionAtSaturation, garmentWetnessSaturationGPerM2,
 *     skinWaterSaturationG, wetSkinEvapCoolingMaxC, vpdReferenceKpa,
 *     extremityTissueResistanceWarmM2KW, extremityTissueResistanceColdM2KW,
 *     extremityVasomotorAirMinC, extremityVasomotorAirMaxC }
 * @param {number} options.vaporPressureDeficitKpa round vapor pressure deficit (kPa)
 * @param {number} options.windSpeedMs effective wind speed or null/0
 * @param {number} options.coreVasodilationWPerM2K whole-body vasodilation conductance
 *   expressed per unit area (W/(m²·K)), spread uniformly (design)
 * @param {object|null} options.comfortBand { minC, maxC } or null when unset
 * @param {number|null} options.effectiveSetpointC dynamic core target for the
 *   extremity vasoconstriction proxy
 * @returns per-zone record keyed by THERMAL_ZONES
 */
export function stepRegionalThermal({
  previous = null,
  coreTemperatureC,
  airTemperatureC,
  zoneInputs = {},
  dtMin,
  params,
  vaporPressureDeficitKpa = 0,
  windSpeedMs = null,
  shortwaveRadiationWm2 = null,
  coreVasodilationWPerM2K = 0,
  comfortBand = null,
  effectiveSetpointC = null,
}) {
  const zones = {};
  const dt = Math.max(0, finiteOr(dtMin, 0));
  const wind = typeof windSpeedMs === 'number' && Number.isFinite(windSpeedMs) && windSpeedMs > 0
    ? windSpeedMs
    : 0;
  const solarWm2 = typeof shortwaveRadiationWm2 === 'number' && Number.isFinite(shortwaveRadiationWm2) && shortwaveRadiationWm2 > 0
    ? shortwaveRadiationWm2
    : 0;
  const solarGainCPerWm2 = Math.max(0, finiteOr(params.solarRegionalHeatingCPerWm2, 0));
  const solarClothingTransmittance = clamp(finiteOr(params.solarClothingTransmittance, 0.35), 0, 1);
  const evapPotential = clamp(
    vaporPressureDeficitKpa / Math.max(1e-9, params.vpdReferenceKpa),
    0,
    1,
  );

  // 末梢冷缩对组织导度的调节（design 方向代理）：冷空气里手足组织热阻在
  // warm/cold 两个端值间随气温线性插值——温暖灌注时皮温贴近核心，冷缩时脱耦。
  // 实测血流量未建模；这只是让末梢在冷空气中真正冷下来的工程方向项。
  const vasomotorSpanC = Math.max(1e-9, params.extremityVasomotorAirMaxC - params.extremityVasomotorAirMinC);
  const vasomotorColdFraction = clamp(
    (params.extremityVasomotorAirMaxC - airTemperatureC) / vasomotorSpanC,
    0,
    1,
  );
  const extremityTissueResistance = params.extremityTissueResistanceWarmM2KW
    + (params.extremityTissueResistanceColdM2KW - params.extremityTissueResistanceWarmM2KW) * vasomotorColdFraction;

  for (const zone of THERMAL_ZONES) {
    const zoneParams = params.zones[zone];
    const input = zoneInputs[zone] ?? {};
    const garmentResistance = Math.max(0, finiteOr(input.resistanceM2KW, 0));

    // 风对裸露边界层导度的增强（design）：衣物热阻不变，风只作用于 R_bare 一段，
    // 多层覆盖时边界层贡献本来就被串联衣阻稀释，无需单独屏蔽逻辑。
    const bareResistance = params.bareSurfaceResistanceM2KW / (1 + params.windGainPerMs * wind);
    const envResistance = bareResistance + garmentResistance;
    const envConductance = 1 / Math.max(1e-9, envResistance);
    const tissueResistance = EXTREMITY_ZONES.includes(zone)
      ? extremityTissueResistance
      : params.tissueResistanceM2KW;
    const tissueConductance = (1 / Math.max(1e-9, tissueResistance)) + coreVasodilationWPerM2K;
    const blendTarget = (coreTemperatureC * tissueConductance + airTemperatureC * envConductance)
      / (tissueConductance + envConductance);

    // 皮肤分区含水的蒸发性冷却与短波日晒局部增温（design 体感项；全身热账单独结算，不重复扣/加）。
    const skinWaterG = Math.max(0, finiteOr(input.skinWaterG, 0));
    const skinWetRatio = clamp(skinWaterG / Math.max(1e-9, params.skinWaterSaturationG), 0, 1);
    const wetSkinCoolingC = params.wetSkinEvapCoolingMaxC * skinWetRatio * evapPotential;
    const isCovered = garmentResistance > 0 || input.hasUnknownGarments === true;
    const solarHeatingC = solarWm2 > 0 && solarGainCPerWm2 > 0
      ? solarWm2 * solarGainCPerWm2 * (isCovered ? solarClothingTransmittance : 1)
      : 0;
    const target = blendTarget + solarHeatingC - wetSkinCoolingC;

    const prevZone = previous && typeof previous === 'object' ? previous[zone] : null;
    const previousSkinC = prevZone && Number.isFinite(prevZone.skinTemperatureC)
      ? prevZone.skinTemperatureC
      : zoneParams.neutralC;
    const approach = dt <= 0 ? 0 : 1 - Math.exp(-dt / Math.max(1e-9, zoneParams.tauMin));
    const skinTemperatureC = previousSkinC + (target - previousSkinC) * approach;

    const deviationC = skinTemperatureC - zoneParams.neutralC;
    const coldMm = clamp(
      params.sensationGainMmPerC * zoneParams.sensitivity * Math.max(0, -(deviationC + zoneParams.bandHalfC)),
      0,
      100,
    );
    const heatMm = clamp(
      params.sensationGainMmPerC * zoneParams.sensitivity * Math.max(0, deviationC - zoneParams.bandHalfC),
      0,
      100,
    );

    // 末梢冷收缩的定性方向代理（design）：只在空气舒适带完整配置时定侧，
    // 条件为空气低于舒适下界、核心不高于有效目标且全身舒张导度未打开；
    // 缺带为 null，非末梢恒 null。实测血流量与冷缩导度增益未建模。
    let vasoconstriction = null;
    if (EXTREMITY_ZONES.includes(zone) && comfortBand !== null) {
      const coreAtOrBelowTarget = effectiveSetpointC === null || !Number.isFinite(effectiveSetpointC)
        ? true
        : coreTemperatureC <= effectiveSetpointC;
      vasoconstriction = airTemperatureC < comfortBand.minC
        && coreAtOrBelowTarget
        && coreVasodilationWPerM2K <= 1e-12;
    }

    const garmentWaterG = Math.max(0, finiteOr(input.garmentWaterG, 0));
    const wetness = clamp(finiteOr(input.wetness, 0), 0, 1);

    zones[zone] = {
      skinTemperatureC,
      targetSkinTemperatureC: target,
      deviationC,
      coldMm,
      heatMm,
      vasoconstriction,
      wetness,
      skinWaterG,
      garmentWaterG,
      wetGarments: Array.isArray(input.wetGarments) ? input.wetGarments : [],
      garmentResistanceM2KW: input.hasUnknownGarments ? null : garmentResistance,
      hasUnknownGarments: input.hasUnknownGarments === true,
    };
  }
  return zones;
}
