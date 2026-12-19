import { constants as fsConstants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isPlainObject as isRecord } from '../json-safe.js';

export function createPreMigrationBackup(statePath, { stamp = Date.now() } = {}) {
  const source = resolve(statePath);
  if (!existsSync(source)) return null;
  const safeStamp = Number.isSafeInteger(stamp) && stamp >= 0 ? stamp : Date.now();
  const base = `${source}.pre-migration.${safeStamp}`;

  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = attempt === 0 ? `${base}.bak` : `${base}.${attempt}.bak`;
    try {
      copyFileSync(source, candidate, fsConstants.COPYFILE_EXCL);
      return candidate;
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error(`Could not allocate a unique pre-migration backup file for ${source}`);
}

export function rollbackBodyState({ statePath, backupPath } = {}) {
  if (typeof statePath !== 'string' || !statePath) {
    throw new TypeError('statePath is required for rollbackBodyState');
  }
  if (typeof backupPath !== 'string' || !backupPath) {
    throw new TypeError('backupPath is required for rollbackBodyState');
  }
  const target = resolve(statePath);
  const backup = resolve(backupPath);
  if (!existsSync(backup)) {
    throw new Error(`Rollback backup not found at ${backup}`);
  }
  const raw = readFileSync(backup);
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    throw new Error(`Rollback backup at ${backup} is not valid JSON: ${error.message}`, { cause: error });
  }
  if (!isRecord(parsed)) {
    throw new Error(`Rollback backup at ${backup} must contain a JSON object`);
  }

  mkdirSync(dirname(target), { recursive: true });
  const tempPath = `${target}.${process.pid}.${Date.now()}.rollback.tmp`;
  try {
    writeFileSync(tempPath, raw);
    renameSync(tempPath, target);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
  return { statePath: target, backupPath: backup, bytes: raw.length };
}
