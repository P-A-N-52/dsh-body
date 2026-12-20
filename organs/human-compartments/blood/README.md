# 血液隔室（blood）：血容量、血压、氧输送与滤过代理

**功能标签：** 循环（血液隔室薄切片，不是解剖器官）。

`blood/` 目前只有一个部位 `blood`，脚本为 [`blood.ts`](blood.ts)，没有动作、通知或 `transfer`，也不写其他部位。它从轮初 `heart.cardiacOutputMlMin`、`bloodOxygen.spo2Percent`、可选 `sleep.sleeping` 与 `io.wallTimeMs` 写出心输出读数、氧输送读数、循环最大氧输送能力、血压代理与肾滤过代理；`bloodVolumeMl` 在 `bodyFluid` 存在时优先按 `clamp(referenceBloodVolumeMl × bodyFluid.plasmaVolumeMl / referencePlasmaVolumeMl, 2500, 6000)` 耦合（`referencePlasmaVolumeMl = blood.referencePlasmaVolumeMl`，默认 2500 mL 按体重缩放）；旧清单/旧 stub 的 `bodyFluid` 缺 `plasmaVolumeMl` 时回退旧公式 `clamp(referenceBloodVolumeMl × bodyFluid.waterVolumeMl / referenceBodyWaterMl, 2500, 6000)`（`referenceBodyWaterMl` 默认 30000，个体覆盖 `bodyFluid.referenceVolumeMl` 时跟随该覆盖值），未加载 `bodyFluid` 时原样带出轮初自身状态。`blood` 不读体位或副交感；血压仍只用轮初 `heart.cardiacOutputMlMin` 与既有 `autonomic.sympatheticMm` 增益代理合成，`bodyFluid.plasmaVolumeMl` 由 `bodyFluid` 单写者提供、不因体位或压力反射改变。消费者是 `bloodOxygen`（能力上限）、`heart`（读 `bloodVolumeMl` 算前负荷因子 `preloadFactor`；ANP 另读 `bodyFluid.plasmaVolumeMl`）、`kidney`（产尿请求、尿钠与尿钾请求 × gfr/100）与 `bloodCalcium`（共享同一个 `gfrMlMin`：钙排泄 × gfrMlMin）、`hypothalamusAdh`（旧回退血容量驱动；新双驱动读 `bodyFluid.plasmaVolumeMl`）、`interoception`（软读 `systolicMmHg` 协同心率合成 `palpitationMm`，进入纯定性 `body_state` 与 `brainNotify`；`systolicMmHg < 78` 时触发高危紧急 `wake`），以及 `GET /state` / `gateway.getState()` 的七个数值读数。本切片不建血管分区、微循环、血细胞/血红蛋白、CO2/酸碱、出血/输血动力学或血压分级诊断。

实现状态：脚本、参数 [`blood.parameters.json`](blood.parameters.json) 与模块测试 [`test/organs.blood.test.mjs`](../../../test/organs.blood.test.mjs) 已落地；当前根清单为 43 部位、39 份唯一参数文件，女性清单 46 部位、42 份，男性清单 45 部位、41 份。硬闭包为根与男性 15 部位、女性 17 部位，本切片不新增 `transfer`。真实 Gateway 集成测试见 [`test/organs.circulation-gateway.test.mjs`](../../../test/organs.circulation-gateway.test.mjs)。十一个参数中有九项是 `design`、`source: null`（既有八项与新增的 `blood.referencePlasmaVolumeMl`），两项 GFR 睡眠门控昼夜参数是 `design`（`blood.gfrCircadianAmplitudeRelative` 引用 `SRC-KOOPMAN-1989`，`blood.gfrCircadianPeakHour` source null），未做实测血容量/血压/心输出/氧输送/GFR、独立人体数据、真实 DSH 会话或临床验证。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "blood.referenceBloodVolumeMl": 5100 } }
```

### blood.parameters.json

参数文件：[`blood.parameters.json`](blood.parameters.json)。入口及清单：[`blood.ts`](blood.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`blood.ts`](blood.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `blood.referenceBloodVolumeMl` | `5000` | `mL` | `design` | `weightKg / 75` | — |
| `blood.baselineSystolicMmHg` | `120` | `mmHg` | `design` | 无 | — |
| `blood.baselineDiastolicMmHg` | `80` | `mmHg` | `design` | 无 | — |
| `blood.baselineGfrMlMin` | `100` | `mL/min` | `design` | `weightKg / 75` | — |
| `blood.oxygenContentPerPercentMlPerL` | `2` | `mL/L/%` | `design` | 无 | — |
| `blood.sympatheticSystolicGain` | `0.002` | `1/mm` | `design` | 无 | — |
| `blood.sympatheticDiastolicGain` | `0.001` | `1/mm` | `design` | 无 | — |
| `blood.referenceMaxCardiacOutputMlMin` | `16380` | `mL/min` | `design` | `weightKg / 75` | 播种供氧上限；正常优先使用 `heart.maxCardiacOutputMlMin`。仅心脏未加载或该字段缺失时回退，字段存在但非法则报错；不设定心脏输出。 |
| `blood.gfrCircadianAmplitudeRelative` | `0.165` | `1` | `design` | 无 | 仅 `sleep.sleeping` 为真的睡眠分支作用于 `gfrMlMin`；null 或 0 关闭；导入要求 null 或 `[0, 1]` 有限数；默认 0.165 是 `SRC-KOOPMAN-1989` 的设计代理，非 `validated`。 |
| `blood.gfrCircadianPeakHour` | `3` | `h` | `design` | 无 | 睡眠期 GFR 乘子的本地钟表峰相 `[0, 24)`；null 关闭；与 AVP 峰相对齐是 design 选择。 |
| `blood.referencePlasmaVolumeMl` | `2500` | `mL` | `design` | `weightKg / 75` | — |

### water.parameters.json（共享）

参数文件：[`water.parameters.json`](../body-water/water.parameters.json)。入口及清单：[`blood.ts`](blood.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`blood.ts`](blood.ts)。

普通与女性的入口使用同一 core 和同一份参数；女性清单追加月经与乳汁水出口。

直接读取覆盖的脚本不加载此参数文件；未覆盖时用其代码内的基线或缺省路径。下表基础默认仍来自原参数 JSON。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `bodyFluid.referenceVolumeMl` | `30000` | `mL` | `design` | `weightKg / 75` | 含直接覆盖读取。 |

<!-- organ-parameters:end -->

## 1. 脚本与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| [`blood.ts`](blood.ts) | `blood` | `bloodVolumeMl`、`cardiacOutputMlMin`、`systolicMmHg`、`diastolicMmHg`、`oxygenDeliveryMlMin`、`maxOxygenDeliveryMlPerMin`、`gfrMlMin` | 自己的轮初 `bloodVolumeMl`（未加载 `bodyFluid` 时）；轮初 `bodyFluid.plasmaVolumeMl`（优先，可选）；轮初 `bodyFluid.waterVolumeMl`（旧回退）；轮初 `heart.cardiacOutputMlMin` 与可选 `heart.maxCardiacOutputMlMin`；轮初 `bloodOxygen.spo2Percent`；轮初 `sleep.sleeping`（可选，仅 GFR 睡眠门控）；`io.wallTimeMs`（可选时钟，仅 GFR 睡眠门控）；同目录参数 | [`blood.parameters.json`](blood.parameters.json) |

- `actionTypes = []`；不读动作，不调用 `transfer` / `notify`，不使用 `io.dt`。
- 只读轮初快照：`heart` 本轮写出的新心输出最早下一轮才进入 `blood`；`bloodOxygen` 本轮写出的新 SpO2 也最早下一轮才进入 `blood`；`bodyFluid` 本轮写出的新血浆容量/水量也最早下一轮才改变 `bloodVolumeMl`；本轮 `sleep` / `wake_up` 动作写入的 `sleeping` 也最早下一轮才改变 GFR 因子。
- `heart` 未加载时心输出按参考值 `4900 mL/min` 回退；`bloodOxygen` 未加载时 SpO2 按 97% 回退。已加载但字段缺失、非数值、非有限或为负时抛错，本轮不写状态。
- `bodyFluid` 存在时 `bloodVolumeMl` 优先随 `bodyFluid.plasmaVolumeMl / referencePlasmaVolumeMl` 比例缩放并钳到按体重缩放的 `[2500, 6000] mL`（`plasmaVolumeMl` 提供但非数值、非有限或为负时抛错）；旧清单/旧 stub 的 `bodyFluid` 缺 `plasmaVolumeMl` 时回退 `bodyFluid.waterVolumeMl / referenceBodyWaterMl`（`referenceBodyWaterMl` 默认 30000，并随个体覆盖 `bodyFluid.referenceVolumeMl` 跟随；`waterVolumeMl` 缺失、非数值、非有限或为负时抛错）。`bodyFluid` 未加载时原样带出轮初自身状态，旧档缺字段或非法时回退到参考血容量 5000 mL。
- `sleep` 未加载按清醒处理（因子 1）；已加载但非对象、或 `sleeping` 已定义却非 boolean 时抛错使本轮失败且不写状态（照 `bloodOxygen` 约定）；`sleeping` 缺失按 `false` 兼容旧档。`io.wallTimeMs` 缺失、非有限或振幅/峰相关闭时 GFR 昼夜因子恒为 1，不调用 `resolveCircadianHour(undefined)`。
- `blood` 不再读取 `heart.parameters.json`：改为直接读取轮初 `heart.maxCardiacOutputMlMin`（由 `heart` 自己按同目录参数计算并发出）；当 `heart` 未加载或未输出该字段（如孤立单元测试或旧/简化 `heart` mock）时，回退到本地参数 `blood.referenceMaxCardiacOutputMlMin`（默认 `16380 mL/min`，按体重缩放）。替换 `heart` 时只需保留 `cardiacOutputMlMin`（可选提供 `maxCardiacOutputMlMin`）。

## 2. 字段与单位

七个字段都是 `absolute`。初值为参考状态：血容量 5000 mL、心输出 4900 mL/min、血压 120/80 mmHg、氧输送 950.6 mL/min、最大氧输送 3177.72 mL/min、GFR 100 mL/min。

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `bloodVolumeMl` | `mL` | 血容量代理；`bodyFluid` 加载时随轮初 `plasmaVolumeMl`（缺失时旧回退 `waterVolumeMl`）比例缩放，不是血浆容量、示踪稀释实测或失血模型 |
| `cardiacOutputMlMin` | `mL/min` | 轮初 `heart.cardiacOutputMlMin` 的读数；不是本隔室重算的心输出 |
| `systolicMmHg` | `mmHg` | 收缩压代理；由心输出比值幂函数缩放，不是袖带或动脉压测量 |
| `diastolicMmHg` | `mmHg` | 舒张压代理；同上，不是临床低血压/高血压界值 |
| `oxygenDeliveryMlMin` | `mL/min` | 轮初心输出 × 轮初动脉血氧含量的读数，含一轮滞后；不是血气或氧耗实测 |
| `maxOxygenDeliveryMlPerMin` | `mL/min` | 按最大驱动与轮初 SpO2 算出的循环能力上限，供 `bloodOxygen` 判断供氧是否受限 |
| `gfrMlMin` | `mL/min` | 肾滤过代理，供 `kidney` 缩放产尿与 `bloodCalcium` 计算钙排泄；含睡眠门控的昼夜余弦乘子（仅睡眠分支生效）；不是菊粉/肌酐清除率、eGFR 或临床肾功能分期 |

`maxOxygenDeliveryMlPerMin` 与 `oxygenDeliveryMlMin` 不同：前者直接用 `heart.maxCardiacOutputMlMin`（缺失时回退到 `blood.referenceMaxCardiacOutputMlMin`）与轮初 SpO2 算“最大驱动下能送多少氧”，与当前心输出无关；后者是当前心输出对应的实际读数。`bloodOxygen` 只读前者作为供给能力上限，避免活动首轮拿上一轮静息心输出判定假性去饱和。输出只含七个有限数字段，JSON-safe。

## 3. 方程与参数

设轮初心输出 `CO`、SpO2 `S`、轮初血浆容量 `PV`（`bodyFluid` 提供 `plasmaVolumeMl` 时优先）与旧回退体液水 `W_fluid`（`bodyFluid` 存在时）或轮初自身血容量 `V_prev`、轮初睡眠 `sleeping = (sleep.sleeping === true)`（未加载或字段缺失按 `false`）、本地钟点 `localHour = resolveCircadianHour(io.wallTimeMs)`（`lib/circadian.js`，与 `hypothalamus-adh.ts` 同源）：

```text
bloodVolumeMl = bodyFluid 存在
  ? (plasmaVolumeMl 存在
      ? clamp(referenceBloodVolumeMl × PV / referencePlasmaVolumeMl, 2500, 6000)
      : clamp(referenceBloodVolumeMl × W_fluid / referenceBodyWaterMl, 2500, 6000))
  : V_prev
arterialContent = S × oxygenContentPerPercentMlPerL
oxygenDeliveryMlMin = CO × arterialContent / 1000
systolicMmHg = clamp(baselineSystolic × (CO / 4900) ^ 0.5 × (1 + sympatheticSystolicGain × sympatheticMm), 80, 200)
diastolicMmHg = clamp(baselineDiastolic × (CO / 4900) ^ 0.3 × (1 + sympatheticDiastolicGain × sympatheticMm), 40, 120)
gfrCircadianFactor = sleeping
  ? 1 − gfrCircadianAmplitudeRelative × cos(2π × (localHour − gfrCircadianPeakHour) / 24)
  : 1
gfrMlMin = baselineGfr × clamp(bloodVolumeMl / referenceBloodVolumeMl, 0.5, 1.2) × gfrCircadianFactor

maxCardiacOutput = heart?.maxCardiacOutputMlMin ?? blood.referenceMaxCardiacOutputMlMin
maxOxygenDeliveryMlPerMin = maxCardiacOutput × arterialContent / 1000
```

- 脚本内 `referenceCardiacOutputMlMin = 4900`、`referencePlasmaVolumeMl`（参数 `blood.referencePlasmaVolumeMl = 2500 mL`，按体重缩放）、`referenceBodyWaterMl = 30000`（按体重缩放；个体覆盖 `bodyFluid.referenceVolumeMl` 时血容量旧回退分母跟随该覆盖值）、`bloodVolumeRange = [2500, 6000]`（按体重缩放）与血压/血容量钳位都是 `design` 常量；自主交感增益为乘性形式 `× (1 + gain × sympatheticMm)`，来自 `blood.sympatheticSystolicGain = 0.002 /mm` 与 `blood.sympatheticDiastolicGain = 0.001 /mm`（`design`）。
- `referenceCardiacOutputMlMin = 4900` 与 `heart` 静息态 `70 × 70 = 4900` 精确对齐，因此静息稳态血压精确为 `120 / 80 mmHg`（无论 `heart` 是否加载）。
- 血容量只在 0.5–1.2 倍参考值内线性缩放 GFR；低于 2500 mL 或高于 6000 mL 后血容量因子不再变化，睡眠门控昼夜因子仍乘在其上。
- 睡眠门控 GFR 昼夜腿：只有轮初 `sleeping === true` 时才乘 `1 − a_GFR × cos(2π(localHour − φ_GFR)/24)`；清醒分支恒为 1，与接入前逐点一致。默认 `a_GFR = 0.165`、`φ_GFR = 3.0 h`（本地钟表小时，00:00 原点）：睡眠中本地 03:00 因子 `1 − 0.165 = 0.835`，15:00 因子 `1 + 0.165 = 1.165`，23:00 / 07:00 因子 `1 − 0.0825 = 0.9175`。睡眠中本地 15:00 的 1.165 是设计余弦的谷相，不是“睡眠抑制目标”。振幅为 null 或 0、峰相为 null、`io.wallTimeMs` 缺失/非有限时因子恒为 1（不会把缺失时钟当 0 ms 假相位）。时区沿用 `profile.timezoneOffsetMin`，未配置时与其他时钟脚本一样取宿主本地时区。本腿没有 10 min 滞后；`sleeping` 取轮初快照。`a_GFR` 导入校验限制 null 或 `[0, 1]` 有限数（保证睡眠谷相因子非负），峰相限制 null 或 `[0, 24)` 有限数。
- `maxOxygenDeliveryMlPerMin` 随轮初 SpO2 缩放。它只用于“是否供氧受限”的能力判断；`bloodOxygen` 用它作为上限后，SpO2 下降会反过来降低下一轮上限。这是当前薄切片的工程近似，不是氧合曲线或负反馈模型。

同目录参数（`owner: blood`）：

| 参数 ID | 默认值 | 单位 | 状态 | 来源与替换点 |
| --- | ---: | --- | --- | --- |
| `blood.referenceBloodVolumeMl` | 5000 | `mL` | `design` | `source: null`；参考血容量，用于 GFR 比值与旧档回退；不是体重换算、示踪稀释实测或个体血容量 |
| `blood.baselineSystolicMmHg` | 120 | `mmHg` | `design` | `source: null`；参考心输出下的收缩压代理基线；不是袖带、动脉压或临床高血压界值 |
| `blood.baselineDiastolicMmHg` | 80 | `mmHg` | `design` | `source: null`；参考心输出下的舒张压代理基线；不是袖带、动脉压或临床低血压界值 |
| `blood.baselineGfrMlMin` | 100 | `mL/min` | `design` | `source: null`；参考血容量下的滤过代理基线；不是菊粉/肌酐清除率、eGFR 或临床肾功能分期 |
| `blood.oxygenContentPerPercentMlPerL` | 2 | `mL/L/%` | `design` | `source: null`；每 1% SpO2 对应的动脉血氧含量代理；不建血红蛋白、结合曲线或溶解氧 |
| `blood.sympatheticSystolicGain` | 0.002 | `1/mm` | `design` | `source: null`；`autonomic.sympatheticMm` 每单位对应的收缩压外周阻力缩血管乘数增益 |
| `blood.sympatheticDiastolicGain` | 0.001 | `1/mm` | `design` | `source: null`；`autonomic.sympatheticMm` 每单位对应的舒张压外周阻力缩血管乘数增益 |
| `blood.referenceMaxCardiacOutputMlMin` | 16380 | `mL/min` | `design` | `source: null`；未加载 `heart` 或缺少 `heart.maxCardiacOutputMlMin` 时的最大心输出回退基线（按体重缩放） |
| `blood.gfrCircadianAmplitudeRelative` | 0.165 | `1` | `design` | `SRC-KOOPMAN-1989`（design 借源）；由摘要 Results 的 GFR 峰 122(SD 22)/谷 86(SD 12) mL/min 与相对振幅 33%(SD 15) 取 33%/2；设计不确定区间 `[0.1, 0.35]`；原文相对振幅定义未写、协议保留睡眠，睡眠归属是 design 裁决（方向 `SRC-KAMPERIS-2010`）；仅 sleeping 分支生效，null 或 0 关闭；导入限制 null 或 `[0, 1]` 有限数；非 validated |
| `blood.gfrCircadianPeakHour` | 3.0 | `h` | `design` | `source: null`；本地钟表时间 `[0, 24)` 的余弦峰相；与 AVP 峰相默认 03:00 对齐是 design 选择，`SRC-KOOPMAN-1989` 只报告尿量与 GFR 同相、未报告钟点；null 关闭；倒班/时型可用覆盖换相 |

参数文件中的 `range` 只是工程调参范围；十个参数全部 `design`，其中八项 `source: null`、两项 GFR 昼夜参数按上表登记来源，均不能称拟合、实测或 `validated`。
| `blood.referencePlasmaVolumeMl` | 2500 | `mL` | `design` | `source: null`；血容量优先耦合的分母（按体重缩放），只用于 `bodyFluid.plasmaVolumeMl` 比例代理，不是实测血浆容量；缺 `plasmaVolumeMl` 时旧回退不使用它 |

参数文件中的 `range` 只是工程调参范围；九个参数全部 `design`、`source: null`，不能称拟合、实测或 `validated`。

参数文件中的 `range` 只是工程调参范围；十一个参数全部 `design`，其中九项 `source: null`、两项 GFR 昼夜参数按上表登记来源，均不能称拟合、实测或 `validated`。

## 4. 消费者与链路

```text
bodyFluid.plasmaVolumeMl（旧回退 waterVolumeMl）──┐
heart.cardiacOutputMlMin ─────────────────────────┼─► blood ◄── sleep.sleeping（仅 GFR 睡眠门控）、io.wallTimeMs（仅 GFR 钟点）
bloodOxygen.spo2Percent ──────────────────────────┘    │
                                                       ├─► bloodOxygen.maxOxygenDeliveryMlPerMin（组织供氧能力上限）
                                                       ├─► heart.bloodVolumeMl（前负荷因子 preloadFactor）；heart 另读 bodyFluid.plasmaVolumeMl 算 anpRelative
                                                       ├─► kidney.gfrMlMin（产尿/尿钠/尿钾请求 × gfr/100）
                                                       ├─► bloodCalcium.gfrMlMin（钙排泄 × gfrMlMin）
                                                       ├─► hypothalamusAdh.bloodVolumeMl（仅旧回退路径：目标 + volumeGain × (1 − V/5000)）
                                                       ├─► interoception.palpitationMm（结合心率合成心悸/低血压体感，进 body_state 与 brainNotify）
                                                       └─► GET /state / gateway.getState() 的七个数值读数
```

- `bloodOxygen` 的组织供氧上限取 `min(肺泡通气能力, blood.maxOxygenDeliveryMlPerMin)`；两者都未加载时按需氧全额供给。
- `heart` 读轮初 `bloodVolumeMl` 算 `preloadFactor = clamp(V / 5000, 0.5, 1.15)` 缩放每搏量；`heart` 的新 ANP 相对水平改读 `bodyFluid.plasmaVolumeMl`（缺省按参考容量），不经 `blood`。
- `kidney` 把产尿请求、尿钠请求与尿钾请求乘以 `blood.gfrMlMin / 100`；`blood` 未加载时因子为 1。低血容量经 GFR 降低尿量与尿钠钾请求；睡眠门控昼夜乘子只写在 `blood.gfrMlMin` 内，`kidney` 正常入口自动继承，中枢 DI 样肾变体不读 GFR。`bloodCalcium` 同样读 `blood.gfrMlMin` 计算钙排泄，与 `kidney` 共享同一个 GFR 读数。
- `sleep.sleeping` 是轮初布尔门控，只用于 GFR 昼夜因子；不读 `sleepStage`。睡眠动作对 GFR 的影响有一轮延迟（本轮动作写入的新 `sleeping` 下一轮才被 `blood` 读到）。
- `hypothalamusAdh` 只在旧回退路径（无 `bodyFluid.plasmaOsmolalityMOsmKg`）把水量亏缺目标加上 `0.5 × (1 − bloodVolumeMl / 5000)`；新双驱动改用 `bodyFluid.plasmaOsmolalityMOsmKg` 与 `bodyFluid.plasmaVolumeMl`，不再读 `blood`。ADH 自身另有默认启用的昼夜项，与 `blood` 的 GFR 睡眠门控是两个独立腿；`blood` 未加载时旧回退血容量项为 0。
- `blood` 不写 `bodyFluid` 也不经 `transfer` 搬水：`bodyFluid` 只提供轮初 `plasmaVolumeMl`（旧回退 `waterVolumeMl`）作为血管—体液比例耦合信号；`blood` 自己也不建 RAAS/ANP 激素状态，相关相对水平由 `kidney` / `adrenal` / `heart` 计算。

## 5. 旧档、重启与异常

- **旧档缺 `blood`：** 启动时补完整七字段初值，不反推历史血容量、血压、氧输送或 GFR；已有 `heart`、`bloodOxygen`、`kidney` 与 `hypothalamusAdh` 状态不重置。
- **旧档只有部分字段：** 缺失字段由 `initialState` 补；未加载 `bodyFluid` 且 `bloodVolumeMl` 非法时回退参考值，其余字段每轮重算。
- **重启：** 加载 `bodyFluid` 时 `bloodVolumeMl` 下一轮随轮初 `plasmaVolumeMl`（缺该字段时旧回退 `waterVolumeMl`）重算；未加载 `bodyFluid` 时保留存档 `bloodVolumeMl`。其余六个字段下一轮按轮初 `heart` / `bloodOxygen` 与参数重算。重启后第一轮可能先读到旧的心输出或 SpO2 快照，属于正常的轮初读取。
- **缺 `heart` / `bloodOxygen` / `bodyFluid`：** 分别按 `4900 mL/min`（及 `maxCardiacOutputMlMin` 按 `blood.referenceMaxCardiacOutputMlMin`）、97% 与“保留轮初 `bloodVolumeMl`”回退；完整根清单同时加载三者，不依赖回退。
- **已加载但异常：** `heart.cardiacOutputMlMin`、`bloodOxygen.spo2Percent` 或 `bodyFluid.plasmaVolumeMl`（缺该字段时旧回退 `bodyFluid.waterVolumeMl`）缺失、非数值、非有限或为负时抛错，本轮不写；合法的 0 心输出、0% SpO2 与 0 血浆容量/体液水是有效状态（血浆容量或水体水为 0 时血容量钳到下限 2500 mL），不是缺失。`sleep` 已加载但非对象或 `sleeping` 已定义却非 boolean 同样抛错本轮不写；`sleep` 未加载按清醒、`sleeping` 缺失按 `false`。
- **旧档与默认启用：** v3 冻结参数档（`bodyDefinition.parameterFiles`）保留创建时冻结值，缺两键或显式为 `null` 时 GFR 昼夜腿关闭、行为不变；若冻结文件显式含非零振幅/峰相则按冻结值启用。schemaVersion 2 旧档没有冻结参数文件，启动时采用当前参数默认值，因此会启用默认 `a_GFR = 0.165`、`φ = 3.0 h` 的睡眠门控腿（清醒分支不变）。显式覆盖任一参数为 `null` 或振幅 `0` 即关闭对应腿；非法覆盖（振幅不在 `[0, 1]` 有限数、峰相不在 `[0, 24)` 有限数）在模块导入/就绪前拒绝且不改存档。`io.wallTimeMs` 缺失或非有限时因子恒为 1。

## 6. 未建模与未验证

**未建模：**

- 血管分区、动脉/静脉/毛细血管、微循环、局部血流分布与组织灌注。
- 血细胞、血红蛋白浓度、氧合曲线、PaO2/PaCO2、CO2/酸碱、溶解氧与氧债。
- 失血、输血、输液、毛细血管滤过/重吸收与真正的水账质量转移；`bloodVolumeMl` 只是随 `bodyFluid.plasmaVolumeMl`（旧回退 `waterVolumeMl`）比例缩放的耦合代理，不向 `bodyFluid` 扣水或加质量。
- 血压调节反射的完整反射弧、压力感受器解剖/传入与副交感直接血管作用；`blood` 不直接读 `autonomic.posture` 或 `autonomic.parasympatheticMm`，仍只由轮初 `heart.cardiacOutputMlMin` 与 `autonomic.sympatheticMm` 经既有收缩压/舒张压增益代理合成血压。M93 压力反射短闭环（`autonomic.baroreflexGainScale` / `heart.parasympatheticRateGain` 默认 `null` 关闭）通过 `autonomic` 感知收缩压、血浆容量与体位并经 `heart` 改变心率，再由 `heart.cardiacOutputMlMin` 进入本部位血压代理间接闭合；`blood` 自身不建独立血管阻力、静脉回流、血管分区或体位状态。RAAS/ANP/醛固酮仅由下游 `kidney`、`adrenal`、`heart` 以相对水平设计代理存在，`blood` 自身不建这些激素、血管收缩动力学或反馈环。
- 血压分级诊断、低血压/高血压、休克、心衰、肾病与临床 GFR 分期。
- 年龄、性别、体型、训练状态与个体差异；5000 / 4900 / 120 / 80 / 100 / 2 都是工程占位。
- GFR 昼夜腿的人群与时型边界：年龄/性别/时型分层（G5：老年节律减弱/缺失、年轻女性 AVP 节律减弱、倒班相移只登记为边界与参数可覆盖，不自动调整）；体位（G6：卧床是 Koopman/George 协议混杂，模型无体位状态）；RAAS/ANP/钠与渗透溶质排泄/肾小管分段/尿浓缩/自由水清除（G7）；纯时钟残余与睡眠门控比例的拆分（目前只有混合振幅且全归睡眠门控）；睡眠分期（`sleepStage` 不进 GFR，只读布尔 `sleeping`）；夜间尿量/尿流率固定比例（无证据，不设目标）。

**未验证：** 十一个参数全部是 `design`：其中九项 `source: null`，两项 GFR 昼夜参数按参数表登记来源（振幅引用 `SRC-KOOPMAN-1989` 的摘要 mean(SD) 并作 `33%/2` 的 design 推导，原文相对振幅定义未写、协议保留睡眠；峰相是与 AVP 对齐的 `design` 选择、`source: null`）；脚本内常量均为 `design`，没有实测或拟合的人体锚点，GFR 昼夜参数也非 `validated`。5000、2500、4900、16380、120、80、100、2、0.5/0.3 次幂与钳位范围都不是实测值或拟合值。模块与真实 Gateway 离线测试只核对公式、回退、异常、旧档与 JSON-safe，不等于独立人体数据、临床验证或真实 DSH 会话验收。不能把本隔室的血压、氧输送或 GFR 外推为人体测量、血气结论、肾功能或疾病判断。特别地，`maxOxygenDeliveryMlPerMin` 随 SpO2 缩放的反馈与睡眠门控 GFR 代理都是工程近似，未被生理数据验证；睡眠剥夺夜尿量增多的完整机制（利钠、RAAS、血压 dipping）只有 GFR 代理一条通路，效应量预计被低估。本切片未做真实 DSH 会话或当前全清单性能实测。

## 7. 证据入口

- 设计：[`2026-11-24-circulation-design.md`](../../../docs/superpowers/specs/2026-11-24-circulation-design.md)
- 实现计划：[`2026-11-24-circulation.md`](../../../docs/superpowers/plans/2026-11-24-circulation.md)
- ADH/GFR 昼夜与睡眠门控设计：[`2026-12-10-adh-circadian-modeling.md`](../../../docs/2026-12-10-adh-circadian-modeling.md)
- 相关证据笔记：[`koopman-1989.md`](../../human-organs/kidney/references/notes/koopman-1989.md)（GFR 昼夜量级）、[`kamperis-2010.md`](../../human-organs/kidney/references/notes/kamperis-2010.md)（睡眠剥夺方向与 AVP 分离）
- 模块测试：[`test/organs.blood.test.mjs`](../../../test/organs.blood.test.mjs)
- 上游：[`heart`](../../human-organs/heart/README.md)、[`bloodOxygen`](../blood-oxygen/README.md)
- 下游：[`bloodOxygen`](../blood-oxygen/README.md)、[`kidney`](../../human-organs/kidney/README.md)、[`brain`](../../human-organs/brain/README.md)
