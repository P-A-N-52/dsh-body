import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertJsonValue } from '../json-safe.js';
import { validateScenarioStrict } from '../tools/model-validation/schema.mjs';
import { checkpoint, launch } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const femaleManifestPath = join(root, 'body-modules.female.json');
const roundMs = 60_000;
const RISE_HALF_TIME_MIN = 45;
const DECAY_HALF_TIME_MIN = 90;
const MAX_FEVER_OFFSET_C = 1.5;
const FEVER_PAIN_MAX_MM = 40;

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function readJson(relPath) {
  return JSON.parse(readFileSync(join(root, relPath), 'utf8'));
}

function runReplay(args) {
  const output = execFileSync(process.execPath, ['tools/replay.mjs', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(output);
}

function byMinute(replay) {
  return new Map(replay.observations.map((entry) => [entry.simMin, entry]));
}

function seedBody({ parts = {}, parameters } = {}) {
  return {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts, profile: { timezoneOffsetMin: 0 } }),
    ...(parameters === undefined ? {} : { parameters }),
  };
}

function boot(t, { manifestPath = rootManifestPath, seed, statePath } = {}) {
  return launch(t, {
    ...(seed === undefined ? {} : { seed }),
    ...(statePath === undefined ? {} : { statePath }),
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath,
      legacyStatePath: null,
      now: () => 0,
    },
  });
}

async function tick(app) {
  assert.deepEqual(await app.tick(), { ran: true, failed: false });
  return app.gateway.getState();
}

async function postAction(app, payload) {
  const response = await app.post('/actions', payload);
  assert.equal(response.status, 202, `${payload.id ?? payload.type}: ${await response.text()}`);
}

test('M98 sensory scenarios validate under strict schema and declare test-only design boundaries', () => {
  for (const [file, expectedSignals, actionType] of [
    [
      'scenarios/stress-acute-slow.json',
      [
        'interoception.acuteStressMm',
        'interoception.slowStressMm',
        'interoception.stressMm',
        'interoception.hedonicCalmMm',
        'bodyFluid.waterVolumeMl',
      ],
      'exercise',
    ],
    [
      'scenarios/pain-inflammatory-uterine.json',
      [
        'interoception.painMm',
        'feverDrive.pyrogenicDrive',
        'uterus.crampMm',
        'colon.discomfortMm',
        'bodyFluid.waterVolumeMl',
      ],
      'set_inflammation',
    ],
  ]) {
    const raw = readJson(file);
    const validated = validateScenarioStrict(raw, file);
    assert.equal(validated.source, null);
    assert.match(validated.note, /test-only/);
    assert.match(validated.note, /design/);
    assert.match(validated.note, /非人体/);
    assert.match(validated.note, /validated/);
    for (const signal of expectedSignals) assert.ok(raw.observe.signals.includes(signal), `${file} observes ${signal}`);
    assert.equal(raw.protocol.actions.length, 1);
    assert.equal(raw.protocol.actions[0].type, actionType);
    assert.equal(raw.protocol.actions[0].atMin, 0);
  }

  const stress = readJson('scenarios/stress-acute-slow.json');
  assert.equal(stress.protocol.actions[0].intensity, 1);
  assert.equal(stress.protocol.actions[0].durationMin, 12);
  const pain = readJson('scenarios/pain-inflammatory-uterine.json');
  assert.equal(pain.protocol.actions[0].severity, 1);
  assert.equal(pain.protocol.actions[0].durationMin, 180);
  assert.equal(pain.baseline['ovaries.cycleDay'], 2);
  assert.equal(pain.baseline['colon.lactoseGasLoadG'], 3.2);
});

test('stress scenario replay separates acute and slow stress with round-start snapshot relations and gain-isolated control', () => {
  const scenario = readJson('scenarios/stress-acute-slow.json');
  const replay = runReplay(['--manifest', 'body-modules.json', 'scenarios/stress-acute-slow.json']);
  assert.equal(replay.scenario, 'stress-acute-slow');
  assert.equal(replay.actionLagRounds, 1);
  assert.deepEqual(replay.observations.map((o) => o.simMin), scenario.observe.atMin);
  const obs = byMinute(replay);
  const signal = (minute, name) => obs.get(minute)[name];
  const acute = (minute) => signal(minute, 'interoception.acuteStressMm');
  const slow = (minute) => signal(minute, 'interoception.slowStressMm');
  const stress = (minute) => signal(minute, 'interoception.stressMm');

  for (const o of replay.observations) {
    for (const key of [
      'interoception.acuteStressMm',
      'interoception.slowStressMm',
      'interoception.stressMm',
      'interoception.hedonicCalmMm',
    ]) {
      assert.ok(Number.isFinite(o[key]) && o[key] >= 0 && o[key] <= 100, `${key} bounded @${o.simMin}`);
    }
    const expectedStress = Math.min(
      100,
      Math.max(
        0,
        Math.max(o['interoception.acuteStressMm'], o['interoception.slowStressMm'])
          - 0.2 * o['interoception.hedonicCalmMm'],
      ),
    );
    assertClose(o['interoception.stressMm'], expectedStress, `stress=max-0.2*hedonicCalm @${o.simMin}`);
    const prev = obs.get(o.simMin - 1);
    if (prev) {
      assertClose(
        o['interoception.acuteStressMm'],
        Math.min(100, Math.max(0, 0.9 * prev['autonomic.sympatheticMm'])),
        `acute reads prior-round sympathetic @${o.simMin}`,
      );
      assertClose(
        o['interoception.slowStressMm'],
        Math.min(100, Math.max(0, 50 * (prev['adrenal.cortisolNmolL'] / 180 - 1))),
        `slow reads prior-round cortisol @${o.simMin}`,
      );
    }
  }

  assert.equal(acute(0), 0);
  assert.equal(slow(0), 0);
  assert.equal(acute(1), 0);
  assert.equal(slow(1), 0);
  assert.ok(acute(13) > acute(12) && acute(12) > acute(11) && acute(11) > acute(5) && acute(5) > 0);
  assert.ok(acute(20) < acute(13) && acute(45) < acute(20) && acute(120) < 1 && acute(300) < 0.001);
  assert.ok(slow(5) > 0 && slow(45) > slow(5) && slow(90) > slow(45) && slow(119) > slow(90));
  assert.ok(slow(119) > slow(120) && slow(300) > 0 && slow(300) < slow(120));
  assert.ok(acute(45) > slow(45), 'acute dominates early');
  assert.ok(slow(59) > acute(59) && slow(120) > acute(120), 'slow dominates late');
  assertClose(stress(13), acute(13), 'stress equals acute while acute dominates');
  assertClose(stress(120), slow(120), 'stress equals slow while slow dominates');
  assert.ok(stress(59) > 0 && stress(59) < stress(45));

  const control = runReplay([
    '--manifest',
    'body-modules.json',
    '--parameters',
    JSON.stringify({
      'interoception.stress.sympatheticWeight': 0,
      'interoception.stress.cortisolGainMmPerRatio': 0,
    }),
    'scenarios/stress-acute-slow.json',
  ]);
  assert.deepEqual(
    control.observations.map((o) => o.simMin),
    replay.observations.map((o) => o.simMin),
  );
  for (let index = 0; index < replay.observations.length; index += 1) {
    const full = replay.observations[index];
    const ctrl = control.observations[index];
    assert.equal(ctrl['interoception.acuteStressMm'], 0);
    assert.equal(ctrl['interoception.slowStressMm'], 0);
    assert.equal(ctrl['interoception.stressMm'], 0);
    assert.equal(ctrl['interoception.hedonicCalmMm'], full['interoception.hedonicCalmMm']);
    for (const key of Object.keys(full)) {
      if (
        key === 'simMin'
        || key === 'interoception.acuteStressMm'
        || key === 'interoception.slowStressMm'
        || key === 'interoception.stressMm'
      ) {
        continue;
      }
      assert.equal(full[key], ctrl[key], `zero-gain control keeps ${key} @${full.simMin}`);
    }
    assertJsonValue(full);
  }
  const first = replay.observations[0];
  const last = replay.observations.at(-1);
  assert.ok(last['bodyFluid.waterVolumeMl'] < first['bodyFluid.waterVolumeMl']);
  assert.ok(last['bodyFluid.sodiumPoolMmol'] < first['bodyFluid.sodiumPoolMmol']);
  assert.ok(last['bodyFluid.potassiumPoolMmol'] > 0);
});

test('pain scenario replay takes max of fever, cramp, and colon snapshot sources with one-round lag and zero-gain control', () => {
  const scenario = readJson('scenarios/pain-inflammatory-uterine.json');
  const replay = runReplay(['--manifest', 'body-modules.female.json', 'scenarios/pain-inflammatory-uterine.json']);
  assert.equal(replay.scenario, 'pain-inflammatory-uterine');
  assert.equal(replay.actionLagRounds, 1);
  assert.deepEqual(replay.observations.map((o) => o.simMin), scenario.observe.atMin);
  const obs = byMinute(replay);
  const signal = (minute, name) => obs.get(minute)[name];
  const pain = (minute) => signal(minute, 'interoception.painMm');
  const drive = (minute) => signal(minute, 'feverDrive.pyrogenicDrive');
  const cramp = (minute) => signal(minute, 'uterus.crampMm');
  const colon = (minute) => signal(minute, 'colon.discomfortMm');

  let maxPain = 0;
  for (const o of replay.observations) {
    const painMm = o['interoception.painMm'];
    assert.ok(Number.isFinite(painMm) && painMm >= 0 && painMm <= 100, `pain bounded @${o.simMin}`);
    maxPain = Math.max(maxPain, painMm);
    assertClose(
      o['feverDrive.setpointOffsetC'],
      MAX_FEVER_OFFSET_C * o['feverDrive.pyrogenicDrive'],
      `fever offset @${o.simMin}`,
    );
    assert.ok(o['feverDrive.pyrogenicDrive'] >= 0 && o['feverDrive.pyrogenicDrive'] <= 1);
    assert.ok(o['uterus.crampMm'] >= 0 && o['uterus.crampMm'] <= 100);
    assert.ok(o['colon.discomfortMm'] >= 0 && o['colon.discomfortMm'] <= 100);
    assert.ok(o['bodyFluid.waterVolumeMl'] > 0);
    assert.ok(o['bodyFluid.sodiumPoolMmol'] > 0);
    assert.ok(o['bodyFluid.potassiumPoolMmol'] > 0);
    const prev = obs.get(o.simMin - 1);
    if (prev) {
      const expected = Math.min(100, Math.max(0, Math.max(
        FEVER_PAIN_MAX_MM * prev['feverDrive.pyrogenicDrive'],
        prev['uterus.crampMm'],
        prev['colon.discomfortMm'],
      )));
      assertClose(painMm, expected, `pain max of prior-round sources @${o.simMin}`);
      const sum = FEVER_PAIN_MAX_MM * prev['feverDrive.pyrogenicDrive']
        + prev['uterus.crampMm']
        + prev['colon.discomfortMm'];
      assert.ok(painMm <= sum + 1e-9, `pain takes max not sum @${o.simMin}`);
    }
    assertJsonValue(o);
  }

  assert.equal(pain(0), 0);
  assert.equal(pain(1), 0);
  assert.equal(pain(2), colon(1), 'colon discomfort dominates the first pain readout one round behind');
  assert.ok(colon(1) > cramp(1) && colon(1) > FEVER_PAIN_MAX_MM * drive(1));
  assert.equal(pain(30), cramp(29), 'uterine cramp dominates mid-course one round behind');
  assert.ok(cramp(29) > colon(29) && cramp(29) > FEVER_PAIN_MAX_MM * drive(29));
  assert.equal(pain(181), FEVER_PAIN_MAX_MM * drive(180), 'fever publication dominates late one round behind');
  assert.ok(FEVER_PAIN_MAX_MM * drive(180) > cramp(180) && FEVER_PAIN_MAX_MM * drive(180) > colon(180));
  assert.ok(maxPain > 30 && maxPain < FEVER_PAIN_MAX_MM, `combined scenario stays below the fever cap: ${maxPain}`);
  assert.equal(signal(180, 'feverDrive.inflammationSeverity'), 1);
  assert.equal(signal(180, 'feverDrive.inflammationRemainingMin'), 1);
  assert.equal(signal(181, 'feverDrive.inflammationSeverity'), 0);
  assert.equal(signal(181, 'feverDrive.inflammationRemainingMin'), 0);
  assert.ok(drive(181) < drive(180) && drive(210) < drive(181));
  assert.ok(pain(181) > pain(180) && pain(210) < pain(181), 'pain peaks one round after the fever drive peak, then decays');
  assert.ok(cramp(180) > cramp(360) && cramp(360) > 0);
  assert.ok(colon(1) > colon(30) && Math.abs(colon(45)) < 1e-12);

  const control = runReplay([
    '--manifest',
    'body-modules.female.json',
    '--parameters',
    JSON.stringify({
      'interoception.pain.inflammatoryMaxMm': 0,
      'interoception.pain.uterineCrampGain': 0,
      'interoception.pain.bowelDiscomfortGain': 0,
    }),
    'scenarios/pain-inflammatory-uterine.json',
  ]);
  assert.deepEqual(
    control.observations.map((o) => o.simMin),
    replay.observations.map((o) => o.simMin),
  );
  for (let index = 0; index < replay.observations.length; index += 1) {
    const full = replay.observations[index];
    const ctrl = control.observations[index];
    assert.equal(ctrl['interoception.painMm'], 0, `zero-gain control pain @${full.simMin}`);
    for (const key of Object.keys(full)) {
      if (key === 'simMin' || key === 'interoception.painMm') continue;
      assert.equal(full[key], ctrl[key], `zero-gain control keeps ${key} @${full.simMin}`);
    }
  }
  const first = replay.observations[0];
  const last = replay.observations.at(-1);
  assert.ok(last['bodyFluid.waterVolumeMl'] < first['bodyFluid.waterVolumeMl']);
  assert.ok(last['bodyFluid.sodiumPoolMmol'] < first['bodyFluid.sodiumPoolMmol']);
});

test('real Gateway default tick keeps pain zero and decomposed stress finite', async (t) => {
  const app = await boot(t, { seed: seedBody() });
  const state = await tick(app);
  const intero = state.parts.interoception;
  assert.equal(intero.painMm, 0);
  assert.equal(intero.acuteStressMm, 0);
  assert.equal(intero.slowStressMm, 0);
  assert.equal(intero.stressMm, 0);
  for (const key of ['painMm', 'acuteStressMm', 'slowStressMm', 'stressMm']) {
    assert.ok(Number.isFinite(intero[key]), `${key} finite`);
  }
  assertJsonValue(intero);
  assert.deepEqual(app.gateway.getNotifications(), []);
  assert.deepEqual(app.state().pendingActionIds, []);
});

test('real Gateway malformed set_inflammation payloads are ignored without fever drive or pain', async (t) => {
  const app = await boot(t, { seed: seedBody() });
  assert.deepEqual(app.gateway.getCapabilities().set_inflammation, ['feverDrive']);
  for (const payload of [
    { id: 'bad-missing', type: 'set_inflammation' },
    { id: 'bad-high', type: 'set_inflammation', severity: 1.5 },
    { id: 'bad-string', type: 'set_inflammation', severity: '1' },
    { id: 'bad-negative', type: 'set_inflammation', severity: -0.1 },
    { id: 'bad-duration', type: 'set_inflammation', severity: 1, durationMin: -1 },
    { id: 'bad-duration-string', type: 'set_inflammation', severity: 1, durationMin: '30' },
  ]) {
    await postAction(app, payload);
  }
  for (let round = 1; round <= 2; round += 1) {
    const state = await tick(app);
    assert.equal(state.parts.feverDrive.pyrogenicDrive, 0, `round ${round} drive`);
    assert.equal(state.parts.feverDrive.setpointOffsetC, 0, `round ${round} offset`);
    assert.equal(state.parts.interoception.painMm, 0, `round ${round} pain`);
    assert.equal(state.parts.interoception.acuteStressMm, 0, `round ${round} acute`);
    assert.equal(state.parts.interoception.slowStressMm, 0, `round ${round} slow`);
    assert.deepEqual(app.gateway.getNotifications(), []);
  }
  assert.deepEqual(app.state().pendingActionIds, []);
});

test('real Gateway fever pulse drives pain one round behind publication and decays after expiry', async (t) => {
  const app = await boot(t, { seed: seedBody() });
  await postAction(app, { id: 'fever-pulse', type: 'set_inflammation', severity: 1, durationMin: 2 });
  assert.ok(app.state().pendingActionIds.includes('fever-pulse'));
  const rounds = [];
  for (let round = 1; round <= 5; round += 1) {
    const state = await tick(app);
    rounds.push(state);
    assert.deepEqual(app.gateway.getNotifications(), []);
    assert.deepEqual(app.state().pendingActionIds, []);
    const intero = state.parts.interoception;
    const fever = state.parts.feverDrive;
    assert.ok(intero.painMm >= 0 && intero.painMm <= 100);
    assert.ok(fever.pyrogenicDrive >= 0 && fever.pyrogenicDrive <= 1);
    assertClose(
      fever.setpointOffsetC,
      MAX_FEVER_OFFSET_C * fever.pyrogenicDrive,
      `offset round ${round}`,
    );
    assertJsonValue(intero);
    assertJsonValue(fever);
  }

  const [r1, r2, r3, r4, r5] = rounds;
  const drive1 = 1 - Math.pow(2, -1 / RISE_HALF_TIME_MIN);
  assert.equal(r1.parts.feverDrive.inflammationSeverity, 1);
  assert.equal(r1.parts.feverDrive.inflammationRemainingMin, 2);
  assertClose(r1.parts.feverDrive.pyrogenicDrive, drive1, 'round 1 drive');
  assert.equal(r1.parts.interoception.painMm, 0, 'round 1 interoception cannot read the round-1 publication');
  assert.equal(r1.parts.interoception.acuteStressMm, 0);
  assert.equal(r1.parts.interoception.slowStressMm, 0);

  const drive2 = 1 + (drive1 - 1) * Math.pow(2, -1 / RISE_HALF_TIME_MIN);
  assert.equal(r2.parts.feverDrive.inflammationRemainingMin, 1);
  assertClose(r2.parts.feverDrive.pyrogenicDrive, drive2, 'round 2 drive');
  assertClose(
    r2.parts.interoception.painMm,
    FEVER_PAIN_MAX_MM * drive1,
    'round 2 pain reads the round-1 publication',
  );

  const drive3 = drive2 * Math.pow(2, -1 / DECAY_HALF_TIME_MIN);
  assert.equal(r3.parts.feverDrive.inflammationSeverity, 0);
  assert.equal(r3.parts.feverDrive.inflammationRemainingMin, 0);
  assertClose(r3.parts.feverDrive.pyrogenicDrive, drive3, 'round 3 expiry starts decay');
  assertClose(
    r3.parts.interoception.painMm,
    FEVER_PAIN_MAX_MM * drive2,
    'round 3 pain reads the round-2 publication',
  );
  assert.ok(
    r3.parts.interoception.painMm > r2.parts.interoception.painMm,
    'pain keeps rising one round behind the drive',
  );

  const drive4 = drive3 * Math.pow(2, -1 / DECAY_HALF_TIME_MIN);
  assertClose(r4.parts.feverDrive.pyrogenicDrive, drive4, 'round 4 decay continues');
  assertClose(
    r4.parts.interoception.painMm,
    FEVER_PAIN_MAX_MM * drive3,
    'round 4 pain reads the round-3 publication',
  );
  assert.ok(
    r4.parts.interoception.painMm < r3.parts.interoception.painMm,
    'pain falls after the publication peak',
  );
  assertClose(
    r5.parts.interoception.painMm,
    FEVER_PAIN_MAX_MM * drive4,
    'round 5 pain reads the round-4 publication',
  );
  assert.ok(r5.parts.interoception.painMm < r4.parts.interoception.painMm);
});

test('real Gateway restart clears feverDrive publication so pain starts at zero and resumes one round later', async (t) => {
  const app = await boot(t, { seed: seedBody() });
  await postAction(app, { id: 'sustained-fever', type: 'set_inflammation', severity: 1 });
  const r1 = await tick(app);
  const r2 = await tick(app);
  assert.ok(r2.parts.feverDrive.pyrogenicDrive > r1.parts.feverDrive.pyrogenicDrive);
  assertClose(
    r2.parts.interoception.painMm,
    FEVER_PAIN_MAX_MM * r1.parts.feverDrive.pyrogenicDrive,
    'pre-restart pain reads the prior publication',
  );
  assert.ok(r2.parts.interoception.painMm > 0);
  const saved = app.state();
  assert.deepEqual(saved.snapshot.parts.feverDrive, r2.parts.feverDrive);

  await app.gateway.stop();
  const restarted = await boot(t, { statePath: app.statePath });
  const resumed = restarted.gateway.getState();
  assert.deepEqual(resumed.parts.feverDrive, r2.parts.feverDrive, 'restart keeps the persisted fever drive');
  assert.deepEqual(resumed.parts.bodyFluid, r2.parts.bodyFluid, 'restart keeps the persisted body fluid');

  const postRestart1 = await tick(restarted);
  assert.ok(
    postRestart1.parts.feverDrive.pyrogenicDrive > r2.parts.feverDrive.pyrogenicDrive,
    'sustained target keeps rising across restart',
  );
  assert.equal(
    postRestart1.parts.interoception.painMm,
    0,
    'published fever drive is cleared on restart',
  );
  const postRestart2 = await tick(restarted);
  assertClose(
    postRestart2.parts.interoception.painMm,
    FEVER_PAIN_MAX_MM * postRestart1.parts.feverDrive.pyrogenicDrive,
    'pain resumes from the first post-restart publication',
  );
  assert.ok(postRestart2.parts.interoception.painMm > 0);
  assert.deepEqual(restarted.gateway.getNotifications(), []);
  assert.deepEqual(restarted.state().pendingActionIds, []);
});

test('real Gateway pain follows seeded uterus and colon round-start values while zero-gain control keeps physical trajectories identical', async (t) => {
  const parts = { ovaries: { cycleDay: 2 }, colon: { lactoseGasLoadG: 3.2 } };
  const defaultBody = await boot(t, {
    manifestPath: femaleManifestPath,
    seed: seedBody({ parts }),
  });
  const controlBody = await boot(t, {
    manifestPath: femaleManifestPath,
    seed: seedBody({
      parts,
      parameters: {
        'interoception.pain.inflammatoryMaxMm': 0,
        'interoception.pain.uterineCrampGain': 0,
        'interoception.pain.bowelDiscomfortGain': 0,
      },
    }),
  });
  await postAction(defaultBody, { id: 'pain-fever', type: 'set_inflammation', severity: 1, durationMin: 3 });
  await postAction(controlBody, { id: 'pain-fever', type: 'set_inflammation', severity: 1, durationMin: 3 });

  let previousDefault = null;
  let peakPain = 0;
  for (let round = 1; round <= 6; round += 1) {
    const full = await tick(defaultBody);
    const ctrl = await tick(controlBody);
    assert.deepEqual(defaultBody.gateway.getNotifications(), [], `default notifications round ${round}`);
    assert.deepEqual(controlBody.gateway.getNotifications(), [], `control notifications round ${round}`);
    for (const key of ['waterVolumeMl', 'sodiumPoolMmol', 'potassiumPoolMmol']) {
      assert.equal(
        full.parts.bodyFluid[key],
        ctrl.parts.bodyFluid[key],
        `control keeps bodyFluid.${key} round ${round}`,
      );
    }
    assert.deepEqual(full.parts.feverDrive, ctrl.parts.feverDrive, `control keeps feverDrive round ${round}`);
    assert.deepEqual(full.parts.uterus, ctrl.parts.uterus, `control keeps uterus round ${round}`);
    assert.deepEqual(full.parts.colon, ctrl.parts.colon, `control keeps colon round ${round}`);
    assert.equal(
      full.parts.interoception.discomfort,
      ctrl.parts.interoception.discomfort,
      `control keeps discomfort round ${round}`,
    );
    assert.equal(ctrl.parts.interoception.painMm, 0, `zero-gain control pain round ${round}`);

    if (round === 1) {
      assert.equal(full.parts.interoception.painMm, 0, 'round 1 reads round-start zero cramp and colon values');
      assert.ok(full.parts.uterus.crampMm > 0, 'round 1 uterus writes cramp');
      assert.ok(full.parts.colon.discomfortMm > 0, 'round 1 colon writes discomfort');
    } else {
      const expectedPain = Math.min(100, Math.max(0, Math.max(
        FEVER_PAIN_MAX_MM * previousDefault.parts.feverDrive.pyrogenicDrive,
        previousDefault.parts.uterus.crampMm,
        previousDefault.parts.colon.discomfortMm,
      )));
      assertClose(
        full.parts.interoception.painMm,
        expectedPain,
        `round ${round} pain reads the previous round snapshot`,
      );
    }
    assert.ok(full.parts.uterus.crampMm > 0);
    assert.ok(full.parts.colon.discomfortMm >= 0);
    peakPain = Math.max(peakPain, full.parts.interoception.painMm);
    previousDefault = full;
    assertJsonValue(full.parts.interoception);
  }
  assert.ok(peakPain > 0, 'default pain rises from the seeded sources');
  assert.deepEqual(defaultBody.state().pendingActionIds, []);
  assert.deepEqual(controlBody.state().pendingActionIds, []);
});
