/**
 * 命令面：argv 解析与命令分发（宿主无关，同步，无进程副作用）。
 *
 * parseCommandArgv(argv) —— 严格旗标解析（纯函数）：
 * - --json 为全局旗标，前置/后置位置等价；重复 --map 允许（登记多个目录映射），
 *   其余一切重复旗标、未知旗标、值缺失一律拒绝为用法错误；
 * - status/overview/notifications/actions 归一为 command 'page' + 内置页面 id
 *   （status 是 overview 别名）；裸 argv 归一为 'interactive'；
 * - plugin 命令族（status/preflight/update/import-baseline）解析为 { command: 'plugin', action, ... }：
 *   支持 --instance/--url/--token/--cookie/--version/--op-id 与 --allow-backfill/--import-baseline；
 *   --url 仅收 http(s) 基地址（拒绝 userinfo/query/hash，凭据不落盘）；凭据旗标不进入任何输出；
 * - 解析失败返回 { error }，不重抛、不猜默认。
 *
 * runCommand(cmd, deps) —— R1 只读命令同步执行，返回 { exitCode, stdout, stderr, enterInteractive? }；
 * plugin 命令返回 Promise<{ exitCode, stdout, stderr }>（在线 RPC，调用方需 await）。
 * 不写进程 stdout/stderr、不调 process.exit、不启动 Gateway 或脚本；唯一写入对象是
 * 注入 registry 的 add/remove（宿主实现，本层不感知落盘细节），plugin 命令零文件写入。
 * deps = { registry, pageStore, isTTY: { stdin, stdout }, columns?, renderers?, env?, transport?, fetchImpl? }：
 * - registry：宿主注入的实例登记（listInstances() → 数组、addInstance/removeInstance 抛错式）；
 *   抛错携带 kind 'invalid-entry' 表示登记模型校验失败（非法 id、非绝对路径、非法映射），
 *   分流为用法/目标错误 2；其余写错误（锁/IO/文件层）属内部错误 1；
 * - pageStore：T5 页面存储；columns：() => 列宽，缺省 80；renderers：T4 注册表（可注入扩展）。
 *
 * 退出码：用法/目标参数错误 2（含裸命令非 TTY、未登记实例/身体/页面、重复登记、登记模型校验非法）；
 * 读档失败 3（仅真正触碰存档文件的缺失/权限/损坏/版本过新/超限）；配置错误 4
 * （注册表非法/重复 id/非数组、页面配置非法、定位阶段的登记错误——missing-host-cwd、
 * 非法 bodies.json、映射未覆盖/越界/符号链接逃逸/存档路径冲突）；内部错误 1。
 * 先定位读档再读页面配置：读档失败时页面配置错误不越位。清单类命令单身体失败只标注
 * 该条目，汇总退出码取最严重者；跨实例无静默回退。
 *
 * 输出安全：stdout 文本一律 stripControlSequences 并按列宽截断，stderr 一律剥离控制序列；
 * --json 是机器可读通道，JSON.parse 往返保真（0/false/null/数组/对象保留类型），
 * 序列化时 U+007F-U+009F 统一转为合法 Unicode 转义（8 位 CSI/OSC/ST 不以裸字节进终端）；
 * 三态投影：found → {found:true,value}、missing → {found:false}（无 value 键）、
 * error → {found:false,error}。
 */

import { isAbsolute } from 'node:path';

import { listBodies, resolveTarget } from './locate.js';
import { readBodySnapshot } from './snapshot-read.js';
import { BUILTIN_PAGES, evaluatePage } from './projection.js';
import { renderEvaluatedPage } from './page-render.js';
import { createRendererRegistry } from './renderers.js';
import { stripControlSequences, truncateToWidth } from './text-safe.js';
import { normalizeWebUrl } from './updater-client.js';
import { runPluginCommand } from './plugin-commands.js';
import { BUILTIN_ORGAN_CATALOG } from '../../../ui/core/catalog.js';

const USAGE = `用法：
  dsh body                                    进入交互式身体管理界面（需要终端）
  dsh body add <id> --state <绝对存档根> [--host-cwd <绝对路径>] [--map <宿主前缀>=<本机目录>] [--url <http(s)://host:port>]
  dsh body remove <id>                        移除登记（只动注册表）
  dsh body list instances [--json]            实例清单
  dsh body list bodies --instance <id> [--json]
  dsh body status|overview|notifications|actions --instance <id> --body <id> [--json]
  dsh body browse --instance <id> --body <id> [--json]   数据浏览器（无需配置）
  dsh body page <id> --instance <id> --body <id> [--json]  自定义页（按文件名寻址）
  dsh body plugin status [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
  dsh body plugin preflight --version <bundleId> [--allow-backfill] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
  dsh body plugin update --version <bundleId> [--allow-backfill] [--import-baseline] [--op-id <opId>] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
  dsh body plugin import-baseline [--op-id <opId>] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]`;

const BUILTIN_ALIASES = { status: 'overview', overview: 'overview', notifications: 'notifications', actions: 'actions' };
const VALUE_FLAGS = new Set(['instance', 'body', 'state', 'host-cwd', 'map', 'url', 'token', 'cookie', 'version', 'op-id']);
const BOOLEAN_FLAGS = new Set(['allow-backfill', 'import-baseline']);
const PLUGIN_ACTIONS = new Set(['status', 'preflight', 'update', 'import-baseline']);

const READ_KIND_TEXT = {
  missing: '缺失',
  permission: '权限不足',
  corrupt: '损坏',
  'version-too-new': '版本过新',
  'too-large': '超出大小限制',
};

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseMapValue(raw) {
  const eq = raw.indexOf('=');
  if (eq <= 0 || eq === raw.length - 1) {
    return { error: `--map 需要 <宿主前缀>=<本机目录> 形式，收到 ${JSON.stringify(raw)}` };
  }
  const hostPrefix = raw.slice(0, eq);
  const localDir = raw.slice(eq + 1);
  if (!isAbsolute(hostPrefix) || !isAbsolute(localDir)) {
    return { error: `--map 两侧都必须是绝对路径（宿主前缀与本机目录严格分离不混用），收到 ${JSON.stringify(raw)}` };
  }
  return { mapping: { hostPrefix, localDir } };
}

function parseError(message) {
  return { error: `用法错误：${message}` };
}

/**
 * 解析命令行参数。严格旗标：--json 可置于任意位置但不可重复；--map 可重复，
 * 其余值旗标重复、未知旗标、缺值一律拒绝。位置参数数量与命令形态不匹配同样拒绝。
 * @param {string[]} argv 宿主透传的内层 argv（不含 dsh body 本身）
 * @returns {{ command?: string, json?: boolean, instanceId?: string, bodyId?: string,
 *   pageId?: string, addArgs?: object, error?: string }}
 */
export function parseCommandArgv(argv) {
  const positionals = [];
  const flags = {};
  const maps = [];
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token === 'string' && token.startsWith('--')) {
      const name = token.slice(2);
      if (name === 'json') {
        if (json) return parseError('旗标 --json 重复');
        json = true;
        continue;
      }
      if (BOOLEAN_FLAGS.has(name)) {
        if (Object.hasOwn(flags, name)) return parseError(`参数 --${name} 重复（只允许一次）`);
        flags[name] = true;
        continue;
      }
      if (!VALUE_FLAGS.has(name)) {
        return parseError(`未知参数 --${name}`);
      }
      const value = argv[i + 1];
      if (typeof value !== 'string' || value.startsWith('--')) {
        return parseError(`参数 --${name} 缺少值`);
      }
      i += 1;
      if (name === 'map') {
        maps.push(value);
        continue;
      }
      if (Object.hasOwn(flags, name)) {
        return parseError(`参数 --${name} 重复（只允许一次）`);
      }
      flags[name] = value;
      continue;
    }
    positionals.push(token);
  }

  // 逐命令形态校验：先解析 --map 与 add 的静态良构性，再检查旗标适用面。
  const mappings = [];
  for (const raw of maps) {
    const parsed = parseMapValue(raw);
    if (parsed.error) return parseError(parsed.error);
    mappings.push(parsed.mapping);
  }

  const misuse = (allowedFlags, jsonAllowed) => {
    for (const name of Object.keys(flags)) {
      if (!allowedFlags.includes(name)) {
        return `参数 --${name} 不适用于该命令`;
      }
    }
    if (maps.length > 0 && !allowedFlags.includes('map')) {
      return '参数 --map 只适用于 add 登记';
    }
    if (json && !jsonAllowed) {
      return '--json 无适用输出（该命令不产生机器可读结果）';
    }
    return null;
  };

  const head = positionals[0];

  if (positionals.length === 0) {
    const wrong = misuse([], false);
    if (wrong) return parseError(wrong);
    return { command: 'interactive', json: false };
  }

  if (head === 'list') {
    if (positionals.length !== 2 || (positionals[1] !== 'instances' && positionals[1] !== 'bodies')) {
      return parseError('list 需要子目标 instances 或 bodies');
    }
    if (positionals[1] === 'instances') {
      // 不接实例参数：allowedFlags 为空，一切值旗标均被 misuse 拒绝
      const wrong = misuse([], true);
      if (wrong) return parseError(wrong);
      return { command: 'list-instances', json };
    }
    const wrong = misuse(['instance'], true);
    if (wrong) return parseError(wrong);
    if (flags.instance === undefined) {
      return parseError('list bodies 需要显式 --instance');
    }
    return { command: 'list-bodies', json, instanceId: flags.instance };
  }

  if (head === 'add') {
    if (positionals.length !== 2) {
      return parseError('add 需要恰好一个实例 id 位置参数');
    }
    const wrong = misuse(['state', 'host-cwd', 'map', 'url'], false);
    if (wrong) return parseError(wrong);
    if (flags.state === undefined) {
      return parseError('add 需要 --state <绝对根存档路径>');
    }
    if (!isAbsolute(flags.state)) {
      return parseError(`--state 必须是本机绝对路径，收到 ${JSON.stringify(flags.state)}`);
    }
    if (flags['host-cwd'] !== undefined && !isAbsolute(flags['host-cwd'])) {
      return parseError(`--host-cwd 必须是宿主侧绝对路径，收到 ${JSON.stringify(flags['host-cwd'])}`);
    }
    const addArgs = { id: positionals[1], statePath: flags.state };
    if (flags['host-cwd'] !== undefined) addArgs.hostCwd = flags['host-cwd'];
    if (mappings.length > 0) addArgs.pathMappings = mappings;
    if (flags.url !== undefined) {
      // webUrl 只收 http(s) 基地址：严禁 userinfo / query / hash，防止把 ?token=... 误存进注册表。
      const normalized = normalizeWebUrl(flags.url, { label: '--url' });
      if (!normalized.ok) return parseError(normalized.error);
      addArgs.webUrl = normalized.url;
    }
    return { command: 'add', json: false, addArgs };
  }

  if (head === 'remove') {
    if (positionals.length !== 2) {
      return parseError('remove 需要恰好一个实例 id 位置参数');
    }
    const wrong = misuse([], false);
    if (wrong) return parseError(wrong);
    return { command: 'remove', json: false, instanceId: positionals[1] };
  }

  if (head === 'plugin') {
    if (positionals.length !== 2) {
      return parseError('plugin 需要恰好一个子命令 status / preflight / update / import-baseline');
    }
    const action = positionals[1];
    if (!PLUGIN_ACTIONS.has(action)) {
      return parseError(`未知 plugin 子命令 ${JSON.stringify(action)}；可用 status / preflight / update / import-baseline`);
    }
    const allowed = {
      status: ['instance', 'url', 'token', 'cookie'],
      preflight: ['version', 'allow-backfill', 'instance', 'url', 'token', 'cookie'],
      update: ['version', 'allow-backfill', 'import-baseline', 'op-id', 'instance', 'url', 'token', 'cookie'],
      'import-baseline': ['op-id', 'instance', 'url', 'token', 'cookie'],
    }[action];
    const wrong = misuse(allowed, true);
    if (wrong) return parseError(wrong);
    const cmd = { command: 'plugin', action, json };
    if (flags.instance !== undefined) cmd.instanceId = flags.instance;
    if ((action === 'preflight' || action === 'update') && flags.version === undefined) {
      return parseError(`plugin ${action} 需要显式 --version <bundleId>`);
    }
    if (flags.version !== undefined) {
      if (typeof flags.version !== 'string' || flags.version.trim() === '') {
        return parseError('参数 --version 需要非空 bundleId');
      }
      if (/[\u0000-\u001f\u007f-\u009f]/u.test(flags.version)) {
        return parseError('参数 --version 含非法控制字符');
      }
      cmd.version = flags.version;
    }
    if (flags.url !== undefined) {
      const normalized = normalizeWebUrl(flags.url, { label: '--url' });
      if (!normalized.ok) return parseError(normalized.error);
      cmd.url = normalized.url;
    }
    for (const name of ['token', 'cookie']) {
      if (flags[name] === undefined) continue;
      if (typeof flags[name] !== 'string' || flags[name].trim() === '') {
        return parseError(`参数 --${name} 需要非空值`);
      }
      if (/[\u0000-\u001f\u007f-\u009f]/u.test(flags[name])) {
        return parseError(`参数 --${name} 含非法控制字符`);
      }
      cmd[name] = flags[name].trim();
    }
    if (flags['op-id'] !== undefined) {
      if (typeof flags['op-id'] !== 'string' || flags['op-id'].trim() === '') {
        return parseError('参数 --op-id 需要非空值');
      }
      if (/[\u0000-\u001f\u007f-\u009f]/u.test(flags['op-id'])) {
        return parseError('参数 --op-id 含非法控制字符');
      }
      cmd.opId = flags['op-id'];
    }
    if (flags['allow-backfill'] === true) cmd.allowBackfill = true;
    if (flags['import-baseline'] === true) cmd.importBaseline = true;
    return cmd;
  }

  const bodyLevel = (pageId) => {
    const wrong = misuse(['instance', 'body'], true);
    if (wrong) return parseError(wrong);
    if (flags.instance === undefined || flags.body === undefined) {
      return parseError('身体级命令需要同时显式指定 --instance 与 --body（跨实例无静默回退）');
    }
    return { command: pageId === 'browse' ? 'browse' : 'page', json, instanceId: flags.instance, bodyId: flags.body, pageId };
  };

  if (Object.hasOwn(BUILTIN_ALIASES, head)) {
    if (positionals.length !== 1) {
      return parseError(`${head} 不接位置参数`);
    }
    return bodyLevel(BUILTIN_ALIASES[head]);
  }

  if (head === 'browse') {
    if (positionals.length !== 1) {
      return parseError('browse 不接位置参数');
    }
    return bodyLevel('browse');
  }

  if (head === 'page') {
    if (positionals.length !== 2) {
      return parseError('page 需要恰好一个页面 id 位置参数');
    }
    return bodyLevel(positionals[1]);
  }

  return parseError(`未知命令 ${JSON.stringify(head)}`);
}

// ---------- runCommand 内部工具 ----------

function pass(stdout) {
  return { exitCode: 0, stdout, stderr: '' };
}

function fail(exitCode, stderr) {
  const text = stripControlSequences(stderr);
  return { exitCode, stdout: '', stderr: text.endsWith('\n') ? text : `${text}\n` };
}

function usageFailure(message) {
  return fail(2, `${message}\n\n${USAGE}`);
}

function columnsOf(deps) {
  const raw = typeof deps.columns === 'function' ? deps.columns() : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 80;
}

function emitText(lines, width) {
  const safe = lines.map((line) => truncateToWidth(stripControlSequences(line), width));
  return `${safe.join('\n')}\n`;
}

function emitJson(data) {
  // 合法 JSON 中 DEL/C1（U+007F-U+009F）只可能出现在字符串内：统一转为 Unicode 转义，
  // 8 位 CSI/OSC/ST 不以裸字节进终端，JSON.parse 往返原值不变。
  return `${JSON.stringify(data, null, 2).replace(/[\u007f-\u009f]/gu, (ch) => `\\u${ch.codePointAt(0).toString(16).padStart(4, '0')}`)}\n`;
}

function readInstances(deps) {
  let instances;
  try {
    instances = deps.registry.listInstances();
  } catch (error) {
    return { failure: fail(4, `实例注册表无法读取（配置错误，请检查 instances.json）：${messageOf(error)}`) };
  }
  if (!Array.isArray(instances)) {
    return { failure: fail(4, '实例注册表无法读取（配置错误）：listInstances 未返回数组') };
  }
  // 同 id 多条登记属非法注册表：不得 find 首个静默选错目标；条目的完整 schema 校验在注册表实现侧
  const seen = new Set();
  for (const entry of instances) {
    const id = entry && typeof entry === 'object' ? entry.id : undefined;
    if (typeof id === 'string') {
      if (seen.has(id)) {
        return { failure: fail(4, `实例注册表配置错误：id ${JSON.stringify(id)} 重复登记，先修正 instances.json`) };
      }
      seen.add(id);
    }
  }
  return { instances };
}

function findInstance(instances, id) {
  return instances.find((entry) => entry && entry.id === id);
}

function lookupInstance(deps, instanceId) {
  const read = readInstances(deps);
  if (read.failure) return read;
  const instance = findInstance(read.instances, instanceId);
  if (!instance) {
    return { failure: fail(2, `未登记的实例 ${JSON.stringify(instanceId)}：跨实例无静默回退，先用 list instances 核对登记`) };
  }
  return { instance };
}

function locateBodyOrFail(instance, bodyId) {
  const resolved = resolveTarget(instance, bodyId);
  if (resolved.ok) {
    return { statePath: resolved.statePath };
  }
  // 退出码裁决：目标 not-found 为 2；真正触碰存档文件的读档失败才是 3（由 readBodySnapshot 产生）；
  // 定位阶段的登记/配置错误（missing-host-cwd、非法 bodies.json、映射越界等）一律配置错误 4
  const exitCode = resolved.error.kind === 'not-found' ? 2 : 4;
  return { failure: fail(exitCode, `无法定位身体 ${JSON.stringify(bodyId)}：${resolved.error.message}`) };
}

function readSnapshotOrFail(statePath) {
  const snap = readBodySnapshot(statePath);
  if (!snap.ok) {
    const kindText = READ_KIND_TEXT[snap.error.kind] ?? snap.error.kind;
    return { failure: fail(3, `无法读取存档 ${statePath}（${kindText}）：${snap.error.message}`) };
  }
  return { snap };
}

function isoShort(mtimeMs) {
  try {
    return new Date(mtimeMs).toISOString().replace(/\.\d{3}Z$/u, 'Z');
  } catch {
    return '未知时间';
  }
}

function simText(seconds) {
  const total = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return `${days}d ${pad(hours)}:${pad(minutes)}`;
}

function consistencyNote(consistency) {
  return consistency === 'unknown' ? ' · 一致性未知（读取期间文件变动）' : '';
}

function targetHeader(instanceId, bodyId, statePath, snap) {
  return [
    `${instanceId} / ${bodyId} / ${statePath}`,
    `存档 ${isoShort(snap.mtimeMs)}${consistencyNote(snap.consistency)}`,
  ];
}

function registryOf(deps) {
  return typeof deps.renderers === 'object' && deps.renderers !== null ? deps.renderers : createRendererRegistry();
}

// ---------- 清单共享：逐身体探测 ----------

function probeBody(instanceId, body) {
  const base = { instance: instanceId, body: body.id, statePath: body.statePath };
  const snap = readBodySnapshot(body.statePath);
  if (!snap.ok) {
    return { record: { ...base, readError: { kind: snap.error.kind, message: snap.error.message } }, failed: true };
  }
  const checkpoint = snap.checkpoint;
  return {
    record: {
      ...base,
      active: checkpoint.active,
      schemaVersion: checkpoint.schemaVersion,
      simulatedSeconds: checkpoint.snapshot.simulatedSeconds,
      partsCount: Object.keys(checkpoint.snapshot.parts).length,
      mtimeMs: snap.mtimeMs,
      sizeBytes: snap.sizeBytes,
      consistency: snap.consistency,
    },
    failed: false,
  };
}

function bodySummaryLine(record) {
  if (record.readError) {
    const kindText = READ_KIND_TEXT[record.readError.kind] ?? record.readError.kind;
    return `${record.body}  存档${kindText}：${record.readError.message}`;
  }
  return `${record.body}  启停:${record.active ? '开' : '关'}  仿真 ${simText(record.simulatedSeconds)}`
    + ` · 存档 ${isoShort(record.mtimeMs)} · ${record.partsCount} 部位 · v${record.schemaVersion}`
    + consistencyNote(record.consistency);
}

// ---------- 各命令实现 ----------

function runInteractive(deps) {
  const tty = typeof deps.isTTY === 'object' && deps.isTTY !== null ? deps.isTTY : {};
  if (tty.stdin === true && tty.stdout === true) {
    // 只交接：由宿主装配 startTui 并负责终端与退出契约，本层零副作用
    return { exitCode: 0, stdout: '', stderr: '', enterInteractive: true };
  }
  return usageFailure('dsh body 裸命令仅在交互式终端进入界面；非交互环境请使用显式子命令');
}

function runAdd(cmd, deps) {
  const read = readInstances(deps);
  if (read.failure) return read.failure;
  const args = cmd.addArgs;
  if (findInstance(read.instances, args.id)) {
    return fail(2, `实例 ${JSON.stringify(args.id)} 已登记；修改登记请先 remove 再 add`);
  }
  const entry = { id: args.id, statePath: args.statePath };
  if (args.hostCwd !== undefined) entry.hostCwd = args.hostCwd;
  if (args.pathMappings !== undefined) entry.pathMappings = args.pathMappings;
  if (args.webUrl !== undefined) entry.webUrl = args.webUrl;
  try {
    deps.registry.addInstance(entry);
  } catch (error) {
    // 登记模型校验失败是目标参数错误（非法 id、非绝对路径、非法映射）→ 2，与重复登记同族；
    // 锁冲突/IO/文件层错误属内部错误 → 1。分流只看错误携带的 kind，不匹配消息文本。
    if (error && error.kind === 'invalid-entry') {
      return fail(2, `登记实例被拒绝：${messageOf(error)}`);
    }
    return fail(1, `登记实例失败：${messageOf(error)}`);
  }
  return pass(emitText([`已登记实例 ${args.id}`], columnsOf(deps)));
}

function runRemove(cmd, deps) {
  const read = readInstances(deps);
  if (read.failure) return read.failure;
  if (!findInstance(read.instances, cmd.instanceId)) {
    return fail(2, `未登记的实例 ${JSON.stringify(cmd.instanceId)}：remove 只动注册表，目标必须存在`);
  }
  try {
    deps.registry.removeInstance(cmd.instanceId);
  } catch (error) {
    return fail(1, `移除实例失败：${messageOf(error)}`);
  }
  return pass(emitText([`已移除实例 ${cmd.instanceId}`], columnsOf(deps)));
}

function runListBodies(cmd, deps) {
  const found = lookupInstance(deps, cmd.instanceId);
  if (found.failure) return found.failure;
  const listed = listBodies(found.instance);
  if (!listed.ok) {
    return fail(4, `无法枚举实例 ${JSON.stringify(cmd.instanceId)} 的身体（配置错误）：${listed.error.message}`);
  }
  const records = [];
  let worst = 0;
  for (const body of listed.bodies) {
    const probe = probeBody(cmd.instanceId, body);
    records.push(probe.record);
    if (probe.failed) worst = Math.max(worst, 3);
  }
  if (cmd.json) {
    return { exitCode: worst, stdout: emitJson(records), stderr: '' };
  }
  const width = columnsOf(deps);
  const lines = records.length === 0
    ? ['（该实例未配置任何身体）']
    : records.map((record) => bodySummaryLine(record));
  return { exitCode: worst, stdout: emitText(lines, width), stderr: '' };
}

function runListInstances(cmd, deps) {
  const read = readInstances(deps);
  if (read.failure) return read.failure;
  const rows = [];
  let worst = 0;
  for (const instance of read.instances) {
    const listed = listBodies(instance);
    if (!listed.ok) {
      // 定位枚举失败属配置错误 4；逐身体读档失败为 3——二者并存时最严重者聚合
      rows.push({
        instance: instance.id,
        statePath: instance.statePath,
        bodiesCount: null,
        bodies: [],
        readError: { kind: listed.error.kind, message: listed.error.message },
      });
      worst = Math.max(worst, 4);
      continue;
    }
    const bodies = [];
    for (const body of listed.bodies) {
      const probe = probeBody(instance.id, body);
      bodies.push(probe.record);
      if (probe.failed) worst = Math.max(worst, 3);
    }
    rows.push({ instance: instance.id, statePath: instance.statePath, bodiesCount: listed.bodies.length, bodies });
  }
  if (cmd.json) {
    return { exitCode: worst, stdout: emitJson(rows), stderr: '' };
  }
  const width = columnsOf(deps);
  const lines = [];
  if (rows.length === 0) {
    lines.push('（注册表为空：先用 add 登记实例根存档路径）');
  }
  for (const row of rows) {
    if (row.readError) {
      lines.push(`${row.instance}  定位失败（${row.readError.kind}）：${row.readError.message}`);
      continue;
    }
    lines.push(`${row.instance}  ${row.bodiesCount} 具身体 · ${row.statePath}`);
    for (const record of row.bodies) {
      lines.push(`  ${bodySummaryLine(record)}`);
    }
  }
  return { exitCode: worst, stdout: emitText(lines, width), stderr: '' };
}

function builtinPageId(pageId) {
  if (Object.hasOwn(BUILTIN_PAGES, pageId)) return pageId;
  if (Object.hasOwn(BUILTIN_ALIASES, pageId)) return BUILTIN_ALIASES[pageId];
  return null;
}

function resolveTargetBody(cmd, deps) {
  const found = lookupInstance(deps, cmd.instanceId);
  if (found.failure) return found;
  const located = locateBodyOrFail(found.instance, cmd.bodyId);
  if (located.failure) return located;
  // 先定位读档（3），页面配置（4）在其后——读档失败的页面错误永不越位
  const read = readSnapshotOrFail(located.statePath);
  if (read.failure) return read;
  return { instance: found.instance, statePath: located.statePath, snap: read.snap };
}

function projectItems(evaluated) {
  return evaluated.items.map((item) => {
    const entry = typeof item.entry === 'object' && item.entry !== null && !Array.isArray(item.entry) ? item.entry : null;
    const out = {};
    if (entry && typeof entry.pointer === 'string') out.pointer = entry.pointer;
    if (entry && typeof entry.label === 'string' && entry.label !== '') out.label = entry.label;
    if (item.status === 'found') {
      out.found = true;
      out.value = item.value;
    } else if (item.status === 'error') {
      out.found = false;
      out.error = typeof item.error === 'string' ? item.error : '条目无法求值';
    } else {
      out.found = false;
    }
    if (entry && Object.hasOwn(entry, 'visible')) out.visible = entry.visible;
    if (entry && typeof entry.group === 'string') out.group = entry.group;
    return out;
  });
}

function runPage(cmd, deps) {
  const target = resolveTargetBody(cmd, deps);
  if (target.failure) return target.failure;

  let pageId = cmd.pageId;
  let page;
  let itemErrors = null;
  const builtin = builtinPageId(pageId);
  if (builtin !== null) {
    pageId = builtin;
    page = BUILTIN_PAGES[builtin];
  } else {
    const loaded = deps.pageStore.load(pageId);
    if (!loaded.ok) {
      if (loaded.error.kind === 'not-found') {
        return fail(2, `页面 ${JSON.stringify(pageId)} 不存在（按 pages/ 文件名寻址，跨实例无静默回退）`);
      }
      return fail(4, `页面配置错误：${loaded.error.message}`);
    }
    page = loaded.page;
    // 单条非法不阻断整页但不得静默：T5 分列的 itemErrors 原样透传给输出层
    itemErrors = Array.isArray(loaded.itemErrors) && loaded.itemErrors.length > 0 ? loaded.itemErrors : null;
  }

  // 文本与 --json 共用同一份求值结果；隐藏条目照常求值输出
  const evaluated = evaluatePage(page, target.snap.checkpoint);
  if (cmd.json) {
    const out = {
      target: { instance: cmd.instanceId, body: cmd.bodyId, statePath: target.statePath },
      consistency: target.snap.consistency,
      mtimeMs: target.snap.mtimeMs,
      page: pageId,
      items: projectItems(evaluated),
    };
    if (itemErrors !== null) {
      out.itemErrors = itemErrors;
    }
    return pass(emitJson(out));
  }

  const width = columnsOf(deps);
  const rendered = renderEvaluatedPage(evaluated, { registry: registryOf(deps), width, hideInvisible: false });
  const title = typeof page.title === 'string' && page.title !== '' ? page.title : pageId;
  const lines = [
    ...targetHeader(cmd.instanceId, cmd.bodyId, target.statePath, target.snap),
    `页面：${title}（${pageId}）`,
  ];
  if (itemErrors !== null) {
    for (const issue of itemErrors) {
      lines.push(`配置警告 pages/${pageId}.json 条目 ${issue.item}：${issue.message}`);
    }
  }
  lines.push(...rendered.lines);
  return pass(emitText(lines, width));
}

function runBrowse(cmd, deps) {
  const target = resolveTargetBody(cmd, deps);
  if (target.failure) return target.failure;
  const checkpoint = target.snap.checkpoint;

  if (cmd.json) {
    return pass(emitJson({
      target: { instance: cmd.instanceId, body: cmd.bodyId, statePath: target.statePath },
      consistency: target.snap.consistency,
      mtimeMs: target.snap.mtimeMs,
      checkpoint,
    }));
  }

  const width = columnsOf(deps);
  const parts = checkpoint.snapshot.parts;
  const known = Object.keys(parts).filter((id) => Object.hasOwn(BUILTIN_ORGAN_CATALOG, id));
  const lines = [...targetHeader(cmd.instanceId, cmd.bodyId, target.statePath, target.snap)];
  if (known.length > 0) {
    lines.push('部位目录（未知部位按原始 id 显示）：');
    for (const id of known) {
      lines.push(`  ${id}：${BUILTIN_ORGAN_CATALOG[id].label}`);
    }
  }
  // 注入注册表缺 tree 时回退内置；tree 抛错如实归内部错误 1，不让异常冒出 runCommand
  const renderers = registryOf(deps);
  const treeRenderer = typeof renderers.tree === 'function' ? renderers.tree : createRendererRegistry().tree;
  let treeLines;
  try {
    treeLines = treeRenderer(checkpoint, {}, width);
  } catch (error) {
    return fail(1, `内部错误：browse 渲染失败（${messageOf(error)}）`);
  }
  if (!Array.isArray(treeLines)) {
    return fail(1, '内部错误：browse 渲染失败（tree 未返回文本行）');
  }
  lines.push(...treeLines);
  return pass(emitText(lines, width));
}

/**
 * 同步执行已解析命令。零进程副作用：输出全部经返回值交回宿主。
 * @param {object} cmd parseCommandArgv 的结果（含 error 时按用法错误落地）
 * @param {object} deps { registry, pageStore, isTTY, columns?, renderers?, env?, transport?, fetchImpl? }
 * @returns {{ exitCode: number, stdout: string, stderr: string, enterInteractive?: boolean } | Promise<{ exitCode: number, stdout: string, stderr: string }>}
 */
export function runCommand(cmd, deps = {}) {
  if (typeof cmd !== 'object' || cmd === null) {
    return usageFailure('内部错误：命令对象缺失');
  }
  if (typeof cmd.error === 'string') {
    return usageFailure(cmd.error);
  }
  switch (cmd.command) {
    case 'interactive':
      return runInteractive(deps);
    case 'add':
      return runAdd(cmd, deps);
    case 'remove':
      return runRemove(cmd, deps);
    case 'list-instances':
      return runListInstances(cmd, deps);
    case 'list-bodies':
      return runListBodies(cmd, deps);
    case 'page':
      return runPage(cmd, deps);
    case 'browse':
      return runBrowse(cmd, deps);
    case 'plugin':
      // R1 命令全程同步返回；plugin 在线命令是异步执行器，调用方需 await / Promise.resolve。
      return runPluginCommand(cmd, deps);
    default:
      return usageFailure(`未知命令 ${JSON.stringify(String(cmd.command))}`);
  }
}
