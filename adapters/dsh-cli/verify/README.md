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
  （`gateway/checkpoint.js` 链、`multibody.js`、`ui/core/catalog.js`、`json-safe.js`、`lib/` 四个传递依赖文件、根 `package.json`）；
- 结束后清理临时目录；`E2E_KEEP=1` 可保留 `/tmp/dsh-body/dsh-cli-e2e.XXXXXX` 供排查；
- 可重复执行；中文与空格路径安全；证据只含退出码、合成数据对照、状态与必要时长。

## 结果登记表（本次实跑：2026-12-13，本机 docker 29.7.2 / 容器内 Node v24.22.0、python 3.13）

`E2E_KEEP=1 bash adapters/dsh-cli/verify/run-e2e.sh` 退出码 0，`run-e2e: 端到端验收全部通过`，
27/27 pass、0 fail、0 blocked（结果 schema `dsh-body-cli-e2e-results/1`）。证据数值来自该次实跑结果 JSON。本轮（返工 r1）强化：T13 原子替换断言改为整组字段对 A/B 完整 tuple 逐一比对并经两个负向变异探针验证（混档 replacer → T13 fail「非交互读到两半混用 6 次」；跳过一半 r 发送 → T13 fail「按帧同步超时」）；T12 改为同一活动 TUI 会话内真实按 r 验证。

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

### 同批独立验证证据（联测副本，2026-12-13）

- 根 `npm test`：1679 tests / 1668 pass / 0 fail / 11 skip（含 `adapters/body-console/test/reverse-acceptance.test.mjs` 反向边界测试随根回归收集）。
- `npm pack --dry-run --json`：351 个文件，无任何 `adapters/` 前缀路径（适配器不入发布包）。
- `node tools/sync-openclaw-plugin.mjs <全新空目录>` 后动态 import `<目录>/openclaw/index.js`：默认导出 `register` 为函数；同步产物目录无 `adapters`。
