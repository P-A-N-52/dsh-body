# 可选低胰岛素响应身体预设（M6 对照）

本预设是与默认成人身体（[`body-modules.json`](../../../body-modules.json)）并列的**可选 v3 建档配方**，用于 M6 胰岛素低响应对照回放，**不修改默认身体或任何器官默认参数文件**。

## 复用参数与覆盖口径

只复用现有肝、肌胰岛素作用参数做稀疏覆盖，全部 49 个脚本、初值与体型（`75 kg / 170 cm`）与默认成人身体完全一致：

| 参数 ID | 默认值 | 本预设值 | 倍率 | 状态 | 说明 |
| --- | ---: | ---: | ---: | --- | --- |
| `liver.insulinSensitivity` | `0.5` | `0.125` | `0.25×` | `design` | 同步降低高胰岛素期肝糖储存响应与胰岛素对基础肝糖输出的直接抑制（位于 [`glycogen.parameters.json`](../../human-organs/liver/glycogen.parameters.json)，`range: [0, 2]`，`source: null`）。 |
| `muscleGlucose.insulinSensitivity` | `1.0` | `0.25` | `0.25×` | `design` | 降低高胰岛素期肌肉摄糖响应（位于 [`glucose-uptake.parameters.json`](../../human-organs/skeletal-muscle/glucose-uptake.parameters.json)，`range: [0, 5]`，`source: null`）。 |

- **同初态保证：** 在空腹静息稳态（`glucose = 90 mg/dL`、`insulinPmolL = 60 pmol/L`、`insulinRelative = 1`）下，两部位的 `insulinResponse = max(0, 1 + sensitivity × (1 − 1)) = 1` 与敏感度取值无关，因此建档后的初始 `snapshot.parts` 与默认身体逐字段一致。
- **证据等级：** `0.125` 与 `0.25` 均是 `design` 工程占位（统一将默认增益降为四分之一），**不是**从人体钳夹 `ED50` 或混合餐示踪拟合的参数，也不能称 `validated`。

## 使用与复现方法

```sh
# 1. 创建独立 v3 存档（不触碰默认或容器日常存档）
node tools/create-body.mjs organs/presets/low-insulin-response/body-create.json /tmp/dsh-body/low-insulin.state.json

# 2. 运行默认对照 vs 低响应预设的 360 min 标准餐 Gateway 对照（可加 --out 保存 JSON 快照）
node tools/verify-m6-insulin-response.mjs --out scenarios/m6-standard-meal-75g.result.json
```

实测数据快照与缺口分析见 [`scenarios/m6-standard-meal-75g.result.json`](../../../scenarios/m6-standard-meal-75g.result.json) 与 [`2026-12-06-m6-comparison-and-incretin-scope.md`](../../../docs/2026-12-06-m6-comparison-and-incretin-scope.md)。

## 当前边界（重要）

1. **已接入肝糖输出直接胰岛素抑制，但暂缺门静脉浓度梯度与 T2D 血糖自调节失效：** [`glycogen.ts`](../../human-organs/liver/glycogen.ts) 已接入基于 `pancreasEndocrine.insulinPmolL`（参考 `SRC-RIZZA-1981` `174 pmol/L`）与 `liver.insulinSensitivity / 0.5` 的直接抑制，并以 `SRC-MEVORACH-1998`（`124 mg/dL`）剥离“纯高血糖本身”抑制以免重复计数；因此 75 g 餐低响应组 0–3 h 与 0–6 h 肝糖输出均正确高于对照，而仍用外周血浆胰岛素替代门静脉高浓度，且暂未下调糖自调节 `124 mg/dL`。
2. **胰岛仅含合并肠促胰素代理，暂缺独立 GLP-1/GIP 拆分与 β 细胞衰竭：** 现有 [`insulin.ts`](../../human-organs/pancreas/insulin.ts) 已在 `glucoseGainPmolLPerMinPerMgDl = 0.085` 之上接入合并肠促胰素增益（`incretinGain = 2`，`design`），但尚未拆分 GLP-1/GIP 独立动力学，也未建模 2 型糖尿病的 β 细胞衰竭或早相分泌受损（注：M6 初版基线快照 `scenarios/m6-standard-meal-75g.result.json` 采集于接入 `incretinGain` 之前）。低响应组仍表现为随血糖略升而出现的代偿性高胰岛素，而非 β 细胞分泌衰竭。
3. **不改变默认身体与其它预设：** 女性/男性/脂质清单不会自动继承本预设；需单独使用独立存档路径启动。
