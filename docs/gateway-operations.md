# Gateway 操作层（fields / add / transfer）

> 结论：每个心跳模块必须导出 `fields` 声明自己部位的字段；`io.write` 仍是部位所有者的绝对写入，`io.add` 只给 additive 字段做增量，`io.transfer` 只在已声明的字段对之间搬数量。声明错误拒绝启动；运行时越权、单位不符、源不足算 fatal，停止调度并在 `/health` 显示。超时与临时脚本异常仍按原来的失败批次重试。
>
> 本文只描述 Gateway 操作层。Gateway 的时钟、动作队列、存档和整轮提交语义见 `docs/gateway-and-scripts.md`；本文不改变它们。

## 1. `fields` 声明

模块是 ESM 具名导出，除 `id`、`actionTypes`、`initialState`、`heartbeat` 外，**必须**导出 `fields`。只做 `io.write` 的模块可以写 `export const fields = {};`，但导出本身不能省略。

```js
export const fields = {
  glucoseMmol: { unit: 'mmol/L', mode: 'additive', contributors: ['liver', 'muscle'] },
  volumeMl: { unit: 'mL', mode: 'absolute', transferOut: ['duodenum.contentMl'] },
  contentMl: { unit: 'mL', mode: 'absolute', transferIn: ['stomach.volumeMl'] },
};
```

| 键 | 必填 | 含义 |
| --- | --- | --- |
| `unit` | 是 | 非空字符串。只做一致性比较，不做换算；`mL` 与 `kcal` 永远不能互相 transfer。 |
| `mode` | 是 | `absolute`（owner 用 `io.write` 绝对写入）或 `additive`（多个模块用 `io.add` 增量贡献）。 |
| `contributors` | additive 必填 | 允许对该字段 `io.add` 的部位 id 数组，不能为空、不能重复。owner 自己也可以 add。absolute 字段不能声明 `contributors`。 |
| `transferOut` | 否 | `"部位.字段"` 数组，列出本字段可以转出到的目标字段。只有 absolute 字段可以声明。 |
| `transferIn` | 否 | `"部位.字段"` 数组，列出来源字段。只有 absolute 字段可以声明。 |

声明规则（加载期校验，任一不满足则 Gateway 拒绝启动）：

1. 每个 `fields` 的键必须是本模块 `initialState` 的自有顶层键；`initialState` 里没有的字段不能声明。
2. `mode` 只能是 `absolute` 或 `additive`。
3. `additive` 必须有非空的 `contributors`，且不能声明 `transferOut` / `transferIn`。
4. `transferOut` 与 `transferIn` 必须成对：A 声明 `transferOut: ['b.c']` 时，`b.c` 必须存在、必须是 `absolute`、单位与 A 相同，并且 `b.c` 的 `transferIn` 必须包含 `'a.<field>'`。反向同理。
5. 每个 `"部位.字段"` 引用必须指向已加载模块声明的字段；不存在的部位或字段一律拒绝启动。

错误信息同时给出模块 id 与字段名，例如：

```text
Failed to load body modules: describe /path/modules/stomach.mjs failed:
Body module "stomach" field "volumeMl": transferOut target "duodenum.contentMl" has unit "kcal", expected "mL"
```

## 2. 三个操作

| 操作 | 语义 | 允许的调用方 |
| --- | --- | --- |
| `io.write(nextPart)` | 绝对写入本部位的完整下一状态；不是补丁。 | 部位所有者（模块只能写自己的部位，由 `io.write` 的 API 形状保证）。 |
| `io.add(partId, field, delta)` | 对 `partId.field` 增加 `delta`（有限数字，可为负）。 | 该字段的 owner，或 `contributors` 中列出的部位。字段必须是 `additive`。 |
| `io.transfer(fromPart, fromField, toPart, toField, amount)` | 从源字段减去 `amount`，向目标字段加上同一 `amount`（非负有限数字）。 | 源字段的 owner；且该字段对必须在 `transferOut` / `transferIn` 中声明。 |

`io.add` / `io.transfer` 只收集请求，不立即改状态；`async` 心跳里的调用同样在轮末统一结算。旧式 `step(snapshot, dt, actions)` 没有 `io`，不能用这两个操作。

## 3. 提交顺序

整轮所有模块跑完后，Gateway 在内存里按固定顺序应用：

1. **write**：把各模块写回的完整部位组成下一状态。
2. **add**：按 `部位.字段` 把本轮所有 delta 求和，一次性加到 write 之后的值上。求和顺序不影响结果。
3. **transfer**：按字段对 `源.字段 -> 目标.字段` 把本轮所有 amount 求和；字段对按 `"源.字段->目标.字段"` 字符串排序后依次应用。每一对都针对**当前**源值检查是否足够，因此同一轮多个字段对共用同一源时不会透支。先减源、再加目标。

因此同一轮里「write 300、transfer 200」的结果是源 100、目标 +200：write 先成为基准，transfer 最后扣减。add 不会作用于 absolute 字段；transfer 不会作用于 additive 字段。

`io.write` 的 `nextPart` 是完整部位，缺少的键不会从旧状态补回。模块只改一项也要展开旧值：`io.write({ ...prev, field: next })`。

## 4. 运行时校验与 fatal

以下情况在应用阶段抛 `FatalOperationError`：

- `add` 的目标字段未声明，或不是 `additive`；
- `add` 的调用方既不是 owner 也不在 `contributors`；
- `delta` / `amount` 不是有限数字，或 `amount < 0`；
- `transfer` 的源字段或目标字段未声明；
- `transfer` 的调用方不是源字段 owner；
- 字段对未在 `transferOut` / `transferIn` 中声明；
- 源值不足（`源值 < amount`），或参与运算的值不是有限数字。

fatal 的语义：

- 本轮**不提交**：快照、时钟、通知都不前进；
- 本次 `activeBatch` 被放弃（存档里 `activeBatch` 置 `null`），在途动作保持 `queued`，**不进入同批次重试**；动作和批次的 `attempts` 不增加；
- 调度停止：不再安排下一轮心跳，`tick()` 也直接返回 `{ ran: false, failed: true, fatal: true }`；
- `/health` 返回 `ok: false`、`status: "fatal"`，并带 `fatal` 对象：

```json
{
  "ok": false,
  "status": "fatal",
  "batch": null,
  "fatal": {
    "module": "intruder",
    "operation": "add",
    "partId": "pool",
    "field": "amount",
    "target": null,
    "reason": "module is not a declared contributor",
    "message": "Body module \"intruder\" add pool.amount: module is not a declared contributor",
    "atWallTimeMs": 1700000000000,
    "batchTargetSimulatedSeconds": 60
  }
}
```

恢复方式是修好模块后重启 Gateway；`fatal` 只是本进程的运行状态，不写进存档。修复后重启会重新建立批次，尚未结算的动作继续按原 `effectiveAt` 生效。

超时（`scriptTimeoutMs`）与普通脚本异常**不是** fatal：仍按原逻辑给 `activeBatch.attempts` 加一、记录 `lastError`、下一次心跳用同一批次重试。只有操作层校验错误才停止调度。

## 5. 信任边界

- **API 层单写者。** Gateway 校验 `write` 只写调用者自己的部位（`io.write` 不接受部位 id），`add` 的调用方必须在 `contributors`，`transfer` 的调用方必须是源字段 owner，且字段对必须声明。模块不能借操作层改别人的字段。
- **声明来自模块本身。** `fields` 是模块自述的开发期契约，不是运行时可配置的白名单；声明错误只会在加载时被拒绝。
- **进程内运行。** 模块与 Gateway 在同一宿主进程的 worker 里执行，能自由读写文件系统；Gateway 不做文件系统沙箱，也不隔离模块之间的 import。把模块当成受信任的代码：`.tower/`、参数文件、存档目录的写权限都属于信任边界之内。
- **不做量纲换算。** 操作层只比较 `unit` 字符串，不提供换算表；需要换算时由模块自己按有依据的方法换算后再写入对应字段。

## 6. 已知限制

- **无并行。** 一轮内模块按清单顺序串行执行，所有模块读同一份轮初快照；操作层不提供模块间并发或乱序提交。
- **只有字段级增量。** 除 `add` / `transfer` 外没有别的增量或追加操作：没有 JSON Patch、没有按路径的深写、没有数组 append；数组、嵌套对象只能用 `write` 整体替换。
- **无运行中 Worker 原地热替换。** 模块与参数只在 Worker 启动时加载；运行中直接改脚本或 `*.parameters.json` 不会在当前 Worker 内生效，也不会原地复验 `fields`——受控重载 `reloadBody` 经预检停旧启新后，启用身体的新 Worker 才重新加载并完整复验（暂停身体默认跳过模块重验）。重载入口、生效范围与宿主插件更新的边界见 [Gateway 使用与开发指南「前端观测与受控配置层」](./gateway-and-scripts.md#前端观测与受控配置层当前实现)。
- **无沙箱。** 没有文件系统、网络或 CPU 配额限制；`scriptTimeoutMs` 只中断超时请求，不是安全边界。
- **fatal 不持久化。** `/health` 的 `fatal` 只存在于当前进程；重启后如果模块仍违规，会在下一次心跳再次触发。
- **不改变既有语义。** 时钟、动作队列、整轮全有或全无提交、启动补算与暂停恢复都不变；操作层只是给提交前加了一步内存应用。

## 7. `reads` 声明（试点）

模块可选导出 `reads`，在装配期把**外部读取**的字段、单位、时效和可选回退写成可校验契约。未导出的旧模块与字符串脚本清单保持原样，不做推断；`fields` 写侧校验和 `transferOut` / `transferIn` 配对校验先执行，读取校验只在其后追加。

```js
export const reads = {
  fields: [
    { source: 'physicalActivity.remainingExerciseMin', unit: 'min', optionalPart: true, fallback: null },
    { source: 'liver.storageRequestG', unit: 'g', optionalPart: false },
  ],
  published: [
    { source: 'sexualDesire.cueDesireMm', unit: 'mm', optionalPart: true, fallback: 0 },
    { source: 'thermoregulation.feverSetpointOffsetC', unit: '°C', optionalPart: true, fallback: 0 },
  ],
  config: ['thermalProfile', 'nsfwSexual'],
  functions: ['getThermalProfile'],
  scan: true,
};
```

| 键 | 含义 | 时效 | 校验级别 |
| --- | --- | --- | --- |
| `fields` | 通过 `io.read(id)` 读取的其他部位字段。 | 本轮轮初快照。 | 装配：来源部位、字段与单位。 |
| `published` | 通过 `io.readPublished(id)` 读取的上次发布值。 | 上一轮已提交值。 | 装配：来源部位、字段与单位。 |
| `config` | 长期配置名（体温参考、NSFW 开关、运行时参数覆盖等），不是部位字段。 | 启动或运行期配置。 | 仅形状：非空唯一字符串；不校验配置名，没有白名单，也不证明运行时实际读取。 |
| `functions` | 读取侧函数依赖名。内置接口直接调用，例如 `io.getThermalProfile()`；清单 `inject` 注入的别名通过 `io.functions.<alias>()` 调用。 | 不随时间推进。 | IO 接口：必须是 worker 实际暴露的函数；legacy `call` 与清单 `inject` 别名也纳入。 |
| `scan` | 是否用 `io.read()` 扫描完整快照（可受任意部位影响）。 | 本轮轮初快照。 | 仅形状：布尔值；实际扫描由模块实现。 |

`fields` / `published` 的 `source` 必须是 `"部位.字段"`。每个条目：

| 键 | 必填 | 含义 |
| --- | --- | --- |
| `source` / `unit` | 是 | 引用与期望单位；单位只做字符串一致性比较，不做换算。 |
| `optionalPart` | 否 | `true` 时来源部位可缺席；缺席按模块自己的 fallback 处理。 |
| `optionalField` | 否 | `true` 时部位已装载但该字段可缺席（葡萄糖肝 balance 三字段组）。 |
| `fallback` | 可选读取必填 | 缺席时的回退语义，必须是 JSON-safe 值；来源存在但非法时不得当作缺席。 |

校验规则（装配期，即 `createFieldRegistry` 与 `describeModules()` 共用同一份写侧字段注册表）：

1. 必需来源部位缺席、必需字段未声明，或已声明字段的单位不符，拒绝建档与恢复。错误同时给出 consumer、source、value（单位/字段）三个定位。
2. `optionalPart: true` 的部位缺席可运行；但部位一旦装载，未标记 `optionalField` 的字段缺失或单位不符仍拒绝装配。
3. `optionalPart` / `optionalField` 为真的读取必须声明 `fallback`；必需读取不得声明 `fallback`。两者必须是布尔值；显式 `null` 也拒绝，不能当作缺省 `false`。
4. 来源已装载且字段存在时，装配只核对声明；字段值是否合法由各模块运行期处理。血氧、葡萄糖与肌肉活动会对已存在的数值字段抛错；血氧另对已存在的 `sleep.sleeping` / `sleep.sleepStage` 做类型和枚举校验；`interoception` 的软读仍按脚本文档的缺失默认值处理。非法值不会被静默当作“部位未装载”来绕过装配校验。
5. `config` / `functions` 是长期配置和函数依赖，不计入轮初/上次发布字段；`scan: true` 表示模块主动读取完整快照，不能由字段列表完整表达。三者分别暴露，避免与字段时效混淆。`config` 与 `scan` 只做形状校验，不硬编码配置白名单；`functions` 按当前 worker 实际暴露的 io 接口校验。
6. `physicalActivity` 还依赖 `ovaries` / `testes` 两个部位**是否存在**来区分女性/男性判据路径；这是存在性探测，不是字段读取，因此没有伪造字段声明。

`GET /schema` 增量返回 `reads`：

```json
{
  "reads": {
    "coverage": {
      "declaredModules": ["bloodOxygen", "glucose", "interoception", "physicalActivity"],
      "note": "Only modules with a reads declaration are covered. A field without a declared consumer is not proven unread: its owner or a module without a declaration may still read it."
    },
    "declared": [
      {
        "consumer": "bloodOxygen",
        "source": "physicalActivity.remainingExerciseMin",
        "unit": "min",
        "timing": "round-start",
        "optionalPart": true,
        "optionalField": false,
        "fallback": null,
        "validation": "assembly"
      },
      {
        "consumer": "interoception",
        "source": "thermoregulation.feverSetpointOffsetC",
        "unit": "°C",
        "timing": "last-published",
        "optionalPart": true,
        "optionalField": false,
        "fallback": 0,
        "validation": "assembly"
      }
    ],
    "config": [{ "consumer": "interoception", "name": "thermalProfile", "validation": "shape-only" }],
    "functions": [{ "consumer": "interoception", "name": "getThermalProfile", "validation": "io-interface" }],
    "scans": [{ "consumer": "interoception", "kind": "snapshot", "validation": "shape-only" }],
    "fieldsWithoutDeclaredConsumer": ["bloodOxygen.spo2Percent"]
  }
}
```

`fieldsWithoutDeclaredConsumer` 只表示“没有模块声明读取它”，**不是全局无人读取**的证明：字段所有者仍可读自身历史，未声明 `reads` 的第三方模块也可能读取。`declared` 保留清单与声明顺序；不推导同轮写入—读取拓扑，所有字段读取仍按轮初快照（`published` 按上次发布）处理。投影中的 `validation` 标明每条契约的校验级别：`assembly` 表示来源部位/字段/单位参与装配校验，`io-interface` 表示函数名按实际 io 接口校验，`shape-only` 表示只校验声明形状（`config` 与 `scan`）。

当前试点只覆盖 `bloodOxygen`、`physicalActivity`、`glucose`（正常、女性、注射变体）与 `interoception`。`interoception` 的上次发布读取实际包含 `sexualDesire.cueDesireMm` 与 `thermoregulation.feverSetpointOffsetC`（°C，fallback 0），测试按真实 `io.readPublished` 调用与声明清单逐项对照。葡萄糖的读取清单由汇配置生成：请求字段继承汇的必需/可选语义，肝 balance 的容量与两个存量字段作为可选字段组。三个字段各自声明 `optionalField: true` 和 `fallback: null`，装配时逐字段检查已声明的单位。**整组完整性由葡萄糖脚本在运行时检查**：三者全缺时兼容无容量上限的旧汇；仅部分缺失或存在非数值、非有限值、负值时，本轮失败。试点之外的模块不声明读取，schema 的 `coverage.declaredModules` 会明确列出实际覆盖范围。

## 8. 测试

`test/gateway.operations.test.mjs` 用真实 Gateway（端口 0、临时存档、`autoTick: false`）覆盖：

1. `add` 汇总 `1.0 + 0.5 - 0.3 = 1.2`；
2. `transfer` 源 300 转 200 → 100 / 200；
3. 源 100 转 200 → fatal，不提交，`activeBatch` 清空，`/health` 报模块/字段/操作，再次 `tick()` 不运行；
4. mL 目标声明成 kcal → 启动拒绝；
5. 非 `contributors` 模块 `add` → fatal；
6. absolute 字段 `add` → fatal；
7. 缺少 `fields` 导出 → 启动拒绝；
8. 同轮 `write` 300 后 `transfer` 200（起始 100）→ 100 / 200；
9. 交换两个贡献模块的清单顺序，`add` 结果相同。

既有 `test/gateway.*.test.mjs` 的玩具模块都补了 `export const fields = {};`，行为不变。

`test/gateway.reads.test.mjs` 覆盖读取契约：

1. 建档与恢复分别拒绝缺失的必需来源字段、已装载来源的错误单位，并保留 v3 存档字节；
2. 可选来源缺席仍可运行，来源已装载但字段缺失/单位不符拒绝装配；
3. `GET /graph` 与 `gateway/graph.js` 输出双向节点依赖（`reads`/`readBy`、`transfers`、`additive contributors`、必选/可选与时效）、Tarjan 强连通循环（声明契约循环 vs 契约+运行时观测并集循环）以及 `observedDiff`（区分已声明 `reads` 模块的契约漂移与未声明模块的基线观测），其中运行时观测仅在每轮心跳原子提交后于内存中增量记录（绝不写入存档 `body-state.json`），并对纯存在性探测 `partProbes`（如 `physicalActivity` 探测 `ovaries`/`testes`）与错配时效单独分类。
3. 真实血氧、活动、葡萄糖（正常/女性/注射）与 `interoception` 脚本的可观察 `io` 读取路径和写入结果逐项对照；`interoception` 的上次发布读取与 `reads.published` 全量比对（cue 与发热偏移），血氧对已存在但非法的睡眠字段抛错；
4. `getSchema()` 的 `reads` 投影保留声明顺序，分开暴露轮初字段、上次发布、配置、函数与全快照扫描，并用 `validation` 标明装配校验、io 接口校验与仅形状校验；
5. 未导出 `reads` 的旧模块继续工作。
