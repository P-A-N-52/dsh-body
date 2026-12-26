const OPEN_METEO_ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
export const DEFAULT_WEATHER_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_WEATHER_TIMEOUT_MS = 5000;

const RAW_IP_KEYS = new Set([
  'ip',
  'rawip',
  'clientip',
  'exitip',
  'ipaddress',
  'remoteaddress',
  'x-forwarded-for',
  'x-real-ip',
]);

const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_RE = /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\b/g;

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function roundTo2(value) {
  return Math.round(value * 100) / 100;
}

function redactIpInText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(IPV4_RE, '[redacted-ip]').replace(IPV6_RE, '[redacted-ip]');
}

export function containsRawIpFieldOrValue(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    IPV4_RE.lastIndex = 0;
    IPV6_RE.lastIndex = 0;
    return IPV4_RE.test(value) || IPV6_RE.test(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsRawIpFieldOrValue(item, depth + 1));
  }
  if (isPlainRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (RAW_IP_KEYS.has(k.toLowerCase())) return true;
      if (containsRawIpFieldOrValue(v, depth + 1)) return true;
    }
  }
  return false;
}

export function normalizeCoarseLocation(raw, { resolution = 'coordinates' } = {}) {
  if (!isPlainRecord(raw)) return null;
  const lat = raw.latitude;
  const lon = raw.longitude;
  if (!isFiniteNum(lat) || lat < -90 || lat > 90 || !isFiniteNum(lon) || lon < -180 || lon > 180) {
    return null;
  }
  const res = raw.resolution === 'city' || resolution === 'city' ? 'city' : 'coordinates';
  const label = typeof raw.label === 'string' && raw.label.trim() !== ''
    ? redactIpInText(raw.label.trim()).slice(0, 80)
    : (typeof raw.city === 'string' && raw.city.trim() !== ''
      ? redactIpInText(raw.city.trim()).slice(0, 80)
      : null);
  return {
    label,
    latitude: res === 'city' ? roundTo2(lat) : Math.round(lat * 10000) / 10000,
    longitude: res === 'city' ? roundTo2(lon) : Math.round(lon * 10000) / 10000,
    resolution: res,
  };
}

/**
 * Location priority:
 * 1. Explicit manual character city/coordinates ALWAYS take precedence.
 * 2. Optional IP city-level lookup is OFF by default (`allowIpLocation = false`).
 *    When enabled, it ONLY uses an injected/local resolver and discards the raw IP immediately.
 *    Never calls external IP discovery services, never guesses a city when missing, and never returns raw IP.
 */
export async function resolveCoarseLocation({
  manualLocation = null,
  allowIpLocation = false,
  localIpResolver = null,
  getExitIp = null,
  rawExitIp = null,
} = {}) {
  const manual = normalizeCoarseLocation(manualLocation, {
    resolution: manualLocation?.resolution === 'city' ? 'city' : 'coordinates',
  });
  if (manual) {
    return {
      status: 'resolved',
      source: 'manual',
      location: manual,
    };
  }

  if (allowIpLocation !== true) {
    return {
      status: 'unconfigured',
      source: 'none',
      location: null,
      reason: 'manual_location_missing_and_ip_location_disabled',
    };
  }

  if (typeof localIpResolver !== 'function') {
    return {
      status: 'unavailable',
      source: 'none',
      location: null,
      reason: 'local_ip_resolver_unavailable',
    };
  }

  try {
    const candidateIp = typeof rawExitIp === 'string' && rawExitIp.trim() !== ''
      ? rawExitIp.trim()
      : (typeof getExitIp === 'function' ? await getExitIp() : null);
    if (typeof candidateIp !== 'string' || candidateIp.trim() === '') {
      return {
        status: 'unavailable',
        source: 'none',
        location: null,
        reason: 'exit_ip_unavailable',
      };
    }
    const resolved = await localIpResolver(candidateIp.trim());
    // Discard candidateIp immediately; normalize strictly to coarse city-level (~0.01 deg) without IP fields.
    const coarse = normalizeCoarseLocation(resolved, { resolution: 'city' });
    if (!coarse) {
      return {
        status: 'unavailable',
        source: 'none',
        location: null,
        reason: 'local_ip_lookup_miss',
      };
    }
    return {
      status: 'resolved',
      source: 'local_ip_coarse',
      location: coarse,
    };
  } catch (error) {
    return {
      status: 'error',
      source: 'none',
      location: null,
      reason: redactIpInText(error?.message || 'local_ip_resolver_failed'),
    };
  }
}

export function buildOpenMeteoUrl(location) {
  const loc = normalizeCoarseLocation(location);
  if (!loc) throw new Error('buildOpenMeteoUrl requires valid latitude/longitude');
  const url = new URL(OPEN_METEO_ENDPOINT);
  url.searchParams.set('latitude', String(loc.latitude));
  url.searchParams.set('longitude', String(loc.longitude));
  url.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation,uv_index,shortwave_radiation',
  );
  url.searchParams.set('wind_speed_unit', 'ms');
  url.searchParams.set('timezone', 'auto');
  return url.toString();
}

export function sanitizeWeatherSnapshot(raw, { nowMs = null } = {}) {
  if (!isPlainRecord(raw)) return null;
  const temp = raw.temperature2mC ?? raw.airTemperatureC;
  const rh = raw.relativeHumidity2mPct ?? raw.relativeHumidityPct;
  if (!isFiniteNum(temp) || !isFiniteNum(rh) || rh < 0 || rh > 100) return null;

  const wind10m = raw.windSpeed10mMs;
  const precip = raw.precipitationMm;
  const uvRaw = raw.uvIndex ?? raw.uv_index;
  const solarRaw = raw.shortwaveRadiationWm2 ?? raw.shortwave_radiation;
  const fetchedAtMs = isFiniteNum(raw.fetchedAtMs) ? raw.fetchedAtMs : null;
  const ttlMs = isFiniteNum(raw.ttlMs) && raw.ttlMs > 0 ? raw.ttlMs : null;
  const observationTimeIso = typeof raw.observationTimeIso === 'string' && raw.observationTimeIso.trim() !== ''
    ? redactIpInText(raw.observationTimeIso.trim()).slice(0, 64)
    : null;
  const source = ['open-meteo', 'manual', 'recorded_snapshot', 'simulated'].includes(raw.source)
    ? raw.source
    : 'manual';
  const location = normalizeCoarseLocation(raw.location);
  const expired = ttlMs !== null && fetchedAtMs !== null && isFiniteNum(nowMs)
    ? (nowMs - fetchedAtMs) > ttlMs
    : false;

  return {
    temperature2mC: temp,
    relativeHumidity2mPct: rh,
    windSpeed10mMs: isFiniteNum(wind10m) && wind10m >= 0 ? wind10m : null,
    windReferenceHeightM: 10,
    precipitationMm: isFiniteNum(precip) && precip >= 0 ? precip : null,
    uvIndex: isFiniteNum(uvRaw) && uvRaw >= 0 ? uvRaw : null,
    shortwaveRadiationWm2: isFiniteNum(solarRaw) && solarRaw >= 0 ? solarRaw : null,
    observationTimeIso,
    fetchedAtMs,
    ttlMs,
    stale: raw.stale === true || expired,
    source,
    location,
  };
}

export function parseOpenMeteoCurrent(payload, {
  fetchedAtMs = Date.now(),
  ttlMs = DEFAULT_WEATHER_TTL_MS,
  location = null,
} = {}) {
  if (!isPlainRecord(payload) || !isPlainRecord(payload.current)) {
    throw new Error('Open-Meteo response missing current object');
  }
  const cur = payload.current;
  const snapshot = sanitizeWeatherSnapshot({
    temperature2mC: cur.temperature_2m,
    relativeHumidity2mPct: cur.relative_humidity_2m,
    windSpeed10mMs: cur.wind_speed_10m,
    precipitationMm: cur.precipitation,
    uvIndex: cur.uv_index,
    shortwaveRadiationWm2: cur.shortwave_radiation,
    observationTimeIso: typeof cur.time === 'string' ? cur.time : null,
    fetchedAtMs,
    ttlMs,
    stale: false,
    source: 'open-meteo',
    location,
  });
  if (!snapshot) {
    throw new Error('Open-Meteo current payload has invalid temperature_2m or relative_humidity_2m');
  }
  return snapshot;
}

export function createRecordedWeatherSnapshot({
  temperature2mC,
  relativeHumidity2mPct,
  windSpeed10mMs = null,
  precipitationMm = null,
  uvIndex = null,
  shortwaveRadiationWm2 = null,
  observationTimeIso = null,
  fetchedAtMs = null,
  ttlMs = null,
  stale = false,
  source = 'recorded_snapshot',
  location = null,
}) {
  const snapshot = sanitizeWeatherSnapshot({
    temperature2mC,
    relativeHumidity2mPct,
    windSpeed10mMs,
    precipitationMm,
    uvIndex,
    shortwaveRadiationWm2,
    observationTimeIso,
    fetchedAtMs,
    ttlMs,
    stale,
    source,
    location,
  });
  if (!snapshot) {
    throw new Error('Invalid recorded weather snapshot: require finite temperature2mC and relativeHumidity2mPct in [0, 100]');
  }
  return snapshot;
}

export function toOutdoorWeatherAction(snapshot, { id } = {}) {
  const clean = sanitizeWeatherSnapshot(snapshot);
  if (!clean) throw new Error('Cannot build outdoor weather action from invalid snapshot');
  return {
    ...(typeof id === 'string' && id ? { id } : {}),
    type: 'set_environment',
    op: 'set_outdoor_weather',
    weather: clean,
  };
}

/**
 * Tick-external weather service with TTL cache, abort timeout, and graceful offline fallback.
 * Never blocks simulation stepping, never falls back to guessing a city, and never leaks raw IP.
 */
export function createWeatherService({
  manualLocation = null,
  allowIpLocation = false,
  localIpResolver = null,
  getExitIp = null,
  fetchImpl = null,
  ttlMs = DEFAULT_WEATHER_TTL_MS,
  timeoutMs = DEFAULT_WEATHER_TIMEOUT_MS,
  fallbackWeather = null,
  now = () => Date.now(),
} = {}) {
  let cached = null;
  let lastError = null;
  let lastLocationSource = 'none';
  let currentManualLocation = manualLocation;

  function evaluateCache(nowMs) {
    if (!cached) return null;
    const isStale = (nowMs - cached.fetchedAtMs) > ttlMs;
    return { ...cached, stale: cached.stale || isStale };
  }

  function getFallback(nowMs) {
    if (!fallbackWeather) return null;
    return sanitizeWeatherSnapshot(fallbackWeather, { nowMs });
  }

  async function refresh({ force = false } = {}) {
    const nowMs = now();
    const existing = evaluateCache(nowMs);
    if (!force && existing && !existing.stale) {
      return {
        ok: true,
        fromCache: true,
        locationSource: lastLocationSource,
        weather: existing,
        error: null,
      };
    }

    const locResult = await resolveCoarseLocation({
      manualLocation: currentManualLocation,
      allowIpLocation,
      localIpResolver,
      getExitIp,
    });
    lastLocationSource = locResult.source;

    if (locResult.status !== 'resolved' || !locResult.location) {
      const preserved = existing ? { ...existing, stale: true } : getFallback(nowMs);
      lastError = locResult.reason ?? 'location_unresolved';
      return {
        ok: Boolean(preserved),
        fromCache: Boolean(existing),
        usedFallback: !existing && Boolean(preserved),
        locationSource: locResult.source,
        weather: preserved,
        error: redactIpInText(lastError),
      };
    }

    if (typeof fetchImpl !== 'function') {
      const preserved = existing ? { ...existing, stale: true } : getFallback(nowMs);
      lastError = 'fetch_unavailable_offline';
      return {
        ok: Boolean(preserved),
        fromCache: Boolean(existing),
        usedFallback: !existing && Boolean(preserved),
        locationSource: locResult.source,
        weather: preserved,
        error: lastError,
      };
    }

    const url = buildOpenMeteoUrl(locResult.location);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('weather_fetch_timeout')), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response || response.ok !== true) {
        throw new Error(`weather_http_error_${response?.status ?? 'unknown'}`);
      }
      const data = await response.json();
      cached = parseOpenMeteoCurrent(data, {
        fetchedAtMs: now(),
        ttlMs,
        location: locResult.location,
      });
      lastError = null;
      return {
        ok: true,
        fromCache: false,
        usedFallback: false,
        locationSource: locResult.source,
        weather: { ...cached },
        error: null,
      };
    } catch (error) {
      lastError = redactIpInText(error?.message || 'weather_fetch_failed');
      const preserved = existing ? { ...existing, stale: true } : getFallback(nowMs);
      return {
        ok: Boolean(preserved),
        fromCache: Boolean(existing),
        usedFallback: !existing && Boolean(preserved),
        locationSource: locResult.source,
        weather: preserved,
        error: lastError,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    setManualLocation(nextLocation) {
      currentManualLocation = nextLocation;
    },
    getCachedSnapshot() {
      const nowMs = now();
      return evaluateCache(nowMs) ?? getFallback(nowMs);
    },
    getStatus() {
      const nowMs = now();
      const snap = evaluateCache(nowMs);
      return {
        hasCache: Boolean(snap),
        stale: snap ? snap.stale : null,
        locationSource: lastLocationSource,
        lastError,
      };
    },
    refresh,
    toClimateAction(options = {}) {
      const snap = this.getCachedSnapshot();
      return snap ? toOutdoorWeatherAction(snap, options) : null;
    },
  };
}
