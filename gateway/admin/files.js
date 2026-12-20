import {
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { writeJsonAtomically } from '../../lib/atomic-write.js';

export function atomicWriteJson(filePath, data) {
  writeJsonAtomically(filePath, data);
}

const MANAGED_BACKUP_KEEP = 5;

export function backupFileIfExists(filePath, stamp) {
  if (!existsSync(filePath)) return null;
  const backupPath = `${filePath}.bak.${stamp}`;
  copyFileSync(filePath, backupPath);
  return backupPath;
}

function warnManagedBackupError(message, error) {
  try {
    console.warn(message, error);
  } catch {
    // Backup maintenance warnings must never fail the managed write.
  }
}

export function pruneManagedBackups(filePath, { keep = MANAGED_BACKUP_KEEP, protect = [] } = {}) {
  try {
    const target = resolve(filePath);
    const directory = dirname(target);
    const prefix = `${basename(target)}.bak.`;
    const keepCount = Number.isInteger(keep) && keep > 0 ? keep : MANAGED_BACKUP_KEEP;
    const protectedPaths = new Set(
      [target, ...(Array.isArray(protect) ? protect : [protect])]
        .filter((entry) => typeof entry === 'string' && entry)
        .map((entry) => resolve(entry)),
    );
    const entries = [];
    for (const name of readdirSync(directory)) {
      if (!name.startsWith(prefix)) continue;
      const suffix = name.slice(prefix.length);
      if (!/^\d+$/.test(suffix)) continue;
      const candidate = join(directory, name);
      if (candidate === target) continue;
      let stats;
      try {
        stats = lstatSync(candidate);
      } catch (error) {
        warnManagedBackupError(`Could not inspect managed backup ${candidate}`, error);
        continue;
      }
      if (!stats.isFile()) continue;
      entries.push({ path: candidate, stamp: BigInt(suffix) });
    }
    entries.sort((a, b) => {
      if (a.stamp !== b.stamp) return a.stamp > b.stamp ? -1 : 1;
      return a.path.localeCompare(b.path);
    });
    const retained = new Set();
    if (entries.length > 0) retained.add(entries[0].path);
    for (const entry of entries) {
      if (protectedPaths.has(entry.path)) retained.add(entry.path);
    }
    const capacity = Math.max(keepCount, retained.size);
    for (const entry of entries) {
      if (retained.size >= capacity) break;
      retained.add(entry.path);
    }
    for (const entry of entries) {
      if (retained.has(entry.path)) continue;
      try {
        unlinkSync(entry.path);
      } catch (error) {
        warnManagedBackupError(`Could not delete expired managed backup ${entry.path}`, error);
      }
    }
  } catch (error) {
    warnManagedBackupError(`Could not prune managed backups for ${filePath}`, error);
  }
}

export function readRawCheckpoint(statePath) {
  if (!existsSync(statePath)) return null;
  return JSON.parse(readFileSync(statePath, 'utf8'));
}
