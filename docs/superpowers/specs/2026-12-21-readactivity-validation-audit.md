# readActivity 校验对比审计（代码精简第四期）

**状态**　审计完成。本文件记录六处活动读取逻辑的现状对比与逐项判定，是第四期提取共享校验的依据；判定结论不代表设计目标。

**基线**　worktree `agent/p4-readactivity` 起点提交 `84a5a14`。改前基线测试：`node --test test/organs.sweat-gateway.test.mjs test/organs.thermoregulation-gateway.test.mjs test/organs.muscle-regions-gateway.test.mjs test/organs.blood-oxygen-gateway.test.mjs test/organs.energy-balance-gateway.test.mjs test/organs.lungs.test.mjs test/organs.muscle-regions.test.mjs test/organs.muscle-glucose.test.mjs test/organs.blood-oxygen.test.mjs test/organs.energy-balance.test.mjs`，121/121 通过。

**被读取字段（写者口径）**　六个读取方都只读 `physicalActivity` 的轮初快照字段 `remainingExerciseMin`（单位 `min`）与 `intensity`（单位 `1`，模型内相对强度，不是 MET）。写者是 [`organs/human-organs/skeletal-muscle/activity.ts`](../../../organs/human-organs/skeletal-muscle/activity.ts)，其写出的合法域为 `remainingExerciseMin >= 0`、`intensity ∈ [0, 1]`，与所有读取方的接受域一致。Gateway 的 `io.read(partId)` 对未加载部位返回 `undefined`；部位显式存为 `null` 时按原样返回（存档外注入才可能，属防御输入）。

## 逐文件对比

| 文件 | 读取字段 | 校验内容 | 部位缺席（`undefined`） | 字段缺失 / `null` / 非有限 | 零值与边界 |
| --- | --- | --- | --- | --- | --- |
| `organs/human-organs/skin/sweat.ts` | `remainingExerciseMin`、`intensity` | 两字段必须有限数字；剩余时间负值抛错（`...must not be negative`）；intensity 越出 `[0, 1]` 抛错（`...must be between 0 and 1`）；字段缺失/`null`/非有限共用 `physicalActivity.<field> must be a finite number` | 返回 `undefined`，心跳按 0 活动计算请求 | 一律抛错使本轮不写；部位为 `null` 或非对象时无显式守卫，先抛裸 `TypeError` | `0`、`-0`、`1` 合法；`1.0000…` 内插值合法；`NaN`/`±Infinity` 抛错 |
| `organs/human-organs/skeletal-muscle/regions/region-core.ts`（经 `head.ts`/`trunk.ts`/`limbs.ts`） | 同上 | **逐字节同 sweat.ts**（同 `requireFinite`、同两条范围消息、同返回形状） | 返回 `undefined`，本轮消耗 0 | 同 sweat.ts | 同 sweat.ts |
| `organs/human-organs/skeletal-muscle/glucose-uptake-core.ts`（经 `glucose-uptake.ts` 与缺区域变体） | 同上 | 接受/拒绝集合与 sweat 完全一致，但消息文案不同：非有限共用 `physicalActivity.<field> must be a finite non-negative number`（含负值），intensity 越上界才报 `...must be between 0 and 1` | 返回 `undefined`，运动摄糖项为 0 | 抛错同上；`null`/非对象同 sweat（裸 `TypeError` 或字段缺失消息） | 同 sweat |
| `organs/human-organs/lungs/respiratory-water-loss.ts` | 同上 | 数值与范围校验同 sweat（同消息），另有两条显式守卫：部位为 `null` 按缺席返回 `undefined`；部位非对象抛 `physicalActivity must be an object` | 返回 `undefined`（含 `null` 部位），请求 0 | 字段缺失/`null`/非有限抛错同 sweat；但**部位本身为 `null` 时按缺席处理，与 sweat 的裸 `TypeError` 不同** | 同 sweat |
| `organs/human-compartments/blood-oxygen/oxygen.ts` | 同上 | 接受/拒绝集合同 sweat，消息带器官前缀（`bloodOxygen: physicalActivity.…`），部位非对象有显式守卫抛 `bloodOxygen: physicalActivity must be an object`（数组不单独拒绝，走到字段缺失消息） | 返回 `undefined`，活动需氧项 0 | 抛错同上（前缀不同） | 同 sweat |
| `organs/human-compartments/energy-balance/energy-balance.ts` | 同上（仅脂肪氧化活动驱动组启用时才读） | 接受/拒绝集合同 sweat，消息带前缀且文案自成一格：`...must be a finite non-negative number`、`...must be a finite number in [0, 1]`；部位经 `isRecord` 校验，数组也抛 `must be an object` | 返回有效强度 `0`（不是 `{remaining, intensity}` 元组），活动驱动项 0 | 抛错同上（前缀不同） | `remainingExerciseMin <= 0` 时返回 `0`（含合法 0）；`intensity` 经 `clamp` 返回（对已验证域是恒等） |

## 按输入类别的判定

| 输入类别 | 判定 | 说明 |
| --- | --- | --- |
| 部位缺席（`undefined`） | **一致（接口层）** | 六处都返回“无活动”（`undefined` 或有效强度 0），不把缺席当 0 以外的值，也不抛错。后续下游含义各器官本来不同（汗请求/糖原消耗/摄糖/失水/需氧/脂肪氧化），不属于校验语义 |
| 字段缺失 / 显式 `null` 字段 / 非有限数字 | **一致** | 六处全部抛错使本轮失败，不用健康常量或 0 顶替缺失观测；合法 0 不受影响 |
| 剩余时间负值、intensity 越出 `[0, 1]` | **一致（接受/拒绝集合）** | 六处拒绝集合完全相同；错误消息文案分三派（无前缀/`bloodOxygen:` 前缀/`energyBalance:` 前缀），文案差异见下 |
| 零值与边界（0、-0、1） | **一致** | 全部合法，不抛错，不改写数值 |
| 部位为 `null` | **不同（有理由）** | `lungs` 按缺席返回 `undefined`；`sweat`/`region-core`/`glucose-uptake` 抛裸 `TypeError`；`oxygen`/`energy-balance` 抛各自带前缀的显式守卫错。三派行为互不相同，共享任一实现都会改变至少一方的 observable 行为 |
| 部位为非对象 | **不同（有理由）** | 数字/字符串原始值：`lungs`/`oxygen`/`energy-balance` 经显式守卫抛各自 `must be an object` 消息，`sweat`/`region-core`/`glucose-uptake` 无守卫、属性读到 `undefined` 后落入字段缺失消息。数组：`energy-balance` 的 `isRecord` 拒绝（`must be an object`），其余五处属性读到 `undefined` 后落入字段缺失消息 |
| 错误消息文案 | **不同（有理由）** | 前三处无前缀（其中 glucose-uptake 的有限性消息还多了 `non-negative`），后两处分别有 `bloodOxygen:` / `energyBalance:` 前缀且句式不同。错误文本随整轮失败上报 Gateway 日志与诊断，属可观察行为；现有测试只断言抛 `Error`，未锁定文案，但按“确实一致才提取”的标准文案不同即不合并 |
| 返回形状 | **不同（有理由）** | 前五处返回 `{remainingExerciseMin, intensity}` 或 `undefined`；`energy-balance` 返回有效强度标量（缺席/`remainingExerciseMin <= 0` 归 0），且只有参数门控的驱动组启用时才读取 |

## 结论与提取决定

- **确实一致**：`sweat.ts` 与 `region-core.ts` 的活动校验逐字节相同（同消息、同守卫缺失方式、同返回形状、同缺席语义）。提取共享 `readActivity(part)` 不需要知道调用器官、不需要开关或回调，满足计划门槛。**做**：提取到 `organs/human-organs/skeletal-muscle/activity-reading.ts`（随写者部位 `physicalActivity` 的目录归档），两个文件改调同一实现。
- **不合并，保留局部实现**：
  - `glucose-uptake-core.ts`：接受/拒绝集合相同但全部校验消息文案不同；合并会改变可观察错误文本。
  - `respiratory-water-loss.ts`：`null` 部位按缺席处理的语义与其余器官不同，共享函数无法在不识别调用方的前提下同时保留两派行为。
  - `oxygen.ts`：器官前缀消息 + 显式非对象守卫，文案与 `null` 行为均不同。
  - `energy-balance.ts`：返回形状是标量有效强度、带前缀文案、`isRecord` 数组守卫、读取本身受参数组门控；语义结构性不同。
- **缺失观测保护**：共享实现只在字段缺失/`null`/非有限时抛错，零值照原样通过；缺席返回 `undefined` 由各器官自行解释，不存在把缺失观测换成 0 的路径。
- 简单局部 `clamp`（如 energy-balance 对有效强度的 clamp）不做批量替换。
