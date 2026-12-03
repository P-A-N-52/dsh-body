import test from 'node:test';
import assert from 'node:assert/strict';
import { startGateway } from '../gateway.js';
import { checkpoint, launch } from '../test-support/harness.mjs';

test('a reserved keyword cue survives failure and skips offline catch-up', async (t) => {
  let wallTimeMs = 0;
  const options = { now: () => wallTimeMs, requireBinding: true, defaultNsfwSexual: true };
  const body = await launch(t, {
    catchUpMinutes: 2,
    heartbeatIntervalMs: 60_000,
    seed: { ...checkpoint({ wallTimeMs }), boundSessionId: 'bound' },
    gatewayOptions: options,
    modules: {
      'desire.mjs': [
        "export const id = 'desire';",
        "export const sexualCuePhrases = ['我现在有性欲'];",
        'export const initialState = { count: 0 };',
        "export const fields = { count: { mode: 'absolute', unit: '1' } };",
        'export function heartbeat(io) {',
        "  if (io.simulatedSeconds === 60 && io.cues.length) throw new Error('test retry');",
        "  io.write({ count: io.read('desire').count + io.cues.length });",
        '}',
      ].join('\n'),
    },
  });
  const cue = (gateway, messageId) => gateway.recordSexualCue({
    sessionId: 'bound', messageId, text: '我现在有性欲',
  });

  assert.ok(cue(body.gateway, 'one'));
  assert.equal((await body.gateway.tick()).failed, true);
  assert.equal(body.state().activeBatch.sexualCue, true);
  assert.ok(cue(body.gateway, 'two'));
  await body.gateway.stop();

  wallTimeMs = 120_000;
  const restarted = startGateway({
    ...options, manifestPath: body.manifestPath, statePath: body.statePath, port: 0, autoTick: false,
  });
  t.after(() => restarted.stop());
  await restarted.ready;
  assert.equal(restarted.getState().simulatedSeconds, 120);
  assert.equal(restarted.getState().parts.desire.count, 0);
  assert.equal(cue(restarted, 'one'), false);
  assert.equal(cue(restarted, 'two'), false);
  await restarted.tick();
  assert.equal(restarted.getState().parts.desire.count, 1);
  await restarted.tick();
  assert.equal(restarted.getState().parts.desire.count, 1);

  assert.ok(cue(restarted, 'three'));
  await restarted.unbindSession('bound');
  await restarted.bindSession('other');
  await restarted.tick();
  assert.equal(restarted.getState().parts.desire.count, 1);
});
