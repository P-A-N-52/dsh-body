import { readFileSync } from 'node:fs';
import { isPlainObject as isRecord } from '../json-safe.js';

const DEFAULT_PACKAGE_JSON_URL = new URL('../package.json', import.meta.url);

let cachedBuildInfo = null;

function readNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value) {
    throw new Error(`${label} must be a nonempty trimmed string`);
  }
  return value;
}

export function assertBuildInfo(value, path = 'buildInfo') {
  if (value === undefined) return;
  if (!isRecord(value)) {
    throw new Error(`Invalid ${path}: expected a plain object`);
  }
  const allowedKeys = new Set(['packageName', 'packageVersion', 'gitCommit']);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Invalid ${path}: unknown key "${key}"`);
    }
  }
  readNonEmptyString(value.packageName, `${path}.packageName`);
  readNonEmptyString(value.packageVersion, `${path}.packageVersion`);
  if (value.gitCommit !== undefined) {
    readNonEmptyString(value.gitCommit, `${path}.gitCommit`);
  }
}

export function readBuildInfo(packageJsonUrl = DEFAULT_PACKAGE_JSON_URL) {
  const pkg = JSON.parse(readFileSync(packageJsonUrl, 'utf8'));
  const packageName = readNonEmptyString(pkg?.name, 'package.json name');
  const packageVersion = readNonEmptyString(pkg?.version, 'package.json version');
  const buildInfo = { packageName, packageVersion };
  const staticCommit = pkg?.dshBodyBuild?.gitCommit;
  if (typeof staticCommit === 'string' && staticCommit.trim()) {
    buildInfo.gitCommit = staticCommit.trim();
  }
  return buildInfo;
}

export function getBuildInfo() {
  if (cachedBuildInfo === null) {
    cachedBuildInfo = Object.freeze(readBuildInfo());
  }
  return { ...cachedBuildInfo };
}
