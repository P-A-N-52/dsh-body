# 乳房组织组成与乳腺泌乳

本目录有两个独立部位：`breastComposition` 记录组织形态，随根、男性和女性三份成人清单加载；`mammaryGlands` 计算泌乳与排乳，只随女性清单加载。设置前者不会启用后者或改变 `nsfw`。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "mammaryGlands.basalMilkRateMlPerMin": 0.55 } }
```

### composition.parameters.json

参数文件：[`composition.parameters.json`](composition.parameters.json)。入口及清单：[`composition.ts`](composition.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`composition.ts`](composition.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `breastComposition.bilateralTissueVolumeMl` | `null` | `mL` | `unset` | 无 | 组成读数直接输入；启动时要求 null 或正有限数，不随体重缩放。未设值，不是 0。 |
| `breastComposition.fibroglandularVolumePct` | `null` | `%` | `unset` | 无 | 组成读数直接输入；启动时要求 null 或 [0,100] 的百分数。未设值，不是 0。 |

### milk.parameters.json

参数文件：[`milk.parameters.json`](milk.parameters.json)。入口及清单：[`milk.ts`](milk.ts)（[女性](../../../body-modules.female.json)）。读取脚本：[`milk.ts`](milk.ts)。

女性清单加载；`nsfw: false`（Gateway 缺省）关闭泌乳产出。开启后仍看泌乳状态和动作，`profile.lactating` 可为新部位播种，不重置已保存状态。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `mammaryGlands.basalMilkRateMlPerMin` | `0.54` | `mL/min` | `prior` | 无 | — |
| `mammaryGlands.storageCapacityMl` | `360` | `mL` | `prior` | `weightKg / 75` | — |
| `mammaryGlands.lactoseGPerMl` | `0.074` | `g/mL` | `design` | 无 | — |
| `mammaryGlands.galactorrheaRateMlPerMin` | `0.012` | `mL/min` | `design` | 无 | — |
| `mammaryGlands.inductionPrlThresholdNgMl` | `45` | `ng/mL` | `design` | 无 | — |
| `mammaryGlands.galactorrheaThreshold` | `0.25` | `1` | `design` | 无 | — |
| `mammaryGlands.hormonalInductionPerDay` | `0.05` | `1/d` | `design` | 无 | — |
| `mammaryGlands.stimulatedInductionPerDay` | `0.055` | `1/d` | `design` | 无 | — |
| `mammaryGlands.involutionHalfTimeDays` | `7` | `d` | `design` | 无 | — |
| `mammaryGlands.breastfeedPamr` | `0.673` | `1` | `prior` | 无 | — |
| `mammaryGlands.expressPamr` | `0.75` | `1` | `prior` | 无 | — |
| `mammaryGlands.engorgementPamrPenaltyPer100Ml` | `0.14` | `1` | `design` | 无 | — |
| `mammaryGlands.letdownOxytocinThresholdPgMl` | `5` | `pg/mL` | `design` | 无 | — |
| `mammaryGlands.fullnessHalfTimeMin` | `15` | `min` | `design` | 无 | — |
| `mammaryGlands.milkSodiumMmolPerL` | `4.83` | `mmol/L` | `design` | 无 | — |
| `mammaryGlands.milkPotassiumMmolPerL` | `13.86` | `mmol/L` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 乳房组织组成

[脚本 `composition.ts`](composition.ts) 用双组分近似记录连续组成，不划分“脂肪型”或“腺体型”。在 [`composition.parameters.json`](composition.parameters.json) 中，两项输入都没有人群默认值：

| `body-state.json` 顶层 `parameters` 中的 ID | 单位和输入 | 基础值及状态 |
| --- | --- | --- |
| `breastComposition.bilateralTissueVolumeMl` | mL；双侧合计只含脂肪与纤维腺体组织，接受正有限数，不随体重缩放 | `null`（`unset`） |
| `breastComposition.fibroglandularVolumePct` | %；同一双侧组织体积中纤维腺体占比，接受闭区间 `[0,100]`，如 `20` 表示 20% | `null`（`unset`） |

可用同一时点、同一组织边界的既有资料，或直接指定虚构角色参数；不要求照片、影像或额外检查。不要输入胸围、罩杯、全身体脂、单侧百分数、二维面积占比或 BI-RADS 类别来代替。若已有左右两侧匹配口径的组织数据，先把同类体积相加，再用双侧纤维腺体积除以双侧总体积，不能平均两个百分数或把单侧擅自乘二。分母不含胸壁/胸肌、皮肤、储奶等双组分口径之外的内容。

`parts.breastComposition` 发布同名的两个输入以及 `fibroglandularVolumeMl = bilateralTissueVolumeMl × (fibroglandularVolumePct / 100)`、`fatVolumeMl = bilateralTissueVolumeMl − fibroglandularVolumeMl`。只填一项时仍显示已知输入，两个派生值均为 `null`；两项不填时四个值都为 `null`。显式 `null` 也是未知；非法数值拒绝启动，不会钳位。

停 Gateway，在完整存档顶层已有 `parameters` 中合并如下设定，随后重启；不要覆盖整份存档或手改 `snapshot`。显式值优先于文件默认和旧读数。正常启动立即刷新；若启动时仍保留在途批次，首个成功心跳刷新。

```json
{
  "parameters": {
    "breastComposition.bilateralTissueVolumeMl": 600,
    "breastComposition.fibroglandularVolumePct": 20
  }
}
```

[真实 Gateway 对照](../../../test/organs.breast-composition-gateway.test.mjs)中，同为 `600 mL`，填 `20%` 得纤维腺体 `120 mL`、脂肪 `480 mL`，填 `60%` 得 `360 mL`、`240 mL`；都是合成例，不是人体参考值。同样的已泌乳配置下（`nsfw: true` 或仅 `nsfwLactation: true`、`profile.lactating: true`），从启动到第 3 轮水、糖、奶量和储奶完全相同；第 2 轮已有实际乳汁水结算。该读数不是物质库存，不换算成脂肪质量、也不额外加到 [全身体成分](../../human-compartments/body-composition/README.md)。它不新增动作、主观感受或通知。

**数值与留存。** 当前数值可通过本机 `GET /state`、`gateway.getState()` 或脚本状态读取查看；定性宿主工具 `body_state` 不返回原始数值。提交过的数值也可能写入存档旁的 `logs/state-history.jsonl`，按现有滚动保留策略管理，可经本机 `GET /logs/state` 或 `gateway.getStateHistory()` 读取。将参数设为 `null` 或取消覆盖只影响之后的读数，不会追溯擦除历史。可使用虚构设定，分享日志前先检查其中是否含个人测量值。

**方法与证据边界。** [NCI《Dense Breasts》](https://www.cancer.gov/types/breast/breast-changes/dense-breasts) 的 “What are dense breasts?” 区分腺体、纤维结缔组织和脂肪：纤维腺体是前两者的合称，不是纯分泌腺上皮，也不预测产乳能力。 [Chan 等，Radiology 2011](https://pmc.ncbi.nlm.nih.gov/articles/PMC3219914/)（[DOI](https://doi.org/10.1148/radiol.11110506)，Methods 的组织分割与统计分析）在 30 名无症状亚洲女性的非增强 MRI 中用 `FV/BV × 100%`，这里只用于说明体积分数口径，不假定研究的组织分母与本模型一致，不外推至男性或哺乳期，也不作为默认值来源。两项参数 `source: null`；下文 `360 mL` 储奶容量不代表乳房组织体积。

## 乳腺泌乳（`mammaryGlands`）

`mammaryGlands` 实现双环路泌乳—排乳切片（动作 `express_milk` 与 `breastfeed`，受 `nsfwLactation`（未配置时回退旧版 `nsfw`）门控；`milk.ts` 自带门控元数据 `nsfwActionCategories = { nsfwLactation: ['express_milk', 'breastfeed'] }`，Gateway 装载后据此把两个动作聚合进 `nsfwLactation` 类别，见 [`docs/gateway-and-scripts.md`](../../../docs/gateway-and-scripts.md) 第 3 节）：
1. **非妊娠诱导状态机**：纯持续高催乳素（`pituitary.prolactinNgMl >= 45 ng/mL`）可在数天内跨越 `galactorrheaThreshold = 0.25` 出现微量溢乳（`galactorrhea: true`，无机械吸吮刺激时 `inductionProgress` 封顶 `0.35`，不可直接进入规整泌乳，`SRC-PAGEWILSON-2007`）；必须叠加多日规律排空/吸吮刺激方跨越 `1.0` 进入规整 `lactating`；同时支持身体存档顶层 `profile.lactating: true` 稳态启动（初始 `storedMilkMl = 120 mL`、`inductionProgress = 1`）。
2. **局部充盈度自抑制**：`DF = storedMilkMl / storageCapacityMl`（容量按体重缩放基准 `360 mL`，`SRC-KENT-2006` `prior`），产奶速率受 `1 − DF²` 强自抑制；不排空时高充盈自动刹停产奶并转化为 `fullnessMm`（半衰期 15 min）。
3. **催产素喷乳反射与单次水账**：水（`milkMl`）与乳糖（`lactoseG`）在**合成入储备池 `storedMilkMl`**时向 `bodyFluid` / `glucose` 结算一次；执行 `express_milk` / `breastfeed` 先把会话参数写入 `pendingEjections`，待轮初 `pituitary.oxytocinPgMl >= 5 pg/mL` 按单次 `PAMR`（亲喂 67.3% `SRC-KENT-2006`、双侧泵乳 75% `SRC-PRIME-2012`，单侧 0.66；伴过胀衰减 `-0.14 / 100 mL`）从 `storedMilkMl` 向外排出 `ejectedMilkMl`。默认催产素未达到阈值时，会话随存档等待后续轮次；同轮多个动作按提交顺序各结算一次，动作后的 `stimulationMin` 延续只维持激素刺激，不重复套用 PAMR，且绝不重复向 `bodyFluid` 扣水。乳汁钠/钾浓度读数（`milkSodiumMmolPerL = 4.83 mmol/L`、`milkPotassiumMmolPerL = 13.86 mmol/L`，`design`）随 `bodyFluid` 读取 `milkRequestMl` 在同一合成轮按实际转入的 `milkMl` 各扣一次电解质；排乳 `ejectedMilkMl` 只从储备池排出，不二次扣水或电解质。
   短时会话使用归一化指数曲线，排乳比例随时长增加，在 10 分钟连续达到对应的有效 PAMR。10 分钟阈值和短时曲线均为设计代理。

实现状态：脚本 `milk.ts`、参数 `milk.parameters.json`、动作门控与单元/Gateway 测试已落地。部位与参数总数见[三份清单](../../../docs/gateway-and-scripts.md#2-有哪些-json分别由谁管理)。

### 在仿真中维持泌乳

要从已建立的泌乳状态开始，用女性清单新建一具身体，在初始配置中设 `nsfwLactation: true` 和 `profile.lactating: true`。已有身体按存档里的乳腺状态续跑。可通过 `GET /health` 确认开关，通过 `GET /capabilities` 确认动作可用。 [女性清单](../../../body-modules.female.json) · [Gateway 使用指南](../../../docs/gateway-and-scripts.md)

在仿真时间内反复安排 `express_milk` 或 `breastfeed`，以实际排出的乳量和储奶量判断效果。下面的 JSON 可提交给 `POST /actions` 模拟一次双侧排乳。每次新动作使用新 `id`。

```json
{
  "id": "milk-001",
  "type": "express_milk",
  "durationMin": 15,
  "bilateral": true
}
```

刺激会推动垂体的催乳素和催产素信号。达到催产素门槛后才结算排乳，储奶减少会减轻对后续合成的抑制。`queued` 只表示入队，`applied` 只表示动作所在轮提交。连续查看 `GET /state` 的 `parts.mammaryGlands.ejectedMilkMl` 和 `storedMilkMl`，前者只记录实际排乳的那一轮，也可用状态历史找到该轮。 [排乳与重启测试](../../../test/organs.mammary-gateway.test.mjs)

长期停刺激时，储奶充盈会压低合成。无活动刺激、储奶高充盈且催乳素低时，模型逐步降低 `inductionProgress`，退化半时由 `design` 参数控制。继续按场景安排饮食和饮水，乳汁水和乳糖所需的葡萄糖当量分别通过已有隔室结算。

从仓库根目录运行 `node tools/verify-lactation-replay.mjs`，可用真实 Gateway 对照规律排乳与停排的 72 小时仿真轨迹。两组使用相同的新档初态和饮食日程，逐轮核对体液、储奶和葡萄糖账，并在首次待排乳时验证重启后只排出一次。此回放报告工程模型的轨迹，人体数据验证与 DSH 宿主长时投递另行验收。 [对照回放脚本](../../../tools/verify-lactation-replay.mjs)

### 泌乳脚本与字段

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `lactating` | `1` | 是否处于规整泌乳状态（`nsfwLactation`（或回退的 `nsfw`）为 `false` 时强制为 `false`） |
| `galactorrhea` | `1` | 非产后纯高 PRL 诱发之微量溢乳开关（`!lactating && inductionProgress >= 0.25`） |
| `inductionProgress` | `1` | 非妊娠诱导进度 `[0, 1]`（无吸吮封顶 `0.35`，停刺激且恢复低 PRL 按 7 d 半时退化） |
| `storedMilkMl` | `mL` | 乳腺储备池体积（接收上一轮 `milkMl` 转入，被排乳反射扣除） |
| `ejectedMilkMl` | `mL` | 本轮经喷乳反射实际排出体外的乳汁体积（不再向体液扣水） |
| `stimulationMin` | `min` | 剩余乳头吸吮/泵乳刺激分钟（驱动 `pituitary` 分泌 PRL 与 OT） |
| `pendingEjections` | `1` | 待催产素达到阈值的排乳会话数组；每项保存 `durationMin` 与 `mode`，按动作顺序消费一次并随存档恢复 |
| `milkRequestMl` / `milkMl` | `mL` | **下一轮**产奶水请求 / 本轮由 `bodyFluid` 转入的合成水（`transferIn`） |
| `lactoseRequestG` / `lactoseG` | `g` | **下一轮**乳糖请求 / 本轮由 `glucose` 转入的葡萄糖当量（`transferIn`） |
| `fullnessMm` | `mm` | 乳腺胀满不适代理 0–100 mm（软读入 `interoception.mammaryFullnessMm` 与 `discomfort` 第六路，并接入 `brainNotify` / `body_state`） |
| `milkSodiumMmolPerL` | `mmol/L` | 本轮乳汁钠浓度读数（`design`，默认 4.83，由参数/旧档默认补齐；正常、NSFW 关闭与溢乳分支都写回该值）；供 `bodyFluid` 按实际 `milkMl` 同轮扣钠，排乳不二次扣。不是实测个体乳汁成分 |
| `milkPotassiumMmolPerL` | `mmol/L` | 本轮乳汁钾浓度读数（`design`，默认 13.86）；供 `bodyFluid` 按实际 `milkMl` 同轮扣钾；同上 |

### 泌乳消费者、参数与证据

- 参数（`milk.parameters.json` 共 16 项）：`basalMilkRateMlPerMin = 0.54 mL/min`、`storageCapacityMl = 360 mL`、`breastfeedPamr = 0.673`（`SRC-KENT-2006`，`prior`）；`expressPamr = 0.75`（`SRC-PRIME-2012`，`prior`）；其余 12 项（包括 `lactoseGPerMl = 0.074`、`letdownOxytocinThresholdPgMl = 5 pg/mL`、诱导门槛与速率等，以及新增 `milkSodiumMmolPerL = 4.83 mmol/L`、`milkPotassiumMmolPerL = 13.86 mmol/L`）均标 `design`、`source: null`。乳汁钠钾以 MILQ 2025 Table 1 的 1–6 月合并中位 111 / 542 mg/L 换算为设计锚点（4.83 / 13.86 mmol/L）；旧冻结参数文件缺这两键时取默认，非数值/非有限/负数在 import 时抛错。
- 文献笔记：[`references/notes/uvnas-moberg-2020.md`](references/notes/uvnas-moberg-2020.md)、[`references/notes/kent-2006.md`](references/notes/kent-2006.md)、[`references/notes/prime-2012.md`](references/notes/prime-2012.md)、[`references/notes/page-wilson-2007.md`](references/notes/page-wilson-2007.md) 与新增 [`references/notes/milq-2025.md`](references/notes/milq-2025.md)（`SRC-MILQ-2025`，多国母乳矿物观察 n=1242；1–6 月合并中位仅作设计换算背景，不适用早产/乳腺炎/极早期初乳，也不是个体泌乳值或验证）。
- 未建模妊娠期激素与产后复旧、乳汁脂肪/蛋白/钙等其他成分分离组件（钠钾只以浓度读数代理）及临床乳腺炎；未做真实 DSH 会话或临床验证。
