import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createEditorSession } from '../src/editor.js';
import { createPageStore } from '../src/page-store.js';
import { evaluatePage, BUILTIN_PAGES } from '../src/projection.js';
import { renderEvaluatedPage } from '../src/page-render.js';
import { createRendererRegistry } from '../src/renderers.js';
import { displayWidth } from '../src/text-safe.js';

// 每个测试独立 mkdtemp 夹具目录（0700，镜像 CLI 私有 pages/ 目录），结束即清理。
function fixtureDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-body-editor-'));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const registry = createRendererRegistry();
const renderArgs = { registry, width: 40, hideInvisible: true };

const checkpoint = {
  schemaVersion: 3,
  active: true,
  wallTimeMs: 1700000000000,
  boundSessionId: null,
  snapshot: {
    simulatedSeconds: 3600,
    parts: {
      dragonWings: {
        fatigueMm: 42.35,
        folded: false,
        sensations: ['翼根酸胀'],
      },
    },
  },
  notifications: [],
  actions: {
    'act-1': { id: 'act-1', kind: 'drink', status: 'applied' },
  },
  pendingActionIds: ['act-1'],
};

function wingPage() {
  return {
    title: '翼部护理',
    items: [
      { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
      { pointer: '/snapshot/parts/dragonWings/folded', label: '收翼', renderer: 'badge', order: 2 },
      { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 3 },
    ],
  };
}

function wingPageExternal() {
  const page = wingPage();
  page.title = '外部标题';
  page.items[0].label = '外部标签';
  return page;
}

function openSession(store, id) {
  const loaded = store.load(id);
  assert.equal(loaded.ok, true, `夹具前置：${id} 可加载`);
  return createEditorSession({ store, pageId: id, draft: loaded.page, baseVersion: loaded.version });
}

function seedValid(store, id, page) {
  assert.equal(store.save(id, page, { baseVersion: null }).ok, true, `夹具前置：${id} 可保存`);
}

function labelPosition(lines, label) {
  return lines.findIndex((line) => line.includes(`${label}：`));
}

test('editor draft validation preview consistency and conflict retention', (t) => {
  // 变异点：op 不校验即写、preview 另起管线、save 不复核版本、conflict 丢草稿、
  // discard 不回退内容，都会破坏「编辑产物与手写配置同一文件模型」契约
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  seedValid(store, 'wing-care', wingPage());
  const opened = store.load('wing-care');
  const beforeLen = opened.page.items.length;

  const session = createEditorSession({ store, pageId: 'wing-care', draft: opened.page, baseVersion: opened.version });
  assert.equal(session.isDirty(), false, '会话初始化干净');

  // 即时校验：非法值当场拒绝且不误置 dirty
  assert.equal(session.ops.setPrecision(0, -1).ok, false, 'precision 必须非负整数');
  assert.equal(session.ops.setPrecision(0, 1.5).ok, false);
  assert.equal(session.ops.setRange(0, [100, 0]).ok, false, 'range 必须 min < max');
  assert.equal(typeof session.ops.setRange(0, [100, 0]).message, 'string', '拒绝须带可读原因');
  assert.equal(session.ops.setLabel(99, '越界').ok, false, '下标越界拒绝');
  assert.equal(session.isDirty(), false, '被拒绝的 op 不置 dirty');

  // 收藏前先验证非法指针拒绝路径：草稿与 dirty 均不受影响
  assert.equal(session.ops.addItem('/bad~2escape').ok, false, '非法转义指针拒绝');
  assert.equal(session.ops.addItem(42).ok, false, '非字符串指针拒绝');
  assert.equal(session.isDirty(), false, '被拒 addItem 不置 dirty');

  // 收藏 = 草稿加条目；未保存磁盘不变
  assert.equal(session.ops.addItem('/snapshot/parts/dragonWings/fatigueMm').ok, true);
  assert.equal(session.draft.items.length, beforeLen + 1);
  assert.equal(session.draft.items[beforeLen].pointer, '/snapshot/parts/dragonWings/fatigueMm');
  assert.equal(session.isDirty(), true);
  assert.equal(store.load('wing-care').page.items.length, beforeLen, '未保存磁盘不变');

  // discard 放弃草稿零写入并清零 dirty
  session.discard();
  assert.equal(session.isDirty(), false, '取消零写入');
  assert.equal(session.draft.items.length, beforeLen, '放弃后草稿回到打开时内容');
  assert.equal(store.load('wing-care').page.items.length, beforeLen);

  // 编辑 → 预览与保存后渲染同管线同快照同宽度 → 逐字节一致
  assert.equal(session.ops.setRange(0, [0, 200]).ok, true);
  const previewLines = session.preview(checkpoint, { registry, width: 40 });
  assert.ok(Array.isArray(previewLines) && previewLines.length > 0, 'preview 返回文本行数组');
  assert.notDeepEqual(
    previewLines,
    renderEvaluatedPage(evaluatePage(opened.page, checkpoint), renderArgs).lines,
    '预览反映草稿改动而非打开时内容',
  );
  const saved = session.save();
  assert.equal(saved.ok, true);
  assert.equal(typeof saved.version.digest, 'string');
  const afterSave = renderEvaluatedPage(evaluatePage(store.load('wing-care').page, checkpoint), renderArgs).lines;
  assert.deepEqual(previewLines, afterSave, '预览与成品逐字节一致');
  assert.equal(session.isDirty(), false, 'save 成功重置 dirty');

  // 同一会话再次编辑保存走更新后的 baseVersion
  assert.equal(session.ops.setTitle('新标题').ok, true);
  assert.equal(session.save().ok, true, '同一会话连续保存');
  assert.equal(store.load('wing-care').page.title, '新标题');

  // save 成功后 base 前进：再次编辑放弃回到上次保存内容而非打开时内容
  session.ops.setTitle('临时改动');
  session.discard();
  assert.equal(session.draft.title, '新标题', '放弃回退点是上次成功保存');
  assert.equal(session.isDirty(), false);

  // 外部改动 → 冲突拒绝覆盖、草稿原样保留可另存
  assert.equal(session.ops.setLabel(0, '翼疲劳改').ok, true);
  writeFileSync(join(dir, 'wing-care.json'), JSON.stringify(wingPageExternal(), null, 2));
  const conflicted = session.save();
  assert.equal(conflicted.ok, false);
  assert.equal(conflicted.error.kind, 'conflict');
  assert.equal(session.draft.items[0].label, '翼疲劳改', '冲突后草稿保留');
  assert.equal(session.isDirty(), true, '冲突不消 dirty');
  assert.equal(store.load('wing-care').page.title, '外部标题', '外部内容不被覆盖');

  // 冲突草稿另存新 id：baseVersion null 新会话落盘，原页保持外部内容
  const salvage = createEditorSession({ store, pageId: 'wing-care-copy', draft: session.draft, baseVersion: null });
  assert.equal(salvage.save().ok, true);
  assert.equal(store.load('wing-care-copy').page.items[0].label, '翼疲劳改');
  assert.equal(store.load('wing-care').page.title, '外部标题', '另存不动原页');

  // 编辑现有页（打开外部版）→ 放弃回到打开时内容
  const fresh = openSession(store, 'wing-care');
  fresh.ops.setTitle('又改标题');
  fresh.discard();
  assert.equal(fresh.draft.title, '外部标题', '放弃回到打开时内容');
});

test('validate separates invalid from missing and only invalid blocks save', (t) => {
  // 变异点：missing 若否决保存或无 checkpoint 也报 missing，三态语义与
  // 「missing 只标注、invalid 才拦截」契约同时失效
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const mixed = {
    title: '混合校验',
    items: [
      { pointer: '/active', label: '开关', renderer: 'badge' },
      { pointer: '/snapshot/noSuchPart/x', label: '不存在' },
      { pointer: '/active', precision: -1 },
      { label: '缺 pointer' },
      { pointer: '/bad~2escape' },
      { pointer: '/also/missing', precision: -1 },
    ],
  };
  // 单条非法页无法经 save 落盘（严格校验），直接写文件镜像手工产物
  writeFileSync(join(dir, 'mixed-check.json'), JSON.stringify(mixed));
  const loaded = store.load('mixed-check');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.itemErrors.length, 4, '夹具前置：四条非法条目');

  const session = createEditorSession({ store, pageId: 'mixed-check', draft: loaded.page, baseVersion: loaded.version });

  // 含非法条目的草稿照样可预览（错误行降级渲染），不抛错不阻断
  const previewLines = session.preview(checkpoint, { registry, width: 40 });
  assert.ok(Array.isArray(previewLines) && previewLines.length > 0, '非法草稿预览照常出行');

  // 不传 checkpoint 只查语法/结构
  const structural = session.validate();
  assert.equal(structural.ok, false);
  assert.ok(structural.issues.every((issue) => issue.kind === 'invalid'), '不传快照只有 invalid');
  assert.deepEqual(structural.issues.map((issue) => issue.item), [2, 3, 4, 5], 'invalid 定位到 0 基条目');

  // 传入 checkpoint 另对快照求值区分 missing；同一条目可同时 invalid+missing 独立标注
  const evaluated = session.validate(checkpoint);
  assert.equal(evaluated.ok, false, '存在 invalid → ok false');
  assert.deepEqual([...new Set(evaluated.issues.map((issue) => issue.kind))].sort(), ['invalid', 'missing']);
  const missingIssues = evaluated.issues.filter((issue) => issue.kind === 'missing');
  assert.deepEqual(missingIssues.map((issue) => issue.item), [1, 5], 'missing 定位到路径不存在的条目');
  assert.equal(
    evaluated.issues.some((issue) => issue.item === 5 && issue.kind === 'invalid'),
    true,
    '同一条目的 invalid 与 missing 独立标注',
  );
  assert.ok(missingIssues.every((issue) => typeof issue.message === 'string' && issue.message.length > 0));

  // invalid 否决保存，磁盘原样不动、草稿完整保留供逐项修正
  const refused = session.save();
  assert.equal(refused.ok, false);
  assert.equal(refused.error.kind, 'invalid');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'mixed-check.json'), 'utf8')), mixed, '拒绝保存时磁盘不动');
  assert.equal(session.draft.items.length, 6, '草稿完整保留含非法条目');

  // 逐项修正 + 删除非法条目后可保存；missing 只标注不否决
  assert.equal(session.ops.setPrecision(2, 1).ok, true, '非法条目可逐项修正');
  assert.equal(session.ops.setPrecision(5, 0).ok, true, 'invalid+missing 条目同样可修正');
  assert.equal(session.ops.removeItem(4).ok, true, '先删靠后下标避免位移');
  assert.equal(session.ops.removeItem(3).ok, true);
  assert.equal(session.validate().ok, true, 'invalid 清零');
  assert.equal(session.validate().issues.length, 0, 'missing 路径语法合法，无快照不报');
  const onlyMissing = session.validate(checkpoint);
  assert.equal(onlyMissing.ok, true, 'missing 不影响 ok');
  assert.deepEqual(onlyMissing.issues.map((issue) => issue.item), [1, 3], '剩余两条 missing');
  assert.ok(onlyMissing.issues.every((issue) => issue.kind === 'missing'));
  assert.equal(session.save().ok, true, 'missing 不阻止保存');
  const savedPage = store.load('mixed-check');
  assert.equal(savedPage.page.items.length, 4, '6 条删 2 条剩 4 条');
  assert.deepEqual(
    evaluatePage(savedPage.page, checkpoint).items.map((item) => item.status),
    ['found', 'missing', 'found', 'missing'],
    '保存产物在快照上求值三态分明',
  );
});

test('copying a builtin page saves as new id without touching the builtin definition or disk', (t) => {
  // 变异点：浅拷贝污染深冻结内置定义、复制即落盘、另存撞名覆盖已存页，
  // 都会违反「内置页只读不落盘、复制另存新 id 才可编辑」
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const originalTitle = BUILTIN_PAGES.overview.title;

  const copy = createEditorSession({ store, pageId: 'my-overview', draft: store.copyOf('overview'), baseVersion: null });
  assert.equal(copy.isDirty(), false, '复制会话初始化干净');
  copy.ops.setTitle('我的概览');
  assert.equal(copy.save().ok, true);
  assert.equal(
    [store.listIds().includes('overview'), BUILTIN_PAGES.overview.title === originalTitle].join(),
    'false,true',
    '内置页不落盘、原定义不变',
  );
  assert.equal(store.load('my-overview').page.title, '我的概览');
  assert.equal(store.load('my-overview').page.items.length, BUILTIN_PAGES.overview.items.length, '标题只是显示文本，条目全量复制');

  // 复制产物可继续编辑再保存（baseVersion null 首次落盘后走版本复核）
  const edit = openSession(store, 'my-overview');
  assert.equal(edit.ops.removeItem(0).ok, true);
  assert.equal(edit.save().ok, true);
  assert.equal(store.load('my-overview').page.items.length, BUILTIN_PAGES.overview.items.length - 1);

  // 新建语义撞已存在 id → conflict 拒绝覆盖
  const clash = createEditorSession({ store, pageId: 'my-overview', draft: store.copyOf('overview'), baseVersion: null });
  const clashResult = clash.save();
  assert.equal(clashResult.ok, false);
  assert.equal(clashResult.error.kind, 'conflict', '新建/另存重名拒绝覆盖');
  assert.equal(store.load('my-overview').page.title, '我的概览', '已存页不被覆盖');
});

test('moveItem repositions entries and changes render order with minimal order adjustment', (t) => {
  // 变异点：只挪数组位置不做任何 order 调整时，显式 order 会压过移动意图——
  // 渲染仍按旧 order 排序，移动形同虚设；无显式 order 的页凭空写入 order 键属于无谓改动
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const ranked = {
    title: '排序',
    items: [
      { pointer: '/active', label: '甲', renderer: 'badge', order: 10 },
      { pointer: '/active', label: '乙', renderer: 'badge', order: 20 },
      { pointer: '/active', label: '丙', renderer: 'badge', order: 30 },
    ],
  };
  seedValid(store, 'ranked', ranked);
  const session = openSession(store, 'ranked');

  const before = session.preview(checkpoint, { registry, width: 40 });
  assert.ok(labelPosition(before, '甲') < labelPosition(before, '丙'), '移动前甲在丙前');

  // 后移（向数组前部移动）：显式排序妨碍方向时，被移项与目标位条目同 rank，声明序打破平局
  assert.equal(session.ops.moveItem(2, 0).ok, true, '零基移动到目标位置');
  assert.deepEqual(session.draft.items.map((item) => item.label), ['丙', '甲', '乙']);
  assert.equal(session.draft.items[0].order, 10, '被移项丙与目标位甲同 rank');
  assert.equal(session.draft.items[1].order, 10, '未触碰条目甲的 order 原值保留');
  assert.equal(session.draft.items[2].order, 20, '未触碰条目乙的 order 原值保留');
  const after = session.preview(checkpoint, { registry, width: 40 });
  assert.ok(
    labelPosition(after, '丙') < labelPosition(after, '甲') && labelPosition(after, '甲') < labelPosition(after, '乙'),
    '渲染顺序随移动实际改变',
  );

  // 目标位无显式 order 时删除被移项 order 键达成同 rank（声明序打破平局）
  const negative = {
    title: '负序',
    items: [
      { pointer: '/active', label: '负', renderer: 'badge', order: -5 },
      { pointer: '/active', label: '邻', renderer: 'badge' },
    ],
  };
  seedValid(store, 'neg-order', negative);
  const negSession = openSession(store, 'neg-order');
  const negBefore = negSession.preview(checkpoint, { registry, width: 40 });
  assert.ok(labelPosition(negBefore, '负') < labelPosition(negBefore, '邻'), '夹具前置：负 order 先渲染');
  assert.equal(negSession.ops.moveItem(0, 1).ok, true);
  assert.ok(!Object.hasOwn(negSession.draft.items[1], 'order'), '目标无显式 order 时删除被移项该键');
  const negAfter = negSession.preview(checkpoint, { registry, width: 40 });
  assert.ok(labelPosition(negAfter, '邻') < labelPosition(negAfter, '负'), '删除 order 后渲染顺序随移动颠倒');

  // 下标越界与非整数拒绝
  for (const [from, to] of [[-1, 0], [0, 3], [0, -1], [1.5, 0], [0, 'x']]) {
    assert.equal(session.ops.moveItem(from, to).ok, false, `moveItem(${from}, ${to}) 拒绝`);
  }
  assert.equal(session.ops.removeItem(3).ok, false);
  assert.equal(session.ops.removeItem(-1).ok, false);

  // 无显式 order 的页移动后不凭空写入 order 键，数组序即渲染序
  const plain = {
    title: '无序号',
    items: [
      { pointer: '/active', label: '一' },
      { pointer: '/active', label: '二' },
      { pointer: '/active', label: '三' },
    ],
  };
  seedValid(store, 'plain', plain);
  const plainSession = openSession(store, 'plain');
  assert.equal(plainSession.ops.moveItem(0, 2).ok, true);
  assert.deepEqual(plainSession.draft.items.map((item) => item.label), ['二', '三', '一']);
  assert.ok(plainSession.draft.items.every((item) => !Object.hasOwn(item, 'order')), '无显式 order 不凭空添加');
  const plainLines = plainSession.preview(checkpoint, { registry, width: 40 });
  assert.ok(
    labelPosition(plainLines, '二') < labelPosition(plainLines, '三') && labelPosition(plainLines, '三') < labelPosition(plainLines, '一'),
    '无 order 时数组序即渲染序',
  );

  // 分组条目：同组内移动生效（分组排序 = order + 声明序，调整后组内按数组序）
  const grouped = {
    title: '分组',
    items: [
      { pointer: '/active', label: '组甲', renderer: 'badge', group: 'g', order: 5 },
      { pointer: '/active', label: '组乙', renderer: 'badge', group: 'g', order: 6 },
      { pointer: '/active', label: '散丙', renderer: 'badge', order: 0 },
    ],
  };
  seedValid(store, 'grouped', grouped);
  const groupedSession = openSession(store, 'grouped');
  const groupedBefore = groupedSession.preview(checkpoint, { registry, width: 40 });
  assert.ok(labelPosition(groupedBefore, '组甲') < labelPosition(groupedBefore, '组乙'), '移动前组甲在组乙前');
  assert.equal(groupedSession.ops.moveItem(0, 1).ok, true);
  const groupedAfter = groupedSession.preview(checkpoint, { registry, width: 40 });
  assert.ok(labelPosition(groupedAfter, '组乙') < labelPosition(groupedAfter, '组甲'), '同组移动后渲染顺序实际颠倒');
});

test('moveItem in-place is config-preserving and real moves never reorder untouched entries or groups', (t) => {
  // 变异点：全量归一 order 会让无操作移动改变页面外观、翻转未触碰条目乃至整组的
  // 相对渲染顺序——编辑一个条目不得重写与它无关的显示声明
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const nonMonotonic = () => ({
    title: '非单调',
    items: [
      { pointer: '/active', label: 'A', renderer: 'badge', order: 5 },
      { pointer: '/active', label: 'B', renderer: 'badge' },
      { pointer: '/active', label: 'C', renderer: 'badge' },
    ],
  });
  seedValid(store, 'nonmono', nonMonotonic());

  const position = (session) => {
    const lines = session.preview(checkpoint, { registry, width: 40 });
    const pos = {};
    for (const [i, line] of lines.entries()) {
      const match = line.match(/^(.+?)：/u);
      if (match && !(match[1] in pos)) {
        pos[match[1]] = i;
      }
    }
    return pos;
  };
  const relativeOrder = (pos) => ['A', 'B', 'C'].sort((x, y) => pos[x] - pos[y]).join(',');

  // 原位移动（from == to）：配置逐字节不变、预览逐行不变；成功操作依简报置 dirty
  const inPlace = openSession(store, 'nonmono');
  assert.equal(relativeOrder(position(inPlace)), 'B,C,A', '夹具前置：缺省 order 0 的 B/C 先于 order 5 的 A');
  const snapshotBefore = JSON.stringify(inPlace.draft);
  const linesBefore = inPlace.preview(checkpoint, { registry, width: 40 });
  assert.equal(inPlace.ops.moveItem(1, 1).ok, true);
  assert.equal(JSON.stringify(inPlace.draft), snapshotBefore, '原位移动完整保留配置');
  assert.deepEqual(inPlace.preview(checkpoint, { registry, width: 40 }), linesBefore, '原位移动预览逐行不变');
  assert.equal(inPlace.isDirty(), true, '成功操作依简报置 dirty');
  assert.deepEqual(position(inPlace), position(openSession(store, 'nonmono')), '原位移动渲染序不变');

  // 真实移动 B 到最前：B 本已渲染最前，未触碰的 C 与 A 相对序不得翻转
  const moved = openSession(store, 'nonmono');
  assert.equal(moved.ops.moveItem(1, 0).ok, true);
  assert.deepEqual(moved.draft.items.map((item) => item.label), ['B', 'A', 'C'], '声明序移至目标位置');
  assert.equal(relativeOrder(position(moved)), 'B,C,A', '未触碰条目相对渲染序不翻转');
  assert.equal(moved.draft.items[1].order, 5, '未触碰条目 A 的 order 原值保留');
  assert.ok(!Object.hasOwn(moved.draft.items[0], 'order'), '被移项 B 无 order 键不凭空添加');
  assert.ok(!Object.hasOwn(moved.draft.items[2], 'order'), '未触碰条目 C 保持无 order 键');

  // 显式排序不妨碍方向时不做任何改写：A(order 5) 前移本就渲染最后，数组位置移动渲染不变
  const visualVacuous = openSession(store, 'nonmono');
  assert.equal(visualVacuous.ops.moveItem(0, 2).ok, true);
  assert.ok(!Object.hasOwn(visualVacuous.draft.items[0], 'order') && !Object.hasOwn(visualVacuous.draft.items[1], 'order'), '未触碰条目不凭空添加 order');
  assert.equal(visualVacuous.draft.items[2].order, 5, '被移项 A 的 order 原值保留');
  assert.equal(relativeOrder(position(visualVacuous)), 'B,C,A', '显式 order 主导时渲染不随数组移动变化（声明事实）');

  // 组序保真：无操作移动不翻转与本次移动无关的整组顺序
  const grouped = () => ({
    title: '组序',
    items: [
      { pointer: '/active', label: 'X1', renderer: 'badge', group: 'x', order: 5 },
      { pointer: '/active', label: 'Y1', renderer: 'badge', group: 'y', order: 1 },
      { pointer: '/active', label: 'X2', renderer: 'badge', group: 'x', order: 6 },
    ],
  });
  seedValid(store, 'groups', grouped());
  const groupSession = openSession(store, 'groups');
  const groupPos = position(groupSession);
  assert.ok(groupPos.Y1 < groupPos.X1, '夹具前置：y 组（order 1）先于 x 组');
  const groupSnapshot = JSON.stringify(groupSession.draft);
  assert.equal(groupSession.ops.moveItem(2, 2).ok, true);
  assert.equal(JSON.stringify(groupSession.draft), groupSnapshot, '组内原位移动完整保留配置');
  assert.deepEqual(position(groupSession), groupPos, '整组相对顺序保持');

  // 跨组移动渲染逐行不变、组归属不自动改、其他组相对顺序保持
  const crossGrouped = {
    title: '跨组',
    items: [
      { pointer: '/active', label: 'X1', renderer: 'badge', group: 'x', order: 5 },
      { pointer: '/active', label: 'Y1', renderer: 'badge', group: 'y', order: 1 },
    ],
  };
  seedValid(store, 'cross-groups', crossGrouped);
  const crossSession = openSession(store, 'cross-groups');
  const crossLinesBefore = crossSession.preview(checkpoint, { registry, width: 40 });
  assert.equal(crossSession.ops.moveItem(0, 1).ok, true);
  assert.deepEqual(crossSession.draft.items.map((item) => item.label), ['Y1', 'X1'], '数组声明序照常移动');
  assert.equal(crossSession.draft.items[1].group, 'x', '被移项组归属保留不自动改组');
  assert.deepEqual(
    crossSession.preview(checkpoint, { registry, width: 40 }),
    crossLinesBefore,
    '跨组移动渲染逐行不变（组归属不变故为空操作）',
  );
});

test('moveItem never copies deletes or repairs illegal explicit order values', (t) => {
  // 变异点：原值复制邻居 order 会把非法值扩散进合法条目（非法计数 1→2），
  // 或静默覆盖用户手写非法值（1→0）使移动前的 invalid 保存转为落盘——
  // 任一端显式 order 非法时只保留声明移动，两端原有值一律不碰
  const dir = fixtureDir(t);
  const store = createPageStore(dir);

  const seedIllegalOrderPage = (id, orders) => {
    const page = {
      title: id,
      items: [
        { pointer: '/active', label: '甲', order: orders[0] },
        { pointer: '/active', label: '乙', order: orders[1] },
      ],
    };
    // 单条非法页无法经 save 落盘（严格校验），直接写文件镜像手工产物
    writeFileSync(join(dir, `${id}.json`), JSON.stringify(page));
    const loaded = store.load(id);
    assert.equal(loaded.ok, true, `夹具前置：${id} 可加载`);
    assert.equal(loaded.itemErrors.length, 1, `夹具前置：${id} 正好一条非法条目`);
    return { page, loaded };
  };

  // [-1, 'oops']：邻居乙非法，移动甲——甲的合法 -1 不得被 'oops' 污染覆盖
  {
    const { page, loaded } = seedIllegalOrderPage('bad-neighbor', [-1, 'oops']);
    const session = createEditorSession({ store, pageId: 'bad-neighbor', draft: loaded.page, baseVersion: loaded.version });
    assert.equal(session.validate().issues.length, 1, '移动前正好一条 invalid 诊断');
    assert.equal(session.ops.moveItem(0, 1).ok, true);
    assert.deepEqual(session.draft.items.map((item) => item.label), ['乙', '甲'], '声明移动照常');
    assert.deepEqual(session.draft.items.map((item) => item.order), ['oops', -1], '两端原有值原样保留，非法值不扩散');
    const issues = session.validate().issues;
    assert.equal(issues.length, 1, '诊断随同一条目移动仍正好一个');
    assert.equal(issues[0].item, 0, '非法诊断跟随乙移到新下标');
    const refused = session.save();
    assert.equal(refused.error.kind, 'invalid', 'save 仍 invalid');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'bad-neighbor.json'), 'utf8')), page, '拒绝保存时磁盘不动');
  }

  // ['oops', 2]：被移项甲自身非法——手写非法值不得被静默改写/修复
  {
    const { page, loaded } = seedIllegalOrderPage('bad-moved', ['oops', 2]);
    const session = createEditorSession({ store, pageId: 'bad-moved', draft: loaded.page, baseVersion: loaded.version });
    const refusedBefore = session.save();
    assert.equal(refusedBefore.error.kind, 'invalid', '移动前保存已被拒');
    assert.equal(session.ops.moveItem(0, 1).ok, true);
    assert.deepEqual(session.draft.items.map((item) => item.order), [2, 'oops'], '被移项手写非法值原样保留不被修复');
    const issues = session.validate().issues;
    assert.equal(issues.length, 1, '诊断随同一条目移动仍正好一个');
    assert.equal(issues[0].item, 1, '非法诊断跟随甲移到新下标');
    const refusedAfter = session.save();
    assert.equal(refusedAfter.error.kind, 'invalid', '移动后 save 仍 invalid，非法值无静默消错落盘路径');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'bad-moved.json'), 'utf8')), page, '磁盘原样不动');
    // 放弃可完整回退，非法手写值仍在草稿回退点中保持原样
    session.discard();
    assert.deepEqual(session.draft.items.map((item) => item.order), ['oops', 2], '放弃回到打开时内容（含非法原值）');
  }
});

test('ops validate values immediately and preserve unknown configuration keys', (t) => {
  // 变异点：op 放过非法值会把非法配置带进草稿；丢弃未知键破坏与手写配置的同构
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const rich = {
    title: '全操作',
    extraPageKey: { nested: [1, 2] },
    items: [
      { pointer: '/active', label: '甲', renderer: 'badge', customKey: { deep: true }, future: [1] },
      { pointer: '/snapshot/simulatedSeconds', label: '乙' },
    ],
  };
  seedValid(store, 'rich', rich);
  const session = openSession(store, 'rich');

  // 类型即时校验：非法值逐项拒绝
  assert.equal(session.ops.setTitle(42).ok, false);
  assert.equal(session.ops.setLabel(0, 42).ok, false);
  assert.equal(session.ops.setGroup(0, true).ok, false);
  assert.equal(session.ops.setVisible(0, 'yes').ok, false);
  assert.equal(session.ops.setRenderer(0, 42).ok, false);
  assert.equal(session.ops.setUnit(0, {}).ok, false);
  assert.equal(session.ops.setPrecision(0, '3').ok, false);
  assert.equal(session.ops.setRange(0, [0, 0]).ok, false);
  assert.equal(session.ops.setRange(0, ['0', 1]).ok, false);
  assert.equal(session.ops.setRange(0, [0]).ok, false);
  assert.equal(session.ops.setLabel(2, '越界').ok, false);
  assert.equal(session.isDirty(), false, '全部被拒 op 不置 dirty');

  // 合法值接受；null 清除可选声明键
  assert.equal(session.ops.setTitle('新题').ok, true);
  assert.equal(session.draft.title, '新题');
  assert.equal(session.ops.setTitle(null).ok, true);
  assert.equal(Object.hasOwn(session.draft, 'title'), false, 'null 清除可选 title');
  assert.equal(session.ops.setLabel(0, '甲改').ok, true);
  assert.equal(session.ops.setLabel(0, null).ok, true);
  assert.equal(Object.hasOwn(session.draft.items[0], 'label'), false, 'null 清除可选 label');
  assert.equal(session.ops.setGroup(0, '组').ok, true);
  assert.equal(session.ops.setVisible(0, false).ok, true);
  assert.equal(session.ops.setVisible(0, null).ok, true);
  assert.equal(Object.hasOwn(session.draft.items[0], 'visible'), false);
  assert.equal(session.ops.setRenderer(0, 'tree').ok, true);
  assert.equal(session.ops.setRenderer(0, null).ok, true);
  assert.equal(Object.hasOwn(session.draft.items[0], 'renderer'), false);
  assert.equal(session.ops.setUnit(0, 'mm').ok, true);
  assert.equal(session.ops.setPrecision(0, 2).ok, true);
  assert.equal(session.ops.setPrecision(0, 0).ok, true, 'precision 0 是非负整数边界合法值');
  assert.equal(session.ops.setRange(0, [0, 50]).ok, true);
  assert.equal(session.ops.setRange(0, null).ok, true);
  assert.equal(Object.hasOwn(session.draft.items[0], 'range'), false);

  // 数组型输入深拷贝，不被调用方后续改写
  const range = [0, 50];
  assert.equal(session.ops.setRange(1, range).ok, true);
  range[0] = 99;
  assert.deepEqual(session.draft.items[1].range, [0, 50], 'range 输入深拷贝不别名');

  // 未知键经各类 op 与保存往返原样保留
  assert.equal(session.save().ok, true);
  const roundtrip = store.load('rich').page;
  assert.deepEqual(roundtrip.extraPageKey, { nested: [1, 2] }, '未知页级键保留');
  assert.deepEqual(roundtrip.items[0].customKey, { deep: true }, '未知条目键保留');
  assert.deepEqual(roundtrip.items[0].future, [1]);
});

test('preview hides invisible items respects width and reflects live draft edits', (t) => {
  // 变异点：preview 若不走 hideInvisible:true 或不按草稿求值，
  // 「预览即保存后成品」的所见即所得契约失效
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const page = {
    title: '显隐',
    items: [
      { pointer: '/active', label: '可见甲', renderer: 'badge' },
      { pointer: '/active', label: '隐藏乙', renderer: 'badge', visible: false },
    ],
  };
  seedValid(store, 'vis', page);
  const session = openSession(store, 'vis');

  // 未编辑的干净草稿同样可预览（预览不是编辑后专利）
  assert.equal(session.isDirty(), false);
  const lines = session.preview(checkpoint, { registry, width: 24 });
  assert.ok(lines.every((line) => displayWidth(line) <= 24), '行宽不越界');
  assert.equal(lines.some((line) => line.includes('可见甲')), true);
  assert.equal(lines.some((line) => line.includes('隐藏乙')), false, 'visible:false 预览中隐藏');

  // 显隐改动即时反映在下一次预览
  assert.equal(session.ops.setVisible(1, true).ok, true);
  const widened = session.preview(checkpoint, { registry, width: 24 });
  assert.equal(widened.some((line) => line.includes('隐藏乙')), true, '显隐改动即时反映');
});

test('blank new-page session writes nothing until explicit save and constructor deep-copies the draft', (t) => {
  // 变异点：构造若持有调用方对象引用，外部改写会绕过 op 校验与 dirty 跟踪；
  // 未明确保存落盘违反「新建未写页由用户明示保存」
  const dir = fixtureDir(t);
  const store = createPageStore(dir);

  const blank = createEditorSession({ store, pageId: 'fresh-page', draft: { items: [] }, baseVersion: null });
  assert.equal(blank.isDirty(), false, '新建会话初始化干净');
  blank.discard();
  assert.equal(blank.isDirty(), false);
  assert.equal(existsSync(join(dir, 'fresh-page.json')), false, '未编辑未保存零写入');

  blank.ops.setTitle('全新页');
  assert.equal(blank.isDirty(), true);
  assert.equal(existsSync(join(dir, 'fresh-page.json')), false, '编辑不落盘');
  assert.equal(blank.save().ok, true);
  assert.equal(store.load('fresh-page').page.title, '全新页');

  const source = { items: [{ pointer: '/active', label: '源' }] };
  const aliased = createEditorSession({ store, pageId: 'alias-check', draft: source, baseVersion: null });
  aliased.ops.setLabel(0, '改');
  assert.equal(source.items[0].label, '源', '构造深拷贝不改调用方对象');
});
