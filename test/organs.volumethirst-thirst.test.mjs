import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { assertJsonValue } from '../json-safe.js';
import { loadParameters, setWorkerParameterConfig } from '../lib/parameters.js';
import {
  evaluateAllAreas,
  hasCurrentThirstProjection,
  readFlag,
  steadyMessageForArea,
} from '../lib/tools/feelings-evaluate.js';
import { buildBodyFeelingsSummary, formatBodyFeelingsContext } from '../lib/tools/feelings-summary.js';
import { loadInteroceptionParams } from '../organs/human-organs/brain/interoception-params.ts';
import {
  fields as interoFields,
  heartbeat as interoHeartbeat,
  initialState as interoInitialState,
} from '../organs/human-organs/brain/interoception.ts';
import {
  fields as thirstFields,
  heartbeat as thirstHeartbeat,
  initialState as thirstInitialState,
} from '../organs/human-organs/brain/hypothalamus-thirst.ts';
import { observeCoreSignals } from '../organs/human-organs/brain/notify-policy.ts';
import { heartbeat as notifyHeartbeat } from '../organs/human-organs/brain/notify.ts';
import {
  CORE_CLAUSES,
  RESOLVED_EPISODE_LABELS,
  SIGNAL_PRIORITY,
  THIRST_VOLUME_CLAUSES,
} from '../organs/human-organs/brain/notify-text.ts';
import { checkpoint } from '../test-support/harness.mjs';
import { validateScenarioStrict } from '../tools/model-validation/schema.mjs';
import { createBodyTools } from '../tools.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'body-modules.json');
const parametersUrl = new URL('../organs/human-organs/brain/interoception.parameters.json', import.meta.url);
const parameterFile = JSON.parse(readFileSync(parametersUrl, 'utf8'));
const interoParametersReference = 'organs/human-organs/brain/interoception.parameters.json';
const thermalParametersUrl = new URL('../organs/human-organs/brain/thermoregulation.parameters.json', import.meta.url);
const thermalParameterFile = JSON.parse(readFileSync(thermalParametersUrl, 'utf8'));
const thermalParametersReference = 'organs/human-organs/brain/thermoregulation.parameters.json';
const thermalValues = Object.fromEntries(
  thermalParameterFile.parameters.map((parameter) => [parameter.id, parameter.value]),
);
const notifyParametersUrl = new URL('../organs/human-organs/brain/notify.parameters.json', import.meta.url);
const NEW_PARAMETER_IDS = [
  'interoception.thirst.volumeMarkedMm',
  'interoception.thirst.volumeShareThreshold',
  'interoception.thirst.oralReliefMarkedMm',
];
const SESSION_ID = 'vt-session';
const NO_NSFW = { nsfwSexualEnabled: false, nsfwLactationEnabled: false };
const POTASSIUM_INTAKE_PER_ROUND = 67.5 / 1440;

const CAPACITY_BAND_TEXTS = {
  1: '身上隐约有点发干发紧，微微想喝点水。',
  2: '身上隐隐发紧，喉咙发干，觉得有些缺水。',
  3: '身上发紧发沉，嘴里和喉咙干得厉害，渴得难受。',
};
const OLD_BAND_TEXTS = {
  1: '喉咙隐约有一点微渴。',
  2: '喉咙微微发干，有些口渴。',
  3: '嘴里和喉咙干得发紧，口渴得厉害。',
};
const QUICK_RELIEF_TEXT = '刚喝下去的水润了润嘴里和喉咙，渴意缓了些。';
const STEADY_THIRST_TEXT = '嘴里温润，不觉得口渴。';

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function thirstRound(bodyFluid) {
  let written;
  thirstHeartbeat({
    read: (partId) => (partId === 'bodyFluid' ? bodyFluid : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
    notify: () => { throw new Error('hypothalamusThirst must not notify'); },
  });
  assertJsonValue(written);
  return written;
}

function interoRound(inputs = {}, beat = interoHeartbeat) {
  const parts = {
    interoception: inputs.interoception,
    stomach: inputs.stomach,
    hypothalamusThirst: inputs.thirst,
    bladder: inputs.bladder,
    uterus: inputs.uterus,
    salivaryGlands: inputs.salivaryGlands,
    esophagus: inputs.esophagus,
  };
  let written;
  beat({
    read: (partId) => (partId === undefined
      ? { simulatedSeconds: inputs.snapshotSeconds ?? 0 }
      : parts[partId]),
    actions: [],
    dt: inputs.dt ?? 60,
    simulatedSeconds: inputs.simulatedSeconds ?? 60,
    write: (next) => { written = next; },
  });
  assertJsonValue(written);
  return written;
}

function thirstSnapshot({
  simulatedSeconds = 60,
  projectedAt = 60,
  intero = {},
  hypothalamusThirst = {},
} = {}) {
  const interoception = {
    thirst: 70,
    oralThirstReliefFraction: 0,
    ...(projectedAt === undefined ? {} : { thirstProjectionAtSimulatedSeconds: projectedAt }),
    ...intero,
  };
  return {
    simulatedSeconds,
    parts: {
      interoception,
      ...(hypothalamusThirst === null ? {} : { hypothalamusThirst }),
    },
  };
}

function noDigits(value, label) {
  const texts = [];
  const collect = (item) => {
    if (typeof item === 'string') texts.push(item);
    else if (Array.isArray(item)) item.forEach(collect);
    else if (item && typeof item === 'object') Object.values(item).forEach(collect);
  };
  collect(value);
  for (const text of texts) {
    assert.equal(/\d|\p{Nd}/u.test(text), false, `${label} must not contain digits: ${text}`);
  }
}

function hasThirstFeeling(state, level, feeling) {
  return state.feelings.some(
    (item) => item.area === 'thirst' && item.level === level && item.feeling === feeling,
  );
}

function levels(overrides = {}) {
  return { hunger: 0, fullness: 0, urinary: 0, thirst: 0, ...overrides };
}

function notifySession(overrides = {}) {
  return {
    lastSentAt: null,
    backoffStep: 0,
    lastUrgentSentAt: null,
    urgentBackoffStep: 0,
    lastInvoluntaryVoidedMl: 0,
    lastLevel: 0,
    lastKind: null,
    lastSeenAt: 0,
    levels: levels(),
    sensations: {},
    ...overrides,
  };
}

function notifyRound({
  state,
  interoception = { hunger: 50, fullness: 0 },
  actions = [],
  simulatedSeconds = 60,
  suppressNotifications = false,
  boundSessionId = null,
} = {}) {
  const notifications = [];
  let written;
  notifyHeartbeat({
    read: (partId) => {
      if (partId === 'brainNotify') return state;
      if (partId === 'interoception') return interoception;
      return undefined;
    },
    actions,
    dt: 60,
    simulatedSeconds,
    suppressNotifications,
    boundSessionId,
    notify: (notification) => { notifications.push(notification); },
    write: (next) => { written = next; },
  });
  return { written, notifications };
}

function makeTaskTempDir() {
  const parent = join(tmpdir(), 'dsh-body');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, 'volumethirst.'));
}

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // A previous gateway in the same test already mocked this method.
    }
  }
}

function bodyFluidState(waterMl, sodiumPoolMmol, potassiumPoolMmol) {
  const ecfOsmoles = 1.9 * sodiumPoolMmol + 190;
  const icfOsmoles = 1.9 * potassiumPoolMmol;
  const totalOsmoles = ecfOsmoles + icfOsmoles;
  const ecfWaterMl = (waterMl * ecfOsmoles) / totalOsmoles;
  const icfWaterMl = (waterMl * icfOsmoles) / totalOsmoles;
  return {
    waterVolumeMl: waterMl,
    waterDeficit: Math.max(-1, Math.min(1, (30000 - waterMl) / 500)),
    sodiumPoolMmol,
    potassiumPoolMmol,
    ecfWaterMl,
    icfWaterMl,
    plasmaSodiumMmolL: sodiumPoolMmol / (ecfWaterMl / 1000),
    plasmaPotassiumMmolL: 4 * (potassiumPoolMmol / 3000) * (20000 / icfWaterMl),
    plasmaOsmolalityMOsmKg: totalOsmoles / (waterMl / 1000),
    plasmaVolumeMl: ecfWaterMl / 4,
  };
}

async function startBody(t, { parts = {}, withSession = true } = {}) {
  silence(t);
  const dir = makeTaskTempDir();
  const statePath = join(dir, 'body-state.json');
  writeFileSync(
    statePath,
    JSON.stringify(checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts: {
        ...(withSession ? { brainNotify: { lastSessionId: SESSION_ID } } : {}),
        ...parts,
      },
    })),
  );
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return { gateway, tools: createBodyTools(gateway), dir };
}

function fakeExec(sessionId = SESSION_ID) {
  return { agent: { session: { id: sessionId } }, callId: 'vt-body-state', signal: new AbortController().signal };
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

function electrolyteLosses(parts) {
  const fluid = parts.bodyFluid;
  return {
    sodium: fluid.urineSodiumMmol + fluid.sweatSodiumMmol
      + fluid.bleedingSodiumMmol + fluid.milkSodiumMmol,
    potassium: fluid.urinePotassiumMmol + fluid.sweatPotassiumMmol
      + fluid.bleedingPotassiumMmol + fluid.milkPotassiumMmol,
  };
}

test('hypothalamusThirst writes raw unclamped dual-drive components while only thirst clamps', () => {
  assert.deepEqual(thirstFields, {
    thirst: { unit: 'mm', mode: 'absolute' },
    osmoticComponentMm: { unit: 'mm', mode: 'absolute' },
    volumeComponentMm: { unit: 'mm', mode: 'absolute' },
  });
  assert.deepEqual(thirstInitialState, { thirst: 0, osmoticComponentMm: 0, volumeComponentMm: 0 });

  const cases = [
    [{ plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 2500 }, 25.758, 0, 25.758],
    [{ plasmaOsmolalityMOsmKg: 285, plasmaVolumeMl: 2250 }, 0, 6, 6],
    [{ plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 2000 }, 25.758, 36, 61.758],
    [{ plasmaOsmolalityMOsmKg: 320, plasmaVolumeMl: 2000 }, 5.4 * (320 - 285.23), 36, 100],
    [{ plasmaOsmolalityMOsmKg: 285.23, plasmaVolumeMl: 2500 }, 0, 0, 0],
    [{ plasmaOsmolalityMOsmKg: 285.2, plasmaVolumeMl: 2500 }, 0, 0, 0],
    [{ plasmaOsmolalityMOsmKg: 285, plasmaVolumeMl: 2700 }, 0, 0, 0],
  ];
  for (const [bodyFluid, osm, vol, thirst] of cases) {
    const written = thirstRound(bodyFluid);
    assert.deepEqual(Object.keys(written), ['thirst', 'osmoticComponentMm', 'volumeComponentMm']);
    assertClose(written.osmoticComponentMm, osm, `osm @ ${JSON.stringify(bodyFluid)}`);
    assertClose(written.volumeComponentMm, vol, `vol @ ${JSON.stringify(bodyFluid)}`);
    assertClose(written.thirst, thirst, `thirst @ ${JSON.stringify(bodyFluid)}`);
  }

  const saturated = thirstRound({ plasmaOsmolalityMOsmKg: 320, plasmaVolumeMl: 2000 });
  assert.ok(saturated.osmoticComponentMm > 100, 'raw osmotic component is not clamped to 100');
  assert.equal(saturated.thirst, 100);
});

test('hypothalamusThirst keeps legacy branches, zero no-drive components, and rejects malformed input without writing', () => {
  const legacy = thirstRound({ waterVolumeMl: 28400 });
  const equivalentOsmolality = 285.23 * (30000 / 28400);
  const legacyOsm = 5.4 * Math.max(0, equivalentOsmolality - 285.23);
  assertClose(legacy.osmoticComponentMm, legacyOsm, 'legacy osmotic component');
  assert.equal(legacy.volumeComponentMm, 0);
  assertClose(legacy.thirst, Math.min(100, Math.max(0, legacyOsm)), 'legacy thirst');

  const fromDeficit = thirstRound({ waterDeficit: 1 });
  const deficitOsmolality = 285.23 * (30000 / 29500);
  assertClose(
    fromDeficit.osmoticComponentMm,
    5.4 * Math.max(0, deficitOsmolality - 285.23),
    'waterDeficit fallback component',
  );
  assert.equal(fromDeficit.volumeComponentMm, 0);

  for (const noLoss of [
    undefined,
    {},
    { waterVolumeMl: 30000 },
    { waterVolumeMl: 31000 },
    { waterDeficit: 0 },
    { waterDeficit: Number.NaN },
  ]) {
    assert.deepEqual(
      thirstRound(noLoss),
      { thirst: 0, osmoticComponentMm: 0, volumeComponentMm: 0 },
      `no-drive state ${JSON.stringify(noLoss)}`,
    );
  }

  for (const [label, bodyFluid] of [
    ['NaN osmolality', { plasmaOsmolalityMOsmKg: Number.NaN, plasmaVolumeMl: 2500 }],
    ['string osmolality', { plasmaOsmolalityMOsmKg: '290', plasmaVolumeMl: 2500 }],
    ['negative osmolality', { plasmaOsmolalityMOsmKg: -1, plasmaVolumeMl: 2500 }],
    ['missing plasma volume', { plasmaOsmolalityMOsmKg: 290 }],
    ['NaN plasma volume', { plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: Number.NaN }],
    ['negative plasma volume', { plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: -1 }],
  ]) {
    const writes = [];
    assert.throws(() => {
      thirstHeartbeat({
        read: (partId) => (partId === 'bodyFluid' ? bodyFluid : undefined),
        actions: [],
        dt: 60,
        simulatedSeconds: 60,
        write: (next) => { writes.push(next); },
        notify: () => { throw new Error('hypothalamusThirst must not notify'); },
      });
    }, Error, label);
    assert.equal(writes.length, 0, `${label}: must not write`);
  }
});

test('interoception splits slow thirst by component share and marks capacity dominance strictly', () => {
  const cases = [
    [
      { thirst: 80, osmoticComponentMm: 30, volumeComponentMm: 10 },
      20, 60, false,
    ],
    [
      { thirst: 80, osmoticComponentMm: 10, volumeComponentMm: 30 },
      60, 20, true,
    ],
    [
      { thirst: 8, osmoticComponentMm: 1, volumeComponentMm: 1 },
      4, 4, false,
    ],
    [
      { thirst: 5, osmoticComponentMm: 1, volumeComponentMm: 3 },
      3.75, 1.25, false,
    ],
    [
      { thirst: 80, osmoticComponentMm: 0, volumeComponentMm: 10 },
      80, 0, true,
    ],
  ];
  for (const [thirstReading, volumeThirstMm, osmoticThirstMm, marked] of cases) {
    const written = interoRound({ thirst: thirstReading });
    assertClose(written.volumeThirstMm, volumeThirstMm, `volumeThirstMm ${JSON.stringify(thirstReading)}`);
    assertClose(written.osmoticThirstMm, osmoticThirstMm, `osmoticThirstMm ${JSON.stringify(thirstReading)}`);
    assertClose(written.volumeThirstMm + written.osmoticThirstMm, written.thirst, 'components sum to T');
    assert.equal(written.volumeThirstMarked, marked, `marked ${JSON.stringify(thirstReading)}`);
    assert.equal(written.oralThirstReliefMm, 0);
    assert.equal(written.oralThirstReliefActive, false);
    assert.ok(written.volumeThirstMm >= 0 && written.volumeThirstMm <= 100);
    assert.ok(written.osmoticThirstMm >= 0 && written.osmoticThirstMm <= 100);
  }
});

test('interoception treats missing or malformed component readings as zero per side', () => {
  for (const thirstReading of [
    { thirst: 80 },
    { thirst: 80, osmoticComponentMm: Number.NaN, volumeComponentMm: Number.NaN },
    { thirst: 80, osmoticComponentMm: -5, volumeComponentMm: -1 },
    { thirst: 80, osmoticComponentMm: '30', volumeComponentMm: null },
    { thirst: 80, osmoticComponentMm: Number.POSITIVE_INFINITY, volumeComponentMm: { value: 1 } },
  ]) {
    const written = interoRound({ thirst: thirstReading });
    assert.equal(written.thirst, 80);
    assert.equal(written.volumeThirstMm, 0, `volume @ ${JSON.stringify(thirstReading)}`);
    assert.equal(written.osmoticThirstMm, 80, `osmotic @ ${JSON.stringify(thirstReading)}`);
    assert.equal(written.volumeThirstMarked, false);
  }

  const onlyVolume = interoRound({
    thirst: { thirst: 80, osmoticComponentMm: -1, volumeComponentMm: 20 },
  });
  assertClose(onlyVolume.volumeThirstMm, 80, 'invalid osmotic side defaults to zero');
  assert.equal(onlyVolume.osmoticThirstMm, 0);
  assert.equal(onlyVolume.volumeThirstMarked, true);

  const onlyOsmotic = interoRound({
    thirst: { thirst: 80, osmoticComponentMm: 30, volumeComponentMm: Number.NaN },
  });
  assert.equal(onlyOsmotic.volumeThirstMm, 0, 'invalid volume side defaults to zero');
  assert.equal(onlyOsmotic.osmoticThirstMm, 80);
  assert.equal(onlyOsmotic.volumeThirstMarked, false);

  const missingPart = interoRound({});
  assert.equal(missingPart.thirst, 0);
  assert.equal(missingPart.volumeThirstMm, 0);
  assert.equal(missingPart.osmoticThirstMm, 0);
  assert.equal(missingPart.volumeThirstMarked, false);
});

test('interoception oral relief tracks S minus T, activates only above mark with R positive, and keeps legacy relief math', () => {
  const fresh = interoRound({
    snapshotSeconds: 60,
    thirst: { thirst: 100, osmoticComponentMm: 0, volumeComponentMm: 10 },
    stomach: { deliveredWaterMl: 20, lastIntakeAt: 60 },
  });
  assertClose(fresh.oralThirstReliefFraction, 0.353553390593, 'fresh 20 mL R');
  assertClose(fresh.thirst, 64.6446609407, 'fresh 20 mL T');
  assertClose(fresh.oralThirstReliefMm, 35.3553390593, 'fresh 20 mL relief');
  assertClose(fresh.thirst + fresh.oralThirstReliefMm, 100, 'relief plus T recovers S');
  assertClose(fresh.volumeThirstMm, fresh.thirst, 'V-only share keeps T in volume bucket');
  assert.equal(fresh.osmoticThirstMm, 0);
  assert.equal(fresh.volumeThirstMarked, true);
  assert.equal(fresh.oralThirstReliefActive, true);

  const stale = interoRound({
    snapshotSeconds: 120,
    stomach: { deliveredWaterMl: 20, lastIntakeAt: 60 },
    interoception: { oralThirstReliefFraction: 0.5 },
    thirst: { thirst: 80, osmoticComponentMm: 80, volumeComponentMm: 0 },
  });
  assertClose(stale.oralThirstReliefFraction, 0.353553390593, 'stale 20 mL R');
  assertClose(stale.thirst, 51.7157287525, 'stale 20 mL T');
  assertClose(stale.oralThirstReliefMm, 28.2842712475, 'stale 20 mL relief');
  assert.equal(stale.volumeThirstMm, 0);
  assert.equal(stale.osmoticThirstMm, stale.thirst);
  assert.equal(stale.volumeThirstMarked, false);
  assert.equal(stale.oralThirstReliefActive, true);

  const lowRelief = interoRound({
    dt: 120,
    interoception: { oralThirstReliefFraction: 0.2 },
    thirst: { thirst: 20 },
  });
  assertClose(lowRelief.oralThirstReliefFraction, 0.1, '2 min half-time leaves R 0.1');
  assertClose(lowRelief.oralThirstReliefMm, 2, 'relief below mark');
  assert.equal(lowRelief.oralThirstReliefActive, false);

  const boundary = interoRound({
    dt: 120,
    interoception: { oralThirstReliefFraction: 0.5 },
    thirst: { thirst: 20 },
  });
  assertClose(boundary.oralThirstReliefMm, 5, 'relief exactly at 5 mm mark');
  assert.equal(boundary.oralThirstReliefActive, true);

  const noRelief = interoRound({ thirst: { thirst: 20 } });
  assert.equal(noRelief.oralThirstReliefMm, 0);
  assert.equal(noRelief.oralThirstReliefActive, false);

  // Existing slice values stay bitwise close when no projection stamp decays the round start.
  const slices = [];
  slices.push(interoRound({
    snapshotSeconds: 60,
    stomach: { deliveredWaterMl: 10, lastIntakeAt: 60 },
    thirst: { thirst: 100 },
  }));
  slices.push(interoRound({
    snapshotSeconds: 120,
    stomach: { deliveredWaterMl: 10, lastIntakeAt: 120 },
    interoception: { oralThirstReliefFraction: slices[0].oralThirstReliefFraction },
    thirst: { thirst: 100 },
  }));
  assertClose(slices[0].oralThirstReliefFraction, 0.2071067812, 'first 10 mL slice R');
  assertClose(slices[1].oralThirstReliefFraction, 0.3106601718, 'second 10 mL slice R');
  // A committed projection timestamp decays saved relief across the gap.
  const gapped = interoRound({
    snapshotSeconds: 180,
    interoception: { oralThirstReliefFraction: 0.5, thirstProjectionAtSimulatedSeconds: 60 },
    thirst: { thirst: 100 },
  });
  assertClose(gapped.oralThirstReliefFraction, 0.1767766953, 'gap decay before dt half-time');
});

test('discomfort depends only on subjective T, not component split or relief flags', () => {
  const volumeDominant = interoRound({
    thirst: { thirst: 85, osmoticComponentMm: 0, volumeComponentMm: 100 },
  });
  const osmoticDominant = interoRound({
    thirst: { thirst: 85, osmoticComponentMm: 100, volumeComponentMm: 0 },
  });
  const relieved = interoRound({
    dt: 120,
    interoception: { oralThirstReliefFraction: 0.8 },
    thirst: { thirst: 100, osmoticComponentMm: 0, volumeComponentMm: 100 },
  });
  assert.equal(volumeDominant.thirst, 85);
  assert.equal(volumeDominant.discomfort, 50);
  assert.equal(osmoticDominant.discomfort, 50);
  assert.equal(relieved.thirst, 60);
  assert.equal(relieved.oralThirstReliefActive, true);
  assert.equal(relieved.discomfort, 0);
  assert.equal(relieved.volumeThirstMarked, true);
});

test('volumethirst parameters default to design placeholders, backfill missing frozen entries and accept null overrides', async (t) => {
  t.after(() => setWorkerParameterConfig());
  assert.equal(parameterFile.parameters.length, 70);
  const expected = [
    ['interoception.thirst.volumeMarkedMm', 5, 'mm', [0, 100]],
    ['interoception.thirst.volumeShareThreshold', 0.5, '1', [0, 1]],
    ['interoception.thirst.oralReliefMarkedMm', 5, 'mm', [0, 100]],
  ];
  for (const [id, value, unit, range] of expected) {
    const entry = parameterFile.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} must be declared`);
    assert.equal(entry.value, value);
    assert.equal(entry.unit, unit);
    assert.deepEqual(entry.range, range);
    assert.equal(entry.status, 'design');
    assert.equal(entry.source, null);
    assert.equal(loadParameters(parametersUrl)[id], value);
  }
  const defaults = loadInteroceptionParams();
  assert.equal(defaults.volumeMarkedMm, 5);
  assert.equal(defaults.volumeShareThreshold, 0.5);
  assert.equal(defaults.oralReliefMarkedMm, 5);

  setWorkerParameterConfig({
    parameters: Object.fromEntries(NEW_PARAMETER_IDS.map((id) => [id, null])),
  });
  const nullModule = await import('../organs/human-organs/brain/interoception.ts?vt-null-params');
  assert.equal(loadInteroceptionParams().volumeMarkedMm, 5);
  assert.equal(loadInteroceptionParams().volumeShareThreshold, 0.5);
  assert.equal(loadInteroceptionParams().oralReliefMarkedMm, 5);
  const atMark = interoRound({
    thirst: { thirst: 5, osmoticComponentMm: 0, volumeComponentMm: 10 },
  }, nullModule.heartbeat);
  assertClose(atMark.volumeThirstMm, 5, 'share falls back to 1');
  assert.equal(atMark.volumeThirstMarked, true);
  const belowMark = interoRound({
    thirst: { thirst: 4.9, osmoticComponentMm: 0, volumeComponentMm: 10 },
  }, nullModule.heartbeat);
  assert.equal(belowMark.volumeThirstMarked, false);

  const oldValues = Object.fromEntries(
    parameterFile.parameters
      .filter((parameter) => !NEW_PARAMETER_IDS.includes(parameter.id))
      .map((parameter) => [parameter.id, parameter.value]),
  );
  for (const id of NEW_PARAMETER_IDS) assert.equal(Object.hasOwn(oldValues, id), false);
  setWorkerParameterConfig({
    parameterFiles: {
      [interoParametersReference]: oldValues,
      [thermalParametersReference]: thermalValues,
    },
  });
  const legacyModule = await import('../organs/human-organs/brain/interoception.ts?vt-legacy-params');
  const legacyParams = loadInteroceptionParams();
  assert.equal(legacyParams.volumeMarkedMm, 5);
  assert.equal(legacyParams.volumeShareThreshold, 0.5);
  assert.equal(legacyParams.oralReliefMarkedMm, 5);
  const legacyRound = interoRound({
    thirst: { thirst: 80, osmoticComponentMm: 10, volumeComponentMm: 10 },
  }, legacyModule.heartbeat);
  assertClose(legacyRound.volumeThirstMm, 40, 'legacy frozen params still split at default share');
  assert.equal(legacyRound.volumeThirstMarked, true);
});

test('volumethirst parameters reject explicit and restored invalid values with full parameter ids', async (t) => {
  t.after(() => setWorkerParameterConfig());
  const highRange = [
    ['interoception.thirst.volumeMarkedMm', -0.01, '100'],
    ['interoception.thirst.volumeMarkedMm', 100.01, '100'],
    ['interoception.thirst.volumeShareThreshold', -0.01, '1'],
    ['interoception.thirst.volumeShareThreshold', 1.01, '1'],
    ['interoception.thirst.oralReliefMarkedMm', -1, '100'],
    ['interoception.thirst.oralReliefMarkedMm', 101, '100'],
  ];
  let index = 0;
  for (const [id, bad, max] of highRange) {
    setWorkerParameterConfig({ parameters: { [id]: bad } });
    const escaped = id.replace(/\./g, '\\.');
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?vt-invalid-range-${index++}`),
      new RegExp(`Parameter ${escaped} must be a finite number in \\[0, ${max}\\]`),
      `${id}=${bad}`,
    );
  }

  for (const [id, bad] of [
    ['interoception.thirst.volumeMarkedMm', Number.NaN],
    ['interoception.thirst.volumeMarkedMm', Number.POSITIVE_INFINITY],
    ['interoception.thirst.volumeShareThreshold', '0.5'],
    ['interoception.thirst.oralReliefMarkedMm', Number.NEGATIVE_INFINITY],
  ]) {
    const escaped = id.replace(/\./g, '\\.');
    assert.throws(
      () => setWorkerParameterConfig({ parameters: { [id]: bad } }),
      new RegExp(`Parameter override ${escaped} must be null or a finite number`),
      `${id}=${String(bad)}`,
    );
  }

  setWorkerParameterConfig({});
  const allValues = Object.fromEntries(
    parameterFile.parameters.map((parameter) => [parameter.id, parameter.value]),
  );
  setWorkerParameterConfig({
    parameterFiles: {
      [interoParametersReference]: {
        ...allValues,
        'interoception.thirst.volumeShareThreshold': 1.01,
      },
    },
  });
  await assert.rejects(
    import('../organs/human-organs/brain/interoception.ts?vt-restored-range'),
    /Parameter interoception\.thirst\.volumeShareThreshold must be a finite number in \[0, 1\]/,
  );
  setWorkerParameterConfig({
    parameterFiles: {
      [interoParametersReference]: {
        ...allValues,
        'interoception.thirst.volumeMarkedMm': '5',
      },
    },
  });
  await assert.rejects(
    import('../organs/human-organs/brain/interoception.ts?vt-restored-type'),
    /Parameter interoception\.thirst\.volumeMarkedMm must be a finite number in \[0, 100\]/,
  );
});

test('readFlag and hasCurrentThirstProjection keep strict boolean and freshness contracts', () => {
  assert.equal(readFlag(null, 'flag'), undefined);
  assert.equal(readFlag({}, 'flag'), undefined);
  assert.equal(readFlag({ flag: true }, 'flag'), true);
  assert.equal(readFlag({ flag: false }, 'flag'), false);
  for (const value of [1, 0, 'true', null, undefined, {}, []]) {
    assert.equal(readFlag({ flag: value }, 'flag'), undefined);
  }
  assert.equal(readFlag(Object.create({ flag: true }), 'flag'), undefined);

  const snapshot = { simulatedSeconds: 60 };
  for (const [intero, expected] of [
    [{ thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: 0 }, true],
    [{ thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: 1 }, true],
    [{ thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: 0.5 }, true],
    [{ thirstProjectionAtSimulatedSeconds: 120, oralThirstReliefFraction: 0.5 }, false],
    [{ thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: 1.1 }, false],
    [{ thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: -0.1 }, false],
    [{ thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: null }, false],
    [{ thirstProjectionAtSimulatedSeconds: 60 }, false],
    [{ oralThirstReliefFraction: 0.5 }, false],
    [{ thirstProjectionAtSimulatedSeconds: '60', oralThirstReliefFraction: 0.5 }, false],
  ]) {
    assert.equal(hasCurrentThirstProjection(snapshot, intero), expected, JSON.stringify(intero));
  }
  assert.equal(hasCurrentThirstProjection(undefined, { thirstProjectionAtSimulatedSeconds: 60, oralThirstReliefFraction: 0 }), false);
});

test('body_state uses capacity wording only for a fresh projection with a strict volume mark', () => {
  const cases = [
    [70, 'strong', 3],
    [45, 'marked', 2],
    [20, 'mild', 1],
  ];
  for (const [mm, level, band] of cases) {
    const fresh = thirstSnapshot({
      intero: { thirst: mm, volumeThirstMarked: true },
      hypothalamusThirst: { thirst: mm },
    });
    const capacity = evaluateAllAreas(fresh, { ...NO_NSFW, focus: 'thirst' })
      .feelings.filter((item) => item.area === 'thirst');
    assert.deepEqual(capacity, [{
      area: 'thirst',
      level,
      feeling: CAPACITY_BAND_TEXTS[band],
    }], `capacity band ${band}`);
    noDigits(capacity, `capacity band ${band}`);
    const summary = buildBodyFeelingsSummary(fresh, { focus: 'thirst' });
    assert.deepEqual(summary.feelings, [{ area: 'thirst', level, feeling: CAPACITY_BAND_TEXTS[band] }]);
    assert.equal(summary.summary, CAPACITY_BAND_TEXTS[band]);
    noDigits(summary, `capacity summary band ${band}`);
    for (const alias of ['hydration', 'water', 'hypothalamusThirst']) {
      const aliasSummary = buildBodyFeelingsSummary(fresh, { focus: alias });
      assert.deepEqual(
        aliasSummary.feelings,
        [{ area: 'thirst', level, feeling: CAPACITY_BAND_TEXTS[band] }],
        `capacity alias ${alias} band ${band}`,
      );
      assert.equal(aliasSummary.summary, CAPACITY_BAND_TEXTS[band], `capacity alias summary ${alias} band ${band}`);
    }

    for (const [label, options] of [
      ['evaluateAllAreas default', NO_NSFW],
      ['evaluateAllAreas focus all', { ...NO_NSFW, focus: 'all' }],
      ['evaluateAllAreas non-thirst focus', { ...NO_NSFW, focus: 'hunger' }],
    ]) {
      assert.deepEqual(
        evaluateAllAreas(fresh, options).feelings.filter((item) => item.area === 'thirst'),
        [{ area: 'thirst', level, feeling: OLD_BAND_TEXTS[band] }],
        `${label} keeps old wording band ${band}`,
      );
    }
    const globalSummary = buildBodyFeelingsSummary(fresh, { focus: 'all' });
    assert.deepEqual(
      globalSummary.feelings.filter((item) => item.area === 'thirst'),
      [{ area: 'thirst', level, feeling: OLD_BAND_TEXTS[band] }],
      `focus all keeps old wording band ${band}`,
    );
    assert.equal(globalSummary.summary.includes(OLD_BAND_TEXTS[band]), true, `focus all summary old band ${band}`);
    assert.equal(
      JSON.stringify(globalSummary).includes(CAPACITY_BAND_TEXTS[band]),
      false,
      `focus all omits capacity band ${band}`,
    );
    const interoAllSummary = buildBodyFeelingsSummary(fresh, { focus: 'interoception' });
    assert.deepEqual(
      interoAllSummary.feelings.filter((item) => item.area === 'thirst'),
      [{ area: 'thirst', level, feeling: OLD_BAND_TEXTS[band] }],
      `interoception alias resolves to all band ${band}`,
    );
    assert.equal(
      JSON.stringify(interoAllSummary).includes(CAPACITY_BAND_TEXTS[band]),
      false,
      `interoception alias omits capacity band ${band}`,
    );
    const context = formatBodyFeelingsContext(fresh);
    assert.equal(context.includes(OLD_BAND_TEXTS[band]), true, `global context old wording band ${band}`);
    assert.equal(context.includes(CAPACITY_BAND_TEXTS[band]), false, `global context omits capacity band ${band}`);
    for (const focus of ['hunger', 'temperature']) {
      const other = buildBodyFeelingsSummary(fresh, { focus });
      assert.equal(
        JSON.stringify(other).includes(CAPACITY_BAND_TEXTS[band]),
        false,
        `non-thirst focus ${focus} omits capacity band ${band}`,
      );
    }

    for (const intero of [
      { thirst: mm },
      { thirst: mm, volumeThirstMarked: false },
      { thirst: mm, volumeThirstMarked: 1 },
      { thirst: mm, volumeThirstMarked: 'true' },
      { thirst: mm, volumeThirstMarked: null },
    ]) {
      const old = thirstSnapshot({ intero, hypothalamusThirst: { thirst: mm } });
      assert.deepEqual(
        evaluateAllAreas(old, NO_NSFW).feelings.filter((item) => item.area === 'thirst'),
        [{ area: 'thirst', level, feeling: OLD_BAND_TEXTS[band] }],
        `legacy wording band ${band} ${JSON.stringify(intero)}`,
      );
      assert.deepEqual(
        evaluateAllAreas(old, { ...NO_NSFW, focus: 'thirst' }).feelings.filter((item) => item.area === 'thirst'),
        [{ area: 'thirst', level, feeling: OLD_BAND_TEXTS[band] }],
        `legacy wording under thirst focus band ${band} ${JSON.stringify(intero)}`,
      );
    }
  }

  const stale = thirstSnapshot({
    simulatedSeconds: 120,
    projectedAt: 60,
    intero: { thirst: 70, volumeThirstMarked: true },
    hypothalamusThirst: { thirst: 20 },
  });
  assert.deepEqual(
    evaluateAllAreas(stale, NO_NSFW).feelings.filter((item) => item.area === 'thirst'),
    [{ area: 'thirst', level: 'mild', feeling: OLD_BAND_TEXTS[1] }],
    'a stale projection falls back to slow thirst and old wording',
  );
  assert.deepEqual(
    evaluateAllAreas(stale, { ...NO_NSFW, focus: 'thirst' }).feelings.filter((item) => item.area === 'thirst'),
    [{ area: 'thirst', level: 'mild', feeling: OLD_BAND_TEXTS[1] }],
    'a stale projection under focus thirst also keeps old wording',
  );

  const legacyArchive = {
    simulatedSeconds: 60,
    parts: {
      interoception: {
        thirst: 70,
        oralThirstReliefFraction: 0,
        thirstProjectionAtSimulatedSeconds: 60,
      },
      hypothalamusThirst: { thirst: 70 },
    },
  };
  assert.deepEqual(
    evaluateAllAreas(legacyArchive, NO_NSFW).feelings.filter((item) => item.area === 'thirst'),
    [{ area: 'thirst', level: 'strong', feeling: OLD_BAND_TEXTS[3] }],
  );
  assert.deepEqual(
    evaluateAllAreas(legacyArchive, { ...NO_NSFW, focus: 'thirst' }).feelings.filter((item) => item.area === 'thirst'),
    [{ area: 'thirst', level: 'strong', feeling: OLD_BAND_TEXTS[3] }],
  );
});

test('body_state quick-relief wording is strictly focus-thirst steady text', () => {
  const activeIntero = {
    thirst: 5,
    oralThirstReliefFraction: 0.7,
    thirstProjectionAtSimulatedSeconds: 60,
    oralThirstReliefActive: true,
    volumeThirstMarked: false,
    volumeThirstMm: 0,
    osmoticThirstMm: 5,
    oralThirstReliefMm: 30,
  };
  const snapshot = {
    simulatedSeconds: 60,
    parts: { interoception: activeIntero, hypothalamusThirst: { thirst: 80 } },
  };
  const focused = buildBodyFeelingsSummary(snapshot, { focus: 'thirst' });
  assert.deepEqual(focused.feelings, [{ area: 'thirst', level: 'steady', feeling: QUICK_RELIEF_TEXT }]);
  assert.equal(focused.summary, QUICK_RELIEF_TEXT);
  noDigits(focused, 'quick relief focus thirst');
  assert.equal(
    buildBodyFeelingsSummary(snapshot, { focus: 'hydration' }).feelings[0].feeling,
    QUICK_RELIEF_TEXT,
    'thirst alias uses the quick-relief steady text',
  );
  const all = buildBodyFeelingsSummary(snapshot, { focus: 'all' });
  assert.equal(JSON.stringify(all).includes(QUICK_RELIEF_TEXT), false, 'all focus never shows quick relief');
  assert.equal(
    formatBodyFeelingsContext(snapshot).includes(QUICK_RELIEF_TEXT),
    false,
    'global background context never shows quick relief',
  );
  assert.equal(evaluateAllAreas(snapshot, NO_NSFW).feelings.length, 0, 'T below mild band adds no thirst feeling');

  for (const [label, variant, overrideSnapshot] of [
    ['missing flag', { ...activeIntero, oralThirstReliefActive: undefined }, undefined],
    ['false flag', { ...activeIntero, oralThirstReliefActive: false }, undefined],
    ['numeric flag', { ...activeIntero, oralThirstReliefActive: 1 }, undefined],
    ['string flag', { ...activeIntero, oralThirstReliefActive: 'true' }, undefined],
    ['stale projection stamp', { ...activeIntero, thirstProjectionAtSimulatedSeconds: 0 }, undefined],
    ['stale snapshot second', activeIntero, { simulatedSeconds: 120 }],
    ['missing relief fraction', { ...activeIntero, oralThirstReliefFraction: null }, undefined],
  ]) {
    const variantSnapshot = {
      simulatedSeconds: overrideSnapshot?.simulatedSeconds ?? snapshot.simulatedSeconds,
      parts: {
        ...snapshot.parts,
        interoception: variant,
        hypothalamusThirst: { thirst: 5 },
      },
    };
    const result = buildBodyFeelingsSummary(variantSnapshot, { focus: 'thirst' });
    assert.deepEqual(result.feelings, [{ area: 'thirst', level: 'steady', feeling: STEADY_THIRST_TEXT }], label);
  }

  const withBandIntero = { ...activeIntero, thirst: 20 };
  const withBand = buildBodyFeelingsSummary(
    { simulatedSeconds: 60, parts: { interoception: withBandIntero, hypothalamusThirst: { thirst: 80 } } },
    { focus: 'thirst' },
  );
  assert.deepEqual(withBand.feelings, [{ area: 'thirst', level: 'mild', feeling: OLD_BAND_TEXTS[1] }]);
  assert.equal(JSON.stringify(withBand).includes(QUICK_RELIEF_TEXT), false, 'band text wins over steady relief');

  assert.equal(steadyMessageForArea('thirst', NO_NSFW), STEADY_THIRST_TEXT);
  assert.equal(
    steadyMessageForArea('thirst', { ...NO_NSFW, oralThirstReliefActive: true }),
    QUICK_RELIEF_TEXT,
  );
  assert.equal(
    steadyMessageForArea('hunger', { ...NO_NSFW, oralThirstReliefActive: true }),
    '胃里舒坦安稳，不饿也不撑。',
  );
});

test('brainNotify uses capacity clauses only for strict volume-marked thirst and keeps thresholds, priority and resets', () => {
  const volumeText2 = '身体感受：身上隐隐发紧，喉咙发干，觉得有些缺水。';
  const volumeText3 = '身体感受：身上发紧发沉，嘴里和喉咙干得厉害，很想喝水。';
  const oldText2 = '身体感受：喉咙微微发干，有些口渴。';
  const oldText3 = '身体感受：嘴里和喉咙干得发紧，口渴得厉害。';

  for (const [millimeters, marked, mode, text] of [
    [65, true, 'context', volumeText2],
    [85, true, 'wake', volumeText3],
    [64.999, true, null, null],
    [84.999, true, 'context', volumeText2],
  ]) {
    const { notifications } = notifyRound({
      interoception: { hunger: 0, fullness: 0, thirst: millimeters, volumeThirstMarked: marked },
      actions: [{ sessionId: `vt-${millimeters}` }],
      simulatedSeconds: 60,
    });
    if (mode === null) {
      assert.deepEqual(notifications, [], `below marked threshold ${millimeters}`);
    } else {
      assert.deepEqual(notifications, [{ mode, sessionId: `vt-${millimeters}`, text }], `${millimeters} ${mode}`);
      noDigits(notifications.map((notification) => notification.text), `volume notify ${millimeters}`);
    }
  }

  for (const marked of [undefined, false, 1, 0, 'true', null]) {
    for (const [millimeters, mode, text] of [
      [65, 'context', oldText2],
      [85, 'wake', oldText3],
    ]) {
      const session = `vt-old-${millimeters}-${String(marked)}`;
      const { notifications } = notifyRound({
        interoception: { hunger: 0, fullness: 0, thirst: millimeters, volumeThirstMarked: marked },
        actions: [{ sessionId: session }],
        simulatedSeconds: 60,
      });
      assert.deepEqual(notifications, [{ mode, sessionId: session, text }], `${millimeters} marked=${String(marked)}`);
    }
  }

  assert.equal(SIGNAL_PRIORITY.thirst, 8);
  assert.deepEqual(CORE_CLAUSES.thirst, {
    2: '喉咙微微发干，有些口渴',
    3: '嘴里和喉咙干得发紧，口渴得厉害',
  });
  assert.deepEqual(THIRST_VOLUME_CLAUSES, {
    2: '身上隐隐发紧，喉咙发干，觉得有些缺水',
    3: '身上发紧发沉，嘴里和喉咙干得厉害，很想喝水',
  });
  assert.equal(RESOLVED_EPISODE_LABELS.thirst, '一阵口渴发干');
  noDigits(THIRST_VOLUME_CLAUSES, 'volume clauses');
  noDigits(CORE_CLAUSES.thirst, 'legacy clauses');

  const notifyFile = JSON.parse(readFileSync(notifyParametersUrl, 'utf8'));
  assert.equal(notifyFile.parameters.length, 19);
  assert.ok(notifyFile.parameters.every((parameter) => parameter.status === 'policy'));

  const observed = (reading) => observeCoreSignals(
    { read: (partId) => (partId === 'interoception' ? reading : undefined) },
    false,
  ).thirst;
  assert.equal(observed({ thirst: 70, volumeThirstMarked: true }).volumeQualified, true);
  for (const marked of [false, 1, 0, 'true', null, undefined]) {
    const result = observed({ thirst: 70, volumeThirstMarked: marked });
    assert.equal(result.volumeQualified, false, `strict flag ${String(marked)}`);
    assert.equal(typeof result.volumeQualified, 'boolean');
  }
  assert.equal(observed(undefined).volumeQualified, false);

  const afterDrink = notifyRound({
    state: {
      lastSessionId: 'vt-drink-reset',
      sessions: {
        'vt-drink-reset': notifySession({
          lastSentAt: 60,
          backoffStep: 3,
          lastUrgentSentAt: 60,
          urgentBackoffStep: 2,
          levels: levels({ thirst: 3 }),
        }),
      },
    },
    interoception: { hunger: 0, fullness: 0, thirst: 70, volumeThirstMarked: true },
    actions: [{ type: 'drink', sessionId: 'vt-drink-reset' }],
    simulatedSeconds: 120,
  });
  assert.equal(afterDrink.written.sessions['vt-drink-reset'].backoffStep, 0);
  assert.equal(afterDrink.written.sessions['vt-drink-reset'].urgentBackoffStep, 0);
  assert.equal(afterDrink.written.sessions['vt-drink-reset'].lastSentAt, null);
  assert.equal(afterDrink.written.sessions['vt-drink-reset'].lastUrgentSentAt, null);
});

test('volumethirst scenarios validate strictly and replay capacity and relief directions', () => {
  const isotonicPath = join(root, 'scenarios/volumethirst-isotonic-loss.json');
  const drinkPath = join(root, 'scenarios/volumethirst-drink-relief-timeline.json');
  for (const [path, id] of [[isotonicPath, 'volumethirst-isotonic-loss'], [drinkPath, 'volumethirst-drink-relief-timeline']]) {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    validateScenarioStrict(raw);
    assert.equal(raw.id, id);
  }

  const replay = (scenario) => JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', `scenarios/${scenario}.json`],
    { cwd: root, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
  ));
  const byMinute = (observations) => new Map(observations.map((entry) => [entry.simMin, entry]));

  const isotonic = byMinute(replay('volumethirst-isotonic-loss').observations);
  const iso0 = isotonic.get(0);
  assert.equal(iso0['interoception.volumeThirstMarked'], false);
  assert.equal(iso0['hypothalamusThirst.thirst'], 0);
  const iso1 = isotonic.get(1);
  assertClose(iso1['hypothalamusThirst.thirst'], 36, 'isotonic replay thirst at 1 min', 1e-6);
  assertClose(iso1['hypothalamusThirst.volumeComponentMm'], 36, 'isotonic replay volume component', 1e-6);
  assert.equal(iso1['hypothalamusThirst.osmoticComponentMm'], 0);
  assert.equal(iso1['interoception.thirst'], 0, 'interoception reads the seeded snapshot in round 1');
  const iso10 = isotonic.get(10);
  assert.equal(iso10['interoception.volumeThirstMarked'], true);
  assertClose(iso10['interoception.volumeThirstMm'], iso10['interoception.thirst'], 'capacity share is 1', 1e-9);
  assert.equal(iso10['interoception.osmoticThirstMm'], 0);
  assert.equal(iso10['interoception.oralThirstReliefMm'], 0);
  assert.equal(iso10['interoception.oralThirstReliefActive'], false);

  const drink = byMinute(replay('volumethirst-drink-relief-timeline').observations);
  const drink1 = drink.get(1);
  assertClose(drink1['hypothalamusThirst.thirst'], 85.46222535211263, 'drink replay slow thirst', 1e-9);
  assertClose(drink1['hypothalamusThirst.osmoticComponentMm'], 85.46222535211263, 'drink replay osmotic component', 1e-9);
  assert.equal(drink1['hypothalamusThirst.volumeComponentMm'], 0);
  assert.equal(drink1['interoception.thirst'], 0, 'action round reads the seeded snapshot');
  assert.equal(drink1['stomach.waterVolumeMl'], 300);
  assert.equal(drink1['stomach.deliveredWaterMl'], 300);
  assert.equal(drink1['smallIntestine.waterVolumeMl'], 0);
  const drink2 = drink.get(2);
  assertClose(drink2['interoception.oralThirstReliefFraction'], 0.70708520200011, 'drink replay R', 1e-9);
  assertClose(drink2['interoception.thirst'], 25.033150475635143, 'drink replay T', 1e-9);
  assertClose(drink2['interoception.oralThirstReliefMm'], 60.429074876477486, 'drink replay relief', 1e-9);
  assert.equal(drink2['interoception.oralThirstReliefActive'], true);
  assert.equal(drink2['interoception.volumeThirstMm'], 0);
  assertClose(drink2['interoception.osmoticThirstMm'], 25.033150475635143, 'drink replay osmotic thirst', 1e-9);
  assert.equal(drink2['stomach.deliveredWaterMl'], 0);
  assert.ok(drink2['stomach.waterVolumeMl'] < 300 && drink2['stomach.waterVolumeMl'] > 0);
  assert.ok(drink2['smallIntestine.waterVolumeMl'] > 0);
  const drink10 = drink.get(10);
  assert.equal(drink10['interoception.oralThirstReliefActive'], false);
  assert.ok(drink10['interoception.oralThirstReliefMm'] < 5);
  assert.ok(drink10['interoception.thirst'] > drink2['interoception.thirst']);
  const drink120 = drink.get(120);
  assert.ok(drink120['bodyFluid.waterVolumeMl'] > 28400, 'absorbed drink raises body water');
  assert.ok(drink120['bodyFluid.plasmaOsmolalityMOsmKg'] < 301.056338028169, 'absorption lowers osmolality');
  assert.ok(drink120['hypothalamusThirst.thirst'] < 85.46222535211263, 'absorption lowers slow drive');
});

test('volumethirst isotonic-loss gateway conserves ledgers, shows capacity wording, and never acts or wakes', async (t) => {
  const { gateway, tools } = await startBody(t, {
    parts: { bodyFluid: bodyFluidState(24000, 1100, 2400) },
  });
  const initial = gateway.getState().parts;
  assert.deepEqual(initial.hypothalamusThirst, {
    thirst: 0,
    osmoticComponentMm: 0,
    volumeComponentMm: 0,
  });
  assert.equal(initial.interoception.thirst, 0);
  assert.equal(initial.interoception.volumeThirstMarked, false);
  assert.equal(initial.interoception.oralThirstReliefActive, false);

  const water = emptyWaterAccumulator();
  let sodium = 1100;
  let potassium = 2400;
  for (let round = 1; round <= 10; round++) {
    await gateway.tick();
    const parts = gateway.getState().parts;
    accumulateWater(water, parts);
    const losses = electrolyteLosses(parts);
    sodium = sodium - losses.sodium + parts.bodyFluid.sodiumIntakeMmol;
    potassium = potassium - losses.potassium + parts.bodyFluid.potassiumIntakeMmol;
    assertClose(parts.bodyFluid.sodiumPoolMmol, sodium, `sodium ledger round ${round}`, 1e-6);
    assertClose(parts.bodyFluid.potassiumPoolMmol, potassium, `potassium ledger round ${round}`, 1e-6);
    assertClose(waterLedgerMl(parts, 24000, water), 0, `water ledger round ${round}`, 1e-6);
    assert.equal(parts.stomach.waterVolumeMl, 0, `no automatic drinking round ${round}`);
    assert.equal(parts.stomach.lastIntakeAt, null);
    if (round === 1) assert.equal(parts.interoception.volumeThirstMarked, false, 'first tick still reads seeded zero');
    assert.deepEqual(gateway.getNotifications(), []);
    if (round === 1) {
      assertClose(parts.hypothalamusThirst.thirst, 36, 'first-round slow thirst', 1e-9);
      assert.equal(parts.hypothalamusThirst.osmoticComponentMm, 0);
      assertClose(parts.hypothalamusThirst.volumeComponentMm, 36, 'first-round volume component', 1e-9);
      assert.equal(parts.interoception.thirst, 0, 'interoception lags one round');
      assert.ok(parts.hypothalamusAdh.relativeConcentration > 1);
    }
    if (round === 2) {
      assertClose(parts.interoception.thirst, 36, 'second-round subjective T from previous slow snapshot', 1e-9);
      assertClose(parts.interoception.volumeThirstMm, 36, 'volume-only share keeps all T in volume bucket', 1e-9);
      assert.equal(parts.interoception.osmoticThirstMm, 0);
      assert.equal(parts.interoception.volumeThirstMarked, true);
      assert.equal(parts.interoception.oralThirstReliefMm, 0);
      assert.equal(parts.interoception.oralThirstReliefActive, false);
      assert.ok(parts.hypothalamusAdh.relativeConcentration > 1);
      assert.ok(parts.kidney.reninRelative > 1);
      assert.ok(parts.kidney.urineOsmolalityRequestMOsmKg > 0);
      const state = await tools.body_state.execute({ focus: 'thirst' }, fakeExec());
      assert.equal(hasThirstFeeling(state, 'mild', CAPACITY_BAND_TEXTS[1]), true, JSON.stringify(state));
      assert.equal(JSON.stringify(state).includes(OLD_BAND_TEXTS[1]), false);
      assert.equal(state.summary.includes(CAPACITY_BAND_TEXTS[1]), true);
      noDigits(state, 'isotonic body_state');
      assert.deepEqual(gateway.getNotifications(), []);
    }
    if (round >= 2) {
      assert.equal(parts.interoception.volumeThirstMarked, true);
      assertClose(
        parts.interoception.volumeThirstMm + parts.interoception.osmoticThirstMm,
        parts.interoception.thirst,
        `component sum round ${round}`,
      );
    }
  }
});

test('volumethirst drink timeline shortens T before absorption, leaves slow drives alone, and conserves ledgers', async (t) => {
  const control = await startBody(t, { parts: { bodyFluid: bodyFluidState(28400, 1400, 3000) } });
  const { gateway, tools } = await startBody(t, { parts: { bodyFluid: bodyFluidState(28400, 1400, 3000) } });
  const initialSlow = 5.4 * (301.056338028169 - 285.23);

  for (let round = 1; round <= 2; round++) await control.gateway.tick();
  const controlParts = control.gateway.getState().parts;

  const queued = gateway.submitAction({
    id: 'vt-drink',
    type: 'drink',
    volumeMl: 300,
    durationMin: 0,
    sessionId: SESSION_ID,
  });
  assert.equal(queued.statusCode, 202);

  const water = emptyWaterAccumulator();
  let sodium = 1400;
  let potassium = 3000;
  const rounds = [];
  let stateAtRound2;
  for (let round = 1; round <= 30; round++) {
    await gateway.tick();
    const parts = gateway.getState().parts;
    rounds.push(parts);
    accumulateWater(water, parts);
    const losses = electrolyteLosses(parts);
    sodium = sodium - losses.sodium + parts.bodyFluid.sodiumIntakeMmol;
    potassium = potassium - losses.potassium + parts.bodyFluid.potassiumIntakeMmol;
    assertClose(parts.bodyFluid.sodiumPoolMmol, sodium, `sodium ledger round ${round}`, 1e-6);
    assertClose(parts.bodyFluid.potassiumPoolMmol, potassium, `potassium ledger round ${round}`, 1e-6);
    assertClose(parts.bodyFluid.potassiumIntakeMmol, POTASSIUM_INTAKE_PER_ROUND, `potassium intake round ${round}`, 1e-12);
    assertClose(waterLedgerMl(parts, 28400, water), 300, `water ledger round ${round}`, 1e-6);
    assert.equal(parts.hypothalamusThirst.volumeComponentMm, 0, `volume component stays 0 round ${round}`);
    assert.equal(parts.interoception.volumeThirstMm, 0);
    assert.equal(parts.interoception.volumeThirstMarked, false);
    assertClose(parts.interoception.osmoticThirstMm, parts.interoception.thirst, `osmotic thirst is T round ${round}`);
    if (round >= 2) {
      const previousSlow = rounds[round - 2].hypothalamusThirst.thirst;
      assertClose(
        parts.interoception.thirst + parts.interoception.oralThirstReliefMm,
        previousSlow,
        `relief plus T recovers slow S round ${round}`,
        1e-9,
      );
    }
    if (round === 2) {
      stateAtRound2 = await tools.body_state.execute({ focus: 'thirst' }, fakeExec());
    }
  }

  const first = rounds[0];
  assert.equal(gateway.getReceipt('vt-drink').status, 'applied');
  assertClose(first.hypothalamusThirst.thirst, 85.46222535211263, 'slow thirst at action round', 1e-9);
  assertClose(first.hypothalamusThirst.osmoticComponentMm, 85.46222535211263, 'osmotic component at action round', 1e-9);
  assert.equal(first.hypothalamusThirst.volumeComponentMm, 0);
  assert.equal(first.interoception.thirst, 0, 'action round has no quick-relief shortcut');
  assert.equal(first.interoception.oralThirstReliefActive, false);
  assert.equal(first.stomach.waterVolumeMl, 300);
  assert.equal(first.stomach.deliveredWaterMl, 300);
  assert.equal(first.smallIntestine.waterVolumeMl, 0);
  const intakeAt = first.stomach.lastIntakeAt;
  assert.notEqual(intakeAt, null);

  const second = rounds[1];
  assertClose(second.interoception.oralThirstReliefFraction, 0.70708520200011, 'relief R at next round', 1e-9);
  assertClose(second.interoception.thirst, 25.033150475635143, 'relieved T', 1e-9);
  assertClose(second.interoception.oralThirstReliefMm, 60.429074876477486, 'relief mm', 1e-9);
  assert.equal(second.interoception.oralThirstReliefActive, true);
  assert.equal(second.stomach.waterVolumeMl < 300 && second.stomach.waterVolumeMl > 0, true);
  assert.ok(second.smallIntestine.waterVolumeMl > 0);
  assert.deepEqual(second.hypothalamusThirst, controlParts.hypothalamusThirst, 'R does not rewrite hypothalamusThirst');
  assert.deepEqual(second.hypothalamusAdh, controlParts.hypothalamusAdh, 'R does not rewrite ADH');
  assert.deepEqual(second.bodyFluid, controlParts.bodyFluid, 'R does not rewrite bodyFluid');
  assert.deepEqual(second.kidney, controlParts.kidney, 'R does not rewrite kidney');

  const state = stateAtRound2;
  assert.equal(hasThirstFeeling(state, 'mild', OLD_BAND_TEXTS[1]), true, JSON.stringify(state));
  assert.equal(hasThirstFeeling(state, 'mild', CAPACITY_BAND_TEXTS[1]), false, 'non-volume mark keeps old band text');
  assert.equal(JSON.stringify(state).includes(QUICK_RELIEF_TEXT), false, 'a band feeling replaces steady text');
  noDigits(state, 'drink-relief body_state band');

  assert.equal(rounds[7].interoception.oralThirstReliefActive, true, 'relief still active at round 8');
  assert.ok(rounds[7].interoception.oralThirstReliefMm >= 5);
  assert.equal(rounds[8].interoception.oralThirstReliefActive, true, 'relief still active at round 9');
  assert.equal(rounds[9].interoception.oralThirstReliefActive, false, 'relief falls below mark at round 10');
  assert.ok(rounds[9].interoception.oralThirstReliefMm < 5);
  assert.equal(rounds[9].interoception.thirst > second.interoception.thirst, true, 'T rebounds as R decays');
  assert.ok(rounds[4].bodyFluid.waterVolumeMl > 28400, 'absorbed water raises body water');
  assert.ok(rounds[9].bodyFluid.plasmaOsmolalityMOsmKg < 301.056338028169, 'absorption lowers osmolality');
  assert.ok(rounds[9].hypothalamusThirst.thirst < initialSlow, 'absorption lowers slow drive');
  assert.ok(
    Math.max(...rounds.map((parts) => parts.smallIntestine.waterVolumeMl)) > 0,
    'the drink passes through the small intestine',
  );

  assert.equal(rounds.every((parts) => parts.stomach.lastIntakeAt === intakeAt), true, 'no extra intake');
  assert.equal(rounds.every((parts) => parts.stomach.mealQueue.length === 0), true, 'no queued meals');
  const notifications = gateway.getNotifications();
  assert.equal(notifications.length, 1, 'only the existing single thirst context reminder appears');
  assert.equal(notifications[0].mode, 'context');
  assert.equal(notifications[0].sessionId, SESSION_ID);
  assert.equal(notifications[0].text, '身体感受：喉咙微微发干，有些口渴。');
  noDigits(notifications.map((notification) => notification.text), 'drink-relief notifications');
});

test('legacy saves backfill zero/false thirst fields with old wording and pure-water deficit stays unmarked', async (t) => {
  const legacy = await startBody(t, {
    parts: {
      bodyFluid: bodyFluidState(28400, 1400, 3000),
      hypothalamusThirst: { thirst: 85 },
      interoception: { thirst: 85, oralThirstReliefFraction: 0 },
    },
  });
  const before = legacy.gateway.getState().parts;
  assert.deepEqual(before.hypothalamusThirst, {
    thirst: 85,
    osmoticComponentMm: 0,
    volumeComponentMm: 0,
  });
  assert.equal(before.interoception.volumeThirstMm, 0);
  assert.equal(before.interoception.osmoticThirstMm, 0);
  assert.equal(before.interoception.volumeThirstMarked, false);
  assert.equal(before.interoception.oralThirstReliefMm, 0);
  assert.equal(before.interoception.oralThirstReliefActive, false);

  await legacy.gateway.tick();
  const after = legacy.gateway.getState().parts;
  assert.equal(after.interoception.thirst, 85);
  assert.equal(after.interoception.volumeThirstMm, 0);
  assert.equal(after.interoception.osmoticThirstMm, 85);
  assert.equal(after.interoception.volumeThirstMarked, false);
  assert.equal(after.interoception.oralThirstReliefActive, false);
  const state = await legacy.tools.body_state.execute({ focus: 'thirst' }, fakeExec());
  assert.equal(hasThirstFeeling(state, 'strong', OLD_BAND_TEXTS[3]), true, JSON.stringify(state));
  assert.equal(state.summary.includes(OLD_BAND_TEXTS[3]), true);
  assert.equal(JSON.stringify(state).includes(CAPACITY_BAND_TEXTS[3]), false);
  assert.equal(JSON.stringify(state).includes(QUICK_RELIEF_TEXT), false);
  await legacy.gateway.tick();
  const legacyNotifications = legacy.gateway.getNotifications();
  assert.equal(legacyNotifications.length, 1);
  assert.equal(legacyNotifications[0].mode, 'wake');
  assert.equal(legacyNotifications[0].text, '身体感受：嘴里和喉咙干得发紧，口渴得厉害。');

  const pure = await startBody(t, {
    parts: { bodyFluid: bodyFluidState(27000, 1400, 3000) },
  });
  for (let round = 1; round <= 2; round++) await pure.gateway.tick();
  const pureParts = pure.gateway.getState().parts;
  assertClose(pureParts.hypothalamusThirst.osmoticComponentMm, 169.758, 'pure-water osmotic component', 1e-9);
  assertClose(pureParts.hypothalamusThirst.volumeComponentMm, 6, 'pure-water volume component', 1e-9);
  assert.equal(pureParts.hypothalamusThirst.thirst, 100);
  assert.equal(pureParts.interoception.volumeThirstMarked, false, 'small volume share does not mark pure water');
  assertClose(pureParts.interoception.volumeThirstMm, 100 * 6 / 175.758, 'pure-water volume bucket stays below mark', 1e-9);
  assertClose(pureParts.interoception.osmoticThirstMm, 100 - pureParts.interoception.volumeThirstMm, 'pure-water osmotic bucket', 1e-9);
  assert.equal(pureParts.interoception.oralThirstReliefMm, 0);
  assert.equal(pureParts.interoception.oralThirstReliefActive, false);
  assert.equal(interoFields.volumeThirstMm.unit, 'mm');
  assert.equal(interoInitialState.volumeThirstMarked, false);
  const pureState = await pure.tools.body_state.execute({ focus: 'thirst' }, fakeExec());
  assert.equal(hasThirstFeeling(pureState, 'strong', OLD_BAND_TEXTS[3]), true, JSON.stringify(pureState));
  assert.equal(JSON.stringify(pureState).includes(CAPACITY_BAND_TEXTS[3]), false);
  assert.equal(JSON.stringify(pureState).includes(QUICK_RELIEF_TEXT), false);
  assert.deepEqual(pure.gateway.getNotifications(), []);

  await pure.gateway.tick();
  const pureNotifications = pure.gateway.getNotifications();
  assert.equal(pureNotifications.length, 1);
  assert.equal(pureNotifications[0].mode, 'wake');
  assert.equal(pureNotifications[0].text, '身体感受：嘴里和喉咙干得发紧，口渴得厉害。');
});
