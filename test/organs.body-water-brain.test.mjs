import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue } from '../json-safe.js';
import * as adh from '../organs/human-organs/brain/hypothalamus-adh.ts';
import * as thirst from '../organs/human-organs/brain/hypothalamus-thirst.ts';

const ADH_TIME_CONSTANT_MIN = 10;
const ADH_THRESHOLD_MOSM_KG = 284.3;
const ADH_OSMOTIC_SLOPE = 0.15;
const ADH_VOLUME_THRESHOLD = 0.08;
const ADH_VOLUME_GAIN = 2.0;
const ADH_REFERENCE_PV_ML = 2500;
const THIRST_THRESHOLD_MOSM_KG = 285.23;
const THIRST_SLOPE_MM = 5.4;
const THIRST_VOLUME_THRESHOLD = 0.08;
const THIRST_VOLUME_GAIN_MM = 300;
const THIRST_REFERENCE_PV_ML = 2500;

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} != ${expected}`);
}

function adhNextTarget(plasmaOsmolalityMOsmKg, plasmaVolumeMl, dtSeconds = 60, previous = 1) {
  const osmTerm = Math.max(0, plasmaOsmolalityMOsmKg - ADH_THRESHOLD_MOSM_KG) * ADH_OSMOTIC_SLOPE;
  const volumeDeficit = 1 - plasmaVolumeMl / ADH_REFERENCE_PV_ML;
  const volumeTerm = Math.max(0, volumeDeficit - ADH_VOLUME_THRESHOLD) * ADH_VOLUME_GAIN;
  const target = Math.min(3, Math.max(0, 1 + osmTerm + volumeTerm));
  const approach = 1 - Math.exp(-(dtSeconds / 60) / ADH_TIME_CONSTANT_MIN);
  return previous + approach * (target - previous);
}

function runAdh({ bodyFluid, blood, prev = { relativeConcentration: 1 }, dt = 60, wallTimeMs, forbidBlood = false } = {}) {
  let written;
  adh.heartbeat({
    read: (id) => {
      if (id === 'hypothalamusAdh') return prev;
      if (id === 'bodyFluid') return bodyFluid;
      if (id === 'blood') {
        if (forbidBlood) throw new Error('new dual-drive branch must not read blood');
        return blood;
      }
      return undefined;
    },
    dt,
    ...(wallTimeMs === undefined ? {} : { wallTimeMs }),
    write: (next) => { written = next; },
  });
  assertJsonValue(written);
  return written;
}

function thirstAt(bodyFluid) {
  let written;
  thirst.heartbeat({
    read: (id) => (id === 'bodyFluid' ? bodyFluid : undefined),
    dt: 60,
    write: (next) => { written = next; },
  });
  assertJsonValue(written);
  return written.thirst;
}

test('ADH dual drive applies thresholded osmolality and plasma-volume terms with first-order lag', () => {
  const baseline = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 284.3, plasmaVolumeMl: 2500 },
    prev: { relativeConcentration: 1 },
  });
  assert.equal(baseline.relativeConcentration, 1);

  const osmHigh = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 2500 },
    prev: { relativeConcentration: 1 },
  });
  assertClose(
    osmHigh.relativeConcentration,
    adhNextTarget(290, 2500),
    'osmolality-only ADH target',
  );

  const volumeAtThreshold = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 284.3, plasmaVolumeMl: 2500 * (1 - 0.08) },
    prev: { relativeConcentration: 1 },
  });
  assert.equal(volumeAtThreshold.relativeConcentration, 1);

  const volumeHigh = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 284.3, plasmaVolumeMl: 2250 },
    prev: { relativeConcentration: 1 },
  });
  assertClose(
    volumeHigh.relativeConcentration,
    adhNextTarget(284.3, 2250),
    'volume term starts only after 8% plasma-volume loss',
  );
  assert.ok(volumeHigh.relativeConcentration > 1);

  const combined = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 286, plasmaVolumeMl: 2100 },
    prev: { relativeConcentration: 1 },
  });
  assertClose(
    combined.relativeConcentration,
    adhNextTarget(286, 2100),
    'osmolality and volume terms add before clamping',
  );

  const clamped = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 2000, plasmaVolumeMl: 2500 },
    prev: { relativeConcentration: 1 },
  });
  assertClose(
    clamped.relativeConcentration,
    1 + (1 - Math.exp(-1 / ADH_TIME_CONSTANT_MIN)) * (3 - 1),
    'ADH target clamps at relativeMaximum',
  );

  const falling = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 280, plasmaVolumeMl: 2700 },
    prev: { relativeConcentration: 2 },
  });
  assert.ok(falling.relativeConcentration < 2 && falling.relativeConcentration > 1);
});

test('ADH new branch does not require blood and rejects invalid new-branch fields without writing', () => {
  const written = runAdh({
    bodyFluid: { plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 2500 },
    forbidBlood: true,
  });
  assert.ok(written.relativeConcentration > 1);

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
      adh.heartbeat({
        read: (id) => (id === 'hypothalamusAdh' ? { relativeConcentration: 1 } : id === 'bodyFluid' ? bodyFluid : undefined),
        dt: 60,
        write: (next) => { writes.push(next); },
      });
    }, Error, label);
    assert.equal(writes.length, 0, `${label}: must not write`);
  }
});

test('ADH legacy branch without plasmaOsmolalityMOsmKg still reads waterDeficit and blood volume', () => {
  const legacy = runAdh({
    bodyFluid: { waterDeficit: 0.2 },
    blood: { bloodVolumeMl: 4000 },
    prev: { relativeConcentration: 1 },
    dt: 60,
  });
  const target = 1 + 0.2 + 0.5 * (1 - 4000 / 5000);
  const expected = 1 + (1 - Math.exp(-1 / ADH_TIME_CONSTANT_MIN)) * (target - 1);
  assertClose(legacy.relativeConcentration, expected, 'legacy ADH target');

  assert.throws(() => {
    adh.heartbeat({
      read: (id) => (id === 'bodyFluid' ? { waterDeficit: 0 } : id === 'blood' ? { bloodVolumeMl: -1 } : undefined),
      dt: 60,
      write: () => {},
    });
  }, /blood\.bloodVolumeMl/);
});

test('thirst dual drive uses osmolality threshold, volume threshold and 0..100 clamp', () => {
  assert.equal(thirstAt({ plasmaOsmolalityMOsmKg: 285.2, plasmaVolumeMl: 2500 }), 0);
  assert.equal(thirstAt({ plasmaOsmolalityMOsmKg: 285.23, plasmaVolumeMl: 2500 }), 0);

  const osmOnly = thirstAt({ plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 2500 });
  assertClose(osmOnly, (290 - THIRST_THRESHOLD_MOSM_KG) * THIRST_SLOPE_MM, 'osmolality thirst');

  const volumeAtThreshold = thirstAt({
    plasmaOsmolalityMOsmKg: 285,
    plasmaVolumeMl: 2500 * (1 - 0.08),
  });
  assert.equal(volumeAtThreshold, 0);

  const volumeOnly = thirstAt({ plasmaOsmolalityMOsmKg: 285, plasmaVolumeMl: 2250 });
  assertClose(volumeOnly, (0.1 - 0.08) * THIRST_VOLUME_GAIN_MM, 'volume thirst');

  const combined = thirstAt({ plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 2000 });
  const expected = (290 - THIRST_THRESHOLD_MOSM_KG) * THIRST_SLOPE_MM
    + (0.2 - 0.08) * THIRST_VOLUME_GAIN_MM;
  assertClose(combined, expected, 'combined thirst');

  assert.equal(thirstAt({ plasmaOsmolalityMOsmKg: 320, plasmaVolumeMl: 2500 }), 100);
  assert.equal(thirstAt({ plasmaOsmolalityMOsmKg: 320, plasmaVolumeMl: 0 }), 100);
});

test('thirst new branch rejects malformed inputs and legacy pure-water branch still works', () => {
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
      thirst.heartbeat({
        read: (id) => (id === 'bodyFluid' ? bodyFluid : undefined),
        dt: 60,
        write: (next) => { writes.push(next); },
      });
    }, Error, label);
    assert.equal(writes.length, 0, `${label}: must not write`);
  }

  const legacy = thirstAt({ waterVolumeMl: 28400 });
  const equivalentOsmolality = 285.23 * (30000 / (30000 - 1600));
  const expectedLegacy = Math.min(100, Math.max(0, (equivalentOsmolality - 285.23) * 5.4));
  assertClose(legacy, expectedLegacy, 'legacy pure-water thirst branch');
  assert.equal(thirstAt(undefined), 0);
});
