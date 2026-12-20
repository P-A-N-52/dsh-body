import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJsonValue } from '../json-safe.js';
import { checkpoint, launch } from '../test-support/harness.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const rootManifestPath = join(root, 'body-modules.json');
const roundMs = 60_000;
const PH_BASE = 6.1 + Math.log10(24 / (0.03 * 40));

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function seedWith({ parameters, parts = {} } = {}) {
  return {
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts,
      profile: { weightKg: 75, heightCm: 170, timezoneOffsetMin: 0 },
    }),
    ...(parameters === undefined ? {} : { parameters }),
  };
}

async function boot(t, { parameters, parts, statePath } = {}) {
  return launch(t, {
    ...(statePath === undefined ? { seed: seedWith({ parameters, parts }) } : { statePath }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath: rootManifestPath,
      legacyStatePath: null,
      now: () => 0,
    },
  });
}

async function tick(app, expected = { ran: true, failed: false }) {
  assert.deepEqual(await app.tick(), expected);
  return app.gateway.getState().parts;
}

function assertConservation(previous, next, label) {
  assertClose(
    next.co2StoreMl,
    previous.co2StoreMl + next.co2ProductionMlMin - next.co2EliminationMlMin,
    `${label}: store = prev + production - elimination for 60 s`,
    1e-9,
  );
}

test('respacid baseline control keeps PaCO2, HCO3, pH and ventilation at the legacy resting point', async (t) => {
  const app = await boot(t);
  const booted = app.gateway.getState().parts;
  assert.equal(booted.bloodOxygen.co2StoreMl, 0);
  assert.equal(booted.bloodOxygen.co2ProductionMlMin, 200);
  assert.equal(booted.bloodOxygen.co2EliminationMlMin, 200);
  assert.equal(booted.bloodOxygen.paco2MmHg, 40);
  assert.equal(booted.bloodOxygen.paco2DeviationMmHg, 0);
  assert.equal(booted.bloodOxygen.hco3MmolL, 24);
  assertClose(booted.bloodOxygen.ph, PH_BASE, 'initial pH', 1e-12);

  let previous = booted;
  for (let round = 1; round <= 5; round += 1) {
    const parts = await tick(app);
    const oxygen = parts.bloodOxygen;
    const lungs = parts.lungsVentilation;
    assert.equal(oxygen.oxygenConsumptionMlMin, 250);
    assert.equal(oxygen.oxygenSupplyMlMin, 250);
    assert.equal(oxygen.spo2Percent, 97);
    assert.equal(oxygen.oxygenDeficit, 0);
    assert.equal(oxygen.co2ProductionMlMin, 200);
    assertClose(oxygen.paco2MmHg, 40, `round ${round}: PaCO2 near 40`, 1e-4);
    assertClose(oxygen.paco2DeviationMmHg, 0, `round ${round}: deviation near 0`, 1e-4);
    assertClose(oxygen.hco3MmolL, 24, `round ${round}: HCO3 near 24`, 1e-5);
    assertClose(oxygen.ph, PH_BASE, `round ${round}: pH near reference`, 1e-5);
    assert.ok(Math.abs(oxygen.co2StoreMl) < 1e-2, `round ${round}: tiny initial ventilation rounding drift`);
    assertConservation(previous.bloodOxygen, oxygen, `baseline round ${round}`);
    assertClose(lungs.ventilationMlMin, 6000, `round ${round}: ventilation`, 1);
    assertClose(lungs.tidalVolumeMl, 500, `round ${round}: tidal volume`, 1e-6);
    assertClose(lungs.respiratoryRatePerMin, 12, `round ${round}: respiratory rate`, 1e-3);
    assertClose(lungs.alveolarO2MlMin, 250, `round ${round}: alveolar proxy`, 1e-2);
    assertJsonValue(oxygen);
    assertJsonValue(lungs);
    previous = parts;
  }
});

test('respiratory quotient 1.2 raises CO2 production, stores CO2 and drives hypercapnic ventilation', async (t) => {
  const app = await boot(t, { parameters: { 'bloodOxygen.respiratoryQuotient': 1.2 } });
  const initial = app.gateway.getState().parts.bloodOxygen;
  assert.equal(initial.co2ProductionMlMin, 300, 'override applies to initialState production');
  assert.equal(initial.co2EliminationMlMin, 200);
  assert.equal(initial.co2StoreMl, 0);

  let previous = app.gateway.getState().parts;
  let peakPaco2 = -Infinity;
  for (let round = 1; round <= 60; round += 1) {
    const parts = await tick(app);
    const oxygen = parts.bloodOxygen;
    const lungs = parts.lungsVentilation;
    assertConservation(previous.bloodOxygen, oxygen, `RQ 1.2 round ${round}`);
    assert.equal(oxygen.co2ProductionMlMin, 300);
    assert.ok(oxygen.co2StoreMl >= previous.bloodOxygen.co2StoreMl, `round ${round}: store rises`);
    assert.ok(oxygen.paco2MmHg >= 40, `round ${round}: PaCO2 above reference`);
    assert.ok(oxygen.paco2DeviationMmHg >= 0);
    assert.ok(oxygen.hco3MmolL >= 24);
    assert.ok(oxygen.ph <= PH_BASE);
    assert.ok(lungs.ventilationMlMin >= 6000, `round ${round}: ventilation above resting`);
    assert.equal(oxygen.spo2Percent, 97);
    peakPaco2 = Math.max(peakPaco2, oxygen.paco2MmHg);
    if (round === 60) {
      assert.ok(oxygen.co2StoreMl > 1600 && oxygen.co2StoreMl < 1750, `60 min store ${oxygen.co2StoreMl}`);
      assert.ok(oxygen.paco2MmHg > 43.5 && oxygen.paco2MmHg < 45, `60 min PaCO2 ${oxygen.paco2MmHg}`);
      assert.ok(oxygen.paco2DeviationMmHg > 3.5 && oxygen.paco2DeviationMmHg < 5);
      assert.ok(oxygen.hco3MmolL > 24.3 && oxygen.hco3MmolL < 24.6, `60 min HCO3 ${oxygen.hco3MmolL}`);
      assert.ok(oxygen.ph < 7.38 && oxygen.ph > 7.35, `60 min pH ${oxygen.ph}`);
      assert.ok(oxygen.co2EliminationMlMin > 290 && oxygen.co2EliminationMlMin < 300, `60 min elimination ${oxygen.co2EliminationMlMin}`);
      assert.ok(lungs.ventilationMlMin > 7900 && lungs.ventilationMlMin < 8300, `60 min VE ${lungs.ventilationMlMin}`);
      assert.ok(lungs.tidalVolumeMl > 580 && lungs.tidalVolumeMl < 640, `60 min VT ${lungs.tidalVolumeMl}`);
      assert.ok(lungs.respiratoryRatePerMin > 12.5 && lungs.respiratoryRatePerMin < 14, `60 min RR ${lungs.respiratoryRatePerMin}`);
    }
    previous = parts;
  }
  assert.ok(peakPaco2 > 44, `peak PaCO2 ${peakPaco2}`);
});

test('respiratory quotient 0.5 lowers CO2 production, negative store and hypocapnic hypopnea', async (t) => {
  const app = await boot(t, { parameters: { 'bloodOxygen.respiratoryQuotient': 0.5 } });
  const initial = app.gateway.getState().parts.bloodOxygen;
  assert.equal(initial.co2ProductionMlMin, 125);
  assert.equal(initial.co2StoreMl, 0);

  let previous = app.gateway.getState().parts;
  for (let round = 1; round <= 60; round += 1) {
    const parts = await tick(app);
    const oxygen = parts.bloodOxygen;
    const lungs = parts.lungsVentilation;
    assertConservation(previous.bloodOxygen, oxygen, `RQ 0.5 round ${round}`);
    assert.equal(oxygen.co2ProductionMlMin, 125);
    assert.ok(oxygen.co2StoreMl <= previous.bloodOxygen.co2StoreMl, `round ${round}: store falls`);
    assert.ok(oxygen.paco2MmHg <= 40, `round ${round}: PaCO2 below reference`);
    assert.ok(oxygen.paco2DeviationMmHg <= 0);
    assert.ok(oxygen.hco3MmolL <= 24);
    assert.ok(oxygen.ph >= PH_BASE);
    assert.ok(lungs.ventilationMlMin <= 6000.1, `round ${round}: ventilation below resting`);
    assert.equal(oxygen.spo2Percent, 97);
    if (round === 60) {
      assert.ok(oxygen.co2StoreMl < -1350 && oxygen.co2StoreMl > -1500, `60 min store ${oxygen.co2StoreMl}`);
      assert.ok(oxygen.paco2MmHg > 36 && oxygen.paco2MmHg < 36.8, `60 min PaCO2 ${oxygen.paco2MmHg}`);
      assert.ok(oxygen.paco2DeviationMmHg < -3.2 && oxygen.paco2DeviationMmHg > -4);
      assert.ok(oxygen.hco3MmolL < 23.7 && oxygen.hco3MmolL > 23.5, `60 min HCO3 ${oxygen.hco3MmolL}`);
      assert.ok(oxygen.ph > 7.42 && oxygen.ph < 7.45, `60 min pH ${oxygen.ph}`);
      assert.ok(oxygen.co2EliminationMlMin > 120 && oxygen.co2EliminationMlMin < 135, `60 min elimination ${oxygen.co2EliminationMlMin}`);
      assert.ok(lungs.ventilationMlMin > 4100 && lungs.ventilationMlMin < 4350, `60 min VE ${lungs.ventilationMlMin}`);
      assert.ok(lungs.tidalVolumeMl > 410 && lungs.tidalVolumeMl < 440, `60 min VT ${lungs.tidalVolumeMl}`);
      assert.ok(lungs.respiratoryRatePerMin > 9 && lungs.respiratoryRatePerMin < 10.5, `60 min RR ${lungs.respiratoryRatePerMin}`);
    }
    previous = parts;
  }
});

test('baseline SpO2 85 drives hypoxic ventilation and reduces PaCO2 with low-ventilation reserve', async (t) => {
  const app = await boot(t, { parameters: { 'bloodOxygen.baselineSpo2Percent': 85 } });
  const initial = app.gateway.getState().parts.bloodOxygen;
  assert.equal(initial.spo2Percent, 85, 'override applies to initialState SpO2');

  let previous = app.gateway.getState().parts;
  let firstVentilation = 0;
  for (let round = 1; round <= 60; round += 1) {
    const parts = await tick(app);
    const oxygen = parts.bloodOxygen;
    const lungs = parts.lungsVentilation;
    assertConservation(previous.bloodOxygen, oxygen, `hypoxia round ${round}`);
    assert.equal(oxygen.spo2Percent, 85, `round ${round}: SpO2 stays at baseline 85`);
    assert.equal(oxygen.oxygenConsumptionMlMin, 250);
    assert.equal(oxygen.oxygenSupplyMlMin, 250);
    assert.equal(oxygen.oxygenDeficit, 0);
    if (round === 1) {
      firstVentilation = lungs.ventilationMlMin;
      assert.ok(firstVentilation > 8000 && firstVentilation < 8300, `round 1 hypoxic VE ${firstVentilation}`);
    }
    if (round >= 2) {
      assert.ok(oxygen.co2StoreMl < 0, `round ${round}: CO2 store below reference`);
      assert.ok(oxygen.paco2MmHg < 40, `round ${round}: PaCO2 below reference`);
      assert.ok(oxygen.paco2DeviationMmHg < 0);
      assert.ok(oxygen.hco3MmolL < 24);
      assert.ok(oxygen.ph > PH_BASE);
      assert.ok(lungs.ventilationMlMin > 6000, `round ${round}: hypoxic drive keeps VE above resting`);
    }
    if (round === 60) {
      assert.ok(oxygen.paco2MmHg > 36.3 && oxygen.paco2MmHg < 37, `60 min PaCO2 ${oxygen.paco2MmHg}`);
      assert.ok(oxygen.co2StoreMl < -1250 && oxygen.co2StoreMl > -1400, `60 min store ${oxygen.co2StoreMl}`);
      assert.ok(oxygen.hco3MmolL < 23.8 && oxygen.hco3MmolL > 23.55);
      assert.ok(oxygen.ph > 7.42 && oxygen.ph < 7.44);
      assert.ok(lungs.ventilationMlMin > 6400 && lungs.ventilationMlMin < 6750, `60 min VE ${lungs.ventilationMlMin}`);
      assert.ok(lungs.ventilationMlMin < firstVentilation, 'CO2 feedback pulls initial hypoxic hyperventilation down');
    }
    previous = parts;
  }
});

test('CO2 store and acid-base outputs persist across a real Gateway restart without re-inference', async (t) => {
  const app = await boot(t, { parameters: { 'bloodOxygen.respiratoryQuotient': 1.2 } });
  for (let round = 1; round <= 5; round += 1) {
    await tick(app);
  }
  const before = app.gateway.getState().parts;
  assert.ok(before.bloodOxygen.co2StoreMl > 0);
  assert.ok(before.bloodOxygen.paco2MmHg > 40);
  await app.gateway.stop();

  const restarted = await boot(t, { statePath: app.statePath });
  const restored = restarted.gateway.getState().parts;
  assert.deepEqual(restored, before, 'saved parts restored verbatim');
  const next = await tick(restarted);
  assertConservation(before.bloodOxygen, next.bloodOxygen, 'post-restart round');
  assert.equal(next.bloodOxygen.co2ProductionMlMin, 300, 'body parameter override survives restart');
  assert.ok(next.bloodOxygen.co2StoreMl > before.bloodOxygen.co2StoreMl);
  assert.ok(next.bloodOxygen.paco2MmHg > 40);
  await restarted.gateway.stop();
});

test('old archives with only the legacy oxygen fields backfill the CO2 and acid-base fields', async (t) => {
  const oldArchive = {
    bloodOxygen: {
      oxygenConsumptionMlMin: 300,
      oxygenSupplyMlMin: 300,
      spo2Percent: 97,
      oxygenDeficit: 0,
      basalOxygenDemandMlMin: 250,
      activityOxygenDemandMlMin: 0,
      digestionOxygenDemandMlMin: 0,
      basalOxygenModifier: 1,
    },
  };
  const app = await boot(t, { parts: oldArchive });
  const booted = app.gateway.getState().parts.bloodOxygen;
  assert.equal(booted.oxygenConsumptionMlMin, 300, 'old fields stay as archived before the first round');
  assert.equal(booted.co2StoreMl, 0);
  assert.equal(booted.co2ProductionMlMin, 200);
  assert.equal(booted.co2EliminationMlMin, 200);
  assert.equal(booted.paco2MmHg, 40);
  assert.equal(booted.paco2DeviationMmHg, 0);
  assert.equal(booted.hco3MmolL, 24);
  assertClose(booted.ph, PH_BASE, 'backfilled pH', 1e-12);

  const parts = await tick(app);
  const oxygen = parts.bloodOxygen;
  assert.equal(oxygen.oxygenConsumptionMlMin, 250, 'first round recomputes demand');
  assert.equal(oxygen.co2ProductionMlMin, 200);
  assert.ok(Math.abs(oxygen.paco2MmHg - 40) < 1e-4);
  assert.ok(Number.isFinite(oxygen.ph));
  assertJsonValue(oxygen);
});

test('an invalid persisted bloodOxygen state fails the round atomically without advancing the snapshot', async (t) => {
  const validOxygen = {
    oxygenConsumptionMlMin: 250,
    oxygenSupplyMlMin: 250,
    spo2Percent: 97,
    oxygenDeficit: 0,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 0,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    co2StoreMl: 0,
    co2ProductionMlMin: 200,
    co2EliminationMlMin: 200,
    paco2MmHg: 40,
    paco2DeviationMmHg: 0,
    hco3MmolL: 24,
    ph: PH_BASE,
  };
  for (const [label, patch] of [
    ['null CO2 store', { co2StoreMl: null }],
    ['string CO2 store', { co2StoreMl: '0' }],
    ['out-of-range SpO2 for downstream lungs', { spo2Percent: 150 }],
  ]) {
    const app = await boot(t, {
      parts: { bloodOxygen: { ...validOxygen, ...patch } },
    });
    const before = JSON.parse(readFileSync(app.statePath, 'utf8'));
    const result = await app.tick();
    assert.equal(result.failed, true, `${label}: tick fails atomically`);
    const after = JSON.parse(readFileSync(app.statePath, 'utf8'));
    assert.deepEqual(after.snapshot, before.snapshot, `${label}: failed batch leaves snapshot unchanged`);
    assert.deepEqual(
      app.gateway.getState().parts.bloodOxygen,
      before.snapshot.parts.bloodOxygen,
      `${label}: in-memory state stays at the round-start snapshot`,
    );
    await app.gateway.stop();
  }
});
