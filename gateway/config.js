import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isPlainObject as isRecord } from '../json-safe.js';
import { bodyFileReference, bodyFileUrl } from '../lib/body-files.js';
import { readThermalDefaults } from '../lib/thermal-profile.js';

export const heartbeatSeconds = 60;
export const maxNotificationTextLength = 4000;

const defaultCatchUpMinutes = 720;
const defaultScriptTimeoutMs = 10_000;

/** Optional NSFW DLC manifest: merged after the main manifest when the file exists next to it, silently skipped otherwise. */
export const nsfwManifestFilename = 'body-modules-nsfw.json';

function parseManifest(spec, scriptUrl) {
  const {
    startupScripts = [], scripts, thermalDefaults, optionalScripts,
    catchUpMinutes = defaultCatchUpMinutes, scriptTimeoutMs = defaultScriptTimeoutMs,
  } = spec;
  if (!Array.isArray(scripts) || !Array.isArray(startupScripts)) {
    throw new Error('scripts and startupScripts must be arrays');
  }
  if (optionalScripts !== undefined && !Array.isArray(optionalScripts)) {
    throw new Error('optionalScripts must be an array of manifest-relative paths');
  }
  if (!Number.isSafeInteger(catchUpMinutes) || catchUpMinutes < 0) {
    throw new Error('catchUpMinutes must be a nonnegative integer');
  }
  if (!Number.isInteger(scriptTimeoutMs) || scriptTimeoutMs < 1 || scriptTimeoutMs > 2_147_483_647) {
    throw new Error('scriptTimeoutMs must be a positive integer within the timer range');
  }
  function readScript(entry) {
    if (typeof entry === 'string') return { url: scriptUrl(entry), inject: null };
    if (!isRecord(entry)) throw new Error('An entry in scripts must be a path or an object with a path');

    const { path: relativePath, inject = {}, features } = entry;
    const url = scriptUrl(relativePath);
    if (!isRecord(inject)) throw new Error(`inject for ${relativePath} must be an object`);
    const bindings = Object.entries(inject);
    for (const [alias, statePath] of bindings) {
      if (!alias || !Array.isArray(statePath) || statePath.length === 0
        || statePath.some((key) => typeof key !== 'string' || !key)) {
        throw new Error(`inject for ${relativePath} must map names to [partId, ...stateKeys]`);
      }
    }
    let normalizedFeatures;
    if (features !== undefined) {
      if (!Array.isArray(features)) {
        throw new Error(`features for ${relativePath} must be an array of unique nonempty strings`);
      }
      const seen = new Set();
      normalizedFeatures = [];
      for (let index = 0; index < features.length; index++) {
        const feature = features[index];
        if (!(index in features) || typeof feature !== 'string' || !feature || feature.trim() !== feature || feature.length > 64) {
          throw new Error(`features for ${relativePath} must be an array of unique nonempty strings`);
        }
        if (seen.has(feature)) {
          throw new Error(`features for ${relativePath} contains duplicate feature "${feature}"`);
        }
        seen.add(feature);
        normalizedFeatures.push(feature);
      }
    }
    return {
      url,
      inject: bindings,
      ...(normalizedFeatures === undefined ? {} : { features: normalizedFeatures }),
    };
  }

  return {
    initializers: startupScripts.map(scriptUrl),
    scripts: scripts.map(readScript),
    // 可选脚本条目（缺文件时静默降级；见 dropMissingScripts）。声明值是清单相对路径数组。
    optionalScripts: Array.isArray(optionalScripts) ? [...optionalScripts] : [],
    thermalDefaults: readThermalDefaults(thermalDefaults),
    catchUpMinutes,
    scriptTimeoutMs,
  };
}

function parseManifestFile(spec, path) {
  return parseManifest(spec, (entry) => {
    if (typeof entry !== 'string' || !entry || isAbsolute(entry) || entry.startsWith('file:')) {
      throw new Error('Script paths must be relative to the manifest');
    }
    return pathToFileURL(resolve(dirname(path), entry)).href;
  });
}

export function readManifestFile(path) {
  return parseManifestFile(JSON.parse(readFileSync(path, 'utf8')), path);
}

export function readBodyCreation(path) {
  const spec = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(spec) || spec.schemaVersion !== 1) throw new Error('Body creation JSON requires schemaVersion 1');
  if (spec.profile !== undefined && !isRecord(spec.profile)) throw new Error('Body creation profile must be an object');
  if (spec.parameters !== undefined && !isRecord(spec.parameters)) throw new Error('Body creation parameters must be an object');
  const manifest = dropMissingScripts(parseManifestFile(spec, path), path);
  if (manifest.scripts.length === 0) throw new Error('Body creation JSON must select at least one available script');
  return { spec, manifest };
}

export function saveBodyManifest({ scripts, initializers, thermalDefaults, catchUpMinutes, scriptTimeoutMs }) {
  return {
    scripts: scripts.map(({ url, inject, features }) => {
      const path = bodyFileReference(url);
      if (inject === null && features === undefined) return path;
      return {
        path,
        ...(inject === null ? {} : { inject: Object.fromEntries(inject) }),
        ...(features === undefined ? {} : { features: [...features] }),
      };
    }),
    startupScripts: initializers.map(bodyFileReference),
    thermalDefaults,
    catchUpMinutes,
    scriptTimeoutMs,
  };
}

export function restoreBodyManifest(definition) {
  return parseManifest(definition, bodyFileUrl);
}

/**
 * 可选脚本条目的存在性裁剪。只有清单显式列入 `optionalScripts` 的条目才允许静默降级：
 * 解析后文件不存在时把该条目丢弃（记录进返回值 `missingScripts`），其余（必填）条目缺
 * 文件照常抛错——清单损坏绝不能被静默吞掉。
 *
 * 现有唯一用途是脂质预设清单自带的 `sexual-response` 条目（`optionalScripts` 列入
 * `../../human-organs/sexual-response/response.ts` 与 `desire.ts`）：裸主仓（未拉 NSFW 包）
 * 没有这些文件，预设照常启动（条目静默降级）；拉包（主仓根目录放入清单与器官目录符号链接）后
 * 同一路径解析到包仓的模块，条目恢复完整装载。同一相对路径两种布局统一，不需要两份清单。
 */
function dropMissingScripts(manifest, manifestPath) {
  const directory = dirname(manifestPath);
  const optionalSet = new Set(manifest.optionalScripts ?? []);
  const kept = [];
  const missingScripts = [];
  for (const script of manifest.scripts) {
    const scriptPath = fileURLToPath(script.url);
    if (existsSync(scriptPath)) {
      kept.push(script);
      continue;
    }
    const entry = relative(directory, scriptPath).split('\\').join('/');
    if (!optionalSet.has(entry) && !optionalSet.has(`./${entry}`)) {
      throw new Error(`Manifest script not found: ${entry} (declare it in optionalScripts to allow silent degradation)`);
    }
    missingScripts.push(entry);
  }
  if (missingScripts.length > 0) return { ...manifest, scripts: kept, missingScripts };
  return manifest;
}

/**
 * 读取清单；同目录存在 NSFW DLC 清单（`body-modules-nsfw.json`）时把它的脚本合并装载
 * （追加在主清单之后），清单文件不存在时静默降级为纯主清单模式，绝不报错；
 * 清单存在但内容非法时照常抛错。`mergeNsfw: false` 跳过 DLC 检测，只读主清单本身。
 * 合并后对全部脚本条目（含 DLC 侧）做一次缺文件核对：只有 `optionalScripts` 声明的
 * 可选条目才静默裁剪（见 `dropMissingScripts`），必填条目缺失抛错。
 */
export function readManifest(path, options = {}) {
  const manifest = readManifestFile(path);
  if (options.mergeNsfw === false) return dropMissingScripts(manifest, path);
  const nsfwManifestPath = join(dirname(path), nsfwManifestFilename);
  if (!existsSync(nsfwManifestPath)) return dropMissingScripts(manifest, path);
  const nsfwManifest = readManifestFile(nsfwManifestPath);
  // 可选声明取两份清单的并集：主清单与 DLC 清单各自声明自己的可选条目。
  const optionalScripts = [...new Set([...manifest.optionalScripts, ...nsfwManifest.optionalScripts])];
  const merged = { ...manifest, optionalScripts, scripts: [...manifest.scripts, ...nsfwManifest.scripts] };
  return dropMissingScripts(merged, path);
}
