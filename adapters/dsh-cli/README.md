# dsh-body-cli（`dsh body` 身体管理终端界面）

DSH 原生的身体管理 CLI/TUI：在终端输入 `dsh body` 进入交互界面，选择实例 → 选择身体 →
查看概览/通知/动作队列/自定义页面/数据浏览器，并在 TUI 内编辑自定义页面。
R1 读取面统一为**本机 JSON 存档快照**：不需要实例在线、不需要凭据/令牌、不联网，
在线与离线走同一条只读路径。另提供显式调用的 R2 在线插件更新命令
（`dsh body plugin status|preflight|update|import-baseline`），只向目标实例的
`/dsh-body-updater` owner-only RPC 发起请求，只读使用实例登记的 `webUrl`，不写入身体存档与注册表。

- 宿主：作为 DSH 插件装进独立的 `body` profile，不影响 web 与其他 profile 的使用。
- 依赖：与同仓库的 `adapters/body-console/` 通用层配套（同一 checkout 内相对引用），
  运行时零第三方依赖，Node ≥ 22.18。
- 只读边界：CLI **唯一**的写入对象是自己的私有目录 `~/.config/dsh-body-cli/`
  （实例注册表 `instances.json` 与页面配置 `pages/`，目录 `0700`、文件 `0600`）。
  被管实例的存档、`bodies.json`、配置与参数文件全程只读，绝不写/删/改。

## 安装

需要本机有完整的 dsh-body 仓库 checkout（适配器不随根 npm 包发布）。离线 link 安装进 `body` profile：

```sh
dsh plugin --profile body add <本仓库目录>/adapters/dsh-cli
```

安装后 `dsh body` 即本 README 描述的命令入口；宿主把内层 argv 原样透传给插件。

## 登记实例

实例**手工显式登记**，不探测宿主、不自动登记、不猜测实例根：

```sh
dsh body add <id> --state <根存档绝对路径> [--host-cwd <宿主绝对路径>] [--map <宿主前缀>=<本机只读目录>] [--url <http(s)://host:port>]
dsh body remove <id>        # 移除登记（只动注册表）
dsh body list instances     # 实例清单（身体数、各存档状态）
```

- `--state`：实例根存档（`body-state.json`）的**本机绝对路径**，必填。
- `--url`（可选）：该实例 Web 控制面的 http(s) 基地址，登记为 `webUrl`，供
  `dsh body plugin ...` 在未给 `--url`/`DSH_WEB_URL` 时连接使用。严格校验为
  `http(s)://host[:port][/前缀]`：**拒绝 userinfo（`user@host`）、query 与 hash**，
  防止把 `?token=...` 等凭据误写入 `instances.json`；该字段只存地址，不存任何凭据。
- `--host-cwd`：实例的 `bodies.json` 里有身体使用**相对** `statePath` 时才需要——
  相对路径按宿主进程 cwd 解析，终端无从得知，必须登记时显式给出（宿主侧绝对路径）。
  未登记 `hostCwd` 而遇相对路径即报错，不猜测。
- `--map`（可重复）：容器等场景下宿主路径前缀到本机只读目录的显式映射，
  形如 `/host/prefix=/local/dir`，两侧都必须是绝对路径。无映射覆盖的宿主路径、
  `..` 逃逸与越出授权根的符号链接一律拒绝。
- id 以字母数字起首、仅含字母/数字/`-`/`_`，最长 64 字符，唯一；重复登记被拒绝
  （改登记 = 先 `remove` 再 `add`）。规范化后 hostPrefix 重复的映射同样拒绝；
  不同宿主前缀共用同一本机目录属合法形态，按最长前缀定位。
- 注册表损坏（非法 JSON、结构非法、重复 id）不会被静默重建或覆盖：命令如实报错，
  请手工修复 `~/.config/dsh-body-cli/instances.json` 或删除后重新登记。
- 首次裸 `dsh body` 进入 TUI 且注册表为空时，会引导录入一个实例根存档路径
  （id 取存档所在目录名；需要 `--host-cwd`/`--map` 时请改用 `add` 命令）。

## 命令与退出码

```text
dsh body                                        交互式界面（需要 stdin 与 stdout 都是终端）
dsh body list instances [--json]                实例清单
dsh body list bodies --instance <id> [--json]   身体清单（启停开关、存档 mtime、仿真进度、部位数）
dsh body status|overview|notifications|actions --instance <id> --body <id> [--json]   内置只读页
dsh body browse --instance <id> --body <id> [--json]     数据浏览器（逐层展开整份快照，无需配置）
dsh body page <id> --instance <id> --body <id> [--json]  自定义页（按 pages/<id>.json 文件名寻址）
dsh body plugin status [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
dsh body plugin preflight --version <bundleId> [--allow-backfill] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
dsh body plugin update --version <bundleId> [--allow-backfill] [--import-baseline] [--op-id <opId>] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
dsh body plugin import-baseline [--op-id <opId>] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
```

- `status` 是 `overview` 的别名；`--json` 与文本输出共用同一条求值管道，JSON 保真类型。
- `list bodies` 只接 `--instance`；其余身体级命令 `--instance` 与 `--body` 必须同时显式
  指定，跨实例无静默回退。裸命令在非 TTY 环境不挂起：stderr 提示用法并以退出码 2 结束。
- R1 只读命令退出码：`0` 成功；`1` 内部错误；`2` 用法/目标参数错误（含裸命令非 TTY、未知实例/身体/页面、
  重复登记）；`3` 读档失败（存档缺失/权限/损坏/版本过新）；`4` 配置错误（注册表或页面配置非法、
  登记与映射越界）；`130` Ctrl+C 干净退出或 TUI 内输入断开（EOF）取消退出。
- 显示口径：只呈现存档事实（启停开关、存档文件修改时间、仿真进度、schema 版本、部位数），
  不推断在线/离线/版本/心跳。通知与动作队列只呈现落盘在册内容，不是完整历史。

## 插件更新命令（`dsh body plugin`，R2 在线）

显式调用 `/dsh-body-updater/<endpoint>` owner-only RPC；默认基于 `node:http`/`node:https`
直连目标实例，不跟随 `/connect` 的 302 重定向。`--json` 可置于 `plugin` 前后任意位置。

### 连接地址与鉴权

- 连接地址优先级：显式 `--url` > 环境变量 `DSH_WEB_URL` > `--instance <id>` 登记的 `webUrl`；
  全部缺失或参数非法按用法错误退出码 `2`；`instances.json` 损坏、重复 id 或登记 `webUrl` 非法按配置错误退出码 `4`。
- 鉴权优先级：显式 `--cookie` > 环境变量 `DSH_OWNER_COOKIE` > 显式 `--token` >
  环境变量 `DSH_LAUNCH_TOKEN`。使用 token 时请求
  `GET <baseUrl>/connect?token=<encodeURIComponent(token)>&interactions=none`（不跟随重定向），
  从 `set-cookie` 提取 `dsh-auth-*` cookie 名值对用于后续 RPC 的 `Cookie` 头；
  既无 cookie 也无 token 为用法错误 `2`，`/connect` 返回 `401/403` 或无 `dsh-auth-*` cookie
  为鉴权失败退出码 `1`。
- **凭据不落盘**：`--token`/`DSH_LAUNCH_TOKEN` 与 `--cookie`/`DSH_OWNER_COOKIE` 只在当次命令
  进程内存中用于换取/携带 owner cookie，不写入 `instances.json` 或任何文件，也不出现在输出和
  错误消息中（token 经 `/connect` 查询串发送，传输错误消息会脱敏）。

### 子命令与退出码

- `plugin status`：展示**当前运行版本（已加载代码实证）**（`running.loaded`、`buildInfo` 含
  `gitCommit`、`generationId`、`writeFrozen`、逐体 `active/ready/simulatedSeconds/pendingActions`、
  `bootFailures`）、**磁盘安装版本（仅磁盘清单）**（`installed.buildInfo`、`form`：
  `managed-directory`/`symlink`/`missing`、DLC 链接状态）、**最近一次重载结果**
  （`outcome`/`opId`/`bundleId`/`fromBuildInfo`/`toBuildInfo`/`activeBuildInfo`/时间/补缺摘要/
  阻断与回退原因）与 **可用暂存构件** `stagedBundles`；退出码 `0`。
- `plugin preflight --version <bundleId>`（必填）[`--allow-backfill`]：调用 `preflight`
  （payload `{ bundleId, allowBackfill }`），展示目标构件版本、逐体兼容性、可补缺缺键清单
  （`id`/`defaultValue`/`status`/`fileRef`）、冻结键数变化（如 `403 -> 411`）、保留个体覆盖数，
  以及 `missing-unset-parameter`/`pending-action-loses-handler` 等阻断项。
  `report.ok === true` 退出码 `0`，否则 `1`。
- `plugin update --version <bundleId>`（必填）[`--allow-backfill`] [`--import-baseline`]
  [`--op-id <opId>`]：调用 `update`（payload `{ opId, bundleId, allowBackfill, importBaseline }`，
  未给 `--op-id` 时生成 UUID 作为幂等键），展示事务 `outcome`（成功/预检拒绝/失败已自动回退）、
  当前生效运行版本、补缺与逐体比对摘要及回退信息。仅 `outcome === 'succeeded'` 退出码 `0`；
  `rejected`/`rolled-back`/`failed` 退出码 `1`，`--json` 仍输出完整结果 JSON。
- `plugin import-baseline [--op-id <opId>]`：调用 `importBaseline`（payload `{ opId }`），
  供存量符号链接部署显式一次性导入为受管目录；`outcome === 'succeeded'` 退出码 `0`，否则 `1`。
- 传输/HTTP 非 200（如 `401`/`403`/`404`）、非法响应封装或 RPC `result.ok !== true` 为退出码 `1`，
  stderr 给出错误码与原因；`--json` 同时把 `{ ok: false, error: { code, message, details? } }`
  写到 stdout。`plugin` 命令一律不写任何本地文件（包括 `instances.json`）。

## TUI 键位

导航：`↑↓` 移动、回车进入/展开、`Esc` 或 `q` 逐层返回、`r` 刷新（重读档 + 重读配置）、
顶层 `q` 退出、`Ctrl+C` 请求退出。

数据浏览器：回车/→ 展开收起，`/` 输入查询（回车离开文本模式），`*` 把选中字段的
JSON Pointer 收藏进已有或新建页面。

页面编辑（`e` 编辑当前页、内置页先复制另存新 id；`n` 新建；`c` 复制）：

- 条目列表：`↑↓` 移动、回车打开条目属性（标签/分组/单位/精度/范围/渲染器/显隐/上移/下移/移除）、
  `t` 编辑标题、`v` 切换显隐、`x` 移除、`J`/`K` 移动位置；窄屏（< 60 列）`Tab` 在条目/预览间切换。
- `Ctrl+S` 保存：保存前在写互斥内复核文件版本——另一终端或手工外部改动过同一文件、
  目标 id 重名时**拒绝覆盖并保留草稿**，可另存新名或重新载入；内置保留名
  （overview/notifications/actions/browse/status）与非法 id 拒绝保存。
- 未保存保护：有改动时返回/刷新/`Ctrl+C` 先提示「保存/放弃/继续编辑」，默认继续编辑；
  输入断开（EOF）无法再询问，取消退出、零写入，尽力提示。
- 编辑产物与手写 `pages/<id>.json` 是同一份 JSON：文本编辑器直接改文件后按 `r` 刷新即生效。
  条目示例：`{ "pointer": "/snapshot/parts/dragonWings/fatigueMm", "label": "翼疲劳",
  "renderer": "bar", "unit": "mm", "range": [0, 100], "precision": 1, "order": 1 }`；
  内置渲染器 `number/bar/badge/list/table/tree/raw`，未声明渲染器按 `raw` 直显。
- 手写配置出错时：单条非法不阻断整页（界面与 `--json` 标注 `itemErrors`），
  整页 JSON/结构非法按配置错误处理（退出码 4），撞内置保留名的自定义页拒绝加载；
  错误条目不阻断其余条目，错误页面不阻断其余页面。

## 退出行为

退出统一走限时流程：恢复终端 raw 模式 → 写尽已排队输出 → 释放 stdin → 落地退出码，
全程限时（默认 2 秒），超时兜底强制退出不挂死。正常、`Ctrl+C`、EOF 与异常路径同一契约。

## 文件布局

```text
~/.config/dsh-body-cli/
├── instances.json      实例注册表（手工登记或 add/remove/首次引导写入；条目可含可选 webUrl）
└── pages/<id>.json     自定义页面配置（TUI 编辑或手写）
```

两处文件目录 `0700`、文件 `0600`；写入经锁互斥 + 临时文件原子替换。
锁文件残留（`*.lock`）说明有进程写入中或异常退出遗留，排除后手工删除即可。

## 验证

- 本地单元测试：`npm test` 随根回归收集 `adapters/body-console/test/*.test.mjs` 与 `adapters/dsh-cli/test/*.test.mjs`。
- 隔离容器端到端验收（手工显式入口，不入 `npm test`，无外网、不触碰现网容器）：`bash adapters/dsh-cli/verify/run-e2e.sh`，镜像、清单与实测登记见 [`verify/README.md`](./verify/README.md)。
- R2 插件更新隔离容器验收：`bash adapters/dsh-updater/verify/run-e2e.sh`，说明见 [`../dsh-updater/README.md`](../dsh-updater/README.md)。
