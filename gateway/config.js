import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
 * 可选脚本条目的存在性裁剪：清单里登记的脚本解析后文件不存在时，把该条目静默丢弃而不是
 * 让 Gateway 启动失败。服务于两类可选内容：
 * - 脂质预设清单自带的 `sexual-response` 条目：裸主仓（未拉 NSFW 包）没有该文件，预设照常
 *   启动（条目静默降级）；拉包（主仓根目录放入清单与器官目录符号链接）后同一路径解析到包
 *   仓的模块，条目恢复完整装载。同一相对路径两种布局统一，不需要两份清单。
 * - 初始清单与 NSFW DLC 清单（`body-modules-nsfw.json`）里的普通必选条目不受影响：它们的
 *   文件随仓库/包一起存在，缺失仍属清单错误，维持“清单存在但内容非法时照常抛错”的语义。
 * `missingScripts` 记录被裁剪的相对路径，供调用方（如测试与 verify 工具）核对降级口径。
 */
function dropMissingScripts(manifest, manifestPath) {
  const directory = dirname(manifestPath);
  const kept = [];
  const missingScripts = [];
  for (const script of manifest.scripts) {
    if (existsSync(fileURLToPath(script.url))) {
      kept.push(script);
    } else {
      missingScripts.push(relative(directory, fileURLToPath(script.url)));
    }
  }
  if (missingScripts.length > 0) return { ...manifest, scripts: kept, missingScripts };
  return manifest;
}

/**
 * 读取清单；同目录存在 NSFW DLC 清单（`body-modules-nsfw.json`）时把它的脚本合并装载
 * （追加在主清单之后），清单文件不存在时静默降级为纯主清单模式，绝不报错；
 * 清单存在但内容非法时照常抛错。`mergeNsfw: false` 跳过 DLC 检测，只读主清单本身。
 * 两种清单里解析后文件不存在的可选脚本条目会被静默裁剪（见 `dropMissingScripts`）。
 */
export function readManifest(path, options = {}) {
  const manifest = dropMissingScripts(readManifestFile(path), path);
  if (options.mergeNsfw === false) return manifest;
  const nsfwManifestPath = join(dirname(path), nsfwManifestFilename);
  if (!existsSync(nsfwManifestPath)) return manifest;
  const nsfwScripts = readManifestFile(nsfwManifestPath).scripts;
  return { ...manifest, scripts: [...manifest.scripts, ...nsfwScripts] };
}
