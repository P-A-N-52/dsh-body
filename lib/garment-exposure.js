/*
 * 衣物双向暴露（v0.3）：汗水由内向外、雨水与尘污由外向内、皮脂皮屑由皮肤向
 * 最内层转移的逐区带方向有限通量与容量模型，以及异味 design 代理。全部为无量纲
 * 或克级 **design 工程假设**——无直接人体/织物测量依据的参数在
 * `organs/body-inputs/clothing.parameters.json` 以 `status: "design"` 标注并可调；
 * 本模块只做纯计算，不读写状态、不读时钟，所有积分时间步由调用方以 dtMin 传入。
 *
 * 方向与守恒口径：
 * - 汗（outward）：皮肤汗池 → 最内层 → 逐层向外；每层先按 transferFraction 形成
 *   通量，再按 absorptionFraction 与分区容量吸留，未吸留的通量回到来源（皮肤汗池），
 *   饱和层不再吸留、穿过的通量继续向外——容量与守恒按调用方账本核算。
 * - 雨（inward）：雨通量 → 最外层 → 逐层向内；未被吸收的通量继续向内（简化：不建模
 *   衣面径流），到达最内层后落到皮肤 otherG；头/足配件位无皮肤承接，余量计 rainLostG。
 * - 皮脂/皮屑：皮肤产生量中只有 contactFraction 份额转移到最内层在穿衣物，其余视为
 *   脱落/保留在皮肤（不建模皮肤侧账）；质量只在「转移到衣物」的一刻起入账。
 * - 尘：仅户外暴露/遮蔽环境按 design 速率沉积在逐区最外层在穿衣物上。
 * - 异味：0–1 无量纲 design 代理，由污染（汗渍+皮脂+皮屑）、含湿与时间的积分
 *   驱动（odorWetIntegralGMin），不是任何实测感官评分；旧档缺 soil 键的实例保持
 *   odor:null（未知），不追溯污染。
 */
const SOIL_KEYS = Object.freeze(['dust', 'sebum', 'flakes', 'sweatResidue']);

// 逐区面积默认（m²，design）：七区为躯干四肢布面代理面积，头/足为配件水位占位面积，
// 可由 moistureConfig.exposure.zoneAreaM2 覆盖（显式 0 照实生效=该位无容量）。
export const DEFAULT_EXPOSURE_ZONE_AREA_M2 = Object.freeze({
  chest: 0.12,
  abdomen: 0.10,
  upperBack: 0.12,
  lowerBack: 0.10,
  shouldersArms: 0.14,
  hipsThighs: 0.20,
  lowerLegs: 0.12,
  head: 0.02,
  feet: 0.04,
});

// 汗液进入分区分布默认（design，和为 1）：躯干背胸为主、四肢较少。
export const DEFAULT_EXPOSURE_ZONE_WEIGHTS = Object.freeze({
  chest: 0.20,
  abdomen: 0.15,
  upperBack: 0.20,
  lowerBack: 0.15,
  shouldersArms: 0.10,
  hipsThighs: 0.15,
  lowerLegs: 0.05,
});

export function createEmptySoil() {
  return { dust: 0, sebum: 0, flakes: 0, sweatResidue: 0 };
}

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function cloneSoil(raw) {
  const soil = createEmptySoil();
  if (raw === null || typeof raw !== 'object') return soil;
  for (const key of SOIL_KEYS) {
    soil[key] = finiteNonNeg(raw[key]);
  }
  return soil;
}

// 异味基质质量（design）：汗渍是主要产味底物；皮脂提供微生物底物与氧化异味来源，
// 皮屑贡献最弱。尘污计入污染但不产味（见 odorWetFactor 与本文件的更新流程）。
function substrateG(soil, coefficients) {
  if (!soil) return 0;
  return finiteNonNeg(soil.sweatResidue)
    + coefficients.sebumOdorWeight * finiteNonNeg(soil.sebum)
    + coefficients.flakesOdorWeight * finiteNonNeg(soil.flakes);
}

// 含湿因子 0–1（design）：汗湿提供完整的微生物活动水分条件；洗后清水湿/外部水湿
// 底物贫瘠，按 rinseWetMultiplier 折算。Munk 2001 只支撑「潮湿是风险条件、已洗清水湿
// 与待洗汗湿必须分开」的方向性边界，具体系数无可登记实测，故整体为 design。
function odorWetFactor({ sweatG, rinseG, otherG }, coefficients) {
  const effectiveG = finiteNonNeg(sweatG) + coefficients.rinseWetMultiplier * (finiteNonNeg(rinseG) + finiteNonNeg(otherG));
  return effectiveG / (effectiveG + coefficients.wetHalfG);
}

/**
 * Advance the odor proxy stock by dtMin minutes.
 * wetSubstrateTime = ∫ wetFactor × substrateG dt（g·min）；异味强度 = 1 − exp(−积分/half)，
 * 单调有界于 (0,1)；干燥时积分不再增长但已形成的异味不清零（汗干留味的方向性简化），
 * 清洗重置污染与积分后异味回到 0。返回 { odorWetIntegralGMin, odor }。
 */
export function stepOdor({ soil, waterTotals, odorWetIntegralGMin }, coefficients, dtMin) {
  const substrate = substrateG(soil, coefficients);
  const wetFactor = odorWetFactor(waterTotals, coefficients);
  const nextIntegral = finiteNonNeg(odorWetIntegralGMin) + dtMin * wetFactor * substrate;
  const odor = 1 - Math.exp(-nextIntegral / coefficients.odorHalfIntegralGMin);
  return { odorWetIntegralGMin: nextIntegral, odor: Math.min(1, Math.max(0, odor)) };
}

/**
 * Per-layer finite-capacity absorption of a flux. `layers` is an array of
 * { key, absorptionFraction, roomG } ordered in the direction of travel (first
 * layer met first). Returns per-layer absorbed grams and the remainder that
 * passed every layer. Unabsorbed flux continues to the next layer within the
 * same round (wicking/penetration proxy); a saturated layer (roomG <= 0) simply
 * absorbs nothing and lets the flux through.
 */
export function cascadeAbsorb(fluxG, layers) {
  const totalAbsorbedG = {};
  let remaining = finiteNonNeg(fluxG);
  for (const layer of layers) {
    if (remaining <= 0) break;
    const fraction = finiteNonNeg(layer.absorptionFraction);
    const roomG = finiteNonNeg(layer.roomG);
    const absorbG = Math.min(remaining * fraction, roomG);
    if (absorbG > 0) {
      totalAbsorbedG[layer.key] = (totalAbsorbedG[layer.key] ?? 0) + absorbG;
      remaining -= absorbG;
    }
  }
  return { totalAbsorbedG, remainingG: remaining };
}

/**
 * Skin-side transfer pool iteration: the sweat already present on the skin is the
 * pool; outward flux = pool × transferFraction per minute. Each layer (inner first)
 * absorbs up to absorptionFraction × flux, capped by its remaining capacity.
 * Flux not absorbed by an unsaturated layer is split deterministically:
 * passOnFraction of it keeps travelling outward (chain-wicking proxy) and the rest
 * returns to the skin pool; a saturated layer (roomG <= 0) cannot absorb, so all
 * of the remaining flux passes through it (saturation penetration). Returns
 * absorbed grams per layer key and the grams actually leaving the skin pool —
 * exactly the absorbed total, since returning flux never left the pool.
 */
export function sweatTransferStep(poolG, layers, transferFraction, dtMin, passOnFraction = 0.6) {
  if (poolG <= 0 || transferFraction <= 0 || dtMin <= 0) {
    return { absorbedByKey: {}, poolLossG: 0 };
  }
  const fluxG = Math.min(poolG, poolG * transferFraction * dtMin);
  const pass = Math.min(1, finiteNonNeg(passOnFraction));
  const absorbedByKey = {};
  let poolLossG = 0;
  let flux = fluxG;
  for (const layer of layers) {
    if (flux <= 0) break;
    const fraction = finiteNonNeg(layer.absorptionFraction);
    const roomG = finiteNonNeg(layer.roomG);
    const absorbG = Math.min(flux * fraction, roomG);
    if (absorbG > 0) {
      absorbedByKey[layer.key] = (absorbedByKey[layer.key] ?? 0) + absorbG;
      poolLossG += absorbG;
      flux -= absorbG;
    }
    // 不吸水和已饱和的透水层均不截留；阻断渗透由 transferFraction 控制。
    if (absorbG > 0 && absorbG < roomG) flux *= pass;
  }
  return { absorbedByKey, poolLossG };
}

// 尘沉积（design）：rateGPerM2Min × 分区面积 × dt × 遮蔽系数，只落在该位最外层在穿衣物。
export function dustDepositG({ rateGPerM2Min, areaM2, dtMin, shelteredMultiplier, environment }) {
  if (environment !== 'outdoor_exposed' && environment !== 'outdoor_sheltered') return 0;
  const shelter = environment === 'outdoor_sheltered' ? shelteredMultiplier : 1;
  return finiteNonNeg(rateGPerM2Min) * finiteNonNeg(areaM2) * finiteNonNeg(dtMin) * shelter;
}

// 皮脂/皮屑转移（design）：皮肤分区产生量 rate × 面积 × dt，其中 contactFraction
// 份额转移到最内层在穿衣物；返回转入量（其余不计入衣物账）。
export function skinSoilTransferG({ rateGPerM2Min, areaM2, dtMin, contactFraction }) {
  return finiteNonNeg(rateGPerM2Min) * finiteNonNeg(areaM2) * finiteNonNeg(dtMin) * finiteNonNeg(contactFraction);
}

// Magnus，单位 kPa。用于比较环境与近肤表面的水汽压。
export function saturationPressureKpa(temperatureC) {
  if (temperatureC <= -243.04) return 0;
  return 0.61094 * Math.exp(17.625 * (temperatureC / (243.04 + temperatureC)));
}

// design：在穿被动蒸发率是上限，按近肤 32°C 和 2 kPa 参考压差折减。
// 只计算皮肤和衣物的水分去向，身体冷却由 thermoregulation 单独结算。
export function exposureDryingFraction(climate) {
  const { airTemperatureC, relativeHumidityPct } = climate ?? {};
  if (!Number.isFinite(airTemperatureC) || !Number.isFinite(relativeHumidityPct)) return 1;
  const deficit = saturationPressureKpa(32) - relativeHumidityPct / 100 * saturationPressureKpa(airTemperatureC);
  return Math.min(1, Math.max(0, deficit / 2));
}

export const DEFAULT_WIND_10M_TO_LOCAL_FACTOR = 0.6;
export const DEFAULT_SHELTERED_WIND_MULTIPLIER = 0.25;
export const DEFAULT_DRYING_WIND_GAIN_PER_MS = 0.2;
export const DEFAULT_DRYING_MAX_WIND_MULTIPLIER = 2.5;

/**
 * design：将 10 m 气象风速或室内气流折算为人体/织物表面的局部有效风速（m/s）。
 * - indoor：只读 climate.indoor.airSpeedMs，室外天气永不越界覆盖室内微环境。
 * - outdoor_exposed：仅在 outdoor 未过期（stale !== true）时按 10 m → 局部高度折减系数换算。
 * - outdoor_sheltered：在未过期基础上再乘遮蔽衰减系数。
 */
export function resolveEffectiveLocalWindMs(climate, {
  context = null,
  wind10mToLocalFactor = DEFAULT_WIND_10M_TO_LOCAL_FACTOR,
  shelteredWindMultiplier = DEFAULT_SHELTERED_WIND_MULTIPLIER,
} = {}) {
  const rawContext = context ?? climate?.exposure?.environment;
  const effectiveContext = rawContext === 'outdoor_exposed' || rawContext === 'outdoor_sheltered'
    ? rawContext
    : 'indoor';

  if (effectiveContext === 'indoor') {
    const indoorSpeed = climate?.indoor?.airSpeedMs;
    if (typeof indoorSpeed === 'number' && Number.isFinite(indoorSpeed) && indoorSpeed >= 0) {
      return {
        localWindMs: indoorSpeed,
        source: 'indoor_air_speed',
        windSpeed10mMs: null,
      };
    }
    return {
      localWindMs: null,
      source: 'none',
      windSpeed10mMs: null,
    };
  }

  const outdoor = climate?.outdoor;
  const rawWind10m = outdoor?.windSpeed10mMs;
  if (
    outdoor?.stale === true
    || typeof rawWind10m !== 'number'
    || !Number.isFinite(rawWind10m)
    || rawWind10m < 0
  ) {
    return {
      localWindMs: null,
      source: 'none',
      windSpeed10mMs: null,
    };
  }

  const heightFactor = typeof wind10mToLocalFactor === 'number' && Number.isFinite(wind10mToLocalFactor) && wind10mToLocalFactor >= 0
    ? wind10mToLocalFactor
    : DEFAULT_WIND_10M_TO_LOCAL_FACTOR;
  const shelterFactor = effectiveContext === 'outdoor_sheltered'
    ? (typeof shelteredWindMultiplier === 'number' && Number.isFinite(shelteredWindMultiplier) && shelteredWindMultiplier >= 0
      ? shelteredWindMultiplier
      : DEFAULT_SHELTERED_WIND_MULTIPLIER)
    : 1;

  return {
    localWindMs: rawWind10m * heightFactor * shelterFactor,
    source: effectiveContext === 'outdoor_sheltered' ? 'outdoor_sheltered_10m' : 'outdoor_exposed_10m',
    windSpeed10mMs: rawWind10m,
  };
}

/**
 * design：局部布面风速对织物/表皮蒸发速率的有界对流倍率（1 + gain × v_local，受上限截断）。
 */
export function windDryingMultiplier(localWindMs, {
  windGainPerMs = DEFAULT_DRYING_WIND_GAIN_PER_MS,
  maxWindMultiplier = DEFAULT_DRYING_MAX_WIND_MULTIPLIER,
} = {}) {
  if (typeof localWindMs !== 'number' || !Number.isFinite(localWindMs) || localWindMs <= 0) {
    return 1;
  }
  const gain = typeof windGainPerMs === 'number' && Number.isFinite(windGainPerMs) && windGainPerMs >= 0
    ? windGainPerMs
    : DEFAULT_DRYING_WIND_GAIN_PER_MS;
  const maxMult = typeof maxWindMultiplier === 'number' && Number.isFinite(maxWindMultiplier) && maxWindMultiplier >= 1
    ? maxWindMultiplier
    : DEFAULT_DRYING_MAX_WIND_MULTIPLIER;
  return Math.min(maxMult, 1 + gain * localWindMs);
}
