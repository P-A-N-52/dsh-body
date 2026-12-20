import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJsonValue } from '../json-safe.js';
import { checkpoint, launch, makeTempDir } from '../test-support/harness.mjs';
import { validateScenarioStrict } from '../tools/model-validation/schema.mjs';
import { heartbeat as legacyHeartbeat } from '../organs/human-organs/ovaries/menstrual-cycle.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const femaleManifestPath = join(root, 'body-modules.female.json');
const parametersUrl = new URL(
  '../organs/human-organs/ovaries/menstrual-cycle.parameters.json',
  import.meta.url,
);
const roundMs = 60_000;
const profile = { weightKg: 60, heightCm: 165, timezoneOffsetMin: 0 };
const scenarioIds = ['hpg-closed-loop-legacy', 'hpg-closed-loop-cycle'];
const newFields = [
  'follicularActivityRelative',
  'lutealActivityRelative',
  'pituitarySensitivityRelative',
  'lutealAgeDays',
];

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function bootBody(t, { seed, dir, statePath } = {}) {
  return launch(t, {
    ...(dir === undefined ? {} : { dir }),
    ...(statePath === undefined ? {} : { statePath }),
    ...(seed === undefined ? {} : { seed }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath: femaleManifestPath,
      legacyStatePath: null,
      now: () => 0,
    },
  });
}

function queuedWaterMl(stomach) {
  return (stomach.mealQueue ?? []).reduce((sum, meal) => sum + (meal.remainingWaterMl ?? 0), 0);
}

function emptyWaterAccumulator() {
  return { voidedMl: 0, sweatMl: 0, lungsMl: 0, bleedingMl: 0, milkMl: 0 };
}

function accumulateWater(accumulator, parts) {
  accumulator.voidedMl += parts.bladder.voidedMl;
  accumulator.sweatMl += parts.skin.sweatVolumeMl;
  accumulator.lungsMl += parts.lungs.respiratoryWaterLossMl;
  accumulator.bleedingMl += parts.uterus?.bleedingMl ?? 0;
  accumulator.milkMl += parts.mammaryGlands?.milkMl ?? 0;
}

function waterLedgerMl(parts, initialWaterMl, accumulator) {
  return parts.stomach.waterVolumeMl
    + queuedWaterMl(parts.stomach)
    + parts.smallIntestine.waterVolumeMl
    + (parts.colon?.residueWaterMl ?? 0)
    + (parts.bodyFluid.waterVolumeMl - initialWaterMl)
    + parts.bladder.volumeMl
    + accumulator.voidedMl
    + accumulator.sweatMl
    + accumulator.lungsMl
    + accumulator.bleedingMl
    + accumulator.milkMl;
}

function assertWaterAndEnergyConserved(parts, initialWaterMl, accumulator, cumulativeBefore, label) {
  assertClose(
    waterLedgerMl(parts, initialWaterMl, accumulator),
    0,
    `${label}: water ledger`,
    1e-6,
  );
  const energy = parts.energyBalance;
  const adaptive = energy.adaptiveThermogenesisKcal ?? 0;
  assertClose(
    energy.totalExpenditureEnergyKcal,
    Math.max(0, energy.expenditureEnergyKcal + adaptive),
    `${label}: total expenditure`,
    1e-9,
  );
  assertClose(
    energy.netEnergyKcal,
    energy.intakeEnergyKcal - energy.totalExpenditureEnergyKcal,
    `${label}: net energy`,
    1e-9,
  );
  assertClose(
    energy.cumulativeEnergyBalanceKcal,
    cumulativeBefore + energy.netEnergyKcal,
    `${label}: cumulative energy`,
    1e-9,
  );
  assertClose(energy.unallocatedEnergyKcal, energy.netEnergyKcal, `${label}: unallocated energy`, 1e-9);
  assertClose(energy.intakeEnergyKcal, 0, `${label}: no intake`, 1e-9);
  return energy.cumulativeEnergyBalanceKcal;
}

function assertOdeOvaries(ovaries, label) {
  assert.equal(typeof ovaries.cycleDay, 'number');
  assert.ok(Number.isFinite(ovaries.cycleDay));
  assert.ok(['follicular', 'ovulatory', 'luteal'].includes(ovaries.phase), `${label}: phase`);
  for (const field of [
    'cycleDay',
    'estradiolPmolL',
    'progesteroneNmolL',
    'lhIuL',
    'fshIuL',
    'cycleSuppression',
    'highProlactinDays',
    ...newFields,
  ]) {
    assert.equal(typeof ovaries[field], 'number', `${label}: ${field}`);
    assert.ok(Number.isFinite(ovaries[field]), `${label}: ${field} finite`);
  }
  assert.ok(ovaries.follicularActivityRelative >= 0 && ovaries.follicularActivityRelative <= 1);
  assert.ok(ovaries.lutealActivityRelative >= 0 && ovaries.lutealActivityRelative <= 1);
  assert.ok(ovaries.pituitarySensitivityRelative >= 0 && ovaries.pituitarySensitivityRelative <= 1);
  assert.ok(ovaries.lutealAgeDays >= 0);
  assertJsonValue(ovaries);
}

test('hpg scenarios validate strictly, keep test-only overrides in range, and replay through the CLI in both directions', () => {
  const parameterData = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  const byId = Object.fromEntries(parameterData.parameters.map((parameter) => [parameter.id, parameter]));

  const scenarios = Object.fromEntries(scenarioIds.map((name) => {
    const data = JSON.parse(readFileSync(join(root, 'scenarios', `${name}.json`), 'utf8'));
    validateScenarioStrict(data);
    assert.equal(data.id, name);
    assert.equal(data.source, null);
    assert.ok(data.note.includes('test-only'), `${name}: note must mark test-only`);
    assert.ok(data.note.includes('不是默认参数'), `${name}: note must mark non-default`);
    assert.deepEqual(data.protocol.actions, []);
    return [name, data];
  }));

  const legacy = scenarios['hpg-closed-loop-legacy'];
  assert.ok(
    legacy.parameters === undefined
      || legacy.parameters['ovaries.hpgClosedLoopGainScale'] === null
      || legacy.parameters['ovaries.hpgClosedLoopGainScale'] === undefined,
    'legacy scenario leaves the gate unset or explicit null',
  );
  const cycle = scenarios['hpg-closed-loop-cycle'];
  assert.equal(cycle.parameters['ovaries.hpgClosedLoopGainScale'], 1);
  for (const [parameterId, value] of Object.entries(cycle.parameters)) {
    const parameter = byId[parameterId];
    assert.ok(parameter, `${parameterId} declared`);
    assert.ok(
      value >= parameter.range[0] && value <= parameter.range[1],
      `${parameterId}=${value} within ${JSON.stringify(parameter.range)}`,
    );
  }

  function replayCli(name) {
    const result = spawnSync(
      process.execPath,
      ['tools/replay.mjs', `scenarios/${name}.json`, '--manifest', 'body-modules.female.json'],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
    assert.equal(result.status, 0, `${name}: ${result.stderr || result.stdout}`);
    return JSON.parse(result.stdout);
  }

  const legacyReplay = replayCli('hpg-closed-loop-legacy');
  assert.deepEqual(legacyReplay.notifications, []);
  const legacyByMin = new Map(legacyReplay.observations.map((entry) => [entry.simMin, entry]));
  for (const entry of legacyByMin.values()) {
    assertJsonValue(entry);
    for (const field of newFields) {
      assert.equal(entry[`ovaries.${field}`], null, `${entry.simMin}: legacy ${field} null`);
    }
    for (const field of ['cycleDay', 'estradiolPmolL', 'progesteroneNmolL', 'lhIuL', 'fshIuL']) {
      assert.ok(Number.isFinite(entry[`ovaries.${field}`]), `${entry.simMin}: ${field} finite`);
    }
  }
  const legacyEarly = legacyByMin.get(15);
  const legacyLate = legacyByMin.get(180);
  assert.equal(legacyLate['ovaries.phase'], 'follicular');
  assert.ok(legacyLate['ovaries.cycleDay'] > legacyEarly['ovaries.cycleDay']);
  assert.ok(legacyLate['ovaries.estradiolPmolL'] < legacyEarly['ovaries.estradiolPmolL']);
  assert.ok(legacyLate['ovaries.lhIuL'] > legacyEarly['ovaries.lhIuL']);
  assert.ok(legacyLate['ovaries.fshIuL'] > legacyEarly['ovaries.fshIuL']);
  assert.ok(legacyLate['ovaries.progesteroneNmolL'] > legacyEarly['ovaries.progesteroneNmolL']);

  const cycleReplay = replayCli('hpg-closed-loop-cycle');
  assert.deepEqual(cycleReplay.notifications, []);
  const cycleByMin = new Map(cycleReplay.observations.map((entry) => [entry.simMin, entry]));
  for (const entry of cycleByMin.values()) {
    assertJsonValue(entry);
  }
  const cycleStart = cycleByMin.get(0);
  for (const field of newFields) {
    assert.equal(cycleStart[`ovaries.${field}`], null, `cycle start: ${field} starts null`);
  }
  const cycleMinute1 = cycleByMin.get(1);
  for (const field of newFields) {
    assert.equal(typeof cycleMinute1[`ovaries.${field}`], 'number', `cycle minute1: ${field} hydrated`);
    assert.ok(Number.isFinite(cycleMinute1[`ovaries.${field}`]));
  }
  assert.ok(cycleMinute1['ovaries.pituitarySensitivityRelative'] > 0);
  const cycleMinute90 = cycleByMin.get(90);
  const cycleMinute120 = cycleByMin.get(120);
  assert.equal(cycleMinute90['ovaries.phase'], 'ovulatory');
  assert.ok(cycleMinute120['ovaries.phase'] === 'ovulatory' || cycleMinute120['ovaries.phase'] === 'luteal');
  assert.ok(cycleMinute120['ovaries.follicularActivityRelative'] < cycleMinute1['ovaries.follicularActivityRelative']);
  assert.ok(cycleMinute120['ovaries.lutealActivityRelative'] > cycleMinute1['ovaries.lutealActivityRelative']);
  assert.ok(cycleMinute120['ovaries.estradiolPmolL'] < cycleMinute1['ovaries.estradiolPmolL']);
  assert.ok(cycleMinute120['ovaries.progesteroneNmolL'] > cycleMinute1['ovaries.progesteroneNmolL']);
  assert.ok(cycleMinute120['ovaries.lutealAgeDays'] > 0);
  assert.ok(cycleMinute90['ovaries.lhIuL'] > cycleMinute1['ovaries.lhIuL']);
  assert.ok(cycleMinute120['uterus.endometriumRelative'] > cycleStart['uterus.endometriumRelative']);
  assert.ok(cycleMinute120['thermoregulation.lutealSetpointOffsetC'] > 0);
});

test('real Gateway default legacy gate stays bitwise legacy and conserves water/energy without new actions or notifications', async (t) => {
  const seed = checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts: { ovaries: { cycleDay: 5 } },
    profile,
  });
  const app = await bootBody(t, { seed });
  const bootParts = app.gateway.getState().parts;
  let expected = structuredClone(bootParts.ovaries);
  for (const field of newFields) {
    assert.equal(expected[field], null, `boot ${field} null`);
  }
  const initialWaterMl = bootParts.bodyFluid.waterVolumeMl;
  const accumulator = emptyWaterAccumulator();
  let cumulativeEnergy = 0;

  for (let round = 1; round <= 6; round += 1) {
    const beforeParts = structuredClone(app.gateway.getState().parts);
    assert.deepEqual(await app.tick(), { ran: true, failed: false });
    let written;
    legacyHeartbeat({
      read: (partId) => {
        if (partId === 'ovaries') return expected;
        if (partId === 'pituitary') return beforeParts.pituitary;
        if (partId === 'mammaryGlands') return beforeParts.mammaryGlands;
        return undefined;
      },
      actions: [],
      dt: 60,
      simulatedSeconds: round * 60,
      write: (next) => { written = next; },
    });
    expected = written;
    const parts = app.gateway.getState().parts;
    assert.deepEqual(parts.ovaries, expected, `round ${round}: legacy bitwise ovaries`);
    for (const field of newFields) {
      assert.equal(parts.ovaries[field], null, `round ${round}: ${field} stays null`);
    }
    accumulateWater(accumulator, parts);
    cumulativeEnergy = assertWaterAndEnergyConserved(
      parts,
      initialWaterMl,
      accumulator,
      cumulativeEnergy,
      `round ${round}`,
    );
    assertJsonValue(parts);
  }
  assert.equal(app.gateway.getNotifications().length, 0, 'legacy rounds emit no notifications');
  assert.deepEqual(app.gateway.listActions(), [], 'legacy rounds queue no actions');
});

test('real Gateway explicit gate=1 hydrates old archives, drives downstream parts, persists across restart, and conserves water/energy', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statePath = join(dir, 'body-state.json');
  const cycleScenario = JSON.parse(
    readFileSync(join(root, 'scenarios', 'hpg-closed-loop-cycle.json'), 'utf8'),
  );
  const seed = {
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts: {
        ovaries: {
          cycleDay: 15,
          phase: 'follicular',
          estradiolPmolL: 900,
          progesteroneNmolL: 1,
          lhIuL: 5,
          fshIuL: 12.82,
          cycleSuppression: 0,
          highProlactinDays: 0,
        },
      },
      profile,
    }),
    parameters: { ...cycleScenario.parameters },
  };
  const app = await bootBody(t, { dir, statePath, seed });
  const bootParts = app.gateway.getState().parts;
  for (const field of newFields) {
    assert.equal(bootParts.ovaries[field], null, `old archive boot ${field} null`);
  }
  const initialWaterMl = bootParts.bodyFluid.waterVolumeMl;
  const accumulator = emptyWaterAccumulator();
  let cumulativeEnergy = 0;

  let lastParts;
  for (let round = 1; round <= 16; round += 1) {
    assert.deepEqual(await app.tick(), { ran: true, failed: false });
    const parts = app.gateway.getState().parts;
    assertOdeOvaries(parts.ovaries, `gateway round ${round}`);
    if (round === 1) {
      assert.ok(parts.ovaries.follicularActivityRelative > 0.94 && parts.ovaries.follicularActivityRelative < 0.96);
      assert.ok(parts.ovaries.lutealActivityRelative >= 0 && parts.ovaries.lutealActivityRelative < 0.02);
      assert.ok(parts.ovaries.pituitarySensitivityRelative > 0 && parts.ovaries.pituitarySensitivityRelative < 0.05);
      assert.equal(parts.ovaries.lutealAgeDays, 0);
    }
    accumulateWater(accumulator, parts);
    cumulativeEnergy = assertWaterAndEnergyConserved(
      parts,
      initialWaterMl,
      accumulator,
      cumulativeEnergy,
      `gateway round ${round}`,
    );
    assertJsonValue(parts);
    lastParts = parts;
  }
  assert.equal(lastParts.ovaries.phase, 'ovulatory');
  assert.ok(lastParts.ovaries.lutealActivityRelative > 0.02);
  assert.ok(lastParts.ovaries.progesteroneNmolL > 2);
  assert.ok(lastParts.ovaries.estradiolPmolL < 900);
  assert.ok(lastParts.ovaries.lutealAgeDays > 0);
  assert.ok(lastParts.uterus.endometriumRelative > 0.1);
  assert.ok(lastParts.thermoregulation.lutealSetpointOffsetC > 0);
  assert.equal(app.gateway.getNotifications().length, 0, 'gateway rounds emit no notifications');
  assert.deepEqual(app.gateway.listActions(), [], 'gateway rounds queue no actions');

  const beforeRestart = structuredClone(app.gateway.getState());
  await app.gateway.stop();
  const restarted = await bootBody(t, { dir, statePath });
  const restored = restarted.gateway.getState();
  const expectedRestored = structuredClone(beforeRestart);
  // Gateway boot intentionally resets fever offset and effective setpoint (recomputed next round).
  expectedRestored.parts.thermoregulation.effectiveSetpointC =
    expectedRestored.parts.thermoregulation.setpointC;
  expectedRestored.parts.thermoregulation.feverSetpointOffsetC = 0;
  assert.deepEqual(restored, expectedRestored, 'restart restores the same committed state');
  assert.deepEqual(restored.parts.ovaries, beforeRestart.parts.ovaries, 'ovary state persists exactly');
  for (const field of newFields) {
    assert.equal(typeof restored.parts.ovaries[field], 'number', `restart persists ${field}`);
  }

  assert.deepEqual(await restarted.tick(), { ran: true, failed: false });
  const afterParts = restarted.gateway.getState().parts;
  assertOdeOvaries(afterParts.ovaries, 'after restart');
  assert.ok(afterParts.ovaries.cycleDay > restored.parts.ovaries.cycleDay);
  assert.ok(afterParts.ovaries.pituitarySensitivityRelative > restored.parts.ovaries.pituitarySensitivityRelative);
  accumulateWater(accumulator, afterParts);
  cumulativeEnergy = assertWaterAndEnergyConserved(
    afterParts,
    initialWaterMl,
    accumulator,
    cumulativeEnergy,
    'after restart',
  );
  assert.equal(restarted.gateway.getNotifications().length, 0);
  assert.deepEqual(restarted.gateway.listActions(), []);
  assertJsonValue(afterParts);
});
