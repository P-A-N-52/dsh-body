/**
 * 求值结果 → 终端文本行（纯函数，宿主无关，不写终端）。
 *
 * renderEvaluatedPage(evaluated, { registry, width, hideInvisible }) → { lines, errors }：
 * - 输入为 evaluatePage 的真实输出 { items: [{ index, entry, status, value?, error? }] }，
 *   含损坏条目（status error）；found 走渲染器、missing 渲染「未命中」、error 只渲染
 *   该条错误行不回退整份 raw——三态互不冒充，0/false/null 命中照常渲染。
 * - 分组排序（决策速查 3）：order 缺省 0，按 group 分组（无 group 入未命名组），
 *   组内与组序均按 (order, 声明序) 稳定排序——组序取组内首项的 (order, 声明序)。
 * - visible:false 是否输出取决于 hideInvisible（求值不受影响，隐藏只是渲染层行为）。
 * - 确定性退化（§三④）：renderer 名未知或渲染器抛错/返回非法 → 该值 raw 直显并附
 *   错误徽记，errors 记一条（含 0 基条目下标与原因）；单项失败不污染整页。
 *   原型链同名（constructor/toString 等）不算已注册渲染器，同样按未知处理。
 * - 渲染安全：所有输出文本行先过 stripControlSequences，再按 width 截断——
 *   窄屏不横向溢出，控制序列零泄漏。
 */

import { stripControlSequences, displayWidth, truncateToWidth } from './text-safe.js';
import { rawRenderer, createRendererRegistry } from './renderers.js';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function labelFor(item) {
  const entry = isRecord(item.entry) ? item.entry : null;
  if (entry) {
    if (typeof entry.label === 'string' && entry.label !== '') {
      return entry.label;
    }
    if (typeof entry.pointer === 'string' && entry.pointer !== '') {
      return entry.pointer;
    }
  }
  return `（条目 ${item.index}）`;
}

function orderOf(entry) {
  if (isRecord(entry) && typeof entry.order === 'number' && Number.isFinite(entry.order)) {
    return entry.order;
  }
  return 0;
}

function groupKeyOf(entry) {
  if (isRecord(entry) && typeof entry.group === 'string') {
    return entry.group;
  }
  return null; // 未命名组
}

function compareRank(a, b) {
  if (a.order !== b.order) {
    return a.order - b.order;
  }
  return a.index - b.index;
}

/**
 * 分组排序：组内按 (order, 声明序) 稳定排序；组序按各组首项的 (order, 声明序) 排序。
 * 未命名组（无 group）与命名组同规则参与组序，不固定置顶或置底。
 */
function sortGrouped(items) {
  const groups = new Map();
  for (const item of items) {
    const key = groupKeyOf(item.entry);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push({ item, order: orderOf(item.entry), index: item.index });
  }
  const orderedGroups = [];
  for (const members of groups.values()) {
    members.sort(compareRank);
    orderedGroups.push(members);
  }
  orderedGroups.sort((a, b) => compareRank(a[0], b[0]));
  return orderedGroups.flatMap((members) => members.map((member) => member.item));
}

function normalizeWidth(width) {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
    return Math.floor(width);
  }
  return 80;
}

function sanitizeLines(lines, width) {
  const out = [];
  for (const line of lines) {
    const text = stripControlSequences(typeof line === 'string' ? line : String(line));
    out.push(truncateToWidth(text, width));
  }
  return out;
}

function degradeToRaw(value, opts, width, badgeText) {
  const lines = rawRenderer(value, opts, width);
  if (lines.length === 0) {
    return [badgeText];
  }
  lines[0] = `${badgeText}${lines[0]}`;
  return lines;
}

/**
 * 渲染一页求值结果。
 * @param {{ items?: Array<{ index: number, entry: unknown, status: string, value?: unknown, error?: string }> }} evaluated
 *   evaluatePage 的输出（按声明序）。
 * @param {{ registry?: object, width?: number, hideInvisible?: boolean }} options
 *   registry 默认内置注册表；width 为可用列宽（非法值按 80）；hideInvisible 为 true 时
 *   隐藏 visible:false 条目。
 * @returns {{ lines: string[], errors: Array<{ item: number, message: string }> }}
 */
export function renderEvaluatedPage(evaluated, { registry, width, hideInvisible } = {}) {
  const resolvedWidth = normalizeWidth(width);
  const resolvedRegistry = isRecord(registry) ? registry : createRendererRegistry();
  const items = isRecord(evaluated) && Array.isArray(evaluated.items) ? evaluated.items : [];
  const visible = items.filter((item) => {
    if (hideInvisible !== true) {
      return true;
    }
    return !(isRecord(item.entry) && item.entry.visible === false);
  });
  const lines = [];
  const errors = [];
  for (const item of sortGrouped(visible)) {
    const entry = isRecord(item.entry) ? item.entry : null;
    const label = labelFor(item);
    if (item.status === 'missing') {
      lines.push(`${label}：未命中`);
      continue;
    }
    if (item.status === 'error' || item.status !== 'found') {
      const reason = typeof item.error === 'string' ? item.error : '条目无法求值';
      lines.push(`${label}：[错误] ${reason}`);
      continue;
    }
    const rendererName = entry && typeof entry.renderer === 'string' ? entry.renderer : 'raw';
    const opts = {
      label,
      labelWidth: displayWidth(`${label}：`),
      unit: entry ? entry.unit : undefined,
      precision: entry ? entry.precision : undefined,
      range: entry ? entry.range : undefined,
    };
    const renderer = Object.hasOwn(resolvedRegistry, rendererName)
        && typeof resolvedRegistry[rendererName] === 'function'
      ? resolvedRegistry[rendererName]
      : null;
    let produced = null;
    let failure = null;
    if (renderer === null) {
      failure = `renderer "${rendererName}" 未注册，该值已降级 raw 直显`;
    } else {
      try {
        const result = renderer(item.value, opts, resolvedWidth);
        if (!Array.isArray(result) || result.length === 0) {
          failure = `renderer "${rendererName}" 未返回文本行，该值已降级 raw 直显`;
        } else {
          produced = result;
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        failure = `renderer "${rendererName}" 渲染失败（${detail}），该值已降级 raw 直显`;
      }
    }
    if (failure !== null) {
      errors.push({ item: item.index, message: failure });
      lines.push(...degradeToRaw(item.value, opts, resolvedWidth, '[错误] '));
      continue;
    }
    lines.push(...produced);
  }
  return { lines: sanitizeLines(lines, resolvedWidth), errors };
}
