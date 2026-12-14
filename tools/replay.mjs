import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heartbeatSeconds, readManifest } from '../gateway/config.js';
import { applyHeartbeatResult, createFieldRegistry } from '../gateway/operations.js';
import { createBodyRunner } from '../gateway/runner.js';
import { isPlainObject as isRecord } from '../json-safe.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import { buildScenarioActionsByMinute } from './scenario-actions.mjs';

const defaultScenarioUrl = new URL('../scenarios/m1-water-240.json', import.meta.url);
const defaultManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function looksLikeScenarioFile(candidate) {
  if (!candidate || !existsSync(candidate)) return false;
  try {
    const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
    return isRecord(parsed)
      && !Array.isArray(parsed.scripts)
      && (isRecord(parsed.observe) || isRecord(parsed.protocol));
  } catch {
    return false;
  }
}

function readJsonArg(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (isRecord(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${label} must be a JSON object string or path to a JSON file`);
  }
  const trimmed = raw.trim();
  let parsed;
  if (trimmed.startsWith('{')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(`${label} is not valid JSON: ${error.message}`);
    }
  } else {
    const resolvedPath = resolve(trimmed);
    if (!existsSync(resolvedPath)) {
      throw new Error(`${label} file not found: ${trimmed}`);
    }
    try {
      parsed = JSON.parse(readFileSync(resolvedPath, 'utf8'));
    } catch (error) {
      throw new Error(`${label} file "${trimmed}" is not valid JSON: ${error.message}`);
    }
  }
  if (!isRecord(parsed)) {
    throw new Error(`${label} must decode to a JSON object`);
  }
  return parsed;
}

function parseFixedOffsetString(raw) {
  const trimmed = raw.trim();
  if (/^(?:z|utc|gmt)$/i.test(trimmed)) return 0;

  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    const minutes = Number(trimmed);
    if (!Number.isFinite(minutes) || minutes < -720 || minutes > 840) {
      throw new Error(`timezone offset minutes must be in [-720, 840], got "${raw}"`);
    }
    return minutes;
  }

  const match = trimmed.match(/^(?:utc|gmt)?([+-])(\d{1,2})(?::?(\d{2}))?$/i);
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const mins = match[3] ? Number(match[3]) : 0;
  if (hours > 14 || mins >= 60) {
    throw new Error(`Invalid timezone offset "${raw}"`);
  }
  const total = sign * (hours * 60 + mins);
  if (total < -720 || total > 840) {
    throw new Error(`timezone offset must be in [-720, 840] minutes, got "${raw}"`);
  }
  return total;
}

function resolveIanaOffsetMin(timeZone, wallTimeMs) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    throw new Error(`Invalid timezone "${timeZone}"`);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(wallTimeMs))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  const asUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const baseSecMs = Math.floor(wallTimeMs / 1000) * 1000;
  const offsetMin = Math.round((asUtcMs - baseSecMs) / 60_000);
  if (!Number.isFinite(offsetMin) || offsetMin < -720 || offsetMin > 840) {
    throw new Error(`Resolved timezone offset for "${timeZone}" is out of range [-720, 840]`);
  }
  return offsetMin;
}

function parseTimezoneInput(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < -720 || raw > 840) {
      throw new Error(`timezone offset minutes must be in [-720, 840], got ${raw}`);
    }
    return { kind: 'fixed', offsetMin: raw, label: String(raw) };
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('timezone must be a non-empty string or finite offset minutes in [-720, 840]');
  }
  const trimmed = raw.trim();
  const fixed = parseFixedOffsetString(trimmed);
  if (fixed !== null) {
    return { kind: 'fixed', offsetMin: fixed, label: trimmed };
  }
  // Validate IANA zone name up front.
  resolveIanaOffsetMin(trimmed, 0);
  return { kind: 'iana', timeZone: trimmed, label: trimmed };
}

export function parseStartTimeAndTimezone(rawStartTime, rawTimezone, profileTimezoneOffsetMin) {
  const tzSpec = parseTimezoneInput(rawTimezone);
  const hasExplicitStartTime = rawStartTime !== undefined && rawStartTime !== null;

  let startWallTimeMs = 0;
  let embeddedOffsetMin = null;

  if (hasExplicitStartTime) {
    if (typeof rawStartTime === 'number') {
      if (!Number.isFinite(rawStartTime)) {
        throw new Error('startTime number must be finite epoch milliseconds');
      }
      startWallTimeMs = rawStartTime;
    } else if (typeof rawStartTime === 'string' && rawStartTime.trim()) {
      const trimmed = rawStartTime.trim();
      if (/^-?\d+$/.test(trimmed)) {
        const epochMs = Number(trimmed);
        if (!Number.isFinite(epochMs)) throw new Error(`Invalid startTime "${rawStartTime}"`);
        startWallTimeMs = epochMs;
      } else {
        const offsetTail = trimmed.match(/(z|[+-]\d{2}:?\d{2})$/i);
        if (offsetTail) {
          const parsedMs = Date.parse(trimmed);
          if (!Number.isFinite(parsedMs)) {
            throw new Error(`Invalid ISO-8601 startTime "${rawStartTime}"`);
          }
          startWallTimeMs = parsedMs;
          embeddedOffsetMin = parseFixedOffsetString(offsetTail[1]);
        } else {
          const naive = trimmed.match(
            /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/,
          );
          if (!naive) {
            throw new Error(`Invalid startTime "${rawStartTime}"`);
          }
          const year = Number(naive[1]);
          const month = Number(naive[2]);
          const day = Number(naive[3]);
          const hour = Number(naive[4]);
          const minute = Number(naive[5]);
          const second = naive[6] ? Number(naive[6]) : 0;
          const ms = naive[7] ? Number(naive[7].padEnd(3, '0')) : 0;
          const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
          if (tzSpec) {
            if (tzSpec.kind === 'fixed') {
              startWallTimeMs = localAsUtc - tzSpec.offsetMin * 60_000;
            } else {
              // Two-step convergence handles DST boundaries cleanly.
              const firstOffset = resolveIanaOffsetMin(tzSpec.timeZone, localAsUtc);
              const candidate = localAsUtc - firstOffset * 60_000;
              const refinedOffset = resolveIanaOffsetMin(tzSpec.timeZone, candidate);
              startWallTimeMs = localAsUtc - refinedOffset * 60_000;
            }
          } else if (typeof profileTimezoneOffsetMin === 'number' && Number.isFinite(profileTimezoneOffsetMin)) {
            startWallTimeMs = localAsUtc - profileTimezoneOffsetMin * 60_000;
          } else {
            throw new Error(
              `Naive startTime "${rawStartTime}" without UTC offset requires --timezone or an explicit offset (e.g. +08:00 or Z)`,
            );
          }
        }
      }
    } else {
      throw new Error('startTime must be an ISO-8601 string or finite epoch milliseconds');
    }
  }

  let resolvedTimezoneOffsetMin = null;
  let timezoneLabel = null;
  if (tzSpec) {
    resolvedTimezoneOffsetMin = tzSpec.kind === 'fixed'
      ? tzSpec.offsetMin
      : resolveIanaOffsetMin(tzSpec.timeZone, startWallTimeMs);
    timezoneLabel = tzSpec.label;
  } else if (typeof profileTimezoneOffsetMin === 'number' && Number.isFinite(profileTimezoneOffsetMin)) {
    resolvedTimezoneOffsetMin = profileTimezoneOffsetMin;
  } else if (embeddedOffsetMin !== null) {
    resolvedTimezoneOffsetMin = embeddedOffsetMin;
  }

  return {
    hasExplicitStartTime,
    hasExplicitTimezone: tzSpec !== null,
    startWallTimeMs,
    timezoneOffsetMin: resolvedTimezoneOffsetMin,
    timezoneLabel,
  };
}

export function resolveReplayOptions(scenario, cliArgs = {}) {
  if (scenario.profile !== undefined && scenario.profile !== null && !isRecord(scenario.profile)) {
    throw new Error('scenario.profile must be a plain object');
  }
  if (scenario.parameters !== undefined && scenario.parameters !== null && !isRecord(scenario.parameters)) {
    throw new Error('scenario.parameters must be a plain object');
  }

  const cliProfile = readJsonArg(cliArgs.profileArg, '--profile');
  const cliParameters = readJsonArg(cliArgs.parametersArg, '--parameters');
  const scenarioProfile = isRecord(scenario.profile) ? scenario.profile : null;
  const scenarioParameters = isRecord(scenario.parameters) ? scenario.parameters : null;

  const mergedProfile = (scenarioProfile || cliProfile)
    ? { ...(scenarioProfile ?? {}), ...(cliProfile ?? {}) }
    : null;
  const mergedParameters = (scenarioParameters || cliParameters)
    ? { ...(scenarioParameters ?? {}), ...(cliParameters ?? {}) }
    : null;

  const rawStartTime = cliArgs.startTimeArg !== undefined ? cliArgs.startTimeArg : scenario.startTime;
  const rawTimezone = cliArgs.timezoneArg !== undefined ? cliArgs.timezoneArg : scenario.timezone;
  const clock = parseStartTimeAndTimezone(
    rawStartTime,
    rawTimezone,
    mergedProfile?.timezoneOffsetMin,
  );

  const hasCustomOptions = clock.hasExplicitStartTime
    || clock.hasExplicitTimezone
    || mergedProfile !== null
    || mergedParameters !== null;

  const effectiveProfile = (mergedProfile !== null || clock.timezoneOffsetMin !== null)
    ? {
      ...(mergedProfile ?? {}),
      ...(clock.timezoneOffsetMin !== null ? { timezoneOffsetMin: clock.timezoneOffsetMin } : {}),
    }
    : null;

  return {
    hasCustomOptions,
    startWallTimeMs: clock.startWallTimeMs,
    timezoneOffsetMin: clock.timezoneOffsetMin,
    timezoneLabel: clock.timezoneLabel,
    profile: effectiveProfile,
    parameters: mergedParameters,
  };
}

function readRequiredFlagValue(argv, index, flagName) {
  if (argv[index + 1] === undefined) {
    throw new Error(`${flagName} requires a value`);
  }
  return argv[index + 1];
}

function parseSignalList(raw) {
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) {
    throw new Error('--signals requires at least one non-empty signal');
  }
  return list;
}

export function parseArgs(argv) {
  let useManifest = false;
  let manifestArg = null;
  let startTimeArg;
  let timezoneArg;
  let profileArg;
  let parametersArg;
  const extraSignals = [];
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--manifest') {
      useManifest = true;
      const next = argv[i + 1];
      const hasLaterPositional = argv.slice(i + 2).some((item) => !item.startsWith('-'));
      if (
        next !== undefined
        && !next.startsWith('-')
        && (positionals.length > 0 || hasLaterPositional || !looksLikeScenarioFile(next))
      ) {
        manifestArg = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('--manifest=')) {
      useManifest = true;
      const value = arg.slice('--manifest='.length);
      manifestArg = value || null;
      continue;
    }
    if (arg === '--signals') {
      extraSignals.push(...parseSignalList(readRequiredFlagValue(argv, i, '--signals')));
      i += 1;
      continue;
    }
    if (arg.startsWith('--signals=')) {
      extraSignals.push(...parseSignalList(arg.slice('--signals='.length)));
      continue;
    }
    if (arg === '--start-time') {
      startTimeArg = readRequiredFlagValue(argv, i, '--start-time');
      i += 1;
      continue;
    }
    if (arg.startsWith('--start-time=')) {
      startTimeArg = arg.slice('--start-time='.length);
      continue;
    }
    if (arg === '--timezone') {
      timezoneArg = readRequiredFlagValue(argv, i, '--timezone');
      i += 1;
      continue;
    }
    if (arg.startsWith('--timezone=')) {
      timezoneArg = arg.slice('--timezone='.length);
      continue;
    }
    if (arg === '--profile') {
      profileArg = readRequiredFlagValue(argv, i, '--profile');
      i += 1;
      continue;
    }
    if (arg.startsWith('--profile=')) {
      profileArg = arg.slice('--profile='.length);
      continue;
    }
    if (arg === '--parameters' || arg === '--params') {
      parametersArg = readRequiredFlagValue(argv, i, arg);
      i += 1;
      continue;
    }
    if (arg.startsWith('--parameters=')) {
      parametersArg = arg.slice('--parameters='.length);
      continue;
    }
    if (arg.startsWith('--params=')) {
      parametersArg = arg.slice('--params='.length);
      continue;
    }
    positionals.push(arg);
  }

  return {
    useManifest,
    manifestArg,
    scenarioInput: positionals[0] ?? defaultScenarioUrl,
    extraSignals,
    startTimeArg,
    timezoneArg,
    profileArg,
    parametersArg,
  };
}

function buildDeclaredFieldsMap(modules) {
  const declared = new Map();
  for (const mod of modules) {
    declared.set(
      mod.id,
      new Set([
        ...Object.keys(mod.fields ?? {}),
        ...Object.keys(mod.initialState ?? {}),
      ]),
    );
  }
  return declared;
}

function splitTwoPartRef(ref, contextLabel) {
  if (typeof ref !== 'string') {
    throw new Error(`${contextLabel} "${String(ref)}" must be a "partId.field" string`);
  }
  const segments = ref.split('.');
  if (segments.length !== 2 || !segments[0] || !segments[1]) {
    throw new Error(`${contextLabel} "${ref}" must be a two-part "partId.field" reference`);
  }
  return segments;
}

function applyBaseline(parts, baseline, declaredFieldsByPart) {
  if (baseline === undefined || baseline === null) return;
  if (!isRecord(baseline)) {
    throw new Error('scenario.baseline must be a plain object');
  }
  for (const [path, value] of Object.entries(baseline)) {
    const [partId, field] = splitTwoPartRef(path, 'scenario.baseline key');
    const fields = declaredFieldsByPart.get(partId);
    if (!fields) {
      throw new Error(`scenario.baseline key "${path}" references unloaded part "${partId}"`);
    }
    if (!fields.has(field)) {
      throw new Error(`scenario.baseline key "${path}" references undeclared field "${field}" on "${partId}"`);
    }
    if (value === undefined) {
      throw new Error(`scenario.baseline key "${path}" must not be undefined`);
    }
    parts[partId] ??= {};
    parts[partId][field] = value;
  }
}

function resolveAndValidateSignals(scenarioSignals, defaultSignals, extraSignals, declaredFieldsByPart, { mode }) {
  if (scenarioSignals !== undefined && !Array.isArray(scenarioSignals)) {
    throw new Error('scenario.observe.signals must be an array');
  }
  const merged = [];
  const pushUnique = (sig) => {
    if (!merged.includes(sig)) merged.push(sig);
  };
  for (const sig of scenarioSignals ?? []) pushUnique(sig);
  for (const sig of defaultSignals) {
    const [partId] = splitTwoPartRef(sig, 'default signal');
    if (declaredFieldsByPart.has(partId)) pushUnique(sig);
  }
  for (const sig of extraSignals) pushUnique(sig);

  for (const sig of merged) {
    const [partId, field] = splitTwoPartRef(sig, 'observe signal');
    const fields = declaredFieldsByPart.get(partId);
    if (!fields) {
      const hint = mode === 'legacy'
        ? ' (legacy mode only loads the 5-module subset; use --manifest to load full body modules)'
        : '';
      throw new Error(`Signal "${sig}" references unloaded part "${partId}"${hint}`);
    }
    if (!fields.has(field)) {
      throw new Error(`Signal "${sig}" references undeclared field "${field}" on "${partId}"`);
    }
  }
  return merged;
}

function collectObservationMinutes(observe) {
  if (!isRecord(observe)) {
    throw new Error('scenario.observe must be a plain object');
  }
  const minutes = new Set();
  for (const key of ['atMin', 'postMealMin']) {
    const rawList = observe[key];
    if (rawList === undefined) continue;
    if (!Array.isArray(rawList)) {
      throw new Error(`scenario.observe.${key} must be an array`);
    }
    for (const entry of rawList) {
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
        throw new Error(`scenario.observe.${key} entries must be non-negative integers, got ${String(entry)}`);
      }
      minutes.add(entry);
    }
  }
  return minutes;
}

function formatReplayConfig(options) {
  return {
    startWallTimeMs: options.startWallTimeMs,
    startTimeIso: new Date(options.startWallTimeMs).toISOString(),
    timezoneOffsetMin: options.timezoneOffsetMin,
    ...(options.timezoneLabel !== null ? { timezone: options.timezoneLabel } : {}),
    profile: options.profile,
    parameters: options.parameters,
  };
}

async function runLegacyReplay(scenario, { extraSignals = [] } = {}, replayOptions) {
  if (replayOptions.profile !== null || replayOptions.parameters !== null) {
    setWorkerParameterConfig({
      profile: replayOptions.profile,
      parameters: replayOptions.parameters,
    });
  }

  const legacyModules = await Promise.all([
    import('../organs/human-organs/stomach/motility.ts'),
    import('../organs/human-organs/stomach/ghrelin.ts'),
    import('../organs/human-organs/stomach/gastric-sensory.ts'),
    import('../organs/human-organs/duodenum/nutrient-exposure.ts'),
    import('../organs/human-organs/brain/interoception.ts'),
  ]);

  const declaredFieldsByPart = buildDeclaredFieldsMap(legacyModules);
  const parts = {};
  for (const module of legacyModules) {
    parts[module.id] = structuredClone(module.initialState);
  }
  applyBaseline(parts, scenario.baseline, declaredFieldsByPart);

  const observationMinutes = collectObservationMinutes(scenario.observe);
  const signals = resolveAndValidateSignals(
    scenario.observe.signals,
    [],
    extraSignals,
    declaredFieldsByPart,
    { mode: 'legacy' },
  );
  const maxRound = Math.max(0, ...observationMinutes);
  const actionsByMinute = buildScenarioActionsByMinute(scenario.protocol?.actions, { maxRound });

  const observations = [];
  function observe(simMin) {
    const entry = { simMin };
    for (const signal of signals) {
      const [partId, field] = signal.split('.');
      entry[signal] = parts[partId]?.[field] ?? null;
    }
    observations.push(entry);
  }

  observe(0);

  for (let round = 1; round <= maxRound; round += 1) {
    const start = structuredClone(parts);
    const writes = new Map();
    const simulatedSeconds = round * heartbeatSeconds;
    for (const module of legacyModules) {
      await module.heartbeat({
        read: (id) => (id === undefined ? start : start[id]),
        actions: actionsByMinute.get(round - 1) ?? [],
        dt: heartbeatSeconds,
        simulatedSeconds,
        ...(replayOptions.hasCustomOptions
          ? { wallTimeMs: replayOptions.startWallTimeMs + simulatedSeconds * 1000 }
          : {}),
        write: (next) => { writes.set(module.id, next); },
      });
    }
    for (const [id, next] of writes) parts[id] = next;
    if (observationMinutes.has(round)) observe(round);
  }

  const note = [
    '动作在下一轮生效：第 t 轮投递 atMin = t - 1 的动作（actionLagRounds = 1），atMin = 0 的动作在第 1 轮生效；观察值取轮末已提交状态。',
    'P1 产出体感：interoception.hunger / fullness 是 design 线性代理读出，不是论文 VAS 拟合。',
  ];

  return {
    scenario: scenario.id,
    ...(replayOptions.hasCustomOptions ? { replayConfig: formatReplayConfig(replayOptions) } : {}),
    actionLagRounds: 1,
    note: note.join(' '),
    observations,
  };
}

async function runManifestReplay(scenario, { manifestArg, extraSignals }, replayOptions) {
  const resolvedManifestPath = manifestArg ? resolve(manifestArg) : defaultManifestPath;
  const runner = createBodyRunner(readManifest(resolvedManifestPath));
  try {
    // Offline scenarios have no body checkpoint to supply an NSFW setting.
    const describeConfig = replayOptions.hasCustomOptions
      ? {
        profile: replayOptions.profile,
        parameters: replayOptions.parameters,
        nsfw: null,
      }
      : { nsfw: null };
    const modules = await runner.describe(describeConfig);
    const registry = createFieldRegistry(modules);
    const declaredFieldsByPart = buildDeclaredFieldsMap(modules);
    const parts = Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState]));
    applyBaseline(parts, scenario.baseline, declaredFieldsByPart);

    const observationMinutes = collectObservationMinutes(scenario.observe);
    const signals = resolveAndValidateSignals(
      scenario.observe.signals,
      ['bodyFluid.waterVolumeMl', 'thermoregulation.coreTemperatureC'],
      extraSignals,
      declaredFieldsByPart,
      { mode: 'manifest' },
    );

    const maxRound = Math.max(0, ...observationMinutes);
    const actionsByMinute = buildScenarioActionsByMinute(scenario.protocol?.actions, { maxRound });

    const observations = [];
    const notifications = [];
    let snapshot = { simulatedSeconds: 0, parts };
    let publishedParts = {};

    function observe(simMin) {
      const entry = { simMin };
      for (const signal of signals) {
        const [partId, field] = signal.split('.');
        entry[signal] = snapshot.parts[partId]?.[field] ?? null;
      }
      observations.push(entry);
    }

    observe(0);

    for (let round = 1; round <= maxRound; round += 1) {
      const simulatedSeconds = round * heartbeatSeconds;
      const result = await runner.heartbeat({
        snapshot,
        publishedParts,
        actions: actionsByMinute.get(round - 1) ?? [],
        dt: heartbeatSeconds,
        simulatedSeconds,
        wallTimeMs: replayOptions.startWallTimeMs + simulatedSeconds * 1000,
      });
      ({ snapshot, publishedParts } = applyHeartbeatResult(registry, snapshot, simulatedSeconds, result));
      for (const notification of result.notifications) {
        notifications.push({ simMin: round, ...notification });
      }
      if (observationMinutes.has(round)) observe(round);
    }

    return {
      scenario: scenario.id,
      manifest: {
        path: manifestArg ?? 'body-modules.json',
        scriptCount: modules.length,
      },
      ...(replayOptions.hasCustomOptions ? { replayConfig: formatReplayConfig(replayOptions) } : {}),
      actionLagRounds: 1,
      note: '全清单仿真回放：第 t 轮投递 atMin = t - 1 的动作（actionLagRounds = 1），复用 Gateway 的单轮脚本执行、结算与状态发布。',
      observations,
      notifications,
    };
  } finally {
    await runner.close();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const scenario = JSON.parse(readFileSync(args.scenarioInput, 'utf8'));
  const replayOptions = resolveReplayOptions(scenario, args);
  const result = args.useManifest
    ? await runManifestReplay(scenario, args, replayOptions)
    : await runLegacyReplay(scenario, args, replayOptions);

  process.stdout.write(JSON.stringify(result, null, 2));
}
