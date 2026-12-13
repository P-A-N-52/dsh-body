# 可选室外天气、自然晾干、潮湿时长与保暖层接口（第五批）

> 明确区分**当前实现（可用边界）**、**未接入/暂不建模边界**与**可直接深研的三类原始数据缺口**。

## 1. 当前实现

### 1.1 可选室外天气与隐私定位（[lib/weather.js](../lib/weather.js)、[climate.ts](../organs/body-inputs/climate.ts)）
- **定位优先级与隐私硬边界**：
  - 手动角色城市/坐标（`manualLocation`）绝对优先于 IP 定位；
  - IP 城市级定位默认关闭（`allowIpLocation: false`），仅支持调用方注入本地查询器（`localIpResolver`），将出口 IP 在内存中即查即弃并舍入到城市级粗精度（`0.01°`）；无授权或无本地查询数据时不请求真实外网 IP、不偷偷猜城；
  - raw IP 绝不写入 `climate` 状态、日志、prompt、报错消息或 Open-Meteo URL；[tools.js](../tools.js) 在 `body_act` 入口拦截含 IP 字段或 IPv4/IPv6 地址的 `set_environment` 载荷，防止落入 `checkpoint.actions`。
- **Open-Meteo 官方接口与 tick 外缓存**：
  - 使用官方 `https://api.open-meteo.com/v1/forecast?latitude=...&longitude=...&current=temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation&wind_speed_unit=ms&timezone=auto`；
  - 解析字段明确保留 `windReferenceHeightM: 10`（气象站 10 m 风速，**不等于房间或布面实测风速**）、`precipitationMm`（缺省为 `null`，不编造降雨）、`observationTimeIso`、`fetchedAtMs`、`ttlMs`、`stale`、`source` 与脱敏粗地点；
  - 网络请求完全在 tick 外运行（`createWeatherService`），带 TTL 缓存与 `AbortController` 超时；断网/超时/HTTP 失败时保留有效缓存（标 `stale: true`）或回落显式手动/模拟值，绝不阻塞 tick；离线回放通过 `createRecordedWeatherSnapshot` 注入纯 JSON 快照，绝不联网。
- **室内与室外分离、遮蔽与露天分开**：
  - 保留 `climate.airTemperatureC` / `climate.relativeHumidityPct` 的旧语义与旧档迁移；新增 `indoor`、`outdoor`、`exposure`（`indoor` / `outdoor_sheltered` / `outdoor_exposed` 与 `rainSheltered`）；
  - 写入 `outdoor` 室外天气快照**绝不覆盖** `indoor` 室内微环境，室内状态下也不会覆盖身体当前读数 `airTemperatureC`/`relativeHumidityPct`。

### 1.2 自然晾干与原始潮湿时长（[wardrobe.js](../lib/wardrobe.js)、[clothing.ts](../organs/body-inputs/clothing.ts)）
- 单件衣物新增：`dryingContext`（`indoor` / `outdoor_sheltered` / `outdoor_exposed` / `null`）、`dryingRateStatus`（`not_drying` / `explicit_design_rate` / `uncalibrated_unknown` / `paused_rain_exposure`）以及原始潮湿时长 `wetDurationMin`、`sweatyWetDurationMin`、`rinseWetDurationMin`。
- 挂晾（`op: "hang"` 或 `wash`/`move` 指定 `dryingContext`）后按 tick 读取对应室内或室外环境：
  - 室内晾晒读 `climate.indoor`（不受室外天气和 10 m 风速干扰）；室外遮蔽晾晒读 `climate.outdoor` 且不淋雨；室外露天晾晒在 `outdoor.precipitationMm > 0` 时暂停干燥（`paused_rain_exposure`），且**仅当显式配置 `design` 接雨率 `outdoorRainCatchGPerMmPerMin` 时**才向 `otherG` 计入雨水，缺数据不默认写雨水。
  - **自动扣水门槛**：仅当调用方显式提供标注 `status: "design"` 的 `dryingRatesGPerMin`（按 `indoor`/`outdoor_sheltered`/`outdoor_exposed`）或 `garmentEvaporationRateGPerMin`，且对应环境已知时才按 tick 自动扣水；无校准数据时保持 `uncalibrated_unknown` 且 `0` 扣减，不凭空给每种布料设干燥耗时或湿度倍率。
  - **潮湿与异味风险边界**：严格分开已洗清水湿（`rinseWetDurationMin`，`cleanliness: "washed_wet"`）与待洗汗湿（`sweatyWetDurationMin`，`cleanliness: "sweaty"`）；v0.3 起异味改为 0–1 design 代理（污染基质 × 含湿积分，系数全部 `design` 标注、无实测曲线，见[部位 README](../organs/body-inputs/README.md) 与 [munk-2001.md](../organs/body-inputs/references/notes/munk-2001.md)），仍不设统一发臭阈值、不声称增长曲线形状。
  - 全源水账（`sweatG`、`rinseG`、`otherG`）与 `moistureLedger` 保持质量守恒（误差 `< 1e-9 g`）及中途重启/离线回放逐位可复现。

### 1.3 保暖层盘点与 ISO 9920 兼容接口（[wardrobe-thermal.js](../lib/wardrobe-thermal.js)）
- 现有 `clothing.parameters.json` 仅有两项全身无量纲工程倍率：`tshirt`（`0.85 / 0.80`）与 `jacket`（`0.55 / 0.45`，叠穿连乘 `0.4675 / 0.36`），均标 `design`，**不是** ISO 9920 的 $I_{cl}$ 或 $R_e$。
- `evaluateClothingThermalInterface({ wornLayerIds, wardrobe })` 在不改 `thermoregulation.ts` 与 `clothing.parameters.json` 的前提下，提供 `base`/`mid`/`outer` 分层 × 7 个覆盖分区的兼容组合视图，保留 `ISO 9920:2007` 占位（`intrinsicInsulationClo`、`evaporativeResistanceM2KpaPerW`、`moisturePermeabilityIndexIm` 全为 `unknown`/`null`），显式列出未标定在穿衣物（混纺长袖、连帽卫衣、牛仔长裤、运动短裤均不加假热倍率）。

## 2. 可用与未接入边界总表

| 能力项 | 当前状态 | 边界说明 |
| --- | --- | --- |
| Open-Meteo 官方接口、TTL 缓存、断网容错 | **已实现（tick 外库）** | 需由外部宿主/工具定时调用 `createWeatherService().refresh()` 后经 `set_environment` 快照入队；测试全程使用 mock `fetchImpl`，默认不联网 |
| 手动城市/坐标定位 | **已实现** | 始终高于 IP 定位优先级 |
| IP 城市级定位 | **仅落本地注入接口（默认关闭）** | 未接入任何默认外网 IP 服务或离线 GeoIP 数据库；无本地解析器时返回 `unavailable`，不猜城 |
| 室内/室外与露天淋雨隔离 | **已实现** | 室外天气与 10 m 气象风速不覆盖室内微环境；缺降水数据或无显式 `design` 接雨率时不写入雨水 |
| 自然晾干按 tick 扣水 | **仅支持显式 `design` 速率** | 无可校准自然干燥公式；未配置速率时 `uncalibrated_unknown`（0 扣减） |
| 潮湿持续时间与异味风险 | **原始时长与水源拆分 + 0–1 design 异味代理（v0.3）** | 代理系数全部 `design` 标注、不是实测感官评分；无发臭阈值、无菌群/VOC 曲线 |
| 保暖层多衣层接口 | **兼容盘点与数据结构** | 旧热平衡仍按 `tshirt`/`jacket` 全身倍率运行；4 件日常衣物无假热倍率 |

## 3. 可直接深研的三类原始数据缺口（尚未实现）

1. **衣物湿重时间序列（自然干燥动力学）**
   - 缺口：不同织物（纯棉平纹/抓绒/牛仔斜纹、涤纶针织、棉涤混纺）在明确控温、控湿、控**布面局部风速**（如 `0.1 / 0.5 / 1.5 m/s`，区别于气象站 10 m 风速）及悬垂构型下的实测湿重衰减时间序列 $m(t)$ 与失水率 $-dm/dt$（含恒速干燥段与降速干燥段拐点、临界含水率与平衡回潮率）。
2. **慢干异味时序（微生物与挥发性气味形成）**
   - 缺口：参照 `SRC-MUNK-2001` 等实测口径，区分“已洗清水慢干（含不同水温/洗涤剂/漂白剂）”与“未洗汗湿滞留”在棉与涤纶上的时间序列原始数据：菌落计数 $\text{CFU/cm}^2(t)$、关键挥发性异味物质（如支链脂肪酸/醛酮类）浓度与感官异味评分随潮湿持续时间、温湿度与材质的实测分布。
3. **整套叠穿热阻与透湿阻力（ISO 9920:2007 标定）**
   - 缺口：对应日常 6 件衣物及常见叠穿组合（如 `base` 短袖/长袖 + `mid` 卫衣 + `outer` 外套 + 下装长裤/短裤）的 ISO 9920 实测/标准附表单件固有热阻 $I_{clu}$、整套组合 $I_{cl}$、边界空气层 $I_a(v)$、水蒸气阻力 $R_{e,T}$ 与透湿指数 $i_m$，以及风速/运动泵吸修正和**湿衣状态下的热阻衰减曲线**。
