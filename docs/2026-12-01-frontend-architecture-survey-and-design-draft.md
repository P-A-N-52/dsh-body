# 虚拟身体前端架构调研与解耦设计草案

日期：2026-12-01（2026-12-04 已按本文 MVP 落地实现，详见 `docs/gateway-and-scripts.md`）  
状态：**MVP 已实现（已通过单元测试与真实 Gateway 联测；尚未在真实 DSH Web/Electron 画面中实机联调；暂缓项仍未实现）**

> 2026-12-04 实机契约核对补充（基于容器内 `@deepseek-ai/dsh@0.2.1-rc.2` 源码只读核实，落地代码已按此校正）：
> - `window.__ModuleLoader__.load({ id, factory })` 不存在 `meta().stylesheets`，样式改为在 `factory(require)` 中向 `document.head` 注入 `<style data-plugin="dsh-body" data-plugin-css="dsh-body/core.css">`（支持宿主 HMR 回收）。
> - Host 侧 `ctx.connection.rpc.handle` 内部会调用 `owner.webServer.register`，条件注入必须写作 `ctx.inject(['connection', 'webServer'], ...)`，返回体严格遵循 `{ ok: true, value }` / `{ ok: false, error: { code, message, details: {} } }`。
> - 客户端主题经 `ctx.theme.getTheme()` 与 `ctx.on('theme/change', ...)` 订阅（缺失时回退 `body[data-ds-dark-theme]`），不依赖独立的 `useTheme` 导出。
> - §6 待决已确定按零依赖 ESM + `tools/build-client.mjs` 预构建 `lib/client.js`、模块可选导出 `display` / `fields[k].display`、首期右侧边栏 + 顶栏按钮 + 独立多身体聚合服务 `tools/view-server.mjs`（默认只读 Attach 模式防双写）落地。

> 事实基准与核查边界：
> - `dsh-body` 代码事实基于当前仓库 `HEAD = bdcb615` 静态源码核对（未运行实机服务或测试）。
> - 上游 DSH（Web / Electron Desktop）插件机制基于 `deepseek-ai/deepseek-harness@841f76d3`（`v0.2.3-alpha.3`）源码静读核对。
> - 容器内实际部署的 DSH 版本尚未实机核对；进入实现前需先确认版本差异。
> - OpenClaw 架构仅作多 Agent 远期解耦方向参考，未读其源码。

---

## 一、背景与设计目标

`dsh-body` 面向 LLM 的通道（`body_state` 工具、`systemPrompt`、`brainNotify` 通知）刻意保持**纯定性、零数值**；底层仿真则运行着 47–54 个器官部位、172–206 个字段和 17–23 条守恒转移边。当前仓库没有任何前端页面（见 `README.md`），与 `docs/virtual-body.md` 远期规划的 **M5 · 浏览器数据页** 对应。

本次前端设计同时瞄准三个目标（均为**设计目标 / 尚未实现**）：

1. **按当前挂载脚本自由拓展显示**：不硬编码固定人体器官，能自动适应标准/女/男/脂质预设、`experiments/nonhuman-traits` 等异构脚本以及多身体并行挂载的不同清单。
2. **原生显示在 DSH（Web 与 Electron Desktop）中**：在 DSH 浏览器端和 Electron 桌面端复用同一套界面，自动跟随当前聊天窗口对应的身体与主题。
3. **面向 OpenClaw 等多 Agent 解耦**：前端核心与数据视图协议保持宿主无关，支持脱离 DSH 独立打开，将来接入 OpenClaw（MCP / Plugin / 独立 Daemon）或其他 Agent 时无需重写前端核心。

---

## 二、当前实现盘点（`dsh-body@bdcb615`）

### 1. Gateway HTTP 与通信现状（已实现 vs 缺口）

- **已实现（`gateway/http.js`）**：监听固定回环 `127.0.0.1:<port>`，暴露 12 条 JSON 路由：
  - 只读：`GET /health`、`GET /state`、`GET /capabilities`、`GET /notifications`、`GET /actions/:id`、`GET /logs/state?limit=N`、`GET /logs/notifications?limit=N`
  - 写入：`POST /actions`、`POST /bind`、`POST /unbind`、`POST /notifications/ack`、`POST /notifications/receipt`
- **硬限制与缺口（前端直连障碍）**：
  - **无 CORS、无 `OPTIONS` 预检**，且 `checkRequest()` 强制要求 `Host` 为 `127.0.0.1:<port>` 或 `localhost:<port>`、非 `GET`/`HEAD` 请求若带 `Origin` 必须严格同源（否则 `403`）。
  - **无 SSE / WebSocket 推送**，仅支持 HTTP 轮询（仿真心跳默认 60 秒一轮）。
  - **无模块元数据接口**：`GET /state` 只返回 `{ simulatedSeconds, parts }` 原始值，不暴露模块清单与 `fields`（`unit`、`mode`、`contributors`、`transferOut`、`transferIn`）。
  - **无动作列表接口**：仅有单条 `GET /actions/:id`，无 `GET /actions` 列表接口；`action-translations.json` 也未通过 HTTP 暴露。
  - **无热改与外部控制接口**：`tick()` 仅存在于 JS 句柄（`gateway.js`）；`active`、清单、`profile`、`*.parameters.json` 按硬约束仅在启动时读取。

### 2. 模块导出、校验与异构脚本现状（已实现）

- **4 份内置清单规模**（M55 拆仓前统计；**M55 起裸主仓为 46/49/48/53 部位、41/44/43/48 份参数文件，拉 NSFW 包各 +1 部位**；下方清单规模数字保留拆仓前口径，参数条目总数以 README 当前口径为准）：
  - `body-modules.json`（默认）：47 部位、172 字段、17 条 `transferOut`（闭包 15 部位）、41 份参数文件。
  - `body-modules.female.json`：50 部位、199 字段、20 条 `transferOut`（闭包 17 部位）、44 份参数文件。
  - `body-modules.male.json`：49 部位、176 字段、17 条 `transferOut`（闭包 15 部位）、43 份参数文件。
  - `organs/presets/human-lipid/body-modules.json`：54 部位、206 字段、23 条 `transferOut`（闭包 19 部位）、48 份参数文件（引入 `BAU`/`LAU` 等新单位）。
  - 全库 56 份 `.parameters.json` 共 418 条参数：`design: 372`、`policy: 20`、`prior: 19`、`unset: 6`、`fitted_dev: 1`、**`validated: 0`**（界面不得暗示医疗诊断）。
- **异构扩展样本（`experiments/nonhuman-traits/presets.json`）**：
  - 清单可**完全不含任何标准人类器官**，只含自定义性状部位（`whaleTail`、`dragonWings`、`dragonTail`、`dragonScales`、`fantasyThermal`、`essenceReserve`）+ `interoception` + `notify`。
  - 支持自定义单位（如 `essence-unit`）、枚举字符串、布尔、数组（`mealQueue`、`wornLayerIds`）、嵌套对象（`heatBalance`、`brainNotify.sessions`）、合法 `null`（如未配置体成分），以及由 `interoception.ts` 自动扫描汇聚的动态体感 `interoception.sensations['<partId>.<key>']`。
- **关键契约发现（`gateway/body-worker.js`、`gateway/operations.js`、`gateway.js`）**：
  - `describe()` 与 `readFields()` **均非严格白名单拒绝未知键**——模块额外具名导出或 `fields[field]` 中附加的 JSON-safe 扩展键不会报错，只是当前被静默忽略，且 `gateway.js` 在初始化完 `actions` 与 `simulation` 后未把 `modules` 描述保留到返回值或 HTTP 接口中。

### 3. 历史曲线存储约束（已实现）

- `body-state.json`（`gateway/checkpoint.js`）仅存最新一帧快照，不存时间序列（单文件上限 2 MiB）。
- `state-history.jsonl`（`gateway/logs.js`）是滚动增量新值 diff 日志：默认上限 **500 条**（活跃身体按 60 秒一步约覆盖 **~8.3 小时**）；滚动截断 `boot` 行后窗口期未变字段缺基线；启动离线补算 `catch-up`（最多 720 分钟）仅记 **1 条**汇总 diff；`GET /logs/state` 不支持时间范围或字段过滤。

### 4. 多身体与宿主耦合现状（已实现）

- `multibody.js` 支持通过同目录 `bodies.json` 并行启动多具独立 Gateway（各自独立 `statePath`、端口、`manifestPath`、`nsfw*` 开关、Worker 与通知泵），按 `sessions` 精确/最长前缀规则和存档 `boundSessionId` 完成 `sessionId -> gateway` 路由。
- **当前缺口**：`createBodyFacade` 返回的门面对象封闭在 `index.js` 的 `apply()` 闭包中，未暴露跨身体聚合发现接口；各 Gateway 的 `GET /health` 也不含 `bodyId` 与已加载模块清单。
- **现有文件耦合面**：
  - **已宿主无关（核心）**：`gateway.js`、`gateway/*`、`multibody.js`、`organs/**`、`lib/**`、`startup/**`、`json-safe.js`、`notifications.js`（仅依赖回调）。
  - **半耦合**：`tools.js`（内含可复用的零数值定性表达逻辑，但与 DSH 工具注册 schema 混写）、`action-translator.js`（依赖 DSH `llm` / `agentDefaultModel` 服务）。
  - **纯 DSH 胶水**：`index.js`、`cordis.patch.yml`。

---

## 三、上游 DSH（Web & Electron Desktop）插件机制实查结论

> 基于 `deepseek-ai/deepseek-harness@841f76d3`（`v0.2.3-alpha.3`）静态源码核对。

### 1. 服务端对外接口选型

| 方案 | 上游机制与源码位置 | 结论 |
|---|---|---|
| **自定义 RPC 通道（首选）** | `ctx.connection.rpc.handle('/dsh-body', handler)`（`packages/client/connection/src/rpc-host.ts`，官方案例 `packages/experimental/timeline/src/storage.ts`） | **采用**。自动挂在 `webServer`（`auth: 'required'`），走 Host/Origin + Cookie 鉴权，支持取消与二进制附件。**注意：不自动拒绝非 owner Peer，handler 必须手动检查 `peer.principal.kind !== 'owner'`**。 |
| **精确 Fetch 路由（补充）** | `ctx.connection.fetch.register({ path: '/api/dsh-body/...', methods, requestBody, fetch })`（`rpc-host.ts`、`http-bridge.ts`） | **按需选用**（如后续需要 SSE `ReadableStream`）。硬编码仅允许 `owner` Peer，载体无关。 |
| **原生 HTTP / WS 路由** | `ctx.webServer.register(...)` / `registerUpgrade(...)`（`packages/host/webserver/src/index.ts`） | 仅在确需自定义 SSE/WS 时使用；客户端建 WS 必须调用 `ctx.connection.openWebSocket(...)`。 |
| **Typert `@Remote`** | `packages/api/gateway/`、`packages/api/remotes/` | **不采用**。宿主内置 `remotes` 列表硬编码，`$mount` 强制要求 strict codec 生成管线，`remote.$on` 转发事件清单亦硬编码不可扩展。 |

### 2. 客户端插件声明、格式与挂载槽位

- **`package.json` 与 `cordis.patch.yml`**：
  - 声明 `"exports": { ".": "./index.js", "./client": "./lib/client.js" }` 与 `"dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "client": { "platform": "web" } }`。
  - `cordis.patch.yml` 中 `name` **必须是裸包名或路径，不能是子路径（如 `pkg/sub`）**，否则跳过 `dsh.client` 扫描。
- **脚本格式（硬约束）**：
  - `@deepseek-ai/dsh-client-modules` 通过 `/plugins/??<pkg>/client.js&rev=<rev>` 以**经典 `<script>`（非 ESM）** 加载，文件必须调用 `window.__ModuleLoader__.load({ id, meta() { return { stylesheets } }, factory(require) { ... } })`，且 `id` 必须严格等于 `package.json` 的 `name`。
  - 宿主通过 `factory(require)` 共享 `PLATFORM_MODULES`（React 19、Cordis、`zod`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`ui-slots`、`ui-primitives`、`ui-dockkit`），不做多版本 React 协商。
  - 样式通过 `meta().stylesheets` 延迟注入，随插件启停/HMR 自动挂载和卸载；使用 `--dsw-alias-*` 语义变量和 `light-dark(...)`，JS 侧通过 `theme` 服务的 `useTheme(s => s.active.colorScheme)` 响应明暗切换。
- **最适合的挂载槽位**（全量 143 个 slot 见上游 `slot-catalog.ts`）：
  - **主力面板**：`ctx.sidebarRightTabs.register({ id: 'dsh-body', kind: 'dsh-body', priority: 'extension', ... })` + `ctx.slots.inject('sidebar.right.pane.tab', ...)` + `sidebar.right.pane.tab.title`。该槽位为 `session` scope，组件和 `inject(sessionId, actions)` 直接获取当前聊天 `sessionId`。
  - **快捷入口**：`conversation.session.header.utilities`（按钮调用 `ctx.sidebarRight.openTab('dsh-body')`）。
  - **可选后续槽位**：`conversation.session.panel.section`（轻量会话侧栏卡片）、`sidebar.panellist` + `main`（全局多身体总览页，`root` scope 下通过 `ctx.sidebarRight.mounted` 或 `useSessions` 追踪当前活跃会话）、`tool.call.toolview`（定制工具卡片）。

### 3. Web 与 Desktop（Electron）的同构原理及 8 条必避坑点

- **为什么一套前端可通吃双端**：Desktop（`apps/desktop`）使用 `ELECTRON_RUN_AS_NODE=1` 拉起本地子进程 `apps/desktop-host`（`profile: 'desktop'`，监听 `127.0.0.1:<随机端口>`）。Electron 主窗口加载 `dsh-app://app/`：仅 `/`, `/index.html`, `/assets/*`, `/favicon.svg`, `/manifest.webmanifest` 直读打包静态壳，**其余全部路径（含 `/plugins/*`、`/dsh-body/*`、`/api/*`）均由主进程透明反代到本地 Host 并自动附带内部认证 Cookie**；WS 则经 `__DSH_TRANSPORT__.streamBaseUrl` 由主进程拦截注入 Cookie 与 Origin。因此客户端插件脚本与 RPC 无需为 Electron 重写。
- **8 条硬坑**：
  1. **Web 与 Desktop 使用独立 Profile**：`dsh plugin --profile web add` 不会安装到 Desktop。Desktop 固定使用 `$DSH_HOME/profiles/desktop`，普通 npm `dsh` CLI 会拒绝 `--profile desktop`；安装到 Desktop 必须通过 **Desktop 应用内 Plugins 页面**，或退出 Desktop 后用 **Desktop 随附 CLI** 执行 `dsh plugin --profile desktop add <pkg>`。
  2. **顶层 `inject` 严禁包含 `'connection'` / `'webServer'`**：`headless` / `acp` / 基础自定义 profile 无 Web 服务，写进顶层会导致整个 `dsh-body` 卡在 PENDING；必须使用嵌套 `ctx.inject(['connection'], scope => ...)` 条件挂载。
  3. **不可依赖 git 安装时的 `prepare` 脚本构建前端**：pnpm ≥ 10 默认拦截构建脚本；客户端产物应随包预构建发布，或采用零构建脚本。
  4. **URL 必须相对路径、不拼 `location.origin`**：RPC 走 `ctx.connection.rpc.call('/dsh-body', ...)`；若用 `fetch`/`EventSource` 必须用无前导 `/` 相对路径（如 `api/dsh-body/...`）；若用 WS 必须用 `ctx.connection.openWebSocket(...)`。
  5. **禁止直连 `127.0.0.1:3210+` 与注册 `/assets/*`**：Desktop 下直连其他本地端口会带 `Origin: dsh-app://app` 被拒，远程 Web 不可达；`/assets/*` 在 Desktop 被静态壳拦截不透传给 Host。
  6. **URL 校验不得拒绝 `dsh-app:` 协议**。
  7. **Desktop 窗口限制**：主进程 `setWindowOpenHandler` 拒绝应用内弹窗（统一用宿主 `Modal` + `useDocumentPortal`）；若做全屏 `main` 页需避让 Windows `--dsh-windows-titlebar-height: 40px` 与 macOS 顶栏 `-webkit-app-region: no-drag`。
  8. **兼容性与热重载边界**：上游 `plugin-compatibility.ts` 会严格校验 `engines.dsh` 或 `@deepseek-ai/dsh-*` peer 范围；修改 `lib/client.js` 支持 500ms HMR，但改 `package.json` 或 Host 侧 JS 需重启 Host。

---

## 四、解耦架构设计草案（尚未实现）

为避免把前端与 DSH 的 React 19 / `ui-primitives` / Cordis 状态绑死，建议按**四层宿主无关边界**设计（先在当前仓库分目录演进，将来接入 OpenClaw 时可直接拆包）：

```text
Layer 1: Body Core + 标准 View 协议（100% 宿主无关）
  gateway.js / gateway/* / multibody.js / organs/**
  + 新增只读自省与视图聚合层（view-service）：
    - Gateway 新增 getSchema() / listActions()（及对应 HTTP GET /schema、GET /actions）
    - 宿主无关 createBodyViewService(facade)：统一对外提供纯 JSON-safe 方法：
      listBodies / resolveSession / getSchema / getOverview /
      getState / getHistory / getActions / getNotifications

Layer 2: 三层渐进自描述扩展模型（数据驱动，不写死器官）
  - 第 0 层（零配置开箱即用）：仅靠 getSchema() 的 id/fields(unit, mode, transferOut/In)
    与实时 snapshot 值类型自动选渲染器：
    · unit === 'mm' 或 interoception.sensations.*.intensityMm -> 0–100 体感条 + 曲线
    · 其他 number -> 数值卡片 + 原单位标签 + 迷你曲线（不自动换算单位）
    · boolean / enum -> 状态徽章；Array / Object -> 折叠列表/键值对；null -> 明确显示 "—"
    · transferOut / transferIn -> 自动生成器官间守恒流向图
  - 第 1 层（可选声明式显示元数据，纯 JSON-safe）：
    允许脚本或可选 sidecar 声明 label / group / order / widget / axisRange / sensitive，
    仿真引擎完全忽略，不与 *.parameters.json 混写，axisRange 仅作绘图轴界不冒充临床阈值
  - 第 2 层（预留，暂缓）：前端侧可选 partId -> Widget 注册表
  - 安全红线：器官仿真脚本绝不允许输出 HTML 或可执行前端 JS

Layer 3: Core UI（100% 宿主无关、框架无关）
  - 原生 DOM / Web Component + SVG（零 React、零 @deepseek-ai/dsh-*、零第三方运行时依赖）
  - 只接受两个抽象输入：
    1) transport（实现 View 协议的抽象拉取接口）
    2) hostOptions（当前 sessionId、colorScheme、是否允许切换身体、NSFW 过滤开关）
  - 样式基于自有语义 CSS 变量（--vb-bg / --vb-surface / --vb-border / --vb-text /
    --vb-muted / --vb-accent / --vb-warn / --vb-danger），自带亮/暗默认值

Layer 4: 极薄宿主壳与多 Agent 适配层
  - DSH UI 壳（lib/client.js，约 100 行）：
    挂入 sidebarRightTabs + sidebar.right.pane.tab + session header 按钮；
    用 React ref 挂载 Core UI；把 connection.rpc('/dsh-body') 包装成 transport；
    同步 slot 的 sessionId 与 useTheme；将 --vb-* 映射到 DSH --dsw-alias-* 实现原生视觉
  - Standalone UI 壳（独立同源浏览页，约 30 行 HTML/JS）：
    把同源 HTTP 封装成 transport 挂载同一份 Core UI，用于脱离 DSH 调试、
    OpenClaw（尤其挂 Telegram/WhatsApp 无内嵌侧栏场景）或其他 Agent 旁观
  - Agent 后端适配层：
    · 当前：index.js（DSH Cordis 适配器，条件注入 connection 挂 /dsh-body RPC 到 view-service）
    · 未来：OpenClaw 适配器（MCP Server / OpenClaw Plugin，无论是嵌入运行还是独立 Daemon，
      只要实现同一份 View 协议，Core UI 一行不改即可复用）
```

### 建议目录边界（草案，尚未创建）

- `view-service.js`（或 `gateway/view-service.js`）：宿主无关的多身体只读视图聚合服务。
- `ui/core/`：宿主无关 Core UI 源码（纯 ESM、DOM + SVG、自有 `--vb-*` 样式）。
- `ui/dsh-shell/` + 预生成发布产物 `lib/client.js`：极薄 DSH Lazy-CJS 适配壳（包装 `window.__ModuleLoader__.load`，确保零 `prepare` 依赖）。
- `ui/standalone/`：独立浏览页入口（可选由独立本地聚合脚本或 Gateway 同源静态只读托管）。
- 发布清单检查：新增运行时文件须同步列入 `package.json` 的 `files`。

---

## 五、方案取舍（做 / 暂缓 / 不做）

### 做（MVP 范围）
1. **Gateway 自省与只读视图契约**：在 `gateway/body-worker.js`、`gateway/operations.js`、`gateway.js` 保留并暴露 `getSchema()`、`listActions()`（同时提供进程内句柄和 `GET /schema`、`GET /actions`），并实现宿主无关 `view-service`。
2. **第 0 层 + 第 1 层驱动的 Core UI（纯只读）**：顶部健康/仿真时钟/绑定与 NSFW 状态、体感总览（含动态扩展 `sensations`）、按部位自动分组的指标卡片与原单位近时窗曲线、通知与近期动作流、自动推导的守恒流向视图。
3. **DSH 双端壳 + Standalone 壳同步落地**：用一条 DSH 路径（Web + Desktop 右侧边栏）+ 一条独立浏览路径，在首期即验证解耦真实有效。

### 暂缓
1. **立刻拆分多仓库 / 多 npm 包**：先在当前仓按目录立清边界，等实际开始开发 OpenClaw 适配器时再拆 `body-core` / `body-ui` / `dsh-adapter` / `openclaw-adapter`。
2. **OpenClaw 具体适配器与多 Agent 共享单身体并发语义**：`boundSessionId` 目前为单会话独占，跨 Agent 共享需专门设计（参考 `docs/2026-11-27-session-isolation-open-questions.md`）。
3. **24h+ 长时程历史曲线存储与 SSE/WS 推送**：先用 60 秒步长驱动的低频轮询 + 现有滚动日志窗口，验证真实使用需求后再改造时序存储。
4. **全屏 `main` 多身体总览页、`tool.call.toolview` 定制卡片、第 2 层自定义 Widget 注册表、以及离线 `replay.mjs` 波形查看壳**。
5. **前端交互写操作（`POST /actions`）**：首期严格只读，避免绕开对话语义误改动真实会话身体状态。

### 不做
1. **在 Core UI 中直接依赖 React / `@deepseek-ai/dsh-client-ui-primitives` / DSH 私有上下文**（破坏跨 Agent 复用）。
2. **前端跨源直连 `127.0.0.1:3210+` 或为无鉴权 Gateway 放开全局 `CORS: *`**。
3. **在器官脚本内输出 HTML 或可执行前端 JS**。
4. **在前端硬编码固定人体器官清单，或为尚未建模的姿势、精细肌群、M6/M7 病况虚构 UI**。
5. **直接读写 `body-state.json`，或运行期热改 `active`、清单和 `*.parameters.json`**。

---

## 六、进入正式 Spec 与实现前的待决事项

下一轮启动实施前，先确认以下 5 项即可转入 `docs/superpowers/specs/` 正式规格与排期：

1. **容器内 DSH 实机版本核对**：确认容器里的 DSH 版本是否支持 `connection.rpc.handle`、`sidebarRightTabs` 与 `window.__ModuleLoader__.load`（与 `v0.2.3-alpha.3` 是否一致）。
2. **Core UI 打包方式**：选 **A. 纯手写 ESM 模块 + 几十行零依赖 Node 拼接脚本生成 `lib/client.js`**（完全零第三方开发依赖），还是 **B. 独立 `ui/` 子目录用轻量打包器（仅 dev，产物预构建提交）**？
3. **第 1 层声明式显示元数据存放位置**：直接作为模块可选 JSON-safe 导出（如 `export const display = { ... }` / `fields[k].display`），还是独立的 sidecar 元数据文件 / 清单映射表？
4. **首期 UI 入口范围**：仅做 **DSH 右侧栏 + 会话顶栏按钮 + Standalone 页**，还是首期一并加 DSH 左侧导航全屏多身体总览页？
5. **Standalone 壳托管方式**：由单个 Gateway 自身可选托管（只看单具身体），还是提供独立的轻量多身体聚合静态入口命令（兼顾 `bodies.json` 多身体与 OpenClaw 独立运行）？
