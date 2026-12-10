# dsh-body

> 版本：`v0.2.0`

`dsh-body` 是 [DSH](https://github.com/deepseek-ai/deepseek-harness) 的虚拟身体插件。

它在后台为 AI 运行一套**按分钟持续推进、可存档恢复的生理仿真引擎**：吃喝、运动、睡眠、环境冷热与时间流逝都会真实改变身体状态，即使暂时没有对话，身体也会继续运转。AI 不用靠“临场编造”来扮演身体反应，而是直接感受饥饿、口渴、困倦、冷热、疲惫等变化。

> [!NOTE]
> **不是医学或健康工具**：当前全库共有 56 份 `.parameters.json`（`organs/` 55 份 + 共享释放判据 `lib/sexual-release.parameters.json` 1 份；`sexual-response` 的参数随 M55 拆仓归内容仓）、420 条参数，其中工程假设 `design` 374 条、提醒策略 `policy` 20 条、文献先验 `prior` 19 条、待用户自填 `unset` 6 条、开发拟合 `fitted_dev` 1 条，**没有任何一条经过独立人体或临床实测验证（`validated`: 0）**。本项目用于 AI 陪伴与具身交互仿真，不能作为医疗、营养或健康判断依据。

## 装上之后会有什么不同？

- **说人话就能驱动身体**：AI 只要用自然语言描述动作（比如“喝了一杯冰美式”“慢跑二十分钟”），内置翻译官会自动结合近期习惯翻成对应的生理输入，吃喝时还会返回味觉和口感反馈。
- **纯定性体验，不剧透数字**：AI 读到的是“有点口渴”“微凉”“犯困”这类主观体感，不会把毫升、毫摩尔等内部数值塞进对话，避免聊天像在念体检报告（原始数值仅保存在本机接口与日志中，方便调试）。
- **轻度体感静默注入，强烈不适主动提醒**：轻微变化会悄悄放进背景上下文；明显口渴、极度困倦、憋尿或明显不适时会主动唤醒会话。睡眠期间如果误触发发言或非豁免工具，还会自动触发醒来（防“梦游”）。
- **默认休眠、按需绑定，支持多具身体**：插件默认不接管任何会话，需先绑定身体后才开始推进；重启后默认保留原有绑定关系且防止其他会话误抢。通过配置 `bodies.json`，还可以给不同会话各自挂接独立的虚拟身体。

## 快速开始

### 环境要求

- 本地运行测试与离线重放：**Node.js ≥ 22.18**（零第三方依赖，直接运行本地 `.ts` 脚本）。
- 挂载到上游 DSH 宿主（如 `dsh-v0.2.3-alpha.2`）时，以 DSH 宿主自身的 Node 版本要求为准（`^24.22.3 || >=26.13.1`）。
- 注意：Node 原生类型擦除仅支持本地源码路径的 `.ts`，不要直接打包进 `node_modules` 使用。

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
- 进入对话后，先通过 `body_bind` 将当前会话绑定到身体，身体即从休眠状态唤醒并开始运转。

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
| [`body-modules.json`](body-modules.json)（默认） | 46 部位 / 41 份参数文件 | 通用成人身体，覆盖日常代谢、体液、心肺、节律、温控与体感。 |
| [`body-modules.female.json`](body-modules.female.json) | 49 部位 / 44 份参数文件 | 在默认基础上增加卵巢周期激素、子宫和乳腺。泌乳支路由 `nsfwLactation` 控制，默认关闭。 |
| [`body-modules.male.json`](body-modules.male.json) | 48 部位 / 43 份参数文件 | 在默认基础上增加睾丸和附睾，覆盖睾酮调节与储精、排空。 |
| [`organs/presets/human-lipid/body-modules.json`](organs/presets/human-lipid/body-modules.json) | 53 部位 / 48 份参数文件 | 在默认基础上加入膳食长链脂质链。建档时若 NSFW DLC 已安装，会额外装配性反应和文本性欲两个部位。详见[脂质预设启用说明](organs/presets/human-lipid/README.md)。 |

### NSFW DLC 包（`body-modules-nsfw.json` 与 `dsh-body-nsfw` 内容仓）

用 v3 建档时，在创建 JSON 的 `scripts` 里选入 DLC 的 `response.ts` 和 `desire.ts`，内容开关用 `nsfwSexual`。前者处理性反应动作，后者用中英词表识别已绑定会话中的可见用户消息，短暂影响性欲读数。两者可独立选装。详见 [v3 创建与恢复说明](docs/gateway-and-scripts.md#创建后按单一存档启动)。

`sexual-response` 模块由内容仓单独提供。旧清单模式在 Gateway 启动读取主清单时，若**主清单文件所在目录**存在 `body-modules-nsfw.json`（NSFW DLC 包清单），会自动把它的脚本合并装载（追加在主清单之后；脚本相对路径按**传入清单路径的所在目录**解析——`gateway/config.js` 用传入清单路径的 `dirname` 解析条目，不解析符号链接目标，所以清单条目解析后仍落在本仓 `organs/` 下，再由器官目录符号链接把模块重定向到内容仓）；文件不存在则**静默降级**为纯主清单模式，不报错、不加载。

内容包的物理归宿是独立内容仓 **`dsh-body-nsfw`**（与本仓同级，如 `~/桌面/dsh-body-nsfw`）：内含完整的 `organs/human-organs/sexual-response/` 目录（脚本 + 参数 + 证据笔记 + 测试）、NSFW DLC 清单 `body-modules-nsfw.json`，以及指向主仓共享库的 `lib` / `json-safe.js` 符号链接（保证运行时只有一份 `lib/parameters.js` 实例，`nsfwSexual` 门控语义一致）。**M55 起主仓不再内置包文件**（已从仓库删除并加入 `.gitignore`）：拉包 = clone 内容仓到本仓同级后放两个符号链接；卸载 = 删除这两个链接（裸仓不报错，`optionalScripts` 静默降级）。两个链接的相对目标深度不同（清单一层向上、器官目录三层向上）：

```bash
# 拉包（在主仓根目录执行；内容仓需与主仓同级）
git clone <dsh-body-nsfw 仓库地址> ../dsh-body-nsfw
ln -s ../dsh-body-nsfw/body-modules-nsfw.json body-modules-nsfw.json
ln -s ../../../dsh-body-nsfw/organs/human-organs/sexual-response organs/human-organs/sexual-response
# 卸载（删两个链接即可，裸仓静默降级）
rm body-modules-nsfw.json organs/human-organs/sexual-response
```

装载后的行为仍受 `nsfwSexual` 门控（M46 语义不变）：**未拉包**（模块未装载）时 `sex` / `orgasm` 返回 `403`，文案为 "unavailable because its module is not loaded"（`nsfwModuleLoaded: false`）；**拉了包但开关关**时同样 `403`，文案为 "disabled when nsfwSexual is false"（`nsfwSexual: false`）。前者提示「能力不可用（未拉包）」，后者提示「能力未开启（开关关）」。

### 目前模拟了哪些生理过程？

- **进食、饮水与消化**：食管转运与呛咳不适、唾液湿润与口干、胃排空与饥饿感、十二指肠与小肠吸收、结肠回水与排便。
- **体液与泌尿**：水分平衡与口渴感、肾脏产尿与糖排泄、膀胱充盈、主动排尿及过度充盈时的失禁提醒。
- **能量与运动**：血糖与胰岛素/胰高血糖素调节、肝糖原与头/躯干/四肢分区肌糖原消耗、运动强度与疲劳恢复。
- **心肺与内分泌稳态**：心率/心输出/血压与血氧供需、呼吸通气与喘息、甲状腺/肾上腺应激（皮质醇）/甲状旁腺与血钙缓冲。
- **睡眠节律与主动提醒**：褪黑素与昼夜节律、睡眠分期与睡眠债、自主神经状态、中枢奖赏，以及汇总全部感官信号的无数字提醒系统。
- **冷热环境与穿衣**：支持显式设置环境温湿度和穿脱短袖/外套，结合出汗、蒸发散热与体温调节给出冷热、潮湿体感（不自动拉天气，也不自动穿脱衣）。
- **只读体成分与可选亲密能力**：提供全身体成分与乳房组织组成的只读读数（未填输入时保持未知，不靠身高体重或性别瞎猜）；性反应与泌乳入口默认关闭（`nsfwSexual` / `nsfwLactation`，未配置时回退 `nsfw`），按需在配置或存档顶层开启；性反应模块还要求先放置 NSFW 包（`body-modules-nsfw.json`，内容仓 `dsh-body-nsfw`，见上）。

> 另附未挂入默认清单的可选替换脚本（如中枢/肾性尿崩症变体、缺四肢肌肉摄糖入口等），按需在清单里替换即可。具体公式、字段与单位见各器官目录的 `README.md`。

### 提供给 AI 的 3 个工具

| 工具 | 作用 |
| --- | --- |
| `body_bind` | 绑定、解绑当前会话与身体，或查询绑定与运行状态。 |
| `body_state` | 获取纯定性、零数字的当前主观感受（可查看全局，也可聚焦某个部位或不适项）。 |
| `body_act` | 提交身体动作：日常包括 `eat`、`drink`、`urinate`、`defecate`、`exercise`、`stop_exercise`、`sleep`、`wake_up`，以及环境/穿衣动作 `set_environment`、`wear_layer`、`remove_layer`；开启 `nsfwSexual`（或回退 `nsfw`）后额外开放 `sex`、`orgasm`，开启 `nsfwLactation` 后额外开放 `express_milk`、`breastfeed`；也自动接纳自定义器官声明的新动作。 |

## 自定义与扩展

`dsh-body` 按“数据配置 + 独立器官模块”组织，大多数个性化调整不需要改引擎代码：

- **调整个体体格与参数**。v3 在创建 JSON 里修改 `profile` 或 `parameters` 后建到新存档路径。内容类别开关可在停机时改存档顶层的 `nsfwSexual` 或 `nsfwLactation`。旧档的参数编辑口径见[个体参数覆盖示例](CONTRIBUTING.md#个体参数覆盖示例)。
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

- **可视化观测与受控配置原型（当前实现）**：内置宿主无关视图与控制服务（[`gateway/view-service.js`](gateway/view-service.js) + [`gateway/body-admin.js`](gateway/body-admin.js)）与零依赖自描述 Core UI（[`ui/core/`](ui/core/)），同时提供 DSH Web / Electron 右侧边栏与会话顶栏入口（预构建 [`lib/client.js`](lib/client.js)）及独立多身体查看/控制服务 [`tools/view-server.mjs`](tools/view-server.mjs)。包含中性 SVG 躯体热区图（非人/异构脚本自动退化为性状矩阵）、活跃驱动条、带工程基线（非临床阈值）与 `Δ` 增量标签的生命体征卡、因果动作变动流、CSS `@container` 宽窄双视口自适应，以及 Phase 1 受控配置与基础挂载编辑（Dry-run 校验、`.bak` 自动备份、v3 存档切换、冻结快照保留/可选清理、新建身体与会话路由编辑；Attach 旁观模式强制只读 403）。
- **当前尚未实现的能力**：
  - Phase 2 拖拽式器官节点/连线编辑器、`inject` 路径映射编辑、自动依赖求解器、24h+ 长时程历史时序存储与 SSE/WS 推送仍处于暂缓状态；
  - 一具身体目前仅支持单会话独占绑定，不支持多会话共用同一具身体；
  - 暂未建模免疫系统与默认发热驱动源、精细左右肌群/关节疲劳酸痛、血气酸碱平衡、药物代谢（PK/PD）与临床疾病诊断；
  - 不接自动天气服务、不会自动穿脱衣物、不在运行中的 Worker 内做原地热替换；已支持不停 DSH 进程的受控重载（通过 owner-only `/dsh-body` RPC `reloadBody` 或显式开启 `watch` / `DSH_BODY_WATCH=1`，停旧前先在临时 Worker 预检，通过后停旧启新并支持重读 `bodies.json`，v3 存档默认保持冻结参数快照、显式 `refreshParameters: true` 时备份重采），Worker 也不是安全沙箱。
- **验收状态说明**：核心 Gateway、基础三清单与多身体路由已有单元测试、离线重放与容器内 DSH 挂接观察；选配脂质链、热平衡、重启保活与前端观测/Phase 1 受控配置原型已通过单元测试、真实 Gateway 联测（[`tools/verify-integrated-body.mjs`](tools/verify-integrated-body.mjs)、`test/gateway.view.test.mjs`、`test/ui.frontend.test.mjs`）及本地无头 Chrome 1440×900 / 360×800 双视口零溢出校验，但前端面板尚未在真实运行中的 DSH Web / Electron 容器画面中完成端到端实机联调。

## 文档与代码导航

| 入口 | 看这里了解什么 |
| --- | --- |
| [`docs/gateway-and-scripts.md`](docs/gateway-and-scripts.md) | **最推荐先读**：完整配置、HTTP 接口、存档字段、参数定制、气候衣层、多身体以及手写第一个器官脚本的教程。 |
| [项目结构与文件职责](docs/gateway-and-scripts.md#项目结构与文件职责) | 查运行入口、Gateway 内部文件、器官目录、测试工具和文档归属。 |
| [JSON 文件分工](docs/gateway-and-scripts.md#2-有哪些-json分别由谁管理) | 查清单、单体存档、部署配置、参数、历史和离线输入由谁读写及何时生效。 |
| [`docs/gateway-operations.md`](docs/gateway-operations.md) | 跨器官操作层（`write` / `add` / `transfer`）规则与结算边界。 |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 参与开发、个体参数覆盖示例、非标器官接入与证据登记规范。 |
| [`organs/human-organs/`](organs/human-organs/)、[`organs/human-compartments/`](organs/human-compartments/) | 27 个器官与 9 个生理隔室的实现代码、默认参数、证据笔记与各自 `README.md`。 |
| [`organs/body-inputs/README.md`](organs/body-inputs/README.md)、[`organs/presets/human-lipid/README.md`](organs/presets/human-lipid/README.md) | 环境温湿度与衣层输入说明、选配膳食长链脂质预设启用指南。 |
| [`docs/2026-11-27-session-isolation-open-questions.md`](docs/2026-11-27-session-isolation-open-questions.md) | 会话绑定、重启保活基线与开放设计讨论。 |
| [`docs/superpowers/specs/`](docs/superpowers/specs/) | 各功能模块的设计规格（是否已落地以当前代码和测试为准）。 |
| [`docs/virtual-body.md`](docs/virtual-body.md) | 远期设计草案与路线图（**愿景目标，不等于已实现功能**）。 |
| [`index.js`](index.js)、[`gateway/`](gateway/)、[`tools/`](tools/) | DSH 插件入口、Gateway 引擎源码，以及离线重放（`replay.mjs`）和整合联测脚本（`verify-integrated-body.mjs`）。 |

## 本人后记

坏了，好像做成人体的数学建模了...
各位大佬别挑刺啊，本人生物水平仅限于高中级别，很多理论建模和后续完善依赖于AI，并且因为复杂度已经做出来很多取舍和改变了，有问题也欢迎指出来。

## 许可证

本项目的原创代码和文档采用 [MIT License](LICENSE)。第三方内容仍遵循各自的许可。
