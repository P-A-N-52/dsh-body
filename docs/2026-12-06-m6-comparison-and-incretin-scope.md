# M6 低胰岛素响应对照结果与餐后肠促胰素最小可实现范围

**状态区分：**
- **已实现并通过 Gateway 回归：** M6 可选低胰岛素响应建档预设、标准 75 g 混合餐场景、可复现双臂对比脚本、**肝糖输出直接胰岛素抑制**（已按 `SRC-RIZZA-1981` + `SRC-MEVORACH-1998` 在 `liver/glycogen.ts` 落地并剥离高血糖重复抑制）、静态实测结果及 Gateway 回归测试（含 180 min 禁食基线一致性与物质守恒）；默认身体 `body-modules.json` 与其他大系统保持不变。
- **仍是设计目标 / 规划草案：** 下方第三节的**餐后肠促胰素（GLP-1/GIP/CCK）最小可实现范围**仍为 `design` / 计划范围，本次未混入 GLP-1/GIP 改动。全仓库当前仍无任何 `validated` 参数。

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

## 2. 实测对比结果（当前 HEAD 接入“胰岛素直接抑制肝糖输出”后真实 Gateway 运行数据）

### 2.1 核心指标汇总与组间差值

数据来自 [`scenarios/m6-standard-meal-75g.result.json`](../scenarios/m6-standard-meal-75g.result.json)（双臂逐轮葡萄糖池质量守恒残差最大值为 `5.27e-15 g` 与 `7.33e-15 g`，全身碳水–糖原–清除质量守恒残差最大值为 `5.40e-13 g` 与 `4.41e-13 g`，远低于 `1e-6 g` 容限；肾糖排泄全程为 `0 g`；另有 `180 min` 空腹禁食对照证实双臂血糖恒为 `90 mg/dL`、胰岛素 `60 pmol/L`、累计肝糖输出完全相等 `17.28 g`）：

| 观测维度 | 指标 | 对照组 (`control`) | 低响应组 (`lowResponse`) | 差值 (`low - ctrl`) | 相对变化 |
| --- | --- | --- | --- | --- | --- |
| **餐后血糖** | 峰值浓度 (`mg/dL`) | `118.29` | `124.63` | `+6.34` | `+5.36%` |
| | 达峰时间 (`min`) | `78` | `93` | `+15` | `+19.23%` |
| | 2 小时血糖 (`mg/dL`) | `115.70` | `123.12` | `+7.42` | — |
| | 0–180 min 增量 AUC (`mg·min/dL`) | `3849.47` | `4674.30` | `+824.83` | `+21.43%` |
| | 0–360 min 增量 AUC (`mg·min/dL`) | `6332.32` | `7737.61` | `+1405.29` | `+22.19%` |
| **血浆胰岛素** | 峰值浓度 (`pmol/L`) | `94.48`（`1.575×` 基线） | `102.59`（`1.710×` 基线） | `+8.11` | `+8.58%` |
| | 达峰时间 (`min`) | `99` | `112` | `+13` | — |
| | 0–360 min 增量 AUC (`pmol·min/L`) | `7737.79` | `9475.60` | `+1737.81` | `+22.46%` |
| **肝糖输出与储存** | 0–180 min 肝输出 (`g`) | `12.6711` | `13.6918` | `+1.0207` | `+8.06%` |
| | 0–360 min 累计肝输出 (`g`) | `26.2673` | `28.2570` | `+1.9897` | `+7.57%` |
| | 谷值速率 / 最大输出抑制率 / 谷值时间 | `0.062914 g/min` / `34.46%` (`93 min`) | `0.070041 g/min` / `27.04%` (`100 min`) | `+0.007127 g/min` / `-7.42 pp` | `+7 min` 延迟 |
| | 0–180 min 肝储糖 (`g`) | `7.2284` | `7.3030` | `+0.0746` | `+1.03%` |
| | 0–360 min 累计肝储糖 (`g`) | `12.0302` | `12.5162` | `+0.4860` | `+4.04%` |
| | 360 min 净肝糖原变化 (`g`) | `-14.2553`（终值 `65.7447 g`） | `-15.7606`（终值 `64.2394 g`） | `-1.5053` | 净损耗更多 |
| **肌肉摄糖与肌糖原** | 0–180 min 肌摄糖 (`g`) | `16.9296` | `15.4631` | `-1.4665` | `-8.66%` |
| | 0–360 min 累计肌摄糖 (`g`) | `27.4969` | `26.0912` | `-1.4057` | `-5.11%` |
| | 肌糖原净增量 (`g`) | `27.4203` | `26.0126` | `-1.4077` | `-5.13%` |
| **其他清除通道** | 非胰岛素依赖剩余清除 (`g`) | `53.4630` | `55.7403` | `+2.2773` | `+4.26%` |

### 2.2 关键时间点轨迹对比（节选自实测时间序列）

| `simMin` | `glucoseMgDl` (Ctrl / Low) | `insulinPmolL` (Ctrl / Low) | `liverOutputGPerMin` (Ctrl / Low) | `liverStorageGPerMin` (Ctrl / Low) | `muscleUptakeGPerMin` (Ctrl / Low) | `cumLiverOutputG` (Ctrl / Low) | `cumMuscleUptakeG` (Ctrl / Low) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `0` | `90.00 / 90.00` | `60.00 / 60.00` | `0 / 0`（初始） | `0 / 0` | `0 / 0` | `0 / 0` | `0 / 0` |
| `30` | `105.09 / 105.41` | `68.59 / 68.69` | `0.0810 / 0.0845` | `0.0243 / 0.0236` | `0.0495 / 0.0462` | `2.7253 / 2.7564` | `0.4967 / 0.4772` |
| `60` | `117.04 / 120.46` | `87.25 / 89.56` | `0.0661 / 0.0735` | `0.0489 / 0.0464` | `0.1140 / 0.0972` | `4.8835 / 5.0951` | `3.0962 / 2.7492` |
| `90` | `117.98 / 124.60` | `94.21 / 100.73` | `0.0629 / 0.0702` | `0.0536 / 0.0532` | `0.1295 / 0.1144` | `6.8004 / 7.2349` | `6.8561 / 6.0000` |
| `120` | `115.70 / 123.12` | `93.51 / 102.40` | `0.0639 / 0.0705` | `0.0501 / 0.0519` | `0.1205 / 0.1119` | `8.6979 / 9.3403` | `10.6305 / 9.4256` |
| `180` | `109.86 / 115.55` | `86.73 / 94.60` | `0.0687 / 0.0748` | `0.0388 / 0.0419` | `0.0898 / 0.0882` | `12.6711 / 13.6918` | `16.9296 / 15.4631` |
| `240` | `104.91 / 108.56` | `80.05 / 85.24` | `0.0740 / 0.0796` | `0.0289 / 0.0315` | `0.0641 / 0.0645` | `16.9593 / 18.3307` | `21.4825 / 19.9979` |
| `360` | `99.45 / 101.19` | `72.61 / 75.01` | `0.0808 / 0.0854` | `0.0182 / 0.0198` | `0.0382 / 0.0392` | `26.2673 / 28.2570` | `27.4969 / 26.0912` |

### 2.3 对照人体标准餐与钳夹数据暴露出的进展与边界

结合已登记人体文献（[`source-index.csv`](../organs/human-organs/references/source-index.csv) 中 `SRC-BASU-2009`、`SRC-BOCK-2006`、`SRC-FIRTH-1986`、`SRC-SINGHAL-2002`、`SRC-POLONSKY-1988`、`SRC-FRECKMANN-2007` 与钳夹拆分 `SRC-RIZZA-1981`、`SRC-MEVORACH-1998`、`SRC-KOLTERMAN-1980`、`SRC-KOLTERMAN-1981`、`SRC-GROOP-1989`），接入肝糖输出直接胰岛素抑制后的当前状态与界限如下：

1. **已解决“低响应组肝输出反而更低”的反常方向：** 现行 [`glycogen.ts`](../organs/human-organs/liver/glycogen.ts) 已把血糖本身抑制（`liver.outputGlucoseSuppressionScaleMgDl = 124 mg/dL`，`SRC-MEVORACH-1998`）与血浆胰岛素直接抑制（`liver.outputInsulinHalfSuppressionPmolL = 174 pmol/L`，`SRC-RIZZA-1981` 按 `liver.insulinSensitivity / 0.5` 缩放）并入同一个饱和分母 `1 / (1 + glucoseTerm + insulinTerm)`，既避免原 `excessMgDl / 30` 代理带来的血糖–胰岛素双重抑制，也让低响应组 0–3 h（`+8.06%`）和 0–6 h（`+7.57%`）肝糖输出均高于对照组、最大抑制由 `34.46%` 降至 `27.04%` 且谷值后移 `+7 min`（与 `SRC-SINGHAL-2002`、`SRC-KOLTERMAN-1980/1981`、`SRC-GROOP-1989` 方向一致）。
2. **餐后胰岛素上升仍偏温和、且缺门静脉浓度梯度（下一阶段待解）：** 现行 [`insulin.ts`](../organs/human-organs/pancreas/insulin.ts) 仍未接 GLP-1/GIP 肠促胰素倍增，75 g 餐对照组峰胰岛素仅 `94.48 pmol/L`（`1.575×` 基线，达峰 `99 min`），低于 `SRC-RIZZA-1981` 外周 `ED50 = 174 pmol/L` 与 `SRC-BASU-2009` 健康混合餐峰值 `673 ± 126 pmol/L`。同时模型以体循环血浆 `insulinPmolL` 直接喂给肝脏，未单独建模门静脉首过高于外周的生理梯度；也因此低响应组虽净肝糖原亏损更多（`-15.76 vs -14.26 g`），但因高血糖持续拉高质量作用储糖请求（`excess / (excess + 15)`）而使 6 h `cumulativeStorageG` 略高 `+4.04%`，且 `53.5–55.7 g` 葡萄糖仍由非胰岛素依赖 `residualDisposalHalfTimeMin = 60 min` 清走。
3. **当前低响应预设模拟的是“早中度、胰岛尚能代偿”的表型：** 低响应组峰胰岛素高于对照组（`102.59 vs 94.48 pmol/L`），且保留高浓度完全反应倾向；这在方向上更接近 `SRC-POLONSKY-1988` 的非糖尿病肥胖代偿高胰岛素与 `SRC-KOLTERMAN-1980/1981` 的 IGT 右移阶段，而不是伴 β 细胞早相分泌衰竭的显性 T2D（`SRC-BASU-2009`）或伴葡萄糖自调节 `124 mg/dL` 失效（`SRC-MEVORACH-1998`）。
4. **参数来源与动物/试剂独立区分：** `124 mg/dL` 与 `174 pmol/L` 分别引用人体 `SRC-MEVORACH-1998` 与 `SRC-RIZZA-1981`（`n=15`），但因单位换算、`±` 未标注及单分母建模均保持 `status: design`；`pancreasEndocrine` 可饱和清除 `3890 pmol/L` 参考含猪胰岛素研究（`SRC-THORSTEINSSON-1987`）仍属 `design`；清醒犬门静脉研究 `SRC-SINDELAR-1998` 已在台账标 `excluded` 单列排除，未纳入人体参数依据。全仓仍无 `validated` 参数。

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
   - **独立正交前置项（`已于当前阶段完成`）：** `liver/glycogen.ts` 的 `outputG` 已独立补入基于 `insulinPmolL`（`SRC-RIZZA-1981`）与 `liver.insulinSensitivity` 的直接抑制，并以 `SRC-MEVORACH-1998` 尺度分离纯高血糖作用；接入肠促胰素时不应再次修改该肝输出分母，只需让升高的生理胰岛素峰值自然传过已有肝/肌接收口并对比 `SRC-BASU-2009` 等混合餐曲线。

### 3.2 暂缓（需要下游决策器或跨清单重构）

- **PYY3-36（`SRC-BATTERHAM-2003`）：** 主要作用于下丘脑弓状核调节随后自由进食量，而当前网关没有“自动进食决策器”，若补入只能挤进 `interoception.fullness` 与 GLP-1/CCK 重叠。
- **`stomach` 肠抑胃反射重接与 `human-lipid` 预设 `gallbladder` / `pancreasExocrine` 改线：** 目前 `stomach` 已用 `duodenum.nutrientExposure` 压住过快排空并通过全部 M1/M2 测试，`gallbladder`/`pancreasExocrine` 也用 `intestinalLipid` 负荷；在健康口服 vs 静注胰腺闭环未稳前不同步改胃排空和脂质预设，防止回归面瞬间扩大。
- **水盐/RAAS、T3 双室、骨化三醇/FGF23/磷、GnRH 反馈：** 四者各属独立大轴（见 [`organ-hormone-signal-matrix.md`](./organ-hormone-signal-matrix.md#重点激素与人体数据缺口逐项登记当前实现-vs-规划边界)），严禁与肠促胰素并行乱改。

### 3.3 不做

- **不把未分化的动物实验（如大鼠胰腺腺泡离体试剂、啮齿类 GLP-1/GIP 表达曲线）冒充人体定量校准。**
- **不在无消费者时拆出过多中间肽（如 glicentin、oxyntomodulin、amylin、pancreatic polypeptide）或 DPP-4 酶学分室。**
- **不在 `body-modules.json` 静默引入破坏默认身体 24 h 静息血糖 `90 mg/dL` / 胰岛素 `60 pmol/L` 稳态或既有水/排空基线的强制改动**（所有新增益必须在 `incretin` 基线 `1` 或 `nutrientExposure = 0` 时严格归零）。
