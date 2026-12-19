import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  defaultIndexRelPath,
  defaultRepoRoot,
  defaultSourceIndexRelPath,
  loadBenchmarkRegistry,
} from './model-validation/runner.mjs';

function parseArgs(argv) {
  let repoRoot = defaultRepoRoot;
  let indexPath = defaultIndexRelPath;
  let sourceIndexPath = defaultSourceIndexRelPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repo-root') {
      repoRoot = resolve(argv[++i]);
    } else if (arg === '--index') {
      indexPath = argv[++i];
    } else if (arg === '--source-index') {
      sourceIndexPath = argv[++i];
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }
  return { repoRoot, indexPath, sourceIndexPath };
}

export function validateBenchmarks(options = {}) {
  const registry = loadBenchmarkRegistry(options);
  return {
    ok: true,
    indexPath: registry.indexPath,
    indexSha256: registry.indexSha256,
    datasets: registry.datasetsById.size,
    cases: registry.casesById.size,
    fits: registry.fitsById.size,
    plans: registry.plansById.size,
    parameterStatusCounts: registry.parameterCatalog.statusCounts,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = validateBenchmarks(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
