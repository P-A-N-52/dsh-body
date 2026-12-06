# rizza-1981 — 正常人梯度高胰岛素正常血糖钳夹拆分肝糖产生与外周摄糖剂量-反应曲线

| 项 | 值 |
| --- | --- |
| source_id | `SRC-RIZZA-1981` |
| PMID / DOI | `7018254` / `10.1152/ajpendo.1981.240.6.E630` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/7018254/ |
| 归属系统 | 肝 / 骨骼肌 / 内分泌（拆分 HGP 抑制与 Rd 激活的钳夹剂量-反应基准） |
| 取数 / 核对 | PubMed 摘要及仓库历史引用核对 / 待全文抽读分步表值 |
| 获取状态 | 摘要已读（付费或未读正文曲线图/表） |
| 取数日期 | `2026-12-06` |
| 许可 | 仅记录笔记与出处 |

## 1. 能回答的问题

在维持血浆葡萄糖稳态正常（euglycemic clamp）的前提下，逐级静脉输注不同浓度胰岛素时，健康成人的内源性葡萄糖产生（HGP）抑制半数有效胰岛素浓度 $ED_{50}$ 与外周葡萄糖利用（$R_d$）激活 $ED_{50}$ 分别在什么量级、两者灵敏度相差多大？

## 2. 设计与受试者

- 设计：多级阶梯序贯高胰岛素正常血糖钳夹 + `[3-3H]` 葡萄糖示踪。
- 人群与纳入条件：健康正常成人志愿者。
- 样本量与分组：单组 15 人。
- 餐前状态：钳夹前基础空腹稳态（详细禁食时长待全文）。
- 随机、盲法、交叉顺序：自身阶梯递增输注胰岛素速率。

## 3. 刺激

- 餐型 / 饮品：静脉序贯分级输注外源胰岛素并变率输注葡萄糖钳夹维持正常血糖（非经口进餐）。
- 体积、能量、组成、稠度：多级稳态血浆胰岛素钳夹阶梯（覆盖生理餐后至超生理约 `200–700 µU/mL` 区间）。
- 进食时长与方式：外源静脉持续输注达到每一阶梯稳态。
- 与哪一臂配对比较：自身同一队列内部比较**肝端（HGP 抑制）**与**外周端（葡萄糖利用 $R_d$）**的胰岛素剂量-反应曲线。

## 4. 测量

- 仪器或量表：`[3-3H]` 葡萄糖同位素稀释估算内源葡萄糖产生速率与全身摄糖利用率 + 血浆胰岛素 RIA。
- 测的量与单位：血浆胰岛素半数有效浓度 $ED_{50}$（`µU/mL`；按经典 `1 µU/mL ≈ 6.0 pmol/L` 近似折算仅作量级对比，原文以 `µU/mL` 报告）、最大摄糖速率（`mg/(kg·min)`）。
- 分母或量表两端：全身通量按体重 `kg` 归一化；抑制按各自基础产糖率 `100%` 抑制为完全效应。
- 时间原点与采样网格：每阶梯达到稳态后的采样均值（详细时间轴需待全文）。
- 统计量与离散度：原文摘要报告 `±`（如 `29 ± 2 µU/mL`、`55 ± 7 µU/mL`），但摘要未明写 `±` 为 SEM 还是 SD——按台账规范标注 `reported_unlabelled`，不猜。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| half-max suppression of HGP (`ED50`) | healthy | steady-state clamp step | clamp steady state | `29` µU/mL (`~174 pmol/L`) | mean | `± 2` (`± 类型未标注`) | 15 | PubMed 摘要 |
| complete suppression of HGP | healthy | steady-state clamp step | clamp steady state | `~60` µU/mL (`~360 pmol/L`) | 摘要近似值 | 未报告 | 15 | PubMed 摘要 |
| half-max stimulation of glucose utilization `Rd` (`ED50`) | healthy | steady-state clamp step | clamp steady state | `55` µU/mL (`~330 pmol/L`; vs HGP `P < 0.01`) | mean | `± 7` (`± 类型未标注`) | 15 | PubMed 摘要 |
| maximal glucose utilization `Rd` | healthy | steady-state clamp step | `200–700 µU/mL` | `10–11` mg/(kg·min) | 摘要区间 | 未报告 | 15 | PubMed 摘要 |

## 6. 可用于本项目

- 可支持：核心生理分离原理——**肝（HGP 抑制，`ED50 ≈ 29 µU/mL`）对胰岛素的敏感性明显高于外周（骨骼肌 $R_d$，`ED50 ≈ 55 µU/mL`，`P < 0.01`）**；在本阶段用于确立 `liver.outputInsulinHalfSuppressionPmolL = 174 pmol/L`（`29 µU/mL × 6.0 pmol/µU`，`status: design`，`source: SRC-RIZZA-1981`），使 `G = 90 mg/dL`、默认 `liver.insulinSensitivity = 0.5` 时 `174 pmol/L` 正好半抑制基础肝糖输出。
- 只可用于探索：对比当前线性模型（`muscleGlucose` 无上限、`1 + k*(I/60 - 1)`）与真实钳夹 S 型饱和上界（约 `10–11 mg/(kg·min)`）及高剂量完全抑制区（`~60 µU/mL ≈ 360 pmol/L`）的差异范围。
- 不可用于：**不能**把 `ED50` 的 `µU/mL` 换算值或模型内单分母双曲线形式声称已拟合或“已验证”；外周静脉钳夹消除了内源分泌的门静脉首过梯度，且动物机理研究（如清醒犬 `SRC-SINDELAR-1998`）单列排除、不参与人体定量校准。

## 7. 不能推出 / 未报告

- 摘要未给出各阶梯的具体时间点、完整剂量-反应拟合方程系数以及 `±` 为 SD 还是 SEM。
- 全组仅健康人，无低胰岛素敏感性或肥胖/糖尿病对照臂（对照可见 Kolterman 1980/1981、Groop 1989）。
- 原文测得的是包含肾脏在内的全身内源糖产生 EGP，而模型当前仅让 `liver` 读取 `insulinPmolL`，`kidneyGluconeogenesis` 不重复扣减胰岛素。

## 8. 原文定位

- 摘要：`PMID: 7018254` Abstract（*Am J Physiol* 1981;240(6):E630–E639）
- 正文图/表/面板：未读正文，具体图/表编号暂标未核对
- 补充材料：未读取

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读的图与点：摘要 `29 ± 2` / `55 ± 7` / `~60 µU/mL` 数字核对及期刊信息复核（*Am J Physiol*）
- 与取数行的差异：修正仅作 `reported_unlabelled`，不猜 SEM/SD
