# 昼夜节律与睡眠依赖调制宽泛排查（survey）

日期：2026-12-10
类型：只读 survey（产出知识，不含代码改动）
基线：survey 分支 `feat/c1-circadian-night-modulation-survey`（wt-62），内容对应 base `main` + 快照 d994759 的当前实现
关联：Beads `dsh-ojb` 的宽泛化版本；`docs/superpowers/specs/2026-11-25-circadian-sleep-autonomic-design.md`（已实现部分的已批准设计）

> **转写编校说明（M69，2026-12-10）**：本文原件由 survey 任务 M62（C1 昼夜与夜间调制宽查，后 abandoned）产出，见原分支 `feat/c1-circadian-night-modulation-survey` 提交 `2d42515`；现经 cherry-pick 转写落盘。审计基线为 `main@2e816dc` + 基检未提交快照 `d994759`（M62 当时的 base HEAD）；核对基线 `9decccf` 与 `d994759` 树内容逐字节相同，全文 file:line 引用无需漂移标注。已抽查 13 处引用（lib/circadian.js、gateway/simulation.js、hypothalamus-adh.ts、urine-production-core.ts、saliva.ts、oxygen.ts、heart.ts、ventilation.ts、respiratory-water-loss.ts、water-core.ts、sweat.ts、wake-evaluation.ts、melatonin.ts），行号与所述内容均与实际一致。除本说明外，正文内容、数据与文件:行号引用一律未改动。

> 用户原始问题：『知道 ADH 没有夜间行为，那么，现在知道目前哪些该做夜间还没做？』本文对整具虚拟身体做宽泛排查：哪些生理量/过程按人体证据应当有昼夜节律或睡眠/觉醒依赖调制，但当前 HEAD 没有实现。
>
> 证据纪律：本文区分**当前实现**（代码核实，附文件:行号）、**设计目标**（已批准设计文档内容）与**尚未实现/证据缺口**。无来源推测一律标注 `design` 或「待验证线索」；「夜间尿量约为白天三分之一」是用户转述的**待验证线索**，本文不把它当作事实写死。survey 给出「做 / 暂缓 / 不做」建议，不等于批准实现。

---

## 一、现状清单：哪些已有昼夜/睡眠调制（当前实现，附文件:行号）

### 1.1 时钟与睡眠基础设施

- **`lib/circadian.js:10-36`**：`resolveCircadianHour` 由 `io.wallTimeMs`（真实墙钟，仿真速率 1:1，见 `gateway/simulation.js:69,150`）+ 时区偏移（存档 `profile.timezoneOffsetMin` 或宿主本地时区）+ 参数级 `phaseShiftHours` 算出本地钟点。这是全库唯一的昼夜信号源，停机重启或休眠重连后立即对齐当前本地相位。
- **`organs/human-organs/brain/sleep.ts` + `wake-evaluation.ts`**：睡眠双稳态、`sleepStage`（light/deep/rem，90 min 工程周期）、`sleepPressureMm`（Process S）、`sleepInertiaMm`、`wakeEvent`；自然醒门控参考褪黑素水平（Process C × Process S 混合，`wake-evaluation.ts:124-131`）。入睡只能由 `sleep` 动作触发，无昼夜自动入睡倾向。

### 1.2 已接入本地时钟的昼夜余弦（Process C）

| 部位/脚本 | 当前实现 | 证据状态 |
| --- | --- | --- |
| `pineal/melatonin.ts:74-128` | 褪黑素余弦（当地 02:00 峰 1.8 / 14:00 谷 0.2）+ 光照 logistic 抑制（清醒夜间室内光 120 lx 部分抑制、闭眼入睡撤除人工光照）+ 高交感压低，39.4 min 半时一阶平滑 | SRC-ZEITZER-2000 方向（prior），曲线形状与照度代理 design |
| `brain/hypothalamus-endocrine.ts:138-141` | CRH 昼夜驱动 `0.35 × cos(2π(hour−7)/24)`（晨峰 07:00），经 ACTH（`pituitary.ts`）传至皮质醇（`adrenal/cortisol.ts`）；另有睡期 `sleepCrhSuppression = 0.15`（:162）与醒后 CAR 脉冲（:175-181，SRC-CLOW-2004 方向） | ACTH/皮质醇半衰期 prior（SRC-KEENAN-2004），昼夜振幅 design |
| `brain/thermoregulation.ts:131-137` | 核心温调定点 `±0.25 °C` 昼夜余弦（17:00 峰 / 05:00 谷）+ 睡眠期再降 `0.2 °C` | design；SRC-KRAUCHI-1994 / SRC-WENGER-1976 笔记仅支撑方向 |
| `testes/testosterone.ts:76-84` | 睾酮余弦（08:00 峰 1.1 / 20:00 谷 0.9）+ 多日睡眠债温和抑制（至多 15%） | SRC-LEPROULT-2011 方向，参数 design |
| `pituitary.ts:198-201` | 泌乳素昼夜谐波 2.1 ng/mL（约 04:00 峰）+ 睡眠期抬升 | 振幅 SRC-VELDHUIS-1988（prior，男性队列），睡眠项 design |

### 1.3 已接入睡眠状态的下调（睡眠依赖，非时钟直接驱动）

| 部位 | 当前实现（文件:行号） |
| --- | --- |
| `bloodOxygen` | 氧耗睡眠乘数：deep 0.85 / 其余睡期 0.9（`oxygen.ts:232-242`） |
| `heart` | 睡眠心率基线 deep 0.78 / light 0.86 / rem 分档，睡期心率下限放宽至 42 bpm（`heart.ts:263-281`） |
| `lungsVentilation` | 睡期通气量与呼吸频率下限乘 sleepFloorFactor（deep/light 分档），仅低交感时生效（`ventilation.ts:211-215`）；通气量随氧耗下降为涌现效果 |
| `autonomic` | NREM 深睡交感反射衰减、REM 交感基调、睡期副交感升高（`autonomic.ts:193-197,265-274`，SRC-SOMERS-1993 方向） |
| 通知链 | 睡眠抬高重要唤醒阈值（浅睡/REM 92 mm、深睡 95 mm）、紧急惊醒、睡眠堆积醒后集中发（`brain/notify.ts` / `wake-evaluation.ts`） |
| `interoception` | 困倦对 libido 温和扣减（`interoception.ts:128-130`）；`sleepinessMm` 融合褪黑素与睡眠压力 |
| 涌现项 | 睡眠期血压下降**部分涌现**（`blood.ts:238-247`：血压 ∝ 心输出^0.5/^0.3 × 交感项，睡期心输出下降、交感归零）；代谢产热随氧耗下降间接压低核心温 |

## 二、缺失清单：该有而没有，按影响排序

> 判定方法：对 `organs/` 与 `systems/` 全部 70+ 生产脚本逐一核对（全量 grep 交叉验证：`resolveCircadianHour|wallTimeMs` 仅命中 6 个生产文件及 climate.ts，`read('sleep')` 仅命中 13 个），以下各项在**当前实现**中完全没有昼夜或睡眠调制。每项给出涉及文件/字段、现有消费者、加入调制的破坏面与证据可得性。

### P0 — ADH/尿量无夜间调制（最优先；即原 dsh-ojb 核心）

- **现状**：`brain/hypothalamus-adh.ts:96-113` 目标 ADH = `1 + deficitGain × waterDeficit + volumeGain × (1 − 血容量/5000)`，**不读 `io.wallTimeMs`、不读 `sleep`**；`hypothalamus-adh-core.ts:22` 与 `kidney/README.md:394` 明确写「不建模昼夜节律」。`kidney/urine-production-core.ts:37-55` 尿请求 = 基线 `1 mL/min` × ADH 线性映射（design 参数），全天恒定。后果：夜间持续约 1 mL/min 产尿（与白天同速率），膀胱约 410 mL 即产生高尿意（`interoception.ts:74` 归一化锚点），睡中数小时内必然跨过睡眠重要唤醒阈值——这就是用户观察到的「该做夜间还没做」。
- **消费者与破坏面**：`kidney` 读 `hypothalamusAdh.relativeConcentration`；下游 `bodyFluid` 水账 → `bladder.volumeMl` → `interoception.urinaryUrgency` → `wake-evaluation` 睡眠唤醒判据 → `brainNotify`。`hypothalamusAdh` 是 ADH 唯一写者、`kidney` 是尿请求唯一写者：调制只需加在各自心跳内部（读 `io.wallTimeMs` 或轮初 `sleep` 快照），**不破坏单写者原则与轮初快照契约**，与 pineal/testes/thermoregulation 读时钟的惯例一致。可替换性：尿崩变体 `hypothalamus-adh-di-central.ts`（硬固定 0）与 `urine-production-di-*.ts` 是独立入口，正常入口改公式不影响变体。
- **证据可得性**：登记簿 `organs/human-organs/references/source-index.csv` 目前**无一篇**夜间 AVP 分泌或尿量昼夜文献（`ota-1994` / `andersen-1990` 只支撑「水负荷后 AVP 下降」与「AVP 变化后肾反应可延迟」的方向）。方向性经典证据存在（夜间 AVP 分泌增多、尿流率与 GFR 夜间下降、晨尿浓缩），需正式登记后才能标 prior，登记前全部只能标 design。「夜间尿量约为白天三分之一」目前只是**待验证线索**（用户转述），不得当成事实写死。
- **建议：做（最优先）**。最小实现路径：`hypothalamusAdh` 的 target 叠加可选昼夜项（峰相取生物夜中后段，振幅 design 起步；昼夜项叠加在 target 上可自然继承既有 10 min 一阶滞后），或 `kidney` 基线速率加睡眠期乘数。回归面：`test/organs.steady-state-24h.test.mjs`（24h 清醒稳态）不受睡眠项影响但**会受** wall-clock 昼夜项影响；bladder / water / kidney 系列测试需同步校准。

### P1 — 唾液分泌无睡眠/夜间下调

- **现状**：`saliva.ts:107-124` 分泌率 = 基线 `0.5 mL/min` × 进食刺激 × 脱水因子；`salivary-glands/README.md:106` 明确「昼夜节律、睡眠……都不进入方程」。睡眠期唾液分泌接近停止是教科书级常识（证据待登记，缺口明确）。
- **消费者与破坏面**：`interoception.dryMouthMm`（= 100 − mouthMoistureMm）→ 通知与睡眠唤醒判据。单写者不变，只需读轮初 `sleep` 快照。**注意**：实现后夜间口干读数上升，可能反过来触发唤醒通知——需先定 policy（夜间低水平口干不应唤醒），提醒策略标 policy、不冒充生理证据。
- **建议：做（低优先，随 ADH 之后）**；或只作体感读数不进通知通道。

### P2 — 葡萄糖稳态无昼夜调制（夜间糖耐量下降未建模）

- **现状**：`pancreas/insulin.ts` 分泌-清除纯葡萄糖驱动；`liver/glycogen.ts` 胰岛素敏感系数、`glucose-core.ts` 基础消耗均无昼夜项。文献方向：内源昼夜使傍晚/夜间糖耐量差于清晨（同量口服糖夜间血糖峰更高），属代谢昼夜研究主流结论（证据待登记，缺口明确）。
- **破坏面**：影响 `glucose` / `liver` / `muscleGlucose` 全链与 m6 系列场景回放（`scenarios/m6-*`），回归风险中等；各部位单写者不被破坏（各自读时钟即可）。
- **建议：暂缓**——先稳定餐食场景基线，证据正式登记后再立项。

### P3 — 胃肠动力与排便反射无昼夜/睡眠调制

- **现状**：胃排空 `motility-core.ts` 半时只随能量密度/肠抑胃反射/容量因子缩放；结肠 `colon.ts` 回收与粪便形成固定速率，`colon/README.md:110` 明确「不建……昼夜节律」；饥饿素 `ghrelin.ts` 明确不建昼夜节律与餐前预期。人体方向：夜间胃排空减慢、结肠运动夜间静息 + 觉醒后胃结肠反射（晨起便意）。后者对体验影响其实不小（晨起排便是最强日常信号之一），但证据分散、多为方法学口径不一的小样本。
- **建议：暂缓**；其中「觉醒后结肠活动增强 / 晨起便意」可拆出单列小规模设计（读 `wakeEvent`），证据缺口标注待验证线索。

### P4 — 血压夜间 dipping 不完整

- **现状**：睡眠期血压下降**部分涌现**（心输出下降 + 交感归零，见 §1.3），但 `blood.ts` 无血管张力昼夜/睡眠项；清醒静息状态下夜间血压无下降。人体「夜间 dip 10–20%」证据充分（动态血压监测指南级），但其中睡眠-非睡眠成分已由已有心肺下调承载，残余独立昼夜成分较小。
- **建议：不做/暂缓**——先实测当前睡期 dipping 幅度是否已在合理量级；只有差距明确才加血管张力项。

### P5 — 呼吸相关两项

- **通气**：睡眠期通气随代谢下降 + 下限下调**已有**（`ventilation.ts:211-215`）。睡眠期通气化学敏感性改变（PaCO₂ 升高、低氧反应钝化）未建——**不做**：血气（PaO₂/PaCO₂）未建模，没有承载层。
- **呼吸失水（重要附带发现）**：`respiratory-water-loss.ts:15-18` 只有运动项（`0.3 mL/min × intensity`），**完全没有静息呼吸失水**——这不只是夜间问题，而是全天缺口：静息呼吸失水量级约 0.3–0.5 mL/min，全天 400–700 mL，与尿量同量级！`water-core.ts:26` 也注明「肺请求只表示运动相关呼吸失水，不是总呼吸失水，也不含静息呼吸」。脚本自述「等通气/环境证据」，但 `lungsVentilation` 通气量现已存在，可直接按通气量推导，无需等新部位。
- **建议：做（独立任务，非昼夜任务，可与 ADH 并行）**；实现后昼夜/睡眠差异随通气量自然涌现，`water-core.ts` 注释需同步更新。

### P6 — TSH 昼夜未建模（TRH 侧）

- **现状**：`hypothalamus-endocrine.ts:194-198` TRH 只随 T4 负反馈 + 冷应激；皮质醇轴有昼夜而甲状腺轴没有。人体 TSH 有明确昼夜（傍晚起升、午夜前后峰），但 `thyroid.ts` 的 T4 表观半时为 24 h（SRC-NICOLOFF-1972），会深度滤平任何昼夜驱动；下游唯一消费者是 `bloodOxygen` 氧耗缩放。
- **建议：不做**——滤波后 T4 昼夜波动 <1%，没有消费者能感知差异（AGENTS.md：没有消费者的差异不建模）。

### P7 — PTH 昼夜、卵巢周期内脉冲、其他内分泌

- PTH：`parathyroid.ts:23-24` 与 README:100 明确不建昼夜节律；下游钙轴波动小、无体感消费者——**不做**。
- 卵巢周期：`menstrual-cycle.ts` 按 SRC-STRICKER-2006 每日中位数轨迹、周期钟以天为粒度推进；睡眠期 LH 脉冲（青春期/周期相位相关）属亚日尺度现象，超出该模型粒度——**不做**。
- 生长激素、RAAS/醛固酮、心房利钠肽：全库无这些轴，属「未建模系统」而非「缺失调制」——**不做**（超出本任务范围）。

### P8 — 出汗夜间行为（部分已实现但归因存疑）

- **已实现**：调定点昼夜/睡眠下移间接降低夜间出汗倾向；`skin.nocturnalDeadbandOffsetC = 0.45` 夜间静息死区展宽（`sweat.ts:110-116`）。
- **问题**：`skin/README.md:90-91` 把该死区展宽标注为参考 SRC-WENGER-1976「夜间阈间带加宽」，但登记簿中 Wenger 1976 笔记（`organs/human-organs/brain/references/notes/wenger-1976.md`）的结论是夜间出汗启动阈值**下移 0.57 °C**、血管舒张阈值下移 0.63 °C——即效应器阈值随昼夜调定点平行**下移**，方向与死区展宽相反；且该实验是凌晨 vs 午后的**清醒**运动热应激配对试验，本身不含睡眠期证据。已由 survey 代理另行提交 TowerFinding（medium/bug：来源标注与原文方向不一致），不在本文展开修复。
- 睡眠期出汗本身（入睡后血管舒张散热、深睡期出汗抑制）证据分散。
- **建议：暂缓**——先修正 Wenger 归因标注；功能改动（若需要）待证据登记。

### P9 — 泌乳/性反应/子宫：睡眠相关调制基本不缺或不该建

- 泌乳素睡眠抬升**已有**（`pituitary.ts:198-201`）；乳汁合成率本身无直接睡眠调制证据，夜间泌乳差异经 PRL 间接覆盖——**不做**。
- 性反应：睡眠中残余唤起清空**已有**（nsfw 扩展 `sexual-response/response.ts:18`）；睾酮昼夜已有；夜间勃起（NPT/REM 相关）未建但无消费者（不影响通知/行为）——**不做**。
- 痛经/子宫收缩昼夜差异无可靠证据——**不做**。

## 三、做 / 暂缓 / 不做 汇总

**做**：
1. **ADH/尿量夜间调制（P0，最优先）**——单部位改动，不破单写者/轮初快照/可替换性；先登记夜间尿量文献，证据到位前全标 design；「夜间≈1/3」保持待验证线索。
2. **静息呼吸失水（P5 第二项）**——虽非昼夜任务，但同在水账量级上失真（全天缺 400–700 mL），建议与 ADH 任务并行或紧随；可借 `lungsVentilation` 通气量直接推导。
3. **唾液睡眠下调（P1）**——小改动，但要先定夜间口干通知 policy。

**暂缓**：
4. 葡萄糖稳态昼夜（P2）——等餐食场景基线稳定 + 文献登记。
5. 胃肠夜间减慢 / 晨起便意（P3）——证据分散；晨起便意可拆小设计。
6. 血压残余昼夜成分（P4）——先实测现有 dipping 幅度。
7. 出汗夜间行为（P8）——先修正 Wenger 归因标注（已报 TowerFinding），功能改动待证据。

**不做**：
8. TSH/TRH 昼夜（P6）——24 h 滤波后无消费者差异。
9. PTH 昼夜、卵巢周期内昼夜脉冲（P7）——粒度/消费者不符。
10. 睡眠期通气化学敏感性（P5 第一项）——无血气承载层。
11. 泌乳/性反应/子宫的额外昼夜调制（P9）——无消费者或无证据。

## 四、实现注意（写给后续 build 任务）

- **时间语义**：`io.wallTimeMs` 是真实墙钟（1:1 仿真），`resolveCircadianHour` 与时区处理现成；测试用固定 `wallTimeMs` + `profile.timezoneOffsetMin` 保持确定性（见 pineal/testes 测试惯例）。`io.dt` / `io.simulatedSeconds` 只用于动力学积分，不要用现实时间猜仿真进度。
- **轮初快照**：新增调制只需在部位自身心跳内读 `io.wallTimeMs` 或轮初 `sleep` 快照，无需跨部位同轮协调；ADH 的 10 min 一阶滞后已在 `hypothalamusAdh` 内部，昼夜项叠加在 target 上即可继承滞后。
- **回归面**：`test/organs.steady-state-24h.test.mjs` 为 24h 清醒稳态，不受睡眠调制影响，但**会受** ADH 昼夜项影响（若按 wall clock 调制）；bladder / water / kidney 系列测试需同步校准。
- **超范围发现**已单独上报：skin `nocturnalDeadbandOffsetC` 的 Wenger 归因方向不符（TowerFinding，medium）。

## 五、证据缺口一览（需登记的文献方向，目前均未登记）

- 夜间 AVP 分泌 / 尿流昼夜节律（经典昼夜 AVP 研究、晨尿浓缩）——**P0 关键缺口**
- 睡眠期唾液流率（教科书级，需可引用综述）
- 静息呼吸失水率（通气-湿度关系）
- 昼夜糖耐量（晚间口服糖耐量恶化）
- 夜间胃排空减慢、觉醒后胃结肠反射
- 动态血压夜间 dipping（指南级，仅作参照）

---

**边界声明**：本文为只读排查结果与建议，「做」的建议不等于批准实现；任何实现仍需走文献登记 → 设计 → 验收的既定流程。所有标注 design 的现有参数不因本文升级为 validated。
