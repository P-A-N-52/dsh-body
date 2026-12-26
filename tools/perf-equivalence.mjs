import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RNG_SEED } from './perf/clock-rng.mjs';
import { compareTrajectories, injectSyntheticDiff, recordGatewayTrajectory } from './perf/equivalence.mjs';
import { DEFAULT_REPO_ROOT, DEFAULT_TEMP_ROOT } from './perf/harness.mjs';
import { runRecoverySuite } from './perf/recovery-suite.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);

function usage() {
  return [
    'Usage: node tools/perf-equivalence.mjs [options]',
    'Options:',
    '  --mode <aa|ab>                (default: aa)',
    '  --baseline-cwd <dir>',
    '  --candidate-cwd <dir>',
    '  --workload <daily|rest>       (default: daily)',
    '  --rounds <int>                (default: 30)',
    '  --manifest <path>             (default: body-modules.json)',
    '  --checkpoint-mode <v2|v3>     (default: v3)',
    '  --seed <int>                  (default: 20261226)',
    '  --include-catchup',
    '  --include-recovery',
    '  --inject-diff-check',
    '  --tolerances-file <json>',
    '  --temp-root <dir>             (default: /tmp/dsh-body)',
    '  --out <file>',
    '  -h, --help',
  ].join('\n');
}

function parseIntFlag(name, raw, { min = Number.MIN_SAFE_INTEGER } = {}) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`--${name} must be an integer >= ${min}; got ${String(raw)}`);
  }
  return value;
}

export function parseArgs(argv) {
  const opts = {
    mode: 'aa',
    baselineCwd: DEFAULT_REPO_ROOT,
    candidateCwd: DEFAULT_REPO_ROOT,
    workload: 'daily',
    rounds: 30,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    seed: DEFAULT_RNG_SEED,
    includeCatchUp: false,
    includeRecovery: false,
    injectDiffCheck: false,
    tolerancesFile: null,
    tempRoot: DEFAULT_TEMP_ROOT,
    outPath: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { opts.help = true; continue; }
    if (arg === '--include-catchup') { opts.includeCatchUp = true; continue; }
    if (arg === '--include-recovery') { opts.includeRecovery = true; continue; }
    if (arg === '--inject-diff-check') { opts.injectDiffCheck = true; continue; }
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const take = () => {
      if (eqIdx !== -1) return arg.slice(eqIdx + 1);
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${flag}`);
      return argv[i];
    };
    switch (flag) {
      case '--mode': opts.mode = take(); break;
      case '--baseline-cwd': opts.baselineCwd = take(); break;
      case '--candidate-cwd': opts.candidateCwd = take(); break;
      case '--workload': opts.workload = take(); break;
      case '--rounds': opts.rounds = parseIntFlag('rounds', take(), { min: 1 }); break;
      case '--manifest': opts.manifestPath = take(); break;
      case '--checkpoint-mode': opts.checkpointMode = take(); break;
      case '--seed': opts.seed = parseIntFlag('seed', take()); break;
      case '--tolerances-file': opts.tolerancesFile = take(); break;
      case '--temp-root': opts.tempRoot = take(); break;
      case '--out': opts.outPath = take(); break;
      default:
        throw new Error(`Unknown option: ${flag}\n${usage()}`);
    }
  }
  return opts;
}

export async function runEquivalenceCli(rawArgv = process.argv.slice(2)) {
  const opts = parseArgs(rawArgv);
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return null;
  }
  const fieldTolerances = opts.tolerancesFile
    ? JSON.parse(readFileSync(resolve(opts.tolerancesFile), 'utf8'))
    : {};
  const baseRoot = resolve(opts.baselineCwd);
  const candRoot = opts.mode === 'aa' ? baseRoot : resolve(opts.candidateCwd);
  const common = {
    manifestPath: opts.manifestPath,
    checkpointMode: opts.checkpointMode,
    workload: opts.workload,
    rounds: opts.rounds,
    seed: opts.seed,
    includeCatchUp: opts.includeCatchUp,
    tempRoot: opts.tempRoot,
  };

  const baseline = await recordGatewayTrajectory({ ...common, repoRoot: baseRoot });
  const candidate = await recordGatewayTrajectory({ ...common, repoRoot: candRoot });
  const comparison = compareTrajectories(baseline, candidate, { fieldTolerances });

  let syntheticDiffCheck = null;
  if (opts.injectDiffCheck) {
    const mutated = injectSyntheticDiff(candidate, {
      round: 1,
      surface: 'snapshot',
      path: ['parts', 'climate', 'airTemperatureC'],
      kind: 'value',
      value: 999,
    });
    const detected = compareTrajectories(baseline, mutated, { fieldTolerances });
    syntheticDiffCheck = {
      detected: !detected.equal,
      firstDiff: detected.firstDiff,
    };
  }

  let recovery = null;
  if (opts.includeRecovery) {
    recovery = await runRecoverySuite({ repoRoot: candRoot, tempRoot: opts.tempRoot });
  }

  const output = {
    schemaVersion: 1,
    mode: opts.mode,
    generatedAtIso: new Date().toISOString(),
    config: {
      baselineCwd: baseRoot,
      candidateCwd: candRoot,
      workload: opts.workload,
      rounds: opts.rounds,
      manifestPath: opts.manifestPath,
      checkpointMode: opts.checkpointMode,
      seed: opts.seed,
      includeCatchUp: opts.includeCatchUp,
    },
    baselineMeta: baseline.metadata,
    candidateMeta: candidate.metadata,
    comparison,
    syntheticDiffCheck,
    recovery,
  };

  const passed = comparison.equal
    && comparison.conservationOk
    && (!syntheticDiffCheck || syntheticDiffCheck.detected)
    && (!recovery || recovery.passed);

  if (opts.outPath) {
    const absOut = resolve(opts.outPath);
    mkdirSync(resolve(absOut, '..'), { recursive: true });
    writeFileSync(absOut, `${JSON.stringify(output, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({
      outPath: absOut,
      passed,
      equal: comparison.equal,
      diffCount: comparison.diffCount,
      conservationOk: comparison.conservationOk,
      syntheticDiffDetected: syntheticDiffCheck?.detected ?? null,
      recoveryPassed: recovery?.passed ?? null,
      physicalPowerLossDurabilityTested: recovery?.durabilityScope?.physicalPowerLossDurabilityTested ?? null,
    }, null, 2)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  }

  if (!passed) process.exitCode = 1;
  return output;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === THIS_FILE;
if (isMain) {
  runEquivalenceCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
