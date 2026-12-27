# 胰腺内分泌（pancreasEndocrine）：血浆胰岛素（pmol/L）与胰高血糖素相对信号

**功能标签：** 内分泌（葡萄糖调节代理）。

`pancreasEndocrine` 读取轮初血浆葡萄糖浓度代理，写入血浆胰岛素绝对浓度代理 `insulinPmolL`（单位 `pmol/L`，静息基准 `60 pmol/L`）与低血糖反调节信号 `glucagonRelative`（单位 `1`）。`insulinPmolL` 在体内按 Michaelis-Menten 可饱和清除 ODE（参考 Thorsteinsson 1985 正常人可饱和半饱和尺度 `Km = 3890 pmol/L`）积分，由各下游摄糖部位（`muscleGlucose`、`liver`、`smallIntestine`）通过 `insulinPmolL / 60` 归一化消费；`glucagonRelative` 在血糖低于参考值 `90 mg/dL` 时温和升高，跌破反调节阈值 `68 mg/dL` 后叠加陡增增益，由 `liver` 与 `kidneyGluconeogenesis` 消费。

实现状态：胰腺脚本、参数与模块契约测试已落地；葡萄糖浓度、肌肉/肝摄糖请求与肝糖原释放的耦合、三清单注册均已接入，当前根清单为 49 个部位、44 份唯一参数文件（女性清单 52 个部位、47 份，男性清单 51 个部位、46 份）。本页参数均为 `design`；尚未做真实 DSH 会话验收或独立人体餐后曲线验证。

[膳食脂质预设](../../presets/human-lipid/README.md)另加载独立部位 [`pancreasExocrine`](exocrine.md)，由小肠脂质负荷产生有效脂肪酶信号，其覆盖 ID、单位和参数文件默认值见外分泌说明。不会替换本页的 `pancreasEndocrine`；预设内脂肪库另消费 `insulinPmolL` 调节脂质储存与净动员。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

示例（只合并这一小段，数值仅用于演示）：

```json
{ "parameters": { "pancreasEndocrine.referenceGlucoseMgDl": 92 } }
```

### exocrine.parameters.json

参数文件：[`exocrine.parameters.json`](exocrine.parameters.json)。入口及清单：[`exocrine.ts`](exocrine.ts)（[可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`exocrine.ts`](exocrine.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `pancreasExocrine.maxLipaseActivityU` | `3` | `LAU` | `design` | 无 | — |
| `pancreasExocrine.mealHalfG` | `1` | `g` | `design` | 无 | — |

### insulin.parameters.json

参数文件：[`insulin.parameters.json`](insulin.parameters.json)。入口及清单：[`insulin.ts`](insulin.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`insulin.ts`](insulin.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `pancreasEndocrine.referenceGlucoseMgDl` | `90` | `mg/dL` | `design` | 无 | — |
| `pancreasEndocrine.insulin.basalPmolL` | `60` | `pmol/L` | `design` | 无 | — |
| `pancreasEndocrine.insulin.glucoseGainPmolLPerMinPerMgDl` | `0.085` | `pmol/(L·min·mg/dL)` | `design` | 无 | — |
| `pancreasEndocrine.insulin.incretinGain` | `2` | `1` | `design` | 无 | — |
| `pancreasEndocrine.insulin.clearanceKmPmolL` | `3890` | `pmol/L` | `design` | 无 | — |
| `pancreasEndocrine.insulin.clearanceVmaxPmolLPerMin` | `274` | `pmol/(L·min)` | `design` | 无 | — |
| `pancreasEndocrine.insulin.maxPmolL` | `900` | `pmol/L` | `design` | 无 | — |
| `pancreasEndocrine.glucagon.hypoglycemiaThresholdMgDl` | `68` | `mg/dL` | `design` | 无 | — |
| `pancreasEndocrine.glucagon.glucoseGainPerMgDl` | `0.02` | `1/(mg/dL)` | `design` | 无 | — |
| `pancreasEndocrine.glucagon.counterregGainPerMgDl` | `0.06` | `1/(mg/dL)` | `design` | 无 | — |
| `pancreasEndocrine.glucagon.responseHalfTimeMin` | `10` | `min` | `design` | 无 | — |
| `pancreasEndocrine.glucagon.maxRelative` | `5` | `1` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 脚本与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `insulin.ts` | `pancreasEndocrine` | `insulinPmolL`、`glucagonRelative` | 轮初 `glucose.concentrationMgDl`；可选轮初 `smallIntestine.incretinRelative`；自己的轮初 `insulinPmolL` / `glucagonRelative`；`io.dt` | `insulin.parameters.json` |

- 无动作、无 transfer、无通知；不写葡萄糖、小肠、肌肉或肝，也不搬任何胰岛素/胰高血糖素质量。
- 餐后肠促胰素反馈（首轮最小切片，`design`）：软读轮初 `smallIntestine.incretinRelative`（合并 GLP-1/GIP 餐后无量纲代理；未加载或旧档缺失该字段回退 `1`，非法值抛错），仅在 `G >= 90 mg/dL` 时按 `1 + incretinGain × max(0, incretinRelative − 1)` 放大高糖分泌斜率；将 `pancreasEndocrine.insulin.incretinGain` 设为 `0` 可完全关闭并逐位复现既有行为。首轮不扩展到胰高血糖素、胃排空、饱腹或药理剂量。
- 三类消费者：`muscleGlucose` 与 `liver` 各自用 `I = insulinPmolL / 60` 计算摄糖请求（肌肉敏感度 1.0、肝 0.5），`liver` 同时用 `insulinPmolL` 直接抑制基础肝糖输出，`smallIntestine` 在高血糖碳水梯度读 `I`（当前灵敏度 0）；`liver` 与 `kidneyGluconeogenesis` 读 `glucagonRelative` 放大内源升糖。

## 2. 字段与单位

所有字段均为 `absolute`。

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `insulinPmolL` | `pmol/L` | 血浆胰岛素浓度代理（空腹 90 mg/dL 静息稳态精确保持 `60 pmol/L`，保护上限 `900 pmol/L`）；下游通过 `I = insulinPmolL / 60` 消费。不是 C-peptide 或临床实验室个体测定 |
| `glucagonRelative` | `1` | 轮末写入的无量纲相对胰高血糖素信号，供下一轮 `liver` 与 `kidneyGluconeogenesis` 使用；初值 1，不是 pg/mL |

时间原点：本轮轮末写出的两个值供下一轮下游读取；代码已移除旧相对字段兼容回退，全面以 `insulinPmolL`（`pmol/L`）为准。

## 3. 方程与参数

设 `G = glucose.concentrationMgDl`（未加载按 90），`inc = smallIntestine.incretinRelative`（未加载或缺失按 1），`dtMin = max(0, io.dt / 60)`：

```text
basalSecretion = clearanceVmax × basalPmolL / (clearanceKm + basalPmolL)
incretinMultiplier = 1 + max(0, incretinGain) × max(0, inc − 1)
secretion = G >= 90
  ? basalSecretion + glucoseGain × incretinMultiplier × (G − 90)
  : max(0, basalSecretion × max(0, (G − 45) / 45))

// RK2 亚步积分（每步 <= 0.5 min，clamp [0, maxPmolL]）：
dC/dt = secretion − clearanceVmax × C / (clearanceKm + C)

deepDrop = max(0, hypoglycemiaThresholdMgDl − G)   // 68 mg/dL 阈值
glucagonTarget = clamp(1 + glucoseGainPerMgDl × (90 − G) + counterregGainPerMgDl × deepDrop, 0, maxRelative)
H_next = glucagonTarget + (H − glucagonTarget) × 2^(−dtMin / responseHalfTimeMin)
```

- `G = 90`、初值 `insulinPmolL = 60`、`glucagonRelative = 1` 时，即使存在 `inc > 1`，因 `(G − 90) = 0` 仍精确维持 `secretion = basalSecretion` 与 `60 pmol/L` 稳态（严格葡萄糖依赖性，不诱发空腹或低血糖胰岛素过冲）。
- 静脉输注葡萄糖绕过小肠（`inc = 1`）或参数覆盖 `pancreasEndocrine.insulin.incretinGain = 0` 时，`incretinMultiplier = 1`，完全回退为纯高糖 GSIS 既有行为。
- 口服碳水/混合餐期间 `inc > 1` 与 `G > 90` 同时成立时，高糖分泌斜率受 `incretinMultiplier` 放大，反映人体口服 vs 等血糖静注的肠促胰素效应（`SRC-NAUCK-1986`、`SRC-NAUCK-1986B`、`SRC-BAGGER-2011`、`SRC-NAUCK-1993`、`SRC-GASBJERG-2019/2020`）；不拆分 GLP-1 与 GIP 独立增益系数。
- 跌破 `68 mg/dL` 低血糖反调节阈值后，额外叠加 `0.06 / (mg/dL)` 陡增反调节增益加速动员肝释放与肾糖异生。

| 参数 ID | 默认值 | 单位 | 状态 | 来源与说明 |
| --- | ---: | --- | --- | --- |
| `pancreasEndocrine.referenceGlucoseMgDl` | 90 | `mg/dL` | `design` | 与 `glucose.baselineConcentrationMgDl` 对齐的稳态参考血糖 |
| `pancreasEndocrine.insulin.basalPmolL` | 60 | `pmol/L` | `design` | 空腹静息基础血浆胰岛素浓度代理 |
| `pancreasEndocrine.insulin.glucoseGainPmolLPerMinPerMgDl` | 0.085 | `pmol/(L·min·mg/dL)` | `design` | 纯高糖刺激分泌斜率 |
| `pancreasEndocrine.insulin.incretinGain` | 2 | `1` | `design` | 餐后合并 GLP-1/GIP 葡萄糖依赖性倍增增益（`SRC-BAGGER-2011` 方向/量级参考；设 `0` 关闭） |
| `pancreasEndocrine.insulin.clearanceKmPmolL` | 3890 | `pmol/L` | `design` | 可饱和清除半饱和常数（量级参考 Thorsteinsson 1985 3.89 nmol/L；design） |
| `pancreasEndocrine.insulin.clearanceVmaxPmolLPerMin` | 274 | `pmol/(L·min)` | `design` | 血浆室表观最大饱和清除速率 |
| `pancreasEndocrine.insulin.maxPmolL` | 900 | `pmol/L` | `design` | 浓度保护上限 |
| `pancreasEndocrine.glucagon.hypoglycemiaThresholdMgDl` | 68 | `mg/dL` | `design` | 低血糖反调节陡增门槛（量级参考 Cryer 阶梯钳夹；design） |
| `pancreasEndocrine.glucagon.glucoseGainPerMgDl` | 0.02 | `1/(mg/dL)` | `design` | 低于 90 mg/dL 的温和斜率 |
| `pancreasEndocrine.glucagon.counterregGainPerMgDl` | 0.06 | `1/(mg/dL)` | `design` | 跌破 68 mg/dL 的反调节增益 |
| `pancreasEndocrine.glucagon.responseHalfTimeMin` | 10 | `min` | `design` | 胰高血糖素一阶半衰期 |
| `pancreasEndocrine.glucagon.maxRelative` | 5 | `1` | `design` | 目标上限 |

## 4. 消费者（`I = insulinPmolL / 60`）与时序

`liver`、`muscleGlucose` 与 `smallIntestine` 在本轮轮初读取 `pancreasEndocrine.insulinPmolL` 并除以 `60` 换算为无量纲归一化因子 `I`（未加载胰腺时回退 `1`；已加载但 `insulinPmolL` 缺失、非有限或为负时抛错）；`liver` 与 `kidneyGluconeogenesis` 读取 `glucagonRelative`。其余结算、质量守恒与轮次滞后边界保持不变。

`insulinPmolL` 不统一缩放一个“总清除量”，而是由各组织按 `I = insulinPmolL / 60` 归一化后各自使用。设 `E = max(0, glucose.excessMassG)`、`dtMin = io.dt / 60`：

```text
肌肉请求 = muscleGlucose.maxUptakeRateGPerMin
         × (E / (E + muscleGlucose.halfMaxExcessG))
         × (1 + 1.0 × (I − 1))
         × dtMin

肝储存请求 = min(
  liver.maxUptakeRateGPerMin
  × (E / (E + liver.halfMaxExcessG))
  × (1 + 0.5 × (I − 1))
  × dtMin,
  max(0, liver.glycogenCapacityG − (liver.glycogenG + liver.storageG))
)
```

`glucose` 只保留自己的清除与结算，清除分两项（完整公式与质量守恒账见[葡萄糖 README](../../human-compartments/glucose/README.md) §3）：

```text
basalDisposedG  = min(M_start, basalConsumptionGPerMin × dtMin × clamp(C_start / 50, 0, 1))
                （非胰岛素依赖基础利用，脑/红细胞等；空腹稳态 0.12 g/min 与肝肾基础输出平衡）
excessDisposedG = E × (1 − 2^(−dtMin / residualDisposalHalfTimeMin))   （与 I 无关）
D = min(M_start, basalDisposedG + excessDisposedG)
M_after = M_start − D
X = min(max(0, kidneyGlucose.excretionRequestG), M_after)
L_paid = min(liver.storageRequestG, max(0, liver.glycogenCapacityG − liver.glycogenG − liver.storageG), M_after − X)
U_paid = min(muscleGlucose.uptakeRequestG, M_after − X − L_paid)
write.glucoseMassG = M_after     （不再把 paid 加回 write 值）
write.disposedGlucoseG = D
write.excessMassG = E
```

Gateway 先应用 write，再把本轮 transfer 按 transfer 对键排序后逐笔应用（`gateway/operations.js`）：`glucose` 的三个出口等价于肾糖 `X` → 肝储存 `L_paid` → 肌摄糖 `U_paid` 的目标名顺序；余额不足时后结算者被钳位，质量守恒仍逐轮成立（`M_start = M_final + (D + Σ paid)`）。总清除量是肌肉请求、肝请求与 `glucose` 自身清除的涌现结果，不再承诺与旧的中央分配模型逐位一致。

- `I = 1` 时两部位响应都为 1；`I = 2` 时肌肉响应 2、肝响应 1.5；`I = 0` 时肌肉响应 0、肝响应 0.5。敏感度差异让同样信号下肌肉摄糖增加多于肝，但不是“胰岛素依赖/非依赖组织”的实测分区。
- `glucose.apparentDisposalHalfTimeMin` 已更名为 `glucose.residualDisposalHalfTimeMin`（值仍 60），只用于 `glucose` 自身残余清除（脑/红细胞等，与胰岛素无关）；肌肉与肝的摄糖效率由各自参数文件中的 `maxUptakeRateGPerMin`、`halfMaxExcessG` 与 `insulinSensitivity` 决定。
- `disposedGlucoseG` 是本轮 `glucose` 自身清除合计（非胰岛素依赖基础利用 + 超基线残余清除），不区分具体组织去向，也不表示胰岛素依赖或非依赖的组织分区。肌摄糖实际支付 `U_paid` 另记在 `muscleGlucose.uptakeG`，肝储存实际支付 `L_paid` 另记在 `liver.storageG`，肝释放另记在 `liver.outputG`。浓度仍用轮初质量计算；本轮清除与到账只改变轮末质量，下一轮浓度才反映。
- `H = glucagonRelative` 只影响肝释放，不参与两部位的摄糖请求，也不缩放 `glucose` 的残余清除。肝读取轮初 `G = concentrationMgDl` 与 `H`，按连续抑制模型释放：基础输出率受高血糖/高胰岛素联合饱和项压低，另加低血糖缺口增益与胰高血糖素增益，再乘皮质醇与交感乘子后钳到 `maxOutputRateGPerMin` 并受糖原存量限制；完整存量和时序见[肝 README](../liver/README.md) §3–§4。肾糖排泄与肝释放是独立薄切片，不在本信号的质量账内。

## 5. 默认轮次时序

一次摄入沿用第 1 轮入胃、第 2 轮胃排入小肠、第 3 轮首次吸收；第 4 轮葡萄糖写出首次高浓度读数与 `excessMassG`，但胰腺轮初仍读旧值 90 mg/dL：

1. 第 4 轮：胰腺写 `I = 1`；`glucose` 写出 `E > 0`，并按自身残余清除开始下降。
2. 第 5 轮：胰腺读到高浓度，写出 `I > 1`；`muscleGlucose` 与 `liver` 读到第 4 轮的 `E` 和 `I = 1`，写出首批摄糖请求。
3. 第 6 轮：`glucose` 按“肾 → 肝 → 肌”结算首批请求，实际支付进入 `uptakeG` / `storageG`；同一轮两部位读第 5 轮升高的 `I`，写出增强请求。
4. 第 7 轮：增强后的请求到账；第 8 轮两部位把在途量并入糖原。存在逐层一轮的快照滞后，不存在同轮“血糖升 → 胰岛素升 → 摄糖升”的代数环。

低血糖方向：`glucose` 写出低浓度后，`liver` 下一轮读到低浓度即按 `H = 1` 的 1 g/min 基线释放（无胰腺时）；有胰腺时，`pancreasEndocrine` 也按该低浓度写出 `H > 1`，`liver` 再下一轮读到高信号并按比例放大释放。`liver` 当轮自己发起 transfer，提交后 `glucoseMassG` 回升，浓度下一轮才体现；存量耗尽后释放为 0。肝释放只读轮初快照，但肝自己持有糖原，当轮即可转出，不存在摄糖请求那样的“请求—结算”滞后。

## 6. 缺失、异常与旧档

必须区分“上游按设计未接入”和“已接入但异常”：

- **自定义清单没有 `pancreasEndocrine`：** `muscleGlucose`、`liver` 与 `smallIntestine` 按 `I = 1`、`H = 1` 回退；`glucose` 的自身残余清除不受影响。
- **旧根存档只有历史相对字段：** 代码已统一移除旧字段兼容回退，全面以 `insulinPmolL`（`pmol/L`）为准；缺失 `insulinPmolL` 时直接按基线 `60 pmol/L` 起步。
- **已加载 `glucose` 但读数异常：** 缺 `concentrationMgDl`、非有限或为负时抛错，让本轮失败并暴露错误。

根清单（`body-modules.json`）当前为 49 个部位、44 份唯一参数文件（女性 52 / 47、男性 51 / 46）。

## 7. 证据入口

- 脚本头注释：[`insulin.ts`](insulin.ts)
- 餐后肠促胰素人体试验笔记：[`references/notes/nauck-1986.md`](references/notes/nauck-1986.md)（`SRC-NAUCK-1986`）、[`references/notes/nauck-1986b.md`](references/notes/nauck-1986b.md)（`SRC-NAUCK-1986B`）、[`references/notes/bagger-2011.md`](references/notes/bagger-2011.md)（`SRC-BAGGER-2011`）、[`references/notes/toft-nielsen-2001.md`](references/notes/toft-nielsen-2001.md)（`SRC-TOFTNIELSEN-2001`）、[`references/notes/nauck-1993.md`](references/notes/nauck-1993.md)（`SRC-NAUCK-1993`）、[`references/notes/gasbjerg-2019.md`](references/notes/gasbjerg-2019.md)（`SRC-GASBJERG-2019`）、[`references/notes/gasbjerg-2020.md`](references/notes/gasbjerg-2020.md)（`SRC-GASBJERG-2020`）；非人体动物实验 [`SRC-MOJSOV-1987`](../references/source-index.csv) 已单列 `excluded`
- Dalla Man 2007 笔记：[`../../human-compartments/glucose/references/notes/dalla-man-2007.md`](../../human-compartments/glucose/references/notes/dalla-man-2007.md)
- 共享来源登记簿：[`../references/source-index.csv`](../references/source-index.csv)
- 设计：[`docs/superpowers/specs/2026-11-22-pancreas-insulin-design.md`](../../../docs/superpowers/specs/2026-11-22-pancreas-insulin-design.md)、[肝糖原/胰高血糖素设计](../../../docs/superpowers/specs/2026-11-23-liver-glycogen-design.md)、[各部位自主摄糖设计](../../../docs/superpowers/specs/2026-11-24-tissue-uptake-design.md) 与 [M6 对比与肠促胰素最小范围](../../../docs/2026-12-06-m6-comparison-and-incretin-scope.md)
- 消费者：[`liver` README](../liver/README.md) §3–§4、[`muscleGlucose` README](../skeletal-muscle/README.md) §6 与 [`glucose` README](../../human-compartments/glucose/README.md) §3

`SRC-DALLAMAN-2007` 只作结构背景：p.1742 §III.B 与式 (3) 的血浆/肝两室胰岛素动力学，p.1744 §III.C.4 与式 (26) 的葡萄糖驱动分泌，p.1744–1745 §III.C.3 的胰岛素依赖与非依赖组织利用，p.1748 的平均模型说明。当前的一阶目标响应、0.02 增益、10 min 半时、5 倍上限以及肠促胰素增益 `incretinGain = 2` 都不是原文直接标定或拟合结果，全部保持 `design`，不能称 `fitted_dev`、`validated`、正常餐后胰岛素/胰高血糖素曲线或个体预测。

## 8. 未建模与未验证

- 已建胰岛素绝对浓度、饱和清除与最小合并 GLP-1/GIP 餐后葡萄糖依赖性 β 细胞反馈；不建 GLP-1 与 GIP 分开系数、药理剂量（GLP-1 RA）、GLP-1 抑制胰高血糖素/胃排空/饱腹、C-peptide、门静脉首过梯度、α/β 细胞相互抑制、受体或胞内信号、肝糖异生、脂肪组织分区、肌糖原容量上限、静息糖原周转或慢速组织隔室。
- 不建胰岛素抵抗、脂肪组织摄糖、自动行为或药物作用；`glucagonRelative` 不换算成实测浓度，也不受本轮肠促胰素信号改写。
- 无激素 transfer，不搬质量；`insulinPmolL / 60` 只被肌肉与肝各自用于计算摄糖请求（及肝直接抑制 HGO），`glucagonRelative` 只放大肝糖原释放；`glucose` 的自身残余清除与两者无关。肾糖排泄由独立薄切片处理，与本信号不互相替代；肝释放受存量限制，耗尽后不会凭空升糖。
- 模块与离线 Gateway 测试不等于真实 DSH 实机验收、独立生理数据验证、临床验证或个体预测；全部肠促胰素参数均标 `design`，非 `validated`。
