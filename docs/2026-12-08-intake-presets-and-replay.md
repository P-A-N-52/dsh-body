# 首批日常模拟基础设施：固定套餐、营养来源标记、离线回放时间与工具渐进式披露

> 本文档区分**当前实现**、**设计目标**与**尚未实现**边界，口径以当前分支代码为准。

## 1. 当前实现

### 1.1 版本化食物与套餐目录与确定性解析
- 目录文件：[lib/food-presets.json](../lib/food-presets.json)（`schemaVersion: 1`，`catalogVersion: "2026-12-08.1"`）。
- 解析与发现模块：[lib/food-catalog.js](../lib/food-catalog.js)。
- 当前内置样例：
  - 单品（5 项）：`breakfast_toast_egg`（吐司鸡蛋主食）、`whole_milk_250ml`（普通全脂牛奶 250 mL）、`lactose_free_milk_250ml`（无乳糖全脂牛奶 250 mL）、`black_coffee_240ml`（黑咖啡 240 mL）、`plain_water_250ml`（白水 250 mL）。
  - 套餐（2 份）：`breakfast_regular_milk`（普通奶早餐）、`breakfast_lactose_free_milk`（无乳糖奶早餐）。
- 解析能力：
  - 支持 `presetId` / `mealId` / `foodId` 或确定性自然语言别名（如 `"普通奶早餐"`、`"半份无乳糖奶早餐，饮品换成黑咖啡"`、`"2杯白水"`）。
  - 支持正数份量缩放（`portionScale` / `foodScale` / `drinkScale`）与套餐饮品替换（`drinkId` 换为目录内饮品，或 `null`/`"none"` 去饮品）。
  - 套餐拆分为独立的食物 `eat` 与饮品 `drink` 动作提交，不把饮品的体积、能量、碳水或脂肪混入 `eat`，杜绝重计。
  - 命中目录直接绕过 LLM（无 `ctx.llm` 也可成功）；显式 `presetId` 未命中返回 `404`，非法缩放/替换/类型冲突返回 `400`；自然语言未命中目录保留现有 `action-translator.js` LLM 路径，LLM 不可用或校验失败时仍显式报错、不编造数值。

### 1.2 营养来源标记（`known` / `estimated` / `unknown`）与记录/入模分离
- 契约与校验：[lib/intake.ts](../lib/intake.ts)。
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
