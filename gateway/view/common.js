import { isPlainObject as isRecord } from '../../json-safe.js';

export const DEFAULT_HISTORY_LIMIT = 120;
export const DEFAULT_ACTIONS_LIMIT = 80;
export const DEFAULT_NOTIFICATIONS_LIMIT = 80;
export const MAX_QUERY_LIMIT = 500;
export const DEFAULT_REMOTE_TIMEOUT_MS = 5_000;
export const VALID_ACTION_STATUSES = new Set(['queued', 'applied', 'failed']);

export class ViewServiceError extends Error {
  constructor(code, message, statusCode = 400, details = {}) {
    super(message);
    this.name = 'ViewServiceError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = isRecord(details) ? details : {};
  }
}

export function normalizeLimit(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ViewServiceError('dsh-body/bad-request', 'Expected limit to be a positive integer', 400);
  }
  return Math.min(parsed, MAX_QUERY_LIMIT);
}

export function normalizeStatus(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !VALID_ACTION_STATUSES.has(value)) {
    throw new ViewServiceError(
      'dsh-body/bad-request',
      'Expected status to be one of queued, applied, failed',
      400,
    );
  }
  return value;
}

export function normalizeOptionalString(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new ViewServiceError('dsh-body/bad-request', `Expected ${fieldName} to be a nonempty string`, 400);
  }
  return value.trim();
}

export function normalizeFacade(facade) {
  if (!facade || typeof facade !== 'object') {
    throw new TypeError('createBodyViewService requires a body facade or gateway');
  }
  if (Array.isArray(facade.gateways)) {
    return facade;
  }
  const id = typeof facade.bodyId === 'string' && facade.bodyId.trim() ? facade.bodyId.trim() : 'main';
  return {
    ids: [id],
    gateways: [{ id, gateway: facade }],
    defaultId: id,
    hasBodiesConfig: false,
    sessions: {},
    gatewayById(bodyId) {
      return bodyId === id ? facade : null;
    },
    resolveSessionTarget() {
      return { id, explicitlyMapped: false };
    },
  };
}

export function emptySchema(bodyId, active = false) {
  return {
    schemaVersion: 1,
    bodyId,
    active: Boolean(active),
    loaded: false,
    modules: [],
    transfers: [],
  };
}

export function safeErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? 'Unknown error');
}

export function normalizeHost(rawHost, fallback = { platform: 'standalone', label: 'Standalone' }) {
  if (!isRecord(rawHost)) return { ...fallback };
  const platform = typeof rawHost.platform === 'string' && rawHost.platform.trim()
    ? rawHost.platform.trim()
    : fallback.platform;
  const label = typeof rawHost.label === 'string' && rawHost.label.trim()
    ? rawHost.label.trim()
    : platform;
  return { platform, label };
}

export function summarizeModuleOrgans(schema, stateParts = null) {
  const modules = Array.isArray(schema?.modules) ? schema.modules : [];
  const originCounts = {};
  const organs = [];

  if (modules.length > 0) {
    for (const mod of modules) {
      const origin = typeof mod.origin === 'string' && mod.origin ? mod.origin : 'external';
      originCounts[origin] = (originCounts[origin] ?? 0) + 1;
      const fieldsObj = isRecord(mod.fields) ? mod.fields : {};
      let transferOutCount = 0;
      let transferInCount = 0;
      for (const decl of Object.values(fieldsObj)) {
        if (Array.isArray(decl?.transferOut)) transferOutCount += decl.transferOut.length;
        if (Array.isArray(decl?.transferIn)) transferInCount += decl.transferIn.length;
      }
      organs.push({
        id: mod.id,
        label: typeof mod.display?.label === 'string' && mod.display.label.trim()
          ? mod.display.label.trim()
          : mod.id,
        group: typeof mod.display?.group === 'string' && mod.display.group.trim()
          ? mod.display.group.trim()
          : null,
        origin,
        scriptRef: typeof mod.scriptRef === 'string' ? mod.scriptRef : null,
        fieldCount: Object.keys(fieldsObj).length,
        actionTypes: Array.isArray(mod.actionTypes) ? [...mod.actionTypes] : [],
        sensitive: Boolean(
          mod.display?.sensitive === true
          || (mod.nsfwActionCategories && Object.keys(mod.nsfwActionCategories).length > 0),
        ),
        transferOutCount,
        transferInCount,
      });
    }
  } else if (isRecord(stateParts)) {
    for (const [partId, partVal] of Object.entries(stateParts)) {
      originCounts.snapshot = (originCounts.snapshot ?? 0) + 1;
      organs.push({
        id: partId,
        label: partId,
        group: null,
        origin: 'snapshot',
        scriptRef: null,
        fieldCount: isRecord(partVal) ? Object.keys(partVal).length : 0,
        actionTypes: [],
        sensitive: false,
        transferOutCount: 0,
        transferInCount: 0,
      });
    }
  }

  return {
    organs,
    originCounts,
    transferCount: Array.isArray(schema?.transfers) ? schema.transfers.length : 0,
  };
}
