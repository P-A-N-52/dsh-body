/*
 * 部位 `interoception` 参数加载与共享类型/基础数值工具。
 * 所有参数集中经 `lib/parameters.js` 只读加载自 `interoception.parameters.json`。
 */
import {
  getThermalProfile,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import type { PublishedThermalInput } from './thermoregulation-fever.ts';

export type ExtensibleSensation = {
  intensityMm: number;
  urgent?: boolean;
  nsfw?: boolean;
  contextText?: string;
  wakeText?: string;
};

export type InteroceptionState = {
  hunger: number;
  fullness: number;
  delayedSatietyMm: number;
  mealTerminationDriveMm: number;
  energyToneMm: number;
  thirst: number;
  oralThirstReliefFraction: number | null;
  thirstProjectionAtSimulatedSeconds: number | null;
  volumeThirstMm: number;
  osmoticThirstMm: number;
  volumeThirstMarked: boolean;
  oralThirstReliefMm: number;
  oralThirstReliefActive: boolean;
  urinaryUrgency: number;
  discomfort: number;
  sexualArousalMm: number;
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
  muscleFatigueAcuteMm: number | null;
  uterineCrampMm: number;
  mammaryFullnessMm: number;
  hedonicCalmMm: number;
  painMm: number;
  sensations?: Record<string, ExtensibleSensation>;
};

export type SensoryReading = {
  mechanical?: number;
  overfullnessMm?: number;
};

export type GhrelinReading = {
  relativeConcentration?: number;
};

export type DuodenumReading = {
  nutrientExposure?: number;
};

export type ThirstReading = {
  thirst?: number;
  osmoticComponentMm?: number;
  volumeComponentMm?: number;
};

export type StomachWaterReading = {
  deliveredWaterMl?: number;
  lastIntakeAt?: number | null;
};

export type BladderReading = {
  volumeMl?: number;
};

export type UterusReading = {
  crampMm?: number;
};

export type MammaryGlandsReading = {
  fullnessMm?: number;
};

export type SexualResponseReading = {
  arousalMm?: number;
  afterglowMm?: number;
};

export type BloodOxygenReading = {
  oxygenDeficit?: number;
};

export type AdrenalReading = {
  cortisolNmolL?: number;
};

export type OvariesReading = {
  estradiolPmolL?: number;
  progesteroneNmolL?: number;
};

export type PituitaryReading = {
  prolactinNgMl?: number;
};

export type RewardReading = {
  wantingMm?: number;
  hedonicMm?: number;
  satietyMm?: number;
};

export type PinealReading = {
  melatoninRelative?: number;
};

export type SleepReading = {
  sleepPressureMm?: unknown;
  sleepOnsetDriveMm?: unknown;
  sleeping?: unknown;
  sleepInertiaMm?: unknown;
};

export type SalivaryGlandsReading = {
  mouthMoistureMm?: number;
};

export type TestesReading = {
  testosteroneRelative?: number;
};

export type ThermoregulationReading = {
  coreTemperatureC?: unknown;
  setpointC?: unknown;
};

export type BloodCalciumReading = {
  mgDl?: number;
};

export type EsophagusReading = {
  chokingMm?: number;
};

export type ColonReading = {
  stoolG?: number;
  bowelUrgencyMm?: number;
  discomfortMm?: unknown;
};

export type GlucoseReading = {
  concentrationMgDl?: unknown;
};

export type HeartReading = {
  heartRatePerMin?: unknown;
};

export type BloodReading = {
  systolicMmHg?: unknown;
};

export type PhysicalActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

export type SkinReading = {
  sweatVolumeMl?: unknown;
};

export type MuscleRegionReading = {
  glycogenG?: unknown;
};

export type MuscleConditionReading = {
  enduranceIndex?: unknown;
  recoveryDebt?: unknown;
};

export type EnergyBalanceReading = {
  leptinRelative?: unknown;
};

export type SnapshotReading = {
  simulatedSeconds?: number;
  parts?: Readonly<Record<string, unknown>>;
};

export type InteroceptionIO = PublishedThermalInput & {
  getThermalProfile?: typeof getThermalProfile;
  readonly dt?: number;
  readonly simulatedSeconds?: number;
  read(): Readonly<SnapshotReading> | undefined;
  read(id: 'interoception'): Readonly<Partial<InteroceptionState>> | null | undefined;
  read(id: 'stomach'): Readonly<StomachWaterReading> | undefined;
  read(id: 'stomachSensory'): Readonly<SensoryReading> | undefined;
  read(id: 'stomachGhrelin'): Readonly<GhrelinReading> | undefined;
  read(id: 'duodenum'): Readonly<DuodenumReading> | undefined;
  read(id: 'hypothalamusThirst'): Readonly<ThirstReading> | undefined;
  read(id: 'bladder'): Readonly<BladderReading> | undefined;
  read(id: 'uterus'): Readonly<UterusReading> | undefined;
  read(id: 'mammaryGlands'): Readonly<MammaryGlandsReading> | undefined;
  read(id: 'sexualResponse'): Readonly<SexualResponseReading> | undefined;
  readPublished?(id: 'sexualDesire'): Readonly<{ cueDesireMm?: number }> | undefined;
  read(id: 'bloodOxygen'): Readonly<BloodOxygenReading> | undefined;
  read(id: 'adrenal'): Readonly<AdrenalReading> | undefined;
  read(id: 'ovaries'): Readonly<OvariesReading> | null | undefined;
  read(id: 'pituitary'): Readonly<PituitaryReading> | null | undefined;
  read(id: 'reward'): Readonly<RewardReading> | null | undefined;
  read(id: 'pineal'): Readonly<PinealReading> | null | undefined;
  read(id: 'sleep'): Readonly<SleepReading> | null | undefined;
  read(id: 'salivaryGlands'): Readonly<SalivaryGlandsReading> | undefined;
  read(id: 'testes'): Readonly<TestesReading> | undefined;
  read(id: 'thermoregulation'): Readonly<ThermoregulationReading> | null | undefined;
  read(id: 'bloodCalcium'): Readonly<BloodCalciumReading> | null | undefined;
  read(id: 'esophagus'): Readonly<EsophagusReading> | null | undefined;
  read(id: 'colon'): Readonly<ColonReading> | null | undefined;
  read(id: 'glucose'): Readonly<GlucoseReading> | null | undefined;
  read(id: 'heart'): Readonly<HeartReading> | null | undefined;
  read(id: 'blood'): Readonly<BloodReading> | null | undefined;
  read(id: 'physicalActivity'): Readonly<PhysicalActivityReading> | null | undefined;
  read(id: 'skin'): Readonly<SkinReading> | null | undefined;
  read(id: 'muscleHead'): Readonly<MuscleRegionReading> | null | undefined;
  read(id: 'muscleTrunk'): Readonly<MuscleRegionReading> | null | undefined;
  read(id: 'muscleLimbs'): Readonly<MuscleRegionReading> | null | undefined;
  read(id: 'muscleCondition'): Readonly<MuscleConditionReading> | null | undefined;
  read(id: 'energyBalance'): Readonly<EnergyBalanceReading> | null | undefined;
  write(next: InteroceptionState): void;
};

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampMm(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export function clampOrFallback(value: number, fallback: number): number {
  return Number.isNaN(value) ? fallback : clamp(value, 0, 100);
}

export const localSetpointId = 'interoception.thermoregulation.setpointC';

export const muscleRegionBaselines: ReadonlyArray<
  readonly ['muscleHead' | 'muscleTrunk' | 'muscleLimbs', number]
> = [
  ['muscleHead', 15],
  ['muscleTrunk', 135],
  ['muscleLimbs', 150],
];

export type InteroceptionParams = Readonly<{
  hungerBaseline: number;
  fullnessBaseline: number;
  hungerGhrelinGain: number;
  fullnessGhrelinGain: number;
  hungerMechanicalGain: number;
  fullnessMechanicalGain: number;
  fullnessOverfullnessGainMm: number;
  hungerNutrientGain: number;
  fullnessNutrientGain: number;
  fullnessIncretinGain: number;
  fullnessIncretinHalfSaturationKcalPerMin: number;
  hungerLeptinSuppressionGain: number;
  fullnessLeptinGain: number;
  delayedSatietyGainMm: number;
  delayedSatietyReferenceExposureKcalPerMin: number;
  delayedSatietyAttackHalfTimeMin: number;
  delayedSatietyReleaseHalfTimeMin: number;
  fullnessDelayedSatietyGain: number;
  mealTerminationOnsetMm: number;
  mealTerminationGain: number;
  energyToneBaselineMm: number;
  energyToneLeptinGain: number;
  thermalSeekingColdOnsetMm: number;
  thermalSeekingColdGain: number;
  thermalSeekingHeatOnsetMm: number;
  thermalSeekingHeatGain: number;
  thirstFallbackMm: number;
  oralReliefHalfTimeMin: number;
  oralReliefHalfDoseMl: number;
  volumeMarkedMm: number;
  volumeShareThreshold: number;
  oralReliefMarkedMm: number;
  urinaryUrgencyReferenceVolumeMl: number;
  discomfortOnsetMm: number;
  thermoregulationSetpointC: number;
  temperatureReadoutGainMmPerC: number;
  calciumReferenceMgDl: number;
  calciumReadoutGainMmPerMgDl: number;
  bowelUrgencyReferenceStoolG: number;
  hypoglycemiaThresholdMgDl: number;
  hypoglycemiaGainMmPerMgDl: number;
  palpitationRestHrThresholdPerMin: number;
  palpitationHrGainMmPerBpm: number;
  palpitationMinExerciseIntensity: number;
  palpitationSbpThresholdMmHg: number;
  palpitationSbpGainMmPerMmHg: number;
  palpitationSympatheticThresholdMm: number;
  palpitationSympatheticGain: number;
  stressSympatheticWeight: number;
  stressCortisolReferenceNmolL: number;
  stressCortisolGainMmPerRatio: number;
  painInflammatoryMaxMm: number;
  painUterineCrampGain: number;
  painBowelDiscomfortGain: number;
  sweatDampHalfTimeMin: number;
  sweatDampReferenceEvapRateMlMin: number;
  muscleFatigueHalfTimeMin: number;
  muscleFatigueExerciseGainMmPerMin: number;
  muscleFatigueDepletionWeight: number;
  muscleFatigueEnduranceRelief: number | null;
  muscleFatigueRecoveryDebtProlongation: number | null;
  sleepinessMelatoninWeight: number;
  sleepinessPressureWeight: number;
  sleepinessInertiaWeight: number;
  sleepinessSympatheticSuppressionWeight: number;
  sleepinessExerciseSuppressionGain: number;
  sleepinessArousalSuppressionWeight: number;
  sleepinessCortisolSuppressionGain: number;
  maleLibidoMaxMm: number;
  maleLibidoHalfSaturationRelative: number;
  maleLibidoHillCoefficient: number;
  libidoSleepinessOnsetMm: number;
  libidoSleepinessPenaltyGain: number;
  ovarianEstradiolLagHalfTimeHours: number;
  ovarianProgesteroneLagHalfTimeHours: number;
}>;

export function loadInteroceptionParams(): InteroceptionParams {
  const parameters = loadParameters(new URL('./interoception.parameters.json', import.meta.url));

  function requirePositiveParameter(parameterId: string): number {
    const value = requireParameter(parameters, parameterId);
    if (!isFiniteNumber(value) || value <= 0) {
      throw new Error(`Parameter ${parameterId} must be a finite positive number`);
    }
    return value;
  }

  function requireNonNegativeParameter(parameterId: string): number {
    const value = requireParameter(parameters, parameterId);
    if (!isFiniteNumber(value) || value < 0) {
      throw new Error(`Parameter ${parameterId} must be a finite non-negative number`);
    }
    return value;
  }

  function requireFiniteInRange(
    parameterId: string,
    value: unknown,
    min: number,
    max: number,
  ): number {
    if (!isFiniteNumber(value) || value < min || value > max) {
      throw new Error(`Parameter ${parameterId} must be a finite number in [${min}, ${max}]`);
    }
    return value;
  }

  function optionalBoundedParameter(
    parameterId: string,
    value: unknown,
    min: number,
    max: number,
  ): number | null {
    if (value === null) return null;
    if (!isFiniteNumber(value) || value < min || value > max) {
      throw new Error(`Parameter ${parameterId} must be null or a finite number in [${min}, ${max}]`);
    }
    return value;
  }

  function boundedParameterOrDefault(
    parameterId: string,
    value: unknown,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (value === undefined || value === null) return fallback;
    if (!isFiniteNumber(value) || value < min || value > max) {
      throw new Error(`Parameter ${parameterId} must be a finite number in [${min}, ${max}]`);
    }
    return value;
  }

  const fullnessIncretinGain = requireParameter(parameters, 'interoception.fullness.incretinGain');
  const delayedSatietyGainMm = requireNonNegativeParameter('interoception.delayedSatiety.gainMm');
  const delayedSatietyReferenceExposureKcalPerMin = requirePositiveParameter('interoception.delayedSatiety.referenceExposureKcalPerMin');
  const delayedSatietyAttackHalfTimeMin = requirePositiveParameter('interoception.delayedSatiety.attackHalfTimeMin');
  const delayedSatietyReleaseHalfTimeMin = requirePositiveParameter('interoception.delayedSatiety.releaseHalfTimeMin');
  const fullnessDelayedSatietyGain = requireFiniteInRange(
    'interoception.delayedSatiety.fullnessGain',
    requireParameter(parameters, 'interoception.delayedSatiety.fullnessGain'),
    0,
    2,
  );
  const mealTerminationOnsetMm = requireFiniteInRange(
    'interoception.mealTermination.onsetMm',
    requireParameter(parameters, 'interoception.mealTermination.onsetMm'),
    0,
    100,
  );
  const mealTerminationGain = requireNonNegativeParameter('interoception.mealTermination.gain');
  const energyToneBaselineMm = requireFiniteInRange(
    'interoception.energyTone.baselineMm',
    requireParameter(parameters, 'interoception.energyTone.baselineMm'),
    0,
    100,
  );
  const energyToneLeptinGain = requireNonNegativeParameter('interoception.energyTone.leptinGain');
  const thermalSeekingColdOnsetMm = requireFiniteInRange(
    'interoception.thermalSeeking.coldOnsetMm',
    requireParameter(parameters, 'interoception.thermalSeeking.coldOnsetMm'),
    0,
    100,
  );
  const thermalSeekingColdGain = requireNonNegativeParameter('interoception.thermalSeeking.coldGain');
  const thermalSeekingHeatOnsetMm = requireFiniteInRange(
    'interoception.thermalSeeking.heatOnsetMm',
    requireParameter(parameters, 'interoception.thermalSeeking.heatOnsetMm'),
    0,
    100,
  );
  const thermalSeekingHeatGain = requireNonNegativeParameter('interoception.thermalSeeking.heatGain');
  const volumeMarkedMm = boundedParameterOrDefault(
    'interoception.thirst.volumeMarkedMm',
    parameters['interoception.thirst.volumeMarkedMm'],
    5,
    0,
    100,
  );
  const volumeShareThreshold = boundedParameterOrDefault(
    'interoception.thirst.volumeShareThreshold',
    parameters['interoception.thirst.volumeShareThreshold'],
    0.5,
    0,
    1,
  );
  const oralReliefMarkedMm = boundedParameterOrDefault(
    'interoception.thirst.oralReliefMarkedMm',
    parameters['interoception.thirst.oralReliefMarkedMm'],
    5,
    0,
    100,
  );
  const stressCortisolReferenceNmolL = boundedParameterOrDefault(
    'interoception.stress.cortisolReferenceNmolL',
    parameters['interoception.stress.cortisolReferenceNmolL'],
    180,
    80,
    400,
  );
  const stressCortisolGainMmPerRatio = boundedParameterOrDefault(
    'interoception.stress.cortisolGainMmPerRatio',
    parameters['interoception.stress.cortisolGainMmPerRatio'],
    50,
    0,
    100,
  );
  const painInflammatoryMaxMm = boundedParameterOrDefault(
    'interoception.pain.inflammatoryMaxMm',
    parameters['interoception.pain.inflammatoryMaxMm'],
    40,
    0,
    100,
  );
  const painUterineCrampGain = boundedParameterOrDefault(
    'interoception.pain.uterineCrampGain',
    parameters['interoception.pain.uterineCrampGain'],
    1,
    0,
    2,
  );
  const painBowelDiscomfortGain = boundedParameterOrDefault(
    'interoception.pain.bowelDiscomfortGain',
    parameters['interoception.pain.bowelDiscomfortGain'],
    1,
    0,
    2,
  );
  if (fullnessIncretinGain > 0 && delayedSatietyGainMm > 0 && fullnessDelayedSatietyGain > 0) {
    throw new Error(
      'interoception.fullness.incretinGain, interoception.delayedSatiety.gainMm and '
      + 'interoception.delayedSatiety.fullnessGain cannot all be positive '
      + '(direct incretin exposure term and delayed satiety fullness term would double-count)',
    );
  }

  return Object.freeze({
    hungerBaseline: requireParameter(parameters, 'interoception.hunger.baselineMm'),
    fullnessBaseline: requireParameter(parameters, 'interoception.fullness.baselineMm'),
    hungerGhrelinGain: requireParameter(parameters, 'interoception.hunger.ghrelinGain'),
    fullnessGhrelinGain: requireParameter(parameters, 'interoception.fullness.ghrelinGain'),
    hungerMechanicalGain: requireParameter(parameters, 'interoception.hunger.mechanicalGain'),
    fullnessMechanicalGain: requireParameter(parameters, 'interoception.fullness.mechanicalGain'),
    fullnessOverfullnessGainMm: requireParameter(
      parameters,
      'interoception.fullness.overfullnessGainMmPerMm',
    ),
    hungerNutrientGain: requireParameter(parameters, 'interoception.hunger.nutrientGain'),
    fullnessNutrientGain: requireParameter(parameters, 'interoception.fullness.nutrientGain'),
    fullnessIncretinGain,
    fullnessIncretinHalfSaturationKcalPerMin: requirePositiveParameter('interoception.fullness.incretinHalfSaturationKcalPerMin'),
    hungerLeptinSuppressionGain: requireNonNegativeParameter('interoception.hunger.leptinSuppressionGain'),
    fullnessLeptinGain: requireNonNegativeParameter('interoception.fullness.leptinGain'),
    delayedSatietyGainMm,
    delayedSatietyReferenceExposureKcalPerMin,
    delayedSatietyAttackHalfTimeMin,
    delayedSatietyReleaseHalfTimeMin,
    fullnessDelayedSatietyGain,
    mealTerminationOnsetMm,
    mealTerminationGain,
    energyToneBaselineMm,
    energyToneLeptinGain,
    thermalSeekingColdOnsetMm,
    thermalSeekingColdGain,
    thermalSeekingHeatOnsetMm,
    thermalSeekingHeatGain,
    thirstFallbackMm: requireParameter(parameters, 'interoception.thirst.fallbackMm'),
    oralReliefHalfTimeMin: requirePositiveParameter('interoception.thirst.oralReliefHalfTimeMin'),
    oralReliefHalfDoseMl: requirePositiveParameter('interoception.thirst.oralReliefHalfDoseMl'),
    volumeMarkedMm,
    volumeShareThreshold,
    oralReliefMarkedMm,
    urinaryUrgencyReferenceVolumeMl: requireParameter(
      parameters,
      'interoception.urinaryUrgency.referenceVolumeMl',
    ),
    discomfortOnsetMm: requireParameter(parameters, 'interoception.discomfort.onsetMm'),
    thermoregulationSetpointC: requireParameter(parameters, localSetpointId),
    temperatureReadoutGainMmPerC: requireParameter(
      parameters,
      'interoception.temperatureReadoutGainMmPerC',
    ),
    calciumReferenceMgDl: requireParameter(parameters, 'interoception.calcium.referenceMgDl'),
    calciumReadoutGainMmPerMgDl: requireParameter(
      parameters,
      'interoception.calcium.readoutGainMmPerMgDl',
    ),
    bowelUrgencyReferenceStoolG: requireParameter(
      parameters,
      'interoception.bowelUrgency.referenceStoolG',
    ),
    hypoglycemiaThresholdMgDl: requireParameter(
      parameters,
      'interoception.hypoglycemia.thresholdMgDl',
    ),
    hypoglycemiaGainMmPerMgDl: requireParameter(
      parameters,
      'interoception.hypoglycemia.gainMmPerMgDl',
    ),
    palpitationRestHrThresholdPerMin: requireParameter(
      parameters,
      'interoception.palpitation.restHrThresholdPerMin',
    ),
    palpitationHrGainMmPerBpm: requireParameter(
      parameters,
      'interoception.palpitation.hrGainMmPerBpm',
    ),
    palpitationMinExerciseIntensity: requireParameter(
      parameters,
      'interoception.palpitation.minExerciseIntensity',
    ),
    palpitationSbpThresholdMmHg: requireParameter(
      parameters,
      'interoception.palpitation.sbpThresholdMmHg',
    ),
    palpitationSbpGainMmPerMmHg: requireParameter(
      parameters,
      'interoception.palpitation.sbpGainMmPerMmHg',
    ),
    palpitationSympatheticThresholdMm: requireParameter(
      parameters,
      'interoception.palpitation.sympatheticThresholdMm',
    ),
    palpitationSympatheticGain: requireParameter(
      parameters,
      'interoception.palpitation.sympatheticGain',
    ),
    stressSympatheticWeight: requireParameter(
      parameters,
      'interoception.stress.sympatheticWeight',
    ),
    stressCortisolReferenceNmolL,
    stressCortisolGainMmPerRatio,
    painInflammatoryMaxMm,
    painUterineCrampGain,
    painBowelDiscomfortGain,
    sweatDampHalfTimeMin: requireParameter(parameters, 'interoception.sweatDamp.halfTimeMin'),
    sweatDampReferenceEvapRateMlMin: scaleByBodyWeight(
      requireParameter(parameters, 'interoception.sweatDamp.referenceEvapRateMlMin'),
      'interoception.sweatDamp.referenceEvapRateMlMin',
    ),
    muscleFatigueHalfTimeMin: requirePositiveParameter('interoception.muscleFatigue.halfTimeMin'),
    muscleFatigueExerciseGainMmPerMin: requireParameter(
      parameters,
      'interoception.muscleFatigue.exerciseGainMmPerMin',
    ),
    muscleFatigueDepletionWeight: requireParameter(
      parameters,
      'interoception.muscleFatigue.depletionWeight',
    ),
    muscleFatigueEnduranceRelief: optionalBoundedParameter(
      'interoception.muscleFatigue.enduranceRelief',
      parameters['interoception.muscleFatigue.enduranceRelief'],
      0,
      2,
    ),
    muscleFatigueRecoveryDebtProlongation: optionalBoundedParameter(
      'interoception.muscleFatigue.recoveryDebtProlongation',
      parameters['interoception.muscleFatigue.recoveryDebtProlongation'],
      0,
      4,
    ),
    sleepinessMelatoninWeight: requireParameter(
      parameters,
      'interoception.sleepiness.melatoninWeight',
    ),
    sleepinessPressureWeight: requireParameter(
      parameters,
      'interoception.sleepiness.pressureWeight',
    ),
    sleepinessInertiaWeight: requireParameter(
      parameters,
      'interoception.sleepiness.inertiaWeight',
    ),
    sleepinessSympatheticSuppressionWeight: requireParameter(
      parameters,
      'interoception.sleepiness.sympatheticSuppressionWeight',
    ),
    sleepinessExerciseSuppressionGain: requireParameter(
      parameters,
      'interoception.sleepiness.exerciseSuppressionGain',
    ),
    sleepinessArousalSuppressionWeight: requireParameter(
      parameters,
      'interoception.sleepiness.arousalSuppressionWeight',
    ),
    sleepinessCortisolSuppressionGain: requireParameter(
      parameters,
      'interoception.sleepiness.cortisolSuppressionGain',
    ),
    maleLibidoMaxMm: requireParameter(parameters, 'interoception.libido.maleMaxMm'),
    maleLibidoHalfSaturationRelative: requirePositiveParameter(
      'interoception.libido.maleHalfSaturationRelative',
    ),
    maleLibidoHillCoefficient: requirePositiveParameter(
      'interoception.libido.maleHillCoefficient',
    ),
    libidoSleepinessOnsetMm: clamp(
      requireParameter(parameters, 'interoception.libido.sleepinessOnsetMm'),
      0,
      100,
    ),
    libidoSleepinessPenaltyGain: Math.max(
      0,
      requireParameter(parameters, 'interoception.libido.sleepinessPenaltyGain'),
    ),
    ovarianEstradiolLagHalfTimeHours: requireNonNegativeParameter(
      'interoception.libido.ovarianEstradiolLagHalfTimeHours',
    ),
    ovarianProgesteroneLagHalfTimeHours: requireNonNegativeParameter(
      'interoception.libido.ovarianProgesteroneLagHalfTimeHours',
    ),
  });
}
