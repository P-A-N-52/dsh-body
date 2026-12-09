import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { apply } from '../index.js';
import { getFullBedAcExposureSpecs } from '../lib/bed-ac.js';
import { summarizeGarmentInstance } from '../lib/wardrobe.js';
import { buildBodyFeelingsSummary, createBodyTools, formatBodyFeelingsContext } from '../tools.js';
import { RACCUGLIA_DESIGN_SCENARIO_INPUTS, sweatConservationErrorG } from '../tools/verify-raccuglia-2018-clothing.mjs';
import { checkpoint, makeTempDir, until } from '../test-support/harness.mjs';

const baseNow = Date.parse('2026-12-09T21:00:00+08:00');
const fullManifest = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function fakeExec(overrides = {}) {
  return {
    agent: { session: { id: overrides.sessionId ?? 'session-shower' } },
    call: { id: overrides.callId ?? 'call-1' },
  };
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

async function startBody(t, { seed = null, nowFn = () => baseNow, catchUpMinutes = undefined, requireBinding = false } = {}) {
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
    ...(catchUpMinutes !== undefined ? { catchUpMinutes } : {}),
    now: nowFn,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  const tools = createBodyTools(gateway, { defaultNsfw: false });
  return { dir, statePath, gateway, tools };
}

function skinRinseConservationErrorG(clothingPart) {
  const skinRinse = Object.values(clothingPart.skinSurface?.zones ?? {}).reduce((s, z) => s + (z?.rinseG ?? 0), 0);
  const added = clothingPart.moistureLedger?.rinseAddedToSkinG ?? 0;
  const removed = clothingPart.moistureLedger?.rinseRemovedFromSkinG ?? 0;
  return Math.abs(added - (skinRinse + removed));
}

test('full synthetic Gateway shower flow: sweat -> remove sweaty clothes to laundry -> ongoing shower (qualitative & explicit rinseWaterG, no countdown/auto-stop) -> parallel drying -> restart & offline catch-up -> explicit end_shower -> wipe_skin -> wear clean clothes -> enter bed', async (t) => {
  let clockMs = baseNow;
  const { gateway, tools, statePath } = await startBody(t, { nowFn: () => clockMs });
  let callSeq = 0;
  const act = async (args) => {
    callSeq += 1;
    return tools.body_act.execute(args, fakeExec({ callId: `shower-act-${callSeq}` }));
  };
  const sense = async (args = {}) => {
    callSeq += 1;
    const res = await tools.body_state.execute(args, fakeExec({ callId: `shower-sense-${callSeq}` }));
    assertBodyStateValid(tools, res);
    return res;
  };
  const tickN = async (n) => {
    for (let i = 0; i < n; i += 1) {
      clockMs += 60_000;
      await gateway.tick();
    }
  };

  // 1. Setup: seed everyday wardrobe, hang one washed garment drying in background with explicit design rate,
  //    wear cotton T-shirt + sports shorts, exercise in warm indoor room to generate real sweat on skin & clothes.
  const dryingConfig = {
    ...RACCUGLIA_DESIGN_SCENARIO_INPUTS.moistureConfig,
    dryingRatesGPerMin: {
      status: 'design',
      indoor: 1.0,
      outdoor_sheltered: null,
      outdoor_exposed: null,
    },
  };
  for (const payload of [
    { type: 'wardrobe', op: 'seed_starter', pack: 'all' },
    { type: 'set_environment', op: 'set_indoor', airTemperatureC: 27.5, relativeHumidityPct: 50 },
    { type: 'wardrobe', op: 'wash', instanceId: 'starter-blend-long-sleeve', rinseWaterG: 30, targetLocation: 'drying', dryingContext: 'indoor' },
    { type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' },
    { type: 'wardrobe', op: 'wear', instanceId: 'starter-athletic-shorts' },
    { type: 'wardrobe', op: 'configure_moisture', config: dryingConfig },
    { type: 'exercise', intensity: 0.75, durationMin: 10 },
  ]) {
    const r = await act(payload);
    assert.equal(r.ok, true);
    assert.equal(r.statusCode, 202);
  }
  await tickN(10);

  let state = gateway.getState();
  const tshirtSweatBeforeRemoval = summarizeGarmentInstance(state.parts.clothing.wardrobe['starter-cotton-tshirt']).totalSweatG;
  const skinSweatBeforeShower = Object.values(state.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0);
  const hangingWaterBeforeShower = summarizeGarmentInstance(state.parts.clothing.wardrobe['starter-blend-long-sleeve']).totalRinseG;
  assert.ok(tshirtSweatBeforeRemoval > 0, 'cotton tee should carry sweat before removal');
  assert.ok(skinSweatBeforeShower > 0, 'skin should carry sweat before shower');
  assert.ok(hangingWaterBeforeShower > 0 && hangingWaterBeforeShower < 30, 'hanging garment should be actively drying');

  // 2. Remove ONE sweaty garment into laundry; leave shorts on -> start_shower MUST be rejected (no auto-undress!).
  assert.equal((await act({ type: 'wardrobe', op: 'remove', instanceId: 'starter-cotton-tshirt', targetLocation: 'laundry' })).statusCode, 202);
  await tickN(1);
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt'].location, 'laundry');
  const tshirtSweatInLaundry = summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['starter-cotton-tshirt']).totalSweatG;
  assert.ok(tshirtSweatInLaundry > 0);

  // Attempt start_shower while still wearing shorts -> ignored cleanly, shorts stay worn, sweat untouched.
  assert.equal((await act({ type: 'wardrobe', op: 'start_shower' })).statusCode, 202);
  await tickN(1);
  state = gateway.getState();
  assert.equal(state.parts.clothing.shower.active, false, 'must not start shower while clothed');
  assert.equal(state.parts.clothing.wardrobe['starter-athletic-shorts'].location, 'worn', 'must not auto-undress');
  assert.ok(Object.values(state.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0) > 0);

  // 3. Reject invalid shower inputs (including durationMin / countdown!) at body_act (400) AND direct Gateway (no state write).
  const invalidPayloads = [
    { type: 'wardrobe', op: 'start_shower', durationMin: 10 },
    { type: 'wardrobe', op: 'start_shower', duration: 5 },
    { type: 'wardrobe', op: 'start_shower', timerMin: 10 },
    { type: 'wardrobe', op: 'start_shower', rinseWaterG: -10 },
    { type: 'wardrobe', op: 'start_shower', zones: [] },
    { type: 'wardrobe', op: 'start_shower', zones: ['head'] },
    { type: 'wardrobe', op: 'end_shower', durationMin: 3 },
  ];
  for (const [idx, bad] of invalidPayloads.entries()) {
    const res = await act(bad);
    assert.equal(res.ok, false, `body_act must reject invalid shower payload #${idx}`);
    assert.equal(res.statusCode, 400);
  }

  // 4. Explicitly remove remaining shorts into laundry, then verify direct Gateway submitAction ignores invalid
  //    shower payloads without mutating shower state before starting a valid shower.
  assert.equal((await act({ type: 'wardrobe', op: 'remove', instanceId: 'starter-athletic-shorts', targetLocation: 'laundry' })).statusCode, 202);
  await tickN(1);
  assert.equal(gateway.getState().parts.clothing.wardrobe['starter-athletic-shorts'].location, 'laundry');

  const showerBeforeDirectInvalid = structuredClone(gateway.getState().parts.clothing.shower);
  for (const [idx, bad] of invalidPayloads.entries()) {
    gateway.submitAction({ id: `direct-bad-shower-${idx}`, sessionId: 'session-shower', ...bad });
  }
  await tickN(1);
  assert.deepEqual(gateway.getState().parts.clothing.shower, showerBeforeDirectInvalid);

  const bodyFluidBeforeShower = gateway.getState().parts.bodyFluid.waterVolumeMl;
  const hangingBeforeStart = summarizeGarmentInstance(gateway.getState().parts.clothing.wardrobe['starter-blend-long-sleeve']).totalRinseG;
  assert.equal((await act({ type: 'wardrobe', op: 'start_shower' })).statusCode, 202);
  await tickN(1);

  state = gateway.getState();
  assert.equal(state.parts.clothing.shower.active, true);
  assert.equal(state.parts.clothing.shower.elapsedMin, 0);
  assert.equal(state.parts.clothing.shower.skinWet, true);
  assert.equal(state.parts.clothing.shower.wetZones.length, 7);
  assert.equal(state.parts.clothing.shower.endReason, null);
  assert.equal(state.parts.clothing.moistureLedger.rinseAddedToSkinG, 0, 'must not fabricate residual water grams when rinseWaterG omitted');
  assert.equal(Object.values(state.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0), 0, 'skin sweat must be cleared on shower start');
  assert.equal(Object.values(state.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.rinseG, 0), 0);
  assert.ok(sweatConservationErrorG(state.parts.clothing).absErrorG < 1e-9);
  assert.ok(state.parts.bodyFluid.waterVolumeMl <= bodyFluidBeforeShower, 'external shower water must never be added into bodyFluid');

  // Verify live feelings (both body_state AND formatBodyFeelingsContext used by host systemPrompt.context).
  const activeStateSense = await sense();
  assert.ok(activeStateSense.summary.includes('洗澡：正在洗澡'));
  assert.ok(activeStateSense.summary.includes('水流持续淋在身上，皮肤湿润着'));
  const activePromptCtx = formatBodyFeelingsContext(state);
  assert.ok(activePromptCtx.includes('洗澡：正在洗澡'));
  assert.equal(/[\d０-９]/.test(activePromptCtx), false);

  // 5. Read-only queries (body_state, focus:shower, describe, inspect) must NEVER mutate shower state or enqueue actions.
  const showerSnapshotBeforeQuery = structuredClone(gateway.getState().parts.clothing.shower);
  const showerFocusRes = await sense({ focus: 'shower' });
  assert.ok(showerFocusRes.summary.includes('正在洗澡'));
  const descList = await act({ type: 'wardrobe', op: 'describe' });
  assert.equal(descList.ok, true);
  assert.ok(descList.receipt.ops.some((o) => o.name === 'start_shower'));
  assert.ok(descList.receipt.ops.some((o) => o.name === 'end_shower'));
  assert.ok(descList.receipt.ops.some((o) => o.name === 'wipe_skin'));
  const descStart = await act({ type: 'wardrobe', op: 'describe', name: 'start_shower' });
  assert.equal(descStart.ok, true);
  assert.equal(Object.hasOwn(descStart.receipt.parameters.properties, 'durationMin'), false);
  const inspected = await act({ type: 'wardrobe', op: 'inspect' });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.receipt.shower.active, true);
  assert.equal(inspected.receipt.skinSurface.qualitativeWet, true);
  assert.deepEqual(gateway.getState().parts.clothing.shower, showerSnapshotBeforeQuery);
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).pendingActionIds, []);

  // 6. Multi-tick ongoing shower WITHOUT any continue command and WITHOUT auto-stop (even across 15 ticks!),
  //    while hanging laundry keeps drying in parallel in the background!
  await tickN(15);
  state = gateway.getState();
  assert.equal(state.parts.clothing.shower.active, true, 'shower must NOT auto-stop after arbitrary minutes');
  assert.equal(state.parts.clothing.shower.elapsedMin, 15);
  assert.equal(state.parts.clothing.moistureLedger.rinseAddedToSkinG, 0, 'no repeated water addition across ticks');
  assert.equal(Object.values(state.parts.clothing.skinSurface.zones).reduce((s, z) => s + z.sweatG, 0), 0, 'residual sweat during shower is rinsed away');
  assert.ok(sweatConservationErrorG(state.parts.clothing).absErrorG < 1e-9);
  const hangingAfterTicks = summarizeGarmentInstance(state.parts.clothing.wardrobe['starter-blend-long-sleeve']).totalRinseG;
  assert.ok(hangingAfterTicks < hangingBeforeStart, 'hanging laundry must keep drying in background during shower');

  // 7. Gateway restart WITH 0 catch-up AND restart WITH 4-minute offline catch-up:
  //    shower stays active, elapsedMin advances accurately without double-deduction, no re-rinsing!
  const savedMidShower = JSON.parse(readFileSync(statePath, 'utf8'));
  await gateway.stop();

  const restartedZero = await startBody(t, {
    seed: savedMidShower,
    nowFn: () => clockMs,
    catchUpMinutes: 10,
  });
  assert.equal(restartedZero.gateway.getState().parts.clothing.shower.active, true);
  assert.equal(restartedZero.gateway.getState().parts.clothing.shower.elapsedMin, 15);
  await restartedZero.gateway.stop();

  // Advance wall clock by 4 minutes for deterministic offline catch-up.
  clockMs += 4 * 60_000;
  const restartedCatchUp = await startBody(t, {
    seed: savedMidShower,
    nowFn: () => clockMs,
    catchUpMinutes: 10,
  });
  const afterCatchUp = restartedCatchUp.gateway.getState();
  assert.equal(afterCatchUp.parts.clothing.shower.active, true, 'offline catch-up must NOT auto-stop ongoing shower');
  assert.equal(afterCatchUp.parts.clothing.shower.elapsedMin, 19, '4 offline catch-up ticks should advance elapsedMin from 15 to 19 without double counting');
  assert.equal(afterCatchUp.parts.clothing.moistureLedger.rinseAddedToSkinG, 0);
  assert.ok(sweatConservationErrorG(afterCatchUp.parts.clothing).absErrorG < 1e-9);
  assert.ok(formatBodyFeelingsContext(afterCatchUp).includes('洗澡：正在洗澡'));

  // 8. Explicit end_shower on restarted Gateway -> single settlement, keeps skinWet: true, no auto-wipe, no auto-dress.
  const endRes = await restartedCatchUp.tools.body_act.execute(
    { type: 'wardrobe', op: 'end_shower' },
    fakeExec({ callId: 'end-shower-1' }),
  );
  assert.equal(endRes.ok, true);
  assert.equal(endRes.statusCode, 202);
  clockMs += 60_000;
  await restartedCatchUp.gateway.tick();

  const endedState = restartedCatchUp.gateway.getState();
  assert.equal(endedState.parts.clothing.shower.active, false);
  assert.equal(endedState.parts.clothing.shower.elapsedMin, 20);
  assert.equal(endedState.parts.clothing.shower.endReason, 'manual_stop');
  assert.equal(endedState.parts.clothing.shower.endedAtSimSec, endedState.simulatedSeconds);
  assert.equal(endedState.parts.clothing.shower.skinWet, true);

  // Duplicate end_shower is a strict no-op (single settlement).
  const endedSnapshot = structuredClone(endedState.parts.clothing.shower);
  await restartedCatchUp.tools.body_act.execute(
    { type: 'wardrobe', op: 'end_shower' },
    fakeExec({ callId: 'end-shower-dup' }),
  );
  clockMs += 60_000;
  await restartedCatchUp.gateway.tick();
  assert.deepEqual(restartedCatchUp.gateway.getState().parts.clothing.shower, endedSnapshot);

  // After end_shower and before wipe_skin: no longer "正在洗澡", still shows wet skin.
  const wetAfterEnd = await restartedCatchUp.tools.body_state.execute({}, fakeExec({ callId: 'sense-wet-after-end' }));
  assertBodyStateValid(restartedCatchUp.tools, wetAfterEnd);
  assert.equal(wetAfterEnd.summary.includes('洗澡：正在洗澡'), false);
  assert.ok(wetAfterEnd.summary.includes('皮肤还湿着'));

  // 9. Existing wipe_skin clears qualitative wetness, then wear clean nightgown and enter bed.
  await restartedCatchUp.tools.body_act.execute({ type: 'wardrobe', op: 'wipe_skin' }, fakeExec({ callId: 'wipe-skin-1' }));
  clockMs += 60_000;
  await restartedCatchUp.gateway.tick();
  const wipedState = restartedCatchUp.gateway.getState();
  assert.equal(wipedState.parts.clothing.shower.skinWet, false);
  assert.deepEqual(wipedState.parts.clothing.shower.wetZones, []);
  const dryAfterWipe = await restartedCatchUp.tools.body_state.execute({}, fakeExec({ callId: 'sense-dry' }));
  assertBodyStateValid(restartedCatchUp.tools, dryAfterWipe);
  assert.equal(dryAfterWipe.summary.includes('皮肤还湿着'), false);
  assert.equal(dryAfterWipe.summary.includes('清水湿意'), false);

  await restartedCatchUp.tools.body_act.execute(
    { type: 'wardrobe', op: 'wear', instanceId: 'everyday-nightgown' },
    fakeExec({ callId: 'wear-nightgown' }),
  );
  await restartedCatchUp.tools.body_act.execute(
    { type: 'set_environment', op: 'enter_bed', duvetType: 'thin_duvet', coverage: 'full' },
    fakeExec({ callId: 'enter-bed-after-shower' }),
  );
  clockMs += 60_000;
  await restartedCatchUp.gateway.tick();

  const finalState = restartedCatchUp.gateway.getState();
  assert.equal(finalState.parts.climate.bed.inBed, true);
  assert.equal(finalState.parts.climate.bed.coverage, 'full');
  assert.equal(finalState.parts.clothing.wardrobe['everyday-nightgown'].location, 'worn');
  // Removed sweaty garments in laundry MUST remain sweaty and untouched!
  assert.equal(finalState.parts.clothing.wardrobe['starter-cotton-tshirt'].location, 'laundry');
  assert.equal(finalState.parts.clothing.wardrobe['starter-cotton-tshirt'].cleanliness, 'sweaty');
  assert.ok(Math.abs(summarizeGarmentInstance(finalState.parts.clothing.wardrobe['starter-cotton-tshirt']).totalSweatG - tshirtSweatInLaundry) < 1e-9);
  assert.ok(sweatConservationErrorG(finalState.parts.clothing).absErrorG < 1e-9);
  assert.ok(skinRinseConservationErrorG(finalState.parts.clothing) < 1e-9);

  const finalSense = await restartedCatchUp.tools.body_state.execute({}, fakeExec({ callId: 'sense-final' }));
  assertBodyStateValid(restartedCatchUp.tools, finalSense);
  assert.deepEqual(finalSense.wearing, ['睡裙']);
  assert.ok(finalSense.summary.includes('在床：盖着薄被'));
});

test('explicit caller-provided rinseWaterG on start_shower is added ONCE (never repeated per tick) and conserved through wipe_skin', async (t) => {
  const { gateway, tools } = await startBody(t);
  let seq = 0;
  const act = (args) => tools.body_act.execute(args, fakeExec({ callId: `explicit-rinse-${++seq}` }));

  assert.equal((await act({ type: 'wardrobe', op: 'start_shower', rinseWaterG: 35 })).statusCode, 202);
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.moistureLedger.rinseAddedToSkinG, 35);
  assert.ok(skinRinseConservationErrorG(gateway.getState().parts.clothing) < 1e-9);

  // Run 5 more ticks while showering -> rinseWaterG MUST NOT be added repeatedly!
  for (let i = 0; i < 5; i += 1) await gateway.tick();
  const mid = gateway.getState().parts.clothing;
  assert.equal(mid.shower.active, true);
  assert.equal(mid.shower.elapsedMin, 5);
  assert.equal(mid.moistureLedger.rinseAddedToSkinG, 35);
  assert.ok(Math.abs(Object.values(mid.skinSurface.zones).reduce((s, z) => s + z.rinseG, 0) - 35) < 1e-9);

  // Calling start_shower again while already active must NOT re-add water or reset elapsedMin!
  await act({ type: 'wardrobe', op: 'start_shower', rinseWaterG: 50 });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.moistureLedger.rinseAddedToSkinG, 35);
  assert.equal(gateway.getState().parts.clothing.shower.elapsedMin, 6);

  // wipe_skin while still showering is ignored (cannot be dry under running shower).
  await act({ type: 'wardrobe', op: 'wipe_skin' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.shower.active, true);
  assert.equal(gateway.getState().parts.clothing.shower.skinWet, true);
  assert.equal(gateway.getState().parts.clothing.moistureLedger.rinseRemovedFromSkinG, 0);

  // End shower then wipe_skin -> full conservation!
  await act({ type: 'wardrobe', op: 'end_shower' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.shower.active, false);
  assert.equal(gateway.getState().parts.clothing.moistureLedger.rinseAddedToSkinG, 35);

  await act({ type: 'wardrobe', op: 'wipe_skin' });
  await gateway.tick();
  const wiped = gateway.getState().parts.clothing;
  assert.equal(wiped.shower.skinWet, false);
  assert.equal(wiped.moistureLedger.rinseRemovedFromSkinG, 35);
  assert.equal(Object.values(wiped.skinSurface.zones).reduce((s, z) => s + z.rinseG, 0), 0);
  assert.ok(skinRinseConservationErrorG(wiped) < 1e-9);
});

test('preconditions (indoor, out of bed, awake, unclothed) and single-settlement interruptions preserve already-happened rinse & wetness', async (t) => {
  const { gateway, tools } = await startBody(t);
  let seq = 0;
  const act = (args) => tools.body_act.execute(args, fakeExec({ callId: `cond-${++seq}` }));

  // 1. Outdoor blocks start_shower.
  await act({ type: 'set_environment', op: 'set_exposure', environment: 'outdoor_exposed' });
  await gateway.tick();
  await act({ type: 'wardrobe', op: 'start_shower' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.shower.active, false);

  // Return indoor, enter bed -> in-bed blocks start_shower.
  await act({ type: 'set_environment', op: 'set_exposure', environment: 'indoor' });
  await act({ type: 'set_environment', op: 'enter_bed' });
  await gateway.tick();
  await act({ type: 'wardrobe', op: 'start_shower' });
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.shower.active, false);

  // Leave bed, seed wardrobe -> test interruptions: sleep, enter_bed, outdoor, exercise, wear.
  await act({ type: 'set_environment', op: 'leave_bed' });
  await act({ type: 'wardrobe', op: 'seed_starter', pack: 'starter' });
  await gateway.tick();

  const cases = [
    { interrupt: { type: 'sleep' }, expectedReason: 'interrupted_sleep', cleanup: { type: 'wake_up' } },
    { interrupt: { type: 'set_environment', op: 'enter_bed' }, expectedReason: 'interrupted_bed', cleanup: { type: 'set_environment', op: 'leave_bed' } },
    { interrupt: { type: 'set_environment', op: 'set_exposure', environment: 'outdoor_sheltered' }, expectedReason: 'interrupted_outdoor', cleanup: { type: 'set_environment', op: 'set_exposure', environment: 'indoor' } },
    { interrupt: { type: 'exercise', intensity: 0.5, durationMin: 2 }, expectedReason: 'interrupted_exercise', cleanup: { type: 'stop_exercise' } },
    { interrupt: { type: 'wardrobe', op: 'wear', instanceId: 'starter-cotton-tshirt' }, expectedReason: 'interrupted_wear', cleanup: { type: 'wardrobe', op: 'remove', instanceId: 'starter-cotton-tshirt', targetLocation: 'stored' } },
  ];

  for (const c of cases) {
    await act({ type: 'wardrobe', op: 'start_shower' });
    await gateway.tick();
    assert.equal(gateway.getState().parts.clothing.shower.active, true, `should start before ${c.expectedReason}`);
    await gateway.tick();
    assert.equal(gateway.getState().parts.clothing.shower.elapsedMin, 1);

    await act(c.interrupt);
    await gateway.tick();
    const after = gateway.getState().parts.clothing.shower;
    assert.equal(after.active, false, `should interrupt on ${c.expectedReason}`);
    assert.equal(after.endReason, c.expectedReason);
    assert.equal(after.skinWet, true, `wetness must persist after ${c.expectedReason}`);

    // Duplicate end_shower must not re-settle or overwrite endReason.
    const endedAt = after.endedAtSimSec;
    await act({ type: 'wardrobe', op: 'end_shower' });
    await gateway.tick();
    assert.equal(gateway.getState().parts.clothing.shower.endReason, c.expectedReason);
    assert.equal(gateway.getState().parts.clothing.shower.endedAtSimSec, endedAt);

    await act({ type: 'wardrobe', op: 'wipe_skin' });
    await act(c.cleanup);
    await gateway.tick();
  }
});

test('real DSH plugin host input chain: apply() + systemPrompt.context(dsh-body:feelings) keeps ongoing shower live across startup catch-up without wakeups or mutating read-only queries', async (t) => {
  const dir = makeTempDir();
  const home = join(dir, 'profile');
  const statePath = join(dir, 'state', 'body-state.json');
  mkdirSync(dirname(statePath), { recursive: true });
  // Seed an active shower save 2 minutes in the past so real apply() executes 2 startup catch-up ticks
  // and serves the refreshed state straight through systemPrompt.context('dsh-body:feelings').
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({
      wallTimeMs: Date.now() - 2 * 60_000,
      simulatedSeconds: 600,
      parts: {
        clothing: {
          wornLayerIds: [],
          wardrobe: {},
          skinSurface: { zones: {}, odor: null },
          shower: {
            active: true,
            startedAtSimSec: 480,
            endedAtSimSec: null,
            elapsedMin: 2,
            endReason: null,
            skinWet: true,
            wetZones: ['chest', 'abdomen', 'upperBack', 'lowerBack', 'shouldersArms', 'hipsThighs', 'lowerLegs'],
          },
        },
      },
    }),
    boundSessionId: 'session-live-shower',
  }));

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});

  const delivered = [];
  const agents = new Map([
    ['session-live-shower', {
      async inject(message) {
        delivered.push({ method: 'inject', message });
      },
      async followup(message) {
        delivered.push({ method: 'followup', message });
      },
    }],
  ]);

  const registeredTools = new Map();
  const contexts = new Map();
  const sections = new Map();
  const disposers = [];
  const ctx = {
    get(service) {
      if (service === 'profileContext') return { home };
      if (service === 'agents') return agents;
      if (service === 'systemPrompt') {
        return {
          section(entry) {
            sections.set(entry.name, entry);
            return () => sections.delete(entry.name);
          },
          context(entry) {
            contexts.set(entry.name, entry);
            return () => contexts.delete(entry.name);
          },
        };
      }
      throw new Error(`Unknown service: ${service}`);
    },
    effect(cb) {
      const d = cb();
      disposers.push(d);
      return d;
    },
    tools: {
      register(def) {
        registeredTools.set(def.name, def);
        return () => registeredTools.delete(def.name);
      },
    },
  };

  t.after(async () => {
    for (const d of [...disposers].reverse()) await d?.();
    rmSync(dir, { recursive: true, force: true });
  });

  await apply(ctx, { manifestPath: fullManifest, statePath, port: 0 });

  const feelingsProvider = contexts.get('dsh-body:feelings')?.text;
  assert.equal(typeof feelingsProvider, 'function');
  const livePrompt = feelingsProvider({ agent: { session: { id: 'session-live-shower' } } });
  assert.match(livePrompt, /^\[身体背景感受\]/);
  assert.ok(livePrompt.includes('洗澡：正在洗澡'), 'host systemPrompt.context must auto-inject ongoing shower feeling');
  assert.ok(livePrompt.includes('水流持续淋在身上，皮肤湿润着'));
  assert.equal(/[\d０-９]/.test(livePrompt), false);

  // Verify catch-up advanced elapsedMin from 2 to >= 4 and kept shower active without auto-stop!
  const inspectRes = await registeredTools.get('body_act').execute(
    { type: 'wardrobe', op: 'inspect' },
    { agent: { session: { id: 'session-live-shower' } }, call: { id: 'host-inspect-1' } },
  );
  assert.equal(inspectRes.ok, true);
  assert.equal(inspectRes.receipt.shower.active, true);
  assert.ok(inspectRes.receipt.shower.elapsedMin >= 4, `expected elapsedMin >= 4 after 2m catch-up, got ${inspectRes.receipt.shower.elapsedMin}`);
  // Read-only inspect and systemPrompt.context did NOT enqueue actions or trigger followup wakeups!
  assert.equal(delivered.filter((d) => d.method === 'followup').length, 0);
});

test('notification pump + formatBodyFeelingsContext end-to-end across multiple shower ticks: 1 passive context inject on start, 0 per-tick wakeups/spam, continuous feelings refresh including existing physiology', async (t) => {
  const { createNotificationPump } = await import('../notifications.js');
  const { gateway, tools } = await startBody(t, {
    seed: {
      ...checkpoint({ wallTimeMs: baseNow }),
      boundSessionId: 'session-pump-shower',
    },
    requireBinding: true,
  });

  const delivered = [];
  const pump = createNotificationPump({
    gateway,
    agentFor: (sid) => (sid === 'session-pump-shower' ? {
      async inject(message) { delivered.push({ method: 'inject', message }); },
      async followup(message) { delivered.push({ method: 'followup', message }); },
    } : undefined),
    logger: { error() {} },
  });

  let seq = 0;
  const act = (args) => tools.body_act.execute(args, fakeExec({ sessionId: 'session-pump-shower', callId: `pump-${++seq}` }));

  // Drink water first so bladder fills during the subsequent shower ticks, proving existing physiological
  // sensations refresh continuously alongside ongoing shower status!
  assert.equal((await act({ type: 'drink', volumeMl: 900, durationMin: 1 })).statusCode, 202);
  for (let i = 0; i < 45; i += 1) await gateway.tick();
  await pump.run();
  const initialBladderMl = gateway.getState().parts.bladder.volumeMl;

  // Start shower -> exactly 1 passive `mode: 'context'` (`agent.inject`), 0 `followup`!
  assert.equal((await act({ type: 'wardrobe', op: 'start_shower' })).statusCode, 202);
  await gateway.tick();
  await pump.run();

  const showerNotifs = delivered.filter((d) => d.message.content[0].text.includes('正在洗澡'));
  assert.equal(showerNotifs.length, 1);
  assert.equal(showerNotifs[0].method, 'inject', 'must use passive context inject, never wake followup');

  // Advance 10 ticks while showering:
  // 1) ZERO additional shower notifications (no per-tick spam or wakeup!)
  // 2) Live formatBodyFeelingsContext continuously reflects ongoing shower + refreshed existing organ state!
  const showerCountAfterStart = delivered.filter((d) => d.message.content[0].text.includes('正在洗澡')).length;
  for (let i = 0; i < 10; i += 1) {
    await gateway.tick();
    await pump.run();
    const liveContext = formatBodyFeelingsContext(gateway.getState());
    assert.ok(liveContext.includes('洗澡：正在洗澡'));
    assert.ok(liveContext.includes('水流持续淋在身上，皮肤湿润着'));
    assert.equal(/[\d０-９]/.test(liveContext), false);
  }
  assert.equal(
    delivered.filter((d) => d.message.content[0].text.includes('正在洗澡')).length,
    showerCountAfterStart,
    'ongoing shower ticks must NOT spam shower notifications',
  );
  assert.ok(
    gateway.getState().parts.bladder.volumeMl > initialBladderMl,
    'existing physiological organs must keep advancing during ongoing shower',
  );

  // Explicit end_shower -> feelings immediately switch from "正在洗澡" to "皮肤还湿着".
  await act({ type: 'wardrobe', op: 'end_shower' });
  await gateway.tick();
  await pump.run();
  const afterEndContext = formatBodyFeelingsContext(gateway.getState());
  assert.equal(afterEndContext.includes('洗澡：正在洗澡'), false);
  assert.ok(afterEndContext.includes('皮肤还湿着'));

  // wipe_skin -> wet skin hint clears.
  await act({ type: 'wardrobe', op: 'wipe_skin' });
  await gateway.tick();
  const afterWipeContext = formatBodyFeelingsContext(gateway.getState());
  assert.equal(afterWipeContext.includes('皮肤还湿着'), false);
  assert.equal(afterWipeContext.includes('清水湿意'), false);
});

test('progressive disclosure compactness, confirmed moisture wording bug fixes (pure otherG & simultaneous sweat+rinse), legacy rinse_skin/wipe_skin, and old save compatibility', async (t) => {
  const { gateway, tools } = await startBody(t);

  // 1. Default body_act.description remains compact and does NOT expose shower sub-op names upfront.
  const desc = tools.body_act.description;
  assert.ok(desc.length < JSON.stringify(getFullBedAcExposureSpecs()).length * 0.5);
  for (const opName of ['start_shower', 'end_shower', 'wipe_skin', 'rinse_skin']) {
    assert.equal(desc.includes(opName), false, `default body_act description must not expose "${opName}"`);
  }

  // 2. Confirmed Bug #1 fix: worn garment with pure otherG (e.g. rain) must NOT report as sweat!
  const snapOtherOnly = {
    parts: {
      clothing: {
        wornLayerIds: [],
        wardrobe: {
          'starter-cotton-tshirt': {
            instanceId: 'starter-cotton-tshirt',
            templateId: 'cotton_tshirt_short_sleeve',
            label: '纯棉短袖T恤',
            location: 'worn',
            cleanliness: 'worn_clean',
            zoneWaterG: {
              chest: { sweatG: 0, rinseG: 0, otherG: 12 },
            },
          },
        },
        skinSurface: { zones: {}, odor: null },
      },
    },
  };
  const otherSummary = buildBodyFeelingsSummary(snapOtherOnly);
  assert.equal(otherSummary.summary.includes('汗水'), false, 'pure otherG must not be reported as sweat');
  assert.equal(otherSummary.summary.includes('汗湿'), false, 'pure otherG must not be reported as sweat');
  assert.ok(otherSummary.summary.includes('外部水气'));

  // 3. Confirmed Bug #2 fix: skin with BOTH sweatG >= 1 and rinseG >= 1 must NOT suppress rinse wetness!
  const snapBothSkin = {
    parts: {
      skin: { sweatVolumeMl: 1.5 },
      clothing: {
        wornLayerIds: [],
        wardrobe: {},
        skinSurface: {
          zones: {
            chest: { sweatG: 8, rinseG: 10, otherG: 0 },
          },
          odor: null,
        },
      },
    },
  };
  const bothSummary = buildBodyFeelingsSummary(snapBothSkin);
  assert.ok(bothSummary.summary.includes('清水'), 'rinse wetness must not be suppressed when sweatG >= 1');
  assert.ok(bothSummary.summary.includes('汗湿'), 'sweat hint should also remain present');

  // 4. Legacy rinse_skin + wipe_skin works identically without entering shower mode.
  await tools.body_act.execute({ type: 'wardrobe', op: 'rinse_skin', rinseWaterG: 28 }, fakeExec({ callId: 'legacy-rinse' }));
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.shower.active, false);
  assert.equal(gateway.getState().parts.clothing.moistureLedger.rinseAddedToSkinG, 28);
  const afterLegacyRinse = await tools.body_state.execute({}, fakeExec({ callId: 'legacy-sense-1' }));
  assertBodyStateValid(tools, afterLegacyRinse);
  assert.ok(afterLegacyRinse.summary.includes('冲洗后的清水湿意'));
  assert.equal(afterLegacyRinse.summary.includes('洗澡：正在洗澡'), false);

  await tools.body_act.execute({ type: 'wardrobe', op: 'wipe_skin' }, fakeExec({ callId: 'legacy-wipe' }));
  await gateway.tick();
  assert.equal(gateway.getState().parts.clothing.moistureLedger.rinseRemovedFromSkinG, 28);
  assert.ok(skinRinseConservationErrorG(gateway.getState().parts.clothing) < 1e-9);

  // 5. Old save lacking `clothing.shower` loads cleanly with idle defaults and zero output changes.
  const oldSave = checkpoint({
    wallTimeMs: baseNow,
    simulatedSeconds: 600,
    parts: {
      clothing: {
        wornLayerIds: ['tshirt'],
        wardrobe: {},
        skinSurface: { zones: {}, odor: null },
      },
    },
  });
  const legacyBoot = await startBody(t, { seed: oldSave });
  assert.deepEqual(legacyBoot.gateway.getState().parts.clothing.shower, {
    active: false,
    startedAtSimSec: null,
    endedAtSimSec: null,
    elapsedMin: 0,
    endReason: null,
    skinWet: false,
    wetZones: [],
  });
  const legacySense = await legacyBoot.tools.body_state.execute({}, fakeExec({ callId: 'old-save-sense' }));
  assertBodyStateValid(legacyBoot.tools, legacySense);
  assert.equal(legacySense.summary.includes('洗澡'), false);
  assert.equal(legacySense.summary.includes('湿着'), false);
  assert.deepEqual(legacySense.wearing, ['短袖内层']);
});
