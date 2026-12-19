# DSH Body AI 使用入口（第 1 层：默认阅读）

> 本页只包含工具入口、动作类别路由、少量示例与核心行为准则。
> **选定动作类别后再查阅对应子文档**获取必要参数、单位与返回含义；不要凭记忆猜字段或单位。

## 1. 工具入口总览

| 工具 | 用途 | 宿主说明 |
| --- | --- | --- |
| `body_bind` | 绑定、解绑当前会话与身体，或查看绑定状态 | 所有宿主可用；**默认不要主动调用**，除非用户明确要求 |
| `body_state` | 读取当前纯定性、零数字的主观体感（全局或局部） | 所有宿主可用 |
| `body_act` | 提交身体动作，或按需查询环境/衣柜操作规格与状态 | 所有宿主可用；支持的动作以运行时 `type.enum` 为准 |
| `body_intake` | 只读发现与查询固定餐品/饮食预设辅助函数 | **仅 DSH 宿主提供**（OpenClaw 当前仅暴露前 3 个工具） |

## 2. 按类别查找细节（先选类，再查档）

| 你想做什么 | 使用的入口 / 动作类别 | 查阅对应类别文档 |
| --- | --- | --- |
| 绑定/解绑会话、查看整体或局部身体感受 | `body_bind`、`body_state` | [状态感知与绑定](./state-and-binding.md) |
| 饮水、进食、按固定套餐记录饮食 | `body_act`（`drink` / `eat`）、`body_intake` | [饮食与饮水](./food-and-drink.md) |
| 开始运动、停止运动、入睡、醒来 | `body_act`（`exercise` / `stop_exercise` / `sleep` / `wake_up`） | [运动与作息](./exercise-and-sleep.md) |
| 排尿、排便及对应体感查看 | `body_act`（`urinate` / `defecate`）、`body_state` | [日常生理](./daily-bodily.md) |
| 环境温湿、床/被子、空调、衣柜、淋浴、穿脱衣 | `body_act`（`set_environment` / `wardrobe` / `wear_layer` / `remove_layer`） | [环境与衣物](./environment-and-clothing.md) |

## 3. 常见示例

- **查看身体状态**
  - 全局：`body_state({})`；局部：`body_state({ focus: "thirst" })`。
  - 返回 `status`、`focus`、`feelings`、`summary`（纯定性，不含原始数字）。
- **饮水**
  - 提交：`body_act({ type: "drink", description: "喝了一杯温水" })`。
  - 返回 `202` 且回执状态为 `queued` 时，**只表示已排队、尚未生效**；等待后续轮次生效后再用 `body_state({ focus: "thirst" })` 查看变化。
- **运动**
  - 开始：`body_act({ type: "exercise", description: "慢跑了二十分钟" })`；停止：`body_act({ type: "stop_exercise" })`。
  - 同样区分 `202 queued`（已排队）与后续轮次生效，不要在刚入队时宣称已经运动完毕或已经出汗。

## 4. 核心行为准则

1. **默认不主动绑定**：会话默认未绑定；仅在用户明确要求绑定、解绑或查询绑定状态时调用 `body_bind`。
2. **不编造生理数字**：面向用户的回复使用主观体感表达，不臆造测量值，不输出未出现的数字或单位。
3. **严格区分“已排队”与“已生效”**：`body_act` 返回 `202 queued` 只代表入队成功；告知用户动作已记录并将稍后生效，生效后再通过 `body_state` 确认结果。
4. **自然语言优先，精确参数先查文档**：对于可描述动作（如饮水、进食、运动），默认只传 `type` 和自然语言 `description`；只有用户明确给出精确数值或需要结构化操作时，才先查对应类别文档获取字段名与单位。
5. **以运行时能力与动态发现为准**：允许动作以运行时 `body_act` 的 `type.enum` 为准；环境/衣柜先用 `op: "describe"`，DSH 下餐品预设先用 `body_intake`。
6. **遇错按类别处理**：遇到 `400` / `403` / `404` / `409` / `503` 时如实说明并按对应类别文档指引处理，不要自行猜测重填数值，也不要对异常停机的身体反复重试。

## 5. 需要开发细节时

只有当用户明确要求查阅存档结构、接口协议、内部状态、计算模型或模块开发时，才查阅开发参考：

- [Gateway 开发指南](../../gateway-and-scripts.md)
- [离线参数拟合与独立验证框架](../../model-validation.md)
- [面向人的使用说明](../human-guide.md)
