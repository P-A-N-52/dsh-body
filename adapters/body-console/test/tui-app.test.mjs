import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTerminal } from '../src/terminal.js';
import { startTui } from '../src/app.js';
import { readBodySnapshot } from '../src/snapshot-read.js';
import { listBodies } from '../src/locate.js';
import { parsePointer } from '../src/pointer.js';
import { evaluatePage, validatePageConfig, BUILTIN_PAGES } from '../src/projection.js';
import { createRendererRegistry } from '../src/renderers.js';
import { renderEvaluatedPage } from '../src/page-render.js';
import { createPageStore } from '../src/page-store.js';
import { displayWidth } from '../src/text-safe.js';

// ---------- 合成存档与目录夹具 ----------

function fixtureCheckpoint(note, fatigue) {
  return {
    schemaVersion: 2,
    active: true,
    wallTimeMs: 1734000000000,
    snapshot: {
      simulatedSeconds: 356732,
      parts: {
        dragonWings: {
          fatigueMm: fatigue,
          folded: false,
          sensations: { note, stretch: ['左翼', '右翼'] },
        },
        stomach: { fullness: 0.6 },
      },
    },
    pendingActionIds: [],
    actions: {
      act1: {
        id: 'act1', status: 'applied', effectiveAt: 10, attempts: 1,
        lastError: null, type: 'eat', action: { food: 'apple' }, payloadDigest: null,
      },
    },
    activeBatch: null,
    lastEffectiveAt: 0,
    notifications: [],
    startup: null,
  };
}

function seedInstance(root, checkpoint, { bodies } = {}) {
  mkdirSync(root, { recursive: true });
  if (!bodies) {
    writeFileSync(join(root, 'body-state.json'), JSON.stringify(checkpoint));
    return;
  }
  writeFileSync(join(root, 'bodies.json'), JSON.stringify({
    default: bodies[0],
    bodies: Object.fromEntries(bodies.map((id) => [id, {}])),
  }));
  bodies.forEach((id, position) => {
    const dir = position === 0 ? root : join(root, 'bodies', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'body-state.json'), JSON.stringify(checkpoint));
  });
}

function makeRegistry(instances) {
  const entries = instances.map((entry) => ({ ...entry }));
  return {
    added: [],
    listInstances() {
      return entries.map((entry) => ({ ...entry }));
    },
    addInstance(entry) {
      if (entries.some((existing) => existing.id === entry.id)) {
        throw new Error(`实例 id 重复：${entry.id}`);
      }
      if (typeof entry.statePath !== 'string' || !entry.statePath.startsWith('/')) {
        throw new Error('statePath 必须是绝对路径');
      }
      entries.push({ ...entry });
      this.added.push({ ...entry });
    },
    removeInstance(id) {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index === -1) throw new Error(`实例不存在：${id}`);
      entries.splice(index, 1);
    },
  };
}

// 符合 T8 契约的测试编辑会话：草稿深拷贝、ops 即时校验、preview/save 走真实管线。
function createFakeEditorSession({ store, pageId, draft, baseVersion }) {
  let version = baseVersion;
  let base = JSON.parse(JSON.stringify(draft ?? { title: '', items: [] }));
  const working = JSON.parse(JSON.stringify(draft ?? { title: '', items: [] }));
  let dirty = false;

  function itemAt(index) {
    if (!Number.isInteger(index) || index < 0 || index >= working.items.length) return null;
    return working.items[index];
  }

  function editItem(index, apply) {
    const item = itemAt(index);
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: `条目 ${index} 不存在或不是对象` };
    }
    apply(item);
    const probe = validatePageConfig({ items: [item] });
    if (!probe.ok) {
      return { ok: false, message: probe.errors[0].message };
    }
    dirty = true;
    return { ok: true };
  }

  function setOrClear(item, key, value) {
    if (value === undefined || value === null || value === '') {
      delete item[key];
    } else {
      item[key] = value;
    }
  }

  const ops = {
    setTitle(text) {
      if (typeof text !== 'string') return { ok: false, message: '标题必须是字符串' };
      working.title = text;
      dirty = true;
      return { ok: true };
    },
    setLabel(index, value) {
      return editItem(index, (item) => setOrClear(item, 'label', typeof value === 'string' ? value : undefined));
    },
    setGroup(index, value) {
      return editItem(index, (item) => setOrClear(item, 'group', typeof value === 'string' ? value : undefined));
    },
    setVisible(index, value) {
      if (typeof value !== 'boolean') return { ok: false, message: 'visible 必须是布尔值' };
      return editItem(index, (item) => { item.visible = value; });
    },
    setRenderer(index, value) {
      return editItem(index, (item) => setOrClear(item, 'renderer', typeof value === 'string' ? value : undefined));
    },
    setUnit(index, value) {
      return editItem(index, (item) => setOrClear(item, 'unit', typeof value === 'string' ? value : undefined));
    },
    setPrecision(index, value) {
      if (value === null || value === undefined) {
        return editItem(index, (item) => { delete item.precision; });
      }
      if (!Number.isInteger(value) || value < 0) return { ok: false, message: 'precision 必须是非负整数' };
      return editItem(index, (item) => { item.precision = value; });
    },
    setRange(index, value) {
      if (value === null || value === undefined) {
        return editItem(index, (item) => { delete item.range; });
      }
      if (!Array.isArray(value) || value.length !== 2 || !(value[0] < value[1])) {
        return { ok: false, message: 'range 必须是 [min, max] 且 min < max' };
      }
      return editItem(index, (item) => { item.range = [value[0], value[1]]; });
    },
    moveItem(fromIndex, toIndex) {
      if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)
        || fromIndex < 0 || fromIndex >= working.items.length
        || toIndex < 0 || toIndex >= working.items.length) {
        return { ok: false, message: '移动下标越界' };
      }
      const [moved] = working.items.splice(fromIndex, 1);
      working.items.splice(toIndex, 0, moved);
      dirty = true;
      return { ok: true };
    },
    removeItem(index) {
      if (!itemAt(index)) return { ok: false, message: `条目 ${index} 不存在` };
      working.items.splice(index, 1);
      dirty = true;
      return { ok: true };
    },
    addItem(pointer) {
      const parsed = parsePointer(pointer);
      if (!parsed.ok) return { ok: false, message: parsed.error };
      working.items.push({ pointer });
      dirty = true;
      return { ok: true };
    },
  };

  function validate(checkpoint) {
    const issues = validatePageConfig(working).errors
      .map((error) => ({ item: error.item, kind: 'invalid', message: error.message }));
    if (checkpoint !== undefined && checkpoint !== null) {
      const evaluated = evaluatePage(working, checkpoint);
      for (const item of evaluated.items) {
        if (item.status === 'missing') {
          issues.push({ item: item.index, kind: 'missing', message: '路径在快照中不存在' });
        }
      }
    }
    return { ok: !issues.some((issue) => issue.kind === 'invalid'), issues };
  }

  function preview(checkpoint, { registry, width }) {
    return renderEvaluatedPage(evaluatePage(working, checkpoint), {
      registry, width, hideInvisible: true,
    }).lines;
  }

  function save() {
    const check = validate();
    if (!check.ok) {
      return { ok: false, error: { kind: 'invalid', message: check.issues[0].message } };
    }
    const result = store.save(pageId, working, { baseVersion: version });
    if (result.ok) {
      version = result.version;
      base = JSON.parse(JSON.stringify(working));
      dirty = false;
    }
    return result;
  }

  function discard() {
    for (const key of Object.keys(working)) delete working[key];
    Object.assign(working, JSON.parse(JSON.stringify(base)));
    dirty = false;
  }

  return {
    get draft() { return working; },
    isDirty() { return dirty; },
    ops,
    validate,
    preview,
    save,
    discard,
  };
}

// ---------- 依赖装配与驱动助手 ----------

function makeWorld(t) {
  const root = mkdtempSync(join(tmpdir(), 'tui-app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pagesDir = join(root, 'pages');
  mkdirSync(pagesDir, { recursive: true });
  return { root, pagesDir };
}

function makeDeps(world, instances, overrides = {}) {
  const registry = makeRegistry(instances);
  const store = createPageStore(world.pagesDir);
  const counts = { reads: 0, lists: 0 };
  const deps = {
    registry,
    pageStore: store,
    navigator: {
      listBodies(instance) {
        counts.lists += 1;
        return listBodies(instance);
      },
      readBodySnapshot(statePath) {
        counts.reads += 1;
        return readBodySnapshot(statePath);
      },
    },
    createEditorSession: createFakeEditorSession,
    ...overrides,
  };
  return { deps, registry, store, counts };
}

function setupSingle(t, { pages = {}, note = '翼a酸胀', fatigue = 32.5 } = {}) {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-a');
  seedInstance(instDir, fixtureCheckpoint(note, fatigue));
  for (const [id, page] of Object.entries(pages)) {
    writeFileSync(join(world.pagesDir, `${id}.json`), JSON.stringify(page, null, 2));
  }
  const assembled = makeDeps(world, [{ id: 'inst-a', statePath: join(instDir, 'body-state.json') }]);
  return { world, instDir, ...assembled };
}

function setupTwoInstances(t) {
  const world = makeWorld(t);
  const instA = join(world.root, 'inst-a');
  const instB = join(world.root, 'inst-b');
  seedInstance(instA, fixtureCheckpoint('翼a酸胀', 32.5));
  seedInstance(instB, fixtureCheckpoint('翼b酸胀', 88.5));
  const instances = [
    { id: 'inst-a', statePath: join(instA, 'body-state.json') },
    { id: 'inst-b', statePath: join(instB, 'body-state.json') },
  ];
  const assembled = makeDeps(world, instances);
  return { world, instA, instB, instances, ...assembled };
}

const samplePage = {
  title: '翼部护理',
  items: [
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 2 },
  ],
};

function typeText(app, text) {
  for (const ch of text) {
    app.handleKey({ key: 'char', char: ch });
  }
}

function frameText(app) {
  return app.renderFrame().join('\n');
}

function cursorLine(app) {
  return app.renderFrame().find((line) => line.includes('❯')) ?? '';
}

function moveToRow(app, pattern, maxSteps = 40) {
  for (let step = 0; step < maxSteps; step += 1) {
    if (pattern.test(cursorLine(app))) return true;
    app.handleKey({ key: 'down' });
  }
  return pattern.test(cursorLine(app));
}

function enterBrowse(app) {
  assert.equal(moveToRow(app, /数据浏览器/), true, 'pages list should expose the browse entry');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'browse');
}

function openEditorOnWingCare(app) {
  assert.equal(moveToRow(app, /翼部护理/), true, 'pages list should expose the custom page');
  app.handleKey({ key: 'char', char: 'e' });
  assert.equal(app.state.screen, 'editor');
}

function sessionOf(app) {
  assert.ok(app.state.session, 'editor state should expose the injected session');
  return app.state.session;
}

function searchInBrowse(app, query) {
  app.handleKey({ key: 'char', char: '/' });
  typeText(app, query);
  app.handleKey({ key: 'enter' });
}

// ---------- 终端层：字节解析 ----------

function fakeTtyInput() {
  const listeners = { data: [], end: [] };
  const modes = [];
  return {
    isTTY: true,
    modes,
    setRawMode(mode) { modes.push(mode); return true; },
    on(event, cb) { (listeners[event] ??= []).push(cb); return this; },
    removeListener(event, cb) {
      listeners[event] = (listeners[event] ?? []).filter((fn) => fn !== cb);
      return this;
    },
    pause() { this.paused = true; return this; },
    destroy() { this.destroyed = true; return this; },
    emitBytes(bytes) {
      for (const cb of listeners.data ?? []) cb(Buffer.from(bytes));
    },
    emitEnd() {
      for (const cb of listeners.end ?? []) cb();
    },
  };
}

function fakeOutput() {
  const writes = [];
  return {
    writes,
    text() { return writes.map((chunk) => chunk.toString()).join(''); },
    isTTY: true,
    columns: 80,
    write(chunk, callback) {
      writes.push(Buffer.from(chunk));
      if (typeof callback === 'function') queueMicrotask(callback);
      return true;
    },
  };
}

function collectKeys(terminal) {
  const keys = [];
  terminal.onInput((key) => keys.push(key));
  return keys;
}

test('terminal parses arrow keys fragmented across chunks', () => {
  const input = fakeTtyInput();
  const terminal = createTerminal({ input, output: fakeOutput() });
  const keys = collectKeys(terminal);
  input.emitBytes([0x1b]);
  input.emitBytes([0x5b]);
  input.emitBytes([0x41]);
  input.emitBytes([0x1b, 0x5b, 0x42, 0x1b, 0x5b, 0x43, 0x1b, 0x5b, 0x44]);
  assert.deepEqual(keys.map((k) => k.key), ['up', 'down', 'right', 'left']);
  terminal.restore();
});

test('terminal parses ss3 arrows, enter, ctrl bytes, backspace and eof', () => {
  const input = fakeTtyInput();
  const terminal = createTerminal({ input, output: fakeOutput() });
  const keys = collectKeys(terminal);
  input.emitBytes([0x1b, 0x4f, 0x41]); // SS3 上方向
  input.emitBytes([0x0d]); // CR → enter
  input.emitBytes([0x0a]); // LF → enter
  input.emitBytes([0x03]); // Ctrl+C（raw 下不产生 SIGINT）
  input.emitBytes([0x13]); // Ctrl+S
  input.emitBytes([0x7f]); // backspace
  input.emitBytes([0x08]); // ctrl-h 同 backspace
  input.emitBytes([0x09]); // tab
  assert.deepEqual(keys.map((k) => k.key), [
    'up', 'enter', 'enter', 'ctrl-c', 'ctrl-s', 'backspace', 'backspace', 'tab',
  ]);
  input.emitBytes([0x04]); // Ctrl+D → eof
  assert.equal(keys.at(-1).key, 'eof');
  input.emitEnd();
  assert.equal(keys.at(-1).key, 'eof');
  terminal.restore();
});

test('terminal reassembles fragmented utf8 chars including chinese', () => {
  const input = fakeTtyInput();
  const terminal = createTerminal({ input, output: fakeOutput() });
  const keys = collectKeys(terminal);
  const bytes = Buffer.from('翼', 'utf8');
  input.emitBytes([bytes[0]]);
  input.emitBytes([bytes[1]]);
  input.emitBytes([bytes[2]]);
  input.emitBytes(Array.from(Buffer.from('a/b*', 'utf8')));
  assert.deepEqual(keys.map((k) => `${k.key}:${k.char ?? ''}`), [
    'char:翼', 'char:a', 'char:/', 'char:b', 'char:*',
  ]);
  terminal.restore();
});

test('terminal emits lone escape only after the disambiguation timeout', async () => {
  const input = fakeTtyInput();
  const terminal = createTerminal({ input, output: fakeOutput(), escTimeoutMs: 15 });
  const keys = collectKeys(terminal);
  input.emitBytes([0x1b]);
  assert.equal(keys.length, 0); // 仍可能是方向键序列前缀，先等待消歧
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(keys.map((k) => k.key), ['escape']);
  terminal.restore();
});

test('terminal delete/home/end/backtab keys and unknown csi dropped without keys', () => {
  const input = fakeTtyInput();
  const terminal = createTerminal({ input, output: fakeOutput() });
  const keys = collectKeys(terminal);
  input.emitBytes(Array.from(Buffer.from('\x1b[3~\x1b[H\x1b[F\x1b[Z', 'utf8')));
  assert.deepEqual(keys.map((k) => k.key), ['delete', 'home', 'end', 'backtab']);
  const before = keys.length;
  input.emitBytes(Array.from(Buffer.from('\x1b[99~', 'utf8')));
  assert.equal(keys.length, before); // 未知序列不产生按键
  terminal.restore();
});

test('terminal raw mode enter once and restore idempotent', () => {
  const input = fakeTtyInput();
  const terminal = createTerminal({ input, output: fakeOutput() });
  terminal.enterRaw();
  terminal.enterRaw();
  assert.deepEqual(input.modes, [true]);
  terminal.restore();
  terminal.restore();
  assert.deepEqual(input.modes, [true, false]);
});

test('terminal writeFrame strips control sequences and flush resolves', async () => {
  const input = fakeTtyInput();
  const output = fakeOutput();
  const terminal = createTerminal({ input, output });
  terminal.writeFrame(['safe', 'has\x1b[31mred\x1b[0m', 'osc\x1b]8;;x\x07end']);
  const text = output.text();
  assert.equal(text.includes('hasred'), true);
  assert.equal(text.includes('oscend'), true);
  const content = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''); // 终端自身的帧管理序列不计
  assert.equal(content.includes('\x1b'), false);
  await terminal.flush();
  terminal.restore();
});

// ---------- 应用：首屏、引导与导航 ----------

test('empty registry starts on onboarding, typing a path registers and enters', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-x');
  seedInstance(instDir, fixtureCheckpoint('翼a酸胀', 32.5));
  const { deps, registry } = makeDeps(world, []);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'onboarding');
  assert.equal(app.state.inputMode, 'text');
  const statePath = join(instDir, 'body-state.json');
  typeText(app, statePath);
  assert.equal(frameText(app).includes(statePath.slice(0, 24)), true);
  app.handleKey({ key: 'enter' });
  assert.equal(registry.added.length, 1);
  assert.equal(registry.added[0].statePath, statePath);
  assert.equal(app.state.screen, 'pages'); // 唯一实例唯一身体直达
  app.handleKey({ key: 'ctrl-c' });
});

test('onboarding rejects a relative path and keeps editing', (t) => {
  const world = makeWorld(t);
  const { deps, registry } = makeDeps(world, []);
  const app = startTui(deps);
  typeText(app, 'relative/state.json');
  app.handleKey({ key: 'enter' });
  assert.equal(registry.added.length, 0);
  assert.match(frameText(app), /绝对路径/);
  assert.equal(app.state.screen, 'onboarding');
  assert.equal(app.state.inputMode, 'text'); // 留在输入可修正
});

test('single instance single body goes straight to pages with triplet header', (t) => {
  const { deps } = setupSingle(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'pages');
  const frame = frameText(app);
  assert.match(frame, /inst-a/);
  assert.match(frame, /main/);
  assert.match(frame, /body-state\.json/);
  app.handleKey({ key: 'ctrl-c' });
});

test('two instances start on instances screen and enter drills down', (t) => {
  const { deps } = setupTwoInstances(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'instances');
  app.handleKey({ key: 'enter' }); // inst-a 单身体直达 pages
  assert.equal(app.state.screen, 'pages');
  app.handleKey({ key: 'ctrl-c' });
});

test('multi-body instance stops on bodies screen listing all bodies', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-multi');
  seedInstance(instDir, fixtureCheckpoint('翼a酸胀', 32.5), { bodies: ['main', 'beta'] });
  const { deps } = makeDeps(world, [{ id: 'inst-multi', statePath: join(instDir, 'body-state.json') }]);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'bodies');
  const frame = frameText(app);
  assert.match(frame, /main/);
  assert.match(frame, /beta/);
  app.handleKey({ key: 'down' });
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'pages');
  assert.match(frameText(app), /beta/);
  app.handleKey({ key: 'ctrl-c' });
});

test('initial instanceId and bodyId jump straight into that target', (t) => {
  const { deps } = setupTwoInstances(t);
  const app = startTui({ ...deps, instanceId: 'inst-b', bodyId: 'main' });
  assert.equal(app.state.screen, 'pages');
  const frame = frameText(app);
  assert.match(frame, /inst-b/);
  assert.match(frame, /翼b酸胀/); // pages 屏预览默认高亮页（概览）含快照值
  assert.equal(/翼a酸胀/.test(frame), false);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 刷新、切换与三元组 ----------

test('refresh rereads the snapshot and the page configuration', (t) => {
  const { world, deps, counts } = setupSingle(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'pages');
  const before = counts.reads;
  writeFileSync(join(world.pagesDir, 'extra-page.json'), JSON.stringify({
    title: '外部新增', items: [{ pointer: '/active' }],
  }));
  app.handleKey({ key: 'char', char: 'r' });
  assert.equal(counts.reads - before, 1, '一次刷新对目标身体只读一次存档（§三②）');
  assert.match(frameText(app), /外部新增/); // 重读配置后新页面出现在列表
  app.handleKey({ key: 'ctrl-c' });
});

test('switching instances rebinds snapshot values and shows the new triplet', (t) => {
  const { deps } = setupTwoInstances(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'instances');
  app.handleKey({ key: 'enter' }); // inst-a
  assert.match(frameText(app), /翼a酸胀/);
  const tokenBefore = app.state.snapshotToken;
  app.handleKey({ key: 'escape' }); // 回 instances（单身体跳过 bodies）
  assert.equal(app.state.screen, 'instances');
  assert.equal(app.state.snapshotToken, null); // 切换即弃：旧快照绑定已清除
  const instancesFrame = frameText(app);
  assert.equal(/翼a酸胀/.test(instancesFrame), false); // 实例屏不串用旧快照内容
  app.handleKey({ key: 'down' });
  app.handleKey({ key: 'enter' }); // inst-b
  assert.equal(app.state.screen, 'pages');
  const frame = frameText(app);
  assert.equal([
    /inst-b/.test(frame), /main/.test(frame), /翼b酸胀/.test(frame), /翼a酸胀/.test(frame),
  ].join(), 'true,true,true,false');
  assert.notEqual(app.state.snapshotToken, tokenBefore);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 浏览、搜索与收藏 ----------

test('browse expands parts fields and nested keys with keyboard', (t) => {
  const { deps } = setupSingle(t);
  const app = startTui(deps);
  enterBrowse(app);
  assert.match(frameText(app), /snapshot/);
  assert.equal(moveToRow(app, /snapshot/), true);
  app.handleKey({ key: 'enter' }); // 展开 snapshot
  assert.equal(moveToRow(app, /parts/), true);
  app.handleKey({ key: 'enter' }); // 展开 parts
  assert.equal(moveToRow(app, /dragonWings/), true);
  app.handleKey({ key: 'enter' }); // 展开部位节点
  assert.match(frameText(app), /fatigueMm/);
  assert.match(frameText(app), /翼部|dragonWings/);
  app.handleKey({ key: 'ctrl-c' });
});

test('search requires typed query and enter before star opens the pick-page modal', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  enterBrowse(app);
  app.handleKey({ key: 'char', char: '/' });
  assert.equal(app.state.inputMode, 'text');
  typeText(app, 'dragon');
  assert.match(frameText(app), /dragonWings/);
  app.handleKey({ key: 'char', char: '*' }); // 文本模式中 * 只是字符
  assert.equal(app.state.modal, null);
  app.handleKey({ key: 'backspace' }); // 删掉误入的 *
  app.handleKey({ key: 'enter' }); // 离开文本模式
  assert.equal(app.state.inputMode, 'none');
  assert.match(frameText(app), /dragonWings/); // 过滤仍然生效
  app.handleKey({ key: 'char', char: '*' });
  assert.equal(app.state.modal?.kind, 'pick-page');
  assert.equal(app.state.modal.choices.join(), 'existing,new');
  app.handleKey({ key: 'ctrl-c' });
});

test('favorite into a new page opens a dirty unsaved editor with the pointer added', (t) => {
  const { deps, store } = setupSingle(t);
  const app = startTui(deps);
  enterBrowse(app);
  searchInBrowse(app, 'fatigue');
  assert.equal(moveToRow(app, /fatigueMm/), true);
  app.handleKey({ key: 'char', char: '*' });
  assert.equal(app.state.modal?.kind, 'pick-page');
  app.handleKey({ key: 'down' }); // existing → new
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'text'); // 新页先定 id（会话创建需要）
  typeText(app, 'wing-notes');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'editor');
  assert.equal(app.state.dirty, true);
  const draft = sessionOf(app).draft;
  assert.equal(draft.items.some((item) => item.pointer === '/snapshot/parts/dragonWings/fatigueMm'), true);
  assert.equal(store.listIds().length, 0); // 未保存不落盘
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' }); // 默认继续编辑
  assert.equal(app.state.screen, 'editor');
});

test('favorite into an existing page appends the item to that page draft', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  enterBrowse(app);
  searchInBrowse(app, 'folded');
  assert.equal(moveToRow(app, /folded/), true);
  app.handleKey({ key: 'char', char: '*' });
  app.handleKey({ key: 'enter' }); // 默认 existing
  assert.equal(app.state.modal?.kind, 'pick-existing-page');
  app.handleKey({ key: 'enter' }); // 唯一的 wing-care
  assert.equal(app.state.screen, 'editor');
  assert.equal(sessionOf(app).draft.items.some((item) => item.pointer === '/snapshot/parts/dragonWings/folded'), true);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' }); // 继续编辑
});

test('browse finds registered action records and nested keys by search', (t) => {
  const { deps } = setupSingle(t);
  const app = startTui(deps);
  enterBrowse(app);
  searchInBrowse(app, 'act1');
  assert.match(frameText(app), /act1/);
  assert.equal(moveToRow(app, /act1/), true);
  app.handleKey({ key: 'enter' }); // 展开动作记录
  assert.match(frameText(app), /effectiveAt|status/);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 编辑器与输入模式 ----------

test('editor text input suspends global keys and supports chinese input and deletion', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'char', char: 't' });
  assert.equal(app.state.inputMode, 'text');
  typeText(app, '龙龙');
  app.handleKey({ key: 'backspace' });
  app.handleKey({ key: 'backspace' }); // 中文按字符删除
  typeText(app, 'x龙q'); // q 不触发退出、x 不触发移除
  assert.equal([app.state.inputMode, app.state.screen].join(), 'text,editor');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'none');
  assert.equal(sessionOf(app).draft.title, '翼部护理x龙q'); // 预填原标题后追加
  assert.equal(app.state.dirty, true);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('editor aspect menu edits unit with validation and rejects bad precision', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'down' }); // 标题行 → 第一条目
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal?.kind, 'aspect');
  const menuFrame = frameText(app);
  for (const word of ['标签', '分组', '单位', '精度', '范围', '渲染器']) {
    assert.match(menuFrame, new RegExp(word));
  }
  // 单位：预填 mm，先删再输入 cm
  assert.equal(moveToRow(app, /单位/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'text');
  app.handleKey({ key: 'backspace' });
  app.handleKey({ key: 'backspace' });
  typeText(app, 'cm');
  app.handleKey({ key: 'enter' });
  assert.equal(sessionOf(app).draft.items[0].unit, 'cm');
  // 精度非法输入被拒，原值保留（编辑完成后焦点回编辑器，回车重开菜单）
  app.handleKey({ key: 'enter' });
  assert.equal(moveToRow(app, /精度/), true);
  app.handleKey({ key: 'enter' });
  app.handleKey({ key: 'backspace' }); // 清掉预填的 1
  typeText(app, '-1');
  app.handleKey({ key: 'enter' });
  assert.equal(sessionOf(app).draft.items[0].precision, 1);
  assert.match(frameText(app), /非负整数|非法|拒绝/);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('editor move toggle remove and renderer picker work by keyboard', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  const session = sessionOf(app);
  assert.equal(session.draft.items.length, 2);
  app.handleKey({ key: 'down' }); // item 0
  app.handleKey({ key: 'char', char: 'J' });
  assert.equal(session.draft.items[1].label, '翼疲劳');
  app.handleKey({ key: 'char', char: 'K' });
  assert.equal(session.draft.items[0].label, '翼疲劳');
  app.handleKey({ key: 'char', char: 'v' });
  assert.equal(session.draft.items[0].visible, false);
  app.handleKey({ key: 'enter' });
  assert.equal(moveToRow(app, /渲染器/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal?.kind, 'pick-renderer');
  assert.equal(moveToRow(app, /badge/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(session.draft.items[0].renderer, 'badge');
  app.handleKey({ key: 'char', char: 'x' });
  assert.equal(session.draft.items.length, 1);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('editor preview uses the same snapshot and matches post-save rendering byte for byte', (t) => {
  const { deps, store } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  const session = sessionOf(app);
  session.ops.setRange(0, [0, 100]);
  const registry = createRendererRegistry();
  const snapshot = app.state.snapshot;
  const previewLines = session.preview(snapshot, { registry, width: 40 });
  app.handleKey({ key: 'ctrl-s' });
  assert.equal(app.state.dirty, false);
  const afterSave = renderEvaluatedPage(
    evaluatePage(store.load('wing-care').page, snapshot),
    { registry, width: 40, hideInvisible: true },
  );
  assert.deepEqual(previewLines, afterSave.lines);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 保存、冲突与脏草稿保护 ----------

test('ctrl-s save conflict keeps draft dirty flag and shows save-error modal', (t) => {
  const { world, deps, store } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  const session = sessionOf(app);
  session.ops.setTitle('被外部冲突');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({ title: '外部', items: [] }));
  assert.equal(store.load('wing-care').page.title, '外部');
  app.handleKey({ key: 'ctrl-s' });
  assert.equal([app.state.screen, app.state.dirty, app.state.modal?.kind].join(), 'editor,true,save-error');
  assert.match(frameText(app), /conflict|冲突|外部改动/);
  assert.equal(session.draft.title, '被外部冲突'); // 草稿保留
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('save-error modal offers save-as reload and continue, reload restores disk state', (t) => {
  const { world, deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('本地改动');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({ title: '外部', items: [] }));
  app.handleKey({ key: 'ctrl-s' });
  assert.equal(app.state.modal?.kind, 'save-error');
  const frame = frameText(app);
  assert.match(frame, /另存/);
  assert.match(frame, /重新载入/);
  assert.equal(moveToRow(app, /重新载入/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal, null);
  assert.equal(app.state.dirty, false);
  assert.equal(sessionOf(app).draft.title, '外部');
  app.handleKey({ key: 'ctrl-c' });
});

test('save-as from conflict writes a new page id and keeps the original file', (t) => {
  const { world, deps, store } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('另存版本');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({ title: '外部', items: [] }));
  app.handleKey({ key: 'ctrl-s' });
  assert.equal(moveToRow(app, /另存/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'text');
  typeText(app, 'wing-care-copy');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal, null);
  assert.equal(app.state.dirty, false);
  assert.equal(store.load('wing-care-copy').page.title, '另存版本');
  assert.equal(store.load('wing-care').page.title, '外部'); // 原文件不动
  app.handleKey({ key: 'ctrl-c' });
});

test('dirty ctrl-c shows unsaved modal defaulting to continue, clean ctrl-c exits 130', async (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const dirty = startTui(deps);
  openEditorOnWingCare(dirty);
  sessionOf(dirty).ops.setTitle('未保存');
  dirty.handleKey({ key: 'ctrl-c' });
  assert.equal([dirty.state.modal?.kind, dirty.state.modal?.defaultChoice].join(), 'unsaved,continue');
  dirty.handleKey({ key: 'enter' }); // 默认继续编辑
  assert.equal(dirty.state.screen, 'editor');
  assert.equal(dirty.state.dirty, true);

  const clean = startTui(deps);
  clean.handleKey({ key: 'ctrl-c' });
  assert.equal(await clean.done, 130);
  assert.equal(clean.handleKey({ key: 'char', char: 'x' }).accepted, false);
});

test('unsaved modal discard abandons the draft and proceeds, save writes then proceeds', async (t) => {
  const { deps, store } = setupSingle(t, { pages: { 'wing-care': samplePage } });

  const discarding = startTui(deps);
  openEditorOnWingCare(discarding);
  sessionOf(discarding).ops.setTitle('要放弃');
  discarding.handleKey({ key: 'ctrl-c' });
  assert.equal(moveToRow(discarding, /放弃/), true);
  discarding.handleKey({ key: 'enter' });
  assert.equal(await discarding.done, 130); // 放弃后按 ctrl-c 原意图退出
  assert.equal(store.load('wing-care').page.title, '翼部护理'); // 未写入

  const saving = startTui(deps);
  openEditorOnWingCare(saving);
  sessionOf(saving).ops.setTitle('保存版');
  saving.handleKey({ key: 'ctrl-c' });
  assert.equal(moveToRow(saving, /❯ 保存|保存改动|❯.*保存/), true);
  saving.handleKey({ key: 'enter' });
  assert.equal(await saving.done, 130);
  assert.equal(store.load('wing-care').page.title, '保存版');
});

test('dirty guard intercepts escape and refresh with continue as default', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('守卫');
  for (const attempt of [{ key: 'escape' }, { key: 'char', char: 'r' }]) {
    app.handleKey(attempt);
    assert.equal(app.state.modal?.kind, 'unsaved');
    assert.equal(app.state.modal.defaultChoice, 'continue');
    app.handleKey({ key: 'enter' }); // 继续编辑
    assert.equal(app.state.screen, 'editor');
    assert.equal(sessionOf(app).draft.title, '守卫');
  }
  app.handleKey({ key: 'ctrl-c' });
  assert.equal(moveToRow(app, /放弃/), true);
  app.handleKey({ key: 'enter' });
});

test('dirty editor refresh discard keeps editing the reverted draft in place', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('要丢弃的改动');
  app.handleKey({ key: 'char', char: 'r' });
  assert.equal(app.state.modal?.kind, 'unsaved');
  assert.equal(moveToRow(app, /放弃/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'editor'); // 放弃本轮改动但留在编辑器
  assert.equal(sessionOf(app).draft.title, '翼部护理'); // 草稿回退到基准
  assert.equal(app.state.dirty, false);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- EOF 语义 ----------

test('eof cancels editing with zero writes notice in final frame exit 130 and keys ignored', async (t) => {
  const { world, deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('EOF前脏稿');
  const before = readFileSync(join(world.pagesDir, 'wing-care.json'), 'utf8');
  app.handleKey({ key: 'eof' });
  assert.equal(await app.done, 130);
  assert.equal(readFileSync(join(world.pagesDir, 'wing-care.json'), 'utf8'), before); // 零写入
  assert.match(frameText(app), /cancel|取消/);
  assert.equal(app.handleKey({ key: 'char', char: 'x' }).accepted, false);
});

test('top level q exits with code 0', async (t) => {
  const { deps } = setupTwoInstances(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'instances');
  app.handleKey({ key: 'char', char: 'q' });
  assert.equal(await app.done, 0);
});

// ---------- 帧输出安全、窄屏与滚动 ----------

test('frame output strips control sequences from snapshot values and config text', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-a');
  const evil = fixtureCheckpoint('翼a酸胀', 32.5);
  evil.snapshot.parts.dragonWings.sensations.note = '翼\x1b[31m邪恶\x1b]8;;x\x07尾';
  seedInstance(instDir, evil);
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({
    title: '标题\x1b[7m闪',
    items: [{ pointer: '/snapshot/parts/dragonWings/sensations/note', label: '感受' }],
  }));
  const { deps } = makeDeps(world, [{ id: 'inst-a', statePath: join(instDir, 'body-state.json') }]);
  const app = startTui(deps);
  assert.equal(/\x1b/.test(frameText(app)), false);
  assert.match(frameText(app), /inst-a/);
  assert.equal(moveToRow(app, /翼部护理|标题/), true); // 自定义页高亮即预览
  const frame = frameText(app);
  assert.equal(/\x1b/.test(frame), false);
  assert.match(frame, /邪恶/); // 内容仍在，控制序列被剥离
  app.handleKey({ key: 'ctrl-c' });
});

test('narrow screen keeps every frame line within columns width and tab toggles panes', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui({ ...deps, columns: () => 40 });
  for (const line of app.renderFrame()) {
    assert.ok(displayWidth(line) <= 40, `line too wide: ${line}`);
  }
  openEditorOnWingCare(app);
  const itemsFrame = frameText(app);
  for (const line of app.renderFrame()) {
    assert.ok(displayWidth(line) <= 40, `editor line too wide: ${line}`);
  }
  assert.match(itemsFrame, /条目/);
  app.handleKey({ key: 'tab' }); // 窄屏单栏：切到预览
  const previewFrame = frameText(app);
  assert.match(previewFrame, /预览/);
  assert.notEqual(itemsFrame, previewFrame);
  for (const line of app.renderFrame()) {
    assert.ok(displayWidth(line) <= 40, `preview line too wide: ${line}`);
  }
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('long lists keep the selected row visible in the frame', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-a');
  const big = fixtureCheckpoint('翼a酸胀', 32.5);
  for (let i = 0; i < 60; i += 1) {
    big.snapshot.parts[`part${String(i).padStart(2, '0')}`] = { value: i };
  }
  seedInstance(instDir, big);
  const { deps } = makeDeps(world, [{ id: 'inst-a', statePath: join(instDir, 'body-state.json') }]);
  const app = startTui({ ...deps, rows: () => 24 });
  enterBrowse(app);
  assert.equal(moveToRow(app, /snapshot/), true);
  app.handleKey({ key: 'enter' }); // 展开 snapshot
  assert.equal(moveToRow(app, /parts/), true);
  app.handleKey({ key: 'enter' }); // 展开 parts
  for (let i = 0; i < 30; i += 1) app.handleKey({ key: 'down' });
  const frame = frameText(app);
  assert.match(frame, /❯/); // 选中行在帧内
  assert.match(cursorLine(app), /part2|part3/); // 光标落在下移后的部位行
  assert.match(frame, /part2|part3/); // 光标行内容真实渲染在窗口内
  app.handleKey({ key: 'ctrl-c' });
});

test('pages screen scrolling back up past the window boundary keeps the selected row visible', (t) => {
  // 3 内置页 + 35 自定义页 + 数据浏览器/切回实例 = 40 行；18 行终端窗口 12 行，
  // 到底后反向上移必然逐行退过窗口顶——选中行每一步都必须留在帧内。
  const pages = {};
  for (let i = 0; i < 35; i += 1) {
    pages[`zpage${String(i).padStart(2, '0')}`] = {
      title: `自定义${String(i).padStart(2, '0')}`,
      items: [{ pointer: '/active' }],
    };
  }
  const { deps } = setupSingle(t, { pages });
  const app = startTui({ ...deps, rows: () => 18 });
  assert.equal(app.state.screen, 'pages');
  const expectedRows = [
    '概览', '通知', '动作队列',
    ...Array.from({ length: 35 }, (_, i) => `自定义${String(i).padStart(2, '0')}`),
    '数据浏览器', '切回实例',
  ];
  assert.equal(expectedRows.length, 40);
  // 逐行下行到底：先验证行序推导与夹具一致（光标行须为预期行）
  for (let row = 0; row < expectedRows.length - 1; row += 1) {
    const cursor = cursorLine(app);
    assert.ok(
      cursor.includes(expectedRows[row]),
      `下行第 ${row} 行应为「${expectedRows[row]}」，实得光标行 ${JSON.stringify(cursor)}`,
    );
    app.handleKey({ key: 'down' });
  }
  assert.ok(cursorLine(app).includes('切回实例'), '到底后光标应在「切回实例」');
  // 反向上移逐步退过窗口顶：每帧光标行都必须可见且是预期行
  for (let row = expectedRows.length - 2; row >= 0; row -= 1) {
    app.handleKey({ key: 'up' });
    const cursor = cursorLine(app);
    assert.notEqual(cursor, '', `上移到第 ${row} 行（${expectedRows[row]}）后光标行在帧中不可见`);
    assert.ok(
      cursor.includes(expectedRows[row]),
      `上移第 ${row} 行应为「${expectedRows[row]}」，实得光标行 ${JSON.stringify(cursor)}`,
    );
  }
  app.handleKey({ key: 'ctrl-c' });
});

test('editor with many items keeps the selected item visible while moving', (t) => {
  const { deps } = setupSingle(t, {
    pages: {
      'big-page': {
        title: '大页面',
        items: Array.from({ length: 40 }, (_, i) => ({
          pointer: `/snapshot/parts/dragonWings/fatigueMm`,
          label: `字段${String(i).padStart(2, '0')}`,
        })),
      },
    },
  });
  const app = startTui({ ...deps, rows: () => 24 });
  assert.equal(moveToRow(app, /大页面/), true);
  app.handleKey({ key: 'char', char: 'e' });
  assert.equal(app.state.screen, 'editor');
  for (let i = 0; i < 35; i += 1) app.handleKey({ key: 'down' });
  const frame = frameText(app);
  assert.match(frame, /❯/);
  assert.match(cursorLine(app), /字段3/); // 深度下移后光标行仍在窗口内
  assert.match(frame, /字段3/);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('invalid aspect input shows the error and retrying with valid input applies', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'down' });
  app.handleKey({ key: 'enter' });
  assert.equal(moveToRow(app, /精度/), true);
  app.handleKey({ key: 'enter' });
  app.handleKey({ key: 'backspace' }); // 清掉预填 1
  typeText(app, '-1');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'text'); // 拒绝后仍在输入可修正
  assert.match(frameText(app), /非负整数/);
  // 修正为合法值：清空重输 2
  for (let i = 0; i < 3; i += 1) app.handleKey({ key: 'backspace' });
  typeText(app, '2');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'none');
  assert.equal(sessionOf(app).draft.items[0].precision, 2);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('escape in text input cancels the edit without applying', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'char', char: 't' });
  typeText(app, '不应生效');
  app.handleKey({ key: 'escape' });
  assert.equal(app.state.inputMode, 'none');
  assert.equal(sessionOf(app).draft.title, '翼部护理'); // 未应用
  assert.equal(app.state.dirty, false);
  app.handleKey({ key: 'ctrl-c' });
});

test('renderer picker default choice clears the renderer key', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'down' });
  app.handleKey({ key: 'enter' });
  assert.equal(moveToRow(app, /渲染器/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal?.kind, 'pick-renderer');
  assert.match(cursorLine(app), /raw/); // 默认首项即 raw
  app.handleKey({ key: 'enter' });
  assert.equal('renderer' in sessionOf(app).draft.items[0], false); // 键被清除回退 raw
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('eof in clean state also exits 130 with the cancel notice', async (t) => {
  const { deps } = setupSingle(t);
  const app = startTui(deps);
  app.handleKey({ key: 'eof' });
  assert.equal(await app.done, 130);
  assert.match(frameText(app), /cancel|取消/);
});

test('refresh inside a clean editor rereads the snapshot without guard', (t) => {
  const { deps, counts } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  const before = counts.reads;
  app.handleKey({ key: 'char', char: 'r' });
  assert.equal(app.state.modal, null); // 干净草稿不弹守卫
  assert.equal(counts.reads - before, 1, '编辑器内刷新同样对目标身体只读一次');
  assert.equal(app.state.screen, 'editor');
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 模态 Esc 取消语义（P1-1 回归） ----------

test('escape in aspect modal closes it without input or draft change', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'down' }); // 第一条目
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal?.kind, 'aspect');
  app.handleKey({ key: 'escape' }); // 取消选择：不弹输入、不动草稿
  assert.equal(app.state.modal, null);
  assert.equal(app.state.inputMode, 'none');
  assert.equal(sessionOf(app).draft.items[0].unit, 'mm');
  assert.equal(sessionOf(app).isDirty(), false);
  app.handleKey({ key: 'ctrl-c' });
});

test('escape in renderer picker preserves the existing renderer and stays clean', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  app.handleKey({ key: 'down' });
  app.handleKey({ key: 'enter' });
  assert.equal(moveToRow(app, /渲染器/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal?.kind, 'pick-renderer');
  app.handleKey({ key: 'escape' }); // 取消：bar 保留、不置脏
  assert.equal(app.state.modal, null);
  assert.equal(sessionOf(app).draft.items[0].renderer, 'bar');
  assert.equal(sessionOf(app).isDirty(), false);
  // 明确 Enter 选 <default> 才清除 renderer
  app.handleKey({ key: 'enter' });
  assert.equal(moveToRow(app, /渲染器/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.modal?.kind, 'pick-renderer');
  assert.match(cursorLine(app), /raw/);
  app.handleKey({ key: 'enter' });
  assert.equal('renderer' in sessionOf(app).draft.items[0], false);
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('escape in pick-page with no custom pages dismisses the modal without trapping', (t) => {
  const { deps } = setupSingle(t);
  const app = startTui(deps);
  enterBrowse(app);
  searchInBrowse(app, 'fatigue');
  assert.equal(moveToRow(app, /fatigueMm/), true);
  app.handleKey({ key: 'char', char: '*' });
  assert.equal(app.state.modal?.kind, 'pick-page');
  app.handleKey({ key: 'escape' }); // 无既有页也能直接退出模态
  assert.equal(app.state.modal, null);
  assert.equal(app.state.screen, 'browse');
  assert.equal(app.state.inputMode, 'none');
  app.handleKey({ key: 'ctrl-c' });
});

test('escape in pick-existing-page cancels without adding items or opening the editor', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  enterBrowse(app);
  searchInBrowse(app, 'folded');
  assert.equal(moveToRow(app, /folded/), true);
  app.handleKey({ key: 'char', char: '*' });
  app.handleKey({ key: 'enter' }); // existing
  assert.equal(app.state.modal?.kind, 'pick-existing-page');
  app.handleKey({ key: 'escape' }); // 取消收藏：不加条目、不开编辑器
  assert.equal(app.state.modal, null);
  assert.equal(app.state.screen, 'browse');
  assert.equal(app.state.session, null); // 未开编辑器即未发生 addItem
  app.handleKey({ key: 'ctrl-c' });
});

test('escape in unsaved modal continues editing and revokes the pending exit', (t) => {
  const { deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('守卫Esc');
  app.handleKey({ key: 'ctrl-c' }); // 请求退出被守卫拦下
  assert.equal(app.state.modal?.kind, 'unsaved');
  app.handleKey({ key: 'escape' }); // 安全继续编辑并撤销退出意图
  assert.equal(app.state.modal, null);
  assert.equal(app.state.screen, 'editor');
  assert.equal(app.state.dirty, true);
  app.handleKey({ key: 'ctrl-c' }); // 意图已撤销：重新守卫而非直接退出
  assert.equal(app.state.modal?.kind, 'unsaved');
  app.handleKey({ key: 'enter' }); // 默认继续编辑
  assert.equal(app.state.screen, 'editor');
  app.handleKey({ key: 'ctrl-c' });
  assert.equal(moveToRow(app, /放弃/), true);
  app.handleKey({ key: 'enter' });
});

test('escape in save-error modal continues editing with draft and revokes the intent', (t) => {
  const { world, deps } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('冲突稿');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({ title: '外部', items: [] }));
  app.handleKey({ key: 'ctrl-s' });
  assert.equal(app.state.modal?.kind, 'save-error');
  app.handleKey({ key: 'escape' }); // 安全继续编辑，草稿保留
  assert.equal(app.state.modal, null);
  assert.equal(app.state.screen, 'editor');
  assert.equal(app.state.dirty, true);
  assert.equal(sessionOf(app).draft.title, '冲突稿');
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

// ---------- 页面管理与复制内置页 ----------

test('builtin page e copies into editor as unsaved draft and saving needs a new id', (t) => {
  const { deps, store } = setupSingle(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'pages');
  assert.match(frameText(app), /概览/);
  // 光标初始在内置概览（第一行）
  assert.match(cursorLine(app), /概览/);
  app.handleKey({ key: 'char', char: 'e' });
  assert.equal(app.state.inputMode, 'text'); // 内置页只读：复制另存，先定新 id
  typeText(app, 'my-overview');
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'editor');
  assert.equal(app.state.dirty, true); // 复制入编辑器即未落盘草稿（T8 会话初始干净，由 T7 记 unsavedNew）
  sessionOf(app).ops.setTitle('我的概览');
  app.handleKey({ key: 'ctrl-s' });
  assert.equal(app.state.dirty, false);
  assert.equal(store.listIds().includes('overview'), false); // 内置不落盘
  assert.equal(store.load('my-overview').page.title, '我的概览');
  assert.equal(store.load('my-overview').page.items.length, BUILTIN_PAGES.overview.items.length);
  assert.equal(BUILTIN_PAGES.overview.title, '概览'); // 内置定义不变
  app.handleKey({ key: 'ctrl-c' });
});

test('invalid draft blocks saving with save-error and nothing written', (t) => {
  const { world, deps } = setupSingle(t, {
    pages: {
      'seeded-bad': {
        title: '带病页面',
        items: [
          { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '好的' },
          { pointer: '/snapshot/simulatedSeconds', range: [100, 0] }, // 存量非法条目
        ],
      },
    },
  });
  const app = startTui(deps);
  assert.equal(moveToRow(app, /带病页面/), true);
  // 条目级非法不丢失诊断：列表与预览标注具体条目，其余条目照常可用（T5 itemErrors）
  assert.match(frameText(app), /⚠/);
  assert.match(frameText(app), /带病页面|条目 1/);
  app.handleKey({ key: 'char', char: 'e' });
  assert.equal(app.state.screen, 'editor'); // 单条非法不阻断打开，供编辑修复
  sessionOf(app).ops.setTitle('带病页面改');
  app.handleKey({ key: 'ctrl-s' });
  assert.equal(app.state.modal?.kind, 'save-error'); // invalid 否决保存
  assert.equal(app.state.dirty, true);
  assert.match(frameText(app), /invalid|非法/);
  const onDisk = JSON.parse(readFileSync(join(world.pagesDir, 'seeded-bad.json'), 'utf8'));
  assert.equal(onDisk.title, '带病页面'); // 未写入
  app.handleKey({ key: 'ctrl-c' });
  app.handleKey({ key: 'enter' });
});

test('escape pops one screen at a time and q quits only at top level', async (t) => {
  const { deps } = setupTwoInstances(t);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'instances');
  app.handleKey({ key: 'enter' }); // pages (inst-a)
  assert.equal(app.state.screen, 'pages');
  assert.match(cursorLine(app), /概览/);
  app.handleKey({ key: 'enter' }); // 打开概览页视图
  assert.equal(app.state.screen, 'page');
  app.handleKey({ key: 'escape' });
  assert.equal(app.state.screen, 'pages');
  app.handleKey({ key: 'char', char: 'q' }); // pages 层 q 逐层返回而非退出
  assert.equal(app.state.screen, 'instances');
  app.handleKey({ key: 'char', char: 'q' }); // 顶层 q 退出
  assert.equal(await app.done, 0);
});

test('snapshot read failure is isolated per body and shown honestly', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-mixed');
  seedInstance(instDir, fixtureCheckpoint('翼a酸胀', 32.5), { bodies: ['main', 'beta'] });
  rmSync(join(instDir, 'bodies', 'beta', 'body-state.json')); // beta 存档缺失
  const { deps } = makeDeps(world, [{ id: 'inst-mixed', statePath: join(instDir, 'body-state.json') }]);
  const app = startTui(deps);
  assert.equal(app.state.screen, 'bodies');
  const frame = frameText(app);
  assert.match(frame, /beta/);
  assert.match(frame, /缺失|missing/);
  app.handleKey({ key: 'down' });
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'pages');
  assert.match(frameText(app), /缺失|missing|无法读取/);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- pendingIntent 泄漏（P2-1 回归） ----------

async function settledWithin(promise, ms) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, ms));
  return settled;
}

test('reload after conflict clears the pending intent so later manual saves stay interactive', async (t) => {
  const { world, deps, store } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('本地改动');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({ title: '外部', items: [] }));
  app.handleKey({ key: 'ctrl-c' }); // 脏稿请求退出 → 守卫
  assert.equal(app.state.modal?.kind, 'unsaved');
  assert.equal(moveToRow(app, /保存改动/), true);
  app.handleKey({ key: 'enter' }); // 选保存 → 外部已改 → 冲突
  assert.equal(app.state.modal?.kind, 'save-error');
  assert.equal(moveToRow(app, /重新载入/), true);
  app.handleKey({ key: 'enter' }); // 重载成功必须连旧意图一起清掉
  assert.equal(app.state.modal, null);
  assert.equal(app.state.dirty, false);
  assert.equal(sessionOf(app).draft.title, '外部');
  sessionOf(app).ops.setTitle('重载后改动');
  app.handleKey({ key: 'ctrl-s' }); // 手动保存成功：不得执行残留的退出意图
  assert.equal(app.state.dirty, false);
  assert.equal(app.state.screen, 'editor');
  assert.equal(store.load('wing-care').page.title, '重载后改动');
  assert.equal(await settledWithin(app.done, 25), false, '残留意图会在保存成功后偷退应用');
  assert.equal(app.handleKey({ key: 'down' }).accepted, true); // 应用仍可交互
  assert.equal(app.state.screen, 'editor');
  app.handleKey({ key: 'ctrl-c' }); // 干净退出 130 照常可用
  assert.equal(await app.done, 130);
});

test('cancelling the save-as id input after an invalid retry revokes the pending intent', async (t) => {
  const { world, deps, store } = setupSingle(t, { pages: { 'wing-care': samplePage } });
  const app = startTui(deps);
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('本地改动');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify({ title: '外部', items: [] }));
  app.handleKey({ key: 'ctrl-c' });
  assert.equal(moveToRow(app, /保存改动/), true);
  app.handleKey({ key: 'enter' }); // 冲突 → save-error
  assert.equal(app.state.modal?.kind, 'save-error');
  assert.equal(moveToRow(app, /另存/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'text');
  typeText(app, '!!'); // 非法 id
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.inputMode, 'text'); // 拒绝后留输入重试
  assert.match(frameText(app), /非法 id/);
  app.handleKey({ key: 'escape' }); // 取消另存：待执行意图一并撤销
  assert.equal(app.state.inputMode, 'none');
  assert.equal(app.state.screen, 'editor');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify(samplePage, null, 2)); // 内容回到基线版本
  app.handleKey({ key: 'ctrl-s' }); // 手动保存成功：不得执行残留的退出意图
  assert.equal(app.state.dirty, false);
  assert.equal(app.state.screen, 'editor');
  assert.equal(store.load('wing-care').page.title, '本地改动');
  assert.equal(await settledWithin(app.done, 25), false, '残留意图会在保存成功后偷退应用');
  assert.equal(app.handleKey({ key: 'ctrl-c' }).accepted, true); // 仍能接受按键
  assert.equal(await app.done, 130);
});

// ---------- 页面视图滚动（P2-2 回归） ----------

test('page view scrolling is bounded and reversal moves the window immediately', (t) => {
  const { deps } = setupSingle(t, {
    pages: {
      'long-page': {
        title: '长页',
        items: Array.from({ length: 40 }, (_, i) => ({
          pointer: '/snapshot/parts/dragonWings/fatigueMm',
          label: `长字段${String(i).padStart(2, '0')}`,
        })),
      },
    },
  });
  const app = startTui({ ...deps, rows: () => 24 });
  assert.equal(moveToRow(app, /长页/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'page');
  for (let i = 0; i < 30; i += 1) app.handleKey({ key: 'down' }); // 远超窗口的深度滚动
  const atBottom = frameText(app);
  assert.match(atBottom, /长字段39/); // 滚到底可见末尾条目
  app.handleKey({ key: 'up' }); // 一次回滚就应看见窗口移动
  assert.notEqual(frameText(app), atBottom);
  for (let i = 0; i < 60; i += 1) app.handleKey({ key: 'up' }); // 回顶后继续无效 up
  const atTop = frameText(app);
  assert.match(atTop, /长字段00/);
  app.handleKey({ key: 'down' }); // 反向同样一次即动
  assert.notEqual(frameText(app), atTop);
  app.handleKey({ key: 'ctrl-c' });
});

test('short page view does not scroll and stays stable under scroll keys', (t) => {
  const { deps } = setupSingle(t, {
    pages: {
      'short-page': {
        title: '短页',
        items: [{ pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '唯一字段' }],
      },
    },
  });
  const app = startTui({ ...deps, rows: () => 24 });
  assert.equal(moveToRow(app, /短页/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'page');
  const before = frameText(app);
  assert.match(before, /唯一字段/);
  for (let i = 0; i < 5; i += 1) app.handleKey({ key: 'down' });
  assert.equal(frameText(app), before); // 整页在窗口内：滚动键无效果也无害
  for (let i = 0; i < 5; i += 1) app.handleKey({ key: 'up' });
  assert.equal(frameText(app), before);
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 刷新重定位与单次读取（设计 §三② 回归） ----------

function writeBodiesConfig(rootDir, entries, defaultId) {
  writeFileSync(join(rootDir, 'bodies.json'), JSON.stringify({
    default: defaultId,
    bodies: Object.fromEntries(entries.map(([id, spec]) => [id, spec])),
  }));
}

function pathCountingNavigator() {
  const readsByPath = new Map();
  return {
    readsByPath,
    navigator: {
      listBodies(instance) { return listBodies(instance); },
      readBodySnapshot(statePath) {
        readsByPath.set(statePath, (readsByPath.get(statePath) ?? 0) + 1);
        return readBodySnapshot(statePath);
      },
    },
  };
}

test('refresh relocates the body through bodies.json and never reads the retired path again', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-mig');
  mkdirSync(join(instDir, 'bodies', 'beta'), { recursive: true });
  writeFileSync(join(instDir, 'bodies', 'beta', 'body-state.json'), JSON.stringify(fixtureCheckpoint('旧路径翼', 11)));
  writeBodiesConfig(instDir, [['main', {}], ['beta', {}]], 'main');
  const { deps } = makeDeps(world, [{ id: 'inst-mig', statePath: join(instDir, 'body-state.json') }]);
  const counting = pathCountingNavigator();
  const app = startTui({ ...deps, navigator: counting.navigator });
  assert.equal(app.state.screen, 'bodies'); // 两具身体：停在身体屏
  assert.equal(moveToRow(app, /beta/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'pages');
  assert.match(frameText(app), /旧路径翼/);
  // 迁移：beta 显式搬到实例根内的新目录，旧文件原地保留——刷新后绝不能再读旧路径
  const movedDir = join(instDir, 'relocated-beta');
  mkdirSync(movedDir, { recursive: true });
  writeFileSync(join(movedDir, 'body-state.json'), JSON.stringify(fixtureCheckpoint('新路径翼', 22)));
  writeBodiesConfig(instDir, [['main', {}], ['beta', { statePath: join(movedDir, 'body-state.json') }]], 'main');
  const oldPath = join(instDir, 'bodies', 'beta', 'body-state.json');
  const newPath = join(movedDir, 'body-state.json');
  const before = new Map(counting.readsByPath);
  app.handleKey({ key: 'char', char: 'r' });
  assert.equal(counting.readsByPath.get(newPath) ?? 0, 1, '迁移后新路径恰好读一次');
  assert.equal(counting.readsByPath.get(oldPath) ?? 0, before.get(oldPath) ?? 0, '旧路径禁止再读');
  assert.match(frameText(app), /新路径翼/);
  assert.equal(/旧路径翼/.test(frameText(app)), false);
  app.handleKey({ key: 'ctrl-c' });
});

test('refresh with broken bodies.json refuses stale reads, shows error and recovers on retry', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-brk');
  mkdirSync(join(instDir, 'bodies', 'beta'), { recursive: true });
  writeFileSync(join(instDir, 'body-state.json'), JSON.stringify(fixtureCheckpoint('根翼', 1)));
  writeFileSync(join(instDir, 'bodies', 'beta', 'body-state.json'), JSON.stringify(fixtureCheckpoint('乙翼', 2)));
  writeBodiesConfig(instDir, [['main', {}], ['beta', {}]], 'main');
  const { deps } = makeDeps(world, [{ id: 'inst-brk', statePath: join(instDir, 'body-state.json') }]);
  const counting = pathCountingNavigator();
  const app = startTui({ ...deps, navigator: counting.navigator });
  assert.equal(moveToRow(app, /beta/), true);
  app.handleKey({ key: 'enter' });
  const betaPath = join(instDir, 'bodies', 'beta', 'body-state.json');
  const readsBeforeBreak = new Map(counting.readsByPath);
  writeFileSync(join(instDir, 'bodies.json'), '{ broken json'); // 配置损坏
  app.handleKey({ key: 'char', char: 'r' });
  assert.equal(counting.readsByPath.get(betaPath) ?? 0, readsBeforeBreak.get(betaPath) ?? 0, '定位失败禁止按旧路径读档');
  const brokenFrame = frameText(app);
  assert.match(brokenFrame, /无法读取|配置|损坏|Invalid/i);
  assert.match(brokenFrame, /按 r 刷新/); // 明确提示可重试
  assert.equal(app.state.screen, 'pages'); // 不静默退到别处
  writeBodiesConfig(instDir, [['main', {}], ['beta', {}]], 'main'); // 修复配置
  app.handleKey({ key: 'char', char: 'r' });
  assert.match(frameText(app), /乙翼/); // 重试后恢复
  assert.equal(counting.readsByPath.get(betaPath) - readsBeforeBreak.get(betaPath), 1, '恢复后只补读一次');
  app.handleKey({ key: 'ctrl-c' });
});

test('refresh after the body id disappears shows a clear error instead of reading stale paths', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-gone');
  mkdirSync(join(instDir, 'bodies', 'beta'), { recursive: true });
  writeFileSync(join(instDir, 'body-state.json'), JSON.stringify(fixtureCheckpoint('根翼', 1)));
  writeFileSync(join(instDir, 'bodies', 'beta', 'body-state.json'), JSON.stringify(fixtureCheckpoint('乙翼', 2)));
  writeBodiesConfig(instDir, [['main', {}], ['beta', {}]], 'main');
  const { deps } = makeDeps(world, [{ id: 'inst-gone', statePath: join(instDir, 'body-state.json') }]);
  const counting = pathCountingNavigator();
  const app = startTui({ ...deps, navigator: counting.navigator });
  assert.equal(moveToRow(app, /beta/), true);
  app.handleKey({ key: 'enter' });
  writeBodiesConfig(instDir, [['main', {}]], 'main'); // beta 从配置消失
  const betaPath = join(instDir, 'bodies', 'beta', 'body-state.json');
  const before = new Map(counting.readsByPath);
  app.handleKey({ key: 'char', char: 'r' });
  const frame = frameText(app);
  assert.match(frame, /消失|不存在|无法读取/);
  assert.match(frame, /按 r 刷新/);
  assert.equal(counting.readsByPath.get(betaPath) ?? 0, before.get(betaPath) ?? 0, '消失的身体禁止再按旧路径读档');
  app.handleKey({ key: 'ctrl-c' });
});

test('refresh after the instance registration is removed shows error and never reads the archive', (t) => {
  const { deps, registry } = setupSingle(t);
  const counting = pathCountingNavigator();
  const app = startTui({ ...deps, navigator: counting.navigator });
  assert.equal(app.state.screen, 'pages');
  registry.removeInstance('inst-a'); // 登记被外部移除
  const before = new Map(counting.readsByPath);
  app.handleKey({ key: 'char', char: 'r' });
  const frame = frameText(app);
  assert.match(frame, /消失|不存在|无法读取/);
  assert.match(frame, /按 r 刷新/);
  for (const [path, count] of counting.readsByPath) {
    assert.equal(count, before.get(path) ?? 0, `登记消失后不应再读 ${path}`);
  }
  app.handleKey({ key: 'ctrl-c' });
});

test('refresh while editing stays in the editor and keeps the dirty guard intact', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-ed');
  mkdirSync(join(instDir, 'bodies', 'beta'), { recursive: true });
  writeFileSync(join(instDir, 'body-state.json'), JSON.stringify(fixtureCheckpoint('根翼', 1)));
  writeFileSync(join(instDir, 'bodies', 'beta', 'body-state.json'), JSON.stringify(fixtureCheckpoint('乙翼', 2)));
  writeBodiesConfig(instDir, [['main', {}], ['beta', {}]], 'main');
  writeFileSync(join(world.pagesDir, 'wing-care.json'), JSON.stringify(samplePage, null, 2));
  const { deps } = makeDeps(world, [{ id: 'inst-ed', statePath: join(instDir, 'body-state.json') }]);
  const app = startTui(deps);
  assert.equal(moveToRow(app, /beta/), true);
  app.handleKey({ key: 'enter' });
  openEditorOnWingCare(app);
  sessionOf(app).ops.setTitle('编辑中');
  writeFileSync(join(instDir, 'bodies.json'), '{ broken json'); // 刷新期间定位失败
  app.handleKey({ key: 'char', char: 'r' }); // 脏稿守卫先拦
  assert.equal(app.state.modal?.kind, 'unsaved');
  app.handleKey({ key: 'enter' }); // 继续编辑：不执行刷新
  assert.equal(app.state.screen, 'editor');
  assert.equal(app.state.dirty, true);
  sessionOf(app).discard();
  app.handleKey({ key: 'char', char: 'r' }); // 干净后刷新：定位失败但留在编辑器、如实报错
  assert.equal(app.state.screen, 'editor');
  assert.match(frameText(app), /无法读取|Invalid|配置/);
  assert.match(frameText(app), /按 r 刷新/);
  app.handleKey({ key: 'ctrl-c' });
});

test('instance with zero bodies shows guidance instead of a dead empty list', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-zero');
  seedInstance(instDir, fixtureCheckpoint('翼a酸胀', 32.5));
  const { deps } = makeDeps(world, [{ id: 'inst-zero', statePath: join(instDir, 'body-state.json') }]);
  const emptyNavigator = {
    listBodies() { return { ok: true, bodies: [] }; }, // 合法配置下不可达，防御性指引（远程形态可达）
    readBodySnapshot,
  };
  const app = startTui({ ...deps, navigator: emptyNavigator });
  assert.equal(app.state.screen, 'bodies');
  const frame = frameText(app);
  assert.match(frame, /无身体|没有任何身体/);
  assert.match(frame, /r 刷新|按 r/); // 指引含下一步操作
  assert.match(frame, /Esc|q/); // 指引含退出路径
  app.handleKey({ key: 'enter' }); // 空列表 Enter 不得误入
  assert.equal(app.state.screen, 'bodies');
  app.handleKey({ key: 'ctrl-c' });
});

// ---------- 缓存生命周期：失败失效与手动进入新鲜读取（R2 P2-1 回归） ----------

function seedMultiBodyInstance(t, instDir, bodyIds) {
  mkdirSync(join(instDir), { recursive: true });
  writeFileSync(join(instDir, 'body-state.json'), JSON.stringify(fixtureCheckpoint('根翼', 1)));
  writeBodiesConfig(instDir, bodyIds.map((id) => [id, {}]), bodyIds[0]);
  for (const id of bodyIds) {
    if (id === bodyIds[0]) continue; // default 用根存档
    mkdirSync(join(instDir, 'bodies', id), { recursive: true });
    writeFileSync(join(instDir, 'bodies', id, 'body-state.json'), JSON.stringify(fixtureCheckpoint(`${id}翼原版`, 7)));
  }
}

test('failed refresh invalidates the stale body list so old values cannot reappear', (t) => {
  const world = makeWorld(t);
  const instA = join(world.root, 'inst-a');
  const instB = join(world.root, 'inst-b');
  const instC = join(world.root, 'inst-c');
  seedMultiBodyInstance(t, instA, ['main', 'beta']);
  seedInstance(instB, fixtureCheckpoint('乙实例', 3));
  seedInstance(instC, fixtureCheckpoint('丙实例', 4));
  const instances = [
    { id: 'inst-a', statePath: join(instA, 'body-state.json') },
    { id: 'inst-b', statePath: join(instB, 'body-state.json') },
    { id: 'inst-c', statePath: join(instC, 'body-state.json') },
  ];
  const { deps, registry } = makeDeps(world, instances);
  const counting = pathCountingNavigator();
  const app = startTui({ ...deps, navigator: counting.navigator });
  assert.equal(app.state.screen, 'instances');
  assert.equal(moveToRow(app, /inst-a/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'bodies');
  assert.equal(moveToRow(app, /beta/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'pages');
  assert.match(frameText(app), /beta翼原版/);
  const betaPath = join(instA, 'bodies', 'beta', 'body-state.json');
  const readsBefore = new Map(counting.readsByPath);
  // 外部：撤销实例登记 + 改写 beta 存档
  registry.removeInstance('inst-a');
  writeFileSync(betaPath, JSON.stringify(fixtureCheckpoint('beta翼外部改', 9)));
  app.handleKey({ key: 'char', char: 'r' });
  const failedFrame = frameText(app);
  assert.match(failedFrame, /已从登记中消失/);
  assert.match(failedFrame, /按 r 重试|按 r 刷新/);
  assert.equal(/beta翼原版/.test(failedFrame), false, '报错帧不得展示陈旧值');
  assert.equal(counting.readsByPath.get(betaPath) ?? 0, readsBefore.get(betaPath) ?? 0, '失败刷新禁止读旧路径');
  assert.equal(app.state.screen, 'pages'); // 留在失败页，不静默退到别处
  // Esc 导航：旧列表已失效，任何帧都不得再出现陈旧 beta 内容
  app.handleKey({ key: 'escape' });
  const afterEscScreen = app.state.screen;
  assert.notEqual(afterEscScreen, 'bodies', '失效后不得回到残留旧摘要的身体列表');
  for (const line of app.renderFrame()) {
    assert.equal(/beta翼原版/.test(line), false, `陈旧值借导航复活：${line}`);
  }
  // 重新登记后刷新恢复，再重选 beta：全程不得展示旧值
  registry.addInstance({ id: 'inst-a', statePath: join(instA, 'body-state.json') });
  assert.equal(app.handleKey({ key: 'char', char: 'r' }).accepted, true); // 应用未退出，刷新仍被接受
  assert.equal(moveToRow(app, /inst-a/), true);
  app.handleKey({ key: 'enter' });
  if (app.state.screen === 'bodies') {
    assert.equal(moveToRow(app, /beta/), true);
    app.handleKey({ key: 'enter' });
  }
  assert.equal(app.state.screen, 'pages');
  const finalFrame = frameText(app);
  assert.match(finalFrame, /beta翼外部改/);
  assert.equal(/beta翼原版/.test(finalFrame), false);
  app.handleKey({ key: 'ctrl-c' });
});

test('manual re-entry relocates by body id and reads the target exactly once', (t) => {
  const world = makeWorld(t);
  const instDir = join(world.root, 'inst-m');
  seedMultiBodyInstance(t, instDir, ['main', 'beta', 'gamma']);
  const { deps } = makeDeps(world, [{ id: 'inst-m', statePath: join(instDir, 'body-state.json') }]);
  const counting = pathCountingNavigator();
  const app = startTui({ ...deps, navigator: counting.navigator });
  assert.equal(app.state.screen, 'bodies');
  assert.equal(moveToRow(app, /beta/), true);
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'pages');
  assert.match(frameText(app), /beta翼原版/);
  app.handleKey({ key: 'escape' }); // 普通退回身体列表，无任何失败
  assert.equal(app.state.screen, 'bodies');
  // 外部：重排 bodies.json 键序 + 把 beta 显式迁到新目录并写入新内容
  const movedDir = join(instDir, 'relocated-beta');
  mkdirSync(movedDir, { recursive: true });
  writeFileSync(join(movedDir, 'body-state.json'), JSON.stringify(fixtureCheckpoint('beta翼迁移后新值', 21)));
  writeFileSync(join(instDir, 'bodies.json'), JSON.stringify({
    default: 'main',
    bodies: {
      gamma: {},
      beta: { statePath: join(movedDir, 'body-state.json') },
      main: {},
    },
  }));
  const oldBetaPath = join(instDir, 'bodies', 'beta', 'body-state.json');
  const newBetaPath = join(movedDir, 'body-state.json');
  const mainPath = join(instDir, 'body-state.json');
  const before = new Map(counting.readsByPath);
  assert.equal(moveToRow(app, /beta/), true); // 行模型是进入当批的，但 Enter 必须按 id 重定位
  app.handleKey({ key: 'enter' });
  assert.equal(app.state.screen, 'pages');
  const frame = frameText(app);
  assert.match(frame, /beta翼迁移后新值/, '重进必须读到迁移后的新存档内容');
  assert.equal(/beta翼原版/.test(frame), false, '不得复用首次进入那批陈旧读数');
  assert.equal((counting.readsByPath.get(newBetaPath) ?? 0) - (before.get(newBetaPath) ?? 0), 1, '本次进入对目标恰读一次');
  assert.equal(counting.readsByPath.get(oldBetaPath) ?? 0, before.get(oldBetaPath) ?? 0, '重排/迁移后不得按行下标读旧路径');
  assert.equal(counting.readsByPath.get(mainPath) ?? 0, before.get(mainPath) ?? 0, '手动进入只读目标身体，不重读其余身体');
  assert.match(frame, /beta/);
  app.handleKey({ key: 'ctrl-c' });
});
