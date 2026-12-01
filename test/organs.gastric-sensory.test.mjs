import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { heartbeat, initialState, fields } from '../organs/human-organs/stomach/gastric-sensory.ts';

function round(stomach) {
  let written;
  heartbeat({
    read: (id) => (id === 'stomach' ? stomach : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
  });
  return written;
}

test('empty stomach maps to zero', () => {
  assert.equal(round({ volumeMl: 0 }).mechanical, 0);
  assert.equal(round({ volumeMl: 0 }).overfullnessMm, 0);
});

test('reference volume maps to one', () => {
  assert.equal(round({ volumeMl: 500 }).mechanical, 1);
});

test('half reference maps to 0.5', () => {
  assert.ok(Math.abs(round({ volumeMl: 250 }).mechanical - 0.5) < 1e-12);
});

test('volume above reference clamps to one', () => {
  assert.equal(round({ volumeMl: 2000 }).mechanical, 1);
});

test('missing stomach and NaN volume map to zero', () => {
  assert.equal(round(undefined).mechanical, 0);
  assert.equal(round({ volumeMl: Number.NaN }).mechanical, 0);
  assert.equal(round({ volumeMl: -100 }).mechanical, 0);
  assert.equal(round(undefined).overfullnessMm, 0);
  assert.equal(round({ volumeMl: Number.NaN }).overfullnessMm, 0);
  assert.equal(round({ volumeMl: -100 }).overfullnessMm, 0);
});

test('overfullness stays zero at and below the 1000 mL onset', () => {
  for (const volumeMl of [0, 250, 500, 999, 1000]) {
    assert.equal(round({ volumeMl }).overfullnessMm, 0, String(volumeMl));
  }
});

test('overfullness rises linearly between onset and reference', () => {
  // (1200 − 1000) / (3000 − 1000) × 100 = 10 mm
  assert.ok(Math.abs(round({ volumeMl: 1200 }).overfullnessMm - 10) < 1e-12);
  // (2000 − 1000) / (3000 − 1000) × 100 = 50 mm
  assert.ok(Math.abs(round({ volumeMl: 2000 }).overfullnessMm - 50) < 1e-12);
});

test('overfullness saturates at 100 mm from the reference volume upward', () => {
  assert.equal(round({ volumeMl: 3000 }).overfullnessMm, 100);
  assert.equal(round({ volumeMl: 5000 }).overfullnessMm, 100);
  assert.equal(round({ volumeMl: 12000 }).overfullnessMm, 100);
});

test('overfullness distinguishes 1.2 L from 5 L while mechanical cannot (M44 P0)', () => {
  const small = round({ volumeMl: 1200 });
  const large = round({ volumeMl: 5000 });
  assert.equal(small.mechanical, 1);
  assert.equal(large.mechanical, 1);
  assert.ok(large.overfullnessMm > small.overfullnessMm);
  assert.ok(Math.abs(small.overfullnessMm - 10) < 1e-12);
  assert.equal(large.overfullnessMm, 100);
});

test('overfullness is monotonic in volume', () => {
  let previous = -1;
  for (let volumeMl = 0; volumeMl <= 4000; volumeMl += 100) {
    const value = round({ volumeMl }).overfullnessMm;
    assert.ok(value >= previous, `overfullness must not decrease at ${volumeMl} mL`);
    previous = value;
  }
});

test('mechanical and overfullness stay finite and in range for extreme volumes', () => {
  for (const volumeMl of [Number.NaN, Number.POSITIVE_INFINITY, -1e9, 1e9]) {
    const written = round({ volumeMl });
    assert.ok(Number.isFinite(written.mechanical));
    assert.ok(Number.isFinite(written.overfullnessMm));
    assert.ok(written.mechanical >= 0 && written.mechanical <= 1);
    assert.ok(written.overfullnessMm >= 0 && written.overfullnessMm <= 100);
  }
});

test('the module declares the overfullness field and zero-initializes it', () => {
  assert.deepEqual(fields.overfullnessMm, { unit: 'mm', mode: 'absolute' });
  assert.equal(initialState.mechanical, 0);
  assert.equal(initialState.overfullnessMm, 0);
});

test('distension parameters are design placeholders with no source', () => {
  const data = JSON.parse(readFileSync(
    new URL('../organs/human-organs/stomach/gastric-sensory.parameters.json', import.meta.url),
    'utf8',
  ));
  const onset = data.parameters.find((entry) => entry.id === 'stomachSensory.distension.onsetMl');
  const reference = data.parameters.find((entry) => entry.id === 'stomachSensory.distension.referenceMl');
  for (const parameter of [onset, reference]) {
    assert.ok(parameter, `${parameter?.id ?? 'distension parameter'} must be declared`);
    assert.equal(parameter.status, 'design');
    assert.equal(parameter.source, null);
  }
  assert.equal(onset.value, 1000);
  assert.equal(reference.value, 3000);
});
