/**
 * 内置渲染器与注册表（纯函数，宿主无关，不写终端）。
 *
 * 渲染器签名 (value, opts, width) => string[]：
 * - value 为投影命中值（保留原始 JSON 类型，0/false/null 是正常值）；
 * - opts 含 { label?, unit?, precision?, range?, labelWidth? }——label/unit/precision/range
 *   均为显示声明，只影响格式化不改值；labelWidth 由调用方预填（渲染器自身可忽略）；
 * - width 为可用列宽；渲染器有责任让单行宽度 ≤ width（依赖 truncateToWidth）。
 *
 * 类型不适配约定：渲染器收到不适配的类型或缺少必需声明（如 bar 无 range）时抛错，
 * 由 page-render 捕获后该条目降级 raw 直显并记 error——单项失败不污染整页（§三④确定性退化）。
 * number/bar 只接受有限数字：NaN/Infinity 同样不适配，不静默格式化。
 *
 * createRendererRegistry() 返回 null 原型的独立注册表对象：新增渲染器 = 注册表加一项，
 * 按名解析（Object.hasOwn），原型链同名（constructor/toString 等）不冒充已注册渲染器。
 */

import { displayWidth, truncateToWidth, padToWidth } from './text-safe.js';

const FULL = '#';
const EMPTY = '-';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeName(value) {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

function clampPrecision(precision) {
  if (!Number.isFinite(precision)) {
    return 0;
  }
  return Math.min(20, Math.max(0, Math.trunc(precision)));
}

function finiteNumberOrThrow(value, renderer) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${renderer} 不适配类型 ${typeName(value)}：需要有限数字`);
  }
}

function formatNumber(value, precision) {
  if (precision === undefined) {
    return String(value);
  }
  return value.toFixed(clampPrecision(precision));
}

function withUnit(text, unit) {
  return typeof unit === 'string' && unit !== '' ? `${text} ${unit}` : text;
}

function labelPrefix(label) {
  return typeof label === 'string' && label !== '' ? `${label}：` : '';
}

function fitShortenedLabel(label, valueText, width) {
  // 标签缩短形态 `短…：值` 中标签可用宽度 = 总宽 − 值宽 − 省略号(2) − 冒号(2)
  const room = width - displayWidth(valueText) - 4;
  if (room < 1) {
    return null;
  }
  const shortened = truncateToWidth(label, room);
  return shortened === '' ? null : `${shortened}…：${valueText}`;
}

/**
 * 数值文本的宽度适配降级链：完整数值最优先，依次缩短标签、丢弃单位、
 * 再丢弃标签，连数字本身也放不下时只给明确省略标记——严禁截断数字位冒充真值。
 */
function fitNumericLine(label, withUnitText, bareText, width) {
  const prefix = labelPrefix(label);
  const candidates = [];
  if (prefix !== '') {
    candidates.push(`${prefix}${withUnitText}`);
    const shortWithUnit = fitShortenedLabel(label, withUnitText, width);
    if (shortWithUnit !== null) {
      candidates.push(shortWithUnit);
    }
    candidates.push(`${prefix}${bareText}`);
    const shortBare = fitShortenedLabel(label, bareText, width);
    if (shortBare !== null) {
      candidates.push(shortBare);
    }
  }
  candidates.push(withUnitText, bareText);
  for (const candidate of candidates) {
    if (displayWidth(candidate) <= width) {
      return candidate;
    }
  }
  if (width >= 2) {
    return '…';
  }
  return width >= 1 ? '.' : '';
}

/** 数值渲染：precision 钳制 0–20 防 toFixed RangeError；unit 仅显示后缀；数值完整性优先。 */
function number(value, opts, width) {
  finiteNumberOrThrow(value, 'number');
  const bare = formatNumber(value, opts.precision);
  return [fitNumericLine(opts.label, withUnit(bare, opts.unit), bare, width)];
}

/** 通用条形：按显式 range 归一化（与量纲无关）；纯 ASCII 填充，最小 4 列，
 *  放不下条形时降级为与 number 相同的数值文本（数值完整，条形与单位让位）。 */
function bar(value, opts, width) {
  const range = opts.range;
  if (!Array.isArray(range) || range.length !== 2
    || !range.every((n) => typeof n === 'number' && Number.isFinite(n))
    || !(range[0] < range[1])) {
    throw new Error('bar 需要 range 声明（[min, max] 两个有限数且 min < max）');
  }
  finiteNumberOrThrow(value, 'bar');
  const bare = formatNumber(value, opts.precision);
  const valueText = withUnit(bare, opts.unit);
  const prefix = labelPrefix(opts.label);
  const barColumns = width - displayWidth(prefix) - 3 - displayWidth(valueText);
  if (barColumns < 4) {
    return [fitNumericLine(opts.label, valueText, bare, width)];
  }
  const ratio = Math.min(1, Math.max(0, (value - range[0]) / (range[1] - range[0])));
  const filled = Math.round(ratio * barColumns);
  const body = FULL.repeat(filled) + EMPTY.repeat(barColumns - filled);
  // 组合宽度按构造恰为 width：标签宽 + 3（[]与空格）+ barColumns + 数值宽 = width
  return [`${prefix}[${body}] ${valueText}`];
}

/** 布尔徽标：true/false 两态固定宽度文本；非布尔不适配。 */
function badge(value, opts, width) {
  if (typeof value !== 'boolean') {
    throw new Error(`badge 不适配类型 ${typeName(value)}：需要布尔值`);
  }
  const state = value ? '[开]' : '[关]';
  return [truncateToWidth(`${labelPrefix(opts.label)}${state}`, width)];
}

function inlineJson(value) {
  if (typeof value === 'string') {
    return value;
  }
  return JSON.stringify(value);
}

/** 行内列表：原始值数组（string/number/boolean）逐项逗号分隔；嵌套结构与 null 超出职责。 */
function list(value, opts, width) {
  if (!Array.isArray(value)) {
    throw new Error(`list 不适配类型 ${typeName(value)}：需要数组`);
  }
  for (const item of value) {
    if (!['string', 'number', 'boolean'].includes(typeof item)) {
      throw new Error(`list 不适配数组元素类型 ${typeName(item)}：仅接受原始值`);
    }
  }
  const text = value.length === 0 ? '（空）' : value.map((item) => inlineJson(item)).join(', ');
  return [truncateToWidth(`${labelPrefix(opts.label)}${text}`, width)];
}

function normalizeRows(value) {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { headers: [], rows: [], empty: true };
    }
    if (!value.every((item) => isRecord(item))) {
      throw new Error('table 数组元素必须是对象（行），原始值数组请用 list');
    }
    const headers = [...new Set(value.flatMap((row) => Object.keys(row)))];
    const rows = value.map((row) => headers.map((key) => (Object.hasOwn(row, key) ? inlineJson(row[key]) : '')));
    return { headers, rows, empty: false };
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return { headers: [], rows: [], empty: true };
    }
    return {
      headers: ['键', '值'],
      rows: entries.map(([key, item]) => [key, inlineJson(item)]),
      empty: false,
    };
  }
  throw new Error(`table 不适配类型 ${typeName(value)}：需要对象或对象数组`);
}

function fitColumnWidths(natural, total) {
  if (natural.length === 0) {
    return [];
  }
  const widths = natural.slice();
  let excess = widths.reduce((a, b) => a + b, 0) - total;
  while (excess > 0) {
    const max = Math.max(...widths);
    if (max <= 1) {
      break;
    }
    for (let i = 0; i < widths.length && excess > 0; i += 1) {
      if (widths[i] === max) {
        widths[i] -= 1;
        excess -= 1;
      }
    }
  }
  return widths;
}

/** 表格：对象按「键/值」两列、对象数组按并集列；列宽按内容分配并向最宽列借还，超长截断。 */
function table(value, opts, width) {
  const { headers, rows, empty } = normalizeRows(value);
  const label = labelPrefix(opts.label);
  const contentWidth = Math.max(1, width - displayWidth(label));
  if (empty) {
    return [truncateToWidth(`${label}（空）`, width)];
  }
  const columnCount = headers.length;
  const separators = columnCount - 1;
  const natural = headers.map((header, c) => {
    let widest = Math.max(displayWidth(header), 1);
    for (const row of rows) {
      widest = Math.max(widest, displayWidth(row[c] ?? ''));
    }
    return widest;
  });
  const widths = fitColumnWidths(natural, Math.max(columnCount, contentWidth - separators));
  const formatRow = (cells) => truncateToWidth(
    cells.map((cell, c) => padToWidth(cell ?? '', widths[c])).join(' '),
    contentWidth,
  );
  const lines = [truncateToWidth(`${label}${formatRow(headers)}`, width)];
  const rowPad = ' '.repeat(displayWidth(label));
  for (const row of rows) {
    lines.push(truncateToWidth(`${rowPad}${formatRow(row)}`, width));
  }
  return lines;
}

function countChildren(value) {
  return Array.isArray(value) ? value.length : Object.keys(value).length;
}

function leafText(value) {
  if (typeof value === 'string') {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * 树：递归展开对象/数组。叶子行内显示；容器键宽超过可用宽度的一半时
 * 折叠为计数摘要（宽度不足的确定性降级），叶子超出宽度照常截断。
 */
function treeLines(value, width, indent, lines) {
  const entries = Array.isArray(value)
    ? value.map((item, i) => [String(i), item])
    : Object.entries(value);
  for (const [key, item] of entries) {
    const pad = ' '.repeat(indent);
    const available = width - indent;
    if (isRecord(item) || Array.isArray(item)) {
      const keyWidth = displayWidth(key) + 1;
      if (keyWidth * 2 > available) {
        lines.push(truncateToWidth(`${pad}${key}: … ${countChildren(item)} 项`, width));
      } else {
        lines.push(truncateToWidth(`${pad}${key}:`, width));
        treeLines(item, width, indent + 1, lines);
      }
    } else {
      lines.push(truncateToWidth(`${pad}${key}: ${leafText(item)}`, width));
    }
  }
}

function tree(value, opts, width) {
  const label = labelPrefix(opts.label);
  if (!isRecord(value) && !Array.isArray(value)) {
    return [truncateToWidth(`${label}${leafText(value)}`, width)];
  }
  if (countChildren(value) === 0) {
    return [truncateToWidth(`${label}${Array.isArray(value) ? '[]' : '{}'}`, width)];
  }
  let keyWidth = 1;
  for (const key of Array.isArray(value) ? value.map((item, i) => String(i)) : Object.keys(value)) {
    keyWidth = Math.max(keyWidth, displayWidth(key) + 1);
  }
  const contentWidth = width - displayWidth(label);
  if (keyWidth * 2 > contentWidth) {
    return [truncateToWidth(`${label}… ${countChildren(value)} 项`, width)];
  }
  const lines = [`${label}${Array.isArray(value) ? '[]' : '{}'}`];
  const childLines = [];
  treeLines(value, width - displayWidth(label), 1, childLines);
  const continuationPad = ' '.repeat(displayWidth(label));
  for (const line of childLines) {
    lines.push(truncateToWidth(`${continuationPad}${line}`, width));
  }
  return lines;
}

/** 原始 JSON：JSON.stringify(value, null, 2) 截宽；不可序列化时降级 String()。 */
export function rawRenderer(value, opts, width) {
  const label = labelPrefix(opts.label);
  let serialized;
  try {
    serialized = JSON.stringify(value, null, 2);
  } catch {
    serialized = undefined;
  }
  if (serialized === undefined) {
    return [truncateToWidth(`${label}${String(value)}`, width)];
  }
  const jsonLines = serialized.split('\n');
  const lines = [truncateToWidth(`${label}${jsonLines[0]}`, width)];
  const continuationPad = ' '.repeat(displayWidth(label));
  for (const rest of jsonLines.slice(1)) {
    lines.push(truncateToWidth(`${continuationPad}${rest}`, width));
  }
  return lines;
}

const BUILTIN_RENDERERS = {
  number, bar, badge, list, table, tree, raw: rawRenderer,
};

/**
 * 创建独立的渲染器注册表（null 原型对象）：内置 number/bar/badge/list/table/tree/raw
 * 七个纯渲染器。新增渲染器 = 注册表加一项，其余各层零改动。
 * @returns {Record<string, (value: unknown, opts: object, width: number) => string[]>}
 */
export function createRendererRegistry() {
  return Object.assign(Object.create(null), BUILTIN_RENDERERS);
}
