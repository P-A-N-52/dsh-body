import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import {
  EVERYDAY_STARTER_WARDROBE,
  WARDROBE_CATALOG_VERSION,
  buildStarterWardrobeAction,
  summarizeWardrobe,
} from '../lib/wardrobe.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = resolve(REPO_ROOT, 'body-modules.json');

function assertIsolatedStatePath(statePath) {
  if (typeof statePath !== 'string' || statePath.trim() === '') {
    throw new Error('seedStarterWardrobeArchive requires an explicit isolated statePath (--state <path>)');
  }
  const resolved = resolve(statePath.trim());
  const repoRootArchive = resolve(REPO_ROOT, 'body-state.json');
  if (resolved === repoRootArchive) {
    throw new Error(`Refusing to write starter wardrobe into repo-root archive: ${resolved}`);
  }
  return resolved;
}

/**
 * Explicitly and idempotently seed the 6-item everyday starter wardrobe into an isolated body-state.json
 * through a real Gateway tick (atomic commit; never overwrites existing wardrobe instances or resets state).
 */
export async function seedStarterWardrobeArchive({
  statePath,
  manifestPath = DEFAULT_MANIFEST,
  now = Date.now(),
  silent = false,
} = {}) {
  const resolvedState = assertIsolatedStatePath(statePath);
  const resolvedManifest = resolve(manifestPath);
  const fixedNow = typeof now === 'function' ? now : () => now;

  const orig = silent ? { log: console.log, warn: console.warn, error: console.error } : null;
  if (silent) {
    console.log = () => {};
    console.warn = () => {};
    console.error = () => {};
  }

  const gateway = startGateway({
    manifestPath: resolvedManifest,
    statePath: resolvedState,
    port: 0,
    autoTick: false,
    now: fixedNow,
  });

  try {
    await gateway.ready;
    const beforeState = gateway.getState();
    const beforeWardrobe = beforeState?.parts?.clothing?.wardrobe ?? {};
    const beforeIds = new Set(Object.keys(beforeWardrobe));

    const action = {
      id: `seed-starter-${randomUUID().slice(0, 12)}`,
      ...buildStarterWardrobeAction(),
    };
    const submit = gateway.submitAction(action);
    if (submit.statusCode !== 202) {
      throw new Error(`Failed to queue starter wardrobe seed (status ${submit.statusCode}): ${submit.receipt?.error ?? 'unknown error'}`);
    }

    await gateway.tick();

    const afterState = gateway.getState();
    const afterWardrobe = afterState?.parts?.clothing?.wardrobe ?? {};
    const starterIds = EVERYDAY_STARTER_WARDROBE.map((item) => item.instanceId);
    const addedInstanceIds = starterIds.filter((id) => !beforeIds.has(id) && Object.hasOwn(afterWardrobe, id));
    const keptExistingInstanceIds = starterIds.filter((id) => beforeIds.has(id) && Object.hasOwn(afterWardrobe, id));

    return {
      statePath: resolvedState,
      manifestPath: resolvedManifest,
      catalogVersion: WARDROBE_CATALOG_VERSION,
      simulatedSeconds: afterState.simulatedSeconds,
      addedInstanceIds,
      keptExistingInstanceIds,
      totalGarments: Object.keys(afterWardrobe).length,
      items: summarizeWardrobe(afterWardrobe),
    };
  } finally {
    await gateway.stop();
    if (orig) {
      console.log = orig.log;
      console.warn = orig.warn;
      console.error = orig.error;
    }
  }
}

function parseCliArgs(argv) {
  let statePath = null;
  let manifestPath = DEFAULT_MANIFEST;
  let now = Date.now();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--state' && argv[i + 1]) {
      statePath = argv[++i];
    } else if (arg === '--manifest' && argv[i + 1]) {
      manifestPath = argv[++i];
    } else if (arg === '--now' && argv[i + 1]) {
      const parsed = Date.parse(argv[++i]);
      if (!Number.isFinite(parsed)) throw new Error('Invalid --now timestamp');
      now = parsed;
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    }
  }
  return { help: false, statePath, manifestPath, now };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.statePath) {
    process.stderr.write(
      'Usage: node tools/seed-starter-wardrobe.mjs --state <isolated/body-state.json> [--manifest <body-modules.json>] [--now <ISO-8601>]\n',
    );
    process.exit(args.help ? 0 : 1);
  }
  const result = await seedStarterWardrobeArchive({
    statePath: args.statePath,
    manifestPath: args.manifestPath,
    now: args.now,
    silent: true,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
