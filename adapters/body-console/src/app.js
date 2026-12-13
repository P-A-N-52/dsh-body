/**
 * TUI 导航状态机：实例 → 身体 → 页面/浏览/编辑（宿主无关，与终端层解耦可 headless 测试）。
 *
 * startTui(deps) → { state, handleKey(key), renderFrame(), done }：
 * - deps：registry（listInstances/addInstance/removeInstance）、pageStore（T5）、
 *   navigator: { listBodies, readBodySnapshot }（缺省用 T1/T2 真实实现）、createEditorSession（T8 契约）、
 *   可选 renderers（T4 注册表，缺省自建）、columns/rows（() => number，缺省 80/24）、
 *   可选初始 instanceId/bodyId 直达目标。
 * - handleKey(key) 返回 { accepted }：退出后一律 false；退出前已消费的键 true。
 * - done 为退出 Promise，resolve 退出码：顶层 q 退出 0、Ctrl+C 干净退出 130、EOF 取消退出 130、
 *   配置错误屏退出 4。
 * - 读取全部同步进行（决策速查 1）；一次渲染绑定当次快照；刷新 = 重读档 + 重读配置。
 * - 编辑全走注入的 T8 会话内存草稿：明确 Ctrl+S 或模态选择才写盘；新建/复制（baseVersion null）
 *   的未落盘状态由本层单独记 unsavedNew（T8 会话初始一律干净）；保存失败保留草稿不退出；
 *   脏草稿遇返回/刷新/退出先出「保存改动/放弃改动/继续编辑」，默认继续编辑。
 * - EOF/断连无法再询问：取消在途编辑、零写入，以 130 兑现 done，退出帧尽力给出取消提示。
 */

import { readBodySnapshot as defaultReadBodySnapshot } from './snapshot-read.js';
import { listBodies as defaultListBodies } from './locate.js';
import { BUILTIN_PAGES, evaluatePage } from './projection.js';
import { createRendererRegistry } from './renderers.js';
import { renderEvaluatedPage } from './page-render.js';
import { stripControlSequences, truncateToWidth, padToWidth } from './text-safe.js';
import { BUILTIN_ORGAN_CATALOG, BUILTIN_FIELD_LABELS } from '../../../ui/core/catalog.js';

const CURSOR = '❯ ';
const NARROW_WIDTH = 60;
const VALID_PAGE_ID = /^[a-z0-9][a-z0-9_-]*$/;
const READ_ERROR_LABELS = {
  missing: '缺失',
  permission: '权限不足',
  corrupt: '损坏',
  'version-too-new': '版本过新',
  'too-large': '过大',
  config: '登记或映射失效',
};

function deepCopy(value) {
  return JSON.parse(JSON.stringify(value));
}

function escapePointerSegment(segment) {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function pointerFromPath(path) {
  if (path.length === 0) return '';
  return '/' + path.map(escapePointerSegment).join('/');
}

function pathKey(path) {
  return JSON.stringify(path);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function previewOfLeaf(value) {
  if (typeof value === 'string') return value.length > 40 ? `${value.slice(0, 40)}…` : value;
  const text = JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

export function startTui(deps) {
  const registry = deps.registry;
  const pageStore = deps.pageStore;
  const navigator = deps.navigator ?? {
    listBodies: defaultListBodies,
    readBodySnapshot: defaultReadBodySnapshot,
  };
  const createEditorSession = deps.createEditorSession;
  const renderers = deps.renderers ?? createRendererRegistry();
  const columns = typeof deps.columns === 'function' ? deps.columns : () => 80;
  const rows = typeof deps.rows === 'function' ? deps.rows : () => 24;
  if (!registry || !pageStore || typeof createEditorSession !== 'function') {
    throw new TypeError('startTui: deps 需要 registry、pageStore 与 createEditorSession');
  }

  // ---------- 退出 ----------
  let exitCode = null;
  let exitNotice = null;
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  function exit(code, notice) {
    if (exitCode !== null) return;
    exitCode = code;
    exitNotice = notice ?? null;
    resolveDone(code);
  }

  // ---------- 界面状态 ----------
  let screen = 'instances';
  const cursors = { instances: 0, bodies: 0, pages: 0, page: 0, browse: 0 };
  const scrollTops = new Map();
  let modal = null; // { kind, title, items: [{id,label}], cursor, defaultChoice, note?, context? }
  let input = null; // { prompt, buffer, note, onDone, onCancel? }
  let editor = null; // { session, pageId, unsavedNew, cursor, pane }
  let pageView = null; // { id, title }
  const browseState = { expanded: new Set(), query: '' };
  let pendingIntent = null;
  let initialJumpPending = typeof deps.instanceId === 'string';

  // ---------- 数据状态 ----------
  let instancesError = null;
  let instanceList = [];
  const selection = { instance: null, bodyId: null, statePath: null };
  let bodiesCache = null; // { ok, bodies: [{id,statePath,read}], error? }
  let binding = null; // readBodySnapshot 返回对象本体（兼作 snapshotToken）

  function loadInstances() {
    try {
      instanceList = registry.listInstances();
      instancesError = null;
    } catch (error) {
      instanceList = [];
      instancesError = error instanceof Error ? error.message : String(error);
    }
  }

  function readSummary(statePath) {
    return navigator.readBodySnapshot(statePath);
  }

  function loadBodies(instance) {
    const located = navigator.listBodies(instance);
    if (!located.ok) {
      bodiesCache = { ok: false, error: located.error };
      return;
    }
    bodiesCache = {
      ok: true,
      bodies: located.bodies.map((body) => ({
        id: body.id,
        statePath: body.statePath,
        read: readSummary(body.statePath),
      })),
    };
  }

  function selectBody(body) {
    // batch 复用仅限「同步直达/同一次 r 刷新」产生的当批读取（enterInstance 内与 doRefresh）；
    // 身体屏上用户按 Enter 属新一次进入，必须走 enterBody 重定位，不在此复用。
    selection.bodyId = body.id;
    selection.statePath = body.statePath;
    binding = body.read ?? navigator.readBodySnapshot(body.statePath);
    browseState.expanded = new Set();
    browseState.query = '';
    screen = 'pages';
    cursors.pages = 0;
  }

  function enterBody(bodyId) {
    // 手动进入 = 新一次进入：按当下登记实例 + 身体 id 精确重定位（与 doRefresh 同一条管线），
    // 只读取该目标最新快照一次；定位失败如实报错进 pages，按 r 可重试，绝不读旧路径或陈旧批次。
    selection.bodyId = bodyId;
    selection.statePath = null;
    browseState.expanded = new Set();
    browseState.query = '';
    screen = 'pages';
    cursors.pages = 0;
    loadInstances();
    const entry = instanceList.find((candidate) => candidate.id === selection.instance?.id) ?? null;
    if (!entry) {
      bodiesCache = null;
      binding = locateFailure(`实例「${selection.instance?.id ?? ''}」已从登记中消失（或被改名），拒绝按旧路径读档；修复登记后按 r 重试。`);
      return;
    }
    selection.instance = entry;
    const located = navigator.listBodies(entry);
    if (!located.ok) {
      bodiesCache = { ok: false, error: located.error }; // 与 doRefresh 同口径：列表呈现诚实错误行而非陈旧批次
      binding = locateFailure(`实例「${entry.id}」的身体定位失败：${located.error.message}——拒绝按旧路径读档；修复 bodies.json 或登记映射后按 r 重试。`);
      return;
    }
    const body = located.bodies.find((candidate) => candidate.id === bodyId) ?? null;
    if (!body) {
      binding = locateFailure(`身体「${bodyId}」已不在实例「${entry.id}」的 bodies.json 中（列表是旧的），拒绝按旧路径读档；按 Esc 返回后 r 刷新列表，或恢复配置后按 r 重试。`);
      return;
    }
    selection.statePath = body.statePath;
    binding = navigator.readBodySnapshot(body.statePath);
  }

  function enterInstance(instance) {
    selection.instance = instance;
    selection.bodyId = null;
    selection.statePath = null;
    binding = null;
    loadBodies(instance);
    if (!bodiesCache.ok) {
      screen = 'bodies';
      cursors.bodies = 0;
      return;
    }
    if (bodiesCache.bodies.length === 1) {
      selectBody(bodiesCache.bodies[0]);
      return;
    }
    // 初始 bodyId 直达只消费一次：重进同一实例仍应看到身体选择，不静默直达。
    const wanted = initialJumpPending && typeof deps.bodyId === 'string' && instance.id === deps.instanceId
      ? bodiesCache.bodies.find((body) => body.id === deps.bodyId)
      : null;
    initialJumpPending = false;
    if (wanted) {
      selectBody(wanted);
      return;
    }
    screen = 'bodies';
    cursors.bodies = 0;
  }

  function initialize() {
    loadInstances();
    if (instancesError !== null) {
      screen = 'config-error';
      return;
    }
    if (instanceList.length === 0) {
      startOnboarding();
      return;
    }
    const initial = typeof deps.instanceId === 'string'
      ? instanceList.find((entry) => entry.id === deps.instanceId)
      : null;
    if (initial) {
      enterInstance(initial);
      return;
    }
    if (instanceList.length === 1) {
      enterInstance(instanceList[0]);
      return;
    }
    screen = 'instances';
  }

  // ---------- 草稿保护 ----------
  function editorDirty() {
    if (!editor) return false;
    return editor.session.isDirty() || editor.unsavedNew;
  }

  function guardDirty(intent) {
    if (!editor || !editorDirty()) return true;
    pendingIntent = intent;
    setModal('unsaved', '有未保存的编辑改动', [
      { id: 'save', label: '保存改动' },
      { id: 'discard', label: '放弃改动' },
      { id: 'continue', label: '继续编辑' },
    ], 'continue');
    return false;
  }

  function executeIntent(intent) {
    if (!intent) return;
    if (intent.type === 'exit') {
      exit(intent.code);
    } else if (intent.type === 'refresh') {
      doRefresh();
    } else if (intent.type === 'pop') {
      leaveEditor();
      screen = 'pages';
    }
  }

  function leaveEditor() {
    editor = null;
  }

  // ---------- 模态与输入 ----------
  function setModal(kind, title, items, defaultChoice, context) {
    const cursor = Math.max(0, items.findIndex((item) => item.id === defaultChoice));
    modal = {
      kind,
      title,
      items,
      choices: items.map((item) => item.id),
      cursor: cursor === -1 ? 0 : cursor,
      defaultChoice,
      context: context ?? {},
    };
  }

  function openInput(prompt, prefill, onDone, note, onCancel) {
    input = {
      prompt,
      buffer: prefill ?? '',
      note: note ?? null,
      onDone,
      onCancel: onCancel ?? null,
    };
  }

  // ---------- 刷新 ----------
  function locateFailure(message) {
    // 定位失败时构造与 readBodySnapshot 同形的失败绑定：不读旧路径、不串档、不静默退到别处。
    return { ok: false, consistency: 'failed', error: { kind: 'config', message } };
  }

  function doRefresh() {
    // §三②：一次刷新对每具目标身体各读取一次。先重读注册表，再按最新登记 id
    // 与身体 id 精确重定位；定位批次内的读档直接复用为绑定，不重复读、不读旧路径。
    loadInstances();
    if (!selection.instance) return;
    const fresh = instanceList.find((entry) => entry.id === selection.instance.id) ?? null;
    if (!fresh) {
      // 登记失效即整批陈旧：旧列表与缓存快照作废，不允许任何导航路径复活旧值。
      bodiesCache = null;
      binding = locateFailure(`实例「${selection.instance.id}」已从登记中消失（或被改名），拒绝按旧路径读档；修复登记后按 r 重试。`);
      return;
    }
    selection.instance = fresh;
    loadBodies(fresh);
    if (!selection.bodyId) return;
    if (!bodiesCache.ok) {
      binding = locateFailure(`实例「${fresh.id}」的身体定位失败：${bodiesCache.error.message}——拒绝按旧路径读档；修复 bodies.json 或登记映射后按 r 重试。`);
      return;
    }
    const body = bodiesCache.bodies.find((candidate) => candidate.id === selection.bodyId) ?? null;
    if (!body) {
      binding = locateFailure(`身体「${selection.bodyId}」已从实例「${fresh.id}」的 bodies.json 中消失，拒绝按旧路径读档；恢复配置后按 r 重试。`);
      return;
    }
    selection.statePath = body.statePath;
    binding = body.read;
  }

  // ---------- 保存 ----------
  function attemptSave() {
    if (!editor) return;
    const result = editor.session.save();
    if (result.ok) {
      editor.unsavedNew = false;
      modal = null;
      if (pendingIntent) {
        const intent = pendingIntent;
        pendingIntent = null;
        executeIntent(intent);
      }
      return;
    }
    const kind = result.error?.kind ?? 'io';
    setModal('save-error', `保存失败（${kind}）：${result.error?.message ?? '未知错误'}`, [
      { id: 'save-as', label: '另存为新页面' },
      { id: 'reload', label: '重新载入（放弃草稿）' },
      { id: 'continue', label: '继续编辑' },
    ], 'continue', { error: result.error });
  }

  function saveAsNew(newId) {
    const draftCopy = deepCopy(editor.session.draft);
    const session2 = createEditorSession({
      store: pageStore,
      pageId: newId,
      draft: draftCopy,
      baseVersion: null,
    });
    const result = session2.save();
    if (result.ok) {
      editor = {
        session: session2,
        pageId: newId,
        unsavedNew: false,
        cursor: editor.cursor,
        pane: editor.pane,
      };
      modal = null;
      if (pendingIntent) {
        const intent = pendingIntent;
        pendingIntent = null;
        executeIntent(intent);
      }
      return;
    }
    // 失败：原编辑会话原样保留，仅更新错误提示。
    const kind = result.error?.kind ?? 'io';
    setModal('save-error', `另存失败（${kind}）：${result.error?.message ?? '未知错误'}`, [
      { id: 'save-as', label: '另存为新页面' },
      { id: 'reload', label: '重新载入（放弃草稿）' },
      { id: 'continue', label: '继续编辑' },
    ], 'continue', { error: result.error });
  }

  function reloadEditor() {
    const loaded = pageStore.load(editor.pageId);
    if (!loaded.ok) {
      setModal('save-error', `重新载入失败（${loaded.error.kind}）：${loaded.error.message}`, [
        { id: 'save-as', label: '另存为新页面' },
        { id: 'reload', label: '重新载入（放弃草稿）' },
        { id: 'continue', label: '继续编辑' },
      ], 'continue', { error: loaded.error });
      return;
    }
    editor.session = createEditorSession({
      store: pageStore,
      pageId: editor.pageId,
      draft: loaded.page,
      baseVersion: loaded.version,
    });
    editor.unsavedNew = false;
    editor.cursor = 0;
    modal = null;
    pendingIntent = null; // 重新载入放弃了草稿，连同当初触发保存的意图一起作废
  }

  // ---------- 编辑会话入口 ----------
  function openEditorExisting(id) {
    const loaded = pageStore.load(id);
    if (!loaded.ok) {
      setModal('error', `无法编辑页面 ${id}（${loaded.error.kind}）：${loaded.error.message}`, [
        { id: 'back', label: '返回' },
      ], 'back');
      return;
    }
    editor = {
      session: createEditorSession({
        store: pageStore,
        pageId: id,
        draft: loaded.page,
        baseVersion: loaded.version,
      }),
      pageId: id,
      unsavedNew: false,
      cursor: 0,
      pane: 'items',
    };
    screen = 'editor';
  }

  function openEditorFresh(id, draft) {
    editor = {
      session: createEditorSession({
        store: pageStore,
        pageId: id,
        draft,
        baseVersion: null,
      }),
      pageId: id,
      unsavedNew: true,
      cursor: 0,
      pane: 'items',
    };
    screen = 'editor';
  }

  function promptPageId(prefill, note, cb) {
    openInput('页面 id（小写字母/数字/-/_）', prefill, (text) => {
      const id = text.trim();
      if (!VALID_PAGE_ID.test(id)) {
        promptPageId(text, '非法 id：须以字母数字起首，仅含小写字母/数字/-/_', cb);
        return;
      }
      if (['overview', 'notifications', 'actions', 'browse', 'status'].includes(id)) {
        promptPageId(text, `「${id}」是内置保留名，请换一个`, cb);
        return;
      }
      cb(id);
    }, note);
  }

  function startNewPageFlow() {
    promptPageId('', null, (id) => {
      openEditorFresh(id, { title: '', items: [] });
    });
  }

  function startCopyFlow(sourceId) {
    const draft = pageStore.copyOf(sourceId);
    if (!draft) {
      setModal('error', `无法复制页面 ${sourceId}`, [{ id: 'back', label: '返回' }], 'back');
      return;
    }
    promptPageId('', null, (id) => {
      openEditorFresh(id, draft);
    });
  }

  // ---------- 引导 ----------
  function startOnboarding() {
    screen = 'onboarding';
    promptOnboardingPath('', null);
  }

  function promptOnboardingPath(prefill, note) {
    openInput('首次使用：输入实例根存档（body-state.json）的本机绝对路径', prefill, (text) => {
      const statePath = text.trim();
      if (!statePath.startsWith('/')) {
        promptOnboardingPath(text, '必须是本机绝对路径（以 / 起首）');
        return;
      }
      const segments = statePath.split('/').filter(Boolean);
      const parentBase = segments.length >= 2 ? segments[segments.length - 2] : 'default';
      const id = parentBase.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '') || 'default';
      try {
        registry.addInstance({ id, statePath });
      } catch (error) {
        promptOnboardingPath(text, `登记失败：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      input = null;
      loadInstances();
      const entry = instanceList.find((item) => item.id === id) ?? instanceList[0];
      enterInstance(entry);
    }, note, () => {
      input = null; // onboarding 的 esc：退出输入但停留在引导屏
    });
  }

  // ---------- EOF / Ctrl+C ----------
  function doCtrlC() {
    if (editor && editorDirty()) {
      input = null;
      guardDirty({ type: 'exit', code: 130 });
      return;
    }
    exit(130);
  }

  function doEof() {
    exit(130, '输入已断开（EOF）：在途编辑已取消，未写入任何内容。');
  }

  // ---------- 行模型：实例屏 ----------
  function instanceRows() {
    return instanceList.map((entry) => {
      const located = navigator.listBodies(entry);
      const count = located.ok ? `${located.bodies.length} 具身体` : `定位失败：${located.error.kind}`;
      return { id: entry.id, label: `${entry.id}　${count}`, entry };
    });
  }

  // ---------- 行模型：身体屏 ----------
  function bodyRows() {
    if (!bodiesCache || !bodiesCache.ok) {
      return [{
        id: '<error>',
        label: `定位失败：${bodiesCache?.error?.message ?? '未知错误'}`,
        disabled: true,
      }];
    }
    if (bodiesCache.bodies.length === 0) {
      // 合法 bodies.json 下不可达（空表即 invalid-config），防御性指引：远程/未来形态可能出现
      // 有登记实例但零身体的状态——明确指引而非一屏死清单。
      return [{
        id: '<empty>',
        label: '该实例没有任何身体：检查实例的 bodies.json 或登记根路径后按 r 刷新，Esc/q 返回实例列表',
        disabled: true,
      }];
    }
    return bodiesCache.bodies.map((body) => {
      const read = body.read;
      let summary;
      if (!read.ok) {
        summary = `存档${READ_ERROR_LABELS[read.error.kind] ?? read.error.kind}`;
      } else {
        const checkpoint = read.checkpoint;
        const partsCount = isRecord(checkpoint.snapshot?.parts) ? Object.keys(checkpoint.snapshot.parts).length : 0;
        const active = checkpoint.active === true ? '启停:开' : '启停:停';
        const sim = checkpoint.snapshot?.simulatedSeconds ?? 0;
        const mtime = typeof read.mtimeMs === 'number'
          ? new Date(read.mtimeMs).toISOString().slice(5, 16).replace('T', ' ')
          : '未知';
        summary = `${active}　仿真 ${sim}s　存档 ${mtime}　${partsCount} 部位　v${checkpoint.schemaVersion}`;
      }
      return { id: body.id, label: `${body.id}　${summary}`, body };
    });
  }

  // ---------- 行模型：页面屏 ----------
  function pageRows() {
    const rowsOut = [];
    for (const [id, page] of Object.entries(BUILTIN_PAGES)) {
      rowsOut.push({ id: `builtin:${id}`, kind: 'builtin', pageId: id, label: `${page.title}（内置）`, page });
    }
    for (const id of pageStore.listIds()) {
      const loaded = pageStore.load(id);
      if (loaded.ok) {
        const title = typeof loaded.page.title === 'string' && loaded.page.title !== '' ? loaded.page.title : id;
        const itemErrors = Array.isArray(loaded.itemErrors) ? loaded.itemErrors : [];
        rowsOut.push({
          id: `custom:${id}`, kind: 'custom', pageId: id,
          label: itemErrors.length > 0 ? `${title} ⚠${itemErrors.length}` : title,
          page: loaded.page, itemErrors,
        });
      } else {
        rowsOut.push({
          id: `custom:${id}`, kind: 'broken', pageId: id,
          label: `${id}（${loaded.error.kind === 'reserved' ? '保留名冲突' : '配置错误'}）`,
          error: loaded.error,
        });
      }
    }
    rowsOut.push({ id: '<browse>', kind: 'browse-entry', label: '数据浏览器' });
    rowsOut.push({ id: '<back>', kind: 'back-instances', label: '切回实例' });
    return rowsOut;
  }

  // ---------- 行模型：浏览树 ----------
  function browseLabel(key, path) {
    if (path.length === 3 && path[0] === 'snapshot' && path[1] === 'parts') {
      const organ = BUILTIN_ORGAN_CATALOG[key];
      return organ ? `${key} · ${organ.label}` : key;
    }
    if (path.length >= 4 && path[0] === 'snapshot' && path[1] === 'parts') {
      const fieldLabel = BUILTIN_FIELD_LABELS[key];
      return fieldLabel ? `${key} · ${fieldLabel}` : key;
    }
    return key;
  }

  function browseRowsAll() {
    if (!binding || !binding.ok) return [];
    const root = binding.checkpoint;
    const rowsOut = [];
    const query = (input && screen === 'browse' ? input.buffer : browseState.query).trim().toLowerCase();

    function textMatches(key, value, path) {
      if (query === '') return true;
      if (key.toLowerCase().includes(query)) return true;
      const label = browseLabel(key, path);
      if (label.toLowerCase().includes(query)) return true;
      if (typeof value === 'string' && value.toLowerCase().includes(query)) return true;
      if ((typeof value === 'number' || typeof value === 'boolean') && String(value).includes(query)) return true;
      return false;
    }

    function subtreeMatches(value, path) {
      if (!isRecord(value) && !Array.isArray(value)) return false;
      for (const [childKey, child] of Object.entries(value)) {
        if (textMatches(childKey, child, [...path, childKey])) return true;
        if (subtreeMatches(child, [...path, childKey])) return true;
      }
      return false;
    }

    function visit(value, path, depth) {
      const key = path.length === 0 ? '' : path[path.length - 1];
      const container = isRecord(value) || Array.isArray(value);
      if (path.length > 0) {
        const expanded = browseState.expanded.has(pathKey(path));
        const filtering = query !== '';
        const label = browseLabel(key, path);
        let text = label;
        if (container) {
          const count = Array.isArray(value) ? value.length : Object.keys(value).length;
          const open = filtering || expanded;
          text = `${open ? '▾' : '▸'} ${label}（${count} 项）`;
        } else {
          text = `${label}: ${previewOfLeaf(value)}`;
        }
        rowsOut.push({ path, depth, text: `${'　'.repeat(Math.max(0, depth - 1))}${text}`, container, value, key });
      }
      if (!container) return;
      // 根节点常开；其余容器过滤期间自动展开、否则按 expanded 集合。
      const open = path.length === 0 || query !== '' || browseState.expanded.has(pathKey(path));
      if (!open) return;
      // 父容器自身命中查询（键名/标签）时子级照常显示，供逐层浏览与收藏嵌套键；
      // 仅按子代命中过滤时未命中的旁支隐藏。
      const parentSelfMatch = path.length > 0 && textMatches(key, value, path);
      for (const [childKey, child] of Object.entries(value)) {
        const childPath = [...path, childKey];
        if (query !== '' && path.length > 0 && !parentSelfMatch
          && !textMatches(childKey, child, childPath) && !subtreeMatches(child, childPath)) {
          continue;
        }
        visit(child, childPath, depth + 1);
      }
    }

    visit(root, [], 0);
    return rowsOut;
  }

  // ---------- 渲染骨架 ----------
  function headerLines() {
    const lines = [];
    if (selection.instance && selection.bodyId) {
      lines.push(`${selection.instance.id} / ${selection.bodyId} / ${selection.statePath}　[dsh body · 只读快照]`);
    } else if (selection.instance) {
      lines.push(`${selection.instance.id}　[dsh body · 只读快照]`);
    } else {
      lines.push('dsh body · 只读快照');
    }
    if (binding) {
      if (binding.ok) {
        const consistency = binding.consistency === 'verified' ? '一致' : binding.consistency === 'unknown' ? '一致性未知' : '失败';
        lines.push(`快照一致性：${consistency}${binding.consistency === 'unknown' ? '（读取期间文件在变动）' : ''}`);
      } else {
        lines.push(`存档读取失败（${READ_ERROR_LABELS[binding.error.kind] ?? binding.error.kind}）：${binding.error.message}`);
      }
    }
    return lines;
  }

  function windowLines(allLines, cursorIndex, key, height) {
    const total = Math.max(4, height);
    let top = scrollTops.get(key) ?? 0;
    if (cursorIndex !== null && cursorIndex !== undefined) {
      if (cursorIndex < top) top = cursorIndex;
      if (cursorIndex >= top + total) top = cursorIndex - total + 1;
    }
    top = Math.max(0, Math.min(top, Math.max(0, allLines.length - total)));
    scrollTops.set(key, top);
    return allLines.slice(top, top + total);
  }

  function markRows(rowModels, cursorIndex, showCursor) {
    return rowModels.map((row, index) => {
      const marker = showCursor && index === cursorIndex ? CURSOR : '  ';
      return `${marker}${row.text ?? row.label}`;
    });
  }

  function bindingErrorLines() {
    if (!binding) return ['尚未选择身体。'];
    if (binding.ok) return null;
    return [
      `无法读取存档（${READ_ERROR_LABELS[binding.error.kind] ?? binding.error.kind}）：${binding.error.message}`,
      '修复存档或登记路径后按 r 刷新。',
    ];
  }

  function renderPagesScreen(width) {
    const rowsOut = pageRows();
    const cursorIndex = Math.min(cursors.pages, rowsOut.length - 1);
    const lines = markRows(rowsOut.map((row) => ({ text: row.label })), cursorIndex, !modal && !input);
    // 高亮页预览（内置/自定义且快照可用）
    const current = rowsOut[cursorIndex];
    lines.push('─'.repeat(Math.min(20, width)));
    if (current && (current.kind === 'builtin' || current.kind === 'custom') && binding?.ok) {
      const evaluated = evaluatePage(current.page, binding.checkpoint);
      const rendered = renderEvaluatedPage(evaluated, { registry: renderers, width, hideInvisible: true });
      lines.push(...rendered.lines.slice(0, 12));
      if (rendered.lines.length > 12) lines.push(`… 共 ${rendered.lines.length} 行，回车查看全页`);
      for (const itemError of (current.itemErrors ?? []).slice(0, 3)) {
        lines.push(`⚠ ${current.pageId} 条目 ${itemError.item}：${itemError.message}`);
      }
    } else if (current && current.kind === 'broken') {
      lines.push(`页面配置错误：${current.error.message}`);
    } else if (!binding?.ok) {
      lines.push(...(bindingErrorLines() ?? []));
    } else {
      lines.push('回车进入，* 在浏览器中收藏字段，n 新建页面');
    }
    return { lines, rowModels: rowsOut, cursorIndex };
  }

  function renderPageView(width) {
    const rowsOut = [];
    if (!binding?.ok) {
      rowsOut.push(...(bindingErrorLines() ?? []));
      return { lines: rowsOut, cursorIndex: null };
    }
    let page = null;
    let itemErrors = [];
    if (pageView?.builtin) {
      page = BUILTIN_PAGES[pageView.id];
    } else if (pageView) {
      // 自定义页每次渲染重读配置（r 刷新生效，外部手写改动即见）。
      const loaded = pageStore.load(pageView.id);
      if (!loaded.ok) {
        rowsOut.push(`页面配置错误（${loaded.error.kind}）：${loaded.error.message}`);
        return { lines: rowsOut, cursorIndex: null };
      }
      page = loaded.page;
      itemErrors = Array.isArray(loaded.itemErrors) ? loaded.itemErrors : [];
    }
    if (!page) {
      rowsOut.push('页面不可用。');
      return { lines: rowsOut, cursorIndex: null };
    }
    const evaluated = evaluatePage(page, binding.checkpoint);
    const rendered = renderEvaluatedPage(evaluated, { registry: renderers, width, hideInvisible: true });
    rowsOut.push(`—— ${typeof page.title === 'string' && page.title !== '' ? page.title : pageView.id} ——`);
    rowsOut.push(...rendered.lines);
    for (const error of rendered.errors) {
      rowsOut.push(`（条目 ${error.item} 渲染降级：${error.message}）`);
    }
    for (const itemError of itemErrors) {
      rowsOut.push(`⚠ ${pageView.id} 条目 ${itemError.item}：${itemError.message}`);
    }
    return { lines: rowsOut, cursorIndex: cursors.page };
  }

  function renderEditor(width, bodyHeight) {
    const session = editor.session;
    const items = session.draft.items ?? [];
    const rowModels = [{ text: `标题：${session.draft.title ?? ''}（${editor.pageId}${editor.unsavedNew ? ' · 未落盘' : ''}）` }];
    items.forEach((item, index) => {
      const label = isRecord(item) ? (item.label || item.pointer || `条目 ${index}`) : `条目 ${index}（非法）`;
      const hidden = isRecord(item) && item.visible === false ? '（隐藏）' : '';
      const renderer = isRecord(item) && typeof item.renderer === 'string' ? `〈${item.renderer}〉` : '';
      rowModels.push({ text: `${index + 1}. ${label}${renderer}${hidden}` });
    });
    const cursorIndex = Math.min(editor.cursor, rowModels.length - 1);
    const narrow = width < NARROW_WIDTH;
    const statusLine = `编辑草稿${editorDirty() ? '（未保存）' : '（已保存）'}　Ctrl+S 保存　Esc 返回`;
    const markerShown = !modal && !input && (narrow ? editor.pane !== 'preview' : true);
    const itemLines = ['—— 条目 ——', ...markRows(rowModels, cursorIndex, markerShown)];
    const previewLines = ['—— 预览 ——'];
    if (binding?.ok) {
      try {
        previewLines.push(...session.preview(binding.checkpoint, { registry: renderers, width: narrow ? width : Math.floor(width / 2) - 2 }));
      } catch (error) {
        previewLines.push(`预览失败：${error instanceof Error ? error.message : String(error)}`);
      }
      const validation = session.validate(binding.checkpoint);
      for (const issue of validation.issues.slice(0, 5)) {
        previewLines.push(`⚠ 条目 ${issue.item}（${issue.kind}）：${issue.message}`);
      }
    } else {
      previewLines.push(...(bindingErrorLines() ?? []));
    }

    const lines = [statusLine];
    const paneHeight = Math.max(3, bodyHeight - 1);
    if (narrow) {
      if (editor.pane === 'preview') {
        lines.push(...windowLines(previewLines, null, 'editor-preview', paneHeight));
      } else {
        lines.push(...windowLines(itemLines, cursorIndex + 1, 'editor-items', paneHeight));
      }
    } else {
      const leftWidth = Math.floor(width / 2);
      const leftWindow = windowLines(itemLines, cursorIndex + 1, 'editor-items', paneHeight);
      const rightWindow = windowLines(previewLines, null, 'editor-preview', paneHeight);
      const height = Math.max(leftWindow.length, rightWindow.length);
      for (let i = 0; i < height; i += 1) {
        const left = padToWidth(leftWindow[i] ?? '', leftWidth);
        const right = rightWindow[i] ?? '';
        lines.push(`${left}│ ${right}`);
      }
    }
    return { lines, rowModels, cursorIndex };
  }

  // ---------- 帧组装 ----------
  function renderFrameRaw() {
    const width = Math.max(20, columns());
    const height = rows();
    const lines = [];
    lines.push(...headerLines());
    let bodyLines = [];
    if (screen === 'config-error') {
      bodyLines = [
        `实例注册表错误：${instancesError ?? '未知错误'}`,
        '修复 ~/.config/dsh-body-cli/instances.json 后按 r 重试，或按 q 退出。',
      ];
    } else if (screen === 'onboarding') {
      bodyLines = [
        '尚未登记任何实例。登记是手工显式的：也可以退出后用 dsh body add 登记。',
        '实例 id 将取存档所在目录名；高级选项（--host-cwd/--map）请用 add 命令。',
      ];
    } else if (screen === 'instances') {
      const rowsOut = instanceRows();
      cursors.instances = Math.min(cursors.instances, Math.max(0, rowsOut.length - 1));
      bodyLines = ['实例（回车进入，q 退出）', ...markRows(rowsOut, cursors.instances, !modal && !input)];
    } else if (screen === 'bodies') {
      const rowsOut = bodyRows();
      cursors.bodies = Math.min(cursors.bodies, Math.max(0, rowsOut.length - 1));
      bodyLines = [`${selection.instance?.id ?? ''} 的身体（回车选择，Esc 返回）`, ...markRows(rowsOut, cursors.bodies, !modal && !input)];
    } else if (screen === 'pages') {
      const rendered = renderPagesScreen(width);
      cursors.pages = rendered.cursorIndex;
      // pages 的列表行与 cursorIndex 在窗口切片内一一对应（标题行在切片外、不占索引），
      // 无编辑器「—— 条目 ——」行内标题那种 +1 偏移——多算一行会让反向回滚时选中行落到窗口上一行。
      bodyLines = ['页面（回车打开，e 编辑，n 新建，r 刷新）', ...windowLines(rendered.lines, rendered.cursorIndex, 'pages', height - 6)];
    } else if (screen === 'page') {
      const rendered = renderPageView(width);
      // 页面视图无可见光标：cursors.page 即窗口滚动偏移，渲染期夹紧到可滚动范围并直接按
      // 偏移切片（不走光标可见模型），深度滚动后的反向第一次按键立即移动窗口。
      const total = Math.max(4, height - 4);
      const maxScroll = Math.max(0, rendered.lines.length - total);
      cursors.page = Math.max(0, Math.min(cursors.page, maxScroll));
      bodyLines = rendered.lines.slice(cursors.page, cursors.page + total);
      bodyLines.push('↑↓ 滚动　e 编辑　Esc/q 返回');
    } else if (screen === 'browse') {
      const rowsOut = browseRowsAll();
      cursors.browse = Math.min(cursors.browse, Math.max(0, rowsOut.length - 1));
      const marked = markRows(rowsOut, cursors.browse, !modal && !input);
      bodyLines = [`数据浏览器${browseState.query !== '' || (input && screen === 'browse') ? `（过滤：${input && screen === 'browse' ? input.buffer : browseState.query}）` : ''}`, ...windowLines(marked, cursors.browse, 'browse', height - 6)];
      bodyLines.push('回车展开/收起　/ 搜索　* 收藏　Esc 返回');
    } else if (screen === 'editor') {
      if (!editor) {
        bodyLines = ['（无编辑会话）'];
      } else {
        const rendered = renderEditor(width, height - lines.length - 1);
        bodyLines = rendered.lines;
      }
    }
    lines.push(...bodyLines);

    // 输入模式覆盖行
    if (input) {
      lines.push('─'.repeat(Math.min(20, width)));
      lines.push(input.prompt);
      lines.push(`> ${input.buffer}▏`);
      if (input.note) lines.push(`⚠ ${input.note}`);
    }
    // 模态覆盖行
    if (modal) {
      lines.push('─'.repeat(Math.min(20, width)));
      lines.push(`—— ${modal.title} ——`);
      modal.items.forEach((item, index) => {
        const marker = index === modal.cursor ? CURSOR : '  ';
        const defaultMark = item.id === modal.defaultChoice ? '（默认）' : '';
        lines.push(`${marker}${item.label}${defaultMark}`);
      });
    }
    return lines.map((line) => truncateToWidth(stripControlSequences(line), width));
  }

  // ---------- 按键分发 ----------
  function modalKey(key) {
    if (key.key === 'up') {
      modal.cursor = (modal.cursor - 1 + modal.items.length) % modal.items.length;
      return;
    }
    if (key.key === 'down') {
      modal.cursor = (modal.cursor + 1) % modal.items.length;
      return;
    }
    if (key.key === 'escape') {
      if (modal.kind === 'unsaved' || modal.kind === 'save-error') {
        // 这两类模态没有「取消」语义：Esc 安全地继续编辑，并撤销待执行意图。
        modal = null;
        pendingIntent = null;
        return;
      }
      // picker 类模态（error/aspect/pick-*）：Esc 纯取消，零副作用，只有 Enter 明确选择才触发动作。
      modal = null;
      return;
    }
    if (key.key === 'enter') {
      modalKeyActivate(modal.items[modal.cursor]);
    }
  }

  function modalKeyActivate(item) {
    if (!item) return;
    if (modal.kind === 'error') {
      modal = null;
      return;
    }
    if (modal.kind === 'unsaved') {
      if (item.id === 'save') {
        modal = null;
        attemptSave();
      } else if (item.id === 'discard') {
        modal = null;
        editor?.session.discard();
        const intent = pendingIntent;
        pendingIntent = null;
        if (intent?.type === 'refresh') {
          // 放弃的是本轮改动而非会话本身：刷新重绑快照，用户继续编辑干净的基准草稿。
          doRefresh();
        } else {
          leaveEditor();
          executeIntent(intent ?? { type: 'pop' });
        }
      } else {
        modal = null;
        pendingIntent = null;
      }
      return;
    }
    if (modal.kind === 'save-error') {
      if (item.id === 'save-as') {
        modal = null;
        promptPageId('', null, (newId) => saveAsNew(newId));
      } else if (item.id === 'reload') {
        reloadEditor();
      } else {
        modal = null;
        pendingIntent = null;
      }
      return;
    }
    if (modal.kind === 'pick-page') {
      const pointer = modal.context.pointer;
      if (item.id === 'existing') {
        const customs = pageStore.listIds().filter((id) => pageStore.load(id).ok);
        if (customs.length === 0) {
          modal.title = '没有可收藏的自定义页面（内置页只读）——选新建或先复制';
          return;
        }
        setModal('pick-existing-page', '收藏进哪个页面？', customs.map((id) => {
          const loaded = pageStore.load(id);
          const title = typeof loaded.page.title === 'string' && loaded.page.title !== '' ? loaded.page.title : id;
          return { id, label: `${title}（${id}）` };
        }), customs[0], { pointer });
        return;
      }
      // new：先定 id，再把收藏写进新页草稿
      const captured = pointer;
      modal = null;
      promptPageId('', null, (id) => {
        openEditorFresh(id, { title: '', items: [] });
        editor.session.ops.addItem(captured);
      });
      return;
    }
    if (modal.kind === 'pick-existing-page') {
      const pointer = modal.context.pointer;
      modal = null;
      openEditorExisting(item.id);
      if (editor) {
        editor.session.ops.addItem(pointer);
      }
      return;
    }
    if (modal.kind === 'aspect') {
      activateAspect(item);
      return;
    }
    if (modal.kind === 'pick-renderer') {
      const index = modal.context.itemIndex;
      modal = null;
      editor?.session.ops.setRenderer(index, item.id === '<default>' ? null : item.id);
    }
  }

  function inputKey(key) {
    if (key.key === 'enter') {
      const done0 = input.onDone;
      const buffer = input.buffer;
      input = null;
      done0(buffer);
      return;
    }
    if (key.key === 'escape') {
      const cancel = input.onCancel;
      input = null;
      // 取消输入即放弃该流程（如保存冲突后的另存），待执行意图一并撤销。
      pendingIntent = null;
      if (cancel) cancel();
      return;
    }
    if (key.key === 'backspace') {
      input.buffer = [...input.buffer].slice(0, -1).join('');
      return;
    }
    if (key.key === 'delete') {
      return; // 行内编辑只有末尾追加/删除
    }
    if (key.key === 'char') {
      input.buffer += key.char;
      return;
    }
    // 方向键等其余键在文本输入中不生效（全局快捷键挂起，仅 Esc/Ctrl 类保留）。
  }

  // ---------- 编辑器按键 ----------
  function activateAspect(item) {
    const index = modal.context.itemIndex;
    const session = editor.session;
    modal = null;
    const current = session.draft.items[index];
    if (!isRecord(current)) return;
    const reopen = (prompt, prefill, parse) => {
      const ask = (buffer, note) => {
        openInput(prompt, buffer, (text) => {
          const parsed = parse(text);
          if (parsed.ok === false) {
            ask(text, parsed.message);
            return;
          }
          applyAspectValue(index, parsed.key, parsed.value);
        }, note);
      };
      ask(prefill, null);
    };
    if (item.id === 'label' || item.id === 'group' || item.id === 'unit') {
      const keyName = { label: 'label', group: 'group', unit: 'unit' }[item.id];
      reopen(`编辑${item.label}（留空清除）`, String(current[keyName] ?? ''), (text) => ({
        key: keyName,
        value: text === '' ? null : text,
      }));
      return;
    }
    if (item.id === 'precision') {
      reopen('编辑精度（非负整数，留空清除）', current.precision === undefined ? '' : String(current.precision), (text) => {
        if (text === '') return { key: 'precision', value: null };
        if (!/^[0-9]+$/.test(text)) return { ok: false, message: 'precision 必须是非负整数' };
        return { key: 'precision', value: Number(text) };
      });
      return;
    }
    if (item.id === 'range') {
      reopen('编辑范围（两个数 min max 且 min<max，留空清除）', Array.isArray(current.range) ? current.range.join(' ') : '', (text) => {
        if (text === '') return { key: 'range', value: null };
        const parts = text.split(/[\s,]+/).filter(Boolean).map(Number);
        if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n)) || !(parts[0] < parts[1])) {
          return { ok: false, message: 'range 必须是 [min, max] 两个有限数且 min < max' };
        }
        return { key: 'range', value: [parts[0], parts[1]] };
      });
      return;
    }
    if (item.id === 'renderer') {
      const names = ['<default>', ...Object.keys(renderers)];
      setModal('pick-renderer', '选择渲染器（默认按 raw 直显）', names.map((name) => ({
        id: name,
        label: name === '<default>' ? 'raw（默认）' : name,
      })), '<default>', { itemIndex: index });
      return;
    }
    if (item.id === 'visible') {
      session.ops.setVisible(index, current.visible === false);
      return;
    }
    if (item.id === 'move-up') {
      if (index > 0) {
        session.ops.moveItem(index, index - 1);
        editor.cursor = index; // 标题行偏移 1
      }
      return;
    }
    if (item.id === 'move-down') {
      if (index < session.draft.items.length - 1) {
        session.ops.moveItem(index, index + 1);
        editor.cursor = index + 2;
      }
      return;
    }
    if (item.id === 'remove') {
      session.ops.removeItem(index);
      editor.cursor = Math.min(editor.cursor, session.draft.items.length);
    }
  }

  function applyAspectValue(index, key, value) {
    if (!editor) return;
    const ops = editor.session.ops;
    if (key === 'label') ops.setLabel(index, value);
    else if (key === 'group') ops.setGroup(index, value);
    else if (key === 'unit') ops.setUnit(index, value);
    else if (key === 'precision') ops.setPrecision(index, value);
    else if (key === 'range') ops.setRange(index, value);
  }

  function editorKey(key) {
    const session = editor.session;
    const rowCount = 1 + (session.draft.items?.length ?? 0);
    if (key.key === 'up') {
      editor.cursor = (editor.cursor - 1 + rowCount) % rowCount;
      return;
    }
    if (key.key === 'down') {
      editor.cursor = (editor.cursor + 1) % rowCount;
      return;
    }
    if (key.key === 'tab') {
      if (columns() < NARROW_WIDTH) {
        editor.pane = editor.pane === 'items' ? 'preview' : 'items';
      }
      return;
    }
    if (key.key === 'enter') {
      if (editor.cursor === 0) {
        openInput('编辑标题', session.draft.title ?? '', (text) => {
          editor.session.ops.setTitle(text);
        });
        return;
      }
      const index = editor.cursor - 1;
      if (!isRecord(session.draft.items[index])) return;
      setModal('aspect', `条目 ${index + 1}：${session.draft.items[index].pointer ?? ''}`, [
        { id: 'label', label: '编辑标签' },
        { id: 'group', label: '编辑分组（跨组归属）' },
        { id: 'unit', label: '编辑单位' },
        { id: 'precision', label: '编辑精度' },
        { id: 'range', label: '编辑范围' },
        { id: 'renderer', label: '选择渲染器' },
        { id: 'visible', label: '切换显隐' },
        { id: 'move-up', label: '上移位置（声明序，保留分组）' },
        { id: 'move-down', label: '下移位置（声明序，保留分组）' },
        { id: 'remove', label: '移除条目' },
      ], 'label', { itemIndex: index });
      return;
    }
    if (key.key !== 'char') return;
    const ch = key.char;
    if (ch === 't') {
      openInput('编辑标题', session.draft.title ?? '', (text) => {
        editor.session.ops.setTitle(text);
      });
      return;
    }
    if (editor.cursor === 0) return; // 其余条目操作需要选中条目行
    const index = editor.cursor - 1;
    if (!isRecord(session.draft.items[index])) return;
    if (ch === 'v') {
      session.ops.setVisible(index, session.draft.items[index].visible === false);
    } else if (ch === 'x') {
      session.ops.removeItem(index);
      editor.cursor = Math.min(editor.cursor, session.draft.items.length);
    } else if (ch === 'J') {
      if (index < session.draft.items.length - 1) {
        session.ops.moveItem(index, index + 1);
        editor.cursor = index + 2;
      }
    } else if (ch === 'K') {
      if (index > 0) {
        session.ops.moveItem(index, index - 1);
        editor.cursor = index;
      }
    }
  }

  // ---------- 浏览按键 ----------
  function browseKey(key) {
    const rowsOut = browseRowsAll();
    const rowCount = rowsOut.length;
    if (key.key === 'up' || key.key === 'down') {
      if (rowCount === 0) return;
      cursors.browse = key.key === 'up'
        ? (cursors.browse - 1 + rowCount) % rowCount
        : (cursors.browse + 1) % rowCount;
      return;
    }
    if (key.key === 'enter' || key.key === 'right') {
      const row = rowsOut[cursors.browse];
      if (row?.container) {
        const id = pathKey(row.path);
        if (browseState.expanded.has(id)) browseState.expanded.delete(id);
        else browseState.expanded.add(id);
      }
      return;
    }
    if (key.key === 'left') {
      const row = rowsOut[cursors.browse];
      if (row?.container && browseState.expanded.has(pathKey(row.path))) {
        browseState.expanded.delete(pathKey(row.path));
      } else if (row && row.path.length > 1) {
        const parentPath = row.path.slice(0, -1);
        const parentIndex = rowsOut.findIndex((candidate) => pathKey(candidate.path) === pathKey(parentPath));
        if (parentIndex >= 0) cursors.browse = parentIndex;
      }
      return;
    }
    if (key.key === 'escape') {
      if (browseState.query !== '') {
        browseState.query = '';
        return;
      }
      screen = 'pages';
      return;
    }
    if (key.key !== 'char') return;
    if (key.char === '/') {
      openInput('搜索部位/字段/动作记录', browseState.query, (text) => {
        browseState.query = text.trim();
        cursors.browse = 0;
      });
      return;
    }
    if (key.char === '*') {
      const row = rowsOut[cursors.browse];
      if (!row || row.path.length === 0) return;
      setModal('pick-page', `收藏 ${pointerFromPath(row.path)} 到……`, [
        { id: 'existing', label: '收藏进已有页面' },
        { id: 'new', label: '收藏进新建页面' },
      ], 'existing', { pointer: pointerFromPath(row.path) });
      return;
    }
    if (key.char === 'q') {
      screen = 'pages';
    }
  }

  // ---------- 页面屏按键 ----------
  function pagesKey(key) {
    const rowsOut = pageRows();
    if (key.key === 'up' || key.key === 'down') {
      cursors.pages = key.key === 'up'
        ? (cursors.pages - 1 + rowsOut.length) % rowsOut.length
        : (cursors.pages + 1) % rowsOut.length;
      return;
    }
    const current = rowsOut[cursors.pages];
    if (key.key === 'enter') {
      if (!current) return;
      if (current.kind === 'browse-entry') {
        screen = 'browse';
        cursors.browse = 0;
        return;
      }
      if (current.kind === 'back-instances') {
        goBackToInstances();
        return;
      }
      if (current.kind === 'builtin' || current.kind === 'custom') {
        pageView = { id: current.pageId, builtin: current.kind === 'builtin' };
        cursors.page = 0;
        screen = 'page';
      }
      return;
    }
    if (key.key !== 'char') return;
    if (key.char === 'e') {
      if (!current) return;
      if (current.kind === 'builtin') {
        startCopyFlow(current.pageId);
      } else if (current.kind === 'custom') {
        openEditorExisting(current.pageId);
      } else if (current.kind === 'broken') {
        setModal('error', `页面 ${current.pageId} 配置错误（${current.error.kind}）：${current.error.message}——请修复配置文件或手工删除后重试`, [
          { id: 'back', label: '返回' },
        ], 'back');
      }
      return;
    }
    if (key.char === 'c') {
      if (current && (current.kind === 'builtin' || current.kind === 'custom')) {
        startCopyFlow(current.pageId);
      }
      return;
    }
    if (key.char === 'n') {
      startNewPageFlow();
      return;
    }
    if (key.char === 'q') {
      popFromPages();
    }
  }

  function clearBodyBinding() {
    selection.bodyId = null;
    selection.statePath = null;
    binding = null; // 切换即弃：离开身体上下文后旧快照不再参与渲染
    browseState.expanded = new Set();
    browseState.query = '';
  }

  function goBackToInstances() {
    clearBodyBinding();
    if (instanceList.length > 1) {
      screen = 'instances';
    } else {
      exit(0);
    }
  }

  function popFromPages() {
    if (bodiesCache?.ok && bodiesCache.bodies.length > 1) {
      clearBodyBinding();
      screen = 'bodies';
      return;
    }
    goBackToInstances();
  }

  // ---------- 主分发 ----------
  function handleKey(key) {
    if (exitCode !== null) return { accepted: false };
    if (!key || typeof key.key !== 'string') return { accepted: true };
    if (key.key === 'eof') {
      doEof();
      return { accepted: true };
    }
    if (key.key === 'ctrl-c') {
      doCtrlC();
      return { accepted: true };
    }
    if (modal) {
      modalKey(key);
      return { accepted: true };
    }
    if (input) {
      inputKey(key);
      return { accepted: true };
    }
    if (key.key === 'ctrl-s') {
      if (screen === 'editor' && editor) attemptSave();
      return { accepted: true };
    }
    if (key.key === 'char' && key.char === 'r' && screen !== 'editor') {
      if (screen === 'config-error') {
        initialize();
      } else {
        doRefresh();
      }
      return { accepted: true };
    }
    if (screen === 'editor' && key.key === 'char' && key.char === 'r') {
      if (guardDirty({ type: 'refresh' })) doRefresh();
      return { accepted: true };
    }
    if (key.key === 'escape') {
      handleEscape();
      return { accepted: true };
    }
    if (key.key === 'char' && key.char === 'q' && screen === 'instances') {
      exit(0);
      return { accepted: true };
    }
    if (screen === 'config-error') {
      if (key.key === 'char' && key.char === 'q') exit(4);
      return { accepted: true };
    }
    if (screen === 'onboarding') {
      if (key.key === 'enter' && !input) startOnboarding();
      if (key.key === 'char' && key.char === 'q') exit(0);
      return { accepted: true };
    }
    if (screen === 'instances') {
      const rowsOut = instanceRows();
      if (rowsOut.length === 0) return { accepted: true };
      if (key.key === 'up') cursors.instances = (cursors.instances - 1 + rowsOut.length) % rowsOut.length;
      else if (key.key === 'down') cursors.instances = (cursors.instances + 1) % rowsOut.length;
      else if (key.key === 'enter' && rowsOut[cursors.instances]) {
        enterInstance(rowsOut[cursors.instances].entry);
      }
      return { accepted: true };
    }
    if (screen === 'bodies') {
      const rowsOut = bodyRows();
      if (rowsOut.length === 0) return { accepted: true };
      if (key.key === 'up') cursors.bodies = (cursors.bodies - 1 + rowsOut.length) % rowsOut.length;
      else if (key.key === 'down') cursors.bodies = (cursors.bodies + 1) % rowsOut.length;
      else if (key.key === 'enter') {
        const row = rowsOut[cursors.bodies];
        if (row?.body) enterBody(row.body.id); // 手动进入按 id 重定位，不复用列表批次
      } else if (key.key === 'char' && key.char === 'q') {
        goBackToInstances();
      }
      return { accepted: true };
    }
    if (screen === 'pages') {
      pagesKey(key);
      return { accepted: true };
    }
    if (screen === 'page') {
      if (key.key === 'up') cursors.page = Math.max(0, cursors.page - 1);
      else if (key.key === 'down') cursors.page += 1;
      else if (key.key === 'char' && key.char === 'q') screen = 'pages';
      else if (key.key === 'char' && key.char === 'e' && pageView) {
        if (pageView.builtin) startCopyFlow(pageView.id);
        else openEditorExisting(pageView.id);
      }
      return { accepted: true };
    }
    if (screen === 'browse') {
      browseKey(key);
      return { accepted: true };
    }
    if (screen === 'editor' && editor) {
      editorKey(key);
      return { accepted: true };
    }
    return { accepted: true };
  }

  function handleEscape() {
    if (screen === 'editor') {
      if (guardDirty({ type: 'pop' })) {
        leaveEditor();
        screen = 'pages';
      }
      return;
    }
    if (screen === 'browse') {
      browseKey({ key: 'escape' });
      return;
    }
    if (screen === 'page') {
      screen = 'pages';
      return;
    }
    if (screen === 'pages') {
      popFromPages();
      return;
    }
    if (screen === 'bodies') {
      goBackToInstances();
      return;
    }
    if (screen === 'instances') {
      exit(0);
      return;
    }
    if (screen === 'onboarding') {
      exit(0);
      return;
    }
    if (screen === 'config-error') {
      exit(4);
    }
  }

  initialize();

  const state = {
    get screen() { return screen; },
    get inputMode() { return input ? 'text' : 'none'; },
    get modal() { return modal; },
    get dirty() { return editorDirty(); },
    get snapshotToken() { return binding; },
    get snapshot() { return binding?.ok ? binding.checkpoint : null; },
    get session() { return editor?.session ?? null; },
  };

  function renderFrame() {
    if (exitCode !== null && exitNotice) {
      return [exitNotice];
    }
    return renderFrameRaw();
  }

  return { state, handleKey, renderFrame, done };
}
