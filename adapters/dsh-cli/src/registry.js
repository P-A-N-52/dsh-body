/**
 * dsh-cli 实例注册表：CLI 私有目录下 instances.json 的读取与登记（DSH 宿主侧适配层）。
 *
 * createRegistry(configDir) → { listInstances(), addInstance(entry), removeInstance(id) }：
 * - 注册表模型 instances[] = { id, statePath, hostCwd?, pathMappings?, webUrl? }；id 唯一，
 *   statePath 必须是本机绝对路径，hostCwd/hostPrefix/localDir 必须是绝对路径，
 *   pathMappings 的 hostPrefix 规范化（resolve）后重复即拒绝（前缀匹配歧义）；
 *   webUrl 可选，必须是 http(s) 基地址：拒绝 userinfo、query/hash 与空白/控制字符
 *   （防止把 ?token=... 等凭据写进注册表），新登记按规范化地址落盘。
 *   不同 hostPrefix 共用同一 localDir 是合法形态（多宿主前缀映射进同一本机只读目录，
 *   下游按最长前缀定位无歧义），不拒绝。
 * - 登记文件的读取、校验、改动、序列化全部在 writeFileLocked 的 makeContent 锁内完成，
 *   锁外不做快照；locked/conflict/invalid/io 错误原样上抛（错误携带 kind 供上层分流），
 *   条目模型校验失败（非法 id、非绝对路径、非法映射）携带 kind 'invalid-entry' 供上层分流。
 * - 缺失与损坏严格区分：文件不存在按空表处理；非法 JSON/结构非法/重复 id 一律抛错，
 *   绝不按空表重建、绝不静默覆盖损坏内容。
 * - listInstances 读取存量登记时校验同一模型；未知的额外键原样保留往返（T7 引导
 *   首次登记与手写登记兼容），只有 addInstance 新登记按规范化键序写入。
 * - configDir 缺失时按 0700 自建一次；符号链接目录拒绝跟随。instances.json 的符号链接/
 *   非普通文件边界由 writeFileLocked 拒绝。文件 0600、目录 0700。
 */

import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { writeFileLocked } from '../../body-console/src/locked-write.js';
import { normalizeWebUrl } from '../../body-console/src/updater-client.js';

const VALID_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FILE_NAME = 'instances.json';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 登记模型校验失败携带 kind 'invalid-entry'：写路径上是调用方输入问题（CLI 分流为用法/目标
// 错误 2），读路径上是存量条目非法（注册表损坏如实报错）；与 writeFileLocked 的 locked/conflict/
// invalid/io 不同族——那些是文件层错误，invalid-entry 是条目模型校验。
function invalidEntry(message) {
  const error = new Error(message);
  error.kind = 'invalid-entry';
  return error;
}

function validateId(id) {
  if (typeof id !== 'string' || !VALID_ID.test(id)) {
    throw invalidEntry(`非法实例 id ${JSON.stringify(id)}：须以字母数字起首，仅含字母/数字/-/_，最长 64 字符`);
  }
}

function validateAbsolute(value, field, label) {
  if (typeof value !== 'string' || !isAbsolute(value)) {
    throw invalidEntry(`实例 ${label} 的 ${field} 必须是绝对路径，收到 ${JSON.stringify(value)}`);
  }
}

function validateWebUrl(value, field, label) {
  if (typeof value !== 'string') {
    throw invalidEntry(`实例 ${label} 的 ${field} 必须是 http(s) 基地址字符串`);
  }
  const normalized = normalizeWebUrl(value, { label: `实例 ${label} 的 ${field}` });
  if (!normalized.ok) {
    throw invalidEntry(normalized.error);
  }
  return normalized.url;
}

// 读取侧校验：结构与绝对路径约束与新登记一致，未知键原样保留（不规范化、不重排）。
// out 可选：传入对象时把校验中规范化好的 pathMappings / webUrl 带出，
// 供新登记复用同一次校验结果，全文件单点执行。
function validateStoredEntry(entry, index, out) {
  const label = isRecord(entry) && typeof entry.id === 'string' ? entry.id : `#${index}`;
  if (!isRecord(entry)) {
    throw invalidEntry(`instances.json 第 ${index + 1} 条登记必须是对象`);
  }
  validateId(entry.id);
  validateAbsolute(entry.statePath, 'statePath', label);
  if (entry.hostCwd !== undefined && entry.hostCwd !== null) {
    validateAbsolute(entry.hostCwd, 'hostCwd', label);
  }
  if (entry.pathMappings !== undefined && entry.pathMappings !== null) {
    const mappings = validateMappings(entry.pathMappings, label);
    if (out) out.mappings = mappings;
  }
  if (entry.webUrl !== undefined && entry.webUrl !== null) {
    const normalized = validateWebUrl(entry.webUrl, 'webUrl', label);
    if (out) out.webUrl = normalized;
  }
}

function validateMappings(mappings, label) {
  if (!Array.isArray(mappings)) {
    throw invalidEntry(`实例 ${label} 的 pathMappings 必须是数组`);
  }
  const hosts = new Set();
  return mappings.map((entry, index) => {
    if (!isRecord(entry)
      || typeof entry.hostPrefix !== 'string' || !isAbsolute(entry.hostPrefix)
      || typeof entry.localDir !== 'string' || !isAbsolute(entry.localDir)) {
      throw invalidEntry(`实例 ${label} 的 pathMappings[${index}] 需要绝对路径的 hostPrefix 与 localDir`);
    }
    const normalized = { hostPrefix: resolve(entry.hostPrefix), localDir: resolve(entry.localDir) };
    if (hosts.has(normalized.hostPrefix)) {
      throw invalidEntry(`实例 ${label} 的 pathMappings 规范化后 hostPrefix 重复：${normalized.hostPrefix}`);
    }
    hosts.add(normalized.hostPrefix);
    return normalized;
  });
}

// 新登记按规范化键序组装；hostCwd/pathMappings 缺省不落键，映射复用校验阶段
// 已规范化好的结果（同一 validateMappings 执行，不重复跑第二遍）。
function normalizeNewEntry(entry) {
  const validated = {};
  validateStoredEntry(entry, 0, validated);
  const normalized = { id: entry.id, statePath: entry.statePath };
  if (entry.hostCwd !== undefined && entry.hostCwd !== null) {
    normalized.hostCwd = entry.hostCwd;
  }
  if (validated.mappings !== undefined && validated.mappings.length > 0) {
    normalized.pathMappings = validated.mappings;
  }
  if (validated.webUrl !== undefined) {
    normalized.webUrl = validated.webUrl;
  }
  return normalized;
}

function parseRegistryText(text, file) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`instances.json 不是合法 JSON（${file}）：${error.message}——损坏的注册表不会按空表重建，请手工修复或移除后重试`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.instances)) {
    throw new Error(`instances.json 结构非法（${file}）：须为 { "instances": [...] }`);
  }
  const seen = new Set();
  const entries = parsed.instances.map((entry, index) => {
    validateStoredEntry(entry, index);
    return entry;
  });
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      throw new Error(`instances.json 中 id ${JSON.stringify(entry.id)} 重复登记，先手工修正注册表`);
    }
    seen.add(entry.id);
  }
  return entries;
}

function serialize(entries) {
  return `${JSON.stringify({ instances: entries }, null, 2)}\n`;
}

/**
 * 创建绑定到 configDir 的实例注册表。同步工厂，不触碰网络与宿主进程。
 * @param {string} configDir CLI 私有配置目录（如 ~/.config/dsh-body-cli）
 */
export function createRegistry(configDir) {
  if (typeof configDir !== 'string' || configDir.length === 0) {
    throw new TypeError('createRegistry: configDir 必须是非空字符串');
  }
  const file = join(configDir, FILE_NAME);

  function checkDir() {
    let st;
    try {
      st = lstatSync(configDir);
    } catch (error) {
      if (error && error.code === 'ENOENT') return 'missing';
      throw new Error(`无法检查私有配置目录 ${configDir}：${error.message}`);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`私有配置目录须为真实目录（符号链接/普通文件拒绝跟随，防止越界）：${configDir}`);
    }
    return 'ok';
  }

  function ensureDir() {
    if (checkDir() === 'ok') return;
    try {
      mkdirSync(configDir, { recursive: true, mode: 0o700 });
      chmodSync(configDir, 0o700);
    } catch (error) {
      throw new Error(`无法创建私有配置目录 ${configDir}：${error.message}`);
    }
  }

  function readEntries() {
    if (checkDir() === 'missing') return [];
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw new Error(`无法读取 instances.json（${file}）：${error.message}`);
    }
    return parseRegistryText(text, file);
  }

  function raiseWrite(result) {
    if (result.ok) return result;
    // writeFileLocked 的 kind 原样向上分流：消息编入 kind，err.kind 供程序化判断。
    const error = new Error(`${result.error.kind}: ${result.error.message}`);
    error.kind = result.error.kind;
    throw error;
  }

  // 读改写全程锁内进行：makeContent 拿到的是锁内读到的当前文本，解析、改动、
  // 序列化不出锁；回调抛错即不落盘，原文件不动。
  function mutate(makeContent) {
    ensureDir();
    const result = writeFileLocked(file, (current) => makeContent(current === null ? [] : parseRegistryText(current, file)));
    return raiseWrite(result);
  }

  return {
    listInstances() {
      return readEntries();
    },

    addInstance(entry) {
      const normalized = normalizeNewEntry(entry);
      mutate((entries) => {
        if (entries.some((existing) => existing.id === normalized.id)) {
          throw new Error(`实例 ${JSON.stringify(normalized.id)} 重复登记：注册表已存在同 id 条目，先 remove 再 add`);
        }
        return serialize([...entries, normalized]);
      });
    },

    removeInstance(id) {
      validateId(id);
      mutate((entries) => {
        if (!entries.some((existing) => existing.id === id)) {
          throw new Error(`实例 ${JSON.stringify(id)} 未登记：注册表中不存在该 id`);
        }
        return serialize(entries.filter((existing) => existing.id !== id));
      });
    },
  };
}
