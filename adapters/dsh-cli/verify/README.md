# `dsh body` 隔离容器端到端验收（verify/）

本目录是真实宿主联调的**手动显式入口**，不被根 `npm test` 收集。
在隔离 Docker 容器内用真实 DSH 宿主（离线 link 安装 `adapters/dsh-cli`）与真实 PTY
字节驱动 `dsh body`，覆盖设计 §五验收清单、§三扩展验收场景 1 与 Web 并发门。

## 前置

- 本机已存在镜像 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`（规程 `--pull=never`，不联网拉取）；
- 本机 docker 可用；
- 宿主机 `python3` 可用（`run-e2e.sh` 在宿主机汇总结果时调用；容器侧 python3 镜像已含）；
- 在包含 `adapters/` 完整产物的仓库 checkout 根下执行（联测副本亦可——脚本从自身位置定位仓根）。

## 执行

```sh
bash adapters/dsh-cli/verify/run-e2e.sh
```

- 容器钉死：`docker run --rm --pull=never --network none --cap-drop ALL --security-opt no-new-privileges --user 1000:1000`，无卷、无端口映射；
- 全新临时 `HOME`/`DSH_HOME`；容器内生成合成多实例多身体存档，无真实存档、无凭据；
- 源码经白名单 tar（stdin）传入：`adapters/` 与实际相对 import 闭包
  （`gateway/` 七个模块 `checkpoint.js`/`actions.js`/`config.js`/`sexual-cues.js`/`build-info.js`/`migration.js`/`state-owner.js`、
  `multibody.js`、`ui/core/catalog.js`、`json-safe.js`、`lib/` 七个传递依赖文件
  `parameters.js`/`body-files.js`/`thermal-profile.js`/`fluid-injection.js`/`food-catalog.js`/`intake.js`/`module-features.js`
  及模块加载期读盘的 `lib/food-presets.json`、根 `package.json`）；
- 结束后清理临时目录；`E2E_KEEP=1` 可保留 `/tmp/dsh-body/dsh-cli-e2e.XXXXXX` 供排查；
- 可重复执行；中文与空格路径安全；证据只含退出码、合成数据对照、状态与必要时长。

## 当前实测（2026-12-20，工作树 HEAD `f6ac2da`；宿主机 docker 29.7.2 / Node v24.19.0、npm 11.17.0；镜像 `runzhliu/deepseek-harness:0.2.1-rc.2-r1`）

`bash adapters/dsh-cli/verify/run-e2e.sh` 退出码 0，`run-e2e: 端到端验收全部通过`，
汇总 `pass 27 / fail 0 / blocked 0`（结果 schema `dsh-body-cli-e2e-results/1`），隔离载荷 1,474,560 字节。
本轮修复：`run-e2e.sh` 的 `PAYLOAD_PATHS` 补齐当前 `adapters/dsh-cli/index.js` 静态闭包缺失的
`gateway/build-info.js`、`gateway/migration.js`、`gateway/state-owner.js`、`lib/food-catalog.js`、`lib/intake.js`、
`lib/module-features.js` 与加载期读盘的 `lib/food-presets.json`（此前白名单缺失导致 C02 `dsh body` 超时）。
证据数值来自本次实跑结果 JSON。

| 检查 | 状态 | 耗时(s) | 关键证据 |
| --- | --- | --- | --- |
| C01 离线 link 安装 | 通过 | 1.42 | 离线 link 安装进 body profile 成功 |
| C02 裸命令非 TTY | 通过 | 6.14 | 退出码 2 不挂起 |
| C03 未知命令 | 通过 | 4.85 | 用法错误 rc 2 |
| C04 空注册表 | 通过 | 6.94 | 空注册表如实提示 |
| C05 相对 --state | 通过 | 5.07 | 拒绝 rc 2 |
| T01 引导录入 + q 退出 | 通过 | 4.16 | 引导登记成功；q→退出码 0（0.61s）；termios echo/icanon/icrnl 全恢复 |
| C06 真实 add 登记 | 通过 | 69.12 | 登记 12 实例；重复/非法拒绝 rc 2 |
| C07 多身体清单 | 通过 | 5.04 | inst-a main/beta 与存档事实一致 |
| C08 单身体回退 | 通过 | 10.10 | 缺 bodies.json 回退 main；非法 bodies.json 配置错误 4 不回退 |
| C09 参数与目标错误 | 通过 | 14.99 | 跨实例无回退 rc 2；缺参数 rc 2 |
| C10 身体目标错误 | 通过 | 9.90 | 身体不存在 rc 2；list bodies 缺参 rc 2 |
| C14 读档错误语义 | 通过 | 14.39 | 缺失/权限/损坏/版本过新四态分列，单体 rc 3 |
| C15 路径逃逸家族 | 通过 | 21.90 | missing-host-cwd/unmapped/escape/symlink/dup 全配置错误 4 |
| C16 目录映射 | 通过 | 7.29 | host-cwd+相对映射 gamma=88；绝对映射 delta=99 |
| T02 纯键盘编辑全流程 | 通过 | 19.68 | 浏览/搜索/收藏/属性/预览/保存全键盘完成；保存产物结构断言全过 |
| T09b 保存产物对照 | 通过 | 9.92 | `page --json` 与保存产物一致；false 命中；文本含 bar 单位 mm |
| T03 未保存保护 | 通过 | 12.10 | 三选一默认继续→放弃零写入→Ctrl+C 放弃退出 130，文件全程未变 |
| T06 TUI 内 EOF | 通过 | 10.41 | EOF 两态均 130 限时零写入（Ctrl+D 2.57s / 纯净 stdin EOF 2.07s） |
| T08 手工外部改动 | 通过 | 5.96 | conflict 拒绝覆盖；草稿保留并另存 wing-edit-2 |
| T11 并发终端冲突 | 通过 | 11.92 | 并发双终端：先存者胜，后存 conflict 拒绝覆盖保留草稿，重载恢复一致 |
| T09 写入失败 | 通过 | 5.87 | 写入失败保留原文件与草稿；障碍移除后重试保存成功 |
| T10 复制内置页 | 通过 | 8.51 | 复制内置页另存 my-overview 生效；内置页不落盘原样 |
| T13 原子替换窗口 | 通过 | 29.18 | 原子替换窗口 1414 次：非交互连读与 TUI 逐帧均完整属于 A/B 单一版本，零混用零缺失 |
| T12 扩展场景 1 | 通过 | 18.25 | 手写 wing-care.json 生效；活动 TUI 内按 r 重读 unit/order/visible 全部生效（双向），零代码改动 |
| C17 求值三态 | 通过 | 4.80 | 0/null/false 命中保真，缺失/非法严格分列 |
| G01 Web 并发门 | 通过 | 55.56 | web 在场/离场两态三条命令 stdout 逐字节一致，web 在场时并发运行成功 |
| C18 存档零改动 | 通过 | 0.01 | 30 个存档文件（含 bodies.json）字节+mtime 全程零改动 |

### 同批独立验证证据（2026-12-20，当前 HEAD）

- 根 `npm test`：2196 tests / 2185 pass / 0 fail / 11 skip（退出码 0）。
- `npm pack --dry-run --json`：449 个文件（tarball 1,249,938 B），无任何 `adapters/` 前缀路径（适配器不入发布包）。
- `node tools/sync-openclaw-plugin.mjs <全新空目录>` 后动态 import `<目录>/openclaw/index.js`：默认导出 `register` 为函数；同步产物无 `adapters/`。

## 历史记录（2026-12-13，旧 HEAD；仅供追溯，不代表当前 HEAD 实测）

### 结果登记表（2026-12-13 实跑：本机 docker 29.7.2 / 容器内 Node v24.22.0、python 3.13）

`E2E_KEEP=1 bash adapters/dsh-cli/verify/run-e2e.sh` 退出码 0，`run-e2e: 端到端验收全部通过`，
27/27 pass、0 fail、0 blocked（结果 schema `dsh-body-cli-e2e-results/1`）。证据数值来自该次实跑结果 JSON。该次（返工 r1）强化：T13 原子替换断言改为整组字段对 A/B 完整 tuple 逐一比对并经两个负向变异探针验证（混档 replacer → T13 fail「非交互读到两半混用 6 次」；跳过一半 r 发送 → T13 fail「按帧同步超时」）；T12 改为同一活动 TUI 会话内真实按 r 验证。

| 检查 | 状态 | 关键证据 |
| --- | --- | --- |
| C01 离线 link 安装 | 通过 | rc 0，0.51s，profile 落地 cordis.patch.yml |
| C02 裸命令非 TTY | 通过 | 退出码 2 不挂起，3.52s |
| C03 未知命令 | 通过 | rc 2 用法错误 |
| C04 空注册表 | 通过 | 如实提示 |
| C05 相对 --state | 通过 | rc 2 拒绝 |
| T01 引导录入 + q 退出 | 通过 | 引导登记成功；q→退出码 0，0.56s；termios echo/icanon/icrnl 全恢复（三项均断言） |
| C06 真实 add 登记 | 通过 | 登记 12 实例；重复 rc 2、非法 id 拒绝 |
| C07 多身体清单 | 通过 | inst-a main/beta 与存档事实一致 |
| C08 单身体回退 | 通过 | 缺 bodies.json 回退 main；非法 bodies.json 配置错误 4 不回退 |
| C09/C10 参数与目标错误 | 通过 | 跨实例无回退 rc 2；身体不存在 rc 2 |
| C14 读档错误语义 | 通过 | 缺失/权限/损坏/版本过新四态分列，单体 rc 3 |
| C15 路径逃逸家族 | 通过 | missing-host-cwd/unmapped/escape/symlink/dup 全配置错误 4 |
| C16 目录映射 | 通过 | host-cwd+相对映射 gamma=88；绝对映射 delta=99 |
| T02 纯键盘编辑全流程 | 通过 | 浏览/搜索/收藏/属性/顺序/预览/保存全键盘完成；保存产物 title 翼部护理、items 顺序 folded→fatigueMm、renderer bar、unit mm、range [0,100]、group 翼部；页面文件 0600；保存后 Ctrl+C 净退出 130（0.56s） |
| T09b 保存产物对照 | 通过 | `page --json` 与产物一致；false 命中不冒充缺失；声明序与求值序一致 |
| T03 未保存保护 | 通过 | 三选一默认继续；放弃零写入；Ctrl+C 脏草稿选放弃后退出 130（0.56s）；文件全程未变；termios 恢复 |
| T06 TUI 内 EOF | 通过 | Ctrl+D 字节 130（2.57s）与纯净 stdin EOF 130（2.07s）两态限时零写入；EOF 取消提示送达输出 |
| T08 手工外部改动 | 通过 | conflict 拒绝覆盖；草稿保留并另存 wing-edit-2；外部文件不被覆盖 |
| T11 并发终端冲突 | 通过 | 先存者胜；后存 conflict 拒绝覆盖保留草稿；重载后回到盘上内容（断言）；两会话退出码均 130（断言） |
| T09 写入失败 | 通过 | 临时路径占用注入 io 失败：原文件未变、草稿保留；障碍移除后重试保存成功 |
| T10 复制内置页 | 通过 | my-overview 6 条目落盘生效；内置页不落盘原样 |
| T13 原子替换窗口 | 通过 | A/B 两版在仿真秒/落盘墙钟/翼疲劳三字段取不同值；替换 1213 次期间：非交互 6 连读与 TUI 8 次 r 刷新逐帧都把整组可见字段与 A/B 完整 tuple 比对——0 解析失败、0 混用、0 缺失、0 非法；TUI 每次 r 用 mark+since 同步当次新帧（漏帧即超时失败） |
| T12 扩展场景 1 | 通过 | 手写 wing-care.json 零改代码生效；**同一活动 TUI 会话内**先断言 v1 基线（mm、翼疲劳在仿真秒前、翼部感受可见），写 v2 后按 r 逐帧断言 mmHg/order 换位/visible:false 隐藏全部生效，再写回 v1 按 r 双向重读确认；非交互 page 语义核验保留 |
| C17 求值三态 | 通过 | 0/null/false 命中保真；缺失/非法分列，非法入 itemErrors |
| G01 Web 并发门 | 通过 | web 在场/离场两态三条命令 stdout 逐字节一致（diffs 空）；离场两测基线一致；web 在场时并发 `list bodies` rc 0 |
| C18 存档零改动 | 通过 | 30 个存档文件（含 bodies.json）字节+mtime 零改动——含 T13 的 inst-race 档：该档由测试夹具主动反复替换再在收尾按字节+mtime 逐位恢复，并非全程未被触碰 |

### EOF 断言口径（设计 §四「无法再读取输入」语义）

T06 态二在 stdin/stdout 分属两个 PTY 下只关闭输入侧 master，制造**纯净 stdin EOF**（输出侧存活）：
退出码 130、限时、零写入、EOF 取消提示送达——与设计「EOF 取消退出」契约一致。
（整终端一并断开时输出写路径失败走异常收尾，不属于 EOF 语义场景，本清单不作断言。）

### 扩展验收场景 2（注册表新增渲染器零改代码生效）

以根回归既有单测为证据，不在本驱动重复实机渲染：
`adapters/body-console/test/renderers.test.mjs:333-344`（注册表新增 sparkline 按名引用生效，
原始值原样穿过、零错误项）与 `:305`（未知渲染器名单项降级 raw、不污染整页）。

### 同批独立验证证据（联测副本，2026-12-13 旧 HEAD；当前 HEAD 见上节）

- 根 `npm test`：1679 tests / 1668 pass / 0 fail / 11 skip（旧 HEAD 计数；含 `adapters/body-console/test/reverse-acceptance.test.mjs` 反向边界测试随根回归收集）。
- `npm pack --dry-run --json`：351 个文件（旧 HEAD 计数；当前 HEAD 为 449，见上节），无任何 `adapters/` 前缀路径（适配器不入发布包）。
- `node tools/sync-openclaw-plugin.mjs <全新空目录>` 后动态 import `<目录>/openclaw/index.js`：默认导出 `register` 为函数；同步产物目录无 `adapters`。
