/**
 * RFC 6901 JSON Pointer 解析与安全求值（纯函数，宿主无关）。
 *
 * 语义要点：
 * - 空串指整份文档；非空指针必须以 '/' 起首，段内 '~' 后仅允许 0/1（~0→'~'、~1→'/'），单趟左到右解码、不重复展开。
 * - 求值只走自有键（Object.hasOwn），永不触达原型链；数组段必须是十进制下标
 *   （'0' 或不以 0 起首的数字串，不允许前导零），越界、非数字段、穿过原始值下探一律 missing。
 * - 指向对象/数组则整段投影，按引用原样返回，不拷贝不格式化。
 * - missing（路径不存在）与 error（pointer 语法非法，由 parsePointer 判定）严格分离：
 *   本模块求值层只产生 found/missing 两态，语法错误在 parsePointer 的 ok:false 即被拦截。
 */

const ARRAY_INDEX = /^(0|[1-9][0-9]*)$/u;

function unescapeSegment(segment) {
  let out = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch !== '~') {
      out += ch;
      continue;
    }
    const next = segment[i + 1];
    if (next === '0') {
      out += '~';
    } else if (next === '1') {
      out += '/';
    } else {
      return null;
    }
    i += 1;
  }
  return out;
}

/**
 * 解析 RFC 6901 指针字符串。
 * @param {unknown} str
 * @returns {{ ok: true, segments: string[] } | { ok: false, error: string }}
 */
export function parsePointer(str) {
  if (typeof str !== 'string') {
    return { ok: false, error: 'pointer 必须是字符串' };
  }
  if (str === '') {
    return { ok: true, segments: [] };
  }
  if (!str.startsWith('/')) {
    return { ok: false, error: 'pointer 必须以 / 起首（空串指整份文档）' };
  }
  const raw = str.slice(1).split('/');
  const segments = [];
  for (const part of raw) {
    const segment = unescapeSegment(part);
    if (segment === null) {
      return { ok: false, error: `非法转义序列：~ 后只允许 0 或 1（段 ${JSON.stringify(part)}）` };
    }
    segments.push(segment);
  }
  return { ok: true, segments };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function lookup(container, segment) {
  if (Array.isArray(container)) {
    if (!ARRAY_INDEX.test(segment)) return { found: false };
    const index = Number(segment);
    if (index >= container.length) return { found: false };
    return { found: true, value: container[index] };
  }
  if (isRecord(container)) {
    if (!Object.hasOwn(container, segment)) return { found: false };
    return { found: true, value: container[segment] };
  }
  return { found: false };
}

/**
 * 在文档上按段求值。空段数组指整份文档。
 * @param {unknown} doc
 * @param {string[]} segments
 * @returns {{ found: true, value: unknown } | { found: false }}
 */
export function evaluatePointer(doc, segments) {
  let current = doc;
  for (const segment of segments) {
    const step = lookup(current, segment);
    if (!step.found) return { found: false };
    current = step.value;
  }
  return { found: true, value: current };
}
