import { isPlainObject as isRecord } from '../../json-safe.js';
import { buildStaticGraphFromSchema } from '../graph.js';
import { DEFAULT_REMOTE_TIMEOUT_MS, ViewServiceError } from './common.js';

function validateLoopbackBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TypeError(`Invalid gateway baseUrl: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new TypeError(`Gateway baseUrl must use http://127.0.0.1 or http://localhost: ${rawUrl}`);
  }
  return parsed.origin;
}

/**
 * 将运行中的回环 Body Gateway HTTP 服务封装为只读异步句柄，
 * 供独立多身体查看器或外部 Agent 平台在不接触磁盘存档的情况下安全观测。
 */
export function createRemoteGatewayClient({
  id = null,
  baseUrl,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REMOTE_TIMEOUT_MS,
} = {}) {
  const origin = validateLoopbackBaseUrl(baseUrl);
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }
  let cachedBoundSessionId = null;

  async function requestJson(pathname) {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;
    const response = await fetchImpl(`${origin}${pathname}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const message = isRecord(body) && typeof body.error === 'string'
        ? body.error
        : `HTTP ${response.status} from ${pathname}`;
      throw new ViewServiceError('dsh-body/upstream-error', message, response.status);
    }
    return body;
  }

  return {
    id,
    baseUrl: origin,
    async getHealth() {
      const health = await requestJson('/health');
      cachedBoundSessionId = typeof health?.boundSessionId === 'string' ? health.boundSessionId : null;
      return health;
    },
    async getState({ includeFrozen = false } = {}) {
      return requestJson(includeFrozen ? '/state?includeFrozen=1' : '/state');
    },
    async getRetiredParts() {
      const state = await requestJson('/state?includeFrozen=1');
      return isRecord(state?.retiredParts) ? state.retiredParts : {};
    },
    async getSchema() {
      return requestJson('/schema');
    },
    async getGraph() {
      try {
        return await requestJson('/graph');
      } catch (error) {
        if (error?.statusCode === 404 || error?.statusCode === 501) {
          return buildStaticGraphFromSchema(await requestJson('/schema'));
        }
        throw error;
      }
    },
    async getConfig() {
      return requestJson('/config');
    },
    async getCapabilities() {
      return requestJson('/capabilities');
    },
    async getNotifications() {
      return requestJson('/notifications');
    },
    async listActions({ limit, status } = {}) {
      const params = new URLSearchParams();
      if (limit !== undefined) params.set('limit', String(limit));
      if (status !== undefined) params.set('status', status);
      const query = params.toString();
      const result = await requestJson(`/actions${query ? `?${query}` : ''}`);
      return Array.isArray(result?.entries) ? result.entries : [];
    },
    async getStateHistory({ limit } = {}) {
      const query = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : '';
      const result = await requestJson(`/logs/state${query}`);
      return Array.isArray(result?.entries) ? result.entries : [];
    },
    async getNotificationHistory({ limit } = {}) {
      const query = limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : '';
      const result = await requestJson(`/logs/notifications${query}`);
      return Array.isArray(result?.entries) ? result.entries : [];
    },
    getBoundSessionId() {
      return cachedBoundSessionId;
    },
  };
}
