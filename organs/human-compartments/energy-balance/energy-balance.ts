/*
 * 能量平衡隔室（energyBalance）：部位 `energyBalance` 的唯一写者。
 * 本脚本每轮按轮初快照维护总能量账与慢脂肪/瘦组织骨架（M51），并在同一部位内
 * 维护参数门控的脂肪氧化分解子账（M57）。不调用 transfer，不写其他部位、不新增动作/通知，
 * 不改 body_state/feelings 或 profile。
 *
 * 总能量账（M51）：
 *   dtMin = io.dt / 60，dtDay = dtMin / 1440
 *   对 io.actions 中每个合法 eat/drink（lib/intake.js `parseIntake`；非法动作忽略，每动作
 *   仅在生效轮计一次，durationMin > 0 的整餐也在本轮一次计入）：
 *     recorded = readRecordedNutrition(action) ?? buildRecordedNutritionFromIntake(action, { source: 'direct' })
 *     energyKcal.status = known     → intakeEnergyKcal += value
 *     energyKcal.status = estimated → intakeEnergyKcal += value；estimatedIntakeEnergyKcal += value
 *     energyKcal.status = unknown   → unaccountedIntakeCount += 1（不把未知当 0）
 *   legacy（默认，结构化静息三参数全 null）：
 *     VO2 = 轮初 bloodOxygen.oxygenConsumptionMlMin（未加载按 0；已加载但字段缺失/非有限/负值抛错）
 *     expenditureEnergyKcal = VO2 × kcalPerMlOxygen × dtMin
 *     restingEnergyKcal = activityEnergyKcal = digestionEnergyKcal = null
 *   结构化静息模式（M89，三参数全非 null 时启用；部分配置 import 期抛错）：
 *     不读 oxygenConsumptionMlMin 总量，改读轮初 bloodOxygen 分量：
 *       basalOxygenModifier（无量纲修正系数，> 0；只乘 resting）
 *       activityOxygenDemandMlMin、digestionOxygenDemandMlMin（≥ 0）
 *     从本模块状态取 slowLeanMassKg / slowFatMassKg（须已知且 ≥ 0，否则抛错不写）：
 *       restingEnergyKcal = (restingKcalPerKgFfmPerDay × slowLeanMassKg
 *                            + restingKcalPerKgFatMassPerDay × slowFatMassKg
 *                            + restingInterceptKcalPerDay) × dtDay × basalOxygenModifier
 *       activityEnergyKcal = activityOxygenDemandMlMin × kcalPerMlOxygen × dtMin
 *       digestionEnergyKcal = digestionOxygenDemandMlMin × kcalPerMlOxygen × dtMin
 *       expenditureEnergyKcal = restingEnergyKcal + activityEnergyKcal + digestionEnergyKcal
 *     去重：结构化 resting 替换（不是叠加）旧 bloodOxygen 基础氧耗分量；现有 digestionGain 分量
 *     只经 digestionEnergyKcal 计一次（TEF 代理，不再另加）；thermoregulation.metabolicHeatKcal
 *     与支出同源同值，本模块不改热账；无 EPOC/寒战项，bloodOxygen 供氧/SpO2 不因此改变。
 *     bloodOxygen 未加载时分量按 fallback（activity=0、digestion=0、modifier=1）。
 *   netEnergyKcal = intakeEnergyKcal − totalExpenditureEnergyKcal
 *   cumulativeEnergyBalanceKcal = prev + netEnergyKcal
 *
 * 适应性产热（M76 第三阶段，参数门控；仅调总支出，不拆底物）：
 *   四个参数 adaptiveThermogenesisDownGainPerKg (>= 0)、adaptiveThermogenesisUpGainPerKg (>= 0)、
 *   adaptiveThermogenesisMaxDownFraction ([0, 1])、adaptiveThermogenesisMaxUpFraction ([0, 1])
 *   必须全 null（关闭，默认）或全非 null；部分配置在 import 期抛错。旧 v3 冻结参数文件
 *   缺这些键时按 null（parameters[id] ?? null），不抛错。
 *   启用且轮初 slowMassChangeKg 为有限数字（含 0 与负数）时：
 *     frac = clamp(upGain × max(0, Δkg) − downGain × max(0, −Δkg), −maxDown, +maxUp)
 *     adaptiveThermogenesisKcal = expenditureEnergyKcal × frac
 *   否则 adaptiveThermogenesisKcal = null（不写 0 冒充）。未启用或 Δkg 缺失/非法时
 *   totalExpenditureEnergyKcal = expenditureEnergyKcal；启用时
 *   totalExpenditureEnergyKcal = max(0, expenditureEnergyKcal + adaptiveThermogenesisKcal)。
 *   netEnergyKcal 改用 totalExpenditureEnergyKcal；累计、慢组织分配与 unallocatedEnergyKcal
 *   仍按 netEnergyKcal。脂肪氧化分解子账仍只分解原始 expenditureEnergyKcal（不把 adaptive
 *   当作底物分配/不二次扣减）；不由 leptin 驱动（防与慢脂肪代理双计），不拆 REE/TEF/NREE/
 *   EPOC/寒战/肌效率/SNS/PNS/T3 各项，也不回写 thermoregulation 或 profile。
 *   Δkg 取轮初已提交状态，避免与同轮慢组织分配（依赖 net）形成环；非 null 的启用状态下
 *   同轮新 slowMassChangeKg 从下一轮起进入 adaptive。方向证据仅为摘要级候选
 *   （Leibel 1995、Heilbronn 2006、Rosenbaum & Leibel 2010，见 references/notes），
 *   四参数默认全 null/unset，不是人体固定系数或 validated。
 *
 * 慢组织骨架（M51，仅当 8 项转换/分配/速率参数全部非 null 且初始 profile.bodyFatPercent 已知）：
 *   slowFatMassKg / slowLeanMassKg 初始来自 profile.weightKg 与 profile.bodyFatPercent
 *   （未知时为 null，不按 BMI/性别推断）；slowBodyMassKg = 两者之和；slowMassChangeKg 初始 0。
 *   net > 0：fatDesired = net × fatShareOfSurplus / kcalPerKgFatMass
 *             leanDesired = net × (1 − fatShareOfSurplus) / kcalPerKgLeanMass
 *   net < 0：deficit = −net
 *             fatDesired = deficit × fatShareOfDeficit / kcalPerKgFatMass
 *             leanDesired = deficit × (1 − fatShareOfDeficit) / kcalPerKgLeanMass
 *   每组织 gain = min(desired, max*GainKgPerDay × dtDay)
 *         loss = min(-desired, max*LossKgPerDay × dtDay, availableMassKg)
 *   allocatedKcal = fatDeltaKg × kcalPerKgFatMass + leanDeltaKg × kcalPerKgLeanMass
 *   unallocatedEnergyKcal = netEnergyKcal − allocatedKcal（未配置/限速/库存不足部分）
 *   未启用时 slow* 不变，unallocatedEnergyKcal = netEnergyKcal；组织库存不为负。
 *
 * 脂肪氧化分解子账（M57，仅当 fatOxidationShareBase 非 null；默认关闭）：
 *   本块是总支出 expenditureEnergyKcal 的分解，不是额外扣能项，不改 netEnergyKcal、
 *   cumulativeEnergyBalanceKcal、slow* 或 unallocatedEnergyKcal。
 *   I = 轮初 physicalActivity.remainingExerciseMin > 0 ? clamp(intensity, 0, 1) : 0
 *   activityTerm = I <= peak ? gainBelowPeak × I
 *                            : gainBelowPeak × peak − lossAbovePeak × (I − peak)
 *   fastingTerm = fastingGain × m/(m + halfTimeMin)，m = 轮初 stomachGhrelin.minutesSinceEnergyIntake
 *   insulinTerm = −suppressionGain × max(0, insulinPmolL / insulinReferencePmolL − 1)
 *   cortisolTerm = cortisolGain × max(0, cortisolNmolL / cortisolReferenceNmolL − 1)
 *   sympatheticTerm = sympatheticGain × clamp(sympatheticMm / 100, 0, 1)
 *   thyroxineTerm = thyroxineGain × max(0, thyroxineRelative − 1)
 *   trainingTerm = trainingLoadGain × clamp(trainingLoad, 0, 1)
 *   share = clamp(shareBase + 上述已配置驱动项之和, 0, 1)
 *   E = expenditureEnergyKcal
 *   E > 0 时：fatOxidationKcal = E × share；fatOxidationShare = share；
 *             substrateUnassignedKcal = E − fatOxidationKcal；
 *             fatOxidizedG = kcalPerKgFatMass 非 null ? fatOxidationKcal / (kcalPerKgFatMass / 1000) : null；
 *             rqProxy 仅在 4 项 RQ 参数成组配置时计算（两底物非蛋白近似，不反改 expenditure/oxygen）
 *   E = 0 时：fatOxidationKcal = 0；fatOxidationShare = null；rqProxy = null；
 *             fatOxidizedG = kcalPerKgFatMass 非 null ? 0 : null；substrateUnassignedKcal = 0
 *   cumulativeFatOxidationKcal = 首次启用从当前 fatOxidationKcal 起累计，重启保留，
 *            禁用后保留已累计值不追溯清零；从未启用为 null。
 *   未启用时：fatOxidationKcal/fatOxidationShare/fatOxidizedG/rqProxy 为 null，
 *            substrateUnassignedKcal = E，cumulativeFatOxidationKcal 保持 prev。
 *
 * 瘦素相对代理（M92 一期，参数门控；仅作慢脂肪存量单调代理）：
 *   三个参数 leptinReferenceFatKg (>0)、leptinAdiposityGain (>=0)、leptinMaxRelative (>0)
 *   必须全 null（关闭，默认）或全非 null；部分配置在 import 期抛错。旧 v3 冻结参数文件
 *   缺这些键时按 null（parameters[id] ?? null），不抛错。
 *   slowFatMassKg 有限且 >= 0 且三参数全非 null 时：
 *     leptinRelative = clamp(1 + leptinAdiposityGain × (slowFatMassKg / leptinReferenceFatKg − 1),
 *                            0, leptinMaxRelative)
 *   否则 leptinRelative = null（不写 1/0 冒充）。每轮按本轮写出的 slowFatMassKg 重算
 *   （含慢组织换算启用时的同轮新值）；不从 bodyComposition.bodyFatPercent 或静态体组成
 *   反推，不改变慢组织分配、脂肪氧化、净能量或累计账。它不是实测 leptin ng/mL、不是
 *   瘦素抵抗模型；方向候选证据（未登记为参数默认）见 references/notes 的
 *   SRC-MAFFEI-1995、SRC-CONSIDINE-1996、SRC-FAROOQI-2002、SRC-ROSENBAUM-2008。
 *   长期食欲/延迟饱腹/餐食奖赏增益/energyTone/冷热寻求由 interoception 与 reward 的默认
 *   关闭参数消费，不在本模块建模；GH/IGF-1/FFA/蛋白池未建模（仅证据登记）；不新增动作、
 *   transfer 或通知。
 *
 * 参数与证据：除 kcalPerMlOxygen=0.005（design，与 thermoregulation.metabolicFactor 同量，
 * 固定 RQ≈0.96 上端）外，所有字段换算/分配/速率、脂肪氧化驱动/RQ、结构化 resting、本瘦素
 * 代理三参数与适应性产热四参数默认均为 null/unset、source null；仓内没有可支撑这些数值的
 * 人体登记来源，未配置时既有轨迹不变。读取新参数用 parameters[id] ?? null，兼容旧 v3 冻结
 * 参数文件缺键（按 null → 关闭）。不得把 test-only 覆盖或模型回放称为 validated。
 *
 * 上游读取全部为轮初快照；只有已配置的驱动组才会读取对应可选部位。可选部位未加载按“无该项”
 * 中性处理；已加载但字段缺失、非有限或超范围时抛错使本轮整批失败（不部分写入）。写出的全部
 * 值为有限数字或显式 null，满足 JSON-safe。
 */
import {
  buildRecordedNutritionFromIntake,
  parseIntake,
  readRecordedNutrition,
  type IntakeAction,
} from '../../../lib/intake.js';
import {
  assertPositiveParameter,
  getBodyProfile,
  getProfileBodyFatPercent,
  loadParameters,
  requireParameter,
} from '../../../lib/parameters.js';

export const id = 'energyBalance';
export const actionTypes = ['eat', 'drink'];

type EnergyBalanceState = {
  intakeEnergyKcal: number;
  estimatedIntakeEnergyKcal: number;
  unaccountedIntakeCount: number;
  expenditureEnergyKcal: number;
  adaptiveThermogenesisKcal: number | null;
  totalExpenditureEnergyKcal: number;
  netEnergyKcal: number;
  cumulativeEnergyBalanceKcal: number;
  unallocatedEnergyKcal: number;
  restingEnergyKcal: number | null;
  activityEnergyKcal: number | null;
  digestionEnergyKcal: number | null;
  slowFatMassKg: number | null;
  slowLeanMassKg: number | null;
  slowBodyMassKg: number | null;
  slowMassChangeKg: number | null;
  leptinRelative: number | null;
  fatOxidationKcal: number | null;
  fatOxidationShare: number | null;
  substrateUnassignedKcal: number;
  fatOxidizedG: number | null;
  rqProxy: number | null;
  cumulativeFatOxidationKcal: number | null;
};

type BloodOxygenReading = {
  readonly oxygenConsumptionMlMin?: unknown;
  readonly activityOxygenDemandMlMin?: unknown;
  readonly digestionOxygenDemandMlMin?: unknown;
  readonly basalOxygenModifier?: unknown;
};

type ActivityReading = {
  readonly remainingExerciseMin?: unknown;
  readonly intensity?: unknown;
};

type GhrelinReading = {
  readonly minutesSinceEnergyIntake?: unknown;
};

type PancreasReading = {
  readonly insulinPmolL?: unknown;
};

type AdrenalReading = {
  readonly cortisolNmolL?: unknown;
};

type ThyroidReading = {
  readonly thyroxineRelative?: unknown;
};

type AutonomicReading = {
  readonly sympatheticMm?: unknown;
};

type MuscleConditionReading = {
  readonly trainingLoad?: unknown;
};

type IO = {
  read(id: 'energyBalance'): Readonly<Partial<EnergyBalanceState>> | undefined;
  read(id: 'bloodOxygen'): Readonly<BloodOxygenReading> | undefined;
  read(id: 'physicalActivity'): Readonly<ActivityReading> | undefined;
  read(id: 'stomachGhrelin'): Readonly<GhrelinReading> | undefined;
  read(id: 'pancreasEndocrine'): Readonly<PancreasReading> | undefined;
  read(id: 'adrenal'): Readonly<AdrenalReading> | undefined;
  read(id: 'thyroid'): Readonly<ThyroidReading> | undefined;
  read(id: 'autonomic'): Readonly<AutonomicReading> | undefined;
  read(id: 'muscleCondition'): Readonly<MuscleConditionReading> | undefined;
  readonly actions: readonly IntakeAction[];
  readonly dt: number;
  write(next: EnergyBalanceState): void;
};

type ParameterBounds = {
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
};

function optionalParameter(
  parameterId: string,
  value: unknown,
  {
    min = -Infinity,
    max = Infinity,
    exclusiveMin = false,
    exclusiveMax = false,
  }: ParameterBounds = {},
): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${parameterId} must be null or a finite number`);
  }
  const tooLow = exclusiveMin ? value <= min : value < min;
  const tooHigh = exclusiveMax ? value >= max : value > max;
  if (tooLow || tooHigh) {
    const lower = min === -Infinity ? '' : `${exclusiveMin ? '>' : '>='} ${min}`;
    const upper = max === Infinity ? '' : `${exclusiveMax ? '<' : '<='} ${max}`;
    const bounds = [lower, upper].filter(Boolean).join(' and ');
    throw new Error(`Parameter ${parameterId} must be a finite number ${bounds}`);
  }
  return value;
}

const parametersUrl = new URL('./energy-balance.parameters.json', import.meta.url);
const parameters = loadParameters(new URL('./energy-balance.parameters.json', import.meta.url));
const kcalPerMlOxygen = assertPositiveParameter(
  'energyBalance.kcalPerMlOxygen',
  requireParameter(parameters, 'energyBalance.kcalPerMlOxygen'),
  parametersUrl,
);

// 新参数用 `?? null` 读取：旧 v3 冻结参数快照缺这些键时按 null（legacy）处理，不用 requireParameter。
const restingKcalPerKgFfmPerDay = optionalParameter(
  'energyBalance.restingKcalPerKgFfmPerDay',
  parameters['energyBalance.restingKcalPerKgFfmPerDay'] ?? null,
  { min: 0, exclusiveMin: true },
);
const restingKcalPerKgFatMassPerDay = optionalParameter(
  'energyBalance.restingKcalPerKgFatMassPerDay',
  parameters['energyBalance.restingKcalPerKgFatMassPerDay'] ?? null,
  { min: 0 },
);
const restingInterceptKcalPerDay = optionalParameter(
  'energyBalance.restingInterceptKcalPerDay',
  parameters['energyBalance.restingInterceptKcalPerDay'] ?? null,
  { min: 0 },
);
const leptinReferenceFatKg = optionalParameter(
  'energyBalance.leptinReferenceFatKg',
  parameters['energyBalance.leptinReferenceFatKg'] ?? null,
  { min: 0, exclusiveMin: true },
);
const leptinAdiposityGain = optionalParameter(
  'energyBalance.leptinAdiposityGain',
  parameters['energyBalance.leptinAdiposityGain'] ?? null,
  { min: 0 },
);
const leptinMaxRelative = optionalParameter(
  'energyBalance.leptinMaxRelative',
  parameters['energyBalance.leptinMaxRelative'] ?? null,
  { min: 0, exclusiveMin: true },
);
const adaptiveThermogenesisDownGainPerKg = optionalParameter(
  'energyBalance.adaptiveThermogenesisDownGainPerKg',
  parameters['energyBalance.adaptiveThermogenesisDownGainPerKg'] ?? null,
  { min: 0 },
);
const adaptiveThermogenesisUpGainPerKg = optionalParameter(
  'energyBalance.adaptiveThermogenesisUpGainPerKg',
  parameters['energyBalance.adaptiveThermogenesisUpGainPerKg'] ?? null,
  { min: 0 },
);
const adaptiveThermogenesisMaxDownFraction = optionalParameter(
  'energyBalance.adaptiveThermogenesisMaxDownFraction',
  parameters['energyBalance.adaptiveThermogenesisMaxDownFraction'] ?? null,
  { min: 0, max: 1 },
);
const adaptiveThermogenesisMaxUpFraction = optionalParameter(
  'energyBalance.adaptiveThermogenesisMaxUpFraction',
  parameters['energyBalance.adaptiveThermogenesisMaxUpFraction'] ?? null,
  { min: 0, max: 1 },
);

const kcalPerKgFatMass = optionalParameter(
  'energyBalance.kcalPerKgFatMass',
  parameters['energyBalance.kcalPerKgFatMass'],
  { min: 0, exclusiveMin: true },
);
const kcalPerKgLeanMass = optionalParameter(
  'energyBalance.kcalPerKgLeanMass',
  parameters['energyBalance.kcalPerKgLeanMass'],
  { min: 0, exclusiveMin: true },
);
const fatShareOfSurplus = optionalParameter(
  'energyBalance.fatShareOfSurplus',
  parameters['energyBalance.fatShareOfSurplus'],
  { min: 0, max: 1 },
);
const fatShareOfDeficit = optionalParameter(
  'energyBalance.fatShareOfDeficit',
  parameters['energyBalance.fatShareOfDeficit'],
  { min: 0, max: 1 },
);
const maxFatGainKgPerDay = optionalParameter(
  'energyBalance.maxFatGainKgPerDay',
  parameters['energyBalance.maxFatGainKgPerDay'],
  { min: 0, exclusiveMin: true },
);
const maxFatLossKgPerDay = optionalParameter(
  'energyBalance.maxFatLossKgPerDay',
  parameters['energyBalance.maxFatLossKgPerDay'],
  { min: 0, exclusiveMin: true },
);
const maxLeanGainKgPerDay = optionalParameter(
  'energyBalance.maxLeanGainKgPerDay',
  parameters['energyBalance.maxLeanGainKgPerDay'],
  { min: 0, exclusiveMin: true },
);
const maxLeanLossKgPerDay = optionalParameter(
  'energyBalance.maxLeanLossKgPerDay',
  parameters['energyBalance.maxLeanLossKgPerDay'],
  { min: 0, exclusiveMin: true },
);

const fatOxidationShareBase = optionalParameter(
  'energyBalance.fatOxidationShareBase',
  parameters['energyBalance.fatOxidationShareBase'],
  { min: 0, max: 1 },
);
const fatOxidationActivityPeakIntensity = optionalParameter(
  'energyBalance.fatOxidationActivityPeakIntensity',
  parameters['energyBalance.fatOxidationActivityPeakIntensity'],
  { min: 0, max: 1 },
);
const fatOxidationActivityGainBelowPeak = optionalParameter(
  'energyBalance.fatOxidationActivityGainBelowPeak',
  parameters['energyBalance.fatOxidationActivityGainBelowPeak'],
  { min: 0 },
);
const fatOxidationActivityLossAbovePeak = optionalParameter(
  'energyBalance.fatOxidationActivityLossAbovePeak',
  parameters['energyBalance.fatOxidationActivityLossAbovePeak'],
  { min: 0 },
);
const fatOxidationFastingGain = optionalParameter(
  'energyBalance.fatOxidationFastingGain',
  parameters['energyBalance.fatOxidationFastingGain'],
  { min: 0 },
);
const fatOxidationFastingHalfTimeMin = optionalParameter(
  'energyBalance.fatOxidationFastingHalfTimeMin',
  parameters['energyBalance.fatOxidationFastingHalfTimeMin'],
  { min: 0, exclusiveMin: true },
);
const fatOxidationInsulinReferencePmolL = optionalParameter(
  'energyBalance.fatOxidationInsulinReferencePmolL',
  parameters['energyBalance.fatOxidationInsulinReferencePmolL'],
  { min: 0, exclusiveMin: true },
);
const fatOxidationInsulinSuppressionGain = optionalParameter(
  'energyBalance.fatOxidationInsulinSuppressionGain',
  parameters['energyBalance.fatOxidationInsulinSuppressionGain'],
  { min: 0 },
);
const fatOxidationCortisolReferenceNmolL = optionalParameter(
  'energyBalance.fatOxidationCortisolReferenceNmolL',
  parameters['energyBalance.fatOxidationCortisolReferenceNmolL'],
  { min: 0, exclusiveMin: true },
);
const fatOxidationCortisolGain = optionalParameter(
  'energyBalance.fatOxidationCortisolGain',
  parameters['energyBalance.fatOxidationCortisolGain'],
  { min: 0 },
);
const fatOxidationSympatheticGain = optionalParameter(
  'energyBalance.fatOxidationSympatheticGain',
  parameters['energyBalance.fatOxidationSympatheticGain'],
  { min: 0 },
);
const fatOxidationThyroxineGain = optionalParameter(
  'energyBalance.fatOxidationThyroxineGain',
  parameters['energyBalance.fatOxidationThyroxineGain'],
  { min: 0 },
);
const fatOxidationTrainingLoadGain = optionalParameter(
  'energyBalance.fatOxidationTrainingLoadGain',
  parameters['energyBalance.fatOxidationTrainingLoadGain'],
  { min: 0 },
);
const weirO2KcalPerL = optionalParameter(
  'energyBalance.weirO2KcalPerL',
  parameters['energyBalance.weirO2KcalPerL'],
  { min: 0, exclusiveMin: true },
);
const weirCo2KcalPerL = optionalParameter(
  'energyBalance.weirCo2KcalPerL',
  parameters['energyBalance.weirCo2KcalPerL'],
  { min: 0, exclusiveMin: true },
);
const rqFat = optionalParameter(
  'energyBalance.rqFat',
  parameters['energyBalance.rqFat'],
  { min: 0, max: 1 },
);
const rqCarb = optionalParameter(
  'energyBalance.rqCarb',
  parameters['energyBalance.rqCarb'],
  { min: 0, max: 1 },
);

function assertCompleteGroup(
  group: string,
  name: string,
  values: readonly (number | null)[],
): boolean {
  const configured = values.filter((value) => value !== null).length;
  if (configured !== 0 && configured !== values.length) {
    throw new Error(
      `Parameter group energyBalance.${group} ${name} must be entirely unset or fully configured`,
    );
  }
  return configured === values.length;
}

assertCompleteGroup('resting', 'restingEnergy', [
  restingKcalPerKgFfmPerDay,
  restingKcalPerKgFatMassPerDay,
  restingInterceptKcalPerDay,
]);
const leptinGroupEnabled = assertCompleteGroup('leptin', 'leptinRelative', [
  leptinReferenceFatKg,
  leptinAdiposityGain,
  leptinMaxRelative,
]);
const adaptiveThermogenesisGroupEnabled = assertCompleteGroup(
  'adaptiveThermogenesis',
  'adaptiveThermogenesisKcal',
  [
    adaptiveThermogenesisDownGainPerKg,
    adaptiveThermogenesisUpGainPerKg,
    adaptiveThermogenesisMaxDownFraction,
    adaptiveThermogenesisMaxUpFraction,
  ],
);

let activityGroupEnabled = false;
let fastingGroupEnabled = false;
let insulinGroupEnabled = false;
let cortisolGroupEnabled = false;
let sympatheticEnabled = false;
let thyroxineEnabled = false;
let trainingLoadEnabled = false;
let rqGroupEnabled = false;

if (fatOxidationShareBase === null) {
  const configuredDriverOrRq = [
    fatOxidationActivityPeakIntensity,
    fatOxidationActivityGainBelowPeak,
    fatOxidationActivityLossAbovePeak,
    fatOxidationFastingGain,
    fatOxidationFastingHalfTimeMin,
    fatOxidationInsulinReferencePmolL,
    fatOxidationInsulinSuppressionGain,
    fatOxidationCortisolReferenceNmolL,
    fatOxidationCortisolGain,
    fatOxidationSympatheticGain,
    fatOxidationThyroxineGain,
    fatOxidationTrainingLoadGain,
    weirO2KcalPerL,
    weirCo2KcalPerL,
    rqFat,
    rqCarb,
  ].some((value) => value !== null);
  if (configuredDriverOrRq) {
    throw new Error(
      'Parameter energyBalance.fatOxidationShareBase is unset; configure it before any fat oxidation driver or RQ parameter',
    );
  }
} else {
  activityGroupEnabled = assertCompleteGroup('fatOxidation', 'activity', [
    fatOxidationActivityPeakIntensity,
    fatOxidationActivityGainBelowPeak,
    fatOxidationActivityLossAbovePeak,
  ]);
  fastingGroupEnabled = assertCompleteGroup('fatOxidation', 'fasting', [
    fatOxidationFastingGain,
    fatOxidationFastingHalfTimeMin,
  ]);
  insulinGroupEnabled = assertCompleteGroup('fatOxidation', 'insulin', [
    fatOxidationInsulinReferencePmolL,
    fatOxidationInsulinSuppressionGain,
  ]);
  cortisolGroupEnabled = assertCompleteGroup('fatOxidation', 'cortisol', [
    fatOxidationCortisolReferenceNmolL,
    fatOxidationCortisolGain,
  ]);
  sympatheticEnabled = fatOxidationSympatheticGain !== null;
  thyroxineEnabled = fatOxidationThyroxineGain !== null;
  trainingLoadEnabled = fatOxidationTrainingLoadGain !== null;
  rqGroupEnabled = assertCompleteGroup('fatOxidation', 'rq', [
    weirO2KcalPerL,
    weirCo2KcalPerL,
    rqFat,
    rqCarb,
  ]);
}

const slowConversionConfigured = (
  kcalPerKgFatMass !== null
  && kcalPerKgLeanMass !== null
  && fatShareOfSurplus !== null
  && fatShareOfDeficit !== null
  && maxFatGainKgPerDay !== null
  && maxFatLossKgPerDay !== null
  && maxLeanGainKgPerDay !== null
  && maxLeanLossKgPerDay !== null
);

const profile = getBodyProfile();
const bodyFatPercent = getProfileBodyFatPercent();
const initialFatMassKg = bodyFatPercent === null
  ? null
  : profile.weightKg * (bodyFatPercent / 100);
const initialLeanMassKg = initialFatMassKg === null
  ? null
  : profile.weightKg - initialFatMassKg;

export const initialState: EnergyBalanceState = {
  intakeEnergyKcal: 0,
  estimatedIntakeEnergyKcal: 0,
  unaccountedIntakeCount: 0,
  expenditureEnergyKcal: 0,
  adaptiveThermogenesisKcal: null,
  totalExpenditureEnergyKcal: 0,
  netEnergyKcal: 0,
  cumulativeEnergyBalanceKcal: 0,
  unallocatedEnergyKcal: 0,
  restingEnergyKcal: null,
  activityEnergyKcal: null,
  digestionEnergyKcal: null,
  slowFatMassKg: initialFatMassKg,
  slowLeanMassKg: initialLeanMassKg,
  slowBodyMassKg: initialFatMassKg === null ? null : profile.weightKg,
  slowMassChangeKg: initialFatMassKg === null ? null : 0,
  leptinRelative: null,
  fatOxidationKcal: null,
  fatOxidationShare: null,
  substrateUnassignedKcal: 0,
  fatOxidizedG: null,
  rqProxy: null,
  cumulativeFatOxidationKcal: null,
};

export const fields = {
  intakeEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  estimatedIntakeEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  unaccountedIntakeCount: { unit: '1', mode: 'absolute' },
  expenditureEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  adaptiveThermogenesisKcal: { unit: 'kcal', mode: 'absolute' },
  totalExpenditureEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  netEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  cumulativeEnergyBalanceKcal: { unit: 'kcal', mode: 'absolute' },
  unallocatedEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  restingEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  activityEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  digestionEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  slowFatMassKg: { unit: 'kg', mode: 'absolute' },
  slowLeanMassKg: { unit: 'kg', mode: 'absolute' },
  slowBodyMassKg: { unit: 'kg', mode: 'absolute' },
  slowMassChangeKg: { unit: 'kg', mode: 'absolute' },
  leptinRelative: { unit: '1', mode: 'absolute' },
  fatOxidationKcal: { unit: 'kcal', mode: 'absolute' },
  fatOxidationShare: { unit: '1', mode: 'absolute' },
  substrateUnassignedKcal: { unit: 'kcal', mode: 'absolute' },
  fatOxidizedG: { unit: 'g', mode: 'absolute' },
  rqProxy: { unit: '1', mode: 'absolute' },
  cumulativeFatOxidationKcal: { unit: 'kcal', mode: 'absolute' },
};

// 读取契约（试点）：全部来源为可选部位；缺席时按“无该项”中性处理。只有已配置的
// 脂肪氧化驱动组才读取对应部位；结构化静息开启时才校验 bloodOxygen 的新分量字段。
// 已加载但字段缺失、非有限或超范围时抛错使本轮失败。
export const reads = {
  fields: [
    { source: 'bloodOxygen.oxygenConsumptionMlMin', unit: 'mL/min', optionalPart: true, fallback: 0 },
    { source: 'bloodOxygen.activityOxygenDemandMlMin', unit: 'mL/min', optionalPart: true, fallback: 0 },
    { source: 'bloodOxygen.digestionOxygenDemandMlMin', unit: 'mL/min', optionalPart: true, fallback: 0 },
    { source: 'bloodOxygen.basalOxygenModifier', unit: '1', optionalPart: true, fallback: 1 },
    { source: 'physicalActivity.remainingExerciseMin', unit: 'min', optionalPart: true, fallback: 0 },
    { source: 'physicalActivity.intensity', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'stomachGhrelin.minutesSinceEnergyIntake', unit: 'min', optionalPart: true, fallback: 0 },
    { source: 'pancreasEndocrine.insulinPmolL', unit: 'pmol/L', optionalPart: true, fallback: null },
    { source: 'adrenal.cortisolNmolL', unit: 'nmol/L', optionalPart: true, fallback: null },
    { source: 'thyroid.thyroxineRelative', unit: '1', optionalPart: true, fallback: 1 },
    { source: 'autonomic.sympatheticMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'muscleCondition.trainingLoad', unit: '1', optionalPart: true, fallback: 0 },
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nullableNumberOr(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readStructuredSlowMass(
  value: unknown,
  initialValue: number | null,
  field: string,
): number {
  const raw = value === undefined ? initialValue : value;
  if (raw === null) {
    throw new Error(
      `energyBalance: structured resting requires known ${field} from profile.bodyFatPercent`,
    );
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new Error(
      `energyBalance: structured resting requires ${field} to be a finite non-negative number`,
    );
  }
  return raw;
}

function readBloodOxygen(
  bloodOxygen: Readonly<BloodOxygenReading> | undefined,
): number {
  if (bloodOxygen === undefined) return 0;
  if (!isRecord(bloodOxygen)) {
    throw new Error('energyBalance: bloodOxygen must be an object');
  }
  const oxygenConsumptionMlMin = bloodOxygen.oxygenConsumptionMlMin;
  if (
    typeof oxygenConsumptionMlMin !== 'number'
    || !Number.isFinite(oxygenConsumptionMlMin)
    || oxygenConsumptionMlMin < 0
  ) {
    throw new Error(
      'energyBalance: bloodOxygen.oxygenConsumptionMlMin must be a finite non-negative number',
    );
  }
  return oxygenConsumptionMlMin;
}

function readStructuredOxygenComponents(
  bloodOxygen: Readonly<BloodOxygenReading> | undefined,
): {
  activityOxygenDemandMlMin: number;
  digestionOxygenDemandMlMin: number;
  basalOxygenModifier: number;
} {
  if (bloodOxygen === undefined) {
    return {
      activityOxygenDemandMlMin: 0,
      digestionOxygenDemandMlMin: 0,
      basalOxygenModifier: 1,
    };
  }
  if (!isRecord(bloodOxygen)) {
    throw new Error('energyBalance: bloodOxygen must be an object');
  }
  const activity = bloodOxygen.activityOxygenDemandMlMin;
  if (typeof activity !== 'number' || !Number.isFinite(activity) || activity < 0) {
    throw new Error(
      'energyBalance: bloodOxygen.activityOxygenDemandMlMin must be a finite non-negative number',
    );
  }
  const digestion = bloodOxygen.digestionOxygenDemandMlMin;
  if (typeof digestion !== 'number' || !Number.isFinite(digestion) || digestion < 0) {
    throw new Error(
      'energyBalance: bloodOxygen.digestionOxygenDemandMlMin must be a finite non-negative number',
    );
  }
  const modifier = bloodOxygen.basalOxygenModifier;
  if (typeof modifier !== 'number' || !Number.isFinite(modifier) || modifier <= 0) {
    throw new Error(
      'energyBalance: bloodOxygen.basalOxygenModifier must be a finite positive number',
    );
  }
  return {
    activityOxygenDemandMlMin: activity,
    digestionOxygenDemandMlMin: digestion,
    basalOxygenModifier: modifier,
  };
}

function readActivity(
  physicalActivity: Readonly<ActivityReading> | undefined,
): number {
  if (physicalActivity === undefined) return 0;
  if (!isRecord(physicalActivity)) {
    throw new Error('energyBalance: physicalActivity must be an object');
  }
  const remainingExerciseMin = physicalActivity.remainingExerciseMin;
  const intensity = physicalActivity.intensity;
  if (
    typeof remainingExerciseMin !== 'number'
    || !Number.isFinite(remainingExerciseMin)
    || remainingExerciseMin < 0
  ) {
    throw new Error(
      'energyBalance: physicalActivity.remainingExerciseMin must be a finite non-negative number',
    );
  }
  if (
    typeof intensity !== 'number'
    || !Number.isFinite(intensity)
    || intensity < 0
    || intensity > 1
  ) {
    throw new Error('energyBalance: physicalActivity.intensity must be a finite number in [0, 1]');
  }
  return remainingExerciseMin > 0 ? clamp(intensity, 0, 1) : 0;
}

function readFastingMinutes(
  stomachGhrelin: Readonly<GhrelinReading> | undefined,
): number {
  if (stomachGhrelin === undefined) return 0;
  if (!isRecord(stomachGhrelin)) {
    throw new Error('energyBalance: stomachGhrelin must be an object');
  }
  const minutesSinceEnergyIntake = stomachGhrelin.minutesSinceEnergyIntake;
  if (
    typeof minutesSinceEnergyIntake !== 'number'
    || !Number.isFinite(minutesSinceEnergyIntake)
    || minutesSinceEnergyIntake < 0
  ) {
    throw new Error(
      'energyBalance: stomachGhrelin.minutesSinceEnergyIntake must be a finite non-negative number',
    );
  }
  return minutesSinceEnergyIntake;
}

function readNonNegativeField(
  partId: string,
  field: string,
  part: Readonly<Record<string, unknown>> | undefined,
): number | null {
  if (part === undefined) return null;
  if (!isRecord(part)) {
    throw new Error(`energyBalance: ${partId} must be an object`);
  }
  const value = part[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `energyBalance: ${partId}.${field} must be a finite non-negative number`,
    );
  }
  return value;
}

function readBoundedField(
  partId: string,
  field: string,
  part: Readonly<Record<string, unknown>> | undefined,
  max: number,
): number | null {
  const value = readNonNegativeField(partId, field, part);
  if (value === null) return null;
  if (value > max) {
    throw new Error(`energyBalance: ${partId}.${field} must be in [0, ${max}]`);
  }
  return value;
}

function readThyroxineRelative(
  thyroid: Readonly<ThyroidReading> | undefined,
): number | null {
  return readNonNegativeField('thyroid', 'thyroxineRelative', thyroid as Readonly<Record<string, unknown>> | undefined);
}

function summarizeIntake(
  actions: readonly IntakeAction[],
  dt: number,
): {
  intakeEnergyKcal: number;
  estimatedIntakeEnergyKcal: number;
  unaccountedIntakeCount: number;
} {
  let intakeEnergyKcal = 0;
  let estimatedIntakeEnergyKcal = 0;
  let unaccountedIntakeCount = 0;
  for (const action of actions) {
    if (parseIntake(action, dt) === null) continue;
    const recorded = readRecordedNutrition(action)
      ?? buildRecordedNutritionFromIntake(action, { source: 'direct' });
    const energy = recorded.fields.energyKcal;
    if (energy.status === 'known') {
      intakeEnergyKcal += energy.value;
    } else if (energy.status === 'estimated') {
      intakeEnergyKcal += energy.value;
      estimatedIntakeEnergyKcal += energy.value;
    } else {
      unaccountedIntakeCount += 1;
    }
  }
  return { intakeEnergyKcal, estimatedIntakeEnergyKcal, unaccountedIntakeCount };
}

function computeRqProxy(
  share: number,
  o2Coef: number,
  co2Coef: number,
  fatRq: number,
  carbRq: number,
): number {
  const fatKcalPerLO2 = o2Coef + co2Coef * fatRq;
  const carbKcalPerLO2 = o2Coef + co2Coef * carbRq;
  const fatO2Weight = share / fatKcalPerLO2;
  const carbO2Weight = (1 - share) / carbKcalPerLO2;
  const o2FatShare = fatO2Weight / (fatO2Weight + carbO2Weight);
  return fatRq * o2FatShare + carbRq * (1 - o2FatShare);
}

export function heartbeat(io: IO): void {
  const prev = io.read(id as 'energyBalance');
  const state = prev ?? initialState;

  const dt = numberOr(io.dt, 0);
  const dtMin = Math.max(0, dt / 60);
  const dtDay = dtMin / 1440;

  const { intakeEnergyKcal, estimatedIntakeEnergyKcal, unaccountedIntakeCount } =
    summarizeIntake(io.actions ?? [], dt);

  let slowFatMassKg = nullableNumberOr(state.slowFatMassKg, initialState.slowFatMassKg);
  let slowLeanMassKg = nullableNumberOr(state.slowLeanMassKg, initialState.slowLeanMassKg);
  let slowBodyMassKg = nullableNumberOr(state.slowBodyMassKg, initialState.slowBodyMassKg);
  let slowMassChangeKg = nullableNumberOr(state.slowMassChangeKg, initialState.slowMassChangeKg);

  let restingEnergyKcal: number | null = null;
  let activityEnergyKcal: number | null = null;
  let digestionEnergyKcal: number | null = null;
  let expenditureEnergyKcal: number;
  if (
    restingKcalPerKgFfmPerDay !== null
    && restingKcalPerKgFatMassPerDay !== null
    && restingInterceptKcalPerDay !== null
  ) {
    const fatMassKg = readStructuredSlowMass(
      state.slowFatMassKg,
      initialState.slowFatMassKg,
      'slowFatMassKg',
    );
    const leanMassKg = readStructuredSlowMass(
      state.slowLeanMassKg,
      initialState.slowLeanMassKg,
      'slowLeanMassKg',
    );
    slowFatMassKg = fatMassKg;
    slowLeanMassKg = leanMassKg;
    const oxygen = readStructuredOxygenComponents(io.read('bloodOxygen'));
    restingEnergyKcal = (
      restingKcalPerKgFfmPerDay * leanMassKg
      + restingKcalPerKgFatMassPerDay * fatMassKg
      + restingInterceptKcalPerDay
    ) * dtDay * oxygen.basalOxygenModifier;
    activityEnergyKcal = oxygen.activityOxygenDemandMlMin * kcalPerMlOxygen * dtMin;
    digestionEnergyKcal = oxygen.digestionOxygenDemandMlMin * kcalPerMlOxygen * dtMin;
    expenditureEnergyKcal = restingEnergyKcal + activityEnergyKcal + digestionEnergyKcal;
  } else {
    const oxygenConsumptionMlMin = readBloodOxygen(io.read('bloodOxygen'));
    expenditureEnergyKcal = oxygenConsumptionMlMin * kcalPerMlOxygen * dtMin;
  }

  // 适应性产热只按轮初已提交的 slowMassChangeKg 调节总支出；同轮慢组织分配依赖 net，
  // 因此不读同轮新 slowMassChangeKg，避免环。启用但 Δkg 缺失/非法时写 null（不冒充 0）。
  const inputSlowMassChangeKg = state.slowMassChangeKg === undefined
    ? initialState.slowMassChangeKg
    : state.slowMassChangeKg;
  let adaptiveThermogenesisKcal: number | null = null;
  if (
    adaptiveThermogenesisGroupEnabled
    && adaptiveThermogenesisDownGainPerKg !== null
    && adaptiveThermogenesisUpGainPerKg !== null
    && adaptiveThermogenesisMaxDownFraction !== null
    && adaptiveThermogenesisMaxUpFraction !== null
    && typeof inputSlowMassChangeKg === 'number'
    && Number.isFinite(inputSlowMassChangeKg)
  ) {
    const upTerm = adaptiveThermogenesisUpGainPerKg * Math.max(0, inputSlowMassChangeKg);
    const downTerm = adaptiveThermogenesisDownGainPerKg * Math.max(0, -inputSlowMassChangeKg);
    const fraction = clamp(
      upTerm - downTerm,
      -adaptiveThermogenesisMaxDownFraction,
      adaptiveThermogenesisMaxUpFraction,
    );
    adaptiveThermogenesisKcal = expenditureEnergyKcal * fraction + 0;
  }
  const totalExpenditureEnergyKcal = Math.max(
    0,
    expenditureEnergyKcal + (adaptiveThermogenesisKcal ?? 0),
  );
  const netEnergyKcal = intakeEnergyKcal - totalExpenditureEnergyKcal;
  const cumulativeEnergyBalanceKcal = numberOr(state.cumulativeEnergyBalanceKcal, 0)
    + netEnergyKcal;

  let unallocatedEnergyKcal = netEnergyKcal;

  if (
    slowConversionConfigured
    && slowFatMassKg !== null
    && slowLeanMassKg !== null
    && kcalPerKgFatMass !== null
    && kcalPerKgLeanMass !== null
    && fatShareOfSurplus !== null
    && fatShareOfDeficit !== null
    && maxFatGainKgPerDay !== null
    && maxFatLossKgPerDay !== null
    && maxLeanGainKgPerDay !== null
    && maxLeanLossKgPerDay !== null
  ) {
    let fatDeltaKg = 0;
    let leanDeltaKg = 0;
    if (netEnergyKcal > 0) {
      const fatDesiredKg = netEnergyKcal * fatShareOfSurplus / kcalPerKgFatMass;
      const leanDesiredKg = netEnergyKcal * (1 - fatShareOfSurplus) / kcalPerKgLeanMass;
      fatDeltaKg = Math.min(fatDesiredKg, maxFatGainKgPerDay * dtDay);
      leanDeltaKg = Math.min(leanDesiredKg, maxLeanGainKgPerDay * dtDay);
    } else if (netEnergyKcal < 0) {
      const deficitKcal = -netEnergyKcal;
      const fatDesiredKg = deficitKcal * fatShareOfDeficit / kcalPerKgFatMass;
      const leanDesiredKg = deficitKcal * (1 - fatShareOfDeficit) / kcalPerKgLeanMass;
      const fatLossKg = Math.min(
        fatDesiredKg,
        maxFatLossKgPerDay * dtDay,
        Math.max(0, slowFatMassKg),
      );
      const leanLossKg = Math.min(
        leanDesiredKg,
        maxLeanLossKgPerDay * dtDay,
        Math.max(0, slowLeanMassKg),
      );
      fatDeltaKg = -fatLossKg;
      leanDeltaKg = -leanLossKg;
    }
    slowFatMassKg += fatDeltaKg;
    slowLeanMassKg += leanDeltaKg;
    slowBodyMassKg = slowFatMassKg + slowLeanMassKg;
    slowMassChangeKg = (slowMassChangeKg ?? 0) + fatDeltaKg + leanDeltaKg;
    const allocatedKcal = fatDeltaKg * kcalPerKgFatMass + leanDeltaKg * kcalPerKgLeanMass;
    unallocatedEnergyKcal = netEnergyKcal - allocatedKcal;
  }

  let leptinRelative: number | null = null;
  const inputSlowFatMassKg = state.slowFatMassKg === undefined
    ? initialState.slowFatMassKg
    : state.slowFatMassKg;
  if (
    leptinGroupEnabled
    && leptinReferenceFatKg !== null
    && leptinAdiposityGain !== null
    && leptinMaxRelative !== null
    && typeof inputSlowFatMassKg === 'number'
    && Number.isFinite(inputSlowFatMassKg)
    && inputSlowFatMassKg >= 0
    && slowFatMassKg !== null
    && Number.isFinite(slowFatMassKg)
    && slowFatMassKg >= 0
  ) {
    const rawLeptin = leptinAdiposityGain === 0
      ? 1
      : 1 + leptinAdiposityGain * (slowFatMassKg / leptinReferenceFatKg - 1);
    leptinRelative = clamp(rawLeptin, 0, leptinMaxRelative);
  }

  let fatOxidationKcal: number | null = null;
  let fatOxidationShare: number | null = null;
  let substrateUnassignedKcal = expenditureEnergyKcal;
  let fatOxidizedG: number | null = null;
  let rqProxy: number | null = null;
  let cumulativeFatOxidationKcal = nullableNumberOr(
    state.cumulativeFatOxidationKcal,
    initialState.cumulativeFatOxidationKcal,
  );

  if (fatOxidationShareBase !== null) {
    let share = fatOxidationShareBase;

    if (activityGroupEnabled) {
      const intensity = readActivity(io.read('physicalActivity'));
      if (
        fatOxidationActivityPeakIntensity !== null
        && fatOxidationActivityGainBelowPeak !== null
        && fatOxidationActivityLossAbovePeak !== null
      ) {
        const peak = fatOxidationActivityPeakIntensity;
        const activityTerm = intensity <= peak
          ? fatOxidationActivityGainBelowPeak * intensity
          : fatOxidationActivityGainBelowPeak * peak
            - fatOxidationActivityLossAbovePeak * (intensity - peak);
        share += activityTerm;
      }
    }

    if (fastingGroupEnabled) {
      const minutesSinceEnergyIntake = readFastingMinutes(io.read('stomachGhrelin'));
      if (fatOxidationFastingGain !== null && fatOxidationFastingHalfTimeMin !== null) {
        const fastingDriver = minutesSinceEnergyIntake
          / (minutesSinceEnergyIntake + fatOxidationFastingHalfTimeMin);
        share += fatOxidationFastingGain * fastingDriver;
      }
    }

    if (insulinGroupEnabled) {
      const insulinPmolL = readNonNegativeField(
        'pancreasEndocrine',
        'insulinPmolL',
        io.read('pancreasEndocrine') as Readonly<Record<string, unknown>> | undefined,
      );
      if (
        fatOxidationInsulinReferencePmolL !== null
        && fatOxidationInsulinSuppressionGain !== null
        && insulinPmolL !== null
      ) {
        share -= fatOxidationInsulinSuppressionGain
          * Math.max(0, insulinPmolL / fatOxidationInsulinReferencePmolL - 1);
      }
    }

    if (cortisolGroupEnabled) {
      const cortisolNmolL = readNonNegativeField(
        'adrenal',
        'cortisolNmolL',
        io.read('adrenal') as Readonly<Record<string, unknown>> | undefined,
      );
      if (
        fatOxidationCortisolReferenceNmolL !== null
        && fatOxidationCortisolGain !== null
        && cortisolNmolL !== null
      ) {
        share += fatOxidationCortisolGain
          * Math.max(0, cortisolNmolL / fatOxidationCortisolReferenceNmolL - 1);
      }
    }

    if (sympatheticEnabled) {
      const sympatheticMm = readBoundedField(
        'autonomic',
        'sympatheticMm',
        io.read('autonomic') as Readonly<Record<string, unknown>> | undefined,
        100,
      );
      if (fatOxidationSympatheticGain !== null && sympatheticMm !== null) {
        share += fatOxidationSympatheticGain * clamp(sympatheticMm / 100, 0, 1);
      }
    }

    if (thyroxineEnabled) {
      const thyroxineRelative = readThyroxineRelative(io.read('thyroid'));
      if (fatOxidationThyroxineGain !== null && thyroxineRelative !== null) {
        share += fatOxidationThyroxineGain * Math.max(0, thyroxineRelative - 1);
      }
    }

    if (trainingLoadEnabled) {
      const trainingLoad = readBoundedField(
        'muscleCondition',
        'trainingLoad',
        io.read('muscleCondition') as Readonly<Record<string, unknown>> | undefined,
        1,
      );
      if (fatOxidationTrainingLoadGain !== null && trainingLoad !== null) {
        share += fatOxidationTrainingLoadGain * clamp(trainingLoad, 0, 1);
      }
    }

    share = clamp(share, 0, 1);

    if (expenditureEnergyKcal > 0) {
      fatOxidationKcal = expenditureEnergyKcal * share;
      fatOxidationShare = share;
      const remaining = expenditureEnergyKcal - fatOxidationKcal;
      substrateUnassignedKcal = remaining > 0 ? remaining : 0;
      if (kcalPerKgFatMass !== null) {
        fatOxidizedG = fatOxidationKcal / (kcalPerKgFatMass / 1000);
      }
      if (
        rqGroupEnabled
        && weirO2KcalPerL !== null
        && weirCo2KcalPerL !== null
        && rqFat !== null
        && rqCarb !== null
      ) {
        rqProxy = computeRqProxy(share, weirO2KcalPerL, weirCo2KcalPerL, rqFat, rqCarb);
      }
    } else {
      fatOxidationKcal = 0;
      fatOxidationShare = null;
      substrateUnassignedKcal = 0;
      fatOxidizedG = kcalPerKgFatMass === null ? null : 0;
      rqProxy = null;
    }

    const previousCumulative = (
      typeof state.cumulativeFatOxidationKcal === 'number'
      && Number.isFinite(state.cumulativeFatOxidationKcal)
    ) ? state.cumulativeFatOxidationKcal : 0;
    cumulativeFatOxidationKcal = previousCumulative + fatOxidationKcal;
  }

  io.write({
    intakeEnergyKcal,
    estimatedIntakeEnergyKcal,
    unaccountedIntakeCount,
    expenditureEnergyKcal,
    adaptiveThermogenesisKcal,
    totalExpenditureEnergyKcal,
    netEnergyKcal,
    cumulativeEnergyBalanceKcal,
    unallocatedEnergyKcal,
    restingEnergyKcal,
    activityEnergyKcal,
    digestionEnergyKcal,
    slowFatMassKg,
    slowLeanMassKg,
    slowBodyMassKg,
    slowMassChangeKg,
    leptinRelative,
    fatOxidationKcal,
    fatOxidationShare,
    substrateUnassignedKcal,
    fatOxidizedG,
    rqProxy,
    cumulativeFatOxidationKcal,
  });
}
