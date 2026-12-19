import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  auditIndependentValidation,
  runIndependentValidationPlan,
} from './model-validation/gate.mjs';
import {
  defaultIndexRelPath,
  defaultRepoRoot,
  defaultSourceIndexRelPath,
} from './model-validation/runner.mjs';

function parseArgs(argv) {
  let repoRoot = defaultRepoRoot;
  let indexPath = defaultIndexRelPath;
  let sourceIndexPath = defaultSourceIndexRelPath;
  let planId = null;
  let outPath = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repo-root') {
      repoRoot = resolve(argv[++i]);
    } else if (arg === '--index') {
      indexPath = argv[++i];
    } else if (arg === '--source-index') {
      sourceIndexPath = argv[++i];
    } else if (arg === '--plan') {
      planId = argv[++i];
    } else if (arg === '--out') {
      outPath = argv[++i];
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }
  return { repoRoot, indexPath, sourceIndexPath, planId, outPath };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const report = args.planId
    ? await runIndependentValidationPlan({
      repoRoot: args.repoRoot,
      indexPath: args.indexPath,
      sourceIndexPath: args.sourceIndexPath,
      planId: args.planId,
    })
    : auditIndependentValidation({
      repoRoot: args.repoRoot,
      indexPath: args.indexPath,
      sourceIndexPath: args.sourceIndexPath,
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
