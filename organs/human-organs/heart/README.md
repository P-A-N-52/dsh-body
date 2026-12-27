# 心脏（heart）：心率、搏出量与心输出代理

**功能标签：** 循环（心泵薄切片）。

`heart/` 目前只有一个部位 `heart`，脚本为 [`heart.ts`](heart.ts)，没有动作、通知或 `transfer`，也不写其他部位。它把轮初活动强度、`autonomic.sympatheticMm` 交感张力、`sleep` 睡眠副交感下调与 `blood.bloodVolumeMl` 前负荷因子 `preloadFactor` 合成驱动，并在 `heart.parasympatheticRateGain` 显式非 `null` 时（且轮初清醒、本轮非有效睡眠）可选读取 `autonomic.parasympatheticMm` 做单侧心率制动，写出心率、搏出量（钳位 `[30, 140]` mL）与心输出（已不再借用 `adrenal.cortisolRelative` 充当交感代理）；另按轮初 `bodyFluid.plasmaVolumeMl` 积分相对心房利钠肽水平 `anpRelative`（`design` 代理，不是实测 pg/mL）。两个新门控默认均为 `null/unset` 关闭，旧轨迹逐位不变。消费者是 `blood`（下一轮读取 `heart.cardiacOutputMlMin`，计算氧输送、循环能力上限与血压代理）与 `kidney`（读取 `heart.anpRelative`，抑制肾素并增加尿钠请求）。

实现状态：脚本、参数 [`heart.parameters.json`](heart.parameters.json) 与模块测试 [`test/organs.heart.test.mjs`](../../../test/organs.heart.test.mjs) 已落地；`heart.parameters.json` 现为 20 项（M93 新增 `parasympatheticRateGain` 默认 `unset/null` 门控、`parasympatheticReferenceMm = 20 mm` 与 `minAwakeHeartRatePerMin = 45 /min` 两项 `design`、`source: null`）；当前根清单为 49 部位、44 份唯一参数文件，女性清单 52 部位、47 份，男性清单 51 部位、46 份。硬闭包为根与男性 15 部位、女性 17 部位，本切片不新增 `transfer`。真实 Gateway 集成测试见 [`test/organs.circulation-gateway.test.mjs`](../../../test/organs.circulation-gateway.test.mjs)、M93 场景测试见 [`test/organs.baroreflex-gateway.test.mjs`](../../../test/organs.baroreflex-gateway.test.mjs)。新增 5 项 ANP 参数、血压/心泵参数与 M93 副交感制动参数中除 `parasympatheticRateGain` 为 `unset` 外均标 `design`（睡眠分期底盘借 `SRC-SOMERS-1993` 方向），未做实测心率/搏出量/心输出/ANP、副交感制动或临床验证。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "heart.restingHeartRatePerMin": 72 } }
```

<details>
<summary>heart.parameters.json</summary>

参数文件：[`heart.parameters.json`](heart.parameters.json)。入口及清单：[`heart.ts`](heart.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`heart.ts`](heart.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `heart.restingHeartRatePerMin` | `70` | `1/min` | `design` | 无 | — |
| `heart.maxHeartRatePerMin` | `180` | `1/min` | `design` | 无 | — |
| `heart.restingStrokeVolumeMl` | `70` | `mL` | `design` | `weightKg / 75` | — |
| `heart.activityGain` | `1.5` | `1` | `design` | 无 | — |
| `heart.catecholamineGain` | `0.5` | `1` | `design` | 无 | 保留：读取并要求非空，但丢弃该值，不参与心率计算。 |
| `heart.sympatheticDriveGain` | `0.012` | `1/mm` | `design` | 无 | — |
| `heart.startleFloorSympatheticMm` | `85` | `mm` | `design` | 无 | — |
| `heart.lightSleepDriveBase` | `0.86` | `1` | `design` | 无 | — |
| `heart.deepSleepDriveBase` | `0.78` | `1` | `design` | 无 | — |
| `heart.remSleepDriveBase` | `0.94` | `1` | `design` | 无 | — |
| `heart.minSleepHeartRatePerMin` | `42` | `1/min` | `design` | 无 | — |
| `heart.strokeVolumeGain` | `0.2` | `1` | `design` | 无 | — |
| `heart.anpPlasmaVolumeGain` | `0.5` | `1` | `design` | 无 | — |
| `heart.anpTimeConstantMin` | `1440` | `min` | `design` | 无 | — |
| `heart.anpMin` | `0.2` | `1` | `design` | 无 | — |
| `heart.anpMax` | `3` | `1` | `design` | 无 | — |
| `heart.anpReferencePlasmaVolumeMl` | `2500` | `mL` | `design` | `weightKg / 75` | — |
| `heart.parasympatheticRateGain` | `null` | `1/mm` | `unset` | 无 | 未设值，不是 0。 |
| `heart.parasympatheticReferenceMm` | `20` | `mm` | `design` | 无 | — |
| `heart.minAwakeHeartRatePerMin` | `45` | `1/min` | `design` | 无 | — |

</details>

<details>
<summary>blood.parameters.json（共享）</summary>

参数文件：[`blood.parameters.json`](../../human-compartments/blood/blood.parameters.json)。入口及清单：[`heart.ts`](heart.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`heart.ts`](heart.ts)。

直接读取覆盖的脚本不加载此参数文件；未覆盖时用其代码内的基线或缺省路径。下表基础默认仍来自原参数 JSON。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `blood.referenceBloodVolumeMl` | `5000` | `mL` | `design` | `weightKg / 75` | 含直接覆盖读取。 |

</details>

<!-- organ-parameters:end -->

## 1. 脚本与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| [`heart.ts`](heart.ts) | `heart` | `heartRatePerMin`、`strokeVolumeMl`、`cardiacOutputMlMin`、`maxCardiacOutputMlMin`、`anpRelative` | 轮初 `physicalActivity`、`autonomic.sympatheticMm`、`sleep` 分期、`blood.bloodVolumeMl`、`interoception`/`bladder` 危机标记、轮初 `bodyFluid.plasmaVolumeMl`（ANP 输入，可选）、条件读取 `autonomic.parasympatheticMm`（仅 `heart.parasympatheticRateGain` 非 `null` 且轮初清醒、本轮非有效睡眠时）与 `io.actions`；`io.dt`（ANP 滞后）；同目录参数 | [`heart.parameters.json`](heart.parameters.json) |

- `actionTypes = []`；仅观察同轮睡眠切换与危机惊醒动作以便即时响应，不写其他部位或调用 `transfer`/`notify`。
- 睡眠期仅在轮初处于睡眠（`sleep.sleeping === true`）且发生危机或显式 `wake_up { startle: true }` 时当轮立即触发惊醒下限（`85 mm` 交感等价驱动），避免清醒时误触发。
- `bodyFluid` 是可选部位：未加载或 `plasmaVolumeMl` 缺失时 ANP 目标比值按 1（参考血浆容量）；已加载且字段存在但非数值、非有限或为负时抛错，本轮不写状态。`io.dt` 缺失时按 0（ANP 不推进滞后）。
- `autonomic.parasympatheticMm` 只在 `heart.parasympatheticRateGain` 非 `null` 且 !sleeping 且 !effectiveSleep 时读取：`autonomic` 或字段缺失按参考 `parasympatheticReferenceMm`（默认 20 mm，不制动）；已加载且字段存在但非数值、非有限或为负时抛错不写。门控为 `null`（默认）时完全不读取该字段，非法值也不影响心率。

## 2. 字段与单位

五个字段都是 `absolute`，默认 75 kg 体格下初值为静息 `70 / 70 / 4900 / 16380 / 1`（每搏量与最大心输出上限按体重缩放；`anpRelative` 初值 1）。

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `heartRatePerMin` | `1/min` | 心率代理；不是实测心率、心电或心率变异性 |
| `strokeVolumeMl` | `mL` | 每搏量代理；不是超声、热稀释或运动血流动力学测量 |
| `cardiacOutputMlMin` | `mL/min` | 心输出代理 = 心率 × 每搏量；不是实测心输出、心指数或 Fick 法结果 |
| `maxCardiacOutputMlMin` | `mL/min` | 最大驱动下的心输出能力上限（供 `blood` 直接读取，不再跨器官加载 `heart.parameters.json`）；默认 75 kg 下为 `16380 mL/min`，按体重缩放 |
| `anpRelative` | `1` | 心房利钠肽相对水平慢变量，初值 1，钳到 `[anpMin, anpMax]`（默认 0.2–3）；随轮初血浆容量目标一阶滞后，不是实测 ANP pg/mL、释放率或临床心衰指标 |

输出只含五个有限数字字段，JSON-safe。合法 0 心率或 0 心输出在本模型中不会由默认参数产生，但字段本身没有额外状态语义。

## 3. 方程与参数

设轮初活动强度 `I`（仅 `R > 0`）、有效交感张力 `S_eff`（睡眠惊醒同轮保底 `startleFloorSympatheticMm = 85`）、睡眠分期底盘 `sleepBase`（清醒 `1`、浅睡 `0.86`、深睡 `0.78`、REM `0.94`）、血容量 `V`：

```text
extraDrive = max(activityGain × I, sympatheticDriveGain × S_eff)
drive = sleepBase + extraDrive
parasympatheticMm = autonomic 或字段缺失 ? parasympatheticReferenceMm
                  : 须为有限非负数（否则抛错不写）   // 仅门控非 null 且 !sleeping 且 !effectiveSleep 时读取
paraFactor = parasympatheticRateGain !== null && !sleeping && !effectiveSleep
  ? clamp(1 − parasympatheticRateGain × max(0, parasympatheticMm − parasympatheticReferenceMm), 0.2, 1)
  : 1
minHr = effectiveSleep ? min(restingHeartRatePerMin, minSleepHeartRatePerMin)
      : parasympatheticRateGain !== null ? minAwakeHeartRatePerMin : restingHeartRatePerMin
heartRatePerMin = clamp(restingHeartRatePerMin × drive × paraFactor, minHr, maxHeartRatePerMin)
preloadFactor = blood 存在 ? clamp(V / referenceBloodVolumeMl, 0.5, 1.15) : 1
strokeVolumeMl = clamp(restingStrokeVolumeMl × (1 + strokeVolumeGain × (drive − 1)) × preloadFactor,
                       30, 140)（随体重缩放）
cardiacOutputMlMin = heartRatePerMin × strokeVolumeMl

设轮初血浆容量 PV（bodyFluid 未加载或 plasmaVolumeMl 缺失时 PV = anpReferencePlasmaVolumeMl）与 prevAnp：
anpTarget = clamp(1 + anpPlasmaVolumeGain × (PV / anpReferencePlasmaVolumeMl − 1), anpMin, anpMax)
anpRelative = prevAnp + (1 − exp(−dtMin / anpTimeConstantMin)) × (anpTarget − prevAnp)
```

- 副交感心率制动（M93，`heart.parasympatheticRateGain` 默认 `null`/`unset` 门控）是**单侧**的：仅当 `parasympatheticMm` 高于 `parasympatheticReferenceMm`（默认 `20 mm`）时按 `paraFactor` 降低清醒心率，因子钳在 `[0.2, 1]`；门控 `null` 时 `paraFactor = 1` 且不读取 `autonomic.parasympatheticMm`，旧轨迹逐位不变。门控非 `null` 时清醒心率下限改用 `minAwakeHeartRatePerMin`（默认 `45 /min`，`design` 安全钳；即使没有制动也生效），睡眠仍用 `min(restingHeartRatePerMin, minSleepHeartRatePerMin)`（42 /min）。`sleep.sleeping === true`、本轮入睡或本轮醒来的轮次跳过 `paraFactor`（睡眠底盘已在 `sleepBase` 中下调），避免与 `sleepBase` 双计；醒来时的副交感交接由 `autonomic` 的 wake handoff 在当轮把 `parasympatheticMm` 直接置为清醒目标，下一轮起本部位才可按参考制动。`strokeVolumeMl`、`cardiacOutputMlMin` 与 ANP 公式不变。
- 同目录参数（`owner: heart`）已完整外置到 [`heart.parameters.json`](heart.parameters.json)：含基础心率/搏出量/上限、`activityGain`、`sympatheticDriveGain = 0.012`、`startleFloorSympatheticMm = 85`、三项分期底盘（`lightSleepDriveBase = 0.86`、`deepSleepDriveBase = 0.78`、`remSleepDriveBase = 0.94`，方向引自 `SRC-SOMERS-1993`）、`minSleepHeartRatePerMin = 42`、`strokeVolumeGain = 0.2`、`anpPlasmaVolumeGain = 0.5`、`anpTimeConstantMin = 1440 min`、`anpMin = 0.2`、`anpMax = 3`、`anpReferencePlasmaVolumeMl = 2500 mL`（按体重缩放），历史兼容保留项 `catecholamineGain`，以及 M93 新增的 `parasympatheticRateGain`（默认 `null`/`unset`，非 `null` 须非负有限）、`parasympatheticReferenceMm = 20 mm` 与 `minAwakeHeartRatePerMin = 45 /min`（后两项 `design`、`source: null`；旧 v3 冻结文件缺键按 `null` 门控与 20 / 45 回退）。
- ANP 相对水平：`anpRelative` 初值 1，`anpPlasmaVolumeGain`、`anpTimeConstantMin`、钳位与参考容量全部 `design`、`source: null`；`anpTimeConstantMin = 1440 min` 使急性等渗负荷下近不变、多日容量扩张渐升。`bodyFluid` 未加载或 `plasmaVolumeMl` 缺失时按参考容量（比值 1）；已加载且字段存在但非数值、非有限或为负时抛错，本轮不写；旧状态缺 `anpRelative` 时按 1 起步；`io.dt` 缺失按 0（不推进滞后）。

## 4. 消费者与链路

```text
physicalActivity.remainingExerciseMin / intensity ─┐
autonomic.sympatheticMm / sleep ───────────────────┼─► heart
blood.bloodVolumeMl（前负荷因子） ─────────────────┤    │
bodyFluid.plasmaVolumeMl（ANP 目标） ──────────────┘    │
autonomic.parasympatheticMm（仅心脏门控非 null 的清醒非有效睡眠轮）┘
                                                       ▼
heart.cardiacOutputMlMin ────────────────────────────► blood.cardiacOutputMlMin
                                                         │
                                                         ├─► blood.oxygenDeliveryMlMin（读数）
                                                         ├─► blood.maxOxygenDeliveryMlPerMin（能力上限）
                                                         ├─► blood.systolicMmHg / diastolicMmHg
                                                         └─► bloodOxygen / kidney（gfr 因子）/ hypothalamusAdh（旧回退）
heart.anpRelative ───────────────────────────────────► kidney.renin 目标 −anpGain 项与 urineSodium 的 ANP 促排钠因子
```

- `blood` 读轮初心输出，写血压代理、氧输送读数与循环能力上限；`bloodOxygen` 再把能力上限当作组织供氧的第三道上限之一。
- `kidney` 下一轮读取 `heart.anpRelative`：高 ANP 抑制肾素目标（`−anpGain × (anp − 1)`）并乘入尿钠的促排钠因子（`+anpNatriuresisGain × (anp − 1)`）；`anpRelative` 不影响心率、心输出或血压直接通路。
- 本部位自身不直接写 `bloodOxygen`、`kidney` 或 `hypothalamusAdh`，也不直接发送通知；但 `interoception.palpitationMm` 现已软读 `heartRatePerMin`（非中高强运动且心率 > 115 /min 时计入，协同收缩压），接入纯定性 `body_state` 与 `brainNotify`（高强运动下只按低血压计入）。
- 心泵公式自身没有内部负反馈：氧输送不足不会自动降低活动或心率；活动停止后心泵驱动直接回到静息映射，SV/CO 不建恢复动力学（心率恢复可受 `autonomic` 副交感回升与可选制动影响）。M93 两个门控显式开启时，血压下降可经 `autonomic` 压力反射的 `sympDelta`/`paraDelta` 与 `heart` 副交感制动，通过 `cardiacOutputMlMin` → `blood` 血压代理形成多轮滞后的短闭环；`heart` 自身不读 `systolicMmHg`/`diastolicMmHg`，也不写血管阻力、静脉回流或直接扩张血管。门控默认关闭时无此反馈，轨迹逐位保持旧映射。ANP 虽是慢相对水平，也不回写血浆容量或体液。

## 5. 旧档、重启与异常

- **旧档缺 `heart`：** 启动时补 `{ heartRatePerMin: 70, strokeVolumeMl: 70, cardiacOutputMlMin: 4900, anpRelative: 1 }`（`maxCardiacOutputMlMin` 由 `initialState` 补齐），不反推历史活动、心率或容量史；已有活动、自主神经与 `blood` 状态不重置。旧档缺 `anpRelative` 时按 1 起步。M93 不新增心脏字段；旧 v3 冻结参数文件缺 `parasympatheticRateGain` 时按 `null` 关闭，缺 `parasympatheticReferenceMm` / `minAwakeHeartRatePerMin` 时按 20 / 45 设计默认回退，不改变旧轨迹。
- **重启：** 下一次 heartbeat 按当时的轮初活动、自主神经、睡眠、血容量与血浆容量重算；心泵没有累计量、相位或恢复时间需要接续，`anpRelative` 保留存档值继续慢滞后。`blood` 的保存值保留，重启第一轮可能先读到旧心输出快照，属于正常的轮初读取。
- **缺 `physicalActivity` / `autonomic` / `blood` / `bodyFluid`：** 分别按无活动 / 交感 0、副交感参考（门控开启时无制动）/ `preloadFactor = 1` / ANP 以参考血浆容量（比值 1）回退；完整根清单同时加载前三个，`bodyFluid` 也由主清单加载。
- **已加载但异常：** `physicalActivity.remainingExerciseMin` 缺失、非有限或为负，`intensity` 缺失、非有限、为负或大于 1，`blood.bloodVolumeMl` 缺失、非有限或为负，或 `bodyFluid.plasmaVolumeMl` 缺失、非有限或为负时抛错，本轮不写；不用默认值掩盖损坏状态。门控非 `null` 且清醒非有效睡眠时若 `autonomic.parasympatheticMm` 存在但非数值、非有限或为负同样抛错不写；门控 `null` 或睡眠/入睡/醒来轮不读取该字段。

## 6. 未建模与未验证

**未建模：**

- 心电、起搏点、传导系统、瓣膜、心律与心律失常。
- 后负荷、Frank–Starling 精细机制、收缩力、心室重构；本切片仅通过 `blood.bloodVolumeMl` 提供简单的 `preloadFactor` 代理。
- 压力感受器解剖与传入、血管运动中枢、递质/受体、心电、瓣膜、心律、后负荷、Frank–Starling 精细机制、收缩力、心室重构与血管阻力/静脉回流；本切片仅通过 `blood.bloodVolumeMl` 提供简单的 `preloadFactor` 代理，M93 只新增可选的 `autonomic.parasympatheticMm` 清醒单侧心率制动（默认门控 `null` 关闭）；压力反射短闭环仅经 `autonomic`（血压/容量/体位误差）与 `heart`（心率反应）及既有 `blood` 血压代理间接存在，`heart` 不直接读血压、不另建神经调控、不直接扩血管。
- 临床血压分级、压力反射敏感性（BRS）标定与真实 RAAS/ANP 激素浓度；心房利钠肽只在 `anpRelative` 相对水平慢代理中存在，不建 pg/mL、清除曲线、血管扩张/收缩动力学或心衰，`kidney` 也只读该相对水平。
- 运动性高血压、心衰、冠心病、瓣膜病等病理状态与药物。
- 体温、环境温度、贫血、血红蛋白与血气对心率的直接影响；这些量由其他薄切片或参数代理。
- 实测心率、每搏量、心输出、MET、%VO₂max、心率储备、年龄/性别/训练状态、自主神经张力（心率变异性/递质浓度）与个体差异；生理性压力反射潜伏期（秒级）也不能在 60 s tick 中表达。

**未验证：** 二十项参数与 `preloadFactor` / `[30, 140]` mL 钳位全部是 `design` 或 `unset`（M93 新增 `parasympatheticRateGain` 默认 `null/unset`，`parasympatheticReferenceMm = 20 mm` 与 `minAwakeHeartRatePerMin = 45 /min` 为 `design`；仅睡眠基础乘数引用 `SRC-SOMERS-1993` 方向，其余 `source: null`），没有登记人体来源；70、180、70、1.5、0.5、1440、0.2–3、20、45 等都不是实测值或拟合值。M93 方向背景笔记（`katona-1982` 静息乘法迷走控制、`perini-1989`/`wang-2011` 运动后交感撤退与残余时间尺度等）只支撑方向，不支撑本增益、参考或界限；`autonomic` 侧压力反射背景笔记见其 README。新增 ANP 方向笔记（`SRC-SAGNELLA-1990`、`SRC-SAGNELLA-1993`、`SRC-ANDERSEN-1998` 等）只支撑容量扩张与 ANP 的慢方向，不支撑本增益或时间常数。模块与真实 Gateway 离线测试只核对公式、钳位、回退、异常、旧档与 JSON-safe，不等于独立人体数据、临床验证或真实 DSH 会话验收。不能把本部位的心率、搏出量、心输出或 ANP 相对水平外推为人体测量、运动处方、激素化验或疾病判断。本切片未做真实 DSH 会话或当前全清单性能实测。

## 7. 证据入口

- 设计：[`2026-11-24-circulation-design.md`](../../../docs/superpowers/specs/2026-11-24-circulation-design.md)
- 实现计划：[`2026-11-24-circulation.md`](../../../docs/superpowers/plans/2026-11-24-circulation.md)
- 模块测试：[`test/organs.heart.test.mjs`](../../../test/organs.heart.test.mjs)
- 压力反射/副交感门控场景测试：[`test/organs.baroreflex-gateway.test.mjs`](../../../test/organs.baroreflex-gateway.test.mjs) 与 `scenarios/baroreflex-*.json`；方向笔记：[`references/notes/katona-1982.md`](references/notes/katona-1982.md)、[`../brain/references/notes/perini-1989.md`](../brain/references/notes/perini-1989.md)（运动后心率快降与去甲肾上腺素慢相）、[`../brain/references/notes/wang-2011.md`](../brain/references/notes/wang-2011.md)（运动后恢复余韵）及 `autonomic` 引用的压力反射笔记
- 下游：[`blood`](../../human-compartments/blood/README.md)、[`bloodOxygen`](../../human-compartments/blood-oxygen/README.md)、[`kidney`](../kidney/README.md)（`anpRelative` 消费者）
- 上游：[`physicalActivity`](../skeletal-muscle/README.md)、[`bodyFluid`](../../human-compartments/body-water/README.md)（`plasmaVolumeMl`）
- ANP 方向笔记（新登记）：[`../kidney/references/notes/sagnella-1990.md`](../kidney/references/notes/sagnella-1990.md)（`SRC-SAGNELLA-1990`）、[`../kidney/references/notes/sagnella-1993.md`](../kidney/references/notes/sagnella-1993.md)（`SRC-SAGNELLA-1993`）、[`../kidney/references/notes/andersen-1998.md`](../kidney/references/notes/andersen-1998.md)（`SRC-ANDERSEN-1998`）、[`../kidney/references/notes/rasmussen-2003.md`](../kidney/references/notes/rasmussen-2003.md)（`SRC-RASMUSSEN-2003`）
