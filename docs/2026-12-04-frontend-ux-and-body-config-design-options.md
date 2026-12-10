# 虚拟身体前端直观性诊断、改版方案对比与「身体配置 / 挂载留存」边界设计

> **日期**：2026-12-04  
> **文档状态**：**设计讨论与候选方案对比稿（尚未进入 `docs/superpowers/specs/` 正式规格与代码实施；本次不修改任何前后端运行代码，也不实现配置或挂载写入接口）**  
> **事实基准**：基于当前仓库 `HEAD = fb2c572` 及工作区既有只读前端预览基线（`ui/core/*`、`ui/dsh-shell/shell.js`、`ui/standalone/*`、`gateway/view-service.js`、`tools/view-server.mjs`）、`docs/2026-12-01-frontend-architecture-survey-and-design-draft.md`、`docs/2026-12-02-state-preset-startup-hydration-audit.md`、`docs/gateway-and-scripts.md`，以及隔离环境下真实 Gateway + Headless Chrome（1440×900 与 360×800）的实测观测。

---

## 一、文档定位与现状边界

### 1.1 本文在仓库文档体系中的定位

本文承接前序两份文档，在进入下一轮正式 Spec（`docs/superpowers/specs/`）与代码改动前完成方向收敛与选项对比：

1. **衔接 `docs/2026-12-01-frontend-architecture-survey-and-design-draft.md`**：该文确立的「四层宿主无关架构（View Service → 自描述显示元数据 → 原生 Core UI → DSH/Standalone 薄壳）」已在工作区落地为**可运行只读观测 MVP**（经 `test/gateway.view.test.mjs` 与 `test/ui.frontend.test.mjs` 验证），解决了“能不能跨宿主把数据渲染出来”的问题；本文聚焦下一步核心痛点——**“虽然看得到了，但看着不够直观”**（需求 R1）。
2. **衔接 `docs/2026-12-02-state-preset-startup-hydration-audit.md`**：该文只读审计了存档 `profile` / `parameters` / `nsfw*` / `bodies.json` / `withDefaults` / `resetOnStart` 与重启注水边界；本文在此基础上把后端硬约束转译为产品与工程边界，界定**「身体配置」**与**「身体挂载调整及留存」**各自的能力范围、基础交互流程、原子落盘与控制面权限，以及近期 MVP 与后续“复杂便捷挂载调整”的分期界线（需求 R2）。

### 1.2 现状边界声明（严格区分四类口径）

为遵循 `AGENTS.md` 的事实来源规范，全文严格使用以下四类标注区分事实与设想：

| 口径标签 | 含义与约束 | 本文覆盖范围 |
|---|---|---|
| **「当前实现」** | 当前仓库代码与测试已存在并可实测的行为 | 5 Tab 只读 Core UI（`ui/core/*`）、DSH `/dsh-body` 只读 RPC（`index.js`）、`gateway/view-service.js`、`tools/view-server.mjs`、回环 HTTP（`gateway/http.js`）、单写者 v2/v3 存档与 `lib/parameters.js` 只读加载 |
| **「设计目标」** | 本次设计期望达成的交互体验、边界规则或工程指标 | 信息分层与因果直观化、双端响应式布局、只读配置元数据自省、Dry-run 挂载预检、原子写盘与受控重启生效 |
| **「尚未实现」** | 仅停留在方案对比或分期规划中的能力 | 本文提出的 3 套 UI 改版方案、字段参考基线带、Δ 变化量视图、任何配置/挂载写接口、Phase 2 节点连线与热插拔 |
| **「待用户拍板选项」** | 存在两条及以上可行路径、需用户确认后再入 Spec 的决策点 | 第五节汇总的 8 项结构性决策及推荐默认项 |

### 1.3 不可突破的系统硬约束（来自 `AGENTS.md` 与现行架构）

所有候选方案与边界设计均不得违反以下现有契约：

1. **零第三方依赖、不复制开源核心代码**：Node ≥ 22.18 ESM，`package.json` 无运行时第三方依赖；Core UI 保持原生 DOM + SVG + CSS（由 `tools/build-client.mjs` 预构建为 `lib/client.js`），不引入 React/Vue/图表库/图编辑器库。
2. **宿主无关与自描述扩展**：`ui/core/` 只能依赖抽象 `transport` 与 `hostOptions`，不得依赖 DSH 私有上下文；不得硬编码固定人体器官，必须兼容标准成人/男女/脂质预设及 `experiments/nonhuman-traits/presets.json` 等完全不含人体器官的异构脚本。
3. **禁止虚构未建模临床诊断**：全库核心运行目录（`organs/` 55 份 + `lib/` 1 份）共 **56 份** `*.parameters.json` 计 **420 条**参数中 **`validated: 0`**（`design: 374`、`policy: 20`、`prior: 19`、`unset: 6`、`fitted_dev: 1`；若计入 `experiments/nonhuman-traits/` 则是 **57 份 436 条**，其中 `design: 390`）。UI 若引入参考区间，只能标明“工程参考/静息基线”与轴界参考，绝不可暗示医疗诊断或正常人体医学标准。
4. **单写者、轮初快照、整轮原子提交**：一具身体一份 `body-state.json`（上限 2 MiB）；`active` 仅启动采样；`profile` / `parameters` / `nsfw*` 在 Worker 导入模块时经 `lib/parameters.js` 冻结为模块级常量；`createFieldRegistry()` 在加载期强校验 `transferOut`/`transferIn` 双向配对与 `inject_fluid` 配对；Standalone 默认 `attach` 模式绝不直接碰磁盘存档。

---

## 二、R1：现有界面直观性诊断（源码事实 + 实测证据）

### 2.1 当前实现盘点：前端模块与 5 个视图

**「当前实现」**的前端观测面板位于 `ui/core/`，通过两套薄壳（`ui/dsh-shell/shell.js` 预构建为 `lib/client.js` 注入 DSH 右侧栏；`ui/standalone/index.html` + `main.js` 通过 `tools/view-server.mjs` 提供独立网页）消费 `gateway/view-service.js` 提供的 10 个纯只读 RPC（`listBodies`、`resolveSession`、`getTopology`、`getSchema`、`getConfig`、`getOverview`、`getState`、`getHistory`、`getActions`、`getNotifications`）。

当前界面的信息结构如下：

- **顶部公共区（常驻，`ui/core/app.js:210-378, 1383-1390`）**：身体切换 `<select>`、`[自动刷新]`/`[立即刷新]` 按钮、运行状态/仿真时间/绑定/扩展开关徽章条、`vb-tabs`（5 个 Tab）、状态提示横幅 `vb-banner`、页脚时间戳。
- **Tab 1 — `总览 (overview)`（`ui/core/app.js:426-635`）**：① 顶部挂载面包屑条 `vb-mount-strip`；② 固定 8 张生命体征卡 `vb-vital-grid`（来自 `catalog.js:317-427` 的 `VITAL_CARD_SPECS`，含 160×34 SVG `sparkline`）；③ 主观体感列表 `vb-sensation-list`（按强度降序显示活跃 `>= 0.5 mm` 前 8 项，0–100 mm 进度条，可展开 23 项主主观体感及折叠 13 项底层调节信号）；④ 生理系统分区总览 `vb-system-grid`（8–10 张卡片，每卡拼 2 条非零字段摘要）。
- **Tab 2 — `挂载与配置 (mounting)`（`ui/core/app.js:637-931`）**：① 固定宽度 `666px` 的 4 栏 SVG 挂载拓扑图（`renderMountingTopologySvg`，`charts.js:522-846`）；② 当前身体只读配置 8 格卡片 + 可选 `thermalDefaults` 与 `parameters` 覆写表（`renderConfigSection`）；③ 系统筛选胶囊 + 为**每一具**在线身体同时展开全部 `vb-organ-chip` 芯片墙；④ 会话绑定与路由规则 4 列表格。
- **Tab 3 — `部位 (parts)`（`ui/core/app.js:933-1172`）**：系统胶囊 + 搜索框 + `[仅看近期变化]`/`[显示敏感]` 开关 + 按系统分组的 46+ 器官手风琴卡片。展开后每字段一张卡片：所有数值字段都渲染折线图、`mm` 字段渲染进度条、复杂对象折叠 `<pre>` JSON、`transferIn/Out` 仅显示计数 `"流入 N · 流出 M"`。
- **Tab 4 — `时间轴 (timeline)`（`ui/core/app.js:1174-1315`）**：① 近期动作流（状态筛选 + 最多 40 条，载荷折叠 JSON）；② 通知流（最多 40 条）；③ 状态提交日志（最近 25 条，显示提交原因与变更器官中文名顿号长串）。
- **Tab 5 — `流向 (flows)`（`ui/core/app.js:1317-1338`）**：按单位着色的 3 栏守恒边 SVG 图（`renderTransferGraph`，`charts.js:305-511`）+ 全量 5 列明细表（来源字段 / 当前值 / 目标字段 / 当前值 / 单位）。

### 2.2 双端可运行预览实测数据（1440×900 独立宽屏 vs 360×800 DSH 侧边栏）

我们在隔离临时目录启动真实双身体 Gateway（`alpha`：46 部位成人默认清单，绑定 `sess-main`，推进 `drink` 350mL + `eat` 固体餐 + `exercise` 20min 共 3 轮并留 1 条 `queued` 动作；`beta`：49 部位女性清单、休眠态）与 `tools/view-server.mjs`，使用 Headless Chrome 对全部 5 个 Tab 采样 DOM 尺寸与布局指标（测试后临时目录已清理，仓库零改动）：

- **单次 `/rpc/getOverview` 载荷**：**69,158 bytes**（46 modules、17 transfers、46 state parts、4 history、4 actions、2 bodies）。
- **元数据与中文标签覆盖率（跨清单与扩展包实测）**：
  - `organs/` 下 **0 个**模块导出了可选 `display` 或 `fields[k].display`（`grep` 验证）。
  - 对默认 46 部位（`body-modules.json`）全部 **165 个**字段实测，**31 个（18.8%）** 在 `catalog.js:141-282` 的 `BUILTIN_FIELD_LABELS`（实数 **132 项**）中缺失中文映射，前端直接裸露英文驼峰 ID（如 `stomach.emptiedCarbohydrateG`、`stomach.solidCarbohydrateG`、`stomachSensory.mechanical`、`duodenum.nutrientExposure`、`glucose.excessMassG`、`liver.storageRequestG`、`kidneyGluconeogenesis.glucoseOutputG`、`interoception.oralThirstReliefFraction`、`interoception.thirstProjectionAtSimulatedSeconds`、`brainNotify.lastSessionId`、`brainNotify.sessions`、`breastComposition.*` 等）。
  - **非默认清单与扩展包缺口更大**：`body-modules.female.json`（49 部位）缺失 **51 / 192（26.6%）**；`body-modules.male.json`（48 部位）缺失 **33 / 169（19.5%）**；`organs/presets/human-lipid/body-modules.json`（53 部位）缺失 **65 / 199（32.7%）**；`dsh-body-nsfw`（`response.ts` / `desire.ts`）缺失 **5 个**字段标签与 **4 个** `BUILTIN_ENUM_LABELS` 枚举值（`rest`、`orgasm`、`refractory`、`below_threshold`）；`experiments/nonhuman-traits` 的 `dragon` 预设亦缺失 **9 个**性状字段标签（如 `dragonWings.fatigueMm`、`fantasyThermal.baselineC` 等）。
  - **纯非人身体体征降级错位**：`collectVitalCards` 的无标准体征降级分支（`ui/core/format.js:451-471`）在纯非人预设（如 `dragon`）上因 `interoception` 排序（`order: 71 < 900`）靠前，会抓取 6 个 `interoception` 内部 `mm` 主观体感字段（与体感区重复），而非优先展示 `dragonWings.fatigueMm`、`fantasyThermal.baselineC` 等异构性状读数。
- **双端视口 DOM 实测对比**：

| 视图 Tab | 1440×900 `bodyScrollH`（屏高倍数） | 1440×900 横向溢出 | 360×800 `bodyScrollH`（屏高倍数） | 360×800 横向溢出 | 实测布局与可读性问题 |
|---|---:|---:|---:|---:|---|
| `overview`（总览） | 913px (1.27×) | 否 | **2420px (3.95×)** | 否 | **1440px**：8 张体征卡在 `minmax(175px, 1fr)` 下呈 **7+1 孤儿行**；体感条横向拉伸至 ~1350px，名称在最左、数值在最右，视觉跨屏分离。<br>**360px**：8 张卡片退化为单列竖排，占去约 **1100px**，首屏完全看不到任何主观体感，必须下拉近两屏才能知道"身体现在感觉如何"。 |
| `mounting`（挂载与配置） | 1475px (2.05×) | 否 | **3051px (5.10×)** | **是 (`576 > 293`)** | **360px**：4 栏 SVG 写死 `min-width: 560px`，第 3 栏（虚拟身体）与第 4 栏（器官系统簇）直接溢出被裁剪到横向滚动条右侧；同时页面把 `alpha` (46) 与 `beta` (49) 共 **95 个**芯片全量展开平铺，页面总高飙升至 5.1 屏。 |
| `parts`（部位） | 2523px (3.51×) | 否 | 2953px (4.82×) | 否 | 展开 `stomach` 时 14 个字段按英文名 `localeCompare` 排序：瞬时排空通量排在第 1 行，核心库存 `volumeMl`/`waterVolumeMl` 反掉到第 3 行；`lastIntakeAt = 60 s` 时间戳也渲染了折线图；字段名 `距上次进食` 在窄卡中被截断为 `距... minutesSinceEnergyIntake`。 |
| `timeline`（时间轴） | 897px (1.25×) | 否 | 1257px (2.05×) | 否 | 状态提交日志仅打印 25+ 个器官中文名拼接长串（`变更器官：胃、胃饥饿素、十二指肠…`），看不到任何字段数值的增减方向与幅度；已结算/排队中动作默认折叠 JSON，无法直接关联"做了动作 → 哪几个指标变了多少"。 |
| `flows`（流向） | 1033px (1.44×) | 否 | **1138px (1.90×)** | **是 (`476 > 293`)** | **360px**：SVG（`min-width: 460px`）与 5 列明细表双双溢出裁剪（右侧"当前值/单位"被截成 `13.6...`、`2999...`）。<br>**1440px**：17 条守恒边全挤在 3 栏中间列，贝塞尔曲线密集交叉。 |

### 2.3 "看着不够直观"的结构性根因诊断（5 条）

综合源码结构与双端实测，“看着不够直观”并非单纯配色或圆角问题，而是以下 **5 条结构性根因** 叠加所致：

1. **根因 1：信息架构直接投影后端数据结构，而非人的生理认知模型**
   - *代码证据*：`ui/core/catalog.js:317-427` 写死 8 张等权体征卡，且 `format.js:451-471` 在无标准体征器官时盲目降级抓取 `interoception` `mm` 字段而非异构性状指标；`organs/` 下 0 个模块导出 `display`，导致 `ui/core/format.js:383` 全部退化为 `order || name.localeCompare` 按英文字母排序；`format.js:311-404` 将**核心库存**（`stomach.volumeMl`）、**每轮瞬时通量**（`emptiedMl`）、**单调时间戳**（`lastIntakeAt`）、**内部防抖/去重状态**（`brainNotify.sessions`、`interoception.oralThirstReliefFraction`）和**派生组成读数**（`breastComposition.*`）全部平铺在同一层级的 `vb-field-grid` 中，外加跨清单大量字段与枚举裸露英文驼峰（默认 31/165、女性 51/192、脂质 65/199、NSFW 5 字段 + 4 枚举、`dragon` 9 字段）。
   - *用户体验后果*：呈现效果接近“数据库表/调试器倾倒”，需要人脑在 46 个器官、165 个字段里自行分辨“这是真实状态还是内部状态变量”。

2. **根因 2：缺少"基准参照 + 当前诱因 + 因果变化 Δ"三要素**
   - *代码证据*：实测 `alpha` 运动第 3 轮时心率达 `144 次/分`、饱腹感 `60.5 mm`，但 `VITAL_CARD_SPECS`（`catalog.js:349-362`）和 `renderDetailChart`（`charts.js:122-303`）均无静息基线或参考范围带；`overview` 未置顶展示正在持续生效的诱因（如 `physicalActivity.remainingExerciseMin = 18`、`sleep.sleeping = true`、正在排空的胃内容物或刚入队的待结算动作）；`timeline` 提交日志（`app.js:1301-1307`）只列器官名列表而不报字段前后差值（`+Δ / -Δ`）。
   - *用户体验后果*：用户看到一个孤立数字，无法判断“算偏高还是偏低、为什么变成这样、刚发出的动作是否已经产生效果”。

3. **根因 3：360px 侧边栏与 1440px 宽屏共用零响应式 CSS，双端各自受损**
   - *代码证据*：`ui/core/styles.js`（953 行）经检视包含 **0 条** `@media` 或 `@container` 规则；`.vb-host-dsh`（`styles.js:51-75`）仅覆写色彩别名变量。网格全靠 `repeat(auto-fill, minmax(175px/195px/220px, 1fr))`（`styles.js:496, 799, 855`）。
   - *用户体验后果*：在 DSH 侧栏（~360px，扣除内边距容器仅 ~293–336px）下，`mounting`（`576 > 293`）和 `flows`（`476 > 293`）发生实质横向裁剪，首屏被体征卡堆到 1100px；在 1440px 宽屏下，8 张卡出现 7+1 孤儿行，体感条被拉长到 1350px，宽屏横向空间未被用于分栏导航或对照。

4. **根因 4：可视化组件"形式大于语义"且缺乏异构自适应降级**
   - *代码证据*：`app.js:1111-1119` 对所有 `typeof val === 'number'` 字段无差别生成 `sparkline` SVG（导致时间戳、静态配置读数也画折线）；`charts.js:330-349` 的 `renderTransferGraph` 仅靠 `inDegree === 0` / `outDegree === 0` 粗分 3 栏，中间多跳（如 `smallIntestine → colon → bodyFluid` 与 `glucose ↔ liver ↔ muscleGlucose`）全堆在中列交错；`charts.js:567-575` 的 `renderMountingTopologySvg` 写死 4 列横向坐标（`width = 666`），没有窄屏纵向树降级模式。

5. **根因 5：每 15s 全量拉取与整页 DOM 全量重建**
   - *代码证据*：`app.js:27, 159-169, 184-205, 1340-1381` 每 15 秒请求一次 69 KB 的 `getOverview`（即便用户在看总览，也反复拉取 49 器官芯片与 120 帧历史）并调用 `bodyEl.replaceChildren()` 全量替换节点树，容易在轮询瞬间打断悬停查看数值、图表展开态或列表定位。

---

## 三、R1：界面直观化候选方案设计与对比（零依赖、双端适配）

以下提出 **3 套** 相互可比的**「尚未实现」**界面改版候选方案。三套方案均严格恪守：**零第三方依赖、纯原生 DOM/SVG + CSS Container Queries（`@container`）、`ui/core/` 宿主无关、自描述兼容 `experiments/nonhuman-traits` 异构脚本、不虚构临床诊断**。

---

### 方案 A：信息分层与自适应卡片重构（渐进增强版）

#### ① 核心信息组织与呈现方式
保留现行 5 Tab 心智骨架，但在每个视图内部重构信息层次与语义表达，将“后端字段平铺”改造为“人可读的状态层”：
1. **字段语义分层（Role Classification）**：在 `catalog.js`（以及模块可选 `display`）引入字段角色 `role: 'stock' | 'flux' | 'signal' | 'meta'`（未声明时由类型与 `unit`/`transferOut` 自动推断）。`parts` 视图内每个器官优先置顶 `stock`（核心存量，如胃容积、膀胱尿量）与 `signal`（主观读数），次级展示 `flux`（本轮速率），默认将 `meta`（如 `lastIntakeAt`、`sessions` 防抖字典）与时间戳折线图折叠进「内部与调试字段」区；**零 `sparkline` 滥用**（仅对连续变化量画曲线，时间戳/常量只给数字或相对时间如 `3 分钟前`）。补全跨清单缺失的中文字段与枚举标签（覆盖默认 31 项、`female` 51 项、`male` 33 项、`human-lipid` 65 项、`dsh-body-nsfw` 5 字段 + 4 枚举及 `dragon` 9 字段），并修正 `collectVitalCards` 非人降级逻辑（`format.js:451-471`），在无标准体征时优先提取非 `interoception` 性状指标，消除英文驼峰裸露与冗余体感重复。
2. **总览增加「当前诱因条」与「非医疗基线参照」**：在 `overview` 顶部新增紧凑的「正在发生（Active Drivers）」条（自动提取运动剩余时长、睡眠分期、正在排空的胃部或 `queued` 动作倒计时）；为 `VITAL_CARD_SPECS` 与 `renderDetailChart` 增加**工程参考基线带**（从身体 `profile` 与默认参数如 `restingHeartRatePerMin`、`setpointC` 推导，明确标注“工程静息基线”，不冒充临床阈值），卡片数值旁显示相对上一轮或基线的方向箭头与 `Δ`。
3. **时间轴 Δ 化**：`timeline` 提交日志不再只拼 25 个器官名，而是汇总当轮关键变更字段的 `旧值 → 新值 (Δ)`（按敏感度与主要器官排序，默认显示前 5 条关键 Δ，其余折叠）。
4. **图表语义升级与窄屏降级**：`charts.js` 为 `mounting` 与 `flows` 增加容器宽度感知——窄容器下 `mounting` 转为纵向 4 阶折叠树，`flows` 转为「上游 → 边标签（+X mL/轮）→ 下游」垂直流向卡，彻底消灭横向滚动条；`overview` 的 `vb-vital-grid` 改为 `4×2` 对齐（宽屏）或 `2×4` 无折线紧凑数字格（窄屏）。

#### ② 双端布局线框与适配思路（以 `vb-root` `container-type: inline-size` 驱动 `@container`）

```text
【DSH 侧边栏（~320-420px，@container < 520px）】        【独立网页宽屏（~1280-1440px，@container >= 980px）】
+--------------------------------------+                +-------------------------------------------------------------------+
| [身体: alpha v] [在线 · 0d 00:03] [↻] |                | [身体: alpha v]  [绑定: sess-main] [仿真: 0d 00:03]  [自动刷新 ↻] |
| [总览] [挂载] [部位] [时间轴] [流向]    |                | [总览] [挂载与配置] [部位] [时间轴] [流向]                          |
+--------------------------------------+                +-------------------------------------------------------------------+
| ⚡ 正在发生: 跑步中 (余18分·0.7) · 消化中|                | ⚡ 正在发生: 体力活动进行中 (剩余 18m, 强度 0.7) · 胃排空中 (280mL)  |
+--------------------------------------+                +----------------------------------+--------------------------------+
| 【当前主观感受 (3 项活跃)】            |                | 【核心体征与基线参照 (4×2 规整)】  | 【当前主观感受 & 因果动作】       |
| 气喘急促   [████████░░] 78 mm (↑+12) |                | +------++------++------++------+ | 气喘急促   [███████░] 78mm (+12)|
| 口渴感     [█████░░░░░] 48 mm (↑+6)  |                | |清醒  ||体温  ||心率  ||血糖  | | 口渴感     [█████░░░] 48mm (+6) |
| 饱腹感     [██████░░░░] 61 mm (↓-4)  |                | |~基线 ||~37.0 ||144bpm||92mg  | | 饱腹感     [██████░░] 61mm (-4) |
| [展开全部 23 项感受 v]                |                | +------++------++------++------+ | ------------------------------ |
+--------------------------------------+                | +------++------++------++------+ | 近期动作与变化 Δ:               |
| 【核心体征 (2 列紧凑数字格, 点击看图)】 |                | |血氧  ||胃容量||体液  ||环境  | | · 1m前 运动 20m -> 心率+68     |
| +----------------++----------------+ |                | +------++------++------++------+ | · 3m前 饮水 350mL -> 胃液+350  |
| | 心率    144 bpm || 体温   37.3 °C | |                +----------------------------------+--------------------------------+
| | 基线70  (↑+74)  || 基线37.0 (+0.3)| |                | 【系统分区概览 (4 列网格)】                                       |
| +----------------++----------------+ |                | [消化] [水液] [循环] [代谢] [体温] [神经] [内分泌] [生殖]          |
| (下接 6 张紧凑格 & 系统折叠条)          |                +-------------------------------------------------------------------+
+--------------------------------------+
```

*关键适配策略*：在 360px 侧栏中将「正在发生 + 主观感受」提到「核心体征（2 列无折线紧凑格）」上方或紧邻首屏，确保用户一打开侧栏不用下滑 1100px 就能看清“当前身体感觉和诱因”；在 1440px 宽屏中以 2 栏打破 7+1 孤儿行与 1350px 超宽体感条。

#### ③ 相对现行界面的具体改动点
- **`ui/core/catalog.js`**：补全全套清单与扩展包缺失中文名及枚举映射（默认 31 项 + `female` 51 项 + `male` 33 项 + `human-lipid` 65 项 + `dsh-body-nsfw` 5 字段/4 枚举 + `dragon` 9 字段）；为字段目录增加 `role`（`stock`/`flux`/`signal`/`meta`）与可选 `baselineFrom`（关联 `config.profile`/`parameters` 参数 ID）。
- **`ui/core/format.js`**：新增 `collectActiveDrivers(overview)` 提取诱因；新增 `computeFieldDeltas(history, state)` 计算相邻提交的 `Δ`；`buildPartsCatalog` 按 `stock/signal → flux → meta` 分层排序；修正 `collectVitalCards`（`:451-471`）非人降级分支，优先跳过 `interoception` `mm` 内部体感字段。
- **`ui/core/styles.js`**：在 `.vb-root` 声明 `container-type: inline-size`（宿主外层 Flex 容器需保持 `min-width: 0` 防侧栏塌缩/撑破），引入 `@container (max-width: 520px)` 与 `@container (min-width: 980px)` 两档容器规则。**关键 CSS 约束**：360px 侧栏下 `.vb-body`/`.vb-section` 扣除内边距与滚动条后内宽仅约 `285–295px`（小于 `2 × 175 + 9 = 359px`），因此窄屏 2 列卡片（如 `vb-vital-grid`）必须显式覆盖为 `grid-template-columns: repeat(2, minmax(0, 1fr))`，否则仍会退化为 `1×8` 单列。
- **`ui/core/charts.js`**：`renderMountingTopologySvg` 与 `renderTransferGraph` 增加 `compact`（垂直卡片/树）渲染分支；`renderDetailChart` 支持可选水平基线参考虚线。鉴于 `test/ui.frontend.test.mjs` 的 `MiniNode` 无真实布局引擎，宽窄分支切换应优先由纯 CSS `@container` 显隐/流式卡片或显式 `hostOptions` 宽度断点驱动，**禁止**将核心分支逻辑门控在 `ResizeObserver` 或 `clientWidth` 上。
- **`ui/core/app.js`**：局部 DOM 更新或按需复用节点（至少保留展开态与图表选择态），`parts` 不再为 `meta`/时间戳字段绘制 `sparkline`；`mounting` 芯片墙改为仅默认展开当前选中身体并按系统分组折叠。
- **可选后端只读小幅扩展（不引入写能力）**：`gateway/view-service.js` `getOverview` 可附带最近 1 轮已计算的字段 `delta` 或轻量 `configSummary` 基准参数，无需改变核心仿真引擎。

#### ④ 优缺点、异构脚本兼容性与工程取舍
- **优点**：改动面最可控、完全向后兼容现有 `view-service` 与 5 Tab 用户习惯、风险最低，能立竿见影消除 360px 横向溢出与“18.8% 英文裸露/调试倾倒感”。
- **对异构/非人脚本（`experiments/nonhuman-traits`）兼容性**：**极强**。方案不依赖固定人类解剖位置：`whale-tail.mjs`、`wings.mjs`、`scales.mjs`、`dream-reserve.mjs` 等自动归入 `custom` 系统并按 `role` 分层与 `sensations` 汇聚，无需人工维护躯体坐标映射。
- **缺点与取舍**：本质上仍是“分 Tab 指标看板”，在宽屏下缺少“把身体看作一个整体”的空间锚点，多视图之间（比如看图想追溯刚发生的动作）仍需在 Tab 间切换。

---

### 方案 B：躯体空间隐喻 + 因果驾驶舱（Body-Centric Cockpit）

#### ① 核心信息组织与呈现方式
以**“我现在整体是什么状态？哪里不舒服？为什么会这样？”**为中心，打破纯列表与纯表格习惯，构建“空间分区锚点 + 因果联动驾驶舱”：
1. **自适应躯体分区图 + 异构外挂性状槽（`ui/core/body-map.js`）**：用零依赖原生矢量 SVG 绘制简洁的中性人体分区轮廓（**头脑 / 心肺 / 胃肠消化 / 水液泌尿 / 躯干四肢肌骨 / 体表温湿 / 生殖亲密**），各分区根据该区器官的活跃体感强度与基线偏离度实时呈现热区色阶与脉动徽章。**遇到未知 `custom` 或非人器官时，匹配逻辑必须基于运行期实际 `mod.id` / `systemId`（如 `dragonWings`、`whaleTail`、`dragonTail`、`dragonScales`、`fantasyThermal`、`essenceReserve`，对应 `presets.json` 键名 `wings`/`fluke`/`balanceTail`/`scaleCover`/`thermal`/`dreamResonance`/`crimsonRation`），在人形轮廓外侧或无标准器官时退化为“异构性状挂点环/矩阵”，绝不硬编码报错或丢弃节点**。
2. **点击分区即过滤因果链（Point-and-Inspect）**：点击“胃肠消化”区，右侧/下方立即联动显示胃与十二指肠的重点存量曲线、与上下游（食管 → 胃 → 小肠 → 体液/血糖）的局部守恒流向，以及最近促发该区变化的动作（如 3 分钟前 `eat`/`drink`）。
3. **因果驾驶舱时间轴**：把 `actions`（排队中倒计时 → 已结算）与 `state-history` 的字段 `Δ` 合并为一条**因果事件流**，每条动作卡片下方直接挂出“该轮次同步发生的主要状态变化 Δ”，无需在 `timeline` 与 `parts` 间来回跳找因果。

#### ② 双端布局线框与适配思路

```text
【DSH 侧边栏（~320-420px，@container < 540px）】        【独立网页宽屏（~1280-1440px，@container >= 1040px）】
+--------------------------------------+                +------------------------------------------------------------------------+
| [身体: alpha v] [0d 00:03] [↻]        |                | [身体: alpha v] [sess-main] [0d 00:03] | [驾驶舱] [全量部位] [拓扑配置] |
| [状态驾驶舱] [全部部位] [拓扑与配置]    |                +----------------+-----------------------------------+-------------------+
+--------------------------------------+                | 【躯体空间锚点】| 【当前焦点面板：全身 / 选定分区】    | 【因果事件流】     |
| +------+ ⚡跑步中(余18m) · 心率144↑   |                |                | ⚡ 活跃诱因: 跑步(0.7, 余18m)       | [排队] drink 200mL|
| | 迷你 | 气喘 78mm · 口渴 48mm        |                |    (  头  )    |                                   |  └ 约 42s 后结算  |
| | 人形 | [点分区切详情: 全身 v]       |                |    / [心肺] \  | [心率 144bpm] [体温 37.3] [血氧98%] | ----------------- |
| | 热区 | +2 异构挂点 (展开)           |                |   |  [胃肠]  | | (含工程基线带 + 局部守恒流小图)     | [已结算 · 00:02]  |
| +------+                             |                |   |  [水液]  | |                                   | 🏃 运动 20min     |
|--------------------------------------|                |    \ [生殖] /  | 【活跃主观体感 (top 6)】             |  ├ 心率 +68 bpm   |
| 【选定区关键读数 (2 列)】              |                |    /      \    | 气喘急促 [███████░] 78mm (+12)      |  ├ 气喘 +24 mm    |
| 心率 144 bpm (↑) | 呼吸频率 28/分    |                |  (外挂性状槽)  | 口渴感   [█████░░░] 48mm (+6)       |  └ 体温 +0.2 °C   |
| 核心体温 37.3 °C | 汗液蒸发 +2.4mL   |                |  [翅膀][鳞片]  |                                   | ----------------- |
|--------------------------------------|                |                | 【该区器官详情与趋势】               | [已结算 · 00:00]  |
| 【因果动作与 Δ 流】                    |                | [重置全身视图] | 心脏 · 肺通气 · 血液循环            | 🥤 饮水 350mL     |
| ⏳ drink 200mL (约42s后结算)          |                |                | (点击曲线看明细 + 仅选核心字段)     |  └ 胃液 +350 mL   |
| ✓ 运动 20m -> 心率+68 · 气喘+24       |                |                +-----------------------------------+-------------------+
+--------------------------------------+
```

*关键适配策略*：宽屏（`>= 1040px`）采用“左躯体热区图 + 中焦点与曲线 + 右因果时间流”三栏驾驶舱，把 1440px 空间价值拉满；窄侧栏（`< 540px`）将左栏收起为一张 `80px` 宽的“迷你人形热区 + 右侧活跃摘要”紧凑横幅，下方单列展示当前选中区的读数与因果 Δ 流，全屏 Tab 也收敛至 3 个。

#### ③ 相对现行界面的具体改动点
- **新增 `ui/core/body-map.js`**：零依赖原生 SVG 躯体分区几何图形渲染器 + 外挂异构性状自适应网格（支持点击热区选中、未挂载区灰显、高活跃区变色提示）。**构建与静态资源前置要求**：由于 `tools/build-client.mjs`（`SOURCE_FILES`）将前端脚本合并进单一 `factory` IIFE 作用域且禁止模块内部保留 `import`/`export` 语法，同时 `tools/view-server.mjs`（`STATIC_ASSETS`）只分发显式登记的文件，任何新增 `ui/core/body-map.js` 都必须**同步登记**进 `SOURCE_FILES` 与 `STATIC_ASSETS`（否则 Standalone 返回 `404`）。
- **`ui/core/catalog.js` & 可选模块 `display` 约定**：为内置 **60 个**器官（`catalog.js:21-99` `BUILTIN_ORGAN_CATALOG` 实数 60 项）补充 `region` 归属（`head`/`chest`/`abdomen`/`pelvis`/`limbs_skin`/`whole_body`/`custom`）；未知或非人脚本按运行期 `mod.id` / `systemId` 默认进入外挂性状槽（若脚本 `display.region` 显式声明了挂载区，亦可挂回对应分区）。
- **`ui/core/app.js` & `charts.js`**：将现行 5 个平铺 Tab 收敛整合为 3 个视图（驾驶舱 / 全量部位与流向 / 拓扑与配置）；将动作流与状态提交 diff 合并渲染为因果卡片；窄屏/宽屏流向图按选定区域自动过滤高亮局部守恒边。
- **`ui/core/styles.js`**：引入三栏 Grid 驾驶舱布局与 `@container` 窄屏横幅折叠规则（同样遵循 `repeat(2, minmax(0, 1fr))` 与 `MiniNode` 无布局引擎兼容约束）。

#### ④ 优缺点、异构脚本兼容性与工程取舍
- **优点**：**视觉直觉最强**。用户无需理解 `duodenum`、`hypothalamusAdh`、`colon` 等专业术语，只需看热区高亮与“点哪里看哪里”，即可同时看懂身体状态、诱因和因果变化。
- **对异构/非人脚本（`experiments/nonhuman-traits`）兼容性**：**中等偏良（需显式降级分支）**。对于在标准人形基础上追加翅膀/尾巴（如混装角色）效果极佳（外挂性状槽非常自然）；但对于**完全不含任何人形器官**的纯实验身体（如 `presets.json` 中 `whale`/`dragon` 等预设在运行期仅挂载 `whaleTail` 或 `dragonWings` + `dragonTail` + `dragonScales` + `fantasyThermal` + `interoception` + `brainNotify`），若强行画人形轮廓会产生误导，因此**必须设计基于运行期 `mod.id` / `systemId` 的自动降级逻辑**：当检测到标准人体器官占比过低（例如标准分区匹配数 `< 3`）时，自动隐藏人体轮廓并切换为“通用核心脉冲环 + 异构性状模块矩阵”（同时由 `collectVitalCards` 优先抽取非 `interoception` 性状读数）。
- **缺点与取舍**：需要维护一套原生 SVG 躯体矢量与器官-空间分区映射表，设计/样式调优成本高于方案 A；在 360px 窄屏下迷你人形可点击面积偏小，必须配以下拉分区选择器作触控/键鼠兜底。

---

### 方案 C：主从分栏仪表盘 + 情境焦点流（Adaptive Master-Detail）

#### ① 核心信息组织与呈现方式
把 `dsh-body` 定位为“清晰、高速、高密度但绝不杂乱的多身体监测台”，用经典的 **Master-Detail（左树右详 / 窄屏单栈下钻）** 取代平铺手风琴与跨 Tab 跳转：
1. **3 视图收敛 + 统一左树索引**：主导航简化为 **① 实时监测（总览+诱因+因果流）**、**② 器官与流向（系统/部位主从树 + 守恒子图合并）**、**③ 身体拓扑与配置**。在宽屏「器官与流向」视图中，左侧固定窄树展示身体 → 系统 → 器官（带活跃/异常/近期变动圆点提示），右侧主画布只渲染当前选中系统或单个器官的清晰面板（核心存量、曲线、上下游入出流向卡片），彻底告别 `parts` 2523px 长滚动与 46 个折叠手风琴。
2. **情境异常优先（Exception & Change First）**：首页顶部只聚焦两件事——**“正在影响身体的事（诱因）”** 和 **“偏离基线或本轮变动最大 Top-N 指标（Change/Delta Leaderboard）”**，正常静默器官自动沉底折叠。
3. **局部按需下钻（窄屏栈式路由）**：在 360px 侧栏中不强行挤双栏，而是采用“单栈卡片列表 + 点击滑入详情页（带 `< 返回总览` 面包屑）”模式，把 46 个器官与全量配置隐藏在二级视图，保证首页严格控制在 1.5 屏内。

#### ② 双端布局线框与适配思路

```text
【DSH 侧边栏（~320-420px，单栈下钻模式）】            【独立网页宽屏（~1280-1440px，Master-Detail 双栏）】
+--------------------------------------+                +--------------------------------------------------------------------+
| [alpha v] [0d 00:03] [↻]              |                | [身体: alpha v] [sess-main] [0d 00:03]  [自动刷新 ↻]                 |
| [实时监测]  [器官与流向]  [拓扑与配置]  |                | [实时监测]  [器官与流向 (Master-Detail)]  [拓扑与配置]              |
+--------------------------------------+                +------------------+-------------------------------------------------+
| 首页 (控制 <= 1.5 屏):                |                | 【左栏 260px 导航】 | 【右栏主画布：心脏 (cardiopulmonary · heart)】    |
| ⚡ 诱因: 跑步中(余18m) · 胃消化中      |                | 🔍 搜索器官/字段.. | +-----------------------------------------------+ |
| ------------------------------------ |                | [● 全部异常/变动]  | | 核心指标 (对比静息基线)                         | |
| 【变化与高活跃 Top 4】                |                | ▾ 循环与呼吸 (●)   | |  心率: 144 bpm (+74 vs 基线70)  [~~~/\~~~ 曲线] | |
| · 心率      144 bpm (↑+68)     [详情>]|                |   ● 心脏  (↑+68)   | |  每搏输出量: 84 mL  |  心输出量: 12096 mL/min  | |
| · 气喘感     78 mm  (↑+24)     [详情>]|                |     肺通气         | +-----------------------------------------------+ |
| · 口渴感     48 mm  (↑+6)      [详情>]|                |     血液循环       | | 关联上下游输入 / 去向 (替代跨页找流向)          | |
| · 胃容量    280 mL  (↓-15)     [详情>]|                | ▾ 消化系统 (●)     | |  ← 读自: physicalActivity (0.7) · autonomic     | |
| ------------------------------------ |                |   ● 胃    (↓-15)   | |  → 供向: blood.cardiacOutputMlMin             | |
| 【动作与状态时间轴 (最近 3 条)】        |                |     十二指肠       | +-----------------------------------------------+ |
| ⏳ drink 200mL · ✓ 运动 20m           |                | ▸ 水液与泌尿       | | 内部参数与近期变动记录                          | |
+--------------------------------------+                | ▸ 能量与代谢 ...   | |  (默认折叠 meta 字段)                           | |
  └─ 点击 [详情>] 切换到下钻子视图:                      +------------------+-------------------------------------------------+
     [< 返回实时监测] 心脏 (heart)
     心率 144 bpm · 曲线 · 上下游关联...
```

#### ③ 相对现行界面的具体改动点
- **`ui/core/app.js`**：重构状态机增加轻量视图栈（`routeStack`: 列表页 / 器官详情页 / 系统流向页），把现行 5 个 Tab 合并为 3 个；`mounting` 不再平铺多身体所有芯片，改为在左侧选中身体后再展示其器官清单。
- **`ui/core/format.js`**：新增 `rankTopMovers(overview)` 计算并排序高活跃体感与偏离基线/变动最大的 Top-N 指标；为单器官详情构建局部关联边（合并原来割裂的 `parts` 与 `flows`）。
- **`ui/core/styles.js`**：新增宽屏左固定导航（260px）+ 右主画布自适应分栏规则，及窄屏面包屑下钻头部样式。
- **`ui/core/charts.js`**：支持单器官局部上下游关系微图，并在宽屏/窄屏分别渲染拓扑矩阵与垂直折叠清单。

#### ④ 优缺点、异构脚本兼容性与工程取舍
- **优点**：信息筛选与排障效率极高；宽屏零长滚动，彻底解决“器官列表过长 + 看完部位还要切去流向页找上下游”的割裂感；对多身体、多系统的扩展极友好。
- **对异构/非人脚本（`experiments/nonhuman-traits`）兼容性**：**极强**。左侧树完全由 `getSchema()` 的系统分组与模块动态生成，无论 46 个器官还是 7 个异构龙/鲸鱼性状都能同等丝滑工作。
- **缺点与取舍**：整体观感偏向“专业开发者监控台/医疗仪器控制台”，缺少人形身体的直觉温度；在 360px 窄屏下引入多层下钻后，需要仔细维护滚动记忆与返回状态栈，避免用户点几层后忘记自己在看哪一具身体。

---

### 3.4 三套候选方案多维对比表与推荐结论

| 评估维度 | 方案 A：信息分层与自适应卡片（渐进增强） | 方案 B：躯体空间隐喻 + 因果驾驶舱 | 方案 C：主从分栏仪表盘 + 情境焦点流 |
|---|---|---|---|
| **核心隐喻** | 分层读数看板（库存/通量/体感分离 + 基线参照） | 虚拟身体空间热区 + 动作因果时间流 | 运维/监测控制台（异常 Top-N + 左树右详） |
| **第一眼直观性（普通用户）** | 中高（能看懂数值高低，但仍偏列表） | **极高**（空间位置 + 热区 + 因果一目了然） | 中高（异常指标突出，但缺乏躯体具象） |
| **DSH 侧栏 (~360px) 适配度** | 高（`2×4` 紧凑格 + 垂直流向，零溢出） | 高（顶部迷你热区条 + 单列诱因因果流） | 高（1.5 屏异常首页 + 单栈下钻，最紧凑） |
| **独立宽屏 (~1440px) 利用率** | 中高（2 栏消除 7+1 孤儿与超宽条） | **极高**（三栏空间驾驶舱充分利用宽屏） | 极高（左树右详零长滚动，效率最高） |
| **异构/非人脚本泛化力** | **极强**（完全不依赖人体空间映射） | 中良（需“无标准器官时退化为性状矩阵”分支） | **极强**（纯树状动态目录） |
| **因果联动（动作→变化 Δ）** | 中（`overview` 加诱因条，`timeline` 加 Δ） | **极强**（动作卡片直接挂出引发的 Δ 与分区联动） | 强（首页变化榜 + 单器官上下游局部融合） |
| **相对现行代码改动量** | **小**（沿用 5 Tab 骨架，局部升级） | **大**（新增 SVG 躯体图 + 重组 3 视图） | **中**（收敛为 3 视图 + 路由栈 + 左树右详） |
| **可增量演进性** | **极佳**（可直接作为 B/C 的数据与响应式底座） | 中（需先具备 A 的字段分类与基线能力） | 良（需重排 Tab 结构与导航态） |

#### 推荐结论（R1）与演进路径（做 / 暂缓 / 不做）

- **推荐方案**：建议采用 **「方案 A 为底座 + 吸收方案 B 轻量躯体锚点与因果 Δ 流（即 A+B 渐进演进路线）」**，而非一次性重写推翻：
  1. **近期优先落地的底座能力（A 方案核心）**：先把跨清单缺失的中文字段与枚举标签补齐（默认 31 项、`female` 51 项、`male` 33 项、`human-lipid` 65 项、`dsh-body-nsfw` 5 字段 + 4 枚举、`dragon` 9 字段）、修正 `collectVitalCards` 纯非人降级、引入 `stock/flux/signal/meta` 字段角色分级与工程基线带、通过 CSS `@container`（窄屏显式 `repeat(2, minmax(0, 1fr))` 且不依赖 `ResizeObserver`/`clientWidth`）彻底解决 360px 下 `mounting`/`flows` 横向溢出和 1440px 7+1 孤儿行、在 `overview` 置顶「活跃诱因」并为 `timeline` 补上字段 `Δ`。这一步几乎零破坏性，就能解决 80% 的“看着像调试器、窄屏被裁断”问题。
  2. **第二步直观性跃升（引入 B 的核心灵魂 + 局部 C 的主从体验）**：在底座稳定后，引入 `ui/core/body-map.js`（同步登记 `tools/build-client.mjs` `SOURCE_FILES` 与 `tools/view-server.mjs` `STATIC_ASSETS`）轻量中性躯体分区热区（基于运行期 `mod.id`/`systemId` 自动退化为非人异构挂点矩阵）作为 `overview` 宽屏左栏 / 窄屏顶部锚点，并将 `actions` 与字段 `Δ` 合并成因果时间流；对于 `parts` 46 器官长列表，在宽屏侧采用 C 方案的左侧系统索引，避免超长手风琴。
- **R1 明确「做 / 暂缓 / 不做」**：
  - **做**：字段语义分级与全量汉化；CSS `@container` 双端响应式（Eliminate `576>293` 溢出）；工程基线参照与当前诱因置顶；时间轴显示字段前后 `Δ`；`mounting`/`flows` 窄屏垂直流降级；局部增量更新或保留 UI 展开/悬停态；为标准/混装与纯异构脚本提供显式自适应分支。
  - **暂缓**：全屏 DSH 左侧导航 `main` 多身体总览大屏（待侧栏/独立页稳定后再开新槽位）；复杂解剖器官像素级插画（先用极简几何分区 SVG 验证认知收益）。
  - **不做**：引入任何第三方图表/拓扑/UI 框架（如 ECharts/D3/Cytoscape/React）；在前端硬编码固定人体器官清单；用临床医学诊断区间代替工程基线；在渲染层对不同单位强行换算拼接。

---

## 四、R2：「身体配置」与「身体挂载调整及留存」边界设计

### 4.1 四域能力清晰边界（解决“哪里能看、哪里能改、改什么不乱”）

基于 `gateway/http.js`、`gateway/view-service.js`、`gateway/checkpoint.js`、`gateway/operations.js` 与 `lib/parameters.js` 的**「当前实现」**约束，必须将“看、控、配、挂”严格划为四个独立能力域：

| 能力域 | 现行状态 | 核心职责与允许操作 | 明确排除边界（禁止越界） |
|---|---|---|---|
| **1. 只读观测** | **当前实现**（已完整落地） | 查看健康/时钟、生命体征、主观体感、部位字段与曲线、动作/通知/状态历史、只读配置摘要、挂载拓扑与守恒流向 | 任何持久化写入；不得绕过 `body_act` 直接读取或改动生理数值来制造交互反馈 |
| **2. 会话与运行态控制** | **部分实现**（`bind`/`unbind`/动作已有；`active` 切换与受控重启**尚未实现**） | 绑定/解绑会话（`POST /bind`、`POST /unbind`）；向队列提交合法动作（`POST /actions` 或宿主 `body_act`）；切换 `active` 启停（需重启生效）；手动/受控触发目标身体 Gateway 重启 | 运行期直接篡改 `snapshot.parts` 库存；不经队列强行插值；无重启热切换 `active`（违反启动采样契约） |
| **3. 「身体配置」** | **尚未实现**（目前仅 `renderConfigSection` 只读展示） | 调整**单具已装配身体内部**的个体参数与开关，不改变器官脚本集合：<br>① `profile`（`weightKg`、`heightCm`、`bodyFatPercent` 或 `null`、`timezoneOffsetMin`、`lactating`）<br>② 稀疏 `parameters` 覆写（含 `thermalDefaults` 5 项与“恢复默认值/删键”）<br>③ 内容门控 `nsfwSexual` / `nsfwLactation`（兼容旧 `nsfw`）、`active`、`catchUpMinutes`、`scriptTimeoutMs`<br>④ `bodies.json` 中的路由与实例属性（`sessions` 匹配规则、`default`、`port`） | **不得**增删或替换器官脚本；**不得**修改仓库只读 `*.parameters.json` 源码；**不得**直接改写或按新体重追溯重算 `snapshot.parts` 旧库存（仅 `resetOnStart` 模块在重启后刷新自身派生读数） |
| **4. 「身体挂载调整及留存」** | **尚未实现**（`tools/create-body.mjs` 仅离线 CLI 建档） | 改变**有哪些身体实例**及**每具身体挂载了哪些器官脚本**，并保证跨重启状态正确迁留：<br>① 新建 / 克隆 / 注销身体实例（维护 `bodies.json` 与独立 `statePath`）<br>② 按预设模板或系统模块清单调整 `scripts` / `startupScripts` / `optionalScripts`（如切换男女/脂质预设、成对替换 `water.injection.ts` + `glucose.injection.ts`、装卸 `sexual-response` DLC）<br>③ 写入或更新 v3 `body-state.json` 的 `bodyDefinition`（同步 `moduleIds` 与 `parameterFiles` 快照）<br>④ 管理卸载后冻结在 `snapshot.parts` 的残留部位（默认保留或显式归档清理） | **Phase 1 禁止**：自由拖拽编辑 `inject: [partId, ...keys]` 映射、自动推断/补全跨单位 `transfer`、未通过 `createFieldRegistry` 预检强制写盘、运行中不断开 Worker 热插拔替换脚本 |

---

### 4.2 基础交互流程与持久化边界（Phase 1 MVP 设计目标）

由于**「当前实现」**中 `body-state.json` 在 Gateway 运行期由主进程 `store.current` 独家持有（每轮心跳或动作/绑定后原子全量覆写），且所有 `profile`、`parameters`、`nsfw*` 与器官脚本都在 `Worker` 进程启动导入时冻结为常量，**任何直接由前端/CLI 静默修改运行中 `body-state.json` 的做法都会导致竞态丢数据或旧 Worker 与磁盘分裂**。

因此，Phase 1 的两类写操作都必须遵循：**「元数据自省 → 表单/清单输入与前置校验 →（挂载专属）Dry-run 装配预演 → 自动备份与原子落盘 → 受控重启目标 Gateway 生效」**。

#### A. 「身体配置」基础交互流程（Phase 1）

1. **元数据自省与状态加载**：
   - 后端（在 `view-service` 或新增管理控制层）汇聚当前身体已装载器官对应的 `*.parameters.json` 字典元数据（`id`、`owner`、`unit`、`defaultValue`、`status`、`range`、`note`、`source`），叠加当前生效的 `profile`、稀疏 `parameters`、门控开关与 `bodies.json` 路由规则。
   - 界面端显式区分：**未覆盖（沿用模块默认值）** vs **已显式覆盖为有限值** vs **显式覆盖为 `null`**（例如 `bodyFatPercent: null` 或 4 项可空热范围回落 `thermalDefaults`，而 `thermoregulation.setpointC: null` 会导致 `getThermalProfile` 报错，表单层需提前禁用或预警）。
2. **表单编辑与分层校验**：
   - **常用配置区（直觉化）**：`profile` 体型（体重/身高/体脂/时区/泌乳预设）、`nsfwSexual`/`nsfwLactation` 开关、`active` 启停开关、常用个体参数（如静息心率、胃排空半时、提醒冷却阈值）及 `bodies.json` 的 `sessions` 绑定规则。
   - **高级稀疏参数区（折叠按器官检索）**：展示全库 400+ 项 `design`/`policy`/`prior` 参数，强制展示 `status` 徽章、`unit` 与 `range` 约束，并提供一键“删除覆写（恢复默认）”按钮。
   - **前端 + 后端双重校验**：复用 `gateway/checkpoint.js` 校验规则（`weightKg > 0`、`bodyFatPercent ∈ [0, 100] | null`、`timezoneOffsetMin ∈ [-720, 840] | null`、参数值有限数校验与 `*.parameters.json` `range` 警告）。
3. **原子持久化（不回写参数源文件、不改库存）**：
   - 协调层锁定写操作并等待/排空目标身体的在途心跳与 `activeBatch` 结算完成（**前置约束**：`gateway/simulation.js:315` 在磁盘存在 `activeBatch !== null` 时会跳过 `applyStartupScripts` / `resetOnStart`，因此重启前必须先完成 `activeBatch` 结算或归零，才能确保 `profile` 变更后 `bodyComposition`/`breastComposition` 派生读数刷新）→ 通过唯一持锁的 `store` 写入新 `profile` / `parameters` / `nsfw*` / `active`：**v2 存档**合并进顶层；**v3 存档**中 `gateway.js:94, 463` 仅以 `bodyDefinition` 为配置真源（若同时存在 `bodyDefinition`，顶层 `profile`/`parameters` 会被忽略），故只更新 `bodyDefinition.profile` 与 `bodyDefinition.parameters`，**严禁**顶层与 `bodyDefinition` 双份重复写入导致脑裂 → 调用 `store.commit()` 经临时文件 `renameSync` 原子写盘。
   - 若修改了 `sessions` / `default` / `port`，同步校验无冲突（如 `statePath` 不重复、`default` 有效、显式保留 `port`）后原子重写 `bodies.json`（写入前留 `.bak`）。
   - **严格红线**：绝不写回 `organs/**/*.parameters.json` 与 `lib/sexual-release.parameters.json`；绝不修改 `snapshot.parts`（提醒用户“体格变更将影响重启后代谢速率与组成读数，已有器官库存保持原值”）。
4. **受控重启生效**：
   - **架构前置要求（选项 4A）**：**「当前实现」**中 `index.js:175-274, 365-387` 与 `multibody.js:200` 在插件启动时一次性捕获 `readyEntries`、`byId`、`pumps`、`sessions` 与 `agent/disposed` 监听闭包。若要在不停 DSH 进程的前提下执行单一身体受控重启（或动态增删身体），必须先将 `index.js` + `multibody.js` 重构为**可变/可重绑的 `BodyRegistry` 与 `NotificationPump` 协调器**，并按严格事务锁序执行：**置 `reconfiguring` 状态（阻塞并发写入并向观测返回明确过渡态） → `await gateway.stop()` 排空在途批次与落盘 → 生成 `.bak` → 写 `body-state.json` → 写 `bodies.json` → `startGateway()` 并重绑 Facade/Pump**（若选择仅落盘待手动重启的选项 `4B`，则可免除此协调器重构）。
   - 若为 `active: true`，新 `Worker` 重新导入脚本并注入新版 `lib/parameters.js` 常量，且在 `activeBatch === null` 条件下触发 `resetOnStart` 刷新派生组成读数（保留 `boundSessionId` 与日志）。

#### B. 「身体挂载调整及留存」基础交互流程（Phase 1）

1. **克制、非图编辑器的入口形态**：
   - **入口 1 — 新建身体（或基于现有档案克隆）**：用户填写唯一 `bodyId`、选择基础预设模板（标准成人 `body-modules.json` / 女性 / 男性 / 脂质预设 / 注射预设 / 异构实验预设）及可选扩展勾选（如挂载 `sexual-response` DLC、切换 `water.injection.ts` + `glucose.injection.ts` 成对变体），填入初始 `profile` 与 `sessions` 规则 → 经 Dry-run 校验通过后生成独立 **v3 `body-state.json`** 并原子注册进 `bodies.json`，随后拉起新 Gateway。**单身体首迁多身体边界**：当前无 `bodies.json` 时 `multibody.js:205` 允许任意会话默认路由至唯一身体（`hasBodiesConfig = false`）；一旦首次新建 `bodies.json`，`hasBodiesConfig` 会立即翻转为 `true`，因此创建首份 `bodies.json` 时**必须同步迁移既有默认身体映射、现有绑定会话的 `sessions` 规则及显式 `port`**，防止已有会话路由瞬间失配。
   - **入口 2 — 已有身体挂载调整**：界面以**按生理系统分组的模块勾选清单 / 预设切换器**呈现（标明模块来源：`builtin-organ` / `nsfw-dlc` / `preset` / `custom` 以及其依赖的 `transferOut`/`transferIn` 关联器官名称）。**Phase 1 禁止自由拖拽边线或手动编写 `inject` 路径映射**。
2. **保存前 Dry-run 装配预演校验（核心安全门）**：
   - 任何挂载变更在写入磁盘前，必须由后端拉起**临时沙箱校验流程**（不触碰真实运行态）：
     1. 执行 `describe` 加载拟定 `scripts` 与 `startupScripts`，核对模块 `id` 唯一性、导出合法性、以及跨文件 `parameterFiles` 参数 ID 无冲突；
     2. 执行 `createFieldRegistry()` 验证全部 `transferOut`/`transferIn` 是否双向闭环配对、单位是否一致、`additive` 是否有 `contributors`；
     3. 执行 `inject_fluid` 配对校验（`bodyFluid.waterVolumeMl` 与 `glucose.glucoseMassG` 必须成对支持，否则拦截并提示成对替换或同步卸载）；
     4. **影响扫描与行前确认**：扫描待卸载模块是否在 `pendingActionIds` 中存在未结算动作（提示用户“重启后这些动作将被标记为 `failed/no-handler`”），并扫描 `snapshot.parts` 中将变为离线冻结的部位清单。
   - 若 Dry-run 失败（例如用户仅勾选取消 `stomach` 却保留依赖其排空的 `smallIntestine`，或只切了 `water.injection.ts` 没切 `glucose.injection.ts`），**直接阻断保存**，在 UI 明确列出缺失或冲突的同伴模块名称。
3. **自动备份 + 原子写盘 + 留存迁移语义**：
   - **写入前备份**：在修改既有 `body-state.json`（及 `bodies.json`）前，强制生成一份带时间戳的同目录只读备份（如 `body-state.json.bak.<timestamp>`），防止不可逆误配。
   - **v3 挂载快照更新与 `bodies.json` 同步**：将已通过 Dry-run 校验的 `scripts`（必须经 `saveBodyManifest` / `bodyFileReference` 规范化路径，见 `lib/body-files.js:47-53`，否则 `gateway.js:266` `restoreBodyManifest` 会抛 `Invalid saved body file reference`）、`startupScripts`、`moduleIds`、`parameterFiles`（重新采集所挂载模块的 `*.parameters.json` 快照）与唯一真源 `profile`/`parameters` 一并原子更新至 `bodyDefinition`（不写顶层重复字段）。若该身体在 `bodies.json` 中原本为 v2 且带有 `spec.manifestPath`，升级为 v3 时**必须同步清除 `spec.manifestPath = null`**，并**显式保留 `spec.port`**（防止后续增删/重排条目导致 `multibody.js:147-153` 回退端口漂移）。
   - **状态留存策略（遵循 `S05` 审计与 M55 语义）**：
     - **保留模块**：原 `snapshot.parts[id]` 中的全部历史库存、时钟与动作历史原封保留续跑；
     - **新增模块**：重启后由 `withDefaults()` 自动按 `initialState`（或建档期 `createInitialState`）补全缺失部位与字段；
     - **已卸载模块**：`snapshot.parts[removedId]` **默认冻结保留**在存档中（不删除、不推进，待将来重装同模块时即可无损续跑，符合当前 `gateway/simulation.js:285-288` `parts: { ...reconciled.snapshot.parts, ...loadedParts }` 行为）。**UX 防误导边界**：由于 `interoception` 等软读脚本仍会读取 `snapshot.parts[removedId]` 的冻结旧值，UI 在 `parts`/`overview` 需基于 `schema.modules` 与 `state.parts` 差集为冻结部位醒目标记 **`[已卸载 · 冻结历史]`**，并在卸载确认弹窗中提示“若被 `interoception` 引用，冻结值仍可能参与体感聚合”，同时在高级确认区提供可选的「确认清理已卸载部位残留数据」开关（清理前仍留 `.bak` 备份）。
4. **受控重启目标 Gateway**：
   - 按 `A.4` 所述 `BodyRegistry` 事务锁序排空 `activeBatch` 并停旧实例 → 先写 `body-state.json` 再更新 `bodies.json`（失败由 `.bak` 回滚）→ 启动新实例；`gateway.js:471-474` 核对 `bodyDefinition.moduleIds` 与实际加载一致后进入就绪。注：旧的 `logs/by-state/<stateFile>/*` 只追加、不回溯擦除，历史观测链条保持真实可追溯。

#### C. 持久化文件边界与控制面权限边界汇总

```text
+---------------------------------------------------------------------------------------------------+
| 持久化文件四分法（严格单一职责，零交叉写入）                                                         |
+---------------------------------------------------------------------------------------------------+
| 1. bodies.json              -> 多身体注册表与路由真源（id / statePath / port / manifestPath / sessions）|
| 2. body-state.json (推荐 v3)-> 单具身体状态真源 + 挂载快照(bodyDefinition) + 个体配置(profile/params)  |
| 3. *.parameters.json (56+1份)-> 仓库科学/工程默认值与单位/范围字典（绝对只读，Gateway 与 UI 永不写回）   |
| 4. logs/by-state/*          -> 状态变更、通知、翻译历史（只追加不改写，配置/挂载调整不追溯修改历史）     |
+---------------------------------------------------------------------------------------------------+

+---------------------------------------------------------------------------------------------------+
| 控制面权限边界（防双写竞争与未鉴权本地篡改）                                                         |
+---------------------------------------------------------------------------------------------------+
| [DSH 宿主端（Web / Electron）]                                                                     |
|   -> 通道：ctx.connection.rpc.handle('/dsh-body', ...)                                            |
|   -> 权限：严格校验 peer.principal.kind === 'owner'（现有 index.js:275-301 模式）                    |
|   -> 能力：拥有进程内全部 Gateway 句柄与 bodies.json 控制权，可执行「只读观测 + 配置写入 + 挂载调整/重启」|
|                                                                                                   |
| [Standalone Direct 模式（tools/view-server.mjs --start）]                                         |
|   -> 通道：同源 POST /rpc/<endpoint>（校验 loopback Host 与同源 Origin）                            |
|   -> 权限：当前无宿主本地进程独占启动，拥有所拉起 Gateway 的完整生命周期所有权                         |
|   -> 能力：可执行「只读观测 + 配置写入 + 挂载调整/重启」（建议要求显式启用参数如 --allow-edit）       |
|                                                                                                   |
| [Standalone Attach 模式（tools/view-server.mjs --url / --state 默认模式）]                         |
|   -> 通道：仅通过 createRemoteGatewayClient 对运行中 Gateway 发起 HTTP GET                          |
|   -> 权限：不持有进程所有权，不触碰磁盘文件                                                          |
|   -> 能力：**严格永久只读（禁止写入配置或改写 body-state.json）**，界面隐藏/禁用编辑入口并提示回 DSH 操作 |
+---------------------------------------------------------------------------------------------------+
```

> **现状代码风险提示（进入实现前必须修复）**：`multibody.js:164-166` 当前将 `bodies.json` 中的 `nsfw` / `nsfwSexual` / `nsfwLactation` 用 `Boolean(...)` 强制转化，导致“未配置（应回退上层默认）”与“显式设为 `false`”无法区分。若后续要在 UI 管理 `bodies.json` 的默认值，必须先修复此处的三态解析（仅当键显式存在时才覆盖默认）。

---

### 4.3 近期 MVP（Phase 1）vs 后续“复杂便捷挂载调整”（Phase 2）分期界线

为响应用户“近期先界定基础配置与基础挂载留存，**暂不做过于复杂的便捷挂载调整**”的要求，明确划定以下分期红线：

| 能力维度 | Phase 1：近期 MVP（可落地、稳健可控） | Phase 2：后续阶段（复杂便捷挂载调整，暂缓） |
|---|---|---|
| **挂载交互形态** | 预设模板选择 + 按系统分组的模块勾选清单（开关可选器官/DLC/成对变体）；**禁止编辑 `inject` 路径映射** | **可视化节点连线编辑器**：画布拖拽连接 `transferOut`/`transferIn` 端口、交互式编辑 `{ path, inject: [partId, ...keys] }` 注入映射 |
| **依赖与冲突处理** | 保存前运行 `createFieldRegistry` Dry-run 预检；报错直接列出冲突/缺失同伴模块，由用户手动勾选补齐 | **自动依赖图求解器（Auto-Solver）**：自动推导 15–19 部位硬 `transfer` 闭包并一键补齐或级联替换上下游适配器 |
| **生效机制** | 自动 `.bak` 备份 + 原子更新存档/`bodies.json` + **受控重启目标身体 Gateway**，UI 明确提示“重启应用中” | **无停机热插拔（Live Hot-swap）**：在不重启 Gateway 与不断开宿主长连接下动态替换 Worker 并平滑迁移内存批次 |
| **配置与预设管理** | 单身体表单编辑 `profile`、`nsfw*`、`active`、稀疏 `parameters`（带范围校验）、`bodies.json` 实例增删与 `sessions` 路由 | **预设库与对比工具**：独立 `body-preset.json` 导出/分享、多身体参数 Diff 对比、参数调整曲线敏感度预览 |
| **扩展脚本来源** | 仅限本地主仓及已配置链接 DLC 目录（`body-modules*.json`、`organs/**`、`experiments/**`）的受信任静态白名单 | **外部/第三方插件发现与沙箱**：浏览器端上传/浏览任意脚本路径、第三方扩展安全沙箱与第 2 层自定义 Widget 注册表 |
| **多会话与多 Agent 协同** | 维持单身体单会话独占绑定（`boundSessionId`） | 多会话并发共享、主从权限分级、跨 Agent（OpenClaw/MCP）控制面远程管理协议 |

#### R2 明确「做 / 暂缓 / 不做」结论

- **做（Phase 1 MVP 边界）**：在 DSH owner RPC 与 `direct` 模式引入「只读参数元信息自省」+「受控配置编辑（`profile`/`parameters`/`nsfw*`/`active`/`sessions`）」+「基于预设和分组清单的基础挂载调整 + Dry-run 校验 + `.bak` 备份 + v3 原子留存 + 受控重启生效」。
- **暂缓（Phase 2 边界）**：可视化节点拖拽连线图、依赖自动求解器、无停机 Worker 热插拔、独立 `body-preset.json` 体系、第三方脚本浏览/沙箱、Standalone `attach` 远程写入。
- **不做**：前端/管理接口直接裸写运行中的 `body-state.json`；写回修改 `organs/**/*.parameters.json`；未经 `createFieldRegistry` 校验强行挂载断链器官；按新 `profile` 静默篡改历史状态或擦除 `logs/by-state/*`；无鉴权向回环 HTTP `127.0.0.1` 开放修改配置/脚本清单的写接口。

---

## 五、待用户拍板选项与推荐结论汇总

在将本文转为正式 Spec（`docs/superpowers/specs/`）并动工前，请用户对以下 **8 项「待用户拍板选项」** 拍板确认：

### 5.1 UI 直观化方向与交互演进（R1）

1. **UI 改版候选方案选择**
   - **选项 1A（仅方案 A）**：保留 5 Tab 结构，做字段分级、汉化、基线参照、诱因置顶与 `@container` 响应式，改动最小、风险最低。
   - **选项 1B（仅方案 B）**：直接重构为 3 Tab 躯体空间隐喻驾驶舱（人形分区图 + 外挂异构槽 + 因果时间流），直觉最强但一次性改动最大。
   - **选项 1C（仅方案 C）**：Master-Detail 左树右详 + 异常 Top-N + 窄屏下钻，信息效率最高但偏控制台工具感。
   - **★ 团队推荐（选项 1D：A 底座 + B 灵魂分步演进）**：第一阶段先落 **方案 A**（解决 360px 横向溢出与窄屏 `repeat(2, minmax(0, 1fr))`、补齐跨清单字段及枚举中文名、修正 `collectVitalCards` 非人降级、实现字段分层/基线参照/诱因条/`Δ` 变化量，直接消除 80% 阻塞痛点）；第二阶段在底座上叠加 **方案 B** 的轻量中性躯体热区锚点（基于运行期 `mod.id`/`systemId` 自动退化为性状矩阵，并同步登记 `SOURCE_FILES` 与 `STATIC_ASSETS`）与因果时间轴融合，宽屏部位浏览辅以 C 的左树导航。

2. **前端数据拉取与 DOM 刷新策略**
   - **选项 2A**：保留 15s 全量 `getOverview` 轮询，仅优化局部 DOM diff 保留展开与悬停状态。
   - **★ 团队推荐（选项 2B：按需拉取 + 局部增量更新）**：`overview` 轮询拉取轻量化摘要（**必须保留近期体征历史序列或采用 `commitSeq` / `etag` 短路返回 `304/notModified`**，确保 `format.js:114` `buildHistoryTimeline` 驱动 `renderDetailChart` 时曲线不断裂），切入 `parts`/`flows`/`mounting` 时再按需拉取全量模块与拓扑，显著降低 69 KB 高频重渲染开销并彻底避免打断交互。

### 5.2 配置、挂载留存与控制面边界（R2）

3. **写入控制面的开放范围（DSH vs Standalone）**
   - **★ 团队推荐（选项 3A）**：配置与挂载写入仅开放给 **DSH 宿主内（owner-only `/dsh-body` RPC）** 与 **Standalone `direct` 直启模式（显式启用本地管理权）**；Standalone `attach` 模式**永久保持只读防双写**，不触碰运行中存档或脚本。
   - **选项 3B**：改造单体 Gateway HTTP（`gateway/http.js`），新增本地 Token 鉴权与配置/挂载写接口，使 Standalone `attach` 也能远程修改运行中身体。

4. **配置或挂载保存后的生效机制**
   - **★ 团队推荐（选项 4A：后端自动受控重启）**：保存 Dry-run 校验通过并自动生成 `.bak` 备份、原子写入存档/`bodies.json` 后，由后端协调层**自动对目标单一身体执行「停旧 Gateway → 启动新 Gateway」**（保持 `boundSessionId` 与无冲突库存，期间 UI 显示“重启应用中”过渡态）。**前置工程门槛**：须重构 `index.js:175-274, 365-387` 与 `multibody.js:200` 现有启动期只读闭包为可变 `BodyRegistry` + `NotificationPump` 协调器，并严格执行「`reconfiguring` 锁 → 排空 `activeBatch` / `stop()` → `.bak` → 写盘 → `startGateway()`」事务顺序。
   - **选项 4B（仅落盘 + 提示手动重启）**：写盘后标记 `pendingRestart: true`，等待用户手动重启 DSH 插件或进程才生效（可**免除** `index.js`/`multibody.js` 运行期协调器重构，但配置完立刻看不到变化容易产生“没生效”的困惑）。

5. **身体存档格式收敛策略（v2 vs v3）**
   - **★ 团队推荐（选项 5A：写操作统一收敛至 v3）**：通过 UI 新建的身体或执行过挂载调整的身体，统一写为 **v3 `body-state.json`**（在 `bodyDefinition` 中唯一保存 `profile`/`parameters` 及经 `bodyFileReference` 规范化的 `scripts`、`moduleIds`、`parameterFiles` 快照，不写顶层重复键；升级既有 v2 身体时同步清除 `bodies.json` 中的 `spec.manifestPath` 并保留显式 `port`），彻底消除外部清单路径漂移；既有未调整的 v2 身体继续兼容运行。
   - **选项 5B（维持 v2 + 外置自定义清单）**：在配置目录下自动生成/维护额外的自定义 `manifest-*.json`，存档保留 v2。

6. **卸载器官模块后的残留状态处理**
   - **★ 团队推荐（选项 6A：默认冻结保留，对齐 M55/S05）**：卸载模块后，默认**保留并冻结** `snapshot.parts[removedId]` 中的最后一次提交值（防误删丢档，重装该器官即可续跑，符合 `gateway/simulation.js:285-288`），但在 UI 对冻结部位显式标记 **`[已卸载 · 冻结历史]`** 并在卸载确认提示 `interoception` 软读幽灵体感风险，同时在高级操作区提供显式「清理已卸载残留部位（清理前仍存 `.bak`）」开关。
   - **选项 6B（默认移除）**：确认卸载时直接从 `snapshot.parts` 中清除该部位数据。

7. **稀疏参数（`parameters`）在 UI 的暴露粒度**
   - **★ 团队推荐（选项 7A：分层暴露）**：将体格 `profile`、`nsfw*`、`active`、`thermalDefaults` 及少量高频感知/节律/提醒参数置顶直改；其余 400+ 项 `design`/`policy`/`prior` 参数折叠在「高级参数覆写（按器官检索）」中，强制标明 `status` 与 `range`。
   - **选项 7B（全量平铺）**：将全部 56 份 `*.parameters.json` 所有参数一次性平铺展示。

8. **多身体配置复用方案（接续 `docs/2026-12-02-state-preset-startup-hydration-audit.md` 第五节）**
   - **★ 团队推荐（选项 8A：先扩充 `bodies.json`，暂缓独立 `body-preset.json`）**：近期若需多具身体复用同一套 `profile`/`parameters`/`nsfw*` 默认值，优先内联扩充 `bodies.json` 条目（并先行修复 `multibody.js:164` `Boolean` 强转导致未配置与 `false` 混淆的问题），暂不引入新的文件层与三级合并校验器。
   - **选项 8B（近期引入 `body-preset.json`）**：现在即新建独立预设文件层并实现「存档 > 预设 > 模块默认」三级合并。

---

### 5.3 进入正式 Spec 前的前置检查清单

一旦用户确认上述 8 项决策，进入 `docs/superpowers/specs/` 编制正式实施规格前需核对：
- [ ] **文档与代码范围确认**：本文仅为设计对比稿，当前仓库前后端运行代码及 `test/` 未作任何修改，既有预览基线完整保留，`npm test` 保持通过。
- [ ] 若采纳推荐项 `1D` + `2B` + `3A` + `4A` + `5A` + `6A` + `7A` + `8A`，需按以下依赖顺序拆出实施 Spec 并纳入对应的前置硬约束：
  1. **Spec 1（前端可读性与双端适配）**：补齐跨清单（默认/`female`/`male`/`human-lipid`/`dsh-body-nsfw`/`dragon`）字段与枚举中文映射、修正 `collectVitalCards` 非人降级（`format.js:451-471`）、补充 `role`/`baseline` 元数据与 `region`（遍历 `BUILTIN_ORGAN_CATALOG` 全部 60 项）及运行期 `mod.id` 异构退化、`styles.js` `@container` 规则（窄屏显式 `repeat(2, minmax(0, 1fr))`、不依赖 `ResizeObserver`/`clientWidth` 以兼容 `MiniNode`）、`charts.js` 窄屏降级、`format.js` 诱因与 `Δ` 提取、`2B` 轻量化 `overview` 保留近期体征历史或 `commitSeq`/`etag` 短路，以及新增模块（如 `body-map.js`）同步登记 `tools/build-client.mjs` (`SOURCE_FILES`) 与 `tools/view-server.mjs` (`STATIC_ASSETS`)；
  2. **Spec 2（配置自省与受控写入 + 基础挂载留存）**：修复 `multibody.js:164-166` 三态布尔解析、实现参数元信息只读汇总、Dry-run `createFieldRegistry` 校验端点、`.bak` + 原子写盘（v3 仅写 `bodyDefinition` 单真源、经 `bodyFileReference` 规范化 `scripts`、清 `manifestPath` 并保 `port`、首次建 `bodies.json` 时迁移会话与默认映射）、排空 `activeBatch` 以保障 `resetOnStart`（`gateway/simulation.js:315`）、将 `index.js:175-274, 365-387` + `multibody.js:200` 重构为带 `reconfiguring` 锁的可变 `BodyRegistry` & `NotificationPump` 协调器（若选 4A），以及 `ui/core` 配置/挂载表单与 `[已卸载 · 冻结历史]` 标记提醒（仅对 DSH owner RPC 与 `direct` 开放）。
