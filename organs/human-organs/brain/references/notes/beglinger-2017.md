# beglinger-2017 — 和肽素（copeptin，精氨酸加压素 C 末端片段）的昼夜节律

| 项 | 值 |
| --- | --- |
| source_id | `SRC-BEGLINGER-2017` |
| PMID / DOI | `28656120` / `10.1155/2017/4737082` |
| 原文链接 | <https://pmc.ncbi.nlm.nih.gov/articles/PMC5471567/> |
| 归属系统 | 神经（AVP 分泌的 copeptin 替代指标） |
| 取数 / 核对 | M66 worker 核对全文 / PMC5471567 全文 |
| 获取状态 | 免费全文（J Biomark 2017；Hindawi 开放获取） |
| 取数日期 | `2026-12-10` |
| 许可 | 只登记全文明确写出的事实与链接；不复制原图或整表 |

## 1. 能回答的问题

标准化条件下健康人 copeptin（AVP 的稳定替代标志物）是否有 24 h 昼夜节律？峰/谷相位与振幅多少？个体间一致性如何？

## 2. 设计与受试者

- 设计：前瞻性观察研究；24 h 内每 30 min 采血一次（48 点）。
- 人群：健康志愿者 19 人（女 10、男 9）；18–53 岁，平均 25.8 岁；体重 70.7 ± 2.2 kg、BMI 22.7 ± 0.1 kg/m²（mean ± SEM）；4 名女性服避孕药；不吸烟。
- 样本量与分组：19 人全员同一方案；事后按基线 copeptin 是否 ≥ 中位数 4.8 pmol/L 分为亚群 A（高）/B（低）。
- 餐前状态：隔夜空腹至少 8 h 后到院；试验前 3 天不过量运动、饮水 ≤2000 mL/天并记录饮水日记。
- 随机、盲法：不适用（观察性）。

## 3. 刺激

- 标准化医院饮食（早、中、晚餐）；允许饮水 1800 mL/天，单次 ≤2 dL、每小时 ≤3 dL；必要时生理盐水冲管 ≤240 mL/24 h。
- 24 h 内不得走动或剧烈活动；允许如厕与进餐时坐起；白天自然光、夜间遮光变暗，作息接近日常。
- 同时测皮质醇作为昼夜节律方案有效性的阳性对照：08:00 为 415.8 ± 62.3 nmol/L vs 夜间 78.9 ± 3.3 nmol/L（mean ± SEM，p < 0.001，paired t-test）。注意：原文 §3.2 把夜间时点写作 "12 pm"，与皮质醇下午高夜间低的常识标记相反，按上下文（夜间谷值）解读为午夜 00:00；此为原文记法瑕疵，不做更精确断言。

## 4. 测量

- copeptin：Kryptor Compact Plus（B.R.A.H.M.S）自动免疫荧光法，检出限 0.69 pmol/L。
- 每 3 h 测血钠与血浆渗透压（ISE）。
- 统计：Cmax/Cmin 及对应时刻 Tmax/Tmin 由数据检视确定；AUC(0–24) 梯形法；Caverage = AUC/时长；波动指数 FI = (Cmax − Cmin)/Caverage × 100%。

## 5. 报告的结果

| quantity | arm | time_origin | time | value | statistic | uncertainty | n | locator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| copeptin Cmax | `all-19` | `07:30 start` | Tmax 均值 04:42 ± 0.6 h | 5.9 pmol/L | mean | SEM 1.0 | 19 | Table 1 |
| copeptin Cmin | `all-19` | `07:30 start` | Tmin 均值 17:18 ± 1.1 h（原文 5.18 pm） | 2.3 pmol/L | mean | SEM 0.2 | 19 | Table 1 |
| copeptin Caverage | `all-19` | `na` | 24 h | 3.7 pmol/L | mean | SEM 0.3 | 19 | Table 1 |
| copeptin FI | `all-19` | `na` | 24 h | 120.5% | mean | SEM 13.6 | 19 | Table 1 |
| copeptin Cmax | `subpop-A-high-baseline` | `07:30 start` | Tmax 均值 05:54 ± 0.9 | 8.7 pmol/L | mean | SEM 1.7 | NA（亚群例数未单列） | Table 1 |
| copeptin Cmin | `subpop-A-high-baseline` | `07:30 start` | Tmin 均值 19:00 ± 0.7 | 2.8 pmol/L | mean | SEM 0.4 | NA | Table 1 |
| copeptin FI | `subpop-A-high-baseline` | `na` | 24 h | 163.4% | mean | SEM 33.4 | NA | Table 1 |
| copeptin Cmax | `subpop-B-low-baseline` | `07:30 start` | Tmax 均值 03:30 ± 0.9 | 3.7 pmol/L | mean | SEM 0.4 | NA | Table 1 |
| copeptin FI | `subpop-B-low-baseline` | `na` | 24 h | 92.9% | mean | SEM 6.1 | NA | Table 1 |
| 皮质醇 08:00 vs 午夜 | `all-19` | `na` | 08:00 / 24:00 | 415.8 / 78.9 nmol/L | mean | SEM 62.3 / 3.3；p<0.001 | 19 | §3.2 |

## 6. 可用于本项目

- 可支持：标准化条件下 copeptin 峰相位在凌晨 04:00–06:00（均值 Tmax 04:42，高基线亚群 05:54），谷相位在傍晚 17:00–19:00——与 George 1975 / Forsling 1998 的 AVP 夜间峰、下午谷方向一致，且相位略滞后，作者归因于 copeptin 半衰期（约 86 min）长于 AVP（44 min 或更短）。
- 可支持：振幅量级——全体均值峰/谷约 5.9/2.3 pmol/L（比值 ~2.6），但作者强调节律"幅度有限"（of minor extent），且仅高基线亚群（≥ 中位 4.8 pmol/L）显示明显节律，低基线亚群无明显节律：个体差异边界（核心问题 4）。
- 可支持：copeptin 与同日血钠、渗透压、BMI、年龄无显著相关（R = 0.04/−0.05/0.23/−0.29）。
- 不可用于：AVP 本身的浓度（本研究未测 AVP）；睡眠依赖性分辨（受试者夜间自然睡眠，非恒定常规）；男女差异（作者报告无统计学差异但 n 小）。

## 7. 不能推出 / 未报告

- 未同步测 AVP， copeptin→AVP 的换算关系本研究内不存在（仅文献依据的化学计量共释放）。
- 亚群 A/B 的各自例数未在 Table 1 单列（仅全体 19 人）。
- Tmax/Tmin 为个体检视值再平均，表注明示对无节律者近乎随机、易受离群值偏倚；不能把 04:42 当精确群体相位。
- copeptin 半衰期 86 min 与 AVP 44 min 的引用不在本文实验内（引文 13 为作者另文数据）。
- 院内人工环境、卧床限制活动，不完全等同日常自由生活。

## 8. 原文定位

- Abstract、§2 Methods、§3.2–3.3 Results、Table 1（kinetic parameters）、Figure 1–3、§4 Discussion。
- 皮质醇验证数据在 §3.2。

## 9. 复核记录

- 复核人 / 日期：M66 worker / `2026-12-10`
- 抽读的图与点：Table 1 全部数值；Figure 1/2 为逐时浓度曲线（图像未提取逐点数值）。
- 与取数行的差异：`Tmin` 原文写作 "5.18 pm ± 1.1"，按上下文为下午 5–7 点间的平均时刻（17:18），不做更精确解读。
- 注意：摘要写"higher levels 4 am–6 am"与 Table 1 的 Tmax 04:42/05:54 一致；摘要与正文峰相位表述以 Table 1 为准。
