# 器官软读样板全仓对比审计矩阵（`dsh-cn5`）

**状态**　阶段一全量只读审计与阶段二双仓迁移（Batch 1–4：U1–U12、S1、S3、S4 与 11 组有意差异说明）**均已实施并验证**；专项 S2（`lipid-circulation/kinetics.ts` 迁入 `lib/`）与第六节只读审校附注按决策保持暂缓/未越界改动。

**定位与分工**　本审计对应 Beads `dsh-cn5`（原代码精简审计 item 13），沿用第四期 [readActivity 校验审计](./2026-12-21-readactivity-validation-audit.md) 与第五期 [字段/参数/兼容审计](./2026-12-21-field-params-compat-audit.md) 的逐行证据标准。与已关闭的 `dsh-qz2.5` 分工明确：本任务只负责 `io.read` / `io.readPublished` / `io.read()`、缺省值、存在性探测与条件懒读、每消费者观测语义矩阵及共享助手可行性，**不承担速度提升指标**。

**审计基线与验证记录**
- **`dsh-body`**：HEAD `0e561af`，全量 `npm test` **2463 项（2452 通过 / 0 失败 / 11 默认跳过）**。
- **`dsh-body-nsfw`**：HEAD `be13f7a`（与主仓共用 Beads 库，经符号链接 `lib -> ../dsh-body/lib` 与 `json-safe.js -> ../dsh-body/json-safe.js` 消费主仓运行时库）。在隔离临时并排目录跑 `node --test` **36 项（34 通过 / 2 处已有主仓演进漂移失败：`test/organs.sexual-response-gateway.test.mjs:231` 预期无 `activityKind: null`、`:284` 预期女性清单模块数 `51` 实为 `54`）**——该 2 项属基线既有漂移，不在 `dsh-cn5` 改动范围内。

**覆盖统计**
- 主仓 `organs/` 全部 **89 个**代码文件逐一核对：**64 个文件**涉及读操作（**62 文件 / 274 次 `io.read`**、**3 文件 / 5 处 `io.readPublished`**、**28 文件 / 63 个本地 `read*` 函数**），其余 25 个纯写/常量/薄包装文件核实零漏。
- 并排仓 `dsh-body-nsfw/organs/` 全部 **2 个**器官脚本（`response.ts`、`desire.ts`）+ 主仓共用判据 `lib/sexual-release.js` + 主仓 **8 个**反向消费 `sexualResponse`/`sexualDesire` 的器官模块闭环核对。
- 主仓边缘实验 `experiments/nonhuman-traits/` 全部 **4 个**含 `io.read` 脚本仅登记入矩阵，不修改。

**已批准提取门槛（选项 A）**
1. **允许**共享校验助手接收**无行为分支**的 `prefix`（错误前缀）参数，以收拢守卫逻辑、边界域与文案模板逐行一致的样板。
2. **禁止**引入改变 `null` / 数组 / 缺字段 / 越界语义的策略开关，或识别调用器官的条件分支；若需要大量开关或回调才能合并，保留局部实现。
3. **禁止**改变 `io.read` 探测/条件懒读时机、属性访问集合、报错文案与类型、或 `read` 与 `readPublished` 分离契约。
4. 跨器官共享助手一律落盘主仓 `lib/`（已被 `package.json` `files` 收录且经符号链接对 `dsh-body-nsfw` 可见），不新增跨器官目录相对导入；不批量替换简单局部 `clamp`，不顺带为未声明器官批量补写 `export const reads`。

---

## 一、统一守卫流派口径与 Gateway 读追踪硬不变量

### 1.1 全仓统一守卫流派图例

| 代号 | 部位缺席（`undefined`） | `part === null` | 原始值非对象（`42`/`'x'`） | 数组 `[]` | 字段校验语义 |
| --- | --- | --- | --- | --- | --- |
| **A-req** | 返回默认 / `undefined` / `null` | 显式抛对象错 (`must be an object`) | 显式抛对象错 | **显式抛对象错**（`Array.isArray` / `isRecord`） | 字段 `undefined` / `null` / 非法一律抛错 |
| **A-opt** | 返回默认 | 显式抛对象错 | 显式抛对象错 | **显式抛对象错** | **旧档兼容：`value === undefined` 返回默认**；`null`/非法抛错 |
| **B-req** | 返回默认 / `undefined` | 显式抛对象错 | 显式抛对象错 | **不拒数组**，穿透落入字段校验抛错 | 字段缺失 / 非法一律抛错 |
| **B-opt** | 返回默认 / `null` | 显式抛对象错 | 显式抛对象错 | **不拒数组**，穿透落入字段校验 | 含 `null` 合法值或部分字段缺失回退 |
| **C-arr** | 返回 `undefined` | **按缺席返回 `undefined`** | 显式抛对象错 | **显式抛对象错** | 缺失字段跳过，现存非法值抛错 |
| **C-noarr** | 返回默认 / `undefined` | **按缺席返回默认 / `undefined`** | 显式抛对象错 | **不拒数组**，穿透落入字段校验 | 多数缺字段抛错（特例：`pancreas/insulin.ts:readIncretinRelative` 缺字段回退导致 `[]` 也回退） |
| **D1-req** | 返回默认 / `undefined` | **抛裸 `TypeError`**（直接 `part.field`） | 穿透落入字段错 | 穿透落入字段错 | 字段缺失 / 非法一律抛错 |
| **D1-opt** | 返回默认 | **抛裸 `TypeError`** | 穿透读到 `undefined` 回退默认 | 穿透读到 `undefined` 回退默认 | 字段 `undefined` 回退默认；`null`/非法抛错 |
| **D2** | 返回默认 / `undefined` | 经 `?.` 得 `undefined` **统一落入字段错**（无对象错、无裸 `TypeError`） | 落入字段错 | 落入字段错 | 严检字段抛错（如 `readThermoregulation`、`thermoregulation.ts:481`） |
| **D3** | 依具体门控 | 依具体门控（truthy 守卫 / `??` / 探针字段分流 / 时间戳门控 / 硬依赖） | 依具体门控 | 依具体门控 | 专用协议（脂质域、水钠双驱动探针等） |
| **S-opt** | 静默回退默认 | `?.` + `finiteOr` / `=== true` 静默回退，永不抛错 | 静默回退 | 静默回退 | 缺/非法均静默回退或 clamp |
| **S-rec** | 静默回退默认 | 先经 `isPlainRecord`/`asRecord` 判纯对象，再静默回退 | 静默回退 | 静默回退 | 区分纯对象存在性与缺席 |
| **PUB / SCAN / PROBE** | 通道附加标签 | `PUB`=`io.readPublished?.`；`SCAN`=无参 `io.read()`；`PROBE`=仅判存在性不读属性 | — | — | 与上述流派组合标注 |

### 1.2 Gateway 读追踪与测试锁定的 10 条硬不变量

据 [`gateway/body-worker.js`](../../../gateway/body-worker.js)（L268–293, L409–436, L492–505）、[`gateway/reads.js`](../../../gateway/reads.js)（L3–127）、[`gateway/simulation.js`](../../../gateway/simulation.js)（L70–131, L388–407, L618）与 [`gateway/graph.js`](../../../gateway/graph.js)（L286–376, L539–658）逐行核实，阶段二所有共享助手必须严格满足：

1. **禁止展开/遍历/克隆跨部位 Proxy**：`{ ...part }`、`Object.entries`、`Object.values`、`JSON.stringify` 会对全部键触发 `get` trap 污染 `obs.fields`（引发 `undeclaredObservedReads` / `timingMismatches`）；`structuredClone(part)` 对 Proxy 抛 `DataCloneError`。
2. **禁止预读未请求的字段**：读取字段 A 或做存在性探测（如 `physicalActivity` 探测 `ovaries`/`testes`，锁定于 `test/gateway.graph.test.mjs:317–321`）时不得访问任何无关字段，否则会把 `partProbe` 破坏成字段读。
3. **保持 `part[key]` 与 `Object.hasOwn(part, key)` 区分**：`Object.hasOwn` / `in` 不触发 `get` trap；直接读 `part[key]` 即使值为 `undefined` 也会记入 `obs.fields`。
4. **保持条件懒读与参数门控短路**：调用 `io.read('X')` 本身即写入 `obs.probes`（即使不读属性）。严禁把门控读（如 `heart` 副交感、`energyBalance` 脂肪氧化组、`hypothalamusAdh` 旧分支 `blood`、`pineal` 懒读 `autonomic`、`colon` 腹冷等）提早为无条件读。
5. **保持 `io.read` / `io.readPublished` 调用顺序**：`test/gateway.reads.test.mjs:1021–1083`（`bloodOxygen`）与 `1294–1365`（`interoception`）锁定读取顺序。
6. **严禁混用或自动回退 `read` 与 `readPublished`**：`readPublished` 是进程内存态（重启/首轮/失败轮归 `{}`、不记 `obs.probes`），且离线单测桩可能不提供该方法，必须保留 `io.readPublished?.(...)`；绝不可在返回 `undefined` 时回退 `io.read`。
7. **类型检查仅用 `typeof` / `=== null` / `Array.isArray` / `Object.getPrototypeOf`**：对 Proxy 均不触发 `get` trap 且保持原型一致。
8. **严格校验与静默回退两派绝不互转**：严检抛错必须早于 `io.write` / `io.transfer`；静默回退派（`interoception`、`reward`、`sleep(thermo)`、`brainNotify`、`bodyFluid` 请求、`dsh-body-nsfw/response.ts` 等）均有单测显式锁死绝不抛错。
9. **保持测试锁定的 4 大错误文案流派与 `TypeError` 契约**：
   - 无前缀全等 + 锁死 `null` 裸 `TypeError` 与数组透传：`lib/activity-reading.ts`（`test/organs.activity-reading.test.mjs:31–104`）；
   - 无前缀 `<partId>.<field>` 点号格式：`ghrelin`、`smallIntestine`、`motility`、`colon`、`salivaryGlands`、`duodenum`；
   - 带器官前缀 `<organ>: <partId>...`：`bloodOxygen`、`physicalActivity`、`autonomic`、`blood`、`heart`、`muscleCondition`、`energyBalance`、`hypothalamusAdh`、`glucose`、`kidneyGlucose` 等；
   - 带器官前缀 `invalid` 风格：`pituitary`、`mammaryGlands`、`pancreasEndocrine`、`adrenal`、`hypothalamusEndocrine`。
10. **无热路径副作用**：共享助手纯同步、零全局缓存、零动态 import、不返回非有限或 `undefined` 污染状态写回。

---

## 二、跨切片专项清单

### 2.1 `io.readPublished` 全量专项（双仓全部 5 处，均位于 `dsh-body/organs/human-organs/brain/`）

| # | 调用定义位置 | 消费者 | 目标 `part.field` | 为何必须走 `readPublished`（不可改 `io.read`） | `?.` 必留原因 |
| --- | --- | --- | --- | --- | --- |
| 1 | `brain/thermoregulation.ts:510` | `thermoregulation` | `feverDrive.setpointOffsetC` | 持续发热必须由 `feverDrive` 上轮主动发布；重启/沉默/移源须即刻归 0，防历史存档滞留发热（`test/organs.fever-luteal-gateway.test.mjs:732–800`） | 离线单测桩默认不传 `readPublished`；首轮返回 `undefined` |
| 2 | `brain/thermoregulation-fever.ts:15` (`appliedFeverOffsetC`) | `interoception-senses:431`、`skin/sweat:358`、`lungs/ventilation:327` | `thermoregulation.feverSetpointOffsetC` | 保证三下游与 `thermoregulation` 本次运行上一成功轮实际采用偏移同步（防重启首轮读到旧档残值而与下丘脑脱节）；`interoception.ts:306` 锁死 `reads.published` | 同上 |
| 3 | `brain/thermoregulation-fever.ts:19` (`appliedLutealOffsetC`) | `interoception-senses:432`、`skin/sweat:359`、`lungs/ventilation:328` | `thermoregulation.lutealSetpointOffsetC` | 与 #2 同源；`interoception.ts:307` 与 `test/gateway.reads.test.mjs:382,1280` 锁死 `reads.published` | 同上 |
| 4 | `brain/interoception-senses.ts:390` | `interoception` | `sexualDesire.cueDesireMm` | 可选 DLC 瞬时线索驱动；重启/卸载/未提交时须归 0，不把旧快照当活跃线索；`interoception.ts:305` 锁死 `reads.published` | `InteroceptionIO.readPublished` 为可选；离线单测桩常省略 |
| 5 | `brain/interoception-senses.ts:434` | `interoception` | `feverDrive.pyrogenicDrive` | 契约明禁直读 `io.read('feverDrive')`（`interoception.ts:110,248`、`test/organs.interoception.test.mjs:2749–2788`）；锁死 `reads.published` | `test/organs.interoception.test.mjs:2772–2787` 专测缺失 `readPublished` 仍正常 |

### 2.2 无参全身扫描 `io.read()` 全量专项（双仓全部 2 处，均位于 `interoception`）

| # | 位置 | 读取内容 | 实际用途 | 替代评估与结论 |
| --- | --- | --- | --- | --- |
| 1 | `brain/interoception-senses.ts:167` | `io.read()?.simulatedSeconds` | 取轮初快照时刻（区别于轮末 `io.simulatedSeconds`），核验 `stomach.lastIntakeAt === roundStartSeconds` 并算跳轮间隔 `gapMin` | **不做**：`test/organs.interoception.test.mjs:284–298` 构造了 `snapshotSeconds !== simulatedSeconds - dt`；且 #2 仍需 `scan: true` |
| 2 | `brain/interoception-summary.ts:24` | `io.read()?.parts` | 开放式可扩展体感协议，自动采集任意器官/插件/DLC 的 `discomfortMm` 与 `sensations.*` | **不做**：来源集合开放，结构性需要 `reads.scan: true` |

### 2.3 同轮重复 `io.read` / `io.readPublished` 专项清单

| 心跳入口 | 重复目标 | 精确调用点 | 次数 | 差异分析与判定 |
| --- | --- | --- | --- | --- |
| `interoception.ts` | `io.read('stomachSensory')` | `interoception-senses.ts:98`、`:99` | 2 | **零语义/短路差异**（连续两行冗余）→ **做（顺手合为 1 次局部读取）** |
| `interoception` / `sweat` / `ventilation` | `io.readPublished?.('thermoregulation')` | 各自紧邻调用 `appliedFeverOffsetC(io)` + `appliedLutealOffsetC(io)`（`thermoregulation-fever.ts:15,19`） | 各 2 | **零语义/短路差异** → **做（随 `thermoregulation-fever.ts` 迁入 `lib/` 增 `appliedThermalOffsetsC(io)`，同时保留旧两导出不破单测）** |
| `notify.ts` | `io.read('interoception')` | `wake-evaluation:172`、`notify-policy:428,456,505` | 4 | **存在语义差异**：`wake-evaluation:213` 对 `thirst` 回退 `50`，`notify-policy:431` 回退 `0`，且子函数被单测直调 → **不做** |
| `notify.ts` | `bladder` / `colon` / `blood` / `uterus` / `mammaryGlands` | `notify:128–132`、`wake-evaluation:173–177`、`notify-policy:457–459` | 2–3 | `uterus`/`mammaryGlands` 存在短路与属性访问差异（`notify-policy:458` 不检 `nsfwLactationEnabled`）；`bladder`/`colon` 存在 `-0` 微差 → **不做** |
| `autonomic.ts` / `reward.ts` / `hypothalamus-endocrine.ts` | `blood` / `interoception` / `uterus` / `autonomic` | 主心跳 + `wake-evaluation.ts` 共享评估 | 1–2 | 存在条件调用或读取字段集不同 → **不做** |
| `heart.ts` | `io.read('blood')` | L348（严检 `bloodVolumeMl`）+ L82（条件睡眠紧急唤醒静默读 `systolicMmHg`） | 1–2 | 严检与静默两派且 L82 受条件短路 → **不做** |
| `body-water/water-core.ts` | 出口部位（`kidney`/`lungs`/`skin` 等） | L555（水请求）+ L479/486（钠/钾） | 最多 3 | 循环按配置通道分阶段结算，Worker `proxyCache` 已复用 Proxy → **不做** |
| `skeletal-muscle/regions/region-core.ts` | 自身区域 `id` | L155（自读）+ L121（仅旧档迁移时探针循环） | 1–2 | 仅旧档一次性迁移触发 → **不做** |

### 2.4 纯存在性探测（`PROBE`）与条件懒读红线清单（迁移时严禁改时机）

- **纯探针**：`skeletal-muscle/activity.ts:149–150`（`ovaries`/`testes`，测试锁定 `partProbes`）、`brain/autonomic.ts:329–330`、`brain/reward.ts:375–376`、`uterus/uterus.ts:185`（`testes`）、`skeletal-muscle/glucose-uptake-core.ts:223` & `regions/region-core.ts:121`（肌肉三区）、`dsh-body-nsfw/response.ts:206,208`（有 `testes` 时 `ovaries` 为探针；女性档案下 `pituitary` 为探针）、`brain/interoception-senses.ts:207`（`!nsfwSexualEnabled` 时 `sexualResponse` 为探针）、`brain/wake-evaluation.ts:176–177`（`uterus`/`mammaryGlands` 无条件读部位）。
- **条件懒读 / 参数门控**：`brain/autonomic.ts:273`（`baroreflexGainScale !== null`）、`heart/heart.ts:393`（`parasympatheticRateGain !== null && !sleeping`）、`energy-balance.ts:889,899,1018–1094`（结构化静息/脂肪氧化参数组）、`brain/hypothalamus-adh.ts:214`（仅旧分支读 `blood`）、`brain/hypothalamus-endocrine.ts:153` & `brain/reward.ts:359` & `brain/notify.ts:157`（按 `sleep` 懒读 `pineal`）、`brain/sleep.ts:144`（清醒 + 热参数非 `null` 才读 `thermoregulation`）、`brain/interoception-senses.ts:204`（`nsfwLactationEnabled` 才读 `mammaryGlands`）、`brain/notify-policy.ts:457–458`（`??` 短路读 `uterus`/`mammaryGlands`）、`colon/colon.ts:180`（`coldResponseEnabled` 才读 `thermoregulation`）、`duodenum/nutrient-exposure.ts:88`（`emptiedCarbohydrateG > 0` 才读 `salivaryGlands`）、`mammary-glands/milk.ts:306`（`nsfwEnabled` 才读 `ovaries`）、`pineal/melatonin.ts:196`（`sleep !== undefined` 才读 `autonomic`）、`skin/sweat.ts:377`（`outdoorUvIndex > 0` 才读 `clothing`）、`body-inputs/clothing.ts:1761`（冷却/衣柜条件懒读 `physicalActivity`）、`brain/wake-evaluation.ts:348`（睡眠中才读 `autonomic`）、`heart/heart.ts:79–103`（`hasEmergencyCrisis` 短路读 `bladder`/`blood`/`interoception`）。

---

## 三、全双仓逐文件软读对比矩阵

> 为兼顾可读性与零遗漏，各表列出全部跨部位读、非平凡自读与全部 `read*` 助手；仅做常规自读或无读的文件在各分区末统一登记。

### 3.1 分区 A：隔室、心肺、皮肤、骨骼肌与身体输入（16 文件 + `glucose` 三入口）

| 文件:行号 & 助手 | 目标部位与字段（通道/时机） | 部位缺席(`undefined`) | `null` / 非对象 / 数组 | 字段缺失 vs 非法值 | 错误前缀与关键文案 | 换算/返回形状 | 流派 & 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `body-inputs/climate.ts:165` | `climate` 自读 | 默认 | `?.`/清洗回退 | 静默回退 | 无 | 气候态 | **S-opt**；不做 |
| `body-inputs/clothing.ts:880,883,886,1022,1761` | 自读 + `climate`/`sleep`/`skin`/`physicalActivity`(条件懒读) | 默认/`0`/`false` | `?.`/`isPlainRecord` 回退（自读 `wornLayerIds` 非 iterable 抛 `TypeError`） | 静默回退 | 无 | 标量/对象 | **S-opt**；不做 |
| `blood-oxygen/oxygen.ts:353` `readPreviousCo2StoreMl` | `bloodOxygen.co2StoreMl` 自读 | `0` | `null`/非对象/数组抛错 | 缺字段回退 `0`；非有限抛错（允许负） | `bloodOxygen: previous bloodOxygen state must be an object` / `co2StoreMl must be a finite number` | `number` | **A-opt**（自读+signed）；保留 |
| `blood-oxygen/oxygen.ts:284` `readActivity` | `physicalActivity.{remainingExerciseMin,intensity}` | `undefined` | `null`/非对象抛错，数组穿透 | 两段错（非有限/负/`[0,1]`） | `bloodOxygen: physicalActivity must be an object` 等 | `{remaining,intensity}\|undefined` | **B-req**；保留（与 U8a/U8b 流派不同） |
| `blood-oxygen/oxygen.ts:305,366,386` `readNutrientExposure` / `readThyroxineRelative` / `readMaxOxygenDelivery` | `duodenum.nutrientExposure`、`thyroid.thyroxineRelative`、`blood.maxOxygenDeliveryMlPerMin` | `0` / `undefined` / `undefined` | `null`/非对象抛错，数组穿透 | 缺/非有限/`<0` 一段抛错 | `bloodOxygen: <p> must be an object`；`<p>.<f> must be a finite non-negative number` | `number` / `number\|undefined` | **B-req → 簇 U2（做）** |
| `blood-oxygen/oxygen.ts:321` `readLungsVentilation` | `lungsVentilation.{alveolarO2CapacityMlMin,alveolarO2MlMin}` | 双 `undefined` | 同上（B-req） | 两字段缺/非有限/`<0` 抛错 | 同上 | 二元组 | **B-req**（可复用 U2 叶校验，双字段外壳保留） |
| `blood-oxygen/oxygen.ts:406` `export readSleepMetabolicFactor` | `sleep.{sleeping,sleepStage}` | `1` | `null`/非对象/**数组**抛错（测试锁定） | 缺字段允许；非 bool/非法枚举抛错 | `bloodOxygen: sleep must be an object` / `must be a boolean` / `must be awake, light, deep or rem` | `0.85 \| 0.9 \| 1` | **A-opt**（导出+枚举）；保留 |
| `blood/blood.ts:253` `readBloodVolume` | `bodyFluid.{plasmaVolumeMl,waterVolumeMl}`（优先前者） | 回退自读 | `null`/非对象/**数组**抛错 | 两段错（有限/非负），先看 `plasmaVolumeMl` | `blood: bodyFluid must be an object` / `must be a finite number` / `must not be negative` | 缩放+clamp `[2500,6000]` | **A-req**（双字段回退耦合）；保留 |
| `blood/blood.ts:295,321` `readCardiacOutput` / `readSpo2Percent` | `heart.cardiacOutputMlMin`、`bloodOxygen.spo2Percent` | `ref` / `97` | **无守卫**：`null` 裸 `TypeError`，非对象/数组落字段错 | 缺/非有限/负两段抛错（`spo2` 不检 `>100`） | `blood: <p>.<f> must be a finite number` / `must not be negative` | `number` | **D1-req → 簇 U7a（做）** |
| `blood/blood.ts:307` `readMaxCardiacOutput` | `heart.maxCardiacOutputMlMin`（复用 `heart`） | `ref` | **无守卫**：`null` 裸 `TypeError`，非对象/数组读 `undefined` 回退 | **`undefined` 回退默认**；`null`/非有限/负两段抛错 | `blood: heart.maxCardiacOutputMlMin must be a finite number` / `must not be negative` | `number` | **D1-opt → 簇 U7b（做）** |
| `blood/blood.ts:333` `readSleeping` | `sleep.sleeping` | `false` | `null`/非对象/**数组**抛错（测试锁定） | `undefined` 回退 `false`；非 bool 抛错 | `blood: sleep must be an object` / `sleep.sleeping must be a boolean` | `boolean` | **A-opt**（单 bool）；保留 |
| `blood/blood.ts:365` | `autonomic.sympatheticMm` | `0` | `?.` 回退 | 缺/非有限→`0`，clamp `[0,100]` | 无 | `number` | **S-opt**；不做 |
| `body-water/water-core.ts:479,486,534,555` | 自读 + 循环读出口水/钠/钾请求 | `0` | `?.` + `finiteOrZero` | 缺/非有限/负→`0` | 无 | `number >= 0` | **S-opt**；不做 |
| `calcium/calcium.ts:111,130` `readPthRatio` / `readGfrMlMin` | `parathyroid.pthPgMl`、`blood.gfrMlMin` | `1` / `100` | `null`/非对象抛错，数组穿透 | 缺/非有限/`<0` 一段抛错 | `bloodCalcium: <p> must be an object`；`<p>.<f> must be a finite non-negative number` | `/ ref` / 原值 | **B-req → 簇 U2（做）** |
| `energy-balance/energy-balance.ts:641` `readStructuredSlowMass` | `energyBalance.{slowFatMassKg,slowLeanMassKg}`（参数门控自读） | 初值 | `?? initialState` | `null`/非有限/负抛错 | `energyBalance: structured resting requires ...` | `number` | **专用自读**；保留（本地 `numberOr:632` → **簇 U12 做**） |
| `energy-balance/energy-balance.ts:660,751,771,789,803` | `bloodOxygen`、`stomachGhrelin`、`pancreasEndocrine`、`adrenal`、`thyroid`、`autonomic`(max 100)、`muscleCondition`(max 1)（全参数门控） | `0` / `null` | `null`/非对象/**数组**抛错（`!isRecord`） | 缺/非有限/`<0`（及 `>max`）抛错 | `energyBalance: <p> must be an object`；`<p>.<f> must be a finite non-negative number`（+ `must be in [0, <max>]`） | `number` / `number\|null` | **A-req → 簇 U3（仓内自去重做）** |
| `energy-balance/energy-balance.ts:680` `readStructuredOxygenComponents` | `bloodOxygen.{activity...,digestion...,basalOxygenModifier}`（参数门控，与 L899 互斥） | `{0,0,1}` | `null`/非对象/**数组**抛错 | 前两项 `>=0`，`basalOxygenModifier` **严格 `>0`** | `...must be a finite positive number` | 三字段对象 | **A-req**（严格正三字段）；保留 |
| `energy-balance/energy-balance.ts:722` `readActivity` | `physicalActivity.{remainingExerciseMin,intensity}`（参数门控懒读） | `0` | `null`/非对象/**数组**抛错 | `remaining` 非负有限；`intensity` `in [0, 1]` | `energyBalance: physicalActivity must be an object` / `...must be a finite number in [0, 1]` | 标量有效强度 | **A-req → 簇 U8b（做）** |
| `glucose/glucose-core.ts:192,199,206,278`（含 `glucose.ts`/`.female`/`.injection` `reads` 核对） | 循环读 `kidneyGlucose`/`liver`/`muscleGlucose`/(女)`mammaryGlands` | 必选抛错 / 可选 `0` | **无守卫**：`null` 裸 `TypeError` | `requestOf`/`balanceOf` 同文件重复；balance 三字段全缺回退 `Infinity`、部分缺抛错 | `glucose: <p>.<f> must be a finite non-negative number` 等 | `{requestG,freeCapacityG}` | **D1-req → 簇 U6（做，含同文件去重）**；`required`/`balance` 保留 |
| `heart/heart.ts:258` `readIntensity` | `physicalActivity.{remainingExerciseMin,intensity}` | `0` | **无守卫**：`null` 裸 `TypeError` | 两段错（有限/非负/`[0,1]`） | `heart: physicalActivity.<f> must be a finite number` / `must not be negative` / `must be between 0 and 1` | `remaining>0 ? intensity : 0` | **D1-req → 簇 U8a（做，并入 `lib/activity-reading.ts`）** |
| `heart/heart.ts:274,302` `readSympatheticMm` / `readPreloadFactor` | `autonomic.sympatheticMm`、`blood.bloodVolumeMl` | `0` / `1` | **无守卫**：`null` 裸 `TypeError` | 两段错（有限/非负） | `heart: <p>.<f> must be a finite number` / `must not be negative` | clamp / 缩放 clamp | **D1-req → 簇 U7a（做）**（本地 `readNum:75` → **簇 U12 做**） |
| `heart/heart.ts:286` `readParasympatheticMm` | `autonomic.parasympatheticMm`（参数+清醒条件懒读） | `ref` | **无守卫**：`null` 裸 `TypeError`，非对象/数组回退 | **`undefined` 回退**；`null`/非有限/负两段抛错 | `heart: autonomic.parasympatheticMm must be a finite number` / `must not be negative` | `number` | **D1-opt → 簇 U7b（做，保懒读时机）** |
| `heart/heart.ts:315` `readPlasmaVolumeMl` | `bodyFluid.plasmaVolumeMl` | `ref` | `null`/非对象/**数组**抛错（测试锁定） | **`undefined` 回退**；`null`/非有限/负一段抛错 | `heart: bodyFluid must be an object`；`heart: bodyFluid.plasmaVolumeMl must be a finite non-negative number` | `number` | **A-opt → 簇 U1（做）** |
| `heart/heart.ts:79–103,328,336` | `hasEmergencyCrisis`（条件短路 `bladder`/`blood`/`interoception`）、`resolvePrevAnp`、`readSleepStage` | `false`/`1`/`'awake'` | 静默回退（`resolvePrevAnp` 对 `null` 裸 `TypeError`） | 静默回退 | 无 | 标量 | **S-opt**（及自读混合）；保留 |
| `lungs/respiratory-water-loss.ts:87` `readActivity` | `physicalActivity.{remainingExerciseMin,intensity}` | `undefined` | **`null` 当缺席**，原始值抛错，数组穿透 | 两段错（无前缀） | `physicalActivity must be an object` 等 | 元组/undefined | **C-noarr**；有意差异保留（沿用第四期结论） |
| `lungs/ventilation.ts:250` `readBloodOxygen` | `bloodOxygen.{oxygenConsumptionMlMin,spo2Percent,paco2DeviationMmHg}` | `{demandMlMin:ref}` | `null`/非对象/**数组**抛错（测试锁定） | 混合域：两段非负 / `[0,100]` / signed 有限 | 无前缀：`bloodOxygen must be an object` 等 | 三字段对象 | **A-req**（无前缀三字段）；保留 |
| `lungs/ventilation.ts:279` `readThermoregulation` | `thermoregulation.{coreTemperatureC,setpointC}` | `undefined` | **无守卫但 `?.`**：`null`/非对象/数组统一落入 `coreTemperatureC` 错 | `core` 严检有限（含负）；`setpoint` 静默回退 | `lungsVentilation: thermoregulation.coreTemperatureC must be a finite number` | `{core,setpoint}\|undefined` | **D2 → 簇 U9（做）** |
| `lungs/ventilation.ts:309–328` | `sleep`/`physicalActivity`/`autonomic`（经 `readAny`）+ `thermoregulation-fever` (`PUB` ×2) | 静默默认 | `?.` 回退 | 静默回退 | 无 | 标量 | **S-opt** + **PUB**（`thermoregulation-fever` → **S1 做**） |
| `skeletal-muscle/activity.ts:141–161` `readSexualContext` | `sexualResponse`/`pituitary` + `ovaries`(`PROBE`)/`testes`(`PROBE`) | `undefined` | **`null` 当缺席**，非对象与**数组**抛错 | 缺字段跳过，`lastOrgasmAtSimMin` 许 `null`，非法抛错 | `physicalActivity: <p> must be an object` / `must be a finite non-negative number[ or null]` | 上下文对象 | **C-arr**（仓内唯一组合）；保留 |
| `skeletal-muscle/condition.ts:232` `structuredStimulus` | `physicalActivity.{remainingExerciseMin,intensity,activityKind}` | 全 `false`/`0` | `null`/非对象/**数组**抛错（测试锁定） | 前两字段同 `energyBalance`；`activityKind` 静默回退 `null` | `muscleCondition: physicalActivity must be an object` / `...must be a finite number in [0, 1]` | 四字段对象 | **A-req → 簇 U8b（做，前半段校验）** |
| `skeletal-muscle/glucose-uptake-core.ts:150,157,193–223` | `glucose.{excessMassG,concentrationMgDl(懒)}`、`pancreasEndocrine.insulinPmolL`、`physicalActivity`、肌肉三区(`PROBE`) | `0`/`1`/`undefined` | **无守卫**：`null` 裸 `TypeError` | `requireReading` 无前缀一段错；`readActivity` 文案异于 `lib/activity-reading.ts` | `<p>.<f> must be a finite non-negative number` | 标量/元组 | `requireReading` → **簇 U6（做）**；`readActivity`/探针保留 |
| `skeletal-muscle/regions/region-core.ts:113,165` | `muscleGlucose.glycogenG` + 区域探针(`PROBE`)；`physicalActivity`（已用 `lib/activity-reading.ts`） | `undefined` | **无守卫**：`null` 裸 `TypeError` | `glycogenG === undefined` 返回 `undefined`，`null`/非法抛错 | `muscleGlucose.glycogenG must be a finite non-negative number` | `number\|undefined` | `activity` 已属 **U8a**；旧档迁移保留（叶校验可复用 U6） |
| `skin/sweat.ts:258` `readThermoregulation` | `thermoregulation.{coreTemperatureC,setpointC}` | `{ref,ref}` | **无守卫但 `?.`**：`null`/非对象/数组落入 `core` 错 | `core` 严检有限；`setpoint` 静默回退 | `skin: thermoregulation.coreTemperatureC must be a finite number` | `{core,setpoint}` | **D2 → 簇 U9（做）** |
| `skin/sweat.ts:272` `readAldosteroneRelative` | `adrenal.aldosteroneRelative` | `1` | `null`/非对象/**数组**抛错 | **`undefined` 回退 `1`**；`null`/非有限/负一段抛错 | `skin: adrenal must be an object`；`skin: adrenal.aldosteroneRelative must be a finite non-negative number` | `number` | **A-opt → 簇 U1（做）** |
| `skin/sweat.ts:343–377` | `physicalActivity`（已用 `lib/activity-reading.ts`）、`climate`、`clothing`(条件懒读)、`thermoregulation-fever` (`PUB` ×2) | 默认 | `?.` 回退 | 静默回退 | 无 | 标量 | **U8a**（已统一）+ **S-opt** + **S1（做）** |

> `glucose.ts` / `glucose.female.ts` / `glucose.injection.ts` 均委托 `glucose-core.ts` 生成 `reads`（分别 6 / 7 / 6 条），`withExogenousInputs` 不调 `io.read`。

### 3.2 分区 B：内分泌、肾、消化、生殖与脂质隔室（35 文件）

| 文件:行号 & 助手 | 目标部位与字段（通道/时机） | 部位缺席(`undefined`) | `null` / 非对象 / 数组 | 字段缺失 vs 非法值 | 错误前缀与关键文案 | 换算/返回形状 | 流派 & 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `adrenal/cortisol.ts:152` `readOptionalField` | `kidney.angiotensinIIRelative`、`bodyFluid.plasmaPotassiumMmolL` | `1` / `4.0` | `null`/非对象/**数组**抛错 | **`undefined` 回退默认**；`null`/非有限/负一段抛错 | `adrenal: <p> must be an object`；`adrenal: <p>.<f> must be a finite non-negative number` | `number` | **A-opt → 簇 U1（做）** |
| `adrenal/cortisol.ts:173–180` | `pituitary.acthPgMl` | `ref` | **无守卫**：`null` 裸 `TypeError` | 缺/非有限/负抛 `invalid` 错 | `adrenal: invalid pituitary.acthPgMl: ${String(reading)}` | `number` | **D1-req → 簇 U11（做）** |
| `colon/colon.ts:154` `assertBodyFluidTarget` | `bodyFluid.waterVolumeMl`（纯校验探针，丢弃返回值） | `return` | **`null` 当缺席**，原始值抛错，数组穿透 | 缺/非有限/负抛错 | 无前缀：`bodyFluid must be an object`；`bodyFluid.waterVolumeMl must be a finite non-negative number` | `void` | **C-noarr → 簇 U4（做）** |
| `colon/colon.ts:164,180` `abdominalColdInputMm` | `thermoregulation.regionalThermal.abdomen.coldMm`（参数门控懒读） | `0` | `?.` 回退 | 缺/非有限→`0`，clamp `[0,100]` | 无 | `number` | **S-opt**；保留 |
| `duodenum/nutrient-exposure.ts:87` `amylaseFactor` | `salivaryGlands.salivaRateMlPerMin`（条件懒读 `emptiedCarbohydrateG>0`） | `1` | **`null` 当缺席**，原始值抛错，数组穿透 | 缺/非有限/负抛错（**词序倒置**） | 无前缀：`salivaryGlands must be an object`；`...must be a non-negative finite number` | 增益因子 | **C-noarr**；**有意差异保留**（词序 `non-negative finite` ≠ U4） |
| `duodenum/nutrient-exposure.ts:101` | `stomach.{emptiedKcal,emptiedCarbohydrateG}` | `0` | `?.` 回退 | 本地 `finiteOrZero` 含 `Math.max(0,v)` | 无 | `number >= 0` | **S-opt**；保留 |
| `epididymis/storage.ts:66` `readLastOrgasmAtSimMin` | `sexualResponse.lastOrgasmAtSimMin` | `null` | `null`/非对象抛错，数组穿透 | **`null` 字段合法**；缺/非有限/负抛错 | `epididymis: sexualResponse must be an object`；`...must be null or a finite non-negative number` | `number\|null` | **B-opt**（`null` 合法值）；保留 |
| `kidney/gluconeogenesis.ts:107,121` `concentrationOf` / `glucagonRelativeOf` | `glucose.concentrationMgDl`、`pancreasEndocrine.glucagonRelative` | `baseline` / `1` | **无守卫**：`null` 裸 `TypeError` | 缺/非有限/负一段抛错 | `kidneyGluconeogenesis: <p>.<f> must be a finite non-negative number` | `number` | **D1-req → 簇 U6（做）** |
| `kidney/glucose-excretion.ts:81` `concentrationOf` | `glucose.concentrationMgDl` | 跳过排泄块 | **无守卫**：`null` 裸 `TypeError` | 缺/非有限/负一段抛错 | `kidneyGlucose: glucose.concentrationMgDl must be a finite non-negative number` | `number` | **D1-req → 簇 U6（做）** |
| `kidney/glucose-excretion.ts:95` `concentrationBasisOf` | `glucose.concentrationBasis`（复用） | 不调 | 已拦截 | **`!Object.hasOwn` 回退旧值**；显式 `undefined` 与非法二元正数组抛错 | `kidneyGlucose: glucose.concentrationBasis must be [positive finite dL/kg, positive finite kg]` | `[number,number]` | **专项结构校验**；保留 |
| `kidney/urine-production.ts:223` `readGfrFactor` | `blood.gfrMlMin` | `1` | `null`/非对象抛错，数组穿透 | 缺/非有限/负一段抛错 | `kidney: blood must be an object`；`kidney: blood.gfrMlMin must be a finite non-negative number` | `/ BASELINE_GFR` | **B-req → 簇 U2（做）** |
| `kidney/urine-production.ts:235` `readOptionalField` | `bodyFluid.{ecfWaterMl,plasmaSodiumMmolL}`、`heart.anpRelative`、`adrenal.aldosteroneRelative` | 各自 fallback | `null`/非对象/**数组**抛错 | **`undefined` 回退默认**；`null`/非有限/负一段抛错 | `kidney: <p> must be an object`；`kidney: <p>.<f> must be a finite non-negative number` | `number` | **A-opt → 簇 U1（做）** |
| `kidney/urine-production.ts:253,268` & `urine-production-di-central.ts:55` | `kidney` 自读 `readRelativeState` + `hypothalamusAdh.relativeConcentration` | `1` | 自读缺字段回退、非法抛；ADH 静默回退 | ADH 负→`0` | 自读 `kidney: kidney.<f>...` | `number` | 独有自读 / **S-opt**；保留 |
| `liver/glycogen.ts:220–291,307` | `glucose.{concentrationMgDl,excessMassG}`、`pancreasEndocrine.{glucagonRelative,insulinPmolL}`、`adrenal.cortisolNmolL`（5 处）+ `autonomic.sympatheticMm`(S) | 各自默认 / `0` | 5 处 **无守卫**：`null` 裸 `TypeError`；`autonomic` 静默 | 5 处缺/非有限/负一段抛错 | `liver: <p>.<f> must be a finite non-negative number` | 原值（`/180`） | 5 处 **D1-req → 簇 U6（做）**；`autonomic` **S-opt** 保留 |
| `mammary-glands/milk.ts:192,306` `readPituitary` + 内联 | `pituitary.{prolactinNgMl,oxytocinPgMl}`（无条件，早于 `!nsfwEnabled`）+ `ovaries.progesteroneNmolL`（条件懒读） | `{25,10,present:false}` / `1.5` | `pituitary`：`null`/非对象抛错，数组穿透；`ovaries` 静默 | `prolactin` 缺字段抛错、`oxytocin` 缺字段回退 `10` | `mammaryGlands: invalid pituitary reading` / `invalid pituitary.<f>: <v>` | `{...,present}` / `number` | **B-opt**（异构双字段+`present`）；保留 |
| `ovaries/menstrual-cycle.ts:413,483` | 两互斥分支（查表 vs HPG 闭环）：`pituitary.prolactinNgMl`、`mammaryGlands.{lactating,stimulationMin}` | `8`/`false`/`0` | `?.` 回退 | 静默回退 | 无 | 标量 | **S-opt**；不做 |
| `pancreas/insulin.ts:144–151` | `glucose.concentrationMgDl` | `ref` | **无守卫**：`null` 裸 `TypeError` | 缺/非有限/负抛 `invalid` 错 | `pancreasEndocrine: invalid glucose.concentrationMgDl: ${String(reading)}` | `number` | **D1-req → 簇 U11（做）** |
| `pancreas/insulin.ts:101` `readIncretinRelative` | `smallIntestine.incretinRelative` | `1` | **`null` 当缺席**，原始值抛错，**数组穿透且因缺字段回退也返回 `1`** | **`undefined` 回退 `1`**；`null`/非有限/负抛错 | `pancreasEndocrine: invalid smallIntestine part` / `invalid smallIntestine.incretinRelative: <v>` | `number` | **C-noarr**（独有组合+文案）；**有意差异保留** |
| `parathyroid/parathyroid.ts:72` `readBloodCalciumMgDl` | `bloodCalcium.mgDl` | `ref` | `null`/非对象抛错，数组穿透 | 缺/非有限/负一段抛错 | `parathyroid: bloodCalcium must be an object`；`parathyroid: bloodCalcium.mgDl must be a finite non-negative number` | `number` | **B-req → 簇 U2（做）** |
| `pineal/melatonin.ts:145–199` | `climate.lightLux`（显式 `0` vs `null`）、`sleep.sleeping`（存在性探测门控）、`autonomic.sympatheticMm`（条件懒读） | `null`/`false`/`0` | `?.` 回退（注意 `sleep===null` 进入抑制块） | 静默回退 | 无 | 标量 | **S-opt** + 门控；保留 |
| `salivary-glands/saliva.ts:97` `readDeficit` | `bodyFluid.waterDeficit` | `0` | **无守卫**：`null` 裸 `TypeError` | 缺/非有限抛错；有限负/`>1` clamp `[0,1]` | 无前缀：`bodyFluid.waterDeficit must be a finite number` | `clamp(0,1)` | **D1-req**；**有意差异保留**（≠ 小肠的 C-noarr） |
| `small-intestine/water-absorption.ts:250` `readWaterDeficit` | `bodyFluid.waterDeficit` | `0` | **`null` 当缺席**，原始值抛错，数组穿透 | 缺/非有限抛错；有限负/`>1` clamp `[0,1]` | 无前缀：`bodyFluid must be an object`；`bodyFluid.waterDeficit must be a finite number` | `clamp(0,1)` | **C-noarr → 簇 U5（做）** |
| `small-intestine/water-absorption.ts:262,272` `readInsulinRelative` / `readConcentrationMgDl` | `pancreasEndocrine.insulinPmolL`、`glucose.concentrationMgDl` | `1` / `90` | **`null` 当缺席**，原始值抛错，数组穿透 | 缺/非有限/负抛错 | 无前缀：`<p> must be an object`；`<p>.<f> must be a finite non-negative number` | `/ 60` / 原值 | **C-noarr → 簇 U4（做）** |
| `stomach/gastric-sensory.ts:67` | `stomach.volumeMl` | `0` | `?.` 回退 | 缺/非有限/负→`0` | 无 | `number >= 0` | **S-opt**；不做 |
| `stomach/ghrelin.ts:128` `readSignal` | `stomachSensory.mechanical`、`duodenum.nutrientExposure` | `0` | **`null` 当缺席**，原始值抛错，数组穿透 | 缺/非有限/负抛错 | 无前缀：`<p> must be an object`；`<p>.<f> must be a finite non-negative number` | `number` | **C-noarr → 簇 U4（做）** |
| `stomach/motility-core.ts:226` `readNutrientExposure`（被 `hydration.ts`/`hydration-lipid.ts`/`motility.ts` 调） | `duodenum.nutrientExposure` | `0` | **`null` 当缺席**，原始值抛错，数组穿透 | 缺/非有限抛错；有限负/`>1` clamp `[0,1]` | 无前缀：`duodenum must be an object`；`duodenum.nutrientExposure must be a finite number` | `clamp(0,1)` | **C-noarr → 簇 U5（做）** |
| `testes/testosterone.ts:86–112` | `sleep`（存在性探测）、`adrenal.cortisolNmolL`、`pituitary.prolactinNgMl` | 冻结/`180`/`8` | `?.` 回退 | 静默回退 | 无 | 标量 | **S-opt**；不做 |
| `thyroid/thyroid.ts:66` `readTshRelative` | `pituitary.tshRelative` | `1` | **无守卫**：`null` 裸 `TypeError` | 缺/非有限/负一段抛错 | `thyroid: pituitary.tshRelative must be a finite non-negative number` | `number` | **D1-req → 簇 U6（做）** |
| `uterus/uterus.ts:124` `readOvaries` | `ovaries.{cycleDay,phase,estradiolPmolL,progesteroneNmolL}` | `undefined` | **`null` 当缺席**，原始值抛错，数组穿透 | 3 数值非负有限严检；`phase` 透传 | `uterus: ovaries must be an object`；`uterus: ovaries.<f> must be a finite non-negative number` | 四字段对象 | **C-noarr**（可复用 U4 校验原语，四字段外壳保留） |
| `uterus/uterus.ts:182–212` | `sexualResponse`、`pituitary`、`testes`(`PROBE`)（均在 `if(nsfwEnabled)` 前无条件读） | 静默默认 | `?.` / `null` 判无睾丸 | 静默回退 | 无 | 标量/探针 | **S-opt** + **PROBE**；保留 |
| 脂质域 5 文件（`adipose/meal-storage.ts`、`lipid-circulation/meal-lipids.ts`、`gallbladder/bile-reserve.ts`、`pancreas/exocrine.ts`、`small-intestine/lipid-absorption.ts`） | 共用 `lipid-circulation/kinetics.ts`（`nonNegative`、`committedActivity` 时间戳门控、`meal-lipids` 硬依赖 `adipose` + `io.call`） | 依具体协议（`meal-lipids` 缺 `adipose` 抛错） | truthy / `?? 0` / 时间戳门控 | 时间戳命中或存在时严检非负有限（`committedActivity` 仅裸字段名） | 无前缀或裸字段名 | `number` | **D3（脂质专用协议，已共享）**；保留（迁 `kinetics.ts` → **S2 暂缓**） |

> 本分区其余 6 个文件核实无跨部位读：`intestinal-lymph/meal-transit.ts`（仅自读）、`bladder/storage.ts`（仅自读）、`esophagus/esophagus.ts`（仅自读）、`immune/fever-drive.ts`（仅自读）、`liver/bile.ts`（零 `io.read`）、`lipid-circulation/kinetics.ts`（无 `io.read`）。

### 3.3 分区 C：脑内汇聚、体温发布与唤醒/通知（`organs/human-organs/brain/` 全 19 文件）

| 文件:行号 & 助手 | 目标部位与字段（通道/时机） | 部位缺席(`undefined`) | `null` / 非对象 / 数组 | 字段缺失 vs 非法值 | 错误前缀与关键文案 | 换算/返回形状 | 流派 & 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `brain/autonomic.ts:187,273` `readPlasmaVolumeMl` | `bodyFluid.plasmaVolumeMl`（参数门控懒读 `baroreflexGainScale !== null`） | `ref` | `null`/非对象/**数组**抛错（测试锁定） | **`undefined` 回退**；`null`/非有限/负一段抛错 | `autonomic: bodyFluid must be an object`；`autonomic: bodyFluid.plasmaVolumeMl must be a finite non-negative number` | `number` | **A-opt → 簇 U1（做，保门控懒读）** |
| `brain/autonomic.ts:204–332`（其余 14 处读） | 自读 + `sleep`(含 `readSleepStage:173`)、`pineal`(无条件)、`physicalActivity`、`glucose`、`bloodOxygen`、`blood`、`thermoregulation`(条件属性)、`interoception`、`uterus`、`sexualResponse`、`ovaries`/`testes`(`PROBE`)、`pituitary`、`reward` | 静默默认 | `?.` 回退（注：`sleep === null` 在 L239 抛裸 `TypeError`） | 静默回退 | 无 | 标量/透传 | **S-opt** + **PROBE**；保留 |
| `brain/hypothalamus-adh.ts:163,214` `readBloodVolumeMl` | `blood.bloodVolumeMl`（仅旧分支条件懒读） | `5000`(缩放) | `null`/非对象抛错，数组穿透 | 缺/非有限/负一段抛错 | `hypothalamusAdh: blood must be an object`；`hypothalamusAdh: blood.bloodVolumeMl must be a finite non-negative number` | `number` | **B-req → 簇 U2（做，保旧分支懒读）** |
| `brain/hypothalamus-adh.ts:184,209` `readNewDriveTarget` | `bodyFluid.{plasmaOsmolalityMOsmKg,plasmaVolumeMl}`（探针字段分流，新分支严检；旧分支读 `waterDeficit` 静默） | 旧分支 `0` | `null`/无探针落旧分支 | 新分支两字段缺/非有限/负一段抛错 | `hypothalamusAdh: bodyFluid.<f> must be a finite non-negative number` | 目标驱动 | **D3（C3 探针）→ 簇 U10（做）** |
| `brain/hypothalamus-endocrine.ts:98,107–108` `readPeripheral` | `thyroid.thyroxineRelative`、`adrenal.cortisolNmolL` | `1` / `180` | **无守卫**：`null` 裸 `TypeError` | 缺/非有限/负抛 `invalid` 错 | `hypothalamusEndocrine: invalid <p>.<f>: ${String(value)}` | `number` | **D1-req → 簇 U11（做）** |
| `brain/hypothalamus-endocrine.ts:106,118–186`（其余 9 处） | 自读 + `thermoregulation`/`glucose`/`physicalActivity`/`autonomic`/`sleep`/`pineal`(条件懒读)/`reward`/`pituitary` | 静默默认 | `?.` 回退（注：`sleep === null` 在 L157 抛裸 `TypeError`） | 静默回退 | 无 | 标量/透传 | **S-opt**；保留 |
| `brain/hypothalamus-thirst.ts:135–148` | `bodyFluid.{plasmaOsmolalityMOsmKg,plasmaVolumeMl}`（探针分流，新分支严检；旧分支读 `waterVolumeMl`/`waterDeficit` 静默） | 旧分支 `0` | `null`/无探针落旧分支 | 新分支两字段缺/非有限/负一段抛错 | `hypothalamusThirst: bodyFluid.<f> must be a finite non-negative number` | 口渴分量 | **D3（C3 探针）→ 簇 U10（做）** |
| `brain/interoception.ts` + `interoception-senses.ts` + `interoception-summary.ts`（35 处读，声明 `reads`） | 自读 + 28 处 `io.read` 跨部位（含 `mammaryGlands` 懒读、`sexualResponse` 关开关退化探针、`reward`/`pineal`/`sleep`/`ovaries`/`muscleCondition` 走 `isPlainRecord`）+ 4 处 `PUB`（`sexualDesire`、`feverDrive`、`thermoregulation`×2）+ 2 处 `SCAN`（`io.read()`） | 静默默认 | `?.` 或 `isPlainRecord` 静默回退 | 全部静默回退 | 无 | 体感通道 | **S-opt** / **S-rec** / **PUB** / **SCAN**；保留（仅 L98–99 `stomachSensory` 合并 + **S1 做**） |
| `brain/notify.ts` + `notify-policy.ts`（14 处读） | 自读 + `bladder`/`colon`/`mammaryGlands`/`sleep`/`pineal`(懒)/`sexualResponse`/`interoception`(×3)/`uterus`(短路)/`mammaryGlands`(短路)/`blood` + `wake-evaluation` | 静默默认（`thirst` 回退 `0`） | `?.` / `isPlainObject` 静默回退 | 全部静默回退 | 无 | 通知观测 | **S-opt** / **S-rec**；保留 |
| `brain/pituitary.ts:113,130,168–179` `requireNonNegativeField` / `readMammaryStimulation` | `hypothalamusEndocrine.{trhRelative,crhRelative}`、`thyroid.thyroxineRelative`、`adrenal.cortisolNmolL`、`mammaryGlands.{lactating,stimulationMin}` | `1`/`180`/`{present:false}` | `null`/非对象抛 `pituitary: invalid <p>`，数组穿透 | 缺/非有限/负抛 `invalid <p>.<f>: <v>`（`lactating` 可选 bool） | `pituitary: invalid <p>` / `invalid <p>.<f>: <v>` | `number` / 复合对象 | **B-req** / **B-opt**（独有 `invalid <p>` 对象文案）；**有意差异保留** |
| `brain/pituitary.ts:190,200,246` | `sleep.sleeping`、`sexualResponse`、自读 | 静默默认 | `?.` 回退 | 静默回退 | 无 | 标量 | **S-opt**；保留 |
| `brain/reward.ts:343–421`（14 处读，局部声明 `reads`） | 自读 + `sleep`/`pineal`(懒)/`sexualResponse`/`ovaries`(`PROBE`)/`testes`(`PROBE`)/`pituitary`/`physicalActivity`/`duodenum`/`stomachGhrelin`/`adrenal`/`interoception`/`uterus`/`energyBalance` | 静默默认 | `?.` 回退（注：`sleep === null` 在 L365 抛裸 `TypeError`） | 静默回退 | 无 | 标量/透传 | **S-opt** + **PROBE**；保留 |
| `brain/sleep.ts:144,174,178` | `thermoregulation`（双重条件懒读+严格原型链 `asRecord`）、自读（含 `normalizeStage:167`）、`pineal` | `0` / 默认 | `isPlainRecord` / `?.` 静默回退 | 静默回退 | 无 | 标量 | **S-rec** / **S-opt**；保留 |
| `brain/thermoregulation.ts:481,500–532` | `bloodOxygen.oxygenConsumptionMlMin`、`skin.sweatVolumeMl`（经 `requireNonnegative:481`）；自读 + `sleep` + `feverDrive`(`PUB`) + `ovaries` + `climate` + `clothing` + `physicalActivity` | `250`(缩放)/`0`/默认 | 前 2 处 **D2**（`?.` 落入字段错）；其余 `?.` 静默 | 前 2 处缺/非有限/负抛错；其余静默 | `thermoregulation: <p>.<f> must be a finite non-negative number` | 标量/透传 | 前 2 处 **D2**（叶校验可复用 U6）；其余 **S-opt** / **PUB** |
| `brain/thermoregulation-fever.ts:10–20` | `io.readPublished?.('thermoregulation')`（2 处 `PUB`） | `0` | `?.` → `0` | 缺/非有限/负→`0`（保留 `-0`） | 无 | `number >= 0` | **PUB → S1（迁入 `lib/`，做）** |
| `brain/wake-evaluation.ts:172–177,348` | `interoception`(`thirst` 回退 `50`)、`bladder`、`colon`、`blood`、`uterus`(无条件读位)、`mammaryGlands`(无条件读位)、`autonomic`(睡眠条件懒读) | 默认 | `?.` 静默回退 | 静默回退（`nonNegativeOrZero` 严格 `>0` 消 `-0`） | 无 | 唤醒信号 | **S-opt**；保留 |

> `brain/` 其余 4 个文件核实零 `io.read` / `io.readPublished`：`hypothalamus-adh-core.ts`、`hypothalamus-adh-di-central.ts`、`interoception-params.ts`、`notify-text.ts`。

### 3.4 分区 D：跨仓 `dsh-body-nsfw` 与主仓双向闭环 + 边缘实验脚本

| 仓库与文件:行号 | 目标部位与字段（通道/时机） | 缺席 / `null` / 非法语义 | 测试锁定与双向闭环要点 | 流派 & 判定 |
| --- | --- | --- | --- | --- |
| `dsh-body-nsfw/.../response.ts:197,206–212,280–300` | 自读 + 主仓 7 部位：`ovaries`（有 `testes` 时成 `PROBE`）、`testes`、`pituitary`（女性档案成 `PROBE`）、`sleep`、`adrenal`（`cortisol/180`）、`autonomic`（`sympathetic*0.9`）、`interoception`（`stressMm`，刻意不读 `libidoMm`） | 全部静默回退与 clamp，永不抛错；`testes` 负值钳 0、`NaN`/`Infinity`/`{}` 回退 1 | `dsh-body-nsfw/test/organs.sexual-response.test.mjs:190–228` 显式锁定静默回退；本地 `finiteOr:161–163` 与主仓 `lib/parameters.js:431` 逐字重复 | **S-opt** + **PROBE**；**做**：本地 `finiteOr` 迁至 `../../../lib/parameters.js`；三路独立应激口径、`pituitary` 探针与全静默策略属**有意差异保留（补注释/README）** |
| `dsh-body-nsfw/.../desire.ts:41–47` | 仅自读 `sexualDesire.cueDesireMm` + `io.cues` | 静默回退 `0`，`Math.max(0, ...)` | 零跨部位读；门控由主仓线索注入与 `interoception` 消费端负责 | **S-opt**；不做 |
| 主仓 `lib/sexual-release.js:37–101` | 跨仓共享释放判据（消费 `ovaries`/`testes`/`pituitary`/`sexualResponse` 参数） | `ovaries`/`testes` 纯存在性判据；`pituitary` 女性早退不读属性，非女性静默回退 `8` | 本地 `finiteOr:37–39` 与同目录 `parameters.js:431` 逐字重复 | **S-opt**；**做（簇 U12）** |
| 主仓反向消费 `sexualResponse` / `sexualDesire`（8 个器官） | 严格派 2 个：`physicalActivity`（**C-arr**，先校验再调 `evaluateSexualRelease`）、`epididymis`（**B-opt**，`null` 合法）；软读派 6 个：`interoception`（`read` + 唯一 `PUB` 读 `sexualDesire`）、`uterus`、`autonomic`、`pituitary`、`reward`、`notify` | 两极分化已被各自单测锁死；`physicalActivity` 必须在调用软读判据前自行严检，防止吞错 | 双向闭环清晰；注：`reward.ts` 声明了局部 `reads` 但未列 `sexualResponse`（非本次补声明范围） | 保持两极分化，不强行统一 |
| 主仓 `experiments/nonhuman-traits/{essence-reserve,thermal,whale-tail,wings}.mjs` | 3 文件仅自读（无 `?? initialState`/非有限守卫）；`thermal.mjs:22` 跨部位 `io.read('dragonScales')?.exchangeMultiplier ?? 1` | 极简实验原型，不防 `NaN`/负值 | 独立实验原型目录，不进默认清单 | **登记入矩阵，不做修改** |

---

## 四、跨切片可统一候选簇与阶段二建议清单（做 / 暂缓 / 不做）

### 4.1 可统一候选簇总览（共 12 簇，严格满足选项 A 零行为变化）

| 簇 ID | 守卫流派与精确契约 | 跨文件命中清单（文件数 / 调用点） | 拟提取共享实现位置与签名草案 | 严禁混入的相邻反例 | 建议 |
| --- | --- | --- | --- | --- | --- |
| **U1** | **A-opt**（严拒数组 + 缺字段 `undefined` 回退 + 一段式非负有限错 + `prefix`） | **5 文件 9 处**：`adrenal/cortisol.ts:152`(×2)、`kidney/urine-production.ts:235`(×4)、`brain/autonomic.ts:187`(×1)、`heart/heart.ts:315`(×1)、`skin/sweat.ts:272`(×1) | `lib/part-reading.js`: `readOptionalPartNonNegative(part, partId, field, fallback, prefix)` | `energy-balance`（A-req 缺字段抛错）、`oxygen`/`calcium`（B-req 不拒数组） | **做** |
| **U2** | **B-req**（不拒数组 + 缺字段抛错 + 一段式非负有限错 + `prefix`） | **5 文件 8(+2) 处**：`blood-oxygen/oxygen.ts:305,366,386`(+`321` 双字段)、`calcium/calcium.ts:111,130`、`kidney/urine-production.ts:223`、`parathyroid/parathyroid.ts:72`、`brain/hypothalamus-adh.ts:163` | `lib/part-reading.js`: `readLooseObjectNonNegative(part, partId, field, prefix)`（部位缺席返 `undefined`，调用方做 `?? fallback` 或除法） | U1（拒数组+缺字段回退）、`pituitary.ts`（`invalid <p>` 文案） | **做** |
| **U3** | **A-req**（严拒数组 + 缺字段抛错 + 一段式非负有限错） | **1 文件 6 处**（`energy-balance.ts:660,751,771,789,803` 同文件自重复） | 文件内：`readBloodOxygen` / `readFastingMinutes` 直接复用同文件 `readNonNegativeField(...) ?? 0`（无跨文件需求不升入 `lib/`） | `readStructuredOxygenComponents`（严格正 `>0`） | **做（文件内收拢）** |
| **U4** | **C-noarr**（`null` 当缺席 + 不拒数组 + 缺字段抛错 + 一段式非负有限错 + 可选 `prefix`） | **3(+1) 文件 5(+3) 处**：`stomach/ghrelin.ts:128`(×2)、`small-intestine/water-absorption.ts:262,272`(×2)、`colon/colon.ts:154`(×1)（+ `uterus/uterus.ts:124` 同源对象守卫与 3 字段带 `prefix='uterus'`） | `lib/part-reading.js`: `readNullablePartNonNegative(part, partId, field, prefix?)`（`undefined \|\| null` 返 `undefined`） | `duodenum/nutrient-exposure.ts`（词序 `non-negative finite` 倒置）、`pancreas/insulin.ts:readIncretinRelative`（缺字段与 `[]` 回退 + `invalid` 文案） | **做** |
| **U5** | **C-noarr**（`null` 当缺席 + 不拒数组 + 有限数 clamp `[0,1]`，无前缀） | **2 文件 2 处**：`small-intestine/water-absorption.ts:250`、`stomach/motility-core.ts:226` | `lib/part-reading.js`: `readNullablePartUnitFinite(part, partId, field)` | `salivary-glands/saliva.ts:97`（D1，`null` 抛裸 `TypeError`） | **做** |
| **U6** | **D1-req**（无对象守卫，`null` 裸 `TypeError`）+ 一段式非负有限叶校验 `requireFiniteNonNegative` | **6(+4) 文件 13+ 处**：`kidney/gluconeogenesis.ts:107,121`、`kidney/glucose-excretion.ts:81`、`liver/glycogen.ts:220–291`(×5)、`thyroid/thyroid.ts:66`、`glucose/glucose-core.ts:192,199`（同文件重复）、`skeletal-muscle/glucose-uptake-core.ts:150`(×3)（叶校验并被 U1/U2/U4/U10/`region-core`/`thermoregulation` 共用） | `lib/part-reading.js`: `requireFiniteNonNegative(value, label, prefix?)` + `readDirectNonNegative(part, partId, field, prefix?)` | 两段式 `requireFinite`（U7）；`invalid` 风格（U11） | **做** |
| **U7a / U7b** | **D1** 两段式非负有限错（`must be a finite number` + `must not be negative` + `prefix`） | **U7a（缺字段抛）2 文件 4 处**：`blood.ts:295,321`、`heart.ts:274,302`<br>**U7b（缺字段回退）2 文件 2 处**：`blood.ts:307`、`heart.ts:286` | `lib/part-reading.js`: `readDirectNonNegativeSplit(part, partId, field, prefix)` 与 `readDirectOptionalNonNegativeSplit(part, partId, field, fallback, prefix)` | 一段式错（U6） | **做** |
| **U8a / U8b** | `physicalActivity` 严检双簇 | **U8a（D1 两段式）3 文件**：`sweat.ts`(已用)、`region-core.ts`(已用)、**新增 `heart/heart.ts:258`**<br>**U8b（A-req 严拒数组 + `in [0, 1]`）2 文件**：`energy-balance.ts:722`、`skeletal-muscle/condition.ts:241–265` | 扩展现有 [`lib/activity-reading.ts`](../../../lib/activity-reading.ts)：`readActivity(part, prefix?)`（U8a）+ 新增 `readStrictActivity(part, prefix)`（U8b） | `oxygen.ts`(B)、`respiratory-water-loss.ts`(C-noarr)、`glucose-uptake-core.ts`(文案异)、7 处 S 静默软读 | **做** |
| **U9** | **D2** `readThermoregulation`（`?.` 避开裸 `TypeError` + `core` 严检有限 + `setpoint` 静默回退 + `prefix`） | **2 文件 2 处**：`lungs/ventilation.ts:279`、`skin/sweat.ts:258` | `lib/part-reading.js`: `readThermoregulationCore(thermo, fallbackSetpointC, prefix)`（缺席返 `undefined`，`sweat` 侧 `?? { core, setpoint }`；调用方先 `io.read`） | `interoception`/`autonomic`/`hypothalamus-endocrine`（全静默） | **做** |
| **U10** | **D3（C3 探针）** 水钠双驱动 `bodyFluid` 校验（`plasmaOsmolalityMOsmKg` + `plasmaVolumeMl` + `prefix`） | **2 文件 2 处**：`brain/hypothalamus-adh.ts:184–196`、`brain/hypothalamus-thirst.ts:136–148` | `lib/part-reading.js`: `readBodyFluidDualDrive(bodyFluid, prefix)`（未命中探针返 `undefined`，调用方走旧分支） | 旧分支静默读 `waterDeficit` / `waterVolumeMl` | **做** |
| **U11** | **D1-req** `invalid` 文案风格（`${prefix}: invalid ${partId}.${field}: ${String(val)}`） | **3 文件 4 处**：`adrenal/cortisol.ts:173–180`、`pancreas/insulin.ts:144–151`、`brain/hypothalamus-endocrine.ts:98–115`(×2) | `lib/part-reading.js`: `readDirectInvalidNonNegative(part, partId, field, prefix)` | `pituitary.ts`（流派 B 有对象守卫）、`mammary-glands/milk.ts`（流派 B 复合） | **做** |
| **U12** | 基础 `finiteOr` 本地重复副本（含跨仓） | **5 文件（双仓）**：`lib/sexual-release.js:37`、`lib/regional-thermal.js:60`、`heart/heart.ts:75` (`readNum`)、`energy-balance.ts:632` (`numberOr`)、**`dsh-body-nsfw/.../response.ts:161`** | 直接改从 `lib/parameters.js` 导入既有 `finiteOr`（`dsh-body-nsfw` 经现有 `../../../lib/parameters.js` 链接导入） | `duodenum/nutrient-exposure.ts:83`（`Math.max(0,v)` 语义不同）；`heart.ts:71` `readPos`（`>0` 不同） | **做** |

### 4.2 专项架构、同轮重复读与跨仓项决策建议

| 专项 | 现状与证据 | 建议 |
| --- | --- | --- |
| **S1：`brain/thermoregulation-fever.ts` 迁入 `lib/thermoregulation-fever.ts`** | 被 `skin/sweat.ts` 与 `lungs/ventilation.ts` 跨器官目录导入，迫使 `test/organs.blood-oxygen-gateway.test.mjs:73–78` 造假 `brain/` 目录拷贝；且三消费者每轮连续 2 次调用 `io.readPublished?.('thermoregulation')`。全仓仅 7 处引用（5 运行时 + 2 测试）、0 外部/DLC 引用。 | **做**（迁入 `lib/thermoregulation-fever.ts` 并加入 `blood-oxygen-gateway` 测试的 `lib/` 拷贝列表；增 `appliedThermalOffsetsC(io)` 供三消费者一次 `readPublished`，保留原 2 导出函数不破单测） |
| **S2：`lipid-circulation/kinetics.ts` 迁入 `lib/`** | 被 4 个 `human-organs` 跨树导入，但全部 7 消费者仅属可选 `human-lipid` 预设，且以动力学方程+脂质参数/时间戳协议为主，与软读样板关注点不同。 | **暂缓**（不在 `dsh-cn5` 混做；后续可单独建微重构单迁至 `lib/lipid-kinetics.ts`） |
| **S3：同轮重复 `io.read` 合并** | `interoception-senses.ts:98–99` 连续两行 `io.read('stomachSensory')` 零语义/短路差异；其余 `notify`/`autonomic`/`reward`/`heart`/`water-core` 均涉及回退差异、短路差异或严检/静默分派。 | **分层**：仅对 `interoception-senses.ts:98–99`（与随 S1 的 `thermoregulation-fever`）**做**；其余全部**不做** |
| **S4：`dsh-body-nsfw` 协同项** | ① `response.ts:161` 本地 `finiteOr` 重复；② `response.ts:291–300` 三路独立应激软读、`response.ts:208` 女性 `pituitary` 纯 probe 与全静默策略属有意设计；③ 2 条既有主仓演进漂移测试失败（`activityKind: null`、`54 !== 51`）。 | ① `finiteOr` 改导入主仓 `lib/parameters.js` 并同步更新 `dsh-body-nsfw/README.md` 兼容基线（**做**）；② 补写有意差异注释与 `sexual-response/README.md` 说明（**做**）；③ 2 条基线旧断言漂移另立/由用户定（**不在本单擅改**） |
| **S5：零散小工具（`nonNegativeOrZero`/`finiteOrNull`/`isPlainRecord`/`normalizeSleepStage`/`clamp`）** | `nonNegativeOrZero` 有 `>=0`（保留 `-0`）vs `>0`（消 `-0`）分歧；`isPlainRecord` 原型链检查分 3 派；`normalizeSleepStage` 在 `autonomic` vs `notify`/`reward`/`hypothalamus-endocrine` 有清醒期属性访问短路差异；`clamp` 40 处按第四期约定不批量替换。 | **不做**（避免破坏 `-0`、原型链或 Proxy 属性访问时机） |

---

## 五、有意差异保留清单（阶段二需在代码注释或对应 `README.md` 注明理由）

以下变体形态与可统一簇高度相似，但经逐行取证确认存在真实契约差异，**阶段二严禁强行合并**，需在代码旁注释或对应器官 `README.md` 明示理由以防后续误并：

1. **`duodenum/nutrient-exposure.ts:87`（`amylaseFactor`）**：逻辑同 U4（C-noarr），但条件懒读且字段文案词序为 `non-negative finite`（非 `finite non-negative`）。
2. **`pancreas/insulin.ts:101`（`readIncretinRelative`）**：同属 C-noarr，但 `undefined` 字段兼容回退 `1`（导致 `[]` 也回退 `1`）+ 独有 `invalid smallIntestine part` 文案。
3. **`salivary-glands/saliva.ts:97`（`readDeficit`）**：字段与 `[0,1]` clamp 同 U5，但属 D1（`null` 抛裸 `TypeError`）而非 C-noarr。
4. **`physicalActivity` 剩余 3 处严检 + 7 处静默软读**：`blood-oxygen/oxygen.ts`（B）、`lungs/respiratory-water-loss.ts`（C-noarr）、`skeletal-muscle/glucose-uptake-core.ts`（无前缀非负文案）与 U8a/U8b 流派/文案各异；`autonomic`/`hypothalamus-endocrine`/`interoception`/`reward`/`thermoregulation`/`ventilation`/`clothing` 为静默软读。
5. **`epididymis/storage.ts:66`（`readLastOrgasmAtSimMin`）**：`null` 字段为合法领域值（“从未高潮”）。
6. **`mammary-glands/milk.ts:192`（`readPituitary`）** 与 **`brain/pituitary.ts:113,130`**：前者双字段异构缺省 + `present` 标志；后者独有 `pituitary: invalid <part>` 对象文案与可选 `lactating` 布尔校验。
7. **`skeletal-muscle/activity.ts:141`（`readSexualContext`）**：仓内唯一 C-arr（`null` 当缺席 + 拒数组 + 缺字段跳过）+ 在调用软读 `lib/sexual-release.js` 前自行严检 + `ovaries`/`testes` 纯探针。
8. **`kidney/glucose-excretion.ts:95`（`concentrationBasisOf`）**：基于 `Object.hasOwn` 区分“缺键回退”与“显式 `undefined` 抛错”+ 二元正数数组校验。
9. **`blood/blood.ts:253`（`readBloodVolume`）** 与 **`energy-balance.ts:680`（`readStructuredOxygenComponents`）** 与 **`lungs/ventilation.ts:250`（`readBloodOxygen`）**：分别为双字段优先级回退、含严格 `>0` 的三字段域、无前缀混合三字段域。
10. **`blood-oxygen/oxygen.ts:406`（`readSleepMetabolicFactor`）** 与 **`blood/blood.ts:333`（`readSleeping`）** vs 其余器官 `sleep` 软读：前两者对非法 `sleep` 结构/枚举严格抛错（测试锁定），而 `autonomic`/`heart`/`notify`/`hypothalamus-endocrine`/`reward` 静默回退。
11. **`dsh-body-nsfw/organs/human-organs/sexual-response/response.ts`**：全 7 处上游软读均采用测试锁定的静默回退策略；三路应激（`adrenal` `cortisol/180`、`autonomic` `sympathetic*0.9`、`interoception.stressMm` 取 `Math.max`）刻意保持独立于 `interoception` 以便在缺 `interoception` 时仍生效且不被 `hedonicCalmMm` 抵消；女性档案无条件 `io.read('pituitary')` 产生纯 probe。

---

## 六、只读审校附注（潜在隐患与微差，仅记录不越界修改）

以下发现均不属 `dsh-cn5` 静默改动范围，先登记在案供后续评估：
1. **3 处 `sleep === null` 裸 `TypeError` 隐患**：`brain/autonomic.ts:234–240`、`brain/hypothalamus-endocrine.ts:154–158`、`brain/reward.ts:360–366` 均以 `sleep !== undefined` 门控后直接访问 `sleep.sleepPressureMm`/`sleep.sleepDurationMin`（对比 `brain/notify.ts:161–162` 使用 `?.` 安全）。
2. **`InteroceptionIO` 类型声明缺口**：`brain/interoception-params.ts` 未声明 `read(id: 'autonomic')`，导致 `brain/interoception-senses.ts:260` 存在强转（`interoception.ts:271` 的 `reads.fields` 已声明该字段）。
3. **注释/边界微差**：`glucose/glucose-core.ts:272–273` 注释称缺字段按基线初始化，实际直调传入 `{}` 时 `finiteOrZero` 归 `0`；`skin/sweat.ts:353` 对 `climate?.airTemperatureC` 仅用 `??` 未检有限；`blood/blood.ts:321` 对 `spo2Percent` 仅检 `>=0` 未检 `<=100`；`heart/heart.ts:328` `resolvePrevAnp` 对 `null` 自状态无守卫；`ventilation.ts:313–316`、`heart.ts:97`、`clothing.ts:1762` 比较前未检 `Number.isFinite` 或 `typeof === 'number'`。
4. **基线既有测试漂移**：`dsh-body-nsfw/test/organs.sexual-response-gateway.test.mjs:231,284` 仍断言旧版 `physicalActivity`（无 `activityKind: null`）与旧女性清单数量 `51`（现 `54`）。

---

## 七、阶段二拟执行批次（待用户确认本矩阵后启动）

- **Batch 1（主仓共享库与单测）**：新增 `lib/part-reading.js`（承载 U1、U2、U4、U5、U6、U7a/b、U9、U10、U11）、扩展 `lib/activity-reading.ts`（U8a/U8b）、将 `brain/thermoregulation-fever.ts` 迁至 `lib/thermoregulation-fever.ts`（S1），补齐覆盖全部守卫流派、边界值（`undefined`/`null`/`[]`/原始值/缺字段/`NaN`/`-0`/越界/前缀文案）与 Proxy `get` 计数零污染的独立单测。
- **Batch 2（主仓消费者迁移 + 有意差异注释）**：按 U1–U12、S1、S3 迁移主仓受影响器官与 `lib/`，在第五节全部有意差异点补写代码注释或对应 `README.md` 说明。
- **Batch 3（`dsh-body-nsfw` 协同迁移，晚于主仓）**：迁移 `response.ts` 本地 `finiteOr` 至 `../../../lib/parameters.js`，补写 `response.ts` 与 `sexual-response/README.md` 有意差异说明，更新 `dsh-body-nsfw/README.md` 兼容基线。
- **Batch 4（双仓等价验收与关闭 `dsh-cn5`）**：跑主仓全量 `npm test` + 改前/改后固定种子仿真轨迹与 `GET /graph`（`partProbes`/`undeclaredObservedReads`/`timingMismatches`）逐位等价比对 + 核对 `docs/examples/model-validation/*.example.json`（确认仅 `runtimeSha256` 变动）+ 临时并排目录跑 `dsh-body-nsfw` 全量测试与主仓装包测试 + 清理临时目录 + 用 `antigravity-005cf983` 记录结果并关闭 `dsh-cn5`。
