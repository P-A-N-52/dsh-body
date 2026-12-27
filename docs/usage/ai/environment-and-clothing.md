# 环境与衣物（AI 类别参考）

> 返回上级：[AI 使用入口](./README.md)

## 1. 对应动作类型（均经 `body_act` 提交）

- `set_environment`：查询或调整室内外温湿、天气情景、床/被子与虚拟空调。
- `wardrobe`：查询衣柜与皮肤潮湿状态、管理衣物、淋浴与擦干，以及观察衣物外观/触感/气味或按分区触摸自身。
- `wear_layer`：穿上衣柜中某件衣物（独立动作类型，不在 `wardrobe` 的 `describe` 列表内）。
- `remove_layer`：脱下当前在穿的某件衣物（独立动作类型，不在 `wardrobe` 的 `describe` 列表内）。

> **重要**：以上动作**必须传结构化字段**，`description` 不会自动翻译为环境或衣物参数。

## 2. 按需动态发现（先查再改，不背子操作名）

### 查看可用操作与精确参数、单位

```json
// 列出环境支持的操作及参数/示例（只读，不入队，立即返回 200）
{ "type": "set_environment", "op": "describe" }

// 查单个环境操作的详细参数与单位
{ "type": "set_environment", "op": "describe", "name": "<操作名>" }

// 列出衣柜与淋浴支持的操作及参数/示例（只读，不入队，立即返回 200）
{ "type": "wardrobe", "op": "describe" }

// 查单个衣柜/淋浴操作的详细参数
{ "type": "wardrobe", "op": "describe", "name": "<操作名>" }
```

### 只读查看当前状态（均不入队，立即返回 `200`）

- 查看当前环境、床与空调设置：`body_act({ type: "set_environment", op: "inspect" })`
- 查看当前衣柜衣物（含每件 `instanceId`）、淋浴与皮肤潮湿摘要：`body_act({ type: "wardrobe", op: "inspect" })`
- 对衣物做感官观察（只读，无数字）：
  - `body_act({ type: "wardrobe", op: "look", instanceId?: "<衣物ID>", zone?: "<区域>" })`
  - `body_act({ type: "wardrobe", op: "touch", instanceId: "<衣物ID>", zone?: "<区域>" })`
  - `body_act({ type: "wardrobe", op: "smell", instanceId: "<衣物ID>", zone?: "<区域>" })`
- 只读触摸自己的一处身体分区（无数字；按最外层实际接触给冷热/干湿/黏贴，缺局部数据为未知，回退全身代理时标明“全身、未分区”；不写存档、不入队）：
  - `body_act({ type: "wardrobe", op: "self_touch", zone: "<区域>" })`，`zone` 必填，取自 `chest` / `abdomen` / `upperBack` / `lowerBack` / `shouldersArms` / `hipsThighs` / `lowerLegs` / `head` / `face` / `neck` / `hands` / `feet`

## 3. 穿脱衣物（`wear_layer` / `remove_layer`）

先通过 `body_act({ type: "wardrobe", op: "inspect" })` 获取目标衣物的 `instanceId`，再提交：

| 动作 `type` | 必填参数 | 可选参数 | 说明 |
| --- | --- | --- | --- |
| `wear_layer` | `instanceId`（`string`） | 无 | 穿上衣柜中对应实例的衣物 |
| `remove_layer` | `instanceId`（`string`） | `targetLocation`、`dryingContext` | 脱下当前在穿衣物；目标去向与晾晒方式以衣柜 `describe` 口径为准 |

## 4. 常用单位与操作限制

- **单位以 `op: "describe"` 返回为准**：常见温度为 `°C`、相对湿度为 `%`（`0`–`100`）、时长为分钟（`min`）。
- **默认不自动拉取天气 / 绝不自动穿脱**：室外天气同步默认关闭，仅在宿主显式配置 `weather` 粗坐标（或人工运行 `tools/sync-weather.mjs`）时于 tick 外按 TTL 拉取；系统不会自动 IP 定位，也绝不会替用户自动穿衣或脱衣。
- **冷暖寻求提示仅属体感**：`body_state({ focus: "temperature" })` 可能因 `interoception.warmthSeekingMm` / `coolingSeekingMm` 超过 `20/60 mm` 追加零数字添衣或寻凉动机句（如“凉意让人有点想添件衣服，或者往暖和地方挪一挪。”“暑热闷得人想脱掉些衣物，或者赶紧躲到阴凉处透透气。”），默认中性状态为 0 时不出现；它只表示主观动机，不自动穿衣/减衣、调整环境/空调或执行 `body_act`，也不单独触发通知，需要行动仍由会话显式提交动作。
- **隐私限制**：`set_environment` **严禁传入原始 IP 字段或 IP 地址**，否则直接返回 `400`。
- **只读 vs 修改的返回区别**：
  - `describe`、`inspect`、`look`、`touch`、`smell`、`self_touch` 均立即返回 `200` 及查询结果，不进入动作队列。
  - 修改环境、床、空调、淋浴或穿脱衣物时，`body_act` 返回 `202`（`receipt.status: "queued"`），代表已排队，需等待后续轮次结算后才生效。
  - 结算后可通过 `body_state({ focus: "temperature" | "clothing" | "shower" | "bed" | "ac" })` 或再次 `inspect` 确认实际效果；如果参数拼错，某些透传字段可能虽然入队但无领域效果，请务必以 `describe` 核对字段名并在生效后确认状态。

## 5. 常见错误码

- **`400`**：动作未在当前身体启用、缺少必填字段（如 `touch`/`smell` 缺 `instanceId`、`self_touch` 缺 `zone` 或 `zone` 非法）、`set_environment` 携带 IP 信息、或温湿/参数超范围。
- **`403`**：身体已绑定其他会话。
- **`404`**：`op: "describe"` 传入不存在的操作 `name`（返回含 `availableOps`）。
- **`409`**：身体处于未绑定休眠或手动暂停状态。

---
需要了解热平衡计算、衣层覆盖规则或湿度模型细节时，请参阅[Gateway 开发指南](../../gateway-and-scripts.md)。
