import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RNG_SEED } from './perf/clock-rng.mjs';
import {
  DEFAULT_REPO_ROOT,
  DEFAULT_TEMP_ROOT,
  prepareIsolatedTempRoot,
  runOnlineScenario,
} from './perf/harness.mjs';
import {
  detectDiagnosticCapabilities,
  runFullGatewayProfile,
  runManifestReplayProfile,
  runPureWorkerProfile,
} from './perf/profiler.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);

function usage() {
  return [
    'Usage: node tools/perf-profile.mjs [options]',
    'Options:',
    '  --scenario <online-rest|online-daily|catchup-720>',
    '  --tier <full-gateway|manifest-replay|pure-worker|all>',
    '  --manifest <path>             (default: body-modules.json)',
    '  --checkpoint-mode <v2|v3>     (default: v3)',
    '  --rounds <int>                (default: 300)',
    '  --warmup <int>                (default: 30)',
    '  --catchup-rounds <int>        (default: 720)',
    '  --seed <int>                  (default: 20261226)',
    '  --timezone-offset-min <int>   (default: 0)',
    '  --per-module',
    '  --message-bytes',
    '  --gc-heap',
    '  --inspector-cpu',
    '  --inspector-heap',
    '  --measure-overhead',
    '  --write-profiles-dir <dir>',
    '  --temp-root <dir>             (default: /tmp/dsh-body)',
    '  --out <file>',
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
    tier: 'full-gateway',
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    rounds: 300,
    warmup: 30,
    catchUpRounds: 720,
    seed: DEFAULT_RNG_SEED,
    timezoneOffsetMin: 0,
    perModule: false,
    measureMessageBytes: false,
    trackGcHeap: false,
    inspectorCpu: false,
    inspectorHeap: false,
    measureOverhead: false,
    writeProfilesDir: null,
    tempRoot: DEFAULT_TEMP_ROOT,
    outPath: null,
    workerTask: null,
    optionsFile: null,
    resultFile: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { opts.help = true; continue; }
    if (arg === '--per-module') { opts.perModule = true; continue; }
    if (arg === '--message-bytes') { opts.measureMessageBytes = true; continue; }
    if (arg === '--gc-heap') { opts.trackGcHeap = true; continue; }
    if (arg === '--inspector-cpu') { opts.inspectorCpu = true; continue; }
    if (arg === '--inspector-heap') { opts.inspectorHeap = true; continue; }
    if (arg === '--measure-overhead') { opts.measureOverhead = true; continue; }
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const take = () => {
      if (eqIdx !== -1) return arg.slice(eqIdx + 1);
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${flag}`);
      return argv[i];
    };
    switch (flag) {
      case '--scenario': opts.scenario = take(); break;
      case '--tier': opts.tier = take(); break;
      case '--manifest': opts.manifestPath = take(); break;
      case '--checkpoint-mode': opts.checkpointMode = take(); break;
      case '--rounds': opts.rounds = parseIntFlag('rounds', take(), { min: 1 }); break;
      case '--warmup': opts.warmup = parseIntFlag('warmup', take(), { min: 0 }); break;
      case '--catchup-rounds': opts.catchUpRounds = parseIntFlag('catchup-rounds', take(), { min: 1 }); break;
      case '--seed': opts.seed = parseIntFlag('seed', take()); break;
      case '--timezone-offset-min': opts.timezoneOffsetMin = parseIntFlag('timezone-offset-min', take(), { min: -720, max: 840 }); break;
      case '--write-profiles-dir': opts.writeProfilesDir = take(); break;
      case '--temp-root': opts.tempRoot = take(); break;
      case '--out': opts.outPath = take(); break;
      case '--worker-task': opts.workerTask = take(); break;
      case '--options-file': opts.optionsFile = take(); break;
      case '--result-file': opts.resultFile = take(); break;
      default:
        throw new Error(`Unknown option: ${flag}\n${usage()}`);
    }
  }
  return opts;
}

function spawnTask(task, workerOpts, orchDir, tag) {
  const optionsFile = join(orchDir, `opts-${tag}.json`);
  const resultFile = join(orchDir, `res-${tag}.json`);
  writeFileSync(optionsFile, JSON.stringify(workerOpts));
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [THIS_FILE, '--worker-task', task, '--options-file', optionsFile, '--result-file', resultFile],
      { cwd: DEFAULT_REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 16_384) stderr += chunk.toString('utf8');
    });
    child.on('error', rejectPromise);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        rejectPromise(new Error(`Profile worker ${tag} failed (code=${code}, signal=${signal}): ${stderr.trim()}`));
        return;
      }
      if (!existsSync(resultFile)) {
        rejectPromise(new Error(`Profile worker ${tag} missing result file ${resultFile}`));
        return;
      }
      try {
        resolvePromise(JSON.parse(readFileSync(resultFile, 'utf8')));
      } catch (err) {
        rejectPromise(err);
      }
    });
  });
}

async function runWorkerTask(task, opts) {
  if (task === 'uninstrumented') {
    return runOnlineScenario({
      ...opts,
      workload: opts.scenario === 'online-daily' ? 'daily' : 'rest',
    });
  }
  if (task === 'full-gateway') return runFullGatewayProfile(opts);
  if (task === 'manifest-replay') return runManifestReplayProfile(opts);
  if (task === 'pure-worker') return runPureWorkerProfile(opts);
  throw new Error(`Unknown worker task: ${task}`);
}

export async function runProfileCli(rawArgv = process.argv.slice(2)) {
  const opts = parseArgs(rawArgv);
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return null;
  }
  if (opts.workerTask) {
    const workerOpts = JSON.parse(readFileSync(opts.optionsFile, 'utf8'));
    const res = await runWorkerTask(opts.workerTask, workerOpts);
    writeFileSync(opts.resultFile, JSON.stringify(res));
    return res;
  }

  const capabilities = await detectDiagnosticCapabilities();
  const orchDir = prepareIsolatedTempRoot(opts.tempRoot, 'perf-prof-');
  const common = {
    repoRoot: DEFAULT_REPO_ROOT,
    manifestPath: opts.manifestPath,
    checkpointMode: opts.checkpointMode,
    scenario: opts.scenario,
    rounds: opts.rounds,
    warmup: opts.warmup,
    catchUpRounds: opts.catchUpRounds,
    seed: opts.seed,
    timezoneOffsetMin: opts.timezoneOffsetMin,
    tempRoot: opts.tempRoot,
    perModule: opts.perModule,
    measureMessageBytes: opts.measureMessageBytes,
    trackGcHeap: opts.trackGcHeap,
    inspectorCpu: opts.inspectorCpu,
    inspectorHeap: opts.inspectorHeap,
    writeProfilesDir: opts.writeProfilesDir,
  };

  try {
    const tiers = {};
    if (opts.tier === 'full-gateway' || opts.tier === 'all') {
      tiers.fullGateway = await spawnTask('full-gateway', common, orchDir, 'full-gateway');
    }
    if ((opts.tier === 'manifest-replay' || opts.tier === 'all') && opts.scenario !== 'catchup-720') {
      tiers.manifestReplay = await spawnTask('manifest-replay', common, orchDir, 'manifest-replay');
    }
    if ((opts.tier === 'pure-worker' || opts.tier === 'all') && opts.scenario !== 'catchup-720') {
      tiers.pureWorker = await spawnTask('pure-worker', common, orchDir, 'pure-worker');
    }

    let profilingOverhead = null;
    if (opts.measureOverhead && opts.scenario !== 'catchup-720' && tiers.fullGateway) {
      const uninst = await spawnTask('uninstrumented', common, orchDir, 'uninstrumented');
      const baseMean = uninst.summary.mean;
      const profMean = tiers.fullGateway.stageAggregate.totalRoundMs.mean;
      profilingOverhead = {
        uninstrumentedMeanMs: baseMean,
        instrumentedMeanMs: profMean,
        overheadMs: profMean - baseMean,
        overheadPct: baseMean > 0 ? ((profMean - baseMean) / baseMean) * 100 : null,
        note: 'Measured in separate independent child processes to prevent JIT/profiler contamination.',
      };
    }

    const output = {
      schemaVersion: 1,
      scenario: opts.scenario,
      tier: opts.tier,
      generatedAtIso: new Date().toISOString(),
      capabilities,
      profilingOverhead,
      tiers,
    };

    if (opts.outPath) {
      const absOut = resolve(opts.outPath);
      mkdirSync(resolve(absOut, '..'), { recursive: true });
      writeFileSync(absOut, `${JSON.stringify(output, null, 2)}\n`);
      const brief = {
        outPath: absOut,
        scenario: output.scenario,
        tier: output.tier,
        capabilities,
        profilingOverhead,
        fullGatewayTotalMeanMs: tiers.fullGateway?.stageAggregate?.totalRoundMs?.mean ?? null,
        manifestReplayMsPerRound: tiers.manifestReplay?.msPerRound ?? null,
        pureWorkerMeanMs: tiers.pureWorker?.totalPerRoundMs?.mean ?? null,
      };
      process.stdout.write(`${JSON.stringify(brief, null, 2)}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    }
    return output;
  } finally {
    rmSync(orchDir, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === THIS_FILE;
if (isMain) {
  runProfileCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
