# dsh-body-updater

`dsh-body` 的独立 DSH 宿主更新协调者插件（工程默认形态，见
`docs/superpowers/specs/2026-12-12-dsh-body-cli-design.md` §六）。

- **当前实现（已落盘）**：候选构件暂存与清单校验、隔离子进程离线预检、受控补缺计算、
  事务化更新协调者（拦写、停旧、一致备份、再验、原子换目录、仅重载 `dsh-body`、
  启动验证、失败整体回退、崩溃恢复、幂等与互斥）、独立 owner-only RPC 通道
  `/dsh-body-updater`、符号链接安装的一次性受控基线导入 `importBaseline`。
- **设计边界**：协调者自身不随后续 `dsh-body` 更新而重载，自身更新另案；一次只管理
  自己所在的一个 DSH 实例；CLI 只负责发起、传参与展示，版本构件必须事先放入目标实例
  的私有暂存目录，RPC 不接受任意文件路径。

## 文件结构

```
adapters/dsh-updater/
├── package.json           # 独立包清单，dsh.bundle.patch 指向 cordis.patch.yml
├── cordis.patch.yml       # 插入 id/name 均为 dsh-body-updater 的宿主插件条目
├── index.js               # DSH 插件入口：导出 name / apply，注册 RPC
├── bin/stage-bundle.mjs   # 构件暂存 CLI
├── src/
│   ├── staging.js         # 构件暂存、manifest 生成与摘要校验
│   ├── preflight.js       # 父进程预检编排：隔离目录 + 子进程
│   ├── preflight-child.mjs# 隔离子进程：动态加载候选副本并逐体验证
│   ├── coordinator.js     # 更新事务、备份/回退/恢复与状态持久化
│   ├── rpc.js             # owner-only RPC 派发与 HTTP/connection 适配
│   └── util.js            # 原子写、哈希、路径与文件复制工具
├── test/
│   └── updater.test.mjs   # 本地合成单测（零网络、零真实宿主）
├── verify/
│   ├── run-e2e.sh         # 隔离容器端到端验收入口（手工显式，不入 npm test）
│   └── e2e-driver.mjs     # 容器内 E01~E11 驱动
└── README.md
```

### HMR 隔离硬约束

`index.js`、`src/coordinator.js`、`src/staging.js`、`src/rpc.js` 等宿主运行代码**只导入
Node 内建模块和本目录文件**，绝不静态或动态 `import` 主插件 `dsh-body` 的任何文件。
否则宿主执行 `hmr.reconcileProfile(['dsh-body'])` 时会顺着反向 import 图把
`dsh-body-updater` 一并卸载，打断更新事务。

离线预检在独立临时目录中复刻候选布局，并通过 `node:child_process` 启动
`src/preflight-child.mjs` 子进程，由子进程动态 `import()` 候选副本（`<scratch>/plugins/dsh-body/...`）。
预检脚本只在子进程内加载候选代码，宿主进程本身不持有候选模块引用。

## 安装与宿主注册

需要本机有完整的 dsh-body 仓库 checkout（适配器不随根 npm 包发布，包清单为 `private: true`）；离线 link 安装进被管的 `web` profile：

```sh
dsh plugin --profile web add <本仓库目录>/adapters/dsh-updater
```

`package.json` 清单：

```json
{
  "name": "dsh-body-updater",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./index.js",
  "exports": { ".": "./index.js" },
  "engines": { "node": ">=22.18" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`cordis.patch.yml`：

```yaml
- insert:
    - id: dsh-body-updater
      name: dsh-body-updater
```

`index.js` 导出：

- `name = 'dsh-body-updater'`
- `apply(ctx, config = {})`：解析实例路径、构造协调者、调用
  `recoverInterruptedState()`，再注册 `/dsh-body-updater` RPC。返回
  `UpdateCoordinator` 实例（宿主忽略返回值，测试可直接使用）。
- `resolveUpdaterPaths(ctx, config)`：按以下优先级解析路径：
  - `dshHome`：`config.dshHome` → `ctx.get('profileContext').home` →
    `ctx.get('dshHomePath')`（值或函数）→ `DSH_HOME` → `~/.dsh`
  - `profileDir`：`config.profileDir` → `profileContext.dir` / `profileContext.profileDir`
  - `pluginsDir`：`config.pluginsDir` → `<dshHome>/plugins`
  - `rootStatePath`：`config.rootStatePath` → `<dshHome>/dsh-body/body-state.json`
  - `updaterHome`：`config.updaterHome` → `<dshHome>/dsh-body-updater`

`apply` 的 `config` 还支持：`reconcileFn`（测试注入）、`hmr`、`now`、`logger`、
`preflightRunner`、`httpProbeTimeoutMs`。未显式提供 `reconcileFn` 时，按
`config.hmr` → `ctx.get('hmr')` → `ctx.inject(['hmr'], ...)` 动态绑定，再以
`hmr.runExclusive(() => hmr.reconcileProfile(ids))` 作为默认重载器。

## 构件暂存（staging）

### 目录结构与 manifest

默认暂存根：`<updaterHome>/staging/<bundleId>/`（`updaterHome` 默认
`<dshHome>/dsh-body-updater`）：

```
<updaterHome>/staging/<bundleId>/
├── bundle/                  # 候选构件文件副本（受管目录内容）
│   ├── package.json         # version 可被覆盖，含 dshBodyBuild.gitCommit
│   ├── .deployed-git-revision
│   └── ...
└── manifest.json
```

- `bundleId` 严格匹配 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/`，禁止路径穿越。
- 复制来源：源目录 `package.json` 的 `files` 白名单，外加 `package.json`、
  `openclaw.plugin.json`、`cordis.patch.yml`、`README.md`；若源 `package.json` 未声明
  `files` 数组，则按 npm 语义复制除下述排除项外的全部普通文件。
- 固定排除：`.git`、`node_modules`、`adapters`、`test`、`test-support`、`.beads`、
  `.tower`、任何 `body-state*.json`、旧 `.deployed-git-revision`、本地 DLC 链接
  （`body-modules-nsfw.json`、`organs/human-organs/sexual-response`）以及源目录中的
  所有符号链接（不跟随）。
- 写入 `bundle/package.json`：`packageVersion` 可覆盖 `version`；
  始终写入 `dshBodyBuild: { gitCommit }`（若来源目录可读 git 且未显式传
  `gitCommit`，尝试 `git rev-parse HEAD`）。
- 若存在 `gitCommit`，同时写入 `bundle/.deployed-git-revision`（一行提交号）。
- 先在 `<staging>/.stage-<bundleId>-XXXXXX` 组装，再整体 `renameSync` 到
  `<staging>/<bundleId>`，失败回滚旧目录。
- `manifest.json`：

```json
{
  "schemaVersion": 1,
  "bundleId": "v0.2.0-abc",
  "packageName": "dsh-body",
  "packageVersion": "0.2.0",
  "gitCommit": "abc123...",
  "createdAt": "2026-12-19T00:00:00.000Z",
  "fileCount": 435,
  "files": [{ "path": "index.js", "size": 1234, "sha256": "..." }]
}
```

`verifyStagedBundle(updaterHome, bundleId)` 重新读取 `manifest.json`，校验 schema、
bundleId、清单字段、路径安全、逐文件 `size` 与 `sha256`，并拒绝 bundle 中任何未登记
文件、符号链接或特殊文件。返回 `{ ok, manifest, bundleDir, error? }`
（失败时 `error` 为字符串，若 manifest 已解析则仍随 `manifest` 返回）。

`listStagedBundles(updaterHome)` 枚举 `staging/` 下所有合法 `bundleId` 目录并逐一校验，
返回按 `bundleId` 排序的 `{ bundleId, ...verifyResult }` 数组。

### CLI

```sh
node adapters/dsh-updater/bin/stage-bundle.mjs \
  --source /path/to/dsh-body-checkout \
  --dsh-home /home/node/.dsh \
  --bundle-id v0.2.0-abc123 \
  [--git-commit <sha>] [--package-version 0.2.0] \
  [--updater-home /custom/updater-home] [--json]
```

- 缺少 `--source` / `--bundle-id` 或参数错误：退出码 2。
- 暂存或校验失败：退出码 1；`--json` 时 stdout 输出 `{ "ok": false, "error": "..." }`。
- 成功：`--json` 输出 `stageBundle` 结果 JSON，否则输出人类可读摘要。

## 离线预检（preflight）

`runPreflight({ updaterHome, dshHome, pluginsDir, rootStatePath, bundleId, allowBackfill, hostCwd, timeoutMs })`
（也可直接传 `candidateDir` 供 `importBaseline` 使用）不修改任何正式存档、配置或已安装
插件文件：

1. 校验暂存构件（`verifyStagedBundle`）或在允许时直接使用调用方提供的候选目录。
2. 在 `mkdtempSync(join(tmpdir(), 'dsh-body-preflight-'))` 临时目录（`finally` 必清理）
   中复刻切换后的布局：
   - `<scratch>/plugins/dsh-body`：候选构件副本（排除旧 DLC 链接）。
   - 若实例 `<pluginsDir>/dsh-body-nsfw` 存在，或旧插件内存在
     `body-modules-nsfw.json` / `organs/human-organs/sexual-response` 链接：
     - 复制 DLC 的 `body-modules-nsfw.json` 与 `organs/` 到
       `<scratch>/plugins/dsh-body-nsfw`；
     - 建立相对软链：DLC 侧 `lib -> ../dsh-body/lib`、
       `json-safe.js -> ../dsh-body/json-safe.js`；主插件侧
       `body-modules-nsfw.json -> ../dsh-body-nsfw/body-modules-nsfw.json`、
       `organs/human-organs/sexual-response -> ../../../dsh-body-nsfw/organs/human-organs/sexual-response`。
     - 旧插件声明了 DLC 但 `<pluginsDir>/dsh-body-nsfw` 缺失、DLC 清单/器官目录缺失、
       或双向相对软链目标不匹配时，记录 `dlc-link-broken` blocker。
3. 解析身体列表（与 `multibody.js` 规则一致）：读取 `<dirname(rootStatePath)>/bodies.json`；
   不存在则视作单身体 `main`，使用 `rootStatePath`；存在但 JSON/结构非法直接以
   `invalid-bodies-config` 阻断。多身体按 `statePath`（相对路径以宿主 `cwd` 解析）、
   `default`、`nsfw` / `nsfwSexual` / `nsfwLactation`、`manifestPath` 解析并检查重复
   真实存档路径。
4. 启动 `node src/preflight-child.mjs <requestJsonPath>`，子进程内：
   - 动态 `import()` 候选副本的 `index.js`、`gateway.js`、`gateway/checkpoint.js`、
     `gateway/config.js`、`gateway/runner.js`、`gateway/operations.js`、
     `gateway/migration.js`、`gateway/runtime.js`、`lib/body-files.js`；任何语法错误或
     顶层导入抛错立即记为 `candidate-import-failed`。
   - 逐体把正式 `body-state.json` 复制到 `<scratch>/states/<bodyId>/body-state.json`
     （原档全程只读；缺失写 `body-state-missing` warning），用候选
     `createCheckpointStore().load()` 验证存档可读与 schema 兼容。
   - 解析实际加载的模块与参数文件：v3 存档从 `bodyDefinition` 经候选
     `restoreBodyManifest`（模块执行期由 `createParameterFileReference` 建立参数引用）；
     旧存档从对应 `manifestPath` / 默认 `body-modules.json` 解析。逐个核对脚本与启动
     脚本文件存在性，缺失报 `missing-module-script` 或 DLC 路径 `dlc-link-broken`。
   - 启动临时 Worker（`createBodyRunner`，`captureParameterFiles: true`）执行
     `describe` 与 `captureParameters`，调用候选 `createFieldRegistry(modules)`；v3 对
     `bodyDefinition.moduleIds` 做有序比对，不一致报 `module-ids-mismatch`。
   - 参数冻结核对（仅 v3 存档）：
     - 整份 `fileRef` 在 `bodyDefinition.parameterFiles` 中缺失 → `missing-parameter-file`
       blocker（不能仅靠键值补缺）。
     - 参数 `id` 在 `savedParameterFiles[fileRef]` 中缺失，且候选磁盘默认
       `value === null` 或 `status === 'unset'` → `missing-unset-parameter` blocker（绝不猜值、
       绝不用 0 冒充）。
     - 参数 `id` 缺失且磁盘默认非 `null` → 列入
       `backfillableMissingKeys: [{ fileRef, id, defaultValue, status, unit }]`，并汇总
       `backfillPatch: { [fileRef]: { [id]: defaultValue } }`。
     - `allowBackfill === false` 且存在可补缺项 → `missing-frozen-parameters` blocker，
       报告返回完整缺项清单。
     - `allowBackfill === true` 且存在可补缺项 → 在 scratch 副本上执行受控补缺：只向
       `bodyDefinition.parameterFiles[fileRef]` 写入缺失键，逐键断言所有原有冻结键值与
       `bodyDefinition.parameters` 个体覆盖以及 `bodyDefinition` 其余字段原样保留，临时文件
       + rename 落盘副本并重新 `load()`（绝不使用 `refreshParameters` 全量重采）。
     - 统计并返回 `savedFrozenKeyCount`、`afterBackfillFrozenKeyCount`、`overrideCount`，
       并调用候选 `preflightFrozenCompatibility` 检查版本迁移兼容性
       （`frozenCompatibility`）。
   - 在途/排队动作核对：遍历 `pendingActionIds` 与 `activeBatch?.actionIds` 中所有
     `queued` 动作，对照候选 `describe` 产出的动作处理器与 `nsfwSexual` / `nsfwLactation`
     开关；若动作在新版将因 `no-handler`（含 NSFW 模块未装载）失去处理器，记录
     `pending-action-loses-handler` blocker；类别开关关闭导致取消记 warning
     `pending-action-gated`。
   - 隔离副本试载：在无结构/冻结 blocker 时用候选 `startBodyRuntime`（`autoTick: false`，
     不绑定 HTTP 端口）启动 scratch 副本身体并等待 `ready`，检查 `fatal`；随后立即
     `await runtime.stop()`。失败记 `trial-boot-fatal` / `trial-boot-failed`。

预检报告结构：

```json
{
  "ok": true,
  "blockers": [],
  "warnings": [],
  "candidateBuildInfo": { "packageName": "dsh-body", "packageVersion": "0.2.0", "gitCommit": "..." },
  "bodies": [{
    "bodyId": "main",
    "statePath": "/.../body-state.json",
    "manifestPath": "/.../body-modules.json",
    "active": true,
    "ok": true,
    "checkpointVersion": 3,
    "assemblyKind": "v3-checkpoint",
    "moduleIds": ["..."],
    "savedFrozenKeyCount": 113,
    "afterBackfillFrozenKeyCount": 113,
    "overrideCount": 0,
    "backfillableMissingKeys": [],
    "backfillPatch": {},
    "pendingActionsCount": 0,
    "activeBatchActionIds": [],
    "frozenCompatibility": { "ok": true, "blockers": [], "warnings": [], "requiredMigrations": [], "versionDiffs": [] },
    "trialBoot": { "ok": true, "health": { "...": "..." } },
    "blockers": [],
    "warnings": []
  }]
}
```

### 常见 blocker code

| code | 含义 |
| --- | --- |
| `candidate-import-failed` | 候选入口/网关模块语法错误或顶层导入失败 |
| `invalid-staged-bundle` | 暂存构件缺失或 manifest/摘要校验失败 |
| `invalid-bodies-config` | `bodies.json` JSON/结构/重复 statePath 非法 |
| `checkpoint-load-failed` | 候选 checkpoint 无法读取或校验 |
| `missing-module-script` | 被引用的模块或启动脚本文件缺失 |
| `dlc-link-broken` | DLC 清单/目录/双向相对软链缺失或目标错误 |
| `manifest-load-failed` | 旧版 manifest 缺失或非法 |
| `module-describe-failed` / `field-registry-failed` | 候选模块 describe 或字段注册失败 |
| `module-ids-mismatch` | v3 已保存模块顺序与候选实际加载不一致 |
| `parameter-file-load-failed` | 候选磁盘参数文件无法读取 |
| `missing-parameter-file` | 存档缺少候选已挂载的整份参数文件条目 |
| `missing-unset-parameter` | 存档缺少候选 `value: null` / `status: 'unset'` 参数（禁止猜测） |
| `missing-frozen-parameters` | 存在可补缺的非 null 默认参数但未授权 `allowBackfill` |
| `pending-action-loses-handler` | 排队/在途动作在新版失去处理器（`no-handler`） |
| `trial-boot-fatal` / `trial-boot-failed` | 候选隔离试载出现 fatal 或启动异常 |

## 协调者与更新事务

### 与 worker-core 的进程内契约（零 import）

`src/coordinator.js` 通过两个全局符号与主插件 `dsh-body` 通信，不导入其任何模块：

- `Symbol.for('dsh-body.updateGate')` → `globalThis[UPDATE_GATE_KEY]`：
  `{ frozen: boolean, opId?, reason?, sinceMs? }`。新启动的 `dsh-body` 读取
  `frozen === true` 以冻结态启动，直到协调者验证完成后放行。
- `Symbol.for('dsh-body.runtimeProbes')` → `Map<string, RuntimeProbe>`，按规范化
  `rootStatePath`（父目录 `realpath` + 文件名）索引。`RuntimeProbe` 提供：
  `generationId`、`buildInfo`、`isWriteFrozen()`、`freezeWrites(reason)`、
  `unfreezeWrites()`、`prepareForPluginSwap()`、`getStatus()`；`getStatus()` 返回
  `{ generationId, bootedAtMs, writeFrozen, writeFreezeReason, buildInfo, configuredBodyIds,
  bootFailures, bodies }`。

`findRuntimeProbe(rootStatePath)` 支持按规范化路径、绝对路径、`realpath` 键查找，并处理
Map 只有单一实例且其 `rootStatePath` 匹配的情况。

### 持久状态

`<updaterHome>/state.json`（临时文件 + `rename` 原子写）：

```json
{
  "schemaVersion": 1,
  "activeTransaction": null,
  "lastReload": null,
  "operations": {}
}
```

- `activeTransaction`：当前/崩溃遗留事务阶段（`preflight`、`preflight-passed`、
  `freezing`、`writes-frozen`、`stopping`、`backup`、`rechecking`、`backfilling`、
  `backfilled`、`staging-plugin`、`swapping`、`swapped`、`reloading`、`released` 等）。
- `lastReload`：最近一次事务结果（`outcome`: `succeeded` / `rejected` /
  `rolled-back` / `aborted-by-crash`）。
- `operations`：按 `opId` 幂等缓存最近 50 条操作结果。

### `recoverInterruptedState()`

插件 `apply` 启动时调用（幂等，可重复调用）。重新读取 `state.json`，清
`globalThis[UPDATE_GATE_KEY]`；若存在 `activeTransaction`：

- 查找事务记录的旧插件备份（`pluginPrevPath`、`prevTemp`、
  `<backups>/<opId>/plugin-prev`、`plugin-old`、`<pluginsDir>/.dsh-body.prev-<opId>`）；
- 若 `<pluginsDir>/dsh-body` 缺失且找到备份目录，则 `renameSync` 恢复并刷新 mtime；
- 若 `archives/index.json` 存在，原子恢复已备份的 `bodies.json` 与全部身体存档；
- 清理 `<pluginsDir>/.dsh-body.staged-<opId>`；
- 将事务标记为 `aborted-by-crash`，写入 `lastReload` 与 `operations[opId]`，清除
  `activeTransaction` 并持久化。

### `getStatus()`

- `hostPid`：`process.pid`
- `running`：从当前 `RuntimeProbe` 读取**已加载代码**的实证：`loaded`、`buildInfo`、
  `generationId`、`bootedAtMs`、`writeFrozen`、`writeFreezeReason`、`bodies`、
  `bootFailures`；无 probe 时 `{ loaded: false }`。
- `installed`：单独读取磁盘 `<pluginsDir>/dsh-body/package.json` 与
  `.deployed-git-revision` 得到的**安装版本** `installedBuildInfo`（同时暴露
  `buildInfo`）、目录形态 `form` / `kind` / `installForm`
  （`managed-directory` / `symlink` / `missing` / `other`）、`symlinkTarget`、
  `sharedInstall` 与 `dlc` 链接状态（`present`、`manifest`、`sexualResponse`、`lib`、
  `jsonSafe`、`linksValid` / `valid` / `broken`）。
- `stagedBundles`：`listStagedBundles(updaterHome)`。
- `activeTransaction`、`lastReload`、`updateGate`。

### `runPreflight({ bundleId, allowBackfill = false })`

校验暂存构件并对当前实例运行上述离线子进程预检，返回完整报告；不修改运行态或正式文件。
测试可通过构造参数 `preflightRunner` 替换实际子进程执行。

### `importBaseline({ opId })`

针对存量符号链接安装的显式一次性受控导入：

- 仅当 `<pluginsDir>/dsh-body` 是指向有效目录的符号链接时执行，否则拒绝
  （`not-symlink-install` / `symlink-target-missing`）；原件保留不动。
- 将符号链接指向的外部目录内容物化到临时受管目录
  `<pluginsDir>/.dsh-body.import-<opId>`（排除 `.git` 与旧 DLC 链接），读取基线
  `packageInfo`，重建 DLC 相对软链并校验。
- 对物化目录执行候选离线预检；失败则删除临时目录并返回 `rejected: preflight-failed`，
  符号链接与外部原件不动。物化/重建 DLC 链接阶段失败同样清理临时目录并返回 `rejected`，
  不触碰现有符号链接。
- 若存在完整运行的探针（具备 freeze/unfreeze/prepare 能力）和 `reconcileFn`：设置
  `UPDATE_GATE_KEY.frozen = true`，冻结并停止旧版（`prepareForPluginSwap()`）；随后
  `renameSync` 移走旧符号链接到 `<updaterHome>/backups/<opId>/plugin-prev`，把受管真实
  目录原子移入 `<pluginsDir>/dsh-body`，刷新 mtime，调用 `reconcileFn(['dsh-body'])`
  重载。
- 校验新探针 `generationId` 变化、`buildInfo` 等于基线、`bootFailures` 为空、所有
  `active` 身体就绪；通过后释放 gate 并 `unfreezeWrites()`，返回
  `outcome: 'succeeded'`, `kind: 'import-baseline'`, `installedForm: 'managed-directory'`。
- 换链后重载/验证失败：停止新探针（若已启动）、把失败的新目录移入
  `<backups>/<opId>/plugin-failed`、恢复旧符号链接、重新 `reconcileFn` 并验证旧版
  基线 `buildInfo`/零启动失败，释放 gate/unfreeze，返回 `outcome: 'rolled-back'`。

### `runUpdate({ opId, bundleId, allowBackfill = false, importBaseline = false })`

`opId` 为幂等键（`runUpdate` 与 `importBaseline` 共享）：
- 同一 `opId` 正在执行时复用同一 Promise；已在 `operations[opId]` 完成时直接返回缓存结果，
  不重复执行。
- 其他 `opId` 事务在途时返回 `{ ok:false, outcome:'rejected', statusCode:409,
  reason:'update-in-progress', error:{ code:'update-in-progress', ... } }`。
- 常规 `runUpdate` 遇到符号链接安装或受管目录内的非 DLC 共享软链，返回
  `rejected: shared-or-symlink-install`，不改动任何文件（提示改用 `--import-baseline`）。仅 `importBaseline: true`（或
  显式调用 `importBaseline`）时允许以新受管目录替换符号链接，外部原件保留。

事务严格按以下步骤执行：

1. **运行中离线预检**：校验暂存构件 → 检查安装形态 → 运行
   `runPreflight({ bundleId, allowBackfill })`。若 `!preflight.ok`，写
   `lastReload`（`outcome:'rejected'`，含 `blockers` 与缺键清单
   `backfillableMissingKeys`）并返回；旧版全程不停机、不拦写。
2. **全入口拦写与自验**：设置 `globalThis[UPDATE_GATE_KEY] = { frozen: true, opId,
   reason: 'Updating dsh-body plugin', sinceMs }`，调用 `probe.freezeWrites(reason)` 并
   确认 `probe.isWriteFrozen()`。对带 HTTP `port` 的运行中 active 身体执行
   `POST /actions` 探测写（`{}`，JSON）：必须收到 `503` 且响应含
   `DSH_WRITE_FROZEN`，同时 `/health` 前后 `pendingActions` 未变化且 probe 处于冻结态，
   否则释放 gate/unfreeze 并拒绝（`write-freeze-verification-failed`）。
3. **停旧并等待收尾**：`await probe.prepareForPluginSwap()`，完整停止旧 Worker、HTTP
   监听与 `.owner-lock` 写锁。
4. **一致备份、停写后再验、受控补缺落盘与同路径原子切换**：
   - 将 `bodies.json`（若存在）与所有身体正式 `body-state.json` 复制到
     `<updaterHome>/backups/<opId>/archives/`，逐文件记录 `originalPath`、`backupFile`、
     `sha256`、`size` 并写 `archives/index.json`。
   - 对停写后的正式存档**再跑一次** `runPreflight({ bundleId, allowBackfill })`（防拦写
     前最后一刻竞态）。若不通过，立即 `reconcileFn(['dsh-body'])` 重启旧版、解除 gate、
     放行旧版并返回 `rejected: post-stop-preflight-failed`（代码与存档都未改动）。
   - 若 `allowBackfill === true` 且再验报告含非空 `backfillPatch`：仅将缺失的默认非 null
     参数写入对应身体正式存档的 `bodyDefinition.parameterFiles`，逐键断言原有全部冻结
     键值与 `bodyDefinition.parameters` 个体覆盖及其余 `bodyDefinition` 字段原样保留，
     临时文件 + rename 原子替换。
   - 在 `<pluginsDir>/.dsh-body.staged-<opId>` 准备新受管目录：复制已校验的 `bundle/`，
     若实例存在 DLC 则校验/重建主插件 DLC 相对软链与 DLC 侧 `lib`/`json-safe.js` 相对
     软链，并对新目录递归刷新 mtime（保证 `dsh-hmr` 按 `ino:size:mtimeMs` 识别）。
   - 持久化 `phase: 'swapping'`；两步 `renameSync`：`<pluginsDir>/dsh-body` →
     `<pluginsDir>/.dsh-body.prev-<opId>`（随后尽量归档到
     `<backups>/<opId>/plugin-prev`，跨文件系统时保留同目录 `.dsh-body.prev-<opId>`），
     再把 `.dsh-body.staged-<opId>` → `<pluginsDir>/dsh-body`。`realpath` 保持
     `<pluginsDir>/dsh-body`，不触发 `package-moved`。
5. **触发仅重载 `dsh-body`、实证与放行**：调用 `await reconcileFn(['dsh-body'])`
   （默认 `hmr.runExclusive(() => hmr.reconcileProfile(['dsh-body']))`），在 gate 仍冻结
   时严格核查：
   - 无 `restartReason`、无 `pending` 待重启模块；
   - 新 `RuntimeProbe` 已上线且 `generationId` 改变；
   - 新探针的已加载 `buildInfo` 与目标 `{ packageName, packageVersion, gitCommit }` 一致；
   - `bootFailures.length === 0`，所有 `active: true` 身体 `ready === true`、
     `fatalFailure === null`，更新前存在的身体仍全部在探针中；
   - 记录更新前后逐体 `{ checkpointVersion, assemblyKind, moduleIds, simulatedSeconds,
     pendingActionIds }` 对照（`beforeBodies` / `afterBodies` / `bodyComparisons`）。
   全部通过后先把事务推进为 `phase: 'released'` 并持久化，再设
   `globalThis[UPDATE_GATE_KEY] = { frozen: false }`，调用
   `await newProbe.unfreezeWrites()` 放行读写与自动节拍，最后写入
   `lastReload`（`outcome: 'succeeded'`）与 `operations[opId]`。
6. **失败自动整体回退**：Step 4b 之后任一校验失败（候选语法/import 失败、reconcile 抛错、
   `restart-required`、待重启模块、探针缺失或 generation 未变、运行 `buildInfo` 不符、
   任一身体启动失败/未就绪、bodies 缺失等），此时外部写入从未放行：
   - 若已有新探针启动，先 `await activeProbe.prepareForPluginSwap()` 停净；
   - 从 `<backups>/<opId>/archives/` 原子恢复一致的 `bodies.json` 与全部身体存档
     （已执行的受控补缺一并回退）；
   - 将失败的新 `<pluginsDir>/dsh-body` 移至 `<backups>/<opId>/plugin-failed`，把原旧版
     目录原子 `renameSync` 回 `<pluginsDir>/dsh-body` 并刷新 mtime；
   - 调用 `await reconcileFn(['dsh-body'])` 重载旧版，验证 `restoredProbe` 上线、
     `buildInfo` 等于 `fromBuildInfo` 且 `bootFailures.length === 0`；
   - 设 `globalThis[UPDATE_GATE_KEY] = { frozen: false }` 并
     `await restoredProbe.unfreezeWrites()`；
   - 将失败原因、阶段与回退验证结果写入 `lastReload`（`outcome: 'rolled-back'`；
     回退自身未完全通过时带 `status: 'rollback-failed'` 与 `rollback.errors`）及
     `operations[opId]`。

## 独立 owner-only RPC

通道名称：`/dsh-body-updater`（`RPC_CHANNEL`）。

### 传输与认证

`index.js` 在 `ctx.inject(['connection', 'webServer'], webCtx => ...)` 中注册：

1. 若 `webServer.register` 与 `connection.admit` 可用，注册前缀处理器
   `webServer.register({ kind: 'prefix', path: '/dsh-body-updater', handler })`。
   每个请求先经 `connection.admit(req)`：
   - 返回 `{ rejection }` 时原样响应拒绝状态（401 文本 `unauthorized`，其它
     `forbidden`）；
   - 仅当 `peer?.principal?.kind === 'owner'` 时允许访问，否则返回协议错误
     `dsh-body-updater/forbidden`。
2. 否则回退到 `connection.rpc.handle('/dsh-body-updater', handler)`（便于宿主旧版/
   单测 mock），回调签名 `(endpoint, payload, signal, peer)`，直接返回
   ConnectionRpcHandlerResult；非 owner 同样返回 `dsh-body-updater/forbidden`。
3. 通过 `webCtx.effect`（或 `ctx.effect`）注册注销清理。

### HTTP 协议与消息封装

- `POST /dsh-body-updater/<endpoint>`，`Content-Type: application/json`。
- 其它方法/路径：`404 not found`；非 JSON content-type：`415`；非法 JSON：`400`。
- 请求体必须为标准 RPC 封装：

```json
{
  "type": "client-request",
  "rpcId": "req-123",
  "method": "status",
  "payload": {}
}
```

- 响应体为：

```json
{
  "type": "server-response",
  "rpcId": "req-123",
  "result": { "ok": true, "value": { } }
}
```

- `method` 必须与路径中的 `endpoint` 一致，否则返回
  `result: { ok:false, error:{ code:'dsh-body-updater/bad-request', ... } }`；
  封装非法时 `rpcId` 回落为 `"invalid-request"`。
- `ConnectionRpcHandlerResult` 约定（与 `gateway/view-service.js` 相同）：
  - 成功：`{ "ok": true, "value": <endpoint result> }`
  - 协议/执行错误：`{ "ok": false, "error": { "code": "...", "message": "...", "details": {} } }`

> 注意：`preflight`、`update`、`importBaseline` 的业务结果本身也带 `ok` 字段。
> 传输层 `result.ok` 表示 RPC 本身是否成功执行；业务拒绝/回退结果仍作为
> `result.value` 返回，调用方读取 `value.ok` / `value.outcome` / `value.blockers` /
> `value.rollback`。

### 端点定义

| endpoint | payload | 成功时 `result.value` |
| --- | --- | --- |
| `status` | `{}` | `coordinator.getStatus()` 结果（`hostPid`、`running`、`installed`、`stagedBundles`、`activeTransaction`、`lastReload`、`updateGate`） |
| `preflight` | `{ bundleId, allowBackfill?: boolean }` | 预检报告（`ok`、`blockers`、`warnings`、`candidateBuildInfo`、`bodies` 等） |
| `update` | `{ opId, bundleId, allowBackfill?: boolean, importBaseline?: boolean }` | `runUpdate` 结果（`ok`、`outcome`: `succeeded` / `rejected` / `rolled-back`、`reason`、`blockers`、`preflight`/`recheck`、`bodyComparisons`、`rollback` 等；并发冲突含 `statusCode: 409` 与 `error.code: 'update-in-progress'`） |
| `importBaseline` | `{ opId }` | `importBaseline` 结果（`ok`、`outcome`、`kind: 'import-baseline'`、`installedForm`、`rollback` 等） |

只有 `allowBackfill === true` / `importBaseline === true` 才视为开启，其他值按 `false` 处理。
`payload` 必须为 JSON 对象（或省略/null）。

### RPC 错误码

| code | 触发 |
| --- | --- |
| `dsh-body-updater/forbidden` | `peer.principal.kind !== 'owner'` |
| `dsh-body-updater/unknown-endpoint` | 非法端点名 |
| `dsh-body-updater/bad-request` | 非法封装、method 与 endpoint 不一致、payload 非对象 |
| `dsh-body-updater/internal-error` | 协调者方法未捕获抛错（或带非预定 `error.code`） |

业务拒绝另见结果中的 `reason`：`preflight-failed`、`post-stop-preflight-failed`、
`write-freeze-failed`、`write-freeze-verification-failed`、`prepare-for-swap-failed`、
`shared-or-symlink-install`、`invalid-staged-bundle`、`invalid-bundle-id`、
`invalid-op-id`、`update-in-progress`、`not-symlink-install`、`symlink-target-missing`、
`backfill-failed`、`dlc-link-broken`、`invalid-bodies-config` 等。

### 程序化调用示例

```js
// connection.rpc.handle 回调
const result = await handler('update', { opId: 'upd-1', bundleId: 'v0.2.0', allowBackfill: true }, signal, peer);
// result === { ok: true, value: { ok: true, outcome: 'succeeded', ... } }
```

## 隔离容器端到端验收

在仓库根目录执行（手工显式入口，不入根 `npm test`；无外网、不触碰现网正式容器与宿主机存档/凭据）：

```sh
bash adapters/dsh-updater/verify/run-e2e.sh
```

- 优先使用本机已有隔离镜像 `ghcr.io/runzhliu/deepseek-harness:0.2.2-rc.5-r1`（缺失时回退 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`），按 `docker run --rm -i --pull=never --network none --cap-drop ALL --security-opt no-new-privileges --user 1000:1000` 运行。
- 白名单打包根包 `package.json files` 运行时与 `adapters/`，经 stdin 传入容器；容器内以全新临时 `HOME`/`DSH_HOME` 运行 `verify/e2e-driver.mjs`，实测 E01~E11：真实 DSH profile 装配与多身体 + DLC 基线播种；真实 `dsh web --no-open` 启动、鉴权门禁与 `/dsh-body` 200 修复验证；`dsh body plugin status` 基线与零凭据落盘；离线预检拦截缺失冻结参数与拒绝新增 `unset` 参数；拦写门禁 HTTP `503` `DSH_WRITE_FROZEN` 直连 HTTP/管理面验证；跨 60 秒边界、待处理动作、绑定、覆盖与 DLC 软链热重载（v1 → v2 `--allow-backfill`）；`opId` 幂等重放；候选语法/模块损坏在离线预检拦截；切换后激活期失败自动整体回退且不覆盖后续新写入；外部软链安装保护与显式 `import-baseline`。
- 结果以分隔符 JSON 回传宿主机汇总；E01~E11 全部 `pass` 才退出码 `0`。`E2E_KEEP=1` 可保留本次 `/tmp/dsh-body/dsh-updater-e2e.XXXXXX` 供排查，否则退出即清理；原始 web 日志只留容器内并清理。

## 已实现 / 已验证 / 仍待验收

- **已实现**：本目录全部模块与 CLI；与 worker-core 全局符号契约、owner-only RPC、
  隔离预检、受控补缺、事务化切换与回退、崩溃恢复、`importBaseline`。
- **已验证（本地合成自测）**：`node --check` 全部模块通过；使用隔离临时目录 + 真实
  `dsh-body` 候选构件 + 合成 v3 存档/假探针/本地回环 HTTP 服务器验证了暂存/篡改检测/CLI、
  预检的补缺/`unset`/缺文件/缺脚本/pending handler/bodies.json 多体/DLC 缺失与错误链接/
  语法错误、协调者的拒绝零中断、真实预检+HTTP 503 拦写自验、成功切换、`restart-required`/
  build 不符/身体启动失败回退、409 互斥与同 `opId` 幂等、符号链接拒绝与 `importBaseline`
  物化、DLC 相对链接重建、Step4b 再验失败重启旧版、受控补缺落盘与覆盖保留、崩溃恢复，
  以及 RPC 派发/HTTP handler/插件 `apply` 注册路径。
- **已验证（本机无外网隔离容器 `ghcr.io/runzhliu/deepseek-harness:0.2.2-rc.5-r1`）**：
  执行 `bash adapters/dsh-updater/verify/run-e2e.sh` 实测 E01~E11 全部通过（真实 DSH 宿主
  `hmr.reconcileProfile` 仅重载 `dsh-body`、运行中版本实证、全入口拦写 HTTP `503`
  `DSH_WRITE_FROZEN`、跨 60 秒结算边界热重载、拒绝 `unset`/缺冻结键、候选损坏离线拦截、
  激活期失败自动整体回退且不覆盖后续写入、`opId` 幂等、外部软链保护与 `import-baseline`）。
  本次实测仅在本机隔离容器进行，**未触碰现网正式容器**。
- **尚未验证 / 边界**：宿主进程崩溃重启后的崩溃恢复未在隔离容器实测（仅本地合成单测覆盖）；
  现网正式容器未执行；镜像或宿主版本变化后须重新按隔离入口验证。
