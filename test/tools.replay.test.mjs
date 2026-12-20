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

test('dsh-ny2: replay rejects out-of-window atMin, invalid baseline keys, and bad --signals flags in both modes', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const writeScenario = (name, scenario) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(scenario));
    return p;
  };
  const runReplay = (args) => execFileSync(
    process.execPath,
    ['tools/replay.mjs', ...args],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' },
  );

  // 1. Out-of-window / invalid atMin rejected in both legacy and manifest modes
  for (const badAtMin of [-1, 10, 15, 1.5]) {
    const sPath = writeScenario(`bad-atmin-${String(badAtMin)}.json`, {
      id: 'bad-atmin',
      protocol: { actions: [{ atMin: badAtMin, type: 'drink', volumeMl: 100 }] },
      observe: { atMin: [5, 10], signals: ['stomach.volumeMl'] },
    });
    assert.throws(() => runReplay([sPath]), /atMin|integer/i, `legacy atMin=${badAtMin}`);
    assert.throws(() => runReplay(['--manifest', sPath]), /atMin|integer/i, `manifest atMin=${badAtMin}`);
  }

  // 2. applyBaseline rejects 3-segment paths, 1-segment paths, unloaded parts, undeclared fields, and non-object baseline
  for (const [label, baseline] of [
    ['three-part', { 'climate.bed.inBed': true }],
    ['one-part', { stomach: 1 }],
    ['empty-segment', { '.volumeMl': 1 }],
    ['unknown-part', { nonexistentPart: { a: 1 } }],
    ['unknown-part-ref', { 'nonexistentPart.field': 1 }],
    ['undeclared-field', { 'stomach.madeUpField': 10 }],
    ['non-object', ['stomach.volumeMl']],
  ]) {
    const sPath = writeScenario(`bad-baseline-${label}.json`, {
      id: `bad-baseline-${label}`,
      baseline,
      protocol: { actions: [] },
      observe: { atMin: [1], signals: ['stomach.volumeMl'] },
    });
    assert.throws(() => runReplay(['--manifest', sPath]), /baseline/i, `manifest baseline=${label}`);
  }
  const legacyBadBaseline = writeScenario('legacy-bad-baseline.json', {
    id: 'legacy-bad-baseline',
    baseline: { 'glucose.concentrationMgDl': 90 },
    protocol: { actions: [] },
    observe: { atMin: [1], signals: ['stomach.volumeMl'] },
  });
  assert.throws(() => runReplay([legacyBadBaseline]), /unloaded part "glucose"/i);

  // 3. --signals flag validation & legacy support
  assert.throws(() => runReplay(['--signals']), /requires a value/i);
  assert.throws(() => runReplay(['--signals=', 'scenarios/m1-water-240.json']), /at least one/i);
  assert.throws(
    () => runReplay(['--signals', 'glucose.concentrationMgDl', 'scenarios/m1-water-240.json']),
    /--manifest/i,
  );
  assert.throws(
    () => runReplay(['--manifest', '--signals', 'stomach.noSuchField', 'scenarios/m1-water-240.json']),
    /undeclared field "noSuchField"/i,
  );

  const legacyWithSignals = JSON.parse(
    runReplay(['--signals', 'stomachGhrelin.relativeConcentration,interoception.hunger', 'scenarios/m1-water-240.json']),
  );
  assert.equal(typeof legacyWithSignals.observations[0]['stomachGhrelin.relativeConcentration'], 'number');
  assert.equal(legacyWithSignals.observations[0]['interoception.hunger'], 50);

  const manifestWithSignals = JSON.parse(
    runReplay(['--manifest', '--signals', 'sleep.sleepPressureMm', 'scenarios/m1-water-240.json']),
  );
  assert.equal(typeof manifestWithSignals.observations[0]['sleep.sleepPressureMm'], 'number');
});

test('dsh-ny2: replay expands items/description deterministically, validates direct intake, passes through non-intake, and rejects silent drops', (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const writeScenario = (name, scenario) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(scenario));
    return p;
  };
  const runManifest = (sPath) => JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', sPath],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' },
  ));

  // Valid items[] & deterministic description combo expansion + non-intake passthrough
  const comboPath = writeScenario('combo-and-env.json', {
    id: 'combo-and-env',
    protocol: {
      actions: [
        { atMin: 0, type: 'set_environment', op: 'set_exposure', environment: 'outdoor_sheltered', customNote: 'ok' },
        { atMin: 0, type: 'eat', items: [{ presetId: 'steamed_rice_bowl_150g' }, { presetId: 'whole_milk_250ml' }] },
        { atMin: 2, type: 'eat', description: '吃了二两面加一个水煮蛋配一杯豆浆' },
      ],
    },
    observe: {
      atMin: [5, 15],
      signals: ['stomach.carbohydrateG', 'smallIntestine.lactoseG', 'climate.exposure'],
    },
  });
  const comboRes = runManifest(comboPath);
  const atFive = comboRes.observations.find((o) => o.simMin === 5);
  const atFifteen = comboRes.observations.find((o) => o.simMin === 15);
  assert.ok(atFive['stomach.carbohydrateG'] > 40);
  assert.ok(atFifteen['stomach.carbohydrateG'] > 100);
  assert.ok(atFive['smallIntestine.lactoseG'] > 0);
  assert.equal(atFive['climate.exposure']?.environment, 'outdoor_sheltered');

  // Silent-swallow failure cases
  const badActions = [
    ['orphan-modifier', { atMin: 0, type: 'eat', portionScale: 1.5 }],
    ['conflicting-override', { atMin: 0, type: 'eat', presetId: 'steamed_rice_bowl_150g', energyKcal: 999 }],
    ['unknown-catalog-key', { atMin: 0, type: 'eat', presetId: 'steamed_rice_bowl_150g', scale: 2 }],
    ['non-intake-with-preset', { atMin: 0, type: 'exercise', intensity: 0.5, durationMin: 10, presetId: 'steamed_rice_bowl_150g' }],
    ['unknown-description', { atMin: 0, type: 'eat', description: '一碗看不见的红烧肉' }],
    ['bad-direct-eat', { atMin: 0, type: 'eat', volumeMl: 0, energyKcal: 100, mealKind: 'solid' }],
    ['unknown-direct-key', { atMin: 0, type: 'eat', volumeMl: 200, energyKcal: 100, carbG: 20, mealKind: 'solid' }],
  ];
  for (const [label, action] of badActions) {
    const sPath = writeScenario(`bad-act-${label}.json`, {
      id: `bad-act-${label}`,
      protocol: { actions: [action] },
      observe: { atMin: [5], signals: ['stomach.volumeMl'] },
    });
    assert.throws(() => runManifest(sPath), Error, `expected rejection for ${label}`);
  }
});

const energyScenarioNames = [
  'energy-balance-default-lag',
  'energy-balance-structured-lean',
  'energy-balance-structured-obese',
  'energy-balance-structured-t4-sleep',
  'energy-balance-t4-sleep-legacy',
  'energy-balance-structured-slow-lag',
  'energy-balance-digestion-dedup',
  'energy-balance-digestion-legacy',
];

function replayEnergyScenario(name) {
  const output = execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', `scenarios/${name}.json`],
    { cwd: root, encoding: 'utf8' },
  );
  return JSON.parse(output);
}

function closeEnough(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function oxygenFields(entry) {
  return {
    oxygenConsumptionMlMin: entry['bloodOxygen.oxygenConsumptionMlMin'],
    basalOxygenDemandMlMin: entry['bloodOxygen.basalOxygenDemandMlMin'],
    activityOxygenDemandMlMin: entry['bloodOxygen.activityOxygenDemandMlMin'],
    digestionOxygenDemandMlMin: entry['bloodOxygen.digestionOxygenDemandMlMin'],
    basalOxygenModifier: entry['bloodOxygen.basalOxygenModifier'],
  };
}

function assertEnergyComponentSum(entry, label, { checkUnallocated = true } = {}) {
  const oxygen = oxygenFields(entry);
  closeEnough(
    oxygen.basalOxygenDemandMlMin + oxygen.activityOxygenDemandMlMin + oxygen.digestionOxygenDemandMlMin,
    oxygen.oxygenConsumptionMlMin,
    `${label}: bloodOxygen component sum`,
  );
  const resting = entry['energyBalance.restingEnergyKcal'];
  const activity = entry['energyBalance.activityEnergyKcal'];
  const digestion = entry['energyBalance.digestionEnergyKcal'];
  assert.ok(
    [resting, activity, digestion].every((value) => typeof value === 'number' && Number.isFinite(value)),
    `${label}: structured components must be finite`,
  );
  closeEnough(resting + activity + digestion, entry['energyBalance.expenditureEnergyKcal'], `${label}: energy component sum`);
  closeEnough(
    entry['energyBalance.netEnergyKcal'],
    entry['energyBalance.intakeEnergyKcal'] - entry['energyBalance.expenditureEnergyKcal'],
    `${label}: net energy`,
  );
  if (checkUnallocated) {
    closeEnough(entry['energyBalance.unallocatedEnergyKcal'], entry['energyBalance.netEnergyKcal'], `${label}: unallocated net`);
  }
}

test('energy-balance scenarios validate strictly and replay under the root manifest', async () => {
  const { validateScenarioStrict } = await import('../tools/model-validation/schema.mjs');
  for (const name of energyScenarioNames) {
    const scenario = JSON.parse(readFileSync(join(root, 'scenarios', `${name}.json`), 'utf8'));
    validateScenarioStrict(scenario);
    assert.equal(scenario.id, name);
    const result = replayEnergyScenario(name);
    assert.equal(result.scenario, name);
    assert.equal(result.actionLagRounds, 1);
    assert.ok(result.observations.length >= 8, `${name}: observations`);
  }
});

test('energy-balance default scenario keeps legacy expenditure formulas and null structured fields', () => {
  const result = replayEnergyScenario('energy-balance-default-lag');
  let previousOxygen = oxygenFields({
    'bloodOxygen.oxygenConsumptionMlMin': 250,
    'bloodOxygen.basalOxygenDemandMlMin': 250,
    'bloodOxygen.activityOxygenDemandMlMin': 0,
    'bloodOxygen.digestionOxygenDemandMlMin': 0,
    'bloodOxygen.basalOxygenModifier': 1,
  });
  let previousMin = 0;
  let mealIntake = 0;
  for (const entry of result.observations) {
    const oxygen = oxygenFields(entry);
    closeEnough(
      oxygen.basalOxygenDemandMlMin + oxygen.activityOxygenDemandMlMin + oxygen.digestionOxygenDemandMlMin,
      oxygen.oxygenConsumptionMlMin,
      `min ${entry.simMin}: oxygen component sum`,
    );
    assert.equal(entry['energyBalance.restingEnergyKcal'], null, `min ${entry.simMin}: legacy resting null`);
    assert.equal(entry['energyBalance.activityEnergyKcal'], null, `min ${entry.simMin}: legacy activity null`);
    assert.equal(entry['energyBalance.digestionEnergyKcal'], null, `min ${entry.simMin}: legacy digestion null`);
    assert.equal(entry['energyBalance.slowFatMassKg'], 15);
    assert.equal(entry['energyBalance.slowLeanMassKg'], 60);
    assert.equal(entry['energyBalance.slowMassChangeKg'], 0);
    mealIntake += entry['energyBalance.intakeEnergyKcal'];
    if (entry.simMin > 0) {
      if (entry.simMin - previousMin === 1) {
        closeEnough(
          entry['energyBalance.expenditureEnergyKcal'],
          previousOxygen.oxygenConsumptionMlMin * 0.005,
          `min ${entry.simMin}: legacy expenditure from round-start bloodOxygen`,
        );
      }
      closeEnough(
        entry['energyBalance.netEnergyKcal'],
        entry['energyBalance.intakeEnergyKcal'] - entry['energyBalance.expenditureEnergyKcal'],
        `min ${entry.simMin}: legacy net`,
      );
      closeEnough(
        entry['energyBalance.unallocatedEnergyKcal'],
        entry['energyBalance.netEnergyKcal'],
        `min ${entry.simMin}: legacy unallocated`,
      );
    }
    previousOxygen = oxygen;
    previousMin = entry.simMin;
  }
  assert.equal(mealIntake, 500, 'durationMin meal is counted once in its first effective round');
  assert.ok(
    result.observations.some((entry) => entry['bloodOxygen.activityOxygenDemandMlMin'] > 0),
    'exercise raises the activity component',
  );
  assert.ok(
    result.observations.some((entry) => entry['bloodOxygen.digestionOxygenDemandMlMin'] > 0),
    'meal raises the digestion component',
  );
});

test('energy-balance structured scenarios conserve components, separate FFM/FM profiles, and do not stack on legacy basal', () => {
  const legacy = replayEnergyScenario('energy-balance-default-lag');
  const lean = replayEnergyScenario('energy-balance-structured-lean');
  const obese = replayEnergyScenario('energy-balance-structured-obese');
  const legacyByMin = new Map(legacy.observations.map((entry) => [entry.simMin, entry]));
  let previousLean = null;
  let previousObese = null;
  let sawActivity = false;
  let sawDigestion = false;
  for (let index = 0; index < lean.observations.length; index += 1) {
    const leanEntry = lean.observations[index];
    const obeseEntry = obese.observations[index];
    const legacyEntry = legacyByMin.get(leanEntry.simMin);
    assert.equal(obeseEntry.simMin, leanEntry.simMin);
    assert.ok(legacyEntry, `legacy observation at min ${leanEntry.simMin}`);
    for (const key of Object.keys(leanEntry)) {
      if (key.startsWith('energyBalance.')) continue;
      assert.deepEqual(leanEntry[key], obeseEntry[key], `min ${leanEntry.simMin}: ${key} must not differ by profile fat split`);
      assert.deepEqual(leanEntry[key], legacyEntry[key], `min ${leanEntry.simMin}: ${key} must not differ with energyBalance mode`);
    }
    if (leanEntry.simMin === 0) {
      assert.equal(leanEntry['energyBalance.restingEnergyKcal'], null);
      previousLean = leanEntry;
      previousObese = obeseEntry;
      continue;
    }
    assertEnergyComponentSum(leanEntry, `lean min ${leanEntry.simMin}`);
    assertEnergyComponentSum(obeseEntry, `obese min ${obeseEntry.simMin}`);
    assert.equal(leanEntry['energyBalance.slowFatMassKg'], 15);
    assert.equal(leanEntry['energyBalance.slowLeanMassKg'], 60);
    assert.equal(obeseEntry['energyBalance.slowFatMassKg'], 22.5);
    assert.equal(obeseEntry['energyBalance.slowLeanMassKg'], 52.5);
    assert.ok(
      leanEntry['energyBalance.restingEnergyKcal'] > obeseEntry['energyBalance.restingEnergyKcal'],
      `min ${leanEntry.simMin}: higher FFM/lower fat mass raises resting expenditure`,
    );
    if (leanEntry['energyBalance.activityEnergyKcal'] > 0) sawActivity = true;
    if (leanEntry['energyBalance.digestionEnergyKcal'] > 0) sawDigestion = true;
    const naiveStack = legacyEntry['energyBalance.expenditureEnergyKcal']
      + leanEntry['energyBalance.restingEnergyKcal'];
    assert.ok(
      Math.abs(leanEntry['energyBalance.expenditureEnergyKcal'] - naiveStack) > 1e-6,
      `min ${leanEntry.simMin}: structured expenditure is not legacy plus resting`,
    );
    if (leanEntry.simMin - previousLean.simMin === 1) {
      const prevOxygen = oxygenFields(previousLean);
      const prevObeseOxygen = oxygenFields(previousObese);
      closeEnough(
        leanEntry['energyBalance.restingEnergyKcal'],
        ((30 * 60 + 5 * 15 + 100) / 1440) * prevOxygen.basalOxygenModifier,
        `lean min ${leanEntry.simMin}: resting from round-start modifier`,
      );
      closeEnough(
        obeseEntry['energyBalance.restingEnergyKcal'],
        ((30 * 52.5 + 5 * 22.5 + 100) / 1440) * prevObeseOxygen.basalOxygenModifier,
        `obese min ${obeseEntry.simMin}: resting from round-start modifier`,
      );
      closeEnough(
        leanEntry['energyBalance.activityEnergyKcal'],
        prevOxygen.activityOxygenDemandMlMin * 0.005,
        `lean min ${leanEntry.simMin}: activity kcal from round-start component`,
      );
      closeEnough(
        leanEntry['energyBalance.digestionEnergyKcal'],
        prevOxygen.digestionOxygenDemandMlMin * 0.005,
        `lean min ${leanEntry.simMin}: digestion kcal from round-start component`,
      );
    }
    previousLean = leanEntry;
    previousObese = obeseEntry;
  }
  assert.ok(sawActivity, 'structured activity component is exercised');
  assert.ok(sawDigestion, 'structured digestion component is exercised');
});

test('energy-balance structured T4/sleep scenario applies the modifier only to resting and leaves thermo unchanged', () => {
  const structured = replayEnergyScenario('energy-balance-structured-t4-sleep');
  const legacy = replayEnergyScenario('energy-balance-t4-sleep-legacy');
  let previousStructured = null;
  let previousLegacy = null;
  let sawScaledModifier = false;
  let sawUnscaledActivity = false;
  let sawUnscaledDigestion = false;
  for (let index = 0; index < structured.observations.length; index += 1) {
    const s = structured.observations[index];
    const l = legacy.observations[index];
    assert.equal(s.simMin, l.simMin);
    for (const key of Object.keys(s)) {
      if (key.startsWith('energyBalance.')) continue;
      assert.deepEqual(s[key], l[key], `min ${s.simMin}: ${key} must not differ with energyBalance mode`);
    }
    assert.equal(l['energyBalance.restingEnergyKcal'], null, `min ${l.simMin}: legacy resting null`);
    assert.equal(l['energyBalance.activityEnergyKcal'], null, `min ${l.simMin}: legacy activity null`);
    assert.equal(l['energyBalance.digestionEnergyKcal'], null, `min ${l.simMin}: legacy digestion null`);
    if (s.simMin === 0) {
      previousStructured = s;
      previousLegacy = l;
      continue;
    }
    assertEnergyComponentSum(s, `t4-sleep min ${s.simMin}`);
    if (Math.abs(s['bloodOxygen.basalOxygenModifier'] - 1.4 * 0.85) < 1e-9) sawScaledModifier = true;
    if (previousStructured && s.simMin - previousStructured.simMin === 1) {
      const previousOxygen = oxygenFields(previousStructured);
      closeEnough(
        s['energyBalance.restingEnergyKcal'],
        ((30 * 60 + 5 * 15 + 100) / 1440) * previousOxygen.basalOxygenModifier,
        `t4-sleep min ${s.simMin}: resting scaled by round-start modifier`,
      );
      closeEnough(
        s['energyBalance.activityEnergyKcal'],
        previousOxygen.activityOxygenDemandMlMin * 0.005,
        `t4-sleep min ${s.simMin}: activity not scaled by modifier`,
      );
      closeEnough(
        s['energyBalance.digestionEnergyKcal'],
        previousOxygen.digestionOxygenDemandMlMin * 0.005,
        `t4-sleep min ${s.simMin}: digestion not scaled by modifier`,
      );
      if (
        previousOxygen.basalOxygenModifier > 1.05
        && s['energyBalance.activityEnergyKcal'] > 0
      ) {
        sawUnscaledActivity = true;
      }
      if (
        previousOxygen.basalOxygenModifier > 1.05
        && s['energyBalance.digestionEnergyKcal'] > 0
      ) {
        sawUnscaledDigestion = true;
      }
      closeEnough(
        l['energyBalance.expenditureEnergyKcal'],
        oxygenFields(previousLegacy).oxygenConsumptionMlMin * 0.005,
        `t4-sleep legacy min ${l.simMin}: expenditure from round-start oxygen`,
      );
    }
    previousStructured = s;
    previousLegacy = l;
  }
  assert.ok(sawScaledModifier, 'seeded T4=2 and deep sleep produced modifier 1.19');
  assert.ok(sawUnscaledActivity, 'activity energy stays independent of modifier');
  assert.ok(sawUnscaledDigestion, 'digestion energy stays independent of modifier');
});

test('energy-balance structured slow scenario keeps one-round lag and conservation', () => {
  const result = replayEnergyScenario('energy-balance-structured-slow-lag');
  let previous = null;
  let sawIncreasedResting = false;
  for (const entry of result.observations) {
    assert.equal(entry['energyBalance.slowBodyMassKg'], entry['energyBalance.slowFatMassKg'] + entry['energyBalance.slowLeanMassKg']);
    assert.ok(entry['energyBalance.slowFatMassKg'] >= 0 && entry['energyBalance.slowLeanMassKg'] >= 0, 'no negative inventory');
    if (entry.simMin === 0) {
      assert.equal(entry['energyBalance.slowFatMassKg'], 15);
      assert.equal(entry['energyBalance.slowLeanMassKg'], 60);
      assert.equal(entry['energyBalance.slowMassChangeKg'], 0);
      previous = entry;
      continue;
    }
    assertEnergyComponentSum(entry, `slow min ${entry.simMin}`, { checkUnallocated: false });
    if (previous && entry.simMin - previous.simMin === 1) {
      const previousOxygen = oxygenFields(previous);
      closeEnough(
        entry['energyBalance.restingEnergyKcal'],
        ((30 * previous['energyBalance.slowLeanMassKg']
          + 5 * previous['energyBalance.slowFatMassKg']
          + 100) / 1440) * previousOxygen.basalOxygenModifier,
        `slow min ${entry.simMin}: resting uses previous round slow masses`,
      );
      const allocatedDelta = (entry['energyBalance.slowFatMassKg'] - previous['energyBalance.slowFatMassKg']) * 9000
        + (entry['energyBalance.slowLeanMassKg'] - previous['energyBalance.slowLeanMassKg']) * 1800;
      closeEnough(
        entry['energyBalance.unallocatedEnergyKcal'] + allocatedDelta,
        entry['energyBalance.netEnergyKcal'],
        `slow min ${entry.simMin}: net energy conservation`,
        1e-6,
      );
    }
    if (
      previous
      && previous.simMin === 1
      && entry.simMin === 2
      && entry['energyBalance.restingEnergyKcal'] > previous['energyBalance.restingEnergyKcal']
    ) {
      sawIncreasedResting = true;
    }
    previous = entry;
  }
  assert.ok(sawIncreasedResting, 'slow surplus feeds resting on the next round');
  const last = result.observations.at(-1);
  assert.ok(last['energyBalance.slowMassChangeKg'] > 0);
  assert.ok(last['energyBalance.cumulativeEnergyBalanceKcal'] > 0);
});

test('energy-balance digestion scenarios count the existing digestion proxy once and keep legacy regression', () => {
  const structured = replayEnergyScenario('energy-balance-digestion-dedup');
  const legacy = replayEnergyScenario('energy-balance-digestion-legacy');
  let previousStructured = null;
  let previousLegacy = null;
  let sawDigestion = false;
  for (let index = 0; index < structured.observations.length; index += 1) {
    const s = structured.observations[index];
    const l = legacy.observations[index];
    assert.equal(s.simMin, l.simMin);
    for (const key of Object.keys(s)) {
      if (key.startsWith('energyBalance.')) continue;
      assert.deepEqual(s[key], l[key], `min ${s.simMin}: ${key} must not differ with energyBalance mode`);
    }
    assert.equal(l['energyBalance.restingEnergyKcal'], null);
    assert.equal(l['energyBalance.activityEnergyKcal'], null);
    assert.equal(l['energyBalance.digestionEnergyKcal'], null);
    if (s.simMin === 0) {
      previousStructured = s;
      previousLegacy = l;
      continue;
    }
    assertEnergyComponentSum(s, `digestion min ${s.simMin}`);
    assert.equal(s['energyBalance.activityEnergyKcal'], 0, 'no activity in digestion scenarios');
    closeEnough(
      s['energyBalance.expenditureEnergyKcal'],
      s['energyBalance.restingEnergyKcal'] + s['energyBalance.digestionEnergyKcal'],
      `min ${s.simMin}: resting plus single digestion term`,
    );
    if (s['energyBalance.digestionEnergyKcal'] > 0) sawDigestion = true;
    const naiveStack = l['energyBalance.expenditureEnergyKcal'] + s['energyBalance.restingEnergyKcal'];
    assert.ok(
      Math.abs(s['energyBalance.expenditureEnergyKcal'] - naiveStack) > 1e-6,
      `min ${s.simMin}: structured expenditure is not legacy plus resting`,
    );
    if (
      previousStructured
      && s.simMin - previousStructured.simMin === 1
    ) {
      const previousOxygen = oxygenFields(previousStructured);
      const previousLegacyOxygen = oxygenFields(previousLegacy);
      closeEnough(
        s['energyBalance.digestionEnergyKcal'],
        previousOxygen.digestionOxygenDemandMlMin * 0.005,
        `min ${s.simMin}: digestion kcal from round-start oxygen component`,
      );
      closeEnough(
        l['energyBalance.expenditureEnergyKcal'],
        previousLegacyOxygen.oxygenConsumptionMlMin * 0.005,
        `min ${l.simMin}: legacy expenditure from round-start total oxygen`,
      );
      const legacyDigestionKcal = l['energyBalance.expenditureEnergyKcal']
        - (previousLegacyOxygen.basalOxygenDemandMlMin
          + previousLegacyOxygen.activityOxygenDemandMlMin) * 0.005;
      closeEnough(
        s['energyBalance.digestionEnergyKcal'],
        legacyDigestionKcal,
        `min ${s.simMin}: structured digestion equals legacy digestion term once`,
      );
    }
    previousStructured = s;
    previousLegacy = l;
  }
  assert.ok(sawDigestion, 'meal raises the digestion component');
});
