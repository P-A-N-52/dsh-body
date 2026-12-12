# 终端身体管理（`dsh body`）与 `adapters/dsh-cli` 可选包设计

**状态：设计草案，待审读。** 本文是方向与边界约定，不是实施授权；文中全部「设计目标」内容在落地前均**尚未实现**。文内严格区分 **「当前实现」**（以仓库 HEAD `ff93bf0` 代码与文档为准）、**「宿主侧前次只读证据」**（容器 DSH `0.2.1-rc.2` 源码静读，未实机复测，引用时注明）与 **「待验证」**（未经隔离实测、不得承诺为现成能力的项）。

---

## 一、意图与约束

### 1.1 意图

用户意图（原话要点）：终端应能「打开不同的 DSH 的 body 控制选项」；本项目**计划适配多个软件宿主（主要是 OpenClaw 与 DSH）**，而现有接入面只有 DSH 一侧，因此只能在 DSH 的接口处动刀，**不得影响其余使用方式**。用户已选定方向：**同仓独立可选终端包 `adapters/dsh-cli/` + DSH 原生 body profile**；终端输入 `dsh body` 的流程为 **选实例 → 选身体 → 管理**，仅一个实例/身体时直达；插件更新（bd `dsh-8b3`）属于**选中的那个 DSH 实例**。

本文把这条意图落成可实施的设计边界：一个**宿主无关核心的终端管理客户端**，把「实例（宿主进程）」与「身体（Gateway 仿真个体）」明确分层，先只读观测、再管理动作、最后受限插件更新，全部在隔离环境验证，不碰真实部署。

### 1.2 用户硬约束（全程有效）

1. 保持 **OpenClaw**（`openclaw/plugin.js` 工具、通知泵、提示词钩子）、**现有 DSH Web 界面**（`ui/dsh-shell`/`lib/client.js` 侧栏）、**独立使用**（`tools/view-server.mjs`、独立 `startGateway`）与**仿真核心**（`gateway/**`、`organs/**`）的既有行为；四者行为回退以 `npm test` 与既有集成测试为准。
2. 严格遵守 `AGENTS.md` 及下级指引：纯 Node ≥ 22.18 ESM、零新增第三方依赖；临时产物放 `mktemp` 目录；测试用真实 Gateway、临时目录、端口 0、`autoTick: false`。
3. 勿动 bd、真实配置、凭据、正式容器与存档；**禁止实际部署、联网安装或 push**；全部实测在隔离容器/临时目录进行。
4. 本文只做设计，不含代码与实施计划；实现前逐项消除「待验证」清单。

### 1.3 与既有设计文档的关系

- `docs/2026-12-01-frontend-architecture-survey-and-design-draft.md` 确立了**四层宿主无关边界**（核心 → 视图协议 → Core UI → 薄壳）。本文的终端包是该分层在「终端渲染层」的新增薄壳，复用同一份 View 协议，**不新增第二条控制协议**。
- `docs/2026-12-04-frontend-ux-and-body-config-design-options.md` 的 R2 四域（观测 / 会话控制 / 身体配置 / 挂载调整）与写盘安全链**已在当前实现中落地**（`gateway/body-admin.js`），本文直接将其作为终端管理面的后端事实，不重复设计；有出入处以当前代码为准。

---

## 二、当前实现盘点（仓库事实）

### 2.1 三条已存在的控制/观测通道

| 通道 | 位置 | 权限与能力 | 终端可用性 |
|---|---|---|---|
| **DSH 宿主内 owner RPC** | `index.js:498-525`：`ctx.inject(['connection','webServer'])` 条件挂载 `connection.rpc.handle('/dsh-body')`，处理器内强制 `peer.principal.kind === 'owner'`（`index.js:503-514`） | 经 `createViewRpcDispatcher`（`gateway/view-service.js:984-1033`）暴露 17 个端点：只读 `listBodies/resolveSession/getTopology/getSchema/getConfig/getCapabilitiesMeta/getOverview/getState/getHistory/getActions/getNotifications` + 管理 `validateBodyChange/updateBodyConfig/updateBodyAssembly/createBody/updateSessionRoutes/reloadBody` | **首选通道**。终端以 peer 身份经 DSH connection 层调用；凭据与纯 HTTP 会话持续性**待验证** |
| **Standalone 聚合服务** | `tools/view-server.mjs`：同源 `POST /rpc/<endpoint>`（Host/Origin 校验，`view-server.mjs:285-310`） | `attach` 模式（默认、`--url`/`--state`）**强制只读**（`activeAdmin = null`，`view-server.mjs:235`）；`--start` 直启模式持有进程所有权，开放管理端点 | 直连 Gateway 时**绕过**，见 2.2；作为既有面保持不变 |
| **Gateway 回环 HTTP** | `gateway/http.js`：`127.0.0.1` 回环，无鉴权、无 CORS；GET `/health` `/state` `/schema` `/config` `/capabilities` `/notifications` `/logs/*` `/actions*`，POST `/actions` `/bind` `/unbind` `/notifications/*` | **无凭据**：本机任意进程可读写；写入仅有 Host/Origin 形状检查 | 终端 attach 模式只读使用；**写动作默认不直连此通道**（见 §6.3） |

### 2.2 身体管理后端已落地的事实（终端不必重造）

`gateway/body-admin.js`（2154 行）已实现 `createManagedBodyRegistry`（BodyRegistry 协调器），是**唯一写者**语义下的管理内核：

- **受控重载 `reloadBody`**（`body-admin.js:1749+`）：单体或全量（`reloadTopology`）；「临时 Worker 预检（`preflightReloadBody`，`body-admin.js:745+`）→ `withBodyLock`/`withGlobalLock` 互斥 → 停旧 Gateway 排空在途批次 → `.bak.<timestamp>` 备份 → `renameSync` 原子写盘 → 启新 Worker」；失败时从 `.bak` 还原存档并尽力重启旧体（`body-admin.js:1888-1896`）。
- **配置写入 `updateBodyConfig`**：白名单键（`active`/`nsfw*`/`profile`/`parameters`/`parametersPatch`/`deleteParameters`/`thermalDefaults`），v3 只写 `bodyDefinition` 单真源；参数 `range` 校验、`null` 三态、超范围拒绝。
- **装配调整 `validateBodyChange`/`updateBodyAssembly`/`createBody`**：Dry-run 在独立临时 Worker 中做 `describe` + `createFieldRegistry` 配对校验 + `inject_fluid` 成对校验，扫描冻结部位与失去处理者的在途动作，不触碰运行态。
- **参数冻结语义**：v3 存档在 `bodyDefinition.parameterFiles` 冻结建档时参数快照；`reloadBody` **默认沿用快照**，仅显式 `refreshParameters: true` 才备份重采（`docs/gateway-and-scripts.md:237`）。模块新增参数键而快照缺失时**启动报错**（「新代码需要旧档未保存的参数时会报错并提示重建或迁移」，`docs/gateway-and-scripts.md:133`）——这是插件更新必须前置扫描的硬事实。
- **版本观测**：`GET /health`/`getOverview` 暴露 `checkpointVersion`、`assemblyKind`（`v3-checkpoint`/`manifest`）、`moduleIds`、`partCount`、`active/dormant/fatal/heartbeat`（`gateway/simulation.js:325-365`、`gateway.js:100-135`）。
- 开发态另有可选 `watch` 热重载（`gateway/watcher.js`，默认关闭）：防抖后走同一受控重载。终端触发的 `reloadBody` 与之**同机制、不同入口**。

### 2.3 宿主侧前次只读证据（容器 DSH `0.2.1-rc.2`，未经实机复测）

1. `@deepseek-ai/dsh/lib/bin.js:129`：`dsh body` 解析为 `--profile body`——即 `dsh body ...` 等价于以名为 `body` 的 profile 启动宿主 CLI。**含义**：终端入口的首次落地形态是「名为 `body` 的最小 profile + 随包 bundle 的应用插件」，终端命令经该 profile 的应用插件 `cmdlineArgs` 传入；不修改上游 launcher，不在根插件挂载命令面，也不启动第二个 Gateway。
2. DSH 应用插件使用 `cmdlineArgs` 机制；自定义 `body` profile 配套**独立 bundle**。
3. `@deepseek-ai/dsh-client-connection/lib/index.js:505-546、855-933` 暴露 `/connect` 与 RPC 客户端连接面；`/dsh-body` 仅 owner。
4. 独立 `/api` 存在 `pluginManager/listPlugins`、`setPluginEnabled` 与 `dsh-hmr.reconcileProfile`：**有条件重载、可能返回 restart-required，生产失败没有可靠自动回退**。
5. 以下**均待验证**，本文不承诺现成：纯 HTTP 会话持续性（连接/鉴权能否在无浏览器、纯 Node fetch 下持续）、最小 profile 配置（`body` profile 需要哪些服务 inject 才能跑 CLI 插件而不拉起多余 Web 面）、符号链接安装与切换行为。

### 2.4 既有隔离事实（引自 M21 hostisolation 实测，wt-21，同 HEAD）

1. `tools/sync-openclaw-plugin.mjs:9-26` 用 `RUNTIME_FILES` 白名单导出运行包，目标**天然不含** `adapters/`（也不含 `index.js`/`ui/`/`tools/`）：OpenClaw 安装包不会被终端代码污染，无需额外动作。
2. `package.json` 的 `files[]`（`package.json:15`）是 npm 打包面：**`adapters/` 不得进入 `files[]` 与 `exports`**。
3. `node --test`（Node 24 实测）无参时**递归收集** `adapters/dsh-cli/test/*.test.mjs`：适配器测试会被根 `npm test` 一并执行。已核定的隔离契约（tower 裁定）：**不为适配器收窄根 `npm test`**——被根收集的适配器单测必须**自包含**：只依赖 Node 内建模块与模拟 RPC 传输（mock 的 `/dsh-body` 应答），不触碰真实宿主、网络、存档与端口；真实 DSH 联调走**独立的显式入口**（独立脚本/独立命令，根收集面不执行）。这样既保留递归收集的回归价值，又不让宿主依赖传染根测试。
4. import 分层已实测干净：`gateway.js`/`multibody.js`/`tools.js` 传递闭包零宿主、零 adapters 引用。**硬不变量：`adapters/* → core` 单向依赖，core 永不 import adapters**；终端直连复用 `gateway/view-service.js` 的 RPC 协议与端点契约，不在 `gateway/` 内加 CLI 专属代码。

---

## 三、方案比较与决定

### 3.1 候选方案

| 方案 | 内容 | 宿主影响 | 评价 |
|---|---|---|---|
| **A. 同仓独立可选终端包 `adapters/dsh-cli/` + DSH 原生 body profile**（用户已选定） | 终端渲染与命令面独立成包；`dsh body` 经独立最小 profile 的 bundle 插件进入；管理面只经 View 协议与宿主插件管理 API | 不改上游 DSH launcher；不进根插件 `files[]`/`exports`；不进 OpenClaw 同步白名单；核心零感知 | **采用**。唯一同时满足「多宿主适配、不动其他使用方式、零依赖、可独立演化」的形态 |
| **B. 与根插件捆绑**（在 `dsh-body` 根包内增加 CLI/命令面） | CLI 代码随根包进 `files[]` | 污染 npm 打包面；root 依赖方向破坏宿主无关分层；OpenClaw 同步虽因白名单幸免但 npm 路径即泄漏 | 否决：违背验收界限「不捆入根发布包」 |
| **C. 直接改 DSH launcher/上游 bin** | 在上游 CLI 增加子命令 | 上游不在本仓控制面；升级即丢；侵入宿主 | 否决：违反「只能在 dsh 接口处动刀、不影响其他」中的不侵入上游含义 |

### 3.2 关键取舍（设计目标）

1. **薄壳、厚协议**：终端只做传输、渲染、确认与实例注册表；一切领域语义（装配校验、锁、备份、参数冻结）留在 core 的 `body-admin`/`view-service`。终端**永不**直接读写 `body-state.json`、`bodies.json`、`*.parameters.json`。
2. **实例管理按宿主分型，不虚构对称能力**：DSH 实例有宿主连接层与（待验证的）插件管理面；OpenClaw 与裸 Gateway 实例**没有**等价的远程管理面——首版只读观测 + 经回环 HTTP 的显式确认写动作，插件更新一律不适用并报清晰错误，不做表面统一、底层空转的伪适配。
3. **首版手工注册实例**：`dsh`/`openclaw` 实例自动发现机制未验证，首版以本地实例注册表为唯一实例来源；自动发现留待实证后追加（见 §10 开放项）。
4. **远程实例默认不做**：首版端点仅 `http://127.0.0.1`/`localhost`；远程宿主若将来支持，必须显式 `--allow-remote` 并自带传输安全评估。此项标注为**待用户确认**。
5. **终端零值守**：终端是短生命周期客户端进程，不做常驻守护、不托管实例启停；连接断开只影响终端自身，绝不影响宿主与身体运行。

---

## 四、总体架构（设计目标）

### 4.1 目录与依赖方向

```text
adapters/dsh-cli/            （同仓、可选、独立发布单元；不进根包 files[]/exports）
  package.json               （私有、独立 test script；零运行时依赖）
  bin/dshctl.mjs             （独立可执行入口，备选名，待用户确认）
  src/
    cli.mjs                  （命令解析与分发：交互/非交互双模）
    registry.mjs             （实例注册表读写、目标解析、凭据引用解析）
    tui.mjs                  （ANSI 渲染、列表选择、确认流；纯手写，不依赖 TTY 库）
    render.mjs               （身体/实例概览的文本布局，含字段角色精简展示）
    client-dsh.mjs           （DSH connection 传输：/connect + rpc.call 形状）
    client-loopback.mjs      （回环 HTTP 传输：attach 只读 + 显式确认写动作）
    client-viewserver.mjs    （同源 POST /rpc/<endpoint> 传输，复用 Standalone 面）
    update.mjs               （R3 插件更新编排：预检/归属检查/暂存/切换/观测）
```

- 依赖方向：`adapters/dsh-cli` 仅依赖 **Node 标准库**与仓内**宿主无关层**的契约形状（`gateway/view-service.js` 的端点清单与 `ViewServiceError` 码）；**不 import** `index.js`、`ui/**`、`tools.js` 等宿主胶水；core 任何文件不得反向 import `adapters/`。
- DSH profile 侧：`body` profile 的 bundle 内放一个极薄应用插件（`dsh-body-cli`），读取 `cmdlineArgs` 并把argv 移交 `adapters/dsh-cli` 的入口；该 bundle 插件**不注册工具、不启动 Gateway、不依赖 `webServer`**，与 `dsh-body` 仿真插件完全分离。最小 profile 所需服务集合**待验证**。

### 4.2 实例分型与能力矩阵（设计目标）

| 能力 | DSH 实例（connection RPC） | OpenClaw 实例（loopback attach） | 裸 Gateway/standalone（loopback attach） | standalone view-server |
|---|---|---|---|---|
| 实例/身体概览、宿主状态观测 | ✔（`/dsh-body` owner RPC） | ✔（GET 回环） | ✔ | ✔ |
| 通知/动作/历史只读 | ✔ | ✔ | ✔ | ✔ |
| 会话绑定/解绑、提交动作 | ✔（owner RPC，显式确认） | 受限（直连回环 POST，显式确认 + 风险文案） | 同左 | ✔（direct 模式）/✘（attach 模式强制只读） |
| 身体管理（`updateBodyConfig`/`reloadBody`/装配/新建/路由） | ✔（owner RPC，预览+确认） | ✘ 无远程管理面（报错指路） | ✘ 同上 | ✔（direct）/✘（attach） |
| 插件更新（bd `dsh-8b3`） | R3，仅目标私有安装（§8） | ✘ 不适用 | ✘ 不适用 | ✘ 不适用 |

> 「裸 Gateway/standalone」指独立 `startGateway` 或 `tools/view-server.mjs --url` 可达的回环端口。OpenClaw 实例的 `reloadBody` 等管理能力**存在**（`openclaw/plugin.js` 内部 registry），但**没有暴露远程调用面**；终端若需要，须经 core 未来新增的宿主无关控制面，属开放项而非首版承诺。

### 4.3 实例注册表与凭据目标隔离（设计目标）

- **注册表**：终端私有目录（默认 `~/.config/dsh-body-cli/`，env 覆盖 `<PKG>_HOME` 或 `--home`，测试必须指向临时目录）下 `instances.json`：

```json
{
  "schemaVersion": 1,
  "instances": [
    {
      "id": "dsh-web",
      "kind": "dsh",
      "endpoint": "http://127.0.0.1:41001",
      "credentialRef": { "type": "env", "name": "DSH_WEB_TOKEN" },
      "profileRootHint": "~/.dsh/profiles/web",
      "note": "本机 web profile"
    },
    { "id": "openclaw-main", "kind": "openclaw", "endpoint": "http://127.0.0.1:3210" }
  ]
}
```

- **隔离不变量**：实例 id 在本注册表唯一；`credentialRef` 只存**引用**（`env` 名 / `file` 路径 / `cmd` 占位符），**永不落盘凭证明文**；配置文件写入权限 `0600`。凭据传输形状（Cookie / Authorization / 其他）**待验证**，实现期按实证收敛且不做降级静默。
- **目标隔离**：每条命令的完整目标键是 **`<实例 id>/<身体 id>`**；跨实例、跨身体的写操作一律禁止在单次命令中混合；`--instance`/`--body` 必须成对解析，身体 id 只在实例上下文内解释。同名身体跨实例天然区分，切换后 TUI 标题栏与非交互输出一律打印当前 `<实例>/<身体>@<endpoint>`，写操作预览再次复述三元组。
- **失联**：连接失败/超时把实例标记 `unreachable` 并在列表保留；交互模式重进实例时重探；非交互模式按错误码退出。实例失联**不**回退到其他实例或默认目标——无静默重定向。

---

## 五、TUI 与命令行为（设计目标）

### 5.1 命令面（共用一套目标解析与确认引擎）

```text
dsh body                                   # 交互三层：选实例 → 选身体 → 管理页
dsh body --instance dsh-web                # 跳过实例选择（该实例多身体则进入身体选择）
dsh body --instance dsh-web --body main    # 直达该身体管理页
dsh body list instances                    # 非交互：实例清单（在线/离线/分型/端点）
dsh body list bodies -i dsh-web            # 非交互：身体清单（active/dormant/绑定/时钟/部位数）
dsh body status -i dsh-web -b main [--json]
dsh body actions list -i dsh-web -b main [--status queued]
dsh body act -i dsh-web -b main --type drink --description "喝了一杯水" [--yes]
dsh body bind -i dsh-web -b main --session <sessionId> [--yes]
dsh body config show -i dsh-web -b main
dsh body config set -i dsh-web -b main profile.weightKg=72 [--yes]
dsh body validate -i dsh-web -b main --patch <file>          # 仅预览，不落盘
dsh body reload -i dsh-web -b main [--refresh-parameters]    # 特权：输入实例 id 确认
dsh body plugin status -i dsh-web                            # R3：宿主插件清单观测
dsh body plugin update -i dsh-web --to <tarball|version>     # R3：特权，§8 全流程
dshctl <同上子命令>                          # 独立入口（无 dsh 环境的纯终端路径）
```

直达规则：**注册表仅 1 个实例时跳过实例选择；该实例仅 1 个身体时跳过身体选择**；`--instance`/`--body` 任一给定即跳过对应层；目标不完整且非 TTY 时**报错并列出缺失项**（不做猜测性默认）。列表选择用编号/方向键，模糊输入不补全跨实例前缀；`q`/`Esc` 逐层返回，顶层退出，`Ctrl+C` 任何时刻退出且**已提交的远端操作不被撤回**（提示如实说明）。

### 5.2 终端示例

```text
$ dsh body
实例（1/2 在线）                     [dsh body]
❯ dsh-web        DSH  在线   http://127.0.0.1:41001   2 具身体 · owner
  openclaw-main  OC   在线   http://127.0.0.1:3210     1 具身体 · 只读附加
  dsh-desktop    DSH  离线   http://127.0.0.1:41002    上次在线 12-11 22:04
```

```text
$ dsh body -i dsh-web
当前目标：dsh-web @ http://127.0.0.1:41001
身体（2 在线）
❯ main   ●运行  仿真 4d 03:12  绑定 sess-main   46 部位 · v3 · 在途动作 1
  beta   ◌休眠  仿真 0d 00:00  未绑定          49 部位 · v3
```

```text
管理 main @ dsh-web —— 回车展开详情，q 返回
[观测] 概览刷新 · 部位与体感 · 时间轴 · 通知 · 配置查看
[动作] 提交动作… · 绑定/解绑会话…
[管理] 身体配置… · 装配变更(先预览)… · 重载身体(reloadBody)… · 会话路由…
[实例] 插件状态 · 插件更新(R3)… · 返回实例列表
```

### 5.3 首次连接、非交互、退出与错误（设计目标）

- **首次连接**：无注册表时，交互模式引导录入实例（标签/分型/端点/凭据引用），引导本身**不验证联网**、只做 loopback 连通性探测；非交互模式遇缺失注册表退出码 1 并打印初始化指引。**禁止**静默扫描端口或猜端点。
- **退出码**：`0` 成功；`1` 用法/目标不完整/目标不存在；`2` 连接失败/失联/超时；`3` 凭据缺失或非 owner 拒绝；`4` 远端返回领域错误（校验失败、read-only、409 冲突、503 等，`ViewServiceError` 码原样透传）；`5` 用户取消（含未确认）。交互模式内单操作失败不退出进程，打印错误并回到管理页。
- **失联**：刷新失败显示 `! 上次成功 HH:MM:SS` 陈旧标记，不重试风暴（退避）；写操作在失联实例一律拒绝执行。
- **确认分级**：只读零确认；队列类写入（`act`/`bind`/`unbind`）单步确认（非交互 `--yes`）；`updateBodyConfig`/`updateSessionRoutes`/装配变更 **先预览 diff/校验结果再确认**；`reloadBody` 与插件更新须**输入实例 id 全文**确认，装配变更另须逐条确认冻结部位与失去处理者动作的警告。

---

## 六、能力分层：身体 reloadBody、插件管理与宿主的分工（设计目标）

| 层 | 主体 | 语义 | 终端职责 |
|---|---|---|---|
| **身体层** | core BodyRegistry（`reloadBody`/`updateBodyConfig`/`updateBodyAssembly` 等） | 单写者、预检、排空在途、备份原子写盘、受控重启 Worker；仿真语义零侵入 | 经 RPC 触发 + 呈现预览/警告/结果；不绕开、不并行直写 |
| **实例层（插件管理）** | 宿主 `pluginManager`/`dsh-hmr.reconcileProfile`（待验证）+ 实例私有安装目录 | 更新目标实例的 `dsh-body` 包代码；有条件重载或 restart-required | R3 编排：归属检查、暂存切换、触发 reconcile、观测回报；§8 全部防线 |
| **宿主层** | DSH/OpenClaw 进程本身 | 实例进程生命周期、端口、profile 存在性 | **不做**：不拉停宿主、不自动重启实例、不做远程部署；进程级失败如实报告并给出人工路径 |

`reloadBody` 与 `watch` 热重载、插件更新三者的区分必须在 UI 文案中显式：**reloadBody 是身体粒度**（其他身体不停）、**watch 是开发态便利**（默认关闭）、**插件更新是实例粒度**（影响该实例全部身体与工具面）。

---

## 七、里程碑分期（设计目标）

> 每期都以隔离环境验收为门槛；未过门槛不进入下一期。R2/R3 依赖的宿主证据未实证前**不承诺交付形态**。

### R1 —— 终端入口 + 实例连接 + 身体概览与宿主状态（首批交付）

- `adapters/dsh-cli` 骨架、`dshctl` 与（实证通过后的）`dsh body` profile 入口；实例注册表；DSH owner RPC 只读传输与 loopback 只读传输；实例/身体清单、概览（仿真时钟、active/dormant/fatal、绑定、部位数、checkpointVersion/assemblyKind/moduleIds 摘要）、宿主状态（实例在线性、端点、`host.platform` 标签、插件清单**只读观测**——若 `pluginManager/listPlugins` 实证可用）。
- 验收：根 `npm test` 绿；适配器自管测试绿；隔离容器/临时目录端到端冒烟（起真实 Gateway + mock/真实 DSH 连接面）；UI 快照对比不存在的目录为零新增污染。

### R2 —— 管理动作接入（不含插件更新）

- `act`/`bind`/`unbind`（显式确认）；`config show/set` + `validate` 预览 + `updateBodyConfig`；`reloadBody`（单体/全量）；装配变更预览流（`validateBodyChange` → 警告逐条确认 → `updateBodyAssembly`）；`createBody`/`updateSessionRoutes`。
- 依赖前置：`ui/dsh-shell/shell.js` 的 transport **目前缺 `reloadBody` 一行**（dispatcher 已支持）——core 侧补齐属 core 变更窗口，本文不代做；同理若 DSH 连接层实证暴露传输缺口，先回 core/宿主适配层补齐，不在终端内造旁路。
- 验收：全部写路径在隔离实例实测「预检失败零写盘、确认取消零写入、备份存在、失败回滚、版本观测前后对比」。

### R3 —— 插件更新（bd `dsh-8b3`，受限）

- `plugin status/update`：仅 DSH 实例、仅目标私有安装；§8 全防线；`setPluginEnabled`/`reconcileProfile` 触发与 restart-required 如实呈现；回滚包留存与人工回滚指引。
- 验收：§8.5 隔离实测清单全过；**不得**宣称生产可用自动回退。

---

## 八、免重启插件更新的安全边界（设计目标）

### 8.1 安装归属防线

- **仅目标私有安装**：更新前必须实证安装物理路径位于该实例 `profileRoot` 之内（`realpath` 双重解析后跟实例 profile 根做前缀核对），且宿主插件清单（`pluginManager/listPlugins` 实证形状）报告的安装元数据一致。
- **共享或归属不明一律拒绝**：`realpath` 落在共享 `node_modules`、全局前缀、monorepo 根、多实例共用目录，或宿主不暴露/报告信息不足以判定归属时，**拒绝并打印人工迁移指引**；`realpath` 解析失败同样拒绝。符号链接安装与切换行为本身**待验证**（dev 链接安装能否安全物化、切换语义如何），未实证前按拒绝处理。
- 同实例 profile 内多个插件共享同一物理目录（嵌套依赖提升等）时也拒绝——只更新独占目录。

### 8.2 切换与存档一致性防线

1. **保留旧代码**：新版本先在实例私有暂存区（profile 内 `.dsh-body-cli-staging/`）解包校验（tarball 完整性、`package.json` name/version、`engines`），再原子 rename 切换；旧版本目录保留最近 N 份（默认 2）供**人工回滚**，自动生成回滚指引；不做自动生产回退承诺。
2. **存档最终一致与单写者**：`body-state.json` 的唯一写者始终是 Gateway store/`body-admin` 事务链；更新编排**不直接触碰存档**，而是更新完成后按身体逐个触发 `reloadBody`（内部即「排空 `activeBatch` → 停旧 → `.bak` → 原子写 → 启新」）。单体失败**不阻塞**其余身体迁移，报告逐体成败；任何情况下不出现两份进程同时写一份存档（终端只触发、不并发执行多实例写）。
3. **预检冻结参数缺键**：切换前以**新包**的 `*.parameters.json` 全集与每具 v3 身体的 `bodyDefinition.parameterFiles` 快照对比，列出缺键（新参数）与废键；缺键时按 core 语义新 Worker 会启动报错——因此更新预览必须如实列出受影响身体，默认**拒绝继续**，除非用户显式确认并选择「先迁移」（更新后逐体 `reloadBody` 配合迁移/重建指引）或「`refreshParameters` 重采」（该操作本身有 `.bak`）。**缺键不替换既有参数**：已有快照键与稀疏覆盖一律保留，缺键部位字段只按模块 `initialState` 补缺，`unset` 维持 `null`，绝不以默认值覆盖个体覆盖。
4. **DLC 与本机配置不动**：NSFW 内容仓符号链接（`body-modules-nsfw.json` 与器官目录链接）、`<实例>/dsh-body/`（存档、`bodies.json`、日志、`action-translations.json`）、profile 内其他插件与宿主配置**全部只读**。更新 diff 范围限定 `dsh-body` 包自身文件；若新包 `files[]` 或结构变化波及 DLC 链接解析，预检阶段即以警告呈现。
5. **稳定 ID、在途轮与队列**：身体 id、模块 `id`、`boundSessionId`、`pendingActionIds`/`activeBatch` 全部跨更新保留；v3 存档自描述装配（`moduleIds` 快照），新 Worker `describe` 结果与存档不一致即启动报错——更新后观测必须逐体比对 `moduleIds` 前后一致（v2/manifest 身体另行标记「外部清单漂移风险」，建议先迁移 v3）。
6. **失败回退与版本观测**：更新前后记录实例插件清单报告（包名/版本/物理路径）与每具身体的 `checkpointVersion/assemblyKind/moduleIds/active/dormant`；`reconcileProfile` 返回 restart-required、宿主重载失败、或新 Worker 启动失败时，报告**如实呈现为部分完成**，附人工恢复路径（回滚目录 + 逐体 `.bak`）。宿主进程级崩溃不在终端恢复能力内，明确文案告知。

### 8.3 尚需隔离实测点（R3 门槛）

- 符号链接安装的归属检测与物化路径；单写者竞争（更新与在途 tick 交错）实测；`reconcileProfile` 的真实触发条件、restart-required 判定与失败现场；`setPluginEnabled` 启停语义；多实例并存同一主机时的端口/目录冲突矩阵；「实例私有暂存区」在宿主 HMR 视野内是否引发误重载。

### 8.4 不承诺项

首版**不承诺**：自动生产回退、远程实例更新、OpenClaw/裸实例更新、跨实例批量更新、更新期间零停机（身体粒度秒级中断如实告知）。

---

## 九、验收界限（做/不做）

### 9.1 反向验收（任何一期都必须满足）

1. **跨宿主隔离**：`git ls-files` 中 core（`gateway/**`、`organs/**`、`lib/**`、`index.js`、`tools.js`、`openclaw/**`、`ui/**`）零 `adapters/` import；`tools/sync-openclaw-plugin.mjs` 白名单不新增 `adapters/`；`package.json` `files[]`/`exports` 不收编 `adapters/`（M21 实测边界）。
2. **测试隔离**：被根 `npm test` 递归收集的适配器单测全部自包含——仅 Node 内建 + 模拟 RPC，零真实宿主/端口/存档依赖，失败即真实回归；真实 DSH 联调与隔离容器冒烟走独立显式入口，不在根收集面执行。根既有测试全绿。
3. **行为不变**：OpenClaw 插件、DSH Web 侧栏、`tools/view-server.mjs`、独立 `startGateway`、仿真核心语义——除显式列为 core 依赖前置的极小补齐（如 transport 缺行）外**零变更**，且该类变更单独验收。
4. **纯 Node 无新增第三方依赖**：根包与适配器 `package.json` 运行时 `dependencies` 均为空；开发依赖为零或仅复用既有工具链。
5. **不捆入根发布包**：`npm pack` 根包产物清单不含 `adapters/`。

### 9.2 正向验收（分期）

- R1：隔离环境端到端（真实 Gateway + DSH 连接面）实例列表/身体概览/宿主状态只读全通；失联、非 owner、错误码矩阵实测；`npm test` 绿。
- R2：写操作全链路（确认取消/预览拒绝/领域错误透传/备份回滚）隔离实测；`reloadBody` 与 `watch` 并存不打架（互斥锁语义实测）。
- R3：§8.3 清单全过后，隔离容器内插件更新全流程（含 restart-required 路径、单体迁移失败继续、回滚指引）实测通过。

### 9.3 不做

- 不修改上游 DSH launcher/bin；不在根插件或 `gateway/` 内挂 CLI 专属代码；不启动第二个 Gateway；不做终端常驻守护/实例托管；不做远程部署与联网安装；不在终端内直连读写 `body-state.json`/`bodies.json`/`*.parameters.json`；不做跨实例共享身体；不做可视化图编辑器、TUI 图表库等重渲染（首版纯文本+ANSI）；不引入任何第三方 TUI/CLI 框架；不声称医疗含义。

---

## 十、依赖宿主证据的待验证清单与开放项

### 10.1 待验证（阻塞对应里程碑，未实证前文档口径一律为「待验证」）

| 项 | 阻塞 | 说明 |
|---|---|---|
| 纯 HTTP 会话持续性与凭据传输形状（`/connect`、RPC 调用在无浏览器 Node fetch 下的鉴权与保活） | R1 | 决定 `client-dsh.mjs` 传输实现与注册表 `credentialRef` 语义 |
| 最小 `body` profile 配置（CLI 插件运行所需服务集合；`cmdlineArgs` 传入形态；`bin.js:129` profile 解析在 headless/自定义 profile 下的完整行为） | R1 | 决定 `dsh body` 入口能否落地；实证不过则首版仅 `dshctl` |
| `pluginManager/listPlugins` 只读观测形状（包名/版本/物理路径/启停态） | R1（观测）/R3 | 版本观测与归属检查的数据源 |
| `setPluginEnabled` 与 `dsh-hmr.reconcileProfile` 的条件重载/restart-required/失败现场 | R3 | 更新编排的宿主能力边界 |
| 符号链接安装与切换 | R3 | 归属检测与物化策略 |
| 多实例同机并存（端口分配、`profiles/*` 目录布局、desktop profile 的 CLI 拒绝行为） | R1/R3 | 实例注册表语义与冲突矩阵 |

### 10.2 开放项（留给后续，不在本设计承诺）

- 实例自动发现（读取 `$DSH_HOME/profiles`、进程表等）——待实证后追加；OpenClaw 管理面（core 新增宿主无关控制通道）——独立设计；远程实例支持——安全评估后另案；终端可视化增强（曲线/热区的纯文本表达）；`view-server` 未进 OpenClaw 同步白名单的文档/同步口径问题（M23/legacysurface 跟进）。

### 10.3 交给实现者的选择（不影响验收）

- TUI 渲染细节（ANSI 手工排版的具体样式、刷新节奏、键位微调）；`dshctl` 命名；错误文案粒度；`--json` 输出字段命名（保持 `ViewServiceError` 码与端点语义不变即可）。

---

## 十一、待用户拍板选项（进入实施前）

1. **独立入口命令名**：推荐 `dshctl`（简短、无冲突）；备选 `dsh-body`。
2. **远程实例**：首版仅 loopback；是否允许显式 `--allow-remote` 预留设计位（推荐：预留位但不实现）。
3. **实例自动发现**：首版手工注册表；是否接受后续追加自动发现（推荐：接受，实证后追加）。
4. **`dsh body` 入口优先级**：若最小 profile 实证受阻，是否接受首版仅 `dshctl`、`dsh body` 延后（推荐：接受，入口不阻塞主功能）。
5. **loopback 写动作**：attach 模式的 `act`/`bind` 经无鉴权回环 POST，是否接受「显式确认 + 风险文案」放行（推荐：接受，默认关闭、按命令显式开启）。

---

## 附：证据锚点索引

- 仓内：`gateway/view-service.js`（17 端点与 dispatcher）、`gateway/body-admin.js`（预检/锁/备份/原子写/`reloadBody`/参数快照语义）、`gateway/http.js`（回环无鉴权）、`gateway/watcher.js`（watch 热重载）、`tools/view-server.mjs`（attach 只读/direct 管理）、`openclaw/plugin.js`（OpenClaw 承载面无远程管理面）、`multibody.js`（多身体路由与独占绑定）、`docs/gateway-and-scripts.md`、`docs/gateway-operations.md`、`package.json`、`tools/sync-openclaw-plugin.mjs`。
- 宿主侧（前次只读、未复测）：`@deepseek-ai/dsh/lib/bin.js:129`（`dsh body`→`--profile body`）、`@deepseek-ai/dsh-client-connection/lib/index.js:505-546,855-933`（`/connect` 与 RPC）、独立 `/api` `pluginManager/listPlugins`/`setPluginEnabled`/`dsh-hmr.reconcileProfile`。
- 跨任务：M21 hostisolation 隔离边界实测（§2.4）。
