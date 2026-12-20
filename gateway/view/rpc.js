import { isPlainObject as isRecord } from '../../json-safe.js';
import { ViewServiceError, safeErrorMessage } from './common.js';

const RPC_ENDPOINTS = new Set([
  'listBodies',
  'resolveSession',
  'getTopology',
  'getSchema',
  'getGraph',
  'getConfig',
  'getCapabilitiesMeta',
  'getOverview',
  'getState',
  'getHistory',
  'getActions',
  'getNotifications',
  'validateBodyChange',
  'updateBodyConfig',
  'updateBodyAssembly',
  'createBody',
  'updateSessionRoutes',
  'reloadBody',
]);

/**
 * 统一 View 协议 RPC 派发器：返回值严格遵循 DSH ConnectionRpcHandlerResult
 * ({ ok: true, value } / { ok: false, error: { code, message, details: {} } })，
 * 同时可供 Standalone HTTP 服务或未来 OpenClaw / MCP 适配器直接复用。
 */
export function createViewRpcDispatcher(viewService) {
  return async function dispatchViewRpc(endpoint, payload) {
    if (typeof endpoint !== 'string' || !RPC_ENDPOINTS.has(endpoint)) {
      return {
        ok: false,
        error: {
          code: 'dsh-body/unknown-endpoint',
          message: `Unknown dsh-body view endpoint: ${String(endpoint)}`,
          details: {},
        },
      };
    }
    if (payload !== undefined && payload !== null && !isRecord(payload)) {
      return {
        ok: false,
        error: {
          code: 'dsh-body/bad-request',
          message: 'RPC payload must be a JSON object',
          details: {},
        },
      };
    }
    try {
      const value = await viewService[endpoint](payload ?? {});
      return { ok: true, value };
    } catch (error) {
      if (error instanceof ViewServiceError) {
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        };
      }
      const structuredCode = typeof error?.code === 'string' && error.code.startsWith('dsh-body/')
        ? error.code
        : 'dsh-body/internal-error';
      return {
        ok: false,
        error: {
          code: structuredCode,
          message: safeErrorMessage(error),
          details: {},
        },
      };
    }
  };
}
