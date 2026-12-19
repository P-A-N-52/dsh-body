import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry } from '../gateway/body-admin.js';
import { canonicalStatePath } from '../gateway/state-owner.js';
import { checkpoint } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';

const CHILD_HELPER = fileURLToPath(new URL('../test-support/state-owner-child.mjs', import.meta.url));
const fixtureRoot = mkdtempSync(join(tmpdir(), 'dsh-owner-'));
after(() => rmSync(fixtureRoot, { recursive: true, force: true }));

function mockConsole(t) {
  for (const method of ['log', 'warn', 'error']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // already mocked in this test
    }
  }
}

function writeFixture(root, { startupScripts = [], extraModules = {} } = {}) {
  const moduleDir = join(root, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(moduleDir, 'counter.mjs'), counterSource());
  for (const [name, source] of Object.entries(extraModules)) {
    writeFileSync(join(moduleDir, name), source);
  }
  const manifestPath = join(root, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts,
    scripts: ['./modules/counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));
  return { manifestPath };
}

function startBody(t, { manifestPath, statePath, gatewayOptions = {} }) {
  mockConsole(t);
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    ...gatewayOptions,
  });
  t.after(async () => {
    await gateway.stop();
  });
  return gateway;
}

function spawnChild(t, args) {
  const child = spawn(process.execPath, [CHILD_HELPER, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const lines = [];
  const waiters = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      lines.push(parsed);
      for (const waiter of [...waiters]) waiter(parsed);
    }
  });
  let stderrText = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrText += chunk;
  });
  function waitFor(...statuses) {
    const matches = (line) => statuses.includes(line.status);
    const existing = lines.find(matches);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        rejectPromise(new Error(
          `timed out waiting for child status "${statuses.join(' or ')}"; saw ${JSON.stringify(lines)}; stderr: ${stderrText}`,
        ));
      }, 10_000);
      waiters.push((line) => {
        if (!matches(line)) return;
        clearTimeout(timer);
        resolvePromise(line);
      });
    });
  }
  function waitExit(timeoutMs = 10_000) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
    }
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error('timed out waiting for child exit')), timeoutMs);
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolvePromise({ code, signal });
      });
    });
  }
  return { child, lines, waitFor, waitExit, getStderr: () => stderrText };
}

function probeOnce(t, manifestPath, statePath) {
  const probe = spawnChild(t, ['probe', manifestPath, statePath]);
  return probe.waitExit().then(() => {
    const acquired = probe.lines.find((line) => line.status === 'acquired');
    if (acquired) return { acquired: true };
    const failure = probe.lines.find((line) => line.status === 'fail');
    return { acquired: false, code: failure?.code ?? null, message: failure?.message ?? null };
  });
}

test('same-process double start on one statePath rejects the second gateway with DSH_STATE_IN_USE', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-sameproc-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const { manifestPath } = writeFixture(dir);

  const first = startBody(t, { manifestPath, statePath });
  await first.ready;

  const second = startBody(t, { manifestPath, statePath });
  await assert.rejects(second.ready, { code: 'DSH_STATE_IN_USE' });
  await second.stop();

  assert.equal(first.getHealth().active, true);
});

test('a normal stop releases the state so a later gateway can boot the same path', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-stoprelease-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const { manifestPath } = writeFixture(dir);

  const first = startBody(t, { manifestPath, statePath });
  await first.ready;
  await first.stop();

  const second = startBody(t, { manifestPath, statePath });
  await assert.doesNotReject(second.ready);
  assert.equal(second.getHealth().active, true);
});

test('a boot failure releases the state: async module import failure then successful restart', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-bootfail-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const moduleDir = join(dir, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(moduleDir, 'broken.mjs'), 'export const id = "broken"; export function heartbeat( { bad syntax');
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/broken.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));

  const failing = startBody(t, { manifestPath, statePath });
  await assert.rejects(failing.ready);

  writeFixture(dir);
  const second = startBody(t, { manifestPath, statePath });
  await assert.doesNotReject(second.ready);
});

test('a constructor failure releases the state: manifest references a missing script then fixed manifest boots', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-cctorfail-'));
  const statePath = join(dir, 'state', 'body-state.json');
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  mkdirSync(join(dir, 'modules'), { recursive: true });
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/missing.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));

  assert.throws(() => startGateway({
    manifestPath,
    statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
  }), /Manifest script not found/);

  writeFixture(dir);
  const second = startBody(t, { manifestPath, statePath });
  await assert.doesNotReject(second.ready);
});

test('multi-hardlinked state files are rejected; single-linked files boot normally', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-hardlink-'));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint()));
  const aliasPath = join(stateDir, 'hardlink-alias.json');
  linkSync(statePath, aliasPath);
  const { manifestPath } = writeFixture(dir);

  const rejected = startBody(t, { manifestPath, statePath });
  await assert.rejects(rejected.ready, { code: 'DSH_STATE_HARDLINKED' });
  await rejected.stop();

  rmSync(aliasPath);
  const booted = startBody(t, { manifestPath, statePath });
  await assert.doesNotReject(booted.ready);
});

test('file and directory symlinks resolve to the same owner: aliased second start is rejected, canonical path is used', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-symlink-'));
  const realBase = join(dir, 'real');
  mkdirSync(join(realBase, 'state'), { recursive: true });
  const { manifestPath } = writeFixture(realBase);
  const statePath = join(realBase, 'state', 'body-state.json');
  const fileAlias = join(dir, 'state-alias.json');
  const dirAlias = join(dir, 'dir-alias');
  symlinkSync(statePath, fileAlias);
  symlinkSync(join(realBase, 'state'), dirAlias, 'junction');

  const first = startBody(t, { manifestPath, statePath });
  await first.ready;

  const viaFileAlias = startBody(t, { manifestPath, statePath: fileAlias });
  await assert.rejects(viaFileAlias.ready, { code: 'DSH_STATE_IN_USE' });
  await viaFileAlias.stop();

  const viaDirAlias = startBody(t, { manifestPath, statePath: join(dirAlias, 'body-state.json') });
  await assert.rejects(viaDirAlias.ready, { code: 'DSH_STATE_IN_USE' });
  await viaDirAlias.stop();

  await first.stop();

  // Once the canonical owner is gone, booting through the alias is fine and lands on the canonical path.
  const aliased = startBody(t, { manifestPath, statePath: fileAlias });
  await assert.doesNotReject(aliased.ready);
  assert.equal(aliased.getStatePath(), statePath);
  assert.equal(lstatSync(fileAlias).isSymbolicLink(), true);
});

test('canonicalStatePath resolves real symlinks and new paths but rejects dangling symlinks', () => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-canonical-'));
  const realDir = join(dir, 'real');
  mkdirSync(realDir, { recursive: true });
  const statePath = join(realDir, 'body-state.json');
  writeFileSync(statePath, '{}');
  const aliasPath = join(dir, 'alias-state.json');
  symlinkSync(statePath, aliasPath);
  assert.equal(canonicalStatePath(aliasPath), realpathSync.native(statePath));

  const newPath = join(dir, 'missing', 'nested', 'body-state.json');
  assert.equal(
    canonicalStatePath(newPath),
    join(realpathSync.native(dir), 'missing', 'nested', 'body-state.json'),
  );

  const danglingTarget = join(realDir, 'missing-state.json');
  const danglingPath = join(dir, 'dangling-state.json');
  symlinkSync(danglingTarget, danglingPath);
  assert.throws(() => canonicalStatePath(danglingPath), { code: 'DSH_STATE_UNRESOLVABLE_PATH' });
  assert.equal(lstatSync(danglingPath).isSymbolicLink(), true);
  assert.equal(existsSync(danglingTarget), false);

  const danglingDirAlias = join(dir, 'dangling-dir-alias');
  symlinkSync(join(dir, 'missing-dir'), danglingDirAlias);
  assert.throws(
    () => canonicalStatePath(join(danglingDirAlias, 'body-state.json')),
    { code: 'DSH_STATE_UNRESOLVABLE_PATH' },
  );
});

test('a dangling state symlink is rejected without replacing it or creating its target', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-dangling-'));
  const { manifestPath } = writeFixture(dir);
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const targetPath = join(stateDir, 'body-state.json');
  const aliasPath = join(stateDir, 'alias-state.json');
  symlinkSync(targetPath, aliasPath);

  const gateway = startBody(t, { manifestPath, statePath: aliasPath });
  await assert.rejects(gateway.ready, { code: 'DSH_STATE_UNRESOLVABLE_PATH' });
  await gateway.stop();

  assert.equal(lstatSync(aliasPath).isSymbolicLink(), true);
  assert.equal(readlinkSync(aliasPath), targetPath);
  assert.equal(existsSync(targetPath), false);
  assert.equal(existsSync(`${aliasPath}.owner-lock`), false);
  assert.equal(existsSync(`${targetPath}.owner-lock`), false);
});

test('a live child process holds the lock against in-process and cross-process acquirers, and SIGKILL frees it', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-xproc-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const { manifestPath } = writeFixture(dir);

  const holder = spawnChild(t, ['hold', manifestPath, statePath]);
  await holder.waitFor('ready');

  // In-process double start is rejected while the child holds the lock.
  const second = startBody(t, { manifestPath, statePath });
  await assert.rejects(second.ready, { code: 'DSH_STATE_IN_USE' });
  await second.stop();

  // A separate probe process cannot acquire either.
  const busyProbe = await probeOnce(t, manifestPath, statePath);
  assert.equal(busyProbe.acquired, false);
  assert.equal(busyProbe.code, 'DSH_STATE_IN_USE');

  // After SIGKILL the kernel releases the file locks and the state can be taken over.
  holder.child.kill('SIGKILL');
  await holder.waitExit();
  const freeProbe = await probeOnce(t, manifestPath, statePath);
  assert.equal(freeProbe.acquired, true, `probe should acquire after SIGKILL: ${JSON.stringify(freeProbe)}`);
});

test('two concurrently booting processes produce exactly one winner and one DSH_STATE_IN_USE loser', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-race-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const { manifestPath } = writeFixture(dir);

  const first = spawnChild(t, ['hold', manifestPath, statePath]);
  const second = spawnChild(t, ['hold', manifestPath, statePath]);
  const outcomes = await Promise.all([
    first.waitFor('ready', 'fail'),
    second.waitFor('ready', 'fail'),
  ]);
  const readyCount = outcomes.filter((line) => line.status === 'ready').length;
  const failed = outcomes.find((line) => line.status === 'fail');
  assert.equal(readyCount, 1, `exactly one process may win: ${JSON.stringify(outcomes)}`);
  assert.equal(failed?.code, 'DSH_STATE_IN_USE', `the loser reports occupancy: ${JSON.stringify(outcomes)}`);

  first.child.kill('SIGKILL');
  second.child.kill('SIGKILL');
  await Promise.allSettled([first.waitExit(), second.waitExit()]);
});

test('SIGKILLed owner leaves committed receipts intact for the restarting takeover gateway', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-sigkill-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const { manifestPath } = writeFixture(dir);

  const holder = spawnChild(t, ['hold', manifestPath, statePath, 'act-a:eat']);
  await holder.waitFor('ready');
  const acted = await holder.waitFor('acted');
  assert.equal(acted.statusCode, 202);

  holder.child.kill('SIGKILL');
  await holder.waitExit();

  // 与子进程帮手同一固定墙钟：两侧排期一致，接管后的首个 tick 即覆盖在途动作的目标。
  const restarted = startBody(t, {
    manifestPath,
    statePath,
    gatewayOptions: { now: () => 1_700_000_000_000 },
  });
  await assert.doesNotReject(restarted.ready);

  const receipt = restarted.getReceipt('act-a');
  assert.equal(receipt?.id, 'act-a');

  await restarted.tick();
  const settled = restarted.getReceipt('act-a');
  assert.equal(settled?.id, 'act-a');
  assert.equal(settled?.status, 'applied');
});

test('state reservations hold the lock across the drain window, allow re-attach after detach, and reject reentry', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-handoff-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const { manifestPath } = writeFixture(dir);
  const { reserveStateOwner } = await import('../gateway/state-owner.js');

  const first = startBody(t, { manifestPath, statePath });
  await first.ready;

  // Non-gateway input is rejected.
  assert.throws(() => reserveStateOwner({}), TypeError);

  const reservation = reserveStateOwner(first);

  // Reservations are exclusive per state record: a second live reservation is refused.
  assert.throws(() => reserveStateOwner(first), /already has a live state-owner reservation/);

  // Attaching while the previous instance still holds its facade is refused.
  const premature = startBody(t, { manifestPath, statePath, gatewayOptions: { stateOwnerReservation: reservation } });
  await assert.rejects(premature.ready, /still active/);
  await premature.stop();

  await first.stop();

  // Inside the drain window the lock is still held: an independent probe cannot take it.
  const busyProbe = await probeOnce(t, manifestPath, statePath);
  assert.equal(busyProbe.acquired, false);
  assert.equal(busyProbe.code, 'DSH_STATE_IN_USE');

  // A plain re-mount without the reservation is reentry and is rejected.
  const reentry = startBody(t, { manifestPath, statePath });
  await assert.rejects(reentry.ready, { code: 'DSH_STATE_IN_USE' });
  await reentry.stop();

  // The reservation attaches ownership to the replacement gateway.
  const replacement = startBody(t, { manifestPath, statePath, gatewayOptions: { stateOwnerReservation: reservation } });
  await assert.doesNotReject(replacement.ready);

  // Detaching the replacement keeps the lock because the transaction is still open;
  // the same reservation can attach again (rollback after a failed boot).
  await replacement.stop();
  const stillBusy = await probeOnce(t, manifestPath, statePath);
  assert.equal(stillBusy.acquired, false);
  assert.equal(stillBusy.code, 'DSH_STATE_IN_USE');

  const reattached = startBody(t, { manifestPath, statePath, gatewayOptions: { stateOwnerReservation: reservation } });
  await assert.doesNotReject(reattached.ready);

  // The transaction ends by disposing the reservation; the last instance's stop frees the lock.
  reservation.dispose();
  await reattached.stop();
  const freeProbe = await probeOnce(t, manifestPath, statePath);
  assert.equal(freeProbe.acquired, true);

  // A disposed reservation can no longer attach.
  const late = startBody(t, { manifestPath, statePath, gatewayOptions: { stateOwnerReservation: reservation } });
  await assert.rejects(late.ready, /no longer active/);
  await late.stop();
});

test('managed updateBodyConfig restarts through the handoff and keeps the lock; rollback after an injected boot failure restores service', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-admin-'));
  const statePath = join(dir, 'state', 'body-state.json');
  const markerPath = join(dir, 'startup-marker');
  const failOnceStartup = `
import { existsSync, rmSync } from 'node:fs';
export function initialize() {
  const marker = ${JSON.stringify(markerPath)};
  if (existsSync(marker)) {
    rmSync(marker);
    throw new Error('injected startup failure');
  }
  return {};
}
`;
  const { manifestPath } = writeFixture(dir, {
    startupScripts: ['./modules/fail-once.mjs'],
    extraModules: { 'fail-once.mjs': failOnceStartup },
  });

  mockConsole(t);
  const initialGateway = startGateway({
    bodyId: 'main',
    host: { platform: 'standalone', label: 'Standalone' },
    manifestPath,
    statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
  });
  let registry = null;
  t.after(async () => {
    if (registry) await registry.stop();
    else await initialGateway.stop();
  });
  await initialGateway.ready;

  registry = createManagedBodyRegistry({
    entries: [{ id: 'main', gateway: initialGateway }],
    specs: [{ id: 'main', statePath, port: 0, manifestPath }],
    rootStatePath: statePath,
    defaultId: 'main',
    hasBodiesConfig: false,
    sessions: {},
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });

  // Controlled restart transfers ownership: without the handoff the fresh gateway would reject itself as busy.
  const updated = await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 81 } });
  assert.equal(updated.restarted, true);
  assert.equal(updated.config.profile.weightKg, 81);
  assert.equal(registry.facade.gatewayById('main').getHealth().active, true);

  // The replacement gateway holds the very same lock.
  const busyProbe = await probeOnce(t, manifestPath, statePath);
  assert.equal(busyProbe.acquired, false);
  assert.equal(busyProbe.code, 'DSH_STATE_IN_USE');

  // Injected one-shot boot failure: the managed restart fails, the file rollback and best-effort
  // restore must still own the lock and bring the body back with the pre-transaction config.
  writeFileSync(markerPath, 'fail');
  let rollbackError = null;
  try {
    await registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 82 } });
  } catch (error) {
    rollbackError = error;
  }
  const errorChain = (error) => [error?.message ?? '', error?.cause?.message ?? ''].join(' ');
  assert.ok(rollbackError, 'the managed restart must fail');
  assert.match(errorChain(rollbackError), /injected startup failure/);

  const restored = registry.facade.gatewayById('main');
  assert.ok(restored, 'rollback must restore a live gateway');
  assert.equal(restored.getHealth().active, true);
  assert.equal(restored.getConfig().profile.weightKg, 81, 'rollback restores the pre-transaction checkpoint');

  const onDisk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(onDisk.profile.weightKg, 81);

  const busyAfterRollback = await probeOnce(t, manifestPath, statePath);
  assert.equal(busyAfterRollback.acquired, false);
  assert.equal(busyAfterRollback.code, 'DSH_STATE_IN_USE');

  // The sidecar lock file sits next to the canonical state file and survives restarts.
  assert.equal(existsSync(`${statePath}.owner-lock`), true);
});

function writeBodyManifest(dir, name, { startupScripts = [], modules = {} } = {}) {
  const moduleDir = join(dir, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(moduleDir, 'counter.mjs'), counterSource());
  for (const [file, source] of Object.entries(modules)) {
    writeFileSync(join(moduleDir, file), source);
  }
  const scripts = ['./modules/counter.mjs'];
  const manifestPath = join(dir, name);
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts,
    scripts,
    catchUpMinutes: 0,
    scriptTimeoutMs: 5000,
  }));
  return manifestPath;
}

function failOnceStartupSource(markerPath) {
  return `
import { existsSync, rmSync } from 'node:fs';
export function initialize() {
  const marker = ${JSON.stringify(markerPath)};
  if (existsSync(marker)) {
    rmSync(marker);
    throw new Error('injected startup failure');
  }
  return {};
}
`;
}

function gatedCounterSource({ countPath, releasePath }) {
  // Module-import counting via a file (the runner re-imports per worker): import 1 is the
  // initial boot, import 2 the transaction preflight, import 3 the successor boot — the
  // boot import waits on the release file so the test controls transaction timing exactly.
  return `
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
const countPath = ${JSON.stringify(countPath)};
const releasePath = ${JSON.stringify(releasePath)};
mkdirSync(dirname(countPath), { recursive: true });
appendFileSync(countPath, 'x');
const imports = readFileSync(countPath, 'utf8').length;
if (imports >= 3) {
  const deadline = Date.now() + 20000;
  while (!existsSync(releasePath) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
${counterSource()}
`;
}

function makeTestRegistry(t, { entries, specs, statePath, hasBodiesConfig = false }) {
  const registry = createManagedBodyRegistry({
    entries,
    specs,
    rootStatePath: statePath,
    specDefaults: { resolvedPort: 0, manifestPath: specs[0]?.manifestPath },
    defaultId: entries[0].id,
    hasBodiesConfig,
    sessions: {},
    host: { platform: 'standalone', label: 'Standalone' },
    requireBinding: false,
    autoTick: false,
  });
  t.after(async () => {
    await registry.stop();
  });
  return registry;
}

test('full reload rollback after an injected boot failure restores service for every body', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-fullrollback-'));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const mainStatePath = join(stateDir, 'body-state.json');
  const betaStatePath = join(stateDir, 'beta-state.json');
  writeFileSync(mainStatePath, JSON.stringify({ ...checkpoint(), profile: { weightKg: 75 } }));
  writeFileSync(betaStatePath, JSON.stringify({ ...checkpoint(), profile: { weightKg: 70 } }));

  const betaMarker = join(dir, 'beta-fail-marker');
  const mainManifest = writeBodyManifest(dir, 'body-modules.json');
  const betaManifest = writeBodyManifest(dir, 'body-modules.beta.json', {
    startupScripts: ['./modules/fail-once.mjs'],
    modules: { 'fail-once.mjs': failOnceStartupSource(betaMarker) },
  });

  mockConsole(t);
  const mainGw = startBody(t, { manifestPath: mainManifest, statePath: mainStatePath });
  const betaGw = startBody(t, { manifestPath: betaManifest, statePath: betaStatePath });
  await Promise.all([mainGw.ready, betaGw.ready]);

  const bodiesJsonPath = join(stateDir, 'bodies.json');
  writeFileSync(bodiesJsonPath, JSON.stringify({
    default: 'main',
    bodies: {
      main: {
        statePath: mainStatePath,
        manifestPath: mainManifest,
        config: { profile: { weightKg: 82 } },
      },
      beta: { statePath: betaStatePath, manifestPath: betaManifest },
    },
    sessions: {},
  }, null, 2));

  const registry = makeTestRegistry(t, {
    entries: [
      { id: 'main', gateway: mainGw },
      { id: 'beta', gateway: betaGw },
    ],
    specs: [
      { id: 'main', statePath: mainStatePath, port: 0, manifestPath: mainManifest },
      { id: 'beta', statePath: betaStatePath, port: 0, manifestPath: betaManifest },
    ],
    statePath: mainStatePath,
    hasBodiesConfig: true,
  });

  // beta's first successor boot fails once; the transaction must roll back and
  // bring BOTH bodies back with live replacement gateways and restored checkpoints.
  writeFileSync(betaMarker, 'fail');
  let reloadError = null;
  try {
    await registry.reloadBody({});
  } catch (error) {
    reloadError = error;
  }
  assert.ok(reloadError, 'the full reload must fail');
  assert.match(
    [reloadError?.message ?? '', reloadError?.cause?.message ?? ''].join(' '),
    /injected startup failure/,
  );

  const restoredMain = registry.facade.gatewayById('main');
  const restoredBeta = registry.facade.gatewayById('beta');
  assert.ok(restoredMain, 'rollback must restore a live gateway for main');
  assert.ok(restoredBeta, 'rollback must restore a live gateway for beta');
  assert.notEqual(restoredMain, mainGw, 'main must be served by a restarted replacement');
  assert.notEqual(restoredBeta, betaGw, 'beta must be served by a restarted replacement');
  assert.equal(restoredMain.getHealth().active, true);
  assert.equal(restoredBeta.getHealth().active, true);
  assert.equal(
    restoredMain.submitAction({ id: 'post-rollback-act', type: 'eat' }).statusCode,
    202,
    'restored main accepts new actions',
  );
  assert.equal(restoredMain.getConfig().profile.weightKg, 75, 'rollback restores the pre-transaction config');

  const onDiskMain = JSON.parse(readFileSync(mainStatePath, 'utf8'));
  assert.equal(onDiskMain.profile?.weightKg, 75, 'main checkpoint on disk is rolled back');

  const busyProbe = await probeOnce(t, mainManifest, mainStatePath);
  assert.equal(busyProbe.acquired, false);
  assert.equal(busyProbe.code, 'DSH_STATE_IN_USE');
});

test('single reload toward a state path owned by a foreign instance fails before any write or shutdown', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-crosspath-'));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const mainStatePath = join(stateDir, 'body-state.json');
  const foreignStatePath = join(stateDir, 'foreign-state.json');
  writeFileSync(mainStatePath, JSON.stringify({ ...checkpoint(), profile: { weightKg: 75 } }));
  writeFileSync(foreignStatePath, JSON.stringify({ ...checkpoint(), profile: { weightKg: 70 } }));

  const manifestPath = writeBodyManifest(dir, 'body-modules.json');

  mockConsole(t);
  const mainGw = startBody(t, { manifestPath, statePath: mainStatePath });
  const foreignGw = startBody(t, { manifestPath, statePath: foreignStatePath });
  await Promise.all([mainGw.ready, foreignGw.ready]);

  const bodiesJsonPath = join(stateDir, 'bodies.json');
  const writeBodies = (statePathForMain) => writeFileSync(bodiesJsonPath, JSON.stringify({
    default: 'main',
    bodies: {
      main: {
        statePath: statePathForMain,
        manifestPath,
        config: { profile: { weightKg: 82 } },
      },
    },
    sessions: {},
  }, null, 2));
  writeBodies(mainStatePath);

  const registry = makeTestRegistry(t, {
    entries: [{ id: 'main', gateway: mainGw }],
    specs: [{ id: 'main', statePath: mainStatePath, port: 0, manifestPath }],
    statePath: mainStatePath,
    hasBodiesConfig: true,
  });

  // Point main at the foreign, already-owned state path: the reload must be rejected
  // by the ownership acquisition BEFORE stopping the live service or touching the file.
  writeBodies(foreignStatePath);
  await assert.rejects(
    registry.reloadBody({ bodyId: 'main' }),
    (error) => error?.code === 'DSH_STATE_IN_USE',
  );

  // The foreign checkpoint was never written or backed up by the rejected reload.
  const foreignRaw = JSON.parse(readFileSync(foreignStatePath, 'utf8'));
  assert.equal(foreignRaw.profile?.weightKg, 70, 'foreign checkpoint bytes stay untouched');
  assert.equal(
    readdirSync(stateDir).some((name) => name.startsWith('foreign-state.json.bak.')),
    false,
    'no backup was created, proving the write never happened',
  );

  // The original service was never stopped: same object, still live.
  assert.equal(registry.facade.gatewayById('main'), mainGw);
  assert.equal(mainGw.getHealth().active, true);

  // Pointing main back at its own path reloads cleanly.
  writeBodies(mainStatePath);
  const goodReload = await registry.reloadBody({ bodyId: 'main' });
  assert.equal(goodReload.restarted, true);
  const reloaded = registry.facade.gatewayById('main');
  assert.notEqual(reloaded, mainGw);
  assert.equal(reloaded.getHealth().active, true);
  assert.equal(reloaded.getConfig().profile.weightKg, 82);
});

test('concurrent config transactions on distinct bodies never invalidate each other\'s ownership', async (t) => {
  const dir = mkdtempSync(join(fixtureRoot, 'dsh-owner-concurrency-'));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const fastStatePath = join(stateDir, 'fast-state.json');
  const slowStatePath = join(stateDir, 'slow-state.json');

  const importCountPath = join(dir, 'import-count');
  const releasePath = join(dir, 'release-boot');
  const slowMarker = join(dir, 'slow-fail-marker');

  // fast's module carries a fixed import delay so its transaction deterministically
  // completes inside slow's gated boot window (never before slow's reservation exists).
  const fastManifest = writeBodyManifest(dir, 'body-modules.fast.json');
  writeFileSync(
    join(dir, 'modules', 'counter.mjs'),
    `${counterSource()}\nawait new Promise((resolve) => setTimeout(resolve, 300));\n`,
  );
  const slowManifestPath = join(dir, 'body-modules.slow.json');
  writeFileSync(join(dir, 'modules', 'slow-counter.mjs'), gatedCounterSource({
    countPath: importCountPath,
    releasePath,
  }));
  writeFileSync(join(dir, 'modules', 'fail-once.mjs'), failOnceStartupSource(slowMarker));
  writeFileSync(slowManifestPath, JSON.stringify({
    startupScripts: ['./modules/fail-once.mjs'],
    scripts: ['./modules/slow-counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 10000,
  }));

  mockConsole(t);
  const fastGw = startBody(t, { manifestPath: fastManifest, statePath: fastStatePath });
  const slowGw = startBody(t, { manifestPath: slowManifestPath, statePath: slowStatePath });
  await Promise.all([fastGw.ready, slowGw.ready]);

  const registry = makeTestRegistry(t, {
    entries: [
      { id: 'fast', gateway: fastGw },
      { id: 'slow', gateway: slowGw },
    ],
    specs: [
      { id: 'fast', statePath: fastStatePath, port: 0, manifestPath: fastManifest },
      { id: 'slow', statePath: slowStatePath, port: 0, manifestPath: slowManifestPath },
    ],
    statePath: fastStatePath,
    hasBodiesConfig: false,
  });

  // slow's successor boot waits on the release file and then fails once; fast's whole
  // transaction completes inside that window and must not poison slow's ownership.
  writeFileSync(slowMarker, 'fail');
  const slowTx = registry.updateBodyConfig({ bodyId: 'slow', profile: { weightKg: 82 } });
  const fastTx = registry.updateBodyConfig({ bodyId: 'fast', profile: { weightKg: 66 } });
  const fastResult = await fastTx;
  assert.equal(fastResult.restarted, true, 'the fast transaction commits normally');
  writeFileSync(releasePath, 'go');

  const slowError = await slowTx.then(
    () => null,
    (error) => error,
  );
  assert.ok(slowError, 'slow transaction must reject through its own injected boot failure');
  assert.match(
    [slowError?.message ?? '', slowError?.cause?.message ?? ''].join(' '),
    /injected startup failure/,
  );

  // Rollback restored slow: a live replacement serves it with the pre-transaction config.
  const restoredSlow = registry.facade.gatewayById('slow');
  assert.ok(restoredSlow, 'rollback must restore a live gateway for slow');
  assert.notEqual(restoredSlow, slowGw);
  assert.equal(restoredSlow.getHealth().active, true);
  assert.equal(restoredSlow.getConfig().profile.weightKg, 75, 'rollback restores the pre-transaction checkpoint');

  const busyProbe = await probeOnce(t, slowManifestPath, slowStatePath);
  assert.equal(busyProbe.acquired, false);
  assert.equal(busyProbe.code, 'DSH_STATE_IN_USE');
});
