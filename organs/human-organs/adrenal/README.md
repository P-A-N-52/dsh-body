# 肾上腺（adrenal）：ACTH Hill 驱动皮质醇与醛固酮相对水平

**功能标签：** 内分泌（HPA 轴外周端与 RAAS 效应端）。

`adrenal/` 只有一个部位 `adrenal`，脚本为 `cortisol.ts`，没有动作、通知或 `transfer`，也不写其他部位。它读取轮初 `pituitary.acthPgMl`（pg/mL），按 Sigmoid Hill 响应与 `49 min`（`SRC-KEENAN-2004`，`prior`）消除半衰期积分血浆总皮质醇浓度代理 `cortisolNmolL`（单位 `nmol/L`，静息平衡 `180 nmol/L`）；另按轮初 `kidney.angiotensinIIRelative` 与 `bodyFluid.plasmaPotassiumMmolL` 积分相对醛固酮水平 `aldosteroneRelative`（初值 1，`design` 代理，不是 pg/mL 或 pmol/L）。下游消费者按 `cortisolNmolL / 180` 归一化消费：`liver`（低血糖肝糖输出缩放）、`interoception`（转成 `stressMm`）、`testes`（高皮质醇应激抑制）以及 `hypothalamusEndocrine` / `pituitary`（CRH/ACTH 负反馈）；`kidney` 读取 `aldosteroneRelative` 调节尿钠保留与尿钾排泄请求，`skin` 读取它调节汗液钠浓度。

实现状态：脚本、参数与模块契约测试已落地；当前根清单为 43 部位、39 份唯一参数文件，女性清单为 46 部位、42 份，男性清单为 45 部位、41 份；硬闭包为根与男性 15 个部位、女性 17 个部位，本切片不新增 `transfer`。`acthEc50PgMl = 26`、`maxSecretionNmolLPerMin = 10` 与 `eliminationHalfTimeMin = 49` 标为 `prior`（`SRC-KEENAN-2004`）；`referenceCortisolNmolL = 180`、`referenceActhPgMl = 12` 与 `hillExponent = 1.85` 标为 `design`。本文只描述离线模型与契约，未做真实 DSH 会话、游离皮质醇多室拟合或临床验证。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "adrenal.referenceCortisolNmolL": 185 } }
```

### cortisol.parameters.json

参数文件：[`cortisol.parameters.json`](cortisol.parameters.json)。入口及清单：[`cortisol.ts`](cortisol.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`cortisol.ts`](cortisol.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `adrenal.referenceCortisolNmolL` | `180` | `nmol/L` | `design` | 无 | — |
| `adrenal.referenceActhPgMl` | `12` | `pg/mL` | `design` | 无 | — |
| `adrenal.acthEc50PgMl` | `26` | `pg/mL` | `prior` | 无 | — |
| `adrenal.maxSecretionNmolLPerMin` | `10` | `nmol/(L·min)` | `prior` | 无 | — |
| `adrenal.hillExponent` | `1.85` | `1` | `design` | 无 | — |
| `adrenal.eliminationHalfTimeMin` | `49` | `min` | `prior` | 无 | — |
| `adrenal.aldosteroneAngiotensinIIGain` | `0.8` | `1` | `design` | 无 | — |
| `adrenal.aldosteronePotassiumGain` | `0.5` | `1/(mmol/L)` | `design` | 无 | — |
| `adrenal.aldosteroneTimeConstantMin` | `30` | `min` | `design` | 无 | — |
| `adrenal.aldosteroneMin` | `0.1` | `1` | `design` | 无 | — |
| `adrenal.aldosteroneMax` | `5` | `1` | `design` | 无 | — |
| `adrenal.referencePlasmaPotassiumMmolL` | `4` | `mmol/L` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 脚本与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `cortisol.ts` | `adrenal` | `cortisolNmolL`、`aldosteroneRelative` | 自己的轮初状态；轮初 `pituitary.acthPgMl`（未加载垂体时按 12 pg/mL）；轮初 `kidney.angiotensinIIRelative`、`bodyFluid.plasmaPotassiumMmolL`（均可选）；`io.dt` | `cortisol.parameters.json` |

- `actionTypes = []`；不读动作，不调用 `transfer` / `notify`。
- `pituitary` 是可选部位：未加载时 `acthPgMl` 按 12 pg/mL 回退。已加载但 `acthPgMl` 缺失、非数值、非有限或为负时抛错，本轮不写状态。`kidney` 未加载或 `angiotensinIIRelative` 缺失按 1；`bodyFluid` 未加载或 `plasmaPotassiumMmolL` 缺失按参考血钾 4.0 mmol/L；已加载且字段存在但非数值、非有限或为负时抛错，本轮不写状态。
- 皮质醇已全面统一为纯物理单位 `cortisolNmolL`（`nmol/L`），代码已移除旧相对字段回退；旧档不再读取相对字段偏差，缺字段按 `180 nmol/L` 起步。旧档缺 `aldosteroneRelative` 时按初值 1 起步。

## 2. 字段与单位

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `cortisolNmolL` | `nmol/L` | 血浆总皮质醇浓度代理，范围 `[0, 800]`，`180 nmol/L` 为静息参考基线（约 6% 游离量级对齐 Keenan 2004 24 h 游离均值 `11.5 nmol/L`）。未拆分快相游离皮质醇双室（1.8/4.1 min）或 CBG 结合动态 |
| `aldosteroneRelative` | `1` | 醛固酮相对水平代理，初值 1，钳到 `[aldosteroneMin, aldosteroneMax]`（默认 0.1–5）；每轮按 AngII 与血钾目标一阶滞后。不是血浆/尿液醛固酮实测浓度（pg/mL 或 pmol/L）、分泌率或临床分级 |

初值 `{ cortisolNmolL: 180, aldosteroneRelative: 1 }`；字段都是 `absolute`，JSON-safe。

## 3. 方程与参数

设 `prevCortisol` 为轮初浓度，`ACTH = pituitary.acthPgMl`（未加载按 12），`k = ln(2) / 49`：

```text
hill(a) = a <= 0 ? 0 : a^n / (EC50^n + a^n)          (EC50 = 26 pg/mL, n = 1.85)
basalSecretion = max(0, (180 × k − maxSec × hill(12)) / (1 − hill(12)))
secretion = basalSecretion + (maxSec − basalSecretion) × hill(ACTH)
steadyTarget = secretion / k
cortisolNmolL = clamp(steadyTarget + (prevCortisol − steadyTarget) × 2^(−dtMin / 49), 0, 800)
```

在 `ACTH = 12 pg/mL` 且 `prevCortisol = 180` 时，分泌与清除代数精确平衡，`cortisolNmolL` 保持精确 `180 nmol/L`。

醛固酮相对水平（全部 `design`，不是实测激素浓度）设轮初 `AngII = kidney.angiotensinIIRelative`（缺省 1）、`K = bodyFluid.plasmaPotassiumMmolL`（缺省参考 4.0 mmol/L）、`prevAldo` 为轮初水平：

```text
aldoTarget = clamp(1 + aldosteroneAngiotensinIIGain × (AngII − 1)
                     + aldosteronePotassiumGain × (K − referencePlasmaPotassiumMmolL),
                   aldosteroneMin, aldosteroneMax)
aldosteroneRelative = prevAldo + (1 − exp(−dtMin / aldosteroneTimeConstantMin)) × (aldoTarget − prevAldo)
```

默认增益 0.8（AngII）、0.5（血钾），时间常数 30 min，钳位 `[0.1, 5]`。`kidney` 未加载或 `angiotensinIIRelative` 缺失按 1；`bodyFluid` 未加载或 `plasmaPotassiumMmolL` 缺失按 4.0 mmol/L；已加载且字段存在但非数值、非有限或为负时抛错使本轮不写；旧状态缺 `aldosteroneRelative` 时按 1 起步。ACTH 轴仍只写皮质醇，醛固酮不再受 ACTH 直接驱动；不建肾素直读、血容量直接输入、醛固酮清除曲线或临床分级。方向参考 Rogacz 1987、Tsilosani 2022、Dreier 2020/2021 与 Ivashkin 2026 笔记，只支撑 AngII/血钾促进醛固酮的方向，不支撑本增益或时间常数。

同目录参数（`owner: adrenal`）：

| 参数 ID | 默认值 | 单位 | 状态 | 来源与说明 |
| --- | ---: | --- | --- | --- |
| `adrenal.referenceCortisolNmolL` | 180 | `nmol/L` | `design` | `SRC-KEENAN-2004`；总皮质醇静息参考基线 |
| `adrenal.referenceActhPgMl` | 12 | `pg/mL` | `design` | `SRC-HORROCKS-1990`；与垂体静息 ACTH 对齐 |
| `adrenal.acthEc50PgMl` | 26 | `pg/mL` | `prior` | `SRC-KEENAN-2004`（n=32 去卷积 EC50 = 26 ± 2.4 ng/L SE） |
| `adrenal.maxSecretionNmolLPerMin` | 10 | `nmol/(L·min)` | `prior` | `SRC-KEENAN-2004`（n=32 最大效能 10 ± 1.8 nmol/(L·min) SE） |
| `adrenal.hillExponent` | 1.85 | `1` | `design` | `source: null`；Sigmoid Hill 陡度代理 |
| `adrenal.eliminationHalfTimeMin` | 49 | `min` | `prior` | `SRC-KEENAN-2004`（n=32 总皮质醇消除 t½ = 49 ± 2.4 min SE） |
| `adrenal.aldosteroneAngiotensinIIGain` | 0.8 | `1` | `design` | 方向参考 Rogacz 1987 等；`source: null` |
| `adrenal.aldosteronePotassiumGain` | 0.5 | `1/(mmol/L)` | `design` | 方向参考 Dreier 2020/2021 等；`source: null` |
| `adrenal.aldosteroneTimeConstantMin` | 30 | `min` | `design` | — |
| `adrenal.aldosteroneMin` | 0.1 | `1` | `design` | — |
| `adrenal.aldosteroneMax` | 5 | `1` | `design` | — |
| `adrenal.referencePlasmaPotassiumMmolL` | 4 | `mmol/L` | `design` | — |

## 4. 消费者与负反馈

`liver`、`interoception`、`testes`、`hypothalamusEndocrine` 与 `pituitary` 均通过 `ratio = cortisolNmolL / 180` 消费皮质醇信号；旧相对字段不是本次兼容承诺。`aldosteroneRelative` 由 `kidney` 读取（尿钠保留因子与尿钾排泄因子）与 `skin` 读取（汗液钠浓度调节）。下游器官下一轮才读到本轮新写出的相对水平。

## 5. 未建模与未验证

**未建模：** 游离皮质醇双快时间尺度（1.8 / 4.1 min）、CBG 动态饱和、肾上腺髓质、免疫与疾病模型；外周脉冲仅平滑反映上游 CRH/CAR/交感变化。醛固酮只建相对水平代理，不建 ACTH 对醛固酮的直接驱动、肾素直读、血容量直接输入、真实醛固酮 pg/mL/pmol/L 浓度/清除曲线、肾小管分段、血压或临床分级。

**未验证：** 虽皮质醇部分参数标 `prior`（`SRC-KEENAN-2004`），但整体闭环、稳态反解与下游比例系数仍为 `design`；新增 6 项醛固酮参数全部 `design`、`source: null`，方向笔记只支撑定性方向，未做真实 DSH 会话或独立临床验证，不称 `validated`。

## 6. 证据入口

- 文献笔记：[`references/notes/keenan-2004.md`](references/notes/keenan-2004.md)（`SRC-KEENAN-2004`）与 [`../brain/references/notes/horrocks-1990.md`](../brain/references/notes/horrocks-1990.md)
- 醛固酮方向笔记（2026-12-20 新登记，均只支撑方向）：[`references/notes/rogacz-1987.md`](references/notes/rogacz-1987.md)（`SRC-ROGACZ-1987`，限钠/高盐 ± 依那普利与 AngII 输注）、[`references/notes/tsilosani-2022.md`](references/notes/tsilosani-2022.md)（`SRC-TSILOSANI-2022`）、[`references/notes/dreier-2020.md`](references/notes/dreier-2020.md)（`SRC-DREIER-2020`，正常血压男性 25 人交叉）、[`references/notes/dreier-2021.md`](references/notes/dreier-2021.md)（`SRC-DREIER-2021`）、[`references/notes/ivashkin-2026.md`](references/notes/ivashkin-2026.md)（`SRC-IVASHKIN-2026`）；详见登记簿与各笔记的边界说明，不支撑绝对浓度或模型参数拟合。
- 设计：[`2026-11-26-reproductive-lactation-reward-endocrine-design.md`](../../../docs/superpowers/specs/2026-11-26-reproductive-lactation-reward-endocrine-design.md)
- 模块契约与轴测试：[`test/organs.adrenal.test.mjs`](../../../test/organs.adrenal.test.mjs)、[`test/organs.endocrine-gateway.test.mjs`](../../../test/organs.endocrine-gateway.test.mjs)
