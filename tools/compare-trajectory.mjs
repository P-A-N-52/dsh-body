import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readJsonArg } from './model-validation/replay-manifest.mjs';
import {
  defaultIndexRelPath,
  defaultRepoRoot,
  defaultSourceIndexRelPath,
  runTrajectoryComparison,
} from './model-validation/runner.mjs';

function parseArgs(argv) {
  let repoRoot = defaultRepoRoot;
  let indexPath = defaultIndexRelPath;
  let sourceIndexPath = defaultSourceIndexRelPath;
  let caseId = null;
  let candidateArg = null;
  let fitReportPath = null;
  let outPath = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repo-root') {
      repoRoot = resolve(argv[++i]);
    } else if (arg === '--index') {
      indexPath = argv[++i];
    } else if (arg === '--source-index') {
      sourceIndexPath = argv[++i];
    } else if (arg === '--case') {
      caseId = argv[++i];
    } else if (arg === '--candidate') {
      candidateArg = argv[++i];
    } else if (arg === '--fit-report') {
      fitReportPath = argv[++i];
    } else if (arg === '--out') {
      outPath = argv[++i];
    } else if (!arg.startsWith('-') && caseId === null) {
      caseId = arg;
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }
  if (!caseId) {
    throw new Error('Usage: node tools/compare-trajectory.mjs --case <caseId> [--candidate <json|file>] [--fit-report <file>] [--out <file>]');
  }
  if (candidateArg && fitReportPath) {
    throw new Error('Specify either --candidate or --fit-report, not both');
  }
  return { repoRoot, indexPath, sourceIndexPath, caseId, candidateArg, fitReportPath, outPath };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  let candidateOverrides = null;
  if (args.candidateArg) {
    candidateOverrides = readJsonArg(args.candidateArg, '--candidate');
  } else if (args.fitReportPath) {
    const fitReport = JSON.parse(readFileSync(resolve(args.fitReportPath), 'utf8'));
    if (!fitReport?.best?.overrides || typeof fitReport.best.overrides !== 'object') {
      throw new Error(`Fit report "${args.fitReportPath}" does not contain best.overrides`);
    }
    candidateOverrides = fitReport.best.overrides;
  }

  const report = await runTrajectoryComparison({
    repoRoot: args.repoRoot,
    indexPath: args.indexPath,
    sourceIndexPath: args.sourceIndexPath,
    caseId: args.caseId,
    candidateOverrides,
  });

  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (args.outPath) {
    const absOut = resolve(args.outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, text, 'utf8');
  } else {
    process.stdout.write(text);
  }
}
