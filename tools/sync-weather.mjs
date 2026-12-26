#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import {
  containsRawIpFieldOrValue,
  createWeatherService,
  DEFAULT_WEATHER_TIMEOUT_MS,
  DEFAULT_WEATHER_TTL_MS,
  normalizeCoarseLocation,
  toOutdoorWeatherAction,
} from '../lib/weather.js';

function parseArgs(argv) {
  const opts = {
    url: `http://127.0.0.1:${process.env.DSH_BODY_PORT || 3210}`,
    latitude: null,
    longitude: null,
    label: null,
    resolution: 'coordinates',
    sessionId: null,
    ttlMs: DEFAULT_WEATHER_TTL_MS,
    timeoutMs: DEFAULT_WEATHER_TIMEOUT_MS,
    intervalMs: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url') {
      opts.url = argv[++i] ?? '';
    } else if (arg === '--lat' || arg === '--latitude') {
      opts.latitude = Number(argv[++i]);
    } else if (arg === '--lon' || arg === '--longitude') {
      opts.longitude = Number(argv[++i]);
    } else if (arg === '--label') {
      opts.label = argv[++i] ?? '';
    } else if (arg === '--resolution') {
      opts.resolution = argv[++i] ?? '';
    } else if (arg === '--session-id') {
      opts.sessionId = argv[++i] ?? '';
    } else if (arg === '--ttl-ms') {
      opts.ttlMs = Number(argv[++i]);
    } else if (arg === '--timeout-ms') {
      opts.timeoutMs = Number(argv[++i]);
    } else if (arg === '--interval-ms') {
      opts.intervalMs = Number(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function validateSyncOptions(opts) {
  if (containsRawIpFieldOrValue({ label: opts.label, sessionId: opts.sessionId })) {
    throw new TypeError('sync-weather options must not contain raw IP values');
  }
  if (opts.resolution !== 'coordinates' && opts.resolution !== 'city') {
    throw new TypeError('resolution must be "coordinates" or "city"');
  }
  const location = normalizeCoarseLocation({
    latitude: opts.latitude,
    longitude: opts.longitude,
    label: opts.label,
    resolution: opts.resolution,
  }, { resolution: opts.resolution });
  if (!location) {
    throw new TypeError('Valid --lat (-90..90) and --lon (-180..180) are required');
  }
  if (!Number.isInteger(opts.ttlMs) || opts.ttlMs < 1) {
    throw new TypeError('--ttl-ms must be a positive integer');
  }
  if (!Number.isInteger(opts.timeoutMs) || opts.timeoutMs < 1) {
    throw new TypeError('--timeout-ms must be a positive integer');
  }
  if (opts.intervalMs !== null && (!Number.isInteger(opts.intervalMs) || opts.intervalMs < 1)) {
    throw new TypeError('--interval-ms must be a positive integer');
  }
  let baseUrl;
  try {
    baseUrl = new URL(opts.url);
  } catch {
    throw new TypeError(`Invalid gateway --url: ${opts.url}`);
  }
  return {
    baseUrl: baseUrl.toString().replace(/\/+$/, ''),
    location,
    sessionId: typeof opts.sessionId === 'string' && opts.sessionId.trim() ? opts.sessionId.trim() : null,
    ttlMs: opts.ttlMs,
    timeoutMs: opts.timeoutMs,
    intervalMs: opts.intervalMs,
  };
}

export async function runWeatherSyncOnce({
  url,
  location,
  sessionId = null,
  ttlMs = DEFAULT_WEATHER_TTL_MS,
  timeoutMs = DEFAULT_WEATHER_TIMEOUT_MS,
  weatherService = null,
  weatherFetchImpl = globalThis.fetch,
  gatewayFetchImpl = globalThis.fetch,
  now = () => Date.now(),
  force = false,
} = {}) {
  const validated = validateSyncOptions({
    url,
    latitude: location?.latitude,
    longitude: location?.longitude,
    label: location?.label ?? null,
    resolution: location?.resolution ?? 'coordinates',
    sessionId,
    ttlMs,
    timeoutMs,
    intervalMs: null,
  });

  const service = weatherService ?? createWeatherService({
    manualLocation: validated.location,
    allowIpLocation: false,
    fetchImpl: weatherFetchImpl,
    ttlMs: validated.ttlMs,
    timeoutMs: validated.timeoutMs,
    now,
  });

  const refreshed = await service.refresh({ force });
  if (!refreshed.weather) {
    return {
      ok: false,
      injected: false,
      error: refreshed.error ?? 'weather_unavailable',
    };
  }

  let effectiveSessionId = validated.sessionId;
  if (!effectiveSessionId) {
    const healthRes = await gatewayFetchImpl(`${validated.baseUrl}/health`);
    if (healthRes?.ok) {
      const health = await healthRes.json();
      if (typeof health?.boundSessionId === 'string' && health.boundSessionId) {
        effectiveSessionId = health.boundSessionId;
      }
      if (health?.dormant === true || (health?.requireBinding === true && !effectiveSessionId)) {
        return {
          ok: true,
          injected: false,
          skippedReason: 'gateway_dormant',
          weather: refreshed.weather,
        };
      }
    }
  }

  const actionId = `weather-cli:${refreshed.weather.fetchedAtMs ?? now()}`;
  const action = toOutdoorWeatherAction(refreshed.weather, { id: actionId });
  if (effectiveSessionId) action.sessionId = effectiveSessionId;

  const postRes = await gatewayFetchImpl(`${validated.baseUrl}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(action),
  });
  const body = postRes ? await postRes.json().catch(() => null) : null;
  return {
    ok: Boolean(postRes && (postRes.status === 202 || postRes.status === 200)),
    injected: Boolean(postRes && (postRes.status === 202 || postRes.status === 200)),
    statusCode: postRes?.status ?? null,
    actionId,
    fromCache: refreshed.fromCache === true,
    stale: refreshed.weather.stale === true,
    weather: refreshed.weather,
    receipt: body,
    error: refreshed.error ?? null,
  };
}

function usage() {
  return [
    'Usage: node tools/sync-weather.mjs --lat <deg> --lon <deg> [options]',
    '',
    'Options:',
    '  --url <url>             Gateway base URL (default: http://127.0.0.1:3210)',
    '  --lat <number>          Latitude in [-90, 90] (required)',
    '  --lon <number>          Longitude in [-180, 180] (required)',
    '  --label <text>          Optional coarse location label (must not contain raw IP)',
    '  --resolution <mode>     "coordinates" (default, 4 decimals) or "city" (2 decimals)',
    '  --session-id <id>       Optional bound sessionId (auto-discovered from /health if omitted)',
    '  --ttl-ms <ms>           Weather snapshot TTL in ms (default: 900000)',
    '  --timeout-ms <ms>       Open-Meteo HTTP timeout in ms (default: 5000)',
    '  --interval-ms <ms>      Run continuously at this interval instead of single-shot',
  ].join('\n');
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(usage());
    return;
  }
  const validated = validateSyncOptions(parsed);
  const service = createWeatherService({
    manualLocation: validated.location,
    allowIpLocation: false,
    fetchImpl: globalThis.fetch,
    ttlMs: validated.ttlMs,
    timeoutMs: validated.timeoutMs,
  });

  const tick = async () => {
    const result = await runWeatherSyncOnce({
      url: validated.baseUrl,
      location: validated.location,
      sessionId: validated.sessionId,
      ttlMs: validated.ttlMs,
      timeoutMs: validated.timeoutMs,
      weatherService: service,
    });
    console.log(JSON.stringify(result));
    return result;
  };

  if (validated.intervalMs === null) {
    const result = await tick();
    if (!result.ok) process.exitCode = 1;
    return;
  }

  let running = false;
  const runGuarded = async () => {
    if (running) return;
    running = true;
    try {
      await tick();
    } catch (error) {
      console.error(JSON.stringify({ ok: false, error: error?.message ?? String(error) }));
    } finally {
      running = false;
    }
  };

  await runGuarded();
  const timer = setInterval(() => {
    runGuarded().catch(() => undefined);
  }, validated.intervalMs);

  const shutdown = () => {
    clearInterval(timer);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error?.message ?? String(error));
    process.exitCode = 1;
  });
}
