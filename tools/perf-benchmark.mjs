import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RNG_SEED, DEFAULT_START_WALL_TIME_MS } from './perf/clock-rng.mjs';
import {
  DEFAULT_REPO_ROOT,
  DEFAULT_TEMP_ROOT,
  prepareIsolatedTempRoot,
  prepareSeedArchive,
  runCatchUpScenario,
  runColdWarmScenario,
  runOnlineScenario,
  runSingleBodyCoalesceScenario,
} from './perf/harness.mjs';
import { summarizeAA, summarizeAB, summarizeSamples } from './perf/stats.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);

const PRESETS = Object.freeze({
  smoke: Object.freeze({ rounds: 5, warmup: 1, repeats: 1 }),
  baseline: Object.freeze({ rounds: 300, warmup: 30, repeats: 3 }),
  'p99-decision': Object.freeze({ rounds: 1000, warmup: 30, repeats: 3 }),
});

const SUPPORTED_SCENARIOS = new Set([
  'cold-warm',
  'online-rest',
  'online-daily',
  'catchup-720',
  'single-body-coalesce',
  'suite',
]);

const SUPPORTED_MODES = new Set(['single', 'aa', 'ab']);

function usage() {
  return [
    'Usage: node tools/perf-benchmark.mjs [options]',
    'Options:',
    '  --scenario <cold-warm|online-rest|online-daily|catchup-720|single-body-coalesce|suite>',
    '  --mode <single|aa|ab>',
    '  --preset <smoke|baseline|p99-decision>',
    '  --manifest <path>             (default: body-modules.json)',
    '  --checkpoint-mode <v2|v3>     (default: v3)',
    '  --rounds <int>                (default: 300 or preset)',
    '  --warmup <int>                (default: 30 or preset)',
    '  --repeats <int>               (default: 3 or preset)',
    '  --catchup-rounds <int>        (default: 720)',
    '  --seed <int>                  (default: 20261226)',
    '  --timezone-offset-min <int>   (default: 0)',
    '  --temp-root <dir>             (default: /tmp/dsh-body)',
    '  --baseline-cwd <dir>          (required for --mode ab)',
    '  --candidate-cwd <dir>         (required for --mode ab)',
    '  --out <file>                  (write full JSON to file)',
    '  --keep-temp                   (keep temp dirs for inspection)',
    '  -h, --help',
  ].join('\n');
}

function parseIntFlag(name, raw, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`--${name} must be an integer in [${min}, ${max}]; got ${String(raw)}`);
  }
  return value;
}

export function parseArgs(argv) {
  const opts = {
    scenario: 'online-rest',
    mode: 'single',
    preset: null,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    rounds: null,
    warmup: null,
    repeats: null,
    catchUpRounds: 720,
    seed: DEFAULT_RNG_SEED,
    timezoneOffsetMin: 0,
    tempRoot: DEFAULT_TEMP_ROOT,
    baselineCwd: null,
    candidateCwd: null,
    outPath: null,
    keepTemp: false,
    workerRun: false,
    optionsFile: null,
    resultFile: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--keep-temp') {
      opts.keepTemp = true;
      continue;
    }
    if (arg === '--worker-run') {
      opts.workerRun = true;
      continue;
    }
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const takeValue = () => {
      if (eqIdx !== -1) return arg.slice(eqIdx + 1);
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${flag}`);
      return argv[i];
    };

    switch (flag) {
      case '--scenario': opts.scenario = takeValue(); break;
      case '--mode': opts.mode = takeValue(); break;
      case '--preset': opts.preset = takeValue(); break;
      case '--manifest': opts.manifestPath = takeValue(); break;
      case '--checkpoint-mode': opts.checkpointMode = takeValue(); break;
      case '--rounds': opts.rounds = parseIntFlag('rounds', takeValue(), { min: 1 }); break;
      case '--warmup': opts.warmup = parseIntFlag('warmup', takeValue(), { min: 0 }); break;
      case '--repeats': opts.repeats = parseIntFlag('repeats', takeValue(), { min: 1 }); break;
      case '--catchup-rounds': opts.catchUpRounds = parseIntFlag('catchup-rounds', takeValue(), { min: 1 }); break;
      case '--seed': opts.seed = parseIntFlag('seed', takeValue()); break;
      case '--timezone-offset-min': opts.timezoneOffsetMin = parseIntFlag('timezone-offset-min', takeValue(), { min: -720, max: 840 }); break;
      case '--temp-root': opts.tempRoot = takeValue(); break;
      case '--baseline-cwd': opts.baselineCwd = takeValue(); break;
      case '--candidate-cwd': opts.candidateCwd = takeValue(); break;
      case '--out': opts.outPath = takeValue(); break;
      case '--options-file': opts.optionsFile = takeValue(); break;
      case '--result-file': opts.resultFile = takeValue(); break;
      default:
        throw new Error(`Unknown option: ${flag}\n${usage()}`);
    }
  }

  if (opts.help || opts.workerRun) return opts;
  if (!SUPPORTED_SCENARIOS.has(opts.scenario)) {
    throw new Error(`Unsupported --scenario: ${opts.scenario}`);
  }
  if (!SUPPORTED_MODES.has(opts.mode)) {
    throw new Error(`Unsupported --mode: ${opts.mode}`);
  }
  if (opts.checkpointMode !== 'v2' && opts.checkpointMode !== 'v3') {
    throw new Error(`Unsupported --checkpoint-mode: ${opts.checkpointMode}`);
  }
  if (opts.preset !== null) {
    if (!Object.hasOwn(PRESETS, opts.preset)) {
      throw new Error(`Unsupported --preset: ${opts.preset}`);
    }
    const presetDefaults = PRESETS[opts.preset];
    opts.rounds ??= presetDefaults.rounds;
    opts.warmup ??= presetDefaults.warmup;
    opts.repeats ??= presetDefaults.repeats;
  }
  opts.rounds ??= 300;
  opts.warmup ??= 30;
  opts.repeats ??= 3;

  if (opts.mode === 'ab') {
    if (!opts.baselineCwd || !opts.candidateCwd) {
      throw new Error('--mode ab requires both --baseline-cwd and --candidate-cwd');
    }
  }
  return opts;
}

export function buildRerunCommand(argv) {
  const quote = (token) => (/^[A-Za-z0-9_./:=,-]+$/.test(token) ? token : JSON.stringify(token));
  return ['node', 'tools/perf-benchmark.mjs', ...argv].map(quote).join(' ');
}

function summarizeRunSet(scenario, runs) {
  if (scenario === 'cold-warm') {
    return {
      coldStartMs: summarizeSamples(runs.map((r) => r.summary.coldStartMs)),
      warmStartMs: summarizeSamples(runs.map((r) => r.summary.warmStartMs)),
      coldCpuMs: summarizeSamples(runs.map((r) => r.summary.coldCpuMs)),
      warmCpuMs: summarizeSamples(runs.map((r) => r.summary.warmCpuMs)),
    };
  }
  if (scenario === 'catchup-720' || scenario.startsWith('catchup-')) {
    return {
      durationMs: summarizeSamples(runs.map((r) => r.summary.durationMs)),
      msPerRound: summarizeSamples(runs.map((r) => r.summary.msPerRound)),
      cpuPerRoundMs: summarizeSamples(runs.map((r) => r.summary.cpuPerRoundMs)),
    };
  }
  if (scenario === 'single-body-coalesce') {
    return {
      durationMs: summarizeSamples(runs.map((r) => r.summary.durationMs)),
    };
  }
  const pooled = runs.flatMap((r) => r.rawSamples?.tickDurationMs ?? []);
  return {
    pooledTicks: summarizeSamples(pooled),
    perRunP50Ms: summarizeSamples(runs.map((r) => r.summary.p50)),
    perRunP95Ms: summarizeSamples(runs.map((r) => r.summary.p95)),
    perRunP99Ms: summarizeSamples(runs.map((r) => r.summary.p99)),
    perRunMeanMs: summarizeSamples(runs.map((r) => r.summary.mean)),
    perRunCpuPerRoundMs: summarizeSamples(runs.map((r) => r.summary.cpuPerRoundMs)),
  };
}

function metricViewForCompare(scenario, run) {
  if (scenario === 'cold-warm') {
    return {
      coldStartMs: run.summary.coldStartMs,
      warmStartMs: run.summary.warmStartMs,
      coldCpuMs: run.summary.coldCpuMs,
      warmCpuMs: run.summary.warmCpuMs,
    };
  }
  if (scenario === 'catchup-720' || scenario.startsWith('catchup-')) {
    return {
      durationMs: run.summary.durationMs,
      cpuPerRoundMs: run.summary.cpuPerRoundMs,
    };
  }
  return {
    p50: run.summary.p50,
    p95: run.summary.p95,
    p99: run.summary.p99,
    mean: run.summary.mean,
    cpuPerRoundMs: run.summary.cpuPerRoundMs,
  };
}

function metricKeysForScenario(scenario) {
  if (scenario === 'cold-warm') return ['coldStartMs', 'warmStartMs', 'coldCpuMs', 'warmCpuMs'];
  if (scenario === 'catchup-720' || scenario.startsWith('catchup-')) return ['durationMs', 'cpuPerRoundMs'];
  return ['p50', 'p95', 'p99', 'mean', 'cpuPerRoundMs'];
}

function spawnWorkerProcess(workerOptions, orchestrationDir, tag) {
  const optionsFile = join(orchestrationDir, `opts-${tag}.json`);
  const resultFile = join(orchestrationDir, `res-${tag}.json`);
  writeFileSync(optionsFile, JSON.stringify(workerOptions));
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [THIS_FILE, '--worker-run', '--options-file', optionsFile, '--result-file', resultFile],
      {
        cwd: workerOptions.repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 16_384) stderr += chunk.toString('utf8');
    });
    child.on('error', rejectPromise);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        rejectPromise(new Error(
          `Perf worker ${tag} exited with code=${String(code)} signal=${String(signal)}: ${stderr.trim()}`,
        ));
        return;
      }
      if (!existsSync(resultFile)) {
        rejectPromise(new Error(`Perf worker ${tag} did not write result file: ${resultFile}`));
        return;
      }
      try {
        resolvePromise(JSON.parse(readFileSync(resultFile, 'utf8')));
      } catch (error) {
        rejectPromise(error);
      }
    });
  });
}

async function runSingleWorker(workerOptions) {
  switch (workerOptions.scenario) {
    case 'cold-warm':
      return runColdWarmScenario(workerOptions);
    case 'online-rest':
      return runOnlineScenario({ ...workerOptions, workload: 'rest' });
    case 'online-daily':
      return runOnlineScenario({ ...workerOptions, workload: 'daily' });
    case 'catchup-720':
      return runCatchUpScenario(workerOptions);
    case 'single-body-coalesce':
      return runSingleBodyCoalesceScenario(workerOptions);
    default:
      throw new Error(`Unsupported worker scenario: ${workerOptions.scenario}`);
  }
}

async function runScenarioOrchestrated(opts, scenario, orchestrationDir, rawArgv) {
  const baseWorkerOpts = {
    scenario,
    repoRoot: DEFAULT_REPO_ROOT,
    manifestPath: opts.manifestPath,
    checkpointMode: opts.checkpointMode,
    rounds: opts.rounds,
    warmup: opts.warmup,
    catchUpRounds: opts.catchUpRounds,
    seed: opts.seed,
    timezoneOffsetMin: opts.timezoneOffsetMin,
    startWallTimeMs: DEFAULT_START_WALL_TIME_MS,
    tempRoot: opts.tempRoot,
    keepTemp: opts.keepTemp,
    silenceLogs: true,
  };

  let sharedSeed = null;
  if (scenario === 'catchup-720' && opts.mode === 'single') {
    sharedSeed = await prepareSeedArchive(baseWorkerOpts);
  }

  try {
    const metricKeys = metricKeysForScenario(scenario);
    if (opts.mode === 'single') {
      const runs = [];
      for (let i = 0; i < opts.repeats; i++) {
        const result = await spawnWorkerProcess(
          { ...baseWorkerOpts, ...(sharedSeed ? { existingSeed: sharedSeed } : {}) },
          orchestrationDir,
          `${scenario}-s-${i}`,
        );
        runs.push(result);
      }
      const isOnline = scenario === 'online-rest' || scenario === 'online-daily';
      return {
        schemaVersion: 1,
        scenario,
        mode: 'single',
        rerunCommand: buildRerunCommand(rawArgv),
        generatedAtIso: new Date().toISOString(),
        config: {
          manifestPath: opts.manifestPath,
          checkpointMode: opts.checkpointMode,
          rounds: opts.rounds,
          warmup: opts.warmup,
          repeats: opts.repeats,
          catchUpRounds: opts.catchUpRounds,
          seed: opts.seed,
          timezoneOffsetMin: opts.timezoneOffsetMin,
          tempRoot: opts.tempRoot,
        },
        decisionEligibility: isOnline
          ? {
            onlineMin300x3: opts.rounds >= 300 && opts.repeats >= 3,
            p99DecisionMin3000PerGroup: opts.rounds * opts.repeats >= 3000,
            totalMeasuredRounds: opts.rounds * opts.repeats,
          }
          : null,
        aggregate: summarizeRunSet(scenario, runs),
        runs,
      };
    }

    if (opts.mode === 'aa') {
      const pairs = [];
      const runs = [];
      for (let pairIdx = 0; pairIdx < opts.repeats; pairIdx++) {
        const order = pairIdx % 2 === 0 ? ['A1', 'A2'] : ['A2', 'A1'];
        const seedForPair = scenario === 'catchup-720' ? await prepareSeedArchive(baseWorkerOpts) : null;
        try {
          const workerOpts = { ...baseWorkerOpts, ...(seedForPair ? { existingSeed: seedForPair } : {}) };
          const first = await spawnWorkerProcess(workerOpts, orchestrationDir, `${scenario}-aa-${pairIdx}-0-${order[0]}`);
          const second = await spawnWorkerProcess(workerOpts, orchestrationDir, `${scenario}-aa-${pairIdx}-1-${order[1]}`);
          const a1 = order[0] === 'A1' ? first : second;
          const a2 = order[0] === 'A1' ? second : first;
          runs.push({ pair: pairIdx, label: order[0], ...first }, { pair: pairIdx, label: order[1], ...second });
          pairs.push({
            order: order.join(','),
            first: metricViewForCompare(scenario, a1),
            second: metricViewForCompare(scenario, a2),
          });
        } finally {
          if (seedForPair && !opts.keepTemp) rmSync(seedForPair.tempDir, { recursive: true, force: true });
        }
      }
      const isOnline = scenario === 'online-rest' || scenario === 'online-daily';
      return {
        schemaVersion: 1,
        scenario,
        mode: 'aa',
        rerunCommand: buildRerunCommand(rawArgv),
        generatedAtIso: new Date().toISOString(),
        config: {
          manifestPath: opts.manifestPath,
          checkpointMode: opts.checkpointMode,
          rounds: opts.rounds,
          warmup: opts.warmup,
          repeats: opts.repeats,
          catchUpRounds: opts.catchUpRounds,
          seed: opts.seed,
          timezoneOffsetMin: opts.timezoneOffsetMin,
          tempRoot: opts.tempRoot,
        },
        decisionEligibility: isOnline
          ? {
            onlineMin300x3: opts.rounds >= 300 && opts.repeats >= 3,
            p99DecisionMin3000PerGroup: opts.rounds * opts.repeats >= 3000,
            totalMeasuredRoundsPerGroup: opts.rounds * opts.repeats,
          }
          : null,
        aaNoise: summarizeAA(pairs, metricKeys),
        runs,
      };
    }

    // Alternating A/B, B/A across independent processes.
    const baselineRoot = resolve(opts.baselineCwd);
    const candidateRoot = resolve(opts.candidateCwd);
    const pairs = [];
    const runs = [];
    for (let pairIdx = 0; pairIdx < opts.repeats; pairIdx++) {
      const order = pairIdx % 2 === 0 ? ['A', 'B'] : ['B', 'A'];
      const seedA = scenario === 'catchup-720' ? await prepareSeedArchive({ ...baseWorkerOpts, repoRoot: baselineRoot }) : null;
      const seedB = scenario === 'catchup-720' ? await prepareSeedArchive({ ...baseWorkerOpts, repoRoot: candidateRoot }) : null;
      try {
        const pairResults = {};
        for (let slot = 0; slot < 2; slot++) {
          const label = order[slot];
          const targetRoot = label === 'A' ? baselineRoot : candidateRoot;
          const existingSeed = label === 'A' ? seedA : seedB;
          const res = await spawnWorkerProcess(
            { ...baseWorkerOpts, repoRoot: targetRoot, ...(existingSeed ? { existingSeed } : {}) },
            orchestrationDir,
            `${scenario}-ab-${pairIdx}-${slot}-${label}`,
          );
          pairResults[label] = res;
          runs.push({ pair: pairIdx, label, repoRoot: targetRoot, ...res });
        }
        pairs.push({
          order: order.join(','),
          baseline: metricViewForCompare(scenario, pairResults.A),
          candidate: metricViewForCompare(scenario, pairResults.B),
        });
      } finally {
        if (seedA && !opts.keepTemp) rmSync(seedA.tempDir, { recursive: true, force: true });
        if (seedB && !opts.keepTemp) rmSync(seedB.tempDir, { recursive: true, force: true });
      }
    }
    const isOnline = scenario === 'online-rest' || scenario === 'online-daily';
    return {
      schemaVersion: 1,
      scenario,
      mode: 'ab',
      rerunCommand: buildRerunCommand(rawArgv),
      generatedAtIso: new Date().toISOString(),
      config: {
        baselineCwd: baselineRoot,
        candidateCwd: candidateRoot,
        manifestPath: opts.manifestPath,
        checkpointMode: opts.checkpointMode,
        rounds: opts.rounds,
        warmup: opts.warmup,
        repeats: opts.repeats,
        catchUpRounds: opts.catchUpRounds,
        seed: opts.seed,
        timezoneOffsetMin: opts.timezoneOffsetMin,
        tempRoot: opts.tempRoot,
      },
      decisionEligibility: isOnline
        ? {
          onlineMin300x3: opts.rounds >= 300 && opts.repeats >= 3,
          p99DecisionMin3000PerGroup: opts.rounds * opts.repeats >= 3000,
          totalMeasuredRoundsPerGroup: opts.rounds * opts.repeats,
        }
        : null,
      abComparison: summarizeAB(pairs, { metricKeys }),
      runs,
    };
  } finally {
    if (sharedSeed && !opts.keepTemp) {
      rmSync(sharedSeed.tempDir, { recursive: true, force: true });
    }
  }
}

export async function runBenchmarkCli(rawArgv = process.argv.slice(2)) {
  const opts = parseArgs(rawArgv);
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return null;
  }
  if (opts.workerRun) {
    const workerOpts = JSON.parse(readFileSync(opts.optionsFile, 'utf8'));
    const result = await runSingleWorker(workerOpts);
    writeFileSync(opts.resultFile, JSON.stringify(result));
    return result;
  }

  const orchestrationDir = prepareIsolatedTempRoot(opts.tempRoot, 'perf-orch-');
  try {
    let output;
    if (opts.scenario === 'suite') {
      const results = {};
      const suiteList = ['cold-warm', 'online-rest', 'online-daily', 'catchup-720', 'single-body-coalesce'];
      for (const name of suiteList) {
        const subOpts = name === 'online-daily'
          ? { ...opts, rounds: Math.max(opts.rounds, 1440), repeats: 1 }
          : name === 'single-body-coalesce'
            ? { ...opts, repeats: 1 }
            : opts;
        results[name] = await runScenarioOrchestrated(subOpts, name, orchestrationDir, rawArgv);
      }
      output = {
        schemaVersion: 1,
        scenario: 'suite',
        mode: opts.mode,
        rerunCommand: buildRerunCommand(rawArgv),
        generatedAtIso: new Date().toISOString(),
        results,
      };
    } else {
      output = await runScenarioOrchestrated(opts, opts.scenario, orchestrationDir, rawArgv);
    }

    if (opts.outPath) {
      const absOut = resolve(opts.outPath);
      mkdirSync(resolve(absOut, '..'), { recursive: true });
      writeFileSync(absOut, `${JSON.stringify(output, null, 2)}\n`);
      const brief = {
        outPath: absOut,
        scenario: output.scenario,
        mode: output.mode,
        decisionEligibility: output.decisionEligibility ?? null,
        aggregate: output.aggregate ?? null,
        aaNoise: output.aaNoise ?? null,
        abComparison: output.abComparison ?? null,
        rerunCommand: output.rerunCommand,
      };
      process.stdout.write(`${JSON.stringify(brief, null, 2)}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    }
    return output;
  } finally {
    if (!opts.keepTemp) {
      rmSync(orchestrationDir, { recursive: true, force: true });
    }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === THIS_FILE;
if (isMain) {
  runBenchmarkCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
