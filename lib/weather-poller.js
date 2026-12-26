import { isPlainObject } from '../json-safe.js';
import {
  containsRawIpFieldOrValue,
  createWeatherService,
  DEFAULT_WEATHER_TIMEOUT_MS,
  DEFAULT_WEATHER_TTL_MS,
  normalizeCoarseLocation,
  sanitizeWeatherSnapshot,
  toOutdoorWeatherAction,
} from './weather.js';

const TOP_LEVEL_KEYS = new Set([
  'enabled',
  'location',
  'ttlMs',
  'refreshIntervalMs',
  'timeoutMs',
  'fallbackWeather',
  'perBody',
]);

const BODY_LEVEL_KEYS = new Set([
  'enabled',
  'location',
  'ttlMs',
  'refreshIntervalMs',
  'timeoutMs',
  'fallbackWeather',
]);

function fail(message) {
  throw new TypeError(message);
}

function parsePositiveInt(value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    fail(`${label} must be a positive integer`);
  }
  return parsed;
}

function assertAllowedKeys(raw, allowed, label) {
  for (const key of Object.keys(raw)) {
    if (key === 'allowIpLocation') {
      fail(`${label}.allowIpLocation is not allowed in host config; configure explicit coarse location coordinates instead`);
    }
    if (!allowed.has(key)) {
      fail(`${label} contains unsupported option "${key}"`);
    }
  }
}

function normalizeBodyPolicy(raw, defaults, label, bodyId) {
  if (raw === undefined || raw === null) {
    return defaults ? { ...defaults, bodyId } : null;
  }
  if (!isPlainObject(raw)) fail(`${label} must be an object`);
  assertAllowedKeys(raw, BODY_LEVEL_KEYS, label);
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    fail(`${label}.enabled must be a boolean`);
  }
  if (raw.enabled === false) return null;

  const hasExplicitLocation = Object.hasOwn(raw, 'location');
  let location = defaults?.location ?? null;
  if (hasExplicitLocation) {
    if (raw.location === null || raw.location === undefined) {
      location = null;
    } else {
      const normalized = normalizeCoarseLocation(raw.location, {
        resolution: raw.location?.resolution === 'city' ? 'city' : 'coordinates',
      });
      if (!normalized) {
        fail(`${label}.location must provide valid latitude (-90..90) and longitude (-180..180)`);
      }
      if (
        raw.location.resolution !== undefined
        && raw.location.resolution !== null
        && raw.location.resolution !== 'coordinates'
        && raw.location.resolution !== 'city'
      ) {
        fail(`${label}.location.resolution must be "coordinates" or "city"`);
      }
      location = normalized;
    }
  }

  const enabled = raw.enabled === true || location !== null;
  if (!enabled) return null;
  if (!location) {
    fail(`${label} requires location with valid latitude and longitude when enabled`);
  }

  const ttlMs = parsePositiveInt(raw.ttlMs, defaults?.ttlMs ?? DEFAULT_WEATHER_TTL_MS, `${label}.ttlMs`);
  const refreshIntervalMs = parsePositiveInt(
    raw.refreshIntervalMs,
    Object.hasOwn(raw, 'ttlMs') ? ttlMs : (defaults?.refreshIntervalMs ?? ttlMs),
    `${label}.refreshIntervalMs`,
  );
  const timeoutMs = parsePositiveInt(
    raw.timeoutMs,
    defaults?.timeoutMs ?? DEFAULT_WEATHER_TIMEOUT_MS,
    `${label}.timeoutMs`,
  );

  let fallbackWeather = defaults?.fallbackWeather ?? null;
  if (Object.hasOwn(raw, 'fallbackWeather')) {
    if (raw.fallbackWeather === null || raw.fallbackWeather === undefined) {
      fallbackWeather = null;
    } else {
      const sanitized = sanitizeWeatherSnapshot(raw.fallbackWeather);
      if (!sanitized) {
        fail(`${label}.fallbackWeather must be a valid weather snapshot`);
      }
      fallbackWeather = sanitized;
    }
  }

  return {
    bodyId,
    location,
    ttlMs,
    refreshIntervalMs,
    timeoutMs,
    fallbackWeather,
  };
}

/**
 * 解析宿主插件配置中的 `weather`（及 `weather.perBody`）。
 * 省略 `weather` 时默认关闭，零外网请求；显式配置时拒绝任何 raw IP 与自动 IP 定位。
 */
export function resolveWeatherConfig(config, { specs = [] } = {}) {
  const raw = config?.weather;
  if (raw === undefined) {
    return { enabled: false, policies: new Map() };
  }
  if (!isPlainObject(raw)) {
    fail('weather must be an object');
  }
  if (containsRawIpFieldOrValue(raw)) {
    fail('weather config must not contain raw IP fields or values');
  }
  assertAllowedKeys(raw, TOP_LEVEL_KEYS, 'weather');
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    fail('weather.enabled must be a boolean');
  }

  let perBody = null;
  if (raw.perBody !== undefined && raw.perBody !== null) {
    if (!isPlainObject(raw.perBody)) fail('weather.perBody must be an object');
    perBody = raw.perBody;
  }

  const bodyIds = specs.length > 0
    ? specs.map((spec) => spec.id)
    : (perBody ? Object.keys(perBody) : ['main']);
  const knownIds = new Set(bodyIds);
  if (perBody && specs.length > 0) {
    for (const key of Object.keys(perBody)) {
      if (!knownIds.has(key)) {
        fail(`weather.perBody references unknown body "${key}"`);
      }
    }
  }

  const topDefaultsInput = { ...raw };
  delete topDefaultsInput.perBody;
  let sharedDefaults = null;
  const hasTopLevelLocation = Object.hasOwn(topDefaultsInput, 'location')
    && topDefaultsInput.location !== null
    && topDefaultsInput.location !== undefined;
  const topDisabled = topDefaultsInput.enabled === false;
  if (topDefaultsInput.enabled === true && !hasTopLevelLocation && !perBody) {
    fail('weather requires location with valid latitude and longitude when enabled');
  }
  if (!topDisabled && hasTopLevelLocation) {
    sharedDefaults = normalizeBodyPolicy(topDefaultsInput, null, 'weather', '*');
  } else {
    // Still validate shared numeric/fallback defaults if provided alongside perBody.
    const ttlMs = parsePositiveInt(topDefaultsInput.ttlMs, DEFAULT_WEATHER_TTL_MS, 'weather.ttlMs');
    const refreshIntervalMs = parsePositiveInt(
      topDefaultsInput.refreshIntervalMs,
      Object.hasOwn(topDefaultsInput, 'ttlMs') ? ttlMs : ttlMs,
      'weather.refreshIntervalMs',
    );
    const timeoutMs = parsePositiveInt(topDefaultsInput.timeoutMs, DEFAULT_WEATHER_TIMEOUT_MS, 'weather.timeoutMs');
    let fallbackWeather = null;
    if (Object.hasOwn(topDefaultsInput, 'fallbackWeather') && topDefaultsInput.fallbackWeather !== null && topDefaultsInput.fallbackWeather !== undefined) {
      fallbackWeather = sanitizeWeatherSnapshot(topDefaultsInput.fallbackWeather);
      if (!fallbackWeather) fail('weather.fallbackWeather must be a valid weather snapshot');
    }
    sharedDefaults = {
      bodyId: '*',
      location: null,
      ttlMs,
      refreshIntervalMs,
      timeoutMs,
      fallbackWeather,
    };
  }

  const policies = new Map();
  let enabledCount = 0;
  for (const bodyId of bodyIds) {
    const hasOverride = perBody !== null && Object.hasOwn(perBody, bodyId);
    let policy = null;
    if (hasOverride) {
      policy = normalizeBodyPolicy(perBody[bodyId], sharedDefaults, `weather.perBody.${bodyId}`, bodyId);
    } else if (!topDisabled && sharedDefaults?.location) {
      policy = { ...sharedDefaults, bodyId };
    }
    if (policy) {
      policies.set(bodyId, policy);
      enabledCount += 1;
    }
  }

  return {
    enabled: enabledCount > 0,
    policies,
  };
}

function weatherFingerprint(snap) {
  if (!snap) return null;
  return JSON.stringify([
    snap.temperature2mC ?? null,
    snap.relativeHumidity2mPct ?? null,
    snap.windSpeed10mMs ?? null,
    snap.precipitationMm ?? null,
    snap.uvIndex ?? null,
    snap.shortwaveRadiationWm2 ?? null,
    snap.observationTimeIso ?? null,
    snap.fetchedAtMs ?? null,
    snap.ttlMs ?? null,
    snap.stale === true,
    snap.source ?? null,
    snap.location ?? null,
  ]);
}

/**
 * 宿主侧 tick 外天气轮询器：定时调用 createWeatherService().refresh()，
 * 脱敏后经 gateway.submitAction(set_environment/set_outdoor_weather) 入队。
 * 绝不进入心跳热路径，不阻塞启动，支持多体、写冻结暂停、热重载同步与绑定即刻补注。
 */
export function createWeatherPoller({
  policies = new Map(),
  getEntries,
  fetchImpl,
  now = () => Date.now(),
  isPaused = () => false,
  logger = console,
} = {}) {
  const effectiveFetch = fetchImpl === undefined ? globalThis.fetch : fetchImpl;
  const services = new Map();
  for (const [bodyId, policy] of policies) {
    if (!policy) continue;
    services.set(bodyId, {
      policy,
      service: createWeatherService({
        manualLocation: policy.location,
        allowIpLocation: false,
        fetchImpl: effectiveFetch,
        ttlMs: policy.ttlMs,
        timeoutMs: policy.timeoutMs,
        fallbackWeather: policy.fallbackWeather,
        now,
      }),
    });
  }

  const entriesByBodyId = new Map();
  const lastInjectedByBody = new Map();
  const inFlightByBody = new Map();
  const rerunRequested = new Set();
  const timersByBody = new Map();
  let injectSeq = 0;
  let started = false;
  let stopped = false;

  function loadEntries(explicitEntries = null) {
    const list = explicitEntries ?? (typeof getEntries === 'function' ? (getEntries() ?? []) : []);
    const nextIds = new Set();
    const replacedIds = [];
    for (const entry of list) {
      if (!entry?.id || !entry?.gateway) continue;
      nextIds.add(entry.id);
      const prev = entriesByBodyId.get(entry.id);
      if (prev && prev.gateway !== entry.gateway) {
        lastInjectedByBody.delete(entry.id);
        replacedIds.push(entry.id);
      }
      entriesByBodyId.set(entry.id, entry);
    }
    for (const id of [...entriesByBodyId.keys()]) {
      if (!nextIds.has(id)) {
        entriesByBodyId.delete(id);
        lastInjectedByBody.delete(id);
      }
    }
    return replacedIds;
  }

  loadEntries();

  async function runBodyInternal(bodyId, { force = false } = {}) {
    if (stopped || isPaused()) return { bodyId, status: 'paused' };
    const slot = services.get(bodyId);
    if (!slot) return { bodyId, status: 'disabled' };
    loadEntries();
    const entry = entriesByBodyId.get(bodyId);
    if (!entry?.gateway) return { bodyId, status: 'missing_gateway' };

    const caps = entry.gateway.getCapabilities?.();
    if (Array.isArray(caps?.actionTypes) && !caps.actionTypes.includes('set_environment')) {
      return { bodyId, status: 'unsupported' };
    }
    const preHealth = entry.gateway.getHealth?.();
    if (preHealth?.active === false || preHealth?.fatal || preHealth?.writeFrozen) {
      return { bodyId, status: 'gateway_unavailable' };
    }

    const result = await slot.service.refresh({ force });
    if (stopped || isPaused()) return { bodyId, status: 'paused' };

    const snap = result?.weather ?? null;
    if (!snap) {
      return {
        bodyId,
        status: 'no_weather',
        error: result?.error ?? null,
      };
    }

    const currentEntry = entriesByBodyId.get(bodyId);
    if (!currentEntry?.gateway) return { bodyId, status: 'missing_gateway' };
    const health = currentEntry.gateway.getHealth?.();
    if (health?.active === false || health?.fatal || health?.writeFrozen) {
      return { bodyId, status: 'gateway_unavailable' };
    }
    const boundSessionId = currentEntry.gateway.getBoundSessionId?.() ?? null;
    if (health?.dormant === true || (health?.requireBinding === true && !boundSessionId)) {
      return {
        bodyId,
        status: 'cached_dormant',
        fromCache: result.fromCache === true,
        stale: snap.stale === true,
      };
    }

    const fp = weatherFingerprint(snap);
    const prevInjected = lastInjectedByBody.get(bodyId);
    if (prevInjected && prevInjected.gateway === currentEntry.gateway && prevInjected.key === fp) {
      return { bodyId, status: 'unchanged', fromCache: result.fromCache === true };
    }

    const existingOutdoor = currentEntry.gateway.getState?.()?.parts?.climate?.outdoor ?? null;
    if (existingOutdoor && weatherFingerprint(existingOutdoor) === fp) {
      lastInjectedByBody.set(bodyId, { gateway: currentEntry.gateway, key: fp });
      return { bodyId, status: 'unchanged', fromCache: result.fromCache === true };
    }

    injectSeq += 1;
    const actionId = `weather:${bodyId}:${snap.fetchedAtMs ?? now()}:${injectSeq}`;
    const action = toOutdoorWeatherAction(snap, { id: actionId });
    if (boundSessionId) action.sessionId = boundSessionId;

    const submission = currentEntry.gateway.submitAction(action);
    if (submission?.statusCode === 202 || submission?.statusCode === 200) {
      lastInjectedByBody.set(bodyId, { gateway: currentEntry.gateway, key: fp });
      return {
        bodyId,
        status: 'injected',
        actionId,
        fromCache: result.fromCache === true,
        usedFallback: result.usedFallback === true,
        stale: snap.stale === true,
        error: result.error ?? null,
      };
    }

    if (submission?.statusCode !== 409 && submission?.statusCode !== 503 && submission?.statusCode !== 403) {
      logger?.warn?.(
        `[dsh-body] weather injection skipped for body "${bodyId}" (status ${submission?.statusCode ?? 'unknown'})`,
      );
    }
    return {
      bodyId,
      status: 'deferred',
      statusCode: submission?.statusCode ?? null,
      error: result.error ?? null,
    };
  }

  function runBody(bodyId, { force = false } = {}) {
    if (stopped || !services.has(bodyId)) return Promise.resolve({ bodyId, status: 'disabled' });
    const existing = inFlightByBody.get(bodyId);
    if (existing) {
      rerunRequested.add(bodyId);
      return existing;
    }
    const run = Promise.resolve()
      .then(() => runBodyInternal(bodyId, { force }))
      .catch((error) => {
        logger?.warn?.(`[dsh-body] weather poll failed for body "${bodyId}": ${error?.message ?? error}`);
        return { bodyId, status: 'error', error: error?.message ?? String(error) };
      })
      .finally(() => {
        if (inFlightByBody.get(bodyId) === run) {
          inFlightByBody.delete(bodyId);
        }
        if (!stopped && rerunRequested.delete(bodyId)) {
          runBody(bodyId).catch(() => undefined);
        }
      });
    inFlightByBody.set(bodyId, run);
    return run;
  }

  async function runOnce({ bodyIds = null, force = false } = {}) {
    if (stopped || isPaused()) return [];
    loadEntries();
    const targets = bodyIds
      ? bodyIds.filter((id) => services.has(id))
      : [...services.keys()];
    return Promise.all(targets.map((id) => runBody(id, { force })));
  }

  function start() {
    if (stopped || started || services.size === 0) return;
    started = true;
    for (const [bodyId, slot] of services) {
      const timer = setInterval(() => {
        runBody(bodyId).catch(() => undefined);
      }, slot.policy.refreshIntervalMs);
      timer.unref?.();
      timersByBody.set(bodyId, timer);
    }
    runOnce().catch(() => undefined);
  }

  function syncEntries(nextEntries) {
    const replaced = loadEntries(nextEntries);
    if (!started || stopped || isPaused()) return;
    for (const bodyId of replaced) {
      if (services.has(bodyId)) {
        runBody(bodyId).catch(() => undefined);
      }
    }
  }

  function syncBound(bodyId) {
    if (stopped || isPaused() || !services.has(bodyId)) return Promise.resolve(null);
    return runBody(bodyId);
  }

  async function drain() {
    while (inFlightByBody.size > 0) {
      await Promise.allSettled([...inFlightByBody.values()]);
    }
  }

  async function stop() {
    stopped = true;
    rerunRequested.clear();
    for (const timer of timersByBody.values()) {
      clearInterval(timer);
    }
    timersByBody.clear();
    await drain();
  }

  function getStatus() {
    const out = {};
    for (const [bodyId, slot] of services) {
      out[bodyId] = {
        enabled: true,
        location: slot.policy.location,
        ttlMs: slot.policy.ttlMs,
        refreshIntervalMs: slot.policy.refreshIntervalMs,
        service: slot.service.getStatus(),
      };
    }
    return out;
  }

  return {
    enabled: services.size > 0,
    start,
    runOnce,
    syncEntries,
    syncBound,
    drain,
    stop,
    getStatus,
  };
}
