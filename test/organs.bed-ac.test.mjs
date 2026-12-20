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

  // 叠穿保温会延长运动后出汗；在汗液支付和下一轮衣物接收都稳定后再记对照。
  assert.equal((await act({ type: 'set_environment', op: 'set_indoor', airTemperatureC: 18, relativeHumidityPct: 48 })).statusCode, 202);
  await gateway.tick();
  for (let i = 0; i < 90 && gateway.getState().parts.skin.sweatVolumeMl > 0; i += 1) await gateway.tick();
  assert.equal(gateway.getState().parts.skin.sweatVolumeMl, 0);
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
  assert.equal(inspected.receipt.lightLux, null, 'inspect exposes lightLux (default unprovided null)');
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

test('progressive disclosure covers every consumable set_environment and wardrobe op (weather/indoor/exposure four, wardrobe management plus sensory reads) with dryingContext, single-op lookup, query filter, unknown 404, and zero side effects', async (t) => {
  const { gateway, tools, statePath } = await startBody(t);
  const act = (args, callId) => tools.body_act.execute(args, fakeExec({ callId }));

  // 1. set_environment full list must disclose ALL 14 consumable op entries
  //    (bed/AC 8 with change_duvet as select_duvet alias + weather/indoor/exposure/light 5 + inspect).
  const EXPECTED_ENV_OPS = [
    'enter_bed', 'leave_bed', 'select_duvet', 'cover_duvet', 'pull_back_duvet',
    'uncover_duvet', 'kick_off_duvet', 'set_ac',
    'set_outdoor_weather', 'clear_outdoor_weather', 'set_indoor', 'set_exposure', 'set_light',
    'inspect',
  ];
  const envListed = await act({ type: 'set_environment', op: 'describe' }, 'disc-env-list');
  assert.equal(envListed.ok, true);
  assert.equal(envListed.statusCode, 200);
  const envNames = envListed.receipt.ops.map((o) => o.name);
  for (const name of EXPECTED_ENV_OPS) {
    assert.ok(envNames.includes(name), `set_environment disclosure missing op "${name}"`);
  }
  for (const op of envListed.receipt.ops) {
    assert.equal(Object.hasOwn(op, 'parameters'), true, `env op ${op.name} must expose parameters in full list`);
    assert.equal(Object.hasOwn(op, 'example'), true, `env op ${op.name} must expose example in full list`);
  }

  // Weather/indoor/exposure four: schemas match real climate.ts consumption exactly.
  const setIndoor = await act({ type: 'set_environment', op: 'describe', name: 'set_indoor' }, 'disc-set-indoor');
  assert.equal(setIndoor.ok, true, 'set_indoor must be discoverable (previously 404)');
  assert.equal(setIndoor.statusCode, 200);
  assert.deepEqual(setIndoor.receipt.parameters.required, ['type', 'op', 'airTemperatureC', 'relativeHumidityPct']);
  assert.deepEqual(setIndoor.receipt.parameters.properties.relativeHumidityPct.minimum, 0);
  assert.deepEqual(setIndoor.receipt.parameters.properties.relativeHumidityPct.maximum, 100);

  const weatherSpec = await act({ type: 'set_environment', op: 'describe', name: 'set_outdoor_weather' }, 'disc-weather');
  assert.equal(weatherSpec.ok, true, 'set_outdoor_weather must be discoverable (previously 404)');
  const weatherSchema = weatherSpec.receipt.parameters;
  const weatherObj = weatherSchema.properties.weather;
  for (const key of ['temperature2mC', 'relativeHumidity2mPct', 'airTemperatureC', 'relativeHumidityPct']) {
    assert.ok(Object.hasOwn(weatherObj.properties, key), `weather object schema missing ${key}`);
    assert.ok(Object.hasOwn(weatherSchema.properties, key), `flat schema missing ${key}`);
  }
  // Schema must express the real contract structurally: a complete temperature/RH pair (canonical OR
  // legacy alias, mixable within one data source) is required — nested weather takes precedence as the
  // sole data source when it is a plain object, flat keys are only constrained when no nested object
  // shadows them. Verified against the runtime sanitizer matrix below via a minimal Draft-7 subset.
  assert.ok(weatherSchema.if && weatherSchema.else, 'weather schema must select flat constraints only when no nested object shadows them');
  assert.ok(!Array.isArray(weatherSchema.anyOf), 'top-level anyOf must not force canonical-only pairs (aliases are legal)');
  assert.ok(Array.isArray(weatherSchema.else.allOf) && weatherSchema.else.allOf.length === 2, 'flat branch must carry per-field conditional pair clauses');
  assert.ok(Array.isArray(weatherSchema.properties.weather.allOf) && weatherSchema.properties.weather.allOf.length === 2, 'nested weather must carry the same per-field conditional pair clauses');
  for (const clause of weatherSchema.properties.weather.allOf) {
    assert.ok(clause.if && clause.then && clause.else, 'each field pair must be a per-field ?? conditional');
    assert.equal(clause.if.properties && Object.values(clause.if.properties)[0].type, 'null', 'the fallback condition must be canonical null-or-absent');
  }
  assert.ok(/平铺/.test(weatherSchema.description));
  assert.ok(/airTemperatureC/.test(weatherSchema.description), 'legacy flat aliases must be disclosed');
  assert.ok(/coordinates/.test(weatherObj.properties.location.description), 'location must disclose coordinates-precision default');
  assert.ok(/resolution:"city"|resolution\s*:\s*'city'|resolution .city./.test(weatherObj.properties.location.description), 'location must disclose explicit city rounding');

  // Minimal Draft-7 subset validator for exactly the keywords used in this disclosure schema.
  function validateSubset(schema, data) {
    if (schema.const !== undefined && data !== schema.const) return false;
    if (schema.enum !== undefined && !schema.enum.some((v) => v === data)) return false;
    if (schema.type !== undefined) {
      const types = Array.isArray(schema.type) ? schema.type : [schema.type];
      const ok = types.some((tp) => {
        if (tp === 'null') return data === null;
        if (tp === 'object') return typeof data === 'object' && data !== null && !Array.isArray(data);
        if (tp === 'array') return Array.isArray(data);
        if (tp === 'number') return typeof data === 'number' && Number.isFinite(data);
        if (tp === 'string') return typeof data === 'string';
        if (tp === 'boolean') return typeof data === 'boolean';
        return true;
      });
      if (!ok) return false;
    }
    if (typeof data === 'number') {
      if (schema.minimum !== undefined && data < schema.minimum) return false;
      if (schema.maximum !== undefined && data > schema.maximum) return false;
    }
    if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(data, key)) return false;
      }
      for (const [key, sub] of Object.entries(schema.properties ?? {})) {
        if (Object.hasOwn(data, key) && !validateSubset(sub, data[key])) return false;
      }
    }
    if (schema.anyOf && !schema.anyOf.some((sub) => validateSubset(sub, data))) return false;
    if (schema.allOf && !schema.allOf.every((sub) => validateSubset(sub, data))) return false;
    if (schema.if) {
      return validateSubset(schema.if, data)
        ? (schema.then ? validateSubset(schema.then, data) : true)
        : (schema.else ? validateSubset(schema.else, data) : true);
    }
    return true;
  }

  // Matrix aligned with the runtime sanitizer contract (climate.ts action.weather ?? action; lib/weather.js
  // nullish canonical->alias fallback PER FIELD). The schema must NEVER reject an input the runtime accepts
  // (shadowed flat keys and shadowed aliases included), and must still reject what the runtime drops.
  const WEATHER_MATRIX = [
    // [label, actionFields, schemaValid]
    ['nested canonical pair', { weather: { temperature2mC: 8, relativeHumidity2mPct: 92 } }, true],
    ['flat canonical pair', { temperature2mC: 6, relativeHumidity2mPct: 55 }, true],
    ['flat legacy alias pair', { airTemperatureC: 7.5, relativeHumidityPct: 60 }, true],
    ['nested legacy alias pair', { weather: { airTemperatureC: 7.5, relativeHumidityPct: 60 } }, true],
    ['nested mixed canonical temp + alias rh', { weather: { temperature2mC: 8, relativeHumidityPct: 60 } }, true],
    ['nested mixed alias temp + canonical rh', { weather: { airTemperatureC: 8, relativeHumidity2mPct: 60 } }, true],
    ['flat mixed alias temp + canonical rh', { airTemperatureC: 7, relativeHumidity2mPct: 60 }, true],
    ['flat mixed canonical temp + alias rh', { temperature2mC: 7, relativeHumidityPct: 60 }, true],
    ['weather null falls back to valid flat pair', { weather: null, temperature2mC: 8, relativeHumidity2mPct: 70 }, true],
    ['weather null falls back to valid flat alias pair', { weather: null, airTemperatureC: 8, relativeHumidityPct: 70 }, true],
    ['valid nested shadows out-of-range flat rh', { weather: { temperature2mC: 8, relativeHumidity2mPct: 70 }, relativeHumidity2mPct: 101 }, true],
    ['valid nested shadows non-number flat temp', { weather: { temperature2mC: 8, relativeHumidity2mPct: 70 }, temperature2mC: 'hot' }, true],
    ['valid nested shadows garbage flat pair', { weather: { temperature2mC: 8, relativeHumidity2mPct: 70 }, temperature2mC: 'x', relativeHumidity2mPct: -5 }, true],
    ['canonical null falls back to alias value', { temperature2mC: null, airTemperatureC: 7, relativeHumidity2mPct: 60 }, true],
    // Bidirectional shadowing: a VALID canonical must never be invalidated by its shadowed alias,
    // in either direction and in both data sources (runtime: canonical non-null wins, alias never read).
    ['valid canonical shadows garbage flat alias', { temperature2mC: 8, relativeHumidity2mPct: 70, airTemperatureC: 'hot' }, true],
    ['valid canonical shadows out-of-range flat alias rh', { temperature2mC: 8, relativeHumidity2mPct: 70, relativeHumidityPct: 101 }, true],
    ['valid canonical shadows garbage nested alias', { weather: { temperature2mC: 8, relativeHumidity2mPct: 70, airTemperatureC: 'hot' } }, true],
    ['valid canonical shadows out-of-range nested alias rh', { weather: { temperature2mC: 8, relativeHumidity2mPct: 70, relativeHumidityPct: 101 } }, true],
    ['valid canonical shadows null alias', { temperature2mC: 8, relativeHumidity2mPct: 70, airTemperatureC: null }, true],
    // Reverse direction: canonical null/absent genuinely falls back, but alias must then be a valid number.
    ['canonical null + valid alias rh nested', { weather: { temperature2mC: 8, relativeHumidity2mPct: null, relativeHumidityPct: 55 } }, true],
    ['empty action rejected', {}, false],
    ['flat half pair temp only rejected', { temperature2mC: 5 }, false],
    ['flat half pair rh only rejected', { relativeHumidity2mPct: 50 }, false],
    ['nested half pair cannot be completed by flat keys', { weather: { temperature2mC: 8 }, temperature2mC: 20, relativeHumidity2mPct: 60 }, false],
    ['nested empty object rejected even with valid flat pair', { weather: {}, temperature2mC: 8, relativeHumidity2mPct: 70 }, false],
    ['nested canonical out-of-range rh rejected despite valid alias', { weather: { temperature2mC: 8, relativeHumidity2mPct: 101, relativeHumidityPct: 50 } }, false],
    ['flat canonical out-of-range rh rejected despite valid alias', { temperature2mC: 8, relativeHumidity2mPct: 101, relativeHumidityPct: 50 }, false],
    ['non-number nested canonical temp rejected despite valid alias', { weather: { temperature2mC: 'hot', airTemperatureC: 8, relativeHumidity2mPct: 70 } }, false],
    ['weather null with missing flat pair rejected', { weather: null }, false],
    // Canonical null without a valid alias is NOT a pair: null only enables fallback, it is not a value.
    ['flat canonical null without alias rejected', { temperature2mC: null, relativeHumidity2mPct: 70 }, false],
    ['nested canonical rh null without alias rejected', { weather: { temperature2mC: 8, relativeHumidity2mPct: null } }, false],
    ['both forms null rejected', { temperature2mC: null, airTemperatureC: null, relativeHumidity2mPct: 70 }, false],
    ['alias-only null rejected', { airTemperatureC: null, relativeHumidity2mPct: 70 }, false],
    ['nested both rh forms null rejected', { weather: { temperature2mC: 8, relativeHumidity2mPct: null, relativeHumidityPct: null } }, false],
    // Non-null non-object weather never falls back to flat fields: the whole action is invalid.
    ['weather false with valid flat pair rejected', { weather: false, temperature2mC: 8, relativeHumidity2mPct: 70 }, false],
    ['weather zero with valid flat pair rejected', { weather: 0, temperature2mC: 8, relativeHumidity2mPct: 70 }, false],
    ['weather string with valid flat pair rejected', { weather: 'bad', temperature2mC: 8, relativeHumidity2mPct: 70 }, false],
    ['weather array with valid flat pair rejected', { weather: [], temperature2mC: 8, relativeHumidity2mPct: 70 }, false],
  ];
  for (const [label, fields, expected] of WEATHER_MATRIX) {
    const action = { type: 'set_environment', op: 'set_outdoor_weather', ...fields };
    assert.equal(validateSubset(weatherSchema, action), expected, `weather schema mismatch on ${label}`);
  }

  const clearSpec = await act({ type: 'set_environment', op: 'describe', name: 'clear_outdoor_weather' }, 'disc-clear');
  assert.equal(clearSpec.ok, true, 'clear_outdoor_weather must be discoverable (previously 404)');
  assert.deepEqual(clearSpec.receipt.parameters.required, ['type', 'op'], 'clear_outdoor_weather takes no fields');

  const exposureSpec = await act({ type: 'set_environment', op: 'describe', name: 'set_exposure' }, 'disc-exposure');
  assert.equal(exposureSpec.ok, true, 'set_exposure must be discoverable (previously 404)');
  assert.deepEqual(exposureSpec.receipt.parameters.properties.environment.enum, ['indoor', 'outdoor_sheltered', 'outdoor_exposed']);
  assert.equal(exposureSpec.receipt.parameters.properties.rainSheltered.type, 'boolean');

  const lightSpec = await act({ type: 'set_environment', op: 'describe', name: 'set_light' }, 'disc-light');
  assert.equal(lightSpec.ok, true, 'set_light must be discoverable');
  assert.deepEqual(lightSpec.receipt.parameters.required, ['type', 'op', 'lux']);
  assert.deepEqual(lightSpec.receipt.parameters.properties.lux.type, ['number', 'null']);
  assert.equal(lightSpec.receipt.parameters.properties.lux.minimum, 0);
  assert.equal(lightSpec.receipt.example.arguments.op, 'set_light');

  // 2. wardrobe full list must disclose ALL consumable ops (management 9 + shower/skin 4 + role-facing reads 5).
  const EXPECTED_WARDROBE_OPS = [
    'seed_starter', 'add', 'wear', 'remove', 'hang', 'move', 'wash', 'dry_garment', 'configure_moisture',
    'start_shower', 'end_shower', 'wipe_skin', 'rinse_skin',
    'inspect', 'look', 'touch', 'smell', 'self_touch',
  ];
  const wardrobeListed = await act({ type: 'wardrobe', op: 'describe' }, 'disc-wardrobe-list');
  assert.equal(wardrobeListed.ok, true);
  assert.equal(wardrobeListed.statusCode, 200);
  const wardrobeNames = wardrobeListed.receipt.ops.map((o) => o.name);
  for (const name of EXPECTED_WARDROBE_OPS) {
    assert.ok(wardrobeNames.includes(name), `wardrobe disclosure missing op "${name}"`);
  }

  // All seven previously-404 wardrobe management ops answer 200 with consumption-accurate schemas.
  const specByOp = {};
  for (const name of ['seed_starter', 'add', 'hang', 'move', 'wash', 'dry_garment', 'configure_moisture']) {
    const desc = await act({ type: 'wardrobe', op: 'describe', name }, `disc-w-${name}`);
    assert.equal(desc.ok, true, `wardrobe op "${name}" must be discoverable (previously 404)`);
    assert.equal(desc.statusCode, 200);
    specByOp[name] = desc.receipt;
  }
  assert.deepEqual(specByOp.seed_starter.parameters.properties.pack.enum, ['starter', 'feminine', 'all']);
  assert.deepEqual(specByOp.add.parameters.required, ['type', 'op', 'instanceId', 'templateId']);
  assert.deepEqual(specByOp.hang.parameters.required, ['type', 'op', 'instanceId']);
  assert.deepEqual(specByOp.move.parameters.required, ['type', 'op', 'instanceId', 'location']);
  assert.deepEqual(specByOp.move.parameters.properties.location.enum, ['stored', 'laundry', 'drying']);
  assert.deepEqual(specByOp.wash.parameters.required, ['type', 'op', 'instanceId']);
  assert.deepEqual(specByOp.dry_garment.parameters.required, ['type', 'op', 'instanceId', 'evaporateG']);
  assert.equal(specByOp.configure_moisture.parameters.required.includes('config'), true);
  // configure_moisture disclosure must not mislead callers into wrapping bare numbers in design objects:
  // only the two drying/rain sub-objects carry status:"design"; the sweat pair must stay valid together; null clears.
  const cfgDesc = specByOp.configure_moisture.parameters.properties.config.description;
  assert.ok(/裸数值/.test(cfgDesc), 'config description must disclose bare-number form for proportion/rate fields');
  assert.ok(/仅 dryingRatesGPerMin 与 outdoorRainCatchGPerMmPerMin/.test(cfgDesc), 'design-status marking must be scoped to exactly the two sub-objects');
  assert.ok(!/均须/.test(cfgDesc), 'config description must not claim every field needs a design wrapper');
  assert.ok(/成对有效/.test(cfgDesc), 'config description must disclose the coveredBodyAreaFraction+zoneWeights pairing requirement');
  assert.ok(/null 清空/.test(cfgDesc), 'config description must disclose null clears the config');

  // dryingContext is consumable on remove/wash/move/hang/add whenever the target location is drying:
  // it MUST be disclosed on every one of them.
  const DRYING_CONTEXT_ENUM = ['indoor', 'outdoor_sheltered', 'outdoor_exposed'];
  for (const name of ['remove', 'wash', 'move', 'hang', 'add']) {
    const desc = specByOp[name]
      ?? (await act({ type: 'wardrobe', op: 'describe', name }, `disc-dc-${name}`)).receipt;
    const dc = desc.parameters.properties.dryingContext;
    assert.ok(dc, `wardrobe op "${name}" must disclose consumable dryingContext`);
    assert.deepEqual(dc.enum, DRYING_CONTEXT_ENUM, `wardrobe op "${name}" dryingContext enum mismatch`);
  }

  // remove spec now carries the honest default-target contract (washed_wet -> drying, sweaty/soiled -> laundry, else stored).
  const removeSpec = specByOp.remove ?? (await act({ type: 'wardrobe', op: 'describe', name: 'remove' }, 'disc-remove')).receipt;
  assert.deepEqual(removeSpec.parameters.properties.targetLocation.enum, ['stored', 'laundry', 'drying']);
  assert.ok(/washed_wet/.test(removeSpec.summary));

  // Role-facing reads: look/touch/smell/self_touch are disclosed as read-only with instanceId/zone contracts;
  // inspect exposes the opt-in includeCatalog expansion and no longer leaks management readouts in its summary.
  for (const name of ['inspect', 'look', 'touch', 'smell', 'self_touch']) {
    const desc = await act({ type: 'wardrobe', op: 'describe', name }, `disc-w-${name}`);
    assert.equal(desc.ok, true, `wardrobe op "${name}" must be discoverable`);
    assert.equal(desc.receipt.readOnly, true, `wardrobe op "${name}" must be read-only`);
  }
  const selfTouchSpec = await act({ type: 'wardrobe', op: 'describe', name: 'self_touch' }, 'disc-w-self_touch-detail');
  assert.deepEqual(selfTouchSpec.receipt.parameters.required, ['type', 'op', 'zone']);
  assert.deepEqual(selfTouchSpec.receipt.parameters.properties.zone.enum, [
    'chest', 'abdomen', 'upperBack', 'lowerBack', 'shouldersArms', 'hipsThighs', 'lowerLegs',
    'head', 'face', 'neck', 'hands', 'feet',
  ]);
  assert.equal(selfTouchSpec.receipt.example.arguments.op, 'self_touch');
  assert.equal(selfTouchSpec.receipt.summary.includes('全身'), true, 'self_touch summary must disclose whole-body proxy labeling');
  const inspectSpec = await act({ type: 'wardrobe', op: 'describe', name: 'inspect' }, 'disc-w-inspect-detail');
  assert.ok(inspectSpec.receipt.parameters.properties.includeCatalog, 'inspect must disclose opt-in includeCatalog');
  assert.equal(inspectSpec.receipt.summary.includes('zoneWaterG'), false, 'inspect summary must not point at objective ledger keys');
  for (const name of ['touch', 'smell']) {
    const spec = await act({ type: 'wardrobe', op: 'describe', name }, `disc-w-${name}-detail`);
    assert.deepEqual(spec.receipt.parameters.required, ['type', 'op', 'instanceId'], `${name} requires instanceId`);
    assert.ok(spec.receipt.parameters.properties.zone, `${name} must disclose optional zone`);
  }
  const lookSpec = await act({ type: 'wardrobe', op: 'describe', name: 'look' }, 'disc-w-look-detail');
  assert.deepEqual(lookSpec.receipt.parameters.required, ['type', 'op'], 'look works without instanceId (open wardrobe view)');

  // 3. Non-empty query returns the light summary shape for both domains.
  const envQuery = await act({ type: 'set_environment', op: 'describe', query: 'bed' }, 'disc-env-query');
  assert.equal(envQuery.ok, true);
  assert.ok(envQuery.receipt.ops.length > 0);
  for (const op of envQuery.receipt.ops) {
    assert.equal(Object.hasOwn(op, 'parameters'), false, 'filtered query must return light summaries only');
    assert.equal(Object.hasOwn(op, 'example'), false);
  }
  const wardrobeQuery = await act({ type: 'wardrobe', op: 'describe', query: 'shower' }, 'disc-wardrobe-query');
  assert.equal(wardrobeQuery.ok, true);
  assert.ok(wardrobeQuery.receipt.ops.some((o) => o.name === 'start_shower'));
  assert.equal(Object.hasOwn(wardrobeQuery.receipt.ops[0], 'parameters'), false);

  // 4. Unknown ops still answer 404 with availableOps covering the full list; wear_layer is an independent action type, not a wardrobe op.
  const envUnknown = await act({ type: 'set_environment', op: 'describe', name: 'definitely_not_an_op' }, 'disc-env-404');
  assert.equal(envUnknown.ok, false);
  assert.equal(envUnknown.statusCode, 404);
  for (const name of EXPECTED_ENV_OPS) {
    assert.ok(envUnknown.receipt.availableOps.includes(name), `availableOps must include ${name}`);
  }
  const wardrobeUnknown = await act({ type: 'wardrobe', op: 'describe', name: 'wear_layer' }, 'disc-wear-layer-404');
  assert.equal(wardrobeUnknown.ok, false);
  assert.equal(wardrobeUnknown.statusCode, 404);
  assert.equal(wardrobeUnknown.receipt.availableOps.includes('wear_layer'), false, 'wear_layer is an independent action type, not a wardrobe op');

  // 5. Every describe call above is read-only: nothing enqueued, nothing mutated.
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);
  assert.deepEqual(gateway.getState().parts.clothing.wardrobe, {});
  assert.equal(gateway.getState().parts.climate.outdoor, null);
  assert.equal(gateway.getState().parts.climate.indoor, null);
});

test('set_light via body_act queues lux, inspect exposes lightLux, and invalid lux leaves state unchanged', async (t) => {
  const { gateway, tools } = await startBody(t);
  const accepted = await tools.body_act.execute(
    { type: 'set_environment', op: 'set_light', lux: 450 },
    fakeExec({ callId: 'light-450' }),
  );
  assert.equal(accepted.ok, true);
  await gateway.tick();
  const inspected = await tools.body_act.execute(
    { type: 'set_environment', op: 'inspect' },
    fakeExec({ callId: 'inspect-light' }),
  );
  assert.equal(inspected.receipt.lightLux, 450);

  gateway.submitAction({ id: 'bad-light', type: 'set_environment', op: 'set_light', lux: -3 });
  await gateway.tick();
  const afterBad = await tools.body_act.execute(
    { type: 'set_environment', op: 'inspect' },
    fakeExec({ callId: 'inspect-light-bad' }),
  );
  assert.equal(afterBad.receipt.lightLux, 450);
});
