import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJsonValue } from '../json-safe.js';
import { loadParameters } from '../lib/parameters.js';
import { checkpoint, launch } from '../test-support/harness.mjs';
import { validateScenarioStrict } from '../tools/model-validation/schema.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const rootManifestPath = join(root, 'body-modules.json');
const roundMs = 60_000;
const sessionId = 'baroreflex-session';
const GATE_KEYS = ['autonomic.baroreflexGainScale', 'heart.parasympatheticRateGain'];
const SCENARIOS = [
  'baseline-rest',
  'volume-deficit',
  'volume-load',
  'posture',
  'exercise-recovery',
  'sleep-wake',
];
const autonomicUrl = new URL('../organs/human-organs/brain/autonomic.ts', import.meta.url).href;
const heartUrl = new URL('../organs/human-organs/heart/heart.ts', import.meta.url).href;

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function scenario(name) {
  return JSON.parse(readFileSync(join(root, 'scenarios', `baroreflex-${name}.json`), 'utf8'));
}

function parseOffsetMin(timezone) {
  if (!timezone) return 0;
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(timezone);
  if (!match) return 0;
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
}

function baselineParts(baseline = {}) {
  const parts = {};
  for (const [reference, value] of Object.entries(baseline)) {
    const [partId, field] = reference.split('.');
    parts[partId] ??= {};
    parts[partId][field] = value;
  }
  return parts;
}

function observationFor(parts, signals, simMin) {
  const entry = { simMin };
  for (const signal of signals) {
    const [partId, field] = signal.split('.');
    entry[signal] = parts[partId]?.[field] ?? null;
  }
  return entry;
}

async function bootScenario(t, name, { gateMode = 'open', run = true } = {}) {
  const data = scenario(name);
  const startMs = data.startTime ? Date.parse(data.startTime) : 0;
  const profile = {
    weightKg: 75,
    heightCm: 170,
    timezoneOffsetMin: data.profile?.timezoneOffsetMin ?? parseOffsetMin(data.timezone),
  };
  let parameters;
  if (gateMode === 'open') parameters = { ...data.parameters };
  else if (gateMode === 'null') parameters = Object.fromEntries(GATE_KEYS.map((key) => [key, null]));
  const seed = {
    ...checkpoint({
      wallTimeMs: startMs,
      simulatedSeconds: 0,
      parts: baselineParts(data.baseline),
      profile,
    }),
    ...(parameters === undefined ? {} : { parameters }),
  };
  let wallMs = startMs;
  const app = await launch(t, {
    seed,
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath: rootManifestPath,
      legacyStatePath: null,
      now: () => wallMs,
    },
  });
  if (!run) return { app, data, startMs };

  const observeMinutes = new Set(data.observe.atMin);
  const observations = new Map();
  const record = (simMin) => {
    observations.set(simMin, observationFor(app.gateway.getState().parts, data.observe.signals, simMin));
  };
  if (observeMinutes.has(0)) record(0);
  const actionsByMinute = new Map();
  for (const action of data.protocol?.actions ?? []) {
    const bucket = actionsByMinute.get(action.atMin) ?? [];
    bucket.push(action);
    actionsByMinute.set(action.atMin, bucket);
  }
  const maxMin = Math.max(...observeMinutes);
  for (let round = 1; round <= maxMin; round += 1) {
    wallMs = startMs + (round - 1) * roundMs;
    for (const action of actionsByMinute.get(round - 1) ?? []) {
      const response = await app.post('/actions', {
        ...action,
        id: action.id ?? `baroreflex-${name}-${round}-${action.type}`,
        sessionId,
      });
      assert.equal(response.status, 202, `${name}: ${action.type} at atMin=${round - 1}`);
    }
    wallMs = startMs + round * roundMs;
    assert.deepEqual(await app.tick(), { ran: true, failed: false }, `${name}: round ${round}`);
    if (observeMinutes.has(round)) record(round);
  }
  return { app, data, startMs, observations };
}

function seededRound(t, { modules, parts = {}, parameters = {}, wallTimeMs = 0, profile = { timezoneOffsetMin: 0 } }) {
  return launch(t, {
    seed: {
      ...checkpoint({ wallTimeMs, simulatedSeconds: 0, parts, profile }),
      parameters,
    },
    modules,
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: { legacyStatePath: null, now: () => wallTimeMs },
  });
}

test('six baroreflex scenarios validate strictly, explicitly enable both gates and run without failures under the root manifest', async (t) => {
  for (const name of SCENARIOS) {
    const data = scenario(name);
    assert.equal(data.id, `baroreflex-${name}`);
    assert.equal(data.source, null);
    validateScenarioStrict(data);
    assert.ok(data.note.includes('test-only'), `${name}: note must mark test-only`);
    assert.ok(data.note.includes('不是默认参数'), `${name}: note must mark non-default`);
    assert.equal(data.parameters['autonomic.baroreflexGainScale'], 1);
    assert.equal(data.parameters['heart.parasympatheticRateGain'], 0.01);

    const { app } = await bootScenario(t, name);
    const parts = app.gateway.getState().parts;
    assertJsonValue(parts);
    for (const signal of data.observe.signals) {
      const [partId, field] = signal.split('.');
      const value = parts[partId]?.[field];
      if (typeof value === 'number') {
        assert.ok(Number.isFinite(value), `${name}: finite ${signal}`);
      } else {
        assert.ok(value === null || typeof value === 'string' || typeof value === 'boolean',
          `${name}: scalar ${signal}`);
      }
    }
  }
});

test('baroreflex baseline rest stays at rest with negligible insensible-loss drift and equals legacy through minute two', async (t) => {
  const open = await bootScenario(t, 'baseline-rest', { gateMode: 'open' });
  const closed = await bootScenario(t, 'baseline-rest', { gateMode: 'null' });
  const defaults = await bootScenario(t, 'baseline-rest', { gateMode: 'default' });

  for (const minute of [0, 1, 2]) {
    const entry = open.observations.get(minute);
    assert.equal(entry['autonomic.sympatheticMm'], 0);
    assert.equal(entry['autonomic.parasympatheticMm'], 20);
    assert.equal(entry['autonomic.posture'], null);
    assert.equal(entry['heart.heartRatePerMin'], 70);
    assert.equal(entry['heart.strokeVolumeMl'], 70);
    assert.equal(entry['heart.cardiacOutputMlMin'], 4900);
    assert.equal(entry['blood.systolicMmHg'], 120);
    assert.equal(entry['blood.diastolicMmHg'], 80);
    assert.deepEqual(entry, closed.observations.get(minute));
  }
  for (const minute of [5, 10, 30]) {
    const entry = open.observations.get(minute);
    const legacy = closed.observations.get(minute);
    assert.equal(legacy['autonomic.sympatheticMm'], 0);
    assert.equal(legacy['autonomic.parasympatheticMm'], 20);
    assert.equal(legacy['heart.heartRatePerMin'], 70);
    assert.ok(entry['autonomic.sympatheticMm'] > 0 && entry['autonomic.sympatheticMm'] < 0.1,
      `minute ${minute}: tiny volume-drift sympathetic response`);
    assert.ok(entry['autonomic.parasympatheticMm'] < 20 && entry['autonomic.parasympatheticMm'] > 19.9);
    assert.ok(Math.abs(entry['heart.heartRatePerMin'] - 70) < 0.1);
    assert.ok(Math.abs(entry['blood.systolicMmHg'] - 120) < 0.1);
  }
  assert.deepEqual(defaults.observations, closed.observations, 'unset gates match explicit null gates');

  const autonomicDefaults = loadParameters(new URL('../organs/human-organs/brain/autonomic.parameters.json', import.meta.url));
  const heartDefaults = loadParameters(new URL('../organs/human-organs/heart/heart.parameters.json', import.meta.url));
  assert.equal(autonomicDefaults['autonomic.baroreflexGainScale'], null);
  assert.equal(heartDefaults['heart.parasympatheticRateGain'], null);
});

test('baroreflex volume deficit raises sympathetic tone, lowers parasympathetic and buffers SBP without touching slow water-sodium outputs', async (t) => {
  const open = await bootScenario(t, 'volume-deficit', { gateMode: 'open' });
  const closed = await bootScenario(t, 'volume-deficit', { gateMode: 'null' });
  const slowSignals = [
    'bodyFluid.waterVolumeMl',
    'bodyFluid.plasmaVolumeMl',
    'bodyFluid.plasmaOsmolalityMOsmKg',
    'bodyFluid.plasmaSodiumMmolL',
    'hypothalamusAdh.relativeConcentration',
    'hypothalamusThirst.thirst',
    'kidney.urineProductionRequestMl',
    'heart.anpRelative',
  ];
  for (const minute of open.observations.keys()) {
    const a = open.observations.get(minute);
    const b = closed.observations.get(minute);
    for (const signal of slowSignals) {
      assert.equal(a[signal], b[signal], `minute ${minute}: ${signal} must not depend on baroreflex gate`);
    }
  }
  const lateOpen = open.observations.get(60);
  const lateClosed = closed.observations.get(60);
  assert.ok(lateOpen['autonomic.sympatheticMm'] > 5 && lateOpen['autonomic.sympatheticMm'] < 8);
  assert.ok(lateOpen['autonomic.parasympatheticMm'] > 14 && lateOpen['autonomic.parasympatheticMm'] < 17);
  assert.ok(lateOpen['heart.heartRatePerMin'] > 72 && lateOpen['heart.heartRatePerMin'] < 78);
  assert.ok(lateOpen['heart.strokeVolumeMl'] < 65, 'preload reduction lowers SV');
  assert.ok(lateOpen['blood.systolicMmHg'] > 118 && lateOpen['blood.systolicMmHg'] < 123);
  assert.ok(lateOpen['blood.systolicMmHg'] > lateClosed['blood.systolicMmHg'] + 5);
  assert.ok(lateClosed['blood.systolicMmHg'] > 110 && lateClosed['blood.systolicMmHg'] < 116);
  assert.equal(lateClosed['autonomic.sympatheticMm'], 0);
  assert.equal(lateClosed['autonomic.parasympatheticMm'], 20);
  assert.equal(lateClosed['heart.heartRatePerMin'], 70);
  for (const minute of [10, 30, 60]) {
    const entry = open.observations.get(minute);
    assert.ok(entry['blood.systolicMmHg'] > 118 && entry['blood.systolicMmHg'] < 123, `no SBP oscillation at ${minute}`);
  }
});

test('baroreflex volume load lowers HR through parasympathetic braking and buffers SBP without touching slow water-sodium outputs', async (t) => {
  const open = await bootScenario(t, 'volume-load', { gateMode: 'open' });
  const closed = await bootScenario(t, 'volume-load', { gateMode: 'null' });
  const slowSignals = [
    'bodyFluid.waterVolumeMl',
    'bodyFluid.plasmaVolumeMl',
    'bodyFluid.plasmaOsmolalityMOsmKg',
    'bodyFluid.plasmaSodiumMmolL',
    'hypothalamusAdh.relativeConcentration',
    'hypothalamusThirst.thirst',
    'kidney.urineProductionRequestMl',
    'heart.anpRelative',
  ];
  for (const minute of open.observations.keys()) {
    for (const signal of slowSignals) {
      assert.equal(
        open.observations.get(minute)[signal],
        closed.observations.get(minute)[signal],
        `minute ${minute}: ${signal} must not depend on baroreflex gate`,
      );
    }
  }
  const lateOpen = open.observations.get(60);
  const lateClosed = closed.observations.get(60);
  assert.equal(lateOpen['autonomic.sympatheticMm'], 0);
  assert.ok(lateOpen['autonomic.parasympatheticMm'] > 25 && lateOpen['autonomic.parasympatheticMm'] < 32);
  assert.ok(lateOpen['heart.heartRatePerMin'] < 67 && lateOpen['heart.heartRatePerMin'] >= 45);
  assert.equal(lateOpen['heart.strokeVolumeMl'], 80.5);
  assert.ok(lateOpen['blood.systolicMmHg'] > 121 && lateOpen['blood.systolicMmHg'] < 124);
  assert.ok(lateOpen['blood.systolicMmHg'] < lateClosed['blood.systolicMmHg'] - 5);
  assert.equal(lateClosed['heart.heartRatePerMin'], 70);
  assert.equal(lateClosed['autonomic.parasympatheticMm'], 20);
});

test('baroreflex posture actions follow one-round lag, return to supine, ignore invalid payloads and stay neutral when gates are closed', async (t) => {
  const open = await bootScenario(t, 'posture', { gateMode: 'open' });
  const closed = await bootScenario(t, 'posture', { gateMode: 'null' });
  const expectedPosture = new Map([
    [0, null], [1, 'standing'], [2, 'standing'], [20, 'standing'],
    [21, 'sitting'], [40, 'sitting'], [41, 'supine'], [50, 'supine'],
    [51, 'supine'], [60, 'supine'],
  ]);
  for (const [minute, posture] of expectedPosture) {
    assert.equal(open.observations.get(minute)['autonomic.posture'], posture, `open posture at ${minute}`);
    assert.equal(closed.observations.get(minute)['autonomic.posture'], posture, `closed posture at ${minute}`);
  }
  for (const minute of open.observations.keys()) {
    const legacy = closed.observations.get(minute);
    const gated = open.observations.get(minute);
    assert.equal(legacy['autonomic.sympatheticMm'], 0);
    assert.equal(legacy['autonomic.parasympatheticMm'], 20);
    assert.equal(legacy['heart.heartRatePerMin'], 70);
    assert.equal(gated['bodyFluid.plasmaVolumeMl'], legacy['bodyFluid.plasmaVolumeMl']);
    assert.equal(gated['blood.bloodVolumeMl'], legacy['blood.bloodVolumeMl']);
  }
  const standing5 = open.observations.get(5);
  const sitting25 = open.observations.get(25);
  const supine60 = open.observations.get(60);
  assert.ok(standing5['autonomic.sympatheticMm'] > 5, 'standing raises sympathetic');
  assert.ok(standing5['autonomic.parasympatheticMm'] < 17);
  assert.ok(standing5['heart.heartRatePerMin'] > 73);
  assert.ok(sitting25['autonomic.sympatheticMm'] > 2 &&
    sitting25['autonomic.sympatheticMm'] < standing5['autonomic.sympatheticMm'],
  'sitting is intermediate');
  assert.ok(supine60['autonomic.sympatheticMm'] < 1.5, 'supine returns toward baseline');
  assert.ok(supine60['heart.heartRatePerMin'] < sitting25['heart.heartRatePerMin']);
  assert.equal(open.observations.get(51)['autonomic.posture'], 'supine', 'invalid set_posture ignored');
});

test('baroreflex exercise reset preserves exercise tachycardia and accelerates post-exercise HR recovery via parasympathetic rebound', async (t) => {
  const open = await bootScenario(t, 'exercise-recovery', { gateMode: 'open' });
  const closed = await bootScenario(t, 'exercise-recovery', { gateMode: 'null' });
  for (const minute of [2, 5, 10, 29, 30, 31]) {
    assert.equal(open.observations.get(minute)['heart.heartRatePerMin'], 175, `exercise HR at ${minute}`);
    assert.equal(closed.observations.get(minute)['heart.heartRatePerMin'], 175, `legacy exercise HR at ${minute}`);
  }
  for (const minute of [5, 10, 29, 30, 31]) {
    assert.equal(open.observations.get(minute)['blood.systolicMmHg'], 200, `exercise SBP not suppressed at ${minute}`);
    assert.equal(closed.observations.get(minute)['blood.systolicMmHg'], 200);
  }
  const recovery40 = open.observations.get(40);
  const legacy40 = closed.observations.get(40);
  assert.ok(recovery40['autonomic.parasympatheticMm'] > 24, 'post-exercise parasympathetic rebound above reference');
  assert.ok(recovery40['heart.heartRatePerMin'] < legacy40['heart.heartRatePerMin'] - 5,
    'parasympathetic gate accelerates HR recovery');
  for (const minute of [45, 60]) {
    assert.ok(
      open.observations.get(minute)['heart.heartRatePerMin']
        < closed.observations.get(minute)['heart.heartRatePerMin'],
      `HR recovery advantage at ${minute}`,
    );
  }
  assert.ok(open.observations.get(40)['autonomic.sympatheticMm'] < open.observations.get(33)['autonomic.sympatheticMm'],
    'sympathetic decays after exercise');
  assert.ok(open.observations.get(60)['autonomic.parasympatheticMm'] > 23);
});

test('baroreflex sleep keeps stage HR floors, hands off parasympathetic at wake and avoids post-wake bradycardia', async (t) => {
  const open = await bootScenario(t, 'sleep-wake', { gateMode: 'open' });
  const closed = await bootScenario(t, 'sleep-wake', { gateMode: 'null' });
  const stages = [
    [0, false, 'awake'],
    [1, true, 'light'],
    [10, true, 'light'],
    [30, true, 'deep'],
    [60, true, 'light'],
    [70, true, 'rem'],
    [80, true, 'rem'],
    [81, false, 'awake'],
  ];
  for (const [minute, sleeping, stage] of stages) {
    for (const run of [open, closed]) {
      const entry = run.observations.get(minute);
      assert.equal(entry['sleep.sleeping'], sleeping, `sleeping at ${minute}`);
      assert.equal(entry['sleep.sleepStage'], stage, `stage at ${minute}`);
    }
  }
  assert.equal(open.observations.get(1)['sleep.wakeEvent'], 'none');
  assert.equal(open.observations.get(81)['sleep.wakeEvent'], 'action');

  for (const minute of [1, 10, 30, 60, 70, 80]) {
    assertClose(
      open.observations.get(minute)['heart.heartRatePerMin'],
      closed.observations.get(minute)['heart.heartRatePerMin'],
      `sleeping minutes do not apply parasympathetic braking (${minute})`,
      1e-9,
    );
  }
  assertClose(open.observations.get(10)['heart.heartRatePerMin'], 60.2, 'light sleep HR');
  assertClose(open.observations.get(30)['heart.heartRatePerMin'], 54.6, 'deep sleep HR');
  assert.equal(open.observations.get(80)['autonomic.sympatheticMm'], closed.observations.get(80)['autonomic.sympatheticMm']);

  const wakeParaOpen = open.observations.get(81)['autonomic.parasympatheticMm'];
  const wakeParaClosed = closed.observations.get(81)['autonomic.parasympatheticMm'];
  assert.ok(wakeParaOpen < wakeParaClosed - 5, `wake handoff lowers residual parasympathetic (${wakeParaOpen} vs ${wakeParaClosed})`);
  assert.ok(wakeParaOpen > 20 && wakeParaOpen < 35);

  const awakeOpen = open.observations.get(82);
  const awakeClosed = closed.observations.get(82);
  assert.ok(awakeOpen['heart.heartRatePerMin'] > 68 && awakeOpen['heart.heartRatePerMin'] < 73,
    'handoff keeps first awake HR near resting');
  assert.ok(awakeOpen['heart.heartRatePerMin'] < awakeClosed['heart.heartRatePerMin'] - 3);
  for (const minute of [81, 82, 83, 85, 90, 100, 110]) {
    assert.ok(open.observations.get(minute)['heart.heartRatePerMin'] >= 45,
      `no bradycardia after wake at ${minute}`);
  }
});

test('baroreflex old archives without posture load with null posture and accept set_posture through the real Gateway', async (t) => {
  const app = await launch(t, {
    seed: {
      ...checkpoint({
        wallTimeMs: 0,
        simulatedSeconds: 0,
        parts: { autonomic: { sympatheticMm: 0, parasympatheticMm: 20, startleActive: false } },
        profile: { weightKg: 75, heightCm: 170, timezoneOffsetMin: 0 },
      }),
      parameters: {
        'autonomic.baroreflexGainScale': 1,
        'heart.parasympatheticRateGain': 0.01,
      },
    },
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: { manifestPath: rootManifestPath, legacyStatePath: null, now: () => 0 },
  });
  assert.deepEqual(await app.tick(), { ran: true, failed: false });
  assert.equal(app.gateway.getState().parts.autonomic.posture, null);

  const response = await app.post('/actions', {
    id: 'old-archive-posture',
    sessionId,
    type: 'set_posture',
    posture: 'standing',
  });
  assert.equal(response.status, 202);
  assert.deepEqual(await app.tick(), { ran: true, failed: false });
  const parts = app.gateway.getState().parts;
  assert.equal(parts.autonomic.posture, 'standing');
  assertJsonValue(parts);
});

test('baroreflex failures roll back with the batch and retry writes autonomic/heart once', async (t) => {
  const bodyFluidStub = `
    export const id = 'bodyFluid';
    export const actionTypes = [];
    export const fields = { plasmaVolumeMl: { unit: 'mL', mode: 'absolute' } };
    export const initialState = { plasmaVolumeMl: 2250 };
    export function heartbeat() {}
  `;
  const bloodStub = `
    export const id = 'blood';
    export const actionTypes = [];
    export const fields = {
      systolicMmHg: { unit: 'mmHg', mode: 'absolute' },
      bloodVolumeMl: { unit: 'mL', mode: 'absolute' },
    };
    export const initialState = { systolicMmHg: 75, bloodVolumeMl: 5000 };
    export function heartbeat() {}
  `;
  const app = await seededRound(t, {
    modules: {
      'bodyFluid.mjs': bodyFluidStub,
      'blood.mjs': bloodStub,
      'autonomic.mjs': `export * from ${JSON.stringify(autonomicUrl)};`,
      'heart.mjs': `export * from ${JSON.stringify(heartUrl)};`,
      'flaky.mjs': `
        import { readFileSync, writeFileSync } from 'node:fs';
        const counterFile = new URL('./flaky-counter.txt', import.meta.url);
        export const id = 'flaky';
        export const actionTypes = [];
        export const fields = {};
        export const initialState = {};
        export function heartbeat() {
          let count = 0;
          try { count = Number(readFileSync(counterFile, 'utf8')) || 0; } catch {}
          count += 1;
          writeFileSync(counterFile, String(count));
          if (count === 1) throw new Error('planned baroreflex failure');
        }
      `,
    },
    parts: {
      bodyFluid: { plasmaVolumeMl: 2250 },
      blood: { systolicMmHg: 75, bloodVolumeMl: 5000 },
      autonomic: { sympatheticMm: 0, parasympatheticMm: 20, startleActive: false, posture: null },
      heart: { heartRatePerMin: 70, strokeVolumeMl: 70, cardiacOutputMlMin: 4900, maxCardiacOutputMlMin: 16380, anpRelative: 1 },
    },
    parameters: {
      'autonomic.baroreflexGainScale': 1,
      'heart.parasympatheticRateGain': 0.01,
    },
  });

  const failed = await app.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const afterFailure = app.state();
  assert.equal(afterFailure.snapshot.simulatedSeconds, 0);
  assert.deepEqual(afterFailure.snapshot.parts.autonomic, {
    sympatheticMm: 0,
    parasympatheticMm: 20,
    startleActive: false,
    posture: null,
  });
  assert.deepEqual(afterFailure.snapshot.parts.heart, {
    heartRatePerMin: 70,
    strokeVolumeMl: 70,
    cardiacOutputMlMin: 4900,
    maxCardiacOutputMlMin: 16380,
    anpRelative: 1,
  });

  const retried = await app.tick();
  assert.deepEqual(retried, { ran: true, failed: false });
  const parts = app.gateway.getState().parts;
  assert.ok(parts.autonomic.sympatheticMm > 0, 'retry commits baroreflex sympathetic write');
  assert.ok(parts.autonomic.parasympatheticMm < 20, 'retry commits baroreflex parasympathetic write');
  assert.equal(app.gateway.getState().simulatedSeconds, 60);
  assertJsonValue(parts);
});

test('baroreflex invalid plasmaVolume and parasympatheticMm fail the Gateway round without writing', async (t) => {
  const invalidFluid = await seededRound(t, {
    modules: {
      'bodyFluid.mjs': `
        export const id = 'bodyFluid';
        export const actionTypes = [];
        export const fields = { plasmaVolumeMl: { unit: 'mL', mode: 'absolute' } };
        export const initialState = { plasmaVolumeMl: null };
        export function heartbeat() {}
      `,
      'autonomic.mjs': `export * from ${JSON.stringify(autonomicUrl)};`,
    },
    parts: { bodyFluid: { plasmaVolumeMl: null }, autonomic: { sympatheticMm: 0, parasympatheticMm: 20, startleActive: false, posture: null } },
    parameters: { 'autonomic.baroreflexGainScale': 1 },
  });
  assert.deepEqual(await invalidFluid.tick(), { ran: true, failed: true });
  const fluidState = invalidFluid.state();
  assert.equal(fluidState.snapshot.simulatedSeconds, 0);
  assert.equal(fluidState.snapshot.parts.autonomic.sympatheticMm, 0);
  assert.equal(fluidState.snapshot.parts.bodyFluid.plasmaVolumeMl, null);

  const invalidPara = await seededRound(t, {
    modules: {
      'autonomic.mjs': `
        export const id = 'autonomic';
        export const actionTypes = [];
        export const fields = {
          sympatheticMm: { unit: 'mm', mode: 'absolute' },
          parasympatheticMm: { unit: 'mm', mode: 'absolute' },
          posture: { unit: '1', mode: 'absolute' },
        };
        export const initialState = { sympatheticMm: 0, parasympatheticMm: 'bad', posture: null };
        export function heartbeat() {}
      `,
      'heart.mjs': `export * from ${JSON.stringify(heartUrl)};`,
    },
    parts: {
      autonomic: { sympatheticMm: 0, parasympatheticMm: 'bad', posture: null },
      heart: { heartRatePerMin: 70, strokeVolumeMl: 70, cardiacOutputMlMin: 4900, maxCardiacOutputMlMin: 16380, anpRelative: 1 },
    },
    parameters: { 'heart.parasympatheticRateGain': 0.01 },
  });
  assert.deepEqual(await invalidPara.tick(), { ran: true, failed: true });
  const paraState = invalidPara.state();
  assert.equal(paraState.snapshot.simulatedSeconds, 0);
  assert.deepEqual(paraState.snapshot.parts.heart, {
    heartRatePerMin: 70,
    strokeVolumeMl: 70,
    cardiacOutputMlMin: 4900,
    maxCardiacOutputMlMin: 16380,
    anpRelative: 1,
  });
});
