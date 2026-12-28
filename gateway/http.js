import { once } from 'node:events';
import { createServer } from 'node:http';
import { isPlainObject as isRecord } from '../json-safe.js';

export const host = '127.0.0.1';
const maxBodyBytes = 64 * 1024;
const defaultWriteFreezeReason = 'Body Gateway writes are frozen for plugin update';

function isWriteFrozenRoute(pathname) {
  return pathname === '/actions'
    || pathname === '/bind'
    || pathname === '/unbind'
    || pathname === '/tick'
    || pathname === '/notifications/ack'
    || pathname === '/notifications/receipt';
}

function reply(response, status, value, extraHeaders = {}) {
  if (response.headersSent || response.destroyed) return;
  let body;
  try {
    body = JSON.stringify(value) ?? 'null';
  } catch {
    status = 500;
    body = JSON.stringify({ error: 'Gateway failed to serialize the response' });
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  response.end(body);
}

function replyJsonBuffer(response, status, body, extraHeaders = {}) {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  response.end(body);
}

function methodNotAllowed(response, allow) {
  return reply(response, 405, { error: 'Method not allowed' }, { allow });
}

export function createBodyHttpServer({
  isReady,
  getSnapshot,
  getStateJson = null,
  getRetiredParts = () => ({}),
  getNotifications,
  getReceipt,
  getHealth,
  getSchema,
  getSchemaJson = null,
  getGraph,
  getGraphJson = null,
  getConfig,
  getConfigJson = null,
  getCapabilities,
  listActions,
  listActionsJson = null,
  enqueue,
  ackNotification,
  confirmNotificationInserted,
  getStateHistory,
  getStateHistoryJson = null,
  getNotificationHistory,
  bindSession,
  unbindSession,
  isWriteFrozen = () => false,
  getWriteFreezeReason = () => null,
  getBuildInfo = () => null,
  tick = null,
}) {
  async function readJsonBody(request, { allowEmpty = false } = {}) {
    const type = String(request.headers['content-type'] ?? '');
    const isJson = /^application\/json\s*(;|$)/i.test(type);
    if (!isJson && !allowEmpty) {
      request.resume();
      const error = new Error('Expected application/json');
      error.statusCode = 415;
      throw error;
    }
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      request.resume();
      const error = new Error('Body too large');
      error.statusCode = 413;
      throw error;
    }
    request.setEncoding('utf8');
    let contents = '';
    for await (const chunk of request) {
      contents += chunk;
      if (Buffer.byteLength(contents, 'utf8') > maxBodyBytes) {
        request.resume();
        const error = new Error('Body too large');
        error.statusCode = 413;
        throw error;
      }
    }
    if (allowEmpty && contents === '') return {};
    if (!isJson) {
      const error = new Error('Expected application/json');
      error.statusCode = 415;
      throw error;
    }
    try {
      return JSON.parse(contents);
    } catch {
      const error = new Error('Expected a JSON object');
      error.statusCode = 400;
      throw error;
    }
  }

  function checkRequest(request) {
    const address = server.address();
    if (!address) {
      return { statusCode: 503, body: { error: 'Body Gateway is stopping' } };
    }
    const { port } = address;
    const hostHeader = request.headers.host;
    const allowedHosts = new Set([
      `127.0.0.1:${port}`,
      `localhost:${port}`,
    ]);
    if (!hostHeader || !allowedHosts.has(hostHeader)) {
      return { statusCode: 403, body: { error: 'Unexpected Host header' } };
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.origin !== undefined) {
      const allowedOrigins = new Set([
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`,
      ]);
      if (!allowedOrigins.has(request.headers.origin)) {
        return { statusCode: 403, body: { error: 'Unexpected Origin' } };
      }
    }
    return null;
  }

  async function handleActionPost(request, response) {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      return reply(response, error.statusCode ?? 400, { error: error.message });
    }
    if (!isRecord(payload)) {
      return reply(response, 400, { error: 'Expected a JSON object' });
    }
    const result = enqueue(payload);
    return reply(response, result.statusCode, result.body);
  }

  async function handleAckPost(request, response) {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      return reply(response, error.statusCode ?? 400, { error: error.message });
    }
    if (!isRecord(payload) || typeof payload.id !== 'string' || !payload.id) {
      return reply(response, 400, { error: 'Expected a nonempty id' });
    }
    const meta = {};
    if (typeof payload.messageId === 'string' && payload.messageId) {
      meta.messageId = payload.messageId;
    }
    if (Number.isSafeInteger(payload.insertedAtWallTimeMs) && payload.insertedAtWallTimeMs >= 0) {
      meta.insertedAtWallTimeMs = payload.insertedAtWallTimeMs;
    }
    try {
      return reply(response, 200, ackNotification(payload.id, meta));
    } catch (error) {
      if (error?.statusCode === 503 || error?.statusCode === 409) {
        return reply(response, error.statusCode, {
          error: error.message,
          ...(typeof error.code === 'string' ? { code: error.code } : {}),
        });
      }
      throw error;
    }
  }

  async function handleReceiptPost(request, response) {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      return reply(response, error.statusCode ?? 400, { error: error.message });
    }
    if (!isRecord(payload)) {
      return reply(response, 400, { error: 'Expected a JSON object' });
    }
    const hasMessageId = typeof payload.messageId === 'string' && payload.messageId.length > 0;
    const hasNotificationId = typeof payload.notificationId === 'string' && payload.notificationId.length > 0;
    if (!hasMessageId && !hasNotificationId) {
      return reply(response, 400, { error: 'Expected a nonempty messageId or notificationId' });
    }
    if (typeof confirmNotificationInserted !== 'function') {
      return reply(response, 501, { error: 'Notification receipts are not supported' });
    }
    const insertedAtWallTimeMs = Number.isSafeInteger(payload.insertedAtWallTimeMs) && payload.insertedAtWallTimeMs >= 0
      ? payload.insertedAtWallTimeMs
      : null;
    try {
      return reply(response, 200, confirmNotificationInserted({
        messageId: hasMessageId ? payload.messageId : null,
        notificationId: hasNotificationId ? payload.notificationId : null,
        insertedAtWallTimeMs,
      }));
    } catch (error) {
      if (error?.statusCode === 503 || error?.statusCode === 409) {
        return reply(response, error.statusCode, {
          error: error.message,
          ...(typeof error.code === 'string' ? { code: error.code } : {}),
        });
      }
      throw error;
    }
  }

  function parseHistoryLimit(url) {
    const raw = url.searchParams.get('limit');
    if (raw === null) return undefined;
    if (!/^[1-9]\d*$/.test(raw)) {
      const error = new Error('Expected limit to be a positive integer');
      error.statusCode = 400;
      throw error;
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      const error = new Error('Expected limit to be a positive integer');
      error.statusCode = 400;
      throw error;
    }
    return parsed;
  }

  async function handleBindPost(request, response) {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      return reply(response, error.statusCode ?? 400, { error: error.message });
    }
    if (!isRecord(payload) || typeof payload.sessionId !== 'string' || !payload.sessionId.trim()) {
      return reply(response, 400, { error: 'Expected a nonempty sessionId' });
    }
    if (typeof bindSession !== 'function') {
      return reply(response, 501, { error: 'Binding is not supported' });
    }
    try {
      const result = await bindSession(payload.sessionId.trim());
      return reply(response, 200, result);
    } catch (error) {
      if (error?.statusCode === 409 || error?.statusCode === 503) {
        return reply(response, error.statusCode, {
          ok: false,
          error: error.message,
          ...(typeof error.code === 'string' ? { code: error.code } : {}),
        });
      }
      throw error;
    }
  }

  async function handleUnbindPost(request, response) {
    let payload;
    try {
      payload = await readJsonBody(request, { allowEmpty: true });
    } catch (error) {
      return reply(response, error.statusCode ?? 400, { error: error.message });
    }
    if (!isRecord(payload)) {
      return reply(response, 400, { error: 'Expected a JSON object' });
    }
    if (payload.sessionId !== undefined && (typeof payload.sessionId !== 'string' || !payload.sessionId.trim())) {
      return reply(response, 400, { error: 'Expected a nonempty sessionId' });
    }
    if (typeof unbindSession !== 'function') {
      return reply(response, 501, { error: 'Binding is not supported' });
    }
    try {
      const result = await unbindSession(payload.sessionId?.trim());
      return reply(response, 200, result);
    } catch (error) {
      if (error?.statusCode === 409 || error?.statusCode === 503) {
        return reply(response, error.statusCode, {
          ok: false,
          error: error.message,
          ...(typeof error.code === 'string' ? { code: error.code } : {}),
        });
      }
      throw error;
    }
  }

  async function handleRequest(request, response) {
    const denied = checkRequest(request);
    if (denied) {
      request.resume();
      return reply(response, denied.statusCode, denied.body);
    }
    if (!isReady()) return reply(response, 503, { error: 'Body Gateway is starting', starting: true });

    let parsedUrl;
    try {
      parsedUrl = new URL(request.url, `http://${host}`);
    } catch {
      return reply(response, 400, { error: 'Invalid request URL' });
    }
    const { pathname } = parsedUrl;

    if (request.method === 'POST' && isWriteFrozen() && isWriteFrozenRoute(pathname)) {
      request.resume();
      return reply(response, 503, {
        error: getWriteFreezeReason() || defaultWriteFreezeReason,
        code: 'DSH_WRITE_FROZEN',
      });
    }

    if (pathname === '/health') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      const health = getHealth(server.address().port);
      const buildInfo = health?.buildInfo
        ?? (typeof getBuildInfo === 'function' ? getBuildInfo() : null);
      return reply(response, 200, {
        ...(isRecord(health) ? health : {}),
        buildInfo,
        writeFrozen: Boolean(isWriteFrozen()),
      });
    }
    if (pathname === '/bind') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      return handleBindPost(request, response);
    }
    if (pathname === '/unbind') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      return handleUnbindPost(request, response);
    }
    if (pathname === '/state') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      const includeFrozenParam = parsedUrl.searchParams.get('includeFrozen');
      const includeFrozen = includeFrozenParam === '1' || includeFrozenParam === 'true';
      if (typeof getStateJson === 'function') {
        const rawJson = getStateJson({ includeFrozen });
        if (rawJson !== null) return replyJsonBuffer(response, 200, rawJson);
      }
      if (includeFrozen) {
        return reply(response, 200, { ...getSnapshot(), retiredParts: getRetiredParts() });
      }
      return reply(response, 200, getSnapshot());
    }
    if (pathname === '/schema') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      if (typeof getSchema !== 'function') {
        return reply(response, 501, { error: 'Schema is not supported' });
      }
      if (typeof getSchemaJson === 'function') {
        const rawJson = getSchemaJson();
        if (rawJson !== null) return replyJsonBuffer(response, 200, rawJson);
      }
      return reply(response, 200, getSchema());
    }
    if (pathname === '/graph') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      if (typeof getGraph !== 'function') {
        return reply(response, 501, { error: 'Dependency graph is not supported' });
      }
      if (typeof getGraphJson === 'function') {
        const rawJson = getGraphJson();
        if (rawJson !== null) return replyJsonBuffer(response, 200, rawJson);
      }
      return reply(response, 200, getGraph());
    }
    if (pathname === '/config') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      if (typeof getConfig !== 'function') {
        return reply(response, 501, { error: 'Config is not supported' });
      }
      if (typeof getConfigJson === 'function') {
        const rawJson = getConfigJson();
        if (rawJson !== null) return replyJsonBuffer(response, 200, rawJson);
      }
      return reply(response, 200, getConfig());
    }
    if (pathname === '/capabilities') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      return reply(response, 200, getCapabilities());
    }
    if (pathname === '/notifications') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      return reply(response, 200, getNotifications());
    }
    if (pathname === '/notifications/ack') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      return handleAckPost(request, response);
    }
    if (pathname === '/notifications/receipt') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      return handleReceiptPost(request, response);
    }
    if (pathname === '/logs/state') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      if (typeof getStateHistory !== 'function') {
        return reply(response, 501, { error: 'State logs are not supported' });
      }
      try {
        const limit = parseHistoryLimit(parsedUrl);
        if (typeof getStateHistoryJson === 'function') {
          const rawJson = getStateHistoryJson({ limit });
          if (rawJson !== null) {
            return replyJsonBuffer(response, 200, rawJson);
          }
        }
        return reply(response, 200, { entries: getStateHistory({ limit }) });
      } catch (error) {
        return reply(response, error.statusCode ?? 400, { error: error.message });
      }
    }
    if (pathname === '/logs/notifications') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      if (typeof getNotificationHistory !== 'function') {
        return reply(response, 501, { error: 'Notification logs are not supported' });
      }
      try {
        return reply(response, 200, { entries: getNotificationHistory({ limit: parseHistoryLimit(parsedUrl) }) });
      } catch (error) {
        return reply(response, error.statusCode ?? 400, { error: error.message });
      }
    }
    if (pathname === '/tick') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      if (typeof tick !== 'function') {
        return reply(response, 501, { error: 'Manual tick is not supported' });
      }
      request.resume();
      try {
        const result = await tick();
        return reply(response, 200, result);
      } catch (error) {
        if (error?.statusCode) {
          return reply(response, error.statusCode, {
            error: error.message,
            ...(typeof error.code === 'string' ? { code: error.code } : {}),
          });
        }
        throw error;
      }
    }
    if (pathname === '/actions') {
      if (request.method === 'GET') {
        if (typeof listActions !== 'function') {
          return reply(response, 501, { error: 'Action listing is not supported' });
        }
        try {
          const limit = parseHistoryLimit(parsedUrl);
          const status = parsedUrl.searchParams.get('status') ?? undefined;
          if (typeof listActionsJson === 'function') {
            const rawJson = listActionsJson({ limit, status });
            if (rawJson !== null) return replyJsonBuffer(response, 200, rawJson);
          }
          return reply(response, 200, { entries: listActions({ limit, status }) });
        } catch (error) {
          return reply(response, error.statusCode ?? 400, { error: error.message });
        }
      }
      if (request.method === 'POST') return handleActionPost(request, response);
      return methodNotAllowed(response, 'GET, POST');
    }
    if (pathname.startsWith('/actions/')) {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      let id;
      try {
        id = decodeURIComponent(pathname.slice('/actions/'.length));
      } catch {
        return reply(response, 400, { error: 'Invalid action id encoding' });
      }
      if (!id) return reply(response, 400, { error: 'Expected a nonempty id' });
      const record = getReceipt(id);
      if (!record) return reply(response, 404, { error: 'Unknown action' });
      return reply(response, 200, record);
    }
    return reply(response, 404, { error: 'Unknown route' });
  }

  const server = createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error(`Gateway failed to handle ${request.method} ${request.url}`, error);
      reply(response, 500, { error: 'Gateway failed to handle the request' });
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;

  async function listen(port) {
    server.listen(port, host);
    await once(server, 'listening');
    return server.address();
  }

  let closingPromise = null;

  async function close() {
    if (closingPromise) return closingPromise;
    if (!server.listening) return;
    closingPromise = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    try {
      await closingPromise;
    } finally {
      closingPromise = null;
    }
  }

  return {
    listen,
    close,
    get port() { return server.address()?.port ?? null; },
  };
}
