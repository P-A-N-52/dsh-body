#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_NSFW_ROOT = resolve(PACKAGE_ROOT, '..', 'dsh-body-nsfw');

const RUNTIME_FILES = [
  'package.json',
  'openclaw.plugin.json',
  'openclaw',
  'multibody.js',
  'gateway.js',
  'gateway',
  'json-safe.js',
  'tools.js',
  'action-translator.js',
  'notifications.js',
  'body-modules.json',
  'body-modules.female.json',
  'body-modules.male.json',
  'organs',
  'lib',
  'startup',
];

function parseArgs(argv) {
  let targetDir = null;
  let withNsfw = false;
  let nsfwDir = DEFAULT_NSFW_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--with-nsfw') {
      withNsfw = true;
    } else if (arg === '--nsfw-dir') {
      nsfwDir = resolve(argv[++i] ?? '');
      withNsfw = true;
    } else if (!arg.startsWith('-') && !targetDir) {
      targetDir = resolve(arg);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!targetDir) {
    throw new Error('Usage: node tools/sync-openclaw-plugin.mjs <target-dir> [--with-nsfw] [--nsfw-dir <path>]');
  }
  return { targetDir, withNsfw, nsfwDir };
}

function copyFiltered(src, dest, { skipSexualResponse = false } = {}) {
  cpSync(src, dest, {
    recursive: true,
    dereference: true,
    force: true,
    filter(sourcePath) {
      if (sourcePath.includes('/references/') || sourcePath.endsWith('/references')) return false;
      if (skipSexualResponse && (sourcePath.endsWith('/sexual-response') || sourcePath.includes('/sexual-response/'))) {
        return false;
      }
      const st = statSync(sourcePath);
      return st.isDirectory() || st.isFile();
    },
  });
}

function main() {
  const { targetDir, withNsfw, nsfwDir } = parseArgs(process.argv.slice(2));
  if (targetDir === PACKAGE_ROOT) {
    throw new Error('Target directory must not be the repository root');
  }

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  for (const rel of RUNTIME_FILES) {
    const src = join(PACKAGE_ROOT, rel);
    if (!existsSync(src)) continue;
    copyFiltered(src, join(targetDir, rel), { skipSexualResponse: !withNsfw });
  }

  if (withNsfw) {
    const nsfwManifest = join(nsfwDir, 'body-modules-nsfw.json');
    const nsfwOrgans = join(nsfwDir, 'organs', 'human-organs', 'sexual-response');
    if (!existsSync(nsfwManifest) || !existsSync(nsfwOrgans)) {
      throw new Error(`NSFW DLC not found at ${nsfwDir}`);
    }
    copyFiltered(nsfwManifest, join(targetDir, 'body-modules-nsfw.json'));
    copyFiltered(nsfwOrgans, join(targetDir, 'organs', 'human-organs', 'sexual-response'));
  }

  // 确认同步后的 manifest 合法
  const manifest = JSON.parse(readFileSync(join(targetDir, 'openclaw.plugin.json'), 'utf8'));
  console.log(JSON.stringify({
    synced: true,
    pluginId: manifest.id,
    targetDir,
    withNsfw,
  }));
}

main();
