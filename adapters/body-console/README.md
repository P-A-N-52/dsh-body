# dsh-body-console（终端观测与受控更新通用层）

`adapters/body-console/` 是供 [`adapters/dsh-cli/`](../dsh-cli/README.md) 等终端入口复用的**宿主无关终端核心层**，零第三方依赖（Node.js ≥ 22.18，ESM）。

## 职责与边界

- **只读快照路径（R1）**：通过本机 `body-state.json` 存档快照与 `bodies.json` 定位实例/身体并渲染内置页、数据浏览器与自定义页面，不要求目标实例在线、不触碰或改写被管身体存档。
- **私有配置写入边界**：仅经锁写（`locked-write.js`）维护 CLI 私有目录（实例注册表 `instances.json` 与自定义页 `pages/*.json`），不修改主仓或被管实例的配置与参数文件。
- **在线更新客户端（R2）**：`updater-client.js` 与 `plugin-commands.js` / `plugin-format.js` 封装对 [`adapters/dsh-updater/`](../dsh-updater/README.md) `/dsh-body-updater/*` owner-only RPC 的显式调用与脱敏输出，凭据只驻留当次进程内存、绝不落盘。
- **隔离硬约束（反向验收守护）**：由 [`test/reverse-acceptance.test.mjs`](./test/reverse-acceptance.test.mjs) 守护——根 `package.json` 的 `files` / `exports` 不收编 `adapters/`，核心层（`index.js`、`gateway/`、`organs/`、`lib/`、`ui/`、`openclaw/`、`tools/`、`startup/`）对 `adapters/` 保持零 import，且运行时零第三方依赖。

## 目录结构

| 文件 | 职责 |
| --- | --- |
| `src/app.js` | 宿主无关 TUI 导航与页面编辑状态机（可无头驱动测试）。 |
| `src/commands.js` | `dsh body` R1 只读命令分发、参数解析与退出码契约。 |
| `src/locate.js` · `src/snapshot-read.js` | 实例注册表路径映射、多身体定位与安全只读快照解析。 |
| `src/projection.js` · `src/pointer.js` · `src/renderers.js` · `src/page-render.js` | 内置页投影、JSON Pointer 寻址、渲染器注册表与终端排版。 |
| `src/page-store.js` · `src/editor.js` · `src/locked-write.js` | 自定义页面存储、内存草稿编辑会话与加锁原子写入。 |
| `src/terminal.js` · `src/text-safe.js` · `src/records.js` | 终端交互封装、控制序列安全清洗/宽字符截断与轻量对象助手。 |
| `src/updater-client.js` · `src/plugin-commands.js` · `src/plugin-format.js` | R2 在线更新 RPC 客户端（`/connect` 换取 cookie、脱敏）、命令解析与结果格式化。 |
| `test/*.test.mjs` | 覆盖定位、读档、投影、渲染、编辑、TUI 状态机、更新客户端与反向边界守护。 |

## 运行测试

本目录测试由仓库根目录 `npm test` 自动发现执行，也可单独运行：

```sh
node --test adapters/body-console/test/*.test.mjs
```
