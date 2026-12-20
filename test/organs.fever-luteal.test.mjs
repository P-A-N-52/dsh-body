import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadParameters, setWorkerParameterConfig } from '../lib/parameters.js';
import { assertJsonValue } from '../json-safe.js';
import * as feverDriveModule from '../organs/human-organs/immune/fever-drive.ts';
import {
  appliedFeverOffsetC,
  appliedLutealOffsetC,
  nonnegativeFeverOffsetC,
} from '../organs/human-organs/brain/thermoregulation-fever.ts';
import * as thermoregulationModule from '../organs/human-organs/brain/thermoregulation.ts';
import { sweatRequestMl, heartbeat as sweatHeartbeat } from '../organs/human-organs/skin/sweat.ts';
import { computeSecondaryChannels } from '../organs/human-organs/brain/interoception-senses.ts';
import { loadInteroceptionParams } from '../organs/human-organs/brain/interoception-params.ts';
import { heartbeat as ventilationHeartbeat } from '../organs/human-organs/lungs/ventilation.ts';

const feverParametersUrl = new URL('../organs/human-organs/immune/fever-drive.parameters.json', import.meta.url);
const thermoParametersUrl = new URL('../organs/human-organs/brain/thermoregulation.parameters.json', import.meta.url);

const MAX_OFFSET_C = 1.5;
const RISE_HALF_TIME_MIN = 45;
const DECAY_HALF_TIME_MIN = 90;

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function feverRound({ state, actions = [], dt = 60 } = {}) {
  const writes = [];
  feverDriveModule.heartbeat({
    read(partId) {
      assert.equal(partId, 'feverDrive');
      return state;
    },
    actions,
    dt,
    write(next) { writes.push(next); },
  });
  assert.equal(writes.length, 1, 'feverDrive writes exactly one full state');
  return writes.at(-1);
}

function thermoRound({ state, ovaries, feverPublished = 0, wallTimeMs, dt = 60 } = {}) {
  const writes = [];
  thermoregulationModule.heartbeat({
    read(partId) {
      if (partId === 'thermoregulation') return state;
      if (partId === 'ovaries') return ovaries;
      if (partId === 'bloodOxygen') return { oxygenConsumptionMlMin: 250 };
      if (partId === 'skin') return { sweatVolumeMl: 0 };
      if (partId === 'sleep') return { sleeping: false };
      if (partId === 'climate') return { airTemperatureC: 25, relativeHumidityPct: 50 };
      if (partId === 'clothing') return undefined;
      if (partId === 'physicalActivity') return undefined;
      return undefined;
    },
    readPublished(id) {
      if (id === 'feverDrive') return { setpointOffsetC: feverPublished };
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    ...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
    write(next) { writes.push(next); },
  });
  assert.equal(writes.length, 1, 'thermoregulation writes exactly one full state');
  return writes.at(-1);
}

test('feverDrive exports the minimal inflammation drive contract without transfers or resetOnStart', () => {
  assert.equal(feverDriveModule.id, 'feverDrive');
  assert.deepEqual(feverDriveModule.actionTypes, ['set_inflammation']);
  assert.deepEqual(feverDriveModule.fields, {
    inflammationSeverity: { unit: '1', mode: 'absolute' },
    inflammationRemainingMin: { unit: 'min', mode: 'absolute' },
    pyrogenicDrive: { unit: '1', mode: 'absolute' },
    setpointOffsetC: { unit: '°C', mode: 'absolute' },
  });
  assert.deepEqual(feverDriveModule.initialState, {
    inflammationSeverity: 0,
    inflammationRemainingMin: 0,
    pyrogenicDrive: 0,
    setpointOffsetC: 0,
  });
  assertJsonValue(feverDriveModule.initialState);
  for (const [name, field] of Object.entries(feverDriveModule.fields)) {
    assert.equal(field.transferIn, undefined, `${name} has no transferIn`);
    assert.equal(field.transferOut, undefined, `${name} has no transferOut`);
  }
  assert.equal(Object.hasOwn(feverDriveModule, 'resetOnStart'), false);
});

test('feverDrive and thermoregulation luteal parameters keep defaults, units, statuses and sources', () => {
  const fever = JSON.parse(readFileSync(feverParametersUrl, 'utf8'));
  assert.equal(fever.schemaVersion, 1);
  assert.equal(fever.owner, 'feverDrive');
  assert.deepEqual(fever.parameters.map((parameter) => parameter.id), [
    'feverDrive.maxSetpointOffsetC',
    'feverDrive.riseHalfTimeMin',
    'feverDrive.decayHalfTimeMin',
  ]);
  const feverById = Object.fromEntries(fever.parameters.map((parameter) => [parameter.id, parameter]));
  assert.equal(feverById['feverDrive.maxSetpointOffsetC'].value, 1.5);
  assert.equal(feverById['feverDrive.maxSetpointOffsetC'].unit, '°C');
  assert.equal(feverById['feverDrive.maxSetpointOffsetC'].status, 'design');
  assert.equal(feverById['feverDrive.maxSetpointOffsetC'].source, 'SRC-HARMON-2021');
  assert.deepEqual(feverById['feverDrive.maxSetpointOffsetC'].range, [0.5, 3]);
  assert.equal(feverById['feverDrive.riseHalfTimeMin'].value, 45);
  assert.equal(feverById['feverDrive.riseHalfTimeMin'].unit, 'min');
  assert.equal(feverById['feverDrive.riseHalfTimeMin'].status, 'design');
  assert.equal(feverById['feverDrive.riseHalfTimeMin'].source, null);
  assert.deepEqual(feverById['feverDrive.riseHalfTimeMin'].range, [15, 180]);
  assert.equal(feverById['feverDrive.decayHalfTimeMin'].value, 90);
  assert.equal(feverById['feverDrive.decayHalfTimeMin'].unit, 'min');
  assert.equal(feverById['feverDrive.decayHalfTimeMin'].status, 'design');
  assert.equal(feverById['feverDrive.decayHalfTimeMin'].source, null);
  assert.deepEqual(feverById['feverDrive.decayHalfTimeMin'].range, [30, 360]);
  assert.deepEqual(loadParameters(feverParametersUrl), {
    'feverDrive.maxSetpointOffsetC': 1.5,
    'feverDrive.riseHalfTimeMin': 45,
    'feverDrive.decayHalfTimeMin': 90,
  });
  assert.equal(fever.parameters.some((parameter) => parameter.status === 'validated'), false);

  const thermo = JSON.parse(readFileSync(thermoParametersUrl, 'utf8'));
  const thermoById = Object.fromEntries(thermo.parameters.map((parameter) => [parameter.id, parameter]));
  assert.equal(thermoById['thermoregulation.lutealSetpointOffsetMaxC'].value, 0.3);
  assert.equal(thermoById['thermoregulation.lutealSetpointOffsetMaxC'].unit, '°C');
  assert.equal(thermoById['thermoregulation.lutealSetpointOffsetMaxC'].status, 'prior');
  assert.equal(thermoById['thermoregulation.lutealSetpointOffsetMaxC'].source, 'SRC-STEPHENSON-1985');
  assert.deepEqual(thermoById['thermoregulation.lutealSetpointOffsetMaxC'].range, [0.3, 0.7]);
  assert.equal(thermoById['thermoregulation.lutealProgesteroneFloorNmolL'].value, 2);
  assert.equal(thermoById['thermoregulation.lutealProgesteroneFloorNmolL'].unit, 'nmol/L');
  assert.equal(thermoById['thermoregulation.lutealProgesteroneFloorNmolL'].status, 'design');
  assert.equal(thermoById['thermoregulation.lutealProgesteroneFloorNmolL'].source, null);
  assert.equal(thermoById['thermoregulation.lutealProgesteroneCeilingNmolL'].value, 20);
  assert.equal(thermoById['thermoregulation.lutealProgesteroneCeilingNmolL'].unit, 'nmol/L');
  assert.equal(thermoById['thermoregulation.lutealProgesteroneCeilingNmolL'].status, 'design');
  assert.equal(thermoById['thermoregulation.lutealProgesteroneCeilingNmolL'].source, null);
  assert.equal(thermo.parameters.some((parameter) => parameter.status === 'validated'), false);
});

test('invalid luteal and fever drive parameters fail at import time', async (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({ parameters: { 'thermoregulation.lutealProgesteroneCeilingNmolL': 2 } });
  await assert.rejects(
    import('../organs/human-organs/brain/thermoregulation.ts?bad-ceiling'),
    /lutealProgesteroneCeilingNmolL/,
  );
  setWorkerParameterConfig({ parameters: { 'thermoregulation.lutealProgesteroneFloorNmolL': -1 } });
  await assert.rejects(
    import('../organs/human-organs/brain/thermoregulation.ts?bad-floor'),
    /lutealProgesteroneFloorNmolL/,
  );
  setWorkerParameterConfig({ parameters: { 'thermoregulation.lutealSetpointOffsetMaxC': -0.1 } });
  await assert.rejects(
    import('../organs/human-organs/brain/thermoregulation.ts?bad-max'),
    /lutealSetpointOffsetMaxC/,
  );
  setWorkerParameterConfig({ parameters: { 'feverDrive.maxSetpointOffsetC': -1 } });
  await assert.rejects(
    import('../organs/human-organs/immune/fever-drive.ts?bad-max'),
    /maxSetpointOffsetC/,
  );
  setWorkerParameterConfig({ parameters: { 'feverDrive.riseHalfTimeMin': 0 } });
  await assert.rejects(
    import('../organs/human-organs/immune/fever-drive.ts?bad-rise'),
    /riseHalfTimeMin/,
  );
  setWorkerParameterConfig({ parameters: { 'feverDrive.decayHalfTimeMin': -5 } });
  await assert.rejects(
    import('../organs/human-organs/immune/fever-drive.ts?bad-decay'),
    /decayHalfTimeMin/,
  );
});

test('feverDrive ignores illegal actions and lets the last legal action in the round win', () => {
  const initial = { ...feverDriveModule.initialState };
  for (const severity of [undefined, Number.NaN, Number.POSITIVE_INFINITY, '1', null, -0.1, 1.1]) {
    const output = feverRound({
      state: initial,
      actions: [{ type: 'set_inflammation', severity }],
    });
    assert.deepEqual(output, initial, `illegal severity ${String(severity)} leaves state unchanged`);
  }
  for (const durationMin of [-1, Number.NaN, Number.POSITIVE_INFINITY, '60', null]) {
    const output = feverRound({
      state: initial,
      actions: [{ type: 'set_inflammation', severity: 0.5, durationMin }],
    });
    assert.deepEqual(output, initial, `illegal durationMin ${String(durationMin)} leaves state unchanged`);
  }
  const legalOnly = feverRound({
    state: initial,
    actions: [{ type: 'set_inflammation', severity: 0.7 }],
  });
  const legalThenIllegal = feverRound({
    state: initial,
    actions: [
      { type: 'set_inflammation', severity: 0.7 },
      { type: 'set_inflammation', severity: 2 },
    ],
  });
  assert.deepEqual(legalThenIllegal, legalOnly, 'illegal action does not override an earlier legal one');
  const illegalThenLegal = feverRound({
    state: initial,
    actions: [
      { type: 'set_inflammation', severity: -1 },
      { type: 'set_inflammation', severity: 0.7 },
    ],
  });
  assert.deepEqual(illegalThenLegal, legalOnly, 'illegal action does not block a later legal one');
  const otherType = feverRound({
    state: initial,
    actions: [{ type: 'set_environment', severity: 0.5 }],
  });
  assert.deepEqual(otherType, initial, 'other action types are ignored');

  const lastOnly = feverRound({
    state: initial,
    actions: [{ type: 'set_inflammation', severity: 0.2, durationMin: 30 }],
  });
  const lastWins = feverRound({
    state: initial,
    actions: [
      { type: 'set_inflammation', severity: 0.9 },
      { type: 'set_inflammation', severity: 0.2, durationMin: 30 },
    ],
  });
  assert.deepEqual(lastWins, lastOnly, 'last legal action in the round wins');
  assert.equal(lastWins.inflammationSeverity, 0.2);
  assert.equal(lastWins.inflammationRemainingMin, 30);
  assertJsonValue(lastWins);
});

test('feverDrive follows first-order half-time dynamics for sustained, lowering and clearing targets', () => {
  const initial = { ...feverDriveModule.initialState };
  const step1 = feverRound({
    state: initial,
    actions: [{ type: 'set_inflammation', severity: 0.5 }],
  });
  const drive1 = 0.5 - 0.5 * Math.pow(2, -1 / RISE_HALF_TIME_MIN);
  assertClose(step1.pyrogenicDrive, drive1, 'first rising step');
  assertClose(step1.setpointOffsetC, MAX_OFFSET_C * drive1, 'offset scales drive');
  assert.equal(step1.inflammationSeverity, 0.5);
  assert.equal(step1.inflammationRemainingMin, 0);
  assertJsonValue(step1);

  const step2 = feverRound({ state: step1, actions: [] });
  const drive2 = 0.5 + (drive1 - 0.5) * Math.pow(2, -1 / RISE_HALF_TIME_MIN);
  assertClose(step2.pyrogenicDrive, drive2, 'sustained target keeps rising toward it');
  assert.equal(step2.inflammationSeverity, 0.5);

  const lowered = feverRound({
    state: step2,
    actions: [{ type: 'set_inflammation', severity: 0.01 }],
  });
  const drive3 = 0.01 + (drive2 - 0.01) * Math.pow(2, -1 / DECAY_HALF_TIME_MIN);
  assertClose(lowered.pyrogenicDrive, drive3, 'target below drive uses decay half-time');
  assert.equal(lowered.inflammationSeverity, 0.01);

  const cleared = feverRound({
    state: lowered,
    actions: [{ type: 'set_inflammation', severity: 0 }],
  });
  assert.equal(cleared.inflammationSeverity, 0);
  const drive4 = drive3 * Math.pow(2, -1 / DECAY_HALF_TIME_MIN);
  assertClose(cleared.pyrogenicDrive, drive4, 'severity 0 clears target without snapping');
  assert.ok(cleared.setpointOffsetC > 0, 'offset decays instead of jumping to zero');

  const zeroDt = feverRound({ state: lowered, actions: [], dt: 0 });
  assert.deepEqual(zeroDt, lowered, 'dt=0 leaves drive and timer unchanged');

  for (const output of [step1, step2, lowered, cleared, zeroDt]) {
    assert.ok(output.pyrogenicDrive >= 0 && output.pyrogenicDrive <= 1, 'drive in [0,1]');
    assert.ok(Number.isFinite(output.setpointOffsetC) && output.setpointOffsetC >= 0, 'offset finite nonnegative');
    assert.ok(output.inflammationRemainingMin >= 0, 'remaining nonnegative');
    assertJsonValue(output);
  }
});

test('feverDrive pulse timer expires into decay half-time and malformed prior state stays finite', () => {
  const initial = { ...feverDriveModule.initialState };
  let state = feverRound({
    state: initial,
    actions: [{ type: 'set_inflammation', severity: 1, durationMin: 5 }],
  });
  assert.equal(state.inflammationRemainingMin, 5);
  assert.equal(state.inflammationSeverity, 1);
  const drives = [state.pyrogenicDrive];
  for (let round = 2; round <= 5; round += 1) {
    state = feverRound({ state, actions: [] });
    assert.equal(state.inflammationRemainingMin, 6 - round, `remaining after round ${round}`);
    assert.equal(state.inflammationSeverity, 1);
    drives.push(state.pyrogenicDrive);
  }
  assertClose(drives[1], 1 + (drives[0] - 1) * Math.pow(2, -1 / RISE_HALF_TIME_MIN), 'rise during pulse');

  const expired = feverRound({ state, actions: [] });
  assert.equal(expired.inflammationRemainingMin, 0);
  assert.equal(expired.inflammationSeverity, 0);
  assertClose(
    expired.pyrogenicDrive,
    drives[4] * Math.pow(2, -1 / DECAY_HALF_TIME_MIN),
    'pulse expiry starts decay half-time',
  );
  assert.ok(expired.pyrogenicDrive < drives[4]);
  assertClose(expired.setpointOffsetC, MAX_OFFSET_C * expired.pyrogenicDrive, 'offset after expiry');
  assertJsonValue(expired);

  const malformed = feverRound({
    state: {
      inflammationSeverity: Number.NaN,
      inflammationRemainingMin: -5,
      pyrogenicDrive: Number.POSITIVE_INFINITY,
      setpointOffsetC: Number.NaN,
    },
    actions: [],
  });
  assert.equal(malformed.inflammationSeverity, 0);
  assert.equal(malformed.inflammationRemainingMin, 0);
  assert.ok(Number.isFinite(malformed.pyrogenicDrive));
  assert.ok(malformed.pyrogenicDrive >= 0 && malformed.pyrogenicDrive <= 1);
  assert.ok(Number.isFinite(malformed.setpointOffsetC) && malformed.setpointOffsetC >= 0);
  assertJsonValue(malformed);
});

test('thermoregulation maps round-start progesterone to a bounded luteal offset without phase gating', () => {
  assert.deepEqual(thermoregulationModule.fields.lutealSetpointOffsetC, { unit: '°C', mode: 'absolute' });
  assert.equal(thermoregulationModule.initialState.lutealSetpointOffsetC, 0);
  const base = { coreTemperatureC: 37 };
  const cases = [
    ['no ovaries', undefined, 0],
    ['P4 missing', {}, 0],
    ['P4 NaN', { progesteroneNmolL: Number.NaN }, 0],
    ['P4 negative', { progesteroneNmolL: -3 }, 0],
    ['below floor', { progesteroneNmolL: 1 }, 0],
    ['at floor', { progesteroneNmolL: 2 }, 0],
    ['halfway', { progesteroneNmolL: 11 }, 0.15],
    ['at ceiling', { progesteroneNmolL: 20 }, 0.3],
    ['above ceiling', { progesteroneNmolL: 42.45 }, 0.3],
  ];
  for (const [label, ovaries, expected] of cases) {
    const written = thermoRound({ state: base, ovaries });
    assertClose(written.lutealSetpointOffsetC, expected, label);
    assert.equal(written.setpointC, 37, `${label}: setpointC stays baseline`);
    assert.equal(written.feverSetpointOffsetC, 0, `${label}: fever untouched`);
    assertClose(written.effectiveSetpointC, 37 + expected, `${label}: effective = baseline + luteal`);
    assertJsonValue(written);
  }

  const follicularPhase = thermoRound({
    state: base,
    ovaries: { progesteroneNmolL: 11, phase: 'follicular', cycleDay: 3 },
  });
  const lutealPhase = thermoRound({
    state: base,
    ovaries: { progesteroneNmolL: 11, phase: 'luteal', cycleDay: 23 },
  });
  assert.deepEqual(follicularPhase, lutealPhase, 'same P4 ignores phase and cycleDay');

  const both = thermoRound({
    state: base,
    ovaries: { progesteroneNmolL: 25 },
    feverPublished: 0.5,
  });
  assert.equal(both.setpointC, 37, 'setpointC contains no offsets');
  assert.equal(both.feverSetpointOffsetC, 0.5);
  assertClose(both.lutealSetpointOffsetC, 0.3, 'luteal offset excludes fever');
  assertClose(both.effectiveSetpointC, 37.8, 'effective = setpointC + fever + luteal');

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, '1', null]) {
    const written = thermoRound({ state: base, feverPublished: bad });
    assert.equal(written.feverSetpointOffsetC, 0, `published fever ${String(bad)}`);
    assert.equal(written.effectiveSetpointC, 37);
  }
});

test('appliedLutealOffsetC and appliedFeverOffsetC read only nonnegative finite published offsets', () => {
  const make = (published) => ({
    readPublished: (id) => (id === 'thermoregulation' ? published : undefined),
  });
  for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -0.1, '0.3', {}]) {
    assert.equal(appliedLutealOffsetC(make(bad)), 0, `luteal ${String(bad)}`);
    assert.equal(appliedFeverOffsetC(make(bad)), 0, `fever ${String(bad)}`);
  }
  assert.equal(appliedLutealOffsetC(make({ feverSetpointOffsetC: 0.5 })), 0);
  assert.equal(appliedFeverOffsetC(make({ lutealSetpointOffsetC: 0.3 })), 0);
  assert.equal(appliedLutealOffsetC(make({ lutealSetpointOffsetC: 0.3 })), 0.3);
  assert.equal(appliedFeverOffsetC(make({ feverSetpointOffsetC: 0.5 })), 0.5);
  assert.equal(appliedLutealOffsetC({}), 0);
  assert.equal(nonnegativeFeverOffsetC(2), 2);
});

test('skin, interoception and lungs add fever and luteal offsets once each without switching bands', () => {
  const skin = (offsets) => sweatRequestMl({
    remainingExerciseMin: 0,
    intensity: 0,
    dtMin: 1,
    ambientTemperatureC: 25,
    coreTemperatureC: 38,
    setpointC: 36.7,
    ...offsets,
  });
  // Old nocturnal threshold at setpoint 36.7 is 37.15: 0.45 nocturnal deadband, no daytime band switch.
  assertClose(skin({}), 4.25, 'no offsets keeps the old nocturnal threshold');
  assertClose(skin({ feverSetpointOffsetC: 0.25 }), 3.0, 'fever only');
  assertClose(skin({ lutealSetpointOffsetC: 0.25 }), 3.0, 'luteal only');
  assertClose(skin({ feverSetpointOffsetC: 0.25, lutealSetpointOffsetC: 0.25 }), 1.75, 'sum once');
  assert.equal(skin({ feverSetpointOffsetC: 0.5, lutealSetpointOffsetC: 0.5 }), 0);

  const writes = [];
  sweatHeartbeat({
    read(partId) {
      if (partId === 'thermoregulation') return { coreTemperatureC: 38, setpointC: 36.7 };
      if (partId === 'climate') return { airTemperatureC: 25 };
      return undefined;
    },
    readPublished(id) {
      return id === 'thermoregulation'
        ? { feverSetpointOffsetC: 0.25, lutealSetpointOffsetC: 0.25 }
        : undefined;
    },
    actions: [],
    dt: 60,
    write(next) { writes.push(next); },
  });
  assertClose(writes.at(-1).sweatRequestMl, 1.75, 'skin heartbeat adds both published offsets once');

  const params = loadInteroceptionParams();
  const interoception = (published) => {
    const io = {
      dt: 60,
      simulatedSeconds: 60,
      read(partId) {
        if (partId === 'thermoregulation') return { coreTemperatureC: 37, setpointC: 37 };
        return undefined;
      },
      readPublished(id) { return id === 'thermoregulation' ? published : undefined; },
      getThermalProfile: () => ({
        baselineCoreC: 37,
        coreBandRelative: false,
        normalCoreMinC: 37,
        normalCoreMaxC: 37,
      }),
    };
    return computeSecondaryChannels(io, undefined, params, {
      dtMin: 1,
      nsfwSexualEnabled: false,
      discomfort: 0,
      sexualArousalMm: 0,
      afterglowMm: 0,
    });
  };
  const none = interoception({});
  assert.equal(none.coldMm, 0);
  const feverOnly = interoception({ feverSetpointOffsetC: 0.4 });
  const lutealOnly = interoception({ lutealSetpointOffsetC: 0.2 });
  const combined = interoception({ feverSetpointOffsetC: 0.4, lutealSetpointOffsetC: 0.2 });
  const single = interoception({ feverSetpointOffsetC: 0.6 });
  assertClose(feverOnly.coldMm, 20, 'interoception fever shift');
  assertClose(lutealOnly.coldMm, 10, 'interoception luteal shift');
  assertClose(combined.coldMm, 30, 'interoception combined shift 50 mm/°C');
  assertClose(combined.coldMm, single.coldMm, 'interoception sums both offsets once');
  assert.equal(combined.heatMm, 0);

  const ventilation = (published) => {
    const outputs = [];
    ventilationHeartbeat({
      read(partId) {
        if (partId === 'bloodOxygen') {
          return { oxygenConsumptionMlMin: 250, spo2Percent: 97, paco2DeviationMmHg: 0 };
        }
        if (partId === 'thermoregulation') return { coreTemperatureC: 38.5, setpointC: 37 };
        return undefined;
      },
      readPublished(id) { return id === 'thermoregulation' ? published : undefined; },
      write(next) { outputs.push(next); },
    });
    return outputs.at(-1);
  };
  const vNone = ventilation({});
  const vFever = ventilation({ feverSetpointOffsetC: 0.4 });
  const vLuteal = ventilation({ lutealSetpointOffsetC: 0.2 });
  const vCombined = ventilation({ feverSetpointOffsetC: 0.4, lutealSetpointOffsetC: 0.2 });
  const vSingle = ventilation({ feverSetpointOffsetC: 0.6 });
  assert.deepEqual(vCombined, vSingle, 'lungs add both offsets once');
  assert.ok(vCombined.ventilationMlMin < vFever.ventilationMlMin);
  assert.ok(vFever.ventilationMlMin < vLuteal.ventilationMlMin);
  assert.ok(vLuteal.ventilationMlMin < vNone.ventilationMlMin);
});
