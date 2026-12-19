# 日常生理（AI 类别参考）

> 返回上级：[AI 使用入口](./README.md)

## 1. 对应动作类型（经 `body_act` 提交）

- `urinate`：主动排尿。
- `defecate`：主动排便。

## 2. 参数与调用方式

两者均为**零参数动作**，不需要数值字段，也不依赖自然语言翻译：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | :---: | --- |
| `type` | `"urinate" \| "defecate"` | 是 | 动作类型 |

```json
// 排尿
{ "type": "urinate" }

// 排便
{ "type": "defecate" }
```

> 说明：即使额外传了 `description`，运行时也会直接剥离并按零参数直通提交，不会请求翻译服务。

## 3. 返回字段含义与状态观察

- **入队回执**：`body_act` 返回 `ok: true`、`statusCode: 202` 与 `receipt`（`status: "queued"`）。这只表示已排队，尚未完成排尿或排便。
- **确认生效**：等待后续轮次结算后，调用 `body_state` 观察主观变化：
  - 查看尿意与排尿后松快感：`body_state({ focus: "urinary" })`
  - 查看便意、腹胀与排便后松快感：`body_state({ focus: "bowel" })`
  - 查看整体不适感：`body_state({ focus: "discomfort" })`

## 4. 常见错误码

- **`400`**：当前身体未装载对应能力或传了不合法的 `type`。
- **`403`**：身体已绑定其他会话。
- **`409`**：身体处于未绑定休眠或手动暂停状态；或同一次调用复用时载荷发生冲突。

---
需要了解泌尿、结肠或提醒阈值的实现细节时，请参阅[Gateway 开发指南](../../gateway-and-scripts.md)。
