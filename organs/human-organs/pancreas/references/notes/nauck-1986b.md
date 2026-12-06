# nauck-1986b — 健康青年成人递增口服葡萄糖负荷（25/50/100 g）与等血糖静注的肠促胰素效应

| 项 | 值 |
| --- | --- |
| source_id | `SRC-NAUCK-1986B` |
| PMID / DOI | `3522621` / `10.1210/jcem-63-2-492` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/3522621/ |
| 归属系统 | 糖代谢 / 肠-胰岛内分泌轴（M6 餐后肠促胰素反馈依据） |
| 取数 / 核对 | PubMed 摘要核对 / 待全文逐表核对 |
| 获取状态 | 仅摘要已核对（`abstract_read`） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处，不复制原图或整表 |

## 1. 能回答的问题

健康年轻成人在摄入递增剂量口服葡萄糖（25 g、50 g、100 g）并与各自等血糖静脉葡萄糖输注配对对比时，按外周静脉胰岛素、C-肽及去卷积胰岛素分泌率计算的肠促胰素效应百分比如何随负荷递增，以及外周胰岛素与真实分泌率之间有多大差异？

## 2. 设计与受试者

- 设计：单组自身交叉对照（三剂量口服葡萄糖 + 三次匹配等血糖静脉葡萄糖输注）。
- 人群与纳入条件：年轻代谢健康成人志愿者。
- 样本量与分组：`n = 6`（全部受试者均完成三剂量配对）。
- 餐前状态：空腹基础态（具体禁食时长摘要未单列）。

## 3. 刺激

- 口服臂：分别为 `25 g`、`50 g`、`100 g` 口服葡萄糖负荷。
- 静脉对照臂：三日分别行等血糖静脉葡萄糖输注以复现对应口服血糖轨迹。

## 4. 测量

- 测的量与单位：外周静脉免疫反应性胰岛素（IRI）、C-肽、基于 C-肽动力学计算的整合胰岛素分泌率（ISR）；肠促胰素贡献比例以口服总响应为 `100%` 计（单位 `%`）。
- 时间原点与采样网格：以口服/静注起点为 `t = 0 min` 的连续血样（具体采血时刻网格与总时长摘要未单列）。
- 统计量与离散度：摘要报告百分比均值（离散度未在摘要列出）。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| incretin contribution (venous IRI) | healthy, 25 g oral vs isoglycemic IV | load start (`t=0`) | integrated | `85.6%` | mean | 未单列 | 6 | PubMed Abstract (`PMID: 3522621`) |
| incretin contribution (venous IRI) | healthy, 50 g oral vs isoglycemic IV | load start (`t=0`) | integrated | `74.9%` | mean | 未单列 | 6 | PubMed Abstract (`PMID: 3522621`) |
| incretin contribution (venous IRI) | healthy, 100 g oral vs isoglycemic IV | load start (`t=0`) | integrated | `93.0%` | mean | 未单列 | 6 | PubMed Abstract (`PMID: 3522621`) |
| incretin contribution (integrated C-peptide) | healthy, 25–100 g oral vs isoglycemic IV | load start (`t=0`) | integrated | `27.6%–62.9%` | mean range across loads | 未单列 | 6 | PubMed Abstract (`PMID: 3522621`) |
| incretin contribution (kinetic insulin secretion rate) | healthy, 25–100 g oral vs isoglycemic IV | load start (`t=0`) | integrated | `19.2%–61.0%` | mean range across loads | 未单列 | 6 | PubMed Abstract (`PMID: 3522621`) |

## 6. 可用于本项目

- 可支持：肠促胰素对 β 细胞胰岛素分泌的增强随口服葡萄糖负荷单调递增；同时揭示**外周血浆胰岛素计算的肠促胰素比例（75–93%）显著高于 C-肽/真实分泌率比例（19–61%）**，因为肝脏首过胰岛素清除随分泌量可饱和下降。
- 只可用于探索：约束单室血浆胰岛素模型中口服放大倍数的生理量级边界，避免因仅看外周百分比而过度放大分泌增益。
- 不可用于：小样本（`n = 6`）纯葡萄糖液试验，不区分 GLP-1 与 GIP，不可直接拟合为混合餐参数或标为 `validated`。

## 7. 不能推出 / 未报告

- 摘要未报告各负荷下逐点血糖/胰岛素浓度绝对值、采血间隔和标准差/标准误。
- 本模型当前为单室血浆胰岛素可饱和清除，未单独建模肝门静脉首过提取差异。

## 8. 原文定位

- 摘要：`PMID: 3522621`（*J Clin Endocrinol Metab* 1986;63(2):492–498, DOI `10.1210/jcem-63-2-492`）Abstract。
- 全文图表：未读取。

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读项：`n = 6`、25/50/100 g 剂量、IRI `85.6/74.9/93.0%`、C-肽 `27.6–62.9%`、ISR `19.2–61.0%`。
