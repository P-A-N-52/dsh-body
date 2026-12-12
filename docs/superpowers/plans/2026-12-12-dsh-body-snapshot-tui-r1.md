# dsh body 快照 TUI R1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 DSH 原生 `dsh body`（独立 body profile）内交付只读终端身体管理界面：选实例 → 选身体 → 内置/自定义页面、数据浏览器与交互式编辑；非交互与 `--json` 共用同一求值管道，全部数据来自本机存档快照纯读，不走 RPC。
**Architecture:** 同仓两个可选目录：`adapters/body-console/`（宿主无关通用层：定位、checkpoint 纯读、投影、渲染、页面存储、终端/TUI/编辑器）；`adapters/dsh-cli/`（DSH 适配层：实例注册表、原生 argv 入口、bundle 打包面），单向依赖 body-console。body-console 可单向相对 import 仓内宿主无关纯函数（`gateway/checkpoint.js` 纯读、`multibody.js` 的 `readBodiesConfig`、`ui/core/catalog.js` 标签字典），不复制代码；core 永不 import adapters，根包发布面不收编。仓内既有文件本计划零改动。
**Tech Stack:** Node ≥ 22.18，纯 ESM，零新增第三方依赖，`node:test` 自包含单测；真实联调只经 `adapters/dsh-cli/verify/` 手动入口在隔离容器进行。
**Spec:** [`../specs/2026-12-12-dsh-body-cli-design.md`](../specs/2026-12-12-dsh-body-cli-design.md)，**以批准版本 `d4b41672f1f887e0748b411a00faa94067851b12` 为准**——该设计未合入 main，主线同名文件仍是更早的 RPC 版草案，执行者先用 `git show d4b41672f1f887e0748b411a00faa94067851b12:docs/superpowers/specs/2026-12-12-dsh-body-cli-design.md` 通读批准版。R2 插件更新、R3 管理动作不纳入本计划。

## Global Constraints

- 纯 Node ≥ 22.18 ESM、零新增第三方依赖；`adapters/` 源码用 `.js`（根 `package.json` 已 `type: module`），测试用 `.mjs` 放各目录 `test/` 下，由根 `npm test`（`node --test`）递归收集，必须自包含：仅用 Node 内建、`os.tmpdir()` 下 mkdtemp 临时目录与合成存档。
- R1 只读：不连 RPC、不需要 owner 凭据/令牌、不要求实例运行、不联网；CLI 唯一写入对象是 `~/.config/dsh-body-cli/`（`instances.json` 与 `pages/`，目录 `0700`、文件 `0600`），绝不写/删/改被管实例、存档、`bodies.json`、配置或参数文件。
- 不启动 Gateway、不执行任何器官脚本；读档复用 `createCheckpointStore({ statePath }).load()`（`gateway/checkpoint.js:434-454`），**不传 `legacyStatePath`**，不写回、不建档；v1 存档仅内存迁移。
- `active` 只如实显示为「启停开关」；界面不得出现在线/离线/版本/心跳推断；动作与通知只呈现落盘在册内容（非完整历史）；各身体分别标注存档 mtime 与仿真进度。
- 参数规则：`list instances` 不接实例参数；`list bodies` 只接 `--instance`；其余身体级命令 `--instance` 与 `--body` 同时显式指定；唯一实例/身体的省略直达只在 TUI 发生，跨实例无静默回退。
- 退出码钉死：用法/目标参数错误 2（含裸命令非 TTY 不挂起）、读档失败（缺失/权限/损坏/版本过新）3、配置错误（注册表/页面配置非法）4、Ctrl+C 干净退出 130，其余内部错误 1。
- 终端安全：所有输出文本（配置、存档快照值、标签字典、用户输入）先过滤 CSI/OSC 等控制序列再写终端；配置与存档只作数据，任何字段不产生代码执行；退出路径必须恢复终端 raw 模式与光标状态。
- 反向验收（任务 10 硬门，每期必查）：core 零 `adapters/` import；`tools/sync-openclaw-plugin.mjs` 的 `RUNTIME_FILES` 白名单不新增；根 `package.json` `files[]`/`exports` 不收编 adapters；根包与适配器运行时依赖为空；`npm pack` 根包产物不含 `adapters/`。

## Review Focus

- 写侧临时文件 + rename 原子替换的窗口期读到变动中的存档：应核对读取前后文件版本、重试一次、仍不一致标「未知」，不得混用两半内容 → 任务 1 `consistency` 断言。
- 存档 sensations 文本或页面标题混入 CSI/OSC 控制序列：渲染输出必须剥离而非直写终端 → 任务 4 `stripControlSequences` 与任务 7 帧输出断言。
- 保存瞬间另一终端或手工外部改动同一 `pages/<id>.json`：写互斥内复核版本不一致必须拒绝覆盖并保留草稿 → 任务 5 `conflict` 与任务 8 保存断言。
- stdin EOF 与 raw 模式下的 Ctrl+C 字节：EOF 取消退出、不自动写入；Ctrl+C 是「请求退出」，脏草稿须先明示选择 → 任务 7 EOF/Ctrl+C 断言。
- 显式 `statePath` 相对值按宿主进程 cwd 解析的歧义：未登记 `hostCwd` 而遇相对路径必须报登记错误，不得以终端 cwd 猜测 → 任务 2 解析断言。

## 文件职责

`adapters/body-console/`（宿主无关通用层，`test/*.test.mjs` 为各自单测）：`src/snapshot-read.js` 单路读档与一致性核对；`src/locate.js` 实例定位与路径映射裁决；`src/pointer.js` RFC 6901 解析求值；`src/projection.js` 页面模型校验、三态求值、内置页定义；`src/renderers.js` 内置渲染器与注册表；`src/page-render.js` 求值结果 → 文本行；`src/text-safe.js` 控制序列过滤与显示宽度；`src/page-store.js` `pages/` 原子读写与冲突复核；`src/terminal.js` raw 模式、键输入解析、帧输出；`src/app.js` TUI 导航状态机；`src/editor.js` 页面编辑草稿会话；`src/commands.js` argv 解析与命令分发。

`adapters/dsh-cli/`（DSH 适配层）：`src/registry.js` 实例注册表与私密目录权限；`index.js` 插件入口 `apply(ctx)` 与退出契约；`package.json` + `cordis.patch.yml` 原生 body profile bundle 打包面；`test/*.test.mjs` 单测；`verify/` 手动容器联调入口（不被 `npm test` 收集）。

## 任务依赖与并行边界
任务 1/2/3 互不依赖可并行；任务 4、5 只依赖任务 3 的接口（可并行）；任务 6 依赖 1–5 的 Produces 签名；任务 7 依赖 1/2/4/5 并经注入缝对接 6；任务 8 依赖 3/4/5，与 7 可并行；任务 9 依赖 6/7/8 的真实装配；任务 10 最后。接入点：`adapters/dsh-cli/index.js` 是唯一把 registry、`startTui`、`runCommand` 接线成品的位置；页面配置的验证/预览/`--json` 全走同一管道，不存在第二套逻辑。

---
### Task 1: 单路读档 snapshot-read

**Files:**
- Create: `adapters/body-console/src/snapshot-read.js`
- Test: `adapters/body-console/test/snapshot-read.test.mjs`

**Interfaces:**
- Consumes: `createCheckpointStore`（`../../../gateway/checkpoint.js`，只 import 不修改；import-time 无副作用、缺失返回 null 已核实）。
- Produces: `readBodySnapshot(statePath, { load } = {})` 同步返回 `{ ok, checkpoint?, consistency: 'verified'|'unknown'|'failed', mtimeMs?, sizeBytes?, error?: { kind: 'missing'|'permission'|'corrupt'|'version-too-new', message } }`；`load` 为测试注入点，默认 `() => createCheckpointStore({ statePath }).load()`。
- [ ] **步骤 1：写失败测试** `readBodySnapshot classifies errors and detects mid-read replacement`：
```js
const snap = readBodySnapshot(good);
assert.equal(snap.consistency + ':' + snap.checkpoint.schemaVersion, 'verified:3');
assert.equal(readBodySnapshot(v1seed).checkpoint.schemaVersion, 2);         // v1 仅内存迁移
assert.equal(readBodySnapshot(missing).error.kind, 'missing');
assert.equal(readBodySnapshot(chmod000).error.kind, 'permission');
assert.equal(readBodySnapshot(notJson).error.kind, 'corrupt');
assert.equal(readBodySnapshot(v99).error.kind, 'version-too-new');
// racingLoad 每次先覆写文件再委托真 load：重试后版本仍不一致 → unknown
assert.equal(readBodySnapshot(good, { load: racingLoad }).consistency, 'unknown');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/snapshot-read.test.mjs`；Expected: 失败（模块不存在）。
- [ ] **步骤 3：实现** `readBodySnapshot`：先 `statSync` 记录 mtimeMs+sizeBytes → 调 `load()` → 再 stat 复核；不一致重试一次，仍不一致 `consistency:'unknown'`、内容照常可用但如实标注；错误分类 ENOENT→missing、EACCES/EPERM→permission、message 以 `Invalid` 起→corrupt、以 `Unsupported` 起→version-too-new。不建档、不写回、不传 `legacyStatePath`。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): read-only snapshot loader with consistency check"`

### Task 2: 通用定位 locate

**Files:**
- Create: `adapters/body-console/src/locate.js`
- Test: `adapters/body-console/test/locate.test.mjs`

**Interfaces:**
- Consumes: `readBodiesConfig`（`../../../multibody.js`，已导出纯函数；**不 import `resolveBodySpecs`**——它用 `resolve()` 按进程 cwd 解析相对路径，与「按登记的 hostCwd 解析」语义冲突）。
- Produces: `listBodies(instance)` → `{ ok, bodies: [{ id, statePath /* 本机绝对路径 */ }], error? }`；`resolveTarget(instance, bodyId)` → `{ ok, statePath } | { ok: false, error: { kind, message } }`，`kind ∈ 'not-found'|'invalid-config'|'unmapped-host-path'|'escape'|'symlink-outside'|'duplicate-state-path'|'missing-host-cwd'`。`instance = { id, statePath, hostCwd?, pathMappings?: [{ hostPrefix, localDir }] }`。
- [ ] **步骤 1：写失败测试** `listBodies mirrors multibody rules and rejects ambiguous paths`（mkdtemp 搭目录树）：
```js
assert.deepEqual(listBodies(noBodiesFile).bodies.map(b => b.id), ['main']); // bodies.json 缺失 → main 继承根
assert.equal(listBodies(invalidBodiesJson).ok, false);                      // 非法 → 报错不回退
assert.equal(listBodies(valid).bodies.find(b => b.id === 'beta').statePath, join(root, 'bodies/beta/body-state.json'));
assert.equal(resolveTarget(relNoHostCwd, 'main').error.kind, 'missing-host-cwd');
assert.equal(resolveTarget(mapped, 'main').ok, true);                       // hostPrefix 命中映射 → localDir 内
assert.equal(resolveTarget(unmappedWithMappings, 'main').error.kind, 'unmapped-host-path');
assert.equal([resolveTarget(dotdotEscape, 'main').error.kind, resolveTarget(symlinkOut, 'main').error.kind, listBodies(sharedStatePath).error.kind].join(), 'escape,symlink-outside,duplicate-state-path');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/locate.test.mjs`；Expected: 失败（模块不存在）。
- [ ] **步骤 3：实现**：隐式 statePath 镜像 `multibody.js`（default 继承根、其余 `bodies/<id>/body-state.json`，按根所在目录）；显式绝对 statePath 属宿主侧路径。路径决策（policy，确定性）：所有路径先 `resolve` 规范化消除 `..` 与歧义；`pathMappings` 非空时宿主绝对路径必须命中某 `hostPrefix` 前缀并翻译进对应 `localDir`，结果越出该 `localDir` 或无覆盖 → `unmapped-host-path`/`escape`；`pathMappings` 为空（同机实例）直接使用本地路径。相对显式 statePath 必须先有 `hostCwd`，拼接规范化后越出 `hostCwd` → `escape`。realpath 复核（含不存在路径的最近存在祖先，镜像 `multibody.js` `statePathKey` 算法，本地实现不改仓内文件）越出授权根（决策速查 4）→ `symlink-outside`；重复 statePath 用同一 canonical key 比较拒绝。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): instance body location with path mapping policy"`

### Task 3: JSON Pointer 与投影求值

**Files:**
- Create: `adapters/body-console/src/pointer.js`、`adapters/body-console/src/projection.js`
- Test: `adapters/body-console/test/pointer.test.mjs`、`adapters/body-console/test/projection.test.mjs`

**Interfaces:**
- Consumes: 无（纯函数）。
- Produces: `parsePointer(str)` → `{ ok, segments? }`；`evaluatePointer(doc, segments)` → `{ found, value? }`；`validatePageConfig(obj)` → `{ ok, errors: [{ item, message }] }`（结构性校验：precision 非负整数、range 为 min<max 两数、unit/label/group 纯文本字符串、visible/order 类型、未知键不拒绝）；`evaluatePage(page, checkpoint)` → `{ items: [{ index, entry, status: 'found'|'missing'|'error', value?, error? }] }`；`BUILTIN_PAGES`（`overview`/`notifications`/`actions` 投影配置常量）、`RESERVED_PAGE_IDS`（含三者加 `browse`、`status`）。条目模型 `{ pointer, label?, renderer?, unit?, precision?, range?, visible?, order?, group? }`。
- [ ] **步骤 1：写失败测试** `pointer escapes, array indices and three-state evaluation`：
```js
assert.deepEqual(parsePointer('/snapshot/parts/a~1b/c~0d').segments, ['snapshot','parts','a/b','c~d']);
assert.equal(evaluatePointer(doc, parsePointer('/arr/0').segments).value, 'x');
assert.equal(evaluatePointer(doc, parsePointer('/v').segments).found, true);   // null 正常命中
assert.equal(evaluatePointer(doc, parsePointer('/nope').segments).found, false);
assert.equal(parsePointer('/bad~2escape').ok, false);
// evaluatePage：pointer 语法非法 → error；路径不在 → missing；严格区分
assert.equal(items.find(i => i.entry.pointer === '/bad~2').status, 'error');
assert.equal(items.find(i => i.entry.pointer === '/absent').status, 'missing');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/pointer.test.mjs adapters/body-console/test/projection.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：RFC 6901 完整语义——空串指全文、`/` 起首、`~` 后仅允许 0/1、数组段为十进制下标且越界即 missing、指向对象/数组整段投影。`BUILTIN_PAGES` 以投影条目表达：overview 含 `/active`、`/schemaVersion`、`/wallTimeMs`、`/snapshot/simulatedSeconds`、`/snapshot/parts`（tree）、`/boundSessionId`；notifications 用 `/notifications`（table）；actions 用 `/activeBatch`（raw）+ `/actions`（table）+ `/pendingActionIds`（list）。`visible:false` 条目照常求值输出（`--json` 保留），隐藏只是 TUI 渲染层行为（决策速查 3）。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): JSON pointer projection with three-state evaluation"`

### Task 4: 文本安全与渲染注册

**Files:**
- Create: `adapters/body-console/src/text-safe.js`、`adapters/body-console/src/renderers.js`、`adapters/body-console/src/page-render.js`
- Test: `adapters/body-console/test/renderers.test.mjs`

**Interfaces:**
- Consumes: `evaluatePage`（Task 3）。
- Produces: `stripControlSequences(text)`（剥离 ESC/CSI/OSC/C0-C1 控制字符）；`displayWidth(text)`（CJK/全角计 2）；`truncateToWidth(text, width)`；`createRendererRegistry()` → 新对象 `{ number, bar, badge, list, table, tree, raw }`，每渲染器签名 `(value, opts, width) => string[]`，`opts` 含 `{ label?, unit?, precision?, range? }`；`renderEvaluatedPage(evaluated, { registry, width, hideInvisible })` → `{ lines, errors: [{ item, message }] }`。
- [ ] **步骤 1：写失败测试** `renderers degrade deterministically and strip control sequences`：
```js
const reg = createRendererRegistry();
assert.deepEqual(reg.bar(50, { range: [0, 100] }, 20).length, 1);           // bar 按显式 range 归一化，与单位无关
assert.match(reg.number(3.456, { precision: 1, unit: 'mm' }, 40)[0], /3\.5\s*mm/);
assert.equal(stripControlSequences('a\x1b[31mb\x1b]8;;x\x07c'), 'abc');
// 扩展验收场景 2：注册表新增渲染器按名引用即生效，其余层零改动
reg.sparkline = (value) => [`spark:${JSON.stringify(value)}`];
assert.match(renderEvaluatedPage(evaSpark, { registry: reg, width: 40, hideInvisible: false }).lines.join('\n'), /^spark:/m);
// 渲染器名未知 → 该条目 raw 降级并附错误徽记，同页其余条目不受影响
const out = renderEvaluatedPage(eva, { registry: reg, width: 40, hideInvisible: true });
assert.match(out.lines.join('\n'), /翼疲劳/);
assert.equal(out.errors.length, 1);
// hideInvisible 隐藏 visible:false 条目；窄屏不横向溢出
assert.ok(out.lines.every(l => displayWidth(stripControlSequences(l)) <= 40));
// 同一份求值结果渲染两次逐字节一致（预览=成品同代码路径的单元级支点）
assert.deepEqual(renderEvaluatedPage(eva, args).lines, renderEvaluatedPage(eva, args).lines);
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/renderers.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：渲染器全部纯函数，不写终端。`bar` 宽度 = `width` 减标签后缀、最小 4 列；`table` 输入对象或对象数组，列宽按内容分配、超长 `truncateToWidth`；`tree` 递归展开对象/数组，宽度不足折叠为计数摘要；`raw` 为 `JSON.stringify(value, null, 2)` 截宽。`renderEvaluatedPage`：found 走渲染器、missing 渲染「未命中」、error 只渲染错误行不回退整份 raw；未知渲染器名 → 该值 raw 直显 + `errors` 记一条；所有文本行先过 `stripControlSequences`；`unit/precision/range` 只影响格式化不改值；分组排序按决策速查 3。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): renderer registry with deterministic degradation"`

### Task 5: 页面存储 page-store

**Files:**
- Create: `adapters/body-console/src/page-store.js`
- Test: `adapters/body-console/test/page-store.test.mjs`

**Interfaces:**
- Consumes: `validatePageConfig`、`BUILTIN_PAGES`、`RESERVED_PAGE_IDS`（Task 3）。
- Produces: `createPageStore(pagesDir)` → `{ listIds(), load(id), save(id, page, { baseVersion }), copyOf(id) }`；`load(id)` → `{ ok, page?, version?: { mtimeMs, sizeBytes }, error?: { kind: 'not-found'|'corrupt'|'invalid'|'reserved', message } }`；`save` → `{ ok, version? } | { ok: false, error: { kind: 'conflict'|'invalid'|'io', message } }`；`copyOf(id)` 返回内置或已存页的深拷贝草稿（不落盘）。
- [ ] **步骤 1：写失败测试** `page store writes atomically and refuses stale overwrites`：
```js
const store = createPageStore(dir);
const first = store.save('wing-care', page, { baseVersion: null });
assert.equal(first.ok, true);
writeFileSync(join(dir, 'wing-care.json'), JSON.stringify(externalPage)); // 外部改动
assert.equal(store.save('wing-care', myEdit, { baseVersion: first.version }).error.kind, 'conflict');
assert.equal(store.load('wing-care').page.title, externalPage.title);      // 过期版本不覆盖外部内容
assert.equal(store.save('overview', page, { baseVersion: null }).error.kind, 'invalid');   // 保留名
assert.equal(store.save('../evil', page, { baseVersion: null }).error.kind, 'invalid');    // 越界 id
assert.deepEqual(readdirSync(dir).filter(f => f.includes('.tmp')), []);    // 无残留临时文件
assert.equal((statSync(join(dir, 'wing-care.json')).mode & 0o777), 0o600);
assert.equal(store.load('overview').error.kind, 'reserved');               // 保留名冲突文件拒绝加载
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/page-store.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：文件名即 id，合法 id 限定 `[a-z0-9][a-z0-9-_]*`（拒绝路径分隔符、`..`、空串），保留名拒绝读写；写入走「写互斥内复核」：同进程按 id 串行化保存，保存前重 stat 比对 `baseVersion`，新建/另存要求目标不存在、复制/另存产生新 id；写临时文件（`wx` 排他）+ `rename` 原子替换，失败清理临时文件、原文件不动；落盘前 `validatePageConfig` 必须通过。配置错误三级定位（文件/页面/条目）写进 `error.message`。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): atomic page store with conflict protection"`

### Task 6: 命令面 commands

**Files:**
- Create: `adapters/body-console/src/commands.js`
- Test: `adapters/body-console/test/commands.test.mjs`

**Interfaces:**
- Consumes: `listBodies`/`resolveTarget`（Task 2）、`readBodySnapshot`（Task 1）、`evaluatePage`/`BUILTIN_PAGES`（Task 3）、`createRendererRegistry`/`renderEvaluatedPage`（Task 4）、`createPageStore`（Task 5）；`registry` 接口（Task 9 实现，此处注入）：`{ listInstances() -> [{id,statePath,hostCwd?,pathMappings?}], addInstance(entry), removeInstance(id) }`。
- Produces: `parseCommandArgv(argv)` → `{ command: 'interactive'|'add'|'remove'|'list-instances'|'list-bodies'|'page'|'browse', json, instanceId?, bodyId?, pageId?, addArgs?, error? }`（`status`/`overview`/`notifications`/`actions` 归一为 `page` + 内置 id）；`runCommand(cmd, deps)` → `{ exitCode, stdout, stderr, enterInteractive?: boolean }`，`deps = { registry, pageStore, isTTY: { stdin, stdout }, startTui? }`；退出码按全局约束。
- [ ] **步骤 1：写失败测试** `command surface shares one evaluation pipeline`（合成存档 + 内存 registry + 临时 pagesDir）：
```js
assert.equal(parseCommandArgv(['status','--instance','a','--body','main']).command, 'page');
// 缺 --body → 参数错误 2；读档失败 → 3；页面配置非法 → 4；跨实例不回退
assert.equal([cmdMissingBody, cmdMissingFile, cmdCorruptPage].map(c => runCommand(c, deps).exitCode).join(), '2,3,4');
const out0 = JSON.parse(runCommand(cmdJson, deps).stdout);
assert.equal(out0.items.find(i => i.pointer === '/active').value, true);   // --json 类型原样
assert.equal(out0.target.body, 'main');
// 文本输出与 --json 同一份 evaluatePage 结果
assert.match(runCommand(cmdText, deps).stdout, /仿真秒/);
// 裸命令非 TTY → 提示用法退出码 2 不挂起
const bare = runCommand(parseCommandArgv([]), { ...deps, isTTY: { stdin: false, stdout: false } });
assert.equal(bare.exitCode, 2);
assert.match(bare.stderr, /dsh body/);
assert.match(runCommand(cmdListBodies, deps).stdout, /main/);
assert.match(runCommand(cmdBrowse, deps).stdout, /dragonWings/);
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/commands.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：`--json` 输出 `{ target: { instance, body, statePath }, consistency, mtimeMs, page: id, items: [{ pointer, label?, status, value?, error?, visible?, group? }] }`，value 原样 JSON 类型；文本输出走同一 `evaluatePage` 结果再 `renderEvaluatedPage`（宽度取 stdout columns 或 80）。`list instances` 输出登记来源路径、身体数（定位失败如实标注）、各身体存档状态摘要；`list bodies` 输出启停/mtime/仿真进度/部位数/schema 版本；单具身体读档失败只影响该身体条目，其余正常呈现，汇总退出码取最严重者。`browse` 输出部位 → 字段 → 嵌套键的缩进树（复用 tree 渲染器，无配置依赖，未知部位回退原始 id）。`add`/`remove` 只经注入的 registry 写注册表；裸命令 TTY 时返回 `enterInteractive: true` 由宿主调 `startTui`，非 TTY 退出码 2；`add` 的 `--map <宿主前缀>=<本机只读目录>` 解析为 `{ hostPrefix, localDir }` 二元组，两侧路径严格分离不混用。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): command surface on shared evaluation pipeline"`

### Task 7: 终端层与 TUI 导航

**Files:**
- Create: `adapters/body-console/src/terminal.js`、`adapters/body-console/src/app.js`
- Test: `adapters/body-console/test/tui-app.test.mjs`

**Interfaces:**
- Consumes: Task 1/2/4/5 接口；`createEditorSession`（Task 8，经注入缝解耦，测试用假编辑器）。
- Produces: `createTerminal({ input, output })` → `{ enterRaw(), restore(), onInput(cb), writeFrame(lines), columns() }`，`onInput` 回调收到解析后按键 `{ key: 'up'|'down'|'enter'|'escape'|'char'|'ctrl-c'|'ctrl-s'|'eof'|…, char? }`；`startTui(deps)` → `{ state, handleKey(key), renderFrame() }`（状态机与终端解耦可 headless 测试），`deps` 含 `registry`、`pageStore`、`navigator: { listBodies, readBodySnapshot }`、初始 `instanceId`/`bodyId`；宿主在 `runCommand` 返回 `enterInteractive: true` 时以成品 deps 调用。
- [ ] **步骤 1：写失败测试** `tui navigation, refresh, input modes and exit semantics`（headless 状态机 + 假 registry/合成存档）：
```js
const app = startTui(deps);                       // 注册表两实例 → 实例选择屏
assert.equal(app.state.screen, 'instances');
app.handleKey({ key: 'enter' });
assert.equal(app.state.screen, 'bodies');
app.handleKey({ key: 'char', char: 'r' });        // 刷新 = 重读档 + 重读配置
assert.equal(readCountAfter - readCountBefore >= 2, true);
app.handleKey({ key: 'char', char: 'e' });        // 进编辑器
app.handleKey({ key: 'char', char: 'x' });        // 文本输入模式下字母进输入框、全局键挂起
assert.equal([app.state.inputMode, app.state.screen].join(), 'text,editor');
app.handleKey({ key: 'ctrl-c' });                 // 脏草稿 → 三选一，默认继续编辑
assert.equal([app.state.modal.kind, app.state.modal.defaultChoice].join(), 'unsaved,continue');
app.handleKey({ key: 'eof' });                    // EOF：取消退出、不自动写入
assert.equal([app.state.exitRequested, writeCount].join(), 'false,0');
// 帧输出经控制序列过滤，标题栏复述实例/身体/存档路径三元组
assert.match(app.renderFrame().join('\n'), /inst-a/);
app.handleKey({ key: 'escape' });                 // 切换即弃：快照引用更换
assert.notEqual(app.state.snapshotToken, tokenBefore);
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/tui-app.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：`terminal.js`——TTY 时 `setRawMode(true)` 进入、`restore()` 幂等；输入字节解析：方向键/回车/Esc 序列、`/ * e r q` 字符键、`0x03` → `ctrl-c`（raw 下不产生 SIGINT）、`Ctrl+S`、`0x04` 或流结束 → `eof`；`writeFrame` 前整体过 `stripControlSequences`。`app.js`——读取同步进行（决策速查 1）；导航层级 instances → bodies → pages → browse/editor，Esc/`q` 逐层返回、顶层 `q` 退出；唯一实例/身体自动直达；`/` 搜索当前身体部位/字段/在册动作记录；`*` 收藏把选中字段的 RFC 6901 转义 pointer（含数组下标）追加进目标页并立即原子保存（决策速查 2），保存结果反馈在状态栏；注册表为空时首屏引导录入根 statePath；浏览逐层展开整份快照（部位 → 字段 → 嵌套），未知部位显示原始 id，`catalog.js` 标签字典只作显示参考。未保存保护：脏草稿遇返回/切换/刷新/退出先出「保存/放弃/继续编辑」三选一，默认继续编辑；`ctrl-c` 干净时置 `exitRequested`（退出码 130 由宿主落地），EOF 取消退出不写盘。窄屏：宽度不足时编辑列表与预览上下分栏或单栏切换，帧行宽不超 `columns()`。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): terminal layer and tui navigation state machine"`

### Task 8: 交互式页面编辑 editor

**Files:**
- Create: `adapters/body-console/src/editor.js`
- Test: `adapters/body-console/test/editor.test.mjs`

**Interfaces:**
- Consumes: `validatePageConfig`/`evaluatePage`（Task 3）、`renderEvaluatedPage`（Task 4）、`createPageStore`（Task 5，`load`/`save`/`copyOf`）。
- Produces: `createEditorSession({ store, pageId, draft, baseVersion })` → `{ draft, isDirty(), ops, validate(), preview(checkpoint, { registry, width }), save() }`；`ops` = `setTitle/setLabel/setGroup/moveItem/setVisible/setRenderer/setUnit/setPrecision/setRange/removeItem/addItem(pointer)`，非法值当场拒绝返回 `{ ok: false, message }`；`save()` → `{ ok, version?, error? }`（conflict 时草稿原样保留）。
- [ ] **步骤 1：写失败测试** `editor draft validation preview consistency and conflict retention`：
```js
const session = createEditorSession({ store, pageId: 'wing-care', draft, baseVersion });
assert.equal(session.ops.setPrecision(0, -1).ok, false);          // precision 必须非负整数
assert.equal(session.ops.setRange(0, [100, 0]).ok, false);        // range 必须 min < max
assert.equal(session.ops.setRange(0, [0, 100]).ok, true);
assert.equal(session.isDirty(), true);
// 预览与保存后渲染同管线同快照 → 逐字节一致
const previewLines = session.preview(checkpoint, { registry, width: 40 });
session.save();
const afterSave = renderEvaluatedPage(evaluatePage(store.load('wing-care').page, checkpoint), { registry, width: 40, hideInvisible: true });
assert.deepEqual(previewLines, afterSave.lines);
writeFileSync(join(dir, 'wing-care.json'), JSON.stringify(external)); // 并发外部改动
assert.equal(session.save().error.kind, 'conflict');
assert.equal(session.draft.title, myTitle);                        // 草稿保留可另存
// 复制内置页另存新 id：内置页不落盘、原定义不被改动
const copy = createEditorSession({ store, pageId: 'my-overview', draft: store.copyOf('overview'), baseVersion: null });
copy.save();
assert.equal(store.listIds().includes('overview'), false);
assert.equal(BUILTIN_PAGES.overview.title, originalTitle);
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/editor.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：草稿为页面 JSON 的内存深拷贝，`ops` 逐项即时校验（复用 `validatePageConfig` 条目规则，pointer 语法非法与求值失败在 `validate()` 中分列标出，不静默吞）；`preview` 用传入的同一份 checkpoint 快照对**草稿**跑 `evaluatePage` → `renderEvaluatedPage`，与成品同代码路径；`save` 走 store 的写互斥复核，`baseVersion` 为打开时文件版本；`addItem(pointer)` 只接收合法 RFC 6901 串（特殊键 `~0`/`~1` 转义、数组数字下标），动作记录在册条目可寻址 `/actions/<id>/…` 与 `/pendingActionIds/<n>`。编辑产物与手写 `pages/<id>.json` 是同一文件模型，无第二存储；不把求值结果/快照值写进配置。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/body-console && git commit -m "feat(body-console): interactive page editor draft sessions"`

### Task 9: dsh-cli 适配层与原生入口

**Files:**
- Create: `adapters/dsh-cli/src/registry.js`、`adapters/dsh-cli/index.js`、`adapters/dsh-cli/package.json`、`adapters/dsh-cli/cordis.patch.yml`
- Test: `adapters/dsh-cli/test/registry.test.mjs`、`adapters/dsh-cli/test/entry.test.mjs`

**Interfaces:**
- Consumes: `parseCommandArgv`/`runCommand`/`startTui`/`createPageStore`（body-console）。
- Produces: `createRegistry(configDir)` → `{ listInstances(), addInstance(entry), removeInstance(id) }`（满足 Task 6 注入接口；`addInstance` 重复 id/非绝对 statePath 拒绝）；`apply(ctx, config)`（`index.js`，导出 `name = 'dsh-body-cli'`、`inject = ['cmdlineArgs', 'appExit']`）；`finishExit({ appExit, stdin, restore, code, timeoutMs })`——`restore()` 恢复终端、`stdin.pause()` + `stdin.destroy()` 释放输入、`appExit(code)`、超时 `process.exit(code)` 兜底。
- [ ] **步骤 1：写失败测试** `registry permissions and exit contract ordering`（临时 configDir + 假 ctx/stdin）：
```js
const reg = createRegistry(dir);
reg.addInstance({ id: 'a', statePath: '/abs/root/body-state.json' });
assert.throws(() => reg.addInstance({ id: 'a', statePath: '/abs/other.json' }), /重复|already/);
assert.throws(() => reg.addInstance({ id: 'b', statePath: 'relative.json' }), /绝对/);
assert.equal((statSync(dir).mode & 0o777), 0o700);
assert.equal((statSync(join(dir, 'instances.json')).mode & 0o777), 0o600);
// 注册表非法 JSON → 报错不回退为空（退出码 4 由 runCommand 落地）
assert.throws(() => createRegistry(dirCorrupt).listInstances(), /instances/);
// 退出契约顺序：restore → pause → destroy → appExit
finishExit({ appExit: fakeAppExit, stdin: fakeStdin, restore: fakeRestore, code: 0, timeoutMs: 50 });
assert.deepEqual(calls, ['restore', 'pause', 'destroy', 'appExit:0']);
// apply 从 cmdlineArgs 取参并装配；无存档 → 读档失败码 3
await apply(fakeCtx({ argv: ['page', 'wing-care', '--instance', 'a', '--body', 'main'] }));
assert.equal(fakeCtx.exitCode, 3);
```
- [ ] **步骤 2：跑红** `node --test adapters/dsh-cli/test/registry.test.mjs adapters/dsh-cli/test/entry.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：`registry.js`——私有目录默认 `join(os.homedir(), '.config/dsh-body-cli')`（留注入缝供测试），`instances.json` 原子写入同 page-store 手法，模型 `instances[] = { id, statePath, hostCwd?, pathMappings }`；非法注册表报错不静默重建。`index.js`——`ctx.get('cmdlineArgs')?.get()` 取原生 argv（不可用则回退 `process.argv` 尾部并标注 stderr），`runCommand` 执行；`enterInteractive` 时装配 `startTui`（navigator 由 registry + locate/snapshot-read 组成）；所有出口统一 `finishExit`，限时默认 2000ms。`package.json`：`{ "name": "dsh-body-cli", "private": true, "type": "module", "main": "./index.js", "engines": { "node": ">=22.18" } }`，零依赖不带 scripts。`cordis.patch.yml` 镜像根仓形态：`- insert:` 下 `- id: dsh-body-cli` / `name: dsh-body-cli`（name 用 npm 包名）。
- [ ] **步骤 4：跑绿** 同命令；Expected: 全 pass。
- [ ] **步骤 5：提交** `git add adapters/dsh-cli && git commit -m "feat(dsh-cli): native body profile entry, registry and exit contract"`

### Task 10: 反向验收与容器端到端验证

**Files:**
- Create: `adapters/body-console/test/reverse-acceptance.test.mjs`、`adapters/dsh-cli/verify/run-e2e.sh`、`adapters/dsh-cli/verify/pty-driver.py`、`adapters/dsh-cli/verify/README.md`
- Test: `adapters/body-console/test/reverse-acceptance.test.mjs`（被根 `npm test` 收集，自包含）

**Interfaces:**
- Consumes: 全部任务产物；隔离容器 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`（本机已有镜像，无外网）。
- Produces: `npm test` 绿 + `verify/run-e2e.sh` 手工执行证据（结果记录进 `verify/README.md`）。
- [ ] **步骤 1：写反向验收测试** `reverse acceptance keeps core and packaging boundaries`（预期直接绿，属现有边界守护）：
```js
const root = fileURLToPath(new URL('../../../', import.meta.url));   // 不依赖 cwd
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
assert.equal((pkg.files ?? []).some(f => f.startsWith('adapters')), false);
assert.equal(JSON.stringify(pkg.exports ?? {}).includes('adapters'), false);
assert.equal(readFileSync(join(root, 'tools/sync-openclaw-plugin.mjs'), 'utf8').includes('adapters'), false);
for (const dir of ['gateway', 'organs', 'lib', 'ui', 'systems', 'startup', 'openclaw', 'tools']) {
  for (const file of listJsFiles(join(root, dir))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /from\s+['"][^'"]*adapters\//, file);
  }
}
```
- [ ] **步骤 2：确认绿** `node --test adapters/body-console/test/reverse-acceptance.test.mjs`；Expected: 全 pass（反向边界当前成立；实现期被破坏时红灯即回归信号）。
- [ ] **步骤 3：编写 verify 三件套**：`run-e2e.sh` 编排——容器外准备受控源码副本（`git archive` 或白名单复制 adapters 及其相对依赖 `gateway/`、`multibody.js`、`ui/core/`、`json-safe.js`、`lib/` 等实际 import 闭包）传入容器（无网络、无卷、无端口映射、全新临时 HOME/DSH_HOME），容器内生成合成多实例多身体存档（含单身体无 `bodies.json`、非法 `bodies.json`、相对/绝对 statePath + `--host-cwd`、`--map` 目录映射与拒绝案例），`dsh plugin --profile body add` link 安装 `adapters/dsh-cli/`；`pty-driver.py` 用 Python `pty` 模块作外部测试驱动（仅测试工具，非产品依赖）驱动真实 PTY，覆盖 §五清单：裸命令非 TTY 退出码 2、`Ctrl+C` 字节脏/净两态退出与退出码 130、TUI 内 EOF 取消退出不自动写入、终端恢复检查、纯键盘完成编辑全流程（浏览/搜索 → 收藏 → 编辑标题/分组/标签/顺序/renderer/范围 → 预览 → `Ctrl+S` 保存）后用 `page <id> --json` 对照预览与产物一致、并发终端与手工外部改动拒绝覆盖保留草稿、复制内置页另存、写入失败保留原文件、存档目录全程校验和零改动、§三扩展验收场景 1（手写 `pages/wing-care.json` 零改代码生效）、释放 stdin 后限时干净退出；并发门——同一 HOME/DSH_HOME 下 web profile 在场与离场两态读取同一存档输出逐字节一致。`README.md` 记录前置（镜像 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`）、执行命令与结果登记表。
- [ ] **步骤 4：执行端到端并留存证据**：运行 `bash adapters/dsh-cli/verify/run-e2e.sh`（手动显式入口，不入 `npm test`）；同时跑 `npm test` 全绿、`npm pack --dry-run --json` 断言产物无 `adapters/`、`node tools/sync-openclaw-plugin.mjs <临时空目录>` 同步产物可 `import()` 且不含 adapters 内容。Expected: 清单全过；**关键宿主能力被证伪则停止并如实报告，不降级、不改上游**。
- [ ] **步骤 5：提交** `git add adapters && git commit -m "test(dsh-cli): reverse acceptance and isolated container e2e harness"`

## 设计决策速查（实现时按此，不再现场发明）
1. 读档同步进行：本机小文件、CLI 短生命周期，同步读取天然满足「切换即取消」，不引入异步在途状态。
2. 收藏立即原子保存进目标页（页面级原子写，非整页编辑草稿）；页面结构编辑走草稿 + `Ctrl+S` 显式保存，两者不混。
3. 排序分组：`order` 缺省按 0，按 group 分组（无 group 入未命名组），组内与组序均按 `(order, 声明序)` 稳定排序；`visible:false` 照常求值输出，隐藏只是 TUI 渲染层行为。
4. 路径授权根 = 登记根 statePath 所在目录 + 各映射 `localDir`；同机无映射实例的额外只读目录须补 `--map` 显式授权（含同路径自映射），越出授权根一律拒绝，无临时绕过。
5. 内置页只读不落盘，`copyOf` 复制另存新 id 后才可编辑；删除整页暂缓（R1 不做）。
6. 编辑器保存冲突后由用户选择另存新名或重新载入，草稿绝不自动丢弃；EOF 取消退出不自动写入。
