# 字段、参数与兼容路径去留审计（第五期）

**状态**　证据清单，供逐项决定去留；本文不构成删除批准。涉及可观察行为变化的删除需另行提出，写明迁移与回退方式。

**口径**　三个独立只读审计切片（lib 导出、器官字段与参数、gateway/兼容路径）按统一证据标准交叉核对：默认 `unset` 或文本搜索无命中都不足以证明无人使用；存档兼容与外部消费者经机制核实（checkpoint round-trip、`parameterFiles` 冻结快照、并排仓库 `dsh-body-nsfw` 符号链接直接 import 主仓 `lib/`）。

## lib 导出符号（279 个具名导出全量）

### 可删除候选（32 项）

**A1 完全死代码（3 项）**——定义后全仓无任何使用，含定义文件自身：

| 候选项 | 位置 | 证据 |
| --- | --- | --- |
| `totalSoilG` | lib/garment-exposure.js:65 | 全文搜索仅命中定义行；soil 键固定枚举，无动态键风险；不进存档与工具输出 |
| `WEAR_PARTS` | lib/wardrobe.js:31 | `Object.keys(WEAR_PART_VOCABULARY)` 的冻结副本，0 命中 |
| `NSFW_CATEGORIES` | lib/parameters.js:239 | 0 命中；`getNsfwCategorySetting` 内部分支用字面量，删除无行为影响 |

**A2 多余 export（28 项）**——定义本体在文件内有真实运行时消费（旧存档值校验、模板数据契约校验、内部计算），仅 `export` 无外部读者。删除仅移除 `export` 关键字，无行为变化、无哈希影响：

- lib/bed-ac.js：`DUVET_TYPES`、`BED_COVERAGES`、`BED_EVENTS`、`AC_MODES`、`AC_FAN_LEVELS`、`AC_TARGET_TEMP_MIN_C`、`AC_TARGET_TEMP_MAX_C`、`AC_TIMER_MAX_MIN`、`BED_AC_ACTION_OPS`
- lib/shower.js：`SHOWER_ACTION_OPS`、`SHOWER_END_REASONS`、`normalizeWetZones`
- lib/dsh-binding.js：`BINDING_MODES`、`canonicalFolderPath`、`resolveExplicitSessionTarget`
- lib/garment-exposure.js：`SOIL_KEYS`、`substrateG`、`odorWetFactor`
- lib/intake.js：`NUTRITION_STATUSES`、`RECORDED_NUTRITION_SOURCES`、`createNutritionField`
- lib/regional-thermal.js：`EXTREMITY_ZONES`
- lib/tools/feelings-evaluate.js：`LEVEL_RANK`、`collectCustomSensations`
- lib/wardrobe-observation.js：`OBSERVATION_ZONE_LABELS`
- lib/wardrobe-slots.js：`WEAR_PART_LABELS`、`WEAR_LAYER_LABELS`、`rankInZone`
- lib/wardrobe.js：`GARMENT_THICKNESSES`、`GARMENT_CATEGORIES`、`WARMTH_LEVELS`、`WEAR_FEEL_FITS`、`WEAR_FEEL_TEXTURES`、`WEAR_FEEL_ENCLOSURES`、`WEAR_FEEL_SEAMS`、`GARMENT_DRYING_RATE_STATUSES`、`GARMENT_CLEANLINESS`
- lib/wearing-feel.js：`WEAR_FEEL_TUNABLES`
- lib/weather.js：`OPEN_METEO_ENDPOINT`、`DEFAULT_WEATHER_TTL_MS`、`DEFAULT_WEATHER_TIMEOUT_MS`、`redactIpInText`、`normalizeCoarseLocation`

（计数：上列 36 个符号归属 28 个导出声明项。）

**A3 跨仓无终端消费者（1 项）**——`resolveEffectiveRefractoryMin` 的**导出面**（lib/sexual-release.js:54）：nsfw 仓 `response.ts:32` 有重导出但全仓无调用。删除须跨仓同步移除该重导出行，属跨仓协调事项。**注意：函数本体在文件内被 `evaluateSexualRelease`（lib/sexual-release.js:85）真实消费，只能删 export，不能删本体——与 A2 同型；同文件 `evaluateSexualRelease` 与 `orgasmAllowedMm` 是 nsfw 仓真实消费，必须保留。**

### 暂缓候选（15 项）

| 候选项 | 现状 | 待决定事项 |
| --- | --- | --- |
| `getNsfwSetting` / `getNsfwCategorySetting`（lib/parameters.js） | 生产代码全走 `getNsfwSexual/LactationSetting`，仅测试消费 | 测试意图：兼容守护还是活契约 |
| `getFoodCatalog`（lib/food-catalog.js） | 仅测试（intake.presets ×4）；运行时只走窄口 | 目录完整性测试是否改写经窄口 |
| `FOOD_CATALOG_VERSION` | 常量仅测试；同值经工具 JSON 输出版本戳流向 LLM | 是否需要对外版本比对入口 |
| `FOOD_PORTION_BASES` | 本体是 food-presets.json 数据契约校验必须留 | 仅 export 去留 |
| `validateRecordedNutrition` / `readIntakeRecord` | 前者内部 3 处生产调用保留无疑；后者内部 0 调用仅测试 | `readIntakeRecord` 测试锚点价值 |
| `getFullBedAcExposureSpecs` / `getFullIntakeExposureSpecs` | 仅测试用作「摘要确实比全量短」度量基准 | 删除即删除该度量能力 |
| weather.js Open-Meteo 接入栈（`createWeatherService`/`resolveCoarseLocation`/`buildOpenMeteoUrl`/`parseOpenMeteoCurrent`/`createRecordedWeatherSnapshot`/`toOutdoorWeatherAction`，约 250 行） | **全部仅测试消费**；生产路径只有 `sanitizeWeatherSnapshot` 与 `containsRawIpFieldOrValue`；天气快照靠宿主/用户经 `set_environment` 注入 | **功能级去留**（预留能力 vs 死功能），建议独立议题提出，不混入符号级删除 |
| `getStarterWardrobeSpec` | 与 `getWardrobePackSpec('starter')` 返回同一数组，功能重复；pack 概念前的旧入口 | 删测试锚点后可直接删 |
| `parameterSource` | 内部 1 处错误消息 + 仅测试 | 仅 export 去留 |
| `SELF_TOUCH_ZONES` | 内部生产校验在用 | export 语义可读性价值极小，倾向保留 |

### 保留（232 项）

有生产读者，含 lib 内部生产链、tools.js/action-translator.js 门面、nsfw 外部仓消费。**风险提示：**`GARMENT_DRYING_RATE_STATUSES`、`GARMENT_CLEANLINESS`、`BED_EVENTS`、`SHOWER_END_REASONS`、`SOIL_KEYS` 的本体是旧存档值校验器只能删 export；`LEGACY_THERMAL_LAYER_DISPLAY` 是旧存档 layerId 兼容映射，整个保留；`dsh-body-nsfw` 经符号链接直接 import `lib/parameters.js` 与 `lib/sexual-release.js`，这两份文件全部现存导出按外部契约对待。

## 器官字段与参数（54 个模块实例、332 个字段行、59 份器官参数文件全量）

**总结论：没有满足删除条件的器官级字段或参数。** 可删除计数 0。

### 写-only 观测/记账读数（约 30 个字段、9 组）→ 暂缓

统一理由：删除不影响任何动力学，但全部有场景回放/Gateway 测试断言消费，经 `GET /state` 通用快照对外可见属既有外部表面，旧存档含历史值。若要清理，正确做法是单独提案把「观测读数」契约显式化，而非按无消费者删除。

| 组 | 字段 | 备注 |
| --- | --- | --- |
| 酸碱代理读数 | `bloodOxygen.ph`/`hco3MmolL`/`paco2MmHg`/`co2ProductionMlMin`/`co2EliminationMlMin` | 头注释明示「当前无器官模块消费者，只供场景/Gateway/观察读取」 |
| 氧耗分解 | `bloodOxygen.basalOxygenDemandMlMin` | activity/digestion 分量有消费者，basal 分量悬空 |
| 肾尿渗请求 | `kidney.urineOsmolalityRequestMOsmKg` | 无任何消费者；最干净的纯读数个案 |
| 能量分解面 | `energyBalance.resting/activity/digestionEnergyKcal`（`expenditureEnergyKcal` 实系保留） | 场景回放断言 |
| 慢体重派生 | `energyBalance.slowBodyMassKg` | 每轮由 FM+FFM 重算 |
| M57 脂肪氧化链 | `fatOxidationKcal`/`fatOxidationShare`/`fatOxidizedG`/`rqProxy`/`substrateUnassignedKcal`/`cumulativeFatOxidationKcal` | 26 个门控参数仓库默认 `unset` 关闭 |
| 摄入诊断账 | `energyBalance.estimatedIntakeEnergyKcal`/`unaccountedIntakeCount`；`bodyFluid.sodiumIntakeMmol`/`estimatedSodiumIntakeMmol`/`unaccountedSodiumIntakeCount` | 「不拿未知当 0」的诊断账 |
| 乳糖观测端 | `smallIntestine.digestedLactoseG`/`digestedLactoseTotalG`、`colon.fermentedLactoseG`/`fermentedLactoseTotalG`/`defecatedWaterTotalMl` | 质量守恒验证链 |

### 保留

- 内部动态记忆/同轮 transfer 链字段（`kidney.reninRelative`、`autonomic.posture`、`physicalActivity.activityKind`、乳糖转移链等），逐行核实 `prev.` 反读与同轮 transient 的区别。
- **全部 59 份器官参数文件无未读参数**：唯二零文本命中均为动态键误报（`clothing.<layerId>.evaporationMultiplier` 模板键、experiments 动态键）。大量 `unset` 参数是 legacy/新模型门控开关；checkpoint `parameterFiles` 冻结快照缺失即报错，删参数 ID 破坏冻结快照兼容。
- **14 组 legacy 兼容分支全部保留**：均有测试覆盖或契约理由（存档兼容、可替换性、门控双轨迹对照、清单变体入口）。无测试覆盖且无契约理由的 legacy 分支不存在。
- **`retiredParts` 机制保留**：写入（simulation/runtime/checkpoint/admin）、读取（body-worker、HTTP `includeFrozen`、view-service、ui、preflight）与测试链完整，是文档化存档契约（Strategy A 重装可恢复）。

## gateway/兼容路径（第三切片）

审计基线 `.worktrees/p5` HEAD `84a5a14`，只读取证未执行测试；「测试覆盖」结论基于测试源码静态阅读。

### 可删除候选（5 项）

| # | 位置 | 证据 |
| --- | --- | --- |
| D1 | `gateway/checkpoint.js:126` v1 迁移动作记录写 `legacy: true` | 全仓搜索仅此一处命中，无任何读取者；纯写不读的标记字段。已迁移落盘的旧档残留值不被读取，无需清档 |
| D2 | `gateway/http.js:16` `isWriteFrozenRoute` 中正则 `/^\/notifications\/[^/]+\/(?:ack\|receipt)$/` | 路由器从不存在 `/notifications/<id>/ack\|receipt` 路由；`git log -G` 全历史无实现记录。死正则分支，行为风险为零。删除时同步修正 `docs/gateway-and-scripts.md:15` 中声称该路由存在的文档 |
| D3 | `gateway/simulation.js:47-48,59` 形参 `initialWriteFrozen`/`initialWriteFreezeReason` | 唯一构造点 `runtime.js:416` 恒传 `isWriteFrozen` 函数；回退分支与 `void initialWriteFreezeReason` 显式弃值均为死代码。**注意 `startBodyRuntime`/`startGateway` 对外的 `initialWriteFrozen` 选项是 runtime 现役入参，不能删** |
| D4 | `adapters/dsh-updater/src/coordinator.js:2395` `export const createCoordinator` 别名 | 全 adapters 零引用，消费者全用 `createUpdateCoordinator`；适配器面向外部宿主，第三方脚本按旧名引用会断——风险低但非零 |
| D5 | `adapters/dsh-updater/src/util.js:142` `existsNormalized`、`:258` `jsonClone` | 三个适配器含 test/verify 零引用，死导出 |

### 暂缓候选（7 项）

| # | 位置 | 待决定事项 |
| --- | --- | --- |
| F1 | `ui/core/body-map.js`（213 行） | 生产零消费者，仅测试与 view-server 资产登记；但设计文档把它列为「待登记进 build-client 的新增模块」——可能是**接线未完成的新功能**而非遗留死代码。先确认意图 |
| F2 | `openclaw/plugin.js:295-307` `getBodyToolsForGateway` 翻译官委托包装回退分支 | 当前代码形状下不可达（门面与真实 gateway 都有 `getStatePath`），但它掩盖真实缺陷：门面 `getStatePath(sessionId)` 要求 sessionId，而 `resolveTranslationHistoryPath` 无参调用，多身体未映射会话时 `requireGateway` 抛错、翻译官构造整个失败。**建议移交缺陷处理，不在第五期直接删** |
| F3 | view 服务细粒度 RPC（`getSchema`/`getGraph`/`getConfig`/`getState`/`getHistory`/`getActions`/`getNotifications`/`getTopology`/`listBodies`/`resolveSession`） | UI 生产只调 `getOverview` 等 7 端点；细粒度端点是 RPC 协议表面既有形状与降级路径，删除属可观察行为变化的协议收缩，须另行迁移方案。其中 `getTopology`/`listBodies`/`resolveSession` 被 `getOverview` 内部复用，实现无论如何不能删 |
| F4 | `lib/client.js` transport 17 方法（`ui/dsh-shell/shell.js:57-73`） | 与 F3 同进退，单独删客户端方法无意义 |
| F5 | `openclaw/plugin.js:408-433` followup `enqueueSystemEvent` 回退 | 宿主外部契约兼容降级，仓内无法控制宿主 API 真实形状；回退分支无测试 |
| F6 | `runtime.js:900-905` `getSnapshot()`/`getState()` 逐字节等价（及 `getAction`/`getReceipt` 等价对） | 不是死代码是重复别名，两侧均有真实消费者；合并需改全部调用方含外部适配器面，收益小，适合并入第二期收拢而非按删除处理 |
| F7 | `gateway/runtime.js:298-299` `legacyStatePath` 未显式传时默认回退「清单同目录 `body-state.json`」 | 生产全部显式传 `null`；无测试验证回退正向接续行为。文档化外部契约（`docs/gateway-and-scripts.md:201`），建议先补正向测试锁定语义再定 |

### 保留（16 项）

| # | 位置 | 理由 |
| --- | --- | --- |
| K1 | `gateway/checkpoint.js:54-153` `migrateV1` | 测试覆盖充分；body-console 只读档依赖 v1 内存迁移；外部 v1 存档契约 |
| K2 | `simulation.js:446-468` climate 温度迁移 + `climate-state.js` `legacyAirTemperature` | 六组旧档组合测试；消费对象是历史存档不是当前参数文件，文本搜索无命中不构成删除证据 |
| K3 | `gateway/http.js` 全部 HTTP 端点 | **无无消费端点**；`/notifications/receipt` 与 `/tick` 仓内生产消费者弱（仅测试/updater e2e）但为文档化回环契约 |
| K4 | `body-worker.js` legacy step/io.call/inject===null 兼容 | 面向仓外第三方模块的加载契约，有测试锁定 |
| K5 | `lib/body-files.js` `bodyFileReference`/`bodyFileUrl` | v3 存档契约现役基础设施，非兼容遗留 |
| K6 | `openclaw/plugin.js:498` `registrationMode !== 'full'` 早退 | 工具发现协议，有测试 |
| K7 | `openclaw/plugin.js:177-246` `buildFallbackToolStubs` | 宿主工具发现期占位，协议要求 |
| K8 | `promptInjectionMode` 未知值静默回落 | 文档化配置契约，有测试 |
| K9 | `normalizeNsfwCategoryMap` 静态回退清单 | 文档化降级基线 |
| K10 | `startup/reset-parts.js` 键组 | worker 装载期校验使键组恒与 initialState 同步，无漂移可能 |
| K11 | `tools/*.mjs` 全部 18 个脚本 | 引用与部位 ID 逐一核实全部对得上现行模块 |
| K12 | `dsh-updater/preflight.js` 旧布局检查 | 更新器存在意义即迁移旧安装 |
| K13 | `adapters/body-console` 只读快照链路 | 按 spec 实现，与 K1 配合 |
| K14 | `action-translator.js` 顶层 barrel / `gateway/body-admin.js` / `gateway/view-service.js` 兼容 barrel | 发布契约，删除即 breaking |
| K15 | `remote-client.js:77-82` `/graph` 缺失回退 `/schema` | 跨版本 attach 旧 Gateway 明确契约，有测试 |
| K16 | `multibody.js` 门面鸭子类型方法群 | 被 view-service/openclaw/index.js probe 消费 |

### 越界发现（移交缺陷处理，不属本审计去留范围）

多身体 + 未映射会话在 openclaw 下触发翻译时，`facade.getStatePath()` 无参调用命中 `requireGateway` 抛错，翻译官构造整体失败（F2 关联缺陷）。集成测试全走 autobind 会话从未覆盖该路径。

## 去向建议（供逐项决定，非批准）

1. **可立即执行**：A2 批 28 项仅删 export——零行为风险，收益小但为后续修改减少误导性表面。A1 三项完全死代码连带本体删除（`WEAR_PARTS` 派生自 vocabulary，无信息损失）。gateway 侧 D1/D3/D5 同为零风险死代码；D2 死正则需同步修正文档。
2. **需先决定意图**：B 类暂缓项逐条对齐测试意图后处理；weather Open-Meteo 栈单独提出功能级议题。gateway 侧 F1（body-map 是半成品特性还是废弃试验）、F7（回退语义先补测试再定）同样需先对齐意图；F2 移交缺陷处理。
3. **不动**：器官层全部字段/参数、legacy 分支、`retiredParts`、旧存档校验词表本体、nsfw 外部契约面；gateway 侧 K1–K16 全部为现役契约或外部兼容。
4. **跨仓协调**：`resolveEffectiveRefractoryMin` 删除需与 dsh-body-nsfw 同步。D4 别名删除需注意外部宿主脚本按旧名引用的可能。

## 总计数

| 切片 | 保留 | 暂缓 | 可删除 |
| --- | --- | --- | --- |
| lib 导出符号（279 具名导出） | 232 | 15 | 32 |
| 器官字段与参数（54 模块实例、332 字段行、59 参数文件） | 全部 | 约 30 字段（9 组写-only 读数） | 0 |
| gateway/兼容路径 | 16 | 7 | 5 |
