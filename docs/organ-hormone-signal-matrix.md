# 器官激素与信号调节对照表

**用途。** 回答三个问题：当前虚拟身体有哪些器官/部位；每个部位实际接入了哪些激素或信号；与现实相比缺了哪些、对当前模型影响多大、这些缺失项还有哪些跨器官作用。本文是现状梳理，不是功能清单或实施计划。

**口径。** 以当前 HEAD 的脚本、`*.parameters.json` 和 `body-modules*.json` 为准；README 只用于解释边界，个别 README 的计数或“未建模”说明已落后于代码，冲突时以代码为准。表中“已建模”指代码中有字段/参数且进入方程、能影响输出；“读数”指有状态量但没有下游消费者；“未建模”指没有字段或逻辑。参数状态（`design` / `prior` / `policy` / `unset` / `fitted_dev`；当前没有 `validated`）见各 README 与 `organs/human-organs/references/source-index.csv`。

**影响判定。** 这里的“大/中/小”是相对**当前模型已建模场景**的失真程度，不是临床重要性：

- **大**：缺失会改变进食、运动、睡眠、应激、月经等常见场景的主要输出，或让一个已有闭环缺一半。
- **中**：只在特定场景或较长时间尺度明显，或已有代理部分覆盖。
- **小**：当前模型没有对应底物/状态，补上后对现有输出影响很小；不代表现实中不重要。

## 清单覆盖

| 清单 | 声明脚本数 | 相对根清单的增减 | 说明 |
| --- | --- | --- | --- |
| `body-modules.json` | 49 | — | 默认成人身体：内分泌中枢、代谢、心肺、肾/水、消化、体温、神经行为；含参数默认 `unset` 的 `energyBalance` 能量平衡结构与默认 9 项参数全 `unset` 的 `muscleCondition` 肌肉条件结构；不含性腺、泌乳、脂质预设和 NSFW。 |
| `body-modules.female.json` | 52 | +`ovaries`、`uterus`、`mammaryGlands`；`water`→`water.female`、`glucose`→`glucose.female` | 女性生殖与泌乳链；必须使用独立存档。 |
| `body-modules.male.json` | 51 | +`testes`、`epididymis` | 男性生殖链；必须使用独立存档。 |
| `organs/presets/human-lipid/body-modules.json` | 58（裸仓 56） | +`liverBile`、`gallbladder`、`pancreasExocrine`、`intestinalLipid`、`intestinalLymph`、`lipidCirculation`、`adipose`；`stomach` 换脂质入口；另声明可选 2 条 NSFW 脚本（`sexualResponse`、`sexualDesire`） | 独立脂质预设清单，不是叠加选项；未装 NSFW 包时可选条目跳过（裸仓 56 部位、51 参数文件；装包后 58 部位、53 参数文件）；`energyBalance` 与脂质链不连接。 |
| NSFW DLC | +2 | `sexualResponse`、`sexualDesire` | 由同级 `dsh-body-nsfw` 内容仓提供；主仓不内置清单文件和器官目录，未装包时不加载。 |
| `organs/presets/low-insulin-response/body-create.json` | 49（同根清单） | 仅覆盖 `liver.insulinSensitivity`（`0.5→0.125`）与 `muscleGlucose.insulinSensitivity`（`1→0.25`） | M6 可选建档预设；保持 `body-modules.json` 与默认初态完全不变，用于对照低胰岛素响应。 |

## 主表

> “现实中的主要调节”是教科书级简化清单，不是系统综述，也不穷举所有旁分泌/局部介质。未纳入项的“影响”按上面的当前模型口径判断。

| 系统 | 器官/部位（部位 id） | 当前已建模的激素/信号 | 现实中的主要调节（非穷举） | 未纳入的激素/信号（影响） | 未纳入项的其他作用 |
| --- | --- | --- | --- | --- | --- |
| 中枢内分泌 | 下丘脑-腺垂体轴（`hypothalamusEndocrine` + `pituitary`） | TRH→TSH、CRH→ACTH（驱动）；T4/皮质醇负反馈；CAR 晨峰、低血糖/运动/交感应激；PRL（昼夜/睡眠/吸吮/高潮）、OT（吸吮/唤起/高潮） | TRH→TSH→T4/T3；CRH→ACTH→皮质醇；GnRH→LH/FSH；GHRH/生长抑素→GH；多巴胺→PRL；视上核/室旁核→AVP/OT | GnRH/kisspeptin（中：生殖轴无脉冲驱动，当前用固定曲线）；GHRH/GH/IGF-1（小-中：无生长和长期合成代谢）；多巴胺（小：PRL 已有经验式）；生长抑素（小-中）；绝对浓度/脉冲/结合蛋白（中） | GnRH 驱动青春期与生育；GH 促生长、蛋白合成、脂解并拮抗胰岛素；多巴胺影响情绪/运动并抑制 PRL；生长抑素旁分泌抑制胰岛素、胰高血糖素和 GH |
| 中枢内分泌 | ADH 与口渴（`hypothalamusAdh` + `hypothalamusThirst`） | 水亏缺+血容量→ADH 相对值→肾尿量（驱动）；水亏缺→等效渗透压→口渴（读数，进内感受/通知） | 血浆渗透压↑→下丘脑渗透压感受器→AVP；有效循环血量↓/AngII→AVP；V2 受体→AQP2 水重吸收；口渴由渗透压、血容量、AngII 驱动，口咽/胃部水接触快速抑制 | 真实血浆渗透压/钠（大：当前只有归一化水亏缺代理）；RAAS/AngII（大：容量、ADH、口渴都缺上游）；压力感受器（中）；口咽快反馈（中：内感受有部分口咽缓解，但不回写 ADH）；AVP 绝对浓度/V2 受体（小-中） | AngII 收缩血管、促醛固酮、促渴；AVP 经 V1 收缩血管并促凝血因子释放；钠平衡决定渗透压和细胞外液 |
| 中枢内分泌 | 松果体（`pineal`） | 钟点+睡眠+交感→褪黑素相对值；光照 logistic 抑制；→困倦、睡眠分期、自然醒 | 视网膜→SCN→颈上神经节→松果体；暗信号促褪黑素，蓝光急性抑制；MT1/MT2 调节睡眠时相 | 绝对褪黑素浓度/分泌率（小）；光照波长/时序/时差（中）；松果体钙化/免疫（小） | 褪黑素抗氧化、免疫调节、时相重置；光照史还影响情绪和代谢节律 |
| 中枢内分泌 | 甲状腺（`thyroid`） | TSH→T4 相对值→基础氧耗；T4 负反馈 TRH/TSH | TSH→T4/T3；T3 核受体→基础代谢率、产热、心率、胃肠蠕动；碘/TPO/TBG；甲状腺 C 细胞→降钙素 | T3/反 T3/脱碘酶（中：T4 代理部分覆盖）；TBG/游离激素（中）；碘/甲状腺疾病（小，除非疾病场景）；降钙素（小：钙轴已有 PTH）；甲状腺素对心率/体温的直接作用（中） | T3 产热、增加心输出量和胃肠蠕动、支持神经发育；降钙素抑制骨吸收、促肾钙排泄 |
| 中枢内分泌 | 甲状旁腺与血钙（`parathyroid` + `bloodCalcium`） | 血钙→PTH→骨钙释放/沉积+肾钙排泄（驱动，闭环） | 离子钙→PTH；骨/肾/肠三器官；维生素 D/骨化三醇促肠钙吸收；降钙素反向；FGF23/磷酸盐 | 维生素 D/骨化三醇（大：肠钙吸收缺失）；降钙素（小-中）；FGF23/磷（中-大）；离子钙 vs 总钙/白蛋白/pH（中）；肠道钙摄入（大：饮食钙未入账）；骨密度/骨折（小） | 骨化三醇调节免疫和细胞分化；FGF23 促磷排泄并抑制骨化三醇；降钙素在成年人日常钙平衡中作用较小 |
| 中枢内分泌 | 肾上腺（`adrenal`） | ACTH→皮质醇；皮质醇负反馈 CRH/ACTH；皮质醇→肝糖输出、应激感、奖赏、睾酮抑制 | ACTH→皮质醇（束状带）；AngII/钾→醛固酮（球状带）；肾上腺雄激素；髓质儿茶酚胺 | 醛固酮（大：钠钾/容量；当前无钠，故对水/血压为中-大）；儿茶酚胺（中：已有交感代理）；DHEA/雄激素（小-中）；CBG/游离皮质醇（中）；肾上腺髓质（中） | 醛固酮促肾、结肠、汗腺保钠排钾；儿茶酚胺促糖原分解/脂解、升心率血压；DHEA 是性激素前体 |
| 中枢内分泌 | 胰岛（`pancreasEndocrine`） | 血糖 + 小肠合并餐后肠促胰素代理（`smallIntestine.incretinRelative`，可关闭）→胰岛素绝对代理+胰高血糖素相对值；胰岛素→肝储存、肝糖输出直接抑制、肌摄糖、脂肪储存（脂质预设）、小肠碳水吸收（增益默认 0）；胰高血糖素→肝糖释放、肾糖异生 | 血糖/肠促胰素/神经→β 细胞胰岛素；血糖/氨基酸/交感→α 细胞胰高血糖素；δ 细胞生长抑素旁分泌；胰岛素抑制胰高血糖素 | GLP-1 与 GIP 分开系数/药理剂量/抑胰高血糖素（中：首轮仅合并代理驱动 β 细胞胰岛素）；生长抑素（小-中）；胰淀素（小-中）；胰高血糖素绝对浓度（小：相对动态保留）；C 肽/门静脉梯度（中） | GLP-1 延缓胃排空、增饱感、抑胰高血糖素；GIP 促脂储存；胰淀素延缓胃排空、增饱感；生长抑素抑制胰岛素和胰高血糖素 |
| 代谢 | 肝脏（`liver` 糖原 + `liverBile`） | 胰岛素→糖原储存 + 直接抑制基础糖原输出；高血糖本身抑制；胰高血糖素/皮质醇/交感→糖原释放；胆汁恒速供给（仅脂质预设） | 胰岛素/胰高血糖素/儿茶酚胺/皮质醇/GH/FFA 共同调节糖原、糖异生、酮体、脂蛋白；胆汁由 CCK/促胰液素/FXR/FGF19 调节 | 肝糖异生（中：肾已有，肝未建）；门静脉胰岛素首过梯度（中：当前用外周血浆代理）；儿茶酚胺浓度（小：交感代理）；GH/IGF-1（小-中）；酮体/脂肪生成/VLDL（中）；CCK/FXR/FGF19（小-中） | 肝糖异生维持空腹血糖；酮体供脑；胆汁酸助脂消化并作为信号分子；肝生成 IGF-1 |
| 代谢 | 骨骼肌（`muscleGlucose` + 三区域 + `physicalActivity` + `muscleCondition`） | 胰岛素+运动→摄糖；区域糖原消耗；活动强度与可选 `activityKind` 标签；`muscleCondition` 参数门控（9 项默认全 `unset`，含可选 `recoveryDebtAdaptationPenalty`）训练负荷/恢复债/力量耐力相对指数与失用分钟；`interoception` 可选轮初读取 `enduranceIndex`/`recoveryDebt`，仅显式覆盖 `muscleFatigue.enduranceRelief`/`recoveryDebtProlongation`（默认 `null/unset`）时门控急性疲劳加荷/半时 | 胰岛素/收缩/AMPK/儿茶酚胺/皮质醇/GH/IGF-1/睾酮/甲状腺/FFA | 儿茶酚胺/皮质醇/GH/IGF-1/睾酮（小-中：当前以分钟-小时场景为主）；运动增强胰岛素敏感（中）；GLUT4/肌糖原上限/乳酸（中）；FFA 氧化（中） | 肌肉产热、乳酸/Cori 循环、蛋白储库、餐后葡萄糖处置 |
| 代谢 | 脂肪组织（`adipose`，仅脂质预设） | 胰岛素→储存/动员；150 g 短程可动用库（不产瘦素；M92 一期瘦素代理在 `energyBalance`） | 胰岛素/儿茶酚胺/皮质醇/GH/性激素/瘦素/脂联素/FFA | 瘦素（大：长期食欲/能量平衡；M92 一期仅 `energyBalance.leptinRelative` 慢脂肪存量代理 + `interoception` 默认关闭调制，本短程库仍不产瘦素）；脂联素（中）；儿茶酚胺/皮质醇/GH/性激素（中）；脂肪分区/氧化/体重变化（大：长期） | 瘦素调节食欲、青春期和免疫；脂联素增胰岛素敏感、抗炎；儿茶酚胺促脂解；皮质醇促内脏脂肪 |
| 代谢 | 脂质循环与肠淋巴（`lipidCirculation` + `intestinalLymph`，仅脂质预设） | 餐源 TG 一阶清除、脂肪储存比例、NEFA 当量；肠淋巴一阶转运 | 胰岛素/胰高血糖素/儿茶酚胺/甲状腺/皮质醇；脂蛋白脂酶/apoC-II/ANGPTL；FGF19 | 激素对 LPL/脂解的调节（中）；血清 TG/NEFA 浓度（中）；VLDL/乳糜微粒/氧化（中）；淋巴泵/免疫（小） | 脂蛋白运输、组织供能、必需脂肪酸和脂溶性维生素吸收 |
| 代谢 | 能量平衡与慢组织（`energyBalance`，三份成人清单与脂质预设；默认数值全 unset） | 轮初 `bloodOxygen` 需氧需求→总支出代理（legacy 默认读总需氧；`restingKcalPerKgFfmPerDay` / `restingKcalPerKgFatMassPerDay` / `restingInterceptKcalPerDay` 三门控结构化静息模式全 `unset/null`，启用时只读轮初 `basalOxygenModifier`（T4×睡眠，只乘 resting 一次）与活动/消化分量，用自身 `slowLeanMassKg` / `slowFatMassKg` 计算 resting 并替换旧基础项，避免双计；`thermoregulation.metabolicHeatKcal` 同源但不同步）；动作级 `eat`/`drink` 摄入账（保留 `known`/`estimated`/`unknown` 来源）；参数门控慢脂肪/瘦组织骨架与净能量分配（默认 8 项全 `unset`，体脂未知时 `slow*` 为 `null`）；参数门控脂肪氧化分解子账（`fatOxidationShareBase = null` 关闭；可选轮初活动强度、禁食、胰岛素、皮质醇、交感、T4、`muscleCondition.trainingLoad` 训练负荷驱动及 Weir/RQ 参数均 `unset`，默认不读取）；M92 一期参数门控瘦素相对代理 `leptinRelative`（慢脂肪存量 `slowFatMassKg` 单调代理，`leptinReferenceFatKg`/`leptinAdiposityGain`/`leptinMaxRelative` 三参数全 `unset/null` 时写 `null`，不读 `bodyComposition` 反推） | 能量摄入/消耗、活动/禁食、胰岛素/皮质醇/交感/甲状腺、训练、瘦素/GH/FFA/脂联素、年龄/性别/适应性产热；脂肪组织自身 RMR 与储存成本 | 瘦素/GH/IGF-1/FFA/脂联素/性激素长期调节（大：长期食欲与分布；M92 一期仅 `leptinRelative` 代理与 `interoception` `hunger`/`fullness` 默认关闭调制的方向切片，实测 leptin/受体/抵抗、M76 阶段二/三与 GH/IGF-1 未建模）；组织能量密度、盈余/缺口分配、最大速率（大：无登记人体来源，保持 `unset`）；结构化静息三参数（大：候选 Wang/Cunningham/Ravussin 仅摘要级背景，保持 `unset/null`）；慢体重回写 BMR/循环/热账（中-大，暂缓）；RQ/CO2/尿氮与底物精确换算（中：固定 `0.005` 对应约 RQ 0.96 上端）；EPOC/宏量 TEF/适应性产热/寒战入账（中，暂缓） | 瘦素抑制食欲、GH 促脂解和蛋白合成、FFA 供能信号、甲状腺/交感调节产热与代谢率、性激素影响脂肪分布；能量账目前只读不写其他部位，结构化一期不联动 `thermoregulation`/通气/SpO2；M92 `leptinRelative` 不改变总支出、净能量、慢组织或脂肪氧化分解 |
| 代谢 | 血糖隔室（`glucose`） | 无直接激素输入；由肝/肌/肾/乳腺请求结算；基础消耗+残差清除 | 胰岛素/胰高血糖素/皮质醇/儿茶酚胺/GH；肠促胰素 | 胰岛素依赖处置（中-大：肝/肌已响应，但脂肪和基础处置缺）；脂肪摄糖（小-中）；两室动力学/受体（中） | 大脑和红细胞依赖葡萄糖；肾髓质、视网膜等也有专性糖需求 |
| 体液 | 体液隔室（`bodyFluid`） | 无激素输入；尿/肺/汗固定顺序支付（女性加经血/乳汁）；水亏缺代理 | ADH/醛固酮/RAAS/ANP/渗透压/钠钾 | 渗透压/电解质（大）；醛固酮/RAAS/ANP（大）；细胞内外/间质分区（大）；血压/压力感受器（中） | 钠钾平衡、酸碱缓冲、体温调节、循环容量 |
| 体液 | 肾-尿（`kidney` 产尿） | ADH 相对值→尿量；GFR 因子；尿→膀胱 | ADH/醛固酮/RAAS/ANP/EPO/维生素 D/PTH/交感/管球反馈 | 醛固酮（大：钠钾/容量）；RAAS/AngII（大）；ANP（中-大）；EPO（小，除非贫血）；维生素 D（中）；PTH 对肾（中）；尿渗透压/自由水/电解质（大）；交感/管球反馈（中） | 肾素启动 RAAS；EPO 促红细胞生成；1α-羟化酶生成骨化三醇；肾还参与糖异生和酸碱调节 |
| 体液 | 肾糖异生与糖排泄（`kidneyGluconeogenesis` + `kidneyGlucose`） | 胰高血糖素+血糖→糖异生；血糖→肾糖阈排泄 | 胰高血糖素/胰岛素/皮质醇/儿茶酚胺；SGLT2/GFR | 皮质醇/儿茶酚胺/胰岛素（小-中）；底物池/乳酸（中）；SGLT/渗透性利尿（中） | 肾糖异生参与空腹血糖；氨生成参与酸碱平衡；EPO 与骨化三醇也由肾产生 |
| 体液 | 膀胱（`bladder`） | 体积阈值+`urinate`；无激素 | 副交感/交感/躯体神经；尿路上皮 ATP/NO/PGE2；性激素 | 神经控制（小：当前只建储尿；若做排尿障碍则为中）；前列腺素/NO（小）；性激素（小） | 储尿、排尿、尿路上皮屏障；神经控制还影响尿意和漏尿 |
| 循环/呼吸 | 心脏与血液（`heart` + `blood`） | 交感（自主神经代理）+睡眠+运动+前负荷→HR/SV/CO；交感+CO+容量→血压；GFR 代理 | 交感/副交感/儿茶酚胺/RAAS/ANP/BNP/甲状腺/皮质醇/压力感受器/化学感受器 | 副交感下游（中：`parasympatheticMm` 当前无消费者）；儿茶酚胺浓度（中）；RAAS/AngII（大：血压）；ANP/BNP（中）；压力感受器闭环（大）；甲状腺/皮质醇直接影响（中）；化学感受器（中） | ANP 利钠利尿、舒张血管；RAAS 收缩血管、促醛固酮；儿茶酚胺升心率、收缩力和血压 |
| 循环/呼吸 | 血氧（`bloodOxygen`） | T4→基础氧耗；活动/消化/睡眠；通气与循环能力→SpO2；只读代数分量 `basalOxygenDemandMlMin` / `activityOxygenDemandMlMin` / `digestionOxygenDemandMlMin`（和为总需氧）与无量纲 `basalOxygenModifier`（T4×睡眠，不可相加） | EPO/2,3-DPG/CO2/pH/Bohr 效应/Hb/PaO2/PaCO2 | EPO/红细胞生成（小，除非贫血/慢性场景）；CO2/pH/Bohr（中-大：呼吸与酸碱）；Hb/PaO2/PaCO2（中）；2,3-DPG（小） | EPO 促红细胞生成并有脑/内皮保护作用；CO2 驱动呼吸并参与酸碱平衡 |
| 循环/呼吸 | 肺（`lungsVentilation` + `lungs`） | 代谢需求+交感+体温→通气；运动相关呼吸失水 | 中枢 CO2/H+、外周 O2 化学感受器；迷走牵张；组胺/前列腺素/白三烯；孕激素/瘦素；表面活性物质 | CO2/pH 化学感受器（大：做酸碱/呼吸场景时；当前无 CO2，对现有输出为中）；低氧直接通路（中）；牵张反射（小）；气道炎症介质（小）；孕激素/瘦素（小） | 肺调节酸碱、发声、过滤微栓、参与代谢；CO2 是日常通气的主驱动 |
| 体温 | 皮肤汗腺（`skin`） | 运动+核心温/设定点+气温→出汗；水账 | 交感胆碱能、ADH/醛固酮、皮肤温度、湿度/风速 | 交感驱动（中：当前只由运动/温度驱动）；皮肤温度（中）；汗钠/醛固酮（小-中）；湿度/风速（中） | 出汗降温、皮肤屏障、维生素 D 合成、免疫 |
| 体温 | 体温调节中枢（`thermoregulation`） | 氧耗产热+寒战+干散热+蒸发；设定点昼夜/睡眠；发热 `feverDrive`（显式 `set_inflammation`）与黄体 P4→`lutealSetpointOffsetC` 两独立偏移通道 | PGE2/IL-1/IL-6 发热；T3/T4/儿茶酚胺产热；皮肤温度/出汗/血管舒张 | 发热介质/免疫（中：仅显式最小驱动，无病原体/细胞因子/HR/困倦耦合）；甲状腺/儿茶酚胺产热（中）；皮肤温度（中）；寒战做功（小-中） | 发热是免疫防御；甲状腺/儿茶酚胺提高基础代谢；皮肤血流参与散热；`heatBalance.metabolicHeatKcal` 与 `energyBalance` legacy 支出来自同一 `VO2 × 0.005 × dtMin`（不得叠加）；`shiveringHeatKcal` 不入能量账；结构化静息一期未同步热账/通气/SpO2 |
| 消化 | 上消化道：食管/胃/十二指肠（`esophagus` + `stomach` + `stomachGhrelin` + `stomachSensory` + `duodenum`） | 胃排空（容量/能量密度/肠抑胃反射）；胃机械感受；ghrelin（机械/营养/能量→相对值）；十二指肠营养暴露→胃抑制、ghrelin、饱感、奖赏、氧耗；唾液淀粉酶 | 胃泌素/CCK/GLP-1/PYY/促胰液素/胃动素/迷走-肠神经；ghrelin/瘦素 | CCK/GLP-1/PYY（中-大：排空与饱感）；胃泌素（小：无胃酸）；促胰液素（小-中）；胃动素（小：无移行复合波）；迷走（中）；瘦素（中）；ghrelin 绝对浓度/餐时表（小-中） | CCK 促胆囊收缩/胰酶/饱感；GLP-1 促胰岛素/延缓排空；PYY 增饱感；胃泌素促胃酸和黏膜生长；促胰液素促碳酸氢盐；胃动素启动移行复合波 |
| 消化 | 小肠与结肠（`smallIntestine` + `colon`） | 水/碳水吸收（胰岛素增益默认 0）；脂质吸收（仅脂质预设）；结肠水回收/粪便 | GLP-1/PYY/CCK/促胰液素/胃动素/醛固酮/5-HT/短链脂肪酸 | 肠促胰素/肠神经（中）；醛固酮（中：结肠钠水回收）；5-HT/短链脂肪酸/菌群（小-中）；转运体/渗透压（中） | 肠道免疫、菌群发酵、短链脂肪酸、水电解质平衡 |
| 消化 | 胆囊/胆道/胰外分泌（`gallbladder` + `liverBile` + `pancreasExocrine`，仅脂质预设） | 胆汁恒速供给；胆囊脂质负荷→释放；胰脂肪酶负荷→活性 | CCK→胆囊收缩/胰酶；促胰液素→碳酸氢盐；迷走；FXR/FGF19 | CCK（中-大：脂质消化时序）；促胰液素（中）；迷走（小）；FXR/FGF19（小-中） | 胆汁酸乳化脂肪、促脂溶性维生素吸收；胰酶消化蛋白/脂肪/淀粉；碳酸氢盐中和胃酸 |
| 消化 | 唾液腺（`salivaryGlands`） | 进食刺激+缺水→唾液率；淀粉酶增益 | 副交感/交感；ADH/醛固酮；味觉/咀嚼/条件反射 | 自主神经（中：分泌量与成分）；ADH/醛固酮（小）；条件反射（小） | 口腔清洁、IgA 免疫、缓冲、味觉和吞咽润滑 |
| 神经 | 自主神经（`autonomic`） | 运动/低血糖/缺氧/低血压/冷/疼痛/REM/高潮→交感；睡眠/性后/OT→副交感；副交感无下游消费者 | 交感/副交感平衡；儿茶酚胺；压力感受器/化学感受器 | 副交感下游（中-大：当前只写不读）；儿茶酚胺浓度（中）；压力/化学感受器闭环（中）；肠神经/局部反射（小-中） | 交感/副交感调节心率、血压、消化、瞳孔、汗腺和代谢 |
| 神经 | 睡眠/唤醒（`sleep` + `wake-evaluation`） | 褪黑素+睡眠压力+自主神经+内脏唤醒；睡眠分期/惯性 | 褪黑素/腺苷/GABA/食欲素/组胺/CRH/儿茶酚胺；昼夜节律 | 腺苷/食欲素/组胺/GABA（中：睡眠结构）；皮质醇/甲状腺/性激素（小-中）；EEG/呼吸暂停（小） | 睡眠影响记忆、免疫、代谢和情绪；腺苷/食欲素决定睡意和觉醒稳定性 |
| 神经 | 奖赏/内感受/通知（`reward` + `interoception` + `brainNotify`） | 营养暴露/ghrelin/皮质醇/PRL/OT/不适/性反应/运动/睡眠→wanting/hedonic/satiety；23+ 内感受读数（M92 一期可选轮初 `energyBalance.leptinRelative` 经两项默认 `0`/`design` 增益调制 `hunger`/`fullness`）；通知策略 | 多巴胺/阿片/内源性大麻素/瘦素/CCK/GLP-1/PYY/CRH/性激素 | 瘦素（大：长期食欲；M92 一期仅默认关闭的 `hunger`/`fullness` 线性项，M76 阶段二延时饱腹/餐终止/餐食奖赏增益与阶段三 `energyTone`/适应性产热/冷热寻求未建模，当前短程场景为中）；CCK/GLP-1/PYY（中）；多巴胺/阿片（中：奖赏）；内源性大麻素（小） | 多巴胺/阿片驱动动机与快感；瘦素抑制食欲；CCK/GLP-1/PYY 产生餐后饱感；性激素影响性欲 |
| 其他 | 体成分（`bodyComposition`） | 静态读数；无激素、无动态（动态能量账与慢组织骨架见 `energyBalance`，默认参数全 `unset`、不写回本部位；`profile.bodyFatPercent` 派生的 FM/FFM 仅作 `energyBalance` 结构化静息慢组织初值） | 性激素/胰岛素/GH/皮质醇/甲状腺影响脂肪分布、肌肉和骨量 | 全部（小：当前是静态读数；若做长期体成分变化则为大） | 脂肪分布、肌肉量、骨量、代谢和内分泌功能 |
| 生殖 | 卵巢（`ovaries`，仅女性） | 固定 31 点 E2/P4/LH/FSH 周期曲线；PRL/泌乳→抑制；E2→内膜/性唤起/性欲；P4→内膜/乳腺闸 | GnRH 脉冲→LH/FSH→卵泡/黄体→E2/P4/inhibin；负/正反馈；hCG；relaxin；前列腺素 | GnRH/kisspeptin（大：HPG 轴；当前固定曲线为中）；inhibin（中）；hCG（小，除非妊娠）；relaxin（小）；前列腺素（小）；DHEA/SHBG（小）；LH/FSH 仅读数（中-大：无反馈） | inhibin 负反馈 FSH；hCG 维持黄体；relaxin 松弛宫颈/韧带；前列腺素参与排卵和痛经 |
| 生殖 | 子宫（`uterus`，仅女性） | E2→内膜；P4→平台；经量；OT→宫缩；高潮→宫缩/充血 | E2/P4/OT/前列腺素/relaxin/hCG/机械牵张 | 前列腺素（中：痛经/分娩）；relaxin（小）；hCG（小，除非妊娠）；机械牵张（中：妊娠）；OT 受体上调（小） | 前列腺素促宫缩和痛经；relaxin 促宫颈成熟；hCG 维持妊娠；机械牵张参与分娩启动 |
| 生殖 | 睾丸（`testes`，仅男性） | 睾酮相对值；昼夜+睡眠债+皮质醇/PRL 抑制；→性唤起/性欲 | GnRH/LH/FSH→间质/支持细胞；睾酮负反馈；SHBG；DHEA | GnRH/LH/FSH（大：HPG 轴；当前 T 只是输出，故为中）；SHBG/游离睾酮（中）；DHEA（小）；睾酮对肌肉/骨/造血（中：长期） | 睾酮促生精、肌肉/骨量、血红蛋白和性欲；LH/FSH 分别驱动间质细胞和支持细胞 |
| 生殖 | 附睾（`epididymis`，仅男性） | 恒定精子储存+射精排空；无激素 | 睾酮/LH/FSH；雄激素结合蛋白；前列腺液/精囊液 | 睾酮/HPG（中：生精；当前只建储存→小-中）；精液成分/前列腺（小） | 精子成熟、储存、运输；精囊/前列腺液构成精液 |
| 生殖 | 乳腺（`mammaryGlands` 女性 + `breastComposition` 全部） | PRL→诱导/产奶；OT→喷乳；P4 闸；吸吮刺激；充盈自抑制；组成静态读数 | 雌激素/孕激素→腺体发育；PRL/OT；hCG/hPL；relaxin；胰岛素/皮质醇/甲状腺 | 雌激素/孕激素发育（中）；hCG/hPL（小，除非妊娠）；relaxin（小）；胰岛素/皮质醇/甲状腺（小-中）；乳腺炎/免疫（小） | 乳腺发育、妊娠、乳汁合成与免疫；hPL 调节母体代谢 |
| 生殖 | 性反应与情景性欲（`sexualResponse` + `sexualDesire`，NSFW DLC） | `sexualResponse`：T/E2/P4/PRL、应激/睡眠、刺激→唤起、释放判据/不应期（OT 经自主/奖赏/子宫间接相关）；`sexualDesire`：宿主关键词线索 `io.cues` → `cueDesireMm` 汇入 `interoception.libidoMm` | 性激素/多巴胺/去甲肾上腺素/NO/OT/内源性大麻素/前列腺素 | 多巴胺/去甲肾上腺素/NO（中：唤起）；DHEA/SHBG（小）；前列腺素（小）；伴侣/心理（小） | 性唤起涉及心血管、呼吸、肌张力和情绪；NO 介导血管舒张 |
| 其他 | 环境输入（`climate` + `clothing`） | 气温/湿度、衣层隔热；无激素 | 不是内分泌器官；环境信号影响体温调节和出汗 | 不适用 | 温度/湿度/风速/日晒和衣物隔热共同决定散热负荷 |

## 最值得补的缺口（建议，不是已批准实现）

按“谁读它、有没有证据、会不会破坏单写者/轮初快照”的现有准则，把缺口分成三档。这里只给建模优先级，不代表要补全解剖名录。

| 建议 | 缺口 | 理由 |
| --- | --- | --- |
| 做 | 醛固酮/RAAS + 钠/渗透压 | 当前水账只有 ADH 和归一化水亏缺；补上后能同时改善水、钠、血压和渴的闭环，影响大。 |
| 做 | 肠促胰素/CCK/GLP-1/PYY | 餐后胰岛素、胃排空和饱感都缺这一层；现有营养暴露已有消费者，接入成本相对低，影响大。 |
| 做 | GnRH/LH/FSH 闭环 | 卵巢/睾丸目前是固定曲线或纯输出，HPG 轴没有反馈；影响生殖场景的可信度大。 |
| 做 | 维生素 D/FGF23/磷 | 钙轴只有 PTH-骨-肾，缺肠钙吸收和磷；影响钙平衡大。 |
| 做 | 压力感受器 + 副交感下游 | `parasympatheticMm` 已生成但无人读，血压也没有负反馈；影响循环场景大。 |
| 做 | CO2/pH 化学感受器 | 通气目前只由代谢需求+交感+温度驱动；一旦做酸碱/呼吸场景，这是主驱动。 |
| 做 | 运动增强胰岛素敏感 | 肝糖输出直接胰岛素抑制已落地；肌肉运动后胰岛素增敏仍是餐后/运动血糖恢复的中-大缺口。 |
| 做（M90 已以默认关闭门控落地最小切片） | 运动训练适应与恢复反馈 | `muscleCondition` 训练负荷/恢复债/力量耐力相对指数与 `interoception` 急性疲劳经可选轮初 `muscleCondition` 读取耦合；`recoveryDebtAdaptationPenalty`、`enduranceRelief` 与 `recoveryDebtProlongation` 均默认 `unset/null`，仅显式覆盖时生效，默认轨迹逐位不变；证据仅方向候选、未登记定量来源，测试仅离线模块与真实 Gateway 回放，不是实机 DSH 会话或人体验证。 |
| 暂缓 | DOMS/离心/新颖刺激、训练–慢质量耦合、GH/IGF-1/睾酮/皮质醇/瘦素与蛋白合成交互、可选 `profile.skeletalMuscleMassKg`、失训低于基线、过训练临床阈值 | 没有当前消费者、状态或定量人体依据；先补方向证据与字段定义再决定；见 [`skeletal-muscle` README](../organs/human-organs/skeletal-muscle/README.md) 与 [`brain` README](../organs/human-organs/brain/README.md)。 |
| 部分落地（M92 一期最小切片）/ 不做（其余本轮） | `dsh-1ug`（瘦素/GH/食欲/适应性产热/长期体重防御）与 `dsh-67k`（BMR FFM/器官/脂肪 RMR/TEF/EPOC） | M92 一期已落地 `energyBalance.leptinRelative` 慢脂肪存量单调代理（3 项参数默认 `unset/null`）与 `interoception` 两项默认 `0`/`design`/`source: null` 的 `hunger`/`fullness` 增益（默认关闭，旧轨迹逐位不变）；实测 leptin/受体/抵抗、GH/IGF-1、M76 阶段二（延时饱腹/停餐驱动/餐食奖赏增益）与阶段三（`energyTone`/适应性产热/冷热寻求）、慢体重回写 BMR 与 `dsh-67k` 其余项仍无登记人体参数与消费者，未实现。 |
| 做（M92 已以默认关闭最小切片落地一期）；其余暂缓 | 瘦素/长期能量平衡的激素与反馈 | `energyBalance` 已落地能量流量/累计账、慢组织骨架（M58）、参数门控脂肪氧化分解（M57）与 `leptinRelative` 慢脂肪存量代理（M92 一期，3 项参数默认 `unset/null`；`interoception` 两项增益默认 `0`/`design` 关闭）；实测 leptin `ng/mL`/受体/抵抗、GLP-1/PYY/CCK 激素状态、M76 阶段二/三（延时饱腹/餐终止/餐食奖赏增益、`energyTone`/适应性产热/冷热寻求）、GH/IGF-1、慢体重回写 BMR/循环和区域脂肪库仍无证据落点或未实现；`human-lipid` 脂肪库仍只是 150 g 短程缓冲，不与之连接。 |
| 暂缓 | hCG/relaxin/妊娠状态机 | 只在妊娠/分娩场景重要；当前没有妊娠状态，补激素会无处安放。 |
| 暂缓 | EPO/红细胞生成 | 只在贫血、高原、慢性病场景重要；当前没有 Hb/红细胞池，日常几分钟-几小时回放影响小。 |
| 暂缓 | 儿茶酚胺绝对浓度 | 已有 `sympatheticMm` 代理；先补浓度会与代理重复，除非要做受体/剂量反应。 |
| 不做（当前无底物） | 胃泌素 | 没有胃酸/黏膜模型，补了也没有消费者。 |
| 不做（当前无底物） | 胃动素 | 没有移行复合波/空腹胃肠周期，补了也无处生效。 |
| 不做（当前无底物） | 降钙素单独建模 | PTH-钙闭环已能表达主方向；降钙素日常作用小。 |
| 不做（当前无底物） | SHBG/游离激素 | 没有结合蛋白和总/游离浓度区分；当前用相对/绝对代理已够。 |
| 不做（当前无底物） | 前列腺素 | 没有炎症、分娩、痛经机制；当前子宫/性反应只到代理量。 |

## 重点激素与人体数据缺口逐项登记（当前实现 vs 规划边界）

下表按本次维护口径逐项登记五大重点缺口，严格区分**当前已实现字段**、**工程代理**、**已核查人体依据**与**动物实验/动物试剂单列边界**；各新增来源均已写入 [`source-index.csv`](../organs/human-organs/references/source-index.csv)。

| 重点轴 | 已有信号（当前实现） | 现有代理（当前实现） | 缺失机制（尚未实现） | 已查人体数据与局限（动物/试剂单列） | 下游消费者（现有 / 待接） |
| --- | --- | --- | --- | --- | --- |
| **GLP-1 / GIP / CCK / PYY**（餐后肠促胰素） | 已落地合并 GLP-1/GIP 无量纲代理 `smallIntestine.incretinRelative`（`1`，空腹精确 `1`）及 `pancreasEndocrine.insulin.incretinGain = 2`（`design`，设 `0` 关闭）；另有 `duodenum.nutrientExposure`（`kcal/min`）、`stomachGhrelin.relativeConcentration`、`smallIntestine.absorbedCarbohydrateG` | `smallIntestine.incretinRelative` 仅由碳水吸收率驱动并由 `pancreasEndocrine` 葡萄糖依赖性消费；`stomach` 直接读 `duodenum.nutrientExposure` 作肠抑胃反射；`interoception` 的 `fullness.incretinGain = 0`（`design`，默认关闭；非 0 时由轮初 `duodenum.nutrientExposure` 经工程饱和项 `N/(N + 8)` 加进 `fullness`，是该暴露读数形状，不是 GLP-1/CCK 激素，也不经 `smallIntestine.incretinRelative`）；`human-lipid` 的 `gallbladder` 与 `pancreasExocrine` 仍用 `intestinalLipid` | 未拆分 GLP-1 vs GIP 独立系数与脂质/蛋白刺激；未建药理剂量、GLP-1 抑胰高血糖素/胃排空/饱腹、CCK 胆囊/胃排空激素介质与 PYY 迟发饱感 | **已登记人体笔记：** `SRC-NAUCK-1986`（PMID 3514343，n=22）、`SRC-NAUCK-1986B`（PMID 3522621，n=6）、`SRC-BAGGER-2011`（PMID 21252240，n=16，25/75/125 g `36/53/65%` vs `0/11/36%`）、`SRC-TOFTNIELSEN-2001`（PMID 11502801，n=102，混合餐 0–240 min）、`SRC-NAUCK-1993`（PMID 8473405，n=8，GIP+GLP-1 相加）、`SRC-GASBJERG-2019`（PMID 30626611，n=18）、`SRC-GASBJERG-2020`（PMID 32077470，n=12）。**候选：** `SRC-BATTERHAM-2003`、`SRC-STEINERT-2017`。**动物/动物试剂单列：** `SRC-MOJSOV-1987`（PMID 3543057，大鼠离体胰腺，`excluded`）、`SRC-LIDDLE-1985`（PMID 2580857，大鼠腺泡生物测定法） | **已接：** `pancreasEndocrine`（75 g 混合餐开关对照已落地，见[M6 对照与肠促胰素最小反馈](./2026-12-06-m6-comparison-and-incretin-scope.md)）；`interoception.fullness.incretinGain`（默认 0 关闭，仅把轮初营养暴露按饱和项加进 `fullness`，无 GLP-1/CCK 激素状态）；**暂缓：** `stomach` 的 GLP-1/CCK 激素性抑制、`gallbladder`、`pancreasExocrine`、PYY 迟发饱感 |
| **水盐 / RAAS**（肾素–血管紧张素–醛固酮与钠/渗透压） | `hypothalamusAdh.relativeConcentration`（`1`）、`hypothalamusThirst.thirst`（`mm`）、`bodyFluid.waterVolumeMl` / `waterDeficit`（`1`）、`kidney.urineProductionRequestMl`（`mL`）、`blood.systolicMmHg` / `diastolicMmHg` / `gfrMlMin`、`heart.cardiacOutputMlMin` | `hypothalamusAdh` 仅把 `bodyFluid.waterDeficit`（相对基准容积差）+ 血容量亏缺映射成 ADH 相对水平；`hypothalamusThirst` 用等效渗透容积代偿真实血钠/渗透压；`heart` / `blood` 不读肾素或血钠 | 无全身钠池（mmol）与真实血浆渗透压（mOsm/kg）；无肾小球旁器压力/钠传感→肾素/Ang II→肾上腺皮质**醛固酮**（`adrenal/cortisol.ts` 只写 `cortisolNmolL`）；缺尿钠排泄与盐摄入调节；缺 Ang II 缩血管/促渴分支 | **人体：** `SRC-RASMUSSEN-2003`（PMID 12527745，n=8 低钠+静注等渗盐水测 PRA/Ang II/醛固酮/ANP/Posm；已核实真实 PMID 非 12527712）、`SRC-OTA-1994`（PMID 7951559，n=5 对照+5 甲减，水负荷 `Posm`/AVP/ANP）、`SRC-ANDERSEN-1990`（PMID 2375429）、`SRC-FIGARO-1997`（PMID 9227585，n=6 口咽抑制）。均仅摘要或部分对照，缺逐时钠-醛固酮参数标定 | **现有：** `kidney`（`urine-production-core.ts`、`kidneyGlucose`）、`salivaryGlands`、`smallIntestine`、`hypothalamusAdh`、`hypothalamusThirst` 均只读 `bodyFluid.waterDeficit`/`adh`。**潜在新轴：** 需新增电解质池，**本轮暂不动水盐大系统** |
| **T3**（活性甲状腺激素与外周脱碘） | `hypothalamusEndocrine.trhRelative`（`1`）、`pituitary.tshRelative`（`1`）、`thyroid.thyroxineRelative`（`1`） | `thyroid.ts` 用单池 `thyroxineRelative` 合并代表“甲状腺输出及外周调节池”，借 `thyroxineHalfTimeMin = 1440 min`（`prior`）替代了过去 60 min 占位，但单位仍为 `1`（0–3） | 缺乏**循环 T4 → 外周脱碘酶（DIO1/DIO2）→ 活性 T3** 两室转换；缺游离/结合态（TBG）；缺 T3 单独作用于心率（`heart` 只读交感/睡眠/活动/前负荷）、能量底物氧化和产热（`thermoregulation` 不直接读 `thyroid`）；TRH/TSH 负反馈仅按单一 `thyroxineRelative` 线性阻尼 | **人体：** `SRC-NICOLOFF-1972`（PMID 4110897，稳态同位素示踪健康对照 T3 半衰期 1.0 d、清除率 26.1 L/day，摘要未单列正常组 n）、`SRC-ODELL-1967`（PMID 6026100，n=12 TSH t½ 53.9 min）；**文献待核登记：** Bianchi 1983（PMID 6840745，游离 T3 分布动力学）、Midgley 2015（PMID 26265111，FT4–FT3 转换关系）。当前 `0–3` 无量纲口径无游离激素分布数据映射 | **现有消费者：** `bloodOxygen` 用 `thyroxineRelative` 缩放基础氧耗（`0.6 + 0.4 × T4`）；`hypothalamusEndocrine` 与 `pituitary` 读作负反馈。**缺失消费者：** `heart`、`thermoregulation`、`liver` 暂未接 T3，建议暂缓拆 T3/T4 双池 |
| **骨化三醇 / FGF23 / 磷** | `parathyroid.pthPgMl`（`pg/mL`）、`bloodCalcium.mgDl`（`mg/dL`）、`bloodCalcium.boneStoreG`（`g`）；`blood.gfrMlMin` | `calcium.ts` 只建模 `PTH-骨钙释放/沉积-肾钙排泄` 单元素闭环（全为 `design`，基线 30 pg/mL 与 9.5 mg/dL）；`interoception` 仅产生高低钙症状 | 无**血磷/细胞外磷池**与膳食钙/磷消化吸收；缺肾近端小管 `1α-羟化酶`（PTH 促、FGF23/高磷抑）合成**骨化三醇 `1,25(OH)2D`**；缺骨源性 **FGF23** 及 Klotho 磷酸盐重吸收排泄控制；缺 `1,25(OH)2D` 对甲状旁腺 VDR 负反馈与钙磷乘积 | **人体：** `SRC-ANTONIUCCI-2006`（PMID 16735491，n=13 健康男性三档膳食磷 625/1500/2300 mg/d，测血清 FGF23 `19.6±7.0` vs `30.7±8.7 pg/mL`、骨化三醇 `40±16` vs `29±10 pg/mL` / `104±42` vs `75±26 pmol/L`）、`SRC-NISHIDA-2006`（PMID 17063170，n=8 口服 400/800/1200 mg 磷酸盐 8 h 时序）。两项均为仅男性、± 类型待全文核实，缺同时含胃肠钙磷通量与骨更新动力学的人体数据 | **现有：** `parathyroid` 读 `bloodCalcium.mgDl`；`bloodCalcium` 读 `parathyroid.pthPgMl` 与 `blood.gfrMlMin`；`interoception` 读 `bloodCalcium.mgDl` 产出低/高钙症状。**缺失消费者：** 消化吸收模块（`smallIntestine`）尚无钙/磷/脂肪溶性维生素吸收字段，与磷/维生素 D 高度耦合，需成套推进 |
| **GnRH 反馈**（HPG 脉冲闭环） | 女性清单：`ovaries` 输出 `estradiolPmolL`、`progesteroneNmolL`、`lhIuL`、`fshIuL`；男性清单：`testes` 输出 `testosteroneRelative`、`sleepDebtDays`；中枢 `pituitary` 只写 TSH/ACTH/PRL/OT | `ovaries/menstrual-cycle.ts` 由内生周期钟直接查表插值 `SRC-STRICKER-2006` 中位曲线（只软读 `pituitary.prolactinNgMl` 与 `mammaryGlands` 压制幅度，不读垂体 LH/FSH）；`testes/testosterone.ts` 按昼夜谐波 + 睡眠债 + 皮质醇/PRL 抑制计算，无 LH 驱动 | `hypothalamusEndocrine` 无 **Kisspeptin / GnRH 脉冲发生器**（频率/幅度）；`pituitary` 不写内源性 `LH/FSH`；缺 E2 低浓负反馈 vs 排卵前持续高 E2 垂体**正反馈触发 LH 峰**；缺黄体期**孕酮减慢 GnRH 脉冲**；男性缺睾酮对下丘脑–垂体的负反馈环 | **人体：** `SRC-STRICKER-2006`（n=20 每日血清 E2/P4/LH/FSH 中位轨迹，已入库）、`SRC-FILICORI-1986`（PMID 3084534，51 个正常排卵周期高频采血证实黄体期 P4 减慢脉冲频率）、`SRC-ADAMS-1994`（PMID 7521353，证明人类排卵前 LH 峰发生时 GnRH 脉冲频率未加快而系垂体对 E2 正反馈灵敏度放大）、`SRC-LEPROULT-2011`（PMID 21632481，n=10 男性限睡压低睾酮）。**动物单列排除：** `SRC-KNOBIL-1980`（PMID 6766566，恒河猴损毁下丘脑外源恒频 GnRH 恢复周期）属非人灵长类实验，人类黄体期脉冲受孕酮明显减速，不可直接照搬动物参数 | **现有消费者（读 `ovaries`）：** `uterus`、`mammaryGlands`、`autonomic`、`reward`、`physicalActivity` 等主要读 `cycleDay`/`phase`/`estradiolPmolL`/`progesteroneNmolL`（女性）；男/女性清单彼此独立，若迁由垂体闭环驱动，需同时重构 `ovaries` 与 `pituitary` 单写者边界并防 LH 峰与 Stricker 锚点失锁 |

> **补充进展与剩余边界（M6 糖代谢端）：** 现行 `liver/glycogen.ts` 已落地**胰岛素直接抑制肝糖输出**（`SRC-RIZZA-1981` + `SRC-MEVORACH-1998`，均标 `design`，犬实验 `SRC-SINDELAR-1998` 单列 `excluded`）；`smallIntestine` + `pancreasEndocrine` 已落地**最小 GLP-1/GIP 餐后合并代理到 β 细胞葡萄糖依赖性胰岛素分泌**（`SRC-NAUCK-1986/1986B/1993`、`SRC-BAGGER-2011`、`SRC-TOFTNIELSEN-2001`、`SRC-GASBJERG-2019/2020`，均标 `design`，大鼠实验 `SRC-MOJSOV-1987` 单列 `excluded`，设 `incretinGain = 0` 可逐位回退旧行为；见 [M6 对比与肠促胰素最小反馈](./2026-12-06-m6-comparison-and-incretin-scope.md)）。剩余边界：未拆分 GLP-1/GIP 独立系数或扩展到胃排空/饱腹/胰高血糖素；肝脏仍消费外周 `insulinPmolL` 而非门静脉浓度，且清除 `3890 pmol/L` 仍属 `design`。

## 证据与边界

- **代码优先。** 本文按当前 HEAD 的脚本与清单核对。PTH/血钙由三份主清单加载，开发指南已同步。M58 增补 `energyBalance`、M61 增补 `muscleCondition` 与 `activityKind`、M69 增补 `fever-drive`、M90 增补 `muscleCondition.recoveryDebtAdaptationPenalty` 与 `interoception` 两项可选疲劳门控、M92 一期增补 `energyBalance.leptinRelative`（3 项参数默认 `unset/null`）与 `interoception` 两项瘦素调制增益（默认 `0`/`design`/`source: null`）后，三份主清单脚本/参数数为 49/44、女性 52/47、男性 51/46，脂质预设裸仓 56/51、装包后 58/53；`muscleCondition` 全部 9 项参数默认 `unset/null`、`physicalActivity.activityKind` 初值 `null`；`energyBalance` 共 32 项参数（仅 `kcalPerMlOxygen = 0.005` 为 `design`，其余 31 项 `unset/null`，含 M89 结构化 resting 3 项与 M92 瘦素代理 3 项）；`interoception.parameters.json` 共 54 项（M90 两项门控默认 `unset/null`；M92 两项瘦素调制增益默认 `0`/`design`），默认不读取或改变旧轨迹。仍未同步的其它 README 旧计数（如 48/43、51/46、50/45 或更早值）不在本任务改动范围，本文不沿用这些旧口径。
- **证据等级。** 相关参数绝大多数是 `design` / `source: null`；少数为 `prior`（如皮质醇 EC50/半衰期、T4 半衰期、口渴渗透阈），另有 1 项 `fitted_dev`（胃排空能量密度斜率）。当前没有 `validated` 字段，也没有实机人体校准。[`source-index.csv`](../organs/human-organs/references/source-index.csv) 现已登记 `267` 条文献（其中 `157` `registered`、`106` `candidate`、`4` `excluded`；全部 `results_seen`，含 M6 餐后/钳夹/肠促胰素、五大缺口轴与后续校准来源，动物实验与动物试剂已显式单列或排除出人体定量依据）。表中“现实中的主要调节”只用于对照方向，不能当作模型已拟合的证据。
- **不是医疗建议。** 表中激素名称、方向和“其他作用”是生理学教科书级摘要，省略了大量旁分泌、性别、年龄、疾病和个体差异；不能用于诊断或治疗。
- **可选清单。** 脂质预设、女性/男性清单和 NSFW DLC 是独立清单/存档；同一份存档不要切换清单。表中标注“仅脂质预设”“仅女性”“仅男性”“NSFW DLC”的部位，不会在默认清单里出现。
- **“其他作用”列。** 指缺失激素/信号在本器官之外的作用，用来判断补它是否还有别的消费者；不是该器官在模型中的全部功能。

## 主要参考

- 清单与运行契约：`docs/gateway-and-scripts.md`
- 内分泌轴：`organs/human-organs/brain/README.md`、`organs/human-organs/brain/pituitary.ts`、`organs/human-organs/thyroid/README.md`、`organs/human-organs/parathyroid/README.md`、`organs/human-organs/adrenal/README.md`、`organs/human-organs/pancreas/README.md`
- 代谢：`organs/human-compartments/glucose/README.md`、`organs/human-organs/liver/README.md`、`organs/human-organs/skeletal-muscle/README.md`、`organs/human-compartments/adipose/README.md`、`organs/human-compartments/lipid-circulation/README.md`
- 体液/循环/呼吸：`organs/human-compartments/body-water/README.md`、`organs/human-organs/kidney/README.md`、`organs/human-compartments/blood/README.md`、`organs/human-compartments/blood-oxygen/README.md`、`organs/human-organs/lungs/README.md`、`organs/human-organs/heart/README.md`
- 消化/体温：`organs/human-organs/stomach/README.md`、`organs/human-organs/duodenum/README.md`、`organs/human-organs/small-intestine/README.md`、`organs/human-organs/colon/README.md`、`organs/human-organs/gallbladder/README.md`、`organs/human-organs/pancreas/exocrine.md`、`organs/human-organs/skin/README.md`、`organs/human-organs/brain/README.md`
- 生殖/泌乳：`organs/human-organs/ovaries/README.md`、`organs/human-organs/uterus/README.md`、`organs/human-organs/testes/README.md`、`organs/human-organs/epididymis/README.md`、`organs/human-organs/mammary-glands/README.md`；NSFW 内容仓 `../dsh-body-nsfw/README.md`
- 来源登记：`organs/human-organs/references/source-index.csv`
