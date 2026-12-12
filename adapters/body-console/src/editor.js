/**
 * 交互式页面编辑草稿会话（宿主无关，编辑产物与手写 pages/<id>.json 同一文件模型）。
 *
 * createEditorSession({ store, pageId, draft, baseVersion }) → { draft, isDirty(), ops, validate, preview, save, discard }：
 * - 三个入口共用同一会话形态：新建（draft 空白页、baseVersion null）、复制/另存
 *   （store.copyOf 草稿 + 新 id、baseVersion null）、编辑现有页（store.load 的 page 与 version）。
 * - 草稿为页面 JSON 的内存深拷贝，构造即复制、ops 逐项即时校验后才写入草稿；
 *   任何 op 成功即置 dirty，磁盘绝不因 op/discard 而改动——只有 save() 落盘。
 * - ops = setTitle/setLabel/setGroup/setVisible/setRenderer/setUnit/setPrecision/setRange/
 *   moveItem/removeItem/addItem(pointer)，非法值或越界下标当场拒绝返回 { ok:false, message }；
 *   可选声明键（title 与条目 label/group/visible/renderer/unit/precision/range）传 null 清除。
 * - moveItem(fromIndex, toIndex) 零基声明序移动到目标位置：原位移动（from == to）完整
 *   保留配置与预览；实际移动只在显式排序妨碍移动方向时，让被移那一项与目标位条目
 *   同 rank（复制其 order 值，目标无 order 则删除被移项的该键），平局由声明序打破；
 *   任一端显式 order 非法时只保留声明移动，不复制、删除或隐式修复非法值；组归属不同
 *   即跳过 order 调整（组归属只能经 setGroup 变更），其余条目与其 order 原值一律不碰。
 * - validate(checkpoint?) 复用 validatePageConfig/evaluatePage：不传快照只查语法/结构
 *   （kind 'invalid'），传入则另对快照求值把「路径不存在」分列（kind 'missing'）；
 *   missing 只标注不否决，ok 仅由 invalid 决定（与 store 保存严格校验同口径）。
 * - preview(checkpoint, { registry, width }) 用传入的同一份快照对草稿跑
 *   evaluatePage → renderEvaluatedPage（hideInvisible: true），与成品同一代码路径，返回 lines 数组。
 * - save() 走 store 的写互斥复核（baseVersion 为打开或上次成功保存时的文件版本）；
 *   成功更新内部 baseVersion 与放弃回退点并重置 dirty；conflict/失败时草稿原样保留。
 * - discard() 放弃草稿回到上次成功保存（未保存过则为打开时）的内容并清零 dirty，零写入。
 *
 * session.draft 是活视图（只读约定）：经 getter 返回当前草稿对象，调用方不得直接改写，
 * 一切修改经 ops 进行。未知键（页级/条目级）原样保留在草稿内随保存往返。
 */

import { validatePageConfig, evaluatePage } from './projection.js';
import { parsePointer } from './pointer.js';
import { renderEvaluatedPage } from './page-render.js';

function deepCopyJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message) {
  return { ok: false, message };
}

function isIndex(value, length) {
  return Number.isInteger(value) && value >= 0 && value < length;
}

// 单字段即时校验复用 validatePageConfig 条目规则：合成「合法 pointer + 候选字段」的
// 最小条目送同一条校验管线，错误即该字段的结构性原因——规则单一事实来源，
// 且不被同条目其他字段的既有错误连坐（非法条目逐项修正的前提）。
function checkItemFieldValue(field, value) {
  if (value === null) {
    return null; // null = 清除可选声明键，键不存在结构上恒合法
  }
  const check = validatePageConfig({ items: [{ pointer: '/', [field]: value }] });
  return check.ok ? null : check.errors[0].message;
}

// title 是页级字段，同样经同一校验管线的页级规则复核。
function checkTitleValue(value) {
  if (value === null) {
    return null;
  }
  const check = validatePageConfig({ title: value, items: [] });
  return check.ok ? null : check.errors[0].message;
}

/**
 * 创建绑定到页面存储的编辑草稿会话。
 * @param {{ store: object, pageId: string, draft: object, baseVersion: object | null }} options
 *   draft 为页面配置（新建/复制/另存由调用方备好，编辑现有页传 store.load 的 page）；
 *   baseVersion 为打开时的文件版本，新建/复制/另存传 null（新建语义）。
 */
export function createEditorSession({ store, pageId, draft, baseVersion }) {
  if (!isRecord(store) || typeof store.save !== 'function') {
    throw new TypeError('createEditorSession: store 必须提供 save()');
  }
  if (typeof pageId !== 'string' || pageId.length === 0) {
    throw new TypeError('createEditorSession: pageId 必须是非空字符串');
  }
  if (!isRecord(draft)) {
    throw new TypeError('createEditorSession: draft 必须是对象');
  }

  let current = deepCopyJson(draft);
  let baseContent = deepCopyJson(draft);
  let version = baseVersion;
  let dirty = false;

  function touch() {
    dirty = true;
    return { ok: true };
  }

  function items() {
    return Array.isArray(current.items) ? current.items : null;
  }

  function setTitle(value) {
    const invalid = checkTitleValue(value);
    if (invalid) {
      return fail(invalid);
    }
    if (value === null) {
      delete current.title;
    } else {
      current.title = value;
    }
    return touch();
  }

  function setItemField(index, field, value) {
    const list = items();
    if (!list || !isIndex(index, list.length)) {
      return fail(`条目下标越界：${index}（共 ${list ? list.length : 0} 条）`);
    }
    if (!isRecord(list[index])) {
      return fail(`条目 ${index} 不是对象，无法编辑`);
    }
    const invalid = checkItemFieldValue(field, value);
    if (invalid) {
      return fail(invalid);
    }
    if (value === null) {
      delete list[index][field];
    } else {
      list[index][field] = Array.isArray(value) ? value.slice() : value;
    }
    return touch();
  }

  function moveItem(fromIndex, toIndex) {
    const list = items();
    if (!list) {
      return fail('草稿缺少 items 数组，无法移动');
    }
    if (!isIndex(fromIndex, list.length) || !isIndex(toIndex, list.length)) {
      return fail(`移动下标越界：${fromIndex} → ${toIndex}（共 ${list.length} 条）`);
    }
    if (fromIndex === toIndex) {
      // 原位移动完整保留配置与预览，只做 dirty 记录（成功操作依简报置 dirty）。
      return touch();
    }
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    adjustMovedOrder(list, moved, toIndex, toIndex > fromIndex);
    return touch();
  }

  // order 键缺失按 0 参与比较，与渲染层 orderOf 同口径；仅在两端均无非法显式值时参与。
  function rankOf(entry) {
    return typeof entry.order === 'number' && Number.isFinite(entry.order) ? entry.order : 0;
  }

  function hasIllegalOrder(entry) {
    return Object.hasOwn(entry, 'order')
      && (typeof entry.order !== 'number' || !Number.isFinite(entry.order));
  }

  // 实际移动只在显式排序妨碍移动方向时调整被移那一项的 order：依移动方向与移动后的
  // 紧邻项（原目标位置条目）比较，让它与目标同 rank（复制其 order 值，目标无键则删除
  // 被移项该键），平局由声明序打破。任一端显式 order 非法时只保留声明移动——不复制、
  // 删除或隐式修复非法值，两端原有值一律不碰。组归属不同即跳过：order 只影响组内相对
  // 排序，跨组移动无须调整。其余条目与其 order 原值一律不碰。
  function adjustMovedOrder(list, moved, index, forward) {
    const neighbor = forward ? list[index - 1] : list[index + 1];
    if (!isRecord(moved) || !isRecord(neighbor)) {
      return;
    }
    const movedGroup = typeof moved.group === 'string' ? moved.group : null;
    const neighborGroup = typeof neighbor.group === 'string' ? neighbor.group : null;
    if (movedGroup !== neighborGroup) {
      return;
    }
    if (hasIllegalOrder(moved) || hasIllegalOrder(neighbor)) {
      return; // 不扩散、不消错：非法 order 原样保留，由 validate() 标注、save 拦截
    }
    const mine = rankOf(moved);
    const theirs = rankOf(neighbor);
    const obstructed = forward ? mine < theirs : mine > theirs;
    if (!obstructed) {
      return;
    }
    if (Object.hasOwn(neighbor, 'order')) {
      moved.order = neighbor.order;
    } else {
      delete moved.order;
    }
  }

  function removeItem(index) {
    const list = items();
    if (!list || !isIndex(index, list.length)) {
      return fail(`条目下标越界：${index}（共 ${list ? list.length : 0} 条）`);
    }
    list.splice(index, 1);
    return touch();
  }

  function addItem(pointer) {
    const list = items();
    if (!list) {
      return fail('草稿缺少 items 数组，无法加条目');
    }
    const parsed = parsePointer(pointer);
    if (!parsed.ok) {
      return fail(`pointer 语法非法：${parsed.error}`);
    }
    list.push({ pointer });
    return touch();
  }

  const ops = {
    setTitle,
    setLabel: (index, value) => setItemField(index, 'label', value),
    setGroup: (index, value) => setItemField(index, 'group', value),
    setVisible: (index, value) => setItemField(index, 'visible', value),
    setRenderer: (index, value) => setItemField(index, 'renderer', value),
    setUnit: (index, value) => setItemField(index, 'unit', value),
    setPrecision: (index, value) => setItemField(index, 'precision', value),
    setRange: (index, value) => setItemField(index, 'range', value),
    moveItem,
    removeItem,
    addItem,
  };

  function validate(checkpoint) {
    const structural = validatePageConfig(current);
    const issues = structural.errors.map((error) => ({ item: error.item, kind: 'invalid', message: error.message }));
    if (checkpoint !== undefined) {
      for (const item of evaluatePage(current, checkpoint).items) {
        if (item.status === 'missing') {
          issues.push({ item: item.index, kind: 'missing', message: `条目 ${item.index} 路径在当前快照中不存在（未命中）` });
        }
      }
    }
    return { ok: structural.ok, issues };
  }

  function preview(checkpoint, { registry, width } = {}) {
    return renderEvaluatedPage(evaluatePage(current, checkpoint), { registry, width, hideInvisible: true }).lines;
  }

  function save() {
    const result = store.save(pageId, current, { baseVersion: version });
    if (result.ok) {
      version = result.version;
      baseContent = deepCopyJson(current);
      dirty = false;
    }
    return result;
  }

  function discard() {
    current = deepCopyJson(baseContent);
    dirty = false;
  }

  return {
    get draft() {
      return current;
    },
    isDirty: () => dirty,
    ops,
    validate,
    preview,
    save,
    discard,
  };
}
