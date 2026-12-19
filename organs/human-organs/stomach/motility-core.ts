/*
 * 胃（stomach）动力与排空核心；旧独立入口 `motility.ts` 与水链入口 `hydration.ts` 共用。
 * 每轮先按当前内容量排空，再让本轮摄入切片进入胃；多轮摄入的余量放在 `mealQueue` 跨轮释放。
 *
 * 来源（Mudie/Tougas/Camps 只读摘要，Vasavid 读了全文；登记见 organs/human-organs/references/source-index.csv）：
 * - SRC-MUDIE-2014 / mudie-2014：笔记 organs/human-organs/stomach/references/notes/mudie-2014.md，
 *   摘要 Results（PMID 25115349）。空腹一次 240 mL 白水的 T50 为 13 min（n=12，mean ± 1，± 类型未
 *   逐项标注）。支撑 stomach.emptying.halfTimeMin = 13 min（design），作为白水排空的工程截距。
 *   边界：摘要未定义 T50 的起算点与相对基线；只适用于空腹 240 mL 白水，不是固餐或含能液餐，
 *   不能当作餐型半衰期；胃水体积也不是胃总内容量的直接测量。
 * - SRC-CAMPS-2016 / camps-2016：笔记 organs/human-organs/stomach/references/notes/camps-2016.md，
 *   摘要 Results（PMID 27281305）。支撑 stomach.emptying.energyDensityGainMinPerKcalPerMl = 53.75
 *   （fitted_dev）：同一批 15 名男性、500 mL 奶昔的 thin-100 与 thin-500 两臂 t50 为 26.5 / 69.5 min，
 *   (69.5-26.5)/(1.0-0.2) = 53.75 min/(kcal/mL)；截距固定为白水 13 min 后，两臂预测 23.75 / 66.75，
 *   观测 26.5 / 69.5。边界：只用了这两臂，黏度与其他餐型未建模，不是独立验证；t50 的定义与 ± 类型
 *   摘要未注明。
 * - SRC-TOUGAS-2000 / tougas-2000：笔记 organs/human-organs/stomach/references/notes/tougas-2000.md，
 *   摘要 Results（PMID 10894578）。低脂标记餐 60/120/240 min 的胃内残留中位数 69/24/1.2%，只作固餐
 *   的组级参照，当前方程未使用。残留百分比是初始标记量的比例，不是胃总内容量 mL，不能换算出 t50
 *   （摘要也没给 T50 数值）。
 * - SRC-VASAVID-2014 / vasavid-2014：笔记 organs/human-organs/stomach/references/notes/vasavid-2014.md，
 *   Results 描述统计表 All volunteers 列（PMID 24948129）。健康成人在 10 min 内吃完 100 g 米饭、
 *   标记鸡蛋与 100 mL 水（全餐 267 kcal）后，标记固相半排空时间中位数 68.7 min（第 5–95 百分位
 *   45.1–107.8），滞后时间中位数 18.6 min。支撑 stomach.emptying.solidHalfTimeMin = 68.7 min
 *   （design），只作已入胃固餐小计的简化时间尺度。边界：原文是标记固相保留曲线的拟合值，不是胃内
 *   mL 或 kcal 的半时，不能把残留百分比换算成体积/能量，也不能推出任何固餐必定比任何液餐慢；
 *   本轮不复现早期滞后与完整曲线。
 *
 * 工程假设（design）：一阶指数排空的离散形式 emptiedMl = max(0, V − baselineMl)(1 − 2^(−dt/h))、
 * 半时随能量密度线性增加 h = halfTimeMin + gain × energyDensity、`mealQueue` 的轮切片，都不是
 * 论文原方程。baselineMl = 0 是设计选择（不设不可排空残余），不是 Mudie 的空腹胃水 35 mL。
 *
 * 固／液分组（design）：轮初总量拆成“固餐小计”（solidVolumeMl / solidEnergyKcal）和“其余内容物”
 * 两组，各自按自己的半时独立排空，再汇总回同一部位的 volumeMl / energyKcal / emptiedMl / emptiedKcal；
 * 两组互不改变对方的速率。其余内容物 = 总量 − 固餐小计，沿用上面的含能液体方程与 baselineMl。
 * 固餐小计用固定半时 emptiedSolidMl = solidVolumeMl × (1 − 2^(−dt/solidHalfTimeMin))，体积和能量
 * 同比例扣减，不设残余偏置。只有 `eat` 且 mealKind = 'solid' 进入固餐小计；`drink`、`liquid`、
 * `mixed` 都进入其余内容物。`mealQueue` 只保存待释放量，每个切片保留自己的 mealKind，释放时按
 * 同一规则入账。旧存档没有两个小计时按 0 读取，既有存量全部走其余内容物，不猜历史餐型。
 * 这些分组方程、把 Vasavid 的固相半排空时间直接当作一阶时间常数、以及能量与体积同比例扣减，
 * 都是工程简化；混合餐的固液组成、研磨与显式滞后不建模。
 *
 * P1 输入契约：`drink` 表示液体摄入，`mealKind` 固定为 `liquid`；`energyKcal` 可选，缺省 0，提供时
 * 必须是有限数且 >= 0，否则整条动作忽略。含能饮料按 `volumeMl` / `energyKcal` 记账，不再被当成
 * 0 kcal；其能量密度仍走 Camps 2016 的含能液体证据（thin-100 / thin-500 奶昔）。饮料成分、黏度、
 * 碳酸、甜味剂不建模；Mudie 的白水 T50 仍只作白水截距，不能外推到含能饮料。
 *
 * 水子集（design，见 docs/superpowers/specs/2026-11-22-water-balance-design.md §3.1）：`trackWater`
 * 开启时，核心只负责给新队列切片写水余量 `remainingWaterMl` / 每轮水切片 `rateWaterMl`、统计本轮
 * 入胃水量 D，并把非固餐排出量 E_nonSolid 交给调用方；水量的钳位、emptiedWaterMl 与 transfer 由
 * `hydration.ts` 完成。`drink` 的全部 volumeMl 记为水；`eat`（含 liquid / mixed）不反推水。这是
 * 把饮料总体积近似为可吸收水的工程设计，不是实测纯水含量。`trackWater: false` 时（旧
 * `motility.ts`）不写水元数据，输出状态形状与历史一致；推进既有队列时还会剥离切片上残留的
 * `remainingWaterMl` / `rateWaterMl`，避免体积已释放而水余量仍停在旧值的陈旧读数。因此不支持
 * “水链清单 → legacy 清单 → 水链清单”借道保存待释放水：legacy 轮次会丢弃切片的水身份，再切回
 * 水链时队列水按 0 计，不猜历史。
 *
 * 碳水记账（design，见 docs/superpowers/specs/2026-11-22-carbohydrate-glucose-design.md §5.1）：
 * `parseIntake` 始终校验 `drink` / `eat` 的可选 `carbohydrateG`（g，可消化碳水按葡萄糖当量，缺省 0，
 * 非法值使整条摄入无效）；`trackCarbohydrate` 只控制记账、队列元数据与 transfer：false 时合法值被
 * 忽略，非法值仍使整条动作无效。开启时核心给新队列切片写 `remainingCarbohydrateG` /
 * `rateCarbohydrateGPerRound`；碳水按既有轮数均分，最后一轮释放全部余量，队列结束条件也看碳水。
 * 轮初总碳水 C 拆成固餐小计 Cs 与其余碳水 Cn = C − Cs：Ecn = N > 0 ? E_nonSolid × Cn / N : 0，
 * Ecs = Cs × f_solid，Ec = Ecn + Ecs。核心只交回 transfer 前的值：总量 C + D、固体小计
 * Cs − Ecs + Ds 与本轮 Ec；Gateway 在 transfer 阶段对总量只扣一次 Ec，所以 `carbohydrateG` 最终是
 * 轮末胃内碳水，而 `solidCarbohydrateG` 由脚本预扣 Ecs，不随 transfer 再变。非固餐碳水按非固餐体积
 * 同比例排空、固餐碳水按固餐排出比例排空、`mixed` 全部归入非固餐组，都是 design 比例假设：糖组成、
 * 消化速度、纤维、研磨与选择性排空不建模，也不从体积、能量或 4 kcal/g 反推碳水。没有非固餐体积时
 * 不虚构碳水排空（Ecn = 0），但零体积而仍有碳水余量的队列末轮仍会释放。`trackCarbohydrate: false`
 * 时（旧 `motility.ts`）不写碳水元数据，输出状态形状与历史一致；推进既有队列时剥离切片上残留的
 * `remainingCarbohydrateG` / `rateCarbohydrateGPerRound`。因此同样不支持“碳水链清单 → legacy 清单
 * → 碳水链清单”借道保存待释放碳水：legacy 轮次丢弃切片的碳水身份，再切回时按 0 计，不猜历史。
 * 旧存档缺碳水字段按 0；`Ecn` 的按体积比例拆分、`Ecs` 直接复用固餐体积排出比例，都不是实测碳水
 * 排空曲线。
 *
 * 肠抑胃反射（design，见 docs/superpowers/specs/2026-11-24-digestive-feedback-design.md）：
 * 轮初读取 `duodenum.nutrientExposure`（kcal/min），按
 * `inhibition = 1 − gastricInhibitionGain × clamp(nutrientExposure, 0, 1)` 同时缩放非固餐与固餐
 * 两组的排出比例；暴露为 0 或 `duodenum` 未加载时与旧轨迹逐点一致。`gastricInhibitionGain = 0.5`
 * 是 design、`source: null`，不是肠抑胃反射的人体测量；把 kcal/min 暴露钳到 [0, 1] 再乘增益是工程
 * 代理，CCK/GLP-1 等真实激素通路未建模。`duodenum` 已加载但缺少 `nutrientExposure`、读数非有限
 * 时抛错，本轮不写任何状态。该读取滞后一轮，符合轮初快照契约。
 *
 * 容量因子（design，M49；无人体测量证据，`source: null`）：排空比例再乘
 * `volumeCapacityFactor(volumeMl) = 1 − capacityGain × clamp((volumeMl − capacityOnsetMl)
 * / (capacityReferenceMl − capacityOnsetMl), 0, 1)`，同时缩放非固餐与固餐两组。默认
 * `capacityGain = 0.5` 时大胃内容量（> onset 600 mL）排空减慢、到参考量 1500 mL 减半，
 * 提供大餐小餐可分的排空轨迹；设为 0 则因子恒为 1，与无容量项的旧轨迹逐点一致（旧档兼容口径）。
 * `capacityOnsetMl` 是工程起效点（600 mL，常见胃容量参考量级），`capacityReferenceMl` 是满减速率
 * （1500 mL），都不是生理容量上限：因子只缩小排空比例，不截断、不拒绝摄入，胃体积仍可超过
 * 参考量（溢出拒绝不建模）。轮初体积缺失按 0；形状（线性饱和）与两个阈值都是工程假设。
 */
import { parseIntake, readKnownLactoseG, type IntakeAction } from '../../../lib/intake.js';
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export { parseIntake };

export type MealKind = 'liquid' | 'solid' | 'mixed';

export type StomachMeal = {
  remainingMl: number;
  remainingKcal: number;
  rateMlPerRound: number;
  rateKcalPerRound: number;
  remainingRounds: number;
  mealKind: MealKind;
  remainingWaterMl?: number;
  rateWaterMl?: number;
  remainingCarbohydrateG?: number;
  rateCarbohydrateGPerRound?: number;
  remainingLactoseG?: number;
  rateLactoseGPerRound?: number;
  remainingFatG?: number;
  rateFatGPerRound?: number;
  fatGSource?: 'estimate';
};

export type StomachState = {
  volumeMl: number;
  energyKcal: number;
  solidVolumeMl: number;
  solidEnergyKcal: number;
  emptiedMl: number;
  emptiedKcal: number;
  lastIntakeAt: number | null;
  mealQueue: StomachMeal[];
};

export type StomachStateInput = {
  readonly volumeMl?: unknown;
  readonly energyKcal?: unknown;
  readonly solidVolumeMl?: unknown;
  readonly solidEnergyKcal?: unknown;
  readonly lastIntakeAt?: number | null;
  readonly waterVolumeMl?: unknown;
  readonly carbohydrateG?: unknown;
  readonly solidCarbohydrateG?: unknown;
  readonly lactoseG?: unknown;
  readonly solidLactoseG?: unknown;
  readonly solidFatG?: number;
  readonly nonSolidFatG?: number;
  readonly mealQueue: readonly StomachMeal[];
};

export const stomachLipidInitialState = {
  solidFatG: 0,
  nonSolidFatG: 0,
  emptiedFatG: 0,
  explicitFatIntakeG: null as number | null,
  estimatedFatIntakeG: null as number | null,
  unknownFatIntakeSlices: 0,
};

export type StomachAdvance = {
  state: StomachState;
  emptiedNonSolidMl: number;
  deliveredWaterMl: number;
  carbohydrate: {
    carbohydrateG: number;
    solidCarbohydrateG: number;
    emptiedCarbohydrateG: number;
  };
  lactose: {
    lactoseG: number;
    solidLactoseG: number;
    emptiedLactoseG: number;
  };
  fat: {
    state: typeof stomachLipidInitialState;
    emptiedSolidFatG: number;
    emptiedNonSolidFatG: number;
  };
};

export const stomachActionTypes = ['drink', 'eat'];

export const stomachInitialState: StomachState = {
  volumeMl: 0,
  energyKcal: 0,
  solidVolumeMl: 0,
  solidEnergyKcal: 0,
  emptiedMl: 0,
  emptiedKcal: 0,
  lastIntakeAt: null,
  mealQueue: [],
};

export const stomachFields = {
  volumeMl: { unit: 'mL', mode: 'absolute' },
  energyKcal: { unit: 'kcal', mode: 'absolute' },
  solidVolumeMl: { unit: 'mL', mode: 'absolute' },
  solidEnergyKcal: { unit: 'kcal', mode: 'absolute' },
  emptiedMl: { unit: 'mL', mode: 'absolute' },
  emptiedKcal: { unit: 'kcal', mode: 'absolute' },
  lastIntakeAt: { unit: 's', mode: 'absolute' },
  mealQueue: { unit: '1', mode: 'absolute' },
};

export type DuodenumReading = {
  readonly nutrientExposure?: unknown;
};

const parameters = loadParameters(new URL('./motility.parameters.json', import.meta.url));
const halfTimeMin = requireParameter(parameters, 'stomach.emptying.halfTimeMin');
const baselineMl = requireParameter(parameters, 'stomach.emptying.baselineMl');
const energyDensityGain = requireParameter(parameters, 'stomach.emptying.energyDensityGainMinPerKcalPerMl');
const solidHalfTimeMin = requireParameter(parameters, 'stomach.emptying.solidHalfTimeMin');
const gastricInhibitionGain = requireParameter(parameters, 'stomach.gastricInhibitionGain');
const capacityGain = requireParameter(parameters, 'stomach.emptying.capacityGain');
const capacityOnsetMl = requireParameter(parameters, 'stomach.emptying.capacityOnsetMl');
const capacityReferenceMl = requireParameter(parameters, 'stomach.emptying.capacityReferenceMl');

// 容量软饱和因子（design）：0 ≤ 因子 ≤ 1，只缩排空比例；默认 gain=0 时恒为 1（与 main 逐点一致）。
export function volumeCapacityFactor(volumeMl: number): number {
  const volume = Number.isFinite(volumeMl) && volumeMl > 0 ? volumeMl : 0;
  const span = capacityReferenceMl - capacityOnsetMl;
  if (span <= 0) return 1;
  const degree = Math.min(1, Math.max(0, (volume - capacityOnsetMl) / span));
  return 1 - capacityGain * degree;
}

export function readNutrientExposure(
  duodenum: Readonly<DuodenumReading> | null | undefined,
): number {
  if (duodenum === undefined || duodenum === null) return 0;
  if (typeof duodenum !== 'object') throw new Error('duodenum must be an object');
  const exposure = duodenum.nutrientExposure;
  if (typeof exposure !== 'number' || !Number.isFinite(exposure)) {
    throw new Error('duodenum.nutrientExposure must be a finite number');
  }
  return Math.min(1, Math.max(0, exposure));
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

// 轮初总量与固餐小计的统一钳位；`hydration.ts` 也用它取非固餐体积与水子集，避免两处各写一份。
export function readStomachBase(prev: StomachStateInput) {
  const volumeMl = Math.max(0, finiteOrZero(prev.volumeMl));
  const energyKcal = Math.max(0, finiteOrZero(prev.energyKcal));
  const solidVolumeMl = Math.min(volumeMl, Math.max(0, finiteOrZero(prev.solidVolumeMl)));
  const solidEnergyKcal = Math.min(energyKcal, Math.max(0, finiteOrZero(prev.solidEnergyKcal)));
  const nonSolidVolumeMl = volumeMl - solidVolumeMl;
  const carbohydrateG = Math.max(0, finiteOrZero(prev.carbohydrateG));
  const solidCarbohydrateG = Math.min(carbohydrateG, Math.max(0, finiteOrZero(prev.solidCarbohydrateG)));
  const lactoseG = Math.max(0, finiteOrZero(prev.lactoseG));
  const solidLactoseG = Math.min(lactoseG, Math.max(0, finiteOrZero(prev.solidLactoseG)));
  return {
    volumeMl,
    energyKcal,
    solidVolumeMl,
    solidEnergyKcal,
    nonSolidVolumeMl,
    nonSolidEnergyKcal: energyKcal - solidEnergyKcal,
    carbohydrateG,
    solidCarbohydrateG,
    nonSolidCarbohydrateG: carbohydrateG - solidCarbohydrateG,
    lactoseG,
    solidLactoseG,
    nonSolidLactoseG: lactoseG - solidLactoseG,
    waterVolumeMl: Math.min(nonSolidVolumeMl, Math.max(0, finiteOrZero(prev.waterVolumeMl))),
  };
}

type Slice = {
  ml: number;
  kcal: number;
  waterMl: number;
  carbohydrateG: number;
  lactoseG: number;
  fatG: number | null;
  estimatedFat: boolean;
};

function takeSlice(
  meal: StomachMeal,
  trackWater: boolean,
  trackCarbohydrate: boolean,
  trackLactose: boolean,
  trackFat: boolean,
): Slice {
  const lastRound = meal.remainingRounds <= 1;
  const remainingWaterMl = trackWater ? (meal.remainingWaterMl ?? 0) : 0;
  const rateWaterMl = trackWater ? (meal.rateWaterMl ?? 0) : 0;
  const remainingCarbohydrateG = trackCarbohydrate ? (meal.remainingCarbohydrateG ?? 0) : 0;
  const rateCarbohydrateG = trackCarbohydrate ? (meal.rateCarbohydrateGPerRound ?? 0) : 0;
  const remainingLactoseG = trackLactose ? (meal.remainingLactoseG ?? 0) : 0;
  const rateLactoseG = trackLactose ? (meal.rateLactoseGPerRound ?? 0) : 0;
  const remainingFatG = trackFat ? (meal.remainingFatG ?? null) : null;
  return {
    ml: lastRound ? meal.remainingMl : Math.min(meal.rateMlPerRound, meal.remainingMl),
    kcal: lastRound ? meal.remainingKcal : Math.min(meal.rateKcalPerRound, meal.remainingKcal),
    waterMl: lastRound ? remainingWaterMl : Math.min(rateWaterMl, remainingWaterMl),
    carbohydrateG: lastRound ? remainingCarbohydrateG : Math.min(rateCarbohydrateG, remainingCarbohydrateG),
    lactoseG: lastRound ? remainingLactoseG : Math.min(rateLactoseG, remainingLactoseG),
    fatG: lastRound || remainingFatG === null ? remainingFatG : Math.min(meal.rateFatGPerRound ?? 0, remainingFatG),
    estimatedFat: meal.fatGSource === 'estimate',
  };
}

function advanceMeal(
  meal: StomachMeal,
  slice: Slice,
  trackWater: boolean,
  trackCarbohydrate: boolean,
  trackLactose: boolean,
): StomachMeal | null {
  const remainingMl = meal.remainingMl - slice.ml;
  const remainingKcal = meal.remainingKcal - slice.kcal;
  const remainingCarbohydrateG = (meal.remainingCarbohydrateG ?? 0) - slice.carbohydrateG;
  const remainingLactoseG = (meal.remainingLactoseG ?? 0) - slice.lactoseG;
  const remainingFatG = (meal.remainingFatG ?? 0) - (slice.fatG ?? 0);
  const remainingRounds = meal.remainingRounds - 1;
  const carbohydrateEmpty = !trackCarbohydrate || remainingCarbohydrateG <= 0;
  const lactoseEmpty = !trackLactose || remainingLactoseG <= 0;
  const fatEmpty = slice.fatG === null || remainingFatG <= 0;
  if (remainingRounds <= 0 || (remainingMl <= 0 && remainingKcal <= 0 && carbohydrateEmpty && lactoseEmpty && fatEmpty)) return null;
  const advanced: StomachMeal = {
    remainingMl,
    remainingKcal,
    rateMlPerRound: meal.rateMlPerRound,
    rateKcalPerRound: meal.rateKcalPerRound,
    remainingRounds,
    mealKind: meal.mealKind,
  };
  if (trackWater) {
    advanced.remainingWaterMl = (meal.remainingWaterMl ?? 0) - slice.waterMl;
    advanced.rateWaterMl = meal.rateWaterMl ?? 0;
  }
  if (trackCarbohydrate) {
    advanced.remainingCarbohydrateG = remainingCarbohydrateG;
    advanced.rateCarbohydrateGPerRound = meal.rateCarbohydrateGPerRound ?? 0;
  }
  if (trackLactose && remainingLactoseG > 0) {
    advanced.remainingLactoseG = remainingLactoseG;
    advanced.rateLactoseGPerRound = meal.rateLactoseGPerRound ?? 0;
  }
  if (slice.fatG !== null) {
    advanced.remainingFatG = remainingFatG;
    advanced.rateFatGPerRound = meal.rateFatGPerRound ?? 0;
    if (slice.estimatedFat) advanced.fatGSource = 'estimate';
  }
  return advanced;
}

function startIntake(
  intake: NonNullable<ReturnType<typeof parseIntake>>,
  knownLactoseG: number,
  trackWater: boolean,
  trackCarbohydrate: boolean,
  trackLactose: boolean,
  trackFat: boolean,
): { slice: Slice; meal: StomachMeal | null } {
  const ml = intake.volumeMl / intake.rounds;
  const kcal = intake.energyKcal / intake.rounds;
  const carbohydrateG = trackCarbohydrate ? intake.carbohydrateG / intake.rounds : 0;
  const lactoseG = trackLactose && knownLactoseG > 0 ? knownLactoseG / intake.rounds : 0;
  const fatG = trackFat && intake.fatG !== null ? intake.fatG / intake.rounds : null;
  const slice = {
    ml, kcal, waterMl: trackWater && intake.isDrink ? ml : 0, carbohydrateG, lactoseG,
    fatG, estimatedFat: intake.estimatedFat,
  };
  if (intake.rounds <= 1) return { slice, meal: null };
  const meal: StomachMeal = {
    remainingMl: intake.volumeMl - ml,
    remainingKcal: intake.energyKcal - kcal,
    rateMlPerRound: ml,
    rateKcalPerRound: kcal,
    remainingRounds: intake.rounds - 1,
    mealKind: intake.mealKind,
  };
  if (trackWater) {
    meal.remainingWaterMl = (intake.isDrink ? intake.volumeMl : 0) - slice.waterMl;
    meal.rateWaterMl = slice.waterMl;
  }
  if (trackCarbohydrate) {
    meal.remainingCarbohydrateG = intake.carbohydrateG - carbohydrateG;
    meal.rateCarbohydrateGPerRound = carbohydrateG;
  }
  if (trackLactose && knownLactoseG > 0) {
    meal.remainingLactoseG = knownLactoseG - lactoseG;
    meal.rateLactoseGPerRound = lactoseG;
  }
  if (intake.fatG !== null && fatG !== null) {
    meal.remainingFatG = intake.fatG - fatG;
    meal.rateFatGPerRound = fatG;
    if (intake.estimatedFat) meal.fatGSource = 'estimate';
  }
  return { slice, meal };
}

export function advanceStomach(
  prev: StomachStateInput,
  actions: readonly IntakeAction[],
  dt: number,
  simulatedSeconds: number,
  {
    trackWater = false,
    trackCarbohydrate = false,
    trackLactose = false,
    trackFat = false,
    nutrientExposure = 0,
  }: {
    trackWater?: boolean;
    trackCarbohydrate?: boolean;
    trackLactose?: boolean;
    trackFat?: boolean;
    nutrientExposure?: number;
  } = {},
): StomachAdvance {
  const base = readStomachBase(prev);
  const dtMin = dt / 60;
  const inhibition = 1 - gastricInhibitionGain * Math.min(1, Math.max(0, nutrientExposure));
  const capacityFactor = volumeCapacityFactor(base.volumeMl);
  const nonSolidEnergyDensity = base.nonSolidVolumeMl > 0
    ? base.nonSolidEnergyKcal / base.nonSolidVolumeMl
    : 0;
  const halfTimeThisRound = halfTimeMin + energyDensityGain * nonSolidEnergyDensity;
  const emptiedNonSolidMl = base.nonSolidVolumeMl > 0
    ? Math.max(0, base.nonSolidVolumeMl - baselineMl) * (1 - 2 ** (-dtMin / halfTimeThisRound)) * inhibition * capacityFactor
    : 0;
  const emptiedNonSolidKcal = emptiedNonSolidMl * nonSolidEnergyDensity;

  const solidFraction = (1 - 2 ** (-dtMin / solidHalfTimeMin)) * inhibition * capacityFactor;
  const emptiedSolidMl = base.solidVolumeMl * solidFraction;
  const emptiedSolidKcal = base.solidEnergyKcal * solidFraction;

  const emptiedNonSolidCarbohydrateG = base.nonSolidVolumeMl > 0
    ? emptiedNonSolidMl * base.nonSolidCarbohydrateG / base.nonSolidVolumeMl
    : 0;
  const emptiedSolidCarbohydrateG = base.solidCarbohydrateG * solidFraction;
  const emptiedCarbohydrateG = emptiedNonSolidCarbohydrateG + emptiedSolidCarbohydrateG;

  const emptiedNonSolidLactoseG = trackLactose && base.nonSolidVolumeMl > 0
    ? emptiedNonSolidMl * base.nonSolidLactoseG / base.nonSolidVolumeMl
    : 0;
  const emptiedSolidLactoseG = trackLactose ? base.solidLactoseG * solidFraction : 0;
  const emptiedLactoseG = emptiedNonSolidLactoseG + emptiedSolidLactoseG;

  const fatState = { ...stomachLipidInitialState };
  if (trackFat) {
    fatState.solidFatG = prev.solidFatG ?? 0;
    fatState.nonSolidFatG = prev.nonSolidFatG ?? 0;
    if (![fatState.solidFatG, fatState.nonSolidFatG].every((g) => Number.isFinite(g) && g >= 0)) {
      throw new Error('stomach fat inventories must be finite and non-negative');
    }
  }
  const emptiedSolidFatG = fatState.solidFatG * solidFraction;
  const emptiedNonSolidFatG = base.nonSolidVolumeMl > 0
    ? fatState.nonSolidFatG * (emptiedNonSolidMl / base.nonSolidVolumeMl)
    : 0;
  fatState.emptiedFatG = emptiedSolidFatG + emptiedNonSolidFatG;

  const emptiedMl = emptiedNonSolidMl + emptiedSolidMl;
  const emptiedKcal = emptiedNonSolidKcal + emptiedSolidKcal;

  let nextNonSolidVolumeMl = Math.max(0, base.nonSolidVolumeMl - emptiedNonSolidMl);
  let nextNonSolidEnergyKcal = Math.max(0, base.nonSolidEnergyKcal - emptiedNonSolidKcal);
  let nextSolidVolumeMl = Math.max(0, base.solidVolumeMl - emptiedSolidMl);
  let nextSolidEnergyKcal = Math.max(0, base.solidEnergyKcal - emptiedSolidKcal);
  let lastIntakeAt = prev.lastIntakeAt ?? null;
  let deliveredWaterMl = 0;
  let deliveredNonSolidCarbohydrateG = 0;
  let deliveredSolidCarbohydrateG = 0;
  let deliveredNonSolidLactoseG = 0;
  let deliveredSolidLactoseG = 0;

  function deliver(slice: Slice, mealKind: MealKind): void {
    if (slice.ml <= 0 && slice.kcal <= 0 && slice.carbohydrateG <= 0 && slice.lactoseG <= 0 && (slice.fatG ?? 0) <= 0) return;
    if (trackFat) {
      if (slice.fatG === null) {
        fatState.unknownFatIntakeSlices += 1;
      } else {
        const source = slice.estimatedFat ? 'estimatedFatIntakeG' : 'explicitFatIntakeG';
        fatState[source] = (fatState[source] ?? 0) + slice.fatG;
        const stock = mealKind === 'solid' ? 'solidFatG' : 'nonSolidFatG';
        fatState[stock] += slice.fatG;
      }
    }
    if (mealKind === 'solid') {
      nextSolidVolumeMl += slice.ml;
      nextSolidEnergyKcal += slice.kcal;
      deliveredSolidCarbohydrateG += slice.carbohydrateG;
      deliveredSolidLactoseG += slice.lactoseG;
    } else {
      nextNonSolidVolumeMl += slice.ml;
      nextNonSolidEnergyKcal += slice.kcal;
      deliveredNonSolidCarbohydrateG += slice.carbohydrateG;
      deliveredNonSolidLactoseG += slice.lactoseG;
    }
    lastIntakeAt = simulatedSeconds;
    deliveredWaterMl += slice.waterMl;
  }

  const mealQueue: StomachMeal[] = [];
  for (const meal of prev.mealQueue.map((entry) => ({ ...entry }))) {
    const slice = takeSlice(meal, trackWater, trackCarbohydrate, trackLactose, trackFat);
    deliver(slice, meal.mealKind);
    const advanced = advanceMeal(meal, slice, trackWater, trackCarbohydrate, trackLactose);
    if (advanced) mealQueue.push(advanced);
  }

  for (const action of actions) {
    const intake = parseIntake(action, dt);
    if (intake === null) continue;
    const knownLactoseG = trackLactose ? (readKnownLactoseG(action) ?? 0) : 0;
    const started = startIntake(intake, knownLactoseG, trackWater, trackCarbohydrate, trackLactose, trackFat);
    deliver(started.slice, intake.mealKind);
    if (started.meal) mealQueue.push(started.meal);
  }

  const state: StomachState = {
    volumeMl: Math.max(0, nextNonSolidVolumeMl + nextSolidVolumeMl),
    energyKcal: Math.max(0, nextNonSolidEnergyKcal + nextSolidEnergyKcal),
    solidVolumeMl: Math.max(0, nextSolidVolumeMl),
    solidEnergyKcal: Math.max(0, nextSolidEnergyKcal),
    emptiedMl: Math.max(0, emptiedMl),
    emptiedKcal: Math.max(0, emptiedKcal),
    lastIntakeAt,
    mealQueue,
  };
  return {
    state,
    emptiedNonSolidMl,
    deliveredWaterMl,
    carbohydrate: {
      carbohydrateG: base.carbohydrateG + deliveredNonSolidCarbohydrateG + deliveredSolidCarbohydrateG,
      solidCarbohydrateG: base.solidCarbohydrateG - emptiedSolidCarbohydrateG + deliveredSolidCarbohydrateG,
      emptiedCarbohydrateG,
    },
    lactose: {
      lactoseG: trackLactose ? base.lactoseG + deliveredNonSolidLactoseG + deliveredSolidLactoseG : 0,
      solidLactoseG: trackLactose
        ? Math.max(0, base.solidLactoseG - emptiedSolidLactoseG + deliveredSolidLactoseG)
        : 0,
      emptiedLactoseG,
    },
    fat: { state: fatState, emptiedSolidFatG, emptiedNonSolidFatG },
  };
}
