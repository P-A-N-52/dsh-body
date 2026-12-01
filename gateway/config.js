import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPlainObject as isRecord } from '../json-safe.js';
import { readThermalDefaults } from '../lib/thermal-profile.js';

export const heartbeatSeconds = 60;
export const maxNotificationTextLength = 4000;

const defaultCatchUpMinutes = 720;
const defaultScriptTimeoutMs = 10_000;

/** Optional NSFW DLC manifest: merged after the main manifest when the file exists next to it, silently skipped otherwise. */
export const nsfwManifestFilename = 'body-modules-nsfw.json';

export function readManifestFile(path) {
  const {
    startupScripts = [], scripts, thermalDefaults,
    catchUpMinutes = defaultCatchUpMinutes, scriptTimeoutMs = defaultScriptTimeoutMs,
  } = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(scripts) || !Array.isArray(startupScripts)) {
    throw new Error('scripts and startupScripts must be arrays');
  }
  if (!Number.isSafeInteger(catchUpMinutes) || catchUpMinutes < 0) {
    throw new Error('catchUpMinutes must be a nonnegative integer');
  }
  if (!Number.isInteger(scriptTimeoutMs) || scriptTimeoutMs < 1 || scriptTimeoutMs > 2_147_483_647) {
    throw new Error('scriptTimeoutMs must be a positive integer within the timer range');
  }
  const directory = dirname(path);
  const scriptUrl = (relativePath) => {
    if (typeof relativePath !== 'string' || !relativePath || isAbsolute(relativePath)) {
      throw new Error('Script paths must be relative to the manifest');
    }
    return pathToFileURL(resolve(directory, relativePath)).href;
  };

  function readScript(entry) {
    if (typeof entry === 'string') return { url: scriptUrl(entry), inject: null };
    if (!isRecord(entry)) throw new Error('An entry in scripts must be a path or an object with a path');

    const { path: relativePath, inject = {} } = entry;
    const url = scriptUrl(relativePath);
    if (!isRecord(inject)) throw new Error(`inject for ${relativePath} must be an object`);
    const bindings = Object.entries(inject);
    for (const [alias, statePath] of bindings) {
      if (!alias || !Array.isArray(statePath) || statePath.length === 0
        || statePath.some((key) => typeof key !== 'string' || !key)) {
        throw new Error(`inject for ${relativePath} must map names to [partId, ...stateKeys]`);
      }
    }
    return { url, inject: bindings };
  }

  return {
    initializers: startupScripts.map(scriptUrl),
    scripts: scripts.map(readScript),
    thermalDefaults: readThermalDefaults(thermalDefaults),
    catchUpMinutes,
    scriptTimeoutMs,
  };
}

/**
 * 读取清单；同目录存在 NSFW DLC 清单（`body-modules-nsfw.json`）时把它的脚本合并装载
 * （追加在主清单之后），清单文件不存在时静默降级为纯主清单模式，绝不报错；
 * 清单存在但内容非法时照常抛错。`mergeNsfw: false` 跳过 DLC 检测，只读主清单本身。
 */
export function readManifest(path, options = {}) {
  const manifest = readManifestFile(path);
  if (options.mergeNsfw === false) return manifest;
  const nsfwManifestPath = join(dirname(path), nsfwManifestFilename);
  if (!existsSync(nsfwManifestPath)) return manifest;
  const nsfwScripts = readManifestFile(nsfwManifestPath).scripts;
  return { ...manifest, scripts: [...manifest.scripts, ...nsfwScripts] };
}
