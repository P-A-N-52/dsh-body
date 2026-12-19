# 存档、恢复与模块契约 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复当前分支已复现的六个 P0/P1 缺陷，交付读取契约和独立运行接口。

**Architecture:** 一具身体一个写入实例。复用现有 Worker、原子检查点和动作队列；宿主和 HTTP 委托给运行实例。

**Tech Stack:** Node ≥ 22.18，ESM，node:test，内置模块。

**Spec:** `docs/superpowers/specs/2026-12-13-gateway-reliability-design.md` 及其中列出的 Beads 子单。

## Global Constraints

Node ≥ 22.18，ESM，无第三方依赖。每具身体一个 Worker，轮初快照，60 秒一轮，整轮原子提交。兼容 v2/v3，保留既有公开入口。真实 Gateway、临时目录、端口 0、固定 now。修改契约同步中文文档。各任务依序先红后绿，局部验证后集成；最终执行 `npm test`。

## Review Focus

- 重载和失败回滚期间另一个进程也不得取得写权。
- 部分恢复后再次重启不重复补算；首个新在线轮可通知。
- 直传与翻译都要保留已提交回执，拆分不可丢失显式零值。
- 旧存档未决储存和超限库存不得破坏守恒。
- 断开一个适配器不会停止其他消费者，停机时保留诊断入口。

---

### Task 1: 单写入者（.6）

**Files:** 新增 `gateway/state-owner.js`、`test/gateway.state-owner.test.mjs`；修改 `gateway.js`、`gateway/body-admin.js`、`multibody.js`、`docs/gateway-and-scripts.md`。必要时补充 `test/dsh.hot-reload.test.mjs`。

**Interfaces:** `acquireStateOwner(statePath)` 返回规范路径与幂等释放句柄，管理事务可在原实例排空时显式交接同路径所有权；对普通调用禁止重入。保留 `startGateway(options)` 同步返回及 `.ready`。

- [x] 真实双进程并发启动、同进程、软链接与硬链接、异常终止、无效清单和正常 stop、管理端回滚测试。`await assert.rejects(second.ready, {code:'DSH_STATE_IN_USE'})`；持有者已提交的 `assert.equal(receipt.id,'act-a')` 在异常退出重启后仍成立。
- [ ] 运行 `node --test test/gateway.state-owner.test.mjs`，确认当前可双启动。（注：历史跑红步骤，当前 HEAD 已按设计拒绝双启动，保持未勾。）
- [x] 读档前在规范存档旁独立持久 sidecar 用 `node:sqlite` 的 `DatabaseSync`、`BEGIN EXCLUSIVE`，只将 SQLITE_BUSY 映射为明确占用。只用 SQLite 访问锁文件，不删除它。拒绝多硬链接存档；规范路径用于实际原子替换。错误、停止排空后释放。配置、装配、单个与全局重载的直接改档、回滚须有写权；切换存档先保护目标。不得凭路径复用活动写权。只读连接不取写权。
- [x] `node --test test/gateway.state-owner.test.mjs test/gateway.lifecycle.test.mjs test/dsh.hot-reload.test.mjs test/dsh.multibody.test.mjs test/gateway.view.test.mjs` 应通过。记录本地文件系统约束及失败处理。

### Task 2: 有界恢复（.3）

**Files:** `gateway/simulation.js`、`gateway/checkpoint.js`、`test/gateway.regressions.test.mjs`、`docs/gateway-and-scripts.md`。

**Interfaces:** `catchUp(current,nowMs,limit)`、`applyBatch(current,result,batch)` 与 `heartbeatOnce` 共用可序列化剩余恢复信息，旧档无字段照常恢复。

- [ ] 冻结墙钟，10 轮离线、上限 2，测试有无在途批次、连续失败、第二轮失败和重启。真实自动调度停稳后 `assert.equal(state.snapshot.simulatedSeconds,120); assert.deepEqual(state.notifications,[]); assert.deepEqual(applied,['a1'])`，再推进一轮可发通知。（注：`test/gateway.regressions.test.mjs` 的 `recoverySeed` 尚未覆盖 `withInFlight: false` 无在途批次分支，其余用例均已覆盖，保持未勾。）
- [ ] `node --test test/gateway.regressions.test.mjs` 观察原先越限或历史通知。（注：历史跑红步骤，保持未勾。）
- [x] 统一启动与在线重试的恢复路径；在批次提交同一次检查点中消耗预算、跳过多余轮，失败不消耗，原在途批次优先，保留上限 0 语义。保持现有启动失败原子性。校验可选恢复字段；暂停、休眠重锚清理；强制 tick 与自动调度分开测试。
- [x] `node --test test/gateway.{regressions,time,activation-recovery,checkpoint}.test.mjs` 全绿。

### Task 3: 工具提交与翻译约束（.4、.5）

**Files:** `tools.js`、`action-translator.js`、`test/dsh.action-translator.test.mjs`、`docs/gateway-and-scripts.md`。

**Interfaces:** 共享提交后 `recordHistory` 保护；保持 `parseTranslatedPayload` 两个宿主的调用契约。

- [x] 真实历史路径指向目录，直传和翻译分别检查 `assert.equal(first.statusCode,202); assert.equal(retry.statusCode,200); assert.equal(retry.receipt.id,first.receipt.id)` 并仅入账一次。对照食物改饮料和反向改类、显式 0、互斥 `mealKind`、拆分唯一/歧义，断言磁盘载荷 `assert.deepEqual(values,[250,170,30,4,6])` 或 `assert.deepEqual(pendingActionIds,[])`。
- [ ] `node --test test/dsh.action-translator.test.mjs` 确认 EISDIR 与数值不符。（注：历史跑红步骤，保持未勾。）
- [x] 仅捕获提交后辅助历史失败，按动作 ID 和错误码诊断，不记录原始描述，不吞提交错误。目标类型校验前覆盖兼容显式值，保留来源标记；拆分沿用现有 fatG 的唯一同类归属，冲突或歧义触发重译，持续失败拒绝整批。
- [x] `node --test test/dsh.action-translator.test.mjs test/dsh.tools.test.mjs test/openclaw.plugin.test.mjs` 全绿。

### Task 4: 参数与糖原守恒（.8、.9）

**Files:** `lib/parameters.js`、`organs/human-compartments/body-water/water-core.ts`、`gateway/body-worker.js`、`organs/human-organs/liver/glycogen.ts`、`test/gateway.creation.test.mjs`、`test/organs.glucose-gateway.test.mjs`，相关器官 README 和开发指南。

**Interfaces:** 在 `describeModules()` 导入阶段按有效值校验，诊断已挂载参数文件和实际使用的覆盖；保留 `storageRequestG` 单位 g 和既有结算流程。

- [x] `await assert.rejects(createBody(options),/bodyFluid\.deficitScaleMl/); assert.equal(existsSync(path),false)` 针对 0、负数及旧档；正数边界可运行，未挂载或错误键有诊断。高糖初值 99.9/100/已超限、同轮释放、源池不足逐轮 `assert.ok(Math.abs(ledger)<1e-9); assert.ok(glycogenG>=0)`，合规初值 `assert.ok(glycogenG<=100+1e-9)`，旧超限不截断。
- [ ] `node --test test/gateway.creation.test.mjs test/organs.glucose-gateway.test.mjs` 确认建档误放行及库存越界。（注：历史跑红步骤，保持未勾。）
- [x] 体液模块加载即检查正分母，含 v3 冻结值；未消费覆盖只诊断，参考范围与硬约束区分。仅从可请求空间扣除上轮未决 `storageRequestG`，按实付自动释放，保留原有支付、释放与守恒逻辑。
- [x] `node --test test/{parameters,gateway.creation,organs.glucose-gateway,organs.glucose}.test.mjs` 全绿。

### Task 5: 读取契约（.1）

**Files:** 新增 `gateway/reads.js`、`test/gateway.reads.test.mjs`；修改 `gateway/body-worker.js`、`gateway.js`、`organs/human-compartments/blood-oxygen/oxygen.ts`、`organs/human-organs/skeletal-muscle/activity.ts`、`organs/human-compartments/glucose/glucose*.ts`、`organs/human-organs/brain/interoception.ts`、`docs/gateway-operations.md`。

**Interfaces:** 可选 `reads` 声明；`describeModules()` 共用写侧注册表验证；`getSchema()` 增量暴露已声明的消费者和无已知消费者字段，说明试点覆盖范围。

- [x] 创建和恢复分别 `await assert.rejects(...,/consumer.*source.*value/)` 验证缺失、单位冲突；可选来源缺席可运行，存在但非法不得当作缺席。用真实脚本与可观察 IO 对照读取路径 `assert.deepEqual(actual,expected)`，覆盖葡萄糖女性和注射变体，验证查询投影。
- [ ] `node --test test/gateway.reads.test.mjs` 确认装配错误未识别。（注：历史跑红步骤，保持未勾。）
- [x] 声明字段、单位、轮初/上次发布/长期配置、可选 fallback、函数与全快照扫描，葡萄糖按 sinks 生成；旧模块和字符串清单兼容，保留读取顺序和已有 transfer 校验。限定试点，不推导同轮拓扑。
- [x] `node --test test/gateway.{reads,operations,creation}.test.mjs test/organs.modules.test.mjs` 全绿。

### Task 6: 运行视图及独立 Runtime（.2 前置、.14）

**Files:** 新增 `gateway/runtime.js`、`gateway/session-view.js`、`test/gateway.runtime.test.mjs`；调整 `gateway.js`、`gateway/http.js`、`index.js`、`openclaw/plugin.js`、`tools.js`、`test/dsh.index.test.mjs`、`test/openclaw.plugin.test.mjs`、`docs/gateway-and-scripts.md`。

**Interfaces:** 独立 `startBodyRuntime(options)`，显式 `createBodyAdapter(runtime)`；保留 `startGateway` 外观。共享 `submitAction/getSnapshot/getReceipt/getSessionView/subscribe` 与绑定、通知确认，适配器只关闭自己的订阅，生命周期由 owner 管理。

- [x] 先对睡眠中 fatal、重启重新接入、普通降级和休眠测试：`assert.equal(view.sleeping,false)`（fatal），背景、工具、唤醒一致，诊断可用。再对同存档同输入、版本、墙钟和时区比较进程内与 HTTP：`assert.deepEqual(snapshotA,snapshotB); assert.deepEqual(receiptA,receiptB)`；适配器退出后另一个仍可提交、收到成功结算事件。
- [ ] `node --test test/dsh.index.test.mjs test/openclaw.plugin.test.mjs` 观察停机静默；新增运行时测试确认入口缺失。（注：历史跑红步骤，保持未勾。）
- [x] 先收口两个宿主和工具的会话判断；再拆分运行与 HTTP 生命周期，复用单写者。保留原有启动失败及端口冲突时不提交语义，订阅按提交后发布、隔离监听异常。进程内显式共享，第二次独立挂载同档仍按 A 拒绝。
- [x] `node --test test/gateway.{runtime,http,binding,lifecycle,state-owner}.test.mjs test/dsh.index.test.mjs test/openclaw.plugin.test.mjs test/dsh.hot-reload.test.mjs` 全绿，最终在交付目录执行 `npm test`。
