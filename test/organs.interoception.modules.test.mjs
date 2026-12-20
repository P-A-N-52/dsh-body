import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateScenarioStrict } from '../tools/model-validation/schema.mjs';

import { setWorkerParameterConfig } from '../lib/parameters.js';
import * as interoception from '../organs/human-organs/brain/interoception.ts';
import { loadInteroceptionParams } from '../organs/human-organs/brain/interoception-params.ts';
import {
  computeBaseChannels,
  computeSecondaryChannels,
} from '../organs/human-organs/brain/interoception-senses.ts';
import {
  buildNextInteroceptionState,
  collectExtensibleInputs,
  computeDiscomfort,
} from '../organs/human-organs/brain/interoception-summary.ts';

function makeMockIo(parts = {}, { dt = 60, simulatedSeconds = 600 } = {}) {
  const writes = [];
  const io = {
    dt,
    simulatedSeconds,
    read(partId) {
      if (partId === undefined) return { simulatedSeconds, parts };
      return parts[partId];
    },
    write(next) {
      writes.push(next);
    },
  };
  return { io, writes };
}

test('interoception facade preserves runtime exports and reads/fields/initialState contracts', () => {
  const params = loadInteroceptionParams();
  assert.deepEqual(
    Object.keys(interoception).sort(),
    ['actionTypes', 'fields', 'heartbeat', 'id', 'initialState', 'reads'],
  );
  assert.equal(interoception.id, 'interoception');
  assert.deepEqual(interoception.actionTypes, []);
  assert.equal(interoception.initialState.hunger, params.hungerBaseline);
  assert.equal(interoception.initialState.delayedSatietyMm, 0);
  assert.equal(interoception.initialState.mealTerminationDriveMm, 0);
  assert.equal(interoception.initialState.energyToneMm, params.energyToneBaselineMm);
  assert.equal(interoception.initialState.warmthSeekingMm, 0);
  assert.equal(interoception.initialState.coolingSeekingMm, 0);
  assert.equal(interoception.fields.energyToneMm.unit, 'mm');
  assert.equal(interoception.fields.warmthSeekingMm.unit, 'mm');
  assert.equal(interoception.fields.coolingSeekingMm.unit, 'mm');
  assert.equal(interoception.reads.scan, true);
  assert.equal(interoception.reads.fields.length, 49);
  assert.ok(interoception.reads.fields.some((entry) => entry.source === 'colon.discomfortMm'
    && entry.unit === 'mm'
    && entry.optionalPart === true
    && entry.fallback === 0));
  assert.deepEqual(interoception.reads.fields.slice(-3), [
    { source: 'muscleCondition.enduranceIndex', unit: '1', optionalPart: true, fallback: 1 },
    { source: 'muscleCondition.recoveryDebt', unit: '1', optionalPart: true, fallback: 0 },
    { source: 'energyBalance.leptinRelative', unit: '1', optionalPart: true, optionalField: true, fallback: null },
  ]);
  assert.equal(interoception.reads.published.length, 4);
  assert.deepEqual(interoception.reads.published.at(-1), {
    source: 'feverDrive.pyrogenicDrive',
    unit: '1',
    optionalPart: true,
    fallback: 0,
  });
  assert.equal(interoception.initialState.acuteStressMm, 0);
  assert.equal(interoception.initialState.slowStressMm, 0);
  assert.equal(interoception.initialState.painMm, 0);
});

test('interoception submodules compute base channels, discomfort aggregation, and secondary channels consistently', (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({ nsfw: false });
  const params = loadInteroceptionParams();

  const { io, writes } = makeMockIo({
    stomachSensory: { mechanical: 0.4, overfullnessMm: 10 },
    stomachGhrelin: { relativeConcentration: 0.8 },
    duodenum: { nutrientExposure: 4 },
    hypothalamusThirst: { thirst: 85 },
    bladder: { volumeMl: 369 },
    uterus: { crampMm: 40 },
    esophagus: { chokingMm: 20 },
    glucose: { concentrationMgDl: 60 },
    customPart: {
      discomfortMm: 88,
      sensations: {
        itch: { intensityMm: 72, discomfort: true, contextText: '皮肤有些发痒' },
        hiddenNsfw: { intensityMm: 90, nsfw: true, contextText: '应被屏蔽' },
      },
    },
  });

  const base = computeBaseChannels(io, undefined, params, {
    dtMin: 1,
    nsfwSexualEnabled: false,
    nsfwLactationEnabled: false,
  });
  const extensible = collectExtensibleInputs(io, interoception.id, false);
  assert.equal(extensible.discomfortMm, 88);
  assert.ok(extensible.sensations['customPart.itch']);
  assert.equal(extensible.sensations['customPart.hiddenNsfw'], undefined);

  const discomfort = computeDiscomfort(base, extensible.discomfortMm, params.discomfortOnsetMm);
  assert.ok(discomfort > 0);

  const secondary = computeSecondaryChannels(io, undefined, params, {
    dtMin: 1,
    nsfwSexualEnabled: false,
    discomfort,
    sexualArousalMm: base.sexualArousalMm,
    afterglowMm: base.afterglowMm,
    uterineCrampMm: base.uterineCrampMm,
  });
  assert.ok(secondary.hypoglycemiaMm > 0);
  assert.equal(secondary.libidoMm, 0);
  assert.equal(secondary.painMm, 40);

  const assembled = buildNextInteroceptionState(base, secondary, discomfort, extensible.sensations, 600);
  assert.ok(assembled.sensations['customPart.itch']);
  assert.equal(assembled.mammaryFullnessMm, base.mammaryFullness);

  // Verify empty sensations key is omitted from state
  const emptyAssembled = buildNextInteroceptionState(base, secondary, discomfort, {}, 600);
  assert.equal('sensations' in emptyAssembled, false);

  // Heartbeat matches submodule assembly
  interoception.heartbeat(io);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], assembled);
});

test('computeSecondaryChannels gates acute fatigue with nullable muscleCondition feedback and falls back neutral', (t) => {
  t.after(() => setWorkerParameterConfig());
  function fatigue(parts, params, { prev, dtMin = 1 } = {}) {
    const { io } = makeMockIo(parts, { dt: dtMin * 60, simulatedSeconds: dtMin * 60 });
    return computeSecondaryChannels(io, prev, params, {
      dtMin,
      nsfwSexualEnabled: false,
      discomfort: 0,
      sexualArousalMm: 0,
      afterglowMm: 0,
    });
  }
  function expectedAcute({
    prevAcute = 0,
    gain = 2.1,
    intensity = 0.8,
    remainingMin = 10,
    dtMin = 10,
    halfTimeMin = 30,
    gainScale = 1,
  } = {}) {
    const activeMin = Math.min(dtMin, remainingMin);
    const exponent = -Math.LN2 * activeMin / halfTimeMin;
    const effectiveActiveMin = exponent === 0
      ? activeMin
      : activeMin * (Math.expm1(exponent) / exponent);
    return prevAcute * Math.pow(0.5, dtMin / halfTimeMin)
      + gain * intensity * effectiveActiveMin * gainScale
        * Math.pow(0.5, (dtMin - activeMin) / halfTimeMin);
  }

  // Default parameters are null: muscleCondition readings must not change the old formula.
  setWorkerParameterConfig({});
  const defaultParams = loadInteroceptionParams();
  const exerciseParts = { physicalActivity: { remainingExerciseMin: 10, intensity: 0.8 } };
  const plain = fatigue(exerciseParts, defaultParams, { dtMin: 10 });
  const withCondition = fatigue({
    ...exerciseParts,
    muscleCondition: { enduranceIndex: 1.8, recoveryDebt: 1 },
  }, defaultParams, { dtMin: 10 });
  assert.equal(plain.muscleFatigueAcuteMm, withCondition.muscleFatigueAcuteMm);
  assert.equal(plain.muscleFatigueMm, withCondition.muscleFatigueMm);
  assert.ok(Math.abs(plain.muscleFatigueAcuteMm - 15.0004122963) < 1e-9);

  setWorkerParameterConfig({
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': 1,
      'interoception.muscleFatigue.recoveryDebtProlongation': 1,
    },
  });
  const params = loadInteroceptionParams();

  // enduranceRelief scales the exercise gain by clamp(1 - relief * max(0, index - 1), 0, 1).
  const moderated = fatigue({
    ...exerciseParts,
    muscleCondition: { enduranceIndex: 1.5, recoveryDebt: 0 },
  }, params, { dtMin: 10 });
  const expectedModerated = expectedAcute({ gainScale: 0.5 });
  assert.ok(Math.abs(moderated.muscleFatigueAcuteMm - expectedModerated) < 1e-9);
  assert.ok(moderated.muscleFatigueAcuteMm < plain.muscleFatigueAcuteMm);

  const clampedRelief = fatigue({
    ...exerciseParts,
    muscleCondition: { enduranceIndex: 4, recoveryDebt: 0 },
  }, params, { dtMin: 10 });
  assert.equal(clampedRelief.muscleFatigueAcuteMm, 0, 'relief factor clamps at zero');

  // Missing, non-object or invalid muscleCondition readings fall back neutral (index 1, debt 0).
  for (const muscleCondition of [
    undefined,
    null,
    'bad',
    [],
    { enduranceIndex: 1, recoveryDebt: 0 },
    { enduranceIndex: -2, recoveryDebt: -1 },
    { enduranceIndex: Number.NaN, recoveryDebt: Number.NaN },
    { enduranceIndex: '2', recoveryDebt: '1' },
    { enduranceIndex: Number.POSITIVE_INFINITY, recoveryDebt: Number.POSITIVE_INFINITY },
  ]) {
    const neutral = fatigue({ ...exerciseParts, muscleCondition }, params, { dtMin: 10 });
    assert.equal(neutral.muscleFatigueAcuteMm, plain.muscleFatigueAcuteMm, String(muscleCondition));
  }

  // recoveryDebtProlongation lengthens the effective half-time by (1 + prolongation * clamp(debt, 0, 1)).
  const restingPrev = { muscleFatigueAcuteMm: 80 };
  const noDebt = fatigue({ muscleCondition: { enduranceIndex: 1, recoveryDebt: 0 } }, params, {
    prev: restingPrev,
    dtMin: 30,
  });
  assert.ok(Math.abs(noDebt.muscleFatigueAcuteMm - 40) < 1e-9, 'debt zero keeps 30-min half-time');
  const fullDebt = fatigue({ muscleCondition: { enduranceIndex: 1, recoveryDebt: 1 } }, params, {
    prev: restingPrev,
    dtMin: 30,
  });
  const expectedFullDebt = 80 * Math.pow(0.5, 30 / 60);
  assert.ok(Math.abs(fullDebt.muscleFatigueAcuteMm - expectedFullDebt) < 1e-9, 'debt one doubles half-time');
  const partialDebt = fatigue({ muscleCondition: { enduranceIndex: 1, recoveryDebt: 0.5 } }, params, {
    prev: restingPrev,
    dtMin: 30,
  });
  assert.ok(Math.abs(partialDebt.muscleFatigueAcuteMm - 80 * Math.pow(0.5, 30 / 45)) < 1e-9);
  const clampedDebt = fatigue({ muscleCondition: { enduranceIndex: 1, recoveryDebt: 4 } }, params, {
    prev: restingPrev,
    dtMin: 30,
  });
  assert.ok(Math.abs(clampedDebt.muscleFatigueAcuteMm - expectedFullDebt) < 1e-9, 'debt clamps to [0, 1]');

  // Exercise during prolonged recovery uses the longer half-time in both active and residual terms.
  const prolongedExercise = fatigue({
    ...exerciseParts,
    muscleCondition: { enduranceIndex: 1, recoveryDebt: 1 },
  }, params, { dtMin: 10 });
  const expectedProlonged = expectedAcute({ halfTimeMin: 60 });
  assert.ok(Math.abs(prolongedExercise.muscleFatigueAcuteMm - expectedProlonged) < 1e-9);

  // Depletion stays a separate readout, unaffected by the gain scaling or half-time override.
  const depleted = fatigue({
    muscleHead: { glycogenG: 7.5 },
    muscleTrunk: { glycogenG: 67.5 },
    muscleLimbs: { glycogenG: 75 },
    muscleCondition: { enduranceIndex: 4, recoveryDebt: 1 },
  }, params);
  assert.equal(depleted.muscleFatigueAcuteMm, 0);
  assert.equal(depleted.muscleFatigueMm, 25, 'depletion contribution is not double-counted or scaled');
});

test('interoception-params rejects non-positive override with original parameter id', (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({
    parameters: { 'interoception.thirst.oralReliefHalfTimeMin': 0 },
  });
  assert.throws(
    () => loadInteroceptionParams(),
    /interoception\.thirst\.oralReliefHalfTimeMin.*finite positive number/,
  );
});


test('meal-termination delayed-satiety scenario is a test-only direction replay with default-off control', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const raw = JSON.parse(readFileSync(join(root, 'scenarios/meal-termination-delayed.json'), 'utf8'));
  validateScenarioStrict(raw);
  assert.equal(raw.id, 'meal-termination-delayed');
  assert.equal(raw.source, null);
  assert.match(raw.note, /test-only/i, 'note marks test-only');
  assert.match(raw.note, /design/i, 'note marks design');
  assert.match(raw.note, /非人体/, 'note marks non-human');
  assert.match(raw.note, /validated/i, 'note mentions not validated');

  const run = (extraArgs) => JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', ...extraArgs, 'scenarios/meal-termination-delayed.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  const enabled = run([]);
  const control = run(['--parameters', JSON.stringify({ 'interoception.delayedSatiety.gainMm': 0 })]);
  assert.equal(enabled.scenario, 'meal-termination-delayed');
  assert.equal(enabled.actionLagRounds, 1);
  assert.equal(enabled.observations.length, raw.observe.atMin.length);
  assert.equal(control.observations.length, enabled.observations.length);

  let sawDrive = false;
  let sawRelease = false;
  let previousDelayed = 0;
  for (let index = 0; index < enabled.observations.length; index += 1) {
    const on = enabled.observations[index];
    const off = control.observations[index];
    assert.equal(on.simMin, raw.observe.atMin[index]);
    assert.equal(off.simMin, on.simMin);
    assert.equal(off['interoception.delayedSatietyMm'], 0, `min ${on.simMin}: gainMm=0 keeps delayed at zero`);
    assert.equal(off['interoception.mealTerminationDriveMm'], 0, `min ${on.simMin}: gainMm=0 keeps drive at zero`);
    assert.equal(on['duodenum.nutrientExposure'], off['duodenum.nutrientExposure']);
    assert.equal(on['interoception.hunger'], off['interoception.hunger'], `min ${on.simMin}: hunger unaffected by delayed satiety`);
    for (const signal of ['interoception.delayedSatietyMm', 'interoception.mealTerminationDriveMm']) {
      assert.ok(Number.isFinite(on[signal]) && on[signal] >= 0 && on[signal] <= 100, `min ${on.simMin}: ${signal} in range`);
    }
    const delayed = on['interoception.delayedSatietyMm'];
    const drive = on['interoception.mealTerminationDriveMm'];
    assert.ok(Math.abs(drive - Math.min(100, Math.max(0, delayed - 20) * 1)) < 1e-9, `min ${on.simMin}: drive formula and clamp`);
    if (drive > 0) sawDrive = true;
    if (delayed < previousDelayed) sawRelease = true;
    assert.ok(on['interoception.fullness'] >= off['interoception.fullness'], `min ${on.simMin}: delayed fullness term is non-negative`);
    if (on.simMin > 0) {
      assert.ok(on['interoception.fullness'] > off['interoception.fullness'], `min ${on.simMin}: delayed fullness term adds to fullness`);
    }
    previousDelayed = delayed;
  }
  assert.ok(sawDrive, 'scenario crosses mealTermination onset 20 mm');
  assert.ok(sawRelease, 'scenario shows release after the peak');
});

test('leptin defense scenarios are test-only direction replays covering phase-1 leptin and phase-3 adaptive/energy tone', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const names = ['leptin-deficit-defense', 'leptin-surplus-defense', 'leptin-default-control'];
  const results = {};
  for (const name of names) {
    const raw = JSON.parse(readFileSync(join(root, 'scenarios', `${name}.json`), 'utf8'));
    validateScenarioStrict(raw);
    assert.equal(raw.id, name);
    assert.equal(raw.source, null);
    assert.match(raw.note, /test-only/i, `${name} note marks test-only`);
    assert.match(raw.note, /design/i, `${name} note marks design`);
    assert.match(raw.note, /非人体/, `${name} note marks non-human`);
    assert.match(raw.note, /validated/i, `${name} note mentions not validated`);
    const output = execFileSync(
      process.execPath,
      ['tools/replay.mjs', '--manifest', 'body-modules.json', `scenarios/${name}.json`],
      { cwd: root, encoding: 'utf8' },
    );
    results[name] = JSON.parse(output);
    assert.equal(results[name].actionLagRounds, 1);
  }
  const deficit = results['leptin-deficit-defense'].observations;
  const surplus = results['leptin-surplus-defense'].observations;
  const control = results['leptin-default-control'].observations;
  assert.equal(deficit.length, surplus.length);
  assert.equal(deficit.length, control.length);
  for (let index = 0; index < deficit.length; index += 1) {
    const d = deficit[index];
    const s = surplus[index];
    const c = control[index];
    assert.equal(s.simMin, d.simMin);
    assert.equal(c.simMin, d.simMin);
    if (d.simMin === 0) {
      assert.equal(d['energyBalance.leptinRelative'], null);
      assert.equal(s['energyBalance.leptinRelative'], null);
      assert.equal(c['energyBalance.leptinRelative'], null);
      for (const entry of [d, s, c]) {
        assert.equal(entry['energyBalance.adaptiveThermogenesisKcal'], null, 'initial adaptive stays null');
        assert.equal(entry['energyBalance.totalExpenditureEnergyKcal'], 0);
        assert.equal(entry['interoception.energyToneMm'], 50);
      }
      continue;
    }
    assert.ok(Math.abs(d['energyBalance.leptinRelative'] - (1 + 0.75 * (10 / 16 - 1))) < 1e-12, 'deficit proxy');
    assert.ok(Math.abs(s['energyBalance.leptinRelative'] - (1 + 0.75 * (24 / 16 - 1))) < 1e-12, 'surplus proxy');
    assert.ok(d['energyBalance.leptinRelative'] < 1);
    assert.ok(s['energyBalance.leptinRelative'] > 1);
    assert.equal(c['energyBalance.leptinRelative'], null, 'control has no leptin parameters');

    const dExp = d['energyBalance.expenditureEnergyKcal'];
    const sExp = s['energyBalance.expenditureEnergyKcal'];
    const cExp = c['energyBalance.expenditureEnergyKcal'];
    assert.ok(dExp > 0 && sExp > 0 && cExp > 0);
    assert.ok(Math.abs(d['energyBalance.adaptiveThermogenesisKcal'] - dExp * -0.1) < 1e-12, 'deficit lowers adaptive expenditure');
    assert.ok(Math.abs(s['energyBalance.adaptiveThermogenesisKcal'] - sExp * 0.04) < 1e-12, 'surplus raises adaptive expenditure');
    assert.ok(d['energyBalance.adaptiveThermogenesisKcal'] < 0);
    assert.ok(s['energyBalance.adaptiveThermogenesisKcal'] > 0);
    assert.ok(Math.abs(d['energyBalance.totalExpenditureEnergyKcal'] - (dExp - dExp * 0.1)) < 1e-12);
    assert.ok(Math.abs(s['energyBalance.totalExpenditureEnergyKcal'] - (sExp + sExp * 0.04)) < 1e-12);
    assert.equal(c['energyBalance.adaptiveThermogenesisKcal'], null, 'control leaves adaptive disabled');
    assert.ok(Math.abs(c['energyBalance.totalExpenditureEnergyKcal'] - cExp) < 1e-12, 'control total equals raw expenditure');

    if (d.simMin === 1) {
      assert.equal(d['interoception.hunger'], c['interoception.hunger'], 'round 1 reads initial null leptinRelative');
      assert.equal(d['interoception.fullness'], c['interoception.fullness']);
      assert.equal(s['interoception.hunger'], c['interoception.hunger']);
      assert.equal(s['interoception.fullness'], c['interoception.fullness']);
      for (const entry of [d, s, c]) {
        assert.equal(entry['interoception.energyToneMm'], 50, 'round 1 reads initial null leptinRelative for energy tone');
      }
      continue;
    }
    assert.ok(d['interoception.hunger'] > c['interoception.hunger'], `min ${d.simMin}: deficit hunger above control`);
    assert.ok(c['interoception.hunger'] > s['interoception.hunger'], `min ${d.simMin}: control hunger above surplus`);
    assert.ok(d['interoception.fullness'] < c['interoception.fullness'], `min ${d.simMin}: deficit fullness below control`);
    assert.ok(c['interoception.fullness'] < s['interoception.fullness'], `min ${d.simMin}: control fullness below surplus`);
    const expectedDeficitTone = 50 + 15 * (d['energyBalance.leptinRelative'] - 1);
    const expectedSurplusTone = 50 + 15 * (s['energyBalance.leptinRelative'] - 1);
    assert.ok(Math.abs(d['interoception.energyToneMm'] - expectedDeficitTone) < 1e-12, `min ${d.simMin}: deficit energy tone`);
    assert.ok(Math.abs(s['interoception.energyToneMm'] - expectedSurplusTone) < 1e-12, `min ${d.simMin}: surplus energy tone`);
    assert.ok(d['interoception.energyToneMm'] < 50, `min ${d.simMin}: deficit energy tone below neutral`);
    assert.ok(s['interoception.energyToneMm'] > 50, `min ${d.simMin}: surplus energy tone above neutral`);
    assert.equal(c['interoception.energyToneMm'], 50, `min ${d.simMin}: default energy tone neutral`);
  }
});

test('thermal-seeking-cold-hot scenario is a test-only direction replay with both seeking directions and a zero-gain control', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const raw = JSON.parse(readFileSync(join(root, 'scenarios/thermal-seeking-cold-hot.json'), 'utf8'));
  validateScenarioStrict(raw);
  assert.equal(raw.id, 'thermal-seeking-cold-hot');
  assert.equal(raw.source, null);
  assert.match(raw.note, /test-only/i, 'note marks test-only');
  assert.match(raw.note, /design/i, 'note marks design');
  assert.match(raw.note, /非人体/, 'note marks non-human');
  assert.match(raw.note, /validated/i, 'note mentions not validated');

  const run = (extraArgs) => JSON.parse(execFileSync(
    process.execPath,
    ['tools/replay.mjs', '--manifest', 'body-modules.json', ...extraArgs, 'scenarios/thermal-seeking-cold-hot.json'],
    { cwd: root, encoding: 'utf8' },
  ));
  const enabled = run([]);
  const control = run(['--parameters', JSON.stringify({
    'interoception.thermalSeeking.coldGain': 0,
    'interoception.thermalSeeking.heatGain': 0,
  })]);
  assert.equal(enabled.scenario, 'thermal-seeking-cold-hot');
  assert.equal(enabled.actionLagRounds, 1);
  assert.equal(enabled.observations.length, raw.observe.atMin.length);
  assert.equal(control.observations.length, enabled.observations.length);

  let sawColdSeeking = false;
  let sawCoolingSeeking = false;
  let sawMarkedCooling = false;
  let sawNeutralWindow = false;
  for (let index = 0; index < enabled.observations.length; index += 1) {
    const on = enabled.observations[index];
    const off = control.observations[index];
    const label = `min ${on.simMin}`;
    assert.equal(on.simMin, raw.observe.atMin[index]);
    assert.equal(off.simMin, on.simMin);
    assert.equal(on['thermoregulation.coreTemperatureC'], off['thermoregulation.coreTemperatureC'], `${label}: gains do not alter core temperature`);
    assert.equal(on['interoception.heatMm'], off['interoception.heatMm'], `${label}: gains do not alter heatMm`);
    assert.equal(on['interoception.coldMm'], off['interoception.coldMm'], `${label}: gains do not alter coldMm`);
    assert.equal(off['interoception.warmthSeekingMm'], 0, `${label}: cold gain 0 disables warmth seeking`);
    assert.equal(off['interoception.coolingSeekingMm'], 0, `${label}: heat gain 0 disables cooling seeking`);
    const expectedWarmth = Math.min(100, Math.max(0, on['interoception.coldMm'] - 20));
    const expectedCooling = Math.min(100, Math.max(0, on['interoception.heatMm'] - 20));
    assert.ok(Math.abs(on['interoception.warmthSeekingMm'] - expectedWarmth) < 1e-9, `${label}: warmth seeking formula`);
    assert.ok(Math.abs(on['interoception.coolingSeekingMm'] - expectedCooling) < 1e-9, `${label}: cooling seeking formula`);
    assert.ok(on['interoception.warmthSeekingMm'] >= 0 && on['interoception.warmthSeekingMm'] <= 100);
    assert.ok(on['interoception.coolingSeekingMm'] >= 0 && on['interoception.coolingSeekingMm'] <= 100);
    if (on['interoception.warmthSeekingMm'] > 0) sawColdSeeking = true;
    if (on['interoception.coolingSeekingMm'] > 0) sawCoolingSeeking = true;
    if (on['interoception.coolingSeekingMm'] >= 60) sawMarkedCooling = true;
    if (on['interoception.coldMm'] <= 20 && on['interoception.heatMm'] <= 20) sawNeutralWindow = true;
  }
  assert.ok(sawColdSeeking, 'scenario shows cold direction warmth seeking');
  assert.ok(sawCoolingSeeking, 'scenario shows heat direction cooling seeking');
  assert.ok(sawMarkedCooling, 'scenario reaches marked cooling seeking >= 60 mm');
  assert.ok(sawNeutralWindow, 'scenario passes through an onset-neutral window');
});
