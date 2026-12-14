import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { runWholeBodySweatDiagnosis } from '../tools/diagnose-sweat-deficit.mjs';
import { runRaccuglia2018Verification } from '../tools/verify-raccuglia-2018-clothing.mjs';

test('verify-raccuglia-2018-clothing closes all 50 exercise sweat rounds across 3 snapshot hops (53 rounds)', async () => {
  const report = await runRaccuglia2018Verification();

  for (const sample of [report.cotton, report.polyester]) {
    const acct = sample.wholeBodySweat.settlementAccounting;
    assert.equal(acct.exerciseRounds, 50);
    assert.equal(acct.totalRounds, 53);
    assert.ok(acct.requestMinusPaidMl < 1e-9, `request vs paid mismatch: ${acct.requestMinusPaidMl}`);
    assert.ok(acct.paidMinusClothingG < 1e-9, `paid vs clothing mismatch: ${acct.paidMinusClothingG}`);
    assert.ok(sample.conservation.absErrorG < 1e-9);
    // All 50 exercise rounds at I=0.7 settle to ~196.47 g (~104.40 g/m² BSA) under the dsh-wb0 unified 0.015 m²·K/W T-shirt resistance.
    assert.ok(Math.abs(acct.clothingSweatInG - 196.467144) < 1e-3);
  }
});

test('whole-body sweat deficit diagnosis is deterministic and separates the 1-round lag bug from thermodynamic/model ceilings', async () => {
  const diag1 = await runWholeBodySweatDiagnosis();
  const diag2 = await runWholeBodySweatDiagnosis();
  assert.deepEqual(diag1, diag2, 'diagnosis must be deterministic and repeatable');

  const r07 = diag1.runs.intensity07Morning;
  const r10 = diag1.runs.intensity10Morning;
  const r07Pm = diag1.runs.intensity07PeakCircadian;

  // 1. Confirm round-52 off-by-1 gap equals the exact 50th paid sweat pending at end of R52, and closes at R53.
  assert.ok(Math.abs((r07.sweatPipelineAccounting.clothingAtRound53G - r07.sweatPipelineAccounting.clothingAtRound52G) - r07.sweatPipelineAccounting.pendingPaidAtRound52Ml) < 1e-9);
  assert.ok(r07.sweatPipelineAccounting.pendingPaidAtRound52Ml > 5.3 && r07.sweatPipelineAccounting.pendingPaidAtRound52Ml < 5.45);
  assert.ok(r07.sweatPipelineAccounting.paidMinusClothingRound53G < 1e-9);
  assert.ok(r10.sweatPipelineAccounting.paidMinusClothingRound53G < 1e-9);
  assert.ok(r07.sweatPipelineAccounting.conservationAbsErrorG < 1e-9);
  assert.ok(r10.sweatPipelineAccounting.conservationAbsErrorG < 1e-9);

  // 2. Confirm intensity != %VO2max: I=0.7 -> 950 mL O2/min (~3.62 MET, 4.75 kcal/min); I=1.0 -> 1250 mL O2/min (~4.76 MET, 6.25 kcal/min).
  assert.ok(Math.abs(r07.exerciseMetabolism.vo2MlMin - 950) < 1e-6);
  assert.ok(Math.abs(r07.exerciseMetabolism.metabolicHeatKcalPerMin - 4.75) < 1e-6);
  assert.ok(Math.abs(r10.exerciseMetabolism.vo2MlMin - 1250) < 1e-6);
  assert.ok(Math.abs(r10.exerciseMetabolism.metabolicHeatKcalPerMin - 6.25) < 1e-6);

  // 3. Confirm thermodynamic evap-only ceiling and 15 mL/min sweat cap are both strictly below 586 g/m² BSA.
  assert.ok(r07.physicalCeilings.thermodynamicEvapOnlyCeilingGPerM2Bsa < 220);
  assert.ok(r07.physicalCeilings.sweatRateCapCeilingGPerM2Bsa < 400);
  assert.equal(r07.sweatPipelineAccounting.sweatCapHitRounds, 0);
  assert.equal(r10.sweatPipelineAccounting.sweatCapHitRounds, 0);
  assert.equal(r07.thermalBudget50ExerciseHeatRounds.evapLimitedRounds, 0);
  assert.ok(r10.thermalBudget50ExerciseHeatRounds.evapLimitedRounds > 0, 'I=1.0 hits the still-air 7.10 mL/min evaporation cap');

  // 4. Circadian peak phase (17:00) raises setpoint and produces slightly less sweat than 09:00, ruling out clock phase as cause.
  assert.ok(r07Pm.sweatPipelineAccounting.clothingAtRound53G < r07.sweatPipelineAccounting.clothingAtRound53G);

  // 5. Verify no single-point parameter tuning was applied to skin/blood-oxygen/thermoregulation design defaults.
  const skinParams = JSON.parse(readFileSync(new URL('../organs/human-organs/skin/sweat.parameters.json', import.meta.url), 'utf8'));
  const heatGain = skinParams.parameters.find((p) => p.id === 'skin.heatGain');
  const maxRate = skinParams.parameters.find((p) => p.id === 'skin.sweat.maxRateMlPerMin');
  assert.equal(heatGain.value, 5);
  assert.equal(heatGain.status, 'design');
  assert.equal(maxRate.value, 15);
  assert.equal(maxRate.status, 'design');

  // 6. Primary human data needs are explicitly enumerated.
  assert.equal(diag1.humanPrimaryDataNeeds.length, 4);
});
