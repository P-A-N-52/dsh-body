# `dsh body` 终端身体管理 CLI 设计

**状态：设计草案，待审读。** 本文是方向与边界约定，不是实施授权；「设计目标」内容落地前均**尚未实现**。文中区分 **「当前实现」**（仓库 HEAD `ff93bf0` 代码事实）、**「宿主侧前次只读证据」**（容器 DSH `0.2.1-rc.2` 源码静读，未实机复测）与 **「待验证」**（未隔离实测、不得承诺为现成能力的项）。

---

## 一、意图、范围与约束

用户意图：终端能打开不同 DSH 的身体控制选项，输入 `dsh body` 后**选实例 → 选身体 → 管理**，仅一个实例/身体时直达；插件更新（bd `dsh-8b3`）属于选中的那个 DSH 实例。已定范围（不再留开放选项）：

- **CLI 只管 DSH 实例**，且验收形态必须是**原生 `dsh body`：独立 `body` profile + 配套 bundle**。无第二入口、无降级形态。
- 应用只连接**用户登记的本机或映射到本机的 DSH Web 服务**，用现有 owner 接入（`/dsh-body` RPC 仅 owner，`index.js:503-514`），凭据按实例隔离。
- **保持其余使用方式不变**：OpenClaw 插件、DSH Web 侧栏、`tools/view-server.mjs` 独立使用与仿真核心的行为不动，隔离验收见 §七。
- 用户硬约束：纯 Node ≥ 22.18 ESM、零新增第三方依赖；勿动真实配置、凭据、正式容器与存档；禁止实际部署、联网安装与 push；全部实测在隔离容器/临时目录进行。本文只做设计，不含代码与实施计划。

## 二、当前实现与宿主证据

**仓内事实**：View 协议 dispatcher（`gateway/view-service.js:959-977`）共 17 个端点：只读 `listBodies/resolveSession/getTopology/getSchema/getConfig/getCapabilitiesMeta/getOverview/getState/getHistory/getActions/getNotifications`，管理 `validateBodyChange/updateBodyConfig/updateBodyAssembly/createBody/updateSessionRoutes/reloadBody`。**没有提交动作（act）与绑定/解绑（bind/unbind）端点**，CLI 不提供这两类能力。`gateway/body-admin.js` 的 `reloadBody` 分单体与拓扑两种语义：传 `bodyId` 只重载该身体（其他身体不停）；省略或 `reloadTopology` 时全量停启并重读 `bodies.json`。两者都是「临时 Worker 预检 → 互斥锁 → 停旧 Gateway → `.bak` 备份 → 原子写 → 启新 Worker」；**停旧时在途未提交批次的结果可丢弃、动作记录保留并在重启后重放，不可声称已排空结算**。`gateway/http.js` 回环面与 CLI 无关，不使用。

**宿主侧前次只读证据**（未实机复测）：`@deepseek-ai/dsh/lib/bin.js:129` 将 `dsh body` 解析为 `--profile body`；应用插件用 `cmdlineArgs`；`@deepseek-ai/dsh-client-connection/lib/index.js:505-546、855-933` 暴露 `/connect` 与 RPC 客户端面；独立 `/api` 有 `pluginManager/listPlugins`、`setPluginEnabled` 与 `dsh-hmr.reconcileProfile`（有条件重载、可能 restart-required）。**更正口径**：`listPlugins` 清单只含 entryId/阶段等信息，**没有可靠运行版本与物理目录，不能用于判定部署归属**；连接链路按「宿主令牌 → `/connect` → owner 会话 → RPC」描述，令牌来源与格式**待验证**。纯 HTTP 会话持续性、最小 profile 配置、符号链接安装与切换行为均**待验证**。

## 三、架构（设计目标）

```text
adapters/dsh-cli/            同仓可选包；不进根包 files[]/exports；core 永不 import adapters
  bin.mjs                    dsh body 入口：body profile bundle 插件经 cmdlineArgs 转入
  src/client.mjs             实例注册表、/connect+RPC 传输、TUI、确认流、更新编排客户端
```

`body` profile 的 bundle 插件只解析命令行并拉起 CLI 客户端，**不注册工具、不启动 Gateway、不依赖 webServer**，与仿真插件 `dsh-body` 完全分离；profile 最小服务集合待验证。CLI 是短生命周期客户端：只经 `/connect` 建立 owner 会话后对目标实例调用 `/dsh-body` RPC 与宿主 `/api`；不直连存档、`bodies.json`、`*.parameters.json`，不使用回环 HTTP 写面，不托管实例进程。

**实例注册表**（终端私有目录，`0600`）：`instances[] = { id, endpoint, credentialRef }`。`credentialRef` 只存引用（环境变量名或文件路径），不落明文。目标键恒为 `<实例 id>/<身体 id>`；同名身体在不同实例靠实例前缀区分，切换后标题栏与写前确认都复述完整三元组（实例/身体/端点）。

**实例级插件状态独立于身体状态**：实例清单与详情页显示 `dsh-body` 插件的 entryId/阶段/端点可达性（以宿主实际暴露为限）；某具身体离线、fatal 或插件部分不可用时该状态保留呈现；目标实例无 `/dsh-body` RPC（插件未装、未启用或连接层缺失）时清楚报「RPC 不可用」及原因，不做任何回退猜测。

## 四、TUI 与命令行为（设计目标）

```text
dsh body                          交互：选实例 → 选身体 → 管理页（唯一实例/身体直达）
dsh body list instances|bodies    非交互清单（在线/离线、entryId/阶段、active/dormant/绑定/时钟）
dsh body status|overview|notifications|actions       只读
dsh body validate|config show|config set|reload       R3 管理动作（预览+确认）
dsh body plugin status|update                         R2 插件观测与更新
```

- **确认分级**：只读零确认；管理写先预览 diff/校验再确认；`reloadBody` 与插件更新输入实例 id 全文确认。
- **切换即取消**：切实例/身体、退出或 `Ctrl+C` 取消全部在途请求（AbortController），迟到响应一律丢弃；远端已受理的操作不撤回，界面如实提示。
- **边界情形**：初次添加实例引导录入并做连通性探测（不联网）；注册表为空或实例无身体时给出明确指引，不静默猜测；实例 id 重复拒绝登记；凭据失效（`/connect` 或 RPC 鉴权失败、非 owner）标记实例「授权失效」、写操作拒绝并提示更新凭据；连接失败/超时按错误退出（非交互）或标记失联（交互，保留条目、退避重试）。
- **错误**：非交互退出码区分用法/目标错误、连接失败、凭据/权限失败、远端领域错误（`ViewServiceError` 码透传）、用户取消。

## 五、里程碑（设计目标）

- **R1 只读接入**：`dsh body` 入口、注册表与凭据隔离、owner RPC 只读端点、实例/身体清单与概览、宿主与插件状态观测。验收：隔离容器实测连接与只读全端点、边界情形矩阵；`npm test` 绿。
- **R2 插件更新（bd dsh-8b3，优先）**：§六 硬验收全部满足后才算交付。
- **R3 管理动作**：`validate`/`updateBodyConfig`/`reloadBody`（区分单体与拓扑）/装配/新建/会话路由，确认分级执行。

## 六、插件更新（bd `dsh-8b3`）硬验收与协调者设计

**8b3 验收原文（硬门槛，不得降级为部分成功+手工回退）**：本机容器实测：DSH 进程持续运行，仅重载 dsh-body；身体存档、仿真进度和待结算动作完整保留，动作不丢失、不重复结算；新版本加载失败自动回退到可用版本；可查询当前运行版本和最近一次重载结果。**同一实例各身体同生效或整体回退**。

**所需新机制：仅在 DSH 侧的独立更新协调者**（宿主实例内组件，不是 CLI 文件操作；CLI 只发起、传参与展示）：

1. **部署归属靠受控安装与宿主侧验证**：本机符号链接的真实路径可在 profile 之外，跨容器客户端无本地文件权限，故归属**不能**靠路径字符串前缀或 CLI 传路径判定，也不能靠 `listPlugins`（无版本/物理目录）。协调者只接受经其受控安装登记在册的部署；无所需能力、共享安装、或 reconcile 返回 restart-required 时**拒绝更新或恢复旧部署**。
2. **逐体离线预检（旧插件仍在跑）**：对每具身体存档副本+新版本离线执行 `describe`/`createFieldRegistry`/参数快照核对；**只比对该身体实际加载的模块与其参数**。必需参数缺键或取值不可用、DLC 链接失效、在途动作将失去处理器，均**阻断切换**；经单独授权才允许「受控补缺」（仅补缺失键、不替换既有覆盖，`unset` 保持 `null`）后**重新全量预检**；`refreshParameters` 全量重采不得用作补缺手段，`initialState` 补缺是字段语义、不是参数迁移。
3. **切换事务**：进入实例级互斥并**拦写**（暂停心跳与新动作/配置写入）→ 等待当前批次出结果（在途未提交批次结果可丢弃、动作保留重放，不声称已排空）→ 全部身体完成**一致备份** → 提交前**二次校验**（版本内容、存档自描述 `moduleIds` 与新 Worker `describe` 一致性）→ 原子切换代码 → 新 Worker 逐体启动 → **重开写前验证所有身体与运行版本** → 任一身体启动失败**自动整体回退**旧部署。切换失败的回退只还原代码与进程，**不得在放行新写入后用旧快照覆盖已收动作**（备份仅用于切换前的一致性基线与灾难恢复）。
4. **断开恢复与幂等**：协调者状态（阶段、目标版本、备份位置、逐体结果）独立持久于实例内；CLI 断开不影响事务，重连后可续查；操作以稳定 ID 幂等，重试安全；宿主响应丢失按「先查后判」处理，不重复提交。**不能靠更新后再逐个 `reloadBody` 解决**——那是身体粒度机制，不满足实例级同生效/整体回退。
5. **版本观测**：可查询当前运行版本与最近一次重载结果（协调者实例级记录 + 更新前后逐体 `checkpointVersion/assemblyKind/moduleIds` 比对）。若宿主不暴露包版本，以协调者受控安装登记为准并在 UI 注明口径。

**尚需隔离实测**：受控安装的登记与归属验证链路、拦写/重开写与在途动作交错、restart-required 与共享安装拒绝路径、任一身体启动失败的整体回退、断开恢复续跑、重复提交幂等、版本观测口径。

## 七、验收界限与不做

**反向验收（每期必查）**：core 零 `adapters/` import；`tools/sync-openclaw-plugin.mjs` 白名单不新增；`package.json` `files[]`/`exports` 不收编；被根 `npm test` 递归收集的适配器单测自包含（仅 Node 内建+模拟 RPC），真实 DSH 联调走独立显式入口；OpenClaw、DSH Web 侧栏、standalone、仿真核心行为不变，`npm test` 绿；根包与适配器运行时依赖为空；`npm pack` 根包产物不含 `adapters/`。

**待验证（未实证不承诺）**：`/connect` 令牌来源/格式与纯 HTTP 会话持续性；最小 `body` profile 服务集合与 `cmdlineArgs` 形态；符号链接安装与切换；`pluginManager/listPlugins` 实际字段与 `setPluginEnabled`/`reconcileProfile` 行为；多实例同机端口与 profile 布局。

**不做**：改上游 launcher；根插件或 `gateway/` 内挂 CLI 专属代码；第二个 Gateway；终端常驻守护/实例托管；远程部署与联网安装；直连读写存档/配置/参数文件；跨实例共享身体；act/bind 类写能力（View 协议无此端点）；任何医疗含义暗示。
