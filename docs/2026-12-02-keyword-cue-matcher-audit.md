# 关键词诱因匹配审计（M56 / S01）

> **只读审计，不改产品代码。** 本文调查“把会话文本里的关键词命中变成性反应刺激”这件事在**当前 HEAD** 上能插在哪、代价是什么、值不值得做。
> 事实来源优先级按 `AGENTS.md`：代码（必要时对照测试）> `docs/gateway-and-scripts.md` > 已批准设计 > 计划文档。下面每条判断都注明出处，未核实的写法明确标出。
>
> 结论先说：**主路径「做」，但必须先补一个入口窄缝；`sexualResponse` 内部扩展「暂缓」；纯关键词零确认的完整形态「暂不做」。** 详见第 7 节。

---

## 0. 范围与未核实项

**审计对象**（mission scope 原文）：`dsh-body-nsfw/organs/human-organs/sexual-response/` 下的 `response.ts`、`response.parameters.json`、`README.md` 与两个测试，重点回答 8 个问题（插入点、60 秒窗口、权重口径、否定词、纯关键词无 LLM、词表加载合并、状态放置、倍率参数与 `body-state.parameters` 覆盖、测试）。

**未核实项（先声明，避免被当作结论）：**

1. **宿主 `session/event` 的事件类型表没有证据。** 主仓唯一使用处是 `index.js:342-346`，只判 `event.type === 'assistant/message'`。别名 `session/event` 是由 DSH `0.2.1-rc.2` 契约推断；本机**没有安装 DSH 宿主**（`~/.dsh` 不存在，全局 `node_modules` 无 `@dsh/*`），无法读取宿主的事件类型定义。**是否存在 user 输入事件、reasoning/thought 事件、它们的 `data` 形状——全部未验证。**
2. **`io.actions` 不含到达时间戳。** 已核实 `gateway/simulation.js:78` 只把 `record.action`（原始载荷）放进取批的 `actions` 数组；`receivedAtWallTimeMs` / `effectiveAt` / `queuedAtSimulatedSeconds` 都留在动作记录里（`gateway/actions.js:30-31`），模块读不到。这一点**已核实**，下面第 3 节据此设计窗口。
3. 本审计没有跑 `npm test`：纯文档改动按 `AGENTS.md` 第 48 行不必跑；引用的测试行为是逐个读源码核对的，不是执行结果。
4. 没有做人体验证、没有真实 DSH 会话验证、没有独立标定；`SRC-LEVIN-1985` / `SRC-KRUGER-2003` 只能支撑量级和方向（见第 6 节）。

---

## 1. 当前实现：关键词这条链根本不存在

### 1.1 全仓无任何关键词/诱因设施

对主仓与 DLC 仓分别全文搜索 `keyword` / `cue` / `thoughtLoad` / `desireTension` / `intrusion`（排除 `.git`、`pulse-engine` 第三方参考仓）：

- 主仓只命中一处测试标题（`test/dsh.tools.test.mjs:1153` 里的 "cues" 是英文行文，与机制无关）；
- DLC 仓**零命中**；
- `docs/superpowers/specs/` 与 `docs/superpowers/plans/` 下无任何关键词诱因设计或计划。

**因此本文讨论的是一条全新链路，没有"改造现有实现"这回事。** 这一点直接影响工作量估计和"做/不做"判断。

### 1.2 现有唯一能进入生理模型的文本通道

`body_act`（`tools.js:1240` 起）支持 `description` 自然语言字段，交给后台翻译官 `action-translator.js` 经 `ctx.llm.stream()` 转成结构化动作。这条通道的**文本生命周期**必须看清：

| 阶段 | 文本是否还在 | 证据 |
| --- | --- | --- |
| 工具入参 `description` | 是 | `tools.js:1339` `rawDescription` |
| 直通分支提交前 | **被剥掉** | `action-translator.js:286-290` `stripTranslatorInputFields` 删 `description`；`tools.js:1477-1478` |
| 翻译分支提交前 | **被剥掉** | `sanitizeTranslatedAction` 只保留 `type` + `QUANTITATIVE_OVERRIDE_KEYS`（`action-translator.js:793-799`） |
| 翻译官历史文件 | 是（**有界、有损**） | `tools.js:1497-1509` / `1455-1478` 写 `recordHistory`；`action-translator.js:40` `DEFAULT_MAX_HISTORY_PER_TYPE = 100`，落盘在 `<bodyDir>/logs/by-state/<存档文件名>/action-translations.json`（`action-translator.js:292-303`） |

**关键结论：`io.actions` 永远看不到任何文本。** 已核实 `gateway/simulation.js:78`：

```js
actions: batch.actionIds.map((id) => current.actions[id].action),
```

`record.action` 是入队时 clone 的原始载荷；`description` 在其到达这里之前就被工具层删掉了。所以**如果关键词匹配要读文本，就必须在 `io.actions` 之外另开一条输入通道**——这是本审计最重要的一个结构性发现。

补充两条已核实的细节：

- 历史文件是**按动作类型分桶、每桶只留最近 100 条**（`action-translator.js:378-393` `normalizeHistoryDocument` 对 `byType[type]` 做 `slice(-maxEntriesPerType)`）。所以它**不能**当作完整文本日志用；跨进程读文件还可能读到写入中途的状态（`saveDoc` 用临时文件 + `rename` 保证原子性，见 `action-translator.js:464-481`，但读侧没有锁）。
- 历史文件名是 `action-translations.json`，位于 `<bodyDir>/logs/by-state/<存档文件名>/`（`action-translator.js:292-303`）。它是**日志目录**，会随日志轮转策略清理，不适合放"关键词命中审计"这类需要长期保留的数据。

### 1.3 现有四个可挂载点

| 挂载点 | 位置 | 能拿到什么 | 主要问题 |
| --- | --- | --- | --- |
| **A. `session/event` 监听** | `index.js:342-347`（现有 `assistant/message` 分支） | 宿主事件里的文本（形状未验证） | 只能拿到宿主给的事件类型；无 user 输入事件的证据；**插件层，不是 Gateway** |
| **B. `tools/pre-execute`** | `index.js:333-339` | 工具名 + 参数（`body_act` 的 `description` 在 `arguments` 里） | 只覆盖"LLM 主动调工具"的时刻；描述里没提就不会命中 |
| **C. 翻译官历史文件** | `action-translator.js:292-303` 的内存 + 落盘 | `description` 原文、`type`、`actions`、`simulatedSeconds`、`wallTimeMs` | 只有 `eat/drink/exercise/sex/express_milk/breastfeed` 六类；100 条/类型上限；跨进程靠读文件（有竞态） |
| **D. 新 action 类型 + 载荷文本** | 需新增 `actionTypes` + 工具 enum + 校验 | 由调用方显式提交文本 | 要新建"提交念头"的动作语义，等于把"读心"变成"显式上报"，改动面最大 |

**A 与 B 都不经过 Gateway**，因此它们无法写身体状态；必须转成动作提交（`gateway.submitAction`）才可能进入模型。C 是唯一已有持久化文本的地方。D 是唯一的"纯 Gateway"方案。

---

## 2. 重量级约束：插件层文本注入无法进入 60 秒心跳

`index.js` 在 DSH 插件层运行，能拿到的只有 `ctx.on(...)` / `ctx.get('agents')` 等宿主服务；器官 heartbeat 在 `gateway/body-worker.js` 的 Worker 里跑，输入只有 `snapshot` / `actions` / `dt` / `simulatedSeconds` / `wallTimeMs`（`body-worker.js:132-167`）。两者之间**只有动作队列和存档**这一条通路（`AGENTS.md` 第 31 行：`io.actions` 含本轮全部原始动作）。

因此"关键词命中 → 刺激累积"只有三种合法形态：

1. **插件层把命中翻译成一个动作**（如 `{type: 'cue', ...}` 或复用 `sex`），再走正常排队；
2. **翻译官把命中写进翻译后的动作载荷**（相当于给 `sex` 加字段）；
3. **新动作类型，由工具层显式提交文本**。

**不存在"插件层直接改 `arousalMm`"这种形态**，也不应该存在（违反单写者与轮初快照）。

---

## 3. 60 秒窗口：`io.dt` / `io.simulatedSeconds` 的正确用法

### 3.1 已核实的时间语义

- `dt` 恒为 `heartbeatSeconds = 60`（`gateway/config.js:7`，`gateway/simulation.js:79`）；`catchUp` 也是逐个心跳重放（`simulation.js:200-212`），所以 `dt` 永远是 60，不会出现"一次补 10 分钟"的大步长。
- `simulatedSeconds` 是**轮末**时刻（`gateway/simulation.js:80` 传的是 `batch.targetSimulatedSeconds`；`gateway-and-scripts.md` 第 3 节明确写"轮末"）。
- `io.actions` **不带**到达时间戳（见第 1.2 节）。所以模块无法知道某个动作是"10 秒前"还是"50 秒前"到的；只能知道"它在**这一轮**里到了"。

### 3.2 由此得到的可行窗口语义

**"60 秒新增命中窗口"只能实现成"本心跳轮内是否出现过至少一次命中"，而不是"距上次命中是否 < 60 秒"。** 具体：

- 若命中发生在两个动作之间但同属一轮 → 合并计一次；
- 若同一轮内命中 10 次 → 与命中 1 次等价（除非另建"次数"字段，见下文）。

这与任务书里"60 秒新增命中窗口"的字面意思有偏差，但**这是当前 `io` 契约下唯一诚实的实现**。要拿到真正的"命中时刻"，必须扩展 `io.actions` 或改用带时间戳的新输入通道；那是 Gateway 契约改动，不属于本审计的实现范围。

### 3.3 跨轮衰减怎么写

用自身上一轮状态做指数衰减，是仓内既有惯例（`interoception.sweatDampMm` 按 20 min 半时衰减，`interoception.ts` 头部注释；`muscleFatigueAcuteMm` 30 min 半时）：

```text
load = prev.load * 2 ** (-dtMin / halfLifeMin) + hitIncrementThisRound
```

- `dtMin = io.dt / 60 = 1`，所以每轮乘 `2 ** (-1 / halfLife)`；
- `hitIncrementThisRound` 就是第 4.3 节方案 (d) 里的 `inc`：本轮若命中则加一个**小**增量（建议 0.05–0.10），不命中加 0。**不要把 1.0 / 0.6 / 0.3 直接当作增量**——那样单次命中就饱和（第 4.2 节）；
- `halfLifeMin` 建议 2–3 min（"余韵/余念"量级，纯 `design`），2 min 时一轮后剩 0.71、5 分钟后剩 0.18（本文测算）；1 min 半时衰减太快（一轮掉一半），感觉不到累积；
- 稳态负荷 `load_ss = inc / (1 − 2^(−1/hl))`：`inc = 0.05, hl = 2 min` → 0.171（永远到不了 70 mm），`inc = 0.10, hl = 3 min` → 0.485（缓慢接近 70 mm 但不到），`inc = 0.20, hl = 3 min` → 0.969（稳定越阈）。**这三个数就是"念头强度"旋钮的候选范围。**
- **不要**用 `Date.now()` 或 `io.wallTimeMs` 猜经过了多少轮——`AGENTS.md` 第 29 行明令。

---

## 4. 来源权重 thought 1.0 / output 0.6 / input 0.3 的定量后果

### 4.1 与现有曲线联立

`response.ts:232-238` 的目标唤醒：

```text
stimulusTargetFraction = (0.77 + 0.23 × intensity) × ((1.022 × intensity) / (intensity + 0.022))
target = 100 × stimulusTargetFraction × hormoneFactor     // clamp 0..100
```

按 `response.parameters.json` 实测值（`stimulusFloorWeight = 0.77`、`stimulusHalfSaturation = 0.022`）算出的稳态目标（无激素偏移）：

| `intensity` | 0.05 | 0.10 | 0.15 | 0.20 | 0.25 | 0.30 | 0.35 | 0.40 | 0.50 | 0.60 | 1.00 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 稳态目标 mm | 55.4 | 66.4 | 71.7 | 75.1 | 77.7 | 79.9 | 81.8 | 83.5 | 86.6 | 89.5 | 100 |
| 第几轮越 70 mm | 不越阈 | 不越阈 | 29 | 21 | 18 | 16 | 15 | 14 | 13 | 12 | 9 |

（上表的"轮"是**按真实公式从 0 起逐轮递推**得到的离散结果，不是连续时间近似：`arousal = target + (prev − target) × 2^(−1/halfTime)`，每轮 60 秒，上升半时为 `arousalHalfTimeMin / (0.95 + 0.05 × intensity)`。`README.md:124` 自称 `0.35 → 81.8 mm / 15–17 min 越阈`，与本文测算的 81.78 mm / 第 15 轮一致；同一行写 `0.05 → ~55.7 mm`，本文算得 55.4 mm，属 README 四舍五入，不影响结论。）

**两个决定一切的阈值（本文二分法求解）：**

- 稳态到 **70 mm（`orgasmAllowedMm`，主动 `orgasm` 的门票）** 需要 `intensity ≈ 0.131`；
- 稳态目标**恰为 95 mm** 需要 `intensity ≈ 0.80425`，但 95 是渐近线，**永远到不了**（500 轮后仍 < 95）；要真正越 95 mm 需要 `intensity > 0.80425`，例如 `0.805` 第 62 轮、`0.85` 第 32 轮、`1.0` 第 22 轮。

也就是说 `intensity ≤ 0.1308` 时**永远不可能**靠持续刺激越过 70 mm；`intensity > 0.80425` 时**必然**会在有限轮内走到强制释放（但可能几十轮）。这条曲线在 0.13 以下有真实分级空间，0.13 以上迅速贴顶：`0.30` 已是 79.9 mm，`0.60` 是 89.5 mm，`1.0` 才到 100 mm。**任务书给的三个权重（1.0 / 0.6 / 0.3）全部落在 0.13 以上**——这正是下面所有问题的根。

### 4.2 直接套用权重会把任何单源命中变成"必然越阈"

若"命中即累加、本轮不设上限"（方案 a）：

| thought | output | input | 原始和 | clamp 后 | 稳态目标 | 到 70 mm |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 0 | 0 | 1.00 | 1.00 | 100 | 第 9 轮 |
| 0 | 1 | 0 | 0.60 | 0.60 | 89.5 | 第 12 轮 |
| 0 | 0 | 1 | 0.30 | 0.30 | 79.9 | 第 16 轮 |
| 1 | 1 | 0 | 1.60 | 1.00 | 100 | 第 9 轮 |
| 2 | 1 | 1 | 2.90 | 1.00 | 100 | 第 9 轮 |

**结论：三类权重的"相对强弱"只体现在越阈轮次差 3–7 轮，全都必然越 70 mm；除 thought-only（1.0）会在第 22 轮走到 95 mm 强制释放外，其余都停在 70–90 mm 区间。** 所以任务书的权重不是"分级"，而是"三个不同的过阈速度"。如果意图是"念头只是轻微唤起"，这组权重与意图相反。

### 4.3 四条可选的权重语义（含实测数字）

| 方案 | 写法 | 单 thought | 单 output | 单 input | 三源齐发 | 评价 |
| --- | --- | --- | --- | --- | --- | --- |
| **(a) 求和后 clamp 到 1**（任务书字面） | `min(1, Σ w)` | 1.00 → 第 9 轮 | 0.60 → 第 12 轮 | 0.30 → 第 16 轮 | 1.00 → 第 9 轮 | 全部越 70；无分级 |
| **(b) 求和后除以最大和** | `Σ w / 1.9` | 0.526 → 第 12 轮 | 0.316 → 第 16 轮 | 0.158 → 第 26 轮 | 1.00 → 第 9 轮 | 有分级，但单 thought 仍 12 轮越阈 |
| **(c) 概率式并集** | `1 − Π(1 − w)` | 1.00 → 第 9 轮 | 0.60 → 第 12 轮 | 0.30 → 第 16 轮 | 1.00 → 第 9 轮 | **等同方案 a**（因为 thought w=1.0 已封顶） |
| **(d) 累加器 + 衰减（推荐讨论）** | 命中即 `load += w`，每轮 `load *= 2^(-1/hl)` | 取决于 `hl` | — | — | — | 见下 |

**方案 (c) 我之前以为更稳，实测是错的：** 只要 thought 的原始权重是 1.0，`1 − (1 − 1.0) = 1.0`，与方案 (a) 完全一样。概率式并集只有在所有权重都远小于 1 时才有区分度。

**方案 (d) 的稳态负荷**（`load_ss = inc / (1 − 2^(-1/hl))`，`inc` 是每次命中的增量）：

| `inc` | `hl = 2 min` | `hl = 3 min` | `hl = 5 min` |
| --- | --- | --- | --- |
| 0.05 | 0.171 | 0.242 | 0.386 |
| 0.10 | 0.341 | 0.485 | 0.773 |
| 0.20 | 0.683 | 0.969 | 1.545（饱和） |
| 0.30 | 1.024（饱和） | 1.454（饱和） | 2.318（饱和） |

**方案 (d) 才是唯一能让"命中频率"真正分级的写法：** 偶发命中负荷低、连续命中才累积到越阈，而且 `inc` 与 `hl` 都能被标定。建议（审计意见，未实现）：**`inc` 取 0.05–0.10、`hl` 取 2–3 min**，这样单次命中稳态 0.17–0.49（低于 70 mm 阈值或缓慢接近），连续每轮命中才升到 0.7–1.0。**注意：这仍然只是 `design`，没有任何文献支撑 `inc` / `hl` 的数值。**

**另一条更保守的路（未在表中）：把 `intensity` 乘一个 `arousabilityMultiplier` 之前先压到 `[0, 0.13)` 区间**，即把关键词命中当作"低于持续接触的微弱试探"。这是唯一能保证"念头不越 70 mm"的写法，但等于承认关键词本身不驱动高潮——用户需要明确接受这个语义。

### 4.4 更根本的问题：权重语义与"欲望/唤起"两个量混在一起

任务书把 thought / output / input 当作同一个"刺激强度"的三个来源，但仓内**唤起（`sexualArousalMm`）与欲望（`libidoMm`）是两个不同的量**：

- `libidoMm` 由 `interoception.ts:829-848` 计算，激素基线 + `reward.wantingMm` − 饱足 − 催乳素 − 躯体不适；
- `sexualArousalMm` 在 `interoception.ts:722-726` 是 `sexualResponse.arousalMm` 的软读。

**"念头/话语"更接近欲望侧（`libidoMm` 的 `wantingBoost`），而不是直接抬 `arousalMm`。** 直接把 thought 命中塞进 `sexIntensity` 会把"想到"和"正在做"压成同一个量，这是本审计对任务书设计的一个**实质性反对意见**。更保守的落法是：关键词命中先抬 `libidoMm` 的输入项（或一个新的 `desireTension` 读数），再由 `libidoMm` 与真实动作共同决定是否进入 `sexualResponse`。但这条路径需要新的部位或新字段，属于"暂缓"范畴（见第 7 节）。

---

## 5. 否定词、纯关键词、词表加载

### 5.1 "不 xxx 与 xxx 同效"是当前架构的必然结果，不是缺陷

若匹配器只做**子串/词形匹配**且不解析否定，中文里"不要""别""停下"这类词会与肯定形式共享词干（例如"抱"出现在"不要抱"里）。任务书说"否定不过滤（不 xxx 与 xxx 同效）"，这在**纯关键词、无 LLM 确认**的前提下是**唯一能稳定实现的行为**：任何否定处理都需要句法分析，而句法分析等于引入模型或规则引擎，与"纯关键词"自相矛盾。

**审计意见：接受这个行为，但必须把它写进 README 的"未建模/已知偏差"，并在参数文件里标 `policy`。** 不要假装它能理解否定。另外建议把"否定词命中就整体丢弃"作为**可选开关**（默认关），因为"不要停"这类双重否定在中文里并不罕见。

### 5.2 纯关键词、无 LLM 确认的可行性

- 翻译官已经是 LLM 调用（`action-translator.js:969-975` 检查 `ctx.llm.stream`，`:1053` 实际调用），**关键词匹配器不调用 LLM 是可行的**：JS 的 `String.prototype.includes` / 正则足够。
- 但"无 LLM 确认"意味着**误命中直接进模型**。仓内现有的所有文本通道都有 LLM 或宿主参与（翻译官、`assistant/message` 唤醒、`body_act` 的 description→结构化），**没有先例是纯规则文本直接驱动生理量的**。这是本审计认为需要用户明确拍板的一点。

### 5.3 词表加载与合并

任务书要求 `sexual-keywords.default.json` + `sexual-keywords.local.json`。**主仓当前没有任何 `*.local.json` 机制**（全文搜 `local.json` 零命中），最接近的是：

| 现有机制 | 位置 | 与词表的差异 |
| --- | --- | --- |
| 参数稀疏覆盖 | `lib/parameters.js:80-93` `normalizeOverrides` | **只接受 null 或有限数值**，不能放字符串数组 |
| 翻译官历史文件 | `action-translator.js:292-303` | 是"写入"而非"读取用户配置" |
| `profile.lactating` 等预设 | `checkpoint.js:162-163` | 布尔/数值，不是词表 |
| `body-modules.json` / `optionalScripts` | `gateway/config.js:16-66` | 是脚本清单，不是词表 |

**结论：词表不能走已有的参数覆盖通道，需要一个新的只读文件加载器。** 三个设计要点：

1. **位置**：`organs/human-organs/sexual-response/sexual-keywords.default.json`（随 DLC 包发布）+ `<bodyDir>/sexual-keywords.local.json`（用户覆盖，**不随仓提交**）。这与 `action-translations.json` 放在 `<bodyDir>/logs/by-state/...` 不同——词表是配置不是日志，应放在 body 目录根。
2. **合并语义**：建议"按 key 覆盖 + 数组追加去重"，而不是整体替换；否则用户加一个词就得复制整份默认表。**必须在参数/README 里写清是合并还是替换**，这是最容易出歧义的地方。
3. **加载时机**：模块 import 时加载（与 `loadParameters` 一致）。**文件不存在时静默降级为空本地表**，不能报错——否则未装 DLC 或新用户首次启动就炸。这一点可参照 `gateway/config.js:111` `dropMissingScripts` 的静默降级与 `tools/sync-organ-parameters.mjs:203-209` 对 M55 双模式的兼容注释。
4. **JSON-safe**：词表是只读输入，不进状态、不进存档，所以 `json-safe.js` 只管写入侧的 `intensityMm` 等数值即可。

---

## 6. 状态放置、倍率参数与证据

### 6.1 `thoughtLoad` / `desireTension` / `intrusionRate` 放哪

三个候选位置，逐个评估：

| 方案 | 状态归属 | 单写者是否清晰 | 可替换性 | 判断 |
| --- | --- | --- | --- | --- |
| **放进 `sexualResponse`** | `sexualResponse` 加 3 个字段 | 清晰（同一器官） | 差：NSFW 卸载后字段冻结在存档里（`gateway-and-scripts.md` 存档表明确此行为） | **暂缓** |
| **新建部位 `sexualCue`** | 新脚本 + 新参数文件 + 新 README | 清晰 | 好：可独立卸载，`sexualResponse` 读它做软读 | **做**（若确认要落地） |
| **放 `interoception`** | 加到现有 19 个 `unit: 'mm'` 字段之外 | 冲突：`interoception` 已经是"软读汇聚器"，再加写者违反其定位 | 差 | **不做** |

**关键约束：`AGENTS.md` 第 33 行"功能拆分必须有独立状态、调节或信号消费者"。** 新部位只有在 `sexualResponse` 真的读它、或 `body_state`/`notify` 真的渲染它时才有存在理由。审计阶段的落法：

- **若只做"命中 → 刺激"**：不需要新部位，命中直接进 `sex` 动作的 `intensity`（或进 `sexualResponse` 的一个新输入）；
- **若做"念头累积 → 欲望"**：需要新部位或 `libidoMm` 的新输入项，因为 `interoception.ts` 的 `libidoMm` 是单写者，不能被第二个脚本写。

### 6.2 `arousabilityMultiplier` 等倍率参数如何进 `response.parameters.json`

参数文件机制（已核实）：

- `response.parameters.json` 当前 **6 项**，`owner: "sexualResponse"`，全部 `status: "design"`、`source: null`（`response.ts:84-95` 逐项 `requireParameter`；用 `node -e` 读 JSON 得 `parameters.length === 6` 已核实）；
- 参数 ID 必须以 `owner.` 开头（`lib/parameters.js:230-232`）；
- **`status` 与 `value` 必须一一对应 `unset` ↔ `null`**（`lib/parameters.js:237-239`）；
- 覆盖只接受数值或 `null`（`lib/parameters.js:80-93`）；
- **`body-state.parameters` 的稀疏覆盖是唯一认可的个体差异通道**（`gateway-and-scripts.md` 第 2 节、`README.md:14`）。任务书写"`body-state.parameters` 稀疏覆盖"是**准确的**，但要提醒：覆盖值是**数值**，所以 `arousabilityMultiplier` 只能是数字（如 1.2），不能是"高/中/低"这种枚举。

**新增倍率参数时的三条硬约束：**

1. **必须写消费者**：`README.md` 的参数表里"使用条件或限制"列要写清它乘在哪个量上；`tools/sync-organ-parameters.mjs` 的 `--check` 会静态扫描 `requireParameter(p, '...')`，**新增读取写法（如动态拼 ID）会让 `--check` 报错**（`sync-organ-parameters.mjs:123-183` 的静态扫描只认 `requireParameter`、`p['id']`、字面量数组模板、`getParameterOverride` 四种写法）。
2. **不能改 `owner`**：`sexualResponse.*` 的 ID 前缀被 DLC 仓 README 当作版本兼容契约（`dsh-body-nsfw/README.md` "与主仓的版本兼容口径"写明依赖 `sexualResponse.*` 共 10 个参数）。
3. **`range` 是元数据、不强制校验**（`README.md:16`）。倍率参数必须在脚本里自己 `clamp`，不要指望参数文件的 `range` 拦住非法覆盖。

### 6.3 证据现状

`dsh-body-nsfw/organs/human-organs/sexual-response/references/notes/` 只有两份笔记，均已登记进主仓 `organs/human-organs/references/source-index.csv`：

- `SRC-KRUGER-2003`（`kruger-2003.md`，PMID 12697037）：高潮后 PRL 升高持续、儿茶酚胺短暂、T/LH/FSH 无即时变化。**支撑"性后不应期与 PRL 相关"的方向，不支撑任何关键词/念头的强度系数。**
- `SRC-LEVIN-1985`（`levin-1985.md`，PMID 4062540）：28 名女性，达高潮潜伏期 7.8±6.2 min、中位 5.8、范围 0.75–25 min。**支撑"从刺激到高潮是分钟量级"的量级感，不支撑 thought/output/input 的相对权重。**

**因此：thought 1.0 / output 0.6 / input 0.3 以及所有倍率参数都只能是 `design`，`source: null`。** 没有任何现有文献支持"读到一个词等于多少 mm 唤起"。`AGENTS.md` 第 41 行要求"无直接证据的工程假设标 `design`"，本文建议在参数 `note` 里直接写"无文献支持来源权重分级，纯工程占位"。

---

## 7. 结论：做 / 暂缓 / 不做

### 做（Do）

**D1. 先补一个"文本进 Gateway"的入口，再谈匹配。**
当前 `description` 在提交前被剥掉（`action-translator.js:286-290`）、`io.actions` 不含时间戳（`gateway/simulation.js:78`），所以任何匹配器都**没有合法的文本来源**。最小可行入口是二选一：

- **（推荐）翻译官把命中摘要写进翻译后的动作载荷**：在 `sanitizeTranslatedAction` 的 `clean` 对象里允许一个 `cueHits?: string[]`（或 `cueWeight?: number`），`sex` 动作才带；这样零新动作类型、零新字段，且天然只在 `sex` 场景生效。
- **（备选）新增 `cue` 动作类型**：`actionTypes = ['sex', 'orgasm', 'cue']`，载荷 `{ hits: string[], weight: number }`；需要同时改 `gateway/actions.js` 的 `actionTypes` 注册、`tools.js` 的 `type.enum`（`getAllowedActionTypes`，`tools.js:313-322` 自动从 `getCapabilities()` 取，**不需要手改**）、`action-translator.js` 的校验分支（`validateStructuredAction` `:154` 起）。工作量明显更大。

**D2. 60 秒窗口按"本轮是否命中"实现，跨轮用指数衰减。**
见第 3 节。`dt` 恒 60、`io.actions` 无时间戳是硬约束；不要假装能做亚轮窗口。

**D3. 词表走独立的只读加载器，不走参数覆盖。**
见 5.3。`lib/parameters.js` 只接受数值，词表必须另开文件；放 `<bodyDir>/sexual-keywords.local.json`，缺失静默降级。

**D4. 否定词行为写进 README 的"未建模"。**
见 5.1。接受"不 xxx 与 xxx 同效"，但显式声明，别让读者以为它懂句法。

**D5. 测试清单（若落地）：**
- 单元测试：匹配器对中英文、大小写、标点、否定词、本地表覆盖/合并的行为；
- 窗口测试：同一轮多次命中只计一次、跨轮指数衰减、`remainingSexMin` 用尽后目标归零；
- 网关测试：命中经 `sex` 动作进 `sexualResponse` 后 `arousalMm` 与 `phase` 的轨迹；
- 参数测试：新增倍率参数出现在 `response.parameters.json`、`sync-organ-parameters.mjs --check` 通过（`test/tools.organ-parameter-docs.test.mjs` 已有 `sexual-response` fixture，**新增参数必须同步更新该 fixture 的期望表**，见该文件 `:287-309`）；
- 门控测试：`nsfwSexual: false` 时关键词链路完全不产生状态变化（`gateway/actions.js:283-296` 的 403 不改状态；`response.ts:200` 的 `nsfwEnabled` 分支）。

### 暂缓（Defer）

**H1. `sexualResponse` 内部加 `thoughtLoad` / `desireTension` / `intrusionRate` 三个字段。** 理由：NSFW 包卸载后字段冻结在存档里（`gateway-and-scripts.md` 存档表），而这三个量本质上是"心理侧"的，放在性反应器官里会让卸载语义更难解释。若确认要做，应新建部位而不是塞进 `sexualResponse`。

**H2. 概率式并集权重（第 4.3 节方案 c）。** **实测否决了"它更稳"这个直觉**：thought 原始权重 1.0 时 `1 − (1 − 1.0) = 1.0`，与方案 (a) 完全等价。只有所有权重都远小于 1 才有区分度。真正能做分级的是方案 (d) 累加器 + 衰减，但那需要先定 `inc` / `hl` 且无证据支撑，建议等入口（D1）落地、观察真实命中分布后再定。

**H2′. `sexualResponse` 内部落"关键词强度"（不论哪种权重方案）。** 与 H1 同因：把心理侧量塞进性反应器官会让 NSFW 卸载后的残部位更难解释；且 `response.ts` 的 `sexIntensity` 语义是"局部/感官性刺激相对强度"（`README.md:56`），关键词命中不是感官刺激。若一定要进 `sexualResponse`，应新增独立输入字段并在 README 字段表里写清它不是 `sexIntensity`。

**H3. 否定词过滤（可选开关）。** 见 5.1；只有用户确认需要"不要停"这类双重否定处理时才做。

### 不做（Don't）

**N1. 在 `index.js` 里直接改生理状态。** 违反单写者、轮初快照与"插件层只提交动作"的既有分层（`AGENTS.md` 第 31 行）。
**N2. 给 `interoception` 加新的写者。** `interoception.ts` 是软读汇聚器；再写一个"关键词"写者会打破其"只读轮初、不回灌"的定位（`interoception.ts` 头部注释第 154-162 行）。
**N3. 用 `Date.now()` / `io.wallTimeMs` 估计经过的仿真轮数。** `AGENTS.md` 第 29 行明令只用 `io.dt` / `io.simulatedSeconds`。
**N4. 把 thought/output/input 权重当成生理测量写进 `validated`。** 没有任何证据（第 6.3 节）；只能是 `design`。

---

## 7.1 附：本审计**没有**给出的东西

- 没有给出"唤醒曲线该怎么改"的建议。`stimulusHalfSaturation = 0.022` / `stimulusFloorWeight = 0.77` 是**既有** `design` 占位，本文只做了定量后果分析，没有论证是否应改；改它属于另一条工单（M59 正在审计同一组曲线，见 `docs/2026-12-02-sex-foreplay-curve-audit.md`，若该文档尚未合并则视为并行工作中的同名文件）。
- 没有给出词表内容（哪些词算诱因）。这需要单独的产品与安全评审，不是工程审计能定的。
- 没有验证宿主事件形状，因此没有给出"读 assistant 输出 / 用户输入"的具体实现。

---

## 8. 需要用户拍板的三件事

1. **关键词匹配器允许读哪些文本？** 只读 `body_act(description)`（受翻译官六类动作限制）？还是要读 assistant 输出 / 用户输入（需要宿主事件类型证据，且当前**无法验证**）？
2. **"纯关键词、无 LLM 确认"是否接受误命中直接进模型？** 仓内没有纯规则文本驱动生理量的先例。
3. **权重口径选 (a) 求和 clamp / (b) 归一化 / (c) 概率式并集 / (d) 累加器 + 衰减？** 见第 4.3 节。**建议 (d)**：实测 (c) 与 (a) 等价（thought 权重 1.0 直接封顶），(b) 单 thought 仍第 12 轮就越阈；只有 (d) 能让命中频率真正分级。这与任务书字面意思不同，需要明确确认。

---

## 附：本文引用的代码位置

| 主题 | 位置 |
| --- | --- |
| `sexualResponse` 目标唤醒公式 | `dsh-body-nsfw/organs/human-organs/sexual-response/response.ts:232-246` |
| 6 项参数默认值 | `.../response.parameters.json`（`stimulusHalfSaturation = 0.022`、`stimulusFloorWeight = 0.77`） |
| 10 项参数口径（6 本地 + 4 共享） | `.../README.md:129`、`dsh-body-nsfw/README.md`"版本兼容口径" |
| 释放判据（70 / 95 / 20 / 2） | `lib/sexual-release.parameters.json`；消费者 `response.ts:173-180` |
| `libidoMm` 公式 | `organs/human-organs/brain/interoception.ts:829-848` |
| `sexualArousalMm` 软读 | `organs/human-organs/brain/interoception.ts:722-726` |
| 扩展感受通道 `sensations` | `organs/human-organs/brain/interoception.ts:354-396`（汇聚）、`notify.ts:716-750`（消费） |
| `description` 被剥离 | `action-translator.js:286-290`、`tools.js:1477-1478`、`sanitizeTranslatedAction` `:773-799` |
| `io.actions` 无时间戳 | `gateway/simulation.js:78`、`gateway/actions.js:30-31` |
| `dt = 60` | `gateway/config.js:7`、`gateway/simulation.js:79` |
| 参数覆盖只接受数值 | `lib/parameters.js:80-93` |
| 参数文件校验规则 | `lib/parameters.js:222-243` |
| 参数文档静态扫描 | `tools/sync-organ-parameters.mjs:123-183` |
| 现有 `session/event` 用法 | `index.js:342-347` |
| 工具 `type.enum` 动态来源 | `tools.js:313-322`、`:1201-1208` |
| DLC 装载/卸载语义 | `docs/gateway-and-scripts.md` 第 2 节（`body-modules-nsfw.json` 行） |
| 证据笔记 | `dsh-body-nsfw/organs/human-organs/sexual-response/references/notes/{kruger-2003,levin-1985}.md`；`organs/human-organs/references/source-index.csv` 第 49、63 行 |
