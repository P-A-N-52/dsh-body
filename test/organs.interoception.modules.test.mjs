import test from 'node:test';
import assert from 'node:assert/strict';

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
  assert.equal(interoception.reads.scan, true);
  assert.equal(interoception.reads.fields.length, 43);
  assert.equal(interoception.reads.published.length, 3);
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
  });
  assert.ok(secondary.hypoglycemiaMm > 0);
  assert.equal(secondary.libidoMm, 0);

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
