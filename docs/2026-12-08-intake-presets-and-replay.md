# 首批日常模拟基础设施：固定套餐、营养来源标记、离线回放时间与工具渐进式披露

> 本文档区分**当前实现**、**设计目标**与**尚未实现**边界，口径以当前分支代码为准。

## 1. 当前实现

### 1.1 版本化食物与套餐目录与确定性解析
- 目录文件：[lib/food-presets.json](../lib/food-presets.json)（`schemaVersion: 1`，`catalogVersion: "2026-12-15.1"`）。
- 解析与发现模块：[lib/food-catalog.js](../lib/food-catalog.js)。
- 当前内置样例（24 项固定份量单品 + 5 份套餐）：
  - 原有基础项：`breakfast_toast_egg`（吐司鸡蛋主食）、`whole_milk_250ml`（普通全脂牛奶 250 mL，已挂 `"牛奶"`/`"一杯牛奶"` 别名）、`lactose_free_milk_250ml`（无乳糖全脂牛奶 250 mL）、`black_coffee_240ml`（黑咖啡 240 mL）、`plain_water_250ml`（白水 250 mL）。
  - 扩充固定份量日常与高热量单品：`steamed_rice_bowl_150g`（一碗米饭 150 g 熟重）、`dry_noodles_100g`（二两面：干挂面生重 100 g 煮熟清面）、`fresh_wet_noodles_100g`（二两鲜湿面：鲜湿面生重 100 g 煮熟清面）、`cooked_plain_noodles_200g`（一碗清面 200 g 熟重）、`boiled_egg_50g`（水煮蛋 50 g）、`steamed_bun_100g`（白馒头 100 g）、`pork_baozi_80g`（鲜肉包子 80 g）、`plain_congee_300g`（白粥 300 g）、`unsweetened_soy_milk_250ml`（无糖豆浆 250 mL）、`plain_yogurt_200ml`（原味全脂酸奶 200 mL，发酵乳糖标 `estimated` 不触发精确乳糖链）、`cola_can_330ml`（可乐 330 mL）、`apple_medium_180g`（苹果 180 g）、`banana_medium_118g`（香蕉 118 g）、`fried_chicken_nuggets_100g`（炸鸡块 100 g）、`beef_burger_150g`（牛肉汉堡 150 g）、`french_fries_115g`（炸薯条 115 g）、`cheese_pizza_slice_110g`（芝士披萨 110 g）、`chocolate_donut_65g`（巧克力甜甜圈 65 g）、`bubble_milk_tea_500ml`（全糖珍珠奶茶 500 mL）。单品附带无数字 `displayName`，并导出 `listHighCalorieCravingCandidates()` 供食物渴望复用。
  - 套餐（5 份，支持新 `components` 多单品数组及向后兼容旧 `foodItemId`/`drinkItemId`）：`breakfast_regular_milk`、`breakfast_lactose_free_milk`、`breakfast_chinese_baozi_soymilk`（肉包×2+水煮蛋+豆浆）、`noodle_egg_meal`（二两面+水煮蛋）、`congee_egg_mantou_meal`（白粥+馒头+水煮蛋）。
- 口径与解析能力：
  - 每个单品均须声明结构化 `portion: { amount, unit: 'g' | 'mL', basis, basisLabel, servedWeightNote? }`（`FOOD_PORTION_BASES`: `dry_raw` / `wet_raw` / `cooked_as_served` / `raw_as_eaten` / `liquid_volume`），例如「二两面」明确按 `dry_raw` 100 g 干挂面计，并与 `wet_raw` 鲜湿面、`cooked_as_served` 熟重清面分条区分、绝不混算。
  - 支持 `presetId` / `mealId` / `foodId`、临时组合数组 `items: [{ presetId, portionScale? }]` 或确定性自然语言（如 `"普通奶早餐"`、`"半份无乳糖奶早餐，饮品换成黑咖啡"`、`"半碗米饭"`、`"2个水煮蛋"`、`"二两面加一个水煮蛋配一杯豆浆"`；多品项组合采用全命中才绕过 LLM 的 all-or-nothing 规则，任一段未命中整体回落 LLM）。
  - 支持正数份量缩放（`portionScale` / `foodScale` / `drinkScale`、常见中文份/杯/碗/个/罐等量词）与套餐饮品替换（`drinkId` 换为目录内饮品，或 `null`/`"none"` 去饮品）。
  - 多组分套餐与 `items` 组合拆分为独立的 `eat` / `drink` 动作提交，不把饮品与主食的体积、能量、碳水或脂肪混算，杜绝重计；缺失数据严格保持 `unknown: null`。
  - 命中目录直接绕过 LLM（无 `ctx.llm` 也可成功）；显式 `presetId`/`items` 未命中返回 `404`，非法缩放/替换/类型冲突返回 `400`；自然语言未命中目录保留现有 `action-translator.js` LLM 路径，LLM 不可用或校验失败时仍显式报错、不编造数值。

### 1.2 营养来源标记（`known` / `estimated` / `unknown`）与记录/入模分离
- 契约与校验：[lib/intake.js](../lib/intake.js)。
- 11 项记录字段（带固定单位）：`portionG`（`g`）、`foodVolumeMl`（`mL`）、`waterMl`（`mL`）、`energyKcal`（`kcal`）、`carbohydrateG`（`g`）、`proteinG`（`g`）、`fatG`（`g`）、`fiberG`（`g`）、`sodiumMg`（`mg`）、`lactoseG`（`g`）、`caffeineMg`（`mg`）。
- 每项均记 `{ value, status, unit }`，严格区分 `known` / `estimated` / `unknown`：
  - `unknown` 强制 `value: null`，校验拒绝以 `0` 或任意数字冒充未知；份量缩放与多组分汇总时，任一 `unknown` 仍保持 `unknown`（`null`）。
  - `recordedNutrition` 作为独立字段保存在动作载荷上；`readIntakePayload` / `parseIntake` 返回的入模字段不变，现有胃肠（`stomach`/`smallIntestine`/`duodenum`/`stomachGhrelin`）、体液（`bodyFluid`/`kidney`/`bladder`）与睡眠（`sleep`/`pineal`/`interoception`）计算逻辑完全不变。
  - 食物含水率（如 `breakfast_toast_egg` 的 `waterMl`）与牛奶含水率仅作记录；现有体液模型继续按 `drink.volumeMl` 入模不变。
  - LLM 翻译产出的 `eat` / `drink` 动作自动附带 `recordedNutrition`：用户显式覆盖标 `known`，LLM 估算标 `estimated`，未提供字段（乳糖、咖啡因、水分、蛋白质、纤维、钠及未提供的脂肪/碳水）标 `unknown`（`null`），原有 `fatGSource: 'estimate'` 保持兼容。

### 1.3 离线回放显式起始时间、时区与个体参数
- 脚本：[tools/replay.mjs](../tools/replay.mjs)。
- 新增可选 CLI 参数与场景顶层字段（CLI 覆盖场景字段）：
  - `--start-time <ISO-8601 | epochMs>` / `scenario.startTime`：显式设定回放起始墙钟时刻（支持带偏移 ISO-8601、epoch 毫秒，或在同时提供时区时支持本地时刻；缺时区的裸本地时刻显式报错）。
  - `--timezone <offset | IANA | minutes>` / `scenario.timezone`：支持固定偏移（`+08:00`、`Z`、`480`）或 IANA 时区名（如 `Asia/Shanghai`、`America/New_York`）。
  - `--profile <json | file>` / `scenario.profile`：个体体型与时区配置（`weightKg`、`heightCm`、`bodyFatPercent`、`timezoneOffsetMin`、`lactating`）。
  - `--parameters`（别名 `--params`）`<json | file>` / `scenario.parameters`：稀疏器官参数覆写。
- 场景 `protocol.actions` 可引用固定套餐 `presetId`（支持 `portionScale` / `drinkId`），回放前确定性展开为 `eat` / `drink`。
- 省略所有新项时，行为、默认 `wallTimeMs = simulatedSeconds * 1000` 及输出 JSON 键结构与旧版完全一致。
- 对照样例：[scenarios/breakfast-regular-milk.json](../scenarios/breakfast-regular-milk.json)、[scenarios/breakfast-lactose-free-milk.json](../scenarios/breakfast-lactose-free-milk.json)。

### 1.4 套餐/摄入工具渐进式披露小样（`body_intake`）
- **宿主延迟加载核对结论**：核对 [tools.js](../tools.js) 与 [index.js](../index.js)，DSH `ctx.tools.register(definition)` 仅接受同步全量工具定义，不提供延迟/按需加载工具 schema 的宿主能力。
- 因此采用简短显式只读查询入口 `body_intake`：
  - 模型默认仅看到 `body_intake` 工具名、简短用途与 4 个轻量字段（`action` / `name` / `query` / `input`），**不展示完整子函数表与示例**。
  - 模型按需调用 `body_intake({})`（`action: "list"`）**一次性获取全部子函数的完整规格**（含各自参数 schema 与 1 个调用示例），或传 `query` 按名字过滤（此时只回轻量摘要，可再 `body_intake({ name: "<fn>" })` 取单条），或 `action: "invoke"` 执行只读查询（`list_food_presets` / `get_food_preset` / `resolve_meal_preset`）。
  - 未知函数明确返回 `404`（含 `unknownFunction` 与 `availableFunctions`）；写操作函数（`submit_preset_intake`）禁止经 `body_intake` 执行（返回 `403`）并明确引导调用 `body_act`。
  - `body_act` / `body_state` / `body_bind` 旧调用名、参数兼容与全部会话/绑定/休眠/NSFW 权限均保持不变。

## 2. 设计目标与尚未实现边界

- **尚未实现**（留待后续阶段）：
  - 咖啡因吸收/清除动力学、短期减弱困意与褪黑素节律相位后移。
  - 运动类型分段、出汗体味、冲澡与衣物系统。
  - 多日营养账与宏量/微量营养去向；Web UI 渐进式披露界面调整。
  - 注：最小乳糖吸收不足胃→小肠→结肠延迟反应模型已在第二批实现，见 [乳糖吸收不足最小工程模型](./2026-12-08-lactose-malabsorption.md)。
