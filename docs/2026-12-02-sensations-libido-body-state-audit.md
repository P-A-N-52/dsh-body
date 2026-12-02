# S03 sensations / libido / body_state 只读审计（M58）

- **审计基线 commit：`73601a5`**（`Merge branch 'feat/physical-nsfw-switch-dual-mode-b55'`）。
- **主仓工作区存在并发未提交改动**（`index.js`、`organs/human-organs/brain/notify.ts`、`tools.js` 与未跟踪 `docs/organ-hormone-signal-matrix.md`）：本审计不读取、不引用其内容，结论对提交后的代码可能漂移。

**只读审计，不改产品代码。** 本文判断“这件事在当前 HEAD 上是什么样、能插在哪、值不值得做”，不是批准实现。事实来源按 `AGENTS.md`：代码（必要时对照测试）> `docs/gateway-and-scripts.md` > 已批准设计 > 计划文档。

**结论先说：** `nsfw` 分类门控在 sensations 链路上是**并集语义**，是一个已在五个消费端实测到的泄漏，**建议做**（源头按类别置 0 + 五个调用点共用同一纯函数判据）；`desireTension` 加权进 `libidoMm` **暂缓**（无实现、无下游消费者、无证据）；把 `sexualHeat` / `nippleTension` / `sexualIntrusion` 内置进 `brainNotify` 的 17 项**不做**（应由产出部位通过 `sensations` 声明）。

---

## 0. 范围与未核实项

**审计对象**（mission scope 原文）：`organs/human-organs/brain/interoception.ts`、`notify.ts`、`wake-evaluation.ts`（同链路消费端，顺带核对）、`tools.js`、`interoception.parameters.json`、`brain/README.md` 与相关测试；并核对内容仓 `dsh-body-nsfw` 的 `sexual-response/response.ts`。

**先声明的未核实项：**

1. **`sexualHeat` / `nippleTension` / `sexualIntrusion` 在当前代码中不存在。** 对主仓（排除 `.git`）与 `dsh-body-nsfw` 分别全文搜索这三个词、`desireTension`、`thoughtLoad`、`intrusionRate`，**两侧均零命中**；`sexual-response/response.ts` 也不写 `sensations`（只写 `arousalMm` / `phase` 等 8 个字段）。所以本文关于这三个感受的 schema、阈值、文案都是**设计提案**，不是“改造现有实现”。关键词审计（`docs/2026-12-02-keyword-cue-matcher-audit.md`，仅在**未合并的 M56 分支**上；合并前是死链）也已确认 `desireTension` 是 greenfield。
2. **没有真实 DSH 会话证据。** 本文所有数字来自模块级 heartbeat 复现（`io.read` 注入 + 直接调 `heartbeat`），不是 Gateway 端到端，也不是人体或宿主验证。
3. **没有跑 `npm test`。** 纯文档改动按 `AGENTS.md` 不必跑；基线测试是 mission 早期轮次在 `73601a5` 上跑的 `node --test test/organs.interoception.test.mjs test/organs.brain-notify.test.mjs test/dsh.tools.test.mjs test/extensible-body.gateway.test.mjs`，**143 / 143 通过**。本次提交前未重跑。
4. 三个感受的**类别归属**（尤其 `nippleTension` 算 `lactation` 还是 `sexual`）是产品决定，本文给建议值并标注。

---

## 1. 结论摘要

| 方向 | 判断 | 一句话理由 |
| --- | --- | --- |
| sensations 的 nsfw 分类门控（`interoception` 源头按 `category` 置 0） | **做（Do）** | 当前并集语义已在 `interoception` / `notify` / `wake-evaluation` / `heart` / `body_state` 五处产生可复现实泄漏；抽一条纯函数判据，五个调用点共用（`heart` 因残部位冻结必须自己再判，见 §6.1）。 |
| `sleepBacklog` 回放前按当前门控过滤 | **做（Do）** | 已实测：both-on 睡下的条目在两类开关全关后自然醒仍原样播报。 |
| `body_state` / `formatBodyFeelingsContext` 按类别过滤、`focus` 泛化 | **做（Do）** | 已实测：lactation-only 下 `focus:'nsfw'` 说“平静”，系统提示却注入“乳头胀、性侵入念头”；自定义部位 `focus` 退化成全身。 |
| `desireTension` 新字段/新局面，并加权进 `libidoMm` | **暂缓（Defer）** | 无实现、无证据；DLC 不读 `libidoMm`，加权只改三处读数文案，不驱动 `arousalMm`。给出参数化候选与权重表供下一 mission 决策。 |
| `sexualHeat` / `nippleTension` / `sexualIntrusion` 的 schema 与文案 | **做（Do，落在产出部位）** | 由写出方（DLC `response.ts` 或未来的念头部位）写进自己的 `sensations`，带 `category`；`interoception` 只透传，不改 17 项内置表。 |
| 把三感受内置进 `brainNotify` 的 17 项 | **不做（Don't）** | 破坏 DLC 可插拔与“感受由产出部位声明”的边界；且它们不是 `interoception` 能算的生理读数。 |
| 关键词/文本直接驱动 `libidoMm` 或唤醒 | **不做（Don't，本轮）** | `io.actions` 无到达时间戳、文本入口不存在；与 M56 结论一致，先解决入口再谈权重。 |

---

## 2. 当前实现：sensations 数据流与门控语义

### 2.1 数据结构（当前 HEAD）

`interoception.collectExtensibleInputs`（`organs/human-organs/brain/interoception.ts:354-397`）扫描**除自身外**所有部位：

```text
part.sensations[key] = {
  intensityMm: number,        // 必填，钳位 0–100
  urgent?: boolean,           // 紧急标记（≥65 mm 即视为 crisis，见 §2.4）
  nsfw?: boolean,             // 仅一个布尔，没有 category
  discomfort?: boolean,       // 并入 discomfort（超出 onset 70 mm 部分）
  contextText?: string,       // 清醒/普通文案
  wakeText?: string,          // 3 档或 urgent 文案
}
```

`interoception` 把它重写为 `sensations[`${partId}.${key}`]`，保留 `intensityMm` / `urgent` / `nsfw` / `contextText` / `wakeText`，**丢掉 `discomfort`**（已并入 `discomfortMm`）。`sensations` **不在** `interoception` 的 `fields` 声明里（`interoception.ts:605-632`），只在有条目时条件写入（`:995`）；`unit` 为 `1` 的对象值字段有先例（`mammary-glands/milk.ts:140` 的 `pendingEjections`）。

**关键缺口：条目只有 `nsfw: true|false`，没有“属于 sexual 还是 lactation”。** 因此所有消费端只能做并集判断。

### 2.2 门控矩阵（实测，`73601a5`）

构造：两个部位共写三条 `nsfw: true` sensation（`sexualResponse.sexualHeat` 95 mm、`sexualResponse.sexualIntrusion` 70 mm、`mammaryGlands.nippleTension` 90 mm + `urgent: true`），跑 `interoception.heartbeat`：

| 配置 | `libidoMm`（男性 `testosteroneRelative=1.0`） | `interoception.sensations` |
| --- | --- | --- |
| sexual-only（`nsfwSexual:true`, `nsfwLactation:false`） | 50.0 | **三条全保留** |
| lactation-only（`false` / `true`） | 0.0 | **三条全保留** |
| both-on | 50.0 | 三条全保留 |
| both-off | 0.0 | `undefined`（全部丢弃） |

`interoception.ts:665-667` 把两个开关先取 `||` 成 `nsfwEnabled`，`:729` 传给 `collectExtensibleInputs`；`:372` 只用这一个布尔判断 `continue`。**这就是泄漏源头。** 文档当前把它写成预期行为：`brain/README.md:896` “标记 `nsfw: true` 的扩展感受按两个类别的并集门控（任一类别开启即显示，两类均关闭时屏蔽）”。

### 2.3 `libidoMm` 当前方程

`organs/human-organs/brain/interoception.ts:833-851`（文档版 `brain/README.md:450`）：

```text
endocrineLibidoMm =
  testes 已加载 ? clamp(100 × (testosteroneRelative − 0.5), 0, 100)
  : ovaries 已加载 ? clamp(20 + 48 × ((max(0, E2 − 120) / 700)^0.75)
                            − 1.15 × max(0, P4 − 4), 0, 100)
  : 0
libidoMm = nsfwSexualEnabled
  ? clamp(endocrineLibidoMm
          + 0.25 × max(0, wantingMm − 25)
          − 0.45 × satietyMm
          − 0.7  × max(0, prolactinNgMl − 15)
          − (0.5 × discomfort + 0.5 × hypoglycemiaMm + 0.35 × max(0, stressMm − 25)), 0, 100)
  : 0
```

实测基线：女性静息（E2 140 / P4 1.3，`wanting=25`，`PRL=15`）**23.336**；男性静息 **50.00**；男性 `wanting=100` **68.75**。`interoception.parameters.json` 共 43 条参数，**没有一条 libido 相关**；`brain/README.md:705` 明确写 `libidoMm` 不新增参数。

**`libidoMm` 的消费者（共 3 处，全部只读）：**

| 消费者 | 位置 | 用途 | 门控 |
| --- | --- | --- | --- |
| `wake-evaluation` | `wake-evaluation.ts:232` | 重要唤醒候选（睡眠期超阈值） | 仅 `nsfwSexualEnabled` 时加入候选表 |
| `brainNotify` | `notify.ts:714` | 3 档文案：2 档“心底有些隐隐的悸动与渴望”、3 档“渴望与冲动变得十分强烈”；resolved “一度有些悸动” | `nsfwSexualEnabled` |
| `tools.body_state` | `tools.js:754`、`800-804` | 45 / 65 / 85 mm 三档文案 | `nsfwSexualEnabled` |

**`dsh-body-nsfw` 的 `sexual-response/response.ts` 不读 `libidoMm`**（全文 grep 无命中），`arousalMm` 只由 `sex` 动作的 `sexIntensity` 驱动。因此“念头/欲望升高 → 自动唤起”在当前架构里**不存在**，加权重只影响三处读数和文案。

### 2.4 阈值与文案（`sensations` 共用一套，不按 key 分）

| 机制 | 值 / 行为 | 位置 |
| --- | --- | --- |
| 分档 | `marked = 65 mm`、`strong = 85 mm`；`40 mm` 为水位复位线 | `brain/README.md:881`、`notify.ts` 的 `levelOf` |
| 滞回 | 水位存 `0 / 2 / 3`；`<40` 清零、`40–64` 锁定不复位、`3→2` 允许步降 | `brain/README.md:884` |
| urgent | `urgent: true` → `tier='emergency'`，强制 `mode:'wake'`；`heart` 用 `urgent && intensityMm >= 65` 判危机 | `notify.ts:1002-1012`、`heart.ts:70-79` |
| 文案选择 | `level 3` 或 (`level 2 && urgent`) → `wakeText ?? contextText`；`level 2` → `contextText` | `notify.ts:760-770` |
| resolved 文本 | `` `曾${stripped}` `` | `notify.ts:1010` |
| 高危清单 | `involuntaryVoid`、`dyspnea>=90`、`heat/cold>=85`、`hypoglycemia>=85`、`systolic<78`、扩展 `urgent:true`、达 `wakeAtLevel` | `brain/README.md:882` |

---

## 3. 五个泄漏点（全部实测）

### L1 源头：`interoception` 并集门控

见 §2.2。`interoception.ts:372`：

```js
if (rawEntry.nsfw === true && !nsfwEnabled) continue;
```

**后果不只是“多显示一条文案”**：带 `discomfort: true` 的 sexual 类感受在 lactation-only 下仍并入 `discomfort`。mission 早期轮次实测（`sexualResponse.sensations.sexualHeat` 95 mm + `discomfort:true`）：

| 配置 | `discomfort` | `libidoMm` |
| --- | --- | --- |
| lactation-only | **83.33** | 0.0 |
| sexual-only | 83.33 | 58.3 |
| both-on | 83.33 | 58.3 |
| both-off | 0.00 | 0.0 |

`discomfort` 再以 `0.5 ×` 进入 `libidoMm` 的惩罚项，并经 `autonomic.painDiscomfortThresholdMm=70` / `painSympatheticGain=0.8` 轻微抬高交感（83.33 时交感约 3.12，量级有限）。**影响方向确认，量级有限，但语义错误。**

### L2 `notify` 镜像方向：并集门控

`notify.ts:735-770` 的 `observeExtensibleSensations(io, nsfwEnabled)`，`:752` 同一句并集判断；调用点 `notify.ts:1315` 传入 `nsfwSexualEnabled || nsfwLactationEnabled`。

实测（`mammaryGlands.nippleTension`，90 mm，`urgent:true`，带 `wakeText`）：

| 配置 | 通知 |
| --- | --- |
| sexual-only | **1 条 `wake`**：“乳头一阵阵发胀收紧，像被牵扯。” |
| lactation-only | **1 条 `wake`**（同上） |
| both-on | 1 条 `wake` |
| both-off | 0 条 |

即：**泌乳类感受在 sexual-only 下会发紧急唤醒**，反之亦然。

### L3 `wake-evaluation`：同一并集门

`wake-evaluation.ts:247-259`，`:252`：

```js
if (rec.nsfw === true && !(nsfwSexualEnabled || nsfwLactationEnabled)) continue;
```

它直接读 `interoception.sensations` 决定 `emergencyIds` / `importantIds`（`urgent && >=65` → emergency），再驱动 `sleep` 的 `wakeEvent`。因此 lactation 类 `urgent` 感受在 sexual-only 下可触发“重要/紧急”唤醒判定。

### L4 `heart`：紧急危机路径完全不做 nsfw 门控

`organs/human-organs/heart/heart.ts:57-81` 的 `hasEmergencyCrisis` 直接读 `interoception.sensations`，只判 `urgent === true && intensityMm >= 65`，**不看 `nsfw`，也不看类别**。

实测（sleeping / deep，男性，入睡心率基线）：

| 配置 | 睡眠心率（有泄漏感受） | 睡眠心率（无该感受） |
| --- | --- | --- |
| sexual-only | **141.4** | 54.6 |
| lactation-only | **141.4** | 54.6 |
| both-on | 141.4 | 54.6 |
| both-off | 54.6 | 54.6 |

即：一个本应被关闭类别的 `urgent` 感受会让睡眠心率翻倍以上——这是五个泄漏点里**生理后果最重**的一条。

### L5 `sleepBacklog`：陈旧文本跨开关回放

`notify.ts` 在睡眠期把 `clause` / `resolvedClause` 原样写进 `session.sleepBacklog`（`notify.ts:1444-1482`，`resolvedClause: `曾${stripped}`` 在 `:1010`），条目结构**不含 `nsfw` 也不含类别**（`SleepBacklogEntry`，`notify.ts:62-74`；`normalizeSleepBacklog` `:550-581` 也只保留 `extensibleKey`）。唤醒摘要 `formatWakeSummaryText`（`:1114-1150`）按存档回放，**不再过任何门控**。

实测：

1. both-on、轻睡，积累 `ext:sexualResponse.sexualIntrusion`（70 mm，2 档）→ backlog 条目 `level:2`、`resolvedClause:"曾一阵性侵入念头浮起"`。
2. 改成 `nsfwSexual:false, nsfwLactation:false`，自然醒。
3. 通知文本：`身体感受：已经自然睡醒，脱离了睡眠状态；睡着期间曾出现过曾一阵性侵入念头浮起，后来已经平复。`

**两点**：(a) 泄漏确认；(b) 文案出现 `曾出现过曾…` 的重复，是 `formatWakeSummaryText` 对已带 `曾` 前缀的 `resolvedClause` 再拼“曾出现过”导致，属低优先级文案 bug，顺手可修。

### L6（附带）`body_state` 的聚焦与上下文矛盾

`tools.js:328-378` 的 `collectCustomSensations(parts, nsfwEnabled)` 在 `:342` / `:359` 用同一个并集布尔；`:847` 传入 `nsfwSexualEnabled || nsfwLactationEnabled`。聚合后又按 `partId` 作为 `area` 直接 `push`（`tools.js:849-859`），所以 `sexualResponse` / `mammaryGlands` 下的自定义感受只能靠“部位名”被聚焦命中，而 `focus` 走的是固定别名表 `FOCUS_AREA_ALIASES`（`tools.js:62-169`）。

实测（`nsfwSexual:true, nsfwLactation:true`）：

| focus | 结果 |
| --- | --- |
| `all` | 3 条：`mammaryGlands` urgent 乳头胀、`sexualResponse` strong 小腹潮热、`sexualResponse` marked 性侵入念头 |
| `sexual` | **只有** `libidoMm` 的“心底隐约浮现温热渴望”，**不含** sexualResponse 下的自定义感受 |
| `mammary` / `lactation` | “胸部感觉轻松平稳，没有明显发胀”（只读 `mammaryGlands.fullnessMm`，**忽略** `nippleTension`） |
| `nsfw` | 同 `sexual`，说“当前处于平静休息状态” |
| 自定义部位 `wings` | `focus` 被解析成 `all`，返回全身感受（`mappedArea` 未命中且 `hasCustomPart` 为真时走 `tools.js:1003-1011` 的全身分支） |

lactation-only 下矛盾最明显：`focus:'nsfw'` 返回“当前处于平静休息状态，没有明显的兴奋或胀痛感”，而同一快照的 `formatBodyFeelingsContext`（`tools.js:1083-1098`，硬编码 `focus:'all'`，被 `index.js:400-419` 拼进系统提示）注入 `[身体背景感受] 当前清醒静息；乳头一阵阵发胀收紧，像被牵扯；小腹泛起一阵潮热；一阵性侵入念头浮起；…`。**同一轮、同一份快照，两个入口互相打脸。**

---

## 4. `desireTension` 如何加权进 `libidoMm`（暂缓，给候选）

### 4.1 现状

`desireTension` 不存在。当前与“欲望”最近的量是 `reward.wantingMm`（0–100 mm，`reward.ts` 维护），已以 `0.25 × max(0, wanting − 25)` 进入 `libidoMm`。把 `desireTension` 再加一项，等于**在同一个方程里放两个语义重叠的欲望项**，需要先说清区别：

- `wantingMm` 是**中枢奖赏驱动**（多巴胺样“想要”，无对象、无文本）；
- `desireTension` 若定义为**带对象的性念头张力**（由文本/情境诱发），二者可共存，但必须写清“谁写、谁读、何时衰减”。

### 4.2 单写者与落点

`libidoMm` 的唯一写者是 `interoception`（`interoception.ts` 只写自己的部位）。因此：

- **推荐**：`desireTension` 由**产出部位**写在自己的状态里（例如 DLC `sexualResponse` 新增只读字段，或独立的“念头”部位），`interoception` 以软读方式 `io.read(...)` 拿轮初值——与 `sexualResponse.arousalMm` 完全同构，不破坏单写者。
- **不推荐**：让 `interoception` 自己维护 `desireTension` 状态。那会让它从“软读汇聚器”变成“有输入的写者”，且与“感受由产出部位声明”的边界冲突。
- **不做**：由 `brainNotify` 写。它是提醒策略，不是生理读数。

`interoception` 读不到该部位时按 0（与 `reward` 缺失同构），不新增防御分支。

### 4.3 候选权重（供决策，不是实现）

形式与现有项一致：`+ w × max(0, desireTension − t)`。下表按实测内分泌基线（女 23.34 / 男 50.00，其余项中性）算增量：

| `w` | `t` | `d=60` 增量 | `d=100` 增量 | 女性结果 @60 / @100 | 男性结果 @60 / @100 |
| --- | --- | --- | --- | --- | --- |
| 0.25 | 25 | +8.75 | +18.75 | 32.1 / 42.1 | 58.8 / 68.8 |
| 0.25 | 40 | +5.00 | +15.00 | 28.3 / 38.3 | 55.0 / 65.0 |
| 0.35 | 25 | +12.25 | +26.25 | 35.6 / 49.6 | 62.3 / 76.3 |
| 0.35 | 40 | +7.00 | +21.00 | 30.3 / 44.3 | 57.0 / 71.0 |
| 0.50 | 25 | +17.50 | +37.50 | 40.8 / 60.8 | 67.5 / 87.5 |
| 0.50 | 40 | +10.00 | +30.00 | 33.3 / 53.3 | 60.0 / 80.0 |

读法：`libidoMm` 的消费档位是 45 / 65 / 85 mm（`body_state`）与 65 / 85 mm（`brainNotify`、`wake-evaluation`）。**女性基线 23.3，要越过 45 档至少需要 `+21.7`；男性基线 50 已经在第一档。** 若希望“中等念头（60）不改变读数、强念头（100）才进第二档”，`w = 0.25, t = 40` 是唯一在男性身上也只到 65.0 的组合；`w = 0.5, t = 25` 会把女性直接推到 40.8（临界 45 档）且男性 87.5（越 85 紧急档），明显过冲。

**建议参数（若下一 mission 落地）**：放 `interoception.parameters.json`，ID `interoception.libido.desireGainMmPerMm`（默认 0.25，范围 `[0, 1]`）与 `interoception.libido.desireThresholdMm`（默认 40，范围 `[0, 100]`），`status: "design"`、`source: null`、`note` 写明“无文献支持，纯工程占位”。参数文件计数不变（`test/parameters.test.mjs:250` 断言 56 个文件），但 `brain/README.md` 的参数表需 `sync-organ-parameters.mjs --write` 同步，`:705` 的“不新增参数”表述要改。

### 4.4 何时暂缓解除

三个前置条件同时满足才值得做：(1) 有产出部位真的写 `desireTension`（否则参数永远读 0）；(2) 有至少一个消费者能区分“有念头”和“没念头”（目前只有三处文案，且 DLC 不读）；(3) 有证据或明确的产品口径说明“念头强度→欲望增量”的方向与量级。**当前三条都不满足。**

---

## 5. 三个感受的 schema / 阈值 / 文案（落在产出部位）

### 5.1 建议 schema

在现有 `sensations` 条目上加一个可选字段：

```text
category?: 'sexual' | 'lactation'   // 新增；仅 undefined 视为 legacy（并集语义）
```

- `interoception` 只透传 `category`，不解释；
- 门控判据**唯一**定义为（`§6.1` 的 `isSensationVisible`，五个调用点共用）：
  - `nsfw !== true` → 可见；
  - `category === 'sexual'` → 看 `nsfwSexual`；
  - `category === 'lactation'` → 看 `nsfwLactation`；
  - `category === undefined` → legacy 并集（任一类别开启即可见）。这是唯一的兼容分支，避免破坏第三方模块与现有 `test/dsh.tools.test.mjs:715` 的 `customOrgan.secret` 用例；
  - **`category` 为任何其他值（未知字符串、`null`、非字符串）→ `return false`（丢弃该条）**。理由：拼写错误的模块不该让整轮作废，也不该因“猜不到类别”就被并集放行；丢弃是唯一同时满足这两点的行为。
- 未知 `category` **不记录计数、不抛错、不发通知**：没有消费者，只写进 README 的“未建模/兼容”段。
- **语义分叉是不允许的**：`§6.1` 的纯函数是唯一实现，五个调用点都必须调用它，不得再内联判断。

### 5.2 三个感受的建议定义

| key | 建议 `category` | 写出方 | 建议强度口径 | `urgent` | 文案方向 |
| --- | --- | --- | --- | --- | --- |
| `sexualHeat` | `sexual` | DLC `sexualResponse`（读 `arousalMm` / 激素） | `clamp(arousalMm, 0, 100)` 或独立 0–100 代理；与 `arousalMm` 同源时**不要**再作为独立生理量宣称 | 否 | context：“小腹泛起一阵潮热。”；wake：与 arousal 同档不单独发 |
| `nippleTension` | `lactation`（产品待定） | `mammaryGlands`（读 `fullnessMm` / 排乳等待） | `clamp(fullnessMm, 0, 100)` 或充血代理 | 仅“突发剧痛/被牵扯”级 | context：“乳头一阵阵发胀收紧。”；wake：“乳头一阵阵发胀收紧，像被牵扯。” |
| `sexualIntrusion` | `sexual` | 未来的“念头”部位（依赖 M56 的文本入口） | 0–100 张力/负荷代理 | 否（念头本身不该触发紧急惊醒） | context：“一阵性侵入念头浮起。”；wake 同文 |

**注意**：`sexualIntrusion` 的 `urgent` 建议**恒为 false**。实测中给它 `urgent:true` 会让 `heart` 把睡眠心率推到 141.4；念头/心理事件不该走“危机”通道。这属于产品口径，必须显式写进 README，而不是留给默认值。

### 5.3 阈值

沿用 65 / 85 / 40 mm 共用档位，不新开一套。理由：`notify` 的 `levelOf`、`sensationLevels` 水位、`body_state` 的 `bandOf`（`tools.js:246`）都是共用常量；为三个 key 单独开阈值要改三处并新增参数，没有证据支撑。

---

## 6. 源头置 0 与消费端分层的具体改法（建议，不是本次实现）

### 6.1 一条判据，五个调用点

新增一个纯函数（建议 `lib/nsfw-gating.js`，或并入 `lib/parameters.js` 的既有 NSFW 段）：

```js
// 入参是已解析的布尔，不在纯函数里读全局配置，便于单测
export function isSensationVisible(entry, { nsfwSexual, nsfwLactation }) {
  if (entry?.nsfw !== true) return true;
  if (entry.category === 'sexual') return nsfwSexual === true;
  if (entry.category === 'lactation') return nsfwLactation === true;
  if (entry.category === undefined) return nsfwSexual === true || nsfwLactation === true; // legacy 并集
  return false; // 未知 category：丢弃，不猜类别
}
```

判据的完整语义（与 §5.1 一致，不允许分叉）。**注意第一行是 `category` 之外的前置条件**：

| 条件 | 行为 |
| --- | --- |
| `nsfw !== true` | **`true`（可见，与 `category` 无关）** |
| 以下各行只适用于 `nsfw === true` | — |
| `category === undefined`（字段缺失） | legacy 并集：`nsfwSexual \|\| nsfwLactation` |
| `category === 'sexual'` | 仅 `nsfwSexual` |
| `category === 'lactation'` | 仅 `nsfwLactation` |
| `category` 为 `null` / 其他字符串 / 非字符串 | **`false`（丢弃）** |

即：`{ nsfw: false, category: 'bogus' }` 在两个开关都关时仍然**可见**（`nsfw !== true` 直接返回 `true`）；`{ nsfw: false }` 同理。分类只对 `nsfw: true` 的条目生效。

五个调用点全部换成它：

| 文件 | 现在 | 改为 |
| --- | --- | --- |
| `interoception.ts:356/372` | 传 `nsfwEnabled: boolean` | 传 `{ nsfwSexual, nsfwLactation }`；`:372` 用 `isSensationVisible` |
| `notify.ts:735/752/1315` | 传并集布尔 | 传两个布尔；`observeExtensibleSensations` 内用同一函数 |
| `wake-evaluation.ts:252` | 内联并集 | 用同一函数 |
| `tools.js:328/342/359/847/941` | 传并集布尔 | 传两个布尔；`collectCustomSensations` 内用同一函数 |
| `heart.ts:70-78` | 不看 `nsfw`、不看类别 | 用同一函数（覆盖“残部位冻结”组合，见下） |

**最后一个调用点是 review r1 的修正**：早期版本认为 `heart` 可以只依赖上游过滤，但残部位仍留在快照里（见下），所以 `heart` 也必须判一次。

**`heart.ts` 怎么办？** 它读的是 `interoception` 已提交的产物。

先看“上游过滤就够”的假设是否成立：源头置 0 后，**仍在运行的 `interoception`** 产出的 `sensations` 里不会出现被关闭类别的条目，`heart` 的 `urgent` 判断自然干净。但这个假设只覆盖 `interoception` 在跑的情况：

- `gateway/simulation.js:299` 恢复存档时是 `parts: { ...reconciled.snapshot.parts, ...loadedParts }` —— **未在清单里的残部位仍留在快照中**；
- `gateway/body-worker.js:147-149` 的 `read(id)` 按 `Object.hasOwn(snapshot.parts, id)` 取值 —— 只要快照里有该部位就能读到；
- 因此“清单移除 `interoception` 但保留 `heart`”时，`heart` 仍能读到**冻结的** `interoception.sensations`（值停在最后一次提交），`heart.ts:70-78` 仍可据此触发危机（实测同一路径可把睡眠心率推到 141.4）。

所以两条可选路径：

1. **（推荐）给 `heart` 加第二道门**：`hasEmergencyCrisis` 在遍历 `sensations` 时调用同一个 `isSensationVisible`。这样“残部位冻结”组合也安全；代价是多一个调用点，但**不是多一套判据**，因为用的是同一个纯函数。
2. **保持单点门控 + 写清依赖**：在 `brain/README.md` 明确“`heart` 的 sensations 危机判定依赖 `interoception` 与 `heart` 同清单加载；移除 `interoception` 后 `heart` 会按冻结感受继续判定”。当前三份主清单都含 `interoception`（`body-modules.json` 的 `scripts[36]`，即 **1-based 第 37 条、文件第 40 行**），所以**不是即时 bug**，但必须显式记录，否则未来做 DI 变体会踩。

本文选 **1**：既然已经抽了纯函数，多一个调用点的成本远低于“依赖组合正确”这种口头契约；`§6.1` 的表格因此把 `heart.ts:70-78` 也列为调用点。若产品不接受在 `heart` 再判一次，则必须同时落地路径 2 的 README 依赖说明，二者不能都不做。

### 6.2 `sleepBacklog`

`SleepBacklogEntry`（`notify.ts:62-74`）加可选 `nsfw?: true` 与 `category?: 'sexual' | 'lactation'`，在 `notify.ts:1471-1482` 写入时从 candidate 带上；`formatWakeSummaryText` 调用前（`:1568-1573`）按当前开关 `filter` 一次。**该 filter 必须调用 §6.1 的 `isSensationVisible`，不得内联新判据**——否则 `sleepBacklog` 会变成第六个门控点。旧存档条目没有这两个字段 → `category === undefined` 走 legacy 并集，一觉醒来 backlog 即清空，泄漏窗口有界。

### 6.3 `body_state`

- `collectCustomSensations` 按 `category` 过滤，并在条目里带上 `category`；
- `buildBodyFeelingsSummary` 的 `mappedArea` 分支（`tools.js:1017-1050`）改为：
  - `mappedArea === 'sexual'` → 包含 `area === 'sexual'` **或** 条目 `category === 'sexual'` 的自定义感受；
  - `mappedArea === 'mammary'` / `'lactation'` → 包含 `area === 'mammary'` **或** `category === 'lactation'`；
  - `mappedArea === 'nsfw'` → 两者并集；
  - `hasCustomPart` 时不再落到 `focus:'all'`：过滤 `item.partId === trimmedFocus`，为空再给 steady 文案。
- `formatBodyFeelingsContext` 保持 `focus:'all'`（系统提示要全身背景），但因为它走同一个 `collectCustomSensations`，过滤后自动干净。

---

## 7. 测试与文档需要改什么

### 7.1 必加/必改测试

| 测试文件 | 现状（已核对） | 应加/应改用例 |
| --- | --- | --- |
| `test/organs.interoception.test.mjs` | `:972` 已有 `interoception aggregates extensible organ discomfortMm and sensations without breaking legacy snapshots`——测扩展 sensations 的透传与 `discomfort` 聚合，**不覆盖 `category`**；`:1314` 已有 `libidoMm follows nsfwSexual while mammaryFullnessMm follows nsfwLactation independently`（分类独立，覆盖 `sexualArousalMm` / `libidoMm` / `mammaryFullnessMm`，但**不含 `sensations`**）；`:1279` 是 **legacy 总开关用例**（同一次设置 `nsfw:false` 与 `nsfw:true`，覆盖的是旧 `nsfw` 总开关而非分类矩阵） | 扩展 `:1314` 或新增：四门控矩阵下 `sensations` 的保留/丢弃；带 `discomfort:true` 的 cross-category 条目在关闭类别下**不进** `discomfort`；**unknown-category 单测**（`category: 'bogus'` → 不出现；`category: null` → 不出现；`category` 缺失 → legacy 并集可见） |
| `test/organs.brain-notify.test.mjs` | `:1300-1352` 只测 `nsfw:false` / `nsfw:true`（legacy 总开关），用的是 `custom.arousal` 单条 | 同上矩阵，断言 `notifications.length` 与文本；`nippleTension` 在 sexual-only 下**不发** wake、在 lactation-only 下发；unknown-category 不发通知 |
| `test/organs.brain-notify.test.mjs` | 无 sleepBacklog 跨开关用例 | both-on 睡下积累 2 档条目 → 全关 → 自然醒，断言文本**不含**该条目 |
| `test/organs.sleep.test.mjs`（已 import `evaluateSleepTransition`）或新增 `test/organs.wake-evaluation.test.mjs` | **现有测试无 `sensations` 断言，也无任何测试检查 `emergencyIds`**——`:245-259` 的扩展分支（`:252` 并集门，即 L3 泄漏点）完全没有测试覆盖 | **恢复/新增该用例**：lactation 类 `urgent` 在 sexual-only 下**不进** `emergencyIds`；sexual 类 `urgent` 在 lactation-only 下同理；unknown-category 既不进 `emergencyIds` 也不进 `importantIds`；同时断言 `nsfw:false` 的条目照常进入（前置条件 `nsfw !== true`） |
| `test/organs.heart.test.mjs` | **已存在（274 行）**，10 个用例，均无 sensations 危机用例 | **扩展现有文件**：深睡 + cross-category `urgent` 条目 → 心率不被抬高；再覆盖“残部位冻结”形态（`interoception` 只作为快照里的旧 `sensations` 提供） |
| `test/dsh.tools.test.mjs` | `:1339` 已有 `body_state focus redaction and feelings follow the per-category switches`，覆盖按类别的 focus **屏蔽**；`:715` 的 `customOrgan.secret` 是 legacy 并集用例 | 扩展 `:1339`：`focus:'sexual'` 要包含 `sexualResponse` 下的**自定义 sensation**（现在只测内置 `arousalMm`/`libidoMm`）；`focus:'mammary'` 含 `nippleTension`；自定义部位 `focus` 只返回该部位（现在是全身）；`formatBodyFeelingsContext` 在 lactation-only 下**不含** sexual 条目 |
| `test/extensible-body.gateway.test.mjs` | 291 行、无 `focus` / `body_state` 断言 | 至少一条端到端：自定义部位写带 `category` 的 sensation → `body_state` 按类别可见 |

**注意**：`test/organs.interoception.test.mjs:1314` 与 `test/dsh.tools.test.mjs:1339` 已经证明“分类独立”在**内置读数**与 **focus 屏蔽**两层是对的；本文不是要求重写它们，而是把 `sensations` 与自定义感受这两层补上。**不要把已有用例当成缺口重复添加。**

### 7.2 文档同步清单

- `organs/human-organs/brain/README.md`
  - `:407` `libidoMm` 行（若加 `desireTension` 项）
  - `:450` 方程（同上）
  - `:705` “`libidoMm` 均不往 `interoception.parameters.json` 新增参数”——若采纳 §4.3 参数则改写
  - `:881` `sensations` schema：加 `category?`
  - `:896` “NSFW 门控”段：把“并集门控”改成分类语义 + legacy 兼容说明
  - **新增依赖说明（review r1 要求）**：`heart` 的 sensations 危机判定依赖 `interoception` 同清单加载。若 `interoception` 被移出清单但 `heart` 保留，快照里仍有冻结的 `interoception.sensations`（`simulation.js:299` + `body-worker.js:147-149`），`heart` 会照旧判定。实现选择“给 `heart` 加同一纯函数门”则说明该风险已消解；选择“单点门控”则必须写明这一行为。
  - **未知 `category` 语义**：`category === undefined` 才是 legacy 并集；`null` / 未知字符串 / 非字符串一律丢弃（`isSensationVisible` 返回 `false`）。写进 README，避免第三方模块调试时找不到原因。
  - `:808` / `:878` 概述里的“非标扩展 `sensations`”措辞
- `docs/gateway-and-scripts.md:26`（`body-state.json` 行）：残部位段落说“`interoception` 等软读会继续按种子值报出唤起读数”。分类门控后，**被关闭类别的 sensations 不再透传**，需补一句区分“冻结的 `arousalMm` 读数”与“扩展感受”。
- DLC 仓 `organs/human-organs/sexual-response/README.md`：若 `response.ts` 开始写 `sensations`，字段表与“未建模”段要同步；`response.parameters.json` 若新增参数，`dsh-body-nsfw/test/organs.sexual-response.test.mjs:88-123` 的“恰好 6 个参数 ID”断言必须同步。
- 参数文件计数：`test/parameters.test.mjs:250` 断言 56 个文件；只有**新增** `*.parameters.json` 才需要改，往 `interoception.parameters.json` 加参数不影响计数。

---

## 8. 风险与不确定

1. **行为变化对用户可见**：分类门控后，只开一个类别的用户会少看到一批感受（含紧急唤醒）。这是修正而非回归，但需在 README 的版本说明里点明，避免被当成“感受消失”报障。
2. **`category === undefined` 的第三方条目仍走并集**：残留泄漏面存在，但只影响未声明类别的新模块；内置与 DLC 必须显式声明。未知字符串按 §5.1 直接丢弃，不再并集放行。
3. **旧存档 `sleepBacklog` 无法追溯过滤**：条目没有类别，只能按 legacy 并集回放；一次醒来后清空，窗口有界。
4. **`heart` 与残部位冻结**：“`interoception` 不在清单、`heart` 在”时，快照里仍保留冻结的 `interoception.sensations`（`simulation.js:299` + `body-worker.js:147-149`），`heart` 会照旧判定危机。这正是 §6.1 给 `heart` 加第二道门的理由；若不加门，必须在 README 写明该依赖组合的行为。当前三份主清单都含 `interoception`（`body-modules.json` 的 `scripts[36]`，即 **1-based 第 37 条、文件第 40 行**），不构成立即 bug。
5. **未知 `category` 直接丢弃**：拼错的模块会静默看不到自己的感受（无日志、无计数）。这是刻意的取舍（不因第三方错误让整轮作废，也不并集放行），但需在 README 写清，避免调试时找不到原因。
6. **`desireTension` 的语义重叠**：与 `reward.wantingMm` 的关系未定义；在没有产出部位之前加权重参数，等于给一个永远读 0 的旋钮。
7. **`nippleTension` 的类别归属**：算 `lactation` 会让它在只开 `nsfwSexual` 时消失，但乳头感受在性场景里也合理。**这是唯一需要产品拍板的分类项。**
8. **未验证**：真实 Gateway 端到端、真实 DSH 会话、任何人体证据。本文所有阈值都是 `policy` / `design`，不能写成生理常数。

---

## 附：本文引用的代码位置

| 主题 | 位置 |
| --- | --- |
| `sensations` 汇聚与并集门控 | `organs/human-organs/brain/interoception.ts:354-397`（`:372` 判据）；`:665-667`、`:729` |
| `sensations` 条件写入、不在 `fields` | `interoception.ts:605-632`、`:995` |
| `libidoMm` 方程 | `interoception.ts:833-851`；文档 `brain/README.md:450` |
| `notify` 并集门控 | `notify.ts:735-770`（`:752`）、`:1315` |
| `notify` 分级与文案 | `notify.ts:760-770`、`:1002-1012`、`:1010`（`resolvedClause`） |
| `sleepBacklog` 写入/回放 | `notify.ts:62-74`、`:550-581`、`:1444-1482`、`:1568-1573`、`:1114-1150` |
| `wake-evaluation` 并集门 | `wake-evaluation.ts:247-259`（`:252`） |
| `heart` 危机路径 | `organs/human-organs/heart/heart.ts:57-81` |
| `body_state` 聚合与聚焦 | `tools.js:328-378`（`:342`/`:359`）、`:847-859`、`:937-943`、`:978-985`、`:1017-1050`、`:1083-1098` |
| 系统提示注入 | `index.js:400-419` |
| `sensations` schema 与并集说明 | `brain/README.md:881`、`:896` |
| `libidoMm` 消费档位 | `brain/README.md:407`；`notify.ts:714`；`wake-evaluation.ts:232`；`tools.js:754`、`:800-804` |
| 参数文件计数断言 | `test/parameters.test.mjs:250` |
| DLC 不读 `libidoMm`、不写 `sensations` | `dsh-body-nsfw/organs/human-organs/sexual-response/response.ts`（全文 grep 无命中） |
| 相关测试现状 | `test/organs.interoception.test.mjs:972`（extensible sensations 聚合，不含 category）、`:1279`（legacy 总开关，同测 `nsfw:false` 与 `true`）、`:1314`（分类独立，内置读数）；`test/organs.brain-notify.test.mjs:1300-1352`（legacy 总开关）；`test/organs.sleep.test.mjs`（已 import `evaluateSleepTransition`，无 `sensations` / `emergencyIds` 断言）；`test/dsh.tools.test.mjs:699-760`（全关/全开）、`:715`（`customOrgan.secret` legacy 并集）、`:1339`（per-category focus 屏蔽）；`test/organs.heart.test.mjs`（274 行，10 个用例）；`test/extensible-body.gateway.test.mjs`（291 行） |
| 扩展 sensations 在 `wake-evaluation` 的分支 | `organs/human-organs/brain/wake-evaluation.ts:245-259`（`:252` 并集门，L3 泄漏点） |
