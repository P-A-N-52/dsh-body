import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createBody } from '../gateway/creation.js';
import { checkpoint } from '../test-support/harness.mjs';

const manifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const adhModulePath = fileURLToPath(
  new URL('../organs/human-organs/brain/hypothalamus-adh.ts', import.meta.url),
);
const amplitude = 'hypothalamusAdh.circadianAmplitudeRelative';
const peakHour = 'hypothalamusAdh.circadianPeakHour';
const startAt = Date.UTC(2026, 0, 2, 2);
const volumeMl = 29_800;

function fixture(t) {
  const root = join(tmpdir(), 'dsh-body');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'adh-circadian.'));
  let clock = startAt;
  const gateways = new Set();
  t.after(async () => {
    await Promise.all([...gateways].map((g) => g.stop()));
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (statePath, manifest = manifestPath) => {
    const g = startGateway({ manifestPath: manifest, statePath, port: 0, autoTick: false, now: () => clock });
    gateways.add(g);
    return g;
  };
  async function boot(statePath, manifest) {
    const g = open(statePath, manifest);
    await g.ready;
    return g;
  }
  async function stop(g) {
    await g.stop();
    gateways.delete(g);
  }
  function seed(name, parameters, timezoneOffsetMin = 0) {
    const p = join(dir, name + '.json');
    const initial = checkpoint({
      wallTimeMs: clock,
      profile: { timezoneOffsetMin },
      parts: { bodyFluid: { waterVolumeMl: volumeMl, waterDeficit: 0.4 } },
    });
    if (parameters !== undefined) initial.parameters = parameters;
    writeFileSync(p, JSON.stringify(initial));
    return p;
  }
  async function tick(...bodies) {
    clock += 60_000;
    for (const result of await Promise.all(bodies.map((g) => g.tick()))) {
      assert.deepEqual(result, { ran: true, failed: false });
    }
    return bodies.map((g) => g.getState().parts);
  }
  return { boot, open, seed, stop, tick, dir, now: () => clock };
}

test('equal water intake at the same clock time changes actual urine only after the configured ADH phase reaches the renal consumer', async (t) => {
  const f = fixture(t);
  // Illustrative engineering profile, not a measured physiological amplitude or peak.
  const aPath = f.seed('phase-peak', { [amplitude]: 0.4, [peakHour]: 2 });
  const bPath = f.seed('phase-trough', { [amplitude]: 0.4, [peakHour]: 14 });
  let [a, b] = await Promise.all([f.boot(aPath), f.boot(bPath)]);
  assert.deepEqual(a.getState().parts, b.getState().parts);
  const intakeMl = 240;
  for (const g of [a, b]) {
    assert.equal(g.submitAction({ id: 'drink-1', type: 'drink', volumeMl: intakeMl }).statusCode, 202);
  }
  let [atPeak, atTrough] = await f.tick(a, b);
  assert.ok(atPeak.hypothalamusAdh.relativeConcentration > atTrough.hypothalamusAdh.relativeConcentration);
  assert.equal(atPeak.kidney.urineProductionRequestMl, atTrough.kidney.urineProductionRequestMl);
  assert.equal(atPeak.bladder.volumeMl, atTrough.bladder.volumeMl);
  assert.equal(atPeak.hypothalamusThirst.thirst, atTrough.hypothalamusThirst.thirst);
  assert.equal(atPeak.stomach.deliveredWaterMl, intakeMl);
  assert.equal(atTrough.stomach.deliveredWaterMl, intakeMl);

  [atPeak, atTrough] = await f.tick(a, b);
  assert.ok(atPeak.kidney.urineProductionRequestMl < atTrough.kidney.urineProductionRequestMl);
  assert.equal(atPeak.bladder.volumeMl, atTrough.bladder.volumeMl);
  assert.ok(atPeak.interoception.oralThirstReliefFraction > 0);
  assert.equal(atPeak.interoception.oralThirstReliefFraction, atTrough.interoception.oralThirstReliefFraction);

  for (let minute = 3; minute <= 60; minute++) {
    if (minute === 31) {
      await f.stop(a);
      a = await f.boot(aPath);
      assert.deepEqual(a.getState().parts, atPeak);
    }
    [atPeak, atTrough] = await f.tick(a, b);
    for (const p of [atPeak, atTrough]) {
      assert.equal(p.bladder.voidedMl, 0);
      assert.equal(p.skin.sweatVolumeMl, 0);
      assert.equal(p.lungs.respiratoryWaterLossMl, 0);
      const waterMl = p.bodyFluid.waterVolumeMl + p.bladder.volumeMl + p.stomach.waterVolumeMl
        + p.smallIntestine.waterVolumeMl + p.colon.residueWaterMl;
      assert.ok(Math.abs(waterMl - volumeMl - intakeMl) < 1e-6);
    }
  }
  assert.ok(atPeak.bladder.volumeMl < atTrough.bladder.volumeMl);
  assert.ok(atPeak.interoception.urinaryUrgency < atTrough.interoception.urinaryUrgency);
  assert.ok(atPeak.bodyFluid.waterVolumeMl > atTrough.bodyFluid.waterVolumeMl);
  const durationHours = 1;
  t.diagnostic(JSON.stringify({
    durationHours,
    intakeMl,
    peakUrineMl: atPeak.bladder.volumeMl,
    troughUrineMl: atTrough.bladder.volumeMl,
    peakUrineRateMlH: atPeak.bladder.volumeMl / durationHours,
    troughUrineRateMlH: atTrough.bladder.volumeMl / durationHours,
    peakRelativeAdh: atPeak.hypothalamusAdh.relativeConcentration,
    troughRelativeAdh: atTrough.hypothalamusAdh.relativeConcentration,
  }));
});

test('missing phase, explicit null or explicit zero do not change the previous water and volume targets', async (t) => {
  const f = fixture(t);
  const bodies = await Promise.all([
    f.boot(f.seed('default')),
    f.boot(f.seed('missing-phase', { [amplitude]: 0.4 })),
    f.boot(f.seed('unknown-amplitude', { [amplitude]: null, [peakHour]: 2 })),
    f.boot(f.seed('zero-amplitude', { [amplitude]: 0, [peakHour]: 2 })),
  ]);
  const [base, ...others] = await f.tick(...bodies);
  const expected = 1 + (1 - Math.exp(-0.1)) * 0.4;
  assert.ok(Math.abs(base.hypothalamusAdh.relativeConcentration - expected) < 1e-12);
  for (const p of others) assert.deepEqual(p.hypothalamusAdh, base.hypothalamusAdh);
});

test('the phase uses the body timezone and starts with the existing ADH lag', async (t) => {
  const f = fixture(t);
  const [utc, otherZone] = await Promise.all([
    f.boot(f.seed('utc', { [amplitude]: 0.4, [peakHour]: 2 }, 0)),
    f.boot(f.seed('otherZone', { [amplitude]: 0.4, [peakHour]: 2 }, 720)),
  ]);
  const [on, off] = await f.tick(utc, otherZone);
  const hour = 2 + 1 / 60;
  const harmonicAtFirstTick = 0.4 * Math.cos((2 * Math.PI * (hour - 2)) / 24);
  const expected = 2 * harmonicAtFirstTick * (1 - Math.exp(-0.1));
  assert.ok(Math.abs(on.hypothalamusAdh.relativeConcentration - off.hypothalamusAdh.relativeConcentration - expected) < 1e-12);
});

test('a v3 archive frozen before the phase keys were declared still boots and follows the existing ADH equation', async (t) => {
  const f = fixture(t);
  const creationPath = join(f.dir, 'adh-create.json');
  const statePath = join(f.dir, 'historic-v3.json');
  writeFileSync(creationPath, JSON.stringify({ schemaVersion: 1, scripts: [relative(f.dir, adhModulePath)] }));
  await createBody({ creationPath, statePath, now: f.now });
  const archived = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(archived.schemaVersion, 3);
  const data = Object.values(archived.bodyDefinition.parameterFiles).find((p) => Object.hasOwn(p, amplitude));
  assert.ok(data);
  assert.equal(data[amplitude], null);
  assert.equal(data[peakHour], null);
  delete data[amplitude];
  delete data[peakHour];
  writeFileSync(statePath, JSON.stringify(archived));
  const g = await f.boot(statePath);
  const [parts] = await f.tick(g);
  assert.deepEqual(parts.hypothalamusAdh, { relativeConcentration: 1 });
});

test('invalid active profile inputs are rejected before any round is run', async (t) => {
  const f = fixture(t);
  for (const [params, field] of [
    [{ [amplitude]: -0.1, [peakHour]: 2 }, /hypothalamusAdh\.circadianAmplitudeRelative/u],
    [{ [amplitude]: 0.4, [peakHour]: 24 }, /hypothalamusAdh\.circadianPeakHour/u],
  ]) {
    const path = f.seed('invalid-' + JSON.stringify(Object.values(params)), params);
    const original = readFileSync(path, 'utf8');
    await assert.rejects(f.open(path).ready, field);
    assert.equal(readFileSync(path, 'utf8'), original);
  }
});
