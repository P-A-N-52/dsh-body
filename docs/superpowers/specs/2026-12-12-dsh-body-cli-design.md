# `dsh body` 终端身体管理 CLI 设计

**状态：设计草案，待审读。** 本文是方向与边界约定，不是实施授权；「设计目标」内容落地前均**尚未实现**。文中区分 **「当前实现」**（仓库 HEAD `ff93bf0` 代码事实）、**「宿主侧前次只读证据」**（容器 DSH `0.2.1-rc.2` 源码静读，未实机复测）与 **「待验证」**（未隔离实测、不得承诺为现成能力的项）；**（用户要求）** 与 **（工程默认/建议）** 分开标注。

---

## 一、意图、范围与方案选择

用户要求：终端能打开不同 DSH 的身体控制选项，输入 `dsh body` 后**选实例 → 选身体 → 管理**，仅一个实例/身体时直达；插件更新（bd `dsh-8b3`）属于选中的那个 DSH 实例；保持 OpenClaw、现有 DSH Web 侧栏、独立使用与仿真核心的行为不变。

**方案比较（用户已选定前者，此处补齐取舍记录）**：

| 方案 | 要点 | 结论 |
|---|---|---|
| 同仓独立可选包 `adapters/dsh-cli/` + DSH 原生 body profile | 不进根包发布面，核心零感知，按宿主分型演化 | **采用** |
| 与根插件捆绑 | 污染 npm 打包面与宿主无关分层，违背「不捆入根发布包」 | 否决 |
| 改上游 DSH launcher/bin | 上游不在本仓控制面，升级即丢，侵入宿主 | 否决 |

**范围**：CLI 只管 DSH 实例；验收形态必须是**原生 `dsh body`：独立 `body` profile + 配套 bundle**，无第二入口、无降级形态；用现有 owner 接入（`/dsh-body` RPC 仅 owner，`index.js:503-514`），凭据按实例隔离；CLI 的运行**不依赖、也不需要 DSH Web 侧栏**（以上为用户要求）。应用只连接**用户登记的本机或映射到本机的 DSH Web 服务**（工程默认，待实证后复核）。

**工程约束（工程默认，非用户要求）**：纯 Node ≥ 22.18 ESM、零新增第三方依赖；不触碰真实配置、凭据、正式容器与存档；不实际部署、不联网安装；全部实测在 §五隔离验证环境进行。本文只做设计，不含代码与实施计划。

**交给实现者自定的项**：TUI 排版与键位微调、非交互输出格式细节、错误文案粒度、内部模块拆分方式（以不破坏 §七验收为限）。

## 二、当前实现与宿主证据

**仓内事实**：View 协议 dispatcher（`gateway/view-service.js:959-977`）共 17 个端点：只读 `listBodies/resolveSession/getTopology/getSchema/getConfig/getCapabilitiesMeta/getOverview/getState/getHistory/getActions/getNotifications`，管理 `validateBodyChange/updateBodyConfig/updateBodyAssembly/createBody/updateSessionRoutes/reloadBody`。**没有提交动作（act）与绑定/解绑端点**，CLI 不提供这两类能力。`gateway/body-admin.js` 的 `reloadBody` 分单体与拓扑两种语义，内部步骤也不同：传 `bodyId` 走单体锁，只停启该身体（其他身体不停）；省略或 `reloadTopology` 走全局锁，全量停启并重读 `bodies.json`，且单体失败时从 `.bak` 还原并尽力重启旧体。两者都以「临时 Worker 预检 → 停旧 → 按需原子写 → 启新 Worker」为骨架，但**不能泛说所有重载都写备份或一律启动全部 Worker**：仅当存档有实际变更才 `.bak` 备份并原子写盘，无变更时 `applyReloadCheckpointUpdates` 直接返回 null（`body-admin.js:1704-1726`）；暂停体（`active` 为假）不拉起模块 Worker、不执行启动脚本，但显式 `refreshParameters` 的 v3 身体仍经 Worker 预检重采参数（`body-admin.js:811`）。停旧时在途未提交批次的结果可丢弃、动作记录保留并在重启后重放，**不可声称已排空结算**。`gateway/http.js` 回环面与 CLI 无关，不使用。

**宿主侧前次只读证据**（未实机复测）：`@deepseek-ai/dsh/lib/bin.js:129` 将 `dsh body` 解析为 `--profile body`；应用插件用 `cmdlineArgs`；`@deepseek-ai/dsh-client-connection/lib/index.js:505-546、855-933` 暴露 `/connect` 与 RPC 客户端面；独立 `/api` 暴露插件管理面 `pluginManager/listPlugins` 与 `setPluginEnabled`（均为对外 API），`dsh-hmr.reconcileProfile` 则是宿主内部的重载协调机制（有条件重载、可能返回 restart-required，非同一层）。`listPlugins` 清单只含 entryId/阶段等信息，**没有可靠运行版本与物理目录，不能用于判定部署归属**。连接链路按「宿主令牌 → `/connect` → owner 会话 → RPC」理解，令牌来源与格式**待验证**；纯 HTTP 会话持续性、最小 profile 配置、符号链接安装与切换行为均**待验证**。

## 三、架构（设计目标，工程默认）

```text
adapters/dsh-cli/            同仓可选包；不进根包 files[]/exports；core 永不 import adapters
  bin.mjs                    dsh body 入口：body profile bundle 插件经 cmdlineArgs 转入
  src/client.mjs             实例注册表、/connect+RPC 传输、TUI、确认流
adapters/dsh-updater/        R2：独立可选 DSH 宿主插件包（更新协调者，见 §六）
```

`body` profile 的 bundle 插件只解析命令行并拉起 CLI 客户端，**不注册工具、不启动 Gateway、不依赖 webServer**，与仿真插件 `dsh-body` 完全分离；profile 最小服务集合待验证。CLI 是短生命周期客户端：只经 `/connect` 建立 owner 会话后对目标实例调用 `/dsh-body` RPC 与宿主 `/api`；不直连存档、`bodies.json`、`*.parameters.json`，不使用回环 HTTP 写面，不托管实例进程。

**实例注册表**（终端私有目录，目录 `0700`、文件 `0600`）：`instances[] = { id, endpoint, credentialRef }`。`credentialRef` 只存引用（环境变量名或文件路径），不落明文。目标键恒为 `<实例 id>/<身体 id>`；同名身体在不同实例靠实例前缀区分，切换后标题栏与写前确认都复述完整三元组（实例/身体/端点）。

**实例级插件状态独立于身体状态**：实例清单与详情页显示 `dsh-body` 插件的 entryId/阶段/端点可达性（以宿主实际暴露为限）；某具身体离线、fatal 或插件部分不可用时该状态保留呈现；目标实例无 `/dsh-body` RPC（插件未装、未启用或连接层缺失）时清楚报「RPC 不可用」及原因，不做任何回退猜测。

## 四、TUI 与命令行为（设计目标）

**命令面**：

```text
实例级：dsh body                       交互三层：选实例 → 选身体 → 管理页（唯一实例/身体直达）
        dsh body list instances       实例清单（在线/离线、entryId/阶段、端点）
        dsh body plugin status        R2：插件版本观测
        dsh body plugin update        R2：插件更新（特权确认）
身体级：dsh body list bodies          身体清单（active/dormant/绑定/仿真时钟/部位数）
        dsh body status|overview|notifications|actions   只读
        dsh body validate|config show|config set|reload  R3 管理动作（预览+确认）
```

**终端示例**：

```text
$ dsh body
实例（2/3 在线）                       [dsh body]
❯ dsh-web-a     在线   2 具身体 · 插件启用 · 运行版本未知（待 R2 实证）
  dsh-web-b     在线   插件未启用/RPC 不可用 · 身体数未知
  dsh-desktop   离线   上次在线 12-11 22:04

> 选中 dsh-web-a → 身体（2 在线）
❯ main   ●运行  仿真 4d 03:12  绑定 sess-main   46 部位 · v3
  beta   ◌休眠  仿真 0d 00:00  未绑定          49 部位 · v3

> 选中 main → 概览 / 通知 / 动作队列 / 切回实例
```

示例口径：实例行只显示宿主实际暴露的信息；RPC 不可用时身体数标「未知」，不猜测；版本在 R2 实证可查询前一律标「未知」。

**交互与边界（工程默认）**：

- 导航键位：方向键移动、回车进入/展开、Esc 或 `q` 逐层返回、`r` 刷新、`Ctrl+C` 退出；顶层 `q` 退出。
- **确认分级**：只读零确认；管理写先预览 diff/校验再确认；`reloadBody` 与插件更新输入实例 id 全文确认。
- **切换即取消**：切实例/身体、退出或 `Ctrl+C` 取消全部在途请求，迟到响应一律丢弃；远端已受理的操作不撤回，界面如实提示。
- **非交互无歧义**：目标不完整（缺 `--instance`/`--body` 或匹配多项）即报错并列出缺失项，不做猜测性默认；实例失联或目标不存在时**跨实例不回退**——无静默重定向到其他实例或默认目标。
- **边界情形**：初次添加实例引导录入并做连通性探测（不联网）；注册表为空或实例无身体时给出明确指引；实例 id 重复拒绝登记；凭据失效（`/connect` 或 RPC 鉴权失败、非 owner）标记实例「授权失效」、写操作拒绝并提示更新凭据；连接失败/超时非交互按错误退出、交互标记失联（保留条目、退避重试）。
- **错误**：非交互退出码区分用法/目标错误、连接失败、凭据/权限失败、远端领域错误（`ViewServiceError` 码透传）、用户取消。

## 五、里程碑与隔离验证环境（设计目标）

**隔离验证环境（工程默认）**：复用本地 DSH `0.2.1-rc.2` 镜像；无外网、全新临时 `DSH_HOME`、无正式卷挂载、合成测试存档。

- **R1 原生只读界面**：`dsh body` 可导航的只读界面——选实例 → 选身体 → 概览/通知/动作队列/切回实例；注册表与凭据隔离；插件状态作为实例级 R1 观测项。先行验证原生 profile、授权与连接链路，必要时使用宿主支持的长连接；**关键宿主能力被证伪则停止该阶段并如实报告，不降级、不改上游**。
- **R2 插件更新（bd dsh-8b3，优先）**：§六 硬验收全部满足后才算交付。
- **R3 管理动作**：`validate`/`updateBodyConfig`/`reloadBody`（区分单体与拓扑）/装配/新建/会话路由，确认分级执行。

## 六、插件更新（bd `dsh-8b3`）硬验收与协调者设计

**8b3 验收原文（硬门槛，不得降级为部分成功+手工回退）**：本机容器实测：DSH 进程持续运行，仅重载 dsh-body；身体存档、仿真进度和待结算动作完整保留，动作不丢失、不重复结算；新版本加载失败自动回退到可用版本；可查询当前运行版本和最近一次重载结果。**同一实例各身体同生效或整体回退**。

**协调者形态（工程默认）**：与仿真插件独立的**可选 DSH 宿主插件包**（`adapters/dsh-updater/`，安装到被管的 web profile），使用**独立 owner-only RPC 名称**与**独立持久状态**；**不随 `dsh-body` 更新**（自身更新另案），一次只管自己所在的实例。CLI 只发起、传参与展示。

**构件供给：目标侧受控离线暂存（工程默认）**——维护者把版本化构件置入目标私有收件目录；协调者校验清单和摘要后按版本/摘要选用。CLI **不传任意路径、不负责上传**。**存量符号链接部署**先只读登记检测，另经显式授权的**一次性导入**进入私有版本目录：原件保留，验证本地配置/custom/DLC 双向链接与旧版基线可用后才登记；涉及共享项不做原地写。该导入路径与常规更新验收**分开验收**。

**切换事务（工程默认，利用现有生命周期独占写者）**——严格按以下顺序，预检不通过时旧版本不停机：

1. **旧版运行中取更新互斥**：先取得实例级更新互斥（防并发更新），随后在旧版本继续服务的前提下**逐体离线预检**：对每具身体存档副本+新版本离线执行 `describe`/`createFieldRegistry`/参数快照核对；**只比对该身体实际加载的模块与其参数**。必需参数缺键或取值不可用、DLC 链接失效、在途动作将失去处理器，均**阻断切换**；经单独授权才允许「受控补缺」（仅补缺失键、不替换既有覆盖，`unset` 保持 `null`）后**重新全量预检**；`refreshParameters` 全量重采不得用作补缺手段，`initialState` 补缺是字段语义、不是参数迁移。必要条件不足（无所需宿主能力、共享安装、reconcile 返回 restart-required）时**拒绝更新或恢复旧部署**。
2. **拦写**：预检全部通过后阻断一切写入口——watch 热重载、动作入队、配置写入，**且必须覆盖回环直连 `gateway/http.js` 的 `POST /actions`/`/bind` 并验证有效；现状无此保证，列为隔离验证门**。若需为此新增通用核心原语，**另案审定，不能静默改共享层**。
3. **停旧并等待收尾**：完整停止旧版各身体 Worker 并等待收尾；在途未提交批次结果可丢弃、动作记录保留重放（不声称已排空）；候选初始化/补算**不得污染旧档**——建议先在隔离副本上试载。
4. **一致备份与再验**：全部身体完成**一致备份**；针对停写后的最新快照**再验**一次（防拦写前竞态漂移），随后原子切换代码。
5. **启动与放行**：新 Worker 逐体启动，**重开写前验证所有身体与运行版本**；持久批次按既有恢复语义续放。任一身体启动失败自动整体回退（见下）。
6. **失败回退语义**：二次校验失败立即停止、恢复一致旧版本并重开旧服务；若放行前新版本**已改写任一正式状态**（存档、配置），回退须同时恢复一致的旧档/配置/代码；若未写任何正式状态则沿用原档。重开写后**绝不能**用旧档覆盖已收动作。
7. **断开恢复与幂等**：协调者状态（阶段、目标版本、备份位置、逐体结果）独立持久于实例内；CLI 断开不影响事务，重连后续查；操作以稳定 ID 幂等，重试安全；宿主响应丢失先查后判，不重复提交。**不能靠更新后再逐个 `reloadBody` 解决**——那是身体粒度机制，不满足实例级同生效/整体回退。
8. **版本观测**：可查询当前运行版本与最近一次重载结果。**运行版本必须由已加载的 DSH 侧代码/构建标识实证**；登记或磁盘版本只能单列为「安装版本」，不能替代验收。另以更新前后逐体 `checkpointVersion/assemblyKind/moduleIds` 比对佐证。

**尚需隔离实测**：拦写覆盖全入口的有效性、受控安装登记与归属验证链路、拦写/重开写与在途动作交错、restart-required 与共享安装拒绝路径、任一身体启动失败的整体回退、断开恢复续跑、重复提交幂等、运行版本实证口径。

## 七、验收界限与不做

**反向验收（每期必查）**：core 零 `adapters/` import；`tools/sync-openclaw-plugin.mjs` 白名单不新增；`package.json` `files[]`/`exports` 不收编；被根 `npm test` 递归收集的适配器单测自包含（仅 Node 内建+模拟 RPC），真实 DSH 联调走独立显式入口；OpenClaw、DSH Web 侧栏、standalone、仿真核心行为不变，`npm test` 绿；根包与适配器运行时依赖为空；`npm pack` 根包产物不含 `adapters/`。

**待验证（未实证不承诺）**：`/connect` 令牌来源/格式与纯 HTTP 会话持续性；最小 `body` profile 服务集合与 `cmdlineArgs` 形态；符号链接安装与切换；`pluginManager/listPlugins` 实际字段与 `setPluginEnabled`/`reconcileProfile` 行为；多实例同机端口与 profile 布局。

**不做**：改上游 launcher；根插件或 `gateway/` 内挂 CLI 专属代码；第二个 Gateway；终端常驻守护/实例托管；远程部署与联网安装；直连读写存档/配置/参数文件；跨实例共享身体；act/bind 类写能力（View 协议无此端点）；任何医疗含义暗示。
