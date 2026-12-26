import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_REPO_ROOT, DEFAULT_TEMP_ROOT, prepareIsolatedTempRoot } from './perf/harness.mjs';
import {
  assertAllowedBenchmarkDir,
  DEFAULT_PERSISTENT_DISK_ROOT,
  runBacklogAndQueriesScenario,
  runLogRotationScenario,
  runMultiBodyScenario,
  runRealTimeIdleScenario,
  runResourceReleaseScenario,
} from './perf/scale.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);

function usage() {
  return [
    'Usage: node tools/perf-scale.mjs [options]',
    'Options:',
    '  --scenario <multibody|backlog-queries|log-rotation|idle-realtime|resource-release|all>',
    '  --media <tmpfs|disk|both>       (default: tmpfs)',
    '  --tmpfs-root <dir>              (default: /tmp/dsh-body)',
    '  --disk-root <dir>               (default: ~/.cache/dsh-body-perf-disk)',
    '  --bodies <csv>                  (default: 1,2,4)',
    '  --schedule <sync|staggered|both> (default: both)',
    '  --rounds <int>                  (multibody/backlog override)',
    '  --warmup <int>                  (default: 15)',
    '  --backlog <int>                 (default: 800)',
    '  --max-state-history <int>       (default: 500)',
    '  --rotations <int>               (default: 3)',
    '  --idle-seconds <num>            (default: 10)',
    '  --manifest <path>               (default: body-modules.json)',
    '  --checkpoint-mode <v2|v3>       (default: v3)',
    '  --out <file>',
    '  -h, --help',
  ].join('\n');
}

function parseIntFlag(name, raw, { min = 1 } = {}) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`--${name} must be an integer >= ${min}; got ${String(raw)}`);
  }
  return value;
}

export function parseArgs(argv) {
  const opts = {
    scenario: 'multibody',
    media: 'tmpfs',
    tmpfsRoot: DEFAULT_TEMP_ROOT,
    diskRoot: DEFAULT_PERSISTENT_DISK_ROOT,
    bodies: [1, 2, 4],
    schedule: 'both',
    rounds: null,
    warmup: 15,
    backlog: 800,
    maxStateHistory: 500,
    rotations: 3,
    idleSeconds: 10,
    manifestPath: 'body-modules.json',
    checkpointMode: 'v3',
    outPath: null,
    workerTask: null,
    optionsFile: null,
    resultFile: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { opts.help = true; continue; }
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
      case '--media': opts.media = take(); break;
      case '--tmpfs-root': opts.tmpfsRoot = take(); break;
      case '--disk-root': opts.diskRoot = take(); break;
      case '--bodies': opts.bodies = take().split(',').map((s) => parseIntFlag('bodies', s.trim(), { min: 1 })); break;
      case '--schedule': opts.schedule = take(); break;
      case '--rounds': opts.rounds = parseIntFlag('rounds', take(), { min: 1 }); break;
      case '--warmup': opts.warmup = parseIntFlag('warmup', take(), { min: 0 }); break;
      case '--backlog': opts.backlog = parseIntFlag('backlog', take(), { min: 0 }); break;
      case '--max-state-history': opts.maxStateHistory = parseIntFlag('max-state-history', take(), { min: 5 }); break;
      case '--rotations': opts.rotations = parseIntFlag('rotations', take(), { min: 1 }); break;
      case '--idle-seconds': {
        const val = Number(take());
        if (!Number.isFinite(val) || val <= 0) throw new RangeError(`--idle-seconds must be > 0`);
        opts.idleSeconds = val;
        break;
      }
      case '--manifest': opts.manifestPath = take(); break;
      case '--checkpoint-mode': opts.checkpointMode = take(); break;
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

function spawnTask(task, taskOpts, orchDir, tag) {
  const optionsFile = join(orchDir, `opts-${tag}.json`);
  const resultFile = join(orchDir, `res-${tag}.json`);
  writeFileSync(optionsFile, JSON.stringify(taskOpts));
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
        rejectPromise(new Error(`Scale worker ${tag} exited code=${code} signal=${signal}: ${stderr.trim()}`));
        return;
      }
      if (!existsSync(resultFile)) {
        rejectPromise(new Error(`Scale worker ${tag} missing result file ${resultFile}`));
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

async function runWorkerTask(task, opts) {
  if (task === 'multibody') return runMultiBodyScenario(opts);
  if (task === 'backlog-queries') return runBacklogAndQueriesScenario(opts);
  if (task === 'log-rotation') return runLogRotationScenario(opts);
  if (task === 'idle-realtime') return runRealTimeIdleScenario(opts);
  if (task === 'resource-release') return runResourceReleaseScenario(opts);
  throw new Error(`Unknown scale worker task: ${task}`);
}

export async function runScaleCli(rawArgv = process.argv.slice(2)) {
  const opts = parseArgs(rawArgv);
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return null;
  }
  if (opts.workerTask) {
    const workerOpts = JSON.parse(readFileSync(opts.optionsFile, 'utf8'));
    const result = await runWorkerTask(opts.workerTask, workerOpts);
    writeFileSync(opts.resultFile, JSON.stringify(result));
    return result;
  }

  const mediaList = opts.media === 'both'
    ? [
      { label: 'tmpfs', workRoot: opts.tmpfsRoot, requirePersistent: false },
      { label: 'disk', workRoot: opts.diskRoot, requirePersistent: true },
    ]
    : opts.media === 'disk'
      ? [{ label: 'disk', workRoot: opts.diskRoot, requirePersistent: true }]
      : [{ label: 'tmpfs', workRoot: opts.tmpfsRoot, requirePersistent: false }];

  const orchDir = prepareIsolatedTempRoot(opts.tmpfsRoot, 'perf-scale-orch-');
  const results = {};
  try {
    for (const medium of mediaList) {
      assertAllowedBenchmarkDir(medium.workRoot, { repoRoot: DEFAULT_REPO_ROOT, requirePersistent: medium.requirePersistent });
      const bucket = {};
      const base = {
        repoRoot: DEFAULT_REPO_ROOT,
        manifestPath: opts.manifestPath,
        checkpointMode: opts.checkpointMode,
        workRoot: medium.workRoot,
        requirePersistent: medium.requirePersistent,
      };

      if (opts.scenario === 'multibody' || opts.scenario === 'all') {
        const schedules = opts.schedule === 'both' ? ['sync', 'staggered'] : [opts.schedule];
        bucket.multibody = [];
        for (const bodyCount of opts.bodies) {
          for (const scheduleMode of schedules) {
            const res = await spawnTask('multibody', {
              ...base,
              bodyCount,
              scheduleMode,
              warmup: opts.warmup,
              rounds: opts.rounds ?? 100,
            }, orchDir, `${medium.label}-mb-${bodyCount}-${scheduleMode}`);
            bucket.multibody.push(res);
          }
        }
      }
      if (opts.scenario === 'backlog-queries' || opts.scenario === 'all') {
        bucket.backlogQueries = await spawnTask('backlog-queries', {
          ...base,
          backlogActions: opts.backlog,
          rounds: opts.rounds ?? 60,
        }, orchDir, `${medium.label}-backlog`);
      }
      if (opts.scenario === 'log-rotation' || opts.scenario === 'all') {
        bucket.logRotation = await spawnTask('log-rotation', {
          ...base,
          maxStateHistory: opts.maxStateHistory,
          rotationsTarget: opts.rotations,
          rounds: opts.rounds,
        }, orchDir, `${medium.label}-rot`);
      }
      if (opts.scenario === 'idle-realtime' || opts.scenario === 'all') {
        bucket.idleRealtime = await spawnTask('idle-realtime', {
          ...base,
          idleSeconds: opts.idleSeconds,
        }, orchDir, `${medium.label}-idle`);
      }
      if (opts.scenario === 'resource-release' || opts.scenario === 'all') {
        bucket.resourceRelease = await spawnTask('resource-release', base, orchDir, `${medium.label}-rel`);
      }
      results[medium.label] = bucket;
    }

    const output = {
      schemaVersion: 1,
      scenario: opts.scenario,
      media: opts.media,
      generatedAtIso: new Date().toISOString(),
      results,
    };

    if (opts.outPath) {
      const absOut = resolve(opts.outPath);
      mkdirSync(resolve(absOut, '..'), { recursive: true });
      writeFileSync(absOut, `${JSON.stringify(output, null, 2)}\n`);
      process.stdout.write(`${JSON.stringify({ outPath: absOut, scenario: opts.scenario, media: opts.media }, null, 2)}\n`);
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
  runScaleCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
