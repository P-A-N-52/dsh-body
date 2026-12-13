// 反向验收边界守护：core 零 adapters 耦合、根发布面不收编、运行时依赖为空、
// OpenClaw 同步产物干净。属现有边界守护，预期常绿——实现期被破坏时红灯即回归信号。
// 自包含：仅 Node 内建模块，真实 sync 产物落到新建临时空目录（sync 会删除目标，
// 绝不用既有目录），finally 清理。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

// 不依赖 cwd：从本文件位置定位仓根（adapters/body-console/test/ 上三层）。
const root = fileURLToPath(new URL('../../../', import.meta.url));

function listJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsFiles(path));
    } else if (/\.(?:js|mjs|ts)$/u.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

test('reverse acceptance keeps core and packaging boundaries', async () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal((pkg.files ?? []).some((f) => f.startsWith('adapters')), false,
    '根 package.json files[] 不得收编 adapters/');
  assert.equal(JSON.stringify(pkg.exports ?? {}).includes('adapters'), false,
    '根 package.json exports 不得收编 adapters/');

  // 根包与两个适配器运行时依赖均为空。
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], '根包运行时依赖必须为空');
  for (const sub of ['body-console', 'dsh-cli']) {
    const subPkg = JSON.parse(readFileSync(join(root, 'adapters', sub, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(subPkg.dependencies ?? {}), [],
      `adapters/${sub} 运行时依赖必须为空`);
  }

  // 实际同步到新建临时空目录并 import 产物入口：sync 会先删除目标，绝不用既有目录。
  const tmpBase = join(tmpdir(), 'dsh-body');
  mkdirSync(tmpBase, { recursive: true });
  const freshTmpSubdir = mkdtempSync(join(tmpBase, 'reverse-acceptance-sync.'));
  try {
    execFileSync('node', [join(root, 'tools/sync-openclaw-plugin.mjs'), freshTmpSubdir], { stdio: 'pipe' });
    const synced = await import(pathToFileURL(join(freshTmpSubdir, 'openclaw/index.js')).href);
    assert.equal(typeof synced.default.register, 'function',
      'openclaw/index.js 默认导出插件实例，register 必须是函数');
    assert.equal(existsSync(join(freshTmpSubdir, 'adapters')), false,
      'sync 白名单不得把 adapters/ 带进产物');
  } finally {
    rmSync(freshTmpSubdir, { recursive: true, force: true });
  }

  // core 零 adapters import：根入口 + 各目录，静态与字面动态导入都算（不匹配注释）。
  const importPattern = /(?:from|import)\s*\(?\s*['"][^'"]*adapters\//;
  await import(pathToFileURL(join(root, 'index.js')).href);
  const directories = ['gateway', 'organs', 'lib', 'ui', 'systems', 'startup', 'openclaw', 'tools'];
  const files = [
    join(root, 'index.js'),
    ...directories.flatMap((d) => listJsFiles(join(root, d))),
  ];
  assert.ok(files.length > 1, 'core 文件清单不应为空');
  for (const file of files) {
    assert.doesNotMatch(
      readFileSync(file, 'utf8').replaceAll(/\/\/[^\n]*/g, ''),
      importPattern,
      `core 文件不得 import adapters/：${file}`,
    );
  }
});
