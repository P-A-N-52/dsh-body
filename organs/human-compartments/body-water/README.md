# 体液隔室（bodyFluid）：体液水、钠钾池与分室读数代理

**功能标签：** 体液隔室（不是解剖器官）。

`bodyFluid` 是一个工程隔室，不是解剖器官，因此放在 `organs/human-compartments/body-water/`。它维护“已吸收、尚未离开体液”的水量与可交换钠、钾池，并在同一轮按轮初池与水写出血浆渗透压、血浆钠/钾、细胞外/细胞内水与血浆容量代理读数；同一轮向膀胱转出肾脏请求的尿量与尿钠/尿钾、向肺转出运动相关呼吸失水（不带电解质）、向皮肤转出实际汗液与实际汗钠/汗钾；女性变体另向子宫转出月经失水与经液电解质、向乳腺转出乳汁水与乳汁电解质。小肠吸收水与结肠残渣水回收都经 `transferIn` 进入体液。钠摄入由本部位消费合法 `eat` / `drink` 的 `recordedNutrition.fields.sodiumMg`，钾按固定日维持量折算；各出口的钠钾损失同轮从池中扣减。下丘脑 ADH 与口渴脚本优先读本部位的血浆渗透压与血浆容量代理（旧清单无这些字段时仍走各自旧回退分支），`blood` 与 `heart` 读血浆容量，`kidney` 读 ECF 水与血浆钠，`adrenal` 读血浆钾。

结算逻辑在共享核心 `water-core.ts`，功能装配在 `water-module.ts`（`waterFeatureCatalog` 声明 `base`、`female`、`fluidInjection` 三个功能，按 `priority` 确定性合并，与书写顺序无关）。正常入口 `water.ts` 默认装配“肾 → 肺 → 汗”三出口，女性兼容入口 `water.female.ts` 默认追加 `uterus.bleedingMl` 第四出口与 `mammaryGlands.milkMl` 第五出口，注射兼容入口 `water.injection.ts` 默认在基础三出口上启用 `fluidInjection`。所有入口均导出 `createModule({ features })` 与原有静态契约；在清单对象条目中使用 `{ "path": ".../body-water/water.ts", "features": ["female", "fluidInjection"] }` 即可组合女性+注射。同一清单不能同时加载多个 `bodyFluid` 入口；所有组合复用同一份 `water.parameters.json`（16 项参数），不新增参数文件。基础功能声明 `actionTypes: ["eat", "drink"]`，用于在心跳中读取这些动作的钠摄入字段；启用 `fluidInjection` 时另声明 `inject_fluid` 并挂载与 `glucose.glucoseMassG` 成对的 `actionContracts`。

`fluidInjection` 功能（及兼容入口 `water.injection.ts`）在本部位 `waterVolumeMl` 写回时加入 `inject_fluid` 的载液量，当轮出口仍按轮初余额分配。它通过 `actionContracts` 声明与 `glucose.glucoseMassG` 成对挂载，水账将本轮已结算的 `volumeMl` 合计为外源流入。血容量代理沿既有轮初读数更新。 [选配仿真注射](../../../docs/gateway-and-scripts.md#选配仿真注射)

实现状态：脚本、参数与定向测试已在 `organs/human-compartments/body-water/`；根清单当前为 49 个部位、44 份唯一参数文件；女性清单为 52 个部位、47 份唯一参数文件，并使用独立 `statePath`；男性清单为 51 个部位、46 份唯一参数文件。`organs/` 下共 58 份参数文件（含 3 份仅供 DI 变体使用的参数文件），另有 `lib/sexual-release.parameters.json` 1 份，主仓全库（不含 `experiments/`）共 59 份；共享参数文件只计一次。`water.female.ts` 复用 `water.parameters.json`，本切片把 `water.parameters.json` 从 2 项参数扩到 16 项（全部 `design`、`source: null`），不新增文件。既有 M3 水链与 M19 验收记录保持原口径，本切片新增的钠钾池、分室读数、RAAS/ANP/醛固酮上游与出口电解质浓度是后续设计增量，不重写旧验收，也没有独立人体数据或临床验证。

**清单依赖（transfer 配对校验）。** 正常入口的 `waterVolumeMl` 同时声明 `transferIn: ["smallIntestine.waterVolumeMl", "colon.reclaimedWaterMl"]` 与 `transferOut: ["bladder.volumeMl", "lungs.respiratoryWaterLossMl", "skin.sweatVolumeMl"]`；女性变体在 `transferOut` 末位再加 `uterus.bleedingMl` 与 `mammaryGlands.milkMl`。所以自定义清单加载正常 `bodyFluid` 时必须同时加载 `smallIntestine`、`colon`、`bladder`、`lungs` 与 `skin`；加载女性变体还必须加载 `uterus` 与 `mammaryGlands`，否则启动报 `transferOut target "uterus.bleedingMl" is not declared` 或 `transferOut target "mammaryGlands.milkMl" is not declared`。女性清单的硬 transfer 闭包是在根清单 15 部位之上再加 `uterus` 与 `mammaryGlands`，共 17 部位；`ovaries` 只是子宫的普通轮初读取，不在配对校验内。以下闭包描述按根清单的正常入口：`smallIntestine` 还接收胃水链入口 `stomach/hydration.ts` 的水，向 `colon.residueWaterMl` 转出残渣，并向 `glucose.glucoseMassG` 转出碳水；`glucose` 又向 `kidneyGlucose.excretedGlucoseG` 转出肾糖，并向 `muscleGlucose.uptakeG` 转出肌摄糖。因此完整硬 transfer 闭包是 `hydration.ts`（胃）、`smallIntestine`、`colon`、`bodyFluid`、`bladder`、`glucose`、`liver`、`kidneyGluconeogenesis`、`kidneyGlucose`、`muscleGlucose`、`muscleHead`、`muscleTrunk`、`muscleLimbs`、`skin`、`lungs` 十五个部位，缺任一个都会在 `createFieldRegistry` 启动校验时报字段配对错误；旧入口 `motility.ts` 不声明这些 transfer，不能替代水链胃入口。反过来，加载 `smallIntestine` 也必须带齐上述目标与来源。女性清单另用 `glucose.female.ts`，其 `glucoseMassG.transferOut` 末位多一个 `mammaryGlands.lactoseG`，因此乳腺也在这个闭包内。`physicalActivity` 只是 `skin`、`lungs` 与 `muscleGlucose` 的普通轮初读取，不是 transfer 配对依赖；根清单包含它以提供 `exercise` 能力。`kidney`、`hypothalamusAdh`、`hypothalamusThirst`、`pituitary` 与 `interoception` 之间以及 `blood`、`heart`、`adrenal` 读取 `bodyFluid` 时都只有普通 `io.read`，没有 transfer 字段对，所以不在配对校验内；缺这些部位时启动不报错，相关脚本按各自的缺失默认值（或旧回退分支）处理。`esophagus` 不声明 transfer，也不在闭包内。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "bodyFluid.referenceVolumeMl": 32000 } }
```

### water.parameters.json

参数文件：[`water.parameters.json`](water.parameters.json)。入口及清单：[`water.ts`](water.ts)（[默认](../../../body-modules.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）；[`water.female.ts`](water.female.ts)（[女性](../../../body-modules.female.json)）。读取脚本：[`water-core.ts`](water-core.ts)。

普通与女性的入口使用同一 core 和同一份参数；女性清单追加月经与乳汁水出口。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `bodyFluid.referenceVolumeMl` | `30000` | `mL` | `design` | `weightKg / 75` | — |
| `bodyFluid.deficitScaleMl` | `500` | `mL` | `design` | `weightKg / 75` | — |
| `bodyFluid.referenceEcfWaterMl` | `10000` | `mL` | `design` | `weightKg / 75` | — |
| `bodyFluid.referenceIcfWaterMl` | `20000` | `mL` | `design` | `weightKg / 75` | — |
| `bodyFluid.referencePlasmaSodiumMmolL` | `140` | `mmol/L` | `design` | 无 | — |
| `bodyFluid.referencePlasmaPotassiumMmolL` | `4` | `mmol/L` | `design` | 无 | — |
| `bodyFluid.referencePlasmaOsmolalityMOsmKg` | `285` | `mOsm/kg` | `design` | 无 | — |
| `bodyFluid.referenceSodiumPoolMmol` | `1400` | `mmol` | `design` | `weightKg / 75` | — |
| `bodyFluid.referencePotassiumPoolMmol` | `3000` | `mmol` | `design` | `weightKg / 75` | — |
| `bodyFluid.ecfOsmolesPerSodiumMmol` | `1.9` | `1` | `design` | 无 | — |
| `bodyFluid.nonSodiumEcfOsmolesMmol` | `190` | `mmol` | `design` | 无 | — |
| `bodyFluid.icfOsmolesPerPotassiumMmol` | `1.9` | `1` | `design` | 无 | — |
| `bodyFluid.potassiumApparentVolumeCoefficient` | `37` | `1` | `design` | 无 | — |
| `bodyFluid.plasmaFractionOfEcf` | `0.25` | `1` | `design` | 无 | — |
| `bodyFluid.sodiumMgPerMmol` | `22.99` | `mg/mmol` | `design` | 无 | — |
| `bodyFluid.potassiumMaintenanceIntakeMmolPerDay` | `67.5` | `mmol/day` | `design` | `weightKg / 75` | — |

<!-- organ-parameters:end -->

## 1. 脚本与部位

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `water.ts`（正常入口，三出口） | `bodyFluid` | 22 个字段（见 §2）：水账、钠钾池、6 个分室读数、摄入/计数与四路实际电解质损失 | 自己的轮初状态 `bodyFluid`；轮初 `kidney.urineProductionRequestMl`、`urineSodiumRequestMmol`、`urinePotassiumRequestMmol`；轮初 `lungs.respiratoryWaterLossRequestMl`；轮初 `skin.sweatRequestMl`、`sweatSodiumMmolPerL`、`sweatPotassiumMmolPerL`；本轮 `eat`/`drink` 动作的 `recordedNutrition.fields.sodiumMg`；`io.dt` | `water.parameters.json` |
| `water.female.ts`（女性变体，五出口） | `bodyFluid` | 同上（含 `bleeding*`、`milk*` 损失字段） | 同上，另读轮初 `uterus.bleedingRequestMl`、`bleedingSodiumMmolPerL`、`bleedingPotassiumMmolPerL` 与 `mammaryGlands.milkRequestMl`、`milkSodiumMmolPerL`、`milkPotassiumMmolPerL` | `water.parameters.json`（复用） |

`water-core.ts` 不是入口，不导出 `id` / `fields` / `heartbeat`；它只提供 `createBodyWater(outlets)`，由两个入口分别给出出口列表。参数文件与脚本同目录，模块在 import 时经 `lib/parameters.js` 只读加载；参数是证据默认值，不做运行中热切换。

`exercise` 由 [`physicalActivity`](../../human-organs/skeletal-muscle/README.md) 接收；皮肤出汗请求由 [`skin`](../../human-organs/skin/README.md) 计算，运动相关呼吸失水请求由 [`lungs`](../../human-organs/lungs/README.md) 计算，月经失水请求由 [`uterus`](../../human-organs/uterus/README.md) 计算，乳汁水请求由 [`mammaryGlands`](../../human-organs/mammary-glands/README.md) 计算；尿、肺失水、汗液、月经失水与乳汁水的转移都由本脚本发起。`bodyFluid` 声明 `eat` / `drink` 仅用于读取记录营养的钠摄入字段，饮水的水量仍由 `stomach/hydration.ts` → `smallIntestine` 水链经 transfer 进入体液，不由本脚本直接加进 `waterVolumeMl`；本部位不产出通知或行为。

## 2. 字段与单位

| 字段 | 单位 | 类别 | 含义 |
| --- | --- | --- | --- |
| `waterVolumeMl` | `mL` | 状态 | 体液水总量；`transferIn` 来自 `smallIntestine.waterVolumeMl` 与 `colon.reclaimedWaterMl`，正常入口 `transferOut` 到 `bladder.volumeMl`、`lungs.respiratoryWaterLossMl` 与 `skin.sweatVolumeMl`，女性变体再加 `uterus.bleedingMl` 与 `mammaryGlands.milkMl` |
| `waterDeficit` | `1` | 状态 | 相对参考量的归一化亏缺代理，范围 −1…1；正为低于参考量，负为高于参考量；旧口径与公式不变 |
| `sodiumPoolMmol` | `mmol` | 状态（轮末） | 可交换、具渗透活性的钠池；轮末 = 轮初池 − 本轮实际钠损失 + 本轮钠摄入 |
| `potassiumPoolMmol` | `mmol` | 状态（轮末） | 可交换钾池；轮末 = 轮初池 − 本轮实际钾损失 + 本轮固定钾维持摄入 |
| `ecfWaterMl` | `mL` | 轮初读数 | 按轮初水与钠钾池推导的细胞外液水代理；一轮滞后于同轮转移/摄入 |
| `icfWaterMl` | `mL` | 轮初读数 | 细胞内液水代理；同上 |
| `plasmaSodiumMmolL` | `mmol/L` | 轮初读数 | 血浆钠浓度代理 = `sodiumPoolMmol / (ecfWaterMl / 1000)`；零水量等退化时取参考浓度 |
| `plasmaPotassiumMmolL` | `mmol/L` | 轮初读数 | 血浆钾浓度代理，以 `potassiumApparentVolumeCoefficient × icfWaterL` 归一化到参考点；退化时取参考浓度 |
| `plasmaOsmolalityMOsmKg` | `mOsm/kg` | 轮初读数 | 血浆渗透压代理 = `(E + I) / (waterVolumeMl / 1000)`；零水量/零溶质时取参考渗透压 |
| `plasmaVolumeMl` | `mL` | 轮初读数 | 血浆容量代理 = `plasmaFractionOfEcf × ecfWaterMl`；退化时为 0 |
| `sodiumIntakeMmol` | `mmol` | 本轮通量 | 本轮 `eat`/`drink` 已知与估计钠摄入合计（mg ÷ `sodiumMgPerMmol`） |
| `estimatedSodiumIntakeMmol` | `mmol` | 本轮通量 | 其中来自估计值（`estimated`）的钠摄入子集 |
| `unaccountedSodiumIntakeCount` | `1` | 本轮通量 | 本轮钠摄入状态为 `unknown`（含缺失/非法）的合法摄入动作计数；不冒充 0 |
| `potassiumIntakeMmol` | `mmol` | 本轮通量 | 本轮固定钾维持摄入 = `potassiumMaintenanceIntakeMmolPerDay × dtMin / 1440` |
| `urineSodiumMmol` | `mmol` | 本轮通量 | 本轮尿路实际钠损失（受可用钠池截断；请求未支付部分不计） |
| `urinePotassiumMmol` | `mmol` | 本轮通量 | 本轮尿路实际钾损失（同上） |
| `sweatSodiumMmol` | `mmol` | 本轮通量 | 本轮实际汗液钠损失 = 实际汗量 × `skin.sweatSodiumMmolPerL` 折算，受可用钠池截断 |
| `sweatPotassiumMmol` | `mmol` | 本轮通量 | 本轮实际汗液钾损失（同上） |
| `bleedingSodiumMmol` | `mmol` | 本轮通量 | 女性变体本轮经液实际钠损失，按 `uterus.bleedingSodiumMmolPerL` 折算；默认 `null`→0 即水-only |
| `bleedingPotassiumMmol` | `mmol` | 本轮通量 | 女性变体本轮经液实际钾损失；默认 `null`→0 |
| `milkSodiumMmol` | `mmol` | 本轮通量 | 女性变体本轮乳汁实际钠损失，按 `mammaryGlands.milkSodiumMmolPerL` 折算；排乳不二次扣 |
| `milkPotassiumMmol` | `mmol` | 本轮通量 | 女性变体本轮乳汁实际钾损失，按 `mammaryGlands.milkPotassiumMmolPerL` 折算；排乳不二次扣 |

`waterVolumeMl` 是工程体液水隔室，不是血浆容量、细胞外液、总体水或体重比例。`colon.reclaimedWaterMl` 是结肠残渣水回流的内部暂存字段，提交后为 0，不是外部摄入或支出。`skin.sweatVolumeMl` 是离开体液、经皮肤到外部环境的实际汗液通量；`lungs.respiratoryWaterLossMl` 是离开体液、经呼吸到外部环境的运动相关失水通量，不是总呼吸失水、肺内水量或通气量；`uterus.bleedingMl` 是离开体液、经子宫到外部环境的月经失水通量；`mammaryGlands.milkMl` 是离开体液、经乳腺到外部环境的乳汁水通量。`bodyFluid` 不读这些实际通量字段，只通过 transfer 写入。`ecfWaterMl`、`icfWaterMl`、`plasmaSodiumMmolL`、`plasmaPotassiumMmolL`、`plasmaOsmolalityMOsmKg`、`plasmaVolumeMl` 是工程分室/浓度/容量读数代理，不是实测渗透压、血浆容量、Edelman 方程或临床分级；`waterDeficit` 仍只是归一化水量亏缺代理，不是血浆渗透压、血容量、口渴评分或尿意评分。

时间原点：`waterVolumeMl`、`waterDeficit`、`sodiumPoolMmol`、`potassiumPoolMmol` 是轮末状态（`waterVolumeMl` 写回转出前基准，Gateway 在 transfer 阶段再扣除各出口并加入同轮转入）；6 个分室/浓度/容量读数按轮初水和轮初池计算后写入，因此对同轮摄入、损失与转移有一轮滞后；摄入、计数与四路电解质损失字段是本轮结算通量，每轮从 0 重算。初值：`waterVolumeMl = referenceVolumeMl`（75 kg 基准 30000 mL）、`waterDeficit = 0`、`sodiumPoolMmol = 1400`、`potassiumPoolMmol = 3000`、`ecfWaterMl = 10000`、`icfWaterMl = 20000`、`plasmaSodiumMmolL = 140`、`plasmaPotassiumMmolL = 4.0`、`plasmaOsmolalityMOsmKg = 285`、`plasmaVolumeMl = plasmaFractionOfEcf × 10000 = 2500`，其余字段为 0。

## 3. 方程与参数

设轮初水 `W_start` 与轮初钠钾池 `Na_start`、`K_start`（各自缺失或非有限时取初值并钳到非负），`dtMin = dt / 60`。水、钠、钾在同一个 `write` 中原子提交；6 个读数只由轮初值推导，不假装含同轮肠流入或转出。

### 3.1 摄入通量

```text
对 io.actions 中每个 parseIntake(action, dt) !== null 的 eat/drink：
  recorded = readRecordedNutrition(action) ?? buildRecordedNutritionFromIntake(action, { source: 'direct' })
  sodium = recorded.fields.sodiumMg
  known     → sodiumIntakeMmol += sodium.value / sodiumMgPerMmol
  estimated → sodiumIntakeMmol += sodium.value / sodiumMgPerMmol；estimatedSodiumIntakeMmol 同步 +=
  unknown/缺失/非法 → unaccountedSodiumIntakeCount += 1（不计 0 冒充）
potassiumIntakeMmol = potassiumMaintenanceIntakeMmolPerDay × dtMin / 1440
```

钠摄入不读顶层 `action.sodiumMg`，不建胃肠钠吸收动力学（钠直接进入可交换池）；`durationMin > 0` 的整餐按 `parseIntake` 规则只在生效轮计一次。钾不随餐耦合，只按固定日维持量按 `dt` 折算。

### 3.2 出口水量分配

正常入口 `water.ts`（肾 → 肺 → 汗）与女性变体 `water.female.ts`（再追加子宫 → 乳腺）共用同一分配规则；顺序是 `policy`，不是人体排泄优先级证据：

```text
remaining = W_start
对每个出口 i（正常入口肾、肺、汗；女性变体再子宫、乳腺）：
  R_i = max(0, 上游请求字段)          # 缺失/非数值/非有限按 0
  U_i = min(R_i, remaining)
  remaining = max(0, remaining − U_i)
waterDeficit = clamp((referenceVolumeMl − W_start) / deficitScaleMl, −1, 1)
write.waterVolumeMl = W_start
按同一顺序 transfer bodyFluid.waterVolumeMl → 目标字段：U_i
```

各路合计不超过 `W_start`，各路分别钳位不会重复支付。肺请求只表示上一轮快照计算的**运动相关**呼吸失水，不是总呼吸失水；子宫请求不是瞬时经血流率；乳腺请求不是实测泌乳率。女性变体的月经失水排在汗之后、乳汁水排在月经之后，只使用前序出口后的轮初余量。`write.waterVolumeMl = W_start` 是转出前基准；Gateway 再扣各路 transfer，小肠同轮新流入在 transfer 阶段才加入体液，不能支付本轮出口。

### 3.3 出口电解质损失

每路出口按同一顺序读取钠/钾来源并扣减轮初可用池；电解质不足只截断该路电解质损失，不回头改水量转移：

```text
请求型（request，肾尿路）：
  intended = R_i > 0 ? requestMmol × (U_i / R_i) : 0
浓度型（concentration，汗/经液/乳汁）：
  intended = U_i × concentrationMmolPerL / 1000
无（none，肺）：
  intended = 0
actual = min(intended, 可用池)；可用池 = max(0, 可用池 − actual)
写入对应 loss 字段（urine/sweat/bleeding/milk 的 Sodium/PotassiumMmol）
```

来源与字段：肾尿路用请求型 `kidney.urineSodiumRequestMmol` / `kidney.urinePotassiumRequestMmol`（按实际支付水量比例折算，实际尿量被轮初水截断时按比例少扣）；肺为 `none`，只失水不带电解质；皮肤汗液用浓度 `skin.sweatSodiumMmolPerL` / `skin.sweatPotassiumMmolPerL`；女性变体经液用 `uterus.bleedingSodiumMmolPerL` / `uterus.bleedingPotassiumMmolPerL`（默认 `null` 解析为 0，即水-only）；乳汁用 `mammaryGlands.milkSodiumMmolPerL` / `mammaryGlands.milkPotassiumMmolPerL`。直接调用本模块时，上游部位或字段缺失、非数值、非有限或负数按 0 处理；`milkMl` 由 `mammaryGlands` 的入池请求转入，排乳 `ejectedMilkMl` 不再二次扣电解质。

### 3.4 分室读数与守恒

```text
E = ecfOsmolesPerSodiumMmol × Na_start + nonSodiumEcfOsmolesMmol
I = icfOsmolesPerPotassiumMmol × K_start
total = E + I
若 W_start > 0 且 total > 0：
  ecfWaterMl = W_start × E / total
  icfWaterMl = W_start × I / total
  plasmaSodiumMmolL = ecfWaterMl > 0 ? Na_start / (ecfWaterMl / 1000) : referencePlasmaSodiumMmolL
  plasmaOsmolalityMOsmKg = total / (W_start / 1000)
  apparentVolumeL = potassiumApparentVolumeCoefficient × icfWaterMl / 1000
  referenceApparentVolumeL = potassiumApparentVolumeCoefficient × referenceIcfWaterMl / 1000
  plasmaPotassiumMmolL = referencePlasmaPotassiumMmolL × (K_start / referencePotassiumPoolMmol)
                         × (referenceApparentVolumeL / apparentVolumeL)
  plasmaVolumeMl = plasmaFractionOfEcf × ecfWaterMl
否则安全回退：ecfWaterMl = icfWaterMl = plasmaVolumeMl = 0，
  plasmaSodiumMmolL / plasmaPotassiumMmolL / plasmaOsmolalityMOsmKg 取参考值

sodiumPoolMmol = max(0, Na_start − Σ actualNa) + sodiumIntakeMmol
potassiumPoolMmol = max(0, K_start − Σ actualK) + potassiumIntakeMmol
```

由于每项 `actual` 已按可用池截断，`max(0, ...)` 只是数值保护；两本电解质账恒为：

```text
初始钠池 + 累计钠摄入 − 累计实际钠损失（尿 + 汗 + 经血 + 乳汁）= 当前钠池
初始钾池 + 累计钾摄入 − 累计实际钾损失（尿 + 汗 + 经血 + 乳汁）= 当前钾池
```

容差均为 `1e-6 mmol`；累计实际损失只累加各出口当年写入的 `*SodiumMmol` / `*PotassiumMmol` 字段，请求字段与未支付的请求不进入账本。既有水账不变：

```text
胃水 + 队列水 + 小肠水 + 结肠残渣水 + (体液水 − 初始体液水)
+ 膀胱尿 + 累计 voidedMl + 累计 lungs.respiratoryWaterLossMl
+ 累计 skin.sweatVolumeMl
+ 累计 uterus.bleedingMl
+ 累计 mammaryGlands.milkMl
= 累计饮水
```

最后两项只在加载 `water.female.ts` 时存在；根清单没有子宫与乳腺，水账保持原恒等式。结肠回收水（`colon.reclaimedWaterMl → bodyFluid.waterVolumeMl`）是残渣水池到体液的内部回流，不是新的外部支出或第二次摄入。`*RequestMl` 不进入水账，只有实际转移量逐轮累加。逐轮核对容差为 `1e-6 mL`。

### 3.5 旧水量档的初始化与回退

新身体首轮 `W_start === referenceVolumeMl`，池与分室读数取参考初值。旧存档或旧直接调用 stub 只带 `waterVolumeMl` / `waterDeficit` 时，若 `W_start !== referenceVolumeMl` 且 8 个分室/池字段（`sodiumPoolMmol`、`potassiumPoolMmol`、`ecfWaterMl`、`icfWaterMl`、`plasmaSodiumMmolL`、`plasmaPotassiumMmolL`、`plasmaOsmolalityMOsmKg`、`plasmaVolumeMl`）全部缺失或都恰等于各自参考初值签名，则按

```text
scale = W_start / referenceVolumeMl
Na_start = referenceSodiumPoolMmol × scale
K_start = referencePotassiumPoolMmol × scale
```

再按 §3.4 推导分室与读数（约得到 140 mmol/L / 4.0 mmol/L / 285 mOsm/kg 的一致浓度初态）。该检测不读 `waterDeficit`，不反推历史钠钾摄入或损失；新身体首轮同值无副作用，之后钾维持摄入改变池值不再触发；已存非参考池/分室值不改写。

16 项参数全部为 `design`、`source: null`，默认值（75 kg 基准）：`referenceVolumeMl = 30000`、`deficitScaleMl = 500`、`referenceEcfWaterMl = 10000`、`referenceIcfWaterMl = 20000`、`referencePlasmaSodiumMmolL = 140`、`referencePlasmaPotassiumMmolL = 4.0`、`referencePlasmaOsmolalityMOsmKg = 285`、`referenceSodiumPoolMmol = 1400`、`referencePotassiumPoolMmol = 3000`、`ecfOsmolesPerSodiumMmol = 1.9`、`nonSodiumEcfOsmolesMmol = 190`、`icfOsmolesPerPotassiumMmol = 1.9`、`potassiumApparentVolumeCoefficient = 37.0`、`plasmaFractionOfEcf = 0.25`、`sodiumMgPerMmol = 22.99`、`potassiumMaintenanceIntakeMmolPerDay = 67.5`；哪些随体重缩放、单位与建议 `range` 见文首自动生成的参数目录或 `water.parameters.json`。这些值都是工程代理，不是 Edelman 物理参数、实测总体水/分室水或临床阈值。

## 4. 读写边界

- 每个入口在自己的清单里是 `bodyFluid` 的唯一写者，只读自己的轮初状态、`kidney` 的请求字段、轮初 `lungs.respiratoryWaterLossRequestMl`、轮初 `skin.sweatRequestMl` 与两个汗浓度字段；女性变体另读轮初 `uterus.bleedingRequestMl`、两个经液浓度字段、`mammaryGlands.milkRequestMl` 与两个乳汁浓度字段，并读取本轮 `io.actions` 中合法 `eat`/`drink` 的 `recordedNutrition.fields.sodiumMg`。
- 每轮 `write` 交回完整 22 字段下一状态（包括全部通量字段重置），再分别向膀胱、肺和皮肤（女性变体再加子宫与乳腺）请求 `transfer`；即使某路请求为 0 也发 transfer，Gateway 以 write → transfer 的顺序结算。
- 不写 `smallIntestine`、`colon`、`bladder`、`lungs`、`skin`、`uterus`、`mammaryGlands`、`kidney` 或下丘脑部位；也不读胃或肠的原始状态。实际肺失水只由 transfer 进入 `lungs.respiratoryWaterLossMl`，实际汗液只由 transfer 进入 `skin.sweatVolumeMl`，实际月经失水只由 transfer 进入 `uterus.bleedingMl`，实际乳汁水只由 transfer 进入 `mammaryGlands.milkMl`；本脚本不直接写这四个字段，也不改写任一上游请求字段或汗/经液/乳汁浓度字段。结肠回收水由结肠脚本作为源字段唯一写者发 transfer，本脚本只接收。
- 电解质池只在 `bodyFluid` 内扣减：出口部位只提供请求或浓度读数，不写 `bodyFluid` 的钠钾池或损失字段；`kidney`、`adrenal`、`heart`、`blood`、下丘脑等只读本部位读数，各自拥有自己的状态。不建器官间“转移账本”之外的额外账本；`waterDeficit` 保持旧消费者口径，新下游按字段是否存在选择双驱动或旧回退。

## 5. 时序、旧档与无活动轨迹

活动、请求和体液转移各隔一轮：一次 `exercise` 在第 1 轮提交活动状态，`skin` 与 `lungs` 第 2 轮按轮初活动分别写出汗和运动相关呼吸失水请求，`bodyFluid` 第 3 轮才按这两个请求转出实际汗液与肺失水。活动结束后皮肤和肺下一轮请求归 0，体液再下一轮停止转移；轮次示例见 [`skin` README](../../human-organs/skin/README.md) 与 [`lungs` README](../../human-organs/lungs/README.md)。

钠摄入时序与水量分开：`eat` / `drink` 动作所属轮次的心跳直接结算 `recordedNutrition.fields.sodiumMg` 并入池（无胃肠吸收延迟），而同一餐的水要经胃排空、小肠吸收后才由 `smallIntestine` transfer 进入体液；这是 `design` 的简化，不表示钠与水的吸收在时间上同步。`durationMin > 0` 的整餐由 `parseIntake` 规则只在生效轮计一次。肾脏、肾上腺、心脏每轮按轮初读数写下一轮请求/相对水平，`bodyFluid` 下一轮轮初读取并使用。

月经失水同理再隔两轮：`ovaries` 在第 N 轮写周期日与激素，`uterus` 第 N+1 轮按轮初卵巢值写 `bleedingRequestMl`（以及经液浓度字段），`bodyFluid` 女性变体第 N+2 轮才按该请求把水转入 `uterus.bleedingMl` 并同轮扣经液电解质（若浓度非 0）。经期结束后子宫下一轮请求归 0，体液再下一轮停止转移。

乳汁水同理：`pituitary` 在第 N 轮写 `prolactinNgMl`，`mammaryGlands` 第 N+1 轮按轮初催乳素浓度、`lactating` / `galactorrhea` 与局部充盈抑制写 `milkRequestMl`（并写乳汁钠钾浓度），`bodyFluid` 女性变体第 N+2 轮才按该请求把水转入 `mammaryGlands.milkMl` 并同轮从池中扣乳汁钠钾。`lactating = true` 时按 PRL 许可因子与 `1 − DF²` 写规整产奶请求；尚未进入规整泌乳但 `galactorrhea = true` 且 `DF < 0.05` 时写少量溢乳请求；两者都为 false 或 NSFW 关闭时请求为 0。到账乳汁下一轮并入 `storedMilkMl`，排乳 `ejectedMilkMl` 不重复扣水或电解质。

- **旧档参数：** v2 存档顶层的个体覆盖或 v3 存档冻结的 `parameterFiles` 里若 `bodyFluid.deficitScaleMl` 为 0、负数或非数值，恢复会在导入模块时失败并保留原存档，不会带着异常分母继续跑。
- **旧档：** 启动时缺失的 `physicalActivity`、`skin`、`lungs`、`colon` 等部位按各自 `initialState` 补基线；`bodyFluid` 旧档缺新字段时以本模块 `initialState` 补齐，并按 §3.5 对偏离参考量的旧水量做分室/池初始化，不反推历史钠钾摄入、历史损失、历史活动、历史出汗、历史呼吸失水、历史周期、历史经量或历史泌乳。既有 `bodyFluid` 水量不被重置。旧 `pituitary` 档缺新字段时由该模块按 `initialState` 补 `prolactinNgMl = 8`、`oxytocinPgMl = 2` 等基线值。
- **重启：** 保留体液水、钠钾池、分室读数与活动剩余时间/强度、皮肤请求/汗浓度/实际汗液、肺请求/实际失水，以及女性清单的周期日、内膜、上一轮子宫请求、乳腺请求/乳汁浓度/实际乳汁/胀奶；已发生的汗液、呼吸失水、月经失水、乳汁水与对应电解质损失已在体液中扣除，不会按历史轮数重复扣。各通量字段每轮重算，存档最后一轮的实际量不会被下一轮重复累计。
- **无活动：** 默认没有 `exercise` 时 `skin` 请求、`lungs` 请求和两路实际通量都是 0，`bodyFluid` 的肺与汗出口为 0；没有合法 `eat` / `drink` 时钠摄入为 0、`unaccountedSodiumIntakeCount` 为 0。钾维持摄入（默认 67.5 mmol/day，按体重和 dt 缩放）仍每轮进入池；第一轮请求为 0，之后肾尿、尿钠（默认 20 mmol/day 基线）与尿钾（默认 67.5 mmol/day 基线）请求按第 3 节与 `kidney` README 的因子结算。新双驱动下 ADH 与口渴由血浆渗透压/容量代理计算（参考初态 Posm 285 高于 ADH 渗透阈值 284.3，ADH 目标略高于 1），旧清单无新字段时回退到各自旧口径。
- **无子宫或非经期：** 根清单没有子宫，女性变体也不会被加载，月经出口不存在；女性清单在经期结束后子宫请求归 0，体液再下一轮停止转移，之后 `bleedingRequestMl` 与 `bleedingMl` 都为 0，水账对应项与经液电解质损失不再增加。子宫未加载而直接调用女性变体时，该路按 0 处理；完整女性清单缺 `uterus` 则在启动时因 transfer 配对失败。
- **无乳腺或默认非泌乳：** 根清单没有乳腺，女性变体也不会被加载，乳汁出口不存在；女性清单默认 `mammaryGlands.lactating: false`，乳腺每轮把 `milkRequestMl = 0`、`milkMl = 0`、`lactoseG = 0` 写回自身状态（不是跳过写入），稳态静息下 `pituitary.prolactinNgMl` 保持清醒昼夜基线约 `8 ng/mL`（`Veldhuis 1988` 谐波起伏），水账该路不增加。显式开启 `profile.lactating: true` 或多日诱导跨越阈值进入规整 `lactating` 后才按基线 `0.54 mL/min`（按体重缩放）与 `(1 − DF²)` 自抑制写请求。乳腺未加载而直接调用女性变体时，该路按 0 处理；完整女性清单缺 `mammaryGlands` 则在启动时因 transfer 配对失败。

## 6. 证据入口

- 脚本头部的块注释明确写“无直接证据”：`bodyFluid` 的 16 项参数全部为 `design`、`source: null`，位于 `water.parameters.json`。30 L、500 mL、分室参考水、钠钾参考池、渗透换算系数、血浆分数、钾表观容积系数与钾固定摄入都是工程假设，不是实测总体水、分室水、Edelman 物理常数、血浆容量、渗透压或摄入调查。
- 新分室读数与出口电解质的上游证据边界归各器官 README：`kidney` 的 RAAS/尿渗/尿钠钾代理（Graudal 2020、Bie 2018、de Wardener 2004、Sagnella 1990/1993、Andersen 1998、Birukov 2016、Bech 2017、Rakova 2017、Kitada 2017、Rasmussen 2003 等新登记方向笔记）、`adrenal` 的醛固酮相对水平（Rogacz 1987、Tsilosani 2022、Dreier 2020/2021、Ivashkin 2026）、`heart` 的 ANP 相对水平（Sagnella 等，见 `heart` README）、`brain` 的 ADH/口渴双驱动（Hughes 2018 阈值/斜率 `prior`、Cheuvront 2013 容量方向、Spinelli 1987 等新登记方向笔记）、`skin` 的汗液钠钾浓度（Kaptein 2016、Baker-Wolfe 2020、Kirby 1986、Allsopp 1998、Braconnier 2020）与 `mammaryGlands` 的乳汁钠钾浓度（MILQ 2025 1–6 月合并中位数 111 / 542 mg/L 换算为 4.83 / 13.86 mmol/L，见 `milq-2025` 笔记）。这些来源只支撑方向背景、阈值语义或常数换算，不支撑本处增益、时间常数、参考池、血浆分数或任何个体剂量反应；全部模型参数仍为 `design`，没有新的 `validated` 项。
- 皮肤出汗的其他参数全部为 `design`、`source: null`，位于 `skin/sweat.parameters.json`；详见 [`skin` README](../../human-organs/skin/README.md)。它们不是人体出汗测量、METs、热量或最大出汗率。
- 肺失水参数 `lungs.respiratoryWaterLoss.exerciseReferenceRateMlPerMin = 0.3 mL/min` 为 `design`、`source: null`，位于 `lungs/respiratory-water-loss.parameters.json`；只表示运动相关呼吸失水的临时工程速率，不是实测呼吸失水率或总呼吸失水。详见 [`lungs` README](../../human-organs/lungs/README.md)。
- 月经失水的证据边界归 [`uterus` README](../../human-organs/uterus/README.md)：`mensesDays = 4.0` 是 Bull 2019 的自报出血天数（`prior`；队列为 Natural Cycles 用户、厂商资助、仅排卵周期），`flowMlPerCycle = 30 mL` 参考 Hallberg 1966 总体中位数量级调整（仍属单口径水账 `design`），其余参数为 `design`、`source: null`；新增 `bleedingSodiumMmolPerL` / `bleedingPotassiumMmolPerL` 为 `unset`（`null`），默认经液只扣水，无直接人体证据。
- 乳汁水的证据边界归 [`mammaryGlands` README](../../human-organs/mammary-glands/README.md)：`basalMilkRateMlPerMin = 0.54 mL/min`、`storageCapacityMl = 360 mL` 与 `breastfeedPamr = 0.673` 对照 `SRC-KENT-2006`、`expressPamr = 0.75` 对照 `SRC-PRIME-2012`，其余引导/耐受参数与新增乳汁钠钾浓度（MILQ 2025 中位数换算，`design`）见该 README；本变体只按请求结算合成入池水量，默认 `lactating: false` 时请求为 0。
- 设计：[`docs/superpowers/specs/2026-11-22-water-balance-design.md`](../../../docs/superpowers/specs/2026-11-22-water-balance-design.md) §3.3；活动—出汗切片：[`2026-11-23-activity-sweat-design.md`](../../../docs/superpowers/specs/2026-11-23-activity-sweat-design.md) §5–§8；肺切片：[`2026-11-23-respiratory-water-loss-design.md`](../../../docs/superpowers/specs/2026-11-23-respiratory-water-loss-design.md)；女性变体与第四出口：[`2026-11-23-reproductive-cycle-design.md`](../../../docs/superpowers/specs/2026-11-23-reproductive-cycle-design.md)；第五出口：[`2026-11-24-mammary-glands-design.md`](../../../docs/superpowers/specs/2026-11-24-mammary-glands-design.md)。
- 共享登记簿：[`../../human-organs/references/source-index.csv`](../../human-organs/references/source-index.csv)（本部位参数不新增来源行；上游新登记的方向笔记行见该登记簿与各器官 README）。

**证据边界：** 30 L 与 500 mL 都没有人体来源，不能称为实测总体水、血浆容量、体重比例或渗透压阈值；参数文件里的 `range` 只是工程调参范围，不是人体百分位。新分室水、血浆钠钾/渗透压/血浆容量代理、钠钾参考池、系数与血浆分数同样是工程假设，不是 Edelman 方程、实测化验、真实 RAAS/ANP/醛固酮浓度或临床阈值；`0.3 mL/min` 同样没有人体来源，只覆盖运动相关呼吸失水的工程近似；汗/经液/乳汁电解质浓度分别只是设计读数（经液默认 `null` 即不扣电解质）。既有 M3/M19 验收记录只覆盖各自历史范围，本切片不重写它们；肺切片、生殖切片、钠钾/分室读数与 RAAS 代理均未做真实 DSH 会话、独立人体数据或临床验证，工程参数不能称为已测量或 `validated`。

## 7. 当前限制

- **不是临床渗透压/电解质模型**：分室与浓度只是由线性渗透量划分的工程代理，不是 Edelman 物理方程、实测血浆渗透压、真实电解质化验或临床分级；不建氯、碳酸氢盐、尿素、葡萄糖等单独溶质，不建胃肠钠吸收动力学、粪便电解质、肾小管分段、真实尿浓缩/稀释机制或自由水清除率；上游的尿渗、尿钠钾、RAAS/ANP/醛固酮与 ADH/口渴双驱动都只是相对水平/请求代理，不构成临床指标。
- **不是临床血容量/血压模型**：`plasmaVolumeMl = 0.25 × ecfWaterMl` 是比例代理；下游 `blood` 的血容量代理、`heart` 的 ANP 相对水平与 `kidney` 的请求因子只提供方向耦合，不建压力感受反射、Starling 组织间隙交换、血管收缩/舒张动力学、临床血压分级、心衰或长期非渗透性钠储存。
- **只建模显式运动出汗与运动相关呼吸失水**：不建静息呼吸失水、不感蒸发、通气量、潮气量、呼吸频率、血气或粪便干重；肺出口只失水不带电解质。汗液以 mL 与实际汗钠/汗钾损失表示，汗钠浓度随醛固酮相对水平的降低/升高等方向性代理调整，汗钾固定；不建汗腺离子通道、热习服、皮肤分区、皮肤温度、湿润度、蒸发残余、环境热应激或体温调节实测动力学。结肠残渣水与回收水只作为水量项进入水账，不建粪便成分、纤维发酵或菌群。
- **只建模月经失水与乳汁水的水量及可选钠钾浓度**：女性变体只把 `uterus.bleedingRequestMl` 与 `mammaryGlands.milkRequestMl` 当体积请求，并按 `bleedingSodium/PotassiumMmolPerL`（默认 `null`→0，水-only）与 `milkSodium/PotassiumMmolPerL` 扣电解质；不建经血其他成分、血块、组织液、血红蛋白/铁丢失、凝血、纤溶、前列腺素、子宫内膜厚度、痛经机制或大出血，也不建乳汁脂肪/蛋白/免疫成分、其他矿物质、乳糖合成机制、乳房解剖、婴儿吸吮或哺乳行为；请求不是瞬时经血流率或泌乳率。根清单不加载这两个出口，`water.ts` 的三出口语义不变。
- **不是运动生理模型**：不建 METs、热量/能量消耗、摄氧量、心率、血压、血气、肌糖原、乳酸、疲劳、睡眠、运动类型、姿势或个体差异；`intensity` 只是模型内相对强度。
- **不是总体水或个体化分室测量**：30 L 是 75 kg 基准的工程参考量（按 `profile.weightKg / 75` 缩放），不是实测总体水，也不随年龄、性别或体脂调整；10 L ECF / 20 L ICF 同理只是参考。
- **分室读数有一轮滞后且不建模快速交换**：读数由轮初水和轮初池推导，不区分细胞内外快速平衡动力学、血浆/间质 Starling 交换、肾脏球管平衡或渗透压调节反馈；退出安全回退时读数取参考值而非实测值。
- **未做真实 DSH 会话、独立人体出汗/呼吸失水/泌乳/钠钾平衡数据或临床验证**：模型内的出汗量、肺失水量、乳汁水量、钠钾池变化与 RAAS/ANP/醛固酮/ADH/口渴相对水平只是水账、守恒与时序核对，不是实测汗量、呼吸失水量、泌乳量、电解质平衡或激素浓度，也不能外推为运动、通气、体温、肾脏或哺乳模型。
