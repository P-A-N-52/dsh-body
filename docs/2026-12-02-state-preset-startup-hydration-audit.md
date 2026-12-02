# 存档、预设与启动注水：只读审计（S05 / M60）

日期：2026-12-02
状态：**只读审计与设计取舍记录（未改产品代码；不构成批准或已交付能力）**
事实基准：本仓 `HEAD = 73601a5`（`main` 已合 M55），Node v24.19.0；引用即 `file:line`。

---

## 一、现在的分层（当前实现）

| 层 | 谁写、谁读 | 覆盖范围 | 读入时机 |
| --- | --- | --- | --- |
| `initialState`（模块导出） | 脚本作者；`gateway/body-worker.js:30-77` 克隆并校验 JSON-safe | 部位字段的种子值；`fields` 的键必须是 `initialState` 子集 | 模块 describe 时 |
| `resetOnStart`（模块导出，可选） | 脚本作者；`startup/reset-parts.js:1` | 声明字段在“干净启用启动”时按 `initialState` 重建 | 启动脚本阶段 |
| 模块 `*.parameters.json` | 标定者；`lib/parameters.js:222` 读、`:245` 覆盖、`:255` 出值 | 证据/工程默认值，`status`、单位、范围 | 模块 import 时（`lib/parameters.js` 模块级常量） |
| 清单 `thermalDefaults` | 清单作者；`gateway/config.js:63`、`lib/thermal-profile.js:17` | **仅** 5 个温度参考 ID | Gateway 读清单时 |
| 存档顶层 `parameters` | 用户停机改；`gateway/checkpoint.js:167` 校验、`lib/parameters.js:80` 归一 | 全部参数 ID 的稀疏覆盖（有限数字或 `null`） | 启动 `store.load()` 后注入 Worker |
| 存档顶层 `profile` | 用户停机改；`gateway/checkpoint.js:137` 校验、`lib/parameters.js:31` 归一 | `weightKg`/`heightCm`（缺省 75/170）、`bodyFatPercent`、`timezoneOffsetMin`、`lactating` | 同上 |
| 存档顶层 `nsfw*` | 用户停机改；`gateway/checkpoint.js:187` 校验 | 旧版 `nsfw` + `nsfwSexual` / `nsfwLactation` | 同上，见 `gateway.js:101-107` |
| `bodies.json` | 用户维护；`multibody.js:34-79` 校验 | 挂载拓扑：`id`、`statePath`、`port`、`manifestPath`、`nsfw*` 默认、`sessions` | 插件启动时（`index.js:151`） |
| 清单 `manifestPath` | 开发者维护；`gateway/config.js:16-118` | 脚本集合、`startupScripts`、`catchUpMinutes`、`scriptTimeoutMs`、`thermalDefaults` | Gateway 启动时 |

当前参数有效值只有两级：**存档稀疏覆盖 > 模块参数文件**。温度参考 ID 是唯一的第三级，但存档 `null` 的语义分两类：4 个可空边界 `thermoregulation.normalCoreMinC` / `normalCoreMaxC` / `ambientComfortMinC` / `ambientComfortMaxC`（`lib/thermal-profile.js:11-15`）把 `null` 当作“未覆盖”，回落清单 `thermalDefaults`、再回落参数文件（`lib/parameters.js:249`）；`thermoregulation.setpointC` 也接受清单 `thermalDefaults`（缺键时走 `lib/parameters.js:251`；`lib/thermal-profile.js:20-24` 明确允许该 ID），但存档写成 `null` 是显式 null，按 null 返回、不回落（`lib/parameters.js:250`），`getThermalProfile` 随后会因基线未设而报错（`lib/thermal-profile.js:36-38`；已用 `loadParameters` 实测：setpoint 覆盖为 `null` 时返回 `null`，range 覆盖为 `null` 时取 `thermalDefaults`）。`profile` 没有“模块默认”以外的来源，也没有清单级或 `bodies.json` 级来源：缺键时逐键回落 `75 kg / 170 cm / null / false`（`weightKg`/`heightCm`/`timezoneOffsetMin`/`lactating` 见 `lib/parameters.js:31-78`），`bodyFatPercent` 的 `null` 回落单独在 `lib/parameters.js:120`。`nsfw*` 的回落链是 **存档分类开关 > 存档旧 `nsfw` > `startGateway` 默认**（`gateway.js:101-107`，Worker 侧 `gateway/body-worker.js:9-17`）。

要点：`profile`、`parameters`、`nsfw*` 在 **Worker 导入任何器官之前**注入 `lib/parameters.js`（`gateway.js:239-244` → `gateway/runner.js:97-108` → `gateway/body-worker.js:9`）。器官在 import 时读参数和 profile，因此全局规则仍是“改配置要重启，无热切换”。`bodies.json` 的 `nsfw` 会在 `resolveBodySpecs` 里被 `Boolean(...)` 强制成布尔（`multibody.js:164-166`），`index.js:175-177` 再原样传给 `startGateway` 的 `defaultNsfw*`；因此插件层已无法区分“未配置”和“显式 false”——这是预设若要作为 `nsfw` 默认值时必须绕开的一处语义缺口。

## 二、`withDefaults` 如何补缺失字段（当前实现）

`gateway/simulation.js:14-27`：

```js
function withDefaults(defaults, saved, label = 'body part') {
  if (saved === undefined) return structuredClone(defaults);
  if (!isRecord(saved)) throw new Error(`${label} is not an object`);
  const result = { ...saved };
  for (const [key, value] of Object.entries(defaults)) {
    if (!Object.hasOwn(result, key)) result[key] = structuredClone(value);
    else if (isRecord(value) && isRecord(result[key])) result[key] = withDefaults(value, result[key]);
  }
  return result;
}
```

语义（已实测核对，非推测）：

- **部位整段缺失** → 克隆整个 `initialState`；这是新增部位的唯一注水路径（`gateway/simulation.js:264-267`）。
- **字段缺失** → 补 `initialState` 值；**存档已有值（包括 `null`、`0`、`false`）一律保留**，不重算。
- **嵌套普通对象** → 递归补缺；但存档该键是 `null`/数组/标量时不递归，原样保留。
- **数组** → 只在整键缺失时克隆默认数组，已有数组不被合并或裁剪。
- **部位不是对象**（`null`、数组、标量）→ 启动直接报 `Body part <id> is not an object`，不改原档。
- **存档多余键** → 保留（`{...saved}` 起手）；未知顶层键与未加载部位也保留：`snapshot.parts` 是 `{ ...reconciled.snapshot.parts, ...loadedParts }`（`gateway/simulation.js:297-300`）。已实测“暂停启动的存档原样保留、未知顶层键保留”。
- **无法区分“旧档没有该键”和“旧档明确观测为 null”** → 这是关键限制：需要从历史推导的新字段（如分区肌糖原）**不能靠 `withDefaults` 迁移**，只能由模块自己读旧字段一次性迁移（`organs/human-organs/skeletal-muscle/regions/region-core.ts:141` 的 `readLegacyGlycogenShareG`），或由启动脚本（`initialize`）做，且必须自带幂等标记。

## 三、启动时序（当前实现，决定迁移测试的边界）

1. `store.load()`（`gateway/checkpoint.js:413-423`）：读档 → `migrateCheckpoint`（`:201`）校验 `active`/`profile`/`parameters`/`nsfw*`/`boundSessionId` → v1 才走 `migrateV1`（`:31`） → `encodeCheckpoint`（`:221`）完整校验并限大小。非法档拒绝启动、不改原档。
2. `gateway.js:234-253`：`saved.active !== false` 时才 `runner.describe({ profile, parameters, nsfw* })` 装载模块；暂停档连模块都不加载。
3. `simulation.restore`（`gateway/simulation.js:241`）：
   - `actions.reconcile`（`gateway/actions.js:393-421`）先把“已无处理者的待办动作”置 `failed`/`no-handler` 并移出批次；
   - `withDefaults` 注水；
   - 三段**硬编码迁移**：旧档缺 `climate.airTemperatureC` 时按旧参数键 `skin.sweat.ambientTemperatureC` / `thermoregulation.ambientTemperatureC` 回填并记 `startup.climateTemperatureMigration`；缺 `climate.relativeHumidityPct` 填 50；缺 `clothing.wornLayerIds` 填 `[]`（`:268-282`，测试 `test/organs.climate.test.mjs:128,154`）；
   - `thermoregulation` 每次启用启动都把 `feverSetpointOffsetC` 归 0、`effectiveSetpointC` 重算为基线（`:284-289`），因为发热偏移是上一进程的当轮发布值，不应跨进程继承；
   - **暂停恢复**（`resumedFromPause`）或**休眠首启**（`dormantOnBoot`）→ 不补算，`wallTimeMs` 重锚（`:303-313`）；
   - 否则按 `catchUpMinutes` 补算（`:304` 分支 → `catchUp`）。
4. **启动脚本**只在“无补算错误、无在途批次”时运行（`gateway/simulation.js:326-341`），且在补算**之后**——因此 `resetOnStart` 会按 `initialState` 覆盖存储快照里的对应字段（`startup/reset-parts.js:1-8`）。但它只改存储值，不产生新的发布值：`publishedParts` 只在心跳/补算轮更新（`gateway/simulation.js:185,210,414`），启动脚本的重置不写入。`test/organs.climate-thermal.test.mjs:339` 固定了这一语义：`:348` 存储字段被重置为 `initialState` 的 2，`:352` 下一轮下游 offset 仍按发布值取 0，而不是重置值 2。
5. 已实测：**休眠首启（`requireBinding` 且未绑定）会执行注水和启动脚本**，只是不调度心跳；暂停启动则完全不注水。`startup.hasSavedState`/`sinceCheckpointMs`/`resumedFromPause` 供启动脚本区分场景（`gateway/simulation.js:222-237`）。

## 四、缺失部位 / 新字段 / 旧档迁移现状

| 场景 | 现在的行为 | 已有测试 / 依据 |
| --- | --- | --- |
| 新增部位 | 整段按 `initialState` 补 | `test/gateway.checkpoint.test.mjs:87`（嵌套补缺）；各器官“旧档补值”测试 |
| 新增字段（同部位） | 缺键补 `initialState`；存档已有值保留 | 同上 |
| 需要历史推导的新字段 | 只能模块自迁移（分区肌糖原） | `test/organs.muscle-regions-gateway.test.mjs:335,387` |
| 部位从清单移除 | 残部位留在快照、不再推进；待办动作置 `no-handler`；`/capabilities` 消失 | 依据：`docs/gateway-and-scripts.md:26`（残部位/冻结）、`docs/virtual-body.md:737`（`failed(no-handler)`）、`docs/gateway-and-scripts.md:22,632`（`/capabilities` 隐藏与 `403`）；无专门测试 |
| v1 旧档 | 迁移到 v2，保留 `profile`/`parameters`/`nsfw*`/`boundSessionId` | `test/gateway.checkpoint.test.mjs:14`（无这些键的 v1）；`test/organs.thermal-profile-gateway.test.mjs:139`（seed helper `:85-95` 写出带顶层 `profile`/`boundSessionId` 的 v1 并成功启动，但未断言迁移后保留；`parameters`/`nsfw*` 不在该 seed 中） |
| 旧气候/衣层 | 三段例外迁移 | `test/organs.climate.test.mjs:128,154` |
| 发热偏移 | 每次启用启动归零重算 | `test/organs.climate-thermal.test.mjs:339` |
| `resetOnStart` | 干净启用启动按 `initialState` 重建 | `test/organs.modules.test.mjs:593` |
| 暂停档 | 不加载模块、不注水、保留空 `parts` | `test/gateway.activation.test.mjs:143` |
| 休眠首启 | 注水 + 跑启动脚本、不补算 | `test/gateway.binding.test.mjs:40`（只断言不推进，未断言启动脚本是否运行） |

## 五、是否新增 `body-preset.json`（评估与建议）

**结论：暂缓新增独立文件；若确有“同一套个体默认值挂多具身体”的需求，优先扩 `bodies.json` 条目（选项 A）。**

候选形态与代价：

- **A. `bodies.json` 条目内联 `profile` / `parameters` / `nsfw*` 默认值（推荐的最小改动）。** 现状 `resolveBodySpecs` 根本不读这些键（`multibody.js:127-166`），未知键静默丢弃，因此加键不破坏旧配置。实现点集中：`gateway.js:239-244` 把 `spec.profile`/`spec.parameters` 与存档逐键合并后再交给 `runner.describe`；`nsfw*` 作为 `defaultNsfw*` 的兜底（注意 `multibody.js:164` 的 `Boolean` 强制，需改成“未配置才回落”）。不新增文件、不新增加载器，存档仍保持稀疏。
- **B. 独立 `body-preset.json`（由 `bodies.json` 条目或 `startGateway({ presetPath })` 显式引用）。** 可复用于多具身体、可随预设目录（如 `organs/presets/human-lipid/`）一起发布。代价是新增一个必须校验形状的启动期文件，且必须定义与 `bodies.json` 的字段边界（见下）。**不建议本轮做**：目前只有 `human-lipid` 一个预设目录，`bodies.json` 已能表达“挂哪份清单”，预设文件只是把同一件事拆成两处。
- **C. 清单同目录自动发现预设（隐式加载）。** **不做。** 会让已安装用户的旧存档在升级后静默获得新默认值（`profile` 影响 `bodyComposition` 读数与所有 `scaleByBodyWeight` 速率；`parameters` 影响器官行为），违反“改证据默认值不写回个体”的边界，也无法解释为什么同一份存档换了清单目录就换了个体参数。

若以后做 B，建议的硬边界（作为设计前提，未实现）：

1. **预设只允许 `profile`、`parameters`、`nsfwSexual`/`nsfwLactation`（可选 `nsfw`）四个键**；`manifestPath`、`statePath`、`port`、`sessions` 仍归 `bodies.json`，`scripts`/`startupScripts`/`thermalDefaults` 仍归清单。理由是：`manifestPath` 决定加载哪些模块和哪些 `initialState`，必须在注水前确定，且它属于挂载拓扑而非个体默认；`startGateway` 本就在 `boot()` 读档之前读清单（`gateway.js:82-83` 先 `readManifest`，`:235` 才 `store.load()`）。把它搬进预设会制造“同一事实两处来源”，并与“一具身体一份存档、一个清单”的现有约束冲突。
2. **合并顺序：现有存档 > 预设 > 模块默认**（与现有温度三级顺序同构，`lib/parameters.js:245-253` 已有先例）。逐键合并：`parameters` 取并集后存档覆盖；`profile` 按子键合并，存档的 `null`（`bodyFatPercent`）视为显式未知、不回落预设；`nsfw*` 顺序为存档 > `bodies.json` 条目 > 预设 > 插件配置 > `false`。
3. **预设值必须是有限数字或 `null` 仅限 `bodyFatPercent`**；预设里的 `parameters` 禁止 `null`（存档 `null` 现在表示“unset/按 ID 特例继承”，预设不应复制这个歧义）。
4. **预设不写回存档、不改 `initialState`**：预设是启动期只读默认值，`initialState` 仍是模块种子，`resetOnStart` 仍是模块声明的重建清单。这样可以保持 `withDefaults` 的唯一职责。
5. 合并结果只进内存；建议在 `startup` 记录里加一个“已应用预设路径/键数”的诊断字段（类似 `climateTemperatureMigration`），不记录数值本身。

## 六、`arousabilityMultiplier` 放哪里

**结论：放模块 `response.parameters.json`（NSFW 内容仓）作为 `design` 默认值，用 `body-state.json` 顶层 `parameters` 做个体稀疏覆盖；不要放 `initialState`，也不要放预设文件。**

理由：

- 现有机制已经支持：`loadParameters` 对任意声明的参数 ID 自动套用存档覆盖（`lib/parameters.js:245-255`），无需新代码；S01/S02/S03 的审计口径也是“模块默认 + 存档稀疏覆盖”。
- 若只写进 `body-state.parameters` 而不在模块参数文件里声明，则缺单位、缺 `status`、缺范围、缺默认值，`hasParameterOverride` 虽能读到任意键（`lib/parameters.js:195-198`；任意键的归一化在 `:80-93`），但违反“可调参数放 `*.parameters.json`”的仓库约定。
- 不能放 `initialState`：`fields` 的键必须是 `initialState` 的子集，`initialState` 中未被 `fields` 声明的键不进入字段注册表，也不要求声明 `unit`/`mode`（`gateway/operations.js:46-58`；`docs/gateway-operations.md:29`）。但乘数是模型系数而非状态：① 写进 `initialState` 就是把它定义成部位状态；② 模块用 `io.write(nextPart)` 交回完整下一状态，若脚本只展开自己关心的键，未展开的乘数键可能丢失（`docs/gateway-operations.md:46,62`；`docs/gateway-and-scripts.md:83`）；③ `resetOnStart`、快照日志（`state-history.jsonl`）和 `GET /state` 会把它当状态字段处理。
- 若乘数需要随周期/激素变化，则它不该是常量参数，而应由 `response.ts` 内部计算；只有“个体恒定倍率”才适合参数。
- 生效时机：`lib/parameters.js` 在 import 时读取（模块顶层 `const`），修改后必须重启 Gateway——与现有“参数不热切换”一致。
- 该文件不在本仓（M55 拆仓后归 `dsh-body-nsfw`），本审计只给归属结论，不在本仓实现。

## 七、需要的启动迁移测试（按缺口排序）

已有覆盖（不必重复）：v1→v2（`test/gateway.checkpoint.test.mjs:14`；另有 `test/organs.thermal-profile-gateway.test.mjs:139` 实际跑过带顶层 `profile` 的 v1，但未断言保留）、嵌套补缺/保留存档值（`:87`）、`profile`/`parameters` 往返与校验（`:206`）、`bodyFatPercent` 早校验（`:256`）、`nsfw*` 往返（`:265`）、旧气候/衣层（`test/organs.climate.test.mjs:128,154`）、发热归零（`test/organs.climate-thermal.test.mjs:339`）、`resetOnStart`（`test/organs.modules.test.mjs:593`）、分区肌糖原迁移（`test/organs.muscle-regions-gateway.test.mjs:335,387`）、暂停不注水（`test/gateway.activation.test.mjs:143`）、休眠不补算（`test/gateway.binding.test.mjs:40`）。

建议新增（写入任务所述两个测试文件即可覆盖大部分）：

1. **`test/gateway.activation-recovery.test.mjs`：休眠首启执行启动脚本、绑定后首个在线轮看到已注水状态。** 现在只断言“不推进”，没有断言初始化器是否运行（本审计实测会运行）。固定这一语义，避免以后误改成“绑定后才注水”。
2. **同文件：暂停档写入新模块后仍不注水；`active: true` 重启才按 `initialState` 补段。** 覆盖“暂停期间新增部位不产生半初始化状态”。
3. **`test/dsh.multibody.test.mjs`：`bodies.json` 条目内联 `profile`/`parameters` 默认值（若采纳选项 A）。** 断言两具身体共用清单但各自有效 profile 不同（现有 `test/extensible-body.gateway.test.mjs:51` 已覆盖存档级差异，缺的是“无存档时由挂载配置提供”）；断言存档值覆盖挂载默认值；断言未知键仍被忽略、不报错。
4. **同文件：`nsfw*` 三级回落。** 具体断言“`bodies.json` 未写 `nsfwSexual` 时不应被 `Boolean(undefined)` 压成 false 覆盖预设/插件默认”——这需要先修 `multibody.js:164` 的强制转换，是选项 A 的前置条件。
5. **`test/gateway.activation-recovery.test.mjs`：移除模块后的残部位与 `no-handler`。** 先启动含 `sexualResponse` 替身的清单并提交待办动作，再以无该模块的清单重启：残部位逐字段不变、动作 `failed`/`no-handler`、`/capabilities` 无对应动作、存档不被改写。这是 NSFW 拆仓后最常见的真实迁移路径，目前只有文档（残部位 `docs/gateway-and-scripts.md:26`、`no-handler` `docs/virtual-body.md:737`、`/capabilities` 与 `403` `docs/gateway-and-scripts.md:22,632`）没有测试。
6. **`test/gateway.checkpoint.test.mjs`（超出任务列出的两个文件，但最合适）：v1 档带顶层 `profile`/`parameters`/`nsfw*` 迁移后显式断言保留。** `migrateV1` 已展开这些键（`gateway/checkpoint.js:122-127`），`test/organs.thermal-profile-gateway.test.mjs:139` 也只“跑过”带 `profile`/`boundSessionId` 的 v1 而未断言其迁移后保留；`parameters`/`nsfw*` 的 v1 路径没有覆盖。补测时只需断言迁移后的存档字段与迁移前逐键相等即可。
7. **同文件：部位为非对象（`null`/数组）时拒绝启动且不改原档。** 现在只测了 `notifications` 非数组。
8. **同文件：存档字段显式为 `null` 时不被 `initialState` 覆盖。** 固定“`null` 是观测/未知，不是缺失”的语义；这条最容易在以后重构 `withDefaults` 时被破坏。
9. **若采纳预设文件（选项 B）：** 预设与存档逐键合并、预设 `parameters` 含 `null` 被拒绝、预设 `profile` 只给体重时身高仍回落内置默认、预设不得含 `manifestPath`/`statePath`、存档 `null` 不被预设覆盖。合并逻辑单测放 `test/dsh.multibody.test.mjs`，网关级放 `test/gateway.activation-recovery.test.mjs`。
10. **`arousabilityMultiplier`：** 在参数归位后，至少测“模块默认 1.0 与存档覆盖 1.2 下同一 `sex` 动作的唤醒轨迹不同、存档覆盖不写回模块文件、重启后仍生效”。该测试属 NSFW 内容仓，不在本任务范围。

## 八、风险与不确定

- **`withDefaults` 的无差别补缺是当前唯一的“自动迁移”**；任何“新字段应按历史重算”的需求都不能交给它，否则会把 `initialState` 种值当成迁移结果。新增字段时必须在模块 README 写明“旧档补种子值、不反推历史”，并在需要时自写一次性迁移。
- **`resetOnStart` 与补算的先后**（先补算、后重置）是已测语义，但只对两个组成读数模块和测试替身生效；给真实库存字段加 `resetOnStart` 会静默清零，文档已警告（`docs/gateway-and-scripts.md:74`）。
- **`bodies.json` 的 `Boolean` 强制**使“未配置”不可表达；在修掉之前，任何“预设提供 `nsfw` 默认值”的方案都会失效或与显式 false 混淆。
- **`profile` 变更不会重算已存库存**：只影响 import 时读取的速率/缩放和带 `resetOnStart` 的读数；体重改变后旧存档的既有体积/质量保持原值。这是当前设计，不是缺陷，但文档只在参数边界处隐含说明。
- **未验证**：本轮没有跑 `npm test`（纯文档改动，按仓库约定不必）；没有实机 DSH 会话；`body-preset` 只是取舍建议，没有实现或原型。第五节、第六节均为设计建议，不是当前能力。
