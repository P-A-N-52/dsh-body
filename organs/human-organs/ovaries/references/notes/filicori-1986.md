# filicori-1986 — 正常月经周期各阶段 LH/FSH 脉冲频率与幅度的时相变化

| 项 | 值 |
| --- | --- |
| source_id / citekey | `SRC-FILICORI-1986` / `filicori-1986` |
| 标题 | Characterization of the physiological pattern of episodic gonadotropin secretion throughout the human menstrual cycle |
| 作者 | Marco Filicori, Nanette Santoro, George R. Merriam, William F. Crowley Jr. |
| 期刊 | J Clin Endocrinol Metab, 1986 Jun;62(6):1136–1144 |
| PMID / DOI | `3084534` / `10.1210/jcem-62-6-1136` |
| 原文链接 | <https://pubmed.ncbi.nlm.nih.gov/3084534/> |
| 归属系统 | 生殖（卵巢周期 / 下丘脑 GnRH–垂体 LH/FSH 反馈方向） |
| 获取状态 | PubMed 摘要（NCBI E-utilities efetch，2026-12-20）；全文未读，摘要级事实待全文核对 |
| 登记状态 | `candidate` / `abstract_read` / `exploratory` / `results_seen`（`source-index.csv`） |

## 1. 能回答的问题

正常排卵月经周期中，LH/FSH 脉冲频率与幅度在卵泡期、黄体期各阶段的方向性变化是什么；黄体期孕酮暴露时长与脉冲减慢是否相关？

## 2. 设计与受试者

- 对象：正常女性，共分析 51 个排卵周期（`n` 女性人数摘要未单列）。
- 采样：在卵泡早期（EFP）、卵泡中期（MFP）、卵泡晚期（LFP）及黄体早期（ELP）、黄体中期（MLP）、黄体晚期（LLP）各阶段，每 10 min 采血 20–24 h；LH 序列用两种计算机辅助脉冲检测算法分析。
- 获取边界：以上均来自 PubMed 摘要，未读原文表格、图或个体数据。

## 3. 报告的结果（摘要级）

| quantity | 阶段 | value | statistic | 摘要定位 |
| --- | --- | --- | --- | --- |
| LH interpulse interval | EFP → LFP | `94 ± 4` → `71 ± 4` min（`P < 0.001`） | mean ± SEM | Abstract |
| LH interpulse interval | ELP → LLP | `103 ± 8` → `216 ± 39` min（`P < 0.001`） | mean ± SEM | Abstract |
| 平均 LH 脉冲幅度 | EFP / MFP / LFP | `6.5 ± 0.4` / `5.1 ± 0.8` / `7.2 ± 1.2` mIU/mL | mean ± SEM | Abstract |
| 平均 LH 脉冲幅度 | ELP / MLP / LLP | `14.9 ± 1.7` / `12.2 ± 2.0` / `7.6 ± 1.1` mIU/mL | mean ± SEM | Abstract |
| FSH 与 LH 分泌相关 | 全部研究 | 在 0–10 min 滞后范围内 82% 的研究显著相关（`P < 0.05`） | 比例 | Abstract |

- 摘要结论要点：
  1. EFP 与 ELP 夜间睡眠相关地减慢促性腺激素脉冲频率；
  2. LH 分泌频率从 EFP 到 MFP、LFP 增加；
  3. MFP 的 LH 脉冲幅度下降，提示雌激素对下丘脑–垂体轴的负反馈增强和/或 GnRH 分泌减少；
  4. 黄体期 LH 脉冲频率与幅度进行性降低，且与下丘脑–垂体轴暴露于孕酮的持续时间相关；
  5. LH 与 FSH 分泌关系密切，提示两者共享共同刺激因子。

## 4. 可用于本项目

- 仅支撑方向：黄体期 P4 暴露使 GnRH/LH 脉冲频率代理下降、黄体期 LH 脉冲幅度下降；卵泡期与黄体期阶段差异可用于 `ovaries` 可选 HPG 闭环 ODE 的定性形状参考（`design`）。
- 不支撑任何定量实现常数：摘要只给各阶段组均值 ± SEM 与间期，无个体轨迹、无 E2/P4 阈值/增益、无半时、无 GnRH 绝对浓度或脉冲幅度转换，也没有将 P4 时长映射到频率的剂量—反应方程。`ovaries.hpg*` 新增参数全部为 `design` / `source: null` 工程占位，不得据此标 `prior`/`validated`。
- 不支撑睡眠相关亚日脉冲建模、FSH 独立动力学、inhibin 或抑制素反馈；也不支撑把摘要两组数值直接换算为本模型系数。

## 5. 不能推出与待核边界

- 摘要未单列受试者人数、周期纳入标准细节、两种脉冲检测算法名称/阈值与原始绝对 LH 数值；全文待核对，当前仅按摘要登记。
- 不能把摘要中的 `P < 0.001` 当成模型拟合或独立验证结果；本模型未在任何数据上拟合这些参数。
- 登记保留 `use_status = exploratory`、`blinding = results_seen`，不是 `validated` 或独立验证来源。
