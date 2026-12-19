import { isPlainObject } from './util.js';

export const RPC_CHANNEL = '/dsh-body-updater';
export const RPC_ENDPOINTS = Object.freeze(['status', 'preflight', 'update', 'importBaseline']);

const ENDPOINT_SET = new Set(RPC_ENDPOINTS);

export function errorResult(code, message, details = {}) {
  return {
    ok: false,
    error: {
      code,
      message,
      details: isPlainObject(details) ? details : {},
    },
  };
}

export function forbiddenResult() {
  return errorResult('dsh-body-updater/forbidden', 'Owner principal is required');
}

export function endpointFromUpdaterPath(pathname) {
  const prefix = `${RPC_CHANNEL}/`;
  if (typeof pathname !== 'string' || !pathname.startsWith(prefix)) return undefined;
  const endpoint = pathname.slice(prefix.length);
  if (!endpoint || endpoint.includes('/')) return undefined;
  if (!/^[A-Za-z0-9_$.-]+$/.test(endpoint)) return undefined;
  return endpoint;
}

function ownerPeer(peer) {
  return peer?.principal?.kind === 'owner';
}

/**
 * Owner-only RPC dispatcher for the independent `/dsh-body-updater` channel.
 * Follows the DSH ConnectionRpcHandlerResult shape:
 *   { ok: true, value } | { ok: false, error: { code, message, details } }
 */
export function createUpdaterRpc({ coordinator = null, getCoordinator = null, logger = console } = {}) {
  function resolveCoordinator() {
    const value = typeof getCoordinator === 'function' ? getCoordinator() : coordinator;
    if (!value) throw new Error('dsh-body-updater coordinator is not available');
    return value;
  }

  async function dispatch(endpoint, payload = {}, peer = undefined) {
    if (peer !== undefined && !ownerPeer(peer)) return forbiddenResult();
    if (typeof endpoint !== 'string' || !ENDPOINT_SET.has(endpoint)) {
      return errorResult(
        'dsh-body-updater/unknown-endpoint',
        `Unknown dsh-body-updater endpoint: ${String(endpoint)}`,
      );
    }
    if (payload !== undefined && payload !== null && !isPlainObject(payload)) {
      return errorResult('dsh-body-updater/bad-request', 'RPC payload must be a JSON object');
    }
    const input = payload ?? {};
    try {
      const target = resolveCoordinator();
      let value;
      if (endpoint === 'status') {
        value = await target.getStatus();
      } else if (endpoint === 'preflight') {
        value = await target.runPreflight({
          bundleId: input.bundleId,
          allowBackfill: input.allowBackfill === true,
        });
      } else if (endpoint === 'update') {
        value = await target.runUpdate({
          opId: input.opId,
          bundleId: input.bundleId,
          allowBackfill: input.allowBackfill === true,
          importBaseline: input.importBaseline === true,
        });
      } else {
        value = await target.importBaseline({ opId: input.opId });
      }
      return { ok: true, value: value ?? null };
    } catch (error) {
      const code = typeof error?.code === 'string' && error.code
        ? error.code
        : 'dsh-body-updater/internal-error';
      const message = error instanceof Error ? error.message : String(error);
      try {
        logger?.error?.('[dsh-body-updater] RPC endpoint failed', endpoint, error);
      } catch {
        // Logging must never mask the RPC result.
      }
      return errorResult(code, message);
    }
  }

  async function dispatchForConnection(endpoint, payload, _signal, peer) {
    if (!ownerPeer(peer)) return forbiddenResult();
    return dispatch(endpoint, payload, peer);
  }

  return {
    channel: RPC_CHANNEL,
    endpoints: RPC_ENDPOINTS,
    coordinator: () => resolveCoordinator(),
    dispatch,
    dispatchForConnection,
  };
}

function readRequestText(req) {
  if (!req || typeof req !== 'object') return Promise.resolve('');
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return Promise.resolve(req.body);
    if (Buffer.isBuffer(req.body)) return Promise.resolve(req.body.toString('utf8'));
    return Promise.resolve(String(req.body));
  }
  if (typeof req.on === 'function') {
    return new Promise((resolveText, reject) => {
      let text = '';
      const onData = (chunk) => {
        text += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      };
      const onEnd = () => resolveText(text);
      const onError = (error) => reject(error);
      try {
        if (typeof req.setEncoding === 'function') req.setEncoding('utf8');
        req.on('data', onData);
        req.once('end', onEnd);
        req.once('error', onError);
      } catch (error) {
        reject(error);
      }
    });
  }
  if (typeof req[Symbol.asyncIterator] === 'function') {
    return (async () => {
      let text = '';
      for await (const chunk of req) {
        text += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      return text;
    })();
  }
  return Promise.resolve('');
}

function writeResponse(res, status, body, headers = null) {
  if (!res) return;
  if (headers) res.writeHead(status, headers);
  else res.writeHead(status);
  res.end(body);
}

function writeJsonResponse(res, status, value) {
  writeResponse(res, status, JSON.stringify(value), { 'content-type': 'application/json' });
}

function createUpdaterWebHandler({ connection, rpc }) {
  return async function handleUpdaterRequest(req, res) {
    let admission;
    try {
      admission = await connection.admit(req);
    } catch (error) {
      writeResponse(res, 500, `admission failure: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      const rejection = admission.rejection;
      writeResponse(res, rejection, rejection === 401 ? 'unauthorized' : 'forbidden');
      return;
    }
    const peer = admission?.peer;
    const requestUrl = new URL(req.url ?? '/', 'http://dsh.internal');
    const endpoint = endpointFromUpdaterPath(requestUrl.pathname);
    if (req.method !== 'POST' || endpoint === undefined) {
      writeResponse(res, 404, 'not found');
      return;
    }
    const rawContentType = req.headers?.['content-type'];
    const contentType = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
    const mediaType = String(contentType ?? '').split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      writeResponse(res, 415, 'content type must be application/json');
      return;
    }
    let text;
    try {
      text = await readRequestText(req);
    } catch {
      writeResponse(res, 400, 'body is not JSON');
      return;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      writeResponse(res, 400, 'body is not JSON');
      return;
    }
    const validEnvelope = isPlainObject(body)
      && body.type === 'client-request'
      && typeof body.rpcId === 'string'
      && typeof body.method === 'string';
    if (!validEnvelope) {
      const rpcId = isPlainObject(body) && typeof body.rpcId === 'string' ? body.rpcId : 'invalid-request';
      writeJsonResponse(res, 200, {
        type: 'server-response',
        rpcId,
        result: errorResult('dsh-body-updater/bad-request', 'invalid client-request message'),
      });
      return;
    }
    if (body.method !== endpoint) {
      writeJsonResponse(res, 200, {
        type: 'server-response',
        rpcId: body.rpcId,
        result: errorResult(
          'dsh-body-updater/bad-request',
          `method ${JSON.stringify(body.method)} does not match endpoint ${JSON.stringify(endpoint)}`,
        ),
      });
      return;
    }
    if (!ownerPeer(peer)) {
      writeJsonResponse(res, 200, {
        type: 'server-response',
        rpcId: body.rpcId,
        result: forbiddenResult(),
      });
      return;
    }
    try {
      const result = await rpc.dispatch(endpoint, body.payload, peer);
      writeJsonResponse(res, 200, {
        type: 'server-response',
        rpcId: body.rpcId,
        result,
      });
    } catch (error) {
      writeResponse(res, 500, `handler failure: ${String(error)}`);
    }
  };
}

export function createUpdaterHttpHandler({ connection, rpc, coordinator = null, getCoordinator = null } = {}) {
  const resolvedRpc = rpc ?? createUpdaterRpc({ coordinator, getCoordinator });
  if (!connection || typeof connection.admit !== 'function') {
    throw new TypeError('connection.admit is required for the dsh-body-updater HTTP handler');
  }
  return createUpdaterWebHandler({ connection, rpc: resolvedRpc });
}

export function createUpdaterConnectionHandler({ rpc, coordinator = null, getCoordinator = null } = {}) {
  const resolvedRpc = rpc ?? createUpdaterRpc({ coordinator, getCoordinator });
  return function handleUpdaterConnectionRpc(endpoint, payload, signal, peer) {
    return resolvedRpc.dispatchForConnection(endpoint, payload, signal, peer);
  };
}

export { createUpdaterRpc as default };
