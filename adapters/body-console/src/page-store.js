/**
 * 页面存储：CLI 私有 pages/ 目录的读写与冲突复核（宿主无关）。
 *
 * createPageStore(pagesDir) → { listIds(), load(id), save(id, page, options), copyOf(id) }：
 * - 页面 id 限定 ^[a-z0-9][a-z0-9_-]*$，拒绝路径分隔符/../空串/非法字符；
 *   保留名（RESERVED_PAGE_IDS）拒绝读写（load 报 reserved，save 报 invalid）。
 * - 读写任何页面前先 lstat 检查 pages/ 目录本身：符号链接或非目录即拒绝，杜绝写越界；
 *   目录缺失时 load/listIds 按空处理，save 时以 0700 自建一次。
 * - save 前 validatePageConfig 必须零错误（严格校验）；序列化放进 writeFileLocked 的
 *   makeContent 回调内完成，版本复核与序列化同一把锁；baseVersion 三态透传原语。
 * - load 三级错误定位：文件（JSON 语法非法 → corrupt）/页面（结构非法 → invalid）/
 *   条目（单条非法不阻断整页，ok:true + itemErrors 标注，非法条目保留在页内供编辑修复）。
 * - copyOf(id) 返回内置或已存页的深拷贝草稿（不落盘），内置页只读不落盘。
 *
 * 文件 0600、自建目录 0700；锁与原子写语义全部复用 locked-write.js。
 */

import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { writeFileLocked } from './locked-write.js';
import { BUILTIN_PAGES, RESERVED_PAGE_IDS, validatePageConfig } from './projection.js';

const VALID_ID = /^[a-z0-9][a-z0-9_-]*$/;
const JSON_SUFFIX = '.json';

function fail(kind, message) {
  return { ok: false, error: { kind, message } };
}

function isValidId(id) {
  return typeof id === 'string' && VALID_ID.test(id);
}

function isReserved(id) {
  return RESERVED_PAGE_IDS.includes(id);
}

function formatIssues(errors) {
  return errors
    .map((e) => (e.item === null ? `页面级：${e.message}` : `条目 ${e.item}：${e.message}`))
    .join('；');
}

function digestOf(text) {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex');
}

function deepCopy(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * 页面目录边界检查：存在时必须是非符号链接的真实目录。
 * @returns {{ state: 'ok' } | { state: 'missing' } | { state: 'error', kind: string, message: string }}
 */
function checkPagesDir(pagesDir) {
  let st;
  try {
    st = lstatSync(pagesDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { state: 'missing' };
    }
    return { state: 'error', kind: 'invalid', message: `无法检查页面目录 ${pagesDir}：${err.message}` };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return {
      state: 'error',
      kind: 'invalid',
      message: `页面目录须为真实目录（符号链接/普通文件拒绝读写，防止越界）：${pagesDir}`,
    };
  }
  return { state: 'ok' };
}

function ensurePagesDir(pagesDir) {
  const check = checkPagesDir(pagesDir);
  if (check.state === 'ok') {
    return null;
  }
  if (check.state === 'error') {
    return check;
  }
  try {
    mkdirSync(pagesDir, { mode: 0o700 });
    chmodSync(pagesDir, 0o700);
    return null;
  } catch (err) {
    return { state: 'error', kind: 'io', message: `无法创建页面目录 ${pagesDir}：${err.message}` };
  }
}

/**
 * 创建绑定到指定 pages/ 目录的页面存储。
 * @param {string} pagesDir CLI 私有页面目录（如 ~/.config/dsh-body-cli/pages）
 */
export function createPageStore(pagesDir) {
  if (typeof pagesDir !== 'string' || pagesDir.length === 0) {
    throw new TypeError('createPageStore: pagesDir 必须是非空字符串');
  }

  function fileOf(id) {
    return join(pagesDir, id + JSON_SUFFIX);
  }

  function guardId(id, { forSave }) {
    if (!isValidId(id)) {
      return fail('invalid', `非法页面 id ${JSON.stringify(id)}：须匹配 ^[a-z0-9][a-z0-9_-]*$`);
    }
    if (isReserved(id)) {
      return forSave
        ? fail('invalid', `页面 id ${id} 是内置保留名，拒绝覆盖保存`)
        : fail('reserved', `页面 id ${id} 是内置保留名，自定义页撞名拒绝加载`);
    }
    return null;
  }

  function listIds() {
    // 目录缺失/越界/不可读时按空列表处理；越界与损坏在 load/save 路径上如实报错。
    try {
      if (checkPagesDir(pagesDir).state !== 'ok') {
        return [];
      }
      return readdirSync(pagesDir)
        .filter((name) => name.endsWith(JSON_SUFFIX))
        .map((name) => name.slice(0, -JSON_SUFFIX.length))
        .sort();
    } catch {
      return [];
    }
  }

  function load(id) {
    const badId = guardId(id, { forSave: false });
    if (badId) {
      return badId;
    }
    const dirState = checkPagesDir(pagesDir);
    if (dirState.state === 'error') {
      return fail(dirState.kind, dirState.message);
    }
    if (dirState.state === 'missing') {
      return fail('not-found', `页面目录不存在，页 ${id} 无从加载：${pagesDir}`);
    }

    const file = fileOf(id);
    let st;
    try {
      st = lstatSync(file);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return fail('not-found', `页面不存在：${file}`);
      }
      return fail('corrupt', `无法检查页面文件 ${file}：${err.message}`);
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      return fail('invalid', `页面文件须为普通文件（符号链接/目录等拒绝读取，防止越界）：${file}`);
    }

    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (err) {
      return fail('corrupt', `无法读取页面文件 ${file}：${err.message}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return fail('corrupt', `页面文件 ${file} 不是合法 JSON：${err.message}`);
    }

    const validation = validatePageConfig(parsed);
    const pageErrors = validation.errors.filter((e) => e.item === null);
    if (pageErrors.length > 0) {
      return fail('invalid', `页面 ${id} 结构非法（${file}）：${formatIssues(pageErrors)}`);
    }
    const itemErrors = validation.errors.filter((e) => e.item !== null);
    // 版本描述读到的内容本身（与写侧口径一致），等长同 mtime 外改因此可被复核检出。
    const version = { sizeBytes: Buffer.byteLength(text), digest: digestOf(text) };
    return { ok: true, page: parsed, itemErrors, version };
  }

  function save(id, page, options = {}) {
    const badId = guardId(id, { forSave: true });
    if (badId) {
      return badId;
    }
    const dirError = ensurePagesDir(pagesDir);
    if (dirError) {
      return fail(dirError.kind, dirError.message);
    }

    // 锁外结构预检：非法配置快速拒绝不进锁；序列化仍在锁内回调内完成，
    // 版本复核与序列化同一把锁，baseVersion 三态（省略/null/版本对象）透传原语。
    const precheck = validatePageConfig(page);
    if (!precheck.ok) {
      return fail('invalid', `页面 ${id} 配置非法，拒绝保存：${formatIssues(precheck.errors)}`);
    }

    const writeOptions = {};
    if (Object.hasOwn(options, 'baseVersion')) {
      writeOptions.baseVersion = options.baseVersion;
    }
    try {
      return writeFileLocked(fileOf(id), () => JSON.stringify(page, null, 2), writeOptions);
    } catch (err) {
      // 序列化失败（BigInt、循环引用等不可 JSON 的值）在锁内回调抛出，归为 invalid 不外抛。
      return fail('invalid', `页面 ${id} 无法序列化为 JSON：${err.message}`);
    }
  }

  function copyOf(id) {
    if (!isValidId(id)) {
      return null;
    }
    if (Object.hasOwn(BUILTIN_PAGES, id)) {
      return deepCopy(BUILTIN_PAGES[id]);
    }
    if (isReserved(id)) {
      return null;
    }
    const loaded = load(id);
    if (!loaded.ok) {
      return null;
    }
    return deepCopy(loaded.page);
  }

  return { listIds, load, save, copyOf };
}
