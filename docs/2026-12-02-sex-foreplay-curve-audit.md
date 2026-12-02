# 性刺激唤醒曲线与前戏低强度审计

日期：2026-12-02
类型：只读审计（M59）。不改产品代码；本文只记录现状、数值证据与取舍建议。
审计对象：`dsh-body-nsfw/organs/human-organs/sexual-response/response.ts`、`response.parameters.json`、`lib/sexual-release.js`、`lib/sexual-release.parameters.json` 与相关测试。

**证据等级：** 全部为 `design`（无人体数据、无独立验证）。下列数字来自当前 HEAD 的脚本本身，不是生理测量。曲线复刻脚本与真实 `heartbeat` 对拍逐轮差值为 0；候选参数在 `/tmp` 的宿主+包副本上跑真实测试，仓库文件未改动。

## 1. 当前实现的曲线

`response.ts:232-246`：

```text
stimulusTargetFraction = (floorWeight + (1 − floorWeight) × intensity)
                       × ((1 + halfSat) × intensity / (intensity + halfSat))
target = clamp(100 × stimulusTargetFraction × hormoneFactor, 0, 100)   // 仅 active && !refractory && !released
riseHalfTime = arousalHalfTimeMin / max(0.5, riseSpeedFactor × (0.95 + 0.05 × intensity))
arousal = target + (prev − target) × 2^(−dtMin/halfTime)
```

默认 `stimulusFloorWeight = 0.77`、`stimulusHalfSaturation = 0.022`、`arousalHalfTimeMin = 5`、`resolutionHalfTimeMin = 15`；`hormoneFactor` 男性 `0.5 + 0.5 × testosteroneRelative`、女性 `clamp(1 + 0.12(E2−140)/800 − 0.08·P4/42, 0.9, 1.15)`、中性 `1`。

**关键结构：两个乘子并联，低强度时饱和项只削掉尾部，平台高度几乎由 `floorWeight` 单独决定。** `intensity 0.35` 时饱和项已是 `0.962`，`0.2` 以上它都 `> 0.92`；只有 `0.13` 以下平台才由饱和项线性拉低。换言之 `halfSaturation` 只塑造 `intensity ≲ 0.1` 的脚尖，`floorWeight` 决定整条曲线高度。

### 中性个体（`hormoneFactor = 1`，60 s/轮，从 0 起）

| intensity | 稳态目标 mm | 第 1 轮 mm | 到 70 mm | 到 75 mm | 到 95 mm |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0.02 | 37.7 | 4.66 | — | — | — |
| 0.05 | 55.5 | 6.86 | — | — | — |
| 0.10 | 66.4 | 8.24 | — | — | — |
| 0.13 | 69.9 | ~8.7 | —（差 0.08 mm） | — | — |
| 0.15 | 71.7 | 8.91 | 29 min | — | — |
| 0.20 | 75.1 | 9.36 | 21 min | 48 min | — |
| 0.25 | 77.7 | 9.71 | 18 min | 26 min | — |
| 0.35 | 81.8 | 10.26 | 15 min | 19 min | — |
| 0.50 | 86.6 | 10.95 | 13 min | 15 min | — |
| 0.65 | 90.9 | 11.57 | 11 min | 13 min | — |
| 0.80 | 94.9 | 12.17 | 10 min | 12 min | 从不（差 0.11 mm） |
| 1.00 | 100.0 | 12.94 | 9 min | 10 min | 22 min |

结论：

1. **`intensity ≥ 0.131` 的稳态目标才刚过 70 mm（`t(0.131) ≈ 70.02`，渐近；按该点的 5.23 min 上升半时，从 0 起要约 64 轮才越过）；`≥ 0.198` 就 ≥ 75 mm。** `t(0.13) = 69.92`，中性身体永远到不了 70。README / `gateway-and-scripts.md` 写的「0.25–0.40 可越 70、0.05–0.10 不越阈」字面成立，但漏掉了 0.15–0.25 已经越阈，而 0.2 的平台正好是 75.1 mm。
2. **动态范围被压扁。** 以 0.35 的平台为基准，0.4 / 0.5 / 0.8 的累计差只有 1.7 / 4.9 / 13.1 mm；`0.25` 与 `0.40` 之间也只差 5.8 mm（77.7 / 83.5）。`intensity 0.10–1` 整段只有 66.4→100 共 33.6 mm 可用跨度（`0.05–1` 为 55.5→100，44.5 mm），而 0.10 以下剩下的那截是 `halfSaturation` 造的脚尖，不是可用的「温和」区间。用 `intensity` 表达「温和/中等/剧烈」几乎没有区分度。
3. **`intensity` 对上升速度几乎无影响。** `stimulusSpeedFactor = 0.95 + 0.05i` 只把上升半时从 5.26 min 压到 5.00 min；「轻柔」与「剧烈」的差别几乎全落在平台高度上，而平台高度又近乎恒定。
4. 「一上来 75 mm」不是第 1 轮就跳到 75：第 1 轮 0.2 / 0.35 分别只有 9.4 / 10.3 mm。真正的问题是**稳态平台 75–82 mm，20 分钟量级的前戏会停在 75 mm 上下**，这刚好跨过 `body_state` 的 75 mm「临近顶点」文案档（`tools.js:784-788`）与 `interoception` / `uterus` 的下游读数带。

### 激素调制把门槛继续往下推

用真实 `ovaries` 周期跑 30 天（默认 `startCycleDay = 5`，60 s/轮）：`factor` 实际范围 `0.9808–1.1181`（E2 128.5–939.3 pmol/L，P4 0.32–42.45 nmol/L）；峰值 1.1181 出现在 cycleDay ≈ 15.77（E2 939.3、P4 0.95），最低 0.9808 在 cycleDay ≈ 20.21（E2 403.5、P4 30.85）。参数 `range` 允许的绝对值下限是 `0.9`。男性 `testosteroneRelative` 在 `0.90645–1.09355` 间振荡（`testes` 默认 `circadianAmplitude = 0.1`、`peakHour = 8`，跑 10 天取末 24 h），换算成 `factor` 为 `0.95323–1.04677`；两者的均值都是 `1.000000`，均值下男性阈值与中性列相同。由此得到**实测能越过阈值的 `intensity`**：

| 目标 | 中性 | 男性晨峰 1.04677 | 女性峰值 1.1181 | 女性低谷 0.9808 | `range` 下限 0.9 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 70 mm | 0.131 | 0.104 | 0.0775 | 0.147 | 0.252 |
| 75 mm | 0.198 | 0.150 | 0.106 | 0.225 | 0.395 |
| 95 mm | 0.805 | 0.645 | 0.464 | 0.877 | 不可达 |

表中是**实测能越过阈值的取值**，不是解析稳态根：解析根向下取整后平台往往只差千分之几到百分之几毫米而永远停在阈值下方（中性 95 mm 的根是 `0.80425`，`t(0.804) = 94.9935`、`t(0.8041) = 94.9961`），所以中性、男性、女性低谷与 `range` 下限各列取能实测越阈的上一档（如 `0.805`，第 62 轮越过、63 轮释放）。女性峰值列取 4 位小数（沿用 review r1）：均经真实 `heartbeat` 验证可越阈，第 44 / 42 / 34 轮；单按 factor `1.118081` 解稳态会得到 `0.0770 / 0.1048 / 0.4454`，后两者平台是 74.997 与 94.9997，差千分之几毫米永远越不过。留余量后的实测对照：`0.08 / 0.09 / 0.10` 于第 32 / 23 / 20 轮越过 70，`0.11` 于第 32 轮越过 75，`0.446` 于第 56 轮越过 95；`0.0765` 停在 69.9 永不越 70。同样是 `intensity 0.1`，女性峰值的上升半时是 4.68 min，中性是 5.24 min。

即排卵窗口下 `intensity ≈ 0.10` 约 20 轮（20 min）到 70 mm，`≈ 0.11` 约 31–32 轮到 75 mm；`0.08` 到 70 要约 32 轮。黄体期则要 `0.15–0.22`。同一个「温和」动作在周期两端差约 2 倍，这本身是设计意图（周期增益），但与已经很低的低端门槛叠加，使得「低强度前戏」在排卵周几乎不存在。

## 2. 与 70 / 95、不应期、reward.satiety 的交互

**70 mm（主动 `orgasm` 的轮初门槛）**：`lib/sexual-release.js:89-93` 要求轮初 `arousalMm ≥ 70` 且不处于不应期。按上表，中性身体要持续 `≈0.146` 及以上才能把释放压进 30 min 窗口（`0.15` 约 29 轮，`0.146` 第 30 轮，`0.145` 要 31 轮）；`0.131` 虽然终会过 70，但要 64 轮才越过，只算渐近可达。排卵周门槛降到渐近 `0.077`，留余量时 `0.08 / 0.09 / 0.10` 分别在 32 / 23 / 20 轮越过 70。中性 `0.05–0.10` 永远到不了 70（平台 55.5–66.4），符合「微弱试探不越阈」的原意；但排卵周 `0.08` 就已经能越 70（平台 70.65），「微弱」的下限随周期一起下沉。

**95 mm（无动作强制释放）**：`0.80` 的平台是 `94.889`，**差 0.11 mm**。中性身体永不自动释放，但任何 `hormoneFactor > 1.0012`（男性晨峰、女性排卵周、或 `testosteroneRelative` 略高）都会把它翻过 95。实测（真实 `response.ts` + 真实 `ovaries`，60 s/轮，排卵周峰值激素）：`intensity 0.8` 持续 90 min，强制释放于第 `21,30,39,48,57,66,75,84` 分钟，约每 9 min 一次；`intensity 0.5` 为 `28,42,56,70,84`（间隔 14 轮：释放当轮与 2 min 不应期把唤醒从 95.23 压到 90.93 / 86.82，再按该强度 4.59 min 的上升半时回升）。这是一条很脆的边界：参数、激素或种子值的极小变化都会把「0.8 持续刺激」从「永不自动高潮」变成「按不应期节律自动高潮」。

**不应期的反馈：**
- 男/中性：基础 20 min，`prolactin > 14 ng/mL` 时 `+0.5 × (PRL−14)`，最多 +15 min（`lib/sexual-release.js:54-62`）。
- 女性：仅 2 min 防连跳停顿；`continueStimulation` 或持续 `sex` 可连续高潮（设计如此）。
- 释放当轮 `target = 0`（`!released` 条件），唤醒按 15 min 半时回落；**只有存在 `orgasm` 动作时才会把 `remainingSexMin / sexIntensity` 清零**（`response.ts:185-198`）。强制释放没有动作，所以持续刺激仍在，女性 2 min 停顿后目标重新回来的个体，会按「回落—再升—再强制释放」节律反复释放。

**reward.satiety**：每次释放（不论主动/强制）令 `satietyMm = max(prev, 78)`、`hedonicMm = max(prev, 83)`，satiety 半时 40 min（`brain/reward.ts:191-199`）。下游：
- `interoception.libidoMm` 扣 `0.45 × satiety`（`interoception.ts:841-846`）；
- `reward.wantingMm` 扣 `0.55 × satiety`（`reward.ts:201-212`）。

所以「温和前戏 20 min 就来一次高潮」会把饱足压在 78 左右约 1–2 h，期间性欲与趋近动机同时被压。若前戏的产品意图是「慢慢积累」，当前曲线是反向的：越早越容易释放，释放又把后续欲望压掉。

**PRL / 睾酮自限环**：每次释放 `pituitary` 目标 `+14 ng/mL`（半时 34.6 min）；`>14` 延长男性不应期；`>25` 经 `testes.prolactinSuppressionGain = 0.006/(ng/mL)` 压低睾酮。实测男性 `intensity 0.85` 首次释放 39 min、第二次 98 min（间隔远大于 20 min，是 PRL 在拉长）。方向合理，但也意味着短窗口内的高频释放只在前一两次成立。

**其他消费者（只读，不改）：** `interoception.sexualArousalMm` 直通 `arousalMm`；`uterus.pelvicCongestionMm = 0.85 × arousalMm`（4 min 半时），75 mm 唤醒对应 63.75 mm，跨过 `body_state` 的 55 mm 盆腔充盈文案；`interoception.sleepiness` 扣 `0.25 × sexualArousalMm`。曲线一改，体感、盆腔与困倦读数会同步移动。

## 3. 调曲线 vs 给 `sex` 加 `mode` 字段

### 3.1 纯参数回拉的空间很小（有数学下界）

主仓 `test/organs.physiology-calibration.test.mjs` 实际钉住了曲线的两端：

- Calibration 1：`intensity 0.35` 从 0 起第 16 轮必须 `> 70` → 稳态目标 `t(0.35) ≥ 70 / (1 − 2^(−16/5.17)) = 79.3`。
- Calibration 3：`intensity 0.8` 第 10 轮必须 `> 70` → `t(0.8) ≥ 93.8`。

在这两条约束下遍历 `(floorWeight, halfSaturation)`（步长 0.001），`t(0.2)` 的**全局最小值为 64.1**（`floorWeight ≈ 0.998`、`halfSaturation ≈ 0.162`）。放宽到 Cal1 24 轮 + Cal3 12 轮，`t(0.2)` 最低也只到 55.6——那时 `floorWeight ≈ 1.0`，曲线退化成「平台只由饱和项决定」，`intensity` 低端几乎全被压死，`0.25–0.40 温和`这个语义带也随之消失。

也就是说：**「温和 0.35 十几分钟能到高潮」与「0.2 停在 70 以下」这两个要求，在两参数曲线族里近乎互斥。** 0.8 平台「差 0.11 mm」也说明当前参数是贴着测试边界拟合的。

候选参数（`floorWeight / halfSaturation`）实测（在 `/tmp` 宿主+包副本上跑 `organs.physiology-calibration`、`organs.steady-state-24h`、`organs.male-reproductive-gateway`、`organs.nsfw-dlc-gateway`）：

| 方案 | 参数 | `t(0.2)` | `t(0.35)` | `t(0.8)` | Cal1 | Cal3 |
| --- | --- | ---: | ---: | ---: | :--: | :--: |
| 现状 | 0.77 / 0.022 | 75.1 | 81.8 | 94.9 | ✔ | ✔ |
| A | 0.5 / 0.15 | 39.4 | 54.3 | 87.2 | ✖ | ✖ |
| B | 0.45 / 0.20 | 33.6 | 49.1 | 85.4 | ✖ | ✖ |
| C | 0.6 / 0.10 | 49.9 | 63.3 | 90.0 | ✖ | ✖ |
| D | 0.92 / 0.10 | 68.6 | 81.1 | 96.2 | ✔ | ✔ |
| E | 0.998 / 0.162 | 64.1 | 79.3 | 96.6 | ✖（贴边失败） | ✔ |

A–C 因为 0.35 上不到 79.3、0.8 上不到 93.8 而失败。D 能过，但低端只从 75 降到 69（0.1 从 66 降到 51，0.15 从 72 降到 62），且 `t(0.8) = 96.2` 反而更靠近 95，强制释放边界更脆——实测 D 下 `intensity 0.8` 持续刺激于第 33、82 分钟两次自动释放，现状则从不释放。E 在 Cal1 上只差约 0.1 mm 就红，说明下界附近没有余量。

### 3.2 给 `sex` 加 `mode` 字段（不新增动作）

把「阶段」从 `intensity` 里拿出来，例如 `{ type: "sex", mode: "foreplay" | "intercourse", intensity, durationMin }`，两种模式各走一张曲线（前戏上限 60–65、上升更慢；插入用现有曲线）。

- **优点：** 语义正确——`intensity` 继续是「局部/感官刺激强度」，`mode` 才是阶段；前戏可以「轻柔且慢」，插入可以「同样强度但快」；能把强制释放的 95 上限按模式分别设定。这是唯一在**语义上显式**分离阶段、又能同时满足 Cal1（插入 0.35 仍可越阈）与「前戏不越过 75」的方案；§3.3 的 knee 也能同时满足这两条，但分段是隐式的（0.35 以下是数值巧合，不是可读的阶段字段）。
- **代价（跨文件）：** `action-translator.js`（校验、`buildTranslatorToolSchema`、`buildTranslatorSystemPrompt`、`QUANTITATIVE_OVERRIDE_KEYS`）、`tools.js`（`body_act` schema/描述）、`response.ts`（新状态字段 + 分支 + 文档）、包仓 `organs.sexual-response.test.mjs` 的 `fields` / `initialState` 固定断言与 `organs.sexual-response-gateway.test.mjs` 的 `sexualInitial` 深比较（必改，见 §4）、`test/dsh.action-translator.test.mjs`（`items.additionalProperties: false`，不扩 schema 会拒收 `mode`）、主仓 `test/organs.nsfw-dlc-gateway.test.mjs` 的 `sexualInitial` 常量（为保持契约形状而同步，不是测试门禁）、README 与 `docs/gateway-and-scripts.md`。
- **与 M59 scope 的冲突：** `action-translator.js` 属 M57、`tools.js` 属 M58，均不在本 mission 文件范围内。要在本 mission 落地 mode 字段会越界改别人的文件；应另起 mission（并在 M57 / M58 合流后做，否则冲突）。

### 3.3 不改 schema 的折中：让 `floorWeight` 随强度「爬坡」

保持两个参数与动作契约不变，只改一行：

```text
effectiveFloorWeight = floorWeight × min(1, intensity / knee)      // knee 例如 0.35
```

`knee = 0.35` 时（其余参数不动）：`0.05→11.0`、`0.1→25.0`、`0.15→38.4`、`0.2→50.8`、`0.25→62.2`、`0.3→72.6`、`0.35→81.8`（与现状一致）、`0.4→83.5`、`0.5→86.6`、`0.8→94.9`、`1→100`。

- 低端第一次有了真正的动态范围（0.1 与 0.35 差 57 mm，现状只差 15 mm）；
- `0.35` 及以上**逐值不变**，Calibration 1/3、`steady-state-24h` 的男性连续 `sex`、`organs.male-reproductive-gateway`、`organs.nsfw-dlc-gateway` 全绿（在 `/tmp` 副本上实测 23/23）；
- 代价：曲线在 `intensity = 0.35` 处有一个斜率折点（C0 连续、C1 不连续）；「0.35 以下算前戏」是一个**隐式阶段开关**，只是没有写成字段。语义上并不比 mode 更干净，只是改动小。
- 同样受 `tools.js` / prompt 锚点影响：若 LLM 仍把「轻柔抚摸」翻译成 0.35，低端改善不会被触发（见 §6）。

## 4. 哪些测试会变

**本 mission 范围内：**

- `test/organs.male-reproductive-gateway.test.mjs:131-132`：`baselineTarget = arousalMm / (1 − 2^(−1/5))`，断言 `intensity 1` 的目标恒为 100。任何 (floor, half) 都满足 `t(1) = 100`，纯参数回拉与 §3.3 的爬坡都不变。会改变 `t(1)` 的只有**显式封顶**（把 `t(1)` 压到 100 以下）；knee 无论大小都不改变 `t(1)`——`intensity = 1` 时 `effFloor + (1 − effFloor) × 1 = 1`，饱和项也是 1，与 effFloor / knee 无关（`knee = 0.35 / 1 / 2 / 10` 实算 `t(1)` 都是 100），主仓测试不红。改上升半时会让这份硬编码 5 min 的断言红，但那是半时不是 `t(1)`。
- `test/organs.nsfw-dlc-gateway.test.mjs`：用最小 fixture，不读真实曲线，纯曲线回拉不受影响。文件里的 `sexualInitial`（第 65-74 行）是**未被引用的常量**，`installing the pack …` 的 deepEqual 只比较 `capabilities.sex` / `capabilities.orgasm`（第 240-241 行），不比较 `fields` / state。**因此给真实 `response.ts` 加 `mode` 状态字段不会让这个文件变红**；只需为保持契约形状而顺手同步该常量，它不是测试门禁。部位计数与 403 断言也不变。

**包仓（`dsh-body-nsfw/test`，不在本 mission scope，但改包必须同步）：**

- `organs.sexual-response.test.mjs`（**必改，若加 `mode` 状态字段**）
  - `sexualResponse exports the organ module contract`（第 59-86 行；`fields` 在 62-71、`initialState` 在 72-81）用 `assert.deepEqual` 钉死 8 个字段，新增 `mode` 必红。
  - `the response parameters are design defaults with no source`（第 88-123 行）钉死 `0.022 / 0.77` 与 6 个参数 ID（第 105 行 `assert.deepEqual(Object.keys(byId).sort(), …)`），并整体 deepEqual `loadParameters(...)`（第 115-122 行）；新增任何 `sexualResponse.*` 参数即红。
  - `a valid sex action …`（第 156-176 行，公式在 163）与 `round-start testosterone …`（第 178-216 行，公式在 181）**逐字符写死公式** `100 × (0.77 + 0.23 × 0.8) × ((1.022 × 0.8) / 0.822)`，即 `hormoneFactor = 1` 时的 `t(0.8) = 94.89`，连第 1 轮的 `1 − 2^(−0.99/5)` 也写死；`negative testosterone` 还断言 `0.5 × target`。**只有会改变 `t(0.8)` 或 5 min 上升半时的曲线才红**；§3.3 的 knee（≥0.35 逐值不变）不会触发。
  - `sustained high intensity no longer records an orgasm by itself`（第 234-249 行）断言第 17 轮 `arousal ≥ 90` 且 `phase = plateau`（`intensity 1`，半时 5 min），`t(1)` 不变则安全。
  - `an active plateau is labelled when arousal is at least 60 mm`（第 446-460 行）用种子 65、`intensity 1`，`t(1)` 不变则安全。
  - 其余用例种子显式 `arousalMm`（80 / 60 / 95 / 92 / 70 / 69.9），与曲线无关。
- `organs.sexual-response-gateway.test.mjs`
  - `an invalid sex action changes neither sexualResponse nor physicalActivity`（第 197 行）`assert.deepEqual(parts.sexualResponse, sexualInitial)`，`sexualInitial`（第 35 行）是 8 字段字面量，新增 `mode` 必红（**必改，若加 `mode`**）。
  - 其余用例（第 143-147、184 行）只用 `intensity 1`，`t(1)` 不变则安全。

**主仓其他文件（不在本 mission scope，但可能受曲线改动影响）：**

- `test/organs.physiology-calibration.test.mjs`
  - Calibration 1（`0.35`、16 轮 > 70）、Calibration 3（`0.8`、10 轮 > 70，再 `0.85`、8 轮 > 70、`continueStimulation` 女性二次高潮）——**实测 A/B/C 三种纯参数回拉全部失败，§3.3 的 knee 方案全绿**。
  - Calibration 2 用种子 85 / 60，Calibration 7 用种子 arousal，与曲线无关。
- `test/organs.steady-state-24h.test.mjs`「male continuous sex（intensity 1）」：期望 40 轮内 ≥1 次高潮且出现 orgasm / refractory 相位；`t(1) = 100` 时安全（实测全绿）。
- `test/dsh.action-translator.test.mjs`：只在**加 `mode` 字段**时才需要扩 schema / prompt 断言（`items.additionalProperties: false`，不扩会拒绝 `mode`）；纯曲线回拉不改。
- 文档：`docs/gateway-and-scripts.md:469` 与包仓 `README.md` §1 / §4 / §5 描述「0.25–0.40 可越阈」，改曲线后需同步；`tools/sync-organ-parameters.mjs` 的 `rowNotes` 没有 `stimulus*` 条目（回退「—」），不会因参数增减而红。

## 5. 做 / 暂缓 / 不做

- **做（若立刻止血且不动 schema）：** §3.3 的 `floorWeight` 爬坡，`knee` 作为 `response.ts` 内的常量（不改参数文件，包测试零改动），或作为新 `design` 参数 `sexualResponse.stimulusFloorRampIntensity = 0.35`（此时 `organs.sexual-response.test.mjs` 的参数 ID / `loadParameters` deepEqual 会红，必须同步参数测试、`response.parameters.json` 与文档）。它把 0.1–0.25 从「已经临近顶点」拉回 25–62 mm，`0.35` 及以上行为不变，主仓校准全绿（在 `/tmp` 副本上实测 23/23）。前提是产品接受「`0.35` 以下算前戏」这一隐式分段。
- **更便宜但不在本 mission scope：** 改 `action-translator.js` 的 prompt 锚点（现为「温和 0.25–0.40」）。把「温和」改成 `0.10–0.15`：中性身体上 0.15 的稳态是 71.7、仍在 75 以下（上限若取 0.20 则是 75.1，长时间前戏必进 75 mm 文案档）。但跨周期看这个上限仍不够——排卵周 factor 1.1181 会把 0.15 抬到 80.2、0.11 抬到 75.7；要整个周期都稳定低于 75，锚点上限应收到 `0.10`（排卵周峰值 74.3）。不动曲线、不动测试（`dsh.action-translator.test.mjs` 不钉锚点数值）。这是**首选**，但 `action-translator.js` 属 M57，需 tower 协调或另起 mission。
- **暂缓：** 给 `sex` 加 `mode` 字段。语义最干净，但要动 `action-translator.js`（M57）与 `tools.js`（M58），并改包仓两份 response 测试里 8 字段的 `fields` / `initialState` 固定断言（主仓 DLC fixture 只需为保持形状而同步，不是测试门禁）；应在 M57 / M58 合流后单独起 mission。
- **不做：** 纯 `(floorWeight, halfSaturation)` 回拉。§3.1 已证明可行域很窄；能过测试的解（D）也只把 `t(0.2)` 降到 69，且同时把 `t(0.8)` 推到 96.2，使强制释放边界更脆（实测 D 下 `intensity 0.8` 会周期性自动释放）。整体收益不抵测试与语义成本。
- **不做：** 改 `orgasmAllowedMm = 70` 或 `orgasmForcedMm = 95`。70 是策略阈值，抬到 80 不会改变 75 mm 的体感文案（那是 `tools.js` 的显示档），却会让包里 `voluntary release … arousalMm = 70` 等用例红；95 的边界问题应通过曲线或模式解决，而不是改阈值。改 95 还会影响 `autonomic` / `reward` / `activity` / `uterus` 的同轮判据。

## 6. 风险与不确定

- 所有数值都是 `design`，曲线是对着 Calibration 1/3 两个合成用例校准的，不是人体数据；`stimulusFloorWeight` / `stimulusHalfSaturation` 的 `range` 只是元数据，模块不校验。
- §3.3 的 knee 在 0.35 处有斜率折点；若 LLM 仍把「轻柔抚摸」翻译成 0.35（`dsh.action-translator.test.mjs` 的 mock 正是 0.35），问题会原样保留。**曲线方案必须与 prompt 锚点一起改，否则止血无效。**
- `0.8 → 94.89` 与 95 只差 0.11 mm：任何激素、种子或参数微调都会把「不自动释放」翻成「按不应期自动释放」，女性排卵周还会形成约 9 min 一次的强制释放节律。当前没有测试覆盖这条边界。
- 女性峰值 `factor 1.1181` 由默认种子（`startCycleDay = 5`）跑 30 天（60 s/轮）推出（cycleDay ≈ 15.77，E2 939.3 pmol/L、P4 0.95 nmol/L）；真实存档 `cycleDay` 不同，低端门槛随周期移动（低谷 0.9808：`0.147` / `0.225` 才到 70 / 75；参数下限 0.9：`0.252` / `0.395`；取值同 §1 表，是能越阈的取整值而非解析根）。任何依赖「某个固定 intensity」的前戏语义都必须按周期打宽区间。
- `response.ts` 不读 `exertion`：`body_act` 文档里的「前戏 exertion 0–0.08」只影响 `physicalActivity` 的汗 / 糖原，完全不影响唤醒曲线。用 `exertion` 当「前戏」代理是量纲混用，不建议。
- 未验证：真实 DSH 会话、LLM 翻译在中文前戏描述上的实际 `intensity` 分布、宿主侧 `body_state` 文案的用户感受。本审计只覆盖脚本层。
