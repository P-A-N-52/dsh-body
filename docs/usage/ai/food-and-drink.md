# 饮食与饮水（AI 类别参考）

> 返回上级：[AI 使用入口](./README.md)

## 1. 对应工具与动作类型

- `body_act`：`type: "drink"`（饮水/饮品）、`type: "eat"`（进食/餐食）。
- `body_intake`（**仅 DSH 宿主提供**，OpenClaw 当前不含此工具）：只读发现与查询固定餐品预设辅助函数；真正的摄入提交一律走 `body_act`。

## 2. 两条提交路径

### 路径 A：自然语言描述（推荐默认）

只需传 `type` 与 `description`，不要臆造生理数值：

```json
// 饮水
{ "type": "drink", "description": "喝了一杯温水" }

// 进食（含伴随饮品时可由后台自动拆成有序动作）
{ "type": "eat", "description": "吃了一小碗米饭配红烧肉，顺手喝了两口茶" }
```

### 路径 B：精确参数直传（仅在已知准确数值时使用）

| 参数 | 单位 | `drink` | `eat` | 说明与取值范围 |
| --- | --- | :---: | :---: | --- |
| `type` | — | 必填 | 必填 | `"drink"` 或 `"eat"` |
| `volumeMl` | `mL`（毫升） | 必填 | 必填 | 有限正数（`> 0`） |
| `energyKcal` | `kcal`（千卡） | 可选 | 必填 | 非负有限数（`>= 0`）；纯水/无糖茶可省略或填 `0` |
| `mealKind` | — | 不适用 | 必填 | `"liquid"`（液体）、`"solid"`（固体）或 `"mixed"`（混合） |
| `carbohydrateG` | `g`（克） | 可选 | 可选 | 可消化碳水葡萄糖当量（`>= 0`）；未知请省略 |
| `fatG` | `g`（克） | 可选 | 可选 | 膳食长链脂肪（`>= 0`）；**未知请省略，仅确认无脂时填 `0`**；包含在总热量内、不额外叠加 `energyKcal` |
| `durationMin` | `min`（分钟） | 可选 | 可选 | 进食/饮水耗时（`>= 0`） |

```json
// 精确饮水 240 mL 纯水
{ "type": "drink", "volumeMl": 240, "energyKcal": 0 }
```

### 路径 C：固定餐品预设（DSH 宿主，先经 `body_intake` 发现）

1. 列出只读辅助函数：`body_intake({ action: "list" })`（可加 `query` 按关键词过滤轻量列表）。
2. 查看单个函数参数与示例：`body_intake({ action: "describe", name: "<函数名>" })`。
3. 执行只读查询：`body_intake({ action: "invoke", name: "<只读函数名>", input: { ... } })`。
4. 查到预设后，按 `submit_preset_intake` 说明的 `presetId` / `items` / `portionScale` / `drinkId` 通过 `body_act` 提交。注意：固定预设参数**不能**与 `volumeMl` / `energyKcal` / `carbohydrateG` / `fatG` / `mealKind` 混用（否则 `400`）。

## 3. 返回字段含义与排队判读

`body_act` 返回对象：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `ok` | `boolean` | 请求是否被受理。 |
| `statusCode` | `number` | `202` 表示已入队；`200` 表示同一次调用重试命中已有回执；`400`/`403`/`409`/`503` 表示错误。 |
| `receipt` | `object` | 受理回执。`status: "queued"` **只表示已排队，尚未生效**；`status: "applied"` 表示已在结算轮次完成处理。复合吃喝拆成多条时附 `receipts` 列表。 |
| `tasteFeedback` | `string`（可选） | 吃喝经自然语言翻译时附带的无数字中文味道与口感反馈，可直接自然融入表达。 |

> **如何确认生效**：入队后等待下一轮结算，再用 `body_state({ focus: "thirst" })` 或 `body_state({ focus: "hunger" })` 查看口渴、饥饿或饱胀感的变化。食用后若 `interoception.mealTerminationDriveMm` 达阈值，`body_state` 的 `hunger` 区还会出现零数字的延迟饱足/停筷定性提示（仅体感文案，不自动停餐、不调用 `body_act`、不产生通知；是否停止进食由会话自行决定）。若 `interoception.energyToneMm` 偏离 40–60 中性带，`body_state({ focus: "metabolism" })` 会追加零数字精力提示（默认中性不出现，仅作体感，不自动进食、不调用 `body_act`、不触发通知）。

## 4. 常见错误码

- **`400`**：数值非法（如 `volumeMl <= 0`、`eat` 缺 `mealKind`）、预设与精确数值混用，或对不支持的动作传预设参数。
- **`403`**：身体已绑定其他会话；或对 `body_intake` 调用了写类辅助函数（写操作必须走 `body_act`）。
- **`404`**：`body_intake` 传入未知函数名（返回含 `availableFunctions`），或 `presetId` 不存在。
- **`409`**：身体处于未绑定休眠或手动暂停状态；或同一调用标识复用时改了载荷。
- **`503`**：自然语言翻译服务或模型路由不可用，系统拒绝编造数值；请稍后重试，或仅在确知精确数值时走路径 B。

---
需要了解消化模型、营养记录结构或离线预设校验时，请参阅[Gateway 开发指南](../../gateway-and-scripts.md)。
