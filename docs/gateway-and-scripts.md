# 身体 Gateway 开发指南：文件、时钟和第一个 TS 脚本

**接一个新部位，只需写一个 TS 模块，再把路径加进脚本清单；不用造一份新的身体 JSON。** Gateway 管时钟、动作队列和存档，脚本只回答一个问题：给定轮初状态和这一轮的动作，我的部位在轮末是什么状态？本文说的是当前实现；器官层设计与 P0/P1 清单见[虚拟身体设计草案](./virtual-body.md)和[器官级身体模型设计](./superpowers/specs/2026-11-20-organ-model-design.md)，M3 水链见[水链设计](./superpowers/specs/2026-11-22-water-balance-design.md)。

> **文档定位**：本文是面向开发者与维护者的实现参考。如果你只是日常使用虚拟身体，请先读[面向人的使用说明](./usage/human-guide.md)；面向 AI 的按需分层使用说明请从[AI 使用入口](./usage/ai/README.md)进入。

## 1. Gateway 做什么，一轮怎么走？

以“喝了 200 mL 水”为例。调用方把动作交给 Gateway，而不是直接把存档里的数值加 200。中间分三步：

1. **启动时决定跑什么。** DSH 加载插件后，Gateway 从 v3 存档解析器官挂载与参数。旧流程读取外部清单和旧存档。`active` 在启动时采样。启用时，它加载清单里的模块，检查 `id`，登记各模块接受的动作类型，首先对存档中未结算动作做启动对账（`reconcile`：失去有效处理者的动作——含已卸载 NSFW 包但仅余 `physicalActivity` 声明的 `sex`——标 `failed` / `no-handler`，所属类别开关已关闭的受门控动作标 `failed` / `nsfwSexual-disabled` 或 `nsfwLactation-disabled`，同步从 `pendingActionIds` 与未提交 `activeBatch.actionIds` 中剔除，仅保留对应 `activeBatch` 批次外壳以继续结算同批存活的动作并推进该轮时钟；`active: false` 暂停态不执行对账、保持存档冻结直至重新启用），再恢复状态。若以 `requireBinding: true` 启动（DSH 插件默认开启）且存档无 `boundSessionId`，身体进入 `dormant` 休眠状态（跳过 `catchUp`、不调度心跳，动作返回 `409`，直到通过 `body_bind` 或 `POST /bind` 绑定会话后重锚 `wallTimeMs` 启动，且不补算休眠时间）。已绑定启用时，普通停机按 `catchUpMinutes` 限额补算，超出限额的旧轮次直接跳过；补算在启动时一次性拨出预算并预置墙钟，失败的检查点保留预置墙钟和剩余档位（`recovery`），只有成功提交的恢复轮消耗预算，在线重试与重启沿存档续跑、不重发预算，更晚重启只把恢复截止墙钟延展到本次启动；最后一档恢复轮提交时按截止跳过其前的离线整轮（保留不足一轮的余量，以真实墙钟为上限），截止后的真实在线时间照常按在线轮推进，恢复结束后首个在线轮恢复正常通知；每当跳过旧墙钟整轮或从暂停/休眠重锚墙钟时，未锁定的待执行动作与排期上界 `lastEffectiveAt` 会按跳过轮数同步向前重映射（保留 `originalEffectiveAt` 供审计），已锁定的在途批次保持原样重试；没有遗留在途批次时，按清单顺序运行启动脚本。暂停（`active: false`）最高优先级：不加载生理脚本、不调度心跳、拒绝绑定激活，但本机查询仍可用。**启动补算在首次提交之前是纯内存重放**：不逐轮落盘、不逐轮发布 `settled`，崩溃只损失未提交的补算部分，重启后从头重算；已提交的进度、剩余预算（`recovery`）和动作回执才是重启的依据。历史通知保持抑制：补算轮不产生新通知，也不补发旧通知。整轮原子语义不因补算改变（任一模块失败则状态与通知一起作废），端口冲突等监听失败发生在首次提交之前，`ready` 拒绝、存档保持启动前原样，同样不提交。
2. **收到动作时先排队。** 调用方 `POST /actions`，给出唯一 `id`、`type` 和业务参数，例如 `volumeMl: 200`。Gateway 依次检查 `active`、`requireBinding` 休眠状态、`nsfw` 门控（按类别：`nsfwSexual: false` 时类别 `nsfwSexual` 下的动作（内置为 `sex` / `orgasm`）、`nsfwLactation: false` 时类别 `nsfwLactation` 下的动作（内置为 `express_milk` / `breastfeed`）返回 `403`；未配置时回退旧版 `nsfw` 开关。受门控动作集合来自已装载模块的 `nsfwActionCategories` 元数据聚合加内置基线，见第 3 节）以及是否有模块声明该动作，然后返回 `202 queued` 和预定生效的仿真时刻 `effectiveAt`。这表示“记下来了”，**不是“已经喝了”**。只要这条动作记录仍在，同一 `id`、同一载荷重试会优先走幂等命中（先于可用性与类别门控检查），返回 `200` 和**当前**回执（可能已经是 `applied`，或重启对账取消后的 `failed` 附 `failedReason`），不会再排一次；同 `id` 不同载荷仍返回 `409`。
3. **到点才结算。** 默认每 60 个现实秒推进 60 个仿真秒。Gateway 锁定本轮动作，由常驻 BodyWorker 依次给各模块注入**同一份轮初快照**。全部成功才提交部位新值、动作状态和通知。模块报错或超时会丢弃本轮暂存结果，下次用保留的批次重试。动作取在途轮次目标与墙钟对应仿真时刻中较晚的一项，在其后一轮或更晚生效，并保留入队顺序。

默认地址是 `http://127.0.0.1:3210`。`GET /health` 看本次实际生效的 `bodyId`、`active`、`dormant`、`boundSessionId`、`partCount`、`moduleIds`、`nsfw`、`nsfwSexual`、`nsfwLactation`、时钟和失败信息，并附带当前加载代码的 `buildInfo`（`packageName`、`packageVersion`、可选 `gitCommit`）与 `writeFrozen` 布尔状态；`GET /schema` 看脱敏后的已装载模块清单、`fields`（含单位、模式、`transferOut`/`transferIn` 与可选 `display` 显示元数据）、自动派生的 `transfers` 守恒边表及可选的 `reads` 读取契约投影（试点覆盖范围与无声明消费者的字段，见 [Gateway 操作层](./gateway-operations.md#7-reads-声明试点)）（暂停态 `active: false` 下不加载脚本，返回 `loaded: false, modules: []`）；`GET /graph` 只读返回基于模块契约与已提交心跳观测聚合的器官依赖图、消费者索引（`reads`/`readBy`、`transfers`、`additive contributors`）、强连通循环（SCC）与声明差异诊断（`timingMismatches`、`undeclaredObservedReads`、`declaredUnobservedReads`、`partProbes` 与未声明基线覆盖率），同样对旧端经 `/schema` 静态降级并在前端监控面板「流向 → 依赖图与诊断」纯只读子视图呈现；`GET /config` 只读返回当前身体配置摘要（体型 `profile`、稀疏参数覆写 `parameters`、`thermalDefaults`、NSFW 开关与建档来源）；`GET /capabilities` 看 **动作类型 → 模块 ID 列表**（类别关闭时过滤对应动作：`nsfwSexual: false` 过滤 `nsfwSexual` 类别下的动作（内置为 `sex` / `orgasm`），`nsfwLactation: false` 过滤 `nsfwLactation` 类别下的动作（内置为 `express_milk` / `breastfeed`；类别开关未配置时回退旧版 `nsfw`；受门控集合来自模块 `nsfwActionCategories` 元数据聚合加内置基线，见第 3 节；`sex` / `orgasm` 还要求 sexual-response 包实际装载，未装载时即使开关打开也不出现）；`POST /bind`（传 `{ sessionId }`）与 `POST /unbind` 控制会话绑定；`GET /actions?limit=N&status=queued|applied|failed` 拉取近期动作流，`GET /actions/:id` 查单个动作；`GET /state` 只返回最近提交且当前已挂载部位的数值 `{ simulatedSeconds, parts }`，不是整份存档（已卸载并移入 `retiredParts` 的冻结部位默认不包含在内；传 `GET /state?includeFrozen=1` 才额外附带 `retiredParts` 供前端查看；面向 LLM 的 `body_state` 工具则转为纯定性零数值感受描述）；`GET /notifications` 与 `POST /notifications/ack` / `POST /notifications/receipt` 维护通知投递、确认与阅读回执；`GET /logs/state?limit=N` 与 `GET /logs/notifications?limit=N` 读近期滚动历史。写冻结期间（`writeFrozen: true`）只读查询照常可用；写接口（`gateway/http.js` 的 `/actions`、`/bind`、`/unbind`、`/tick`、`/notifications/ack` 与 `/notifications/receipt`）返回 HTTP `503` 与 `code: 'DSH_WRITE_FROZEN'`，响应 `error` 为冻结原因。

要求绑定的 Gateway 解绑后完成在途批次并进入休眠。启用自动心跳的独立 Gateway 解绑后继续走表。 空正文或 JSON `{}` 表示无条件解绑。非空正文必须是 JSON，媒体类型不符时返回 `415`。进入 `fatal` 后，新动作返回 `503`，已受理动作仍可查询或幂等重试。

### 当前职责

| 部分 | 职责 |
| --- | --- |
| DSH 插件与会话路由（`index.js`、`multibody.js`） | 解析插件配置和 `bodies.json`，启动每个身体的 Gateway，将会话和宿主事件交给相应实例，并协调跨身体的单会话独占绑定。 |
| 单体 Gateway（`gateway.js`、`gateway/`） | 负责这具身体的时钟、绑定、动作身份与排期、字段操作校验和检查点提交。`applied` 确认批次成功，具体领域结果从部位状态读取。 |
| BodyWorker（`gateway/body-worker.js`） | 加载已选模块，把同一轮初快照与原始动作交给脚本，收集部位下一状态、转移和通知意图，交回 Gateway 结算。 |
| 共享输入契约与器官脚本（`lib/`、`organs/`） | 公共契约解释字段、单位和缺省值。每个器官脚本维护自己部位的状态与通量，通过 `io.transfer` 声明与其他部位的转移。胃、食管、唾液腺和饥饿素共用完整摄入载荷规则。 |
| 内感受（`interoception`） | 从轮初器官状态汇聚体感，发布本部位读数。扩展信号的可见性和显式紧急标记由共享规则解释。 |
| 睡眠（`sleep` 和 `wake-evaluation.ts`） | 读取轮初信号与本轮动作，判定睡眠、分期和唤醒，写出睡眠状态。 |
| 提醒策略（`brainNotify`） | 决定提醒的信号、方式和时机，维护会话的去重、冷却与睡眠堆积。通知意图随轮次提交进入待投递队列。 |
| 宿主工具与通知投递（`tools.js`、`action-translator.js`、`notifications.js`） | `body_state` 把最近提交的状态转成定性描述，`body_act` 校验或翻译动作并提交，通知泵投递已提交的通知并向 Gateway 确认。 |
| 观测历史（`gateway/logs.js`） | 记录已提交的状态变更、通知排队、投递确认和收件箱插入回执。历史写入错误由 `/health` 的 `history` 字段报告。 |

各部位的写入字段、单位、上游和消费者见对应的 `organs/**/README.md`。动作能力提供者声明、扩展动作字段描述和剩余唤醒阈值归属见[职责调整计划](./responsibility-plan.md)。

### 项目结构与文件职责

#### 运行入口与 Gateway

| 路径 | 负责什么 |
| --- | --- |
| [`index.js`](../index.js) | DSH 插件入口，负责串行化启动和卸载实例（宿主重载插件时协调关停、避免 `EADDRINUSE`）、注册工具、接收宿主事件、挂载可选开发态监听（`watch` / `DSH_BODY_WATCH=1`）并注入身体上下文；DSH 宿主 `/dsh-body` owner-only RPC 现优先经 `webServer.register` + `connection.admit` 注册（兼容回退 `connection.rpc.handle`），并通过 `Symbol.for('dsh-body.updateGate')` 与 `Symbol.for('dsh-body.runtimeProbes')` 向独立可选宿主协调者 `adapters/dsh-updater/` 暴露拦写排空与运行版本探针（核心层对 `adapters/` 零 import）。 |
| [`openclaw/index.js`](../openclaw/index.js) · [`openclaw/plugin.js`](../openclaw/plugin.js) · [`openclaw/translator.js`](../openclaw/translator.js) · [`openclaw.plugin.json`](../openclaw.plugin.json) | OpenClaw 原生插件入口、服务生命周期、工具工厂、防梦游/提示词钩子、通知泵与基于 `runtime.llm.complete` 的动作翻译官。 |
| [`multibody.js`](../multibody.js) | 读取多身体部署，生成每具身体的清单、存档和端口配置，解析会话路由并协调独占绑定。 |
| [`lib/dsh-binding.js`](../lib/dsh-binding.js) | DSH 适配器绑定策略与控制面：解析 `binding` / `perBody` 配置，经可选宿主服务读取会话元数据并维护 folder-latest / fixed-session 自动单会话绑定；未配置时保持 manual 兼容默认。 |
| [`tools.js`](../tools.js) | 定义宿主工具及参数，处理会话权限，把提交快照转成可查询的定性体感。 |
| [`action-translator.js`](../action-translator.js) | 校验完整动作，调用宿主模型翻译自然语言，维护每具身体的翻译参考历史。 |
| [`notifications.js`](../notifications.js) | 向已绑定会话投递待发通知，将送达确认和宿主收件箱事件反馈给 Gateway。 |
| [`gateway.js`](../gateway.js) | HTTP 外壳：组装并对外提供一具身体的 JavaScript API 和回环 HTTP 服务；监听经 `beforeCommit` 钩子在首次存档提交之前完成（端口冲突时 `ready` 拒绝、存档保持启动前原样）。 |
| [`gateway/runtime.js`](../gateway/runtime.js) | 独立进程内运行内核：时钟、动作队列、绑定、检查点提交、通知与订阅，不含任何监听端口；`createBodyAdapter` 提供显式共享适配器。详见「独立进程内 Runtime、适配器与会话视图」。 |
| [`gateway/session-view.js`](../gateway/session-view.js) | 会话视图纯函数：把 active/dormant/fatal/绑定归属/睡眠快照折叠成注入与唤醒决策消费的布尔视图。 |
| [`gateway/config.js`](../gateway/config.js) | 读取创建 JSON 和旧清单，解析脚本引用，也能从 v3 存档恢复挂载。 |
| [`gateway/http.js`](../gateway/http.js) | 提供回环 HTTP 路由，解析请求并返回状态码，调用 Gateway 的动作、状态、绑定和通知接口。 |
| [`gateway/actions.js`](../gateway/actions.js) | 注册动作能力、处理可用性和幂等、分配生效时刻、入队和裁剪旧回执。 |
| [`gateway/sexual-cues.js`](../gateway/sexual-cues.js) | 匹配 DLC 声明的短语，按绑定会话和消息 ID 去重，准备不含聊天原文的轮次信号。 |
| [`gateway/simulation.js`](../gateway/simulation.js) | 推进仿真时钟、启动补算和失败重试，锁定动作批次并提交轮次结果。 |
| [`gateway/runner.js`](../gateway/runner.js) | 管理常驻 Worker、进程内消息往返和脚本执行期限。 |
| [`gateway/body-worker.js`](../gateway/body-worker.js) | 导入脚本，构造 `io`，按清单执行并回传暂存的写入、增量、转移和通知。 |
| [`gateway/operations.js`](../gateway/operations.js) · [`gateway/reads.js`](../gateway/reads.js) · [`gateway/graph.js`](../gateway/graph.js) | 建立字段注册表、校验所有者/增量/转移配对与轮末结算；校验模块 `reads` 契约并构建 `GET /graph` 依赖图与观测漂移投影。 |
| [`gateway/creation.js`](../gateway/creation.js) · [`gateway/startup.js`](../gateway/startup.js) · [`tools/create-body.mjs`](../tools/create-body.mjs) | 创建与启动钩子入口：选定器官、解析参数、执行 `startupScripts` 重置并生成完整 v3 存档。 |
| [`gateway/checkpoint.js`](../gateway/checkpoint.js) · [`gateway/migration.js`](../gateway/migration.js) · [`gateway/migration-backup.js`](../gateway/migration-backup.js) | 加载、迁移（含迁移前备份）、校验和原子替换单体存档，维护最近提交的检查点。 |
| [`gateway/build-info.js`](../gateway/build-info.js) · [`gateway/demand-decisions.js`](../gateway/demand-decisions.js) | 前者读取包与构建版本元信息；后者维护身体需求决策记录。 |
| [`gateway/state-owner.js`](../gateway/state-owner.js) | 单写者归属：启动读档前在规范存档旁的持久 sidecar（`<statePath>.owner-lock`）上以 SQLite `BEGIN EXCLUSIVE`（连接先设 `PRAGMA busy_timeout = 50` 短暂忙等，并发竞争恰好一方成功）持系统级排他锁，停机排空与启动失败后释放；管理事务经内部独占预留在排空、替换与回滚窗口显式交接同路径写权。 |
| [`gateway/logs.js`](../gateway/logs.js) | 管理状态变更历史、通知历史、保留上限和历史写入诊断。 |
| [`gateway/body-admin.js`](../gateway/body-admin.js) · [`gateway/admin/`](../gateway/admin/) · [`gateway/watcher.js`](../gateway/watcher.js) | `body-admin.js` 是公共兼容入口（barrel，精确 6 导出）；实现按职责位于 `gateway/admin/{paths,errors,files,catalog,config-patch,preflight,bodies-file,watch-targets,registry}.js`：参数与预设目录、配置校验与 v2/v3 patch、临时 Worker Dry-run 与冷启动配置同步、受管备份保留与原子写、`bodies.json` 读写、watch 目标解析及多身体运行期协调器与受控重载（临时 Worker 预检、`reloadBody` 单体/全量重载与 `bodies.json` 拓扑重读、配置/装配备份重启）；[`gateway/watcher.js`](../gateway/watcher.js) 提供可选开发态文件监听热重载器。 |
| [`gateway/view-service.js`](../gateway/view-service.js) · [`gateway/view/`](../gateway/view/) | `view-service.js` 是公共兼容入口（barrel，精确 4 导出）；实现位于 `gateway/view/{common,remote-client,service,rpc}.js`：宿主无关的多身体只读视图聚合服务、回环 HTTP 只读客户端与统一 RPC 派发器（18 端点，含 `reloadBody` 等管理端点，供 DSH owner-only `/dsh-body` RPC、Standalone 与未来外部 Agent 平台共用）。 |
| [`ui/core/`](../ui/core/) · [`ui/dsh-shell/`](../ui/dsh-shell/) · [`ui/standalone/`](../ui/standalone/) | 零第三方依赖的宿主无关观测与 Phase 1 受控配置界面（DOM + SVG，含 `body-map.js` 躯体分区热区图）、DSH 侧栏薄壳源码与独立浏览页入口；[`tools/build-client.mjs`](../tools/build-client.mjs) 预生成 [`lib/client.js`](../lib/client.js)，[`tools/view-server.mjs`](../tools/view-server.mjs) 提供多身体 Attach 只读聚合 / `--start` 受控本地服务。 |
| [`json-safe.js`](../json-safe.js) · [`startup/reset-parts.js`](../startup/reset-parts.js) | 前者校验 JSON-safe 数据；后者在启动时按脚本声明生成字段重置补丁。 |

#### 模型、校验工具与文档

| 路径 | 负责什么 |
| --- | --- |
| [`lib/`](../lib/) | 共享领域与运行时库：摄入与餐品预设（`intake.js`、`food-catalog.js`）、参数与体格/温度/节律/活动读数（`parameters.js`、`thermal-profile.js`、`circadian.js`、`activity-reading.ts`）、环境与衣柜/天气同步（`bed-ac.js`、`wardrobe*.js`、`weather-poller.js`）、扩展体感与释放判据（`extensible-sensation.js`、`sexual-release.js`）、工具与翻译拆分实现（`lib/tools/`、`lib/translator/`）、DSH 绑定策略（`dsh-binding.js`）及预构建前端 [`lib/client.js`](../lib/client.js)。 |
| [`organs/body-inputs/`](../organs/body-inputs/) | 环境温湿度与衣层等外部输入模块。 |
| [`organs/human-organs/`](../organs/human-organs/) | 器官与调节模块。脚本定义状态、单位和消费者需要的输出，同目录 README 说明口径，`references/` 保留研究证据（经 [`organs/.npmignore`](../organs/.npmignore) 与 `dsh-updater` 排除出发布包）。 |
| [`organs/human-compartments/`](../organs/human-compartments/) | 水、血糖、血液、脂质等隔室和体成分读数。隔室脚本维护库存并通过声明的账本转移记账。 |
| [`organs/presets/`](../organs/presets/) | 内置选配身体清单及其启用说明。默认和男女成人清单位于仓库根目录。 |
| [`adapters/`](../adapters/) | 独立可选宿主适配器（不随根 npm 包发布，核心层零 import）：[`body-console/`](../adapters/body-console/README.md)（终端只读/编辑通用层）、[`dsh-cli/`](../adapters/dsh-cli/README.md)（`dsh body` 插件）与 [`dsh-updater/`](../adapters/dsh-updater/README.md)（受控在线更新器）。 |
| [`test/`](../test/) · [`test-support/`](../test-support/) | `test/` 放 Gateway、宿主、器官和工具的测试。`harness.mjs` 提供临时存档和 Gateway，`models.mjs` 提供测试模块，`integrated-body-schedule.mjs` 提供整合回放时间线。 |
| [`tools/`](../tools/) · [`scenarios/`](../scenarios/) · [`benchmarks/`](../benchmarks/) | `tools/` 含随包运维入口（`create-body.mjs`、`view-server.mjs`、`sync-openclaw-plugin.mjs`、`sync-weather.mjs`）、开发校验（`build-client.mjs`、`sync-organ-parameters.mjs`、`validate-source-index.mjs`）、离线回放/联测（`replay.mjs`、`verify-*.mjs`）及 `model-validation/` 离线拟合与独立验证管线；`scenarios/` 存离线输入（含 2 份 `m6-*.result.json` 回归对照）；`benchmarks/` 存固定开发集与拟合规格。 |
| [`experiments/`](../experiments/) · [`systems/`](../systems/) | 前者放独立实验原型（`nonhuman-traits/`）；后者保留早期按系统记录的证据收集原则与设计问题（`legacy evidence only, not simulation`）。运行脚本按身体清单选择。 |
| [`docs/`](./README.md) | 完整分类索引见 [`docs/README.md`](./README.md)：含 `usage/` 使用指南、`gateway-and-scripts.md`、`gateway-operations.md`、`performance-guidelines.md`、`model-validation.md`、`organ-hormone-signal-matrix.md`、`responsibility-plan.md`、`virtual-body.md`、`models/`、`superpowers/specs/` 与 `superpowers/plans/`。 |
| [`package.json`](../package.json) · [`cordis.patch.yml`](../cordis.patch.yml) | 前者声明 Node 入口、版本、测试和打包范围；后者描述 DSH 插件装载。 |
| [`README.md`](../README.md) · [`CONTRIBUTING.md`](../CONTRIBUTING.md) · [`AGENTS.md`](../AGENTS.md) | 分别提供安装与使用入口、贡献和校验流程、协作规则及事实来源约束。 |

## 2. 有哪些 JSON，分别由谁管理？

| 文件 | 谁写、何时读 | 用来做什么 |
| --- | --- | --- |
| [`body-modules.json`](../body-modules.json)（`manifestPath`） | 开发者改，Gateway 启动时读 | 根清单：选择心跳和启动脚本，配置可选的状态字段注入、补算上限和脚本超时（当前 49 部位、44 份唯一参数文件；旧清单装包后 51 部位，见下行；含派生只读的 `bodyComposition` 与 `breastComposition` 两个组成读数部位，默认参数全 `unset` 门控的 `energyBalance` 能量平衡部位，以及默认 9 项参数全 `unset` 的 `muscleCondition` 肌肉条件部位）。 |
| `body-modules-nsfw.json`（见内容仓 `dsh-body-nsfw/README.md`） | 旧清单入口启动时按存在与否自动合并 | 内容仓的脚本清单，含 `response.ts` 和 `desire.ts`。相对路径以清单链接所在目录解析，器官目录链接指向内容仓。v3 建档通过创建 JSON 显式选择这两个脚本；脂质预设已声明为可选。两项均受 `nsfwSexual` 门控。 |
| [`body-modules.female.json`](../body-modules.female.json) | 开发者改，作为另一份 `manifestPath` 在启动时读 | 女性独立清单：根清单 + `ovaries` + `uterus` + `mammary-glands/milk.ts`，`body-water/water.ts` 换成 `water.female.ts`，`glucose.ts` 换成 `glucose.female.ts`，共 52 部位（旧清单装包后为 54）、47 份唯一参数文件（硬 transfer 闭包 17 部位）；必须配独立 `statePath`。 |
| [`body-modules.male.json`](../body-modules.male.json) | 开发者改，作为另一份 `manifestPath` 在启动时读 | 男性独立清单：根清单 + `testes` + `epididymis`，共 51 部位（旧清单装包后为 53）、46 份唯一参数文件；必须配独立 `statePath`。 |
| [`organs/presets/human-lipid/body-modules.json`](../organs/presets/human-lipid/body-modules.json) | 调用方选配，由 `manifestPath` 指定 | 根清单的胃入口换为 `hydration-lipid.ts`，其余部位（含气候、衣层、两个组成读数、`energyBalance` 与 `muscleCondition`）保持，再加七个脂质部位。裸仓 56 部位、51 份唯一参数文件。装包后 58 部位、53 份唯一参数文件（硬 transfer 闭包 19 部位）；必须配独立 `statePath`。 |
| [`body-create.json` 示例](./examples/body-create.example.json) | 使用者维护，由创建入口读取一次 | 选择脚本，提供体型和个体参数覆盖，用于生成 v3 身体存档。 |
| `bodies.json` | 部署者维护。DSH 插件启动时从插件配置入口的 `statePath` 同目录读取；运行中可通过全量 `reloadBody`（不传 `bodyId` 或 `reloadTopology: true`）或显式开启的 `watch` 重读生效（严禁将运行态 `body-state*.json` 加入文件监听）。文件缺省时沿用单身体模式 | 配置要启动的身体、各自的清单、存档路径、端口与开关默认值；可选 `bodies[id].config` 声明受控配置补丁（`active` / `nsfw` / `nsfwSexual` / `nsfwLactation` / `profile` / `parameters` / `parametersPatch` / `deleteParameters` / `thermalDefaults`），由唯一写入者在临时 Worker 预检通过后停旧备份写回存档再启新（也可经 owner-only `/dsh-body` RPC `updateBodyConfig` 执行，且支持 `parametersPatch` 保留其他个体覆盖）。`sessions` 将会话分配到目标身体，`default` 选择继承插件存档路径和端口的身体。 |
| `body-state.json`（`statePath`） | Gateway 创建、恢复和更新。用户在停机时编辑受支持的顶层设置 | **一具身体一份存档**。v3 的挂载与基础参数在 `bodyDefinition`，下述存档顶层的 `profile` 和 `parameters` 用于旧流程。存档包含各部位的值、时钟、动作、通知，以及可选个体 `profile`（支持 `weightKg`、`heightCm`、`bodyFatPercent`（0–100，缺失或 `null` 为未知）、`timezoneOffsetMin` 与女性静息泌乳预设 `lactating?: boolean`）、稀疏参数差异 `parameters`、`nsfw` 旧版总开关与可选 `nsfwSexual` / `nsfwLactation` 分类开关及 `boundSessionId` 都在一起。每份清单配独立存档，不要为每个器官或每个脚本再建存档，也不要在同一份存档上切换清单。移除模块或卸载 NSFW 包时，Gateway 在启用启动期间会把当前未挂载的旧部位从 `snapshot.parts` 隔离移入检查点顶层 `retiredParts` 冻结留存（若仅移除某模块，已进入 `retiredParts` 的旧部位不会再被 `io.read(id)`、`io.read()`、`inject`、旧式 `step()`、`GET /state`、会话睡眠视图 `getSessionView` 或宿主 `body_state` /背景上下文读取驱动）。默认遵循「重装可恢复（Strategy A）」：重新挂载同一模块时会从 `retiredParts` 恢复冻结快照并经 `withDefaults` 补齐新增默认键、从 `retiredParts` 移除该键继续运行（若想重装时完全清零旧部位，可在卸载或重编排时经管理面 `updateBodyAssembly(..., { purgeFrozenParts: true })` 清理）；`active: false` 暂停态不重写 `snapshot.parts` 与 `retiredParts`。 |
| [`package.json`](../package.json) | 项目维护者改，由 Node/npm 使用 | 声明 ESM、Node 版本、测试命令和发布文件，不登记心跳脚本，也不存身体数据。`files` 收录三份主清单，选配脂质清单随 `organs/` 打包，NSFW DLC 清单随独立内容仓部署；[`cordis.patch.yml`](../cordis.patch.yml) 是 DSH 插件装载描述，不是身体 JSON。 |
| `organs/**/*.parameters.json` 与 `lib/sexual-release.parameters.json` | 模块在 import 时读；标定者改，Gateway 不写 | 器官、隔室、衣层与主仓共享释放判据的默认值、单位、证据状态、范围及来源。`range` 只是建议范围；模块只强制自己声明的硬约束（当前为 `bodyFluid.deficitScaleMl`、`bloodOxygen` 的新 CO2/酸碱参数与 `lungsVentilation` 的新化学驱动/低通气参数必须满足各自正数/非负/范围约束；详见各 README），未消费的个体覆盖只告警。`organs/` 下共 58 份（`sexual-response` 的 8 项 `response.ts` 参数与 `desire.ts` 的 3 项参数随 M55 拆仓归内容仓；M58 新增 `energy-balance.parameters.json`；M61 新增 `condition.parameters.json`；M69 新增 `fever-drive.parameters.json`），另有 1 份 `lib/sexual-release.parameters.json`（`sexualResponse` 释放判据 4 项，由 `lib/sexual-release.js` 与五个消费器官脚本——四个在主仓、`response.ts` 在内容仓——经 `lib/parameters.js` 只读加载）；主仓全库（不含 `experiments/`）共 59 份，`organs/` 下含 3 份仅供 DI 变体使用的参数。各清单的参数文件数见上表；共享参数只计一次，`climate` 无参数文件，`clothing` 有 1 份；`bodyComposition` 只读存档 `profile`，无参数文件，`breastComposition` 使用 mammary-glands 目录 1 份共用参数文件（两个输入缺省 `unset`，值为 `null`）；`energyBalance` 使用同目录 1 份参数文件（共 36 项；仅 `kcalPerMlOxygen = 0.005` 为 `design`，其余 35 项 `unset/null`，含 M89 结构化 resting 3 项、M92 瘦素代理 3 项与 M76/M96 适应性产热 4 项）；`muscleCondition` 使用同目录 `condition.parameters.json`（9 项全部 `unset/null/source: null`，默认整段惰性；M90 新增 `recoveryDebtAdaptationPenalty`）；`interoception.parameters.json` 为 75 项（M98 新增五项应激分解/疼痛参数：`stress.cortisolReferenceNmolL = 180`（`[80, 400]`，挂 `SRC-KEENAN-2004` 摘要参考量级）、`stress.cortisolGainMmPerRatio = 50`（`[0, 100]`）、`pain.inflammatoryMaxMm = 40`（`[0, 100]`，挂 `SRC-WEGNER-2014` 摘要方向/保守上限）、`pain.uterineCrampGain = 1`（`[0, 2]`）与 `pain.bowelDiscomfortGain = 1`（`[0, 2]`），全 `design` / `source: null`；缺键或 `null` 回退脚本默认，显式非有限或越界装载期抛含完整 ID 的 `must be a finite number in [min, max]`，既有 `stress.sympatheticWeight = 0.9` 语义改为交感张力→`acuteStressMm` 的权重且默认与旧式逐位等价；M97 新增三项口渴拆分/标记参数 `thirst.volumeMarkedMm = 5`（`[0, 100]`）、`thirst.volumeShareThreshold = 0.5`（`[0, 1]`）与 `thirst.oralReliefMarkedMm = 5`（`[0, 100]`），全 `design` / `source: null`，缺键或 `null` 回退脚本默认、显式非有限或越界装载期抛含完整 ID 的 `must be a finite number in [min, max]`；M96 三期新增 `energyTone.baselineMm`（`50`）/ `energyTone.leptinGain`（`0`）与 `thermalSeeking.coldOnsetMm`（`20`）/ `coldGain`（`1`）/ `heatOnsetMm`（`20`）/ `heatGain`（`1`），六项全 `design` / `source: null`，baseline/onset 须有限且在 `[0, 100]`、三增益须有限非负；M90 新增 `muscleFatigue.enduranceRelief` / `recoveryDebtProlongation` 两项 `unset/null`，仅显式覆盖时启用；M92 一期新增 `hunger.leptinSuppressionGain` / `fullness.leptinGain` 两项默认 `0` / `design` / `source: null`，非负有限、默认关闭；M95 二期新增 `delayedSatiety.gainMm`（`0`）、`delayedSatiety.referenceExposureKcalPerMin`（`8`）、`delayedSatiety.attackHalfTimeMin`（`30`）、`delayedSatiety.releaseHalfTimeMin`（`90`）、`delayedSatiety.fullnessGain`（`0`）、`mealTermination.onsetMm`（`30`）与 `mealTermination.gain`（`1`），全 `design` / `source: null`，默认关闭；`gainMm` / `gain` 非负有限、参考暴露与两半时正有限、`fullnessGain ∈ [0, 2]`、`onsetMm ∈ [0, 100]`，`fullness.incretinGain > 0`、`delayedSatiety.gainMm > 0` 且 `delayedSatiety.fullnessGain > 0` 三项同时为正时装载期抛双计错）；`reward.parameters.json` 为 28 项（M95 二期新增 `leptinMealSatietyGainMm` / `leptinMealHedonicSuppressionGainMm` 两项默认 `0` / `design` / `source: null`，非负有限、默认关闭）；`water.parameters.json` 由 2 项扩至 16 项（钠钾池、分室代理与出口浓度/请求的上游参数，仍为同一文件、全部 `design`/`source: null`；`urine-production.parameters.json`、`cortisol.parameters.json`、`heart.parameters.json`、`sweat.parameters.json`、`uterus.parameters.json`、`milk.parameters.json` 同步新增设计参数，未新增参数文件）。M93 将 `autonomic.parameters.json` 由 22 项扩至 32 项（`autonomic.baroreflexGainScale` 为 `unset/null` 总门控，其余 9 项 `design`、`source: null`），`heart.parameters.json` 由 17 项扩至 20 项（`heart.parasympatheticRateGain` 为 `unset/null` 门控，另 2 项 `design`、`source: null`），未新增参数文件。 |
| `action-translations.json` | `action-translator.js` 按身体读写，默认放在该存档的日志目录 | 保存近期动作翻译样例，为后续自然语言翻译提供参考。动作回执查 `body-state.json` 的 `actions`。仅首次入队（202）后写该辅助历史；同 `callId` 的 200 重放不重复写。写入失败只按动作 ID 与错误码输出诊断，不回滚、不改写已提交的 202/200 回执。 |
| `notification-history.json` | Gateway 日志层在排队、ACK 和收件箱插入时写入 | 查询通知生命周期。待投递通知以 `body-state.json` 的 `notifications` 为准。 |
| `state-history.jsonl` | Gateway 日志层在状态提交后追加，每行一条 JSON | 保存有界的状态变更记录，当前快照与恢复以 `body-state.json` 为准。 |
| `scenarios/*.json` | 场景作者维护，由 `tools/replay.mjs` 离线读取 | 提供回放的动作、时间线或观测条件。消费与忽略字段、`atMin` 调度与丢弃规则、`baseline` 两种命运等输入契约见本文「场景文件格式契约」条。 |
| `experiments/nonhuman-traits/presets.json` | 实验作者维护，由同目录 `demo.mjs` 读取 | 为非人形特征实验选择脚本和预设。 |
| `experiments/nonhuman-traits/traits.parameters.json` | 实验作者维护，由同目录 `design.mjs` 读取 | 为非人形特征实验提供工程参数。 |

**清单字段。** 可选的 [`thermalDefaults`](#按身体配置温度参考) 声明温度参考预设。`scripts` 是心跳脚本数组，支持 `{ "path": "...", "inject": { ... }, "features": [...] }` 和旧版字符串路径（对象条目无论是否带 `features` 均走 DI 上下文、不暴露 `io.call`；可组合模块经 `createModule({ features })` 按目录内 `priority` 确定性装配，不依赖 `features` 书写顺序；不支持功能选择的模块声明 `features` 会启动报错）。`startupScripts`、`catchUpMinutes`（720）与 `scriptTimeoutMs`（10000）含义不变。三份主清单的硬 transfer 闭包仍为根/男性 15 部位、女性 17 部位。

**女性与男性清单。** [`body-modules.female.json`](../body-modules.female.json) 与 [`body-modules.male.json`](../body-modules.male.json) 各自使用独立 `statePath`；部位和参数数量见上表。`bodyComposition`、`breastComposition` 与 `energyBalance` 在三份成人清单都可用；泌乳模块 `mammaryGlands` 仍仅在女性清单加载；`sexual-response` 由 NSFW DLC 包按需合并（见上表），不在任何主清单内。女性生殖链已升级为：`ovaries` 采用 `SRC-STRICKER-2006` 每日血清中位数插值物理浓度（`estradiolPmolL`、`progesteroneNmolL`、`lhIuL`、`fshIuL`）与慢性高催乳素/泌乳抑制度 `cycleSuppression`（另有默认关闭的参数门控可选 HPG 闭环 ODE，见下文“卵巢周期与可选 HPG 闭环”）；`uterus` 经量参考调整为 `30 mL/周期`（对齐 `SRC-HALLBERG-1966` 总体中位数，保留单口径水账）、支持黄体平台 `0.9`（`SRC-BAKOS-1994`）以及高潮/催产素相关 `contractionMm` 与 `pelvicCongestionMm`；`mammaryGlands` 实现非妊娠高 PRL + 机械排空刺激诱导状态机（区分 `galactorrhea` 溢乳与 `lactating` 规整产奶，支持 `profile.lactating: true`）、局部充盈自抑制 `1 − DF²` 与催产素门控 `express_milk` / `breastfeed` 喷乳反射（保持合成入池一次记水账、绝不双扣体液）；详见 [`ovaries`](../organs/human-organs/ovaries/README.md)、[`uterus`](../organs/human-organs/uterus/README.md) 与 [`mammary-glands`](../organs/human-organs/mammary-glands/README.md)。

启动时从 v3 存档读取挂载与参数。旧流程独立解析外部清单。状态查询、动作排队和心跳使用主进程内存中的存档对象。BodyWorker 只加载一次模块和它们登记的函数。

**存档里值得认识的字段（不是手写模板）：**

| 字段 | 含义 |
| --- | --- |
| `schemaVersion`、顶层 `active` | 旧流程写 v2，创建入口写 v3。`active` 必须是布尔值，旧档缺字段默认 `true`；非法值拒绝启动，不改原档。 |
| 顶层 `profile`、顶层 `parameters`、顶层 `nsfw`、顶层 `boundSessionId`（均可选） | `profile` 含可选 `weightKg`、`heightCm`（缺省 `75 kg / 170 cm`）、`bodyFatPercent`（数值百分数或 `null`）、`timezoneOffsetMin`（缺省用宿主时区）、`lactating`（缺省 `false`；`true` 在女性清单开启 `nsfw` 时提供已建立泌乳预设）。`parameters` 是参数 ID 到有限数值或 `null` 的稀疏字典。`nsfw` 是旧版总开关（缺省 `false`，可由 `startGateway({ defaultNsfw })` 设置默认）；可选的 `nsfwSexual` / `nsfwLactation` 分类开关分别控制性与泌乳的动作、感受及通知，未配置时回退 `nsfw`，再回退 `startGateway({ defaultNsfwSexual, defaultNsfwLactation })` 的默认值。`boundSessionId` 是绑定会话 ID 或 `null`，通过绑定/解绑入口维护。Gateway 启动先 `store.load()`，再在 BodyWorker 导入器官前把 `{ profile, parameters, nsfw, nsfwSexual, nsfwLactation }` 注入 [`lib/parameters.js`](../lib/parameters.js)。 |
| `snapshot.simulatedSeconds`、`snapshot.parts`、`wallTimeMs` | 最近一次提交的仿真秒数、当前已挂载模块的部位值（按模块 `id` 存放；未在本次清单挂载的旧部位不留在此处，而由 Gateway 移入 `retiredParts`），以及计算下一轮用的现实时间锚点（毫秒）。从 `active: false` 恢复或从休眠绑定激活时，Gateway 会把 `wallTimeMs`（及在途批次 `targetWallTimeMs`）重锚到当前 `now()`，不补算暂停/休眠时长；重锚同时放弃未完成的恢复：清除 `recovery` 与在途批次的 `suppressNotifications`，重锚后重试的在途批次按普通在线轮结算。 |
| `retiredParts`（可选） | 按原模块 `id` 存放的已卸载冻结历史部位（仅当非空时写入；缺省等价于 `{}`，不改变 `schemaVersion` 2/3）。隔离期间不参与本轮 Worker 读取、`GET /state`、会话睡眠判别或宿主总结，仅在显式请求 `GET /state?includeFrozen=1` 时提供给只读观测界面。重新挂载同模块时默认从这里恢复并补齐默认键；仅在管理端明确传入 `purgeFrozenParts: true` 时删除。 |
| `actions`、`pendingActionIds`、`activeBatch`、`lastEffectiveAt` | 按 ID 查的动作记录、排队顺序、已锁定待完成的批次和最近分配的生效时刻。自然语言动作的首条记录还保存原请求摘要和对应动作 ID。`activeBatch` **不是**启停开关。启动启用时，`reconcileActions` 会对 `pendingActionIds`（含未提交 `activeBatch`）做一次性对账：失去有效处理者记 `failedReason: 'no-handler'`、非法注射载荷记 `'invalid-payload'`、对应类别开关已关闭记 `'nsfwSexual-disabled'` 或 `'nsfwLactation-disabled'`，将其从 `pendingActionIds` 与 `activeBatch.actionIds` 剔除并保留其余在途动作与批次外壳继续推进（`lastEffectiveAt` 不回退）。补算轮失败后保留的批次还会带 `suppressNotifications: true`，在线重试继续按补算语义抑制通知；旧档没有这个键时按 `false`。排队和在途动作不裁剪；启用时，已结束的记录默认最多留最近 2000 条，且不超过 30 天。记录被裁剪后，再用相同 ID 可能被视为新动作。 |
| `recovery`（可选） | 未完成的有界恢复进度：`remainingRounds`（剩余恢复轮数，正整数）与 `cutoffWallTimeMs`（本次恢复截止墙钟，毫秒）。恢复失败的检查点保留预置墙钟和剩余档位；只有成功提交的恢复轮才在同一次检查点提交中消耗一档，失败不消耗；自动重试与重启都按存档剩余档位续跑，不重发预算。更晚重启会把截止墙钟延展到本次启动：最后一档恢复轮提交时跳过截止前的剩余离线整轮（保留不足一轮的余量，以真实墙钟为上限），截止之后流逝的真实在线时间仍按在线轮推进。补算轮（无论在启动补算还是在线续跑）抑制通知且不结算 cues，恢复结束后首个在线轮恢复正常通知。旧档没有该字段照常恢复。 |
| `notifications`、`startup` | 尚未确认的通知和上次启动记录。`startup.active`、`startup.resumedFromPause` 由 Gateway 写，供恢复与诊断，不要手改。 |
| `partVersions`、`buildInfo`（v3 可选） | 独立于模块状态对象的运行态版本元数据：`partVersions` 按部位 ID 记录已落盘的 `{ stateVersion, modelVersion }`（`retiredParts` 保留原版本直到重新挂载）；`buildInfo` 记录构建标识 `{ packageName, packageVersion, gitCommit? }`（从静态 `package.json` 读取，不调用 `git`）。`schemaVersion` 保持 3，旧 v3 缺这两个字段仍按基线 `1/"1"` 兼容读取。 |

**模块状态/模型版本、显式迁移与回滚（当前实现，`dsh-7ih.16`）。** 模块可额外导出 `stateVersion`（正整数，默认 `1`）、`modelVersion`（非空字符串，默认 `"1"`）与纯同步迁移表 `migrations: [{ from, to, migrate(partState, context) }]`（`createModule` 返回对象同契约）。同名字段改单位、公式或时间语义时必须递增 `stateVersion` 并提供显式纯迁移函数；`gateway/migration.js` 在 `withDefaults` 之前强制执行版本门禁——缺少迁移步骤、保存版本高于已安装版本、或 `stateVersion` 未变而 `modelVersion` 变化时直接拒绝启动且不改动原档（v2 存档挂载非基线版本模块同样显式拒绝，要求先转 v3）。迁移在 Worker 内以深度冻结的只读入参与确定性 `context` 执行；发生迁移或旧 v3 首次补齐 `partVersions` 时，提交前由 `gateway/migration-backup.js` 的 `createPreMigrationBackup` 将原档完整保留为 `<statePath>.pre-migration.<stamp>.bak`，并随升级后的部位状态与 `partVersions` 同一次原子提交（再次重启因版本一致绝不重复迁移；停机后可用 `rollbackBodyState({ statePath, backupPath })` 原子恢复原档）。`active: false` 暂停态跳过模块加载与迁移。另提供纯函数 `preflightFrozenCompatibility(...)` 离线核对旧档冻结 `parameterFiles` 缺项、版本差与所需迁移步骤，供测试及后续免重启升级复用。

**我该改哪一份？** 调整多身体部署或会话分配时改 `bodies.json`。修改 v3 身体的器官组合或基础参数时，改创建 JSON 后为该身体建一份新档。旧清单入口的脚本来自 `manifestPath` 指向的清单，个体参数仍由旧存档顶层的 `profile` 或 `parameters` 提供。

**单写者归属（当前实现）。** 每份存档同一时刻只允许一个运行实例写入。`startGateway` 在读档前先独占存档：在规范路径（解开目录与文件软链接后的真实路径，原子替换也落在该路径）旁边的持久文件 `<statePath>.owner-lock` 上，用内置 SQLite `DatabaseSync` 的 `BEGIN EXCLUSIVE` 事务持系统级排他锁。锁由操作系统维护，进程崩溃或被 SIGKILL 时内核自动释放，不依赖 PID 文件；sidecar 只经 SQLite 访问，永不删除，也不写业务数据。连接在 `BEGIN EXCLUSIVE` 前执行 `PRAGMA busy_timeout = 50` 短暂忙等：并发同时挂载同一存档时竞争者被 SQLite 重试串行化，恰好一方获得写权并继续启动，另一方等待超时后仍按占用拒绝。第二个实例（同进程或跨进程）挂载同一存档时 `.ready` 以 `code: 'DSH_STATE_IN_USE'` 拒绝；正常 `stop()` 排空后与启动失败时释放写权，之后可由新实例接管。软链接路径解析到同一规范路径因此同样互斥；悬空或无法经 `realpath` 解析的软链接（含路径中间成分）在取锁前以 `code: 'DSH_STATE_UNRESOLVABLE_PATH'` 拒绝挂载，不建链接旁锁、不在链接处新建或替换链接；具有多个硬链接的存档文件拒绝挂载（`code: 'DSH_STATE_HARDLINKED'`，原子替换会让各链接副本分叉）。受控管理事务（配置/装配写回、单体与全量重载、回滚）在停旧、替换、回滚、启新全程经进程内**独占交接预留**持有同一路径写权：预留在事务开始（停机之前）从在役实例铸造，到事务收尾 `dispose` 才松手；继任实例只有在原实例完全释放（排空完成或启动失败自杀）后才能凭预留 attach，detach 后可用同一预留再次 attach（回滚重启）。每份存档同一时刻只允许一个活动预留，预留对象只经 `reserveStateOwner(gateway)` 内部铸造、不进公开 API。新目标存档（换路径重载、新建身体）在任何写盘与停机之前先独占获取并转持为预留，占用冲突在此刻失败、服务与文件尚未被触碰；回滚写回同样在预留保护下进行。正常路径不凭路径复用写权；只读查询（预检、读取校验、观测视图）不取写权。文件锁要求本地文件系统语义：面向支持 POSIX fcntl 锁的本地磁盘，网络文件系统（NFS/SMB 等）锁语义依平台而异，不作为支持目标。

**SQLite 锁错误分类、忙等超时与 Node 版本兼容（当前实现，2026-12-20 实测）。** `acquireStateOwner` 打开 sidecar 的 `DatabaseSync` 连接后先执行 `PRAGMA busy_timeout = 50` 再 `BEGIN EXCLUSIVE`。忙等超时是连接级设置，不写入 sidecar 文件内容；两个进程同时竞争同一 sidecar（首次创建、已有空文件或已初始化）时，SQLite 在忙等窗口内重试锁获取，把共享锁升排他锁的竞态串行化，恰好一方取得写权，另一方在约 50 ms 超时后收到 `SQLITE_BUSY` 并以 `DSH_STATE_IN_USE` 拒绝。50 ms 是本机多进程压测支持的工程选择，尚无证据表明它是最优值。`gateway/state-owner.js` 只在 `error.code === 'ERR_SQLITE_ERROR'` 且 `(error.errcode & 0xff) === 5`（SQLITE_BUSY）时把加锁失败映射为 `DSH_STATE_IN_USE` 并把原始错误挂在 `cause`，其他 SQLite 或文件系统错误原样抛出。下表为本机在 Node v22.24.0（SQLite 3.54.1）、v24.19.0（3.53.3）、v24.24.0（3.54.1）与 v26.15.1（3.54.1）的实测结果：

| 场景 | node:sqlite 原始字段 | 状态锁行为 |
| --- | --- | --- |
| 另一进程持有同存档 `<statePath>.owner-lock` 的 `BEGIN EXCLUSIVE` | `code: 'ERR_SQLITE_ERROR'`、`errcode: 5`、`errstr: 'database is locked'` | 等待约 50 ms 忙等超时后映射为 `DSH_STATE_IN_USE`，`cause` 保留上述原始错误 |
| 两进程同时竞争同一 sidecar（首次创建 / 已有空文件 / 已初始化） | 败者等待约 50 ms 后收到同上 `SQLITE_BUSY` | 恰好一方成功持锁；另一方映射为 `DSH_STATE_IN_USE`，`cause` 保留上述原始错误 |
| 持有进程正常 `release()` 或 SIGKILL 终止后重新获取 | — | 获取成功 |
| sidecar 文件内容损坏（非 SQLite 文件） | `code: 'ERR_SQLITE_ERROR'`、`errcode: 26`（SQLITE_NOTADB）、`errstr: 'file is not a database'` | 原样抛出，不映射为 `DSH_STATE_IN_USE`，不附 `cause` |

修复前后对比（本机 Node v24.19.0，每轮同步启动两个子进程竞争同一 sidecar）：无忙等（默认 `busy_timeout = 0`）时三类 sidecar 在 50 轮中分别出现 5/3/3 轮双败（M83 异步首启压测约 15%–17%），启用 `busy_timeout = 50` 后三类 sidecar 各 15 轮测试全部恰好一方成功，另做 40 轮×3 压测共 120/120 轮零双败。已持锁时调用 `acquireStateOwner` 的拒绝延迟实测约 51–53 ms，测试断言下界 30 ms、上界 2 s，并核对 `DSH_STATE_IN_USE` 与 `cause` 原始字段不变；损坏 sidecar 等非 BUSY 错误仍原样抛出。

Node 22 会在 stderr 输出 `ExperimentalWarning: SQLite is an experimental feature`，不影响锁语义与 stdout JSON 协议。契约由 `test/gateway.sqlite-lock-compat.test.mjs` 固定（跨进程占用与 BUSY 字段映射、释放与 SIGKILL 接管、非 BUSY 原样传播、已持锁等待延迟、三类 sidecar 并发竞争），随 `npm test` 在当前 Node 离线运行；跨版本矩阵显式运行 `node tools/verify-sqlite-lock-compat.mjs --versions 22,24,26`（经 `npx --yes node@<版本>` 解析，首次需要 npm registry 或本地缓存；`--node <路径>` 可指定本机二进制），`npm run verify:sqlite-lock` 则在当前 Node 运行同一测试。

**管理面原子写与持久性。** `gateway/admin/files.js` 与 `gateway/admin/bodies-file.js` 的存档与 `bodies.json` 写回共用 `lib/atomic-write.js`：临时文件名为 `.<name>.tmp-<pid>-<uuid>` 并以 `wx` 独占创建（不依赖 `Date.now()` 命名），写入后先 `fsync` 临时文件，再 `rename` 原子替换，POSIX 上进一步 `fsync` 父目录；Windows 跳过父目录同步，POSIX 上不支持的目录同步错误码降级忽略。`rename` 前任一步失败会清理本轮临时文件并保留旧目标。该保证覆盖原子可见性与管理面写的掉电持久性；运行期 `gateway/checkpoint.js` 心跳提交仍沿用原有原子替换流程。

### 创建后按单一存档启动

使用[创建 JSON 示例](./examples/body-create.example.json)选定器官和个体设置，将下方目标路径改成一份新的身体存档路径：

```sh
node tools/create-body.mjs docs/examples/body-create.example.json /path/to/new/body-state.json
```

创建文件使用 `schemaVersion: 1`，必填 `scripts`，可选 `profile`、`parameters` 和分类内容开关。脚本路径按创建文件所在目录解析。也可声明 `startupScripts`、`thermalDefaults`、`catchUpMinutes`、`scriptTimeoutMs` 和 `optionalScripts`；器官装配以显式列表和建档时可用的选配条目为准。

创建完整身体可直接使用 `body-modules.json`、`body-modules.female.json`、`body-modules.male.json` 或 `organs/presets/human-lipid/body-modules.json`。要修改个体设置，可以在原清单同目录复制一份，填入 `profile` 或 `parameters` 后建档。需要额外 DLC 时，在 `scripts` 中明确选入它的器官。

命令结果用 `moduleIds` 列出实际挂载的部位，用 `missingScripts` 列出因缺失而跳过的可选脚本。建档时会核对参数 ID，不同参数源声明同名 ID 时会报告两份文件并终止创建；若有效参数违反导入期硬约束（如 `bodyFluid.deficitScaleMl` ≤ 0），建档在写 `statePath` 前失败。未出现在心跳模块 import 时参数文件中的个体覆盖只打印告警，仍按稀疏覆盖保存在存档中。多个器官可共用同一份参数文件。

创建器先装配脚本，再使用选择到的参数文件和个体覆盖初始化状态。器官默认用 `initialState`。需要读取其他部位初态时，可在原器官模块内额外导出同步 `createInitialState(snapshot)`，为自己的部位返回字段补丁。所有此类钩子读取同一份只读初态，只在创建时执行。原有 `startupScripts` 也可用于已配置的开机补丁，在建档和正常启动时各按对应上下文执行。

成功生成的存档为 **v3**，`bodyDefinition` 保存挂载、有效体型、参数默认值快照和显式覆盖，与运行态一起落在同一份 `body-state.json`。Gateway 优先从 v3 存档恢复；原来用于创建的 JSON、独立运行清单和参数文件都可以离开运行环境。仍需安装相同的器官代码，仓内脚本引用随包定位，外置模块沿用创建时的绝对路径。新代码需要旧档未保存的参数时会报错并提示重建或迁移。

**NSFW DLC 同样按这套流程建档。** 按 DLC 双链接安装约定（见上文[JSON 文件分工](#2-有哪些-json分别由谁管理)与内容仓 `dsh-body-nsfw/README.md`）建好器官目录链接。创建文件在主仓根目录时，在 `scripts` 中选入 `./organs/human-organs/sexual-response/response.ts`（性反应）和 `./organs/human-organs/sexual-response/desire.ts`（关键词性欲）。`nsfwSexual: true` 打开对应门控。既有 v3 存档若只装了性反应，加入关键词性欲需要用更新后的创建 JSON 建新档。v3 按主仓内挂载路径保存模块及其参数快照，主仓与 DLC 一起搬动时保持链接可解析即可恢复。

**多个 DLC。** 同一份创建 JSON 的 `scripts` 可明确列出来自多个内容包的器官，所有模块的 `id` 必须唯一。旧清单模式的自动追加仅识别同目录的 `body-modules-nsfw.json`。

| 何时缺 DLC 脚本 | 结果 |
| --- | --- |
| 建档时，脚本是必选项 | 创建报缺失路径，目标存档不会生成。 |
| 建档时，脚本列入 `optionalScripts` | 跳过缺失脚本，在命令结果的 `missingScripts` 中列出路径。今后装好该包需要用更新后的装配另行建档。 |
| 启动一个已挂载该脚本的 v3 身体 | 启用该身体时会因缺少模块代码而启动失败，原存档保留。恢复包代码后可以从原档续跑，或用省略该模块的创建 JSON 建新档。 `nsfwSexual` 只控制类别门控，已挂载模块仍由启动流程加载。 |

在插件配置或 `bodies.json` 的对应身体条目中指定新 `statePath`。可再设 `manifestPath: null` 要求该路径已经有 v3 存档，缺档时提示显式创建。既有 v1/v2 流程仍可指定外部清单运行。调整 v3 基础参数时改创建 JSON，再用新路径创建；原存档可以切回。多身体部署仍按原设置路由和绑定。已接入管理面的宿主（DSH 与 Standalone direct）也可以不用命令行、改用在线 `createBody` 直接建档并挂载，两种路径的衔接见[前端观测与受控配置层](#前端观测与受控配置层当前实现)。

状态、通知和翻译历史继续分别按事件和上限保存。恢复器官、参数及运行进度所需的数据都在主存档里。

#### 选配仿真注射

从[注射建档示例](./examples/body-create.injection.example.json)创建独立的 v3 存档。水、糖现通过统一的可组合功能装配层（[`lib/module-features.js`](../lib/module-features.js)、`water-module.ts`、`glucose-module.ts`）覆盖**基础/女性 × 注入开/关四组合**：
- **基础 + 注入**：可沿用旧兼容路径 `water.injection.ts` / `glucose.injection.ts`，或在创建清单中使用规范对象条目 `{ "path": ".../body-water/water.ts", "features": ["fluidInjection"] }` 与 `{ "path": ".../glucose/glucose.ts", "features": ["fluidInjection"] }`；
- **女性 + 注入**：在女性创建清单中成对使用 `{ "path": ".../body-water/water.ts", "features": ["female", "fluidInjection"] }` 与 `{ "path": ".../glucose/glucose.ts", "features": ["female", "fluidInjection"] }`（或在 `water.female.ts` / `glucose.female.ts` 上追加 `"features": ["fluidInjection"]`），保留子宫/乳腺上下游脚本。

旧路径 `water.ts` / `water.female.ts` / `water.injection.ts` 与 `glucose.ts` / `glucose.female.ts` / `glucose.injection.ts` 均保留为薄包装并维持原有静态导出与字符串清单兼容；建档与启动时按模块声明的 `actionContracts` 统一校验成对处理者与载荷契约（单边装配、第三处理者或单位/模式不匹配均在写档前失败）。脂质预设链路当前为单入口固定转移图，本阶段保持原有字符串入口、暂不迁移至 `features`。

```sh
node tools/create-body.mjs docs/examples/body-create.injection.example.json /path/to/new/body-state.json
```

启动并从 `GET /capabilities` 确认 `inject_fluid` 后，用 `POST /actions` 或进程内 `submitAction` 提交结构化载荷。已绑定身体需要传当前 `sessionId`。以下数值为合成仿真示例。

```json
{"id":"simulation-injection-001","type":"inject_fluid","volumeMl":50,"glucoseG":2}
```

`volumeMl` 是正的载液量（`mL`）。`glucoseG` 是非负的葡萄糖质量（`g`），可省略。两项均为数值，上限为 `Number.MAX_SAFE_INTEGER`，是工程输入边界。无处理者时返回 `422`，非法载荷返回 `400`。同一 `id` 与同一载荷在回执有效期内复用原回执。

提交后，`bodyFluid.waterVolumeMl` 和 `glucose.glucoseMassG` 在动作所属轮次计入外源输入。该轮的原有出流仍按轮初余额分配，血容量和葡萄糖浓度代理随后按原有读取链更新。用 `GET /actions/<id>` 查结算回执，通过 `GET /state` 查看隔室存量。此动作的内容物白名单为合成水载液及葡萄糖。

**暂停身体。** 停 Gateway → 把实际 `statePath` 存档顶层的 `active` 改成 `false` → 再启动。恢复时改为 `true`。不要用只有 `active` 的片段覆盖存档。暂停仍能查状态和确认旧通知，新动作返回 `409`；恢复从原仿真时刻继续，**不补算暂停的时间**。如果只在停机时把 `false` 改回 `true`、从未以 `false` 启动，Gateway 并没有记录一次暂停，仍按普通停机处理。运行中改存档不会热切换，反而可能被下次保存覆盖。

DSH 插件的默认存档是 `$DSH_HOME/dsh-body/body-state.json`（通常是 `~/.dsh/dsh-body/body-state.json`），可在插件配置里指定 `statePath`、`manifestPath`、`port` 与 `nsfw` / `nsfwSexual` / `nsfwLactation`（若存档已有对应顶层开关，以存档为准）。若插件 `statePath` 同目录下存在 `bodies.json`（由 `multibody.js` 解析），`index.js` 会按其中声明的多个身体规格对等挂载各自独立的 Gateway（各自拥有独立的 `statePath`、`port`、`manifestPath`、`nsfw`（`bodies.json` 每具身体还可写 `nsfwSexual` / `nsfwLactation`，未配置时回退该身体或顶层的 `nsfw`）、日志目录与通知泵），并通过 `sessions` 精确或通配符前缀映射会话到目标身体（未在 `sessions` 映射的会话默认不绑定任何身体，`default` 仅作主档存储/端口继承，且 `bodies.json` 格式非法时拒绝回退单身体；DSH 插件启动传入 `legacyStatePath: null`，不会克隆清单同目录的 `body-state.json`）。独立 CLI 启动 `startGateway` 且目标存档不存在时，默认仍会尝试接续**清单同目录**的 `body-state.json`；下面的示例把清单和存档都放进新目录，避免接续已有身体。

`POST /actions` 的请求体、`GET /state` 的返回值也是 JSON，但不是要维护的文件。当 `startGateway({ requireBinding: true })` 开启时（DSH 插件默认开启），通过存档 `boundSessionId` 与 `POST /bind` / `POST /unbind` / `body_bind` 实现单会话独占绑定与未绑定休眠：身体已绑定时，其他会话的 `body_bind`、`body_state`、`body_act` 与不同 `sessionId` 的 `/bind` / `/actions` 均会被拒绝（回执不泄漏持有者 ID），解绑时会清理该会话尚未投递的通知队列；`<bodyDir>/logs/by-state/<存档文件名>/state-history.jsonl` 与 `<bodyDir>/logs/by-state/<存档文件名>/notification-history.json` 分别记录有界状态变更滚动历史与通知投递/ACK/`agent/inbox/inserted` 阅读回执历史（独立落盘于各存档的日志目录）；目前仍无多会话并发绑定。插件层（`index.js`）启动时**保留**存档里的 `boundSessionId`（重启保活）：绑定会话在宿主 `agents` 服务中暂不存活（如 QQ 会话要等收到消息才重建）不再触发启动解绑，身体继续按已绑定运行；只有与 `bodies.json` 显式映射冲突或跨身体重复占用的绑定才在启动时解绑。为守住冷启动期间的独占性，无论原持有者是否已加载进 `agents`，其他会话调用 `body_bind` 或回环 `POST /bind` 均维持拒绝，不自动接管；真正废弃的陈旧绑定由用户显式解除：通过当前持有者或回环 `POST /unbind`（不带 `sessionId` 即解绑当前持有者）解绑后再重新绑定，或停机直接修改存档顶层 `boundSessionId`。

### 单具身体的组成设置

以下是体成分的合成输入。用创建入口时，将这些键填进创建 JSON。沿用旧清单流程时，停 Gateway 后把这些键合并到实际 `statePath` 的完整存档顶层，保留其他个体设置和快照，再重启。

```json
{
  "profile": { "weightKg": 65, "bodyFatPercent": 20 },
  "parameters": {
    "breastComposition.bilateralTissueVolumeMl": 600,
    "breastComposition.fibroglandularVolumePct": 20
  }
}
```

- `profile.bodyFatPercent` 为全身脂肪**质量百分数**，填 `20` 表示 20%；省略或填 `null` 表示未知。示例的 `parts.bodyComposition` 给出 `13 kg` 脂肪与 `52 kg` 去脂质量；未知时两项都为 `null`，不按 BMI 或清单估计。
- `breastComposition.*` 参数来自[同目录组成参数文件](../organs/human-organs/mammary-glands/composition.parameters.json)（均为 `unset` / `null`），用存档里的同名键覆盖。体积必须是正有限 mL；百分数为匹配口径的双侧**体积百分数**。示例给出 `120 mL` 纤维腺体与 `480 mL` 脂肪。只给一项会保留该输入，但不推导分量；显式 `null` 同样表示未知。
- 两种百分数都接受 `[0,100]` 的有限数值，不接受数字字符串或越界值。正常启动以配置而非旧 `snapshot` 为准；如恢复时仍有未结算批次，首个成功心跳刷新读数。暂停档不刷新读数，保留已提交快照。
- 根、男性、女性清单都提供这两个部位。只改形态不重算水、糖、乳汁或其他库存，乳房体积也不另计全身脂肪。见[全身体成分](../organs/human-compartments/body-composition/README.md)与[乳房组织组成](../organs/human-organs/mammary-glands/README.md#乳房组织组成)的输入口径与对照。
- **数值与留存。** 本机 `GET /state` 和 `gateway.getState()` 可查看当前快照中的原始数值；定性宿主工具 `body_state` 不返回这些数值。已提交的组成字段也可能进入该存档日志目录的 `state-history.jsonl`，按现有滚动保留策略管理，可由本机 `GET /logs/state` 或 `gateway.getStateHistory()` 读取。改设 `null`、移除体脂输入或取消乳房参数覆盖只影响之后的读数，不会追溯擦除已写入的历史。可使用虚构数值；分享日志前请检查是否包含个人测量值。

## 3. 写 TS 时，参数谁给，结果给谁？

模块用 ESM **具名导出**：`id` 是唯一、稳定的部位键（改名就不再读原部位），`heartbeat(io)` 是每轮入口，可同步或异步，`fields` 声明本部位字段（每个字段写 `unit` 与 `mode`，规则见 [`docs/gateway-operations.md`](./gateway-operations.md)；不能省略，只做 `io.write` 的模块也要 `export const fields = {};`）。常用的两个可选导出是 `initialState`（部位初值，默认 `{}`）和 `actionTypes`（能处理的动作名，默认 `[]`，只靠时钟推进的模块可以不声明动作）。已有部位只补缺少的初值。若模块还导出 `resetOnStart` 字段清单，标准 `startup/reset-parts.js` 会在无在途批次、无补算错误的启用启动时重建这些字段；不要用它清除需持久保留的库存。

**声明式显示元数据（可选导出）。** 模块可导出 JSON-safe 的普通对象 `display`（如 `{ label, group, order, description, sensitive }`），以及在 `fields[fieldName]` 中附加可选 `display`（如 `{ label, order, widget, axisRange: [min, max], precision, sensitive, hidden }`）。仿真引擎完全忽略这些字段，不与 `*.parameters.json` 混写；`gateway/body-worker.js` 在启动期校验其为 JSON-safe 普通对象后经 `GET /schema` 透传给只读前端，其中 `axisRange` 仅作绘图轴界，不冒充临床阈值。

**动作级 NSFW 门控元数据（可选导出）。** 模块可以再导出 `nsfwActionCategories`（当前实现），形如 `{ nsfwSexual: ['sex', 'orgasm'] }` 或 `{ nsfwLactation: ['express_milk', 'breastfeed'] }`——键只允许 `nsfwSexual` / `nsfwLactation`，值必须是非空动作类型数组且全部出现在本模块 `actionTypes` 里，违规时该模块装载直接报错。Gateway 启动装载模块后把所有声明**按类别聚合**（`gateway/actions.js`），并以内置基线（`sex` / `orgasm` → `nsfwSexual`，`express_milk` / `breastfeed` → `nsfwLactation`）为初始集取并集；四个消费点共用同一套可用性判定源：HTTP 403 与 `/capabilities` 过滤、`reconcileActions` 启动对账取消（`gateway/actions.js`），以及 `body_act` 翻译官类别剔除（`action-translator.js` 经 `gateway.getNsfwActionCategories()` 读取，再与 `getCapabilities()` 相交剔除未装载动作）；管理端 `gateway/admin/preflight.js` 预检同样复用同一纯检测入口。语义：内置两个模块的声明与基线一致（等价性由测试锁定）；**模块未声明 `nsfwActionCategories` 的动作不受门控**——第三方或 DLC 模块只有显式把动作列进类别才受对应开关约束，关闭对应开关重启后已排队或未提交在途的该类动作也会在启动对账时取消为 `failed`，新增受门控动作不需要改主仓任何代码（`action-translator.js` 的静态 `NSFW_*_ACTION_TYPES` 导出保留给宿主侧无 Gateway 时兜底，并以 `assertNsfwCategoriesAligned` 校验与模块声明一致、不一致时以模块声明为准）。`body_act` 的 `type` 枚举与 `durationMin`/`intensity` 提示、翻译官工具枚举与系统提示段落统一以 `getCapabilities()` 为准（dsh-qto，2026-12-10 起）：未装载模块的动作不广告、不翻译、不提示。

| 谁提供 | 脚本怎么取、怎么交回 |
| --- | --- |
| **脚本作者**给初值、固定常数和单位 | 如 `initialState = { totalMl: 0 }`。模块级常量只保存全人类一致、不随个体或标定变化的常数；可调参数放组件自己的 `*.parameters.json`（见下）。跨轮状态通过 `io.write` 存回本部位。 |
| **调用方**给每次动作的参数 | 如 `{ "id": "cup-1", "type": "drink", "volumeMl": 200 }` 或含能饮料 `{ "id": "cola-1", "type": "drink", "volumeMl": 330, "energyKcal": 140 }`。`io.actions` 是本轮**全部原始动作**，不是回执，也不会按 `actionTypes` 给每个模块过滤。脚本自己检查 `type`、字段和单位；TS 类型不会替你校验收到的 JSON。 |
| **Gateway**给状态与时间 | `io.read()` 读轮初 `{ simulatedSeconds, parts }`；`io.read(id)` 读某一部位，找不到返回 `undefined`。`io.dt` 是本轮步长（60 秒），`io.simulatedSeconds` 是**轮末**仿真时刻，`io.wallTimeMs` 是预定轮末的现实时间戳（毫秒）。`io.suppressNotifications` 是只读布尔（启动补算轮为 `true`、在线轮为 `false`）；`io.boundSessionId` 是只读 `string \| null`（当前绑定会话 ID）。计算用这些值，不要用 `Date.now()` 猜过了多久。 |
| **脚本**把结果交回 Gateway | `io.write(nextPart)` 暂存**本部位完整的新对象**，不是补丁；只改一项时可用 `{ ...prev, 新字段: 新值 }`。不调用则保留原部位。`heartbeat` 的返回值不作为输出。其他部位只能读，输入快照不能原地改。 |

**脚本头部要写来源。** 每个生理脚本在第一个 `import` 前用块注释列出：依赖的 `source_id` / citekey、证据笔记路径、原文定位（摘要 Results、Table、Methods 等）、支撑的方程或参数，以及不能推出的边界。参数文件里的 `source` 只回答“这个值来自哪条登记”；脚本注释要回答“哪条方程或假设来自哪里、哪些只是 `design`”。没有直接来源的代理量要明确写“无直接证据”，不能只挂一个论文标题或 DOI。

状态必须是可保存的 JSON：普通对象、数组、字符串、布尔值、有限数字或 `null`；部位最外层必须是对象。不要写 `undefined`、`NaN`、`Infinity`、`BigInt`、`Map` 或循环引用。项目要求 **Node ≥ 22.18**，可直接加载本地 `.ts`，不需要 `ts-node`。使用可擦除的类型语法（`type`、`interface`、类型标注）；相对导入带扩展名，避免 `enum`、参数属性等需要编译转换的语法。`lib/` 的宿主共享库为 `.js`；打包到 `node_modules` 时器官 `.ts` 仍由 Worker 经 `registerHooks` 类型剥离加载，因此器官只能用可擦除语法。`package.json` 的 `files` 已包含 `organs/` 与 `lib/`；打包时脚本、同目录参数文件和 `lib/parameters.js` 要一起纳入 `files`。

### 参数文件是只读输入

可调参数不放脚本常量，放组件自己的 `*.parameters.json`；脚本只写通用模型。参数文件跟随器官脚本放在同一目录，例如 `organs/human-organs/stomach/motility.parameters.json`；跨器官共享且不隶属某个器官目录的判据参数放 `lib/`（现有一份 `lib/sexual-release.parameters.json`，由 `lib/sexual-release.js` 加载）。模块在 **import 时**通过同一份 [`lib/parameters.js`](../lib/parameters.js) 获取参数，建档和旧流程从参数文件取默认值，v3 恢复从存档取快照。共享的五个温度参考在导入器官模块前解析。参数在 Worker 生命周期内固定。

| 函数 | 行为 |
| --- | --- |
| `loadParameters(parametersUrl)` | 返回 `{ [参数 ID]: 值 }`，并应用该身体的稀疏覆盖。读取参数文件时校验 `schemaVersion === 1`、`owner`、参数 ID 和 `status: "unset"` 与 `value: null` 的对应。v3 运行用存档中与该参数文件对应的值。五个温度参考 ID 额外支持下述清单预设及可选边界规则。 |
| `requireParameter(values, id)` | 返回值；若值为 `null` 或缺失，抛出带参数 ID 的错误。脚本需要的参数还没标定时，应当在这里失败，而不是拿 `0` 继续跑。 |
| `assertPositiveParameter(id, value, parametersUrl)` | 对**有效值**施加正有限数硬约束；0、负数、`NaN`、`Infinity` 或非数值立即抛错，错误同时给出参数 ID 与来源（个体覆盖或 `parametersUrl` 指向的参数文件）。`range` 仍是建议范围，不由此函数强制。用于 `bodyFluid.deficitScaleMl`、`energyBalance.kcalPerMlOxygen`、`bloodOxygen` 的参考值/缓冲/溶解度/pKa 等分母参数；`lungsVentilation` 新参数在模块导入时以同类有限/非负/区间校验拒绝非法有效值。 |
| `getOverridesMissingFromParameterFiles()` / `getMountedParameterFiles()` / `parameterSource(id, parametersUrl)` | 仅供装配诊断：列出心跳模块在 **import 时**加载的参数文件中找不到的个体覆盖、实际加载过的参数文件引用，以及某个参数 ID 的有效来源（显式覆盖或给定参数文件）。`getOverridesMissingFromParameterFiles()` 不表示运行时未读取的键。 |
| `getBodyProfile()` / `hasParameterOverride(id)` / `getNumericParameterOverride(id)` / `scaleByBodyWeight(value, parameterId)` | 返回当前身体 `{ weightKg, heightCm }`、查询是否显式覆盖，并按 `weightKg / 75` 自动缩放体格相关参数（`75 kg` 原值逐位不变；`parameters` 显式覆盖优先于自动缩放）。核心隔室、血液、心脏、血氧、肺通气、体温调节、肝糖原、肾糖异生、肌糖原、下丘脑 ADH 与产尿基线已同步接入，保证不同体重下静息 `37.0 °C` 与空腹 `90.0 mg/dL` 平衡不被拆散。 |
| `getProfileBodyFatPercent()` | 返回 `profile.bodyFatPercent`（0–100 的质量百分数）或 `null`；`getBodyProfile()` 的返回形状不变。 |
| `getNsfwSetting()` | @deprecated 旧版总开关读取：返回 `getNsfwSexualSetting() || getNsfwLactationSetting()` 的并集（未配置时 `null`）。 |
| `getNsfwSexualSetting()` / `getNsfwLactationSetting()` | 返回对应类别开关（`nsfwSexual` / `nsfwLactation`），未配置时回退旧版 `nsfw`，仍未配置时返回 `null`。`sexual-response`、`uterus`、`pituitary` 等性类路径以 `getNsfwSexualSetting() !== false` 判断启用；`mammaryGlands`、`ovaries` 泌乳支路与 `interoception` 乳腺读数以 `getNsfwLactationSetting() !== false` 判断启用。 |
| `getNsfwCategorySetting(category)` | 按 `'sexual'` / `'lactation'` 取类别开关，未知类别抛错；`NSFW_CATEGORIES` 列出两个类别。 |

装配阶段在 BodyWorker 导入每个脚本时按有效值检查硬约束；建档和 v2/v3 恢复共用同一条导入路径。`bodyFluid.deficitScaleMl` 非正会让导入失败，`createBody` 不写存档、Gateway 启动失败且保留原档。心跳脚本全部导入后、`createInitialState` / 启动脚本执行前，BodyWorker 只检查个体覆盖是否出现在某个心跳模块 **import 时**加载的参数文件里；找不到时经消息通道在主线程 `console.warn` 输出一条 `Parameter override(s) not found in imported heartbeat parameter files: ... Mounted parameter files: ...` 告警，不阻止建档或启动。该检查不扫描启动脚本、不追踪具体字段在运行时是否被读取，也不代表运行中未使用的键。`range` 始终是建议范围，不是硬约束。

`parametersUrl` 可以是文件 URL（`URL` 对象）或文件系统路径；相对路径按进程工作目录解析，所以模块里用 `new URL('./motility.parameters.json', import.meta.url)` 最稳：

```js
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

const parameters = loadParameters(new URL('./motility.parameters.json', import.meta.url));
const halfTimeMin = requireParameter(parameters, 'stomach.emptying.halfTimeMin');
```

示例的 import 深度 `../../../lib/parameters.js` 按脚本位于 `organs/human-organs/<organ>/` 计算；体液与葡萄糖隔室 `organs/human-compartments/<compartment>/` 也在同样的第三层，深度相同。脚本放在其他层级时，需要按实际目录调整相对深度。

边界：参数文件是**证据默认值**，不是某具身体的最终值；年龄、体重、器官倍率等个体差异属于身体预设或运行时覆盖，不写回参数文件。`unset` 参数的值必须是 `null`，缺失值不用 `0` 代替。参数变更不在运行中的 Worker 内原地热替换，需重启 Gateway 或触发受控重载 `reloadBody`（新 Worker 重新加载；v3 存档默认保留冻结的 `parameterFiles` 快照，仅在显式传 `refreshParameters: true` 时备份并重采磁盘参数文件）。`package.json` 的 `files` 已包含 `organs/` 与 `lib/`；打包生理脚本时，脚本、同目录参数文件和 `lib/parameters.js` 要一起纳入 `files`，否则运行时会找不到。

### 在清单里声明状态读取函数

在脚本条目的 `inject` 中，函数名映射到 `snapshot.parts` 下的数组路径。路径第一段是部位 ID，后面是字段名。每轮 Gateway 从轮初快照取值，脚本通过 `io.functions` 里的同名函数读取。

```json
{
  "path": "./organs/human-organs/stomach/motility.ts",
  "inject": {
    "stomachGhrelinLevel": ["stomachGhrelin", "relativeConcentration"]
  }
}
```

胃脚本调用 `io.functions.stomachGhrelinLevel()`，得到当轮开始时的饥饿素相对浓度。只有部位 ID 的路径（如 `["stomachGhrelin"]`）会返回该部位的完整只读状态。字段或部位缺失时返回 `undefined`。多个脚本读到的值都来自同一轮初快照。上面的条目是示意；P0/P1 的 `motility.ts` 实际直接读自己的轮初状态，不声明 `inject`，`brain/interoception.ts` 也直接 `io.read('stomachSensory')` 等部位，不需要 `inject`。M3 水链的脚本同样直接 `io.read(...)`；它们之间的搬水靠 `fields` 里的 `transferOut` / `transferIn` 配对，不靠 `inject`。

### 按身体配置温度参考

`io.getThermalProfile()` 在普通路径、`inject` 路径及包外自定义 `heartbeat` 中都可用，不需要加载人体温控器官，也不需要 `body_act`。它返回当前身体的冻结对象，字段都是 `°C` 标量：

| 脚本读取字段 | `thermalDefaults` / 存档 `parameters` 的完整 ID | 缺省 |
| --- | --- | --- |
| `baselineCoreC` | `thermoregulation.setpointC` | 参数文件的 37 °C（`design`） |
| `coreBandRelative` | —（派生布尔，不占参数 ID） | `false` |
| `normalCoreMinC` | `thermoregulation.normalCoreMinC` | 本体 `baselineCoreC` |
| `normalCoreMaxC` | `thermoregulation.normalCoreMaxC` | 本体 `baselineCoreC` |
| `ambientComfortMinC` | `thermoregulation.ambientComfortMinC` | `null`，未知 |
| `ambientComfortMaxC` | `thermoregulation.ambientComfortMaxC` | `null`，未知 |

顺序是本具身体的 `parameters` **有限数字** > 该清单的 `thermalDefaults` > [原参数文件](../organs/human-organs/brain/thermoregulation.parameters.json)。省略键可继承；四个可选边界写 `null` 也继承，但必填基线 `thermoregulation.setpointC` 显式写 `null` 仍会报错。核心范围须包含基线；可只填一侧，另一侧取基线。空气边界允许负值和 0，生效后必须两侧齐备且下界 ≤ 上界，否则启用时在导入脚本、补算或积分前报错，原存档不改。默认空气舒适带未知，不是 `0 °C` 也不是热收支用的默认气温。

`coreBandRelative` 标记相对核心参考是否生效：只有本具身体显式提供任一核心带边界（`normalCoreMinC` / `normalCoreMaxC` 经个体数字覆盖或清单预设后非 `null`）才为 `true`。`true` 时人体冷热体感、出汗死区、热喘基础阈与交感清醒冷阈以本体基线和带偏置计算；`false`（未设任何核心带键，包括只设空气舒适带的身体）时这些消费者保持未相对化的旧公式与数值——旧固定 37 °C 参照、既有的阈间死区分支与绝对冷阈——轨迹与引入本契约前逐字段一致。只设空气舒适带不改核心阈值，空气带仅供脚本读取比较。`thermoregulation.setpointC` 本身从来不是开关：只改设定点的旧档仍是 legacy。

例如在新目录中建立以下独立 `body-modules.json`。给人体清单加参考时，保留原 `scripts` / `startupScripts`，合入 `thermalDefaults` 并追加脚本即可。32 °C 对照只是虚构工程预设，不是已标定物种。

```json
{
  "scripts": ["./thermal-inspect.mjs"],
  "thermalDefaults": {
    "thermoregulation.setpointC": 32,
    "thermoregulation.normalCoreMinC": 31.5,
    "thermoregulation.normalCoreMaxC": 32.5,
    "thermoregulation.ambientComfortMinC": 18,
    "thermoregulation.ambientComfortMaxC": 24
  }
}
```

要单独修改一具身体，在停机后把下面的**片段**合入它已有存档的顶层 `parameters`，保留 `snapshot` 等键，再启动。例子只放宽正常核心带上界和空气舒适带下界；其他值仍用清单或参数文件。不重置当前核心温、库存或之前已提交的状态；新部位才用配置基线补初值。

```json
{
  "parameters": {
    "thermoregulation.normalCoreMaxC": 32.75,
    "thermoregulation.ambientComfortMinC": 16
  }
}
```

在清单旁新建 `thermal-inspect.mjs`。只写本脚本自己的判定结果，不写温度、舒适参考或水账：

```js
export const id = 'thermalInspection';
export const initialState = { baselineCoreC: null, coreInNormalBand: null, airInComfortBand: null };
export const fields = {
  baselineCoreC: { unit: '°C', mode: 'absolute' },
  coreInNormalBand: { unit: '1', mode: 'absolute' },
  airInComfortBand: { unit: '1', mode: 'absolute' },
};

function inBand(reading, min, max) {
  if (!Number.isFinite(reading) || min === null || max === null) return null;
  return min <= reading && reading <= max;
}

export function heartbeat(io) {
  const p = io.getThermalProfile();
  const core = io.read('thermoregulation')?.coreTemperatureC;
  const air = io.read('climate')?.airTemperatureC;
  io.write({
    baselineCoreC: p.baselineCoreC,
    coreInNormalBand: inBand(core, p.normalCoreMinC, p.normalCoreMaxC),
    airInComfortBand: inBand(air, p.ambientComfortMinC, p.ambientComfortMaxC),
  });
}
```

这个独立清单即使没有两个测量部位，也会报静态 `baselineCoreC: 32`、两个判定 `null`。若轮初有 `climate.airTemperatureC: 16` 和核心温 `32`，未加存档覆盖时输出核心 `true`、空气 `false`；若空气字段缺失，不用核心温或配置值代替。第三方也可用自己的核心/气温部位替换两个 `io.read`，或在清单中用 `inject` 取得真实轮初输入。`tools/replay.mjs --manifest` 同样读清单预设，不读身体存档。

人体内感受仅在 `coreBandRelative` 为 `true` 时用相对核心带计算冷热，否则保持引入本契约前的旧阈值；皮肤、肺与内分泌在两种模式下都保留各自原有的动态偏置和热防御，当轮已采用的发热偏移与黄体偏移各平移一次（各加一次，不切旧阈值档），不写回温度配置。静态参考不是体温钳位，也不替代昼夜/睡眠目标或实际核心温；空气舒适带不参与散热、出汗结算或肺失水。未实现外温型热平衡、异温或冬眠、非人物种热适应、临床阈值或新行为策略。

### 水链的 transfer 配对（当前模块）

M3 水链最初用三个 `io.transfer` 配对搬水，两端都声明 `mL` / `absolute`：

```text
stomach.waterVolumeMl        → smallIntestine.waterVolumeMl
smallIntestine.waterVolumeMl → bodyFluid.waterVolumeMl
bodyFluid.waterVolumeMl      → bladder.volumeMl
```

- 活动相关失水在同一 `bodyFluid.waterVolumeMl` 上另有两路出口：`→ lungs.respiratoryWaterLossMl` 与 `→ skin.sweatVolumeMl`（两端均为 `mL` / `absolute`）。它们与膀胱共用轮初水，分配公式与时序见下节。
- **钠钾池与出口电解质（W01–W04）。** `bodyFluid` 在同一 `write` 中维护 `sodiumPoolMmol` / `potassiumPoolMmol`、6 个轮初分室/读数（`ecfWaterMl`、`icfWaterMl`、`plasmaSodiumMmolL`、`plasmaPotassiumMmolL`、`plasmaOsmolalityMOsmKg`、`plasmaVolumeMl`）、摄入/计数通量与四路实际电解质损失（共 22 个字段）；水、钠、钾整轮原子提交。电解质来源：肾尿路为请求型 `kidney.urineSodiumRequestMmol` / `urinePotassiumRequestMmol`（按实际支付水量/请求水量比例折算），肺为 `none`（只失水不带电解质），皮肤汗液、女性经液与乳汁为浓度型 `skin.sweatSodium/PotassiumMmolPerL`、`uterus.bleedingSodium/PotassiumMmolPerL`（默认 `null`→0 水-only）、`mammaryGlands.milkSodium/PotassiumMmolPerL`（按实际转入量 × 浓度 / 1000 折算）；每路按出口顺序 `min(intended, 可用池)` 扣减，不足只截断电介质、不改水量转移。钠摄入由 `bodyFluid` 消费合法 `eat`/`drink` 的 `recordedNutrition.fields.sodiumMg`（`known`/`estimated` 按 `bodyFluid.sodiumMgPerMmol` 换算入池，`unknown` 只计 `unaccountedSodiumIntakeCount` 不冒充 0；整餐 `durationMin` 按 `parseIntake` 只在生效轮计一次），钾按 `bodyFluid.potassiumMaintenanceIntakeMmolPerDay` 固定日维持量按 `dt` 折算；不建胃肠钠吸收动力学。守恒：`初始池 + 累计摄入 − 累计实际损失（尿+汗+经血+乳汁）= 当前池`（容差 1e-6 mmol）；水账恒等式不变。分室/浓度/容量读数是工程代理（非 Edelman 方程、实测渗透压或临床阈值），下游 `hypothalamusAdh`/`hypothalamusThirst` 优先读血浆渗透压与血浆容量（旧清单回退），`blood`/`heart` 读血浆容量，`kidney` 读 ECF 水与血浆钠，`adrenal` 读血浆钾。字段与公式详见 [`body-water` README](../organs/human-compartments/body-water/README.md)。
- 女性清单的体液入口 `water.female.ts` 在同一字段末位再声明第四出口 `→ uterus.bleedingMl` 与第五出口 `→ mammaryGlands.milkMl`；正常入口 `water.ts` 不声明它们。第四、第五路排在前三路之后，只使用轮初余量，顺序是 `policy`，不是人体失水优先级证据；乳腺排在最后（水量小）。请求超出余量时钳到余量，不制造负水。经液与乳汁的浓度字段随各自请求同轮写出，由 `bodyFluid` 在实际水转移的那一轮扣一次电解质；`ejectedMilkMl` 排乳不二次扣水或电解质。
- 只有源字段的所有者发起 transfer：`stomach/hydration.ts`、`small-intestine/water-absorption.ts`、`human-compartments/body-water/water.ts`（正常入口三路）或 `water.female.ts`（女性变体五路）。同一清单不能同时加载两个体液入口。
- 源部位先 `io.write` 本轮转出前基准，Gateway 再按 write → add → transfer 结算。胃写 `W + D`（`D` 为本轮入胃水），小肠写轮初肠水，体液写轮初体液水；同轮新流入不能支付本轮下游需求。
- `urinate` 不触发 transfer：水进入膀胱时已经离开体液，排尿再扣一次会双扣。
- 非自主排空也不触发 transfer：轮初膀胱体积**严格大于** 600 mL 且本轮无 `urinate` 时，膀胱把轮初体积排到 `postVoidResidualMl`，记入 `involuntaryVoidedMl`；主动 `urinate` 优先，同轮只结算一次。`voidedMl = voluntaryVoidedMl + involuntaryVoidedMl`，水账只累计 `voidedMl` 一次，两个分项不能再加一遍。600 mL 是 `design` 工程阈值，不模拟逼尿肌/括约肌、持续漏尿或临床失禁。
- 加载约束：`hydration.ts` 必须与 `smallIntestine`、`colon`、`bodyFluid`、`bladder`、`glucose`、`liver`、`kidneyGluconeogenesis`、`kidneyGlucose`、`muscleGlucose`、三个肌肉区域、`skin`、`lungs` 同时加载，否则水/碳水/肾糖异生/肾糖/肝糖/肌摄糖/区域糖原/汗液/呼吸失水/结肠残渣 `transferOut` / `transferIn` 配对校验拒绝启动；旧 `motility.ts` 不声明 transfer，可单独加载且不需要下游部位。两个 `stomach` 入口不能同时加载。
- 当前根清单与男性清单的硬 transfer 闭包为 15 个部位：`stomach`（`hydration.ts`）、`smallIntestine`、`colon`、`bodyFluid`、`bladder`、`glucose`、`liver`、`kidneyGluconeogenesis`、`kidneyGlucose`、`muscleGlucose`、`muscleHead`、`muscleTrunk`、`muscleLimbs`、`skin`、`lungs`；缺任一端都会在启动时因配对校验失败。女性清单在此基础上加 `uterus` 与 `mammaryGlands`，硬闭包为 17 个部位（`ovaries` 只是子宫的普通轮初读取，不在配对内）；女性清单缺 `uterus` 或 `mammaryGlands` 时启动分别报 `transferOut target "uterus.bleedingMl" is not declared` 或 `transferOut target "mammaryGlands.milkMl" is not declared`。女性清单另用 `glucose.female.ts`，其 `glucoseMassG.transferOut` 末位声明 `mammaryGlands.lactoseG`，因此乳腺也在糖侧配对内。`esophagus` 不声明 transfer，不在闭包内。
- 水账在根清单的恒等式上增加累计 `uterus.bleedingMl` 与 `mammaryGlands.milkMl`（仅女性变体）；`bleedingRequestMl` / `milkRequestMl` 不进入水账，只有实际转移量计入。根清单水账与三出口语义不变。钠钾账只按实际损失通量累计（请求字段与未支付请求不计），与各自摄入账守恒；`*SodiumMmol` / `*PotassiumMmol` 每轮从 0 重算，不是累计读数。
- **旧 bodyFluid 档初始化。** 旧存档缺新字段时以 `initialState` 补齐基线；若轮初水量偏离参考量且 8 个分室/池字段（`sodiumPoolMmol`、`potassiumPoolMmol`、`ecfWaterMl`、`icfWaterMl`、`plasmaSodiumMmolL`、`plasmaPotassiumMmolL`、`plasmaOsmolalityMOsmKg`、`plasmaVolumeMl`）全缺失或恰为参考初值签名，则按 `scale = waterVolumeMl / referenceVolumeMl` 推导钠钾池并重算分室读数（约得 140/4.0/285 一致初态）；该检测不读 `waterDeficit`，不反推历史摄入或损失；新身体首轮同值无副作用，之后钾维持摄入改变池值不再触发。已存非参考池/分室值不改写。
- 旧 `motility.ts` 以 `trackWater: false`、`trackCarbohydrate: false` 运行，推进既有 `mealQueue` 时会剥离切片的水与碳水元数据；不要用“完整清单 → 旧清单 → 完整清单”保存待释放水/碳水，切回时按 0 计。正常旧档升级只补默认值，不猜历史成分。
- 这些水链脚本已加入根清单；水链完成时为 12 个部位，血氧池与肺通气切片加入后为 22 个（两者都不新增 transfer，闭包仍为 9 个），肝糖原切片加入后为 23 个，内分泌轴与松果体接入后为 28 个，唾液腺切片接入后为 29 个；分区骨骼肌、循环、体温、肾糖异生与食管/结肠切片接入后为 38 个，新增 `brain/sleep.ts` 时根/女/男分别达到 39 / 42 / 41 个；现行计数见 §2。Task 10 真实 DSH 会话验收已完成（30 轮 A/B 与排尿重试/409，证据在 `/tmp/dsh-body/task10-dsh.5SgAh8/`，仓库外未入库）；参数与证据边界见各器官 README。Task 10 与 M19（33/33 核对通过，证据在 `/tmp/dsh-body/m19-real-dsh.syuWHR/`，仓库外未入库）均早于 `sleep`、5 项新增体感、双轨退避、休眠绑定与纯感觉工具改造，不覆盖这些后续行为。非自主排尿、不适、DI 变体、生殖链、分区肌肉与 P0 三清单 24 h 回归等离线与 Gateway 测试位于 `test/organs.*.test.mjs`。

#### ADH 昼夜调制与睡眠门控 GFR（默认启用，`design`）

默认身体已启用两条相互独立的昼夜代理腿，均为 `design`、非 `validated`；可用稀疏 `parameters` 覆盖关闭（`null` 或振幅 `0`），`profile.timezoneOffsetMin` 决定本地钟表相位参考（未配置时沿用宿主本地时区）。

- **ADH 腿（`hypothalamusAdh`，[`hypothalamus-adh.ts`](../organs/human-organs/brain/hypothalamus-adh.ts)）：** 默认 `hypothalamusAdh.circadianAmplitudeRelative = 0.5`（`SRC-BEGLINGER-2017` 的 copeptin 推导，非 AVP 直接测量；设计不确定区间 `[0.25, 0.9]`）与 `hypothalamusAdh.circadianPeakHour = 3.0`（`SRC-FORSLING-1998` 的 02:00–04:00 窗口中心），在既有目标（新双驱动或旧水量/血容量回退）上叠加 `0.5 × cos(2π × (localHour − 3) / 24)`，经既有 10 min 滞后进入下一轮肾请求（峰/谷约在本地 03:00 / 15:00）。睡眠依赖不在 ADH 腿（`SRC-KAMPERIS-2010` 年轻队列睡眠剥夺夜 AVP 不变），本腿不读 `sleep`、不读睡眠分期；缺振幅、峰相、`null`/0 或有效 `io.wallTimeMs` 时关闭，不改变口渴快缓解。
- **GFR 腿（`blood.gfrMlMin`，[`blood.ts`](../organs/human-compartments/blood/blood.ts)）：** 默认 `blood.gfrCircadianAmplitudeRelative = 0.165`（`SRC-KOOPMAN-1989` 摘要 33%/2，设计不确定区间 `[0.1, 0.35]`）与 `blood.gfrCircadianPeakHour = 3.0 h`（与 AVP 峰相对齐是 design，source null）。仅当轮初 `sleep.sleeping === true` 时在血容量比值因子之上乘 `1 − 0.165 × cos(2π × (localHour − 3) / 24)`；清醒恒为 1，与接入前逐点一致。睡眠中本地 03:00 因子 `0.835`、15:00 因子 `1.165`（余弦谷相，不是睡眠抑制目标）、23:00 / 07:00 因子 `0.9175`。因子只在 `blood` 单写者内计算一次，`kidney`（产尿请求 × gfr/100）与 `bloodCalcium` 共享同一读数；`sleep` 未加载按清醒、`sleeping` 缺失按 `false`，已加载但非对象或 `sleeping` 非 boolean 抛错使本轮不写；`io.wallTimeMs` 缺失/非有限时因子为 1（不调用 `resolveCircadianHour(undefined)`）。导入校验要求振幅为 `null` 或 `[0, 1]` 有限数、峰相为 `null` 或 `[0, 24)` 有限数，非法覆盖在就绪前拒绝且不改存档。`sleeping` 取轮初快照，本轮 sleep/wake_up 动作最早下一轮才改变因子。

`hypothalamusAdh` 基础目标现为双驱动（`design`，非实测 AVP 剂量反应）：轮初 `bodyFluid` 提供 `plasmaOsmolalityMOsmKg` 时，`target = clamp(1 + max(0, Posm − osmoticThresholdMOsmKg) × osmoticSlopeRelativePerMOsmKg + max(0, (1 − plasmaVolumeMl / referencePlasmaVolumeMl) − plasmaVolumeThresholdFraction) × volumePlasmaGainRelative + circadianOffset, relativeMinimum, relativeMaximum)`（默认阈值 284.3 mOsm/kg、斜率 0.15、容量阈值 0.08、容量增益 2、参考血浆容量 2500 mL 按体重缩放；容量项按裁决后的 `max(0, (1 − PV/参考PV) − 阈值)` 口径）；不再读 `waterDeficit` 或 `blood`，`plasmaOsmolalityMOsmKg` 存在但非法或 `plasmaVolumeMl` 非法时抛错不写。旧清单/旧 stub 无 `plasmaOsmolalityMOsmKg` 时保留旧 `1 + deficitGain × waterDeficit + volumeGain × (1 − blood.bloodVolumeMl / 5000)` 回退；缺失/非有限 `waterDeficit` 按 0，`blood` 未加载时容量项为 0，已加载但字段非法时抛错。`hypothalamusThirst` 同步改为双驱动（`thirst = clamp(baselineMm + 5.4 × max(0, Posm − 285.23) + 300 × max(0, (1 − PV/2500) − 0.08), 0, 100)`，`volumeThresholdFraction = 0.08`、`volumeGainMmPerRelative = 300`、`referencePlasmaVolumeMl = 2500 mL`，`design`；阈值/斜率保留 `SRC-HUGHES-2018` 的 `prior`），旧清单回退纯水亏缺等效渗透分支；`plasmaOsmolalityMOsmKg`/`plasmaVolumeMl` 非法时抛错不写。M97 同轮另写未钳位原始加数 `osmoticComponentMm` / `volumeComponentMm`（初值 0；旧回退 `lossMl > 0` 写等效渗透项与容量 0，`lossMl <= 0` 写 0/0；仅用于 `interoception` 份额拆分，不改 `thirst` 公式）；`interoception` 轮初读一次 `thirst` 与两分量（缺失、非有限或负按 0），按份额写 `volumeThirstMm` / `osmoticThirstMm`、严格布尔 `volumeThirstMarked`、`oralThirstReliefMm = clamp(S − thirst, 0, 100)` 与 `oralThirstReliefActive`，五项初值 0/false，旧档缺字段按同值；只拆既有主观口渴并切换零数字文案，不写 ADH/体液或新增通道。新增昼夜偏置与双驱动目标相加后才经现有滞后进入下一轮肾请求，再由水账结算；不乘尿量、不从睡眠或光照切换，也不改变口渴快缓解。

旧 v3 冻结参数档保持创建时冻结值：缺键或显式 `null` 关闭对应腿、行为不变；若显式冻结非零振幅/峰相则按冻结值启用，无自动迁移老 v3 冻结参数。schemaVersion 2 旧档没有冻结参数文件，启动采用当前默认值（两条腿默认开启，清醒分支 `gfrMlMin` 不变）。新建 v3 身体在创建时冻结当前新默认值。测试中用于验证信号流向的 `0.4` / `2` 等覆盖值不是人体标准。比较条件时记录同等饮水、起止时间、实际睡眠/清醒轮数与产尿，分别报时段总量（mL）和该总量除以时长的平均速率（mL/h）；没有依据将白天或夜间尿量设为固定比，也不把设计代理当人体验证（G5 年龄/性别/时型、G6 体位、G7 RAAS/钠/渗透性利尿/尿渗边界见各器官 README）。

### 食管与结肠薄切片（当前模块）

**共用摄入契约。** `eat` / `drink` 均要求有限且大于 0 的 `volumeMl`。`durationMin`、`carbohydrateG`、`fatG` 给出时均须有限非负。`eat` 要求有限非负的 `energyKcal` 和 `liquid` / `solid` / `mixed` 餐型。`drink` 的 `energyKcal` 缺省为 0，提供时须有限非负；`fatG` 缺省表示未知。原始动作入队后，四个摄入消费者会整条忽略非法载荷，回执仍按轮次提交结果结算。完整 `body_act` 载荷在入队前按共用规则校验。

`esophagus`（`esophagus/esophagus.ts`）只处理 `eat` / `drink`：本轮合法动作的体积累加成食团，`transitMin` 从 0.2 min 递减，食团在转运到 0 后清零；`chokingMm = clamp(50 × max(0, bolusVolumeMl / 250 − 1), 0, 100)`。它不声明 `transfer`，不改变胃的摄入时刻，也不写其他部位。`interoception.discomfort` 以第七路软读 `esophagus.chokingMm`；未加载时按 0。

`colon` 接收 `smallIntestine.waterVolumeMl → colon.residueWaterMl`。轮初残渣水的基准回收量为 `startResidue × (1 − exp(−0.01 × dtMin))`，实际回收量经 `colon.reclaimedWaterMl → bodyFluid.waterVolumeMl` 回流。非排便轮按 `0.01 g/min` 形成粪便。便意的粪量项为 `100 × stoolG / 200`，叠加腹冷反应后限制在 0–100，供 `interoception` 读取。`colon` 是小肠必需的转移目标。

`colon` 只读取轮初腹部冷感 `thermoregulation.regionalThermal.abdomen.coldMm`。持续受冷会积累 `coldStimulusMm`，回暖后逐渐消退。个体参数 `colon.coldSensitivity` 控制反应强弱。便意、腹部不适和水回收抑制走可调 `design` 假设，乳糖发酵另算；手部冷压和冷饮研究只作间接参考。见[结肠模型与参数](../organs/human-organs/colon/README.md)。

执行 `body_act({type:"defecate"})` 时，轮初粪量记入 `defecatedG` 并清零。先回收、再从同一轮初水池的余额按便性带走 `defecatedWaterMl`，累计在 `defecatedWaterTotalMl`；这是离体水量，回收是内部回流。同轮小肠转入的水下一轮才可用。`body_state({focus:"bowel"})` 区分腹部不适、便意和刚排出的稀便。

### 碳水与葡萄糖的 transfer 配对（当前模块）

`drink` / `eat` 可携带可选 `carbohydrateG`：单位克，表示可消化葡萄糖当量碳水；缺省为 0，负数、非有限数或非数字使整条摄入无效。它不从体积或能量反推。碳水/糖质量用九笔 `io.transfer` 配对，两端均为 `g` / `absolute`：

```text
stomach.carbohydrateG                 → smallIntestine.carbohydrateG
smallIntestine.carbohydrateG          → glucose.glucoseMassG
liver.glycogenG                       → glucose.glucoseMassG
kidneyGluconeogenesis.glucoseOutputG  → glucose.glucoseMassG
glucose.glucoseMassG                  → kidneyGlucose.excretedGlucoseG
glucose.glucoseMassG                  → liver.storageG
glucose.glucoseMassG                  → muscleGlucose.uptakeG
muscleGlucose.uptakeG                 → muscleHead.uptakeG
muscleGlucose.uptakeG                 → muscleTrunk.uptakeG
muscleGlucose.uptakeG                 → muscleLimbs.uptakeG
```

缺区域变体只声明存在的区域出口（如 `glucose-uptake.no-limbs.ts` 只声明头和躯干）。transfer 图按来源 → 目标列出；Gateway 按 transfer 对键逐笔结算（`gateway/operations.js:206`），与脚本调用顺序无关。`glucose` 的三个出口等价于肾糖 → 肝储存 → 肌肉的目标名顺序；`liver` 与 `kidneyGluconeogenesis` 的产糖/释放是另外两笔转入，按 transfer 对键排序并增加本轮结束后的池质量。`glucose` 的 write 值 `W = M_after` 只扣自身基础消耗与超基线残余清除，不含三笔转出；Gateway 在 write 之后按 transfer 逐笔扣减，余额不足时后结算者被钳位，不会产生负质量。

- 胃复用既有固/非固餐排空比例，并受 `duodenum.nutrientExposure` 反馈抑制（`inhibition = 1 − 0.5 × clamp(exposure, 0, 1)`）。写回的总碳水包含本轮新摄入，Gateway 再从总量扣本轮转出；`solidCarbohydrateG` 是总量子集，胃脚本必须预先写成扣除本轮固餐排空后的值，不能再由 transfer 扣一次。
- 小肠只吸收轮初碳水，按 `design` 半时 20 min 与反馈因子 `carbFactor = max(0, 1 + 0 × (I − 1) − 0.2 × (G / 90 − 1))`（高血糖降低梯度负反馈）计算；水吸收按 `waterFactor = max(0, 1 + 0.1 × clamp(waterDeficit, 0, 1))` 计算，且离开通量按 95% 吸收 / 5% 残渣分流：`residueWaterMl = min(waterVolumeMl − absorbedWaterMl, absorbedWaterMl × f / (1 − f))`（`f = 0.05`），随 `dtMin` 自然缩放而不复利抽水。胃同轮转入的碳水下一轮才吸收。
- `glucose` 是可及池隔室，不是解剖器官。固定参数 75 kg、`1.88 dL/kg`、90 mg/dL、60 min 残余清除半时与 `basalConsumptionGPerMin = 0.12 g/min`（脑/红细胞等非胰岛素依赖基础消耗）均为 `design`；分布体积以 `SRC-DALLAMAN-2007` 作定义与量级锚点。
- 葡萄糖浓度按轮初质量计算，小肠 transfer 在 write 后到账：默认摄入第 1 轮入胃、第 2 轮胃排入小肠、第 3 轮首次吸收、第 4 轮首次看到浓度读数上升。`disposedGlucoseG` 合计基础利用 `basalDisposedG = min(M_start, 0.12 × dtMin × clamp(C_start / 50, 0, 1))` 与超基线残余清除 `excessDisposedG = E × (1 − 2^(−dtMin / 60))`；空腹 90 mg/dL 稳态时，0.12 g/min 基础消耗与静息肝释放（0.096 g/min）+ 肾糖异生（0.024 g/min）精确平衡。低于基线时血糖池不自行生糖，回升由 `liver` 与 `kidneyGluconeogenesis` 的真实转移决定（见下节）。
- `pancreasEndocrine.insulinPmolL` 现采用物理浓度单位（`pmol/L`，基线 `60 pmol/L`，上限 `900 pmol/L`），与 `glucagonRelative`（基线 `1`）共同调节外周代谢。`glucose` 不再读取胰岛素，只算基础利用与自身超基线残余清除 `D`，并写出 `excessMassG = max(0, M_start − B)`。消费者通过归一化相对量 `I = insulinPmolL / 60` 计算请求：肌肉 `request = 0.5 × E/(E + 20) × max(0, 1 + 1.0 × (I − 1)) × dtMin + exerciseUptakeG`（活动时另加 `0.15 × intensity × dtMin × clamp(G / 90, 0, 1.5)`）；肝 `request = min(0.2 × E/(E + 15) × max(0, 1 + 0.5 × (I − 1)) × dtMin, max(0, glycogenCapacityG − (glycogenG + storageG)))`。`insulin` 采用 Michaelis–Menten 饱和清除（`Vmax = 274`、`Km = 3890`、`glucoseGain = 0.085`），详细动力学见 [`pancreas`](../organs/human-organs/pancreas/README.md)。
- 胰腺餐后升高与 `glucagonRelative` 反向调控时序不变：`glucagonRelative` 在血糖低于低血糖阈值（`68 mg/dL`）时另叠加反调节增益（`0.06 / (mg/dL)`），上限钳位 5、半时 10 min 趋近；消费者仍是 `liver` 与 `kidneyGluconeogenesis`。无胰腺时按基线 `I = 1`、`H = 1` 计算。
- `kidneyGlucose` 只在跨阈后产生质量请求：`requestG = max(0, C × 1.88 − 339) × 0.0005 × 75 × dtMin / 1000`。跨阈后的下一轮写请求，再下一轮由 `glucose` 先算 `M_after`、按 transfer 对键先结算肾糖 `X = min(max(0, R), M_after)`，再结算肝与肌请求。请求不是实际排泄，肾糖只记 g，不换算尿水。
- `glucose` 读轮初 `liver.storageRequestG` 与 `muscleGlucose.uptakeRequestG`，先 write `W = M_after`、`disposedGlucoseG = D`、`excessMassG = E`；脚本按 `L_cap = max(0, liver.glycogenCapacityG − liver.glycogenG − liver.storageG)`、`L_paid = min(storageRequestG, L_cap, M_after − X)`、`U_paid = min(uptakeRequestG, M_after − X − L_paid)` 封顶。肝容量不足的未付克数留在余额中，后结算的肌肉仍可使用；旧档超大未决请求不会把肝推过容量。Gateway 把 transfer 逐笔应用（`gateway/operations.js:206`）：肾糖 `X`、肝储存 `L_paid`、肌摄糖 `U_paid`。余额不足时后结算者被钳位，质量守恒仍逐轮成立；总轨迹是涌现结果，不再与旧模型逐位一致。`muscleGlucose` 到账的 `uptakeG` 在下一轮由聚合器按区域份额转给 `muscleHead` / `muscleTrunk` / `muscleLimbs` 的 `uptakeG`，区域再下一轮入账各自的 `glycogenG`（初值合计 300 g：15 / 135 / 150 g），并按轮初 `physicalActivity` 以各自份额消耗（`0.5 × regionShare × intensity × dtMin`，三区合计 0.5 g/min）；`liver` 在到账后的下一轮把 `storageG` 并入 `glycogenG`，并按平滑比例 + 低血糖/胰高血糖素/皮质醇释放。`exercise` / `sex` 第 1 轮写活动，第 2 轮区域开始消耗；糖原不足时消耗钳到各区域可用量，`glycogenConsumedG` 记实际值。
- 外源碳水质量账在外源摄入之外，包含内源基础消耗、肝糖原净变化与在途储存，以及肾糖异生累计产糖（内源输入项，移到等式左侧或从 `disposedGlucoseG` 中扣除）；不能重复累计请求或在途/已入账糖原，`liver.outputG` 是内部转移记录、不另加：

  ```text
  累计摄入碳水 + 累计 kidneyGluconeogenesis.glucoseOutputG
  = stomach.carbohydrateG
  + Σ stomach.mealQueue.remainingCarbohydrateG
  + smallIntestine.carbohydrateG
  + (glucose.glucoseMassG − B)
  + 累计 disposedGlucoseG
  + 累计 kidneyGlucose.excretedGlucoseG
  + Σ 区域 glycogenG
  + Σ 区域 uptakeG
  + muscleGlucose.uptakeG
  + 累计 Σ 区域 glycogenConsumedG
  + (liver.glycogenG − liver.initialGlycogenG)
  + liver.storageG
  ```

  水账不含糖项。
- 旧档胃/小肠碳水按 0，新 `glucose` 补 `12.69 g / 90 mg/dL / 0 g`，`excessMassG` 首轮由轮初质量现算，胰腺补 `insulinPmolL = 60` 与 `glucagonRelative = 1`，不承诺保留旧 `insulinRelative` 偏差；肾糖请求/实际通量补 0，`muscleGlucose` 补 `uptakeRequestG = 0`、`uptakeG = 0`，三个区域补 `uptakeG = 0`、`glycogenG = 15 / 135 / 150`、`glycogenConsumedG = 0`；旧档只有 `muscleGlucose.glycogenG` 时，各区域第一轮按存在区域份额迁移：默认种子状态用迁移份额取代 300 g 份额初值，已有真实存档状态则并入存量；聚合器第一次 write 后旧总量不再保留，后续不会重复迁移。`liver` 补 `storageRequestG = 0`、`glycogenG = 80`、`storageG = 0`、`glycogenCapacityG = 100`、`outputG = 0`，不反推历史；重启保留已提交的请求与在途 `uptakeG` / `storageG`，各部位下一轮只处理一次，容量每轮由 `liver` 按参数重写为 100。
- 肝糖原（含 100 g 容量）、肾糖异生、胰高血糖素与各部位自主摄糖请求已由当前清单接入；胰高血糖素绝对浓度、肝糖异生、脂肪组织分区、肌糖原容量与静息周转仍未实现。M2 薄切片已含骨骼肌摄糖、分区肌糖原与肾糖异生。公式、质量账和证据边界见[碳水—血糖薄切片设计](./superpowers/specs/2026-11-22-carbohydrate-glucose-design.md)、[胰腺设计](./superpowers/specs/2026-11-22-pancreas-insulin-design.md)、[肾糖设计](./superpowers/specs/2026-11-23-renal-glucose-design.md)、[骨骼肌摄糖设计](./superpowers/specs/2026-11-23-muscle-glucose-uptake-design.md)、[肝糖原设计](./superpowers/specs/2026-11-23-liver-glycogen-design.md)、[各部位自主摄糖设计](./superpowers/specs/2026-11-24-tissue-uptake-design.md)与[肾糖异生设计](./superpowers/specs/2026-11-24-renal-gluconeogenesis-design.md)。

### 血糖双向自调节：自主摄糖、肝糖原、肾糖异生与胰高血糖素（当前模块）

血糖自调节现在由两条自主链组成：高血糖侧各摄糖部位按自己的参数写请求、`glucose` 按“肾 → 肝 → 肌”结算；空腹与低血糖侧由 `liver` 与 `kidneyGluconeogenesis` 按平滑比例 + 餐后抑制同时向 `glucose.glucoseMassG` 产糖，平衡 `glucose.basalConsumptionGPerMin = 0.12 g/min` 的基础耗糖。各部位只读轮初快照，不做同轮迭代；总清除轨迹是各部位响应的涌现结果。

| 部位 / 脚本 | 写什么 | 读什么 | 消费者 |
| --- | --- | --- | --- |
| `pancreasEndocrine` / `pancreas/insulin.ts` | `insulinPmolL`、`glucagonRelative` | 轮初 `glucose.concentrationMgDl`、自身两个字段、`io.dt` | `muscleGlucose` 与 `liver` 读胰岛素（`insulinPmolL / 60`）；`liver` 与 `kidneyGluconeogenesis` 读胰高血糖素 |
| `liver` / `liver/glycogen.ts` | `storageRequestG`、`glycogenG`、`storageG`、`glycogenCapacityG`、`outputG` | 自身轮初状态；轮初 `glucose.excessMassG`、`pancreasEndocrine.insulinPmolL`、`glucose.concentrationMgDl`（未加载按 90）、`pancreasEndocrine.glucagonRelative`（未加载按 1）、`adrenal.cortisolNmolL`（除以 180 归一化，未加载按 180）、`autonomic.sympatheticMm`；`io.dt` | `glucose` 读 `storageRequestG` 与轮初 `glycogenCapacityG` / `glycogenG` / `storageG` 并结算；`liver` 自己发起释放 |
| `kidneyGluconeogenesis` / `kidney/gluconeogenesis.ts` | `glucoseOutputG` | 轮初 `glucose.concentrationMgDl`（未加载按 90）、`pancreasEndocrine.glucagonRelative`（未加载按 1）；`io.dt` | `kidneyGluconeogenesis` 当轮 transfer 到 `glucose.glucoseMassG` |
| `muscleGlucose` / `skeletal-muscle/glucose-uptake.ts` | `uptakeRequestG`、`uptakeG` | 自身轮初状态；轮初 `glucose.excessMassG`、`glucose.concentrationMgDl`、`pancreasEndocrine.insulinPmolL`、`physicalActivity`、各区域是否存在；`io.dt` | `glucose` 读 `uptakeRequestG` 并结算；聚合器把 `uptakeG` 按份额转给区域 |
| `muscleHead` / `muscleTrunk` / `muscleLimbs` / `regions/*.ts` | `uptakeG`、`glycogenG`、`glycogenConsumedG` | 自身轮初状态；`muscleGlucose.glycogenG`（仅旧档迁移）、`physicalActivity`；`io.dt` | 区域自己入账与消耗；`body_state` 读出 |

**储存请求。** 设 `E = max(0, glucose.excessMassG)`、`I = insulinPmolL / 60`：

```text
pendingStorageRequestG = max(0, prev.storageRequestG)
freeCapacity = max(0, glycogenCapacityG − (prev.glycogenG + prev.storageG) − pendingStorageRequestG)
storageRequestG = min(
  maxUptakeRateGPerMin × (E / (E + halfMaxExcessG)) × max(0, 1 + 0.5 × (I − 1)) × dtMin,
  freeCapacity
)
```

`liver` 自己把请求钳到剩余容量：肝满时 `storageRequestG = 0`，未请求部分留在血糖池，不进入 `disposedGlucoseG`。`prev.storageRequestG` 是上一轮写出、同一轮由 `glucose` 结算的未决请求，尚未进入 `glycogenG + storageG`，所以要从可请求空间预留；否则连续两轮请求会同时到账并越过容量。`glucose` 下一轮按请求与余额结算，实际支付经 transfer 进入 `liver.storageG`，再下一轮并入 `glycogenG`。源池不足时实付小于请求，下一轮预留只按新请求计算，容量按实付自动释放；旧档已高于容量时不截断存量，只让新请求为 0。肌肉静息胰岛素项用同一形式，参数为 `maxUptakeRateGPerMin = 0.5`、`halfMaxExcessG = 20`、`insulinSensitivity = 1.0`，并在运动时额外叠加收缩非胰岛素依赖摄糖 `exerciseUptakeRateGPerMin (0.15) × clamp(intensity, 0, 1) × dtMin × clamp(G / 90, 0, 1.5)`；实际到账进入 `muscleGlucose.uptakeG` 后，下一轮聚合器按 0.05 / 0.45 / 0.50 份额转给三个区域（缺区域变体按剩余份额归一），区域再下一轮入账，初值合计 300 g（15 / 135 / 150 g），运动消耗按区域份额分摊（`0.5 × regionShare × intensity × dtMin`，三区合计 0.5 g/min）。肝参数为 `maxUptakeRateGPerMin = 0.2`、`halfMaxExcessG = 15`、`insulinSensitivity = 0.5`，全部 `design`、`source: null`。

**释放与肾糖异生。** 设 `G` 为轮初血糖、`H` 为轮初 `glucagonRelative`、`C` 为轮初 `adrenal.cortisolNmolL / 180`（未加载按 1）、`stored = max(0, prev.glycogenG + prev.storageG)`：

```text
suppression = 1 / (1 + max(0, G − 90) / 30)
liverRate = clamp((0.096 × suppression + 0.015 × max(0, 90 − G) + 0.15 × max(0, H − 1)) × max(0, C), 0, 1)
liverRelease = min(liverRate × dtMin, stored)
transfer liver.glycogenG → glucose.glucoseMassG: liverRelease（liverRelease > 0）

renalRate = clamp(0.024 × suppression + 0.005 × max(0, 90 − G) + 0.05 × max(0, H − 1), 0, 0.5)
renalOutput = min(renalRate × dtMin, 0.6)
transfer kidneyGluconeogenesis.glucoseOutputG → glucose.glucoseMassG: renalOutput（renalOutput > 0）
```

在 90 mg/dL、`H = 1`、`C = 1` 空腹静息基线下，肝释放 `0.096 g/min` + 肾糖异生 `0.024 g/min` = `0.120 g/min`，与 `glucose.basalConsumptionGPerMin = 0.12 g/min` 精确平衡（稳态血糖 90.0 mg/dL）；肝糖原耗尽后由肾糖异生平滑接管，单次运行观察到 24 h 平台约 74.0 mg/dL（无阶跃锯齿）。测试并不逐点断言 74.0：它逐轮断言血糖 `[60, 95] mg/dL` 且 `<= 105`，第 360 轮（6 h）另断言 `[85, 95] mg/dL` 与 `liver.glycogenG < 80`；这些不是人体测量或独立验证。`liver.outputG` 只是本轮释放记录，不进质量账；`kidneyGluconeogenesis.glucoseOutputG` 在 write 时写入本轮产量、经 transfer 转出后回合末归 0。只有肝与肾糖异生向血液产糖，肌肉没有释放路径。

**时序。** 高血糖侧：第 N 轮 `glucose` 写出高浓度与 `excessMassG`；第 N+1 轮胰腺读到高浓度、写出升高的 `insulinPmolL`，同轮聚合器与肝仍读第 N 轮的 `excessMassG` 与信号，写出首批请求；第 N+2 轮 `glucose` 结算首批请求，实际支付到账；第 N+3 轮聚合器把 `muscleGlucose.uptakeG` 分给区域，肝把 `storageG` 并入 `glycogenG`；第 N+4 轮区域把到账量并入 `glycogenG`，同时按第 N+2 轮升高的信号写下一批请求。低血糖侧：`glucose` 写出低浓度后，`liver` 与 `kidneyGluconeogenesis` 下一轮平滑增加输出；有胰腺时再下一轮读到升高的 `glucagonRelative` 并进一步放大。释放/产糖轮的 `glucose` 浓度仍按轮初质量计算，提交后 `glucoseMassG` 已回升，再下一轮浓度才上升。

**旧档与重启。** 旧档缺 `liver` 时补 `storageRequestG = 0`、`glycogenG = 80`、`storageG = 0`、`glycogenCapacityG = 100`、`outputG = 0`；缺 `kidneyGluconeogenesis` 时补 `glucoseOutputG = 0`；缺 `muscleGlucose` 时补 `uptakeRequestG = 0`、`uptakeG = 0`，缺区域时补 `uptakeG = 0`、`glycogenG = 15 / 135 / 150`、`glycogenConsumedG = 0`；旧档只有 `muscleGlucose.glycogenG` 时，各区域第一轮按存在区域份额迁移：默认种子状态用迁移份额取代 300 g 份额初值，已有真实状态则并入存量；聚合器第一次 write 后旧总量不再保留，后续不会重复迁移；若旧实现已经完成迁移并删除 `muscleGlucose.glycogenG`，新代码无法识别或自动回改，唯一可靠纠正是从迁移前备份恢复；这里不声称已验证存在这种真实存档。在途 `uptakeG` 仍由聚合器正常分配。`glucose` 旧档的 `excessMassG` 由首轮轮初质量现算；`pancreasEndocrine` 旧档补 `insulinPmolL = 60` 与 `glucagonRelative = 1`，不承诺保留旧 `insulinRelative` 偏差，不反推历史。含 `glucose` 的旧清单必须补上 `liver`、`kidneyGluconeogenesis`、`muscleGlucose` 与三个区域（或对应缺区域变体），否则启动时报 transfer 配对错误。重启保留已提交请求、存量与在途 `storageG` / `uptakeG`，下一轮只处理一次；容量每轮由 `liver` 按参数重写为 100；`outputG` 不参与释放计算。

**清单与参数。** 现行清单与硬 transfer 闭包数量见 §2。`glucose.residualDisposalHalfTimeMin = 60` 与 `glucose.basalConsumptionGPerMin = 0.12` 在 `glucose.parameters.json`；肌肉与肝参数在 `glucose-uptake.parameters.json` 与 `glycogen.parameters.json`；肾糖异生在 `kidney/gluconeogenesis.parameters.json`；`pancreasEndocrine.*`（12 项）在 `pancreas/insulin.parameters.json`，全为 `design`（其中 `insulin.incretinGain` 挂 `SRC-BAGGER-2011`，其余 `source: null`）。

**当前实现。** 上述脚本、参数、字段、transfer 配对、旧档补齐、缺区域变体和清单计数已实现；模块契约测试在 `test/organs.liver.test.mjs`、`test/organs.renal-gluconeogenesis.test.mjs`、`test/organs.muscle-glucose.test.mjs`、`test/organs.muscle-regions.test.mjs` 与 `test/organs.glucose.test.mjs`，真实 Gateway 账本测试在 `test/organs.liver-gateway.test.mjs`、`test/organs.renal-gluconeogenesis-gateway.test.mjs`、`test/organs.glucose-gateway.test.mjs`、`test/organs.tissue-uptake-gateway.test.mjs`、`test/organs.muscle-regions-gateway.test.mjs` 与 24 小时空腹体温/血糖代理回归测试 `test/organs.steady-state-24h.test.mjs`。这些测试都是离线的，不是实机验收。

**未建模。** 不建胰高血糖素绝对浓度、分泌率、C-peptide、两室激素动力学、α/β 细胞相互抑制、受体或胞内信号；不建肝糖异生、肾糖异生底物池（乳酸/氨基酸/甘油）、酶促糖原合成/分解、Cori 循环、脂肪组织分区与脂肪摄糖、肌糖原容量、静息肌糖原周转、酮症、尿素循环、肝血流；也不建胆汁生成/排泄、解毒、蛋白合成、脂肪代谢或其他肝功能。容量固定为 100 g，不随年龄、体重、进食状态、激素或肝体积变化，不建容量反馈或超容量存量对释放的抑制。

**后续项（计划）。** 脂肪组织按同一请求—结算接口接入；骨髓造血与胸腺/脾/淋巴免疫搁置（难做出效果）；胆囊不做（无脂肪消化链消费者）。这些都不是当前实现。

**未验证。** 没有肝糖原/肾糖异生实测、容量实测、独立血糖曲线、激素浓度、正常餐后曲线复现、真实 DSH 会话或临床验证；肝/肾/肌/血糖新参数全部是 `design`、`source: null`。不能称 `validated` 或个体预测。设计见[肝糖原与胰高血糖素设计](./superpowers/specs/2026-11-23-liver-glycogen-design.md)、[各部位自主摄糖设计](./superpowers/specs/2026-11-24-tissue-uptake-design.md)与[肾糖异生设计](./superpowers/specs/2026-11-24-renal-gluconeogenesis-design.md)，部位契约见[肝 README](../organs/human-organs/liver/README.md)、[肾 README](../organs/human-organs/kidney/README.md)、[骨骼肌 README](../organs/human-organs/skeletal-muscle/README.md)与[胰腺 README](../organs/human-organs/pancreas/README.md)。

### 活动相关失水：皮肤出汗与呼吸（当前模块）

`body_act` 的 `exercise` 只需要 `0 < intensity <= 1` 与 `durationMin > 0`，并支持可选 `exerciseKind`（`aerobic` / `resistance` / `mixed` / `unspecified`，缺省记 `unspecified`，不臆测类型；非法值使 `exercise` 动作非法，工具/翻译层仅允许 `exercise` 携带，翻译 schema 与提示词同步暴露该字段；`sex` 的 `exerciseKind` 在工具/翻译层被拒绝或清洗，`heartbeat` 忽略该字段并把 `activityKind` 记为 `sex`）；`sex`（受 `nsfwSexual` 门控）除必填 `intensity`（感官刺激强度）与 `durationMin` 外，还支持可选 `exertion`（`0 <= exertion <= 1`，代表全身骨骼肌体力负荷；结构化直传缺省时兼容沿用 `intensity`，翻译官会按单人躺卧轻抚 `0–0.08`、主动伴侣性交 `0.30–0.65` 解耦填写）。`physicalActivity` 先按 `io.dt` 递减活动剩余时间，再处理本轮 `io.actions`：遇到 `stop_exercise`、`sleep` 或未传入 `continueStimulation: true` 的释放型 `orgasm`（仅当存在配对性活动上下文且后面无新 `exercise`/`sex` 时）会将剩余时间、强度与 `activityKind` 清零/清 `null`；遇到合法 `exercise` / `sex`（且 `exertion > 0`）则替换剩余时间与强度并写入 `activityKind`（`exercise` 取 `exerciseKind ?? 'unspecified'`，`sex` 记 `sex`，`exertion = 0` 时清 `null`），非法动作不覆盖已有有效状态。三项字段都是轮末 `absolute` 状态，`activityKind` 初值与旧档缺失/未知值均为 `null`，不反推旧动作类型；`muscleCondition` 等下游只按轮初快照读取。

`skin` 与 `lungs` 读取同一份轮初活动快照，写下一轮请求：

- 皮肤：默认 25°C 时 `exerciseRate = (R > 0 && I > 0) ? 0.6 × weightScale × I × max(0, 1 + 0.04 × (T_amb − 25)) : 0`；非运动静息态相对动态设定点增加 `interthresholdOffsetC = 0.25 °C` 阈间死区（夜间 `setpointC < 37 °C` 时展宽为 `0.45 °C`），运动态沿用 `max(37, setpointC)`，叠加 `thermalRate = heatGain × weightScale × max(0, coreTemperatureC − thermalThresholdC)`，总速率按体重缩放上限（75 kg 为 `15 mL/min`）钳位后乘 `dtMin`。同轮另写汗钠/汗钾浓度读数：`sweatSodiumMmolPerL = clamp(44 × (1 − 0.2 × (adrenal.aldosteroneRelative − 1)), 10, 90)`、`sweatPotassiumMmolPerL = 5`（`adrenal` 缺失按 1；字段非法抛错不写），供 `bodyFluid` 下一轮按实际汗量同轮扣电解质。
- 肺：剩余活动时间大于 0 时 `0.3 × weightScale × intensity × dtMin`，否则为 0；只表示运动相关呼吸失水，不含静息呼吸；肺出口只失水不带电解质（`bodyFluid` 出口目录中 `sodium/potassium: none`）。
- `dtMin = io.dt / 60`。活动剩余时间为 0 或部位未加载时活动项为 0；部位已加载但字段缺失、非有限、负数或 intensity>1 时抛错。

十一个皮肤参数（原 6 项含 `skin.interthresholdOffsetC = 0.25`、`skin.nocturnalDeadbandOffsetC = 0.45` 两项 `design` 工程占位，均 `source: null`；新增 5 项为 `skin.sweat.referenceSodiumMmolPerL = 44`、`potassiumMmolPerL = 5`、`sodiumMinMmolPerL = 10`、`sodiumMaxMmolPerL = 90`、`aldosteroneSodiumSensitivity = 0.2`，全部 `design`、方向笔记只作中央锚点/范围/方向背景）和肺的 `lungs.respiratoryWaterLoss.exerciseReferenceRateMlPerMin = 0.3`（`mL/min`）均标为 `design`；`lungsVentilation` 新增 Hey Plot 潮气量先招募后升频与静息 `+0.8 °C` / 运动 `0.35` 分离热致喘息机制（全部 `design`，参考 `SRC-HEY-1966`、`SRC-NEDER-2003`、`SRC-LOE-2014`、`SRC-TSUJI-2012`）。`hypothalamusThirst` 水合稳态基线已归 `0 mm`，优先按轮初 `bodyFluid.plasmaOsmolalityMOsmKg` 与 `plasmaVolumeMl` 双驱动（`5.4 mm/(mOsm/kg)` 斜率与 `285.23 mOsm/kg` 阈值保留 `SRC-HUGHES-2018` 的 `prior`；`volumeThresholdFraction = 0.08`、`volumeGainMmPerRelative = 300`、`referencePlasmaVolumeMl = 2500 mL` 为 `design`，D3 容量项按 `max(0, (1 − PV/参考PV) − 阈值)`），旧清单回退纯水亏缺等效渗透压分支（`osmoticPoolReferenceMl = 30000` 与基线起点标 `design`）。`interoception.sweatDampMm` 改为按 `referenceEvapRateMlMin = 4.5 mL/min`（按体重缩放）折算 Gagge 皮肤湿润度稳态平衡并与 `halfTimeMin = 5 min`（工程占位 `design`）平滑弛豫，消除停动后累加过冲。

体液对同一份轮初水按肾 → 肺 → 汗依次分配（顺序是 `policy`，不是人体优先级证据）：

```text
U_kidney = clamp(kidney.urineProductionRequestMl, 0, W_start)
U_lung   = clamp(lungs.respiratoryWaterLossRequestMl, 0, max(0, W_start − U_kidney))
U_sweat  = clamp(skin.sweatRequestMl, 0, max(0, W_start − U_kidney − U_lung))
```

`bodyFluid` write 轮初水后，分别向 `bladder.volumeMl`、`lungs.respiratoryWaterLossMl` 和 `skin.sweatVolumeMl` transfer；三路合计不超过 `W_start`，小肠同轮流入不能支付本轮出口。肺和皮肤的实际通量每轮 write 先归 0，只由 `transferIn` 增加；请求字段不是实际失水。同一轮 `bodyFluid` 按上述出口顺序从钠钾池扣减电解质（汗液按 `skin.sweatSodiumMmolPerL` / `sweatPotassiumMmolPerL` 与实付水量折算；肺路为 `none`；不足截断不改水量），并写入 `sweatSodiumMmol` / `sweatPotassiumMmol` 等实际损失通量；`eat`/`drink` 的钠记录摄入与固定钾维持量也在同一轮入池。

默认时序固定为：第 1 轮活动进入 `physicalActivity`，第 2 轮皮肤与肺同时写请求，第 3 轮首次实际转移。25°C、intensity=1、durationMin=30 时，两路请求都在第 2–31 轮出现，结算在第 3–32 轮完成，累计汗液 18 mL、运动相关呼吸失水 9 mL。水账为

```text
胃水 + 队列水 + 小肠水 + 结肠残渣水 + (体液水 − 初始体液水) + 膀胱尿 + 累计 voidedMl
  + 累计 skin.sweatVolumeMl + 累计 lungs.respiratoryWaterLossMl
  + 累计 uterus.bleedingMl + 累计 mammaryGlands.milkMl = 累计饮水
初始钠池 + 累计钠摄入 − 累计实际钠损失（尿+汗+经血+乳汁）= 当前钠池
初始钾池 + 累计钾摄入 − 累计实际钾损失（尿+汗+经血+乳汁）= 当前钾池
```

（后两项仅女性变体；水账容差 1e-6 mL，钠钾账容差 1e-6 mmol。）“结肠残渣水”是 `colon.residueWaterMl`；结肠回收是残渣水池到体液的内部回流，只在残渣水项里体现，不另加外部流入。请求不计入实际失水；无活动时原十轮轨迹与水账不变。旧档只为缺失的 `lungs` 补 `respiratoryWaterLossRequestMl` / `respiratoryWaterLossMl` 两个 0 字段，不反推历史失水；重启保留已提交状态，上一轮通量不会重复计入。口渴仍经下丘脑、体感和通知按各自轮初快照变化，不自动饮水，也不新增提醒类型。本切片只有离线模块与根清单 Gateway 测试，未做真实 DSH 会话或独立人体验证。完整设计见[活动—皮肤出汗设计](./superpowers/specs/2026-11-23-activity-sweat-design.md)与[运动相关呼吸失水设计](./superpowers/specs/2026-11-23-respiratory-water-loss-design.md)；钠钾/分室代理与双驱动细节见 [`body-water` README](../organs/human-compartments/body-water/README.md)。

### 血氧池与自动通气（当前模块）

M94 在同一对模块上增加最小 PaCO2/低氧通气闭环与酸碱读数，不新增动作、通知、`transfer`、脚本或参数文件；两者都不写其他部位，清单与硬 transfer 闭包数量不变（见 §2）。

| 部位 / 脚本 | 写什么 | 读什么 | 消费者 |
| --- | --- | --- | --- |
| `bloodOxygen` / `organs/human-compartments/blood-oxygen/oxygen.ts` | 15 个 `absolute` 字段：旧四项 `oxygenConsumptionMlMin`、`oxygenSupplyMlMin`、`spo2Percent`、`oxygenDeficit`；M89 四分量 `basalOxygenDemandMlMin`、`activityOxygenDemandMlMin`、`digestionOxygenDemandMlMin`、`basalOxygenModifier`；M94 七字段 `co2StoreMl`、`co2ProductionMlMin`、`co2EliminationMlMin`、`paco2MmHg`、`paco2DeviationMmHg`、`hco3MmolL`、`ph` | 轮初 `physicalActivity`、`duodenum.nutrientExposure`、`lungsVentilation.alveolarO2CapacityMlMin` 与 `alveolarO2MlMin`、`blood.maxOxygenDeliveryMlPerMin`、`thyroid.thyroxineRelative`、`sleep`，以及自己上一轮 `co2StoreMl`（`io.read('bloodOxygen')`） | `lungsVentilation` 读 `oxygenConsumptionMlMin`、`spo2Percent`、`paco2DeviationMmHg`；`thermoregulation` 与 `energyBalance` legacy 读 `oxygenConsumptionMlMin`，结构化静息模式（默认关闭）只读 `basalOxygenModifier` / 活动/消化分量；`blood` 读 `spo2Percent`；`interoception` 读缺口；`body_state` 读 SpO2/缺口；`paco2MmHg` / `hco3MmolL` / `ph` 目前仅供 `GET /state` / `gateway.getState()` / 场景观察，无器官模块消费者 |
| `lungsVentilation` / `organs/human-organs/lungs/ventilation.ts` | 五个 `absolute` 字段：`tidalVolumeMl`、`respiratoryRatePerMin`、`ventilationMlMin`、`alveolarO2MlMin`、`alveolarO2CapacityMlMin` | 轮初 `bloodOxygen.oxygenConsumptionMlMin`、`bloodOxygen.spo2Percent`、`bloodOxygen.paco2DeviationMmHg`、`thermoregulation`（含已发布 `feverSetpointOffsetC` 与 `lutealSetpointOffsetC`）、`sleep`、`physicalActivity`、`autonomic.sympatheticMm` | `bloodOxygen` 读 `alveolarO2CapacityMlMin`（SpO2 上限）与 `alveolarO2MlMin`（CO2 排出肺泡代理） |

```text
sleepMetabolicFactor = sleep.sleeping ? (sleepStage === 'deep' ? 0.85 : 0.9) : 1
basalOxygenModifier = (未加载 thyroid ? 1 : max(0.2, 0.6 + 0.4 × thyroxineRelative)) × sleepMetabolicFactor
basalOxygenDemandMlMin = basalMlMin × basalOxygenModifier
activityOxygenDemandMlMin = remainingExerciseMin > 0 ? activityGainMlMin × intensity : 0
digestionOxygenDemandMlMin = digestionGain × nutrientExposure × basalMlMin
demand = basalOxygenDemandMlMin + activityOxygenDemandMlMin + digestionOxygenDemandMlMin
capacity = min(lungsVentilation.alveolarO2CapacityMlMin, blood.maxOxygenDeliveryMlPerMin)（均未加载时 = demand）
supply = min(demand, capacity)
deficit = demand > 0 ? clamp((demand − supply) / demand, 0, 1) : 0
spo2Percent = baselineSpo2Percent × (1 − deficit)

proxy = 未加载 lungsVentilation ? demand : lungsVentilation.alveolarO2MlMin
dtMin = (finite non-negative io.dt ? max(0, io.dt) : 60) / 60
co2Production = respiratoryQuotient × demand
paco2Prev = max(minimumPaco2MmHg, referencePaco2MmHg + co2StorePrev / co2BufferMlPerMmHg)
co2Elimination = co2EliminationRatioAtReferencePaco2 × proxy × paco2Prev / referencePaco2MmHg
co2Store = co2StorePrev + (co2Production − co2Elimination) × dtMin            （不钳制）
paco2 = max(minimumPaco2MmHg, referencePaco2MmHg + co2Store / co2BufferMlPerMmHg)
paco2Deviation = paco2 − referencePaco2MmHg                                   （signed）
hco3 = max(1e-6, referenceHco3MmolL + hco3RespiratoryBufferGainMmolLPerMmHg × paco2Deviation)
ph = carbonicPka + log10(hco3 / (co2SolubilityMmolPerLMmHg × paco2))

minVentilation = restingVentilationMlMin × sleepFloorFactor   （深睡 0.82、浅睡/REM 0.9，sympatheticMm >= 20 时不压低）
thermalThresholdC = max(staticReferenceC, setpointC) + (exercising ? 0 : 0.8) + feverSetpointOffsetC + lutealSetpointOffsetC
pantingMlMin = (exercising ? pantingGain × 0.35 : pantingGain) × max(0, coreTemperatureC − thermalThresholdC)
sympatheticVent = exercising ? 0 : sympatheticVentilationGain × sympatheticMm
metabolicVentilation = demand × deadSpaceFactor / inspiredO2Fraction
co2Drive = co2VentilationGainMlMinPerMmHg × paco2DeviationMmHg（signed）
hypoxicDrive = hypoxicVentilationGainMlMinPerPercent × max(0, hypoxiaThresholdSpo2Percent − spo2Percent)
baselineVent = max(minVentilation, metabolicVentilation)
targetVent = baselineVent + pantingMlMin + sympatheticVent + co2Drive + hypoxicDrive
lowerVentFloor = minVentilation × lowerVentilationFloorFactor
ventilationMlMin = clamp(targetVent, lowerVentFloor, maxVentilationMlMin)
if targetVent < baselineVent:   # 低通气分支；上限截断的高需求仍走 Hey Plot
  ratio = clamp(ventilationMlMin / max(1, baselineVent), 0, 1)
  hypopneaFactor = clamp((1 + ratio) / 2, hypopneaTidalVolumeFloorFraction, 1)
  tidalVolumeMl = clamp(restingVT × hypopneaFactor × sympatheticTidalFactor,
                        restingVT × hypopneaTidalVolumeFloorFraction, maxTidalVolumeMl)
else:
  tidalVolumeMl = clamp(recruitedHeyPlotTidal(ventilationMlMin) × sympatheticTidalFactor,
                        restingVT × hypopneaTidalVolumeFloorFraction, maxTidalVolumeMl)
respiratoryRatePerMin = clamp(ventilationMlMin / tidalVolumeMl, minRatePerMin, maxRatePerMin)
alveolarO2MlMin = ventilationMlMin × inspiredO2Fraction / deadSpaceFactor
alveolarO2CapacityMlMin = maxVentilationMlMin × inspiredO2Fraction / deadSpaceFactor   （75 kg 约 2500 mL/min）
```

- **分量为代数分解。** `basalOxygenDemandMlMin + activityOxygenDemandMlMin + digestionOxygenDemandMlMin = oxygenConsumptionMlMin`（浮点容差 1e-9）；旧四项轨迹与拆分前公式逐点一致。`basalOxygenModifier` 只乘基础项一次，活动/消化不随 T4 或睡眠缩放；它不是 `mL/min`，不能加到氧耗分量上。默认初值为 `basalMlMin / 0 / 0 / 1`。
- **CO2 守恒与酸碱最小读数（M94）。** `co2StoreMl` 是唯一累计状态（相对参考存量偏移，mL，可正可负、不钳制）；`co2ProductionMlMin` 按需氧×RQ，`co2EliminationMlMin` 按肺泡通气代理×排出比×上一轮 PaCO2 比例；参考点（store=0、PaCO2=40、默认 RQ 0.8 与 ratio 0.8）产生=排出=基础需氧×0.8。`paco2MmHg`/`paco2DeviationMmHg`/`hco3MmolL`/`ph` 为读数；`ph` 用固定 pKa 6.1 与溶解度 0.03 的 Henderson–Hasselbalch（默认 ≈7.4010）。`hco3MmolL` 只是急性线性缓冲代理（`0.1 mmol/(L·mmHg)`），不建代谢性酸碱、阴离子间隙、Cl、SID/SIG、肾重吸收/排泄或慢性代偿。`co2BufferMlPerMmHg = 400` 与 60 s 步长/`co2VentilationGain = 500` 共同决定闭环主时间常数约 17 min，是设计代理，不是人体 CO2 缓冲测量。
- **化学闭环与低通气分支（M94）。** `lungsVentilation` 读取并严格校验 `bloodOxygen` 的 `spo2Percent ∈ [0, 100]` 与 signed `paco2DeviationMmHg`；`bloodOxygen` 未加载时两个驱动为 0、需氧回退 250。`co2Drive` 可负，使目标低于基线时启用低通气分支（潮气量按比值收缩到 `hypopneaTidalVolumeFloorFraction` 下限，RR 下限改为固定 `minRatePerMin = 6`）；VE 下限为静息/睡眠下限×`lowerVentilationFloorFactor`；高需求被 `maxVentilationMlMin` 截断时仍走原 Hey Plot。零化学驱动时公式与引入前逐点一致（静息、睡眠、运动、喘息与交感读数保持旧值）；活动/热喘息引起的 CO2 偏差会在后续轮次轻微调整通气（闭环瞬态/回落，报告测量范围见 `scenarios/respacid-*.json` 与 `organs/human-compartments/blood-oxygen/README.md`）。
- **参数。** `bloodOxygen` 13 项（原 4 项 + M94 9 项，全部 `design`、`source: null`）：`basalMlMin=250`、`activityGainMlMin=1000`、`digestionGain=0.1`、`baselineSpo2Percent=97`、`respiratoryQuotient=0.8`、`co2EliminationRatioAtReferencePaco2=0.8`、`referencePaco2MmHg=40`、`co2BufferMlPerMmHg=400`、`minimumPaco2MmHg=1`、`referenceHco3MmolL=24`、`hco3RespiratoryBufferGainMmolLPerMmHg=0.1`、`carbonicPka=6.1`、`co2SolubilityMmolPerLMmHg=0.03`；加载时对分母/参考量做正有限硬校验，对 RQ/排出比/HCO3 增益做非负有限硬校验。`lungsVentilation` 23 项（原 17 项 + M94 6 项，全部 `design`；4 项挂文献背景来源 `SRC-LOE-2014` / `SRC-NEDER-2003` / `SRC-TSUJI-2012`，其余 `source: null`）：新增 `co2VentilationGainMlMinPerMmHg=500`、`hypoxicVentilationGainMlMinPerPercent=450`、`hypoxiaThresholdSpo2Percent=90`、`lowerVentilationFloorFactor=0.5`、`minRatePerMin=6`、`hypopneaTidalVolumeFloorFraction=0.7`，加载时硬校验非负/区间/正数。全部不是个体血气、人体测量或临床验证；`range` 只是工程调参范围。
- **T4 缩放与睡眠。** `thyroid.thyroxineRelative` 只乘基础需氧：T4 = 1 时精确保持 `1.0×`（250 mL/min）、T4 = 0 时为 `0.6×`（150 mL/min）、T4 = 2 时为 `1.4×`（350 mL/min），下限钳位 `0.2×`；活动附加项与消化项仍按 `250` 计。未加载甲状腺时基础项保持 `250`。
- **不是耗空账本。** 每轮按轮初快照重算供需，不保存氧气质量、不累计氧债；`spo2Percent` 与 `oxygenDeficit` 只是代理读数，不是脉搏血氧仪或血气分析。
- **自动通气与触顶。** 呼吸由 `lungsVentilation` 自动调节，`actionTypes = []`；LLM 不提交呼吸、屏气或过度通气动作。SpO2 由需氧与能力上限 `min(alveolarO2CapacityMlMin, maxOxygenDeliveryMlPerMin)` 决定，避免活动首轮假性去饱和；`alveolarO2MlMin` 作为滞后读数与 CO2 排出代理。默认肺泡氧供给能力上限约为 `60000 × 0.058333 / 1.4 ≈ 2500 mL/min`；需求继续升高或循环上限更低时由 `bloodOxygen` 计算缺口。频率读数钳在 `minRatePerMin = 6` 与 `maxRatePerMin = 40` 之间，触顶后不再等于 `ventilationMlMin / tidalVolumeMl`。
- **气促与其他读数。** `interoception` 软读 `oxygenDeficit` 写 `dyspneaMm = clamp(100 × deficit, 0, 100)`；未加载、缺失或非有限按 0。它不进入 `discomfort`，`brainNotify` 不读它，也没有气促通知；本切片不把 PaCO2/pH/HCO3 接入任何症状/通知。`interoception` 另软读 `adrenal.cortisolNmolL`、`autonomic.sympatheticMm`、`pineal.melatoninRelative`、`sleep` 与 `hedonicCalmMm`（M98 将前两项拆为 `acuteStressMm` / `slowStressMm` 经最大值进入 `stressMm`；另经 `io.readPublished('feverDrive').pyrogenicDrive`、轮初 `uterus.crampMm` 与可选轮初 `colon.discomfortMm` 取最大值写 `painMm`，只供 `body_state` `pain` 焦点/all 摘要零数字文案，不进入 `discomfort`/通知），详见下文「内分泌轴与松果体」及 [`brain` README](../organs/human-organs/brain/README.md)。
- **可选部位回退与旧档。** 未加载 `bloodOxygen` 时通气按基础需氧 250 mL/min 且化学驱动 0；未加载 `lungsVentilation` 与 `blood` 时血氧池按 `supply = demand`、SpO2 保持基线，CO2 排出肺泡代理回退 `demand`；已加载但字段缺失、非有限、为负或越界（`spo2Percent ∉ [0,100]`、`alveolarO2MlMin` 非法、持久化 `co2StoreMl` 非法）时抛错，本轮不写，Gateway 原子回滚。旧档只补初值（旧四项、四分量 `250 / 0 / 0 / 1` 与 M94 七字段 `0 / 200 / 200 / 40 / 0 / 24 / ≈7.4010`），不反推历史；旧档已有 `co2StoreMl` 时保留并按存量继续守恒。根清单同时加载它们。
- `body_state` / `GET /state` 会返回 `bloodOxygen` 十五个字段与 `lungsVentilation` 五个字段；`interoception` 增加 `dyspneaMm`。本切片不建 PaO2、血红蛋白、氧合曲线/Bohr/2,3-DPG、乳酸/代谢性酸碱/阴离子间隙/Cl/SID、肾 HCO3 重吸收或慢性代偿、CO2 溶解化学、肺力学/气道阻力/解剖死腔/VQ、呼吸动作、K/水盐耦合、高原/临床/个体化，也不让 RQ/CO2 接入 `energyBalance`/脂肪氧化/体温产热或心跳/血压/自主神经（压力反射与副交感下游归其他任务）。新增来源（`SRC-WEIL-1970`、`SRC-DAHAN-1996`、`SRC-BURGESS-1984`、`SRC-XIE-2006`、`SRC-COOPER-1992`、`SRC-MADIAS-2010`、`SRC-BRUSSEE-2021`、`SRC-CIDJUAREZ-2023`）均为摘要级方向/量级背景，登记为 `design`/`source: null`，不是 `validated`。测试见 `test/organs.blood-oxygen.test.mjs`、`test/organs.blood-oxygen-gateway.test.mjs`、`test/organs.lungs-ventilation.test.mjs`、`test/organs.respacid-gateway.test.mjs`、`test/gateway.reads.test.mjs`、`test/parameters.test.mjs` 与 `scenarios/respacid-*.json`；只做离线模块/真实 Gateway 回放，未做真实 DSH 会话、独立人体数据或临床验证。

### 能量平衡与慢组织骨架（当前模块）

本切片新增 `energyBalance` 隔室，脚本 [`organs/human-compartments/energy-balance/energy-balance.ts`](../organs/human-compartments/energy-balance/energy-balance.ts) 与同目录 `energy-balance.parameters.json`、`README.md`；挂入根、女性、男性与 `human-lipid` 预设四份清单，不新增动作、`transfer` 或通知；`body_state` 仅在显式 `body` 焦点按 `slowMassChangeKg` 方向给出零数字定性文案，不进全局摘要（硬 transfer 闭包仍为根/男性 15、女性 17、脂质预设 19；`muscleCondition` 已另由 M61 作为无 transfer 的独立部位加入四份清单，并由 `energyBalance` 可选读取其 `trainingLoad`）。

| 部位 / 脚本 | 写什么（23 个 `absolute` 字段） | 读什么 | 消费者 |
| --- | --- | --- | --- |
| `energyBalance` / `energy-balance.ts` | 总账：`intakeEnergyKcal`、`estimatedIntakeEnergyKcal`、`unaccountedIntakeCount`、`expenditureEnergyKcal`、`adaptiveThermogenesisKcal`、`totalExpenditureEnergyKcal`、`netEnergyKcal`、`cumulativeEnergyBalanceKcal`、`unallocatedEnergyKcal`；结构化分量（legacy 为 `null`）：`restingEnergyKcal`、`activityEnergyKcal`、`digestionEnergyKcal`；慢组织：`slowFatMassKg`、`slowLeanMassKg`、`slowBodyMassKg`、`slowMassChangeKg`；瘦素相对代理：`leptinRelative`；脂肪氧化分解：`fatOxidationKcal`、`fatOxidationShare`、`substrateUnassignedKcal`、`fatOxidizedG`、`rqProxy`、`cumulativeFatOxidationKcal` | 本轮 `io.actions`（合法 `eat`/`drink` 经 `lib/intake.js`，`durationMin` 整餐只计一次；保留 `recordedNutrition` 的 `known`/`estimated`/`unknown`）；legacy 读轮初 `bloodOxygen.oxygenConsumptionMlMin`；结构化静息开启时只读轮初 `bloodOxygen.basalOxygenModifier`、`activityOxygenDemandMlMin`、`digestionOxygenDemandMlMin`；脂肪氧化参数组启用时另软读轮初 `physicalActivity`、`stomachGhrelin`、`pancreasEndocrine`、`adrenal`、`thyroid`、`autonomic`、可选 `muscleCondition.trainingLoad`；瘦素代理参数组启用时另读自身轮初/同轮写出的 `slowFatMassKg`（不读 `bodyComposition`）；适应性产热参数组启用时读自身轮初已提交 `slowMassChangeKg`（同轮新分配留待下一轮）；模块加载时只读 `profile.weightKg` / `profile.bodyFatPercent` | 仅本机 `GET /state` / `gateway.getState()` / 日志；`interoception` 可选轮初软读 `leptinRelative`（默认增益 0 关闭）；`body_state` 仅在显式 `body` 焦点按 `slowMassChangeKg` 方向给出零数字定性文案，不展示数值、不入全局摘要、无通知 |

- **总能量账（M51）。** 摄入按动作级解析：合法动作中 `energyKcal` 状态 `known` 与 `estimated` 计入 `intakeEnergyKcal`（`estimated` 另计入子集 `estimatedIntakeEnergyKcal`），`unknown` 只累计 `unaccountedIntakeCount`（缺 `energyKcal` 的合法 `drink` 属此类，不当 0）。legacy 默认支出 `expenditureEnergyKcal = 轮初 bloodOxygen.oxygenConsumptionMlMin × kcalPerMlOxygen(0.005) × dtMin`；默认 `adaptiveThermogenesisKcal = null`、`totalExpenditureEnergyKcal = expenditureEnergyKcal`，`netEnergyKcal = intake − totalExpenditureEnergyKcal`；`cumulativeEnergyBalanceKcal` 跨轮累加。所有上游为轮初快照，存在一轮滞后；未加载可选上游按中性处理，已加载但字段非法使整轮失败且不写入。
- **结构化静息支出（M89 一期，参数门控）。** `restingKcalPerKgFfmPerDay`、`restingKcalPerKgFatMassPerDay`、`restingInterceptKcalPerDay` 三项默认全 `unset/null` → legacy；全非 `null` 时启用，部分配置 import 期抛错（旧 v3 冻结参数文件缺这些键按 `null` → legacy，不用 `requireParameter`）。启用时不读旧总需氧，读取轮初 `bloodOxygen.basalOxygenModifier` / `activityOxygenDemandMlMin` / `digestionOxygenDemandMlMin` 与自身 `slowLeanMassKg` / `slowFatMassKg`（须已知且 ≥ 0，否则抛错不写）：`restingEnergyKcal = (restingKcalPerKgFfmPerDay × slowLeanMassKg + restingKcalPerKgFatMassPerDay × slowFatMassKg + restingInterceptKcalPerDay) × dtDay × basalOxygenModifier`；`activityEnergyKcal = activityOxygenDemandMlMin × 0.005 × dtMin`；`digestionEnergyKcal = digestionOxygenDemandMlMin × 0.005 × dtMin`；`expenditureEnergyKcal = resting + activity + digestion`。**去重：** 结构化 resting 替换（不是叠加）旧基础氧耗分量；modifier 只乘 resting 一次，活动/消化不缩放；既有 digestion 分量只计一次（现有 TEF 代理，不再另加）；`thermoregulation.metabolicHeatKcal` 与 legacy 支出同源同值，不改热账；无 EPOC/寒战项。legacy 模式三个新字段写 `null`；结构化模式一轮读取上一轮慢组织（一轮滞后），不改变 `bloodOxygen`、`thermoregulation`、通气、体液或体成分轨迹。测试覆盖见 `test/organs.energy-balance.test.mjs`、`test/organs.energy-balance-gateway.test.mjs` 与 `scenarios/energy-balance-*.json`。
- **慢组织骨架（M51，参数门控）。** `slowFatMassKg` / `slowLeanMassKg` 初值来自 `profile.weightKg` 与 `profile.bodyFatPercent`（体脂未知则四项 `slow*` 为 `null`，不反推）；仅当 8 项参数（`kcalPerKgFatMass`、`kcalPerKgLeanMass`、`fatShareOfSurplus`、`fatShareOfDeficit`、`maxFatGainKgPerDay`、`maxFatLossKgPerDay`、`maxLeanGainKgPerDay`、`maxLeanLossKgPerDay`）全部非 `null` 且初值已知时按净能量分配并按 `max*KgPerDay × dtDay` 限速与库存下限 0 更新，`unallocatedEnergyKcal = netEnergyKcal − allocatedKcal`；否则 `slow*` 保持不变、`unallocatedEnergyKcal = netEnergyKcal`。当前这 8 项全部 `unset/null`。
- **脂肪氧化分解子账（M57，参数门控）。** `fatOxidationShareBase` 为唯一开关（默认 `null` 关闭，此时其余驱动/RQ 参数必须全为 `null`，否则加载期抛错）。启用时按轮初活动强度倒 U、禁食时长、胰岛素抑制、皮质醇/交感/T4/训练负荷增益（各组全空或全非空）求和并钳到 `[0,1]`，分解 `expenditureEnergyKcal`：`fatOxidationKcal = expenditure × share`，`substrateUnassignedKcal = expenditure − fatOxidationKcal`，`fatOxidizedG` 仅在 `kcalPerKgFatMass` 非 `null` 时换算，`rqProxy` 仅在四项 Weir/RQ 参数齐全时按两底物非蛋白近似计算，`cumulativeFatOxidationKcal` 跨重启保留。当前 17 项脂肪氧化与 RQ 参数全部 `unset/null`。`unallocatedEnergyKcal`（净能量未分配）与 `substrateUnassignedKcal`（总支出未拆分）是不同量的守恒余项，不互相替代。
- **瘦素相对代理（M92 一期，参数门控）。** `leptinReferenceFatKg`（> 0）、`leptinAdiposityGain`（≥ 0）、`leptinMaxRelative`（> 0）三项默认全 `unset/null` → `leptinRelative = null`；全非 `null` 时启用，部分配置 import 期抛错（旧 v3 冻结参数文件缺这些键按 `null` 关闭，不用 `requireParameter`）。启用时仅当本轮最终写出的 `slowFatMassKg`（慢组织换算关闭时为轮初值；启用时含同轮更新）为有限且 ≥ 0，计算 `leptinRelative = clamp(1 + leptinAdiposityGain × (slowFatMassKg / leptinReferenceFatKg − 1), 0, leptinMaxRelative)`；`slowFatMassKg` 缺失、非有限或负数时写 `null`（不写 1/0 冒充；`leptinAdiposityGain = 0` 时为 `clamp(1, 0, leptinMaxRelative)`）。不读 `bodyComposition.bodyFatPercent` 或静态体组成反推，不改变总支出、净能量、慢组织、脂肪氧化分解、累计账或 `unallocatedEnergyKcal`，不写其他部位、不新增动作或通知；测试仅用显式 test-only 参数覆盖，方向证据为摘要级候选（`results_seen`，非 `validated`），三参数默认保持 `unset/null`。M76 第二阶段已以默认关闭切片落地于 `interoception`（`delayedSatietyMm` / `mealTerminationDriveMm` + 7 项 `design` 参数）与 `reward`（两项默认 0 瘦素餐食增益，见 `brain` 一节）；第三阶段适应性产热见下条，`energyToneMm` 与冷热寻求已在 `interoception` 以默认中性/默认设计参数落地（见下 `interoception` 节）；GH/IGF-1/FFA/蛋白池未建模（仅证据登记）。
- **适应性产热（M76/M96 第三阶段，参数门控）。** `adaptiveThermogenesisDownGainPerKg`（≥ 0）、`adaptiveThermogenesisUpGainPerKg`（≥ 0）、`adaptiveThermogenesisMaxDownFraction`（`[0, 1]`）、`adaptiveThermogenesisMaxUpFraction`（`[0, 1]`）四项默认全 `unset/null` → `adaptiveThermogenesisKcal = null`、`totalExpenditureEnergyKcal = expenditureEnergyKcal`；全非 `null` 时启用，部分配置 import 期抛错（旧 v3 冻结参数文件缺这些键按 `null` 关闭）。启用且轮初 `slowMassChangeKg` 为有限数字时：`fraction = clamp(upGain × max(0, Δkg) − downGain × max(0, −Δkg), −maxDown, +maxUp)`、`adaptiveThermogenesisKcal = expenditureEnergyKcal × fraction`；`totalExpenditureEnergyKcal = max(0, expenditureEnergyKcal + adaptiveThermogenesisKcal)`；`netEnergyKcal = intakeEnergyKcal − totalExpenditureEnergyKcal`，累计、慢组织分配与 `unallocatedEnergyKcal` 仍按 `netEnergyKcal`；启用但 Δkg 缺失/非有限时写 `adaptiveThermogenesisKcal = null`（不写 0 冒充）且总支出等于原始支出。Δkg 取轮初已提交 `slowMassChangeKg`（避免与同轮依赖净能量的慢组织分配成环）；脂肪氧化分解子账仍只分解原始 `expenditureEnergyKcal`，不把适应性产热当底物分配或重复扣减。不由瘦素驱动、不改慢组织分配公式、不拆 REE/TEF/NREE/EPOC/寒战/肌效率/SNS/PNS/T3，也不回写 `thermoregulation`/`profile`/`body_state`/通知或新增动作。方向证据仅摘要级候选（Leibel 1995、Heilbronn 2006、Rosenbaum & Leibel 2010），不是人体固定系数或 `validated`。
- **原子性与旧档。** 模块 import 时硬校验参数并对非法值立即失败；`energyBalance` 不在 `resetOnStart`，旧档缺该部位时由 Gateway `withDefaults` 用当前 `profile` 的 `initialState` 补齐，不反推历史；旧档已有部位缺新字段时只补 `restingEnergyKcal = activityEnergyKcal = digestionEnergyKcal = null`、`leptinRelative = null`、`adaptiveThermogenesisKcal = null` 与 `totalExpenditureEnergyKcal = 0`；旧 v3 冻结参数文件缺 M89 resting、M92 leptin 或 M76 适应性产热键时按 `null` 回退（legacy/关闭），不抛错；已提交累计值与 `slow*` 跨重启/暂停保留，修改 `profile` 不静默覆盖已存慢组织。`human-lipid` 预设的 150 g 短程 `adipose`、`lipidCirculation` 与 `lipidBile` 链不连接本隔室。
- **证据与验证边界。** 除与 `thermoregulation.metabolicFactor` 同量的 `kcalPerMlOxygen = 0.005`（`design`，固定值对应约 RQ 0.96 上端）外，其余 35 项（含结构化 resting 三参数、M92 瘦素代理三参数与 M76/M96 适应性产热四参数）均无登记人体来源，保持 `null` / `unset` / `source: null`；能量密度、分配份额、最大速率、脂肪氧化/RQ 系数、结构化静息系数与 `profile.bodyFatPercent` 均不能由体重/BMI/性别推断。测试仅以显式 test-only 参数覆盖验证公式、守恒、去重替换、FFM/FM 差异、T4/睡眠 modifier、慢组织一轮滞后、M92 瘦素代理公式/钳位/成组校验/旧 v3 缺键回退/同轮慢组织更新/非法上游原子失败、M76/M96 适应性产热双向方向/边界/总支出与净能量/未分配守恒/不拆脂肪氧化/非瘦素驱动/成组校验与旧档回退、失败回滚/重试不双计、旧档补齐（含旧 v3 冻结参数缺键）与重启；模块/真实 Gateway 离线测试见 `test/organs.energy-balance.test.mjs`、`test/organs.energy-balance-gateway.test.mjs` 与场景回放 `scenarios/energy-balance-*.json`、`scenarios/leptin-*.json`（含 M76/M96 适应性产热与 `energyTone` 信号）、`scenarios/thermal-seeking-cold-hot.json`。不是人体拟合、临床验证或 `validated`；`body_state` 不输出数字，也不新增通知或慢体重对基础代谢的回写。

### 骨骼肌条件与活动类型（`muscleCondition`，当前模块）

M61 新增独立部位 `muscleCondition`，脚本 [`organs/human-organs/skeletal-muscle/condition.ts`](../organs/human-organs/skeletal-muscle/condition.ts)、同目录 `condition.parameters.json` 与 README，挂入根、女性、男性与 `human-lipid` 预设四份清单；不新增动作、`transfer` 或通知；`body_state` 仅在显式 `condition` 焦点按 `strengthIndex`/`enduranceIndex` 相对基线与 `recoveryDebt` 给出零数字定性文案，不进全局摘要（硬 transfer 闭包不变）。同时 `physicalActivity` 新增可选 `activityKind` 字段（`aerobic` / `resistance` / `mixed` / `unspecified` / `sex` / `null`），`exercise` 动作新增可选 `exerciseKind`（前四个训练标签），翻译校验、工具 schema/描述与 `body_act` 同步；旧动作与旧存档兼容，旧档缺 `activityKind` 按 `null` 处理、不反推旧类型。M90 在 `condition.ts` 新增可选参数 `recoveryDebtAdaptationPenalty`，并在 `interoception.ts` 增加可选轮初软读 `muscleCondition.enduranceIndex` / `recoveryDebt`，用于默认关闭的急性疲劳加荷/半时门控；无新部位、字段、动作、`transfer` 或通知。

| 字段 | 单位 | 初值 | 含义 |
| --- | --- | ---: | --- |
| `trainingLoad` | `1` | `0` | 结构化训练刺激负荷代理，指数衰减并钳到 `[0,1]` |
| `recoveryDebt` | `1` | `0` | 结构化训练恢复债代理，指数衰减并钳到 `[0,1]` |
| `strengthIndex` | `1` | `1` | 力量适应相对指数，仅 `resistance`/`mixed` 训练驱动，否则回落 1 |
| `enduranceIndex` | `1` | `1` | 耐力适应相对指数，仅 `aerobic`/`mixed` 训练驱动，否则回落 1 |
| `disuseMin` | `min` | `null` | 参数组就绪后累计非结构化/无结构化刺激分钟；从未有结构化刺激保持 `null` |

- **参数默认全 `unset`。** `condition.parameters.json` 的 9 项（前 8 项 `trainingLoadHalfTimeMin`、`trainingLoadGainPerStimulus`、`recoveryDebtHalfTimeMin`、`recoveryDebtGainPerStimulus`、`strengthAdaptHalfTimeMin`、`strengthGainPerLoad`、`enduranceAdaptHalfTimeMin`、`enduranceGainPerLoad`，加可选 `recoveryDebtAdaptationPenalty`）全部 `value: null, status: unset, source: null`，均为 `design` 工程占位；`interoception.parameters.json` 共 75 项，M98 另增 `stress.cortisolReferenceNmolL`（`180`，`[80, 400]`，`source: SRC-KEENAN-2004`）、`stress.cortisolGainMmPerRatio`（`50`，`[0, 100]`）、`pain.inflammatoryMaxMm`（`40`，`[0, 100]`，`source: SRC-WEGNER-2014`）、`pain.uterineCrampGain`（`1`，`[0, 2]`）与 `pain.bowelDiscomfortGain`（`1`，`[0, 2]`）五项 `design` / `source: null`（缺键或 `null` 回退默认，显式非法抛含完整 ID 的 `must be a finite number in [min, max]`；既有 `stress.sympatheticWeight = 0.9` 语义改为 `acuteStressMm` 权重、默认与旧式逐位等价）；M90 另增 `muscleFatigue.enduranceRelief`（范围 `[0, 2]`）与 `muscleFatigue.recoveryDebtProlongation`（`[0, 4]`）两项 `unset/null`，仅显式非 `null` 覆盖时生效，默认 `null` 逐位保持旧公式；M92 一期另增 `hunger.leptinSuppressionGain` / `fullness.leptinGain` 两项默认 `0` / `design` / `source: null`（非负有限，默认关闭）；M95 二期另增 `delayedSatiety.gainMm`（`0`）、`referenceExposureKcalPerMin`（`8`）、`attackHalfTimeMin`（`30`）、`releaseHalfTimeMin`（`90`）、`fullnessGain`（`0`）与 `mealTermination.onsetMm`（`30`）、`gain`（`1`）七项默认 `design` / `source: null`（`gainMm` / `gain` 非负有限、参考暴露与半时正有限、`fullnessGain ∈ [0, 2]`、`onsetMm ∈ [0, 100]`，`fullness.incretinGain` / `delayedSatiety.gainMm` / `delayedSatiety.fullnessGain` 三项同时为正时装载期抛双计错）；M96 三期另增 `energyTone.baselineMm`（`50`）、`energyTone.leptinGain`（`0`）、`thermalSeeking.coldOnsetMm`（`20`）、`thermalSeeking.coldGain`（`1`）、`thermalSeeking.heatOnsetMm`（`20`）、`thermalSeeking.heatGain`（`1`）六项默认 `design` / `source: null`（baseline/onset 须有限且在 `[0, 100]`、三增益须有限非负，越界或负值装载期抛错）；M97 另增 `thirst.volumeMarkedMm`（`5`）、`thirst.volumeShareThreshold`（`0.5`）与 `thirst.oralReliefMarkedMm`（`5`）三项默认 `design` / `source: null`（有限且分别在 `[0, 100]`、`[0, 1]`、`[0, 100]`，缺键或 `null` 回退脚本默认，显式非法装载期抛含完整 ID 错误）。非 `null` 非法值（类型错、非有限、半衰期 `<= 0`、增益 `< 0`、惩罚越出 `[0, 1]`、两疲劳门控越出各自范围）在 import 时抛错；前 8 项每组需成对就绪，只设一半时该组保持轮初状态不变、不报错；`recoveryDebtAdaptationPenalty` 独立可空，非 `null` 时按本轮算出的 `trainingLoad` / `recoveryDebt`（组未就绪取轮初归一值）计算 `effectiveLoad = trainingLoad × (1 − penalty × clamp(recoveryDebt, 0, 1))` 折减力量/耐力目标，`null` 时逐位保持旧公式。默认全部未配置时模块写回轮初状态，不改变任何既有部位轨迹。
- **动力学与读取校验。** `dtMin = max(0, io.dt / 60)`；轮初 `physicalActivity` 未加载按无活动处理，已加载但 `remainingExerciseMin` 缺失/非有限/为负或 `intensity` 缺失/非有限/越出 `[0, 1]` 时抛错，本轮不写状态。`activityKind` 缺失、`null`、非字符串或未知持久化值按 `null` 处理（与 `activity.ts` 旧档归一一致，不反推历史、不因持久化未知值反复触发整批失败）；仅轮初 `activityKind ∈ {aerobic, resistance, mixed, unspecified}` 且 `stimulus = min(dtMin, remainingExerciseMin) × intensity` 满足 `stimulus > 0` 时计结构化训练（`sex`/`null` 不计）。`trainingLoad` / `recoveryDebt` 用相同指数衰减形式 `clamp(prev × 2^(−dtMin / halfTime) + gain × stimulus, 0, 1)`；`strengthIndex` / `enduranceIndex` 按模式取目标 `1 + gain × nextTrainingLoad` 或回退基线 `1`，以 `1 − 2^(−dtMin / adaptHalfTime)` 平滑适应并钳下界 0；`disuseMin` 在任一组参数就绪时按结构化训练归 0、否则对非 `null` 值加 `dtMin`。全部读取轮初 `physicalActivity`（快照滞后一轮）。
- **边界。** 只写自身五个字段，不写 `profile`/`bodyComposition`/`interoception` 等；不建 DOMS、离心/新颖刺激、蛋白合成、激素（GH/IGF-1/睾酮/皮质醇/瘦素）交互、卧床失用、`profile.skeletalMuscleMassKg`、慢肌区域差异、训练–慢质量耦合、失训低于基线或过训练临床阈值；不新增通知通道、字段、动作、`transfer` 或 `body_state`/`feelings` 焦点，也不写回 `interoception`。`interoception` 可选轮初读取本部位 `enduranceIndex`（缺失、负数或非有限按 1）与 `recoveryDebt`（`clamp(finiteOr(..., 0), 0, 1)`），仅当 `interoception.muscleFatigue.enduranceRelief` / `recoveryDebtProlongation` 显式非 `null` 时改变急性疲劳加荷缩放或有效半时（默认 `null` 逐位保持旧公式）；`interoception.muscleFatigueMm` 的既有消费者（`brainNotify`、睡眠 `wake-evaluation`、`body_state`、自身下一轮）随读数差异变化。`energyBalance` 可选读取 `trainingLoad`（脂肪氧化增益参数默认 `unset`，不读取时轨迹不变）。读取均为轮初快照：`physicalActivity` → `muscleCondition` 一轮、`muscleCondition` → `interoception` 再一轮，相对动作约 2–3 轮滞后。`trainingLoad`/`recoveryDebt` 钳 `[0,1]` 是工程归一界，兼容现有读取契约，不是诊断阈值或实测饱和。旧档缺部位由 `initialState` 补齐（`disuseMin = null`），已有状态跨重启保留，失败批次整轮回滚；`dsh-1ug`（瘦素/GH/食欲/适应性产热/长期体重防御）与 `dsh-67k`（BMR FFM/器官/脂肪 RMR/TEF/EPOC）不在本模块范围。
- **验证。** 离线模块测试 `test/organs.condition.test.mjs` 与真实 Gateway 测试 `test/organs.condition-gateway.test.mjs` 覆盖默认惰性回归、四类训练/强度/时长、`stop_exercise`/`sleep`/`orgasm` 截断、恢复衰减、快照滞后、旧档补齐、重启续接、失败批次原子性、JSON-safe、`recoveryDebtAdaptationPenalty` 与 `energyBalance` 读取契约；`test/organs.interoception.test.mjs`、`test/organs.interoception.modules.test.mjs`、`test/gateway.reads.test.mjs`、`test/gateway.graph.test.mjs` 与 `test/organs.training-adaptation-gateway.test.mjs` 覆盖 `interoception` 可选 `muscleCondition` 读取、默认 `null` 逐位退化、显式参数门控与三臂场景（`scenarios/training-adaptation-{control,moderate,excess}.json`，test-only 合成参数，非人体证据或默认值）。不是人体数据、实机 DSH 会话或 `validated`。

### 内分泌轴与松果体（当前模块）

内分泌切片涵盖 `hypothalamusEndocrine`、`pituitary`、`thyroid`、`adrenal` 与 `pineal` 五个部位（不新增硬闭包），已随三份清单（49/44、女性 52/47、男性 51/46，详见 §2）加载。`pituitary` 与 `adrenal` 现采用物理浓度单位（`acthPgMl`、`prolactinNgMl`、`oxytocinPgMl`、`cortisolNmolL`），结合文献清除半衰期（`prior`）与工程反馈常数（`design`）。

| 部位 / 脚本 | 写什么 | 读什么 | 消费者 |
| --- | --- | --- | --- |
| `hypothalamusEndocrine` / `brain/hypothalamus-endocrine.ts` | `trhRelative`、`crhRelative`、`carElapsedMin` | 自己的轮初状态与 CAR 醒后计时；`thyroid.thyroxineRelative`、`adrenal.cortisolNmolL`（`/ 180` 归一化）；`thermoregulation`、`glucose`、`physicalActivity`、`autonomic`、`sleep`、`reward.hedonicMm` 与 `pituitary.oxytocinPgMl`（非低血糖应激温和缓冲）；`io.wallTimeMs`、`io.dt` | `pituitary` 读 TRH/CRH |
| `pituitary` / `brain/pituitary.ts` | `tshRelative`、`acthPgMl`、`prolactinNgMl`、`oxytocinPgMl` | 自己的轮初状态；`hypothalamusEndocrine`、`thyroid`、`adrenal.cortisolNmolL`、`mammaryGlands.lactating`/`stimulationMin`（与 `milkMl` 解耦）、`sleep`、`sexualResponse`、`io.actions`、`io.wallTimeMs`、`io.simulatedSeconds` | `thyroid` 读 TSH；`adrenal` 读 `acthPgMl`；`mammaryGlands`/`ovaries`/`testes` 读 `prolactinNgMl`；`mammaryGlands`/`uterus`/`reward`/`autonomic`/`hypothalamusEndocrine` 读 `oxytocinPgMl` |
| `thyroid` / `thyroid/thyroid.ts` | `thyroxineRelative` | 自己的轮初状态；`pituitary.tshRelative`（未加载按 1） | `bloodOxygen` 缩放基础氧耗；`hypothalamusEndocrine` / `pituitary` 负反馈 |
| `adrenal` / `adrenal/cortisol.ts` | `cortisolNmolL`、`aldosteroneRelative` | 自己的轮初状态；`pituitary.acthPgMl`（未加载按 12 pg/mL）；轮初 `kidney.angiotensinIIRelative`（缺省 1）与 `bodyFluid.plasmaPotassiumMmolL`（缺省参考 4.0）；非线性 Hill 分泌与消除（半衰期 `49 min`）及醛固酮一阶滞后（时长数 30 min、目标 `clamp(1 + 0.8 × (AngII − 1) + 0.5 × (K − 4), 0.1, 5)`，全部 `design`） | `liver`、`heart`、`interoception.acuteStressMm` / `slowStressMm` / `stressMm`、`testes`、`reward`、`hypothalamusEndocrine` / `pituitary`（皮质醇）；`kidney`（尿钠保留/尿钾因子）与 `skin`（汗钠浓度）（`aldosteroneRelative`） |
| `pineal` / `pineal/melatonin.ts` | `melatoninRelative`、`circadianPhaseShiftMin` | `io.wallTimeMs`（本地时钟昼夜节律）；可选 `sleep.sleeping`、`autonomic.sympatheticMm`、`climate.lightLux`（显式眼位照度，缺省/非法按未提供）；滞后半衰期 `39.4 min`（`design`、`source: null`）；PRC 新参数 `prcCriticalHour` / `prcGainMinPerHour` / `prcMaxCumulativeShiftMin` | `interoception.sleepinessMm`、`sleep`（自然醒与分期深睡参考）、`GET /state` 与 UI 相位读数 |
- **显式照度与相位移动（S03，当前实现）。** `climate.lightLux`（`lx`，经 `set_environment(set_light)`；`null`＝未提供，有限非负＝显式眼位环境照度，`0`＝显式黑暗，与 `null` 可区分）是 `pineal` 唯一软读输入，不由天气/室内外/钟点推算、不含光谱/波长。缺省或非法时 `pineal` 完全走旧日光/室内光代理且 `circadianPhaseShiftMin` 不变（旧档补 0、输出逐位不变）。显式值时 `retinalLux = lightLux × (sleep.sleeping ? eyelidTransmittance : 1)` 完全替代旧代理（不叠加），急性抑制按 logistic `photicHalfMaxLux` 施加；同时每轮按 `prcWave = sin(2π × (biologicalHour − prcCriticalHour) / periodHours)` 与 `dtHours` 累积有界相位 `circadianPhaseShiftMin`（关键相位前延迟、后提前、该点≈0，主观日无死区；`prcCriticalHour = 5 h`、`prcGainMinPerHour = 67 min/h`、`prcMaxCumulativeShiftMin = 180 min` 均为 `design`，gain 仅以 `SRC-ST-HILAIRE-2012` 1 h ~8000 lux 峰谷 2.20 h 折算为锚点、非拟合），改变后续所有轮 `circadianCurve` 的相位并随存档重启接续；旧分支 `solarLux` 始终用 `baseHour`。`sleep` 未加载时显式 lux 仍更新相位但不施急性抑制。未建光谱/波长/视网膜通路、天气/时间→lux 自动换算、光史适应（`SRC-HEBERT-2002` 仅方向）、自由运行/时差/轮班与个体 CBTmin 实测拟合；新证据均为摘要级 `results_seen`，不得称 `validated`。
- **负反馈与基线稳态。** `pituitary` 基线稳态为 `tshRelative = 1`、`acthPgMl = 12 pg/mL`、`prolactinNgMl = 8 ng/mL`（叠加 24h 节律、`6 ng/mL` 睡眠抬升、`82 ng/mL` 吸吮刺激与高潮冲击；半衰期 `34.6 min`）与 `oxytocinPgMl = 2 pg/mL`（叠加吸吮/性唤醒/高潮脉冲；半衰期 `3.8 min`）。`adrenal` 以 Michaelis–Menten Hill 曲线（`Ec50 = 26 pg/mL`、`maxSecretion = 10 nmol/(L·min)`、`hill = 1.85`、`eliminationHalfTimeMin = 49 min`）围绕 `180 nmol/L` 参考稳态响应。`thyroid` 半衰期调整为 `1440 min`（`SRC-NICOLOFF-1972`，`prior`）。`aldosteroneRelative` 初值 1，对 `kidney.angiotensinIIRelative` 与 `bodyFluid.plasmaPotassiumMmolL` 目标做一阶滞后（`adrenal.aldosterone*` 6 项新增参数全部 `design`、`source: null`，方向笔记 Rogacz 1987 / Tsilosani 2022 / Dreier 2020/2021 / Ivashkin 2026 只作定性背景）；`kidney` 与 `skin` 下一轮读 `aldosteroneRelative`。下游读者通过 `cortisolNmolL / 180` 得到归一化驱动，不把这些物理浓度当成临床化验。
- **可选部位回退与异常。** 未加载上游部位时按基线回退；已加载但必需激素/刺激字段缺失、非有限或为负（含已加载 `mammaryGlands` 时检查 `stimulationMin`）则抛错，本轮不写。
- **甲状旁腺与血钙。** 三份成人清单均加载 `parathyroid`（PTH）与 `bloodCalcium`。骨钙库、容量与守恒口径见[血钙隔室](../organs/human-compartments/calcium/README.md)。
- **未建模。** T3、反 T3、甲状腺结合球蛋白、碘摄入、甲状腺疾病；肾上腺素/去甲肾上腺素、真实 RAAS/ANP 激素浓度（醛固酮只以 `aldosteroneRelative` 相对水平代理存在，不建 pg/mL/pmol/L、清除曲线、肾素直读或血管收缩动力学）；T4、胰高血糖素、褪黑素等其余激素的绝对浓度，完整分泌脉冲机制、受体、结合蛋白、疾病与个体差异；光照光谱/波长/视网膜通路、天气/时间→照度自动换算、光史敏感性适应、自由运行/时差/轮班与个体 CBTmin 实测拟合、睡眠行为决策。
- **未验证。** 没有本模型的激素实测、剂量反应、独立人体数据、临床验证、真实 DSH 会话或性能基线实测。部分清除/半衰期参数以已登记人体文献为先验（`prior`），但分泌与反馈增益、曲线形状、耦合系数及多种基线仍为 `design`；这些文献锚点不等于本模型经过拟合、实测或 `validated`。`stressMm` / `sleepinessMm` 也不能当作压力、困倦量表、激素浓度或睡眠分期。详见 [`thyroid`](../organs/human-organs/thyroid/README.md)、[`adrenal`](../organs/human-organs/adrenal/README.md)、[`pineal`](../organs/human-organs/pineal/README.md) 与 [`brain`](../organs/human-organs/brain/README.md)。

### 卵巢周期与可选 HPG 闭环（当前模块）

`ovaries`（脚本 `organs/human-organs/ovaries/menstrual-cycle.ts`、`menstrual-cycle.parameters.json`）只随女性清单 `body-modules.female.json` 加载，无动作、`transfer` 或通知。默认实现是 `SRC-STRICKER-2006` 每日血清中位数查表插值 + 慢性高 PRL/哺乳抑制（`cycleSuppression`）的 legacy 轨迹，输出 9 个旧字段 `cycleDay`、`cycleLengthDays`、`phase`、`estradiolPmolL`、`progesteroneNmolL`、`lhIuL`、`fshIuL`、`cycleSuppression`、`highProlactinDays`；参数文件共 25 项（3 `prior` + 4 原有 `design` + 1 `unset` 门控 + 17 新 `design`/`source: null`）。

- **门控与兼容。** `ovaries.hpgClosedLoopGainScale` 默认 `null`/`unset`：缺键（旧 v3 冻结参数文件）或显式 `null` 时完全走 legacy 分支，9 个旧字段与既有实现逐位一致，4 个新字段写 `null`。显式设为 `[0, 1]` 有限数才启用 ODE 分支（`1` 标称、`0` 反馈关闭但仍是 ODE 积分，不等同 legacy）；非数字、非有限或越界抛含完整参数 ID 的错误。其余 17 个 `ovaries.hpg*` 参数缺键或 `null` 回退脚本内 design 默认（与 JSON 默认一致），显式非法抛含完整 ID 的错误；装载期还校验 `hpgE2PositiveReferencePmolL > hpgE2PositiveThresholdPmolL`。`loadParameters` 稀疏覆盖不会为旧 v3 冻结文件注入缺失键，启用 ODE 需使用含该键的新参数文件或显式覆盖到已含键的文件。
- **新字段与旧档水化。** 4 个新字段 `follicularActivityRelative`（`F`）、`lutealActivityRelative`（`L`）、`pituitarySensitivityRelative`（`S`）单位 `1`、`lutealAgeDays`（`A`）单位 `d`，均 `mode: absolute`、`initialState: null`；仅 ODE 分支写入并在重启后持久化。首次启用或旧档缺字段时由轮初已提交旧字段水化一次：`F = clamp((E2 − 140)/(939.34 − 140), 0, 1)`、`L = clamp((P4 − 0.8)/(42.45 − 0.8), 0, 1)`、`S = 0`、`A = phase === 'luteal' ? max(0, cycleDay − (16.9 + 1)) : 0`；`dt <= 0` 先水化再保持全部字段不变。
- **ODE 公式与子步。** 每子步先按既有规则更新 `cycleSuppression`/`highProlactinDays`，然后：`x = clamp((E2 − threshold)/(reference − threshold), 0, 1)`、`p4Frac = clamp((P4 − 0.8)/(42.45 − 0.8), 0, 1)`、`G = clamp(1 − scale × (hpgP4GnrhSuppressionGain × p4Frac + hpgProlactinGnrhSuppressionGain × cycleSuppression), hpgGnrhMinimum, 1)`、`S_target = clamp(scale × hpgE2SensitivityGain × x², 0, 1)`、`ovulates = phase === 'follicular' && S >= hpgSurgeSensitivityThreshold && E2 >= hpgE2PositiveThresholdPmolL`、`F_target = phase === 'follicular' && !ovulates ? clamp((FSH/5.5) × hpgFollicleFshGain, 0, 1) : 0`、`L_target = (ovulates || phase === 'ovulatory' || (phase === 'luteal' && A < hpgLutealSupportDays)) ? 1 : 0`；`S`/`F`/`L` 按 `next = target + (state − target) × 2^(−Δ/T½)` 推进（半时参数见 README）；`phase` 与 `cycleDay` 按排卵→`ovulatory`（`A >= 1 d` 转 `luteal`）→支持窗后 `L <= hpgLutealEndThreshold` 触发 `menses` 重置 `cycleDay = 0`、`F/L/S/A = 0` 与 `phase = follicular`，`cycleDay` 在 ODE 分支不按 29.3 d 强制回卷；输出 `rawE2/rawP4/rawLH/rawFSH` 由 `F/L/S/G/e2Frac`（`e2Frac = clamp(F + hpgE2LutealGain × L, 0, 1)`）线性映射后按既有 `cycleSuppression` 公式向 `SUPPRESSED_BASAL` 混合并夹紧。为使大 `dt` 与 60 s 步几乎逐位一致，ODE 分支把本轮 `dt` 均分为不超过 1 分钟（`1/1440 d`）的子步；这是工程实现，不是生理时间常数。
- **消费者与证据边界。** `uterus`、`interoception.libidoMm`、`thermoregulation.lutealSetpointOffsetC` 与 `sexualResponse` 仍只消费 `cycleDay`/`phase`/`estradiolPmolL`/`progesteroneNmolL`，不读新字段；无新动作、`transfer`、通知，也不读 `io.wallTimeMs`。方向仅参考 `SRC-FILICORI-1986`（黄体期 P4 相关 LH 脉冲减慢/幅度下降）与 `SRC-ADAMS-1994`（排卵中期 LH 峰主要来自 E2 正反馈放大垂体敏感性而非 GnRH 频率加快），两篇为新登记 `candidate`/`abstract_read`/`exploratory`/`results_seen` 摘要级笔记；未建模完整 Kisspeptin/GnRH 神经元或脉冲波形、GnRH 绝对浓度、LH/FSH 分泌率与清除半时、抑制素/激活素/卵泡抑素、hCG、松弛素、SHBG、超声卵泡数/排卵检测、妊娠/泌乳新通路、男性 HPG、年龄/绝经/PCOS/药物。全部 17 个动力学参数为 `design`/`source: null` 工程占位、门控 `unset`，不是人体拟合、独立验证或 `validated`。测试见 `test/organs.hpg-closed-loop.test.mjs`、`test/organs.hpg-gateway.test.mjs`（真实 Gateway 女性清单，旧档水化/重启/水能量守恒/无新动作通知）与 `scenarios/hpg-closed-loop-{legacy,cycle}.json`（cycle 场景显式 gate=1 且含 `test-only` range 内加速参数，非默认值）。

### 唾液腺与口干（当前模块）

本切片新增 `salivaryGlands`，脚本为 `organs/human-organs/salivary-glands/saliva.ts`，处理 `eat` / `drink` 动作。它不新增 `transfer` 或通知；现行清单与硬 transfer 闭包数量见 §2。

| 部位 / 脚本 | 写什么 | 读什么 | 消费者 |
| --- | --- | --- | --- |
| `salivaryGlands` / `salivary-glands/saliva.ts` | `salivaRateMlPerMin`、`mealStimulusMin`、`mouthMoistureMm` | 自己的轮初状态；`bodyFluid.waterDeficit`（未加载按 0）；本轮 `eat` / `drink`；`io.dt` | `duodenum` 读产率；`interoception` 读湿润度 |

```text
dtMin = io.dt / 60
mealStimulusMin = max(0, prev.mealStimulusMin − dtMin)；本轮有合法 eat / drink 时置为 mealWindowMin
stimulated  = mealStimulusMin > 0 ? mealGain : 1
dehydration = 1 − dehydrationFactor × clamp(bodyFluid.waterDeficit, 0, 1)
salivaRateMlPerMin = basalRateMlPerMin × stimulated × dehydration
mouthMoistureMm    = clamp(100 × salivaRateMlPerMin / basalRateMlPerMin, 0, 100)
```

- **当前实现。** 合法摄入对齐胃/食管契约：`drink` 需正有限 `volumeMl`（`energyKcal` 可选且非负有限）；`eat` 另需合法 `mealKind`（`liquid`/`solid`/`mixed`）与非负有限 `energyKcal`；同轮多条合法动作只重置一次刺激窗口。水合静息时 `salivaRateMlPerMin = 0.5`、`mouthMoistureMm = 100`（`dryMouthMm = 0`）；最大脱水（`waterDeficit = 1`）时 `mouthMoistureMm = 50`（`dryMouthMm = 50`）；一次 `eat` / `drink` 后产率在 5 个 60 s 轮次保持 `×3`（`mouthMoistureMm` 钳到 100），第 6 轮回到基线。旧档缺该部位时补 `{ salivaRateMlPerMin: 0.5, mealStimulusMin: 0, mouthMoistureMm: 100 }`，不反推历史进食；重启保留已提交的窗口与产率，没有 `resetOnStart`。
- **消费者。** `duodenum` 只在轮初 `stomach.emptiedCarbohydrateG > 0` 时把到达速率乘 `1 + salivaryAmylaseGain × salivaRateMlPerMin / duodenum.referenceSalivaRateMlPerMin`（不再读取 `saliva.parameters.json`），`salivaryGlands` 未加载时增益按 0；已加载但产率非法时抛错，本轮不写。`interoception` 写 `dryMouthMm = clamp(100 − mouthMoistureMm, 0, 100)`，未加载或字段非法时按 0；口干不入 `discomfort`，也不改变口渴或饮水。
- **时序。** 两个消费者都读轮初快照。摄入轮本脚本写出刺激状态；`interoception` 下一轮才读到新湿润度，`duodenum` 还要等胃把该餐排入下一轮快照，最早再下一轮才把淀粉酶增益计入暴露。
- **快速解渴、口渴拆分与口干独立。** [内感受的工程快路](../organs/human-organs/brain/README.md#2-字段与单位) 只用轮初新鲜的、已经提交的 `stomach.deliveredWaterMl` 产生短暂的主观口渴缓解（`oralThirstReliefFraction` / `oralThirstReliefMm` / `oralThirstReliefActive`）；唾液和口干不参与。M97 另在 `hypothalamusThirst` 同轮写原始渗透/容量加数 `osmoticComponentMm` / `volumeComponentMm`，`interoception` 轮初只读一次 `thirst` 与两分量（缺失、非有限或负按 0），按 `share = clamp(V / (O + V), 0, 1)`（总和 0 时 0）拆成 `volumeThirstMm = clamp(thirst × share, 0, 100)` 与 `osmoticThirstMm = clamp(thirst − volumeThirstMm, 0, 100)`，并写 `volumeThirstMarked = volumeThirstMm > 0 && volumeThirstMm >= volumeMarkedMm && share >= volumeShareThreshold`；五项新字段初值 0/false，旧档缺字段按同值，既有 `T` / `R` / `dryMouthMm` / `discomfort` / 时间戳规则逐位不变。三项新参数（`volumeMarkedMm = 5`、`volumeShareThreshold = 0.5`、`oralReliefMarkedMm = 5`）全部 `design`、`source: null`，旧 v3 冻结参数缺键或 `null` 回退脚本默认，显式非法（非有限、负值、越界或类型错误）装载抛含完整参数 ID 的错误。`thirstProjectionAtSimulatedSeconds` 只是提交戳与新鲜度锚点，不是未来吸收/解渴预测窗。新字段只切换既有零数字文案：`body_state` 的 `thirst` 焦点在投影新鲜且 `volumeThirstMarked === true` 时用容量主导 1/2/3 档句（1：“身上隐约有点发干发紧，微微想喝点水。”；2：“身上隐隐发紧，喉咙发干，觉得有些缺水。”；3：“身上发紧发沉，嘴里和喉咙干得厉害，渴得难受。”），否则保留旧文；在投影新鲜、焦点单一 `thirst`、`matched` 为空且 `oralThirstReliefActive === true` 时改用快缓解稳态句（“刚喝下去的水润了润嘴里和喉咙，渴意缓了些。”），`all` 摘要与有 band 时保持原逻辑，旧档旧句。`brainNotify` 的 `thirst` 仅在 `volumeThirstMarked === true`（缺失或非布尔按 `false`）时换 2/3 档容量文案，65 / 85 mm 阈值、水位、滞回、退避、`SIGNAL_PRIORITY` 8 项、`drink` 复位与 19 项 `policy` 全部不变，不新增通知 kind、动作或数字。这条快路不增加体液，也不抑制 ADH，不建口腔/口咽感受器、独立双通道、口咽→ADH、口干/唾液与 T/R 耦合或年龄/性别/妊娠分层，不是实测的口咽或激素响应模型。
- **参数。** `salivaryGlands.basalRateMlPerMin = 0.5`、`mealGain = 3`、`mealWindowMin = 5`、`dehydrationFactor = 0.5` 都在 `saliva.parameters.json`；`duodenum.salivaryAmylaseGain = 0.05` 与 `duodenum.referenceSalivaRateMlPerMin = 0.5` 在 `duodenum/nutrient-exposure.parameters.json`（唾液腺参数文件的 `consumerParameters` 另保留 `duodenum.salivaryAmylaseGain` 供对照，两模块不再跨器官直读参数文件）。全部 `design`、`source: null`，没有唾液流率、刺激时长、脱水缩减或淀粉酶活性证据。
- **未建模。** 唾液水账（唾液不进出 `bodyFluid`）、淀粉酶浓度/活性/pH、完整吞咽分期与食管运动（食管薄切片只建食团转运时延与呛咳读数）、口腔疾病与唾液腺结石、味觉与咀嚼、个体差异与昼夜节律、免疫与口腔微生物组。
- **未验证。** 没有唾液流率、刺激窗口、脱水系数或淀粉酶增益的实测、独立人体数据、临床验证或真实 DSH 会话。详见 [`salivary-glands`](../organs/human-organs/salivary-glands/README.md)、[`duodenum`](../organs/human-organs/duodenum/README.md) 与 [`brain`](../organs/human-organs/brain/README.md) README。

### 乳腺泌乳与女性葡萄糖变体（当前模块）

女性清单专属加载 `mammaryGlands`、`water.female.ts` 与 `glucose.female.ts`。`mammaryGlands` 现升级为**非妊娠泌乳诱导状态机、腺泡局部反馈自抑制（`1 − DF²`）与催产素门控喷乳反射**：

| 部位 / 脚本 | 写什么 | 读什么 | 消费者 |
| --- | --- | --- | --- |
| `pituitary` / `brain/pituitary.ts` | `tshRelative`、`acthPgMl`、`prolactinNgMl`、`oxytocinPgMl` | 自身轮初状态；`mammaryGlands.lactating` / `stimulationMin`（与 `milkMl` 解耦）、`sexualResponse`、`sleep` 等 | `mammaryGlands` 读 `prolactinNgMl` 与 `oxytocinPgMl` |
| `mammaryGlands` / `mammary-glands/milk.ts` | `lactating`、`galactorrhea`、`inductionProgress`、`storedMilkMl`、`ejectedMilkMl`、`stimulationMin`、`pendingEjections`、`milkRequestMl`、`milkMl`、`lactoseRequestG`、`lactoseG`、`fullnessMm`、`milkSodiumMmolPerL`、`milkPotassiumMmolPerL` | 自身轮初状态；`pituitary.prolactinNgMl` / `oxytocinPgMl`、`ovaries`（高孕酮抑制诱导）；`getProfileLactating()`、`getNsfwSetting()`、`io.actions`（`express_milk` / `breastfeed`）、`io.dt` | `water.female.ts` 读 `milkRequestMl` 与乳汁钠/钾浓度（同轮扣一次电解质）；`glucose.female.ts` 读 `lactoseRequestG`；`interoception` 读 `fullnessMm`；`pituitary` 读 `lactating` / `stimulationMin`；`brainNotify` 读 `fullnessMm` / `ejectedMilkMl` |
| `bodyFluid` / `water.female.ts` | 22 个水/钠钾池、分室读数与损失通量字段（见水链节） | 轮初肾、肺、皮肤、子宫与乳腺请求及对应浓度/尿钠钾请求；`eat`/`drink` 钠记录；`io.dt` | 第五出口把水转入 `mammaryGlands.milkMl` 并按乳汁钠/钾浓度同轮扣一次电解质（唯一体液扣账点；排乳 `ejectedMilkMl` 不二次扣） |
| `glucose` / `glucose.female.ts` | `glucoseMassG`、`concentrationMgDl`、`disposedGlucoseG`、`excessMassG` | 轮初肾糖、肝、肌与乳腺请求 | 末位汇把糖转入 `mammaryGlands.lactoseG` |
| `interoception` / `brain/interoception.ts` | `mammaryFullnessMm`、`discomfort`（第六路） | 轮初 `mammaryGlands.fullnessMm`（受 `nsfwLactation` 门控） | `body_state` 与 `brainNotify` |

- **默认非泌乳、预设与诱导状态机。** 默认女性身体未在哺乳；可通过存档顶层 `profile.lactating: true`（在泌乳开关允许——`nsfwLactation` 未配置时回退 `nsfw`——且为 `true` 下把 `inductionProgress` / `lactating` 设为已建立稳态）或持续高 PRL（`>= 45 ng/mL`）+ 机械刺激（`express_milk` / `breastfeed`）逐步推进 `inductionProgress ∈ [0, 1]`（≥ `0.25` 出现 `galactorrhea` 溢乳、达到 `1.0` 进入 `lactating` 产奶；停止刺激按 `7 d` 半衰期退化）。`nsfwLactation`（或回退的 `nsfw`）为 `false` 时清零泌乳请求与排乳并让充盈回落。
- **水/糖单口径守恒与两段池。** 新合成乳汁先通过 `milkRequestMl`（`bodyFluid → mammaryGlands.milkMl`）与 `lactoseRequestG`（`glucose → mammaryGlands.lactoseG`）一次记账进入腺泡池 `storedMilkMl`（上限 `360 mL`，按 `DF = storedMilkMl / 360` 产生 `1 − DF²` 局部自抑制并推导 `fullnessMm`）；`express_milk` / `breastfeed` 在 `oxytocinPgMl >= 5 pg/mL` 门控下将 `storedMilkMl` 按单次 PAMR 排出为 `ejectedMilkMl`，后续刺激延续不重复套用 PAMR，且绝不双扣 `bodyFluid` 或 `glucose`。乳汁钠/钾浓度（`milkSodiumMmolPerL = 4.83`、`milkPotassiumMmolPerL = 13.86`，`design`）随 `bodyFluid` 读取 `milkRequestMl` 在同一次合成水转入时按实际 `milkMl` 扣一次，排乳不二次扣。
- **清单与证据。** 女性清单数量见 §2；`mammaryGlands` 是女性清单独有的泌乳部位，三份成人清单共用的 `breastComposition` 是独立派生读数，不参与泌乳、库存或 transfer。`milk.parameters.json` 现含 16 项参数（其中 `basalMilkRateMlPerMin = 0.54`、`storageCapacityMl = 360`、`breastfeedPamr = 0.673` 挂 `SRC-KENT-2006`，`expressPamr = 0.75` 挂 `SRC-PRIME-2012`；新增 `milkSodiumMmolPerL = 4.83` 与 `milkPotassiumMmolPerL = 13.86` 为 `design`、`source: null`，以 `SRC-MILQ-2025` 1–6 月合并中位 111 / 542 mg/L 换算为设计锚点；其余 `design`）。详细方程与文献边界见 [`mammary-glands`](../organs/human-organs/mammary-glands/README.md)。

### 性行为与性反应周期（当前模块）

`body_act` 的 `type` 在对应类别开关为 `true` **且对应模块实际装载**时支持 `sex`、`orgasm`（`nsfwSexual`，动作由 DLC 的 `response.ts` 声明并结算——`desire.ts` 只是关键词触发的情景性欲读数模块，**不是动作前提**：v3 建档只选 `response.ts` 也能入队 `sex` / `orgasm`，安装约定见上文[JSON 文件分工](#2-有哪些-json分别由谁管理)与内容仓 `dsh-body-nsfw/README.md`）与 `express_milk`、`breastfeed`（`nsfwLactation`，要求 `mammaryGlands` 泌乳模块装载——三份主清单里只有 `body-modules.female.json` 链路包含 `milk.ts`；未配置类别开关时均回退 `nsfw`）。门控分两层、返回码不同：`body_act` 工具层在类别开关关闭时直接返回 `400`（文案注明具体关闭的类别，如 `nsfwSexual is false`），`POST /actions` 队列侧才返回 `403`。队列侧矩阵（对有效结构化请求）：`sex` / `orgasm` 的模块装载检查**先于**开关检查——sexual-response 包缺席时无论开关如何都 `403 unavailable`；包在、开关关 `403 disabled`；包在、开关开 `202`。`express_milk` / `breastfeed` 没有 unavailable 检查：开关关一律 `403 disabled`；开关开且 `mammaryGlands` 缺席时因无任何模块声明而 `422`；模块在、开关开 `202`。`body_act` 侧的工具层校验先于入队：开关开但载荷本身非法（如缺 `intensity`）时先在工具层 `400`，只有有效结构化请求才透传到队列侧看到 `403` / `422`。**关闭开关或卸载 NSFW 包前已经排队（含未提交在途 `activeBatch`）的动作**，在以新配置/新装配重启且 `active: true` 时由启动对账取消：标记为 `status: 'failed'`（关闭 `nsfwSexual` / `nsfwLactation` 记 `'nsfwSexual-disabled'` / `'nsfwLactation-disabled'`，卸载 NSFW 包记 `'no-handler'`）、清空 `appliedAt*`、从 `pendingActionIds` 与 `activeBatch.actionIds` 剔除，不会再递交给器官 `heartbeat`（含已卸载 NSFW 包后的 `skeletal-muscle/activity.ts`）；若在 `active: false` 暂停态下关闭开关，队列先保持冻结直至下次启用启动时再对账取消。**只打开开关不等于可用**：模块未装载时动作不出现在 `GET /capabilities` 与工具枚举里——逐格矩阵见「DSH 工具、`systemPrompt` 与通知泵」一节的 `body_act` 条目与文末排查顺序。`sex` 载荷为 `{ type: "sex", intensity, durationMin, exertion? }`，`orgasm` 支持 `{ type: "orgasm", continueStimulation?: boolean }`，`express_milk` / `breastfeed` 支持可选 `durationMin` 与 `bilateral?: boolean`。

`sexualResponse`（模块 `response.ts` 随 NSFW 内容仓 `dsh-body-nsfw` 分发，M55 起不在主仓）维护 8 个字段（`arousalMm`、`phase`、`remainingSexMin`、`sexIntensity`、`lastOrgasmAtSimMin`、`afterglowMm`、`lastAttemptedOrgasmAtSimMin`、`lastOrgasmBlockReason`）与 8 项 `design` 参数（含 `stimulusHalfSaturation = 0.022` 与 `stimulusFloorWeight = 0.77` 两项工程饱和曲线占位，使持续 `0.25–0.40` 温和刺激也能稳步越过 `70 mm` 释放门槛，以及 `stressSuppressionOnsetMm = 60` 与 `stressSuppressionMaxFraction = 0.35` 两项高急性应激有界抑制参数）；另 4 项共享释放判据参数（`orgasmAllowedMm`、`orgasmForcedMm`、`refractoryMin`、`femalePostOrgasmPauseMin`，均 `design`）随共享实现在主仓 [`lib/sexual-release.parameters.json`](../lib/sexual-release.parameters.json)。共享纯函数 `evaluateSexualRelease`（及其内部不应期计算助手 `resolveEffectiveRefractoryMin`）位于主仓共享模块 [`lib/sexual-release.js`](../lib/sexual-release.js)（判据被奖赏/自主神经/肌肉/子宫等非 NSFW 模块消费，属共享生理判别），`autonomic.ts`、`reward.ts`、`skeletal-muscle/activity.ts`、`uterus.ts` 与 `response.ts` 一并经该实现同轮判别，不允许双份实现漂移：

- **男女不应期与性周期差异：** 女性（加载 `ovaries` 且无 `testes`）取消固定 20 min 绝对不应期，仅保留 `femalePostOrgasmPauseMin = 2 min` 防连跳窗口，期间允许再次激发唤醒与多次高潮，性欲与唤醒幅值受 `ovaries` E2/P4（温和 `[0.9, 1.15]` 区间）、`reward` 与 `pituitary.prolactinNgMl` 共同调节（`SRC-RONEY-2013`）；男性保留 `refractoryMin = 20 min` 基础不应期并受高 PRL 延长（`testes` 9 项参数另纳入睡眠债务与应激/PRL 抑制）。高潮释放当轮默认停止 `remainingSexMin` 与配对体力活动（除非 `orgasm.continueStimulation === true`）；未达阈值或处于不应期提交 `orgasm` 会记录 `lastAttemptedOrgasmAtSimMin` / `lastOrgasmBlockReason`，并经 `brainNotify` 发一次跳过常规冷却的 `context` 反馈及 `body_state` 3 min 窗口解释。
- **高潮余韵与奖赏联动：** 释放时推高 `afterglowMm`（半衰期 `22 min`），在 `autonomic.ts` 与 `reward.hedonicMm` / `pituitary.oxytocinPgMl` 共同形成 `[0, 20] mm` 副交感余韵回升；`interoception` 暴露 `hedonicCalmMm` 并适度缓冲非低血糖 `stressMm`；`brainNotify` 追踪 `lastOrgasmAtSimMin` 以 5 min 防陈旧窗口触发高潮事件通知，并与性兴奋通知去重、同步给予受阻/出汗/交感退避复位。详见 `sexual-response`（README 随 M55 迁至内容仓 `dsh-body-nsfw` 的 `organs/human-organs/sexual-response/`；来源 ID 不变）与 [`brain`](../organs/human-organs/brain/README.md)。

### 关键词与性欲（当前模块）

DSH 插件从已绑定会话的 `user/message` 事件提取可见用户文本。Gateway 使用 `sexualDesire` 随 DLC 导出的 `sexualCuePhrases`，按整句短语匹配，经 `nsfwSexual` 门控后入队。匹配采用全角半角和大小写归一化，过滤常见否定、引用、问句和假设。词库修改跟随 DLC 代码更新。

检查点在 `pendingSexualCue`、`activeBatch.sexualCue` 和 `recentSexualCueIds` 中保存待结算标记及最多 64 个去重摘要。每个实时轮最多结算一次，失败保留，重启补算不消费，解绑丢弃待结算信号。器官读取的只读 `io.cues` 默认为空，有命中时为 `[{ category: 'nsfwSexual' }]`。这条链没有动作回执，原始文本不进入存档或信号。

`sexualDesire` 只维护 `cueDesireMm`，每个命中轮默认增加 4 个量表点，最多 8 个点，仿真半衰期 2 分钟。数值是 `design`，由 `interoception` 在下一轮合入 `libidoMm`。性反应动作及 `arousalMm` 沿用原有结算。

### 身体气候与衣层（当前模块）

三份主清单及选配脂质清单各自保存 `climate` 与 `clothing` 两个部位：`climate` 承载室内外温湿、暴露标记、床/被子、虚拟空调与显式眼位环境照度 `lightLux`（`lx`；`null`＝未提供，有限非负＝显式照度，`0`＝显式黑暗，与 `null` 区分；不由天气/室内外/时间推算），`clothing` 承载热交换衣层列表、单件衣柜实例、皮肤分区水分与淋浴状态（字段口径见[输入 README](../organs/body-inputs/README.md)）。场景或穿着方只提交明确输入，不新增宿主工具、身份或远程场景权限，也不由系统提示、天气服务或提醒自动变化。可以在启用对应部位的初始身体预设写 `snapshot.parts`，运行中用 `POST /actions` 或现有 `body_act` 的结构化直传（工具自动填会话及动作 ID，不让翻译官猜温湿）。这两个部位的动作类型——`set_environment`、`wear_layer`、`remove_layer`、`wardrobe`——**都不可翻译**：走 `body_act` 时必须结构化直传，`description` 不会替它们生成载荷；`POST /actions` 直接携带同样字段。校验分两层：宿主工具层拦截含 raw IP 的 `set_environment`，并校验床/空调 op（`lib/bed-ac.js` 的 `validateBedAcEnvironmentAction`，如 `set_ac` 至少需要一个配置字段、空 op 直接 `400`）与淋浴两个 op（`lib/shower.js`）；队列层另有通用的 JSON-safe 检查——`NaN`、非有限数等非法 JSON 值在任何层都走 `400`，根本到不了器官。其余字段（含全部天气/室内外 op、衣柜管理 op 与两个独立穿脱动作）在工具层不校验：非法值在器官消费侧的表现**因 op 而异，不是统一的"整条跳过"**——多数情况下非法字段被丢弃、合法字段仍生效（如 `seed_starter` 的非法 `pack` 静默回落 `starter`；`configure_moisture` 省略或非法 `config` 会把已有配置**清空**为 `null`；`set_outdoor_weather` 温湿对不全则整动作不生效但 `202` 照回），动作记录始终按队列语义结算为 `applied`——写错了要用 `inspect` 或 `GET /state` 自查，队列回执不会告诉你领域值没变。

#### `set_environment` 的 op 全集（消费者 `organs/body-inputs/climate.ts`）

不带 `op` 的是遗留直写形：成对的 `airTemperatureC`（有限数，°C）与 `relativeHumidityPct`（含边界 `0–100`，`90` 即 90%）当批最后一对完整有效值生效；`indoor` 已单独覆写且在室内时同步室内微环境。带 `op` 的共 14 个：

| op | 载荷字段 | 效果 |
| --- | --- | --- |
| `set_indoor` | `airTemperatureC` + `relativeHumidityPct`（必填成对）、可选 `airSpeedMs` | 覆写室内房间微环境（`source: 'manual'`）；当前在室内时有效温湿立即切换。室外天气**永不覆盖**室内值。 |
| `set_outdoor_weather` | `weather` 省略或为 `null` 时读动作顶层平铺字段；`weather` 非 `null` 时是唯一数据源——普通对象有效即采用，缺半对不能靠平铺补齐，非 `null` 的非对象（`false` / `0` / 字符串 / 数组）使整动作无效、不回落。必填完整温湿对：温、湿各自按「规范名 `??` 别名」独立取值——规范名 `temperature2mC` / `relativeHumidity2mPct` 缺失或为 `null` 才回退别名 `airTemperatureC` / `relativeHumidityPct`；非 `null` 规范名完全遮蔽别名（别名不被读取也不被校验，哪怕是垃圾值）。可选 `windSpeed10mMs`（气象 10 m 风速）、`precipitationMm`、`uvIndex`（UVI，非负）、`shortwaveRadiationWm2`（`W/m²`，非负）、`observationTimeIso`、`fetchedAtMs`、`ttlMs`、`stale`、`source`、`location` | 写入脱敏室外天气快照；**绝不覆盖室内微环境**，仅在暴露到室外时把有效温湿切换到室外观测值。空动作、温湿只给一半或值非法（湿度超 0–100 等）时 `202` 但不生效，`outdoor` 保持原值；注意 `NaN` 不是 JSON-safe 值，根本到不了这一层——队列侧通用 `400` 拦截，只有超界但有限的湿度才走"`202` 静默无效"。raw IP 字段或 IP 地址被工具层整条拒绝；`location` 按 `resolution` 舍入——缺省即坐标级（约四位小数），仅显式 `resolution: "city"` 才舍入两位，不要当城市级粗定位默认。不存储外部体感温度（`apparentTemperatureC`）或花粉（`pollen`），见[天气与晾晒说明](./2026-12-09-weather-drying-odor-and-thermal-layers.md)。 |
| `clear_outdoor_weather` | 无 | 清除室外天气快照；暴露在外时有效温湿回落室内值。 |
| `set_exposure` | `environment`（必填：`indoor` / `outdoor_sheltered` / `outdoor_exposed`）、可选 `rainSheltered` | 切换室内/室外遮蔽/室外露天；外出时强制离床（`inBed: false`、`coverage: 'none'`），进行中的淋浴同轮按外出打断结算。`rainSheltered` 缺省时 `indoor` / `outdoor_sheltered` 为 `true`、`outdoor_exposed` 为 `null`（缺数据不默认淋雨）。 |
| `set_light` | `lux`（必填：有限非负数 `lx` 或 `null`） | 显式设置 `climate.lightLux` 眼位环境照度：数字 ≥0 写入显式照度（`0` 为显式黑暗、区别于 `null`），`null` 清除回“未提供”（`pineal` 回到旧日光/室内光代理）；缺失、负数、非数字等非法载荷在器官侧忽略且不改变状态（工具层不校验该 op，与其它非床/AC climate op 一致）。`pineal` 显式照度下按 logistic drive 施急性抑制并累积有界相位 `circadianPhaseShiftMin`；不由天气/室内外/时间推算。**防梦游边界：** `set_light` 未加入 DSH/OpenClaw 睡眠防梦游豁免，睡眠中经 `body_act` 调用时钩子照常另发 `wake_up`（`reason: 'action'`）；`POST /actions` 与场景回放不经过宿主钩子，可模拟睡眠中灯照。 |
| `enter_bed` | 可选 `duvetType`（`thin_duvet` / `thick_duvet` / `null`）、`coverage`（`none` / `partial_legs` / `full`） | 上床（仅室内有效）。不强制脱衣、不自动入睡、不清空汗湿。非 `none` 覆盖不能配 `duvetType: null`。 |
| `leave_bed` | 无 | 起床/离床，自动清除覆盖态，保留床品与穿着/汗湿。 |
| `select_duvet`（别名 `change_duvet`） | `duvetType`（必填，含 `null`）、可选 `coverage` | 选择或更换薄被/厚被；`null` 即床上不备被（覆盖随之归 `none`）。薄/厚被的 `clo` 与湿阻保持 `unknown`，暂不影响热账。 |
| `cover_duvet` / `pull_back_duvet` | `coverage`（必填：`full` 或 `partial_legs`）、可选 `duvetType` | 在床时盖被或拉回被子；离床状态下整条无效。 |
| `uncover_duvet` / `kick_off_duvet` | 无 | 在床时掀开/踢开被子（覆盖归 `none`）。`kick_off_duvet` 是显式确定性事件，不随机触发，结算只依赖在床与床品状态、不需要先醒来；它在 **DSH 插件**的睡眠防梦游豁免清单中，不会触发 `wake_up` 唤醒——**OpenClaw 插件的豁免清单更窄**（不含 `kick_off_duvet`），睡眠中经 OpenClaw `before_tool_call` 调用时钩子会**另发**一条 `wake_up`（`reason: 'action'`），两条动作 `effectiveAt` 相同、**可在同一轮一起结算**：实测单 tick 同时提交转醒（`wakeEvent: 'action'`）与踢被（覆盖归 `none`）。 |
| `set_ac` | 可选 `on`、`mode`（`cool`/`heat`/`fan`/`dry`/`auto`）、`targetTemperatureC`（`16–30 °C`）、`fanLevel`（`low`/`medium`/`high`/`auto`）、`timerMin`（`0–1440 min`）——**至少提供一个字段**，空 op 工具层直接 `400` | 只记录虚拟空调配置，**绝不改写实际室温**；要降室温请另发 `set_indoor`。 |
| `inspect` | 无 | 见下文 describe/inspect 机制（返回当前有效温湿、`lightLux`、`indoor`、脱敏 `outdoor`、`exposure`、`bed`、`ac` 与 `beddingCatalog`）。 |

#### 独立动作 `wear_layer` / `remove_layer`（消费者 `organs/body-inputs/clothing.ts`）

这两个是**独立动作类型，不属于 `wardrobe` 的 op 体系**（`describe` 的 op 名单里没有它们：对 `wardrobe` 查 `name: "wear_layer"` 返回 `404`；直接提交 `{type: "wear_layer", op: "describe"}` 不短路、只作为普通动作入队被忽略 `op`——见下文披露机制）。双通道语义：

- **实例通道**：`wear_layer` 带 `instanceId` 穿上衣柜中已有单件（不在穿才生效；模板声明了热层时同步 `wornLayerIds`）；`remove_layer` 带 `instanceId` 脱下在穿单件，可选 `targetLocation`（`stored` / `laundry` / `drying`）与 `dryingContext`——缺省落位按清洁度决定：`washed_wet` → `drying`、`sweaty` / `soiled` → `laundry`、其余 → `stored`。脱下不清空皮肤汗湿，衣物原样保留自身含水量与清洁状态。
- **遗留层通道**：`layerId`（`tshirt` / `jacket`）只维护热交换层列表 `wornLayerIds`，`remove_layer` 的遗留通道**不接受落位参数**（附带了也被忽略）。穿重复项、脱未穿项与未知 ID 都是合法动作但无领域效果；非法载荷（如非字符串 `layerId`）整条无效。`wornLayerIds` 为 `thermoregulation` 提供原有干交换/蒸发倍率。逐件衣物另按覆盖、内外层和湿度影响冷热；短袖和夹克与旧热层共用一次贡献。

`dryingContext` 是晾晒环境声明，枚举 `indoor` / `outdoor_sheltered` / `outdoor_exposed`，**仅在目标落位为 `drying` 时生效**，省略、`null` 或非法值一律归 `null`（未知环境）——没有"缺省挂室内"兜底。它决定按 tick 自然干燥读哪份环境：室内晾晒读室内微环境（未单独覆写时回落遗留温湿），室外晾晒读 `climate.outdoor`；露天晾晒在降水 `> 0` 时暂停（`paused_rain_exposure`），且仅当显式配置接雨率 `outdoorRainCatchGPerMmPerMin` 才向 `otherG` 计雨水。自动扣水门槛：`configure_moisture` 的 `garmentEvaporationRateGPerMin`（普通数值或按实例/模板/单纤维映射）对在穿衣逐轮生效；晾晒位衣物再按 `dryingRatesGPerMin` 的对应环境键（优先）或同一蒸发速率、且对应环境已知时才逐轮扣减。自然干燥按 `dryingContext` 分三种情形：

- **`indoor`（室内晾晒）**：室内环境**恒可判定**——`resolveIndoorClimate` 优先读单独覆写的室内微环境，缺失时回落遗留温湿对，再缺失用兼容默认 `25 °C / 50%`（`organs/body-inputs/climate-state.js`），因此只要有适用速率就逐轮扣减。
- **`outdoor_sheltered` / `outdoor_exposed`（室外晾晒）**：要求 `climate.outdoor` 存在且温湿为有限数——**只查温湿齐备，不查 `stale`**：过 TTL 的快照（`stale: true`）照常驱动扣水，真正没有室外快照或温湿缺失才让环境判为未知，此时连 `garmentEvaporationRateGPerMin` 兜底也不扣水，保持 `uncalibrated_unknown`、零扣减，不虚构干燥时长或湿度倍率。
- **`null`（未知环境）**：环境判定为"恒已知"——通用 `garmentEvaporationRateGPerMin` 兜底照样逐轮扣减，只是 `dryingRatesGPerMin` 没有对应环境键可用（`null` 不匹配任何环境键）。

`configure_moisture` 的字段形态：`dryingRatesGPerMin` 与 `outdoorRainCatchGPerMmPerMin` 两个子对象必须显式标 `status: "design"` 才被接受；比例字段分两型——`coveredBodyAreaFraction` / `skinEvaporationFraction` 只收裸数值，`zoneWeights` / `zoneAreaM2` 只收逐分区映射（裸数值直接丢弃），误把比例包成 `{status: "design", value: ...}` 按无效输入丢弃；速率字段含义与形态：`skinToGarmentTransferFraction` 是皮肤汗液转入衣物的**比例（限 0–1，映射条目同样受限）**，`garmentEvaporationRateGPerMin` 是蒸发**速率 g/min（非负、无上限）**；两者都可给裸数值或映射，映射按 `instanceId → templateId → 单一纤维` 顺序命中，**无效条目仅被忽略、不影响后续键命中**（实例键包装无效仍可命中模板速率）。**误包 `{status: "design", value: 0.5}` 不会报无效，而是被当成含 `value: 0.5` 条目的映射**（两字段同传时实测各自存为 `{value: 0.5}`）——`value` 不匹配任何实例/模板/纤维键时等价于死配置（该件衣物按无速率处理）；注意比例字段有 0–1 上限，`value: 2` 的包装在传递比例上会整字段归 `null`、在蒸发速率上仍保留 `{value: 2}`，判断配置是否被丢弃时别用 `2` 举例。汗液入账与传递是两个不同条件：**汗量入账**只要求配置非空且 `zoneWeights` 非空——`sweatInG` 与 `sweatUncoveredG` 照计；缺 `coveredBodyAreaFraction`（或值非法）时它归 `0`，全部汗量计入 `sweatUncoveredG`，**进皮肤分区与衣物转移为零**（实测 `{zoneWeights: {chest: 1}, garmentEvaporationRateGPerMin: 2}` 配 4 mL 汗：`sweatInG` / `sweatUncoveredG` 各增 4，衣物零转移）。要汗量真正落到皮肤/衣物，`coveredBodyAreaFraction` 与 `zoneWeights` 必须成对有效。配置整体存活的条件是五组键至少一组有效（汗液传递对、`dryingRatesGPerMin`、`garmentEvaporationRateGPerMin`、`outdoorRainCatchGPerMmPerMin` 或 v0.3 `exposure`）——**只给汗液比例字段不算有效键组**，全组无效时整个配置回落 `null`（等同清空）。干燥判定读**轮初**气候快照，同轮的 `clear_outdoor_weather` 等变更最早下一轮才影响干燥。携带 `dryingContext` 的 op 有五个：`add` / `remove` / `hang` / `move` / `wash`（`wear` 与 `wear_layer` 穿上时一律清空晾晒上下文）。`moistureLedger` 记账口径：汗量入账见上（`zoneWeights` 非空即计），淋雨入账依赖显式接雨率配置；`dry_garment`、淋浴冲淋与洗衣的显式水量记账与配置无关、始终入账。

**v0.3 双向暴露模式（`exposure` 键）**：配置含 `exposure`（哪怕 `{}`）即整组切换到设计模式——上段冻结旧式定量回放路径不再生效，汗液传递改用逐区带方向有限通量与容量级联（`transferFractionPerMin` 显式 `0` = 不透层、截断向外渗透，逐件映射中未列出的层跳过不参与链条；细节与全部 design 默认见[部位 README v0.3 章节](../organs/body-inputs/README.md)）；不含 `exposure` 的显式配置维持冻结模式，数值逐位不变。`exposure` 内标量键缺失/undefined/null 并入 design 默认、显式 `0` 照实生效；`zoneWeights`/`zoneAreaM2` 只在 `exposure` 内读取（顶层同名键属冻结路径），一旦显式给出对象就只有列出的分区参与，未列出分区面积/权重为 0，两者完全未给出才用全套默认；权重和为 0 时整个 `exposure` 无效。`exposure` 自成一组有效键组——单给 `exposure` 即可让配置存活。归一化后的 `zoneWeights`/`zoneAreaM2` 写回 `exposure` 自身，轮次间再归一化逐位一致。污染（皮脂/皮屑/尘）入账与异味 design 代理不要求任何配置，但对缺 `soil` 键的旧档实例不生效（`odor` 恒 null）。

#### `wardrobe` 的 op 全集（消费者 `organs/body-inputs/clothing.ts`）

共 18 个。管理类 9 项：`seed_starter`（可选 `pack`：`starter` 6 件 / `feminine` 6 件 / `all` 12 件，幂等补齐、不覆盖已有实例）、`add`（`instanceId` + `templateId` 必填，可选 `label` / `location` / `dryingContext`）、`wear` / `remove` / `hang` / `move` / `wash` / `dry_garment`（`evaporateG` 显式手动蒸发量）与 `configure_moisture`（`config` 为显式 `design` 湿度/干燥参数，`null` **或省略**都清空恢复默认关闭，且省略/非法 `config` 会清掉已有配置——字段形态与键组有效性见上段）；淋浴与皮肤 4 项：`start_shower` / `end_shower` / `wipe_skin` / `rinse_skin`（淋浴仅室内、离床、清醒且已显式脱衣可开始，**不设时长/倒计时**——`durationMin`/`duration`/`timerMin` 会被工具层拒绝——持续至显式 `end_shower` 或入睡/上床/外出/运动/穿衣打断）；只读 5 项：`inspect` / `look` / `touch` / `smell` / `self_touch` 见下。模板目录与证据边界见[衣柜 v0.1 说明](./2026-12-09-wardrobe-v01-and-moisture.md)与[天气/晾干/保暖层接口](./2026-12-09-weather-drying-odor-and-thermal-layers.md)。

#### 渐进式披露：`op: "describe"` 与 `op: "inspect"`

`body_act` 在绑定和启停检查后，直接读取已提交的状态。衣柜的 `describe`、`inspect`、`look`、`touch`、`smell`、`self_touch` 都是同步查询，DSH 和 OpenClaw 的防梦游钩子均豁免。`set_environment` 查询的防梦游豁免仅在 DSH 入口生效。

- `op: "describe"`：不带 `name` 时返回该类型全部 op 的完整规格（`parameters` + 示例）；带 `query` 时只回轻量摘要（`name` / `summary` / `readOnly` / `executeVia`）；带 `name` 返回单个 op 规格，未知 op 返回 `404` 并附 `availableOps` 全名单。这是 LLM 在运行时发现上述 op 与 `dryingContext` 等参数的**唯一渠道**——`body_act` 的 JSON schema 不逐字段声明它们（靠 `additionalProperties` 透传）。注意 `describe` 只覆盖 `set_environment` / `wardrobe` 两个类型的 op 体系：对 `wardrobe` 查 `name: "wear_layer"` 会 `404`（它是独立动作，不在 op 名单里）；直接提交 `{type: "wear_layer", op: "describe"}` 则**不会**短路，只作为普通动作入队（`202`，`op` 字段被 `clothing` 忽略）。
- `op: "inspect"`：`set_environment` 返回有效温湿、`lightLux`、`exposure`、床/被子、虚拟空调与床品目录（`inspectBedAcState`；室内外分项用 `GET /state`）。`wardrobe` 返回角色可见的衣柜摘要，按需传 `includeCatalog: true` 查模板。精确状态由管理端 `GET /state` 或 `inspectWardrobeState` 读取。
- `wardrobe` 的 `look` 查看外观，`touch` 触摸布料，`smell` 近闻气味。摸、闻须传 `instanceId`，可选 `zone` 指定部位。查询结果按可接触范围给出线索，精确水量、洗涤历史和异味分值由模拟端保管。
- `wardrobe` 的 `self_touch` 只读触摸自身一处身体分区：必填 `zone`（12 个体感分区 `chest` / `abdomen` / `upperBack` / `lowerBack` / `shouldersArms` / `hipsThighs` / `lowerLegs` / `head` / `face` / `neck` / `hands` / `feet`），缺省或非法返回 `400`。按九衣物分区（七皮肤区 + 头/足配件位）的在穿栈最外层判定 `surface`（`garment` 或 `skin`）；多层衣物只反馈实际接触的最外层，被遮住的内层不出现名称或水量；旧式 `wornLayerIds` 未被等价在穿实例覆盖时记为 `legacyLayer` 且触感未知，不误报裸皮。输出按定性档位给出 `garmentTouch`（`contact` / `dampness` / `sticky` / `greasy`）或 `skinMoisture`（`level` `dry`/`damp`/`wet`/`soaked`/`unknown`、`scope` `zone`/`body`/`null`、`basis`、`sticky`；`greasy` 恒 `null`）与 `temperature`（`cold` / `heat` 档位，缺失为 `basis: "unknown"`）；默认 `moistureConfig: null` 时分区水账为空不会报干爽，而会回退全局 `interoception.sweatDampMm` 并明确标记 `scope: "body"` 与 `basis: "whole_body_sweat_proxy"`；头/面/颈/手/足无局部皮肤水账，缺数据返回 `unknown`。不读取体脂率或体成分，不建软硬/厚度/敏感度/皮脂模型；不写存档、不入队、不唤醒。

```json
{"type":"wardrobe","op":"inspect","includeCatalog":true}
{"type":"wardrobe","op":"add","templateId":"maid_dress_design","instanceId":"dress"}
{"type":"wardrobe","op":"wear","instanceId":"dress"}
{"type":"wardrobe","op":"look","instanceId":"dress"}
{"type":"wardrobe","op":"touch","instanceId":"dress","zone":"chest"}
{"type":"wardrobe","op":"smell","instanceId":"dress"}
{"type":"wardrobe","op":"self_touch","zone":"hands"}
```

穿衣、洗衣等写入在下一轮结算；同轮换装先脱再穿。需要模拟汗、雨穿透时，先用 `{"type":"wardrobe","op":"configure_moisture","config":{"exposure":{}}}` 启用设计参数。每件衣物独占一组部位与细层，跨槽冲突将整件拒绝，保留原穿着。例：女仆裙可搭围裙、含足连体黑丝、发箍和鞋；连体泳衣与分体泳裤争用下身泳装位。

`body_state` 传 `focus:"clothing"` 看当下最明显的至多两条穿着感。感觉来自每款的接触属性、内搭遮隔、分区含水和活动强度。穿换、运动或沾湿造成显著变化时，只往绑定会话被动送一句（至多四十字）；默认冷却二十模拟分钟，稳定后适应。常规上下文只列短穿着摘要及已有不适。温度焦点 `focus:"temperature"` 另给最明显的局部冷、热感，`focus:"bowel"` 查看当前腹部不适、便意或刚排便的感受。

这些查询只在宿主工具层存在：直接 `POST /actions` 提交 `describe` / `inspect` / `look` / `touch` / `smell` / `self_touch` 不会被任何器官消费，等同无效载荷（`202` 入队后静默无效果）——**查询必须走 `body_act`**，例如（`body_act` 入参，省略会话字段）：

```jsonl
{"type":"wardrobe","op":"describe","name":"hang"}
{"type":"set_environment","op":"inspect"}
{"type":"wardrobe","op":"describe","query":"dry"}
{"type":"wardrobe","op":"self_touch","zone":"chest"}
```

写入类动作可以直接 `POST /actions`（HTTP 例子省略会话字段）。**每行都是独立场景**——多行连发时注意顺序耦合：例如 `set_exposure` 切到室外后，`enter_bed`（仅室内有效）不再生效，要先切回 `indoor`：

```jsonl
{"id":"room","type":"set_environment","airTemperatureC":32,"relativeHumidityPct":90}
{"id":"room-v2","type":"set_environment","op":"set_indoor","airTemperatureC":23,"relativeHumidityPct":48}
{"id":"weather-1","type":"set_environment","op":"set_outdoor_weather","weather":{"temperature2mC":8,"relativeHumidity2mPct":92,"windSpeed10mMs":9.5,"precipitationMm":3.4,"source":"manual"}}
{"id":"out-1","type":"set_environment","op":"set_exposure","environment":"outdoor_sheltered"}
{"id":"bed-1","type":"set_environment","op":"enter_bed","duvetType":"thin_duvet","coverage":"full"}
{"id":"ac-1","type":"set_environment","op":"set_ac","on":true,"mode":"cool","targetTemperatureC":24,"fanLevel":"low","timerMin":120}
{"id":"light-1","type":"set_environment","op":"set_light","lux":300}
{"id":"tshirt-on","type":"wear_layer","layerId":"tshirt"}
{"id":"jacket-on","type":"wear_layer","layerId":"jacket"}
{"id":"jacket-off","type":"remove_layer","layerId":"jacket"}
{"id":"seed-1","type":"wardrobe","op":"seed_starter","pack":"starter"}
{"id":"wear-1","type":"wear_layer","instanceId":"starter-cotton-tshirt"}
{"id":"off-1","type":"remove_layer","instanceId":"starter-cotton-tshirt","targetLocation":"drying","dryingContext":"outdoor_sheltered"}
{"id":"wash-1","type":"wardrobe","op":"wash","instanceId":"starter-polyester-shirt","rinseWaterG":30,"dryingContext":"outdoor_sheltered"}
```

日常路径：**穿脱用 `wear_layer` / `remove_layer` 带 `instanceId`**（或在穿多件时先 `op: "describe"` 查 `wear`/`remove` 规格）；遗留 `layerId` 形只用于旧场景的热层兼容。温度必须是有限数，湿度为含边界的 `0–100`（`90` 表示 90%）。`climate` 的遗留直写只取当批最后一对完整有效值；`clothing` 按队列顺序维护有序唯一 ID。动作仍走原绑定、暂停、整轮提交与 ID 回执；记录保留时同载荷重试复用回执，异载荷冲突；裁剪后不保证去重。`queued` / `applied` 只描述队列，不保证领域值变化。第 N 轮提交的输入最早影响第 N+1 轮计算。

没有存档时，`climate` 整对采用已启用部位的 `initialState`；三份主清单仍为 25 °C / 50% RH，`lightLux` 默认 `null`（未提供）。旧档在补算和重试前按原存档字段是否存在来补缺项：缺湿度填 50%、缺衣层填 `[]`、缺 `lightLux` 补 `null`，不沿用新身体的场景预设。只有旧档缺气温才检查存档 `parameters` 的 `skin.sweat.ambientTemperatureC` 与 `thermoregulation.ambientTemperatureC`。无有限覆盖取 25 °C；仅一值或同值沿用；冲突选择体温侧以保留旧干梯度，`startup.climateTemperatureMigration` 记录皮肤旧值、体温旧值与选择。已有气候、衣着、核心温和实汗不会被旧参数重写；两旧键仅留作迁移，以后用场景动作改气温。

发热与黄体是两个独立偏移通道。`feverDrive`（`organs/human-organs/immune/fever-drive.ts`，三份主清单与选配脂质清单均已加载）是可选 manifest owner，只写自身 4 字段并发布非负有限 `setpointOffsetC`（°C 温差）；它只接受显式结构化动作 `set_inflammation`（`severity` 必填有限 `[0,1]`，`0` 为清除；`durationMin` 可选有限 `>=0`，省略或 `0` 为持续、`>0` 定时到期），不从文本、关键词、衣着或环境推断，不加入翻译官可译类型，也没有 `actionContracts`（非法动作在本域内忽略，Gateway 仍回 202，状态不变）。同轮多个合法动作按顺序最后者覆盖；升温/降温半时 `45/90 min`、`maxSetpointOffsetC = 1.5 °C` 均为 `design`，峰值量级只参考 `SRC-HARMON-2021` / `SRC-PERNERSTORFER-1999` 方向边界，不是人体拟合。无病原体、免疫细胞/细胞因子、PGE2、退热药或临床分度模型。普通状态走 `io.read`；`io.readPublished(id)` 只返回**本次运行上一成功轮**已启用部位通过 `io.write` 实际提交的冻结值，上一成功轮未写则返回 `undefined`。失败不推进该有效期；启动补丁可更新普通快照但不替换已提交的发布。重启清空发布记录，首个补算/重试轮不沿用旧发热信号；保留核心温与已付实汗。

`lutealSetpointOffsetC` 是体温自身每轮从轮初 `ovaries.progesteroneNmolL` 即时计算的第二个偏移：`lutealSetpointOffsetMaxC × clamp((P4 − floor) / (ceiling − floor), 0, 1)`（默认 `0.3 °C` 上限、`2/20 nmol/L`）；上限为 `prior`（`SRC-STEPHENSON-1985` 摘要），floor/ceiling 为 `design`；无 `ovaries` 或读数缺失/非有限/非正按 0，不按 `phase` 门控，也无昼夜振幅交互、夜间放大或雌激素修饰。`effectiveSetpointC = setpointC + feverSetpointOffsetC + lutealSetpointOffsetC`，`setpointC` 仍是不含两偏移的昼夜/睡眠基线；`skin`、`interoception`、`lungsVentilation` 都读上一成功轮体温已采用的发热与黄体偏移，先按旧昼夜/活动阈值选档，再加两偏移各一次（不重复加、不切夜间档）。HPA 与 `autonomic` 冷响应仍读基线；本次不把发热或黄体接入 `heart`、`sleepinessMm`、HPA 或 `autonomic`（证据只有方向、无定量系数）。

例如第 N 轮发热源写正值、第 N+1 轮沉默：体温第 N+1 轮采用该值，第 N+2 轮回零；皮肤、冷热感和热喘读上一轮体温已采用值，所以第 N+2 轮仍反映该偏移，第 N+3 轮才回零。持续生效需要每轮发布，再发布可重新生效。黄体偏移不受发布采用延迟影响，随轮初 P4 即时映射。衣层参数见[输入 README](../organs/body-inputs/README.md)，工程回放与不可比较项见[验收记录](../organs/body-inputs/thermal-replay.md)。

### 循环、体温调节与消化反馈补充（当前模块）

- **循环（`heart` + `blood` + `kidney` RAAS 代理）：** `heart/heart.ts` 读轮初活动强度、`autonomic.sympatheticMm`、`sleep` 副交感下调与 `blood.bloodVolumeMl`，算 `drive = sleepBase + max(activityGain × intensity, sympatheticDriveGain × effectiveSympatheticMm)`、`preloadFactor = clamp(bloodVolumeMl / 5000, 0.5, 1.15)`、`strokeVolumeMl = clamp(70 × (1 + 0.2 × (drive − 1)) × preloadFactor, 30, 140)` 与 `cardiacOutputMlMin = heartRatePerMin × strokeVolumeMl`（清醒静息 `70 × 70 = 4900`，睡眠期下调至约 55–60 bpm，惊醒时交感飙升拉高心率）；M93 起若 `heart.parasympatheticRateGain` 显式非 `null`（默认 `unset/null` 关闭），轮初清醒且本轮非有效睡眠时另读轮初 `autonomic.parasympatheticMm`（缺失按参考 20 mm，非法抛错不写）按 `paraFactor = clamp(1 − gain × max(0, parasympatheticMm − parasympatheticReferenceMm), 0.2, 1)` 单侧乘入心率，并把清醒心率下限改用 `minAwakeHeartRatePerMin = 45 /min`（睡眠仍用 42；睡眠/入睡/醒来轮跳过制动，避免与睡眠底盘双计）；SV/CO/ANP 公式不变。另按轮初 `bodyFluid.plasmaVolumeMl` 写 ANP 相对水平 `anpRelative`（目标 `clamp(1 + 0.5 × (PV / 2500 − 1), 0.2, 3)`，滞后 `1440 min`，`design`；缺 `bodyFluid`/字段按参考容量，字段非法抛错不写）。`blood/blood.ts` 在 `bodyFluid` 加载时优先把 `bloodVolumeMl` 耦合为 `clamp(5000 × bodyFluid.plasmaVolumeMl / 2500, 2500, 6000)`，旧档缺 `plasmaVolumeMl` 时回退 `clamp(5000 × bodyFluid.waterVolumeMl / 30000, 2500, 6000)`（分母随 `bodyFluid.referenceVolumeMl` 覆盖；钳位按体重缩放；未加载 `bodyFluid` 时保留自身状态），按 `referenceCardiacOutputMlMin = 4900` 与 `autonomic.sympatheticMm` 轻度血管收缩加成推出 `systolicMmHg` / `diastolicMmHg`（首轮静息精确 `120 / 80 mmHg`）、`oxygenDeliveryMlMin`、`maxOxygenDeliveryMlPerMin` 与 `gfrMlMin`（新增 `blood.referencePlasmaVolumeMl = 2500` 参数，`design`）；`gfrMlMin` 在血容量比值钳位 `[0.5, 1.2]` 之上乘睡眠门控昼夜因子 `1 − 0.165 × cos(2π × (localHour − 3) / 24)`（仅轮初 `sleep.sleeping === true` 且 `io.wallTimeMs` 有效时，清醒恒为 1，`kidney` 与 `bloodCalcium` 共享同一读数）。正常 `kidney/urine-production.ts` 除产尿请求外还读轮初 `bodyFluid.ecfWaterMl` / `plasmaSodiumMmolL`、`heart.anpRelative` 与 `adrenal.aldosteroneRelative`，写 `reninRelative`、`angiotensinIIRelative`（慢变量）、`urineOsmolalityRequestMOsmKg`、`urineSodiumRequestMmol`、`urinePotassiumRequestMmol`（`urine-production.parameters.json` 由 4 项扩到 30 项，全部 `design`；两个 DI 变体仍只写旧 `urineProductionRequestMl` 字段）；`bodyFluid` 按实付水量比例与可用池扣尿钠/尿钾并写 `urineSodiumMmol` / `urinePotassiumMmol`。RAAS/ANP/醛固酮、尿渗与尿钠钾均为相对水平/请求代理，不是真实激素 pg/mL/pmol/L、实测尿渗或临床分级；血压代理链路更新为 `bodyFluid.plasmaVolumeMl`（旧回退 `waterVolumeMl`）→ `blood.bloodVolumeMl` → `heart.preloadFactor` / `kidney.gfr`，`heart.cardiacOutputMlMin` → `blood` 血压。详见 [`heart`](../organs/human-organs/heart/README.md) 与 [`blood`](../organs/human-compartments/blood/README.md)。
- **体温调节（`thermoregulation`）：** 氧耗与寒战供热。基础与舒张导度先乘旧衣层干倍率，再串联具备附加干热阻的在穿单件，按带符号温差交换热量。每件只计一次，跨槽也一样。蒸发只用轮初已付实汗中可蒸发的部分。净热积分更新核心温度，钳到 `[25, 45] °C`；昼夜及睡眠 `setpointC` 与发热偏移、黄体偏移分别发布；`effectiveSetpointC = setpointC + feverSetpointOffsetC + lutealSetpointOffsetC`。`regionalThermal` 记录各部位可逆的冷、热感，`thermalExposure` 记录环境段与核心温度趋势。穿换或改变气温先结算，下一轮热账才读到；回暖时身体仍可能继续降温。`focus:"temperature"` 按实际变化给出局部体感、调温和趋势，具体见[热账字段与参数](../organs/human-organs/brain/README.md#thermoregulation)、[衣柜与湿度回放](./2026-12-09-wardrobe-v01-and-moisture.md)及[天气、晾晒与保暖层](./2026-12-09-weather-drying-odor-and-thermal-layers.md)。
- **消化链闭环反馈与乳糖延迟反应：** `stomach` 排空速率乘 `1 − 0.5 × clamp(duodenum.nutrientExposure, 0, 1)`；`stomachGhrelin` 在含能摄入当轮改为分级下调 `clamp(min(current, nadir) − suppression, 0, peak)`（`suppression = 0.3 × mechanical + 0.3 × exposure + 0.4 × energyKcal / 250`）；`smallIntestine` 水吸收随 `waterDeficit` 微调、碳水吸收随高血糖浓度梯度负反馈减缓。明确已知乳糖（`recordedNutrition.fields.lactoseG.status === 'known'`）沿 `stomach.lactoseG` → `smallIntestine.lactoseG`（按独立 `design` 消化比例与速率上限分流）→ `colon.unabsorbedLactoseG` 守恒传递，经结肠发酵延迟产气并按独立 `design` 个体敏感度输出 `bloatingMm` / `borborygmiMm` / `discomfortMm` 后自然恢复（未知乳糖不臆测入链；详见 [乳糖吸收不足最小工程模型](./2026-12-08-lactose-malabsorption.md)、[`stomach`](../organs/human-organs/stomach/README.md)、[`small-intestine`](../organs/human-organs/small-intestine/README.md) 与 [`colon`](../organs/human-organs/colon/README.md)）。
- **离线重放工具：** [`tools/replay.mjs`](../tools/replay.mjs) 默认重放固定 5 模块 P0/P1 子集（含历史 `stomach/motility.ts`）以保持与既有用例兼容；传入 `--manifest [path]`（未指定路径时默认 `body-modules.json`，也可传入 `body-modules.male.json` / `body-modules.female.json` 与 `--signals`）即可用场景数据运行完整清单，复用 Gateway 的心跳脚本、操作结算与 `io.readPublished` 规则；重放与 Gateway 同用 `readManifest`，因此同样会自动合并同目录 NSFW 包。清单回放从模块初始值和场景基线开始，使用清单的 `scriptTimeoutMs`，跳过启动脚本。可选传入 `--start-time`、`--timezone`、`--profile`、`--parameters`（或在场景 JSON 中配置同名顶层字段）以设定起始时刻、时区与个体参数，并支持场景动作引用固定套餐 `presetId`；省略新项时行为与输出结构不变（详见 [固定套餐、营养记录与离线回放说明](./2026-12-08-intake-presets-and-replay.md)）。
- **场景文件格式契约：** `scenarios/*.json` 输入场景中，[`tools/replay.mjs`](../tools/replay.mjs) 与 [`tools/verify-m6-insulin-response.mjs`](../tools/verify-m6-insulin-response.mjs) 共用 [`tools/scenario-actions.mjs`](../tools/scenario-actions.mjs) 校验并展开 `protocol.actions`：第 t 轮投递 `atMin = t − 1` 的动作，非整数、`atMin < 0` 或 `atMin >= maxRound`（窗外）**直接报错**；带 `presetId`/`mealId`/`foodId`/`items`/`description` 的摄入动作严格限定 `eat`/`drink`、拒绝冲突数值覆盖或未知同级键、按确定性目录展开并校验未命中/错误；直接数值 `eat`/`drink` 强制通过 `readIntakePayload` 校验（并拒绝未知同级键）；非摄入动作（`set_environment`/`wardrobe`/`exercise`/`sleep`/自定义）继续透传扩展字段。`replay` 还消费 `id`、`baseline`（严格两段 `部位.字段`，校验部位已加载且字段已声明，拒绝 1 段或 3+ 段深层路径）、`observe.atMin` / `observe.postMealMin`（合并为非负整数观察时点集，零点恒为 t=0）、`observe.signals`、`startTime` / `timezone` / `profile` / `parameters`。`--signals` 在 `--manifest` 与 legacy 两种模式下均生效，裸 `--signals` 或空列表会报错，且所有观察信号均校验两段 `部位.字段` 已加载并声明（legacy 模式若查 `glucose.*` 等未加载模块会明确报错并提示加 `--manifest`）。`replay` 中仅元数据键 `source`、`note` 与 `expected`（无任何自动比较器，仓内仅 `m1-liquid-meal-levine-355` 保留非空 `expected`）不参与仿真；`baseline` 覆盖每轮重算读出时仍仅活到 simMin 0，且不做跨器官守恒校验。`tools/verify-m6-insulin-response.mjs` 允许 `id`/`protocol`/`observe`（仅 `atMin` 与 `signals`，拒绝 `postMealMin`）、元数据 `source`/`note`/`expected` 以及 `startTime`/`timezone`（已实际消费，使 `breakfast-*.json` 套餐场景可正常跑通），**直接拒绝** `baseline`/`profile`/`parameters` 与未知顶层键，时长由显式 `durationMin` 控制。`*.result.json` 是 verify-m6 的**输出存档**（schema 与输入场景不同），由 `test/organs.m6-insulin-response.test.mjs` 做完整对象一致性校验（`assert.deepEqual(result, recorded)`，覆盖 `comparison`、`summary`、`timeSeries`、`parameterDiff`、`initialStateIdentical`、`moduleCount`、`schemaVersion` 与 `scenario`），不是回放输入。
- **离线参数拟合与独立验证框架（[`docs/model-validation.md`](./model-validation.md)）：** 在 [`tools/model-validation/`](../tools/model-validation/) 与 [`benchmarks/`](../benchmarks/) 上提供 [`tools/validate-benchmark.mjs`](../tools/validate-benchmark.mjs)（严格白名单 schema 与 `source-index.csv` 一致性校验）、[`tools/compare-trajectory.mjs`](../tools/compare-trajectory.mjs)（同初始状态/动作/时间基准/manifest 下的基线与候选参数轨迹对比）、[`tools/fit-development.mjs`](../tools/fit-development.mjs)（仅限 `development` 数据集的确定性离散坐标搜索，只产出 `fitted_dev` 候选报告、不写参数文件）与 [`tools/validate-independent.mjs`](../tools/validate-independent.mjs)（独立验证资格审计与预指定计划门禁，阻止 `results_seen` 或与训练集重叠的数据，且不自动晋升 `validated`）；[`lib/parameters.js`](../lib/parameters.js) 同步在运行时校验参数 `status` 六档枚举与 `prior`/`fitted_dev`/`validated` 的非空 `source` 要求。

### 本地生物节律、睡眠生理、自主神经与三档通知（当前模块）

- **本地时钟与多激素昼夜节律混合（`lib/circadian.js`）：** `pineal/melatonin.ts`、`testes/testosterone.ts`、`brain/hypothalamus-endocrine.ts`（CRH 晨峰夜谷）与 `brain/thermoregulation.ts` 基于 `io.wallTimeMs` 与运行环境本地时区（支持存档 `profile.timezoneOffsetMin` 与参数 `phaseShiftHours`）对齐当地钟点；默认启用的 `brain/hypothalamus-adh.ts`（本地钟表 `circadianPeakHour`，无 `phaseShiftHours`）与 `blood/blood.ts`（睡眠门控 GFR，`gfrCircadianPeakHour`，仅 sleeping 分支）也使用同一时钟源与 `profile.timezoneOffsetMin`；停机超 12h 或休眠重连后即刻对齐当前本地相位。`pineal` 另在显式 `climate.lightLux` 下维护有界相位状态 `circadianPhaseShiftMin`（±180 min，重启接续），按 `prcCriticalHour`、正弦 PRC 与 logistic 照度 drive 累积并移动昼夜曲线相位；缺省输入时相位不变且走旧代理。
- **睡眠节律、分期与睡眠下调（`sleep` / `brain/sleep.ts`）：** 处理 `actionTypes = ['sleep', 'wake_up']`，写 `sleeping`、`sleepPressureMm`（0–100 mm）、`sleepDurationMin`、`sleepStage`（`'awake' | 'light' | 'deep' | 'rem'` 90 min 周期）、`sleepInertiaMm`（醒后半衰期 20 min 衰减）、`wakeEvent`（`'none' | 'natural' | 'action' | 'important' | 'startle' | 'speech'`）与 `sleepOnsetDriveMm`（0–100 mm 入睡驱动代理，轮末清醒时 `clamp(sleepPressureMm + 热调制, 0, 100)`，睡中等于 `sleepPressureMm`）。热调制只读轮初 `thermoregulation` 的 hands/feet/chest 代理皮温（`dpgProxy = (hands+feet)/2 − chest`）与 `heatBalance.vasodilationConductanceKcalMinPerC`；两个增益参数 `sleep.thermalOnsetDpgGainMmPerC`、`sleep.thermalOnsetVasodilationGainMmPerKcalMinPerC` 默认 `unset/null` 关闭（此时 `sleepOnsetDriveMm` 逐轮精确等于 `sleepPressureMm`，旧轨迹不变），开启后远端温暖/高血管舒张导度→更高入睡倾向、冷肢→负方向（方向依据摘要级 `SRC-KRAUCHI-2000`/`SRC-KRAUCHI-2007`/`SRC-PACHE-2001`/`SRC-HAGHAYEGH-2019`，无定量斜率；`SRC-RAYMANN-2008` 仅旁证，不改 `sleepStage`）。`sleepPressureMm`、`sleepStage`、自然醒与 `wake-evaluation.ts` 判据不读该调制；`interoception.sleepinessMm` 优先读 `sleepOnsetDriveMm`（缺失回退 `sleepPressureMm`）。深睡加速压力恢复（1.3x），`bloodOxygen`、`heart`、`lungsVentilation` 与 `thermoregulation` 在睡眠期间读取 `sleep` 做生理性下调，`blood` 读取轮初布尔 `sleeping` 作为 GFR 昼夜因子的门控（不读 `sleepStage`）；若睡眠中命中 `wake-evaluation.ts` 的高危惊醒（`startle`）、抬高后的重要门槛（`important`）、主动行为（吃/喝/如厕/运动/性）或 `wake_up`，同轮退出睡眠并写出 `wakeEvent`。`wake_up` 支持两个可选输入：`reason`（`'speech'` 表示被说话输出唤醒，`'action'` 表示被行为唤醒；转醒时 `'speech'` 写入 `wakeEvent`，其余取值与缺省一律按 `'action'`）与 `startle`（`true` 时强制走惊醒路径——交感飙升、`wakeEvent` 记为 `'startle'`，惊醒判定先于同轮动作序列，压过同轮再入睡的 `sleep` 动作与 `reason`；清醒时携带被忽略）。`wakeEvent` 只在**轮初处于睡眠**的转醒时写出——轮初已清醒时再入睡又醒来该字段仍归 `'none'`，清醒时的裸 `wake_up` 同样无记录。`reason` 由 `wake-evaluation.ts` 单点读取；`startle` 由 `wake-evaluation.ts` 与 `heart/heart.ts` 各自独立读取（后者用于惊醒当轮心率下限，两处都是 `=== true` 严格判定）。`wake_up` 不在翻译官可译类型中，`reason`/`startle` 只能显式传参携带，自然语言 `description` 无法产生；宿主代码不生产 `startle`，它是留给调用方的显式契约。**未建模：** 真实脑电波形、REM 梦境内容、长期睡眠剥夺损伤、自动入睡与真实入睡潜伏期（SOL）计时器/自动缩短睡眠动作延迟、睡眠中皮肤加温改睡眠深度、实测皮肤血流/DPG 校准。
- **自主神经系统（`autonomic` / `brain/autonomic.ts`）：** 维护 `sympatheticMm`、`parasympatheticMm`、`startleActive` 与 `posture`（`'supine' | 'sitting' | 'standing' | null`，初值 `null`；32 项参数：22 项旧 `design` 加 10 项 M93 参数其中 `autonomic.baroreflexGainScale` 为 `unset/null` 总门控、其余 9 项 `design`/`source: null`，`autonomic.baroreflexReferencePlasmaVolumeMl = 2500 mL` 按体重缩放）。`actionTypes = ['set_posture']`：显式结构化动作的合法 `posture` 枚举更新状态（非法载荷忽略，同轮后到合法覆盖先到），一轮后才进入传入误差；不自动推断体位，旧档缺字段补 `null`。睡眠中遭遇高危危机惊醒时同轮将 `sympatheticMm` 拉升至 `>= 85 mm`，并结合运动、低血糖、缺氧、低血压/压力反射、寒冷应激、REM、疼痛与高潮按 2 min / 12 min 半时动力学调节；性释放余韵期结合 `sexualResponse.afterglowMm`、`reward.hedonicMm` 与 `pituitary.oxytocinPgMl` 产生 `[0, 20] mm` 副交感回升；驱动 `heart`、`blood`、`lungsVentilation`、`hypothalamusEndocrine`、`liver` 与 `interoception`。
  - **M93 动脉压力感受反射首版（默认关闭、参数未验证）：** 门控 `autonomic.baroreflexGainScale` 默认 `null/unset`（旧 v3 冻结参数缺键同样按 `null`），此时不读 `bodyFluid`、`sympDelta = paraDelta = 0`，低血压项保留旧 `hypotensionGainPerMmHg × max(0, hypotensionThresholdMmHg − systolicMmHg)`，旧轨迹逐位不变。门控显式非 `null`（须非负有限）时旧低血压项置 0，按轮初 `blood.systolicMmHg`（缺失按 120）、`bodyFluid.plasmaVolumeMl`（缺失按参考容量 `refPV`，已加载但非法/负抛错不写）与上一轮 `posture` 计算：`volumeDeficit = 1 − PV/refPV`；`postureStress = standing ? 1 : sitting ? postureSittingStressRelative(0.5) : 0`；`effectiveVolDeficit = volumeDeficit + postureStress × baroreflexPostureVolumeEquivalentRelative(0.15)`；`setpoint = baroreflexSetpointSystolicMmHg(120) + (运动 remainingExerciseMin > 0 且未入睡 ? baroreflexExerciseSetpointGainMmHg(80) × sqrt(clamp(intensity,0,1)) : 0) − (prevSleeping 或本轮保持睡眠 ? baroreflexSleepSetpointOffsetMmHg(17) : 0)`；`unloadingErrorMmHg = (setpoint − systolicMmHg) + baroreflexVolumeGainMmHgPerRelative(80) × effectiveVolDeficit`；`sympDelta = gainScale × baroreflexSystolicGainMmPerMmHg(0.9) × error`，`paraDelta = −gainScale × baroreflexParasympatheticGainMmPerMmHg(0.5) × error`。`sympDelta` 进入既有交感目标聚合（与运动/低血糖/缺氧/冷/疼痛相加后同 `remToneMm`/`orgasmDrive` 取最大），副交感目标为 `clamp(max(0, baseParasympathetic + parasympatheticReboundMm + paraDelta) × (1 − 0.8 × sympatheticMm/100), 0, 100)`，既有 2 min / 12 min 半时保留；门控非 `null` 且轮初睡眠、本轮脱离睡眠时当轮 `parasympatheticMm` 直接取清醒目标（wake handoff，跳过 2 min 弛豫），防止醒后残留高副交感。`heart` 仅在自身 `parasympatheticRateGain` 显式非 `null`（默认 `null/unset` 关闭）且轮初清醒、本轮非有效睡眠时消费 `autonomic.parasympatheticMm` 做单侧心率制动（`clamp(1 − gain × max(0, para − parasympatheticReferenceMm(20)), 0.2, 1)`，清醒下限 `minAwakeHeartRatePerMin = 45 /min`；睡眠心率 42 /min 与 `sleepBase` 不变），睡眠/入睡/醒来轮跳过以防双计。新增 13 项参数全部 `design`/`unset`、`source: null`，方向背景笔记只支撑方向，不是人体测量或 `validated`。不建压力感受器解剖/递质受体/血管分区/静脉回流/年龄性别/时型/临床血压分级/化学感受器或 60 s tick 不可分辨的秒级潜伏期；不写 M70 水/钠钾/渗透压/RAAS/ADH/口渴/ANP 慢轴（`bodyFluid` 只读，下丘脑脚本也不读 `posture`）。离线与真实 Gateway 场景见 `test/organs.autonomic.test.mjs`、`test/organs.heart.test.mjs`、`test/organs.baroreflex-gateway.test.mjs` 与 `scenarios/baroreflex-*.json`。
- **中枢奖赏与全身体感汇聚（`reward` / `brain/reward.ts`、`interoception` / `brain/interoception.ts`）：** `reward` 维护 `wantingMm`、`hedonicMm`、`satietyMm`（16 项 `design` 参数，含 M95 二期默认 `0` 的 `leptinMealSatietyGainMm` / `leptinMealHedonicSuppressionGainMm`）与具体高热量食物渴望 `foodCraving`（12 项 `policy` 参数，方向由 `SRC-GOLDSTONE-2009` / `SRC-REENTS-2020` 支撑；结合持续 `interoception.hunger`、低饱足与 `profile.favoriteFoodIds` / 近期目录进食记忆确定性选中 [lib/food-presets.json](../lib/food-presets.json) 即食高热量单品并写入 `sensations.foodCraving`，强度 `< 85 mm` 仅走 `context`、在 `body_state` 归入 `hunger` 且不自动提交进食），接入 HPA 非低血糖应激缓冲、副交感回升与性欲调制；`interoception` 共 41 个字段：35 个 `mm` 字段（含可空 `muscleFatigueAcuteMm`、`delayedSatietyMm`、`mealTerminationDriveMm`、`energyToneMm`、`warmthSeekingMm`、`coolingSeekingMm`、`mammaryFullnessMm`、`hedonicCalmMm`、M97 的 `volumeThirstMm`、`osmoticThirstMm`、`oralThirstReliefMm` 与 M98 的 `acuteStressMm`、`slowStressMm`、`painMm`；`muscleFatigueAcuteMm` 为可空 `mm` 状态），另 6 项非 `mm` 状态为 `oralThirstReliefFraction`、`thirstProjectionAtSimulatedSeconds`、`volumeThirstMarked`、`oralThirstReliefActive`、`ovarianEstradiolLaggedPmolL`、`ovarianProgesteroneLaggedPmolL`，外加可选 `sensations`。M92 一期新增可选轮初软读 `energyBalance.leptinRelative`（`optionalPart: true, optionalField: true, fallback: null`，单位 `1`），经两项默认 `0` / `design` / `source: null` 的增益 `interoception.hunger.leptinSuppressionGain` / `interoception.fullness.leptinGain` 线性调制 `hunger` / `fullness`（`ΔL = L − 1`，缺失/非有限/负数按 0；负增益在装载期拒绝；默认 0 关闭时旧公式逐位不变）；轮初快照使 `energyBalance` 第 N 轮提交值最早第 N+1 轮生效。M95 二期新增默认关闭的延迟饱腹与停餐驱动：`delayedSatietyMm` 由轮初 `duodenum.nutrientExposure` 经 `delayedSatiety.gainMm`（默认 `0`）归一化目标按 attack（上升 `30 min`）/release（回落 `90 min`）半时一阶趋近并钳 `[0, 100]`（`dtMin <= 0` 保持；上一轮缺失/非法按 0；`fullness` 可经默认 `0` 的 `fullnessGain` 加项）；`mealTerminationDriveMm = clamp(max(0, delayedSatietyMm − onsetMm) × gain, 0, 100)`（默认 onset `30`、gain `1`）；`fullness.incretinGain`、`delayedSatiety.gainMm`、`delayedSatiety.fullnessGain` 三项同时为正时装载期抛错防双计。`reward` 另声明可选轮初读 `energyBalance.leptinRelative`（`optionalPart: true, optionalField: true, fallback: null`，单位 `1`），经两项默认 `0` / `design` / `source: null` 增益仅替换既有餐食目标中的 `mealSatietyGainMm × mealDrive` 与 `mealHedonicGainMm × mealDrive`：`effectiveMealSatietyGainMm = max(0, mealSatietyGainMm + leptinMealSatietyGainMm × ΔL)`、`effectiveMealHedonicGainMm = max(0, mealHedonicGainMm − leptinMealHedonicSuppressionGainMm × ΔL)`，`ΔL = L − 1`（缺失/`null`/非有限/负数按 0）；不改 `mealDrive`/胃饥饿素/胰岛素，不新增直接 leptin→wanting，默认 0 或 `L` 缺失时旧目标逐位不变。`delayedSatietyMm`、`mealTerminationDriveMm` 仅写自身部位并由 `body_state` 的 `hunger` 区按 `> 20 mm` / `> 60 mm` 追加零数字定性文案（不自动停餐、不写 `sensations`/`discomfort`/不触发通知，不改 `FOCUS_ONLY_AREAS`）；不新增动作或通知。M76/M96 三期的 `energyToneMm`（`clamp(energyTone.baselineMm + energyTone.leptinGain × ΔL, 0, 100)`，默认基线 `50 mm`、增益 `0` 恒 50 中性，`L` 缺失/`null`/非有限/负数按 `ΔL = 0`）与冷热寻求 `warmthSeekingMm = clamp(thermalSeeking.coldGain × max(0, coldMm − thermalSeeking.coldOnsetMm), 0, 100)`、`coolingSeekingMm = clamp(thermalSeeking.heatGain × max(0, heatMm − thermalSeeking.heatOnsetMm), 0, 100)`（在既有 `heatMm`/`coldMm` 与发热/黄体偏移之后同轮计算，默认 onset `20 mm` / gain `1`）已落地；六项参数全 `design` / `source: null`，不改 `heatMm`/`coldMm`、`thermoregulation`/核心温、衣物或气候，不写 `discomfort`/`sensations`/通知，不自动行为；`body_state` 的 `metabolism` 区按 `energyToneMm` 越 40–60 中性带（`<=40 mild`/`<=30 marked`/`<=15 strong` 与 `>=60 mild`/`>=70 marked`/`>=85 strong`）、`temperature` 区按寻求越 `20/60 mm`（`>=20 mild`/`>=60 marked`）追加零数字文案，默认中性不出现，不改 `steadyMessageForArea`/`FOCUS_ONLY_AREAS`/aliases；M97 新增口渴份额拆分与标记读数 `volumeThirstMm` / `osmoticThirstMm` / `volumeThirstMarked` / `oralThirstReliefMm` / `oralThirstReliefActive`（`design`，初值 0/false），只切换 `body_state` 与 `brainNotify` 既有口渴零数字文案，不写慢轴、不新增通道或阈值。M98 将 `stressMm` 拆为 `acuteStressMm = clamp(stress.sympatheticWeight × clamp(sympatheticMm, 0, 100), 0, 100)` 与 `slowStressMm = clamp(stress.cortisolGainMmPerRatio × (max(0, adrenal.cortisolNmolL) / 180 − 1), 0, 100)`，`rawStressMm = max(acuteStressMm, slowStressMm)` 后进入原 `hedonicCalmMm`/`stressMm` 公式（默认 `0.9` 与 `50/180` 逐位等价旧式）；`painMm = clamp(max(pain.inflammatoryMaxMm × readPublished('feverDrive').pyrogenicDrive, pain.uterineCrampGain × clamp(uterine.crampMm, 0, 100), pain.bowelDiscomfortGain × clamp(colon.discomfortMm, 0, 100)), 0, 100)`，其中 `pyrogenicDrive` 只经 `io.readPublished('feverDrive')?.pyrogenicDrive` 读上一成功提交值（新增 `reads.published` 可选声明 `optionalPart: true, fallback: 0`，禁止 `io.read('feverDrive')`，重启/失败/未发布按 0），`colon.discomfortMm` 为新增 `reads.fields` 可选轮初软读（`optionalPart: true, fallback: 0`，已加载但字段缺失/单位不符由 Gateway 拒绝；部位缺席按 0）；三源取最大值不求和，`painMm` 只供 `body_state` `pain` 焦点与 `all` 摘要零数字文案（不进 `discomfort`、`brainNotify` 或任何自动行为，无新动作/通知/transfer/通知 kind）。实测 leptin/受体/抵抗、GH/IGF-1、GLP-1/PYY/CCK 激素状态与慢体重回写 BMR 仍未建模。
- **三档无数字通知与睡眠堆积（`brainNotify` / `brain/notify.ts`）：** `notify.parameters.json` 共 19 项 `policy` 参数，区分 **普通（`normal`，65–84 mm `context`）**、**重要（`important`，清醒 `>= 85` mm `wake`，睡眠抬高至浅睡/REM `>= 92` mm、深睡 `>= 95` mm）** 与 **紧急（`emergency`，危机 `wake` + 惊醒）**：紧急通知压过普通和重要两级暂不混发；新增 `lastOrgasmAtSimMin` 高潮边沿通知（5 min 防陈旧窗口 + 与性兴奋去重）与 `express_milk`/`breastfeed`/`ejectedMilkMl` 缓解提示；睡眠期间信号记入 `sleepBacklog` 并在醒来集中唤醒注入。详细方程与边界见 [`brain` README](../organs/human-organs/brain/README.md)。

## 4. 跑通第一个模块：记录一杯水

这个模块只累计已登记的饮水量，**不模拟吸收或排泄**。下面都从仓库根目录操作，无需安装 DSH，也不用修改仓库自带的清单或真实存档。先在同一终端创建一个空目录，用输出的路径保存下面三个文件：

```sh
REPO_ROOT=$PWD
mkdir -p /tmp/dsh-body
DEMO_DIR=$(mktemp -d /tmp/dsh-body/body-demo.XXXXXX)
mkdir -p "$DEMO_DIR/organs/human-organs/stomach"
printf '%s\n' "$DEMO_DIR"
```

**① `$DEMO_DIR/organs/human-organs/stomach/water-intake.ts`** — 正式开发时，你需要写的就是这样的部位模块。这里的 `IO` 只描述示例用到的接口，不是需要安装的 SDK。

```ts
export const id = 'waterIntake';
export const actionTypes = ['drink'];
export const initialState = { totalMl: 0 };
export const fields = {};

type State = typeof initialState;
type IO = {
  read(partId: typeof id): Readonly<State> | undefined;
  readonly actions: readonly { readonly type: string; readonly volumeMl?: unknown }[];
  write(next: State): void;
};

export function heartbeat(io: IO): void {
  const prev = io.read(id) ?? initialState;
  let totalMl = prev.totalMl;
  for (const action of io.actions) {
    const ml = action.volumeMl;
    if (action.type === 'drink' && typeof ml === 'number' && Number.isFinite(ml) && ml > 0) {
      totalMl += ml;
    }
  }
  if (totalMl !== prev.totalMl) io.write({ ...prev, totalMl });
}
```

**② `$DEMO_DIR/body-modules.json`** — 让 Gateway 知道要加载它。这里不挂启动脚本，普通停机补算也设为 0，便于观察一次动作。

```json
{
  "scripts": ["./organs/human-organs/stomach/water-intake.ts"],
  "startupScripts": [],
  "catchUpMinutes": 0,
  "scriptTimeoutMs": 10000
}
```

**③ `$DEMO_DIR/check.mjs`** — 只用于自测，不要加进 `scripts`。它启动真实 Gateway，用一个空闲端口发 HTTP 请求，然后手动推进一轮，省去等一分钟。正式运行由 DSH 启动 Gateway 并自动计时。

```js
import { pathToFileURL } from 'node:url';

const { startGateway } = await import(pathToFileURL(`${process.env.REPO_ROOT}/gateway.js`).href);
const gateway = startGateway({
  manifestPath: `${import.meta.dirname}/body-modules.json`,
  statePath: `${import.meta.dirname}/body-state.json`,
  port: 0,
  autoTick: false,
});
try {
  const { url } = await gateway.ready;
  const get = async (path) => (await fetch(url + path)).json();
  console.log(await get('/capabilities'));
  const response = await fetch(url + '/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'cup-1', type: 'drink', volumeMl: 200 }),
  });
  console.log(response.status, (await response.json()).status);
  await gateway.tick();
  console.log(await get('/state'));
  console.log((await get('/actions/cup-1')).status);
} finally {
  await gateway.stop();
}
```

运行 `REPO_ROOT="$REPO_ROOT" node "$DEMO_DIR/check.mjs"`。**在新目录第一次运行**，应依次看到：`drink` 对应 `['waterIntake']` → `202 queued` → `simulatedSeconds: 60` 且 `parts.waterIntake.totalMl: 200` → `applied`。再用同一目录运行，`cup-1` 是重试，累计值仍为 200，而不是 400。要在 DSH 中使用，按[加载插件](./virtual-body.md#加载插件)接入，把 TS 路径追加到实际清单的 `scripts`，保留其他条目，再重启 Gateway。`check.mjs` 不需要部署，自测目录可以删除。

### 接下来可能用到的接口

- **只在启动时执行：** 模块放进 `startupScripts`，具名导出**同步**的 `initialize(snapshot, context)`，返回按部位 ID 分组的**字段补丁**（与 `io.write` 的整部位对象不同）。`snapshot`、`context` 都是只读；`context.hasSavedState` 表示有无旧档，`context.sinceCheckpointMs` 是距快照的毫秒数（首次无存档为 `null`，从暂停恢复为 `0`）；`context.resumedFromPause` 标明此次恢复。内置 [reset-parts.js](../startup/reset-parts.js) 展示了如何用 `context.initialParts` 重置模块 `resetOnStart` 列出的字段。如果启动后仍有在途批次，本次跳过初始化，先保留旧快照给重试。
- **发通知与阅读回执：** `io.notify({ mode: 'context', sessionId, text })`（也支持 `'wake'`）暂存通知，只有在线轮次成功才入队；恢复补算轮产生的通知由 Gateway 直接丢弃，不会稍后补发。补算轮（启动补算与恢复失败后的在线续跑都按同一预算抑制）IO 带只读 `io.suppressNotifications = true`：`brainNotify` 在该标记下不调用 `io.notify`，也不抬高水位、不更新 `lastSentAt` / `lastUrgentSentAt` 或退避步数，因此恢复后首个在线轮仍保有发送机会；其他模块若在补算轮产生通知，Gateway 仍兜底丢弃。`GET /notifications` 可查，`POST /notifications/ack` 用 `{ "id": "通知ID", "messageId"?: "消息ID", "insertedAtWallTimeMs"?: 毫秒 }` 确认，并支持 `POST /notifications/receipt`（`{ "messageId" | "notificationId", "insertedAtWallTimeMs"? }`）补写收件箱插入回执。`sessionId` 指定通知目标（`brainNotify` 优先使用 `io.boundSessionId`，仅在无绑定会话时依次回退 `io.actions` 最后一条 `sessionId` → `prev.lastSessionId`）；`index.js` 的 `notifications.js` 仅在身体非休眠且 `notification.sessionId === gateway.getBoundSessionId()` 时把 `context` 用 `agent.inject`、`wake` 用 `agent.followup` 投递到对应会话，投递成功后带 `messageId` ACK，同时 `index.js` 监听宿主 `agent/inbox/inserted`（同步于投递期间或异步到达均可匹配）写入受试/阅读回执；宿主未发射该事件时安全降解为仅保持 `acked`，不阻塞后续投递。
- **滚动日志。** 每份存档的默认日志目录是 `<bodyDir>/logs/by-state/<存档文件名>/`，同目录下的两份存档有各自的三类历史。Gateway 与 `action-translations.json` 并列维护两个有界历史文件（默认均保留最近 500 条）。`state-history.jsonl` 仅在状态发生变化或初始/补算提交时追加变更字段，`notification-history.json` 记录 `queued` → `acked` → `inserted` 状态转换；回环 HTTP 提供只读 `GET /logs/state?limit=N` 与 `GET /logs/notifications?limit=N`。旧 `logs/` 根目录的共享记录原样保留，升级后各身体从新目录读写。升级前只记录在旧目录的通知 ACK 无法匹配升级后收到的阅读回执。多身体配置在启动前检查 `statePath` 是否重复，Windows 上判重不区分大小写。插件配置的 `translator.historyPath` 仅供单身体使用。跨器官参数直接导入已完成解耦：`blood.ts` 消费 `heart.maxCardiacOutputMlMin`（缺省回退自身 `blood.referenceMaxCardiacOutputMlMin`），`duodenum` 消费本目录 `duodenum.referenceSalivaRateMlPerMin`，`calcium.ts` 消费本目录 `calcium.referencePthPgMl`。
- **历史写入故障。** `GET /health` 的 `history.state` 与 `history.notifications` 各自暴露最近一次历史写入错误（`atWallTimeMs`、`message`），对应历史成功写入后清空。轮次成功与 ACK 由检查点提交决定。阅读回执直接写入通知历史，写入失败可以重试。历史可能留下缺口。
- **读旧脚本。** 旧版字符串路径继续支持调用模块导出的 `functions` 和 `io.call(partId, name, ...args)`。旧的 `step(snapshot, dt, actions)` 可以返回本部位完整状态。同一模块有两个轮次入口时使用 `heartbeat`。
- **接入非标/可扩展器官（如翅膀、尾巴）的规范与即插即用接口：**
  - **动作扩展：** 模块导出 `export const actionTypes = ['fold_wings', ...]` 并在清单中排在 `brain/interoception.ts` 与 `brain/notify.ts` 之前。`GET /capabilities` 自动登记对应动作，`tools.js` 的 `body_act` 的 `type` 枚举整体镜像 `gateway.getCapabilities()`——扩展动作随声明出现，未装载模块的动作（含开关开但包缺席的 NSFW 动作）不出现在枚举；未声明的动作名仍返回 `400`，内置结构化动作继续执行严格字段校验。
  - **向 `interoception` 与 `brainNotify` 上报通用体感（免改脑部代码）：**
    - 模块在 `io.write(...)` 中可写可选数字段 `discomfortMm`（`0–100 mm`），`interoception` 会通过轮初 `io.read()?.parts` 自动扫描其他部位（跳过自身）并按 `discomfort.onsetMm = 70` 并入 `interoception.discomfort`。
    - 模块还可写可选 `sensations: { [key]: { intensityMm, discomfort?, urgent?, nsfw?, contextText?, wakeText? } }`（JSON-safe）；`interoception` 自动汇聚到可选字段 `sensations['<partId>.<key>']`（无扩展感受时不写出该键），若 `discomfort: true` 同时参与 `discomfort` 计算。
    - `brainNotify` 为扩展感受维护会话水位。普通强度按默认 65/85/40 mm 滞回，明显档用 `context`，强档按睡眠与冷却策略走 `wake`。可见感受的 `urgent: true` 直接表示紧急，任意有限强度均有效；`body_state` 显示紧急，睡眠判据可直接惊醒，通知走紧急 `wake` 通道并按独立退避和持续标记去重。`nsfw: true` 先按分类开关过滤。器官输出在提交后即可供即时查询，供 `brainNotify` 和睡眠使用的汇聚信号还需经过 `interoception` 的下一轮计算。
    - **纯感觉、零数值硬规则**：`contextText` / `wakeText` 必须是不含阿拉伯数字和数值单位的定性感受描述；若包含数字或未提供文本，`brainNotify` 与 `tools.js` 会强制回退为无数字的通用定性提示，不把 mm 读数、比例或分数发给大脑。
  - **体型缩放：** 若新器官带有与体重成比例的容量/消耗常数，建议接入 `scaleByBodyWeight(value, paramId)`（见上节 `lib/parameters.js`）。

### DSH 适配器会话绑定策略（`binding`，当前实现）

> 现状口径：以下为当前 HEAD 的 DSH 适配器实现；默认仍是 manual（不自动绑定、不自动换绑）。真实目标宿主 `0.2.3-alpha.2` 的宿主服务形态尚未探针验证，见本节末尾。

会话绑定策略由各 harness 适配器自己实现：OpenClaw 适配器保持现有会话绑定不变；DSH 适配器（`index.js` + [`lib/dsh-binding.js`](../lib/dsh-binding.js)）新增可选的嵌套 `binding` 配置，在启动 Gateway 前解析并校验，非法配置直接抛 `TypeError` 拒绝启动。配置放在 DSH profile/home 的 `cordis.patch.yml` 中 `id: dsh-body` 行的 `config` 内（按行覆盖时需同时重述 `statePath` 等已有键）：

```yaml
- id: dsh-body
  config:
    statePath: /abs/state/body-state.json
    binding:
      mode: folder-latest        # folder-latest | fixed-session | manual（省略 binding 等价 manual）
      folderPath: /abs/project   # folder-latest 可选（见下），必须是已存在的绝对目录
      # sessionId: session-...   # fixed-session 必填非空字符串；其他模式不接受
      perBody:                   # 可选：按身体 id 覆盖；未覆盖的身体回落顶层 binding
        work:
          mode: fixed-session
          sessionId: session-work
        home:
          mode: folder-latest
          folderPath: /abs/home
```

- **校验规则**：`binding` / `binding.perBody.*` 必须为普通对象，`mode` 只能是 `manual`、`folder-latest`、`fixed-session`（省略 `mode` 视为 `manual`）。`fixed-session` 要求非空 `sessionId` 且不接受 `folderPath`；`folder-latest` 不接受 `sessionId`，`folderPath` 省略时仅允许单身体无显式路由，给出时按 `realpath` 规范化并要求已存在且为目录；`manual` 不接受 `sessionId` / `folderPath`。`perBody` 键必须是当前 `bodies.json` / 单身体解析出的身体 id；多身体配置中固定会话 id 不得跨身体重复，规范化 `folderPath` 不得跨身体重复；显式路由存在（`bodies.json`、多身体或非空 `sessions`）时，`folder-latest` 必须显式给出 `folderPath`，`fixed-session` 的 `sessionId` 必须在 `sessions` 中显式映射到该身体（与 `coordinateBodyBind` 同口径）。显式路由启用期间（包括单身体运行期首次写入/启用 `bodies.json`）未显式映射的候选会话会被跳过并告警，路由状态每次求值按 live facade 重新读取。
- **`folder-latest` 选择规则**：目标文件夹取配置的 `folderPath`；单身体未配置 `folderPath` 时为动态模式——启动时依次尝试存档 `boundSessionId` 对应会话的 `cwd`、全局最近 eligible 会话的 `cwd`，都没有则暂不改变现有绑定等待事件；运行中跟随触发裁决的会话 `cwd`（`session/event` 用户消息、`agent/pre-step`、`tools/pre-execute`、`system-prompt/assemble`）。候选会话的 `updatedAt = max(header.createdAt, 最近一条 source.kind === 'user' 的 user/message event.time)`，降序排列并以会话 id 字典序打破并列；过滤 `origin === 'subagent'`、已归档（`workspaceRegistry.archivedSessionIds` 与 `workspace/session-archived` 事件）、空白会话（宿主摘要 `blank: true` 或 `agents.turnBoundaryOf(session).lastTurn === 0`，但已观察到用户消息的会话视为非空白）、`cwd` 缺失或非绝对、非目标文件夹的会话；冷持久会话可作为候选。与宿主 UI 的“最近更新”口径一致，不按 `createdAt` 单独排序。
- **宿主服务来源与降级**：依次尝试 `ctx.get('sessionController')` 列表摘要（含 `updatedAt` / `blank` / `cwd` / `origin`）、`sessionQuery.listSessions()`（合并内存维护的最近用户消息时间）、`sessions.list()` live 会话、`sessionPersistence.list()` 持久化摘要，并合并事件中观察到的 live 会话元数据；宿主返回的会话/摘要/事件对象可为普通对象或宿主类实例（配置校验仍只接受普通对象）。服务缺失、调用报错、返回形状无法识别或非空列表全部条目无法解析为会话记录时，视为该来源不可用并向下一来源降级；仅有可识别的列表（含合法空数组）才视为可用来源。若无任何可用列表来源，`folder-latest` 保留当前绑定（即使缓存中只有不匹配会话，也不误判为“无候选”而解绑）；有可用列表来源但目标文件夹确无 eligible 候选时解绑当前绑定回到休眠。
- **启动与事件对齐**：启动阶段在启动冲突整理与 `coordinateBodyBind` 就绪后调用控制器 `applyStartup()`，`fixed-session` 对齐到配置会话（不要求该会话当前 live 或已持久化），`folder-latest` 按上面规则绑定或在已知文件夹无候选时解绑；已是目标绑定时为无操作，不重锚时钟。运行中监听并处理：`session/event`（仅可见用户消息更新活动时间并触发换绑；自动模式下性暗示关键词 cue 在换绑完成后记录）、`session/created` / `agent/created`（记录元数据；空白新会话不抢绑，已知非空白会话可触发求值）、`agent/pre-step` 与 `tools/pre-execute`（执行前 `await` 确保自动绑定；失败按次记录告警并调用 `next()`，不阻断工具/回合；`tools/pre-execute` 随后继续原有睡眠唤醒判断）、`system-prompt/assemble`（`await` 确保绑定并按新绑定重算 `dsh-body:feelings` 上下文项，弥补 `systemPrompt.context` 不能 `await` 导致的首轮晚一步）、`workspace/session-archived`（`folder-latest` 排除归档会话后重选或解绑；`fixed-session` 保持固定绑定）、`session/disposed` / `agent/disposed`（自动模式不因 live 会话离开或 Agent 销毁而解绑，仅观察元数据；manual 模式保留原有 `agent/disposed` 自动解绑）、`onFacadeChanged`（路由/拓扑变更后按 live 显式路由重新同步并对自动策略重新求值；单身体运行期启用 `bodies.json` 后未映射候选跳过，固定会话失去映射时解绑、恢复映射后重绑）。
- **换绑清理与核心原语**：核心 Gateway 只新增仅供进程内适配器使用的 `handoverSession(sessionId, { expectedSessionId? })`（模拟层 `simulation.handover` + runtime/`gateway`/`createBodyAdapter` 委托；不新增 HTTP 路由、不进入 `body_bind`、不改存档 schema、维持 `boundSessionId` 单会话独占）。语义：当前已绑同一会话则无操作并确保心跳调度；当前未绑定则等同 `bind`（休眠激活重锚 `wallTimeMs`、放弃 `recovery`、按跳过轮数重映射待执行动作、不补算休眠时间）；当前绑其他会话且 `expectedSessionId` 匹配（或不传）时在单次原子提交中替换 `boundSessionId`，清理旧会话未投递通知、删除 `pendingSexualCue` 与 `demandDecisions`、移除 `activeBatch.sexualCue`，保留 `active` / `nsfw*` / 快照 / `wallTimeMs` / 在途批次与 `recovery`（连续运行不重锚；旧会话已排队/在途动作按原物理状态继续结算，旧会话后续调用因绑定不匹配被 `403`）；`expectedSessionId` 不匹配抛 `409` 且不改状态；写冻结抛 `503` / `DSH_WRITE_FROZEN`。`coordinateBodyBind` 仍生效，阻止绑定到其他身体已占用或显式映射不符的会话。适配器每个身体内部以串行队列求值，`409` 时按期望旧会话 CAS 重读重试一次；求值失败按次记录告警（不限于首次），不阻断宿主事件。
- **HMR / 卸载清理**：`index.js` 的 `teardown` 与 `preparePluginForSwap` 会先注销新增监听器，并等待控制器队列排空后停止 Gateway；`preparePluginForSwap` 同时移除本轮登记的宿主事件监听器，避免热替换期间旧实例继续换绑；`onFacadeChanged` 在上报已释放后不再生效。提示词 `dsh-body:cognition` 在有自动策略时改写为说明自动绑定已启用、不要主动调用 `body_bind` 抢占/更换，manual 默认文案保持不变。
- **多身体**：沿用 `bodies.json` 现有显式路由不变量；`fixed-session` 的固定会话在配置期校验显式映射，`folder-latest` 只选择 `resolveSessionTarget(sessionId)` 显式映射到该身体的候选，未映射候选跳过并告警；跨身体共享同一文件夹或固定会话在配置期拒绝。未实现“多身体按文件夹自动路由未映射会话”（需改 `coordinateBodyBind` 授权语义，留作后续）。
- **未实机验证的宿主 API 边界**：上述服务名/方法形状按 `0.2.2-rc.5` 容器内源码口径并在当前仓以假宿主服务 + 真实 Gateway 测试覆盖，但尚未在真实 `0.2.3-alpha.2`（或真实部署 profile：web / headless / acp / sdk）探针确认 `sessionController.list` 本地可调用性与摘要字段、`sessionQuery.listSessions` / `sessionPersistence.list` 返回结构、`workspaceRegistry.archivedSessionIds` 形态与事件载荷（`session/created`、`session/disposed`、`agent/created`、`agent/disposed`、`agent/pre-step`、`system-prompt/assemble`、`workspace/session-archived`）以及多身体插件监听器可见范围；未核实的服务一律按可选降级处理。

### 宿主天气定时同步（`weather` 配置与 `tools/sync-weather.mjs`，当前实现）

DSH 适配器（[`index.js`](../index.js)）与 OpenClaw 适配器（[`openclaw/plugin.js`](../openclaw/plugin.js) / [`openclaw.plugin.json`](../openclaw.plugin.json)）共享 [`lib/weather-poller.js`](../lib/weather-poller.js)，在心跳热路径之外定时调用 `createWeatherService().refresh()` 并把脱敏快照经 `set_environment(set_outdoor_weather)` 入队：

```yaml
- id: dsh-body
  config:
    statePath: /abs/state/body-state.json
    weather:
      enabled: true                        # 省略 weather 时默认关闭、零外网请求
      location:
        label: Hangzhou
        latitude: 30.2741
        longitude: 120.1551
        resolution: coordinates            # 缺省 coordinates（4 位小数）；显式 city 才舍入 2 位
      ttlMs: 900000                        # 默认 15 min
      refreshIntervalMs: 900000            # 缺省同 ttlMs
      timeoutMs: 5000                      # 默认 5 s
      perBody:                             # 可选：按身体 ID 覆盖或单独 enabled: false 关闭
        other-body:
          enabled: false
```

- **硬约束**：仅接受显式粗坐标，配置期校验拒绝任何 raw IP 字段/值以及 `allowIpLocation: true`；请求完全在 tick 外执行，不阻塞插件启动；断网/超时保留缓存并标记 `stale: true`（或回落显式 `fallbackWeather`）；身体休眠未绑定时只缓存不写盘，一旦绑定即携带 `boundSessionId` 立刻注入；相同快照不重复入队；在写冻结（`freezeWrites`）、卸载与热更新切换（`prepareForPluginSwap`）期间暂停并排空。
- **独立 CLI / cron 入口**：Standalone 或外部定时任务可直接运行 `node tools/sync-weather.mjs --lat 30.2741 --lon 120.1551 [--label Hangzhou] [--resolution coordinates|city] [--url http://127.0.0.1:3210] [--session-id <id>] [--interval-ms 900000]`（省略 `--session-id` 时自动读取 `GET /health` 的 `boundSessionId`；省略 `--interval-ms` 为单次拉取注入）。注意同步导出的 OpenClaw 安装目录不含 `tools/`，该脚本需从源码仓库或包目录运行（OpenClaw 生产环境推荐直接使用插件内置 `weather` 配置）。

### DSH 工具、`systemPrompt` 与通知泵

可选的 [身体需求决策试点](./demand-decisions.md) 只在现有 Agent 下一次正常模型调用时提供一次口渴决策机会；不会替 Agent 喝水，也不会因此单独调用模型。

`index.js` 默认以 `requireBinding: true`、`defaultNsfw: Boolean(config.nsfw)`（`defaultNsfwSexual` / `defaultNsfwLactation` 缺省回落 `defaultNsfw`）启动 Gateway（启动时保留存档里的 `boundSessionId`——绑定会话在宿主 `agents` 服务中暂不存活也不解绑，重启不掉绑定、身体不休眠；仅解绑与 `bodies.json` 显式映射冲突或跨身体重复占用的绑定。未配置 `binding` 时保持 manual 兼容默认：运行中监听 `agent/disposed` 在绑定会话销毁时自动解绑回休眠；已绑定期间其他会话的 `body_bind` 维持拒绝，不自动接管。配置 `binding` 后按[DSH 适配器会话绑定策略](#dsh-适配器会话绑定策略binding当前实现)由适配器维护绑定）。Gateway ready 后通过 `ctx.tools.register` 注册 **4** 个工具：


多身体插件中，本机 `POST /bind` 和 `body_bind` 使用同一套会话映射与独占校验。已在存档中保留的旧会话可以继续绑定同一身体。冲突返回 `409`，启动绑定整理完成前返回 `503`。

- `body_bind`：`{ action?: 'bind' | 'unbind' | 'status', sessionId?: string }`（默认 `'bind'`），用于绑定、解绑或查看当前身体与会话的绑定/休眠状态（返回 `{ ok, bound, dormant, active, nsfw, nsfwSexual, nsfwLactation, boundSessionId, error?, feeling? }`；身体默认不绑定，且已被其他会话占用时拒绝覆盖、窥探或解绑，回执不泄漏持有者 ID；`bind` 成功且身体处于运行状态（非休眠、非暂停、非 fatal）时附带一句零数值 `feeling` 背景感知）。
- `body_state`：面向大模型的**纯定性、零数值**体感感知工具。支持可选 `part` / `focus`（如 `all`、`hunger`、`thirst`、`urinary`、`bowel`、`respiration`、`circulation`、`temperature`、`clothing`、`sleep`、`activity`、`fatigue`、`body`、`condition`、`metabolism`、`stress`、`pain`、`discomfort`、`reproductive`，或自定义部位 ID；其中 `discomfort` 会汇聚呛咳与强不适来源，`thirst` 起始感知门从 `15 mm` 分档，投影新鲜且 `volumeThirstMarked === true` 时 1/2/3 档改用容量主导句、投影新鲜且焦点单一 `thirst` 空匹配且 `oralThirstReliefActive === true` 时用快缓解稳态句，否则保留旧文，`all` 摘要与有 band 时保持原逻辑；`sexual` 分 5 档渐进刻画且高潮受阻在 3 min 内补充解释，`sweatDamp` 区分活跃出汗与干燥残余潮意，`activity` 仅在体力负荷 `>= 0.15` 时写“四肢发力”，`hunger` 区另读 `interoception.mealTerminationDriveMm`，`> 20 mm` 追加延迟饱足 mild 句、`> 60 mm` 追加停筷 marked 句（默认 0 不出现，零数字，不自动停餐、不触发通知或动作）；`stress` 区在 `acuteStressMm` 与 `slowStressMm` 均有限且差值 `> 0.5` 时按占优方切换急/慢零数字文案（缺失、缺字段或持平保留旧句，档位阈值仍 40/65/85 mm）；`pain` 区（别名 `ache`/`疼痛`/`痛`/`酸痛`）按 `painMm` 40/65/85 mm 分 mild/marked/strong（`< 40` 无 band），`all` 摘要仅在有 band 时含疼痛句，显式焦点无 band 时稳态句“身上没有明显的疼痛或酸痛。”，不进入 `discomfort`、不触发通知或动作；`metabolism` 区按 `energyToneMm` 越出 40–60 中性带追加零数字精力句（低向 `<=40 mild`/`<=30 marked`/`<=15 strong`，高向 `>=60 mild`/`>=70 marked`/`>=85 strong`），`temperature` 区按 `warmthSeekingMm`/`coolingSeekingMm` 越 `20/60 mm` 追加零数字添衣或寻凉动机句（`>=20 mild`/`>=60 marked`）；默认中性状态不出现，仅作主观体感与动机提示，不自动穿衣、调温、进食、执行动作或触发通知，不改 `steadyMessageForArea`/`FOCUS_ONLY_AREAS`/aliases；显式 `body` 焦点仅按 `energyBalance.slowMassChangeKg` 方向输出零数字体型定性文案（正/负向 mild，0、`null` 或缺失时中性），显式 `condition` 焦点仅按 `muscleCondition.strengthIndex`/`enduranceIndex` 相对基线 1 的偏离与 `recoveryDebt > 0` 输出零数字力量/耐力/恢复定性文案（未配置或基线时中性），二者不进入 `all` 全局摘要或 `formatBodyFeelingsContext`、不新增通知或唤醒，`health?.fatal` 停机时安全返回 `status: 'paused'`），返回 `{ status, focus, feelings, summary }`（`status` 为 `'active' | 'sleeping' | 'dormant' | 'paused'`，`feelings` 各项只含 `{ area, level, feeling }`，不含任何数字或单位；类别关闭时屏蔽对应感受与别名（`nsfwSexual: false` 屏蔽性感受、`nsfwLactation: false` 屏蔽泌乳感受；裸 `nsfw` focus 仅在两类均关闭时显示为 `redacted`）；`dormant`、未分配身体、绑定到其他会话或 `active: false` 时均不读取生理快照，且不诱导主动调用 `body_bind`）。调试与观测所需的精确数值继续保留在 HTTP `GET /state` 与 `gateway.getState()`。
- `body_act`：`type` 枚举以 `gateway.getCapabilities()` 为准——**只广告实际装载且未被类别开关过滤的动作**：裸仓无 NSFW 包时即使开关打开也没有 `sex` / `orgasm`，默认/男性清单不装泌乳模块时没有 `express_milk` / `breastfeed`（泌乳动作仅在 `body-modules.female.json` 链路装载 `milk` 模块后出现），第三方扩展动作（如 `fold_wings`）同样按声明出现。Gateway 未就绪或宿主侧 mock 拿不到 capabilities 时枚举才回退静态拼装（基础动作 + 开关拼 NSFW）；回退模式只看类别开关、不核对模块装载，此时广告不等于可提交——装载缺失的动作仍会经队列侧 `403`/`422` 如实回传。枚举与 400 校验放行后，动作连同当前 `sessionId` 交给 Gateway。对 `eat` / `drink` 支持版本化固定份量饮食与组合目录（[lib/food-presets.json](../lib/food-presets.json) / [lib/food-catalog.js](../lib/food-catalog.js)，`catalogVersion: "2026-12-15.1"`，单品声明结构化 `portion: { amount, unit, basis, basisLabel }` 与无数字 `displayName` 明确克数/毫升及 `dry_raw` / `wet_raw` / `cooked_as_served` / `raw_as_eaten` / `liquid_volume` 口径，如「二两面」明确绑定干挂面生重 100 g 煮熟清面并与二两鲜湿面、熟重清面分条单列；支持 `presetId`/`items`/`portionScale`/`drinkId`、常见量词缩放、多单品 `components` 套餐及全命中型“A 配/加 B”自然语言直匹配并绕过 LLM，主食与饮品分条结算不重计，并附带 `recordedNutrition` 区分 `known`/`estimated`/`unknown`）；未命中目录或含未收录单品的自然语言 `description`（及 `exercise`、`sex`、`express_milk`、`breastfeed`）继续走 [action-translator.js](../action-translator.js) 调用 `ctx.llm.stream()`（单工具 `submit_translated_actions`、不传 `sessionId` 无会话副作用、失败重问 1 次；无 `ctx.llm`/超时/多次失败直接报错不编造数字）。翻译官的 `submit_translated_actions` 枚举与系统提示段落同样按装载过滤（与 `body_act` 枚举同源），未装载模块的动作不会被翻译产出。对 `eat`/`drink` 可在顶层返回零数字定性味觉文本 `tasteFeedback`（严格不写进动作载荷或 `<bodyDir>/logs/by-state/<存档文件名>/action-translations.json`，也不改变器官状态）；翻译改类（`eat` ↔ `drink`）时，显式兼容数值（含显式 `0`）在目标类型校验前覆盖翻译估计，并在 `recordedNutrition` 保留 `known`/`estimated` 来源标记；显式 `mealKind` 与改类后的 `drink` 冲突时返回错误要求重译，持续冲突则整批拒绝，不静默丢弃；请求类型为 `drink` 且显式 `mealKind` 时不能拆分，只能返回单条 `eat`。拆分时任何显式摄入约束（含显式 `0`、仅 `durationMin`）都必须恰有一条与请求类型相同的动作承接，没有或有多条同类同样重译、持续失败拒绝。带描述的直传与未命中目录的自然语言翻译仅在首次入队（202）后写辅助历史，同 `callId` 的 200 重放不重复写；该写入失败不回滚已提交动作，只按动作 ID 与错误码诊断。未传 `description` 时的无参/可选参 `express_milk`/`breastfeed`/`orgasm` 直接放行。对应类别关闭时该类动作不出现在工具 `type.enum`，直接调用由工具层返回 `400`（HTTP 队列侧返回 `403`；`400` 文案注明具体关闭的类别，如 `nsfwSexual is false`；未装载模块的动作提交走队列侧错误如实回传——`sex`/`orgasm` 缺包是 `403 unavailable`，而泌乳模块未装载时 `express_milk`/`breastfeed` 无任何模块声明，回落 `422` 而非 `403 unavailable`）；处于 `dormant` 休眠状态时返回 `409`，已被其他会话绑定或未分配身体时返回 `403`。action id 由会话 ID 与工具 `callId` 稳定生成，202 只表示入队；用 `GET /actions/:id` 查动作回执，用 `body_state` 看主观感受或用 `GET /state` 查调试快照。
- `body_intake`：面向套餐与摄入目录的**只读渐进式披露入口**（因 DSH `ctx.tools.register` 不支持延迟加载，默认仅暴露工具入口与简短用途，不展示完整子函数表）。支持 `action: 'list' | 'describe' | 'invoke'` 按需获取子函数索引、单个函数名/参数/示例及执行只读预设查询或干跑解析；未知函数返回 `404`，写操作拒绝绕过 `body_act`（返回 `403`）。详见 [固定套餐、营养记录与离线回放说明](./2026-12-08-intake-presets-and-replay.md)。

自然语言翻译得到的多条动作一次写入存档。只要对应回执仍在，重启后相同会话、`callId` 和请求直接复用回执。修改原请求会返回 `409`。味觉文本保存在本进程的工具缓存。

**可选 `systemPrompt` 整合（`index.js`）：** 若宿主提供 `systemPrompt` 服务（`ctx.get('systemPrompt')`，单元测试无该服务时安全跳过）：
- `systemPrompt.section({ name: 'dsh-body:cognition', order: 120, text })`：注入静态中立的“身体认知与纯感觉交互准则”（明确默认不绑定、不要主动调用 `body_bind`，也不在全局章节泄露 `nsfw` 能力；仅当上下文出现 `[身体背景感受]` 或明确绑定时以主观感受交互，严禁编造具体数值单位）。
- `systemPrompt.context({ name: 'dsh-body:feelings', order: 120, text: (ctxArg) => ... })`：注入与否由会话视图（`getSessionView`，见「独立进程内 Runtime、适配器与会话视图」）裁决——仅当视图对该会话报 `engaged`（激活、非休眠、非 fatal 且归属匹配）时注入一句零数值 `[身体背景感受] ...`；当该绑定身体对应类别开启时附带 `[亲密能力]`（`nsfwSexual`）与 `[泌乳能力]`（`nsfwLactation`）提示；当视图报 `sleeping` 时追加 `[睡眠状态行为规则]` 提醒模型保持安静，避免梦游发言或日常行为。**fatal 停机、暂停与休眠下视图必报 `engaged: false` 与 `sleeping: false`**（即使快照里 `sleep.sleeping` 仍为 `true`——快照只代表停表那一刻），宿主不再注入实时体感；未绑定或会话不匹配时返回空字符串。
- **DSH 睡眠防梦游唤醒钩子（`index.js`）：** 当 `ctx.on` 可用且仅针对当前绑定会话在会话视图中处于 `sleeping`（fatal 停机、暂停与休眠下必为 false，不会再尝试唤醒已停机的身体）时，监听 `tools/pre-execute`（豁免 `body_state`、`body_bind`、`body_act(sleep/wake_up)`、衣柜只读查询与 `set_environment` 的 `describe`/`inspect`/`kick_off_duvet`——**`set_light` 不在豁免内**，睡眠中经 `body_act` 调用会另发 `wake_up`；`POST /actions` 与场景回放不经过钩子；调用其余工具如群聊/发消息或日常身体行为时自动提交 `wake_up`（`reason: 'action'`）唤醒身体并放行）以及 `session/event`（检测到非空文本 `assistant/message` 输出时提交 `wake_up`（`reason: 'speech'`）脱离睡眠）——两者是 `reason` 的内置生产者（OpenClaw 入口经 `before_tool_call`/`llm_output` 同型生产，豁免清单更窄，见下节）。

`notifications.js` 每 1000 ms 轮询 `gateway.getNotifications()`：

- `context` → `agent.inject`（不唤醒空闲会话，下一次模型调用读取）；`wake` → `agent.followup`（唤醒会话）。
- 消息来源是 `body-notify`，不冒充真人 `user` 源。
- 插件就绪后异步投递。单条投递等待超过 5 秒时，通知泵继续处理后续条目，仍在途的原投递保留，成功后记录 ACK。ACK 失败时重试 ACK。会话不在线时保留通知。
- `brain/notify.ts` 每轮读轮初 `interoception`、`bladder` / `colon` / `sleep` / `pineal` / `blood` / `uterus` / `mammaryGlands` / `sexualResponse` 与 `io.boundSessionId`，执行三档通知（普通 / 重要 / 紧急）、睡眠抬高重要门槛（92/95 mm）、紧急压制普通与重要、高潮事件 5 min 边沿通知（`lastOrgasmAtSimMin`）与高潮受阻反馈（`sexualOrgasmBlocked`，常规冷却内仍可投递 `context` 说明）、高潮/挤奶/哺乳退避缓解抑制、睡眠堆积 `sleepBacklog` 醒来集中发与滞回退避。M97 的 `thirst` 候选仅在 `interoception.volumeThirstMarked === true`（缺失或非布尔按 `false`）时使用容量主导 2/3 档文案，否则保留旧文；阈值、水位、滞回、退避与 `SIGNAL_PRIORITY` 均不变。`notify.parameters.json` 全部 19 项提醒参数均标为 `policy`（`source: null`），口渴缺失回退同步调整为 `0 mm`；本次生理校准与体感补丁尚未经过真机 DSH 会话实机复测，不能宣称已实机验收。
- 目前这些行为已覆盖于离线单元测试、真实 Gateway 集成测试（当前注册 4 个工具：`body_bind`、`body_state`、`body_act`、`body_intake`），以及早期真实 DSH `0.2.1-rc.2` CLI（`dsh --profile headless` + 本地 SSE mock LLM）对 `dshHomePath` 存档解析、3 个核心工具注册（含 `body_bind` `oneOf` schema 与自然语言 `body_act` 经 `ctx.llm.stream()` 翻译及同身体历史参考回传）、未绑定 `409`、绑定后无数字 `[身体背景感受]` 上下文注入及 `nsfw` 开关的实机联调；但长时运行的多分钟定时通知投递与真实远程在线模型估算准确率尚未重测，不能替代完整实机验收。

### OpenClaw 原生插件接入（当前实现）

仓库根目录提供 [`openclaw.plugin.json`](../openclaw.plugin.json)，并在 [`package.json`](../package.json) 中通过 `"openclaw": { "extensions": ["./openclaw/index.js"] }` 声明原生插件入口，零第三方依赖，与 DSH 入口 [`index.js`](../index.js) 互不干扰。OpenClaw 适配器不读取 DSH 的 `binding` 配置，继续由自身会话绑定策略维护（`autoBindSessionKey` 启动绑定与 `body_bind` 手动绑定）：

- **接入配置**：若本地开发仓含 `.beads/dolt/*.sock` 等非普通文件或符号链接，先用 `node tools/sync-openclaw-plugin.mjs ~/.openclaw/plugins-src/dsh-body [--with-nsfw]` 导出干净运行包（全部普通文件，保留单一 `lib/parameters.js` 实例）。在 OpenClaw 实例的 `openclaw.json` 中将插件目录加入 `plugins.load.paths`，在 `plugins.allow` 放行 `"dsh-body"`，在 `plugins.entries["dsh-body"]` 启用并设置 `hooks: { allowPromptInjection: true, allowConversationAccess: true }`，按需配置 `statePath`、`manifestPath`、`port`、`nsfwSexual`、`nsfwLactation`、`autoBindSessionKey`（如 `"agent:main:main"`，用于单主会话 Agent 启动即绑定且跨空闲重置保持稳定绑定）、`bootTimeoutMs`（身体 Gateway 就绪超时毫秒数，正整数，默认 `30000`）、`notificationIntervalMs`（通知泵轮询间隔毫秒数，正整数，默认 `1000`；schema 约束 `>= 100`）、`promptInjectionMode`、`weather`（可选 tick 外室外天气同步配置，见上节，schema 已声明于 `openclaw.plugin.json`）及 `translator`（缺省复用当前 Agent 主模型）；若 OpenClaw 使用受限 `tools.profile`（如 `"coding"`），在 `tools.alsoAllow` 中加入 `"body_bind"`、`"body_state"`、`"body_act"`。
- **`promptInjectionMode` 只认两个字面值**（见 [`openclaw/plugin.js`](../openclaw/plugin.js) 的 `before_prompt_build` 钩子）：缺省或任何其他取值（如 `system-prompt-owner`——它不是合法值）都静默回落为 `"prependContext"`。`"prependContext"`（默认）把静态认知准则与动态体感、NSFW/睡眠提示合并为同一段 `prependContext` 注入，`systemPrompt` 不被改动；`"systemContext"` 把认知准则单独经 `appendSystemContext` 注入，动态体感与提示仍走 `prependContext`（当会话未绑定身体或身体休眠/暂停时，两种模式下都只有认知准则，没有动态部分）。
- **行为映射**：`api.registerService` 托管单体/多体 Gateway 启停；`api.registerTool` 复用 [`tools.js`](../tools.js) 暴露 3 个零数值工具并按 `sessionKey` 隔离；[`openclaw/translator.js`](../openclaw/translator.js) 通过 `api.runtime.llm.complete` 翻译自然语言动作描述并复用 [`action-translator.js`](../action-translator.js) 校验与历史存储；`before_prompt_build` 注入认知准则、动态体感与关键词性欲信号；`before_tool_call` 与 `llm_output` 实现睡眠防梦游自动唤醒（与 DSH 入口同型：`before_tool_call` 提交 `reason: 'action'`、`llm_output` 提交 `reason: 'speech'`，但豁免清单更窄——豁免 `body_state`/`body_bind`、`body_act(sleep/wake_up)` 和衣柜只读查询，`set_environment` 的查询与踢被仍会唤醒）；通知泵将 `context` 投递到 `runtime.system.enqueueSystemEvent`、将 `wake` 投递到 `runtime.system.enqueueSessionEvent`。
- **按需观测**：插件默认仅启动回环 Gateway（如 `127.0.0.1:3210`），需要查看生理面板时可在**源码仓库**执行 `node tools/view-server.mjs --url http://127.0.0.1:3210` 只读挂载——同步导出的 OpenClaw 安装副本只含运行时文件，不含 `tools/` 与 `ui/`，该工具不可用；OpenClaw 下也不提供管理写入口，各宿主的管理面差异见[前端观测与受控配置层](#前端观测与受控配置层当前实现)。

### 独立进程内 Runtime、适配器与会话视图（当前实现）

[`gateway/runtime.js`](../gateway/runtime.js) 把单体 Gateway 的全部仿真语义（时钟、动作队列、绑定、检查点提交、通知与观测历史）抽成不含任何监听端口的进程内内核；[`gateway.js`](../gateway.js) 收缩为 HTTP 外壳，外观与历史版本一致（同步返回 + `.ready` 承诺 + `get port()`），所有行为委托 runtime。`package.json` 的 `exports` 暴露 `dsh-body/runtime` 子路径（`"./runtime": "./gateway/runtime.js"`）：宿主与集成方按包名导入 `startBodyRuntime` / `createBodyAdapter`，与仓内相对路径导入同一模块（`gateway/runtime.js` 已在 `files` 内）。

- **`startBodyRuntime(options)`**：与 `startGateway` 相同的启动参数减去 `port`（另有可选 `beforeCommit` 异步钩子，在首次存档提交之前执行——HTTP 外壳用它完成监听，保证「监听失败（含端口冲突）→ `ready` 拒绝 → 存档保持启动前原样」的语义两种入口完全一致）。返回的 runtime 同步可用、`.ready` 异步就绪；`ready` 解析出 `{ bodyId, port: null, statePath, active }`。暴露 `tick` / `submitAction` / `submitTranslatedActions` / `getTranslatedAction` / `getSnapshot`（`getState` 为同义别名）/ `getReceipt` / `getAction` / `getSchema` / `getConfig` / `getCapabilities` / `listActions` / `getNotifications` / `ackNotification` / `confirmNotificationInserted` / `getStateHistory` / `getNotificationHistory` / `bindSession` / `unbindSession` / `handoverSession` / `getHealth` / `isDormant` / `isFatal` / `getNsfw*` / `getBoundSessionId` / `getStatePath` / `subscribe` / `getSessionView` / `recordSexualCue` / `getNsfwActionCategories`。同存档同输入序列同固定墙钟下，进程内读取与 HTTP `/state`、`/actions/:id` 深相等（`test/gateway.runtime.test.mjs` 实测）。**生命周期由 owner（创建者）管理**：`stop()` 幂等，排空后清退全部订阅并释放写权；同一进程第二次独立挂载同一存档仍以 `DSH_STATE_IN_USE` 拒绝（绝不跨进程发现）。
- **`gateway.createAdapter()` / `createBodyAdapter(runtime)`**：HTTP 外壳的 `createAdapter()` 直接委托 `createBodyAdapter(runtime)`，同进程的其他使用者可通过它共享现有身体。直接调用 `createBodyAdapter` 时须传入 `startBodyRuntime` 创建的实例，否则抛 `TypeError`。数据面与绑定/通知确认全部委托同一 runtime；`subscribe(listener)` 登记自己的监听器并返回退订函数；`close()` 幂等、只摘除自己登记的订阅（之后 `subscribe` 抛错，数据面仍可读），**不停止身体**——多个适配器可并存，关闭其一不影响其他适配器继续提交并接收结算事件。
- **`handoverSession(sessionId, { expectedSessionId? })`（当前实现，仅适配器内部使用）**：runtime、`gateway` 与 `createBodyAdapter` 委托的原子换绑原语，**不暴露 HTTP 路由、不加入 `body_bind` action、不改变存档 schema 与 `boundSessionId` 单会话独占**。同会话 no-op；未绑定时等同 `bind`；已绑其他会话时按 `expectedSessionId` CAS（不匹配 `409`）在单次提交中替换绑定并清理旧会话通知 / `pendingSexualCue` / `demandDecisions` / `activeBatch.sexualCue`，保持时钟连续与既有快照/恢复预算/队列；写冻结返回 `503`；经 `coordinateBodyBind` 协调显式映射与跨身体占用。DSH 适配器（`lib/dsh-binding.js`）是当前唯一调用方，OpenClaw 适配器未接入。
- **`recordSexualCue` 与 `getNsfwActionCategories`**：`recordSexualCue(input)` 由宿主关键词通道调用，仅在身体就绪、未停机、`nsfwSexual` 开启且已装载模块声明了 `sexualCuePhrases` 时按绑定会话与消息 ID 去重记录轮次信号（不含聊天原文），命中即提交存档返回 `true`，否则（含 fatal）返回 `false`；`getNsfwActionCategories()` 返回按类别聚合的受门控动作集合（模块 `nsfwActionCategories` 元数据聚合加内置基线，见第 3 节），`body_act` 翻译官的类别剔除经它读取。
- **`subscribe` 发布语义**：只在**批次成功提交之后**按登记顺序同步发布 `{ type: 'settled', actionIds, notifications, simulatedSeconds, wallTimeMs, targetSimulatedSeconds }`（此刻回执已是 `applied`）；失败批次不发布；启动补算整体一次落盘、不逐轮发布，在线续跑的恢复轮提交时照常发布。监听器异常（同步 throw 或异步 reject）相互隔离并仅记日志，绝不回流仿真或阻断后续轮次。
- **`getSessionView(sessionId)`**：把存档事实折叠为 `{ active, dormant, fatal, nsfw, nsfwSexual, nsfwLactation, bound, boundToOther, engaged, sleeping, snapshotSleeping, simulatedSeconds, wallTimeMs }`，不暴露原始 `boundSessionId`（归属语义收敛为 `bound` / `boundToOther` / `engaged`）。`engaged` 表示该会话当前真实参与这具身体（激活、非 fatal、非休眠且归属匹配；不要求绑定且未绑定的开放身体把任意非空会话视作参与方）。**`sleeping = engaged && 快照 sleeping`**：fatal 停机、暂停与休眠下必为 `false`（`snapshotSleeping` 仍如实保留停表那一刻的快照值）。普通降级（瞬时失败重试中）不停机，睡眠视图照常有效。DSH 与 OpenClaw 的体感注入、睡眠行为规则与防梦游唤醒全部经该视图裁决：`fatal` 后宿主静默（不注入实时体感、不再尝试 `wake_up`），诊断仍走 `body_state`（`health?.fatal` 时返回停机文案）与 `GET /health.fatal`；fatal 下 `body_bind` 重新绑定仍可用于迁移/诊断，但不再附带实时 `feeling`。

### 前端观测与受控配置层（当前实现）

- **宿主无关协议与受控控制面（入口 barrel [`gateway/view-service.js`](../gateway/view-service.js)（实现位于 [`gateway/view/`](../gateway/view/)）+ [`gateway/body-admin.js`](../gateway/body-admin.js)（实现位于 [`gateway/admin/`](../gateway/admin/)））**：
  - `createBodyViewService(facade, { host, resolveSessionMeta, admin })` 与 `createViewRpcDispatcher(viewService)` 提供统一 JSON-safe 视图与控制协议：
    - 只读查询：`listBodies`、`resolveSession`、`getTopology`、`getSchema`、`getGraph`、`getConfig`、`getCapabilitiesMeta`、`getOverview`（含 `editable` 标记与状态 `fingerprint`）、`getState`、`getHistory`、`getActions`、`getNotifications`。其中 `getTopology` 统一聚合 **Agent / 宿主平台 → 会话（含实时绑定与 `bodies.json` 路由规则） → 身体实例（`v3` / 清单装配） → 已挂载器官清单** 的结构化节点与边。
    - Phase 1 受控写接口（仅在挂载 `createManagedBodyRegistry` 的 `admin` 时开放；Attach 只读模式一律拒绝并返回 `dsh-body/read-only` / HTTP `403`）：`validateBodyChange`（参数校验 + 独立临时 Worker `describe` / `createFieldRegistry` / `inject_fluid` 配对 Dry-run + 冻结部位与在途动作扫描，含修改 `nsfw*` / 启用开关时对现有队列待取消动作的预检告警）、`updateBodyConfig`、`updateBodyAssembly`、`createBody`、`updateSessionRoutes`。
  - **事务与安全硬约束**：写操作不热改运行中 Worker 状态，也不修改仓库 `organs/**/*.parameters.json` 或 `logs/by-state/*`。其中对既有身体的 `updateBodyConfig` / `updateBodyAssembly` 按单身体互斥锁执行「停旧 Gateway → 写入 `.bak.<ts>` 备份 → 原子写回存档（装配变更统一转为 `v3` `bodyDefinition` 单事实源并同步 `bodies.json`） → 受控重启该单个身体」，失败自动回滚备份；其余写端点的事务边界各不相同，见本节末「管理面差异与受控重载入口」。卸载部位的历史快照默认从 `snapshot.parts` 隔离迁入顶层 `retiredParts` 冻结留存（重装同模块时自动恢复，不驱动当前在役模块或宿主总结），仅在显式勾选 `purgeFrozenParts` 时清理。
  - **管理备份保留策略（当前实现，`dsh-71g`）**：`gateway/admin/files.js` 的 `backupFileIfExists()` 只在目标文件存在时创建 `<目标文件>.bak.<stamp>`（`stamp` 为 `Date.now()` 毫秒整数）受管备份，默认每个目标文件（已有身体存档、`bodies.json` 等分别计数）保留最近 **5** 份（内部常量 `MANAGED_BACKUP_KEEP`）。清理只匹配：与目标文件同目录、文件名精确以 `<目标文件名>.bak.` 开头、后缀为纯十进制数字的条目，且经 `lstat` 确认是普通文件；按数字时间戳从新到旧排序，始终保留最新受管备份及本次事务刚创建的备份，其余保留到 5 份上限。不触碰当前存档、`.bak.manual` 等非纯数字后缀、`.pre-migration.<stamp>.bak`、其他文件名/其他存档前缀的备份，以及目录、符号链接等非普通文件。清理只在对应受管写操作成功提交后执行（`syncSpecConfigBeforeBoot` 在写回后、`writeBodiesJsonAtomically` 在原子写回后、`updateBodyConfig` / `updateBodyAssembly` 在事务成功收尾后、单体/全量 `reloadBody` 在受控启新成功后）；失败或回滚事务不清理旧备份，回滚所需备份保留到事务结束。清理过程中的列目录、检查或删除失败只记录 `console.warn`（`Could not prune managed backups for ...` / `Could not delete expired managed backup ...`）并继续，不会回滚已成功的写操作或造成数据丢失；备份创建本身的失败仍按原逻辑抛出，不被吞掉。
- **零依赖自描述 Core UI（[`ui/core/`](../ui/core/)）**：
  - **总览驾驶舱**：包含当前活跃驱动条（运动/睡眠/胃排空/发热/待结算动作/高强体感）、中性原生 SVG 躯体空间分区热区图（[`ui/core/body-map.js`](../ui/core/body-map.js)，检测到纯非人/异构脚本时自动退化为「异构性状矩阵」）、带工程静息参考基线（明确非临床阈值）与近期 `Δ` 的生命体征卡、主观体感条及近期动作因果 `Δ` 流。
  - **挂载与配置 / 部位 / 时间轴 / 流向**：通过 CSS `@container` 双视口自适应（1440px 宽屏主从分栏与四栏 SVG 拓扑 / 360px DSH 窄侧栏 2×4 体征卡与纵向折叠树、流向卡片）；「部位」按 `stock/signal` → `flux` → 可折叠 `meta` 分层（`meta`/时间戳不画趋势线）并显式标出 `[已卸载 · 冻结历史]`；自动轮询按 `fingerprint` 跳过无变化重绘并在表单编辑期避免打断输入。
  - 严格保留原始单位，增量日志缺基线时留空不反向回填，`catch-up` 跳变以虚线区分。
- **DSH Web / Electron 面板（[`index.js`](../index.js) + [`lib/client.js`](../lib/client.js)）**：
  - 服务端将 `readyEntries` 包装为 `createManagedBodyRegistry`（重启单个身体时自动同步动态 Facade、通知泵与 `agent/disposed` 清理），并通过嵌套条件注入 `ctx.inject(['connection', 'webServer'], ...)` 挂载 `/dsh-body` RPC（优先经 `webServer.register` + `connection.admit` 注册，兼容回退 `connection.rpc.handle`；顶层 `inject` 保持 `['tools', 'agents']`，不影响 `headless`/`acp` profile；宿主不提供这两个服务时安全跳过、不挂载管理面），显式拒绝非 `owner` principal。
  - 客户端产物 [`lib/client.js`](../lib/client.js) 由零依赖脚本 `npm run build:client`（[`tools/build-client.mjs`](../tools/build-client.mjs)）预构建生成，零 `prepare` 依赖；通过 `package.json` 的 `exports["./client"]` 与 `dsh.client` 接入 DSH 右侧边栏与会话顶栏快捷按钮。修改 `ui/` 后需重新执行 `npm run build:client`。
- **Standalone 多身体观测与本地控制服务（[`tools/view-server.mjs`](../tools/view-server.mjs) + [`ui/standalone/`](../ui/standalone/)）**：
  - 默认采用 **Attach 只读 HTTP 代理模式**（`editable: false`，绝不触碰运行中身体的 `body-state.json`，避免双写竞争）：
    ```sh
    node tools/view-server.mjs --url http://127.0.0.1:3210
    # 或按 bodies.json 发现并只读聚合多具运行中的身体
    node tools/view-server.mjs --state ~/.dsh/dsh-body/body-state.json --port 3310
    ```
  - 仅 `--start --state <路径>`（不带 `--url`）才进入受控 `direct` 模式：自行启动该存档目录发现的各身体，并在本机回环 `POST /rpc/<endpoint>` 开放全部管理端点。**`--url` 优先于 `--start`**（Attach 永远只读）；direct 启动甚至可能在监听端口前就按 `bodies[id].config` 把配置写回存档，请使用独立存档路径（如 `/tmp/.../body-state.json`），或先停用占用这些存档的原 Gateway，避免双写。direct 模式无令牌鉴权，仅靠回环监听与 Host/Origin 头校验，请勿转发到公网。
- **管理面差异与受控重载入口**：
  - **两组接口分层。** Gateway 回环 HTTP（`/actions`、`/bind` / `/unbind`、`/state`、`/health` 等，见第 1 节）是动作、绑定与只读查询接口；`validateBodyChange` / `updateBodyConfig` / `updateBodyAssembly` / `createBody` / `updateSessionRoutes` / `reloadBody` 是**管理端点**，不在 Gateway HTTP 上暴露，只能经各宿主的管理面调用统一 RPC 派发器，不热改运行中 Worker、也不绕过动作队列。**各端点的事务边界不同，不要按统一承诺理解**：仅对**既有身体**的 `updateBodyConfig` / `updateBodyAssembly` 走「停旧 Gateway → `.bak` 备份 → 原子写回存档 → 受控启新」事务（失败回滚备份）；`reloadBody` 默认只是预检后停旧启新，**没有配置变更就不写档、也不产生备份**；`validateBodyChange` 只做 Dry-run 校验、不写任何文件也不停身体；`createBody` 是新建挂载新存档；`updateSessionRoutes` 只重写 `bodies.json` 的会话路由与内存 Facade，不停身体、也不改身体存档。
  - **Standalone `tools/view-server.mjs`** 的管理面差异集中在入口：Attach 模式全部写端点一律 `403`（`dsh-body/read-only`），仅 `--start --state` 且不带 `--url` 的 direct 模式才开放写端点，启用条件与存档独占边界见上方 Standalone 条目。
  - **OpenClaw 插件不提供 DSH 专属管理面**：只注册工具与 Gateway HTTP，管理端点没有任何入口，开发态 `watch` 也不接入。调整 `active` / `nsfwSexual` / `nsfwLactation` 等按「创建后按单一存档启动」内**暂停身体**段的「停机改存档顶层」流程；建档在源码仓库离线执行 `node tools/create-body.mjs`（见[OpenClaw 接入](#openclaw-原生插件接入当前实现)与本节末「离线建档与在线 `createBody` 相互衔接」）。
  - **受控重载 `reloadBody`（DSH 与 Standalone direct 显式调用）。** 器官脚本与参数只在 Worker 启动时加载，运行中直接改文件对当前 Worker 无效，也不做原地热替换。`reloadBody` 先在**独立临时 Worker** 预检（失败则原身体继续运行、不中断），通过后停旧启新：传 `bodyId` 重载单具身体；不传（或 `all` / `reloadTopology: true`）重读 `bodies.json`，全量同步增删身体、端口与会话路由。**器官与共享库脚本**在启用的身体上重载即重新 import、立即生效；**v3 存档参数默认保持建档时冻结的 `parameterFiles` 快照**，仅显式 `refreshParameters: true` 才备份重采磁盘参数文件（见[参数文件是只读输入](#参数文件是只读输入)）；旧清单流程的参数本来就在每次 Worker import 时读盘，重载自然生效。**暂停（`active: false`）的身体默认跳过临时 Worker 的模块重验、启动时也不加载器官脚本**（仅 v3 显式 `refreshParameters: true` 例外会重采），因此暂停身体的重载"成功"不代表脚本验证通过。
  - **开发态文件监听 `watch` 仅 DSH 插件接入**（Standalone direct 只有显式 RPC，OpenClaw 不接入）：插件配置 `watch: true`（或对象形 `watch: { debounceMs, refreshParameters }`）或环境变量 `DSH_BODY_WATCH=1` 开启后，监听 `bodies.json`、清单文件、器官/启动脚本目录与同目录 `*.parameters.json`（脚本触及本仓时另加 `lib/`），防抖后自动调用 `reloadBody`；预检失败只告警，运行中的身体不中断。**严禁**把运行态 `body-state*.json` 加入监听（存档写盘会触发自激循环）；宿主侧插件自身代码不在监听范围内。
  - **宿主插件代码的更新不属于受控重载。** `reloadBody` 与 `watch` 都不重载 `index.js`、`multibody.js`、`openclaw/` 等宿主层文件：DSH 下更新插件后是否需要重启宿主，由所用 DSH 版本的插件装载机制决定，本插件不作统一保证——插件已按 `pendingShutdowns` 串行协调自身关停，配合宿主热重载时避免端口占用冲突（`EADDRINUSE`），但不要求也无法保证所有版本免重启；OpenClaw 的同步安装副本自包含，更新插件需重新执行 `node tools/sync-openclaw-plugin.mjs <目标目录>` 后由 OpenClaw 按自身生命周期重载，完整示例见[OpenClaw 接入](#openclaw-原生插件接入当前实现)。
  - **离线建档与在线 `createBody` 相互衔接。** 离线建档 `node tools/create-body.mjs`（见[创建后按单一存档启动](#创建后按单一存档启动)）在任意指定路径生成 v3 存档，需自行在插件配置或 `bodies.json` 指向它；管理端点 `createBody`（仅 DSH 管理面或 Standalone direct 可达）则在 `<主存档目录>/bodies/<bodyId>/body-state.json` 新建 v3 存档并**立即启动挂载**，同时写入 `bodies.json` 与可选会话路由。两条路径产出的都是 v3 存档：在线建档可用 `updateBodyAssembly` 继续调整挂载，离线建档可随时通过切换 `statePath` 启用。
- **当前前端验收边界与后续暂缓项**：
  - **已实现并验证**：Gateway `/schema` & `/config` & `/actions`、多身体 `view-service`、`body-admin` 控制面（Dry-run、`.bak` 备份、v3 装配切换、冻结保留/清理、新建身体与路由更新、Attach 只读 403 阻断）、49 部位与异构非人脚本自描述渲染、总览 `ui/core/body-map.js` 分区热区图接线（联动总览体感过滤与「部位」页分区筛选）及 `lib/client.js` DSH 槽位注册均已通过单元测试与真实 Gateway 联测（`test/gateway.view.test.mjs`、`test/ui.frontend.test.mjs`）；此前已在本地无头 Chrome 完成 1440×900 与 360×800 双视口零溢出/零报错验证，新接线的躯体分区热区图尚待补跑双视口无头 Chrome 视觉复测。
  - **尚未验证 / 仍为 Phase 2 暂缓**：尚未在运行中的 DSH Web / Electron Desktop 容器页面内完成真机端到端交互联调；Phase 2 拖拽式器官节点/连线编辑器、`inject` 路径映射编辑、自动依赖补齐求解器、运行期无重启热插拔、第三方未受信任脚本文件浏览及 24h+ 长时程时序存储均仍处于暂缓状态。

**排查顺序：** `/capabilities` 没有动作名，先用 `/health` 确认身体 `active`（非 `false`），再核对清单里的脚本路径、模块导出的 `actionTypes`、NSFW 包是否放置（`sex` / `orgasm` 未拉包时 `403` 文案为 `unavailable because its module is not loaded`，与开关关的 `disabled` 文案区分）以及是否因类别开关关闭（回退 `nsfw`）被过滤。启用且已绑定时无处理者的新动作是 `422`（回执附带排序后的 `supportedActionTypes` 清单，可直接对照排查装载缺口；`sex` / `orgasm` 例外：`physicalActivity` 声明 `sex`，未拉包统一走 `403 unavailable`——泌乳动作无此例外，模块缺席就是 `422`。注意缺包检查先于开关检查：开关关且包缺席时提交 `sex` 拿到的也是 `unavailable` 文案而非 `disabled`），`active: false` 或未绑定休眠时是 `409`，类别关闭时提交对应动作（`sex` / `orgasm` 随 `nsfwSexual`、`express_milk` / `breastfeed` 随 `nsfwLactation`）在 HTTP 侧是 `403`；同一 `id` 换了载荷也是 `409`。动作已经 `queued` 但状态没变，先看 `effectiveAt` 和 `/state` 的仿真时刻，再看 `/health` 的心跳错误，以及 `GET /actions/:id` 检查是否在重启对账后被取消为 `status: 'failed'`（按 `failedReason` 区分 `no-handler` 缺处理者、`invalid-payload` 载荷非法、`nsfwSexual-disabled` / `nsfwLactation-disabled` 类别开关关闭取消）。如果已经 `applied`，但数值没变，查脚本对类型、字段和单位的判断：`applied` 表示批次提交成功，不保证某个模块实际改了值。
