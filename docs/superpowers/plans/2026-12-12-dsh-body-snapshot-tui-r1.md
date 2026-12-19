# dsh body 快照 TUI R1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 DSH 原生 `dsh body`（独立 body profile）内交付只读终端身体管理界面：选实例 → 选身体 → 内置/自定义页面、数据浏览器与交互式编辑；非交互与 `--json` 共用同一求值管道，全部数据来自本机存档快照纯读，不走 RPC。
**Architecture:** 同仓两个可选目录：`adapters/body-console/`（宿主无关通用层：定位、checkpoint 纯读、投影、渲染、页面存储、终端/TUI/编辑器）；`adapters/dsh-cli/`（DSH 适配层：实例注册表、原生 argv 入口、bundle 打包面），单向依赖 body-console。body-console 可单向相对 import 仓内宿主无关纯函数（`gateway/checkpoint.js` 纯读、`multibody.js` 的 `readBodiesConfig`、`ui/core/catalog.js` 标签字典），不复制代码；core 永不 import adapters，根包发布面不收编。仓内既有文件本计划零改动。
**Tech Stack:** Node ≥ 22.18，纯 ESM，零新增第三方依赖，`node:test` 自包含单测；真实联调只经 `adapters/dsh-cli/verify/` 手动入口在隔离容器进行。
**Spec:** [`../specs/2026-12-12-dsh-body-cli-design.md`](../specs/2026-12-12-dsh-body-cli-design.md)（主线当前内容已与批准版 `d4b41672f1f887e0748b411a00faa94067851b12` 一致；R2 插件更新、R3 管理动作不纳入本计划）。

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
- stdin EOF 与 raw 模式下的 Ctrl+C 字节：Ctrl+C 是「请求退出」，脏草稿须先明示选择；TUI 内 EOF/断连无法再询问，应取消在途编辑、零写入并限时退出 130 → 任务 7 EOF/Ctrl+C 断言。
- 显式 `statePath` 相对值按宿主进程 cwd 解析的歧义：未登记 `hostCwd` 而遇相对路径必须报登记错误，不得以终端 cwd 猜测 → 任务 2 解析断言。

## 文件职责

`adapters/body-console/`（宿主无关通用层，`test/*.test.mjs` 为各自单测）：`src/snapshot-read.js` 单路读档与一致性核对；`src/locate.js` 实例定位与路径映射裁决；`src/pointer.js` RFC 6901 解析求值；`src/projection.js` 页面模型校验、三态求值、内置页定义；`src/renderers.js` 内置渲染器与注册表；`src/page-render.js` 求值结果 → 文本行；`src/text-safe.js` 控制序列过滤与显示宽度；`src/locked-write.js` 跨进程排他锁写原语；`src/page-store.js` `pages/` 读写与冲突复核；`src/terminal.js` raw 模式、键输入解析、帧输出；`src/app.js` TUI 导航状态机；`src/editor.js` 页面编辑草稿会话；`src/commands.js` argv 解析与命令分发；`package.json`（任务 10 创建，零依赖）。`adapters/dsh-cli/`（DSH 适配层）：`src/registry.js` 实例注册表与私密目录权限；`index.js` 插件入口 `apply(ctx)` 与退出契约；`package.json` + `cordis.patch.yml` 原生 body profile bundle 打包面；`README.md` 用户安装/登记/编辑/退出说明；`test/*.test.mjs` 单测；`verify/` 手动容器联调入口（不被 `npm test` 收集）。

## 任务依赖与并行边界
任务 1/2/3 互不依赖可并行；任务 4、5 只依赖任务 3 的接口（可并行）；任务 6 依赖 1–5 的 Produces 签名；任务 7 依赖 1/2/4/5 并经注入缝对接 6；任务 8 依赖 3/4/5，与 7 可并行；任务 9 依赖 6/7/8 的真实装配；任务 10 最后。接入点：`adapters/dsh-cli/index.js` 是唯一把 registry、`startTui`、`runCommand` 接线成品的位置；页面配置的验证/预览/`--json` 全走同一管道，不存在第二套逻辑。

---
### Task 1: 单路读档 snapshot-read
**Files:**
- Create: `adapters/body-console/src/snapshot-read.js`
- Test: `adapters/body-console/test/snapshot-read.test.mjs`
**Interfaces:**
- Consumes: `createCheckpointStore`（`../../../gateway/checkpoint.js`，只 import 不修改；import-time 无副作用、缺失返回 null 已核实）。
- Produces: `readBodySnapshot(statePath, { load, stat } = {})` 同步返回 `{ ok, checkpoint?, consistency: 'verified'|'unknown'|'failed', mtimeMs?, sizeBytes?, error?: { kind: 'missing'|'permission'|'corrupt'|'version-too-new'|'too-large', message } }`；`load`/`stat` 为测试注入点，默认 `() => createCheckpointStore({ statePath }).load()` 与 `statSync`。
- [x] **步骤 1：写失败测试** `readBodySnapshot classifies errors and detects mid-read replacement`：
```js
const snap = readBodySnapshot(good);
assert.equal(snap.consistency + ':' + snap.checkpoint.schemaVersion, 'verified:3');
assert.equal(readBodySnapshot(v1seed).checkpoint.schemaVersion, 2);         // v1 仅内存迁移
// load() 返回 null（含文件不存在）→ missing；注入 stat 模拟 EACCES → permission（不用 chmod 防 root 假阳性）
assert.equal(['missing', 'nullLoad', 'notJson', 'v99', 'tooBig', 'badPart', 'dupAction'].map(f => readBodySnapshot(fixtures[f]).error?.kind).join(), 'missing,missing,corrupt,version-too-new,too-large,corrupt,corrupt'); // 非 Unsupported 结构校验异常统一 corrupt
assert.equal(readBodySnapshot(good, { stat: eaccesStat }).error.kind, 'permission');
// racingStat 两轮复核（初次+重试）都返回不同 dev/ino（模拟写侧 rename 窗口持续）：两轮均不一致 → unknown
assert.equal(readBodySnapshot(good, { stat: racingStat }).consistency, 'unknown');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/snapshot-read.test.mjs`；Expected: 失败（模块不存在）。
- [x] **步骤 3：实现** `readBodySnapshot`：先 `stat` 记录 `dev/ino/mtimeMs/sizeBytes` → 调 `load()` → 再 `stat` 复核四项；不一致重试一次（重新 stat+load+stat），两轮都出现 `dev`/`ino`（或大小/mtime）变动即 `consistency:'unknown'`、内容照常可用但如实标注，不得混用两半内容。`stat`/`load` 均为注入点（默认 `statSync` 与 `createCheckpointStore({ statePath }).load()`）。错误分类：`load()` 返回 null 或 stat ENOENT → missing；EACCES/EPERM → permission；`error.code === 'CHECKPOINT_TOO_LARGE'` → too-large；message 以 `Unsupported` 起 → version-too-new；**其余一切 load 结构校验异常统一 corrupt**（含 `Invalid …` 前缀与 `Body part … is not an object`、`Duplicate pending action …` 等无 `Invalid` 前缀的校验错误，见 `gateway/checkpoint.js`）。不建档、不写回、不传 `legacyStatePath`。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): read-only snapshot loader with consistency check"`
### Task 2: 通用定位 locate
**Files:**
- Create: `adapters/body-console/src/locate.js`
- Test: `adapters/body-console/test/locate.test.mjs`
**Interfaces:**
- Consumes: `readBodiesConfig`（`../../../multibody.js`，已导出纯函数；**不 import `resolveBodySpecs`**——它用 `resolve()` 按进程 cwd 解析相对路径，与「按登记的 hostCwd 解析」语义冲突）。
- Produces: `listBodies(instance)` → `{ ok, bodies: [{ id, statePath /* 本机绝对路径 */ }], error? }`；`resolveTarget(instance, bodyId)` → `{ ok, statePath } | { ok: false, error: { kind, message } }`，`kind ∈ 'not-found'|'invalid-config'|'unmapped-host-path'|'escape'|'symlink-outside'|'duplicate-state-path'|'missing-host-cwd'`。`instance = { id, statePath, hostCwd?, pathMappings?: [{ hostPrefix, localDir }] }`。
- [x] **步骤 1：写失败测试** `listBodies mirrors multibody rules and rejects ambiguous paths`（mkdtemp 搭目录树）：
```js
assert.deepEqual(listBodies(noBodiesFile).bodies.map(b => b.id), ['main']); // bodies.json 缺失 → main 继承根
assert.equal(listBodies(invalidBodiesJson).ok, false);                      // 非法 → 报错不回退
assert.equal(listBodies(valid).bodies.find(b => b.id === 'beta').statePath, join(root, 'bodies/beta/body-state.json'));
assert.equal([listBodies(noDefaultNoRoot).ok, resolveTarget(mapped, 'main').ok].join(), 'true,true'); // 未设 default 根可缺；映射命中
assert.equal([resolveTarget(relNoHostCwd, 'main').error.kind, resolveTarget(prefixNonBoundary, 'main').error.kind, resolveTarget(unmappedWithMappings, 'main').error.kind].join(), 'missing-host-cwd,unmapped-host-path,unmapped-host-path'); // /foo/barista 不匹配 /foo/bar
assert.equal([resolveTarget(dotdotEscape, 'main').error.kind, resolveTarget(symlinkOut, 'main').error.kind, listBodies(sharedStatePath).error.kind].join(), 'escape,symlink-outside,duplicate-state-path');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/locate.test.mjs`；Expected: 失败（模块不存在）。
- [x] **步骤 3：实现**：两类路径严格区分——登记的 `--state` 根是**本机**绝对路径（登记时校验），`bodies.json` 内显式 statePath 与 `hostCwd` 是**宿主侧**路径。隐式 statePath 镜像 `multibody.js`（default 继承根、其余 `bodies/<id>/body-state.json`，按根所在目录）。`bodies.json` 自身先检查：ENOENT 才走单身体 main；存在但权限不可读/JSON 非法即报错不回退；`bodies.json` 或其路径祖先为符号链接且 realpath 越出授权根 → `symlink-outside`（越界与 statePath 同一复核规则）。路径决策（policy，确定性）：所有路径先 `resolve` 规范化消除 `..` 与歧义；`pathMappings` 非空时宿主绝对路径必须按**目录边界**命中某 `hostPrefix`（精确相等或前缀+`/`），重叠映射按最长前缀消歧，翻译进对应 `localDir` 后越出该目录或无覆盖 → `unmapped-host-path`/`escape`；`pathMappings` 为空（同机实例）直接使用本地路径。相对显式 statePath 必须先有 `hostCwd`，拼接规范化后越出 `hostCwd` → `escape`。realpath 复核（含不存在路径的最近存在祖先，镜像 `multibody.js` `statePathKey` 算法，本地实现不改仓内文件）越出授权根（决策速查 4）→ `symlink-outside`；重复 statePath 用同一 canonical key 比较拒绝。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): instance body location with path mapping policy"`
### Task 3: JSON Pointer 与投影求值
**Files:**
- Create: `adapters/body-console/src/pointer.js`、`adapters/body-console/src/projection.js`
- Test: `adapters/body-console/test/pointer.test.mjs`、`adapters/body-console/test/projection.test.mjs`
**Interfaces:**
- Consumes: 无（纯函数）。
- Produces: `parsePointer(str)` → `{ ok, segments? }`；`evaluatePointer(doc, segments)` → `{ found, value? }`；`validatePageConfig(obj)` → `{ ok, errors: [{ item, message }] }`（结构性校验：precision 非负整数、range 为 min<max 两数、unit/label/group 纯文本字符串、visible/order 类型、未知键不拒绝）；`evaluatePage(page, checkpoint)` → `{ items: [{ index, entry, status: 'found'|'missing'|'error', value?, error? }] }`；`BUILTIN_PAGES`（`overview`/`notifications`/`actions` 投影配置常量）、`RESERVED_PAGE_IDS`（含三者加 `browse`、`status`）。条目模型 `{ pointer, label?, renderer?, unit?, precision?, range?, visible?, order?, group? }`。
- [x] **步骤 1：写失败测试** `pointer escapes, array indices and three-state evaluation`：
```js
assert.deepEqual(parsePointer('/snapshot/parts/a~1b/c~0d').segments, ['snapshot','parts','a/b','c~d']);
assert.equal(evaluatePointer(doc, parsePointer('/arr/0').segments).value, 'x');
assert.equal([evaluatePointer(doc, parsePointer('/v').segments).found, evaluatePointer(doc, parsePointer('/nope').segments).found].join(), 'true,false'); // null 算命中
assert.equal(parsePointer('/bad~2escape').ok, false);
// evaluatePage：pointer 语法非法 → error；路径不在 → missing；严格区分
assert.equal([items.find(i => i.entry.pointer === '/bad~2').status, items.find(i => i.entry.pointer === '/absent').status].join(), 'error,missing');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/pointer.test.mjs adapters/body-console/test/projection.test.mjs`；Expected: 失败。
- [x] **步骤 3：实现**：RFC 6901 完整语义——空串指全文、`/` 起首、`~` 后仅允许 0/1、数组段为十进制下标且越界即 missing、指向对象/数组整段投影。`BUILTIN_PAGES` 以投影条目表达：overview 含 `/active`、`/schemaVersion`、`/wallTimeMs`、`/snapshot/simulatedSeconds`、`/snapshot/parts`（tree）、`/boundSessionId`；notifications 用 `/notifications`（table）；actions 用 `/activeBatch`（raw）+ `/actions`（table）+ `/pendingActionIds`（list）。`visible:false` 条目照常求值输出（`--json` 保留），隐藏只是 TUI 渲染层行为（决策速查 3）。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): JSON pointer projection with three-state evaluation"`
### Task 4: 文本安全与渲染注册
**Files:**
- Create: `adapters/body-console/src/text-safe.js`、`adapters/body-console/src/renderers.js`、`adapters/body-console/src/page-render.js`
- Test: `adapters/body-console/test/renderers.test.mjs`
**Interfaces:**
- Consumes: `evaluatePage`（Task 3）。
- Produces: `stripControlSequences(text)`（剥离 ESC/CSI/OSC/C0-C1 控制字符）；`displayWidth(text)`（CJK/全角计 2）；`truncateToWidth(text, width)`；`createRendererRegistry()` → 新对象 `{ number, bar, badge, list, table, tree, raw }`，每渲染器签名 `(value, opts, width) => string[]`，`opts` 含 `{ label?, unit?, precision?, range? }`；`renderEvaluatedPage(evaluated, { registry, width, hideInvisible })` → `{ lines, errors: [{ item, message }] }`。
- [x] **步骤 1：写失败测试** `renderers degrade deterministically and strip control sequences`：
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
assert.equal([/翼疲劳/.test(out.lines.join('\n')), out.errors.length].join(), 'true,1');
// bar 缺 range、number 收到非数字 → 确定性降级 raw 并记 error；precision 钳制不抛 RangeError
assert.equal([renderEvaluatedPage(evaBarNoRange, args).errors.length, renderEvaluatedPage(evaTypeMismatch, args).errors.length].join(), '1,1');
assert.doesNotThrow(() => reg.number(1.5, { precision: 9999 }, 40));
// hideInvisible 隐藏 visible:false 条目；窄屏不横向溢出
assert.ok(out.lines.every(l => displayWidth(stripControlSequences(l)) <= 40));
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/renderers.test.mjs`；Expected: 失败。
- [x] **步骤 3：实现**：渲染器全部纯函数，不写终端。`bar` 宽度 = `width` 减标签后缀、最小 4 列，**无 `range` 或值非有限数字** → 该条目降级 raw + 记 error；`number` 收到非数字同规则，`precision` 钳制在 0–20 防 `toFixed` RangeError；`table` 输入对象或对象数组，列宽按内容分配、超长 `truncateToWidth`；`tree` 递归展开对象/数组，宽度不足折叠为计数摘要；`raw` 为 `JSON.stringify(value, null, 2)` 截宽。`renderEvaluatedPage`：found 走渲染器、missing 渲染「未命中」、error 只渲染错误行不回退整份 raw；未知渲染器名 → 该值 raw 直显 + `errors` 记一条；所有文本行先过 `stripControlSequences`；`unit/precision/range` 只影响格式化不改值；分组排序按决策速查 3。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): renderer registry with deterministic degradation"`
### Task 5: 页面存储 page-store 与锁写原语
**Files:**
- Create: `adapters/body-console/src/locked-write.js`、`adapters/body-console/src/page-store.js`
- Test: `adapters/body-console/test/page-store.test.mjs`
**Interfaces:**
- Consumes: `validatePageConfig`、`BUILTIN_PAGES`、`RESERVED_PAGE_IDS`（Task 3）。
- Produces: `writeFileLocked(path, makeContent, { baseVersion } = {})`（`locked-write.js`，**可复用同步私有文件写原语**，T9 注册表复用）——锁内读当前文本（不存在为 `null`）→ 调同步 `makeContent(currentTextOrNull)` 算出新文本再原子写 → `{ ok, version? } | { ok: false, error: { kind: 'locked'|'conflict'|'invalid'|'io' } }`；`version = { sizeBytes, digest /* sha256:… 内容摘要 */ }`。`createPageStore(pagesDir)` → `{ listIds(), load(id), save(id, page, { baseVersion }), copyOf(id) }`；`load(id)` → `{ ok, page?, itemErrors?: [{ item, message }], version?, error?: { kind: 'not-found'|'corrupt'|'invalid'|'reserved', message } }`——整页 JSON/结构非法才 error，**单条非法不阻断**：`ok:true` + `itemErrors` 标注、其余条目照常可用；`save` → 同原语返回；`copyOf(id)` 返回内置或已存页的深拷贝草稿（不落盘）。

- [x] **步骤 1：写失败测试** `locked write detects same-size external edits and lock contention`：
```js
const store = createPageStore(dir);
const first = store.save('wing-care', page, { baseVersion: null });
assert.equal(first.ok, true);
// 同长度、同 mtime 的外部改动也能被内容摘要检出（构造等长异文并 utimes 回同一 mtime）
writeFileSync(join(dir, 'wing-care.json'), sameLengthExternal);
utimesSync(join(dir, 'wing-care.json'), atime, firstMtime);
assert.equal([store.save('wing-care', myEdit, { baseVersion: first.version }).error.kind, store.load('wing-care').page.title].join(), 'conflict,' + externalTitle);
// 锁冲突即拒绝：预置 <id>.json.lock 后保存被拒，锁移除后恢复可写（cur 用重读的当前版本）
writeFileSync(join(dir, 'wing-care.json.lock'), '');
const cur = store.load('wing-care').version;
assert.equal(store.save('wing-care', myEdit, { baseVersion: cur }).error.kind, 'locked');
rmSync(join(dir, 'wing-care.json.lock'));
assert.equal(store.save('wing-care', myEdit, { baseVersion: cur }).ok, true);
assert.equal([store.save('../evil', page, { baseVersion: null }).error.kind, store.load('overview').error.kind].join(), 'invalid,reserved');
assert.equal((statSync(join(dir, 'wing-care.json')).mode & 0o777), 0o600);
assert.deepEqual(readdirSync(dir).filter(f => f.includes('.tmp')), []);    // 失败/成功均无残留临时文件
// 目标为符号链接拒绝写入不跟随；整页 JSON 非法 → corrupt；单条非法 → ok + itemErrors
symlinkSync('/etc/passwd', join(dir, 'linky.json'));
assert.equal(store.save('linky', page, { baseVersion: null }).error.kind, 'invalid');   // 符号链接拒绝写入
writeFileSync(join(dir, 'broken.json'), '{not json');
writeFileSync(join(dir, 'partial.json'), JSON.stringify(pageWithOneBadItem));
const pl = store.load('partial');
assert.equal([store.load('broken').error.kind, pl.ok, pl.itemErrors.length].join(), 'corrupt,true,1'); // 整页非法 vs 单条非法
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/page-store.test.mjs`；Expected: 失败。
- [ ] **步骤 3：实现**：`locked-write.js`——`writeFileLocked` 先 `openSync(lockPath, 'wx')` 取排他锁（锁冲突即返回 `locked`，不等待不抢占；锁文件遗留由用户手工清理），**锁内**依次：`lstat` 检查目标路径（存在时必须是非符号链接的普通文件，符号链接拒绝不跟随）→ 读当前文本（`ENOENT` 视为 `null`）→ **显式传入 `baseVersion` 时**校验一致性：版本对象与当前内容 sha256 摘要+sizeBytes 比对（不一致 → `conflict`）；`baseVersion` 显式为 `null` 表新建语义、要求目标不存在（已存在 → `conflict`）；不传 `baseVersion`（省略该键）则不做版本校验、仅锁保护原子写 → 调用同步 `makeContent(currentTextOrNull)` 算出新文本（返回值必须是字符串，否则 `invalid`）→ 写临时文件（`wx`）+ `rename` 原子替换，`finally` 只在自己持有锁时 `closeSync`+`rmSync` 锁文件；写失败清理临时文件、原文件不动。`page-store.js`——合法 id 限定 `^[a-z0-9][a-z0-9_-]*$`（`-` 置末位避免范围歧义），拒绝路径分隔符/`..`/空串/保留名；**读写任何页面前先 `lstat` 检查私有 `pages/` 目录本身（取锁之前）：目录为符号链接即拒绝（realpath 越出 configDir 授权根更不放过），杜绝写越界**；`save` 把「序列化页面 JSON」放进 `writeFileLocked` 的 `makeContent` 回调内完成（版本复核与序列化同锁），`baseVersion` 从 `save` 透传；`load` 三级错误定位（文件/页面/条目）进 message，单条非法并入 `itemErrors` 不否决整页；`save` 前 `validatePageConfig` 必须零错误（严格校验）。（注：其余已落地，唯 `itemErrors[].message` 尚未包装文件/页面/条目三级定位，保留未勾。）
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): locked atomic page store with content digest versioning"`
### Task 6: 命令面 commands
**Files:**
- Create: `adapters/body-console/src/commands.js`
- Test: `adapters/body-console/test/commands.test.mjs`
**Interfaces:**
- Consumes: `listBodies`/`resolveTarget`（Task 2）、`readBodySnapshot`（Task 1）、`evaluatePage`/`BUILTIN_PAGES`（Task 3）、`createRendererRegistry`/`renderEvaluatedPage`（Task 4）、`createPageStore`（Task 5）；`registry` 接口（Task 9 实现，此处注入）：`{ listInstances() -> [{id,statePath,hostCwd?,pathMappings?}], addInstance(entry), removeInstance(id) }`。
- Produces: `parseCommandArgv(argv)` → `{ command: 'interactive'|'add'|'remove'|'list-instances'|'list-bodies'|'page'|'browse', json, instanceId?, bodyId?, pageId?, addArgs?, error? }`（`status`/`overview`/`notifications`/`actions` 归一为 `page` + 内置 id）；`runCommand(cmd, deps)` → `{ exitCode, stdout, stderr, enterInteractive?: boolean }`，`deps = { registry, pageStore, isTTY: { stdin, stdout }, startTui? }`；退出码按全局约束。
- [x] **步骤 1：写失败测试** `command surface shares one evaluation pipeline`（合成存档 + 内存 registry + 临时 pagesDir）：
```js
assert.equal(parseCommandArgv(['status','--instance','a','--body','main']).pageId, 'overview');  // status 是 overview 别名
assert.equal([cmdMissingBody, cmdMissingFile, cmdCorruptPage].map(c => runCommand(c, deps).exitCode).join(), '2,3,4'); // 参数/读档/配置
// --json 命中 {found:true,value} / 缺失 {found:false} / 非法附 error；0/false/null 均属命中不冒充缺失
assert.equal([parseCommandArgv(['--json', 'page', 'overview', '--instance', 'a', '--body', 'main']).json, parseCommandArgv(['page', 'overview', '--instance', 'a', '--body', 'main', '--json']).json].join(), 'true,true'); // 两种位置等价
const out0 = JSON.parse(runCommand(cmdJson, deps).stdout);
const pick = p => out0.items.find(i => i.pointer === p);
assert.equal([pick('/active').found, pick('/active').value, pick('/zero').value].join(), 'true,true,0');
assert.equal([pick('/off').value === false && pick('/off').found, pick('/nil').value === null && pick('/nil').found].join(), 'true,true'); // false/null 同属命中（found:true 且 value 原样）
assert.equal([pick('/absent').found, 'value' in pick('/bad~2'), 'error' in pick('/bad~2')].join(), 'false,false,true'); // 缺失/非法分形
assert.equal(out0.target.body, 'main');
// 同名身体跨实例无静默回退：只给 --body 不辨实例 → 用法错误 2
assert.equal(runCommand(cmdAmbiguousAcrossInstances, deps).exitCode, 2);
assert.match(runCommand(cmdText, deps).stdout, /仿真秒/);   // 文本与 --json 同一份求值
const bare = runCommand(parseCommandArgv([]), { ...deps, isTTY: { stdin: false, stdout: false } });
assert.equal(bare.exitCode, 2);                               // 裸命令非 TTY → 用法码 2 不挂起
assert.equal([/main/.test(runCommand(cmdListBodies, deps).stdout), /dragonWings/.test(runCommand(cmdBrowse, deps).stdout)].join(), 'true,true');
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/commands.test.mjs`；Expected: 失败。
- [x] **步骤 3：实现**：`--json` 为全局旗标，`page … --json` 与 `--json page …` 两种位置等价（均剥离后解析子命令）；输出 `{ target: { instance, body, statePath }, consistency, mtimeMs, page: id, items: [{ pointer, label?, found, value?, error?, visible?, group? }] }`——**投影规则**（钉死）：内部 `status:'found'` → `{found:true,value}`（`0`/`false`/`null` 照常携带 value）、`'missing'` → `{found:false}`（无 value 键）、`'error'` → `{found:false,error}`；value 原样 JSON 类型。文本输出走同一 `evaluatePage` 结果再 `renderEvaluatedPage`（宽度取 stdout columns 或 80）。`status`/`overview`/`notifications`/`actions` 归一为 `page` + 内置 id，`status` 是 `overview` 别名（`RESERVED_PAGE_IDS` 含它即防自定义页撞名）。`list instances` 不接实例参数、`list bodies` 只接 `--instance`、其余身体级命令 `--instance` 与 `--body` 同时显式指定，匹配多项或缺失即用法错误，**跨实例不回退**；`list instances` 输出登记来源路径、身体数（定位失败如实标注）、各身体存档状态摘要；`list bodies` 输出启停/mtime/仿真进度/部位数/schema 版本；单具身体读档失败只影响该身体条目，其余正常呈现，汇总退出码取最严重者。`browse` 输出部位 → 字段 → 嵌套键的缩进树（复用 tree 渲染器，无配置依赖，未知部位回退原始 id）。`add`/`remove` 只经注入的 registry 写注册表；裸命令 TTY 时返回 `enterInteractive: true` 由宿主调 `startTui`，非 TTY 退出码 2；`add` 的 `--map <宿主前缀>=<本机只读目录>` 解析为 `{ hostPrefix, localDir }` 二元组，两侧路径严格分离不混用。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): command surface on shared evaluation pipeline"`
### Task 7: 终端层与 TUI 导航
**Files:**
- Create: `adapters/body-console/src/terminal.js`、`adapters/body-console/src/app.js`
- Test: `adapters/body-console/test/tui-app.test.mjs`
**Interfaces:**
- Consumes: Task 1/2/4/5 接口；`createEditorSession`（Task 8，经注入缝解耦，测试用假编辑器）。
- Produces: `createTerminal({ input, output })` → `{ enterRaw(), restore(), onInput(cb), writeFrame(lines), columns(), flush() }`，`onInput` 回调收到解析后按键 `{ key: 'up'|'down'|'enter'|'escape'|'char'|'ctrl-c'|'ctrl-s'|'eof'|…, char? }`；`startTui(deps)` → `{ state, handleKey(key), renderFrame(), done }`——状态机与终端解耦可 headless 测试，`handleKey` 返回 `{ accepted: boolean }`（退出后 false），`done` 为退出 Promise，resolve 值即退出码；`deps` 含 `registry`、`pageStore`、`navigator: { listBodies, readBodySnapshot }`、`createEditorSession`、初始 `instanceId`/`bodyId`；宿主在 `runCommand` 返回 `enterInteractive: true` 时接线：终端 `onInput` 循环喂 `handleKey`，`done` 兑现后统一 restore→flush→释放 stdin→appExit。
- [x] **步骤 1：写失败测试** `tui navigation, refresh, input modes and exit semantics`（headless，**每个场景用独立 startTui 实例**）：
```js
// 导航须经身体页才能进编辑器（独立 app 实例逐场景）
const nav = startTui(depsTwoInstances);
assert.equal(nav.state.screen, 'instances');                  // 两实例 → 实例选择屏
nav.handleKey({ key: 'enter' });
nav.handleKey({ key: 'enter' });
nav.handleKey({ key: 'char', char: 'e' });
assert.equal(nav.state.screen, 'editor');                     // 选实例 → 选身体 → 页面 → 进编辑器
// 唯一实例唯一身体直达页面屏；注册表为空首屏引导录入根 statePath
assert.equal([startTui(depsSingle).state.screen, startTui(depsEmpty).state.screen].join(), 'pages,onboarding');
startTui(depsSingle).handleKey({ key: 'char', char: 'r' });   // 刷新 = 重读档 + 重读配置
assert.equal(readCountAfter - readCountBefore >= 2, true);
browse.handleKey({ key: 'char', char: '/' });
for (const ch of 'dragon') browse.handleKey({ key: 'char', char: ch });      // 搜索须实际输入查询词
assert.match(browse.renderFrame().join('\n'), /dragonWings/);            // 浏览树搜索命中
browse.handleKey({ key: 'char', char: '*' });                             // 收藏先选目标页：已有页或新建页二选一
assert.equal([browse.state.modal.kind, browse.state.modal.choices.join()].join(), 'pick-page,existing,new');
ed.handleKey({ key: 'char', char: 'x' });                     // 输入模式下字母进输入框、全局键挂起
assert.equal([ed.state.inputMode, ed.state.screen].join(), 'text,editor');
// Ctrl+C：脏草稿三选一默认继续；干净兑现 130
dirty.handleKey({ key: 'ctrl-c' });
assert.equal([dirty.state.modal.kind, dirty.state.modal.defaultChoice].join(), 'unsaved,continue');
clean.handleKey({ key: 'ctrl-c' });
assert.equal(await clean.done, 130);                          // 干净时直接 130
eofApp.handleKey({ key: 'eof' });                     // TUI 内 EOF：取消编辑、零写入、限时退出 130，退出前尽力写出提示
assert.equal([await eofApp.done, writeCount, /cancel|取消/.test(eofWritten)].join(), '130,0,true');
assert.equal(eofApp.handleKey({ key: 'char', char: 'x' }).accepted, false); // EOF 后不再接受按键
// 两实例同名身体：切实例后三元组与页面值来自新快照
sw2.handleKey({ key: 'enter' });
const frameB = sw2.renderFrame().join('\n');
assert.equal([/inst-b/.test(frameB), /main/.test(frameB), /翼b/.test(frameB), /翼a/.test(frameB)].join(), 'true,true,true,false');
// 保存失败（store 注入 conflict）：草稿保留、脏标记不消、不退出
saveFail.handleKey({ key: 'ctrl-s' });
assert.equal([saveFail.state.screen, saveFail.state.dirty, saveFail.state.modal.kind].join(), 'editor,true,save-error');
// 顶层 q 退出码 0
topq.handleKey({ key: 'char', char: 'q' });
assert.equal(await topq.done, 0);
// 帧输出与窄屏
const frame = startTui(depsCsi).renderFrame().join('\n');
assert.equal([/\x1b/.test(frame), /inst-a/.test(frame)].join(), 'false,true'); // 控制字符剥离 + 三元组
assert.ok(startTui(depsNarrow).renderFrame().every(l => displayWidth(l) <= 40));
sw.handleKey({ key: 'escape' });                      // 切换即弃：快照引用更换
assert.notEqual(sw.state.snapshotToken, tokenBefore);
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/tui-app.test.mjs`；Expected: 失败。
- [x] **步骤 3：实现**：`terminal.js`——TTY 时 `setRawMode(true)` 进入、`restore()` 幂等；输入字节解析：方向键/回车/Esc 序列、`/ * e r q` 字符键、`0x03` → `ctrl-c`（raw 下不产生 SIGINT）、`Ctrl+S`、`0x04` 或流结束 → `eof`；`writeFrame` 前整体过 `stripControlSequences`，`flush()` 把残余输出写尽。`app.js`——读取同步进行（决策速查 1）；导航层级 onboarding/instances → bodies → pages → browse/editor，Esc/`q` 逐层返回、顶层 `q` 退出；唯一实例/身体自动直达；`/` 搜索当前身体部位/字段/在册动作记录（进入输入模式、须实际键入查询词）；`*` 收藏先弹「选已有页或新建页」二选一，再把条目加进所选页的内存草稿（决策速查 2）；注册表为空时首屏引导录入根 statePath；浏览逐层展开整份快照（部位 → 字段 → 嵌套），未知部位显示原始 id，`catalog.js` 标签字典只作显示参考。未保存保护：脏草稿遇返回/切换/刷新/退出先出「保存/放弃/继续编辑」三选一，默认继续编辑；**保存失败不退出、保留草稿回报错误**。`ctrl-c` 干净时退出码 130 兑现 `done`；顶层 `q` 退出码 0；**TUI 内 EOF/断连属「无法再读取输入」：取消在途编辑、不自动写入，尽力写出取消提示后进入限时退出流程并以 130 兑现，此后忽略全部按键**（裸命令非 TTY 的退出码 2 属非交互路径，见 T6）。退出时序（宿主接线，`finishExit` 复用）：`restore()` 恢复终端 → `flush()` 写尽输出 → `stdin.pause()/destroy()` 释放输入 → `appExit(code)`，全程限时；窄屏宽度不足时编辑列表与预览上下分栏或单栏切换，帧行宽不超 `columns()`。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): terminal layer and tui navigation state machine"`
### Task 8: 交互式页面编辑 editor
**Files:**
- Create: `adapters/body-console/src/editor.js`
- Test: `adapters/body-console/test/editor.test.mjs`
**Interfaces:**
- Consumes: `validatePageConfig`/`evaluatePage`（Task 3）、`renderEvaluatedPage`（Task 4）、`createPageStore`（Task 5，`load`/`save`/`copyOf`）。
- Produces: `createEditorSession({ store, pageId, draft, baseVersion })` → `{ draft, isDirty(), ops, validate(checkpoint?), preview(checkpoint, { registry, width }), save(), discard() }`；`ops` = `setTitle/setLabel/setGroup/moveItem/setVisible/setRenderer/setUnit/setPrecision/setRange/removeItem/addItem(pointer)`，非法值当场拒绝返回 `{ ok: false, message }`；`validate(checkpoint?)` → `{ ok, issues: [{ item, kind: 'invalid'|'missing', message }] }`——**与实现同签名**：不传 checkpoint 只查语法/结构（invalid），传入则另对快照求值区分「路径不存在」（missing）；`save()` → `{ ok, version? } | { ok: false, error }`（成功更新内部 baseVersion 并重置 dirty，conflict 时草稿原样保留）；`discard()` 放弃草稿零写入。三个入口共用同一会话：新建（draft 为空白页、baseVersion null）、复制/另存（`copyOf` 草稿 + 新 id、baseVersion null）、编辑现有页（load 的 page 与 version）。
- [x] **步骤 1：写失败测试** `editor draft validation preview consistency and conflict retention`：
```js
const session = createEditorSession({ store, pageId: 'wing-care', draft, baseVersion });
assert.equal(session.isDirty(), false);                            // 未编辑不脏
assert.equal(session.ops.setPrecision(0, -1).ok, false);           // precision 必须非负整数
assert.equal(session.ops.setRange(0, [100, 0]).ok, false);         // range 必须 min < max
assert.equal([session.validate(checkpoint).ok, session.validate(checkpoint).issues.map(i => i.kind).sort().join()].join(), 'false,invalid,missing'); // 非法否决保存、missing 只标注
assert.equal(session.ops.addItem('/snapshot/parts/dragonWings/fatigueMm').ok, true);  // 收藏 = 草稿加条目
assert.equal([session.isDirty(), store.load('wing-care').page.items.length].join(), 'true,' + beforeLen); // 未保存磁盘不变
session.discard();
assert.equal(session.isDirty(), false);                        // 取消零写入
// 编辑后保存：预览与保存后渲染同管线同快照 → 逐字节一致
session.ops.setRange(0, [0, 100]);
const previewLines = session.preview(checkpoint, { registry, width: 40 });
assert.equal(session.save().ok, true);
const afterSave = renderEvaluatedPage(evaluatePage(store.load('wing-care').page, checkpoint), { registry, width: 40, hideInvisible: true });
assert.deepEqual(previewLines, afterSave.lines);
assert.equal(session.isDirty(), false);                            // save 成功重置 dirty
// 同一会话再次编辑保存走更新后的 baseVersion
session.ops.setTitle('新标题');
assert.equal(session.save().ok, true);                         // 同一会话再次保存
session.ops.setLabel(0, '翼疲劳改');                           // 先编辑再遇外部改动
writeFileSync(join(dir, 'wing-care.json'), JSON.stringify(external));
assert.equal([session.save().error.kind, session.draft.items[0].label].join(), 'conflict,翼疲劳改'); // 草稿保留可另存
// 复制内置页另存新 id：内置页不落盘、原定义不被改动，标题仅显示文本
const copy = createEditorSession({ store, pageId: 'my-overview', draft: store.copyOf('overview'), baseVersion: null });
copy.ops.setTitle('我的概览');
copy.save();
assert.equal([store.listIds().includes('overview'), BUILTIN_PAGES.overview.title === originalTitle].join(), 'false,true'); // 内置页不落盘、原定义不变
```
- [ ] **步骤 2：跑红** `node --test adapters/body-console/test/editor.test.mjs`；Expected: 失败。
- [x] **步骤 3：实现**：草稿为页面 JSON 的内存深拷贝，`ops` 逐项即时校验（复用 `validatePageConfig` 条目规则）；`validate(checkpoint?)` 返回 `issues` 并把**语法/结构非法**（`invalid`）与**传入快照求值后路径不存在**（`missing`）分列标出，不静默吞——missing 只标注不否决，保存拦截只看 invalid（与 `validatePageConfig` 零错误的严格校验一致）；任何 ops/addItem 成功即置 dirty，`discard()` 恢复 baseVersion 内容并清零 dirty；`preview` 用传入的同一份 checkpoint 快照对**草稿**跑 `evaluatePage` → `renderEvaluatedPage`，与成品同代码路径；`save` 走 store 的写互斥复核，`baseVersion` 为打开或上次成功保存时的文件版本，成功后以返回 version 更新；`addItem(pointer)` 只接收合法 RFC 6901 串（特殊键 `~0`/`~1` 转义、数组数字下标），动作记录在册条目可寻址 `/actions/<id>/…` 与 `/pendingActionIds/<n>`。编辑产物与手写 `pages/<id>.json` 是同一文件模型，无第二存储；不把求值结果/快照值写进配置。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/body-console && git commit -m "feat(body-console): interactive page editor draft sessions"`
### Task 9: dsh-cli 适配层与原生入口
**Files:**
- Create: `adapters/dsh-cli/src/registry.js`、`adapters/dsh-cli/index.js`、`adapters/dsh-cli/package.json`、`adapters/dsh-cli/cordis.patch.yml`、`adapters/dsh-cli/README.md`
- Test: `adapters/dsh-cli/test/registry.test.mjs`、`adapters/dsh-cli/test/entry.test.mjs`
**Interfaces:**
- Consumes: `parseCommandArgv`/`runCommand`/`startTui`/`createPageStore`/`writeFileLocked`（body-console）。
- Produces: `createRegistry(configDir)` → `{ listInstances(), addInstance(entry), removeInstance(id) }`（满足 Task 6 注入接口；整个读改写经 `writeFileLocked` 同一把锁保护，重复 id/非绝对 statePath 拒绝）；`apply(ctx, config)`（`index.js`，导出 `name = 'dsh-body-cli'`、`inject = ['cmdlineArgs', 'appExit']`）；`finishExit({ appExit, stdin, restore, flush, code, timeoutMs, exitFn })`——async：`restore()` → **`await flush()`** → `stdin.pause()`+`destroy()` → `appExit(code)`，超时兜底经注入的 `exitFn(code)`（默认 `process.exit`，计时器 `unref` 防吊住 runner）。

- [x] **步骤 1：写失败测试** `registry permissions and exit contract ordering`（fakeCtx 为保存调用记录的对象：`ctx.get` 按名返回注入值、`ctx.calls` 记录全部调用；configDir 与假 IO/退出函数经 `apply` 第二参注入）：
```js
const reg = createRegistry(dir);
reg.addInstance({ id: 'a', statePath: '/abs/root/body-state.json' });
assert.throws(() => reg.addInstance({ id: 'a', statePath: '/abs/other.json' }), /重复|already/);
assert.throws(() => reg.addInstance({ id: 'b', statePath: 'relative.json' }), /绝对/);
assert.equal([(statSync(dir).mode & 0o777).toString(8), (statSync(join(dir, 'instances.json')).mode & 0o777).toString(8)].join(), '700,600');
// 注册表非法 JSON → 报错不回退为空（退出码 4 由 runCommand 落地）；并发锁冲突拒绝
assert.throws(() => createRegistry(dirCorrupt).listInstances(), /instances/);
writeFileSync(join(dir, 'instances.json.lock'), '');
assert.throws(() => reg.addInstance({ id: 'c', statePath: '/abs/x.json' }), /locked/);   // 锁冲突拒绝
// 退出契约顺序：restore → flush（异步写尽后）→ pause → destroy → appExit；超时走注入 exitFn、计时器 unref 不吊住 runner
await finishExit({ appExit: fakeAppExit, stdin: fakeStdin, restore: fakeRestore, flush: fakeFlush, code: 0, timeoutMs: 50, exitFn: fakeExit });
assert.deepEqual(calls, ['restore', 'flush', 'pause', 'destroy', 'appExit:0']);
// apply(ctx, config) 第二参注入 configDir 与假 IO/退出（exitFn/appExit），只经 ctx.get('cmdlineArgs')?.get() 取参；缺失读档 → 3
const ctx = fakeCtx({ argv: ['page', 'wing-care', '--instance', 'a', '--body', 'main'] });
await apply(ctx, { configDir: dir, stdin: fakeStdin, stdout: fakeStdout, exitFn: fakeExit });
assert.equal(ctx.calls.filter(c => c.startsWith('appExit')).at(-1), 'appExit:3');
// exitCodeOf(argv, configDir) 为测试助手：内部同样构造 fakeCtx 并以 apply(ctx, {configDir, …假 IO/退出注入}) 驱动，返回记录到的退出码，绝不触达 process.exit 确保不退出 runner
// 已有存档的清单命令成功 → 0；用法错误 → 2；页面配置非法 → 4
assert.equal(await exitCodeOf(['list', 'bodies', '--instance', 'a'], dirWithCheckpoint), 0);
assert.equal(await exitCodeOf(['list', 'bodies'], dirWithCheckpoint), 2);           // list bodies 缺 --instance → 用法码 2
assert.equal(await exitCodeOf(['page', 'wing-care', '--instance', 'a', '--body', 'main'], dirWithBadPage), 4); // pages/wing-care.json 结构非法 → 配置码 4
```
- [ ] **步骤 2：跑红** `node --test adapters/dsh-cli/test/registry.test.mjs adapters/dsh-cli/test/entry.test.mjs`；Expected: 失败。
- [x] **步骤 3：实现**：`registry.js`——私有目录默认 `join(os.homedir(), '.config/dsh-body-cli')`（`apply` 接受注入的 configDir 供测试与容器），`instances.json` 用 `writeFileLocked` 原子写、模型 `instances[] = { id, statePath, hostCwd?, pathMappings }`；`addInstance`/`removeInstance` 的**解析现有 JSON、改动、序列化全部在 `writeFileLocked` 的 `makeContent` 回调内完成**（读改写同一把锁，锁外不做快照），`writeFileLocked` 返回 `locked`/`conflict` 原样向上抛错不吞；非法注册表报错不静默重建。`index.js`——**只**用 `ctx.get('cmdlineArgs')?.get()` 取原生 argv（缺失即用法错误退出码 2，**禁止回退 `process.argv`**），`runCommand` 执行后以 `ctx.get('appExit')(code)` 退出；`apply(ctx, config)` 的 `config` 接受注入 `configDir` 与测试/容器用假 IO（`stdin`/`stdout`）及 `exitFn`（生产默认真实 IO 与 `process.exit`），`enterInteractive` 时装配 `startTui` 并接 `onInput`/`done` 循环（T7 接口）；所有出口统一 async `finishExit`（`await flush()` 后再释放 stdin 与落地退出码），限时默认 2000ms。`package.json`：`{ "name": "dsh-body-cli", "version": "0.1.0", "private": true, "type": "module", "main": "./index.js", "exports": { ".": "./index.js" }, "engines": { "node": ">=22.18" }, "dsh": { "bundle": { "patch": "./cordis.patch.yml" } } }`，零依赖不带 scripts。`cordis.patch.yml` 镜像根仓形态：`- insert:` 下 `- id: dsh-body-cli` / `name: dsh-body-cli`（name 用 npm 包名）。`README.md` 面向用户：link 安装进 body profile 的命令、`add/remove/list` 登记与 `--state/--host-cwd/--map` 语义、TUI 键位与编辑保存（Ctrl+S/放弃/冲突处置）、退出行为与退出码、只读边界与私有目录位置。
- [x] **步骤 4：跑绿** 同命令；Expected: 全 pass；随后提交 `git add adapters/dsh-cli && git commit -m "feat(dsh-cli): native body profile entry, registry and exit contract"`
### Task 10: 反向验收与容器端到端验证
**Files:**
- Create: `adapters/body-console/package.json`、`adapters/body-console/test/reverse-acceptance.test.mjs`、`adapters/dsh-cli/verify/run-e2e.sh`、`adapters/dsh-cli/verify/pty-driver.py`、`adapters/dsh-cli/verify/README.md`
- Test: `adapters/body-console/test/reverse-acceptance.test.mjs`（被根 `npm test` 收集，自包含）
**Interfaces:**
- Consumes: 全部任务产物；隔离容器 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`（本机已有镜像，无外网）。
- Produces: `npm test` 绿 + `verify/run-e2e.sh` 手工执行证据（结果记录进 `verify/README.md`）。
- [x] **步骤 1：写反向验收测试** `reverse acceptance keeps core and packaging boundaries`（预期直接绿，属现有边界守护）：
```js
const root = fileURLToPath(new URL('../../../', import.meta.url));   // 不依赖 cwd
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
assert.equal((pkg.files ?? []).some(f => f.startsWith('adapters')), false);
assert.equal(JSON.stringify(pkg.exports ?? {}).includes('adapters'), false);
// 根包与两个适配器运行时依赖均为空；根入口可 import
assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
for (const sub of ['body-console', 'dsh-cli']) {
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, 'adapters', sub, 'package.json'), 'utf8')).dependencies ?? {}), []);
}
// 实际同步到新建临时空目录并 import 产物入口（sync 会先删除目标，绝不用既有目录；目录建在 /tmp/dsh-body/ 新建子目录，finally 清理）
execFileSync('node', [join(root, 'tools/sync-openclaw-plugin.mjs'), freshTmpSubdir]);
const synced = await import(pathToFileURL(join(freshTmpSubdir, 'openclaw/index.js')).href);
assert.equal(typeof synced.default.register, 'function');          // openclaw/index.js 默认导出插件实例
assert.equal(existsSync(join(freshTmpSubdir, 'adapters')), false);
// core 零 adapters import：根入口 + 各目录，静态与字面动态导入都算（不匹配注释）
const importPattern = /(?:from|import)\s*\(?\s*['"][^'"]*adapters\//;
await import(pathToFileURL(join(root, 'index.js')).href);
for (const file of [join(root, 'index.js'), ...['gateway', 'organs', 'lib', 'ui', 'systems', 'startup', 'openclaw', 'tools'].flatMap(d => listJsFiles(join(root, d)))]) {
  assert.doesNotMatch(readFileSync(file, 'utf8').replaceAll(/\/\/[^\n]*/g, ''), importPattern, file);
}
```
- [x] **步骤 2：确认绿** `node --test adapters/body-console/test/reverse-acceptance.test.mjs`；Expected: 全 pass（反向边界当前成立；实现期被破坏时红灯即回归信号）。**先创建** `adapters/body-console/package.json`（`{ "name": "dsh-body-console", "version": "0.1.0", "private": true, "type": "module" }`，零依赖）再跑测试。
- [ ] **步骤 3：编写 verify 三件套**：`run-e2e.sh` 编排——容器外 `mktemp -d /tmp/dsh-body/dsh-cli-e2e.XXXXXX` 建临时目录、结束后清理；受控源码副本（`git archive` 或白名单复制 adapters 及其相对依赖 `gateway/`、`multibody.js`、`ui/core/`、`json-safe.js`、`lib/` 与根 `package.json` 等实际 import 闭包）经 stdin/`docker cp` 传入容器。容器命令钉死：`docker run --rm --pull=never --network none --cap-drop ALL --security-opt no-new-privileges --user 1000:1000`（无卷、无 `-p`），镜像 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`，全新临时 HOME/DSH_HOME；容器内生成合成多实例多身体存档（含单身体无 `bodies.json`、非法 `bodies.json`、相对/绝对 statePath + `--host-cwd`、`--map` 目录映射与拒绝案例），`dsh plugin --profile body add` link 安装 `adapters/dsh-cli/`；`pty-driver.py` 用 Python `pty` 模块作外部测试驱动（仅测试工具，非产品依赖）驱动真实 PTY，覆盖 §五清单：裸命令非 TTY 退出码 2、`Ctrl+C` 字节脏/净两态退出与退出码 130、TUI 内 EOF 限时退出零写入、终端恢复检查、**刷新期间存档原子替换窗口读到完整旧/新档、缺失/权限/损坏/版本过新错误语义分列、未保存「保存/放弃/继续编辑」三选一默认继续、文本输入模式字母不进全局键**、纯键盘完成编辑全流程（浏览/搜索 → 收藏进草稿 → 编辑标题/分组/标签/顺序/renderer/范围 → 预览 → `Ctrl+S` 保存）后用 `page <id> --json` 对照预览与产物一致、并发终端与手工外部改动拒绝覆盖保留草稿、复制内置页另存、写入失败保留原文件、存档目录全程校验和零改动、§三扩展验收场景 1（手写 `pages/wing-care.json` 零改代码生效）、释放 stdin 后限时干净退出；并发门——同一 HOME/DSH_HOME 下 web profile 在场与离场两态读取同一存档输出逐字节一致。**不复制真实凭据、正式存档或 Web 原始日志进出容器**，证据只留退出码与合成数据对照。`README.md` 记录前置（镜像）、执行命令与结果登记表。（注：三件套已落地，但随着后续主仓演进，`run-e2e.sh` 的 `PAYLOAD_PATHS` 白名单目前缺 `gateway/state-owner.js`、`lib/food-catalog.js`、`lib/intake.ts`，保留未勾。）
- [ ] **步骤 4：执行端到端并留存证据**：运行 `bash adapters/dsh-cli/verify/run-e2e.sh`（手动显式入口，不入 `npm test`）；同时验证 `npm test` 全绿、`npm pack --dry-run --json` 产物 `files[].path` 无任何 `adapters/` 前缀、`node tools/sync-openclaw-plugin.mjs <新建临时空目录>` 后 `node -e "import('<目标>/openclaw/index.js')"` 成功且目标无 adapters。Expected: 清单全过；**关键宿主能力被证伪则停止并如实报告，不降级、不改上游**。（注：`verify/README.md` 仅留 2026-12-13 历史记录，需补齐上步白名单后在当前 HEAD 复跑容器端到端，保留未勾。）
- [x] **步骤 5：提交** `git add adapters && git commit -m "test(dsh-cli): reverse acceptance and isolated container e2e harness"`

## 设计决策速查（实现时按此，不再现场发明）
1. 读档同步进行：本机小文件、CLI 短生命周期，同步读取天然满足「切换即取消」，不引入异步在途状态。
2. 收藏与编辑统一走内存草稿：选中字段/页面后只改草稿并置 dirty，预览同一快照；必须明确 `Ctrl+S` 或模态选择保存才写盘，取消零写入；save 成功更新 baseVersion 并重置 dirty。
3. 排序分组：`order` 缺省按 0，按 group 分组（无 group 入未命名组），组内与组序均按 `(order, 声明序)` 稳定排序；`visible:false` 照常求值输出，隐藏只是 TUI 渲染层行为。
4. 路径授权根 = 登记根 statePath 所在目录 + 各映射 `localDir`；同机无映射实例的额外只读目录须补 `--map` 显式授权（含同路径自映射），越出授权根一律拒绝，无临时绕过。
5. 内置页只读不落盘，`copyOf` 复制另存新 id 后才可编辑；删除整页暂缓（R1 不做）。
6. 编辑器保存冲突后由用户选择另存新名或重新载入，草稿绝不自动丢弃；EOF 取消退出不自动写入。
