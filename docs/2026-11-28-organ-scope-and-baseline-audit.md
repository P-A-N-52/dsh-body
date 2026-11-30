# 器官范围与个体基线审计备忘

**建议先让现有身体稳定走完日常回放，再补有下游读数的最小切片。** 本备忘是 M19–M23 的取舍记录，不代表批准或完成建模。以 `6c05ad2` 工作区代码为现状锚点，调查结果保留各自的快照与验证层次。按[建模准则 44–73 行](superpowers/specs/2026-11-20-organ-model-design.md#L44-L73)，先问谁读、证据是什么、是否破坏单写者与轮初快照。插件主要关心身体内部状态；室温、衣物最多是可选外部输入，不做天气服务、地图或角色行动编排。

## 基线：先分清设计默认、个体设定点和报告参照

[根](../body-modules.json)、[女性](../body-modules.female.json)、[男性](../body-modules.male.json)是独立清单和存档。默认 `75 kg / 170 cm`；`profile` 和稀疏 `parameters` 在启动、导入模块前注入，显式覆盖优先于自动体重缩放，不写回证据默认值、不热切换（[`lib/parameters.js`](../lib/parameters.js)）。只对有依据且配对的容量、存量、供需速率做缩放，不能把所有浓度、阈值、增益一起乘体重。

**覆盖与抽测界限：** 根/女/男清单共 `43 / 46 / 45` 条部位入口。M19（`d5e27a8`）每份核对 19 个燃料、体液和心肺部位，A/B 是隔离的 Node v24 模块心跳；M20 核对其余 `24 / 27 / 26` 条，真实本地 Gateway 三清单 A/B 只深入皮质醇和甲状旁腺激素两条轴。清单已扫不等于全部字段和分支已运行，也不覆盖 DI、无肢体等替代清单，更不是人体或宿主验证。

- **证实脱钩｜胰岛素静息参照。** [`pancreas/insulin.ts:56–74`](../organs/human-organs/pancreas/insulin.ts#L56-L74) 的 basal 从 `60` 调到 `120 pmol/L`，但[肝](../organs/human-organs/liver/glycogen.ts#L233-L248)、[肌](../organs/human-organs/skeletal-muscle/glucose-uptake-core.ts#L192-L207)仍除以 `60`。固定绝对浓度 `120 pmol/L` 时两者请求不变；同一葡萄糖激励、各喂自身静息胰岛素时，肌请求 `0.06179 → 0.12358 g/轮`。小肠也用 `60`，但该项默认增益为零，未证实默认吸收变化。保留绝对浓度；要表达“相对本体静息”时由胰腺同时发布归一值，组织局部的半饱和常数与增益不共用。
- **证实错配｜同一葡萄糖质量的两种换算。** `75 kg`、`27 g` 池仍是 `360 mg/kg`；仅把[血糖分布容积](../organs/human-compartments/glucose/glucose-core.ts#L131-L148) `1.88 → 2.00 dL/kg`，发出的浓度 `191.49 → 180 mg/dL`。[肾糖排泄](../organs/human-organs/kidney/glucose-excretion.ts#L93-L104)仍用旧容积逆算为 `360 → 338.4 mg/kg`，跨过 `339 mg/kg` 阈，排泄请求 `0.0007875 → 0 g/轮`。由血糖发布与浓度同一快照的 `mg/kg` 或有效容积；肾阈与速率的独立先验不跟着改。
- **待产品决定｜血压按个人静息归一，还是保留群体标尺。** 心率静息设定 `70 → 80 次/min`，静息心输出 `4,900 → 5,600 mL/min`；[血液压力模型](../organs/human-compartments/blood/blood.ts#L238-L248)仍以 `4,900 × 体重/75` 为分母，喂入各自静息输出时 `120/80 → 128.29/83.27 mmHg`。是否要把个人静息仍显示成 `120/80` 是产品选择，A/B 不足以判定它是错误。

- **证实脱钩｜皮质醇正常参照。** M20（`910282e`）只改 [`adrenal.referenceCortisolNmolL`](../organs/human-organs/adrenal/cortisol.ts#L24-L65) `180 → 240 nmol/L`，[下丘脑](../organs/human-organs/brain/hypothalamus-endocrine.ts#L109-L115)、[垂体](../organs/human-organs/brain/pituitary.ts#L174-L180)和[体感](../organs/human-organs/brain/interoception.ts#L670-L690)仍以 `180` 为分母，首轮 CRH `1 → 0.99239`、ACTH `12 → 11.86375 pg/mL`、压力感 `0 → 16.67 mm`。统一 `80 mg/dL` 低糖输入时肝产糖 `0.246 → 0.328 g/轮`；未证实常态肝输出随之变化。优先对齐正常反馈和中性体感，超基线门槛另定。
- **证实脱钩｜PTH 与钙；另有旧档残值。** [甲状旁腺](../organs/human-organs/parathyroid/parathyroid.ts)只改 PTH 基线 `30 → 45 pg/mL`，首轮[血钙](../organs/human-compartments/calcium/calcium.ts) `9.5 → 9.50143 mg/dL`、骨钙 `100 → 99.9998 g`；另一次仅改钙参照 `9.5 → 10 mg/dL`，高钙体感代理 `25 mm`。联动对齐五个现有覆盖键后为 `Ca 10 / PTH 45 / 骨钙 100`，高低钙读数均为零。撤掉 `parathyroid` 入口但保留存档 `PTH 45` 仍会被消费，空档不漂。修正时一起验收有效参照和模块缺席/旧档语义，不清空整份存档。

**不要一刀切。** 体液参照覆盖已传到血容量/GFR/ADH 链，血氧已读上游肺供氧能力。反馈设定点、报告参照、缺部位回退和提醒策略不是一个量：[口渴参数](../organs/human-organs/brain/hypothalamus-thirst.parameters.json)的工程静息与 Hughes 起坡先验都为 `285.23 mOsm/kg`，同值不等义，不因改个体静息而连带改先验；尿意参考 `410 mL` 也不等于 `>600 mL` 排空或通知阈。[体感](../organs/human-organs/brain/interoception.ts)的 `0–100 mm` 是跨个体共用的代理量表，改个体分数不改尺子。

## 器官取舍：优先补质量去向，不按解剖名录拆模块

[胃动力](../organs/human-organs/stomach/motility-core.ts)解析体积、能量、碳水和餐型，[小肠](../organs/human-organs/small-intestine/water-absorption.ts)结算水与可消化碳水，[胰腺内分泌](../organs/human-organs/pancreas/insulin.ts)提供胰岛素浓度代理与相对胰高血糖素，都不是脂质吸收。M21（`690f942`）在内存只改 `fatG: 0 → 20`，同为 `450 mL / 540 kcal / 60 g 碳水 / mixed / 3 min`，`parseIntake` + `advanceStomach` 八轮轨迹完全一致：说明现胃不读 `fatG`，不说明人体对脂肪无响应。

历史上[胆囊不做](virtual-body.md#L554)的前提是**没有脂肪消化链消费者**，现状仍成立，不是永久排除。M22 核对三份清单与实际部位 ID：骨髓、脾、淋巴结、淋巴管均未加载；骨钙不是骨髓，经期水账也不等于扣血红蛋白（Hb）。

| 部位 | 现状与取舍 | 上下游和一个可观察场景 |
| --- | --- | --- |
| 脂肪组织 | 无独立储脂池；肝/肌糖原不是脂肪。**有条件再做**：血中膳食脂质有存储或长程能量消费者后，做单一脂肪 TG 库；可借鉴请求—结算接口，不能把摄取的葡萄糖按同克记为储脂。 | 餐后膳食 TG → 储脂；两餐间动员的游离脂肪酸（NEFA）另算，不当成餐后 TG。验收看存量与进出账，不用体重或饱感代替。 |
| 胆囊 | 无独立储放。**有条件再做**：餐史和回填能改变下次供胆且有消化端消费者时，才做最小库存；否则沿用历史边界。 | 肝生成胆汁 → 胆囊浓缩储放 → 十二指肠；同一含脂餐在不同餐间隔下，比较释放时间窗。 |
| 胆道 | [肝](../organs/human-organs/liver/glycogen.ts)只做糖原相关功能，无胆汁生成/排泄链。**近期不拆**：先用通量/纯函数表示有效供胆；只有输送差异有读者才加状态。 | 肝/胆囊 → 胆道 → 十二指肠；正常含脂餐看有效供胆何时到达肠端，不模拟管段、压力或病理。 |
| 胰腺外分泌 | `pancreasEndocrine` 不是外分泌。**近期候选**：已有脂质输入和肠端消费者时，先用有效脂肪酶作用（脂解率/时滞），不拆酶谱、导管或胰液 pH。 | 餐脂＋乳化条件 → 脂解 → 可吸收长链脂质；比较已知脂量餐的消化去向与运达曲线，不用血糖证明脂解。 |
| 骨髓 | 无造血；[血容量](../organs/human-compartments/blood/blood.ts)与[血氧](../organs/human-compartments/blood-oxygen/oxygen.ts)没有 Hb 存量。**有条件再做**：先有载氧消费者，按 Hb 质量与有效全血体积求浓度，再看氧含量乘心输出的输送量；不把低 Hb 强行变成低 SpO₂。 | 正常红细胞更新 → 血液载氧 → 日常活动耐力；同饱和度能区分输送后，再验多周生成/清除，不期待几分钟内有造血体感。 |
| 脾 | 无独立切片。**暂缓；通常不单列**：先在未来血细胞池统一表达老化清除，避免双扣；有独立储留/清除消费者才拆。 | 老化红细胞 → 清除/回收 → 血细胞周转；健康多周回放看周转账与载氧不漂，不凭空添脾体感。 |
| 淋巴结 | 无独立结点。**健康切片不做**：结点的过滤与免疫监视没有近期消费者，不为长链脂质转运单独建模，不扩展病原体机制。 | 组织/肠淋巴 → 滤过后回流；同一含脂餐的迟发负荷已能在转运账表达时，不加结点状态。 |
| 淋巴管 | 无在途脂质切片。**近期候选**：肠端有长链输入、下游能读迟发负荷时，只做肠源转运；另有独立间质/血浆后，才评估组织液回流。 | 小肠长链脂质 → 肠淋巴在途 → 静脉侧膳食 TG 接收池；普通含脂餐看先入途、后出站、餐间耗竭。 |

M21/M22 的接口只取**长链膳食脂质**：通量用 `g 膳食 TG（甘油三酯）当量/轮`，在途用 `g`。已知或标明来源的估值可入账，未知不是零；不从总 `kcal` 倒推脂量，也不在已有能量上再加一次。TG 当量追踪同口径的膳食来源质量；供胆/脂肪酶效应是代理，不进脂质账。不同阶段同轮转移只计一次，不把 `mL` 淋巴液、`mg/dL` 血脂、`kcal` 或葡萄糖 `g` 混进来；未区分血浆/间质而共用一个体水池时，不向它另加回流 `mL`。脂肪组织、骨髓、淋巴是组织/隔室/网络，不必照器官目录拆（[设计 156–160 行](superpowers/specs/2026-11-20-organ-model-design.md#L156-L160)）。

## 已有器官优先补读数，避免重复建模

- **便意/排后缓解**：[`colon`](../organs/human-organs/colon/colon.ts) 有粪便量、`defecate` 与便意代理；[`interoception`](../organs/human-organs/brain/interoception.ts#L777-L784) 已软读便意。先回放检查积累—排出—下一轮缓解；只有能区分结肠总量与直肠局部充盈（如同总量、不同便意）时再拆直肠。
- **饮水先期解渴**：[`saliva`](../organs/human-organs/salivary-glands/saliva.ts) 提供口腔湿润度，[`esophagus`](../organs/human-organs/esophagus/esophagus.ts) 提供食团/转运读数、不重复把水送进胃；[`hypothalamusThirst`](../organs/human-organs/brain/hypothalamus-thirst.ts) 尚无口咽快缓。若一小口水在吸收前的短暂缓解值得表达，先在现有感觉链补短时信号，不改水账、不单拆口咽。
- **呼吸肌做功**：[`lungsVentilation`](../organs/human-organs/lungs/ventilation.ts) 已调通气，`interoception.dyspneaMm` 读氧亏代理；尚无独立呼吸肌做功。健康日常活动若要在氧供应尚足时读出费力，先验收新增的费力读数与气促可区分；没有这个消费者就不拆膈肌，也不从通气量直接换算功。

## 工具：一个行为入口，不等于器官函数 RPC

M23 在 `b2fcb0d` 核对：宿主只注册 [`body_act`、`body_state`、`body_bind`](../tools.js#L1731-L1743)（入口 [`index.js:226`](../index.js#L226)）。[`actionTypes`](../gateway/actions.js#L83-L99) 汇成 `动作名 → moduleIds[]`，表示能力而非一对一调用；[`BodyWorker`](../gateway/body-worker.js#L117-L164) 各心跳收到同一批原始动作，自行检查。Worker 内部 `io.call`（旧路径）和清单注入读数都不是宿主可调用函数。`body_state` 只读最近提交的状态并转成定性感受；`body_bind` 管会话归属和绑定休眠，不改存档的 `active`，两者都不是行为入口。

1. **喝水**：仍用 `body_act` 的 `drink`（描述，或保留 `volumeMl` 等原扁平字段）。食管、胃各消费同一动作；小肠吸收、口渴等随后按轮初心跳自调，不新增 `swallow` 或 `absorbWater` tool。入队不是水已入体，`applied` 只说明该批提交成功。
2. **排便**：含 `colon` 的身体声明 `defecate`，仍走 `body_act`；空结肠也可能成功提交，但 `defecatedG` 为零。`body_state` 读排后感受，不触发排便；胃肠转运、胆汁或淋巴将来的调节也应由心跳完成，不添角色动作。

兼容路径：保持现有动作名、扁平载荷、描述翻译、动作 ID/重试和 `POST /actions`；有独立参数契约的动作才增**可选、白名单**的描述/规范化，沿用无描述时的现有验参路径，语义仍由模块兜底，不开放传任意函数名。当前 [`tools.js`](../tools.js#L1143-L1219) 和 [`action-translator.js`](../action-translator.js#L97-L123) 对扩展动作主要验名称，允许带扁平字段；全局能力枚举是多身体并集，实际执行按目标身体过滤（[`multibody.js`](../multibody.js#L264-L271)、[`tools.js`](../tools.js#L1245-L1254)）。这不是实际宿主已经能按会话动态更新 schema 的证明。

## 先后顺序与验证门槛

1. **先处理停表风险并固定工程回放口径。** M12（`c75f558`，真实本地 Gateway，非宿主或人体）正常三餐 A 在第 2,606 轮停止（最后提交 2,605）：肌肉摄糖三出口将余量给最后一区，结算器却按键排序，浮点逐次扣减使最后一笔略超可用量，整轮作废。定位：[`glucose-uptake-core.ts:222–238`](../organs/human-organs/skeletal-muscle/glucose-uptake-core.ts#L222-L238)、[`operations.js:198–234`](../gateway/operations.js#L198-L234)。把同序结算、多出口边界和长跑回归作为前置，不放宽守恒掩盖错误。另一等份三餐 A/B 都完成 4,320 轮；B 少饮 300 mL，累计少排尿约 297 mL，72 h 体液水差约 2.6 mL；只是该模型的回路回收，不能外推为人体校准。静息肺失水两组为零，A 肝糖原同相位 `80 → 26.3 → 0 → 0 g`，也不能写成全身恢复稳态。既有 `npm test` 一次 `1092/1093`，失败归到 [`water-gateway` 测试文件](../test/organs.water-gateway.test.mjs)，单跑该文件 `13/13`；另一实验树交付 tip `1096/1096` 不覆盖前者，也不代表每次都绿。本备忘没有修停表或重跑这些用例。
2. **再补已证实的基线错配和现有闭环。** 先让同一反馈环读同一自身参照，另定绝对报告/提醒锚点；重放默认值、显式覆盖与旧档的对照，不把钳位或没有报错当恢复。优先核对静息失水和跨日糖原储备，再挑一个能直接读出的日常感觉；不为铺全解剖名录加字段。
3. **最后按消费者启用脂质薄切片。** 定已知输入、出站读数/接收者与质量账，做一条可回放的肠端脂解 → 长链转运；有独立差异再加胆囊、胆道或储脂。造血/脾/淋巴结不阻塞。用同体积、同总能量、同碳水的已知组成对照区分脂质时序，回放同时查质量闭合、轮次延迟和旧档行为，勿把方向一致写成生理拟合。

**证据门槛：** [OpenStax *Anatomy & Physiology 2e*](https://openstax.org/details/books/anatomy-and-physiology-2e) §§18.3、21.1、22.5、23.6–23.7（图 23.33）、24.5 只支撑造血/载氧、淋巴和消化储用的定性路径；Levine 饱感 VAS、Camps 胃排空与总血 TG 都不是该餐吸收克数。要标定脂质时序，优先找健康混合餐的已知脂量及餐源乳糜微粒 TG 示踪；没有脂肪特异饱感证据，不许诺体感差异。按[来源登记](../organs/human-organs/references/source-index.csv)保留健康人群、原单位、时间零点、统计量与原文出处；无直接数据标 `design`，未知标 `unset`（`null`），通知阈标 `policy`。工程回放（[`scenarios/`](../scenarios/) / [`tools/replay.mjs`](../tools/replay.mjs)）记录快照、清单、供给与实际提交轮数；拟合外的独立数据另验时序和幅度，真实宿主交互另验。
