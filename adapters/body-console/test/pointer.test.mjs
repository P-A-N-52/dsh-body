import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePointer, evaluatePointer } from '../src/pointer.js';

// 手工推导的合成文档：覆盖转义键、空键、数组、falsy 值与原型链陷阱键。
// 期望值均按 RFC 6901 原文语义手工推导，不复用被测代码逻辑。
// 经 JSON.parse 构造：存档本就来自 JSON 文本，且字面量的 __proto__ 是原型设置器
// 而非自有键，只有 JSON.parse 才能复现存档中真实的自有 '__proto__' 键。
const doc = JSON.parse(`{
  "arr": ["x", "y"],
  "obj": { "nested": { "deep": 7 } },
  "a/b": { "c~d": 1 },
  "": "empty-key-root",
  "~": "tilde-key",
  "~0": "tilde-zero-literal",
  "01": "leading-zero-object-key",
  "__proto__": "own-proto-key",
  "v": null,
  "z": 0,
  "f": false,
  "e": "",
  "nil": null,
  "nestedArr": [[{ "inner": "in" }]]
}`);

function evaluate(str) {
  const parsed = parsePointer(str);
  assert.equal(parsed.ok, true, `pointer ${JSON.stringify(str)} 应解析成功`);
  return evaluatePointer(doc, parsed.segments);
}

test('parsePointer decodes tilde escapes in declaration order (~1 then ~0)', () => {
  // 变异点：单趟解码若顺序错误或重复解码，'~01' 会变成 '~1' 或 '/'
  assert.deepEqual(parsePointer('/snapshot/parts/a~1b/c~0d').segments, ['snapshot', 'parts', 'a/b', 'c~d']);
  assert.deepEqual(parsePointer('/~01').segments, ['~1']);
  assert.deepEqual(parsePointer('/~00').segments, ['~0']);
  assert.deepEqual(parsePointer('/a~1~0b').segments, ['a/~b']);
});

test('parsePointer accepts empty string as whole-document root', () => {
  const parsed = parsePointer('');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.segments, []);
});

test('parsePointer accepts empty keys and trailing slash as empty segment', () => {
  // RFC 6901: '/' 指空键，'/a/' 指键 'a' 下的空键
  assert.deepEqual(parsePointer('/').segments, ['']);
  assert.deepEqual(parsePointer('/a/').segments, ['a', '']);
});

test('parsePointer rejects malformed input: missing leading slash and bad escapes', () => {
  // 变异点：转义校验放宽为任意字符或缺漏首字符校验
  assert.equal(parsePointer('/bad~2escape').ok, false);
  assert.equal(parsePointer('/bad~').ok, false);
  assert.equal(parsePointer('/trailing~').ok, false);
  assert.equal(parsePointer('no-leading-slash').ok, false);
  assert.equal(parsePointer('a/b').ok, false);
});

test('evaluatePointer resolves array indices as zero-based decimal subscripts', () => {
  assert.equal(evaluate('/arr/0').value, 'x');
  assert.equal(evaluate('/arr/1').value, 'y');
  assert.equal(evaluate('/nestedArr/0/0/inner').value, 'in');
});

test('evaluatePointer rejects array subscripts with leading zeros or non-digits as missing, not error', () => {
  // 塔指令：数组下标不允许前导零 → '/arr/01' 不是合法下标引用，按未命中处理；
  // 严格区分 missing 与非法：越界/非法下标是 missing（found:false），pointer 语法非法才是 error（parse 层）
  assert.equal(evaluate('/arr/01').found, false);
  assert.equal(evaluate('/arr/00').found, false);
  assert.equal(evaluate('/arr/-').found, false);
  assert.equal(evaluate('/arr/+1').found, false);
  assert.equal(evaluate('/arr/ 1').found, false);
  assert.equal(evaluate('/arr/1x').found, false);
});

test('evaluatePointer treats leading-zero digits as ordinary keys on plain objects', () => {
  // 前导零禁令只约束数组下标；普通对象的 '01' 键照常命中
  assert.deepEqual(evaluate('/01'), { found: true, value: 'leading-zero-object-key' });
});

test('evaluatePointer reports out-of-bounds and absent paths as missing', () => {
  assert.equal(evaluate('/arr/2').found, false);
  assert.equal(evaluate('/arr/99').found, false);
  assert.equal(evaluate('/nope').found, false);
  assert.equal(evaluate('/obj/nested/nope').found, false);
  assert.equal(evaluate('/obj/nested/deep/further').found, false); // 穿过原始值继续下探 → missing
});

test('evaluatePointer hits null, zero, false and empty string as found values', () => {
  // 变异点：用真值判断代替 hasOwn 会把 falsy 值误判为未命中
  assert.deepEqual(evaluate('/v'), { found: true, value: null });
  assert.deepEqual(evaluate('/z'), { found: true, value: 0 });
  assert.deepEqual(evaluate('/f'), { found: true, value: false });
  assert.deepEqual(evaluate('/e'), { found: true, value: '' });
  assert.equal([evaluate('/v').found, evaluate('/nope').found].join(), 'true,false'); // null 算命中
});

test('evaluatePointer with empty segments returns the whole document', () => {
  const result = evaluatePointer(doc, []);
  assert.equal(result.found, true);
  assert.equal(result.value, doc);
});

test('evaluatePointer resolves empty keys', () => {
  assert.deepEqual(evaluate('/'), { found: true, value: 'empty-key-root' });
});

test('evaluatePointer resolves escaped keys containing slash and tilde', () => {
  // RFC 6901：裸 '~' 后必须跟 0/1，故键 '~' 编码为 /~0，键 '~0' 编码为 /~00
  assert.deepEqual(evaluate('/a~1b/c~0d'), { found: true, value: 1 });
  assert.deepEqual(evaluate('/~0'), { found: true, value: 'tilde-key' });
  assert.deepEqual(evaluate('/~00'), { found: true, value: 'tilde-zero-literal' });
});

test('evaluatePointer projects whole objects and arrays by reference', () => {
  // 指向对象/数组则整段投影，且原样保留（不拷贝、不格式化）
  assert.equal(evaluate('/obj').value, doc.obj);
  assert.equal(evaluate('/arr').value, doc.arr);
  assert.equal(evaluate('/obj/nested').value, doc.obj.nested);
});

test('evaluatePointer uses own keys only, never the prototype chain', () => {
  // 变异点：用 `in` 或属性读取代替 hasOwn 会命中原型链或受污染输入影响
  assert.deepEqual(evaluate('/__proto__'), { found: true, value: 'own-proto-key' });
  assert.equal(evaluate('/constructor').found, false);
  assert.equal(evaluate('/hasOwnProperty').found, false);
  assert.equal(evaluate('/toString').found, false);
});

test('evaluatePointer treats documents of any JSON type without throwing', () => {
  assert.deepEqual(evaluatePointer(null, []), { found: true, value: null });
  assert.deepEqual(evaluatePointer(null, ['a']), { found: false });
  assert.deepEqual(evaluatePointer(42, ['a']), { found: false });
  assert.deepEqual(evaluatePointer('str', ['length']), { found: false }); // 原始值不展开内建属性
});

test('evaluatePointer treats null elements inside arrays as traversable-miss', () => {
  const withNull = { arr: [null] };
  const parsed = parsePointer('/arr/0/x');
  assert.equal(evaluatePointer(withNull, parsed.segments).found, false);
});
