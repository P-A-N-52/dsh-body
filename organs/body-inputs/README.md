# 身体热平衡输入（climate / clothing）

两部位在根、女性和男性清单启用；各身体分别保存。场景提供明确温湿度输入（可选经宿主 tick 外 `weather` 轮询或 `tools/sync-weather.mjs` 注入脱敏室外快照，默认关闭），穿脱只按使用者的明确指令；不接地图、自动穿衣或新增宿主工具。两部位不写核心温、体液总水账或疾病状态。

| 部位／字段 | 配置方式 | 缺省值与单位 | 含义 |
| --- | --- | --- | --- |
| `climate.airTemperatureC` | 预设或 `set_environment` | `25 °C` | 当前有效微环境空气温度（默认室内；旧档缺项时可继承旧温度覆盖） |
| `climate.relativeHumidityPct` | 预设或同一 `set_environment` | `50 %` | `0–100`（含边界），`90` 即 `90 %` |
| `climate.indoor` | `set_environment(set_indoor)` | `null`（未单独覆写时沿用顶层温湿） | 独立室内房间微环境（含可选 `airSpeedMs` 室内气流，供 `thermoregulation` 与 v0.3 `clothing` 干燥消费；绝不被室外天气或 10 m 气象风速覆盖） |
| `climate.outdoor` | `set_environment(set_outdoor_weather)` | `null`（默认关闭/不猜城） | 脱敏室外天气快照（Open-Meteo 2 m 温湿、10 m 风速、降水、紫外线指数 `uvIndex`、短波太阳辐射 `shortwaveRadiationWm2`、观测时间、来源、过期状态；不含 raw IP、不含外部体感温度、不含花粉） |
| `climate.exposure` | `set_environment(set_exposure)` | `{ environment: 'indoor', rainSheltered: null }` | 室内/室外遮蔽/室外露天暴露标记（缺数据不默认淋雨） |
| `climate.bed` | `set_environment(enter_bed/leave_bed/...)` | `{ inBed: false, duvetType: null, coverage: 'none', lastEvent: null, lastEventAtSimSec: null }` | 在床/离床、薄被/厚被与全身/仅腿/未覆盖状态（与 `sleep` 解耦、不强制脱衣、不设无依据 `clo`） |
| `climate.ac` | `set_environment(set_ac)` | `{ on: false, mode: null, targetTemperatureC: null, fanLevel: null, timerMin: null }` | 虚拟空调配置（开关、模式、16–30 °C 设定温度、风量、0–1440 min 定时；不接真实设备、不改写实际室温） |
| `climate.lightLux` | `set_environment(set_light)` | `null`（未提供，沿用旧日光/室内光代理） | 显式眼位环境照度输入（`lx`）：有限非负数表示显式照度、`0` 是显式黑暗；`null` 清除回“未提供”，与 `0` 可区分。只作工程输入，不是 melanopic EDI、光谱辐照度或人身测量；不由天气/室内外/时间推算，也不自动开灯；`pineal` 只读它驱动急性抑制与相位状态，本目录不自行推断生理效应 |
| `clothing.wornLayerIds` | 预设或 `wear_layer` / `remove_layer` | `[]`（无模拟附加衣层） | 唯一衣层 ID 的有序 JSON 列表；短袖和外套可叠穿 |
| `clothing.wardrobe` | `wardrobe` / `wear_layer` / `remove_layer` | `{}`（空衣柜） | 单件衣物实例表（穿着/收纳/待洗/晾晒、分区 `sweatG`/`rinseG`/`otherG`、清洁状态、原始潮湿时长、v0.3 起新建实例带污染账 `soil` 与 0–1 异味 design 代理 `odor`；缺 `soil` 键的旧档实例保持 `odor: null` 未知占位、永不回溯获得污染账）；固定模板见 `lib/wardrobe-templates.json`，可选入门分组（`starter` / `feminine` / `all`）仅经显式幂等 `wardrobe(seed_starter)` 或 `tools/seed-starter-wardrobe.mjs` 写入 |
| `clothing.skinSurface` | `wardrobe` 与显式湿度流 | `{ zones: {}, odor: null }` | 皮肤表面分区水分（`sweatG`/`rinseG`/`otherG`，与衣物水分及体液总账严格分开；皮肤侧 `odor` 恒为 null，异味代理只建在衣物实例上） |
| `clothing.moistureLedger` | 自动记账 | 各项为 `0 g` | 汗水/冲洗水/显式干燥守恒账本。初值全零；汗液转移、皮肤蒸发与自然晾干等自动湿度流仅在配置 `moistureConfig` 后记账，未配置时这些自动项保持全 `0`；`wash`/`dry_garment`/`rinse_skin`/`wipe_skin`/`start_shower` 等显式动作的水量记账与配置无关、始终入账。v0.3 起另含暴露/污染键：`rainInputG`/`rainToSkinG`/`rainLostG`/`skinOtherClearedG`/`skinOtherEvaporatedG` 与 `soilSebumInG`/`soilFlakesInG`/`soilDustInG`/`soilResidueInG` 及四个 `soil*ClearedG`（污染入出账，其中皮脂/皮屑/尘入账不要求任何配置） |
| `clothing.wearCue` | 轮末穿着与轮初活动 | `null` | 用于适应和提示冷却的刺激记录，时间基准为模拟秒 |
| `clothing.moistureConfig` | `wardrobe(configure_moisture)` | `null`（默认关闭） | 显式 `design` 场景湿度输入；默认 `null` 不影响旧场景，不含通用 `0.6` 吸水率或通用晾干倒计时。含 `exposure` 键即进入 v0.3 双向暴露模式（汗内→外、雨外→内、容量与遮蔽）；不含则维持冻结旧式定量回放，数值逐位不变 |
| `clothing.shower` | `wardrobe(start_shower/end_shower)` | `{ active: false, startedAtSimSec: null, endedAtSimSec: null, elapsedMin: 0, endReason: null, skinWet: false, wetZones: [] }` | 最小淋浴持续过程状态（仅室内、离床、清醒且已显式脱衣可开始；不设时长/倒计时/自动停止，经 `io.dt` 推进，`end_shower` 或合理打断只结算一次，擦干复用 `wipe_skin`） |

兼容默认是工程约定，不是实测环境。无存档时直接采用已启用 `climate` 部位 `initialState` 的完整温湿对；标准清单仍为 25 °C / 50% RH，旧档缺 `lightLux` 时补 `null`。气候不读取参数文件，也不在运行中由参数或提醒改动；旧温度键仅在缺气温的旧档迁移时使用。`lightLux` 与温湿互不推算：不从室外天气、室内外标记或钟点合成照度，不建光谱/波长/视网膜通路；`set_light` 的非法载荷（缺失、负数、非数字等）在器官侧被忽略且不改变状态，`0` 才是显式黑暗。衣柜 v0.1 湿度数据流与 Raccuglia 2018 独立对照边界见[衣柜 v0.1 说明](../../docs/2026-12-09-wardrobe-v01-and-moisture.md)；可选室外天气、自然晾干、潮湿时长与 ISO 9920 保暖层兼容接口及数据缺口见[第五批说明](../../docs/2026-12-09-weather-drying-odor-and-thermal-layers.md)。动作、回执与迁移细则见[开发指南](../../docs/gateway-and-scripts.md#身体气候与衣层当前模块)。

动作 op 全集经运行时渐进披露发现：对 `set_environment` 或 `wardrobe` 调用 `body_act` 并传 `op:"describe"`（不带参数列出全部及参数 schema/例子，带 `name` 单查一条，带 `query` 过滤摘要）或 `op:"inspect"`（环境摘要或衣柜可见线索、占槽与阻挡信息），这些调用只读、不入队、不改状态。披露规格的真实口径即本目录两部位脚本的消费行为（`lib/bed-ac.js` 的 ENVIRONMENT/WARDROBE_OP_SPECS）。`set_environment` 共 14 项：无 op 的遗留温湿对之外——床/空调 8 项（`enter_bed`/`leave_bed`/`select_duvet`（`change_duvet` 为别名）/`cover_duvet`/`pull_back_duvet`/`uncover_duvet`/`kick_off_duvet`/`set_ac`）、天气/室内/暴露/光照 5 项（`set_outdoor_weather`/`clear_outdoor_weather`/`set_indoor`/`set_exposure`/`set_light`）与只读 `inspect`（返回 `lightLux`）；`set_light` 载荷 `{ lux: number|null }`，工具层不校验该 op（与其它非床/AC climate op 一致），器官侧忽略非法值；睡眠中经 `body_act` 调 `set_light` 仍走防梦游钩子行为（未加入 DSH/OpenClaw 豁免，会另发 `wake_up`），`POST /actions` 与场景回放不会；`wardrobe` 共 18 项：管理 9 项（`seed_starter`/`add`/`wear`/`remove`/`hang`/`move`/`wash`/`dry_garment`/`configure_moisture`）、淋浴/皮肤 4 项（`start_shower`/`end_shower`/`wipe_skin`/`rinse_skin`）与只读 5 项（`inspect`/`look`/`touch`/`smell`/`self_touch`）。查询未知名 op 回 404 并附完整 op 名单。

`wear_layer` / `remove_layer` 是独立动作类型、不属于 `wardrobe` op 体系，`describe` 查不到；按 instanceId 穿脱时分别等价于 `wardrobe` 的 `wear`/`remove`（含 `targetLocation` 与 `dryingContext`），旧式 `layerId`（`tshirt`/`jacket`）仅切旧热层开关、不涉及衣物实例。`dryingContext` 仅在目标落位为 `drying` 时生效：省略、null 或非法值一律清洗为 null（未知环境，不拿 `indoor` 兜底），未知环境下未配置通用蒸发速率的衣物保持 `uncalibrated_unknown` 不自动干燥。

## 单件占槽与内外顺序（v0.2）

每件模板在 `lib/wardrobe-templates.json` 显式声明 `category`、`warmth`（轻薄 light/常规 regular/加绒 fleece 的 `design` 工程分级，非实测 clo）与一组独占 **`wearSlots`（部位 × 穿着层）**。部位词表为上身/胯/腿/腰/头/足，细层按内衣、贴身打底、泳装、薄上衣、主衣、中间保温、外套、罩饰排列，头足另有发饰、袜底、外袜、鞋；占用表即时派生、不落库，实现见 `lib/wardrobe-slots.js`。

- 占用从当轮已结算到当前动作的 `location:'worn'` 实例推导。`wardrobe(wear)`、`wear_layer(instanceId)` 与 `wardrobe(add, location:'worn')` 三个入口统一**先检查后写**：同一实例重复穿为幂等；另一件任一独占槽冲突就整体拒绝该动作（不穿入、直接穿入的 add 不创建实例、热层与淋浴不受影响），同轮先脱后穿合法。队列回执仍只表示提交。
- 目录逐件核对关系：三款短袖共用上身·薄上衣（互斥）；长袖/衬衫/防晒上衣为上身·主衣；卫衣/开衫为上身·中间保温，夹克为上身·外套（复用旧 jacket 热层）；牛仔裤/短裤/半裙为胯·主衣并与连衣裙、睡裙、女仆裙争用下装位置；三款袜类（含足连体黑丝、连裤袜、加绒连裤袜）互斥但可叠裙/裤/外袜/鞋；比基尼上下件分占上身/胯·泳装，两件连体泳衣同占两槽、任一被占即整件冲突；围裙/发箍/短袜/鞋独立穿脱。女仆裙可叠穿打底、围裙、发箍与鞋。
- `wornInZone(wardrobe, zone)` 返回某分区由内到外的在穿实例（顺序由模板细层决定，与穿脱先后无关，同层并列保持实例插入次序）；`wearConflicts(wardrobe, templateId, exceptInstanceId?)` 返回占用实例 ID、名称、冲突槽位与中文提示（如「泳裤穿不上：运动连体泳衣占用了胯·泳装位。」）。
- 头、足配件（发箍、短袜、鞋）只有配件专属含水位置 `head`/`feet`，与七区皮肤分区严格分开；含足袜类的足部同样使用配件水位。洗衣、外部加水、淋雨与总账包含配件水量，皮肤汗液只按实际匹配的七区转移，配件水位永不接收汗液；脚部占槽不推导小腿覆盖。七区覆盖维持原义，连体衣按实际覆盖分区分布，汗液转移按由内到外顺序逐件结算。
- 旧档在穿组合照原样恢复（含历史形成的冲突组合），缺键由 `initialState` 与实例归一化补齐（配件水位补零）；旧冲突允许逐件脱下，新穿入按当下占用检查。`wearing` 按模板短名列出在穿单件。`body_act` 的 `wardrobe(inspect)` 返回衣柜概况，指定 `includeCatalog: true` 时另列可添加模板。看外观用 `look`，触摸水分用 `touch`，近闻用 `smell`；后两项传 `instanceId`，可选分区 `zone`。精确读数和各分区内外顺序留给管理面 `inspectWardrobeState` 与 `GET /state`。
- `wardrobe(self_touch, zone)` 是身体-衣物查询层的只读触摸投影（12 体感分区；九衣物分区 = 七皮肤区 + 头/足配件位）：按在穿栈最外层区分最外层衣料与裸皮，多层只反馈实际接触的最外层，内层与中层不出现名称或水量；未被等价在穿实例覆盖的旧式 `wornLayerIds`（`tshirt`/`jacket`）记为未知触感而不误报裸皮。不写衣柜、不改 `wearCue`、不入队、不唤醒。皮肤水账仅七区 `skinSurface`；默认 `moistureConfig: null` 时分区水账为空不等于干爽，会退回全局 `interoception.sweatDampMm` 并标明全身未分区；头/面/颈/手/足无局部皮肤水账，缺数据返回未知；`regionalThermal.wetness` 仅为衣物饱和，不当作皮肤湿度。不包含未建模的织物物理触感（袖长/领口/贴合压力/粗糙度物理量/摩擦系数）、软硬度/厚度/局部体脂或皮肤皮脂模型。
- 新增款式的材质选型为 `design` 工程假设，物性缺测量一律 `null`/`unknown`；`jacket_design` 显式复用旧 `jacket` 热层倍率，其余新增模板 `thermalLayerId` 为空。

## 穿着感与提示

[SRC-FILINGERI-2015](../human-organs/skin/references/notes/filingeri-2015.md) 支持运动出汗时宽松衣物反复贴离影响湿感的方向；日常注意、适应与内搭差异按设计推测。`wearFeel` 是单品模板的版型与接触属性（`design`）。`lib/wearing-feel.js` 结合穿着次序、内搭遮隔、单件分区水量和轮初 `physicalActivity.intensity` 生成体感。例如直接穿宽裙时更容易觉察透风和裙摆扫动，直接穿长裤时更容易注意到接缝；穿打底后接触关系随之改变。活动采用已有运动输入，不从聊天文本猜测坐姿或步态。

`clothing.wearCue` 为可空记录，保留当前刺激键、起始与上次提示的模拟时间（秒）。`attention` 是对当前穿着变化的注意权重，稳定后在 `clothing.wearAdaptationMin`（默认五模拟分钟，`design`）内从一线性衰减至零，主动查询仍能感知衣物。显著变化每轮至多一条被动 `context`，冷却 `clothing.wearCueCooldownMin` 默认二十模拟分钟（`policy`）。冷却中、睡眠、淋浴、无绑定及抑制通知时只记状态，之后不补发。稳定刺激只提示一次。`body_state` 的 `clothing` 焦点主动查最多两条；普通上下文用短名摘要，精确水账与清洁状态由模拟端保管。

## 双向水量、污染与异味（v0.3）

设计模式中，皮肤和在穿衣物的被动蒸发率是上限。按近肤参考温度 32 °C 与当前空气的水汽压差除以 2 kPa，限制在 0–1，湿热时下调蒸发；同时按局部布面有效风速（由 [`lib/garment-exposure.js`](../../lib/garment-exposure.js) `resolveEffectiveLocalWindMs` 将室外 10 m 风速经 `clothing.drying.wind10mToLocalFactor = 0.6` 与遮蔽系数 `0.25` 折算，室内仅读 `climate.indoor.airSpeedMs`，且受 `outdoor.stale` 门控）叠加有界对流干燥倍率 `min(maxWindMultiplier, 1 + windGainPerMs × v_local)`（挂晾 `location === 'drying'` 在 v0.3 `exposure` 模式下同样按其 `dryingContext` 叠加局部风速倍率，冻结旧定量回放模式仍保持原速率不变）。全部折减与增益均为 `design` 假设；水账按各来源扣减，核心温热账只根据已支付实汗与蒸发上限结算一次。

## 未建模与明确不做边界

- **体感温度（apparent / feels-like temperature，不做）：** 室外气象体感温度与气温、湿度、风速、太阳辐射及 `thermoregulation.regionalThermal` 12 分区体感重合，容易引入双计与口径冲突；不拉取也不存储在 `climate.outdoor`。
- **花粉（pollen，不做）：** Open-Meteo 标准 forecast API 不含花粉（Air Quality API 覆盖存在地区局限），且仓内无过敏/鼻腔/眼表/上呼吸道刺激消费者；按“没有消费者的差异不建模”原则不建模。
- **光谱与照度隔离：** `uvIndex`、`shortwaveRadiationWm2` 与 `climate.lightLux` 物理分轨，互不跨量纲换算；`pineal` 仅消费显式 `climate.lightLux`。

`moistureConfig` 里出现 `exposure` 键（哪怕 `{}`）即进入 v0.3 设计模式；不含 `exposure` 的显式配置维持 v0.1/v0.2 冻结旧式定量回放，数值逐位不变。`moistureConfig: null`（默认）同样不产生任何水量流动，但**污染入账（皮脂/皮屑/尘）不要求任何配置**——这是「新身体默认可演示」的边界。所有系数均为 `design` 工程假设，无直接人体/织物测量依据，可在 `clothing.exposure.*` 参数下覆盖。

- **合并语义**：`exposure` 内标量键缺失/undefined/null 并入 design 默认，显式数值（含 `0`）照实生效；`zoneWeights`（汗液入分区权重，七区）与 `zoneAreaM2`（逐位面积，含 `head`/`feet` 配件水位）一旦显式给出对象，只有显式列出的分区参与（未列出分区面积=0/权重=0），不与默认表逐键叠加；两者完全未给出时才用全套默认。权重和为 0 视为无效配置（覆盖汗量无守恒出口），整个 `exposure` 归一化失败回退无配置。归一化结果写回 `exposure` 自身，轮次间再归一化逐位一致。
- **汗（内→外）**：皮肤分区汗池按最内层 `transferFractionPerMin`（默认 0.5/min）形成本轮通量，沿 `wornInZone` 的由内到外顺序逐层结算；每层吸留 `min(通量×absorptionFraction, 剩余容量)`，实际吸水且未饱和的层，未吸留通量只有 `passOnFraction`（默认 0.6）份额继续向外、其余折返汗池（不离开池，守恒）；饱和层（剩余容量 ≤ 0）不吸留、全部剩余通量渗透向外。**显式 0 的 `transferFractionPerMin` = 不透层**：该层自身不吸留、并截断继续向外的渗透（最内层为 0 时皮肤汗完全不进衣物）；逐件映射中未列出的层（null）维持跳过语义，不参与链条。分区容量 = `saturationCapacityGPerM2 × zoneAreaM2`，模板无实测容量时回退 `designSaturationCapacityGPerM2`（默认 300 g/m²，design）；皮肤侧另有 `skinSweatEvaporationFractionPerMin` 与微气候边界蒸发 `boundaryEvaporationFraction`，均按 `io.dt` 积分。守恒式：`sweatInG = sweatUncoveredG + 皮肤汗 + 衣物汗 + sweatEvaporatedG + garmentSweatEvaporatedG + sweatClearedG`。
- **雨（外→内）**：仅 `exposure.environment === 'outdoor_exposed'` 且 `rainSheltered !== true` 且降水 > 0 时，雨输入 = 降水 × `rainCatchGPerMmPerMin`（默认 0.5）× dt，**整次输入按分区面积份额一次分摊**（内外层不重复接雨）；逐区由外向内（`wornInZone` 反转）级联吸留，未被吸收的通量继续向内（不建模衣面径流），到达最内层后落皮肤 `otherG`（记 `rainToSkinG`）；`head`/`feet` 配件位无皮肤承接，余量记 `rainLostG`。雨输入总额记 `rainInputG`。皮肤积雨从下一轮起沿用皮肤蒸发和向外渗透规则，可沾湿新穿衣物；蒸发另记 `skinOtherEvaporatedG`。裸露区和透水层可发生边界蒸发，遇显式不透层停止边界蒸发。雨与汗竞争同一容量，分源记账。另挂在户外的衣物独立接雨，沿用 `rainAddedToGarmentG`。
- **污染（不要求任何配置）**：皮脂/皮屑按 `rate × 面积 × dt × skinContactFraction` 转移到逐区**最内层**在穿衣物；户外尘按 `rate × 面积 × dt`（遮蔽环境 ×`dustShelteredMultiplier`，室内恒 0）只落逐区**最外层**。汗渍 = 转入衣物的汗量 ×`sweatResidueFraction`（默认 0.01），**只在水汗转入一刻入账一次**，蒸发只是水分离开、不再重复记账，干燥后汗渍留在布面；污物总质量 ≥ `soiledThresholdG`（默认 0.15 g）且非 sweaty/washed_wet 时清洁度迁入 `soiled`。`wash` 清零全部污物、异味积分与异味值，入账 `soil*ClearedG`。
- **异味（0–1 design 代理）**：`odorWetIntegralGMin += dt × 含湿因子 × 基质质量`；`odor = 1 − exp(−积分 / odorHalfIntegralGMin)`，单调有界 (0,1)。基质 = 汗渍 + `sebumOdorWeight`×皮脂 + `flakesOdorWeight`×皮屑（尘不产味）；含湿因子中汗湿按 1、洗后清水湿/外部水湿按 `rinseWetMultiplier` 折算（Munk 2001 只支撑「两类湿必须分开」的方向，系数为 design）。干燥时积分不再增长但已形成异味不清零（汗干留味的简化，未建模消散）；异味不是任何实测感官评分。
- **旧档兼容**：缺 `soil` 键的旧档实例永不补污染账、`odor` 恒为 null；但在 `exposure` 设计模式下它们照常参与水量级联与吸留（水量与污染是两条独立的账）。新建实例（`add`/`seed_starter`）带全零 `soil` 与 `odor: 0`。皮肤侧 `skinSurface.odor` 恒为 null，异味代理只建在衣物上。

`thermoregulation.ambientComfortMinC` / `ambientComfortMaxC` 与本目录无关：它们是[按身体配置温度参考](../../docs/gateway-and-scripts.md#按身体配置温度参考)里的独立空气舒适带，只供脚本把真实空气输入与自己的接受范围比较，不改变 `climate` 部位、天气、热账或水账；本目录也不读取任何核心温度参考。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

无本地参数文件的入口：[`climate.ts`](climate.ts)（[默认](../../body-modules.json) / [女性](../../body-modules.female.json) / [男性](../../body-modules.male.json) / [可选清单 human-lipid](../presets/human-lipid/body-modules.json)）；输出字段和脚本内常量不是可覆盖 ID。

### clothing.parameters.json

参数文件：[`clothing.parameters.json`](clothing.parameters.json)。入口及清单：[`clothing.ts`](clothing.ts)（[默认](../../body-modules.json) / [女性](../../body-modules.female.json) / [男性](../../body-modules.male.json) / [可选清单 human-lipid](../presets/human-lipid/body-modules.json)）；[`thermoregulation.ts`](../human-organs/brain/thermoregulation.ts)（[默认](../../body-modules.json) / [女性](../../body-modules.female.json) / [男性](../../body-modules.male.json) / [可选清单 human-lipid](../presets/human-lipid/body-modules.json)）。读取脚本：[`clothing.ts`](clothing.ts)。

只有存档 `wornLayerIds` 里穿戴的层参与蒸发透过率乘积（干热阻已统一收口至 `thermoregulation.garmentResistance.*`）；`wear_layer` / `remove_layer` / `wardrobe` 动作改穿戴状态，未穿戴层不参与热交换。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `clothing.tshirt.evaporationMultiplier` | `0.8` | `1` | `design` | 无 | — |
| `clothing.jacket.evaporationMultiplier` | `0.45` | `1` | `design` | 无 | — |
| `clothing.exposure.sebumGPerM2Min` | `0.001` | `g/(m²·min)` | `design` | 无 | — |
| `clothing.exposure.flakesGPerM2Min` | `0.0005` | `g/(m²·min)` | `design` | 无 | — |
| `clothing.exposure.skinContactFraction` | `0.3` | `1` | `design` | 无 | — |
| `clothing.exposure.dustGPerM2Min` | `0.0002` | `g/(m²·min)` | `design` | 无 | — |
| `clothing.exposure.dustShelteredMultiplier` | `0.2` | `1` | `design` | 无 | — |
| `clothing.exposure.sweatResidueFraction` | `0.01` | `1` | `design` | 无 | — |
| `clothing.exposure.rinseWetMultiplier` | `0.1` | `1` | `design` | 无 | — |
| `clothing.exposure.wetHalfG` | `5` | `g` | `design` | 无 | — |
| `clothing.exposure.sebumOdorWeight` | `1` | `1` | `design` | 无 | — |
| `clothing.exposure.flakesOdorWeight` | `0.3` | `1` | `design` | 无 | — |
| `clothing.exposure.odorHalfIntegralGMin` | `90` | `g·min` | `design` | 无 | — |
| `clothing.exposure.soiledThresholdG` | `0.15` | `g` | `design` | 无 | — |
| `clothing.wearAdaptationMin` | `5` | `min` | `design` | 无 | — |
| `clothing.wearCueCooldownMin` | `20` | `min` | `policy` | 无 | — |
| `clothing.drying.wind10mToLocalFactor` | `0.6` | `1` | `design` | 无 | — |
| `clothing.drying.shelteredWindMultiplier` | `0.25` | `1` | `design` | 无 | — |
| `clothing.drying.windGainPerMs` | `0.2` | `1/(m/s)` | `design` | 无 | — |
| `clothing.drying.maxWindMultiplier` | `2.5` | `1` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 可调衣层参数

[`clothing.parameters.json`](clothing.parameters.json) 对有限旧热层 `tshirt`（短袖内层）、`jacket`（外套）保留蒸发透过倍率；干交换热阻已统一收口至 [`thermoregulation.parameters.json`](../human-organs/brain/thermoregulation.parameters.json) 的 `thermoregulation.garmentResistance.*`（全部模板与未覆盖的抽象 `tshirt`/`jacket` 均走串联干热阻，不再维护独立乘率表）。倍率是无量纲工程默认，均 `status: design`、`source: null`，不是服装的实测湿阻。按身体可在存档 `parameters` 给出数值覆盖，重启加载，不改变已经穿戴的 ID：

| 参数 ID | 默认 | 单位 | 适用条件 |
| --- | ---: | --- | --- |
| `clothing.tshirt.evaporationMultiplier` | 0.8 | `1` | 穿 `tshirt`，蒸发透过倍率 `[0, 1]` |
| `clothing.jacket.evaporationMultiplier` | 0.45 | `1` | 穿 `jacket`，蒸发透过倍率 `[0, 1]` |

蒸发倍率连乘；空列表为 1，同时穿短袖和外套时为 `0.36`。量化工程检查及证据限制见[热平衡验收记录](thermal-replay.md)。温湿度与衣层在第 N 轮提交，皮肤请求和热账最早 N+1 才能读到；皮肤的运动出汗因子读温度，衣层和湿度作用于[体温热账](../human-organs/brain/README.md#thermoregulation)的交换，不反算汗液支付量。
