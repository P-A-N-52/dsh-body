# M6 低胰岛素响应对照结果与餐后肠促胰素最小可实现范围

**状态区分：**
- **已实现并通过 Gateway 回归：** M6 可选低胰岛素响应建档预设、标准 75 g 混合餐场景、可复现双臂对比脚本、静态实测结果与 4 项 Gateway 回归测试；默认身体 `body-modules.json` 与默认参数文件保持不变。
- **仍是设计目标 / 规划草案：** 下方第三节基于本次实测诊断出的**餐后肠促胰素（GLP-1/GIP/CCK）最小可实现范围**及“肝糖输出直接胰岛素抑制”补充项均为 `design` / 计划范围，本轮未修改任何生理脚本。全仓库当前仍无任何 `validated` 参数。

---

## 1. M6 对照实现与可复现运行方式

### 1.1 双臂设定（唯一变量原则）

两臂均使用完全一致的 46 个默认脚本、`profile: { weightKg: 75, heightCm: 170 }`、v3 `createBody()` 初始化及真实 Gateway（`autoTick: false`、固定虚拟时钟 `2026-12-01T08:00:00Z`、每轮 60 s）：

| 对照臂 | 建档来源 | `liver.insulinSensitivity` | `muscleGlucose.insulinSensitivity` | 其余 44+ 模块与初始 `parts` |
| --- | --- | --- | --- | --- |
| 对照组 (`control`) | [`body-modules.json`](../body-modules.json)（经 `buildControlCreationSpec()`） | `0.5`（默认，`design`） | `1`（默认，`design`） | 基准初态（血糖 `90 mg/dL`、胰岛素 `60 pmol/L`、肝糖原 `80 g`、肌糖原合计 `300 g`） |
| 低响应组 (`lowResponse`) | [`organs/presets/low-insulin-response/body-create.json`](../organs/presets/low-insulin-response/body-create.json) | `0.125`（`0.25×` 缩放，`design` 覆盖） | `0.25`（`0.25×` 缩放，`design` 覆盖） | 与对照组逐字节一致（`initialStateIdentical: true`） |

### 1.2 标准餐场景与复现命令

- 场景文件：[`scenarios/m6-standard-meal-75g.json`](../scenarios/m6-standard-meal-75g.json) — `t = 0 min` 经 `eat` 投入 `volumeMl: 500`、`energyKcal: 500`、`carbohydrateG: 75`、`mealKind: "mixed"`、`durationMin: 10`，连续追踪 `360 min`。
- 复现与产出：
  - `node tools/verify-m6-insulin-response.mjs --out scenarios/m6-standard-meal-75g.result.json`（[`tools/verify-m6-insulin-response.mjs`](../tools/verify-m6-insulin-response.mjs) -> [`scenarios/m6-standard-meal-75g.result.json`](../scenarios/m6-standard-meal-75g.result.json)）
  - `node --test test/organs.m6-insulin-response.test.mjs`（[`test/organs.m6-insulin-response.test.mjs`](../test/organs.m6-insulin-response.test.mjs)，含初态一致、参数差分、360 min 质量守恒与方向断言、以及 `restartAtMinute: 60` 重启参数持久化）

---

## 2. 实测对比结果（当前 HEAD 真实 Gateway 运行数据）

### 2.1 核心指标汇总与组间差值

数据来自 [`scenarios/m6-standard-meal-75g.result.json`](../scenarios/m6-standard-meal-75g.result.json)（双臂逐轮葡萄糖池质量守恒残差最大值为 `6.11e-15 g` 与 `7.11e-15 g`，全身碳水–糖原–清除质量守恒残差最大值为 `5.97e-13 g` 与 `3.27e-13 g`，远低于 `1e-6 g` 容限；肾糖排泄全程为 `0 g`）：

| 观测维度 | 指标 | 对照组 (`control`) | 低响应组 (`lowResponse`) | 差值 (`low - ctrl`) | 相对变化 |
| --- | --- | --- | --- | --- | --- |
| **餐后血糖** | 峰值浓度 (`mg/dL`) | `116.81` | `121.16` | `+4.35` | `+3.72%` |
| | 达峰时间 (`min`) | `80` | `92` | `+12` | `+15.0%` |
| | 2 小时血糖 (`mg/dL`) | `114.48` | `119.60` | `+5.12` | — |
| | 0–180 min 增量 AUC (`mg·min/dL`) | `3642.44` | `4194.06` | `+551.62` | `+15.14%` |
| | 0–360 min 增量 AUC (`mg·min/dL`) | `5952.63` | `6810.59` | `+857.96` | `+14.41%` |
| **血浆胰岛素** | 峰值浓度 (`pmol/L`) | `92.70`（`1.545×` 基线） | `98.25`（`1.638×` 基线） | `+5.55` | `+5.99%` |
| | 达峰时间 (`min`) | `101` | `110` | `+9` | — |
| | 0–360 min 增量 AUC (`pmol·min/L`) | `7275.63` | `8343.00` | `+1067.37` | `+14.67%` |
| **肝糖输出与储存** | 0–180 min 肝输出 (`g`) | `10.6577` | `10.1477` | `-0.5100` | `-4.79%` |
| | 0–360 min 累计肝输出 (`g`) | `22.8025` | `21.8526` | `-0.9499` | `-4.17%` |
| | 最大输出抑制率 / 谷值时间 | `47.19%` (`81 min`) | `50.95%` (`93 min`) | — | — |
| | 0–180 min 肝储糖 (`g`) | `6.8379` | `6.6600` | `-0.1779` | `-2.60%` |
| | 0–360 min 累计肝储糖 (`g`) | `11.3029` | `11.1769` | `-0.1260` | `-1.11%` |
| **肌肉摄糖与肌糖原** | 0–180 min 肌摄糖 (`g`) | `15.8699` | `13.9474` | `-1.9225` | `-12.11%` |
| | 0–360 min 累计肌摄糖 (`g`) | `25.6124` | `23.0591` | `-2.5533` | `-9.97%` |
| | 肌糖原净增量 (`g`) | `25.5429` | `22.9933` | `-2.5496` | `-9.98%` |
| **其他清除通道** | 非胰岛素依赖剩余清除 (`g`) | `52.8474` | `54.2375` | `+1.3901` | `+2.63%` |

### 2.2 关键时间点轨迹对比（节选自实测时间序列）

| `simMin` | `glucoseMgDl` (Ctrl / Low) | `insulinPmolL` (Ctrl / Low) | `liverOutputGPerMin` (Ctrl / Low) | `liverStorageGPerMin` (Ctrl / Low) | `muscleUptakeGPerMin` (Ctrl / Low) | `cumMuscleUptakeG` (Ctrl / Low) |
| --- | --- | --- | --- | --- | --- | --- |
| `0` | `90.00 / 90.00` | `60.00 / 60.00` | `0 / 0`（初始） | `0 / 0` | `0 / 0` | `0 / 0` |
| `30` | `104.09 / 104.22` | `68.10 / 68.13` | `0.0662 / 0.0661` | `0.0228 / 0.0220` | `0.0463 / 0.0430` | `0.4711 / 0.4515` |
| `60` | `115.39 / 117.57` | `85.48 / 86.87` | `0.0522 / 0.0503` | `0.0459 / 0.0427` | `0.1058 / 0.0886` | `2.8821 / 2.5354` |
| `90` | `116.60 / 121.15` | `92.36 / 96.73` | `0.0508 / 0.0471` | `0.0509 / 0.0487` | `0.1216 / 0.1036` | `6.3947 / 5.4885` |
| `120` | `114.48 / 119.60` | `91.87 / 98.00` | `0.0528 / 0.0482` | `0.0477 / 0.0472` | `0.1136 / 0.1006` | `9.9491 / 8.5787` |
| `180` | `108.75 / 112.34` | `85.30 / 90.41` | `0.0590 / 0.0549` | `0.0367 / 0.0373` | `0.0840 / 0.0775` | `15.8699 / 13.9474` |
| `240` | `103.92 / 105.88` | `78.76 / 81.69` | `0.0655 / 0.0627` | `0.0270 / 0.0274` | `0.0592 / 0.0554` | `20.1034 / 17.8867` |
| `360` | `98.65 / 99.33` | `71.57 / 72.56` | `0.0744 / 0.0731` | `0.0166 / 0.0167` | `0.0346 / 0.0328` | `25.6124 / 23.0591` |

### 2.3 对照人体标准餐与钳夹数据暴露出的当前模型边界

结合已登记人体文献（[`source-index.csv`](../organs/human-organs/references/source-index.csv) 中 `SRC-BASU-2009`、`SRC-BOCK-2006`、`SRC-FIRTH-1986`、`SRC-SINGHAL-2002`、`SRC-POLONSKY-1988`、`SRC-FRECKMANN-2007` 与钳夹拆分 `SRC-RIZZA-1981`、`SRC-KOLTERMAN-1980`、`SRC-KOLTERMAN-1981`、`SRC-GROOP-1989`），本次 M6 实测揭示了四条清晰界限：

1. **餐后胰岛素上升过缓、峰值过低（直接触发第 3 节肠促胰素立项）：** 现行 [`insulin.ts`](../organs/human-organs/pancreas/insulin.ts) 没有胃肠道肠促胰素倍增通道，仅以 `0.085 pmol/(L·min·mg/dL)` 线性响应血糖，75 g 餐下对照峰胰岛素仅 `92.70 pmol/L`（`1.545×` 基线）、达峰 `101 min`。相比之下，`SRC-BASU-2009` 报告非糖尿病健康人混合餐峰胰岛素达 `673 ± 126 pmol/L`（由基线 `37 ± 6 pmol/L` 升约 `18×`），而 `SRC-RIZZA-1981` 正常人外周葡萄糖处置 $R_d$ 的半数有效胰岛素浓度为 `55 ± 7 µU/mL`（约 `330 pmol/L`）。因为模拟胰岛素滞留在低区间，`(insulinPmolL / 60 - 1)` 最大只有 `~0.55–0.64`，使肌摄糖和血糖绝对分叉偏温（血糖峰差仅 `+4.35 mg/dL`），且大量超糖负荷（`52.8–54.2 g`）被 [`glucose-core.ts`](../organs/human-compartments/glucose/glucose-core.ts) 的非胰岛素依赖 `residualDisposalHalfTimeMin = 60 min` 直接清走。
2. **肝糖输出缺 `insulinPmolL` 直接抑制与阻抗效应：** 现行 [`glycogen.ts`](../organs/human-organs/liver/glycogen.ts) 只在 `storageRequestG` 使用 `liver.insulinSensitivity`，而 `outputG` 仅使用高血糖抑制 `1 / (1 + max(0, G - 90) / 30)`，完全不读 `insulinPmolL`。因此 M6 中血糖略高的低响应组反而比对照组**多抑制了 `0.9499 g` 肝输出**（`-4.17%`），这与人体 `SRC-SINGHAL-2002`（60–240 min T2D 组 EGP 比健康对照高 `47%` 且 210 min 才达谷值）及 `SRC-KOLTERMAN-1980/1981`、`SRC-GROOP-1989`（HGP 抑制曲线右移）方向相反。
3. **当前低响应预设模拟的是“早中度、胰岛尚能代偿”的表型：** 低响应组峰胰岛素高于对照组（`98.25 vs 92.70 pmol/L`），且保留高浓度完全反应倾向；这在方向上更接近 `SRC-POLONSKY-1988` 的非糖尿病肥胖代偿高胰岛素与 `SRC-KOLTERMAN-1980/1981` 的 IGT 右移阶段，而不是伴 β 细胞早相分泌衰竭的显性 T2D（`SRC-BASU-2009` T2D 峰胰岛素低于对照 `382 vs 673 pmol/L`；`SRC-FIRTH-1986` / `SRC-GROOP-1989` 伴基线空腹 HGP 升高）。
4. **参数来源与动物/试剂独立区分：** 当前全部 M6 参数（包含本次 `0.125 / 0.25` 覆盖）均为 `design`；`pancreasEndocrine` 的可饱和清除常量 `3890 pmol/L` 也属 `design`（参考含猪胰岛素对比臂的清除量级，关联交叉钳夹研究见 `SRC-THORSTEINSSON-1987`），后续若要作独立人体定量验收，仍需脱离已见文献再行盲测或全文提取曲线拟合。

---

## 3. 基于 M6 结果的餐后肠促胰素（GLP-1 / GIP / CCK）最小可实现范围（规划）

针对 M6 对照暴露出的“无肠-胰岛放大导致餐后胰岛素仅 `1.55×`、血糖峰值低且外周敏感性区分度受限”核心瓶颈，结合仓库“单写者、轮初快照、不无故加无消费者字段、不同时改互相独立大系统”原则，给出如下 **做 / 暂缓 / 不做** 最小实现范围。

### 3.1 做（最小可实现闭环：仅 1 个薄上游部位 + 2 个明确下游消费者）

1. **新增薄部位 `incretin`（建议路径 `organs/human-organs/incretin/`，归属餐后肠促胰素模块）：**
   - **单写者职责与轮初输入：** 只读轮初 `duodenum.nutrientExposure`（`kcal/min`，反映混合餐脂肪/蛋白/混合热荷十二指肠暴露，对应 CCK / L 细胞远端刺激）和 `smallIntestine.absorbedCarbohydrateG`（或 `stomach.emptiedCarbohydrateG` / `dtMin` 率，反映 K 细胞高碳水快速吸收驱动的 GIP/GLP-1 成分）。
   - **最小输出字段（不越权写消化或血糖）：**
     - `glp1Relative`（`1` 或后续按 `pmol/L` 重构，建议初版先定义物理/相对清晰契约并参考 `SRC-TOFTNIELSEN-2001` 与 `SRC-BAGGER-2011` `25/75/125 g` 负荷梯度；未标定前明标 `design`）— 主驱动胰岛素高糖倍增与可选早相抑胃；
     - `gipRelative`（`1`，`design`）— 依赖肠道吸收葡萄糖流率、与 GLP-1 合并构成 `pancreasEndocrine` 的肠促胰素倍增输入（或若两通道无独立下游差异，**最小首步可合并为单一 `incretinFactor` + `cckRelative`**，遵循 AGENTS.md “功能拆分必须有独立状态、调节或信号消费者”）；
     - `cckRelative`（`1`，`design`，方向/量级参考 `SRC-LIDDLE-1985` 空腹→15 min 峰 6× 量级并单列其大鼠腺泡测定法边界）— 供胃排空/饱感消费。
2. **第一批下游消费者（严控仅 2–3 处，且不改无餐状态静息稳态）：**
   - **`pancreasEndocrine`（`organs/human-organs/pancreas/insulin.ts`）：** 保留基础 `60 pmol/L` 与原有静息清除不动；仅在**高糖且存在肠道吸收/肠促胰素驱动**（如 `glucose > referenceGlucoseMgDl` 门控与可配置增益 `incretinGlucoseGainMultiplier`）时放大高糖促分泌速率，使 `75 g` 口服负荷产生 `SRC-NAUCK-1986` / `SRC-BAGGER-2011` 所测的“明显高于同血糖静注”胰岛素峰（目标把健康组 75 g 餐胰岛素从 `~93 pmol/L` 抬升至人类生理峰区间数百 `pmol/L`、从而让肌肉 `(I/60 - 1)` 与后续肝胰岛素抑制真正工作）。低响应预设即可在不改胰腺参数的情况下体现更大的外周/血糖分叉，且允许通过把 `incretinGain` 设 0 一键验证等同旧行为。
   - **`interoception`（`organs/human-organs/brain/interoception.ts`）：** 把第 65–68 行已有的 `fullness.incretinGain = 0` 占位公式平滑切换到优先读取 `incretin`（当 `incretin` 未加载时保持旧 `nutrientExposure` 路径或默认为 `0`），使餐后饱感与血糖激素共享同一上游营养节拍。
   - **独立正交随手建议（单独拆任务、不与肠促胰素混改）：** 在 `liver/glycogen.ts` 的 `outputG` 中加入基于 `insulinPmolL / 60` 与 `liver.insulinSensitivity` 的直接抑制项，补全 M6 实测发现的“低敏感性组肝输出反而更低 `-4.17%`”问题，并用 `SRC-RIZZA-1981`（`ED50 29 vs 55 µU/mL`）与 `SRC-SINGHAL-2002` 做方向对照。

### 3.2 暂缓（需要下游决策器或跨清单重构）

- **PYY3-36（`SRC-BATTERHAM-2003`）：** 主要作用于下丘脑弓状核调节随后自由进食量，而当前网关没有“自动进食决策器”，若补入只能挤进 `interoception.fullness` 与 GLP-1/CCK 重叠。
- **`stomach` 肠抑胃反射重接与 `human-lipid` 预设 `gallbladder` / `pancreasExocrine` 改线：** 目前 `stomach` 已用 `duodenum.nutrientExposure` 压住过快排空并通过全部 M1/M2 测试，`gallbladder`/`pancreasExocrine` 也用 `intestinalLipid` 负荷；在健康口服 vs 静注胰腺闭环未稳前不同步改胃排空和脂质预设，防止回归面瞬间扩大。
- **水盐/RAAS、T3 双室、骨化三醇/FGF23/磷、GnRH 反馈：** 四者各属独立大轴（见 [`organ-hormone-signal-matrix.md`](./organ-hormone-signal-matrix.md#重点激素与人体数据缺口逐项登记当前实现-vs-规划边界)），严禁与肠促胰素并行乱改。

### 3.3 不做

- **不把未分化的动物实验（如大鼠胰腺腺泡离体试剂、啮齿类 GLP-1/GIP 表达曲线）冒充人体定量校准。**
- **不在无消费者时拆出过多中间肽（如 glicentin、oxyntomodulin、amylin、pancreatic polypeptide）或 DPP-4 酶学分室。**
- **不在 `body-modules.json` 静默引入破坏默认身体 24 h 静息血糖 `90 mg/dL` / 胰岛素 `60 pmol/L` 稳态或既有水/排空基线的强制改动**（所有新增益必须在 `incretin` 基线 `1` 或 `nutrientExposure = 0` 时严格归零）。
