import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heartbeatSeconds, readManifest } from '../gateway/config.js';
import { applyHeartbeatResult, createFieldRegistry } from '../gateway/operations.js';
import { createBodyRunner } from '../gateway/runner.js';
import { isPlainObject as isRecord } from '../json-safe.js';
import * as motility from '../organs/human-organs/stomach/motility.ts';
import * as ghrelin from '../organs/human-organs/stomach/ghrelin.ts';
import * as gastricSensory from '../organs/human-organs/stomach/gastric-sensory.ts';
import * as nutrientExposure from '../organs/human-organs/duodenum/nutrient-exposure.ts';
import * as interoception from '../organs/human-organs/brain/interoception.ts';

const legacyModules = [motility, ghrelin, gastricSensory, nutrientExposure, interoception];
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

function parseArgs(argv) {
  let useManifest = false;
  let manifestArg = null;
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
    if (arg === '--signals' && argv[i + 1] !== undefined) {
      extraSignals.push(...argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
      continue;
    }
    if (arg.startsWith('--signals=')) {
      extraSignals.push(
        ...arg.slice('--signals='.length).split(',').map((s) => s.trim()).filter(Boolean),
      );
      continue;
    }
    positionals.push(arg);
  }

  return {
    useManifest,
    manifestArg,
    scenarioInput: positionals[0] ?? defaultScenarioUrl,
    extraSignals,
  };
}

function applyBaseline(parts, baseline) {
  for (const [path, value] of Object.entries(baseline ?? {})) {
    const [partId, field] = path.split('.');
    parts[partId] ??= {};
    parts[partId][field] = value;
  }
}

function buildActionsByMinute(actions) {
  const actionsByMinute = new Map();
  for (const action of actions ?? []) {
    const bucket = actionsByMinute.get(action.atMin) ?? [];
    bucket.push(action);
    actionsByMinute.set(action.atMin, bucket);
  }
  return actionsByMinute;
}

async function runLegacyReplay(scenario) {
  const parts = {};
  for (const module of legacyModules) {
    parts[module.id] = structuredClone(module.initialState);
  }
  applyBaseline(parts, scenario.baseline);

  const observationMinutes = new Set([
    ...(scenario.observe.atMin ?? []),
    ...(scenario.observe.postMealMin ?? []),
  ]);
  const maxRound = Math.max(0, ...observationMinutes);
  const actionsByMinute = buildActionsByMinute(scenario.protocol.actions);

  const observations = [];
  function observe(simMin) {
    const entry = { simMin };
    for (const signal of scenario.observe.signals) {
      const [partId, field] = signal.split('.');
      entry[signal] = parts[partId]?.[field] ?? null;
    }
    observations.push(entry);
  }

  observe(0);

  for (let round = 1; round <= maxRound; round += 1) {
    const start = structuredClone(parts);
    const writes = new Map();
    for (const module of legacyModules) {
      await module.heartbeat({
        read: (id) => (id === undefined ? start : start[id]),
        actions: actionsByMinute.get(round - 1) ?? [],
        dt: heartbeatSeconds,
        simulatedSeconds: round * heartbeatSeconds,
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
    actionLagRounds: 1,
    note: note.join(' '),
    observations,
  };
}

async function runManifestReplay(scenario, { manifestArg, extraSignals }) {
  const resolvedManifestPath = manifestArg ? resolve(manifestArg) : defaultManifestPath;
  const runner = createBodyRunner(readManifest(resolvedManifestPath));
  try {
    // Offline scenarios have no body checkpoint to supply a setting.
    const modules = await runner.describe({ nsfw: null });
    const registry = createFieldRegistry(modules);
    const parts = Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState]));
    applyBaseline(parts, scenario.baseline);

    const signals = [...scenario.observe.signals];
    for (const defaultSignal of ['bodyFluid.waterVolumeMl', 'thermoregulation.coreTemperatureC']) {
      const [partId] = defaultSignal.split('.');
      if (registry.has(partId) && !signals.includes(defaultSignal)) {
        signals.push(defaultSignal);
      }
    }
    for (const signal of extraSignals) {
      if (!signals.includes(signal)) signals.push(signal);
    }

    const observationMinutes = new Set([
      ...(scenario.observe.atMin ?? []),
      ...(scenario.observe.postMealMin ?? []),
    ]);
    const maxRound = Math.max(0, ...observationMinutes);
    const actionsByMinute = buildActionsByMinute(scenario.protocol.actions);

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
        wallTimeMs: simulatedSeconds * 1000,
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
      actionLagRounds: 1,
      note: '全清单仿真回放：第 t 轮投递 atMin = t - 1 的动作（actionLagRounds = 1），复用 Gateway 的单轮脚本执行、结算与状态发布。',
      observations,
      notifications,
    };
  } finally {
    await runner.close();
  }
}

const args = parseArgs(process.argv.slice(2));
const scenario = JSON.parse(readFileSync(args.scenarioInput, 'utf8'));
const result = args.useManifest
  ? await runManifestReplay(scenario, args)
  : await runLegacyReplay(scenario);

process.stdout.write(JSON.stringify(result, null, 2));
