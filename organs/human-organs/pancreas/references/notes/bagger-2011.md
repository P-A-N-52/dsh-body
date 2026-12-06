# bagger-2011 — 健康人与 2 型糖尿病患者 25/75/125 g 递增葡萄糖负荷的肠促胰素效应与 GLP-1/GIP 调节

| 项 | 值 |
| --- | --- |
| source_id | `SRC-BAGGER-2011` |
| PMID / DOI | `21252240` / `10.1210/jc.2010-2435` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/21252240/ |
| 归属系统 | 糖代谢 / 肠-胰岛内分泌轴（M6 餐后肠促胰素反馈核心依据） |
| 取数 / 核对 | PubMed 摘要与试验设计核对 / 待全文逐表核对 |
| 获取状态 | 仅摘要与检索记录已核对（`abstract_read`） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处，不复制原图或整表 |

## 1. 能回答的问题

在 4 小时（`0–240 min`）内口服 `25 g`、`75 g`、`125 g` 三档葡萄糖并分别配对等血糖静脉葡萄糖输注（IIGI）时，健康成人与 2 型糖尿病成人的肠促胰素效应（%）如何随负荷上调，以及血浆 GLP-1/GIP（`pmol/L`）随负荷如何变化？

## 2. 设计与受试者

- 设计：6 试验日随机交叉（三剂量 4 h OGTT + 三次配对等血糖静脉葡萄糖输注 IIGI；注册号 `NCT00529048`）加健康 vs T2D 两组平行比较。
- 人群与纳入条件：成人 2 型糖尿病患者与年龄/性别/BMI 匹配的健康成人对照。
- 样本量与分组：总计 `16` 人（健康对照 `n = 8`，2 型糖尿病 `n = 8`）。
- 餐前状态：空腹基础采血后于 `t = 0 min` 给予负荷。

## 3. 刺激

- 口服臂：三日分别口服 `25 g`、`75 g`、`125 g` 葡萄糖（OGTT），观测 `0–240 min`（4 h）。
- 静脉对照臂：三日分别行配对等血糖静脉葡萄糖输注（IIGI），精确匹配对应剂量口服日血糖轨迹。

## 4. 测量

- 测的量与单位：血浆葡萄糖（`mmol/L`）、血清胰岛素（`pmol/L`）、C-肽（`pmol/L`）、胰高血糖素（`pmol/L`）、总/活性 GLP-1（`pmol/L`）、GIP（`pmol/L`）；肠促胰素效应（`%`）。
- 时间原点与采样网格：`t = 0 min` 为负荷起点，连续高频采血覆盖 `0–240 min`（4 h；精确分钟点表待全文核对）。
- 统计量与离散度：摘要报告 `mean ± SEM` 或 `reported_unlabelled`（按保守口径注明 `±` 类型待全文确认）。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| incretin effect | healthy control, 25 g OGTT vs IIGI | load start (`t=0`) | `0–240 min` | `36%` | mean | `± 5%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 21252240`) |
| incretin effect | healthy control, 75 g OGTT vs IIGI | load start (`t=0`) | `0–240 min` | `53%` | mean | `± 6%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 21252240`) |
| incretin effect | healthy control, 125 g OGTT vs IIGI | load start (`t=0`) | `0–240 min` | `65%` | mean | `± 6%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 21252240`) |
| incretin effect | T2D, 25 g OGTT vs IIGI | load start (`t=0`) | `0–240 min` | `0%` | mean | `± 7%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 21252240`) |
| incretin effect | T2D, 75 g OGTT vs IIGI | load start (`t=0`) | `0–240 min` | `11%` | mean | `± 9%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 21252240`) |
| incretin effect | T2D, 125 g OGTT vs IIGI | load start (`t=0`) | `0–240 min` | `36%` | mean | `± 5%` (`reported_unlabelled`) | 8 | PubMed Abstract (`PMID: 21252240`) |

## 6. 可用于本项目

- 可支持：
  1. 肠道碳水吸收速率驱动饱和型肠促胰素信号的结构方向——口服糖负荷从 `25 g -> 75 g -> 125 g` 递增时，健康人肠促胰素效应单调上升（`36% -> 53% -> 65%`）并趋向饱和（与 Michaelis-Menten 饱和曲线方向一致，防止药理级失控）；
  2. `75 g` 负荷下健康成人肠促胰素效应约 `53 ± 6%`（对应同等血糖下口服胰岛素反应约为静脉的 `~2.1×` 以上）的量级约束；
  3. 保持 `pancreasEndocrine.insulin.incretinGain` 为可配置/可关闭参数，便于未来对照“低肠促胰素响应（T2D 方向）”与“关闭开关（纯 IV/无肠促胰素）”基线。
- 只可用于探索：对比模型中 75 g 口服与 75 g 混合餐在开关开启/关闭下的胰岛素增幅量级。
- 不可用于：本试验为纯葡萄糖液 OGTT，未单独阻断 GLP-1 或 GIP 受体，不能单独拟合 GLP-1 与 GIP 两个分开系数；所有模型参数仍标 `design`，不可称 `validated`。

## 7. 不能推出 / 未报告

- 摘要未逐点列出 `0–240 min` 各采样时刻的 GLP-1 与 GIP `pmol/L` 数值表（原论文主要以曲线图呈现），因此不强行把无量纲 `incretinRelative` 换算为 `pmol/L`。
- T2D 组肠促胰素效应显著减低尽管其 GLP-1/GIP 浓度与健康组相近，说明主要差异在 β 细胞对肠促胰素的敏感性而非仅仅肠分泌量，这支持将增益开关放在 `pancreasEndocrine`（消费端）。

## 8. 原文定位

- 摘要：`PMID: 21252240`（*J Clin Endocrinol Metab* 2011;96(3):737–745, DOI `10.1210/jc.2010-2435`）Abstract。
- 全文图表：未读取。

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读项：`n = 8 + 8`、25/75/125 g 4 h OGTT vs IIGI、健康 `36±5 / 53±6 / 65±6%`、T2D `0±7 / 11±9 / 36±5%`。
