# 身体热平衡输入（climate / clothing）

两部位在根、女性和男性清单启用；各身体分别保存。场景只提供明确的温湿度，穿脱只按使用者的明确指令；不接天气服务、地图、自动穿衣或新增宿主工具。两部位不写核心温、体液总水账或疾病状态。

| 部位／字段 | 配置方式 | 缺省值与单位 | 含义 |
| --- | --- | --- | --- |
| `climate.airTemperatureC` | 预设或 `set_environment` | `25 °C` | 当前有效微环境空气温度（默认室内；旧档缺项时可继承旧温度覆盖） |
| `climate.relativeHumidityPct` | 预设或同一 `set_environment` | `50 %` | `0–100`（含边界），`90` 即 `90 %` |
| `climate.indoor` | `set_environment(set_indoor)` | `null`（未单独覆写时沿用顶层温湿） | 独立室内房间微环境（绝不被室外天气或 10 m 气象风速覆盖） |
| `climate.outdoor` | `set_environment(set_outdoor_weather)` | `null`（默认关闭/不猜城） | 脱敏室外天气快照（Open-Meteo 2 m 温湿、10 m 风速、降水、观测时间、来源、过期状态；不含 raw IP） |
| `climate.exposure` | `set_environment(set_exposure)` | `{ environment: 'indoor', rainSheltered: null }` | 室内/室外遮蔽/室外露天暴露标记（缺数据不默认淋雨） |
| `climate.bed` | `set_environment(enter_bed/leave_bed/...)` | `{ inBed: false, duvetType: null, coverage: 'none', lastEvent: null, lastEventAtSimSec: null }` | 在床/离床、薄被/厚被与全身/仅腿/未覆盖状态（与 `sleep` 解耦、不强制脱衣、不设无依据 `clo`） |
| `climate.ac` | `set_environment(set_ac)` | `{ on: false, mode: null, targetTemperatureC: null, fanLevel: null, timerMin: null }` | 虚拟空调配置（开关、模式、16–30 °C 设定温度、风量、0–1440 min 定时；不接真实设备、不改写实际室温） |
| `clothing.wornLayerIds` | 预设或 `wear_layer` / `remove_layer` | `[]`（无模拟附加衣层） | 唯一衣层 ID 的有序 JSON 列表；短袖和外套可叠穿 |
| `clothing.wardrobe` | `wardrobe` / `wear_layer` / `remove_layer` | `{}`（空衣柜） | 单件衣物实例表（穿着/收纳/待洗/晾晒、分区 `sweatG`/`rinseG`/`otherG`、清洁状态、原始潮湿时长与未知占位 `odor: null`）；固定模板见 `lib/wardrobe-templates.json`，可选入门分组（`starter` / `feminine` / `all`）仅经显式幂等 `wardrobe(seed_starter)` 或 `tools/seed-starter-wardrobe.mjs` 写入 |
| `clothing.skinSurface` | `wardrobe` 与显式湿度流 | `{ zones: {}, odor: null }` | 皮肤表面分区水分（`sweatG`/`rinseG`/`otherG`，与衣物水分及体液总账严格分开） |
| `clothing.moistureLedger` | 自动记账 | 各项为 `0 g` | 汗水/冲洗水/显式干燥守恒账本。初值全零；汗液转移、皮肤蒸发与自然晾干等自动湿度流仅在配置 `moistureConfig` 后记账，未配置时这些自动项保持全 `0`；`wash`/`dry_garment`/`rinse_skin`/`wipe_skin`/`start_shower` 等显式动作的水量记账与配置无关、始终入账 |
| `clothing.moistureConfig` | `wardrobe(configure_moisture)` | `null`（默认关闭） | 显式 `design` 场景湿度输入；默认 `null` 不影响旧场景，不含通用 `0.6` 吸水率或通用晾干倒计时 |
| `clothing.shower` | `wardrobe(start_shower/end_shower)` | `{ active: false, startedAtSimSec: null, endedAtSimSec: null, elapsedMin: 0, endReason: null, skinWet: false, wetZones: [] }` | 最小淋浴持续过程状态（仅室内、离床、清醒且已显式脱衣可开始；不设时长/倒计时/自动停止，经 `io.dt` 推进，`end_shower` 或合理打断只结算一次，擦干复用 `wipe_skin`） |

兼容默认是工程约定，不是实测环境。无存档时直接采用已启用 `climate` 部位 `initialState` 的完整温湿对；标准清单仍为 25 °C / 50% RH。气候不读取参数文件，也不在运行中由参数或提醒改动；旧温度键仅在缺气温的旧档迁移时使用。衣柜 v0.1 湿度数据流与 Raccuglia 2018 独立对照边界见[衣柜 v0.1 说明](../../docs/2026-12-09-wardrobe-v01-and-moisture.md)；可选室外天气、自然晾干、潮湿时长与 ISO 9920 保暖层兼容接口及数据缺口见[第五批说明](../../docs/2026-12-09-weather-drying-odor-and-thermal-layers.md)。动作、回执与迁移细则见[开发指南](../../docs/gateway-and-scripts.md#身体气候与衣层当前模块)。

动作 op 全集经运行时渐进披露发现：对 `set_environment` 或 `wardrobe` 调用 `body_act` 并传 `op:"describe"`（不带参数列出全部及参数 schema/例子，带 `name` 单查一条，带 `query` 过滤摘要）或 `op:"inspect"`（只读查看精确状态），这些调用只读、不入队、不改状态。披露规格的真实口径即本目录两部位脚本的消费行为（`lib/bed-ac.js` 的 ENVIRONMENT/WARDROBE_OP_SPECS）。`set_environment` 共 13 项：无 op 的遗留温湿对之外——床/空调 8 项（`enter_bed`/`leave_bed`/`select_duvet`（`change_duvet` 为别名）/`cover_duvet`/`pull_back_duvet`/`uncover_duvet`/`kick_off_duvet`/`set_ac`）、天气/室内/暴露 4 项（`set_outdoor_weather`/`clear_outdoor_weather`/`set_indoor`/`set_exposure`）与只读 `inspect`；`wardrobe` 共 14 项：管理 9 项（`seed_starter`/`add`/`wear`/`remove`/`hang`/`move`/`wash`/`dry_garment`/`configure_moisture`）、淋浴/皮肤 4 项（`start_shower`/`end_shower`/`wipe_skin`/`rinse_skin`）与只读 `inspect`。查询未知名 op 回 404 并附完整 op 名单。

`wear_layer` / `remove_layer` 是独立动作类型、不属于 `wardrobe` op 体系，`describe` 查不到；按 instanceId 穿脱时分别等价于 `wardrobe` 的 `wear`/`remove`（含 `targetLocation` 与 `dryingContext`），旧式 `layerId`（`tshirt`/`jacket`）仅切旧热层开关、不涉及衣物实例。`dryingContext` 仅在目标落位为 `drying` 时生效：省略、null 或非法值一律清洗为 null（未知环境，不拿 `indoor` 兜底），未知环境下未配置通用蒸发速率的衣物保持 `uncalibrated_unknown` 不自动干燥。

`thermoregulation.ambientComfortMinC` / `ambientComfortMaxC` 与本目录无关：它们是[按身体配置温度参考](../../docs/gateway-and-scripts.md#按身体配置温度参考)里的独立空气舒适带，只供脚本把真实空气输入与自己的接受范围比较，不改变 `climate` 部位、天气、热账或水账；本目录也不读取任何核心温度参考。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

无本地参数文件的入口：[`climate.ts`](climate.ts)（[默认](../../body-modules.json) / [女性](../../body-modules.female.json) / [男性](../../body-modules.male.json) / [可选清单 human-lipid](../presets/human-lipid/body-modules.json)）；输出字段和脚本内常量不是可覆盖 ID。

### clothing.parameters.json

参数文件：[`clothing.parameters.json`](clothing.parameters.json)。入口及清单：[`clothing.ts`](clothing.ts)（[默认](../../body-modules.json) / [女性](../../body-modules.female.json) / [男性](../../body-modules.male.json) / [可选清单 human-lipid](../presets/human-lipid/body-modules.json)）；[`thermoregulation.ts`](../human-organs/brain/thermoregulation.ts)（[默认](../../body-modules.json) / [女性](../../body-modules.female.json) / [男性](../../body-modules.male.json) / [可选清单 human-lipid](../presets/human-lipid/body-modules.json)）。读取脚本：[`clothing.ts`](clothing.ts)。

只有存档 `wornLayerIds` 里穿戴的层参与透过率乘积；`wear_layer` / `remove_layer` 动作改穿戴状态，未穿戴层不参与热交换。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `clothing.tshirt.dryExchangeMultiplier` | `0.85` | `1` | `design` | 无 | — |
| `clothing.tshirt.evaporationMultiplier` | `0.8` | `1` | `design` | 无 | — |
| `clothing.jacket.dryExchangeMultiplier` | `0.55` | `1` | `design` | 无 | — |
| `clothing.jacket.evaporationMultiplier` | `0.45` | `1` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 可调衣层参数

[`clothing.parameters.json`](clothing.parameters.json) 的有限目录为 `tshirt`（短袖内层）、`jacket`（外套）。倍率是无量纲工程默认，均 `status: design`、`source: null`，不是服装的实测 clo 或湿阻。按身体可在存档 `parameters` 给出数值覆盖，重启加载，不改变已经穿戴的 ID；可分别调保温和透湿：

| 参数 ID | 默认 | 单位 | 适用条件 |
| --- | ---: | --- | --- |
| `clothing.tshirt.dryExchangeMultiplier` | 0.85 | `1` | 穿 `tshirt`，干交换倍率 `(0, 1]` |
| `clothing.tshirt.evaporationMultiplier` | 0.8 | `1` | 穿 `tshirt`，蒸发透过倍率 `[0, 1]` |
| `clothing.jacket.dryExchangeMultiplier` | 0.55 | `1` | 穿 `jacket`，干交换倍率 `(0, 1]` |
| `clothing.jacket.evaporationMultiplier` | 0.45 | `1` | 穿 `jacket`，蒸发透过倍率 `[0, 1]` |

两类倍率各自连乘；空列表各为 1，同时穿短袖和外套时分别为 `0.4675` / `0.36`。量化工程检查及证据限制见[热平衡验收记录](thermal-replay.md)。温湿度与衣层在第 N 轮提交，皮肤请求和热账最早 N+1 才能读到；皮肤的运动出汗因子读温度，衣层和湿度作用于[体温热账](../human-organs/brain/README.md#thermoregulation)的交换，不反算汗液支付量。
