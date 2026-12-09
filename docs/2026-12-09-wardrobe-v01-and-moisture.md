# 衣柜 v0.1 与棉/涤样衣湿度回放（第三批）

> 区分**当前实现**、**Raccuglia 2018 独立对照与未辨识项**及**尚未实现边界**。

## 1. 当前实现

### 1.1 固定模板与单件实例分离
- 固定模板目录：[lib/wardrobe-templates.json](../lib/wardrobe-templates.json)（`schemaVersion: 1`，`catalogVersion: "2026-12-09.2"`）。
  - 固定词条：`layer`（`base`/`mid`/`outer`）、`thermalLayerId`（仅短袖内层对应 `tshirt`，无依据或无热倍率定义者一律 `null`）、`thickness`（`thin`/`medium`/`thick`）、`materials`（纤维与成分比之和为 1）、`coveredZones`（上身 `chest`/`abdomen`/`upperBack`/`lowerBack`/`shouldersArms` + 下肢 `hipsThighs`/`lowerLegs`）及可选 `fabricSpecs`（带 `status`/`source`/`condition`，未知一律 `null` 不填 `0`）。
  - 证据明确的两件样衣保留表 1 物性：`cotton_tshirt_raccuglia2018`（100% 棉，159 g/m²、浸泡容量 381 g/m² 布）与 `polyester_sport_shirt_raccuglia2018`（100% 涤，127 g/m²、浸泡容量 368 g/m² 布）。
  - 混纺与日常未定标模板物性全留 `unknown`/`null`、`validationBenchmark: null`，不冒用样衣参数、不插值：`blend_tshirt_uncalibrated`（混纺短袖）、`blend_long_sleeve_uncalibrated`（混纺长袖）、`hoodie_uncalibrated`（连帽卫衣，`layer: "mid"`、`thermalLayerId: null`）、`denim_jeans_uncalibrated`（牛仔长裤，`hipsThighs`/`lowerLegs`、`thermalLayerId: null`）、`athletic_shorts_uncalibrated`（运动短裤，`hipsThighs`、`thermalLayerId: null`）。
- 核心逻辑：[lib/wardrobe.js](../lib/wardrobe.js)。
  - 同款多件实例以独立 `instanceId` 分别保存：`location`（`stored`/`worn`/`laundry`/`drying`）、`cleanliness`（`clean`/`worn_clean`/`sweaty`/`soiled`/`washed_wet`）、分区含水量 `zoneWaterG[zone]`（按 `sweatG`/`rinseG`/`otherG` 分源，单位 `g`）及体味未知占位 `odor: null`。
- 可选日常入门 6 件衣柜与显式幂等入口：
  - 预设清单 `EVERYDAY_STARTER_WARDROBE` 含 6 件：`starter-cotton-tshirt`（棉 T 恤）、`starter-polyester-shirt`（涤纶运动衫）、`starter-blend-long-sleeve`（混纺长袖）、`starter-hoodie`（连帽卫衣）、`starter-denim-jeans`（牛仔长裤）、`starter-athletic-shorts`（运动短裤），默认均为 `stored` / `clean`。
  - 仅在显式调用 `wardrobe` 动作 `op: "seed_starter"` 或隔离工具 [tools/seed-starter-wardrobe.mjs](../tools/seed-starter-wardrobe.mjs)（要求显式 `--state <隔离路径>`，拒绝写仓库根 `body-state.json`）时按缺失 `instanceId` 补齐；重复执行幂等，绝不覆盖或重置已有衣物，也不自动改旧档。
  - 当前能力边界说明：`clothing.parameters.json` 目前仅含 `tshirt`/`jacket` 两项全身热交换倍率，因此连帽卫衣、混纺长袖、牛仔长裤与运动短裤的 `thermalLayerId` 诚实保持 `null`（不冒用 `jacket` 或 `tshirt`）；下肢分区（`hipsThighs`/`lowerLegs`）已加入覆盖与提示词条，但尚无下肢出汗转移或织物吸湿标定。

### 1.2 复用 `clothing` 模块、最小湿度数据流与状态提示
- 复用既有 [organs/body-inputs/clothing.ts](../organs/body-inputs/clothing.ts)（不增清单脚本数、不改 `clothing.parameters.json`、不新增宿主工具或 Web UI）：
  - 保留 `wear_layer` / `remove_layer` 旧 `layerId` 语义不变，同时支持按 `instanceId` 穿脱并同步 `wornLayerIds` 供 `thermoregulation.ts` 读取。
  - 新增 `wardrobe` 动作，支持 `seed_starter` / `add` / `wear` / `remove` / `move` / `wash` / `dry_garment` / `rinse_skin` / `wipe_skin` / `configure_moisture`。
  - 皮肤汗、皮肤冲洗水、衣物汗水、衣物冲洗水严格分开：
    - 汗水从皮肤转移至穿着衣物时同轮等量扣皮肤、加衣物，绝不重复记账；
    - 脱换衣物不会清掉皮肤表面水分，脱下的旧衣原样保留自身含水量与清洁状态；
    - 清洗衣物后带冲洗水记为 `rinseG > 0`、`sweatG = 0`、`cleanliness = 'washed_wet'`，不等同于出汗；
    - 干燥仅支持显式动作 `dry_garment` 或显式 `design` 演示速率输入，不内置通用吸水系数（如 `0.6`）、不用 `9.3%`、不写通用晾干倒计时、不含随机数。
  - 未配置显式 `moistureConfig` 且未使用衣柜动作时，旧场景行为完全不变。
- `body_state` 最小提示（[tools.js](../tools.js)）：仅在穿着衣物或皮肤表面存在明确非零水分时，给出部位（如上背、胸口）与水源（汗湿 vs 冲洗清水湿意）的简短零数字中文定性描述；详细清单与分区克数按需从 `GET /state`、`gateway.getState()` 或 `summarizeWardrobe()` 读取。

## 2. Raccuglia 2018 独立对照与未辨识数据
- 证据笔记：[organs/body-inputs/references/notes/raccuglia-2018.md](../organs/body-inputs/references/notes/raccuglia-2018.md)（已登记 `SRC-RACCUGLIA-2018` 至 [source-index.csv](../organs/human-organs/references/source-index.csv)）。
- 回放对照脚本：[tools/verify-raccuglia-2018-clothing.mjs](../tools/verify-raccuglia-2018-clothing.mjs)（运行 `node tools/verify-raccuglia-2018-clothing.mjs`）；全身失汗偏低逐轮排查诊断见 [tools/diagnose-sweat-deficit.mjs](../tools/diagnose-sweat-deficit.mjs) 与 [全身失汗偏低排查报告](2026-12-09-whole-body-sweat-deficit-diagnosis.md)。
  - 严格区分分母：全身失汗对照目标 `586 g/m²` 为体表面积（BSA），样衣留汗对照目标 `126 ± 57 g/m²`（棉 `n=8`）与 `51.4 ± 27.5 g/m²`（涤 `n=4`）为布面积。
  - 回放使用中性显式 `design` 输入，报告模拟值、独立目标值、偏差、全链汗水守恒误差以及未辨识项（`1.5 m/s` 风速对流、纤维毛细导湿与衣面蒸发阻力、展开布面积、70% VO2max 出汗驱动上限、微气候气隙接触转移），绝不将实测目标灌入模型输出。

## 3. 尚未实现边界
- 体味与气味模型（当前仅保留 `odor: null` 未知字段）。
- 通用衣面干燥动力学、纤维导湿/透气阻力标定、风速对流与混纺插值。
- 咖啡因/睡眠效应、乳糖参数改动、新增宿主工具或 Web UI 界面。
