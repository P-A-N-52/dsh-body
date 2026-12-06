# toft-nielsen-2001 — 正常糖耐量、IGT 与 2 型糖尿病成人混合餐后 0–240 min GLP-1 与 GIP 分泌动态

| 项 | 值 |
| --- | --- |
| source_id | `SRC-TOFTNIELSEN-2001` |
| PMID / DOI | `11502801` / `10.1210/jcem.86.8.7750` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/11502801/ |
| 归属系统 | 糖代谢 / 肠-胰岛内分泌轴（M6 混合餐肠促胰素时程依据） |
| 取数 / 核对 | PubMed 摘要与原文方法/结果检索核对 / 待全文逐表核对 |
| 获取状态 | 仅摘要与检索片段已核对（`abstract_read`） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处，不复制原图或整表 |

## 1. 能回答的问题

在标准化混合餐（含约 75 g 碳水化合物）后 `0–240 min` 内，正常糖耐量（NGT）、糖耐量受损（IGT）与 2 型糖尿病（T2D）成人血浆 GLP-1 和 GIP（`pmol/L` 及 `pmol/L·240 min` AUC）如何响应？

## 2. 设计与受试者

- 设计：三组平行对照标准混合餐耐量试验。
- 人群与纳入条件：成人正常糖耐量匹配对照（NGT）、未匹配糖耐量受损受试者（IGT）及 2 型糖尿病患者（T2D）。
- 样本量与分组：总计 `102` 人（T2D `n = 54`，匹配 NGT 对照 `n = 33`，IGT `n = 15`）。
- 餐前状态：空腹基础态，于 `t = 0 min` 开始进食。

## 3. 刺激

- 餐型与能量：标准化混合餐，主队列能量约 `3,487 kJ`（约 `833 kcal`；注：此前台账占位写 `~538 kcal` 现据原文检索更正并注明待全文复核）。
- 宏量营养素组成：约 `36%` 碳水化合物（约 `75 g`）、`52%` 脂肪、`12%` 蛋白质；在 `10–15 min` 内进食完毕。

## 4. 测量

- 测的量与单位：血浆总 GLP-1（`pmol/L`；0–240 min AUC 单位 `pmol/L·240 min`）、总 GIP（C 端抗血清测定，含完整肽及代谢物，`pmol/L`）、血浆胰岛素与血糖。
- 时间原点与采样网格：`t = 0 min` 为进餐起点，连续高频采血覆盖 `0–240 min`（4 h；精确分钟采样表待全文核对）。
- 统计量与离散度：均值 `±` 离散度（摘要未标明 SD 或 SEM，按 `reported_unlabelled` 记录）。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plasma GLP-1 AUC | NGT matched control | meal start (`t=0`) | `0–240 min` | `3101` pmol/L·240 min | mean | `± 198` (`reported_unlabelled`) | 33 | PubMed Abstract (`PMID: 11502801`) |
| plasma GLP-1 AUC | T2D | meal start (`t=0`) | `0–240 min` | `2482` pmol/L·240 min (`P = 0.024` vs NGT) | mean | `± 145` (`reported_unlabelled`) | 54 | PubMed Abstract (`PMID: 11502801`) |
| plasma total GIP | NGT vs T2D | meal start (`t=0`) | `0–240 min` | 餐后显著升高；T2D 组 AUC 轻度低于 NGT | 定性/汇总 | 摘要未单列完整 AUC 均值 | 33 / 54 | PubMed Abstract (`PMID: 11502801`) |

## 6. 可用于本项目

- 可支持：混合餐（约 75 g 碳水化合物、10–15 min 进食）后 `0–240 min` 内血浆 GLP-1 与 GIP 均持续存在生理性餐后升高窗口，支持 M6 75 g 混合餐（10 min 进食、`0–360 min` 追踪）下餐后肠促胰素时间尺度。
- 只可用于探索：说明混合餐中同时存在碳水与脂质/蛋白营养刺激，当前模型仅以 `smallIntestine.absorbedCarbohydrateG / dtMin` 驱动合并无量纲代理，不冒充 `pmol/L` 绝对浓度或总/完整肽分室。
- 不可用于：本试验为观察性混合餐对比，不含等血糖静注或受体拮抗臂，无法从该文独立拆分 GLP-1 与 GIP 对 β 细胞的各自贡献系数。

## 7. 不能推出 / 未报告

- 摘要未列出逐时刻 `pmol/L` 采样均值表、完整 GIP AUC 数值及 `±` 类型。
- 主混合餐含 `52%` 脂肪（~833 kcal），高于仓库 `m6-standard-meal-75g.json`（500 kcal、75 g 碳水），二者碳水量相近但总热量与脂肪占比不同，不可直接当同餐验证。

## 8. 原文定位

- 摘要：`PMID: 11502801`（*J Clin Endocrinol Metab* 2001;86(8):3717–3723, DOI `10.1210/jcem.86.8.7750`）Abstract。
- 全文图表：未逐表抽读。

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读项：`n = 54 T2D / 33 NGT / 15 IGT`、混合餐 10–15 min 进食、0–240 min GLP-1 AUC `3101 ± 198` vs `2482 ± 145 pmol/L·240 min`（`P = 0.024`）。
