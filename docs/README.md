# `docs/` 文档与开发资料索引

> **事实判断顺序（见 [`AGENTS.md`](../AGENTS.md)）**：**当前 HEAD 代码与测试 > [`gateway-and-scripts.md`](./gateway-and-scripts.md) > 已批准规格（[`superpowers/specs/`](./superpowers/specs/)） > 设计草案与实施计划**。
>
> 为避免破坏历史提交、Beads 任务与跨文档引用，本目录中的历史审计、设计规格与实施计划均保留原路径与核心设计思路/契约，不作物理迁移或删改。

## 1. 面向使用者与 AI 的日常指南

| 文档 | 用途 |
| --- | --- |
| [`usage/human-guide.md`](./usage/human-guide.md) | 面向使用者的日常上手、绑定、排队与生效语义、常见报错排查。 |
| [`usage/ai/README.md`](./usage/ai/README.md) | 面向 AI 的分层工具与动作类别入口（下分 5 份子参考）。 |

## 2. 权威开发参考与现行契约

| 文档 | 用途 |
| --- | --- |
| [`gateway-and-scripts.md`](./gateway-and-scripts.md) | **主开发指南**：架构职责、JSON 分工、HTTP/Runtime 接口、存档 v3、气候衣层、天气同步、多身体、受控重载、前端观测与器官脚本教程。 |
| [`gateway-operations.md`](./gateway-operations.md) | 跨器官操作层（`write` / `add` / `transfer`）与 `reads` 契约、图依赖与校验边界。 |
| [`performance-guidelines.md`](./performance-guidelines.md) | 心跳热路径与 V8 性能优化红线、基线复现与验收规范。 |
| [`model-validation.md`](./model-validation.md) | 参数六档证据状态边界、离线轨迹比较、开发拟合与独立验证门禁。 |
| [`organ-hormone-signal-matrix.md`](./organ-hormone-signal-matrix.md) | 器官—激素—信号矩阵与人体数据缺口登记。 |
| [`demand-decisions.md`](./demand-decisions.md) | 身体需求决策（demand decisions）状态与契约说明。 |
| [`wardrobe-thermal-acceptance.md`](./wardrobe-thermal-acceptance.md) | 衣柜与热平衡验收口径。 |

## 3. 核心设计思路、规格与路线图（设计目标 ≠ 自动等于已交付）

| 路径 | 定位与边界 |
| --- | --- |
| [`virtual-body.md`](./virtual-body.md) | 远期虚拟身体设计草案与行为契约（记录早期核心设计思想与里程碑演进；当前清单规模与实现以 `gateway-and-scripts.md` 和代码为准）。 |
| [`responsibility-plan.md`](./responsibility-plan.md) | 身体插件职责边界、v3 建档/恢复设计与“做 / 暂缓 / 不做”取舍表。 |
| [`superpowers/specs/`](./superpowers/specs/) | 各模块设计规格与验收边界（41 份，含 2 份 `2026-12-21-*-audit.md` 代码专项审计）。保留原路径与原契约；落地与否以代码核实。 |
| [`models/`](./models/) | 早期生理数学模型工作稿（4 份 `2026-11-28-*`）。 |
| [`../systems/`](../systems/) | 早期按 7 个生理系统记录的证据收集原则与设计问题（`legacy evidence only, not simulation`；现行运行单元一律在 `organs/`）。 |

## 4. 阶段审计、调研记录与历史计划档案

| 路径 | 定位与边界 |
| --- | --- |
| `docs/2026-*.md`（24 份） | 2026-11 至 2026-12 的只读审计、生理/前端调研、批次功能说明与开放问题讨论（如 [`2026-11-27-session-isolation-open-questions.md`](./2026-11-27-session-isolation-open-questions.md)、[`2026-12-06-m6-comparison-and-incretin-scope.md`](./2026-12-06-m6-comparison-and-incretin-scope.md)）。均为历史时间点快照，调研不等于批准实现。 |
| [`superpowers/plans/`](./superpowers/plans/) | 实施计划与历史进度档案（41 份，其中 3 份 `2026-11-20-*` 已标“已废弃”）。勾选只反映历史记录，不作为当前交付证明。 |

## 5. 示例、证据库与仓内其他资料入口

- **配置与验证示例**：[`examples/`](./examples/)（`body-create*.example.json` 与 `model-validation/*.example.json`）。
- **外部引擎参考**：[`reference/pulse-engine.md`](./reference/pulse-engine.md)（本地浅克隆 `docs/reference/pulse-engine/` 已 `.gitignore`）。
- **器官契约与共享证据库**：[`../organs/human-organs/references/source-index.csv`](../organs/human-organs/references/source-index.csv)、[`fulltext-verification.csv`](../organs/human-organs/references/fulltext-verification.csv)、[`m1-data-dictionary.md`](../organs/human-organs/references/m1-data-dictionary.md)，以及各部位目录的 `README.md` 与 `references/notes/`。
- **离线验证与回放样本**：[`../benchmarks/`](../benchmarks/)（固定开发集与拟合规格）、[`../scenarios/`](../scenarios/)（48 份离线场景输入 + 2 份 `m6-*.result.json` 回归对照快照）。
- **独立宿主适配器（不随根 npm 包发布）**：[`../adapters/body-console/README.md`](../adapters/body-console/README.md)、[`../adapters/dsh-cli/README.md`](../adapters/dsh-cli/README.md)、[`../adapters/dsh-updater/README.md`](../adapters/dsh-updater/README.md)。
- **独立实验原型**：[`../experiments/nonhuman-traits/README.md`](../experiments/nonhuman-traits/README.md)。
