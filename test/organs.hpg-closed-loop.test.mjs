import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertJsonValue } from '../json-safe.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import {
  actionTypes,
  fields,
  heartbeat as legacyHeartbeat,
  id,
  initialState as legacyInitialState,
} from '../organs/human-organs/ovaries/menstrual-cycle.ts';
import * as uterusModule from '../organs/human-organs/uterus/uterus.ts';
import * as thermoregulationModule from '../organs/human-organs/brain/thermoregulation.ts';
import { computeSecondaryChannels } from '../organs/human-organs/brain/interoception-senses.ts';
import { loadInteroceptionParams } from '../organs/human-organs/brain/interoception-params.ts';

const parametersUrl = new URL(
  '../organs/human-organs/ovaries/menstrual-cycle.parameters.json',
  import.meta.url,
);
const moduleUrl = new URL(
  '../organs/human-organs/ovaries/menstrual-cycle.ts',
  import.meta.url,
);
const parameterFileReference = 'organs/human-organs/ovaries/menstrual-cycle.parameters.json';
const cycleLengthDays = 29.3;
const follicularLengthDays = 16.9;
const ovulatoryLengthDays = 1;
const E2_BASE = 140;
const P4_BASE = 0.8;
const E2_MAX = 939.34;
const P4_MAX = 42.45;
const LH_BASE = 3.3;
const FSH_BASE = 5.5;
const FSH_MAX = 12.82;
let moduleSequence = 0;

async function importModule(parameters = {}, options = {}) {
  moduleSequence += 1;
  setWorkerParameterConfig({ parameters, ...options });
  return import(`${moduleUrl.href}?hpg=${moduleSequence}`);
}

function round({
  beat = legacyHeartbeat,
  state,
  pituitary,
  mammaryGlands,
  actions = [],
  dt = 60,
  simulatedSeconds = 60,
} = {}) {
  const writes = [];
  const transfers = [];
  const notifications = [];
  beat({
    read: (partId) => {
      if (partId === 'ovaries') return state;
      if (partId === 'pituitary') return pituitary;
      if (partId === 'mammaryGlands') return mammaryGlands;
      return undefined;
    },
    actions,
    dt,
    simulatedSeconds,
    write: (next) => { writes.push(next); },
    transfer: (...args) => { transfers.push(args); },
    notify: (...args) => { notifications.push(args); },
  });
  assert.equal(writes.length, 1, 'ovaries writes exactly one full state');
  return { written: writes.at(-1), writes, transfers, notifications };
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function legacyBaseline(overrides = {}) {
  return {
    cycleDay: 15,
    cycleLengthDays,
    phase: 'follicular',
    estradiolPmolL: 900,
    progesteroneNmolL: 1,
    lhIuL: 5,
    fshIuL: 12.82,
    cycleSuppression: 0,
    highProlactinDays: 0,
    follicularActivityRelative: null,
    lutealActivityRelative: null,
    pituitarySensitivityRelative: null,
    lutealAgeDays: null,
    ...overrides,
  };
}

function assertHpgStateShape(state, label) {
  assert.ok(state && typeof state === 'object', `${label}: state`);
  assert.equal(state.cycleLengthDays, cycleLengthDays, `${label}: cycleLengthDays`);
  assert.ok(['follicular', 'ovulatory', 'luteal'].includes(state.phase), `${label}: phase`);
  for (const field of [
    'cycleDay',
    'estradiolPmolL',
    'progesteroneNmolL',
    'lhIuL',
    'fshIuL',
    'cycleSuppression',
    'highProlactinDays',
    'follicularActivityRelative',
    'lutealActivityRelative',
    'pituitarySensitivityRelative',
    'lutealAgeDays',
  ]) {
    assert.equal(typeof state[field], 'number', `${label}: ${field} must be a number`);
    assert.ok(Number.isFinite(state[field]), `${label}: ${field} must be finite`);
  }
  assert.ok(state.cycleDay >= 0, `${label}: cycleDay`);
  assert.ok(state.cycleSuppression >= 0 && state.cycleSuppression <= 0.95, `${label}: suppression`);
  assert.ok(state.highProlactinDays >= 0, `${label}: highProlactinDays`);
  assert.ok(state.follicularActivityRelative >= 0 && state.follicularActivityRelative <= 1, `${label}: F`);
  assert.ok(state.lutealActivityRelative >= 0 && state.lutealActivityRelative <= 1, `${label}: L`);
  assert.ok(state.pituitarySensitivityRelative >= 0 && state.pituitarySensitivityRelative <= 1, `${label}: S`);
  assert.ok(state.lutealAgeDays >= 0, `${label}: A`);
  assert.ok(state.estradiolPmolL >= E2_BASE - 1e-9 && state.estradiolPmolL <= E2_MAX + 1e-9, `${label}: E2 bounds`);
  assert.ok(state.progesteroneNmolL >= P4_BASE - 1e-9 && state.progesteroneNmolL <= P4_MAX + 1e-9, `${label}: P4 bounds`);
  assert.ok(state.lhIuL >= 0 && state.lhIuL <= 41.19 + 1e-9, `${label}: LH bounds`);
  assert.ok(state.fshIuL >= 0 && state.fshIuL <= FSH_MAX + 1e-9, `${label}: FSH bounds`);
  assertJsonValue(state);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state, `${label}: JSON roundtrip`);
}

function simulate(beat, initial, { steps, dt = 3600, pituitary, mammaryGlands } = {}) {
  const trajectory = [];
  let state = initial;
  for (let stepIndex = 0; stepIndex < steps; stepIndex += 1) {
    const { written, transfers, notifications } = round({
      beat,
      state,
      pituitary,
      mammaryGlands,
      dt,
      simulatedSeconds: (stepIndex + 1) * dt,
    });
    assert.deepEqual(transfers, [], `step ${stepIndex}: no transfer`);
    assert.deepEqual(notifications, [], `step ${stepIndex}: no notification`);
    trajectory.push({ before: state, after: written });
    state = written;
  }
  return trajectory;
}

function thermoRound({ state, ovaries, feverPublished = 0, dt = 60 }) {
  const writes = [];
  thermoregulationModule.heartbeat({
    read(partId) {
      if (partId === 'thermoregulation') return state;
      if (partId === 'ovaries') return ovaries;
      if (partId === 'bloodOxygen') return { oxygenConsumptionMlMin: 250 };
      if (partId === 'skin') return { sweatVolumeMl: 0 };
      if (partId === 'sleep') return { sleeping: false };
      if (partId === 'climate') return { airTemperatureC: 25, relativeHumidityPct: 50 };
      return undefined;
    },
    readPublished(id) {
      if (id === 'feverDrive') return { setpointOffsetC: feverPublished };
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    write(next) { writes.push(next); },
  });
  assert.equal(writes.length, 1);
  return writes[0];
}

function uterusRound({ state, ovaries, dt = 60 }) {
  const writes = [];
  const transfers = [];
  uterusModule.heartbeat({
    read: (partId) => {
      if (partId === 'uterus') return state;
      if (partId === 'ovaries') return ovaries;
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    write: (next) => { writes.push(next); },
    transfer: (...args) => { transfers.push(args); },
  });
  assert.equal(writes.length, 1);
  assert.deepEqual(transfers, []);
  return writes[0];
}

test('ovaries gate defaults to null/unset and legacy branch keeps old fields bitwise with new fields null', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const data = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  assert.equal(data.parameters.length, 25);
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  const gate = byId['ovaries.hpgClosedLoopGainScale'];
  assert.deepEqual(
    { value: gate.value, unit: gate.unit, status: gate.status, source: gate.source, range: gate.range },
    { value: null, unit: '1', status: 'unset', source: null, range: [0, 1] },
  );
  assert.equal(data.parameters.some((parameter) => parameter.status === 'validated'), false);
  const designIds = [
    'ovaries.hpgGnrhMinimum',
    'ovaries.hpgP4GnrhSuppressionGain',
    'ovaries.hpgProlactinGnrhSuppressionGain',
    'ovaries.hpgFollicleGrowthHalfTimeDays',
    'ovaries.hpgFollicleRegressionHalfTimeDays',
    'ovaries.hpgFollicleFshGain',
    'ovaries.hpgE2PositiveThresholdPmolL',
    'ovaries.hpgE2PositiveReferencePmolL',
    'ovaries.hpgE2SensitivityGain',
    'ovaries.hpgSensitivityHalfTimeDays',
    'ovaries.hpgSurgeSensitivityThreshold',
    'ovaries.hpgLutealRiseHalfTimeDays',
    'ovaries.hpgLutealSupportDays',
    'ovaries.hpgLutealFallHalfTimeDays',
    'ovaries.hpgLutealEndThreshold',
    'ovaries.hpgE2LutealGain',
    'ovaries.hpgFshE2SuppressionGain',
  ];
  for (const parameterId of designIds) {
    const parameter = byId[parameterId];
    assert.equal(parameter.status, 'design', `${parameterId}: status`);
    assert.equal(parameter.source, null, `${parameterId}: source`);
    assert.ok(Array.isArray(parameter.range) && parameter.range.length === 2, `${parameterId}: range`);
    assert.ok(parameter.value >= parameter.range[0] && parameter.value <= parameter.range[1], `${parameterId}: value in range`);
  }

  assert.equal(id, 'ovaries');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(Object.keys(fields), [
    'cycleDay',
    'cycleLengthDays',
    'phase',
    'estradiolPmolL',
    'progesteroneNmolL',
    'lhIuL',
    'fshIuL',
    'cycleSuppression',
    'highProlactinDays',
    'follicularActivityRelative',
    'lutealActivityRelative',
    'pituitarySensitivityRelative',
    'lutealAgeDays',
  ]);
  for (const field of [
    'follicularActivityRelative',
    'lutealActivityRelative',
    'pituitarySensitivityRelative',
    'lutealAgeDays',
  ]) {
    assert.equal(legacyInitialState[field], null, `${field}: initial null`);
  }

  const oldFrozenValues = Object.fromEntries(
    data.parameters
      .filter((parameter) => !parameter.id.startsWith('ovaries.hpg'))
      .map((parameter) => [parameter.id, parameter.value]),
  );
  const frozenModule = await importModule({}, {
    parameterFiles: { [parameterFileReference]: oldFrozenValues },
  });
  const explicitNullModule = await importModule({ 'ovaries.hpgClosedLoopGainScale': null });
  assert.equal(typeof frozenModule.heartbeat, 'function');

  const scenarios = [
    { state: legacyBaseline(), dt: 60 },
    { state: legacyBaseline({ cycleDay: 0, estradiolPmolL: 139.46, progesteroneNmolL: 1.27, lhIuL: 2.28, fshIuL: 4.59 }), dt: 1440 * 60 },
    { state: legacyBaseline({ cycleDay: 16.9, phase: 'ovulatory', estradiolPmolL: 671.06, progesteroneNmolL: 2.54, lhIuL: 41.19 }), dt: 60 },
    { state: legacyBaseline({ cycleDay: 23.1, phase: 'luteal', estradiolPmolL: 521.505, progesteroneNmolL: 39.75, lhIuL: 4.09 }), dt: 90 },
    { state: legacyBaseline({ cycleDay: 29.2, phase: 'luteal', estradiolPmolL: 139.46, progesteroneNmolL: 1.27 }), dt: 1440 * 60 },
    {
      state: legacyBaseline({ highProlactinDays: 7, cycleSuppression: 0.2 }),
      pituitary: { prolactinNgMl: 120 },
      dt: 1440 * 60,
    },
    {
      state: legacyBaseline({ cycleDay: 10 }),
      pituitary: { prolactinNgMl: 8 },
      mammaryGlands: { lactating: true, stimulationMin: 0 },
      dt: 1440 * 60,
    },
  ];
  for (const [index, entry] of scenarios.entries()) {
    const expected = round({ beat: legacyHeartbeat, ...entry });
    assert.deepEqual(expected.transfers, []);
    assert.deepEqual(expected.notifications, []);
    assert.equal(expected.written.follicularActivityRelative, null, `scenario ${index}: F null`);
    assert.equal(expected.written.lutealActivityRelative, null, `scenario ${index}: L null`);
    assert.equal(expected.written.pituitarySensitivityRelative, null, `scenario ${index}: S null`);
    assert.equal(expected.written.lutealAgeDays, null, `scenario ${index}: A null`);
    for (const [label, beat] of [
      ['explicit null', explicitNullModule.heartbeat],
      ['old frozen parameter file', frozenModule.heartbeat],
    ]) {
      const actual = round({ beat, ...entry }).written;
      assert.deepEqual(actual, expected.written, `scenario ${index}: ${label} legacy output`);
    }
  }
});

test('new HPG parameter validation rejects invalid values with full ids, enforces reference > threshold, and falls back on null or old frozen files', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const data = JSON.parse(readFileSync(parametersUrl, 'utf8'));
  const byId = Object.fromEntries(data.parameters.map((parameter) => [parameter.id, parameter]));
  const gateId = 'ovaries.hpgClosedLoopGainScale';
  for (const bad of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY, '1', true, 1e6]) {
    await assert.rejects(
      importModule({ [gateId]: bad }),
      (error) => error.message.includes(gateId),
      `gate ${String(bad)}`,
    );
  }
  const designIds = [
    'ovaries.hpgGnrhMinimum',
    'ovaries.hpgP4GnrhSuppressionGain',
    'ovaries.hpgProlactinGnrhSuppressionGain',
    'ovaries.hpgFollicleGrowthHalfTimeDays',
    'ovaries.hpgFollicleRegressionHalfTimeDays',
    'ovaries.hpgFollicleFshGain',
    'ovaries.hpgE2PositiveThresholdPmolL',
    'ovaries.hpgE2PositiveReferencePmolL',
    'ovaries.hpgE2SensitivityGain',
    'ovaries.hpgSensitivityHalfTimeDays',
    'ovaries.hpgSurgeSensitivityThreshold',
    'ovaries.hpgLutealRiseHalfTimeDays',
    'ovaries.hpgLutealSupportDays',
    'ovaries.hpgLutealFallHalfTimeDays',
    'ovaries.hpgLutealEndThreshold',
    'ovaries.hpgE2LutealGain',
    'ovaries.hpgFshE2SuppressionGain',
  ];
  for (const parameterId of designIds) {
    const { range } = byId[parameterId];
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '1', 1e6, -1e6, range[1] + 1, range[0] - 1]) {
      await assert.rejects(
        importModule({ [parameterId]: bad }),
        (error) => error.message.includes(parameterId),
        `${parameterId} = ${String(bad)}`,
      );
    }
  }

  for (const [label, overrides] of [
    ['reference below threshold', {
      'ovaries.hpgE2PositiveThresholdPmolL': 900,
      'ovaries.hpgE2PositiveReferencePmolL': 800,
    }],
    ['reference equal threshold', {
      'ovaries.hpgE2PositiveThresholdPmolL': 900,
      'ovaries.hpgE2PositiveReferencePmolL': 900,
    }],
  ]) {
    await assert.rejects(
      importModule(overrides),
      (error) => error.message.includes('ovaries.hpgE2PositiveReferencePmolL')
        && error.message.includes('ovaries.hpgE2PositiveThresholdPmolL'),
      label,
    );
  }

  // Null or missing design parameters fall back to the script design defaults.
  const defaults = await importModule({ [gateId]: 1 });
  const nullOverrides = Object.fromEntries(designIds.map((parameterId) => [parameterId, null]));
  const explicitNulls = await importModule({ [gateId]: 1, ...nullOverrides });
  const frozenValues = Object.fromEntries(
    data.parameters
      .filter((parameter) => !parameter.id.startsWith('ovaries.hpg'))
      .map((parameter) => [parameter.id, parameter.value]),
  );
  const oldFrozenGateOpen = await importModule({}, {
    parameterFiles: {
      [parameterFileReference]: { ...frozenValues, [gateId]: 1 },
    },
  });
  for (const [label, beat] of [
    ['explicit nulls', explicitNulls.heartbeat],
    ['old frozen parameters', oldFrozenGateOpen.heartbeat],
  ]) {
    const trajectoryA = simulate(defaults.heartbeat, legacyBaseline(), { steps: 6, dt: 3600 });
    const trajectoryB = simulate(beat, legacyBaseline(), { steps: 6, dt: 3600 });
    assert.deepEqual(trajectoryB, trajectoryA, `${label}: identical to design defaults`);
  }

  // Boundary values inside inclusive ranges load and run; open-loop 0 is valid.
  const openLoop = await importModule({ [gateId]: 0 });
  assert.equal(typeof openLoop.heartbeat, 'function');
  const boundary = await importModule({
    [gateId]: 1,
    'ovaries.hpgGnrhMinimum': 0.05,
    'ovaries.hpgP4GnrhSuppressionGain': 1,
    'ovaries.hpgProlactinGnrhSuppressionGain': 0,
    'ovaries.hpgFollicleGrowthHalfTimeDays': 0.5,
    'ovaries.hpgFollicleRegressionHalfTimeDays': 0.1,
    'ovaries.hpgFollicleFshGain': 0,
    'ovaries.hpgE2PositiveThresholdPmolL': 200,
    'ovaries.hpgE2PositiveReferencePmolL': 1500,
    'ovaries.hpgE2SensitivityGain': 2,
    'ovaries.hpgSensitivityHalfTimeDays': 0.05,
    'ovaries.hpgSurgeSensitivityThreshold': 1,
    'ovaries.hpgLutealRiseHalfTimeDays': 0.1,
    'ovaries.hpgLutealSupportDays': 1,
    'ovaries.hpgLutealFallHalfTimeDays': 0.5,
    'ovaries.hpgLutealEndThreshold': 0.01,
    'ovaries.hpgE2LutealGain': 1,
    'ovaries.hpgFshE2SuppressionGain': 1,
  });
  assertHpgStateShape(round({ beat: boundary.heartbeat, state: legacyBaseline(), dt: 60 }).written, 'boundary params');
});

test('gate open hydrates missing/null/invalid new fields from legacy fields and keeps dt=0 steady', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 });

  const follicularState = legacyBaseline({ cycleDay: 15, estradiolPmolL: 900, progesteroneNmolL: 1 });
  const hydrated = round({ beat: module.heartbeat, state: follicularState, dt: 0 }).written;
  assertClose(hydrated.follicularActivityRelative, (900 - E2_BASE) / (E2_MAX - E2_BASE), 'F hydration');
  assertClose(hydrated.lutealActivityRelative, (1 - P4_BASE) / (P4_MAX - P4_BASE), 'L hydration');
  assert.equal(hydrated.pituitarySensitivityRelative, 0, 'S hydration');
  assert.equal(hydrated.lutealAgeDays, 0, 'A hydration follicular');
  for (const field of ['cycleDay', 'phase', 'estradiolPmolL', 'progesteroneNmolL', 'lhIuL', 'fshIuL', 'cycleSuppression', 'highProlactinDays']) {
    assert.deepEqual(hydrated[field], follicularState[field], `dt=0 preserves ${field}`);
  }
  assertHpgStateShape(hydrated, 'hydrated follicular');

  const lutealState = legacyBaseline({
    cycleDay: 23.1,
    phase: 'luteal',
    estradiolPmolL: 521.505,
    progesteroneNmolL: 39.75,
    lhIuL: 4.09,
    fshIuL: 3.14,
  });
  const hydratedLuteal = round({ beat: module.heartbeat, state: lutealState, dt: 0 }).written;
  assertClose(hydratedLuteal.follicularActivityRelative, (521.505 - E2_BASE) / (E2_MAX - E2_BASE), 'F hydration luteal');
  assertClose(hydratedLuteal.lutealActivityRelative, (39.75 - P4_BASE) / (P4_MAX - P4_BASE), 'L hydration luteal');
  assert.equal(hydratedLuteal.pituitarySensitivityRelative, 0);
  assertClose(
    hydratedLuteal.lutealAgeDays,
    23.1 - (follicularLengthDays + ovulatoryLengthDays),
    'A hydration luteal',
  );
  assert.equal(hydratedLuteal.phase, 'luteal', 'dt=0 preserves luteal phase');

  const garbageNewFields = round({
    beat: module.heartbeat,
    state: {
      ...follicularState,
      follicularActivityRelative: 'bad',
      lutealActivityRelative: Number.NaN,
      pituitarySensitivityRelative: Number.POSITIVE_INFINITY,
      lutealAgeDays: -3,
    },
    dt: 0,
  }).written;
  assert.deepEqual(garbageNewFields, hydrated, 'invalid new fields hydrate like missing');

  const partialOldState = round({
    beat: module.heartbeat,
    state: { cycleDay: 5 },
    dt: 60,
  }).written;
  assertHpgStateShape(partialOldState, 'missing old fields');

  const numericState = {
    ...lutealState,
    follicularActivityRelative: 0.25,
    lutealActivityRelative: 0.8,
    pituitarySensitivityRelative: 0.4,
    lutealAgeDays: 3.5,
  };
  const held = round({ beat: module.heartbeat, state: numericState, dt: 0 }).written;
  assert.deepEqual(held, numericState, 'dt=0 holds fully hydrated state bitwise');

  const grew = round({ beat: module.heartbeat, state: numericState, dt: 3600 }).written;
  assertHpgStateShape(grew, 'one hour progression');
  assert.ok(grew.cycleDay > numericState.cycleDay, 'positive dt advances cycleDay');
});

test('ODE trajectory shows E2 positive feedback, single ovulation, post-ovulation regression, luteal fall/menses reset, and no 29.3-day wrap', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 });
  const initial = legacyBaseline({
    cycleDay: 15,
    phase: 'follicular',
    estradiolPmolL: 900,
    progesteroneNmolL: 1,
    lhIuL: 5,
    fshIuL: 12.82,
  });
  const stepHours = 1;
  const steps = 50 * 24;
  const trajectory = simulate(module.heartbeat, initial, {
    steps,
    dt: stepHours * 3600,
    pituitary: { prolactinNgMl: 8 },
  });
  const states = trajectory.map((step) => step.after);
  for (const [index, state] of states.entries()) {
    assertHpgStateShape(state, `trajectory step ${index}`);
  }

  const ovulationIndices = [];
  const mensesIndices = [];
  for (let index = 0; index < trajectory.length; index += 1) {
    const { before, after } = trajectory[index];
    assert.ok(!(before.phase === 'luteal' && after.phase === 'ovulatory'), `step ${index}: no ovulation in luteal`);
    if (before.phase === 'follicular' && after.phase === 'ovulatory') ovulationIndices.push(index);
    if (before.phase === 'luteal' && after.phase === 'follicular') mensesIndices.push(index);
  }
  assert.ok(ovulationIndices.length >= 2, `expected repeated cycles, saw ${ovulationIndices.length} ovulations`);
  assert.ok(mensesIndices.length >= 1, 'expected menses reset');
  const firstOvulationIndex = ovulationIndices[0];
  const firstMensesIndex = mensesIndices[0];
  assert.ok(firstOvulationIndex < firstMensesIndex, 'ovulation precedes first menses');
  assert.equal(
    ovulationIndices.filter((index) => index < firstMensesIndex).length,
    1,
    'exactly one ovulation per follicular cycle',
  );

  const beforeOvulation = states[firstOvulationIndex];
  const initialHydratedF = clampF((900 - E2_BASE) / (E2_MAX - E2_BASE));
  assert.ok(beforeOvulation.estradiolPmolL >= 600, 'E2 crossed positive-feedback threshold');
  assert.ok(
    beforeOvulation.pituitarySensitivityRelative >= 0.35,
    `S rose above surge threshold: ${beforeOvulation.pituitarySensitivityRelative}`,
  );
  assert.ok(
    Math.max(...states.slice(0, firstOvulationIndex).map((state) => state.follicularActivityRelative))
      >= initialHydratedF - 1e-9,
    'follicular activity stays at/above its hydrated level up to ovulation',
  );
  assert.ok(beforeOvulation.lhIuL > 12, `LH rose with S: ${beforeOvulation.lhIuL}`);

  const ovulated = states[firstOvulationIndex];
  assert.equal(ovulated.phase, 'ovulatory');
  assert.ok(ovulated.lutealAgeDays < 1 / 24, 'A restarts within the ovulation hour');

  const fineOvulation = round({
    beat: module.heartbeat,
    state: {
      ...initial,
      follicularActivityRelative: 0.9,
      lutealActivityRelative: 0.05,
      pituitarySensitivityRelative: 0.5,
      lutealAgeDays: 4,
    },
    dt: 60,
  }).written;
  assert.equal(fineOvulation.phase, 'ovulatory', 'one-minute ovulation trigger');
  assert.equal(fineOvulation.lutealAgeDays, 0, 'A starts at 0 on the ovulating step');
  const postIndex = firstOvulationIndex + 96;
  assert.ok(postIndex < firstMensesIndex, 'post-ovulation sample stays before menses');
  const post = states[postIndex];
  assert.equal(post.phase, 'luteal');
  assert.ok(
    post.follicularActivityRelative < ovulated.follicularActivityRelative,
    'post-ovulation F falls',
  );
  assert.ok(post.estradiolPmolL < ovulated.estradiolPmolL, 'post-ovulation E2 falls');
  assert.ok(post.lutealActivityRelative > ovulated.lutealActivityRelative, 'post-ovulation L rises');
  assert.ok(post.progesteroneNmolL > ovulated.progesteroneNmolL, 'post-ovulation P4 rises');
  const sensitivityPeak = Math.max(
    ...states.slice(firstOvulationIndex, postIndex + 1).map((state) => state.pituitarySensitivityRelative),
  );
  assert.ok(sensitivityPeak > ovulated.pituitarySensitivityRelative, 'S peaks after ovulation');
  assert.ok(post.pituitarySensitivityRelative < sensitivityPeak, 'S declines after peak');
  assert.ok(post.lhIuL < ovulated.lhIuL, 'LH falls with S/G after peak');

  const supportIndex = states.findIndex(
    (state) => state.phase === 'luteal' && state.lutealAgeDays >= 6,
  );
  assert.ok(supportIndex > firstOvulationIndex && supportIndex < firstMensesIndex, 'support window reached');
  const fallIndex = states.findIndex(
    (state, index) => index > supportIndex
      && state.phase === 'luteal'
      && state.lutealAgeDays >= states[supportIndex].lutealAgeDays + 2,
  );
  assert.ok(fallIndex > supportIndex && fallIndex < firstMensesIndex, 'luteal fall window reached');
  assert.ok(
    states[fallIndex].lutealActivityRelative < states[supportIndex].lutealActivityRelative,
    'L falls after support window',
  );

  const beforeMenses = trajectory[firstMensesIndex].before;
  const afterMenses = trajectory[firstMensesIndex].after;
  assert.equal(beforeMenses.phase, 'luteal');
  assert.ok(beforeMenses.lutealAgeDays >= 6);
  assert.ok(afterMenses.cycleDay < beforeMenses.cycleDay, 'menses resets cycleDay');
  assert.ok(afterMenses.cycleDay < 1 / 24, 'cycleDay restarts near zero');
  assert.equal(afterMenses.phase, 'follicular');
  assert.ok(afterMenses.lutealActivityRelative < 1e-9, 'L reset');
  assert.ok(afterMenses.pituitarySensitivityRelative < 1e-9, 'S reset');
  assert.equal(afterMenses.lutealAgeDays, 0, 'A reset');
  assert.ok(afterMenses.follicularActivityRelative < 0.05, 'F reset');

  const maxCycleDay = Math.max(...states.slice(0, firstMensesIndex + 1).map((state) => state.cycleDay));
  assert.ok(maxCycleDay <= cycleLengthDays + 1e-6, 'first cycle stays inside 29.3 d');
  const laterCycleDays = states.slice(firstMensesIndex + 1).map((state) => state.cycleDay);
  assert.ok(
    Math.max(...laterCycleDays) > cycleLengthDays,
    'ODE branch does not force-wrap cycleDay at 29.3 days',
  );
});

function clampF(value) {
  return Math.min(1, Math.max(0, value));
}

test('luteal support window gate and threshold trigger exact menses reset at one-minute steps', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 });
  const preMenses = {
    ...legacyBaseline({ cycleDay: 26, phase: 'luteal', estradiolPmolL: 300, progesteroneNmolL: 8, lhIuL: 3, fshIuL: 5 }),
    follicularActivityRelative: 0.1,
    lutealActivityRelative: 0.085,
    pituitarySensitivityRelative: 0.01,
    lutealAgeDays: 6,
  };
  let state = preMenses;
  let mensesState = null;
  let previousLutealActivity = state.lutealActivityRelative;
  for (let minute = 0; minute < 400; minute += 1) {
    const next = round({ beat: module.heartbeat, state, dt: 60 }).written;
    if (next.cycleDay === 0) {
      mensesState = next;
      break;
    }
    assert.ok(
      next.lutealActivityRelative < previousLutealActivity,
      `minute ${minute}: L falls after support window`,
    );
    previousLutealActivity = next.lutealActivityRelative;
    assert.equal(next.phase, 'luteal');
    state = next;
  }
  assert.ok(mensesState, 'expected menses trigger after threshold');
  assert.equal(mensesState.phase, 'follicular');
  assert.equal(mensesState.cycleDay, 0);
  assert.equal(mensesState.follicularActivityRelative, 0);
  assert.equal(mensesState.lutealActivityRelative, 0);
  assert.equal(mensesState.pituitarySensitivityRelative, 0);
  assert.equal(mensesState.lutealAgeDays, 0);
  assertClose(mensesState.estradiolPmolL, E2_BASE, 'menses E2 returns to basal');
  assertClose(mensesState.progesteroneNmolL, P4_BASE, 'menses P4 returns to basal');
  assertHpgStateShape(mensesState, 'menses reset');

  const beforeSupport = {
    ...preMenses,
    lutealAgeDays: 5.9,
    lutealActivityRelative: 0.02,
  };
  const next = round({ beat: module.heartbeat, state: beforeSupport, dt: 3600 }).written;
  assert.equal(next.phase, 'luteal', 'support window prevents menses');
  assert.ok(next.cycleDay > beforeSupport.cycleDay, 'cycleDay continues in luteal before support end');
  assert.ok(next.lutealActivityRelative > beforeSupport.lutealActivityRelative, 'L rises toward 1 inside support window');
});

test('P4 suppresses G/LH/FSH, high PRL/lactation suppression follows legacy window and mixing, and scale=0 is open-loop diagnostic', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 });
  const baseLuteal = {
    ...legacyBaseline({
      cycleDay: 22,
      phase: 'luteal',
      estradiolPmolL: 500,
      progesteroneNmolL: 1,
      lhIuL: 4,
      fshIuL: 5,
    }),
    follicularActivityRelative: 0.5,
    lutealActivityRelative: 0.5,
    pituitarySensitivityRelative: 0.6,
    lutealAgeDays: 3,
  };
  const lowP4 = round({ beat: module.heartbeat, state: baseLuteal, dt: 60 }).written;
  const highP4 = round({
    beat: module.heartbeat,
    state: { ...baseLuteal, progesteroneNmolL: 35 },
    dt: 60,
  }).written;
  assert.ok(highP4.lhIuL < lowP4.lhIuL, 'high P4 lowers LH');
  assert.ok(highP4.fshIuL < lowP4.fshIuL, 'high P4 lowers FSH');
  assertClose(highP4.estradiolPmolL, lowP4.estradiolPmolL, 'E2 output unaffected by P4 feedback in same substep');
  assertClose(highP4.progesteroneNmolL, lowP4.progesteroneNmolL, 'P4 output unaffected by P4 feedback in same substep');

  // High PRL reaches the legacy 7-day onset window, then suppresses all output toward SUPPRESSED_BASAL.
  let highProlactinState = {
    ...baseLuteal,
    progesteroneNmolL: 25,
    cycleSuppression: 0,
    highProlactinDays: 6,
  };
  highProlactinState = round({
    beat: module.heartbeat,
    state: highProlactinState,
    pituitary: { prolactinNgMl: 120 },
    dt: 1440 * 60,
  }).written;
  assertClose(highProlactinState.highProlactinDays, 7, 'seven high PRL days reached');
  assert.equal(highProlactinState.cycleSuppression, 0, 'no suppression before full 7-day window');
  highProlactinState = round({
    beat: module.heartbeat,
    state: highProlactinState,
    pituitary: { prolactinNgMl: 120 },
    dt: 1440 * 60,
  }).written;
  assertClose(highProlactinState.highProlactinDays, 8, 'eighth high PRL day');
  assertClose(
    highProlactinState.cycleSuppression,
    0.95 * (1 - 2 ** (-1 / 5)),
    'suppression rises on first post-onset day',
    1e-9,
  );
  let normalProlactinState = {
    ...baseLuteal,
    progesteroneNmolL: 25,
    cycleSuppression: 0,
    highProlactinDays: 6,
  };
  for (let day = 0; day < 2; day += 1) {
    normalProlactinState = round({
      beat: module.heartbeat,
      state: normalProlactinState,
      pituitary: { prolactinNgMl: 8 },
      dt: 1440 * 60,
    }).written;
  }
  for (const field of ['estradiolPmolL', 'progesteroneNmolL', 'lhIuL']) {
    assert.ok(
      highProlactinState[field] < normalProlactinState[field],
      `${field} suppressed by chronic high PRL`,
    );
  }
  const oneHourPrl = round({
    beat: module.heartbeat,
    state: { ...baseLuteal, progesteroneNmolL: 25, highProlactinDays: 7, cycleSuppression: 0 },
    pituitary: { prolactinNgMl: 120 },
    dt: 3600,
  }).written;
  const oneHourNoPrl = round({
    beat: module.heartbeat,
    state: { ...baseLuteal, progesteroneNmolL: 25, highProlactinDays: 7, cycleSuppression: 0 },
    pituitary: { prolactinNgMl: 8 },
    dt: 3600,
  }).written;
  for (const field of ['estradiolPmolL', 'progesteroneNmolL', 'lhIuL', 'fshIuL']) {
    assert.ok(
      oneHourPrl[field] < oneHourNoPrl[field],
      `${field} moves toward SUPPRESSED_BASAL under PRL suppression`,
    );
  }

  const lactating = round({
    beat: module.heartbeat,
    state: { ...baseLuteal, progesteroneNmolL: 25, cycleSuppression: 0, highProlactinDays: 0 },
    pituitary: { prolactinNgMl: 8 },
    mammaryGlands: { lactating: true, stimulationMin: 0 },
    dt: 3600,
  }).written;
  assert.ok(lactating.cycleSuppression > 0, 'established lactation suppresses without 7-day wait');
  const nonLactating = round({
    beat: module.heartbeat,
    state: { ...baseLuteal, progesteroneNmolL: 25, cycleSuppression: 0, highProlactinDays: 0 },
    pituitary: { prolactinNgMl: 8 },
    dt: 3600,
  }).written;
  for (const field of ['estradiolPmolL', 'progesteroneNmolL', 'lhIuL', 'fshIuL']) {
    assert.ok(lactating[field] < nonLactating[field], `${field} suppressed by lactation`);
  }
  const nsfwOff = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 }, { nsfw: false });
  const lactationNsfwOff = round({
    beat: nsfwOff.heartbeat,
    state: { ...baseLuteal, progesteroneNmolL: 25, cycleSuppression: 0, highProlactinDays: 0 },
    pituitary: { prolactinNgMl: 8 },
    mammaryGlands: { lactating: true, stimulationMin: 0 },
    dt: 3600,
  }).written;
  assert.equal(lactationNsfwOff.cycleSuppression, 0, 'nsfw=false disables lactation branch');

  const openLoop = await importModule({
    'ovaries.hpgClosedLoopGainScale': 0,
  });
  const openTrajectory = simulate(openLoop.heartbeat, initialProlactinBaseline(), {
    steps: 48,
    dt: 3600,
    pituitary: { prolactinNgMl: 8 },
  });
  const openStates = openTrajectory.map((step) => step.after);
  for (const state of openStates) {
    assertHpgStateShape(state, 'open loop');
    assert.equal(state.pituitarySensitivityRelative, 0, 'scale=0 keeps S at 0');
    assert.equal(state.phase, 'follicular', 'scale=0 never ovulates');
    assert.equal(state.lutealAgeDays, 0, 'scale=0 keeps A at 0');
    assertClose(state.lhIuL, LH_BASE, 'scale=0 keeps LH at basal', 1e-12);
  }
  assert.ok(
    openStates.at(-1).estradiolPmolL > openStates[0].estradiolPmolL,
    'open-loop FSH still grows follicle proxy',
  );
  assert.ok(
    openStates.at(-1).follicularActivityRelative > openStates[0].follicularActivityRelative,
    'open-loop F rises toward FSH target',
  );
  assert.ok(openStates.at(-1).cycleSuppression === 0, 'open loop has no PRL input');
});

function initialProlactinBaseline() {
  return {
    ...legacyBaseline({ cycleDay: 14, estradiolPmolL: 700, progesteroneNmolL: 1, fshIuL: 8 }),
  };
}

test('large dt matches 60-second stepping across ovulation, PRL onset, and lactation, and dt<=0 holds', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 });

  function fineRun(initial, seconds, { pituitary, mammaryGlands } = {}) {
    let state = initial;
    for (let elapsed = 60; elapsed <= seconds; elapsed += 60) {
      state = round({
        beat: module.heartbeat,
        state,
        pituitary,
        mammaryGlands,
        dt: 60,
        simulatedSeconds: elapsed,
      }).written;
    }
    return state;
  }

  const cases = [
    { label: '1 day follicular', state: legacyBaseline(), seconds: 24 * 3600, pituitary: { prolactinNgMl: 8 } },
    { label: '3 days crossing ovulation', state: initialProlactinBaseline(), seconds: 3 * 24 * 3600, pituitary: { prolactinNgMl: 8 } },
    {
      label: '8 days PRL onset',
      state: legacyBaseline({ cycleDay: 14, estradiolPmolL: 700, progesteroneNmolL: 1, fshIuL: 8 }),
      seconds: 8 * 24 * 3600,
      pituitary: { prolactinNgMl: 120 },
    },
    {
      label: '1 day lactation',
      state: legacyBaseline({ cycleDay: 14, estradiolPmolL: 700, progesteroneNmolL: 1, fshIuL: 8 }),
      seconds: 24 * 3600,
      pituitary: { prolactinNgMl: 8 },
      mammaryGlands: { lactating: true, stimulationMin: 0 },
    },
  ];
  for (const { label, state, seconds, pituitary, mammaryGlands } of cases) {
    const coarse = round({
      beat: module.heartbeat,
      state,
      pituitary,
      mammaryGlands,
      dt: seconds,
    }).written;
    const fine = fineRun(state, seconds, { pituitary, mammaryGlands });
    for (const field of [
      'cycleDay',
      'estradiolPmolL',
      'progesteroneNmolL',
      'lhIuL',
      'fshIuL',
      'cycleSuppression',
      'highProlactinDays',
      'follicularActivityRelative',
      'lutealActivityRelative',
      'pituitarySensitivityRelative',
      'lutealAgeDays',
    ]) {
      assertClose(coarse[field], fine[field], `${label}: ${field} matches 60s steps`, 1e-9);
    }
    assert.equal(coarse.phase, fine.phase, `${label}: phase`);
  }

  const steadySeed = fineRun(legacyBaseline(), 24 * 3600, { pituitary: { prolactinNgMl: 8 } });
  for (const dt of [0, -60, Number.NaN, Number.POSITIVE_INFINITY]) {
    const held = round({ beat: module.heartbeat, state: steadySeed, dt }).written;
    assert.deepEqual(held, steadySeed, `dt=${String(dt)} holds state`);
  }
});

test('downstream consumers follow ODE outputs and ignore the new internal fields', async (t) => {
  t.after(() => setWorkerParameterConfig({}));
  const module = await importModule({ 'ovaries.hpgClosedLoopGainScale': 1 });
  const trajectory = simulate(module.heartbeat, legacyBaseline(), {
    steps: 96,
    dt: 3600,
    pituitary: { prolactinNgMl: 8 },
  });
  const postOvulation = trajectory.find(
    (step) => step.after.phase === 'ovulatory',
  ).after;
  const luteal = trajectory.find(
    (step) => step.after.phase === 'luteal' && step.after.lutealAgeDays >= 1,
  ).after;
  const lutealState = {
    ...luteal,
    cycleDay: 23,
    phase: 'luteal',
    progesteroneNmolL: 40,
  };
  const follicularState = {
    ...postOvulation,
    cycleDay: 10,
    phase: 'follicular',
    estradiolPmolL: 140,
    progesteroneNmolL: 0.8,
    follicularActivityRelative: 0.05,
    lutealActivityRelative: 0,
    pituitarySensitivityRelative: 0,
    lutealAgeDays: 0,
  };
  const mensesState = {
    ...follicularState,
    cycleDay: 0,
    phase: 'follicular',
    estradiolPmolL: 140,
    progesteroneNmolL: 0.8,
    follicularActivityRelative: 0,
    lutealActivityRelative: 0,
    pituitarySensitivityRelative: 0,
    lutealAgeDays: 0,
  };

  // Uterus: menses state requests bleeding/cramps; luteal high P4 raises endometrium toward plateau.
  const uterusMenses = uterusRound({
    state: { ...uterusModule.initialState, endometriumRelative: 0.1 },
    ovaries: mensesState,
  });
  assert.ok(uterusMenses.bleedingRequestMl > 0, 'uterus bleeding request during menses');
  assert.ok(uterusMenses.crampMm > 0, 'uterus cramps during menses');
  const uterusLuteal = uterusRound({
    state: { ...uterusModule.initialState, endometriumRelative: 0.5 },
    ovaries: lutealState,
  });
  assert.equal(uterusLuteal.bleedingRequestMl, 0);
  assert.equal(uterusLuteal.crampMm, 0);
  assert.ok(uterusLuteal.endometriumRelative > 0.5, 'luteal P4/phase raises endometrium');
  const uterusFollicular = uterusRound({
    state: { ...uterusModule.initialState, endometriumRelative: 0.5 },
    ovaries: follicularState,
  });
  assert.equal(uterusFollicular.bleedingRequestMl, 0);
  assert.equal(uterusFollicular.crampMm, 0);
  assert.ok(uterusFollicular.endometriumRelative < 0.5, 'low E2 follicular lowers endometrium');
  const legacyLutealShape = { ...lutealState, follicularActivityRelative: null, lutealActivityRelative: null, pituitarySensitivityRelative: null, lutealAgeDays: null };
  assert.deepEqual(
    uterusRound({ state: { ...uterusModule.initialState, endometriumRelative: 0.5 }, ovaries: legacyLutealShape }),
    uterusLuteal,
    'uterus depends only on legacy fields',
  );

  // Thermoregulation: lutealSetpointOffsetC follows round-start P4, not phase or new fields.
  const thermoState = { coreTemperatureC: 37 };
  const thermoLuteal = thermoRound({ state: thermoState, ovaries: lutealState });
  const thermoFollicular = thermoRound({ state: thermoState, ovaries: follicularState });
  assert.ok(thermoLuteal.lutealSetpointOffsetC > 0, 'luteal P4 raises luteal offset');
  assertClose(thermoLuteal.lutealSetpointOffsetC, 0.3, 'P4 40 above ceiling -> 0.3 C', 1e-12);
  assert.equal(thermoFollicular.lutealSetpointOffsetC, 0, 'low follicular P4 -> 0');
  assert.ok(thermoLuteal.effectiveSetpointC > thermoFollicular.effectiveSetpointC, 'effective setpoint follows P4');
  assertClose(
    thermoRound({ state: thermoState, ovaries: { progesteroneNmolL: 11 } }).lutealSetpointOffsetC,
    0.15,
    'thermoregulation mapping preserves prior linear saturation',
    1e-12,
  );
  assert.deepEqual(
    thermoRound({ state: thermoState, ovaries: legacyLutealShape }),
    thermoLuteal,
    'thermoregulation ignores new internal fields',
  );

  // Interoception libido: E2 drive vs P4 suppression, only when nsfwSexual gate is enabled.
  const interoceptionParams = loadInteroceptionParams();
  function secondaryLibido(ovaries, nsfwSexualEnabled) {
    const io = {
      read: (partId) => (partId === 'ovaries' ? ovaries : undefined),
      readPublished: () => undefined,
    };
    return computeSecondaryChannels(io, null, interoceptionParams, {
      dtMin: 1,
      nsfwSexualEnabled,
      discomfort: 0,
      sexualArousalMm: 0,
      afterglowMm: 0,
    }).libidoMm;
  }
  const highE2 = { ...follicularState, estradiolPmolL: 750, progesteroneNmolL: 0.8 };
  const highP4 = { ...lutealState, estradiolPmolL: 500, progesteroneNmolL: 35 };
  const libidoHighE2 = secondaryLibido(highE2, true);
  const libidoHighP4 = secondaryLibido(highP4, true);
  assert.ok(libidoHighE2 > libidoHighP4, `E2-dominant libido ${libidoHighE2} should exceed P4-dominant ${libidoHighP4}`);
  assert.equal(secondaryLibido(highE2, false), 0, 'nsfwSexual off suppresses libido output');
  assert.equal(secondaryLibido(highP4, false), 0, 'nsfwSexual off suppresses libido output');
});
