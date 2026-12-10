# 场景回放死数据审计（C3 / Beads dsh-inb 宽泛化）

> **审计基准：** worktree wt-64 HEAD `d52b9dc`（main 快照 + 基线未提交改动），2026-12-10。已核对 `tools/replay.mjs`、场景文件、`docs/gateway-and-scripts.md`、`tools/verify-m6-insulin-response.mjs` 与主检出逐字节一致，无漂移。
> **性质：** 只读审计（除本文档外零代码改动）。区分**当前实现**、**死数据事实**与**取舍建议**；建议不等于批准实现。
> **落盘编校注记（M70 / C8，2026-12-10，r1 评审后修订）：** 本报告源自已 abandoned 的 survey 任务 M64（C3，Beads dsh-inb 宽泛化），由 worker 提交于废弃分支 `feat/c3-scenario-replay-dead-data-audit` 的 commit `84203fc`，经 cherry-pick 落盘至本分支，审计正文未作任何内容、数据或引用改动。落盘基准 HEAD `1c1213f` 与上述审计基准 `d52b9dc` 逐字节一致（tree hash 相同），故不存在基准漂移。编校抽查 `file:line` 引用 20 处（覆盖 `tools/replay.mjs`、`tools/verify-m6-insulin-response.mjs`、场景文件、`test/organs.m6-insulin-response.test.mjs`、`levine-2015.md`、`source-index.csv`、`docs/gateway-and-scripts.md`、m1-scope plan、`README.md` 各来源），其中 18 处精确命中；2 处恰差一行，均系**原审计正文自带的非漂移性误差**（非落盘基准变动所致），按编校纪律不改原文数字，仅在此注明：`replay.mjs:466`（§2.2 `protocol.actions` 行）实际指向空行，目标语句 `buildActionsByMinute(scenario.protocol.actions)` 在 `:465`；`replay.mjs:583`（§2.1 `id` 行）实际指向 `manifest: {`，目标回显 `scenario: scenario.id` 在 `:582`。

## 1. 场景文件消费方全集（全仓 grep 确认，仅 4 类）

1. [`tools/replay.mjs`](../tools/replay.mjs) —— 主回放器（legacy 5 模块模式 + `--manifest` 全清单模式）。
2. [`tools/verify-m6-insulin-response.mjs`](../tools/verify-m6-insulin-response.mjs) —— M6 双臂对照器，只消费 `m6-standard-meal-75g.json`（及测试内临时场景）。
3. [`test/organs.m6-insulin-response.test.mjs`](../test/organs.m6-insulin-response.test.mjs)（`:84`、`:179`）—— 消费 `*.result.json` 输出存档做逐位回归。
4. `tools/replay.mjs:15-25` 的 `looksLikeScenarioFile()` —— 仅探测 `observe`/`protocol` 键存在性，用于 CLI 参数猜测。

`ui/`、`lib/`、`gateway/`、`openclaw/`、`tools/verify-integrated-body.mjs`（内置 `scenarioActionPlan()`，不读文件）、`test-support/` 均**不消费** scenarios/。

## 2. 输入场景字段消费矩阵（5 份输入场景 × 字段 × 两个消费方）

### 2.1 顶层字段

| 字段 | replay.mjs | verify-m6 | 判定 |
|---|---|---|---|
| `schemaVersion` | 不读 | 不读 | **死数据（全部场景）**：无任何校验 |
| `id` | 读，只作输出回显（`replay.mjs:505,583`） | 读，回显+动作 ID 前缀（`verify-m6-insulin-response.mjs:208,572`） | 活，纯回显 |
| `source` | 不读 | 不读 | **死数据（仅人类读者）**；m1-levine 的值 `pending:levine-2015` 是陈旧 citekey，登记 ID 已是 `SRC-LEVINE-2015`（[`source-index.csv`](../organs/human-organs/references/source-index.csv) 第 10 行；`docs/superpowers/plans/2026-11-20-m1-scope.md:344` 已点名待改） |
| `note` | 不读 | 不读 | 死数据（仅人类读者，但**是合规的证据/边界载体**） |
| `startTime`/`timezone` | 读（`replay.mjs:252-253`，breakfast 场景在用） | 不读（硬编码 `DEFAULT_NOW_MS`） | 单消费方活字段 |
| `profile`/`parameters` | 读（`replay.mjs:236-258`） | 不读 | 已实现但 **5 份场景无一使用**的悬空功能（CLI 与测试在用） |
| `baseline` | 读并覆盖初始 parts（`replay.mjs:387-393` 共用函数） | **不读**（m6 场景 `baseline:{}` 恰好为空，无影响） | 单消费方活字段，有重大语义坑（见 4.2） |
| `expected` | **不读** | **不读** | **死数据（全部场景）**：4 份是 `{}`，唯一非空的 m1-levine 6 个 Levine VAS 目标值无任何代码消费；计划中打印偏差的 `m1-replay.mjs` 从未创建，现有测试只断言方向性不等式 |
| `protocol` / `observe` | 见 2.2 / 2.3 | 见 2.2 / 2.3 | — |

### 2.2 `protocol.*`

| 字段 | replay.mjs | verify-m6 | 判定 |
|---|---|---|---|
| `actions` | 读（`replay.mjs:466/546`），`expandScenarioAction` 展开 `presetId`/`mealId`/`foodId` 后按 `atMin` 分桶，**第 t 轮投递 `atMin = t − 1`** | 读（`verify-m6-insulin-response.mjs:203`），**不展开 `presetId`**，同 lag-1 | 双消费方活字段，语义有分叉（见 4.4） |
| `preMeal` | **不读** | **不读** | **完全死数据**：全仓唯一实例 [`scenarios/m1-liquid-meal-levine-355.json`](../scenarios/m1-liquid-meal-levine-355.json) 第 6–8 行，条目只有 `description` 无 `type`，无机器可执行载荷；且 `atMin: -120` 在 lag-1 调度下**永远取不到、静默丢弃** |
| `fasted` | **不读** | **不读** | **死数据**：4 份场景 + `test/organs.m6-insulin-response.test.mjs:136,228` 两处 fixture 写了它；空腹实际由初始状态决定（stomach 初始 0 mL、`catchUpMinutes: 720`），此键无初始化语义 |

### 2.3 `observe.*`

| 字段 | replay.mjs | verify-m6 | 判定 |
|---|---|---|---|
| `atMin` | 读，与 `postMealMin` 合并（`replay.mjs:460-464/541-544`） | 读（`verify-m6-insulin-response.mjs:212`）仅采样 timeSeries | 活 |
| `postMealMin` | 读，**与 `atMin` 无差别合并**（零点 = 仿真 t=0 而非“餐后”） | **不读** | replay 内活但语义退化为 `atMin` 别名（m1-levine 无歧义只因餐恰在 t=0） |
| `signals` | 读（`replay.mjs:470/530-539`） | **不读**——verify-m6 硬编码指标集 | 单消费方活字段 |

## 3. 死数据清单

| # | 死数据 | 位置 | 性质 |
|---|---|---|---|
| 1 | `protocol.preMeal` | `scenarios/m1-liquid-meal-levine-355.json:6-8`（唯一实例） | 结构性死数据 + 不可执行 + 负 `atMin` 引擎不支持 |
| 2 | `protocol.fasted` | `m1-water-240.json`、`m6-standard-meal-75g.json`、两个 breakfast 场景 + 测试 fixture 两处 | 纯标注，无消费者，易被误读为有初始化语义 |
| 3 | `expected` | 全部 5 份输入场景 | 无比较器；m1-levine 的是“留待校准”占位 |
| 4 | `schemaVersion` | 全部场景 | 无校验器 |
| 5 | `source` | 全部场景 | 仅人类读者；m1-levine 的值是陈旧 citekey |
| 6 | `note` | 全部场景 | 仅人类读者（合规用途，不建议动） |
| 7 | `profile`/`parameters`（场景内版） | 无场景使用 | 已实现无采用者 |
| 8 | `observe.postMealMin` 独立语义 | `m1-liquid-meal-levine-355.json` | 实现上退化为 `atMin` 别名 |

## 4. 实际回放语义 vs 文档记载的差距

文档现状：`docs/gateway-and-scripts.md:95` 对场景格式只有一句“提供回放的动作、时间线或观测条件”；`:631` 描述 manifest 模式机制；[`2026-12-08-intake-presets-and-replay.md`](./2026-12-08-intake-presets-and-replay.md) §1.3 描述 `startTime`/`timezone`/`profile`/`parameters`/`presetId`。**没有任何文档列出完整场景格式、说明哪些字段被忽略、说明 `atMin` 丢弃规则、说明 `expected` 不比较。**

未文档化的实际语义：

1. **动作调度**：第 t 轮（t ≥ 1）投递 `atMin = t − 1`；`atMin < 0` 或 `atMin ≥ 最大观察时点` 的动作**静默丢弃**（永不投递，无警告）。
2. **`baseline` 覆盖的两种命运**：对存量类字段（`stomach.volumeMl`、`stomachGhrelin.minutesSinceEnergyIntake`）覆盖持久；对**每轮重算的读出**（`interoception.fullness` = baselineMm + 增益×输入，`interoception.ts` 心跳内现算）只活到 simMin 0，第 1 轮即被公式覆写。m1-levine 的 `baseline.interoception.fullness: 5.7` 即属后者——实测 replay 输出 simMin 0 = 5.7、simMin 10 起 38.3–41.1，与 `expected` [26.7 … 10.5] 全面背离（design 模型未校准，scenario `note` 已声明）。**`baseline` 不是表达“受试者餐前状态”的有效通道**。
3. **`baseline` 无守恒/一致性检查**：可写出体积与 `mealQueue`/能量/固体小计互相矛盾的胃状态。
4. **verify-m6 与 replay 消费分叉**：verify-m6 忽略 `baseline`/`observe.signals`/`observe.postMealMin`/`startTime`/`timezone`/`expected`，不展开 `presetId`（m6 场景恰好不用预设；换场景即坑），`durationMin` 由参数硬编码 360/180，不从 `observe` 推导。
5. `*.result.json` 是 verify-m6 的**输出存档**（schema 与输入场景不同），只被回归测试逐位比较。
6. legacy 模式（无 `--manifest`）硬编码 5 模块、无通知收集；manifest 模式复用 Gateway runner、收集通知、自动追加 bodyFluid/核心温默认信号。`README.md:56-59` 展示两种用法未解释差异边界。

## 5. `preMeal` 取舍分析（核心交付）

### 5.1 学术意图（已核实）

- [`levine-2015.md`](../organs/human-organs/stomach/references/notes/levine-2015.md) 第 23 行：午夜后禁食，试验前 2 h 进食 118 mL 苹果汁 + 1 片白吐司，之后继续禁食。
- 同文件第 75 行：**“餐前 2 h 的苹果汁与白吐司意味着‘空腹’不是整夜空胃；场景初态必须保留这个 premeal，不能设为零。”**
- 同文件第 66 行：该场景定位是安慰剂臂的**开发重放目标**。
- `source-index.csv` 第 10 行的 `premeal_state` 列已登记同一事实。

### 5.2 但现在“支持 preMeal 回放”买不到的 fidelity

1. **读出本身不可比**：`fullness` 是 design 线性代理、从未用 Levine 校准。实测轨迹 38–41 mm vs 目标 26.7→10.5 mm，偏差主因是模型本身，不是餐前状态缺失。
2. **机器可执行载荷不存在**：条目只有 `description`；苹果汁/吐司宏量营养素未登记证据（“不猜”纪律禁止凭常识编造；苹果汁不在 [`lib/food-presets.json`](../lib/food-presets.json)）。
3. **固体排空未标定**：吐司要走 `mealKind: solid` 路径，`stomach.emptying.solidHalfTimeMin = 68.7` 是 design 无来源（stomach README 参数表）；M1 明确“固餐排空不标定”。即使补全载荷也是未验证输出。
4. **负时间轴不存在**：支持 `atMin: -120` 需要给 replay 与 verify-m6 加餐前阶段概念，改动两类工具。
5. **幅度小**：118 mL 液体 2h 后基本排空，残余影响主要在 ghrelin 空腹计时（120 min 上升刚起步，onset 180 min）与少量 nutrient exposure——0–60 min 窗内为二阶小项。

### 5.3 建议：**删除该字段，preMeal 仿真支持整体暂缓**

**做（可立即执行的小改动）：**

- 从 `m1-liquid-meal-levine-355.json` 删除 `protocol.preMeal`，在 `note` 补一句“餐前 2 h 苹果汁+白吐司未建模，见 levine-2015.md §7”。理由：(a) 证据已在 `levine-2015.md` 与 `source-index.csv` 双处登记，**学术意图零丢失**——证据纪律要求的是台账级登记，不是场景文件里不可执行的片段；(b) 死数据的危害是误导读者以为它被回放（dsh-inb 正是这样被发现的）；(c) 该字段连可执行载荷都没有，未来真支持时也必须重写（补证据化营养载荷），现条目无迁移价值。
- 顺手改 `source` 字段 `pending:levine-2015` → `SRC-LEVINE-2015`。
- 在 `docs/gateway-and-scripts.md` 补场景格式契约：消费字段清单（`id`/`protocol.actions`/`baseline`/`observe.atMin`+`postMealMin`+`signals`/`startTime`/`timezone`/`profile`/`parameters`）与**忽略字段清单**（`schemaVersion`/`source`/`note`/`expected`/`protocol.fasted`/`preMeal` 及未知键——replay 对未知键静默），并写明 `atMin` 丢弃规则、`baseline` 两种命运、`fasted` 无初始化语义、verify-m6 与 replay 的分叉。

**暂缓（有依赖链）：**

- replay 的 preMeal/负时间支持、`expected` 自动比较器、偏差报告工具：全部以“消化-体感链校准”为前提。顺序：先有固体排空与 fullness 的证据级校准 → 设计场景协议负时间/餐前阶段 → 补 premeal 营养载荷证据 → 最后工具支持。在不可比的模型上仿真正确的餐前状态是 precision theater。
- `expected` 字段可在 m1-levine 中保留不动（有证据出处、Table 1 逐点一致的校准目标占位），但应通过文档明确它当前无消费者。
- verify-m6 与 replay 消费语义对齐（`baseline`、`signals`、`presetId` 展开、`postMealMin`）；`protocol.fasted` 处置（删除或文档降级）——建议并入校准阶段统一设计。

**不做：**

- 不保留 description-only `preMeal`；
- 不做“识别键名、打印警告但不执行”的半支持——要么真执行要么没有；
- 不用 `baseline` 手写编造 premeal 残余状态（体积/ghrelin 计时/nutrient exposure 全是不可验证猜值，违反证据纪律）；
- 不给 `protocol.fasted` 加布尔初始化语义（空腹应由显式初始状态/补算分钟表达，布尔旗标是二义性来源）。

## 6. 明确的 做 / 暂缓 / 不做

| 类别 | 项 |
|---|---|
| **做** | ① 删 `protocol.preMeal` 并把 premeal 事实并入场景 `note`；② `source` 改 `SRC-LEVINE-2015`；③ `docs/gateway-and-scripts.md` 补场景格式契约（消费/忽略字段、`atMin` 丢弃规则、`baseline` 两种命运、`fasted` 无语义、两消费方分叉） |
| **暂缓** | ④ replay preMeal/负时间轴支持；⑤ `expected` 自动比较/偏差报告；⑥ verify-m6 与 replay 消费语义对齐；⑦ `protocol.fasted` 处置——⑤⑥⑦ 建议并入“消化-体感链校准”阶段统一设计 |
| **不做** | ⑧ 保留 description-only `preMeal`；⑨ 半支持；⑩ `baseline` 编造 premeal 残余；⑪ `fasted` 布尔初始化语义 |

## 7. 附带记录

- m1-levine 实测回放 fullness 38–41 mm vs Levine 目标 26.7→10.5 mm，属 design 模型已知未校准状态（scenario `note` 已声明），仅作量化记录，不算新发现。
- 两工具对负值/超范围 `atMin` 均静默丢弃，场景作者写错无任何信号（已在暂缓项 ⑥ 中覆盖）。
