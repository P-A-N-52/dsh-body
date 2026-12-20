# 卵巢（ovaries）：Stricker 周期浓度、LH/FSH、慢性高 PRL/哺乳抑制与可选 HPG 闭环 ODE

**功能标签：** 生殖（女性周期钟、性激素绝对浓度代理）。

`ovaries` 只有一个脚本 `menstrual-cycle.ts`，默认按 29.3 d 周期（`SRC-BULL-2019`）与 `SRC-STRICKER-2006` 每日血清中位数表插值输出 `estradiolPmolL`（pmol/L）、`progesteroneNmolL`（nmol/L）、`lhIuL`（IU/L）、`fshIuL`（IU/L），以及受慢性持续高 PRL 与规整泌乳刺激调节的慢时间常数 `cycleSuppression`（0–0.95，半衰期 5 天）。仅在 `ovaries.hpgClosedLoopGainScale` 显式设为 `[0, 1]` 的有限数时，改走可选的 HPG 闭环 ODE（见第 2 节）；默认门控 `null`/`unset` 仍是原查表轨迹。它没有动作、没有 `transfer`、不发送通知。主要消费者包括 [`uterus`](../uterus/README.md)、[`interoception`](../brain/README.md)（女性排卵期 E2 促进 / 黄体期 P4 抑制 `libidoMm`）、[`thermoregulation`](../brain/README.md)（读取轮初 `progesteroneNmolL` 经自身三参数映射 `lutealSetpointOffsetC`，无 `phase` 门控；只读不写）与 `sexualResponse`（女性性反应分型与排卵/卵泡唤醒增幅；模块 M55 起随内容仓 `dsh-body-nsfw` 分发）。

**状态口径。** 当前实现：脚本与参数在 `organs/human-organs/ovaries/`，只随独立女性清单 `body-modules.female.json` 加载（根清单 49 部位 / 44 份唯一参数文件；女性清单 52 / 47；男性清单 51 / 46）。`menstrual-cycle.parameters.json` 共 25 项：`cycleLengthDays = 29.3`、`follicularLengthDays = 16.9`、`lutealLengthDays = 12.4` 标 `prior`（`SRC-BULL-2019`）；Stricker 日中位数轨迹来自 `stricker-2006.md`，`hyperprolactinemiaThresholdNgMl = 35 ng/mL`、`suppressionOnsetDays = 7 d`、`suppressionHalfTimeDays = 5 d` 与 `startCycleDay = 5` 标 `design`（参考 `SRC-HOSKOVA-2022` / `SRC-PAGEWILSON-2007`）；新增的 `ovaries.hpgClosedLoopGainScale` 为 `null`/`unset`（默认关闭 ODE），其余 17 个 `ovaries.hpg*` 参数全部 `design` / `source: null`，是工程占位而非人体测量或拟合，未标 `validated`。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "ovaries.cycleLengthDays": 30 } }
```

### menstrual-cycle.parameters.json

参数文件：[`menstrual-cycle.parameters.json`](menstrual-cycle.parameters.json)。入口及清单：[`menstrual-cycle.ts`](menstrual-cycle.ts)（[女性](../../../body-modules.female.json)）。读取脚本：[`menstrual-cycle.ts`](menstrual-cycle.ts)。

慢性高 PRL 与哺乳是不同抑制输入；`nsfw: false` 关哺乳支路，不关闭普通周期或慢性高 PRL 支路。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `ovaries.cycleLengthDays` | `29.3` | `d` | `prior` | 无 | — |
| `ovaries.follicularLengthDays` | `16.9` | `d` | `prior` | 无 | — |
| `ovaries.lutealLengthDays` | `12.4` | `d` | `prior` | 无 | 保留：读取并要求非空，但不参与周期或分期；不能独立调黄体期。 |
| `ovaries.startCycleDay` | `5` | `d` | `design` | 无 | 补初值，不重置已有的周期日。 |
| `ovaries.hyperprolactinemiaThresholdNgMl` | `35` | `ng/mL` | `design` | 无 | — |
| `ovaries.suppressionOnsetDays` | `7` | `d` | `design` | 无 | — |
| `ovaries.suppressionHalfTimeDays` | `5` | `d` | `design` | 无 | — |
| `ovaries.hpgClosedLoopGainScale` | `null` | `1` | `unset` | 无 | 未设值，不是 0。 |
| `ovaries.hpgGnrhMinimum` | `0.2` | `1` | `design` | 无 | — |
| `ovaries.hpgP4GnrhSuppressionGain` | `0.7` | `1` | `design` | 无 | — |
| `ovaries.hpgProlactinGnrhSuppressionGain` | `0.5` | `1` | `design` | 无 | — |
| `ovaries.hpgFollicleGrowthHalfTimeDays` | `8` | `d` | `design` | 无 | — |
| `ovaries.hpgFollicleRegressionHalfTimeDays` | `2` | `d` | `design` | 无 | — |
| `ovaries.hpgFollicleFshGain` | `1` | `1` | `design` | 无 | — |
| `ovaries.hpgE2PositiveThresholdPmolL` | `600` | `pmol/L` | `design` | 无 | — |
| `ovaries.hpgE2PositiveReferencePmolL` | `900` | `pmol/L` | `design` | 无 | — |
| `ovaries.hpgE2SensitivityGain` | `1` | `1` | `design` | 无 | — |
| `ovaries.hpgSensitivityHalfTimeDays` | `0.5` | `d` | `design` | 无 | — |
| `ovaries.hpgSurgeSensitivityThreshold` | `0.35` | `1` | `design` | 无 | — |
| `ovaries.hpgLutealRiseHalfTimeDays` | `1` | `d` | `design` | 无 | — |
| `ovaries.hpgLutealSupportDays` | `6` | `d` | `design` | 无 | — |
| `ovaries.hpgLutealFallHalfTimeDays` | `2` | `d` | `design` | 无 | — |
| `ovaries.hpgLutealEndThreshold` | `0.08` | `1` | `design` | 无 | — |
| `ovaries.hpgE2LutealGain` | `0.5` | `1` | `design` | 无 | — |
| `ovaries.hpgFshE2SuppressionGain` | `0.2` | `1` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 脚本、字段与单位

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `cycleDay` | `d` | 周期内第几天；legacy 分支 `0 ≤ cycleDay < 29.3`，按 `1 − 0.85 × cycleSuppression(t)` 的分段解析积分延缓推进；ODE 分支仅在月经重置归 0，不按 29.3 d 强制回卷 |
| `cycleLengthDays` | `d` | 29.3 d（Bull 2019 `prior`）；两分支均作为常量写回 |
| `phase` | `-` | `follicular` / `ovulatory` / `luteal` |
| `estradiolPmolL` | `pmol/L` | 血清雌二醇参考轨迹插值（legacy）或 `e2Frac` 线性映射（ODE），受 `1 − cycleSuppression` 向卵泡早期基底 140 pmol/L 压低 |
| `progesteroneNmolL` | `nmol/L` | 血清孕酮参考轨迹插值（legacy）或 `L` 线性映射（ODE），受 `1 − cycleSuppression` 向基底 0.8 nmol/L 压低 |
| `lhIuL` | `IU/L` | 血清黄体生成素插值（legacy）或 `G × S` 输出（ODE），受 `cycleSuppression` 向 3.3 IU/L 压低 |
| `fshIuL` | `IU/L` | 血清卵泡刺激素插值（legacy）或 `G`/`S`/E2 抑制输出（ODE），受 `cycleSuppression` 向 5.5 IU/L 压低 |
| `cycleSuppression` | `1` | 慢性高催乳素血症或已建立 `mammaryGlands.lactating` 累积的 HPO 抑制度 `[0, 0.95]`（5 天半衰期） |
| `highProlactinDays` | `d` | 当前连续 `prolactinNgMl >= 35 ng/mL` 的累计天数；低于阈值清零，满 7 天前不启动高 PRL 抑制，已建立泌乳的抑制路径不受此等待窗限制 |
| `follicularActivityRelative` | `1` | 可选 ODE 的卵泡活动相对量 `F ∈ [0, 1]`；legacy 分支固定写 `null`，新档初始 `null` |
| `lutealActivityRelative` | `1` | 可选 ODE 的黄体活性相对量 `L ∈ [0, 1]`；legacy 分支与初始值 `null` |
| `pituitarySensitivityRelative` | `1` | 可选 ODE 的垂体对 GnRH 敏感性相对量 `S ∈ [0, 1]`；legacy 分支与初始值 `null` |
| `lutealAgeDays` | `d` | 可选 ODE 的排卵后累计天数 `A ≥ 0`（排卵当步归 0，随后累加）；legacy 分支与初始值 `null` |

`initialState` 默认取 `startCycleDay = 5`；若身体顶层配置 `profile.lactating = true` 且泌乳开关允许（`nsfwLactation`，未配置时回退旧版 `nsfw`），初始 `cycleSuppression = 0.75`。4 个新字段的 `initialState` 均为 `null`，`mode: absolute`。

## 2. 可选 HPG 闭环 ODE（`ovaries.hpgClosedLoopGainScale`）

默认 `ovaries.hpgClosedLoopGainScale = null`（`unset`）走 legacy Stricker 查表轨迹，既有 9 字段计算与实现逐位一致，只把 4 个新字段写为 `null`。仅当门控显式为 `[0, 1]` 的有限数时启用 ODE；`scale = 0` 时反馈关闭（`S_target = 0`、`G = 1`）但仍做 ODE 积分，不等同于 legacy。旧 v3 冻结参数文件缺该键（或显式 `null`）按 `null` 处理而走 legacy；显式非数字、非有限或越界抛错，消息含完整参数 ID。其余 17 个 `ovaries.hpg*` 参数缺键或显式 `null` 时回退脚本内 design 默认（与 JSON 默认一致），非有限/类型错/越界抛含完整参数 ID 的错误；装载期还校验 `hpgE2PositiveReferencePmolL > hpgE2PositiveThresholdPmolL`（错误消息含两个完整 ID）。`loadParameters` 的稀疏覆盖只注入参数文件中已存在的键，所以旧 v3 冻结文件覆盖无法仅靠覆盖表启用 ODE（与既有参数机制一致，需新参数文件含该键）。

**旧档水化与 `dt <= 0`。** 首次启用 ODE 或存档缺少新字段时，用轮初已提交旧字段水化：`F = clamp((E2 − 140)/(E2_MAX − 140), 0, 1)`、`L = clamp((P4 − 0.8)/(P4_MAX − 0.8), 0, 1)`（`E2_MAX = 939.34 pmol/L`、`P4_MAX = 42.45 nmol/L` 为 Stricker 表内最大值）、`S = 0`、`A = phase === 'luteal' ? max(0, cycleDay − (16.9 + 1)) : 0`；已有有限新字段值沿用。`dt <= 0` 时先完成水化，再保持旧字段（非负夹紧）与新字段不变。旧档处于黄体期时，首轮 `L` 由 `P4` 反推，E2 输出含 `hpgE2LutealGain × L`，可能高于旧 `estradiolPmolL`；这是水化公式的直接结果。

**子步与公式。** 每个子步按既有规则推进 `cycleSuppression` 与 `highProlactinDays`（高 PRL 目标 `max(0, (PRL − 35)/65)`；哺乳目标 `stimulationMin > 0 ? 0.85 : 0.65`，受 `nsfw` 哺乳开关门控）。为使大步长与 60 s 步几乎逐位一致，ODE 分支把本轮 `dt` 均分为不超过 **1 分钟（1/1440 d）** 的子步（`substeps = max(1, ceil(dtDays / (1/1440)))`）；这是工程实现，不是生理时间常数。每子步：

- `x = clamp((E2 − hpgE2PositiveThresholdPmolL) / (hpgE2PositiveReferencePmolL − hpgE2PositiveThresholdPmolL), 0, 1)`；`p4Frac = clamp((P4 − 0.8)/(P4_MAX − 0.8), 0, 1)`。
- `G = clamp(1 − scale × (hpgP4GnrhSuppressionGain × p4Frac + hpgProlactinGnrhSuppressionGain × cycleSuppression), hpgGnrhMinimum, 1)`（GnRH 脉冲频率/幅度代理）。
- `S_target = clamp(scale × hpgE2SensitivityGain × x², 0, 1)`。
- `ovulates = phase === 'follicular' && S >= hpgSurgeSensitivityThreshold && E2 >= hpgE2PositiveThresholdPmolL`。
- `F_target = phase === 'follicular' && !ovulates ? clamp((FSH / 5.5) × hpgFollicleFshGain, 0, 1) : 0`。
- `L_target = (ovulates || phase === 'ovulatory' || (phase === 'luteal' && A < hpgLutealSupportDays)) ? 1 : 0`。
- `S`、`F`、`L` 用一阶解析推进 `next = target + (state − target) × 2^(−Δ/T½)`：`S` 用 `hpgSensitivityHalfTimeDays`；`F` 升用 `hpgFollicleGrowthHalfTimeDays`、降用 `hpgFollicleRegressionHalfTimeDays`；`L` 升用 `hpgLutealRiseHalfTimeDays`、降用 `hpgLutealFallHalfTimeDays`。
- `menses = phase === 'luteal' && A >= hpgLutealSupportDays && L_next <= hpgLutealEndThreshold`；`A_next` 在 `menses`、卵泡期未排卵或排卵当步归 0，否则累加子步天数。
- `phase`：`menses` → `follicular`；`ovulates` → `ovulatory`；`ovulatory` 在 `A_next >= 1 d` 后转 `luteal`；其余保持。
- `cycleDay` 在 `menses` 归 0，否则累加子步天数（ODE 分支不按 29.3 d 强制回卷）；`menses` 时 `F/L/S/A` 同时归 0，下一子步起重新积累。
- 输出 `e2Frac = clamp(F + hpgE2LutealGain × L, 0, 1)`；`rawE2 = 140 + (E2_MAX − 140) × e2Frac`；`rawP4 = 0.8 + (P4_MAX − 0.8) × L`；`rawLH = clamp((3.3 + (LH_MAX − 3.3) × S) × G, 0, LH_MAX)`；`rawFSH = clamp(5.5 × G × (1 + hpgFshE2SuppressionGain × (1 − e2Frac)) + (FSH_MAX − 5.5) × S × G, 0, FSH_MAX)`（`LH_MAX = 41.19 IU/L`、`FSH_MAX = 12.82 IU/L` 为 Stricker 表最大值）；再按既有 `cycleSuppression` 公式向 `SUPPRESSED_BASAL`（140、0.8、3.3、5.5）混合，全部输出有限并夹紧。

高 PRL 混合会向基底压缩输出；FSH 的混合项在原始值低于 5.5 IU/L 时可能被拉向基底方向，因此不保证每个输出在任意情形都单调降低。ODE 分支没有新动作、`transfer` 或通知，不读 `io.wallTimeMs`；下游仍只消费 `cycleDay`、`phase`、`estradiolPmolL` 与 `progesteroneNmolL`，不读 4 个新字段。方向参考 `SRC-FILICORI-1986`（黄体期 P4 相关 LH 脉冲减慢/幅度下降）与 `SRC-ADAMS-1994`（排卵中期 LH 峰主要来自 E2 正反馈放大垂体敏感性而非 GnRH 频率加快），两者仅为摘要级 `candidate`/`exploratory`/`results_seen`；全部 `hpg*` 参数是 `design` 工程占位，不是人体拟合或独立验证。

## 3. 消费者、参数与证据

- `uterus` 在下一轮轮初读取 `cycleDay`、`phase`、`estradiolPmolL` 与 `progesteroneNmolL`（不再使用无量纲 `estradiolRelative` / `progesteroneRelative`）。
- `interoception` 仅女性身体读取 `estradiolPmolL` 与 `progesteroneNmolL` 计算周期驱动的 `libidoMm`（排卵期上调、黄体高孕酮回落，方向参考 `SRC-RONEY-2013`）。
- `thermoregulation` 读取轮初 `progesteroneNmolL` 计算自身 `lutealSetpointOffsetC = lutealSetpointOffsetMaxC × clamp((P4 − lutealProgesteroneFloorNmolL) / (lutealProgesteroneCeilingNmolL − lutealProgesteroneFloorNmolL), 0, 1)`（默认 `0.3 °C` 上限、`2/20 nmol/L` 线性饱和映射）；不按 `phase` 门控、不看 `lutealLengthDays`，也不写回本部位。黄体偏移属于体温部位字段，不是卵巢输出。
- `sexualResponse` 与 `uterus` 通过无 `testes` + 有 `ovaries` 识别女性档案（启用女性 2 min 防连跳短停顿，取消固定 20 min 绝对不应期；排卵期/高频 E2 窗口温和增幅性唤醒）。
- 文献笔记：[`bull-2019.md`](references/notes/bull-2019.md)、[`stricker-2006.md`](references/notes/stricker-2006.md)、[`hoskova-2022.md`](references/notes/hoskova-2022.md)、[`roney-2013.md`](references/notes/roney-2013.md)、[`jones-2018.md`](references/notes/jones-2018.md)（`SRC-JONES-2018`，`interoception.libidoMm` 方向参考）、[`stephenson-1985.md`](references/notes/stephenson-1985.md)（`SRC-STEPHENSON-1985`，静息食管温黄体期较卵泡期平均 +0.3 °C，仅摘要，保守锚）、[`hessemer-1985.md`](references/notes/hessemer-1985.md)、[`stachenfeld-2000.md`](references/notes/stachenfeld-2000.md)、[`cagnacci-1996.md`](references/notes/cagnacci-1996.md)、[`ecochard-2022.md`](references/notes/ecochard-2022.md)、[`baker-2020.md`](references/notes/baker-2020.md)、[`shilaih-2018.md`](references/notes/shilaih-2018.md)（黄体热偏移范围 0.3–0.7 °C 与孕酮单调/饱和方向，均不构成独立人体验证）、[`filicori-1986.md`](references/notes/filicori-1986.md)（`SRC-FILICORI-1986`，黄体期 P4 相关 LH 脉冲频率/幅度下降方向，摘要级 `exploratory`）、[`adams-1994.md`](references/notes/adams-1994.md)（`SRC-ADAMS-1994`，排卵中期 E2 正反馈放大垂体敏感性而非加快 GnRH 频率方向，摘要级 `exploratory`）与 [`page-wilson-2007.md`](../mammary-glands/references/notes/page-wilson-2007.md)。
- 未建模：完整下丘脑 GnRH 神经元网络与脉冲发生器、门脉 GnRH 绝对浓度、Kisspeptin 输入；血清 LH/FSH 分泌率与清除半时；抑制素/激活素/卵泡抑素、hCG、松弛素、SHBG；超声卵泡数目/大小与排卵检测；受孕、妊娠与胚胎着床；男性 HPG 轴、年龄相关绝经、多囊卵巢或其他周期异常疾病、高 PRL 病因与药物干预。可选 ODE 把 GnRH 频率/幅度压缩为单一代理 `G`、垂体响应压缩为 `S`，无新动作/转移/通知，也未做真实 DSH 会话或临床验证。
- 黄体热偏移只按孕酮线性饱和映射，未建模黄体期昼夜振幅减弱/低谷延迟/夜间放大、雌激素修饰、`phase` 用于热时序、发热×周期定量交互、个体差异与临床验证，现行 `0.3 °C` 上限为 `prior` 而非 `validated`。
