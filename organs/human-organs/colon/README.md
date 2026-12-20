# 结肠（colon）：残渣水回收、粪便储存、便意代理与腹冷稀便排水

**功能标签：** 消化（结肠残渣水回收、粪便形成、排便动作、便意与便性读数、腹部冷刺激反应）。

`colon.ts` 是唯一写者。轮初读取自己的存量、`bodyFluid.waterVolumeMl`（检查转移目标）、可选的 `thermoregulation.regionalThermal.abdomen.coldMm` 及本轮动作。`smallIntestine.waterVolumeMl` 和 `smallIntestine.lactoseG` 分别经 transfer 转入残渣水与乳糖；结肠把回收水转回 `bodyFluid.waterVolumeMl`。这些转移要求同时加载小肠、结肠与体液模块。

**旧存档。** 缺失状态字段由 `initialState` 补 0。旧 v3 的冻结参数文件和个体覆盖合起来若缺少任一 `colon.cold*` 系数或 `colon.stoolWaterinessRatioRefMlPerG`，整组沿用旧行为：无腹冷加成、按原速率回收、排便只排粪量，既有累计排水保留。个体覆盖优先，显式的 0 有效。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "colon.reclamationRatePerMin": 0.012 } }
```

### colon.parameters.json

参数文件：[`colon.parameters.json`](colon.parameters.json)。入口及清单：[`colon.ts`](colon.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`colon.ts`](colon.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `colon.reclamationRatePerMin` | `0.01` | `1/min` | `design` | 无 | — |
| `colon.stoolFormationGPerMin` | `0.01` | `g/min` | `design` | 无 | — |
| `colon.referenceStoolG` | `200` | `g` | `design` | 无 | — |
| `colon.lactoseFermentationRatePerMin` | `0.015` | `1/min` | `design` | 无 | — |
| `colon.lactoseGasClearanceRatePerMin` | `0.01` | `1/min` | `design` | 无 | — |
| `colon.lactoseSymptomThresholdG` | `0.8` | `g` | `design` | 无 | — |
| `colon.lactoseSymptomReferenceG` | `4` | `g` | `design` | 无 | — |
| `colon.lactoseSymptomSensitivity` | `1` | `1` | `design` | 无 | — |
| `colon.coldAccumulationPerMin` | `0.03` | `1/min` | `design` | 无 | — |
| `colon.coldRewarmingDecayPerMin` | `0.1` | `1/min` | `design` | 无 | — |
| `colon.coldUrgencyGain` | `0.5` | `mm/mm` | `design` | 无 | — |
| `colon.coldDiscomfortGain` | `0.4` | `mm/mm` | `design` | 无 | — |
| `colon.coldReclaimSuppression` | `0.8` | `1` | `design` | 无 | — |
| `colon.coldSensitivity` | `1` | `1` | `design` | 无 | — |
| `colon.stoolWaterinessRatioRefMlPerG` | `4` | `mL/g` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 字段与单位

所有字段均为 `absolute`，初值 0。状态和累计量按轮末持久化，通量和读数每轮重算。

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `residueWaterMl` | mL | 残渣水池，唯一上游是小肠 |
| `reclaimedWaterMl` | mL | 当轮回收量暂存，转给体液后归零 |
| `stoolG` / `defecatedG` | g | 粪量代理存量 / 本轮实际排出的轮初粪量 |
| `unabsorbedLactoseG` | g | 未消化乳糖存量 |
| `fermentedLactoseG` / `fermentedLactoseTotalG` | g | 本轮 / 累计发酵乳糖 |
| `lactoseGasLoadG` | g | 以乳糖当量表示的发酵负荷状态 |
| `bloatingMm` / `borborygmiMm` | mm | 胀气、肠鸣代理读数（0–100） |
| `coldStimulusMm` | mm | 持续腹冷刺激状态（0–100），复温后衰减 |
| `bowelUrgencyMm` / `discomfortMm` | mm | 粪量与冷刺激合成的便意 / 乳糖与冷刺激合成的不适（0–100） |
| `stoolWaterinessMm` | mm | 便性代理读数（0–100）：排便轮描述刚排出的粪便，其余轮描述储存中的粪便 |
| `defecatedWaterMl` / `defecatedWaterTotalMl` | mL | 本轮 / 累计随粪便离体的真实腔水 |

## 2. 腹冷、回收与排出

`dtMin = io.dt / 60`。轮初腹部冷感缺失或非有限时按 0，其他分区不会直接触发。冷感上升时积累，下降时复温，按默认值半时分别约 23 和 7 分钟。`coldSensitivity` 调节反应而非刺激本身，设为 0 时保留基础回收、粪量和乳糖反应。

```text
input = clamp(abdomen.coldMm, 0, 100)
k = input >= prevStimulus ? coldAccumulationPerMin : coldRewarmingDecayPerMin
stimulus = input + (prevStimulus − input) × exp(−k × dtMin)
response = clamp(stimulus × coldSensitivity / 100, 0, 1)
reclaimed = startResidue × (1 − exp(−reclamationRatePerMin × dtMin)) × (1 − coldReclaimSuppression × response)
available = startResidue − reclaimed
stoolG = defecate ? 0 : startStoolG + stoolFormationGPerMin × dtMin
mass = defecate ? startStoolG : stoolG
stoolWaterinessMm = mass > 0 ? clamp(100 × available / mass / stoolWaterinessRatioRefMlPerG, 0, 100) : 0
defecatedWaterMl = defecate ? available × stoolWaterinessMm / 100 : 0
write.residueWaterMl = available − defecatedWaterMl
bowelUrgencyMm = clamp(100 × stoolG / referenceStoolG + stimulus × coldUrgencyGain × coldSensitivity, 0, 100)
discomfortMm = clamp(lactoseDiscomfortMm + stimulus × coldDiscomfortGain × coldSensitivity, 0, 100)
```

- 同轮多个 `defecate` 仅结算一次。排便轮不另增粪量，仍可能有残余冷刺激造成的便意。空肠腔或无粪便时排水为 0。没有自动排便反射。
- 水账按 `轮初残渣水 + 当轮小肠转入 = 轮末残渣水 + 回收量 + 排出水` 核对。只从轮初存量回收、排出，同轮小肠转入下轮才可用。回收是内部转移，`reclaimedWaterMl` 提交后为 0；全身离体水账只计 `defecatedWaterTotalMl` 一次。
- `interoception` 软读轮初便意，字段缺失时按粪量回落，供 `brainNotify` 使用；自 M98 起另可选轮初软读 `discomfortMm`（部位缺失、字段缺失或非有限按 0；已加载但字段缺失或单位不符由 Gateway 读取契约拒绝），经 `interoception.pain.bowelDiscomfortGain`（默认 1，`design`）仅作疼痛代理 `painMm` 三源之一（取最大不求和），只供 `body_state` `pain` 焦点/all 摘要零数字文案，不写回本部位、不进入 `discomfort` 或通知。`body_state({focus:'bowel'})` 只给定性感受；只有刚排出粪便和水、便性达到阈值时才描述稀便。

## 3. 证据与限制

基础回收率、粪量形成、便意、乳糖发酵及腹冷反应均为 `design` 工程代理。手部冷压（[Ford 1996](references/notes/ford-1996.md)）和 IBS 患者饮冷水（[Zuo 2006](references/notes/zuo-2006.md)）仅提供间接背景，未据此标定腹壁受冷的效应。无临床腹泻诊断、Bristol 分型、感染或炎症机制、电解质与粪便能量账、结肠分段转运和括约肌模型。M98 仅以可选轮初软读把 `discomfortMm` 作为 `interoception.painMm` 的三源之一（1:1 设计增益、取最大值不求和），`discomfortMm` 仍是乳糖发酵/腹冷不适代理，不是疼痛 VAS、临床腹痛、乳糖不耐受或肠易激诊断测量；无新增字段、参数、动作、transfer 或通知，也不由疼痛回写结肠。

测试：[基础回收](../../../test/organs.colon.test.mjs)、[腹冷与水账](../../../test/organs.cold-bowel.test.mjs)、[真实冷热场景](../../../test/organs.wardrobe-journey.test.mjs)。
