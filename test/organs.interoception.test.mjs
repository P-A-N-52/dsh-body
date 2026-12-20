import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  actionTypes,
  fields,
  heartbeat,
  id,
  initialState,
} from '../organs/human-organs/brain/interoception.ts';
import { loadParameters, setWorkerParameterConfig } from '../lib/parameters.js';

const BASELINE = {
  hunger: 50,
  fullness: 0,
  delayedSatietyMm: 0,
  mealTerminationDriveMm: 0,
  energyToneMm: 50,
  thirst: 0,
  oralThirstReliefFraction: 0,
  thirstProjectionAtSimulatedSeconds: 60,
  volumeThirstMm: 0,
  osmoticThirstMm: 0,
  volumeThirstMarked: false,
  oralThirstReliefMm: 0,
  oralThirstReliefActive: false,
  urinaryUrgency: 0,
  discomfort: 0,
  sexualArousalMm: 0,
  dyspneaMm: 0,
  stressMm: 0,
  acuteStressMm: 0,
  slowStressMm: 0,
  sleepinessMm: 0,
  dryMouthMm: 0,
  libidoMm: 0,
  ovarianEstradiolLaggedPmolL: null,
  ovarianProgesteroneLaggedNmolL: null,
  bowelUrgencyMm: 0,
  heatMm: 0,
  coldMm: 0,
  warmthSeekingMm: 0,
  coolingSeekingMm: 0,
  hypocalcemiaMm: 0,
  hypercalcemiaMm: 0,
  hypoglycemiaMm: 0,
  palpitationMm: 0,
  sweatDampMm: 0,
  muscleFatigueMm: 0,
  muscleFatigueAcuteMm: 0,
  uterineCrampMm: 0,
  mammaryFullnessMm: 0,
  hedonicCalmMm: 0,
  painMm: 0,
};
const parametersUrl = new URL('../organs/human-organs/brain/interoception.parameters.json', import.meta.url);
const parameterValues = loadParameters(parametersUrl);
const parameterFile = JSON.parse(readFileSync(parametersUrl, 'utf8'));

function round(inputs = {}, beat = heartbeat) {
  const parts = {
    interoception: inputs.interoception,
    stomach: inputs.stomach,
    stomachSensory: inputs.sensory,
    stomachGhrelin: inputs.ghrelin,
    duodenum: inputs.duodenum,
    hypothalamusThirst: inputs.thirst,
    bladder: inputs.bladder,
    uterus: inputs.uterus,
    sexualResponse: inputs.sexualResponse,
    bloodOxygen: inputs.bloodOxygen,
    adrenal: inputs.adrenal,
    pineal: inputs.pineal,
    sleep: inputs.sleep,
    salivaryGlands: inputs.salivaryGlands,
    mammaryGlands: inputs.mammaryGlands,
    testes: inputs.testes,
    thermoregulation: inputs.thermoregulation,
    bloodCalcium: inputs.bloodCalcium,
    esophagus: inputs.esophagus,
    colon: inputs.colon,
    glucose: inputs.glucose,
    heart: inputs.heart,
    blood: inputs.blood,
    physicalActivity: inputs.physicalActivity,
    skin: inputs.skin,
    reward: inputs.reward,
    ovaries: inputs.ovaries,
    pituitary: inputs.pituitary,
    autonomic: inputs.autonomic,
    muscleHead: inputs.muscleHead,
    muscleTrunk: inputs.muscleTrunk,
    muscleLimbs: inputs.muscleLimbs,
    muscleCondition: inputs.muscleCondition,
    energyBalance: inputs.energyBalance,
    smallIntestine: inputs.smallIntestine,
  };
  let written;
  beat({
    read: (partId) => partId === undefined ? { simulatedSeconds: inputs.snapshotSeconds ?? 0 } : parts[partId],
    actions: [],
    dt: inputs.dt ?? 60,
    simulatedSeconds: inputs.simulatedSeconds ?? 60,
    write: (next) => { written = next; },
    ...(inputs.published === undefined ? {} : {
      readPublished: (partId) => inputs.published?.[partId],
    }),
  });
  return written;
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

test('interoception exports the organ module contract', () => {
  assert.equal(id, 'interoception');
  assert.deepEqual(actionTypes, []);
  assert.deepEqual(fields, {
    hunger: { unit: 'mm', mode: 'absolute' },
    fullness: { unit: 'mm', mode: 'absolute' },
    delayedSatietyMm: { unit: 'mm', mode: 'absolute' },
    mealTerminationDriveMm: { unit: 'mm', mode: 'absolute' },
    energyToneMm: { unit: 'mm', mode: 'absolute' },
    thirst: { unit: 'mm', mode: 'absolute' },
    oralThirstReliefFraction: { unit: '1', mode: 'absolute' },
    thirstProjectionAtSimulatedSeconds: { unit: 's', mode: 'absolute' },
    volumeThirstMm: { unit: 'mm', mode: 'absolute' },
    osmoticThirstMm: { unit: 'mm', mode: 'absolute' },
    volumeThirstMarked: { unit: '1', mode: 'absolute' },
    oralThirstReliefMm: { unit: 'mm', mode: 'absolute' },
    oralThirstReliefActive: { unit: '1', mode: 'absolute' },
    urinaryUrgency: { unit: 'mm', mode: 'absolute' },
    discomfort: { unit: 'mm', mode: 'absolute' },
    sexualArousalMm: { unit: 'mm', mode: 'absolute' },
    dyspneaMm: { unit: 'mm', mode: 'absolute' },
    stressMm: { unit: 'mm', mode: 'absolute' },
    acuteStressMm: { unit: 'mm', mode: 'absolute' },
    slowStressMm: { unit: 'mm', mode: 'absolute' },
    sleepinessMm: { unit: 'mm', mode: 'absolute' },
    dryMouthMm: { unit: 'mm', mode: 'absolute' },
    libidoMm: { unit: 'mm', mode: 'absolute' },
    ovarianEstradiolLaggedPmolL: { unit: 'pmol/L', mode: 'absolute' },
    ovarianProgesteroneLaggedNmolL: { unit: 'nmol/L', mode: 'absolute' },
    bowelUrgencyMm: { unit: 'mm', mode: 'absolute' },
    heatMm: { unit: 'mm', mode: 'absolute' },
    coldMm: { unit: 'mm', mode: 'absolute' },
    warmthSeekingMm: { unit: 'mm', mode: 'absolute' },
    coolingSeekingMm: { unit: 'mm', mode: 'absolute' },
    hypocalcemiaMm: { unit: 'mm', mode: 'absolute' },
    hypercalcemiaMm: { unit: 'mm', mode: 'absolute' },
    hypoglycemiaMm: { unit: 'mm', mode: 'absolute' },
    palpitationMm: { unit: 'mm', mode: 'absolute' },
    sweatDampMm: { unit: 'mm', mode: 'absolute' },
    muscleFatigueMm: { unit: 'mm', mode: 'absolute' },
    muscleFatigueAcuteMm: { unit: 'mm', mode: 'absolute' },
    uterineCrampMm: { unit: 'mm', mode: 'absolute' },
    mammaryFullnessMm: { unit: 'mm', mode: 'absolute' },
    hedonicCalmMm: { unit: 'mm', mode: 'absolute' },
    painMm: { unit: 'mm', mode: 'absolute' },
  });
  assert.deepEqual(initialState, {
    ...BASELINE,
    oralThirstReliefFraction: null,
    thirstProjectionAtSimulatedSeconds: null,
    muscleFatigueAcuteMm: null,
  });
});

test('no inputs give the fasting baseline and no thirst or bladder drive', () => {
  assert.deepEqual(round(), BASELINE);
});

test('the thirst fallback is a design parameter and drives the fallback output', () => {
  const fallback = parameterValues['interoception.thirst.fallbackMm'];
  const entry = parameterFile.parameters.find(
    (parameter) => parameter.id === 'interoception.thirst.fallbackMm',
  );
  assert.equal(fallback, 0);
  assert.equal(entry?.status, 'design');
  assert.equal(entry?.source, 'SRC-HUGHES-2018');
  assert.equal(initialState.thirst, fallback);
  assert.equal(round().thirst, fallback);
  assert.equal(round({ thirst: { thirst: Number.NaN } }).thirst, fallback);
});

test('the discomfort onset is a 70 mm design parameter with no source', () => {
  const onset = parameterValues['interoception.discomfort.onsetMm'];
  const entry = parameterFile.parameters.find(
    (parameter) => parameter.id === 'interoception.discomfort.onsetMm',
  );
  assert.equal(onset, 70);
  assert.equal(entry?.unit, 'mm');
  assert.equal(entry?.status, 'design');
  assert.equal(entry?.source, null);
  assert.deepEqual(fields.discomfort, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.discomfort, 0);
});

test('ghrelin at half the fasting baseline lowers hunger and raises fullness', () => {
  assert.deepEqual(
    round({ ghrelin: { relativeConcentration: 0.5 } }),
    { ...BASELINE, hunger: 40, fullness: 10 },
  );
});

test('full mechanical input raises fullness and lowers hunger', () => {
  assert.deepEqual(
    round({ sensory: { mechanical: 1 } }),
    { ...BASELINE, hunger: 30, fullness: 43, discomfort: 0 },
  );
});

test('overfullness adds to fullness only, and zero overfullness keeps the old readings', () => {
  assert.deepEqual(round({ sensory: { mechanical: 0.5, overfullnessMm: 0 } }), {
    ...BASELINE, hunger: 40, fullness: 21.5, discomfort: 0,
  });
  assert.deepEqual(
    round({ sensory: { mechanical: 0.5, overfullnessMm: 10 } }),
    { ...BASELINE, hunger: 40, fullness: 26.5, discomfort: 0 },
  );
  assert.equal(round({ sensory: { overfullnessMm: 100 } }).fullness, 50);
  assert.equal(round({ sensory: { overfullnessMm: 100 } }).hunger, 50);
  assert.equal(round({ sensory: { overfullnessMm: 100 } }).discomfort, 0);
});

test('overfullness clamps, falls back to zero, and stays monotonic', () => {
  assert.equal(round({ sensory: { overfullnessMm: 250 } }).fullness, 50);
  assert.equal(round({ sensory: { overfullnessMm: -20 } }).fullness, 0);
  assert.equal(round({ sensory: { overfullnessMm: Number.NaN } }).fullness, 0);
  // 输入侧非有限一律按缺失默认 0（finiteOr 惯例）；钳位只作用于有限输入。
  assert.equal(round({ sensory: { overfullnessMm: Number.POSITIVE_INFINITY } }).fullness, 0);
  assert.equal(round({ sensory: {} }).fullness, 0);
  let previous = -1;
  for (const overfullnessMm of [0, 10, 30, 60, 99, 100]) {
    const value = round({ sensory: { mechanical: 0, overfullnessMm } }).fullness;
    assert.ok(value >= previous, `fullness must not decrease as overfullness rises past ${overfullnessMm}`);
    previous = value;
  }
});

test('overfullness distinguishes a 1.2 L from a 5 L stomach through the chain', () => {
  // gastric-sensory defaults: mechanical saturates at 1 for both; overfullness is 10 vs 100 mm.
  const small = round({ sensory: { mechanical: 1, overfullnessMm: 10 } });
  const large = round({ sensory: { mechanical: 1, overfullnessMm: 100 } });
  assert.equal(small.fullness, 48);
  assert.equal(large.fullness, 93);
  assert.ok(large.fullness > small.fullness);
});

test('the overfullness gain parameter is a design placeholder with no source', () => {
  const entry = parameterFile.parameters.find(
    (item) => item.id === 'interoception.fullness.overfullnessGainMmPerMm',
  );
  assert.ok(entry, 'interoception.fullness.overfullnessGainMmPerMm must be declared');
  assert.equal(entry.value, 0.5);
  assert.equal(entry.unit, 'mm/mm');
  assert.equal(entry.status, 'design');
  assert.equal(entry.source, null);
  assert.equal(loadParameters(parametersUrl)['interoception.fullness.overfullnessGainMmPerMm'], 0.5);
});

test('nutrient exposure at 10 kcal/min saturates fullness and clamps hunger at zero', () => {
  assert.deepEqual(
    round({ duodenum: { nutrientExposure: 10 } }),
    { ...BASELINE, hunger: 0, fullness: 100, discomfort: 100 },
  );
});

test('thirst passes through from the hypothalamic drive and clamps to 0-100 mm', () => {
  assert.deepEqual(
    round({ thirst: { thirst: 20 } }),
    { ...BASELINE, thirst: 20, osmoticThirstMm: 20 },
  );
  assert.equal(round({ thirst: { thirst: -5 } }).thirst, 0);
  assert.equal(round({ thirst: { thirst: 250 } }).thirst, 100);
  assert.equal(round({ thirst: { thirst: 250 } }).discomfort, 100);
});

test('a stale stomach readout cannot renew oral relief, and relief alone cannot create thirst', () => {
  const stale = round({
    snapshotSeconds: 120,
    stomach: { deliveredWaterMl: 20, lastIntakeAt: 60 },
    interoception: { oralThirstReliefFraction: 0.5 },
    thirst: { thirst: 80 },
  });
  assertClose(stale.oralThirstReliefFraction, 0.353553390593, 'old signal only decays');
  assertClose(stale.thirst, 51.7157287525, 'slow drive reduced by residual relief only');
  const hydrated = round({
    snapshotSeconds: 60,
    stomach: { deliveredWaterMl: 10000, lastIntakeAt: 60 },
    thirst: { thirst: 0 },
  });
  assertClose(hydrated.oralThirstReliefFraction, 0.707106781187, 'large sip is bounded and decays');
  assert.equal(hydrated.thirst, 0);
});

test('elapsed relief decays before a fresh dose, and a future stamp cannot amplify it', () => {
  for (const [stamp, expectedRelief] of [[60, 0.441941738242], [240, 0.530330085890]]) {
    const next = round({
      snapshotSeconds: 180,
      simulatedSeconds: 240,
      stomach: { deliveredWaterMl: 20, lastIntakeAt: 180 },
      interoception: { oralThirstReliefFraction: 0.5, thirstProjectionAtSimulatedSeconds: stamp },
    });
    assertClose(next.oralThirstReliefFraction, expectedRelief, `relief saved at ${stamp}s`);
  }
});

test('urinary urgency scales bladder volume against the 410 mL design anchor', () => {
  assert.equal(round({ bladder: { volumeMl: 0 } }).urinaryUrgency, 0);
  assert.equal(round({ bladder: { volumeMl: 205 } }).urinaryUrgency, 50);
  assert.equal(round({ bladder: { volumeMl: 410 } }).urinaryUrgency, 100);
  assert.equal(round({ bladder: { volumeMl: 820 } }).urinaryUrgency, 100);
  assert.equal(round({ bladder: { volumeMl: -30 } }).urinaryUrgency, 0);
});

test('urinary urgency saturates after 410 mL, so discomfort saturates there too', () => {
  assert.equal(round({ bladder: { volumeMl: 410 } }).discomfort, 100);
  assert.equal(round({ bladder: { volumeMl: 820 } }).discomfort, 100);
});

test('discomfort stays at zero at and below the 70 mm onset', () => {
  assert.equal(round({ thirst: { thirst: 70 } }).discomfort, 0);
  assert.equal(round({ thirst: { thirst: 65 } }).discomfort, 0);
  assert.equal(round({ bladder: { volumeMl: 287 } }).discomfort, 0);
  assert.equal(round({ sensory: { mechanical: 0.7 } }).discomfort, 0);
  assert.equal(round({ ghrelin: { relativeConcentration: 1.4 } }).discomfort, 0);
});

test('each feeling at 85 mm yields 50 discomfort', () => {
  assert.equal(round({ ghrelin: { relativeConcentration: 2.75 } }).hunger, 85);
  assert.equal(round({ ghrelin: { relativeConcentration: 2.75 } }).discomfort, 50);
  assert.equal(round({ sensory: { mechanical: 1 }, ghrelin: { relativeConcentration: 1 } }).fullness, 43);
  assert.equal(round({ sensory: { mechanical: 1 }, ghrelin: { relativeConcentration: 1 } }).discomfort, 0);
  assert.equal(round({ thirst: { thirst: 85 } }).discomfort, 50);
  assert.equal(round({ bladder: { volumeMl: 348.5 } }).urinaryUrgency, 85);
  assert.equal(round({ bladder: { volumeMl: 348.5 } }).discomfort, 50);
});

test('uterine cramps enter discomfort as the fifth channel and expose uterineCrampMm', () => {
  assert.deepEqual(
    round({ uterus: { crampMm: 85 } }),
    { ...BASELINE, discomfort: 50, uterineCrampMm: 85, painMm: 85 },
  );
  assert.equal(round({ uterus: { crampMm: 70 } }).discomfort, 0);
  assert.equal(round({ uterus: { crampMm: 100 } }).discomfort, 100);
  assert.equal(round({ uterus: { crampMm: -20 } }).discomfort, 0);
  assert.equal(round({ uterus: { crampMm: 250 } }).discomfort, 100);
  assert.equal(round({ thirst: { thirst: 100 }, uterus: { crampMm: 85 } }).discomfort, 100);
});

test('missing, NaN or non-finite crampMm counts as zero', () => {
  for (const uterus of [
    {},
    { crampMm: Number.NaN },
    { crampMm: Number.POSITIVE_INFINITY },
    { crampMm: Number.NEGATIVE_INFINITY },
  ]) {
    assert.deepEqual(round({ uterus }), BASELINE);
  }
});

test('the fifth channel is inert without a uterus part', () => {
  assert.deepEqual(round(), round({ uterus: { crampMm: 0 } }));
  assert.deepEqual(
    round({ thirst: { thirst: 85 } }),
    round({ thirst: { thirst: 85 }, uterus: { crampMm: 0 } }),
  );
  assert.deepEqual(round({ uterus: undefined }), BASELINE);
});

test('esophageal choking enters discomfort as a soft read', () => {
  assert.equal(round({ esophagus: { chokingMm: 85 } }).discomfort, 50);
  assert.equal(round({ esophagus: { chokingMm: 70 } }).discomfort, 0);
  assert.equal(round({ esophagus: { chokingMm: 100 } }).discomfort, 100);
  assert.equal(round({ esophagus: { chokingMm: -20 } }).discomfort, 0);
  assert.equal(round({ esophagus: { chokingMm: 250 } }).discomfort, 100);
  assert.equal(round({ thirst: { thirst: 100 }, esophagus: { chokingMm: 85 } }).discomfort, 100);
});

test('missing, NaN or non-finite chokingMm counts as zero', () => {
  for (const esophagus of [
    undefined,
    {},
    { chokingMm: Number.NaN },
    { chokingMm: Number.POSITIVE_INFINITY },
    { chokingMm: Number.NEGATIVE_INFINITY },
  ]) {
    assert.deepEqual(round({ esophagus }), BASELINE);
  }
});

test('mammary fullness enters discomfort as the sixth channel', () => {
  assert.equal(round({ mammaryGlands: { fullnessMm: 85 } }).discomfort, 50);
  assert.equal(round({ mammaryGlands: { fullnessMm: 70 } }).discomfort, 0);
  assert.equal(round({ mammaryGlands: { fullnessMm: 65 } }).discomfort, 0);
  assert.equal(round({ mammaryGlands: { fullnessMm: 100 } }).discomfort, 100);
  assert.equal(round({ mammaryGlands: { fullnessMm: -20 } }).discomfort, 0);
  assert.equal(round({ mammaryGlands: { fullnessMm: 250 } }).discomfort, 100);
  assert.equal(
    round({ mammaryGlands: { fullnessMm: 100 } }).fullness,
    0,
    'gastric fullness is a separate readout',
  );
  assert.equal(
    round({ thirst: { thirst: 100 }, mammaryGlands: { fullnessMm: 85 } }).discomfort,
    100,
  );
});

test('missing, NaN or non-finite mammary fullness counts as zero', () => {
  for (const mammaryGlands of [
    undefined,
    {},
    { fullnessMm: Number.NaN },
    { fullnessMm: Number.POSITIVE_INFINITY },
    { fullnessMm: Number.NEGATIVE_INFINITY },
  ]) {
    assert.deepEqual(round({ mammaryGlands }), BASELINE);
  }
});

test('the sixth channel is inert without mammary glands', () => {
  assert.deepEqual(round(), round({ mammaryGlands: { fullnessMm: 0 } }));
  assert.deepEqual(
    round({ thirst: { thirst: 85 } }),
    round({ thirst: { thirst: 85 }, mammaryGlands: { fullnessMm: 0 } }),
  );
});

test('sexual arousal is a 0-100 mm readout with a zero baseline', () => {
  assert.deepEqual(fields.sexualArousalMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.sexualArousalMm, 0);
  assert.equal(round().sexualArousalMm, 0);
});

test('sexualResponse arousalMm passes through as sexualArousalMm', () => {
  assert.deepEqual(
    round({ sexualResponse: { arousalMm: 72 } }),
    { ...BASELINE, sexualArousalMm: 72 },
  );
  assert.equal(round({ sexualResponse: { arousalMm: 0 } }).sexualArousalMm, 0);
});

test('missing, missing field, NaN or non-finite sexual arousal counts as zero', () => {
  for (const sexualResponse of [
    undefined,
    {},
    { arousalMm: Number.NaN },
    { arousalMm: Number.POSITIVE_INFINITY },
    { arousalMm: Number.NEGATIVE_INFINITY },
  ]) {
    assert.deepEqual(round({ sexualResponse }), BASELINE);
  }
});

test('sexual arousal clamps to 0-100 and never enters discomfort', () => {
  assert.equal(round({ sexualResponse: { arousalMm: -5 } }).sexualArousalMm, 0);
  assert.equal(round({ sexualResponse: { arousalMm: 250 } }).sexualArousalMm, 100);
  for (const arousalMm of [72, 85, 100]) {
    const next = round({ sexualResponse: { arousalMm } });
    assert.equal(next.sexualArousalMm, arousalMm);
    assert.equal(next.discomfort, 0);
  }
});

test('sexual arousal leaves the legacy five channels point-identical', () => {
  const withoutSexual = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    uterus: { crampMm: 85 },
  });
  const withSexual = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    uterus: { crampMm: 85 },
    sexualResponse: { arousalMm: 100 },
  });
  assert.deepEqual(withoutSexual, {
    ...BASELINE,
    thirst: 85,
    osmoticThirstMm: 85,
    urinaryUrgency: 50,
    discomfort: 50,
    uterineCrampMm: 85,
    painMm: 85,
  });
  assert.deepEqual(
    { ...withSexual, sexualArousalMm: withoutSexual.sexualArousalMm },
    withoutSexual,
  );
  assert.equal(withSexual.sexualArousalMm, 100);
});

test('libido is a 0-100 mm readout with a zero baseline', () => {
  assert.deepEqual(fields.libidoMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.libidoMm, 0);
  assert.equal(round().libidoMm, 0);
});

function expectedMaleEndocrineLibidoMm(t, { maxMm = 56.25, k = 0.5, hill = 3 } = {}) {
  if (!(t > 0)) return 0;
  return Math.min(100, Math.max(0, maxMm / (1 + (k / t) ** hill)));
}

test('round-start testosterone drives libidoMm with a bounded Hill curve anchored at 50 mm', () => {
  assert.equal(round({ testes: { testosteroneRelative: -1 } }).libidoMm, 0);
  assert.equal(round({ testes: { testosteroneRelative: 0 } }).libidoMm, 0);
  assert.equal(round({ testes: { testosteroneRelative: 1 } }).libidoMm, 50);

  for (const t of [0.2, 0.3, 0.5, 0.7, 0.8, 0.9, 1.1, 1.2, 1.5, 2, 10]) {
    assertClose(
      round({ testes: { testosteroneRelative: t } }).libidoMm,
      expectedMaleEndocrineLibidoMm(t),
      `testosterone ${t}`,
    );
  }

  // Normal range is flatter than the old 100 mm/1 linear slope and flatter than the low-T drop zone.
  const lowSlope = (
    round({ testes: { testosteroneRelative: 0.7 } }).libidoMm
    - round({ testes: { testosteroneRelative: 0.3 } }).libidoMm
  ) / 0.4;
  const normalSlope = (
    round({ testes: { testosteroneRelative: 1.2 } }).libidoMm
    - round({ testes: { testosteroneRelative: 0.8 } }).libidoMm
  ) / 0.4;
  const circadianSpan = round({ testes: { testosteroneRelative: 1.1 } }).libidoMm
    - round({ testes: { testosteroneRelative: 0.9 } }).libidoMm;
  assert.ok(lowSlope > 70, `low-T slope should stay steep (got ${lowSlope})`);
  assert.ok(normalSlope < 25, `normal-range slope should be flattened (got ${normalSlope})`);
  assert.ok(lowSlope > normalSlope * 3, 'low-T slope must clearly exceed normal-range slope');
  assert.ok(circadianSpan > 0 && circadianSpan < 5, `normal circadian span stays mild (${circadianSpan})`);

  // Bounded asymptote below 100 mm even for very high testosterone.
  const veryHigh = round({ testes: { testosteroneRelative: 1e12 } }).libidoMm;
  assertClose(veryHigh, 56.25, 'bounded male libido asymptote', 1e-9);
});

test('missing, missing field, NaN or non-finite testosterone counts as zero libido', () => {
  for (const testes of [
    undefined,
    {},
    { testosteroneRelative: Number.NaN },
    { testosteroneRelative: Number.POSITIVE_INFINITY },
    { testosteroneRelative: Number.NEGATIVE_INFINITY },
    { testosteroneRelative: '1' },
  ]) {
    assert.equal(round({ testes }).libidoMm, 0, String(testes));
  }
});

test('libido is a readout: other readings and discomfort stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const withLibido = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    testes: { testosteroneRelative: 2 },
  });
  assertClose(
    withLibido.libidoMm,
    expectedMaleEndocrineLibidoMm(2) - 25,
    'high testosterone minus 0.5 * discomfort(50)',
  );
  assert.equal(withLibido.discomfort, baseline.discomfort);
  assert.deepEqual({ ...withLibido, libidoMm: baseline.libidoMm }, baseline);
});

test('blood oxygen deficit drives a 0-100 mm dyspnea readout', () => {
  assert.deepEqual(fields.dyspneaMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.dyspneaMm, 0);
  assert.equal(round().dyspneaMm, 0);
  assert.equal(round({ bloodOxygen: { oxygenDeficit: 0.2 } }).dyspneaMm, 20);
  assert.equal(round({ bloodOxygen: { oxygenDeficit: 1 } }).dyspneaMm, 100);
  assert.equal(round({ bloodOxygen: { oxygenDeficit: 1.5 } }).dyspneaMm, 100);
  assert.equal(round({ bloodOxygen: { oxygenDeficit: -0.2 } }).dyspneaMm, 0);
  assert.equal(round({ bloodOxygen: { oxygenDeficit: 1 } }).discomfort, 0);
});

test('missing, missing field, NaN or non-finite oxygen deficit counts as zero dyspnea', () => {
  for (const bloodOxygen of [
    undefined,
    {},
    { oxygenDeficit: Number.NaN },
    { oxygenDeficit: Number.POSITIVE_INFINITY },
    { oxygenDeficit: Number.NEGATIVE_INFINITY },
  ]) {
    assert.deepEqual(round({ bloodOxygen }), BASELINE);
  }
});

test('dyspnea is a readout: other readings and discomfort stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const withDeficit = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    bloodOxygen: { oxygenDeficit: 1 },
  });
  assert.equal(withDeficit.dyspneaMm, 100);
  assert.equal(withDeficit.discomfort, baseline.discomfort);
  assert.deepEqual({ ...withDeficit, dyspneaMm: 0 }, baseline);
});

test('discomfort takes the strongest feeling instead of summing them', () => {
  const allAt85 = round({
    sensory: { mechanical: 1 },
    ghrelin: { relativeConcentration: 3.75 },
    duodenum: { nutrientExposure: 8 },
    thirst: { thirst: 85 },
    bladder: { volumeMl: 348.5 },
  });
  assert.deepEqual(
    allAt85,
    {
      ...BASELINE,
      hunger: 45,
      fullness: 68,
      thirst: 85,
      osmoticThirstMm: 85,
      urinaryUrgency: 85,
      discomfort: 50,
    },
  );

  const oneAt100 = round({
    sensory: { mechanical: 1 },
    ghrelin: { relativeConcentration: 3.75 },
    duodenum: { nutrientExposure: 8 },
    thirst: { thirst: 100 },
    bladder: { volumeMl: 348.5 },
  });
  assert.deepEqual(
    oneAt100,
    {
      ...BASELINE,
      hunger: 45,
      fullness: 68,
      thirst: 100,
      osmoticThirstMm: 100,
      urinaryUrgency: 85,
      discomfort: 100,
    },
  );
});

test('thirst and bladder readings leave hunger and fullness untouched', () => {
  assert.deepEqual(
    round({ thirst: { thirst: 0 }, bladder: { volumeMl: 410 } }),
    { ...BASELINE, thirst: 0, urinaryUrgency: 100, discomfort: 100 },
  );
});

test('core temperature drives heat and cold readouts with a zero baseline', () => {
  assert.deepEqual(fields.heatMm, { unit: 'mm', mode: 'absolute' });
  assert.deepEqual(fields.coldMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.heatMm, 0);
  assert.equal(initialState.coldMm, 0);
  assert.equal(round().heatMm, 0);
  assert.equal(round().coldMm, 0);
});

test('hot core temperatures raise heatMm and clamp at 100', () => {
  assert.equal(round({ thermoregulation: { coreTemperatureC: 37 } }).heatMm, 0);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 38 } }).heatMm, 50);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 38.5 } }).heatMm, 75);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 39 } }).heatMm, 100);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 40 } }).heatMm, 100);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 36 } }).heatMm, 0);
});

test('cold core temperatures raise coldMm and clamp at 100', () => {
  assert.equal(round({ thermoregulation: { coreTemperatureC: 37 } }).coldMm, 0);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 36 } }).coldMm, 50);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 35.5 } }).coldMm, 75);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 35 } }).coldMm, 100);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 30 } }).coldMm, 100);
  assert.equal(round({ thermoregulation: { coreTemperatureC: 38 } }).coldMm, 0);
});

test('missing or invalid thermoregulation counts as zero heat and cold', () => {
  for (const thermoregulation of [
    undefined,
    null,
    {},
    { coreTemperatureC: null },
    { coreTemperatureC: Number.NaN },
    { coreTemperatureC: Number.POSITIVE_INFINITY },
    { coreTemperatureC: Number.NEGATIVE_INFINITY },
    { coreTemperatureC: '38' },
    42,
  ]) {
    const next = round({ thermoregulation });
    assert.equal(next.heatMm, 0, String(thermoregulation));
    assert.equal(next.coldMm, 0, String(thermoregulation));
    assert.deepEqual(next, BASELINE);
  }
});

test('heat and cold are readouts: discomfort and other readings stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const hot = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    thermoregulation: { coreTemperatureC: 40 },
  });
  const cold = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    thermoregulation: { coreTemperatureC: 34 },
  });
  assert.equal(hot.heatMm, 100);
  assert.equal(cold.coldMm, 100);
  assert.equal(hot.discomfort, baseline.discomfort);
  assert.equal(cold.discomfort, baseline.discomfort);
  assert.ok(hot.coolingSeekingMm > 0 && cold.warmthSeekingMm > 0);
  assert.deepEqual({ ...hot, heatMm: 0, coldMm: 0, coolingSeekingMm: 0 }, baseline);
  assert.deepEqual({ ...cold, heatMm: 0, coldMm: 0, warmthSeekingMm: 0 }, baseline);
});

test('memoryless readouts stay independent of previous interoception while sweatDampMm and muscleFatigueMm decay', () => {
  let written;
  heartbeat({
    read: (partId) => (
      partId === 'interoception'
        ? {
          hunger: 100,
          fullness: 100,
          thirst: 100,
          urinaryUrgency: 100,
          discomfort: 100,
          sexualArousalMm: 100,
          dyspneaMm: 100,
          stressMm: 100,
          sleepinessMm: 100,
          dryMouthMm: 100,
          libidoMm: 100,
          bowelUrgencyMm: 100,
          heatMm: 100,
          coldMm: 100,
          hypocalcemiaMm: 100,
          hypercalcemiaMm: 100,
          hypoglycemiaMm: 100,
          palpitationMm: 100,
          uterineCrampMm: 100,
          sweatDampMm: 80,
          muscleFatigueMm: 80,
        }
        : undefined
    ),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
  });
  const expectedSweat = 80 * Math.pow(0.5, 1 / 5);
  const expectedFatigue = 80 * Math.pow(0.5, 1 / 30);
  assertClose(written.sweatDampMm, expectedSweat, 'sweatDampMm 5-min half-time decay');
  assertClose(written.muscleFatigueMm, expectedFatigue, 'muscleFatigueMm 30-min half-time decay');
  assert.deepEqual(
    { ...written, sweatDampMm: 0, muscleFatigueMm: 0, muscleFatigueAcuteMm: 0 },
    BASELINE,
  );
});

test('negative inputs clamp to zero before the gains', () => {
  assert.deepEqual(
    round({
      sensory: { mechanical: -5 },
      ghrelin: { relativeConcentration: -2 },
      duodenum: { nutrientExposure: -3 },
    }),
    { ...BASELINE, hunger: 30, fullness: 20 },
  );
});

test('oversized inputs clamp outputs to the 0-100 band and stay finite', () => {
  const cases = [
    round({
      sensory: { mechanical: 5 },
      ghrelin: { relativeConcentration: 10 },
      duodenum: { nutrientExposure: 1e9 },
    }),
    round({ ghrelin: { relativeConcentration: 10 } }),
    round({ duodenum: { nutrientExposure: 1e9 } }),
  ];
  const overflow = round({ duodenum: { nutrientExposure: Number.MAX_VALUE } });
  assert.deepEqual(cases[0], { ...BASELINE, hunger: 0, fullness: 100, discomfort: 100 });
  assert.deepEqual(cases[1], { ...BASELINE, hunger: 100, fullness: 0, discomfort: 100 });
  assert.deepEqual(cases[2], { ...BASELINE, hunger: 0, fullness: 100, discomfort: 100 });
  assert.deepEqual(overflow, { ...BASELINE, hunger: 0, fullness: 100, discomfort: 100 });
  for (const next of [...cases, overflow]) {
    assert.ok(Number.isFinite(next.hunger));
    assert.ok(Number.isFinite(next.fullness));
    assert.ok(Number.isFinite(next.thirst));
    assert.ok(Number.isFinite(next.urinaryUrgency));
    assert.ok(Number.isFinite(next.discomfort));
    assert.ok(Number.isFinite(next.sexualArousalMm));
    assert.ok(Number.isFinite(next.dyspneaMm));
  }
});

test('simultaneous overflow inputs fall back instead of writing NaN', () => {
  const next = round({
    ghrelin: { relativeConcentration: Number.MAX_VALUE },
    duodenum: { nutrientExposure: Number.MAX_VALUE },
  });
  assert.deepEqual(next, BASELINE);
});

test('NaN and missing readings fall back without producing NaN', () => {
  assert.deepEqual(
    round({
      sensory: { mechanical: Number.NaN },
      ghrelin: { relativeConcentration: Number.NaN },
      duodenum: { nutrientExposure: Number.NaN },
      thirst: { thirst: Number.NaN },
      bladder: { volumeMl: Number.NaN },
      adrenal: { cortisolNmolL: Number.NaN },
      pineal: { melatoninRelative: Number.NaN },
    }),
    BASELINE,
  );
  for (const next of [
    round({ sensory: {}, ghrelin: {}, duodenum: {}, thirst: {}, bladder: {} }),
    round(),
  ]) {
    assert.deepEqual(next, BASELINE);
  }
});

test('stress and sleepiness are 0-100 mm readouts with a zero baseline', () => {
  assert.deepEqual(fields.stressMm, { unit: 'mm', mode: 'absolute' });
  assert.deepEqual(fields.sleepinessMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.stressMm, 0);
  assert.equal(initialState.sleepinessMm, 0);
  assert.equal(round().stressMm, 0);
  assert.equal(round().sleepinessMm, 0);
});

test('cortisol above the 180 nmol/L baseline drives stressMm and clamps at 0-100', () => {
  assert.equal(round({ adrenal: { cortisolNmolL: 90 } }).stressMm, 0);
  assert.equal(round({ adrenal: { cortisolNmolL: 180 } }).stressMm, 0);
  assert.equal(round({ adrenal: { cortisolNmolL: 360 } }).stressMm, 50);
  assert.equal(round({ adrenal: { cortisolNmolL: 540 } }).stressMm, 100);
  assert.equal(round({ adrenal: { cortisolNmolL: 720 } }).stressMm, 100);
});

test('melatonin above the 0.2 trough drives sleepinessMm and clamps at 0-100', () => {
  assert.equal(round({ pineal: { melatoninRelative: 0 } }).sleepinessMm, 0);
  assert.equal(round({ pineal: { melatoninRelative: 0.2 } }).sleepinessMm, 0);
  assertClose(
    round({ pineal: { melatoninRelative: 1 } }).sleepinessMm,
    50,
    'relative concentration 1',
  );
  assertClose(
    round({ pineal: { melatoninRelative: 1.8 } }).sleepinessMm,
    100,
    '02:00 peak',
  );
  assert.equal(round({ pineal: { melatoninRelative: 2 } }).sleepinessMm, 100);
});

test('missing, missing field, NaN or non-finite adrenal and pineal readings count as zero', () => {
  for (const adrenal of [
    undefined,
    {},
    { cortisolNmolL: Number.NaN },
    { cortisolNmolL: Number.POSITIVE_INFINITY },
    { cortisolNmolL: Number.NEGATIVE_INFINITY },
  ]) {
    assert.equal(round({ adrenal }).stressMm, 0, `adrenal ${String(adrenal)}`);
  }
  for (const pineal of [
    undefined,
    {},
    { melatoninRelative: Number.NaN },
    { melatoninRelative: Number.POSITIVE_INFINITY },
    { melatoninRelative: Number.NEGATIVE_INFINITY },
  ]) {
    assert.equal(round({ pineal }).sleepinessMm, 0, `pineal ${String(pineal)}`);
  }
});

test('stress and sleepiness are readouts: other readings and discomfort stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const withAxes = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    adrenal: { cortisolNmolL: 540 },
    pineal: { melatoninRelative: 1.8 },
  });
  assert.equal(withAxes.stressMm, 100);
  assertClose(withAxes.sleepinessMm, 100, 'sleepiness at the melatonin peak');
  assert.equal(withAxes.discomfort, baseline.discomfort);
  assert.deepEqual(
    { ...withAxes, stressMm: 0, acuteStressMm: 0, slowStressMm: 0, sleepinessMm: 0 },
    baseline,
  );
});

test('dry mouth is a 0-100 mm readout with a zero baseline', () => {
  assert.deepEqual(fields.dryMouthMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.dryMouthMm, 0);
  assert.equal(round().dryMouthMm, 0);
});

test('salivary mouth moisture drives dry mouth and clamps to 0-100 mm', () => {
  assert.equal(round({ salivaryGlands: { mouthMoistureMm: 100 } }).dryMouthMm, 0);
  assert.equal(round({ salivaryGlands: { mouthMoistureMm: 40 } }).dryMouthMm, 60);
  assert.equal(round({ salivaryGlands: { mouthMoistureMm: 0 } }).dryMouthMm, 100);
  assert.equal(round({ salivaryGlands: { mouthMoistureMm: 250 } }).dryMouthMm, 0);
  assert.equal(round({ salivaryGlands: { mouthMoistureMm: -20 } }).dryMouthMm, 100);
});

test('missing, missing field, NaN or non-finite mouth moisture counts as zero dry mouth', () => {
  for (const salivaryGlands of [
    undefined,
    {},
    { mouthMoistureMm: Number.NaN },
    { mouthMoistureMm: Number.POSITIVE_INFINITY },
    { mouthMoistureMm: Number.NEGATIVE_INFINITY },
  ]) {
    assert.equal(round({ salivaryGlands }).dryMouthMm, 0, String(salivaryGlands));
  }
});

test('dry mouth is a readout: other readings and discomfort stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const withDryMouth = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    salivaryGlands: { mouthMoistureMm: 0 },
  });
  assert.equal(withDryMouth.dryMouthMm, 100);
  assert.equal(withDryMouth.discomfort, baseline.discomfort);
  assert.deepEqual(
    { ...withDryMouth, dryMouthMm: baseline.dryMouthMm },
    baseline,
  );
});

test('colon bowelUrgencyMm is preferred when finite, falling back to stool mass when absent', () => {
  assert.deepEqual(fields.bowelUrgencyMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.bowelUrgencyMm, 0);
  assert.equal(round().bowelUrgencyMm, 0);
  assert.equal(round({ colon: { bowelUrgencyMm: 42, stoolG: 0 } }).bowelUrgencyMm, 42);
  assert.equal(round({ colon: { bowelUrgencyMm: -10, stoolG: 100 } }).bowelUrgencyMm, 0);
  assert.equal(round({ colon: { bowelUrgencyMm: 150, stoolG: 0 } }).bowelUrgencyMm, 100);
  assert.equal(round({ colon: { bowelUrgencyMm: Number.NaN, stoolG: 100 } }).bowelUrgencyMm, 50);
  assert.equal(round({ colon: { stoolG: 0 } }).bowelUrgencyMm, 0);
  assert.equal(round({ colon: { stoolG: 100 } }).bowelUrgencyMm, 50);
  assert.equal(round({ colon: { stoolG: 200 } }).bowelUrgencyMm, 100);
  assert.equal(round({ colon: { stoolG: 400 } }).bowelUrgencyMm, 100);
  assert.equal(round({ colon: { stoolG: -20 } }).bowelUrgencyMm, 0);
});

test('missing, missing field, NaN or non-finite stool mass counts as zero bowel urgency', () => {
  for (const colon of [
    undefined,
    {},
    { stoolG: Number.NaN },
    { stoolG: Number.POSITIVE_INFINITY },
    { stoolG: Number.NEGATIVE_INFINITY },
    { stoolG: '100' },
  ]) {
    assert.equal(round({ colon }).bowelUrgencyMm, 0, String(colon));
  }
});

test('bowel urgency is a readout: other readings and discomfort stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const withBowelUrgency = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    colon: { stoolG: 200 },
  });
  assert.equal(withBowelUrgency.bowelUrgencyMm, 100);
  assert.equal(withBowelUrgency.discomfort, baseline.discomfort);
  assert.deepEqual(
    { ...withBowelUrgency, bowelUrgencyMm: baseline.bowelUrgencyMm },
    baseline,
  );
});

test('blood calcium drives hypocalcemia and hypercalcemia readouts with a zero baseline', () => {
  assert.deepEqual(fields.hypocalcemiaMm, { unit: 'mm', mode: 'absolute' });
  assert.deepEqual(fields.hypercalcemiaMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.hypocalcemiaMm, 0);
  assert.equal(initialState.hypercalcemiaMm, 0);
  assert.equal(round().hypocalcemiaMm, 0);
  assert.equal(round().hypercalcemiaMm, 0);
  assert.equal(round({ bloodCalcium: { mgDl: 9.5 } }).hypocalcemiaMm, 0);
  assert.equal(round({ bloodCalcium: { mgDl: 9.5 } }).hypercalcemiaMm, 0);
});

test('low blood calcium raises hypocalcemiaMm and clamps at 100', () => {
  assert.equal(round({ bloodCalcium: { mgDl: 9 } }).hypocalcemiaMm, 25);
  assert.equal(round({ bloodCalcium: { mgDl: 8 } }).hypocalcemiaMm, 75);
  assert.equal(round({ bloodCalcium: { mgDl: 7.5 } }).hypocalcemiaMm, 100);
  assert.equal(round({ bloodCalcium: { mgDl: 5 } }).hypocalcemiaMm, 100);
  assert.equal(round({ bloodCalcium: { mgDl: 8 } }).hypercalcemiaMm, 0);
});

test('high blood calcium raises hypercalcemiaMm and clamps at 100', () => {
  assert.equal(round({ bloodCalcium: { mgDl: 10 } }).hypercalcemiaMm, 25);
  assert.equal(round({ bloodCalcium: { mgDl: 11 } }).hypercalcemiaMm, 75);
  assert.equal(round({ bloodCalcium: { mgDl: 11.5 } }).hypercalcemiaMm, 100);
  assert.equal(round({ bloodCalcium: { mgDl: 14 } }).hypercalcemiaMm, 100);
  assert.equal(round({ bloodCalcium: { mgDl: 11 } }).hypocalcemiaMm, 0);
});

test('missing, missing field, NaN or non-finite blood calcium counts as zero readouts', () => {
  for (const bloodCalcium of [
    undefined,
    null,
    {},
    { mgDl: null },
    { mgDl: Number.NaN },
    { mgDl: Number.POSITIVE_INFINITY },
    { mgDl: Number.NEGATIVE_INFINITY },
    { mgDl: '8' },
    42,
  ]) {
    const next = round({ bloodCalcium });
    assert.equal(next.hypocalcemiaMm, 0, String(bloodCalcium));
    assert.equal(next.hypercalcemiaMm, 0, String(bloodCalcium));
    assert.deepEqual(next, BASELINE);
  }
});

test('calcium readouts do not enter discomfort and other readings stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const low = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    bloodCalcium: { mgDl: 8 },
  });
  const high = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    bloodCalcium: { mgDl: 11 },
  });
  assert.equal(low.hypocalcemiaMm, 75);
  assert.equal(high.hypercalcemiaMm, 75);
  assert.equal(low.discomfort, baseline.discomfort);
  assert.equal(high.discomfort, baseline.discomfort);
  assert.deepEqual({ ...low, hypocalcemiaMm: 0, hypercalcemiaMm: 0 }, baseline);
  assert.deepEqual({ ...high, hypocalcemiaMm: 0, hypercalcemiaMm: 0 }, baseline);
});

test('interoception aggregates extensible organ discomfortMm and sensations without breaking legacy snapshots', () => {
  let written;
  heartbeat({
    read(partId) {
      if (partId === undefined) {
        return {
          simulatedSeconds: 60,
          parts: {
            interoception: BASELINE,
            wings: {
              discomfortMm: 85,
              sensations: {
                wingStrain: {
                  intensityMm: 90,
                  discomfort: true,
                  contextText: '翅膀有些发酸。',
                  wakeText: '翅膀传来明显的牵拉刺痛感。',
                },
                featherRuffle: {
                  intensityMm: 30,
                },
              },
            },
          },
        };
      }
      return undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
  });

  assertClose(written.discomfort, (100 * (90 - 70)) / 30, 'extensible discomfort');
  assert.deepEqual(written.sensations, {
    'wings.wingStrain': {
      intensityMm: 90,
      contextText: '翅膀有些发酸。',
      wakeText: '翅膀传来明显的牵拉刺痛感。',
    },
    'wings.featherRuffle': {
      intensityMm: 30,
    },
  });
});

test('hypoglycemiaMm scales below 75 mg/dL and ignores invalid glucose readings', () => {
  assert.deepEqual(fields.hypoglycemiaMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.hypoglycemiaMm, 0);
  assert.equal(round({ glucose: { concentrationMgDl: 90 } }).hypoglycemiaMm, 0);
  assert.equal(round({ glucose: { concentrationMgDl: 75 } }).hypoglycemiaMm, 0);
  assert.equal(round({ glucose: { concentrationMgDl: 60 } }).hypoglycemiaMm, 60);
  assert.equal(round({ glucose: { concentrationMgDl: 53.75 } }).hypoglycemiaMm, 85);
  assert.equal(round({ glucose: { concentrationMgDl: 50 } }).hypoglycemiaMm, 100);
  assert.equal(round({ glucose: { concentrationMgDl: 25 } }).hypoglycemiaMm, 100);
  assert.equal(round({ glucose: { concentrationMgDl: 40 } }).discomfort, 0);

  for (const glucose of [
    undefined,
    null,
    {},
    { concentrationMgDl: Number.NaN },
    { concentrationMgDl: Number.POSITIVE_INFINITY },
    { concentrationMgDl: '60' },
  ]) {
    assert.equal(round({ glucose }).hypoglycemiaMm, 0);
  }
});

test('palpitationMm suppresses exercise tachycardia while preserving resting tachycardia and hypotension triggers', () => {
  assert.deepEqual(fields.palpitationMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.palpitationMm, 0);

  // Resting tachycardia above 115 bpm
  assert.equal(round({ heart: { heartRatePerMin: 115 } }).palpitationMm, 0);
  assert.equal(round({ heart: { heartRatePerMin: 135 } }).palpitationMm, 30);
  assert.equal(round({ heart: { heartRatePerMin: 185 } }).palpitationMm, 100);

  // Exercise tachycardia (intensity >= 0.2 and remainingExerciseMin > 0) suppresses HR component
  assert.equal(
    round({
      heart: { heartRatePerMin: 165 },
      blood: { systolicMmHg: 120 },
      physicalActivity: { remainingExerciseMin: 15, intensity: 0.5 },
    }).palpitationMm,
    0,
  );

  // Low-intensity or expired exercise does not suppress resting tachycardia
  assert.equal(
    round({
      heart: { heartRatePerMin: 135 },
      physicalActivity: { remainingExerciseMin: 15, intensity: 0.19 },
    }).palpitationMm,
    30,
  );
  assert.equal(
    round({
      heart: { heartRatePerMin: 135 },
      physicalActivity: { remainingExerciseMin: 0, intensity: 0.8 },
    }).palpitationMm,
    30,
  );

  // Hypotension (< 95 mmHg) triggers palpitationMm even during moderate/vigorous exercise
  assert.equal(round({ blood: { systolicMmHg: 95 } }).palpitationMm, 0);
  assert.equal(round({ blood: { systolicMmHg: 85 } }).palpitationMm, 50);
  assert.equal(round({ blood: { systolicMmHg: 75 } }).palpitationMm, 100);
  assert.equal(
    round({
      heart: { heartRatePerMin: 165 },
      blood: { systolicMmHg: 83 },
      physicalActivity: { remainingExerciseMin: 10, intensity: 0.6 },
    }).palpitationMm,
    60,
  );

  // Takes max(hrPart, bpPart)
  assert.equal(
    round({
      heart: { heartRatePerMin: 135 },
      blood: { systolicMmHg: 85 },
    }).palpitationMm,
    50,
  );
});

test('sweatDampMm relaxes toward Gagge wettedness equilibrium and decays without overshoot', () => {
  assert.deepEqual(fields.sweatDampMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.sweatDampMm, 0);

  // target = 100 * (4.5 / 4.5) = 100, half-time = 5 min -> at 5 min reaches 50
  assertClose(
    round({ skin: { sweatVolumeMl: 4.5 * 5 }, dt: 5 * 60 }).sweatDampMm,
    50,
    '5-min half-time buildup toward max evap target',
  );
  // Small resting sweat (0.74 mL/min -> target 16.44 mm) stays mild, never overshoots to 86 mm
  let mild = 0;
  for (let i = 0; i < 30; i += 1) {
    mild = round({ interoception: { sweatDampMm: mild }, skin: { sweatVolumeMl: 0.74 }, dt: 60 }).sweatDampMm;
  }
  assert.ok(mild > 15 && mild < 17, `mild sweat converges near 16.4 mm, got ${mild}`);

  // 5-minute half-time decay with zero new sweat
  assertClose(
    round({
      interoception: { sweatDampMm: 80 },
      skin: { sweatVolumeMl: 0 },
      dt: 5 * 60,
    }).sweatDampMm,
    40,
    '5-min half-time decay',
  );

  // Equilibrium under constant half-capacity sweat rate (2.25 mL/min -> target 50)
  assertClose(
    round({
      interoception: { sweatDampMm: 50 },
      skin: { sweatVolumeMl: 2.25 * 5 },
      dt: 5 * 60,
    }).sweatDampMm,
    50,
    'steady equilibrium holds at target 50',
  );
});

test('muscleFatigueMm builds up with exercise, decays with 30-min half-time, and tracks weight-scaled regional glycogen depletion', (t) => {
  t.after(() => setWorkerParameterConfig());
  assert.deepEqual(fields.muscleFatigueMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.muscleFatigueMm, 0);

  // Constant load and concurrent recovery: (2.1 × 0.8 / (ln(2)/30)) × (1 − 2^(-10/30)).
  assertClose(
    round({
      physicalActivity: { remainingExerciseMin: 10, intensity: 0.8 },
      dt: 600,
    }).muscleFatigueMm,
    15.0004122963,
    '10-min exercise fatigue buildup',
  );

  // 30-min half-time decay at rest
  assertClose(
    round({
      interoception: { muscleFatigueMm: 80 },
      physicalActivity: { remainingExerciseMin: 0, intensity: 0 },
      dt: 30 * 60,
    }).muscleFatigueMm,
    40,
    '30-min half-time recovery',
  );

  // Default 75 kg regional baselines (15 + 135 + 150 = 300 g): 50% depletion adds 25 mm
  assert.equal(
    round({
      muscleHead: { glycogenG: 15 },
      muscleTrunk: { glycogenG: 135 },
      muscleLimbs: { glycogenG: 150 },
    }).muscleFatigueMm,
    0,
  );
  assert.equal(
    round({
      muscleHead: { glycogenG: 7.5 },
      muscleTrunk: { glycogenG: 67.5 },
      muscleLimbs: { glycogenG: 75 },
    }).muscleFatigueMm,
    25,
  );

  // Partial manifest without muscleLimbs: only loaded regions (15 + 135 = 150 g) count toward baseline
  assert.equal(
    round({
      muscleHead: { glycogenG: 15 },
      muscleTrunk: { glycogenG: 135 },
    }).muscleFatigueMm,
    0,
  );
  assert.equal(
    round({
      muscleHead: { glycogenG: 7.5 },
      muscleTrunk: { glycogenG: 67.5 },
    }).muscleFatigueMm,
    25,
  );

  // scaleByBodyWeight at 50 kg (2/3 of 75 kg -> baselines 10, 90, 100 = 200 g total)
  setWorkerParameterConfig({ profile: { weightKg: 50, heightCm: 165 } });
  assert.equal(
    round({
      muscleHead: { glycogenG: 10 },
      muscleTrunk: { glycogenG: 90 },
      muscleLimbs: { glycogenG: 100 },
    }).muscleFatigueMm,
    0,
  );
  assert.equal(
    round({
      muscleHead: { glycogenG: 5 },
      muscleTrunk: { glycogenG: 45 },
      muscleLimbs: { glycogenG: 50 },
    }).muscleFatigueMm,
    25,
  );
});

test('legacy saturation gives a bounded estimate, while a stored zero acute burden is authoritative', () => {
  const saturated = round({
    interoception: { muscleFatigueMm: 100 },
    muscleHead: { glycogenG: 13.5 },
  });
  assertClose(saturated.muscleFatigueAcuteMm, 92.8301970013, 'legacy acute estimate');
  assertClose(saturated.muscleFatigueMm, 97.8301970013, 'readout after one resting round');
  const restored = round({ interoception: { muscleFatigueMm: 100, muscleFatigueAcuteMm: 0 } });
  assert.equal(restored.muscleFatigueMm, 0);
});

test('muscleCondition readings stay neutral with nullable default parameters and new entries are unset', () => {
  const exercise = { physicalActivity: { remainingExerciseMin: 10, intensity: 0.8 }, dt: 600 };
  const baseline = round(exercise);
  const conditioned = round({
    ...exercise,
    muscleCondition: { enduranceIndex: 2, recoveryDebt: 1 },
  });
  assert.equal(baseline.muscleFatigueMm, conditioned.muscleFatigueMm);
  assert.equal(baseline.muscleFatigueAcuteMm, conditioned.muscleFatigueAcuteMm);
  assertClose(baseline.muscleFatigueMm, 15.0004122963, 'default formula unchanged');

  for (const [id, range] of [
    ['interoception.muscleFatigue.enduranceRelief', [0, 2]],
    ['interoception.muscleFatigue.recoveryDebtProlongation', [0, 4]],
  ]) {
    const entry = parameterFile.parameters.find((parameter) => parameter.id === id);
    assert.equal(entry?.value, null);
    assert.equal(entry?.status, 'unset');
    assert.equal(entry?.source, null);
    assert.equal(entry?.unit, '1');
    assert.deepEqual(entry?.range, range);
    assert.equal(parameterValues[id], null);
  }
});

test('muscle-fatigue feedback parameters require explicit non-null overrides and reject invalid values', async (t) => {
  t.after(() => setWorkerParameterConfig());
  const exercise = { physicalActivity: { remainingExerciseMin: 10, intensity: 0.8 }, dt: 600 };

  setWorkerParameterConfig({
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': null,
      'interoception.muscleFatigue.recoveryDebtProlongation': null,
    },
  });
  const nullOverrides = await import('../organs/human-organs/brain/interoception.ts?training-feedback-null');
  assert.equal(
    round({ ...exercise, muscleCondition: { enduranceIndex: 2, recoveryDebt: 1 } }, nullOverrides.heartbeat).muscleFatigueMm,
    round(exercise).muscleFatigueMm,
    'explicit null overrides preserve the old formula',
  );

  for (const [paramId, tag] of [
    ['interoception.muscleFatigue.enduranceRelief', 'relief'],
    ['interoception.muscleFatigue.recoveryDebtProlongation', 'prolongation'],
  ]) {
    const max = tag === 'relief' ? 2 : 4;
    for (const bad of [-0.01, max + 0.01]) {
      setWorkerParameterConfig({ parameters: { [paramId]: bad } });
      await assert.rejects(
        import(`../organs/human-organs/brain/interoception.ts?training-bad-${tag}-${String(bad).replace(/[^0-9]/g, '_')}`),
        new RegExp(`${paramId.replaceAll('.', '\\.')}.*must be null or a finite number`),
        `${paramId}=${String(bad)}`,
      );
    }
    for (const nonNumeric of ['0.5', Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => setWorkerParameterConfig({ parameters: { [paramId]: nonNumeric } }),
        /must be null or a finite number/,
        `${paramId} override validation rejects ${String(nonNumeric)}`,
      );
    }
    setWorkerParameterConfig({ parameters: { [paramId]: 0 } });
    const zeroModule = await import(`../organs/human-organs/brain/interoception.ts?training-zero-${tag}`);
    assert.equal(
      round({ ...exercise, muscleCondition: { enduranceIndex: 2, recoveryDebt: 1 } }, zeroModule.heartbeat).muscleFatigueMm,
      round(exercise).muscleFatigueMm,
      `${paramId}=0 keeps the old formula`,
    );
  }

  setWorkerParameterConfig({
    parameters: {
      'interoception.muscleFatigue.enduranceRelief': 1,
      'interoception.muscleFatigue.recoveryDebtProlongation': 1,
    },
  });
  const feedback = await import('../organs/human-organs/brain/interoception.ts?training-feedback-on');

  // Endurance index above 1 reduces exercise gain; clamp at zero; neutral fallback otherwise.
  const baseline = round(exercise, feedback.heartbeat);
  const reduced = round({
    ...exercise,
    muscleCondition: { enduranceIndex: 1.5, recoveryDebt: 0 },
  }, feedback.heartbeat);
  assertClose(reduced.muscleFatigueMm, baseline.muscleFatigueMm / 2, 'relief 1 at index 1.5 halves gain', 1e-8);
  assert.equal(round({
    ...exercise,
    muscleCondition: { enduranceIndex: 3, recoveryDebt: 0 },
  }, feedback.heartbeat).muscleFatigueMm, 0, 'gain scale clamps at zero');
  for (const muscleCondition of [
    undefined,
    { enduranceIndex: 1, recoveryDebt: 0 },
    { enduranceIndex: -1, recoveryDebt: 0 },
    { enduranceIndex: Number.NaN, recoveryDebt: 0 },
    { enduranceIndex: '2', recoveryDebt: 0 },
  ]) {
    assert.equal(
      round({ ...exercise, muscleCondition }, feedback.heartbeat).muscleFatigueMm,
      baseline.muscleFatigueMm,
      `neutral fallback for ${JSON.stringify(muscleCondition)}`,
    );
  }

  // Recovery debt prolongs the half-time for both resting decay and active rounds.
  const restBaseline = round({ interoception: { muscleFatigueAcuteMm: 80 }, dt: 30 * 60 }, feedback.heartbeat);
  assertClose(restBaseline.muscleFatigueAcuteMm, 40, 'debt absent keeps 30-min half-time');
  const restProlonged = round({
    interoception: { muscleFatigueAcuteMm: 80 },
    muscleCondition: { enduranceIndex: 1, recoveryDebt: 1 },
    dt: 30 * 60,
  }, feedback.heartbeat);
  assertClose(restProlonged.muscleFatigueAcuteMm, 80 * Math.pow(0.5, 30 / 60), 'debt 1 doubles the half-time to 60 min', 1e-8);
  const restHalf = round({
    interoception: { muscleFatigueAcuteMm: 80 },
    muscleCondition: { enduranceIndex: 1, recoveryDebt: 0.5 },
    dt: 30 * 60,
  }, feedback.heartbeat);
  assertClose(restHalf.muscleFatigueAcuteMm, 80 * Math.pow(0.5, 30 / 45), 'half debt gives 45-min half-time', 1e-8);
  const restClamped = round({
    interoception: { muscleFatigueAcuteMm: 80 },
    muscleCondition: { enduranceIndex: 1, recoveryDebt: 4 },
    dt: 30 * 60,
  }, feedback.heartbeat);
  assertClose(restClamped.muscleFatigueAcuteMm, restProlonged.muscleFatigueAcuteMm, 'debt clamps to [0, 1]', 1e-8);
  const restNeutral = round({
    interoception: { muscleFatigueAcuteMm: 80 },
    muscleCondition: { recoveryDebt: Number.NaN },
    dt: 30 * 60,
  }, feedback.heartbeat);
  assertClose(restNeutral.muscleFatigueAcuteMm, 40, 'invalid debt falls back to zero');

  const activeProlonged = round({
    ...exercise,
    interoception: { muscleFatigueAcuteMm: 80 },
    muscleCondition: { enduranceIndex: 1, recoveryDebt: 1 },
  }, feedback.heartbeat);
  assert.ok(activeProlonged.muscleFatigueAcuteMm > 80 * Math.pow(0.5, 10 / 30),
    'prolonged half-time leaves higher residual after exercise');

  const depleted = round({
    muscleHead: { glycogenG: 7.5 },
    muscleTrunk: { glycogenG: 67.5 },
    muscleLimbs: { glycogenG: 75 },
    muscleCondition: { enduranceIndex: 3, recoveryDebt: 1 },
  }, feedback.heartbeat);
  assert.equal(depleted.muscleFatigueAcuteMm, 0);
  assert.equal(depleted.muscleFatigueMm, 25, 'glycogen depletion is neither scaled nor double-counted');

  const capped = round({
    interoception: { muscleFatigueAcuteMm: 100 },
    physicalActivity: { remainingExerciseMin: 10, intensity: 1 },
    muscleCondition: { enduranceIndex: 1, recoveryDebt: 1 },
    dt: 600,
  }, feedback.heartbeat);
  assert.ok(Number.isFinite(capped.muscleFatigueMm));
  assert.ok(capped.muscleFatigueMm <= 100 && capped.muscleFatigueAcuteMm >= 0);
});

test('uterineCrampMm exposes clamped uterus.crampMm and handles missing or invalid values', () => {
  assert.deepEqual(fields.uterineCrampMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.uterineCrampMm, 0);
  assert.equal(round({ uterus: { crampMm: 45 } }).uterineCrampMm, 45);
  assert.equal(round({ uterus: { crampMm: -10 } }).uterineCrampMm, 0);
  assert.equal(round({ uterus: { crampMm: 140 } }).uterineCrampMm, 100);
  assert.equal(round({ uterus: { crampMm: Number.NaN } }).uterineCrampMm, 0);
});

test('sleepinessMm uses pure pineal when sleep is absent and blends when sleep is present', () => {
  // Without sleep: pure pineal (melatoninRelative 1.0 -> 50 mm)
  assertClose(
    round({ pineal: { melatoninRelative: 1 } }).sleepinessMm,
    50,
    'sleep absent uses pure pineal',
  );

  // With sleep and pineal: 0.4 * melatoninMm + 0.8 * sleepPressureMm
  assertClose(
    round({
      pineal: { melatoninRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 50 },
    }).sleepinessMm,
    0.4 * 50 + 0.8 * 50,
    'sleep + pineal blended',
  );

  // With sleep and no pineal: pure sleepPressureMm
  assert.equal(
    round({
      sleep: { sleeping: false, sleepPressureMm: 72 },
    }).sleepinessMm,
    72,
  );
});

test('mammary fullness and reward afterglow expose nonzero interoception readouts', () => {
  assert.equal(round({ mammaryGlands: { fullnessMm: 85 } }).mammaryFullnessMm, 85);
  assertClose(
    round({
      reward: { hedonicMm: 65 },
      sexualResponse: { afterglowMm: 80 },
    }).hedonicCalmMm,
    86.5,
    'hedonic reward and sexual afterglow combine without stress',
  );
});

test('getNsfwSetting hides sexualArousalMm, libidoMm, and mammary fullness from discomfort when false while preserving choking discomfort', (t) => {
  t.after(() => setWorkerParameterConfig());

  setWorkerParameterConfig({ nsfw: false });
  const hidden = round({
    sexualResponse: { arousalMm: 90 },
    testes: { testosteroneRelative: 1.5 },
    mammaryGlands: { fullnessMm: 95 },
  });
  assert.equal(hidden.sexualArousalMm, 0);
  assert.equal(hidden.libidoMm, 0);
  assert.equal(hidden.mammaryFullnessMm, 0);
  assert.equal(hidden.discomfort, 0);

  // Choking still feeds discomfort even when nsfw is false
  const choked = round({
    sexualResponse: { arousalMm: 90 },
    mammaryGlands: { fullnessMm: 95 },
    esophagus: { chokingMm: 85 },
  });
  assert.equal(choked.sexualArousalMm, 0);
  assert.equal(choked.discomfort, 50);

  setWorkerParameterConfig({ nsfw: true });
  const shown = round({
    sexualResponse: { arousalMm: 90 },
    testes: { testosteroneRelative: 1.5 },
    mammaryGlands: { fullnessMm: 85 },
  });
  assert.equal(shown.sexualArousalMm, 90);
  assertClose(shown.libidoMm, expectedMaleEndocrineLibidoMm(1.5) - 25, 'nsfw=true bounded male libido minus discomfort');
  assert.equal(shown.mammaryFullnessMm, 85);
  assert.equal(shown.discomfort, 50);
});

test('libidoMm follows nsfwSexual while mammaryFullnessMm follows nsfwLactation independently', (t) => {
  t.after(() => setWorkerParameterConfig());

  // lactation-only body: libido silenced, mammary fullness still readable.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: false, nsfwLactation: true });
  const lactationOnly = round({
    sexualResponse: { arousalMm: 90 },
    testes: { testosteroneRelative: 1.5 },
    mammaryGlands: { fullnessMm: 85 },
  });
  assert.equal(lactationOnly.libidoMm, 0);
  assert.equal(lactationOnly.sexualArousalMm, 0);
  assert.equal(lactationOnly.mammaryFullnessMm, 85);

  // sexual-only body: the mirror image.
  setWorkerParameterConfig({ nsfw: false, nsfwSexual: true, nsfwLactation: false });
  const sexualOnly = round({
    sexualResponse: { arousalMm: 90 },
    testes: { testosteroneRelative: 1.5 },
    mammaryGlands: { fullnessMm: 85 },
  });
  assert.ok(sexualOnly.libidoMm > 0);
  assert.equal(sexualOnly.sexualArousalMm, 90);
  assert.equal(sexualOnly.mammaryFullnessMm, 0);
});

async function incretinInstance(tag) {
  const module = await import(`../organs/human-organs/brain/interoception.ts?incretin-${tag}`);
  return module.heartbeat;
}

function exposureRound(heartbeat, { nutrientExposure, overfullnessMm = 0 } = {}) {
  let written;
  heartbeat({
    read: (partId) => {
      if (partId === 'duodenum') return { nutrientExposure };
      if (partId === 'stomachSensory') return { mechanical: 0, overfullnessMm };
      return undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
  });
  return written;
}

test('incretin saturation: same-trajectory on/off contrast, saturation shape, and silent zero exposure', async (t) => {
  t.after(() => setWorkerParameterConfig());

  // Params bake at import time, so each instance is imported under its own config.
  const offHeartbeat = await incretinInstance('off');
  const exposure = 3;
  const offRound = exposureRound(offHeartbeat, { nutrientExposure: exposure });
  assert.ok(offRound.fullness > 0);

  // Same trajectory with the gain on: strictly higher, and the on-off gap equals
  // the saturation term. Below the 100 mm clamp the term is analytic, so the
  // contrast is checked as an inequality on the gap itself.
  setWorkerParameterConfig({ parameters: { 'interoception.fullness.incretinGain': 6 } });
  const onHeartbeat = await incretinInstance('on');
  const onRound = exposureRound(onHeartbeat, { nutrientExposure: exposure });
  assert.ok(onRound.fullness > offRound.fullness, 'enabling the gain must raise fullness on the same trajectory');
  assert.ok(onRound.fullness - offRound.fullness < 6,
    'the gap is the saturation term, bounded by the asymptote (6 mm here)');
  const stronger = exposureRound(onHeartbeat, { nutrientExposure: exposure * 4 });
  assert.ok(stronger.fullness > onRound.fullness, 'a higher exposure scores higher still');

  // Zero exposure never fires the term: on and off instances agree exactly.
  const offDry = exposureRound(offHeartbeat, { nutrientExposure: 0 });
  const onDry = exposureRound(onHeartbeat, { nutrientExposure: 0 });
  assert.equal(onDry.fullness, offDry.fullness);
});

test('male libido curve parameters load from parameters.json and reject non-positive half-saturation or Hill exponent', async (t) => {
  t.after(() => setWorkerParameterConfig());

  setWorkerParameterConfig({
    parameters: {
      'interoception.libido.maleMaxMm': 62.5,
      'interoception.libido.maleHalfSaturationRelative': 0.5,
      'interoception.libido.maleHillCoefficient': 2,
    },
  });
  const customModule = await import('../organs/human-organs/brain/interoception.ts?male-libido-custom');
  let customWritten;
  customModule.heartbeat({
    read: (partId) => (partId === 'testes' ? { testosteroneRelative: 1 } : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { customWritten = next; },
  });
  assertClose(customWritten.libidoMm, 50, 'custom Hill curve still evaluates 62.5 / (1 + 0.5^2) = 50');

  let customLow;
  customModule.heartbeat({
    read: (partId) => (partId === 'testes' ? { testosteroneRelative: 0.5 } : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { customLow = next; },
  });
  assertClose(customLow.libidoMm, 31.25, 'custom Hill curve at K gives maxMm / 2');

  for (const [paramId, tag] of [
    ['interoception.libido.maleHalfSaturationRelative', 'bad-k'],
    ['interoception.libido.maleHillCoefficient', 'bad-hill'],
  ]) {
    setWorkerParameterConfig({ parameters: { [paramId]: 0 } });
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?male-libido-${tag}`),
      new RegExp(`${paramId.replaceAll('.', '\\.')}.*finite positive number`),
    );
  }
});

test('marked sleepiness gently lowers subjective libido without affecting mild drowsiness or arousal', () => {
  const baseline = round({
    testes: { testosteroneRelative: 1 },
    sleep: { sleeping: false, sleepPressureMm: 20, sleepInertiaMm: 0 },
    pineal: { melatoninRelative: 0.6 },
  });
  assert.ok(baseline.sleepinessMm <= 55, 'mild daytime sleepiness stays below onset');
  assert.equal(baseline.libidoMm, 50, 'mild sleepiness preserves exact baseline libido');

  const atOnset = round({
    testes: { testosteroneRelative: 1 },
    sleep: { sleeping: false, sleepPressureMm: 55, sleepInertiaMm: 0 },
  });
  assert.equal(atOnset.sleepinessMm, 55);
  assert.equal(atOnset.libidoMm, 50, 'sleepiness at onset boundary does not reduce libido');

  const marked = round({
    testes: { testosteroneRelative: 1 },
    sleep: { sleeping: false, sleepPressureMm: 85, sleepInertiaMm: 0 },
  });
  assert.equal(marked.sleepinessMm, 85);
  assertClose(marked.libidoMm, 50 - 0.25 * (85 - 55), 'marked sleepiness applies gentle penalty');

  const extreme = round({
    testes: { testosteroneRelative: 1 },
    sleep: { sleeping: false, sleepPressureMm: 100, sleepInertiaMm: 0 },
  });
  assert.equal(extreme.sleepinessMm, 100);
  assertClose(extreme.libidoMm, 50 - 0.25 * (100 - 55), 'extreme sleepiness penalty stays bounded at 11.25 mm');
  assert.ok(extreme.libidoMm > 35, 'gentle penalty does not crush libido to zero');
  assert.equal(extreme.sexualArousalMm, 0, 'sleepiness libido modulation never creates arousal');
});

test('ovarian E2/P4 smooth lag hydrates legacy saves, avoids instantaneous jumps, reaches steady state, and keeps non-ovarian paths null', async (t) => {
  t.after(() => setWorkerParameterConfig());

  // Neutral and male paths leave lagged ovarian fields null.
  const neutral = round({});
  assert.equal(neutral.ovarianEstradiolLaggedPmolL, null);
  assert.equal(neutral.ovarianProgesteroneLaggedNmolL, null);

  const male = round({ testes: { testosteroneRelative: 1 } });
  assert.equal(male.ovarianEstradiolLaggedPmolL, null);
  assert.equal(male.ovarianProgesteroneLaggedNmolL, null);
  assert.equal(male.libidoMm, 50);

  // Legacy female checkpoint without lagged fields hydrates cleanly to current E2/P4 (no dip to 0).
  const hydrated = round({
    ovaries: { estradiolPmolL: 160, progesteroneNmolL: 1.0 },
  });
  assert.equal(hydrated.ovarianEstradiolLaggedPmolL, 160);
  assert.equal(hydrated.ovarianProgesteroneLaggedNmolL, 1.0);
  const expectedBase = 20 + 48 * Math.pow((160 - 120) / 700, 0.75);
  assertClose(hydrated.libidoMm, expectedBase, 'first ovarian round hydrates directly without jump');

  // Sudden step in E2/P4 on the next 1-min round moves smoothly without instantaneous jump.
  const step1Min = round({
    interoception: hydrated,
    ovaries: { estradiolPmolL: 900, progesteroneNmolL: 40 },
    dt: 60,
  });
  const expectedE2OneMin = 900 + (160 - 900) * Math.pow(0.5, (1 / 60) / 24);
  const expectedP4OneMin = 40 + (1.0 - 40) * Math.pow(0.5, (1 / 60) / 18);
  assertClose(step1Min.ovarianEstradiolLaggedPmolL, expectedE2OneMin, 'E2 moves smoothly over 1 min');
  assertClose(step1Min.ovarianProgesteroneLaggedNmolL, expectedP4OneMin, 'P4 moves smoothly over 1 min');
  assert.ok(Math.abs(step1Min.libidoMm - hydrated.libidoMm) < 0.25, 'no instantaneous libido jump on hormone step');

  // Exact half-time verification: 24 h moves E2 halfway; 18 h moves P4 halfway.
  const after24h = round({
    interoception: hydrated,
    ovaries: { estradiolPmolL: 900, progesteroneNmolL: 1.0 },
    dt: 24 * 3600,
  });
  assertClose(after24h.ovarianEstradiolLaggedPmolL, (160 + 900) / 2, 'E2 reaches exact midpoint at 24 h');

  const after18h = round({
    interoception: hydrated,
    ovaries: { estradiolPmolL: 160, progesteroneNmolL: 41.0 },
    dt: 18 * 3600,
  });
  assertClose(after18h.ovarianProgesteroneLaggedNmolL, (1.0 + 41.0) / 2, 'P4 reaches exact midpoint at 18 h');

  // Steady-state fixed point under constant E2/P4 stays unchanged.
  const steady = round({
    interoception: { ovarianEstradiolLaggedPmolL: 700, ovarianProgesteroneLaggedNmolL: 12 },
    ovaries: { estradiolPmolL: 700, progesteroneNmolL: 12 },
    dt: 60,
  });
  assertClose(steady.ovarianEstradiolLaggedPmolL, 700, 'E2 steady state is fixed point');
  assertClose(steady.ovarianProgesteroneLaggedNmolL, 12, 'P4 steady state is fixed point');

  // Zero lag half-time acts as an explicit lag-off switch; negative half-time is rejected.
  setWorkerParameterConfig({
    parameters: {
      'interoception.libido.ovarianEstradiolLagHalfTimeHours': 0,
      'interoception.libido.ovarianProgesteroneLagHalfTimeHours': 0,
    },
  });
  const instantMod = await import('../organs/human-organs/brain/interoception.ts?ovarian-lag-zero');
  let instantWritten;
  instantMod.heartbeat({
    read: (partId) => {
      if (partId === 'interoception') return hydrated;
      if (partId === 'ovaries') return { estradiolPmolL: 900, progesteroneNmolL: 40 };
      return undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 120,
    write: (next) => { instantWritten = next; },
  });
  assert.equal(instantWritten.ovarianEstradiolLaggedPmolL, 900);
  assert.equal(instantWritten.ovarianProgesteroneLaggedNmolL, 40);

  for (const [paramId, tag] of [
    ['interoception.libido.ovarianEstradiolLagHalfTimeHours', 'neg-e2'],
    ['interoception.libido.ovarianProgesteroneLagHalfTimeHours', 'neg-p4'],
  ]) {
    setWorkerParameterConfig({ parameters: { [paramId]: -1 } });
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?ovarian-lag-${tag}`),
      new RegExp(`${paramId.replaceAll('.', '\\.')}.*finite non-negative number`),
    );
  }
});

test('leptinRelative modulation is neutral with default zero gains and preserves old outputs bitwise', () => {
  const baseline = round();
  for (const energyBalance of [
    undefined,
    null,
    {},
    { leptinRelative: null },
    { leptinRelative: 0 },
    { leptinRelative: 0.25 },
    { leptinRelative: 1 },
    { leptinRelative: 1.5 },
    { leptinRelative: 2.75 },
    { leptinRelative: '2' },
    { leptinRelative: Number.NaN },
    { leptinRelative: Number.POSITIVE_INFINITY },
    { leptinRelative: -1 },
  ]) {
    assert.deepEqual(
      round({ energyBalance }),
      baseline,
      `default gains stay neutral for energyBalance=${JSON.stringify(energyBalance)}`,
    );
  }
  const withMeal = { ghrelin: { relativeConcentration: 0.5 }, sensory: { mechanical: 0.4, overfullnessMm: 10 }, nutrient: { nutrientExposure: 4 } };
  assert.deepEqual(
    round({ ...withMeal, energyBalance: { leptinRelative: 2 } }),
    round(withMeal),
    'default gains stay neutral with meal signals present',
  );
});

test('high and low leptinRelative modulate hunger and fullness in opposite directions when gains are enabled', async (t) => {
  t.after(() => setWorkerParameterConfig());

  setWorkerParameterConfig({
    parameters: {
      'interoception.hunger.leptinSuppressionGain': 10,
      'interoception.fullness.leptinGain': 12,
    },
  });
  const enabled = await import('../organs/human-organs/brain/interoception.ts?leptin-gain');

  const input = { ghrelin: { relativeConcentration: 0.5 } };
  const neutral = round(input, enabled.heartbeat);
  assert.equal(neutral.hunger, 40, 'default ghrelin-only hunger');
  assert.equal(neutral.fullness, 10, 'default ghrelin-only fullness');

  // L = 2 → ΔL = 1: hunger −10, fullness +12.
  const high = round({ ...input, energyBalance: { leptinRelative: 2 } }, enabled.heartbeat);
  assertClose(high.hunger, 30, 'high leptin lowers hunger');
  assertClose(high.fullness, 22, 'high leptin raises fullness');
  assert.ok(high.hunger < neutral.hunger);
  assert.ok(high.fullness > neutral.fullness);

  // L = 0.5 → ΔL = −0.5: hunger +5, fullness −6.
  const low = round({ ...input, energyBalance: { leptinRelative: 0.5 } }, enabled.heartbeat);
  assertClose(low.hunger, 45, 'low leptin raises hunger');
  assertClose(low.fullness, 4, 'low leptin lowers fullness');
  assert.ok(low.hunger > neutral.hunger);
  assert.ok(low.fullness < neutral.fullness);

  // Missing, null or invalid L contributes a zero modulation term.
  for (const energyBalance of [
    undefined,
    null,
    {},
    { leptinRelative: null },
    { leptinRelative: '2' },
    { leptinRelative: Number.NaN },
    { leptinRelative: Number.POSITIVE_INFINITY },
    { leptinRelative: -0.5 },
  ]) {
    assert.deepEqual(
      round({ ...input, energyBalance }, enabled.heartbeat),
      neutral,
      `neutral fallback for energyBalance=${JSON.stringify(energyBalance)}`,
    );
  }

  // L = 1 is neutral.
  assert.deepEqual(
    round({ ...input, energyBalance: { leptinRelative: 1 } }, enabled.heartbeat),
    neutral,
    'L = 1 is neutral',
  );

  // Clamp stays within 0–100 mm at extreme gain/L.
  setWorkerParameterConfig({
    parameters: {
      'interoception.hunger.leptinSuppressionGain': 100,
      'interoception.fullness.leptinGain': 100,
    },
  });
  const clamped = await import('../organs/human-organs/brain/interoception.ts?leptin-clamp');
  const saturated = round({
    ghrelin: { relativeConcentration: 1 },
    energyBalance: { leptinRelative: 3 },
  }, clamped.heartbeat);
  assert.equal(saturated.hunger, 0, 'hunger clamps at zero');
  assert.equal(saturated.fullness, 100, 'fullness clamps at 100');
  const saturatedLow = round({
    ghrelin: { relativeConcentration: 1 },
    sensory: { mechanical: 1 },
    nutrient: { nutrientExposure: 2 },
    energyBalance: { leptinRelative: 0 },
  }, clamped.heartbeat);
  assert.equal(saturatedLow.hunger, 100, 'low L raises hunger to clamp 100');
  assert.equal(saturatedLow.fullness, 0, 'low L lowers fullness to clamp 0');
});

test('interoception leptin modulation parameters default to 0 design and reject negative values', async (t) => {
  t.after(() => setWorkerParameterConfig());

  const expected = {
    'interoception.hunger.leptinSuppressionGain': 'mm/1',
    'interoception.fullness.leptinGain': 'mm/1',
  };
  for (const [id, unit] of Object.entries(expected)) {
    const entry = parameterFile.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} declared`);
    assert.equal(entry.value, 0, `${id} default 0`);
    assert.equal(entry.status, 'design', `${id} design`);
    assert.equal(entry.source, null, `${id} no source`);
    assert.equal(entry.unit, unit, `${id} unit`);
    assert.equal(parameterValues[id], 0, `${id} loads 0`);
  }

  for (const id of Object.keys(expected)) {
    setWorkerParameterConfig({ parameters: { [id]: -0.01 } });
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?leptin-bad-${id.split('.').at(-1)}`),
      new RegExp(`${id.replaceAll('.', '\\.')}.*finite non-negative number`),
      `${id} negative override rejected`,
    );
  }
  setWorkerParameterConfig({ parameters: { 'interoception.hunger.leptinSuppressionGain': 0 } });
  const zeroModule = await import('../organs/human-organs/brain/interoception.ts?leptin-zero-explicit');
  assert.deepEqual(round({ ghrelin: { relativeConcentration: 0.5 }, energyBalance: { leptinRelative: 2 } }, zeroModule.heartbeat), round({ ghrelin: { relativeConcentration: 0.5 } }), 'explicit zero gain stays neutral');
});

const DELAYED_SATIETY_ENABLED_PARAMS = Object.freeze({
  'interoception.delayedSatiety.gainMm': 80,
  'interoception.delayedSatiety.referenceExposureKcalPerMin': 8,
  'interoception.delayedSatiety.attackHalfTimeMin': 30,
  'interoception.delayedSatiety.releaseHalfTimeMin': 90,
  'interoception.delayedSatiety.fullnessGain': 0.8,
  'interoception.mealTermination.onsetMm': 20,
  'interoception.mealTermination.gain': 1,
});

test('delayed satiety and meal termination stay zero by default across exposure inputs', () => {
  for (const duodenum of [
    undefined,
    null,
    {},
    { nutrientExposure: 0 },
    { nutrientExposure: 8 },
    { nutrientExposure: 1000 },
    { nutrientExposure: '8' },
    { nutrientExposure: Number.NaN },
    { nutrientExposure: Number.POSITIVE_INFINITY },
    { nutrientExposure: -4 },
  ]) {
    const next = round({ duodenum });
    assert.equal(next.delayedSatietyMm, 0, `default gainMm neutral for ${JSON.stringify(duodenum)}`);
    assert.equal(next.mealTerminationDriveMm, 0, `default mealTermination neutral for ${JSON.stringify(duodenum)}`);
    assert.ok(Number.isFinite(next.hunger) && Number.isFinite(next.fullness));
  }
  assert.deepEqual(round({ duodenum: { nutrientExposure: 4 } }), {
    ...BASELINE,
    hunger: 30,
    fullness: 40,
  }, 'default gains keep the legacy nutrient formula bitwise');

  // A saved delayed state decays toward the zero default target using the release half-time.
  const decayed = round({ interoception: { delayedSatietyMm: 45 }, dt: 60 });
  assertClose(decayed.delayedSatietyMm, 45 * Math.pow(0.5, 1 / 90), 'default gainMm releases saved state');
  assertClose(
    decayed.mealTerminationDriveMm,
    Math.max(0, decayed.delayedSatietyMm - 30),
    'default onset 30 / gain 1 map drive',
  );

  const held = round({ interoception: { delayedSatietyMm: 40 }, duodenum: { nutrientExposure: 8 }, dt: 0 });
  assert.equal(held.delayedSatietyMm, 40, 'dtMin <= 0 holds saved delayed state');
  assertClose(held.mealTerminationDriveMm, 10, 'dtMin <= 0 maps drive from held state');
});

test('enabled delayed satiety uses attack/release half-times, clamps targets, and drives fullness and meal termination', async (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({ parameters: DELAYED_SATIETY_ENABLED_PARAMS });
  const enabled = await import('../organs/human-organs/brain/interoception.ts?delayed-satiety-enabled');
  const attack = (prev, target, dtMin) => target + (prev - target) * Math.pow(0.5, dtMin / 30);
  const release = (prev, target, dtMin) => target + (prev - target) * Math.pow(0.5, dtMin / 90);

  const first = round({ duodenum: { nutrientExposure: 8 }, dt: 60 }, enabled.heartbeat);
  const expectedFirst = attack(0, 80, 1);
  assertClose(first.delayedSatietyMm, expectedFirst, 'attack approach from zero');
  assert.equal(first.mealTerminationDriveMm, 0, 'below onset keeps drive at zero');
  assertClose(first.hunger, 10, 'delayed satiety does not alter hunger');
  assertClose(first.fullness, 80 + 0.8 * expectedFirst, 'fullness adds fullnessGain * delayedSatietyMm');

  let prevDelayed = 0;
  let sawOnset = null;
  let sawOver60 = null;
  for (let minute = 1; minute <= 90; minute += 1) {
    const next = round({
      interoception: { delayedSatietyMm: prevDelayed },
      duodenum: { nutrientExposure: 8 },
      dt: 60,
    }, enabled.heartbeat);
    const expected = attack(prevDelayed, 80, 1);
    assertClose(next.delayedSatietyMm, expected, `attack minute ${minute}`);
    assertClose(
      next.mealTerminationDriveMm,
      Math.min(100, Math.max(0, next.delayedSatietyMm - 20) * 1),
      `drive minute ${minute}`,
    );
    if (next.mealTerminationDriveMm > 0 && sawOnset === null) {
      sawOnset = { minute, delayed: next.delayedSatietyMm, drive: next.mealTerminationDriveMm };
    }
    if (next.delayedSatietyMm > 60 && sawOver60 === null) {
      sawOver60 = { minute, delayed: next.delayedSatietyMm, drive: next.mealTerminationDriveMm };
    }
    prevDelayed = next.delayedSatietyMm;
  }
  assert.ok(sawOnset && sawOnset.minute > 12, 'drive activates only after delayed satiety crosses onset');
  assert.ok(sawOver60, 'delayed satiety approaches target and exceeds 60 mm');
  assertClose(sawOver60.drive, sawOver60.delayed - 20, 'drive above onset scales linearly with delayed satiety');

  const releasing = round({
    interoception: { delayedSatietyMm: 60 },
    duodenum: { nutrientExposure: 0 },
    dt: 60,
  }, enabled.heartbeat);
  assertClose(releasing.delayedSatietyMm, release(60, 0, 1), 'target below prev uses release half-time');
  assertClose(
    releasing.mealTerminationDriveMm,
    Math.max(0, releasing.delayedSatietyMm - 20),
    'release keeps same drive mapping',
  );

  const clampedTarget = round({ duodenum: { nutrientExposure: 1000 }, dt: 60 }, enabled.heartbeat);
  assertClose(clampedTarget.delayedSatietyMm, attack(0, 100, 1), 'target clamps at 100 mm');

  for (const nutrientExposure of [undefined, null, '8', Number.NaN, Number.POSITIVE_INFINITY, -8]) {
    const next = round({
      interoception: { delayedSatietyMm: 30 },
      duodenum: { nutrientExposure },
      dt: 60,
    }, enabled.heartbeat);
    assertClose(next.delayedSatietyMm, release(30, 0, 1), `invalid exposure counts as zero for ${String(nutrientExposure)}`);
    assertClose(next.mealTerminationDriveMm, Math.max(0, next.delayedSatietyMm - 20), 'drive uses released value');
  }
  assertClose(
    round({ interoception: { delayedSatietyMm: 30 }, dt: 60 }, enabled.heartbeat).delayedSatietyMm,
    release(30, 0, 1),
    'absent duodenum counts as zero target',
  );

  for (const dt of [0, -60]) {
    const held = round({
      interoception: { delayedSatietyMm: 40 },
      duodenum: { nutrientExposure: 8 },
      dt,
    }, enabled.heartbeat);
    assert.equal(held.delayedSatietyMm, 40, `dt ${dt} holds delayed state`);
    assertClose(held.mealTerminationDriveMm, 20, `dt ${dt} maps drive from held state`);
  }

  const withoutSmallIntestine = round({ duodenum: { nutrientExposure: 8 } }, enabled.heartbeat);
  const withSmallIntestine = round({
    duodenum: { nutrientExposure: 8 },
    smallIntestine: { incretinRelative: 4 },
  }, enabled.heartbeat);
  assert.deepEqual(withSmallIntestine, withoutSmallIntestine, 'smallIntestine.incretinRelative is not read');
  assert.equal('sensations' in withSmallIntestine, false, 'new readings do not add extensible sensations');
  assert.deepEqual(JSON.parse(JSON.stringify(withSmallIntestine)), withSmallIntestine, 'state is JSON-safe');
  assert.ok(Number.isFinite(withSmallIntestine.delayedSatietyMm));
  assert.ok(Number.isFinite(withSmallIntestine.mealTerminationDriveMm));
});

test('delayed satiety fullness gain is opt-in and isolated from hunger and delayed state', async (t) => {
  t.after(() => setWorkerParameterConfig());
  const shared = {
    'interoception.delayedSatiety.gainMm': 80,
    'interoception.delayedSatiety.referenceExposureKcalPerMin': 8,
    'interoception.delayedSatiety.attackHalfTimeMin': 30,
    'interoception.delayedSatiety.releaseHalfTimeMin': 90,
    'interoception.mealTermination.onsetMm': 20,
    'interoception.mealTermination.gain': 1,
  };
  setWorkerParameterConfig({ parameters: shared });
  const off = await import('../organs/human-organs/brain/interoception.ts?delayed-fullness-off');
  setWorkerParameterConfig({
    parameters: { ...shared, 'interoception.delayedSatiety.fullnessGain': 0.8 },
  });
  const on = await import('../organs/human-organs/brain/interoception.ts?delayed-fullness-on');
  const inputs = { duodenum: { nutrientExposure: 8 }, dt: 60 };
  const offNext = round(inputs, off.heartbeat);
  const onNext = round(inputs, on.heartbeat);
  assertClose(onNext.delayedSatietyMm, offNext.delayedSatietyMm, 'fullnessGain does not alter delayed state');
  assertClose(onNext.mealTerminationDriveMm, offNext.mealTerminationDriveMm, 'fullnessGain does not alter drive');
  assert.equal(onNext.hunger, offNext.hunger, 'hunger is untouched');
  assertClose(offNext.fullness, 80, 'fullnessGain default 0 keeps nutrient-only fullness');
  assertClose(
    onNext.fullness - offNext.fullness,
    0.8 * onNext.delayedSatietyMm,
    'fullness adds fullnessGain * delayedSatietyMm',
  );
});

test('delayed satiety and meal termination parameters validate ranges and guard M50 double-counting', async (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({});
  const cases = [
    ['interoception.delayedSatiety.gainMm', -0.01, /finite non-negative number/],
    ['interoception.delayedSatiety.referenceExposureKcalPerMin', 0, /finite positive number/],
    ['interoception.delayedSatiety.referenceExposureKcalPerMin', -1, /finite positive number/],
    ['interoception.delayedSatiety.attackHalfTimeMin', 0, /finite positive number/],
    ['interoception.delayedSatiety.attackHalfTimeMin', -5, /finite positive number/],
    ['interoception.delayedSatiety.releaseHalfTimeMin', 0, /finite positive number/],
    ['interoception.delayedSatiety.fullnessGain', -0.01, /finite number in \[0, 2\]/],
    ['interoception.delayedSatiety.fullnessGain', 2.01, /finite number in \[0, 2\]/],
    ['interoception.mealTermination.onsetMm', -1, /finite number in \[0, 100\]/],
    ['interoception.mealTermination.onsetMm', 101, /finite number in \[0, 100\]/],
    ['interoception.mealTermination.gain', -0.01, /finite non-negative number/],
  ];
  let index = 0;
  for (const [paramId, value, pattern] of cases) {
    setWorkerParameterConfig({ parameters: { [paramId]: value } });
    index += 1;
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?delayed-bad-${index}`),
      (error) => error.message.includes(paramId) && pattern.test(error.message),
      `${paramId}=${value} rejected`,
    );
  }

  setWorkerParameterConfig({
    parameters: {
      'interoception.fullness.incretinGain': 6,
      'interoception.delayedSatiety.gainMm': 80,
      'interoception.delayedSatiety.fullnessGain': 0.8,
    },
  });
  await assert.rejects(
    import('../organs/human-organs/brain/interoception.ts?delayed-guard-triple'),
    /interoception\.fullness\.incretinGain.*interoception\.delayedSatiety\.gainMm.*interoception\.delayedSatiety\.fullnessGain.*double-count/,
  );

  const allowed = [
    ['incretin-plus-delay-state', {
      'interoception.fullness.incretinGain': 6,
      'interoception.delayedSatiety.gainMm': 80,
      'interoception.delayedSatiety.fullnessGain': 0,
    }],
    ['incretin-plus-null-delay', {
      'interoception.fullness.incretinGain': 6,
      'interoception.delayedSatiety.gainMm': 0,
      'interoception.delayedSatiety.fullnessGain': 0.8,
    }],
    ['incretin-zero', {
      'interoception.fullness.incretinGain': 0,
      'interoception.delayedSatiety.gainMm': 80,
      'interoception.delayedSatiety.fullnessGain': 0.8,
    }],
  ];
  for (const [label, parameters] of allowed) {
    setWorkerParameterConfig({ parameters });
    const mod = await import(`../organs/human-organs/brain/interoception.ts?delayed-guard-${label}`);
    const next = round({ duodenum: { nutrientExposure: 8 } }, mod.heartbeat);
    assert.ok(Number.isFinite(next.delayedSatietyMm) && Number.isFinite(next.fullness));
    if (label === 'incretin-plus-delay-state') {
      assert.ok(next.delayedSatietyMm > 0);
      assertClose(next.fullness, 80 + (6 * 8) / (8 + 8), 'direct incretin term without delayed fullness term');
    } else if (label === 'incretin-plus-null-delay') {
      assert.equal(next.delayedSatietyMm, 0, 'zero gainMm keeps delayed satiety at zero');
      assertClose(next.fullness, 83, 'direct incretin term remains active');
    } else {
      assert.ok(next.delayedSatietyMm > 0);
      assertClose(next.fullness, 80 + 0.8 * next.delayedSatietyMm, 'delayed fullness term active without incretin');
    }
  }
});

test('meal termination drive applies onset, gain, clamp, and non-finite fallbacks', async (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({
    parameters: {
      'interoception.mealTermination.onsetMm': 10,
      'interoception.mealTermination.gain': 5,
    },
  });
  const gainModule = await import('../organs/human-organs/brain/interoception.ts?meal-termination-gain');
  const held = (delayedSatietyMm) => round({
    interoception: { delayedSatietyMm },
    dt: 0,
  }, gainModule.heartbeat);
  assert.equal(held(5).mealTerminationDriveMm, 0);
  assert.equal(held(10).mealTerminationDriveMm, 0);
  assertClose(held(12).mealTerminationDriveMm, 10);
  assertClose(held(30).mealTerminationDriveMm, 100, 'clamps at 100');
  assert.equal(held(80).mealTerminationDriveMm, 100, 'stays clamped at 100');
  assert.equal(held(150).delayedSatietyMm, 100, 'previous delayed state clamps at 100');
  assert.equal(held(150).mealTerminationDriveMm, 100);

  setWorkerParameterConfig({
    parameters: {
      'interoception.mealTermination.onsetMm': 10,
      'interoception.mealTermination.gain': 0,
    },
  });
  const zeroGain = await import('../organs/human-organs/brain/interoception.ts?meal-termination-zero-gain');
  assert.equal(round({
    interoception: { delayedSatietyMm: 80 },
    dt: 0,
  }, zeroGain.heartbeat).mealTerminationDriveMm, 0, 'zero gain disables drive above onset');

  setWorkerParameterConfig({
    parameters: {
      'interoception.mealTermination.onsetMm': 100,
      'interoception.mealTermination.gain': 1,
    },
  });
  const highOnset = await import('../organs/human-organs/brain/interoception.ts?meal-termination-onset-100');
  assert.equal(round({
    interoception: { delayedSatietyMm: 100 },
    dt: 0,
  }, highOnset.heartbeat).mealTerminationDriveMm, 0, 'max(0, delayed - onset) is zero at equality');

  for (const delayedSatietyMm of [
    undefined,
    null,
    '40',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    const next = round({ interoception: { delayedSatietyMm }, dt: 60 }, gainModule.heartbeat);
    assert.equal(next.delayedSatietyMm, 0);
    assert.equal(next.mealTerminationDriveMm, 0);
  }
});

test('phase-3 energy tone and thermal seeking default neutral with design parameter entries', () => {
  assert.deepEqual(fields.energyToneMm, { unit: 'mm', mode: 'absolute' });
  assert.deepEqual(fields.warmthSeekingMm, { unit: 'mm', mode: 'absolute' });
  assert.deepEqual(fields.coolingSeekingMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.energyToneMm, 50);
  assert.equal(initialState.warmthSeekingMm, 0);
  assert.equal(initialState.coolingSeekingMm, 0);
  assert.equal(round().energyToneMm, 50);
  assert.equal(round().warmthSeekingMm, 0);
  assert.equal(round().coolingSeekingMm, 0);
  assert.deepEqual(round({ interoception: {} }), BASELINE, 'old saved state without phase-3 keys stays neutral');
  assert.deepEqual(
    round({ interoception: { energyToneMm: 3, warmthSeekingMm: 90, coolingSeekingMm: 90 } }),
    BASELINE,
    'previous phase-3 readings do not feed back',
  );

  const expected = {
    'interoception.energyTone.baselineMm': { unit: 'mm', value: 50, range: [0, 100] },
    'interoception.energyTone.leptinGain': { unit: 'mm/1', value: 0 },
    'interoception.thermalSeeking.coldOnsetMm': { unit: 'mm', value: 20, range: [0, 100] },
    'interoception.thermalSeeking.coldGain': { unit: 'mm/mm', value: 1 },
    'interoception.thermalSeeking.heatOnsetMm': { unit: 'mm', value: 20, range: [0, 100] },
    'interoception.thermalSeeking.heatGain': { unit: 'mm/mm', value: 1 },
  };
  for (const [id, spec] of Object.entries(expected)) {
    const entry = parameterFile.parameters.find((parameter) => parameter.id === id);
    assert.ok(entry, `${id} declared`);
    assert.equal(entry.value, spec.value, `${id} value`);
    assert.equal(entry.status, 'design', `${id} design`);
    assert.equal(entry.source, null, `${id} no source`);
    assert.equal(entry.unit, spec.unit, `${id} unit`);
    if (spec.range !== undefined) assert.deepEqual(entry.range, spec.range, `${id} range`);
    assert.equal(parameterValues[id], spec.value, `${id} loads`);
  }
});

test('energyToneMm follows baseline and optional leptinRelative gain with clamp and invalid L fallback', async (t) => {
  t.after(() => setWorkerParameterConfig());

  setWorkerParameterConfig({
    parameters: {
      'interoception.energyTone.baselineMm': 70,
      'interoception.energyTone.leptinGain': 20,
    },
  });
  const tuned = await import('../organs/human-organs/brain/interoception.ts?energy-tone-tuned');

  assert.equal(round({}, tuned.heartbeat).energyToneMm, 70, 'missing L keeps baseline');
  assert.equal(round({ energyBalance: { leptinRelative: 1 } }, tuned.heartbeat).energyToneMm, 70, 'L=1 neutral');
  assertClose(round({ energyBalance: { leptinRelative: 2 } }, tuned.heartbeat).energyToneMm, 90, 'high L raises energy tone');
  assertClose(round({ energyBalance: { leptinRelative: 1.5 } }, tuned.heartbeat).energyToneMm, 80, 'moderate high L');
  assertClose(round({ energyBalance: { leptinRelative: 0.5 } }, tuned.heartbeat).energyToneMm, 60, 'low L lowers energy tone');
  assert.equal(round({ energyBalance: { leptinRelative: 3 } }, tuned.heartbeat).energyToneMm, 100, 'upper clamp');
  assert.equal(round({ energyBalance: { leptinRelative: 0 } }, tuned.heartbeat).energyToneMm, 50, 'lower direction');
  for (const energyBalance of [
    undefined,
    null,
    {},
    { leptinRelative: null },
    { leptinRelative: '2' },
    { leptinRelative: Number.NaN },
    { leptinRelative: Number.POSITIVE_INFINITY },
    { leptinRelative: -0.5 },
  ]) {
    assert.equal(
      round({ energyBalance }, tuned.heartbeat).energyToneMm,
      70,
      `invalid/missing L stays baseline for ${JSON.stringify(energyBalance)}`,
    );
  }

  setWorkerParameterConfig({
    parameters: {
      'interoception.energyTone.baselineMm': 10,
      'interoception.energyTone.leptinGain': 100,
    },
  });
  const clamped = await import('../organs/human-organs/brain/interoception.ts?energy-tone-clamp');
  assert.equal(round({ energyBalance: { leptinRelative: 3 } }, clamped.heartbeat).energyToneMm, 100, 'clamps at 100');
  assert.equal(round({ energyBalance: { leptinRelative: 0 } }, clamped.heartbeat).energyToneMm, 0, 'clamps at 0');

  const input = {
    ghrelin: { relativeConcentration: 0.5 },
    sensory: { mechanical: 0.4, overfullnessMm: 10 },
    nutrient: { nutrientExposure: 4 },
    energyBalance: { leptinRelative: 2 },
  };
  const withTone = round(input, tuned.heartbeat);
  const legacy = round(input);
  assert.equal(withTone.hunger, legacy.hunger, 'energyTone gain does not alter hunger');
  assert.equal(withTone.fullness, legacy.fullness, 'energyTone gain does not alter fullness');
  assert.equal(withTone.discomfort, legacy.discomfort, 'energyTone gain does not alter discomfort');
  assert.equal('sensations' in withTone, false, 'energyTone adds no extensible sensations');
  assert.deepEqual(JSON.parse(JSON.stringify(withTone)), withTone, 'energyTone state is JSON-safe');
});

test('thermal seeking follows heat/cold above onset, clamps, honors zero gain, and inherits offsets', async (t) => {
  t.after(() => setWorkerParameterConfig());

  const neutral = round({ thermoregulation: { coreTemperatureC: 37 } });
  assert.equal(neutral.heatMm, 0);
  assert.equal(neutral.coldMm, 0);
  assert.equal(neutral.warmthSeekingMm, 0);
  assert.equal(neutral.coolingSeekingMm, 0);

  const cold = round({ thermoregulation: { coreTemperatureC: 35.5 } });
  assert.equal(cold.coldMm, 75);
  assert.equal(cold.heatMm, 0);
  assert.equal(cold.warmthSeekingMm, 55, 'warmth seeking = coldGain * (coldMm - onset)');
  assert.equal(cold.coolingSeekingMm, 0);
  assert.equal(cold.discomfort, 0, 'cold seeking does not add discomfort');

  const hot = round({ thermoregulation: { coreTemperatureC: 38.5 } });
  assert.equal(hot.heatMm, 75);
  assert.equal(hot.coldMm, 0);
  assert.equal(hot.warmthSeekingMm, 0);
  assert.equal(hot.coolingSeekingMm, 55, 'cooling seeking = heatGain * (heatMm - onset)');
  assert.equal(hot.discomfort, 0, 'heat seeking does not add discomfort');

  assertClose(round({ thermoregulation: { coreTemperatureC: 36.6 } }).warmthSeekingMm, 0, 'coldMm at onset 20 gives zero');
  assertClose(round({ thermoregulation: { coreTemperatureC: 36.59 } }).warmthSeekingMm, 0.5, 'just above cold onset');
  assertClose(round({ thermoregulation: { coreTemperatureC: 37.4 } }).coolingSeekingMm, 0, 'heatMm at onset 20 gives zero');
  assertClose(round({ thermoregulation: { coreTemperatureC: 37.41 } }).coolingSeekingMm, 0.5, 'just above heat onset');
  assertClose(round({ thermoregulation: { coreTemperatureC: 35 } }).warmthSeekingMm, 80, 'coldMm 100 gives seeking 80');
  assertClose(round({ thermoregulation: { coreTemperatureC: 39 } }).coolingSeekingMm, 80, 'heatMm 100 gives seeking 80');

  setWorkerParameterConfig({
    parameters: {
      'interoception.thermalSeeking.coldOnsetMm': 0,
      'interoception.thermalSeeking.coldGain': 2,
      'interoception.thermalSeeking.heatOnsetMm': 0,
      'interoception.thermalSeeking.heatGain': 2,
    },
  });
  const steep = await import('../organs/human-organs/brain/interoception.ts?thermal-seeking-steep');
  assertClose(round({ thermoregulation: { coreTemperatureC: 35.5 } }, steep.heartbeat).warmthSeekingMm, 100, 'clamps warmth at 100');
  assertClose(round({ thermoregulation: { coreTemperatureC: 38.5 } }, steep.heartbeat).coolingSeekingMm, 100, 'clamps cooling at 100');
  assertClose(round({ thermoregulation: { coreTemperatureC: 37.5 } }, steep.heartbeat).coolingSeekingMm, 50, 'onset 0 gain 2');

  setWorkerParameterConfig({
    parameters: {
      'interoception.thermalSeeking.coldGain': 0,
      'interoception.thermalSeeking.heatGain': 0,
    },
  });
  const zeroGain = await import('../organs/human-organs/brain/interoception.ts?thermal-seeking-zero-gain');
  const coldZero = round({ thermoregulation: { coreTemperatureC: 35.5 } }, zeroGain.heartbeat);
  const hotZero = round({ thermoregulation: { coreTemperatureC: 38.5 } }, zeroGain.heartbeat);
  assert.equal(coldZero.coldMm, 75, 'zero gain leaves coldMm unchanged');
  assert.equal(hotZero.heatMm, 75, 'zero gain leaves heatMm unchanged');
  assert.equal(coldZero.warmthSeekingMm, 0, 'zero cold gain disables seeking');
  assert.equal(hotZero.coolingSeekingMm, 0, 'zero heat gain disables seeking');
  assert.deepEqual(
    { ...coldZero, warmthSeekingMm: 55 },
    cold,
    'seeking gain does not alter any other readout',
  );
  assert.deepEqual(
    { ...hotZero, coolingSeekingMm: 55 },
    hot,
    'seeking gain does not alter any other readout',
  );

  setWorkerParameterConfig({});
  const plainHot = round({ thermoregulation: { coreTemperatureC: 38 } });
  assertClose(plainHot.heatMm, 50, 'baseline heat readout');
  assertClose(plainHot.coolingSeekingMm, 30, 'baseline cooling seeking');
  const withFever = round({
    thermoregulation: { coreTemperatureC: 38 },
    published: { thermoregulation: { feverSetpointOffsetC: 0.5 } },
  });
  assertClose(withFever.heatMm, 25, 'fever offset lowers heat readout');
  assertClose(withFever.coolingSeekingMm, 5, 'seeking inherits fever offset');
  const withLuteal = round({
    thermoregulation: { coreTemperatureC: 38 },
    published: { thermoregulation: { lutealSetpointOffsetC: 0.5 } },
  });
  assertClose(withLuteal.heatMm, 25, 'luteal offset lowers heat readout');
  assertClose(withLuteal.coolingSeekingMm, 5, 'seeking inherits luteal offset');
  const withBoth = round({
    thermoregulation: { coreTemperatureC: 38 },
    published: { thermoregulation: { feverSetpointOffsetC: 0.5, lutealSetpointOffsetC: 0.25 } },
  });
  assertClose(withBoth.heatMm, 12.5, 'fever and luteal offsets add');
  assertClose(withBoth.coolingSeekingMm, 0, 'seeking stays zero below onset');
  const withColdFever = round({
    thermoregulation: { coreTemperatureC: 36 },
    published: { thermoregulation: { feverSetpointOffsetC: 0.5 } },
  });
  assertClose(withColdFever.coldMm, 75, 'fever offset raises cold readout');
  assertClose(withColdFever.warmthSeekingMm, 55, 'warmth seeking inherits offset');
  for (const offset of [-0.5, Number.NaN, '0.5']) {
    assert.deepEqual(
      round({
        thermoregulation: { coreTemperatureC: 38 },
        published: { thermoregulation: { feverSetpointOffsetC: offset } },
      }),
      plainHot,
      `invalid fever offset ${String(offset)} counts as zero`,
    );
  }
});

test('phase-3 interoception parameters reject invalid values', async (t) => {
  t.after(() => setWorkerParameterConfig());
  const cases = [
    ['interoception.energyTone.baselineMm', -0.01, /finite number in \[0, 100\]/],
    ['interoception.energyTone.baselineMm', 100.01, /finite number in \[0, 100\]/],
    ['interoception.energyTone.leptinGain', -0.01, /finite non-negative number/],
    ['interoception.thermalSeeking.coldOnsetMm', -1, /finite number in \[0, 100\]/],
    ['interoception.thermalSeeking.coldOnsetMm', 101, /finite number in \[0, 100\]/],
    ['interoception.thermalSeeking.coldGain', -0.1, /finite non-negative number/],
    ['interoception.thermalSeeking.heatOnsetMm', -1, /finite number in \[0, 100\]/],
    ['interoception.thermalSeeking.heatOnsetMm', 101, /finite number in \[0, 100\]/],
    ['interoception.thermalSeeking.heatGain', -0.1, /finite non-negative number/],
  ];
  let index = 0;
  for (const [paramId, value, pattern] of cases) {
    setWorkerParameterConfig({ parameters: { [paramId]: value } });
    index += 1;
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?phase3-bad-${index}`),
      (error) => error.message.includes(paramId) && pattern.test(error.message),
      `${paramId}=${String(value)} rejected`,
    );
  }
});

test('M98 default stress decomposition is bitwise equivalent to the legacy stress formula', (t) => {
  t.after(() => setWorkerParameterConfig());
  setWorkerParameterConfig({});

  const clampLegacy = (value, min, max) => Math.min(max, Math.max(min, value));
  const legacy = ({ cortisol, sympatheticMm, hedonicMm, afterglowMm }) => {
    const cortisolFinite = typeof cortisol === 'number' && Number.isFinite(cortisol);
    const cortisolRelative = cortisolFinite ? Math.max(0, cortisol) / 180 : 0;
    const sympathetic = typeof sympatheticMm === 'number' && Number.isFinite(sympatheticMm)
      ? clampLegacy(sympatheticMm, 0, 100)
      : 0;
    const acuteStressMm = clampLegacy(sympathetic * 0.9, 0, 100);
    const slowStressMm = clampLegacy((100 * (cortisolRelative - 1)) / 2, 0, 100);
    const rawStressMm = Math.max(slowStressMm, acuteStressMm);
    const hedonic = typeof hedonicMm === 'number' && Number.isFinite(hedonicMm)
      ? clampLegacy(hedonicMm, 0, 100)
      : 0;
    const afterglow = typeof afterglowMm === 'number' && Number.isFinite(afterglowMm)
      ? clampLegacy(afterglowMm, 0, 100)
      : 0;
    const hedonicCalmMm = clampLegacy(
      0.85 * Math.max(0, hedonic - 15) + 0.55 * afterglow - 0.5 * rawStressMm,
      0,
      100,
    );
    const stressMm = clampLegacy(rawStressMm - 0.2 * hedonicCalmMm, 0, 100);
    return { acuteStressMm, slowStressMm, hedonicCalmMm, stressMm };
  };

  const cortisolValues = [
    undefined,
    null,
    'high',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -10,
    0,
    90,
    179.99,
    180,
    180.01,
    360,
    540,
    720,
    800,
  ];
  const sympatheticValues = [
    undefined,
    null,
    'high',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -10,
    0,
    30,
    50,
    90,
    120,
  ];
  for (const cortisol of cortisolValues) {
    for (const sympatheticMm of sympatheticValues) {
      const next = round({
        adrenal: { cortisolNmolL: cortisol },
        autonomic: { sympatheticMm },
      });
      const expected = legacy({ cortisol, sympatheticMm });
      assert.equal(next.acuteStressMm, expected.acuteStressMm, `acute ${String(cortisol)}/${String(sympatheticMm)}`);
      assert.equal(next.slowStressMm, expected.slowStressMm, `slow ${String(cortisol)}/${String(sympatheticMm)}`);
      assert.equal(next.hedonicCalmMm, expected.hedonicCalmMm, `calm ${String(cortisol)}/${String(sympatheticMm)}`);
      assert.equal(next.stressMm, expected.stressMm, `stress ${String(cortisol)}/${String(sympatheticMm)}`);
    }
  }

  for (const hedonicMm of [undefined, 0, 15, 40, 100]) {
    for (const afterglowMm of [undefined, 0, 20, 100]) {
      const inputs = {
        adrenal: { cortisolNmolL: 400 },
        autonomic: { sympatheticMm: 60 },
        reward: hedonicMm === undefined ? undefined : { hedonicMm },
        sexualResponse: afterglowMm === undefined ? undefined : { afterglowMm },
      };
      const next = round(inputs);
      const expected = legacy({ cortisol: 400, sympatheticMm: 60, hedonicMm, afterglowMm });
      assert.equal(next.hedonicCalmMm, expected.hedonicCalmMm, `calm ${String(hedonicMm)}/${String(afterglowMm)}`);
      assert.equal(next.stressMm, expected.stressMm, `stress ${String(hedonicMm)}/${String(afterglowMm)}`);
    }
  }
});

test('M98 acuteStressMm and slowStressMm follow sympathetic and cortisol inputs with clamps', () => {
  assert.equal(round({ autonomic: { sympatheticMm: 0 } }).acuteStressMm, 0);
  assert.equal(round({ autonomic: { sympatheticMm: 50 } }).acuteStressMm, 45);
  assert.equal(round({ autonomic: { sympatheticMm: 90 } }).acuteStressMm, 81);
  assert.equal(round({ autonomic: { sympatheticMm: 120 } }).acuteStressMm, 90);
  assert.equal(round({ autonomic: { sympatheticMm: 1e9 } }).acuteStressMm, 90);
  for (const autonomic of [undefined, null, {}, { sympatheticMm: undefined }, { sympatheticMm: -10 }, { sympatheticMm: Number.NaN }, { sympatheticMm: Number.POSITIVE_INFINITY }]) {
    assert.equal(round({ autonomic }).acuteStressMm, 0, `sympathetic ${String(autonomic)}`);
  }

  const slowCases = [
    [undefined, 0],
    [null, 0],
    [0, 0],
    [90, 0],
    [180, 0],
    [360, 50],
    [540, 100],
    [720, 100],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
    [-20, 0],
  ];
  for (const [cortisolNmolL, expected] of slowCases) {
    const adrenal = cortisolNmolL === undefined || cortisolNmolL === null
      ? { cortisolNmolL }
      : { cortisolNmolL };
    assert.equal(
      round({ adrenal }).slowStressMm,
      expected,
      `cortisol ${String(cortisolNmolL)}`,
    );
  }
  assert.equal(round({ adrenal: {} }).slowStressMm, 0);
  assert.equal(round({ adrenal: undefined }).slowStressMm, 0);
  assert.deepEqual(round({ adrenal: undefined }).slowStressMm, 0);
});

test('M98 stress and pain inputs stay readouts: other readings and discomfort stay point-identical', () => {
  const baseline = round({ thirst: { thirst: 85 }, bladder: { volumeMl: 205 } });
  const withStress = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    adrenal: { cortisolNmolL: 540 },
    autonomic: { sympatheticMm: 20 },
  });
  assert.equal(withStress.acuteStressMm, 18);
  assert.equal(withStress.slowStressMm, 100);
  assert.equal(withStress.stressMm, 100);
  assert.deepEqual(
    {
      ...withStress,
      acuteStressMm: 0,
      slowStressMm: 0,
      stressMm: 0,
      hedonicCalmMm: 0,
    },
    baseline,
  );
  const withFeverPain = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    published: { feverDrive: { pyrogenicDrive: 1 } },
  });
  assert.equal(withFeverPain.painMm, 40);
  assert.deepEqual({ ...withFeverPain, painMm: 0 }, baseline);
  const withCramp = round({
    thirst: { thirst: 85 },
    bladder: { volumeMl: 205 },
    uterus: { crampMm: 45 },
  });
  assert.equal(withCramp.painMm, 45);
  assert.equal(withCramp.uterineCrampMm, 45);
  assert.equal(withCramp.discomfort, baseline.discomfort);
  assert.deepEqual({ ...withCramp, painMm: 0, uterineCrampMm: 0 }, baseline);
});

test('M98 painMm combines inflammatory, uterine and bowel proxies by max with clamps', () => {
  assert.deepEqual(fields.painMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.painMm, 0);
  assert.equal(round().painMm, 0);

  const pyrogenicCases = [
    [0, 0],
    [0.5, 20],
    [1, 40],
    [2, 40],
    [-0.5, 0],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
    [undefined, 0],
    ['1', 0],
  ];
  for (const [pyrogenicDrive, expected] of pyrogenicCases) {
    const next = round({
      published: pyrogenicDrive === undefined ? undefined : { feverDrive: { pyrogenicDrive } },
    });
    assert.equal(next.painMm, expected, `pyrogenic ${String(pyrogenicDrive)}`);
  }
  assert.equal(round({ published: {} }).painMm, 0);
  assert.equal(round({ published: { feverDrive: {} } }).painMm, 0);

  const crampCases = [
    [0, 0],
    [45, 45],
    [100, 100],
    [-10, 0],
    [140, 100],
    [Number.NaN, 0],
    [undefined, 0],
  ];
  for (const [crampMm, expected] of crampCases) {
    assert.equal(round({ uterus: { crampMm } }).painMm, expected, `cramp ${String(crampMm)}`);
  }
  assert.equal(round({ uterus: {} }).painMm, 0);
  assert.equal(round({ uterus: undefined }).painMm, 0);

  const colonCases = [
    [0, 0],
    [30, 30],
    [85, 85],
    [120, 100],
    [-5, 0],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
    ['85', 0],
  ];
  for (const [discomfortMm, expected] of colonCases) {
    assert.equal(round({ colon: { discomfortMm } }).painMm, expected, `colon ${String(discomfortMm)}`);
  }
  assert.equal(round({ colon: {} }).painMm, 0);
  assert.equal(round({ colon: undefined }).painMm, 0);

  assert.equal(
    round({
      uterus: { crampMm: 45 },
      colon: { discomfortMm: 85 },
      published: { feverDrive: { pyrogenicDrive: 1 } },
    }).painMm,
    85,
    'max not sum for three sources',
  );
  assert.equal(
    round({
      uterus: { crampMm: 120 },
      colon: { discomfortMm: 85 },
      published: { feverDrive: { pyrogenicDrive: 1 } },
    }).painMm,
    100,
    'clamps composite to 100',
  );
  assert.equal(
    round({
      uterus: { crampMm: 30 },
      colon: { discomfortMm: 60 },
      published: { feverDrive: { pyrogenicDrive: 1 } },
    }).painMm,
    60,
    'inflammatory 40 loses to colon 60',
  );
  assert.equal(
    round({
      uterus: { crampMm: 30 },
      colon: { discomfortMm: 20 },
      published: { feverDrive: { pyrogenicDrive: 1 } },
    }).painMm,
    40,
    'inflammatory 40 wins over cramp and colon',
  );
  assert.deepEqual(
    round({
      uterus: { crampMm: 45 },
      colon: { discomfortMm: 30 },
      published: { feverDrive: { pyrogenicDrive: 0.5 } },
    }),
    {
      ...BASELINE,
      painMm: 45,
      uterineCrampMm: 45,
      discomfort: 0,
    },
  );
});

test('M98 painMm reads feverDrive only through readPublished and never reads feverDrive directly', () => {
  const reads = [];
  const writes = [];
  heartbeat({
    read(partId) {
      if (partId === undefined) return { simulatedSeconds: 60, parts: {} };
      reads.push(partId);
      if (partId === 'feverDrive') throw new Error('interoception must not read feverDrive directly');
      return undefined;
    },
    readPublished(partId) {
      if (partId === 'feverDrive') return { pyrogenicDrive: 1 };
      return undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write(next) { writes.push(next); },
  });
  assert.equal(reads.includes('feverDrive'), false);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].painMm, 40);

  const noPublished = [];
  heartbeat({
    read(partId) {
      if (partId === undefined) return { simulatedSeconds: 60, parts: {} };
      if (partId === 'feverDrive') throw new Error('interoception must not read feverDrive directly');
      return partId === 'colon' ? { discomfortMm: 30 } : undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write(next) { noPublished.push(next); },
  });
  assert.equal(noPublished[0].painMm, 30, 'colon pain works without readPublished');

  const missingPublished = round({ uterus: { crampMm: 10 } });
  assert.equal(missingPublished.painMm, 10, 'missing readPublished keeps cramp pain');
});

test('M98 new stress and pain parameters override formulas, accept null fallbacks, and reject invalid values', async (t) => {
  t.after(() => setWorkerParameterConfig());

  const expectedParameterEntries = {
    'interoception.stress.sympatheticWeight': {
      unit: '1', value: 0.9, status: 'design', source: null, range: [0, 2],
    },
    'interoception.stress.cortisolReferenceNmolL': {
      unit: 'nmol/L', value: 180, status: 'design', source: 'SRC-KEENAN-2004', range: [80, 400],
    },
    'interoception.stress.cortisolGainMmPerRatio': {
      unit: 'mm/1', value: 50, status: 'design', source: null, range: [0, 100],
    },
    'interoception.pain.inflammatoryMaxMm': {
      unit: 'mm', value: 40, status: 'design', source: 'SRC-WEGNER-2014', range: [0, 100],
    },
    'interoception.pain.uterineCrampGain': {
      unit: '1', value: 1, status: 'design', source: null, range: [0, 2],
    },
    'interoception.pain.bowelDiscomfortGain': {
      unit: '1', value: 1, status: 'design', source: null, range: [0, 2],
    },
  };
  for (const [parameterId, spec] of Object.entries(expectedParameterEntries)) {
    const entry = parameterFile.parameters.find((parameter) => parameter.id === parameterId);
    assert.ok(entry, `${parameterId} declared`);
    assert.equal(entry.value, spec.value, `${parameterId} value`);
    assert.equal(entry.unit, spec.unit, `${parameterId} unit`);
    assert.equal(entry.status, spec.status, `${parameterId} status`);
    assert.equal(entry.source, spec.source, `${parameterId} source`);
    assert.deepEqual(entry.range, spec.range, `${parameterId} range`);
    assert.equal(parameterValues[parameterId], spec.value, `${parameterId} loads`);
    assert.match(entry.note, /design/, `${parameterId} note marks design`);
  }
  assert.match(
    parameterFile.parameters.find((parameter) => parameter.id === 'interoception.stress.sympatheticWeight').note,
    /acuteStressMm/,
  );

  setWorkerParameterConfig({
    parameters: {
      'interoception.stress.sympatheticWeight': 0.5,
      'interoception.stress.cortisolReferenceNmolL': 100,
      'interoception.stress.cortisolGainMmPerRatio': 25,
      'interoception.pain.inflammatoryMaxMm': 80,
      'interoception.pain.uterineCrampGain': 0.5,
      'interoception.pain.bowelDiscomfortGain': 2,
    },
  });
  const tuned = await import('../organs/human-organs/brain/interoception.ts?m98-params-tuned');
  const tunedRound = (inputs) => {
    let written;
    tuned.heartbeat({
      read: (partId) => partId === undefined ? { simulatedSeconds: 0 } : ({
        autonomic: inputs.autonomic,
        adrenal: inputs.adrenal,
        uterus: inputs.uterus,
        colon: inputs.colon,
      })[partId],
      ...(inputs.readPublished === undefined ? {} : { readPublished: () => inputs.readPublished }),
      actions: [],
      dt: 60,
      simulatedSeconds: 60,
      write: (next) => { written = next; },
    });
    return written;
  };
  assert.equal(tunedRound({ autonomic: { sympatheticMm: 30 } }).acuteStressMm, 15);
  assert.equal(tunedRound({ autonomic: { sympatheticMm: 250 } }).acuteStressMm, 50);
  assert.equal(tunedRound({ autonomic: { sympatheticMm: -5 } }).acuteStressMm, 0);
  assert.equal(tunedRound({ adrenal: { cortisolNmolL: 50 } }).slowStressMm, 0);
  assert.equal(tunedRound({ adrenal: { cortisolNmolL: 150 } }).slowStressMm, 12.5);
  assert.equal(tunedRound({ adrenal: { cortisolNmolL: 500 } }).slowStressMm, 100);
  assert.equal(tunedRound({ adrenal: { cortisolNmolL: Number.NaN } }).slowStressMm, 0);
  assert.equal(
    tunedRound({ readPublished: { pyrogenicDrive: 0.5 } }).painMm,
    40,
    'pain inflammatory max override 80 × 0.5',
  );
  assert.equal(
    tunedRound({ readPublished: { pyrogenicDrive: 2 } }).painMm,
    80,
    'pyrogenic clamps before max',
  );
  assert.equal(
    tunedRound({ uterus: { crampMm: 45 } }).painMm,
    22.5,
    'uterine gain 0.5',
  );
  assert.equal(
    tunedRound({ colon: { discomfortMm: 30 } }).painMm,
    60,
    'bowel gain 2',
  );
  assert.equal(
    tunedRound({ colon: { discomfortMm: 80 } }).painMm,
    100,
    'bowel gain 2 clamps at 100',
  );

  setWorkerParameterConfig({
    parameters: {
      'interoception.stress.cortisolReferenceNmolL': null,
      'interoception.stress.cortisolGainMmPerRatio': null,
      'interoception.pain.inflammatoryMaxMm': null,
      'interoception.pain.uterineCrampGain': null,
      'interoception.pain.bowelDiscomfortGain': null,
    },
  });
  const fallback = await import('../organs/human-organs/brain/interoception.ts?m98-params-null');
  let fallbackWritten;
  fallback.heartbeat({
    read: (partId) => partId === undefined ? { simulatedSeconds: 0 } : ({
      adrenal: { cortisolNmolL: 360 },
      uterus: { crampMm: 45 },
      colon: { discomfortMm: 30 },
    })[partId],
    readPublished: (partId) => (partId === 'feverDrive' ? { pyrogenicDrive: 1 } : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { fallbackWritten = next; },
  });
  assert.equal(fallbackWritten.slowStressMm, 50, 'null reference/gain fall back to 180/50');
  assert.equal(fallbackWritten.painMm, 45, 'null pain overrides fall back to 40/1/1 and max');

  const invalidCases = [
    ['interoception.stress.cortisolReferenceNmolL', 79, /finite number in \[80, 400\]/],
    ['interoception.stress.cortisolReferenceNmolL', 401, /finite number in \[80, 400\]/],
    ['interoception.stress.cortisolGainMmPerRatio', -0.1, /finite number in \[0, 100\]/],
    ['interoception.stress.cortisolGainMmPerRatio', 100.1, /finite number in \[0, 100\]/],
    ['interoception.pain.inflammatoryMaxMm', -0.1, /finite number in \[0, 100\]/],
    ['interoception.pain.inflammatoryMaxMm', 100.1, /finite number in \[0, 100\]/],
    ['interoception.pain.uterineCrampGain', -0.1, /finite number in \[0, 2\]/],
    ['interoception.pain.uterineCrampGain', 2.01, /finite number in \[0, 2\]/],
    ['interoception.pain.bowelDiscomfortGain', -0.1, /finite number in \[0, 2\]/],
    ['interoception.pain.bowelDiscomfortGain', 2.01, /finite number in \[0, 2\]/],
  ];
  let index = 0;
  for (const [parameterId, value, pattern] of invalidCases) {
    setWorkerParameterConfig({ parameters: { [parameterId]: value } });
    index += 1;
    await assert.rejects(
      import(`../organs/human-organs/brain/interoception.ts?m98-bad-${index}`),
      (error) => error.message.includes(parameterId) && pattern.test(error.message),
      `${parameterId}=${String(value)} rejected with full id`,
    );
  }
});

test('M98 stress and pain readouts are JSON-safe and bounded in 0-100', () => {
  const next = round({
    adrenal: { cortisolNmolL: 1e9 },
    autonomic: { sympatheticMm: 1e9 },
    colon: { discomfortMm: 1e9 },
    uterus: { crampMm: 1e9 },
    published: { feverDrive: { pyrogenicDrive: 1e9 } },
    reward: { hedonicMm: 1e9 },
    sexualResponse: { afterglowMm: 1e9 },
  });
  for (const field of ['acuteStressMm', 'slowStressMm', 'painMm', 'stressMm', 'hedonicCalmMm']) {
    assert.ok(Number.isFinite(next[field]), `${field} finite`);
    assert.ok(next[field] >= 0 && next[field] <= 100, `${field} within 0-100: ${next[field]}`);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(next)), next);
  assert.equal(JSON.stringify(next).includes('undefined'), false);
});
