import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { createBody } from '../gateway/creation.js';
import { startGateway } from '../gateway.js';
import { heartbeat as produceRenalGlucose } from '../organs/human-organs/kidney/gluconeogenesis.ts';
import {
  ROUND_SECONDS,
  ROUNDS_PER_DAY,
  TOTAL_ROUNDS,
  assertEventSettledOnce,
  buildIntegratedSchedule,
  eventsDueForSubmission,
} from '../test-support/integrated-body-schedule.mjs';
import { createClock, repoRoot } from './verify-integrated-body.mjs';

// 仿真对照的排乳日程，以分钟为单位。
const expressionIntervalMin = 240;
const expressionDurationMin = 15;
const tolerance = 1e-6;

function writeCreationFile(workDir) {
  const female = JSON.parse(readFileSync(join(repoRoot, 'body-modules.female.json'), 'utf8'));
  const toCreationPath = (entry) => relative(workDir, resolve(repoRoot, entry));
  const creationPath = join(workDir, 'body-create.json');
  writeFileSync(creationPath, JSON.stringify({
    ...female,
    scripts: female.scripts.map((entry) => typeof entry === 'string'
      ? toCreationPath(entry)
      : { ...entry, path: toCreationPath(entry.path) }),
    startupScripts: (female.startupScripts ?? []).map(toCreationPath),
    nsfwLactation: true,
    nsfwSexual: false,
    profile: { timezoneOffsetMin: 480, lactating: true },
  }));
  return creationPath;
}

function waterInBodyMl(parts) {
  return parts.stomach.waterVolumeMl + parts.smallIntestine.waterVolumeMl
    + parts.colon.residueWaterMl + parts.bodyFluid.waterVolumeMl + parts.bladder.volumeMl;
}

function renalGlucoseInG(previousParts) {
  // 肾产糖转移后字段在快照中已归零，用同一个模块计算这笔轮初流量。
  let outputG = 0;
  produceRenalGlucose({
    read: (part) => previousParts[part],
    dt: ROUND_SECONDS,
    write() {},
    transfer(_fromPart, _fromField, _toPart, _toField, amount) { outputG = amount; },
  });
  return outputG;
}

function recordBalances(initial, previous, parts, totals, maxResiduals, round) {
  const mammary = parts.mammaryGlands;
  totals.waterDeliveredMl += parts.stomach.deliveredWaterMl;
  totals.waterOutMl += parts.bladder.voidedMl + parts.skin.sweatVolumeMl
    + parts.lungs.respiratoryWaterLossMl + parts.uterus.bleedingMl + mammary.milkMl;
  totals.milkProducedMl += mammary.milkMl;
  totals.milkEjectedMl += mammary.ejectedMilkMl;
  totals.lactoseG += mammary.lactoseG;

  const waterDifference = waterInBodyMl(parts) - waterInBodyMl(initial);
  const milkDifference = mammary.storedMilkMl + mammary.milkMl
    - initial.mammaryGlands.storedMilkMl - initial.mammaryGlands.milkMl;
  const glucoseInG = parts.smallIntestine.absorbedCarbohydrateG + parts.liver.outputG
    + renalGlucoseInG(previous);
  const glucoseOutG = parts.glucose.disposedGlucoseG + parts.liver.storageG
    + parts.muscleGlucose.uptakeG + parts.kidneyGlucose.excretedGlucoseG + mammary.lactoseG;
  const glucoseDifference = parts.glucose.glucoseMassG - previous.glucose.glucoseMassG;
  const residuals = {
    waterMl: waterDifference + totals.waterOutMl - totals.waterDeliveredMl,
    milkMl: milkDifference + totals.milkEjectedMl - totals.milkProducedMl,
    glucoseG: glucoseDifference + glucoseOutG - glucoseInG,
  };
  for (const [name, residual] of Object.entries(residuals)) {
    const absolute = Math.abs(residual);
    assert.ok(absolute <= tolerance, `round ${round}: ${name} balance residual ${residual}`);
    maxResiduals[name] = Math.max(maxResiduals[name], absolute);
  }
}

async function runArm({ creationPath, statePath, express, schedule }) {
  const clock = createClock();
  await createBody({ creationPath, statePath, now: clock.now });
  function boot() {
    return startGateway({
      manifestPath: null, statePath, port: 0, autoTick: false,
      heartbeatIntervalMs: ROUND_SECONDS * 1000, now: clock.now,
    });
  }

  let gateway = boot();
  try {
    await gateway.ready;
    const initial = gateway.getState().parts;
    assert.equal(initial.mammaryGlands.lactating, true);
    let previous = initial;
    let firstDeclineMinute = null;
    let ejections = 0;
    let restoredPending = false;
    let awaitingEjection = null;
    const expressions = [];
    const daily = [];
    const totals = {
      waterDeliveredMl: 0, waterOutMl: 0, milkProducedMl: 0, milkEjectedMl: 0, lactoseG: 0,
    };
    const maxResiduals = { waterMl: 0, milkMl: 0, glucoseG: 0 };

    for (let round = 1; round <= TOTAL_ROUNDS; round++) {
      const startSeconds = (round - 1) * ROUND_SECONDS;
      const events = eventsDueForSubmission(schedule, startSeconds);
      let expression;
      if (express && (round - 1) % expressionIntervalMin === 0) {
        assert.equal(awaitingEjection, null, 'previous session must have ejected');
        expression = {
          id: `express-${round}`, atMin: round,
          action: { type: 'express_milk', durationMin: expressionDurationMin, bilateral: true },
        };
        expressions.push(expression);
        events.push(expression);
        awaitingEjection = expression.id;
      }
      for (const event of events) {
        const response = gateway.submitAction({ id: event.id, ...event.action });
        assert.equal(response.statusCode, 202, `submit ${event.id}: ${JSON.stringify(response.body)}`);
      }

      clock.advanceMinute();
      assert.deepEqual(await gateway.tick(), { ran: true, failed: false }, `round ${round} committed`);
      const snapshot = gateway.getState();
      assert.equal(snapshot.simulatedSeconds, round * ROUND_SECONDS);
      assert.equal(gateway.getHealth().wallTimeMs, clock.now());
      const parts = snapshot.parts;
      const mammary = parts.mammaryGlands;
      recordBalances(initial, previous, parts, totals, maxResiduals, round);
      if (mammary.ejectedMilkMl > 0) {
        assert.ok(awaitingEjection, `round ${round}: ejection requires a new session`);
        assert.equal(mammary.pendingEjections.length, 0);
        awaitingEjection = null;
        ejections += 1;
      }
      if (firstDeclineMinute === null && mammary.inductionProgress < initial.mammaryGlands.inductionProgress) {
        firstDeclineMinute = round;
      }
      if (round % ROUNDS_PER_DAY === 0) {
        daily.push({
          simulatedHours: snapshot.simulatedSeconds / 3600,
          storedMilkMl: mammary.storedMilkMl,
          cumulativeMilkProducedMl: totals.milkProducedMl,
          cumulativeMilkEjectedMl: totals.milkEjectedMl,
          cumulativeLactoseG: totals.lactoseG,
          fullnessMm: mammary.fullnessMm,
          inductionProgress: mammary.inductionProgress,
        });
      }

      if (expression && round === 1) {
        assert.equal(mammary.pendingEjections.length, 1);
        assert.equal(mammary.ejectedMilkMl, 0);
        await gateway.stop();
        gateway = boot();
        await gateway.ready;
        assert.deepEqual(gateway.getState().parts.mammaryGlands, mammary);
        const retry = gateway.submitAction({ id: expression.id, ...expression.action });
        assert.equal(retry.statusCode, 200);
        assert.equal(retry.body.status, 'applied');
        restoredPending = true;
      }

      previous = parts;
    }

    for (const event of schedule.concat(expressions)) {
      assertEventSettledOnce(gateway.getReceipt(event.id), event);
    }
    assert.equal(awaitingEjection, null);
    assert.equal(previous.mammaryGlands.pendingEjections.length, 0);
    assert.equal(ejections, expressions.length, 'each scheduled expression ejects exactly once');
    return { initial, daily, totals, maxResiduals, ejections, restoredPending, firstDeclineMinute };
  } finally {
    await gateway.stop();
  }
}

const scratchRoot = join(tmpdir(), 'dsh-body');
mkdirSync(scratchRoot, { recursive: true });
const workDir = mkdtempSync(join(scratchRoot, 'lactation-replay.'));
try {
  const creationPath = writeCreationFile(workDir);
  const schedule = buildIntegratedSchedule();
  const { initial: maintenanceInitial, ...maintenance } = await runArm({
    creationPath, statePath: join(workDir, 'maintenance', 'body-state.json'), express: true, schedule,
  });
  const { initial: cessationInitial, ...cessation } = await runArm({
    creationPath, statePath: join(workDir, 'cessation', 'body-state.json'), express: false, schedule,
  });
  assert.deepEqual(maintenanceInitial, cessationInitial);
  assert.equal(maintenance.totals.waterDeliveredMl, cessation.totals.waterDeliveredMl);
  assert.equal(maintenance.restoredPending, true);
  assert.equal(maintenance.firstDeclineMinute, null);
  assert.ok(cessation.firstDeclineMinute !== null, 'cessation must begin involution');
  assert.ok(maintenance.totals.milkProducedMl > cessation.totals.milkProducedMl);
  assert.ok(maintenance.totals.lactoseG > cessation.totals.lactoseG);
  assert.ok(maintenance.daily.at(-1).fullnessMm < cessation.daily.at(-1).fullnessMm);
  process.stdout.write(`${JSON.stringify({ maintenance, cessation }, null, 2)}\n`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
