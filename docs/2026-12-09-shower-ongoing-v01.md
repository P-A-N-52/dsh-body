# 最小淋浴持续过程 v0.1（第八批）

> 区分口径：下文**当前实现**对应本批次已落地的代码与测试；**宿主输入链说明**如实交代已接通与需宿主侧配合的层级；**尚未实现 / 暂缓**明确排除范围。

## 当前实现

- **单一写者与单时钟**：淋浴状态 `clothing.shower` 由 [`organs/body-inputs/clothing.ts`](../organs/body-inputs/clothing.ts) 唯一写入，纯校验、状态归一化与只读检视逻辑位于 [`lib/shower.js`](../lib/shower.js)。推进完全复用 Gateway 既有 60 s `io.dt` / `io.simulatedSeconds`，不新建全局动作调度器，不给穿脱/上床/盖被增加额外耗时。
- **最小动作集（仅新增两项）**：复用 `wardrobe` 动作，只新增 `start_shower` 与 `end_shower`；擦干复用已有 `wipe_skin`，保留旧 `rinse_skin` / `wipe_skin` 行为与旧存档（`withDefaults` 自动补默认空闲状态）兼容。
- **不设时长与倒计时**：`start_shower` / `end_shower` 显式拒绝 `durationMin` / `duration` / `timerMin`（`body_act` 返回 400 且不入队，直连 Gateway 不改状态），无倒计时、无到点自动停止，由角色 agent 参考持续刷新的身体感受自行决定何时结束。快冲与完整淋浴共用同一流程。
- **前置条件与单次结算**：
  - `start_shower` 仅在室内（`climate.exposure.environment === 'indoor'`）、离床（`!climate.bed.inBed`）、清醒（`!sleep.sleeping`）且当前无在穿衣物（同时检查 `wornLayerIds` 与 `wardrobe[*].location === 'worn'`）时生效；绝不自动脱衣，不修改已脱入待洗的汗衣。
  - 开始时仅清一次皮肤已有汗水入 `moistureLedger.sweatClearedG`；若未传 `rinseWaterG`，只记定性湿态 `skinWet: true` / `wetZones`（不编造残水克数）；若调用方显式传入 `rinseWaterG`，仅在开始时单次入 `skinSurface.zones[*].rinseG` 与 `rinseAddedToSkinG`，后续每 tick 绝不反复冲入数值。外部水绝不计入 `bodyFluid`。
  - 持续期间无需另调 `continue`，每轮仅按 `io.dt` 累加 `elapsedMin` 并将淋浴中新增体表汗直接冲入 `sweatClearedG`；后台挂晾衣物干燥照常并行。
  - 显式 `end_shower` 或合理打断（`sleep` / `enter_bed` / 切室外 `set_exposure` / 合法 `exercise` / 穿衣 `wear`/`wear_layer`）均只结算一次，保留已发生的冲洗与湿态，不自动擦干或穿衣；重复 `end_shower` 为空操作。重启与离线补算持续保持洗澡状态且不重复扣时或重冲水量。
- **渐进式披露与顺手修复**：
  - `body_act.description` 保持精简，不提前铺开子操作表；通过 `wardrobe` 的 `op: "describe"`（**不带 `name` 时一次性返回全部子操作完整规格**，含 `start_shower` / `end_shower` / `wipe_skin` / `rinse_skin` / `wear` / `remove` 的参数与示例）与 `op: "inspect"`（只读返回衣柜、`shower`、`skinSurface`，绝不改变状态）披露。
  - `body_state`（含 `focus: "shower"`）与 `formatBodyFeelingsContext` 输出零数字简短定性状态（进行中显示 `洗澡：正在洗澡` 与 `水流持续淋在身上，皮肤湿润着`；结束未擦干显示 `皮肤还湿着，留着冲洗后的清水湿意`；`wipe_skin` 后清除）。
  - 顺手修复 [`tools.js`](../tools.js) 两处已确认误报：在穿衣物纯 `otherG`（外部水气）不再落入汗湿分支；皮肤同时存在 `sweatG` 与 `rinseG` 时不再吞掉清水湿意。

## 真实 agent 输入链核查与边界

1. **已接通并验证的端到端层级**：
   - **Gateway tick 层**：每 60 s 自动更新 `clothing.shower.elapsedMin`、体表冲洗与全部既有生理器官（如膀胱、口渴、体温、疲乏、后台晾衣）。
   - **宿主动态上下文通道（[`index.js`](../index.js) `systemPrompt.context('dsh-body:feelings')` → `formatBodyFeelingsContext`）**：宿主在每次 agent 轮次构造上下文时自动拉取最新快照，将 `[身体背景感受]`（含正在洗澡 / 皮肤还湿着及全部既有生理体感）直接送入 agent，无需 agent 主动查 `inspect` 或 `body_state`。
   - **宿主被动通知泵（`io.notify({ mode: 'context' })` → [`notifications.js`](../notifications.js) `createNotificationPump` → `agent.inject`）**：仅在 `start_shower` 从空闲转入进行中时发送 1 条被动上下文消息（`mode: 'context'`），后续洗澡 tick 不发每分钟通知，也不发 `mode: 'wake'`（`agent.followup`），避免每 tick 硬唤起模型或向用户刷消息；既有 `brainNotify` 照常处理真正达到阈值的其他生理信号。
2. **明确边界（未新造调度器）**：
   - `systemPrompt.context` 仅在宿主执行 agent 轮次（用户说话、工具续轮或宿主其他触发）时注入，`agent.inject` 同样是被动上下文注入而不主动唤醒空闲模型。若洗澡后会话完全静默且无其他生理 `wake` 信号，单靠本插件不会自动定时唤起空闲模型去调用 `end_shower`；如需纯静默状态下角色自主决定结束洗澡，属于宿主侧自主回合调度集成，不在本批范围。

## 尚未实现 / 暂缓

- 进出门、默认走路、目的地、地图与天气切换行为改动
- 头发独立分区与洗头
- 肥皂/沐浴露/洗发水与去味模型
- 淋浴水温热交换（加热/降温）
- 皮肤自然风干速率与未实测残水量常数
