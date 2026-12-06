# gasbjerg-2019 — 健康男性 75 g OGTT 下内源性 GIP 与 GLP-1 受体单独/联合拮抗试验

| 项 | 值 |
| --- | --- |
| source_id | `SRC-GASBJERG-2019` |
| PMID / DOI | `30626611` / `10.2337/db18-1123` |
| 原文链接 | https://pubmed.ncbi.nlm.nih.gov/30626611/ |
| 归属系统 | 糖代谢 / 肠-胰岛内分泌轴（M6 合并代理与不强行拆分 GIP/GLP-1 系数的依据） |
| 取数 / 核对 | PubMed 摘要与原文方法/结果检索核对 / 待全文逐表核对 |
| 获取状态 | 仅摘要与检索片段已核对（`abstract_read`） |
| 取数日期 | `2026-12-07` |
| 许可 | 仅记录笔记与出处，不复制原图或整表 |

## 1. 能回答的问题

在健康成人完成 4 小时 75 g 口服葡萄糖耐量试验（OGTT）期间，分别使用选择性 GIP 受体拮抗剂 `GIP(3-30)NH2`、GLP-1 受体拮抗剂 `exendin(9-39)NH2` 或二者联用阻断内源性信号时，餐后血糖漂移与 β 细胞胰岛素分泌（C-肽/葡萄糖比值）各下降多少？

## 2. 设计与受试者

- 设计：随机、双盲、安慰剂对照、四臂交叉临床试验（`NCT03133741`）。
- 人群与纳入条件：健康男性成人志愿者。
- 样本量与分组：`n = 18` 名健康男性完成全部四臂。
- 餐前状态：空腹基础态，于 `t = -20 min` 开始静脉输注拮抗剂或生理盐水，于 `t = 0–5 min` 口服负荷。

## 3. 刺激

- 餐/负荷：`75 g` 口服葡萄糖溶于 `300 mL` 水（含 `1.5 g` 对乙酰氨基酚用于胃排空测定），`t = 0–5 min` 饮下；观测 `0–240 min`（4 h），之后于 `t = 240–270 min` 接自由进食测试餐。
- 四臂拮抗干预：
  - A：联合阻断（`GIP(3-30)NH2` `800 pmol·kg⁻¹·min⁻¹` + `exendin(9-39)NH2`）
  - B：单独 GIP 阻断（`GIP(3-30)NH2`）
  - C：单独 GLP-1 阻断（`exendin(9-39)NH2`）
  - D：生理盐水安慰剂对照

## 4. 测量

- 测的量与单位：血浆葡萄糖、血清胰岛素、C-肽、胰高血糖素、对乙酰氨基酚（胃排空代理）；胰岛素分泌以 C-肽/葡萄糖比值相对安慰剂的降幅（`%`）评价。
- 时间原点与采样网格：`t = 0 min` 为口服 75 g 葡萄糖起点，从 `t = -20 min` 持续高频采血覆盖 `0–240 min` OGTT（精确采样分钟点表待全文核对）。
- 统计量与离散度：均值 `±` 离散度（按保守口径注明 `±` 类型待全文确认）。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| insulin secretion reduction (C-peptide/glucose ratio vs placebo) | combined GIP + GLP-1 blockade (A) | 75 g OGTT start (`t=0`) | `0–240 min` | `-37%` | mean | `± 16%` (`reported_unlabelled`) | 18 | PubMed Abstract (`PMID: 30626611`) |
| insulin secretion reduction (C-peptide/glucose ratio vs placebo) | GIP blockade alone (B) | 75 g OGTT start (`t=0`) | `0–240 min` | `-30%` | mean | `± 17%` (`reported_unlabelled`) | 18 | PubMed Abstract (`PMID: 30626611`) |
| insulin secretion reduction (C-peptide/glucose ratio vs placebo) | GLP-1 blockade alone (C) | 75 g OGTT start (`t=0`) | `0–240 min` | `-8.6%` | mean | `± 16%` (`reported_unlabelled`) | 18 | PubMed Abstract (`PMID: 30626611`) |
| postprandial glucose excursion | A vs B vs C vs D | 75 g OGTT start (`t=0`) | `0–240 min` | 联合阻断 > 单阻断 GIP > 单阻断 GLP-1 > 安慰剂 | 组间顺序与显著检验 | — | 18 | PubMed Abstract (`PMID: 30626611`) |
| glucagon & gastric emptying | GLP-1 blockade (A, C) | 75 g OGTT start (`t=0`) | `0–240 min` | 阻断 GLP-1 伴更高胰高血糖素与更快胃排空 | 定性/显著方向 | — | 18 | PubMed Abstract (`PMID: 30626611`) |

## 6. 可用于本项目

- 可支持：
  1. 在 `75 g` 口服葡萄糖下，内源性 GIP 与 GLP-1 以**相加方式**共同贡献约 `37 ± 16%` 的 C-肽/葡萄糖比值分泌响应，且阻断内源性肠促胰素信号会显著升高餐后血糖漂移（直接对应本项目开关开启 vs 关闭的对照方向）；
  2. **不强行拟合分开系数的科学依据：** 尽管 75 g 纯糖液下 GIP 单独降幅（`30 ± 17%`）大于 GLP-1（`8.6 ± 16%`），但个体离散度大（`±16–17%`）、且在混合餐下两者对血糖 AUC 的单独贡献近乎相当（见 `SRC-GASBJERG-2020`），加之 GLP-1 单独阻断混杂胃排空加速与胰高血糖素升高效应（本轮明确不改胃排空与胰高血糖素），因此在仅建模 β 细胞胰岛素分泌的第一轮中不应强行拟合两个独立增益系数。
- 不可用于：队列全为健康男性且刺激为 75 g 纯葡萄糖液，不能直接把 `-37%` 当混合餐外周胰岛素峰或女性/混合队列精确标定目标。

## 7. 不能推出 / 未报告

- 摘要未报告外周血浆胰岛素绝对峰值（`pmol/L`）与完整逐点葡萄糖曲线表。
- 拮抗剂阻断未必达到 100% 受体完全阻断（存在残余受体占用可能），且 GLP-1 阻断引起的胃排空变化会影响血糖曲线本身。

## 8. 原文定位

- 摘要：`PMID: 30626611`（*Diabetes* 2019;68(5):906–917, DOI `10.2337/db18-1123`）Abstract。
- 全文图表：未读取。

## 9. 复核记录

- 复核人 / 日期：本轮代理 / `2026-12-07`（`results_seen`）
- 抽读项：`n = 18` 健康男性、75 g OGTT 0–240 min、C-肽/葡萄糖比值降幅 `37±16%`（联合）/ `30±17%`（GIP）/ `8.6±16%`（GLP-1）。
