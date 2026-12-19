# 会话与身体隔离：当前基线与待思考问题记录

日期：2026-11-27  
对应提交：`c96ac2e`（`main`，已修复跨会话隔离 Bug 并通过本地 `npm test` 1096/1096）

> 本文严格区分 **当前实现**、**已确认边界** 与 **待思考问题 / 后续方向**；文中列出的待思考方案仅作决策记录，不代表已批准实现。

---

## 一、当前实现（`c96ac2e` 已落地）

1. **默认不绑定、不主动绑定、禁止抢占**
   - `multibody.js`：启用 `bodies.json` 时，未命中 `sessions` 映射且未绑定任何身体的会话返回 `null`（不再落入 `defaultId`）；`bodies.json` 格式或内容非法时直接抛错拒绝启动，不再静默合并回单身体 `main`；移除可变 `stickySessionId` 全局兜底。
   - `index.js` / `tools.js`：`dsh-body:cognition` 改为静态无 NSFW 中立文本，明确要求默认不绑定、不要主动调用 `body_bind`（仅在用户明确要求时操作）；工具休眠提示与 `409` 回执同步移除主动诱导绑定文案；`NSFW` 提示随 `dsh-body:feelings` 按 `requestSessionId === boundSessionId` 隔离注入。
   - `tools.js` / `gateway/simulation.js` / `gateway/actions.js` / `gateway/http.js`：一旦身体绑定了 `boundSessionId`，其他会话的 `body_state`、`body_act`、`body_bind`（`bind` / `unbind` / `status`）以及不匹配 `sessionId` 的 `/bind`、`/unbind`、`/actions` 均被拒绝，且不泄漏占用方的 `boundSessionId`、`nsfw`、睡眠/暂停状态或 `feeling`；禁用入参 `args.sessionId` 冒充其他会话。
2. **通知归属、队列与存档克隆修复**
   - `organs/human-organs/brain/notify.ts`：`latestSessionId` 改为优先使用权威 `io.boundSessionId`，仅当其为空时才回退动作 `sessionId` 或 `prev.lastSessionId`。
   - `gateway/simulation.js` / `notifications.js` / `index.js`：`unbind()` 时清理该解绑会话尚未投递的 `notifications`；通知泵投递前校验身体非休眠且 `notification.sessionId === gateway.getBoundSessionId()`；`agent/disposed` 传入 `disposedSessionId` 做期望匹配解绑。
   - `gateway.js` / `gateway/checkpoint.js` / `index.js`：DSH 插件启动传入 `legacyStatePath: null`，避免新建身体误克隆清单同目录的 `body-state.json`；启动时自动解绑与 `bodies.json` 显式规则冲突或跨身体重复占用的 `boundSessionId`。
     - **2026-11-28 更新（重启保活）**：启动不再因绑定会话暂不存活（`agents.get` 取不到，QQ 会话要等收到消息才重建）而解绑——存档绑定保留、身体不休眠；仅保留上述映射冲突与跨身体重复占用的启动解绑。为守住冷启动期间的独占性，不根据 `agents.get` 是否存在而允许其他会话自动接管：身体已绑定时，其他会话的 `body_bind`、`body_state`、`body_act` 与回环 `POST /bind` 均维持拒绝且不泄漏持有者 ID；`agent/disposed` 即时解绑不变。真正废弃的陈旧绑定由用户显式解除：回环 `POST /unbind`（不带 `sessionId` 即解绑当前持有者）后重新绑定，或停机改存档顶层 `boundSessionId`。

---

## 二、已确认保持的设计边界

1. **静态显式配置**：保持无 `bodies.json` 时单身体单会话独占；有 `bodies.json` 时仅 `sessions` 显式映射的会话可连入对应身体，不自动为未映射会话或通配符派生新身体。
2. **换绑继承身体连续性**：同一具身体解绑后由另一会话显式绑定时，继承该身体的生理快照与 `<bodyDir>/logs/by-state/<存档文件名>/action-translations.json` 翻译参考历史；`brainNotify` 按 `sessionId` 各自记录提醒水位与退避步数。
3. **保留显式 `body_bind` 与停机手改存档**：允许用户在对话中明确要求绑定时通过 `body_bind` 操作，也允许停机时直接手动修改 `body-state.json` 顶层的 `boundSessionId`、`active`、`nsfw`、`profile` 与 `parameters`。
4. **重启保活与冷启动独占（2026-11-28 用户拍板）**：① 只修启动误解绑，启动保留存档 `boundSessionId`（绑定会话暂不存活不解绑）；② 守住冷启动独占，不引入基于 `agents.get` 的自动接管、pending 标记、宽限计时器或新存档字段/配置项；③ 真正废弃的旧绑定由用户显式解除（持有者解绑、回环 `POST /unbind` 或停机改存档）。

---

## 三、保留待思考的 5 个问题

### 问题 1：未来多会话绑定的架构形态（尚未实现）
- **背景**：当前每具身体严格单会话绑定（`boundSessionId: string | null`），`docs/gateway-and-scripts.md` 与 `organs/human-organs/brain/README.md` 均注明“目前仍无多会话并发绑定”。
- **需要想清楚的问题**：
  1. 未来“多会话绑定”是指**一具身体同时面向多个会话**（例如主人私聊 + 指定群聊共用同一具身体状态），还是**多个会话各自对应独立身体**？
  2. 若是一具身体同时绑定多个会话（`boundSessionIds: string[]`）：
     - **通知投递归属**：体感变化时，是发给“所有已绑定会话”、只发给“指定主会话”、还是发给“最近交互会话”？如果群聊和私聊同时收到 `wake` 唤醒，会不会出现两边同时吃喝导致双份摄入、或互相抢答？
     - **睡眠防梦游耦合**：某个已绑定会话说话/调用工具触发 `wake_up` 时，是同步唤醒整个身体影响所有绑定会话，还是不同会话有主次权限？
     - **翻译历史与隐私边界**：私聊里的饮食/性行为描述写入 `action-translations.json` 后，群聊会话调用 `body_act` 翻译时是否允许引用这些参考？
     - **工具与 HTTP 契约**：`body_bind({ action: 'unbind' })` 与 `agent/disposed` 需改为只解绑当前会话自身，仅当绑定集合清空时才进入 `dormant` 休眠。

### 问题 2：混合 `nsfw` 与异构清单多身体下的全局工具 Schema 暴露取舍
- **当前限制**：DSH 宿主通过 `ctx.tools.register` 注册全局统一工具定义，调用 `body_act.parameters.properties.type.enum` 与 `body_act.description` 时不传 `sessionId`。
- **当前行为**：`multibody.js` 在无 `sessionId` 时对所有身体取 `nsfw` 逻辑或（`entries.some(...)`）与 `capabilities` 并集，保证开启 `nsfw: true` 或搭载扩展器官的身体能通过宿主 Schema 预校验；执行期再用当前会话对应身体的 `isNsfwEnabled(target)` 与 `getCapabilities()` 严格拦截。
- **待思考**：
  - 如果后续长期同时运行 `nsfw: true`（如私聊身体）与 `nsfw: false`（如群聊身体），或者部分身体带额外器官（如翅膀）而另一部分不带，是否需要：
    - **方案 A**：保持当前“Schema 并集 + 执行期严拦 + `systemPrompt` 严格隔离”（最简单，但 `nsfw: false` 会话仍能在工具 JSON Schema 的 `enum` 里看到 `sex` 等词）；
    - **方案 B**：只要存在任意身体未开启 `nsfw`，就从全局 `body_act` Schema 隐藏 NSFW 枚举（需确认 `nsfw: true` 身体的宿主调用会不会被宿主 Schema 预校验直接拦截）；
    - **方案 C**：排查目标 DSH 宿主版本是否支持按会话/按 Agent 过滤或注册工具 Schema，从宿主侧彻底隔离工具定义。

### 问题 3：新增可扩展身体部件的动作级 `nsfw` 声明能力
- **现状（2026-12-01 已实现第一半：模块自带元数据，替掉主仓硬编码白名单）**：
  - 扩展部件在 `sensations[key]` 里已经支持 `nsfw: true` 字段，`interoception`、`brainNotify` 和 `body_state` 会自动受 `nsfw` 开关门控。
  - 动作层面：器官模块现在可以导出 `nsfwActionCategories`（`{ nsfwSexual: [...] }` / `{ nsfwLactation: [...] }`，键只允许这两个类别，动作必须同时出现在本模块 `actionTypes`，违规装载报错）。`gateway/actions.js` 不再只靠硬编码白名单：以内置基线（`sex`/`orgasm`→`nsfwSexual`、`express_milk`/`breastfeed`→`nsfwLactation`）为初始集，模块装载后按类别**聚合取并集**，403、`/capabilities` 过滤与翻译官类别剔除三个消费点全部走聚合源（翻译官经 `gateway.getNsfwActionCategories()` 读取；静态 `NSFW_*_ACTION_TYPES` 导出保留兜底，`assertNsfwCategoriesAligned` 校验与模块声明一致、不一致时以模块声明为准）。
  - **聚合语义**：模块未声明 `nsfwActionCategories` 的动作不受门控（与拆分前对第三方扩展动作的行为一致）；DLC/第三方模块要新增受门控动作，只需在自己模块里声明，不改主仓代码——这正是 2026-12-01 拍板的「本体 + DLC」拆仓模式的门控前置条件。等价性守卫：`test/gateway.nsfw-metadata.test.mjs`（内置模块声明与 M46 矩阵逐项对照、无声明动作不受门控、DLC 声明动作受门控、元数据形状校验）。
  - 保留待思考（拆仓后半）：DLC 仓的清单如何与主仓 `body-modules.json` 组合加载（manifestPath 引用机制已具备），以及「未声明动作不受门控」在 DLC 模式下是否需要改为「DLC 清单默认全声明」。

### 问题 4：DSH 宿主内接入外部新工具时的交互边界
- **现状**：
  1. **防梦游钩子**：`index.js` 的 `tools/pre-execute` 只对 `SLEEP_EXEMPT_TOOL_NAMES`（`body_state`、`body_bind`）和 `body_act(sleep/wake_up)` 豁免，已绑定且睡眠中的会话调用任何其他新工具都会触发 `wake_up` 唤醒身体。
  2. **队列写权限**：Gateway `actions.js` 要求 `boundSessionId` 非空时，动作必须携带匹配的 `sessionId`（否则返回 `403`）。
- **待思考**：
  - 后续如果新增**纯信息查看类工具**（或者在身体睡眠时也应该允许在后台安静运行的辅助工具，例如查天气/读记忆/定时工具），是否需要配置化的豁免列表（而非硬编码在 `SLEEP_EXEMPT_TOOL_NAMES`），避免每次调用都误唤醒睡眠中的身体？
  - 外部新工具若需要驱动生理行为，统一约束为“走 `body_act` 扩展 `actionTypes`”还是允许直接 HTTP `POST /actions`（并规范 `sessionId` 传递与 `id` 幂等键）？

### 问题 5：真实 DSH 宿主机运行态核验（尚未实机验证）
以下项目本次排查中未读取宿主机运行环境目录，后续切回实机联调时建议顺手核对：
1. `~/.dsh/dsh-body/bodies.json` 是否存在、`sessions` 规则是否已覆盖目标会话（以及是否仍存在让子代理或未映射会话意外接入的需求）；
2. 清单所在目录及 `$DSH_HOME/dsh-body/` 下是否存在残留的旧 `body-state.json` 或多余绑定；
3. 目标 DSH 宿主版本（如 `0.2.3-alpha.2`）在 `systemPrompt.section`、`tools.register` 与各类通道插件（QQ/Web/子代理）中传入 `exec` / `ctxArg` 的实际会话 ID 字段与子代理继承策略（例如子代理是否会继承父会话的 `sessionId`——如果宿主侧子代理直接复用了父会话 ID，则插件层无法仅靠 `sessionId` 区分主会话与子代理）。

---

## 四、2026-12-20 更新：DSH 适配器绑定策略（M60，当前实现；默认仍手动）

> 以下为当前 HEAD 已落地内容，不改变上述“默认仍需绑定”的基线；真实目标 DSH `0.2.3-alpha.2` 的宿主服务与事件仍未经实机探针验证。

1. **职责下沉到各 harness 适配器**：OpenClaw 适配器保持不变（`autoBindSessionKey` 启动绑定与 `body_bind` 手动绑定）；DSH 适配器（`index.js` + `lib/dsh-binding.js`）新增可选 `binding` 配置，省略时完全保持上述 manual 行为。
2. **DSH 两种自动模式**：`fixed-session` 启动/重连时对齐到配置的固定 `sessionId`（不要求会话当前 live 或已持久化）；`folder-latest` 在配置文件夹（单身体可省略 `folderPath` 动态跟随触发会话的 `cwd`）内按 `updatedAt = max(header.createdAt, 最近用户消息时间)` 选择最新 eligible 会话，过滤子代理、已归档、空白与文件夹外会话，并按 `session/event`、`session/created`、`agent/created`、`agent/pre-step`、`tools/pre-execute`、`system-prompt/assemble`、`workspace/session-archived` 与 `onFacadeChanged` 事件驱动对齐；自动模式下 live 会话 `session/disposed` / `agent/disposed` 不解绑，`fixed-session` 也不因归档解绑。
3. **核心原语不改存档口径**：仅新增进程内适配器可用的原子 `handoverSession(nextSessionId, { expectedSessionId? })`（runtime / `gateway` / `createBodyAdapter`），不暴露 HTTP 路由或 `body_bind` 动作；维持 `boundSessionId` 单会话独占、无新存档字段，换绑时清理旧会话通知、`pendingSexualCue`、`demandDecisions` 与在途批次 `sexualCue`，保持时钟连续（休眠激活仍按 `bind` 重锚、不补算）。
4. **多身体仍守显式映射**：`bodies.json` 存在显式 `sessions` 路由时，`fixed-session` 配置期要求固定会话显式映射到目标身体，`folder-latest` 只选择显式映射到该身体的候选并跳过未映射候选；“多身体按文件夹自动路由未映射会话”仍是后续设计，不在本次实现。
5. **宿主服务降级与未验证项**：按 `0.2.2-rc.5` 源码口径将 `sessionController` / `sessionQuery` / `sessions` / `sessionPersistence` / `workspaceRegistry` 作为可选服务按序降级；服务缺失时保留当前绑定等待事件。真实 `0.2.3-alpha.2` 的实际方法形状、事件载荷与插件作用域仍待实机探针（详见 `docs/gateway-and-scripts.md` 的 DSH 适配器会话绑定策略一节）。
