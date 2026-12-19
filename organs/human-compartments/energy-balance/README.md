# 能量平衡与慢组织骨架（`energyBalance`）

[脚本 `energy-balance.ts`](energy-balance.ts) 是根、女性、男性与可选 `human-lipid` 清单共用的能量平衡隔室，部位 id 为 `energyBalance`。同一部位内维护两层结构：M51 的**总能量流量/累计账与慢脂肪/瘦组织骨架**，以及 M57 的**参数门控脂肪氧化分解子账**。本脚本只写自己的 17 个字段，不调用 `transfer`，不改 `bodyComposition`、`profile`、体液、肝/肌糖原、`bloodOxygen`、体温、激素或 `human-lipid` 脂肪链。

**当前状态：** 脚本、参数文件与四份清单挂载已实现；除 `energyBalance.kcalPerMlOxygen = 0.005`（`design`，与 `thermoregulation.metabolicFactor` 同量）外，全部转换、分配、速率与脂肪氧化驱动/RQ 参数默认 `null` / `unset`、`source: null`。默认启动只记录能量账，不产生任何组织质量或脂肪氧化数值。未做真实 DSH 会话、独立人体或临床验证，不能称 `validated`。`body_state` / `feelings` 与 `brainNotify` 未接入本部位，也不新增动作或通知。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

### energy-balance.parameters.json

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

<!-- organ-parameters:end -->

## 1. 职责与边界

- **动作级摄入**：只读取本轮 `io.actions` 中经 `lib/intake.js` `parseIntake` 判为合法的 `eat` / `drink` 动作；每个动作只在生效轮计一次，`durationMin > 0` 的整餐在同一轮一次计入（与 `stomachGhrelin` 现有口径一致，不是胃排空曲线）。非法动作完全忽略，不记 0 或 unknown。
- **支出代理**：只读取轮初 `bloodOxygen.oxygenConsumptionMlMin`，使用 `kcalPerMlOxygen` 换算；由此自动继承既有甲状腺 T4、睡眠分期、活动强度与消化营养暴露链路，但存在一轮快照滞后。它不是间接测热实测，也不含 CO2/RQ、尿氮、EPOC、寒战、发热或适应性产热。
- **短期波动分离**：本部位不读取 `bodyComposition`、`bodyFluid`、肝/肌 `glycogenG` 或 `stomach` 内容；饮水与糖原波动不会进入慢组织或能量账。`human-lipid` 预设的 150 g 短程 `adipose` 库、`lipidCirculation` 与 `lipidBile` 链也不接入本隔室。
- **慢组织骨架**：`slowFatMassKg` / `slowLeanMassKg` 的初值只来自 `profile.weightKg` 与 `profile.bodyFatPercent`（与 `bodyComposition` 同一二分规则）；`bodyFatPercent` 未知（省略或 `null`）时慢组织字段保持 `null`，不从体重、身高、BMI、清单或性别反推。慢组织换算只在 8 项转换/分配/速率参数全部非 `null` **且**初始慢组织数值已知时执行。
- **脂肪氧化子账**：是 `expenditureEnergyKcal` 的内部拆分，不是额外支出项；启用与否都不改 `netEnergyKcal`、`cumulativeEnergyBalanceKcal`、`slow*` 或 `unallocatedEnergyKcal`。`fatOxidationShareBase` 为 `null` 时整个子账关闭，所有脂肪氧化输出为 `null`（`substrateUnassignedKcal = expenditureEnergyKcal`，`cumulativeFatOxidationKcal` 保持原值）。

## 2. 字段

全部字段均为 `mode: "absolute"`，无 `transferIn` / `transferOut`。输出值均为有限数字或允许的显式 `null`，满足 JSON-safe。

| 字段 | 单位 | 初值 | 含义 |
| --- | --- | --- | --- |
| `intakeEnergyKcal` | kcal | 0 | 本轮合法摄入中 `recordedNutrition.fields.energyKcal` 为 `known` 或 `estimated` 的能量之和；不含 `unknown` |
| `estimatedIntakeEnergyKcal` | kcal | 0 | `intakeEnergyKcal` 中 `status === "estimated"` 的子集（不是额外能量，不重复计入） |
| `unaccountedIntakeCount` | 1 | 0 | 本轮合法摄入中能量字段为 `unknown` 的动作条数；不把未知当 0 |
| `expenditureEnergyKcal` | kcal | 0 | 本轮估计总支出 = 轮初 `bloodOxygen.oxygenConsumptionMlMin × kcalPerMlOxygen × dtMin` |
| `netEnergyKcal` | kcal | 0 | `intakeEnergyKcal − expenditureEnergyKcal`（流量；正盈余/负缺口） |
| `cumulativeEnergyBalanceKcal` | kcal | 0 | 自建档/首次写入以来累计净能量（慢账，跨重启保留） |
| `unallocatedEnergyKcal` | kcal | 0 | 本轮净能量中未分配到慢组织的部分；慢组织换算关闭时等于 `netEnergyKcal` |
| `slowFatMassKg` | kg | 体脂已知：`weightKg × bodyFatPercent / 100`；否则 `null` | 慢脂肪质量；仅参数就绪且初值已知时按净能量更新 |
| `slowLeanMassKg` | kg | 体脂已知：`weightKg − slowFatMassKg`；否则 `null` | 慢去脂组织质量；口径同 `bodyComposition.fatFreeMassKg`（含骨/水等定义边界，不是骨骼肌量） |
| `slowBodyMassKg` | kg | 体脂已知：`weightKg`；否则 `null` | `slowFatMassKg + slowLeanMassKg` |
| `slowMassChangeKg` | kg | 体脂已知：0；否则 `null` | 相对建档初值的慢组织累计变化，随每轮组织增量累加 |
| `fatOxidationKcal` | kcal | `null` | 本轮总支出中来自脂肪氧化的能量；未启用/未知为 `null`，不写 0 冒充 |
| `fatOxidationShare` | 1 | `null` | 本轮脂肪氧化占总支出的份额（0–1）；仅启用且 `expenditure > 0` 时有限，`expenditure = 0` 时为 `null`（避免 0/0） |
| `substrateUnassignedKcal` | kcal | 0（首轮覆写） | 总支出中未分配给脂肪氧化的部分；启用时 `expenditure − fatOxidationKcal`，未启用时等于 `expenditure` |
| `fatOxidizedG` | g | `null` | 脂肪氧化质量当量 = `fatOxidationKcal / (kcalPerKgFatMass / 1000)`；仅 `kcalPerKgFatMass` 非 `null` 时计算，否则 `null`；不是慢脂肪库存转移 |
| `rqProxy` | 1 | `null` | 可选两底物（脂肪/碳水、非蛋白）呼吸商代理；仅启用、`expenditure > 0` 且四项 RQ 参数成组配置时计算；不是实测 VCO2/VO2 或血气读数 |
| `cumulativeFatOxidationKcal` | kcal | `null` | 启用期间累计脂肪氧化能量；首次启用从当前 `fatOxidationKcal` 起累计，重启保留；禁用后保留已累计值不追溯清零，从未启用为 `null` |

`unallocatedEnergyKcal` 与 `substrateUnassignedKcal` 含义不同：前者是**净能量**中未分配给慢组织的部分（与慢组织结构 `allocatedKcal` 共同守恒 `netEnergyKcal`）；后者是**总支出**中未拆分为脂肪氧化的部分（与 `fatOxidationKcal` 共同构成 `expenditureEnergyKcal`）。

## 3. 方程

设 `dtMin = io.dt / 60`、`dtDay = dtMin / 1440`。

### 3.1 摄入与总能量账（M51）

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
netEnergyKcal = intakeEnergyKcal − expenditureEnergyKcal
cumulativeEnergyBalanceKcal = prev.cumulativeEnergyBalanceKcal + netEnergyKcal
```

缺少 `energyKcal` 的合法 `drink` 在 `parseIntake` 中按 0 合法通过，但 `buildRecordedNutritionFromIntake` 保留其能量字段为 `unknown`（不是 0），因此计入 `unaccountedIntakeCount` 而非 `intakeEnergyKcal`。显式 `energyKcal: 0` 或携带 `recordedNutrition` 的 `known` 0 则计入 `known`（值 0）。`durationMin > 0` 的整餐在首个生效轮一次计入；同一批次失败重试时上一轮未提交，重试成功后只累计一次。

### 3.2 慢组织换算（M51，参数门控）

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

### 3.3 脂肪氧化分解子账（M57，参数门控）

`fatOxidationShareBase` 为唯一启用开关。驱动项只读取已配置参数组对应的轮初字段；每组参数必须全 `null` 或全非 `null`：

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

## 4. 参数与激活规则

默认全部新增参数 `value: null` / `status: "unset"` / `source: null`；仅 `energyBalance.kcalPerMlOxygen = 0.005` 为 `design`（与 `thermoregulation.metabolicFactor` 同量，是工程换算常数，不是间接测热测量或 `validated`）。模块 import 时经 `lib/parameters.js` 只读加载，并做硬校验：

- `kcalPerMlOxygen` 必须为正有限数；其余参数非 `null` 时必须有限并满足范围：能量密度与速率参数 `> 0`，份额与 `rqFat` / `rqCarb` 在 `[0, 1]`，禁食半时与参照 `> 0`，各级增益 `≥ 0`，Weir 系数 `> 0`。不满足在模块加载期抛错，不进入心跳。
- M51 慢组织换算：8 项参数任一为 `null` 时不启用慢组织换算；非 `null` 值仍须通过上述校验。参数齐备但 `profile.bodyFatPercent` 未知或已有慢组织字段为 `null` 时同样不执行换算。
- M57 脂肪氧化：`fatOxidationShareBase` 为 `null` 时其余驱动/RQ 参数必须全为 `null`，否则加载期抛错。`base` 非 `null` 时，Activity（峰值/之下增益/之上损失）、Fasting（增益/半时）、Insulin（参照/抑制增益）、Cortisol（参照/增益）、RQ（两项 Weir + 两项 RQ 端点）各自必须全空或全非空；交感、T4、训练负荷增益为单项可选参数。部分配置在加载期抛错，不静默忽略。

所有未登记来源的数值都不写入仓库默认；测试仅在显式 test-only 参数覆盖（`setWorkerParameterConfig` / 真实 Gateway 存档顶层 `parameters`）中临时设置，不能把测试值当成人体默认或 `validated`。`kcalPerKgFatMass`、`fatShareOf*`、`max*KgPerDay` 与脂肪氧化驱动系数的证据缺口和口径冲突（FM vs 湿脂肪组织、FFM 能量密度、Forbes 状态依赖分配、Weir/RQ 固定系数等）见上游调研记录，未登记来源前保持 `unset`。

## 5. 时序、失败语义与旧档

- **轮初快照与滞后**：`bloodOxygen`、`physicalActivity`、`stomachGhrelin`、`pancreasEndocrine`、`adrenal`、`thyroid`、`autonomic`、`muscleCondition` 均取轮初提交值；本轮新写入（如本轮 `exercise` / `sleep` / 进球 / 激素更新）最早下一轮才进入本模块。本模块输出不反馈给任何上游部位，也不写 `bloodOxygen`、体温热账或慢组织以外字段。
- **失败原子性**：模块加载期参数非法直接拒绝装配；心跳期任一已加载上游字段非法（缺失、非有限、负数、超范围）抛错，本轮不 `write`，由 Gateway 整轮原子失败/重试处理。合法 0 是有效值。
- **旧档与重启**：`energyBalance` 不在 `resetOnStart`；旧档没有 `energyBalance` 时由 Gateway `withDefaults` 用当前 `profile` 对应的 `initialState` 补齐，不反推历史；已提交的 `cumulative*`、`slow*` 与慢脂肪氧化累计跨重启/暂停保留。修改 `profile.weightKg` / `bodyFatPercent` 需新建档或显式迁移，不会静默覆盖已存慢组织；如果已有 `slow*` 为 `null`，即使后来配置了体脂，也不在心跳中反推初值。
- **暂停与旧清单**：暂停态不加载脚本、不修改状态；未挂载本模块的旧清单/旧身体轨迹逐点不变。

## 6. 复验

模块单测与真实 Gateway 离线集成测试见 [`test/organs.energy-balance.test.mjs`](../../../test/organs.energy-balance.test.mjs) 与 [`test/organs.energy-balance-gateway.test.mjs`](../../../test/organs.energy-balance-gateway.test.mjs)。它们覆盖：默认未配置回归、摄入来源与 `durationMin` 一次计入、慢组织分配/限速/守恒、脂肪氧化分解/驱动/RQ/换算、旧档补部位与重启、失败重试不双计与 JSON-safe。所有结果为模型回放/公式核对，不是人体或临床验证。
