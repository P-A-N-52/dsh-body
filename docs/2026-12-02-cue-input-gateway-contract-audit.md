# io.cues 非动作输入：Gateway 契约审计

日期：2026-12-02
状态：**只读审计（M57 / S02），不含实现；下文「建议」均为设计目标或尚未实现。**

审计基线：`feat/s02-cue-input-gateway-contract-audit` 的 base `main@73601a5`。已跑
`node --test test/gateway.actions.test.mjs test/dsh.action-translator.test.mjs test/organs.nsfw-dlc-gateway.test.mjs`：
24 pass / 0 fail / 1 skip（skip 为缺 NSFW 包的 sex.exertion 用例）。

## 1. 结论先行

1. **技术上可行且改动面小。** `io` 上下文集中在一处构建（`gateway/body-worker.js:153-165`），
   新增 `io.cues` 只需在 Worker 的 heartbeat 入参里多传一个数组并冻结，`legacyContext` 与
   `inject` 两条路径自动继承。
2. **cue 不能复用 `io.actions` 的队列语义。** 动作有 `effectiveAt`/`lastEffectiveAt` 的跨轮排队、
   `pendingActionIds` 顺序、`actionTypes` 声明与回执表；cue 是「本轮新增的输入」，生命周期只有
   一轮。硬塞进动作队列会把 2 MiB 存档很快吃满（见 §5 实测）。
3. **对齐「轮初快照 + 整轮原子提交」的唯一正确做法**：把 cue 的 ID 快照进 `activeBatch`，与
   `actionIds` 并列；`applyBatch` 提交成功才删除，`failBatch` 保留以便重试。这样失败重试时
   cue 恰好重放一次，不会丢也不会翻倍。
4. **NSFW 门控必须独立于动作类别表。** `gateway/actions.js` 的 `gate` 以 *动作类型* 为键；
   cue 不是动作，无法进入该集合。建议 cue 自带 `category: 'nsfwSexual' | 'nsfwLactation'`，
   Gateway 用已有的 `isNsfwSexualEnabled(checkpoint)` 判定，回执形状沿用现有 403。
5. **不建议新增模块元数据用于 cue 能力声明。** 与 `io.actions` 一样广播给所有模块、模块自行
   检查，是最小改动且与既有语义一致；元数据只能用于 `/capabilities` 广告，属于可选的后续收紧。
6. **`action-translator.js` 不需要改。** cue 不进入 `TRANSLATABLE_ACTION_TYPES`、不产生动作
   回执、不写 `action-translations.json`。这是本轮审计最强的「不做」结论。
7. **最大不确定性在宿主侧，不在 Gateway。** 当前 `index.js:342-348` 只监听
   `session/event` 的 `assistant/message`，且仅用于睡眠唤醒；用户输入与思考流的事件类型
   未在本仓库核实。cue 的来源未定，Gateway 契约再完整也接不上。

## 2. 当前实现的关键位置

| 关注点 | 位置 | 现状 |
| --- | --- | --- |
| io 上下文构建 | `gateway/body-worker.js:153-165` | `common = { read, readPublished, getThermalProfile, actions, dt, simulatedSeconds, wallTimeMs, suppressNotifications, boundSessionId }`；由 `legacyContext` 与 `inject` 两路共享 |
| 轮次入参 | `gateway/body-worker.js:132-145` | `heartbeat({ snapshot, actions, dt, ... })`，`freezeJson(actions)` 只读冻结 |
| 批次快照 | `gateway/simulation.js:59-71` | `makeBatch` 用 `actions[id].effectiveAt <= targetSimulatedSeconds` 选本轮动作 |
| 轮次执行 | `gateway/simulation.js:74-96` | `runner.heartbeat({ snapshot, actions: batch.actionIds.map(...), dt, simulatedSeconds: batch.targetSimulatedSeconds, ... })` |
| 原子提交 | `gateway/simulation.js:114-150` | `applyBatch` 统一写 `snapshot` / `pendingActionIds` / `actions` / `notifications` / `wallTimeMs`，`activeBatch` 置空 |
| 失败保留 | `gateway/simulation.js:153-170` | `failBatch` 只增 `attempts`/`lastError`，批次与动作 ID 全部保留 |
| 离线补算 | `gateway/simulation.js:172-220` | `catchUp` 逐轮 `makeBatch` + `suppressNotifications: true` |
| 动作准入 | `gateway/actions.js:196-324` | 校验 → 幂等 → active/binding → NSFW → handler → 限流 → `effectiveAt` |
| 动作上限 | `gateway/actions.js:7,300-302` | `maxPendingActions = 1000`，超出 429 |
| NSFW 门 | `gateway/actions.js:111-124,272-289` | `createCategoryGate.blocks(type, checkpoint)`，只吃动作类型 |
| 存档 schema | `gateway/checkpoint.js:386-399` | `emptyCheckpoint` 无 cue 字段；`encodeCheckpoint:319-342` 校验 `activeBatch` |
| 存档迁移 | `gateway/checkpoint.js:201-219` | 不拒绝未知顶层键，但也不会补默认值 |
| HTTP 路由 | `gateway/http.js:270-273,308-311` | `/capabilities`、`/actions`；请求体上限 64 KiB（`:6`） |
| 状态日志 | `gateway/logs.js:145-176` | 只记 `changedParts` + `actionIds`，cue 本身不进日志 |
| 宿主事件 | `index.js:342-348` | 仅 `assistant/message`，只做睡眠唤醒 |
| 动作翻译 | `action-translator.js:519,985-1002` | 工具 schema 只枚举 `TRANSLATABLE_ACTION_TYPES` |

## 3. io.cues 最小契约（建议）

### 3.1 形状

```js
io.cues === [ { id, type, text, category, atWallTimeMs } ]   // 永远存在，默认 []
```

- `id`：非空字符串，≤256（对齐 `maxActionIdLength`），用于幂等与审计。
- `type`：`'thought' | 'output' | 'input'`，≤64。**权重不在这里**——`thought 1.0 / output 0.6 /
  input 0.3` 是生理建模参数，应放 sink 模块自己的 `*.parameters.json`（标 `design`），由模块
  按 `type` 映射。Gateway 不做语义解释，否则参数不可稀疏覆盖、不可替换。
- `text`：非空字符串，建议上限 2000 字符（`http.js` 的 64 KiB 请求体能装下几十条）。
- `category`：可选，`null` | `'nsfwSexual'` | `'nsfwLactation'`。缺省 `null` = 不门控。
- `atWallTimeMs`：输入发生的真实墙钟毫秒。**这是窗内速率（intrusionRate）唯一可用的时间基准**：
  60 秒一轮只能告诉模块「这批 cue 在哪个轮次到达」，`io.dt` 与 `io.simulatedSeconds` 都是轮粒度。

契约要求：`cues` 默认 `[]` 而不是 `undefined`。原因见 §6 的 replay/裸调用风险。

### 3.2 生命周期

```
POST /cues (或 gateway.submitCue)
  → 校验/门控/幂等/限流 → 写入 pendingCueIds + cueRecords（commit，reserveForAction 同款）
轮次开始 makeBatch
  → cueIds = 全部 pendingCueIds（无 effectiveAt 概念，最早下一轮）
轮次执行 runner.heartbeat({ cues: batch.cueIds.map(id => cueRecords[id].cue), ... })
  → Worker freezeJson 后交给各模块
提交成功 applyBatch
  → 删除 batch.cueIds 对应记录；pendingCueIds 过滤；cueIds 写进状态日志
提交失败 failBatch
  → 批次保留（含 cueIds），下次重试用同一批 cue，恰好一次
```

与动作的语义差：动作有 `effectiveAt = max(batchFloor + 60, lastEffectiveAt)` 的跨轮排队；cue
**没有** `effectiveAt`，也不参与 `lastEffectiveAt`。一批 cue 到达后立刻进入下一轮，落单的 cue
不会因为后到动作被推迟。这是刻意的：cue 的时效只有分钟级，排队越久越无意义。

### 3.3 NSFW 门控

在 Purpose 与动作同层（`gateway/actions.js:272-289` 的对照物）判定：

```js
if (cue.category === 'nsfwSexual' && !isNsfwSexualEnabled(checkpoint)) {
  return { statusCode: 403, body: { error: 'Cue ... is disabled when nsfwSexual is false', nsfwSexual: false } };
}
```

三点必须写清：

- **与动作门控同源、同生命周期。** `nsfwSexual` / `nsfwLactation` 只在启动时从存档读取
  （`gateway.js:102-107`、`lib/parameters.js:107-166`），运行中改存档不热切换。cue 与动作
  一致，不会出现「动作被拒但 cue 放行」的矩阵格不一致。
- **Worker 侧要有第二道判定。** `sexual-response/response.ts:200` 已经在 heartbeat 里自查
  `getNsfwSexualSetting() !== false`，不信任 Gateway。cue 的 sink 模块应保持同一习惯：门控
  关时忽略 `category === 'nsfwSexual'` 的 cue，而不是依赖提交侧一定拦住。
- **不建议给 cue 建第二套类别表。** `nsfwActionCategories` 是动作类型集合
  （`gateway/actions.js:81-109`）；给 cue 复用会污染该元数据的语义（`body-worker.js:57-63`
  会校验「声明必须出现在本模块 actionTypes 里」，cue 无法满足）。用字段级 `category` 最短。

### 3.4 幂等、限流、日志

- **幂等**：`id` + `canonicalJson` digest，与 `gateway/actions.js:9-19,229-248` 同构。
  同 id 同载荷 → 200 返回当前记录；同 id 异载荷 → 409。**不做**「同 text 去重」——用户重复
  同一句话本就该记两次命中。
- **限流**：独立常量 `maxPendingCues`，建议 128（动作是 1000，但 cue 频率高、单条体积大）。
  超出返回 429 `{ error: 'Too many pending cues' }`。另一层可选用「单轮最大消费数」（如 32），
  防止长文本批量灌入拖慢 heartbeat——但这是可选，不是最小改动。
- **裁剪**：cue 记录**不进入** `pruneActions`（`gateway/actions.js:49-70`）。它只活到所属批次
  提交，成功后删除；失败重试期间保留。这样不需要 30 天保留策略，也没有「裁剪后同 id 变新 cue」
  的歧义。
- **日志**：`recordStateCommit` 目前记 `actionIds`（`gateway/logs.js:145-176`）。建议同位置加
  `cueIds: batch.cueIds`，理由：cue 若改变了生理状态，`changedParts` 会变，但「谁在何时灌了
  什么」只有 cue 记录知道。**不记录 `text`** 到 `state-history.jsonl`——日志是滚动 diff、可按
  `GET /logs/state` 读取，原文留在存档/内存即可，避免把聊天内容写进可分享文件。

## 4. 与 io.actions 的边界

| 维度 | `io.actions` | `io.cues`（建议） |
| --- | --- | --- |
| 语义 | 身体**做了**什么（行为） | 身体**收到**了什么信息（想法/发言/输入） |
| 是否回执 | 202 queued + `GET /actions/:id` + applied 状态 | 只做入队确认，无 applied 状态 |
| 时间 | `effectiveAt` 排序、跨轮排队 | 无 `effectiveAt`，最早下一轮 |
| 能力声明 | `actionTypes` 必填，未声明 422 | 不声明；广播给所有模块 |
| NSFW | `nsfwActionCategories` → 类别表 | cue 自身 `category` 字段 |
| 幂等 | id + payload digest + 2000 条/30 天保留 | id + digest，批次提交即删 |
| 谁能产生 | 宿主 `body_act` / HTTP | 宿主事件（见 §6） |
| 生理用途 | 建立状态机（如 `sex` 建立 `remainingSexMin`） | 只调制目标/张力，不建立行为状态机 |

**cue 不能替代动作。** 性唤起仍由 `sex` / `orgasm` 动作与释放判据
（`lib/sexual-release.js:71-101`）驱动；cue 只应调制 `arousalMm` 的目标值或欲望张力。否则
「没有说话也能高潮」这类无输入状态机会成立。这条边界对 M59（低强度前戏曲线）是关键：cue 提供
「不新增动作类型」的第三条路径，但不能取代 `sex` 的持续刺激计时。

## 5. 最小改动清单与实测依据

实测（`body-modules.json`，46 部位，空存档）：boot 存档 4 407 B；单条 cue 记录
（36 字符 id + 112 字符 text + digest + 状态字段）约 795 B。2 MiB 上限、扣掉
`reserveForAction` 的 64 KiB 后，**约 2 600 条 cue 就会顶满存档**。若 cue 走 2000 条保留下限，
一条也不剩余量。这是「cue 不进 `pruneActions` 保留池」的硬理由。

| 文件 | 改动 | 性质 |
| --- | --- | --- |
| `gateway/checkpoint.js` | `emptyCheckpoint` 加 `pendingCueIds: []`、`cueRecords: {}`；`encodeCheckpoint` 校验（id 非空、唯一、`status` 只有 `queued`）；`migrateCheckpoint` 对旧档补默认值 | 必需 |
| `gateway/cues.js`（新文件，在 `gateway/` scope 内） | `createCueQueue({ store, now, maxPendingCues, isNsfwSexualEnabled, isNsfwLactationEnabled })`：`enqueue` / `reconcile` | 必需 |
| `gateway/simulation.js:59-71,74-96,114-150,153-170` | `makeBatch` 加 `cueIds`；`runHeartbeat` 传 `cues`；`applyBatch` 删除已提交 cue；`failBatch` 保留 | 必需 |
| `gateway/body-worker.js:132-145,153-165` | heartbeat 入参加 `cues = []`；`freezeJson(cues)`；`common` 加 `cues` | 必需 |
| `gateway/body-worker.js:225` | legacy `step(snapshot, dt, actions)` 拿不到 cue——建议明确「cue 只对 `heartbeat(io)` 可见」 | 决策 |
| `gateway/http.js:308-311` 附近 | `POST /cues` 路由 + `enqueueCue` 注入 | 可选（宿主可只用 JS handle） |
| `gateway.js:186-189,312-320` | `submitCue(payload)` 暴露到返回对象；`coordinate` 与 `submitAction` 同款 guard | 必需 |
| `gateway/simulation.js:172-220` | `catchUp` 期间 `suppressCues: true`，离线补算不消费 cue | 必需（见风险） |
| `action-translator.js` | 不改 | 明确不做 |
| `index.js:342-348` | 宿主事件 → `submitCue`；**不在本 mission scope** | 后续任务 |
| `multibody.js:348-350` | `submitCue(sessionId, payload)` 门面方法；**不在 scope** | 后续任务 |
| `docs/gateway-and-scripts.md` | 契约文档补 `/cues` 与 `io.cues`；**不在 scope** | 后续任务 |

## 6. 风险与不确定

**R1（高）离线补算重复注入。** `catchUp` 会按 `catchUpMinutes`（默认 720）逐轮 replay，最多
720 轮。若 cue 在停机前入了队，补算第一轮消费它，语义上是「720 分钟前的想法现在生效」。更糟的是
补算失败重试时批次保留，cue 会在每次重试里再进一次 `io.cues`。必须 `suppressCues: true` 并在
补算轮把 `cues` 传空数组（与 `suppressNotifications` 完全同款，`gateway/simulation.js:75,181,206`）。

**R2（高）宿主事件源未核实。** `index.js:342-348` 只处理 `assistant/message`。要拿到
`thought / output / input` 三档，需要 DSH 的 `user/message` 与推理流事件——本仓库没有引用，
上游事件表未核对。**在核对前不应实现宿主接入**，否则会凭猜测造事件名。

**R3（中）旧 `step()` 路径。** `gateway/body-worker.js:225` 的 `step(snapshot, dt, actions)`
没有 `io` 对象，cue 天然不可见。若已有第三方模块用 `step`，它们不会因为 cue 而报错，但也拿不到。
文档需明说：cue 只对 `heartbeat(io)` 可用。

**R4（中）裸调用 `heartbeat({...})` 的测试。** `test/organs.*.test.mjs` 多处直接 import 器官模块
并手工拼 `{ read, actions, dt, ... }`（例如 `test/organs.hydration.test.mjs:11`）。这类调用不经过
`body-worker.js`，`io.cues` 会是 `undefined`。因此**契约必须规定 sink 模块写 `io.cues ?? []`**，
或在本轮就把所有裸调用补上 `cues: []`。`tools/replay.mjs:129,200` 走 `runner.heartbeat` 与
`module.heartbeat`（legacy 分支），前者安全、后者不安全，同样需要 `?? []`。

**R5（中）存档兼容。** `checkpoint()` 测试辅助函数（`test-support/harness.mjs:16-33`）不含 cue
字段；所有现有测试的 seed 都会走 `migrateCheckpoint`。只要迁移补默认值且 `encodeCheckpoint`
允许缺省，就不需要升 `schemaVersion`（与 `nsfwSexual` 的加法方式一致，`gateway/checkpoint.js:125-126`）。

**R6（低）HTTP 可见性。** `POST /cues` 若开放，`checkRequest()`（`gateway/http.js:84-108`）的
Host/Origin 校验与 64 KiB 体上限自动适用；不需要额外鉴权，但请求体里 `text` 会进内存存档。

**R7（低）多身体路由。** `createBodyFacade` 当前没有 `submitCue`（`multibody.js:348-363`）。若宿主
按 `sessionId` 注入 cue，必须补门面方法，否则只会落在默认身体或抛错。

## 7. 需要改的测试

| 文件（均在 scope） | 新增用例 | 断言要点 |
| --- | --- | --- |
| `test/gateway.actions.test.mjs` | cue 在轮初广播 | `io.cues` 在 heartbeat 中可见、只读、来自同一轮初快照 |
| 同上 | 批次进行中到达的 cue 进下一轮 | 与 `gateway.actions.test.mjs:89-125`（动作进后续批次）同构 |
| 同上 | 失败重试时 cue 恰好重放一次 | 对齐 `gateway.actions.test.mjs:127-177` 的 flaky 模式，断言 cue 不丢不重 |
| 同上 | 同 id 同载荷 200 / 异载荷 409 / 超限 429 | 对齐动作的幂等断言（`:53-87`） |
| `test/organs.nsfw-dlc-gateway.test.mjs` | `nsfwSexual=false` 时 `category: 'nsfwSexual'` 的 cue 返回 403 且带 `nsfwSexual: false`；`=true` 时放行；`category: null` 不受门控 | 与 `:231-273` 的动作矩阵并列，矩阵格一致 |
| `test/organs.nsfw-dlc-gateway.test.mjs` | 无 NSFW 包时 nsfw cue 的行为 | 建议与动作一致地 403（cue 没有 handler 概念，不能 422） |
| `test/dsh.action-translator.test.mjs` | 负向断言：cue 不进入翻译官、不产生 `action-translations.json` 条目 | 锁定 §4 的边界 |

需扩 scope 但本轮未覆盖：`test/gateway.checkpoint.test.mjs`（schema 迁移与 `encodeCheckpoint`
校验）、`test/gateway.logs.test.mjs`（`cueIds` 字段）、`test/gateway.http.test.mjs`（`POST /cues`
路由）。建议在实现任务里一并扩。

## 8. 建议的落地顺序

1. 先定宿主事件源（R2）：核对 DSH 是否有 `user/message` 与推理流事件；没有就停在「HTTP/JS handle 可提交 cue」。
2. 实现 §5 的 Gateway 最小改动 + §7 的测试；`action-translator.js` 保持不动。
3. 再让 `sexual-response/response.ts`（M56 / M59）消费 `io.cues`，权重与倍率进
   `response.parameters.json`。
4. 最后更新 `docs/gateway-and-scripts.md` 与 `organs/**/README.md` 的 `io` 契约段落。
