import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { checkpoint, startRealBody } from '../test-support/harness.mjs';

test('startRealBody boots the real manifest with tools, fixed now, and lifecycle cleanup', async (t) => {
  const body = await startRealBody(t);
  assert.ok(body.gateway, 'returns the started gateway');
  assert.ok(body.tools?.body_act?.execute, 'returns body tools');
  assert.ok(body.statePath.endsWith('body-state.json'));
  assert.equal(typeof body.state, 'function');

  // A read-only inspect through the real tools proves the full manifest loaded.
  const inspected = await body.tools.body_act.execute(
    { type: 'wardrobe', op: 'inspect' },
    { agent: { session: { id: 'harness-probe' } }, call: { id: 'probe-1' } },
  );
  assert.equal(inspected.ok, true);
});

test('startRealBody round-trips verbatim seeds into the state file and captures logs', async (t) => {
  const seed = checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts: { climate: { airTemperatureC: 21, relativeHumidityPct: 50 } },
  });
  const withExtra = { ...seed, parameters: { sweatRateProbe: 1 }, boundSessionId: 'harness-probe' };
  const body = await startRealBody(t, { seed: withExtra });
  const onDisk = JSON.parse(readFileSync(body.statePath, 'utf8'));
  assert.equal(onDisk.parameters.sweatRateProbe, 1, 'seed extras are written verbatim before boot');
  assert.equal(onDisk.boundSessionId, 'harness-probe');
  assert.equal(typeof body.logs.push, 'function', 'captures console output into logs array');
});

test('startRealBody catchUpMinutes override caps offline catch-up rounds', async (t) => {
  let clockMs = 100 * 60_000;
  const past = checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts: {
      clothing: {
        wornLayerIds: [],
        wardrobe: {},
        skinSurface: { zones: {}, odor: null },
        shower: {
          active: true,
          startedAtSimSec: 0,
          endedAtSimSec: null,
          elapsedMin: 0,
          endReason: null,
          skinWet: true,
          wetZones: ['chest', 'abdomen', 'upperBack', 'lowerBack', 'shouldersArms', 'hipsThighs', 'lowerLegs'],
        },
      },
    },
  });
  const capped = await startRealBody(t, { seed: past, now: () => clockMs, catchUpMinutes: 2 });
  assert.equal(capped.gateway.getState().parts.clothing.shower.elapsedMin, 2,
    'override caps catch-up at 2 rounds even though 100 minutes elapsed');

  const uncapped = await startRealBody(t, { seed: past, now: () => clockMs });
  assert.equal(uncapped.gateway.getState().parts.clothing.shower.elapsedMin, 100,
    'without override the real manifest budget (720) covers all 100 elapsed minutes');
});
