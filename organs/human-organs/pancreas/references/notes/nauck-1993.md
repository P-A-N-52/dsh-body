# nauck-1993 — 健康成人近生理浓度外源人 GIP 与 GLP-1(7-36) 酰胺相加促胰岛素分泌试验

| 项 | 值 |
| --- | --- |
| source_id | `SRC-NAUCK-1993` |
| PMID / DOI | `8473405` / `10.1210/jcem.76.4.8473405` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/8473405/ |
| 归属系统 | 糖代谢 / 肠-胰岛内分泌轴（M6 餐后 GLP-1/GIP 合并代理与葡萄糖依赖性依据） |
| 取数 / 核对 | PubMed 摘要核对 / 待全文逐表核对 |
| 获取状态 | 仅摘要已核对（`abstract_read`） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处，不复制原图或整表 |

## 1. 能回答的问题

在健康成人近生理高血糖水平下，以接近口服 50 g 葡萄糖所达生理血浆浓度的外源合成人 GIP 与 GLP-1(7-36) 酰胺单独或联合静脉输注时，两者对 β 细胞胰岛素分泌表现为叠加（additive）还是互斥，且口服 50 g 葡萄糖后的血浆 GIP/GLP-1 浓度量级分别是多少？

## 2. 设计与受试者

- 设计：单组自身多臂交叉试验（口服 50 g 葡萄糖、等血糖静脉葡萄糖输注、等血糖静注 + GIP、等血糖静注 + GLP-1(7-36) 酰胺、等血糖静注 + GIP 与 GLP-1 联合）。
- 人群与纳入条件：健康成人志愿者。
- 样本量与分组：`n = 8`（全部完成多臂对照）。
- 餐前状态：空腹基础态（禁食时长摘要未单列）。

## 3. 刺激

- 口服臂：`50 g` 葡萄糖溶于 `400 mL` 水。
- 静脉对照与激素输注臂：等血糖静脉葡萄糖输注单独，或联用近生理速率合成人 GIP 与/或 GLP-1(7-36) 酰胺静脉输注。

## 4. 测量

- 测的量与单位：免疫反应性 GIP（`pmol/L`）、免疫反应性 GLP-1（`pmol/L`）、血浆葡萄糖、胰岛素与 β 细胞分泌响应；肠促胰素效应（`%`）。
- 时间原点与采样网格：以口服或输注起点为 `t = 0 min` 的高频连续采血（摘要注明口服后 GLP-1 在 `10–30 min` 呈短暂轻度升高；完整采样网格待全文核对）。
- 统计量与离散度：均值 `±` 离散度（摘要未标明 SD 或 SEM，记为 `reported_unlabelled`）。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| immunoreactive GIP peak | 50 g / 400 mL oral glucose | load start (`t=0`) | post-load peak | `337` pmol/L | mean | `± 43` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 8473405`) |
| immunoreactive GLP-1 basal | 50 g / 400 mL oral glucose | load start (`t=0`) | basal | `25–30` pmol/L | range of means | 未单列 | 8 | PubMed Abstract (`PMID: 8473405`) |
| immunoreactive GLP-1 peak | 50 g / 400 mL oral glucose | load start (`t=0`) | `10–30 min` | `41` pmol/L | mean | `± 4` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 8473405`) |
| incretin effect | 50 g oral vs isoglycemic IV | load start (`t=0`) | integrated | `41%` | mean | `± 5%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 8473405`) |
| achieved plasma GIP during infusion | isoglycemic IV + GIP | infusion start | steady infusion | `464` pmol/L | mean | `± 73` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 8473405`) |
| achieved plasma GLP-1 during infusion | isoglycemic IV + GLP-1 | infusion start | steady infusion | `54` pmol/L | mean | `± 3` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 8473405`) |
| beta-cell / insulin response | combined GIP + GLP-1 vs either alone | infusion start | integrated | 联合输注显著高于单独 GIP 或单独 GLP-1（呈相加效应） | 组间显著检验 | — | 8 | PubMed Abstract (`PMID: 8473405`) |

## 6. 可用于本项目

- 可支持：
  1. 在近生理浓度和餐后高血糖条件下，GIP 与 GLP-1 对人 β 细胞具有**相加（additive）的葡萄糖依赖性促分泌作用**；
  2. 口服后 `10–30 min` 即出现肠促胰素升高，支撑 `smallIntestine.incretin.responseHalfTimeMin = 10 min`（`design`）的分钟级时间尺度；
  3. 当下游仅有单一 β 细胞胰岛素分泌消费者且不区分近/远端肠分泌细胞时，采用合并的无量纲 GLP-1/GIP 代理是生理合理的最小抽象，而非强行编造两组独立系数。
- 不可用于：本试验为外源合成肽恒速输注对比 50 g 纯糖液，且早期 RIA 测得的基础 GLP-1（25–30 pmol/L）含非特异性/代谢片段，不能直接拿来标定现代活性 GLP-1（7-36）绝对浓度 `pmol/L`。

## 7. 不能推出 / 未报告

- 摘要未给出精确血糖钳夹浓度表、个体胰岛素峰值绝对值及完整采血时间点列表。
- 不能直接给出混合餐下内源性 GIP 与 GLP-1 在总肠促胰素效应中的精确固定权重（需结合内源受体拮抗研究 `SRC-GASBJERG-2019`、`SRC-GASBJERG-2020`）。

## 8. 原文定位

- 摘要：`PMID: 8473405`（*J Clin Endocrinol Metab* 1993;76(4):912–917, DOI `10.1210/jcem.76.4.8473405`）Abstract。
- 全文图表：未读取。

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读项：`n = 8`、口服 50 g 后 GIP `337±43 pmol/L` 与 GLP-1 `25–30 -> 41±4 pmol/L`、肠促胰素效应 `41±5%`、相加促分泌结论。
