import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertJsonValue } from '../json-safe.js';
import { resolveCircadianHour } from '../lib/circadian.js';
import { loadParameters, setWorkerParameterConfig } from '../lib/parameters.js';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/pineal/melatonin.ts';

const parametersUrl = new URL(
  '../organs/human-organs/pineal/melatonin.parameters.json',
  import.meta.url,
);

function round(simulatedSeconds, wallTimeMs) {
  let written;
  heartbeat({
    read: () => undefined,
    actions: [],
    dt: 60,
    simulatedSeconds,
    ...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
    write: (next) => { written = next; },
  });
  return written;
}

function atLocalHour(hour) {
  setWorkerParameterConfig({ profile: { timezoneOffsetMin: 0 } });
  return round(0, hour * 3600 * 1000);
}

function runPineal({
  hour,
  simulatedSeconds = 0,
  dt = 60,
  sleep,
  autonomic,
  climate,
  prev,
} = {}) {
  setWorkerParameterConfig({ profile: { timezoneOffsetMin: 0 } });
  let written;
  heartbeat({
    read: (partId) => {
      if (partId === 'pineal') return prev;
      if (partId === 'sleep') return sleep;
      if (partId === 'autonomic') return autonomic;
      if (partId === 'climate') return climate;
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds,
    ...(hour !== undefined ? { wallTimeMs: hour * 3600 * 1000 } : {}),
    write: (next) => { written = next; },
  });
  return written;
}

function legacyExpected({
  hour,
  simulatedSeconds = 0,
  dt = 60,
  sleep,
  autonomic,
  prev,
}) {
  const baseHour = hour !== undefined
    ? resolveCircadianHour(hour * 3600 * 1000, { periodHours: 24, phaseShiftHours: 0 })
    : resolveCircadianHour(simulatedSeconds * 1000, {
      periodHours: 24,
      phaseShiftHours: 0,
      timezoneOffsetMin: 0,
    });
  const curve = Math.min(
    2,
    Math.max(0, 1 + 0.8 * Math.cos((2 * Math.PI * (baseHour - 2)) / 24)),
  );
  let target = curve;
  if (sleep !== undefined) {
    const sleeping = sleep.sleeping === true;
    const dayHour = ((baseHour % 24) + 24) % 24;
    const solarLux = dayHour <= 6.5 || dayHour >= 18.5
      ? 0
      : 1000 * Math.sin(Math.PI * ((dayHour - 6.5) / 12));
    const retinalLux = sleeping ? solarLux * 0.05 : Math.max(solarLux, 120);
    const photicSuppression = retinalLux > 0 ? retinalLux / (retinalLux + 100) : 0;
    const rawSympathetic = autonomic?.sympatheticMm;
    const sympatheticMm = typeof rawSympathetic === 'number' && Number.isFinite(rawSympathetic)
      ? Math.min(100, Math.max(0, rawSympathetic))
      : 0;
    const sympatheticFactor = 1 - 0.35 * (sympatheticMm / 100);
    const minFloor = Math.max(0, 1 - 0.8);
    const nightDrive = Math.max(0, curve - minFloor);
    target = Math.min(
      2,
      Math.max(0, minFloor + nightDrive * (1 - photicSuppression) * sympatheticFactor),
    );
  }
  const prevValue = prev?.melatoninRelative;
  const dtMin = Math.max(0, dt / 60);
  const melatoninRelative = typeof prevValue === 'number' && Number.isFinite(prevValue)
    ? (dtMin <= 0
      ? Math.min(2, Math.max(0, prevValue))
      : Math.min(
        2,
        Math.max(0, target + (prevValue - target) * 2 ** (-dtMin / 39.4)),
      ))
    : target;
  return { melatoninRelative, circadianPhaseShiftMin: 0 };
}

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

test('pineal exports the melatonin contract without actions', () => {
  assert.equal(id, 'pineal');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    melatoninRelative: { unit: '1', mode: 'absolute' },
    circadianPhaseShiftMin: { unit: 'min', mode: 'absolute' },
  });
  assert.deepEqual(initialState, { melatoninRelative: 1, circadianPhaseShiftMin: 0 });
});

test('the pineal parameters are all design values with no source', () => {
  const data = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.owner, 'pineal');

  const byId = Object.fromEntries(
    data.parameters.map((parameter) => [parameter.id, parameter]),
  );
  const expected = {
    'pineal.melatoninBaseRelative': { value: 1, unit: '1' },
    'pineal.melatoninAmplitudeRelative': { value: 0.8, unit: '1' },
    'pineal.melatoninPeakHour': { value: 2, unit: 'h' },
    'pineal.melatoninPeriodHours': { value: 24, unit: 'h' },
    'pineal.phaseShiftHours': { value: 0, unit: 'h' },
    'pineal.photicHalfMaxLux': { value: 100, unit: 'lx', source: 'SRC-ZEITZER-2000' },
    'pineal.awakeNightRoomLux': { value: 120, unit: 'lx' },
    'pineal.daylightPeakLux': { value: 1000, unit: 'lx' },
    'pineal.eyelidTransmittance': { value: 0.05, unit: '1' },
    'pineal.responseHalfTimeMin': { value: 39.4, unit: 'min' },
    'pineal.prcCriticalHour': { value: 5, unit: 'h' },
    'pineal.prcGainMinPerHour': { value: 67, unit: 'min/h', source: 'SRC-ST-HILAIRE-2012' },
    'pineal.prcMaxCumulativeShiftMin': { value: 180, unit: 'min' },
  };
  assert.deepEqual(Object.keys(byId).sort(), Object.keys(expected).sort());

  for (const [parameterId, { value, unit, source = null }] of Object.entries(expected)) {
    assert.equal(byId[parameterId].value, value, `${parameterId}: value`);
    assert.equal(byId[parameterId].unit, unit, `${parameterId}: unit`);
    assert.equal(byId[parameterId].status, 'design', `${parameterId}: status`);
    assert.equal(byId[parameterId].source, source, `${parameterId}: source`);
    assert.ok(Array.isArray(byId[parameterId].range), `${parameterId}: range`);
  }

  assert.deepEqual(
    loadParameters(parametersUrl),
    Object.fromEntries(
      Object.entries(expected).map(([parameterId, { value }]) => [parameterId, value]),
    ),
  );
});

test('the design curve peaks at local 02:00 and bottoms out at 14:00', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  assertClose(atLocalHour(2).melatoninRelative, 1.8, '02:00 peak');
  assertClose(atLocalHour(14).melatoninRelative, 0.2, '14:00 trough');
  assertClose(atLocalHour(8).melatoninRelative, 1, '08:00 midpoint');
  assertClose(
    atLocalHour(0).melatoninRelative,
    1 + 0.8 * Math.cos((2 * Math.PI * (0 - 2)) / 24),
    'midnight is not a special case',
  );
});

test('the curve follows wallTimeMs and repeats every 24 hours', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (const hour of [0, 1.5, 2, 8, 14, 23.75]) {
    const first = atLocalHour(hour);
    assert.deepEqual(atLocalHour(hour + 24), first, `hour ${hour} + 24 h`);
    assert.deepEqual(atLocalHour(hour + 72), first, `hour ${hour} + 72 h`);
  }

  assert.notDeepEqual(round(2 * 3600), round(14 * 3600));
  assert.deepEqual(round(120), round(120));
});

test('the curve stays inside 0-2 and every write is finite and JSON-safe', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (let hour = 0; hour < 48; hour += 0.5) {
    const written = atLocalHour(hour);
    assert.ok(
      written.melatoninRelative >= 0 && written.melatoninRelative <= 2,
      `hour ${hour}: range`,
    );
    assert.ok(Number.isFinite(written.melatoninRelative), `hour ${hour}: finite`);
    assertJsonValue(written);
    assert.deepEqual(JSON.parse(JSON.stringify(written)), written);
  }
});

test('the circadian target uses the 39.4 minute response even without sleep', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  setWorkerParameterConfig({ profile: { timezoneOffsetMin: 0 } });
  let written;
  heartbeat({
    read: (partId) => (partId === 'pineal' ? { melatoninRelative: 1.8 } : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 0,
    wallTimeMs: 14 * 3600 * 1000,
    write: (next) => { written = next; },
  });
  assertClose(
    written.melatoninRelative,
    0.2 + 1.6 * 2 ** (-1 / 39.4),
    'one minute from peak toward the afternoon trough',
  );
});

test('when sleep module is loaded, nocturnal room light suppresses melatonin vs dark sleep', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  setWorkerParameterConfig({ profile: { timezoneOffsetMin: 0 } });
  const runAt = (sleeping, hour = 2) => {
    let written;
    heartbeat({
      read: (partId) => (partId === 'sleep' ? { sleeping } : undefined),
      actions: [],
      dt: 60,
      simulatedSeconds: 0,
      wallTimeMs: hour * 3600 * 1000,
      write: (next) => { written = next; },
    });
    return written;
  };
  const awakeNight = runAt(false, 2);
  const asleepNight = runAt(true, 2);
  assert.ok(asleepNight.melatoninRelative > 1.75, 'darkness sleep allows peak melatonin');
  assert.ok(awakeNight.melatoninRelative < 1.1, 'awake indoor light suppresses nocturnal melatonin');
  assert.ok(awakeNight.melatoninRelative < asleepNight.melatoninRelative);
});

test('without explicit lightLux the legacy melatonin path is preserved bit-for-bit', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const cases = [
    { hour: 2 },
    { hour: 14 },
    { hour: 22.5, sleep: { sleeping: false } },
    { hour: 2, sleep: { sleeping: false } },
    { hour: 2, sleep: { sleeping: true } },
    { hour: 12, sleep: { sleeping: false }, autonomic: { sympatheticMm: 80 } },
    { hour: 23.5, sleep: { sleeping: false }, prev: { melatoninRelative: 1.4 }, dt: 180 },
    { simulatedSeconds: 8 * 3600, sleep: { sleeping: true } },
    { hour: 2, sleep: { sleeping: false }, dt: 0, prev: { melatoninRelative: 1.2 } },
    { hour: 9, sleep: { sleeping: false }, climate: { lightLux: null } },
    { hour: 9, sleep: { sleeping: false }, climate: { lightLux: -5 } },
    { hour: 9, sleep: { sleeping: false }, climate: { lightLux: '500' } },
    { hour: 9, sleep: { sleeping: false }, climate: { lightLux: Number.NaN } },
    { hour: 9, sleep: { sleeping: false }, climate: {} },
  ];
  for (const [index, options] of cases.entries()) {
    assert.deepEqual(
      runPineal(options),
      legacyExpected(options),
      `legacy case #${index}`,
    );
  }
});

test('explicit climate.lightLux replaces solar/room proxies and 0 lx is explicit darkness', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const minFloor = Math.max(0, 1 - 0.8);
  const darkAwake = runPineal({ hour: 2, dt: 0, sleep: { sleeping: false }, climate: { lightLux: 0 } });
  assertClose(darkAwake.melatoninRelative, 1.8, 'explicit 0 lx -> darkness, no suppression');
  assert.equal(darkAwake.circadianPhaseShiftMin, 0);

  const roomLegacy = runPineal({ hour: 2, dt: 0, sleep: { sleeping: false } });
  assertClose(roomLegacy.melatoninRelative, minFloor + (1.8 - minFloor) * (1 - 120 / 220), 'legacy 120 lx room proxy');
  assert.ok(darkAwake.melatoninRelative > roomLegacy.melatoninRelative);

  const bright = runPineal({ hour: 2, dt: 0, sleep: { sleeping: false }, climate: { lightLux: 1000 } });
  assertClose(
    bright.melatoninRelative,
    minFloor + (1.8 - minFloor) * (1 - 1000 / 1100),
    'explicit 1000 lx suppression',
  );

  const noonCurve = 1 + 0.8 * Math.cos((2 * Math.PI * (12 - 2)) / 24);
  const darkNoon = runPineal({ hour: 12, dt: 0, sleep: { sleeping: false }, climate: { lightLux: 0 } });
  assertClose(darkNoon.melatoninRelative, noonCurve, 'explicit 0 lx ignores legacy solar proxy');
  const legacyNoon = runPineal({ hour: 12, dt: 0, sleep: { sleeping: false } });
  assert.ok(legacyNoon.melatoninRelative < noonCurve, 'legacy noon solar proxy suppresses');

  const asleepBright = runPineal({ hour: 2, dt: 0, sleep: { sleeping: true }, climate: { lightLux: 1000 } });
  assertClose(
    asleepBright.melatoninRelative,
    minFloor + (1.8 - minFloor) * (1 - 50 / 150),
    'sleeping explicit lux passes through 0.05 eyelid transmittance',
  );

  const sleepUnloaded = runPineal({ hour: 2, dt: 60, climate: { lightLux: 1000 } });
  const expectedUnloadedShift = 67 * (1000 / 1100) * Math.sin((2 * Math.PI * (2 - 5)) / 24) * (1 / 60);
  assertClose(sleepUnloaded.circadianPhaseShiftMin, expectedUnloadedShift, 'explicit lux shifts phase without sleep module', 1e-12);
  const shiftedBioHour = 2 + expectedUnloadedShift / 60;
  const expectedUnloadedCurve = 1 + 0.8 * Math.cos((2 * Math.PI * (shiftedBioHour - 2)) / 24);
  assertClose(sleepUnloaded.melatoninRelative, expectedUnloadedCurve, 'no sleep module -> no acute suppression');
});

test('explicit light shifts circadianPhaseShiftMin with PRC timing: evening delay, morning advance, critical hour zero', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const gain = 67;
  const drive = 1000 / 1100;
  const evening = runPineal({
    hour: 23, dt: 3600, sleep: { sleeping: false }, climate: { lightLux: 1000 },
  });
  assertClose(
    evening.circadianPhaseShiftMin,
    gain * drive * Math.sin((2 * Math.PI * 18) / 24),
    '23:00 evening delay',
    1e-9,
  );
  assert.ok(evening.circadianPhaseShiftMin < 0);
  assertClose(evening.circadianPhaseShiftMin, -60.90909090909091, 'evening delay magnitude', 1e-9);

  const morning = runPineal({
    hour: 8, dt: 3600, sleep: { sleeping: false }, climate: { lightLux: 1000 },
  });
  assertClose(
    morning.circadianPhaseShiftMin,
    gain * drive * Math.sin(Math.PI / 4),
    '08:00 morning advance',
    1e-9,
  );
  assert.ok(morning.circadianPhaseShiftMin > 0);

  const critical = runPineal({
    hour: 5, dt: 3600, sleep: { sleeping: false }, climate: { lightLux: 1000 },
  });
  assertClose(critical.circadianPhaseShiftMin, 0, '05:00 critical phase gives zero shift', 1e-12);

  const afternoon = runPineal({ hour: 14, dt: 3600, climate: { lightLux: 1000 } });
  assert.ok(afternoon.circadianPhaseShiftMin > 0, 'no subjective-day dead zone');
  assertClose(
    afternoon.circadianPhaseShiftMin,
    gain * drive * Math.sin((2 * Math.PI * 9) / 24),
    '14:00 small advance',
    1e-9,
  );
});

test('PRC drive uses a logistic lux dose, eyelid attenuation, and clamps cumulative shift to +/-180 min', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const hundred = runPineal({
    hour: 23, dt: 3600, sleep: { sleeping: false }, climate: { lightLux: 100 },
  });
  assertClose(hundred.circadianPhaseShiftMin, -33.5, '100 lx drive=0.5 -> -33.5 min/h', 1e-9);
  const dark = runPineal({
    hour: 23, dt: 3600, sleep: { sleeping: false }, climate: { lightLux: 0 },
  });
  assert.equal(dark.circadianPhaseShiftMin, 0, '0 lx has no PRC drive');

  const asleep = runPineal({
    hour: 23, dt: 3600, sleep: { sleeping: true }, climate: { lightLux: 1000 },
  });
  assertClose(asleep.circadianPhaseShiftMin, -67 / 3, 'eyelid 0.05 reduces 1000 lx drive to 1/3', 1e-9);

  const clampedDelay = runPineal({
    hour: 23,
    dt: 3600,
    sleep: { sleeping: false },
    climate: { lightLux: 1000 },
    prev: { melatoninRelative: 1, circadianPhaseShiftMin: -170 },
  });
  assert.equal(clampedDelay.circadianPhaseShiftMin, -180, 'negative clamp at -180');

  const clampedAdvance = runPineal({
    hour: 8,
    dt: 3600,
    sleep: { sleeping: false },
    climate: { lightLux: 1000 },
    prev: { melatoninRelative: 1, circadianPhaseShiftMin: 175 },
  });
  assert.equal(clampedAdvance.circadianPhaseShiftMin, 180, 'positive clamp at +180');

  const outOfRangePrev = runPineal({
    hour: 23,
    sleep: { sleeping: false },
    prev: { melatoninRelative: 1, circadianPhaseShiftMin: -9999 },
  });
  assert.equal(outOfRangePrev.circadianPhaseShiftMin, -180, 'stored out-of-range shift clamps on read');

  const noTime = runPineal({
    hour: 23,
    dt: 0,
    sleep: { sleeping: false },
    climate: { lightLux: 1000 },
    prev: { melatoninRelative: 1, circadianPhaseShiftMin: -10 },
  });
  assert.equal(noTime.circadianPhaseShiftMin, -10, 'dt <= 0 keeps shift unchanged');
});

test('persisted phase shift moves the circadian curve; null clears the light without growing the shift', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const cleared = runPineal({
    hour: 23,
    dt: 60,
    climate: { lightLux: null },
    prev: { melatoninRelative: 1, circadianPhaseShiftMin: -60 },
  });
  const biologicalHour = 22;
  const curve = 1 + 0.8 * Math.cos((2 * Math.PI * (biologicalHour - 2)) / 24);
  assertClose(curve, 1.4, 'shifted biological hour 22:00 sits on curve 1.4');
  assertClose(
    cleared.melatoninRelative,
    curve + (1 - curve) * 2 ** (-1 / 39.4),
    'curve uses shifted biological hour',
    1e-12,
  );
  assert.equal(cleared.circadianPhaseShiftMin, -60, 'null light keeps committed shift');

  const fromShifted = runPineal({
    hour: 8,
    dt: 3600,
    climate: { lightLux: 1000 },
    prev: { circadianPhaseShiftMin: -60 },
  });
  const expectedShift = -60 + 67 * (1000 / 1100) * Math.sin((2 * Math.PI * (7 - 5)) / 24);
  assertClose(fromShifted.circadianPhaseShiftMin, expectedShift, 'PRC wave uses shifted biological hour', 1e-9);
  const finalHour = ((8 + expectedShift / 60) % 24 + 24) % 24;
  const expectedCurve = Math.min(
    2,
    Math.max(0, 1 + 0.8 * Math.cos((2 * Math.PI * (finalHour - 2)) / 24)),
  );
  assertClose(fromShifted.melatoninRelative, expectedCurve, 'curve uses post-update shift', 1e-9);
});

test('pineal phase state stays finite and JSON-safe across light/hours/shift bounds', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  for (let hour = 0; hour < 24; hour += 1.5) {
    for (const lux of [0, 1, 100, 1000, 8000]) {
      for (const shift of [-175, 0, 175]) {
        const written = runPineal({
          hour,
          dt: 60,
          sleep: { sleeping: hour < 6 },
          climate: { lightLux: lux },
          prev: { melatoninRelative: 1, circadianPhaseShiftMin: shift },
        });
        assertJsonValue(written);
        assert.ok(Number.isFinite(written.melatoninRelative));
        assert.ok(written.melatoninRelative >= 0 && written.melatoninRelative <= 2);
        assert.ok(Number.isFinite(written.circadianPhaseShiftMin));
        assert.ok(written.circadianPhaseShiftMin >= -180 && written.circadianPhaseShiftMin <= 180);
        assert.deepEqual(JSON.parse(JSON.stringify(written)), written);
      }
    }
  }
});

test('old frozen parameter files without PRC keys use design defaults; invalid overrides reject', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const reference = 'organs/human-organs/pineal/melatonin.parameters.json';
  const oldValues = {
    'pineal.melatoninBaseRelative': 1,
    'pineal.melatoninAmplitudeRelative': 0.8,
    'pineal.melatoninPeakHour': 2,
    'pineal.melatoninPeriodHours': 24,
    'pineal.phaseShiftHours': 0,
    'pineal.photicHalfMaxLux': 100,
    'pineal.awakeNightRoomLux': 120,
    'pineal.daylightPeakLux': 1000,
    'pineal.eyelidTransmittance': 0.05,
    'pineal.responseHalfTimeMin': 39.4,
  };
  setWorkerParameterConfig({
    profile: { timezoneOffsetMin: 0 },
    parameterFiles: { [reference]: oldValues },
  });
  const oldModule = await import('../organs/human-organs/pineal/melatonin.ts?old-frozen-params');
  let written;
  oldModule.heartbeat({
    read: (partId) => (partId === 'climate' ? { lightLux: 1000 } : undefined),
    actions: [],
    dt: 3600,
    simulatedSeconds: 0,
    wallTimeMs: 23 * 3600 * 1000,
    write: (next) => { written = next; },
  });
  assertClose(written.circadianPhaseShiftMin, -67 * (1000 / 1100), 'old frozen params fall back to gain 67', 1e-9);

  setWorkerParameterConfig({ parameters: { 'pineal.prcGainMinPerHour': -1 } });
  await assert.rejects(
    import('../organs/human-organs/pineal/melatonin.ts?negative-prc-gain'),
    /pineal\.prcGainMinPerHour/,
  );
  setWorkerParameterConfig({ parameters: { 'pineal.prcCriticalHour': 25 } });
  await assert.rejects(
    import('../organs/human-organs/pineal/melatonin.ts?out-of-range-prc-hour'),
    /pineal\.prcCriticalHour/,
  );
  setWorkerParameterConfig({ parameters: { 'pineal.prcMaxCumulativeShiftMin': -5 } });
  await assert.rejects(
    import('../organs/human-organs/pineal/melatonin.ts?negative-prc-max'),
    /pineal\.prcMaxCumulativeShiftMin/,
  );
});
