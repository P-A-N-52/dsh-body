import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { heartbeatSeconds, readManifest } from '../gateway/config.js';
import { applyHeartbeatResult, createFieldRegistry } from '../gateway/operations.js';
import { createBodyRunner } from '../gateway/runner.js';
import {
  BEDDING_CATALOG,
  getFullBedAcExposureSpecs,
} from '../lib/bed-ac.js';
import { summarizeGarmentInstance } from '../lib/wardrobe.js';
import { createBodyTools } from '../tools.js';
import { RACCUGLIA_DESIGN_SCENARIO_INPUTS, sweatConservationErrorG } from '../tools/verify-raccuglia-2018-clothing.mjs';
import { checkpoint, makeTempDir } from '../test-support/harness.mjs';

const now = Date.parse('2026-12-09T22:00:00+08:00');
const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function fakeExec(overrides = {}) {
  return {
    agent: { session: { id: overrides.sessionId ?? 'session-bed-ac' } },
    call: { id: overrides.callId ?? 'call-1' },
  };
}

async function startBody(t, { seed = null, requireBinding = false } = {}) {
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
    manifestPath: fullManifest,
    statePath,
    port: 0,
    autoTick: false,
    requireBinding,
    now: () => now,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  const tools = createBodyTools(gateway, { defaultNsfw: false });
  return { dir, statePath, gateway, tools };
}

function assertBodyStateValid(tools, res) {
  const schema = tools.body_state.output.schema;
  const allowed = new Set(Object.keys(schema.properties));
  for (const req of schema.required) {
    assert.ok(Object.hasOwn(res, req), `missing required key ${req}`);
  }
  for (const key of Object.keys(res)) {
    assert.ok(allowed.has(key), `unexpected key ${key}`);
  }
  assert.equal(/[\d０-９]/.test(JSON.stringify(res)), false, 'body_state must remain zero-digit');
}

test('bedding catalog keeps uncalibrated clo/evaporative resistance unknown (null)', () => {
  assert.equal(BEDDING_CATALOG.thin_duvet.thermalResistanceClo.value, null);
  assert.equal(BEDDING_CATALOG.thin_duvet.thermalResistanceClo.status, 'unknown');
  assert.equal(BEDDING_CATALOG.thick_duvet.thermalResistanceClo.value, null);
  assert.equal(BEDDING_CATALOG.thick_duvet.thermalResistanceClo.status, 'unknown');
  assert.equal(BEDDING_CATALOG.thick_duvet.evaporativeResistance.value, null);
});

test('deterministic bed sequence through real Gateway & body tools: remove one outer item -> enter bed -> full thin duvet -> kick off -> pull back legs -> switch thick duvet -> leave bed, preserving sleep, sweat, AC, and restart recovery', async (t) => {
  const { gateway, tools, statePath } = await startBody(t);
  let callSeq = 0;
  const act = async (args) => {
    callSeq += 1;
    return tools.body_act.execute(args, fakeExec({ callId: `bed-act-${callSeq}` }));
  };
  const sense = async (args = {}) => {
    callSeq += 1;
    const res = await tools.body_state.execute(args, fakeExec({ callId: `bed-sense-${callSeq}` }));
    assertBodyStateValid(tools, res);
    return res;
  };

  // Setup: seed everyday wardrobe, wear cotton T-shirt + A-line skirt + knit cardigan,
  // generate real sweat so we verify bed actions NEVER wipe sweat, and configure virtual AC (24 °C cool)
  // while room stays 27.2 °C (AC target MUST NOT overwrite room airTemperatureC!).
  for (const payload of [
    { type: 'wardrobe', op: 'seed_starter', pack: 'all' },
    { type: 'set_environment', op: 'set_indoor', airTemperatureC: 27.2, relativeHumidityPct: 50 },
    { type: 'set_environment', op: 'set_ac', on: true, mode: 'cool', targetTemperatureC: 24, fanLevel: 'low', timerMin: 120 },
    { type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' },
    { type: 'wardrobe', op: 'wear', instanceId: 'everyday-aline-skirt' },
    { type: 'wardrobe', op: 'wear', instanceId: 'everyday-cardigan' },
    { type: 'wardrobe', op: 'configure_moisture', config: RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig },
    { type: 'exercise', intensity: 0.7, durationMin: 8 },
  ]) {
    const r = await act(payload);
    assert.equal(r.ok, true);
    assert.equal(r.statusCode, 202);
  }
  for (let i = 0; i < 10; i += 1) await gateway.tick();

  // Verify virtual AC config is stored WITHOUT overwriting room airTemperatureC (27.2 °C != 24 °C)!
  let state = gateway.getState();
  assert.equal(state.parts.climate.airTemperatureC, 27.2);
  assert.equal(state.parts.climate.indoor.airTemperatureC, 27.2);
  assert.deepEqual(state.parts.climate.ac, {
    on: true,
    mode: 'cool',
    targetTemperatureC: 24,
    fanLevel: 'low',
    timerMin: 120,
  });
  const sweatBeforeBed = summarizeGarmentInstance(state.parts.clothing.wardrobe['starter-cotton-tshirt']).totalSweatG;
  const skinSweatBeforeBed = Object.values(state.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0);
  assert.ok(sweatBeforeBed > 0 && skinSweatBeforeBed > 0, 'pre-bed sweat should be non-zero');
  assert.equal(state.parts.sleep.sleeping, false);

  // Cool room to 22 °C so post-exercise sweat stops during the bed sequence, keeping AC config unchanged.
  assert.equal((await act({ type: 'set_environment', op: 'set_indoor', airTemperatureC: 22, relativeHumidityPct: 48 })).statusCode, 202);
  for (let i = 0; i < 25 && gateway.getState().parts.skin.sweatVolumeMl > 0; i += 1) await gateway.tick();
  const stableSweatG = summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']).totalSweatG;
  const stableSkinSweatG = Object.values(gateway.getState().parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0);
  const stableRoomTemp = gateway.getState().parts.climate.airTemperatureC;

  // Step 1: Remove ONE outer garment (knit cardigan) before bed; inner clothes & sweat remain untouched.
  assert.equal((await act({ type: 'wardrobe', op: 'remove', instanceId: 'everyday-cardigan', targetLocation: 'stored' })).statusCode, 202);
  await gateway.tick();
  const s1 = await sense();
  assert.deepEqual(s1.wearing, ['纯棉短袖T恤', 'A字半裙']);
  assert.equal(s1.summary.includes('在床：'), false);
  assert.ok(s1.summary.includes('空调：制冷开启'));

  // Step 2: Enter bed — must NOT force undressing, must NOT auto-sleep, must NOT wipe sweat!
  assert.equal((await act({ type: 'set_environment', op: 'enter_bed' })).statusCode, 202);
  await gateway.tick();
  state = gateway.getState();
  assert.equal(state.parts.climate.bed.inBed, true);
  assert.equal(state.parts.climate.bed.coverage, 'none');
  assert.equal(state.parts.climate.bed.lastEvent, 'entered_bed');
  assert.equal(state.parts.sleep.sleeping, false, 'entering bed must NOT automatically fall asleep');
  const s2 = await sense();
  assert.deepEqual(s2.wearing, ['纯棉短袖T恤', 'A字半裙']);
  assert.ok(s2.summary.includes('在床：未盖被'));
  assert.ok(s2.summary.includes('空调：制冷开启'));

  // Step 3: Cover fully with thin duvet.
  assert.equal((await act({ type: 'set_environment', op: 'cover_duvet', duvetType: 'thin_duvet', coverage: 'full' })).statusCode, 202);
  await gateway.tick();
  const s3 = await sense();
  assert.ok(s3.summary.includes('在床：盖着薄被'));
  assert.equal(gateway.getState().parts.climate.bed.duvetType, 'thin_duvet');
  assert.equal(gateway.getState().parts.climate.bed.coverage, 'full');

  // Step 4: Explicit deterministic kick off duvet (no random trigger).
  assert.equal((await act({ type: 'set_environment', op: 'kick_off_duvet' })).statusCode, 202);
  await gateway.tick();
  state = gateway.getState();
  assert.equal(state.parts.climate.bed.inBed, true);
  assert.equal(state.parts.climate.bed.duvetType, 'thin_duvet');
  assert.equal(state.parts.climate.bed.coverage, 'none');
  assert.equal(state.parts.climate.bed.lastEvent, 'kicked_off');
  const s4 = await sense();
  assert.ok(s4.summary.includes('在床：被子已踢开'));

  // Step 5: Pull back duvet for legs only (`partial_legs`).
  assert.equal((await act({ type: 'set_environment', op: 'pull_back_duvet', coverage: 'partial_legs' })).statusCode, 202);
  await gateway.tick();
  state = gateway.getState();
  assert.equal(state.parts.climate.bed.duvetType, 'thin_duvet');
  assert.equal(state.parts.climate.bed.coverage, 'partial_legs');
  assert.equal(state.parts.climate.bed.lastEvent, 'pulled_back');
  const s5 = await sense();
  assert.ok(s5.summary.includes('在床：薄被仅盖着腿部'));

  // Step 6: Switch to thick duvet (preserves inBed & partial_legs coverage).
  assert.equal((await act({ type: 'set_environment', op: 'change_duvet', duvetType: 'thick_duvet' })).statusCode, 202);
  await gateway.tick();
  state = gateway.getState();
  assert.equal(state.parts.climate.bed.duvetType, 'thick_duvet');
  assert.equal(state.parts.climate.bed.coverage, 'partial_legs');
  assert.equal(state.parts.climate.bed.lastEvent, 'changed_duvet');
  const s6 = await sense();
  assert.ok(s6.summary.includes('在床：厚被仅盖着腿部'));

  // Verify synthetic archive recovers exact bed, AC, wardrobe, sweat & sleep state across Gateway restart!
  const savedBeforeRestart = JSON.parse(readFileSync(statePath, 'utf8'));
  await gateway.stop();
  const restarted = await startBody(t, { seed: savedBeforeRestart });
  const rState = restarted.gateway.getState();
  assert.deepEqual(rState.parts.climate.bed, state.parts.climate.bed);
  assert.deepEqual(rState.parts.climate.ac, state.parts.climate.ac);
  assert.equal(rState.parts.climate.airTemperatureC, stableRoomTemp);
  assert.equal(rState.parts.sleep.sleeping, false);
  assert.ok(Math.abs(summarizeGarmentInstance(rState.parts.clothing.wardrobe['starter-cotton-tshirt']).totalSweatG - stableSweatG) < 1e-9);
  assert.ok(Math.abs(Object.values(rState.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0) - stableSkinSweatG) < 1e-9);
  assert.ok(sweatConservationErrorG(rState.parts.clothing).absErrorG < 1e-9);

  const afterRestartSense = await restarted.tools.body_state.execute({}, fakeExec({ callId: 'after-restart' }));
  assertBodyStateValid(restarted.tools, afterRestartSense);
  assert.ok(afterRestartSense.summary.includes('在床：厚被仅盖着腿部'));
  assert.ok(afterRestartSense.summary.includes('空调：制冷开启'));
  assert.deepEqual(afterRestartSense.wearing, ['纯棉短袖T恤', 'A字半裙']);

  // Step 7: Leave bed on restarted Gateway -> inBed false, coverage none, thick_duvet preserved on bed,
  // clothes/sweat/sleep/AC still untouched!
  const leaveRes = await restarted.tools.body_act.execute(
    { type: 'set_environment', op: 'leave_bed' },
    fakeExec({ callId: 'leave-bed' }),
  );
  assert.equal(leaveRes.statusCode, 202);
  await restarted.gateway.tick();
  const finalState = restarted.gateway.getState();
  assert.equal(finalState.parts.climate.bed.inBed, false);
  assert.equal(finalState.parts.climate.bed.coverage, 'none');
  assert.equal(finalState.parts.climate.bed.duvetType, 'thick_duvet');
  assert.equal(finalState.parts.climate.ac.on, true);
  assert.equal(finalState.parts.climate.ac.targetTemperatureC, 24);
  assert.equal(finalState.parts.climate.airTemperatureC, stableRoomTemp);
  assert.equal(finalState.parts.sleep.sleeping, false);

  const s7 = await restarted.tools.body_state.execute({}, fakeExec({ callId: 'after-leave' }));
  assertBodyStateValid(restarted.tools, s7);
  assert.equal(s7.summary.includes('在床：'), false);
  assert.ok(s7.summary.includes('空调：制冷开启'));
  assert.deepEqual(s7.wearing, ['纯棉短袖T恤', 'A字半裙']);
});

test('progressive disclosure (describe / inspect), on-demand focus (bed / ac), invalid input rejection, and old save compatibility', async (t) => {
  const { gateway, tools, statePath } = await startBody(t);

  // 1. Default body_act description stays compact and does NOT expose full sub-op specs table upfront.
  const defaultDesc = tools.body_act.description;
  const fullSpecs = getFullBedAcExposureSpecs();
  assert.ok(defaultDesc.length < JSON.stringify(fullSpecs).length * 0.5);
  for (const opName of ['kick_off_duvet', 'pull_back_duvet', 'select_duvet', 'set_ac']) {
    assert.equal(defaultDesc.includes(opName), false, `default body_act description must not expose "${opName}"`);
  }

  // 2. Describe without name exposes the full category spec in one call (parameters + example included);
  //    per-op describe stays available for single-op lookup; unknown op -> 404.
  const listed = await tools.body_act.execute({ type: 'set_environment', op: 'describe' }, fakeExec({ callId: 'desc-list' }));
  assert.equal(listed.ok, true);
  assert.equal(listed.statusCode, 200);
  assert.ok(listed.receipt.ops.some((o) => o.name === 'kick_off_duvet'));
  assert.ok(listed.receipt.ops.some((o) => o.name === 'set_ac'));
  for (const op of listed.receipt.ops) {
    assert.equal(Object.hasOwn(op, 'parameters'), true);
    assert.equal(Object.hasOwn(op, 'example'), true);
  }

  const acSpec = await tools.body_act.execute({ type: 'set_environment', op: 'describe', name: 'set_ac' }, fakeExec({ callId: 'desc-ac' }));
  assert.equal(acSpec.ok, true);
  assert.equal(acSpec.statusCode, 200);
  assert.ok(acSpec.receipt.parameters?.properties?.targetTemperatureC);
  assert.equal(acSpec.receipt.example?.tool, 'body_act');

  const unknownDesc = await tools.body_act.execute({ type: 'set_environment', op: 'describe', name: 'nonexistent_op' }, fakeExec({ callId: 'desc-404' }));
  assert.equal(unknownDesc.ok, false);
  assert.equal(unknownDesc.statusCode, 404);

  // Describe & inspect do NOT enqueue actions or mutate state.
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);

  // 3. Invalid inputs rejected via body_act (400, not enqueued) AND ignored cleanly via direct HTTP/submitAction (no state write!).
  const invalidPayloads = [
    { type: 'set_environment', op: 'set_ac' },
    { type: 'set_environment', op: 'set_ac', targetTemperatureC: 10 },
    { type: 'set_environment', op: 'set_ac', targetTemperatureC: 35 },
    { type: 'set_environment', op: 'set_ac', mode: 'turbo' },
    { type: 'set_environment', op: 'set_ac', fanLevel: 'max' },
    { type: 'set_environment', op: 'set_ac', timerMin: -5 },
    { type: 'set_environment', op: 'set_ac', timerMin: 2000 },
    { type: 'set_environment', op: 'select_duvet', duvetType: 'fur_blanket' },
    { type: 'set_environment', op: 'cover_duvet', coverage: 'head', duvetType: 'thin_duvet' },
  ];
  const climateBeforeInvalid = structuredClone(gateway.getState().parts.climate);
  for (const [idx, bad] of invalidPayloads.entries()) {
    const toolRes = await tools.body_act.execute(bad, fakeExec({ callId: `bad-tool-${idx}` }));
    assert.equal(toolRes.ok, false, `body_act should reject invalid payload #${idx}`);
    assert.equal(toolRes.statusCode, 400);

    // Also push directly to Gateway (simulating raw HTTP POST /actions) and confirm climate.heartbeat never writes invalid state!
    gateway.submitAction({ id: `bad-raw-${idx}`, ...bad });
  }
  // Covering duvet while out of bed (syntactically valid, semantically invalid when !inBed) also writes nothing.
  gateway.submitAction({ id: 'bad-cover-oob', type: 'set_environment', op: 'cover_duvet', duvetType: 'thin_duvet', coverage: 'full' });
  await gateway.tick();
  assert.deepEqual(gateway.getState().parts.climate, climateBeforeInvalid);

  // 4. Inspect returns structured details on demand (including numeric AC config & unknown clo); focus 'bed'/'ac' returns zero-digit qualitative text.
  await tools.body_act.execute({ type: 'set_environment', op: 'set_ac', on: true, mode: 'heat', targetTemperatureC: 26, fanLevel: 'medium', timerMin: 60 }, fakeExec({ callId: 'ac-heat' }));
  await gateway.tick();
  const inspected = await tools.body_act.execute({ type: 'set_environment', op: 'inspect' }, fakeExec({ callId: 'inspect-env' }));
  assert.equal(inspected.ok, true);
  assert.equal(inspected.statusCode, 200);
  assert.equal(inspected.receipt.ac.targetTemperatureC, 26);
  assert.equal(inspected.receipt.ac.timerMin, 60);
  assert.equal(inspected.receipt.airTemperatureC, 25, 'room temp must remain 25 °C despite AC setpoint 26 °C');
  assert.equal(inspected.receipt.beddingCatalog.thin_duvet.thermalResistanceClo.value, null);

  const acFocus = await tools.body_state.execute({ focus: 'ac' }, fakeExec({ callId: 'focus-ac' }));
  assertBodyStateValid(tools, acFocus);
  assert.ok(acFocus.summary.includes('制热'));
  const bedFocus = await tools.body_state.execute({ focus: 'bed' }, fakeExec({ callId: 'focus-bed' }));
  assertBodyStateValid(tools, bedFocus);
  assert.equal(bedFocus.summary, '当前不在床上。');

  // 5. Old checkpoint without bed/ac/wardrobe boots cleanly without auto-creating/wearing items and preserves legacy output.
  const oldSeed = checkpoint({
    wallTimeMs: now,
    simulatedSeconds: 180,
    parts: {
      climate: { airTemperatureC: 21, relativeHumidityPct: 50 },
      clothing: { wornLayerIds: [] },
    },
  });
  const oldBody = await startBody(t, { seed: oldSeed });
  const oldState = oldBody.gateway.getState();
  assert.deepEqual(oldState.parts.clothing.wardrobe, {});
  assert.equal(oldState.parts.climate.bed.inBed, false);
  assert.equal(oldState.parts.climate.ac.on, false);
  const oldSense = await oldBody.tools.body_state.execute({}, fakeExec({ callId: 'old-sense' }));
  assertBodyStateValid(oldBody.tools, oldSense);
  assert.equal(oldSense.summary.includes('穿着：'), false);
  assert.equal(oldSense.summary.includes('在床：'), false);
  assert.equal(oldSense.summary.includes('空调：'), false);
});

test('offline deterministic replay of bed sequence produces bit-for-bit identical trajectories without network or randomness', async () => {
  async function runReplay() {
    const runner = createBodyRunner(readManifest(fullManifest));
    try {
      const modules = await runner.describe({ profile: { weightKg: 75, heightCm: 170, timezoneOffsetMin: 480 }, nsfw: null });
      const registry = createFieldRegistry(modules);
      let snapshot = { simulatedSeconds: 0, parts: Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState])) };
      let publishedParts = {};
      const timeline = new Map([
        [1, [
          { type: 'wardrobe', op: 'seed_starter', pack: 'all' },
          { type: 'wardrobe', op: 'wear', instanceId: 'everyday-blouse' },
          { type: 'wardrobe', op: 'wear', instanceId: 'everyday-cardigan' },
          { type: 'set_environment', op: 'set_ac', on: true, mode: 'cool', targetTemperatureC: 25, fanLevel: 'auto', timerMin: 90 },
        ]],
        [2, [{ type: 'wardrobe', op: 'remove', instanceId: 'everyday-cardigan', targetLocation: 'stored' }]],
        [3, [{ type: 'set_environment', op: 'enter_bed' }]],
        [4, [{ type: 'set_environment', op: 'cover_duvet', duvetType: 'thin_duvet', coverage: 'full' }]],
        [5, [{ type: 'set_environment', op: 'kick_off_duvet' }]],
        [6, [{ type: 'set_environment', op: 'pull_back_duvet', coverage: 'partial_legs' }]],
        [7, [{ type: 'set_environment', op: 'change_duvet', duvetType: 'thick_duvet' }]],
        [8, [{ type: 'set_environment', op: 'leave_bed' }]],
      ]);
      const trace = [];
      for (let round = 1; round <= 8; round += 1) {
        const simSec = round * heartbeatSeconds;
        const res = await runner.heartbeat({
          snapshot,
          publishedParts,
          actions: timeline.get(round) ?? [],
          dt: heartbeatSeconds,
          simulatedSeconds: simSec,
          wallTimeMs: now + simSec * 1000,
        });
        ({ snapshot, publishedParts } = applyHeartbeatResult(registry, snapshot, simSec, res));
        trace.push({
          round,
          bed: snapshot.parts.climate.bed,
          ac: snapshot.parts.climate.ac,
          airTemperatureC: snapshot.parts.climate.airTemperatureC,
          sleeping: snapshot.parts.sleep.sleeping,
          worn: Object.values(snapshot.parts.clothing.wardrobe).filter((g) => g.location === 'worn').map((g) => g.instanceId),
        });
      }
      return trace;
    } finally {
      await runner.close();
    }
  }

  const r1 = await runReplay();
  const r2 = await runReplay();
  assert.deepEqual(r1, r2);
  assert.deepEqual(r1.map((x) => x.bed.lastEvent), [
    null,
    null,
    'entered_bed',
    'covered',
    'kicked_off',
    'pulled_back',
    'changed_duvet',
    'left_bed',
  ]);
  assert.ok(r1.every((x) => x.sleeping === false && x.airTemperatureC === 25 && x.ac.targetTemperatureC === 25));
  assert.deepEqual(r1[7].worn, ['everyday-blouse']);
});

test('real HTTP Gateway (/actions and /state) and sleeping-body kick_off_duvet/inspect keep sleep intact', async (t) => {
  const { gateway, tools } = await startBody(t);
  const info = await gateway.ready;
  const baseUrl = `http://127.0.0.1:${info.port}`;

  // Put body to sleep and enter bed via real HTTP POST /actions (same path as external clients/UI).
  for (const body of [
    { id: 'http-bed-1', type: 'set_environment', op: 'enter_bed', duvetType: 'thin_duvet', coverage: 'full' },
    { id: 'http-sleep-1', type: 'sleep' },
  ]) {
    const res = await fetch(`${baseUrl}/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 202);
  }
  await gateway.tick();

  let httpState = await (await fetch(`${baseUrl}/state`)).json();
  assert.equal(httpState.parts.sleep.sleeping, true);
  assert.equal(httpState.parts.climate.bed.inBed, true);
  assert.equal(httpState.parts.climate.bed.coverage, 'full');

  // Explicit kick_off_duvet + read-only inspect during sleep keep sleeping === true!
  const kickRes = await fetch(`${baseUrl}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'http-kick-1', type: 'set_environment', op: 'kick_off_duvet' }),
  });
  assert.equal(kickRes.status, 202);
  await gateway.tick();

  const inspected = await tools.body_act.execute({ type: 'set_environment', op: 'inspect' }, fakeExec({ callId: 'sleep-inspect' }));
  assert.equal(inspected.ok, true);
  assert.equal(inspected.receipt.bed.lastEvent, 'kicked_off');
  assert.equal(inspected.receipt.bed.coverage, 'none');

  httpState = await (await fetch(`${baseUrl}/state`)).json();
  assert.equal(httpState.parts.sleep.sleeping, true, 'explicit kick_off_duvet and inspect must not unexpectedly alter sleep');
});
