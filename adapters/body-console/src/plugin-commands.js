/**
 * `dsh body plugin ...` 命令执行（异步在线控制面：status / preflight / update / import-baseline）。
 *
 * - 连接地址优先 --url > DSH_WEB_URL > --instance 登记项的 webUrl（缺失/非法按用法/配置错误 2 或 4）。
 * - 鉴权凭据优先 --cookie > DSH_OWNER_COOKIE > --token / DSH_LAUNCH_TOKEN（token 经 /connect 换 cookie）；
 *   凭据只在内存中用于当次 HTTP 请求，绝不写入磁盘或输出。
 * - 退出码：status 成功 0；preflight 仅 ok===true 为 0；update/import-baseline 仅 outcome==='succeeded' 为 0；
 *   业务拒绝/回退与传输/RPC 错误为 1；用法/配置/缺凭据为 2；注册表/配置损坏为 4。
 */

import { randomUUID } from 'node:crypto';

import {
  createUpdaterClient,
  normalizeWebUrl,
  validateCredentialValue,
} from './updater-client.js';
import {
  formatImportBaselineLines,
  formatPreflightLines,
  formatStatusLines,
  formatUpdateLines,
} from './plugin-format.js';
import { stripControlSequences, truncateToWidth } from './text-safe.js';

const PLUGIN_USAGE = `用法：
  dsh body plugin status [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
  dsh body plugin preflight --version <bundleId> [--allow-backfill] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
  dsh body plugin update --version <bundleId> [--allow-backfill] [--import-baseline] [--op-id <opId>] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]
  dsh body plugin import-baseline [--op-id <opId>] [--instance <id>] [--url <url>] [--token <tok> | --cookie <ck>] [--json]`;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function columnsOf(deps) {
  const raw = typeof deps.columns === 'function' ? deps.columns() : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 80;
}

function fail(exitCode, stderr) {
  const text = stripControlSequences(stderr);
  return { exitCode, stdout: '', stderr: text.endsWith('\n') ? text : `${text}\n` };
}

function usageFailure(message) {
  return fail(2, `用法错误：${message}\n\n${PLUGIN_USAGE}`);
}

function emitText(lines, width) {
  const safe = lines.map((line) => truncateToWidth(stripControlSequences(line), width));
  return `${safe.join('\n')}\n`;
}

function emitJson(data) {
  return `${JSON.stringify(data, null, 2).replace(/[\u007f-\u009f]/gu, (ch) => `\\u${ch.codePointAt(0).toString(16).padStart(4, '0')}`)}\n`;
}

function environmentOf(deps) {
  return isRecord(deps.env) ? deps.env : (process.env ?? {});
}

function resolveInstanceWebUrl(instanceId, deps) {
  let instances;
  try {
    instances = deps.registry?.listInstances?.();
  } catch (error) {
    return {
      exitCode: 4,
      message: `实例注册表无法读取（配置错误，请检查 instances.json）：${messageOf(error)}`,
    };
  }
  if (!Array.isArray(instances)) {
    return {
      exitCode: 4,
      message: '实例注册表无法读取（配置错误）：listInstances 未返回数组',
    };
  }
  const seen = new Set();
  for (const entry of instances) {
    const id = isRecord(entry) ? entry.id : undefined;
    if (typeof id !== 'string') continue;
    if (seen.has(id)) {
      return {
        exitCode: 4,
        message: `实例注册表配置错误：id ${JSON.stringify(id)} 重复登记，先修正 instances.json`,
      };
    }
    seen.add(id);
  }
  const entry = instances.find((item) => isRecord(item) && item.id === instanceId);
  if (!entry) {
    return {
      exitCode: 2,
      message: `未登记的实例 ${JSON.stringify(instanceId)}：跨实例无静默回退，先用 list instances 核对登记或显式提供 --url`,
    };
  }
  if (typeof entry.webUrl !== 'string' || entry.webUrl === '') {
    return {
      exitCode: 2,
      message: `实例 ${JSON.stringify(instanceId)} 未登记 webUrl：请显式提供 --url 或环境变量 DSH_WEB_URL`,
    };
  }
  const normalized = normalizeWebUrl(entry.webUrl, { label: `实例 ${JSON.stringify(instanceId)} 的 webUrl` });
  if (!normalized.ok) {
    return {
      exitCode: 4,
      message: `实例注册表配置错误：${normalized.error}`,
    };
  }
  return { url: normalized.url };
}

function resolveBaseUrl(cmd, deps, env) {
  if (typeof cmd.url === 'string' && cmd.url !== '') {
    const normalized = normalizeWebUrl(cmd.url, { label: '--url' });
    if (!normalized.ok) return { error: { exitCode: 2, message: normalized.error } };
    return { url: normalized.url };
  }
  const envUrl = env.DSH_WEB_URL;
  if (typeof envUrl === 'string' && envUrl.trim() !== '') {
    const normalized = normalizeWebUrl(envUrl.trim(), { label: '环境变量 DSH_WEB_URL' });
    if (!normalized.ok) return { error: { exitCode: 2, message: `环境变量 DSH_WEB_URL 非法：${normalized.error}` } };
    return { url: normalized.url };
  }
  if (typeof cmd.instanceId === 'string' && cmd.instanceId !== '') {
    const resolved = resolveInstanceWebUrl(cmd.instanceId, deps);
    if (resolved.exitCode !== undefined) return { error: resolved };
    return { url: resolved.url };
  }
  return {
    error: {
      exitCode: 2,
      message: '缺少连接地址：请提供 --url <http(s)://host:port>、环境变量 DSH_WEB_URL，或 --instance <登记了 webUrl 的实例>',
    },
  };
}

function resolveAuth(cmd, env) {
  if (typeof cmd.cookie === 'string') {
    const checked = validateCredentialValue(cmd.cookie);
    if (!checked.ok) return { error: `--cookie 非法：${checked.error}` };
    return { cookie: checked.value };
  }
  const envCookie = env.DSH_OWNER_COOKIE;
  if (typeof envCookie === 'string' && envCookie.trim() !== '') {
    const checked = validateCredentialValue(envCookie);
    if (!checked.ok) return { error: `环境变量 DSH_OWNER_COOKIE 非法：${checked.error}` };
    return { cookie: checked.value };
  }
  if (typeof cmd.token === 'string') {
    const checked = validateCredentialValue(cmd.token);
    if (!checked.ok) return { error: `--token 非法：${checked.error}` };
    return { token: checked.value };
  }
  const envToken = env.DSH_LAUNCH_TOKEN;
  if (typeof envToken === 'string' && envToken.trim() !== '') {
    const checked = validateCredentialValue(envToken);
    if (!checked.ok) return { error: `环境变量 DSH_LAUNCH_TOKEN 非法：${checked.error}` };
    return { token: checked.value };
  }
  return {
    error: '缺少 owner 凭据：请提供 --cookie/DSH_OWNER_COOKIE 或 --token/DSH_LAUNCH_TOKEN',
  };
}

function renderClientFailure(error, json) {
  const code = isRecord(error) && typeof error.code === 'string' && error.code
    ? error.code
    : 'updater-request-failed';
  const message = isRecord(error) && typeof error.message === 'string' && error.message
    ? error.message
    : '插件更新请求失败';
  const exitCode = isRecord(error) && error.exitCode === 2 ? 2 : 1;
  const details = isRecord(error?.details) && Object.keys(error.details).length > 0
    ? error.details
    : undefined;
  const diagnostic = `${stripControlSequences(`插件更新请求失败（${code}）：${message}`)}\n`;
  if (json) {
    const payload = { ok: false, error: { code, message, ...(details ? { details } : {}) } };
    return { exitCode, stdout: emitJson(payload), stderr: diagnostic };
  }
  return { exitCode, stdout: '', stderr: diagnostic };
}

function buildRequest(cmd) {
  switch (cmd.action) {
    case 'status':
      return { endpoint: 'status', payload: {} };
    case 'preflight':
      return {
        endpoint: 'preflight',
        payload: { bundleId: cmd.version, allowBackfill: cmd.allowBackfill === true },
      };
    case 'update': {
      const opId = typeof cmd.opId === 'string' && cmd.opId !== '' ? cmd.opId : randomUUID();
      return {
        endpoint: 'update',
        opId,
        payload: {
          opId,
          bundleId: cmd.version,
          allowBackfill: cmd.allowBackfill === true,
          importBaseline: cmd.importBaseline === true,
        },
      };
    }
    case 'import-baseline': {
      const opId = typeof cmd.opId === 'string' && cmd.opId !== '' ? cmd.opId : randomUUID();
      return { endpoint: 'importBaseline', opId, payload: { opId } };
    }
    default:
      return null;
  }
}

function outcomeExitCode(action, value) {
  if (action === 'status') return 0;
  if (action === 'preflight') return isRecord(value) && value.ok === true ? 0 : 1;
  if (action === 'import-baseline' && isRecord(value) && value.outcome === undefined) {
    return value.ok === true ? 0 : 1;
  }
  return isRecord(value) && value.outcome === 'succeeded' ? 0 : 1;
}

function formatValueLines(action, value, { bundleId, opId } = {}) {
  if (action === 'status') return formatStatusLines(value);
  if (action === 'preflight') return formatPreflightLines(value, { bundleId });
  if (action === 'update') return formatUpdateLines(value, { bundleId, opId });
  return formatImportBaselineLines(value, { opId });
}

/**
 * 执行已解析的 plugin 命令。返回 { exitCode, stdout, stderr }；不写文件、不调用 process.exit。
 * @param {object} cmd parseCommandArgv 产生的 plugin 命令对象
 * @param {object} deps { registry?, env?, transport?, fetchImpl?, columns? }
 */
export async function runPluginCommand(cmd, deps = {}) {
  if (!isRecord(cmd) || cmd.command !== 'plugin') {
    return usageFailure('plugin 命令对象缺失');
  }
  const request = buildRequest(cmd);
  if (!request) {
    return usageFailure(`未知 plugin 子命令 ${JSON.stringify(String(cmd.action))}`);
  }
  const env = environmentOf(deps);
  const target = resolveBaseUrl(cmd, deps, env);
  if (target.error) {
    return target.error.exitCode === 4
      ? fail(4, `配置错误：${target.error.message}`)
      : usageFailure(target.error.message);
  }
  const auth = resolveAuth(cmd, env);
  if (auth.error) {
    return usageFailure(auth.error);
  }
  const transport = typeof deps.transport === 'function'
    ? deps.transport
    : (typeof deps.updaterTransport === 'function' ? deps.updaterTransport : undefined);
  const fetchImpl = typeof deps.fetchImpl === 'function'
    ? deps.fetchImpl
    : (typeof deps.updaterFetchImpl === 'function' ? deps.updaterFetchImpl : undefined);
  let client;
  try {
    client = createUpdaterClient({
      baseUrl: target.url,
      ...(auth.cookie !== undefined ? { cookie: auth.cookie } : { token: auth.token }),
      ...(transport ? { transport } : {}),
      ...(fetchImpl && !transport ? { fetchImpl } : {}),
      ...(Number.isFinite(deps.updaterTimeoutMs) ? { timeoutMs: deps.updaterTimeoutMs } : {}),
    });
  } catch (error) {
    return usageFailure(`无法创建更新客户端：${messageOf(error)}`);
  }

  let result;
  try {
    result = await client.call(request.endpoint, request.payload);
  } catch (error) {
    result = {
      ok: false,
      error: {
        code: 'updater-client-error',
        message: messageOf(error),
        exitCode: 1,
        details: {},
      },
    };
  }
  if (!result.ok) {
    return renderClientFailure(result.error, cmd.json === true);
  }
  const value = result.value;
  const exitCode = outcomeExitCode(cmd.action, value);
  if (cmd.json === true) {
    return { exitCode, stdout: emitJson(value), stderr: '' };
  }
  const lines = formatValueLines(cmd.action, value, {
    bundleId: cmd.version,
    opId: request.opId,
  });
  return { exitCode, stdout: emitText(lines, columnsOf(deps)), stderr: '' };
}
