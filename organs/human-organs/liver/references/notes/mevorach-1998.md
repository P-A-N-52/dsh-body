# mevorach-1998 — 正常与 2 型糖尿病成人等胰岛素高血糖钳夹下仅高血糖（glucose per se）对 EGP 的抑制

| 项 | 值 |
| --- | --- |
| source_id | `SRC-MEVORACH-1998` |
| PMID / DOI | `9710443` / `10.1172/JCI2720` |
| 原文链接 | https://pmc.ncbi.nlm.nih.gov/articles/PMC508937/ |
| 归属系统 | 肝 / 糖代谢（高血糖本身 vs 胰岛素直接抑制的独立拆分基准） |
| 取数 / 核对 | PubMed 摘要与 PMC508937 片段核对 / 正文 Table 1 具体例数与曲线细节待全文抽取 |
| 获取状态 | 开放获取（本次依据 PubMed 摘要及 PMC 片段） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处 |

## 1. 能回答的问题

当经生长抑素阻断内源分泌并用外源基础输注维持血浆胰岛素、胰高血糖素和生长激素恒定不变（等胰岛素稳态）时，单纯把血浆葡萄糖从 `90 mg/dL` 倍增至 `180 mg/dL`，在非糖尿病对照与 2 型糖尿病患者中各能抑制多少百分比的内源性葡萄糖产生（EGP）？

## 2. 设计与受试者

- 设计：生长抑素胰腺钳夹对照研究（比较正常血糖 `90 mg/dL` vs 高血糖 `180 mg/dL` 阶梯）。
- 人群与纳入条件：非糖尿病成人对照（nondiabetic）与 2 型糖尿病成人患者（DM2；试验前先过夜低剂量胰岛素归一基线血糖）。
- 样本量与分组：本次检索的 PubMed 摘要与检索片段未单列两组各自精确人数（标 `未报告`，不猜）。
- 餐前状态：过夜后基线稳态（DM2 组过夜低剂量胰岛素正常化血糖后启动钳夹）。
- 随机、盲法、交叉顺序：疾病分组对比。

## 3. 刺激

- 餐型 / 饮品：静脉生长抑素输注 + 恒定基础胰岛素、胰高血糖素与生长激素替代，同步改变静脉葡萄糖钳夹靶值。
- 体积、能量、组成、稠度：血浆葡萄糖在相同且恒定的基础激素背景下分别维持在 **`90 mg/dL`** 与 **`180 mg/dL`** 两个稳态平台。
- 进食时长与方式：静脉稳态钳夹（非经口进餐）。
- 与哪一臂配对比较：同组内 `180 mg/dL` 平台相对 `90 mg/dL` 平台变化；以及非糖尿病对照 vs 2 型糖尿病。

## 4. 测量

- 仪器或量表：葡萄糖同位素示踪测定 EGP（total glucose output / glucose cycling 与净 EGP）及全身外周摄糖。
- 测的量与单位：血浆葡萄糖浓度（`mg/dL`），EGP 与外周摄糖相对 `90 mg/dL` 基线的百分比变化（`%`）。
- 分母或量表两端：相对同一套基础激素平台下 `90 mg/dL` 基线的百分比变化。
- 时间原点与采样网格：正常血糖（`90 mg/dL`）与高血糖（`180 mg/dL`）两段稳态钳夹期。
- 统计量与离散度：摘要仅报告组均百分比变化（`42%`、`69%`、`49%`），具体 `±` 离散度与精确绝对通量需读 PMC508937 正文确认。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| EGP suppression by hyperglycemia per se (`90 → 180 mg/dL`) | nondiabetic | euinsulinemic clamp | `180 vs 90 mg/dL` steady state | `-42%`（剩余约 `58%`） | 摘要组均值 | 未报告 | 未报告（摘要未单列） | PubMed 摘要 |
| EGP suppression by hyperglycemia per se (`90 → 180 mg/dL`) | T2D (DM2) | euinsulinemic clamp | `180 vs 90 mg/dL` steady state | 未显著降低（failed to lower EGP） | 摘要定性 | 未报告 | 未报告（摘要未单列） | PubMed 摘要 |
| peripheral glucose uptake stimulation (`90 → 180 mg/dL`) | nondiabetic | euinsulinemic clamp | `180 vs 90 mg/dL` steady state | `+69%` | 摘要组均值 | 未报告 | 未报告（摘要未单列） | PubMed 摘要 |
| peripheral glucose uptake stimulation (`90 → 180 mg/dL`) | T2D (DM2) | euinsulinemic clamp | `180 vs 90 mg/dL` steady state | `+49%` | 摘要组均值 | 未报告 | 未报告（摘要未单列） | PubMed 摘要 |

## 6. 可用于本项目

- 可支持：剥离 `liver/glycogen.ts` 此前存在的**血糖–胰岛素双重抑制/代理混淆**——此前无直接胰岛素通道时，`suppressionScaleMgDl = 30 mg/dL` 在 `180 mg/dL` 单独就抑制 `75%`，远强于人体恒定基础胰岛素下“纯高血糖本身”的 `42%` 抑制幅度。将血糖单独抑制特征尺度按 `1 / (1 + 90 / 124) ≈ 0.579` 设为 `liver.outputGlucoseSuppressionScaleMgDl = 124 mg/dL`（`status: design`，`source: SRC-MEVORACH-1998`），使高血糖分支只保留血糖本身作用，从而让直接胰岛素通道 cleanly 承担激素抑制。
- 只可用于探索：T2D 状态下连“血糖本身对 EGP 的抑制（glucose effectiveness on EGP）”亦会受损——当前 M6 低胰岛素响应预设**仅**下调 `liver.insulinSensitivity` 而不改 `124 mg/dL`（即暂不建 T2D 血糖自调节失效），这一取舍已在文档标明边界。
- 不可用于：因摘要未抽取样本量与正态/非参数误差，且 `124 mg/dL` 为跨模型双曲线反算而非原始测量参数，**不得**将 `124 mg/dL` 标为人体直接测量或 `validated`。

## 7. 不能推出 / 未报告

- 本轮未读取正文表格：分组样本量 `n`、受试者年龄/BMI、钳夹维持胰岛素具体 `pmol/L` 数值以及各组 EGP 绝对速率（`mg/(kg·min)`）均暂标未报告。
- 全身 EGP 示踪不能直接分解肝糖原分解 vs 肾糖异生；模型暂把该幅度映射在 `liver` 基础输出上，与 `kidneyGluconeogenesis` 保持区分。

## 8. 原文定位

- 摘要：`PMID: 9710443` Abstract（`DOI: 10.1172/JCI2720`）
- 正文图/表/面板：`PMC508937` 正文（具体 Table/Figure 编号待全文逐表抽取）
- 补充材料：未读取

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读的图与点：摘要 `90` vs `180 mg/dL`、`42%`、`69%`、`49%` 与全文结构核对
- 与取数行的差异：无；不推测未报告样本量
