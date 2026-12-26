# 免疫（immune）：最小炎症发热驱动

**功能标签：** 免疫/体温（最小炎症发热驱动薄切片）。

本目录目前只有一个部位 `feverDrive`，脚本为 [`fever-drive.ts`](fever-drive.ts)，没有 `transfer`、通知或对其他器官的读取。它用显式结构化动作 `set_inflammation` 设置炎症目标 `severity`（0–1，0 清除；可选 `durationMin` 定时到点清零），经一阶半时动力学得到归一化致热驱动 `pyrogenicDrive`，再线性缩放为发布通道 `setpointOffsetC`（°C 温差，非负有限）。时间原点：`inflammationSeverity` 是轮末命令目标（非实测严重度），`inflammationRemainingMin` 是轮末剩余仿真分钟（0 表示持续或已到期），`pyrogenicDrive` 是轮末 0–1 归一化驱动（非细胞因子/PGE2 浓度），`setpointOffsetC` 是轮末发布输出。已发布读数仅供其他部位经 `io.readPublished('feverDrive')` 采用，禁止直读本部位：`thermoregulation` 采用 `setpointOffsetC`，`interoception` 只读 `pyrogenicDrive` 作疼痛炎症分量（design，不新增通知或自动行为）。

实现状态：脚本、3 项参数（`fever-drive.parameters.json`）与 8 篇证据笔记已落地；根 / 女性 / 男性 / human-lipid 预设 / low-insulin-response 镜像清单均追加该脚本，`thermoregulation` 从下一轮起经 `io.readPublished('feverDrive')` 采用其发布值，`interoception` 自 M98 起只经 `io.readPublished('feverDrive')` 读取 `pyrogenicDrive` 作为疼痛炎症分量（默认上限 40 mm，design）。动作不加入 `TRANSLATABLE_ACTION_TYPES`，只能经 `POST /actions` / `body_act` 结构化直传；非法载荷在域内忽略（状态不变）。本目录只覆盖显式最小发热驱动，`systems/immune/README.md` 仍是 legacy evidence only，指向本目录。证据多仅摘要、非独立人体定量验证，参数无 `validated`。

<!-- organ-parameters:start -->
## 个体可自定义参数与默认值

先停止 Gateway，备份该身体实际的 `body-state.json`，将要改的 ID 合并到存档顶层 `parameters`（[稀疏覆盖示例](../../../CONTRIBUTING.md#个体参数覆盖示例)），随后重启。没有覆盖的键沿用参数 JSON 的基础默认（直接覆盖读取例外见下）；不要为个体修改仓库 JSON。覆盖在模块加载时生效，已有存量、周期等不会因此自动重置。

表中“体重缩放”指参数值是否在对应脚本按 `profile.weightKg / 75` 缩放；带参数 ID 的缩放遇到显式数值覆盖时不重复缩放。“无”不表示整个公式与体重或其他模块无关。`status` 是 JSON 的证据标签；`range` 是元数据，模块并不统一强制校验。不要把输出字段、保留键或诊断代理当成独立临床调节项。

### fever-drive.parameters.json

参数文件：[`fever-drive.parameters.json`](fever-drive.parameters.json)。入口及清单：[`fever-drive.ts`](fever-drive.ts)（[默认](../../../body-modules.json) / [女性](../../../body-modules.female.json) / [男性](../../../body-modules.male.json) / [可选清单 human-lipid](../../presets/human-lipid/body-modules.json)）。读取脚本：[`fever-drive.ts`](fever-drive.ts)。

| 完整参数 ID | 基础默认 | 单位 | status | 体重缩放 | 使用条件或限制 |
| --- | ---: | --- | --- | --- | --- |
| `feverDrive.maxSetpointOffsetC` | `1.5` | `°C` | `design` | 无 | — |
| `feverDrive.riseHalfTimeMin` | `45` | `min` | `design` | 无 | — |
| `feverDrive.decayHalfTimeMin` | `90` | `min` | `design` | 无 | — |

<!-- organ-parameters:end -->

## 1. 脚本、动作与读写关系

| 脚本 | 部位 id | 写什么 | 读什么 | 参数文件 |
| --- | --- | --- | --- | --- |
| `fever-drive.ts` | `feverDrive` | `inflammationSeverity`、`inflammationRemainingMin`、`pyrogenicDrive`、`setpointOffsetC`（发布通道） | 自身上一轮状态；`io.actions`（`set_inflammation`）；`io.dt` | `fever-drive.parameters.json` |

- `actionTypes = ['set_inflammation']`；无 `transfer`、无 `notify`、无 `resetOnStart`。
- 动作载荷：`severity` 必填有限数且 `0 ≤ severity ≤ 1`（0 清除）；`durationMin` 可选有限数且 `≥ 0`（省略或 0 表示持续，`> 0` 表示定时到点清零）。缺字段、非有限数、字符串、越界值为非法动作，整条忽略；同轮多个合法动作按 `io.actions` 顺序最后者覆盖（不累加不叠加），非法动作不覆盖此前合法动作。
- 只读自身，不读其他器官；`thermoregulation` 下一轮经 `io.readPublished('feverDrive')?.setpointOffsetC` 采用一次（上一成功轮实际提交值，缺省 0，发布恢复遵 Gateway 规则）；`interoception` 只经 `io.readPublished('feverDrive')?.pyrogenicDrive` 读上一成功提交发布值用于 `painMm` 炎症分量（`painInflammatoryMaxMm = 40`，design；重启/未发布按 0；禁止直读 `feverDrive`）。其他器官不得直读 `feverDrive`。
- 不新增 `transfer`、水账或 HPA/自主神经/心率/困倦接线；M98 只增加 `interoception` 的已发布读取消费者，不新增字段、动作或通知。

## 2. 字段与单位

四个字段均为 `absolute`，初值全 0：

| 字段 | 单位 | 含义 |
| --- | --- | --- |
| `inflammationSeverity` | `1` | 轮末命令目标 0–1（0 = 清除）；初始 0；动作轮按最后合法动作更新；不是临床严重度分级 |
| `inflammationRemainingMin` | `min` | 轮末剩余仿真分钟（轮初减 `dtMin`）；初始 0；动作设置；0 表示持续或已到期（看 `inflammationSeverity`） |
| `pyrogenicDrive` | `1` | 轮末归一化驱动 0–1；初始 0；半时演进；不是细胞因子/PGE2 浓度 |
| `setpointOffsetC` | `°C` | 轮末发布输出；初始 0；非负有限；`thermoregulation` 下轮经 `readPublished` 一次采用 |

## 3. 方程与参数

设轮初自身状态 `prev`、`dtMin = io.dt / 60`、参数 `maxSetpointOffsetC = 1.5 °C`、`riseHalfTimeMin = 45 min`、`decayHalfTimeMin = 90 min`：

```text
target = clamp(prev.inflammationSeverity, 0, 1)
remaining = max(0, prev.inflammationRemainingMin)
prevDrive = clamp(prev.pyrogenicDrive, 0, 1)
(1) 若 dtMin > 0 且 remaining > 0：
      remaining = remaining − dtMin
      若 remaining <= 0：remaining = 0；target = 0        // 脉冲到期，只清目标
(2) 对 io.actions 中每条合法 set_inflammation（按顺序）：
      target = severity
      remaining = durationMin > 0 ? durationMin : 0       // 省略/0 = 持续
(3) 若 dtMin > 0：
      halfTime = target > prevDrive ? riseHalfTimeMin : decayHalfTimeMin
      nextDrive = target + (prevDrive − target) × 2^(−dtMin / halfTime)
    else：nextDrive = prevDrive
    nextDrive = clamp(nextDrive, 0, 1)
(4) 写全状态：
      inflammationSeverity = target
      inflammationRemainingMin = remaining
      pyrogenicDrive = nextDrive
      setpointOffsetC = maxSetpointOffsetC × nextDrive    // 有限非负
```

参数在 import 时经 `lib/parameters.js` 只读加载并校验：`maxSetpointOffsetC ≥ 0` 有限，`riseHalfTimeMin` / `decayHalfTimeMin` 正有限，非法抛 `RangeError`；不做运行中热切换。severity = 0 或定时到期只让目标归 0，驱动按 decay 半时渐降，设定点不瞬跳。动作轮即开始演进；持续模式每轮保持 target 且 provider 每轮写出 `setpointOffsetC` 保持发布新鲜。

## 4. 证据与参数边界

- `feverDrive.maxSetpointOffsetC = 1.5 °C`（`design`，`source: SRC-HARMON-2021`）：Harmon 2021 对照（发热）组静脉 2 ng/kg 内毒素后 3 h 平均峰值体温 38.7±0.3 °C（n=6 健康男性，PMC 全文）；Pernerstorfer 1999 安慰剂组 4 ng/kg 后 4 h 峰值 38.5±0.2 °C（n=30 健康男性，仅摘要）。两者均未报告基线核心温，1.5 是从约 37 °C 的工程偏移，不是临床发热分级。
- `feverDrive.riseHalfTimeMin = 45 min`（`design`，`source: null`）：人内毒素发热峰值约 3–4 h 只支撑小时级方向，45 min 为工程选择、非拟合。
- `feverDrive.decayHalfTimeMin = 90 min`（`design`，`source: null`）：**未找到人体内源退热定量半时**；Lenhardt 1996 仅支持退热期血管舒张/出汗方向，90 min 为明确占位（placeholder）。
- SRC-KRABBE-2005：低剂量内毒素下细胞因子显著升高而体温可不变，支持 `severity` 必须由调用方显式给出、不建炎症/细胞因子→发热自动阈值。
- SRC-BLOMQVIST-2018：PGE2/EP3 为发热最终介质、MnPO→DMH/rMR 环路驱动产热/寒战/皮肤血管收缩与机制性心动过速，支撑“设定点上移”机制方向；不提供人体剂量-反应、幅度、半时或 HR 定量系数。
- 笔记：[`harmon-2021.md`](references/notes/harmon-2021.md)、[`pernerstorfer-1999.md`](references/notes/pernerstorfer-1999.md)、[`krabbe-2005.md`](references/notes/krabbe-2005.md)、[`blomqvist-2018.md`](references/notes/blomqvist-2018.md)、[`lenhardt-1996.md`](references/notes/lenhardt-1996.md)。
- M98 疼痛方向笔记：`SRC-WEGNER-2014`（[`wegner-2014.md`](references/notes/wegner-2014.md)，摘要，健康男性 LPS 0.8 ng/kg 后 3 h PPT 下降、MPS/冷痛不变、与 IL-6/负面情绪相关；摘要未报 n）、`SRC-BENSON-2012`（[`benson-2012.md`](references/notes/benson-2012.md)，摘要，n=11 健康男性 LPS 0.4 ng/kg 降低内脏感觉/疼痛阈值并增加不适/便意）、`SRC-HIJMA-2020`（[`hijma-2020.md`](references/notes/hijma-2020.md)，摘要，n=24 健康男性 1/2 ng/kg LPS 整体未显著影响任何疼痛模态、仅 post-hoc 首 3 h 阈值降低，作者结论不适合作为验证模型）。三者仅支撑炎症→疼痛方向须保守、非线性和在 `interoception.painMm` 中取最大值不求和；`inflammatoryMaxMm = 40` 是使孤立炎症停在 mild 档、低于 65 通知阈值的 `design` 上限，不是幅度拟合、mm 标定或临床痛评分，全部 `abstract_only`/`abstract_read`/`results_seen`、非 `validated`。

## 5. 未建模与已接/未接消费者

- **已接线下游（方向正确、非定量验证）：** `thermoregulation` 在下一轮采用 `setpointOffsetC` 写入 `feverSetpointOffsetC`，进而平移寒战、血管舒张、核心温积分与 `regionalThermal` 末梢收缩标志；`skin` 的热致出汗、`interoception` 的冷热感与 `lungsVentilation` 的热性喘息读取体温上一成功轮已采用的偏移各加一次。M98 另由 `interoception` 只经 `io.readPublished('feverDrive')?.pyrogenicDrive` 读取 `pyrogenicDrive` 形成 `painMm` 炎症分量（默认上限 40 mm、design，取最大值不求和，仅 `body_state` `pain` 焦点/all 摘要零数字文案；不进入 `discomfort` 或通知）。升温期寒战/冷感、退热期血管舒张/出汗的时程方向由 Lenhardt 1996 与模型动力学给出，疼痛方向仅由 Wegner 2014/Benson 2012/Hijma 2020 的摘要级异质方向背景保守支撑；均为工程方向回放，不是定量验证。
- **未接消费者（明确差距）：** 本次不把发热接入 `heart`（心率）、`sleepinessMm`（困倦）、HPA（`hypothalamusEndocrine`）或 `autonomic` 冷响应；这些证据只有方向或分组不明，无每 °C 定量系数。`heart` 仍只在睡眠期极端冷热危机（`interoception.heatMm/coldMm >= 85`）触发惊醒心率下限，清醒发热不改 HR；`sleepinessMm` 无发热项。不宣称满足“心率/困倦自动生效”。
- `set_inflammation` 是显式结构化输入，不从自然语言、关键词、衣物、环境或检测到的炎症推断；`severity` 是命令目标，不是临床诊断或实测严重度。
- **不建模：** 完整免疫/感染/病况引擎（五级全身/局部免疫档位、病原体/感染/脓毒症/过敏/花粉过敏反应（`dsh-vfu` 明确裁决不做）/自身免疫/伤口）、白细胞/抗体/细胞因子/PGE2 浓度状态、肝/免疫/HPA 闭环、退热药/NSAIDs 动作或药代、棕色脂肪/非寒战产热、临床发热分度/惊厥/败血症/死亡结局、病原体/剂量→severity 阈值、发热×月经周期定量交互。
