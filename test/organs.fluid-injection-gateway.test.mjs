import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBody } from '../gateway/creation.js';
import { startGateway } from '../gateway.js';
import { makeTempDir, rawRequest } from '../test-support/harness.mjs';

const example = fileURLToPath(new URL('../docs/examples/body-create.injection.example.json', import.meta.url));
const interval = 60_000;

function fixture(t) {
  const dir = makeTempDir();
  const gateways = [];
  let clock = 0;
  const now = () => clock;
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
  t.after(async () => {
    await Promise.all(gateways.map((gateway) => gateway.stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  function prepare(name, replaceScript = (path) => path, extraScripts = []) {
    const spec = JSON.parse(readFileSync(example, 'utf8'));
    const scripts = spec.scripts.map((path) => relative(dir, resolve(dirname(example), replaceScript(path))));
    const creationPath = join(dir, `${name}.json`);
    const statePath = join(dir, name, 'body-state.json');
    writeFileSync(creationPath, JSON.stringify({ ...spec, scripts: [...scripts, ...extraScripts] }));
    return { statePath, created: createBody({ creationPath, statePath, now }) };
  }

  async function boot(statePath) {
    const gateway = startGateway({ manifestPath: null, statePath, port: 0, autoTick: false, heartbeatIntervalMs: interval, now });
    gateways.push(gateway);
    const { url } = await gateway.ready;
    return { gateway, url };
  }

  return { dir, prepare, boot, advance: () => { clock += interval; } };
}

function stockDifference(treated, control, { water, glucose }) {
  const left = treated.gateway.getState().parts;
  const right = control.gateway.getState().parts;
  assert.ok(Math.abs(left.bodyFluid.waterVolumeMl - right.bodyFluid.waterVolumeMl - water) < 1e-9);
  assert.ok(Math.abs(left.glucose.glucoseMassG - right.glucose.glucoseMassG - glucose) < 1e-9);
}

function post(url, action) {
  return rawRequest(url, {
    method: 'POST',
    path: '/actions',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  });
}

test('an opt-in pair adds carrier water and optional glucose without altering same-round outflows', async (t) => {
  const app = fixture(t);
  const treatedBody = app.prepare('treated');
  const controlBody = app.prepare('control', (path) => path.replace('.injection.ts', '.ts'));
  await Promise.all([treatedBody.created, controlBody.created]);
  const [treated, control] = await Promise.all([app.boot(treatedBody.statePath), app.boot(controlBody.statePath)]);

  assert.deepEqual(treated.gateway.getCapabilities().inject_fluid, ['bodyFluid', 'glucose']);
  assert.equal(control.gateway.getCapabilities().inject_fluid, undefined);
  assert.equal(control.gateway.submitAction({ id: 'disabled', type: 'inject_fluid', volumeMl: 10 }).statusCode, 422);

  for (const fields of [{}, { volumeMl: -1 }, { volumeMl: 1e100 }, { volumeMl: '15' },
    { volumeMl: 15, glucoseG: null }, { volumeMl: 15, glucoseG: -1 }, { volumeMl: 15, contents: { otherG: 2 } }]) {
    const invalid = await post(treated.url, { id: 'invalid', type: 'inject_fluid', ...fields });
    assert.equal(invalid.status, 400, invalid.body);
  }
  assert.equal(treated.gateway.getReceipt('invalid'), null);

  const carrier = { id: 'carrier', type: 'inject_fluid', volumeMl: 15 };
  const withGlucose = { id: 'with-glucose', type: 'inject_fluid', volumeMl: 35, glucoseG: 2 };
  assert.equal((await post(treated.url, carrier)).status, 202);
  assert.equal(treated.gateway.submitAction(withGlucose).statusCode, 202);
  assert.equal(treated.gateway.submitAction(withGlucose).statusCode, 200);
  stockDifference(treated, control, { water: 0, glucose: 0 });
  app.advance();
  await Promise.all([treated.gateway.tick(), control.gateway.tick()]);

  stockDifference(treated, control, { water: 50, glucose: 2 });
  assert.equal(treated.gateway.getReceipt(carrier.id).status, 'applied');
  assert.equal(treated.gateway.getReceipt(withGlucose.id).status, 'applied');
  const left = treated.gateway.getState().parts;
  const right = control.gateway.getState().parts;
  assert.deepEqual({ ...left.bodyFluid, waterVolumeMl: right.bodyFluid.waterVolumeMl }, right.bodyFluid);
  assert.deepEqual({ ...left.glucose, glucoseMassG: right.glucose.glucoseMassG }, right.glucose);
});

test('a lone injection handler rejects creation and a paired batch retries atomically after restart', async (t) => {
  const app = fixture(t);
  const unpaired = app.prepare('unpaired', (path) => path.replace('glucose.injection.ts', 'glucose.ts'));
  await assert.rejects(unpaired.created, /inject_fluid requires paired/);
  assert.equal(existsSync(unpaired.statePath), false);

  const failureMarker = join(app.dir, 'fail');
  writeFileSync(failureMarker, '');
  writeFileSync(join(app.dir, 'fail-on-marker.mjs'), `
import { existsSync } from 'node:fs';
export const id = 'failureProbe';
export const fields = {};
export function heartbeat(io) {
  if (existsSync(${JSON.stringify(failureMarker)})) throw new Error('planned injection retry');
  io.write({});
}`);
  const treatedBody = app.prepare('treated', undefined, ['./fail-on-marker.mjs']);
  const controlBody = app.prepare('control');
  await Promise.all([treatedBody.created, controlBody.created]);
  const [treated, control] = await Promise.all([app.boot(treatedBody.statePath), app.boot(controlBody.statePath)]);
  const action = { id: 'retry', type: 'inject_fluid', volumeMl: 50, glucoseG: 2 };
  assert.equal(treated.gateway.submitAction(action).statusCode, 202);
  await treated.gateway.tick();

  assert.equal(treated.gateway.getState().simulatedSeconds, 0);
  assert.equal(treated.gateway.getReceipt(action.id).attempts, 1);
  assert.match(treated.gateway.getReceipt(action.id).lastError, /planned injection retry/);
  stockDifference(treated, control, { water: 0, glucose: 0 });
  await treated.gateway.stop();
  rmSync(failureMarker);
  app.advance();

  const [restarted] = await Promise.all([app.boot(treatedBody.statePath), control.gateway.tick()]);
  assert.equal(restarted.gateway.getState().simulatedSeconds, 60);
  stockDifference(restarted, control, { water: 50, glucose: 2 });
  const duplicate = restarted.gateway.submitAction(action);
  assert.equal(duplicate.statusCode, 200);
  assert.equal(duplicate.body.status, 'applied');
  assert.equal(duplicate.body.attempts, 1);
});
