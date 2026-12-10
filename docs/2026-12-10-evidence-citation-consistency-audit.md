# 全库证据引用一致性清点（dsh-8gj / 原 tower M68 遗留）

**日期：** 2026-12-10 · **执行：** kimi-412798e7（主代理 + 10 个只读审计子代理分区核对）
**范围：** `organs/**`（27 个器官/隔室目录 + body-inputs + presets）、`systems/**`、`organs/human-organs/references/source-index.csv`（123 行登记）与 106 篇证据笔记。
**纪律：** 只清点与标注，不改模型行为、不改参数值；唯一落库的修复是 csv 行错位（标注级）。核不准的列入"未能核实"，不猜 DOI、单位、分母或时间原点。
**背景：** 此任务原在 tower M68 执行，worker 因 provider 超时死亡；扫尾修正已独立入库（03838d9：skin Wenger-1976 错误归因改 design、levine citekey 修正）。本审计不复核这两处以外的模型行为。

> 状态：~~⚠️ 本文档为**当前清点结果**的登记，"修法案"是建议，不等于已批准实施。~~ **D.1 全部 28 条已由所有者批准并于 2026-12-11 实施完毕**（均为文档/标注修正，不动模型行为与参数值；实施中额外顺手完成 D.2-14 的 stomach/README `gastricInhibitionGain` 表行；D.2/D.3 其余项维持原状态未动）。少数条目按实施时复核微调措辞：#10 按 Bohlen 笔记实际峰值改写为"3.3/2.5 MET 峰值"；#11 越阈时间按实现复算为约 14 min；#21 勘误注按实现写为 `1 − exp(−rate·dt)` 指数式；#24 经 PubMed 摘要复核后统一降级为摘要级措辞；#25 keenan 笔记实际位于 adrenal/ 而非 pituitary/。

## 0. 结论速览

**总体判断：证据引用纪律整体良好，无恶性问题；缺陷集中在文档层漂移与登记层标注滞后。**

- **未发现**任何"文献数值冒充 validated/实测"的问题：全库 452 个参数中 `validated` 为 0（与 blinding 全 results_seen 自洽），`design` 参数普遍如实声明工程性质，抽查的数值锚点（Dalla Man Table I、Camps/Vasavid/Bagger/Nauck/Hughes/Kent/Stricker 等约 15 个来源）经原文或笔记逐项核对**全部一致**。
- **发现 1 处正面反证级错误归属**：pineal `responseHalfTimeMin = 39.4 min` 被四处文档挂在 `SRC-DIJK-1995` 名下，但该来源笔记不含任何褪黑素内容（最重发现，建议优先修）。
- **发现 2 处登记数值超出声明取数深度**：LEVIN-1985 潜伏期统计量（摘要不存在）、KRAUCHI-1994 昼夜谷峰数值（摘要不存在）——csv 均标 abstract_read；另有 FRECKMANN/RACCUGLIA/UVNASMOBERG 三处反向问题（实际读了全文图表却仍标 abstract_read，标注过时）。
- **约一半发现是文档层漂移**：脚本头部/README/spec/主文档与实现或参数文件脱节（heart/lungs 头部、thyroid 系数、blood 公式、oxygen 睡眠因子、pancreas/brain README、colon spec、主文档 471 行等 11+ 处）——模型行为本身不受影响，但文档是部位事实入口。
- **系统性口径缺口 3 个**：未登记文献作定量支点（10+ 个名字）、`prior`/"design+借源"缺字典定义、脚本头部四要素执行不齐（23/40 缺口）。
- **无 references 器官核查结果正面**：colon/duodenum/esophagus/gallbladder/salivary-glands/parathyroid/epididymis 全部参数 design/null，未发现偷用无来源数值。
- 修法案：**做 28 条**（纯标注/文档修正，不动模型行为）、**暂缓 18 条**（需裁决/取数/全文获取）、**不做 8 条**（见 D 节）。本次清点内已修复 csv BYRNE 列错位 1 处；未改任何模型行为与参数值。

## A. 登记完整性（机械清点，主代理执行，全量可复核）

### A.1 csv 结构与健康度

- 全表 123 行登记 + 1 行表头，表头 26 列。**修复前** `SRC-BYRNE-2005`（行 59）只有 25 列——`stimulus` 列缺失导致其后 9 列整体左移一格（`measurement` 错位成 `unknown`、`data_access` 错位成 `abstract_read`、`note_path` 错位成 `exploratory` 等）。**本次已修复**：在 `premeal_state`（"静息空腹测 RMR"）后插入 `stimulus = NA`（静息测量无刺激物，按字典"未报告/不适用写 NA"口径），修复后全表无列数不一致行。
- `source_id` / `citekey` 全表无重复、无空缺。`status` 分布：registered 105、candidate 14、excluded 4。
- `blinding` 全表 123 行均为 `results_seen`——与字典 §9 盲法记录一致（检索页 snippet 已见结果，全库无盲法留出），**自洽，但意味着全库没有任何来源可称独立验证**。
- `use_status` 分布：development 59、exploratory 55、candidate 5、excluded 4。

### A.2 note_path 与笔记文件双向核对

- csv 登记 note_path 108 条；笔记文件 106 篇（含 `_template.md` 模板与 byrne-2005.md）。
- **`note_path=NA` 共 17 行**（GRIMM-2023、ZHU-2013、MONTELEONE-2003、HEISSAM-2020、LIDDLE-1985、BATTERHAM-2003、STEINERT-2017、RASMUSSEN-2003、ANTONIUCCI-2006、NISHIDA-2006、FILICORI-1986、ADAMS-1994、THORSTEINSSON-1987、KNOBIL-1980、SINDELAR-1998、MOJSOV-1987 等）。逐一核对：**无一存在同名笔记文件**，即不构成漏登，但意味着这些来源只有 csv 行、没有任何笔记级证据记录（其中 LIDDLE/BATTERHAM/STEINERT 等为 exploratory 且被引用情况见 A.4）。
- **路径损坏 2 行**：`SRC-KRUGER-2003` 与 `SRC-LEVIN-1985` 的 note_path 把中文说明直接拼接进路径字段（`../../../dsh-body-nsfw/...kruger-2003.md（M55 迁往 dsh-body-nsfw 内容仓；来源 ID 不变）`），且相对层级错误：`../../../` 从主仓根解析到 `~/桌面` 上一级，实际应为 `../../`。两个文件在姊妹仓真实存在（`/home/pan/桌面/dsh-body-nsfw/organs/human-organs/sexual-response/references/notes/`），即笔记没丢，是 csv 字段不可机读。**本次未修**（超出"列数瑕疵"范围，列入修法案）。
- **孤儿笔记 2 篇**：`skeletal-muscle/references/notes/byrne-2005.md`（修复前因 csv 行错位显示为孤儿；**修复后不再是孤儿**）与 `stomach/references/notes/_template.md`（模板文件，字典 §2 明确登记为模板，不算缺陷）。
- 修复后不存在"登记路径不在 notes/ 目录"的异常（NA 与姊妹仓路径除外）。

### A.3 脚本引用 ↔ csv 登记双向核对

- 全库脚本/参数文件引用的 SRC 种类 70 个，**全部登记于 csv，无一未登记**；参数文件 `source` 字段全部指向已登记 ID 或 null，无非法值。
- csv 登记但**脚本从未引用**的 53 个来源均在笔记、README 或 docs 中出现（作为证据链引用而非建模输入），属正常证据登记；其中 SEBARATNAM-2022 与 SCHAMBERG-2023（胃症状量表文献，全文已读、use_status=development）**只出现在 csv、自身笔记与 M1 计划文档**，未被任何脚本/参数/README 消费——笔记孤悬在 `systems/nervous/references/notes/`，与胃感觉建模（stomach/gastric-sensory.ts）没有接线。
- **use_status=excluded 但被脚本引用 2 例**（已裁决，不构成不一致）：`SRC-MOJSOV-1987`（insulin.ts:22、water-absorption.ts:79）与 `SRC-SINDELAR-1998`（glycogen.ts:75）在脚本中均为"非人体动物实验单列排除、不用于人体定量参数"的**负引用**，行文如实——excluded 与被引用不矛盾。但两行 note_path=NA（无笔记），引用者无从核对排除理由的原文依据，见 D.2。
- **use_status=exploratory 但被脚本引用 28 例**（如 BORBELY-2016 支撑睡眠模型、ANDERSEN-1990/OTA-1994 支撑 ADH、PERONNET-2012/TOFTNIELSEN-2001 支撑小肠水吸收）。按字典 exploratory 是"探索用途"，不等于不能支撑开发；但全库 `development`/`exploratory` 的分工口径没有在字典里写死，属**口径未定**而非错误。列入"做/暂缓/不做"讨论。

### A.4 标注自洽性（retrieval × locator × access）

- 无 `abstract_only × fulltext_read` 直接矛盾。
- **`retrieval=abstract_read` 但 locator 指向全文部位 5 行**，自洽性可疑：
  - `SRC-FRECKMANN-2007`：locator 写"PMC2769652 Table 4 摘录"——已读全文表格却标 abstract_read；
  - `SRC-RACCUGLIA-2018`：locator 写"Table 1; Fig. 5–7; Table 2–3"——同上；
  - `SRC-BASU-2009`：locator "PubMed 摘要；Table 1–2；Fig. 1–3"——语义含混（可能是"待读"而非"已读"）；
  - `SRC-MEVORACH-1998`：locator "PubMed 摘要；PMC508937（正文表值待抽读）"——标注与定位勉强自洽（待抽读）；
  - `SRC-DEWACHTER-2003`：locator 明确写"具体表/图待全文（本 worker 未复核）"——自洽但提示数据未复核。
  - 判定：FRECKMANN/RACCUGLIA 两行**标注定然过时或错误**（要么补标 fulltext_read，要么 locator 是误写；FRECKMANN 已经子代理对照全文确认应改 fulltext_read）；BASU/MEVORACH 两行语义含混（"待抽读"口吻）需澄清；DEWACHTER 行自洽。列入修法案。
- `data_access` 分布：unknown 74、free_fulltext 34、abstract_only 15。unknown 占 60%，多数是老登记行；不影响自洽但影响可追溯性，列入"暂缓/不做"讨论。

### A.5 参数文件标注体系（全量机检，58 份参数文件、452 个参数；含 lib/sexual-release.parameters.json）

- `status` 分布：design 406、prior 19、policy 20、unset 6、fitted_dev 1、**validated 0**。
- **全库没有任何 `validated` 参数**——与 blinding 全为 results_seen 一致，口径自洽（已见结果的不能称独立验证）。
- `status=unset` 的 6 个参数 value 全为 null，符合硬约束；`lib/parameters.js:279` 加载时强校验该不变量。
- 交叉分布：design 中 67 个带 source（文献锚定的工程假设，如 stomach 排空半时）、339 个 source 空（合计 406）；prior 19 个全部带 source（文献先验，字典外但 specs 已使用的口径）；policy 20 个全部 source 空。**无"prior/validated/fitted_dev 却无 source"的残缺标注**。
- `prior` 未在字典中定义但已在 specs 与 docs/gateway-and-scripts.md 中使用（语义：人体文献先验，不是拟合也不是验证）；建议在字典补定义（修法案）。

### A.6 证据深度结构（主代理机检）

- 全表 `data_access=unknown` 74/123、`retrieval=abstract_read` 96/123。
- 被脚本直接引用且 `use_status=development` 的 35 个来源中，**26 个只读了摘要**（ALBERWALLERSTROM-1985、BAGGER-2011、BOHLEN-1984、CAMPS-2016、CHEUVRONT-2013、CRAMER-2019、CUMMINGS-2001、DEWACHTER-2003、GASBJERG-2019/2020、HEY-1966、KEENAN-2004、KENT-2006、MEVORACH-1998、MUDIE-2014、NAUCK-1986/1986B/1993、NEDER-2003、NICOLOFF-1972、ODELL-1967、PRIME-2012、STRICKER-2006、TOUGAS-2000、VELDHUIS-1988、WENGER-1976）。
- 含义：模型大部分"有源"参数的数值链条止于摘要或调研报告转述；登记行如实标注了这一点，因此**不构成不一致，但构成证据强度的系统上限**。逐器官审计只能核对"笔记 ↔ 参数 ↔ 脚本"三方一致，核对不到原文（列入未能核实）。

## B. 引用-建模自洽性（逐器官结论）
### B.0 已复核确认的关键发现（主代理逐条复核）

- **pineal `responseHalfTimeMin = 39.4 min` 错挂 `SRC-DIJK-1995`**：已复核。`brain/references/notes/dijk-1995.md` 全文不含褪黑素/光照抑制/任何分钟级褪黑素时程（该笔记登记的是强制去同步下 EEG 慢波/REM/体温相位），但 `pineal/melatonin.ts:9`、`pineal/README.md:7,90`、`docs/gateway-and-scripts.md:541` 四处把 39.4 min 与该来源并列或直书"`SRC-DIJK-1995`"。同时 `melatonin.parameters.json` 该参数 `source: null`、note 称"量级参考成人静脉褪黑素清除 39.4 min"但全库无任何登记来源含此值——**错误归属 + 未登记引用双重问题，有正面反证**。
- **thyroid 两处标注错误**：已复核。`thyroid.ts:13` 与 `README.md:7` 称 Nicoloff 1972 报道"**游离** T3 清除"，而笔记 `nicoloff-1972.md:24-28` 只写"T3 清除半衰期"，"游离"二字无出处；`thyroid.ts:5` 称 `bloodOxygen` 按 `0.8 + 0.4 × T4` 缩放，实际 `blood-oxygen/oxygen.ts:5` 是 `max(0.2, 0.6 + 0.4 × T4)`——脚本头系数陈旧。
- **excluded 来源被引用的语义**：已复核。`SRC-MOJSOV-1987`（insulin.ts:22、water-absorption.ts:79）与 `SRC-SINDELAR-1998`（glycogen.ts:75）均为"非人体动物实验单列排除、不用于人体定量参数"的**负引用**，行文如实——`use_status=excluded` 与被引用不矛盾，A.3 的嫌疑解除，不构成不一致。
- **脚本头部四要素缺失（系统性，机检初筛）**：40 个头部含 SRC 引用的生理脚本中，23 个缺四要素（citekey、笔记路径、原文定位、design 边界声明）中的至少一项（机检规则：第一个块注释内检索，可能存在漏判，未逐一人工确认）。典型确认例：`adrenal/cortisol.ts` 头部只有 SRC+status 无 citekey/笔记路径/定位；`uterus/uterus.ts` 头部引用三源但均无笔记路径与定位。注意负引用（如 skin/sweat.ts 引用 Wenger 只为证伪）与 design 自标脚本是否强制要求全部四要素，现行纪律未写明——属"口径未定+执行不齐"的叠加。
- **LEVIN-1985 潜伏期数值超出登记读取深度**：已复核（PubMed efetch 逐字核对 PMID 4062540 摘要）。`sexual-response/references/notes/levin-1985.md` 与 csv 第 63 行登记的潜伏期"均值 7.8 ± 6.2 min、中位 5.8 min、范围 0.75–25 min"**在摘要中不存在**——摘要只把 orgasm latency 作为相关性分析变量提及（n=18），无任何潜伏期统计量。csv 自标 `abstract_read`/`locator: 任务 B 报告与 PubMed 核对`，即数值无法回溯到声明的取数位置（疑似来自二手调研报告转述）。缓解事实：脚本侧只把 Levin 用作"潜伏期量级参照"的方向锚点，7.8/5.8 没有进入任何参数值；另摘要确含高潮时长 19.9 s（SD ±12, n=26）的实测。
- **csv note_path 仓外路径的完整事实**：`organs/human-organs/sexual-response` 与 `body-modules-nsfw.json` 均为指向姊妹仓 `~/桌面/dsh-body-nsfw/` 的符号链接（M55 双模式布局，`.gitignore` 排除）。csv 的 `../../../dsh-body-nsfw/...` 写法只在按"organs/human-organs/ 相对"解读时才与符号链接的解析层级一致；按 csv 自身目录或仓根解读都解析不到。叠加中文注解混入字段，该机读路径在两种口径下都损坏，但笔记实体经符号链接可达。
- **testes 脚本头部错挂 SRC-KEENAN-2004**：`testosterone.ts:4` 称动力学"对齐 SRC-LEPROULT-2011 与 SRC-KEENAN-2004"，但 Keenan 2004 登记内容是 ACTH→皮质醇去卷积与皮质醇清除，与睾酮无关；参数文件本身 `responseHalfTimeMin` 为 design/source=null 未偷挂——问题仅在脚本头部，疑似肾上腺切片文案复制残留。
- **mammary `basalMilkRateMlPerMin` 换算链中间值无出处**：`kent-2006.md` 与参数 note 写"满空稳态参考合成为 ~778 mL/day"，但笔记登记的原文值只有 788 ± 169 g/24h；788 g/24h 直接折算为 0.547 mL/min ≈ 参数值 0.54（向下取舍），终值可复核，但"778"这个中间值在笔记与登记行均无出处、口径未解释。
- **03838d9 后唯一遗留的 Wenger 矛盾**：`docs/gateway-and-scripts.md:471` 仍写两个皮肤死区参数"以 SRC-WENGER-1976 / SRC-KENNY-2008 为机制背景"，与修正后的参数 `source: null`（及 sweat.ts:11-14 头部的反向证伪声明）直接矛盾——主文档漏网，已复核属实。
- **heart/lungs 脚本头部陈旧声明**：`heart.ts:27-28` 称"全部参数与增益均标 design、source: null"，但 `heart.parameters.json` 三项睡眠底盘参数 `source: SRC-SOMERS-1993`；`lungs/ventilation.ts:43-44` 同型，实际 4 项参数带 source（LOE/NEDER/TSUJI×2）。均已复核属实——参数文件是对的，头部声明陈旧。
- **MITCHELL-1972 被记名了无出处的数字**：`lungs/README.md:255` 称"SRC-MITCHELL-1972 记为 ~20–30 g/h 皮肤+呼吸合并基准"，但 `mitchell-1972.md` 全文没有"20–30 g/h"也没有"皮肤+呼吸合并"（Mitchell 测的是运动呼吸失水）；按笔记方程静息外推仅 ~9 g/h。连带 `skin/README.md:164` 把"静息不感失水"挂到 Mitchell 名下，而 Mitchell 并非静息不感失水的证据。已复核属实。
- **skeletal-muscle README 的 MET 区间下端无出处**：`skeletal-muscle/README.md:117` 称 Bohlen 1984"实验室性行为代谢负荷约 1.7–3.3 MET"；笔记登记的峰值 VO₂ 11.7/8.7 mL/(kg·min) 按 1 MET = 3.5 折算为 3.3/2.5 MET（峰值），"1.7"下端在笔记中无任何定量记载。已复核属实。
- **colon spec 与实现漂移**：`specs/2026-11-24-bowel-design.md:47` 写 `colon.reclamationRatePerMin = 0.001`（线性），实现为 `0.01` 指数回收（colon.parameters.json:8、colon.ts:170-174），半时约 69 min；`stoolFormationGPerMin = 0.01`/`referenceStoolG = 200` 一致。spec 与实现分叉属实。
- **sexual-response README 内部笔误**：`:9` 称"本器官 6 项参数"，实际 `response.parameters.json` 为 8 项（README 自己的 :146 也列 8 项）；desire 另有 3 项。另 `:140` 称 intensity 0.35"约 15–17 min 可越过 70 mm"，按同文件参数复算约 14.5 min（一阶趋近 81.8 mm 目标），区间不严格成立（算术级误差）。
- **stomach hydration.ts:10 措辞错误**：称 Mudie"原文测的是胃内容量"，实际原文测的是**胃内水量**（gastric water volume；测胃内容量的是 Camps 2016），且该句所在语境恰恰以"胃水"为论证前提，属句内自相矛盾。已复核属实。
- **csv 读取深度标注过时 2 例（经原文复核）**：`SRC-FRECKMANN-2007` 登记 `retrieval_status=abstract_read`，但 locator 写"PMC2769652 Table 4 摘录"、笔记逐格摘录全文 Table 4（子代理对照 PMC 全文确认数值与笔记一致）——行为与标注矛盾，应为 fulltext_read；`SRC-RACCUGLIA-2018` 同型（locator 写 Table 1/Fig. 5–7/Table 2–3 但标 abstract_read，未单独复核其笔记深度）。
- **gasbjerg 两行统计口径误标（经 PubMed 摘要原文复核）**：GASBJERG-2019 摘要明确写"mean ± SD"，csv/笔记却标"± 类型待全文确认/reported_unlabelled"（保守误标，方向安全但与原文不符）；GASBJERG-2020 安慰剂臂 bsAUC 离散度"检索片段未列"，实际摘要给出 `placebo 116 ± 154 mmol/L·min`。
- **未登记文献作定量支点（跨区系统性）**：Thorsteinsson **1985**（insulin.ts:5 引用 3.89 nmol/L，登记簿只有 1987 条目且无笔记）、Cryer 阶梯钳夹 68 mg/dL（无登记行）、Fujii 2008（tsuji-2012.md 与 ventilation 参数 note 引用）、Tayefeh 1998（skin 死区取值出处）、Stephenson 1984/Kuwabara（wenger/alber 笔记佐证）、Exton 1999（kruger 笔记旁证）、OpenStax A&P 教科书（lipid-circulation/pancreas/liver README 方向引用）。这些都在"未登记"状态下被引用；参数本身标 design 不构成冒充，但与"引用即登记"惯例冲突，且数值真实性无人可核。
- **RIZZA-1981 与 MEVORACH-1998 use_status 口径不一**：同为运行时参数（174/124）的量级锚点、同样的"摘要数值 + design 参数"用法，前者标 exploratory 后者标 development——同一用法两个用途等级，口径不自洽。
- **thermoregulation 参数区的归属混乱（已复核）**：`vasodilationGain` 的 note 把量级依据写给"Vargas 2020"（全库零登记的来源）且声称"恢复半衰期 ~68 min"，与其机制笔记 `krauchi-1994.md:33` 的禁推边界（"不可用于推导强迫升温后的快速退热常数"）直接冲突；`maxVasodilationKcalMin` 挂 `source: SRC-CRAMER-2019` 但 note 自述"沿用旧工程上限"、Cramer 笔记并不含该数值——source 应归 null。另外 `thermoregulation.ts` 头部只列 Cramer/Alber-Wallerström，未列实际被参数引用的 Krauchi/Wenger（脑 README:761 与 survey 文档都点明这两篇的机制出处），头部引用不全。
- **KRAUCHI-1994 笔记定量内容超 abstract_read 深度（子代理经 Europe PMC 核对摘要 PMID 8092328）**：笔记登记的"直肠温谷值约 05:00、峰值约 17:00、日常掩蔽幅 0.7–0.8 °C"在摘要中不存在，登记行却标 `abstract_read`；若数值确出自全文，应改 fulltext_read 并补定位，否则笔记超界。与 LEVIN-1985 同型。
- **brain/README.md:782-788 手动 sleep 参数表过期**：表列 5 项且 `naturalWakeMelatoninCeilingRelative` 写 0.9，实际参数文件为 **1.45** 且共 **23** 项（同文件 :272-294 自动表正确——子代理报"22 项"计数也有误，以本次复核为准）。
- **UVNASMOBERG-2020 csv 行内部矛盾**：`retrieval_status=abstract_read` 与同行 `locator="报告完整综述摘录"`不能同真，笔记自称"全文/系统综述报告摘录"——三处口径必须统一（已复核 csv 行与笔记头部）。
- **figaro-1997.md:61 笔记口径过时**：笔记写"hypothalamus-thirst.ts 首段不建口咽缓解支路"作为取舍背景，但 `interoception.ts` 已实现口咽快速缓解支路（参数 `interoception.thirst.oralReliefHalfTimeMin=2`/`oralReliefHalfDoseMl=20`，均 design/null——实现未盗用 Figaro 数值，合规；只是笔记描述与实现脱节）。
- **Hughes-2018 统计口径标注省略**：`hypothalamus-thirst.parameters.json` 两处 note 写 ±1.29/±0.07 但未注明类型（笔记与摘要明确为 95% CI 与 SEM；子代理经 Europe PMC 复核 PMID 29344350 摘要数值一致）——数值对，统计类型标注缺失。
- **thirst 渗透池对汗液路径的幅度高估**：`osmoticPoolReferenceMl` note 声称可"近似轻中度低渗出汗"的等效高渗升高，但按模型公式失水 1.4 L 时等效 ΔPosm ≈ +14 mOsm/kg，而 Cheuvront 笔记登记汗失 2% 体重仅 >+5 mmol/kg——对汗液路径高估约 2–3 倍。参数已标 design 且对纯水路径方向成立，但 note 措辞超出所引证据的幅度支撑（模型保真度问题，非冒充）。
- **blood 交感增益公式文档错误（实现为乘性、文档写加性）**：`blood.ts:18-23` 头注与 `blood/README.md:89-90` 把交感增益写为加性（`+ gain × sympatheticMm`），实现 `blood.ts:239-248` 为乘性（`× (1 + gain × mm)`），参数 note 写"乘数增益"与实现一致——头注/README 错。另 `blood.ts:12` 与 README 写死 `/ 30000`，实现优先取 `bodyFluid.referenceVolumeMl` 覆盖。已复核属实。
- **blood-oxygen 睡眠代谢因子未文档化**：`oxygen.ts:232-242` 实现含睡眠因子（清醒 1/深睡 0.85/其他睡眠 0.9），但头注公式只写 `max(0.2, 0.6 + 0.4 × T4)`，README 全文不提睡眠因子——0.85/0.9 是无标注的内联 design 值。已复核属实。
- **RACCUGLIA-2018 读取深度矛盾 + ± 类型风险**：csv 登记 `retrieval_status=abstract_read` 但 locator 写"Table 1; Fig. 5–7; Table 2–3"，笔记自称"按任务核定的表 1、图 5–7、表 2–3"——两者必有一误（与 FRECKMANN 同型）。另外笔记与 csv 均未注明留汗 126 ± 57 / 51.4 ± 27.5 的 ± 类型，但 `lib/wardrobe-templates.json` 直接断言 `"sd": 57`/`"sd": 27.5` 且 verify 工具用 withinOneSd 判据——若原文 ± 实为 SEM 则键名与判据都不成立；原文不在仓，未能核实。


### B.1 逐器官结论表

| 器官/单元 | 参数层合规 | 发现 | 结论一句话 |

| 器官/单元 | 参数层合规 | 发现 | 结论一句话 |
| --- | --- | --- | --- |
| stomach | ✅ | hydration.ts:10 措辞错误 1 处；README 参数表漏 gastricInhibitionGain 行 | 纪律良好，design/fitted_dev 标注准确，数值锚点经原文抽查一致 |
| small-intestine | ✅ | 无 | 未发现不一致；Péronnet 借用范围未越界 |
| duodenum / esophagus / colon / gallbladder / salivary-glands | ✅ | colon spec 漂移（spec≠实现）；saliva 头注滞后 1 处 | 全部 design/null，无偷用无来源数值 |
| pancreas | ✅ | FRECKMANN 读取深度误标、gasbjerg ×2 统计口径、Thorsteinsson-1985/Cryer 未登记引用、README 质量账过时 | 数值锚点经原文逐项核对一致；问题集中在登记层与文档层 |
| liver | ✅ | RIZZA/MEVORACH use_status 不一、负引用 SINDELAR 合规 | 算术链（174/124/0.12）复核正确 |
| glucose | ✅ | 无 | Dalla Man Table I 经原文图像逐格核对一致 |
| lipid-circulation / adipose / intestinal-lymph | ✅ | OpenStax 教科书未登记引用（方向级） | 全部 design/null |
| kidney | ✅ | VANKERREBROECK-2002 use_status 偏宽（snippet_only 却 development） | 纪律良好，昼夜文献引用均如实标注 |
| bladder | ✅ | 无 | DEWACHTER 410 mL 交接口径四文档一致（如实声明未核全文） |
| heart | ✅ | 头部"全 source: null"陈旧声明；kannankeril-2004 孤儿 | 睡眠底盘方向借用自洽 |
| lungs | ✅ | 头部陈旧声明、MITCHELL 张冠李戴、TSUJI 取值依据不闭合（Fujii 未登记）、sun-2002 孤儿 | 数值复算吻合；README 计数 17 正确 |
| skin | ✅ | Wenger 修正已落实；Tayefeh 未登记（措辞已如实） | 03838d9 修正到位，主文档有一处漏网 |
| skeletal-muscle | ✅ | README MET 区间下端无出处；kolterman×2/groop 孤儿（M6 预留） | 参数层干净 |
| adrenal | ✅ | 换算论证踩笔记禁推线（措辞级）；头部缺三要素 | 数值与笔记逐项相符 |
| thyroid | ✅（1 参数） | "游离"二字无出处 + 头部系数陈旧 | prior 使用正确 |
| parathyroid / epididymis | ✅ | 无 | 无 references 器官的正面样板：全 design/null 且如实声明 |
| pineal | ✅ | **DIJK-1995 错误归属（最重发现之一）** + 39.4 出处不可考 + Zeitzer 120 lx 行文 | 参数本身 design 合法，归属链错误 |
| mammary-glands | ✅ | 778 中间值无出处（终值可复核） | prior 使用正确 |
| ovaries | ✅ | README 文献清单漏 jones-2018（轻微） | STRICKER 逐日表抽样与笔记完全一致 |
| uterus | ✅ | 无 | design 借源方向锚定合规 |
| testes | ✅ | 头部错挂 KEENAN-2004 | 参数层干净 |
| sexual-response | ✅ | LEVIN-1985 潜伏期超登记深度（登记层）；README 两处笔误 | 脚本侧借用克制，未把未核数值写进参数 |
| brain-sleep/wake | ✅ | README 手动表过期 | 23 项参数标注自洽 |
| brain-thermoregulation | ✅ | Vargas 2020 未登记 + Krauchi 边界冲突 + maxVasodilation source 错挂 + 头部漏列机制来源 | 问题集中在血管舒张两个参数的归属链 |
| brain-notify | ✅ | 无 | 全 policy 自洽 |
| brain-autonomic/interoception/reward/endocrine/thirst/adh/pituitary | ✅ | Hughes ±类型省略、figaro 笔记过时、UVNASMOBERG csv 矛盾、渗透池措辞超界 | 数值锚点经原文复核一致；design 借用克制 |
| body-inputs（climate/clothing） | ✅ | RACCUGLIA 深度矛盾 + ±类型风险；clothing.ts 无证据头部 | 衣层数值链逐值一致；±类型是实质风险 |
| blood | ✅ | 交感增益公式文档错误（加性 vs 乘性） | 参数 note 与实现一致，文档错 |
| blood-oxygen | ✅ | 睡眠代谢因子未文档化 | 参数层干净 |
| body-water / calcium / body-composition | ✅ | 无 | 未发现不一致 |
| systems/* | — | nervous 两篇笔记孤证无消费者；其余 7 目录纯 legacy README 无来源声称 | 结构事实如实记录 |

**跨区系统性模式**（比单点发现更重要）：

1. **文档层漂移是最大类别**：脚本头部/README/spec/主文档与实际实现或参数文件脱节（heart、lungs、thyroid、blood、oxygen、pancreas README、colon spec、brain README、saliva、figaro 笔记、主文档 471 行），约占发现总数一半。模型行为与参数标注本身高度合规，但文档是"部位事实入口"，漂移会误导后续审计与取数。
2. **读取深度标注滞后于实际取数**：FRECKMANN/RACCUGLIA/UVNASMOBERG/KRAUCHI/LEVIN 五例，要么 locator/笔记显示已读全文图表而 csv 仍标 abstract_read（标注过时），要么笔记数值无法在声明取数位置找到（LEVIN/KRAUCHI，取数深度超登记）。
3. **未登记文献作定量支点**：Thorsteinsson-1985、Cryer、Fujii-2008、Tayefeh-1998、Vargas-2020、Stephenson-1984、Kuwabara、Exton-1999、Hayashi-2006、OpenStax 教科书——十来个名字在参数 note/笔记/README 中承担定量或方向佐证，但不在登记簿。参数本身 design 不构成冒充，但证据链末端悬空。
4. **"design + 借源"惯例未见成文定义**：67 个 design 参数带 source，语义是"方向/量级锚定，数值本身是工程值"；各分区核对显示该惯例执行一致且 note 大多如实，但字典没有定义这个组合，`prior` 同样缺字典定义（19 个在用，gateway 文档已用但未成文枚举）。

## C. 引用+建模覆盖度（每器官一表）

### C.0 全库参数标注状态总表（机检，当前 HEAD，452 个参数 / 36 个参数单元）

| 器官/单元 | 参数数 | design | prior | policy | unset | fitted_dev | 带 source 数 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| adipose | 7 | 7 | 0 | 0 | 0 | 0 | 0 |
| adrenal | 6 | 3 | 3 | 0 | 0 | 0 | 5 |
| bladder | 2 | 2 | 0 | 0 | 0 | 0 | 0 |
| blood | 8 | 8 | 0 | 0 | 0 | 0 | 0 |
| blood-oxygen | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| body-inputs | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| body-water | 2 | 2 | 0 | 0 | 0 | 0 | 0 |
| brain（11 份参数文件） | 181 | 152 | 5 | 20 | 4 | 0 | 36 |
| calcium | 8 | 8 | 0 | 0 | 0 | 0 | 0 |
| colon | 8 | 8 | 0 | 0 | 0 | 0 | 0 |
| duodenum | 3 | 3 | 0 | 0 | 0 | 0 | 0 |
| epididymis | 2 | 2 | 0 | 0 | 0 | 0 | 0 |
| esophagus | 3 | 3 | 0 | 0 | 0 | 0 | 0 |
| gallbladder | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| glucose | 5 | 5 | 0 | 0 | 0 | 0 | 1 |
| heart | 12 | 12 | 0 | 0 | 0 | 0 | 3 |
| intestinal-lymph | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| kidney | 19 | 17 | 2 | 0 | 0 | 0 | 3 |
| lib（sexual-release 共享判据） | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| lipid-circulation | 2 | 2 | 0 | 0 | 0 | 0 | 0 |
| liver | 13 | 13 | 0 | 0 | 0 | 0 | 2 |
| lungs | 18 | 18 | 0 | 0 | 0 | 0 | 4 |
| mammary-glands | 16 | 10 | 4 | 0 | 2 | 0 | 10 |
| ovaries | 7 | 4 | 3 | 0 | 0 | 0 | 6 |
| pancreas | 14 | 14 | 0 | 0 | 0 | 0 | 1 |
| parathyroid | 5 | 5 | 0 | 0 | 0 | 0 | 0 |
| pineal | 10 | 10 | 0 | 0 | 0 | 0 | 1 |
| salivary-glands | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| sexual-response | 11 | 11 | 0 | 0 | 0 | 0 | 0 |
| skeletal-muscle | 5 | 5 | 0 | 0 | 0 | 0 | 0 |
| skin | 6 | 6 | 0 | 0 | 0 | 0 | 0 |
| small-intestine | 17 | 17 | 0 | 0 | 0 | 0 | 4 |
| stomach | 22 | 21 | 0 | 0 | 0 | 1 | 4 |
| testes | 9 | 9 | 0 | 0 | 0 | 0 | 2 |
| thyroid | 1 | 0 | 1 | 0 | 0 | 0 | 1 |
| uterus | 9 | 8 | 1 | 0 | 0 | 0 | 4 |
| **合计** | **452** | **406** | **19** | **20** | **6** | **1** | **97** |

读法：design 406（89.8%）+ policy 20 是纯工程量；prior 19 是已发表文献锚点（非拟合非验证）；fitted_dev 仅 1（stomach 能量密度斜率，Camps 2016 开发集）；**validated 全库为 0**，与 blinding 全 results_seen 一致。带 source 的 97 个参数中多数是"design + 借源"（方向/量级锚定，数值本身是工程值）。

### C.1 逐器官覆盖度与证据强度点评

各分区报告的逐参数覆盖度表（452 个参数全量）已在子代理报告中逐格列出；全文复制无信息量，此处按"证据强度"归纳：

- **prior 级（19 个，文献锚点最强档）**：adrenal 3（Keenan EC50/最大分泌/清除半时）、brain 5（Hughes 口渴阈值/斜率、Odell TSH 半时、Veldhuis PRL 振幅、Keenan ACTH 半时）、kidney 2（Dalla Man k_e1/k_e2）、mammary 4（Kent 产奶率/容量/PAMR、Prime 挤奶 PAMR）、ovaries 3（Bull 周期三长度）、thyroid 1（Nicoloff 半时）、uterus 1（Bull 经期天数）。除 thyroid "游离"措辞与 Hughes ±类型省略外，数值与笔记/原文核对一致。
- **fitted_dev 级（1 个）**：stomach 能量密度斜率 53.75（Camps 开发集两臂斜率，非独立验证，标注正确）。
- **design + 借源（67 个）**：方向/量级锚定，数值工程值；核对下来借用范围基本克制（未把文献数值直接当参数值），少数超界已在 B 节列出。
- **纯 design/policy/unset（365 个）**：无证据声称、无冒充。

### C.2 无引用关键参数（"可补 / 难找 / 不适用"标注）

对"无引用但承担关键生理功能"的参数，逐区评估补证据的可行性：

| 参数群 | 可补性 | 说明 |
| --- | --- | --- |
| stomach 容量因子三件套 / 肠抑胃增益 | 可补 | 胃容量-排空关系有人体 MRI 文献（如 Kwiatek/Menne），肠抑胃反射有 CCK/GLP-1 输注研究；需新检索 |
| kidney 产尿基线 1 mL/min 与 ADH 增益形状 | 可补 | 24h 尿量与水利尿/抗利尿曲线文献丰富；M66 已登记六篇昼夜笔记待消费 |
| 睡眠压力率 0.08 mm/min / 恢复半时 150 min | 难找 | 无量纲 mm 是项目自有量表，人体文献无直接对应；只能借睡眠稳态模型的时间常数间接锚定 |
| 口渴口服缓解 2 min/20 mL | 可补 | Figaro/Gecker 类口咽缓解研究存在但多为定性；定量半衰期难 |
| 性反应饱和曲线形状系数 | 难找 | 无分档强度-潜伏期人体数据；LEVIN 全文可读但只是潜伏期分布 |
| 体温血管舒张增益/上限 | 可补 | Cramer 类热平衡文献含导度数据；需全文取数 |
| 汗/呼吸失水率 | 可补 | Mitchell/Gagnon 已在库但只作背景；静息不感失水有独立文献（如 laminaria/insensible loss 研究） |
| 结肠乳糖发酵/产气 | 可补 | 呼气氢试验文献丰富，但定量到 g/min 需建模换算 |
| 胆囊/唾液/十二指肠滤波 | 不适用 | BAU/LAU 等是项目自定义单位，无外部对应物，不应硬挂文献 |
| 血糖残余清除 60 min / 基础消耗 0.12 g/min | 可补 | Dalla Man 模型参数与 EGP 文献可给量级；注意笔记已声明不能从 V_G 推出 |
| 激素分泌增益/反馈系数（pituitary/adrenal 大部分） | 难找 | 剂量-响应人体数据多为病理或药理剂量，生理范围内稀缺 |
| 通知/提醒策略全部 19 项 | 不适用 | policy 本来就不该有人体证据 |

## D. 不一致清单与修法案（做 / 暂缓 / 不做）

逐条修法案均为**建议**，未批准前不实施。纯文档/标注修正均不动模型行为与参数值。

### D.0 已修复（本次清点内）

1. **csv `SRC-BYRNE-2005` 行 25→26 列错位**：插入 `stimulus = NA`（静息测量无刺激物）。纯标注修复，不动任何模型行为；修复后全表无列数不一致行，byrne-2005.md 不再是孤儿笔记。

### D.1 建议"做"（低成本、有正面证据的标注/文档修正）

| # | 位置 | 修正内容 | 依据 |
| --- | --- | --- | --- |
| 1 | `docs/gateway-and-scripts.md:471` | 删除死区参数"以 SRC-WENGER-1976/SRC-KENNY-2008 为机制背景"，对齐 source:null 口径 | 03838d9 唯一漏网矛盾 |
| 2 | `pineal/melatonin.ts:9`、`pineal/README.md:7,90`、`docs/gateway-and-scripts.md:541` | 清除 39.4 min 对 SRC-DIJK-1995 的错误归属；note 的"静脉褪黑素清除 39.4 min"说法补真实登记来源或改为纯工程占位 | 正面反证：DIJK 笔记不含褪黑素内容 |
| 3 | `testosterone.ts:4` | 删除 SRC-KEENAN-2004 引用（与睾酮无关，复制残留） | Keenan 登记内容是皮质醇动力学 |
| 4 | `thyroid/thyroid.ts:13`、`README.md:7` | 删"游离"二字（或改"T3（摘要未区分游离/总）"）；`thyroid.ts:5` 系数改 `max(0.2, 0.6 + 0.4 × T4)` 对齐 oxygen.ts | 笔记无"游离"；头部系数陈旧 |
| 5 | `heart.ts:27-28`、`lungs/ventilation.ts:43-44` | 头部"全部 source: null"声明改为与参数文件一致 | 参数实际带 3/4 项 SRC 方向引用 |
| 6 | `blood.ts:18-23` 头注与 `blood/README.md:89-90` | 交感增益公式改为乘性（与实现/参数 note 一致）；补 referenceVolumeMl 覆盖说明 | 实现复核：×(1+gain×mm) |
| 7 | `oxygen.ts` 头注与 blood-oxygen README | 补睡眠代谢因子（醒 1/深睡 0.85/其他 0.9）为 design 内联值的说明 | 实现有、文档无 |
| 8 | `stomach/hydration.ts:10` | "原文测的是胃内容量"改"原文测的是胃内水量" | Mudie 实测对象复核 |
| 9 | `lungs/README.md:255`、`skin/README.md:164` | 删去记名给 MITCHELL-1972 的"~20–30 g/h 皮肤+呼吸合并"数字；如需保留量级改为按笔记方程自算的 derived 外推（~9 g/h）并注明 | 笔记全文无此数字且不含皮肤失水 |
| 10 | `skeletal-muscle/README.md:117` | "1.7–3.3 MET"改为 ~2.5–3.3 MET（峰值）或删区间只留方向 | 1.7 下端无出处 |
| 11 | `sexual-response/README.md:9` | "6 项参数"改 8 项（response）+ 3 项（desire）；`:140` 时间区间按参数复算改写 | 与同文件 :146 自身矛盾 |
| 12 | `brain/README.md:782-788` | 手动 sleep 表更新或删除（自动表已正确）：0.9→1.45、5 项→23 项 | 与参数文件直接矛盾 |
| 13 | `pancreas/README.md:138-146,:154` | 质量账公式与肝释放描述更新为现行实现 | 实现描述过时，README 是事实入口 |
| 14 | `brain/references/notes/figaro-1997.md:61` | 更新"首段不建口咽缓解支路"的过时描述 | interoception 已实现该支路 |
| 15 | `hypothalamus-thirst.parameters.json:30,39` | note 补 ± 类型（95% CI / SEM） | 摘要原文明确，一行补齐 |
| 16 | csv GASBJERG-2019/2020 两行 + 对应笔记 | 2019 的 ± 类型改 mean±SD；2020 补安慰剂臂 ±154 并删"未列离散度" | 摘要原文复核 |
| 17 | csv FRECKMANN-2007 行 | retrieval_status 改 fulltext_read（Table 4 已对照全文） | 笔记逐格摘录全文表格 |
| 18 | csv KRUGER-2003/LEVIN-1985 行 | note_path 的中文注解分离到 screening_note；路径层级修正（或改为"见符号链接 organs/human-organs/sexual-response/references/notes/"的仓内写法） | 字段不可机读 |
| 19 | csv LEVIN-1985 行 + 笔记 | 潜伏期数值标注"超出摘要、待全文核对"，measurement 分母写"未报告"；拿到全文前不得当已登记证据引用 | efetch 复核摘要无此统计量 |
| 20 | `lungs/README.md:258` | 文献清单补 sun-2002.md；ovaries/README.md:61 补 jones-2018.md | 清单完整性 |
| 21 | `docs/superpowers/specs/2026-11-24-bowel-design.md:47` | spec 数值与实现漂移加勘误注（0.001 线性 → 0.01 指数），或在文首注明"数值以实现为准" | spec 是两个器官文档的设计入口 |
| 22 | `thermoregulation.parameters.json:143,151` | vasodilationGain note 删除"Vargas 2020"（未登记）与"~68 min"（撞 Krauchi 禁推边界）；maxVasodilationKcalMin 的 source 改 null | note 自述沿用工程上限，Cramer 不含该值 |
| 23 | `thermoregulation.ts` 头部 | 补列 SRC-KRAUCHI-1994/SRC-WENGER-1976 并写明"仅支撑方向" | 参数实际引用这两篇机制 |
| 24 | csv UVNASMOBERG-2020 行 | retrieval/locator/笔记获取状态三处口径统一 | abstract_read 与"报告完整综述摘录"不能同真 |
| 25 | `adrenal/cortisol.ts` 头部 | 补齐 citekey/笔记路径/原文定位三要素 | 四要素惯例 |
| 26 | `mammary-glands`：kent-2006.md 与 milk.parameters.json:12 | "778 mL/day"中间值写明出处或改按 788 g/24h 直折（0.547≈0.54） | 换算链出现无出处数字 |
| 27 | `clothing.ts` | 头部补证据块（Munk 湿时长拆分与 odor null 边界、ISO/Raccuglia 各不支撑什么） | 对齐生理脚本惯例 |
| 28 | `saliva.ts:31-34` 头部 | 补一句"duodenum 现自读参数、consumerParameters 仅为对照" | 头注滞后于实现 |

### D.2 建议"暂缓"（需要裁决、取数或跨区统一口径）

| # | 事项 | 卡点 |
| --- | --- | --- |
| 1 | RACCUGLIA-2018 留汗 ± 类型核对；若不能核实，`lib/wardrobe-templates.json` 的 `sd` 键改 `reported_unlabelled` 口径，verify 工具判据改名 | **已于 2026-12-11 解决**：原文实为 CC 开放获取，全文核对确认 `mean ± SD`（Methods 明文声明），`sd` 键名与 verify 判据维持有效，无需降级 |
| 2 | RACCUGLIA-2018 retrieval_status 裁定（升级 fulltext_read 或笔记降级） | **已于 2026-12-11 解决**：升级 `fulltext_read` / `free_fulltext`；同时更正 csv 误记标题（真标题 *Spatial and temporal migration of sweat: from skin to clothing*）与队列构成（涤 4 人为棉 8 人子集的重复测量交叉设计，非独立队列）；笔记补样衣总容量 305.5 g、50 min 饱和度 41% 与 9.3% 的绝对分母口径 |
| 3 | KRAUCHI-1994 全文核对后改 fulltext_read 或笔记降格 | 需全文获取 |
| 4 | LEVIN-1985 全文获取后核对潜伏期统计量与分母 | 订阅文献 |
| 5 | DEWACHTER-2003 FSF/FDV/SDV=190/268/410 mL 全文核对 | Wiley 付费墙；410 是尿意归一化锚点 |
| 6 | csv VANKERREBROECK-2002 use_status 改 exploratory（snippet_only 撑不起 development） | 单行修改，但与昼夜文档使用方式关联，建议一并看 |
| 7 | RIZZA-1981/MEVORACH-1998 use_status 统一 | 需先定义 exploratory/development 分工 |
| 8 | 字典补 `prior` 定义与"design+借源"组合语义、exploratory/development 分工 | 跨器官口径，需所有者定夺 |
| 9 | 脚本头部四要素的强制范围裁定（负引用/纯 design 脚本是否豁免）+ 23 个缺口脚本的补齐 | 先定口径再动手 |
| 10 | 孤儿笔记用途登记（kannankeril-2004、sun-2002、kolterman×2、groop、basu/bock/singhal/polonsky/firth）在器官 README 证据节各加一行状态说明 | 低成本但面广 |
| 11 | SEBARATNAM/SCHAMBERG 笔记迁入 brain/references/notes/ 或维持孤证 | 取决于 M1 症状量表消费点是否仍在路线图——**需用户决定**。**已于 2026-12-11 经用户裁决迁移实施**：`git mv` 两篇至 `organs/human-organs/brain/references/notes/`，csv note_path 更新，brain README §6 证据入口挂行，归属改为脑/体感读出；interoception 撑感增益仍为 design 只借方向 |
| 12 | 未登记文献（Thorsteinsson-1985、Cryer、Fujii、Tayefeh、Vargas、Stephenson、Kuwabara、Exton、Hayashi、OpenStax）正式登记或统一清理措辞；教科书类引用是否入登记簿需定政策 | 需实际检索核对摘要，工作量中等 |
| 13 | thirst 渗透池汗液路径高估 2–3 倍在 README 未建模清单补一句 | 等下次触碰该文件 |
| 14 | stomach/README 参数表补 gastricInhibitionGain 行；exocrine/bile/gallbladder/clothing 参数补 range 元数据 | 纯一致性 |
| 15 | pancreas 5 篇 M6 对照孤儿笔记在 README 证据入口加链接 | 低成本 |
| 16 | stomachGhrelin.nutrientGain 单位 min/kcal 与无量纲抑制量纲不符 | 参数口径维护者决定，涉 schema 消费者 |
| 17 | m1-scope 计划文档死链（systems/ 路径） | 历史文档，除非仍是活路线图否则不值得回改 |
| 18 | baselineMl 等"design 借源"是否统一改 null | 需先定 source 语义，见 D.2-8 |

### D.3 建议"不做"

| # | 事项 | 理由 |
| --- | --- | --- |
| 1 | 为 colon 乳糖公式内嵌常数、response.ts 激素常数补参数条目/来源 | 无消费者的工程占位，按"没有消费者的差异不建模"纪律不应扩张参数面 |
| 2 | 为 epididymis/parathyroid 等无来源器官补装饰性引用 | 全 design 现状自洽且如实 |
| 3 | pineal 抑制函数形式改 logistic-with-hill | 模型改动而非证据修注，超范围 |
| 4 | 摘要级数值的一手原文全面复核（Stricker/Hoskova/Blaicher 等"报告摘录"类） | csv 已如实登记 abstract_read；升级需全文获取，单独立项 |
| 5 | Leone/Levine/Péronnet 全文数值二次复核 | 笔记复核记录完整，抽查四来源全一致，重复复核性价比低 |
| 6 | grimm-2023/zhu-2013 补笔记 | candidate 且未被引用，note_path=NA 合规 |
| 7 | 把 circadian/sleep/notify 参数升级为 prior/validated | spec 给定 design 默认，无独立验证来源 |
| 8 | 重跑已核对正确的数值链（174/124/1.88/53.75 等） | 算术与原文均已复核一致 |

## E. 未能核实清单

按纪律登记：以下条目在本轮无法核实，不猜、不写死。

1. **LEVIN-1985 潜伏期 7.8±6.2/5.8/0.75–25 min 的真实性、分母与统计口径**——摘要中不存在，全文为订阅文献未获取。
2. **KRAUCHI-1994 直肠温谷/峰钟点与掩蔽幅度**——摘要不含，未能获取全文；Europe PMC/PubMed 反爬限制。
3. ~~**RACCUGLIA-2018 留汗 ± 类型（SD/SEM）、队列构成（棉 n=8 + 涤 n=4 是否同一批人交叉）、实际取数深度**——原文不在仓。~~ **已核实（2026-12-11）**：± 为 mean ± SD；涤 4 人是棉 8 人子集的重复测量交叉设计；全文本地留存（gitignore）。
4. **"Vargas 2020"是否存在及内容**——未登记，无法定位文献本体。
5. **Thorsteinsson 1985 的 3.89 nmol/L 与 Cryer 阶梯钳夹 68 mg/dL**——经典值方向无误但未登记、无法核对原文。
6. **DEWACHTER-2003 FSF/FDV/SDV=190/268/410 mL**——交接值，原文表/图从未复核（笔记/csv 如实登记）。
7. **Tayefeh 1998 的 0.2 °C 与"凌晨加宽 2 倍"**——未登记；skin 死区 0.25/0.45 与其的对应关系无法确认。
8. **Nicoloff-1972 的 0.68/day 与 26.1 L/day 是否真在 1972 年 JCI 摘要中**——表格感数值出现在摘要里不寻常，需全文；"游离 T3"是摘录者笔误还是原文限定同此。
9. **Somers 1993（41%/215%）、Fabian 1969（3.2–4.8 min）、Keenan ACTH 20±1.3 min、Horrocks mesor 区间**——Europe PMC 无摘要文本，只核到笔记—csv—脚本三方自洽。
10. **kruger-2003 笔记提及的 PRL 半衰期 34.6 min**——PubMed 摘要无此数值，笔记未注明出处（实际源自 Roelfsema 慢相，但链条未在笔记中写明）。
11. **Andersen 1990 尿样收集间隔与例数**——摘要未报告，"至少 20 min 无效应"只是观察下限。
12. **Koopman 1989"相对振幅 33%"的定义**——摘要未写，笔记如实不推测。
13. **Neder 2003 fR/VT 单位反推 VT 的换算分母口径**——笔记作者的换算过程未展开。
14. **sweatDamp 4.5 mL/min 的 Emax→蒸发速率推导链**——derived 值，推导不在任何笔记中。
15. **系统性限制**：凡 csv 标 `abstract_read`/`unknown` 的来源（占被引用 development 源的 26/35），笔记中数值本质是调研报告转述摘录，一手原文未读；本轮核对只能保证"笔记 ↔ 参数 ↔ 脚本"三方一致，不能保证转述本身忠实于原文。抽查的 8 个来源（Mudie/Camps/Tougas/Cummings/Vasavid/Gasbjerg×2/Hughes/Levin）原文与笔记均一致，未发现转述错误，但样本不能外推到全部。
16. **mammary 778 mL/day 中间值出处**、**sebaratnam/schamberg 数值的一手核对**（只做了笔记↔csv↔plan 内部一致性）。

## F. 子代理报告质量控制（主代理复核记录）

分区报告中的关键发现均由主代理逐条复核原文件后采纳；复核中发现的子代理误判登记于此：

- heart/lungs/skin/muscle 分区报告称"lungs `ventilation.parameters.json` 实际只有 15 项参数、README 的 17 项计数错误"——**复核不成立**：当前 HEAD 该文件为 17 项，README 计数正确，此条不采纳（该分区其余关键发现逐项复核属实）。
- brain 睡眠分区报告称 sleep 参数"22 项"——复核实为 **23** 项；其指出的"README 手动表过期（0.9 vs 1.45）"本身属实并采纳，但引用其计数时以复核值为准。
- 其余分区报告的抽查（每区至少 1–3 条）均与原文相符，未发现其他误判。
