import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('an npm-packed install boots host entries and loads TypeScript organs from node_modules', (t) => {
  const work = mkdtempSync(join(tmpdir(), 'dsh-packaged-entry-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const packed = execFileSync('npm', ['pack', '--pack-destination', work, '--silent'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const tarball = packed.trim().split('\n').filter(Boolean).pop();
  assert.ok(tarball, 'npm pack should print a tarball name');

  const tarList = execFileSync('tar', ['-tzf', join(work, tarball)], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  assert.equal(tarList.some((entry) => entry.toLowerCase().endsWith('.pdf')), false,
    'packed tarball must not include local PDF files');
  assert.equal(tarList.some((entry) => /^package\/organs\/(?:.+\/)?references\//.test(entry)), false,
    'packed tarball must not include organs/**/references/ research archives');
  assert.equal(tarList.includes('package/organs/human-organs/stomach/README.md'), true,
    'packed tarball should retain organs/**/README.md contracts');

  const appDir = join(work, 'app');
  const installedRoot = join(appDir, 'node_modules', 'dsh-body');
  mkdirSync(installedRoot, { recursive: true });
  execFileSync('tar', ['-xzf', join(work, tarball), '-C', installedRoot, '--strip-components=1']);
  writeFileSync(join(appDir, 'package.json'), '{"type":"module"}\n');

  const script = `
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const plugin = await import('dsh-body');
assert.equal(plugin.name, 'dsh-body');
assert.equal(typeof plugin.apply, 'function');

const runtime = await import('dsh-body/runtime');
assert.equal(typeof runtime.startBodyRuntime, 'function');

const openclaw = await import('dsh-body/openclaw');
assert.equal(typeof openclaw.createOpenClawBodyPlugin, 'function');

const creation = await import(pathToFileURL('./node_modules/dsh-body/gateway/creation.js').href);
const gateway = await import(pathToFileURL('./node_modules/dsh-body/gateway.js').href);
assert.equal(typeof creation.createBody, 'function');
assert.equal(typeof gateway.startGateway, 'function');

writeFileSync('./body-create.json', JSON.stringify({
  schemaVersion: 1,
  scripts: ['./node_modules/dsh-body/organs/body-inputs/climate.ts'],
}));
const result = await creation.createBody({
  creationPath: './body-create.json',
  statePath: './body-state.json',
  now: () => 60_000,
});
assert.deepEqual(result.moduleIds, ['climate']);
assert.deepEqual(result.missingScripts, []);
const state = JSON.parse(readFileSync('./body-state.json', 'utf8'));
assert.equal(state.schemaVersion, 3);
assert.ok(state.snapshot.parts.climate);
`;
  writeFileSync(join(appDir, 'host-entry.mjs'), script);
  const output = execFileSync(process.execPath, ['host-entry.mjs'], {
    cwd: appDir,
    encoding: 'utf8',
  });
  assert.equal(output, '');
});
