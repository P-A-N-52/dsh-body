import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPlainObject as isRecord } from '../json-safe.js';

const DEFAULT_PACKAGE_JSON_URL = new URL('../package.json', import.meta.url);

function deployedRevisionUrl(packageJsonUrl) {
  if (packageJsonUrl instanceof URL) {
    return new URL('./.deployed-git-revision', packageJsonUrl);
  }
  if (typeof packageJsonUrl === 'string' && /^file:/i.test(packageJsonUrl)) {
    return new URL('./.deployed-git-revision', packageJsonUrl);
  }
  return pathToFileURL(join(dirname(resolve(String(packageJsonUrl))), '.deployed-git-revision'));
}

let cachedBuildInfo = null;

function readNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value) {
    throw new Error(`${label} must be a nonempty trimmed string`);
  }
  return value;
}

const ALLOWED_BUILD_INFO_KEYS = new Set(['packageName', 'packageVersion', 'gitCommit']);

export function assertBuildInfo(value, path = 'buildInfo') {
  if (value === undefined) return;
  if (!isRecord(value)) {
    throw new Error(`Invalid ${path}: expected a plain object`);
  }
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (!ALLOWED_BUILD_INFO_KEYS.has(key)) {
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
  let gitCommit = typeof staticCommit === 'string' && staticCommit.trim()
    ? staticCommit.trim()
    : null;
  if (!gitCommit) {
    try {
      const deployedCommit = readFileSync(deployedRevisionUrl(packageJsonUrl), 'utf8').trim();
      if (deployedCommit) gitCommit = deployedCommit;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  if (gitCommit) buildInfo.gitCommit = gitCommit;
  return buildInfo;
}

export function getBuildInfo() {
  if (cachedBuildInfo === null) {
    cachedBuildInfo = Object.freeze(readBuildInfo());
  }
  return { ...cachedBuildInfo };
}
