# 衣柜、感知与冷热反应 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让角色自由穿搭、分辨污湿，感到不同部位冷热并产生可逆肠道反应。

**Architecture:** clothing 单写单件与水账，thermoregulation 消费在穿层、生成分区代理和全身热账，colon 消费腹部冷感。角色动作按感官筛选，管理端保留客观数据。

**Tech Stack:** Node ≥ 22.18，原生 ESM / 可擦除 TS，node:test。

**Spec:** `docs/superpowers/specs/2026-12-12-wardrobe-slots-thermal-exposure-design.md`

## Global Constraints

60 秒轮初快照，io.dt 积分，单写者、JSON-safe、旧 v3 缺键可启动。工程估值标 design，参数可调，证据和文档按 AGENTS.md。真实 Gateway 隔离存档；不涉及 CLI、git 写入或 bd 操作。

## 实施记录

- [x] 单件目录、跨槽穿脱和旧冲突存档恢复，28 款模板。
- [x] 双向潮湿和污染、洗晾与水账。为兼容旧定量实验，自动汗雨传递通过 `configure_moisture` 的 `exposure:{}` 显式开启。旧式定量回放冻结原衣层的全身倍率。
- [x] 角色四项只读查询；穿衣感按动作、内外接触和含湿变化合成，默认二十模拟分钟冷却、五分钟适应。
- [x] 十二分区冷热、按个体表面积折算的串联热阻、同侧暴露记录和复温趋势。
- [x] 可调腹冷反应、真实可用腔水排出与连续排便守恒。
- [x] 工具与真实 Gateway 冷雨、洗晾、热湿、重启场景回放。隔离目录 `npm test` 1502 项通过、11 项跳过，当前工作区 1512 项通过、1 项跳过、0 失败。`npm pack --dry-run --json` 覆盖 21 个检查目标，参数字典已同步。

额外启用 72 小时场景：标准 46 部位的隔离目录已通过 4320 轮。挂载两部位选配包时，旧联合回放脚本固定预期 47 个部位，实际 48 个，启动核对失败。

下列分步清单保留最初的实施顺序与预期测试；实际边界见 `docs/gateway-and-scripts.md`。

## Review Focus

- 直接添加为 worn 的跨槽冲突也应原子拒绝。
- 逆序穿着与重启应保留方向和水量。
- 角色不能借 inspect 或 body_state 读隐藏账本。
- 湿衣和跨槽叠穿的保温差异只计一次。
- 反复排便不重复扣水；低敏感度可无反应。

---

### Task 1: 单件与占槽

**Files:** `lib/wardrobe.js`, `lib/wardrobe-templates.json`, `lib/shower.js`, `organs/body-inputs/clothing.ts`, `lib/bed-ac.js`, `test/organs.wardrobe-slots.test.mjs`, `organs/body-inputs/README.md`。按规格穿搭表全量实现，派生器可放 `lib/wardrobe-slots.js`。

**Interfaces:** `getGarmentTemplate(id)` 返回含 category/wearSlots/warmth 的模板。导出 `wornInZone(wardrobe,zone)` 为内到外实例数组，`wearConflicts(wardrobe,templateId,exceptInstanceId?)` 返回阻挡信息；`inspectWardrobeState(clothing,{includeCatalog:true})` 支持目录，tools.js 入口在第3步接。

- [ ] 测试：`assert.equal(rejected.wardrobe.swimsuit,undefined)`；女仆裙+围裙+发箍+含足连体黑丝与鞋同时穿；反序内外、同件幂等、全部入口/阻挡、同轮换装、配件水账、旧档重启。用实际 Gateway。
- [ ] `node --test test/organs.wardrobe-slots.test.mjs` 确认缺能力时失败。
- [ ] 校验模板、按槽先验证后写实例和热层、原始组合加载、七区与配件专属水位区分；旧包成员不变。披露 inspect 选项与阻挡。
- [ ] `node --test test/organs.wardrobe*.test.mjs test/organs.weather-drying-thermal.test.mjs` 全绿，记录差异、回归命令。

独立检查记录：隔离副本中目录扩至 28 款，三入口冲突和旧档组合覆盖；本阶段 `npm test` 1376 通过、11 跳过、0 失败。第二步补充两件都有吸汗能力时的顺序对照。

### Task 2: 双向水量和污染

**Files:** `organs/body-inputs/clothing.ts`, `clothing.parameters.json`（同目录）, `lib/wardrobe.js`, 新增 `lib/garment-exposure.js`, `test/organs.garment-exposure.test.mjs`, `organs/body-inputs/README.md`。

**Interfaces:** 消费 `wornInZone(wardrobe,zone)`；单件 `soil` 含 `dust`、`sebum`、`flakes`、`sweatResidue`，`odor` 为 0–1 或旧值 null；保留 zoneWaterG 来源。强度为无量纲 design。

- [ ] 测试逆序穿衣汗先内、雨先外、饱和渗透及中间层遮挡；`assert.ok(Math.abs(inputG - outputG - retainedG)<1e-9)`；洗净、晾干有渍、潮湿汗衣更有味、室内/遮蔽对照和重启。
- [ ] `node --test test/organs.garment-exposure.test.mjs` 应先失败。
- [ ] 接实际已支付汗、户外暴露雨水、灰尘和皮脂皮屑，使用逐区带方向有限通量与容量，来源守恒，避免重复接雨；清洗清污、干燥留渍，异味用污染+含湿+时间设计代理。新身体默认可演示；兼容显式 moistureConfig 既有定量回放、旧档、未定标物性。同步归一化和来源说明。
- [ ] 运行新测试和 `node --test test/organs.wardrobe*.test.mjs test/organs.*shower*.test.mjs test/organs.weather-drying-thermal.test.mjs`，核对守恒。

### Task 3: 角色看摸闻

**Files:** `tools.js`, `lib/shower.js`, `lib/bed-ac.js`, `lib/wardrobe-observation.js`, `test/dsh.wardrobe-senses.test.mjs`, `docs/gateway-and-scripts.md`，宿主只读门控及其测试按实际调用更新。

**Interfaces:** `body_act({type:'wardrobe',op:'inspect'|'look'|'touch'|'smell',instanceId?,zone?,includeCatalog?})` 同步只读；消费 `soil`、`odor`、水量与占槽。`inspectWardrobeState` 保留精确管理用途。

- [ ] 测试 `assert.doesNotMatch(JSON.stringify(roleInspect),/cleanliness|sweatG|wetDurationMin/)`，看见污渍、触摸识别湿感、闻出味道；检查目录、分区、错误、无排队无写入无泄漏，真实工具路径。
- [ ] `node --test test/dsh.wardrobe-senses.test.mjs` 观察失败。
- [ ] inspect/开柜只列可见和穿搭信息，look 可看单件，touch/smell 要选中衣物，不能隔层探知隐藏信息。body_state 只读体感。模型输入尽量短：默认 inspect 摘要，只在主动指定 includeCatalog 时给紧凑目录；主动看摸闻只输出该模态的有效线索，避免堆叠无变化描述。补 describe 发现与各宿主门控。
- [ ] 复跑并跑 `node --test test/dsh.tools.test.mjs test/organs.bed-ac.test.mjs`，核对管理读面。

### Task 3b: 每件衣物的穿着感与降噪

**Files:** `lib/wardrobe-templates.json`, `lib/wardrobe.js`, `lib/wearing-feel.js`, `organs/body-inputs/clothing.ts`, `organs/body-inputs/clothing.parameters.json`, `tools.js`, `test/organs.wearing-feel.test.mjs`, `docs/gateway-and-scripts.md`, `organs/body-inputs/README.md`。

**Interfaces:** 每款模板绑定 `wearFeel`（版型、触感、包裹/开口及接缝）；纯函数 `wearingFeel(wardrobe,intensity)` 返回逐件情境描述（instanceId、text、显著变化键）。`body_state(focus:clothing)` 查询完整穿着感；`clothing` 只发低频 context。

- [ ] 真实场景验证空档宽裙透风与摆动、直接穿长裤的接缝和贴肤差异，穿内裤/连体黑丝/泳衣后直接接触受阻，运动及湿衣、两件同款不同状态。稳定 60 分钟 `assert.equal(repeated.length,0)`；连续换装、重启、未绑定、睡眠、补算、淋浴不刷屏。
- [ ] `node --test test/organs.wearing-feel.test.mjs` 先失败。加入同一件潮湿宽松衣物静止→活动→稳定活动的对照，只有动作或刺激明显变化时重新评价提醒；稳定刺激渐适应，适应时间、感觉增益标 design，提示节流标 policy。
- [ ] 核实 Filingeri et al. 2015, J Neurophysiol 113:3462–73, doi:10.1152/jn.00141.2015 (https://pmc.ncbi.nlm.nih.gov/articles/PMC4455488/)，先查是否已有登记，再按仓规复用或登记来源与笔记。运动汗湿时宽松衣物反复贴离影响湿感，支持方向；日常自发注意与提示间隔属工程设计。实际动作采用已有 physicalActivity 和穿脱、含湿变化。
- [ ] 由单品数据、内外顺序、覆盖、实际含水和轮初 `physicalActivity.intensity` 合成。用版型/包裹/开口/接缝、柔软/粗糙、松紧/摆动/湿黏等属性形成通用触感规则，避免按款名或组合穷举。直接接触由内层决定，外层施压、通风可传递。轻微常态仅焦点查询。被动衣感只取最显著一项，一句自然中文，最多 40 个 Unicode 字符；主动衣物焦点最多两条不同体感、每条同限，强度优先，按部位去重；普通全身查询保留短穿着摘要。输出中避免数值账本、标签、推理说明、行为或情绪引导；用多件叠穿和长自定义名称的测试约束最终给模型的体感文本。穿换出现特别明显的直接接触或明显浸湿等变化才合并一条，使用模拟时钟，默认冷却 20 分钟（可调 policy），相同状态无周期重发，无补发，受绑定/抑制/睡眠门控，不惊醒。避免把潮湿来源、清洁标签和数值账本泄露给角色。同步披露与文档。
- [ ] 复跑及 `node --test test/organs.wardrobe*.test.mjs test/dsh.wardrobe*.test.mjs test/organs.*shower*.test.mjs`，确认旧读面兼容。

### Task 4: 局部冷热与全身热平衡

**Files:** `lib/wardrobe-thermal.js`, `organs/human-organs/brain/thermoregulation.ts` 及同目录 `.parameters.json`，`organs/body-inputs/clothing.parameters.json`, `tools.js`, `test/organs.regional-thermal.test.mjs`, 对应 README、来源和使用指南；可提取 `lib/regional-thermal.js`。

**Interfaces:** 消费实例、保温/水量、活动和 climate；输出 `thermoregulation.regionalThermal[zone].coldMm/heatMm` 0–100（必须有 abdomen）、`thermalExposure`、可审计热账。`body_state` 温度焦点定性读取。

- [ ] 测试 `assert.ok(exposed.abdomen.coldMm > covered.abdomen.coldMm)`；同一身体上热下冷，夹克/薄黑丝/加绒与叠穿、湿衣、零梯度、回暖滞后、热湿转凉、运动及供水、重启、缺空气带与老 v3。
- [ ] `node --test test/organs.regional-thermal.test.mjs` 先失败。
- [ ] 按规格串联热阻、分区动态感受及冷热反应分开，头面颈、手脚和七区含腹部；方向分离，风、日晒有明确适用输入时接入；新体可调 design，原层避免重复。核实并登记适用证据，保持旧参数兼容。对旧测试中已被用户替代的默认行为，保留真实 legacy 模式的回归并增加新对照。
- [ ] 复跑及 `node --test test/organs.*thermal*.test.mjs test/organs.thermoregulation*.test.mjs`，检查水热分账和原通知。

### Task 5: 腹冷个体反应与稀便排水

**Files:** `organs/human-organs/colon/colon.ts`, `colon.parameters.json` 及同目录 README/证据、`tools.js`, `test/organs.cold-bowel.test.mjs`, `docs/gateway-and-scripts.md`，按需同步水账核对工具和字段字典。

**Interfaces:** 读轮初 `thermoregulation.regionalThermal.abdomen.coldMm`；写可恢复冷刺激代理、既有 `discomfortMm/bowelUrgencyMm`、便性、排便水量与累计排出，使用真实可用肠腔水。定性体感及排便结果给角色。

- [ ] 断言 `assert.ok(sensitive.bowelUrgencyMm > resistant.bowelUrgencyMm)`，短暂手冷、复温、无水、连续 defecate、同轮回收、乳糖叠加，`assert.ok(Math.abs(waterResidualMl)<1e-9)`，真实 Gateway 从换气温到稀便及重启。
- [ ] `node --test test/organs.cold-bowel.test.mjs` 先失败。
- [ ] 写持续刺激、可调个体敏感度和复温衰减，按剩余水与内容物决定便性和排出；与吸收互斥，跨部位同轮原子，避免凭空造水或重复扣水。区分冷压、冷饮与腹部推测；登记实际借鉴来源。
- [ ] 复跑及 `node --test test/organs.*colon*.test.mjs test/organs.*water*.test.mjs`，检查旧存档、回放和真实账本。

### Task 6: 交付验收

**Files:** `test/organs.wardrobe-journey.test.mjs` 和 `docs/gateway-and-scripts.md`。消费 1–5 公开接口，产出全流程回放。

- [ ] 真实工具 + Gateway 验证一段连贯换衣、淋雨、触摸、晾洗、冷暴露、转暖/热湿转凉，断言 `assert.deepEqual(restarted, continuous)` 对关键状态成立，含时间顺序和披露。
- [ ] `node --test test/organs.wardrobe-journey.test.mjs`，有缺陷先固定反例再修。
- [ ] 验证实际发送给模型的文本：穿着提示每条≤40 字、冷却 20 模拟分钟，普通查询保持简短，衣物焦点体感≤2条。分区冷热、肠道与穿衣反馈按需呈现，不在默认查询逐件逐区展开。补齐指南、测试、公开边界及证据；`npm pack --dry-run --json` 确认发布范围、`npm test` 全绿。
