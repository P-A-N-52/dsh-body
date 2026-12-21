/*
 * 部位 `interoception`：把胃壁机械感受、胃过充盈胀感、胃饥饿素和十二指肠营养暴露汇成
 * 0–100 mm VAS 代理的饥饿（hunger）与饱满（fullness），把下丘脑慢驱动与已吞水的
 * 快速缓解合成口渴（thirst），另输出膀胱充盈的尿意代理（urinaryUrgency）、子宫痉挛的痛经代理
 * （uterineCrampMm，同步进入不适）、性反应兴奋体感（sexualArousalMm）、血氧气促代理（dyspneaMm）、
 * 口腔干燥代理（dryMouthMm）、性欲代理（libidoMm）、便意代理（bowelUrgencyMm）、低血糖乏力心慌
 * （hypoglycemiaMm）、心悸/低血压不适（palpitationMm）、出汗潮湿黏腻（sweatDampMm）与肌肉疲乏
 * （muscleFatigueMm），再由七路超出舒适区的强度取最大值得到不适代理（discomfort，第五路是
 * `uterus.crampMm`，第六路是受 `nsfw` 门控的乳腺胀奶 `mammaryGlands.fullnessMm`，第七路是食管
 * 呛咳风险 `esophagus.chokingMm`）；另把轮初
 * HPA 皮质醇与松果体褪黑素/睡眠压力转成压力（stressMm）和困倦（sleepinessMm）两个
 * 0–100 mm 读数，把轮初核心温度转成热不适（heatMm）与冷不适（coldMm）两个读数，
 * 把轮初血钙转成低钙（hypocalcemiaMm）与高钙（hypercalcemiaMm）两个读数。
 * `uterus`、`mammaryGlands`、`sexualResponse`、`bloodOxygen`、`adrenal`、`pineal`、
 * `sleep`、`salivaryGlands`、`testes`、`thermoregulation`、`bloodCalcium`、`esophagus`、
 * `colon`、`glucose`、`heart`、`blood`、`physicalActivity`、`skin` 与
 * `muscleHead`/`muscleTrunk`/`muscleLimbs` 都是可选部位的软读：
 * 未加载时按基线/0；其中 `sexualArousalMm`、`libidoMm` 与 `afterglowMm` 受 `nsfwSexual`
 * 开关门控、`mammaryFullness` 受 `nsfwLactation` 开关门控（对应类别 `false` 时置 0，
 * 未配置时回退旧版 `nsfw` 开关）；`esophagus.chokingMm` 只留在
 * `discomfort` 内，不单独输出或发通知。`muscleCondition.enduranceIndex` 与
 * `muscleCondition.recoveryDebt` 是可选部位的轮初软读（缺席或非法数值按中性 1/0）：
 * 仅当 `interoception.muscleFatigue.enduranceRelief` / `recoveryDebtProlongation` 显式非
 * `null` 时才改变急性肌肉疲劳加荷或半时，`null` 时逐位保持旧公式。本脚本不发送通知；
 * `sweatDampMm`、`muscleFatigueAcuteMm` 与 `oralThirstReliefFraction` 使用自身上一轮状态，
 * 其余读数不回灌。
 *
 * 过充盈胀感（design，M49）：`stomachSensory.overfullnessMm` 是胃过充盈（> 1 L）的胀感软读，
 * 机械读数在参考量处饱和后由它继续区分更大胃内容量；本脚本按
 * `fullness.overfullnessGainMmPerMm`（默认 0.5 mm/mm，`design`、`source: null`）把它线性加进
 * `fullness`（增益 0 时与旧轨迹逐点一致），不经 `hunger`、不进 `discomfort` 的独立通道——
 * 过饱仍走既有 `fullness` 路。`stomachSensory` 未加载或字段缺失/非有限按 0；读的是轮初快照，
 * 同一轮摄入下一轮才反映。GLP-1/CCK 浓度不建模（见 stomach README 未建模清单）。
 *
 * 来源（笔记路径、原文定位、支撑什么、不能推出什么）
 * - SRC-CUMMINGS-2001 / cummings-2001：`organs/human-organs/stomach/references/notes/cummings-2001.md`，
 *   摘要 Results（PMID 11473029；abstract_read，未读全文）。固定餐时健康成人 n=10，餐前血浆饥饿素
 *   升约 2 倍、餐后 1 h 内降至谷值；只支撑“餐后饥饿素下降”的方向，以及饥饿随饥饿素同向变化的方向性假设。
 *   摘要未说明总饥饿素还是酰化饥饿素，未给绝对浓度、餐型与采样间隔，也没有报告主观饥饿评分；
 *   不能把“约 2 倍”换算成相对浓度幅度，也不能用它标定 ghrelinGain。
 * - SRC-LEONE-2022 / leone-2022：`organs/human-organs/stomach/references/notes/leone-2022.md`，
 *   Table 2、Table 4 与 Results（Ghrelin）；全文已读。混合餐后 60/120/180 min，女性参考组血清
 *   未酰化饥饿素 ΔG −0.56/−0.70/−0.58 ng/mL，同批 H/F 评分变化见 Table 2；支撑“餐后相对饥饿素
 *   下降时饥饿下降、饱满上升”的方向。系数是混合模型估计、女性参考组，不是个体曲线；餐量按个体
 *   日耗能 40% 定，绝对能量与体积未报告；不能推出能量-抑制幅度关系，也不能把 ΔG 与 ΔH/ΔF 的
 *   配对试算当成论文原方程或独立验证。
 * - SRC-LEVINE-2015 / levine-2015：`organs/human-organs/stomach/references/notes/levine-2015.md`，
 *   Table 1 与 Methods 第 3 节 Procedure；全文已读。237 mL、355 kcal 高脂液餐后 0–60 min 的
 *   胃饱满 VAS（0–100，n=16，mean±SEM）；支撑 fullness 对胃充盈的方向和 0–100 mm 量表口径。
 *   它测的是症状强度，不是胃容积、张力或迷走传入，也没有测饥饿素；只到 60 min，且样本经 EGG
 *   水负荷筛选；不能用于幅度标定或个体正常值。
 * - SRC-CAMPS-2016 / camps-2016：`organs/human-organs/stomach/references/notes/camps-2016.md`，
 *   摘要 Results（PMID 27281305；abstract_read，未读全文）。500 mL 奶昔 40 min 时 thick-100 饱感
 *   58、thin-500 48，而胃排空 t50 分别为 41 与 69.5 min；支撑“饱感排序不必与排空速率一致”，
 *   即 fullness 不能只由 nutrientExposure 或 mechanical 解释。摘要未注明统计量类型、量表锚点与
 *   时间原点；只有两个组级点值，不能用于幅度标定。
 * - SRC-DEWACHTER-2003 / de-wachter-2003：`organs/human-organs/bladder/references/notes/de-wachter-2003.md`，
 *   摘要只确认 15 名健康女学生，是否未产摘要未说明；190/268/410 mL 是设计文档/主会话全文交接的
 *   FSF/FDV/SDV 量级，摘要未报告，原文表/图与误差类型待核。只借 410 mL 作为尿意归一化的量级
 *   锚点；它不是摘要已报告值，不是自然排尿阈值，也不是个体尿意标定，不能从膀胱体积换算压力。
 * - SRC-FIGARO-1997 / figaro-1997：`references/notes/figaro-1997.md` 摘要 Results（PMID 9227585）；
 *   口饮与鼻胃管对照的最初 5 min 只支撑吸收前口渴可缓解的方向，不标定剂量或半衰期。
 * - SRC-RONEY-2013 / roney-2013 & SRC-JONES-2018 / jones-2018：`organs/human-organs/ovaries/references/notes/`，
 *   仅参照女性卵巢激素滞后对主观性欲的方向与边界，非人类动物证据单列排除、不作人体定量参数。
 *
 * design（不是人体测量或拟合）
 * - 瘦素慢反馈调制（M76/M92 一期，design，默认关闭，仅阶段一）：可选轮初读取
 *   `energyBalance.leptinRelative`（单位 1，optionalPart/optionalField，缺失/null/非有限/负数
 *   按无调制）。三项 leptin 代理参数全非 null 且 `energyBalance.slowFatMassKg` 有限非负时，
 *   `leptinRelative = clamp(1 + gain × (slowFatMassKg / refFatKg − 1), 0, maxRelative)`；
 *   本脚本只用 `ΔL = L − 1`：`hunger += −hunger.leptinSuppressionGain × ΔL`，
 *   `fullness += fullness.leptinGain × ΔL`（两增益默认 0，`design`、`source: null`，>= 0；
 *   默认 0 关闭时与旧公式逐位一致）。方向候选仅摘要级（`SRC-CONSIDINE-1996`、
 *   `SRC-MAFFEI-1995`、`SRC-FAROOQI-2002`、`SRC-ROSENBAUM-2008`、`SRC-FAROOQI-2007` 等，
 *   已登记为 candidate/exploratory），无人体 mm/1 剂量-响应证据；不得称 validated。
 *   心态精力/冷热寻求（M76/M96 三期，design）：`energyToneMm = clamp(energyTone.baselineMm +
 *   energyTone.leptinGain × ΔL, 0, 100)`（默认基线 50、增益 0 恒 50；L 缺失/null/非法按 ΔL=0），
 *   只作主观精力体感代理，不是能耗、血糖或睡眠测量；`warmthSeekingMm = clamp(
 *   thermalSeeking.coldGain × max(0, coldMm − thermalSeeking.coldOnsetMm), 0, 100)`、
 *   `coolingSeekingMm = clamp(thermalSeeking.heatGain × max(0, heatMm − thermalSeeking.heatOnsetMm),
 *   0, 100)`（默认 onset 20、gain 1）在既有 heatMm/coldMm 之后同轮映射，继承 fever/luteal 偏移，
 *   不改 heatMm/coldMm、thermoregulation/核心温、衣物或气候，不写 `sensations`/`discomfort`/通知，
 *   不自动行为。六项参数均 design、source: null，基准/阈值与增益无人体测量依据（方向见
 *   `SRC-SCHLADER-2010`、`SRC-KINGMA-2014`、`SRC-VALENZA-2024`），不是 validated。
 * - 延迟饱腹与餐终止驱动（M76/M95 二期，design，默认关闭）：轮初读
 *   `duodenum.nutrientExposure`（kcal/min，缺失/非法按 0），目标
 *   `target = clamp(delayedSatiety.gainMm × (D / referenceExposureKcalPerMin), 0, 100)`，
 *   按上一轮自身 `delayedSatietyMm` 一阶趋近（target > prev 用 attackHalfTimeMin，否则
 *   releaseHalfTimeMin；`dtMin <= 0` 保持）；`mealTerminationDriveMm = clamp(max(0,
 *   delayedSatietyMm − mealTermination.onsetMm) × mealTermination.gain, 0, 100)`；
 *   `delayedSatiety.fullnessGain` 可选把 `delayedSatietyMm` 线性加进 `fullness`。七项参数
 *   均 `design`、`source: null`，默认 `gainMm = 0`、`fullnessGain = 0` 关闭（旧轨迹逐位不变），
 *   输出受 `[0, 100]` 钳位。不读/写 `smallIntestine.incretinRelative`、激素池或胃排空；
 *   若 `fullness.incretinGain > 0` 且 `delayedSatiety.gainMm > 0` 且
 *   `delayedSatiety.fullnessGain > 0`，模块加载期抛错防同源暴露双计。
 * - 各通道映射公式、增益、阈值、衰减半时、七路 `discomfort` 聚合与 `nsfw` 门控均为工程假设，
 *   不代表临床量表或个体正常值。详见 `organs/human-organs/brain/README.md` 与 `interoception.parameters.json`。
 * - **应激分级与疼痛最小通道（M98，design）**：`stressMm` 拆出快分量
 *   `acuteStressMm = clamp(stressSympatheticWeight × autonomic.sympatheticMm, 0, 100)`（默认 0.9）与
 *   慢分量 `slowStressMm = clamp(stressCortisolGainMmPerRatio × (max(0, adrenal.cortisolNmolL) /
 *   stressCortisolReferenceNmolL − 1), 0, 100)`（默认 50 / 180），再取 `rawStressMm = max(acute, slow)`
 *   进入原 `hedonicCalmMm` / `stressMm` 公式；默认参数与旧式逐位一致。慢分量参考与消除动力学方向来自
 *   `SRC-KEENAN-2004` / keenan-2004（`organs/human-organs/adrenal/references/notes/keenan-2004.md`，
 *   摘要 Results/Conclusions；仅支撑消除半时与参考量级，不支撑 mm 标定或阈值），快/慢可解耦与不以单
 *   皮质醇推慢性负荷的方向来自 `SRC-SOMERS-1993` / somers-1993（`brain/references/notes/somers-1993.md`）、
 *   `SRC-WEISSMAN-2021` / weissman-2021 与 `SRC-DOAN-2021` / doan-2021（`adrenal/references/notes/`，
 *   摘要 Results；不能推权重、增益或 mm 幅度），`stressSympatheticWeight` / `cortisolGainMmPerRatio`
 *   默认值均为 `design` 工程假设。`painMm = clamp(max(inflammatoryPainMm, crampPainMm, bowelPainMm), 0, 100)`：
 *   `inflammatoryPainMm = clamp(painInflammatoryMaxMm × pyrogenicDrive, 0, 100)`，其中 `pyrogenicDrive`
 *   只经 `io.readPublished('feverDrive')?.pyrogenicDrive` 读取上一成功提交值（禁止 `io.read('feverDrive')`，
 *   未发布/重启首轮按 0）；`crampPainMm = clamp(painUterineCrampGain × uterus.crampMm, 0, 100)`；
 *   `bowelPainMm = clamp(painBowelDiscomfortGain × colon.discomfortMm, 0, 100)`，`colon.discomfortMm`
 *   为新增可选轮初软读（倾向乳糖发酵/腹冷不适代理，非疼痛测量）。三项取 `max` 而非求和避免多源重复计数；
 *   默认上限 40 mm 使孤立炎症停在 `body_state` mild 档、低于既有通知阈值。炎症→痛觉过敏方向仅来自
 *   `SRC-WEGNER-2014` / wegner-2014、`SRC-BENSON-2012` / benson-2012、`SRC-HIJMA-2020` / hijma-2020
 *   （`organs/human-organs/immune/references/notes/`，摘要 Results/Conclusions；异质且含阴性结果，仅方向、
 *   非幅度拟合或临床痛评分）；子宫痛经代理见 `SRC-BULL-2019`，结肠不适代理见 `SRC-FORD-1996` / `SRC-ZUO-2006`。
 *   两通道均为 `interoception` 单写者派生代理，仅传 `body_state` 定性文案，不接 `autonomic` / `reward` /
 *   `wake-evaluation` / `notify`，不新增动作、通知、transfer 或自动行为，不建疼痛定位/传入机制或临床量表；
 *   瘙痒、干眼与晕动的未建模边界见 `README.md`。
 * - 实现按职责拆分到 `interoception-params.ts`（参数加载）、`interoception-senses.ts`（各感觉通道计算）
 *   与 `interoception-summary.ts`（扩展感受扫描、不适聚合与状态组装）。
 * - 训练适应门控（M90，默认关闭）：`muscleFatigue.enduranceRelief`（`[0, 2]`）与
 *   `muscleFatigue.recoveryDebtProlongation`（`[0, 4]`）均为 `value: null, status: unset,
 *   source: null`；无登记定量来源，仅方向候选（Holloszy & Coyle 1984 / Kiens 1993；
 *   Meeusen 2013 / Kreher 2012），不得写成人体默认值或 `validated`。
 */
import {
  finiteOr,
  getNsfwLactationSetting,
  getNsfwSexualSetting,
} from '../../../lib/parameters.js';
import {
  loadInteroceptionParams,
  type ExtensibleSensation,
  type InteroceptionIO,
  type InteroceptionState,
} from './interoception-params.ts';
import {
  computeBaseChannels,
  computeSecondaryChannels,
} from './interoception-senses.ts';
import {
  buildNextInteroceptionState,
  collectExtensibleInputs,
  computeDiscomfort,
} from './interoception-summary.ts';

export type { ExtensibleSensation };

export const id = 'interoception';
export const actionTypes: string[] = [];

const params = loadInteroceptionParams();

export const initialState: InteroceptionState = {
  hunger: params.hungerBaseline,
  fullness: params.fullnessBaseline,
  delayedSatietyMm: 0,
  mealTerminationDriveMm: 0,
  energyToneMm: params.energyToneBaselineMm,
  thirst: params.thirstFallbackMm,
  oralThirstReliefFraction: null,
  thirstProjectionAtSimulatedSeconds: null,
  volumeThirstMm: 0,
  osmoticThirstMm: 0,
  volumeThirstMarked: false,
  oralThirstReliefMm: 0,
  oralThirstReliefActive: false,
  urinaryUrgency: 0,
  discomfort: 0,
  sexualArousalMm: 0,
  dyspneaMm: 0,
  stressMm: 0,
  acuteStressMm: 0,
  slowStressMm: 0,
  sleepinessMm: 0,
  dryMouthMm: 0,
  libidoMm: 0,
  ovarianEstradiolLaggedPmolL: null,
  ovarianProgesteroneLaggedNmolL: null,
  bowelUrgencyMm: 0,
  heatMm: 0,
  coldMm: 0,
  warmthSeekingMm: 0,
  coolingSeekingMm: 0,
  hypocalcemiaMm: 0,
  hypercalcemiaMm: 0,
  hypoglycemiaMm: 0,
  palpitationMm: 0,
  sweatDampMm: 0,
  muscleFatigueMm: 0,
  muscleFatigueAcuteMm: null,
  uterineCrampMm: 0,
  mammaryFullnessMm: 0,
  hedonicCalmMm: 0,
  painMm: 0,
};

export const fields = {
  hunger: { unit: 'mm', mode: 'absolute' },
  fullness: { unit: 'mm', mode: 'absolute' },
  delayedSatietyMm: { unit: 'mm', mode: 'absolute' },
  mealTerminationDriveMm: { unit: 'mm', mode: 'absolute' },
  energyToneMm: { unit: 'mm', mode: 'absolute' },
  thirst: { unit: 'mm', mode: 'absolute' },
  oralThirstReliefFraction: { unit: '1', mode: 'absolute' },
  thirstProjectionAtSimulatedSeconds: { unit: 's', mode: 'absolute' },
  volumeThirstMm: { unit: 'mm', mode: 'absolute' },
  osmoticThirstMm: { unit: 'mm', mode: 'absolute' },
  volumeThirstMarked: { unit: '1', mode: 'absolute' },
  oralThirstReliefMm: { unit: 'mm', mode: 'absolute' },
  oralThirstReliefActive: { unit: '1', mode: 'absolute' },
  urinaryUrgency: { unit: 'mm', mode: 'absolute' },
  discomfort: { unit: 'mm', mode: 'absolute' },
  sexualArousalMm: { unit: 'mm', mode: 'absolute' },
  dyspneaMm: { unit: 'mm', mode: 'absolute' },
  stressMm: { unit: 'mm', mode: 'absolute' },
  acuteStressMm: { unit: 'mm', mode: 'absolute' },
  slowStressMm: { unit: 'mm', mode: 'absolute' },
  sleepinessMm: { unit: 'mm', mode: 'absolute' },
  dryMouthMm: { unit: 'mm', mode: 'absolute' },
  libidoMm: { unit: 'mm', mode: 'absolute' },
  ovarianEstradiolLaggedPmolL: { unit: 'pmol/L', mode: 'absolute' },
  ovarianProgesteroneLaggedNmolL: { unit: 'nmol/L', mode: 'absolute' },
  bowelUrgencyMm: { unit: 'mm', mode: 'absolute' },
  heatMm: { unit: 'mm', mode: 'absolute' },
  coldMm: { unit: 'mm', mode: 'absolute' },
  warmthSeekingMm: { unit: 'mm', mode: 'absolute' },
  coolingSeekingMm: { unit: 'mm', mode: 'absolute' },
  hypocalcemiaMm: { unit: 'mm', mode: 'absolute' },
  hypercalcemiaMm: { unit: 'mm', mode: 'absolute' },
  hypoglycemiaMm: { unit: 'mm', mode: 'absolute' },
  palpitationMm: { unit: 'mm', mode: 'absolute' },
  sweatDampMm: { unit: 'mm', mode: 'absolute' },
  muscleFatigueMm: { unit: 'mm', mode: 'absolute' },
  muscleFatigueAcuteMm: { unit: 'mm', mode: 'absolute' },
  uterineCrampMm: { unit: 'mm', mode: 'absolute' },
  mammaryFullnessMm: { unit: 'mm', mode: 'absolute' },
  hedonicCalmMm: { unit: 'mm', mode: 'absolute' },
  painMm: { unit: 'mm', mode: 'absolute' },
};

// 读取契约（试点）：只声明跨部位读取。轮初字段、上次发布、长期配置、io 函数依赖与
// 全快照扫描分开列出，避免把时效混在一起。上次发布实际包含 sexualDesire.cueDesireMm、
// thermoregulation.feverSetpointOffsetC（发热设定点偏移，°C）与
// thermoregulation.lutealSetpointOffsetC（黄体期设定点偏移，°C）；另含
// feverDrive.pyrogenicDrive（归一化致热驱动，1，仅经 readPublished，用于 painMm，禁止直读 feverDrive）；
// 冷热感对两项偏移各加一次。所有来源都是可选部位；部位缺席时沿用脚本内的软读默认值，
// 已加载但字段缺失或单位不符拒绝装配。可选包（NSFW 的 sexualResponse / sexualDesire）未安装时
// 这些来源按缺席处理。
export const reads = {
  fields: [
    { source: 'stomachSensory.mechanical', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'stomachSensory.overfullnessMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'stomachGhrelin.relativeConcentration', unit: '1', optionalPart: true, fallback: 1 },
    { source: 'duodenum.nutrientExposure', unit: 'kcal/min', optionalPart: true, fallback: 0 },
    { source: 'hypothalamusThirst.thirst', unit: 'mm', optionalPart: true, fallback: null },
    { source: 'hypothalamusThirst.osmoticComponentMm', unit: 'mm', optionalPart: true, fallback: null },
    { source: 'hypothalamusThirst.volumeComponentMm', unit: 'mm', optionalPart: true, fallback: null },
    { source: 'stomach.deliveredWaterMl', unit: 'mL', optionalPart: true, fallback: 0 },
    { source: 'stomach.lastIntakeAt', unit: 's', optionalPart: true, fallback: null },
    { source: 'bladder.volumeMl', unit: 'mL', optionalPart: true, fallback: 0 },
    { source: 'uterus.crampMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'mammaryGlands.fullnessMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'esophagus.chokingMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'sexualResponse.arousalMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'sexualResponse.afterglowMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'bloodOxygen.oxygenDeficit', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'adrenal.cortisolNmolL', unit: 'nmol/L', optionalPart: true, fallback: 0 },
    { source: 'autonomic.sympatheticMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'reward.wantingMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'reward.hedonicMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'reward.satietyMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'physicalActivity.remainingExerciseMin', unit: 'min', optionalPart: true, fallback: 0 },
    { source: 'physicalActivity.intensity', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'pineal.melatoninRelative', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'sleep.sleeping', unit: '1', optionalPart: true, fallback: false },
    { source: 'sleep.sleepPressureMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'sleep.sleepOnsetDriveMm', unit: 'mm', optionalPart: true, optionalField: true, fallback: 0 },
    { source: 'sleep.sleepInertiaMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'salivaryGlands.mouthMoistureMm', unit: 'mm', optionalPart: true, fallback: null },
    { source: 'testes.testosteroneRelative', unit: '1', optionalPart: true, fallback: null },
    { source: 'ovaries.estradiolPmolL', unit: 'pmol/L', optionalPart: true, fallback: null },
    { source: 'ovaries.progesteroneNmolL', unit: 'nmol/L', optionalPart: true, fallback: null },
    { source: 'pituitary.prolactinNgMl', unit: 'ng/mL', optionalPart: true, fallback: 8 },
    { source: 'glucose.concentrationMgDl', unit: 'mg/dL', optionalPart: true, fallback: null },
    { source: 'colon.bowelUrgencyMm', unit: 'mm', optionalPart: true, fallback: null },
    { source: 'colon.stoolG', unit: 'g', optionalPart: true, fallback: 0 },
    { source: 'colon.discomfortMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'thermoregulation.coreTemperatureC', unit: '°C', optionalPart: true, fallback: null },
    { source: 'thermoregulation.setpointC', unit: '°C', optionalPart: true, fallback: null },
    { source: 'bloodCalcium.mgDl', unit: 'mg/dL', optionalPart: true, fallback: null },
    { source: 'heart.heartRatePerMin', unit: '1/min', optionalPart: true, fallback: null },
    { source: 'blood.systolicMmHg', unit: 'mmHg', optionalPart: true, fallback: null },
    { source: 'skin.sweatVolumeMl', unit: 'mL', optionalPart: true, fallback: 0 },
    { source: 'muscleHead.glycogenG', unit: 'g', optionalPart: true, fallback: null },
    { source: 'muscleTrunk.glycogenG', unit: 'g', optionalPart: true, fallback: null },
    { source: 'muscleLimbs.glycogenG', unit: 'g', optionalPart: true, fallback: null },
    { source: 'muscleCondition.enduranceIndex', unit: '1', optionalPart: true, fallback: 1 },
    { source: 'muscleCondition.recoveryDebt', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'energyBalance.leptinRelative', unit: '1', optionalPart: true, optionalField: true, fallback: null },
  ],
  published: [
    { source: 'sexualDesire.cueDesireMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'thermoregulation.feverSetpointOffsetC', unit: '°C', optionalPart: true, fallback: 0 },
    { source: 'thermoregulation.lutealSetpointOffsetC', unit: '°C', optionalPart: true, fallback: 0 },
    { source: 'feverDrive.pyrogenicDrive', unit: '1', optionalPart: true, fallback: 0 },
  ],
  config: ['thermalProfile', 'nsfwSexual', 'nsfwLactation', 'parameterOverride'],
  functions: ['getThermalProfile'],
  scan: true,
};

export function heartbeat(io: InteroceptionIO): void {
  const nsfwSexualEnabled = getNsfwSexualSetting() !== false;
  const nsfwLactationEnabled = getNsfwLactationSetting() !== false;
  const nsfwEnabled = nsfwSexualEnabled || nsfwLactationEnabled;
  const dtMin = Math.max(0, finiteOr(io.dt, 60) / 60);
  const prevInteroception = io.read(id);

  const base = computeBaseChannels(io, prevInteroception, params, {
    dtMin,
    nsfwSexualEnabled,
    nsfwLactationEnabled,
  });
  const extensible = collectExtensibleInputs(io, id, nsfwEnabled);
  const discomfort = computeDiscomfort(base, extensible.discomfortMm, params.discomfortOnsetMm);
  const secondary = computeSecondaryChannels(io, prevInteroception, params, {
    dtMin,
    nsfwSexualEnabled,
    discomfort,
    sexualArousalMm: base.sexualArousalMm,
    afterglowMm: base.afterglowMm,
    uterineCrampMm: base.uterineCrampMm,
  });

  io.write(buildNextInteroceptionState(
    base,
    secondary,
    discomfort,
    extensible.sensations,
    io.simulatedSeconds,
  ));
}
