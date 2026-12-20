# 状态感知与绑定（AI 类别参考）

> 返回上级：[AI 使用入口](./README.md)

## 1. 对应工具

- `body_state`：读取当前主观定性体感（只读，不入队）。
- `body_bind`：绑定、解绑当前会话与身体，或查看当前绑定状态。

## 2. `body_state` 参数与返回

### 参数（均可选）

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | :---: | --- |
| `focus` | `string` | 否 | 聚焦某类体感区域；省略或传 `"all"` 表示全局查看。常见取值：`all`、`hunger`、`thirst`、`urinary`、`bowel`、`respiration`、`circulation`、`temperature`、`clothing`、`shower`、`bed`、`ac`、`sleep`、`activity`、`fatigue`、`body`、`condition`、`metabolism`、`stress`、`pain`、`discomfort`、`reproductive`。 |
| `part` | `string` | 否 | `focus` 的别名（同时传时以 `part` 优先，建议只传 `focus`）。 |

> `body`（别名 `weight`、`bodyweight`、`shape`、`build`、`bodycomposition`、`energyBalance`、`体型`、`体重`、`胖瘦`）与 `condition`（别名 `fitness`、`training`、`recovery`、`endurance`、`muscleCondition`）仅在显式指定 `focus`/`part` 时返回，不进入 `all` 全局摘要或每轮背景上下文。两者只按方向给出零数字定性描述（体型变化感、力量/耐力与恢复感），未启用、未知或未偏离基线时返回中性句，不输出任何数值、单位或指数。

`hunger` 区除饥饿/饱胀感外，还会在 `interoception.mealTerminationDriveMm > 20 mm` 时追加“吃着吃着渐渐有些够了，筷子慢下来，心里觉得差不多可以收一收。”、`> 60 mm` 时追加“已经明显吃够了，再往嘴里送有点勉强，只想着就此停筷。”的零数字定性句；默认驱动为 0 时不出现，仅作体感提示，不自动停餐、不触发通知或动作，也不写入 `discomfort` 或 `sensations`。

`thirst` 区在 `interoception.thirstProjectionAtSimulatedSeconds` 与已提交快照的仿真秒一致且 `interoception.volumeThirstMarked === true` 时，1/2/3 档口渴文案改用容量主导句（“身上隐约有点发干发紧，微微想喝点水。” / “身上隐隐发紧，喉咙发干，觉得有些缺水。” / “身上发紧发沉，嘴里和喉咙干得厉害，渴得难受。”），否则保留旧文；投影新鲜、焦点单一 `thirst`、没有明显/强档（无 band）且 `interoception.oralThirstReliefActive === true` 时使用“刚喝下去的水润了润嘴里和喉咙，渴意缓了些。”，`all` 全局与有 band 时仍按原逻辑，旧档或缺失标记保持旧句；这些只属已有口渴体感文案，不新增动作、通知或阈值。

`metabolism` 区按 `interoception.energyToneMm` 越出 40–60 中性带追加零数字精力句（低向 `<= 40 mild`、`<= 30 marked`、`<= 15 strong`，高向 `>= 60 mild`、`>= 70 marked`、`>= 85 strong`；默认 `energyTone.baselineMm = 50`、`leptinGain = 0` 时居中不出现）；`temperature` 区在既有冷热感句外，按 `interoception.warmthSeekingMm` / `coolingSeekingMm` 越 `20/60 mm` 追加零数字添衣或寻凉动机句（`>= 20 mild`、`>= 60 marked`，默认中性状态为 0 不出现）。这些文案仅为主观体感与动机提示，不自动穿衣、调温、进食、执行动作或单独触发通知，也不改 `discomfort`/`sensations`；未改 `steadyMessageForArea`、`FOCUS_ONLY_AREAS`、焦点别名或默认文案。

`stress` 区沿用 40/65/85 mm 三档；当 `interoception.acuteStressMm` 与 `slowStressMm` 均为有限数且差值 `> 0.5` 时按占优方切换快/慢零数字文案（快分量主导：“心头骤然一紧，微微有些心慌。” / “心头骤然一紧，心慌明显，胸口跟着发闷。” / “心头骤然一紧，心慌得厉害，整个人绷得发颤。”；慢分量主导：“心头持续绷着，一时有些松不下来。” / “心头持续绷着，松不下来，闷得有些发沉。” / “心头一直持续绷着，怎么也松不下来，压得人透不过气。”），缺失任一字段、差值 `<= 0.5` 或旧存档缺字段时回退旧句（“心头略微有些发紧，不算完全放松。” / “心头紧绷发闷，带着明显的压迫感。” / “心头焦躁紧绷得很，难以平静下来。”）。`hedonicCalmMm` 稳态逻辑、区域、档位、通知与 `discomfort` 均不变。

`pain` 区（别名 `ache`、`疼痛`、`痛`、`酸痛`）按 `interoception.painMm` 读 0–100 mm 疼痛代理：`< 40` 无 band，`40–64.99` mild（“身上隐隐有些发酸发痛。”），`65–84.99` marked（“身上酸胀发痛的感觉明显起来，让人有些分神。”），`>= 85` strong（“身上疼得厉害，一阵阵发紧，很难忽视。”）；`all` 全局摘要仅在有 band 时包含疼痛句，显式 `focus: "pain"` 且无 band、旧存档缺字段或没有其他匹配时返回稳态句“身上没有明显的疼痛或酸痛。”。疼痛只由炎症发热发布值、子宫痉挛与结肠不适三源取最大值（不求和），不进入 `discomfort`、不触发通知或动作，也不自动处理疼痛；旧存档缺少新字段时按 0 且保留旧文案。

### 返回字段含义

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `status` | `"active" \| "sleeping" \| "dormant" \| "paused"` | 身体当前运行态：`active` 清醒运行、`sleeping` 睡眠中、`dormant` 未绑定休眠、`paused` 暂停或异常停机。 |
| `focus` | `string` | 本次生效的聚焦区域名。 |
| `feelings` | `Array<{ area, level, feeling }> \| null` | 分区体感列表；`level` 为 `steady` / `mild` / `marked` / `strong` / `urgent`，`feeling` 为无数字中文体感句；查到未开启或不存在的区域时为 `null`。 |
| `summary` | `string` | 纯定性中文汇总；全局查看时若有穿着、淋浴、在床或开空调状态会附简短摘要行。 |
| `wearing` | `string[]`（可选） | 当前在穿衣物的可读名称列表（有穿着时出现）。 |

### 调用示例

```json
// 全局查看
{}

// 只看口渴与口干感受
{ "focus": "thirst" }
```

## 3. `body_bind` 参数与返回

> **约束**：默认**不要主动调用 `body_bind`**，只在用户明确要求绑定、解绑或查询绑定状态时调用。DSH 宿主插件可选配置 `binding`（`folder-latest` 当前文件夹最新会话 / `fixed-session` 固定会话）由适配器自动维护绑定；启用后模型同样无需主动调用 `body_bind`，仅用户明确要求查看或操作绑定时调用。OpenClaw 宿主维持现有会话绑定（`autoBindSessionKey` 启动绑定或 `body_bind` 手动绑定）。

### 参数

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | :---: | --- |
| `action` | `"bind" \| "unbind" \| "status"` | 否 | 操作类型，缺省为 `"bind"`。 |
| `sessionId` | `string` | 否 | 可选会话标识；若当前调用上下文已带会话标识，传入不一致的值会被拒绝。 |

### 返回字段含义

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `ok` | `boolean` | 本次操作是否成功。 |
| `bound` | `boolean` | 身体当前是否已绑定到某个会话。 |
| `dormant` | `boolean` | 身体当前是否处于未绑定休眠态。 |
| `active` | `boolean` | 身体当前是否处于启用状态（`false` 表示手动暂停）。 |
| `feeling` | `string`（可选） | 绑定成功且身体正常运行时附带的背景感受摘要。 |
| `error` | `string`（可选） | 失败原因说明。 |

### 调用示例

```json
// 查询绑定状态
{ "action": "status" }

// 用户明确要求绑定时
{ "action": "bind" }

// 用户明确要求解绑时
{ "action": "unbind" }
```

## 4. 常见错误与边界

- **`dormant`（未绑定休眠）**：`body_state` 返回休眠提示；提交 `body_act` 会返回 `409`。未启用自动绑定的身体需用户同意后再调用 `body_bind({ action: "bind" })`；启用自动绑定但文件夹暂无可用会话时也会保持休眠，由适配器在后续事件重新对齐。
- **`paused` / 停机**：手动暂停或内部异常停机时，`body_state` 返回 `status: "paused"` 且不提供实时体感，无法通过普通动作恢复。
- **已被其他会话绑定**：`body_bind` 返回 `ok: false`（`error` 提示已绑定其他会话），`body_state` 返回未绑定提示、`body_act` 返回 `403`。单具身体同一时间仅服务一个会话。
- **排队动作不会立刻出现在 `body_state`**：刚提交且返回 `202 queued` 的动作会在下一轮结算后才体现在 `body_state` 中。

---
需要了解内部状态字段或配置机制时，请参阅[Gateway 开发指南](../../gateway-and-scripts.md)。
