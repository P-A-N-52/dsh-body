import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startGateway } from '../gateway.js';
import { createBody } from '../gateway/creation.js';

const parametersLibrary = new URL('../lib/parameters.js', import.meta.url).href;

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
}

function fixture(t) {
  const base = join(tmpdir(), 'dsh-body');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'creation.'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('creation reports missing optional scripts and detects parameter ID conflicts between distinct files', async (t) => {
  const dir = fixture(t);
  const creationPath = join(dir, 'body-create.json');
  const statePath = join(dir, 'body-state.json');
  writeJson(creationPath, {
    schemaVersion: 1, scripts: ['./one.mjs', './two.mjs', './optional.mjs'], optionalScripts: ['./optional.mjs'],
  });

  const defaults = join(dir, 'defaults');
  const alias = join(dir, 'alias');
  mkdirSync(defaults);
  symlinkSync(defaults, alias, 'junction');
  const writeParameters = (directory, value) => writeJson(join(directory, 'shared.parameters.json'), {
    schemaVersion: 1, owner: 'shared', parameters: [{ id: 'shared.value', value, status: 'design' }],
  });
  writeParameters(defaults, 4);
  for (const [id, directory] of [['one', 'defaults'], ['two', 'alias']]) {
    writeFileSync(join(dir, `${id}.mjs`), `
import { loadParameters, requireParameter } from ${JSON.stringify(parametersLibrary)};
const value = requireParameter(loadParameters(new URL('./${directory}/shared.parameters.json', import.meta.url)), 'shared.value');
export const id = '${id}';
export const initialState = { value };
export const fields = { value: { mode: 'absolute', unit: '1' } };
export function heartbeat() {}
`);
  }
  const created = await createBody({ creationPath, statePath });
  assert.deepEqual(created, { statePath, moduleIds: ['one', 'two'], missingScripts: ['optional.mjs'] });
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).snapshot.parts, { one: { value: 4 }, two: { value: 4 } });

  rmSync(alias);
  mkdirSync(alias);
  writeParameters(alias, 9);
  const conflictingPath = join(dir, 'conflicting-state.json');
  await assert.rejects(createBody({ creationPath, statePath: conflictingPath }), (error) => {
    assert.match(error.message, /Parameter shared\.value is declared in both/);
    assert.match(error.message, /defaults\/shared\.parameters\.json/);
    assert.match(error.message, /alias\/shared\.parameters\.json/);
    return true;
  });
  assert.equal(existsSync(conflictingPath), false);
});

test('creation captures the selected modules and parameters and resumes using only the resulting checkpoint', async (t) => {
  const dir = fixture(t);
  const creationPath = join(dir, 'body-create.json');
  const statePath = join(dir, 'body-state.json');
  const defaultsPath = join(dir, 'tank.parameters.json');
  const startupDefaultsPath = join(dir, 'startup.parameters.json');
  writeJson(creationPath, {
    schemaVersion: 1,
    scripts: ['./tank.mjs', './marker.mjs'],
    startupScripts: ['./startup.mjs'],
    profile: { weightKg: 150 },
    parameters: { 'tank.gain': 3 },
  });
  writeJson(defaultsPath, {
    schemaVersion: 1,
    owner: 'tank',
    parameters: [
      { id: 'tank.capacity', value: 100, status: 'design' },
      { id: 'tank.gain', value: 2, status: 'design' },
    ],
  });
  writeJson(startupDefaultsPath, {
    schemaVersion: 1,
    owner: 'startup',
    parameters: [{ id: 'startup.tag', value: 9, status: 'design' }],
  });
  writeFileSync(join(dir, 'tank.mjs'), `
import { loadParameters, requireParameter, scaleByBodyWeight } from ${JSON.stringify(parametersLibrary)};
const parameters = loadParameters(new URL('./tank.parameters.json', import.meta.url));
const capacity = scaleByBodyWeight(requireParameter(parameters, 'tank.capacity'), 'tank.capacity');
const gain = scaleByBodyWeight(requireParameter(parameters, 'tank.gain'), 'tank.gain');
export const id = 'tank';
export const actionTypes = ['fill'];
export const initialState = { level: capacity, markerAtCreation: 0, startupTag: 0 };
export const fields = {
  level: { mode: 'absolute', unit: 'g' },
  markerAtCreation: { mode: 'absolute', unit: '1' },
  startupTag: { mode: 'absolute', unit: '1' },
};
export function createInitialState(snapshot) {
  return { markerAtCreation: snapshot.parts.marker.value };
}
export function heartbeat(io) {
  const part = io.read(id);
  const fills = io.actions.filter(({ type }) => type === 'fill').length;
  io.write({ ...part, level: part.level + fills * gain });
}
`);
  writeFileSync(join(dir, 'marker.mjs'), `
export const id = 'marker';
export const initialState = { value: 7 };
export const fields = { value: { mode: 'absolute', unit: '1' } };
export function createInitialState() { return { value: 12 }; }
export function heartbeat() {}
`);
  writeFileSync(join(dir, 'startup.mjs'), `
import { loadParameters, requireParameter } from ${JSON.stringify(parametersLibrary)};
const tag = requireParameter(loadParameters(new URL('./startup.parameters.json', import.meta.url)), 'startup.tag');
export function initialize(snapshot, { hasSavedState }) {
  return { tank: { startupTag: tag + Number(hasSavedState) } };
}
`);

  let clock = 1_000;
  const input = { creationPath, statePath, now: () => clock };
  const attempts = await Promise.allSettled([createBody(input), createBody(input)]);
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(attempts.find(({ status }) => status === 'rejected')?.reason.code, 'EEXIST');
  const created = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(created.schemaVersion, 3);
  assert.equal(created.bodyDefinition.profile.weightKg, 150);
  assert.deepEqual(created.bodyDefinition.moduleIds, ['tank', 'marker']);
  assert.deepEqual(created.snapshot, {
    simulatedSeconds: 0,
    parts: { tank: { level: 200, markerAtCreation: 7, startupTag: 9 }, marker: { value: 12 } },
  });

  for (const path of [creationPath, defaultsPath, startupDefaultsPath]) rmSync(path);
  for (const method of ['log', 'warn']) t.mock.method(console, method, () => {});
  const boot = (manifestPath) => startGateway({ statePath, manifestPath, port: 0, autoTick: false, now: () => clock });
  const first = boot(creationPath);
  t.after(() => first.stop());
  await first.ready;
  assert.equal(first.getState().parts.tank.startupTag, 10);
  assert.equal(first.submitAction({ id: 'fill-1', type: 'fill' }).statusCode, 202);
  clock += 60_000;
  assert.deepEqual(await first.tick(), { ran: true, failed: false });
  assert.equal(first.getState().parts.tank.level, 203);
  assert.equal(first.submitAction({ id: 'fill-2', type: 'fill' }).statusCode, 202);
  await first.stop();

  const second = boot(null);
  t.after(() => second.stop());
  await second.ready;
  assert.equal(second.getState().simulatedSeconds, 60);
  assert.equal(second.getReceipt('fill-2').status, 'queued');
  clock += 60_000;
  assert.deepEqual(await second.tick(), { ran: true, failed: false });
  assert.equal(second.getReceipt('fill-2').status, 'applied');
  assert.deepEqual(second.getState().parts.tank, { level: 206, markerAtCreation: 7, startupTag: 10 });
});

test('state-only startup requests explicit creation when the checkpoint is missing', async (t) => {
  const statePath = join(fixture(t), 'body-state.json');
  const gateway = startGateway({ statePath, manifestPath: null, port: 0, autoTick: false });
  t.after(() => gateway.stop());
  await assert.rejects(gateway.ready, /Create one with tools\/create-body\.mjs/u);
  assert.equal(existsSync(statePath), false);
});

test('a packaged mount keeps its captured parameters when the installation moves', async (t) => {
  const dir = fixture(t);
  const install = join(dir, 'original');
  const main = join(install, 'main');
  const addon = join(install, 'addon', 'feature');
  const mount = (base) => join(base, 'main', 'organs', 'addon');
  const library = (base) => join(base, 'addon', 'lib');
  const linkAddon = (base) => {
    symlinkSync(join(base, 'addon', 'feature'), mount(base), 'junction');
    symlinkSync(join(base, 'main', 'lib'), library(base), 'junction');
  };
  const thermalFile = 'organs/human-organs/brain/thermoregulation.parameters.json';
  for (const file of ['package.json', 'json-safe.js', 'gateway.js', 'gateway', 'lib', 'organs/body-inputs', thermalFile]) {
    const target = join(main, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(new URL(`../${file}`, import.meta.url), target, { recursive: true });
  }
  mkdirSync(addon, { recursive: true });
  linkAddon(install);
  writeFileSync(join(addon, 'feature.mjs'), `
import { loadParameters, requireParameter } from '../lib/parameters.js';
const value = requireParameter(loadParameters(new URL('./feature.parameters.json', import.meta.url)), 'feature.value');
export const id = 'feature';
export const initialState = { value };
export const fields = { value: { mode: 'absolute', unit: '1' } };
export function heartbeat(io) { io.write({ value: value + 1 }); }
`);
  writeJson(join(addon, 'feature.parameters.json'), {
    schemaVersion: 1, owner: 'feature', parameters: [{ id: 'feature.value', value: 7, status: 'design' }],
  });
  const creationPath = join(main, 'body-create.json');
  const statePath = join(dir, 'body-state.json');
  writeJson(creationPath, { schemaVersion: 1, scripts: ['./organs/addon/feature.mjs'] });
  const installed = await import(pathToFileURL(join(main, 'gateway/creation.js')).href);
  let clock = 1_000;
  await installed.createBody({ creationPath, statePath, now: () => clock });
  const checkpoint = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(checkpoint.bodyDefinition.parameterFiles['organs/addon/feature.parameters.json'], { 'feature.value': 7 });

  const moved = join(dir, 'moved');
  renameSync(install, moved);
  rmSync(mount(moved));
  rmSync(library(moved));
  linkAddon(moved);
  rmSync(join(moved, 'main', 'body-create.json'));
  rmSync(join(moved, 'main', thermalFile));
  rmSync(join(moved, 'addon', 'feature', 'feature.parameters.json'));
  const restored = await import(pathToFileURL(join(moved, 'main', 'gateway.js')).href);
  t.mock.method(console, 'log', () => {});
  const gateway = restored.startGateway({ statePath, manifestPath: null, port: 0, autoTick: false, now: () => clock });
  try {
    await gateway.ready;
    assert.deepEqual(gateway.getState().parts, { feature: { value: 7 } });
    clock += 60_000;
    assert.deepEqual(await gateway.tick(), { ran: true, failed: false });
    assert.deepEqual(gateway.getState().parts, { feature: { value: 8 } });
  } finally {
    await gateway.stop();
  }
});
