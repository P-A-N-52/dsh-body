import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';

import { apply, finishExit, inject, name } from '../index.js';
import { createRegistry } from '../src/registry.js';

// 合成存档形状对齐上游 snapshot-read/commands 测试的 v3 夹具：checkpoint 校验只认注册字段，
// 探测数据放进 snapshot.parts 内。测试全程只用 os.tmpdir 下的合成数据与假 ctx/IO/退出函数，
// 绝不触达 process.exit、真实终端与真实 ~/.config。
function checkpointFor() {
  return {
    schemaVersion: 3,
    active: true,
    wallTimeMs: 1700000000000,
    snapshot: {
      simulatedSeconds: 378720,
      parts: {
        dragonWings: { fatigueMm: 32.5, folded: false },
        probe: { zero: 0, off: false, nil: null },
      },
    },
    pendingActionIds: [],
    actions: {},
    activeBatch: null,
    lastEffectiveAt: 0,
    notifications: [],
    startup: null,
    bodyDefinition: {
      scripts: ['./modules/counter.mjs'],
      startupScripts: [],
      thermalDefaults: {},
      catchUpMinutes: 0,
      scriptTimeoutMs: 2000,
      moduleIds: ['counter'],
      profile: { weightKg: 55 },
      parameterFiles: {},
    },
  };
}

function tempDir(t, prefix = 'dsh-cli-entry-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
}

function makeInstance(root, instanceName) {
  const dir = join(root, instanceName);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, 'body-state.json'), checkpointFor());
  return join(dir, 'body-state.json');
}

function makeCollector() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  stream.text = () => Buffer.concat(chunks).toString('utf8');
  return stream;
}

function makeThrowingStdout() {
  // 普通对象而非 stream：writeFrame 内部 output.write 同步抛错即渲染异常路径；
  // EventEmitter/Writable 的 write 会被内部缓冲吞掉同步异常，无法驱动该路径。
  return {
    isTTY: true,
    columns: 80,
    rows: 24,
    write() {
      throw new Error('stdout 写失败（测试注入）');
    },
  };
}

// fakeCtx：ctx.get 按名返回注入值、ctx.calls 记录全部调用；stdin/stdout/stderr/exitFn 注入
// 进 apply 第二参 config。TTY 形态可选，setRawMode/pause/destroy 全部进调用记录。
function makeHarness({ argv, tty = false, argvValue } = {}) {
  const calls = [];
  const exitCalls = [];
  const stdin = new PassThrough();
  stdin.isTTY = tty;
  if (tty) {
    stdin.setRawMode = (mode) => {
      calls.push(mode ? 'raw:true' : 'raw:false');
    };
  }
  stdin.pause = () => {
    calls.push('stdin.pause');
    return stdin;
  };
  const destroyOriginal = stdin.destroy.bind(stdin);
  stdin.destroy = (error) => {
    calls.push('stdin.destroy');
    return destroyOriginal(error);
  };
  const stdout = makeCollector();
  stdout.isTTY = tty;
  const stderr = makeCollector();
  const appExit = (code) => {
    calls.push(`appExit:${code}`);
  };
  const exitFn = (code) => {
    exitCalls.push(code);
  };
  const injections = {
    cmdlineArgs: argv === undefined && argvValue === undefined ? undefined : { get: () => (argvValue !== undefined ? argvValue : argv) },
    appExit,
  };
  const ctx = {
    get(injectName) {
      calls.push(`get:${injectName}`);
      return injections[injectName];
    },
    calls,
  };
  return {
    ctx,
    calls,
    exitCalls,
    stdin,
    stdout,
    stderr,
    config(configDir, extra = {}) {
      return { configDir, stdin, stdout, stderr, exitFn, ...extra };
    },
  };
}

function tick() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function framesOf(text) {
  return text.split('\x1b[H\x1b[2J').slice(1);
}

// exitCodeOf：测试助手，内部同样构造 fakeCtx 并以 apply(ctx, {configDir, …假 IO/退出注入})
// 驱动，返回记录到的退出码；exitFn 兜底绝不触发、绝不触达 process.exit。
async function exitCodeOf(argv, configDir) {
  const harness = makeHarness({ argv });
  await apply(harness.ctx, harness.config(configDir));
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.ok(last, 'apply 必须经 appExit 落地退出码');
  assert.equal(harness.exitCalls.length, 0, 'exitFn 兜底不得在测试路径触发');
  return Number(last.split(':')[1]);
}

async function runCli(argv, configDir) {
  const harness = makeHarness({ argv });
  await apply(harness.ctx, harness.config(configDir));
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.ok(last, 'apply 必须经 appExit 落地退出码');
  return {
    code: Number(last.split(':')[1]),
    stdout: harness.stdout.text(),
    stderr: harness.stderr.text(),
    harness,
  };
}

async function runTui(harness, configDir, drive) {
  const applied = apply(harness.ctx, harness.config(configDir));
  await tick();
  await drive(harness);
  await applied;
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.ok(last, 'TUI 退出必须经 appExit 落地');
  return {
    code: Number(last.split(':')[1]),
    text: harness.stdout.text(),
    frames: framesOf(harness.stdout.text()),
    harness,
  };
}

function assertExitSequence(calls, code) {
  const tail = calls.slice(calls.indexOf('raw:false'));
  assert.deepEqual(tail, ['raw:false', 'stdin.pause', 'stdin.destroy', `appExit:${code}`]);
}

test('插件元数据：name 与 inject 声明 cmdlineArgs/appExit', () => {
  assert.equal(name, 'dsh-body-cli');
  assert.deepEqual(inject, ['cmdlineArgs', 'appExit']);
});

// ---------- finishExit 退出契约 ----------

test('finishExit 顺序：restore → await flush → pause → destroy → appExit，exitFn 不先于序列触发', async () => {
  const calls = [];
  const stdin = {
    pause: () => calls.push('pause'),
    destroy: () => calls.push('destroy'),
  };
  const flush = () => new Promise((resolve) => {
    setTimeout(() => {
      calls.push('flush');
      resolve();
    }, 5);
  });
  await finishExit({
    appExit: (code) => calls.push(`appExit:${code}`),
    stdin,
    restore: () => calls.push('restore'),
    flush,
    code: 0,
    timeoutMs: 2000,
    exitFn: () => calls.push('exitFn'),
  });
  assert.deepEqual(calls, ['restore', 'flush', 'pause', 'destroy', 'appExit:0']);
});

test('finishExit 在 flush 迟迟不落地时按 timeoutMs 先幂等释放退出码、再经注入 exitFn 兜底，挂起的 flush 自身不吊住调用方', async () => {
  const calls = [];
  const stdin = {
    pause: () => calls.push('pause'),
    destroy: () => calls.push('destroy'),
  };
  let releaseFlush = null;
  const flush = () => new Promise((resolve) => {
    releaseFlush = () => {
      calls.push('flush-late');
      resolve();
    };
  });
  const finished = finishExit({
    appExit: (code) => calls.push(`appExit:${code}`),
    stdin,
    restore: () => calls.push('restore'),
    flush,
    code: 0,
    timeoutMs: 30,
    exitFn: (code) => calls.push(`exitFn:${code}`),
  });
  // 限时一到：先幂等 releaseAndExit（pause/destroy/appExit）再 exitFn 兜底——
  // 真实 process.exit 不返回，顺序颠倒会让释放与退出码永远跑不到。
  await finished;
  assert.deepEqual(calls, ['restore', 'pause', 'destroy', 'appExit:0', 'exitFn:0']);
  // 迟到的 flush 落地后不再重复触发释放与 appExit（幂等一次性）。
  releaseFlush();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.deepEqual(calls, ['restore', 'pause', 'destroy', 'appExit:0', 'exitFn:0', 'flush-late']);
});

test('finishExit 兜底计时器 unref：不吊住宿主 runner', async (t) => {
  const unrefed = [];
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const timer = originalSetTimeout(fn, ms, ...args);
    const originalUnref = timer.unref.bind(timer);
    timer.unref = () => {
      if (ms === 37) unrefed.push(ms);
      originalUnref();
      return timer;
    };
    return timer;
  };
  t.after(() => {
    globalThis.setTimeout = originalSetTimeout;
  });
  await finishExit({
    appExit: () => {},
    stdin: { pause: () => {}, destroy: () => {} },
    restore: () => {},
    flush: async () => {},
    code: 0,
    timeoutMs: 37,
    exitFn: () => {},
  });
  assert.deepEqual(unrefed, [37]);
});

test('finishExit 清理步骤抛错仍走完后序步骤并落地退出码（异常防挂起）', async () => {
  const calls = [];
  await finishExit({
    appExit: (code) => calls.push(`appExit:${code}`),
    stdin: {
      pause: () => calls.push('pause'),
      destroy: () => {
        throw new Error('destroy boom');
      },
    },
    restore: () => {
      throw new Error('restore boom');
    },
    flush: async () => calls.push('flush'),
    code: 1,
    timeoutMs: 500,
    exitFn: () => {},
  });
  assert.deepEqual(calls, ['flush', 'pause', 'appExit:1']);
});

test('finishExit 缺 stdin/restore/flush 时仍安全落地退出码', async () => {
  const calls = [];
  await finishExit({
    appExit: (code) => calls.push(`appExit:${code}`),
    code: 4,
    timeoutMs: 500,
    exitFn: () => {},
  });
  assert.deepEqual(calls, ['appExit:4']);
});

// ---------- 非交互 CLI 路径 ----------

test('缺失 cmdlineArgs 即用法错误退出码 2，绝不回退 process.argv', async (t) => {
  const dir = tempDir(t);
  const code = await exitCodeOf(undefined, dir);
  assert.equal(code, 2);
});

test('cmdlineArgs.get() 返回非数组按用法错误 2 处理', async (t) => {
  const dir = tempDir(t);
  const harness = makeHarness({ argvValue: 'not-an-array' });
  await apply(harness.ctx, harness.config(dir));
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.equal(last, 'appExit:2');
});

test('已有存档的 list bodies 成功 → 0，输出含身体与启停开关', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const code = await exitCodeOf(['list', 'bodies', '--instance', 'a'], dir);
  assert.equal(code, 0);
  const run = await runCli(['list', 'bodies', '--instance', 'a'], dir);
  assert.equal(run.stderr, '');
  assert.match(run.stdout, /main/);
  assert.match(run.stdout, /启停:开/);
});

test('list bodies 缺 --instance → 用法码 2', async (t) => {
  const dir = tempDir(t);
  const code = await exitCodeOf(['list', 'bodies'], dir);
  assert.equal(code, 2);
  const run = await runCli(['list', 'bodies'], dir);
  assert.match(run.stderr, /用法/);
});

test('pages/<id>.json 结构非法 → 配置码 4，先读档后读页面', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  mkdirSync(join(dir, 'pages'), { recursive: true });
  writeFileSync(join(dir, 'pages', 'wing-care.json'), '{broken json');
  assert.equal(await exitCodeOf(['page', 'wing-care', '--instance', 'a', '--body', 'main'], dir), 4);
});

test('page 缺 --body/--instance → 用法码 2', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  assert.equal(await exitCodeOf(['page', 'wing-care', '--instance', 'a'], dir), 2);
});

test('存档缺失的实例 list bodies → 读档码 3', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath: join(root, 'no-such', 'body-state.json') });
  assert.equal(await exitCodeOf(['list', 'bodies', '--instance', 'a'], dir), 3);
});

test('add/remove 经 CLI 落进真实注册表，list instances 回读一致', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-x');
  const dir = join(root, 'cli-config');
  assert.equal(await exitCodeOf(['add', 'inst-x', '--state', statePath], dir), 0);
  const entries = createRegistry(dir).listInstances();
  assert.deepEqual(entries, [{ id: 'inst-x', statePath }]);
  const run = await runCli(['list', 'instances'], dir);
  assert.equal(run.code, 0);
  assert.match(run.stdout, /inst-x/);
  assert.equal(await exitCodeOf(['remove', 'inst-x'], dir), 0);
  assert.deepEqual(createRegistry(dir).listInstances(), []);
});

test('重复 add 同一 id → 用法码 2；add 相对路径 → 用法码 2', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-x');
  const dir = join(root, 'cli-config');
  assert.equal(await exitCodeOf(['add', 'inst-x', '--state', statePath], dir), 0);
  assert.equal(await exitCodeOf(['add', 'inst-x', '--state', statePath], dir), 2);
  assert.equal(await exitCodeOf(['add', 'inst-y', '--state', 'relative.json'], dir), 2);
});

test('add 非法实例 id → 用法/目标码 2，有诊断且注册表零写入', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-x');
  const dir = join(root, 'cli-config');
  const run = await runCli(['add', 'bad id!', '--state', statePath], dir);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /非法实例 id/);
  assert.equal(existsSync(join(dir, 'instances.json')), false, '非法 id 不得在注册表落任何内容');
});

test('未知旗标与未知命令 → 用法码 2', async (t) => {
  const dir = tempDir(t);
  assert.equal(await exitCodeOf(['list', 'instances', '--bogus', 'x'], dir), 2);
  assert.equal(await exitCodeOf(['frobnicate'], dir), 2);
});

test('裸命令非 TTY 不挂起：stderr 提示用法并以退出码 2 结束', async (t) => {
  const dir = tempDir(t);
  const run = await runCli([], dir);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /交互式终端/);
});

test('裸命令半 TTY（stdin 是 stdout 不是）同样用法码 2 不进入界面', async (t) => {
  const dir = tempDir(t);
  const harness = makeHarness({ argv: [] });
  harness.stdin.isTTY = true;
  harness.stdin.setRawMode = () => {};
  harness.stdout.isTTY = false;
  await apply(harness.ctx, harness.config(dir));
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.equal(last, 'appExit:2');
  assert.ok(!harness.calls.includes('raw:true'));
});

test('stdout 通道只写结果文本，stderr 通道只写诊断，互不串流', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const ok = await runCli(['list', 'bodies', '--instance', 'a'], dir);
  assert.equal(ok.stderr, '');
  assert.ok(ok.stdout.length > 0);
  const bad = await runCli(['list', 'bodies'], dir);
  assert.equal(bad.stdout, '');
  assert.ok(bad.stderr.length > 0);
});

// ---------- 交互式 TUI 接线（真实 T1–T8 装配、模拟字节驱动） ----------

test('TUI：首帧即写、每键写帧，q 退出 0 且终端恢复顺序正确', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const harness = makeHarness({ argv: [], tty: true });
  const result = await runTui(harness, dir, async ({ stdin }) => {
    stdin.write('q');
  });
  assert.equal(result.code, 0);
  assert.ok(result.frames.length >= 2, `首帧与按键帧都应落盘，实得 ${result.frames.length}`);
  assert.match(result.frames[0], /a/);
  assert.deepEqual(
    harness.calls.filter((entry) => entry.startsWith('raw:')),
    ['raw:true', 'raw:false'],
  );
  assertExitSequence(harness.calls, 0);
  assert.equal(harness.exitCalls.length, 0);
});

test('TUI：Ctrl+C 干净退出 130，实例存档字节零改动', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const before = readFileSync(statePath);
  const harness = makeHarness({ argv: [], tty: true });
  const result = await runTui(harness, dir, async ({ stdin }) => {
    stdin.write('\x03');
  });
  assert.equal(result.code, 130);
  assertExitSequence(harness.calls, 130);
  assert.deepEqual(readFileSync(statePath), before);
});

test('TUI：stdin EOF 取消退出 130，最后一帧给出取消提示且不写入任何页面', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const harness = makeHarness({ argv: [], tty: true });
  const result = await runTui(harness, dir, async ({ stdin }) => {
    stdin.write('n'); // 进入新建页输入模式，EOF 时编辑在途
    stdin.write('zz-eof');
    stdin.end();
  });
  assert.equal(result.code, 130);
  const lastFrame = result.frames.at(-1);
  assert.match(lastFrame, /EOF|取消/);
  assert.equal(existsSync(join(dir, 'pages', 'zz-eof.json')), false);
  assertExitSequence(harness.calls, 130);
});

test('TUI：复制内置页 → 改标题（多字节输入）→ Ctrl+S 保存 → EOF 退出，落盘页面与权限正确', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const harness = makeHarness({ argv: [], tty: true });
  const result = await runTui(harness, dir, async ({ stdin }) => {
    // 页面屏首行是内置概览；e 复制 → 输入新 id → t 编辑标题 → 回车 → Ctrl+S 保存 → EOF 收尾
    stdin.write('e');
    stdin.write('zz-copy');
    stdin.write('\r');
    stdin.write('t');
    stdin.write('\x7f\x7f'); // 编辑标题预填「概览」：先退格清空再输入多字节新标题
    stdin.write('我的概览');
    stdin.write('\r');
    stdin.write('\x13');
    stdin.end();
    await tick();
  });
  assert.equal(result.code, 130, 'EOF 收尾按设计取消退出 130（保存已落盘，退出不再写入）');
  assertExitSequence(harness.calls, 130);
  const pageFile = join(dir, 'pages', 'zz-copy.json');
  assert.equal(existsSync(pageFile), true, 'Ctrl+S 保存应落盘 pages/zz-copy.json');
  const saved = JSON.parse(readFileSync(pageFile, 'utf8'));
  assert.equal(saved.title, '我的概览');
  assert.ok(Array.isArray(saved.items) && saved.items.length >= 5, '复制自内置概览的条目应保留');
  assert.equal((statSync(pageFile).mode & 0o777).toString(8), '600');
  // 写入边界：实例存档目录不出现任何新文件，存档字节不变
  assert.deepEqual(
    existsSync(join(root, 'inst-a', 'body-state.json.tmp')),
    false,
  );
});

test('TUI：脏草稿 Ctrl+C 弹未保存保护，选择放弃后退出 130 且零写入', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const harness = makeHarness({ argv: [], tty: true });
  const result = await runTui(harness, dir, async ({ stdin }) => {
    stdin.write('e');
    stdin.write('zz-discard');
    stdin.write('\r');
    stdin.write('t');
    stdin.write('改过的标题');
    stdin.write('\r');
    stdin.write('\x03'); // 脏草稿 Ctrl+C → 未保存模态，默认「继续编辑」
    stdin.write('\x1b[A'); // 上移到「放弃改动」
    stdin.write('\r');
    await tick();
  });
  assert.equal(result.code, 130);
  assert.equal(existsSync(join(dir, 'pages', 'zz-discard.json')), false, '放弃改动必须零写入');
  assertExitSequence(harness.calls, 130);
});

test('TUI：注册表损坏进入配置错误屏，q 退出 4，帧内如实提示 instances.json', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'instances.json'), '{broken json');
  const harness = makeHarness({ argv: [], tty: true });
  const result = await runTui(harness, dir, async ({ stdin }) => {
    stdin.write('q');
  });
  assert.equal(result.code, 4);
  assert.match(result.frames[0], /注册表|instances\.json/);
  assertExitSequence(harness.calls, 4);
});

test('TUI：渲染输出抛错走异常路径，stderr 诊断并以退出码 1 收尾，终端照常恢复', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const harness = makeHarness({ argv: [], tty: true });
  const throwingStdout = makeThrowingStdout();
  // writeFrame 同步抛错时 terminal 内部留有一枚永不落地的待写 Promise：
  // exitTimeoutMs 注入小值，验证限时兜底让 apply 照常结束而不是挂起。
  const applied = apply(harness.ctx, harness.config(dir, { stdout: throwingStdout, exitTimeoutMs: 50 }));
  await tick();
  harness.stdin.write('q');
  await applied;
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.equal(last, 'appExit:1');
  assert.match(harness.stderr.text(), /内部错误/);
  assertExitSequence(harness.calls, 1);
});

test('enterRaw（setRawMode(true)）抛错不逃逸 apply：诊断、清理与退出码 1 统一收尾', async (t) => {
  const root = tempDir(t);
  const statePath = makeInstance(root, 'inst-a');
  const dir = join(root, 'cli-config');
  createRegistry(dir).addInstance({ id: 'a', statePath });
  const harness = makeHarness({ argv: [], tty: true });
  harness.stdin.setRawMode = (mode) => {
    harness.calls.push(mode ? 'raw:true' : 'raw:false');
    if (mode) throw new Error('setRawMode boom');
  };
  let escaped = null;
  try {
    await apply(harness.ctx, harness.config(dir));
  } catch (error) {
    escaped = error;
  }
  assert.equal(escaped, null, 'enterRaw 异常不得穿透 apply');
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.equal(last, 'appExit:1');
  assert.match(harness.stderr.text(), /内部错误/);
  // 终端清理、stdin 释放与退出码各一次，且退出码收尾。
  assert.ok(harness.calls.includes('stdin.pause'));
  assert.ok(harness.calls.includes('stdin.destroy'));
  assert.equal(harness.calls.at(-1), 'appExit:1');
});

test('cmdlineArgs.get() 自身抛错归内部错误 1，stderr 过滤控制序列且清理不绕过', async (t) => {
  const dir = tempDir(t);
  const harness = makeHarness({ argv: [] });
  harness.ctx.get = (injectName) => {
    harness.calls.push(`get:${injectName}`);
    if (injectName === 'cmdlineArgs') {
      return {
        get() {
          throw new Error('boom\x1b[31m-injected');
        },
      };
    }
    if (injectName === 'appExit') {
      return (code) => harness.calls.push(`appExit:${code}`);
    }
    return undefined;
  };
  let escaped = null;
  try {
    await apply(harness.ctx, harness.config(dir));
  } catch (error) {
    escaped = error;
  }
  assert.equal(escaped, null, 'cmdlineArgs.get 异常不得穿透 apply');
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.equal(last, 'appExit:1');
  const errText = harness.stderr.text();
  assert.match(errText, /内部错误/);
  assert.ok(!errText.includes('\x1b'), 'stderr 诊断必须过滤终端控制序列');
});

test('stderr 诊断写入自身抛错时仍走完释放与退出码，不绕过统一收尾', async (t) => {
  const dir = tempDir(t);
  const harness = makeHarness({ argv: [] });
  harness.ctx.get = (injectName) => {
    harness.calls.push(`get:${injectName}`);
    if (injectName === 'cmdlineArgs') {
      return {
        get() {
          throw new Error('boom');
        },
      };
    }
    if (injectName === 'appExit') {
      return (code) => harness.calls.push(`appExit:${code}`);
    }
    return undefined;
  };
  const throwingStderr = {
    write() {
      throw new Error('stderr boom');
    },
  };
  let escaped = null;
  try {
    await apply(harness.ctx, harness.config(dir, { stderr: throwingStderr }));
  } catch (error) {
    escaped = error;
  }
  assert.equal(escaped, null);
  assert.equal(harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1), 'appExit:1');
  assert.ok(harness.calls.includes('stdin.pause'));
  assert.ok(harness.calls.includes('stdin.destroy'));
});
