# 床上行为与虚拟空调 v0.1（第七批）

> 严格区分**当前实现（状态与显式命令）**与**留给下一批的物理演化/数据限制**。

## 1. 当前实现

### 1.1 状态归属与单写者边界（[lib/bed-ac.js](../lib/bed-ac.js)、[climate.ts](../organs/body-inputs/climate.ts)）
- 复用既有 `climate` 部位与 `set_environment` 动作（不增 manifest 脚本、不改 `/capabilities` 或 `body_act.type.enum`、不改动 `sleep.ts` 或 `clothing.parameters.json`）：
  - `climate.bed`：`{ inBed, duvetType, coverage, lastEvent, lastEventAtSimSec }`
    - 与 `sleep` 严格解耦：不建第二套时钟，不存在“躺下即睡”；上床/离床均不改 `sleep.sleeping`，且不强制替用户脱衣、不自动创建或穿戴衣物、不清空皮肤或衣物汗湿。
    - 可选床品：`thin_duvet`（薄被）与 `thick_duvet`（厚被），物性 `thermalResistanceClo` 与 `evaporativeResistance` 均保持 `status: "unknown", value: null`。
    - 覆盖态：`full`（全身）、`partial_legs`（仅腿部）、`none`（未覆盖）。
    - 显式确定性命令：`enter_bed`、`leave_bed`、`select_duvet` / `change_duvet`、`cover_duvet`、`pull_back_duvet`、`uncover_duvet`、`kick_off_duvet`（显式事件，无随机触发概率）。
    - 切到室外暴露（`outdoor_sheltered`/`outdoor_exposed`）时同轮自动置 `inBed: false, coverage: "none"`；所有非法载荷（未知被型、离床盖被、非法覆盖态等）不写状态。
  - `climate.ac`：`{ on, mode, targetTemperatureC, fanLevel, timerMin }`
    - 仅记录虚拟空调配置（`mode`：`cool`/`heat`/`fan`/`dry`/`auto`；`targetTemperatureC` 范围校验 `[16, 30] °C`；`fanLevel`：`low`/`medium`/`high`/`auto`；`timerMin` 范围 `[0, 1440] min`）。
    - 不接真实设备，**绝不把 `targetTemperatureC` 直接写成实际室温**（`climate.airTemperatureC` / `climate.indoor` 保持不变）；任一非法字段整条拒收，不写状态。

### 1.2 现有 body 工具接入与渐进式披露（[tools.js](../tools.js)、[index.js](../index.js)）
- **`body_state` 默认短输出**：保持零数字与 `output.schema` 兼容，仅在对应状态活跃时于 `summary` 末尾短报：
  - 穿着行：`穿着：……`（仅实际在穿件，空衣柜不编造）；
  - 在床/被子行：`在床：……`（仅 `inBed === true` 时输出，离床省略）；
  - 空调行：`空调：……`（仅 `ac.on === true` 时输出，关闭省略）。
- **按需详情与渐进式披露**：
  - 定性详情：`body_state({ focus: "bed" })`、`body_state({ focus: "ac" })`、`body_state({ focus: "clothing" })`（零数字）；
  - 子操作参数发现：`body_act({ type: "set_environment", op: "describe", name? })` 与 `body_act({ type: "wardrobe", op: "describe", name? })`（只读；**不带 `name` 时一次性返回该类别全部操作的完整规格**（含各自 `parameters` 与 1 条示例），带 `name` 返回单操作规格，未知操作返 `404`；不入队、不改状态）；
  - 精确结构化查看：`body_act({ type: "set_environment", op: "inspect" })` 与 `body_act({ type: "wardrobe", op: "inspect" })`（只读返回当前床品/空调/衣柜精确字段，遵守会话绑定门控且不唤醒睡眠中的身体）。

## 2. 留给下一批的限制（尚未实现）
- **被褥与睡衣的物理热阻/透湿耦合**：薄被/厚被尚无实测支撑的 `clo` 与湿阻标定，当前不影响 `thermoregulation.heatBalance`。
- **空调对实际室温/湿度的物理演化**：尚无房间热容、冷媒/制热换气与定时自动关闭动力学，虚拟空调当前仅记录设定配置，不改变 `climate.airTemperatureC` / `relativeHumidityPct`。
- **基于体感或热负荷的自动踢被/盖被与入睡阈值**：未建模随机踢被频率或温热入睡门槛，当前仅支持显式确定性事件与回放。
- **实机宿主与真机 LLM 验证**：本批已通过真实 Gateway + `body_act`/`body_state` 自动化验收与全量回归，未拉起实机 DSH/OpenClaw 宿主与在线 LLM 会话。
