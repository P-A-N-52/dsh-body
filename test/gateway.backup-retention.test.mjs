import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry } from '../gateway/body-admin.js';
import { makeTempDir } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';

function writeFixture(dir, { stateDir, markerPath = null } = {}) {
  const moduleDir = join(dir, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(moduleDir, 'counter.mjs'), counterSource());
  const startupScripts = [];
  if (markerPath) {
    writeFileSync(join(moduleDir, 'lock-state-dir.mjs'), `
import { chmodSync, existsSync } from 'node:fs';
export function initialize() {
  if (existsSync(${JSON.stringify(markerPath)})) chmodSync(${JSON.stringify(stateDir)}, 0o300);
  return {};
}
`);
    startupScripts.push('./modules/lock-state-dir.mjs');
  }
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts,
    scripts: ['./modules/counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 5000,
  }));
  return manifestPath;
}

async function setupRegistry(t, { startupHook = false } = {}) {
  const dir = makeTempDir();
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const markerPath = startupHook ? join(dir, 'lock-state-dir.marker') : null;
  const manifestPath = writeFixture(dir, { stateDir, markerPath });
  const logs = [];
  for (const method of ['log', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => logs.push(args.map(String).join(' ')));
  }
  const initialGateway = startGateway({
    bodyId: 'main',
    host: { platform: 'standalone', label: 'Standalone' },
    manifestPath,
    statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  let registry = null;
  t.after(async () => {
    try {
      chmodSync(stateDir, 0o700);
    } catch { /* directory may be gone */ }
    if (registry) await registry.stop();
    else await initialGateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await initialGateway.ready;
  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGateway }],
    specs: [{ id: 'main', statePath, port: 0, manifestPath }],
    rootStatePath: statePath,
    specDefaults: { resolvedPort: 0, manifestPath },
    defaultId: 'main',
    hasBodiesConfig: false,
    sessions: {},
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });
  return { dir, stateDir, statePath, manifestPath, markerPath, registry, logs };
}

function managedBackupNames(dir, targetName) {
  const pattern = new RegExp(`^${targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.bak\\.\\d+$`);
  return readdirSync(dir)
    .filter((name) => pattern.test(name) && lstatSync(join(dir, name)).isFile())
    .sort();
}

test('managed body-state backups keep the latest 5 and leave manual, foreign, and non-regular entries untouched', async (t) => {
  const { stateDir, statePath, registry } = await setupRegistry(t);
  const stateBefore = readFileSync(statePath, 'utf8');
  for (const stamp of [1000, 2000, 3000, 4000, 5000, 6000]) {
    writeFileSync(join(stateDir, `body-state.json.bak.${stamp}`), `managed-${stamp}`);
  }
  writeFileSync(join(stateDir, 'body-state.json.bak.manual'), 'manual');
  writeFileSync(join(stateDir, 'body-state.json.bak.2026-12-20'), 'non-numeric');
  writeFileSync(join(stateDir, 'body-state.json.pre-migration.5000.bak'), 'pre-migration');
  writeFileSync(join(stateDir, 'other-state.json.bak.9999999999999'), 'other-archive');
  mkdirSync(join(stateDir, 'body-state.json.bak.9999999999998'));
  symlinkSync('body-state.json.bak.manual', join(stateDir, 'body-state.json.bak.9999999999997'));

  const res = await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 81 } });
  assert.equal(res.restarted, true);
  assert.equal(res.config.profile.weightKg, 81);
  assert.match(res.backupName, /^body-state\.json\.bak\.\d+$/);

  const latestBackup = join(stateDir, res.backupName);
  assert.equal(readFileSync(latestBackup, 'utf8'), stateBefore);
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).profile.weightKg, 81);

  assert.deepEqual(managedBackupNames(stateDir, 'body-state.json'), [
    'body-state.json.bak.3000',
    'body-state.json.bak.4000',
    'body-state.json.bak.5000',
    'body-state.json.bak.6000',
    res.backupName,
  ].sort());
  assert.equal(existsSync(join(stateDir, 'body-state.json.bak.1000')), false);
  assert.equal(existsSync(join(stateDir, 'body-state.json.bak.2000')), false);

  assert.equal(readFileSync(join(stateDir, 'body-state.json.bak.manual'), 'utf8'), 'manual');
  assert.equal(readFileSync(join(stateDir, 'body-state.json.bak.2026-12-20'), 'utf8'), 'non-numeric');
  assert.equal(readFileSync(join(stateDir, 'body-state.json.pre-migration.5000.bak'), 'utf8'), 'pre-migration');
  assert.equal(readFileSync(join(stateDir, 'other-state.json.bak.9999999999999'), 'utf8'), 'other-archive');
  assert.equal(lstatSync(join(stateDir, 'body-state.json.bak.9999999999998')).isDirectory(), true);
  assert.equal(lstatSync(join(stateDir, 'body-state.json.bak.9999999999997')).isSymbolicLink(), true);
});

test('managed bodies.json backups keep the latest 5 independently of other targets', async (t) => {
  const { stateDir, registry } = await setupRegistry(t);
  await registry.updateSessionRoutes({ sessions: { 'sess-1': 'main' } });
  const bodiesPath = join(stateDir, 'bodies.json');
  assert.equal(existsSync(bodiesPath), true);

  for (const stamp of [1000, 2000, 3000, 4000, 5000, 6000]) {
    writeFileSync(join(stateDir, `bodies.json.bak.${stamp}`), `bodies-${stamp}`);
  }
  writeFileSync(join(stateDir, 'bodies.json.bak.manual'), 'manual');
  writeFileSync(join(stateDir, 'body-state.json.bak.999999'), 'other-target');

  const res = await registry.updateSessionRoutes({ sessions: { 'sess-2': 'main' } });
  assert.deepEqual(res.sessions, { 'sess-2': 'main' });
  assert.equal(JSON.parse(readFileSync(bodiesPath, 'utf8')).sessions['sess-2'], 'main');

  const oldManaged = ['bodies.json.bak.1000', 'bodies.json.bak.2000', 'bodies.json.bak.3000', 'bodies.json.bak.4000', 'bodies.json.bak.5000', 'bodies.json.bak.6000'];
  const managed = managedBackupNames(stateDir, 'bodies.json');
  assert.equal(managed.length, 5);
  const created = managed.filter((name) => !oldManaged.includes(name));
  assert.equal(created.length, 1);
  assert.match(created[0], /^bodies\.json\.bak\.\d+$/);
  assert.deepEqual(managed, [
    'bodies.json.bak.3000',
    'bodies.json.bak.4000',
    'bodies.json.bak.5000',
    'bodies.json.bak.6000',
    created[0],
  ].sort());
  assert.equal(existsSync(join(stateDir, 'bodies.json.bak.1000')), false);
  assert.equal(existsSync(join(stateDir, 'bodies.json.bak.2000')), false);
  assert.equal(readFileSync(join(stateDir, 'bodies.json.bak.manual'), 'utf8'), 'manual');
  assert.equal(readFileSync(join(stateDir, 'body-state.json.bak.999999'), 'utf8'), 'other-target');
});

test('managed backup pruning also applies after a successful single-body reload', async (t) => {
  const { stateDir, registry } = await setupRegistry(t);
  for (const stamp of [1000, 2000, 3000, 4000, 5000, 6000]) {
    writeFileSync(join(stateDir, `body-state.json.bak.${stamp}`), `managed-${stamp}`);
  }
  const res = await registry.reloadBody({ bodyId: 'main', active: false });
  assert.equal(res.mode, 'single');
  assert.equal(res.active, false);
  assert.equal(res.backupNames.length, 1);

  const managed = managedBackupNames(stateDir, 'body-state.json');
  assert.equal(managed.length, 5);
  assert.equal(managed.includes(res.backupNames[0]), true);
  assert.equal(managed.includes('body-state.json.bak.6000'), true);
  assert.equal(managed.includes('body-state.json.bak.5000'), true);
  assert.equal(managed.includes('body-state.json.bak.4000'), true);
  assert.equal(managed.includes('body-state.json.bak.3000'), true);
  assert.equal(existsSync(join(stateDir, 'body-state.json.bak.1000')), false);
  assert.equal(existsSync(join(stateDir, 'body-state.json.bak.2000')), false);
});

test('managed backup cleanup failure logs a warning and does not roll back a committed updateBodyConfig', async (t) => {
  const { stateDir, statePath, markerPath, registry, logs } = await setupRegistry(t, { startupHook: true });
  const stateBefore = readFileSync(statePath, 'utf8');
  for (const stamp of [1000, 2000, 3000, 4000, 5000, 6000]) {
    writeFileSync(join(stateDir, `body-state.json.bak.${stamp}`), `managed-${stamp}`);
  }
  writeFileSync(markerPath, 'lock');
  const res = await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 82 } });
  chmodSync(stateDir, 0o700);

  assert.equal(res.restarted, true);
  assert.equal(res.config.profile.weightKg, 82);
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).profile.weightKg, 82);
  assert.equal(registry.facade.gatewayById('main').getHealth().active, true);
  assert.match(res.backupName, /^body-state\.json\.bak\.\d+$/);
  assert.equal(readFileSync(join(stateDir, res.backupName), 'utf8'), stateBefore);
  assert.ok(
    logs.some((line) => line.includes('Could not prune managed backups')),
    `expected cleanup warning, got: ${logs.join(' | ')}`,
  );
  for (const stamp of [1000, 2000, 3000, 4000, 5000, 6000]) {
    assert.equal(existsSync(join(stateDir, `body-state.json.bak.${stamp}`)), true);
  }
});
