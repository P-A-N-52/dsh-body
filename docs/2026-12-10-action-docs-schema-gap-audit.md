# C2 动作文档/Schema 差距审计（M63 全量三方对比）

> **审计日期**：2026-12-10。
> **审计基准**：worktree wt-63 HEAD——base checkout 含 WIP 的快照 `7df6da2`（报告内全部行号以该快照为准）。
> **任务来源**：tower 任务 M63（C2 动作文档/schema 缺口全量审计，零 diff survey 已 merged）的 survey report；因 survey 零 diff 协议不允许在分支落盘，由 tower 裁决转由本任务（M71）转写存档，原始全文见 `.tower/comms/inbox/20261210-action-docs-surveyor-tower-survey-summary.md`。
> **编校说明（M71 落盘编辑，非原文）**：本文正文为报告逐字转写，内容、数据与 file:line 引用一律未改。落盘编辑所做的核对见文末附录 A。报告原文开头的"协议说明（交付路径）"一节描述的是交付过程而非审计内容，已由本文件头取代，不再重复收录。调研不等于批准实现。

---

## 1. 审计方法与设计事实

三方对比对象：
- **schema**：`tools.js:1517-1567`（`body_act` parameters，properties 12 项 + `additionalProperties: true`@1566）与 `action-translator.js`（校验与翻译官 schema）、`lib/bed-ac.js` 渐进披露 specs、`lib/fluid-injection.js`。
- **文档**：`docs/gateway-and-scripts.md`（801 行，下称"主文档"）+ 设计文档 `docs/2026-12-09-*.md`、`docs/2026-12-08-intake-presets-and-replay.md`。
- **消费点**：`organs/**` 全部 24 个含 `io.actions` 的文件 + NSFW 内容仓 `dsh-body-nsfw` 的 `response.ts`/`desire.ts`。`systems/**` 只有 README/笔记，无执行脚本，无消费点。

关键设计事实（决定审计口径）：
1. `gateway/simulation.js:83`：本轮**全部**原始动作无过滤地注入每个模块的 `io.actions`；`actionTypes` 导出**只用于**注册 handler（决定 `/capabilities` 广告与 422），与消费无关——消费面远大于声明面（例：`heart.ts` 读 `wake_up` 但 `actionTypes = []`）。
2. Gateway 提交侧错误矩阵（`gateway/actions.js`）：模块未装载（仅 NSFW 类别）→ `403 unavailable`（274-284 行）；类别开关关 → `403 disabled`（285-291 行）；无任何模块声明该类型 → `422 no-handler`（292-301 行）；`inject_fluid` 非法载荷 → `400`（302-307 行）。
3. `body_act` 枚举与翻译官枚举均已以 `getCapabilities()` 为准（WIP 已修，`tools.js:340-378`、`action-translator.js:1107-1109`），但**工具层校验 `validateStructuredAction` 不查 capabilities**（`action-translator.js:155-185`）：静态已知类型（含未装载模块的 `urinate`/`wake_up`/`sex` 等）总是通过 400 校验，进队列后才 403/422。此落差已在主文档 749/801 行如实记载（见 §4）。

## 2. 任务书两个种子实例的核实结果

**实例 1（wake_up 可带 reason/startle）：确认，且文档缺口至今未修。**
- 消费点：`organs/human-organs/brain/wake-evaluation.ts:157-159`（`reason==='speech'`→wakeEvent speech、`startle===true`→explicitStartleRequested）、`organs/human-organs/heart/heart.ts:247-249`（只读 `startle`；`reason` 虽出现在 heart.ts:168 的类型注解但无实际读取）、`organs/human-organs/brain/sleep.ts:102-120`（经 `settleSleepRound` 间接消费）。
- schema：`tools.js` properties 无 `reason`/`startle`；校验层 `action-translator.js:26-32` 把 `wake_up` 列入 `ZERO_PAYLOAD_ACTION_TYPES` 且 `validateStructuredAction:167-169` 对零载荷类型**不校验任何字段直接放行**——载荷只能借 `additionalProperties: true` 透传。
- 文档：主文档 636/756 行只写 `wake_up` 为行为名与 `wakeEvent` **输出**枚举（含 `'speech'`），`reason`/`startle` 作为**输入**无任何记载。注意：主仓内 `reason` 的唯一生产者是宿主钩子 `index.js:573-578`（`'action'`）与 `index.js:646`（`'speech'`，睡眠防梦游），`startle` 在宿主代码中**没有任何生产者**——它是留给 LLM/外部调用方的隐式契约。
- 无 schema 声明/校验：非 `'speech'` 的 `reason` 一律按 `'action'` 处理（wake-evaluation.ts:157），非 true 的 `startle` 静默忽略。

**实例 2（未装载时广告→422 文档缺口）：WIP 已部分修复，剩余残余不一致见 §4。**
- 主文档 749 行现写"`type` 枚举以 `gateway.getCapabilities()` 为准——只广告实际装载且未被类别开关过滤的动作"，801 行排查段也区分了 `403 unavailable`/`403 disabled`/`422`/`409` 四格矩阵。capabilities 主路径下"广告→422"不再发生。
- 残余：fallback 模式（`getCapabilities` 不可用时回退静态拼装，`tools.js:364-378`）仍会广告 `urinate` 等基础动作，此时若膀胱等模块未装载则广告→422；且任何模式下工具层校验都放行未广告的类型（见 §4.2）。文档 749 行已写"Gateway 未就绪或宿主侧 mock 拿不到 capabilities 时枚举才回退静态拼装"，但**未说明 fallback 下广告与提交结果可能不一致**。

## 3. 全量三方对比（按动作组织，file:line 证据）

### 3.1 eat / drink（translatable）
- **schema**：`volumeMl`/`energyKcal`/`carbohydrateG`/`fatG`/`mealKind`/`durationMin`/`description` 已声明（`tools.js:1529-1550`）。
- **消费**：统一经 `lib/intake.ts:265-317`（`readIntakePayload`/`parseIntake`）+ `readKnownLactoseG`（`lib/intake.ts:255-261`，读 `recordedNutrition.fields.lactoseG`）。消费者：`esophagus.ts:149`、`saliva.ts:113`、`ghrelin.ts:111-118`、`motility-core.ts:505-509`（胃排空/乳糖/脂肪链）。
- **缺口**：
  1. `fatGSource`（`action-translator.js:829-831` 内部注入 `'estimate'`）与 `recordedNutrition` 结构化对象会被校验（`lib/intake.ts:274-277`）并被乳糖链消费，但两者都是**可接受的输入**（直接 POST /actions 可携带），schema 与主文档 353 行摄入契约均未写。`recordedNutrition` 仅作为"目录输出附带品"出现在主文档 749 行与 `docs/2026-12-08-intake-presets-and-replay.md`。→ 补文档。
  2. host 层消费字段 `presetId`/`mealId`/`foodId`/`drinkId`/`portionScale`/`foodScale`/`drinkScale`（`tools.js:1620-1626`）**不在 schema properties**，靠 `additionalProperties` 透传，且入队前被 `stripTranslatorInputFields`（`action-translator.js:264-275`）剥除不进存档。文档 749 行 prose 提及 presetId/portionScale/drinkId，但 `mealId`/`foodId`/`foodScale`/`drinkScale` 四个别名/修饰符连 prose 都没有。→ 补 schema 或至少在 body_act 字段描述中指路 `body_intake`。
  3. `mealKind` 对 `drink`：schema 不区分类型地声明，`readIntakePayload:286` 对 drink 强制 `'liquid'` 忽略输入值——schema 声明但 drink 下为死字段（语义层面，影响小）。→ 暂缓。
- **一致面**：`volumeMl`/`energyKcal`/`carbohydrateG`/`fatG`/`durationMin`/`mealKind`(eat) 校验、消费与主文档 353/361 行三方一致。

### 3.2 urinate / defecate / stop_exercise / sleep（真·零载荷）
- 消费：`bladder/storage.ts:76`、`colon/colon.ts:175`、`activity.ts:123`（`stop_exercise` 与 `sleep` 同路径清零活动）。`sleep` 另在 `clothing.ts:750-753`（打断淋浴）、`response.ts:231`（NSFW 仓，终止性活动）被读。
- 三方一致：schema 无字段、文档无字段、消费零字段。**唯一隐式契约**：因 `ZERO_PAYLOAD` 校验直接放行，这些动作**可以携带任意字段静默丢弃**（如 `sleep` 带 `durationMin` 不会报错也不会生效）——文档未写"载荷字段被忽略"。→ 暂缓（低危）。

### 3.3 wake_up —— 见 §2 实例 1。**核心缺口。**

### 3.4 exercise
- 消费：`intensity`/`durationMin`（`activity.ts:70-99` 的 `activityReplacement`）；另 `clothing.ts:519-527`（`isValidExerciseAction` 打断淋浴）也校验同两字段。
- schema/文档一致（主文档 463 行）。
- **小不一致**：`exertion` 在 `validateOptionalNumericOverrides:223` 对**任意类型**做范围校验，但 `activityReplacement` 仅在 `type==='sex'` 时读 `exertion`（`activity.ts:86`）——exercise 带 exertion 校验通过却静默无效。schema 描述已限定"for sex"，语义自洽但校验与消费口径不一。→ 暂缓。

### 3.5 sex / orgasm（nsfwSexual 门控）
- 消费：`sex` → `response.ts:182-195`（NSFW 仓，intensity+durationMin）、`activity.ts`（intensity/durationMin/**exertion**）；`orgasm` → `lib/sexual-release.js:45-47`（type-only）、`response.ts:241-244` 与 `activity.ts:128-133`（**continueStimulation**）。`response.ts` **不读 exertion**（刺激与体力解耦是 design）。
- schema：`exertion`/`continueStimulation` 均已声明（`tools.js:1552-1559`）；文档 463/592 行覆盖。**本组三方一致**，除广告条件依赖见 §4。

### 3.6 express_milk / breastfeed（nsfwLactation 门控）
- 消费：`durationMin`（clamp 0.5-120，缺省 DEFAULT_SESSION_MIN）与 `bilateral===false`（`milk.ts:228-236`）；type-only 另被 `pituitary.ts:186-188`、`notify.ts:871-873,1285-1286` 读取。
- schema/文档一致（`tools.js:1560-1563`、文档 592 行）。`bilateral` 对 breastfeed 无生理意义但 schema 描述已写"express_milk or breastfeed"——轻微过度声明。→ 暂缓。

### 3.7 inject_fluid（选配注射变体）
- 消费：`volumeMl`/`glucoseG`（`lib/fluid-injection.js:8-20`；`water.injection.ts:10`、`glucose.injection.ts:10`）。**白名单校验**：payload 键只允许 `id/type/sessionId/volumeMl/glucoseG`（fluid-injection.js:5,9-11），多带任意键整条判非法。
- 文档：主文档 149-165 行完整覆盖。**schema 侧无任何声明**（properties 无、host 无校验），靠 capabilities 广告 + `additionalProperties` 透传 + Gateway 侧 400/422 兜底——与 "body_act 校验完整动作" 的文档表述（`action-translator.js` 头注释）存在口径差，但与扩展动作通用机制一致。→ 暂缓（机制内一致）。
- 注意 fallback 模式枚举完全不知道 `inject_fluid`，该模式下 LLM 不可发现。

### 3.8 set_environment（climate）
- 消费全集（`climate.ts:182-307`）：
  - 无 op 遗留形：`airTemperatureC`/`relativeHumidityPct`（295-307 行）。
  - `op: set_outdoor_weather`（186-205 行）：`weather` 嵌套对象或平铺的 `temperature2mC`/`relativeHumidity2mPct`/`windSpeed10mMs`/`precipitationMm`/`observationTimeIso`/`fetchedAtMs`/`ttlMs`/`stale`/`location{label,latitude,longitude,resolution}`/`source`（`lib/weather.js` sanitize）。
  - `op: clear_outdoor_weather`（207-217 行）：无字段。
  - `op: set_indoor`（219-238 行）：`airTemperatureC`/`relativeHumidityPct`+可选 `airSpeedMs`。
  - `op: set_exposure`（240-277 行）：`environment`(indoor/outdoor_sheltered/outdoor_exposed)、`rainSheltered`。
  - bed/ac 九 op（`lib/bed-ac.js:36-46`）：`duvetType`/`coverage`（enter_bed/select_duvet/change_duvet/cover_duvet/pull_back_duvet）；`on`/`mode`/`targetTemperatureC`/`fanLevel`/`timerMin`（set_ac）。
- **三方差距（本次审计最大缺口区）**：
  1. `set_outdoor_weather`/`clear_outdoor_weather`/`set_indoor`/`set_exposure` 四 op **不在渐进披露 specs**（`lib/bed-ac.js:436-585` 的 ENVIRONMENT_OP_SPECS 只有 bed/ac 九 op + inspect）——`op:"describe"` 无法发现它们，LLM 只能靠设计文档 `docs/2026-12-09-weather-drying-odor-and-thermal-layers.md`（且该文档 36 行只间接提及"经 set_environment 快照入队"，连 op 名都没列全）或源码。主文档 611-616 行只写无 op 遗留形与 wear_layer 例子。
  2. bed/ac 九 op 的渐进披露 spec 参数完整且与消费一致（好），但主文档**零提及**（既无 op 名也无 `op:"describe"` 机制说明）；bed/ac 细节只在设计文档 `docs/2026-12-09-bed-and-virtual-ac-v01.md`。
  3. host 校验不对称：`validateBedAcEnvironmentAction`（`lib/bed-ac.js:125`）只校验九 op；天气/室内外 op 在 host 侧**零校验**，非法值静默无效（`climate.ts:220` 直接 continue）。`containsRawIpFieldOrValue` 拦截是唯一 host 侧天气相关校验（`tools.js:397`）。
  4. schema properties 对上述全部字段零声明，全部靠 `additionalProperties` 透传——按设计这是"渐进披露"的代价，但披露本身不完整（缺口 1）。

### 3.9 wear_layer / remove_layer / wardrobe（clothing）
- 消费全集（`clothing.ts:726-1073`）：
  - `wear_layer`：`instanceId` 或遗留 `layerId`（767-790 行）；`remove_layer`：`instanceId`/`layerId` + **`targetLocation`/`dryingContext`**（798-816 行）。
  - `wardrobe` op 全集：`seed_starter`(`pack`)、`add`(`instanceId`/`templateId`/`label`/`location`/`dryingContext`)、`wear`/`remove`(`instanceId`/`targetLocation`/`dryingContext`)、`hang`(`instanceId`/`dryingContext`)、`move`(`instanceId`/`location`/`dryingContext`)、`wash`(`instanceId`/`rinseWaterG`/`targetLocation`/`dryingContext`)、`dry_garment`(`instanceId`/`evaporateG`)、`rinse_skin`(`rinseWaterG`/`zones`)、`start_shower`/`end_shower`(`zones`/`rinseWaterG`，禁 `durationMin`/`duration`/`timerMin`——`lib/shower.js:18,102-106`)、`wipe_skin`(`zones`)、`configure_moisture`(`config`)。
  - 间接：`set_environment`(set_exposure/enter_bed/leave_bed)、`sleep`、`wake_up`、exercise 也被 clothing 读取用于淋浴打断与在床上判断（`clothing.ts:729-764`）。
- **三方差距（第二大缺口区）**：
  1. `WARDROBE_OP_SPECS`（`lib/bed-ac.js:587-701`）只披露 7 op：wear/remove/start_shower/end_shower/wipe_skin/rinse_skin/inspect。消费的另外 7 op（`seed_starter`/`add`/`hang`/`move`/`wash`/`dry_garment`/`configure_moisture`）**不在披露 specs**——`op:"describe"` 对它们 404。
  2. 已披露的 `remove` spec 参数只有 `instanceId`/`targetLocation`（bed-ac.js:609-617），**漏了 `dryingContext`**；`wash`/`move`/`hang`/`add` 的 `dryingContext` 同理全部不可发现。`dryingContext` 是消费字段（`clothing.ts:804,855,909,923,957`）但零披露。
  3. `wear_layer`/`remove_layer` 两个独立动作类型本身不在渐进披露体系（它们不是 `wardrobe` op）：`instanceId`/`targetLocation`/`dryingContext` 无处可发现；主文档 613-615 行只有遗留 `layerId` 例子。
  4. host 校验不对称：淋浴 op 有校验（`validateShowerWardrobeAction`），其余 op 零校验，非法输入静默 continue。
  5. 主文档对 wardrobe 体系**零记载**（只 629 行一句指向设计文档）；设计文档 `2026-12-09-wardrobe-v01-and-moisture.md:24` 列了 op 名但缺 `hang`（hang 仅在 `2026-12-09-weather-drying-odor-and-thermal-layers.md:22` 出现）。

### 3.10 host 侧 describe/inspect 直通字段
- `op: "describe"`（配 `name`/`query`）与 `op: "inspect"` 由 `tools.js:1839-1881` 短路处理，**不进队列**（例外：inspect 同时是 ENV/WARDROBE spec 里的只读 op 名）。`name`/`query` 不在 schema、不被 strip（`stripTranslatorInputFields` 不含它们），与非 describe 的 op 同发时会进存档但无消费者。→ 暂缓（无害）。
- 文档：主文档/tools 描述提到 `op:"describe"`/`op:"inspect"`（`tools.js:1940`），但主文档正文无一处说明该机制。

## 4. 广告条件（enum/403/422）与实际行为一致性

1. **主路径一致**：capabilities 来源（`gateway/actions.js:173-182`）= enum（`tools.js:364-369`）= 翻译官枚举（`action-translator.js:1107-1109`），三方均按"模块装载 + 类别开关 + `nsfwPackHandles`"过滤。WIP 修复有效。`/capabilities` 语义与文档 13 行一致。
2. **校验与广告不一致（残余，文档已部分承认）**：`validateStructuredAction` 不查 capabilities——`urinate`（膀胱缺席）、`sex`/`orgasm`（包缺席）、`wake_up`（sleep 模块缺席的假想装配）等均通过 400 校验进队列后 403/422。文档 749 行末尾写了"未装载模块的动作提交走队列侧的 `403 unavailable` 或 `422` 如实回传"，801 行有排查矩阵。**评估：文档已覆盖此行为，但语义上"广告=能力、校验=静态全集"的双口径本身值得在文档一句话点明（目前要读两行分散文字才能拼出）。** → 暂缓。
3. **fallback 模式（capabilities 不可用）**：枚举回退"BASE 全集 + 开关拼 NSFW"（`tools.js:371-377`）——此时基础动作无论模块是否装载都会出现在 enum，`sex`/`orgasm`/`express_milk`/`breastfeed` 只看开关不看包装载。文档 749 行提到了回退条件，但**没有写回退模式下广告与提交结果的矩阵**（广告 urinate→422、广告 sex→403 unavailable）。该模式只在 Gateway 未就绪/mock 下出现，影响面小。→ 补文档一句话。
4. **422 的现实触发面**：除 fallback 与"枚举绕过"外，第三方/扩展装配下 `422` 还带 `supportedActionTypes` 列表回传（`gateway/actions.js:298`），文档未提该调试字段。→ 补文档一句。
5. **`sex` 特殊双声明**：`physicalActivity`（常驻）与 `sexualResponse`（DLC）都声明 `sex`；未拉包时 `nsfwPackHandles` 判 false → 广告过滤 + 提交 403 unavailable 而非 422（`gateway/actions.js:145-152`）。文档 801 行已准确记载。**一致。**

## 5. additionalProperties 透传依赖清单

`body_act` schema `additionalProperties: true`（`tools.js:1566`）目前是以下全部功能的**唯一通道**：

A. host 层消费（入队前剥除，不进存档）：`presetId`/`mealId`/`foodId`/`drinkId`/`portionScale`/`foodScale`/`drinkScale`（7 个）。
B. host 层直通不剥离：`op`/`name`/`query`（describe/inspect 机制，3 个）。
C. 进存档被器官消费但 schema 未声明（按动作）：
- wake_up：`reason`/`startle`（2）
- inject_fluid：`volumeMl`/`glucoseG`（2）
- set_environment：`op` + 无 op 形 `airTemperatureC`/`relativeHumidityPct` + `weather`/`temperature2mC`/`relativeHumidity2mPct`/`windSpeed10mMs`/`precipitationMm`/`observationTimeIso`/`fetchedAtMs`/`ttlMs`/`stale`/`location`/`source` + `set_indoor` 的 `airSpeedMs` + `set_exposure` 的 `environment`/`rainSheltered` + bed/ac 的 `duvetType`/`coverage`/`on`/`mode`/`targetTemperatureC`/`fanLevel`/`timerMin`（去重约 24 个）
- wear_layer/remove_layer：`instanceId`/`layerId`/`targetLocation`/`dryingContext`（4）
- wardrobe：`pack`/`templateId`/`label`/`location`/`evaporateG`/`rinseWaterG`/`zones`/`config`（8，不含与上重复的）
- eat/drink：`fatGSource`/`recordedNutrition`（2，内部生成但属合法输入）

**合计约 40 个不同名 payload 字段依赖透传**（含 op 计入一次）。其中 C 类是生理/环境语义的真正承载者。若哪天把 `additionalProperties` 收紧为 `false`，以上全部静默失效且无任何报错路径——这是当前架构最脆弱的单点。反过来，透传也意味着**任意拼错的字段静默无效**（如 `volumeML`、`duration`），无任何反馈。淋浴 op 的 `DISALLOWED_TIMER_KEYS`（`lib/shower.js:18`）正是为对抗其中一类误用而特设的补丁，反证了透传的陷阱性。

## 6. 死字段审计（schema/文档声明但无消费者）

逐项排查结论：**没有完全意义上的死字段**，但有四处"条件性死字段"：
1. `mealKind` 于 `drink`：schema 声明、`readIntakePayload:286` 强制覆盖为 'liquid'，输入值永不被读（且不报错）。
2. `exertion` 于 `exercise`：校验接受（范围校验对任意类型生效，`action-translator.js:223`）但仅 sex 消费。
3. `bilateral` 于 `breastfeed`：schema 描述写了 breastfeed，但 `milk.ts:234-235` 只在 express_milk 分支读它（breastfeed 恒 'breastfeed' 模式）。
4. `continueStimulation` 于非 orgasm 类型：schema 声明无限定，校验只在 orgasm 分支（`action-translator.js:161-165`），其他类型携带时静默无效（如 `sex` 带 continueStimulation）。
另：`sleep`/`wake_up` 等零载荷动作携带的任何字段静默无效（机制性，非具体字段）。

## 7. 修法建议（逐项，含做/暂缓/不做）

**做（建议优先）**
1. **补文档：wake_up 的 `reason`/`startle` 输入契约**（主文档 636 行附近或动作清单节）。写明 `reason:'speech'|'action'` 映射 `wakeEvent`、`startle:true` 仅在睡眠中触发惊醒路径、非 speech 一律按 action、宿主防梦游钩子（`index.js:554-578`）是 reason 的内置生产者。证据：wake-evaluation.ts:157-159、heart.ts:247-249。**这是任务书种子实例，且 startle 无任何生产者，不补文档等于隐藏契约。**
2. **补渐进披露 specs**：把 `set_outdoor_weather`/`clear_outdoor_weather`/`set_indoor`/`set_exposure` 加入 `ENVIRONMENT_OP_SPECS`，把 `seed_starter`/`add`/`hang`/`move`/`wash`/`dry_garment`/`configure_moisture` 加入 `WARDROBE_OP_SPECS`，并给 `remove`/`wash`/`move`/`hang`/`add` 补 `dryingContext` 参数、给 `wear_layer`/`remove_layer` 补披露入口（或文档中说明它们不走 op 体系）。披露体系是该项目自己选择的替代 schema 的机制，机制内缺失比 schema 缺失更伤——LLM 无任何合法途径发现这些 op。
3. **补文档：环境/衣柜动作体系总览**（主文档"身体气候与衣层"节）。至少列出 set_environment 与 wardrobe 的 op 全集与各 op 字段，或明确指路 `op:"describe"` 机制与三份 2026-12-09 设计文档。当前主文档 611-616 行的例子（无 op 遗留形 + layerId）描述的已是**遗留路径**，与新日常路径（op 体系 + instanceId）脱节。

**暂缓（有价值但不紧急）**
4. 补文档：`recordedNutrition`/`fatGSource` 作为合法直接输入的契约（或明确声明"内部字段，外部不应构造"——二选一，需要决策）。
5. 补文档一句话：fallback 枚举模式下广告与提交结果可能不一致（广告≠可提交）；`422` 回执含 `supportedActionTypes` 调试字段。
6. 补 schema/properties 或在 `body_act` description 中为 `presetId`/`portionScale`/`drinkId` 指路 `body_intake`（目前 LLM 只能靠碰巧读文档）。
7. 统一校验口径决策：`validateStructuredAction` 是否应与 capabilities 对齐（拒绝未装载类型的直接提交）——行为变化，需要单独设计讨论；文档目前如实描述了现状，不算 bug。
8. `mealKind`(drink)/`exertion`(exercise)/`bilateral`(breastfeed)/`continueStimulation`(非 orgasm) 四处条件性死字段：可以在 schema 描述中更精确限定，或在校验层拒绝错配组合。收益小、兼容风险小，属打磨。

**不做（明确排除）**
9. 不要把 `additionalProperties` 收紧为 `false`——约 40 个字段依赖透传，收紧等于同时删除床/空调/衣柜/天气/注射/乳糖链等全部近期功能；若未来要收紧，必须先完成建议 2 并把这些字段显式化。
10. 不要为 `urinate`/`defecate` 等零载荷动作加"拒绝多余字段"的严格校验——`ZERO_PAYLOAD` 直通是现状语义，改它会破坏 `wake_up` 的 reason/startle 通道（它俩同在校验豁免清单里），需要先拆分豁免清单再谈。
11. `io.cues`（关键词性欲信号）不属于动作载荷体系，不在本审计的修法范围；`desire.ts` 无 actionTypes 是正确的。

## 8. 影响评估

- **正确性风险低**：透传字段的校验虽缺位，但器官脚本侧都做了类型/范围防御，非法输入静默无效而非污染状态（`inject_fluid` 例外——它会被 Gateway 显式 400/reconcile failed，且有白名单）。
- **可发现性风险高**：LLM（主要调用方）对 wake_up.startle、天气四 op、衣柜七 op、dryingContext、instanceId 版穿脱**没有任何运行时发现渠道**；这些功能实际处于"只有读过设计文档/源码的人能用"的状态。淋浴/床/空调的渐进披露实践证明项目已认可"运行时披露"是 schema 的替代，但披露覆盖率只有约一半。
- **契约脆弱性**：`additionalProperties:true` 单点承载约 40 字段；拼写错误零反馈。
- **文档可信度**：主文档在摄入、NSFW 四件套、注射、遗留气候/衣层上与实现一致；在 wake_up 输入、环境与衣柜 op 体系上明显滞后于实现（实现是 12-08~12-10 的新功能，文档未跟进）。

## 9. 调研结论

调研不等于批准实现。优先级建议：**做 1 > 做 2 > 做 3**，三者都是纯文档/specs 补全，不改任何消费行为，风险极低；暂缓项 4-8 需要产品决策；不做项 9-11 是明确排除的方向。

---

## 附录 A：落盘编辑核对记录（M71，2026-12-10；非原报告内容）

> 本附录为转写者所加，不改动原报告任何数字与结论。

**A.1 快照一致性。** 核对用基准为本落盘分支 HEAD `8652240`（base checkout WIP 快照），与原报告基准 `7df6da2` 经 `git diff` 比对**树内容零差异**，故原报告行号在当前基准下无漂移，逐条可复核。

**A.2 抽查结果（13 处 file:line 引用，全部复核通过）：**

| 抽查项 | 引用 | 核对结果 |
| --- | --- | --- |
| 1 | `tools.js:1566` `additionalProperties: true` | ✅ 准确（1566 行即该键） |
| 2 | `wake-evaluation.ts:157-159` reason/startle 消费 | ✅ 准确（157 行 `reason==='speech'` 三元、158-159 行 startle） |
| 3 | `heart.ts:247-249` 只读 startle | ✅ 准确（248 行 wake_up、249 行 startle 读取） |
| 4 | `action-translator.js:167-169` 零载荷直通 | ✅ 准确（167-169 行 `ZERO_PAYLOAD_ACTION_TYPES.includes` → `return null`） |
| 5 | `gateway/simulation.js:83` 全量原始动作注入 | ✅ 准确（83 行 `actions: batch.actionIds.map(...)` 取原始载荷） |
| 6 | `lib/bed-ac.js:436-585` ENVIRONMENT_OP_SPECS | ✅ 准确（436 行起 ENVIRONMENT_OP_SPECS、随后 WARDROBE_OP_SPECS） |
| 7 | `action-translator.js:26-32` ZERO_PAYLOAD 清单含 wake_up | ✅ 准确 |
| 8 | `lib/intake.ts:286` drink 强制 'liquid' | ✅ 准确（286 行 `const mealKind = isDrink ? 'liquid' : action.mealKind`） |
| 9 | `milk.ts:228-236` durationMin clamp / bilateral===false | ✅ 准确（见 A.3 路径说明） |
| 10 | `gateway/actions.js:274-307` 错误矩阵 | ✅ 准确（403 unavailable 274-284、403 disabled 285-291、422 292-301、inject_fluid 400 302-307） |
| 11 | 主文档 749 行 capabilities 表述 | ✅ 准确（`body_act` 段含"枚举以 `gateway.getCapabilities()` 为准"与 fallback 说明） |
| 12 | `index.js:573-578` wake_up reason 生产者 | ✅ 准确（submitAction 携带 `reason`） |
| 13 | `lib/fluid-injection.js:5,9-11` 白名单键集合 | ✅ 准确（第 5 行 payloadFields、9-11 行越界键判非法） |

**A.3 路径省略说明（原文如此，未改）。** 原报告大量引用使用文件名简写（如 `milk.ts`、`pituitary.ts`、`clothing.ts`、`activity.ts`）而非完整路径。这些文件在审计基准快照中**唯一存在**，简写不歧义：`milk.ts` = `organs/human-organs/mammary-glands/milk.ts`，`pituitary.ts` = `organs/human-organs/brain/pituitary.ts`，`clothing.ts` = `organs/body-inputs/clothing.ts`。其中 `milk.ts` 位于 `mammary-glands/` 而非直觉上的 `breast/` 目录，复核时需注意。

**A.4 NSFW 仓引用未复核。** `dsh-body-nsfw` 内容仓的 `response.ts`/`desire.ts` 行号引用超出主仓工作树范围，本次抽查未覆盖；原报告称已对照该仓核实。
