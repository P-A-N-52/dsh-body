import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TRANSLATABLE_ACTION_TYPES } from '../lib/translator/validation.js';
import { assertJsonValue } from '../json-safe.js';
import { checkpoint, launch, makeTempDir } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const femaleManifestPath = join(root, 'body-modules.female.json');
const maleManifestPath = join(root, 'body-modules.male.json');
const feverDriveScript = './organs/human-organs/immune/fever-drive.ts';
const fixedStart = Date.UTC(2026, 0, 1, 12);
const roundMs = 60_000;
const flatSetpoint = { 'thermoregulation.circadianAmplitudeC': 0 };
const MAX_FEVER_OFFSET_C = 1.5;
const RISE_HALF_TIME_MIN = 45;
const DECAY_HALF_TIME_MIN = 90;
const LUTEAL_MAX_OFFSET_C = 0.3;
const LUTEAL_FLOOR_NMOL_L = 2;
const LUTEAL_CEILING_NMOL_L = 20;
const restingMetabolicVentilation = 250 * 1.4 / 0.058333;

function seedFrom({ parts = {}, wallTimeMs = fixedStart, simulatedSeconds = 0 } = {}) {
  return {
    ...checkpoint({
      wallTimeMs,
      simulatedSeconds,
      parts,
      profile: { timezoneOffsetMin: 0 },
    }),
    parameters: flatSetpoint,
  };
}

async function start(t, {
  manifest = rootManifestPath,
  parts = {},
  parameters = flatSetpoint,
  seed = null,
  statePath = null,
  catchUpMinutes = 0,
  now = fixedStart,
} = {}) {
  let clock = now;
  const resolvedSeed = seed ?? (statePath ? null : {
    ...checkpoint({ wallTimeMs: now, parts, profile: { timezoneOffsetMin: 0 } }),
    parameters,
  });
  const body = await launch(t, {
    statePath,
    catchUpMinutes,
    heartbeatIntervalMs: roundMs,
    seed: resolvedSeed,
    gatewayOptions: { now: () => clock, manifestPath: manifest },
  });
  return {
    ...body,
    parts: () => body.gateway.getState().parts,
    async advance() {
      clock += roundMs;
      assert.deepEqual(await body.tick(), { ran: true, failed: false });
      return body.gateway.getState().parts;
    },
  };
}

async function postAction(body, payload) {
  const response = await body.post('/actions', payload);
  const text = await response.text();
  assert.equal(response.status, 202, `${payload.id ?? payload.type}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function verifyHeatRound(before, after, label = '') {
  const balance = after.thermoregulation.heatBalance;
  assert.ok(balance, `${label}: heatBalance present`);
  assert.equal(balance.dtMin, 1, label);
  assertClose(balance.coreTemperatureStartC, before.thermoregulation.coreTemperatureC, `${label} core start`);
  assertClose(balance.paidSweatMl, before.skin.sweatVolumeMl, `${label} paid sweat`);
  assertClose(
    balance.evaporatedSweatMl,
    Math.min(balance.paidSweatMl, balance.evaporationLimitMl),
    `${label} evaporated`,
  );
  assertClose(balance.evaporativeHeatLossKcal, balance.evaporatedSweatMl * 0.58, `${label} latent`, 1e-9);
  const totalLoss = balance.dryHeatLossKcal + balance.evaporativeHeatLossKcal;
  assertClose(
    balance.netHeatKcal,
    balance.metabolicHeatKcal + balance.shiveringHeatKcal - totalLoss,
    `${label} net heat`,
    1e-9,
  );
  assert.equal(balance.clamped, false, `${label} must not clamp`);
  assertClose(
    after.thermoregulation.coreTemperatureC,
    before.thermoregulation.coreTemperatureC + balance.netHeatKcal / balance.heatCapacityKcalPerC,
    `${label} integration`,
    1e-9,
  );
  return balance;
}

function assertChannelSum(parts, label) {
  const thermo = parts.thermoregulation;
  assertClose(
    thermo.effectiveSetpointC - thermo.setpointC - thermo.feverSetpointOffsetC - thermo.lutealSetpointOffsetC,
    0,
    `${label}: effective - setpoint - fever - luteal`,
    1e-12,
  );
}

function assertFeverFieldsBounded(parts, label) {
  const drive = parts.feverDrive;
  for (const [key, value] of Object.entries(drive)) {
    assert.ok(Number.isFinite(value), `${label}: feverDrive.${key} finite`);
  }
  assert.ok(drive.inflammationSeverity >= 0 && drive.inflammationSeverity <= 1, `${label}: severity bounds`);
  assert.ok(drive.inflammationRemainingMin >= 0, `${label}: remaining bounds`);
  assert.ok(drive.pyrogenicDrive >= 0 && drive.pyrogenicDrive <= 1, `${label}: drive bounds`);
  assert.ok(drive.setpointOffsetC >= 0 && drive.setpointOffsetC <= MAX_FEVER_OFFSET_C, `${label}: offset bounds`);
  const luteal = parts.thermoregulation.lutealSetpointOffsetC;
  assert.ok(Number.isFinite(luteal) && luteal >= 0 && luteal <= LUTEAL_MAX_OFFSET_C, `${label}: luteal bounds`);
}

function expectedLutealOffset(progesteroneNmolL) {
  const p4 = typeof progesteroneNmolL === 'number' && Number.isFinite(progesteroneNmolL) && progesteroneNmolL > 0
    ? progesteroneNmolL : 0;
  const drive = Math.min(1, Math.max(0, (p4 - LUTEAL_FLOOR_NMOL_L) / (LUTEAL_CEILING_NMOL_L - LUTEAL_FLOOR_NMOL_L)));
  return LUTEAL_MAX_OFFSET_C * drive;
}

function expectedInteroception(coreTemperatureC, totalOffsetC) {
  return {
    heatMm: Math.min(100, Math.max(0, 50 * (coreTemperatureC - (37 + totalOffsetC)))),
    coldMm: Math.min(100, Math.max(0, 50 * (37 + totalOffsetC - coreTemperatureC))),
  };
}

function expectedSweatRequest(coreTemperatureC, totalOffsetC) {
  const threshold = 37 + 0.25 + totalOffsetC;
  return Math.min(15, 5 * Math.max(0, coreTemperatureC - threshold));
}

function expectedVentilation(coreTemperatureC, totalOffsetC, previousBloodOxygen = null) {
  const threshold = 37 + 0.8 + totalOffsetC;
  const co2DriveMlMin = 500 * (previousBloodOxygen?.paco2DeviationMmHg ?? 0);
  const hypoxicDriveMlMin = 450 * Math.max(0, 90 - (previousBloodOxygen?.spo2Percent ?? 97));
  return Math.min(
    60000,
    restingMetabolicVentilation
      + 1500 * Math.max(0, coreTemperatureC - threshold)
      + co2DriveMlMin
      + hypoxicDriveMlMin,
  );
}

function writeVariantManifest(t, name, predicate, sourceManifestPath = rootManifestPath) {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync(sourceManifestPath, 'utf8'));
  const startupScripts = (manifest.startupScripts ?? [])
    .map((entry) => relative(dir, resolve(root, entry)));
  const scripts = manifest.scripts
    .filter((entry) => !predicate(typeof entry === 'string' ? entry : entry.path))
    .map((entry) => relative(dir, resolve(root, typeof entry === 'string' ? entry : entry.path)));
  const manifestPath = join(dir, `${name}.manifest.json`);
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, startupScripts, scripts }));
  return manifestPath;
}

test('a fever pulse raises the target first, then shifts thermoregulation and downstream sensation one round later while HPA/autonomic and heart/sleepiness stay at control', async (t) => {
  const seedParts = { thermoregulation: { coreTemperatureC: 37 } };
  const control = await start(t, { parts: seedParts });
  const fever = await start(t, { parts: seedParts });
  await postAction(fever, { id: 'fever-1', type: 'set_inflammation', severity: 1, durationMin: 180 });
  assert.deepEqual(fever.gateway.getCapabilities().set_inflammation, ['feverDrive']);
  assert.deepEqual(TRANSLATABLE_ACTION_TYPES, ['eat', 'drink', 'exercise', 'sex', 'express_milk', 'breastfeed']);

  const rounds = [];
  let prevControl = control.parts();
  let prevFever = fever.parts();
  for (let round = 1; round <= 4; round += 1) {
    const controlParts = await control.advance();
    const feverParts = await fever.advance();
    const controlBalance = verifyHeatRound(prevControl, controlParts, `control round ${round}`);
    const feverBalance = verifyHeatRound(prevFever, feverParts, `fever round ${round}`);
    rounds.push({ controlParts, feverParts, controlBalance, feverBalance });
    prevControl = controlParts;
    prevFever = feverParts;
  }
  const [r1, r2, r3] = rounds;

  const drive1 = 1 - Math.pow(2, -1 / RISE_HALF_TIME_MIN);
  assert.equal(r1.feverParts.feverDrive.inflammationSeverity, 1);
  assert.equal(r1.feverParts.feverDrive.inflammationRemainingMin, 180);
  assertClose(r1.feverParts.feverDrive.pyrogenicDrive, drive1, 'round 1 drive');
  assertClose(r1.feverParts.feverDrive.setpointOffsetC, MAX_FEVER_OFFSET_C * drive1, 'round 1 published offset');
  assert.equal(r1.feverParts.thermoregulation.feverSetpointOffsetC, 0, 'thermoregulation does not see a round-1 publication');
  assert.equal(r1.feverParts.thermoregulation.lutealSetpointOffsetC, 0);
  assert.equal(r1.feverParts.thermoregulation.setpointC, 37);
  assert.equal(r1.feverParts.thermoregulation.effectiveSetpointC, 37);

  assert.equal(r2.feverParts.thermoregulation.feverSetpointOffsetC, r1.feverParts.feverDrive.setpointOffsetC);
  assert.equal(r2.feverParts.thermoregulation.setpointC, 37);
  assertClose(
    r2.feverParts.thermoregulation.effectiveSetpointC,
    37 + r2.feverParts.thermoregulation.feverSetpointOffsetC,
    'thermoregulation adopts the prior publication once',
  );
  assert.ok(r2.feverBalance.shiveringHeatKcal > r2.controlBalance.shiveringHeatKcal);
  assert.ok(r2.feverParts.thermoregulation.coreTemperatureC > r2.controlParts.thermoregulation.coreTemperatureC);
  assertClose(r2.feverParts.interoception.coldMm, r2.controlParts.interoception.coldMm, 'downstream still reads round-1 zero offset', 1e-12);
  assertClose(r2.feverParts.skin.sweatRequestMl, r2.controlParts.skin.sweatRequestMl, 'sweat request still at control', 1e-12);
  assertClose(r2.feverParts.lungsVentilation.ventilationMlMin, r2.controlParts.lungsVentilation.ventilationMlMin, 'ventilation still at control', 1e-12);

  assert.ok(r3.feverParts.interoception.coldMm > r3.controlParts.interoception.coldMm);
  assert.ok(r3.feverParts.interoception.heatMm <= r3.controlParts.interoception.heatMm);
  assert.ok(r3.feverParts.skin.sweatRequestMl <= r3.controlParts.skin.sweatRequestMl);
  assert.ok(r3.feverParts.lungsVentilation.ventilationMlMin <= r3.controlParts.lungsVentilation.ventilationMlMin);
  assert.ok(r3.feverBalance.shiveringHeatKcal > r3.controlBalance.shiveringHeatKcal);
  assert.ok(r3.feverParts.thermoregulation.coreTemperatureC > r3.controlParts.thermoregulation.coreTemperatureC);

  for (const [index, { feverParts, controlParts }] of rounds.entries()) {
    const round = index + 1;
    assert.deepEqual(feverParts.hypothalamusEndocrine, controlParts.hypothalamusEndocrine, `HPA unchanged round ${round}`);
    assert.deepEqual(feverParts.autonomic, controlParts.autonomic, `autonomic unchanged round ${round}`);
    assert.equal(
      feverParts.heart.heartRatePerMin,
      controlParts.heart.heartRatePerMin,
      `awake heart rate is not wired to fever (round ${round})`,
    );
    assert.equal(
      feverParts.interoception.sleepinessMm,
      controlParts.interoception.sleepinessMm,
      `sleepiness is not wired to fever (round ${round})`,
    );
    assertChannelSum(feverParts, `fever round ${round}`);
    assertFeverFieldsBounded(feverParts, `fever round ${round}`);
    assertJsonValue(feverParts.thermoregulation);
    assertJsonValue(feverParts.feverDrive);
  }
});

test('a fever pulse expires into decay half-time, then cools with vasodilation, heat sensation and sweat request', async (t) => {
  const body = await start(t, { parts: { thermoregulation: { coreTemperatureC: 37 } } });
  await postAction(body, { id: 'fever-pulse', type: 'set_inflammation', severity: 1, durationMin: 180 });
  const rounds = [];
  let previous = body.parts();
  for (let round = 1; round <= 320; round += 1) {
    const current = await body.advance();
    verifyHeatRound(previous, current, `round ${round}`);
    rounds.push(current);
    previous = current;
  }

  assert.equal(rounds[0].feverDrive.inflammationRemainingMin, 180);
  assert.equal(rounds[179].feverDrive.inflammationSeverity, 1);
  assert.equal(rounds[179].feverDrive.inflammationRemainingMin, 1);
  assert.equal(rounds[180].feverDrive.inflammationSeverity, 0);
  assert.equal(rounds[180].feverDrive.inflammationRemainingMin, 0);
  assertClose(
    rounds[180].feverDrive.pyrogenicDrive,
    rounds[179].feverDrive.pyrogenicDrive * Math.pow(2, -1 / DECAY_HALF_TIME_MIN),
    'pulse expiry starts decay half-time',
  );
  for (let index = 1; index < rounds.length; index += 1) {
    assert.equal(
      rounds[index].thermoregulation.feverSetpointOffsetC,
      rounds[index - 1].feverDrive.setpointOffsetC,
      `round ${index + 1} adopts the previous publication`,
    );
    assertChannelSum(rounds[index], `round ${index + 1}`);
    assertFeverFieldsBounded(rounds[index], `round ${index + 1}`);
  }
  for (let index = 181; index < 260; index += 1) {
    assert.ok(
      rounds[index].feverDrive.pyrogenicDrive < rounds[index - 1].feverDrive.pyrogenicDrive,
      `drive decays monotonically from round ${index + 1}`,
    );
    assert.ok(
      rounds[index].thermoregulation.feverSetpointOffsetC < rounds[index - 1].thermoregulation.feverSetpointOffsetC,
      `adopted offset decays from round ${index + 1}`,
    );
  }

  const coolingIndex = rounds.findIndex((parts, index) => index > 180
    && parts.thermoregulation.coreTemperatureC > parts.thermoregulation.effectiveSetpointC
    && parts.thermoregulation.heatBalance.shiveringHeatKcal === 0);
  assert.ok(coolingIndex >= 0, 'core exceeds effective setpoint after the offset decays');
  assert.ok(rounds[coolingIndex].thermoregulation.heatBalance.vasodilationConductanceKcalMinPerC > 0, 'vasodilation opens');
  assert.equal(rounds[coolingIndex].thermoregulation.heatBalance.shiveringHeatKcal, 0, 'shivering stops');

  const heatRound = rounds.findIndex((parts, index) => index > coolingIndex
    && parts.interoception.heatMm > 0 && parts.interoception.heatMm < 95);
  assert.ok(heatRound >= 0, 'downstream heat sensation rises while the core is above the falling target');
  const sweatRound = rounds.findIndex((parts, index) => index > coolingIndex
    && parts.skin.sweatRequestMl > 0 && parts.skin.sweatRequestMl < 14.5);
  assert.ok(sweatRound >= 0, 'downstream sweat request rises while the core is above the falling target');

  const peakIndex = rounds.reduce((best, parts, index) => (
    parts.thermoregulation.coreTemperatureC > rounds[best].thermoregulation.coreTemperatureC ? index : best
  ), 0);
  assert.ok(peakIndex > 0 && peakIndex < rounds.length - 1);
  assert.ok(rounds.at(-1).thermoregulation.coreTemperatureC < rounds[peakIndex].thermoregulation.coreTemperatureC);
  for (const parts of rounds) {
    assertJsonValue(parts.thermoregulation);
    assertJsonValue(parts.feverDrive);
  }
  t.diagnostic(JSON.stringify({
    peakCore: rounds[peakIndex].thermoregulation.coreTemperatureC,
    coolingRound: coolingIndex + 1,
    heatRound: heatRound + 1,
    sweatRound: sweatRound + 1,
    finalCore: rounds.at(-1).thermoregulation.coreTemperatureC,
  }));
});

test('malformed set_inflammation payloads return 202 receipts without changing fields and stay out of the translator', async (t) => {
  const body = await start(t, { parts: { thermoregulation: { coreTemperatureC: 37 } } });
  assert.deepEqual(body.gateway.getCapabilities().set_inflammation, ['feverDrive']);
  assert.equal(TRANSLATABLE_ACTION_TYPES.includes('set_inflammation'), false);

  for (const [label, payload] of [
    ['missing severity', { id: 'bad-missing', type: 'set_inflammation' }],
    ['severity above one', { id: 'bad-high', type: 'set_inflammation', severity: 1.5 }],
    ['severity string', { id: 'bad-string', type: 'set_inflammation', severity: '1' }],
    ['negative duration', { id: 'bad-duration', type: 'set_inflammation', severity: 0.5, durationMin: -1 }],
    ['string duration', { id: 'bad-duration-string', type: 'set_inflammation', severity: 0.5, durationMin: '30' }],
  ]) {
    await postAction(body, payload);
    const parts = await body.advance();
    assert.equal(parts.feverDrive.inflammationSeverity, 0, `${label}: severity unchanged`);
    assert.equal(parts.feverDrive.inflammationRemainingMin, 0, `${label}: remaining unchanged`);
    assert.equal(parts.feverDrive.pyrogenicDrive, 0, `${label}: drive unchanged`);
    assert.equal(parts.feverDrive.setpointOffsetC, 0, `${label}: offset unchanged`);
    assert.equal(parts.thermoregulation.feverSetpointOffsetC, 0, `${label}: adoption unchanged`);
  }
});

test('multiple set_inflammation actions, sustained targets, clearing and timer expiry follow the documented order', async (t) => {
  const seedParts = { thermoregulation: { coreTemperatureC: 37 } };
  const single = await start(t, { parts: seedParts });
  const multi = await start(t, { parts: seedParts });
  const legalThenInvalid = await start(t, { parts: seedParts });
  const invalidThenLegal = await start(t, { parts: seedParts });

  await postAction(single, { id: 'a1', type: 'set_inflammation', severity: 0.5 });
  await postAction(multi, { id: 'm1', type: 'set_inflammation', severity: 0.8 });
  await postAction(multi, { id: 'm2', type: 'set_inflammation', severity: 0.5 });
  await postAction(legalThenInvalid, { id: 'l1', type: 'set_inflammation', severity: 0.5 });
  await postAction(legalThenInvalid, { id: 'l2', type: 'set_inflammation', severity: 2 });
  await postAction(invalidThenLegal, { id: 'i1', type: 'set_inflammation', severity: -1 });
  await postAction(invalidThenLegal, { id: 'i2', type: 'set_inflammation', severity: 0.5 });

  const s1 = await single.advance();
  const m1 = await multi.advance();
  const l1 = await legalThenInvalid.advance();
  const i1 = await invalidThenLegal.advance();
  assert.deepEqual(m1.feverDrive, s1.feverDrive, 'last legal action wins in the same round');
  assert.deepEqual(l1.feverDrive, s1.feverDrive, 'later illegal action is ignored');
  assert.deepEqual(i1.feverDrive, s1.feverDrive, 'earlier illegal action does not block a legal one');
  assert.equal(s1.feverDrive.inflammationSeverity, 0.5);

  const s2 = await single.advance();
  assert.equal(s2.feverDrive.inflammationSeverity, 0.5);
  assert.equal(s2.feverDrive.inflammationRemainingMin, 0);
  assertClose(
    s2.feverDrive.pyrogenicDrive,
    0.5 + (s1.feverDrive.pyrogenicDrive - 0.5) * Math.pow(2, -1 / RISE_HALF_TIME_MIN),
    'sustained target keeps rising each round',
  );

  await postAction(single, { id: 'clear', type: 'set_inflammation', severity: 0 });
  const s3 = await single.advance();
  assert.equal(s3.feverDrive.inflammationSeverity, 0);
  assertClose(
    s3.feverDrive.pyrogenicDrive,
    s2.feverDrive.pyrogenicDrive * Math.pow(2, -1 / DECAY_HALF_TIME_MIN),
    'severity 0 clears target into decay',
  );
  assert.ok(s3.feverDrive.setpointOffsetC > 0);

  const pulse = await start(t, { parts: seedParts });
  await postAction(pulse, { id: 'pulse', type: 'set_inflammation', severity: 0.6, durationMin: 2 });
  const p1 = await pulse.advance();
  assert.equal(p1.feverDrive.inflammationRemainingMin, 2);
  const p2 = await pulse.advance();
  assert.equal(p2.feverDrive.inflammationRemainingMin, 1);
  assert.equal(p2.feverDrive.inflammationSeverity, 0.6);
  const p3 = await pulse.advance();
  assert.equal(p3.feverDrive.inflammationRemainingMin, 0);
  assert.equal(p3.feverDrive.inflammationSeverity, 0);
  assertClose(
    p3.feverDrive.pyrogenicDrive,
    p2.feverDrive.pyrogenicDrive * Math.pow(2, -1 / DECAY_HALF_TIME_MIN),
    'timer expiry decays at decay half-time',
  );
});

test('female luteal and follicular bodies have distinct temperature targets, cold sensation and core trajectories without phase gating', async (t) => {
  const lutealSeed = {
    ovaries: { cycleDay: 23.1, progesteroneNmolL: 39.75, phase: 'luteal' },
    thermoregulation: { coreTemperatureC: 37 },
  };
  const follicularSeed = {
    ovaries: { cycleDay: 5, progesteroneNmolL: 0.64, phase: 'follicular' },
    thermoregulation: { coreTemperatureC: 37 },
  };
  const luteal = await start(t, { manifest: femaleManifestPath, parts: lutealSeed });
  const follicular = await start(t, { manifest: femaleManifestPath, parts: follicularSeed });
  const lutealRounds = [];
  const follicularRounds = [];
  let prevL = luteal.parts();
  let prevF = follicular.parts();
  for (let round = 1; round <= 30; round += 1) {
    const l = await luteal.advance();
    const f = await follicular.advance();
    verifyHeatRound(prevL, l, `luteal round ${round}`);
    verifyHeatRound(prevF, f, `follicular round ${round}`);
    lutealRounds.push(l);
    follicularRounds.push(f);
    prevL = l;
    prevF = f;
  }
  assertClose(lutealRounds[0].thermoregulation.lutealSetpointOffsetC, 0.3, 'luteal round 1 offset');
  assert.equal(follicularRounds[0].thermoregulation.lutealSetpointOffsetC, 0, 'follicular round 1 offset');
  for (const [index, l] of lutealRounds.entries()) {
    const f = follicularRounds[index];
    assert.equal(l.thermoregulation.setpointC, 37, `luteal round ${index + 1} baseline`);
    assert.equal(f.thermoregulation.setpointC, 37, `follicular round ${index + 1} baseline`);
    assert.equal(l.thermoregulation.feverSetpointOffsetC, 0);
    assert.equal(f.thermoregulation.feverSetpointOffsetC, 0);
    assert.ok(l.thermoregulation.lutealSetpointOffsetC > 0.25, `luteal offset stays near cap round ${index + 1}`);
    assert.ok(l.thermoregulation.lutealSetpointOffsetC <= LUTEAL_MAX_OFFSET_C);
    assert.equal(f.thermoregulation.lutealSetpointOffsetC, 0);
    assertClose(
      l.thermoregulation.effectiveSetpointC,
      37 + l.thermoregulation.lutealSetpointOffsetC,
      `luteal effective round ${index + 1}`,
    );
    assert.equal(f.thermoregulation.effectiveSetpointC, 37);
    assertChannelSum(l, `luteal round ${index + 1}`);
    assertFeverFieldsBounded(l, `luteal round ${index + 1}`);
  }
  assertClose(lutealRounds[0].interoception.coldMm, follicularRounds[0].interoception.coldMm, 'round-1 cold sensation still reads no published offset', 1e-12);
  assert.ok(lutealRounds[1].interoception.coldMm > follicularRounds[1].interoception.coldMm);
  assert.ok(lutealRounds[1].skin.sweatRequestMl <= follicularRounds[1].skin.sweatRequestMl);
  assert.ok(
    lutealRounds.at(-1).thermoregulation.coreTemperatureC > follicularRounds.at(-1).thermoregulation.coreTemperatureC,
    'luteal core trajectory stays above follicular',
  );
  assert.ok(lutealRounds.at(-1).interoception.coldMm > 0);

  const sameP4A = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 23, progesteroneNmolL: 11, phase: 'follicular' },
      thermoregulation: { coreTemperatureC: 37 },
    },
  });
  const sameP4B = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 23, progesteroneNmolL: 11, phase: 'luteal' },
      thermoregulation: { coreTemperatureC: 37 },
    },
  });
  const sameA1 = await sameP4A.advance();
  const sameB1 = await sameP4B.advance();
  assertClose(
    sameA1.thermoregulation.lutealSetpointOffsetC,
    sameB1.thermoregulation.lutealSetpointOffsetC,
    'same P4 ignores saved phase',
  );
  assertClose(sameA1.thermoregulation.lutealSetpointOffsetC, expectedLutealOffset(11), 'same P4 offset formula');
  t.diagnostic(JSON.stringify({
    lutealRound1: lutealRounds[0].thermoregulation.lutealSetpointOffsetC,
    coldRound2: [follicularRounds[1].interoception.coldMm, lutealRounds[1].interoception.coldMm],
    coreRound30: [follicularRounds.at(-1).thermoregulation.coreTemperatureC, lutealRounds.at(-1).thermoregulation.coreTemperatureC],
  }));
});

test('at a higher resting core the luteal offset shifts sweat, heat sensation and panting thresholds one round later', async (t) => {
  const luteal = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 23.1, progesteroneNmolL: 39.75, phase: 'luteal' },
      thermoregulation: { coreTemperatureC: 37.9 },
    },
  });
  const follicular = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 5, progesteroneNmolL: 0.64, phase: 'follicular' },
      thermoregulation: { coreTemperatureC: 37.9 },
    },
  });
  const l1 = await luteal.advance();
  const f1 = await follicular.advance();
  const l2 = await luteal.advance();
  const f2 = await follicular.advance();
  const lutealOffset = l1.thermoregulation.lutealSetpointOffsetC;
  assert.ok(lutealOffset > 0.25);
  assert.equal(f1.thermoregulation.lutealSetpointOffsetC, 0);

  const expectedL = expectedInteroception(l1.thermoregulation.coreTemperatureC, lutealOffset);
  const expectedF = expectedInteroception(f1.thermoregulation.coreTemperatureC, 0);
  assertClose(l2.interoception.heatMm, expectedL.heatMm, 'luteal heatMm formula', 1e-6);
  assertClose(f2.interoception.heatMm, expectedF.heatMm, 'follicular heatMm formula', 1e-6);
  assert.ok(expectedF.heatMm > expectedL.heatMm);

  const expectedSweatL = expectedSweatRequest(l1.thermoregulation.coreTemperatureC, lutealOffset);
  const expectedSweatF = expectedSweatRequest(f1.thermoregulation.coreTemperatureC, 0);
  assertClose(l2.skin.sweatRequestMl, expectedSweatL, 'luteal sweat formula', 1e-6);
  assertClose(f2.skin.sweatRequestMl, expectedSweatF, 'follicular sweat formula', 1e-6);
  assert.ok(expectedSweatF > 0);
  assert.ok(expectedSweatL < expectedSweatF);

  const expectedVentL = expectedVentilation(
    l1.thermoregulation.coreTemperatureC,
    lutealOffset,
    l1.bloodOxygen,
  );
  const expectedVentF = expectedVentilation(
    f1.thermoregulation.coreTemperatureC,
    0,
    f1.bloodOxygen,
  );
  assertClose(l2.lungsVentilation.ventilationMlMin, expectedVentL, 'luteal ventilation formula', 1e-5);
  assertClose(f2.lungsVentilation.ventilationMlMin, expectedVentF, 'follicular ventilation formula', 1e-5);
  assert.ok(expectedVentF > 6000.05);
  assert.ok(expectedVentL < expectedVentF);
});

test('cycle suppression and wrap-around keep the luteal offset bounded and far below the cap', async (t) => {
  const suppressed = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 23.1, progesteroneNmolL: 2.7475, phase: 'luteal', cycleSuppression: 0.95 },
      thermoregulation: { coreTemperatureC: 37 },
    },
  });
  const s1 = await suppressed.advance();
  assertClose(
    s1.thermoregulation.lutealSetpointOffsetC,
    expectedLutealOffset(2.7475),
    'suppressed P4 maps through the same formula',
  );
  assert.ok(s1.thermoregulation.lutealSetpointOffsetC > 0 && s1.thermoregulation.lutealSetpointOffsetC < 0.02);
  for (let round = 2; round <= 3; round += 1) {
    const parts = await suppressed.advance();
    assert.ok(parts.thermoregulation.lutealSetpointOffsetC >= 0);
    assert.ok(parts.thermoregulation.lutealSetpointOffsetC < 0.02);
  }

  const wrapped = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 29.29, progesteroneNmolL: 1.27, phase: 'follicular', cycleSuppression: 0 },
      thermoregulation: { coreTemperatureC: 37 },
    },
  });
  let previous = wrapped.parts();
  for (let round = 1; round <= 30; round += 1) {
    const parts = await wrapped.advance();
    verifyHeatRound(previous, parts, `wrap round ${round}`);
    const offset = parts.thermoregulation.lutealSetpointOffsetC;
    assert.ok(Number.isFinite(offset) && offset >= 0 && offset <= LUTEAL_MAX_OFFSET_C);
    assert.ok(parts.ovaries.cycleDay >= 0 && parts.ovaries.cycleDay < 29.3);
    previous = parts;
  }
  assert.ok(wrapped.parts().ovaries.cycleDay < 1, 'saved cycle wrapped into the next cycle');
});

test('fever and luteal channels stay separate while downstream thresholds add both offsets once each', async (t) => {
  const combinedSeed = {
    ovaries: { cycleDay: 23.1, progesteroneNmolL: 11, phase: 'luteal' },
    thermoregulation: { coreTemperatureC: 38.5 },
  };
  const combined = await start(t, { manifest: femaleManifestPath, parts: combinedSeed });
  const highP4 = await start(t, { manifest: femaleManifestPath, parts: combinedSeed });
  const lowP4 = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 5, progesteroneNmolL: 0.64, phase: 'follicular' },
      thermoregulation: { coreTemperatureC: 38.5 },
    },
  });
  const action = { id: 'fever-chan', type: 'set_inflammation', severity: 0.5 };
  await postAction(combined, action);
  await postAction(highP4, action);
  await postAction(lowP4, action);

  const rounds = [];
  const highRounds = [];
  const lowRounds = [];
  let previous = combined.parts();
  for (let round = 1; round <= 4; round += 1) {
    const parts = await combined.advance();
    verifyHeatRound(previous, parts, `combined round ${round}`);
    rounds.push(parts);
    previous = parts;
    highRounds.push(await highP4.advance());
    lowRounds.push(await lowP4.advance());
  }

  assertClose(rounds[0].thermoregulation.lutealSetpointOffsetC, expectedLutealOffset(11), 'round 1 luteal from seed P4');
  assert.equal(rounds[0].thermoregulation.feverSetpointOffsetC, 0, 'round 1 fever adoption is still zero');
  for (let index = 1; index < rounds.length; index += 1) {
    const current = rounds[index];
    const prior = rounds[index - 1];
    assert.equal(
      current.thermoregulation.feverSetpointOffsetC,
      prior.feverDrive.setpointOffsetC,
      `fever adoption follows prior-round publication round ${index + 1}`,
    );
    assertClose(
      current.thermoregulation.lutealSetpointOffsetC,
      expectedLutealOffset(prior.ovaries.progesteroneNmolL),
      `luteal offset follows prior-round ovaries.progesteroneNmolL round ${index + 1}`,
    );
    assertChannelSum(current, `combined round ${index + 1}`);
    assertFeverFieldsBounded(current, `combined round ${index + 1}`);
  }
  for (let index = 0; index < rounds.length; index += 1) {
    assert.deepEqual(rounds[index].feverDrive, highRounds[index].feverDrive, `fever drive independent of P4 round ${index + 1}`);
    assert.deepEqual(rounds[index].feverDrive, lowRounds[index].feverDrive, `fever drive independent of low P4 round ${index + 1}`);
    assert.equal(
      rounds[index].thermoregulation.feverSetpointOffsetC,
      highRounds[index].thermoregulation.feverSetpointOffsetC,
      `fever adoption independent of P4 round ${index + 1}`,
    );
    assert.equal(
      rounds[index].thermoregulation.feverSetpointOffsetC,
      lowRounds[index].thermoregulation.feverSetpointOffsetC,
      `fever adoption independent of low P4 round ${index + 1}`,
    );
    assert.ok(
      highRounds[index].thermoregulation.lutealSetpointOffsetC > lowRounds[index].thermoregulation.lutealSetpointOffsetC,
      `high P4 luteal offset dominates low P4 round ${index + 1}`,
    );
    assert.equal(lowRounds[index].thermoregulation.lutealSetpointOffsetC, 0);
  }

  for (const roundNumber of [2, 3, 4]) {
    const state = rounds[roundNumber - 2];
    const thermo = state.thermoregulation;
    const totalOffset = thermo.feverSetpointOffsetC + thermo.lutealSetpointOffsetC;
    assert.equal(thermo.setpointC, 37, `formula round ${roundNumber}: baseline setpoint`);
    assert.ok(thermo.lutealSetpointOffsetC > 0.1, `formula round ${roundNumber}: luteal offset active`);
    if (roundNumber >= 3) {
      assert.ok(thermo.feverSetpointOffsetC > 0, `formula round ${roundNumber}: fever offset active`);
    }
    const actual = rounds[roundNumber - 1];
    const interoception = expectedInteroception(thermo.coreTemperatureC, totalOffset);
    assertClose(actual.interoception.heatMm, interoception.heatMm, `formula round ${roundNumber}: heatMm`, 1e-6);
    assertClose(actual.interoception.coldMm, interoception.coldMm, `formula round ${roundNumber}: coldMm`, 1e-6);
    assert.ok(actual.interoception.heatMm > 0 && actual.interoception.heatMm < 95);
    assertClose(
      actual.skin.sweatRequestMl,
      expectedSweatRequest(thermo.coreTemperatureC, totalOffset),
      `formula round ${roundNumber}: sweatRequest`,
      1e-6,
    );
    assert.ok(actual.skin.sweatRequestMl > 0 && actual.skin.sweatRequestMl < 14.5);
    assertClose(
      actual.lungsVentilation.ventilationMlMin,
      expectedVentilation(thermo.coreTemperatureC, totalOffset, state.bloodOxygen),
      `formula round ${roundNumber}: ventilation`,
      1e-5,
    );
    assert.ok(actual.lungsVentilation.ventilationMlMin > 6000.05 && actual.lungsVentilation.ventilationMlMin < 59000);
  }
});

test('male and afebrile female bodies keep the fever and luteal channels at zero or provider-only', async (t) => {
  const male = await start(t, { manifest: maleManifestPath, parts: { thermoregulation: { coreTemperatureC: 37 } } });
  await postAction(male, { id: 'male-fever', type: 'set_inflammation', severity: 0.4, durationMin: 60 });
  const m1 = await male.advance();
  assert.equal(m1.thermoregulation.lutealSetpointOffsetC, 0, 'male body has no ovaries part');
  assert.equal(m1.thermoregulation.feverSetpointOffsetC, 0, 'male fever still waits one round');
  const m2 = await male.advance();
  assert.equal(m2.thermoregulation.lutealSetpointOffsetC, 0, 'male luteal stays zero');
  assert.equal(m2.thermoregulation.feverSetpointOffsetC, m1.feverDrive.setpointOffsetC);
  assert.ok(m2.thermoregulation.feverSetpointOffsetC > 0);
  assertChannelSum(m2, 'male fever round 2');

  const female = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 23.1, progesteroneNmolL: 39.75, phase: 'luteal' },
      thermoregulation: { coreTemperatureC: 37 },
    },
  });
  const f1 = await female.advance();
  const f2 = await female.advance();
  for (const [index, parts] of [f1, f2].entries()) {
    assert.equal(parts.thermoregulation.feverSetpointOffsetC, 0, `afebrile female fever round ${index + 1}`);
    assert.equal(parts.feverDrive.setpointOffsetC, 0, `afebrile female provider round ${index + 1}`);
    assertChannelSum(parts, `afebrile female round ${index + 1}`);
  }
  assertClose(f1.thermoregulation.lutealSetpointOffsetC, LUTEAL_MAX_OFFSET_C, 'luteal seed maps to the cap');
  assert.ok(f2.thermoregulation.lutealSetpointOffsetC > 0.25);
  assertClose(
    f2.thermoregulation.effectiveSetpointC,
    37 + f2.thermoregulation.lutealSetpointOffsetC,
    'afebrile female effective carries only the luteal channel',
  );
});

test('legacy checkpoints drop saved fever offsets, apply the luteal channel without a provider, and catch up through a real fever publication', async (t) => {
  const rootNoProvider = writeVariantManifest(t, 'no-fever-root', (entry) => entry === feverDriveScript);
  const removedRoot = await start(t, {
    manifest: rootNoProvider,
    seed: seedFrom({
      parts: {
        thermoregulation: {
          coreTemperatureC: 38.1,
          setpointC: 37,
          feverSetpointOffsetC: 2,
          effectiveSetpointC: 39,
        },
        skin: { sweatRequestMl: 0, sweatVolumeMl: 1.75 },
      },
    }),
  });
  const beforeRoot = removedRoot.parts();
  assert.equal(beforeRoot.feverDrive, undefined, 'provider part is not mounted');
  const removed = await removedRoot.advance();
  const removedBalance = verifyHeatRound(beforeRoot, removed, 'removed provider round 1');
  assert.equal(removed.feverDrive, undefined);
  assert.equal(removed.thermoregulation.feverSetpointOffsetC, 0, 'legacy saved fever offset dropped');
  assert.equal(removed.thermoregulation.lutealSetpointOffsetC, 0);
  assert.equal(removed.thermoregulation.setpointC, 37);
  assert.equal(removed.thermoregulation.effectiveSetpointC, 37);
  assert.equal(removedBalance.coreTemperatureStartC, 38.1);
  assert.equal(removedBalance.paidSweatMl, 1.75);
  assert.notEqual(removed.thermoregulation.coreTemperatureC, 37);

  const femaleNoProvider = writeVariantManifest(t, 'no-fever-female', (entry) => entry === feverDriveScript, femaleManifestPath);
  const removedFemale = await start(t, {
    manifest: femaleNoProvider,
    seed: seedFrom({
      parts: {
        ovaries: { cycleDay: 23.1, progesteroneNmolL: 39.75, phase: 'luteal' },
        thermoregulation: { coreTemperatureC: 37 },
      },
    }),
  });
  const beforeFemale = removedFemale.parts();
  assert.equal(beforeFemale.feverDrive, undefined, 'female provider part is not mounted');
  const f1 = await removedFemale.advance();
  verifyHeatRound(beforeFemale, f1, 'female removed provider round 1');
  assert.equal(f1.feverDrive, undefined);
  assert.equal(f1.thermoregulation.feverSetpointOffsetC, 0);
  assertClose(f1.thermoregulation.lutealSetpointOffsetC, LUTEAL_MAX_OFFSET_C, 'luteal from saved P4 without provider');
  assertClose(f1.thermoregulation.effectiveSetpointC, 37 + LUTEAL_MAX_OFFSET_C, 'effective with luteal only');
  assert.equal(f1.thermoregulation.setpointC, 37);

  const caughtBody = await start(t, {
    seed: seedFrom({
      wallTimeMs: fixedStart - roundMs,
      simulatedSeconds: 0,
      parts: {
        feverDrive: {
          inflammationSeverity: 1,
          inflammationRemainingMin: 0,
          pyrogenicDrive: 0.5,
          setpointOffsetC: 0.75,
        },
        thermoregulation: {
          coreTemperatureC: 38.1,
          setpointC: 37,
          feverSetpointOffsetC: 2,
          effectiveSetpointC: 39,
        },
      },
    }),
    catchUpMinutes: 1,
  });
  assert.equal(caughtBody.state().startup?.caughtUpSeconds, 60);
  const caught = caughtBody.parts();
  const expectedCaughtDrive = 1 + (0.5 - 1) * Math.pow(2, -1 / RISE_HALF_TIME_MIN);
  assert.equal(caught.feverDrive.inflammationSeverity, 1, 'saved severity 1 with no timer stays sustained');
  assert.equal(caught.feverDrive.inflammationRemainingMin, 0);
  assertClose(caught.feverDrive.pyrogenicDrive, expectedCaughtDrive, 'catch-up advances the saved drive once');
  assertClose(caught.feverDrive.setpointOffsetC, MAX_FEVER_OFFSET_C * expectedCaughtDrive, 'catch-up publishes the advanced offset');
  assert.equal(caught.thermoregulation.feverSetpointOffsetC, 0, 'catch-up round 1 has no prior committed publication');
  assert.equal(caught.thermoregulation.lutealSetpointOffsetC, 0);
  assert.equal(caught.thermoregulation.setpointC, 37);
  assert.equal(caught.thermoregulation.effectiveSetpointC, 37);
  const caughtBalance = caught.thermoregulation.heatBalance;
  assert.equal(caughtBalance.coreTemperatureStartC, 38.1);
  assert.equal(caughtBalance.effectiveSetpointC, 37);
  assert.equal(caughtBalance.clamped, false);
  assertClose(
    caught.thermoregulation.coreTemperatureC,
    38.1 + caughtBalance.netHeatKcal / caughtBalance.heatCapacityKcalPerC,
    'catch-up heat integration',
    1e-9,
  );

  const after = await caughtBody.advance();
  verifyHeatRound(caught, after, 'post-catch-up round');
  assert.equal(after.thermoregulation.feverSetpointOffsetC, caught.feverDrive.setpointOffsetC, 'next round adopts the catch-up publication');
  assertClose(
    after.thermoregulation.effectiveSetpointC,
    37 + after.thermoregulation.feverSetpointOffsetC,
    'effective after adoption',
    1e-12,
  );
  assert.equal(after.thermoregulation.lutealSetpointOffsetC, 0);
  assert.equal(after.thermoregulation.setpointC, 37);
});

test('temperature integration conserves heat and root, male and follicular bodies stay quiet at baseline', async (t) => {
  const seedParts = { thermoregulation: { coreTemperatureC: 37 } };
  const rootBody = await start(t, { parts: seedParts });
  const maleBody = await start(t, { manifest: maleManifestPath, parts: seedParts });
  const follicularBody = await start(t, {
    manifest: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 5, progesteroneNmolL: 0.64, phase: 'follicular' },
      thermoregulation: { coreTemperatureC: 37 },
    },
  });
  const bodies = [rootBody, maleBody, follicularBody];
  let previous = bodies.map((body) => body.parts());
  for (let round = 1; round <= 10; round += 1) {
    for (const [index, body] of bodies.entries()) {
      const current = await body.advance();
      verifyHeatRound(previous[index], current, `quiet round ${round}`);
      const thermo = current.thermoregulation;
      assert.equal(thermo.lutealSetpointOffsetC, 0, `quiet round ${round}: luteal zero`);
      assert.equal(thermo.feverSetpointOffsetC, 0, `quiet round ${round}: fever zero`);
      assert.equal(thermo.setpointC, 37, `quiet round ${round}: baseline setpoint`);
      assert.equal(thermo.effectiveSetpointC, 37, `quiet round ${round}: effective unchanged`);
      assertChannelSum(current, `quiet round ${round}`);
      assertFeverFieldsBounded(current, `quiet round ${round}`);
      assertJsonValue(thermo);
      assert.deepEqual(current.feverDrive, {
        inflammationSeverity: 0,
        inflammationRemainingMin: 0,
        pyrogenicDrive: 0,
        setpointOffsetC: 0,
      });
      previous[index] = current;
    }
    const [rootRound, maleRound, follicularRound] = previous;
    assertClose(
      rootRound.thermoregulation.coreTemperatureC,
      maleRound.thermoregulation.coreTemperatureC,
      `root vs male core round ${round}`,
      1e-12,
    );
    assertClose(
      rootRound.thermoregulation.coreTemperatureC,
      follicularRound.thermoregulation.coreTemperatureC,
      `root vs follicular core round ${round}`,
      1e-12,
    );
  }
});
