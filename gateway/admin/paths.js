import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DEFAULT_MANIFEST_PATH = fileURLToPath(new URL('../../body-modules.json', import.meta.url));

export function resolveBodyManifestPath(spec) {
  if (spec?.manifestPath === null) return null;
  if (typeof spec?.manifestPath === 'string' && spec.manifestPath.trim()) {
    return resolve(spec.manifestPath);
  }
  return DEFAULT_MANIFEST_PATH;
}
