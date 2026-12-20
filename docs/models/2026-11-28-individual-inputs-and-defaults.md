# 健康成人虚拟角色：输入、推算与默认值

**只需体格，先填体重和身高；要区分同体重角色的体组成，再独立填体脂率；要区分器官组合，另选清单。** 没有体脂就留未知，不用性别或 BMI 补。这里只需虚拟数值或口径已知的现成数值，不需要提供真人资料、照片或影像，不要求做检查。以下以 `79c2fc3` 为现状基线；标“并行 M35”的接口须使用包含该实现的版本。

## 照着填：最小输入矩阵

`W` 为同一参考时点的全身体重（kg），`H` 为站立身高（cm，不含鞋），`p` 为全身体脂百分数除以 100。范围是健康成人角色；下表不是儿童、妊娠、体液异常或特殊体型人群的参数表。

| 想区分什么 | 最少填什么（单位、定义） | 能算／不能反推 | 缺省、当前与待补 |
| --- | --- | --- | --- |
| 体重、身高 | `profile.weightKg`（kg）、`profile.heightCm`（cm），各为正有限数 | **直接设定**；体重不能反推身高，二者也不说明质量分到哪里 | 已有；各自省略走 `75 kg` / `170 cm` 兼容默认，不是人群均值或实测；现有缩放按体重，不按身高 |
| 全身体脂率（BF%） | 明确的**脂肪质量占全身体重的百分数**，`profile.bodyFatPercent: 20` 表示 `20%`，不是 `0.20` | **直接设定**；若已有同口径同一时点的脂肪质量和体重，可换算成百分数后再填。仅有体重、性别、BMI，均不能唯一反推 | 并行 M35；`0–100` 是数值定义，不是健康范围；省略或 `null` 是未知，不能补 `0` 或按男女给典型值 |
| 脂肪量（FM）、去脂体重（FFM） | `W` 和 BF%，全身、同一参考时点 | **按二分定义直接算**：`FM = W × p`，`FFM = W − FM`，单位 kg。不是两次独立实测；若 BF% 来自估计，误差会传给两项 | 并行 M35；只读 `parts.bodyComposition`（`weightKg`、`bodyFatPercent`、`fatMassKg`、`fatFreeMassKg`），体脂未知时后两项均为 `null`；若体重走默认，质量就是按默认体重算的角色值 |
| BMI | `W` 和 `H` | **直接算指标**：`W / (H/100)²`（kg/m²）；仅供体格比较或群体筛查，不是体脂、脂肪分布或个人诊断 [1–2] | 可手算；现无内置读数／消费者；无独立默认，使用默认体重或身高时须标明 |
| 体表面积（BSA） | `W` 和 `H`；注明采用哪条面积公式 | **有条件估计**：如 Mosteller `√(W × H / 3600)`（m²）[3]。适合有定义的按面积归一化；不是实际表面积、暴露换热面积或器官大小，也不单独决定任何速率 | 可手算；现无内置读数／消费者；无独立默认，超出适用体型不照搬 |
| 骨骼肌质量 | 已有同口径或虚拟设定的骨骼肌质量（kg），注明全身还是指定区域；影像测量的体积不是质量 | **不能由 FFM 反推**：FFM 还含体水、骨和其他器官等。DXA 的肢体瘦软组织只是肌量代理，不等于全身骨骼肌质量 [2] | 未建独立肌量；现有肌活动、肌糖原字段不是肌重。无消费者则不填，无量留 `null` |
| 器官组合、局部形态 | 选实际加载的清单；只有读者需要时才填指定器官的质量（kg）或体积（mL），附单双侧／范围、时点 | **直接选组合／设形态**；不能从性别、体重或 BF% 唯一推器官大小、构成或功能。局部组成还要有同口径分母 | 现有[根](../../body-modules.json)、[男性](../../body-modules.male.json)、[女性](../../body-modules.female.json)清单；组织量未知不自动补。乳房二分读数并行 M35，见下 |
| 年龄、激素状态 | 有消费者时才记录虚拟实足年龄（岁、参考时点），或指定激素及单位、相位／状态（如该模块区分周期相位） | **独立输入／模型状态**，不能从体格或选了哪个清单反推。模型输出浓度不是可随意覆盖的输入 | 无通用年龄或激素 `profile` 键和默认；现有激素由已加载模块产出。需要个体输入时先确定读者和口径，而非批量加字段 |
| 泌乳状态 | 有对应模块且场景需要时才设 `profile.lactating`（布尔值，是否预设已建立泌乳） | **独立场景开关**，不是产奶量；不能由乳房大小、组成或性别推 | 已有；缺省 `false`。稳态预设须相应模块且内容门控允许，不会因形态、清单名称或体脂自动启用 |
| 静息心率 | 心脏模块需个体化时，设清醒安静、无运动基线（搏/min），用 `parameters["heart.restingHeartRatePerMin"]` | **直接设定**局部功能参数；不从体重、性别或 BF% 推，不随体重缩放 | 已有；不覆盖用心脏文件的 `70`（`design`），不是个人测量；不另建 `profile` 键 |
| 本地时钟 | 节律场景才填 `profile.timezoneOffsetMin`（相对 UTC 分钟偏移，`-720` 至 `840`） | **直接设定**；与体格、功能参数无关 | 已有；省略或 `null` 用宿主本地时区，不等于 UTC |

**乳房形态（并行 M35，根／男／女清单）：** 至少要双侧组织总量 mL 和其中纤维腺体的 **三维体积百分数**，同一时点、同一分母，限脂肪＋纤维腺体，不计胸肌、皮肤或储奶。纤维腺体包含纤维结缔组织与腺体，并非纯分泌腺；胸围、罩杯、二维面积比或定性密度等级都不能代入。覆盖 ID 为 `breastComposition.bilateralTissueVolumeMl`、`breastComposition.fibroglandularVolumePct`，均可留 `unset/null`。在 `parts.breastComposition` 中，若只填一项则保留该项，但 `fibroglandularVolumeMl` 和 `fatVolumeMl` 都留 `null`。例如双侧均为 **600 mL 总量（两侧合计）** 的两个虚拟角色，20% 得纤维腺体／脂肪 `120/480 mL`，60% 得 `360/240 mL`；不推泌乳能力，不增加全身脂肪库存。方法边界参见 [NCI 组织定义](https://www.cancer.gov/types/breast/breast-changes/dense-breasts)和 [Chan 等 2011，Methods → Segmentation](https://doi.org/10.1148/radiol.11110506)（体积比定义；分割口径不等同于此模型）。

## 八个对照：每次只改一个输入

都设 `H = 170 cm`，相同参考时点，`lactating` 保持缺省，无额外参数覆盖。`20% / 30%` 是**有意交叉的虚拟设定**，不是哪种清单的推荐体脂范围。编号用于配对，不表示为真人分类。

| 编号 | 身体清单 | W (kg) | BF (%) | FM (kg) | FFM (kg) |
| --- | --- | ---: | ---: | ---: | ---: |
| A | 男性 | 65 | 20 | 13 | 52 |
| B | 男性 | 65 | 30 | 19.5 | 45.5 |
| C | 女性 | 65 | 20 | 13 | 52 |
| D | 女性 | 65 | 30 | 19.5 | 45.5 |
| E | 男性 | 75 | 20 | 15 | 60 |
| F | 男性 | 75 | 30 | 22.5 | 52.5 |
| G | 女性 | 75 | 20 | 15 | 60 |
| H | 女性 | 75 | 30 | 22.5 | 52.5 |

- **体重效应 A→E**：清单、身高与 BF% 固定；多 10 kg 分成多 2 kg FM 和多 8 kg FFM。BMI 约 `22.5 → 26.0 kg/m²`，Mosteller BSA 约 `1.75 → 1.88 m²`。已有体重缩放也会作用于接入它的参数；不是所有功能随体重按比例变化。
- **同重不同体脂 A→B**：BMI、该公式 BSA 和仅按体重的默认都不变，但 `6.5 kg` 从 FFM 的份额转到 FM。这是对照两套设定，不是模拟减肌增脂，也不因此重算体液水、葡萄糖或奶量。
- **同体成分不同器官组合 A→C**：体重、身高、BF%、FM、FFM 全相同；现有男性清单加载睾丸／附睾，女性清单加载卵巢／子宫／泌乳部位，相关隔室接线也不同。这是整套清单的对照，不是某个器官的单独因果效应，更不是由相同体组成推出相同功能或激素值。

## 如何准备数据、默认怎样被覆盖

1. **先选清单、每个角色用独立存档。** 在停机时，仅合并以下配置片段到现有 `body-state.json` 的顶层；不要用片段替换完整存档，不在同一存档上换清单。修改后重启 Gateway；原有库存和动态状态不会整体按新参数重置（初值只补缺，另见[启动初始化](../gateway-and-scripts.md)）。

   ```json
   {
     "profile": { "weightKg": 65, "heightCm": 170 },
     "parameters": { "heart.restingHeartRatePerMin": 68 }
   }
   ```

2. **全身输入与派生分开。** 记录用的是「虚拟设定」「已有数值（注明定义、方法与时点）」还是「兼容默认」。使用 M35 时才在 `profile` 加 `"bodyFatPercent": 20`，读 `parts.bodyComposition` 检查 `FM + FFM = W`，不要把派生量写进 `parameters` 或当作新的可转移库存。缺体脂留 `null`；旧档缺体重／身高仍走兼容默认。需要概率分布时，先限定来源人群、口径和分布误差；没有这些就不抽样补全。M58 的 `energyBalance` 慢组织初值沿用同一规则（`weightKg × bodyFatPercent / 100` 与其余量，体脂未知时 `slow*` 为 `null`），但它默认所有转换/分配/速率参数均为 `unset/null`，不产生动态体重或脂肪变化；修改 `profile` 不覆盖已有慢组织存档。M61 的 `muscleCondition` 同样不新增 `profile` 字段（不建 `profile.skeletalMuscleMassKg` 或慢肌量子集），9 项参数默认全部 `unset/null`、初值 `trainingLoad=0 / recoveryDebt=0 / strengthIndex=1 / enduranceIndex=1 / disuseMin=null`，默认不改写既有轨迹，也不把体重/体脂/性别自动换算成肌肉量或训练能力；M90 新增的 `muscleCondition.recoveryDebtAdaptationPenalty` 与 `interoception.muscleFatigue.enduranceRelief` / `recoveryDebtProlongation` 同样默认 `unset/null`（`source: null`），只有显式参数覆盖才启用，不能由 `profile` 推导；DOMS、训练–慢质量耦合与 `profile.skeletalMuscleMassKg` 仍暂缓/不做，见 [`skeletal-muscle` README](../../organs/human-organs/skeletal-muscle/README.md) 与 [`brain` README](../../organs/human-organs/brain/README.md)。M89 的 `energyBalance` 结构化静息模式仍只消费 `profile.weightKg` 与 `profile.bodyFatPercent` 派生的 `slowLeanMassKg` / `slowFatMassKg` 和三个默认 `unset/null` 的参数（`restingKcalPerKgFfmPerDay`、`restingKcalPerKgFatMassPerDay`、`restingInterceptKcalPerDay`），不新增年龄、性别、骨骼肌量或器官质量输入；体脂未知（`slow*` 为 `null`）时结构化轮失败不写，默认 legacy 轨迹不变。M92 一期 `energyBalance.leptinRelative` 同样只沿用 `slowFatMassKg`（由 `profile.weightKg` / `profile.bodyFatPercent` 初值与慢组织结果决定，不从 `bodyComposition` 静态反推），3 个 `energyBalance` 参数（`leptinReferenceFatKg`、`leptinAdiposityGain`、`leptinMaxRelative`）默认 `unset/null`、2 个 `interoception` 增益（`hunger.leptinSuppressionGain`、`fullness.leptinGain`）默认 `0` / `design` 关闭，不新增 `profile` 字段；M95 二期在 `interoception` 新增默认关闭的 `delayedSatietyMm` / `mealTerminationDriveMm`（7 项 `design` 参数、`delayedSatiety.gainMm = 0` 关闭、`fullness` 可选项与 M50 有装载期双计 guard）及 `reward` 两项默认 `0` 的 `leptinMealSatietyGainMm` / `leptinMealHedonicSuppressionGainMm`（可选轮初读 `energyBalance.leptinRelative`），同样不新增 `profile` 字段、默认逐位保持旧轨迹、不自动停餐，仅 `body_state` `hunger` 区按驱动追加零数字定性提示；M96 三期已落地默认中性的 `interoception.energyToneMm`（`energyTone.baselineMm = 50`、`leptinGain = 0`）与冷热寻求 `warmthSeekingMm` / `coolingSeekingMm`（同轮 `heatMm` / `coldMm` 后线性映射，默认 onset `20 mm` / gain `1`，不改 heat/cold、thermoregulation、衣物或气候，不写 `discomfort`/`sensations`/通知，不自动行为），以及 `energyBalance` 四参数成组门控的适应性产热 `adaptiveThermogenesisKcal` / `totalExpenditureEnergyKcal`（四参数默认 `unset/null`，仅按轮初 `slowMassChangeKg` 调整总支出，不拆底物、不由瘦素驱动）；均不新增 `profile` 字段、不改默认旧轨迹；实测 leptin、GH/IGF-1/FFA/蛋白池未建模。 M94 的 `bloodOxygen` 9 项（RQ、参考 PaCO2 排出比、参考 PaCO2、CO2 缓冲、最低 PaCO2、参考 HCO3、急性 HCO3 增益、pKa、溶解度）与 `lungsVentilation` 6 项（PaCO2 通气增益、低氧通气增益、低氧 SpO2 阈值、VE 下限因子、最低呼吸频率、低通气潮气量下限比例）均为固定 `design` 默认值（`source: null`，不随体重缩放），不新增 `profile` 键，只作最小化学通气闭环/酸碱读数设计代理；需要个体差异时才用存档 `parameters` 稀疏覆盖，且不等于人体验证或临床血气。
3. **局部参数：显式个体覆盖优先，否则由模块使用本地默认。** 同目录 `*.parameters.json` 是基础值和证据标签的来源。Worker 启动时载入 `profile`／`parameters`；`loadParameters()` 先按完整 ID 取存档顶层 `parameters` 中的显式值，否则取本地文件值。仅消费端选定的量才乘 `W/75`：使用 `scaleByBodyWeight(value, id)` 时，同 ID 的显式覆盖是目标值，不再乘一次；省略 ID 的调用不会自动绕过缩放。没有消费端不产生效果。可选未知用 `status: "unset"`／`value: null`；覆盖显式 `null` 不等于删键，不是通用回退指令（必填键被 `requireParameter()` 读取时会报错）。M95 二期新增的 `interoception` 七项（`delayedSatiety.*` 5 项、`mealTermination.*` 2 项）与 `reward` 两项瘦素餐食增益同样只是局部 `parameters` 工程默认（`design`、`source: null`、默认关闭/0），只消费既有轮初 `duodenum.nutrientExposure` 与可选 `energyBalance.leptinRelative`，不新增 `profile` 键、不由体格或体脂推导，也不自动停餐。M96 三期的 `interoception.energyTone.*` / `interoception.thermalSeeking.*` 六项与 `energyBalance.adaptiveThermogenesis*` 四项同样只是局部 `parameters` 工程默认（`design` / `unset`、`source: null`、默认中性或关闭），不新增 `profile` 键、不由体格/体脂/性别推导，不自动行为或通知。见[实际加载与缩放代码](../../lib/parameters.js#L131-L177)。
4. **待补按读者和证据排优先级。** 先验收并行只读组成（缺值、同体重不同体脂、同体成分不同清单、重启）；BMI/BSA 先作离线对照，有消费者再发布。肌量、器官形态、年龄／内分泌差异的下一步分别列出受影响模块、输入定义和缺失行为，再找适用成人样本及独立验证；无读者或无依据先保留未知。容量／形态与功能、灵敏度和策略不是同一量；现有设计基线、文献量级锚和本页复算都不等于独立生理验证。

**代码中的两个缩放例子（75 → 65 kg，无覆盖）：** [体液水](../../organs/human-compartments/body-water/water-core.ts#L99-L112)的 `bodyFluid.referenceVolumeMl`（[参数文件](../../organs/human-compartments/body-water/water.parameters.json)，`design`）由 `30,000 → 26,000 mL`，它是工程隔室参考量、新档初值，不是实测总水；[心脏](../../organs/human-organs/heart/heart.ts#L113-L145)的 `heart.restingStrokeVolumeMl`（[参数文件](../../organs/human-organs/heart/heart.parameters.json)，`design`）由 `70 → 约 61 mL/搏`。例如在 65 kg 档显式覆盖 `heart.restingStrokeVolumeMl: 66`，读取就是 `66 mL/搏`。

**不跟着乘的量：** [葡萄糖隔室](../../organs/human-compartments/glucose/glucose-core.ts#L131-L155)的 `glucose.baselineConcentrationMgDl` 仍是 `90 mg/dL`，改变的是按分布容积换出的基础质量，不保证动态浓度轨迹相同；[提醒](../../organs/human-organs/brain/notify.parameters.json)的 `brainNotify.hunger.marked = 65 mm` 是 `policy` 感受代理阈值；[肝](../../organs/human-organs/liver/glycogen.ts#L125-L143)的 `liver.insulinSensitivity = 0.5` 是无量纲的 `design` 响应增益，不是测得的组织敏感度。这些默认不应由体脂率、器官大小或性别自动改写。

**M93 循环短闭环输入与默认值（`design`/`unset`，默认关闭）：** `autonomic.posture` 是显式动作/状态输入（由 `set_posture` 更新 `'supine'` / `'sitting'` / `'standing'` 枚举，初值与旧档缺失为 `null`），不是 `profile` 字段，不得从体型、性别、床、衣层或活动自动推断。`autonomic.baroreflexGainScale` 与 `heart.parasympatheticRateGain` 两个总门控默认 `null` / `unset` 关闭，其余新增 11 项参数（autonomic 9 项、heart 2 项）为 `design` / `source: null`，只在显式覆盖时启用，均不是人体测量或 `validated`。`autonomic.baroreflexReferencePlasmaVolumeMl` 与既有参考容量一样按 `weightKg / 75` 缩放（显式覆盖不重复缩放）；其余 baroreflex 增益/偏移、`heart.parasympatheticReferenceMm = 20` 与 `heart.minAwakeHeartRatePerMin = 45 /min` 不随体重、体脂或性别自动改写。`bodyFluid.plasmaVolumeMl` 由 `bodyFluid` 单写者提供，不因体位或压力反射改写。

## 公开方法学：支持到哪里

1. [Deurenberg、Weststrate、Seidell，1991，*Br J Nutr*，pp. 105–106，DOI 10.1079/BJN19910073](https://doi.org/10.1079/BJN19910073)。整组 1,229 名健康志愿者（7–83 岁，非全为成人），水下称重获体密度，再估体脂；论文所称成人组（≥16 岁）以 BMI、年龄和研究所用的性别编码为自变量回归，`R² = 0.79`、估计标准误 `4.1 个体脂百分点`，肥胖受试者的体脂略被高估。这是样本中的回归误差，不是每个人的误差上限，既不能视作实测，也不跨年龄、体型或人群照搬；不做项目默认。
2. [Marra 等，2019，*J Obes*，§1、§2 与 §3，DOI 10.1155/2019/3548284](https://pmc.ncbi.nlm.nih.gov/articles/PMC6560329/)。方法综述：FM/FFM 是二分定义，DXA 估计脂肪、骨矿物与瘦软组织；BIA 从电学观测并经设备／人群相关模型估算，水合、进食／饮水及近期运动会影响结果。回归、设备读数和群体分布都不等于个人真值，不混用不同队列或测量方法的均值、百分位和误差。BMI 不能把脂肪与非脂肪增重分开。
3. [Tikuisis、Meunier、Jubenville，2001，*Eur J Appl Physiol*，摘要，DOI 10.1007/s004210100484](https://doi.org/10.1007/s004210100484)。用 641 名成人的三维体表扫描比较预测方程；体格增大时，多种公式有高估趋势。对照中的演算用统一的 [Mosteller 公式](https://doi.org/10.1056/NEJM198710223171717)（[公开公式对照](https://www.calculator.net/body-surface-area-calculator.html)），不是引用该扫描研究的拟合误差给个体背书；显示约数，不作实测精度声明。
