/**
 * 声明式页面投影：页面模型校验、三态求值与内置页定义（纯函数，宿主无关）。
 *
 * 页面模型：{ title?, items: [{ pointer, label?, renderer?, unit?, precision?, range?, visible?, order?, group? }] }
 * - validatePageConfig 只做结构性校验：precision 非负整数、range 为 min<max 两个有限数、
 *   unit/label/group/renderer 纯文本字符串、visible/order 类型、pointer 为合法 RFC 6901 串；
 *   未知键不拒绝（向前兼容），未知 renderer 名不在此层否决（渲染层确定性退化处理）。
 * - 错误定位三级：页级结构错误 item 为 null，条目级错误 item 为该条目的 0 基声明下标，
 *   同一条目的多项错误逐一分项列出，message 给出修复方向。
 * - evaluatePage 三态分明：found（命中，0/false/null 均为正常值并照常携带 value）、
 *   missing（路径在快照中不存在，无 value 键）、error（pointer 语法非法或条目本身不是
 *   可求值的对象，附 error 文案）——不以 0 或空串冒充，不混用。
 * - visible:false 条目照常求值输出（--json 保留），隐藏只是 TUI 渲染层行为。
 * - 内置三页（overview/notifications/actions）本身就是投影配置的内置实例，
 *   与用户自定义页面走完全相同的验证与求值管线，无特权路径；内置页只读，不落盘。
 */

import { parsePointer, evaluatePointer } from './pointer.js';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateItem(entry, index, errors) {
  if (!isRecord(entry)) {
    errors.push({ item: index, message: '条目必须是对象，含 pointer 等声明字段' });
    return;
  }
  if (!Object.hasOwn(entry, 'pointer')) {
    errors.push({ item: index, message: '缺少必填的 pointer 字段（RFC 6901 JSON Pointer 字符串）' });
  } else if (typeof entry.pointer !== 'string') {
    errors.push({ item: index, message: 'pointer 必须是字符串（RFC 6901 JSON Pointer）' });
  } else {
    const parsed = parsePointer(entry.pointer);
    if (!parsed.ok) {
      errors.push({ item: index, message: `pointer 语法非法：${parsed.error}` });
    }
  }
  if (Object.hasOwn(entry, 'label') && typeof entry.label !== 'string') {
    errors.push({ item: index, message: 'label 必须是字符串（纯文本标签）' });
  }
  if (Object.hasOwn(entry, 'renderer') && typeof entry.renderer !== 'string') {
    errors.push({ item: index, message: 'renderer 必须是字符串（按名引用已注册渲染器）' });
  }
  if (Object.hasOwn(entry, 'unit') && typeof entry.unit !== 'string') {
    errors.push({ item: index, message: 'unit 必须是字符串（仅显示声明，不改数据）' });
  }
  if (Object.hasOwn(entry, 'group') && typeof entry.group !== 'string') {
    errors.push({ item: index, message: 'group 必须是字符串（分组名）' });
  }
  if (Object.hasOwn(entry, 'precision')) {
    if (!Number.isInteger(entry.precision) || entry.precision < 0) {
      errors.push({ item: index, message: 'precision 必须是非负整数（小数位数）' });
    }
  }
  if (Object.hasOwn(entry, 'range')) {
    const range = entry.range;
    if (!Array.isArray(range) || range.length !== 2
      || !range.every((n) => typeof n === 'number' && Number.isFinite(n))
      || !(range[0] < range[1])) {
      errors.push({ item: index, message: 'range 必须是 [min, max] 两个有限数且 min < max' });
    }
  }
  if (Object.hasOwn(entry, 'visible') && typeof entry.visible !== 'boolean') {
    errors.push({ item: index, message: 'visible 必须是布尔值' });
  }
  if (Object.hasOwn(entry, 'order')) {
    if (typeof entry.order !== 'number' || !Number.isFinite(entry.order)) {
      errors.push({ item: index, message: 'order 必须是有限数值（缺省按 0 稳定排序）' });
    }
  }
  // 未知键不拒绝：向前兼容，新增声明字段不破坏旧配置。
}

/**
 * 页面配置结构性校验。
 * @param {unknown} obj 页面配置（通常来自 pages/<id>.json 或内置定义）
 * @returns {{ ok: boolean, errors: Array<{ item: number | null, message: string }> }}
 *   item 为 null 表示页级结构错误，否则为条目的 0 基声明下标。
 */
export function validatePageConfig(obj) {
  const errors = [];
  if (!isRecord(obj)) {
    errors.push({ item: null, message: '页面配置必须是对象，含 title 与 items 字段' });
    return { ok: false, errors };
  }
  if (Object.hasOwn(obj, 'title') && typeof obj.title !== 'string') {
    errors.push({ item: null, message: 'title 必须是字符串（页面显示标题）' });
  }
  if (!Object.hasOwn(obj, 'items')) {
    errors.push({ item: null, message: '缺少必填的 items 数组（投影条目列表）' });
    return { ok: false, errors };
  }
  if (!Array.isArray(obj.items)) {
    errors.push({ item: null, message: 'items 必须是数组（投影条目列表）' });
    return { ok: false, errors };
  }
  obj.items.forEach((entry, index) => validateItem(entry, index, errors));
  return { ok: errors.length === 0, errors };
}

function describeInvalidEntry(entry) {
  if (!isRecord(entry)) {
    return '条目不是对象，无法求值';
  }
  if (!Object.hasOwn(entry, 'pointer')) {
    return '条目缺少 pointer 字段，无法求值';
  }
  if (typeof entry.pointer !== 'string') {
    return 'pointer 不是字符串，无法求值';
  }
  return null;
}

/**
 * 在一份 checkpoint 快照上求值页面全部条目。
 * @param {{ items: unknown[] }} page 页面配置（内置与自定义同管线）
 * @param {unknown} checkpoint 当前选中身体的存档快照
 * @returns {{ items: Array<{ index: number, entry: unknown, status: 'found' | 'missing' | 'error', value?: unknown, error?: string }> }}
 *   按声明序返回；index 为 0 基声明下标，entry 为原条目引用（不回填、不改写）。
 */
export function evaluatePage(page, checkpoint) {
  const items = [];
  const entries = isRecord(page) && Array.isArray(page.items) ? page.items : [];
  entries.forEach((entry, index) => {
    const invalid = describeInvalidEntry(entry);
    if (invalid !== null) {
      items.push({ index, entry, status: 'error', error: invalid });
      return;
    }
    const parsed = parsePointer(entry.pointer);
    if (!parsed.ok) {
      items.push({ index, entry, status: 'error', error: `pointer 语法非法：${parsed.error}` });
      return;
    }
    const result = evaluatePointer(checkpoint, parsed.segments);
    if (result.found) {
      items.push({ index, entry, status: 'found', value: result.value });
    } else {
      items.push({ index, entry, status: 'missing' });
    }
  });
  return { items };
}

/**
 * 内置三页：投影配置的内置实例，与自定义页面同一条验证/求值/渲染管线。
 * 深冻结只读；复制为自定义页后才可编辑（copyOf 深拷贝，见 page-store）。
 * 标签为中文显示声明；求值输出一律保留存档原始 JSON 值，不在此层格式化。
 */
export const BUILTIN_PAGES = deepFreeze({
  overview: {
    title: '概览',
    items: [
      { pointer: '/active', label: '启停开关', renderer: 'badge', order: 1 },
      { pointer: '/schemaVersion', label: '存档版本', renderer: 'number', order: 2 },
      { pointer: '/wallTimeMs', label: '落盘墙钟毫秒', renderer: 'number', order: 3 },
      { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 4 },
      { pointer: '/snapshot/parts', label: '部位快照', renderer: 'tree', order: 5 },
      { pointer: '/boundSessionId', label: '绑定会话', renderer: 'raw', order: 6 },
    ],
  },
  notifications: {
    title: '通知',
    items: [
      { pointer: '/notifications', label: '在册通知', renderer: 'table', order: 1 },
    ],
  },
  actions: {
    title: '动作队列',
    items: [
      { pointer: '/activeBatch', label: '当前批次', renderer: 'raw', order: 1 },
      { pointer: '/actions', label: '动作记录', renderer: 'table', order: 2 },
      { pointer: '/pendingActionIds', label: '待结算动作', renderer: 'list', order: 3 },
    ],
  },
});

function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * 保留页面 id：内置三页加数据浏览器 browse 与 overview 的别名 status。
 * 自定义页面 id 与之冲突时拒绝加载该页并报错。
 */
export const RESERVED_PAGE_IDS = Object.freeze(['overview', 'notifications', 'actions', 'browse', 'status']);
