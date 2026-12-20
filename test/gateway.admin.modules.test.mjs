import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as bodyAdmin from '../gateway/body-admin.js';
import { invalidateCatalogCaches, listAvailablePresetsAndModules, listParameterCatalog } from '../gateway/admin/catalog.js';
import { buildUpdatedCheckpoint, validateConfigPatch, validateProfileInput } from '../gateway/admin/config-patch.js';
import { dryRunAssembly as preflightDryRunAssembly, syncSpecConfigBeforeBoot } from '../gateway/admin/preflight.js';
import { createManagedBodyRegistry as registryFactory } from '../gateway/admin/registry.js';
import { startGateway } from '../gateway.js';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';

const FIXED_NOW = () => 1_700_000_000_000;

function writeFixture(dir) {
  const moduleDir = join(dir, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(moduleDir, 'counter.mjs'), counterSource());
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts: [],
    scripts: ['./modules/counter.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 5000,
  }));
  return manifestPath;
}

async function setupRegistry(t) {
  const dir = makeTempDir();
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const manifestPath = writeFixture(dir);
  const initialGateway = startGateway({
    bodyId: 'main',
    host: { platform: 'standalone', label: 'Standalone' },
    manifestPath,
    statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: FIXED_NOW,
  });
  let registry = null;
  t.after(async () => {
    if (registry) await registry.stop();
    else await initialGateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await initialGateway.ready;
  registry = registryFactory({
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
  return { dir, stateDir, statePath, manifestPath, initialGateway, registry };
}

test('body-admin compatibility barrel exposes exact six exports backed by admin modules', () => {
  assert.deepEqual(Object.keys(bodyAdmin).sort(), [
    'createManagedBodyRegistry',
    'dryRunAssembly',
    'invalidateCatalogCaches',
    'listAvailablePresetsAndModules',
    'listParameterCatalog',
    'syncSpecConfigBeforeBoot',
  ]);
  assert.equal('default' in bodyAdmin, false);
  assert.equal(bodyAdmin.createManagedBodyRegistry, registryFactory);
  assert.equal(bodyAdmin.dryRunAssembly, preflightDryRunAssembly);
  assert.equal(bodyAdmin.syncSpecConfigBeforeBoot, syncSpecConfigBeforeBoot);
  assert.equal(bodyAdmin.invalidateCatalogCaches, invalidateCatalogCaches);
  assert.equal(bodyAdmin.listParameterCatalog, listParameterCatalog);
  assert.equal(bodyAdmin.listAvailablePresetsAndModules, listAvailablePresetsAndModules);
});

test('catalog caches are shared, explicitly invalidated, and expose built-in presets', () => {
  invalidateCatalogCaches();
  const parameters = listParameterCatalog();
  assert.ok(parameters.length > 400);
  assert.equal(listParameterCatalog(), parameters);

  const catalog = listAvailablePresetsAndModules();
  assert.equal(listAvailablePresetsAndModules(), catalog);
  assert.deepEqual(catalog.presets.map((preset) => preset.id), [
    'adult-default',
    'adult-female',
    'adult-male',
    'adult-lipid',
  ]);
  const nsfwManifestPath = fileURLToPath(new URL('../body-modules-nsfw.json', import.meta.url));
  assert.equal(catalog.nsfwPackPresent, existsSync(nsfwManifestPath));
  assert.ok(catalog.modules.length > 0);
  assert.ok(catalog.modules.every((mod) => (
    typeof mod.ref === 'string'
    && typeof mod.partId === 'string'
    && typeof mod.fileName === 'string'
    && Array.isArray(mod.presets)
  )));

  invalidateCatalogCaches();
  const freshParameters = listParameterCatalog();
  assert.notEqual(freshParameters, parameters);
  assert.deepEqual(freshParameters, parameters);
  const freshCatalog = listAvailablePresetsAndModules();
  assert.notEqual(freshCatalog, catalog);
  assert.deepEqual(freshCatalog, catalog);
});

test('config patch validation and checkpoint updates preserve v3 and legacy v2 semantics', () => {
  const v3Raw = {
    schemaVersion: 3,
    active: false,
    bodyDefinition: {
      profile: { weightKg: 70, heightCm: 170 },
      parameters: { alpha: 1, beta: 2 },
    },
    snapshot: { simulatedSeconds: 0, parts: {} },
  };
  const check = validateConfigPatch({
    active: true,
    profile: {
      weightKg: 90,
      favoriteFoodIds: ['fried_chicken_nuggets_100g', 'fried_chicken_nuggets_100g'],
    },
    parametersPatch: { gamma: 3 },
    deleteParameters: ['alpha'],
    thermalDefaults: { normalCoreMinC: 37 },
  }, { allowEnvelopeKeys: true });
  assert.equal(check.ok, true);
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.normalized.profile, {
    weightKg: 90,
    favoriteFoodIds: ['fried_chicken_nuggets_100g'],
  });

  const updated = buildUpdatedCheckpoint({ raw: v3Raw, spec: null, patch: check.normalized });
  assert.equal(updated.isV3, true);
  assert.equal(updated.changed, true);
  assert.equal(updated.nextRaw.active, true);
  assert.equal(updated.effectiveNsfw, false);
  assert.deepEqual(updated.nextRaw.bodyDefinition.profile, {
    weightKg: 90,
    heightCm: 170,
    bodyFatPercent: null,
    timezoneOffsetMin: null,
    lactating: false,
    favoriteFoodIds: ['fried_chicken_nuggets_100g'],
  });
  assert.deepEqual(updated.nextRaw.bodyDefinition.parameters, { beta: 2, gamma: 3 });
  assert.deepEqual(updated.nextRaw.bodyDefinition.thermalDefaults, { normalCoreMinC: 37 });
  assert.equal('profile' in updated.nextRaw, false);
  assert.equal('parameters' in updated.nextRaw, false);

  const noop = validateConfigPatch({}, { allowEnvelopeKeys: true });
  assert.equal(noop.ok, true);
  assert.equal(buildUpdatedCheckpoint({ raw: v3Raw, spec: null, patch: noop.normalized }).changed, false);

  const nsfwCheck = validateConfigPatch({ nsfwSexual: true }, { allowEnvelopeKeys: true });
  assert.equal(nsfwCheck.ok, true);
  const nsfwUpdated = buildUpdatedCheckpoint({
    raw: { schemaVersion: 3, active: true, bodyDefinition: {}, snapshot: { simulatedSeconds: 0, parts: {} } },
    spec: { nsfwLactation: true },
    patch: nsfwCheck.normalized,
  });
  assert.equal(nsfwUpdated.effectiveNsfw, true);
  assert.equal(nsfwUpdated.effectiveNsfwSexual, true);
  assert.equal(nsfwUpdated.effectiveNsfwLactation, true);
  assert.equal(nsfwUpdated.nextRaw.nsfw, true);
  assert.equal(nsfwUpdated.nextRaw.nsfwSexual, true);
  assert.equal(nsfwUpdated.nextRaw.nsfwLactation, true);

  const v2Raw = {
    schemaVersion: 2,
    active: true,
    profile: { weightKg: 70 },
    parameters: { alpha: 1, beta: 2 },
    snapshot: { simulatedSeconds: 0, parts: {} },
  };
  const v2Patch = validateConfigPatch({
    profile: { heightCm: 175 },
    parametersPatch: { gamma: 3 },
    deleteParameters: ['alpha'],
  }, { allowEnvelopeKeys: true });
  assert.equal(v2Patch.ok, true);
  const v2Updated = buildUpdatedCheckpoint({ raw: v2Raw, spec: null, patch: v2Patch.normalized });
  assert.equal(v2Updated.isV3, false);
  assert.equal(v2Updated.changed, true);
  assert.deepEqual(v2Updated.nextRaw.profile, { weightKg: 70, heightCm: 175 });
  assert.deepEqual(v2Updated.nextRaw.parameters, { beta: 2, gamma: 3 });
  assert.equal('bodyDefinition' in v2Updated.nextRaw, false);

  const badPatch = validateConfigPatch({
    parameters: { a: 1 },
    parametersPatch: { b: 2 },
    unknownKey: true,
  }, { allowEnvelopeKeys: true });
  assert.equal(badPatch.ok, false);
  assert.ok(badPatch.errors.some((error) => error.includes('不能同时传入')));
  assert.ok(badPatch.errors.some((error) => error.includes('不支持的配置字段: unknownKey')));

  const dedupedFavorites = validateProfileInput({
    favoriteFoodIds: ['fried_chicken_nuggets_100g', 'fried_chicken_nuggets_100g', 'cola_can_330ml'],
  });
  assert.deepEqual(dedupedFavorites, {
    profile: { favoriteFoodIds: ['fried_chicken_nuggets_100g', 'cola_can_330ml'] },
    errors: [],
  });
  const unknownFavorite = validateProfileInput({ favoriteFoodIds: ['unknown_dish'] });
  assert.equal(unknownFavorite.errors.length, 1);
  assert.match(unknownFavorite.errors[0], /未知目录单品 ID/);
  assert.deepEqual(validateProfileInput({ favoriteFoodIds: null }).profile, { favoriteFoodIds: [] });
});

test('syncSpecConfigBeforeBoot preflights v3 config, backs up once, and rejects invalid updates without writing', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  writeFixture(dir);
  const scriptUrl = pathToFileURL(join(dir, 'modules', 'counter.mjs')).href;
  const dry = await preflightDryRunAssembly({
    scripts: [scriptUrl],
    startupScripts: [],
    allowedExtraUrls: new Set([scriptUrl]),
  });
  assert.equal(dry.ok, true, dry.errors?.join('; '));
  writeFileSync(statePath, `${JSON.stringify({
    ...checkpoint(),
    schemaVersion: 3,
    bodyDefinition: {
      ...dry.normalizedDefinition,
      catchUpMinutes: 0,
      scriptTimeoutMs: 5000,
    },
    snapshot: { simulatedSeconds: 0, parts: { counter: { rounds: [], applied: [], volumeMl: 0 } } },
  }, null, 2)}\n`);
  const before = readFileSync(statePath, 'utf8');
  const spec = { id: 'main', statePath, manifestPath: null };

  const first = await syncSpecConfigBeforeBoot({ ...spec, config: { profile: { weightKg: 66 } } });
  assert.equal(first.changed, true);
  assert.match(first.backupPath, /body-state\.json\.bak\.\d+$/);
  assert.equal(readFileSync(first.backupPath, 'utf8'), before);
  const afterFirstText = readFileSync(statePath, 'utf8');
  const afterFirst = JSON.parse(afterFirstText);
  assert.equal(afterFirst.schemaVersion, 3);
  assert.equal(afterFirst.bodyDefinition.profile.weightKg, 66);
  const backups = () => readdirSync(stateDir).filter((name) => /^body-state\.json\.bak\.\d+$/.test(name));
  assert.equal(backups().length, 1);

  const second = await syncSpecConfigBeforeBoot({ ...spec, config: { profile: { weightKg: 66 } } });
  assert.equal(second.changed, false);
  assert.equal(readFileSync(statePath, 'utf8'), afterFirstText);
  assert.equal(backups().length, 1);

  await assert.rejects(
    () => syncSpecConfigBeforeBoot({ ...spec, config: { profile: { weightKg: 5 } } }),
    (error) => error.code === 'dsh-body/validation-failed',
  );
  assert.equal(readFileSync(statePath, 'utf8'), afterFirstText);
  assert.equal(backups().length, 1);
});

test('syncSpecConfigBeforeBoot updates legacy v2 checkpoints in place at top level', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const statePath = join(stateDir, 'body-state.json');
  const manifestPath = writeFixture(dir);
  const legacy = {
    ...checkpoint({ profile: { weightKg: 70 } }),
    parameters: { sample: 1 },
  };
  writeFileSync(statePath, `${JSON.stringify(legacy, null, 2)}\n`);
  const before = readFileSync(statePath, 'utf8');

  const result = await syncSpecConfigBeforeBoot({
    id: 'main',
    statePath,
    manifestPath,
    config: { profile: { weightKg: 71 }, parametersPatch: { extra: 2 } },
  });
  assert.equal(result.changed, true);
  assert.match(result.backupPath, /body-state\.json\.bak\.\d+$/);
  assert.equal(readFileSync(result.backupPath, 'utf8'), before);
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(saved.schemaVersion, 2);
  assert.deepEqual(saved.profile, { weightKg: 71 });
  assert.deepEqual(saved.parameters, { sample: 1, extra: 2 });
  assert.equal('bodyDefinition' in saved, false);
});

test('createManagedBody and updateSessionRoutes reject invalid inputs without touching state', async (t) => {
  const { stateDir, statePath, registry } = await setupRegistry(t);
  const stateBefore = readFileSync(statePath, 'utf8');

  await assert.rejects(
    () => registry.createManagedBody({ bodyId: 'bad id' }),
    /bodyId 必须以字母或数字开头/,
  );
  await assert.rejects(
    () => registry.createManagedBody({ bodyId: 'main' }),
    /已存在/,
  );
  mkdirSync(join(stateDir, 'bodies', 'taken'), { recursive: true });
  writeFileSync(join(stateDir, 'bodies', 'taken', 'body-state.json'), '{}');
  await assert.rejects(
    () => registry.createManagedBody({ bodyId: 'taken' }),
    /目标存档路径已存在/,
  );
  await assert.rejects(
    () => registry.createManagedBody({ bodyId: 'fresh', presetId: 'missing-preset', startupScripts: [] }),
    (error) => error.code === 'dsh-body/validation-failed',
  );
  assert.equal(readFileSync(statePath, 'utf8'), stateBefore);
  assert.equal(existsSync(join(stateDir, 'bodies', 'fresh')), false);

  await assert.rejects(() => registry.updateSessionRoutes({ sessions: null }), /sessions 必须是/);
  await assert.rejects(
    () => registry.updateSessionRoutes({ sessions: { constructor: 'main' } }),
    /非法会话规则/,
  );
  await assert.rejects(
    () => registry.updateSessionRoutes({ sessions: JSON.parse('{"__proto__":"main"}') }),
    /非法会话规则/,
  );
  await assert.rejects(
    () => registry.updateSessionRoutes({ sessions: { 'sess-x': 'missing-body' } }),
    /指向不存在的身体/,
  );
  assert.equal(existsSync(join(stateDir, 'bodies.json')), false);

  const fallback = await registry.updateSessionRoutes({
    sessions: { 'sess-a': 'main' },
    defaultId: 'missing-body',
  });
  assert.equal(fallback.defaultId, 'main');
  assert.deepEqual(fallback.sessions, { 'sess-a': 'main' });
  const saved = JSON.parse(readFileSync(join(stateDir, 'bodies.json'), 'utf8'));
  assert.equal(saved.default, 'main');
  assert.deepEqual(saved.sessions, { 'sess-a': 'main' });
  assert.equal(saved.bodies.main.statePath, statePath);
  assert.equal(typeof saved.bodies.main.port, 'number');
});

test('freezeWrites rejects managed writes with DSH_WRITE_FROZEN and unfreeze restores writes', async (t) => {
  const { stateDir, registry } = await setupRegistry(t);
  await registry.freezeWrites('test freeze');
  assert.equal(registry.isWriteFrozen(), true);
  assert.equal(registry.getWriteFreezeReason(), 'test freeze');
  const frozen = (error) => (
    error.code === 'DSH_WRITE_FROZEN'
    && error.statusCode === 503
    && error.message === 'test freeze'
  );
  await assert.rejects(() => registry.updateBodyConfig({ bodyId: 'main', profile: { weightKg: 80 } }), frozen);
  await assert.rejects(() => registry.updateBodyAssembly({ bodyId: 'main' }), frozen);
  await assert.rejects(() => registry.createManagedBody({ bodyId: 'fresh' }), frozen);
  await assert.rejects(() => registry.reloadBody({ bodyId: 'main' }), frozen);
  assert.equal(existsSync(join(stateDir, 'bodies.json')), false);

  await registry.unfreezeWrites();
  assert.equal(registry.isWriteFrozen(), false);
  assert.equal(registry.getWriteFreezeReason(), null);
  const route = await registry.updateSessionRoutes({ sessions: { 's-main': 'main' } });
  assert.deepEqual(route.sessions, { 's-main': 'main' });

  await registry.freezeWrites();
  assert.equal(registry.getWriteFreezeReason(), 'Body Gateway writes are frozen for plugin update');
  await registry.unfreezeWrites();
});
