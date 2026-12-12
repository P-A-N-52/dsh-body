import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCommandArgv, runCommand } from '../src/commands.js';
import { createPageStore } from '../src/page-store.js';
import { displayWidth } from '../src/text-safe.js';

// 合成存档形状对齐 snapshot-read.test.mjs 的 v3 夹具：checkpoint 校验只认注册字段，
// 探测用数据一律放进 snapshot.parts.probe 内，不新增顶层私有键。
// sensations.note 混入 ESC/CSI 与 8 位 C1（\x9b CSI、\x9d OSC、\x9c ST）控制字符：
// 文本通道必须剥离，JSON 通道必须以合法转义保真往返。
const CSI = 'csitext\x1b[31mred\x9bcsi8\x9dosc8\x9c';
const ZERO = 0;

function checkpointFor() {
  return {
    schemaVersion: 3,
    active: true,
    wallTimeMs: 1700000000000,
    snapshot: {
      simulatedSeconds: 378720,
      parts: {
        dragonWings: {
          fatigueMm: 32.5,
          folded: false,
          sensations: { note: CSI },
        },
        stomach: {
          volumeMl: 420,
        },
        probe: {
          zero: ZERO,
          off: false,
          nil: null,
        },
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

let root;
let rootA;
let rootB;
let rootC;
let pagesDir;
let files;
let instances;
let deps;

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
}

function makeRegistry(entries) {
  return {
    listInstances: () => entries.map((entry) => ({ ...entry })),
    addInstance(entry) {
      if (entries.some((existing) => existing.id === entry.id)) {
        throw new Error(`实例 ${entry.id} 重复登记`);
      }
      entries.push({ ...entry });
    },
    removeInstance(id) {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index === -1) throw new Error(`实例 ${id} 不存在`);
      entries.splice(index, 1);
    },
  };
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-body-commands-'));

  rootA = join(root, 'inst-a');
  mkdirSync(rootA);
  writeJson(join(rootA, 'body-state.json'), checkpointFor());

  rootB = join(root, 'inst-b');
  mkdirSync(rootB);
  mkdirSync(join(rootB, 'bodies', 'main'), { recursive: true });
  mkdirSync(join(rootB, 'bodies', 'beta'), { recursive: true });
  writeJson(join(rootB, 'body-state.json'), checkpointFor());
  writeJson(join(rootB, 'bodies', 'main', 'body-state.json'), checkpointFor());
  writeFileSync(join(rootB, 'bodies', 'beta', 'body-state.json'), '{not json');
  writeJson(join(rootB, 'bodies.json'), {
    default: 'main',
    bodies: { main: {}, beta: {} },
  });

  rootC = join(root, 'inst-c');
  mkdirSync(rootC);
  writeJson(join(rootC, 'body-state.json'), checkpointFor());
  writeFileSync(join(rootC, 'bodies.json'), '{broken bodies config');

  pagesDir = join(root, 'pages');
  mkdirSync(pagesDir);
  writeJson(join(pagesDir, 'probe-page.json'), {
    title: '探测页',
    items: [
      { pointer: '/active', label: '启停', renderer: 'badge', order: 1 },
      { pointer: '/snapshot/parts/probe/zero', label: '零值', order: 2 },
      { pointer: '/snapshot/parts/probe/off', label: '假值', order: 3 },
      { pointer: '/snapshot/parts/probe/nil', label: '空值', order: 4 },
      { pointer: '/absent', label: '缺席', order: 5 },
      { pointer: '/bad~2', label: '坏指针', order: 6 },
      { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '疲劳', order: 7, visible: false },
    ],
  });
  writeFileSync(join(pagesDir, 'corrupt-page.json'), '{not json');
  writeJson(join(pagesDir, 'bad-structure.json'), { title: 5, items: [] });
  writeJson(join(pagesDir, 'csi-title.json'), { title: `标题\x1b[31m`, items: [] });
  writeJson(join(pagesDir, 'mixed-items.json'), {
    title: '混合',
    items: [
      { pointer: '/active', label: '启停' },
      { pointer: '/bad~2', label: '坏指针' },
      { pointer: '/absent', label: '缺席' },
    ],
  });
  writeJson(join(pagesDir, 'precision-bad.json'), {
    title: '坏精度',
    items: [
      { pointer: '/active', label: '启停', precision: -3 },
    ],
  });

  files = {
    missing: join(root, 'missing-instance', 'body-state.json'),
  };

  instances = [
    { id: 'a', statePath: join(rootA, 'body-state.json') },
    { id: 'b', statePath: join(rootB, 'body-state.json') },
    { id: 'c', statePath: join(rootC, 'body-state.json') },
    { id: 'gone', statePath: files.missing },
  ];

  deps = {
    registry: makeRegistry(instances.map((entry) => ({ ...entry }))),
    pageStore: createPageStore(pagesDir),
    isTTY: { stdin: false, stdout: false },
    columns: () => 80,
  };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function cmd(argv) {
  return parseCommandArgv(argv);
}

function run(argv, extraDeps = {}) {
  return runCommand(cmd(argv), { ...deps, ...extraDeps });
}

function pageCmd(argv) {
  return run(['page', 'probe-page', '--instance', 'a', '--body', 'main', ...argv]);
}

// ---------- parseCommandArgv ----------

test('status is an alias of the overview builtin page', () => {
  const parsed = cmd(['status', '--instance', 'a', '--body', 'main']);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.command, 'page');
  assert.equal(parsed.pageId, 'overview');
  assert.equal(parsed.instanceId, 'a');
  assert.equal(parsed.bodyId, 'main');
});

test('overview notifications and actions normalize to page with builtin ids', () => {
  for (const id of ['overview', 'notifications', 'actions']) {
    const parsed = cmd([id, '--instance', 'a', '--body', 'main']);
    assert.equal([parsed.command, parsed.pageId, parsed.error === undefined].join(), `page,${id},true`, id);
  }
});

test('--json is equivalent before and after the subcommand', () => {
  const beforePos = cmd(['--json', 'page', 'overview', '--instance', 'a', '--body', 'main']);
  const afterPos = cmd(['page', 'overview', '--instance', 'a', '--body', 'main', '--json']);
  assert.equal([beforePos.json, afterPos.json, beforePos.command, afterPos.command].join(), 'true,true,page,page');
  assert.equal(cmd(['list', 'instances', '--json']).json, true);
});

test('bare argv parses as interactive without error', () => {
  const parsed = cmd([]);
  assert.equal([parsed.command, parsed.json, parsed.error === undefined].join(), 'interactive,false,true');
});

test('strict flags: duplicates other than --map are rejected', () => {
  for (const argv of [
    ['--json', '--json', 'list', 'instances'],
    ['page', 'x', '--instance', 'a', '--instance', 'b'],
    ['page', 'x', '--instance', 'a', '--body', 'm', '--body', 'n'],
    ['add', 'x', '--state', '/a', '--state', '/b'],
    ['add', 'x', '--state', '/a', '--host-cwd', '/h1', '--host-cwd', '/h2'],
  ]) {
    assert.match(cmd(argv).error ?? '', /重复|duplicate/i, argv.join(' '));
  }
});

test('strict flags: unknown flags and missing values are rejected', () => {
  assert.match(cmd(['page', 'x', '--instance', 'a', '--body', 'm', '--bogus']).error ?? '', /--bogus/);
  assert.match(cmd(['page', 'x', '--instance']).error ?? '', /值|value/i);
  assert.match(cmd(['add', 'x', '--state']).error ?? '', /值|value/i);
});

test('repeated --map is allowed and split into hostPrefix/localDir pairs', () => {
  const parsed = cmd(['add', 'x', '--state', '/abs/root.json', '--map', '/h1=/l1', '--map', '/h2=/l2']);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.command, 'add');
  assert.deepEqual(parsed.addArgs.pathMappings, [
    { hostPrefix: '/h1', localDir: '/l1' },
    { hostPrefix: '/h2', localDir: '/l2' },
  ]);
  assert.equal(parsed.addArgs.hostCwd, undefined);
});

test('add requires --state absolute, --host-cwd absolute, and well-formed --map', () => {
  assert.match(cmd(['add', 'x']).error ?? '', /--state/);
  assert.match(cmd(['add', 'x', '--state', 'relative.json']).error ?? '', /绝对/);
  assert.match(cmd(['add', 'x', '--state', '/abs.json', '--host-cwd', 'rel/dir']).error ?? '', /绝对/);
  for (const map of ['noequals', '/h=', '=/l', '/h=rel/dir']) {
    assert.ok(cmd(['add', 'x', '--state', '/abs.json', '--map', map]).error !== undefined, map);
  }
});

test('parse-level usage errors per command surface', () => {
  assert.ok(cmd(['list']).error !== undefined);
  assert.ok(cmd(['list', 'bogus']).error !== undefined);
  assert.ok(cmd(['list', 'instances', '--instance', 'a']).error !== undefined);
  assert.ok(cmd(['list', 'instances', '--body', 'm']).error !== undefined);
  assert.ok(cmd(['list', 'bodies']).error !== undefined); // 只接 --instance，缺失即用法错误
  assert.ok(cmd(['list', 'bodies', '--instance', 'a', '--body', 'm']).error !== undefined);
  assert.ok(cmd(['boguscmd']).error !== undefined);
  assert.ok(cmd(['status', '--instance', 'a']).error !== undefined); // 缺 --body
  assert.ok(cmd(['status', '--body', 'm']).error !== undefined); // 缺 --instance
  assert.ok(cmd(['page', '--instance', 'a', '--body', 'm']).error !== undefined); // 缺页面 id
  assert.ok(cmd(['page', 'x', 'y', '--instance', 'a', '--body', 'm']).error !== undefined); // 多余位置参数
  assert.ok(cmd(['browse']).error !== undefined);
  assert.ok(cmd(['remove']).error !== undefined);
  assert.ok(cmd(['remove', 'a', 'b']).error !== undefined);
  assert.ok(cmd(['add', 'x', '--json', '--state', '/abs.json']).error !== undefined); // add 无 JSON 输出
  assert.ok(cmd(['--json']).error !== undefined); // 裸命令无 JSON 输出
  assert.ok(cmd(['extra', 'args', 'here']).error !== undefined);
});

// ---------- runCommand: 用法/定位/读档/配置错误码 ----------

test('usage target read and config failures map to exit codes 2 3 4', () => {
  const cmdMissingBody = run(['page', 'probe-page', '--instance', 'a', '--body', 'nope']);
  const cmdMissingFile = run(['page', 'probe-page', '--instance', 'gone', '--body', 'main']);
  const cmdCorruptPage = run(['page', 'corrupt-page', '--instance', 'a', '--body', 'main']);
  assert.equal([cmdMissingBody.exitCode, cmdMissingFile.exitCode, cmdCorruptPage.exitCode].join(), '2,3,4');
  assert.equal(cmd(['page', 'probe-page', '--instance']).error !== undefined, true);
  assert.equal(run(['page', 'probe-page', '--instance', 'noinst', '--body', 'main']).exitCode, 2);
  assert.equal(run(['status', '--instance', 'a']).exitCode, 2);
  assert.equal(run(['boguscmd']).exitCode, 2);
});

test('parse errors from parseCommandArgv are surfaced by runCommand with exit code 2', () => {
  const result = runCommand(cmd(['--json', '--json', 'list', 'instances']), deps);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /重复|用法/);
});

test('same-named bodies across instances require explicit instance selection', () => {
  // --instance 与 --body 同时显式指定是硬规则；只给 --body 即用法错误 2，跨实例无静默回退
  const ambiguous = run(['page', 'probe-page', '--body', 'main']);
  assert.equal(ambiguous.exitCode, 2);
  assert.equal(run(['page', 'probe-page', '--instance', 'b', '--body', 'main']).exitCode, 0);
  assert.equal(run(['page', 'probe-page', '--instance', 'a', '--body', 'beta']).exitCode, 2);
});

test('read failure precedes page config failure: exit 3 not 4', () => {
  // 实例 b 的 beta 存档损坏 + 页面配置同时损坏 → 先定位读档 3 再读页面配置 4
  const both = run(['page', 'corrupt-page', '--instance', 'b', '--body', 'beta']);
  assert.equal(both.exitCode, 3);
  const configOnly = run(['page', 'corrupt-page', '--instance', 'b', '--body', 'main']);
  assert.equal(configOnly.exitCode, 4);
  const badStructure = run(['page', 'bad-structure', '--instance', 'a', '--body', 'main']);
  assert.equal(badStructure.exitCode, 4);
  assert.equal(run(['page', 'no-such-page', '--instance', 'a', '--body', 'main']).exitCode, 2);
});

test('corrupt registry surfaces as config error exit 4 across commands', () => {
  const broken = {
    listInstances() {
      throw new Error('Invalid instances.json: not json');
    },
    addInstance() {},
    removeInstance() {},
  };
  const badDeps = { ...deps, registry: broken };
  assert.equal(runCommand(cmd(['list', 'instances']), badDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['page', 'probe-page', '--instance', 'a', '--body', 'main']), badDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['add', 'new', '--state', '/abs.json']), badDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['remove', 'a']), badDeps).exitCode, 4);
});

// ---------- runCommand: --json 求值管道 ----------

test('json output projects three-state evaluation with faithful values', () => {
  const result = pageCmd(['--json']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, '');
  const out = JSON.parse(result.stdout);
  const pick = (pointer) => out.items.find((item) => item.pointer === pointer);
  assert.equal(out.page, 'probe-page');
  assert.equal(out.target.body, 'main');
  assert.equal(out.target.instance, 'a');
  assert.equal(typeof out.target.statePath, 'string');
  assert.equal(typeof out.mtimeMs, 'number');
  assert.equal(['verified', 'unknown'].includes(out.consistency), true);

  assert.equal([pick('/active').found, pick('/active').value, pick('/snapshot/parts/probe/zero').value].join(), 'true,true,0');
  assert.equal([
    pick('/snapshot/parts/probe/off').value === false && pick('/snapshot/parts/probe/off').found,
    pick('/snapshot/parts/probe/nil').value === null && pick('/snapshot/parts/probe/nil').found,
  ].join(), 'true,true');
  assert.equal([pick('/absent').found, 'value' in pick('/bad~2'), 'error' in pick('/bad~2')].join(), 'false,false,true');
  assert.equal('value' in pick('/absent'), false);

  // 隐藏条目照常求值输出（visible:false 只是 TUI 渲染层行为）
  const hidden = pick('/snapshot/parts/dragonWings/fatigueMm');
  assert.equal([hidden.found, hidden.value, hidden.visible].join(), 'true,32.5,false');
});

test('json keeps types: arrays objects and null distinct from missing', () => {
  const result = run(['notifications', '--instance', 'a', '--body', 'main', '--json']);
  assert.equal(result.exitCode, 0);
  const out = JSON.parse(result.stdout);
  assert.equal(out.page, 'notifications');
  const item = out.items.find((entry) => entry.pointer === '/notifications');
  assert.equal([item.found, Array.isArray(item.value), item.value.length].join(), 'true,true,0');

  const actions = JSON.parse(run(['actions', '--instance', 'a', '--body', 'main', '--json']).stdout);
  const batch = actions.items.find((entry) => entry.pointer === '/activeBatch');
  assert.equal([batch.found, batch.value === null].join(), 'true,true'); // null 命中不冒充缺失
  const table = actions.items.find((entry) => entry.pointer === '/actions');
  assert.equal([typeof table.value, table.found].join(), 'object,true');

  const overview = JSON.parse(run(['status', '--instance', 'a', '--body', 'main', '--json']).stdout);
  assert.equal(overview.page, 'overview'); // status 别名输出归一页面 id
  const parts = overview.items.find((entry) => entry.pointer === '/snapshot/parts');
  assert.equal([parts.found, typeof parts.value.dragonWings, parts.value.probe.zero].join(), 'true,object,0');
  // JSON 保真：值原样携带，不做终端剥离
  assert.equal(parts.value.dragonWings.sensations.note, CSI);
});

test('text output shares the same evaluation pipeline as json', () => {
  const result = run(['status', '--instance', 'a', '--body', 'main']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /仿真秒/);
  assert.match(result.stdout, /启停开关/);
  // 输出复述目标三元组（实例/身体），头部与正文均无控制序列
  assert.match(result.stdout, /a/);
  assert.match(result.stdout, /main/);
  assert.equal(/\x1b/.test(result.stdout), false);
  // 文本与 JSON 是同一份求值：同一目标的 JSON 值与文本内容同源
  const json = JSON.parse(run(['status', '--instance', 'a', '--body', 'main', '--json']).stdout);
  const sim = json.items.find((entry) => entry.pointer === '/snapshot/simulatedSeconds');
  assert.equal(sim.value, 378720);
  assert.match(result.stdout, /378720/);
});

test('json stdout escapes DEL and C1 controls while parse round-trips faithfully', () => {
  // C0 由 JSON.stringify 转义保护；U+007F-U+009F（8 位 CSI/OSC/ST）必须以合法 Unicode 转义输出，
  // stdout 无裸控制字符、JSON.parse 往返保真原值
  for (const argv of [
    ['status', '--instance', 'a', '--body', 'main', '--json'],
    ['browse', '--instance', 'a', '--body', 'main', '--json'],
    ['page', 'probe-page', '--instance', 'a', '--body', 'main', '--json'],
  ]) {
    const result = run(argv);
    assert.equal(result.exitCode, 0, argv.join(' '));
    assert.equal(result.stdout.includes('\x9b'), false, 'raw 8-bit CSI in stdout: ' + argv.join(' '));
    assert.equal(result.stdout.includes('\x9d'), false, 'raw 8-bit OSC in stdout: ' + argv.join(' '));
    assert.equal(result.stdout.includes('\x9c'), false, 'raw 8-bit ST in stdout: ' + argv.join(' '));
    assert.equal(/[\x7f-\x9f]/.test(result.stdout), false, 'DEL/C1 in stdout: ' + argv.join(' '));
  }
  const overview = JSON.parse(run(['status', '--instance', 'a', '--body', 'main', '--json']).stdout);
  const parts = overview.items.find((entry) => entry.pointer === '/snapshot/parts');
  assert.equal(parts.value.dragonWings.sensations.note, CSI); // 含 C1 的原值保真往返
  const browse = JSON.parse(run(['browse', '--instance', 'a', '--body', 'main', '--json']).stdout);
  assert.equal(browse.checkpoint.snapshot.parts.dragonWings.sensations.note, CSI);
});

test('stderr is stripped of control sequences for read failures', () => {
  // 错误文案混入控制序列时 stderr 也必须剥离：缺失存档的路径含 CSI 目录名
  const csiDir = join(root, 'csi-\x1b[31mdir');
  mkdirSync(csiDir);
  const csiDeps = {
    ...deps,
    registry: makeRegistry([{ id: 'csi', statePath: join(csiDir, 'body-state.json') }]),
  };
  const result = runCommand(cmd(['page', 'probe-page', '--instance', 'csi', '--body', 'main']), csiDeps);
  assert.equal(result.exitCode, 3);
  assert.equal(/\x1b/.test(result.stderr), false);
  assert.equal(result.stdout, '');
});

// ---------- 裸命令 TTY 交接 ----------

test('bare command hands off to interactive only when both streams are TTY', () => {
  const tty = runCommand(cmd([]), { ...deps, isTTY: { stdin: true, stdout: true } });
  assert.equal([tty.enterInteractive, tty.exitCode].join(), 'true,0');

  const nonTty = runCommand(cmd([]), { ...deps, isTTY: { stdin: false, stdout: false } });
  assert.equal(nonTty.exitCode, 2);
  assert.equal(nonTty.enterInteractive === true, false);
  assert.match(nonTty.stderr, /用法|usage|add/i);

  const half = runCommand(cmd([]), { ...deps, isTTY: { stdin: true, stdout: false } });
  assert.equal(half.exitCode, 2);
});

// ---------- list instances / list bodies ----------

test('list bodies renders active mtime simulation parts and schema', () => {
  const result = run(['list', 'bodies', '--instance', 'a']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /main/);
  assert.match(result.stdout, /开/); // active: true → 启停开
  assert.match(result.stdout, /4d 09:12/); // 378720 秒 = 4 天 9 小时 12 分
  assert.match(result.stdout, /3 部位/);
  assert.match(result.stdout, /v3/);
  assert.equal(/\x1b/.test(result.stdout), false);

  const json = JSON.parse(run(['list', 'bodies', '--instance', 'a', '--json']).stdout);
  assert.equal(Array.isArray(json), true);
  const main = json.find((row) => row.body === 'main');
  assert.equal([main.active, main.schemaVersion, main.simulatedSeconds, main.partsCount].join(), 'true,3,378720,3');
  assert.equal(typeof main.mtimeMs, 'number');
  assert.equal('readError' in main, false);
});

test('single body failure is isolated in list bodies and exit aggregates', () => {
  const result = run(['list', 'bodies', '--instance', 'b']);
  assert.equal(result.exitCode, 3); // beta 损坏如实标注，main 与根继承部位照常呈现
  assert.match(result.stdout, /main/);
  assert.equal(/\x1b/.test(result.stdout), false);

  const json = JSON.parse(run(['list', 'bodies', '--instance', 'b', '--json']).stdout);
  const beta = json.find((row) => row.body === 'beta');
  const main = json.find((row) => row.body === 'main');
  assert.equal(beta.readError.kind, 'corrupt');
  assert.equal(main.simulatedSeconds, 378720);

  const clean = run(['list', 'bodies', '--instance', 'a']);
  assert.equal(clean.exitCode, 0);
  assert.equal(run(['list', 'bodies']).exitCode, 2);
  assert.equal(run(['list', 'bodies', '--instance', 'noinst']).exitCode, 2);
  assert.equal(run(['list', 'bodies', '--instance', 'gone']).exitCode, 3);
  assert.equal(run(['list', 'bodies', '--instance', 'c']).exitCode, 4); // bodies.json 非法属配置错误，不回退
});

test('list instances reports registration source body counts and snapshot status', () => {
  const result = run(['list', 'instances']);
  // c 定位配置错误（4）与 gone 存档缺失（3）并存：其余照常呈现，最严重者 4 聚合
  assert.equal(result.exitCode, 4);
  assert.match(result.stdout, /a/);
  assert.match(result.stdout, /2 具身体/); // b 有两具身体
  assert.match(result.stdout, /存档缺失|无法读取|缺失/); // gone 如实标注
  assert.equal(/\x1b/.test(result.stdout), false);

  const json = JSON.parse(run(['list', 'instances', '--json']).stdout);
  const byId = Object.fromEntries(json.map((row) => [row.instance, row]));
  assert.equal(byId.a.bodiesCount, 1);
  assert.equal(byId.b.bodiesCount, 2);
  assert.equal(byId.c.readError.kind, 'invalid-config'); // 定位失败如实标注
  assert.equal(byId.gone.bodiesCount, 1);
  assert.equal(byId.gone.bodies[0].readError.kind, 'missing');
  assert.equal(byId.a.bodies[0].active, true);
  assert.equal(byId.b.bodies.find((row) => row.body === 'beta').readError.kind, 'corrupt');

  const cleanDeps = { ...deps, registry: makeRegistry([{ id: 'a', statePath: join(rootA, 'body-state.json') }]) };
  assert.equal(runCommand(cmd(['list', 'instances']), cleanDeps).exitCode, 0);
});

// ---------- browse ----------

test('browse expands the snapshot tree without page config', () => {
  const result = run(['browse', '--instance', 'a', '--body', 'main']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /dragonWings/);
  assert.match(result.stdout, /fatigueMm/);
  assert.match(result.stdout, /probe/);
  // 部位目录：catalog 已知部位给出中文标签，未知部位（dragonWings/probe）只显原始 id
  assert.match(result.stdout, /stomach：胃/);
  assert.equal(result.stdout.includes('dragonWings：'), false);
  assert.equal(/\x1b/.test(result.stdout), false); // sensations 控制序列被剥离
  assert.equal(result.stdout.includes(CSI), false);

  const json = JSON.parse(run(['browse', '--instance', 'a', '--body', 'main', '--json']).stdout);
  assert.equal(json.target.instance, 'a');
  assert.equal(json.checkpoint.snapshot.parts.probe.nil, null); // JSON 保真含 null
  assert.equal(json.checkpoint.snapshot.parts.dragonWings.sensations.note, CSI);
  assert.equal(typeof json.mtimeMs, 'number');

  assert.equal(run(['browse', '--instance', 'gone', '--body', 'main']).exitCode, 3);
  assert.equal(run(['browse']).exitCode, 2);
});

// ---------- add / remove ----------

test('add and remove go through the injected registry only', () => {
  const entries = [];
  const registry = makeRegistry(entries);
  const localDeps = { ...deps, registry };

  const added = runCommand(cmd(['add', 'newinst', '--state', '/abs/root.json', '--host-cwd', '/host/dir', '--map', '/h=/l']), localDeps);
  assert.equal(added.exitCode, 0);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 'newinst');
  assert.equal(entries[0].statePath, '/abs/root.json');
  assert.equal(entries[0].hostCwd, '/host/dir');
  assert.deepEqual(entries[0].pathMappings, [{ hostPrefix: '/h', localDir: '/l' }]);

  // 重复登记 → 用法/目标错误 2，写者抛错原文不直冒用法错误
  const dup = runCommand(cmd(['add', 'newinst', '--state', '/abs/other.json']), localDeps);
  assert.equal(dup.exitCode, 2);

  const removed = runCommand(cmd(['remove', 'newinst']), localDeps);
  assert.equal(removed.exitCode, 0);
  assert.equal(entries.length, 0);

  assert.equal(runCommand(cmd(['remove', 'newinst']), localDeps).exitCode, 2); // 目标不存在
});

test('add and remove success echo strips control sequences from user ids', () => {
  const entries = [];
  const registry = makeRegistry(entries);
  const localDeps = { ...deps, registry };
  const evilId = 'evil-\x1b[31m-\x9bc1';
  const added = runCommand(cmd(['add', evilId, '--state', '/abs/root.json']), localDeps);
  assert.equal(added.exitCode, 0);
  assert.equal(/\x1b/.test(added.stdout), false);
  assert.equal(/[\x7f-\x9f]/.test(added.stdout), false);
  assert.equal(entries[0].id, evilId); // 登记数据本身原样保留，剥离只发生在终端输出

  const removed = runCommand(cmd(['remove', evilId]), localDeps);
  assert.equal(removed.exitCode, 0);
  assert.equal(/[\x1b\x7f-\x9f]/.test(removed.stdout), false);
});

test('registry write failures are internal error exit 1 not silently swallowed', () => {
  const failing = {
    listInstances: () => [],
    addInstance() {
      throw new Error('locked: another process holds the lock');
    },
    removeInstance() {
      throw new Error('locked: another process holds the lock');
    },
  };
  const badDeps = { ...deps, registry: failing };
  assert.equal(runCommand(cmd(['add', 'x', '--state', '/abs.json']), badDeps).exitCode, 1);
  failing.listInstances = () => [{ id: 'x', statePath: '/abs.json' }];
  assert.equal(runCommand(cmd(['remove', 'x']), badDeps).exitCode, 1);
});

// ---------- 窄屏与渲染注入 ----------

test('narrow width never overflows text output', () => {
  const narrow = { columns: () => 20 };
  for (const argv of [
    ['status', '--instance', 'a', '--body', 'main'],
    ['browse', '--instance', 'a', '--body', 'main'],
    ['list', 'bodies', '--instance', 'a'],
    ['list', 'instances'],
  ]) {
    const result = run(argv, narrow);
    assert.ok(
      result.stdout.split('\n').every((line) => displayWidth(line) <= 20),
      argv.join(' ') + ' overflow: ' + JSON.stringify(result.stdout),
    );
  }
});

test('injected renderers are used when provided', () => {
  const renderers = { raw: (value) => [`custom:${JSON.stringify(value)}`] };
  const result = run(['page', 'probe-page', '--instance', 'a', '--body', 'main'], { renderers });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /custom:/);
});

test('browse falls back to builtin tree when injected registry lacks it', () => {
  // 不完整注入注册表不得让异常冒出 runCommand：tree 缺失回退内置渲染器
  const renderers = { raw: (value) => [`custom:${JSON.stringify(value)}`] };
  const result = run(['browse', '--instance', 'a', '--body', 'main'], { renderers });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /dragonWings/);
  assert.match(result.stdout, /fatigueMm/);
});

test('injected tree throwing surfaces as internal error exit 1 with stripped stderr', () => {
  const renderers = {
    tree() {
      throw new Error('boom-\x1b[31m');
    },
  };
  const result = run(['browse', '--instance', 'a', '--body', 'main'], { renderers });
  assert.equal(result.exitCode, 1);
  assert.equal(/\x1b/.test(result.stderr), false);
  assert.match(result.stderr, /boom/);
});

test('csi in page titles never reaches stdout', () => {
  const result = run(['page', 'csi-title', '--instance', 'a', '--body', 'main']);
  assert.equal(result.exitCode, 0);
  assert.equal(/\x1b/.test(result.stdout), false);
});

test('exit code precedence: corrupt archive beats corrupt page config', () => {
  // 同名页面 + 损坏存档：定位读档（3）先于页面配置（4）
  const missing = run(['page', 'corrupt-page', '--instance', 'gone', '--body', 'main']);
  assert.equal(missing.exitCode, 3);
});

test('page with item-level errors still evaluates the valid entries', () => {
  // 单条非法不阻断整页：坏指针条目以 error 呈现，合法条目照常命中
  const result = run(['page', 'mixed-items', '--instance', 'a', '--body', 'main', '--json']);
  assert.equal(result.exitCode, 0);
  const out = JSON.parse(result.stdout);
  const byPointer = Object.fromEntries(out.items.map((item) => [item.pointer, item]));
  assert.equal([byPointer['/active'].found, byPointer['/active'].value].join(), 'true,true');
  assert.equal([byPointer['/bad~2'].found, typeof byPointer['/bad~2'].error].join(), 'false,string');
  assert.equal(byPointer['/absent'].found, false);

  const text = run(['page', 'mixed-items', '--instance', 'a', '--body', 'main']);
  assert.equal(text.exitCode, 0);
  assert.match(text.stdout, /未命中/);
  assert.match(text.stdout, /错误/);
});

test('page load itemErrors surface in json and text while valid items still evaluate', () => {
  // precision:-3 是条目级配置错误：不否决整页，但必须分列标注，不静默吞掉
  const result = run(['page', 'precision-bad', '--instance', 'a', '--body', 'main', '--json']);
  assert.equal(result.exitCode, 0);
  const out = JSON.parse(result.stdout);
  assert.equal(Array.isArray(out.itemErrors), true);
  assert.equal(out.itemErrors.length, 1);
  assert.equal(out.itemErrors[0].item, 0); // T5 原 index/message 形态，0 基
  assert.match(out.itemErrors[0].message, /precision/);
  // 该条目照常求值：有效值不受非法显示声明影响
  const item = out.items.find((entry) => entry.pointer === '/active');
  assert.equal([item.found, item.value].join(), 'true,true');

  const text = run(['page', 'precision-bad', '--instance', 'a', '--body', 'main']);
  assert.equal(text.exitCode, 0);
  assert.match(text.stdout, /precision-bad\.json/); // 标明配置文件
  assert.match(text.stdout, /条目 0/); // 标明条目
  assert.match(text.stdout, /precision/); // 标明原因
  assert.match(text.stdout, /启停/); // 页面内容照常呈现
  assert.equal(/\x1b/.test(text.stdout), false);

  // 条目级非法（坏指针）同样分列：不静默
  const mixed = JSON.parse(run(['page', 'mixed-items', '--instance', 'a', '--body', 'main', '--json']).stdout);
  assert.equal(mixed.itemErrors.length, 1);
  assert.equal(mixed.itemErrors[0].item, 1);

  // 无条目错误的合法页按需不携带 itemErrors 键；整页非法仍是配置错误 4
  const clean = JSON.parse(run(['page', 'csi-title', '--instance', 'a', '--body', 'main', '--json']).stdout);
  assert.equal('itemErrors' in clean, false);
  assert.equal(run(['page', 'bad-structure', '--instance', 'a', '--body', 'main']).exitCode, 4);
});

test('relative statePath without registered hostCwd is a config error exit 4', () => {
  // 登记错误（缺 hostCwd 而遇相对路径）属配置错误 4：未触存档文件，不得以终端 cwd 猜测
  const hostRoot = join(root, 'rel-host');
  mkdirSync(hostRoot);
  writeJson(join(hostRoot, 'bodies.json'), {
    default: 'main',
    bodies: { main: { statePath: 'state/main.json' } },
  });
  const relDeps = {
    ...deps,
    registry: makeRegistry([{ id: 'rel', statePath: join(hostRoot, 'root.json') }]),
  };
  const result = runCommand(cmd(['page', 'probe-page', '--instance', 'rel', '--body', 'main']), relDeps);
  assert.equal(result.exitCode, 4);
  assert.match(result.stderr, /hostCwd/);
  assert.equal(runCommand(cmd(['list', 'bodies', '--instance', 'rel']), relDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['browse', '--instance', 'rel', '--body', 'main']), relDeps).exitCode, 4);
});

test('invalid registration entries are config error exit 4 not read failure', () => {
  // 注册表条目本身非法（相对 statePath）是配置错误：连存档文件都未触碰，不得归读档 3
  const invalidDeps = {
    ...deps,
    registry: makeRegistry([{ id: 'bad', statePath: 'relative/not-absolute.json' }]),
  };
  assert.equal(runCommand(cmd(['list', 'instances']), invalidDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['list', 'bodies', '--instance', 'bad']), invalidDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['page', 'probe-page', '--instance', 'bad', '--body', 'main']), invalidDeps).exitCode, 4);
  // readError.kind 如实标注，不冒充缺失/损坏
  const json = JSON.parse(runCommand(cmd(['list', 'instances', '--json']), invalidDeps).stdout);
  assert.equal(json[0].readError.kind, 'invalid-config');
});

test('duplicate instance ids in registry are config error not silent first-match', () => {
  // 同 id 多条登记属非法注册表：不得 find 首个静默选错目标
  const dupEntries = [
    { id: 'dup', statePath: join(rootA, 'body-state.json') },
    { id: 'dup', statePath: join(rootB, 'body-state.json') },
  ];
  const dupDeps = { ...deps, registry: makeRegistry(dupEntries) };
  assert.equal(runCommand(cmd(['page', 'probe-page', '--instance', 'dup', '--body', 'main']), dupDeps).exitCode, 4);
  assert.match(runCommand(cmd(['page', 'probe-page', '--instance', 'dup', '--body', 'main']), dupDeps).stderr, /重复|duplicate/i);
  assert.equal(runCommand(cmd(['list', 'instances']), dupDeps).exitCode, 4);
  assert.equal(runCommand(cmd(['remove', 'dup']), dupDeps).exitCode, 4);
});

test('empty registry lists as empty without error', () => {
  const emptyDeps = { ...deps, registry: makeRegistry([]) };
  const result = runCommand(cmd(['list', 'instances']), emptyDeps);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /注册表为空|add/);
  assert.deepEqual(JSON.parse(runCommand(cmd(['list', 'instances', '--json']), emptyDeps).stdout), []);
});
