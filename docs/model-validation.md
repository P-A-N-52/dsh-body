# 离线参数拟合与独立验证框架

> 本文档说明 `dsh-body` 的离线轨迹比较、开发集参数拟合与独立验证门禁。所有章节均区分**当前实现**、**设计目标**与**尚未实现**。

## 1. 现状与边界（当前实现 vs 尚未实现）

- **当前实现：**
  - 基于真实 Gateway 60 秒清单回放（[`tools/model-validation/replay-manifest.mjs`](../tools/model-validation/replay-manifest.mjs)），支持以相同初始状态、动作、时间基准、manifest 与参数版本比较模型轨迹。
  - 严格 schema 校验（[`tools/model-validation/schema.mjs`](../tools/model-validation/schema.mjs)）：全层白名单键检查，拒绝 `dsh-ny2` 类静默丢键、缺失字段、重复时点、跨单位比较、无理由的 `null` 观测与未消费参数覆盖。
  - 参数与证据版本指纹（[`tools/model-validation/version.mjs`](../tools/model-validation/version.mjs)）：按规范化 JSON 计算参数文件集合、覆盖值、证据表与笔记、代码与 manifest、场景与数据集 SHA-256，以及回放控制键 `replayKey`。
  - 开发集确定性离散坐标搜索（[`tools/fit-development.mjs`](../tools/fit-development.mjs)）：仅允许消费 `split: "development"` 数据集，产出 `candidateStatus: "fitted_dev"` 候选报告，绝不自动写回 `*.parameters.json`。
  - 独立验证资格审计与预指定计划门禁（[`tools/validate-independent.mjs`](../tools/validate-independent.mjs)）：强制隔离 `development` 与 `independent_validation`，无条件拦截 `blinding: "results_seen"` 或 `use_status !== "independent"` 来源，校验计划固定摘要与数据集/来源/队列零重叠。
  - 运行时参数加载加固（[`lib/parameters.js`](../lib/parameters.js)）：`loadParameters()` 运行时拒绝未知 `status`，并拒绝无非空 `source` 的 `prior` / `fitted_dev` / `validated` 参数。
- **当前证据统计（2026-12-20 仓库实测）：**
  - [`source-index.csv`](../organs/human-organs/references/source-index.csv) 共 267 行（`registered` 157、`candidate` 106、`excluded` 4），其中 `use_status=independent` 为 **0**，`blinding=results_seen` 为 **267**（100%）。
  - 参数状态统计（独立验证门禁输出，排除外挂 NSFW DLC 符号链接）共 763 项：`design` 649、`policy` 33、`prior` 20、`fitted_dev` 1、`validated` **0**、`unset` 60（旧审计 420 项参数中独立验证为 0 是早期历史统计）。M100 按 M99 调研口径（卵巢原有 7 项 + 新增 18 项 = 25 项）实际计算：`menstrual-cycle.parameters.json` 确为 25 项（3 `prior` + 21 `design` + 1 `unset`），全库统计由 745 项增至 763 项（`design` 632→649、`unset` 59→60，与新增 17 项 `design` / 1 项 `unset` 自洽）。
  - 因此当前仓库运行独立验证门禁会如实返回 `gateStatus: "blocked"`（`NO_ELIGIBLE_INDEPENDENT_DATASETS`），不伪造任何独立验证成功报告。
- **尚未实现：**
  - 尚未纳入真正未读结果（`blinding: "unopened"` 或 `"methods_seen"`）且与现有开发集队列不重叠的外部人体研究独立验证数据集。
  - 不提供自动参数晋升、连续梯度优化、贝叶斯后验估计或个体预测区间生成。

## 2. 与 `dsh-0c1`（论文核验与档案）的分工

| 职责域 | 负责内容 | 对应文件 |
| --- | --- | --- |
| 论文核验与档案（`dsh-0c1`） | 论文原文/PDF 获取、正文数字核对、元数据与撤稿检查、归档账簿 | `organs/human-organs/references/fulltext-verification.csv`、`papers/`、`tools/validate-source-index.mjs` |
| 模型验证框架（本文） | 固定场景/数据集对齐、参数与证据版本指纹、开发轨迹比较、开发拟合与独立验证门禁 | `benchmarks/**`、`tools/model-validation/**`、`tools/{validate-benchmark,compare-trajectory,fit-development,validate-independent}.mjs` |

本框架只消费已登记的 `source-index.csv` 与证据笔记元数据，不重复开展 PDF 归档或论文正文核验。

## 3. 参数状态边界与不确定性声明

[`lib/parameters.js`](../lib/parameters.js) 运行时强制参数 `status` 仅允许以下六档：

| 状态 | 含义 | 必须有 `source` | 允许离线开发拟合 | 约束与误用红线 |
| --- | --- | :---: | :---: | --- |
| `design` | 工程假设或建模选择，无直接人体估计证据 | 否（常为 `null`） | 是（仅产出 `fitted_dev` 候选） | 不能称为拟合值、人体测量或已验证。 |
| `policy` | 产品或行为策略（如通知阈值、退避间隔、渴望触发） | 否 | **否** | 不是人体生理参数，不得通过生理曲线拟合提升或冒充人体测量。 |
| `prior` | 从外部人体文献采纳的先验锚点或中位/均值参数 | **是** | 是（仅产出 `fitted_dev` 候选） | 仅表示外部先验来源，未在本模型闭环上完成拟合或独立验证。 |
| `fitted_dev` | 在明确登记的 `development` 数据集上估计或选取 | **是** | 是 | 仅代表样本内拟合结果（存在乐观偏差与未建模边界），绝不能称为已验证或盲测。 |
| `validated` | 固定参数版本在未参与开发/拟合的合格独立数据（`use_status=independent` 且 `blinding ∈ {methods_seen, unopened}`）上按预先固定计划通过门禁 | **是** | **否** | 只在对应来源、人群、条件、信号与版本范围内成立；必须由独立人工审阅晋升并附报告与版本摘要。当前仓为 **0**。 |
| `unset` | 未知参数，值必须为 `null` | 否 | **否** | 严禁用 `0` 冒充未知；消费该参数的脚本在未显式配置前必须拒绝运行。 |

### 不确定性与方法学限制

1. **缺失值处理：** 数据集中缺失观测必须写成 `value: null`、`n: null`、`statistic: null`、`uncertainty: { "type": "unknown" }` 并附 `missingReason`。框架统计缺失数并排除配对，绝不补零或插值；真实观测为 `0` 时按数值 `0` 正常计入。
2. **不跨单位汇总：** 序列声明的 `unit` 必须与模型 `fields[field].unit` 逐字一致，不做无方法学依据的量纲换算，也不对不同单位的序列做合并 RMSE。
3. **离散度与置信区间边界：** 观测中的 `sem` / `sd` / `iqr` 是原研究人群的样本离散度，不是模型误差分布或置信区间；离散坐标搜索不产出参数置信区间，也不做样本内乐观偏差修正；单一组均值曲线不提供个体预测保证。
4. **残差定义：** 逐点残差固定为 `model - observed`；无有效配对时 `mae` / `rmse` / `bias` 全部返回 `null` 并标注 `reason: "no_valid_pairs"`，不返回 `0`。
5. **时间对齐边界：** case 通过显式 `timeMap: [{ dataTimeMin, simMin }]` 声明数据时点到整数仿真分钟的映射，禁止隐式把 `postMealMin` 当成绝对 `simMin` 或做时间插值；用于初始化 `baseline` 的餐前值不计入评价点。
6. **门禁诚实边界：** 独立验证门禁可证明“计划固定之后未修改数据集、case、manifest、参数集、覆盖值与判定规则”，但无法在技术上证明分析者从未在外部提前看过论文结果；`blinding` 与计划预指定先后依赖诚实的来源登记。

## 4. 目录结构与命令用法

- 注册表与固定开发基准：
  - [`benchmarks/index.json`](../benchmarks/index.json)
  - [`benchmarks/datasets/development/levine-2015-placebo-fullness.json`](../benchmarks/datasets/development/levine-2015-placebo-fullness.json)
  - [`benchmarks/cases/levine-2015-placebo-fullness.json`](../benchmarks/cases/levine-2015-placebo-fullness.json)
  - [`benchmarks/fits/levine-2015-fullness-grid.json`](../benchmarks/fits/levine-2015-fullness-grid.json)
- 可重跑示例输出（均由当前 HEAD 直接生成）：
  - 开发拟合示例（`fitted_dev` / `inSample: true`）：[`docs/examples/model-validation/development-fit.example.json`](./examples/model-validation/development-fit.example.json)
  - 开发轨迹 A/B 比较示例：[`docs/examples/model-validation/development-comparison.example.json`](./examples/model-validation/development-comparison.example.json)
  - 当前仓库独立验证门禁审计示例（`gateStatus: "blocked"`）：[`docs/examples/model-validation/independent-validation-gate.example.json`](./examples/model-validation/independent-validation-gate.example.json)

### 常用命令

```sh
# 1. 校验注册表、数据集、case、拟合规格与计划的严格 schema 及来源一致性
node tools/validate-benchmark.mjs

# 2. 在 development 数据集上运行确定性离散坐标搜索（只产出候选报告，不改参数 JSON）
node tools/fit-development.mjs \
  --fit levine-2015-fullness-grid \
  --out /tmp/dsh-body/fit-report.json

# 3. 以相同初始状态、动作、时间基准比较基线与候选参数轨迹
node tools/compare-trajectory.mjs \
  --case levine-2015-placebo-fullness \
  --fit-report /tmp/dsh-body/fit-report.json

# 4. 审计当前仓库独立验证资格（或传入 --plan <planId> 运行预先固定的独立验证计划）
node tools/validate-independent.mjs
```
