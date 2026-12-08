import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { createRecordedNutrition, readKnownLactoseG } from '../lib/intake.ts';
import { checkpoint } from '../test-support/harness.mjs';
import { createBodyTools } from '../tools.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const START_MS = Date.parse('2026-12-08T08:00:00+08:00');

function fakeExec(sessionId = 'sess-lactose', callId = 'call-1') {
  return {
    agent: { session: { id: sessionId } },
    callId,
    signal: new AbortController().signal,
  };
}

function lactoseMassTotal(parts) {
  const queueRemaining = (parts.stomach.mealQueue ?? []).reduce(
    (sum, item) => sum + (item.remainingLactoseG ?? 0),
    0,
  );
  return queueRemaining
    + parts.stomach.lactoseG
    + parts.smallIntestine.lactoseG
    + parts.smallIntestine.digestedLactoseTotalG
    + parts.colon.unabsorbedLactoseG
    + parts.colon.fermentedLactoseTotalG;
}

async function launchBody(t, { parameters = {}, statePath: existingPath } = {}) {
  const ownDir = existingPath ? null : mkdtempSync(join(tmpdir(), 'dsh-lactose-'));
  const statePath = existingPath ?? join(ownDir, 'body-state.json');
  if (!existingPath) {
    const seed = {
      ...checkpoint({ wallTimeMs: START_MS, simulatedSeconds: 0, profile: { timezoneOffsetMin: 480 } }),
      parameters,
    };
    writeFileSync(statePath, JSON.stringify(seed));
  }
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const gateway = startGateway({
    manifestPath: join(root, 'body-modules.json'),
    statePath,
    port: 0,
    autoTick: false,
    now: () => START_MS,
    requireBinding: false,
  });
  t.after(async () => {
    await gateway.stop();
    if (ownDir) rmSync(ownDir, { recursive: true, force: true });
  });
  await gateway.ready;
  return { gateway, statePath, tools: createBodyTools(gateway) };
}

async function runMilkTrajectory(t, { parameters = {}, actionArgs, rounds = 480 } = {}) {
  const { gateway, tools } = await launchBody(t, { parameters });
  const res = await tools.body_act.execute(actionArgs, fakeExec('sess-lact', 'dose'));
  assert.equal(res.ok, true);
  assert.equal(res.statusCode, 202);

  let earlyPeakBloating = 0;
  let earlyPeakBorborygmi = 0;
  let peakBloating = 0;
  let peakBorborygmi = 0;
  let peakDiscomfort = 0;
  let peakGasLoad = 0;
  let peakRound = 0;
  let peakBodyStateBowel = null;
  let peakBodyStateDiscomfort = null;

  for (let round = 1; round <= rounds; round += 1) {
    await gateway.tick();
    const parts = gateway.getState().parts;
    const { bloatingMm, borborygmiMm, discomfortMm, lactoseGasLoadG } = parts.colon;
    if (round <= 15) {
      earlyPeakBloating = Math.max(earlyPeakBloating, bloatingMm);
      earlyPeakBorborygmi = Math.max(earlyPeakBorborygmi, borborygmiMm);
    }
    if (bloatingMm > peakBloating) {
      peakBloating = bloatingMm;
      peakRound = round;
      peakBodyStateBowel = await tools.body_state.execute({ focus: 'bowel' }, fakeExec('sess-lact', `bs-b-${round}`));
      peakBodyStateDiscomfort = await tools.body_state.execute(
        { focus: 'discomfort' },
        fakeExec('sess-lact', `bs-d-${round}`),
      );
    }
    peakBorborygmi = Math.max(peakBorborygmi, borborygmiMm);
    peakDiscomfort = Math.max(peakDiscomfort, discomfortMm);
    peakGasLoad = Math.max(peakGasLoad, lactoseGasLoadG);
  }

  return {
    finalParts: gateway.getState().parts,
    earlyPeakBloating,
    earlyPeakBorborygmi,
    peakBloating,
    peakBorborygmi,
    peakDiscomfort,
    peakGasLoad,
    peakRound,
    peakBodyStateBowel,
    peakBodyStateDiscomfort,
  };
}

test('lactose parameters are explicitly marked design with null source', () => {
  const intestineRaw = JSON.parse(readFileSync(
    new URL('../organs/human-organs/small-intestine/water-absorption.parameters.json', import.meta.url),
    'utf8',
  ));
  const colonRaw = JSON.parse(readFileSync(
    new URL('../organs/human-organs/colon/colon.parameters.json', import.meta.url),
    'utf8',
  ));
  const byId = Object.fromEntries(
    [...intestineRaw.parameters, ...colonRaw.parameters].map((p) => [p.id, p]),
  );
  for (const id of [
    'smallIntestine.lactoseTransit.halfTimeMin',
    'smallIntestine.lactoseDigestionFraction',
    'smallIntestine.lactoseDigestionCapacityGPerMin',
    'colon.lactoseFermentationRatePerMin',
    'colon.lactoseGasClearanceRatePerMin',
    'colon.lactoseSymptomThresholdG',
    'colon.lactoseSymptomReferenceG',
    'colon.lactoseSymptomSensitivity',
  ]) {
    assert.ok(byId[id], `${id} must exist`);
    assert.equal(byId[id].status, 'design', `${id} must be design`);
    assert.equal(byId[id].source, null, `${id} must have source null`);
  }
});

test('unknown, estimated, or omitted lactose never enters the lactose chain or fabricates symptoms', async (t) => {
  const unknownAction = {
    type: 'drink',
    volumeMl: 250,
    energyKcal: 157,
    carbohydrateG: 12.4,
    recordedNutrition: createRecordedNutrition({
      source: 'direct',
      fields: {
        energyKcal: { value: 157, status: 'known' },
        carbohydrateG: { value: 12.4, status: 'known' },
        lactoseG: { value: null, status: 'unknown' },
      },
    }),
  };
  const estimatedAction = {
    type: 'drink',
    volumeMl: 250,
    energyKcal: 157,
    carbohydrateG: 12.4,
    recordedNutrition: createRecordedNutrition({
      source: 'llm',
      fields: {
        energyKcal: { value: 157, status: 'estimated' },
        carbohydrateG: { value: 12.4, status: 'estimated' },
        lactoseG: { value: 12.4, status: 'estimated' },
      },
    }),
  };
  const bareLegacyAction = {
    type: 'drink',
    volumeMl: 250,
    energyKcal: 157,
    carbohydrateG: 12.4,
  };

  assert.equal(readKnownLactoseG(unknownAction), null);
  assert.equal(readKnownLactoseG(estimatedAction), null);
  assert.equal(readKnownLactoseG(bareLegacyAction), null);

  const severeParams = {
    'smallIntestine.lactoseDigestionFraction': 0.05,
    'smallIntestine.lactoseDigestionCapacityGPerMin': 0.01,
    'colon.lactoseSymptomSensitivity': 2,
  };

  for (const [label, actionArgs] of [
    ['unknown', unknownAction],
    ['estimated', estimatedAction],
    ['legacy-bare', bareLegacyAction],
  ]) {
    const run = await runMilkTrajectory(t, { parameters: severeParams, actionArgs, rounds: 180 });
    assert.equal(lactoseMassTotal(run.finalParts), 0, `${label}: zero lactose mass must enter chain`);
    assert.equal(run.peakBloating, 0, `${label}: zero bloating`);
    assert.equal(run.peakBorborygmi, 0, `${label}: zero borborygmi`);
    assert.equal(run.peakDiscomfort, 0, `${label}: zero colonic discomfort`);
  }
});

test('regular milk vs lactose-free milk shows delayed bloating/borborygmi and recovery in low-tolerance individual', async (t) => {
  const lowTolerance = {
    'smallIntestine.lactoseDigestionFraction': 0.2,
    'smallIntestine.lactoseDigestionCapacityGPerMin': 0.05,
    'colon.lactoseSymptomSensitivity': 1.0,
  };

  const regular = await runMilkTrajectory(t, {
    parameters: lowTolerance,
    actionArgs: { type: 'eat', presetId: 'breakfast_regular_milk' },
    rounds: 720,
  });
  const lactoseFree = await runMilkTrajectory(t, {
    parameters: lowTolerance,
    actionArgs: { type: 'eat', presetId: 'breakfast_lactose_free_milk' },
    rounds: 720,
  });

  // Lactose-free milk causes zero lactose transit and zero symptoms.
  assert.equal(lactoseMassTotal(lactoseFree.finalParts), 0);
  assert.equal(lactoseFree.peakBloating, 0);
  assert.equal(lactoseFree.peakBorborygmi, 0);
  assert.equal(lactoseFree.peakDiscomfort, 0);

  // Regular milk shows genuine delay (zero symptoms during first 15 min, peak well after 60 min).
  assert.equal(regular.earlyPeakBloating, 0);
  assert.equal(regular.earlyPeakBorborygmi, 0);
  assert.ok(regular.peakRound >= 60, `expected delayed bloating peak >= 60 min, got ${regular.peakRound}`);
  assert.ok(regular.peakBloating >= 35, `expected noticeable bloating, got ${regular.peakBloating}`);
  assert.ok(regular.peakBorborygmi >= 40, `expected noticeable borborygmi, got ${regular.peakBorborygmi}`);
  assert.ok(regular.peakDiscomfort > 0);

  // Qualitative body_state reports zero-digit bloating/borborygmi feelings at peak.
  assert.equal(/[\d０-９]/u.test(JSON.stringify(regular.peakBodyStateBowel)), false);
  assert.match(regular.peakBodyStateBowel.summary, /胀|肠鸣|咕噜/);
  assert.equal(/[\d０-９]/u.test(JSON.stringify(regular.peakBodyStateDiscomfort)), false);

  // Full recovery by 12 hours (720 min) while mass stays conserved at 12.4 g.
  assert.equal(regular.finalParts.colon.bloatingMm, 0);
  assert.equal(regular.finalParts.colon.borborygmiMm, 0);
  assert.equal(regular.finalParts.colon.discomfortMm, 0);
  assert.ok(
    Math.abs(lactoseMassTotal(regular.finalParts) - 12.4) < 1e-9,
    `expected exact 12.4 g conservation, got ${lactoseMassTotal(regular.finalParts)}`,
  );
});

test('same lactose dose separates digestion capacity (tolerance) from visceral symptom sensitivity', async (t) => {
  const actionArgs = { type: 'eat', presetId: 'breakfast_regular_milk' };

  const tolerant = await runMilkTrajectory(t, {
    parameters: {
      'smallIntestine.lactoseDigestionFraction': 0.95,
      'smallIntestine.lactoseDigestionCapacityGPerMin': 0.5,
      'colon.lactoseSymptomSensitivity': 1.0,
    },
    actionArgs,
    rounds: 360,
  });
  const lowTolLowSens = await runMilkTrajectory(t, {
    parameters: {
      'smallIntestine.lactoseDigestionFraction': 0.2,
      'smallIntestine.lactoseDigestionCapacityGPerMin': 0.05,
      'colon.lactoseSymptomSensitivity': 0.5,
    },
    actionArgs,
    rounds: 360,
  });
  const lowTolHighSens = await runMilkTrajectory(t, {
    parameters: {
      'smallIntestine.lactoseDigestionFraction': 0.2,
      'smallIntestine.lactoseDigestionCapacityGPerMin': 0.05,
      'colon.lactoseSymptomSensitivity': 1.6,
    },
    actionArgs,
    rounds: 360,
  });

  // High tolerance digests almost all lactose and avoids symptoms.
  assert.equal(tolerant.peakBloating, 0);
  assert.equal(tolerant.peakBorborygmi, 0);
  assert.ok(tolerant.finalParts.smallIntestine.digestedLactoseTotalG > lowTolLowSens.finalParts.smallIntestine.digestedLactoseTotalG * 3);
  assert.ok(lowTolLowSens.finalParts.colon.fermentedLactoseTotalG > tolerant.finalParts.colon.fermentedLactoseTotalG * 5);

  // Same digestion capacity + different sensitivity => identical mass kinetics, distinct symptom severity.
  assert.ok(
    Math.abs(lowTolLowSens.finalParts.colon.fermentedLactoseTotalG - lowTolHighSens.finalParts.colon.fermentedLactoseTotalG) < 1e-12,
  );
  assert.ok(
    Math.abs(lowTolLowSens.peakGasLoad - lowTolHighSens.peakGasLoad) < 1e-12,
  );
  assert.ok(lowTolHighSens.peakBloating > lowTolLowSens.peakBloating * 2);
  assert.ok(lowTolHighSens.peakBorborygmi > lowTolLowSens.peakBorborygmi * 2);
});

test('dose gradient produces monotonic colonic gas load and symptom peaks', async (t) => {
  const lowTolerance = {
    'smallIntestine.lactoseDigestionFraction': 0.2,
    'smallIntestine.lactoseDigestionCapacityGPerMin': 0.05,
    'colon.lactoseSymptomSensitivity': 1.0,
  };

  const zero = await runMilkTrajectory(t, {
    parameters: lowTolerance,
    actionArgs: { type: 'eat', presetId: 'breakfast_lactose_free_milk' },
    rounds: 360,
  });
  const half = await runMilkTrajectory(t, {
    parameters: lowTolerance,
    actionArgs: { type: 'eat', presetId: 'breakfast_regular_milk', portionScale: 0.5 },
    rounds: 360,
  });
  const full = await runMilkTrajectory(t, {
    parameters: lowTolerance,
    actionArgs: { type: 'eat', presetId: 'breakfast_regular_milk', portionScale: 1.0 },
    rounds: 360,
  });
  const double = await runMilkTrajectory(t, {
    parameters: lowTolerance,
    actionArgs: { type: 'eat', presetId: 'breakfast_regular_milk', portionScale: 2.0 },
    rounds: 360,
  });

  assert.equal(zero.peakGasLoad, 0);
  assert.ok(zero.peakGasLoad < half.peakGasLoad);
  assert.ok(half.peakGasLoad < full.peakGasLoad);
  assert.ok(full.peakGasLoad < double.peakGasLoad);

  assert.ok(zero.peakBloating < half.peakBloating);
  assert.ok(half.peakBloating < full.peakBloating);
  assert.ok(full.peakBloating < double.peakBloating);

  assert.ok(zero.peakBorborygmi < half.peakBorborygmi);
  assert.ok(half.peakBorborygmi < full.peakBorborygmi);
  assert.ok(full.peakBorborygmi < double.peakBorborygmi);

  assert.ok(Math.abs(lactoseMassTotal(half.finalParts) - 6.2) < 1e-9);
  assert.ok(Math.abs(lactoseMassTotal(full.finalParts) - 12.4) < 1e-9);
  assert.ok(Math.abs(lactoseMassTotal(double.finalParts) - 24.8) < 1e-9);
});

test('mid-run restart preserves lactose transit, symptoms, and exact mass conservation', async (t) => {
  const params = {
    'smallIntestine.lactoseDigestionFraction': 0.2,
    'smallIntestine.lactoseDigestionCapacityGPerMin': 0.05,
    'colon.lactoseSymptomSensitivity': 1.0,
  };

  // Continuous 240-round baseline.
  const continuous = await launchBody(t, { parameters: params });
  await continuous.tools.body_act.execute(
    { type: 'eat', presetId: 'breakfast_regular_milk' },
    fakeExec('sess-cont', 'dose-1'),
  );
  for (let round = 1; round <= 240; round += 1) {
    await continuous.gateway.tick();
    if ([1, 3, 10, 30, 60, 120, 240].includes(round)) {
      const total = lactoseMassTotal(continuous.gateway.getState().parts);
      assert.ok(Math.abs(total - 12.4) < 1e-9, `round ${round} mass drift: ${total}`);
    }
  }

  // Split run: stop mid-transit at round 30 (while lactose spans stomach, smallIntestine, and colon) and resume.
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lactose-restart-'));
  const statePath = join(dir, 'body-state.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({ wallTimeMs: START_MS, simulatedSeconds: 0, profile: { timezoneOffsetMin: 480 } }),
    parameters: params,
  }));

  const phase1 = await launchBody(t, { statePath });
  await phase1.tools.body_act.execute(
    { type: 'eat', presetId: 'breakfast_regular_milk' },
    fakeExec('sess-cont', 'dose-1'),
  );
  for (let round = 1; round <= 30; round += 1) {
    await phase1.gateway.tick();
  }
  const midParts = phase1.gateway.getState().parts;
  assert.ok(midParts.stomach.lactoseG > 0, 'stomach should still hold lactose at restart');
  assert.ok(midParts.smallIntestine.lactoseG > 0, 'smallIntestine should hold lactose at restart');
  assert.ok(midParts.colon.unabsorbedLactoseG > 0, 'colon should already hold unabsorbed lactose at restart');
  assert.ok(Math.abs(lactoseMassTotal(midParts) - 12.4) < 1e-9);
  await phase1.gateway.stop();

  const phase2 = await launchBody(t, { statePath });
  for (let round = 31; round <= 240; round += 1) {
    await phase2.gateway.tick();
  }

  const contParts = continuous.gateway.getState().parts;
  const splitParts = phase2.gateway.getState().parts;
  for (const partId of ['stomach', 'smallIntestine', 'colon', 'interoception']) {
    assert.deepEqual(splitParts[partId], contParts[partId], `restart mismatch on ${partId}`);
  }
  assert.ok(Math.abs(lactoseMassTotal(splitParts) - 12.4) < 1e-9);
});
