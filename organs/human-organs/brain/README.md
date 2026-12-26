# 脑：体感、睡眠节律与上报（brain）

`brain/` 目前有十一个脚本：`interoception.ts` 把胃壁机械感受、胃过充盈胀感、胃饥饿素、十二指肠营养暴露、下丘脑口渴驱动、膀胱充盈、子宫痉挛、乳腺胀奶、食管呛咳与结肠便意/粪便量汇成 0–100 mm 的饥饿、饱满（含过充盈胀感项）、口渴、尿意、不适、痛经、胀奶、便意等代理，再由七路（含子宫痉挛、乳腺胀奶与食管呛咳，外加非标扩展 `discomfortMm` / `discomfort: true`）超出舒适区的强度取最大值得到不适代理；同时可选软读 `energyBalance.leptinRelative`（M92 一期，默认增益 0 关闭）调制饥饿与饱满，并按 M95 二期维护默认关闭的延迟饱腹 `delayedSatietyMm`（轮初 `duodenum.nutrientExposure` 经默认 `0` 的 `delayedSatiety.gainMm` 按 attack/release 半时一阶趋近，`delayedSatiety.fullnessGain` 默认 `0` 可选加入 `fullness`）与停餐驱动 `mealTerminationDriveMm`；同时软读性反应周期 `sexualResponse.arousalMm` 写 `sexualArousalMm`，结合性激素（男性 `testes.testosteroneRelative`；女性 `ovaries.estradiolPmolL` / `progesteroneNmolL`）、中枢奖赏 `reward`、`pituitary.prolactinNgMl`、躯体不适、低血糖与压力写 `libidoMm`，软读 `reward.hedonicMm`、`sexualResponse.afterglowMm` 与原始压力写 `hedonicCalmMm`（并提供轻度压力缓冲与静息安静困倦轻推），软读血氧池 `bloodOxygen.oxygenDeficit` 写 `dyspneaMm`，软读肾上腺 `adrenal.cortisolNmolL` 与 `autonomic.sympatheticMm` 写快/慢应激分解 `acuteStressMm` / `slowStressMm`（默认 0.9 权重与 50 mm/比值、参考 180 nmol/L，取最大值合成原 `stressMm`），联合松果体 `pineal.melatoninRelative` 与睡眠节律 `sleep` 写 `sleepinessMm`，软读唾液腺 `salivaryGlands.mouthMoistureMm` 写 `dryMouthMm`，软读核心温度与动态设定点写 `heatMm` / `coldMm` 及同轮冷热寻求 `warmthSeekingMm` / `coolingSeekingMm`（M76 三期，默认 `design` onset 20 mm / gain 1），软读血钙 `bloodCalcium.mgDl` 写 `hypocalcemiaMm` / `hypercalcemiaMm`，软读血糖 `glucose.concentrationMgDl` 写 `hypoglycemiaMm`，软读心率/收缩压写 `palpitationMm`，经已发布 `feverDrive.pyrogenicDrive`、轮初 `uterus.crampMm` 与新增可选轮初 `colon.discomfortMm` 取最大值写疼痛代理 `painMm`（不进入 `discomfort`），并按自身上一轮状态指数衰减叠加汗率写 `sweatDampMm`、叠加运动与三分区肌糖原亏空，在显式覆盖可选 `interoception.muscleFatigue.enduranceRelief` / `recoveryDebtProlongation` 时按轮初软读 `muscleCondition.enduranceIndex` / `recoveryDebt` 门控急性疲劳加荷与半时（默认 `null` 退化为旧公式）写 `muscleFatigueMm`，并按轮初 `energyBalance.leptinRelative` 同口径写默认中性的精力基调 `energyToneMm`（M76 三期，`energyTone.baselineMm = 50`、`leptinGain = 0`，默认 50 中性，`design`）。其中 `sexualArousalMm`、`libidoMm` 与 `afterglowMm`（用于 `hedonicCalmMm`）受 `getNsfwSexualSetting()` 门控、`mammaryFullnessMm`（含 `discomfort` 内的 `mammaryGlands.fullnessMm` 贡献）受 `getNsfwLactationSetting()` 门控（对应类别 `false` 时置 0，未配置时各自回退旧版 `nsfw`）；`esophagus.chokingMm` 只留在 `discomfort` 内，不单独输出也不触发通知。`sleep.ts` 维护清醒/睡眠双稳态、睡眠分期、`sleepInertiaMm`、热调制入睡驱动 `sleepOnsetDriveMm`（默认等于 `sleepPressureMm`）与 `wakeEvent`（`sleep` / `wake_up` 动作及主动/重要/惊醒唤醒）。`autonomic.ts` 维护交感/副交感/惊醒状态（含性释放后副交感余韵回升）、显式体位 `posture`（仅 `set_posture` 更新，旧档缺失为 `null`）与动脉压力感受反射首版短闭环（`baroreflexGainScale` 默认 `null/unset` 关闭；开启后按轮初收缩压、`bodyFluid.plasmaVolumeMl` 与体位/运动/睡眠设定点修正交感/副交感，不写 ADH/口渴/钠钾/体液慢轴；全部新参数 `design`/`unset`、`source: null`，不是人体测量）。`reward.ts` 维护中枢欲望（`wantingMm`）、享乐（`hedonicMm`）、享乐饱足抑制（`satietyMm`）与具体高热量食物渴望状态（`foodCraving` + 可选扩展 `sensations.foodCraving`），并可选轮初软读 `energyBalance.leptinRelative`，仅经两项默认 `0` / `design` 增益调制既有餐食 `satietyMm` / `hedonicMm` 目标（不改 `mealDrive`、胃饥饿素或胰岛素，不直接改 `wantingMm`）。`notify.ts` 读取除食管呛咳、`discomfort`、`hedonicCalmMm` 与钙读数外的主观体感（4 类核心 + 15 类扩展体感 + `bladder.involuntaryVoidedMl` 漏尿边沿 + `sexualResponse.lastOrgasmAtSimMin` 5 min 防陈旧高潮边沿 + 可扩展 `sensations`），按三档双轨指数退避、缓解重置（含泌乳挤奶/哺乳缓解）、睡眠门控、NSFW 门控与多感受零数字聚合策略调用 `io.notify`。`hypothalamus-adh.ts` 在 `bodyFluid` 提供 `plasmaOsmolalityMOsmKg` 时按血浆渗透压与血浆容量双驱动（容量项在超过 8% 亏缺后才驱动，D3 裁决口径）生成相对 ADH 水平，并叠加默认启用的本地昼夜项 `io.wallTimeMs`（`hypothalamus-adh.ts` 的 `design` 昼夜余弦）；旧清单无该字段时回退到 `waterDeficit` 与 `blood.bloodVolumeMl` 的旧路径。`hypothalamus-thirst.ts` 同样优先按血浆渗透压与血浆容量双驱动生成口渴驱动，旧清单回退到纯水亏缺等效渗透；`hypothalamus-endocrine.ts` 与 `pituitary.ts` 构成 HPT/HPA 轴与催乳素/催产素中枢环节；`thermoregulation.ts` 由产热与散热积分核心温度，并驱动出汗、喘息与冷热读数。十一个脚本只写自己的部位，不写其他器官。

实现状态：脚本与参数已在 `organs/human-organs/brain/`，十一个大脑脚本（含中枢奖赏 `reward.ts`）均随三份主清单及选配脂质清单加载；`body_bind` / `body_state`（纯定性零数值）/ `body_act` 工具（含进食/饮水翻译官顺手返回的零数字纯文本 `tasteFeedback`）、DSH `systemPrompt` 挂载与通知投递在 `index.js` / `tools.js` / `notifications.js`。当前根清单 49 部位、44 份唯一参数文件，女性清单 52 部位、47 份，男性清单 51 部位、46 份，选配脂质清单裸仓 56 部位、51 份（装包后 58 部位、53 份），主仓全库（不含 `experiments/`）共 59 份唯一参数文件；`uterus`、`ovaries` 与 `mammaryGlands` 只随女性清单 `body-modules.female.json` 加载，`testes` / `epididymis` 只随男性清单 `body-modules.male.json` 加载，`parathyroid` 与 `bloodCalcium` 已挂载进三份主清单及选配脂质清单。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "hypothalamusAdh.timeConstantMin": 12 } }
```

<details>
<summary>autonomic.parameters.json</summary>

参数文件：[`autonomic.parameters.json`](autonomic.parameters.json)。入口及清单：[`autonomic.ts`](autonomic.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`autonomic.ts`](autonomic.ts)。

交感/副交感另有睡眠、活动等路径；性反应相关路径受 `nsfw` 门控。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `autonomic.basalParasympatheticMm` | `20` | `mm` | `design` | 无 | — |
| `autonomic.sleepParasympatheticMm` | `75` | `mm` | `design` | 无 | — |
| `autonomic.startleBurstMm` | `85` | `mm` | `design` | 无 | — |
| `autonomic.riseHalfTimeMin` | `2` | `min` | `design` | 无 | — |
| `autonomic.decayHalfTimeMin` | `12` | `min` | `design` | 无 | — |
| `autonomic.startleClearThresholdMm` | `10` | `mm` | `design` | 无 | — |
| `autonomic.exerciseSympatheticGain` | `65` | `mm` | `design` | 无 | — |
| `autonomic.hypoglycemiaThresholdMgDl` | `65` | `mg/dL` | `design` | 无 | — |
| `autonomic.hypoglycemiaGainPerMgDl` | `2.5` | `mm/(mg/dL)` | `design` | 无 | — |
| `autonomic.hypoxiaGain` | `80` | `mm` | `design` | 无 | — |
| `autonomic.hypotensionThresholdMmHg` | `90` | `mmHg` | `design` | 无 | — |
| `autonomic.hypotensionGainPerMmHg` | `2.5` | `mm/mmHg` | `design` | 无 | — |
| `autonomic.coldThresholdC` | `36.5` | `°C` | `design` | 无 | — |
| `autonomic.coldGainPerC` | `25` | `mm/°C` | `design` | 无 | — |
| `autonomic.sleepColdThresholdOffsetC` | `0.5` | `°C` | `design` | 无 | — |
| `autonomic.nremSympatheticFactor` | `0.4` | `1` | `design` | 无 | — |
| `autonomic.remSympatheticToneMm` | `10` | `mm` | `design` | 无 | — |
| `autonomic.sleepParaRemMultiplier` | `0.72` | `1` | `design` | 无 | — |
| `autonomic.painDiscomfortThresholdMm` | `70` | `mm` | `design` | 无 | — |
| `autonomic.painSympatheticGain` | `0.8` | `1` | `design` | 无 | — |
| `autonomic.orgasmSympatheticBurstMm` | `70` | `mm` | `design` | 无 | — |
| `autonomic.sleepEntryDecayHalfTimeMin` | `4` | `min` | `design` | 无 | — |
| `autonomic.baroreflexGainScale` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `autonomic.baroreflexSetpointSystolicMmHg` | `120` | `mmHg` | `design` | 无 | — |
| `autonomic.baroreflexSystolicGainMmPerMmHg` | `0.9` | `mm/mmHg` | `design` | 无 | — |
| `autonomic.baroreflexParasympatheticGainMmPerMmHg` | `0.5` | `mm/mmHg` | `design` | 无 | — |
| `autonomic.baroreflexVolumeGainMmHgPerRelative` | `80` | `mmHg/1` | `design` | 无 | — |
| `autonomic.baroreflexReferencePlasmaVolumeMl` | `2500` | `mL` | `design` | `weightKg / 75` | — |
| `autonomic.baroreflexExerciseSetpointGainMmHg` | `80` | `mmHg` | `design` | 无 | — |
| `autonomic.baroreflexSleepSetpointOffsetMmHg` | `17` | `mmHg` | `design` | 无 | — |
| `autonomic.baroreflexPostureVolumeEquivalentRelative` | `0.15` | `1` | `design` | 无 | — |
| `autonomic.postureSittingStressRelative` | `0.5` | `1` | `design` | 无 | — |

</details>

<details>
<summary>hypothalamus-adh-di-central.parameters.json</summary>

参数文件：[`hypothalamus-adh-di-central.parameters.json`](hypothalamus-adh-di-central.parameters.json)。入口及清单：[`hypothalamus-adh-di-central.ts`](hypothalamus-adh-di-central.ts)（可选中枢 DI 样入口，替换正常 ADH 模块，配套肾变体；独立清单和存档）。读取脚本：[`hypothalamus-adh-di-central.ts`](hypothalamus-adh-di-central.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `hypothalamusAdh.central.fixedRelativeConcentration` | `0` | `1` | `design` | 无 | — |

</details>

<details>
<summary>hypothalamus-adh.parameters.json</summary>

参数文件：[`hypothalamus-adh.parameters.json`](hypothalamus-adh.parameters.json)。入口及清单：[`hypothalamus-adh.ts`](hypothalamus-adh.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`hypothalamus-adh.ts`](hypothalamus-adh.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `hypothalamusAdh.timeConstantMin` | `10` | `min` | `design` | 无 | — |
| `hypothalamusAdh.deficitGain` | `1` | `1/1` | `design` | 无 | — |
| `hypothalamusAdh.volumeGain` | `0.5` | `1/1` | `design` | 无 | — |
| `hypothalamusAdh.relativeMinimum` | `0` | `1` | `design` | 无 | — |
| `hypothalamusAdh.relativeMaximum` | `3` | `1` | `design` | 无 | — |
| `hypothalamusAdh.circadianAmplitudeRelative` | `0.5` | `1` | `design` | 无 | 默认 `design` 参考振幅 0.5（由 copeptin 文献推导，非 AVP 直接测量）；null 或 0 关闭；须非负有限；与峰相配对才生效。 |
| `hypothalamusAdh.circadianPeakHour` | `3` | `h` | `design` | 无 | 本地钟表小时 `[0, 24)` 的余弦峰相；null 关闭；默认 3.0 h 是文献窗口中心的 design 代理，不是内源相位。 |
| `hypothalamusAdh.osmoticThresholdMOsmKg` | `284.3` | `mOsm/kg` | `design` | 无 | — |
| `hypothalamusAdh.osmoticSlopeRelativePerMOsmKg` | `0.15` | `1/(mOsm/kg)` | `design` | 无 | — |
| `hypothalamusAdh.plasmaVolumeThresholdFraction` | `0.08` | `1` | `design` | 无 | — |
| `hypothalamusAdh.volumePlasmaGainRelative` | `2` | `1` | `design` | 无 | — |
| `hypothalamusAdh.referencePlasmaVolumeMl` | `2500` | `mL` | `design` | `weightKg / 75` | — |

</details>

<details>
<summary>hypothalamus-endocrine.parameters.json</summary>

参数文件：[`hypothalamus-endocrine.parameters.json`](hypothalamus-endocrine.parameters.json)。入口及清单：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `hypothalamusEndocrine.trhFeedbackGain` | `1` | `1/1` | `design` | 无 | — |
| `hypothalamusEndocrine.crhFeedbackGain` | `1` | `1/1` | `design` | 无 | — |
| `hypothalamusEndocrine.crhCircadianAmplitude` | `0.35` | `1` | `design` | 无 | — |
| `hypothalamusEndocrine.crhPeakHour` | `7` | `h` | `design` | 无 | — |
| `hypothalamusEndocrine.sympatheticCrhGain` | `0.01` | `1/mm` | `design` | 无 | — |
| `hypothalamusEndocrine.carAmplitude` | `0.45` | `1` | `design` | 无 | — |
| `hypothalamusEndocrine.carLatentMin` | `10` | `min` | `design` | 无 | — |
| `hypothalamusEndocrine.sleepCrhSuppression` | `0.15` | `1` | `design` | 无 | — |
| `hypothalamusEndocrine.rewardBufferingGain` | `0.25` | `1` | `design` | 无 | — |

</details>

<details>
<summary>hypothalamus-thirst.parameters.json</summary>

参数文件：[`hypothalamus-thirst.parameters.json`](hypothalamus-thirst.parameters.json)。入口及清单：[`hypothalamus-thirst.ts`](hypothalamus-thirst.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`hypothalamus-thirst.ts`](hypothalamus-thirst.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `hypothalamusThirst.baselineMm` | `0` | `mm` | `design` | 无 | — |
| `hypothalamusThirst.referenceOsmolalityMOsmKg` | `285.23` | `mOsm/kg` | `design` | 无 | — |
| `hypothalamusThirst.osmolalityThresholdMOsmKg` | `285.23` | `mOsm/kg` | `prior` | 无 | — |
| `hypothalamusThirst.osmolalitySlopeMmPerMOsmKg` | `5.4` | `mm/(mOsm/kg)` | `prior` | 无 | — |
| `hypothalamusThirst.osmoticPoolReferenceMl` | `30000` | `mL` | `design` | `weightKg / 75` | — |
| `hypothalamusThirst.volumeThresholdFraction` | `0.08` | `1` | `design` | 无 | — |
| `hypothalamusThirst.volumeGainMmPerRelative` | `300` | `mm` | `design` | 无 | — |
| `hypothalamusThirst.referencePlasmaVolumeMl` | `2500` | `mL` | `design` | `weightKg / 75` | — |

</details>

<details>
<summary>interoception.parameters.json</summary>

参数文件：[`interoception.parameters.json`](interoception.parameters.json)。入口及清单：[`interoception.ts`](interoception.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`interoception-params.ts`](interoception-params.ts)。

一般体感继续运行；`nsfw: false` 将性唤起和性欲读数置零，并屏蔽放松评分中的余韵输入，不清除性反应部位的存档状态。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `interoception.hunger.baselineMm` | `50` | `mm` | `design` | 无 | — |
| `interoception.fullness.baselineMm` | `0` | `mm` | `design` | 无 | — |
| `interoception.hunger.ghrelinGain` | `20` | `mm/1` | `design` | 无 | — |
| `interoception.fullness.ghrelinGain` | `-20` | `mm/1` | `design` | 无 | — |
| `interoception.hunger.mechanicalGain` | `-20` | `mm/1` | `design` | 无 | — |
| `interoception.fullness.mechanicalGain` | `43` | `mm/1` | `design` | 无 | — |
| `interoception.fullness.overfullnessGainMmPerMm` | `0.5` | `mm/mm` | `design` | 无 | — |
| `interoception.hunger.nutrientGain` | `-5` | `mm/(kcal/min)` | `design` | 无 | — |
| `interoception.fullness.nutrientGain` | `10` | `mm/(kcal/min)` | `design` | 无 | — |
| `interoception.fullness.incretinGain` | `0` | `mm` | `design` | 无 | — |
| `interoception.fullness.incretinHalfSaturationKcalPerMin` | `8` | `kcal/min` | `design` | 无 | — |
| `interoception.thirst.fallbackMm` | `0` | `mm` | `design` | 无 | 用于初值及上游口渴缺失或非有限时的回退；正常优先使用 `hypothalamusThirst.thirst`，不是慢渴模型的调节项。 |
| `interoception.thirst.oralReliefHalfTimeMin` | `2` | `min` | `design` | 无 | 实际入胃饮水后短暂解渴的半时；只削主观渴读数，不补体液、不回写 ADH。 |
| `interoception.thirst.oralReliefHalfDoseMl` | `20` | `mL` | `design` | 无 | 产生该快路缓解的实际入胃水量参考半剂量；同样只作用于主观渴读数。 |
| `interoception.thirst.volumeMarkedMm` | `5` | `mm` | `design` | 无 | — |
| `interoception.thirst.volumeShareThreshold` | `0.5` | `1` | `design` | 无 | — |
| `interoception.thirst.oralReliefMarkedMm` | `5` | `mm` | `design` | 无 | — |
| `interoception.urinaryUrgency.referenceVolumeMl` | `410` | `mL` | `design` | 无 | — |
| `interoception.discomfort.onsetMm` | `70` | `mm` | `design` | 无 | — |
| `interoception.thermoregulation.setpointC` | `37` | `°C` | `design` | 无 | — |
| `interoception.temperatureReadoutGainMmPerC` | `50` | `mm/°C` | `design` | 无 | — |
| `interoception.calcium.referenceMgDl` | `9.5` | `mg/dL` | `design` | 无 | — |
| `interoception.calcium.readoutGainMmPerMgDl` | `50` | `mm/(mg/dL)` | `design` | 无 | — |
| `interoception.bowelUrgency.referenceStoolG` | `200` | `g` | `design` | 无 | 仅在 `colon.bowelUrgencyMm` 缺失或非有限时，用 `colon.stoolG` 换算便意；正常优先使用结肠给出的有限便意读数。 |
| `interoception.hypoglycemia.thresholdMgDl` | `75` | `mg/dL` | `design` | 无 | — |
| `interoception.hypoglycemia.gainMmPerMgDl` | `4` | `mm/(mg/dL)` | `design` | 无 | — |
| `interoception.palpitation.restHrThresholdPerMin` | `115` | `1/min` | `design` | 无 | — |
| `interoception.palpitation.hrGainMmPerBpm` | `1.5` | `mm/(1/min)` | `design` | 无 | — |
| `interoception.palpitation.minExerciseIntensity` | `0.2` | `1` | `design` | 无 | — |
| `interoception.palpitation.sbpThresholdMmHg` | `95` | `mmHg` | `design` | 无 | — |
| `interoception.palpitation.sbpGainMmPerMmHg` | `5` | `mm/mmHg` | `design` | 无 | — |
| `interoception.palpitation.sympatheticThresholdMm` | `25` | `mm` | `design` | 无 | — |
| `interoception.palpitation.sympatheticGain` | `1.2` | `1` | `design` | 无 | — |
| `interoception.stress.sympatheticWeight` | `0.9` | `1` | `design` | 无 | — |
| `interoception.sweatDamp.halfTimeMin` | `5` | `min` | `design` | 无 | — |
| `interoception.sweatDamp.referenceEvapRateMlMin` | `4.5` | `mL/min` | `design` | `weightKg / 75` | — |
| `interoception.muscleFatigue.halfTimeMin` | `30` | `min` | `design` | 无 | — |
| `interoception.muscleFatigue.exerciseGainMmPerMin` | `2.1` | `mm/min` | `design` | 无 | — |
| `interoception.muscleFatigue.depletionWeight` | `0.5` | `1` | `design` | 无 | — |
| `interoception.muscleFatigue.enduranceRelief` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `interoception.muscleFatigue.recoveryDebtProlongation` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `interoception.sleepiness.melatoninWeight` | `0.4` | `1` | `design` | 无 | — |
| `interoception.sleepiness.pressureWeight` | `0.8` | `1` | `design` | 无 | — |
| `interoception.sleepiness.inertiaWeight` | `0.6` | `1` | `design` | 无 | — |
| `interoception.sleepiness.sympatheticSuppressionWeight` | `0.55` | `1` | `design` | 无 | — |
| `interoception.sleepiness.exerciseSuppressionGain` | `25` | `mm` | `design` | 无 | — |
| `interoception.sleepiness.arousalSuppressionWeight` | `0.25` | `1` | `design` | 无 | — |
| `interoception.sleepiness.cortisolSuppressionGain` | `15` | `mm` | `design` | 无 | — |
| `interoception.libido.maleMaxMm` | `56.25` | `mm` | `design` | 无 | — |
| `interoception.libido.maleHalfSaturationRelative` | `0.5` | `1` | `design` | 无 | 只登记；无读取，不作有效覆盖。 |
| `interoception.libido.maleHillCoefficient` | `3` | `1` | `design` | 无 | 只登记；无读取，不作有效覆盖。 |
| `interoception.libido.sleepinessOnsetMm` | `55` | `mm` | `design` | 无 | — |
| `interoception.libido.sleepinessPenaltyGain` | `0.25` | `mm/mm` | `design` | 无 | — |
| `interoception.libido.ovarianEstradiolLagHalfTimeHours` | `24` | `h` | `design` | 无 | 只登记；无读取，不作有效覆盖。 |
| `interoception.libido.ovarianProgesteroneLagHalfTimeHours` | `18` | `h` | `design` | 无 | 只登记；无读取，不作有效覆盖。 |
| `interoception.hunger.leptinSuppressionGain` | `0` | `mm/1` | `design` | 无 | — |
| `interoception.fullness.leptinGain` | `0` | `mm/1` | `design` | 无 | — |
| `interoception.delayedSatiety.gainMm` | `0` | `mm` | `design` | 无 | — |
| `interoception.delayedSatiety.referenceExposureKcalPerMin` | `8` | `kcal/min` | `design` | 无 | — |
| `interoception.delayedSatiety.attackHalfTimeMin` | `30` | `min` | `design` | 无 | — |
| `interoception.delayedSatiety.releaseHalfTimeMin` | `90` | `min` | `design` | 无 | — |
| `interoception.delayedSatiety.fullnessGain` | `0` | `mm/mm` | `design` | 无 | — |
| `interoception.mealTermination.onsetMm` | `30` | `mm` | `design` | 无 | — |
| `interoception.mealTermination.gain` | `1` | `mm/mm` | `design` | 无 | — |
| `interoception.energyTone.baselineMm` | `50` | `mm` | `design` | 无 | — |
| `interoception.energyTone.leptinGain` | `0` | `mm/1` | `design` | 无 | — |
| `interoception.thermalSeeking.coldOnsetMm` | `20` | `mm` | `design` | 无 | — |
| `interoception.thermalSeeking.coldGain` | `1` | `mm/mm` | `design` | 无 | — |
| `interoception.thermalSeeking.heatOnsetMm` | `20` | `mm` | `design` | 无 | — |
| `interoception.thermalSeeking.heatGain` | `1` | `mm/mm` | `design` | 无 | — |
| `interoception.stress.cortisolReferenceNmolL` | `180` | `nmol/L` | `design` | 无 | — |
| `interoception.stress.cortisolGainMmPerRatio` | `50` | `mm/1` | `design` | 无 | — |
| `interoception.pain.inflammatoryMaxMm` | `40` | `mm` | `design` | 无 | — |
| `interoception.pain.uterineCrampGain` | `1` | `1` | `design` | 无 | — |
| `interoception.pain.bowelDiscomfortGain` | `1` | `1` | `design` | 无 | — |

</details>

<details>
<summary>notify.parameters.json</summary>

参数文件：[`notify.parameters.json`](notify.parameters.json)。入口及清单：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`sleep.ts`](sleep.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`autonomic.ts`](autonomic.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`reward.ts`](reward.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`notify.ts`](notify.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`wake-evaluation.ts`](wake-evaluation.ts)、[`notify-policy.ts`](notify-policy.ts)。

通知策略，不是生理阈值；普通通知、睡眠阈值和紧急路径不同，NSFW 信号另受 `nsfw` 门控。

共享脚本各入口消费的键不完全相同，以逐行标出的消费入口为准。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `brainNotify.hunger.marked` | `65` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.hunger.strong` | `85` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.fullness.marked` | `65` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.fullness.strong` | `85` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.urinary.marked` | `65` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.urinary.strong` | `85` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.thirst.marked` | `65` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.thirst.strong` | `85` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.default.marked` | `65` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.default.strong` | `85` | `mm` | `policy` | 无 | 读取：`wake-evaluation.ts`、`notify-policy.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `brainNotify.resetBelow` | `40` | `mm` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.baseIntervalMin` | `20` | `min` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.maxIntervalMin` | `240` | `min` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.urgentBaseIntervalMin` | `5` | `min` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.urgentMaxIntervalMin` | `60` | `min` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.wakeAtLevel` | `3` | `1` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |
| `brainNotify.sleepImportantThresholdMm` | `92` | `mm` | `policy` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `brainNotify.deepSleepImportantThresholdMm` | `95` | `mm` | `policy` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `brainNotify.maxTrackedSessions` | `32` | `1` | `policy` | 无 | 读取：`notify-policy.ts`。消费入口：[`notify.ts`](notify.ts)。 |

</details>

<details>
<summary>pituitary.parameters.json</summary>

参数文件：[`pituitary.parameters.json`](pituitary.parameters.json)。入口及清单：[`pituitary.ts`](pituitary.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`pituitary.ts`](pituitary.ts)。

普通轴仍运行；哺乳/性反应相关的 PRL、催产素调节支路受 `nsfw` 门控。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `pituitary.tshFeedbackGain` | `1` | `1` | `design` | 无 | — |
| `pituitary.tshHalfTimeMin` | `53.9` | `min` | `prior` | 无 | — |
| `pituitary.acthBasalPgMl` | `12` | `pg/mL` | `design` | 无 | — |
| `pituitary.acthFeedbackGain` | `1` | `1` | `design` | 无 | — |
| `pituitary.acthHalfTimeMin` | `20` | `min` | `prior` | 无 | — |
| `pituitary.prolactinBasalNgMl` | `8` | `ng/mL` | `design` | 无 | — |
| `pituitary.prolactinCircadianAmplitudeNgMl` | `2.1` | `ng/mL` | `prior` | 无 | — |
| `pituitary.prolactinSleepBoostNgMl` | `6` | `ng/mL` | `design` | 无 | — |
| `pituitary.prolactinSucklingGainNgMl` | `82` | `ng/mL` | `design` | 无 | — |
| `pituitary.prolactinOrgasmBoostNgMl` | `14` | `ng/mL` | `design` | 无 | — |
| `pituitary.prolactinHalfTimeMin` | `34.6` | `min` | `design` | 无 | — |
| `pituitary.oxytocinBasalPgMl` | `2` | `pg/mL` | `design` | 无 | — |
| `pituitary.oxytocinSucklingBoostPgMl` | `14` | `pg/mL` | `design` | 无 | — |
| `pituitary.oxytocinArousalGainPgMl` | `6` | `pg/mL` | `design` | 无 | — |
| `pituitary.oxytocinOrgasmBoostPgMl` | `22` | `pg/mL` | `design` | 无 | — |
| `pituitary.oxytocinHalfTimeMin` | `3.8` | `min` | `design` | 无 | — |

</details>

<details>
<summary>reward.parameters.json</summary>

参数文件：[`reward.parameters.json`](reward.parameters.json)。入口及清单：[`reward.ts`](reward.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`reward.ts`](reward.ts)。

一般奖赏仍运行，性相关信号路径受 `nsfw` 门控。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `reward.basalWantingMm` | `25` | `mm` | `design` | 无 | — |
| `reward.basalHedonicMm` | `15` | `mm` | `design` | 无 | — |
| `reward.sexWantingGain` | `0.5` | `1` | `design` | 无 | — |
| `reward.ghrelinWantingGainMm` | `18` | `mm` | `design` | 无 | — |
| `reward.orgasmHedonicBoostMm` | `68` | `mm` | `design` | 无 | — |
| `reward.orgasmSatietyBoostMm` | `78` | `mm` | `design` | 无 | — |
| `reward.exerciseHedonicGainMm` | `32` | `mm` | `design` | 无 | — |
| `reward.mealHedonicGainMm` | `18` | `mm` | `design` | 无 | — |
| `reward.mealSatietyGainMm` | `28` | `mm` | `design` | 无 | — |
| `reward.oxytocinHedonicGainMmPerPgMl` | `1.2` | `mm/(pg/mL)` | `design` | 无 | — |
| `reward.stressSuppressionGain` | `0.35` | `1` | `design` | 无 | — |
| `reward.wantingHalfTimeMin` | `8` | `min` | `design` | 无 | — |
| `reward.hedonicHalfTimeMin` | `25` | `min` | `design` | 无 | — |
| `reward.satietyHalfTimeMin` | `40` | `min` | `design` | 无 | — |
| `reward.cravingOnsetHungerMm` | `60` | `mm` | `policy` | 无 | — |
| `reward.cravingResetHungerMm` | `52` | `mm` | `policy` | 无 | — |
| `reward.cravingMinHungryDurationMin` | `30` | `min` | `policy` | 无 | — |
| `reward.cravingMaxSatietyMm` | `20` | `mm` | `policy` | 无 | — |
| `reward.cravingMaxDuodenumExposure` | `1` | `kcal/min` | `policy` | 无 | — |
| `reward.cravingReliefIntakeKcal` | `30` | `kcal` | `policy` | 无 | — |
| `reward.cravingDurationMin` | `45` | `min` | `policy` | 无 | — |
| `reward.cravingCooldownMin` | `180` | `min` | `policy` | 无 | — |
| `reward.cravingBaseIntensityMm` | `68` | `mm` | `policy` | 无 | — |
| `reward.cravingPeakIntensityMm` | `78` | `mm` | `policy` | 无 | — |
| `reward.cravingFavoriteWeight` | `4` | `1` | `policy` | 无 | — |
| `reward.cravingFamiliarWeight` | `2.5` | `1` | `policy` | 无 | — |
| `reward.leptinMealSatietyGainMm` | `0` | `mm/1` | `design` | 无 | — |
| `reward.leptinMealHedonicSuppressionGainMm` | `0` | `mm/1` | `design` | 无 | — |

</details>

<details>
<summary>sleep.parameters.json</summary>

参数文件：[`sleep.parameters.json`](sleep.parameters.json)。入口及清单：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`sleep.ts`](sleep.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`autonomic.ts`](autonomic.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`reward.ts`](reward.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`notify.ts`](notify.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`wake-evaluation.ts`](wake-evaluation.ts)、[`sleep.ts`](sleep.ts)。

共享脚本各入口消费的键不完全相同，以逐行标出的消费入口为准。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `sleep.wakePressureRateMmMin` | `0.08` | `mm/min` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.sleepRecoveryHalfTimeMin` | `150` | `min` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.naturalWakePressureThresholdMm` | `10` | `mm` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.naturalWakeMinDurationMin` | `360` | `min` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.naturalWakeMelatoninCeilingRelative` | `1.45` | `1` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.fullRestNaturalWakePressureMm` | `4` | `mm` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.fullRestNaturalWakeMinDurationMin` | `420` | `min` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.cyclePeriodMin` | `90` | `min` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.earlyDeepWindowMin` | `240` | `min` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.deepStageMaxPressureThresholdMm` | `40` | `mm` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.lightPreFraction` | `0.15` | `1` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.highDeepFraction` | `0.45` | `1` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.lowDeepFraction` | `0.2` | `1` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.dyspneaCrisisMm` | `90` | `mm` | `policy` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.severeHypotensionSbpMmHg` | `78` | `mmHg` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.highSympatheticLightOnlyThresholdMm` | `35` | `mm` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.deepRecoveryMultiplier` | `1.3` | `1` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.remRecoveryMultiplier` | `0.9` | `1` | `design` | 无 | 读取：`wake-evaluation.ts`。消费入口：[`hypothalamus-endocrine.ts`](hypothalamus-endocrine.ts)、[`sleep.ts`](sleep.ts)、[`autonomic.ts`](autonomic.ts)、[`reward.ts`](reward.ts)、[`notify.ts`](notify.ts)。 |
| `sleep.inertiaNaturalWakeMm` | `15` | `mm` | `design` | 无 | 读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |
| `sleep.inertiaLightWakeMm` | `40` | `mm` | `design` | 无 | 读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |
| `sleep.inertiaDeepWakeMm` | `65` | `mm` | `design` | 无 | 读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |
| `sleep.inertiaStartleWakeMm` | `25` | `mm` | `design` | 无 | 读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |
| `sleep.inertiaHalfTimeMin` | `20` | `min` | `design` | 无 | 读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |
| `sleep.thermalOnsetDpgGainMmPerC` | `null` | `mm/°C` | `unset` | 无 | 未设值，不是 0。读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |
| `sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC` | `null` | `mm/(kcal/(min·°C))` | `unset` | 无 | 未设值，不是 0。读取：`sleep.ts`。消费入口：[`sleep.ts`](sleep.ts)。 |

</details>

<details>
<summary>thermoregulation.parameters.json</summary>

参数文件：[`thermoregulation.parameters.json`](thermoregulation.parameters.json)。入口及清单：[`thermoregulation.ts`](thermoregulation.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`thermoregulation.ts`](thermoregulation.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `thermoregulation.setpointC` | `37` | `°C` | `design` | 无 | — |
| `thermoregulation.normalCoreMinC` | `null` | `°C` | `unset` | 无 | 经清单预设或存档覆盖进入 `io.getThermalProfile()`；缺省取本体基线。未设值，不是 0。 |
| `thermoregulation.normalCoreMaxC` | `null` | `°C` | `unset` | 无 | 经清单预设或存档覆盖进入 `io.getThermalProfile()`；缺省取本体基线。未设值，不是 0。 |
| `thermoregulation.ambientComfortMinC` | `null` | `°C` | `unset` | 无 | 经清单预设或存档覆盖进入 `io.getThermalProfile()`；与上界成对生效，缺省未知。未设值，不是 0。 |
| `thermoregulation.ambientComfortMaxC` | `null` | `°C` | `unset` | 无 | 经清单预设或存档覆盖进入 `io.getThermalProfile()`；与下界成对生效，缺省未知。未设值，不是 0。 |
| `thermoregulation.heatCapacityKcalPerC` | `60` | `kcal/°C` | `design` | `weightKg / 75` | — |
| `thermoregulation.metabolicFactor` | `0.005` | `kcal/mL` | `design` | 无 | — |
| `thermoregulation.shiveringGain` | `2` | `kcal/(min·°C)` | `design` | `weightKg / 75` | — |
| `thermoregulation.lossGain` | `0.104167` | `kcal/(min·°C)` | `design` | `weightKg / 75` | — |
| `thermoregulation.evaporationKcalPerMl` | `0.58` | `kcal/mL` | `design` | 无 | — |
| `thermoregulation.evaporationReferenceTemperatureC` | `32` | `°C` | `design` | 无 | — |
| `thermoregulation.evaporationConductanceMlMinPerKpa` | `3` | `mL/(min·kPa)` | `design` | `weightKg / 75` | — |
| `thermoregulation.circadianAmplitudeC` | `0.25` | `°C` | `design` | 无 | — |
| `thermoregulation.circadianPeakHour` | `17` | `h` | `design` | 无 | — |
| `thermoregulation.sleepSetpointOffsetC` | `0.2` | `°C` | `design` | 无 | — |
| `thermoregulation.vasodilationGain` | `0.5` | `kcal/(min·°C)` | `design` | `weightKg / 75` | — |
| `thermoregulation.maxVasodilationKcalMin` | `0.55` | `kcal/min` | `design` | `weightKg / 75` | — |
| `thermoregulation.sensationGainMmPerC` | `15` | `mm/°C` | `design` | 无 | — |
| `thermoregulation.bareSurfaceResistanceM2KW` | `0.13` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.tissueResistanceM2KW` | `0.06` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.extremityTissueResistanceWarmM2KW` | `0.05` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.extremityTissueResistanceColdM2KW` | `0.22` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.extremityVasomotorAirMinC` | `15` | `°C` | `design` | 无 | — |
| `thermoregulation.extremityVasomotorAirMaxC` | `28` | `°C` | `design` | 无 | — |
| `thermoregulation.windGainPerMs` | `0.15` | `1/(m/s)` | `design` | 无 | — |
| `thermoregulation.wind10mToLocalFactor` | `0.6` | `1` | `design` | 无 | — |
| `thermoregulation.shelteredWindMultiplier` | `0.25` | `1` | `design` | 无 | — |
| `thermoregulation.solarProjectedAreaFraction` | `0.25` | `1` | `design` | 无 | — |
| `thermoregulation.solarAbsorptanceBare` | `0.65` | `1` | `design` | 无 | — |
| `thermoregulation.solarClothingTransmittance` | `0.35` | `1` | `design` | 无 | — |
| `thermoregulation.solarRegionalHeatingCPerWm2` | `0.004` | `°C/(W/m²)` | `design` | 无 | — |
| `thermoregulation.wetRetentionAtSaturation` | `0.4` | `1` | `design` | 无 | — |
| `thermoregulation.garmentWetnessSaturationGPerM2` | `100` | `g/m²` | `design` | 无 | — |
| `thermoregulation.skinWaterSaturationG` | `5` | `g` | `design` | 无 | — |
| `thermoregulation.wetSkinEvapCoolingMaxC` | `2` | `°C` | `design` | 无 | — |
| `thermoregulation.vpdReferenceKpa` | `2` | `kPa` | `design` | 无 | — |
| `thermoregulation.zone.chest.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.chest.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.chest.tauMin` | `20` | `min` | `design` | 无 | — |
| `thermoregulation.zone.chest.sensitivity` | `1.2` | `1` | `design` | 无 | — |
| `thermoregulation.zone.abdomen.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.abdomen.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.abdomen.tauMin` | `20` | `min` | `design` | 无 | — |
| `thermoregulation.zone.abdomen.sensitivity` | `1.4` | `1` | `design` | 无 | — |
| `thermoregulation.zone.upperBack.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.upperBack.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.upperBack.tauMin` | `20` | `min` | `design` | 无 | — |
| `thermoregulation.zone.upperBack.sensitivity` | `1.1` | `1` | `design` | 无 | — |
| `thermoregulation.zone.lowerBack.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.lowerBack.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.lowerBack.tauMin` | `20` | `min` | `design` | 无 | — |
| `thermoregulation.zone.lowerBack.sensitivity` | `1.1` | `1` | `design` | 无 | — |
| `thermoregulation.zone.shouldersArms.neutralC` | `33` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.shouldersArms.bandHalfC` | `1.5` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.shouldersArms.tauMin` | `15` | `min` | `design` | 无 | — |
| `thermoregulation.zone.shouldersArms.sensitivity` | `0.9` | `1` | `design` | 无 | — |
| `thermoregulation.zone.hipsThighs.neutralC` | `33` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.hipsThighs.bandHalfC` | `1.5` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.hipsThighs.tauMin` | `18` | `min` | `design` | 无 | — |
| `thermoregulation.zone.hipsThighs.sensitivity` | `1` | `1` | `design` | 无 | — |
| `thermoregulation.zone.lowerLegs.neutralC` | `32` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.lowerLegs.bandHalfC` | `1.5` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.lowerLegs.tauMin` | `12` | `min` | `design` | 无 | — |
| `thermoregulation.zone.lowerLegs.sensitivity` | `0.9` | `1` | `design` | 无 | — |
| `thermoregulation.zone.head.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.head.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.head.tauMin` | `10` | `min` | `design` | 无 | — |
| `thermoregulation.zone.head.sensitivity` | `1.3` | `1` | `design` | 无 | — |
| `thermoregulation.zone.hands.neutralC` | `31` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.hands.bandHalfC` | `2.5` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.hands.tauMin` | `8` | `min` | `design` | 无 | — |
| `thermoregulation.zone.hands.sensitivity` | `1.1` | `1` | `design` | 无 | — |
| `thermoregulation.zone.feet.neutralC` | `30` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.feet.bandHalfC` | `2.5` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.feet.tauMin` | `12` | `min` | `design` | 无 | — |
| `thermoregulation.zone.feet.sensitivity` | `1` | `1` | `design` | 无 | — |
| `thermoregulation.garmentResistance.cotton_tshirt_raccuglia2018` | `0.015` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.polyester_sport_shirt_raccuglia2018` | `0.015` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.blend_tshirt_uncalibrated` | `0.015` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.jacket_design` | `0.065` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.blend_long_sleeve_uncalibrated` | `0.03` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.hoodie_uncalibrated` | `0.045` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.denim_jeans_uncalibrated` | `0.04` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.athletic_shorts_uncalibrated` | `0.012` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.blouse_shirt_uncalibrated` | `0.015` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.knit_cardigan_uncalibrated` | `0.035` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.aline_skirt_uncalibrated` | `0.015` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.one_piece_dress_uncalibrated` | `0.025` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.tights_uncalibrated` | `0.01` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.nightgown_uncalibrated` | `0.02` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.underwear_top_design` | `0.005` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.underwear_bottom_design` | `0.005` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.bodystocking_footed_thin_design` | `0.02` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.tights_fleece_design` | `0.045` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.bikini_top_design` | `0.004` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.bikini_bottom_design` | `0.004` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.swimsuit_sport_onepiece_design` | `0.01` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.swimsuit_skirt_onepiece_design` | `0.012` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.sun_shirt_design` | `0.015` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.maid_dress_design` | `0.03` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.apron_design` | `0.008` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.hairband_design` | `null` | `m²·K/W` | `unset` | 无 | 未设值，不是 0。 |
| `thermoregulation.garmentResistance.short_socks_design` | `0.01` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.garmentResistance.shoes_design` | `0.02` | `m²·K/W` | `design` | 无 | — |
| `thermoregulation.zone.face.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.face.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.face.tauMin` | `9` | `min` | `design` | 无 | — |
| `thermoregulation.zone.face.sensitivity` | `1.45` | `1` | `design` | 无 | — |
| `thermoregulation.zone.neck.neutralC` | `34` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.neck.bandHalfC` | `1` | `°C` | `design` | 无 | — |
| `thermoregulation.zone.neck.tauMin` | `12` | `min` | `design` | 无 | — |
| `thermoregulation.zone.neck.sensitivity` | `1.4` | `1` | `design` | 无 | — |
| `thermoregulation.lutealSetpointOffsetMaxC` | `0.3` | `°C` | `prior` | 无 | — |
| `thermoregulation.lutealProgesteroneFloorNmolL` | `2` | `nmol/L` | `design` | 无 | — |
| `thermoregulation.lutealProgesteroneCeilingNmolL` | `20` | `nmol/L` | `design` | 无 | — |

</details>

<details>
<summary>blood.parameters.json（共享）</summary>

参数文件：[`blood.parameters.json`](../../human-compartments/blood/blood.parameters.json)。入口及清单：[`hypothalamus-adh.ts`](hypothalamus-adh.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`hypothalamus-adh.ts`](hypothalamus-adh.ts)。

直接读取覆盖的脚本不加载此参数文件；未覆盖时用其代码内的基线或缺省路径。下表基础默认仍来自原参数 JSON。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `blood.referenceBloodVolumeMl` | `5000` | `mL` | `design` | `weightKg / 75` | 含直接覆盖读取。 |

</details>

<details>
<summary>water.parameters.json（共享）</summary>

参数文件：[`water.parameters.json`](../../human-compartments/body-water/water.parameters.json)。入口及清单：[`hypothalamus-thirst.ts`](hypothalamus-thirst.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`hypothalamus-thirst.ts`](hypothalamus-thirst.ts)。

普通与女性的入口使用同一 core 和同一份参数；女性清单追加月经与乳汁水出口。

直接读取覆盖的脚本不加载此参数文件；未覆盖时用其代码内的基线或缺省路径。下表基础默认仍来自原参数 JSON。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `bodyFluid.referenceVolumeMl` | `30000` | `mL` | `design` | `weightKg / 75` | 含直接覆盖读取。 |
| `bodyFluid.deficitScaleMl` | `500` | `mL` | `design` | `weightKg / 75` | 含直接覆盖读取。 |

</details>

<details>
<summary>oxygen.parameters.json（共享）</summary>

参数文件：[`oxygen.parameters.json`](../../human-compartments/blood-oxygen/oxygen.parameters.json)。入口及清单：[`thermoregulation.ts`](thermoregulation.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`thermoregulation.ts`](thermoregulation.ts)。

直接读取覆盖的脚本不加载此参数文件；未覆盖时用其代码内的基线或缺省路径。下表基础默认仍来自原参数 JSON。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `bloodOxygen.basalMlMin` | `250` | `mL/min` | `design` | `weightKg / 75` | 含直接覆盖读取。 |

</details>

<details>
<summary>clothing.parameters.json（共享）</summary>

参数文件：[`clothing.parameters.json`](../../body-inputs/clothing.parameters.json)。入口及清单：[`thermoregulation.ts`](thermoregulation.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`clothing.ts`](../../body-inputs/clothing.ts)。

只有存档 `wornLayerIds` 里穿戴的层参与蒸发透过率乘积（干热阻已统一收口至 `thermoregulation.garmentResistance.*`）；`wear_layer` / `remove_layer` / `wardrobe` 动作改穿戴状态，未穿戴层不参与热交换。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `clothing.tshirt.evaporationMultiplier` | `0.8` | `1` | `design` | 无 | — |
| `clothing.jacket.evaporationMultiplier` | `0.45` | `1` | `design` | 无 | — |
| `clothing.exposure.sebumGPerM2Min` | `0.001` | `g/(m²·min)` | `design` | 无 | — |
| `clothing.exposure.flakesGPerM2Min` | `0.0005` | `g/(m²·min)` | `design` | 无 | — |
| `clothing.exposure.skinContactFraction` | `0.3` | `1` | `design` | 无 | — |
| `clothing.exposure.dustGPerM2Min` | `0.0002` | `g/(m²·min)` | `design` | 无 | — |
| `clothing.exposure.dustShelteredMultiplier` | `0.2` | `1` | `design` | 无 | — |
| `clothing.exposure.sweatResidueFraction` | `0.01` | `1` | `design` | 无 | — |
| `clothing.exposure.rinseWetMultiplier` | `0.1` | `1` | `design` | 无 | — |
| `clothing.exposure.wetHalfG` | `5` | `g` | `design` | 无 | — |
| `clothing.exposure.sebumOdorWeight` | `1` | `1` | `design` | 无 | — |
| `clothing.exposure.flakesOdorWeight` | `0.3` | `1` | `design` | 无 | — |
| `clothing.exposure.odorHalfIntegralGMin` | `90` | `g·min` | `design` | 无 | — |
| `clothing.exposure.soiledThresholdG` | `0.15` | `g` | `design` | 无 | — |
| `clothing.wearAdaptationMin` | `5` | `min` | `design` | 无 | — |
| `clothing.wearCueCooldownMin` | `20` | `min` | `policy` | 无 | — |
| `clothing.drying.wind10mToLocalFactor` | `0.6` | `1` | `design` | 无 | — |
| `clothing.drying.shelteredWindMultiplier` | `0.25` | `1` | `design` | 无 | — |
| `clothing.drying.windGainPerMs` | `0.2` | `1/(m/s)` | `design` | 无 | — |
| `clothing.drying.maxWindMultiplier` | `2.5` | `1` | `design` | 无 | — |

</details>

<!-- organ-parameters:end -->

## 1. 脚本与部位

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `interoception.ts` | `interoception` | `hunger`、`fullness`、`delayedSatietyMm`、`mealTerminationDriveMm`、`energyToneMm`、`thirst`、`volumeThirstMm`、`osmoticThirstMm`、`volumeThirstMarked`、`oralThirstReliefMm`、`oralThirstReliefActive`、`urinaryUrgency`、`discomfort`、`sexualArousalMm`、`dyspneaMm`、`stressMm`、`acuteStressMm`、`slowStressMm`、`sleepinessMm`、`dryMouthMm`、`libidoMm`、`bowelUrgencyMm`、`heatMm`、`coldMm`、`warmthSeekingMm`、`coolingSeekingMm`、`hypocalcemiaMm`、`hypercalcemiaMm`、`hypoglycemiaMm`、`palpitationMm`、`sweatDampMm`、`muscleFatigueMm`、`uterineCrampMm`、`mammaryFullnessMm`、`hedonicCalmMm`、`painMm`；持久化 `muscleFatigueAcuteMm` / `oralThirstReliefFraction`，随口渴提交 `thirstProjectionAtSimulatedSeconds`；可选 `sensations` | 自身上一轮 `delayedSatietyMm` / `sweatDampMm` / `muscleFatigueAcuteMm` / `oralThirstReliefFraction`；轮初 `stomach.deliveredWaterMl` / `lastIntakeAt`、`stomachSensory.mechanical`、`stomachGhrelin.relativeConcentration`、`duodenum.nutrientExposure`（M50 肠促胰素与 M95 延迟饱腹/停餐驱动共用）、`hypothalamusThirst.thirst`、`hypothalamusThirst.osmoticComponentMm` / `volumeComponentMm`（M97 仅份额拆分，缺失/非法/负按 0）、`bladder.volumeMl`、`uterus.crampMm`、`mammaryGlands.fullnessMm`、`esophagus.chokingMm`、`colon`（含可选 `discomfortMm` 轮初软读）、`sexualResponse.arousalMm`/`afterglowMm`、`bloodOxygen.oxygenDeficit`、`adrenal.cortisolNmolL`、`autonomic.sympatheticMm`、`pineal.melatoninRelative`、`sleep`、`salivaryGlands.mouthMoistureMm`、`testes.testosteroneRelative`、`ovaries.estradiolPmolL`/`progesteroneNmolL`、`pituitary.prolactinNgMl`、`reward.wantingMm`/`hedonicMm`/`satietyMm`、`thermoregulation.coreTemperatureC`/`setpointC`、已发布 `thermoregulation.feverSetpointOffsetC`/`lutealSetpointOffsetC` 与 `feverDrive.pyrogenicDrive`（仅 `readPublished`，禁止直读 `feverDrive`）、`bloodCalcium.mgDl`、`glucose.concentrationMgDl`、`heart.heartRatePerMin`、`blood.systolicMmHg`、`physicalActivity`、`skin.sweatVolumeMl`、`muscleHead`/`muscleTrunk`/`muscleLimbs.glycogenG`、可选轮初 `muscleCondition.enduranceIndex` / `recoveryDebt`（缺席或非法按 1 / 0）、可选轮初 `energyBalance.leptinRelative`（缺席/null/非法按无调制）、他部位 `discomfortMm` / `sensations`；`getNsfwSexualSetting()` / `getNsfwLactationSetting()`、`io.dt` | `interoception.parameters.json` |
| `notify.ts` | `brainNotify` | `lastSessionId`、`sessions`（含双轨时间戳/退避步数、`lastInvoluntaryVoidedMl`、`lastOrgasmAtSimMin`、`levels`、`sensations`、`sensationLevels`、`wasSleeping`、`sleepBacklog`） | `interoception`（4 核 + 15 扩展 + 可选 `sensations`）、轮初 `bladder.voidedMl`/`involuntaryVoidedMl`、`colon.defecatedG`、`sleep.sleeping`、`blood.systolicMmHg`、`uterus.crampMm`、`mammaryGlands.fullnessMm`/`ejectedMilkMl`/`lactating`、`sexualResponse.phase`/`lastOrgasmAtSimMin`；`io.actions`（`sessionId` 与缓解动作，含 `express_milk` / `breastfeed`）、`io.boundSessionId`、`io.suppressNotifications`、`io.simulatedSeconds`、`getNsfwSexualSetting()` | `notify.parameters.json` |
| `sleep.ts` | `sleep` | `sleeping`、`sleepPressureMm`、`sleepDurationMin`、`sleepStage`、`sleepInertiaMm`、`wakeEvent`、`sleepOnsetDriveMm` | 自己的轮初状态；轮初 `pineal.melatoninRelative`、`autonomic.sympatheticMm`、可选 `thermoregulation`（`regionalThermal` 的 hands/feet/chest 皮温与 `heatBalance.vasodilationConductanceKcalMinPerC`，仅热增益开启时参与调制）及危机/不适相关部位；`io.actions` 中的 `sleep` / `wake_up` / 主动唤醒动作；`io.dt` | `sleep.parameters.json` |
| `autonomic.ts` | `autonomic` | `sympatheticMm`、`parasympatheticMm`、`startleActive`、`posture` | 自己的轮初状态；`sleep`、`pineal`、`physicalActivity`、`glucose`、`bloodOxygen`、`blood`、`bodyFluid.plasmaVolumeMl`（仅 `baroreflexGainScale` 非 `null` 时；缺失按参考容量、非法抛错不写）、`thermoregulation`、`interoception`、`uterus`、`sexualResponse`（含 `afterglowMm` 与经共享 `evaluateSexualRelease`（[`lib/sexual-release.js`](../../../lib/sexual-release.js)）判定的释放）、`reward.hedonicMm`、`pituitary.oxytocinPgMl`、`ovaries`、`testes`、`io.actions`（含 `set_posture`）、`io.dt`、`io.simulatedSeconds`、`getNsfwSexualSetting()` | `autonomic.parameters.json` |
| `hypothalamus-adh.ts` | `hypothalamusAdh` | `relativeConcentration` | 轮初 `bodyFluid.plasmaOsmolalityMOsmKg` 与 `bodyFluid.plasmaVolumeMl`（新双驱动）；旧清单或 `plasmaOsmolalityMOsmKg` 缺失时回退读 `bodyFluid.waterDeficit` 与轮初 `blood.bloodVolumeMl`（可选）；`io.wallTimeMs`（昼夜钟点，缺失/non-finite 按关闭）；`io.dt`；不读 `sleep` | `hypothalamus-adh.parameters.json` |
| `hypothalamus-thirst.ts` | `hypothalamusThirst` | 慢驱动 `thirst`、原始加数 `osmoticComponentMm` / `volumeComponentMm`（未钳位非负；新分支分别写渗透项与容量项，旧分支写等效渗透项与容量 0，无亏缺写 0/0） | 轮初 `bodyFluid.plasmaOsmolalityMOsmKg` 与 `bodyFluid.plasmaVolumeMl`（新双驱动）；旧清单或 `plasmaOsmolalityMOsmKg` 缺失时回退读 `bodyFluid.waterVolumeMl`（缺失时读 `waterDeficit`） | `hypothalamus-thirst.parameters.json` |
| `thermoregulation.ts` | `thermoregulation` | `coreTemperatureC`、`setpointC`、`feverSetpointOffsetC`、`lutealSetpointOffsetC`、`effectiveSetpointC`、`heatBalance` | 轮初核心温、睡眠、氧耗、已付实汗、气候和衣层；本次运行已发布的 `feverDrive`；轮初 `ovaries.progesteroneNmolL`（可选部位）；`io.wallTimeMs`、`io.dt` | `thermoregulation.parameters.json` |
| `hypothalamus-endocrine.ts` | `hypothalamusEndocrine` | `trhRelative`、`crhRelative`、`carElapsedMin` | 自己的轮初状态；`thyroid`、`adrenal.cortisolNmolL`（除以 180 归一化）、`thermoregulation`、`glucose`、`physicalActivity`、`autonomic.sympatheticMm`、`sleep`（含 `carLatentMin` 10 min 潜伏起坡）、`reward.hedonicMm` 与 `pituitary.oxytocinPgMl`（非低血糖应激温和缓冲）；`io.wallTimeMs`、`io.dt` | `hypothalamus-endocrine.parameters.json` |
| `pituitary.ts` | `pituitary` | `tshRelative`、`acthPgMl`、`prolactinNgMl`、`oxytocinPgMl` | 自己的轮初状态；`hypothalamusEndocrine`、`thyroid`、`adrenal.cortisolNmolL`、`mammaryGlands.lactating` / `stimulationMin`（与 `milkMl` 解耦）、`sleep`、`sexualResponse`、`io.actions`、`io.dt`、`io.wallTimeMs`、`io.simulatedSeconds` | `pituitary.parameters.json` |
| `reward.ts` | `reward` | `wantingMm`、`hedonicMm`、`satietyMm` | 自己的轮初状态；`sexualResponse`（经共享 `evaluateSexualRelease`（[`lib/sexual-release.js`](../../../lib/sexual-release.js)））、`ovaries`、`testes`、`pituitary`、`physicalActivity`、`duodenum`、`stomachGhrelin`、`adrenal.cortisolNmolL`、`interoception.discomfort`、`uterus.crampMm`、`sleep`、可选轮初 `energyBalance.leptinRelative`（缺席/null/非法按无调制）、`io.actions`、`io.dt`、`io.simulatedSeconds` | `reward.parameters.json` |

参数文件与脚本同目录，模块在 import 时经 `lib/parameters.js` 只读加载；参数是证据默认值，不做运行中热切换。

## 2. 字段与单位

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `hunger` | `mm` | 饥饿的 0–100 mm VAS 代理；M92 一期可加默认关闭的瘦素慢调制 `−hunger.leptinSuppressionGain × (L − 1)`；M95 延迟饱腹不回写 `hunger` |
| `fullness` | `mm` | 饱满的 0–100 mm VAS 代理；含机械感受、过充盈胀感（M49）、相对饥饿素、营养暴露、M92 默认关闭瘦素慢调制 `fullness.leptinGain × (L − 1)` 与 M95 可选延迟饱腹项 `delayedSatiety.fullnessGain × delayedSatietyMm`（默认 0） |
| `delayedSatietyMm` | `mm` | 延迟饱腹的 0–100 mm 工程代理；仅由轮初 `duodenum.nutrientExposure` 经 `delayedSatiety.gainMm`（默认 `0` 关闭）归一化目标，按 attack/release 半时一阶趋近与回落；不是 GLP-1/PYY/CCK 激素浓度、小肠 `incretinRelative` 或胃排空测量 |
| `mealTerminationDriveMm` | `mm` | 停餐驱动的 0–100 mm 工程代理；`clamp(max(0, delayedSatietyMm − mealTermination.onsetMm) × mealTermination.gain, 0, 100)`；仅供 `body_state` hunger 区零数字定性文案，不自动停餐、不入 `discomfort` 或通知 |
| `energyToneMm` | `mm` | 主观精力基调的 0–100 mm 工程代理（M76/M96 三期，`design`）；`clamp(energyTone.baselineMm + energyTone.leptinGain × (L − 1), 0, 100)`，`L` 为轮初可选 `energyBalance.leptinRelative`（缺失/null/非有限/负数按 `ΔL = 0`），默认基线 `50 mm`、增益 `0` 恒 50 中性；仅作 `body_state` metabolism 区越出 40–60 中性带时的零数字精力文案，不是能耗、血糖、睡眠或疲劳量表 |
| `thirst` | `mm` | 主观口渴的 0–100 mm 代理；用快速缓解比例减弱轮初 `hypothalamusThirst.thirst` 的慢驱动 |
| `oralThirstReliefFraction` | `1` | 持久化快缓解状态，范围 [0,1]；`null` 表示尚未初始化，不是缺水观测 |
| `thirstProjectionAtSimulatedSeconds` | `s` | 与主观口渴同轮写入的轮末仿真秒（`io.simulatedSeconds`）；初值 `null`，用于补算已知快缓解状态的时间缺口，以及 `body_state` 核对读数是否属于当前提交；只是提交戳与新鲜度锚点，不是未来吸收/解渴预测时间窗 |
| `volumeThirstMm` | `mm` | M97 派生体感读数（`design`）：`clamp(thirst × share, 0, 100)`，`share = clamp(volumeComponentMm / (osmoticComponentMm + volumeComponentMm), 0, 1)`（两分量缺失/非法/负按 0，总和 0 时 `share = 0`）；只拆分既有主观口渴 `thirst`，不加剧渴、不适或通知阈值；初值 `0`，旧档缺分量时按 0（份额 0） |
| `osmoticThirstMm` | `mm` | M97 派生体感读数（`design`）：`clamp(thirst − volumeThirstMm, 0, 100)`，含基线桶；与 `volumeThirstMm` 之和等于 `thirst`（浮点误差内）；初值 `0` |
| `volumeThirstMarked` | `1` | M97 布尔状态标记（`design`）：`volumeThirstMm > 0 && volumeThirstMm >= interoception.thirst.volumeMarkedMm && share >= interoception.thirst.volumeShareThreshold`；初值 `false`，只切换 `body_state` 与 `brainNotify` 既有口渴文案，不新增通道、动作或阈值；旧档缺字段为 `false` |
| `oralThirstReliefMm` | `mm` | M97 快缓解读数（`design`）：`clamp(slowThirstMm − thirst, 0, 100)`（`S − T = S·R`），初值 `0`；只是快缓解代理读出，不加进任何需求、不适或慢驱动 |
| `oralThirstReliefActive` | `1` | M97 布尔标记（`design`）：`R > 0 && oralThirstReliefMm >= interoception.thirst.oralReliefMarkedMm`；初值 `false`；仅当当前投影新鲜且焦点为单一 `thirst` 时切换 `body_state` 无 band 稳态句，不进入 `all` 摘要、不适或通知 |
| `urinaryUrgency` | `mm` | 尿意的 0–100 mm 代理；由轮初 `bladder.volumeMl` 归一化 |
| `discomfort` | `mm` | 不适的 0–100 mm 代理；七个感受（饥饿、饱满、口渴、尿意、子宫痉挛、乳腺胀奶、食管呛咳）超过 70 mm 舒适区后的强度取最大值 |
| `sexualArousalMm` | `mm` | 性反应周期的唤醒读数 0–100 mm；把 `sexualResponse.arousalMm` 原样钳位后读出，不是性欲、情绪或生殖器测量 |
| `libidoMm` | `mm` | 性欲的 0–100 mm 代理。由性激素基线（女性路径经一阶平滑滞后 E2/P4）、奖赏驱动、可选 DLC 上一轮发布的 `sexualDesire.cueDesireMm` 与饱足、催乳素、身体不适、应激及明显困倦的抑制共同决定。受 `nsfwSexual` 门控，适用范围为身体仿真。 |
| `ovarianEstradiolLaggedPmolL` | `pmol/L` | 持久化卵巢雌二醇（E2）一阶平滑滞后状态（默认半时 `24 h`，`design` 初始值，仅在加载 `ovaries` 且无 `testes` 时推进；未加载或男性路径为 `null`；旧存档缺失时以当前 `ovaries.estradiolPmolL` 初始化） |
| `ovarianProgesteroneLaggedNmolL` | `nmol/L` | 持久化卵巢孕酮（P4）一阶平滑滞后状态（默认半时 `18 h`，`design` 初始值，仅在加载 `ovaries` 且无 `testes` 时推进；未加载或男性路径为 `null`；旧存档缺失时以当前 `ovaries.progesteroneNmolL` 初始化） |
| `bowelUrgencyMm` | `mm` | 便意的 0–100 mm 代理；优先读 `colon.bowelUrgencyMm`，缺失或非有限时回落 `clamp(100 × colon.stoolG / 200, 0, 100)`，不是直肠压力、肛门直肠测压值或临床便意评分 |
| `dyspneaMm` | `mm` | 气促的 0–100 mm 代理；`clamp(100 × bloodOxygen.oxygenDeficit, 0, 100)`，不是呼吸困难量表、呼吸功或血气指标 |
| `stressMm` | `mm` | 压力的 0–100 mm 代理；M98 拆为快分量 `acuteStressMm` 与慢分量 `slowStressMm` 后取 `rawStressMm = max(acuteStressMm, slowStressMm)`，再受 `hedonicCalmMm × 0.2` 轻度缓冲（`clamp(rawStressMm − 0.2 × hedonicCalmMm, 0, 100)`）；默认参数下 `max` 与旧交感/皮质醇公式逐位等价，不是应激量表、皮质醇浓度或临床压力评估 |
| `acuteStressMm` | `mm` | M98 快应激分量 0–100 mm 代理（`design`）；`clamp(stressSympatheticWeight × clamp(finiteOr(autonomic.sympatheticMm, 0), 0, 100), 0, 100)`，默认权重 `0.9`；只经 `max` 进入 `rawStressMm`/`stressMm`，不进入 `discomfort`/通知；默认与旧交感项逐位等价，不是神经放电、情绪或应激量表 |
| `slowStressMm` | `mm` | M98 慢应激分量 0–100 mm 代理（`design`）；`clamp(cortisolGainMmPerRatio × (max(0, adrenal.cortisolNmolL) / cortisolReferenceNmolL − 1), 0, 100)`，缺失/非有限皮质醇按 0，默认 `50 mm/1` 与参考 `180 nmol/L`；只经 `max` 进入 `rawStressMm`/`stressMm`，不进入 `discomfort`/通知；默认与旧皮质醇项逐位等价，不是临床压力、游离皮质醇或 allostatic load 测量 |
| `sleepinessMm` | `mm` | 困倦的 0–100 mm 代理；未加载 `sleep` 时保留松果体公式；加载 `sleep` 时结合 `pineal.melatoninRelative`（Process C）、`sleep.sleepOnsetDriveMm`（缺失时回退 `sleep.sleepPressureMm`；默认两者相等）、`sleepInertiaMm` 与清醒期交感/上行唤醒拮抗（`sympatheticMm` / 运动 / 性唤起 / 高皮质醇），非实测睡眠量表 |
| `dryMouthMm` | `mm` | 口干的 0–100 mm 代理；`salivaryGlands.mouthMoistureMm` 有限时为 `clamp(100 − mouthMoistureMm, 0, 100)`，未加载、缺失或非有限时按 `0`；不是口干量表、口腔黏膜湿度、唾液渗透压或临床干燥症指标 |
| `heatMm` | `mm` | 越过轮初热阈值的 0–100 mm 工程代理；相对模式热阈值为 `max(体感参考点, 基础设定点) + 正常带上界偏置 + 发热增量 + 黄体增量`（两偏移各加一次；legacy 模式无带偏置、参照固定 `37`，见下文「个体冷热参考」） |
| `coldMm` | `mm` | 低于轮初冷阈值的 0–100 mm 工程代理；清醒用体感参考点、睡中用 `min(体感参考点, 基础设定点)`，相对模式各加正常带下界偏置，再加发热增量与黄体增量（各一次）。不是冷感觉量表或临床低体温分级 |
| `warmthSeekingMm` | `mm` | 冷寻求（添衣/趋暖）动机的 0–100 mm 工程代理（M76/M96 三期，`design`）；同轮在既有 `coldMm`（已含发热/黄体偏移与阈值）之后 `clamp(thermalSeeking.coldGain × max(0, coldMm − thermalSeeking.coldOnsetMm), 0, 100)`，默认 onset `20 mm`、gain `1`；不改 `coldMm`/`heatMm`、thermoregulation/核心温、衣物或气候，不写 `discomfort`/`sensations`/通知，不自动添衣或行为，仅作 `body_state` temperature 区零数字动机文案 |
| `coolingSeekingMm` | `mm` | 热寻求（降温/寻凉）动机的 0–100 mm 工程代理（M76/M96 三期，`design`）；同轮在既有 `heatMm` 之后 `clamp(thermalSeeking.heatGain × max(0, heatMm − thermalSeeking.heatOnsetMm), 0, 100)`，默认 onset `20 mm`、gain `1`；不改 `heatMm`/`coldMm`、thermoregulation/核心温、衣物或气候，不写 `discomfort`/`sensations`/通知，不自动减衣/调温或行为，仅作 `body_state` temperature 区零数字动机文案 |
| `hypocalcemiaMm` | `mm` | 低钙症状代理 0–100 mm；`clamp(50 × (9.5 − bloodCalcium.mgDl), 0, 100)`（未加载或非有限按 `9.5`，即 `0`），不是麻木/抽搐或临床低钙评分 |
| `hypercalcemiaMm` | `mm` | 高钙症状代理 0–100 mm；`clamp(50 × (bloodCalcium.mgDl − 9.5), 0, 100)`（未加载或非有限按 `9.5`，即 `0`），不是临床高钙评估 |
| `hypoglycemiaMm` | `mm` | 低血糖乏力心慌代理 0–100 mm；`glucose.concentrationMgDl` 有限时为 `clamp((75 − concentrationMgDl) × 4, 0, 100)`，未加载或非有限按 `0`；不是血糖测量或临床低血糖分级 |
| `palpitationMm` | `mm` | 心悸/低血压循环不适代理 0–100 mm；非中高强度运动时取静止心动过速与低收缩压最大值，中高强度运动中只取低血压项；不是心电监护或休克评分 |
| `sweatDampMm` | `mm` | 出汗潮湿黏腻代理 0–100 mm；将轮初 `skin.sweatVolumeMl` 折算汗率按体重缩放后的有效蒸发饱和参考 `referenceEvapRateMlMin`（4.5 mL/min）映射为 Gagge 皮肤湿润度稳态平衡目标，并与自身上一轮按 5 min 半衰期平滑趋近（无累积过冲） |
| `muscleFatigueMm` | `mm` | 肌肉疲乏代理 0–100 mm；急性负担加轮初肌糖原亏空贡献，钳位后不回灌；显式 `enduranceRelief`/`recoveryDebtProlongation` 非 `null` 时按轮初 `muscleCondition.enduranceIndex`/`recoveryDebt` 缩放加荷或延长有效半时（默认 `null` 保持旧公式） |
| `muscleFatigueAcuteMm` | `mm` | 持久化独立急性负担；运动加荷、默认按 30 min 半时恢复；显式门控参数非 `null` 时有效半时按 `muscleCondition.recoveryDebt` 延长。仅首次初始化或迁移尚未完成时为 `null` |
| `uterineCrampMm` | `mm` | 子宫痉挛/痛经暴露读数 0–100 mm；将轮初 `uterus.crampMm` 钳位暴露到 `interoception` 状态（同步仍进入 `discomfort` 第五路），未加载或非有限按 `0` |
| `mammaryFullnessMm` | `mm` | 乳腺胀满暴露读数 0–100 mm；受 `nsfwLactation` 开关门控（未配置时回退旧版 `nsfw`），开启时将轮初 `mammaryGlands.fullnessMm` 钳位暴露并进入 `discomfort` 第六路，未加载或关闭按 `0` |
| `hedonicCalmMm` | `mm` | 享乐松弛余韵代理 0–100 mm；结合 `reward.hedonicMm`（高出基线 15 mm 部分）、受 `nsfwSexual` 门控（未配置时回退旧版 `nsfw`）的 `sexualResponse.afterglowMm` 与原始压力扣减得到，并作用于 `stressMm` 轻度缓冲及清醒期轻度放松困倦微调；不进 `discomfort` 也不独立触发通知 |
| `painMm` | `mm` | M98 最小疼痛代理 0–100 mm（`design`）；`clamp(max(inflammatoryPainMm, crampPainMm, bowelPainMm), 0, 100)`，三源取最大值不求和：`inflammatoryPainMm = clamp(painInflammatoryMaxMm × pyrogenicDrive, 0, 100)`（`pyrogenicDrive` 只经 `io.readPublished('feverDrive')?.pyrogenicDrive` 读上一成功提交值，缺失/非有限按 0、禁止直读 `feverDrive`；默认上限 40 mm）、`crampPainMm = clamp(painUterineCrampGain × clamp(uterineCrampMm, 0, 100), 0, 100)`（默认 1）、`bowelPainMm = clamp(painBowelDiscomfortGain × clamp(finiteOr(colon.discomfortMm, 0), 0, 100), 0, 100)`（默认 1，`colon.discomfortMm` 为新增可选轮初软读，缺失/非有限按 0）；初值 0、旧档缺字段按 0；只供 `body_state` `pain` 焦点（别名 `ache`/`疼痛`/`痛`/`酸痛`；40/65/85 mm 分 mild/marked/strong，`< 40` 无 band，空匹配稳态句“身上没有明显的疼痛或酸痛。”）与 `all` 摘要零数字文案，不进入 `discomfort`、通知或任何自动行为；不是疼痛 VAS、痛觉传入/定位、临床痛经或镇痛效果 |

`interoception` 的 35 个 `mm` 体感读数及同刻度的急性负担状态**不是物理长度、神经放电、激素浓度、膀胱压力或逼尿肌张力**，也不是胃容积、直肠压力、残余尿诊断值、汗液测量、肌肉乳酸或离子钙测量。`delayedSatietyMm` 与 `mealTerminationDriveMm` 只是营养暴露读数上的延迟饱腹与停餐驱动工程代理，不建 GLP-1/PYY/CCK 激素池或胃排空，不是临床进食终止阈值或饱腹激素测量。`mm` 只沿用 100-mm 视觉模拟量表的刻度；把它们与胃内容量、血浆饥饿素、AVP pmol/L、膀胱 mL、粪便 g、压力、血气分压、皮质醇浓度、褪黑素浓度、血钙浓度、血糖浓度、心率/血压、汗量或口腔湿润度互换没有方法学依据。`discomfort` 是“当前最强的不适感受”代理，不是疼痛评分、情绪、疾病严重度或各感受总分；子宫痉挛只是 0–100 mm 的痛经代理，乳腺胀奶只是 0–100 mm 的胀奶代理，食管呛咳只是 0–100 mm 的风险代理，都不是痛觉、乳腺压力或临床呛咳测量。`fullness` 含过充盈胀感项（`stomachSensory.overfullnessMm`，M49），它只是大胃容量（约 1–3 L）的胀感工程代理，不是胃内压或疼痛。其中 `sexualArousalMm`、`libidoMm` 与 `afterglowMm` 受 `getNsfwSexualSetting()` 门控、`mammaryFullnessMm` 与 `discomfort` 内的乳腺胀奶贡献受 `getNsfwLactationSetting()` 门控（对应类别 `false` 时置 0，未配置时各自回退旧版 `nsfw`）；`esophagus.chokingMm` 只留在 `discomfort` 内，不单独输出字段，也不触发通知。

以下方程只用轮初快照；`delayedSatietyMm`、`oralThirstReliefFraction`、`sweatDampMm`、`muscleFatigueAcuteMm` 与 `ovarianEstradiolLaggedPmolL` / `ovarianProgesteroneLaggedNmolL` 从上一轮自身状态接续。`dtMin = io.dt / 60`，`dtHours = dtMin / 60`：

```text
S              = clamp(finiteOr(hypothalamusThirst.thirst, 0), 0, 100)  // 轮初慢驱动
U              = 本轮初所见上一轮实际交付的 stomach.deliveredWaterMl（mL；无新鲜记录为 0）
R_saved        = 已提交的 oralThirstReliefFraction（未初始化为 0）
gapMin         = (轮初仿真秒 − 合法且更早的提交戳) / 60；否则 0
R              = R_saved × 2^(−gapMin / 2)                        // 衰减到轮初才接收 U
R_next         = 2^(−dtMin / 2) × [1 − (1 − R) × 2^(−U / 20)]
thirst         = (1 − R_next) × S
O              = 轮初 hypothalamusThirst.osmoticComponentMm 有限且 >= 0 ? 读数 : 0
V              = 轮初 hypothalamusThirst.volumeComponentMm 有限且 >= 0 ? 读数 : 0
componentShare = O + V > 0 ? clamp(V / (O + V), 0, 1) : 0
volumeThirstMm = clamp(thirst × componentShare, 0, 100)
osmoticThirstMm = clamp(thirst − volumeThirstMm, 0, 100)
volumeThirstMarked = volumeThirstMm > 0 && volumeThirstMm >= volumeMarkedMm && componentShare >= volumeShareThreshold
oralThirstReliefMm = clamp(S − thirst, 0, 100)
oralThirstReliefActive = R_next > 0 && oralThirstReliefMm >= oralReliefMarkedMm
urinaryUrgency = clamp(100 mm × bladder.volumeMl / 410 mL, 0, 100)
uterineCrampMm = clamp(finiteOr(uterus.crampMm, 0), 0, 100) // 无子宫或缺失按 0
mammaryFullness = nsfwLactationEnabled ? clamp(finiteOr(mammaryGlands.fullnessMm, 0), 0, 100) : 0
esophagealChoking = clamp(finiteOr(esophagus.chokingMm, 0), 0, 100)  // 仅入 discomfort
bowelUrgencyMm = colon.bowelUrgencyMm 有限
  ? clamp(colon.bowelUrgencyMm, 0, 100)
  : clamp(100 × finiteOr(colon.stoolG, 0) / 200, 0, 100)    // 无结肠或均缺失按 0
sexualArousalMm = nsfwSexualEnabled ? clamp(finiteOr(sexualResponse.arousalMm, 0), 0, 100) : 0
afterglowMm     = nsfwSexualEnabled ? clamp(finiteOr(sexualResponse.afterglowMm, 0), 0, 100) : 0
# 女性卵巢平滑滞后（仅 ovaries 加载且无 testes；首次/旧存档 null 直接按轮初 E2/P4 初始化；半时 24 h / 18 h 为 design 初始值，非已验证人体固定值；方向边界见 SRC-RONEY-2013、SRC-JONES-2018，动物证据单列排除）：
laggedE2        = prevLaggedE2 === null || tHalfE2 <= 0 ? E2 : E2 + (prevLaggedE2 − E2) × 2^(−dtHours / tHalfE2)
laggedP4        = prevLaggedP4 === null || tHalfP4 <= 0 ? P4 : P4 + (prevLaggedP4 − P4) × 2^(−dtHours / tHalfP4)
endocrineLibidoMm = testes 已加载 ? (testes.testosteroneRelative > 0 ? clamp(maleMaxMm / (1 + (maleHalfSaturationRelative / testes.testosteroneRelative)^maleHillCoefficient), 0, 100) : 0)
                  : ovaries 已加载 ? clamp(20 + 48 × (max(0, laggedE2 − 120) / 700)^0.75 − 1.15 × max(0, laggedP4 − 4), 0, 100)
                  : 0
cueDesireMm     = finiteOr(io.readPublished('sexualDesire')?.cueDesireMm, 0)
sleepinessLibidoPenaltyMm = sleepinessPenaltyGain × max(0, sleepinessMm − sleepinessOnsetMm)
libidoMm        = nsfwSexualEnabled ? clamp(endocrineLibidoMm + 0.25 × max(0, reward.wantingMm − 25) + cueDesireMm − 0.45 × reward.satietyMm − 0.7 × max(0, prolactinNgMl − 15) − (0.5 × discomfort + 0.5 × hypoglycemiaMm + 0.35 × max(0, stressMm − 25) + sleepinessLibidoPenaltyMm), 0, 100) : 0
dyspneaMm       = clamp(100 × finiteOr(bloodOxygen.oxygenDeficit, 0), 0, 100)
sympatheticMm  = clamp(finiteOr(autonomic.sympatheticMm, 0), 0, 100)
cortisolSane   = adrenal.cortisolNmolL 有限 ? max(0, adrenal.cortisolNmolL) : 0
cortisolRel    = adrenal.cortisolNmolL 有限 ? max(0, adrenal.cortisolNmolL) / 180 : 0
acuteStressMm  = clamp(stressSympatheticWeight × sympatheticMm, 0, 100)
slowStressMm   = clamp(stressCortisolGainMmPerRatio × (cortisolSane / stressCortisolReferenceNmolL − 1), 0, 100)
rawStressMm    = max(acuteStressMm, slowStressMm)
hedonicCalmMm  = clamp(0.85 × max(0, reward.hedonicMm − 15) + 0.55 × afterglowMm − 0.5 × rawStressMm, 0, 100)
stressMm       = clamp(rawStressMm − 0.2 × hedonicCalmMm, 0, 100)
pyrogenicDrive = clamp(finiteOr(io.readPublished('feverDrive')?.pyrogenicDrive, 0), 0, 1)  // 仅读上一成功提交发布
colonDiscomfortMm = colon 已加载 ? clamp(finiteOr(colon.discomfortMm, 0), 0, 100) : 0
inflammatoryPainMm = clamp(painInflammatoryMaxMm × pyrogenicDrive, 0, 100)
crampPainMm    = clamp(painUterineCrampGain × uterineCrampMm, 0, 100)
bowelPainMm    = clamp(painBowelDiscomfortGain × colonDiscomfortMm, 0, 100)
painMm         = clamp(max(inflammatoryPainMm, crampPainMm, bowelPainMm), 0, 100)
mammaryFullnessMm = mammaryFullness
melatoninMm     = clamp(100 × (finiteOr(pineal.melatoninRelative, 0) − 0.2) / 1.6, 0, 100)
sleepinessMm    = sleep 未加载 ? melatoninMm
                : clamp((pineal 已加载 ? 0.4 × melatoninMm + 0.8 × sleepOnsetDriveMm : sleepOnsetDriveMm) + sleepInertiaMm + (sleeping ? 0 : 0.12 × hedonicCalmMm − arousalAntagonismMm), 0, 100)
# sleepOnsetDriveMm = sleep.sleepOnsetDriveMm 有限 ? clamp(sleep.sleepOnsetDriveMm, 0, 100) : clamp(sleep.sleepPressureMm, 0, 100)
dryMouthMm     = salivaryGlands.mouthMoistureMm 有限
  ? clamp(100 − salivaryGlands.mouthMoistureMm, 0, 100)
  : 0                                                       // 未加载、缺失或非有限按 0
heatMm         = clamp(50 × (轮初核心温 − (max(体感参考点, 轮初基础设定点) + 正常带上界偏置 + 发热增量 + 黄体增量)), 0, 100)
coldMm         = clamp(50 × (旧冷阈值 + 正常带下界偏置 + 发热增量 + 黄体增量 − 轮初核心温), 0, 100)
warmthSeekingMm = clamp(thermalSeekingColdGain × max(0, coldMm − thermalSeekingColdOnsetMm), 0, 100)
coolingSeekingMm = clamp(thermalSeekingHeatGain × max(0, heatMm − thermalSeekingHeatOnsetMm), 0, 100)
# 发热增量与黄体增量分别取本次运行上一成功轮已发布的 feverSetpointOffsetC / lutealSetpointOffsetC，各加一次。
# 相对模式才有带偏置与本体基线参照；legacy 模式偏置为 0、参照固定 37，见下文「个体冷热参考」。
hypocalcemiaMm = clamp(50 × (9.5 − finiteOr(bloodCalcium.mgDl, 9.5)), 0, 100)
hypercalcemiaMm = clamp(50 × (finiteOr(bloodCalcium.mgDl, 9.5) − 9.5), 0, 100)
hypoglycemiaMm = glucose.concentrationMgDl 有限
  ? clamp((75 − glucose.concentrationMgDl) × 4, 0, 100) : 0
moderateOrHigherExercise = physicalActivity.remainingExerciseMin > 0 && physicalActivity.intensity >= 0.2
hrPart         = !moderateOrHigherExercise && heart.heartRatePerMin 有限
  ? clamp((heart.heartRatePerMin − 115) × 1.5, 0, 100) : 0
bpPart         = blood.systolicMmHg 有限
  ? clamp((95 − blood.systolicMmHg) × 5, 0, 100) : 0
palpitationMm  = max(hrPart, bpPart)
sweatRateMlMin  = skin 已加载 && dtMin > 0 ? max(0, finiteOr(skin.sweatVolumeMl, 0)) / dtMin : 0
targetSweatDamp = clamp(100 × sweatRateMlMin / max(0.1, scaleByBodyWeight(4.5)), 0, 100)
sweatDampMm     = clamp(targetSweatDamp + (prev.sweatDampMm − targetSweatDamp) × 2^(−dtMin / 5), 0, 100)
D              = 轮初有效肌区相对总基线的亏空比例 × 100（百分点，范围 0–100）
I              = clamp(physicalActivity.intensity, 0, 1)
activeMin      = clamp(physicalActivity.remainingExerciseMin, 0, dtMin)
E              = 有限且 >= 0 的轮初 muscleCondition.enduranceIndex；无部位、缺失、负数或非有限按 1
Db             = 无 muscleCondition 按 0；否则 clamp(finiteOr(muscleCondition.recoveryDebt, 0), 0, 1)
enduranceRelief         = interoception.muscleFatigue.enduranceRelief（null 关闭）
recoveryDebtProlongation = interoception.muscleFatigue.recoveryDebtProlongation（null 关闭）
gainScale      = enduranceRelief === null ? 1 : clamp(1 − enduranceRelief × max(0, E − 1), 0, 1)
halfTimeEff    = recoveryDebtProlongation === null ? halfTimeMin : halfTimeMin × (1 + recoveryDebtProlongation × Db)
λ              = ln(2) / halfTimeEff
A_next         = A × 2^(−dtMin / halfTimeEff)
               + (exerciseGainMmPerMin × gainScale × I / λ) × (1 − exp(−λ × activeMin)) × 2^(−(dtMin − activeMin) / halfTimeEff)
muscleFatigueMm = clamp(A_next + 0.5 × D, 0, 100)
excess(x)      = clamp(100 × (x − 70) / (100 − 70), 0, 100)
discomfort     = max(excess(hunger), excess(fullness), excess(thirst),
                     excess(urinaryUrgency), excess(uterineCrampMm), excess(mammaryFullness),
                     excess(esophagealChoking), excess(extensible.discomfortMm))
```

说明：
- `nsfwEnabled = getNsfwSexualSetting() !== false || getNsfwLactationSetting() !== false`：类别开关回退旧版 `nsfw`；方程块按类别拆用——`nsfwSexualEnabled = getNsfwSexualSetting() !== false`（`false` 时 `sexualArousalMm`、`libidoMm` 与 `afterglowMm` 置 `0`）、`nsfwLactationEnabled = getNsfwLactationSetting() !== false`（`false` 时 `mammaryFullnessMm` 与 `discomfort` 内的 `mammaryFullness` 置 `0`），与代码一致；脱离 Worker 的独立单元测试中两者均为 `null`（`!== false`），保持可读。
- `sweatDampMm` 的平衡半衰期 5 min 属 `design`；`referenceEvapRateMlMin = 4.5 mL/min` 按体重缩放，机制对标 `SRC-GAGGE-1967` / `SRC-CRAMER-2019` / `SRC-FUKAZAWA-2009`，替代旧版 117 倍累积过冲。
- **疲劳恢复（`design`）：** 急性负担 `A` 与读数 `F`（`muscleFatigueMm`）分离。活动的前 `activeMin` 分钟一边加荷一边恢复，剩余时间只恢复。满强度、未亏糖的首个活动分钟约 2.076 mm（旧版 2.1 mm）；长轮不再把整轮负荷加在末尾。糖原亏空按有效肌区的总存量与总基线计算，基线 `muscleHead` 15 g、`muscleTrunk` 135 g、`muscleLimbs` 150 g 按体重缩放；无有效肌区时 `D=0`，运动仍可产生 `A`。固定 `D`、无活动时 `F` 趋向 `clamp(0.5 × D, 0, 100)`，不逐轮累加亏空。缺 `A` 的旧档首轮用 `max(0, clamp(F_old, 0, 100) − 0.5 × D)` 有界估计；若 `F_old=100`，不能反推出唯一急性负担，也无法剥离旧规则曾重复累加的亏空。新档 `F=0` 推得 `A=0`，首次提交后继续持久化 `A`，重启不再从 `F` 估计。例：旧 `F=45`、`D=10`，估 `A=40`，休息 20 min 得 `F≈30.1984`。
- **训练适应门控反馈（M90，`design`，默认关闭）：** `interoception` 轮初软读可选 `muscleCondition.enduranceIndex` / `recoveryDebt`（缺席、负数或非有限索引按 1；恢复债按 `clamp(finiteOr(..., 0), 0, 1)`）。仅当 `interoception.muscleFatigue.enduranceRelief` 显式非 `null` 时，急性加荷项乘 `gainScale = clamp(1 − enduranceRelief × max(0, enduranceIndex − 1), 0, 1)`；仅当 `recoveryDebtProlongation` 显式非 `null` 时，有效半时取 `halfTimeMin × (1 + prolongation × recoveryDebt)` 并用于衰减、活动项与剩余时间指数；`depletionMm` 与 `0.5 × D` 不变。两参数默认 `null/unset` 时 `gainScale=1`、有效半时为 `halfTimeMin`，逐位保持旧公式。时序为轮初快照：`physicalActivity` → `muscleCondition` 一轮、`muscleCondition` → `interoception` 再一轮（相对动作约 2–3 轮滞后）；`muscleFatigueMm` 的既有消费者（`brainNotify`、睡眠 `wake-evaluation`、`body_state` 与自身下一轮）随读数差异自然变化，不新增通知通道、字段、动作或写回。证据仅方向候选（运动耐力训练增加氧化/糖原适应以改善疲劳恢复的方向：Holloszy & Coyle 1984、Kiens 1993；恢复不足限制适应的方向：Meeusen 2013、Kreher 2012；均未登记），两项参数均为 `design`、`unset/null`，不是人体值或 `validated`。未建模 DOMS/离心、GH/IGF-1/睾酮/皮质醇/瘦素、蛋白/氨基酸合成、训练–慢质量耦合、`profile.skeletalMuscleMassKg`、失训低于基线、过训练临床阈值；`dsh-1ug` / `dsh-67k` 边界见 [`skeletal-muscle` README](../skeletal-muscle/README.md)。离线验证见 `test/organs.interoception.test.mjs`、`test/organs.interoception.modules.test.mjs`、`test/gateway.reads.test.mjs`、`test/gateway.graph.test.mjs` 与 `test/organs.training-adaptation-gateway.test.mjs`。
- **快速解渴（`design`）：** 入胃水提交后下一轮才产生缓解。`U` 只取实际交付量，复用原胃 `lastIntakeAt` 核对轮初仿真秒；缺失或旧读数不补剂量。相同轮内水量先合计；跨轮分片之间会衰减，不能把同剂量瞬饮与分片当成同一时间曲线。20 mL 从 `R=0` 开始，首次可见 `R≈0.35355`（已含 1 min 衰减）；供水不足时 `R` 变小，口渴可以回来。保存/重启接续已提交的 `R` 与仍待读的一轮胃观察；新档或旧档没有 `R` 时按 0 开始。若脚本缺席时仿真仍推进，重新启用只按非负有限提交戳与轮初仿真秒之差衰减已知残余，不回放缺席期间的饮水；随后只接收仍新鲜的 `U`，按本轮 `dtMin` 衰减一次。同一快照重启、暂停或失败重试不计入额外时间；无戳、未来戳也不补算，不看墙钟。快信号只影响主观口渴及其既有消费者，不写慢驱动、体液、ADH、尿请求或口干；口干仍由轮初唾液湿润度计算。`body_state` 只在 `thirstProjectionAtSimulatedSeconds` 等于已提交快照的 `simulatedSeconds` 且 `R` 有效（包括 0）时优先用有限的 `interoception.thirst`；不看墙钟。无时间戳的旧档、尚未提交或时间戳过期时照旧优先慢驱动，慢驱动缺失时才回退内感受。换清单移除生产者后，原读数只在同一快照上有效；第一轮新提交后便不会再遮住慢驱动。动作、提醒政策与阈值不变，没有新增工具或自动饮水。
- **容积/渗透口渴拆分与体感标记（M97，`design`）：** `hypothalamusThirst` 新双驱动另写原始非负加数 `osmoticComponentMm = osmolalitySlopeMmPerMOsmKg × max(0, plasmaOsmolalityMOsmKg − osmolalityThresholdMOsmKg)` 与 `volumeComponentMm = volumeGainMmPerRelative × max(0, (1 − plasmaVolumeMl / referencePlasmaVolumeMl) − volumeThresholdFraction)`（不钳位；与 `thirst` 同轮单写者提交；初值 0）。旧回退在 `lossMl > 0` 时 `osmoticComponentMm` 写等效渗透项、`volumeComponentMm = 0`，`lossMl <= 0` 两者均 0；非法 `plasmaOsmolalityMOsmKg` 或 `plasmaVolumeMl` 仍抛错不写。`interoception` 轮初读一次 `hypothalamusThirst.thirst`（`S` 既有逻辑不变）与两分量（缺失、非有限或负按 0，不抛错），取 `share = osmoticComponentMm + volumeComponentMm > 0 ? clamp(volumeComponentMm / (osmoticComponentMm + volumeComponentMm), 0, 1) : 0`，写 `volumeThirstMm = clamp(thirst × share, 0, 100)`、`osmoticThirstMm = clamp(thirst − volumeThirstMm, 0, 100)`、`volumeThirstMarked = volumeThirstMm > 0 && volumeThirstMm >= interoception.thirst.volumeMarkedMm && share >= interoception.thirst.volumeShareThreshold`、`oralThirstReliefMm = clamp(S − thirst, 0, 100)` 与 `oralThirstReliefActive = R > 0 && oralThirstReliefMm >= interoception.thirst.oralReliefMarkedMm`；五字段初值 `0 / 0 / false / 0 / false`，旧档缺字段按此初值，既有 `T` / `R` / `dryMouthMm` / `discomfort` / 时间戳规则逐位不变。三项新参数 `volumeMarkedMm = 5`（`[0, 100]`）、`volumeShareThreshold = 0.5`（`[0, 1]`）、`oralReliefMarkedMm = 5`（`[0, 100]`）均 `design`、`source: null`；缺键或 `null` 回退脚本默认（兼容旧 v3 冻结参数文件），显式覆盖须有限且落在范围，非法（负值、越界、非有限或类型错误）装载期抛含完整参数 ID 的 `Parameter <id> must be a finite number in [min, max]` 并拒绝启动。新字段只是既有主观口渴的份额拆分与零数字文案开关：不新增感受通道、通知 kind、阈值、水位、动作、自动饮水或 `discomfort` / `sensations` 入口。`body_state` 仅在 `thirst` 焦点且当前投影新鲜（`thirstProjectionAtSimulatedSeconds` 等于已提交 `simulatedSeconds`；只是提交戳/新鲜度锚点，不是未来吸收/解渴预测窗）且 `volumeThirstMarked === true` 时把口渴 1/2/3 档文案换成容量主导三档（1：“身上隐约有点发干发紧，微微想喝点水。”；2：“身上隐隐发紧，喉咙发干，觉得有些缺水。”；3：“身上发紧发沉，嘴里和喉咙干得厉害，渴得难受。”），否则保留旧文；`oralThirstReliefActive === true` 且当前投影新鲜、焦点为单一 `thirst` 且 `matched` 为空时，稳态句改为“刚喝下去的水润了润嘴里和喉咙，渴意缓了些。”，`all` 摘要与有 band 时仍按原逻辑，旧档或缺失标记用旧句。`brainNotify` 的 `thirst` 候选仅在 `interoception.volumeThirstMarked === true`（严格布尔，缺失或非布尔按 `false`）时把 2 / 3 档文案替换为“身上隐隐发紧，喉咙发干，觉得有些缺水” / “身上发紧发沉，嘴里和喉咙干得厉害，很想喝水”，否则保留旧文；65 / 85 mm 阈值、三档、滞回、`resetBelow`、双轨退避、`SIGNAL_PRIORITY` 8 项、`drink` 复位与 19 项 `policy` 全部不变，不新增通知 kind 或水位字段，文本零数字。
- `sleepinessMm` 在未加载 `sleep` 时逐点保持原 `pineal` 公式；同时加载 `sleep` 时融合 `pineal`、`sleepOnsetDriveMm`（优先 `sleep.sleepOnsetDriveMm`，缺失或非有限时回退 `sleepPressureMm`；默认热增益关闭时两者逐轮相等，旧轨迹不变）、`sleepInertiaMm` 与清醒期交感/性唤起/高皮质醇拮抗及轻度 `0.12 × hedonicCalmMm` 放松助眠偏置（以上权重均为脚本内 `design` 常数）。
- **应激快/慢分解与疼痛最小代理（M98，`design`）：** `rawStressMm` 由旧式 `max(100 × (cortisolRel − 1) / 2, 0.9 × sympatheticMm)` 拆成 `slowStressMm`（`cortisolGainMmPerRatio = 50`、`cortisolReferenceNmolL = 180`）与 `acuteStressMm`（`stressSympatheticWeight = 0.9`）取最大值；默认参数下与旧公式逐位等价，`hedonicCalmMm`、`stressMm`、`sleepinessMm`、`libidoMm` 与通知/`discomfort` 规则不变。快/慢可解耦与不能以单次皮质醇推负荷的方向见 `SRC-SOMERS-1993`、`SRC-WEISSMAN-2021`、`SRC-DICKERSON-2004`、`SRC-DOAN-2021`；`SRC-KEENAN-2004` 仅参考 24 h ACTH–皮质醇消除与参考量级，不支持 mm 增益或阈值。`painMm` 仅取炎症致热发布值、子宫痉挛代理与结肠乳糖/腹冷不适代理的最大值（不求和），`pyrogenicDrive` 只经 `io.readPublished('feverDrive')` 读上一成功提交发布（重启/失败/首轮按 0），因此比 `feverDrive` 发布再晚一轮；炎症方向来源 `SRC-WEGNER-2014`、`SRC-BENSON-2012`、`SRC-HIJMA-2020` 仅摘要级且异质/含阴性，`painInflammatoryMaxMm = 40` 使孤立炎症停在 `body_state` mild 档（40–64.99）且低于既有通知阈值，取 max 与非线性上限的保守设计不是幅度拟合；`painUterineCrampGain = 1`、`painBowelDiscomfortGain = 1` 为 1:1 设计透传，`colon.discomfortMm` 为可选轮初软读（缺失/非有限按 0）。`painMm` 只供 `body_state` `pain` 焦点与 `all` 摘要零数字文案，不进入 `discomfort`/`brainNotify`/`wake-evaluation`/`reward`/`autonomic`，不新增动作、通知、transfer 或自动行为；不是临床疼痛量表、痛经诊断、肠易激/炎症性肠病评分或镇痛反应。未建模：瘙痒/荨麻疹、干眼/泪膜/眼表、晕动/前庭等 M77 候选（均无字段、参数或消费者）。
- M19 真实 DSH 会话（2026-11-22，33/33 verdicts，证据 `/tmp/dsh-body/m19-real-dsh.syuWHR/`）早于本次更新，仅验证过当时 `thirst` / `urinaryUrgency` / `discomfort` 读数与 `interoception` 一轮偏移。

默认 `initialState` 中 `hunger` 为 50 mm，`oralThirstReliefFraction`、`thirstProjectionAtSimulatedSeconds` 与 `muscleFatigueAcuteMm` 为 `null`（未初始化或尚无本版本的提交标记），其余固定字段为 0（M97 新增 `volumeThirstMm`、`osmoticThirstMm`、`oralThirstReliefMm` 初值 0，`volumeThirstMarked`、`oralThirstReliefActive` 初值 `false`；M98 新增 `acuteStressMm`、`slowStressMm`、`painMm` 初值 0；旧档缺这些字段按同值兼容）；无扩展感受时不写 `sensations` 键。

### `sleep`

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `sleeping` | `1` | 布尔睡眠状态，初值 `false` |
| `sleepPressureMm` | `mm` | Process S 睡眠压力代理 0–100 mm，初值 `0`；不是 EEG 慢波活动或实测困倦 |
| `sleepDurationMin` | `min` | 本次连续睡眠分钟数，初值 `0`；清醒时归 `0` |
| `sleepStage` | `1` | 工程睡眠分期 `'awake' / 'light' / 'deep' / 'rem'`，初值 `'awake'`；不是 PSG/EEG 分期 |
| `sleepInertiaMm` | `mm` | 醒后睡眠惯性（昏沉）代理 0–100 mm，初值 `0`；按 20 min 半衰期消退，不是认知测验或实测困倦 |
| `wakeEvent` | `1` | 同轮醒因 `'none' / 'natural' / 'action' / 'important' / 'startle' / 'speech'`，初值 `'none'`；只在轮初睡眠中脱离睡眠的当轮非 `'none'` |
| `sleepOnsetDriveMm` | `mm` | 入睡驱动代理 0–100 mm，初值 `0`；轮末清醒时 `clamp(sleepPressureMm + 热调制, 0, 100)`，睡中调制为 0（等于 `sleepPressureMm`）。默认两个热增益 unset/null 关闭时逐轮精确等于 `sleepPressureMm`；不改 `sleepPressureMm` 的 Process S 定义或睡眠分期/自然醒；不是实测入睡潜伏期（SOL） |

稳态与唤醒判据由共享模块 [`wake-evaluation.ts`](wake-evaluation.ts)（`settleSleepRound`）统一结算，`sleep.ts` 只在其上叠加睡眠惯性；`autonomic` / `reward` / `notify` / `hypothalamusEndocrine` 读同一判据，`heart/heart.ts` 持独立副本（一致性与保留分歧见文末对照注记）。动作处理、分期、恢复与自然醒的数值中，`sleep.*` 参数除 `sleep.dyspneaCrisisMm` 为 `policy` 外全部 `design`、`source: null`；危机与重要阈值另引用 `brainNotify.default.strong`（85 mm）与 `brainNotify.sleepImportantThresholdMm` / `deepSleepImportantThresholdMm`（92 / 95 mm）三项 `policy` 提醒策略值：

```text
// 0. 惊醒判定（先于动作循环，无视同轮动作顺序，压过同轮 sleep 与 wake_up 的 reason）
//    轮初 sleeping === true 且（命中紧急危机 或 任一 wake_up 严格携带 startle: true）：
//      sleeping = false, wakeEvent = 'startle'
//    紧急危机判据：bladder.involuntaryVoidedMl > 0；dyspneaMm >= 90（policy）；
//      blood.systolicMmHg < 78（严格小于）；hypoglycemiaMm / heatMm / coldMm >= 85
//      （brainNotify.default.strong）；可见扩展感受 urgent: true（不看强度大小）
//    startle 严格 === true：truthy 非 true（1、'true'）只是普通 wake_up；挂在非 wake_up
//      动作上被忽略；轮初已清醒时危机与 startle 都不触发惊醒（无惯性注入、heart 无交感下限）
// 1. 动作循环（按 io.actions 先后顺序，后到覆盖先到；惊醒命中时整段跳过）
//    'sleep'：置 sleeping = true、wakeEvent = 'none'；执行到该动作时若当前不处于睡眠
//      （轮初清醒，或同轮已被 wake_up / 主动动作打断），sleepDurationMin 重置为 0；
//      已在睡时重复 sleep 不重置时长
//    'wake_up' 或主动动作（eat / drink / urinate / defecate / exercise / sex / orgasm /
//      express_milk / breastfeed，与 heart.ts 副本逐项一致）：仅当 sleeping 时
//      置 sleeping = false、sleepDurationMin = 0，wakeEvent = 'speech'
//      （wake_up 且 reason === 'speech'，缺省与其他取值按 'action'）否则 'action'；
//      轮初清醒时整轮 wakeEvent 记 'none'。
//      reason 仅由 wake-evaluation.ts 读取；startle 另由 heart/heart.ts 独立读取；
//      宿主内置生产者只有防梦游钩子（reason），startle 无任何内置生产者；
//      两者不经翻译官，只能显式传参
// 2. 常规重要唤醒（动作循环之后）：仍在睡 && 末尾意图不是 'sleep' && 任一重要体感 >=
//    抬高阈值（浅睡/REM 92 mm、深睡 95 mm，按轮初分期取档）：sleeping = false, wakeEvent = 'important'
//    重要候选：尿意 / 口渴 / 饱满 / 饥饿 / 便意 / 口干 / 气促 / 心悸 / 低血糖 / 低钙 / 高钙 /
//      热 / 冷 / 子宫痉挛 / 肌肉疲乏 / 汗湿 / 压力（+ NSFW 门控的胀奶 / 性唤起 / 性欲）与
//      可见扩展感受强度；本轮 urinate / defecate 动作或已排空结果把尿意 / 便意候选按 0
// 3. 步进更新（dtMin = max(0, io.dt / 60)；轮初压力 P 先 clamp 到 [0, 100]）
若 sleeping === false：
  sleepDurationMin = 0
  sleepPressureMm  = clamp(P + 0.08 × dtMin, 0, 100)   // 惊醒/动作/重要唤醒当轮按清醒整轮累积
  sleepStage       = 'awake'
否则：
  sleepDurationMin += dtMin
  // 分期：90 min 周期，按本轮结束时刻时长取周期位置 pos = (sleepDurationMin mod 90) / 90；
  //   高压档（轮初压力 >= 40 mm，或时长 < 240 min 且生物夜相）深睡占比 0.45，低占比档 0.2；
  //   生物夜相判定：pineal 未加载，或轮初 melatoninRelative >= 0.8
  //   （pineal 已加载但读数缺失/非有限按 0，即不算生物夜）：
  //   pos < 0.15 → light；< 0.15 + 深睡占比 → deep；< 0.30 + 深睡占比 → light；其余 → rem
  //   交感降级：算出 deep 且轮初 autonomic.sympatheticMm >= 35 mm 时本轮降为 light
  // 恢复：半衰期 150 min 按本轮新分期加权（deep ×1.3 ≈ 115.4 min、rem ×0.9 ≈ 166.7 min、light ×1）：
  sleepPressureMm  = clamp(P × 0.5^(dtMin × multiplier / 150), 0, 100)
  // 自然醒（压力恢复之后判定，只在仍 sleeping 时）：
  //   昼夜路：压力 < 10 && 时长 >= 360 min &&（pineal 未加载或 melatoninRelative <= 1.45）
  //   饱睡路：压力 < 4 && 时长 >= 420 min（绕过褪黑素上限，午夜高褪黑素期仍可睡饱自醒）
  //   命中：sleeping = false, wakeEvent = 'natural', sleepDurationMin = 0, sleepStage = 'awake'；
  //         sleepPressureMm 保留恢复后余压（不归零也不叠加清醒累积，下一轮起再按 0.08 mm/min 累积）
```

睡眠惯性由 `sleep.ts` 在共享结算之上叠加，分级只看**轮初**分期而非本轮新分期：

- 注入只在轮初睡眠中脱离睡眠的当轮：`'natural'` → `15 mm`；`'startle'` → `25 mm`；其余醒因按轮初分期 `'deep'` → `65 mm`、`'light'` / `'rem'` → `40 mm`。优先级 `natural` > `startle` > 分期档——自然醒与惊醒不被深睡高惯性覆盖，惊醒因交感冲量压过睡意而残留低于普通打断。
- 轮初清醒无注入：持续清醒按 `0.5^(dtMin / 20)` 指数消退；同轮入睡又被唤醒（`sleep` 后接 `wake_up` 或主动动作）同样只消退不注入。持续睡眠的轮次写 `0`。

**S05 入睡驱动热调制（`sleepOnsetDriveMm`，`design`，默认关闭）：**

```text
regional = 轮初 thermoregulation.regionalThermal（缺失/非法按无）
distalC = (hands.skinTemperatureC + feet.skinTemperatureC) / 2   // 仅当 hands/feet/chest 三区温度均有限
DPGproxyC = distalC − chest.skinTemperatureC                     // 工程代理，不是实测胸骨/远端皮温或 DPG
vaso = heatBalance.vasodilationConductanceKcalMinPerC            // 仅有限且 >= 0 时采用
thermalOnsetModifierMm = clamp(
  (gainDpg !== null && DPGproxyC 有效 ? gainDpg × DPGproxyC : 0)
  + (gainVaso !== null && vaso 有效 ? gainVaso × vaso : 0), −100, 100)   // 仅 next.sleeping === false 计算，睡中 = 0
sleepOnsetDriveMm = clamp(next.sleepPressureMm + (next.sleeping ? 0 : thermalOnsetModifierMm), 0, 100)
```

- `gainDpg = sleep.thermalOnsetDpgGainMmPerC`（`mm/°C`）与 `gainVaso = sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC`（`mm/(kcal/(min·°C))`）默认均为 `null`（`unset`，默认关闭，不是 0）；按 `parameters['id'] ?? null` 读取以兼容旧 v3 冻结参数缺键，显式覆盖须为非负有限数，否则 import/模块加载时报错。被 `thermoregulation` 缺失、非记录或任一分区温度缺失/非有限时对应项按 0 跳过，不使整轮失败；负或非有限的 `vaso` 忽略。
- 方向依据（摘要级、`results_seen`）：更高 DPG/远端温暖/血管舒张导度 → 更高 `sleepOnsetDriveMm`（更易入睡倾向），冷肢/血管舒张受损 → 负方向，见 `SRC-KRAUCHI-2000`/`SRC-KRAUCHI-2007`/`SRC-PACHE-2001`/`SRC-HAGHAYEGH-2019`；`SRC-RAYMANN-2008` 仅为睡眠中皮肤加温旁证。证据无定量 SOL-°C 斜率，故两个增益不填数值默认。
- 缺失安全回退：`thermoregulation` 未加载、`regionalThermal`/`heatBalance` 缺失或字段非法时跳过相应项；`sleepPressureMm`、`sleepStage`、自然醒与 `wake-evaluation.ts` 的 Process S 判据均不读该调制；不建自动入睡或真实 SOL 计时器。

`sleep.ts` 的分期与唤醒全部为工程代理，不建真实脑电 PSG/EEG 波形与外源唤醒反射。**转醒由共享判据自动结算，不以通知或显式 `wake_up` 为前提**：睡眠中紧急危机同轮直接惊醒（`wakeEvent: 'startle'`）、体感跨过抬高阈值（92/95 mm）同轮常规唤醒（`'important'`）、满足自然醒条件同轮转醒（`'natural'`），都不需要任何动作输入；`wake_up` 与主动动作只是额外的唤醒路径。`brainNotify` 只负责把已发生的转醒告知会话——非紧急脱离睡眠当轮强制 `mode: 'wake'` 告知已醒并集中补发 `sleepBacklog`，紧急危机按紧急通道发送 `mode: 'wake'` 并压制普通与重要两级暂存；未跨过睡眠抬高门槛的信号（例如深睡口渴 90 mm）不唤醒也不投递，只转入 `sleepBacklog` 待醒后补发。`sleep.ts` 自身不读 `brainNotify`；`sleep` 动作同时也会被 `skeletal-muscle/activity.ts` 读取并清空进行中的运动。

**与 `heart/heart.ts` 的睡眠契约对照（dsh-iax 钉桩，[`test/organs.wake-parity.test.mjs`](../../../test/organs.wake-parity.test.mjs)）：** `heart` 不 import 共享模块，持独立的动作扫描循环与危机判据副本。两侧已钉住一致：主动唤醒动作九项集合与同轮末尾覆盖顺序、危机数值边界（含严格小于的 `systolicMmHg < 78`）、严格布尔 `startle`、惊醒压过同轮 `sleep` 动作、惊醒当轮交感下限 `85 mm`（心率约 `141.4 bpm`，绕过 `autonomic` 的一轮滞后；非惊醒的同轮唤醒只回到清醒底盘 `70 bpm`）与睡眠心率底盘乘数（`light 0.86 / deep 0.78 / rem 0.94`）。明确保留的分歧（按 dsh-iax 选项 b 不对齐，测试锁定防漂移）：① 扩展感受 `urgent: true`——本侧任意有限强度即判紧急，`heart` 另要求 `intensityMm >= 65 mm`；② 扩展感受的 NSFW 可见性过滤只在本侧生效，`heart` 不过滤；③ `natural` / `important` 唤醒 `heart` 不参与判据——唤醒当轮仍按轮初睡眠底盘算心率，滞后一轮才回清醒底盘（`action` / `speech` / `startle` 唤醒无此滞后，两侧同轮一致）。

### `autonomic`

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `sympatheticMm` | `mm` | 交感张力代理 0–100 mm，初值 `0`；由运动、低血糖、缺氧、低血压/压力反射、冷、疼痛、REM、高潮与惊醒驱动，按 2 min / 12 min 半时一阶升降；不是神经放电或儿茶酚胺浓度 |
| `parasympatheticMm` | `mm` | 副交感张力代理 0–100 mm，初值 `20`（`basalParasympatheticMm`）；由睡眠底盘、性释放余韵与压力反射 `paraDelta` 合成，按交感压制与 2 min 半时弛豫；不是迷走放电、乙酰胆碱或心率变异性测量 |
| `startleActive` | `1` | 惊醒余波布尔标记，初值 `false`；仅轮初睡眠中触发惊醒时置真，交感降回 `startleClearThresholdMm` 以下清除 |
| `posture` | `1` | 显式体位枚举 `'supine'` / `'sitting'` / `'standing'` / `null`，初值 `null`；只由 `set_posture` 动作更新，旧档缺失补 `null`，不自动推断 |

`actionTypes = ['set_posture']`。动作 payload 的 `posture` 必须是三个枚举字符串之一，缺失或非法值忽略；同轮多个合法动作按顺序最后者覆盖，状态在轮末写入。传入误差只读上一轮已提交的 `prev.posture`，所以动作后的体位应激从下一轮才进入反射（共一轮动作→状态滞后、一轮状态→读数滞后）。

**动脉压力感受反射首版（M93，`design`/`unset`，默认门控关闭）：**

- `autonomic.baroreflexGainScale` 是唯一门控，默认 `null`（`unset`），旧 v3 冻结参数文件缺键按 `null`；显式非 `null` 时须为非负有限数，否则 import 期抛错。门控为 `null` 时完全不读 `bodyFluid`，`sympDelta = paraDelta = 0`，旧公式逐位保持：`hypotensionDrive = hypotensionGainPerMmHg × max(0, hypotensionThresholdMmHg − systolicMmHg)`；新增 9 项 `design` 参数与 `posture`/`parasympatheticMm` 均不影响旧轨迹。
- 门控非 `null` 时 `hypotensionDrive = 0`（旧低血压项不与反射双计），轮初读取 `blood.systolicMmHg`（缺失/非有限按 120）与 `bodyFluid.plasmaVolumeMl`（`bodyFluid` 未加载或字段缺失按 `refPV`；已加载但非对象、数组、非数值、非有限或负值抛错，本轮不写）：

```text
refPV = scaleByBodyWeight(autonomic.baroreflexReferencePlasmaVolumeMl)   // 默认 2500 mL，按体重缩放
PV = bodyFluid 未加载或 plasmaVolumeMl 缺失 ? refPV : plasmaVolumeMl
volumeDeficit = refPV > 0 ? 1 − PV / refPV : 0
postureStress = prev.posture === 'standing' ? 1
              : prev.posture === 'sitting'  ? postureSittingStressRelative   // 默认 0.5
              : 0
effectiveVolDeficit = volumeDeficit + postureStress × baroreflexPostureVolumeEquivalentRelative  // 默认 0.15
setpoint = baroreflexSetpointSystolicMmHg                                 // 默认 120 mmHg
         + (remainingExerciseMin > 0 && !endingSleepingLikely
            ? baroreflexExerciseSetpointGainMmHg × sqrt(clamp(intensity, 0, 1)) : 0)   // 默认 80 mmHg
         − (prevSleeping || endingSleepingLikely
            ? baroreflexSleepSetpointOffsetMmHg : 0)                      // 默认 17 mmHg
unloadingErrorMmHg = (setpoint − systolicMmHg) + baroreflexVolumeGainMmHgPerRelative × effectiveVolDeficit
sympDelta = gainScale × baroreflexSystolicGainMmPerMmHg × unloadingErrorMmHg      // 默认 0.9 mm/mmHg
paraDelta = −gainScale × baroreflexParasympatheticGainMmPerMmHg × unloadingErrorMmHg  // 默认 0.5 mm/mmHg
```

- `sympDelta` 进入既有交感目标聚合（与运动/低血糖/缺氧/冷/疼痛等驱动相加后，与 `remToneMm`、`orgasmDrive` 取最大）；副交感目标为 `clamp(max(0, baseParasympathetic + parasympatheticReboundMm + paraDelta) × (1 − 0.8 × sympatheticMm / 100), 0, 100)`；既有 2 min / 12 min 一阶半时保留。门控非 `null` 且轮初睡眠、本轮脱离睡眠（`wakingFromSleep`）时，当轮 `parasympatheticMm` 直接取清醒目标（跳过 2 min 弛豫）完成 wake handoff，避免残留高副交感在 `heart` 清醒制动中引起醒后心动过缓。
- 参数与证据：新增 10 项参数（`baroreflexGainScale` 默认 `null`/`unset`，其余 9 项 `design`、`source: null`），`baroreflexReferencePlasmaVolumeMl` 按体重缩放，其余不加。方向背景仅借 heart 笔记：`parati-1988`（BRS 量级/夜间升高）、`sakamoto-2025`/`westerhof-2006`（站立降低 BRS）、`fisher-2009`（秒级潜伏期，60 s tick 不可分辨）、`katona-1982`（乘法迷走控制）、`oren-1993`/`mohanty-1988`/`tanaka-1999`（容量反射与快/慢腿分工）、`raven-2006`（运动重调）；均不支撑具体增益、参考或偏移数值。
- 未建模 / 边界：不建压力感受器解剖、递质/受体、血管分区、静脉回流、年龄/性别/时型分层、临床血压分级或化学感受器；不自动推断体位；60 s tick 不表达秒级反射潜伏期；不写 M70 的 `bodyFluid` 水量/钠钾/渗透压、ADH、口渴、肾素/醛固酮或 ANP 慢轴。`heart` 仅在显式开启 `heart.parasympatheticRateGain` 时消费 `autonomic.parasympatheticMm` 做清醒单侧心率制动（见 [`heart` README](../heart/README.md)），本模块不读心率形成反传。
- `parasympatheticMm` 现已有消费者（M93）：`heart.heartRatePerMin` 在阳性门控且轮初清醒、本轮非有效睡眠时按 `clamp(1 − gain × max(0, parasympatheticMm − reference), 0.2, 1)` 单侧乘入心率；默认 `heart.parasympatheticRateGain = null` 关闭，旧心率轨迹逐位不变。睡眠心率底盘仍由 `heart` 的 `sleepBase` 与 `sleep` 状态处理，门控开启时睡眠/入睡/醒来轮跳过该制动以免双计。

### `hypothalamusAdh`

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `relativeConcentration` | `1` | 相对 ADH 水平，初值 1；不是血浆 AVP 浓度（`pmol/L`）、分泌速率或渗透压 |

```text
circadianOffset = amplitude × cos(2π × (localHour − peakHour) / 24)   // 默认 amplitude=0.5、peakHour=3.0；关闭时为 0
新双驱动（轮初 bodyFluid 提供 plasmaOsmolalityMOsmKg 时；design）：
  osmTerm = max(0, plasmaOsmolalityMOsmKg − osmoticThresholdMOsmKg) × osmoticSlopeRelativePerMOsmKg
  volumeDeficit = 1 − plasmaVolumeMl / referencePlasmaVolumeMl
  volumeTerm = max(0, volumeDeficit − plasmaVolumeThresholdFraction) × volumePlasmaGainRelative
  baseTarget = 1 + osmTerm + volumeTerm
旧回退（旧清单/旧 stub 无 plasmaOsmolalityMOsmKg 时，保留原口径）：
  waterTarget = clamp(1 + deficitGain × waterDeficit, relativeMinimum, relativeMaximum)
  baseTarget = waterTarget + volumeGain × (1 − bloodVolumeMl / referenceBloodVolumeMl)
target = clamp(baseTarget + circadianOffset, relativeMinimum, relativeMaximum)
next   = current + (1 − exp(−dtMin / timeConstantMin)) × (target − current)
```

一阶滞后只提供工程反应延迟；`timeConstantMin` 是 `design`，不是 Andersen 的拟合值。新双驱动不再读 `waterDeficit` 或 `blood`：渗透阈值 `osmoticThresholdMOsmKg = 284.3 mOsm/kg` 与斜率 `osmoticSlopeRelativePerMOsmKg = 0.15` 为 `design`（阈值取值借用 Hughes 2018 的阈值语义，增益/时程不是原文拟合）；容量项按裁决后的 D3 口径 `max(0, (1 − PV/参考PV) − 阈值)` 实现，`plasmaVolumeThresholdFraction = 0.08`、`volumePlasmaGainRelative = 2`、`referencePlasmaVolumeMl = 2500 mL`（按体重缩放）全部 `design`。`plasmaOsmolalityMOsmKg` 存在但非数值、非有限或为负，或 `plasmaVolumeMl` 缺失/非法时抛错使本轮不写；`plasmaOsmolalityMOsmKg` 字段不存在时完全保留旧回退。旧回退读取轮初 `bodyFluid.waterDeficit` 与 `blood.bloodVolumeMl`，缺失或非有限的 `waterDeficit` 按 0；`blood` 未加载时血容量项为 0，已加载但字段非法时抛错。5000 mL 是默认体重下的 `blood.referenceBloodVolumeMl` 工程基准，不是实测血容量或血浆容量。低血容量与缺水均可抬高相对 ADH。

**默认昼夜调制（`design`，默认启用）。** `hypothalamusAdh.circadianAmplitudeRelative`（无量纲，range `[0, 1]` 元数据）默认 `0.5`、`hypothalamusAdh.circadianPeakHour`（本地小时，`[0, 24)`）默认 `3.0`，status 均为 `design`（振幅 source `SRC-BEGLINGER-2017`，峰相 source `SRC-FORSLING-1998`）。只有同时给出有限数值、振幅非零且存在有效 `io.wallTimeMs`，才按上式的 `circadianOffset` 改变目标；缺任一键、显式 `null` 或振幅为 0 时关闭并回到既有目标。时区沿用 `profile.timezoneOffsetMin`；未配置时与其他时钟脚本一样取宿主本地时区。振幅 `0.5` 由 `SRC-BEGLINGER-2017` 的 copeptin（非 AVP）峰/谷/均值推导（相对振幅 0.486–0.603，经半衰期 86 vs 44 min 的一阶滤波振幅比 1.096 校正为 0.53–0.66，再按仅高基线亚群与相反证据保守取 0.5；设计不确定区间 `[0.25, 0.9]`），不是 AVP 直接测量。峰相 `3.0 h` 取 `02:00–04:00` 窗口中心（Forsling 1998 峰 02:00；George 1975 峰 24:00 或约 03:00–04:00；Beglinger 2017 copeptin Tmax 04:42±0.6 h 按半衰期相位差约 51.8 min 回推 ≈03:50）。相位是本地钟表与睡眠在场的混合相位（G3），不等于实测内源相位，不从睡眠状态或眼前明暗推算；倒班/时型可用本参数覆盖换相（Nadal 1996），本轮不提供 `phaseShiftHours`。旧 v3 存档冻结参数文件若缺两键或为 `null`，仍关闭并保持旧方程；若显式冻结非零值则启用；schemaVersion 2 旧档没有冻结参数文件，启动采用当前默认（新默认开启）。

**消费者与证据。** 肾脏下一轮读取 `relativeConcentration` 生成请求，随后体液按可用水实付；没有新的器官、动作、尿量比例或口渴信号。夜间尿量与尿意下降由本支经既有滞后传到肾请求；睡眠门控的 GFR 昼夜腿独立写在 `blood.gfrMlMin` 内（见 [`blood` README](../../human-compartments/blood/README.md)）；本支不读 `sleep`、不读睡眠分期、也不做睡眠门控（与 `SRC-KAMPERIS-2010` 年轻队列睡眠剥夺夜尿量增多而 AVP 不变的分离方向一致）。实际产尿量是膀胱存量增量加时段内累计排出量；平均尿流用该量除以观察小时。口咽快解渴仍只用已入胃量；慢渴只会随真实体液变化间接受影响。人体依据见 [Beglinger 2017](references/notes/beglinger-2017.md)（copeptin 定量锚点，非 AVP）、[Forsling 1998](references/notes/forsling-1998.md)（自然昼夜峰 02:00）、[George 1975](references/notes/george-1975.md)（夜间升高方向）、[Hvistendahl 2007](references/notes/hvistendahl-2007.md)（年轻女性节律减弱、老年夜间多尿）、[Tyagi 2023](references/notes/tyagi-2023.md)（老年恒定常规夜间峰减弱）、[Asplund 1991](references/notes/asplund-1991.md)（老年个体差异）、[Darzy 2010](references/notes/darzy-2010.md)（相反登记 candidate）、[Nadal 1996](references/notes/nadal-1996.md)（倒班边界）、[Kamperis 2010](../kidney/references/notes/kamperis-2010.md)（睡眠剥夺与 AVP 分离）、[Claybaugh 2000](../kidney/references/notes/claybaugh-2000.md)（等水负荷晚间排出较少方向）。数据支持对比方向与不同睡眠/时相条件，并不识别统一 ADH 振幅。尚未建模年龄/性别/时型分层（G5）、体位（G6）、睡眠本身改变肾血流/排钠/RAAS（G7）、真实授时、自由运行时钟与睡眠分期依赖。

### 单件保温、局部冷热和恢复

`heatBalance.garmentThermal` 列出每件干热路径、未知件、按 `profile` 身高体重算出的 Mosteller 面积 A（m²）和整身等效附加热阻（m²·K/W）。所有衣柜单品（含三款短袖与 `jacket_design`）及未被在穿实例覆盖的抽象 `tshirt`/`jacket` 层均统一走 `thermoregulation.garmentResistance.*` 串联干热阻（老 v3 冻结快照缺键时回退设计默认；显式 `null` 或 `hairband_design` 仍保持未知）；蒸发透过倍率仍独立由 `clothing.parameters.json` 维护。跨槽整件只加一次。湿衣按本区水量与参考容量的比值折减阻力，整件按覆盖面积加权。旧式定量回放（显式 `moistureConfig` 不含 `exposure`）保留整身干热阻不随含水折减，湿感仍按局部含水计算。设裸体基础与舒张总导度为 G₀（W/K），以等效干交换倍率 D = 1 / (1 + G₀ × ΣR_eff / A) 与 G₀ 相乘计算串联导度，再按带符号温差交换热量。

`regionalThermal` 以七个衣物皮肤区及头、面、颈、手、足分别记录代理皮温（°C）、冷感和热感（0–100 mm）。每轮向局部目标松弛，速度和灵敏度可单独设置。手足组织热阻随环境冷暖调节；末梢收缩方向在缺个人舒适带时为 `null`。仅原七区维护皮肤水池；湿鞋袜通过湿衣保温影响足部。露天风速沿用气象观测的 10 m 高度，局部对流与蒸发潜力修正是设计代理。日晒负荷、血流实测与不可逆组织损伤未建模。手/足/胸代理皮温与 `heatBalance.vasodilationConductanceKcalMinPerC` 在 `sleep` 热增益开启时可被当作远端散热代理读取（见 `sleep` 的 S05 热调制），但它们不是实测 DPG、皮肤血流、微循环或选择性远端血管舒张。`regionalThermal` 的 `coldMm`/`heatMm` 档位也被 `body_act` 的只读 `wardrobe(self_touch, zone)` 查询复用（不改字段、参数或写入者）；其中 `wetness` 是衣物饱和代理，不是皮肤湿度。

`thermalExposure` 记录轮初至轮末的核心温度、变化率（°C/min）、相对正常带的有符号偏离和回归方向，按环境切段并以模拟秒计时。空气舒适带齐全时累计同侧暴露时间。局部感觉不重复扣热。证据见 [Luo 2020](../skin/references/notes/luo-2020.md) 的局部差异与 [Helland 2025](../skeletal-muscle/references/notes/helland-2025.md) 的湿衣冷暴露方向；日常单品默认值和感觉时间尺度都是工程估值。

### 个体冷热参考

所有温度用 `°C`。`io.getThermalProfile()` 只读当前身体的静态参考；[配置及脚本示例](../../../docs/gateway-and-scripts.md#按身体配置温度参考)说明清单和个体档的优先级。参数在 [`thermoregulation.parameters.json`](thermoregulation.parameters.json)，不是库存或实测数据：

- `thermoregulation.setpointC`：静态基线，工程默认 `37`（`design`）。新核心温以它为初值；已有核心温按存档恢复。
- `thermoregulation.normalCoreMinC` / `thermoregulation.normalCoreMaxC`：`unset`，缺的一侧取本体基线；两侧可不对称，不限制核心温积分。任一键被显式提供（个体数字或清单预设）才启用相对参考（`coreBandRelative: true`）。
- `thermoregulation.ambientComfortMinC` / `thermoregulation.ambientComfortMaxC`：`unset`，缺省成对未知，只供脚本比较真实空气输入，不参与热账/水账，也不启用相对核心参考。

**legacy 与相对模式。** 本具身体未显式提供任何核心带键时 `coreBandRelative: false`，消费者保持引入本契约前的旧公式与数值——内感受参照固定 `37`（或存档对 `interoception.thermoregulation.setpointC` 的显式覆盖）、出汗夜间死区与运动热阈按 `37` 分支、热喘基础阈 `max(37, D)`、交感清醒冷阈用绝对参数 `36.5`、TRH 缺动态目标回退 `37`；只改 `thermoregulation.setpointC` 的旧档仍走这条 legacy 轨迹。显式提供核心带键后：内感受以静态基线 `B` 为中心，以轮初昼夜/睡眠目标 `D` 区分分支（缺 `D` 回退中心）。热阈为 `max(B, D) + (normalCoreMaxC − B)`；清醒冷阈为 `normalCoreMinC`，睡时为 `min(B, D) + (normalCoreMinC − B)`。若存档显式覆盖 `interoception.thermoregulation.setpointC`，其绝对值替代内感受的中心，带的上下偏置仍按全身参考计算；该旧 ID 不更改温控基线。不把空气温度当核心温度；缺核心读数时冷热读数为 0。

相对模式下清醒交感默认冷阈为 `B − 0.5 °C`（`autonomic.coldThresholdC` 的默认 `36.5` 相对人体基线 `37`）；显式个体覆盖仍用绝对阈。睡眠继续用动态目标减 `autonomic.sleepColdThresholdOffsetC`（缺动态目标时以清醒阈为起点）。下丘脑 TRH 仍用 `D − 0.2 °C` 的工程冷应激阈值，温控目标缺失时回退 `B`。这些是相互独立的防御偏置，不随正常带宽一同关闭。未标定非人物种、临床热/冷损伤、外温型或异温/冬眠。

### `thermoregulation`

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `coreTemperatureC` | `°C` | 轮末核心温度代理，缺失时按本体静态基线初始化（缺省 37 °C），数值钳位 `[25, 45]` °C；不是皮温、实测核心体温或诊断 |
| `setpointC` | `°C` | 昼夜/睡眠动态目标：本体静态基线按本地钟点余弦（缺省振幅 ±0.25），睡中再减 0.2；永不含发热或黄体偏移 |
| `feverSetpointOffsetC` | `°C`（温差） | 本轮采用的已启用发热提供者（`feverDrive`）上一成功轮发布的 `setpointOffsetC`，只读在本次运行实际提交的非负有限值，缺省 0 |
| `lutealSetpointOffsetC` | `°C`（温差） | 轮初由 `ovaries.progesteroneNmolL` 即时计算的黄体偏移：`lutealSetpointOffsetMaxC × clamp((P4 − lutealProgesteroneFloorNmolL) / (lutealProgesteroneCeilingNmolL − lutealProgesteroneFloorNmolL), 0, 1)`；无 `ovaries` 部位、读数缺失/非有限/非正时按 0，无 `phase` 门控，不写回参数 |
| `effectiveSetpointC` | `°C` | `setpointC + feverSetpointOffsetC + lutealSetpointOffsetC`；寒战和舒张使用该点 |
| `heatBalance` | 记录 | 最近一次积分的水热观测（无记录时 `null`），不回写水量或其他器官 |

以轮初核心温 `C`、气候 `Ta/RH`、已付汗量 `W`、等效干交换倍率 `D = 1 / (1 + G₀ × ΣR_eff / A)` 和蒸发倍率 `P` 计算（`dtMin = io.dt / 60`）：

```text
Kvas        = clamp(vasodilationGain × (C − effectiveSetpointC), 0, maxVasodilationKcalMin) / 12
Qdry        = dtMin × D × (max(0, lossGain) + Kvas) × (C − Ta)               # kcal/轮，向外为正
Δp          = max(0, psat(固定参考面温度) − RH/100 × psat(Ta))                # kPa
Wmax        = dtMin × P × 蒸发导湿系数 × Δp                                 # mL/轮
Wevap       = min(W, Wmax)                                                  # mL/轮
Qevap       = evaporationKcalPerMl × Wevap                                 # kcal/轮
Qmet        = dtMin × metabolicFactor × 轮初氧耗
Qshiv       = dtMin × shiveringGain × max(0, effectiveSetpointC − C)
Qnet        = Qmet + Qshiv − Qdry − Qevap
coreTemperatureC = clamp(C + Qnet / heatCapacityKcalPerC, 25, 45)
```

`psat(T)` 为 Magnus 工程近似 `0.61094 × exp(17.625 × T / (243.04 + T))` kPa（公式奇点以下回退 0，极端温度不作物理外推）。参考面不是皮温。氧耗缺省按体重缩放 `250 mL/min`，汗缺省为 0；蒸发倍率连乘及气候默认见[身体热平衡输入](../../body-inputs/README.md)。干项等温为 0、空气更热时为负。未受限实汗、空层且无舒张（或梯度恰为 12 °C）时沿用旧单轮热账；其余不保证轨迹逐点相等。

黄体偏移三参数：`thermoregulation.lutealSetpointOffsetMaxC = 0.3 °C` 为 `prior`，来源 `SRC-STEPHENSON-1985`（健康有排卵女性静息食管温黄体期较卵泡期平均高 0.3 °C，仅摘要，取作保守锚，非 `validated`）；`lutealProgesteroneFloorNmolL = 2 nmol/L` 与 `lutealProgesteroneCeilingNmolL = 20 nmol/L` 均为 `design`、`source: null`，只是把孕酮浓度线性饱和映射到 0–1 驱动的工程参数。不建黄体期昼夜振幅减弱、低谷延迟或夜间放大、雌激素修饰、phase 门控、排卵障碍/PCOS 个体差异。

`heatBalance` 记录 `dtMin`（min）、`coreTemperatureStartC` / `effectiveSetpointC` / `airTemperatureC`（°C）、`relativeHumidityPct`（%）、`heatCapacityKcalPerC`（kcal/°C）、`dryExchangeMultiplier` / `evaporationMultiplier`（1）、`baseConductanceKcalMinPerC` / `vasodilationConductanceKcalMinPerC`（kcal/(min·°C)）、`vaporPressureDeficitKpa`（kPa）、`paidSweatMl`（轮初，即上轮已付）、`evaporationLimitMl` / `evaporatedSweatMl`（mL/轮）、`metabolicHeatKcal` / `shiveringHeatKcal` / `dryHeatLossKcal` / `evaporativeHeatLossKcal` / `netHeatKcal`（kcal/轮）、`clamped`（是否改动积分结果）。请求和支付仍由该轮的 `skin.sweatRequestMl` / `skin.sweatVolumeMl` 分别观测：第 N 轮请求，N+1 轮扣体液，N+2 轮用其算蒸发，未蒸发不留存也不返还。

发热偏移只采用本次运行上一成功轮由已启用提供者（`feverDrive`）实际提交的 `setpointOffsetC`；该轮沉默时读 0，普通失败不消耗上一轮的发布，启动补丁不能成为发布。重启首轮（含补算与在途重试）不读旧增量；已有 `heatBalance` 仍是历史记录，不回算。`lutealSetpointOffsetC` 每轮由轮初 `ovaries.progesteroneNmolL` 即时重算，不属于发布采用链。

`skin`、`interoception`、`lungsVentilation` 读取**上一成功轮体温已采用的发热与黄体两个偏移**，在选好旧昼夜/活动阈值后各加一次（不重复相加，也不读 `effectiveSetpointC`）。源停更后体温先回到基线，下游再晚一轮；HPA 和自主冷响应仍读基线。三份主清单都装 `feverDrive`（`organs/human-organs/immune/fever-drive.ts`），只由显式 `set_inflammation` 动作驱动最小炎症设定点偏移，不建病原体、免疫细胞/细胞因子、退热药或诊断；`set_inflammation` 不加入翻译官动作表，也不从文本或环境推断。黄体通道只由 `progesteroneNmolL` 驱动，不按 `phase` 门控，不建昼夜振幅交互、夜间放大或雌激素修饰；发热×周期仅按设计把两偏移相加。本次不把发热或黄体偏移接入 `heart`、`sleepinessMm`、HPA 或 `autonomic`（证据只有方向、无定量系数）。

### `hypothalamusThirst`

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `thirst` | `mm` | 口渴驱动，0–100 mm 代理，正常水合初值 `0 mm`；高渗升高映射自 [`hypothalamus-thirst.ts`](hypothalamus-thirst.ts)，仍非直接血液化验 |
| `osmoticComponentMm` / `volumeComponentMm` | `mm` | M97 新双驱动的原始非负加数（渗透项与容量项，不钳位；初值 `0`；仅用于 `interoception` 份额拆分与标记，不是实测渗透压/容量或独立慢驱动）；旧回退 `lossMl > 0` 时渗透项写等效渗透加数、容量项写 `0`，`lossMl <= 0` 两者写 `0` |

```text
新双驱动（轮初 bodyFluid 提供 plasmaOsmolalityMOsmKg 时；design，保留既有 prior 阈值与斜率）：
  osmoticComponentMm = osmolalitySlopeMmPerMOsmKg × max(0, plasmaOsmolalityMOsmKg − osmolalityThresholdMOsmKg)
  volumeComponentMm  = volumeGainMmPerRelative × max(0, (1 − plasmaVolumeMl / referencePlasmaVolumeMl) − volumeThresholdFraction)
  thirst = clamp(baselineMm + osmoticComponentMm + volumeComponentMm, 0, 100)
旧回退（旧清单/旧 stub 无 plasmaOsmolalityMOsmKg 时，保留原口径）：
  lossMl = referenceFluidVolumeMl − bodyFluid.waterVolumeMl   // 按体重同步缩放 30000 mL（缺失水容积时用 waterDeficit × fluidDeficitScaleMl）
  若 lossMl <= 0：
    osmoticComponentMm = 0, volumeComponentMm = 0
    thirst = baselineMm (= 0)
  否则：
    equivalentOsm = referenceOsmolalityMOsmKg × osmoticPoolReferenceMl / max(1000, osmoticPoolReferenceMl − lossMl)
    osmoticComponentMm = osmolalitySlopeMmPerMOsmKg × max(0, equivalentOsm − osmolalityThresholdMOsmKg)
    volumeComponentMm = 0
    thirst = clamp(baselineMm + osmoticComponentMm, 0, 100)
```

水合稳态基线归 `0 mm`（替代旧版常驻 `50 mm` 虚渴）。新双驱动只读轮初 `bodyFluid.plasmaOsmolalityMOsmKg` 与 `plasmaVolumeMl`，不再使用纯水亏失公式；容量项按裁决后的 D3 口径 `max(0, (1 − PV/参考PV) − 阈值)` 实现（报告 §3 字面式笔误已更正），`volumeThresholdFraction = 0.08`、`volumeGainMmPerRelative = 300 mm`、`referencePlasmaVolumeMl = 2500 mL`（按体重缩放）全部 `design`。`plasmaOsmolalityMOsmKg` 存在但非数值、非有限或为负，或 `plasmaVolumeMl` 缺失/非法时抛错使本轮不写。旧回退保留原等效渗透分支，与 `SRC-HUGHES-2018`（12 项高渗试验荟萃 `n=167`：`285.23 mOsm/kg` 阈值与 `5.4 mm/(mOsm/kg)` 线性斜率，标 `prior`）及 `SRC-CHEUVRONT-2013` 温和脱水期渗透压机制对齐。此字段只表示慢驱动；吸收前快速缓解由 `interoception` 另算，绝不改此驱动或渗透压代理。`osmoticComponentMm` / `volumeComponentMm` 只是同一公式的未钳位原始加数（旧回退在 `lossMl > 0` 时 `osmoticComponentMm` 为等效渗透项、`volumeComponentMm = 0`，`lossMl <= 0` 两者均为 0，`thirst` 仍按原规则钳 `[0, 100]`）；`interoception` 读取缺失、非有限或负值时按 0，不抛错，旧档兼容。

`brainNotify` 的字段：

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `lastSessionId` | `1` | 优先取 `io.boundSessionId`，无绑定时取最近一次带 `sessionId` 的动作所属会话；没有则为 `null` |
| `sessions` | `1` | 每个会话的提醒状态：`lastSentAt`、`backoffStep`、`lastUrgentSentAt`、`urgentBackoffStep`、`lastInvoluntaryVoidedMl`、`lastOrgasmAtSimMin`、`lastAttemptedOrgasmAtSimMin`、`lastSeenAt`、`levels`、`sensations`、`sensationLevels`、`wasSleeping`、`sleepBacklog` |

`sessions` 是内部策略状态，不是生理读数；按 `maxTrackedSessions` 保留最近 32 个会话。每个会话各自保存 `levels`（`{ hunger, fullness, urinary, thirst }`）、`sensations`（17 项扩展体感水位字典）与可选 `sensationLevels`（非标扩展感受水位字典，兼容旧档 0/2/3，4 表示已提醒的显式紧急事件）；每轮只对当前目标会话（优先 `io.boundSessionId`，否则本轮最后带 `sessionId` 的动作，再否则持久化的 `lastSessionId`）按当轮观测调和，其他会话不被当轮观测改写。`lastKind` / `lastLevel` 保留兼容旧档迁移。旧会话缺少 `levels` 时按 `lastKind/lastLevel` 惰性补出对应信号的水位；顶层 `initialState` 为 `{ lastSessionId: null, sessions: {} }`。

## 3. 输入与方程

输入均来自同一轮的轮初快照；缺失或非有限时按默认值处理：

| 输入 | 含义 | 缺失 / 非有限默认值 |
| --- | --- | --- |
| `stomachSensory.mechanical` | 胃壁机械感受代理，0–1；不是张力或神经放电 | 0 |
| `stomachSensory.overfullnessMm` | 胃过充盈胀感代理，0–100 mm（胃内容量 1000–3000 mL 线性区间，M49）；不是胃内压、疼痛或临床胃扩张测量 | 0 |
| `stomachGhrelin.relativeConcentration` | 相对饥饿素浓度；餐间基准 1、餐后谷值 0.5，空腹时可高于 1（工程上升，目标约 1.8）；不是 `ng/mL` | 1 |
| `duodenum.nutrientExposure` | 十二指肠近期营养暴露代理，`kcal/min`；不是吸收速率或血糖；M50 肠促胰素项与 M95 延迟饱腹/停餐驱动共用同一轮初读数 | 0 |
| `energyBalance.leptinRelative` | 慢脂肪存量瘦素相对代理，单位 1（M92 一期；可选轮初读取，不是实测 leptin `ng/mL`、瘦素受体或瘦素抵抗；M95 二期另供 `reward` 餐食增益调制） | `null`（调制项按 0） |
| `hypothalamusThirst.thirst` | 轮初下丘脑慢口渴驱动，0–100 mm 代理 | 0 |
| `hypothalamusThirst.osmoticComponentMm` / `volumeComponentMm` | 轮初下丘脑口渴驱动的原始渗透/容量加数（mm，未钳位；M97 仅用于把既有 `thirst` 拆成份额与标记，不新增慢驱动） | 缺失、非有限或负按 0（旧档/旧清单等价于 `share = 0`，全部读数归入 `osmoticThirstMm`） |
| `stomach.deliveredWaterMl` / `lastIntakeAt` | 上一轮已提交的实际入胃水量（mL）；原时间戳仅核对轮次 | 无新鲜入胃水观测时不加剂量 |
| `bladder.volumeMl` | 轮初膀胱体积，mL；不是压力 | 0 |
| `uterus.crampMm` | 子宫痉挛代理，0–100 mm；不是疼痛测量、VAS 实测或临床痛经分级。仅女性清单加载 | 0 |
| `mammaryGlands.fullnessMm` | 乳腺胀奶代理，0–100 mm；受 `nsfwLactation` 开关门控（未配置时回退旧版 `nsfw`）。仅女性清单加载 | 0 |
| `sexualResponse.arousalMm` / `afterglowMm` | 性反应周期唤醒与余韵代理，0–100 mm；受 `nsfwSexual` 开关门控（未配置时回退旧版 `nsfw`）。三份清单均可加载 | 0 |
| `bloodOxygen.oxygenDeficit` | 血氧池未满足氧需比例，0–1；不是血气分压、血氧饱和度或组织缺氧量。根清单加载 | 0 |
| `adrenal.cortisolNmolL` | 皮质醇浓度的物理标度代理（`nmol/L`，基线 `180 nmol/L`）；本脚本除以 180 转为相对量，仍非实测皮质醇 | 0 |
| `pineal.melatoninRelative` | 褪黑素相对量，0–2，1 为工程基线；不是褪黑素浓度、光照剂量或睡眠测量。根清单加载 | 0 |
| `sleep.sleepPressureMm` | Process S 睡眠压力代理，0–100 mm；加载时与 `pineal`、`sleepInertiaMm` 及清醒拮抗/松弛助眠偏置共同决定 `sleepinessMm` | 未加载时回退纯 `pineal` 公式；已加载但缺字段按 0 |
| `salivaryGlands.mouthMoistureMm` | 口腔湿润度代理，0–100 mm；不是口腔黏膜湿度、唾液流率或口干量表。根清单加载 | 缺失时 `dryMouthMm = 0`（不按最大口干） |
| `testes.testosteroneRelative` / `ovaries.estradiolPmolL` / `ovaries.progesteroneNmolL` | 男性睾酮相对量 / 女性卵巢 E2(`pmol/L`) 与 P4(`nmol/L`)；与 `reward`、`pituitary.prolactinNgMl` 共同决定受 `nsfwSexual` 门控的 `libidoMm`（未配置时回退旧版 `nsfw`） | 未加载或关闭时对应性驱动为 0 |
| `reward.wantingMm` / `hedonicMm` / `satietyMm` | 中枢奖赏欲望、享乐与饱足抑制 0–100 mm 代理 | 25 / 15 / 0（无叠加偏置） |
| `esophagus.chokingMm` | 食管呛咳风险代理，0–100 mm；只留在 `discomfort` 第七路，不单独输出或通知。根清单加载 | 0 |
| `colon.bowelUrgencyMm` / `colon.stoolG` | 结肠便意代理 0–100 mm 与粪便量 g；优先读 `bowelUrgencyMm` | 0 |
| `thermoregulation.coreTemperatureC` | 核心温度代理，°C；不是实测核心体温、皮肤温度或临床分级。根清单加载 | 37 |
| `bloodCalcium.mgDl` | 血钙浓度代理，mg/dL；不是实验室参考区间。三份清单均已挂载 | 9.5 |
| `glucose.concentrationMgDl` | 血糖浓度代理，mg/dL；用于计算 `hypoglycemiaMm`。根清单加载 | 缺失/非有限时 `hypoglycemiaMm = 0` |
| `heart.heartRatePerMin` / `blood.systolicMmHg` / `physicalActivity` | 心率、收缩压与活动状态；用于计算 `palpitationMm`（中高强度运动中屏蔽静止心动过速项） | 缺失/非有限对应分量为 0 |
| `skin.sweatVolumeMl` | 本轮前出汗到账体积，mL；用于换算瞬时汗率并叠加到 `sweatDampMm` | 0 |
| `muscleHead` / `muscleTrunk` / `muscleLimbs.glycogenG` | 三分区肌糖原储量，g（按 `scaleByBodyWeight` 缩放 15 / 135 / 150 g 基线）；用于计算 `muscleFatigueMm` | 未加载区域跳过（无已加载区域则亏空为 0） |

先钳输入：`M = clamp(mechanical, 0, 1)`、`F_o = clamp(finiteOr(overfullnessMm, 0), 0, 100)`、`G = max(0, relativeConcentration)`、`N = max(0, nutrientExposure)`；其余 19 项与 `discomfort` 见 §2。然后：

```text
L        = 轮初 energyBalance.leptinRelative 为有限数且 >= 0 ? energyBalance.leptinRelative : null
           // 部位/字段缺失、null、非有限或负数按无调制；M92 一期默认关闭
leptinDelta = L === null ? 0 : L − 1
energyToneMm = clamp(energyToneBaselineMm + energyToneLeptinGain × leptinDelta, 0, 100)
delayedPrev = clamp(finiteOr(prev.delayedSatietyMm, 0), 0, 100)
delayedTarget = clamp(delayedSatietyGainMm × N / delayedSatietyReferenceExposureKcalPerMin, 0, 100)
delayedHalfTime = delayedTarget > delayedPrev ? delayedSatietyAttackHalfTimeMin : delayedSatietyReleaseHalfTimeMin
delayedSatietyMm = dtMin <= 0 ? delayedPrev
                              : clamp(delayedTarget + (delayedPrev − delayedTarget) × 2^(−dtMin / delayedHalfTime), 0, 100)
mealTerminationDriveMm = clamp(max(0, delayedSatietyMm − mealTerminationOnsetMm) × mealTerminationGain, 0, 100)
hunger   = clamp(hungerBaseline   + hungerGhrelinGain   × (G − 1)
                                  + hungerMechanicalGain × M
                                  + hungerNutrientGain   × N
                                  − hungerLeptinSuppressionGain × leptinDelta, 0, 100)
fullness = clamp(fullnessBaseline + fullnessGhrelinGain × (G − 1)
                                  + fullnessMechanicalGain × M
                                  + fullnessOverfullnessGainMmPerMm × F_o
                                  + fullnessNutrientGain   × N
                                  + fullnessIncretinGain   × N / (N + incretinHalfSaturationKcalPerMin)
                                  + fullnessLeptinGain     × leptinDelta
                                  + fullnessDelayedSatietyGain × delayedSatietyMm,
                                  0, 100)
```

`F_o` 是过充盈胀感软读（M49）：`stomachSensory.overfullnessMm`（胃内容量 1000–3000 mL 区间的
0–100 mm 线性胀感，见 [`stomach` README](../stomach/README.md)），补机械读数在 500 mL 参考量
饱和后「5 L 与 1.2 L 相同」的过充盈盲区。它只进 `fullness`（默认增益 0.5 mm/mm，`design`、
`source: null`），不进 `hunger`、不新增 `discomfort` 通道——过饱仍由既有 `fullness` 路进入
`discomfort`。`stomachSensory` 未加载或字段缺失/非有限按 0；增益设 0 时与旧轨迹逐点一致。

`fullness` 末项是肠促胰素（GLP-1/CCK）饱腹增益（M50 切片，`design`）：由轮初 `duodenum.nutrientExposure`（kcal/min 一阶滤波）直接驱动，`fullnessIncretinGain` 是渐近幅值（默认 `0` = 关闭，关掉后与旧公式逐点一致），半饱和常数默认 `8 kcal/min`（与 `reward.ts` 的 mealDrive 工程尺度一致）。它只是同一营养暴露读数上的一个非线性工程形状，没有 GLP-1/CCK 浓度状态或剂量-响应测量支撑；不建浓度状态、不动胃排空、不动胆囊。

- **瘦素慢反馈调制（M76/M92 一期，`design`，默认关闭）：** `interoception` 可选轮初读取 `energyBalance.leptinRelative`（读取契约声明 `optionalPart: true, optionalField: true, fallback: null`，单位 `1`），按 `ΔL = L === null ? 0 : L − 1` 调制：`hunger += −hunger.leptinSuppressionGain × ΔL`、`fullness += fullness.leptinGain × ΔL`。两个增益 `interoception.hunger.leptinSuppressionGain`、`interoception.fullness.leptinGain` 均为 `0` / `design` / `source: null`、要求非负有限；默认 0 关闭时旧公式逐位不变（`L` 缺失、`null`、非有限或负数同样不加项）。数值方向仅由摘要级候选笔记支撑（高 leptin → hunger 降、fullness 升；减重后相对低 leptin → 反向：`SRC-CONSIDINE-1996`、`SRC-MAFFEI-1995`、`SRC-FAROOQI-2002`、`SRC-ROSENBAUM-2008`、`SRC-FAROOQI-2007`，均在 `references/notes/` 或 `energy-balance/references/notes/`，`results_seen`、非 `validated`），无人体 `mm/1` 剂量-响应系数。该层不新增字段/状态/动作/通知；时序为轮初快照：`energyBalance` 第 N 轮提交的 `leptinRelative` 最早第 N+1 轮进入 `interoception`（缺 `energyBalance` 部位中性回退）。M76 第二/三阶段其余项见下条与下下条（M95/M96 已实现，默认关闭或默认中性 `design` 参数）；不建 GLP-1/PYY/CCK 激素状态或自动进食。

- **延迟饱腹与停餐驱动（M95 二期，`design`，默认关闭）：** `interoception` 的 `delayedSatietyMm` 从自身上一轮状态 `clamp(finiteOr(prev.delayedSatietyMm, 0), 0, 100)`（旧档缺失按 0）接续，目标 `clamp(delayedSatiety.gainMm × N / delayedSatiety.referenceExposureKcalPerMin, 0, 100)`（`N` 即轮初 `duodenum.nutrientExposure`，缺失/非有限/负数按 0，沿用既有 `reads` 声明 `optionalPart: true, fallback: 0`）；`target > prev` 时取 `attackHalfTimeMin`（默认 `30 min`），否则取 `releaseHalfTimeMin`（默认 `90 min`），按一阶趋近 `target + (prev − target) × 2^(−dtMin / halfTime)` 后钳 `[0, 100]`，`dtMin <= 0` 保持 `prev`。`mealTerminationDriveMm = clamp(max(0, delayedSatietyMm − mealTermination.onsetMm) × mealTermination.gain, 0, 100)`（默认 `onsetMm = 30`、`gain = 1`）。`delayedSatiety.fullnessGain` 默认 `0`，显式非 0 时才把 `fullnessGain × delayedSatietyMm` 加入既有 `fullness` 后重钳 `[0, 100]`。七个新参数全部 `design`、`source: null`、`value >= 0` 或正有限/范围内，无人体剂量-响应标定；默认 `gainMm = 0` 时 `delayedSatietyMm`、`mealTerminationDriveMm` 恒为 0、`fullness` 与旧公式逐位一致。**双计 guard：** 若 `interoception.fullness.incretinGain > 0`、`interoception.delayedSatiety.gainMm > 0` 与 `interoception.delayedSatiety.fullnessGain > 0` 同时为正，装载期直接抛错并在消息中列出三个参数 ID 与 `cannot all be positive`，避免两条营养暴露饱腹项重复计入；任一项为 0 时允许其余组合。该层不读/写 `smallIntestine.incretinRelative`、激素池或胃排空，不写 `hunger`、`discomfort`、`sensations` 或通知；`mealTerminationDriveMm` 仅被 `body_state` 的 `hunger` 区读作零数字定性提示（`> 20 mm` 追加“渐渐有些够了…” mild 句、`> 60 mm` 追加“明显吃够了…停筷” marked 句，默认 0 不出现），不自动停餐、不调用 `body_act`，也不改变 `steadyMessageForArea`/`FOCUS_ONLY_AREAS`。**餐食奖赏增益（`reward.ts`）：** `reward` 新增可选轮初软读 `energyBalance.leptinRelative`（`reads.fields` 声明 `optionalPart: true, optionalField: true, fallback: null`，单位 `1`），与 `interoception` 同口径取 `L = 有限且 >= 0 的读数 ? 读数 : null`、`ΔL = L === null ? 0 : L − 1`；两项默认 `0` / `design` / `source: null` 增益仅在既有餐食目标内计算 `effectiveMealSatietyGainMm = max(0, mealSatietyGainMm + leptinMealSatietyGainMm × ΔL)` 与 `effectiveMealHedonicGainMm = max(0, mealHedonicGainMm − leptinMealHedonicSuppressionGainMm × ΔL)`，分别替换 `satietyTarget` 与 `hedonicTarget` 中的 `mealSatietyGainMm × mealDrive` / `mealHedonicGainMm × mealDrive`；`prlSatietyHold`、运动/催产素/应激项、`mealDrive`、胃饥饿素、胰岛素与 `wantingTarget` 公式不变（`wantingMm` 只经既有 `−0.55 × satietyMm` 间接响应），不新增直接 leptin→wanting 项。高 `L` 提高餐食饱足增益、降低餐食享乐增益，低 `L` 反向，有效增益下限 0 钳位；`L` 缺失/`null`/非有限/负数或两项增益默认 0 时旧目标逐位不变。该层不新增字段、状态、动作或通知。

- **精力基调与冷热寻求（M76/M96 第三阶段，`design`，默认中性）：** `energyToneMm = clamp(energyTone.baselineMm + energyTone.leptinGain × ΔL, 0, 100)`（默认基线 `50 mm`、增益 `0`，无 `energyBalance.leptinRelative` 或默认关闭时恒为 50；`L` 缺失/null/非有限/负数按 `ΔL = 0`），与 M92 瘦素调制共用轮初 `L` 与 `ΔL` 口径，不新建激素状态；仅为主观精力体感工程代理，不是能耗、血糖、睡眠或疲劳量表。`warmthSeekingMm = clamp(thermalSeeking.coldGain × max(0, coldMm − thermalSeeking.coldOnsetMm), 0, 100)`、`coolingSeekingMm = clamp(thermalSeeking.heatGain × max(0, heatMm − thermalSeeking.heatOnsetMm), 0, 100)` 在同轮既有 `heatMm`/`coldMm`（已继承发热/黄体偏移与既有阈值）之后计算，默认 onset `20 mm`、gain `1`；不改 `heatMm`/`coldMm`、`thermoregulation`/核心温、衣物或气候，不写 `discomfort`/`sensations`/通知，不自动穿衣、调温或触发行为。六项参数均 `design`、`source: null`（`energyTone.baselineMm`、`thermalSeeking.*OnsetMm` 须有限且在 `[0, 100]`，三项增益须有限且 `>= 0`），无人体剂量-响应或阈值证据；方向候选仅摘要级 `SRC-SCHLADER-2010`、`SRC-KINGMA-2014`、`SRC-VALENZA-2024` 等（`references/notes`，`results_seen`，非 `validated`）。`body_state` 的 `metabolism` 区按 `energyToneMm` 越出 40–60 中性带追加零数字精力句（`<=40 mild`、`<=30 marked`、`<=15 strong` 与 `>=60 mild`、`>=70 marked`、`>=85 strong`；40–60 不出现），`temperature` 区按 `warmthSeekingMm`/`coolingSeekingMm` 越 `20/60 mm` 追加零数字添衣/寻凉动机句（`>=20 mild`、`>=60 marked`），默认中性状态不出现；不改 `steadyMessageForArea`/`FOCUS_ONLY_AREAS` 或 aliases，不自动行为或通知。

各感受输出互不串写：`thirst` 不参与饥饿/饱满方程，其余读数也不参与；`discomfort` 只读本轮已算出的七路感受及非标扩展贡献取最大值，不回写它们；独立读数（除已写入 `discomfort` 的 `uterineCrampMm` / 乳腺 / 食管外）不进入 `discomfort`。输入到输出有**一轮偏移**（这是 `interoception` 自身的偏移；`notify` 在它之上再晚一轮，见 §8）：同一轮的摄入先由胃脚本记账，下一轮的轮初快照里才出现新的 `mechanical`、`relativeConcentration` 与 `nutrientExposure`；其余上游部位本轮写出的状态同样最早下一轮才被体感读到，不会同轮。

`G = 1` 只是餐间基准，不是上限：`stomachGhrelin` 按距上次含能摄入的分钟数做工程上升，长期无含能摄入时 `G` 可从 1 升到约 1.8。在机械与营养输入为 0 时，按现有权重，`hunger = 50 + 20 × (G − 1)` 只随之进入 65 mm 明显档——空腹 20 h 约为 `G = 1.79`、`hunger ≈ 66 mm`（`hungerGhrelinGain = 20`），85 mm 强档不可达；空腹曲线本身是 `design`，不是人体标定。

## 4. 参数

| 参数 ID | 值 | 单位 | 状态 | 来源 |
| --- | --- | --- | --- | --- |
| `interoception.hunger.baselineMm` | 50 | `mm` | `design` | — |
| `interoception.fullness.baselineMm` | 0 | `mm` | `design` | — |
| `interoception.hunger.ghrelinGain` | 20 | `mm/1` | `design` | — |
| `interoception.fullness.ghrelinGain` | -20 | `mm/1` | `design` | — |
| `interoception.hunger.mechanicalGain` | -20 | `mm/1` | `design` | — |
| `interoception.fullness.mechanicalGain` | 43 | `mm/1` | `design` | — |
| `interoception.fullness.overfullnessGainMmPerMm` | 0.5 | `mm/mm` | `design` | — |
| `interoception.hunger.nutrientGain` | -5 | `mm/(kcal/min)` | `design` | — |
| `interoception.fullness.nutrientGain` | 10 | `mm/(kcal/min)` | `design` | — |
| `interoception.fullness.incretinGain` | 0 | `mm` | `design` | — |
| `interoception.fullness.incretinHalfSaturationKcalPerMin` | 8 | `kcal/min` | `design` | — |
| `interoception.hunger.leptinSuppressionGain` | 0 | `mm/1` | `design` | — |
| `interoception.fullness.leptinGain` | 0 | `mm/1` | `design` | — |
| `interoception.delayedSatiety.gainMm` | 0 | `mm` | `design` | — |
| `interoception.delayedSatiety.referenceExposureKcalPerMin` | 8 | `kcal/min` | `design` | — |
| `interoception.delayedSatiety.attackHalfTimeMin` | 30 | `min` | `design` | — |
| `interoception.delayedSatiety.releaseHalfTimeMin` | 90 | `min` | `design` | — |
| `interoception.delayedSatiety.fullnessGain` | 0 | `mm/mm` | `design` | — |
| `interoception.mealTermination.onsetMm` | 30 | `mm` | `design` | — |
| `interoception.mealTermination.gain` | 1 | `mm/mm` | `design` | — |
| `interoception.energyTone.baselineMm` | 50 | `mm` | `design` | — |
| `interoception.energyTone.leptinGain` | 0 | `mm/1` | `design` | — |
| `interoception.thermalSeeking.coldOnsetMm` | 20 | `mm` | `design` | — |
| `interoception.thermalSeeking.coldGain` | 1 | `mm/mm` | `design` | — |
| `interoception.thermalSeeking.heatOnsetMm` | 20 | `mm` | `design` | — |
| `interoception.thermalSeeking.heatGain` | 1 | `mm/mm` | `design` | — |
| `interoception.thirst.fallbackMm` | 0 | `mm` | `design` | `SRC-HUGHES-2018` |
| `interoception.thirst.oralReliefHalfTimeMin` | 2（范围 [0.5, 10]） | `min` | `design` | — |
| `interoception.thirst.oralReliefHalfDoseMl` | 20（范围 [5, 250]） | `mL` | `design` | — |
| `interoception.thirst.volumeMarkedMm` | 5（范围 [0, 100]） | `mm` | `design` | — |
| `interoception.thirst.volumeShareThreshold` | 0.5（范围 [0, 1]） | `1` | `design` | — |
| `interoception.thirst.oralReliefMarkedMm` | 5（范围 [0, 100]） | `mm` | `design` | — |
| `interoception.muscleFatigue.halfTimeMin` | 30 | `min` | `design` | — |
| `interoception.muscleFatigue.exerciseGainMmPerMin` | 2.1 | `mm/min` | `design` | — |
| `interoception.muscleFatigue.depletionWeight` | 0.5 | `1`（以百分刻度换算为 mm） | `design` | — |
| `interoception.muscleFatigue.enduranceRelief` | `null` | `1`（范围 `[0, 2]`） | `unset` | — |
| `interoception.muscleFatigue.recoveryDebtProlongation` | `null` | `1`（范围 `[0, 4]`） | `unset` | — |
| `interoception.urinaryUrgency.referenceVolumeMl` | 410 | `mL` | `design` | `SRC-DEWACHTER-2003` |
| `interoception.discomfort.onsetMm` | 70 | `mm` | `design` | — |
| `interoception.sweatDamp.halfTimeMin` | 5 | `min` | `design` | `SRC-KENNY-2008` |
| `interoception.sweatDamp.referenceEvapRateMlMin` | 4.5 | `mL/min` | `design` | `SRC-CRAMER-2019` |
| `interoception.libido.maleMaxMm` | 56.25 | `mm` | `design` | — |
| `interoception.libido.maleHalfSaturationRelative` | 0.5 | `1` | `design` | — |
| `interoception.libido.maleHillCoefficient` | 3 | `1` | `design` | — |
| `interoception.stress.sympatheticWeight` | 0.9 | `1` | `design` | — |
| `interoception.stress.cortisolReferenceNmolL` | 180（范围 `[80, 400]`） | `nmol/L` | `design` | `SRC-KEENAN-2004`（仅摘要参考量级，非阈值） |
| `interoception.stress.cortisolGainMmPerRatio` | 50（范围 `[0, 100]`） | `mm/1` | `design` | — |
| `interoception.pain.inflammatoryMaxMm` | 40（范围 `[0, 100]`） | `mm` | `design` | `SRC-WEGNER-2014`（方向/保守上限，非幅度拟合） |
| `interoception.pain.uterineCrampGain` | 1（范围 `[0, 2]`） | `1` | `design` | — |
| `interoception.pain.bowelDiscomfortGain` | 1（范围 `[0, 2]`） | `1` | `design` | — |

`interoception.thirst.oralReliefHalfTimeMin`、`interoception.thirst.oralReliefHalfDoseMl`、`interoception.muscleFatigue.halfTimeMin`、`interoception.fullness.incretinHalfSaturationKcalPerMin`、`interoception.libido.maleHalfSaturationRelative` 与 `interoception.libido.maleHillCoefficient` 必须为正有限数（分母或正指数）。覆盖不满足时由 `interoception.ts` 在装载时报出具体参数 ID，Gateway 不会就绪；修正该覆盖后再启动，不会静默代用默认值或留到心跳反复重试。原疲劳半时范围为 `[1, 240] min`，没有约定 `0` 的特殊语义。这是这六项的局部校验，不改变通用参数系统。M97 三项 `interoception.thirst.volumeMarkedMm`（默认 `5`，`[0, 100]`）、`interoception.thirst.volumeShareThreshold`（默认 `0.5`，`[0, 1]`）与 `interoception.thirst.oralReliefMarkedMm`（默认 `5`，`[0, 100]`）同样 `design`、`source: null`：缺键或 `null` 回退脚本默认（兼容旧 v3 冻结参数文件），显式覆盖须为有限数且落在范围，非法（负值、越界、非有限或类型错误）由 `interoception.ts` 装载抛 `Parameter <id> must be a finite number in [min, max]` 并拒绝启动；它们只切换 `body_state` / `brainNotify` 既有零数字文案与体感标记，是工程设定，不是人体阈值或 `validated`。新增 `interoception.muscleFatigue.enduranceRelief`（`[0, 2]`）与 `interoception.muscleFatigue.recoveryDebtProlongation`（`[0, 4]`）默认 `null`（`unset`）；非 `null` 时须为有限数且落在各自范围，否则由 `interoception.ts` 装载报 `Parameter <id> must be null or a finite number in [min, max]`；`null` 关闭该路并保持旧公式。M92 新增的 `interoception.hunger.leptinSuppressionGain` 与 `interoception.fullness.leptinGain` 默认 `0`（`design`、`source: null`），非 `null` 时须为有限非负数（`>= 0`，无硬性上限；负值在装载期抛 `must be a finite non-negative number`），默认/显式 0 关闭并保持旧公式。M95 二期新增七项同样默认 `design`、`source: null`：`delayedSatiety.gainMm` 与 `mealTermination.gain` 须为有限非负数（负值装载抛 `must be a finite non-negative number`）；`delayedSatiety.referenceExposureKcalPerMin`、`attackHalfTimeMin` 与 `releaseHalfTimeMin` 须为正有限数（`<= 0` 装载抛 `must be a finite positive number`）；`delayedSatiety.fullnessGain` 须落在 `[0, 2]`、`mealTermination.onsetMm` 须落在 `[0, 100]`（越界装载抛 `must be a finite number in [min, max]`）。双计 guard：若 `interoception.fullness.incretinGain > 0`、`interoception.delayedSatiety.gainMm > 0` 与 `interoception.delayedSatiety.fullnessGain > 0` 同时成立，装载期抛错并列出三个参数 ID 与 `cannot all be positive`；任一项为 0 时允许其余组合。`reward` 的 `leptinMealSatietyGainMm` 与 `leptinMealHedonicSuppressionGainMm` 同样须为有限非负数，负值装载抛 `Parameter <id> must be a finite non-negative number`。M76/M96 六项新增默认 `design`、`source: null`：`energyTone.baselineMm` 与 `thermalSeeking.coldOnsetMm` / `heatOnsetMm` 须为有限数且在 `[0, 100]`（非有限或越界装载抛 `must be a finite number in [min, max]`）；`energyTone.leptinGain`、`thermalSeeking.coldGain` / `heatGain` 须为有限非负数（负值装载抛 `must be a finite non-negative number`）。M98 五项新增参数：`interoception.stress.cortisolReferenceNmolL`（默认 `180`，`[80, 400]`，`design`，`source: SRC-KEENAN-2004`）、`interoception.stress.cortisolGainMmPerRatio`（默认 `50`，`[0, 100]`，`design`，`source: null`）、`interoception.pain.inflammatoryMaxMm`（默认 `40`，`[0, 100]`，`design`，`source: SRC-WEGNER-2014`）、`interoception.pain.uterineCrampGain`（默认 `1`，`[0, 2]`，`design`，`source: null`）与 `interoception.pain.bowelDiscomfortGain`（默认 `1`，`[0, 2]`，`design`，`source: null`）；缺键或 `null` 回退脚本默认（兼容旧 v3 冻结参数文件），显式覆盖须为有限数且落在各自范围，非法（负值、越界、非有限或类型错误）由 `interoception.ts` 装载抛 `Parameter <id> must be a finite number in [min, max]` 并拒绝启动。既有 `interoception.stress.sympatheticWeight = 0.9`（`[0, 2]`，`design`，`source: null`）语义改为交感→`acuteStressMm` 的权重，默认值与旧式逐位等价；该组参数只改 `acuteStressMm` / `slowStressMm` / `stressMm` / `painMm` 与 `body_state` 文案，不写其他部位、不新增动作或通知，不是人体测量或 `validated`。

前九个参数、不适起始值、肠促胰素两项、M92 两项瘦素调制增益、M95 七项延迟饱腹/停餐参数、M76/M96 六项精力基调/冷热寻求参数、M97 三项口渴拆分/标记参数、M98 五项应激分解/疼痛参数、成年男性性欲曲线三项与 `reward` 两项瘦素餐食增益的 `status` 均为 `design`，`source` 均为 `null`；尿意参考量也标 `design`，只挂测压队列量级的登记，不是人体测量、自然阈值或独立验证。这些增益与常数都是工程假设：过充盈增益 `overfullnessGainMmPerMm` 只作用于 `fullness`（0.5 mm/mm 使 1.2 L 胀感贡献 5 mm、2 L 贡献 25 mm、5 L 封顶 50 mm），是 M49 为区分机械饱和后的大胃容量加的工程读数项；肠促胰素（GLP-1/CCK）链没有浓度状态，`fullnessIncretinGain` / `incretinHalfSaturationKcalPerMin` 只是轮初营养暴露读数上的工程饱和形状（M50 切片），不是 GLP-1/CCK 浓度或剂量-响应人体测量，胃排空与胆囊也不受它影响；成年男性性欲三项（`maleMaxMm = 56.25 mm`、`maleHalfSaturationRelative = 0.5`、`maleHillCoefficient = 3`）构成有界 Hill 曲线，使正常点 `testosteroneRelative = 1` 保持 `50 mm` 基线、正常范围趋于平缓、低值区仍明显下降，其阈值仅为工程形状参数，不是临床低睾酮标准，非男性卵巢路径与即时唤起模块保持不变。`sexualArousalMm`、`mammaryFullnessMm`、`hedonicCalmMm`、`dyspneaMm`、`sleepinessMm`、`dryMouthMm`、`heatMm`、`coldMm`、`hypocalcemiaMm`、`hypercalcemiaMm` 及非男性 `libidoMm` 均不往 `interoception.parameters.json` 新增参数（各自读取上游参数产出的状态；性反应参数随 M55 迁至内容仓 `dsh-body-nsfw`（`organs/human-organs/sexual-response/`），奖赏参数归 `reward.parameters.json`，血氧参数归 [`blood-oxygen`](../../human-compartments/blood-oxygen/README.md)，皮质醇、褪黑素、唾液、睾丸、卵巢、结肠与血钙参数分别归 [`adrenal`](../adrenal/README.md)、[`pineal`](../pineal/README.md)、[`salivary-glands`](../salivary-glands/README.md)、[`testes`](../testes/README.md)、[`ovaries`](../ovaries/README.md)、[`colon`](../colon/README.md) 与 [`calcium`](../../human-compartments/calcium/README.md)）；`stressMm` / `acuteStressMm` / `slowStressMm` 由 M98 三项 stress 参数控制，`painMm` 由 M98 三项 pain 参数控制。`muscleFatigueMm` / `muscleFatigueAcuteMm` 在 M90 新增的两项可选门控参数 `enduranceRelief` / `recoveryDebtProlongation` 同样为 `value: null, status: unset, source: null`，仅显式覆盖非 `null` 时读取可选 `muscleCondition.enduranceIndex` / `recoveryDebt`，默认 `null` 时旧公式逐位不变；证据仅方向候选（见上文疲劳恢复条），不是人体默认值或 `validated`。

### `hypothalamus-adh.parameters.json`

| 参数 ID | 值 | 单位 | 状态 | 来源 |
| --- | --- | --- | --- | --- |
| `hypothalamusAdh.timeConstantMin` | 10 | `min` | `design` | — |
| `hypothalamusAdh.deficitGain` | 1 | `1/1` | `design` | — |
| `hypothalamusAdh.volumeGain` | 0.5 | `1/1` | `design` | — |
| `hypothalamusAdh.relativeMinimum` | 0 | `1` | `design` | — |
| `hypothalamusAdh.relativeMaximum` | 3 | `1` | `design` | — |
| `hypothalamusAdh.circadianAmplitudeRelative` | 0.5 | `1` | `design` | `SRC-BEGLINGER-2017`（由 copeptin 峰/谷/均值推导，非 AVP 直接测量；不确定区间 `[0.25, 0.9]`；null/0 关闭） |
| `hypothalamusAdh.circadianPeakHour` | 3.0 | `h` | `design` | `SRC-FORSLING-1998`（本地钟表小时 `[0, 24)`；02:00–04:00 窗口中心的混合相位；null 关闭） |
| `hypothalamusAdh.osmoticThresholdMOsmKg` | 284.3 | `mOsm/kg` | `design` | 阈值语义参考 `SRC-HUGHES-2018`（`design` 数值） |
| `hypothalamusAdh.osmoticSlopeRelativePerMOsmKg` | 0.15 | `1/(mOsm/kg)` | `design` | — |
| `hypothalamusAdh.plasmaVolumeThresholdFraction` | 0.08 | `1` | `design` | — |
| `hypothalamusAdh.volumePlasmaGainRelative` | 2 | `1` | `design` | — |
| `hypothalamusAdh.referencePlasmaVolumeMl` | 2500 | `mL` | `design` | 按体重缩放 |

以上十二项参数状态均 `design`：既有五项 `source: null`，两项昼夜参数按表登记来源（振幅由文献推导、峰相为窗口中心），新增五项双驱动参数中 `osmoticThresholdMOsmKg` 的阈值语义参考 `SRC-HUGHES-2018`（数值仍为 `design`）、其余 `source: null`；均不是 AVP 直接拟合或 `validated`（无独立实机验收前仍不称 `validated`）。

### `hypothalamus-thirst.parameters.json`

| 参数 ID | 值 | 单位 | 状态 | 来源与说明 |
| --- | --- | --- | --- | --- |
| `hypothalamusThirst.baselineMm` | 0 | `mm` | `design` | `SRC-HUGHES-2018`（正常水合基线归零） |
| `hypothalamusThirst.referenceOsmolalityMOsmKg` | 285.23 | `mOsm/kg` | `design` | `SRC-HUGHES-2018`（工程参考渗透压起点） |
| `hypothalamusThirst.osmolalityThresholdMOsmKg` | 285.23 | `mOsm/kg` | `prior` | `SRC-HUGHES-2018`（12 项试验荟萃 `n=167` 口渴起始渗透压阈值） |
| `hypothalamusThirst.osmolalitySlopeMmPerMOsmKg` | 5.4 | `mm/(mOsm/kg)` | `prior` | `SRC-HUGHES-2018`（越阈后线性 VAS 斜率 `0.54 ± 0.07 cm/(mOsm/kg)`） |
| `hypothalamusThirst.osmoticPoolReferenceMl` | 30000 | `mL` | `design` | `SRC-CHEUVRONT-2013`（按体重缩放，锚定 `bodyFluid.referenceVolumeMl` 等效渗透容积） |
| `hypothalamusThirst.volumeThresholdFraction` | 0.08 | `1` | `design` | — |
| `hypothalamusThirst.volumeGainMmPerRelative` | 300 | `mm` | `design` | — |
| `hypothalamusThirst.referencePlasmaVolumeMl` | 2500 | `mL` | `design` | 按体重缩放 |

两项高渗口渴曲线实测统计量（`osmolalityThresholdMOsmKg` 与 `osmolalitySlopeMmPerMOsmKg`）标 `prior`，其余折算容积、容量项参数与 ADH 双驱动参数标 `design`、`source: null`（无独立实机验收前仍不称 `validated`）；ADH 昼夜两项见上表，另标 `design` 并登记来源。

### `thermoregulation.parameters.json`

| 参数 ID | 值 | 单位 | 状态 | 来源与说明 |
| --- | --- | --- | --- | --- |
| `thermoregulation.setpointC` | 37 | `°C` | `design` | — |
| `thermoregulation.heatCapacityKcalPerC` | 60 | `kcal/°C` | `design` | —（按体重缩放） |
| `thermoregulation.metabolicFactor` | 0.005 | `kcal/mL` | `design` | — |
| `thermoregulation.shiveringGain` | 2 | `kcal/(min·°C)` | `design` | —（按体重缩放） |
| `thermoregulation.lossGain` | 0.104167 | `kcal/(min·°C)` | `design` | —（按体重缩放） |
| `thermoregulation.evaporationKcalPerMl` | 0.58 | `kcal/mL` | `design` | —（只作用于已蒸发量） |
| `thermoregulation.evaporationReferenceTemperatureC` | 32 | `°C` | `design` | `source: null`（求饱和压的固定参考面，不是皮温） |
| `thermoregulation.evaporationConductanceMlMinPerKpa` | 3 | `mL/(min·kPa)` | `design` | `source: null`（75 kg、无附加衣层的工程导湿系数；按体重缩放） |
| `thermoregulation.circadianAmplitudeC` | 0.25 | `°C` | `design` | —（昼夜余弦调定点振幅） |
| `thermoregulation.circadianPeakHour` | 17 | `h` | `design` | —（傍晚调定点峰值钟点） |
| `thermoregulation.sleepSetpointOffsetC` | 0.2 | `°C` | `design` | —（睡期调定点下调） |
| `thermoregulation.vasodilationGain` | 0.5 | `kcal/(min·°C)` | `design` | `SRC-KRAUCHI-1994`（工程占位，按体重缩放） |
| `thermoregulation.maxVasodilationKcalMin` | 0.55 | `kcal/min` | `design` | `SRC-CRAMER-2019`（沿用按体重缩放的工程上限；仅对应 12 °C 参考梯度、无附加衣层，除以 12 °C 后才作导度上限） |

十三项核心热账参数及分区、单件热阻与风/短波太阳辐射参数（含 `wind10mToLocalFactor = 0.6`、`shelteredWindMultiplier = 0.25`、`solarProjectedAreaFraction = 0.25`、`solarAbsorptanceBare = 0.65`、`solarClothingTransmittance = 0.35`、`solarRegionalHeatingCPerWm2 = 0.004`，全部见文首自动生成参数表）均标 `design`，可用存档 `parameters` 离线覆盖，重启读取。室外 10 m 风速按高度/遮蔽折算为局部风速，室内仅读 `climate.indoor.airSpeedMs`；短波太阳辐射热负荷仅在 `outdoor_exposed && !stale` 且存在显式 `shortwaveRadiationWm2` 时生效（`solarInputAvailable: true`，严禁由 UV 或 `lightLux` 跨量纲推算）。不引入外部气象体感温度（`apparentTemperatureC`，`dsh-vfu` 明确裁决不做，避免与温/湿/风/太阳辐射及 12 分区 `regionalThermal` 双计）。环境温度移入 `climate.airTemperatureC`，旧键仅作缺项迁移。热账的工程对照和论文限制另见[回放记录](../../body-inputs/thermal-replay.md)。

### `hypothalamus-endocrine.parameters.json`

共 9 项 `design` 参数：`trhFeedbackGain (1)`、`crhFeedbackGain (1)`、`crhCircadianAmplitude (0.35)`、`crhPeakHour (7 h)`、`sympatheticCrhGain (0.01 /mm)`、`carAmplitude (0.45, SRC-CLOW-2004)`、`carLatentMin (10 min)`、`sleepCrhSuppression (0.15)`、`rewardBufferingGain (0.25)`。自身另保存 `carElapsedMin`（初值 `null`）：与 `sleep` 共用本轮睡醒转态判定，实际醒来当轮为 0，随后按 `io.dt` 累计，0–10 min 平滑起坡、10–30 min 保持、45 min 结束 CAR；再次入睡清除计时。`reward` 也使用同一转态：高潮唤醒当轮可发放奖励，高潮后若最终动作仍为入睡则不发放。非低血糖应激另受 `reward.hedonicMm` 与 `pituitary.oxytocinPgMl` 的温和缓冲，皮质醇负反馈按 `adrenal.cortisolNmolL / 180` 归一化。

### `pituitary.parameters.json`

共 16 项参数（`tshHalfTimeMin = 53.9` `SRC-ODELL-1967`、`acthHalfTimeMin = 20` `SRC-KEENAN-2004` 与 `prolactinCircadianAmplitudeNgMl = 2.1` `SRC-VELDHUIS-1988` 标 `prior`，`prolactinHalfTimeMin = 34.6 min` 标 `design` 并引用 `SRC-ROELFSEMA-2012` [慢相消除中位数参考；单室近似保留 `design`]，其余标 `design`；详见 `pituitary.parameters.json` 与 [`source-index.csv`](../references/source-index.csv)）。写出 `tshRelative`（`1`）、`acthPgMl`（基线 `12 pg/mL`）、`prolactinNgMl`（基线 `8 ng/mL` + 昼夜正弦/睡眠抬升 + 吸吮刺激 `express_milk` / `breastfeed` / `stimulationMin` + 高潮冲击）与 `oxytocinPgMl`（基线 `2 pg/mL` + 吸吮/唤醒/高潮峰值，半衰期 `3.8 min`），与 `mammaryGlands.milkMl` 完全解耦。`TRH`/`CRH` 与 `T4`/皮质醇缺失时按基线回退，已加载 `mammaryGlands` 时要求 `stimulationMin` 有限非负（非法则抛错本轮不写）。

### `reward.parameters.json`

共 28 项参数：
- **16 项 `design` 参数**（基线 `basalWantingMm = 25`、`basalHedonicMm = 15`，性刺激/饥饿素驱动 `wantingMm`，高潮/运动/进食/催产素驱动 `hedonicMm`，高潮 `78 mm` / 营养 `28 mm` 及高催乳素 `prlSatietyHold = clamp((prolactinNgMl - 12) * 1.5, 0, 45)`（`nsfwSexual` 或 `nsfwLactation` 任一开启时生效、双关时置 0）驱动 `satietyMm`，半衰期分别为 `8 / 25 / 40 min`；关联参考 `SRC-OEI-2012`、`SRC-BLAICHER-1999`、`SRC-KRUGER-2003`、`SRC-UVNASMOBERG-2020`），输出 `wantingMm`、`hedonicMm`、`satietyMm`（`0–100 mm`）；其中 M95 二期新增 `leptinMealSatietyGainMm = 0` 与 `leptinMealHedonicSuppressionGainMm = 0`（均 `design`、`source: null`），仅经下文可选 `energyBalance.leptinRelative` 调制既有餐食目标，默认 0 时旧输出逐位不变。
- **瘦素餐食目标调制（M95 二期 2 项 `design`，默认关闭）：** `reward.ts` 声明可选轮初读 `energyBalance.leptinRelative`（`reads.fields`：`optionalPart: true, optionalField: true, fallback: null`，单位 `1`）；`L` 仅接受有限且 `>= 0` 的数值，否则按 `null`、`ΔL = 0`。仅替换既有 `satietyTarget` 与 `hedonicTarget` 中的餐食项：`effectiveMealSatietyGainMm = max(0, mealSatietyGainMm + leptinMealSatietyGainMm × ΔL)`、`effectiveMealHedonicGainMm = max(0, mealHedonicGainMm − leptinMealHedonicSuppressionGainMm × ΔL)`；`prlSatietyHold`、运动/催产素/应激项、`mealDrive`、胃饥饿素、胰岛素与 `wantingTarget` 公式不变（`wantingMm` 只经既有 `−0.55 × satietyMm` 间接响应），不新增直接 leptin→wanting 项、字段、动作或通知。高 `L` 提高餐食饱足增益、降低餐食享乐增益，低 `L` 反向；有效增益下限 0；`L` 缺失/`null`/非有限/负数或默认 0 时旧目标逐位不变；两个增益为有限非负数，负值装载抛错。
- **12 项 `policy` 食物渴望参数**（`source: null`，方向性边界参考 [`references/notes/goldstone-2009.md`](references/notes/goldstone-2009.md) `SRC-GOLDSTONE-2009` 与 [`references/notes/reents-2020.md`](references/notes/reents-2020.md) `SRC-REENTS-2020`，全部定量阈值、持续时间、冷却与权重属策略/工程设定而非人体实测）：在清醒、低饱足（`satietyMm < 20`）、低十二指肠暴露（`< 1 kcal/min`）且持续显著饥饿（`interoception.hunger >= 60 mm` 累计达 `30 min`）并度过冷却期（`180 min`）时，用基于仿真状态与计数器的确定性权重抽选（`listHighCalorieCravingCandidates()`，叠加 `profile.favoriteFoodIds` 与近期进食 `recordedNutrition.presetId` 熟悉度，严禁 `Math.random()`）激活 `foodCraving`（持久化 `foodId`/`displayName`/`startedAtSimMin`/`expiresAtSimMin`/`cooldownUntilSimMin`），并通过可扩展 `sensations.foodCraving`（`68–78 mm`，`urgent: false`、`discomfort: false`，严格 `< 85 mm` 仅走 `context`，无数字且在 `body_state` 归入 `focus: 'hunger'`）传达想吃的具体食物；含能进食（`>= 30 kcal`）、饱足抬升、饥饿回落（`< 52 mm`）、入睡或超过持续上限（`45 min`）均解除并进入冷却，**不自动提交任何进食动作**。
- **未建模边界**：外在食物视觉/嗅觉广告线索直接诱发渴望、个体饮食偏好随反复暴露长期漂移、情绪-咸甜交叉动态调制，以及角色自行点餐/自动进食决策均未建模。

### `sleep.parameters.json`

共 25 项参数（完整列表见文首自动生成的参数表）：清醒压力累积 0.08 mm/min、入睡恢复半衰期 150 min、自然醒门槛/最短时长/褪黑素上限（`naturalWakeMelatoninCeilingRelative = 1.45`）、饱睡门槛、90 min 周期与深浅睡分期、入睡惰性分级（`inertiaNaturalWakeMm = 15` / `inertiaLightWakeMm = 40` / `inertiaDeepWakeMm = 65` / `inertiaStartleWakeMm = 25`，半衰期 20 min）与高危唤醒阈值；另加 2 项 S05 热调制增益 `sleep.thermalOnsetDpgGainMmPerC` 与 `sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC`，默认 `status: "unset"`、`value: null`、`source: null`（关闭，不是 0；方向依据 `SRC-KRAUCHI-2000`/`SRC-KRAUCHI-2007`/`SRC-PACHE-2001`/`SRC-HAGHAYEGH-2019`/`SRC-RAYMANN-2008`，摘要无定量斜率）。除 `sleep.dyspneaCrisisMm` 标 `policy` 与上述 2 项 `unset` 外，其余全部 `status: "design"`、`source: null`：均属工程稳态睡眠代理，不是人类 PSG / EEG 实测值。

### `notify.parameters.json`（提醒策略）

| 参数 ID | 值 | 单位 | 状态 |
| --- | --- | --- | --- |
| `brainNotify.hunger.marked` | 65 | `mm` | `policy` |
| `brainNotify.hunger.strong` | 85 | `mm` | `policy` |
| `brainNotify.fullness.marked` | 65 | `mm` | `policy` |
| `brainNotify.fullness.strong` | 85 | `mm` | `policy` |
| `brainNotify.urinary.marked` | 65 | `mm` | `policy` |
| `brainNotify.urinary.strong` | 85 | `mm` | `policy` |
| `brainNotify.thirst.marked` | 65 | `mm` | `policy` |
| `brainNotify.thirst.strong` | 85 | `mm` | `policy` |
| `brainNotify.default.marked` | 65 | `mm` | `policy` |
| `brainNotify.default.strong` | 85 | `mm` | `policy` |
| `brainNotify.resetBelow` | 40 | `mm` | `policy` |
| `brainNotify.baseIntervalMin` | 20 | `min` | `policy` |
| `brainNotify.maxIntervalMin` | 240 | `min` | `policy` |
| `brainNotify.urgentBaseIntervalMin` | 5 | `min` | `policy` |
| `brainNotify.urgentMaxIntervalMin` | 60 | `min` | `policy` |
| `brainNotify.wakeAtLevel` | 3 | `1` | `policy` |
| `brainNotify.sleepImportantThresholdMm` | 92 | `mm` | `policy` |
| `brainNotify.deepSleepImportantThresholdMm` | 95 | `mm` | `policy` |
| `brainNotify.maxTrackedSessions` | 32 | `1` | `policy` |

这十九项参数在参数文件中全部标为 `status: "policy"`、`source: null`：原旧版 `minIntervalMin`、`maxPerHour`、`maxPerDay` 三项已废除并从参数文件移除，改为普通通道（`20 → 40 → 80 → 160 → 240` min）与紧急高危通道（`5 → 10 → 20 → 40 → 60` min）双轨指数退避。`resetBelow = 40` 实现滞回复位门闩：观测 `< 40 mm`（0 档）才把门控水位清零并复位退避；处于 `40–64 mm`（1 档）时保持既有水位锁定不复位，防止在 65 mm 阈值附近抖动重发同档提醒；若已锁定在 2 档而观测升到 3 档（`≥ 85 mm`），仍可在对应通道间隔允许时直接提醒；若水位为 3 档而观测降至 2 档（`65–84 mm`），水位步降至 2 档（同时复位紧急退避）。睡眠期间普通 `context` 与未达 `sleepImportantThresholdMm`（92/95 mm）的信号转入 `sleepBacklog` 并在醒来时集中发出，而紧急危机直接同轮惊醒并压制普通与重要两级。尿意与口渴等阈值的 `65 / 85 / 92 / 95 mm` 同样只是提醒 policy，不是人体排尿阈值、渗透压或临床界值；口渴缺失或非有限读数在通知门控按 0 mm 处理，不参与水账或生理计算。设计灵感只到定性层面——显著性、习惯化/滞回、退避不应期；没有搬用论文参数。

### 迁移时删掉的参数

参数文件从 `systems/nervous/interoception.parameters.json` 迁入时裁掉了四项：

- `interoception.hunger.ghrelinGainAbsolute` 与 `interoception.fullness.ghrelinGainAbsolute`（原 `fitted_dev`，单位 `mm/(ng/mL)`）没有迁入。当前 `stomachGhrelin` 只产出相对浓度（单位 `1`，餐间基准 1，另有 `minutesSinceEnergyIntake` 空腹计时字段），没有绝对 `ng/mL` 的写入者；保留它们只会得到没有消费者的字段，还会让人误以为模型接受绝对浓度。
- `interoception.discomfort.threshold` 与 `interoception.discomfort.slope`（原 `unset`）没有迁入。当前的不适读出改用新的 `interoception.discomfort.onsetMm`（`design`）：只把七个已有感受（含子宫痉挛、乳腺胀奶与食管呛咳）超过舒适区后的强度取最大值，不恢复这两个没有消费者的旧参数，也不建恶心、腹胀或独立疼痛/撑感的症状量表读出（M98 的 `painMm` 只是炎症驱动、子宫痉挛与结肠不适三源最大值代理，不进入 `discomfort`、不是独立症状量表）。

## 5. 调节方式

`interoception` 汇聚来自胃、十二指肠、下丘脑、膀胱、子宫、乳腺、食管、结肠、性反应、血氧、肾上腺、松果体、睡眠节律、唾液腺、睾丸、体温调节、血钙、血糖、心率/血压、体力活动、皮肤、三分区肌糖原、可选轮初 `muscleCondition.enduranceIndex`/`recoveryDebt`（仅 M90 显式非 `null` 的 `enduranceRelief`/`recoveryDebtProlongation` 覆盖时影响 `muscleFatigueMm`，无部位按 1/0）及非标扩展 `sensations` 的读数（`sweatDampMm`、`muscleFatigueAcuteMm` 与 `oralThirstReliefFraction` 从自身轮初状态接续；M97 另读轮初 `hypothalamusThirst.osmoticComponentMm` / `volumeComponentMm` 只做主观口渴份额拆分与零数字文案标记）；`sleep` 维护清醒/睡眠双稳态、90 min 工程分期、Process S 睡眠压力、睡眠惯性、热调制入睡驱动 `sleepOnsetDriveMm`（默认等于 `sleepPressureMm`）与同轮醒因（`wakeEvent`），`sleep` 动作同时清零 `physicalActivity`；`sleep` 另读轮初 `thermoregulation`（仅热增益开启时参与）；`hypothalamusThirst` 与 `hypothalamusAdh` 优先读轮初 `bodyFluid` 的血浆渗透压与血浆容量代理（旧清单或字段缺失时分别回退纯水缺水与水量亏缺加 `blood.bloodVolumeMl`），`hypothalamusAdh` 另读 `io.wallTimeMs`（默认昼夜余弦）；`thermoregulation` 读轮初氧耗、汗液、温湿度、衣层与设定点信号写核心温度；内分泌下丘脑与垂体脚本只读轮初快照和外周激素。以下调节方式**尚未接入**，不能按当前脚本行为推断它们已建模：

- 恶心、腹胀、独立疼痛定位/痛经量表、过度饱满（撑感）等独立症状；`painMm` 仅是炎症致热发布值、子宫痉挛与结肠不适三源的最大值疼痛代理（M98，`design`），不进入 `discomfort` 或通知；`discomfort` 只是七个内置感受（含子宫痉挛、乳腺胀奶、食管呛咳）及非标扩展贡献超出 70 mm 舒适区后的最大强度代理，不是其中任何一项的独立测量或评分；`esophagus.chokingMm` 只留在 `discomfort` 内，不单独输出字段也不触发 `brainNotify`；
- 餐食成分（脂肪 / 蛋白 / 碳水比例）、黏度、能量密度、温度、碳酸与甜味剂；
- 餐时表、餐前预期、REM 梦境内容生成与疾病；自动由天气/室内外/时间推算环境照度、光照光谱/波长/视网膜通路、光史敏感性适应与自由运行/时差模型（当前 `pineal` 已支持显式 `climate.lightLux` / `set_environment(set_light)` 与有界 PRC 相位状态，缺省时仍走本地日光时段与清醒/闭眼入睡的旧代理）；
- 自动入睡与真实入睡潜伏期（SOL）计时器或自动缩短 `sleep` 动作延迟、睡眠中皮肤加温改睡眠深度（`SRC-RAYMANN-2008` 仅旁证，不改 `sleepStage`）、真实皮肤血流/微循环/选择性远端血管舒张与 DPG 实测校准、把手/足加温目标或沐浴温度写成默认参数；
- S05 皮温/血管舒张与入睡驱动证据笔记（均摘要级、`results_seen`，不得称 `validated`）：[`references/notes/krauchi-2000.md`](references/notes/krauchi-2000.md)（`SRC-KRAUCHI-2000`，DPG 是 SOL 最佳预测变量方向）、[`references/notes/krauchi-2007.md`](references/notes/krauchi-2007.md)（`SRC-KRAUCHI-2007`，远端血管舒张/热失与入睡综述）、[`references/notes/raymann-2008.md`](references/notes/raymann-2008.md)（`SRC-RAYMANN-2008`，睡眠中皮肤 +0.4°C 加深睡眠旁证，不改睡眠分期）、[`references/notes/haghayegh-2019.md`](references/notes/haghayegh-2019.md)（`SRC-HAGHAYEGH-2019`，睡前温水浴缩短 SOL 方向）、[`references/notes/pache-2001.md`](references/notes/pache-2001.md)（`SRC-PACHE-2001`，血管痉挛综合征冷肢/血管舒张受损与 SOL 延长方向）。
- ADH 的血浆绝对浓度（`pg/mL` 或 `pmol/L`）、分泌速率、渗透压感受器、AQP2/V2 受体、尿渗透压与自由水清除率；ADH 相对水平 1 只是无量纲参考，不是化验值。年龄/性别/时型自动分层（G5：老年 AVP 节律减弱或缺失、年轻女性节律减弱、倒班相移只登记为边界与参数可覆盖说明，不自动调参）；体位状态（G6：卧床是 George/Koopman 协议混杂）；睡眠依赖与昼夜节律的机制链（G7：RAAS/醛固酮/ANP、钠与渗透溶质排泄、渗透性利尿只登记，睡眠门控 GFR 代理在 `blood` 内且睡眠分期不进入 ADH/GFR）；真实自由运行时钟与授时；ADH 昼夜调制仅用本地钟表余弦与参数覆盖，不建独立相位平移参数或睡眠门控（AVP 腿不锁睡眠，`SRC-KAMPERIS-2010`）；
- 节律/睡眠/自主神经/HPA/睾酮参考笔记见：[`references/notes/borbely-2016.md`](references/notes/borbely-2016.md)（`SRC-BORBELY-2016`）、[`references/notes/phillips-2007.md`](references/notes/phillips-2007.md)（`SRC-PHILLIPS-2007`）、[`references/notes/dijk-1995.md`](references/notes/dijk-1995.md)（`SRC-DIJK-1995`）、[`references/notes/somers-1993.md`](references/notes/somers-1993.md)（`SRC-SOMERS-1993`）、[`../pineal/references/notes/zeitzer-2000.md`](../pineal/references/notes/zeitzer-2000.md)（`SRC-ZEITZER-2000`）、[`../adrenal/references/notes/clow-2004.md`](../adrenal/references/notes/clow-2004.md)（`SRC-CLOW-2004`）、[`../testes/references/notes/leproult-2011.md`](../testes/references/notes/leproult-2011.md)（`SRC-LEPROULT-2011`）。
- 昼夜、自主神经与防梦游设计见：[`docs/superpowers/specs/2026-11-25-circadian-sleep-autonomic-design.md`](../../../docs/superpowers/specs/2026-11-25-circadian-sleep-autonomic-design.md)。
- 个体差异（指脑部脚本内部的年龄/性别/BMI/胃排空/膀胱容量参数；顶层个体差异 `profile` 与稀疏 `parameters` 覆盖由 `lib/parameters.js` 注入，其中 `profile.timezoneOffsetMin` 控制生物钟时区偏移）；
- CCK、GLP-1 等肠激素，以及迷走与中枢反馈；`fullnessIncretinGain` 只是营养暴露上的一个工程饱和项（M50 切片），没有浓度状态、剂量-响应标定或餐型（脂 / 糖）区分的完整建模；
- M92 一期只把 `energyBalance.leptinRelative`（慢脂肪存量相对代理）经默认关闭的 `hunger.leptinSuppressionGain` / `fullness.leptinGain` 线性项接入饥饿与饱满；M95 二期增补默认关闭的延迟饱腹 `delayedSatietyMm`、停餐驱动 `mealTerminationDriveMm`（7 项 `design` 参数 + 双计 guard）与 `reward` 两项默认 0 瘦素餐食增益（可选 reads 声明）；M96 三期已把默认中性的 `energyToneMm` 与冷热寻求 `warmthSeekingMm` / `coolingSeekingMm`（6 项 `design` 参数）接入体感读数与零数字 `body_state` 文案，但仍未接入实测 leptin 浓度（`ng/mL`）、瘦素受体与瘦素抵抗、脂联素/FFA/GH/IGF-1 轴、食欲/能量平衡的长期激素反馈、饥饿素/肠促胰素激素池、自动进食或衣物/调温行为；
- 尿渗透压、真实电解质化验、RAAS/ANP/醛固酮直接输入（两个下丘脑脚本只读 `bodyFluid` 的工程血浆渗透压/血浆容量代理，不读尿渗透压、真实化验或 RAAS 信号）；
- 口腔/口咽感受器与独立的口咽/胃双通道、吸收前口腔温度/碳酸化/涩味/甜味/薄荷等属性（`drink` 动作 schema 无这些字段）、口咽反馈到 ADH 的生理机制、习惯化、饮水动机与自动喝水、未来吸收/解渴预测窗（`thirstProjectionAtSimulatedSeconds` 只是提交戳与新鲜度锚点）；当前只用实际入胃水量构造快缓解代理（`oralThirstReliefFraction`、`oralThirstReliefMm`、`oralThirstReliefActive`）与轮初原始分量拆分（`volumeThirstMm`、`osmoticThirstMm`、`volumeThirstMarked`），口干仍独立由唾液湿润度计算，未与 T/R 耦合；
- 乳腺解剖、乳房体积/压力与乳汁其他详细成分（当前 `milk.ts` 仅含基于参考产奶率 `0.54 mL/min`、`360 mL` 存储容量与 PAMR 排乳效率的工程状态机，以及设计性乳汁钠钾浓度读数）；
- 性反应周期、性欲、情绪、伴侣与受孕/妊娠：受 `nsfw` 门控（默认 `false`），开启时仍只作无数字体感与信号调制，不模拟伴侣关系或生殖结局；
- 呼吸控制与血气：脑不建呼吸节律、呼吸功、PaO2 / PaCO2、血红蛋白 / 氧合曲线或 CO2 / 酸碱调节；
- 内分泌轴的结合蛋白、受体与临床疾病诊断（`acthPgMl`、`prolactinNgMl`、`oxytocinPgMl` 与外周 `cortisolNmolL` 虽采用了物理浓度单位与文献动力学参考值，仍属于模型工程代理，非实验室化验读数）；
- 一具身体同时绑定多会话（当前为显式单会话绑定 `boundSessionId`，未绑定时在 `requireBinding: true` 下休眠）；以及本次新增状态/通知滚动历史、`agent/inbox/inserted` 阅读回执与血钙通知逻辑的真实 DSH 会话验收。

## 6. 证据入口

- 脚本头部的块注释逐条列出来源、原文定位、支撑的方程 / 参数与不能推出的边界；本节只做入口摘要。
- 共享登记簿：[`../references/source-index.csv`](../references/source-index.csv)
- 逐篇笔记：[`../stomach/references/notes/`](../stomach/references/notes/)：
  - `cummings-2001.md`（`SRC-CUMMINGS-2001`，摘要 Results）：餐前饥饿素升、餐后 1 h 内降的方向。
  - `leone-2022.md`（`SRC-LEONE-2022`，Table 2、Table 4 与 Results）：混合餐后相对饥饿素与饥饿 / 饱满评分的同批变化方向。
  - `levine-2015.md`（`SRC-LEVINE-2015`，Table 1 与 Methods 第 3 节）：237 mL、355 kcal 高脂液餐后 0–60 min 的胃饱满 VAS 时序与量表口径。
  - `camps-2016.md`（`SRC-CAMPS-2016`，摘要 Results）：饱感排序可以与胃排空 t50 排序不一致。
- 水链逐篇笔记：
  - `references/notes/figaro-1997.md`（`SRC-FIGARO-1997`，摘要 Results）：热运动脱水 n=6、cm VAS；只支持吸收前渴感可快速下降的方向，不用于快路的剂量、半衰期或 ADH 标定。
  - [`../kidney/references/notes/ota-1994.md`](../kidney/references/notes/ota-1994.md)（`SRC-OTA-1994`，Methods p.100、Figs. 1/3/4）：主队列 5 名甲减患者 + 5 名正常对照；只支撑水负荷后 AVP 降、尿变稀的方向。
  - [`../kidney/references/notes/andersen-1990.md`](../kidney/references/notes/andersen-1990.md)（`SRC-ANDERSEN-1990`，摘要 Results）：AVP 输注后肾反应可延迟；剂量轴不是血浓度。
  - [`../bladder/references/notes/de-wachter-2003.md`](../bladder/references/notes/de-wachter-2003.md)（`SRC-DEWACHTER-2003`，摘要）：健康女学生 n=15；190/268/410 mL 是交接数值、原文表/图待核，410 只作尿意归一化锚点。
  - [`../bladder/references/notes/abrams-2002.md`](../bladder/references/notes/abrams-2002.md)（`SRC-ABRAMS-2002`，§3.2.4）：排前量 = 排出量 + 残余量的记账恒等式。
  - 口渴阈值、容量/渗透双驱动与口咽/饮水缓解方向（M91 登记，均 `candidate` / `exploratory` / `results_seen`，只支撑方向与定性机制，非 `validated`，不用于数值标定）：
    - [`references/notes/robertson-1976.md`](references/notes/robertson-1976.md)（`SRC-ROBERTSON-1976`）：血渗透压与血容量共同调节血浆 AVP 的经典观察。
    - [`references/notes/thompson-1986.md`](references/notes/thompson-1986.md)（`SRC-THOMPSON-1986`）：健康人口渴与 AVP 释放的渗透阈值相近。
    - [`references/notes/phillips-1985.md`](references/notes/phillips-1985.md)（`SRC-PHILLIPS-1985`）：高渗与生理盐水输注双盲交叉比较口渴与 AVP。
    - [`references/notes/phillips-1984.md`](references/notes/phillips-1984.md)（`SRC-PHILLIPS-1984`）：自由饮水时体液变化、口渴与饮水的观察性自身对照。
    - [`references/notes/rolls-1980.md`](references/notes/rolls-1980.md)（`SRC-ROLLS-1980`）：24 h 水剥夺后自由复水的口渴观察。
    - [`references/notes/phillips-1993.md`](references/notes/phillips-1993.md)（`SRC-PHILLIPS-1993`）：24 h 缺水后口服水负荷对口渴与 AVP 的老年人研究。
    - [`references/notes/davison-1988.md`](references/notes/davison-1988.md)（`SRC-DAVISON-1988`）：高渗状态下饮水对 AVP 释放的抑制（妊娠相关观察）。
    - [`references/notes/kuramochi-2000.md`](references/notes/kuramochi-2000.md)（`SRC-KURAMOCHI-2000`）：口咽传入通路参与人尿液浓缩调节。
    - [`references/notes/peyrot-des-gachons-2016.md`](references/notes/peyrot-des-gachons-2016.md)（`SRC-PEYROT-DES-GACHONS-2016`）：口腔冷却与碳酸化增加口渴成人的饮水感知与解渴感。
    - [`references/notes/stachenfeld-2008.md`](references/notes/stachenfeld-2008.md)（`SRC-STACHENFELD-2008`）：口服钠摄入对口渴与心血管功能的急性影响方向。
    - 边界：以上均仅作候选方向/探索性背景；不支撑 `volumeMarkedMm`、`volumeShareThreshold`、`oralReliefMarkedMm`、`oralThirstReliefHalfTimeMin` / `HalfDoseMl` 或任何 `mm` 数值，不表示已建口腔/口咽传感、独立双通道、预测窗或口咽→ADH 通路，不得称 `validated`。
- 撑感/症状量表逐篇笔记（2026-12-11 自 legacy `systems/nervous` 迁入）：
  - `references/notes/sebaratnam-2022.md`（`SRC-SEBARATNAM-2022`，Methods 2.1–2.2、Results 3.1 与 Figure 4）：撑感题项格式（0–10 分、只问餐后、至少每 15 min、与腹胀/恶心/疼痛分开）的方向参考；患者量表验证，不能当健康人正常值，`overfullnessGainMmPerMm = 0.5` 等数值仍为 `design` 而无来源。
  - `references/notes/schamberg-2023.md`（`SRC-SCHAMBERG-2023`，Methods、Figure 5、Supplementary Table S4）：撑感可作标准化 4 h 测试独立症状，症状—胃电相关即使显著也很弱（|r|<0.3）的方向边界；没有健康组逐时数据。
- 子宫痉挛（第五路）：`uterus.crampMm` 由 [`uterus`](../uterus/README.md) 产出，本脚本不核对来源，也不把它当作疼痛测量；证据边界归 [`uterus` README](../uterus/README.md)。
- 乳腺胀奶（第六路）：`mammaryGlands.fullnessMm` 由 [`mammaryGlands`](../mammary-glands/README.md) 按 14 项参数产出；本脚本在 `nsfwLactation` 开启时（未配置回退旧版 `nsfw`）暴露至 `mammaryFullnessMm` 与 `discomfort`，不把它当作乳腺压力、容量或胀痛测量。证据边界归 [`mammary-glands` README](../mammary-glands/README.md)。
- 性唤醒与余韵软读：`sexualResponse.arousalMm` 与 `afterglowMm` 由 `sexual-response`（M55 起随内容仓 `dsh-body-nsfw` 分发）按其 6 项加共享 4 项 `design` 参数产出；本脚本只钳位/组合读出，不把它当作情绪或临床性功能测量，也不并入 `discomfort`。
- 气促软读：`bloodOxygen.oxygenDeficit` 由 [`blood-oxygen`](../../human-compartments/blood-oxygen/README.md) 按四个 `design` 参数产出，没有登记来源；本脚本只把缺口乘 100 后钳位，不把它当作呼吸困难量表、呼吸功或血气测量，也不并入 `discomfort`。
- 口干软读：`salivaryGlands.mouthMoistureMm` 由 [`salivary-glands`](../salivary-glands/README.md) 按四个 `design` 参数产出，没有登记来源；本脚本只做 `100 − 湿润度` 后钳位，不把它当作口干量表、口腔黏膜湿度、唾液渗透压或临床干燥症指标，也不并入 `discomfort` 或 `brainNotify`。
- 内分泌轴与奖赏：物理浓度与负反馈/脉冲动力学见 [`thyroid`](../thyroid/README.md)、[`adrenal`](../adrenal/README.md)、[`pineal`](../pineal/README.md) 与 [`2026-11-26-reproductive-lactation-reward-endocrine-design.md`](../../../docs/superpowers/specs/2026-11-26-reproductive-lactation-reward-endocrine-design.md)。`stressMm` / `sleepinessMm` / `hedonicCalmMm` 仍属工程代理，不能当作临床压力、睡眠或激素测量。
- 器官设计：[`docs/superpowers/specs/2026-11-20-organ-model-design.md`](../../../docs/superpowers/specs/2026-11-20-organ-model-design.md)
- 空腹饥饿素设计：[`docs/superpowers/specs/2026-11-22-fasting-ghrelin-design.md`](../../../docs/superpowers/specs/2026-11-22-fasting-ghrelin-design.md)
- 水链设计：[`docs/superpowers/specs/2026-11-22-water-balance-design.md`](../../../docs/superpowers/specs/2026-11-22-water-balance-design.md)
- 尿意提醒设计：[`docs/superpowers/specs/2026-11-22-urinary-notification-design.md`](../../../docs/superpowers/specs/2026-11-22-urinary-notification-design.md)
- 口渴提醒设计：[`docs/superpowers/specs/2026-11-23-thirst-notification-design.md`](../../../docs/superpowers/specs/2026-11-23-thirst-notification-design.md)
- 生殖薄切片设计：[`docs/superpowers/specs/2026-11-23-reproductive-cycle-design.md`](../../../docs/superpowers/specs/2026-11-23-reproductive-cycle-design.md)
- 性行为与性反应周期设计：[`docs/superpowers/specs/2026-11-23-sexual-response-design.md`](../../../docs/superpowers/specs/2026-11-23-sexual-response-design.md)
- 血氧池与气促读数设计：[`docs/superpowers/specs/2026-11-23-blood-oxygen-design.md`](../../../docs/superpowers/specs/2026-11-23-blood-oxygen-design.md)
- 循环与血压设计：[`docs/superpowers/specs/2026-11-24-circulation-design.md`](../../../docs/superpowers/specs/2026-11-24-circulation-design.md)
- 体温调节设计：[`docs/superpowers/specs/2026-11-24-thermoregulation-design.md`](../../../docs/superpowers/specs/2026-11-24-thermoregulation-design.md)
- 体温集成测试：[`test/organs.thermoregulation-gateway.test.mjs`](../../../test/organs.thermoregulation-gateway.test.mjs)

- **应激分解与疼痛最小通道（M98，`design`）：** 快/慢分量与参考：`../adrenal/references/notes/keenan-2004.md`（`SRC-KEENAN-2004`，摘要 Results/Conclusions，24 h ACTH–皮质醇脉冲反卷积/消除与参考量级；不支撑 mm 增益或阈值）、`../adrenal/references/notes/dickerson-2004.md`（`SRC-DICKERSON-2004`，摘要，心理应激源异质、并非所有应激源升高皮质醇；支持保留 `stressMm` 并拆快/慢设计，不能推增益、时间常数或个体阈值）、`../adrenal/references/notes/weissman-2021.md`（`SRC-WEISSMAN-2021`，摘要，静息/TSST RSA-PEP 反向耦合与恢复期 coactivation；支持快/慢轴可解耦，不支持 0.9 权重、幅值或时间常数）、`../adrenal/references/notes/doan-2021.md`（`SRC-DOAN-2021`，摘要综述，allostatic load 多系统累积、单一皮质醇不足以代表慢性应激；支持保守上限与不称 allostatic load，不支持 mm 换算）；`references/notes/somers-1993.md`（`SRC-SOMERS-1993`，摘要，清醒/各睡眠分期交感活性差异，背景方向）。疼痛方向：`../immune/references/notes/wegner-2014.md`（`SRC-WEGNER-2014`，摘要，健康男性 LPS 0.8 ng/kg 后 3 h PPT 下降、MPS/冷痛无变化、与 IL-6/负面情绪相关；摘要未报 n）、`../immune/references/notes/benson-2012.md`（`SRC-BENSON-2012`，摘要，n=11 健康男性 LPS 0.4 ng/kg 降低内脏感觉/疼痛阈值、增加不适/便意；不能把结肠不适代理当同一测量或作 mm 换算）、`../immune/references/notes/hijma-2020.md`（`SRC-HIJMA-2020`，摘要，n=24 健康男性 1/2 ng/kg LPS 整体未显著影响任何疼痛模态、仅 post-hoc 首 3 h 阈值降低，作者结论不适合作为验证模型）；三者仅支撑炎症→疼痛方向须保守、非线性和取最大值不求和。子宫痉挛代理来源见 [`../uterus/README.md`](../uterus/README.md)（`SRC-BULL-2019` 等），结肠乳糖/腹冷不适代理见 [`../colon/README.md`](../colon/README.md)（`SRC-FORD-1996`、`SRC-ZUO-2006` 仅背景）。上述来源均 `abstract_only` / `abstract_read` / `results_seen`、非 `validated`；`cortisolReferenceNmolL = 180`、`cortisolGainMmPerRatio = 50`（默认与旧式逐位等价）、`inflammatoryMaxMm = 40`（使孤立炎症停 mild 档、低于 65 通知阈值的保守上限）、`uterineCrampGain = 1`、`bowelDiscomfortGain = 1` 及全部公式均为 `design` 工程假设，无人体幅度标定或临床验证。
- **证据边界：** 这些来源只支撑方向或局部时标参考——餐后饥饿素下降、饥饿下降与饱满上升，胃充盈与营养到达参与饱感，饱感不只看排空；水负荷后 AVP 下降、尿量增加且尿变稀；吸收前口咽刺激可短暂抑制口渴。它们**没有**把机械感受、营养暴露、相对饥饿素、体液亏缺、膀胱体积、子宫痉挛、乳腺胀奶或中枢奖赏校准到 0–100 mm VAS，也不给 M97 的 `volumeMarkedMm`、`volumeShareThreshold`、`oralReliefMarkedMm` 或口渴份额拆分提供人体标定。`interoception`、`reward`、`autonomic`、`sleep` 的线性权重与大部分半衰期属于 `design`；`brainNotify` 的阈值与双轨退避参数没有登记人体来源，是 `policy`，不能当成生理常数。所有脑部脚本都没有独立人体对照验证或盲法留出，不能宣称 `validated`。

## 7. 当前限制

- **体感提醒与无数字交互已接通，但仍属离线与 Gateway 测试口径**：`interoception` 只发布体感与内部恢复状态（不调用 `io.notify`）；`brainNotify` 覆盖 4 项核心 + 17 项扩展体感 + 漏尿边沿 + 高潮事件边沿 + 可扩展 `sensations` 并调用 `io.notify`，`notifications.js` 按 `mode` 投递到已绑定会话，`tools.js` (`body_state`) 转为纯定性零数值感受描述（含 `discomfort`、`wakeEvent`、`reward` 与排乳等待前兆）。M19 真实 DSH 会话早于本次更新；新的通知策略、`sleep` 闭环、休眠绑定、纯感觉交互、`logs/` 状态与通知滚动历史文件以及 `agent/inbox/inserted` 阅读回执链目前仅覆盖于离线单元与真实 Gateway / 模拟宿主集成测试，尚无新的真实 DSH 会话或独立人体验证；多会话并发绑定仍未实现。
- **不是生理测量**：35 个 `interoception` mm 输出（含 M76/M96 的 `energyToneMm`、`warmthSeekingMm`、`coolingSeekingMm`，M97 的 `volumeThirstMm`、`osmoticThirstMm`、`oralThirstReliefMm` 与 M98 的 `acuteStressMm`、`slowStressMm`、`painMm`）、3 个 `reward` 输出与 7 个 `sleep` 字段都是主观评分或工程代理，不能当作物理长度、神经放电、激素浓度、胃容积、膀胱压力、血气、血糖、PSG/EEG 分期或残余尿诊断。过充盈胀感（M49）与排空容量因子都是 `design` 工程代理：GLP-1/PYY/CCK 激素浓度不建模，胃容量硬上限截断与溢出拒绝不建模（胃体积可以超过任何参考量，只按容量因子减速排空）。
- **通知不自动产生进食/饮水/排泄/入睡动作**：提醒只发纯定性体感文本；`drink` / `eat` / `urinate` / `defecate` / `sleep` / `wake_up` / `stop_exercise` 仍由会话通过 `body_act` 显式触发。
- **尿意没有生理阈值**：`urinaryUrgency` 只按膀胱体积归一化，并在 410 mL 处饱和；65/85 mm 只是提醒 policy，不是排尿阈值；600 mL 非自主排空是工程兜底，发生时会发出一次漏尿 `wake` 感知文本。
- **不适、血钙提醒与食管呛咳边界**：`discomfort` 只取各分量超出 70 mm 的最大值；`esophagus.chokingMm` 只留在 `discomfort` 第七路，不单独输出字段也不发通知；`hypocalcemiaMm` 与 `hypercalcemiaMm` 现已同步接入 `interoception`、`brainNotify`（作为第 16/17 项标准扩展体感，`>= 65 / 85 mm`，达标时 `mode: 'wake'`）、`wake-evaluation`（睡眠期超重要阈值触发 `wakeEvent: 'important'`）与 `body_state`（`>= 85 mm` 均标为 `urgent`）。
- **没有餐时表与餐前预期**：不能按钟点预测下一餐；饥饿素现由胃脚本按空腹时长做工程上升，是 `design`。
- **没有临床渗透压/激素实测、EEG 实测或个体化**：两个下丘脑脚本只读 `bodyFluid` 的工程血浆渗透压与血浆容量代理（不读真实血浆/尿渗透压化验或 RAAS/ANP/醛固酮信号），旧清单回退纯水/水量亏缺；`hypothalamusAdh` 的昼夜相位是本地钟表代理（默认 `α = 0.5`、`φ = 3.0 h`，`design`，非 AVP 直接测量/非 `validated`），睡眠依赖的 GFR 代理在 `blood.gfrMlMin` 内，AVP 腿不读睡眠、不做睡眠门控；不建模年龄/性别/时型（G5）、体位（G6）、RAAS/ANP/钠/渗透性利尿/尿渗/自由水清除（G7）或睡眠分期依赖。`sleep` 仅以 `light/deep/rem` 90 分钟工程周期与 20 min 睡眠惯性代理分期，不建真实脑电 PSG/EEG 波形；年龄、性别、BMI 与膀胱容量差异不自动进入脑内参数。
- **瘦素慢调制与第三阶段边界（M92 一期 + M95 二期 + M96 三期）：** `interoception` 仅在两项增益（`interoception.hunger.leptinSuppressionGain`、`interoception.fullness.leptinGain`，均 `0` / `design` / `source: null`）显式非零时才响应 `energyBalance.leptinRelative`；M95 二期另增默认关闭的 `delayedSatietyMm`（7 项 `design` 参数中的 `gainMm` 默认 0，`fullnessGain` 默认 0 且与 M50 非零增益有双计 guard）、`mealTerminationDriveMm`（仅 `body_state` hunger 区零数字定性文案，不自动停餐、不入 `discomfort`/通知）以及 `reward` 两项默认 0 瘦素餐食增益（仅改既有餐食目标，无直接 leptin→wanting、无字段/动作/通知）。M96 三期新增的 `energyToneMm`（默认基线 50、`leptinGain = 0`，`design`）与 `warmthSeekingMm`/`coolingSeekingMm`（默认 onset 20 mm、gain 1，`design`）只是慢脂肪/瘦素暴露上的精力体感代理与同轮 heat/cold 的线性动机读数，不改 heat/cold、thermoregulation、衣物或气候，不进入 `discomfort`/`sensations`/通知，也不自动行为。上述读数与停餐驱动均不是实测 leptin `ng/mL`、瘦素抵抗、GLP-1/PYY/CCK 激素池或临床进食/体温调节阈值，证据只有摘要级方向候选（`results_seen`，非 `validated`），没有人体 `mm/1` 剂量-响应系数或冷热寻求阈值/增益证据。轮初快照时序使 `energyBalance` 第 N 轮提交的 `leptinRelative` 最早第 N+1 轮生效；默认 0 关闭/默认中性参数时 `hunger` / `fullness` / `delayedSatietyMm` / `mealTerminationDriveMm` / `energyToneMm` / `warmthSeekingMm` / `coolingSeekingMm` / `reward` 旧公式逐位一致（默认无热/冷偏离时寻求为 0）。实测 leptin、GH/IGF-1、瘦素受体/抵抗、能量平衡慢体重的长期激素反馈与慢体重回写 BMR/循环仍未建模；适应性产热仅在 `energyBalance` 以默认 `unset/null` 四参数可选调整总支出，见该 README。
- **睡眠与热调制边界：** `sleep` 仍仅由显式 `sleep` 动作触发入睡，不建自动入睡、真实入睡潜伏期（SOL）计时器或自动缩短睡眠动作延迟；`sleepStage`、自然醒与 `sleepPressureMm` 不被热调制改变；`sleepOnsetDriveMm` 是工程入睡倾向代理，两个热增益默认 `unset/null` 关闭，DPG 代理（hands/feet 均温 − chest）与 `vasodilationConductanceKcalMinPerC` 不是实测 DPG、皮肤血流或 SSR，不供绝对阈值或个体斜率。
- **口渴拆分与快缓解代理边界（M97）：** `osmoticComponentMm` / `volumeComponentMm` 只是既有 `hypothalamusThirst` 慢驱动的原始加数；`volumeThirstMm` / `osmoticThirstMm` / `volumeThirstMarked` / `oralThirstReliefMm` / `oralThirstReliefActive` 只是主观口渴的份额拆分、快缓解代理读数与零数字文案开关。未建口腔/口咽感受器、独立口咽/胃双通道、未来吸收/解渴预测窗（`thirstProjectionAtSimulatedSeconds` 只是提交戳与新鲜度锚点，不是预测时间窗）、口咽→ADH、口干/唾液湿润度与 T/R 耦合，`drink` schema 无口腔温度/碳酸化/涩味/甜味/薄荷属性，不建年龄/性别/妊娠分层；三项新参数 `volumeMarkedMm`、`volumeShareThreshold`、`oralReliefMarkedMm` 均 `design`、`source: null`，证据仅摘要级方向候选（`results_seen`，非 `validated`）；默认参数下旧轨迹与旧文本逐位不变，仅文案与标记随新读数切换。
- **应激分解与疼痛最小通道边界（M98，`design`）：** `acuteStressMm` / `slowStressMm` 只是既有 `stressMm` 的交感-皮质醇快/慢分解，默认 0.9 与 50/180 nmol/L 使 `max` 与旧公式逐位等价；`stressMm` 仍不是临床压力评估，不称 allostatic load。`painMm` 仅取三源最大值（`painInflammatoryMaxMm × readPublished('feverDrive').pyrogenicDrive`、`painUterineCrampGain × uterineCrampMm`、`painBowelDiscomfortGain × colon.discomfortMm`），不求和、不建疼痛定位/传入机制、痛觉量表、临床痛经/肠易激/炎症性肠病诊断或镇痛反应；`feverDrive.pyrogenicDrive` 只经 `io.readPublished('feverDrive')` 读上一成功提交值（禁止 `io.read('feverDrive')`，重启/失败/首轮未发布按 0），故疼痛比 fever 发布再晚一轮、比子宫/结肠轮初状态晚一轮；`colon.discomfortMm` 为新增可选轮初软读（部位缺席、字段缺失或非有限按 0；已加载但缺失/单位不符仍由 Gateway 读取契约拒绝）。`painMm` 只供 `body_state` `pain` 焦点（别名 `ache`/`疼痛`/`痛`/`酸痛`；40/65/85 mm 分 mild/marked/strong，`< 40` 无 band；空匹配稳态句“身上没有明显的疼痛或酸痛。”；`all` 摘要仅在有 band 时含疼痛句）零数字文案，不改变 `discomfort`、不触发 `brainNotify`/`wake-evaluation`、不接 `reward`/`autonomic`/`sleep`，无新动作、通知、transfer、水位或自动行为；守恒/物理轨迹与零增益对照逐位一致。未建模：瘙痒/荨麻疹/抓挠、干眼/泪膜/眨眼/眼表、晕动/前庭/视觉-前庭/运动曲线、M77 延后候选（均无字段、参数、动作或消费者）；`brainNotify` 通知阈值与 `discomfort` 均未纳入 `painMm`。
- **压力反射首版边界（M93，默认关闭、参数未验证）：** `autonomic.posture` 只由显式 `set_posture` 更新，不自动推断行动/环境；三档体位只作为等效容量亏缺进入动脉压力反射传入误差。`autonomic.baroreflexGainScale` 与 `heart.parasympatheticRateGain` 两个门控默认 `null`/`unset` 关闭，旧档缺键同样关闭。新增 13 项参数（autonomic 10、heart 3）全部 `design`/`unset`、`source: null`，是工程设定而非人体测量或 `validated`；背景笔记只支撑方向。未建压力感受器解剖、传出迷走/交感受体、血管分区/阻力、静脉回流、心率变异性、年龄/性别/时型分层、临床血压分级、化学感受器或 60 s tick 以下的秒级潜伏期；不写 M70 的 ADH/口渴/水钠/RAAS/ANP 慢轴，下丘脑脚本也不读 `autonomic.posture`（G6 边界不变）。压力反射与 `heart` 副交感制动的闭环只经既有 `blood` 血压代理和 `heart.cardiacOutputMlMin` 间接闭合；`heart` 的 SV/CO/ANP 公式不变。当前只有离线模块/真实 Gateway/场景回放测试，无实机 DSH 会话或独立人体验证。

## 8. 体感提醒（`brainNotify`）

`notify.ts` 只做提醒策略：每轮读取 `interoception`（4 项核心 + 17 项扩展体感 + 可选 `sensations`，不读 `hedonicCalmMm`）、可选 `bladder` / `colon` / `sleep` / `blood` / `uterus` / `mammaryGlands` / `sexualResponse`、本轮动作与 `io.boundSessionId`，按双轨指数退避、缓解重置（含 `orgasm` 释放后复位 `sexualArousal` / `sweatDamp` / `palpitation` / `heat` 退避）、高潮受阻边沿反馈（`sexualOrgasmBlocked`，即使在常规普通冷却期内仍可发出 `context` 说明 `below_threshold` / `refractory` 原因）、睡眠门控、NSFW 门控与多感受零数字聚合决定是否调用 `io.notify`。口渴缺失 `THIRST_FALLBACK` 已随下丘脑基线同步调至 `0 mm`；它不生成新感受，不改 `interoception`，也不读 `esophagus.chokingMm` 或聚合 `discomfort`。

**补充说明（2026-12-20 容积口渴文案，M97）**：`observeCoreSignals` 的 `thirst` 增 `volumeQualified = interoception.volumeThirstMarked === true`（字段缺失或非布尔严格按 `false`）；仅当 `thirst` 且 `volumeQualified` 时把 2 / 3 档文案替换为容量主导句（2：“身上隐隐发紧，喉咙发干，觉得有些缺水”；3：“身上发紧发沉，嘴里和喉咙干得厉害，很想喝水”），否则保留旧文；65 / 85 mm 阈值、三档、滞回、`resetBelow`、双轨退避、`SIGNAL_PRIORITY` 8 项、`drink` 复位与 19 项 `policy` 参数均不变，不新增通知 kind、水位、动作或数字，同一会话水位和去重逻辑沿用既有实现。

**水链与新文献笔记入口（2026-11-27 增补）：** `references/notes/hughes-2018.md`（`SRC-HUGHES-2018`）、`cheuvront-2013.md`（`SRC-CHEUVRONT-2013`）、`roelfsema-2012.md`（`SRC-ROELFSEMA-2012`）、`krauchi-1994.md`（`SRC-KRAUCHI-1994`）、`wenger-1976.md`（`SRC-WENGER-1976`）、`perini-1989.md`（`SRC-PERINI-1989`）、`wang-2011.md`（`SRC-WANG-2011`）；2026-12-20 钠钾/双驱动增补方向笔记 [`references/notes/spinelli-1987.md`](references/notes/spinelli-1987.md)（`SRC-SPINELLI-1987`，口服大剂量盐负荷后血浆 AVP 与渗透压/尿量时间过程，n=6、无口渴评分，仅支持口服盐→AVP↑/Posm 延迟方向，不支撑增益或阈值拟合）。

**覆盖信号与分级**：
- 4 项核心：`hunger`、`fullness`、`urinary`、`thirst`（各自读取 `brainNotify.<kind>.marked` / `strong`，默认 65 / 85 mm）。
- 17 项内置扩展：`dyspnea`、`palpitation`、`hypoglycemia`、`heat`、`cold`、`bowelUrgency`、`dryMouth`、`uterineCramp`、`muscleFatigue`、`sweatDamp`、`stress`、`sleepiness`、`mammaryFullness`、`sexualArousal`、`libido`、`hypocalcemia`、`hypercalcemia`（统一读取 `brainNotify.default.marked` / `strong`，默认 65 / 85 mm；`sexualArousal === 3` 且 `sexualResponse.phase === 'orgasm'` 时改用高潮余韵文案，并与 `sexualOrgasm` 边沿去重）。
- 高潮与受阻边沿：`sexualResponse.lastOrgasmAtSimMin` 与会话记录不同且距当前仿真分钟 ≤ 5 min（未睡着、`nsfwSexualEnabled`，未配置时回退旧版 `nsfw`）时触发 `sexualOrgasm` 边沿通知；若主动提交 `orgasm` 被拒（`lastOrgasmBlockReason` 为 `'below_threshold'` 或 `'refractory'`）且 `lastAttemptedOrgasmAtSimMin` 更新，则触发 `sexualOrgasmBlocked` `context` 说明并绕开无关普通冷却；超过 5 min 视为陈旧高潮事件仅静默同步水位不再补发。
- 漏尿边沿：`bladder.involuntaryVoidedMl` 由 `<= 0` 跃升至 `> 0` 时产生一次 `involuntaryVoid` 紧急 `wake` 候选，待归零后复位边沿标记 `lastInvoluntaryVoidedMl`。
- 非标扩展 `sensations` 支持 `intensityMm`、`urgent?: boolean`、`nsfw?: boolean`、`contextText?: string`、`wakeText?: string`。普通强度采用 65 / 85 / 40 mm 滞回（含 `3 -> 2` 步降）。经过可见性过滤后，任意有限强度的 `urgent: true` 可从已报普通或重要感受升级为紧急。持续标记只提醒一次，标记解除或信号消失后可以进入新事件。所有通知仍遵循睡眠与紧急退避策略，文本经过零数字清洗。
- 高危判据（直接视作 `isUrgent` 并强制 `mode: 'wake'`）：`involuntaryVoid`、`dyspnea >= 90` mm、`heat >= 85` mm、`cold >= 85` mm、`hypoglycemia >= 85` mm、`blood.systolicMmHg < 78` mmHg（同步将 `palpitation` 提升到 3 档），以及可见扩展感受声明 `urgent: true`。达到 `wakeAtLevel`（默认 3 档 `>= 85` mm）的普通强信号按重要通道处理。

**滞回水位与步骤降**：每个会话保存核心 `levels`、内置扩展 `sensations` 与非标扩展 `sensationLevels`（均存 `0 / 2 / 3`）。观测 `< resetBelow (40 mm)` 时清零水位（并触发对应通道退避复位）；`40–64 mm`（1 档）保持原水位锁定不复位；升至更高档可直接触发；`3 -> 2` 允许步降并复位紧急退避。

**双轨指数退避（取消小时/每日硬封顶）**：已移除 `minIntervalMin`、`maxPerHour` 与 `maxPerDay`，改为按会话维护两条独立退避轨道：
- **普通通道（`context`）**：`baseIntervalMin = 20` min 起，每次发送后 `backoffStep + 1`，按 `min(maxIntervalMin, baseIntervalMin × 2^step)` 递增：`20 → 40 → 80 → 160 → 240` min（`maxIntervalMin = 240` 封顶）。
- **紧急唤醒通道（`wake`）**：`urgentBaseIntervalMin = 5` min 起，按 `5 → 10 → 20 → 40 → 60` min 递增（`urgentMaxIntervalMin = 60` 封顶）；紧急发送穿透普通冷却，但发送同时更新 `lastSentAt = now`，避免紧急唤醒后紧跟一条普通 `context` 打扰。

**缓解重置**：
- 当任一已锁定信号跌破 `resetBelow`（40 mm）时复位普通退避（若原水位 `>= wakeAtLevel` 则同步复位紧急退避）；由 3 档降到 2 档也复位紧急退避。
- 当本轮收到匹配的缓解动作（或排泄/排乳结果）时复位对应水位与退避：`urinate` / `bladder.voidedMl > 0`、`defecate` / `colon.defecatedG > 0`、`express_milk` / `breastfeed` / `mammaryGlands.ejectedMilkMl > 0`、`sleep` / `isSleeping`、`wake_up`、`eat`、`drink`、`stop_exercise`（复位 `muscleFatigue`/`sweatDamp`/`dyspnea`/`palpitation` 曾触发的退避）。

**睡眠抑制、堆积、NSFW 门控与跨动作抑卫**：
- **睡眠抑制与堆积**：`sleep.sleeping === true` 时屏蔽 `sleepiness` 与高潮事件候选，普通 `context` 与未达抬高睡眠门槛（浅睡/REM 92 mm、深睡 95 mm）的信号转入 `sleepBacklog`（同步记录睡眠期间出现后又平复的小插曲）；跨过睡眠门槛触发常规唤醒脱离睡眠，紧急危机直接惊醒并压制普通与重要两级暂不混发；非紧急脱离睡眠时强制以 `mode: 'wake'` 通知已醒来并集中注入 `sleepBacklog`。
- **NSFW 门控**：`getNsfwSexualSetting() === false` 时将 `sexualArousal`、`libido`、`sexualOrgasm` 屏蔽；`getNsfwLactationSetting() === false` 时屏蔽 `mammaryFullness`（未配置时各自回退旧版 `nsfw`）；标记 `nsfw: true` 的扩展感受按两个类别的并集门控（任一类别开启即显示，两类均关闭时屏蔽）。
- **排尿/排便/排乳动作卫士**：本轮 `urinate` 或 `voidedMl > 0` / `involuntaryVoidedMl > 0` 时抑制 `urinary`；本轮 `defecate` 或 `defecatedG > 0` 时抑制 `bowelUrgency`；本轮 `ejectedMilkMl > 0` 或泌乳期执行 `express_milk` / `breastfeed` 时抑制 `mammaryFullness`。

**补充说明（2026-11-25 节律、睡眠细化与自主神经更新）**：现行清单（40 / 女性 43 / 男性 42 脚本）已新增 `brain/autonomic.ts`（`autonomic` 部位，14 项 `design` 参数）与共享 `wake-evaluation.ts`：`sleep.ts` 现维护 `sleepStage`、`sleepInertiaMm`、`wakeEvent` 并支持主动动作唤醒与同轮惊醒；`hypothalamusEndocrine`（CRH 昼夜节律 + 交感驱动）与 `thermoregulation`（昼夜体温设定点 ±0.25°C + 睡眠 -0.2°C）已接入本地时钟 `lib/circadian.js`。详见 [`2026-11-25-circadian-sleep-autonomic-design.md`](../../../docs/superpowers/specs/2026-11-25-circadian-sleep-autonomic-design.md)。

**补充说明（2026-11-26 内分泌动力学、中枢奖赏、性反应与泌乳更新）**：现行清单（41 / 女性 44 / 男性 43 脚本）新增 `brain/reward.ts`（`reward` 部位：`wantingMm`、`hedonicMm`、`satietyMm`），`pituitary` 改用绝对物理浓度单位（`prolactinNgMl`、`oxytocinPgMl`、`acthPgMl`）并与 `mammaryGlands` 吸吮/挤奶刺激联动；`autonomic` 接入共享性释放评估与 `sexualResponse.afterglowMm` + `reward.hedonicMm` 副交感回升；`interoception` 扩展至 23 个 `mm` 字段（新增 `mammaryFullnessMm`、`hedonicCalmMm`，并接入女性 E2/P4+奖赏+泌乳素性欲与轻度 `hedonicCalmMm` 压力缓冲）；`brainNotify` 追踪 `lastOrgasmAtSimMin`（5 分钟防陈旧边沿触发高潮通知，并与性兴奋通知去重）及泌乳挤奶/哺乳缓解提示。详见 [`2026-11-26-reproductive-lactation-reward-endocrine-design.md`](../../../docs/superpowers/specs/2026-11-26-reproductive-lactation-reward-endocrine-design.md)。

**补充说明（2026-12-20 动脉压力感受反射首版）**：`brain/autonomic.ts` 新增 `posture` 字段、`set_posture` 动作、10 项参数（`baroreflexGainScale` 默认 `null`/`unset` 为总门控，其余 9 项 `design`）与条件路径：门控开启时读轮初 `bodyFluid.plasmaVolumeMl`、`blood.systolicMmHg` 与上一轮 `posture`，按容量/体位等效亏缺、运动与睡眠设定点生成 `sympDelta`/`paraDelta`；反之以旧低血压公式运行且不读 `bodyFluid`。`heart/heart.ts` 同步新增 3 项参数并仅在 `heart.parasympatheticRateGain` 非 `null`、轮初清醒且本轮非有效睡眠时单侧消费 `autonomic.parasympatheticMm`（默认关闭）。门控默认关闭时既有轨迹逐位保持；`body_state` 不展示新数值、不新增通知、不写 M70 慢轴。测试见 [`test/organs.autonomic.test.mjs`](../../../test/organs.autonomic.test.mjs)、[`test/organs.heart.test.mjs`](../../../test/organs.heart.test.mjs)、[`test/organs.baroreflex-gateway.test.mjs`](../../../test/organs.baroreflex-gateway.test.mjs) 与 `scenarios/baroreflex-*.json`；参数全部 `design`/`unset`、`source: null`，未做人体验证或 `validated`。

**多感受零数字聚合与补算保护**：
- 存在可发送候选时，紧急通道优先并合并同轮所有新跨档候选（`mode: 'wake'`），否则发送普通候选（`mode: 'context'`）。候选按“危机优先 → 档位降序 → 固定临床优先级 `SIGNAL_PRIORITY`”排序，去重后以 `身体感受：...；...。` 聚合在 280 字符内；所有单句与聚合文本均经 `hasDigits`（`/\d|\p{Nd}/u`）拦截，含数字即回退通用无数字提示。
- 目标会话优先取 `io.boundSessionId`，仅当其为空时依次回落到 `io.actions` 最后一条 `sessionId` → `prev.lastSessionId`。
- 启动补算轮带 `io.suppressNotifications = true`：`brainNotify` 只调和下降水位，不调用 `io.notify`，不消耗退避步数与时间戳。

**未实现/未实测**：多会话同时绑定、以及本次新增日志/回执与血钙通知逻辑的真实 DSH 会话验收（当前仅完成离线单测、模拟宿主与真实 Gateway 集成测试）。Gateway 的 `GET /notifications` 仍是待确认队列；投递泵在 `inject`/`followup` 入队后 ACK，同时向 `logs/notification-history.json` 写入投递记录并在收到 `agent/inbox/inserted` 后补写阅读回执时间（若宿主不触发该事件则保留 `insertedAtWallTimeMs: null`）。
