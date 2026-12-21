#!/usr/bin/env node
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry, syncSpecConfigBeforeBoot } from '../gateway/body-admin.js';
import {
  createBodyViewService,
  createRemoteGatewayClient,
  createViewRpcDispatcher,
} from '../gateway/view-service.js';
import { isPlainObject as isRecord } from '../json-safe.js';
import { createBodyFacade, resolveBodySpecs } from '../multibody.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_PORT = 3310;
const MAX_RPC_BODY_BYTES = 64 * 1024;

const STATIC_ASSETS = new Map([
  ['/', { relPath: 'ui/standalone/index.html', contentType: 'text/html; charset=utf-8' }],
  ['/index.html', { relPath: 'ui/standalone/index.html', contentType: 'text/html; charset=utf-8' }],
  ['/ui/standalone/main.js', { relPath: 'ui/standalone/main.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/app.js', { relPath: 'ui/core/app.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/body-map.js', { relPath: 'ui/core/body-map.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/catalog.js', { relPath: 'ui/core/catalog.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/charts.js', { relPath: 'ui/core/charts.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/config-form.js', { relPath: 'ui/core/config-form.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/transport-methods.js', { relPath: 'ui/core/transport-methods.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/format.js', { relPath: 'ui/core/format.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/ui/core/styles.js', { relPath: 'ui/core/styles.js', contentType: 'text/javascript; charset=utf-8' }],
]);

function replyJson(response, status, value, extraHeaders = {}) {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  response.end(JSON.stringify(value));
}

function parseUrlTarget(raw, index) {
  if (typeof raw === 'object' && raw !== null) {
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `body-${index + 1}`,
      baseUrl: raw.baseUrl,
    };
  }
  const str = String(raw ?? '').trim();
  const eq = str.indexOf('=');
  if (eq > 0 && !str.slice(0, eq).includes('://')) {
    return { id: str.slice(0, eq).trim(), baseUrl: str.slice(eq + 1).trim() };
  }
  return { id: index === 0 ? 'main' : `body-${index + 1}`, baseUrl: str };
}

async function readJsonBody(request) {
  const type = String(request.headers['content-type'] ?? '');
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    request.resume();
    const error = new Error('Expected application/json');
    error.statusCode = 415;
    throw error;
  }
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_RPC_BODY_BYTES) {
    request.resume();
    const error = new Error('Body too large');
    error.statusCode = 413;
    throw error;
  }
  request.setEncoding('utf8');
  let contents = '';
  for await (const chunk of request) {
    contents += chunk;
    if (Buffer.byteLength(contents, 'utf8') > MAX_RPC_BODY_BYTES) {
      request.resume();
      const error = new Error('Body too large');
      error.statusCode = 413;
      throw error;
    }
  }
  if (contents === '') return {};
  try {
    return JSON.parse(contents);
  } catch {
    const error = new Error('Expected a JSON object');
    error.statusCode = 400;
    throw error;
  }
}

/**
 * 启动宿主无关的多身体只读聚合观测服务器（Standalone 壳）。
 * - 传入 `facade`：直接观测进程内多身体/单身体句柄；
 * - 传入 `urls` 或 `statePath`（默认 `startGateways: false`）：只读 HTTP Attach 模式，不碰存档，零双写风险；
 * - 传入 `statePath` + `startGateways: true`：无宿主直启单/多身体（适合离线调试与独立 Agent 运行）。
 */
export async function startViewServer({
  facade = null,
  registry = null,
  admin = null,
  urls = null,
  statePath = null,
  manifestPath = undefined,
  gatewayPort = 3210,
  startGateways = false,
  allowEdit = true,
  host = null,
  nsfw = false,
  nsfwSexual,
  nsfwLactation,
  port = DEFAULT_PORT,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError('port must be an integer between 0 and 65535');
  }

  let ownedFacade = null;
  let activeFacade = registry?.facade ?? facade;
  let activeAdmin = admin ?? (registry && allowEdit ? registry : null);
  let mode = registry ? 'direct' : 'facade';

  if (!activeFacade) {
    if (Array.isArray(urls) && urls.length > 0) {
      mode = 'attach';
      const entries = urls.map((raw, idx) => {
        const { id, baseUrl } = parseUrlTarget(raw, idx);
        return { id, gateway: createRemoteGatewayClient({ id, baseUrl, fetchImpl }) };
      });
      activeFacade = createBodyFacade({
        entries,
        defaultId: entries[0]?.id ?? null,
        hasBodiesConfig: entries.length > 1,
        sessions: {},
      });
    } else if (typeof statePath === 'string' && statePath.trim()) {
      const resolvedStatePath = resolve(statePath.trim());
      const resolved = resolveBodySpecs({
        resolvedStatePath,
        resolvedPort: gatewayPort,
        manifestPath,
        nsfw,
        nsfwSexual,
        nsfwLactation,
      });

      if (startGateways) {
        mode = 'direct';
        const effectiveHost = host ?? { platform: 'standalone', label: 'Standalone' };
        const entries = [];
        for (const spec of resolved.specs) {
          if (spec.config) await syncSpecConfigBeforeBoot(spec);
          const gw = startGateway({
            bodyId: spec.id,
            host: effectiveHost,
            manifestPath: spec.manifestPath,
            statePath: spec.statePath,
            port: spec.port,
            requireBinding: false,
            defaultNsfw: spec.nsfw,
            defaultNsfwSexual: spec.nsfwSexual,
            defaultNsfwLactation: spec.nsfwLactation,
            legacyStatePath: null,
          });
          await gw.ready;
          entries.push({ id: spec.id, gateway: gw });
        }
        const ownedRegistry = createManagedBodyRegistry({
          entries,
          specs: resolved.specs,
          rootStatePath: resolvedStatePath,
          specDefaults: {
            resolvedPort: gatewayPort,
            manifestPath,
            nsfw,
            nsfwSexual,
            nsfwLactation,
          },
          defaultId: resolved.defaultId,
          hasBodiesConfig: resolved.hasBodiesConfig,
          sessions: resolved.sessions,
          host: effectiveHost,
          requireBinding: false,
          autoTick: true,
        });
        ownedFacade = ownedRegistry;
        activeFacade = ownedRegistry.facade;
        if (allowEdit) activeAdmin = ownedRegistry;
      } else {
        mode = 'attach';
        const entries = resolved.specs.map((spec) => {
          const targetPort = Number.isInteger(spec.port) && spec.port > 0 ? spec.port : 3210;
          return {
            id: spec.id,
            gateway: createRemoteGatewayClient({
              id: spec.id,
              baseUrl: `http://${LOOPBACK_HOST}:${targetPort}`,
              fetchImpl,
            }),
          };
        });
        activeFacade = createBodyFacade({
          entries,
          defaultId: resolved.defaultId,
          hasBodiesConfig: resolved.hasBodiesConfig,
          sessions: resolved.sessions,
        });
      }
    } else {
      mode = 'attach';
      const targetPort = Number.isInteger(gatewayPort) && gatewayPort > 0 ? gatewayPort : 3210;
      activeFacade = createBodyFacade({
        entries: [{
          id: 'main',
          gateway: createRemoteGatewayClient({
            id: 'main',
            baseUrl: `http://${LOOPBACK_HOST}:${targetPort}`,
            fetchImpl,
          }),
        }],
        defaultId: 'main',
        hasBodiesConfig: false,
        sessions: {},
      });
    }
  }

  // Attach mode is strictly read-only to guarantee zero dual-write corruption
  if (mode === 'attach') activeAdmin = null;

  const viewService = createBodyViewService(activeFacade, {
    host: host ?? (mode === 'attach'
      ? { platform: 'external', label: 'Remote Gateway' }
      : { platform: 'standalone', label: 'Standalone' }),
    admin: activeAdmin,
  });
  const dispatchViewRpc = createViewRpcDispatcher(viewService);

  function checkLoopbackRequest(request) {
    const address = server.address();
    if (!address) return { statusCode: 503, error: 'View server is stopping' };
    const { port: boundPort } = address;
    const allowedHosts = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);
    if (!request.headers.host || !allowedHosts.has(request.headers.host)) {
      return { statusCode: 403, error: 'Unexpected Host header' };
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.origin !== undefined) {
      const allowedOrigins = new Set([`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`]);
      if (!allowedOrigins.has(request.headers.origin)) {
        return { statusCode: 403, error: 'Unexpected Origin' };
      }
    }
    return null;
  }

  const server = createServer(async (request, response) => {
    try {
      const denied = checkLoopbackRequest(request);
      if (denied) {
        request.resume();
        return replyJson(response, denied.statusCode, { error: denied.error });
      }

      const parsedUrl = new URL(request.url, `http://${LOOPBACK_HOST}`);
      const { pathname } = parsedUrl;

      if (pathname === '/health') {
        if (request.method !== 'GET') {
          return replyJson(response, 405, { error: 'Method not allowed' }, { allow: 'GET' });
        }
        return replyJson(response, 200, {
          ok: true,
          mode,
          port: server.address().port,
          bodies: Array.isArray(activeFacade.ids) ? activeFacade.ids : [],
        });
      }

      if (pathname.startsWith('/rpc/')) {
        if (request.method !== 'POST') {
          return replyJson(response, 405, { error: 'Method not allowed' }, { allow: 'POST' });
        }
        const endpoint = decodeURIComponent(pathname.slice('/rpc/'.length));
        let payload;
        try {
          payload = await readJsonBody(request);
        } catch (error) {
          return replyJson(response, error.statusCode ?? 400, {
            ok: false,
            error: { code: 'dsh-body/bad-request', message: error.message, details: {} },
          });
        }
        if (!isRecord(payload)) {
          return replyJson(response, 400, {
            ok: false,
            error: { code: 'dsh-body/bad-request', message: 'Expected a JSON object', details: {} },
          });
        }
        const result = await dispatchViewRpc(endpoint, payload);
        const status = result.ok === false && (result.error?.code === 'dsh-body/read-only' || result.error?.code === 'dsh-body/forbidden')
          ? 403
          : 200;
        return replyJson(response, status, result);
      }

      const asset = STATIC_ASSETS.get(pathname);
      if (asset) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return replyJson(response, 405, { error: 'Method not allowed' }, { allow: 'GET, HEAD' });
        }
        const contents = readFileSync(resolve(repoRoot, asset.relPath), 'utf8');
        response.writeHead(200, {
          'content-type': asset.contentType,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        if (request.method === 'HEAD') response.end();
        else response.end(contents);
        return;
      }

      return replyJson(response, 404, { error: 'Unknown route' });
    } catch (error) {
      return replyJson(response, 500, {
        ok: false,
        error: {
          code: 'dsh-body/internal-error',
          message: error instanceof Error ? error.message : String(error),
          details: {},
        },
      });
    }
  });

  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.listen(port, LOOPBACK_HOST);
  await once(server, 'listening');
  const address = server.address();

  let stopping = false;
  async function close() {
    if (stopping) return;
    stopping = true;
    const serverClose = server.listening
      ? new Promise((resolveClose) => {
        server.close(resolveClose);
        server.closeAllConnections();
      })
      : Promise.resolve();
    await Promise.allSettled([serverClose, ownedFacade?.stop?.()]);
  }

  return {
    port: address.port,
    host: LOOPBACK_HOST,
    url: `http://${LOOPBACK_HOST}:${address.port}`,
    mode,
    viewService,
    close,
  };
}

function parseCliArgs(argv) {
  const opts = {
    urls: [],
    statePath: null,
    manifestPath: undefined,
    gatewayPort: 3210,
    port: DEFAULT_PORT,
    startGateways: false,
    host: null,
    nsfw: false,
    help: false,
  };
  let platform = null;
  let hostLabel = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--url') {
      opts.urls.push(argv[++i]);
    } else if (arg === '--state') {
      opts.statePath = argv[++i];
    } else if (arg === '--manifest') {
      opts.manifestPath = argv[++i];
    } else if (arg === '--gateway-port') {
      opts.gatewayPort = Number(argv[++i]);
    } else if (arg === '--port') {
      opts.port = Number(argv[++i]);
    } else if (arg === '--platform') {
      platform = argv[++i];
    } else if (arg === '--host-label') {
      hostLabel = argv[++i];
    } else if (arg === '--start') {
      opts.startGateways = true;
    } else if (arg === '--nsfw') {
      opts.nsfw = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (platform || hostLabel) {
    opts.host = {
      platform: platform || 'standalone',
      label: hostLabel || platform || 'Standalone',
    };
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    console.log([
      'Usage: node tools/view-server.mjs [options]',
      '  --url [id=]http://127.0.0.1:3210   只读附加到运行中的 Gateway（可重复指定多个身体）',
      '  --state <path>                     依据 body-state.json 同目录 bodies.json 发现多身体',
      '  --start                            配合 --state 无宿主直启 Gateway（默认仅只读附加，防双写）',
      '  --manifest <path>                  直启模式下的自定义脚本清单路径',
      '  --gateway-port <port>              默认 Gateway 端口（默认 3210）',
      '  --port <port>                      Standalone 浏览页端口（默认 3310）',
      '  --nsfw                             直启模式下启用 NSFW 标志',
    ].join('\n'));
    process.exit(0);
  }
  const app = await startViewServer(cli);
  console.log(`dsh-body Standalone View Server (${app.mode}) listening at ${app.url}`);
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
