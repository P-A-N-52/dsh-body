# `dsh body` 终端身体管理 CLI 设计

**状态：设计草案，待审读。** 本文是方向与边界约定，不是实施授权；「设计目标」内容落地前均**尚未实现**。文中区分 **「当前实现」**（仓库 HEAD `27b39d7` 代码事实）、**「容器实测」**（隔离容器 `runzhliu/deepseek-harness:0.2.1-rc.2-r1` 内实测，无外网、无正式数据）与 **「待验证」**（未隔离实测、不得承诺为现成能力的项）；**（用户要求）** 与 **（工程默认/建议）** 分开标注。

**本次修订**：R1 读面由「在线 RPC 查询」改为**在线离线统一只读本机 JSON 存档快照**（用户选定，理由见 §一）；旧版中 R1 依赖 owner 凭据、RPC 链路与插件运行状态的要求一并废止。R2 插件更新、R3 管理动作仍是各宿主在线控制，授权与实测另案，§六硬门槛不变。

---

## 一、意图、范围与方案选择

用户要求：终端输入 `dsh body` 进入专门的身体管理 CLI 界面，能打开不同 DSH 的身体控制选项（主要是 OpenClaw 和 DSH 两类宿主），**选实例 → 选身体 → 管理**，仅一个实例/身体时直达；不影响其余使用；插件更新（bd `dsh-8b3`）属于选中的那个 DSH 实例。

**读面方案比较（用户已选定统一快照）**：

| 方案 | 要点 | 结论 |
|---|---|---|
| 统一 JSON 快照读取 | 在线离线同一条读取路径：任何时刻只读身体存档文件，经声明式配置投影与渲染 | **采用（用户选定）** |
| 在线 RPC 查询 | 经 `/connect` + `/dsh-body` RPC 向运行中实例取数 | 否决：要求实例在线、owner 凭据、宿主 `webServer` 注入可用（容器实测该注册路径失败，见 §二），实例不在线时完全不可读 |
| 在线/离线双轨 | 在线走 RPC、离线读存档，两套逻辑并行 | 否决（用户明确）：「运行一套逻辑，不运行又是另外一套逻辑进行读取的话，相当于我要维护两套代码，非常的麻烦」 |

用户同时明确自定义是重点：「之后我们也会遇到自定义需要读取哪些东西，所以请不要把脚本写的那么死板（他有着自由的可扩展度和可渲染）」——读面必须声明式可配置，内置页面与自定义页面同机制（§三③④）。

**安装形态比较（用户已选定前者，此处补齐取舍记录）**：

| 方案 | 要点 | 结论 |
|---|---|---|
| 同仓独立可选包 `adapters/dsh-cli/` + DSH 原生 body profile | 不进根包发布面，核心零感知，按宿主分型演化 | **采用** |
| 与根插件捆绑 | 污染 npm 打包面与宿主无关分层，违背「不捆入根发布包」 | 否决 |
| 改上游 DSH launcher/bin | 上游不在本仓控制面，升级即丢，侵入宿主 | 否决 |

**范围**：R1 只登记 **DSH 实例**（OpenClaw 侧复用属未来事项）；R1 **只读且无在线动作**——不连接 RPC、不需要 owner 凭据或令牌、不要求实例运行、不联网、**只写 CLI 自己的私有注册表，绝不写入/删除/改动任何被管实例、存档、配置或参数文件**。R2 插件更新、R3 管理动作仍是各宿主在线控制，授权与实测另案。保持现有 DSH Web 侧栏、独立使用与仿真核心的行为不变（以上为用户要求）。

**工程约束（工程默认，非用户要求）**：纯 Node ≥ 22.18 ESM、零新增第三方依赖；不触碰真实配置、正式容器与存档；不实际部署、不联网安装；全部实测在 §五隔离验证环境进行。本文只做设计，不含代码与实施计划。

**交给实现者自定的项**：TUI 排版与键位微调、非交互输出格式细节、错误文案粒度、内部模块拆分方式、是否提供定时自动刷新（以不破坏 §七验收为限）。

## 二、当前实现与宿主证据

**仓内事实**（HEAD `27b39d7`）：

- **存档结构与纯读路径**：`gateway/checkpoint.js`——存档为单文件 JSON checkpoint，`schemaVersion` 1–3；`createCheckpointStore({ statePath }).load()`（`checkpoint.js:434-454`）只读加载、内存迁移并严格校验，**不写回、不建档**；版本超过当前支持范围明确报错。写盘侧是临时文件 + `rename` 原子替换（`checkpoint.js:460-477`），读者只见到旧版或新版的完整文件。关键字段：`snapshot.parts` / `snapshot.simulatedSeconds`（部位状态与仿真进度）、`wallTimeMs`（仿真墙钟锚点）、`active`（启停开关）、`pendingActionIds` / `actions` / `activeBatch`（落盘时的动作队列与在途批次，含 queued/applied/failed 状态记录）、`notifications`、`boundSessionId`、v3 `bodyDefinition.parameterFiles`。动作记录按留存策略裁剪（`checkpoint.js:456-458`），**不是完整历史**。
- **`active` 语义红线**：存档顶层 `active` 仅控制启停、且只在宿主启动时读取（仓内硬约束）。存档不含进程在线、版本、心跳信息；`activeBatch` / `pendingActionIds` 只是最后一次落盘时的队列记录，不是实时信号。界面只能如实显示**存档文件修改时间**（mtime）与**仿真进度**，不得推断在线/离线/版本。
- **多身体定位**：`multibody.js:34-137`——`bodies.json` 与根 statePath 同目录；缺失时回退单身体 `main`（根 statePath 即存档）；存在但非法直接抛错、**不回退**；配置了 `bodies` 而未设 `default` 时根文件可以不存在；每具身体显式 `statePath` 优先，否则 `default` 身体继承根、其余落 `bodies/<id>/body-state.json`；两具身体共用同一 statePath 直接拒绝。显式 `statePath` 的相对值按**宿主进程 cwd** 解析——终端进程无从得知宿主 cwd，须由用户在登记时显式给出 `--host-cwd`（§三①）。
- **无 schema 部位发现**：`ui/core/format.js:622-637` `buildPartsCatalog` 在缺少 schema 时可直接从 `state.parts` 的键发现部位与字段——其中补出的 `unit: ''` / `mode: 'snapshot'` 是该回退逻辑**合成的占位值，不代表存档里有单位声明**；`ui/core/catalog.js` 提供内置器官/系统/分区中文标签目录，可作显示参考，未知部位回退原始 id。**存档不含字段的 unit/mode/display 声明**（v3 `bodyDefinition` 只存 scripts/moduleIds/parameterFiles 等，`checkpoint.js:207-224`），显示元数据只能来自显式配置声明；**不为显示运行器官脚本**。
- **View RPC 端点（仅 R3 相关）**：`gateway/view-service.js:959-977` 共 17 个端点：只读 `listBodies/resolveSession/getTopology/getSchema/getConfig/getCapabilitiesMeta/getOverview/getState/getHistory/getActions/getNotifications`，管理 `validateBodyChange/updateBodyConfig/updateBodyAssembly/createBody/updateSessionRoutes/reloadBody`；**没有提交动作（act）与绑定/解绑端点**。`reloadBody` 单体/拓扑两种语义、`.bak` 备份条件、在途批次丢弃重放等事实以 `gateway/body-admin.js` 代码为准，R3 设计时复核。

**容器实测**（`runzhliu/deepseek-harness:0.2.1-rc.2-r1`，隔离环境）：

- `dsh plugin --profile body add <本地目录>` 离线 link 安装可行；`dsh body` 内层 argv 透传到插件；插件注入 `['cmdlineArgs','appExit']` 可用，`apply(ctx, config)` 内经 `ctx.get('cmdlineArgs')?.get()` 取参、`ctx.get('appExit')(code)` 退出。
- 终端原始输入事实：Ctrl+C 在 raw 模式下是字节输入（不产生 SIGINT），stdin EOF 需要 CLI 自己收尾；退出必须恢复终端状态（§四）。
- **宿主链路前期实测（R2/R3 背景，R1 不依赖）**：Web 启动令牌经 `/connect` 换取短期 owner cookie，纯 HTTP 可多次调用 `/api/pluginManager/listPlugins`；宿主重启后 token 与旧 cookie 均失效；`listPlugins` 只含 entryId/阶段等信息，**不含可靠运行版本与物理路径**，不能用于判定部署归属。插件更新/重载行为另案待验证。
- **已知问题（控制面前置，R1 不依赖）**：原版仿真插件在 `index.js:503` 经 `ctx.inject(['connection','webServer'])` 注册 `/dsh-body` RPC；同环境实测该注册抛 `cannot get property webServer without inject`，直连 POST 返回 405。R2/R3 在线控制落地前必须单独解决该问题；R1 不经过此路径，不受其阻塞。

**宿主侧待验证（仅 R2/R3 需要，R1 均不依赖）**：纯 HTTP 会话持续性细节、`setPluginEnabled`/`reconcileProfile` 行为、符号链接安装与切换、多实例同机端口与 profile 布局。

## 三、架构（设计目标，工程默认）

```text
adapters/dsh-cli/        可选包：原生 body profile 入口、argv 解析、实例定位登记
adapters/body-console/   可选包：宿主无关的快照读取、配置投影、终端渲染（供未来 OpenClaw 复用）
```

**安装与依赖边界**：

- 两目录随同一 checkout 保留；`dsh-cli` 单向依赖 `body-console`；`body-console` 可单向相对 import 仓内现有宿主无关纯函数（checkpoint 纯读、catalog 标签），不复制代码，也不宣称单目录可搬走。core 永不 import adapters。
- 根 `package.json` `files[]`/`exports` 不收编、`tools/sync-openclaw-plugin.mjs` 白名单不动、核心行为不变（§七反向验收）；不要求第二命令、不要求守护进程。
- **R1 安装依赖边界**：用户侧需有完整本地仓库 checkout（adapters 不进 npm 根包），link 安装 `adapters/dsh-cli/` 进 `body` profile 仅作原生入口与实例定位；运行只需要对实例存档目录的**读权限**，不需要实例运行、凭据、网络。

**四层读面模型**：

```text
① 通用定位   实例注册表 → 根 statePath → bodies.json → 每具身体存档文件
② 单路读档   checkpoint 纯读 load()；一次刷新绑定一份快照；低版本仅内存迁移
③ 投影视图   声明式 JSON 配置：JSON Pointer 选字段 + 分组/显隐/排序/精度/单位/范围
④ 渲染注册   内置渲染器按名解析；新增渲染器不改定位/读档/投影三层
```

**① 通用定位**：

- R1 实例**手工显式登记**：`dsh body add <id> --state <绝对根存档路径> [--host-cwd <绝对路径>] [--map <宿主路径前缀>=<本机只读目录>]`、`dsh body remove <id>`、`dsh body list instances`；改登记 = 移除再登记。首次进入 TUI 且注册表为空时引导录入。**不探测宿主 API、不自动登记、不猜测实例根**。
- 注册表存于终端私有目录（目录 `0700`、文件 `0600`），模型为 `instances[] = { id, statePath, hostCwd?, pathMappings[] }`；`id` 唯一、重复拒绝登记。注册表是 CLI 唯一的写入对象；对被管实例目录**只读**。
- 身体枚举严格镜像 `multibody.js` 规则：`bodies.json` 缺失 → 单身体 `main`；非法 → 报错不回退；显式 `statePath` 的相对值按登记的 `hostCwd` 解析，未登记 `hostCwd` 而遇相对路径即视为登记错误，不猜测。
- 路径解析规则（policy，确定性）：所有路径先规范化；容器等场景一律按登记的**显式目录映射**（宿主路径前缀 → 本机只读目录）解析；**无映射覆盖的宿主绝对路径、`..` 逃逸、越出登记根的符号链接一律拒绝**；额外只读目录须经登记映射显式授权，无临时绕过。
- 目标键恒为 `〈实例 id / 身体 id / 存档路径〉` 三元组；多实例同名身体靠三元组区分，标题栏与输出复述。参数规则：`list instances` 不需要实例参数，`list bodies` 只接 `--instance`，其余身体级命令 `--instance` 与 `--body` **同时显式指定**；唯一实例/身体时的省略直达只在 TUI 发生，跨实例无静默回退。

**② 单路读档**：

- 复用 `createCheckpointStore({ statePath }).load()` 纯读路径（§二）；**显式关闭 `legacyStatePath` 回退**、不建档、不写回、不执行器官脚本。
- 一次刷新对每具目标身体各读取一次，渲染绑定当次快照；**不保证多身体/多文件之间的同时性**，各身体的存档修改时间（mtime，即文件修改时间）分别标注。单文件一致性：读取前后核对文件版本（mtime/size），一致才采用该次内容；**无法确认一致时标「未知」或重试一次**，不混用两半内容。
- 错误语义分列、互不混用：**缺失**（文件不存在，含尚无存档的新身体）、**权限**（不可读）、**损坏**（JSON 或结构非法）、**版本过新**（`schemaVersion` 超过支持范围）。单具身体读取失败只影响该身体条目，其余实例/身体正常呈现。

**③ 投影视图**：

- 统一选择模型：每个页面 = 一组投影条目 `{ pointer, label?, renderer?, unit?, precision?, range?, visible?, order?, group? }`；TUI 与 `--json` 共用同一模型与求值管道，`--json` 输出保留 JSON 类型原样（数字/布尔/null/数组/对象），格式化只发生在 TUI 渲染层。
- 字段寻址只用 **JSON Pointer**（RFC 6901）一种机制：对象、数组、带点键（需转义的只有 `~` 与 `/`）、未知部位统一支持；指向对象/数组则整段投影。不设 DSL、不支持表达式或任意代码执行——配置与存档都只作数据。
- 求值结果三态分明：**命中**（`{found:true,value}`，`null`/`0`/`false` 均为正常值）、**未命中**（路径在快照中不存在，`{found:false}`）、**错误**（pointer 语法非法，或其他无法求值的条目配置）——未命中与非法严格区分，不以 0 或空串冒充。
- `unit` / `precision` / `range` 均为**显示声明**，只影响格式化、不改数据（存档本身不含这些元数据，§二）；未声明时按原始 JSON 值直显。
- 部位自动发现：无 schema 直接从 `snapshot.parts` 键发现（仓内已有同型逻辑，§二）；`catalog.js` 中文标签仅作参考字典，未知部位显示原始 id。
- 页面不绑定特定身体：同一页面配置对当前选中身体求值，未命中条目按缺失显示。

**④ 渲染注册**：

- 内置渲染器：数值（`number`）、条形（`bar`，按显式 `range` 归一化的**通用**条形，不限毫米单位）、徽标/布尔（`badge`）、列表（`list`）、表格（`table`）、树（`tree`）、原始 JSON（`raw`）。渲染器是纯函数：输入投影值 + 声明选项 + 可用宽度，输出文本行，无副作用。
- 渲染器按名注册解析；**新增渲染器 = 注册表加一项**，定位/读档/投影三层零改动。
- 确定性退化：pointer 非法或无法求值的条目**只渲染错误**，不回退整份 raw；路径有效但渲染器名未知 → **该值**降级 `raw` 直显并附错误徽记；同页其余条目不受影响。窄屏按宽度降级（条形缩列、表格截断、树折叠），不横向溢出。
- 配置错误定位到配置文件/页面/条目三级，报错文案给出修复方向；错误条目不阻断整页、错误页面不阻断其余页面。
- **渲染安全**：配置文本、存档快照值与标签字典中混入的终端控制序列（CSI/OSC 等）一律过滤后再输出；配置与存档只作数据，任何字段不产生代码执行或终端控制注入。

**内置与自定义同构**：内置「概览/通知/动作队列」三页本身就是投影配置的内置实例，与用户自定义页面走完全相同的管线，无特权路径；自定义页面以文件名寻址（`pages/<id>.json`，如 `wing-care`），经 `dsh body page <id>` 或 TUI 导航使用。自定义页面 id 与内置保留名冲突时**拒绝加载该页并报错**；通知与动作队列页面只呈现存档落盘时仍在册的内容——**没有完整历史日志**（动作记录按留存裁剪，§二）。**数据浏览器**（`browse`）不需要任何配置：按部位发现逐层展开整份快照（部位 → 字段 → 嵌套结构），未知部位与未知结构均可查看。

**自定义页面配置**：配置目录 `pages/` 下每页一个 JSON 文件，文件名即页面 id；`r` 刷新时重读配置——改配置即改页面，零代码改动、不重启宿主。示例（指针可对照 §二存档结构与 `experiments/nonhuman-traits/wings.mjs:4-7` 核对）：

```json
{
  "title": "翼部护理",
  "items": [
    { "pointer": "/snapshot/parts/dragonWings/fatigueMm", "label": "翼疲劳", "renderer": "bar", "unit": "mm", "range": [0, 100], "precision": 1, "order": 1 },
    { "pointer": "/snapshot/parts/dragonWings/folded", "label": "收翼", "renderer": "badge", "order": 2 },
    { "pointer": "/snapshot/parts/dragonWings/sensations", "label": "翼部感受", "renderer": "tree", "order": 3 },
    { "pointer": "/snapshot/simulatedSeconds", "label": "仿真秒", "renderer": "number", "order": 4 },
    { "pointer": "/pendingActionIds", "label": "待结算动作", "renderer": "list", "order": 5 }
  ]
}
```

**两个可测验收场景**：

1. **配置新增页面（零改代码）**：把上例存为 `pages/wing-care.json`，TUI 刷新后导航出现「翼部护理」，各值与存档一致，`dsh body page wing-care --instance A --body main` 非交互可达；改 `unit`/`order`/`visible` 再刷新即生效，全程零代码改动。
2. **实现者新增渲染器（不改读取器）**：在注册表加入新渲染器（如 `sparkline`）后配置按名引用即生效；定位/读档/投影层代码零改动，未知名引用按确定性退化处理。

## 四、TUI 与命令行为（设计目标）

**命令面**：

```text
登记：  dsh body add <id> --state <绝对根存档> [--host-cwd <绝对路径>] [--map <宿主前缀>=<本机只读目录>]
        dsh body remove <id>            移除登记（只动注册表）
实例级：dsh body                        交互三层：选实例 → 选身体 → 页面（唯一实例/身体直达）
        dsh body list instances         实例清单（来源路径、身体数、存档状态）
身体级：dsh body list bodies --instance A            身体清单（启停开关、mtime、仿真进度、部位数）
        dsh body status|overview|notifications|actions|browse --instance A --body main   内置只读页
        dsh body page <id> --instance A --body main            自定义页（按文件名寻址）
        dsh body --json <同上命令>                            机器可读输出（共用求值管道、保留类型）
R2（另案）：dsh body plugin status|update      在线控制，授权与实测另案，见 §六
R3（另案）：dsh body validate|config|reload    在线控制，授权与实测另案
```

**终端示例**：

```text
$ dsh body
实例                                    [dsh body · 只读快照]
❯ dsh-web-a      2 具身体 · 最近存档 12-12 19:04
  dsh-desktop-b  1 具身体 · 最近存档 12-11 22:04
  dsh-laptop     存档缺失 · 检查登记路径

> 选中 dsh-web-a → 身体
❯ main   启停:开   仿真 4d 03:12 · 存档 19:04:51 · 46 部位 · v3
  beta   启停:停   仿真 0d 00:00 · 存档 19:04:51 · 49 部位 · v3

> 选中 main → 概览 / 通知 / 动作队列 / 翼部护理(自定义) / 数据浏览器 / 切回实例
```

示例口径：只显示存档事实（启停开关、存档文件修改时间、仿真进度、schema 版本、部位数）；在线/版本/心跳一律不显示——存档不含这些信息，不猜测（§二红线）。

**交互与边界（工程默认）**：

- 导航键位：方向键移动、回车进入/展开、Esc 或 `q` 逐层返回、`r` 刷新、`Ctrl+C` 退出；顶层 `q` 退出。
- 终端事实驱动的输入处理：`Ctrl+C` 按 raw 字节识别为退出、stdin EOF 收尾退出（容器实测，§二）；正常退出、取消与异常路径都必须恢复终端 raw 模式与光标状态。
- **切换即取消**：切换实例/身体/页面时丢弃在途异步读取结果，迟到数据一律不渲染。
- **非交互无歧义**：缺 `--instance`/`--body` 或匹配多项即报错并列出缺失项，不做猜测性默认；目标不存在或不可读时**跨实例不回退**。
- **刷新语义**：`r` 刷新 = 重新读档 + 重新读配置，每次渲染绑定当次快照（§三②）。
- **边界情形**：注册表为空时 TUI 引导首次录入根 statePath（非交互则提示使用 `add`）；实例无身体或存档缺失给出明确指引；实例 id 重复拒绝登记。
- **错误**：非交互退出码区分用法/目标错误、读档失败（缺失/权限/损坏/版本过新）、配置错误、用户取消。

## 五、里程碑与隔离验证环境（设计目标）

**隔离验证环境（工程默认）**：复用本地 DSH `0.2.1-rc.2` 镜像；无外网、全新临时 `DSH_HOME`、无正式卷挂载、合成测试存档。

- **R1 原生只读界面**：原生 `dsh body`（独立 `body` profile + 配套 bundle，无第二入口、无降级形态）内运行的只读界面——选实例 → 选身体 → 概览/通知/动作队列/自定义页/数据浏览器/切回实例；非交互与 `--json` 共用求值管道。隔离容器验证清单：合成多实例多身体读档（含单身体无 `bodies.json`、非法 `bodies.json` 报错不回退、相对/绝对 statePath 与 `hostCwd`、目录映射解析与无映射/`..`/越界符号链接拒绝）；原生 PTY 下进程开和关输入一致输出、`Ctrl+C` 字节退出、EOF 收尾、终端恢复；刷新期间存档原子替换、损坏/缺失/权限/版本过新各自报错语义；§三两个扩展验收场景；根 pack/sync/回归（§七）。**并发门（端到端硬验证，必过才算 R1 交付）**：同一个 HOME/DSH_HOME 下，短生命周期的独立 body profile 与 web profile **并发共存**，且 Web 进程**在场与离场**两种情况下读取同一份存档得到一致内容；实际成品仍待按此门验收。**关键宿主能力被证伪则停止该阶段并如实报告，不降级、不改上游**。
- **R2 插件更新（bd `dsh-8b3`，优先）**：§六硬验收全部满足后才算交付。
- **R3 管理动作**：在线 RPC 控制——`validate`/`updateBodyConfig`/`reloadBody`（区分单体与拓扑）/装配/新建/会话路由，确认分级执行；以 §二已知问题的解决为前提，授权与实测另案。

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

**反向验收（每期必查）**：core 零 `adapters/` import；`tools/sync-openclaw-plugin.mjs` 白名单不新增；`package.json` `files[]`/`exports` 不收编；被根 `npm test` 递归收集的适配器单测自包含（仅 Node 内建 + 合成存档/模拟传输），真实 DSH 联调走独立显式入口；OpenClaw、DSH Web 侧栏、standalone、仿真核心行为不变，`npm test` 绿；根包与适配器运行时依赖为空；`npm pack` 根包产物不含 `adapters/`。

**待验证（未实证不承诺）**：多实例同机 profile 布局对登记的影响；并发门（§五）的实测结果；R2/R3 所需宿主链路（§二所列）属另案前置。

**不做**：改上游 launcher；根插件或 `gateway/` 内挂 CLI 专属代码；第二个 Gateway；终端常驻守护/实例托管；远程部署与联网安装；R1 对被管实例、存档、配置或参数文件的任何写/删/改（唯一的写入对象是 CLI 自己的私有注册表），以及任何在线动作（RPC/凭据/令牌/联网）；探测宿主 API 自动登记实例；跨实例共享身体或跨实例静默回退；act/bind 类写能力（View 协议无此端点）；为显示运行器官脚本；配置 DSL/表达式/任意代码执行；以 `active` 推断在线、以 `activeBatch`/`pendingActionIds` 冒充实时信号；任何医疗含义暗示。
