# 运动与作息（AI 类别参考）

> 返回上级：[AI 使用入口](./README.md)

## 1. 对应动作类型（均经 `body_act` 提交）

- `exercise`：开始一段持续运动。
- `stop_exercise`：停止当前进行中的运动。
- `sleep`：进入睡眠状态。
- `wake_up`：从睡眠中醒来。

## 2. 参数与单位

### `exercise`（支持自然语言或精确直传）

**自然语言路径（推荐默认）：**

```json
{ "type": "exercise", "description": "在小区里慢跑了二十分钟" }
```

**精确直传路径（两者均必填）：**

| 参数 | 类型 | 单位 | 必填 | 说明与取值范围 |
| --- | --- | --- | :---: | --- |
| `type` | `"exercise"` | — | 是 | 固定值 `"exercise"` |
| `durationMin` | `number` | `min`（分钟） | 是 | 有限正数（`> 0`） |
| `intensity` | `number` | 无量纲（`0`–`1`） | 是 | 相对强度（`0 < intensity <= 1`）：散步慢走约 `0.15–0.25`，快走约 `0.30–0.45`，慢跑/中速骑行约 `0.50–0.65`，高强度跑约 `0.75–0.90`，极限冲刺约 `0.95–1.0` |
| `exerciseKind` | `string` | — | 否 | 可选训练类型标签：`aerobic`（有氧）、`resistance`（抗阻力量）、`mixed`（混合）或 `unspecified`（类型未知）。不确定时省略（省略按 `unspecified` 记录，不要臆测）；工具/翻译层仅对 `exercise` 接受该字段，`sex` 的 `exerciseKind` 会被拒绝或清洗，`heartbeat` 忽略它并记 `activityKind = 'sex'` |

```json
{ "type": "exercise", "durationMin": 20, "intensity": 0.55 }
```

```json
{ "type": "exercise", "durationMin": 30, "intensity": 0.70, "exerciseKind": "resistance" }
```

自然语言路径同样支持显式 `exerciseKind`（如 `{ "type": "exercise", "description": "做了几组深蹲", "exerciseKind": "resistance" }`）；未指定且描述未明确类型时由翻译省略或记为 `unspecified`，不臆测有氧或抗阻。

### `stop_exercise` / `sleep` / `wake_up`

| 动作 `type` | 额外参数 | 说明 |
| --- | --- | --- |
| `stop_exercise` | 无 | 零参数动作：`{ "type": "stop_exercise" }` |
| `sleep` | 无 | 零参数动作：`{ "type": "sleep" }` |
| `wake_up` | 可选 `reason`（`"speech" \| "action"`）、可选 `startle`（`boolean`） | 常规主动叫醒传 `{ "type": "wake_up" }`；`reason` 用于标记由说话或起身活动触发的转醒，`startle: true` 仅在睡眠中强制触发惊醒路径，清醒时无效果 |

## 3. 返回字段含义与状态观察

- **入队回执**：`body_act` 返回 `ok: true`、`statusCode: 202` 与 `receipt`（`status: "queued"`）。这只代表动作已排队，**尚未开始或停止运动、也尚未入睡或转醒**。
- **确认生效**：等待后续轮次结算后，调用 `body_state` 观察变化：
  - 查看活动状态：`body_state({ focus: "activity" })`
  - 查看肌肉疲乏与出汗冷热：`body_state({ focus: "fatigue" })`、`body_state({ focus: "temperature" })`（冷热寻求 `warmthSeekingMm`/`coolingSeekingMm` 越 `20/60 mm` 时还会追加零数字添衣/寻凉动机句，默认中性不出现，不自动穿衣、调温或触发通知）
  - 查看精力基调：`body_state({ focus: "metabolism" })`（`energyToneMm` 偏离 40–60 中性带时追加零数字精力句，默认中性不出现，不自动行动或通知）
  - 查看力量、耐力与恢复感：`body_state({ focus: "condition" })`（未启用或未偏离基线时返回中性描述）
  - 查看体型变化感：`body_state({ focus: "body" })`（未知或无明显变化时返回中性描述）
  - 查看睡眠与困倦：`body_state({ focus: "sleep" })`（睡眠中 `status` 会变为 `"sleeping"`）
- **睡眠防梦游提示**：处于睡眠状态时，如果触发对话发言或普通主动行为，身体会自动转醒；不要在身体沉睡时假装同时清醒活动。

## 4. 常见错误码

- **`400`**：`exercise` 缺少 `description` 且未同时给出合法的 `durationMin`（`> 0`）与 `intensity`（`(0, 1]`）。
- **`403`**：身体已绑定其他会话。
- **`409`**：身体处于未绑定休眠或暂停状态。
- **`503`**：`exercise` 走自然语言路径但后台翻译服务不可用；可稍后重试，或仅在确知时长与强度时传精确字段。

---
需要了解运动代谢、睡眠分期与唤醒策略的实现细节时，请参阅[Gateway 开发指南](../../gateway-and-scripts.md)。
