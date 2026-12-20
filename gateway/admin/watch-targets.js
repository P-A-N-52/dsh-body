import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPlainObject as isRecord } from '../../json-safe.js';
import { bodyFileUrl } from '../../lib/body-files.js';
import { preparedCheckpointVersion } from '../checkpoint.js';
import { readManifest } from '../config.js';
import { resolveBodiesJsonPath } from './bodies-file.js';
import { readRawCheckpoint } from './files.js';
import { DEFAULT_MANIFEST_PATH, PACKAGE_ROOT, resolveBodyManifestPath } from './paths.js';

export function computeWatchTargets({ rootStatePath = null, entries = [], specsById = new Map() } = {}) {
  const bodiesJsonPath = resolveBodiesJsonPath({ rootStatePath, entries });
  const bodies = [];
  for (const entry of entries) {
    const spec = specsById.get(entry.id) ?? {};
    const statePath = spec.statePath ?? entry.gateway.getStatePath?.() ?? null;
    const manifestPaths = new Set();
    const watchDirs = new Set();
    let touchesPackage = false;

    let raw = null;
    if (statePath && existsSync(statePath)) {
      try { raw = readRawCheckpoint(statePath); } catch { /* ignore */ }
    }
    const isV3 = raw?.schemaVersion === preparedCheckpointVersion && isRecord(raw.bodyDefinition);
    if (isV3) {
      for (const scriptEntry of raw.bodyDefinition.scripts ?? []) {
        const ref = typeof scriptEntry === 'string' ? scriptEntry : scriptEntry?.path;
        if (typeof ref !== 'string') continue;
        try {
          const absPath = fileURLToPath(bodyFileUrl(ref));
          watchDirs.add(dirname(absPath));
          if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
        } catch { /* ignore */ }
      }
      for (const initRef of raw.bodyDefinition.startupScripts ?? []) {
        if (typeof initRef !== 'string') continue;
        try {
          const absPath = fileURLToPath(bodyFileUrl(initRef));
          watchDirs.add(dirname(absPath));
          if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
        } catch { /* ignore */ }
      }
    } else {
      const manifestPath = resolveBodyManifestPath(spec);
      if (manifestPath) {
        manifestPaths.add(manifestPath);
        const nsfwPath = join(PACKAGE_ROOT, 'body-modules-nsfw.json');
        if (manifestPath === DEFAULT_MANIFEST_PATH || manifestPath.startsWith(PACKAGE_ROOT)) {
          manifestPaths.add(nsfwPath);
        }
        if (existsSync(manifestPath)) {
          try {
            const manifest = readManifest(manifestPath);
            for (const s of manifest.scripts) {
              const absPath = fileURLToPath(s.url);
              watchDirs.add(dirname(absPath));
              if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
            }
            for (const u of manifest.initializers) {
              const absPath = fileURLToPath(u);
              watchDirs.add(dirname(absPath));
              if (absPath.startsWith(PACKAGE_ROOT)) touchesPackage = true;
            }
          } catch { /* ignore */ }
        }
      }
    }
    if (touchesPackage) {
      watchDirs.add(join(PACKAGE_ROOT, 'lib'));
    }
    bodies.push({
      id: entry.id,
      manifestPaths: [...manifestPaths],
      watchDirs: [...watchDirs],
    });
  }
  return { bodiesJsonPath, bodies };
}
