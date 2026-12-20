import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/kidney/urine-production.ts';

function runHeartbeat({ adh, blood, bodyFluid, heart, adrenal, kidneyState, dt = 60 }) {
  const transfers = [];
  let written;
  heartbeat({
    read: (partId) => {
      if (partId === 'hypothalamusAdh') return adh;
      if (partId === 'blood') return blood;
      if (partId === 'bodyFluid') return bodyFluid;
      if (partId === 'heart') return heart;
      if (partId === 'adrenal') return adrenal;
      if (partId === 'kidney') return kidneyState;
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
    transfer: (...args) => transfers.push(args),
  });
  return { written, transfers };
}

const baselineRequest = {
  reninRelative: 1,
  angiotensinIIRelative: 1,
  urineOsmolalityRequestMOsmKg: 600,
  urineSodiumRequestMmol: 20 / 1440,
  urinePotassiumRequestMmol: 67.5 / 1440,
};

function assertBaselineExtras(written) {
  assert.ok(Math.abs(written.reninRelative - baselineRequest.reninRelative) < 1e-12);
  assert.ok(Math.abs(written.angiotensinIIRelative - baselineRequest.angiotensinIIRelative) < 1e-12);
  assert.ok(Math.abs(written.urineSodiumRequestMmol - baselineRequest.urineSodiumRequestMmol) < 1e-12);
  assert.ok(Math.abs(written.urinePotassiumRequestMmol - baselineRequest.urinePotassiumRequestMmol) < 1e-12);
}

test('kidney exports the request-only module contract', () => {
  assert.equal(id, 'kidney');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    urineProductionRequestMl: { unit: 'mL', mode: 'absolute' },
    reninRelative: { unit: '1', mode: 'absolute' },
    angiotensinIIRelative: { unit: '1', mode: 'absolute' },
    urineOsmolalityRequestMOsmKg: { unit: 'mOsm/kg', mode: 'absolute' },
    urineSodiumRequestMmol: { unit: 'mmol', mode: 'absolute' },
    urinePotassiumRequestMmol: { unit: 'mmol', mode: 'absolute' },
  });
  assert.deepEqual(initialState, {
    urineProductionRequestMl: 0,
    reninRelative: 1,
    angiotensinIIRelative: 1,
    urineOsmolalityRequestMOsmKg: 0,
    urineSodiumRequestMmol: 0,
    urinePotassiumRequestMmol: 0,
  });
});

test('ADH 0.5, 1 and 2 produce 1.5, 1 and 0.25 mL requests over 60 s', () => {
  const cases = [
    [0.5, 1.5],
    [1, 1],
    [2, 0.25],
  ];
  for (const [relativeConcentration, expected] of cases) {
    const { written } = runHeartbeat({ adh: { relativeConcentration } });
    assert.equal(written.urineProductionRequestMl, expected);
    assertBaselineExtras(written);
    assert.ok(
      Math.abs(written.urineOsmolalityRequestMOsmKg - (600 + 600 * (relativeConcentration - 1))) < 1e-12,
    );
  }
});

test('scales the request with io.dt instead of a hard-coded 60 s round', () => {
  const { written } = runHeartbeat({ adh: { relativeConcentration: 2 }, dt: 30 });
  assert.equal(written.urineProductionRequestMl, 0.125);
});

test('a missing or non-finite ADH signal falls back to the baseline request', () => {
  for (const adh of [undefined, {}, { relativeConcentration: Number.NaN }]) {
    const { written } = runHeartbeat({ adh });
    assert.equal(written.urineProductionRequestMl, 1);
  }
});

test('a negative ADH reading clamps to zero before the gain', () => {
  const { written } = runHeartbeat({ adh: { relativeConcentration: -1 } });
  assert.equal(written.urineProductionRequestMl, 2);
});

test('the high-ADH rate clamps at minRelativeRate and never goes negative', () => {
  const { written } = runHeartbeat({ adh: { relativeConcentration: 10 } });
  assert.equal(written.urineProductionRequestMl, 0.25);
});

test('the kidney writes only its own state and never transfers water', () => {
  const { written, transfers } = runHeartbeat({ adh: { relativeConcentration: 1 } });
  assert.deepEqual(Object.keys(written), [
    'urineProductionRequestMl',
    'reninRelative',
    'angiotensinIIRelative',
    'urineOsmolalityRequestMOsmKg',
    'urineSodiumRequestMmol',
    'urinePotassiumRequestMmol',
  ]);
  assert.deepEqual(transfers, []);
});

test('blood GFR scales the request against the 100 mL/min baseline', () => {
  const cases = [
    [100, 1],
    [120, 1.2],
    [60, 0.6],
    [50, 0.5],
    [0, 0],
  ];
  for (const [gfrMlMin, expected] of cases) {
    const { written } = runHeartbeat({
      adh: { relativeConcentration: 1 },
      blood: { gfrMlMin },
    });
    assert.equal(written.urineProductionRequestMl, expected, `GFR ${gfrMlMin}`);
  }

  const lowVolume = runHeartbeat({
    adh: { relativeConcentration: 1 },
    blood: { bloodVolumeMl: 3000, gfrMlMin: 60 },
  }).written;
  assert.equal(
    lowVolume.urineProductionRequestMl,
    0.6,
    'a volume loss that halves GFR to 60 cuts the request to 60%',
  );

  const diluted = runHeartbeat({
    adh: { relativeConcentration: 0.5 },
    blood: { gfrMlMin: 50 },
  }).written;
  assert.equal(diluted.urineProductionRequestMl, 0.75, 'the ADH rate stays orthogonal');
});

test('a missing blood part leaves the request at the ADH-only baseline', () => {
  const request = runHeartbeat({
    adh: { relativeConcentration: 2 },
  }).written;
  assert.equal(request.urineProductionRequestMl, 0.25);
});

test('an invalid loaded blood reading fails the round without writing', () => {
  const invalid = [
    ['empty blood', {}],
    ['missing GFR', { bloodVolumeMl: 5000 }],
    ['NaN GFR', { gfrMlMin: Number.NaN }],
    ['infinite GFR', { gfrMlMin: Number.POSITIVE_INFINITY }],
    ['negative GFR', { gfrMlMin: -1 }],
    ['non-numeric GFR', { gfrMlMin: '100' }],
    ['null GFR', { gfrMlMin: null }],
    ['null blood', null],
    ['non-object blood', 42],
  ];
  for (const [label, blood] of invalid) {
    const writes = [];
    assert.throws(
      () => heartbeat({
        read: (partId) => {
          if (partId === 'hypothalamusAdh') return { relativeConcentration: 1 };
          if (partId === 'blood') return blood;
          return undefined;
        },
        actions: [],
        dt: 60,
        simulatedSeconds: 60,
        write: (next) => { writes.push(next); },
      }),
      Error,
      label,
    );
    assert.equal(writes.length, 0, `${label}: the round must not write`);
  }
});

async function variantContract(modulePath) {
  const module = await import(modulePath);
  assert.equal(module.id, 'kidney');
  assert.deepEqual(module.actionTypes, []);
  assert.deepEqual(module.fields, {
    urineProductionRequestMl: { unit: 'mL', mode: 'absolute' },
  });
  assert.deepEqual(module.initialState, { urineProductionRequestMl: 0 });
  return module;
}

function runVariant(heartbeat, { adh, dt = 60, reads = true } = {}) {
  const transfers = [];
  let written;
  heartbeat({
    read: (partId) => {
      if (!reads) throw new Error(`unexpected read: ${partId}`);
      return partId === 'hypothalamusAdh' ? adh : undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
    transfer: (...args) => transfers.push(args),
  });
  return { written, transfers };
}

test('central DI kidney keeps the kidney contract and widens only the low-ADH range', async () => {
  const central = await variantContract('../organs/human-organs/kidney/urine-production-di-central.ts');

  assert.equal(runVariant(central.heartbeat, { adh: { relativeConcentration: 0 } }).written.urineProductionRequestMl, 4);
  assert.equal(runVariant(central.heartbeat, { adh: { relativeConcentration: 1 } }).written.urineProductionRequestMl, 1);
  assert.equal(runVariant(central.heartbeat, { adh: { relativeConcentration: 3 } }).written.urineProductionRequestMl, 0.25);
  assert.equal(runVariant(central.heartbeat, { adh: { relativeConcentration: 10 } }).written.urineProductionRequestMl, 0.25);
  assert.equal(runVariant(central.heartbeat, { adh: { relativeConcentration: 0 }, dt: 30 }).written.urineProductionRequestMl, 2);
  assert.equal(runVariant(central.heartbeat, { adh: undefined }).written.urineProductionRequestMl, 1);
  assert.equal(runVariant(central.heartbeat, { adh: { relativeConcentration: -1 } }).written.urineProductionRequestMl, 4);

  const { written, transfers } = runVariant(central.heartbeat, { adh: { relativeConcentration: 0 } });
  assert.deepEqual(Object.keys(written), ['urineProductionRequestMl']);
  assert.deepEqual(transfers, []);
});

test('nephrogenic DI kidney keeps the kidney contract and ignores ADH entirely', async () => {
  const nephrogenic = await variantContract('../organs/human-organs/kidney/urine-production-di-nephrogenic.ts');

  for (const adh of [undefined, {}, { relativeConcentration: 0 }, { relativeConcentration: 1 }, { relativeConcentration: 10 }]) {
    const { written, transfers } = runVariant(nephrogenic.heartbeat, { adh, reads: false });
    assert.deepEqual(written, { urineProductionRequestMl: 4 });
    assert.deepEqual(transfers, []);
  }
  assert.equal(runVariant(nephrogenic.heartbeat, { adh: undefined, dt: 30, reads: false }).written.urineProductionRequestMl, 2);
  assert.ok(4 * 1440 > 3000, 'four mL/min is a DI-like daily output above 3 L/day');
});

test('urine osmolality request tracks ADH and clamps to 50..1200 mOsm/kg', () => {
  assert.equal(runHeartbeat({ adh: { relativeConcentration: 0 } }).written.urineOsmolalityRequestMOsmKg, 50);
  assert.equal(runHeartbeat({ adh: { relativeConcentration: 1 } }).written.urineOsmolalityRequestMOsmKg, 600);
  assert.equal(runHeartbeat({ adh: { relativeConcentration: 2 } }).written.urineOsmolalityRequestMOsmKg, 1200);
  assert.equal(runHeartbeat({ adh: { relativeConcentration: 3 } }).written.urineOsmolalityRequestMOsmKg, 1200);
  assert.equal(runHeartbeat({ adh: { relativeConcentration: 0.05 } }).written.urineOsmolalityRequestMOsmKg, 50);
});

test('low ECF volume, high plasma sodium and high ANP activate the RAAS/ANP direction lanes', () => {
  const baseline = runHeartbeat({}).written;
  const lowVolume = runHeartbeat({
    bodyFluid: { ecfWaterMl: 9000, plasmaSodiumMmolL: 140 },
  }).written;
  assert.ok(lowVolume.reninRelative > 1, String(lowVolume.reninRelative));
  assert.ok(lowVolume.angiotensinIIRelative > 1, String(lowVolume.angiotensinIIRelative));
  assert.ok(lowVolume.urineSodiumRequestMmol < baseline.urineSodiumRequestMmol);

  const highVolume = runHeartbeat({
    bodyFluid: { ecfWaterMl: 11000, plasmaSodiumMmolL: 140 },
  }).written;
  assert.ok(highVolume.reninRelative < 1, String(highVolume.reninRelative));
  assert.ok(highVolume.angiotensinIIRelative < 1, String(highVolume.angiotensinIIRelative));
  assert.ok(highVolume.urineSodiumRequestMmol > baseline.urineSodiumRequestMmol);

  const highSodium = runHeartbeat({
    bodyFluid: { ecfWaterMl: 10000, plasmaSodiumMmolL: 147 },
  }).written;
  assert.ok(highSodium.reninRelative < 1, String(highSodium.reninRelative));
  assert.ok(highSodium.urineSodiumRequestMmol > baseline.urineSodiumRequestMmol);

  const highAnp = runHeartbeat({ heart: { anpRelative: 2 } }).written;
  assert.ok(highAnp.reninRelative < baseline.reninRelative, String(highAnp.reninRelative));
  assert.ok(highAnp.urineSodiumRequestMmol > baseline.urineSodiumRequestMmol);
});

test('aldosterone retends sodium and promotes potassium excretion', () => {
  const baseline = runHeartbeat({}).written;
  const highAldo = runHeartbeat({ adrenal: { aldosteroneRelative: 2 } }).written;
  assert.ok(highAldo.urineSodiumRequestMmol < baseline.urineSodiumRequestMmol);
  assert.ok(highAldo.urinePotassiumRequestMmol > baseline.urinePotassiumRequestMmol);
  assert.equal(highAldo.urinePotassiumRequestMmol, baseline.urinePotassiumRequestMmol * 1.5);

  const lowAldo = runHeartbeat({ adrenal: { aldosteroneRelative: 0.5 } }).written;
  assert.ok(lowAldo.urineSodiumRequestMmol > baseline.urineSodiumRequestMmol);
  assert.ok(lowAldo.urinePotassiumRequestMmol < baseline.urinePotassiumRequestMmol);
});

test('GFR factor scales sodium and potassium requests while preserving their factor ratios', () => {
  const normal = runHeartbeat({ blood: { gfrMlMin: 100 } }).written;
  const half = runHeartbeat({ blood: { gfrMlMin: 50 } }).written;
  assert.ok(Math.abs(half.urineSodiumRequestMmol - normal.urineSodiumRequestMmol * 0.5) < 1e-15);
  assert.ok(Math.abs(half.urinePotassiumRequestMmol - normal.urinePotassiumRequestMmol * 0.5) < 1e-15);
  assert.ok(Math.abs(half.urineProductionRequestMl - normal.urineProductionRequestMl * 0.5) < 1e-15);
});

test('renin and angiotensin II lag toward targets with their time constants and preserve previous state', () => {
  const oneMinute = runHeartbeat({
    bodyFluid: { ecfWaterMl: 9000, plasmaSodiumMmolL: 140 },
    kidneyState: { reninRelative: 1, angiotensinIIRelative: 1 },
    dt: 60,
  }).written;
  assert.ok(oneMinute.reninRelative > 1 && oneMinute.reninRelative < 1.02);
  assert.ok(oneMinute.angiotensinIIRelative > 1);
  const sustained = runHeartbeat({
    bodyFluid: { ecfWaterMl: 9000, plasmaSodiumMmolL: 140 },
    kidneyState: { reninRelative: 3, angiotensinIIRelative: 3 },
    dt: 0,
  }).written;
  assert.equal(sustained.reninRelative, 3);
  assert.equal(sustained.angiotensinIIRelative, 3);
  assert.equal(sustained.urineProductionRequestMl, 0);
  assert.equal(sustained.urineSodiumRequestMmol, 0);
  assert.equal(sustained.urinePotassiumRequestMmol, 0);
  assert.notEqual(sustained.urineOsmolalityRequestMOsmKg, 0);
});

test('missing optional upstream parts fall back to baseline but present invalid fields fail without writing', () => {
  const fallback = runHeartbeat({ adh: { relativeConcentration: 1 } }).written;
  assertBaselineExtras(fallback);
  assert.equal(fallback.urineOsmolalityRequestMOsmKg, 600);

  const invalidInputs = [
    { label: 'bodyFluid ecf negative', bodyFluid: { ecfWaterMl: -1, plasmaSodiumMmolL: 140 } },
    { label: 'bodyFluid ecf NaN', bodyFluid: { ecfWaterMl: Number.NaN, plasmaSodiumMmolL: 140 } },
    { label: 'bodyFluid sodium string', bodyFluid: { ecfWaterMl: 10000, plasmaSodiumMmolL: '140' } },
    { label: 'bodyFluid null', bodyFluid: null },
    { label: 'heart anp negative', heart: { anpRelative: -0.1 } },
    { label: 'heart anp NaN', heart: { anpRelative: Number.NaN } },
    { label: 'adrenal aldo negative', adrenal: { aldosteroneRelative: -1 } },
    { label: 'adrenal aldo non-numeric', adrenal: { aldosteroneRelative: '1' } },
    { label: 'own renin invalid', kidneyState: { reninRelative: Number.NaN } },
  ];
  for (const invalid of invalidInputs) {
    const writes = [];
    assert.throws(
      () => heartbeat({
        read: (partId) => {
          if (partId === 'hypothalamusAdh') return { relativeConcentration: 1 };
          if (partId === 'blood') return { gfrMlMin: 100 };
          if (partId === 'bodyFluid') return invalid.bodyFluid;
          if (partId === 'heart') return invalid.heart;
          if (partId === 'adrenal') return invalid.adrenal;
          if (partId === 'kidney') return invalid.kidneyState;
          return undefined;
        },
        actions: [],
        dt: 60,
        simulatedSeconds: 60,
        write: (next) => { writes.push(next); },
      }),
      Error,
      invalid.label,
    );
    assert.equal(writes.length, 0, `${invalid.label}: the round must not write`);
  }
});
