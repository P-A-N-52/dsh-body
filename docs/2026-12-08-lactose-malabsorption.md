# 乳糖吸收不足最小工程模型（第二批）

> 本文档区分**当前实现**、**工程假设口径**与**尚未实现边界**。全部新增动力学参数均标注为 `design`（`source: null`），不冒充临床实测或诊断阈值。

## 1. 当前实现

### 1.1 准入规则：仅明确已知乳糖入链
- [lib/intake.js](../lib/intake.js) 新增 `readKnownLactoseG(action)`：
  - 仅当 `action.recordedNutrition.fields.lactoseG` 的 `status === 'known'` 且 `value >= 0` 时，才将该质量送入胃→小肠→结肠乳糖质量链。
  - `status === 'unknown'`（`value: null`）、`status === 'estimated'` 或未携带 `recordedNutrition` 的旧动作一律返回 `null`（不入链），不臆测乳糖含量，不触发虚假症状。

### 1.2 质量守恒链：胃 → 小肠 → 结肠
- **胃（`stomach`，[hydration.ts](../organs/human-organs/stomach/hydration.ts) / [hydration-lipid.ts](../organs/human-organs/stomach/hydration-lipid.ts) / [motility-core.ts](../organs/human-organs/stomach/motility-core.ts)）**：
  - 仅在 `trackLactose: true` 的清单入口启用（历史 5 模块 `motility.ts` 保持原样）。
  - 字段：`lactoseG`（`g`，`transferOut: ['smallIntestine.lactoseG']`）、`solidLactoseG`（`g`）、`emptiedLactoseG`（`g`）。
  - 持续进食/饮水通过 `mealQueue` 按轮切片（仅当存在已知乳糖时写入切片键），按非固餐体积比例与固餐排空比例随胃排空转入 `smallIntestine.lactoseG`。原有胃容积、能量、水分与可消化碳水排空方程完全不变。
- **小肠（`smallIntestine`，[water-absorption.ts](../organs/human-organs/small-intestine/water-absorption.ts) / [water-absorption.parameters.json](../organs/human-organs/small-intestine/water-absorption.parameters.json)）**：
  - 字段：`lactoseG`（`g`，`transferIn: ['stomach.lactoseG']`，`transferOut: ['colon.unabsorbedLactoseG']`）、`digestedLactoseG`（`g`/轮）、`unabsorbedLactoseOutG`（`g`/轮）、`digestedLactoseTotalG`（`g` 累计）。
  - 全部新增参数均为 `design`（`source: null`）：
    - `smallIntestine.lactoseTransit.halfTimeMin = 25 min`（小肠转运与处置一阶半时）
    - `smallIntestine.lactoseDigestionFraction = 0.95`（个体基线消化比例；默认代表耐受个体，下调如 `0.15–0.3` 代表消化能力不足）
    - `smallIntestine.lactoseDigestionCapacityGPerMin = 0.5 g/min`（个体乳糖酶水解速率上限）
  - 单轮质量分流：`cleared = startLactoseG × (1 − 2^(−dtMin / halfTimeMin))`；`digested = min(cleared × fraction, capacity × dtMin)`；`unabsorbedOut = cleared − digested`，严格满足 `digested + unabsorbedOut = cleared`。
- **结肠（`colon`，[colon.ts](../organs/human-organs/colon/colon.ts) / [colon.parameters.json](../organs/human-organs/colon/colon.parameters.json)）**：
  - 字段：`unabsorbedLactoseG`（`g`，`transferIn: ['smallIntestine.lactoseG']`）、`fermentedLactoseG`（`g`/轮）、`fermentedLactoseTotalG`（`g` 累计）、`lactoseGasLoadG`（`g` 延迟产气负荷代理）、`bloatingMm`（`mm`）、`borborygmiMm`（`mm`）、`discomfortMm`（`mm`，由 `interoception` 既有可扩展不适通道读取）。
  - 全部新增参数均为 `design`（`source: null`）：
    - `colon.lactoseFermentationRatePerMin = 0.015 /min`
    - `colon.lactoseGasClearanceRatePerMin = 0.01 /min`
    - `colon.lactoseSymptomThresholdG = 0.8 g`
    - `colon.lactoseSymptomReferenceG = 4 g`
    - `colon.lactoseSymptomSensitivity = 1`（个体体感敏感度倍率，与小肠消化能力严格分开）
  - 产气负荷先随未消化乳糖到达结肠并发酵而延迟抬升，随后随底物耗尽与清除速率自然回落至 `0`，驱动延迟胀气与肠鸣后平稳恢复。
- **定性体感（[tools.js](../tools.js) `body_state`）**：
  - `colon.bloatingMm` / `colon.borborygmiMm` 达到感知档位后，在 `area: 'bowel'` 输出零数字中文定性感受（并在 `colon.discomfortMm >= 25` 时纳入 `focus: 'discomfort'`）；无乳糖负荷时输出不变。
- **全链质量守恒恒等式**：
  - 任意轮末（含中途重启恢复后）：
    $$\text{累计已知乳糖摄入} = \text{stomach.mealQueue 剩余乳糖} + \text{stomach.lactoseG} + \text{smallIntestine.lactoseG} + \text{smallIntestine.digestedLactoseTotalG} + \text{colon.unabsorbedLactoseG} + \text{colon.fermentedLactoseTotalG}$$

## 2. 兼容与未实现边界
- **老场景兼容**：不含已知乳糖的历史场景（白水、可乐、75g 标准餐、未知乳糖直通或 LLM 翻译动作）乳糖质量全程为 `0`，原有水、碳水、血糖、体液、睡眠、胃充盈和便意计算结果不变；默认耐受个体（`lactoseDigestionFraction = 0.95`）单杯普通奶（12.4 g）残余远低于症状门槛，不产生虚假症状。
- **尚未实现**：
  - 渗透性腹泻/大便含水量改变、排气动作或排便清除产气负荷。
  - 乳制品蛋白过敏、油腻餐触发或通用“肠胃好坏”评分。
  - 出汗/体味、咖啡因睡眠效应、多日营养账与 Web UI 变更。
