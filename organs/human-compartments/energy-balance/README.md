# 能量平衡与慢组织骨架（`energyBalance`）

[脚本 `energy-balance.ts`](energy-balance.ts) 是根、女性、男性与可选 `human-lipid` 清单共用的能量平衡隔室，部位 id 为 `energyBalance`。同一部位内维护五层结构：M51 的**总能量流量/累计账与慢脂肪/瘦组织骨架**、M57 的**参数门控脂肪氧化分解子账**、M89 的**参数门控结构化静息支出模式（一期）**、M92 的**参数门控瘦素相对代理（一期，仅 `leptinRelative`）**，以及 M76/M96 第三阶段的**参数门控适应性产热支出调节（`adaptiveThermogenesisKcal` / `totalExpenditureEnergyKcal`）**。本脚本只写自己的 23 个字段，不调用 `transfer`，不改 `bodyComposition`、`profile`、体液、肝/肌糖原、`bloodOxygen`、体温、激素或 `human-lipid` 脂肪链。

**当前状态：** 脚本、参数文件与四份清单挂载已实现；除 `energyBalance.kcalPerMlOxygen = 0.005`（`design`，与 `thermoregulation.metabolicFactor` 同量）外，全部转换、分配、速率、脂肪氧化驱动/RQ、结构化静息、M92 瘦素代理三参数与 M76/M96 适应性产热四参数默认 `null` / `unset`、`source: null`。默认启动走 legacy 总能量账（3 个结构化 resting 字段、`leptinRelative` 与 `adaptiveThermogenesisKcal` 写 `null`，`totalExpenditureEnergyKcal` 恒等于 `expenditureEnergyKcal`），不产生任何组织质量、脂肪氧化或瘦素代理数值；结构化静息模式仅在 3 个 resting 参数成组显式配置时启用，瘦素代理仅在 3 个 leptin 参数成组显式配置时启用，适应性产热仅在 4 个 adaptiveThermogenesis 参数成组显式配置时启用（测试仅用显式 test-only 参数覆盖），且均不联动 `bloodOxygen` 供需、`thermoregulation` 热账或 `bodyFluid`。未做真实 DSH 会话、独立人体或临床验证，不能称 `validated`。`body_state` / `feelings` 的 `body` 焦点按 `slowMassChangeKg` 方向给出零数字定性文案（不入全局摘要）；同轮慢组织变化在下一轮经 `slowMassChangeKg` 进入适应性产热。M76 第二/三阶段其余输出（延迟饱腹、餐终止驱动、餐食奖赏增益、`energyTone`、冷热寻求）由 `interoception` 与 `reward` 的默认关闭/默认中性参数实现，本模块不新增 `body_state` 文案、动作或通知；GH/IGF-1/FFA/蛋白池未建模（仅证据登记）。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

<details>
<summary>energy-balance.parameters.json</summary>

参数文件：[`energy-balance.parameters.json`](energy-balance.parameters.json)。入口及清单：[`energy-balance.ts`](energy-balance.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`energy-balance.ts`](energy-balance.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `energyBalance.kcalPerMlOxygen` | `0.005` | `kcal/mL` | `design` | 无 | — |
| `energyBalance.kcalPerKgFatMass` | `null` | `kcal/kg` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.kcalPerKgLeanMass` | `null` | `kcal/kg` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatShareOfSurplus` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatShareOfDeficit` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.maxFatGainKgPerDay` | `null` | `kg/day` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.maxFatLossKgPerDay` | `null` | `kg/day` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.maxLeanGainKgPerDay` | `null` | `kg/day` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.maxLeanLossKgPerDay` | `null` | `kg/day` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationShareBase` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationActivityPeakIntensity` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationActivityGainBelowPeak` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationActivityLossAbovePeak` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationFastingGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationFastingHalfTimeMin` | `null` | `min` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationInsulinReferencePmolL` | `null` | `pmol/L` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationInsulinSuppressionGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationCortisolReferenceNmolL` | `null` | `nmol/L` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationCortisolGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationSympatheticGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationThyroxineGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.fatOxidationTrainingLoadGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.weirO2KcalPerL` | `null` | `kcal/L` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.weirCo2KcalPerL` | `null` | `kcal/L` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.rqFat` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.rqCarb` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.restingKcalPerKgFfmPerDay` | `null` | `kcal/(kg·day)` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.restingKcalPerKgFatMassPerDay` | `null` | `kcal/(kg·day)` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.restingInterceptKcalPerDay` | `null` | `kcal/day` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.leptinReferenceFatKg` | `null` | `kg` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.leptinAdiposityGain` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.leptinMaxRelative` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.adaptiveThermogenesisDownGainPerKg` | `null` | `1/kg` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.adaptiveThermogenesisUpGainPerKg` | `null` | `1/kg` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.adaptiveThermogenesisMaxDownFraction` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `energyBalance.adaptiveThermogenesisMaxUpFraction` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |

</details>

<!-- organ-parameters:end -->

## 1. 职责与边界

- **动作级摄入**：只读取本轮 `io.actions` 中经 `lib/intake.js` `parseIntake` 判为合法的 `eat` / `drink` 动作；每个动作只在生效轮计一次，`durationMin > 0` 的整餐在同一轮一次计入（与 `stomachGhrelin` 现有口径一致，不是胃排空曲线）。非法动作完全忽略，不记 0 或 unknown。
- **支出代理（legacy 默认）**：只读取轮初 `bloodOxygen.oxygenConsumptionMlMin`，使用 `kcalPerMlOxygen` 换算；由此自动继承既有甲状腺 T4、睡眠分期、活动强度与消化营养暴露链路，但存在一轮快照滞后。它不是间接测热实测，也不含 CO2/RQ、尿氮、EPOC、寒战、发热或适应性产热。
- **结构化静息支出（M89 一期，参数门控）**：仅当 `restingKcalPerKgFfmPerDay`、`restingKcalPerKgFatMassPerDay`、`restingInterceptKcalPerDay` 三项全部非 `null` 时启用（全 `null` 为 legacy；部分配置在 import 期抛错）。开启时**不再读取旧总需氧**，改读轮初 `bloodOxygen.basalOxygenModifier`（无量纲修正系数，> 0）与 `activityOxygenDemandMlMin` / `digestionOxygenDemandMlMin`，用本模块 `slowLeanMassKg` / `slowFatMassKg`（都须已知且 ≥ 0，否则抛错不写）直接算 resting 并叠加活动/消化分量：`expenditureEnergyKcal = restingEnergyKcal + activityEnergyKcal + digestionEnergyKcal`。结构化 resting **替换**旧基础氧耗分量，不是叠加；modifier 只乘 resting 一次，活动/消化不缩放；既有 `digestionGain` 只经 `digestionEnergyKcal` 计一次（餐后产热代理，不再另加 TEF）；`thermoregulation.metabolicHeatKcal` 与支出同源同值，不入本账；无 EPOC/寒战项。`bloodOxygen` 未加载时活动/消化取 0、modifier 取 1。legacy 模式把三个新输出字段写为 `null`。
- **适应性产热（M76/M96 第三阶段，参数门控）**：四个参数 `adaptiveThermogenesisDownGainPerKg`（`>= 0`）、`adaptiveThermogenesisUpGainPerKg`（`>= 0`）、`adaptiveThermogenesisMaxDownFraction`（`[0, 1]`）、`adaptiveThermogenesisMaxUpFraction`（`[0, 1]`）必须全 `null`（关闭，默认）或全非 `null`（启用），部分配置在 import 期抛错；旧 v3 冻结参数文件缺这些键时按 `null`（`parameters[id] ?? null`），不抛错。启用且轮初已提交 `slowMassChangeKg`（`undefined` 时取 `initialState.slowMassChangeKg`）为有限数字时，按
  `fraction = clamp(upGain × max(0, Δkg) − downGain × max(0, −Δkg), −maxDown, +maxUp)`、`adaptiveThermogenesisKcal = expenditureEnergyKcal × fraction` 计算，并令 `totalExpenditureEnergyKcal = max(0, expenditureEnergyKcal + adaptiveThermogenesisKcal)`（启用但 Δkg 缺失/非法时 `adaptiveThermogenesisKcal = null`、`totalExpenditureEnergyKcal = expenditureEnergyKcal`）。`netEnergyKcal` 改用 `totalExpenditureEnergyKcal`，累计、慢组织分配、`unallocatedEnergyKcal` 仍按 `netEnergyKcal`；脂肪氧化子账仍只分解原始 `expenditureEnergyKcal`，不把适应性产热当作底物分配或二次扣减。Δkg 取轮初已提交的 `slowMassChangeKg`（不读同轮慢组织分配输出，避免与依赖 `netEnergyKcal` 的分配成环），非 `null` 启用状态下同轮新 `slowMassChangeKg` 从下一轮起进入。不由瘦素驱动（防与慢脂肪代理双计），不拆 REE/TEF/NREE/EPOC/寒战/肌效率/SNS/PNS/T3，也不回写 `thermoregulation` 或 `profile`；方向证据仅摘要级候选（Leibel 1995、Heilbronn 2006、Rosenbaum & Leibel 2010，见 `references/notes`），四参数默认 `unset/null`，不是人体固定系数或 `validated`。
- **短期波动分离**：本部位不读取 `bodyComposition`、`bodyFluid`、肝/肌 `glycogenG` 或 `stomach` 内容；饮水与糖原波动不会进入慢组织或能量账。`human-lipid` 预设的 150 g 短程 `adipose` 库、`lipidCirculation` 与 `lipidBile` 链也不接入本隔室。
- **慢组织骨架**：`slowFatMassKg` / `slowLeanMassKg` 的初值只来自 `profile.weightKg` 与 `profile.bodyFatPercent`（与 `bodyComposition` 同一二分规则）；`bodyFatPercent` 未知（省略或 `null`）时慢组织字段保持 `null`，不从体重、身高、BMI、清单或性别反推。慢组织换算只在 8 项转换/分配/速率参数全部非 `null` **且**初始慢组织数值已知时执行。
- **脂肪氧化子账**：是 `expenditureEnergyKcal` 的内部拆分，不是额外支出项；启用与否都不改 `netEnergyKcal`、`cumulativeEnergyBalanceKcal`、`slow*` 或 `unallocatedEnergyKcal`。`fatOxidationShareBase` 为 `null` 时整个子账关闭，所有脂肪氧化输出为 `null`（`substrateUnassignedKcal = expenditureEnergyKcal`，`cumulativeFatOxidationKcal` 保持原值）。
- **瘦素相对代理（M92 一期，参数门控）**：`leptinRelative` 只是慢脂肪存量 `slowFatMassKg` 的单调相对代理读数，不是实测 leptin `ng/mL`、瘦素抵抗、受体动态或剂量-反应模型。仅当 `leptinReferenceFatKg`（`> 0`）、`leptinAdiposityGain`（`≥ 0`）、`leptinMaxRelative`（`> 0`）三项全部非 `null`，且 `slowFatMassKg` 为有限非负数字时计算 `clamp(1 + leptinAdiposityGain × (slowFatMassKg / leptinReferenceFatKg − 1), 0, leptinMaxRelative)`；否则写 `null`（不写 1 或 0 冒充）。每轮重算，与同轮写出的 `slowFatMassKg` 一致；不读取 `bodyComposition.bodyFatPercent` 或静态体组成反推（`slowFatMassKg` 初值仍只来自 `profile`，慢组织换算默认关闭时保持初值）。不改变慢组织分配、脂肪氧化、净能量、累计能量与 `unallocatedEnergyKcal`，不写其他部位、不新增动作/通知。三项参数默认全部 `unset/null`，旧 v3 冻结参数文件缺键按 `null` 关闭。M76 第二/三阶段的延迟饱腹、餐终止驱动与餐食奖赏增益在 `interoception` / `reward` 默认关闭参数中实现，`energyTone` 与冷热寻求在 `interoception` 默认中性设计中实现；GH/IGF-1、FFA 与蛋白池只登记证据，未建模。

## 2. 字段

全部字段均为 `mode: "absolute"`，无 `transferIn` / `transferOut`。输出值均为有限数字或允许的显式 `null`，满足 JSON-safe。

| 字段 | 单位 | 初值 | 含义 |
| --- | --- | --- | --- |
| `intakeEnergyKcal` | kcal | 0 | 本轮合法摄入中 `recordedNutrition.fields.energyKcal` 为 `known` 或 `estimated` 的能量之和；不含 `unknown` |
| `estimatedIntakeEnergyKcal` | kcal | 0 | `intakeEnergyKcal` 中 `status === "estimated"` 的子集（不是额外能量，不重复计入） |
| `unaccountedIntakeCount` | 1 | 0 | 本轮合法摄入中能量字段为 `unknown` 的动作条数；不把未知当 0 |
| `expenditureEnergyKcal` | kcal | 0 | 本轮估计原始总支出（不含适应性产热）；legacy = 轮初 `bloodOxygen.oxygenConsumptionMlMin × kcalPerMlOxygen × dtMin`；结构化 = `restingEnergyKcal + activityEnergyKcal + digestionEnergyKcal` |
| `adaptiveThermogenesisKcal` | kcal | `null` | 适应性产热支出调整量（可正可负）；四参数全 `null` 关闭或启用但 Δkg 缺失/非法时为 `null`（不写 0 冒充）；启用且 Δkg 有限时为 `expenditureEnergyKcal × fraction` |
| `totalExpenditureEnergyKcal` | kcal | 0 | `max(0, expenditureEnergyKcal + (adaptiveThermogenesisKcal ?? 0))`；默认/关闭/旧档时为 `expenditureEnergyKcal` |
| `netEnergyKcal` | kcal | 0 | `intakeEnergyKcal − totalExpenditureEnergyKcal`（流量；正盈余/负缺口） |
| `cumulativeEnergyBalanceKcal` | kcal | 0 | 自建档/首次写入以来累计净能量（慢账，跨重启保留） |
| `unallocatedEnergyKcal` | kcal | 0 | 本轮净能量中未分配到慢组织的部分；慢组织换算关闭时等于 `netEnergyKcal` |
| `restingEnergyKcal` | kcal | `null` | 结构化静息支出 = `(restingKcalPerKgFfmPerDay × slowLeanMassKg + restingKcalPerKgFatMassPerDay × slowFatMassKg + restingInterceptKcalPerDay) × dtDay × basalOxygenModifier`；legacy 为 `null`（不写 0 冒充） |
| `activityEnergyKcal` | kcal | `null` | 结构化活动支出 = 轮初 `bloodOxygen.activityOxygenDemandMlMin × kcalPerMlOxygen × dtMin`；legacy 为 `null` |
| `digestionEnergyKcal` | kcal | `null` | 结构化消化支出 = 轮初 `bloodOxygen.digestionOxygenDemandMlMin × kcalPerMlOxygen × dtMin`（现有 `digestionGain` 餐后产热代理，只计一次）；legacy 为 `null` |
| `slowFatMassKg` | kg | 体脂已知：`weightKg × bodyFatPercent / 100`；否则 `null` | 慢脂肪质量；仅参数就绪且初值已知时按净能量更新 |
| `slowLeanMassKg` | kg | 体脂已知：`weightKg − slowFatMassKg`；否则 `null` | 慢去脂组织质量；口径同 `bodyComposition.fatFreeMassKg`（含骨/水等定义边界，不是骨骼肌量） |
| `slowBodyMassKg` | kg | 体脂已知：`weightKg`；否则 `null` | `slowFatMassKg + slowLeanMassKg` |
| `slowMassChangeKg` | kg | 体脂已知：0；否则 `null` | 相对建档初值的慢组织累计变化，随每轮组织增量累加 |
| `leptinRelative` | 1 | `null` | 慢脂肪存量单调代理读数；三参数全非 `null` 且 `slowFatMassKg` 有限非负时为 `clamp(1 + gain × (slowFatMassKg / refFatKg − 1), 0, maxRelative)`，否则 `null`；不是实测 leptin 浓度或瘦素抵抗 |
| `fatOxidationKcal` | kcal | `null` | 本轮总支出中来自脂肪氧化的能量；未启用/未知为 `null`，不写 0 冒充 |
| `fatOxidationShare` | 1 | `null` | 本轮脂肪氧化占总支出的份额（0–1）；仅启用且 `expenditure > 0` 时有限，`expenditure = 0` 时为 `null`（避免 0/0） |
| `substrateUnassignedKcal` | kcal | 0（首轮覆写） | 总支出中未分配给脂肪氧化的部分；启用时 `expenditure − fatOxidationKcal`，未启用时等于 `expenditure` |
| `fatOxidizedG` | g | `null` | 脂肪氧化质量当量 = `fatOxidationKcal / (kcalPerKgFatMass / 1000)`；仅 `kcalPerKgFatMass` 非 `null` 时计算，否则 `null`；不是慢脂肪库存转移 |
| `rqProxy` | 1 | `null` | 可选两底物（脂肪/碳水、非蛋白）呼吸商代理；仅启用、`expenditure > 0` 且四项 RQ 参数成组配置时计算；不是实测 VCO2/VO2 或血气读数 |
| `cumulativeFatOxidationKcal` | kcal | `null` | 启用期间累计脂肪氧化能量；首次启用从当前 `fatOxidationKcal` 起累计，重启保留；禁用后保留已累计值不追溯清零，从未启用为 `null` |

`unallocatedEnergyKcal` 与 `substrateUnassignedKcal` 含义不同：前者是**净能量**中未分配给慢组织的部分（与慢组织结构 `allocatedKcal` 共同守恒 `netEnergyKcal`）；后者是**总支出**中未拆分为脂肪氧化的部分（与 `fatOxidationKcal` 共同构成 `expenditureEnergyKcal`）。结构化模式下 `restingEnergyKcal + activityEnergyKcal + digestionEnergyKcal` 恒等于 `expenditureEnergyKcal`；三个结构化 resting 字段在 legacy 模式保持 `null`。默认/关闭时 `adaptiveThermogenesisKcal` 为 `null`、`totalExpenditureEnergyKcal = expenditureEnergyKcal`；脂肪氧化分解与 `substrateUnassignedKcal` 始终按原始 `expenditureEnergyKcal`，`netEnergyKcal` 与 `unallocatedEnergyKcal` 按 `totalExpenditureEnergyKcal`。

## 3. 方程

设 `dtMin = io.dt / 60`、`dtDay = dtMin / 1440`。

### 3.1 摄入与总能量账（M51；默认 legacy）

```text
for action of io.actions:
  intake = parseIntake(action, io.dt)        // 非法动作返回 null，忽略
  if intake === null: continue
  recorded = readRecordedNutrition(action)
             ?? buildRecordedNutritionFromIntake(action, { source: 'direct' })
  energy = recorded.fields.energyKcal
  known:     intakeEnergyKcal += energy.value
  estimated: intakeEnergyKcal += energy.value; estimatedIntakeEnergyKcal += energy.value
  unknown:   unaccountedIntakeCount += 1      // 不计入 intakeEnergyKcal

VO2 = 轮初 bloodOxygen.oxygenConsumptionMlMin   // 上游未加载按 0；已加载非法抛错
expenditureEnergyKcal = VO2 × kcalPerMlOxygen × dtMin
restingEnergyKcal = activityEnergyKcal = digestionEnergyKcal = null
adaptiveThermogenesisKcal = null
totalExpenditureEnergyKcal = expenditureEnergyKcal
netEnergyKcal = intakeEnergyKcal − totalExpenditureEnergyKcal
cumulativeEnergyBalanceKcal = prev.cumulativeEnergyBalanceKcal + netEnergyKcal
```

缺少 `energyKcal` 的合法 `drink` 在 `parseIntake` 中按 0 合法通过，但 `buildRecordedNutritionFromIntake` 保留其能量字段为 `unknown`（不是 0），因此计入 `unaccountedIntakeCount` 而非 `intakeEnergyKcal`。显式 `energyKcal: 0` 或携带 `recordedNutrition` 的 `known` 0 则计入 `known`（值 0）。`durationMin > 0` 的整餐在首个生效轮一次计入；同一批次失败重试时上一轮未提交，重试成功后只累计一次。

### 3.2 结构化静息支出（M89 一期，参数门控）

3 个参数全 `null` 时走 §3.1 legacy；全非 `null` 时启用本模式（部分配置在 import 期抛错）。结构化模式不读 `bloodOxygen.oxygenConsumptionMlMin` 总量；读取轮初 `bloodOxygen.activityOxygenDemandMlMin`（未加载 fallback 0）、`digestionOxygenDemandMlMin`（fallback 0）、`basalOxygenModifier`（fallback 1；已加载但字段缺失、非有限或 ≤ 0 抛错），并从本模块状态取 `slowLeanMassKg` / `slowFatMassKg`（须非 `null`、有限且 ≥ 0，否则抛错使本轮失败不写）：

```text
restingKcal = (restingKcalPerKgFfmPerDay × slowLeanMassKg
             + restingKcalPerKgFatMassPerDay × slowFatMassKg
             + restingInterceptKcalPerDay) × dtDay × basalOxygenModifier
activityEnergyKcal = activityOxygenDemandMlMin × kcalPerMlOxygen × dtMin
digestionEnergyKcal = digestionOxygenDemandMlMin × kcalPerMlOxygen × dtMin
expenditureEnergyKcal = restingKcal + activityEnergyKcal + digestionEnergyKcal
netEnergyKcal = intakeEnergyKcal − expenditureEnergyKcal
```

- **去重边界**：结构化 resting 替换旧 `bloodOxygen` 基础氧耗分量（旧 legacy 基础项不再计入）；活动/消化各只经 `bloodOxygen` 已验证分量计一次；现有 `digestionGain` 餐后产热代理只出现在 `digestionEnergyKcal`，不新增 TEF 加项；`thermoregulation.metabolicHeatKcal` 与 legacy 支出同源同值，本模块不改热账；无 EPOC 或寒战项。
- **调制作用范围**：`basalOxygenModifier`（T4 因子 × 睡眠代谢因子）只乘结构化 resting 一次；活动/消化分量本身不带 T4/睡眠缩放，不重复乘。慢组织第 N 轮的新值只影响第 N+1 轮 resting（轮初快照）；`slowLeanMassKg` / `slowFatMassKg` 为 `null`（如 `profile.bodyFatPercent` 未知）时结构化轮失败不写。
- 结构化模式不改变 §3.3 慢组织换算与 §3.4 脂肪氧化子账的公式与守恒关系；默认参数 legacy 轨迹逐点不变。

### 3.3 慢组织换算（M51，参数门控）

仅当 `kcalPerKgFatMass`、`kcalPerKgLeanMass`、`fatShareOfSurplus`、`fatShareOfDeficit`、`maxFatGainKgPerDay`、`maxFatLossKgPerDay`、`maxLeanGainKgPerDay`、`maxLeanLossKgPerDay` 全部非 `null`，且 `prev.slowFatMassKg` / `prev.slowLeanMassKg` 均为有限数字时执行；否则慢组织字段保持原值，`unallocatedEnergyKcal = netEnergyKcal`。

```text
if netEnergyKcal > 0:
  fatDesiredKg  = netEnergyKcal × fatShareOfSurplus / kcalPerKgFatMass
  leanDesiredKg = netEnergyKcal × (1 − fatShareOfSurplus) / kcalPerKgLeanMass
else if netEnergyKcal < 0:
  deficitKcal   = −netEnergyKcal
  fatDesiredKg  = deficitKcal × fatShareOfDeficit / kcalPerKgFatMass
  leanDesiredKg = deficitKcal × (1 − fatShareOfDeficit) / kcalPerKgLeanMass

每组织：
  gain = min(desiredKg, max*GainKgPerDay × dtDay)
  loss = min(-desiredKg, max*LossKgPerDay × dtDay, max(0, availableMassKg))
  deltaKg = gain 或 −loss（净能量为 0 时 deltaKg = 0）

slowFatMassKg    += fatDeltaKg
slowLeanMassKg   += leanDeltaKg
slowBodyMassKg    = slowFatMassKg + slowLeanMassKg
slowMassChangeKg += fatDeltaKg + leanDeltaKg

allocatedKcal         = fatDeltaKg × kcalPerKgFatMass + leanDeltaKg × kcalPerKgLeanMass
unallocatedEnergyKcal = netEnergyKcal − allocatedKcal
```

守恒式 `netEnergyKcal = allocatedKcal + unallocatedEnergyKcal` 在每轮成立（在浮点精度内）；组织量不会因缺口变为负数；`unallocatedEnergyKcal` 是流量，不是库存。未启用时慢组织值（可能是 `null` 或初始基线）不变，`slowMassChangeKg` 保持 0 或 `null`。

### 3.4 脂肪氧化分解子账（M57，参数门控）

`fatOxidationShareBase` 为唯一启用开关。子账始终分解原始 `expenditureEnergyKcal`，不包含 `adaptiveThermogenesisKcal`，也不受其正负影响。驱动项只读取已配置参数组对应的轮初字段；每组参数必须全 `null` 或全非 `null`：

```text
I = (physicalActivity.remainingExerciseMin > 0)
    ? clamp(physicalActivity.intensity, 0, 1) : 0
activityTerm =
  I <= peakIntensity ? gainBelowPeak × I
                     : gainBelowPeak × peakIntensity − lossAbovePeak × (I − peakIntensity)

fastingDriver = m / (m + fastingHalfTimeMin)
  m = stomachGhrelin.minutesSinceEnergyIntake

insulinTerm   = −suppressionGain × max(0, insulinPmolL / insulinReferencePmolL − 1)
cortisolTerm  = cortisolGain × max(0, cortisolNmolL / cortisolReferenceNmolL − 1)
sympatheticTerm = sympatheticGain × clamp(sympatheticMm / 100, 0, 1)
thyroxineTerm = thyroxineGain × max(0, thyroxineRelative − 1)
trainingTerm  = trainingLoadGain × clamp(trainingLoad, 0, 1)

share = clamp(shareBase + 已配置的以上各项之和 + fastingGain × fastingDriver, 0, 1)
E = expenditureEnergyKcal
```

启用时：

- `E > 0`：`fatOxidationKcal = E × share`；`fatOxidationShare = share`；`substrateUnassignedKcal = max(0, E − fatOxidationKcal)`（钳位浮点尾巴）；`fatOxidizedG = kcalPerKgFatMass 非 null ? fatOxidationKcal / (kcalPerKgFatMass / 1000) : null`；`cumulativeFatOxidationKcal = (prev 有限 ? prev : 0) + fatOxidationKcal`。
- `E = 0`：`fatOxidationKcal = 0`；`fatOxidationShare = null`；`substrateUnassignedKcal = 0`；`rqProxy = null`；`fatOxidizedG = kcalPerKgFatMass 非 null ? 0 : null`；`cumulativeFatOxidationKcal` 保持已有累计或首次为 0。
- 可选 `rqProxy`（仅 RQ 四项全非 `null` 且 `E > 0`）：

```text
eFat  = weirO2KcalPerL + weirCo2KcalPerL × rqFat
eCarb = weirO2KcalPerL + weirCo2KcalPerL × rqCarb
o2FatShare = (share / eFat) / (share / eFat + (1 − share) / eCarb)
rqProxy = rqFat × o2FatShare + rqCarb × (1 − o2FatShare)
```

- 未启用（`fatOxidationShareBase === null`）：`fatOxidationKcal` / `fatOxidationShare` / `fatOxidizedG` / `rqProxy` 为 `null`，`substrateUnassignedKcal = E`，`cumulativeFatOxidationKcal` 保持 `prev`（从未启用为 `null`）。若此时任何驱动或 RQ 参数非 `null`，模块在加载时抛错。
- 缺失可选上游部位按“无该项”中性处理（不读该驱动，项为 0）；已加载但字段缺失、非有限或超范围时抛错，本轮不写。合法 0 保留（如 0 强度、0 交感、0 胰岛素；0 胰岛素低于参照使抑制项为 0）。
- `rqProxy` 是两底物非蛋白近似，只作读数，不反改 `expenditureEnergyKcal` 或 `bloodOxygen`；`kcalPerMlOxygen = 0.005` 仍固定对应约 RQ 0.96 的上端。

### 3.5 适应性产热（M76/M96 第三阶段，参数门控）

4 项参数全 `null` 时关闭（`adaptiveThermogenesisKcal = null`，`totalExpenditureEnergyKcal = expenditureEnergyKcal`）；全非 `null` 时启用（部分配置在 import 期抛错；读取用 `parameters[id] ?? null` 兼容旧 v3 冻结参数文件缺键按 `null` 关闭）。启用时读取轮初已提交状态中的 `Δkg = slowMassChangeKg`（`state.slowMassChangeKg === undefined` 时取 `initialState.slowMassChangeKg`；不读本轮稍后写出的新慢组织结果，避免与 `netEnergyKcal` → 慢组织分配的依赖成环）：

```text
if 启用 && Δkg 是有限数字:
  upTerm   = adaptiveThermogenesisUpGainPerKg   × max(0, Δkg)
  downTerm = adaptiveThermogenesisDownGainPerKg × max(0, −Δkg)
  fraction = clamp(upTerm − downTerm,
                   −adaptiveThermogenesisMaxDownFraction,
                   +adaptiveThermogenesisMaxUpFraction)
  adaptiveThermogenesisKcal = expenditureEnergyKcal × fraction
else:
  adaptiveThermogenesisKcal = null
totalExpenditureEnergyKcal = max(0, expenditureEnergyKcal + (adaptiveThermogenesisKcal ?? 0))
netEnergyKcal = intakeEnergyKcal − totalExpenditureEnergyKcal
```

随后 §3.1、§3.3 的累计、慢组织分配与 `unallocatedEnergyKcal` 均按新的 `netEnergyKcal` 计算；§3.4 脂肪氧化子账仍按原始 `expenditureEnergyKcal` 分解，不把 `adaptiveThermogenesisKcal` 当底物或重复扣减。启用且状态已有有限 `slowMassChangeKg` 时，同一轮慢组织分配的新变化最早下一轮进入适应性产热；关闭或不满足条件时该项写 `null`（旧档/未配置兼容），不写 0 冒充。该层不读 `leptinRelative`、`bloodOxygen` 之外新部位、不写回慢组织之外状态或上游，也不新增 `body_state`、动作、transfer 或通知。方向证据仅为摘要级候选（Leibel 1995、Heilbronn 2006、Rosenbaum & Leibel 2010，见 `references/notes`），四参数 `design` 占位证据边界见 `energy-balance.parameters.json`，不得称 `validated`。

### 3.6 瘦素相对代理（M92 一期，参数门控）

`leptinReferenceFatKg`、`leptinAdiposityGain`、`leptinMaxRelative` 三项全 `null` 时关闭（`leptinRelative = null`）；全非 `null` 时启用，部分配置在 import 期抛错（旧 v3 冻结参数文件缺这些键按 `null` 关闭）。每轮在本模块写出的 `slowFatMassKg` 确定后重算（慢组织换算默认关闭时即轮初保持值；开启时与同轮更新后的慢脂肪质量一致）：

```text
leptinDelta   = slowFatMassKg / leptinReferenceFatKg − 1      // 仅在 slowFatMassKg 有限且 >= 0 时
leptinRelative = clamp(1 + leptinAdiposityGain × leptinDelta, 0, leptinMaxRelative)
```

`slowFatMassKg` 为 `null`、非有限数、负数或输入非法时 `leptinRelative = null`；`leptinAdiposityGain = 0` 时代理为 `clamp(1, 0, leptinMaxRelative)`。该层只读自身轮初状态与同轮慢组织结果，不读取 `bodyComposition.bodyFatPercent`、`profile` 静态组成或上游新动作；不改变 §3.1–§3.5 的任何账项与守恒（包括适应性产热总量和慢组织分配）。方向证据仅为摘要级候选笔记（[`references/notes/considine-1996.md`](references/notes/considine-1996.md)、[`maffei-1995.md`](references/notes/maffei-1995.md)、[`farooqi-2002.md`](references/notes/farooqi-2002.md)、[`rosenbaum-2008.md`](references/notes/rosenbaum-2008.md) 等，`results_seen`、非 `validated`），三参数默认全 `unset/null`。

## 4. 参数与激活规则

默认全部新增参数 `value: null` / `status: "unset"` / `source: null`；仅 `energyBalance.kcalPerMlOxygen = 0.005` 为 `design`（与 `thermoregulation.metabolicFactor` 同量，是工程换算常数，不是间接测热测量或 `validated`）。模块 import 时经 `lib/parameters.js` 只读加载，并做硬校验：

- `kcalPerMlOxygen` 必须为正有限数；其余参数非 `null` 时必须有限并满足范围：能量密度与速率参数 `> 0`，份额与 `rqFat` / `rqCarb` 在 `[0, 1]`，禁食半时与参照 `> 0`，各级增益 `≥ 0`，Weir 系数 `> 0`；结构化 resting 三参数中 `restingKcalPerKgFfmPerDay > 0`、`restingKcalPerKgFatMassPerDay ≥ 0`、`restingInterceptKcalPerDay ≥ 0`；M92 瘦素代理三参数中 `leptinReferenceFatKg > 0`、`leptinAdiposityGain ≥ 0`、`leptinMaxRelative > 0`。不满足在模块加载期抛错，不进入心跳。
- M76/M96 适应性产热：`adaptiveThermogenesisDownGainPerKg` 与 `adaptiveThermogenesisUpGainPerKg` 须为有限非负数，`adaptiveThermogenesisMaxDownFraction` 与 `adaptiveThermogenesisMaxUpFraction` 须在 `[0, 1]`；四项必须全 `null`（关闭，默认）或全非 `null`（启用），部分配置在加载期抛错。读取使用 `parameters[id] ?? null`，旧 v3 冻结参数文件缺这些键按 `null` 关闭、不抛错。启用但 `slowMassChangeKg` 缺失/非有限时该项按 `null` 处理而非抛错。
- M92 瘦素代理：`leptinReferenceFatKg`、`leptinAdiposityGain`、`leptinMaxRelative` 三项必须全 `null`（关闭，默认）或全非 `null`（启用），部分配置在加载期抛错。读取使用 `parameters[id] ?? null`（不是 `requireParameter`），因此旧 v3 冻结参数文件缺这些键时按 `null` 关闭、不抛错；不使用静态 `bodyComposition` 或 `profile` 反推代理值。
- M51 慢组织换算：8 项参数任一为 `null` 时不启用慢组织换算；非 `null` 值仍须通过上述校验。参数齐备但 `profile.bodyFatPercent` 未知或已有慢组织字段为 `null` 时同样不执行换算。
- M57 脂肪氧化：`fatOxidationShareBase` 为 `null` 时其余驱动/RQ 参数必须全为 `null`，否则加载期抛错。`base` 非 `null` 时，Activity（峰值/之下增益/之上损失）、Fasting（增益/半时）、Insulin（参照/抑制增益）、Cortisol（参照/增益）、RQ（两项 Weir + 两项 RQ 端点）各自必须全空或全非空；交感、T4、训练负荷增益为单项可选参数。部分配置在加载期抛错，不静默忽略。
- M89 结构化静息：`restingKcalPerKgFfmPerDay`、`restingKcalPerKgFatMassPerDay`、`restingInterceptKcalPerDay` 三项必须全 `null`（legacy）或全非 `null`（结构化），部分配置在加载期抛错。读取新参数使用 `parameters[id] ?? null`（不是 `requireParameter`），因此旧 v3 冻结参数文件缺这些键时按 `null` → legacy 处理、不抛错。组形式支持 component（FFM 项 + 脂肪量项 + 截距，可显式 0）与 regression（脂肪量项显式 0、FFM 项 + 截距）两种互斥表达；不得把 FFM 回归与独立脂肪项再叠加。

所有未登记来源的数值都不写入仓库默认；测试仅在显式 test-only 参数覆盖（`setWorkerParameterConfig` / 真实 Gateway 存档顶层 `parameters`）中临时设置，不能把测试值当成人体默认或 `validated`。`kcalPerKgFatMass`、`fatShareOf*`、`max*KgPerDay`、脂肪氧化驱动系数、结构化 resting 三参数（候选 Wang 2010/Cunningham 1991/Ravussin 1986 量级仅摘要级背景，未登记为仓库默认）与 M92 瘦素代理三参数及适应性产热四参数的证据缺口和口径冲突（FM vs 湿脂肪组织、FFM 能量密度、Forbes 状态依赖分配、Weir/RQ 固定系数、无 leptin 定量斜率/参考脂肪量、无适应性产热人体固定增益/上限/时间常数等）见上游调研记录，未登记来源前保持 `unset`；瘦素与适应性产热方向候选笔记（`SRC-CONSIDINE-1996`、`SRC-MAFFEI-1995`、`SRC-FAROOQI-2002`、`SRC-ROSENBAUM-2008`、Leibel 1995、Heilbronn 2006、Rosenbaum & Leibel 2010 等）只支撑方向，不支撑数值默认。

## 5. 时序、失败语义与旧档

- **轮初快照与滞后**：`bloodOxygen`（legacy 读 `oxygenConsumptionMlMin`；结构化只读 `basalOxygenModifier`、`activityOxygenDemandMlMin`、`digestionOxygenDemandMlMin`）、`physicalActivity`、`stomachGhrelin`、`pancreasEndocrine`、`adrenal`、`thyroid`、`autonomic`、`muscleCondition` 均取轮初提交值；本轮新写入（如本轮 `exercise` / `sleep` / 进球 / 激素更新）最早下一轮才进入本模块。结构化 resting 使用本模块上一轮提交的 `slowLeanMassKg` / `slowFatMassKg`：第 N 轮慢组织变化最早第 N+1 轮影响 resting；适应性产热使用轮初已提交 `slowMassChangeKg`，同轮慢组织分配的新变化最早第 N+1 轮进入。本模块输出不反馈给任何上游部位，也不写 `bloodOxygen`、体温热账或慢组织以外字段；`thermoregulation` 仍读旧 `bloodOxygen.oxygenConsumptionMlMin`，一期未与结构化 resting 同步。
- **失败原子性**：模块加载期参数非法直接拒绝装配；心跳期任一已加载上游字段非法（缺失、非有限、负数、超范围；结构化模式含 `bloodOxygen.basalOxygenModifier ≤ 0` 及慢组织 `null`/负/非有限）抛错，本轮不 `write`，由 Gateway 整轮原子失败/重试处理。合法 0 是有效值（如活动/消化分量 0、慢组织质量 0、`basalOxygenModifier` 必须 `> 0`）；适应性产热启用但 `slowMassChangeKg` 缺失/非有限时按 `null` 处理（`totalExpenditureEnergyKcal = expenditureEnergyKcal`），不抛错。
- **旧档与重启**：`energyBalance` 不在 `resetOnStart`；旧档没有 `energyBalance` 时由 Gateway `withDefaults` 用当前 `profile` 对应的 `initialState` 补齐，不反推历史；旧档已有 `energyBalance` 但缺新字段时只补 `restingEnergyKcal = activityEnergyKcal = digestionEnergyKcal = null`、`leptinRelative = null`、`adaptiveThermogenesisKcal = null` 与 `totalExpenditureEnergyKcal = 0`（下一轮按当前参数重算）；旧档 `bloodOxygen` 缺四分量字段时补 `basalMlMin / 0 / 0 / 1`。已提交的 `cumulative*`、`slow*` 与慢脂肪氧化累计跨重启/暂停保留。修改 `profile.weightKg` / `bodyFatPercent` 需新建档或显式迁移，不会静默覆盖已存慢组织；如果已有 `slow*` 为 `null`，即使后来配置了体脂，也不在心跳中反推初值，结构化模式会按此拒绝该轮。旧 v3 冻结参数文件缺少 M89 resting 三键、M92 leptin 三键或 M76 适应性产热四键时按 `null` 回退（legacy / 关闭），不抛错。
- **暂停与旧清单**：暂停态不加载脚本、不修改状态；未挂载本模块的旧清单/旧身体轨迹逐点不变。`interoception` 对 `energyBalance` 的读取是可选部位+可选字段（缺失按无调制），删除本模块不会阻断 `interoception`。

## 6. 复验

模块单测与真实 Gateway 离线集成测试见 [`test/organs.energy-balance.test.mjs`](../../../test/organs.energy-balance.test.mjs) 与 [`test/organs.energy-balance-gateway.test.mjs`](../../../test/organs.energy-balance-gateway.test.mjs)，场景回放测试覆盖 [`scenarios/energy-balance-*.json`](../../../scenarios)（默认 legacy、结构化 FFM/FM 配对、T4/深睡 modifier、慢组织一轮滞后、消化去重）与 [`scenarios/leptin-*.json`](../../../scenarios)（M92 一期低/高瘦素代理方向、M76 三期适应性产热与 `energyTone` 方向及默认未配置对照，test-only 参数）；`interoception` 的冷热寻求方向另见 [`scenarios/thermal-seeking-cold-hot.json`](../../../scenarios/thermal-seeking-cold-hot.json)。它们覆盖：默认未配置回归与旧档缺新键兼容、摄入来源与 `durationMin` 一次计入、慢组织分配/限速/守恒、脂肪氧化分解/驱动/RQ/换算、结构化 resting 组件拆分/乘以 modifier/去重替换/慢组织滞后、M92 `leptinRelative` 公式/钳位/成组校验/旧 v3 缺键回退/缺慢脂肪或非法输入为 `null`/同轮慢组织更新与账本守恒/原子失败/JSON-safe、M76/M96 适应性产热双向方向/边界与钳位/总支出与净能量/未分配守恒/不拆脂肪氧化/不由瘦素驱动/成组校验与旧档回退/原子失败/旧档补字段与重启、失败回滚/重试不双计。所有结果为模型回放/公式核对，不是人体或临床验证。

## 7. 未建模与未验证

- 结构化静息只支持 FFM 质量 + 脂肪质量 + 截距三参数门控；无器官特异 K_i（肝/脑/心/肾/骨骼肌质量与器官血流未建）、无年龄/性别/种族/活动因子、无脂联素/FFA 反馈；M92 一期仅提供 `energyBalance.leptinRelative` 慢脂肪存量代理与 `interoception.hunger` / `fullness` 默认关闭的可选调制，未建模实测 leptin `ng/mL`、瘦素受体/抵抗、GH/IGF-1/FFA/脂联素；M76/M96 适应性产热仅支持轮初 `slowMassChangeKg` 的线性分数总支出调整（不拆底物、不联动瘦素/甲状腺/寒战/肌效率/SNS/PNS/T3），延迟饱腹/餐终止驱动/餐食奖赏增益/`energyTone`/冷热寻求在 `interoception` 与 `reward` 以默认关闭或中性 `design` 参数实现（详见 [brain README](../../human-organs/brain/README.md)），未建模这些后续阶段的激素池、临床标定或自动行为。无 `profile` 骨骼肌量或区域质量字段。
- TEF 仅保留既有 `digestionGain` 代理（经 `digestionEnergyKcal` 计一次），无宏量素分辨动力学/时序/默认；EPOC 未建；寒战/BAT/发热产热未入能量账；`thermoregulation.metabolicHeatKcal` 与 legacy 支出同源同值，不能叠加，结构化一期也未同步热账、通气、SpO2 或心率（后续另立 spec）。M92 瘦素代理不改变总支出、净能量、慢组织或脂肪氧化；M76/M96 适应性产热只在开启时通过 `totalExpenditureEnergyKcal` 改变净能量、累计与未分配能量，不拆底物、不由瘦素驱动，也不改变慢组织分配公式本身。
- 结构化 resting 的 `slowFatMassKg` 是 `profile.bodyFatPercent` 定义的化学/质量口径 FM，不是湿脂肪组织；FFM/lean 口径未拆结合水、糖原、骨或器官；人体证据仅有摘要级背景，三参数仓库默认保持 `unset/null`，不能称 `validated`。M92 瘦素代理三参数同样保持 `unset/null`，不以静态体组成或 `bodyComposition.bodyFatPercent` 反推，不是人体定量模型。
- 不写回 `profile` / `bodyComposition` / `bodyFluid` / 肝/肌糖原 / 血液；`human-lipid` 预设的 150 g `adipose` / 脂质链不连接本隔室；无新动作、`transfer`、通知或新的 `body_state` 数值文案；`body_state` 的 `body` 焦点只按 `slowMassChangeKg` 给零数字文案，本模块不新增 `hunger`/`metabolism`/`temperature` 定性句（`interoception` 的 M76/M96 `energyToneMm` 与冷热寻求另按默认中性设计产生零数字动机文案，不自动行为或通知）。
