import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createBody } from '../gateway/creation.js';
import { checkpoint } from '../test-support/harness.mjs';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import {
  heartbeat as adhHeartbeat,
  initialState as adhInitialState,
} from '../organs/human-organs/brain/hypothalamus-adh.ts';

const manifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const adhModulePath = fileURLToPath(
  new URL('../organs/human-organs/brain/hypothalamus-adh.ts', import.meta.url),
);
const amplitude = 'hypothalamusAdh.circadianAmplitudeRelative';
const peakHour = 'hypothalamusAdh.circadianPeakHour';
const gfrAmplitude = 'blood.gfrCircadianAmplitudeRelative';
const gfrPeakHour = 'blood.gfrCircadianPeakHour';
const defaultStartAt = Date.UTC(2026, 0, 2, 2);
const volumeMl = 29_800;
const approach = 1 - Math.exp(-0.1);
const noNaturalWake = {
  'sleep.naturalWakePressureThresholdMm': 0,
  'sleep.fullRestNaturalWakePressureMm': 0,
};

function fixture(t, { startAt = defaultStartAt } = {}) {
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
  function seed(name, parameters, timezoneOffsetMin = 0, options = {}) {
    const p = join(dir, name + '.json');
    const ecfWaterMl = volumeMl * 2850 / 8550;
    const icfWaterMl = volumeMl * 5700 / 8550;
    const initial = checkpoint({
      wallTimeMs: options.wallTimeMs ?? clock,
      profile: { timezoneOffsetMin },
      parts: options.parts ?? {
        bodyFluid: {
          waterVolumeMl: volumeMl,
          waterDeficit: 0.4,
          sodiumPoolMmol: 1400,
          potassiumPoolMmol: 3000,
          ecfWaterMl,
          icfWaterMl,
          plasmaSodiumMmolL: 1400 / (ecfWaterMl / 1000),
          plasmaPotassiumMmolL: 4 * (20000 / icfWaterMl),
          plasmaOsmolalityMOsmKg: 8550 / (volumeMl / 1000),
          plasmaVolumeMl: ecfWaterMl / 4,
        },
      },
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

function waterLedgerMl(parts, cumulative) {
  return parts.bodyFluid.waterVolumeMl
    + parts.bladder.volumeMl
    + parts.stomach.waterVolumeMl
    + parts.smallIntestine.waterVolumeMl
    + (parts.colon?.residueWaterMl ?? 0)
    + cumulative.voidedMl
    + cumulative.sweatMl
    + cumulative.lungMl;
}

function addWaterLosses(cumulative, parts) {
  cumulative.voidedMl += parts.bladder.voidedMl;
  cumulative.sweatMl += parts.skin?.sweatVolumeMl ?? 0;
  cumulative.lungMl += parts.lungs?.respiratoryWaterLossMl ?? 0;
}

test('the ADH circadian parameters are calibrated design defaults with registered sources', () => {
  const url = new URL('../organs/human-organs/brain/hypothalamus-adh.parameters.json', import.meta.url);
  const data = JSON.parse(readFileSync(url, 'utf8'));
  const byId = new Map(data.parameters.map((entry) => [entry.id, entry]));
  const expected = {
    'hypothalamusAdh.timeConstantMin': 10,
    'hypothalamusAdh.deficitGain': 1,
    'hypothalamusAdh.volumeGain': 0.5,
    'hypothalamusAdh.relativeMinimum': 0,
    'hypothalamusAdh.relativeMaximum': 3,
    'hypothalamusAdh.circadianAmplitudeRelative': 0.5,
    'hypothalamusAdh.circadianPeakHour': 3.0,
    'hypothalamusAdh.osmoticThresholdMOsmKg': 284.3,
    'hypothalamusAdh.osmoticSlopeRelativePerMOsmKg': 0.15,
    'hypothalamusAdh.plasmaVolumeThresholdFraction': 0.08,
    'hypothalamusAdh.volumePlasmaGainRelative': 2.0,
    'hypothalamusAdh.referencePlasmaVolumeMl': 2500,
  };
  assert.deepEqual(Object.fromEntries(data.parameters.map((p) => [p.id, p.value])), expected);
  assert.equal(byId.get(amplitude).unit, '1');
  assert.equal(byId.get(amplitude).status, 'design');
  assert.equal(byId.get(amplitude).source, 'SRC-BEGLINGER-2017');
  assert.equal(byId.get(peakHour).unit, 'h');
  assert.equal(byId.get(peakHour).status, 'design');
  assert.equal(byId.get(peakHour).source, 'SRC-FORSLING-1998');
  assert.deepEqual(byId.get(amplitude).range, [0, 1]);
  assert.deepEqual(byId.get(peakHour).range, [0, 24]);
});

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

test('the default calibrated phase changes the ADH target, while missing, null or zero amplitude closes it', async (t) => {
  const f = fixture(t);
  const bodies = await Promise.all([
    f.boot(f.seed('default')),
    f.boot(f.seed('null-phase', { [amplitude]: 0.4, [peakHour]: null })),
    f.boot(f.seed('unknown-amplitude', { [amplitude]: null, [peakHour]: 2 })),
    f.boot(f.seed('zero-amplitude', { [amplitude]: 0, [peakHour]: 2 })),
  ]);
  const [base, ...others] = await f.tick(...bodies);
  const hour = 2 + 1 / 60;
  const offset = 0.5 * Math.cos((2 * Math.PI * (hour - 3)) / 24);
  const osmTerm = 0.15 * (8550 / (volumeMl / 1000) - 284.3);
  const expected = 1 + approach * (osmTerm + offset);
  assert.ok(Math.abs(base.hypothalamusAdh.relativeConcentration - expected) < 1e-12);
  const withoutOffset = 1 + approach * osmTerm;
  for (const p of others) {
    assert.ok(Math.abs(p.hypothalamusAdh.relativeConcentration - withoutOffset) < 1e-12);
  }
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

test('ADH heartbeat uses the calibrated cosine phase without reading sleep', (t) => {
  setWorkerParameterConfig({ profile: { timezoneOffsetMin: 0 } });
  t.after(() => setWorkerParameterConfig({}));

  function adhRound({ wallTimeMs, prev = adhInitialState, bodyFluid, blood } = {}) {
    let written;
    const readIds = [];
    adhHeartbeat({
      read: (partId) => {
        readIds.push(partId);
        if (partId === 'sleep') throw new Error('hypothalamusAdh must not read sleep');
        if (partId === 'hypothalamusAdh') return prev;
        if (partId === 'bodyFluid') return bodyFluid;
        if (partId === 'blood') return blood;
        return undefined;
      },
      wallTimeMs,
      dt: 60,
      write: (next) => { written = next; },
    });
    return { written, readIds };
  }

  const at = (hour, minute = 0) => Date.UTC(2026, 0, 2, hour, minute);
  assert.ok(Math.abs(adhRound({ wallTimeMs: at(3) }).written.relativeConcentration - (1 + approach * 0.5)) < 1e-12);
  assert.ok(Math.abs(adhRound({ wallTimeMs: at(15) }).written.relativeConcentration - (1 - approach * 0.5)) < 1e-12);
  assert.ok(Math.abs(adhRound({ wallTimeMs: at(23) }).written.relativeConcentration - (1 + approach * 0.25)) < 1e-12);

  const peak = adhRound({ wallTimeMs: at(3) }).written.relativeConcentration;
  const late = adhRound({ wallTimeMs: at(23) }).written.relativeConcentration;
  const trough = adhRound({ wallTimeMs: at(15) }).written.relativeConcentration;
  assert.ok(peak > late && late > 1 && 1 > trough);

  for (const wallTimeMs of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    const { written, readIds } = adhRound({ wallTimeMs });
    assert.equal(written.relativeConcentration, 1);
    assert.equal(readIds.includes('sleep'), false);
  }
  for (const wallTimeMs of [at(3), at(15), at(23)]) {
    const { readIds } = adhRound({
      wallTimeMs,
      bodyFluid: { waterDeficit: 0.2 },
      blood: { bloodVolumeMl: 4800 },
    });
    assert.equal(readIds.includes('sleep'), false);
    assert.ok(readIds.includes('bodyFluid'));
    assert.ok(readIds.includes('blood'));
  }
  for (const wallTimeMs of [at(3), at(15), at(23)]) {
    const a = adhRound({ wallTimeMs, bodyFluid: { waterDeficit: 0.1 }, blood: { bloodVolumeMl: 4900 } }).written;
    const b = adhRound({ wallTimeMs, bodyFluid: { waterDeficit: 0.1 }, blood: { bloodVolumeMl: 4900 } }).written;
    assert.deepEqual(a, b);
  }
});

test('a v3 archive freezes the calibrated defaults, and removing the keys falls back to the legacy ADH equation', async (t) => {
  const f = fixture(t);
  const creationPath = join(f.dir, 'adh-create.json');
  const statePath = join(f.dir, 'historic-v3.json');
  writeFileSync(creationPath, JSON.stringify({ schemaVersion: 1, scripts: [relative(f.dir, adhModulePath)] }));
  await createBody({ creationPath, statePath, now: f.now });
  const archived = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(archived.schemaVersion, 3);
  const data = Object.values(archived.bodyDefinition.parameterFiles).find((p) => Object.hasOwn(p, amplitude));
  assert.ok(data);
  assert.equal(data[amplitude], 0.5);
  assert.equal(data[peakHour], 3.0);
  archived.bodyDefinition.profile = {
    ...(archived.bodyDefinition.profile ?? {}),
    timezoneOffsetMin: 0,
  };

  const enabledPath = join(f.dir, 'frozen-enabled.json');
  writeFileSync(enabledPath, JSON.stringify(archived));
  const enabled = await f.boot(enabledPath);
  const [enabledParts] = await f.tick(enabled);
  const hour = 2 + 1 / 60;
  const expected = 1 + approach * 0.5 * Math.cos((2 * Math.PI * (hour - 3)) / 24);
  assert.ok(
    Math.abs(enabledParts.hypothalamusAdh.relativeConcentration - expected) < 1e-12,
    `actual ${enabledParts.hypothalamusAdh.relativeConcentration} expected ${expected}`,
  );

  delete data[amplitude];
  delete data[peakHour];
  writeFileSync(statePath, JSON.stringify(archived));
  const g = await f.boot(statePath);
  const [parts] = await f.tick(g);
  assert.deepEqual(parts.hypothalamusAdh, { relativeConcentration: 1 });
});

test('an isolated schema-v2 archive without frozen parameter files adopts the calibrated defaults', async (t) => {
  const f = fixture(t, { startAt: Date.UTC(2026, 0, 1, 2, 59) });
  const path = f.seed('v2-defaults', undefined, 0, {
    parts: {
      bodyFluid: { waterVolumeMl: 30000, waterDeficit: 0 },
      sleep: { sleeping: true, sleepPressureMm: 80 },
    },
  });
  const g = await f.boot(path);
  const [parts] = await f.tick(g);
  const expectedAdh = 1 + approach * (0.15 * (285 - 284.3) + 0.5);
  assert.ok(Math.abs(parts.hypothalamusAdh.relativeConcentration - expectedAdh) < 1e-12);
  const expectedGfr = 100 * (1 - 0.165);
  assert.ok(Math.abs(parts.blood.gfrMlMin - expectedGfr) < 1e-9);
});

test('invalid active profile inputs are rejected before any round is run', async (t) => {
  const f = fixture(t);
  for (const [params, field] of [
    [{ [amplitude]: -0.1, [peakHour]: 2 }, /hypothalamusAdh\.circadianAmplitudeRelative/u],
    [{ [amplitude]: 0.4, [peakHour]: 24 }, /hypothalamusAdh\.circadianPeakHour/u],
    [{ [gfrAmplitude]: -0.1 }, /blood\.gfrCircadianAmplitudeRelative/u],
    [{ [gfrAmplitude]: 1.1 }, /blood\.gfrCircadianAmplitudeRelative/u],
    [{ [gfrPeakHour]: 24 }, /blood\.gfrCircadianPeakHour/u],
  ]) {
    const path = f.seed('invalid-' + JSON.stringify(Object.values(params)), params);
    const original = readFileSync(path, 'utf8');
    await assert.rejects(f.open(path).ready, field);
    assert.equal(readFileSync(path, 'utf8'), original);
  }
});

test('the default circadian phase at 03:00 lowers urine and urgency relative to the 15:00 trough over one hour', async (t) => {
  const atThree = fixture(t, { startAt: Date.UTC(2026, 0, 1, 2, 59) });
  const atFifteen = fixture(t, { startAt: Date.UTC(2026, 0, 1, 14, 59) });
  const initialMl = 30000;
  const parts = { bodyFluid: { waterVolumeMl: initialMl, waterDeficit: 0 } };
  const peakPath = atThree.seed('phase-03', undefined, 0, { parts });
  const troughPath = atFifteen.seed('phase-15', undefined, 0, { parts });
  const [peak, trough] = await Promise.all([atThree.boot(peakPath), atFifteen.boot(troughPath)]);
  let peakParts;
  let troughParts;
  for (let round = 1; round <= 60; round++) {
    peakParts = (await atThree.tick(peak))[0];
    troughParts = (await atFifteen.tick(trough))[0];
  }
  assert.ok(peakParts.hypothalamusAdh.relativeConcentration > troughParts.hypothalamusAdh.relativeConcentration);
  assert.ok(peakParts.kidney.urineProductionRequestMl < troughParts.kidney.urineProductionRequestMl);
  assert.ok(peakParts.bladder.volumeMl < troughParts.bladder.volumeMl);
  assert.ok(peakParts.interoception.urinaryUrgency < troughParts.interoception.urinaryUrgency);
  const durationHours = 1;
  t.diagnostic(JSON.stringify({
    durationHours,
    phase03EndAdh: peakParts.hypothalamusAdh.relativeConcentration,
    phase15EndAdh: troughParts.hypothalamusAdh.relativeConcentration,
    phase03UrineMl: peakParts.bladder.volumeMl,
    phase15UrineMl: troughParts.bladder.volumeMl,
    phase03UrineRateMlH: peakParts.bladder.volumeMl / durationHours,
    phase15UrineRateMlH: troughParts.bladder.volumeMl / durationHours,
    phase03UrgencyMm: peakParts.interoception.urinaryUrgency,
    phase15UrgencyMm: troughParts.interoception.urinaryUrgency,
  }));
});

test('explicit null or zero parameter overrides close the sleep-gated GFR circadian leg', async (t) => {
  const f = fixture(t, { startAt: Date.UTC(2026, 0, 1, 2, 59) });
  const parts = {
    bodyFluid: { waterVolumeMl: 30000, waterDeficit: 0 },
    sleep: { sleeping: true, sleepPressureMm: 80 },
  };
  const bodies = await Promise.all([
    f.boot(f.seed('gfr-default', noNaturalWake, 0, { parts })),
    f.boot(f.seed('gfr-zero', { [gfrAmplitude]: 0, ...noNaturalWake }, 0, { parts })),
    f.boot(f.seed('gfr-null-amplitude', { [gfrAmplitude]: null, ...noNaturalWake }, 0, { parts })),
    f.boot(f.seed('gfr-null-peak', { [gfrAmplitude]: 0.2, [gfrPeakHour]: null, ...noNaturalWake }, 0, { parts })),
  ]);
  const [base, zero, nullAmplitude, nullPeak] = await Promise.all(bodies.map(async (g) => (await f.tick(g))[0]));
  assert.ok(Math.abs(base.blood.gfrMlMin - 83.5) < 1e-9);
  for (const partsAfter of [zero, nullAmplitude, nullPeak]) {
    assert.ok(Math.abs(partsAfter.blood.gfrMlMin - 100) < 1e-9);
  }
});

test('eight hours of sleeping at night produce less urine and lower urgency than eight hours of daytime wakefulness', async (t) => {
  const nightFixture = fixture(t, { startAt: Date.UTC(2026, 0, 1, 22, 59) });
  const dayFixture = fixture(t, { startAt: Date.UTC(2026, 0, 1, 6, 59) });
  const initialMl = 30000;
  const nightPath = nightFixture.seed('night-sleep', noNaturalWake, 0, {
    parts: { bodyFluid: { waterVolumeMl: initialMl, waterDeficit: 0 } },
  });
  const dayPath = dayFixture.seed('day-awake', undefined, 0, {
    parts: { bodyFluid: { waterVolumeMl: initialMl, waterDeficit: 0 } },
  });
  const [night, day] = await Promise.all([nightFixture.boot(nightPath), dayFixture.boot(dayPath)]);
  assert.equal(night.submitAction({ id: 'night-sleep-1', type: 'sleep' }).statusCode, 202);

  const nightLosses = { voidedMl: 0, sweatMl: 0, lungMl: 0 };
  const dayLosses = { voidedMl: 0, sweatMl: 0, lungMl: 0 };
  let nightSleptRounds = 0;
  let nightParts;
  let dayParts;
  let maxNightResidual = 0;
  let maxDayResidual = 0;
  for (let round = 1; round <= 480; round++) {
    nightParts = (await nightFixture.tick(night))[0];
    dayParts = (await dayFixture.tick(day))[0];
    if (nightParts.sleep.sleeping) nightSleptRounds += 1;
    addWaterLosses(nightLosses, nightParts);
    addWaterLosses(dayLosses, dayParts);
    const nightResidual = waterLedgerMl(nightParts, nightLosses) - initialMl;
    const dayResidual = waterLedgerMl(dayParts, dayLosses) - initialMl;
    maxNightResidual = Math.max(maxNightResidual, Math.abs(nightResidual));
    maxDayResidual = Math.max(maxDayResidual, Math.abs(dayResidual));
  }

  assert.equal(nightSleptRounds, 480, 'night body must remain asleep for the eight-hour window');
  assert.ok(maxNightResidual <= 1e-6, `night water ledger residual ${maxNightResidual} mL`);
  assert.ok(maxDayResidual <= 1e-6, `day water ledger residual ${maxDayResidual} mL`);

  const nightUrineMl = nightParts.bladder.volumeMl + nightLosses.voidedMl;
  const dayUrineMl = dayParts.bladder.volumeMl + dayLosses.voidedMl;
  assert.ok(nightUrineMl < dayUrineMl, `night ${nightUrineMl} mL must be below day ${dayUrineMl} mL`);
  assert.ok(nightParts.hypothalamusAdh.relativeConcentration > dayParts.hypothalamusAdh.relativeConcentration);
  assert.ok(nightParts.interoception.urinaryUrgency < dayParts.interoception.urinaryUrgency);
  assert.ok(Math.abs(nightParts.sleep.sleepPressureMm - 0) < 1e-12);
  const durationHours = 8;
  t.diagnostic(JSON.stringify({
    durationHours,
    nightSleptRounds,
    nightTotalUrineMl: nightUrineMl,
    nightUrineRateMlH: nightUrineMl / durationHours,
    dayTotalUrineMl: dayUrineMl,
    dayUrineRateMlH: dayUrineMl / durationHours,
    nightToDayUrineRatio: nightUrineMl / dayUrineMl,
    nightEndAdh: nightParts.hypothalamusAdh.relativeConcentration,
    dayEndAdh: dayParts.hypothalamusAdh.relativeConcentration,
    nightEndUrgencyMm: nightParts.interoception.urinaryUrgency,
    dayEndUrgencyMm: dayParts.interoception.urinaryUrgency,
  }));
});

test('a sleep-deprived night produces more urine than the same sleeping night', async (t) => {
  const f = fixture(t, { startAt: Date.UTC(2026, 0, 1, 22, 59) });
  const initialMl = 30000;
  const sleepPath = f.seed('sleep-night', noNaturalWake, 0, {
    parts: { bodyFluid: { waterVolumeMl: initialMl, waterDeficit: 0 } },
  });
  const awakePath = f.seed('sleep-deprived-night', noNaturalWake, 0, {
    parts: { bodyFluid: { waterVolumeMl: initialMl, waterDeficit: 0 } },
  });
  const [sleeper, awake] = await Promise.all([f.boot(sleepPath), f.boot(awakePath)]);
  assert.equal(sleeper.submitAction({ id: 'sleep-night-1', type: 'sleep' }).statusCode, 202);

  const sleepLosses = { voidedMl: 0, sweatMl: 0, lungMl: 0 };
  const awakeLosses = { voidedMl: 0, sweatMl: 0, lungMl: 0 };
  let sleptRounds = 0;
  let sleepParts;
  let awakeParts;
  for (let round = 1; round <= 480; round++) {
    [sleepParts, awakeParts] = await f.tick(sleeper, awake);
    if (sleepParts.sleep.sleeping) sleptRounds += 1;
    addWaterLosses(sleepLosses, sleepParts);
    addWaterLosses(awakeLosses, awakeParts);
    assert.ok(
      Math.abs(waterLedgerMl(sleepParts, sleepLosses) - initialMl) <= 1e-6,
      `sleep ledger round ${round}`,
    );
    assert.ok(
      Math.abs(waterLedgerMl(awakeParts, awakeLosses) - initialMl) <= 1e-6,
      `awake ledger round ${round}`,
    );
  }

  const sleepUrineMl = sleepParts.bladder.volumeMl + sleepLosses.voidedMl;
  const awakeUrineMl = awakeParts.bladder.volumeMl + awakeLosses.voidedMl;
  assert.equal(sleptRounds, 480);
  assert.equal(awakeParts.sleep.sleeping, false, 'the deprivation arm must stay awake');
  assert.ok(sleepUrineMl < awakeUrineMl, `sleep ${sleepUrineMl} mL must be below deprivation ${awakeUrineMl} mL`);
  const ratio = awakeUrineMl / sleepUrineMl;
  assert.ok(ratio > 1.02 && ratio < 1.3, `sleep-deprivation ratio ${ratio}`);
  const durationHours = 8;
  t.diagnostic(JSON.stringify({
    durationHours,
    sleepNightUrineMl: sleepUrineMl,
    sleepNightUrineRateMlH: sleepUrineMl / durationHours,
    sleepDeprivedNightUrineMl: awakeUrineMl,
    sleepDeprivedNightUrineRateMlH: awakeUrineMl / durationHours,
    sleepDeprivedToSleepRatio: ratio,
    endAdhSleep: sleepParts.hypothalamusAdh.relativeConcentration,
    endAdhSleepDeprived: awakeParts.hypothalamusAdh.relativeConcentration,
    endGfrSleep: sleepParts.blood.gfrMlMin,
    endGfrSleepDeprived: awakeParts.blood.gfrMlMin,
  }));
});

test('sleep-gated GFR uses round-start sleep and wakes with a one-round lag', async (t) => {
  const f = fixture(t, { startAt: Date.UTC(2026, 0, 1, 2, 59) });
  const path = f.seed('snapshot', noNaturalWake, 0, {
    parts: {
      bodyFluid: { waterVolumeMl: 30000, waterDeficit: 0 },
      sleep: { sleeping: false, sleepPressureMm: 80 },
    },
  });
  const g = await f.boot(path);
  assert.equal(g.submitAction({ id: 'snap-sleep', type: 'sleep' }).statusCode, 202);

  const [round1] = await f.tick(g);
  assert.equal(round1.sleep.sleeping, true, 'sleep action settles in round 1');
  assert.ok(Math.abs(round1.blood.gfrMlMin - 100) < 1e-9, 'round 1 blood uses round-start awake');

  const [round2] = await f.tick(g);
  const hour2 = 3 + 1 / 60;
  const factor2 = 1 - 0.165 * Math.cos((2 * Math.PI * (hour2 - 3)) / 24);
  assert.ok(Math.abs(round2.blood.gfrMlMin - 100 * factor2) < 1e-9, 'round 2 reads sleeping from round 1');

  assert.equal(g.submitAction({ id: 'snap-wake', type: 'wake_up' }).statusCode, 202);
  const [round3] = await f.tick(g);
  assert.equal(round3.sleep.sleeping, false, 'wake_up action settles in round 3');
  const hour3 = 3 + 2 / 60;
  const factor3 = 1 - 0.165 * Math.cos((2 * Math.PI * (hour3 - 3)) / 24);
  const ratio3 = round3.blood.bloodVolumeMl / 5000;
  assert.ok(Math.abs(round3.blood.gfrMlMin - 100 * ratio3 * factor3) < 1e-9);

  const [round4] = await f.tick(g);
  const ratio4 = round4.blood.bloodVolumeMl / 5000;
  assert.ok(Math.abs(round4.blood.gfrMlMin - 100 * ratio4) < 1e-9, 'round 4 is awake after the lag');
  t.diagnostic(JSON.stringify({
    round1Gfr: round1.blood.gfrMlMin,
    round2Gfr: round2.blood.gfrMlMin,
    round3Gfr: round3.blood.gfrMlMin,
    round4Gfr: round4.blood.gfrMlMin,
  }));
});

test('sleeping at local 15:00 follows the design cosine trough factor of 1.165', async (t) => {
  const f = fixture(t, { startAt: Date.UTC(2026, 0, 1, 14, 59) });
  const path = f.seed('sleeping-afternoon', noNaturalWake, 0, {
    parts: {
      bodyFluid: { waterVolumeMl: 30000, waterDeficit: 0 },
      sleep: { sleeping: true, sleepPressureMm: 80 },
    },
  });
  const g = await f.boot(path);
  const [parts] = await f.tick(g);
  assert.ok(Math.abs(parts.blood.gfrMlMin - 116.5) < 1e-9);
  t.diagnostic(JSON.stringify({
    localHour: 15,
    sleepingGfrMlMin: parts.blood.gfrMlMin,
    note: 'design cosine trough during sleep, not a sleep-suppression target',
  }));
});

test('night urine crosses the urinary important-wake threshold later when the calibrated circadian legs are enabled', async (t) => {
  const f = fixture(t, { startAt: Date.UTC(2026, 0, 1, 22, 59) });
  const parts = {
    bodyFluid: { waterVolumeMl: 30000, waterDeficit: 0 },
    bladder: { volumeMl: 200, voidedMl: 0, voluntaryVoidedMl: 0, involuntaryVoidedMl: 0 },
  };
  const legacyPath = f.seed('wake-legacy', {
    [amplitude]: 0,
    [gfrAmplitude]: 0,
    ...noNaturalWake,
  }, 0, { parts });
  const defaultPath = f.seed('wake-default', noNaturalWake, 0, { parts });
  const [legacy, calibrated] = await Promise.all([f.boot(legacyPath), f.boot(defaultPath)]);
  for (const g of [legacy, calibrated]) {
    assert.equal(g.submitAction({ id: 'wake-sleep', type: 'sleep' }).statusCode, 202);
  }

  let legacyWakeRound = null;
  let legacyWakeUrgency = null;
  let legacyWakeBladder = null;
  let legacySleptRounds = 0;
  let calibratedImportant = false;
  let calibratedSleptRounds = 0;
  let calibratedPeakUrgency = 0;
  for (let round = 1; round <= 480; round++) {
    const legacyBefore = legacy.getState().parts;
    const calibratedBefore = calibrated.getState().parts;
    const [afterLegacy, afterCalibrated] = await f.tick(legacy, calibrated);
    if (afterLegacy.sleep.sleeping) legacySleptRounds += 1;
    if (afterCalibrated.sleep.sleeping) calibratedSleptRounds += 1;
    calibratedPeakUrgency = Math.max(calibratedPeakUrgency, afterCalibrated.interoception.urinaryUrgency);
    if (afterLegacy.sleep.wakeEvent === 'important' && legacyWakeRound === null) {
      assert.equal(legacyBefore.sleep.sleeping, true, 'important wake requires prior sleeping');
      assert.ok(legacyBefore.interoception.urinaryUrgency >= 92, 'important wake requires urgency at or above 92 mm');
      legacyWakeRound = round;
      legacyWakeUrgency = legacyBefore.interoception.urinaryUrgency;
      legacyWakeBladder = legacyBefore.bladder.volumeMl;
    }
    if (afterCalibrated.sleep.wakeEvent === 'important') {
      calibratedImportant = true;
      assert.equal(calibratedBefore.sleep.sleeping, true);
      assert.ok(calibratedBefore.interoception.urinaryUrgency >= 92);
    }
  }

  assert.ok(legacyWakeRound !== null && legacyWakeRound < 480, 'legacy night must cross the threshold within eight hours');
  assert.ok(legacyWakeUrgency >= 92 && legacyWakeUrgency < 100);
  assert.ok(legacyWakeBladder >= 377.204, '92 mm corresponds to at least 377.2 mL at 410 mL reference');
  assert.equal(calibratedImportant, false, 'calibrated night should stay below the important-wake threshold');
  assert.equal(calibratedSleptRounds, 480);
  assert.ok(calibratedPeakUrgency < 92, `calibrated peak urgency ${calibratedPeakUrgency} mm must stay below 92 mm`);
  assert.ok(legacySleptRounds < 480);
  t.diagnostic(JSON.stringify({
    initialBladderMl: 200,
    importantThresholdMm: 92,
    importantThresholdMl: 0.92 * 410,
    legacyFirstImportantWakeRound: legacyWakeRound,
    legacyUrgencyAtWakeMm: legacyWakeUrgency,
    legacyBladderAtWakeMl: legacyWakeBladder,
    legacySleptRounds,
    calibratedSleptRounds,
    calibratedImportantWake: calibratedImportant,
    calibratedPeakUrgencyMm: calibratedPeakUrgency,
  }));
});
