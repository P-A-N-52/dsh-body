# dsh-body

> 版本：`v0.2.0`

`dsh-body` 是 [DSH](https://github.com/deepseek-ai/deepseek-harness) 的虚拟身体插件。

它在后台为 AI 运行一套**按分钟持续推进、可存档恢复的生理仿真引擎**：吃喝、运动、睡眠、环境冷热与时间流逝都会真实改变身体状态，即使暂时没有对话，身体也会继续运转。AI 不用靠“临场编造”来扮演身体反应，而是直接感受饥饿、口渴、困倦、冷热、疲惫等变化。

> [!NOTE]
> **不是医学或健康工具**：当前全库共有 59 份 `.parameters.json`（`organs/` 58 份 + 共享释放判据 `lib/sexual-release.parameters.json` 1 份；不含 `experiments/`，`sexual-response` 的参数随 M55 拆仓归内容仓）、779 条参数，其中工程假设 `design` 665 条、提醒策略 `policy` 33 条、文献先验 `prior` 20 条、待用户自填/默认关闭门控 `unset` 60 条、开发拟合 `fitted_dev` 1 条，**没有任何一条经过独立人体或临床实测验证（`validated`: 0）**。本项目用于 AI 陪伴与具身交互仿真，不能作为医疗、营养或健康判断依据。

## 装上之后会有什么不同？

- **说人话就能驱动身体**：AI 只要用自然语言描述动作（比如“喝了一杯冰美式”“慢跑二十分钟”），内置翻译官会自动结合近期习惯翻成对应的生理输入，吃喝时还会返回味觉和口感反馈。
- **纯定性体验，不剧透数字**：AI 读到的是“有点口渴”“微凉”“犯困”这类主观体感，不会把毫升、毫摩尔等内部数值塞进对话，避免聊天像在念体检报告（原始数值仅保存在本机接口与日志中，方便调试）。
- **轻度体感静默注入，强烈不适主动提醒**：轻微变化会悄悄放进背景上下文；明显口渴、极度困倦、憋尿或明显不适时会主动唤醒会话。睡眠期间如果误触发发言或非豁免工具，还会自动触发醒来（防“梦游”）。
- **默认休眠、按需绑定，支持多具身体**：插件默认不接管任何会话，需先绑定身体后才开始推进；重启后默认保留原有绑定关系且防止其他会话误抢。通过配置 `bodies.json`，还可以给不同会话各自挂接独立的虚拟身体。DSH 适配器还可选配置 `binding`，按“当前文件夹最新会话（`folder-latest`）”或“固定会话（`fixed-session`）”自动维护单会话绑定；省略时仍保持手动兼容默认，OpenClaw 适配器维持现有会话绑定。

## 快速开始

### 环境要求

- 本地运行测试与离线重放：**Node.js ≥ 22.18**（零第三方依赖，直接运行本地 `.ts` 脚本）。
- 挂载到上游 DSH 宿主（如 `dsh-v0.2.3-alpha.2`）时，以 DSH 宿主自身的 Node 版本要求为准（`^24.22.3 || >=26.13.1`）。
- 安装到 `node_modules` 时，宿主入口为纯 `.js`；器官脚本由独立 Worker 加载，`gateway/body-worker.js` 使用 `registerHooks` 和 `stripTypeScriptTypes` 在 Worker 内为器官 `.ts` 文件擦除类型。器官脚本只能使用可擦除的 TypeScript 语法。

### 接入 DSH 运行

已安装 DSH CLI 时，在 `dsh-body` 源码目录下执行：

```sh
dsh plugin --profile web add "$(pwd)"
dsh web
```

保持 DSH 运行，在另一个终端检查健康状态：

```sh
curl -fsS http://127.0.0.1:3210/health
```

- Gateway 默认仅监听本机 `127.0.0.1:3210`，**没有令牌鉴权**，请勿直接转发到公网。
- 默认身体存档保存在 `$DSH_HOME/dsh-body/body-state.json`（通常是 `~/.dsh/dsh-body/body-state.json`）。
- 进入对话后，先通过 `body_bind` 将当前会话绑定到身体，身体即从休眠状态唤醒并开始运转（DSH 插件配置 `binding` 启用自动绑定后由适配器维护，无需模型主动调用）。日常上手步骤、常见操作与报错排查见[使用说明（面向使用者）](docs/usage/human-guide.md)。

### 不装 DSH，直接本地试跑

在源码目录即可跑通全部单元测试与离线重放（不会写入个人存档，也不涉及真实会话通知）：

```sh
git clone https://github.com/P-A-N-52/dsh-body.git
cd dsh-body
npm test

# 快速重放 5 模块简化子集（喝下一罐 330 mL 可乐）
node tools/replay.mjs scenarios/p1-cola-330.json

# 按完整成人清单重放（饮水 240 mL，同时校验跨器官守恒）
node tools/replay.mjs --manifest body-modules.json scenarios/m1-water-240.json
```

### 用创建 JSON 建一具新身体

```sh
node tools/create-body.mjs body-modules.json /path/to/new/body-state.json
```

这条命令创建默认成人身体，返回实际挂载的 `moduleIds` 和跳过的 `missingScripts`。也可选择女性、男性、脂质预设，或使用 [最小建档示例](docs/examples/body-create.example.json)。在插件里把 `statePath` 指向生成的存档，`manifestPath: null` 要求该路径已有建好的 v3 存档。详见[创建与恢复说明](docs/gateway-and-scripts.md#创建后按单一存档启动)。

## 内置身体预设与功能范围

仓库提供 **4 份可直接用于 v3 建档的预设**。下表按未安装 DLC 统计，各预设使用独立存档。

| 预设清单 | 规模 | 适用场景与特色 |
| --- | --- | --- |
| [`body-modules.json`](body-modules.json)（默认） | 49 部位 / 44 份参数文件 | 通用成人身体，覆盖日常代谢、体液、心肺、节律、温控与体感。 |
| [`body-modules.female.json`](body-modules.female.json) | 52 部位 / 47 份参数文件 | 在默认基础上增加卵巢周期激素、子宫和乳腺。 |
| [`body-modules.male.json`](body-modules.male.json) | 51 部位 / 46 份参数文件 | 在默认基础上增加睾丸和附睾，覆盖睾酮调节与储精、排空。 |
| [`organs/presets/human-lipid/body-modules.json`](organs/presets/human-lipid/body-modules.json) | 56 部位 / 51 份参数文件（装包后 58 / 53） | 在默认基础上加入膳食长链脂质链。详见[脂质预设启用说明](organs/presets/human-lipid/README.md)。 |

### 目前模拟了哪些生理过程？

- **进食、饮水与消化**：食管转运与呛咳不适、唾液湿润与口干、胃排空与饥饿感、十二指肠与小肠吸收、结肠回水与排便。
- **体液与泌尿**：水分平衡与口渴感、肾脏产尿与糖排泄、膀胱充盈、主动排尿及过度充盈时的失禁提醒。
- **能量与运动**：血糖与胰岛素/胰高血糖素调节、肝糖原与头/躯干/四肢分区肌糖原消耗、运动强度与疲劳恢复。
- **心肺与内分泌稳态**：心率/心输出/血压与血氧供需、呼吸通气与喘息、甲状腺/肾上腺应激（皮质醇）/甲状旁腺与血钙缓冲。
- **睡眠节律与主动提醒**：褪黑素与昼夜节律、睡眠分期与睡眠债、自主神经状态、中枢奖赏，以及汇总全部感官信号的无数字提醒系统。
- **冷热环境与穿衣**：支持显式设置室内外温湿度、局部风速、短波太阳辐射、紫外线与穿脱衣层，结合出汗、蒸发散热、日晒代理与体温调节给出冷热、潮湿体感；室外天气同步默认为关闭，仅在宿主显式配置粗坐标（或运行独立同步脚本）时于 tick 外按 TTL 拉取，绝不自动穿脱衣。
- **只读体成分**：提供全身体成分的只读读数，未提供输入时保留为未知。

> 另附未挂入默认清单的可选替换脚本（如中枢/肾性尿崩症变体、缺四肢肌肉摄糖入口等），按需在清单里替换即可。具体公式、字段与单位见各器官目录的 `README.md`。

### 提供给 AI 的 4 个工具

| 工具 | 作用 |
| --- | --- |
| `body_bind` | 绑定、解绑当前会话与身体，或查询绑定与运行状态。 |
| `body_state` | 获取纯定性、零数字的当前主观感受（可查看全局，也可聚焦某个部位或不适项）。 |
| `body_act` | 提交身体动作：日常包括 `eat`、`drink`、`urinate`、`defecate`、`exercise`、`stop_exercise`、`sleep`、`wake_up`，以及环境/穿衣动作 `set_environment`、`wardrobe`、`wear_layer`、`remove_layer`；也自动接纳自定义器官声明的新动作。 |
| `body_intake` | 只读发现与查询版本化固定餐品预设及饮食辅助函数（提交摄入仍走 `body_act`）。 |

> 注：`body_intake` 当前由 DSH 插件提供；OpenClaw 入口当前暴露 `body_bind`、`body_state`、`body_act` 3 个工具。面向 AI 的分层使用入口见 [`docs/usage/ai/README.md`](docs/usage/ai/README.md)。

## 自定义与扩展

`dsh-body` 按“数据配置 + 独立器官模块”组织，大多数个性化调整不需要改引擎代码：

- **调整个体体格与参数**。v3 在创建 JSON 里修改 `profile` 或 `parameters` 后建到新存档路径。旧档的参数编辑口径见[个体参数覆盖示例](CONTRIBUTING.md#个体参数覆盖示例)。
- **自由增删或自建器官**：通过 `manifestPath` 指向自定义清单，即可增删、替换任意部位的 `.ts` 脚本。新增一个器官（哪怕是翅膀、尾巴等非标器官）只需编写单个模块并导出 `id`、`fields`、`initialState`、`heartbeat(io)`；模块还可导出自定义动作，并向 `interoception.sensations` 上报自定义体感，自动接入 `body_state` 与主动提醒链路。
- **调整体温基准与多身体部署**：可在清单中通过 `thermalDefaults` 定制参考体温区间；在默认存档同目录放置 `bodies.json` 即可同时运行多具身体并按会话路由。详见 [Gateway 使用与开发指南](docs/gateway-and-scripts.md)。

## 底层运行原理

```mermaid
flowchart TD
    Boot["启动：读取脚本清单和存档"] --> Active{"是否启用且已绑定？"}
    Active -->|停用或休眠| Paused["冻结时钟；状态可查，新动作返回 409"]
    Active -->|启用| Tick["恢复与调度：每轮固定 60 仿真秒"]
    Input["新动作：body_act / POST /actions"] --> Queue["落盘入队，返回 202 queued"]
    Tick --> Batch["01 锁定本轮批次：选取到期动作，先保存 activeBatch"]
    Queue --> Batch
    Batch --> Run["02 BodyWorker 串行计算：各脚本读同一份轮初快照，只暂存结果"]
    Run --> Settle{"03 Gateway 校验并结算（write → add → transfer）"}
    Settle -->|成功| Commit["04 整轮提交：写临时文件 → 替换存档 → 发布快照、时钟、回执与待发通知"]
    Settle -->|超时或普通异常| Retry["丢弃暂存结果，保留原快照与批次"]
    Retry -. 用原批次重新计算 .-> Run
    Settle -->|操作校验 fatal| Fatal["不提交，停止调度；查看 /health 排查"]
    Commit --> State["读取已提交快照：body_state / GET /state"]
    Commit --> Notify["投递会话通知：按 sessionId 投递，成功后 ACK"]
```

核心设计只有四句话：

1. **一具身体、一条时钟、一份存档**：[Gateway](gateway.js) 在主线程管理动作队列、调度和落盘，独立工作线程 [BodyWorker](gateway/body-worker.js) 按 **60 秒固定步长**推进仿真。不管脚本算得快慢，时间都只按固定步长前进。
2. **先排队、同快照、整轮提交**：动作先进入队列（返回 `202 queued`），等到下一轮才统一结算；同一轮里所有器官看到同一份轮初快照，互不干扰。单器官只改自己的状态，跨器官物质转移交给 Gateway 统一按 `write → add → transfer` 校验结算，整轮算完原子写盘。
3. **容错与暂停恢复**：普通脚本报错或超时会整轮回滚并在下一轮用原批次重试，不会写坏存档；跨器官操作校验失败则进入 `fatal` 停止调度，可通过 `/health` 排查。正常重启最多自动补算离线的生理变化（默认上限 `720` 分钟，补算期不狂发旧通知）；手动暂停（存档顶层 `active: false`）或未绑定休眠时会冻结时钟，恢复时不补算。
4. **滚动日志与隐私提示**：Gateway 会在 `<bodyDir>/logs/by-state/<存档文件名>/` 下按存档隔离保存最近状态变化（`state-history.jsonl`）、通知送达轨迹（`notification-history.json`）和动作翻译历史（`action-translations.json`）。原始数值（包括自填的体格或体成分）会落在本机接口和日志里，取消配置不会回溯擦除旧日志，分享日志前请注意检查。

## 当前局限与验收状态

- **可视化观测与受控配置原型（当前实现）**：内置宿主无关视图与控制服务（[`gateway/view-service.js`](gateway/view-service.js) + [`gateway/body-admin.js`](gateway/body-admin.js)）与零依赖自描述 Core UI（[`ui/core/`](ui/core/)），同时提供 DSH Web / Electron 右侧边栏与会话顶栏入口（预构建 [`lib/client.js`](lib/client.js)）及独立多身体查看/控制服务 [`tools/view-server.mjs`](tools/view-server.mjs)。包含活跃驱动条、中性 SVG 躯体分区热区图（[`ui/core/body-map.js`](ui/core/body-map.js)，联动总览体感过滤与「部位」页分区筛选，纯非人/异构脚本自动退化为性状矩阵）、带工程基线（非临床阈值）与 `Δ` 增量标签的生命体征卡、因果动作变动流、CSS `@container` 宽窄双视口自适应，以及 Phase 1 受控配置与基础挂载编辑（Dry-run 校验、`.bak` 自动备份、v3 存档切换、冻结快照保留/可选清理、新建身体与会话路由编辑；Attach 旁观模式强制只读 403）。
- **当前尚未实现的能力**：
  - Phase 2 拖拽式器官节点/连线编辑器、`inject` 路径映射编辑、自动依赖求解器、24h+ 长时程历史时序存储与 SSE/WS 推送仍处于暂缓状态；
  - 一具身体目前仅支持单会话独占绑定，不支持多会话共用同一具身体；DSH 适配器可选按文件夹最新会话或固定会话自动维护该单绑定（默认手动，见开发指南）；OpenClaw 维持现有会话绑定；`binding` 的多身体自动路由未映射会话与真实目标宿主 `0.2.3-alpha.2` 的宿主服务探针尚未完成；
  - 暂未建模完整免疫系统（病原体、细胞因子与免疫档位；当前仅含显式 `set_inflammation` 触发的最小发热驱动通道）、精细左右肌群/关节疲劳酸痛、代谢性酸碱平衡与 PaO₂/氧合曲线（当前仅含最小呼吸 CO₂/PaCO₂ 与急性线性 HCO₃/pH 读数）、药物代谢（PK/PD）与临床疾病诊断；
  - 不会自动穿脱衣物、默认不开启外网天气拉取（仅在宿主 `weather` 显式配置粗坐标时于 tick 外定时同步，禁止自动 IP 定位与 raw IP）、不在运行中的 Worker 内做原地热替换；器官脚本与参数更新已支持受控重载（管理面 `reloadBody` 或 DSH 侧显式开启的开发态 `watch`，预检通过后停旧启新、身体运行无需重启宿主，入口按宿主管理面区分，宿主插件自身的代码更新不属于受控重载，详见[开发指南](docs/gateway-and-scripts.md#前端观测与受控配置层当前实现)），Worker 也不是安全沙箱。
- **验收状态说明**：核心 Gateway、基础三清单与多身体路由已有单元测试、离线重放与容器内 DSH 挂接观察；选配脂质链、热平衡、重启保活与前端观测/Phase 1 受控配置原型已通过单元测试与真实 Gateway 联测（[`tools/verify-integrated-body.mjs`](tools/verify-integrated-body.mjs)、`test/gateway.view.test.mjs`、`test/ui.frontend.test.mjs`）；此前已完成本地无头 Chrome 1440×900 / 360×800 双视口零溢出校验，新接线的 `body-map.js` 躯体分区热区图尚待补跑双视口无头 Chrome 视觉复测，前端面板亦尚未在真实运行中的 DSH Web / Electron 容器画面中完成端到端实机联调。

## 文档与代码导航

| 入口 | 看这里了解什么 |
| --- | --- |
| [`docs/usage/human-guide.md`](docs/usage/human-guide.md) | **首次使用先读**：能做什么、常见操作怎么说、如何区分排队与生效，以及常见报错排查（不塞开发细节）。 |
| [`docs/usage/ai/README.md`](docs/usage/ai/README.md) | **面向 AI 的分层入口**：工具总览、动作类别路由与核心行为约束；选定类别后再按需展开参数、单位与返回含义。 |
| [`docs/gateway-and-scripts.md`](docs/gateway-and-scripts.md) | **开发参考**：完整配置、HTTP 接口、存档字段、参数定制、气候衣层、多身体以及手写第一个器官脚本的教程。 |
| [项目结构与文件职责](docs/gateway-and-scripts.md#项目结构与文件职责) | 查运行入口、Gateway 内部文件、器官目录、测试工具和文档归属。 |
| [JSON 文件分工](docs/gateway-and-scripts.md#2-有哪些-json分别由谁管理) | 查清单、单体存档、部署配置、参数、历史和离线输入由谁读写及何时生效。 |
| [`docs/gateway-operations.md`](docs/gateway-operations.md) | 跨器官操作层（`write` / `add` / `transfer`）与 `reads` 契约、结算边界。 |
| [`docs/performance-guidelines.md`](docs/performance-guidelines.md) | 心跳热路径与 V8 性能优化规范、基线复现与验收口径。 |
| [`docs/model-validation.md`](docs/model-validation.md) · [`benchmarks/`](benchmarks/) | 参数六档证据边界、离线轨迹比较、开发拟合与独立验证门禁。 |
| [`docs/organ-hormone-signal-matrix.md`](docs/organ-hormone-signal-matrix.md) · [`docs/responsibility-plan.md`](docs/responsibility-plan.md) | 器官—激素—信号矩阵与人体数据缺口、职责划分与建档/恢复取舍。 |
| [`docs/README.md`](docs/README.md) | `docs/` 全景文档索引（权威指南、核心设计规格、历史审计与计划档案分类）。 |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 参与开发、个体参数覆盖示例、非标器官接入与证据登记规范。 |
| [`organs/human-organs/`](organs/human-organs/)、[`organs/human-compartments/`](organs/human-compartments/) | 26 个器官与 10 个生理隔室的实现代码、默认参数、证据笔记与各自 `README.md`。 |
| [`organs/body-inputs/README.md`](organs/body-inputs/README.md)、[`organs/presets/human-lipid/README.md`](organs/presets/human-lipid/README.md) | 环境温湿度与衣层输入说明、选配膳食长链脂质预设启用指南。 |
| [`adapters/body-console/README.md`](adapters/body-console/README.md) · [`adapters/dsh-cli/README.md`](adapters/dsh-cli/README.md) · [`adapters/dsh-updater/README.md`](adapters/dsh-updater/README.md) | 独立宿主适配器（终端 TUI/CLI 与在线安全更新器；不随根 npm 包发布）。 |
| [`experiments/nonhuman-traits/README.md`](experiments/nonhuman-traits/README.md) | 非人形特征扩展实验原型（独立于主发布包）。 |
| [`docs/2026-11-27-session-isolation-open-questions.md`](docs/2026-11-27-session-isolation-open-questions.md) | 会话绑定、重启保活基线与开放设计讨论。 |
| [`docs/superpowers/specs/`](docs/superpowers/specs/) | 各功能模块的设计规格（是否已落地以当前代码和测试为准）。 |
| [`docs/virtual-body.md`](docs/virtual-body.md) | 远期设计草案与路线图（**愿景目标，不等于已实现功能**）。 |
| [`index.js`](index.js)、[`gateway/`](gateway/)、[`tools/`](tools/) | DSH 插件入口、Gateway 引擎源码，以及离线重放（`replay.mjs`）和整合联测脚本（`verify-integrated-body.mjs`）。 |

## 本人后记

坏了，好像做成人体的数学建模了...
各位大佬别挑刺啊，本人生物水平仅限于高中级别，很多理论建模和后续完善依赖于AI，并且因为复杂度已经做出来很多取舍和改变了，有问题也欢迎指出来。

## 许可证

本项目的原创代码和文档采用 [MIT License](LICENSE)。第三方内容仍遵循各自的许可。
