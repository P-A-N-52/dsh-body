import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readManifest } from '../gateway/config.js';
import { makeTempDir } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const expectedRootScriptCount = readManifest(join(root, 'body-modules.json')).scripts.length;

test('water replay reports the one-round action lag', () => {
  const output = execFileSync(process.execPath, ['tools/replay.mjs', 'scenarios/m1-water-240.json'], {
    cwd: root,
    encoding: 'utf8',
  });
  const result = JSON.parse(output);
  assert.equal(result.scenario, 'm1-water-240');
  assert.equal(result.actionLagRounds, 1);
  assert.equal(result.observations[0].simMin, 0);
  assert.equal(result.observations[0]['stomach.volumeMl'], 35);
  const atFive = result.observations.find((entry) => entry.simMin === 5);
  assert.ok(atFive['stomach.volumeMl'] > 35);
});

test('cola replay records energy intake and the design interoception readout', () => {
  const output = execFileSync(process.execPath, ['tools/replay.mjs', 'scenarios/p1-cola-330.json'], {
    cwd: root,
    encoding: 'utf8',
  });
  const result = JSON.parse(output);
  assert.equal(result.scenario, 'p1-cola-330');
  assert.equal(result.actionLagRounds, 1);

  const start = result.observations.find((entry) => entry.simMin === 0);
  assert.equal(start['stomach.volumeMl'], 0);
  assert.equal(start['interoception.hunger'], 50);
  assert.equal(start['interoception.fullness'], 0);

  const atFive = result.observations.find((entry) => entry.simMin === 5);
  assert.ok(atFive['stomach.volumeMl'] > 0);
  assert.ok(atFive['stomach.energyKcal'] > 0);
  assert.ok(atFive['stomachGhrelin.relativeConcentration'] < 0.55);
  assert.ok(atFive['stomachGhrelin.relativeConcentration'] > 0.2);
  assert.ok(atFive['interoception.hunger'] < 50);
  assert.ok(atFive['interoception.fullness'] > 0);

  const atNinety = result.observations.find((entry) => entry.simMin === 90);
  assert.ok(
    atNinety['stomachGhrelin.relativeConcentration'] > atFive['stomachGhrelin.relativeConcentration'],
    'ghrelin should recover as distension and nutrient exposure fade',
  );
});

test('manifest replay runs the full 46-script water scenario without fatal operation errors', () => {
  const output = execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/m1-water-240.json'],
    { cwd: root, encoding: 'utf8' },
  );
  const result = JSON.parse(output);
  assert.equal(result.scenario, 'm1-water-240');
  assert.equal(result.actionLagRounds, 1);
  assert.deepEqual(result.manifest, { path: 'body-modules.json', scriptCount: expectedRootScriptCount });

  const start = result.observations.find((entry) => entry.simMin === 0);
  const atThirty = result.observations.find((entry) => entry.simMin === 30);
  const atNinety = result.observations.find((entry) => entry.simMin === 90);
  assert.equal(start['stomach.volumeMl'], 35);
  assert.ok(atThirty['bodyFluid.waterVolumeMl'] > start['bodyFluid.waterVolumeMl']);
  assert.ok(atNinety['bodyFluid.waterVolumeMl'] > start['bodyFluid.waterVolumeMl']);
  for (const entry of result.observations) {
    assert.ok(
      entry['thermoregulation.coreTemperatureC'] >= 36.5
        && entry['thermoregulation.coreTemperatureC'] <= 37.5,
      `expected coreTemperatureC near 37°C at simMin ${entry.simMin}, got ${entry['thermoregulation.coreTemperatureC']}`,
    );
  }
});

test('manifest replay defaults --manifest with no path to body-modules.json on the cola scenario', () => {
  const output = execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'scenarios/p1-cola-330.json'],
    { cwd: root, encoding: 'utf8' },
  );
  const result = JSON.parse(output);
  assert.equal(result.scenario, 'p1-cola-330');
  assert.equal(result.actionLagRounds, 1);
  assert.deepEqual(result.manifest, { path: 'body-modules.json', scriptCount: expectedRootScriptCount });

  const start = result.observations.find((entry) => entry.simMin === 0);
  const atNinety = result.observations.find((entry) => entry.simMin === 90);
  assert.equal(start['stomach.volumeMl'], 0);
  assert.ok(atNinety['bodyFluid.waterVolumeMl'] > start['bodyFluid.waterVolumeMl']);
  for (const entry of result.observations) {
    assert.ok(
      entry['thermoregulation.coreTemperatureC'] >= 36.5
        && entry['thermoregulation.coreTemperatureC'] <= 37.5,
      `expected coreTemperatureC near 37°C at simMin ${entry.simMin}, got ${entry['thermoregulation.coreTemperatureC']}`,
    );
  }
});

test('manifest replay exposes the same frozen thermal preset to an independent heartbeat', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, 'manifest.json');
  const scenario = join(dir, 'scenario.json');
  writeFileSync(manifest, JSON.stringify({
    scripts: [{ path: './thermal.mjs', inject: {} }],
    thermalDefaults: { 'thermoregulation.setpointC': 32, 'thermoregulation.normalCoreMaxC': 32.75 },
  }));
  writeFileSync(scenario, JSON.stringify({
    id: 'thermal', protocol: { actions: [] },
    observe: { atMin: [1], signals: ['report.upperMarginC', 'report.ambientComfortMaxC'] },
  }));
  writeFileSync(join(dir, 'thermal.mjs'), `
    export const id = 'report';
    export const initialState = { upperMarginC: null, ambientComfortMaxC: null };
    export const fields = {
      upperMarginC: { unit: '°C', mode: 'absolute' }, ambientComfortMaxC: { unit: '°C', mode: 'absolute' },
    };
    export function heartbeat(io) {
      const config = io.getThermalProfile();
      if (!Object.isFrozen(config)) throw new Error('mutable thermal config');
      io.write({ upperMarginC: config.normalCoreMaxC - config.baselineCoreC,
        ambientComfortMaxC: config.ambientComfortMaxC });
    }
  `);
  const result = JSON.parse(execFileSync(process.execPath, ['tools/replay.mjs', '--manifest', manifest, scenario], {
    cwd: root, encoding: 'utf8',
  }));
  assert.deepEqual(result.observations[1], {
    simMin: 1, 'report.upperMarginC': 0.75, 'report.ambientComfortMaxC': null,
  });
});

test('replay preserves legacy output shape when new clock and individual options are omitted', () => {
  const legacy = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', 'scenarios/m1-water-240.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  assert.equal(Object.hasOwn(legacy, 'replayConfig'), false);

  const manifest = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/m1-water-240.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  assert.equal(Object.hasOwn(manifest, 'replayConfig'), false);
});

test('manifest replay supports explicit --start-time, --timezone, --profile, and --parameters', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scenarioPath = join(dir, 'circadian.json');
  writeFileSync(scenarioPath, JSON.stringify({
    id: 'circadian-check',
    protocol: { actions: [] },
    observe: {
      atMin: [60],
      signals: ['pineal.melatoninRelative', 'bodyFluid.waterVolumeMl', 'bodyComposition.weightKg'],
    },
  }));

  const night = JSON.parse(execFileSync(
    process.execPath,
    [
      'tools/replay.mjs',
      '--manifest',
      'body-modules.json',
      '--start-time', '2026-12-08T03:00:00+08:00',
      '--timezone', 'Asia/Shanghai',
      scenarioPath,
    ],
    { cwd: root, encoding: 'utf8' },
  ));
  const afternoon = JSON.parse(execFileSync(
    process.execPath,
    [
      'tools/replay.mjs',
      '--manifest',
      'body-modules.json',
      '--start-time', '2026-12-08T14:00:00+08:00',
      '--timezone', '+08:00',
      scenarioPath,
    ],
    { cwd: root, encoding: 'utf8' },
  ));

  assert.equal(night.replayConfig.timezoneOffsetMin, 480);
  assert.equal(afternoon.replayConfig.timezoneOffsetMin, 480);
  const nightMelatonin = night.observations.find((o) => o.simMin === 60)['pineal.melatoninRelative'];
  const afternoonMelatonin = afternoon.observations.find((o) => o.simMin === 60)['pineal.melatoninRelative'];
  assert.ok(
    nightMelatonin > afternoonMelatonin + 0.3,
    `expected 03:00 melatonin (${nightMelatonin}) >> 14:00 melatonin (${afternoonMelatonin})`,
  );

  // Explicit --profile and --parameters apply to the replayed worker.
  const lighterShifted = JSON.parse(execFileSync(
    process.execPath,
    [
      'tools/replay.mjs',
      '--manifest',
      'body-modules.json',
      '--start-time', '2026-12-08T14:00:00+08:00',
      '--profile', JSON.stringify({ weightKg: 55, heightCm: 162 }),
      '--parameters', JSON.stringify({ 'pineal.phaseShiftHours': 12 }),
      scenarioPath,
    ],
    { cwd: root, encoding: 'utf8' },
  ));
  assert.equal(lighterShifted.replayConfig.profile.weightKg, 55);
  assert.equal(lighterShifted.replayConfig.parameters['pineal.phaseShiftHours'], 12);
  const defaultBody = afternoon.observations.find((o) => o.simMin === 60);
  const lighterBody = lighterShifted.observations.find((o) => o.simMin === 60);
  assert.ok(
    lighterBody['bodyFluid.waterVolumeMl'] < defaultBody['bodyFluid.waterVolumeMl'],
    'lighter profile weightKg should reduce scaled bodyFluid waterVolumeMl',
  );
  assert.equal(lighterBody['bodyComposition.weightKg'], 55);
  assert.ok(
    lighterBody['pineal.melatoninRelative'] > afternoonMelatonin + 0.3,
    'phaseShiftHours=12 should shift 14:00 melatonin toward nocturnal levels',
  );

  // Naive start-time without timezone fails explicitly.
  assert.throws(
    () => execFileSync(
      process.execPath,
      ['tools/replay.mjs', '--manifest', '--start-time', '2026-12-08T08:00:00', scenarioPath],
      { cwd: root, encoding: 'utf8', stdio: 'pipe' },
    ),
    /timezone/i,
  );
});

test('manifest replay runs regular vs lactose-free breakfast scenarios with identical GI, hydration, and sleep trajectories', () => {
  const regular = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/breakfast-regular-milk.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  const lactoseFree = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/breakfast-lactose-free-milk.json'],
    { cwd: root, encoding: 'utf8' },
  ));

  assert.equal(regular.scenario, 'breakfast-regular-milk');
  assert.equal(lactoseFree.scenario, 'breakfast-lactose-free-milk');
  assert.equal(regular.replayConfig.timezoneOffsetMin, 480);
  assert.equal(regular.replayConfig.startWallTimeMs, Date.parse('2026-12-08T08:00:00+08:00'));
  assert.deepEqual(lactoseFree.observations, regular.observations);

  const atTen = regular.observations.find((o) => o.simMin === 10);
  const atThirty = regular.observations.find((o) => o.simMin === 30);
  const atSixty = regular.observations.find((o) => o.simMin === 60);
  assert.ok(atTen['stomach.volumeMl'] > 0 && atTen['stomach.volumeMl'] <= 430);
  assert.ok(atTen['stomach.energyKcal'] > 0 && atTen['stomach.energyKcal'] <= 375);
  assert.ok(atTen['stomach.carbohydrateG'] > 0 && atTen['stomach.carbohydrateG'] <= 37);
  // Drink water (250 mL) enters stomach waterVolumeMl without double-counting food volume or moisture.
  assert.ok(atTen['stomach.waterVolumeMl'] > 0 && atTen['stomach.waterVolumeMl'] <= 250);
  assert.ok(atSixty['smallIntestine.absorbedWaterMl'] > 0);
  assert.ok(atSixty['smallIntestine.absorbedCarbohydrateG'] > 0);
  assert.ok(atSixty['bodyFluid.waterVolumeMl'] > atThirty['bodyFluid.waterVolumeMl']);
});

test('manifest replay consumes m6-standard-meal-75g.json across all 15 timestamps and 16 observe signals', () => {
  const m6Replay = JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', 'scenarios/m6-standard-meal-75g.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  const scenario = JSON.parse(readFileSync(join(root, 'scenarios/m6-standard-meal-75g.json'), 'utf8'));
  assert.equal(m6Replay.scenario, 'm6-standard-meal-75g');
  assert.deepEqual(m6Replay.observations.map((o) => o.simMin), scenario.observe.atMin);
  for (const point of m6Replay.observations) {
    for (const signal of scenario.observe.signals) {
      assert.equal(typeof point[signal], 'number', `${signal} at simMin=${point.simMin} must be finite`);
      assert.equal(Number.isFinite(point[signal]), true, `${signal} at simMin=${point.simMin} must be finite`);
    }
  }
});
