# 非人性状：可丢弃的 Gateway 试验

从仓库根目录运行，Node.js ≥ 22.18，无需安装依赖：

```sh
node experiments/nonhuman-traits/demo.mjs         # 全部固定对照；断言失败会退出非零
node experiments/nonhuman-traits/demo.mjs whale   # 只跑鲸尾；也可换其他预设名
node experiments/nonhuman-traits/demo.mjs dragon \
  '{"type":"flap_wings","intensity":1}' '{"ticks":2}' '{"type":"fold_wings"}'
```

给出预设和 JSON 后就按自己的顺序回放：每条入队动作推进一轮（仿真 60 秒），`{"ticks":N}` 只推进 1–30 轮；一次最多 16 步。看到 `202 queued → applied` 仅表示动作批次成功提交；不合法的载荷不会参与性状计算，仍可能有被动变化。看 `[设计代理状态]` 和 `[Gateway 扩展体感]` 分辨影响。

| 预设 | 可以试的结构化动作（表中省略 `type` 外层 JSON） |
| --- | --- |
| `whale` 水栖鲸尾 | `set_medium`：`medium: "water"` 或 `"land"`；`tail_stroke`：`intensity: 0.8` |
| `dragon` 龙娘，虚构基线 32°C | `flap_wings`：`intensity: 1`；`fold_wings`；`turn_body`：`direction: "left"`/`"right"`、`intensity: 0.8`、可选 `braceTail: true`；`set_scale_cover`：`closed: true`/`false`；`set_ambient`：`temperatureC: 16` |
| `dragon-37` 同一龙娘模型的 37°C 对照 | 同 `dragon`。两种预设的基线来自 `nonhumanTraits.baselineC`，不是人体调定点。 |
| `succubus` 魅魔 | `offer_dream_resonance`：`units: 8`，虚构梦境共鸣配给 |
| `vampire` 吸血鬼 | `offer_crimson_ration`：`units: 8`，虚构血精配给物 |

`intensity` 是 (0, 1] 的无量纲输入，环境温度允许 −20 至 60°C，`units` 只接受正安全整数。不使用自然语言翻译器。

## 实际观察到什么

- **鲸尾**：两次用相同初值、时钟和摆尾输入。浸水时有前进代理，干地悬尾、不借地或腿力时没有**游水**推进；两边都积累尾根负担，停摆时它回落。`thrustIndex` 是本轮推进指数，不是速度或力；`effortMm` 进扩展体感。
- **翼与平衡尾**：翼动让局部负担累积，收翼比展开静置回落快。固定对照从真实 `body_state` 读到翼根酸胀，并验证经过 `interoception` 后 `brainNotify` 在 Gateway 排入不带数字的 `context` 通知。支尾时，`turnIndex` 的绝对值和晃动体感降低；它是单轮转向代理（左负右正），不是转角或坐标。
- **鳞片与温度**：`fantasyThermal` 读取**轮初**鳞片覆盖的换热倍率；贴鳞降低交换速率，开鳞等效为无遮盖。每轮温度变化等于 `dtMin × [环境耦合 × 鳞片倍率 × (环境 − 核心) + 回基线耦合 × (基线 − 核心)]`。不是能量收支模型。模拟起点与温和环境都设为自身基线；低基线本身不报冷，温度偏离自身基线才有冷暖体感。贴鳞同样减慢吸热和散热，默认冷/暖对照使用相对各自基线的环境阶跃；不能外推哪种物种更耐寒。
- **幻想补给**：同一个储备模型每轮先用轮初储备支付维持消耗 `usedUnits`，再接收本种投入并截在上限，多的丢弃。余量越低，回路越空乏，不是饥饿或低血糖。固定对照验证错配、同一会话与工具调用 ID 在回执保留期内重放不加账、超量封顶以及断供耗尽后不透支。新的调用 ID 是新的配给；不是永久去重账本。没有现实血液、生物对象、采集或伤害动作，也不转成人体糖、体积或热量。

## 设定和未验证边界

- [预设](./presets.json) 只组合少量性状和项目现有的 `interoception` / `brainNotify`，每次在 `/tmp/dsh-body/nonhuman-traits.*` 生成真实独立清单、存档和日志；Gateway 只监听回环随机端口，从固定零时钟手动步进，结束停机并清理。不修改/加载默认与男女清单，不接触用户存档，不在发布清单内。`body_act` 能力与回执、快照、`body_state` 扩展体感、Gateway 通知入队是实际联动；没测试 DSH 宿主里的会话投递。
- **32°C 只在本试验正常，不等于人体预设兼容。** M16 的人体根清单对照只改 `thermoregulation.setpointC` 为 32°C，清醒静息时仍读到满格冷感并排入冷警报，另有交感与通气变化。人体 [内感受](../../organs/human-organs/brain/interoception.ts)、[交感](../../organs/human-organs/brain/autonomic.ts)、[皮肤](../../organs/human-organs/skin/sweat.ts)、[肺](../../organs/human-organs/lungs/ventilation.ts) 尚有独立的人类温度参考。本试验不挂载人体 `thermoregulation` 及该调节链、不调整人类阈值，只从全量 `body_state` 的 `feelings` 按 `area` 读 `fantasyThermal` 自己的冷暖信号。
- [参数](./traits.parameters.json) 及预设、方程、所有幻想数值均为 `design`。`°C` 是模拟温度，`mm` 是 Gateway 采用的 0–100 体感代理刻度，而非位移/实测量表；`essence-unit` 只在幻想储备内有意义。真实类比仅借 [Animal Diversity Web](https://animaldiversity.org/accounts/Cetacea/) 与 [The Marine Mammal Center](https://www.marinemammalcenter.org/animal-care/learn-about-marine-mammals/cetaceans) 所述的真鲸尾鳍游水方向；不继承真鲸的潜水、储氧、脂肪层或水下呼吸能力，也不由此推断体温。
- 未建模：升力、游水/尾接地力学、空间运动、组织热容、血流/出汗/呼吸/内分泌反馈、真实消化和全身生命维持。`npm test` 是产品回归；本试验的断言要单独运行 `demo.mjs`。这是评估扩展点的原型，不是产品支持或合入许可。
