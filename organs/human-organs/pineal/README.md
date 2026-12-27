# 松果体（pineal）：昼夜褪黑素相对信号

**功能标签：** 内分泌（昼夜节律薄切片）。

`pineal/` 目前只有一个部位 `pineal`，脚本为 [`melatonin.ts`](melatonin.ts)，没有动作、通知或 `transfer`。它通过 `lib/circadian.js` 按本地时钟 `io.wallTimeMs`（未传入时回退 `io.simulatedSeconds`）计算内源 SCN 生物夜昼夜曲线（当地 02:00 峰值 1.8、14:00 谷值 0.2），并在加载 `sleep` 部位时结合当前清醒/闭眼入睡状态与日光/室内人工光照代理施加 Zeitzer 2000 方向（`SRC-ZEITZER-2000`）的 logistic 光照抑制及 `autonomic.sympatheticMm` 高交感压低；若 Body 未加载 `sleep`（纯孤立测试），则以纯时钟 SCN 曲线为平滑目标。S03 起新增可选显式眼位照度 `climate.lightLux`（`lx`；`null`＝未提供，有限非负＝显式照度，`0`＝显式黑暗）：显式输入时完全替代日光/室内光代理（不叠加），按 logistic 光敏 drive 累积有界相位状态 `circadianPhaseShiftMin`（`min`，+ 提前 / − 延迟；每轮持久化、重启接续，默认 ±180 min 限幅）并作用于后续所有轮的昼夜曲线相位；缺省输入时完全走旧分支且相位不变。消费者是 `interoception.sleepinessMm`、`sleep` 自然转醒门控及分期深睡参考，另有 `GET /state` 与 UI 读取相位状态；不计入 `lungsVentilation`。

实现状态：脚本、参数与模块契约测试已落地；根清单为 49 部位、44 份唯一参数文件，女性清单为 52 部位、47 份，男性清单为 51 部位、46 份；本切片不新增 `transfer`，硬闭包为根/男性 15 / 女性 17 个部位。13 项参数中 `pineal.responseHalfTimeMin = 39.4 min`（`design`、`source: null` 工程占位，无已登记来源；审计 2026-12-10 前曾误注参考 `SRC-DIJK-1995`，该研究不含褪黑素内容，已更正）与 `pineal.photicHalfMaxLux = 100 lx`（`SRC-ZEITZER-2000` 方向锚点）保留 `design` 口径；新增 `pineal.prcCriticalHour = 5 h`（`design`、`source: null`，按 thermoregulation 余弦谷 ~05:00 映射的关键相位）、`pineal.prcGainMinPerHour = 67 min/h`（`design`，`source: SRC-ST-HILAIRE-2012` 仅作 1 h ~8000 lux PRC 峰谷 2.20 h 折算锚点，非拟合）与 `pineal.prcMaxCumulativeShiftMin = 180 min`（`design`、`source: null`，工程限幅），均不得称 `validated`。无历史（单元测试隔离首轮）时直接取当前目标，存在 `prev.melatoninRelative` 时无论是否加载 `sleep` 都按 `39.4 min` 半衰期一阶平滑趋近目标。本文只描述离线模型与契约，未做真实 DSH 会话、褪黑素实测或睡眠验证。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "pineal.melatoninBaseRelative": 1.1 } }
```

### melatonin.parameters.json

参数文件：[`melatonin.parameters.json`](melatonin.parameters.json)。入口及清单：[`melatonin.ts`](melatonin.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`melatonin.ts`](melatonin.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `pineal.melatoninBaseRelative` | `1` | `1` | `design` | 无 | — |
| `pineal.melatoninAmplitudeRelative` | `0.8` | `1` | `design` | 无 | — |
| `pineal.melatoninPeakHour` | `2` | `h` | `design` | 无 | — |
| `pineal.melatoninPeriodHours` | `24` | `h` | `design` | 无 | — |
| `pineal.phaseShiftHours` | `0` | `h` | `design` | 无 | — |
| `pineal.photicHalfMaxLux` | `100` | `lx` | `design` | 无 | — |
| `pineal.awakeNightRoomLux` | `120` | `lx` | `design` | 无 | — |
| `pineal.daylightPeakLux` | `1000` | `lx` | `design` | 无 | — |
| `pineal.eyelidTransmittance` | `0.05` | `1` | `design` | 无 | — |
| `pineal.responseHalfTimeMin` | `39.4` | `min` | `design` | 无 | — |
| `pineal.prcCriticalHour` | `5` | `h` | `design` | 无 | — |
| `pineal.prcGainMinPerHour` | `67` | `min/h` | `design` | 无 | — |
| `pineal.prcMaxCumulativeShiftMin` | `180` | `min` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 脚本与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `melatonin.ts` | `pineal` | `melatoninRelative`、`circadianPhaseShiftMin` | `io.wallTimeMs`（回退 `io.simulatedSeconds`）；可选 `sleep.sleeping`、`autonomic.sympatheticMm`、`climate.lightLux` | `melatonin.parameters.json` |

- `actionTypes = []`；不读动作，不调用 `transfer` / `notify`。`climate` 是 `lightLux` 唯一写者，本脚本只软读轮初值；缺省或非法（缺失、非有限、负、非数字）按“未提供”处理，与显式 `0 lx` 区分。
- 停机重启后随 `io.wallTimeMs`（或 `profile.timezoneOffsetMin`）立即重新对齐当地昼夜相位，无 `resetOnStart` 字段；已提交的 `circadianPhaseShiftMin` 保留并接续累积。旧档或旧 v3 冻结参数缺新键时 `circadianPhaseShiftMin` 视为 0、PRC 参数按 `parameters['id'] ?? 默认` 兜底（不用 `requireParameter`，不从缺键报 `unset`）。

## 2. 字段与单位

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `melatoninRelative` | `1` | 褪黑素相对量，0–2；1 是工程基线。不是血浆/唾液褪黑素浓度（`pg/mL`、`pmol/L`）、实测照度（`lx`）或睡眠测量 |
| `circadianPhaseShiftMin` | `min` | 累积生物相位偏移：+ 为相位提前（advance）、− 为延迟（delay），默认 ±180 min 限幅；仅由显式 `climate.lightLux` 按 PRC 线性时间积分更新，不是个体实测相位或时差模型 |

初值 `{ melatoninRelative: 1, circadianPhaseShiftMin: 0 }`；字段都是 `absolute`。输出有限且 JSON-safe：`melatoninRelative` 钳在 `[0, 2]`，`circadianPhaseShiftMin` 每轮钳在 `[−prcMaxCumulativeShiftMin, +prcMaxCumulativeShiftMin]`。

## 3. 方程与参数

```text
baseHour = resolveCircadianHour(io.wallTimeMs, { periodHours, phaseShiftHours })   // 未传 wallTimeMs 时用 simulatedSeconds 且时区偏移 0
explicitLux = finite(climate.lightLux) && climate.lightLux >= 0 ? climate.lightLux : null
prevShift = clamp(finiteOr(prev.circadianPhaseShiftMin, 0), ±prcMaxCumulativeShiftMin)
retinalLuxExplicit = explicitLux × (sleep.sleeping ? eyelidTransmittance : 1)
prcDrive = explicitLux !== null && retinalLuxExplicit > 0
  ? retinalLuxExplicit / (retinalLuxExplicit + photicHalfMaxLux) : 0
// 仅 explicitLux !== null 时按上一轮相位更新（dtHours = dtMin / 60）；缺省时 nextShift = prevShift：
prcWave = sin(2π × (biologicalHour(baseHour, prevShift) − prcCriticalHour) / periodHours)
nextShift = clamp(prevShift + prcGainMinPerHour × prcDrive × prcWave × dtHours, ±prcMaxCumulativeShiftMin)
biologicalHour = nextShift === 0 ? baseHour : wrapPeriod(baseHour + nextShift / 60)
circadianCurve = clamp(baseRelative + amplitudeRelative × cos(2π × (biologicalHour − peakHour) / periodHours), 0, 2)
// 加载 sleep 时：
//   explicitLux !== null：retinalLux = retinalLuxExplicit（完全替代日光/室内代理，不叠加），photicSuppression = prcDrive
//   explicitLux === null：solarLux = daytime ? daylightPeakLux × sin(π × (baseHour − 6.5) / 12) : 0
//     retinalLux = sleep.sleeping ? solarLux × eyelidTransmittance : max(solarLux, awakeNightRoomLux)
//     photicSuppression = retinalLux / (retinalLux + photicHalfMaxLux)
sympatheticFactor = 1 − 0.35 × clamp(sympatheticMm, 0, 100) / 100
target = clamp(minFloor + max(0, circadianCurve − minFloor) × (1 − photicSuppression) × sympatheticFactor, 0, 2)
// 未加载 sleep 时 target = circadianCurve（不施急性抑制；相位仍可随 explicitLux 更新）
// 若存在 prev.melatoninRelative：以 responseHalfTimeMin = 39.4 min 一阶趋近 target（dtMin <= 0 保持 prev）
melatoninRelative = prev?.melatoninRelative 有限
  ? clamp(target + (prev.melatoninRelative − target) × 2^(−dtMin / responseHalfTimeMin), 0, 2)
  : target
```

默认参数下（以 `sleep` 加载为例）：当地 02:00 闭眼熟睡向峰值 `1.8` 平滑趋近（不再因开关灯单步阶跃）；14:00 处谷值 `0.2`。

- **急性抑制与相位移动分开：** `photicSuppression` 是当轮 `target` 振幅的瞬时乘性项；`circadianPhaseShiftMin` 是持久累积状态，改变后续所有轮 `circadianCurve` 的相位。二者有各自状态，不互相缩放，也不把 suppression 再乘到 PRC 更新上；PRC drive 与抑制仅复用同一视网膜 logistic 半数照度 `photicHalfMaxLux`。显式 `lightLux` 完全替代 `solarLux`/`awakeNightRoomLux` 合成代理（不叠加）；`0 lx` 是显式黑暗（`prcDrive = 0`、`photicSuppression = 0`，即使旧代理在白天/夜间会给光），`null` 是未提供（旧分支）。闭眼睡眠时显式照度乘 `eyelidTransmittance = 0.05`。旧分支的 `solarLux` 始终使用 `baseHour`，不随动态移位。
- **PRC 方向与幅度（`design`，非拟合）：** `prcWave` 在关键相位 `prcCriticalHour` 之前为负（相位延迟）、之后为正（相位提前）、关键相位处为 0，主观日不设死区（`SRC-KHALSA-2003` 无长不应期）。默认参数、1 h 有效暴露下：23:00 本地 1000 lx 约 −60.9 min（延迟）、08:00 约 +43.1 min（提前）、05:00 为 0；14:00 仍有小提前。`prcGainMinPerHour = 67` 由 `SRC-ST-HILAIRE-2012` 摘要 1 h ~8000 lux PRC 峰值/谷值 2.20 h 折算，正弦形状、线性时间积分（`SRC-CHANG-2012` 支持时长-反应亚线性，故长暴露误差由 ±180 min 限幅保护）与关键相位映射均为工程 `design`；不建光史适应（`SRC-HEBERT-2002` 仅方向未建模）。

同目录参数（`owner: pineal`）：

| 参数 ID | 默认值 | 单位 | 状态 | 来源与替换点 |
| --- | ---: | --- | --- | --- |
| `pineal.melatoninBaseRelative` | 1 | `1` | `design` | `source: null`；昼夜曲线的工程基线 |
| `pineal.melatoninAmplitudeRelative` | 0.8 | `1` | `design` | `source: null`；余弦振幅（峰值 1.8、谷值 0.2） |
| `pineal.melatoninPeakHour` | 2 | `h` | `design` | `source: null`；内源 SCN 生物夜峰值当地钟点（02:00） |
| `pineal.melatoninPeriodHours` | 24 | `h` | `design` | `source: null`；固定 24 h 昼夜周期 |
| `pineal.phaseShiftHours` | 0 | `h` | `design` | `source: null`；相对本地钟点的个体相位偏移（小时） |
| `pineal.photicHalfMaxLux` | 100 | `lx` | `design` | `SRC-ZEITZER-2000`（仅借半数抑制约 ~100 lx 量级方向，曲线代理仍为 `design`） |
| `pineal.awakeNightRoomLux` | 120 | `lx` | `design` | `source: null`；夜间清醒时默认室内人工照度代理 |
| `pineal.daylightPeakLux` | 1000 | `lx` | `design` | `source: null`；正午自然日光环境照度代理峰值 |
| `pineal.eyelidTransmittance` | 0.05 | `1` | `design` | `source: null`；闭眼睡眠眼睑透光比例 |
| `pineal.responseHalfTimeMin` | 39.4 | `min` | `design` | `source: null`（避免单轮阶跃的工程平滑常数；无已登记来源，曾误注参考 Dijk 1995，已更正） |
| `pineal.prcCriticalHour` | 5 | `h` | `design` | `source: null`；PRC 关键相位本地/生物钟点，方向依据 `SRC-KHALSA-2003` / `SRC-ST-HILAIRE-2012` 的 CBTmin 相位，按 thermoregulation 余弦谷 ~05:00 映射（非个体实测 CBTmin，可覆盖）；与 `[0, 24]` 校验 |
| `pineal.prcGainMinPerHour` | 67 | `min/h` | `design` | `SRC-ST-HILAIRE-2012`（1 h ~8000 lux PRC 峰谷 2.20 h 折算锚点，非拟合；非负有限校验） |
| `pineal.prcMaxCumulativeShiftMin` | 180 | `min` | `design` | `source: null`；累积相位偏移 ± 工程限幅（非人体极限；非负有限校验） |

## 4. 消费者与读数

| 消费者 | 读什么 | 用途 |
| --- | --- | --- |
| `interoception` | `melatoninRelative` | 未加载 `brain/sleep.ts` 时按纯 `pineal` 公式 `sleepinessMm = clamp(100 × (melatoninRelative − 0.2) / 1.6, 0, 100)`；加载 `sleep` 后与 `sleep.sleepOnsetDriveMm`（缺失时回退 `sleep.sleepPressureMm`，默认两者相等）联合计算 `clamp(0.4 × melatoninMm + 0.8 × sleepOnsetDriveMm, 0, 100)`；未加载、缺失或非有限时按 0 |
| `sleep` / `wake-evaluation.ts` | `melatoninRelative` | 深睡倾向（`>= 0.8` 算高生物夜）与自然醒上限（`<= 1.45`）；不写回 `pineal` |
| `GET /state` / UI | `circadianPhaseShiftMin` | 只读展示相位偏移；无其他器官读取 |

`sleepinessMm` 不进入 `discomfort`，现已进入 `brainNotify`（睡眠期间普通通知受抑）与纯定性 `body_state`；纯 `pineal` 项在 02:00 附近为 100、08:00 为 50、14:00 为 0。褪黑素本身只通过这个读数被消费，不直接改体温、心率、血压、血糖、活动或胃排空。

读取存在一轮滞后：第 N 轮 `pineal` 写出按 `io.simulatedSeconds` 计算的褪黑素；第 N+1 轮 `interoception` 才读到它。因曲线连续变化，60 s 轮下一次滞后对读数影响很小，但不是零。

## 5. 旧档、重启与异常

- **旧档缺 `pineal`：** 启动时补 `melatoninRelative = 1` 与 `circadianPhaseShiftMin = 0`；第一轮按当时仿真时刻重算，不反推历史褪黑素或睡眠。
- **旧档缺字段/旧 v3 冻结参数缺新键：** `withDefaults` 补 `circadianPhaseShiftMin = 0`；PRC 三参数用 `parameters['id'] ?? 默认` 兜底，不因缺键拒绝启动。旧档 `climate` 缺 `lightLux` 按 `null`（未提供）处理，旧分支逐位不变。
- **重启：** 保留已提交的 `melatoninRelative` 与 `circadianPhaseShiftMin`，下一轮立即按存档时钟重算并把移位延续到曲线；不按现实时间重算，也不读取停机期间的真实钟点。本部位没有 `resetOnStart` 字段。
- **异常：** `climate` 缺失或 `lightLux` 非法（非有限/负/非数字）按未提供；本部位不写 `climate`。参数在 import 时经 `lib/parameters.js` 校验：既有 10 项仍要求非空；新增 PRC 参数允许缺键/null 兜底，但显式非法值（非有限、负数或越出范围）直接抛错。计算只使用有限的仿真时刻与参数，输出再钳到 `[0, 2]` 与相位限幅。
- **无消费者时：** 未加载 `pineal` 的清单中，`interoception.sleepinessMm` 按 0 回退；根清单同时加载两者。

## 6. 未建模与未验证

**未建模：**

- 光照光谱/波长/melanopic EDI/蓝光因子；视网膜 ipRGC/瞳孔/SCN 神经通路；真实灯具/天气/纬度/太阳高度→lux 自动换算或从文本、环境描述推断光照。`climate.lightLux` 只是显式眼位环境照度输入，不自动生成，也不从室外天气或时间推算。
- 光史适应（`SRC-HEBERT-2002` 仅方向，未建敏感度漂移状态）；自由运行周期、时差、轮班、多日振荡器再授时（仅建 ±180 min 有界相位状态）；PRC 真实时长非线性（正弦形状与线性时间积分是工程近似，`SRC-CHANG-2012` 为边界）；个体 CBTmin 实测拟合（`prcCriticalHour` 是设计映射，可个体参数覆盖）。
- 褪黑素绝对浓度、分泌率、代谢清除、补充剂或药物。
- 睡眠分期、昼夜偏好、体温与心率节律；`pineal` 自身不建睡眠压力或自动入睡行为（睡眠状态与清醒睡眠压力由 `brain/sleep.ts` 独立建模）。
- 松果体钙化、肿瘤、褪黑素受体与免疫/生殖效应。

**未验证：** 没有褪黑素昼夜节律实测、光照实验、独立数据、临床验证或真实 DSH 会话验收。曲线形状、相位、振幅、固定 24 h 周期、PRC 正弦形状/线性积分、关键相位映射与默认 `prcGainMinPerHour` 折算全是 `design` 工程假设；新证据笔记均为摘要级 `results_seen`（不可称 `validated`），02:00/14:00 峰谷与 PRC 默认偏移只是模型内约定，不是人体测量或拟合。本切片未做全清单性能实测。

## 7. 证据入口

- 设计：[`2026-11-24-endocrine-axes-design.md`](../../../docs/superpowers/specs/2026-11-24-endocrine-axes-design.md)
- 模块契约测试：[`test/organs.pineal.test.mjs`](../../../test/organs.pineal.test.mjs)
- 真实 Gateway 昼夜测试：[`test/organs.endocrine-gateway.test.mjs`](../../../test/organs.endocrine-gateway.test.mjs)
- 体感消费者：[`brain`](../brain/README.md)
- S03 新证据笔记（均摘要级、results_seen，不得称 validated）：[`khalsa-2003.md`](references/notes/khalsa-2003.md)（`SRC-KHALSA-2003`，PRC Type 1 方向与核心体温最低点关键相位、峰谷 5.02 h）、[`st-hilaire-2012.md`](references/notes/st-hilaire-2012.md)（`SRC-ST-HILAIRE-2012`，1 h ~8000 lux 拟合峰谷 2.20 h，gain 折算锚点）、[`chang-2012.md`](references/notes/chang-2012.md)（`SRC-CHANG-2012`，时长-反应亚线性）、[`hebert-2002.md`](references/notes/hebert-2002.md)（`SRC-HEBERT-2002`，光史敏感性方向）、[`boivin-1996.md`](references/notes/boivin-1996.md)（`SRC-BOIVIN-1996`，低照度压缩非线性）。
