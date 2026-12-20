# adams-1994 — 正常女性排卵中期 LH 峰时 GnRH 脉冲频率未改变

| 项 | 值 |
| --- | --- |
| source_id / citekey | `SRC-ADAMS-1994` / `adams-1994` |
| 标题 | The midcycle gonadotropin surge in normal women occurs in the face of an unchanging gonadotropin-releasing hormone pulse frequency |
| 作者 | Judith M. Adams, Ann E. Taylor, David A. Schoenfeld, William F. Crowley Jr., Janet E. Hall |
| 期刊 | J Clin Endocrinol Metab, 1994 Sep;79(3):858–864 |
| PMID / DOI | `7521353` / `10.1210/jcem.79.3.7521353` |
| 原文链接 | <https://pubmed.ncbi.nlm.nih.gov/7521353/> |
| 归属系统 | 生殖（卵巢周期 / 排卵前 E2 正反馈与垂体敏感性） |
| 获取状态 | PubMed 摘要（NCBI E-utilities efetch，2026-12-20）；全文未读，摘要级事实待全文核对 |
| 登记状态 | `candidate` / `abstract_read` / `exploratory` / `results_seen`（`source-index.csv`） |

## 1. 能回答的问题

正常女性排卵中期促性腺激素峰（LH 峰）出现时，GnRH 脉冲频率是否改变；LH 振幅与频率如何变化？

## 2. 设计与受试者

- 设计：20 次高频采样研究，每 5 min 采血，持续至多 36 h。
- 对象：正常规律周期女性；研究时点由系列超声与既往周期史前瞻确定，再用每日血样 LH/FSH/雌二醇/孕酮回顾定位到个体排卵日附近。高频采样分为卵泡晚期（LFP，约 day −4 至 −2）与排卵中期峰早/中/晚段（约 day −1 至 1）；LH 峰 95% 置信限来自 69 名正常排卵女性的每日样本。
- GnRH 脉冲频率：摘要说明以两种替代标志物 LH 与游离 α 亚基（FAS）评估，**未直接测量 GnRH**。
- 获取边界：以上均来自 PubMed 摘要，未读原文表格、图或个体数据。

## 3. 报告的结果（摘要级）

| quantity | 阶段 | value | statistic | 摘要定位 |
| --- | --- | --- | --- | --- |
| LH interpulse interval | LFP / 峰早期 / 峰中期 | `70.0 ± 8` / `67.5 ± 7` / `65 ± 5` min（无显著变化） | mean ± 摘要未标 | Abstract |
| LH interpulse interval | 峰晚期 | `87.0 ± 6` min（较峰早/中期增加，`P < 0.02` / `P < 0.0005`） | mean ± 摘要未标 | Abstract |
| FAS interpulse interval | LFP / 峰早期 / 峰中期 | `55.1 ± 7` / `54.6 ± 6` / `60.0 ± 4` min（无显著变化） | mean ± 摘要未标 | Abstract |
| LH/FAS 脉冲幅度 | LFP/峰早 → 峰中 → 峰晚 | 摘要报告峰中显著升高、峰晚显著回落（原文数值排版存在疑点，见 §5） | 摘要报告 | Abstract |

- 摘要结论要点：LH 与 FAS 分泌在整个排卵中期峰期间均保持脉冲性；从 LFP 到峰早、峰中期未见脉冲频率（以间期表示）改变；峰晚期 LH 间期延长（频率降低）。LH 与 FAS 脉冲一致性良好，但检出 FAS 脉冲显著多于 LH。

## 4. 可用于本项目

- 仅支撑方向：排卵前 LH 峰主要由 E2 对垂体反应性的正反馈放大（脉冲幅度上升）驱动，而 GnRH 脉冲频率代理在峰早期/中期未加快；可用于 `ovaries` 可选 HPG 闭环 ODE 把正反馈放在垂体敏感性状态 `pituitarySensitivityRelative`（对应参数 `hpgE2PositiveThresholdPmolL`、`hpgE2PositiveReferencePmolL`、`hpgE2SensitivityGain`、`hpgSurgeSensitivityThreshold` 均为 `design` 工程占位）。
- 不支撑任何定量实现常数：摘要没有 E2 浓度与垂体敏感性的剂量—反应关系、没有阈值或增益、没有亚日时间常数，也没有直接 GnRH 脉冲测量；不能将摘要间期或幅度数值直接换算为模型参数或标 `validated`。
- 不支撑 GnRH 神经元/kisspeptin 机制、FSH 峰独立机制、局部卵巢旁分泌或 LH 清除/半时建模。

## 5. 不能推出与待核边界

- 摘要中的 LH/FAS 幅度数值排版异常（如 `5.9 +/- 6`，原文如此），且未给出 ± 类型；在原文全文核对前不引用这些数值作任何定量锚点。
- 摘要未给出受试者人数、纳入排除标准、替代标志物假设细节；全文待核对。
- `source-index.csv` 既有 `screening_note` 提到“GnRH 拮抗剂/脉冲频率分析”，摘要本身未描述 GnRH 拮抗剂干预；本笔记只按 PubMed 摘要登记，不据此扩展药物或干预建模。
- 登记保留 `use_status = exploratory`、`blinding = results_seen`，不是 `validated` 或独立验证来源。
