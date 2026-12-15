import assert from 'node:assert/strict';
import test from 'node:test';
import { createGarmentInstance } from '../lib/wardrobe.js';
import { checkpoint } from '../test-support/harness.mjs';
import { now, startFullBody } from '../test-support/wardrobe.mjs';

const shirt = () => createGarmentInstance({
  instanceId: 'tee', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn',
});
const hoodie = (location = 'worn') => createGarmentInstance({
  instanceId: 'hoodie', templateId: 'hoodie_uncalibrated', location,
});

function seed(garments) {
  return {
    ...checkpoint({
      wallTimeMs: now,
      parts: {
        climate: { airTemperatureC: 16, relativeHumidityPct: 50 },
        physicalActivity: { intensity: 0.4, remainingExerciseMin: 6 },
        skin: { sweatVolumeMl: 4, sweatRequestMl: 4 },
        thermoregulation: {
          coreTemperatureC: 37, setpointC: 37,
          regionalThermal: { chest: { skinTemperatureC: 32 } },
        },
        clothing: {
          wardrobe: Object.fromEntries(garments.map((item) => [item.instanceId, item])),
          wornLayerIds: garments.some((item) => item.instanceId === 'tee') ? ['tshirt'] : [],
        },
      },
    }),
    parameters: {
      'thermoregulation.circadianAmplitudeC': 0,
      // 工程对照：用同一个既有参数把蒸发容量限制落在已付汗量以下，非人体标定。
      'thermoregulation.evaporationConductanceMlMinPerKpa': 1,
    },
  };
}

async function advance(body) {
  assert.deepEqual(await body.tick(), { ran: true, failed: false });
  return body.gateway.getState().parts;
}

function inputs({ heatBalance: b }) {
  return [
    b.airTemperatureC, b.relativeHumidityPct, b.activityIntensity, b.paidSweatMl,
    b.coreTemperatureStartC, b.effectiveSetpointC, b.metabolicHeatKcal,
    b.shiveringHeatKcal, b.windFactor,
  ];
}

function reading({ heatBalance: b, regionalThermal, coreTemperatureC }) {
  const round = (value) => Number(value.toFixed(6));
  return {
    dryR: round(b.garmentThermal.sumResistanceM2KW),
    effectiveR: round(b.garmentThermal.effectiveResistanceM2KW),
    evaporatedMl: round(b.evaporatedSweatMl),
    dryLossKcal: round(b.dryHeatLossKcal),
    evaporativeLossKcal: round(b.evaporativeHeatLossKcal),
    chestC: round(regionalThermal.chest.skinTemperatureC),
    chestColdMm: round(regionalThermal.chest.coldMm),
    coreEndC: round(coreTemperatureC),
    paidSweatMl: round(b.paidSweatMl),
  };
}

test('matched full Gateway: single hoodie, a shirt and hoodie, and the same wet hoodie separate dry heat loss from paid sweat evaporation', async (t) => {
  const wetHoodie = hoodie();
  wetHoodie.zoneWaterG.chest.otherG = 30;
  const cases = {
    bare: [],
    tee: [shirt()],
    hoodie: [hoodie()],
    layered: [shirt(), hoodie()],
    wetHoodie: [wetHoodie],
  };
  const results = {};
  for (const [name, garments] of Object.entries(cases)) {
    const after = await advance(await startFullBody(t, { seed: seed(garments) }));
    results[name] = after.thermoregulation;
  }
  const { bare, tee, hoodie: dry, layered, wetHoodie: wet } = results;
  for (const fixture of Object.values(results)) {
    assert.deepEqual(inputs(fixture), inputs(bare), 'hold the climate, activity and other thermal inputs constant');
  }
  assert.deepEqual(inputs(bare).slice(0, 5), [16, 50, 0.4, 4, 37]);

  const b = bare.heatBalance, t1 = tee.heatBalance, d = dry.heatBalance, l = layered.heatBalance, w = wet.heatBalance;
  assert.equal(b.garmentThermal.sumResistanceM2KW, 0);
  assert.ok(d.garmentThermal.sumResistanceM2KW > 0, 'a single wardrobe item with no legacy layer participates');
  assert.equal(l.garmentThermal.sumResistanceM2KW, t1.garmentThermal.sumResistanceM2KW + d.garmentThermal.sumResistanceM2KW);
  assert.ok(b.dryHeatLossKcal > t1.dryHeatLossKcal && t1.dryHeatLossKcal > d.dryHeatLossKcal
    && d.dryHeatLossKcal > l.dryHeatLossKcal);
  assert.equal(d.evaporativeHeatLossKcal, b.evaporativeHeatLossKcal, 'hoodie alone has no legacy evaporation multiplier');
  assert.equal(l.evaporativeHeatLossKcal, t1.evaporativeHeatLossKcal, 'stacking the hoodie adds resistance independently');
  assert.ok(t1.evaporatedSweatMl < b.evaporatedSweatMl && b.evaporatedSweatMl < b.paidSweatMl);

  assert.equal(w.garmentThermal.sumResistanceM2KW, d.garmentThermal.sumResistanceM2KW);
  assert.ok(w.garmentThermal.effectiveResistanceM2KW < d.garmentThermal.effectiveResistanceM2KW);
  assert.ok(w.dryHeatLossKcal > d.dryHeatLossKcal);
  assert.equal(w.evaporatedSweatMl, d.evaporatedSweatMl, 'the hoodie water is not counted as new sweat evaporation');
  assert.equal(w.evaporativeHeatLossKcal, d.evaporativeHeatLossKcal);
  assert.equal(wet.regionalThermal.chest.garmentWaterG, 30);
  assert.equal(wet.regionalThermal.chest.skinWaterG, dry.regionalThermal.chest.skinWaterG, 'the fixture wets only the hoodie');
  assert.ok(wet.regionalThermal.chest.coldMm > dry.regionalThermal.chest.coldMm);
  t.diagnostic(JSON.stringify(Object.fromEntries(Object.entries(results).map(([key, value]) => [key, reading(value)]))));
});

test('matched full Gateway: wardrobe wear and remove change the next round even without a legacy layer id', async (t) => {
  for (const location of ['stored', 'worn']) {
    const initial = seed([shirt(), hoodie(location)]);
    const control = await startFullBody(t, { seed: initial });
    const changed = await startFullBody(t, { seed: initial });
    const op = location === 'stored' ? 'wear' : 'remove';
    const queued = changed.gateway.submitAction({ id: op, type: 'wardrobe', op, instanceId: 'hoodie' });
    assert.equal(queued.statusCode, 202);
    assert.equal(changed.gateway.getState().parts.clothing.wardrobe.hoodie.location, location);

    const unchangedRound = await advance(control);
    const actionRound = await advance(changed);
    assert.equal(changed.gateway.getReceipt(op).status, 'applied');
    assert.notEqual(actionRound.clothing.wardrobe.hoodie.location, location);
    assert.equal(actionRound.clothing.wardrobe.tee.location, 'worn');
    assert.deepEqual(actionRound.clothing.wornLayerIds, ['tshirt']);
    assert.deepEqual(actionRound.thermoregulation, unchangedRound.thermoregulation,
      'the wardrobe commits now, but the thermal calculation read the round-start outfit');

    const baseline = (await advance(control)).thermoregulation;
    const next = (await advance(changed)).thermoregulation;
    assert.deepEqual(inputs(next), inputs(baseline));
    assert.equal(next.heatBalance.evaporativeHeatLossKcal, baseline.heatBalance.evaporativeHeatLossKcal);
    const difference = baseline.heatBalance.dryHeatLossKcal - next.heatBalance.dryHeatLossKcal;
    assert.ok(op === 'wear' ? difference > 0 : difference < 0);
    t.diagnostic(JSON.stringify({ op, actionRound: reading(actionRound.thermoregulation), baseline: reading(baseline), next: reading(next) }));
  }
});
