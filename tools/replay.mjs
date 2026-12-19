import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heartbeatSeconds } from '../gateway/config.js';
import { isPlainObject as isRecord } from '../json-safe.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import { buildScenarioActionsByMinute } from './scenario-actions.mjs';
import {
  applyBaseline,
  buildDeclaredFieldsMap,
  collectObservationMinutes,
  formatReplayConfig,
  parseStartTimeAndTimezone,
  resolveAndValidateSignals,
  resolveReplayOptions,
  runManifestReplayCore,
} from './model-validation/replay-manifest.mjs';

export { parseStartTimeAndTimezone, resolveReplayOptions };

const defaultScenarioUrl = new URL('../scenarios/m1-water-240.json', import.meta.url);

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
  return runManifestReplayCore(scenario, { manifestArg, extraSignals }, replayOptions);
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
