import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripControlSequences, displayWidth, truncateToWidth } from '../src/text-safe.js';
import { createRendererRegistry } from '../src/renderers.js';
import { renderEvaluatedPage } from '../src/page-render.js';
import { evaluatePage } from '../src/projection.js';

// 手工合成 checkpoint（镜像 T3 projection.test.mjs 形状），驱动真实 evaluatePage 求值后再渲染。
// 渲染层不直接接触存档：测试刻意先 evaluatePage 再 renderEvaluatedPage，验证两层衔接。
const checkpoint = {
  schemaVersion: 2,
  wallTimeMs: 1700000000000,
  active: true,
  boundSessionId: 'session-abc',
  snapshot: {
    simulatedSeconds: 3600,
    parts: {
      dragonWings: { fatigueMm: 42.35, folded: false, sensations: { left: ['warm'], right: ['numb'] } },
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

function evaluate(items) {
  return evaluatePage({ items }, checkpoint);
}

function render(items, { width = 60, hideInvisible = true, registry } = {}) {
  return renderEvaluatedPage(evaluate(items), {
    registry: registry ?? createRendererRegistry(),
    width,
    hideInvisible,
  });
}

function assertWidthInvariant(lines, width) {
  // 窄屏不横向溢出：每一行剥离控制序列后的显示宽度不得超过 width
  for (const line of lines) {
    assert.ok(displayWidth(stripControlSequences(line)) <= width, `行宽溢出: ${JSON.stringify(line)}`);
  }
}

// ---------- stripControlSequences ----------

test('stripControlSequences strips CSI, OSC and C0/C1 control characters', () => {
  // 变异点：漏掉任一类序列，混入存档值/标签的终端控制注入就会原样到达终端
  assert.equal(stripControlSequences('a\x1b[31mb\x1b]8;;x\x07c'), 'abc');
  assert.equal(stripControlSequences('\x1b[1;31m红色\x1b[0m'), '红色');
  assert.equal(stripControlSequences('x\x1b[?25ly'), 'xy');                       // 私有 CSI
  assert.equal(stripControlSequences('pre\x1b]8;;http://evil\x1b\\link\x1b]8;;\x1b\\post'), 'prelinkpost'); // OSC 超链接 ST 终止
  assert.equal(stripControlSequences('pre\x1b]0;unterminated'), 'pre');           // 未终止 OSC 吞到行尾
  assert.equal(stripControlSequences('a\x00b\x07c\x1fd'), 'abcd');                // 裸 C0
  assert.equal(stripControlSequences('a\x80b\x9fc'), 'abc');                      // 裸 C1
  assert.equal(stripControlSequences('x\x1by'), 'x');                             // 两字节 ESC 序列（ECMA-48 终字节一并剥离）
  assert.equal(stripControlSequences('x\x1b(B'), 'x');                            // 三字节 ESC 序列
  assert.equal(stripControlSequences('x\x1b'), 'x');                              // 行尾孤立 ESC
});

test('stripControlSequences strips 8-bit C1 CSI/OSC sequences with their payloads', () => {
  // 变异点：只剥 \x9b 单字符而留下参数字节时，剥离后文本里会残留 "31m" 之类的碎片
  assert.equal(stripControlSequences('a\x9b31mb'), 'ab');                         // 8 位 CSI
  assert.equal(stripControlSequences('a\x9d0;title\x07b'), 'ab');                 // 8 位 OSC
  assert.equal(stripControlSequences('a\x9d0;unterminated'), 'a');                // 未终止 8 位 OSC
});

test('stripControlSequences preserves normal text including CJK and tabs-as-stripped', () => {
  // 普通文本逐字保留；TAB 属 C0 一律剥离（输出整行化，不承担制表语义）
  assert.equal(stripControlSequences('普通文本 abc 123'), '普通文本 abc 123');
  assert.equal(stripControlSequences(''), '');
  assert.equal(stripControlSequences('a\tb'), 'ab');
});

// ---------- displayWidth / truncateToWidth ----------

test('displayWidth counts ASCII as 1 and wide/fullwidth characters as 2', () => {
  // 变异点：宽字符按 1 计会让中文行在终端折行溢出；按码元（而非 UTF-16 单元）计
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('中文'), 4);
  assert.equal(displayWidth('a中b'), 4);
  assert.equal(displayWidth('，。！'), 6);                                        // 全角标点
  assert.equal(displayWidth('ａｂｃ'), 6);                                        // 全角字母
  assert.equal(displayWidth(''), 0);
  assert.equal(displayWidth('🙂'), 2);                                            // 增补平面 emoji 按一个码元宽 2
});

test('truncateToWidth never exceeds width and never halves a wide character', () => {
  // 变异点：按 UTF-16 单元截断会把宽字符切半；截断结果宽度必须 ≤ width
  assert.equal(truncateToWidth('abc', 5), 'abc');                                 // 不足原样
  assert.equal(truncateToWidth('abc', 3), 'abc');                                 // 恰好原样
  assert.equal(truncateToWidth('abcd', 3), 'abc');
  assert.equal(truncateToWidth('中文ab', 3), '中');                              // 截断按序累积：'文' 放不下即停止，不跳取 'a'
  assert.equal(truncateToWidth('中ab', 3), '中a');                                // 宽 2 + 宽 1
  assert.equal(truncateToWidth('中文ab', 2), '中');
  assert.equal(truncateToWidth('中文ab', 1), '');                                 // 宽字符放不下不截半
  assert.equal(truncateToWidth('abc', 0), '');
  assert.equal(truncateToWidth('abc', -2), '');
});

// ---------- createRendererRegistry 与内置渲染器 ----------

test('createRendererRegistry provides seven named renderers and independent instances', () => {
  // 变异点：共享内部状态会让一个注册表的扩展污染另一个；按名解析是扩展验收场景的前提
  const reg = createRendererRegistry();
  assert.deepEqual(Object.keys(reg).sort(), ['badge', 'bar', 'list', 'number', 'raw', 'table', 'tree']);
  assert.equal(typeof reg.number, 'function');
  reg.custom = () => ['x'];
  assert.equal('custom' in createRendererRegistry(), false);
  assert.equal(reg.constructor, undefined);                                       // null 原型：原型链同名不冒充已注册渲染器
});

test('number renderer formats precision, unit and raw values honestly', () => {
  const reg = createRendererRegistry();
  assert.match(reg.number(3.456, { precision: 1, unit: 'mm' }, 40)[0], /3\.5\s*mm/);
  assert.equal(reg.number(42, {}, 40)[0], '42');                                  // 未声明 precision 直显
  assert.equal(reg.number(42, { precision: 0 }, 40)[0], '42');
  assert.equal(reg.number(2.675, { precision: 2 }, 40)[0], '2.67');               // toFixed 二进制舍入事实
  assert.equal(reg.number(0, {}, 40)[0], '0');                                    // 0 是正常值不是缺失
  assert.equal(reg.number(1.5, { precision: 9999 }, 40)[0], '1.50000000000000000000'); // precision 钳制 20
  assert.equal(reg.number(1.5, { precision: -99 }, 40)[0], '2');                  // 钳制下界 0（1.5→2 四舍五入事实）
});

test('number renderer rejects non-numbers and non-finite numbers', () => {
  // 变异点：不适配类型若不抛错，page-render 无法触发 raw 降级；0/false/null 不能冒充缺失也不许静默格式化
  const reg = createRendererRegistry();
  assert.throws(() => reg.number('42', {}, 40));
  assert.throws(() => reg.number(null, {}, 40));
  assert.throws(() => reg.number(Number.NaN, {}, 40));
  assert.throws(() => reg.number(Number.POSITIVE_INFINITY, {}, 40));
  assert.doesNotThrow(() => reg.number(1.5, { precision: 9999 }, 40));            // 钳制防 toFixed RangeError
});

test('bar renderer normalizes by explicit range and stays within width', () => {
  const reg = createRendererRegistry();
  assert.deepEqual(reg.bar(50, { range: [0, 100] }, 20).length, 1);               // 按 range 归一化与单位无关
  for (const [value, width] of [[50, 20], [0, 12], [100, 30], [-5, 10], [150, 8], [42.35, 60]]) {
    const lines = reg.bar(value, { range: [0, 100], unit: 'mm' }, width);
    assert.equal(lines.length, 1);
    assertWidthInvariant(lines, width);
  }
  const half = reg.bar(50, { range: [0, 100] }, 20)[0];
  assert.match(half, /[#-]{4,}/);                                                 // 条形本体存在
  const idxFill = half.indexOf('#');
  const idxEmpty = half.indexOf('-');
  assert.ok(idxFill !== -1 && idxEmpty !== -1 && idxFill < idxEmpty, '半满条应先实后空');
  assert.equal(reg.bar(50, { range: [0, 100] }, 20)[0].includes('█'), false);     // 纯 ASCII 无宽度歧义
  assert.equal(reg.bar(0, { range: [0, 100] }, 20)[0].includes('#'), false);      // 0% 全空
  assert.equal(reg.bar(100, { range: [0, 100] }, 20)[0].includes('-'), false);    // 100% 全满
  assert.match(reg.bar(150, { range: [0, 100] }, 30)[0], /150/);                  // 超界数值如实显示
  assert.equal(reg.bar(150, { range: [0, 100] }, 30)[0].includes('-'), false);    // 填充钳制满格
  assert.equal(reg.bar(-5, { range: [0, 100] }, 30)[0].includes('#'), false);     // 填充钳制空格
});

test('bar renderer requires range and a finite numeric value', () => {
  // 变异点：缺 range 或值非有限数字若静默猜测量纲，确定性降级契约失效
  const reg = createRendererRegistry();
  assert.throws(() => reg.bar(50, {}, 20));
  assert.throws(() => reg.bar(50, { range: null }, 20));
  assert.throws(() => reg.bar(50, { range: [0] }, 20));
  assert.throws(() => reg.bar(50, { range: [100, 0] }, 20));
  assert.throws(() => reg.bar(50, { range: [0, Number.POSITIVE_INFINITY] }, 20));
  assert.throws(() => reg.bar('50', { range: [0, 100] }, 20));
  assert.throws(() => reg.bar(Number.NaN, { range: [0, 100] }, 20));
});

test('badge renderer renders booleans and rejects other types', () => {
  const reg = createRendererRegistry();
  const truthy = reg.badge(true, {}, 40);
  const falsy = reg.badge(false, {}, 40);
  assert.equal(truthy.length, 1);
  assert.equal(falsy.length, 1);
  assert.notEqual(truthy[0], falsy[0]);                                           // 两态可区分
  assert.equal(truthy[0].includes('开'), true);
  assert.equal(falsy[0].includes('关'), true);
  assert.throws(() => reg.badge(0, {}, 40));                                      // 0 不是布尔
  assert.throws(() => reg.badge('true', {}, 40));
  assert.throws(() => reg.badge(null, {}, 40));
});

test('list renderer renders arrays of primitives and rejects non-arrays', () => {
  const reg = createRendererRegistry();
  const line = reg.list(['act-1', 'act-2'], {}, 40)[0];
  assert.match(line, /act-1/);
  assert.match(line, /act-2/);
  assert.equal(reg.list([], {}, 40).length, 1);                                   // 空数组单行占位
  assertWidthInvariant(reg.list(['act-1', 'act-2'], {}, 6), 6);
  assert.throws(() => reg.list('act-1', {}, 40));
  assert.throws(() => reg.list({ 0: 'a' }, {}, 40));
  assert.throws(() => reg.list([{}], {}, 40));                                    // 嵌套结构超出行内列表职责
  assert.throws(() => reg.list([null], {}, 40));
});

test('table renderer distributes column widths and truncates overflow', () => {
  // 变异点：列宽不按内容分配或超长不截断，窄屏表格横向溢出
  const reg = createRendererRegistry();
  const rows = [
    { kind: 'hunger', text: '有些饿了' },
    { kind: 'thirst', text: '口渴' },
  ];
  const lines = reg.table(rows, {}, 60);
  assert.ok(lines.length >= 3, '表头行 + 两行数据');
  assertWidthInvariant(lines, 60);
  const head = lines.find((l) => l.includes('kind'));
  assert.ok(head !== undefined && head.includes('text'), '表头含全部列名');
  assert.ok(lines.some((l) => l.includes('hunger')));
  const narrow = reg.table(rows, {}, 14);
  assertWidthInvariant(narrow, 14);
  for (const width of [4, 5, 9, 30]) {
    assertWidthInvariant(reg.table(rows, {}, width), width);
  }
});

test('table renderer renders plain objects as key-value rows', () => {
  const reg = createRendererRegistry();
  const lines = reg.table({ a: 1, bb: 2 }, {}, 60);
  assertWidthInvariant(lines, 60);
  assert.ok(lines.some((l) => l.includes('a') && l.includes('1')));
  assert.ok(lines.some((l) => l.includes('bb') && l.includes('2')));
  assert.throws(() => reg.table(42, {}, 60));
  assert.throws(() => reg.table('str', {}, 60));
  assert.throws(() => reg.table([1, 2], {}, 60));                                 // 原始值数组不适配表格
});

test('tree renderer expands nested structures and collapses when width is insufficient', () => {
  // 变异点：宽度不足时不折叠计数摘要，深层结构撑爆窄屏
  const reg = createRendererRegistry();
  const value = { left: ['warm'], right: { deep: 1 } };
  const wide = reg.tree(value, {}, 60);
  assert.ok(wide.length >= 4, '递归展开多行');
  assert.ok(wide.some((l) => l.includes('left')));
  assert.ok(wide.some((l) => l.includes('warm')));
  assert.ok(wide.some((l) => l.includes('deep')));
  assertWidthInvariant(wide, 60);
  const narrow = reg.tree({ aVeryLongKeyNameThatWontFit: { b: 1 } }, {}, 8);
  assertWidthInvariant(narrow, 8);
  assert.equal(narrow.some((l) => l.includes('aVeryLongKeyNameThatWontFit:')), false, '放不下的键名不展开');
  assert.equal(narrow.length, 1, '宽度不足折叠为单行计数摘要');
  assertWidthInvariant(reg.tree(value, {}, 5), 5);
  assert.equal(reg.tree(42, {}, 60).length, 1);                                   // 原始叶子单行
  assert.match(reg.tree(42, {}, 60)[0], /42/);
});

test('raw renderer serializes JSON truncated to width', () => {
  const reg = createRendererRegistry();
  assert.deepEqual(reg.raw(3.14, {}, 40), ['3.14']);
  assert.deepEqual(reg.raw(null, {}, 40), ['null']);                              // null 是正常命中值
  assert.deepEqual(reg.raw('x', {}, 40), ['"x"']);
  const lines = reg.raw({ a: 1 }, {}, 40);
  assert.ok(lines.length >= 3, 'pretty JSON 多行');
  assert.equal(lines[0], '{');
  assertWidthInvariant(reg.raw({ longKey: '长文本长文本长文本长文本' }, {}, 10), 10);
});

// ---------- renderEvaluatedPage ----------

test('renderEvaluatedPage renders found, missing and error items with three distinct states', () => {
  // 三态分明：found 走渲染器、missing 渲染未命中、error 只渲染错误行不回退整份 raw
  const out = render([
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number' },
    { pointer: '/absent', label: '不在册' },
    { pointer: '/bad~2', label: '坏指针' },
  ]);
  assert.equal(out.errors.length, 0, '求值层 error 不重复记入渲染 errors（行内已渲染错误行）');
  const text = out.lines.join('\n');
  assert.match(text, /仿真秒/);
  assert.match(text, /3600/);
  assert.match(text, /不在册/);
  assert.match(text, /未命中/);
  assert.match(text, /坏指针/);
  assert.match(text, /错误/);
  // missing 行不含冒充值；error 行不含 raw JSON 片段
  const missingLine = out.lines.find((l) => l.includes('未命中'));
  assert.equal(missingLine.includes('null'), false);
  assert.equal(missingLine.includes('0'), false);
});

test('renderEvaluatedPage preserves falsy hit values 0, false and null distinctly', () => {
  // 变异点：0/false/null 若被当成缺失或空值跳过，三态契约在渲染层失守
  const out = render([
    { pointer: '/zero', label: '零值', renderer: 'number' },
    { pointer: '/off', label: '开关', renderer: 'badge' },
    { pointer: '/nil', label: '空值' },
    { pointer: '/activeBatch', label: '批次' },
  ]);
  assert.equal(out.errors.length, 0);
  const zeroLine = out.lines.find((l) => l.includes('零值'));
  assert.match(zeroLine, /(^|[^0-9])0([^0-9]|$)/, 'number 0 照常渲染');
  const offLine = out.lines.find((l) => l.includes('开关'));
  assert.equal(offLine.includes('关'), true, 'badge false 照常渲染');
  const nilLine = out.lines.find((l) => l.includes('空值'));
  assert.match(nilLine, /null/, 'null 命中按 raw 直显，不是未命中');
  assert.equal(nilLine.includes('未命中'), false);
});

test('renderEvaluatedPage degrades unknown renderer names to raw with one error entry', () => {
  // 设计 §三④：renderer 名未知 → 该值 raw 直显并附错误徽记，同页其余条目不受影响
  const reg = createRendererRegistry();
  const out = render([
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'sparkline' },
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number' },
  ], { registry: reg });
  const text = out.lines.join('\n');
  assert.equal([/翼疲劳/.test(text), out.errors.length].join(), 'true,1');
  assert.equal(out.errors[0].item, 0, '错误定位到 0 基声明下标');
  assert.match(out.errors[0].message, /sparkline/);
  assert.match(text, /42\.35/, 'raw 降级照常显示原值');
  assert.match(text, /3600/, '其余条目正常渲染');
  assertWidthInvariant(out.lines, 60);
});

test('renderEvaluatedPage resolves prototype-chain names as unknown renderers', () => {
  // 变异点：用 in 或属性直接读注册表时 constructor/toString 会被误认为已注册渲染器
  const out = render([
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'constructor' },
    { pointer: '/zero', label: '零值', renderer: 'toString' },
  ]);
  assert.equal(out.errors.length, 2, '两个原型同名都按未知渲染器降级');
  assert.ok(out.errors.every((e) => /constructor|toString/.test(e.message)));
  const text = out.lines.join('\n');
  assert.match(text, /3600/, 'raw 降级显示原值');
});

test('registered custom renderers take effect by name with zero changes to other layers', () => {
  // 扩展验收场景 2：注册表新增渲染器按名引用即生效，其余层零改动
  const reg = createRendererRegistry();
  reg.sparkline = (value) => [`spark:${JSON.stringify(value)}`];
  const evaluated = evaluate([
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'sparkline' },
  ]);
  const out = renderEvaluatedPage(evaluated, { registry: reg, width: 40, hideInvisible: false });
  assert.match(out.lines.join('\n'), /^spark:/m);
  assert.equal(out.errors.length, 0);
  assert.match(out.lines.join('\n'), /spark:3600/, '原始值原样穿过自定义渲染器');
});

test('renderEvaluatedPage degrades missing range and type-mismatched values per item only', () => {
  // bar 缺 range、number 收到非数字 → 确定性降级 raw 并记 error；单项失败不污染整页
  const noRange = render([
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm' },
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number' },
  ]);
  assert.equal(noRange.errors.length, 1);
  assert.equal(noRange.errors[0].item, 0);
  assert.match(noRange.lines.join('\n'), /42\.35/, '值照常 raw 直显');
  assert.match(noRange.lines.join('\n'), /3600/, '同页其余条目不受影响');
  const mismatch = render([
    { pointer: '/boundSessionId', label: '会话', renderer: 'number' },
  ]);
  assert.equal(mismatch.errors.length, 1);
  assert.match(mismatch.lines.join('\n'), /session-abc/, '非数字值 raw 直显');
  assert.equal(
    [noRange.errors.length, mismatch.errors.length].join(),
    '1,1',
  );
});

test('renderEvaluatedPage survives corrupt entries without throwing', () => {
  // 损坏条目（非对象、缺 pointer）经 evaluatePage 三态为 error，渲染层只渲染错误行不炸整页
  const out = render([
    null,
    { label: '无指针条目' },
    { pointer: '/zero', label: '零值', renderer: 'number' },
  ]);
  assert.equal(out.lines.some((l) => l.includes('错误')), true);
  assert.match(out.lines.join('\n'), /零值/);
  const zeroLine = out.lines.find((l) => l.includes('零值'));
  assert.match(zeroLine, /(^|[^0-9])0([^0-9]|$)/);
});

test('renderEvaluatedPage filters invisible items when hideInvisible is set', () => {
  // visible:false 是否显示取决于 hideInvisible；求值照常（T3 契约），隐藏只是渲染层行为
  const items = [
    { pointer: '/zero', label: '隐藏项', renderer: 'number', visible: false },
    { pointer: '/snapshot/simulatedSeconds', label: '可见项', renderer: 'number' },
  ];
  const hidden = render(items, { hideInvisible: true });
  assert.equal(hidden.lines.some((l) => l.includes('隐藏项')), false);
  assert.equal(hidden.lines.some((l) => l.includes('可见项')), true);
  const shown = render(items, { hideInvisible: false });
  assert.equal(shown.lines.some((l) => l.includes('隐藏项')), true);
});

test('renderEvaluatedPage groups by group and sorts stably by order then declaration order', () => {
  // 决策速查 3：order 缺省 0，按 group 分组（无 group 入未命名组），组内与组序按 (order, 声明序) 稳定排序
  const items = [
    { pointer: '/zero', label: '甲', renderer: 'number', order: 5 },
    { pointer: '/zero', label: '乙', renderer: 'number', group: 'g2', order: 1 },
    { pointer: '/zero', label: '丙', renderer: 'number', group: 'g1' },
    { pointer: '/zero', label: '丁', renderer: 'number', order: 2 },
    { pointer: '/zero', label: '戊', renderer: 'number', group: 'g1', order: -1 },
    { pointer: '/zero', label: '己', renderer: 'number', group: 'g2' },
  ];
  const out = render(items, { width: 80 });
  const labelLines = out.lines.filter((l) => /[甲乙丙丁戊己]/.test(l));
  const sequence = labelLines.map((l) => l.match(/[甲乙丙丁戊己]/)[0]).join('');
  // 组序：g1(min order -1) → g2(min 0) → 未命名(min 2)；组内 (order,声明序)：
  // g1 内 戊(-1) 先于 丙(0)；g2 内 己(缺省 0) 先于 乙(1)；未命名内 丁(2) 先于 甲(5)
  assert.equal(sequence, '戊丙己乙丁甲');
  assert.equal(out.errors.length, 0);
});

test('renderEvaluatedPage places the unnamed group by the same ordering rule', () => {
  // 未命名组不固定置顶/置底：与命名组同规则按 (order, 声明序) 参与组序
  const items = [
    { pointer: '/zero', label: '晚组', renderer: 'number', group: 'late', order: 9 },
    { pointer: '/zero', label: '早散', renderer: 'number', order: -3 },
  ];
  const out = render(items, { width: 80 });
  const labelLines = out.lines.filter((l) => /晚组|早散/.test(l));
  assert.equal(labelLines[0].includes('早散'), true);
  assert.equal(labelLines[1].includes('晚组'), true);
});

test('renderEvaluatedPage strips control sequences from labels, values and group names', () => {
  // §三④渲染安全：配置文本、存档快照值混入的 CSI/OSC 一律过滤后再输出
  const evilCheckpoint = {
    ...checkpoint,
    evil: 'x\x1b[31my',
  };
  const evaluated = evaluatePage({
    items: [
      { pointer: '/evil', label: 'lab\x1b[31mel', renderer: 'raw' },
      { pointer: '/evil', label: 'osc\x1b]8;;http://evil\x07link' },
    ],
  }, evilCheckpoint);
  const out = renderEvaluatedPage(evaluated, { registry: createRendererRegistry(), width: 60, hideInvisible: false });
  for (const line of out.lines) {
    assert.equal(line.includes('\x1b'), false, `控制字符泄漏: ${JSON.stringify(line)}`);
  }
  const text = out.lines.join('\n');
  assert.match(text, /label/, '剥离后标签可读部分保留');
  assert.match(text, /osclink/, 'OSC 注入剥除后文本保留');
});

test('renderEvaluatedPage keeps every line within width even on narrow screens', () => {
  // 窄屏不横向溢出：完整页面在极窄宽度下逐行受宽
  const items = [
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
    { pointer: '/snapshot/parts/dragonWings/folded', label: '收翼', renderer: 'badge', order: 2 },
    { pointer: '/snapshot/parts/dragonWings/sensations', label: '翼部感受', renderer: 'tree', order: 3 },
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 4 },
    { pointer: '/pendingActionIds', label: '待结算动作', renderer: 'list', order: 5 },
    { pointer: '/notifications', label: '通知', renderer: 'table', order: 6 },
  ];
  for (const width of [1, 2, 3, 8, 20, 40]) {
    const out = render(items, { width, hideInvisible: false });
    assertWidthInvariant(out.lines, width);
    for (const line of out.lines) {
      assert.equal(line.includes('\x1b'), false);
    }
  }
});

test('renderEvaluatedPage renders the design-doc wing-care page end to end without errors', () => {
  // §三示例配置全链路：真实 evaluatePage → 渲染管线，翼疲劳 bar 按 range 归一化
  const out = render([
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
    { pointer: '/snapshot/parts/dragonWings/folded', label: '收翼', renderer: 'badge', order: 2 },
    { pointer: '/snapshot/parts/dragonWings/sensations', label: '翼部感受', renderer: 'tree', order: 3 },
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 4 },
    { pointer: '/pendingActionIds', label: '待结算动作', renderer: 'list', order: 5 },
  ], { width: 60 });
  assert.equal(out.errors.length, 0);
  const text = out.lines.join('\n');
  for (const label of ['翼疲劳', '收翼', '翼部感受', '仿真秒', '待结算动作']) {
    assert.equal(text.includes(label), true, `标签 ${label} 应出现在输出`);
  }
  assert.match(text, /42\.4/, 'precision 1 格式化');
  assert.match(text, /mm/, 'unit 显示声明');
  assert.match(text, /关/, 'folded:false 徽标');
  assert.match(text, /warm/, 'tree 展开翼部感受');
  assert.match(text, /3600/);
  assert.match(text, /act-1/);
  assertWidthInvariant(out.lines, 60);
});

test('renderEvaluatedPage passes label, unit, precision and range as display declarations only', () => {
  // unit/precision/range 只影响格式化不改值：求值值与渲染解耦（precision 不改存档原值）
  const evaluated = evaluate([
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'number', precision: 0, unit: 'mm' },
  ]);
  assert.equal(evaluated.items[0].value, 42.35, '求值原值不受显示声明影响');
  const out = renderEvaluatedPage(evaluated, { registry: createRendererRegistry(), width: 60, hideInvisible: false });
  const line = out.lines.find((l) => l.includes('翼疲劳'));
  assert.match(line, /42\s*mm/, 'precision 0 取整 + 单位后缀');
  assert.equal(line.includes('42.35'), false, '显示精度生效于格式化层');
});

test('renderer exceptions degrade only that value and the page keeps rendering', () => {
  // 单项失败不污染整页：自定义渲染器抛错同样确定性降级 raw + 记 error
  const reg = createRendererRegistry();
  reg.boom = () => { throw new Error('炸了'); };
  const out = render([
    { pointer: '/zero', label: '爆裂', renderer: 'boom' },
    { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number' },
  ], { registry: reg });
  assert.equal(out.errors.length, 1);
  assert.equal(out.errors[0].item, 0);
  assert.match(out.errors[0].message, /boom/);
  const text = out.lines.join('\n');
  assert.match(text, /爆裂/);
  assert.match(text, /3600/, '同页其余条目照常渲染');
});

// ---------- 复审回归：数值完整性与 table 行宽收口 ----------

test('table renderer never exceeds width even when the label alone overflows', () => {
  // 复审 P2-1：直接调用 table（绕过 page-render 兜底截断）时标签拼接后超宽，
  // 破坏渲染器「单行宽度 ≤ width」的自身契约；label 'x' + width 1 是最小复现
  const reg = createRendererRegistry();
  for (const label of ['x', '通知', '超长标签超长标签超长标签']) {
    for (const width of [1, 2, 3, 5, 10]) {
      assertWidthInvariant(reg.table([{ a: 1 }], { label }, width), width);
      assertWidthInvariant(reg.table({ a: 1 }, { label }, width), width);
    }
  }
});

test('number renderer narrows by dropping unit and label before touching digits', () => {
  // 复审 P2-2 场景一（真实链路）：值 32.5 unit mm precision 1 无 label（回退指针名）width 40
  // → 原实现整行截断为「…：3」，数字前缀冒充真值；降级顺序必须保住完整数值
  const checkpoint325 = { ...checkpoint, snapshot: { ...checkpoint.snapshot, parts: { dragonWings: { fatigueMm: 32.5 } } } };
  const narrow = evaluatePage({ items: [
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', renderer: 'number', unit: 'mm', precision: 1 },
  ] }, checkpoint325);
  const out40 = renderEvaluatedPage(narrow, { registry: createRendererRegistry(), width: 40, hideInvisible: false });
  assert.equal(out40.lines.length, 1);
  assert.match(out40.lines[0], /32\.5/, 'width 40 必须保住完整数值');
  assertWidthInvariant(out40.lines, 40);
  const out60 = renderEvaluatedPage(narrow, { registry: createRendererRegistry(), width: 60, hideInvisible: false });
  assert.match(out60.lines[0], /32\.5\s*mm/, '宽度充足时数值与单位俱全');
  assertWidthInvariant(out60.lines, 60);
});

test('number renderer omits digits entirely with an explicit ellipsis when they cannot fit', () => {
  // 连数字本身也放不下时只许明确省略标记，严禁把数字前缀当成真值（3.2 不是 32.5）
  const reg = createRendererRegistry();
  assert.equal(reg.number(32.5, { precision: 1 }, 3)[0].includes('32.5'), false);
  assert.match(reg.number(32.5, { precision: 1 }, 3)[0], /…/, '须有省略标记');
  assert.equal(reg.number(32.5, { precision: 1 }, 2)[0], '…');
  assert.equal(reg.number(32.5, { precision: 1 }, 4)[0], '32.5', '恰好放下则完整显示');
  const cramped = reg.number(32.5, { precision: 1, unit: 'mm' }, 6)[0];
  assertWidthInvariant([cramped], 6);
  assert.equal(cramped.includes('mm'), false, '放不下时先丢单位');
  assert.match(cramped, /32\.5/);
  const labeled = reg.number(32.5, { label: '翼疲劳', precision: 1 }, 10)[0];
  assertWidthInvariant([labeled], 10);
  assert.match(labeled, /32\.5/, '标签缩短也优先保数值');
  assert.equal(labeled.includes('翼疲劳：'), false, '标签让位时不再完整出现');
});

test('bar renderer drops bar and unit before ever truncating digits', () => {
  // 复审 P2-2 场景二（真实链路）：饱腹度 60 % range [0,100] width 16
  // → 原实现「饱腹度：[##--] 6」把 60 截成 6；条形与单位让位后数值必须完整
  const checkpoint60 = { ...checkpoint, snapshot: { ...checkpoint.snapshot, parts: { dragonWings: { fatigueMm: 60 } } } };
  const eva60 = evaluatePage({ items: [
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '饱腹度', renderer: 'bar', unit: '%', range: [0, 100] },
  ] }, checkpoint60);
  const out16 = renderEvaluatedPage(eva60, { registry: createRendererRegistry(), width: 16, hideInvisible: false });
  assert.match(out16.lines[0], /60/, 'width 16 数值必须完整');
  assertWidthInvariant(out16.lines, 16);
  const digits = out16.lines[0].replace(/[^0-9.]/g, '');
  assert.equal(digits, '60', '显示的 digit 序列不多不少正是真值');
  // 宽度充足时条形照常出现；逐步收窄先丢单位再丢条形，任何宽度下 digit 序列都完整
  const reg = createRendererRegistry();
  const wide = reg.bar(60, { label: '饱腹度', unit: '%', range: [0, 100] }, 40)[0];
  assert.match(wide, /\[#+-+\]/, '宽度充足时条形在');
  for (const width of [8, 10, 12, 14, 16, 18]) {
    const line = reg.bar(60, { label: '饱腹度', unit: '%', range: [0, 100] }, width)[0];
    assertWidthInvariant([line], width);
    assert.equal(line.replace(/[^0-9.]/g, ''), '60', `width ${width} 数值完整`);
  }
});

test('bar renderer falls back to plain numeric text when the bar itself cannot fit', () => {
  // 条形最小 4 列；放不下条形的宽度降级为纯数值文本，数值完整性规则与 number 一致
  const reg = createRendererRegistry();
  const exact = reg.bar(60, { range: [0, 100] }, 2)[0];
  assert.equal(exact, '60', '两位数恰好占满两列时完整显示');
  assertWidthInvariant([exact], 2);
  assert.equal(reg.bar(60, { range: [0, 100] }, 1)[0], '.', '两位数放不进一列时只剩单列省略标记（…宽 2 会溢出）');
  const withLabel = reg.bar(60, { label: '饱腹度', range: [0, 100] }, 8)[0];
  assertWidthInvariant([withLabel], 8);
  assert.match(withLabel, /60/);
});

// ---------- 复审 round 2 回归：能容纳的单位不得丢失，宽度递增不之字 ----------

test('number renderer keeps the unit whenever it fits, ahead of any label', () => {
  // 复审 P2-3 场景一：label 'x' width 7 时裸值+单位「32.5 mm」宽恰为 7，
  // 旧候选序却输出 x：32.5（保标签丢单位）——能容纳的单位必须先于标签
  const reg = createRendererRegistry();
  for (const width of [7, 8, 9]) {
    const line = reg.number(32.5, { label: 'x', unit: 'mm', precision: 1 }, width)[0];
    assert.equal(line, '32.5 mm', `width ${width} 单位可容必须保单位`);
  }
  assert.equal(reg.number(32.5, { label: 'x', unit: 'mm', precision: 1 }, 8 + 1)[0], '32.5 mm');
  // 标签随宽度回归：先短标签+单位，再完整标签+单位
  assert.match(reg.number(32.5, { label: '翼疲劳', unit: 'mm', precision: 1 }, 13)[0], /32\.5 mm/);
  for (const width of [10, 11, 12]) {
    const line = reg.number(32.5, { label: '翼疲劳', unit: 'mm', precision: 1 }, width)[0];
    assert.equal(line.includes('mm'), true, `width ${width} 单位必须存在`);
    assertWidthInvariant([line], width);
  }
});

test('bar numeric fallback keeps the unit whenever it fits and never zigzags', () => {
  // 复审 P2-3 场景二：饱腹度 60 % 旧实现 w6-7 有单位 → w8-9 无 → w10+ 又有的之字；
  // 单位一旦在某宽度出现，更宽处不得消失
  const reg = createRendererRegistry();
  const outputs = [];
  for (const width of [4, 5, 6, 7, 8, 9, 10, 11, 12, 16]) {
    const line = reg.bar(60, { label: '饱腹度', unit: '%', range: [0, 100] }, width)[0];
    assertWidthInvariant([line], width);
    const digits = line.replace(/[^0-9]/g, '');
    assert.ok(digits === '60' || digits === '', `width ${width} 数字要么完整要么显式省略: ${JSON.stringify(line)}`);
    outputs.push(line);
  }
  const withUnit = outputs.map((line) => line.includes('%'));
  const firstUnit = withUnit.indexOf(true);
  assert.ok(firstUnit !== -1, '宽度足够时单位应出现');
  assert.equal(withUnit.slice(firstUnit).every(Boolean), true, '单位出现后不得在更宽处消失（之字）');
  const labels = outputs.map((line) => line.includes('饱'));
  const firstLabel = labels.indexOf(true);
  if (firstLabel !== -1) {
    assert.equal(labels.slice(firstLabel).every(Boolean), true, '标签出现后不得在更宽处消失');
  }
});

test('numeric layout is monotone: wider widths never show less information', () => {
  // 之字根因审查：候选按 (值形态, 标签形态) 字典序固定，宽度越大可选集单调不减
  const reg = createRendererRegistry();
  for (const [renderer, opts] of [
    [(v, o, w) => reg.number(v, o, w), { label: '翼疲劳', unit: 'mm', precision: 1 }],
    [(v, o, w) => reg.bar(v, o, w), { label: '饱腹度', unit: '%', range: [0, 100] }],
  ]) {
    const value = opts.range ? 60 : 32.5;
    let unitSeen = false;
    let unitVanished = false;
    for (let width = 1; width <= 20; width += 1) {
      const line = renderer(value, opts, width)[0];
      assertWidthInvariant([line], width);
      const hasUnit = line.includes(opts.unit);
      if (unitSeen && !hasUnit) {
        unitVanished = true;
      }
      if (hasUnit) {
        unitSeen = true;
      }
    }
    assert.equal(unitVanished, false, '单位随宽度递增不得消失');
  }
});

test('number renderer width-40 real-link scenario keeps both unit and shortened label', () => {
  // 复审小注补强：width 40 原例断言单位在场而非仅数值——完整链路（真实 evaluatePage）
  const checkpoint325 = { ...checkpoint, snapshot: { ...checkpoint.snapshot, parts: { dragonWings: { fatigueMm: 32.5 } } } };
  const narrow = evaluatePage({ items: [
    { pointer: '/snapshot/parts/dragonWings/fatigueMm', renderer: 'number', unit: 'mm', precision: 1 },
  ] }, checkpoint325);
  const out40 = renderEvaluatedPage(narrow, { registry: createRendererRegistry(), width: 40, hideInvisible: false });
  assert.match(out40.lines[0], /32\.5 mm/, 'width 40 数值与单位同时在场');
  assert.match(out40.lines[0], /…：/, '标签缩短带省略号');
  assertWidthInvariant(out40.lines, 40);
});
