import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isPlainObject as isRecord } from '../../json-safe.js';
import { writeTextAtomically } from '../../lib/atomic-write.js';
import { backupFileIfExists, pruneManagedBackups } from './files.js';

export function resolveBodiesJsonPath({ rootStatePath = null, entries = [] } = {}) {
  const baseState = rootStatePath ?? entries[0]?.gateway?.getStatePath?.();
  if (!baseState) return null;
  return join(dirname(resolve(baseState)), 'bodies.json');
}

export function snapshotCurrentBodiesMap({ rootStatePath = null, entries = [], specsById = new Map() } = {}) {
  const file = resolveBodiesJsonPath({ rootStatePath, entries });
  if (file && existsSync(file)) {
    try {
      const existing = JSON.parse(readFileSync(file, 'utf8'));
      if (isRecord(existing?.bodies)) return structuredClone(existing.bodies);
    } catch { /* fall through */ }
  }
  const map = {};
  for (const entry of entries) {
    const spec = specsById.get(entry.id);
    const statePath = spec?.statePath ?? entry.gateway.getStatePath?.();
    const port = Number.isInteger(spec?.port) && spec.port > 0
      ? spec.port
      : (entry.gateway.port ?? 3210);
    map[entry.id] = {
      ...(statePath ? { statePath } : {}),
      port,
      ...(spec?.manifestPath !== undefined ? { manifestPath: spec.manifestPath } : {}),
    };
  }
  return map;
}

export function writeBodiesJsonAtomically({
  file,
  bodiesMap,
  nextDefaultId,
  nextSessions,
  stamp,
  onWrite = null,
}) {
  const backupPath = backupFileIfExists(file, stamp);
  const data = {
    ...(nextDefaultId ? { default: nextDefaultId } : {}),
    bodies: bodiesMap,
    sessions: nextSessions,
  };
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  writeTextAtomically(file, serialized);
  const lastWrite = { content: serialized, atMs: Date.now() };
  onWrite?.(lastWrite);
  pruneManagedBackups(file, { protect: backupPath ? [backupPath] : [] });
  return { file, lastWrite };
}
