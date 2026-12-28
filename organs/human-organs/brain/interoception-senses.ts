/*
 * 部位 `interoception` 各感觉通道计算纯模块：
 * 分为基础七路/性反应通道（`computeBaseChannels`）与依赖 discomfort 的次级通道（`computeSecondaryChannels`）。
 */
import {
  finiteOr,
  getThermalProfile,
  hasParameterOverride,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import { appliedThermalOffsetsC } from '../../../lib/thermoregulation-fever.ts';
import {
  clamp,
  clampMm,
  clampOrFallback,
  isFiniteNumber,
  isPlainRecord,
  localSetpointId,
  muscleRegionBaselines,
  type InteroceptionIO,
  type InteroceptionParams,
  type InteroceptionState,
} from './interoception-params.ts';

export type BaseChannels = {
  hunger: number;
  fullness: number;
  delayedSatietyMm: number;
  mealTerminationDriveMm: number;
  energyToneMm: number;
  thirst: number;
  oralThirstReliefFraction: number;
  volumeThirstMm: number;
  osmoticThirstMm: number;
  volumeThirstMarked: boolean;
  oralThirstReliefMm: number;
  oralThirstReliefActive: boolean;
  urinaryUrgency: number;
  uterineCrampMm: number;
  mammaryFullness: number;
  esophagealChoking: number;
  sexualArousalMm: number;
  afterglowMm: number;
};

export type SecondaryChannels = {
  dyspneaMm: number;
  stressMm: number;
  acuteStressMm: number;
  slowStressMm: number;
  sleepinessMm: number;
  dryMouthMm: number;
  libidoMm: number;
  ovarianEstradiolLaggedPmolL: number | null;
  ovarianProgesteroneLaggedNmolL: number | null;
  bowelUrgencyMm: number;
  heatMm: number;
  coldMm: number;
  warmthSeekingMm: number;
  coolingSeekingMm: number;
  hypocalcemiaMm: number;
  hypercalcemiaMm: number;
  hypoglycemiaMm: number;
  palpitationMm: number;
  sweatDampMm: number;
  muscleFatigueMm: number;
  muscleFatigueAcuteMm: number;
  hedonicCalmMm: number;
  painMm: number;
};

function computeMuscleGlycogenDepletion(io: InteroceptionIO): number {
  let totalGlycogen = 0;
  let loadedBaselineTotal = 0;
  for (const [regionId, baselineG] of muscleRegionBaselines) {
    const region = io.read(regionId);
    const glycogenG = region?.glycogenG;
    if (!isFiniteNumber(glycogenG)) continue;
    totalGlycogen += Math.max(0, glycogenG);
    loadedBaselineTotal += scaleByBodyWeight(baselineG);
  }
  if (loadedBaselineTotal <= 0 || totalGlycogen >= loadedBaselineTotal) return 0;
  return clamp((1 - totalGlycogen / loadedBaselineTotal) * 100, 0, 100);
}

export function computeBaseChannels(
  io: InteroceptionIO,
  prevInteroception: Readonly<Partial<InteroceptionState>> | null | undefined,
  params: InteroceptionParams,
  options: {
    dtMin: number;
    nsfwSexualEnabled: boolean;
    nsfwLactationEnabled: boolean;
  },
): BaseChannels {
  const { dtMin, nsfwSexualEnabled, nsfwLactationEnabled } = options;

  const stomachSensory = io.read('stomachSensory');
  const mechanical = clamp(finiteOr(stomachSensory?.mechanical, 0), 0, 1);
  const overfullnessMm = clamp(finiteOr(stomachSensory?.overfullnessMm, 0), 0, 100);
  const ghrelin = Math.max(0, finiteOr(io.read('stomachGhrelin')?.relativeConcentration, 1));
  const nutrient = Math.max(0, finiteOr(io.read('duodenum')?.nutrientExposure, 0));
  const rawLeptinRelative = io.read('energyBalance')?.leptinRelative;
  const leptinDelta = isFiniteNumber(rawLeptinRelative) && rawLeptinRelative >= 0
    ? rawLeptinRelative - 1
    : 0;
  const hungerLeptinTerm = params.hungerLeptinSuppressionGain * leptinDelta;
  const fullnessLeptinTerm = params.fullnessLeptinGain * leptinDelta;
  const prevDelayedSatietyMm = clampMm(finiteOr(prevInteroception?.delayedSatietyMm, 0));
  const delayedSatietyTargetMm = clamp(
    params.delayedSatietyGainMm * (nutrient / params.delayedSatietyReferenceExposureKcalPerMin),
    0,
    100,
  );
  const delayedSatietyHalfTimeMin = delayedSatietyTargetMm > prevDelayedSatietyMm
    ? params.delayedSatietyAttackHalfTimeMin
    : params.delayedSatietyReleaseHalfTimeMin;
  const delayedSatietyMm = clampMm(
    dtMin <= 0
      ? prevDelayedSatietyMm
      : delayedSatietyTargetMm
        + (prevDelayedSatietyMm - delayedSatietyTargetMm)
          * Math.pow(0.5, dtMin / delayedSatietyHalfTimeMin),
  );
  const mealTerminationDriveMm = clamp(
    Math.max(0, delayedSatietyMm - params.mealTerminationOnsetMm) * params.mealTerminationGain,
    0,
    100,
  );
  const energyToneMm = clamp(
    params.energyToneBaselineMm + params.energyToneLeptinGain * leptinDelta,
    0,
    100,
  );
  const fullnessDelayedSatietyTerm = params.fullnessDelayedSatietyGain * delayedSatietyMm;
  const hunger = clampOrFallback(
    params.hungerBaseline
      + params.hungerGhrelinGain * (ghrelin - 1)
      + params.hungerMechanicalGain * mechanical
      + params.hungerNutrientGain * nutrient
      + (hungerLeptinTerm === 0 ? 0 : -hungerLeptinTerm),
    params.hungerBaseline,
  );
  const fullness = clampOrFallback(
    params.fullnessBaseline
      + params.fullnessGhrelinGain * (ghrelin - 1)
      + params.fullnessMechanicalGain * mechanical
      + params.fullnessOverfullnessGainMm * overfullnessMm
      + params.fullnessNutrientGain * nutrient
      + params.fullnessIncretinGain * nutrient
        / (nutrient + params.fullnessIncretinHalfSaturationKcalPerMin)
      + (fullnessLeptinTerm === 0 ? 0 : fullnessLeptinTerm)
      + (fullnessDelayedSatietyTerm === 0 ? 0 : fullnessDelayedSatietyTerm),
    params.fullnessBaseline,
  );
  const thirstReading = io.read('hypothalamusThirst');
  const slowThirstMm = clampMm(finiteOr(thirstReading?.thirst, params.thirstFallbackMm));
  const osmoticComponentMm = typeof thirstReading?.osmoticComponentMm === 'number'
    && Number.isFinite(thirstReading.osmoticComponentMm)
    && thirstReading.osmoticComponentMm >= 0
    ? thirstReading.osmoticComponentMm
    : 0;
  const volumeComponentMm = typeof thirstReading?.volumeComponentMm === 'number'
    && Number.isFinite(thirstReading.volumeComponentMm)
    && thirstReading.volumeComponentMm >= 0
    ? thirstReading.volumeComponentMm
    : 0;
  const roundStartSeconds = io.read()?.simulatedSeconds;
  const stomach = io.read('stomach');
  // A snapshot may retain a removed provider's state. Only use the preceding round's intake.
  const deliveredWaterMl = isFiniteNumber(stomach?.lastIntakeAt)
    && stomach.lastIntakeAt === roundStartSeconds
    ? Math.max(0, finiteOr(stomach.deliveredWaterMl, 0))
    : 0;
  const projectedAt = prevInteroception?.thirstProjectionAtSimulatedSeconds;
  const gapMin = isFiniteNumber(projectedAt) && projectedAt >= 0
    && isFiniteNumber(roundStartSeconds) && projectedAt < roundStartSeconds
    ? (roundStartSeconds - projectedAt) / 60
    : 0;
  const roundStartRelief = clamp(finiteOr(prevInteroception?.oralThirstReliefFraction, 0), 0, 1)
    * Math.pow(0.5, gapMin / params.oralReliefHalfTimeMin);
  const doseFraction = -Math.expm1(-Math.LN2 * deliveredWaterMl / params.oralReliefHalfDoseMl);
  const oralThirstReliefFraction = (roundStartRelief + (1 - roundStartRelief) * doseFraction)
    * Math.pow(0.5, dtMin / params.oralReliefHalfTimeMin);
  const thirst = slowThirstMm * (1 - oralThirstReliefFraction);
  const componentTotal = osmoticComponentMm + volumeComponentMm;
  const volumeShare = componentTotal > 0
    ? clamp(volumeComponentMm / componentTotal, 0, 1)
    : 0;
  const volumeThirstMm = clamp(thirst * volumeShare, 0, 100);
  const osmoticThirstMm = clamp(thirst - volumeThirstMm, 0, 100);
  const volumeThirstMarked = volumeThirstMm > 0
    && volumeThirstMm >= params.volumeMarkedMm
    && volumeShare >= params.volumeShareThreshold;
  const oralThirstReliefMm = clamp(slowThirstMm - thirst, 0, 100);
  const oralThirstReliefActive = oralThirstReliefFraction > 0
    && oralThirstReliefMm >= params.oralReliefMarkedMm;
  const bladderVolume = Math.max(0, finiteOr(io.read('bladder')?.volumeMl, 0));
  const urinaryUrgency = clampOrFallback(
    (100 * bladderVolume) / params.urinaryUrgencyReferenceVolumeMl,
    0,
  );
  const uterineCrampMm = clamp(finiteOr(io.read('uterus')?.crampMm, 0), 0, 100);
  const mammaryFullness = nsfwLactationEnabled
    ? clamp(finiteOr(io.read('mammaryGlands')?.fullnessMm, 0), 0, 100)
    : 0;
  const esophagealChoking = clamp(finiteOr(io.read('esophagus')?.chokingMm, 0), 0, 100);
  const sexualResponse = io.read('sexualResponse');
  const sexualArousalMm = nsfwSexualEnabled
    ? clamp(finiteOr(sexualResponse?.arousalMm, 0), 0, 100)
    : 0;
  const afterglowMm = nsfwSexualEnabled
    ? clamp(finiteOr(sexualResponse?.afterglowMm, 0), 0, 100)
    : 0;

  return {
    hunger,
    fullness,
    delayedSatietyMm,
    mealTerminationDriveMm,
    energyToneMm,
    thirst,
    oralThirstReliefFraction,
    volumeThirstMm,
    osmoticThirstMm,
    volumeThirstMarked,
    oralThirstReliefMm,
    oralThirstReliefActive,
    urinaryUrgency,
    uterineCrampMm,
    mammaryFullness,
    esophagealChoking,
    sexualArousalMm,
    afterglowMm,
  };
}

export function computeSecondaryChannels(
  io: InteroceptionIO,
  prevInteroception: Readonly<Partial<InteroceptionState>> | null | undefined,
  params: InteroceptionParams,
  options: {
    dtMin: number;
    nsfwSexualEnabled: boolean;
    discomfort: number;
    sexualArousalMm: number;
    afterglowMm: number;
    uterineCrampMm?: number;
  },
): SecondaryChannels {
  const { dtMin, nsfwSexualEnabled, discomfort, sexualArousalMm, afterglowMm } = options;

  const oxygenDeficit = finiteOr(io.read('bloodOxygen')?.oxygenDeficit, 0);
  const dyspneaMm = clamp(100 * oxygenDeficit, 0, 100);
  const rawAdrenal = io.read('adrenal');
  const rawCortisolNmolL = rawAdrenal?.cortisolNmolL;
  const cortisolSane = isFiniteNumber(rawCortisolNmolL) ? Math.max(0, rawCortisolNmolL) : 0;
  const cortisolRelative = isFiniteNumber(rawCortisolNmolL)
    ? Math.max(0, rawCortisolNmolL) / 180
    : 0;
  const rawSympatheticMm = (io as { read(id: string): Readonly<{ sympatheticMm?: unknown }> | undefined }).read('autonomic')?.sympatheticMm;
  const sympatheticMm = isFiniteNumber(rawSympatheticMm) ? clamp(rawSympatheticMm, 0, 100) : 0;
  const acuteStressMm = clamp(sympatheticMm * params.stressSympatheticWeight, 0, 100);
  const slowStressMm = clamp(
    params.stressCortisolGainMmPerRatio
      * (cortisolSane / params.stressCortisolReferenceNmolL - 1),
    0,
    100,
  );
  const rawStressMm = Math.max(acuteStressMm, slowStressMm);
  const reward = io.read('reward');
  const hasReward = isPlainRecord(reward);
  const wantingMm = hasReward ? clamp(finiteOr(reward.wantingMm, 0), 0, 100) : 0;
  const hedonicMm = hasReward ? clamp(finiteOr(reward.hedonicMm, 0), 0, 100) : 0;
  const satietyMm = hasReward ? clamp(finiteOr(reward.satietyMm, 0), 0, 100) : 0;
  const hedonicCalmMm = clamp(
    0.85 * Math.max(0, hedonicMm - 15) + 0.55 * afterglowMm - 0.5 * rawStressMm,
    0,
    100,
  );
  const stressMm = clamp(rawStressMm - 0.2 * hedonicCalmMm, 0, 100);

  const activity = io.read('physicalActivity');
  const remainingExerciseMin = Math.max(0, finiteOr(activity?.remainingExerciseMin, 0));
  const activityIntensity = clamp(finiteOr(activity?.intensity, 0), 0, 1);
  const exercising = remainingExerciseMin > 0 && activityIntensity > 0;
  const moderateOrHigherExercise = remainingExerciseMin > 0
    && activityIntensity >= params.palpitationMinExerciseIntensity;

  const pineal = io.read('pineal');
  const melatoninRelative = finiteOr(pineal?.melatoninRelative, 0);
  const melatoninMm = clamp((100 * (melatoninRelative - 0.2)) / 1.6, 0, 100);
  const sleep = io.read('sleep');
  const arousalAntagonismMm = (!isPlainRecord(sleep) || sleep.sleeping === true)
    ? 0
    : (
      params.sleepinessSympatheticSuppressionWeight * sympatheticMm
      + (exercising ? params.sleepinessExerciseSuppressionGain * activityIntensity : 0)
      + params.sleepinessArousalSuppressionWeight * sexualArousalMm
      + params.sleepinessCortisolSuppressionGain * Math.max(0, cortisolRelative - 1.3)
    );
  let sleepinessMm: number;
  if (!isPlainRecord(sleep)) {
    sleepinessMm = melatoninMm;
  } else {
    const rawOnsetDriveMm = sleep.sleepOnsetDriveMm;
    const sleepOnsetDriveMm = isFiniteNumber(rawOnsetDriveMm)
      ? clamp(rawOnsetDriveMm, 0, 100)
      : clamp(finiteOr(sleep.sleepPressureMm, 0), 0, 100);
    const rawInertiaMm = sleep.sleeping === true ? 0 : clamp(finiteOr(sleep.sleepInertiaMm, 0), 0, 100);
    const effectiveInertiaMm = rawInertiaMm
      * clamp(1 - sympatheticMm / 100, 0, 1)
      * (exercising ? 0.4 : 1);
    const baseSleepiness = isPlainRecord(pineal)
      ? clamp(
        params.sleepinessMelatoninWeight * melatoninMm + params.sleepinessPressureWeight * sleepOnsetDriveMm,
        0,
        100,
      )
      : sleepOnsetDriveMm;
    const calmSleepinessNudgeMm = sleep.sleeping === true ? 0 : 0.12 * hedonicCalmMm;
    sleepinessMm = clamp(
      baseSleepiness - arousalAntagonismMm + params.sleepinessInertiaWeight * effectiveInertiaMm + calmSleepinessNudgeMm,
      0,
      100,
    );
  }

  const mouthMoistureMm = io.read('salivaryGlands')?.mouthMoistureMm;
  const dryMouthMm = isFiniteNumber(mouthMoistureMm)
    ? clamp(100 - mouthMoistureMm, 0, 100)
    : 0;
  const rawTestosterone = io.read('testes')?.testosteroneRelative;
  const hasTestes = isFiniteNumber(rawTestosterone);
  const ovaries = io.read('ovaries');
  const hasOvaries = !hasTestes && isPlainRecord(ovaries);
  const rawGlucoseConcentrationMgDl = io.read('glucose')?.concentrationMgDl;
  const hypoglycemiaMm = isFiniteNumber(rawGlucoseConcentrationMgDl)
    ? clamp(
      (params.hypoglycemiaThresholdMgDl - rawGlucoseConcentrationMgDl) * params.hypoglycemiaGainMmPerMgDl,
      0,
      100,
    )
    : 0;
  let ovarianEstradiolLaggedPmolL: number | null = null;
  let ovarianProgesteroneLaggedNmolL: number | null = null;
  let endocrineLibidoMm = 0;
  if (hasTestes) {
    endocrineLibidoMm = rawTestosterone > 0
      ? clamp(
        params.maleLibidoMaxMm
          / (1 + Math.pow(params.maleLibidoHalfSaturationRelative / rawTestosterone, params.maleLibidoHillCoefficient)),
        0,
        100,
      )
      : 0;
  } else if (hasOvaries) {
    const estradiolPmolL = Math.max(0, finiteOr(ovaries.estradiolPmolL, 140));
    const progesteroneNmolL = Math.max(0, finiteOr(ovaries.progesteroneNmolL, 1));
    // null survives Gateway default fill, so missing legacy saves hydrate cleanly without dipping to 0.
    const prevLaggedE2 = isFiniteNumber(prevInteroception?.ovarianEstradiolLaggedPmolL)
      ? Math.max(0, prevInteroception.ovarianEstradiolLaggedPmolL)
      : null;
    const prevLaggedP4 = isFiniteNumber(prevInteroception?.ovarianProgesteroneLaggedNmolL)
      ? Math.max(0, prevInteroception.ovarianProgesteroneLaggedNmolL)
      : null;
    const dtHours = dtMin / 60;
    ovarianEstradiolLaggedPmolL = prevLaggedE2 === null || params.ovarianEstradiolLagHalfTimeHours <= 0 || dtHours <= 0
      ? estradiolPmolL
      : estradiolPmolL
        + (prevLaggedE2 - estradiolPmolL) * Math.pow(0.5, dtHours / params.ovarianEstradiolLagHalfTimeHours);
    ovarianProgesteroneLaggedNmolL = prevLaggedP4 === null || params.ovarianProgesteroneLagHalfTimeHours <= 0 || dtHours <= 0
      ? progesteroneNmolL
      : progesteroneNmolL
        + (prevLaggedP4 - progesteroneNmolL) * Math.pow(0.5, dtHours / params.ovarianProgesteroneLagHalfTimeHours);
    const estradiolDrive = 20
      + 48 * Math.pow(Math.max(0, ovarianEstradiolLaggedPmolL - 120) / 700, 0.75);
    const progesteroneSuppression = 1.15 * Math.max(0, ovarianProgesteroneLaggedNmolL - 4);
    endocrineLibidoMm = clamp(estradiolDrive - progesteroneSuppression, 0, 100);
  }
  const prolactinNgMl = Math.max(0, finiteOr(io.read('pituitary')?.prolactinNgMl, 8));
  const wantingBoostMm = hasReward ? 0.25 * Math.max(0, wantingMm - 25) : 0;
  const satietyPenaltyMm = hasReward ? 0.45 * satietyMm : 0;
  const prolactinPenaltyMm = 0.7 * Math.max(0, prolactinNgMl - 15);
  const sleepinessLibidoPenaltyMm = params.libidoSleepinessPenaltyGain
    * Math.max(0, sleepinessMm - params.libidoSleepinessOnsetMm);
  const physioLibidoPenaltyMm = 0.5 * discomfort
    + 0.5 * hypoglycemiaMm
    + 0.35 * Math.max(0, stressMm - 25)
    + sleepinessLibidoPenaltyMm;
  const cueDesireMm = finiteOr(io.readPublished?.('sexualDesire')?.cueDesireMm, 0);
  const libidoMm = nsfwSexualEnabled
    ? clamp(
      endocrineLibidoMm + wantingBoostMm + cueDesireMm - satietyPenaltyMm - prolactinPenaltyMm - physioLibidoPenaltyMm,
      0,
      100,
    )
    : 0;
  const colon = io.read('colon');
  const rawBowelUrgencyMm = colon?.bowelUrgencyMm;
  const stoolG = Math.max(0, finiteOr(colon?.stoolG, 0));
  const bowelUrgencyMm = isFiniteNumber(rawBowelUrgencyMm)
    ? clamp(rawBowelUrgencyMm, 0, 100)
    : clamp(
      (100 * stoolG) / params.bowelUrgencyReferenceStoolG,
      0,
      100,
    );
  const colonDiscomfortMm = clamp(finiteOr(colon?.discomfortMm, 0), 0, 100);
  const uterineCrampMm = clamp(finiteOr(options.uterineCrampMm, 0), 0, 100);
  const thermoregulation = io.read('thermoregulation');
  const { baselineCoreC, coreBandRelative, normalCoreMinC, normalCoreMaxC } = io.getThermalProfile?.() ?? getThermalProfile();
  const thermoSetpointC = finiteOr(thermoregulation?.setpointC, params.thermoregulationSetpointC);
  let coreTemperatureC = finiteOr(thermoregulation?.coreTemperatureC, thermoSetpointC);
  let heatThresholdC: number;
  let coldThresholdC: number;
  if (coreBandRelative) {
    // 相对模式：以本体基线为中心、正常带上下界给偏置；显式局部设定点仍可替代中心。
    const referenceC = hasParameterOverride(localSetpointId) ? params.thermoregulationSetpointC : baselineCoreC;
    const relativeSetpointC = finiteOr(thermoregulation?.setpointC, referenceC);
    coreTemperatureC = finiteOr(thermoregulation?.coreTemperatureC, referenceC);
    heatThresholdC = Math.max(referenceC, relativeSetpointC) + (normalCoreMaxC - baselineCoreC);
    const coldReferenceC = sleep?.sleeping === true ? Math.min(referenceC, relativeSetpointC) : referenceC;
    coldThresholdC = coldReferenceC + (normalCoreMinC - baselineCoreC);
  } else {
    // legacy 模式：未提供新核心参考，保持固定体感参照的旧公式与数值。
    heatThresholdC = Math.max(params.thermoregulationSetpointC, thermoSetpointC);
    coldThresholdC = sleep?.sleeping === true
      ? Math.min(params.thermoregulationSetpointC, thermoSetpointC)
      : params.thermoregulationSetpointC;
  }
  const { feverSetpointOffsetC: feverOffsetC, lutealSetpointOffsetC: lutealOffsetC } = appliedThermalOffsetsC(io);
  const pyrogenicDrive = clamp(
    finiteOr(io.readPublished?.('feverDrive')?.pyrogenicDrive, 0),
    0,
    1,
  );
  const inflammatoryPainMm = clamp(params.painInflammatoryMaxMm * pyrogenicDrive, 0, 100);
  const crampPainMm = clamp(params.painUterineCrampGain * uterineCrampMm, 0, 100);
  const bowelPainMm = clamp(params.painBowelDiscomfortGain * colonDiscomfortMm, 0, 100);
  const painMm = clamp(Math.max(inflammatoryPainMm, crampPainMm, bowelPainMm), 0, 100);
  const thermalOffsetC = feverOffsetC + lutealOffsetC;
  const heatMm = clamp(
    params.temperatureReadoutGainMmPerC * (coreTemperatureC - (heatThresholdC + thermalOffsetC)),
    0,
    100,
  );
  const coldMm = clamp(
    params.temperatureReadoutGainMmPerC * (coldThresholdC + thermalOffsetC - coreTemperatureC),
    0,
    100,
  );
  // 冷热寻求只是同轮 heatMm/coldMm 的线性动机代理读数，继承 fever/luteal 偏移与既有阈值，
  // 不改 heatMm/coldMm、thermoregulation、核心温、衣物或气候，也不自动触发行为。
  const warmthSeekingMm = clamp(
    params.thermalSeekingColdGain * Math.max(0, coldMm - params.thermalSeekingColdOnsetMm),
    0,
    100,
  );
  const coolingSeekingMm = clamp(
    params.thermalSeekingHeatGain * Math.max(0, heatMm - params.thermalSeekingHeatOnsetMm),
    0,
    100,
  );
  const bloodCalciumMgDl = finiteOr(
    io.read('bloodCalcium')?.mgDl,
    params.calciumReferenceMgDl,
  );
  const hypocalcemiaMm = clamp(
    params.calciumReadoutGainMmPerMgDl * (params.calciumReferenceMgDl - bloodCalciumMgDl),
    0,
    100,
  );
  const hypercalcemiaMm = clamp(
    params.calciumReadoutGainMmPerMgDl * (bloodCalciumMgDl - params.calciumReferenceMgDl),
    0,
    100,
  );

  const rawHeartRatePerMin = io.read('heart')?.heartRatePerMin;
  const hrPart = !moderateOrHigherExercise && isFiniteNumber(rawHeartRatePerMin)
    ? clamp(
      (rawHeartRatePerMin - params.palpitationRestHrThresholdPerMin) * params.palpitationHrGainMmPerBpm,
      0,
      100,
    )
    : 0;
  const rawSystolicMmHg = io.read('blood')?.systolicMmHg;
  const bpPart = isFiniteNumber(rawSystolicMmHg)
    ? clamp(
      (params.palpitationSbpThresholdMmHg - rawSystolicMmHg) * params.palpitationSbpGainMmPerMmHg,
      0,
      100,
    )
    : 0;
  const sympPart = !moderateOrHigherExercise
    ? clamp(
      (sympatheticMm - params.palpitationSympatheticThresholdMm) * params.palpitationSympatheticGain,
      0,
      100,
    )
    : 0;
  const palpitationMm = Math.max(hrPart, bpPart, sympPart);

  const prevSweatDamp = clamp(finiteOr(prevInteroception?.sweatDampMm, 0), 0, 100);
  const skin = io.read('skin');
  const sweatVolumeMl = Math.max(0, finiteOr(skin?.sweatVolumeMl, 0));
  const sweatRateMlMin = skin !== undefined && dtMin > 0 ? sweatVolumeMl / dtMin : 0;
  // 按体重缩放室内最大有效蒸发参考上限，将实时汗率折算为 Gagge 皮肤湿润度稳态平衡目标，防止停活动后过冲
  const targetSweatDampMm = clamp(
    100 * (sweatRateMlMin / Math.max(0.1, params.sweatDampReferenceEvapRateMlMin)),
    0,
    100,
  );
  const sweatDampMm = dtMin > 0
    ? clamp(
      targetSweatDampMm
        + (prevSweatDamp - targetSweatDampMm) * Math.pow(0.5, dtMin / params.sweatDampHalfTimeMin),
      0,
      100,
    )
    : prevSweatDamp;

  const muscleCondition = io.read('muscleCondition');
  const hasMuscleCondition = isPlainRecord(muscleCondition);
  // 轮初 muscleCondition 缺席或数值非法时按中性回退：耐力指数基线 1、恢复债 0。
  const rawEnduranceIndex = hasMuscleCondition ? muscleCondition.enduranceIndex : undefined;
  const enduranceIndex = isFiniteNumber(rawEnduranceIndex) && rawEnduranceIndex >= 0
    ? Math.max(0, rawEnduranceIndex)
    : 1;
  const recoveryDebt = hasMuscleCondition
    ? clamp(finiteOr(muscleCondition.recoveryDebt, 0), 0, 1)
    : 0;
  const enduranceRelief = params.muscleFatigueEnduranceRelief;
  const fatigueGainScale = enduranceRelief === null
    ? 1
    : clamp(1 - enduranceRelief * Math.max(0, enduranceIndex - 1), 0, 1);
  const recoveryDebtProlongation = params.muscleFatigueRecoveryDebtProlongation;
  const fatigueHalfTimeMin = recoveryDebtProlongation === null
    ? params.muscleFatigueHalfTimeMin
    : params.muscleFatigueHalfTimeMin * (1 + recoveryDebtProlongation * recoveryDebt);

  const depletionMm = params.muscleFatigueDepletionWeight * computeMuscleGlycogenDepletion(io);
  const savedAcuteMm = prevInteroception?.muscleFatigueAcuteMm;
  // null survives the Gateway's default fill, so missing legacy state is not mistaken for zero.
  const prevAcuteMm = isFiniteNumber(savedAcuteMm)
    ? Math.max(0, savedAcuteMm)
    : Math.max(0, clampMm(finiteOr(prevInteroception?.muscleFatigueMm, 0)) - depletionMm);
  const activeMin = Math.min(dtMin, remainingExerciseMin);
  const activeExponent = -Math.LN2 * activeMin / fatigueHalfTimeMin;
  const effectiveActiveMin = activeExponent === 0
    ? activeMin
    : activeMin * (Math.expm1(activeExponent) / activeExponent);
  const muscleFatigueAcuteMm = prevAcuteMm * Math.pow(0.5, dtMin / fatigueHalfTimeMin)
    + params.muscleFatigueExerciseGainMmPerMin * activityIntensity * effectiveActiveMin * fatigueGainScale
      * Math.pow(0.5, (dtMin - activeMin) / fatigueHalfTimeMin);
  const muscleFatigueMm = clampMm(muscleFatigueAcuteMm + depletionMm);

  return {
    dyspneaMm,
    stressMm,
    acuteStressMm,
    slowStressMm,
    sleepinessMm,
    dryMouthMm,
    libidoMm,
    ovarianEstradiolLaggedPmolL,
    ovarianProgesteroneLaggedNmolL,
    bowelUrgencyMm,
    heatMm,
    coldMm,
    warmthSeekingMm,
    coolingSeekingMm,
    hypocalcemiaMm,
    hypercalcemiaMm,
    hypoglycemiaMm,
    palpitationMm,
    sweatDampMm,
    muscleFatigueMm,
    muscleFatigueAcuteMm,
    hedonicCalmMm,
    painMm,
  };
}
