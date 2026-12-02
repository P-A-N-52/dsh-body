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
3. **对齐「轮初快照 + 整轮原子提交」的正确做法**：把 cue 的 ID 快照进 `activeBatch`，与
   `actionIds` 并列，但**只有实时轮**这样做；`applyBatch` 提交成功才删除，`failBatch` 保留
   以便重试。补算轮（`catchUp`）从不携带 cue：在 `catchUp` 入口剥离恢复批次里的 `cueIds`
   （视图级操作，pending 池不动），首个实时轮再投递（§3.2 决策 D2）。提交成功后另留一张**有界已提交去重表**
   （id + digest + 时间戳，独立上限与保留期），使「提交成功后重试」仍返回 200，而不是二次注入
   （§3.2 决策 D1）。
4. **NSFW 门控独立于动作类别表，但两个类别同规则。** `gateway/actions.js` 的 `gate` 以
   *动作类型* 为键；cue 不是动作，无法进入该集合。cue 自带 `category`（产生方提供的信任
   元数据，缺省 `null` 即不门控），`nsfwSexual` / `nsfwLactation` 分别判定并各自返回
   `{ [category]: false }`。**缺 NSFW 包时不 403**——cue 没有 handler 层，缺包时也没有任何
   模块消费它，入队无害；理由与边界见 §3.3。
5. **不建议新增模块元数据用于 cue 能力声明。** 与 `io.actions` 一样广播给所有模块、模块自行
   检查，是最小改动且与既有语义一致；元数据只能用于 `/capabilities` 广告，属于可选的后续收紧。
   **但要正视代价**：原始 cue `text` 会到达**每一个已装载模块**，这是有意的进程内信任边界
   （模块本来就共享快照与进程），不是沙箱。见 §3.1。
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
| 动作准入 | `gateway/actions.js:196-324` | 400 校验 → 幂等 → fatal → paused → dormant → 绑定 → NSFW → handler → 限流 → `effectiveAt` → 202 |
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
- `type`：`'thought' | 'output' | 'input'` 三值枚举，**其它值 400**（§3.4 step 0）；旧文案的
  「≤64」不再适用——枚举天然短于 `maxActionTypeLength`，长度检查留给实现兜底即可。
  **权重不在这里**——`thought 1.0 / output 0.6 /
  input 0.3` 是生理建模参数，应放 sink 模块自己的 `*.parameters.json`（标 `design`），由模块
  按 `type` 映射。Gateway 不做语义解释，否则参数不可稀疏覆盖、不可替换。
- `text`：非空字符串，上限 2000 字符（`http.js` 的 64 KiB 请求体能装下几十条）；超长 400。
- `category`：可选，`null` | `'nsfwSexual'` | `'nsfwLactation'`，**白名单，其它值 400**（防止
  `blocksCue` 对未知值返回 `null` 造成 fail-open，§3.4 step 0）。缺省与显式 `null` 等价
  = 不门控。
  **它是产生方（关键词 matcher / 宿主）声明的信任元数据，不是内容识别结果。** Gateway 没有
  文本分类器，也不会因为 `text` 里出现敏感词就自动改类；分类错了是产生方的责任。反过来，
  标注了 `category` 的 cue 会被门控，标注 `null` 的永远放行——这是刻意的取舍：误标导致的
  泄漏由产生方修，而不是让 Gateway 猜。
- `atWallTimeMs`：输入发生的真实墙钟毫秒，**若给出必须是安全整数**（缺省由 Gateway 以接收时刻
  补齐）。**这是窗内速率（intrusionRate）唯一可用的时间基准**：
  60 秒一轮只能告诉模块「这批 cue 在哪个轮次到达」，`io.dt` 与 `io.simulatedSeconds` 都是轮粒度。

契约要求：`cues` 默认 `[]` 而不是 `undefined`。原因见 §6 的 replay/裸调用风险。

**信任边界（有意如此）。** `io.cues[*].text` 是原始文本，会原样交给**每一个已装载模块**
（同 `io.actions` 的广播语义）。这不是沙箱：所有模块本来就运行在同一个 BodyWorker 进程里、
共享同一份快照，能 `io.read` 全部生理状态。任何声称「只有 sexualResponse 能看到聊天内容」
的设计都不成立。若要收紧，唯一可行路径是 per-module cue 订阅元数据，但那与「不新增模块
元数据」的结论（§1 第 5 条）冲突，且会把 `text` 的可见性从进程边界问题变成配置问题——本审计
明确不做，只要求文档如实写明。

### 3.2 生命周期

```
POST /cues (或 gateway.submitCue)
  → 400 校验/幂等/准入/门控/限流 → 写入 pendingCueIds + cueRecords（commit，reserveForAction 同款）
实时轮次开始 makeBatch
  → cueIds = 全部 pendingCueIds（无 effectiveAt 概念，最早下一轮）
轮次执行 runner.heartbeat({ cues: batch.cueIds.map(id => cueRecords[id].cue), ... })
  → Worker freezeJson 后交给各模块
提交成功 applyBatch
  → cueRecords 转成 committedCueReceipts（有界：id + digest + status + 时间戳）
  → 删除 pendingCueIds / cueRecords 中的对应项；cueIds 写进状态日志
提交失败 failBatch
  → 批次保留（含 cueIds），下次重试用同一批 cue，恰好一次
补算轮（catchUp）
  → 从不出现在 batch 里；见 D2
```

与动作的语义差：动作有 `effectiveAt = max(batchFloor + 60, lastEffectiveAt)` 的跨轮排队；cue
**没有** `effectiveAt`，也不参与 `lastEffectiveAt`。一批 cue 到达后立刻进入下一轮，落单的 cue
不会因为后到动作被推迟。这是刻意的：cue 的时效只有分钟级，排队越久越无意义。

#### 决策 D1：提交成功后仍要幂等 → 保留有界已提交去重表（选 A）

Reviewer 指出原稿矛盾：提交即删与「同 id 同载荷 200 / 异载荷 409」不能同时成立。动作侧的
200/409 依赖 applied receipt 一直在 `checkpoint.actions` 里（`gateway/actions.js:229-248`；
测试在 `tick()` 之后仍能重放，`test/gateway.actions.test.mjs:78-81`）。cue 若提交即删，202
响应丢包后的客户端重试会被当成新 cue，二次注入生理状态——这是数据完整性问题。

**选 A：保留有界已提交去重表。** 理由是 cue 的提交通道（宿主事件 → HTTP/JS handle）本身不可靠，
丢响应是常态而非例外；而「仅排队期间幂等」等于把重复注入的责任推给宿主，宿主无法区分「202
丢了」与「cue 真的又来了一条」，因为它拿到的 id 是自己生成的。

契约：

- 新增 `committedCueReceipts: { [id]: { id, payloadDigest, status: 'committed', receivedAtWallTimeMs,
  committedAtSimulatedSeconds, committedAtWallTimeMs } }`。**只存 digest，不存 `cue` 原文**——
  去重不需要原文，存原文等于把聊天内容永久留在存档里。
- 上限 `maxCommittedCueReceipts`（建议 256）与保留期 `cueRetentionMs`（建议 30 天，与
  `actionRetentionMs` 同值），二者独立于动作的 2000 条。按接收时间滚动淘汰最旧的。
- 入队前先查 `committedCueReceipts`：同 id 同 digest → 200 返回回执（`status: 'committed'`，
  不是 `applied`——cue 没有 applied 语义）；同 id 异 digest → 409。
- 实测体积：一条精简回执 264 B；256 条约 68 KB，512 条约 135 KB。相对 2 MiB 上限可接受，
  且与 pending 池互不挤占。这是「有界」的依据，不是拍脑袋。

#### 决策 D2：补算轮不携带 cue，剥离只是视图级操作（选「保留到首个实时轮」）

`catchUp` 先重放恢复出的 `activeBatch`（`gateway/simulation.js:180-184`），再逐轮 `makeBatch`
（`:206`）。若照原稿字面实现——补算轮 `cues` 传空、`applyBatch` 又删除 `batch.cueIds`——这批
cue 会被静默丢弃，模块从未见过它们。

**明确规定（实现必须照此写）：**

1. **`makeBatch` 在补算路径永远不产生 `cueIds`。** 不是「传空数组」，而是根本不把 pending
   cue 放进批次。任一补算轮提交后 `pendingCueIds` 原样保留。
2. **只在 `catchUp` 入口剥离恢复出的 `activeBatch.cueIds`。** **不放在 `restore()` 组装
   `seeded` 的位置**（`gateway/simulation.js:293-301`）：`restore()` 之后并不一定进 `catchUp`——
   `resumedFromPause` 与 `dormantOnBoot` 两条分支直接沿用 `seeded.activeBatch`
   （`gateway/simulation.js:303-315`），该批次仍会在首个实时轮被 `runHeartbeat` 重放。若在
   `seeded` 处就剥离，这两条分支会**丢掉**原批次里的 cue（批次被改写、又没有补算轮接手）。
   剥离只发生在 `catchUp` 入口，两条不走补算的分支保留 `cueIds`，按原批次重放一次，语义正确。
3. **pending 池是权威，批次里的 `cueIds` 只是视图。** 本契约的模型：`pendingCueIds` 从入队
   到提交一直持有该 id（`cueRecords[id].status === 'queued'`），`activeBatch.cueIds` 是它的
   子集（不变量 3），`applyBatch` 才把 id 从池里移走、转成回执。**在这个模型下剥离批次字段
   不改变 pending 池**，剥离就是 `activeBatch = { ...activeBatch, cueIds: [] }`，不需要回填。
   回填写成幂等并集，仅用于兜住另一种实现选择（`makeBatch` 时就把 cue 从池里摘下）：
   `pendingCueIds = [...new Set([...pendingCueIds, ...strippedCueIds])]`，且结果必须仍与
   `cueRecords` 的 key 集合相等（不变量 1）。**不要用无脑 `push`/`concat`**：重复 id 会被
   不变量 1 的「去重字符串数组」直接拒绝，且会让同一 cue 在一轮里被投递两次。**strip 与
   backfill 都必须幂等**，重启重入不改变状态。
4. **`suppressCues` 不需要作为批次字段存在。** 只要补算轮根本不产生 `cueIds`，就不存在
   「`failBatch` 保留了一个 suppressCues 批次、后续 live 重试继续抑制」的歧义——这正是原稿
   的风险来源。删除 `suppressCues` 这个概念：用「批次是否带 cueIds」区分，而不是用一个会
   粘在批次上的布尔。
5. **首个实时轮投递。** 补算结束、`simulation.start()` 之后第一个 `makeBatch` 看到
   `pendingCueIds` 非空，正常装批。停机前的 cue 因此晚到 `catchUpMinutes` 分钟，但只注入一次。
   若认为「晚到这么久已无意义」，替代策略是补算开始时直接清空 `pendingCueIds` 并把它们
   记成 `failedReason: 'catch-up'`；**本审计推荐保留投递**，因为静默丢弃更难诊断，而 cue 的
   `atWallTimeMs` 仍保留原始时刻，sink 模块可自行判断是否过期。
6. **`reconcile` 一并清理。** `actions.reconcile`（`gateway/actions.js:393-421`）在启动时把
   无 handler 的动作标 failed。cue 没有 handler 概念，`cueReconcile` 只做一件事：剔除
   `pendingCueIds` 中在 `cueRecords` 里不存在的孤立 id（存档损坏时的防御），并把
   `activeBatch.cueIds` 与 `pendingCueIds` 求交（同 `encodeCheckpoint` 的不变量 3）。

### 3.3 NSFW 门控

两个类别走同一函数，形状与 `createCategoryGate.blocks`（`gateway/actions.js:118-122`）一致：

```js
function blocksCue(category, checkpoint) {
  if (category === 'nsfwSexual' && !isNsfwSexualEnabled(checkpoint)) return 'nsfwSexual';
  if (category === 'nsfwLactation' && !isNsfwLactationEnabled(checkpoint)) return 'nsfwLactation';
  return null;
}
// 命中时：
return { statusCode: 403, body: { error: `Cue is disabled when ${blocked} is false`, [blocked]: false } };
```

回执与动作 403 同形（`gateway/actions.js:283-289`）：`{ error, [category]: false }`，只是
`error` 文案换成 `Cue is disabled when ...`。`category: null` 的 cue 不走该函数。

**缺 NSFW 包时的判定（P2 缺口，必须写明）。** 动作侧用 `nsfwPackHandles(type)`
（`gateway/actions.js:147-150`）：`sexualResponse` 已装载，或存在 `physicalActivity` 之外的
声明者时视为包在场。cue 没有「动作类型」也没有 handler，**无法照搬该判定**；但这不该阻止
契约成立，原因有二：

- cue 的语义是「收到输入」，包不在时真正消费 cue 的 `sexualResponse` 模块根本没装载，
  没有任何模块会读它。允许入队是**无害的**：`pendingCueIds` 会在下一个实时轮被消费（没有
  模块读 `io.cues` 时自然无效果），随后提交并进入去重表。
- 唯一的成本是存档里多留一条到下一轮就删的 cue。为一条无消费者的记录做「403 unavailable」
  是过度设计，且会引入「有包/无包」两个 403 文案分支，增加测试矩阵却没有生理意义。

因此：**缺包不 403，`nsfwSexual: true` 且无包时 cue 照常入队（202），由 sink 模块缺席自然
消化**。`nsfwSexual: false` 的 403 照常生效，与包在不在无关。注意这里**与动作的矩阵格不同**，
但差异只在动作侧多出的两道判定，不在开关这一层：

- 动作的 `sex` 由常驻模块 `physicalActivity` 声明（`organs/human-organs/skeletal-muscle/activity.ts:24`
  的 `actionTypes = ['exercise', 'sex', 'stop_exercise']`），所以 handler 存在；
  `nsfwPackHandles`（`gateway/actions.js:147-150`）明确排除 `physicalActivity`，因为没有
  别的声明者、且 `sexualResponse` 未装载时它判定为「包不在」，`gateway/actions.js:272-281`
  返回 403 `{ nsfwModuleLoaded: false }`。
- 动作侧**不存在**「无 handler → 422 先于 NSFW」这条路径：422 在 NSFW 之后
  （`gateway/actions.js:290-298`），不会遮蔽上面的 403。
- cue 没有 handler 层，缺包时也没有任何模块读 `io.cues`，所以只剩开关这一层。

**如果实现者坚持要 `nsfwModuleLoaded: false` 的 403，必须给 `createCueQueue` 注入
`nsfwPackHandles`（或等价的 `hasModule('sexualResponse')`），这会让最小改动清单多一项输入——
本审计不建议，但也不禁止。**

另外三条：

- **与动作门控同源、同生命周期。** `nsfwSexual` / `nsfwLactation` 只在启动时从存档读取
  （`gateway.js:102-107`、`lib/parameters.js:107-166`），运行中改存档不热切换。cue 与动作
  一致，不会出现「动作被拒但 cue 放行」的矩阵格不一致。
- **Worker 侧要有第二道判定。** `/home/pan/桌面/dsh-body-nsfw/organs/human-organs/sexual-response/response.ts:200`
  已经在 heartbeat 里自查 `getNsfwSexualSetting() !== false`，不信任 Gateway。cue 的 sink 模块应保持同一习惯：
  `nsfwSexual` 关时忽略 `category === 'nsfwSexual'` 的 cue，`nsfwLactation` 关时忽略
  `category === 'nsfwLactation'` 的 cue，而不是依赖提交侧一定拦住。
- **不建议给 cue 建第二套类别表。** `nsfwActionCategories` 是动作类型集合
  （`gateway/actions.js:81-109`）；给 cue 复用会污染该元数据的语义（`body-worker.js:57-63`
  会校验「声明必须出现在本模块 actionTypes 里」，cue 无法满足）。用字段级 `category` 最短。

### 3.4 幂等、限流、日志

- **幂等**：`id` + `canonicalJson` digest，与 `gateway/actions.js:9-19,229-248` 同构，但**覆盖
  两个阶段**：排队期间查 `cueRecords`，提交之后查 `committedCueReceipts`（D1）。同 id 同载荷
  → 200（`status` 为 `queued` 或 `committed`）；同 id 异载荷 → 409。**不做**「同 text 去重」——
  用户重复同一句话本就该记两次命中。
- **限流**：独立常量 `maxPendingCues`，建议 128（动作是 1000，但 cue 频率高、单条体积大）。
  超出返回 429 `{ error: 'Too many pending cues' }`。另一层可选用「单轮最大消费数」（如 32），
  防止长文本批量灌入拖慢 heartbeat——但这是可选，不是最小改动。**已提交去重表的 256 条上限
  不参与该限流**：它只影响 id 复用窗口，不影响在途吞吐。
- **裁剪**：`cueRecords` **不进入** `pruneActions`（`gateway/actions.js:49-70`）。它只活到所属
  批次提交，成功后转成精简回执（D1），不留原文。`committedCueReceipts` 由自己的
  `maxCommittedCueReceipts` + `cueRetentionMs` 裁剪，与动作的 2000 条/30 天互不影响。
  **裁剪落点必须写清**：`createCheckpointStore` 的 `prune()`（`gateway/checkpoint.js:423-425`）
  目前只有一个分支 `next.active ? pruneActions(...) : next`，只碰 `actions`；**它不会碰 cue
  字段**。改动只需落在 `prune()` 一处，因为它覆盖全部提交路径：

  - 补算路径在每轮 `applyBatch` 之后**显式**调 `store.prune(...)`
    （`gateway/simulation.js:184,209`，都在 `catchUp` 内），不走 `commit`。
  - 实时轮 `heartbeatOnce()` 走 `store.commit(applyBatch(...))`（`gateway/simulation.js:413`），
    由 `commit` 内部调 `prune`（`gateway/checkpoint.js:428`）。

  具体做法：在 `prune()` 里 `pruneActions` 旁边加上
  `pruneCueReceipts(next, now(), maxCommittedCueReceipts, cueRetentionMs)`，返回
  `{ ...next, actions, committedCueReceipts }`。写入方（`applyBatch`）只负责把回执插进
  `committedCueReceipts`，裁剪统一在 `prune` 一处，和动作一致。淘汰规则与 `pruneActions`
  同构：按 `committedAtWallTimeMs` 降序排，`index >= maxCommittedCueReceipts` 或
  `now - stamp > cueRetentionMs` 的删除。**只裁 `committedCueReceipts`，不裁 `cueRecords`**
  （后者只由 `applyBatch` 迁移走）。
- **日志**：`recordStateCommit` 目前记 `actionIds`（`gateway/logs.js:145-176`）。建议同位置加
  `cueIds`，理由：cue 若改变了生理状态，`changedParts` 会变，但「谁在何时灌了什么」只有 cue
  记录知道。**不记录 `text`** 到 `state-history.jsonl`——日志是滚动 diff、可按
  `GET /logs/state` 读取，原文留在存档/内存即可，避免把聊天内容写进可分享文件。
  **注意提前返回**（P3）：该函数在 `!isInitial && !hasPartChanges && !hasActions` 时直接返回
  `false`（`gateway/logs.js:156`），只加参数不会留下任何记录。必须同时把条件改成
  `&& !hasCues`。语义决策：**有 cue 但无状态变化的轮次也记一条**（`changedParts: {}`、
  `actionIds: []`、`cueIds: [...]`），因为「cue 到达了但没引起变化」正是诊断「权重/门控/模块
  消费」问题最需要的信号；代价是每轮最多一条空 diff 行，受 `maxStateEntries` 滚动约束。
- **准入生命周期（P2-b，本轮修正顺序）**：与动作同源判定，顺序照抄 `gateway/actions.js:229-302`
  （幂等到限流的完整顺序；`:196-227` 是它前面的 payload 校验，对应本节的 step 0）。
  动作的真实顺序是 **400 校验 → 幂等 → fatal → paused → dormant → 绑定 → NSFW → handler →
  限流 → effectiveAt**（`prepareAction` 内 `:196-227` 校验、`:229-248` 幂等、`:250` fatal、
  `:254` paused、`:257` dormant、`:263-271` 绑定、`:272-289` NSFW、`:290-298` handler、
  `:300-302` 限流、`:304-323` effectiveAt 与记录），**不是** `:250-270` 那一段（那只是
  fatal/paused/dormant/绑定四步）。cue 侧去掉 handler 一层与 effectiveAt：

  0. **payload 校验 → 400。** 对齐 `gateway/actions.js:196-227`，逐项断言并按第一处失败返回：
     `structuredClone` 失败或 `assertJsonValue` 抛错 → 400 `{ error: 'Cue must be JSON-safe' }`；
     非对象 → 400 `{ error: 'Expected a JSON object' }`；`id` 缺失或不是非空字符串 → 400
     `{ error: 'Expected a nonempty id' }`，长度 > 256 → 400；`type` 必须是
     `'thought' | 'output' | 'input'` 之一 → 否则 400（**不允许未知 type 通过**）；`text`
     必须是非空字符串，长度 > 2000 → 400；`category` 必须是 `null` / `undefined` /
     `'nsfwSexual'` / `'nsfwLactation'`，**未知 category 一律 400**（理由紧随其后）；
     `atWallTimeMs` 若给出必须是安全整数。最后算 `canonicalJson` digest（失败同样 400）。
  1. **幂等 → 200/409。** 先查 `cueRecords`，再查 `committedCueReceipts`（D1）。**必须是第一步
     准入判断**：已提交的 cue 在后来 `fatal` / `paused` / NSFW 开关关闭时重试，仍应返回 200 与
     原回执，而不是被新状态改写为 503/409/403。动作侧正是这个顺序（`gateway/actions.js:229-248`
     在 `:250` 之前）。
  2. `fatal` → 503 `{ error: 'Body Gateway is halted after a fatal error' }`
  3. `!checkpoint.active` → 409 `{ error: 'Body Gateway is paused', active: false }`
  4. `requireBinding && !checkpoint.boundSessionId` → 409
     `{ error: 'Body Gateway is dormant until bound to a session', dormant: true, boundSessionId: null }`
  5. `checkpoint.boundSessionId` 已存在时校验 `cue.sessionId` 严格等于绑定会话，否则 403
     `{ error: 'Cue sessionId does not match the bound session' }`
  6. NSFW 类别门控（§3.3）→ 403
  7. 限流 → 429

  **未知 category 与未知 type 一律拒绝，不做「归一到 null」的宽容处理。** `blocksCue`
  （§3.3）对除两个已知类目外的任何值都返回 `null` = 放行，于是 `'nsfwsexual'`、
  `'nsfwSexual '`（尾空格）、`'NSFW_SEXUAL'` 这类拼写错误会 silent fail-open——产生方以为
  标注了敏感类目，实际完全绕过门控。因此在 step 0 的 schema 校验里**白名单**：`category`
  只接受 `null` / `undefined` / 两个已知值，其余 400 `{ error: 'Unknown cue category' }`。
  `undefined` 按 `null` 归一（缺省不门控，语义见 §3.1），但**显式 `null` 与缺省以外的任何
  其它值都不静默容忍**。这比「归一 + 记 warn」更安全：warn 在只有 JSONL 日志的实现里不会
  被任何人看到，而 400 会在产生方第一次集成时就暴露。

  **cue 需要 `sessionId`，判定规则与动作完全相同。** 理由：若允许无 `sessionId` 的 cue 绕过
  第 5 步，就能在别人绑定的身体上注入输入——这比动作更隐蔽（动作至少留下回执）。`sessionId`
  与动作一样只是准入校验字段，不进入 `io.cues`，sink 模块看不到它。未绑定时 `requireBinding`
  的 dormant 判定优先，`sessionId` 可为任意非空串。**幂等排在 NSFW 之前**：已被受理的 cue 在
  开关被关掉后重试，应返回原回执而不是 403，避免「开关切换导致同 id 重试语义漂移」；动作侧
  也是同一顺序（`gateway/actions.js:229-248` 先于 `:272`）。

  **`sessionId` 从哪来（实现注意）**：`gateway/actions.js` 的绑定校验在 `prepareAction` 内部
  读 `action.sessionId`。cue 若走 HTTP `POST /cues`，`http.js` 需要像 `/actions` 一样把
  `sessionId` 放进请求体；若走 JS handle，`submitCue` 调用方负责填。两条路径都不新增鉴权。

## 4. 与 io.actions 的边界

| 维度 | `io.actions` | `io.cues`（建议） |
| --- | --- | --- |
| 语义 | 身体**做了**什么（行为） | 身体**收到**了什么信息（想法/发言/输入） |
| 是否回执 | 202 queued + `GET /actions/:id` + applied 状态 | 只做入队确认，无 applied 状态 |
| 时间 | `effectiveAt` 排序、跨轮排队 | 无 `effectiveAt`，最早下一轮 |
| 能力声明 | `actionTypes` 必填，未声明 422 | 不声明；广播给所有模块 |
| NSFW | `nsfwActionCategories` → 类别表 | cue 自身 `category`（信任元数据），两类别同规则，缺包不 403 |
| 幂等 | id + payload digest；记录留 2000 条/30 天 | id + digest；排队期间查 `cueRecords`，提交后查有界 `committedCueReceipts`（256 条/30 天，只存 digest） |
| 准入 | 400 校验 / fatal 503 / paused 409 / dormant 409 / 绑定 403 / 422 无 handler | 同款 400 校验与四项准入（step 0、2–5），`sessionId` 规则完全相同；无 422 一层 |
| 裁剪 | `pruneActions` 保留池 | 不进保留池；回执表独立上限 |
| 谁能产生 | 宿主 `body_act` / HTTP | 宿主事件（见 §6）；当前只有 HTTP/JS handle 确定可用 |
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

已提交回执（D1）的体积单独实测：精简回执（id + digest + status + 三个时间戳）264 B，
256 条约 68 KB、512 条约 135 KB——所以「上限 256 条 + 30 天」只吃掉 3% 存档余量，
不影响 pending 池。

| 文件 | 改动 | 性质 |
| --- | --- | --- |
| `gateway/checkpoint.js` | `emptyCheckpoint` 加 `pendingCueIds: []`、`cueRecords: {}`、`committedCueReceipts: {}`；`encodeCheckpoint` 校验（见下「校验不变量」）；`migrateCheckpoint` 对旧档补三个默认值；**`prune()`（`:423-425`）在 `pruneActions` 旁增加 `pruneCueReceipts`**（`createCheckpointStore` 需新增 `maxCommittedCueReceipts` / `cueRetentionMs` 入参） | 必需 |
| `gateway/cues.js`（新文件，在 `gateway/` scope 内） | `createCueQueue({ store, now, requireBinding = false, maxPendingCues, maxCommittedCueReceipts, cueRetentionMs, isNsfwSexualEnabled, isNsfwLactationEnabled })`：`enqueue`（含 §3.4 的 step 0–7 准入）/ `reconcile` / `stripBatchCues`。**`requireBinding` 不可省**：step 4 的 dormant 判定要用（同 `createActionQueue` 的 `gateway/actions.js:130`） | 必需 |
| `gateway/simulation.js:59-71,74-96,114-150,153-170` | `makeBatch` 在**实时路径**加 `cueIds`（补算路径不产生）；`runHeartbeat` 传 `cues`；`applyBatch` 把 cue 转回执；`failBatch` 保留 | 必需 |
| `gateway/simulation.js:172-220,293-315` | **D2**：仅在 `catchUp` 入口剥离恢复出的 `activeBatch.cueIds`（视图级；若实现装批即摘池则做幂等并集回填）；`catchUp` 的 `makeBatch` 显式不带 cue；`resumedFromPause` / `dormantOnBoot` 分支保留原批次 | 必需（P1-b） |
| `gateway/simulation.js:415` | `recordStateCommit` 调用处加 `cueIds: batch.cueIds ?? []` | 必需 |
| `gateway/logs.js:145-176` | `recordStateCommit` 加 `cueIds` 参数，提前返回条件改 `&& !hasCues`（P3） | 必需 |
| `gateway/body-worker.js:132-145,153-165` | heartbeat 入参加 `cues = []`；`freezeJson(cues)`；`common` 加 `cues` | 必需 |
| `gateway/body-worker.js:225` | legacy `step(snapshot, dt, actions)` 拿不到 cue——建议明确「cue 只对 `heartbeat(io)` 可见」 | 决策 |
| `gateway/http.js:308-311` 附近 | `POST /cues` 路由 + `enqueueCue` 注入；请求体需带 `sessionId` | 可选（宿主可只用 JS handle） |
| `gateway.js:186-189,312-320` | `submitCue(payload)` 暴露到返回对象；`coordinate` 与 `submitAction` 同款 guard | 必需 |
| `action-translator.js` | 不改 | 明确不做 |
| `index.js:342-348` | 宿主事件 → `submitCue`；**不在本 mission scope** | 后续任务 |
| `multibody.js:348-350` | `submitCue(sessionId, payload)` 门面方法；**不在 scope** | 后续任务 |
| `docs/gateway-and-scripts.md` | 契约文档补 `/cues` 与 `io.cues`；**不在 scope** | 后续任务 |

**`encodeCheckpoint` 校验不变量（P3）。** 动作侧已有对应检查（`gateway/checkpoint.js:337-341`
校验 `activeBatch.actionIds ⊆ pendingActionIds`；`:277-317` 校验每条记录的 `id === key`、状态、
digest 类型）。cue 侧补齐：

1. **`cueRecords` 与 `pendingCueIds` 的 key 集合严格相等**，且每条记录 `status === 'queued'`。
   即 `pendingCueIds` 是去重后的字符串数组、每个 id 都存在于 `cueRecords`，同时 `cueRecords`
   里不存在未列在 `pendingCueIds` 中的条目（提交即迁移出两者）。不存在「非 pending 但仍
   queued」的中间态。
2. `cueRecords[id].id === id`，`payloadDigest` 匹配 `^sha256:[a-f0-9]{64}$`，`status === 'queued'`。
3. `activeBatch.cueIds` 为去重字符串数组，且**必须是 `pendingCueIds` 的子集**；补算批次
   （`suppressNotifications: true`）的 `cueIds` 必须为空——否则 D2 被违反，直接在启动时就报错，
   而不是等静默丢 cue 之后才发现。
4. `committedCueReceipts[id].id === id`、`status === 'committed'`、`payloadDigest` 同格式、
   **三个时间戳**（`receivedAtWallTimeMs` / `committedAtSimulatedSeconds` / `committedAtWallTimeMs`）
   均为安全整数；`committedCueReceipts` 与 `cueRecords` 的 key 集合**不相交**。
5. 三个新键都允许缺省（旧档），缺失时按空对象/空数组处理；**不升 `schemaVersion`**（R5）。

## 6. 风险与不确定

**R1（高，已定方案）离线补算与 cue 的语义冲突。** `catchUp` 会按 `catchUpMinutes`（默认 720）
逐轮 replay，最多 720 轮。原稿只写了「`suppressCues` + 传空数组」，但 `catchUp` 先重放恢复出的
`activeBatch`（`gateway/simulation.js:180-184`）再逐轮 `makeBatch`（`:206`）；若 `applyBatch` 仍
删除 `batch.cueIds`，补算轮会删掉模块从未收到的 cue。**已由 §3.2 决策 D2 兜底**：补算路径根本
不产生 `cueIds`，`catchUp` 入口先剥离 `cueIds`（pending 池仍持有它们，剥离是视图级操作）。
剩余风险降为「cue 晚到最多 `catchUpMinutes` 分钟」，`atWallTimeMs` 保留原时刻供 sink 判断过期。
`suppressCues` 作为批次字段**不引入**——用一个会粘在批次上的布尔正是歧义来源。
注意剥离**不能**放在 `restore()`：`resumedFromPause` / `dormantOnBoot` 两条分支（`:303-315`）
不经 `catchUp`，会直接重放该批次，提前剥离等于丢 cue。

**R2（高，未变）宿主事件源未核实。** `index.js:342-348` 只处理 `assistant/message`。要拿到
`thought / output / input` 三档，需要 DSH 的 `user/message` 与推理流事件——本仓库没有引用，
上游事件表未核对。**在核对前不应实现宿主接入**，否则会凭猜测造事件名。这条结论不因本轮修订变化。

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
注意 P3 的第 3 条校验：旧档若恰有 `activeBatch` 且无 `cueIds`，必须视为空数组而不是报错。

**R6（低）HTTP 可见性。** `POST /cues` 若开放，`checkRequest()`（`gateway/http.js:84-108`）的
Host/Origin 校验与 64 KiB 体上限自动适用；不需要额外鉴权，但请求体里 `text` 会进内存存档。
绑定校验要求请求体带 `sessionId`（§3.4 第 5 步），这一点与 `/actions` 一致。

**R7（低）多身体路由。** `createBodyFacade` 当前没有 `submitCue`（`multibody.js:348-363`）。若宿主
按 `sessionId` 注入 cue，必须补门面方法，否则只会落在默认身体或抛错。

**R8（中）已提交回执表的 id 复用窗口。** D1 的 256 条上限意味着：超过 256 条 cue 之后，最早的
id 会被淘汰；此时用同 id 同载荷重试会被当成新 cue 返回 202 并再次注入。**30 天保留期是第二个
淘汰条件，同样是 id 复用窗口**：同一 id 在 `cueRetentionMs` 之后重试，即使未超 256 条也会被
当作新 cue——被时间淘汰的那些回执不再提供幂等。二者取先到者（`index >= max` 或
`now - stamp > retention`）。这与动作侧的「2000 条/30 天之后裁剪，记录被裁剪后同 ID 可能被
视为新动作」是同一类已知边界（`docs/gateway-and-scripts.md:43`）。**契约要求文档如实写明该
窗口**，不要承诺无限期幂等。若产生方需要强去重，应使用全局唯一 id 而不是依赖 Gateway 的保留表。

## 7. 需要改的测试

| 文件（均在 scope） | 新增用例 | 断言要点 |
| --- | --- | --- |
| `test/gateway.actions.test.mjs` | cue 在轮初广播 | `io.cues` 在 heartbeat 中可见、只读、来自同一轮初快照 |
| 同上 | 批次进行中到达的 cue 进下一轮 | 与 `gateway.actions.test.mjs:89-125`（动作进后续批次）同构 |
| 同上 | 失败重试时 cue 恰好重放一次 | 对齐 `gateway.actions.test.mjs:127-177` 的 flaky 模式，断言 cue 不丢不重 |
| 同上 | **提交成功后重试返回 200**（P1-a） | 排队 → `tick()` 提交 → 同 id 同载荷再提交，断言 200 且 `status: 'committed'`；再 `tick()` 断言 sink 的 cue 计数仍为 1。对齐 `test/gateway.actions.test.mjs:78-81` 的 applied 重放断言 |
| 同上 | **提交成功后在 fatal / paused / NSFW 关闭时重试仍返回 200**（P2-1） | 排队 → `tick()` 提交 → 置 `fatal`、置 `active: false`、关 `nsfwSexual` 三种情况下各重试同 id 同载荷，均断言 200 且 `status: 'committed'`；锁定「幂等先于 fatal/paused/NSFW」的顺序 |
| 同上 | **payload 负向用例**（P2-2） | 未知 `category`（`'nsfwsexual'` 等拼写错误）、超长 `text`（> 2000）、缺 `id`、未知 `type`、非 JSON-safe payload 各返回 400，且 `pendingCueIds` 保持不变 |
| 同上 | 同 id 异载荷 409（排队期与提交后各一次） | 覆盖 D1 两个阶段的查表顺序 |
| 同上 | 超限 429 与回执表上限 | `maxPendingCues` 边界；第 257 条提交后最早的 id 退役（R8 的显式断言） |
| 同上 | **重启 + catch-up 恰好一次**（P1-b） | 停机前入队 cue → 带 `catchUpMinutes > 0` 重启 → 断言补算轮 sink 收到的 `io.cues` 全为空、`pendingCueIds` 仍含该 cue、`snapshot.simulatedSeconds` 已推进；随后 `tick()` 一轮，断言 sink 只收到一次 |
| 同上 | **恢复的 activeBatch 剥离 cueIds** | 构造带 `activeBatch.cueIds` 的存档，**走 `catchUp` 路径**重启后断言 `activeBatch.cueIds` 为空、id 仍在 `pendingCueIds`；**另一例走 `resumedFromPause` / `dormantOnBoot` 分支**，断言 `activeBatch.cueIds` 保留，且首个实时轮 sink 恰好收到一次 |
| 同上 | cue-only 轮次产生日志行（P3） | 模块不写状态、只触发 cue，断言 `getStateHistory()` 新增一条 `changedParts: {}` 且 `cueIds` 非空 |
| 同上 | 准入矩阵（P2-b / P2-1） | 400 校验（各负向 payload）/ fatal 503 / paused 409 / dormant 409 / 绑定不匹配 403，逐格断言 body 形状与判定先后 |
| `test/organs.nsfw-dlc-gateway.test.mjs` | `nsfwSexual=false` 时 `category: 'nsfwSexual'` 的 cue 返回 403 且带 `nsfwSexual: false`；`=true` 时放行；`category: null` 不受门控 | 与 `:231-273` 的动作矩阵并列，矩阵格一致 |
| `test/organs.nsfw-dlc-gateway.test.mjs` | **`nsfwLactation=false` 矩阵**（P2-a） | `category: 'nsfwLactation'` → 403 且 `{ nsfwLactation: false }`；`nsfwSexual: true, nsfwLactation: false` 时 sexual cue 放行、lactation cue 拒绝；反向同理 |
| `test/organs.nsfw-dlc-gateway.test.mjs` | 未标注 cue 的负向用例 | `category: null` 在两个开关都关时仍 202，锁定「不是内容识别」 |
| `test/organs.nsfw-dlc-gateway.test.mjs` | 无 NSFW 包时的 nsfw cue 行为 | **断言 202 而非 403**（§3.3 决策），并断言 sink 缺席时状态无变化 |
| `test/dsh.action-translator.test.mjs` | 负向断言：cue 不进入翻译官、不产生 `action-translations.json` 条目 | 锁定 §4 的边界 |

需扩 scope 但本轮未覆盖：`test/gateway.checkpoint.test.mjs`（三个新键的迁移与 §5 五条校验不变量，
含「补算批次的 `cueIds` 必须为空」与 `pruneCueReceipts` 的 256 条 / 30 天两条淘汰路径）、
`test/gateway.logs.test.mjs`（`cueIds` 字段与 `hasCues` 提前返回分支）、
`test/gateway.http.test.mjs`（`POST /cues` 路由与 `sessionId` 校验）。建议在实现任务里一并扩。

## 8. 建议的落地顺序

1. 先定宿主事件源（R2）：核对 DSH 是否有 `user/message` 与推理流事件；没有就停在「HTTP/JS handle 可提交 cue」。
2. 实现 §5 的 Gateway 最小改动 + §7 的测试；`action-translator.js` 保持不动。**顺序上先做
   checkpoint schema 与校验不变量，再做 `makeBatch` 的实时/补算分叉**——D2 的剥离逻辑若晚于
   `applyBatch` 的删除逻辑落地，中间态会真的丢 cue。
3. 再让 `/home/pan/桌面/dsh-body-nsfw/organs/human-organs/sexual-response/response.ts`
   （M56 / M59）消费 `io.cues`，权重与倍率进 `response.parameters.json`。
4. 最后更新 `docs/gateway-and-scripts.md` 与 `organs/**/README.md` 的 `io` 契约段落；文档必须
   同时写明 R8 的 id 复用窗口与 §3.1 的信任边界，否则使用方会高估幂等强度与隐私隔离。

## 9. 本轮修订记录（r1）

针对 review r1 的 p1-2items，补齐以下契约缺口；已确认结论（cue 不复用 `io.actions`、不新增
模块元数据、`action-translator.js` 不改、宿主事件源 R2 未核实）均未改动。

| 编号 | 缺口 | 落点 |
| --- | --- | --- |
| P1-a | 提交即删与 200/409 幂等冲突 | §3.2 决策 D1（有界 `committedCueReceipts`），§3.4 幂等段，§5 回执表体积实测，§7「提交成功后重试」用例，R8 |
| P1-b | `suppressCues` 与 `applyBatch` 删除语义冲突 | §3.2 决策 D2（补算不产生 `cueIds`、`catchUp` 入口剥离），§5 两行改动，§7「重启 + catch-up 恰好一次」「恢复批次剥离」用例，R1 改写 |
| P2-a | `nsfwLactation` 未覆盖、缺包行为不可实现、`category` 语义不清 | §3.3 全部重写（两类别同函数、缺包不 403 及理由），§1 第 4 条，§4 NSFW 行，§7 lactation 矩阵与未标注负向用例 |
| P2-b | cue 准入生命周期缺失 | §3.4 准入矩阵（r2 已扩为 step 0–7，含 `sessionId` 决策），§5 `createCueQueue` 参数，§7 准入矩阵用例 |
| P3 | `recordStateCommit` 提前返回、校验不变量、信任边界 | §3.4 日志段（`hasCues` 与 cue-only 轮次决策），§5「校验不变量」五条，§3.1 信任边界段，§1 第 5 条 |

## 10. 本轮修订记录（r2）

针对 review r2 的 p2-2items 与 9 条 P3。**只改本文档，无产品代码改动**；已确认结论（cue 不复用
`io.actions` 队列、不新增模块元数据、`action-translator.js` 不改、宿主事件源 R2 未核实）以及
r1 的两个 P1 均未 reopen。

| 编号 | 问题 | 落点 |
| --- | --- | --- |
| P2-1 | 准入顺序自相矛盾：列表把 NSFW 放第 5、幂等第 6，正文却说幂等在前；引用的 `gateway/actions.js:250-270` 只覆盖 fatal/paused/dormant/绑定四步 | §3.4 准入段整段重写为 step 0–7：**step 0 payload 校验 → step 1 幂等 → step 2 fatal → step 3 paused → step 4 dormant → step 5 绑定 → step 6 NSFW → step 7 限流**；主体引用改为 `gateway/actions.js:229-302`（幂等到限流），step 0 另引 `:196-227`（payload 校验），并逐段标行号；§2 动作准入行、§4 准入行同步；§7 新增「committed 后在 fatal / paused / NSFW-off 重试仍 200」用例 |
| P2-2 | `blocksCue` 对未知 category 返回 `null` = 放行（fail-open），拼写错误可绕过门控；缺 400 校验 | §3.4 step 0 增加与 `gateway/actions.js:196-227` 对齐的 JSON-safe / id / type / text / category / atWallTimeMs 校验，**未知 category 与未知 type 一律 400**（附 fail-open 论证与「不做归一 + warn」的理由）；§5 `createCueQueue` 补 `requireBinding`；§7 新增 4 个 payload 负向用例 |
| P3-1 | D2 的「回填 pendingCueIds」与不变量 1 及生命周期不一致（字面 append 会造重复 id） | §3.2 D2 第 3 条重写：pending 池是权威、`activeBatch.cueIds` 只是视图，剥离是视图级操作；若实现选择「装批即摘池」，回填必须是幂等并集且结果仍与 `cueRecords` 相等；strip 与 backfill 都必须幂等 |
| P3-2 | 「`restore()` 或 `catchUp` 入口二者等价」对 `resumedFromPause` / `dormantOnBoot` 不成立 | §3.2 D2 第 2 条改写：**只在 `catchUp` 入口剥离**，两条不走补算的分支保留 `cueIds`；R1 补同一条 |
| P3-3 | §1 第 4 条「复用动作侧同一信号源」与 §3.3 缺包不 403 矛盾 | §1 第 4 条已改为「缺包不 403 + 理由见 §3.3」 |
| P3-4 | 原 192 行把动作 403 归因为「无 handler → 422 先于 NSFW」，与代码不符 | §3.3 改写：`physicalActivity` 自声明 `sex`（`organs/human-organs/skeletal-muscle/activity.ts:24`），403 来自 `nsfwPackHandles` 排除它（`gateway/actions.js:147-150,272-281`）；422 在 NSFW 之后（`gateway/actions.js:290-298`） |
| P3-5 | 不变量 1 语义打结 | §5 不变量 1 改为「`cueRecords` 与 `pendingCueIds` 的 key 集合严格相等，且每条记录 `status === 'queued'`」 |
| P3-6 | 不变量 4 写「两个时间戳」，实际三个 | §5 不变量 4 列出 `receivedAtWallTimeMs` / `committedAtSimulatedSeconds` / `committedAtWallTimeMs` |
| P3-7 | §3.3 的 `sexual-response/response.ts` 引用在兄弟仓库，路径不全 | §3.3 改为绝对路径 `/home/pan/桌面/dsh-body-nsfw/organs/human-organs/sexual-response/response.ts`（行 200）；§9 本行不再写半截 `path:line` 形式 |
| P3-8 | `committedCueReceipts` 的裁剪没有落点（`prune()` 只调 `pruneActions`） | §3.4 裁剪段写明落在 `createCheckpointStore.prune()`（`gateway/checkpoint.js:423-425`）并补 `pruneCueReceipts`，说明补算路径显式调 `store.prune`（`gateway/simulation.js:184,209`）、实时轮走 `store.commit`→`prune`（`gateway/checkpoint.js:428`）；§5 改动清单同步补 `prune()` 与 `createCheckpointStore` 入参 |
| P3-9 | R8 只提 256 条上限 | R8 补「30 天 `cueRetentionMs` 同样是 id 复用窗口，二者取先到者」 |
