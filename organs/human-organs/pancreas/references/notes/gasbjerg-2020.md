# gasbjerg-2020 — 健康男性液态混合餐下内源性 GIP 与 GLP-1 受体单独/联合拮抗试验

| 项 | 值 |
| --- | --- |
| source_id | `SRC-GASBJERG-2020` |
| PMID / DOI | `32077470` / `10.1210/clinem/dgz175` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/32077470/ |
| 归属系统 | 糖代谢 / 肠-胰岛内分泌轴（M6 混合餐肠促胰素开关对照依据） |
| 取数 / 核对 | PubMed 摘要与原文结果检索核对 / 待全文逐表核对 |
| 获取状态 | 仅摘要与检索片段已核对（`abstract_read`） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处，不复制原图或整表 |

## 1. 能回答的问题

在健康男性摄入液态混合餐（`1894 kJ`，追踪 `0–270 min`）时，分别或联合拮抗内源性 GIP 受体（`GIP(3-30)NH2`）和 GLP-1 受体（`exendin(9-39)NH2`），对餐后血糖基线扣减曲线下面积（bsAUC）与 C-肽/葡萄糖 AUC 比值产生多大影响？

## 2. 设计与受试者

- 设计：随机、双盲、安慰剂对照、四臂交叉临床试验。
- 人群与纳入条件：健康男性成人志愿者。
- 样本量与分组：`n = 12` 名健康男性完成全部四臂。
- 餐前状态：空腹基础态。

## 3. 刺激

- 餐型与能量：标准化液态混合餐，`1894 kJ`（约 `453 kcal`），餐后观测 `0–270 min`（4.5 h）。
- 四臂拮抗干预：联合拮抗（`GIP(3-30)NH2` + `exendin(9-39)NH2`）、单拮抗 GIP、单拮抗 GLP-1、生理盐水安慰剂。

## 4. 测量

- 测的量与单位：血浆葡萄糖基线扣减曲线下面积 `bsAUC`（`mmol/L × min`）、C-肽:葡萄糖 AUC 比值。
- 时间原点与采样网格：`t = 0 min` 为混合餐起点，高频连续采血覆盖 `0–270 min`（具体采血时间点表待全文核对）。
- 统计量与离散度：均值 `±` 离散度（`±` 类型待全文确认，按 `reported_unlabelled` 标注；另附组间 `P` 值）。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plasma glucose bsAUC | placebo (intact GIP + GLP-1) | meal start (`t=0`) | `0–270 min` | `116` mmol/L·min | mean | `± 154` (`mean ± SD`，摘要原文) | 12 | PubMed / Research summary (`PMID: 32077470`) |
| plasma glucose bsAUC | GLP-1 blockade alone | meal start (`t=0`) | `0–270 min` | `171` mmol/L·min (`P = 0.046` vs dual) | mean | `± 114` (`reported_unlabelled`) | 12 | PubMed / Research summary (`PMID: 32077470`) |
| plasma glucose bsAUC | GIP blockade alone | meal start (`t=0`) | `0–270 min` | `180` mmol/L·min (`P = 0.048` vs dual) | mean | `± 141` (`reported_unlabelled`) | 12 | PubMed / Research summary (`PMID: 32077470`) |
| plasma glucose bsAUC | dual GIP + GLP-1 blockade | meal start (`t=0`) | `0–270 min` | `261` mmol/L·min (`P = 0.015` vs placebo) | mean | `± 142` (`reported_unlabelled`) | 12 | PubMed / Research summary (`PMID: 32077470`) |
| C-peptide:glucose AUC ratio | dual blockade vs placebo / single | meal start (`t=0`) | `0–270 min` | 联合阻断显著低于安慰剂（`P = 0.014`）、单 GIP（`P = 0.0057`）与单 GLP-1（`P = 0.0038`） | 组间显著检验 | — | 12 | PubMed / Research summary (`PMID: 32077470`) |

## 6. 可用于本项目

- 可支持：
  1. **混合餐下肠促胰素开关对照的直接方向与量级：** 阻断内源性 GIP + GLP-1（相当于关闭肠促胰素开关）使健康成人混合餐后血糖增量 AUC 明显升高（`116 -> 261 mmol/L·min`）、C-肽:葡萄糖分泌比显著下降；反之，开启生理肠促胰素反馈应**抬升餐后胰岛素反应并压低餐后血糖峰值与 iAUC**；
  2. **避免强行拆分 GIP 与 GLP-1 系数的混合餐证据：** 在混合餐条件下，单阻断 GLP-1（`171 ± 114`）与单阻断 GIP（`180 ± 141 mmol/L·min`）对血糖增量 AUC 的影响几乎相等且方差极大，与 75 g 纯葡萄糖液下 GIP 主导（`SRC-GASBJERG-2019`）存在餐型依赖差异；在模型尚未细分脂质/蛋白肠内分泌刺激及不同受体下游前，保留单一合并可关闭代理更为严谨。
- 不可用于：样本为 `12` 名健康男性、液态混合餐 `1894 kJ`（~453 kcal），与仓库 `m6-standard-meal-75g.json`（500 kcal、75 g 碳水、混合固态/液态口径）不完全一致，且摘要未列完整胰岛素浓度绝对值，不可直接标为 `validated`。

## 7. 不能推出 / 未报告

- 摘要与检索记录未给出具体碳水/脂肪/蛋白克数、完整采样分钟表、血浆胰岛素绝对峰值（`pmol/L`）以及安慰剂臂血糖 bsAUC 离散度。

## 8. 原文定位

- 摘要：`PMID: 32077470`（*J Clin Endocrinol Metab* 2020;105(3):e725–e738, DOI `10.1210/clinem/dgz175`）Abstract。
- 全文图表：未读取。

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读项：`n = 12` 健康男性、1894 kJ 液态混合餐 0–270 min、葡萄糖 bsAUC `116 / 171±114 / 180±141 / 261±142 mmol/L·min` 及 C-肽:葡萄糖比 `P` 值。
