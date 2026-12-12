import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePageConfig,
  evaluatePage,
  BUILTIN_PAGES,
  RESERVED_PAGE_IDS,
} from '../src/projection.js';

// 手工合成的 checkpoint 形状（镜像 gateway/checkpoint.js 的落盘结构），
// 覆盖 found/missing/error 三态、falsy 值、数组与原型链陷阱键。
const checkpoint = {
  schemaVersion: 2,
  wallTimeMs: 1700000000000,
  active: true,
  boundSessionId: 'session-abc',
  snapshot: {
    simulatedSeconds: 3600,
    parts: {
      dragonWings: { fatigueMm: 42.35, folded: false, sensations: { left: ['warm'] } },
      stomach: { contentsMassG: 0 },
    },
  },
  pendingActionIds: ['act-1'],
  actions: {
    'act-1': { id: 'act-1', status: 'queued', type: 'eat', attempts: 0, effectiveAt: 60 },
  },
  activeBatch: null,
  notifications: [
    { kind: 'hunger', text: '有些饿了', atSimulatedSeconds: 3000 },
  ],
  zero: 0,
  off: false,
  nil: null,
};

function makeItem(pointer, extra = {}) {
  return { pointer, ...extra };
}

// ---------- validatePageConfig ----------

test('validatePageConfig accepts a complete well-formed page', () => {
  const page = {
    title: '翼部护理',
    items: [
      { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1, group: '翼部', visible: true },
      { pointer: '/active', visible: false, order: -2.5 },
    ],
  };
  const result = validatePageConfig(page);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('validatePageConfig localizes page-level structural errors with item null', () => {
  // 变异点：整页形状错误若不带 item:null 或与条目错误混淆，配置文件/页面/条目三级定位失效
  for (const bad of [null, undefined, 42, 'str', [], true]) {
    const result = validatePageConfig(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.errors[0].item, null);
  }
  assert.equal(validatePageConfig({ title: '无条目' }).errors[0].item, null);            // items 缺失
  assert.equal(validatePageConfig({ items: {} }).errors[0].item, null);                   // items 非数组
  assert.equal(validatePageConfig({ title: 42, items: [] }).errors[0].item, null);        // title 非字符串
  const mixed = validatePageConfig({ items: 'not-array' });
  assert.equal(mixed.ok, false);
  assert.ok(mixed.errors.every((e) => e.item === null));
});

test('validatePageConfig localizes item errors with zero-based indices', () => {
  // 分项定位：坏条目的错误携带其 0 基下标，好条目不受影响，错误可归因到具体条目
  const page = {
    items: [
      makeItem('/ok'),
      makeItem('/bad~2'),            // pointer 语法非法 → 条目级错误 item=1
      makeItem('/also-ok'),
      makeItem(42),                  // pointer 非字符串 → 条目级错误 item=3
    ],
  };
  const result = validatePageConfig(page);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((e) => e.item).sort(), [1, 3]);
  assert.ok(result.errors.every((e) => typeof e.message === 'string' && e.message.length > 0));
});

test('validatePageConfig rejects non-object items as item-level errors', () => {
  const result = validatePageConfig({ items: [null, 'str', makeItem('/ok')] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((e) => e.item), [0, 1]);
});

test('validatePageConfig enforces precision as a non-negative integer', () => {
  // 变异点：放宽整数/非负校验，负数与小数精度会漏到渲染层
  assert.equal(validatePageConfig({ items: [makeItem('/a', { precision: -1 })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { precision: 0.5 })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { precision: '1' })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { precision: Number.NaN })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { precision: 0 })] }).ok, true);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { precision: 3 })] }).ok, true);
});

test('validatePageConfig enforces range as two finite numbers with min < max', () => {
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [100, 0] })] }).ok, false);   // min >= max
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [5, 5] })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [0] })] }).ok, false);        // 长度不足
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [0, 1, 2] })] }).ok, false);  // 长度超
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: '0-100' })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [0, Number.POSITIVE_INFINITY] })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [0, 100] })] }).ok, true);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { range: [-50, -1] })] }).ok, true);
});

test('validatePageConfig enforces unit, label, group and renderer as plain text strings', () => {
  for (const key of ['unit', 'label', 'group', 'renderer']) {
    assert.equal(validatePageConfig({ items: [makeItem('/a', { [key]: 42 })] }).ok, false, key);
    assert.equal(validatePageConfig({ items: [makeItem('/a', { [key]: null })] }).ok, false, key);
    assert.equal(validatePageConfig({ items: [makeItem('/a', { [key]: {} })] }).ok, false, key);
    assert.equal(validatePageConfig({ items: [makeItem('/a', { [key]: '文本' })] }).ok, true, key);
  }
});

test('validatePageConfig enforces visible boolean and order number types', () => {
  assert.equal(validatePageConfig({ items: [makeItem('/a', { visible: 0 })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { visible: 'false' })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { visible: false })] }).ok, true);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { order: '1' })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { order: Number.NaN })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { order: Number.POSITIVE_INFINITY })] }).ok, false);
  assert.equal(validatePageConfig({ items: [makeItem('/a', { order: -2.5 })] }).ok, true);
});

test('validatePageConfig accepts unknown keys and unknown renderer names', () => {
  // 未知键不拒绝（向前兼容）；unknown renderer 不在此层否决（渲染层确定性退化处理）
  const page = {
    futureTopLevelKey: { anything: true },
    items: [makeItem('/a', { renderer: 'sparkline', customFutureFlag: 42 })],
  };
  assert.equal(validatePageConfig(page).ok, true);
});

test('validatePageConfig rejects missing pointer and reports multiple errors per page', () => {
  const result = validatePageConfig({
    items: [
      { label: '没有 pointer' },                                   // pointer 缺失
      makeItem('/bad~', { precision: -1, range: [2, 1] }),          // 同一条目多个错误都报出
    ],
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors.filter((e) => e.item === 0).length >= 1, true);
  assert.equal(result.errors.filter((e) => e.item === 1).length >= 3, true); // pointer 非法 + precision + range 分项列出
});

// ---------- evaluatePage ----------

test('evaluatePage distinguishes found, missing and error per item', () => {
  // 三态严格区分：pointer 语法非法 → error；路径不存在 → missing；命中（含 falsy）→ found
  const page = {
    items: [
      makeItem('/active'),
      makeItem('/absent'),
      makeItem('/bad~2'),
      makeItem('/zero'),
      makeItem('/off'),
      makeItem('/nil'),
    ],
  };
  const { items } = evaluatePage(page, checkpoint);
  assert.equal(items.length, 6);
  const by = (pointer) => items.find((i) => i.entry.pointer === pointer);
  assert.equal([by('/bad~2').status, by('/absent').status].join(), 'error,missing');
  assert.equal(by('/active').status, 'found');
  assert.equal(by('/active').value, true);
  assert.equal(by('/zero').value, 0);
  assert.equal(by('/off').value, false);
  assert.equal(by('/nil').value, null);
  assert.equal('value' in by('/nil'), true);        // null 命中照常携带 value 键
  assert.equal('value' in by('/absent'), false);    // missing 无 value 键
  assert.equal('value' in by('/bad~2'), false);     // error 无 value 键
  assert.equal('error' in by('/bad~2'), true);
  assert.equal('error' in by('/absent'), false);    // missing 无 error 键
});

test('evaluatePage carries declaration index and original entry per item', () => {
  // 变异点：索引若按排序后位置或从 1 起算，T4–T8 的条目定位全错；entry 必须原样引用不回填
  const page = {
    items: [
      makeItem('/active', { label: '启停', order: 9 }),
      makeItem('/zero', { order: 1 }),
    ],
  };
  const { items } = evaluatePage(page, checkpoint);
  assert.deepEqual(items.map((i) => i.index), [0, 1]);
  assert.equal(items[0].entry, page.items[0]);
  assert.equal(items[1].entry, page.items[1]);
});

test('evaluatePage evaluates visible:false items the same as visible ones', () => {
  // 决策速查 3：visible:false 照常求值输出（--json 保留），隐藏只是 TUI 渲染层行为
  const page = { items: [makeItem('/active', { visible: false })] };
  const { items } = evaluatePage(page, checkpoint);
  assert.equal(items[0].status, 'found');
  assert.equal(items[0].value, true);
  assert.equal(items[0].entry.visible, false);
});

test('evaluatePage reports missing pointer and non-object entries as item errors without throwing', () => {
  // 求值层自身容错：非法条目不炸整页，错误定位与 validatePageConfig 同口径
  const page = { items: [makeItem('/active'), { label: '无指针' }, null] };
  const { items } = evaluatePage(page, checkpoint);
  assert.equal(items[0].status, 'found');
  assert.equal(items[1].status, 'error');
  assert.equal(items[2].status, 'error');
  assert.equal(typeof items[1].error, 'string');
});

test('evaluatePage projects whole subtrees by reference without formatting', () => {
  // 指向对象/数组整段投影，存档原始值原样保留（通用格式，不格式化不改类型）
  const page = {
    items: [
      makeItem('/snapshot/parts'),
      makeItem('/pendingActionIds'),
      makeItem('/activeBatch'),
    ],
  };
  const { items } = evaluatePage(page, checkpoint);
  assert.equal(items[0].value, checkpoint.snapshot.parts);
  assert.equal(items[1].value, checkpoint.pendingActionIds);
  assert.equal(items[2].value, null);
  assert.equal(items[2].status, 'found'); // activeBatch: null 是正常在册值，非缺失
});

test('evaluatePage resolves array items and never the prototype chain', () => {
  const page = {
    items: [
      makeItem('/pendingActionIds/0'),
      makeItem('/pendingActionIds/1'),   // 越界 → missing
      makeItem('/pendingActionIds/01'),  // 前导零下标 → missing
      makeItem('/constructor'),
    ],
  };
  const { items } = evaluatePage(page, checkpoint);
  assert.deepEqual(items.map((i) => i.status), ['found', 'missing', 'missing', 'missing']);
  assert.equal(items[0].value, 'act-1');
});

// ---------- 内置页与自定义页同一管线 ----------

test('BUILTIN_PAGES provides overview, notifications and actions as plain projection configs', () => {
  // 内置三页本身就是投影配置的内置实例，与用户自定义页面同构（无特权路径）
  assert.deepEqual(Object.keys(BUILTIN_PAGES).sort(), ['actions', 'notifications', 'overview']);
  for (const id of ['overview', 'notifications', 'actions']) {
    const page = BUILTIN_PAGES[id];
    assert.equal(typeof page.title, 'string', `${id} 应有中文标题`);
    assert.equal(Array.isArray(page.items), true, `${id} items 为数组`);
    assert.equal(validatePageConfig(page).ok, true, `${id} 自身必须通过结构性校验`);
    for (const item of page.items) {
      assert.equal(typeof item.pointer, 'string');
      assert.equal(typeof item.label, 'string', `${id} 条目应有中文标签`);
    }
  }
});

test('built-in pages evaluate through the same pipeline with raw archive values preserved', () => {
  // 内置页走 evaluatePage 同管线求值；命中值为存档原始引用，falsy/缺失各归其位
  const { items } = evaluatePage(BUILTIN_PAGES.overview, checkpoint);
  const by = (pointer) => items.find((i) => i.entry.pointer === pointer);
  assert.equal(by('/active').status, 'found');
  assert.equal(by('/active').value, true);                        // 启停开关如实显示
  assert.equal(by('/schemaVersion').value, 2);
  assert.equal(by('/wallTimeMs').value, 1700000000000);
  assert.equal(by('/snapshot/simulatedSeconds').value, 3600);
  assert.equal(by('/snapshot/parts').value, checkpoint.snapshot.parts); // 原始引用，未经格式化
  assert.equal(by('/boundSessionId').value, 'session-abc');

  const note = evaluatePage(BUILTIN_PAGES.notifications, checkpoint);
  const noteItems = note.items.map((i) => i.entry.pointer);
  assert.deepEqual(noteItems, ['/notifications']);
  assert.equal(note.items[0].value, checkpoint.notifications);

  const act = evaluatePage(BUILTIN_PAGES.actions, checkpoint);
  const byAct = (pointer) => act.items.find((i) => i.entry.pointer === pointer);
  assert.equal(byAct('/activeBatch').value, null);                // null 在册照常命中
  assert.equal(byAct('/activeBatch').status, 'found');
  assert.equal(byAct('/actions').value, checkpoint.actions);
  assert.equal(byAct('/pendingActionIds').value, checkpoint.pendingActionIds);
});

test('built-in pages report missing honestly on a checkpoint without optional keys', () => {
  // 同一页面配置对当前选中身体求值，未命中条目按缺失显示（页面不绑定特定身体）
  const bareCheckpoint = {
    schemaVersion: 2,
    wallTimeMs: 1,
    active: false,
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActionIds: [],
    actions: {},
    activeBatch: null,
    notifications: [],
  };
  const { items } = evaluatePage(BUILTIN_PAGES.overview, bareCheckpoint);
  const bound = items.find((i) => i.entry.pointer === '/boundSessionId');
  assert.equal(bound.status, 'missing');       // 无 boundSessionId 的存档如实缺失，不冒充 null
  assert.equal('value' in bound, false);
  const activeItem = items.find((i) => i.entry.pointer === '/active');
  assert.equal(activeItem.value, false);       // active:false 是命中不是缺失
});

test('the design-doc wing-care example validates and evaluates like a hand-written page', () => {
  // §三示例配置：自定义页与内置页同一验证与求值管线，零特权路径
  const wingCare = {
    title: '翼部护理',
    items: [
      { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
      { pointer: '/snapshot/parts/dragonWings/folded', label: '收翼', renderer: 'badge', order: 2 },
      { pointer: '/snapshot/parts/dragonWings/sensations', label: '翼部感受', renderer: 'tree', order: 3 },
      { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 4 },
      { pointer: '/pendingActionIds', label: '待结算动作', renderer: 'list', order: 5 },
    ],
  };
  assert.equal(validatePageConfig(wingCare).ok, true);
  const { items } = evaluatePage(wingCare, checkpoint);
  assert.deepEqual(items.map((i) => i.status), ['found', 'found', 'found', 'found', 'found']);
  assert.equal(items[0].value, 42.35);          // 原始 JSON 类型保留，不因 precision/unit 改值
  assert.equal(items[1].value, false);          // false 命中
  assert.equal(items[2].value, checkpoint.snapshot.parts.dragonWings.sensations);
  assert.equal(items[3].value, 3600);
  assert.equal(items[4].value, checkpoint.pendingActionIds);
});

// ---------- RESERVED_PAGE_IDS ----------

test('RESERVED_PAGE_IDS covers the three built-ins plus browse and status', () => {
  // status 是 overview 别名、 browse 是数据浏览器保留名；自定义页撞名即拒绝加载
  assert.deepEqual([...RESERVED_PAGE_IDS].sort(), ['actions', 'browse', 'notifications', 'overview', 'status']);
  for (const id of Object.keys(BUILTIN_PAGES)) {
    assert.equal(RESERVED_PAGE_IDS.includes(id), true, `${id} 必须在保留名内`);
  }
});
