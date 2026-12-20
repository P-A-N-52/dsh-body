# 血氧隔室（bloodOxygen）：供—需平衡代理、CO2/PaCO2 守恒与最小酸碱读数

**功能标签：** 血氧（供氧—需氧平衡代理、CO2 产生/排出守恒账与最小酸碱读数；不是解剖器官）。

`bloodOxygen` 位于 `organs/human-compartments/blood-oxygen/`，由 `oxygen.ts` 维护。它每轮按轮初快照合成需氧 `oxygenConsumptionMlMin`（基础 + 活动 + 消化），其中基础项按轮初 `thyroid.thyroxineRelative` 缩放为 `basalMlMin × max(0.2, 0.6 + 0.4 × T4)`（`T4 = 1` 时正好为 `1.0 × basalMlMin = 250 mL/min`），并保留四个只读分解读数 `basalOxygenDemandMlMin`、`activityOxygenDemandMlMin`、`digestionOxygenDemandMlMin` 与无量纲修正系数 `basalOxygenModifier`（前三项之和恒等于 `oxygenConsumptionMlMin`）。再读取轮初 `lungsVentilation.alveolarO2CapacityMlMin`（通气能力上限）与 `blood.maxOxygenDeliveryMlPerMin`（循环能力上限），取较紧者为供给能力，按缺口写 `oxygenDeficit` 与 `spo2Percent`。**供氧—需氧平衡不是可耗空的氧气账本**：不保存氧气质量，不逐轮扣减，也不累计“氧债”。

M94 在同一部位增加 **CO2 产生/排出守恒账与最小酸碱读数**：`co2ProductionMlMin = respiratoryQuotient × oxygenConsumptionMlMin`；用轮初 `lungsVentilation.alveolarO2MlMin` 作肺泡通气代理（缺失该部位时回退 `demand`），按 `co2EliminationRatioAtReferencePaco2 × proxy × paco2Prev / referencePaco2MmHg` 计算排出；逐轮守恒累计相对参考存量偏移 `co2StoreMl`（mL，可正可负，不钳制），并由此得到 `paco2MmHg`、signed `paco2DeviationMmHg`、线性急性缓冲读数 `hco3MmolL` 与 Henderson–Hasselbalch `ph`。`lungsVentilation` 下一轮读取 `spo2Percent` 与 `paco2DeviationMmHg` 形成低氧/PaCO2 通气闭环。它仍没有动作、通知或 `transfer`，也不写其他部位。

实现状态（2026-12-20）：脚本与参数在 `organs/human-compartments/blood-oxygen/`，已加入根清单。当前根清单为 **49 部位**、女性清单 52 部位、男性清单 51 部位；器官 `*.parameters.json` 共 **58 份**（测试含 `lib/sexual-release.parameters.json` 计 59 份），本切片不新增参数文件或脚本。硬 transfer 闭包仍为根/男性 15 部位、女性 17 部位，本切片不新增 transfer。同期相关部位包括 `lungsVentilation`（见 [`lungs`](../../human-organs/lungs/README.md)）、`heart` / `blood`（见 [`heart`](../../human-organs/heart/README.md) 与 [`blood`](../blood/README.md)）、`interoception.dyspneaMm`（见 [`brain`](../../human-organs/brain/README.md)）与 `thyroid.thyroxineRelative`（见 [`thyroid`](../../human-organs/thyroid/README.md)）。本切片有模块测试、真实 Gateway 进程的离线集成测试与 4 个场景回放（`scenarios/respacid-*.json`）；未做真实 DSH 会话、独立人体氧耗/通气/SpO2/血气数据或临床验证。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "bloodOxygen.basalMlMin": 260 } }
```

### oxygen.parameters.json

参数文件：[`oxygen.parameters.json`](oxygen.parameters.json)。入口及清单：[`oxygen.ts`](oxygen.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`oxygen.ts`](oxygen.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `bloodOxygen.basalMlMin` | `250` | `mL/min` | `design` | `weightKg / 75` | — |
| `bloodOxygen.activityGainMlMin` | `1000` | `mL/min` | `design` | `weightKg / 75` | — |
| `bloodOxygen.digestionGain` | `0.1` | `1` | `design` | 无 | — |
| `bloodOxygen.baselineSpo2Percent` | `97` | `%` | `design` | 无 | — |
| `bloodOxygen.respiratoryQuotient` | `0.8` | `1` | `design` | 无 | — |
| `bloodOxygen.co2EliminationRatioAtReferencePaco2` | `0.8` | `1` | `design` | 无 | — |
| `bloodOxygen.referencePaco2MmHg` | `40` | `mmHg` | `design` | 无 | — |
| `bloodOxygen.co2BufferMlPerMmHg` | `400` | `mL/mmHg` | `design` | 无 | — |
| `bloodOxygen.minimumPaco2MmHg` | `1` | `mmHg` | `design` | 无 | — |
| `bloodOxygen.referenceHco3MmolL` | `24` | `mmol/L` | `design` | 无 | — |
| `bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg` | `0.1` | `mmol/(L·mmHg)` | `design` | 无 | — |
| `bloodOxygen.carbonicPka` | `6.1` | `1` | `design` | 无 | — |
| `bloodOxygen.co2SolubilityMmolPerLMmHg` | `0.03` | `mmol/(L·mmHg)` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 脚本与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `oxygen.ts` | `bloodOxygen` | `oxygenConsumptionMlMin`、`oxygenSupplyMlMin`、`spo2Percent`、`oxygenDeficit`、`basalOxygenDemandMlMin`、`activityOxygenDemandMlMin`、`digestionOxygenDemandMlMin`、`basalOxygenModifier`、`co2StoreMl`、`co2ProductionMlMin`、`co2EliminationMlMin`、`paco2MmHg`、`paco2DeviationMmHg`、`hco3MmolL`、`ph` | 轮初 `physicalActivity.remainingExerciseMin` / `intensity`、`duodenum.nutrientExposure`、`lungsVentilation.alveolarO2CapacityMlMin` / `alveolarO2MlMin`、`blood.maxOxygenDeliveryMlPerMin`、`thyroid.thyroxineRelative`、`sleep`、自己上一轮 `co2StoreMl` | `oxygen.parameters.json` |

- `actionTypes = []`；无动作、无通知、无 `transfer`，只写自己的部位。
- 上游均为可选软读：未加载时分别按“无活动”“无消化氧耗”“该上限不参与 min”“CO2 排出肺泡代理回退 demand”“基础项不随 T4 缩放”处理；已加载但字段缺失、非有限、为负或越界（`spo2Percent ∉ [0, 100]`）时抛错，本轮不 `write`，Gateway 整轮原子提交作废。
- 每轮只读轮初快照；自己的上一轮状态只读取 `co2StoreMl`（缺失按初值 0 兼容旧档/旧直调 stub，非有限抛错）。`physicalActivity`、`duodenum` 本轮新值、`lungsVentilation` 本轮新通气与 `blood` 能力上限都最早下一轮进入本隔室，形成一轮滞后。
- 除 `co2StoreMl` 外，CSV 的其它 14 个字段都是本轮重算的读数/通量，不累计历史；重启后只保留 `co2StoreMl`，其余字段下一轮重算。

## 2. 字段与单位

十五个字段都是 `absolute`。初值（75 kg 默认参数）：旧四项 `250 / 250 / 97 / 0`；M89 四分量 `250 / 0 / 0 / 1`；M94 七字段 `co2StoreMl = 0`、`co2ProductionMlMin = 200`（`0.8 × 250`）、`co2EliminationMlMin = 200`、`paco2MmHg = 40`、`paco2DeviationMmHg = 0`、`hco3MmolL = 24`、`ph = 6.1 + log10(24 / (0.03 × 40)) ≈ 7.4010`。初值使用加载后的有效参数（含个体覆盖），只用于新部位或旧档补键，不反推历史。

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `oxygenConsumptionMlMin` | `mL/min` | 本轮总需氧 = 基础（按 T4 缩放）+ 活动 + 消化；不是实测耗氧量、MET、能量消耗或代谢率 |
| `oxygenSupplyMlMin` | `mL/min` | 本轮采用的供氧能力；取轮初 `lungsVentilation.alveolarO2CapacityMlMin` 与 `blood.maxOxygenDeliveryMlPerMin` 的较紧者并钳到需氧，两个上限都未加载时等于本轮需氧 |
| `spo2Percent` | `%` | 血氧饱和度代理；`baselineSpo2Percent × (1 − oxygenDeficit)`，不是脉搏血氧仪读数、血气分析或氧合曲线 |
| `oxygenDeficit` | `1` | 本轮未满足需求的比例，0–1；不是累计氧债、组织缺氧量、乳酸或临床指标 |
| `basalOxygenDemandMlMin` | `mL/min` | 本轮基础需氧分量 = `basalMlMin × basalOxygenModifier`（已含 T4 与睡眠缩放） |
| `activityOxygenDemandMlMin` | `mL/min` | 本轮活动附加需氧分量 = `activityGainMlMin × intensity`（仅轮初 `remainingExerciseMin > 0` 时，否则 0） |
| `digestionOxygenDemandMlMin` | `mL/min` | 本轮消化（现有餐后产热代理）需氧分量 = `digestionGain × nutrientExposure × basalMlMin` |
| `basalOxygenModifier` | `1` | 基础需氧的无量纲修正系数 = T4 因子 × 睡眠代谢因子；不是氧耗量，不能与三个 `mL/min` 分量相加 |
| `co2StoreMl` | `mL` | 相对参考 CO2 存量的偏移（轮末状态，下一轮轮初快照）；`co2StoreNext = co2StorePrev + (production − elimination) × dtMin`，不钳制，可正可负；不是通量或临床 CO2 含量 |
| `co2ProductionMlMin` | `mL/min` | 本轮 CO2 产生通量 = `respiratoryQuotient × oxygenConsumptionMlMin`（按需氧而非供给） |
| `co2EliminationMlMin` | `mL/min` | 本轮 CO2 排出通量 = `co2EliminationRatioAtReferencePaco2 × alveolarVentilationProxyMlMin × paco2Prev / referencePaco2MmHg`；`paco2Prev` 由上一轮存量推导并下限钳制 |
| `paco2MmHg` | `mmHg` | 本轮 PaCO2 读数 = `max(minimumPaco2MmHg, referencePaco2MmHg + co2StoreMl / co2BufferMlPerMmHg)`；下限只钳读数/反馈，不改写 store |
| `paco2DeviationMmHg` | `mmHg` | 本轮 signed 偏差 = `paco2MmHg − referencePaco2MmHg`；供 `lungsVentilation` 的 `co2Drive` |
| `hco3MmolL` | `mmol/L` | 本轮 HCO3 读数 = `max(1e-6, referenceHco3MmolL + hco3RespiratoryBufferGainMmolLPerMmHg × paco2DeviationMmHg)`；仅急性线性缓冲代理 |
| `ph` | `1` | 本轮 pH 读数 = `carbonicPka + log10(hco3MmolL / (co2SolubilityMmolPerLMmHg × paco2MmHg))`；不是血气 pH 测量或临床酸碱诊断 |

`spo2Percent`、`oxygenDeficit`、`paco2MmHg`、`hco3MmolL`、`ph` 都只是 `design` 口径的模型读数；它们不对应任何个体的实测血氧、血气、酸碱或疾病状态，也不能用血气分压、血红蛋白或阴离子间隙反推。

## 3. 方程与参数

设轮初活动剩余分钟 `R`、相对强度 `I`、营养暴露 `N`（`kcal/min`）、甲状腺相对量 `T4`、CO2 存量 `S_prev`（缺字段按 0）：

```text
basalOxygenModifier = (未加载 thyroid ? 1 : max(0.2, 0.6 + 0.4 × T4)) × sleepMetabolicFactor
                      （sleepMetabolicFactor：醒 1 / 深睡 0.85 / 浅睡或 REM 0.9，design 内联值）
basalOxygenDemandMlMin = basalMlMin × basalOxygenModifier
activityOxygenDemandMlMin = R > 0 ? activityGainMlMin × I : 0
digestionOxygenDemandMlMin = digestionGain × N × basalMlMin
demand = basalOxygenDemandMlMin + activityOxygenDemandMlMin + digestionOxygenDemandMlMin
capacity = min(lungsVentilation.alveolarO2CapacityMlMin,   （未加载的项不参与 min）
             blood.maxOxygenDeliveryMlPerMin)
supply = min(demand, capacity)                            （两项都未加载时 supply = demand）
deficit = demand > 0 ? clamp((demand − supply) / demand, 0, 1) : 0
spo2Percent = baselineSpo2Percent × (1 − deficit)

proxy = lungsVentilation.alveolarO2MlMin（未加载 lungsVentilation 时回退 demand）
dt = finite non-negative io.dt ? max(0, io.dt) : 60；dtMin = dt / 60
co2ProductionMlMin = respiratoryQuotient × demand
paco2Prev = max(minimumPaco2MmHg, referencePaco2MmHg + S_prev / co2BufferMlPerMmHg)
co2EliminationMlMin = co2EliminationRatioAtReferencePaco2 × proxy × (paco2Prev / referencePaco2MmHg)
co2StoreMl = S_prev + (co2ProductionMlMin − co2EliminationMlMin) × dtMin
paco2MmHg = max(minimumPaco2MmHg, referencePaco2MmHg + co2StoreMl / co2BufferMlPerMmHg)
paco2DeviationMmHg = paco2MmHg − referencePaco2MmHg
hco3MmolL = max(1e-6, referenceHco3MmolL + hco3RespiratoryBufferGainMmolLPerMmHg × paco2DeviationMmHg)
ph = carbonicPka + log10(hco3MmolL / (co2SolubilityMmolPerLMmHg × paco2MmHg))

write { 旧四项, 四分量, co2StoreMl, co2ProductionMlMin, co2EliminationMlMin,
        paco2MmHg, paco2DeviationMmHg, hco3MmolL, ph }
```

- **代数分解不变量。** `basalOxygenDemandMlMin + activityOxygenDemandMlMin + digestionOxygenDemandMlMin === oxygenConsumptionMlMin`（容差 1e-9）；`basalOxygenModifier` 只乘基础项一次，不参与加法。旧四项轨迹与拆分前公式逐点一致。
- **CO2 守恒账。** 每轮 `co2StoreMl` 严格按 `(production − elimination) × dtMin` 更新，不做上下限钳制；`dt = 0` 时 store 不变而通量仍报告；`dt` 缺失/NaN/±Infinity 按 60 s（ECMAScript `Number.isFinite`），有限负值按 0（与 `water-core` 约定一致）。参数默认下参考点（`S=0 → PaCO2=40`）`elimination = 0.8 × 250 = 200 = production`，静息平稳；活动/消化需氧升高时 `production` 随 `demand` 立即升高，而 `elimination` 受一轮滞后的肺泡代理影响，短暂蓄积 CO2 并抬高 PaCO2，下一轮通过 `lungsVentilation` 的 `co2Drive` 拉回（时间尺度由 `co2BufferMlPerMmHg = 400` 与 `co2VentilationGain = 500` 决定，约 17 min；不是人体参数）。
- **肺泡通气代理。** `lungsVentilation.alveolarO2MlMin` 只是通气量折算的供氧读数，本脚本用它作 CO2 排出侧的肺泡通气代理；供氧/SpO2 仍由能力上限独立判定，不混用代理。`lungsVentilation` 未加载时 proxy 回退 `demand`；已加载但 `alveolarO2CapacityMlMin` 或 `alveolarO2MlMin` 缺失、非有限或为负时抛错不写。
- **酸碱最小读数。** `hco3MmolL` 仅表示急性呼吸性波动下非碳酸氢盐缓冲滴定的线性方向（`0.1 mmol/(L·mmHg)` 是 design 代理）；`ph` 由固定 pKa 6.1 与溶解度 0.03 的 Henderson–Hasselbalch 读数给出，不建体温/pH/离子强度/血红蛋白依赖。`pH` 默认参考约 7.4010；PaCO2 60 → HCO3 26、pH ≈ 7.260；PaCO2 30 → HCO3 23、pH ≈ 7.508。下限 `minimumPaco2MmHg = 1` 只限制读值与排出反馈；极端负存量下 HCO3 仍限制在正数 `1e-6` 以上，pH 有限，无 `NaN`。
- **不是耗空账本。** 供氧供需不保存氧气质量、不累计氧债；CO2 账是唯一累计状态。
- **T4 缩放。** `T4 = 1` 时基础项正好等于 `1.0 × basalMlMin = 250 mL/min`；`T4 = 0` 时 `0.6×`（下限 `0.2×`）。活动附加项与消化项不随 T4 或睡眠缩放。
- **`demand = 0`** 是合法边界：缺口按 0、CO2 产生 0；正常参数下不会出现。
- **供给上限** 来自轮初 `lungsVentilation` 与 `blood` 快照；`blood` 未加载时只用肺泡能力上限，`lungsVentilation` 未加载时只用循环能力上限，两者都未加载时按需氧全额供给。`blood.maxOxygenDeliveryMlPerMin` 是循环能力上限，不读上一轮 `oxygenDeliveryMlMin`。
- `energyBalance` 结构化静息模式（M89）只在参数开启时读 `basalOxygenModifier` / `activityOxygenDemandMlMin` / `digestionOxygenDemandMlMin`；仍不读 CO2/pH/HCO3，不把 RQ 与能量账或脂肪氧化耦合（避免双计）。

同目录参数（`owner: bloodOxygen`，13 项全部 `status: design`、`source: null`）：

| 参数 ID | 默认值 | 单位 | 来源与替换点 |
| --- | ---: | --- | --- |
| `bloodOxygen.basalMlMin` | 250 | `mL/min` | `source: null`；静息氧耗量级，工程占位，不是人体测量或代谢实测。未来由具备氧耗证据的模型替换 |
| `bloodOxygen.activityGainMlMin` | 1000 | `mL/min` | `source: null`；`intensity = 1` 时在基础需氧上追加的氧耗，工程占位；模型内相对强度不是 MET、%VO₂max 或实测强度 |
| `bloodOxygen.digestionGain` | 0.1 | `1` | `source: null`；餐后产热占基础氧耗的比例，乘轮初 `duodenum.nutrientExposure`；不是间接测热法测量 |
| `bloodOxygen.baselineSpo2Percent` | 97 | `%` | `source: null`；供氧充足时的血氧饱和度代理基线，不是脉搏血氧仪读数、血气分析或个体基线 |
| `bloodOxygen.respiratoryQuotient` | 0.8 | `1` | `source: null`；CO2 产生/氧耗设计代理；0.8 是混合底物静息参考的工程默认值，不是底物/个体测量，不与 `energyBalance` 或脂肪氧化耦合；Cooper 1992 仅作 RQ 底物依赖背景（无静息 0.8 单点值） |
| `bloodOxygen.co2EliminationRatioAtReferencePaco2` | 0.8 | `1` | `source: null`；参考 PaCO2 下排出量相对肺泡通气代理的比例，与 RQ 分开标定使参考点精确平衡；不是 CO2 排出或死腔测量 |
| `bloodOxygen.referencePaco2MmHg` | 40 | `mmHg` | `source: null`；海平面健康成人设计参考，无登记人群来源；不用于高原/年龄/性别/麻醉/疾病 |
| `bloodOxygen.co2BufferMlPerMmHg` | 400 | `mL/mmHg` | `source: null`；有效 CO2 缓冲容量/时间尺度设计代理，与 60 s 步长及 `co2VentilationGain = 500` 共同决定闭环稳定（默认主时间常数约 17 min）；不是人体 CO2 缓冲测量 |
| `bloodOxygen.minimumPaco2MmHg` | 1 | `mmHg` | `source: null`；PaCO2 读值与排出反馈下限，不改写 store；不是生理最低 PaCO2 |
| `bloodOxygen.referenceHco3MmolL` | 24 | `mmol/L` | `source: null`；参考 HCO3 读数设计值，不是人群血气来源 |
| `bloodOxygen.hco3RespiratoryBufferGainMmolLPerMmHg` | 0.1 | `mmol/(L·mmHg)` | `source: null`；急性非碳酸氢盐缓冲滴定方向代理（Madias 2010 仅方向背景，无定量斜率）；不含肾代偿 |
| `bloodOxygen.carbonicPka` | 6.1 | `1` | `source: null`；HH 表观 pKa 设计值，固定 37°C 血浆口径，不建温度/离子强度/血红蛋白依赖 |
| `bloodOxygen.co2SolubilityMmolPerLMmHg` | 0.03 | `mmol/(L·mmHg)` | `source: null`；表观溶解度设计值，不建溶解化学或温度依赖 |

参数文件中的 `range` 只是工程调参范围，不是人体生理范围；13 项全部 `design`、`source: null`，不能称 `validated`。模块加载时对有效值硬校验：`basalMlMin`/`activityGainMlMin` 为权重缩放参数；新 9 项中 `referencePaco2MmHg`、`co2BufferMlPerMmHg`、`minimumPaco2MmHg`、`referenceHco3MmolL`、`carbonicPka`、`co2SolubilityMmolPerLMmHg` 必须为正有限数，`respiratoryQuotient`、`co2EliminationRatioAtReferencePaco2`、`hco3RespiratoryBufferGainMmolLPerMmHg` 必须为非负有限数，非法值在 import 期失败。

## 4. 消费者链

```text
physicalActivity（exercise / sex）
  └─ 轮初 remainingExerciseMin / intensity ─┐
duodenum.nutrientExposure ──────────────────┼─► bloodOxygen.oxygenConsumptionMlMin
thyroid.thyroxineRelative ──────────────────┘        │
                                                     │ 轮初需氧
heart ─► blood.maxOxygenDeliveryMlPerMin ────────────┤ 循环能力上限
lungsVentilation.alveolarO2CapacityMlMin ────────────┘ 通气能力上限
lungsVentilation.alveolarO2MlMin ────────────────────┐ CO2 排出肺泡代理（一轮滞后）
                                                     ▼
bloodOxygen.co2StoreMl / co2ProductionMlMin / co2EliminationMlMin
  └─► paco2MmHg, paco2DeviationMmHg, hco3MmolL, ph（读数/观察）
        │
        │ 下一轮自动通气闭环
        ▼
lungsVentilation 读 oxygenConsumptionMlMin + spo2Percent + paco2DeviationMmHg
  ├─ co2Drive = 500 × paco2DeviationMmHg（signed）
  ├─ hypoxicDrive = 450 × max(0, 90 − spo2Percent)
  └─ 自动调 VE / VT / RR，并写回下一轮 alveolarO2MlMin / alveolarO2CapacityMlMin

bloodOxygen.oxygenDeficit ─► interoception.dyspneaMm = clamp(100 × deficit, 0, 100)
bloodOxygen.basalOxygenModifier / activityOxygenDemandMlMin / digestionOxygenDemandMlMin
  ─► energyBalance 结构化静息模式（3 个 resting 参数全非 null 时；默认 legacy 不读）
bloodOxygen.spo2Percent / oxygenDeficit / paco2MmHg / hco3MmolL / ph
  ─► GET /state / gateway.getState()（原始数值只读；body_state 仅返回纯定性感受）
```

- `lungsVentilation` 是**自动调节**：它下一轮读 `oxygenConsumptionMlMin`、`spo2Percent` 与 `paco2DeviationMmHg`，按死腔/吸入氧分数换算代谢目标通气并叠加低氧/PaCO2 化学驱动，经 Hey Plot 或低通气分支写潮气量与频率；LLM 不提交呼吸动作，也不能直接写通气、PaCO2 或 SpO2。
- `interoception` 软读 `oxygenDeficit` 写 `dyspneaMm`；`bloodOxygen` 未加载、字段缺失或非有限时按 0。`dyspneaMm` 不进入 `discomfort`，已接入 `brainNotify`（≥ 90 mm 触发高危紧急 `wake`）与纯定性 `body_state`（无数字）。本切片不把 PaCO2/pH/HCO3 接入 dyspnea、air hunger、内感受或通知策略。
- `hco3MmolL`、`ph`、`paco2MmHg` 是酸碱代理读数，当前**没有器官模块消费者**；只通过 `GET /state` / `gateway.getState()` 与场景回放观察。`paco2DeviationMmHg` 的唯一跨部位消费者是 `lungsVentilation`；`spo2Percent` 的已有消费者是 `blood`（循环能力上限）与 `lungsVentilation`（低氧驱动）。
- `spo2Percent`、`oxygenDeficit` 与酸碱读数原始数值只通过 `GET /state` / `gateway.getState()` 暴露；`body_state` 仅返回纯定性感受。
- 本隔室没有生理反向消费者将血氧/酸碱变化反馈到活动、消化、肌糖原、体温、肾、水盐或性反应；`blood` 的能力上限随轮初 SpO2 缩放是 `blood` 的内部工程近似，不是本隔室的反馈方程。

## 5. 时序与一轮滞后

以 60 s 一轮、默认参数、一次 `exercise`（`intensity = 1`、`durationMin = 30`）、其余上游为 0 为例。`bloodOxygen` 用的是轮初能力上限，不是上一轮实际肺泡供给；因此 SpO2 从活动第一轮起保持基线，不出现旧版短时缺口。活动需氧上升后，CO2 产生立刻从 200 升至 1000 mL/min，而排出一轮后才经肺泡代理上升，因此会出现短暂 CO2 蓄积与 PaCO2 升高：

| 轮次 | 轮初活动 | `bloodOxygen` 需氧 / 供给（SpO2） | `lungsVentilation` 轮初需氧 → 通气 / 频率 / 肺泡供给 | CO2 观测 |
| ---: | --- | --- | --- | --- |
| 1 | 无（动作轮末写入 30 min / 1） | 250 / 250（97%） | 250 → 6000 mL/min | 静息：store ≈ 0、PaCO2 ≈ 40 |
| 2 | 30 min / 1 | 1250 / 1250（97%） | 250 → 6000 mL/min | 轮初用静息肺泡代理，production 1000 / elimination 200 → store +800、PaCO2 42 |
| 3 | 29 min / 1 | 1250 / 1250（97%） | 1250 → 约 31000 mL/min（含 +3.98 mmHg 偏差带来的 +1988 mL/min 化学驱动） | production 1000 / elimination 210，store 继续累积 |
| 4 | 28 min / 1 | 1250 / 1250（97%） | 1250 → 约 32000 mL/min | PaCO2 约 43.6；随后逐步回落 |
| … | … | … | … | 时间常数约 17 min，数十分钟后接近新的稳态：VE ≈ 30000、PaCO2 ≈ 40、HCO3 ≈ 24 |
| 31 | 1 min / 1 | 1250 / 1250（97%） | 1250 → 约 30000 mL/min | 接近稳态 |
| 32 | 0 / 0 | 250 / 250（97%） | 1250 → 约 30000 mL/min | 需氧降回 250，产生降回 200，CO2 暂降 |
| 33 | 0 / 0 | 250 / 250（97%） | 250 → 约 6000 mL/min | 通气回落，CO2 逐步回参考 |

- 第 1 轮活动状态在轮末提交，血氧与通气都还读不到；第 2 轮血氧先看到活动，通气仍读第 1 轮的 250 mL/min 基础需氧。CO2 产生与需氧同轮变化，排出一轮滞后，因此第 2 轮起出现闭环瞬态。
- 默认参数下循环能力上限约 3177.72 mL/min、通气能力上限对应约 2500 mL/min 肺泡氧，均高于活动需氧 1250 mL/min，所以 SpO2 停在 97%。若能力上限低于需氧，缺口才会持续存在。
- 活动结束后，需氧先回落，通气再晚一轮回落；CO2 账随之衰减回参考（负/正偏差带来少量额外通气修正，不产生 SpO2 缺口）。
- 以上数值是模型内算例，不是实测氧耗、通气、血气或酸碱时程；默认核心温度从静态基线起步，未叠加升温后的喘息项。静息默认首轮因 `lungsVentilation` 初值肺泡代理 `6000 × 0.058333 / 1.4 = 249.99857` 与需氧 250 的舍入差，`co2StoreMl` 出现约 `0.0011 mL` 量级微小漂移，数轮内衰减到可忽略；回放观察按舍入精度视为参考点。

## 6. 旧档、重启与可选部位

- **旧档：** 启动时只为缺失的 `bloodOxygen` 字段补初值（旧四项 `250 / 250 / 97 / 0`、四分量 `250 / 0 / 0 / 1`、M94 七字段 `0 / 200 / 200 / 40 / 0 / 24 / ≈7.4010`），不反推历史氧耗、SpO2、CO2 或酸碱。旧档已有 `co2StoreMl` 时保留原值；首轮用该存量推导 `paco2Prev` 并守恒更新。旧档缺 `thyroid` 时由甲状腺模块补 `thyroxineRelative = 1`。
- **重启：** 保留已存档的 `co2StoreMl` 与全部轮末读数；下一次 heartbeat 用存档 `co2StoreMl` 作为 `S_prev`，按当时轮初活动、营养暴露、T4、通气肺泡代理与需氧重新合成通量与读数，不重复扣减、不重新初始化。若重启前通气或 T4 处于高位，首轮读到这些旧值属于轮初快照。
- **合法零值/边界：** `oxygenDeficit = 0`、`spo2Percent = 0`（极端供给不足）、`oxygenSupplyMlMin = 0`、`co2StoreMl` 任意有限正负值（包括 0）、`paco2MmHg = minimumPaco2MmHg` 与 `hco3MmolL = 1e-6` 下限都是合法状态；`dt = 0` 或有限负值时 store 不变但通量仍报告。
- **非法持久化状态：** `co2StoreMl` 为 null/字符串/非有限数或读数越界时，`bloodOxygen`/`lungsVentilation` 抛错使本轮失败，Gateway 原子回滚不提交半轮状态，不用默认值掩盖。
- **自定义清单没有 `lungsVentilation`：** 本隔室不把其能力上限纳入 min，CO2 排出肺泡代理回退 `demand`（参考点下默认 RQ/ratio 保持通量平衡）；这是可选部位回退，不是“通气无限”的生理结论。`lungsVentilation` 未加载时其 `co2Drive`/`hypoxicDrive` 不存在；肺仍按需氧自动通气，不再形成化学闭环。
- **自定义清单没有 `blood`：** 本隔室退回只用肺泡能力上限，循环能力上限不参与；这是可选部位回退，不是“循环无限”。根清单同时加载 `heart`、`blood` 与 `lungsVentilation`。
- **自定义清单没有 `thyroid`：** 基础项保持 `basalMlMin`，不乘 `0.6 + 0.4 × T4`；这是可选部位回退，不是“T4 正常”。
- **已加载但上游异常：** `physicalActivity`、`duodenum`、`lungsVentilation`、`blood`、`thyroid` 或 `sleep` 存在但字段缺失、非有限或非法（含负容量/负肺泡代理、`spo2Percent ∉ [0, 100]` 等）时抛错，不写状态。合法的 `remainingExerciseMin = 0`、`intensity = 0`、`nutrientExposure = 0`、`alveolarO2CapacityMlMin = 0`、`alveolarO2MlMin = 0`、`maxOxygenDeliveryMlPerMin = 0`、`thyroxineRelative = 0` 不是异常。

## 7. 未建模与未验证

**未建模（本切片边界，含报告 §7 暂缓/不做项）：**

- 血气分压 PaO2、血红蛋白浓度、氧合解离曲线、Bohr 效应、2,3-DPG、动脉血氧含量与真实氧输送；`spo2Percent` 不是由这些量推导，PaCO2 也只是守恒账读数。
- 乳酸、代谢性酸中毒/碱中毒、酮症、阴离子间隙、Cl⁻、SID/SIG、白蛋白；只建呼吸性 CO2 守恒与急性线性 HCO3 读数。
- 肾 HCO3 重吸收、H⁺/NH4⁺ 排泄、尿 pH、慢性呼吸代偿；`kidney`、`bodyFluid` 均不读/不写本隔室酸碱字段。
- CO2 溶解化学、氨基甲酰血红蛋白、组织 CO2 储库、温度对 pKa/溶解度影响；固定 pKa/溶解度设计常数。
- 完整呼吸力学：气道阻力、肺顺应性、V/Q、解剖死腔、呼吸机、高原/病理缺氧、临床酸碱诊断；`deadSpaceFactor` 只是换算系数，参考值固定海平面。
- 运动/自主过度通气/屏气动作与呼吸动作 `actionTypes`；LLM 不能直接控制呼吸、屏气或过度通气。
- 将 PaCO2/pH/HCO3/缺氧接入体感症状（呼吸困难、空气饥渴、疼痛）、`interoception` 新字段或通知策略；`dyspneaMm` 仍只由 `oxygenDeficit` 驱动，不进入 `discomfort`。
- 将 RQ/CO2 接入 `energyBalance`、脂肪氧化、体温代谢热；避免与既有氧耗/能量账双计，`thermoregulation` 仍只读 `oxygenConsumptionMlMin`。
- 血钾/电解质耦合、血钾新参数/池/跨膜转移/膳食钾/胃肠钾/肾排钾直接调节；这些属未决 K 缺口（保持 bodyFluid/kidney/adrenal 现状），本隔室不写回 K/Na/渗透压或水账。
- 心率、血管、血压、症状、体温对低氧/高碳酸/酸碱的额外效应、压力反射与副交感下游；归其他任务/暂缓，本切片不建交叉。
- 四分量以外的氧气质量守恒、累计氧债、组织缺氧损伤、疲劳、运动耐量限制与临床/高原/年龄/性别/麻醉个体化；`baselineSpo2Percent`/参考 PaCO2/HCO3 固定海平面 75 kg 默认。
- 新器官、新脚本、新 transfer、新动作或通知；清单/参数文件数量不变。

**未验证：** 13 个参数全部是 `design`、`source: null`，没有登记人体来源；`basalMlMin = 250 mL/min` 与一般成年参考体重 `75 kg`（经 `scaleByBodyWeight` 缩放）保持约 `3.3 mL/(min·kg)` 代理量级。文献 [`byrne-2005.md`](../../human-organs/skeletal-muscle/references/notes/byrne-2005.md)、[`amaro-gahete-2019.md`](../../human-organs/skeletal-muscle/references/notes/amaro-gahete-2019.md) 仅作静息氧耗量级核对背景；[`cooper-1992.md`](references/notes/cooper-1992.md)（RQ 底物依赖）、[`madias-2010.md`](references/notes/madias-2010.md)（急性 HCO3 缓冲方向）、[`brussee-2021.md`](references/notes/brussee-2021.md)（极端急性呼吸性碱中毒边界）与 [`cidjuarez-2023.md`](references/notes/cidjuarez-2023.md)（高原血气背景）均为摘要级证据笔记，只作方向/边界背景，不支撑把 0.8、0.8、40、400、24、0.1、6.1、0.03 或 97% 外推为实测值或人群通用公式；移植的 8 篇新来源均已登记在 `organs/human-organs/references/source-index.csv`（`SRC-WEIL-1970`、`SRC-DAHAN-1996`、`SRC-BURGESS-1984`、`SRC-XIE-2006`、`SRC-COOPER-1992`、`SRC-MADIAS-2010`、`SRC-BRUSSEE-2021`、`SRC-CIDJUAREZ-2023`）。模块测试、真实 Gateway 离线测试与场景回放只核对公式、守恒、闭环方向、时序、回退、异常与 JSON-safe，不等于独立人体数据、临床验证或真实 DSH 会话验收；不能把本隔室的 SpO2、需氧、缺口、PaCO2、HCO3 或 pH 外推为人体测量、血气结论或疾病判断。循环能力上限由 `blood` 以 `design` 参数给出；本切片未做 49/52 部位性能基线。

设计见 [`2026-11-23-blood-oxygen-design.md`](../../../docs/superpowers/specs/2026-11-23-blood-oxygen-design.md)；M94 对照 M74 报告 `.tower/comms/inbox/20261220-respacid-survey-tower-survey-summary.md`。通气侧见 [`lungs`](../../human-organs/lungs/README.md)，气促读数见 [`brain`](../../human-organs/brain/README.md)，消化氧耗上游见 [`duodenum`](../../human-organs/duodenum/README.md)，活动氧耗上游见 [`skeletal-muscle`](../../human-organs/skeletal-muscle/README.md)。
