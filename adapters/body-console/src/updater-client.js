/**
 * dsh-body-updater 在线 RPC 客户端（宿主无关、零第三方依赖、同步工厂 + 异步调用）。
 *
 * 协议（与 adapters/dsh-updater 的 /dsh-body-updater 通道一致）：
 * - 鉴权：owner cookie 优先来自显式 cookie；否则用一次性 launch token 请求
 *   GET <baseUrl>/connect?token=<encodeURIComponent(token)>&interactions=none
 *   （严禁跟随 302；从 set-cookie 提取 dsh-auth-* 名值对作为后续 Cookie 头）。
 * - 调用：POST <baseUrl>/dsh-body-updater/<endpoint>，Header 含 content-type 与 cookie，
 *   Body 为 { type: 'client-request', rpcId, method: endpoint, payload }，
 *   响应须为 { type: 'server-response', rpcId, result }。
 * - 凭据只在内存中用于当次 HTTP 请求：不写盘、不进入错误消息、不进入返回值。
 * - 传输默认基于 node:http / node:https（不自动跟随重定向、显式 Host/Cookie 控制），
 *   也支持注入 transport({ url, method, headers, body }) 或 fetchImpl(url, options)
 *   便于单测零网络模拟。注入函数返回/响应形如 { status, headers, body }。
 */

import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';

export const RPC_CHANNEL = '/dsh-body-updater';
export const RPC_ENDPOINTS = Object.freeze(['status', 'preflight', 'update', 'importBaseline']);
const ENDPOINT_SET = new Set(RPC_ENDPOINTS);
const DEFAULT_TIMEOUT_MS = 180_000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/u;
const RAW_WHITESPACE_OR_CONTROL = /[\u0000-\u0020\u007f]/u;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 规范化并校验 http(s) 基地址：拒绝 userinfo、query/hash、空白/控制字符，
 * 去掉末尾多余斜杠（根路径保留为空，便于拼接 /connect 与 RPC 路径）。
 * 错误消息不回显原始 URL，避免把误写的 ?token=... 再带到终端/日志。
 * @param {unknown} raw
 * @param {{ label?: string }} [options]
 * @returns {{ ok: true, url: string } | { ok: false, error: string }}
 */
export function normalizeWebUrl(raw, { label = '--url' } = {}) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, error: `${label} 需要非空 http(s)://host:port 地址` };
  }
  if (RAW_WHITESPACE_OR_CONTROL.test(raw)) {
    return { ok: false, error: `${label} 不能包含空白或控制字符` };
  }
  if (raw.includes('\\')) {
    return { ok: false, error: `${label} 不能包含反斜杠` };
  }
  const schemeEnd = raw.indexOf('://');
  if (schemeEnd <= 0) {
    return { ok: false, error: `${label} 必须是 http:// 或 https:// 地址` };
  }
  const scheme = raw.slice(0, schemeEnd).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { ok: false, error: `${label} 只支持 http:// 或 https:// 地址` };
  }
  const afterScheme = raw.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/u);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes('@')) {
    return { ok: false, error: `${label} 不能包含 userinfo（禁止 user@host 形式）` };
  }
  if (raw.includes('?') || raw.includes('#')) {
    return { ok: false, error: `${label} 不能包含 query 或 hash（避免凭据随地址落盘或误传）` };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: `${label} 不是合法 URL` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `${label} 只支持 http:// 或 https:// 地址` };
  }
  if (!parsed.hostname) {
    return { ok: false, error: `${label} 缺少主机名` };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: `${label} 不能包含 userinfo（禁止 user@host 形式）` };
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, error: `${label} 不能包含 query 或 hash（避免凭据随地址落盘或误传）` };
  }
  const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/u, '');
  return { ok: true, url: `${parsed.protocol}//${parsed.host}${pathname}` };
}

/**
 * 校验 cookie/token 值：非空、不含控制字符（防止头部注入）。不返回/回显原值。
 * @param {unknown} value
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}
 */
export function validateCredentialValue(value) {
  if (typeof value !== 'string') {
    return { ok: false, error: '凭据必须是非空字符串' };
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return { ok: false, error: '凭据不能为空' };
  }
  if (CONTROL_CHARS.test(trimmed)) {
    return { ok: false, error: '凭据不能包含控制字符' };
  }
  return { ok: true, value: trimmed };
}

function normalizeResponse(raw) {
  if (!isPlainObject(raw)) throw new Error('响应不是对象');
  const status = Number.isInteger(raw.status)
    ? raw.status
    : (Number.isInteger(raw.statusCode) ? raw.statusCode : null);
  if (status === null) throw new Error('响应缺少状态码');
  let body = raw.body;
  if (body === undefined && typeof raw.text === 'string') body = raw.text;
  if (body === undefined && typeof raw.text === 'function') body = raw.text();
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (body === undefined || body === null) body = '';
  return { status, headers: raw.headers ?? {}, body: typeof body === 'string' ? body : String(body) };
}

function extractSetCookies(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    try {
      const list = headers.getSetCookie();
      if (Array.isArray(list)) return list.filter((value) => typeof value === 'string');
    } catch {
      // fall through to generic header readers
    }
  }
  if (Array.isArray(headers)) {
    const out = [];
    for (const entry of headers) {
      if (Array.isArray(entry) && entry.length >= 2 && String(entry[0]).toLowerCase() === 'set-cookie') {
        out.push(String(entry[1]));
      }
    }
    return out;
  }
  if (typeof headers.forEach === 'function') {
    const out = [];
    headers.forEach((value, key) => {
      if (String(key).toLowerCase() !== 'set-cookie') return;
      if (Array.isArray(value)) for (const item of value) out.push(String(item));
      else if (value !== undefined && value !== null) out.push(String(value));
    });
    return out;
  }
  if (typeof headers === 'object') {
    const out = [];
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== 'set-cookie') continue;
      if (Array.isArray(value)) for (const item of value) out.push(String(item));
      else if (value !== undefined && value !== null) out.push(String(value));
    }
    return out;
  }
  return [];
}

function safeDisplayUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '请求地址';
  }
}

function summarizeBody(body) {
  return String(body ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ')
    .trim()
    .slice(0, 200);
}

function redact(text, secret) {
  if (typeof secret !== 'string' || secret === '') return text;
  let out = String(text).split(secret).join('***');
  let encoded = null;
  try {
    encoded = encodeURIComponent(secret);
  } catch {
    encoded = null;
  }
  if (encoded && encoded !== secret) {
    out = out.split(encoded).join('***');
  }
  return out;
}

function httpRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const mod = target.protocol === 'https:' ? https : http;
    const reqHeaders = { ...headers };
    if (!Object.keys(reqHeaders).some((key) => key.toLowerCase() === 'host')) {
      reqHeaders.host = target.host;
    }
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    let req;
    try {
      req = mod.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method,
        headers: reqHeaders,
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', fail);
      });
    } catch (error) {
      fail(error);
      return;
    }
    req.on('error', fail);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        const error = new Error(`请求超时（${timeoutMs}ms）`);
        error.code = 'ETIMEDOUT';
        req.destroy(error);
      });
    }
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

async function fetchRequest(fetchImpl, { url, method = 'GET', headers = {}, body = null } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers,
    ...(body !== null && body !== undefined ? { body } : {}),
    redirect: 'manual',
  });
  if (!res || typeof res !== 'object') throw new Error('fetch 响应不是对象');
  let text = '';
  if (typeof res.text === 'function') text = await res.text();
  else if (typeof res.body === 'string') text = res.body;
  else if (Buffer.isBuffer(res.body)) text = res.body.toString('utf8');
  return {
    status: Number.isInteger(res.status) ? res.status : 0,
    headers: res.headers ?? {},
    body: typeof text === 'string' ? text : String(text),
  };
}

/**
 * 创建当次命令使用的 RPC 客户端。cookie/token 只保存在闭包内存中。
 * @param {{
 *   baseUrl: string,
 *   cookie?: string,
 *   token?: string,
 *   transport?: Function,
 *   fetchImpl?: Function,
 *   timeoutMs?: number,
 * }} options
 * @returns {{
 *   baseUrl: string,
 *   authenticate: () => Promise<{ ok: true, cookie: string } | { ok: false, error: object }>,
 *   call: (endpoint: string, payload?: object) => Promise<{ ok: true, value: unknown } | { ok: false, error: object }>,
 * }}
 */
export function createUpdaterClient(options = {}) {
  if (!isPlainObject(options)) throw new TypeError('createUpdaterClient: options 必须是对象');
  const normalized = normalizeWebUrl(options.baseUrl, { label: 'baseUrl' });
  if (!normalized.ok) throw new TypeError(normalized.error);
  const baseUrl = normalized.url;
  let baseHost;
  try {
    baseHost = new URL(baseUrl).host;
  } catch {
    baseHost = '';
  }
  let explicitCookie;
  if (options.cookie !== undefined && options.cookie !== null && options.cookie !== '') {
    const checked = validateCredentialValue(options.cookie);
    if (!checked.ok) throw new TypeError(`cookie 非法：${checked.error}`);
    explicitCookie = checked.value;
  }
  let token;
  if (options.token !== undefined && options.token !== null && options.token !== '') {
    const checked = validateCredentialValue(options.token);
    if (!checked.ok) throw new TypeError(`token 非法：${checked.error}`);
    token = checked.value;
  }
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;
  const transport = typeof options.transport === 'function'
    ? (request) => options.transport(request)
    : typeof options.fetchImpl === 'function'
      ? (request) => fetchRequest(options.fetchImpl, request)
      : (request) => httpRequest({ ...request, timeoutMs });
  let cachedCookie = null;

  async function send(request) {
    try {
      const raw = await transport({ ...request, headers: { host: baseHost, ...request.headers } });
      return { ok: true, response: normalizeResponse(raw) };
    } catch (error) {
      const message = redact(messageOf(error), token);
      return {
        ok: false,
        error: {
          code: 'updater-request-failed',
          message: `请求 ${request.method ?? 'GET'} ${safeDisplayUrl(request.url)} 失败：${message}`,
          kind: 'transport',
          exitCode: 1,
          details: {},
        },
      };
    }
  }

  function errorResult(code, message, { kind = 'rpc', exitCode = 1, details = {} } = {}) {
    return { ok: false, error: { code, message, kind, exitCode, details } };
  }

  async function authenticate() {
    if (cachedCookie !== null) return { ok: true, cookie: cachedCookie };
    if (explicitCookie !== undefined) {
      cachedCookie = explicitCookie;
      return { ok: true, cookie: cachedCookie };
    }
    if (token === undefined) {
      return errorResult(
        'updater-auth-missing',
        '未提供 owner 凭据：需要 --cookie/DSH_OWNER_COOKIE 或 --token/DSH_LAUNCH_TOKEN',
        { kind: 'config', exitCode: 2 },
      );
    }
    const connectUrl = `${baseUrl}/connect?token=${encodeURIComponent(token)}&interactions=none`;
    const sent = await send({
      url: connectUrl,
      method: 'GET',
      headers: { accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
      body: null,
    });
    if (!sent.ok) return sent;
    const { response } = sent;
    if (response.status === 401 || response.status === 403 || response.status >= 400) {
      return errorResult(
        'updater-auth-failed',
        `owner 鉴权失败：GET /connect 返回 HTTP ${response.status}`,
        { kind: 'auth', exitCode: 1, details: { status: response.status } },
      );
    }
    const pairs = [];
    for (const rawCookie of extractSetCookies(response.headers)) {
      const first = String(rawCookie).split(';', 1)[0].trim();
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (!name.startsWith('dsh-auth-')) continue;
      pairs.push(`${name}=${value}`);
    }
    if (pairs.length === 0) {
      return errorResult(
        'updater-auth-failed',
        `owner 鉴权失败：GET /connect 返回 HTTP ${response.status} 但未提供 dsh-auth-* cookie`,
        { kind: 'auth', exitCode: 1, details: { status: response.status } },
      );
    }
    cachedCookie = pairs.join('; ');
    return { ok: true, cookie: cachedCookie };
  }

  async function call(endpoint, payload = {}) {
    if (typeof endpoint !== 'string' || !ENDPOINT_SET.has(endpoint)) {
      return errorResult(
        'updater-unknown-endpoint',
        `未知的 dsh-body-updater 端点：${String(endpoint)}`,
        { kind: 'usage', exitCode: 2 },
      );
    }
    if (payload !== null && payload !== undefined && !isPlainObject(payload)) {
      return errorResult('updater-bad-request', 'RPC payload 必须是 JSON 对象', { kind: 'usage', exitCode: 2 });
    }
    const auth = await authenticate();
    if (!auth.ok) return auth;
    const rpcId = randomUUID();
    const rpcUrl = `${baseUrl}${RPC_CHANNEL}/${endpoint}`;
    const body = JSON.stringify({
      type: 'client-request',
      rpcId,
      method: endpoint,
      payload: payload ?? {},
    });
    const sent = await send({
      url: rpcUrl,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        cookie: auth.cookie,
      },
      body,
    });
    if (!sent.ok) return sent;
    const { response } = sent;
    if (response.status !== 200) {
      const snippet = summarizeBody(response.body);
      return errorResult(
        `updater-http-${response.status}`,
        `更新协调者返回 HTTP ${response.status}${snippet ? `：${snippet}` : ''}`,
        { kind: 'rpc', exitCode: 1, details: { status: response.status } },
      );
    }
    let envelope;
    try {
      envelope = JSON.parse(response.body || 'null');
    } catch {
      return errorResult('updater-invalid-response', '更新协调者响应不是合法 JSON', { kind: 'response' });
    }
    if (!isPlainObject(envelope)
      || envelope.type !== 'server-response'
      || typeof envelope.rpcId !== 'string'
      || envelope.rpcId !== rpcId
      || !isPlainObject(envelope.result)) {
      return errorResult(
        'updater-invalid-response',
        '更新协调者响应不是匹配的 server-response 封装',
        { kind: 'response' },
      );
    }
    const { result } = envelope;
    if (result.ok !== true) {
      const error = isPlainObject(result.error) ? result.error : {};
      const code = typeof error.code === 'string' && error.code ? error.code : 'updater-rpc-failed';
      const message = typeof error.message === 'string' && error.message
        ? error.message
        : '更新协调者 RPC 调用失败';
      return errorResult(code, message, {
        kind: 'rpc',
        exitCode: 1,
        details: isPlainObject(error.details) ? error.details : {},
      });
    }
    return { ok: true, value: result.value ?? null };
  }

  return { baseUrl, authenticate, call };
}

export { extractSetCookies };
