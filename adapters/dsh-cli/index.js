/**
 * dsh body 原生入口：DSH body profile 插件 apply(ctx, config)。
 *
 * - 严格只用 ctx.get('cmdlineArgs')?.get() 取宿主透传的内层 argv：缺失或不是数组即
 *   用法错误退出码 2，绝不回退 process.argv（宿主语境下 argv 含义不同，猜测即错）。
 * - 非交互路径：真实 parseCommandArgv/runCommand（body-console 通用层）执行后，stdout/
 *   stderr 原样安全转交（runCommand 已过滤控制序列），经统一 finishExit 落地退出码。
 *   R1 只读命令同步返回；`dsh body plugin ...` 在线命令返回 Promise，在这里统一 await。
 *   插件更新凭据（--token/--cookie 或 DSH_* 环境变量）只在当次请求内存中使用，绝不落盘。
 * - 裸命令且 stdin/stdout 双 TTY：装配真实 startTui——createTerminal 先进 raw，首帧与
 *   每键（含 EOF 后最后的取消提示帧）都写帧；done 兑现退出码（顶层 q=0、Ctrl+C 干净
 *   130、EOF 取消 130、注册表错误 4）。帧组装/渲染抛错走异常路径：stderr 诊断 + 退出码 1。
 * - 所有成功、异常、EOF、Ctrl+C 路径统一 async finishExit：restore → await flush →
 *   stdin.pause/destroy → ctx.get('appExit')(code)；整体限时默认 2000ms，超时先幂等
 *   释放 stdin 与落地 appExit、再经注入 exitFn（默认 process.exit）硬兜底（exitFn
 *   不返回，顺序不可颠倒），计时器 unref 不吊住宿主 runner；清理步骤抛错不中断
 *   后序步骤，绝不挂起。enterRaw/首帧/cmdlineArgs.get()/渲染键处理抛错统一走
 *   诊断（控制序列过滤后写 stderr）+ 退出码 1 收尾，异常诊断写入失败不绕过清理。
 * - config 第二参为宿主插件配置兼测试/容器注入缝：configDir（默认 ~/.config/dsh-body-cli）、
 *   stdin/stdout/stderr/exitFn（生产默认真实 IO 与 process.exit）；env、transport/fetchImpl
 *   仅供测试或容器注入插件更新命令的环境与传输层（默认 process.env 与 node:http/https）。
 * - 写入边界：CLI 唯一写入对象是私有目录的 instances.json 与 pages/；实例存档与
 *   bodies.json 全程只读，编辑保存经 T8 会话 + T5 写互斥复核。
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import { parseCommandArgv, runCommand } from '../body-console/src/commands.js';
import { createPageStore } from '../body-console/src/page-store.js';
import { createRendererRegistry } from '../body-console/src/renderers.js';
import { startTui } from '../body-console/src/app.js';
import { createTerminal } from '../body-console/src/terminal.js';
import { createEditorSession } from '../body-console/src/editor.js';
import { stripControlSequences } from '../body-console/src/text-safe.js';
import { createRegistry } from './src/registry.js';

export const name = 'dsh-body-cli';
export const inject = ['cmdlineArgs', 'appExit'];

const DEFAULT_EXIT_TIMEOUT_MS = 2000;

function writeStreamText(stream, text) {
  if (!text) return Promise.resolve();
  return new Promise((resolve, reject) => {
    stream.write(text, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function safeCall(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * 统一退出序列：restore → await flush → pause/destroy stdin → appExit。
 * 整体限时 timeoutMs（默认 2000ms）：超时经注入 exitFn 兜底，且释放 stdin 与落地
 * appExit 不被挂起的 flush 阻断——帧写抛错会在终端层留下永不落地的待写 Promise，
 * flush 悬挂不得让退出码与 stdin 释放落空；计时器 unref 不吊住宿主 runner。
 * 释放与 appExit 幂等只执行一次：正常路径 flush 落地后执行，超时路径立即执行，
 * 迟到的 flush 不再重复触发。每个清理步骤独立容错：单步抛错不中断后序步骤。
 */
export async function finishExit({ appExit, stdin, restore, flush, code, timeoutMs = DEFAULT_EXIT_TIMEOUT_MS, exitFn = process.exit } = {}) {
  let released = false;
  const releaseAndExit = () => {
    if (released) return;
    released = true;
    if (stdin) {
      safeCall(() => stdin.pause(), undefined);
      safeCall(() => stdin.destroy(), undefined);
    }
    if (typeof appExit === 'function') {
      safeCall(() => appExit(code), undefined);
    }
  };

  let releaseTimedOut = null;
  const timedOut = new Promise((resolve) => {
    releaseTimedOut = resolve;
  });
  const timer = setTimeout(() => {
    // 真实 process.exit 不返回：必须先幂等释放 stdin 与落地 appExit，再经 exitFn 硬兜底，
    // 顺序颠倒则挂起 flush 时释放与退出码永远跑不到。
    releaseAndExit();
    safeCall(() => exitFn(code), undefined);
    releaseTimedOut();
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  async function sequence() {
    safeCall(restore, undefined);
    if (typeof flush === 'function') {
      try {
        await flush();
      } catch {
        // flush 失败不阻断释放与退出码落地；限时兜底在后台计时。
      }
    }
    releaseAndExit();
  }

  try {
    await Promise.race([sequence(), timedOut]);
  } catch {
    // 防御：任何意外都不许让 finishExit 自身成为挂起点。
  }
}

/**
 * DSH 插件入口。argv 只经 ctx.get('cmdlineArgs')?.get() 获取；退出只经
 * ctx.get('appExit')(code) 落地，测试与容器经 config 注入假 IO/退出函数。
 */
export async function apply(ctx, config = {}) {
  const appExit = ctx.get('appExit');
  const exitFn = typeof config.exitFn === 'function' ? config.exitFn : process.exit;
  const stdin = config.stdin ?? process.stdin;
  const stdout = config.stdout ?? process.stdout;
  const stderr = config.stderr ?? process.stderr;
  const timeoutMs = Number.isFinite(config.exitTimeoutMs) ? config.exitTimeoutMs : DEFAULT_EXIT_TIMEOUT_MS;
  const configDir = typeof config.configDir === 'string' && config.configDir !== ''
    ? config.configDir
    : join(homedir(), '.config', 'dsh-body-cli');

  const finish = (code) => finishExit({ appExit, stdin, restore: null, flush: null, code, timeoutMs, exitFn });

  // 统一异常收尾：诊断经终端安全过滤写 stderr（写入自身失败也不绕过清理），再经
  // finishExit 落地退出码——所有异常分支共用，不在各处置写循环。
  async function diagnoseAndFinish(finishFn, message, error) {
    const detail = stripControlSequences(error instanceof Error ? error.message : String(error));
    try {
      await writeStreamText(stderr, `${message}（${detail}）\n`);
    } catch {
      // stderr 写失败不得绕过清理与退出码落地。
    }
    await finishFn(1);
  }

  const argsProvider = ctx.get('cmdlineArgs');
  let argv;
  try {
    argv = typeof argsProvider?.get === 'function' ? argsProvider.get() : undefined;
  } catch (error) {
    await diagnoseAndFinish(finish, '内部错误：宿主命令行参数读取异常', error);
    return;
  }
  if (!Array.isArray(argv)) {
    await writeStreamText(stderr, '用法错误：宿主未提供命令行参数（cmdlineArgs 缺失或不是数组）\n');
    await finish(2);
    return;
  }

  const cmd = parseCommandArgv(argv);
  const registry = createRegistry(configDir);
  const pageStore = createPageStore(join(configDir, 'pages'));
  const renderers = createRendererRegistry();

  let result;
  try {
    const commandDeps = {
      registry,
      pageStore,
      isTTY: { stdin: stdin.isTTY === true, stdout: stdout.isTTY === true },
      columns: () => (Number.isFinite(stdout.columns) && stdout.columns > 0 ? stdout.columns : 80),
      renderers,
    };
    if (config.env && typeof config.env === 'object') commandDeps.env = config.env;
    const transport = typeof config.transport === 'function'
      ? config.transport
      : (typeof config.updaterTransport === 'function' ? config.updaterTransport : undefined);
    if (typeof transport === 'function') commandDeps.transport = transport;
    const fetchImpl = typeof config.fetchImpl === 'function'
      ? config.fetchImpl
      : (typeof config.updaterFetchImpl === 'function' ? config.updaterFetchImpl : undefined);
    if (typeof fetchImpl === 'function') commandDeps.fetchImpl = fetchImpl;
    result = await runCommand(cmd, commandDeps);
  } catch (error) {
    await diagnoseAndFinish(finish, '内部错误：命令执行异常', error);
    return;
  }

  if (result.enterInteractive !== true) {
    try {
      await writeStreamText(stdout, result.stdout);
      await writeStreamText(stderr, result.stderr);
    } catch (error) {
      await diagnoseAndFinish(finish, '内部错误：输出写入失败', error);
      return;
    }
    await finish(result.exitCode);
    return;
  }

  // 交互式：真实 T7 状态机 + T8 编辑会话。先进 raw，首帧与每键都写帧；
  // 帧写/键处理抛错统一走异常路径，退出码 1，终端照常恢复。
  const terminal = createTerminal({ input: stdin, output: stdout });
  let tui = null;
  const interactiveFinish = (code) => finishExit({
    appExit,
    stdin,
    restore: () => terminal.restore(),
    flush: () => terminal.flush(),
    code,
    timeoutMs,
    exitFn,
  });
  try {
    tui = startTui({
      registry,
      pageStore,
      createEditorSession,
      renderers,
      columns: () => terminal.columns(),
      rows: () => terminal.rows(),
    });
  } catch (error) {
    await diagnoseAndFinish(interactiveFinish, '内部错误：交互界面装配失败', error);
    return;
  }

  let resolveError;
  const errorPromise = new Promise((resolve) => {
    resolveError = resolve;
  });
  let errorSettled = false;
  const onError = (error) => {
    if (errorSettled) return;
    errorSettled = true;
    resolveError({ kind: 'error', error });
  };

  const writeFrame = () => {
    terminal.writeFrame(tui.renderFrame());
  };

  // enterRaw 与首帧同在统一异常收尾内：setRawMode/写侧抛错（终端断开、异常环境）
  // 不得穿透 apply——终端监听清理、stdin 释放与退出码 1 各落地一次。
  try {
    terminal.enterRaw();
    writeFrame();
  } catch (error) {
    onError(error);
  }
  terminal.onInput((key) => {
    if (errorSettled) return;
    try {
      tui.handleKey(key);
      writeFrame();
    } catch (error) {
      onError(error);
    }
  });

  const outcome = await Promise.race([
    tui.done.then((code) => ({ kind: 'exit', code })),
    errorPromise,
  ]);

  // 异常优先：错误与退出同 tick 时竞速顺序不定，渲染/键处理异常一律走诊断路径。
  const effective = errorSettled ? await errorPromise : outcome;

  if (effective.kind === 'error') {
    await diagnoseAndFinish(interactiveFinish, '内部错误：交互界面异常', effective.error);
    return;
  }
  await interactiveFinish(effective.code);
}
