import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createBody } from '../gateway/creation.js';
import { rollbackBodyState } from '../gateway/migration-backup.js';
import { startGateway } from '../gateway.js';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';

const interval = 60_000;

function silence(t) {
  for (const method of ['log', 'warn', 'error']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test.
    }
  }
}

const TANK_V1_SOURCE = `
export const id = 'tank';
export const stateVersion = 1;
export const modelVersion = '1';
export const initialState = { volume: 1.5 };
export const fields = {
  volume: { unit: 'L', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read(id) ?? initialState;
  io.write({ volume: prev.volume + 0.1 });
}
`;

// v2 reuses the SAME field name "volume" but changes unit from L -> mL (non-idempotent x1000 migration!).
const TANK_V2_SOURCE = `
export const id = 'tank';
export const stateVersion = 2;
export const modelVersion = '2-ml';
export const initialState = { volume: 1500, label: 'metric' };
export const fields = {
  volume: { unit: 'mL', mode: 'absolute' },
  label: { unit: '-', mode: 'absolute' },
};
export const migrations = [
  {
    from: 1,
    to: 2,
    migrate(partState) {
      return { volume: partState.volume * 1000 };
    },
  },
];
export function heartbeat(io) {
  const prev = io.read(id) ?? initialState;
  io.write({ ...prev, volume: prev.volume + 50 });
}
`;

const TANK_V2_MISSING_MIGRATION_SOURCE = `
export const id = 'tank';
export const stateVersion = 2;
export const modelVersion = '2-ml';
export const initialState = { volume: 1500 };
export const fields = {
  volume: { unit: 'mL', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read(id) ?? initialState;
  io.write({ volume: prev.volume + 50 });
}
`;

const TANK_V1_CHANGED_MODEL_SOURCE = `
export const id = 'tank';
export const stateVersion = 1;
export const modelVersion = '1-revised-formula';
export const initialState = { volume: 1.5 };
export const fields = {
  volume: { unit: 'L', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read(id) ?? initialState;
  io.write({ volume: prev.volume + 0.2 });
}
`;

const TANK_V2_FAILING_MIGRATION_SOURCE = `
export const id = 'tank';
export const stateVersion = 2;
export const modelVersion = '2-ml';
export const initialState = { volume: 1500 };
export const fields = {
  volume: { unit: 'mL', mode: 'absolute' },
};
export const migrations = [
  {
    from: 1,
    to: 2,
    migrate() {
      throw new Error('corrupt legacy tank reading');
    },
  },
];
export function heartbeat(io) {
  io.write(io.read(id) ?? initialState);
}
`;

test('dsh-7ih.16: v3 migration upgrades same-name unit change, preserves original backup, supports rollback, and never re-migrates on restart', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const tankPath = join(dir, 'tank.mjs');
  const creationPath = join(dir, 'create.json');
  const stateDir = join(dir, 'body');
  const statePath = join(stateDir, 'body-state.json');

  writeFileSync(tankPath, TANK_V1_SOURCE);
  writeFileSync(creationPath, JSON.stringify({
    schemaVersion: 1,
    scripts: ['./tank.mjs'],
    startupScripts: [],
    catchUpMinutes: 0,
  }));

  await createBody({ creationPath, statePath, now: () => 1_700_000_000_000 });
  const created = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(created.partVersions, { tank: { stateVersion: 1, modelVersion: '1' } });
  assert.equal(created.buildInfo.packageName, 'dsh-body');

  // Run one v1 tick: 1.5 L -> 1.6 L
  let clock = 1_700_000_000_000;
  const boot = async () => {
    const gw = startGateway({
      manifestPath: null,
      statePath,
      port: 0,
      autoTick: false,
      heartbeatIntervalMs: interval,
      now: () => clock,
    });
    gateways.push(gw);
    await gw.ready;
    return gw;
  };

  const gw1 = await boot();
  clock += interval;
  await gw1.tick();
  assert.ok(Math.abs(gw1.getState().parts.tank.volume - 1.6) < 1e-9);
  await gw1.stop();

  // Simulate an older v3 checkpoint without partVersions (same-name field in L) to test legacy v3 upgrade too.
  const preUpgradeRaw = readFileSync(statePath, 'utf8');
  const legacyV3 = JSON.parse(preUpgradeRaw);
  delete legacyV3.partVersions;
  delete legacyV3.buildInfo;
  writeFileSync(statePath, JSON.stringify(legacyV3, null, 2));
  const exactOriginalBytes = readFileSync(statePath, 'utf8');

  // Upgrade module to v2 (unit L -> mL, x1000 migration + new compatible default field `label`).
  writeFileSync(tankPath, TANK_V2_SOURCE);

  // First boot under v2: migrates 1.6 L -> 1600 mL, fills compatible default `label: 'metric'`, backs up original bytes.
  const gw2 = await boot();
  assert.deepEqual(gw2.getState().parts.tank, { volume: 1600, label: 'metric' });
  const schema2 = gw2.getSchema();
  assert.equal(schema2.assembly.buildInfo.packageName, 'dsh-body');
  assert.equal(schema2.modules[0].stateVersion, 2);
  assert.equal(schema2.modules[0].modelVersion, '2-ml');

  const backupsAfterUpgrade = readdirSync(stateDir).filter((f) => f.includes('.pre-migration.'));
  assert.equal(backupsAfterUpgrade.length, 1);
  const backupPath = join(stateDir, backupsAfterUpgrade[0]);
  assert.equal(readFileSync(backupPath, 'utf8'), exactOriginalBytes);

  // Fixed scenario tick under v2: 1600 mL + 50 mL = 1650 mL.
  clock += interval;
  await gw2.tick();
  assert.deepEqual(gw2.getState().parts.tank, { volume: 1650, label: 'metric' });
  await gw2.stop();

  const savedAfterV2 = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(savedAfterV2.partVersions, { tank: { stateVersion: 2, modelVersion: '2-ml' } });
  assert.equal(savedAfterV2.buildInfo.packageName, 'dsh-body');

  // Repeated restart under v2: MUST NOT re-run x1000 migration or create a second backup!
  const gw3 = await boot();
  assert.deepEqual(gw3.getState().parts.tank, { volume: 1650, label: 'metric' });
  const backupsAfterRestart = readdirSync(stateDir).filter((f) => f.includes('.pre-migration.'));
  assert.equal(backupsAfterRestart.length, 1);
  await gw3.stop();

  // Rollback to original backup and downgrade module back to v1 -> exact original state resumes cleanly!
  const rollback = rollbackBodyState({ statePath, backupPath });
  assert.equal(rollback.bytes, Buffer.byteLength(exactOriginalBytes));
  assert.equal(readFileSync(statePath, 'utf8'), exactOriginalBytes);
  assert.equal(existsSync(backupPath), true);

  writeFileSync(tankPath, TANK_V1_SOURCE);
  const gwRolledBack = await boot();
  assert.ok(Math.abs(gwRolledBack.getState().parts.tank.volume - 1.6) < 1e-9);
  assert.equal(Object.hasOwn(gwRolledBack.getState().parts.tank, 'label'), false);
  await gwRolledBack.stop();
});

test('dsh-7ih.16: rejects missing migration, unsupported future version, model mismatch, failing migration, and non-baseline v2 without modifying original file', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const tankPath = join(dir, 'tank.mjs');
  const creationPath = join(dir, 'create.json');
  const statePath = join(dir, 'body', 'body-state.json');

  writeFileSync(tankPath, TANK_V1_SOURCE);
  writeFileSync(creationPath, JSON.stringify({
    schemaVersion: 1,
    scripts: ['./tank.mjs'],
    startupScripts: [],
    catchUpMinutes: 0,
  }));
  await createBody({ creationPath, statePath, now: () => 1_700_000_000_000 });
  const originalBytes = readFileSync(statePath, 'utf8');

  const tryBoot = () => {
    const gw = startGateway({
      manifestPath: null,
      statePath,
      port: 0,
      autoTick: false,
      heartbeatIntervalMs: interval,
      now: () => 1_700_000_000_000,
    });
    gateways.push(gw);
    return gw.ready;
  };

  // 1. Missing explicit 1->2 migration (must NOT silently run withDefaults)
  writeFileSync(tankPath, TANK_V2_MISSING_MIGRATION_SOURCE);
  await assert.rejects(tryBoot(), /Missing state migration for body part "tank"/);
  assert.equal(readFileSync(statePath, 'utf8'), originalBytes);

  // 2. Model version changed without incrementing stateVersion
  writeFileSync(tankPath, TANK_V1_CHANGED_MODEL_SOURCE);
  await assert.rejects(tryBoot(), /Model version changed for body part "tank"/);
  assert.equal(readFileSync(statePath, 'utf8'), originalBytes);

  // 3. Migration function throws -> original checkpoint untouched
  writeFileSync(tankPath, TANK_V2_FAILING_MIGRATION_SOURCE);
  await assert.rejects(tryBoot(), /corrupt legacy tank reading/);
  assert.equal(readFileSync(statePath, 'utf8'), originalBytes);

  // 4. Saved stateVersion > installed stateVersion -> unsupported version error, file untouched
  writeFileSync(tankPath, TANK_V1_SOURCE);
  const futureCheckpoint = JSON.parse(originalBytes);
  futureCheckpoint.partVersions = { tank: { stateVersion: 5, modelVersion: '5' } };
  const futureBytes = JSON.stringify(futureCheckpoint, null, 2);
  writeFileSync(statePath, futureBytes);
  await assert.rejects(tryBoot(), /Unsupported body part stateVersion for "tank"/);
  assert.equal(readFileSync(statePath, 'utf8'), futureBytes);

  // 5. Legacy v2 checkpoint with non-baseline versioned module -> explicit refusal
  writeFileSync(tankPath, TANK_V2_SOURCE);
  const v2Manifest = join(dir, 'v2-manifest.json');
  writeFileSync(v2Manifest, JSON.stringify({ scripts: ['./tank.mjs'], startupScripts: [], catchUpMinutes: 0 }));
  const v2State = join(dir, 'v2-body-state.json');
  writeFileSync(v2State, JSON.stringify(checkpoint({
    wallTimeMs: 1_700_000_000_000,
    simulatedSeconds: 60,
    parts: { tank: { volume: 1.6 } },
  })));
  const v2Original = readFileSync(v2State, 'utf8');
  const v2Gw = startGateway({
    manifestPath: v2Manifest,
    statePath: v2State,
    port: 0,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  gateways.push(v2Gw);
  await assert.rejects(v2Gw.ready, /unsupported on legacy schemaVersion 2 checkpoint/);
  assert.equal(readFileSync(v2State, 'utf8'), v2Original);
});

test('dsh-7ih.16: paused body skips migration and retired parts keep original version until remounted', async (t) => {
  silence(t);
  const dir = makeTempDir();
  const gateways = [];
  t.after(async () => {
    await Promise.all(gateways.map((gw) => gw.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const tankPath = join(dir, 'tank.mjs');
  const gaugePath = join(dir, 'gauge.mjs');
  writeFileSync(tankPath, TANK_V1_SOURCE);
  writeFileSync(gaugePath, `
export const id = 'gauge';
export const initialState = { level: 1 };
export const fields = { level: { unit: '1', mode: 'absolute' } };
export function heartbeat(io) { io.write(io.read(id) ?? initialState); }
`);

  const creationPath = join(dir, 'create.json');
  const statePath = join(dir, 'body', 'body-state.json');
  writeFileSync(creationPath, JSON.stringify({
    schemaVersion: 1,
    scripts: ['./tank.mjs', './gauge.mjs'],
    startupScripts: [],
    catchUpMinutes: 0,
  }));
  await createBody({ creationPath, statePath, now: () => 1_700_000_000_000 });

  // 1. Paused body (active: false) with failing v2 migration must NOT invoke migration or modify parts/partVersions.
  const paused = JSON.parse(readFileSync(statePath, 'utf8'));
  const savedTankRef = paused.bodyDefinition.scripts[0];
  paused.active = false;
  writeFileSync(statePath, JSON.stringify(paused, null, 2));
  writeFileSync(tankPath, TANK_V2_FAILING_MIGRATION_SOURCE);

  const pausedGw = startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  gateways.push(pausedGw);
  await pausedGw.ready;
  assert.equal(pausedGw.getHealth().active, false);
  assert.deepEqual(pausedGw.getState().parts.tank, { volume: 1.5 });
  await pausedGw.stop();
  const afterPauseDisk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(afterPauseDisk.partVersions, {
    gauge: { stateVersion: 1, modelVersion: '1' },
    tank: { stateVersion: 1, modelVersion: '1' },
  });

  // 2. Unmount tank into retiredParts while active, upgrade tank to v2 -> retired tank is NOT migrated while unmounted!
  const retiredReady = JSON.parse(readFileSync(statePath, 'utf8'));
  retiredReady.active = true;
  retiredReady.bodyDefinition.scripts = [retiredReady.bodyDefinition.scripts[1]];
  retiredReady.bodyDefinition.moduleIds = ['gauge'];
  writeFileSync(statePath, JSON.stringify(retiredReady, null, 2));

  const unmountedGw = startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  gateways.push(unmountedGw);
  await unmountedGw.ready;
  await unmountedGw.stop();

  const retiredDisk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(retiredDisk.retiredParts.tank, { volume: 1.5 });
  assert.deepEqual(retiredDisk.partVersions.tank, { stateVersion: 1, modelVersion: '1' });

  // 3. Re-mount tank under v2 -> migrates from preserved retired version (1 -> 2, 1.5 L -> 1500 mL) and clears retiredParts!
  writeFileSync(tankPath, TANK_V2_SOURCE);
  retiredDisk.bodyDefinition.scripts = [savedTankRef, retiredDisk.bodyDefinition.scripts[0]];
  retiredDisk.bodyDefinition.moduleIds = ['tank', 'gauge'];
  writeFileSync(statePath, JSON.stringify(retiredDisk, null, 2));

  const remountedGw = startGateway({
    manifestPath: null,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  gateways.push(remountedGw);
  await remountedGw.ready;
  assert.deepEqual(remountedGw.getState().parts.tank, { volume: 1500, label: 'metric' });
  await remountedGw.stop();
  const remountedDisk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(remountedDisk.retiredParts, undefined);
  assert.deepEqual(remountedDisk.partVersions.tank, { stateVersion: 2, modelVersion: '2-ml' });
});
