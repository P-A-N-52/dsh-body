import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPlainObject as isRecord } from '../../json-safe.js';
import { bodyFileReference, bodyFileUrl } from '../../lib/body-files.js';
import { readManifest, readManifestFile, saveBodyManifest } from '../config.js';
import { PACKAGE_ROOT } from './paths.js';

const BUILTIN_PRESETS = [
  { id: 'adult-default', label: '标准成人（46 部位）', relPath: 'body-modules.json' },
  { id: 'adult-female', label: '女性成人（49 部位）', relPath: 'body-modules.female.json' },
  { id: 'adult-male', label: '男性成人（48 部位）', relPath: 'body-modules.male.json' },
  { id: 'adult-lipid', label: '脂质代谢扩展（53 部位）', relPath: 'organs/presets/human-lipid/body-modules.json' },
];

let cachedParameterCatalog = null;
let cachedModuleCatalog = null;

export function invalidateCatalogCaches() {
  cachedParameterCatalog = null;
  cachedModuleCatalog = null;
}

function walkParameterFiles(dirPath, out = []) {
  if (!existsSync(dirPath)) return out;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'references') continue;
      walkParameterFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.parameters.json')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 只读扫描仓库全部 *.parameters.json 字典（绝不修改参数文件），供配置表单检索与范围校验。
 */
export function listParameterCatalog() {
  if (cachedParameterCatalog) return cachedParameterCatalog;
  const files = [
    ...walkParameterFiles(join(PACKAGE_ROOT, 'organs')),
    ...walkParameterFiles(join(PACKAGE_ROOT, 'lib')),
  ];
  const entries = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(parsed?.parameters)) continue;
      const fileRef = bodyFileReference(file);
      for (const item of parsed.parameters) {
        if (!isRecord(item) || typeof item.id !== 'string') continue;
        entries.push({
          id: item.id,
          owner: typeof parsed.owner === 'string' ? parsed.owner : null,
          fileRef,
          defaultValue: item.value ?? null,
          unit: typeof item.unit === 'string' ? item.unit : '',
          status: typeof item.status === 'string' ? item.status : 'design',
          range: Array.isArray(item.range) && item.range.length === 2 ? item.range : null,
          notes: typeof item.note === 'string' ? item.note : '',
        });
      }
    } catch {
      // ignore unreadable non-standard files
    }
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  cachedParameterCatalog = entries;
  return entries;
}

const KNOWN_FACTORY_PART_IDS = {
  'organs/human-organs/skeletal-muscle/glucose-uptake.ts': 'muscleGlucose',
  'organs/human-organs/skeletal-muscle/regions/head.ts': 'muscleHead',
  'organs/human-organs/skeletal-muscle/regions/trunk.ts': 'muscleTrunk',
  'organs/human-organs/skeletal-muscle/regions/limbs.ts': 'muscleLimbs',
  'organs/human-organs/stomach/hydration-lipid.ts': 'stomach',
  'organs/human-compartments/body-water/water.injection.ts': 'bodyFluid',
  'organs/human-compartments/glucose/glucose.injection.ts': 'glucose',
};

function inferPartIdFromRef(ref) {
  if (Object.hasOwn(KNOWN_FACTORY_PART_IDS, ref)) return KNOWN_FACTORY_PART_IDS[ref];
  try {
    const absPath = fileURLToPath(bodyFileUrl(ref));
    const src = readFileSync(absPath, 'utf8');
    const match = src.match(/export\s+const\s+id(?:\s*:\s*[^=]+)?\s*=\s*['"]([^'"]+)['"]/);
    if (match?.[1]) return match[1];
  } catch {
    // ignore unreadable
  }
  return basename(ref).replace(/\.[^.]+$/, '');
}

/**
 * 只读收集受信任的内置预设与可选模块清单（不含宿主机越权路径）。
 */
export function listAvailablePresetsAndModules() {
  if (cachedModuleCatalog) return cachedModuleCatalog;
  const presets = [];
  const modulesByRef = new Map();

  for (const preset of BUILTIN_PRESETS) {
    const fullPath = join(PACKAGE_ROOT, preset.relPath);
    if (!existsSync(fullPath)) continue;
    try {
      const manifest = readManifest(fullPath);
      const saved = saveBodyManifest(manifest);
      const scriptRefs = saved.scripts.map((s) => (typeof s === 'string' ? s : s.path));
      presets.push({
        id: preset.id,
        label: preset.label,
        relPath: preset.relPath,
        scriptCount: scriptRefs.length,
        scripts: saved.scripts,
        startupScripts: saved.startupScripts,
      });
      for (const entry of saved.scripts) {
        const ref = typeof entry === 'string' ? entry : entry.path;
        if (!modulesByRef.has(ref)) {
          modulesByRef.set(ref, {
            ref,
            partId: inferPartIdFromRef(ref),
            fileName: basename(ref),
            entry,
            presets: [preset.id],
          });
        } else {
          modulesByRef.get(ref).presets.push(preset.id);
        }
      }
    } catch {
      // ignore invalid preset
    }
  }

  // Optional NSFW DLC manifest if linked
  const nsfwManifestPath = join(PACKAGE_ROOT, 'body-modules-nsfw.json');
  const nsfwPresent = existsSync(nsfwManifestPath);
  if (nsfwPresent) {
    try {
      const nsfwManifest = readManifestFile(nsfwManifestPath);
      const saved = saveBodyManifest(nsfwManifest);
      for (const entry of saved.scripts) {
        const ref = typeof entry === 'string' ? entry : entry.path;
        if (!modulesByRef.has(ref)) {
          modulesByRef.set(ref, {
            ref,
            partId: inferPartIdFromRef(ref),
            fileName: basename(ref),
            entry,
            presets: ['nsfw-dlc'],
          });
        }
      }
    } catch {
      // ignore
    }
  }

  // Optional fluid-injection paired scripts
  const injRefs = [
    'organs/human-compartments/body-water/water.injection.ts',
    'organs/human-compartments/glucose/glucose.injection.ts',
  ];
  for (const ref of injRefs) {
    if (existsSync(join(PACKAGE_ROOT, ref)) && !modulesByRef.has(ref)) {
      modulesByRef.set(ref, {
        ref,
        partId: inferPartIdFromRef(ref),
        fileName: basename(ref),
        entry: ref,
        presets: ['injection-variant'],
      });
    }
  }

  cachedModuleCatalog = {
    presets,
    nsfwPackPresent: nsfwPresent,
    modules: [...modulesByRef.values()],
  };
  return cachedModuleCatalog;
}
