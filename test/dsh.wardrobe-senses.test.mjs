import test from 'node:test';
import assert from 'node:assert/strict';
import { createBodyTools } from '../tools.js';
import { checkpoint } from '../test-support/harness.mjs';
import { now, startFullBody } from '../test-support/wardrobe.mjs';
import { createNotificationPump } from '../notifications.js';
import { heartbeat as dress, initialState as emptyOutfit } from '../organs/body-inputs/clothing.ts';

async function outfit(t, bound = false) {
  const seed = bound ? { ...checkpoint({ wallTimeMs: now }), boundSessionId: 'wardrobe-observer' } : null;
  const { gateway, state: saved } = await startFullBody(t, { seed, requireBinding: bound });
  const tools = createBodyTools(gateway);
  const exec = { agent: { session: { id: 'wardrobe-observer' } } };
  const read = (op, options) => tools.body_act.execute({ type: 'wardrobe', op, ...options }, exec);
  const sense = (focus) => tools.body_state.execute({ focus }, exec);
  const step = async (...actions) => {
    for (const [op, input] of actions) {
      const result = await read(op, input);
      assert.equal(result.statusCode, 202, JSON.stringify(result));
    }
    await gateway.tick();
  };
  await step(['seed_starter', { pack: 'all' }]);
  return { read, sense, step, saved, gateway };
}

const privateFacts = /cleanliness|zoneWaterG|sweatG|rinseG|otherG|wetDurationMin|sweatResidue|sebum|moistureLedger|dryingRateStatus/;

test('wardrobe queries show only accessible sensory information, never enqueue, and disclose the catalog on demand', async (t) => {
  const { read, step, saved } = await outfit(t);
  const shirt = { instanceId: 'starter-cotton-tshirt' };
  await step(['wash', { ...shirt, rinseWaterG: 80 }]);
  const before = saved();
  const overview = await read('inspect');
  assert.equal(overview.statusCode, 200);
  assert.doesNotMatch(JSON.stringify(overview), privateFacts);
  assert.ok(overview.receipt.items.some(item => item.instanceId === shirt.instanceId));
  assert.equal(overview.receipt.catalog, undefined);
  const catalog = await read('inspect', { includeCatalog: true });
  assert.ok(catalog.receipt.catalog.some(entry => entry.templateId === 'maid_dress_design'));
  for (const op of ['look', 'touch', 'smell']) {
    const result = await read(op, shirt);
    assert.equal(result.statusCode, 200, JSON.stringify(result));
    const text = JSON.stringify(result.receipt);
    assert.doesNotMatch(text, privateFacts);
    if (op === 'touch') assert.match(text, /潮|湿/);
    if (op === 'smell') {
      assert.match(text, /味|气息/);
      assert.doesNotMatch(text, /潮闷味|汗味|酸味/);
      assert.equal(result.receipt.odorLevel, 'none');
      assert.deepEqual(result.receipt.notes, []);
    }
    if (op === 'touch') assert.doesNotMatch(text, /别处大致干爽/);
    const unknown = await read(op, { instanceId: 'missing' });
    assert.equal(unknown.ok, false);
  }
  assert.equal((await read('touch')).ok, false);
  assert.equal((await read('touch', { ...shirt, zone: 'feet' })).ok, false);
  assert.deepEqual(saved(), before);
});

test('a wardrobe sensation action is read-only even with a description', async (t) => {
  const { read, saved } = await outfit(t);
  const before = saved();
  const res = await read('look', { description: '打开衣柜' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(saved(), before);
});

test('self_touch is a zero-digit read-only body query that never enqueues or rewrites the archive', async (t) => {
  const { read, saved } = await outfit(t);
  const before = saved();
  const chest = await read('self_touch', { zone: 'chest', description: '摸一下胸口' });
  assert.equal(chest.statusCode, 200);
  assert.equal(chest.ok, true);
  assert.equal(chest.receipt.status, 'observed');
  assert.equal(chest.receipt.op, 'self_touch');
  assert.equal(chest.receipt.zone, 'chest');
  assert.equal(chest.receipt.zoneLabel, '胸口');
  assert.equal(/[\d０-９]/.test(JSON.stringify(chest.receipt)), false);
  assert.doesNotMatch(JSON.stringify(chest.receipt), privateFacts);
  const hands = await read('self_touch', { zone: 'hands' });
  assert.equal(hands.statusCode, 200);
  assert.equal(hands.receipt.surface, 'skin');
  assert.equal(hands.receipt.skinMoisture.level, 'unknown');
  assert.deepEqual(await read('self_touch', {}), {
    ok: false, statusCode: 400, receipt: { error: 'self_touch 需要有效 zone（允许：chest, abdomen, upperBack, lowerBack, shouldersArms, hipsThighs, lowerLegs, head, face, neck, hands, feet）' },
  });
  assert.equal((await read('self_touch', { zone: 'elbow' })).statusCode, 400);
  assert.deepEqual(saved(), before);
});

test('clothing focus changes with layers, remains brief and keeps routine fabric detail out of the default context', async (t) => {
  const { step, sense } = await outfit(t);
  const skirt = { instanceId: 'everyday-aline-skirt' };
  await step(['wear', skirt]);
  const describe = async () => {
    const result = await sense('clothing');
    assert.ok(result.feelings.length <= 2);
    for (const item of result.feelings) assert.ok(Array.from(item.feeling).length <= 40);
    assert.doesNotMatch(JSON.stringify(result), privateFacts);
    return result.feelings.map(item => item.feeling).join('');
  };
  const bare = await describe();
  const all = await sense('all');
  assert.ok(!all.summary.includes(bare));
  await step(['add', { location: 'worn', instanceId: 'inner', templateId: 'underwear_bottom_design' }]);
  assert.notEqual(await describe(), bare);
  await step(['remove', skirt], ['remove', { instanceId: 'inner' }], ['wear', { instanceId: 'starter-denim-jeans' }]);
  assert.notEqual(await describe(), bare);
});

test('a wet outer layer cannot make a dry inner shirt feel washed or reveal water provenance', async (t) => {
  const { step, sense } = await outfit(t);
  const coat = { instanceId: 'coat' };
  await step(['add', { ...coat, templateId: 'jacket_design' }], ['wash', { ...coat, rinseWaterG: 100 }],
    ['wear', { instanceId: 'starter-cotton-tshirt' }], ['wear', coat]);
  for (const config of [null, { garmentEvaporationRateGPerMin: 0 }, { exposure: {} }]) {
    await step(['configure_moisture', { config }]);
    for (const focus of ['clothing', 'all']) {
      const response = await sense(focus);
      assert.doesNotMatch(JSON.stringify(response), /清洗后|并非出汗|冲洗残留|汗湿与/);
    }
  }
});

test('even a full layered outfit keeps the default prompt brief and custom labels out of feelings', async (t) => {
  const { step, sense } = await outfit(t);
  const templates = [
    'underwear_top_design', 'underwear_bottom_design', 'bodystocking_footed_thin_design',
    'swimsuit_sport_onepiece_design', 'cotton_tshirt_raccuglia2018', 'maid_dress_design',
    'knit_cardigan_uncalibrated', 'jacket_design', 'apron_design', 'hairband_design',
    'short_socks_design', 'shoes_design',
  ];
  await step(...templates.map(templateId => ['add', {
    instanceId: templateId, templateId, location: 'worn', label: '衣物标签123'.repeat(25),
  }]));
  const all = await sense('all');
  assert.equal(all.wearing.length, templates.length);
  assert.ok(Array.from(all.summary.split('\n').find(line => line.startsWith('穿着：'))).length <= 40);
  const focused = await sense('clothing');
  assert.ok(focused.feelings.length > 0 && focused.feelings.length <= 2);
  assert.doesNotMatch(JSON.stringify(focused), /衣物标签|\d/);
});

test('noticeable contact changes produce a single passive cue, with cooldown and no periodic repeats', async (t) => {
  const { gateway, step, sense } = await outfit(t, true);
  const messages = [];
  const pump = createNotificationPump({
    gateway,
    agentFor: sid => sid === 'wardrobe-observer' && {
      async inject(message) { messages.push({ text: message.content[0].text, passive: true }); },
      async followup(message) { messages.push({ text: message.content[0].text, passive: false }); },
    },
  });
  const skirt = { instanceId: 'everyday-aline-skirt' };
  const jeans = { instanceId: 'starter-denim-jeans' };
  await step(['wear', skirt]);
  const restText = (await sense('clothing')).feelings[0].feeling;
  await pump.run();
  assert.ok(!messages.some(m => m.text === restText));
  assert.equal(gateway.submitAction({ id: 'move', type: 'exercise', intensity: 0.4, durationMin: 5, sessionId: 'wardrobe-observer' }).statusCode, 202);
  await step();
  const skirtText = (await sense('clothing')).feelings[0].feeling;
  assert.notEqual(skirtText, restText);
  await step(); // 衣物部位读取轮初活动。
  await pump.run();
  assert.deepEqual(messages.filter(m => m.text === skirtText), [{ text: skirtText, passive: true }]);
  assert.ok(Array.from(skirtText).length <= 40);
  await step(['remove', skirt], ['wear', jeans]);
  const jeansText = (await sense('clothing')).feelings[0].feeling;
  assert.notEqual(jeansText, skirtText);
  for (let i = 0; i < 60; i++) await step();
  await pump.run();
  const restJeans = (await sense('clothing')).feelings[0].feeling;
  const cues = () => messages.filter(m => [restText, skirtText, jeansText, restJeans].includes(m.text));
  assert.equal(cues().length, 1);
  await step(['remove', jeans], ['wear', skirt]);
  await step(['remove', skirt], ['wear', jeans]);
  await pump.run();
  assert.equal(cues().length, 2);
  assert.ok(cues().every(m => m.passive));
});

const jeansOn = { type: 'wardrobe', op: 'add', location: 'worn', instanceId: 'jeans', templateId: 'denim_jeans_uncalibrated' };

function cueRound(clothing, actions, options = {}) {
  let next = clothing;
  const sent = [];
  dress({
    actions, dt: 60, simulatedSeconds: 60, boundSessionId: 'observer',
    read: id => id === 'clothing' ? clothing : undefined,
    write: state => { next = state; }, notify: message => sent.push(message),
    ...options,
  });
  return { next, sent };
}

test('putting on a conspicuous garment in the first action differs from loading an existing outfit', () => {
  const { next, sent } = cueRound(emptyOutfit, [jeansOn]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mode, 'context');
  assert.match(sent[0].text, /接缝/);
  assert.deepEqual(cueRound({ ...next, wearCue: null }, []).sent, []);
});

test('silent changes during sleep, catch-up and unbound time survive reload without replay', () => {
  for (const opts of [{ boundSessionId: null }, { suppressNotifications: true }, { sleeping: true }]) {
    const actions = opts.sleeping ? [jeansOn, { type: 'sleep' }] : [jeansOn];
    const { next, sent } = cueRound(emptyOutfit, actions, opts);
    assert.deepEqual(sent, []);
    assert.ok(next.wearCue.activeKeys.length > 0);
    const loaded = JSON.parse(JSON.stringify(next));
    assert.deepEqual(cueRound(loaded, [{ type: 'wake_up' }], { simulatedSeconds: 3600 }).sent, []);
  }
});

test('when an outer garment suppresses the last perceivable odor, the result hides the odor type too', async t => {
  const { saved, step } = await outfit(t);
  const instanceId = 'starter-cotton-tshirt';
  await step(['wear', { instanceId }], ['add', { location: 'worn', templateId: 'jacket_design', instanceId: 'coat' }]);
  const seed = saved();
  const shirt = seed.snapshot.parts.clothing.wardrobe[instanceId];
  shirt.odorWetIntegralGMin = 20;
  shirt.odor = 1 - Math.exp(-shirt.odorWetIntegralGMin / 90);
  shirt.soil.sweatResidue = 0.5;
  const { gateway } = await startFullBody(t, { seed });
  const tools = createBodyTools(gateway);
  const smell = () => tools.body_act.execute({ type: 'wardrobe', op: 'smell', instanceId }, { agent: { session: { id: 'wardrobe-observer' } } });
  const masked = (await smell()).receipt;
  assert.equal(masked.odorLevel, 'none');
  assert.deepEqual(masked.notes, []);
  assert.equal(gateway.submitAction({ id: 'take-off', type: 'wardrobe', op: 'remove', instanceId: 'coat' }).statusCode, 202);
  await gateway.tick();
  assert.match(JSON.stringify((await smell()).receipt), /汗味/);
});

test('clothing focus selects distinct contact regions, independently of garment IDs', async t => {
  const { step, sense } = await outfit(t);
  await step(['wear', { instanceId: 'starter-denim-jeans' }],
    ['add', { location: 'worn', instanceId: 'my:neutral:top', templateId: 'underwear_top_design' }]);
  const focus = () => sense('clothing');
  assert.equal((await focus()).feelings.length, 2);
  await step(['remove', { instanceId: 'starter-denim-jeans' }], ['remove', { instanceId: 'my:neutral:top' }],
    ['add', { location: 'worn', instanceId: 'base', templateId: 'tights_uncalibrated' }],
    ['wear', { instanceId: 'everyday-aline-skirt' }]);
  const result = await focus();
  assert.equal(result.feelings.length, 1);
  assert.doesNotMatch(result.summary, /空荡/);
});
