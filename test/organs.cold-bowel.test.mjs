import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { createBody } from '../gateway/creation.js';
import { applyOperations, createFieldRegistry } from '../gateway/operations.js';
import { assertJsonValue } from '../json-safe.js';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';
import { buildControlCreationSpec } from '../tools/verify-m6-insulin-response.mjs';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/colon/colon.ts';

// 冷刺激系数（design，与 colon.parameters.json 对齐；除特征门与敏感度用例外，
// 测试只依赖这些默认值的算术，不读参数文件本身）。
const K_ACCUM = 0.03;
const K_REWARM = 0.1;
const URGENCY_GAIN = 0.5;
const DISCOMFORT_GAIN = 0.4;
const RECLAIM_SUPPRESS = 0.8;
const WATERINESS_RATIO_REF = 4;
const RECLAIM_RATE = 0.01;

const bodyFluid = { waterVolumeMl: 30000 };

function clampMm(value) {
  return Math.min(100, Math.max(0, value));
}

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

function round(state, actions = [], { dt = 60, fluid = bodyFluid, thermo = undefined } = {}) {
  let written;
  const transfers = [];
  heartbeat({
    read: (partId) => {
      if (partId === 'colon') return state;
      if (partId === 'bodyFluid') return fluid;
      if (partId === 'thermoregulation') return thermo;
      return undefined;
    },
    actions,
    dt,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
    transfer: (...args) => transfers.push(args),
  });
  return { written, transfers };
}

function thermoWithCold(coldMm) {
  return {
    coreTemperatureC: 37,
    setpointC: 37,
    feverSetpointOffsetC: 0,
    effectiveSetpointC: 37,
    heatBalance: null,
    regionalThermal: {
      abdomen: { coldMm, heatMm: 0 },
    },
  };
}

function runRounds(state, rounds, { coldMm = 0, dt = 60 } = {}) {
  let current = state;
  const written = [];
  for (let i = 0; i < rounds; i += 1) {
    const { written: next } = round(current, [], {
      dt,
      thermo: coldMm > 0 ? thermoWithCold(coldMm) : undefined,
    });
    written.push(next);
    current = next;
  }
  return { final: current, written };
}

function suppressionFactor(stimulusMm) {
  return 1 - RECLAIM_SUPPRESS * (clampMm(stimulusMm) / 100);
}

test('the module contract declares the cold-bowel fields and keeps the defecate action', () => {
  assert.equal(id, 'colon');
  assert.deepEqual(actionTypes, ['defecate']);
  for (const key of [
    'coldStimulusMm',
    'defecatedWaterMl',
    'defecatedWaterTotalMl',
    'stoolWaterinessMm',
  ]) {
    assert.ok(Object.hasOwn(fields, key), `fields must declare ${key}`);
    assert.equal(fields[key].mode, 'absolute', `${key} mode`);
    assert.equal(fields[key].transferIn, undefined, `${key} has no transferIn`);
    assert.equal(fields[key].transferOut, undefined, `${key} has no transferOut`);
    assert.ok(Object.hasOwn(initialState, key), `initialState must seed ${key}`);
    assert.equal(initialState[key], 0, `${key} starts at 0`);
  }
});

test('no cold input behaves exactly like the pre-cold baseline', () => {
  const seeded = { ...initialState, residueWaterMl: 1000, stoolG: 100 };
  const { written, transfers } = round(seeded);
  const expectedReclaimed = 1000 * (1 - Math.exp(-RECLAIM_RATE));
  assertClose(written.reclaimedWaterMl, expectedReclaimed, 'reclaimed without cold');
  assertClose(written.residueWaterMl, 1000 - expectedReclaimed, 'residue without cold');
  assertClose(written.stoolG, 100.01, 'stool formation unchanged');
  assert.equal(written.defecatedG, 0);
  assert.equal(written.defecatedWaterMl, 0);
  assert.equal(written.defecatedWaterTotalMl, 0);
  assert.equal(written.coldStimulusMm, 0);
  assert.equal(written.discomfortMm, 0);
  assertClose(written.bowelUrgencyMm, 100 * (100.01 / 200), 'stool-driven urgency only');
  // 便性：粪量 100.01 g、可用腔水约 990 mL，比值远超 4 mL/g 参考，水样度饱和到 100。
  assert.equal(written.stoolWaterinessMm, 100);
  assert.deepEqual(transfers, [['colon', 'reclaimedWaterMl', 'bodyFluid', 'waterVolumeMl', expectedReclaimed]]);
  assertJsonValue(written);
});

test('missing or non-numeric thermoregulation inputs read as no cold', () => {
  for (const thermo of [
    undefined,
    null,
    {},
    { coreTemperatureC: 36.4 },
    { regionalThermal: {} },
    { regionalThermal: { abdomen: {} } },
    { regionalThermal: { abdomen: { coldMm: Number.NaN } } },
    { regionalThermal: { abdomen: { coldMm: -20 } } },
    { regionalThermal: { abdomen: { coldMm: 'cold' } } },
    { regionalThermal: null },
  ]) {
    const { written } = round({ ...initialState, stoolG: 100 }, [], { thermo });
    assert.equal(written.coldStimulusMm, 0, `cold input must be absent for ${JSON.stringify(thermo)}`);
    assert.equal(written.discomfortMm, 0);
    assertClose(written.bowelUrgencyMm, 100 * (100.01 / 200), 'stool-driven urgency only');
  }
});

test('abdominal cold stimulus accumulates in proportion to input and duration, saturating at the input', () => {
  const cold = 80;
  const firstGain = (1 - Math.exp(-K_ACCUM)) * cold;
  const one = runRounds({ ...initialState }, 1, { coldMm: cold }).final;
  assertClose(one.coldStimulusMm, firstGain, 'first-minute accumulation', 1e-9);

  const two = runRounds({ ...initialState }, 2, { coldMm: cold }).final;
  assertClose(two.coldStimulusMm, firstGain + (cold - firstGain) * (1 - Math.exp(-K_ACCUM)), 'second-minute accumulation', 1e-9);

  const ten = runRounds({ ...initialState }, 10, { coldMm: cold }).final;
  assertClose(ten.coldStimulusMm, cold * (1 - Math.exp(-K_ACCUM * 10)), 'ten-minute accumulation', 1e-9);

  const long = runRounds({ ...initialState }, 400, { coldMm: cold }).final;
  assert.ok(long.coldStimulusMm <= cold + 1e-9, 'stimulus never exceeds the driving input');
  assert.ok(long.coldStimulusMm > 0.9 * cold, 'sustained cold nearly saturates the stimulus');
  assert.ok(long.coldStimulusMm <= 100, 'stimulus is bounded by the 0–100 input');
});

test('the stimulus survives a brief lapse and decays at the rewarming rate once cold ends', () => {
  const cold = 80;
  // 8 分钟冷暴露后中断 1 分钟（输入 0）：刺激只按复温速率小幅衰减，不归零。
  const exposed = runRounds({ ...initialState }, 8, { coldMm: cold }).final;
  const exposedLevel = exposed.coldStimulusMm;
  assert.ok(exposedLevel > 15, `8 min of cold must build a real stimulus (got ${exposedLevel})`);

  const afterBriefLapse = round(exposed, [], {}).written;
  assertClose(afterBriefLapse.coldStimulusMm, exposedLevel * Math.exp(-K_REWARM), 'brief lapse decays at the rewarming rate', 1e-9);
  assert.ok(afterBriefLapse.coldStimulusMm > exposedLevel * 0.8, 'a brief lapse must not erase the accumulated stimulus');
  assert.ok(afterBriefLapse.discomfortMm > 0, 'the surviving stimulus still drives discomfort');
  assert.ok(
    afterBriefLapse.bowelUrgencyMm > 100 * (afterBriefLapse.stoolG / 200),
    'the surviving stimulus still drives urgency beyond stool volume',
  );

  // 复温持续后逐步归零：5 分钟剩余 exp(−0.5) ≈ 60.7%，30 分钟约 5%。
  const rewarming = runRounds(exposed, 5, { coldMm: 0 }).final;
  assertClose(rewarming.coldStimulusMm, exposedLevel * Math.exp(-K_REWARM * 5), 'five-minute rewarming decay', 1e-9);
  const longRewarming = runRounds(exposed, 30, { coldMm: 0 }).final;
  assert.ok(longRewarming.coldStimulusMm < exposedLevel * 0.06, 'rewarming eventually clears the stimulus');
  assertClose(
    longRewarming.discomfortMm,
    clampMm(longRewarming.coldStimulusMm * DISCOMFORT_GAIN),
    'discomfort decays in proportion to the surviving stimulus',
    1e-9,
  );
  assert.ok(longRewarming.discomfortMm < 1, 'discomfort is imperceptible after full rewarming');
});

test('cold suppresses reclamation proportionally and the suppressed water stays in the lumen', () => {
  const stimulusMm = 50;
  // 粪量 100 g、残渣 300 mL：比值约 3 mL/g 处于非饱和区，冷/暖对照可分辨。
  const seeded = { ...initialState, residueWaterMl: 300, stoolG: 100, coldStimulusMm: stimulusMm };
  const { written, transfers } = round(seeded, [], { thermo: thermoWithCold(stimulusMm) });
  const baselineReclaimed = 300 * (1 - Math.exp(-RECLAIM_RATE));
  const expectedReclaimed = baselineReclaimed * suppressionFactor(stimulusMm);
  assertClose(written.reclaimedWaterMl, expectedReclaimed, 'suppressed reclaim', 1e-9);
  assertClose(written.residueWaterMl, 300 - expectedReclaimed, 'suppressed water stays in the residue', 1e-9);
  assert.ok(written.residueWaterMl > 300 - baselineReclaimed, 'more water remains than in the baseline');
  assert.deepEqual(transfers, [['colon', 'reclaimedWaterMl', 'bodyFluid', 'waterVolumeMl', expectedReclaimed]]);
  assert.ok(written.stoolWaterinessMm > 0, 'the unabsorbed water loosens the brewing stool');

  const warmTwin = round({ ...initialState, residueWaterMl: 300, stoolG: 100, coldStimulusMm: 0 });
  assertClose(warmTwin.written.reclaimedWaterMl, baselineReclaimed, 'warm control reclaims fully');
  assert.ok(warmTwin.written.stoolWaterinessMm < written.stoolWaterinessMm, 'cold stool is looser than the warm control');
  assert.ok(written.stoolWaterinessMm < 100, 'the comparison stays in the unsaturated regime');
});

test('defecation drains only real lumen water, bounded by consistency and the pool', () => {
  const stimulusMm = 60;
  // 残渣 300 mL、粪量 100 g：刺激 60 时可用水约 299 mL，比值约 3 mL/g 非饱和，
  // 便性与排出分数都在 0–100 之间，可检验比例关系而非饱和边界。
  const seeded = { ...initialState, residueWaterMl: 300, stoolG: 100, coldStimulusMm: stimulusMm };
  const { written } = round(seeded, [{ type: 'defecate' }], { thermo: thermoWithCold(stimulusMm) });
  const baselineReclaimed = 300 * (1 - Math.exp(-RECLAIM_RATE));
  const expectedReclaimed = baselineReclaimed * suppressionFactor(stimulusMm);
  const availableMl = 300 - expectedReclaimed;
  const expectedConsistency = clampMm(100 * (availableMl / 100) / WATERINESS_RATIO_REF);
  assert.ok(expectedConsistency > 60 && expectedConsistency < 100,
    `precondition: the episode produces a loose but unsaturated stool (got ${expectedConsistency})`);
  const expectedExpelled = availableMl * Math.min(1, expectedConsistency / 100);
  assertClose(written.stoolWaterinessMm, expectedConsistency, 'wateriness of the passed stool', 1e-6);
  assertClose(written.defecatedWaterMl, expectedExpelled, 'expelled water follows consistency', 1e-6);
  assertClose(written.defecatedWaterTotalMl, expectedExpelled, 'the cumulative ledger starts here', 1e-6);
  assertClose(written.residueWaterMl, availableMl - expectedExpelled, 'residue loses exactly the expelled water', 1e-6);
  assert.ok(written.defecatedWaterMl <= availableMl, 'never drains more than the lumen holds');
  assert.equal(written.defecatedG, 100, 'the round-start stool mass is voided as before');
  assert.equal(written.stoolG, 0);
  assertJsonValue(written);

  // 守恒：residue 终值 + 回收 + 排出 == 轮初残渣（本轮无转入时精确闭合）。
  assertClose(
    written.residueWaterMl + written.reclaimedWaterMl + written.defecatedWaterMl,
    300,
    'per-round residue water conservation',
    1e-9,
  );
});

test('defecation with no lumen water voids no water and reports a formed consistency', () => {
  const seeded = { ...initialState, residueWaterMl: 0, stoolG: 100 };
  const { written } = round(seeded, [{ type: 'defecate' }]);
  assert.equal(written.defecatedWaterMl, 0, '无水时排便不排水');
  assert.equal(written.defecatedWaterTotalMl, 0);
  assert.equal(written.residueWaterMl, 0, 'no water is invented');
  assert.equal(written.stoolWaterinessMm, 0, 'dry lumen means a formed stool');
  assert.equal(written.defecatedG, 100, 'stool mass is still voided');
});

test('repeated defecate actions in one round settle the water once and never double count', () => {
  const stimulusMm = 80;
  const seeded = { ...initialState, residueWaterMl: 500, stoolG: 100, coldStimulusMm: stimulusMm };
  const once = round(seeded, [{ type: 'defecate' }], { thermo: thermoWithCold(stimulusMm) }).written;
  const twice = round(seeded, [{ type: 'defecate' }, { type: 'defecate' }], { thermo: thermoWithCold(stimulusMm) }).written;
  assert.equal(twice.defecatedWaterMl, once.defecatedWaterMl, 'same-round duplicates settle once');
  assert.equal(twice.defecatedG, once.defecatedG);
  assertClose(twice.residueWaterMl, once.residueWaterMl, 'identical residue outcome', 1e-12);
  assert.ok(once.defecatedWaterMl > 0, 'precondition: watery stool drains water');

  // 连续两轮 defecate：第一轮已排水排便，第二轮粪量为 0，不再排水也不透支；
  // 残渣只按当轮（衰减中的）刺激抑制的回收率继续减少。
  const second = round(once, [{ type: 'defecate' }]).written;
  assert.equal(second.stoolG, 0, 'no new stool forms in a defecate round');
  assert.equal(second.defecatedG, 0, 'nothing left to void');
  assert.equal(second.defecatedWaterMl, 0, 'nothing left to drain');
  assert.equal(second.defecatedWaterTotalMl, once.defecatedWaterTotalMl, 'the cumulative total persists');
  const expectedReclaimed2 = once.residueWaterMl * (1 - Math.exp(-RECLAIM_RATE)) * suppressionFactor(second.coldStimulusMm);
  assertClose(second.reclaimedWaterMl, expectedReclaimed2, 'second-round reclaim under the decaying stimulus', 1e-9);
  assertClose(second.residueWaterMl, once.residueWaterMl - expectedReclaimed2, 'residue decays only by suppressed reclaim', 1e-9);
});

test('same-round small-intestine inflow is never drained by defecation in the same round', () => {
  // write 先于 transfer：本轮小肠转入在 write 结算后才进入 residue，本轮 defecate
  // 不可能把它排出（同轮原子提交，转入只进不出）。
  const start = { ...initialState, residueWaterMl: 300, stoolG: 100, coldStimulusMm: 80 };
  const { written, transfers } = round(start, [{ type: 'defecate' }], { thermo: thermoWithCold(80) });
  assert.ok(written.defecatedWaterMl > 0, 'precondition: some water drains');
  // applyOperations 就地在 write 结果对象上结算 transfer（reclaimed 清零、转入加到 residue），
  // 参照值必须先取原始快照，不能复用被原地改写的 written 对象。
  const residueAfterWriteMl = written.residueWaterMl;
  const reclaimedMl = written.reclaimedWaterMl;
  const expelledMl = written.defecatedWaterMl;
  const smallIntestineStub = {
    id: 'smallIntestine',
    initialState: { waterVolumeMl: 0, lactoseG: 0 },
    fields: {
      waterVolumeMl: { unit: 'mL', mode: 'absolute', transferOut: ['colon.residueWaterMl'] },
      lactoseG: { unit: 'g', mode: 'absolute', transferOut: ['colon.unabsorbedLactoseG'] },
    },
  };
  const bodyFluidStub = {
    id: 'bodyFluid',
    initialState: { waterVolumeMl: 30000 },
    fields: {
      waterVolumeMl: { unit: 'mL', mode: 'absolute', transferIn: ['colon.reclaimedWaterMl'] },
    },
  };
  const registry = createFieldRegistry([
    smallIntestineStub,
    bodyFluidStub,
    { id, initialState, fields },
  ]);
  const inflowMl = 120;
  const next = applyOperations({
    registry,
    snapshotParts: {
      colon: start,
      bodyFluid: { waterVolumeMl: 30000 },
      smallIntestine: { waterVolumeMl: inflowMl },
    },
    writes: { colon: written },
    transfers: [
      ...transfers.map(([fromPart, fromField, toPart, toField, amount]) => ({
        caller: id,
        fromPart,
        fromField,
        toPart,
        toField,
        amount,
      })),
      {
        caller: 'smallIntestine',
        fromPart: 'smallIntestine',
        fromField: 'waterVolumeMl',
        toPart: 'colon',
        toField: 'residueWaterMl',
        amount: inflowMl,
      },
    ],
  });

  assertClose(
    next.colon.residueWaterMl,
    residueAfterWriteMl + inflowMl,
    'same-round inflow arrives intact after the defecation drain',
    1e-9,
  );
  assert.equal(next.colon.reclaimedWaterMl, 0, 'the staging field resets after transfer');
  // 全链闭合：排出水 + 残渣终值 + 回收 == 轮初残渣 + 本轮转入。
  const residueEnd = next.colon.residueWaterMl;
  const waterResidualMl = residueEnd + reclaimedMl + expelledMl - (300 + inflowMl);
  assert.ok(Math.abs(waterResidualMl) < 1e-9, `water residual must vanish (got ${waterResidualMl})`);
});

test('lactose bloating and abdominal cold stack additively on discomfort', () => {
  // 乳糖不适映射保持不变；冷刺激不适与之相加（不同机制），封顶 100。
  // 暖对照不预置刺激（保持 0），冷对照输入恒 50 使刺激保持在 50。
  const warm = round({ ...initialState, lactoseGasLoadG: 2.8 }, [], {}).written;
  const cold = round({ ...initialState, lactoseGasLoadG: 2.8, coldStimulusMm: 50 }, [], { thermo: thermoWithCold(50) }).written;
  assert.ok(warm.discomfortMm > 0, 'precondition: lactose alone drives discomfort');
  assert.equal(warm.coldStimulusMm, 0, 'the warm control carries no stimulus');
  assertClose(cold.coldStimulusMm, 50, 'the cold input pins the stimulus', 1e-9);
  assert.ok(cold.discomfortMm > warm.discomfortMm, 'cold adds discomfort on top of lactose bloating');
  const coldOnlyContribution = 50 * DISCOMFORT_GAIN;
  assertClose(cold.discomfortMm, clampMm(warm.discomfortMm + coldOnlyContribution), 'additive composition', 1e-9);
  assert.ok(cold.bloatingMm === warm.bloatingMm, 'cold does not alter the lactose bloating channel itself');
});

test('state recovery treats missing and corrupt cold fields as zero', () => {
  // 老存档缺新键：按 0 起步，不因缺失而抛错。
  const legacy = { residueWaterMl: 500, stoolG: 80 };
  const recovered = round(legacy).written;
  assert.equal(recovered.coldStimulusMm, 0);
  assert.equal(recovered.defecatedWaterMl, 0);
  assert.equal(recovered.defecatedWaterTotalMl, 0);
  assert.ok(Number.isFinite(recovered.stoolWaterinessMm));
  assertJsonValue(recovered);

  const corrupt = round({
    ...initialState,
    coldStimulusMm: Number.NaN,
    defecatedWaterTotalMl: Number.POSITIVE_INFINITY,
    residueWaterMl: Number.NaN,
  }, [], { thermo: thermoWithCold(50) }).written;
  assertClose(corrupt.coldStimulusMm, (1 - Math.exp(-K_ACCUM)) * 50, 'corrupt stimulus restarts from zero', 1e-9);
  assert.equal(corrupt.defecatedWaterTotalMl, 0, 'corrupt cumulative resets to zero');
  assertJsonValue(corrupt);
});

test('defecation leaves only the cold-driven residual urgency until the stimulus fades', () => {
  const seeded = { ...initialState, residueWaterMl: 400, stoolG: 100, coldStimulusMm: 40 };
  const defecated = round(seeded, [{ type: 'defecate' }], {}).written;
  assert.ok(defecated.coldStimulusMm > 0, 'the cold stimulus outlives the defecation');
  assertClose(
    defecated.bowelUrgencyMm,
    clampMm(defecated.coldStimulusMm * URGENCY_GAIN),
    'residual urgency comes only from the surviving cold stimulus',
    1e-9,
  );
  const faded = runRounds(defecated, 30, { coldMm: 0 }).final;
  assert.ok(faded.coldStimulusMm < 3, 'the stimulus fades with rewarming');
  assert.ok(faded.bowelUrgencyMm < 10, 'urgency collapses once stool is gone and cold has faded');
});

// ---------------------------------------------------------------------------
// 真实 Gateway。`regionalThermal.abdomen.coldMm` 的现算写入者是并行中的
// Task 4（thermoregulation）；本文件以预置状态驱动真实 Gateway——预置的
// 轮初快照就是模块轮初实际读到的输入，agent-82 交付后由集成回放端到端复核
// 同一键。预置的 thermoregulation 写者每轮重写本部位，所以只有第一轮存在
// 持续冷输入；刺激由 colon 自身状态在场内延续。
// ---------------------------------------------------------------------------

const rootManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const now = Date.parse('2026-12-12T09:00:00+08:00');
const initialBodyWaterMl = 30000;

async function startFullBody(t, { seed } = {}) {
  const dir = makeTempDir();
  const statePath = join(dir, 'body-state.json');
  if (seed) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(seed));
  }
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test.
    }
  }
  const gateway = startGateway({
    manifestPath: rootManifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => now,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return { dir, statePath, gateway };
}

function queuedWaterMl(stomach) {
  return stomach.mealQueue.reduce((sum, meal) => sum + (meal.remainingWaterMl ?? 0), 0);
}

test('real gateway: cold air drives abdominal cold, urgency, watery defecation, rewarming and the ledger closes across restart', async (t) => {
  // 端到端：`set_environment` 冷空气 → thermoregulation 现算 regionalThermal.abdomen.coldMm
  // → colon 累积冷刺激 → 回收抑制/便意/不适 → defecate 稀便排水 → 回暖衰减 → 重启续算。
  // 预置只给结肠 300 mL 残渣与 100 g 粪便（冷刺激为 0），冷输入全靠真实热模块产生。
  const seed = checkpoint({
    wallTimeMs: now,
    simulatedSeconds: 0,
    parts: {
      colon: {
        residueWaterMl: 300,
        stoolG: 100,
        defecatedG: 0,
        reclaimedWaterMl: 0,
        bowelUrgencyMm: 50,
      },
    },
  });
  const first = await startFullBody(t, { seed });

  // 换冷：5 °C、40 % 湿度、无衣物遮挡的腹部。
  assert.equal(
    first.gateway.submitAction({ id: 'cold-air', type: 'set_environment', airTemperatureC: 5, relativeHumidityPct: 40 }).statusCode,
    202,
  );

  // 冷暴露 20 分钟：热模块必须先现算出真实的腹部冷读数（无遮挡腹部在 5 °C 下
  // 逐轮爬升），随后 colon 刺激累积、不适出现、便意超过纯粪量映射。
  const series = [];
  for (let i = 0; i < 20; i += 1) {
    await first.gateway.tick();
    series.push(first.gateway.getState().parts);
  }
  const exposed = series[series.length - 1];
  const abdomenColdMm = exposed.thermoregulation.regionalThermal?.abdomen?.coldMm;
  assert.ok(
    typeof abdomenColdMm === 'number' && abdomenColdMm > 20,
    `cold air must produce a real abdominal cold reading (got ${abdomenColdMm})`,
  );
  assert.ok(exposed.colon.coldStimulusMm > 12, `the stimulus accumulates from the real input (got ${exposed.colon.coldStimulusMm})`);
  assert.ok(exposed.colon.discomfortMm > 0, 'abdominal cold drives real discomfort');
  const stoolOnlyUrgencyMm = 100 * (exposed.colon.stoolG / 200);
  assert.ok(
    exposed.colon.bowelUrgencyMm > stoolOnlyUrgencyMm + 2,
    `urgency must exceed the stool-volume baseline (got ${exposed.colon.bowelUrgencyMm} vs ${stoolOnlyUrgencyMm})`,
  );
  assertClose(
    exposed.interoception.bowelUrgencyMm,
    series[series.length - 2].colon.bowelUrgencyMm,
    'interoception relays the previous round colon urgency',
    1e-9,
  );
  const residueBeforeDefecate = exposed.colon.residueWaterMl;
  assert.ok(residueBeforeDefecate > 0, 'precondition: lumen water present');

  // 排便：稀便带出真实腔水，累计账本增加，残渣精确减少；排水受轮初残渣约束。
  assert.equal(first.gateway.submitAction({ id: 'cold-defecate-1', type: 'defecate' }).statusCode, 202);
  await first.gateway.tick();
  const afterDefecate = first.gateway.getState().parts;
  assert.equal(afterDefecate.colon.stoolG, 0, 'stool mass voided');
  assert.ok(afterDefecate.colon.defecatedWaterMl > 0, 'watery stool must drain real lumen water');
  assert.ok(
    afterDefecate.colon.defecatedWaterMl <= residueBeforeDefecate,
    'never drains more water than the lumen held',
  );
  assert.equal(
    afterDefecate.colon.defecatedWaterTotalMl,
    afterDefecate.colon.defecatedWaterMl,
    'the cumulative ledger starts with the first voiding',
  );
  assert.ok(
    afterDefecate.colon.stoolWaterinessMm > 0 && afterDefecate.colon.stoolWaterinessMm <= 100,
    'the passed stool reads as loosened',
  );
  // 本轮守恒（小肠转入为零的窗口内精确）：残渣终值 + 回收 + 排出 == 轮初残渣。
  // 提交后的 reclaimedWaterMl 已被 transfer 清零（暂存字段语义），回收量须从残渣平衡重构。
  const residueInMl = Math.min(
    Math.max(0, exposed.smallIntestine.waterVolumeMl - afterDefecate.smallIntestine.absorbedWaterMl),
    afterDefecate.smallIntestine.absorbedWaterMl * (0.05 / 0.95),
  ) + afterDefecate.stomach.emptiedWaterMl;
  assert.equal(residueInMl, 0, 'precondition: no intestinal inflow in the defecation round');
  const reclaimedMl = residueBeforeDefecate + residueInMl
    - afterDefecate.colon.residueWaterMl - afterDefecate.colon.defecatedWaterMl;
  assert.ok(reclaimedMl > 0, 'reconstruction: some water was reclaimed this round');
  assert.ok(
    reclaimedMl < residueBeforeDefecate * (1 - Math.exp(-RECLAIM_RATE)),
    'the surviving cold stimulus suppresses reclamation in the defecation round too',
  );
  assertClose(
    afterDefecate.colon.residueWaterMl + reclaimedMl + afterDefecate.colon.defecatedWaterMl,
    residueBeforeDefecate + residueInMl,
    'round-level residue conservation with reclaimed and expelled water',
    1e-6,
  );

  // 回暖：气温调回 26 °C。腹皮回暖滞后（热模块的 real skin-temperature dynamics），
  // 冷读数逐轮缓慢回落；刺激在输入仍高于自身水平时继续爬升，达到峰值后才按
  // 复温速率衰减——逐步衰减而非瞬间归零。
  assert.equal(
    first.gateway.submitAction({ id: 'warm-air', type: 'set_environment', airTemperatureC: 26, relativeHumidityPct: 50 }).statusCode,
    202,
  );
  const stimulusSeries = [];
  for (let i = 0; i < 24; i += 1) {
    await first.gateway.tick();
    stimulusSeries.push(first.gateway.getState().parts.colon.coldStimulusMm);
  }
  const peakStimulusMm = Math.max(...stimulusSeries);
  const peakIndex = stimulusSeries.indexOf(peakStimulusMm);
  const finalStimulusMm = stimulusSeries[stimulusSeries.length - 1];
  assert.ok(peakIndex < 20, `the stimulus must crest within the rewarming window (peak at +${peakIndex + 1})`);
  assert.ok(
    finalStimulusMm < peakStimulusMm - 2,
    `after the crest the stimulus decays with rewarming (${finalStimulusMm} vs peak ${peakStimulusMm})`,
  );
  assert.ok(finalStimulusMm > 0, 'the decay is gradual, not an instant reset');

  // 再饮 500 mL 并继续 20 轮，全程核对总水账（含排便排水）；随后重启续算。
  assert.equal(first.gateway.submitAction({ id: 'cold-drink', type: 'drink', volumeMl: 500 }).statusCode, 202);
  let voidedMl = 0;
  let sweatMl = 0;
  let lungsMl = 0;
  let defecatedWaterMl = 0;
  const ledgerOf = (parts) => parts.stomach.waterVolumeMl
    + queuedWaterMl(parts.stomach)
    + parts.smallIntestine.waterVolumeMl
    + parts.colon.residueWaterMl
    + (parts.bodyFluid.waterVolumeMl - initialBodyWaterMl)
    + parts.bladder.volumeMl
    + voidedMl
    + sweatMl
    + lungsMl
    + defecatedWaterMl;
  let ledgerBaseline = null;
  for (let round = 0; round < 20; round += 1) {
    await first.gateway.tick();
    const parts = first.gateway.getState().parts;
    voidedMl += parts.bladder.voidedMl;
    sweatMl += parts.skin.sweatVolumeMl;
    lungsMl += parts.lungs.respiratoryWaterLossMl;
    defecatedWaterMl += parts.colon.defecatedWaterMl;
    const ledger = ledgerOf(parts);
    if (ledgerBaseline === null) {
      ledgerBaseline = ledger;
      // 首个 ledger 结算轮里 500 mL 尚未离胃到位也无关紧要——基线只求逐轮不变。
    }
    assertClose(ledger, ledgerBaseline, `round ${round}: whole-body water ledger including defecated water`, 1e-6);
    assert.ok(parts.colon.residueWaterMl >= 0, 'residue never negative');
    assert.ok(Number.isFinite(parts.colon.coldStimulusMm), 'stimulus stays finite');
  }
  const beforeStop = first.gateway.getState().parts;
  assert.ok(beforeStop.colon.coldStimulusMm < exposed.colon.coldStimulusMm,
    'the stimulus decays once warm air returns (rewarming)');
  await first.gateway.stop();

  // 重启：存档原样恢复，冷刺激与累计排出水续算不清零、不重复。
  const saved = JSON.parse(readFileSync(first.statePath, 'utf8'));
  const second = await startFullBody(t, { seed: saved });
  const reloaded = second.gateway.getState().parts;
  assert.deepEqual(reloaded.colon, beforeStop.colon, 'colon state survives the restart bit for bit');
  await second.gateway.tick();
  const continued = second.gateway.getState().parts;
  assert.equal(
    continued.colon.defecatedWaterTotalMl,
    beforeStop.colon.defecatedWaterTotalMl + continued.colon.defecatedWaterMl,
    'the cumulative ledger continues exactly once per round after restart',
  );
  assert.ok(continued.colon.coldStimulusMm <= beforeStop.colon.coldStimulusMm + 1e-9,
    'in warm air the stimulus keeps decaying after restart');
});

test('real v3 archives: missing frozen cold keys boot with pre-cold behavior; per-body sensitivity overrides scale the response', async (t) => {
  // 真实 schemaVersion-3 存档：经实际创建入口生成。敏感度用同一冻结参数文件、
  // 不同个体覆盖对照；回归用例手术式删除全部 colon.cold* 键验证加法式特性门。
  async function createV3Archive(parameterOverrides) {
    const createDir = makeTempDir();
    t.after(() => rmSync(createDir, { recursive: true, force: true }));
    const creationPath = join(createDir, 'body-create.json');
    const statePath = join(createDir, 'v3-body-state.json');
    writeFileSync(creationPath, JSON.stringify(buildControlCreationSpec(createDir, parameterOverrides)));
    const created = await createBody({ creationPath, statePath, now: () => now });
    assert.ok(created.moduleIds.includes('colon'), 'the control creation includes the colon');
    return { statePath };
  }

  const coldSeedParts = {
    colon: {
      residueWaterMl: 300,
      stoolG: 100,
      defecatedG: 0,
      reclaimedWaterMl: 0,
      bowelUrgencyMm: 50,
      coldStimulusMm: 40,
    },
    thermoregulation: {
      coreTemperatureC: 37,
      setpointC: 37,
      feverSetpointOffsetC: 0,
      effectiveSetpointC: 37,
      heatBalance: null,
      regionalThermal: {
        abdomen: { coldMm: 85, heatMm: 0 },
      },
    },
  };

  async function bootV3(tContext, { statePath, mutate = null, seedParts = null }) {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(raw.schemaVersion, 3, 'real archive is schemaVersion 3');
    if (seedParts) {
      raw.snapshot.parts = { ...raw.snapshot.parts, ...structuredClone(seedParts) };
    }
    if (mutate) mutate(raw);
    const dir = makeTempDir();
    tContext.after(() => rmSync(dir, { recursive: true, force: true }));
    const bootPath = join(dir, 'body-state.json');
    writeFileSync(bootPath, JSON.stringify(raw));
    for (const method of ['log', 'error', 'warn']) {
      try {
        tContext.mock.method(console, method, () => {});
      } catch {
        // Already mocked in this test.
      }
    }
    const gateway = startGateway({
      manifestPath: rootManifestPath,
      statePath: bootPath,
      port: 0,
      autoTick: false,
      now: () => now,
    });
    tContext.after(async () => {
      await gateway.stop();
    });
    await gateway.ready;
    return { gateway, bootPath };
  }

  // —— 个体敏感度：同一暴露下敏感体便意与不适更强（brief 的验收断言）——
  const resistantArchive = await createV3Archive({ 'colon.coldSensitivity': 0.4 });
  const sensitiveArchive = await createV3Archive({ 'colon.coldSensitivity': 2 });
  const resistant = await bootV3(t, { statePath: resistantArchive.statePath, seedParts: coldSeedParts });
  const sensitive = await bootV3(t, { statePath: sensitiveArchive.statePath, seedParts: coldSeedParts });
  for (let i = 0; i < 3; i += 1) {
    await resistant.gateway.tick();
    await sensitive.gateway.tick();
  }
  const resistantColon = resistant.gateway.getState().parts.colon;
  const sensitiveColon = sensitive.gateway.getState().parts.colon;
  assert.ok(sensitiveColon.bowelUrgencyMm > resistantColon.bowelUrgencyMm,
    `sensitive (${sensitiveColon.bowelUrgencyMm}) must exceed resistant (${resistantColon.bowelUrgencyMm})`);
  assert.ok(sensitiveColon.discomfortMm > resistantColon.discomfortMm,
    `sensitive discomfort (${sensitiveColon.discomfortMm}) must exceed resistant (${resistantColon.discomfortMm})`);
  assertClose(
    sensitiveColon.coldStimulusMm,
    resistantColon.coldStimulusMm,
    'the stimulus itself is sensitivity-independent (exposure, not response)',
    1e-9,
  );
  assert.ok(sensitiveColon.residueWaterMl > resistantColon.residueWaterMl,
    'sensitive bodies retain more lumen water at the same abdominal cold exposure');
  await resistant.gateway.stop();
  await sensitive.gateway.stop();

  // —— 老 v3 缺新参数：删除全部 colon.cold* 冻结键后照常启动，冷反应整体缺席 ——
  const plainArchive = await createV3Archive({});
  const regressedBoot = await bootV3(t, {
    statePath: plainArchive.statePath,
    seedParts: coldSeedParts,
    mutate(raw) {
      const paramRefs = Object.keys(raw.bodyDefinition.parameterFiles ?? {});
      const colonRef = paramRefs.find((ref) => ref.endsWith('colon.parameters.json'));
      assert.ok(colonRef, 'frozen parameterFiles includes the colon parameters');
      const frozenValues = raw.bodyDefinition.parameterFiles[colonRef];
      const coldKeys = Object.keys(frozenValues).filter((key) => key.startsWith('colon.cold'));
      assert.ok(coldKeys.length >= 4, 'a fresh archive must carry the cold parameter keys');
      for (const key of coldKeys) delete frozenValues[key];
    },
  });
  for (let i = 0; i < 5; i += 1) await regressedBoot.gateway.tick();
  const regressedColon = regressedBoot.gateway.getState().parts.colon;
  assert.equal(regressedColon.coldStimulusMm, 0, 'gated: no stimulus accumulates');
  assert.equal(regressedColon.defecatedWaterMl, 0, 'gated: no water drains');
  assert.equal(regressedColon.discomfortMm, 0, 'gated: no cold discomfort');
  assert.ok(Number.isFinite(regressedColon.stoolG), 'stool formation continues as before');
  assert.ok(regressedColon.reclaimedWaterMl >= 0, 'reclaim keeps running');
  assertJsonValue(regressedColon);
});
