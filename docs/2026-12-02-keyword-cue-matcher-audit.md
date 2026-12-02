# 关键词诱因匹配审计（M56 / S01）

> **只读审计，不改产品代码。** 本文调查“把会话文本里的关键词命中变成性反应刺激”这件事在**当前 HEAD** 上能插在哪、代价是什么、值不值得做。
> 事实来源优先级按 `AGENTS.md`：代码（必要时对照测试）> `docs/gateway-and-scripts.md` > 已批准设计 > 计划文档。下面每条判断都注明出处，未核实的写法明确标出。
>
> 结论先说：**主路径「做」，但必须先补一个入口窄缝；`sexualResponse` 内部扩展「暂缓」；纯关键词零确认的完整形态「暂不做」。** 详见第 7 节。

---

## 0. 范围与未核实项

**审计对象**（mission scope 原文）：`dsh-body-nsfw/organs/human-organs/sexual-response/` 下的 `response.ts`、`response.parameters.json`、`README.md` 与两个测试，重点回答 8 个问题（插入点、60 秒窗口、权重口径、否定词、纯关键词无 LLM、词表加载合并、状态放置、倍率参数与 `body-state.parameters` 覆盖、测试）。

**未核实项（先声明，避免被当作结论）：**

1. **宿主 `session/event` 的事件类型表没有证据。** 主仓唯一使用处是 `index.js:342-348`，只判 `event.type === 'assistant/message'`。别名 `session/event` 是由 DSH `0.2.1-rc.2` 契约推断；本机**没有安装 DSH 宿主**（`~/.dsh` 不存在，全局 `node_modules` 无 `@dsh/*`），无法读取宿主的事件类型定义。**是否存在 user 输入事件、reasoning/thought 事件、它们的 `data` 形状——全部未验证。**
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
| 直通分支提交前 | **被剥掉** | `action-translator.js:286-290` `stripTranslatorInputFields` 删 `description`；调用在 `tools.js:1481-1482` |
| 翻译分支提交前 | **被剥掉** | `sanitizeTranslatedAction` 只保留 `type` + `QUANTITATIVE_OVERRIDE_KEYS`（`action-translator.js:793-799`）；payload 由 `translation.actions` 构造（`tools.js:1404-1409`） |
| 翻译官历史文件 | 是（**有界、有损**） | `tools.js:1457-1463`（翻译分支）/ `1496-1502`（直通分支）写 `recordHistory`；`action-translator.js:40` `DEFAULT_MAX_HISTORY_PER_TYPE = 100`，落盘在 `<bodyDir>/logs/by-state/<存档文件名>/action-translations.json`（`action-translator.js:292-303`） |

**关键结论：现有工具（`body_act`）与翻译官路径都没有把文本送进 `io.actions`。** 已核实 `gateway/simulation.js:78`：

```js
actions: batch.actionIds.map((id) => current.actions[id].action),
```

`record.action` 是入队时 clone 的原始载荷；`description` 在它到达这里之前就被工具层（`stripTranslatorInputFields`，`action-translator.js:286-290`）或翻译官（`sanitizeTranslatedAction`，`:793-799`）删掉了。但 **Gateway 本身不限制载荷字段**：`gateway/actions.js:196-220` 的 `prepareAction` 只校验 JSON-safe 对象与非空 `id` / `type`（门控在 `:283-288`，handler 检查在 `:290-298`），**不限制额外字段**，`gateway.js:312` 的 `submitAction(payload)` 与 `gateway/http.js:308` 的 `POST /actions` 可以把任意字段（包括文本 / `cueHits`）原样送进 `io.actions`。所以缺的不是"文本通道"本身，而是**现有工具与翻译官没有暴露它**；关键词匹配要落地，必须新增一个显式的 payload 字段（或新动作类型）并让对应入口放行——这是本审计最重要的一个结构性发现。

补充两条已核实的细节：

- 历史文件是**按动作类型分桶、每桶只留最近 100 条**（`action-translator.js:378-393` `normalizeHistoryDocument` 对 `byType[type]` 做 `slice(-maxEntriesPerType)`）。所以它**不能**当作完整文本日志用；跨进程读文件还可能读到**过期快照**（stale read）——`saveDoc` 用临时文件 + `rename` 保证单次写入原子（`action-translator.js:464-481`），读侧不会看到半写文件，但也没有锁，可能读到某次完整写入的旧版本。
- 历史文件名是 `action-translations.json`，位于 `<bodyDir>/logs/by-state/<存档文件名>/`（`action-translator.js:292-303`）。它是**日志目录**，会随日志轮转策略清理，不适合放"关键词命中审计"这类需要长期保留的数据。

### 1.3 现有四个可挂载点

| 挂载点 | 位置 | 能拿到什么 | 主要问题 |
| --- | --- | --- | --- |
| **A. `session/event` 监听** | `index.js:342-348`（现有 `assistant/message` 分支） | 宿主事件里的文本（形状未验证） | 只能拿到宿主给的事件类型；无 user 输入事件的证据；**插件层，不是 Gateway** |
| **B. `tools/pre-execute`** | `index.js:331-340` | 工具名 + 参数（`body_act` 的 `description` 在 `arguments` 里） | 只覆盖"LLM 主动调工具"的时刻；描述里没提就不会命中 |
| **C. 翻译官历史文件** | `action-translator.js:292-303` 的内存 + 落盘 | `description` 原文、`type`、`actions`、`simulatedSeconds`、`wallTimeMs` | 只有 `eat/drink/exercise/sex/express_milk/breastfeed` 六类；100 条/类型上限；跨进程靠读文件（有竞态） |
| **D. 新 action 类型 + 载荷文本** | 需新增 `actionTypes`（模块导出）+ 门控声明 + 校验 | 由调用方显式提交文本 | 要新建"提交念头"的动作语义，等于把"读心"变成"显式上报"，改动面最大 |

**A 与 B 都不经过 Gateway**，因此它们无法写身体状态；必须转成动作提交（`gateway.submitAction`）才可能进入模型。C 是唯一已有持久化文本的地方。D 是唯一的"纯 Gateway"方案。**注意**：`submitAction` / `POST /actions` 本身能携带任意 JSON-safe 字段（见 1.2），但仓内**没有任何现成生产者**会往 payload 里放文本——所以"能带"不等于"已经有入口"。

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
- 稳态负荷 `load_ss = inc / (1 − 2^(−1/hl))`。把它代回 4.1 的目标曲线，**连续每轮命中**的稳态与越阈轮次是：
  - `inc = 0.05, hl = 2 min` → `load_ss ≈ 0.171` → 目标 73.3 mm → 约 **24 轮**越 70 mm；
  - `inc = 0.10, hl = 3 min` → `load_ss ≈ 0.485` → 目标 86.2 mm → 约 **13 轮**越 70 mm；
  - `inc = 0.20, hl = 3 min` → `load_ss ≈ 0.969` → 目标 99.2 mm → 9 轮越 70、23 轮越 95。

  也就是说**连续每轮命中会越 70 mm**（这正是"命中频率"真正分级的落点：偶发不越、连续越）；若希望"连续命中也不越 70 mm"，必须让 `load_ss < 0.130845`（即 `intensity` 的 70 mm 阈值），例如 `inc = 0.03, hl = 2 min` → `load_ss ≈ 0.102` → 目标 66.8 mm（永不越 70），否则就应明确接受"连续命中会越阈"这个语义。**这三个数就是"念头强度"旋钮的候选范围。**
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
| 稳态目标 mm | 55.5 | 66.4 | 71.7 | 75.1 | 77.7 | 79.9 | 81.8 | 83.5 | 86.6 | 89.5 | 100 |
| 第几轮越 70 mm | 不越阈 | 不越阈 | 29 | 21 | 18 | 16 | 15 | 14 | 13 | 12 | 9 |

（上表的"轮"是**按真实公式从 0 起逐轮递推**得到的离散结果，不是连续时间近似：`arousal = target + (prev − target) × 2^(−1/halfTime)`，每轮 60 秒，上升半时为 `arousalHalfTimeMin / (0.95 + 0.05 × intensity)`。DLC 仓 `sexual-response/README.md:124` 自称 `0.35 → 81.8 mm / 15–17 min 越阈`，与本文测算的 81.78 mm / 第 15 轮一致；同一行写 `0.05 → ~55.7 mm`，本文按同一公式算得 **55.46 mm**——55.46 应四舍五入为 **55.5**，不是 55.7，0.24 mm 的差**不是舍入误差**，应视为 README 数值偏高（或引用了不同参数值），不影响"微弱试探不越阈"的结论。）

**两个决定一切的阈值（本文二分法求解）：**

- 稳态到 **70 mm（`orgasmAllowedMm`，主动 `orgasm` 的门票）** 需要 `intensity ≈ 0.130845`（二分法求得的精确值；`intensity = 0.1308` 时目标 69.9956 mm，仍不越阈）；
- 稳态目标**恰为 95 mm** 需要 `intensity ≈ 0.804250`（精确值约 `0.80424977`）；95 是渐近线，`0.8042` 的目标是 94.9987 mm，**永不越阈**，而 `0.80425` 已略高于阈值（目标 95.000006 mm），约 **121 轮**才越 95。要更快越 95 需要更大强度，例如 `0.805` 第 62 轮、`0.85` 第 32 轮、`1.0` 第 22 轮。

也就是说 `intensity < 0.130845` 时**永远不可能**靠持续刺激越过 70 mm；`intensity > 0.804250` 时**必然**会在有限轮内走到强制释放，但刚过阈时极慢（`0.80425` 约 121 轮、`0.805` 第 62 轮），只有 `1.0` 才在 22 轮内到达。这条曲线在 0.13 以下有真实分级空间，0.13 以上迅速贴顶：`0.30` 已是 79.9 mm，`0.60` 是 89.5 mm，`1.0` 才到 100 mm。**任务书给的三个权重（1.0 / 0.6 / 0.3）全部落在 0.13 以上**——这正是下面所有问题的根。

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

**方案 (d) 才是唯一能让"命中频率"真正分级的写法：** 偶发命中负荷低、连续命中才累积到越阈，而且 `inc` 与 `hl` 都能被标定。建议（审计意见，未实现）：**`inc` 取 0.05–0.10、`hl` 取 2–3 min**：
- **单次命中**：峰值就是 `inc` 本身（0.05–0.10），对应的目标只有 **55.5–66.4 mm**，随后按半时衰减、**不越 70 mm**（不存在"单次命中稳态"——单次之后再无增量，负荷只会衰减）；
- **每轮连续命中**：稳态负荷 `load_ss` 为 **0.17–0.49**，对应目标 **73.3–86.2 mm**，约 **24 / 13 轮**越 70 mm（0.05/hl 2 与 0.10/hl 3）——**连续命中会越阈**，这正是"频率分级"的体现，不是缺陷；
- **若要求连续命中也不越 70 mm**，必须把 `load_ss` 压到 `0.130845` 以下，例如 `inc = 0.03, hl = 2 min`（`load_ss ≈ 0.102`，目标 66.8 mm）；这等于接受"关键词永远不能单独驱动高潮"的语义，需要用户明确拍板；
- 上表 `inc = 0.20 / 0.30` 两行（`load_ss` 0.68–2.32，目标 91.8–100 mm，后者按 `clamp(0..100)` 截顶）**不在推荐范围内**，不要把它当成推荐参数的效果：`0.683` → 11 轮越 70、不越 95；`0.969` → 9 / 23；`1.024` → 9 / 22；更大的饱和值仍 9 轮越 70、约 21–22 轮越 95。可见再往上加 `inc` 只缩短 70 mm 前的等待，并不能让"偶发命中"变得温和。

**注意：这仍然只是 `design`，没有任何文献支撑 `inc` / `hl` 的数值。**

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
- 但"无 LLM 确认"意味着**误命中直接进模型**。仓内现有的所有把自然语言转成生理输入的通道都有 LLM 或宿主参与（翻译官、`assistant/message` 唤醒、`body_act` 的 description→结构化），**没有先例是纯规则文本直接驱动生理量的**。这是本审计认为需要用户明确拍板的一点。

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
3. **加载时机**：模块 import 时加载（与 `loadParameters` 一致）。**文件不存在时静默降级为空本地表**，不能报错——否则未装 DLC 或新用户首次启动就炸。这一点可参照 `gateway/config.js:111` `dropMissingScripts` 的静默降级与 `tools/sync-organ-parameters.mjs:203-209` 对 M55 双模式的兼容注释。**文件存在但 JSON 非法时**不要静默：声明一次警告（`console.warn` 或通知）并降级为空本地表，否则用户改错词表后行为悄悄变化、无从排查；默认词表非法则应在装载时报错（那是随包发布的文件，属发布缺陷）。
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
- **`body-state.parameters` 的稀疏覆盖是唯一认可的个体差异通道**（`gateway-and-scripts.md` 第 2 节、DLC 仓 `sexual-response/README.md:14`）。任务书写"`body-state.parameters` 稀疏覆盖"是**准确的**，但要提醒：覆盖值是**数值**，所以 `arousabilityMultiplier` 只能是数字（如 1.2），不能是"高/中/低"这种枚举。

**新增倍率参数时的三条硬约束：**

1. **必须写消费者**：`README.md` 的参数表里"使用条件或限制"列要写清它乘在哪个量上；`tools/sync-organ-parameters.mjs` 的 `--check` 会静态扫描 `requireParameter(p, '...')`，**新增读取写法（如动态拼 ID）会让 `--check` 报错**（`tools/sync-organ-parameters.mjs:122-173` 的静态扫描只认 `requireParameter`、`p['id']`、字面量数组模板、`getParameterOverride` 四种写法）。
2. **不能改 `owner`**：`sexualResponse.*` 的 ID 前缀被 DLC 仓 README 当作版本兼容契约（`dsh-body-nsfw/README.md` "与主仓的版本兼容口径"写明依赖 `sexualResponse.*` 共 10 个参数）。
3. **`range` 是元数据、不强制校验**（DLC 仓 `sexual-response/README.md:16`）。倍率参数必须在脚本里自己 `clamp`，不要指望参数文件的 `range` 拦住非法覆盖。

### 6.3 证据现状

`dsh-body-nsfw/organs/human-organs/sexual-response/references/notes/` 只有两份笔记，均已登记进主仓 `organs/human-organs/references/source-index.csv`：

- `SRC-KRUGER-2003`（`kruger-2003.md`，PMID 12697037）：高潮后 PRL 升高持续、儿茶酚胺短暂、T/LH/FSH 无即时变化。**支撑"性后不应期与 PRL 相关"的方向，不支撑任何关键词/念头的强度系数。**
- `SRC-LEVIN-1985`（`levin-1985.md`，PMID 4062540）：28 名女性，达高潮潜伏期 7.8±6.2 min、中位 5.8、范围 0.75–25 min。**支撑"从刺激到高潮是分钟量级"的量级感，不支撑 thought/output/input 的相对权重。**

**因此：thought 1.0 / output 0.6 / input 0.3 以及所有倍率参数都只能是 `design`，`source: null`。** 没有任何现有文献支持"读到一个词等于多少 mm 唤起"。`AGENTS.md` 第 41 行要求"无直接证据的工程假设标 `design`"，本文建议在参数 `note` 里直接写"无文献支持来源权重分级，纯工程占位"。

---

## 7. 结论：做 / 暂缓 / 不做

### 做（Do）

**D1. 先补一个"文本进 Gateway"的入口，再谈匹配。**
`body_act` 的 `description` 在提交前被工具层/翻译官剥掉（`action-translator.js:286-290`、`:793-799`）、`io.actions` 不含时间戳（`gateway/simulation.js:78`），所以**现有工具与翻译官路径没有合法的文本来源**。但 Gateway 本身接受任意 JSON-safe 字段（`gateway/actions.js:196-220`、`gateway.js:312`、`gateway/http.js:308`），所以入口不是"造"而是"显式声明并放行"。最小可行入口是二选一：

- **（推荐）纯 JS 匹配器在插件/tools 层算出命中，随 payload 提交**：匹配器直接在 `rawDescription` 还在的地方（`tools.js:1339`，或插件层 `tools/pre-execute`）做纯 JS 匹配，得到 `cueHits` 后附加到要提交的 payload 上。`gateway/actions.js:196-220` 的 `prepareAction` 与 `simulation.js:78` 对未知字段**完全透传**，所以这是改动面最小的入口，并且**保持"纯关键词、不调用 LLM"**。
  - **直通分支**：`stripTranslatorInputFields` 只删 `description`（`action-translator.js:286-290`），`cueHits` 会原样留下；但必须由 **tools.js 服务端**计算，不能从 LLM 入参透传——`body_act` 的 input schema 是 `additionalProperties: true`（`tools.js:1288`），LLM 可以自行塞任意字段，直接信任等于开一个提示注入面。
  - **翻译分支**：payload 由 `translation.actions` 构造（`tools.js:1404-1409`），要在 `submitAction` 前把 `cueHits` 合并进去；**如果你选择让翻译官 LLM 产出 `cueHits`**，则必须同时改 `sanitizeTranslatedAction` 的 `clean` 允许列表（现在只复制 `QUANTITATIVE_OVERRIDE_KEYS` 与显式覆盖，`action-translator.js:793-799`——它是真正的丢弃点，不是 schema）与翻译器工具 schema（`:519-580`，只是给模型的声明），否则字段会在翻译分支消失；但那条路等于"LLM 确认"，与 5.2 的"纯关键词"结论冲突。
  - 无论走哪条，**入口本身不新增状态字段、不新增动作类型**；"零新字段"不成立——`cueHits`（或 `cueWeight`）就是一个新的**载荷**字段。累加器若落地仍需一个跨轮状态（第 3.3 节的 `load`），按第 6.1 节单独决定归属（那里目前给的是"暂缓"），不能算作入口零成本。
- **（备选）新增 `cue` 动作类型**：`actionTypes = ['sex', 'orgasm', 'cue']`，载荷 `{ hits: string[], weight: number }`。改动点是：`dsh-body-nsfw/organs/human-organs/sexual-response/response.ts:27` 的 `actionTypes`（`gateway/actions.js:152-169` 的 `register()` 只消费模块导出，**不需要改主仓注册表**）；`tools.js` 的 `type.enum` 由 `getAllowedActionTypes`（`tools.js:313-322`）从 `getCapabilities()` 自动取，也**不需要手改**；若要经 `body_act` 的自然语言描述提交，还得把它加进 `action-translator.js:32-39` 的 `TRANSLATABLE_ACTION_TYPES`（同时决定翻译器工具 enum `:535` 与 `sanitizeTranslatedAction` 的放行 `:776-783`）；直接 `submitAction` / `POST /actions` 则不需要。**若 `cue` 归入性类门控**，还必须在 `response.ts:28` 的 `nsfwActionCategories` 与 `action-translator.js:21` 的 `NSFW_SEXUAL_ACTION_TYPES` **同步声明**（`assertNsfwCategoriesAligned`，`:138-152`；运行期 `translate()` 以 Gateway 聚合元数据为准、不硬失败，但测试与宿主侧调用该断言时不一致会抛错）——按 `docs/gateway-and-scripts.md:76` "未声明不受门控"的语义，漏声明会让 `cue` 在 `nsfwSexual: false` 时照常通过，D5 的门控测试会失败。工作量明显更大。

**D2. 60 秒窗口按"本轮是否命中"实现，跨轮用指数衰减。**
见第 3 节。`dt` 恒 60、`io.actions` 无时间戳是硬约束；不要假装能做亚轮窗口。

**D3. 词表走独立的只读加载器，不走参数覆盖。**
见 5.3。`lib/parameters.js` 只接受数值，词表必须另开文件；放 `<bodyDir>/sexual-keywords.local.json`，缺失静默降级。

**D4. 否定词行为写进 README 的"未建模"。**
见 5.1。接受"不 xxx 与 xxx 同效"，但显式声明，别让读者以为它懂句法。

**D5. 测试清单（若落地）：**
- **单元测试**（`dsh-body-nsfw/test/` 下新增匹配器测试）：中英文、大小写、标点、否定词、本地表覆盖/合并的行为；**本地词表缺失时静默降级为空表**（不抛错、不阻塞启动）；**本地词表是非法 JSON 时降级并上报一次警告**（不能只 catch 后静默，否则用户改错词表永远不知道）。
- **窗口测试**：同一轮多次命中只计一次、跨轮指数衰减、`remainingSexMin` 用尽后目标归零。
- **网关测试**：命中经 `sex` 动作进 `sexualResponse` 后 `arousalMm` 与 `phase` 的轨迹。
- **参数测试（会真实变红的三个点）**：
  1. **NSFW 包仓 `dsh-body-nsfw/test/organs.sexual-response.test.mjs:88-123`**——该用例断言 `response.parameters.json` **恰好** 6 个参数 ID（`:105` `assert.deepEqual(Object.keys(byId).sort(), Object.keys(expected).sort())`）并 `deepEqual` 整份 `loadParameters` 结果（`:115`）；新增 `sexualResponse.arousabilityMultiplier` 会**立即失败**，必须同步更新 `expected` 表与加载结果断言；
  2. **DLC 仓 `organs/human-organs/sexual-response/README.md`** 的生成参数表（`<!-- organ-parameters:start -->` 块，`:11-39`）与"6 项 `design`"的手写描述（`:129`）——参数表须重跑 `sync-organ-parameters.mjs --write` 同步，手写清单须改；
  3. **主仓 `test/tools.organ-parameter-docs.test.mjs:443`** 的 `--check`（"仓库中每个清单部位和本地 JSON 已同步到 README"）——装包布局下会扫描到真实 `response.parameters.json`，README 未同步即失败。注意 `:285-317` 那个 `sexual-response` 用例是**合成 fixture**（自带假 `response.ts` 与两个假参数），**不读真实参数文件**，新增真实参数不会让它失败，不要照它改。
- **门控测试**：`nsfwSexual: false` 时关键词链路完全不产生状态变化（`gateway/actions.js:283-288` 的 403 不改状态；`response.ts:200` 的 `nsfwEnabled` 分支）。若走新增 `cue` 动作类型，必须额外断言 `cue` 在 `nsfwSexual: false` 时被 403（见 D1 备选的声明要求）。

### 暂缓（Defer）

**H1. `sexualResponse` 内部加 `thoughtLoad` / `desireTension` / `intrusionRate` 三个字段。** 理由：NSFW 包卸载后字段冻结在存档里（`gateway-and-scripts.md` 存档表），而这三个量本质上是"心理侧"的，放在性反应器官里会让卸载语义更难解释。若确认要做，应新建部位而不是塞进 `sexualResponse`。

**H2. 概率式并集权重（第 4.3 节方案 c）。** **实测否决了"它更稳"这个直觉**：thought 原始权重 1.0 时 `1 − (1 − 1.0) = 1.0`，与方案 (a) 完全等价。只有所有权重都远小于 1 才有区分度。真正能做分级的是方案 (d) 累加器 + 衰减，但那需要先定 `inc` / `hl` 且无证据支撑，建议等入口（D1）落地、观察真实命中分布后再定。

**H2′. `sexualResponse` 内部落"关键词强度"（不论哪种权重方案）。** 与 H1 同因：把心理侧量塞进性反应器官会让 NSFW 卸载后的残部位更难解释；且 `response.ts` 的 `sexIntensity` 语义是"局部/感官性刺激相对强度"（DLC 仓 `sexual-response/README.md:56`），关键词命中不是感官刺激。若一定要进 `sexualResponse`，应新增独立输入字段并在 README 字段表里写清它不是 `sexIntensity`。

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
| 10 项参数口径（6 本地 + 4 共享） | DLC 仓 `.../README.md:129`、`dsh-body-nsfw/README.md`"版本兼容口径" |
| 释放判据（70 / 95 / 20 / 2） | `lib/sexual-release.parameters.json`；消费者 `response.ts:173-180` |
| `libidoMm` 公式 | `organs/human-organs/brain/interoception.ts:829-848` |
| `sexualArousalMm` 软读 | `organs/human-organs/brain/interoception.ts:722-726` |
| 扩展感受通道 `sensations` | `organs/human-organs/brain/interoception.ts:354-396`（汇聚）、`notify.ts:716-750`（消费） |
| `description` 被剥离 | `action-translator.js:286-290`（直通，调用在 `tools.js:1481-1482`）、`sanitizeTranslatedAction` `:773-799`（翻译分支，唯一复制点 `:793-799`） |
| Gateway 接受任意 JSON-safe 载荷字段 | `gateway/actions.js:196-220`（`prepareAction`）、`gateway.js:312`（`submitAction`）、`gateway/http.js:308`（`POST /actions`） |
| `io.actions` 无时间戳 | `gateway/simulation.js:78`、`gateway/actions.js:30-31` |
| `dt = 60` | `gateway/config.js:7`、`gateway/simulation.js:79` |
| 参数覆盖只接受数值 | `lib/parameters.js:80-93` |
| 参数文件校验规则 | `lib/parameters.js:222-243` |
| 参数文档静态扫描 | `tools/sync-organ-parameters.mjs:122-173` |
| 现有 `session/event` 用法 | `index.js:342-348`；`tools/pre-execute` 在 `:331-340` |
| 工具 `type.enum` 动态来源 | `tools.js:313-322`、`:1201-1208` |
| DLC 装载/卸载语义 | `docs/gateway-and-scripts.md` 第 2 节（`body-modules-nsfw.json` 行） |
| 证据笔记 | `dsh-body-nsfw/organs/human-organs/sexual-response/references/notes/{kruger-2003,levin-1985}.md`；`organs/human-organs/references/source-index.csv` 第 49、63 行 |
