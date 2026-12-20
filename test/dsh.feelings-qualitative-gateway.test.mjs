import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { checkpoint, launch } from '../test-support/harness.mjs';
import { createBodyTools, formatBodyFeelingsContext } from '../tools.js';

const rootManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const roundMs = 60_000;
const DEFAULT_PROFILE = { weightKg: 75, bodyFatPercent: 20, timezoneOffsetMin: 0 };

const SLOW_MASS_PARAMS = {
  'energyBalance.kcalPerKgFatMass': 9000,
  'energyBalance.kcalPerKgLeanMass': 1800,
  'energyBalance.fatShareOfSurplus': 0.7,
  'energyBalance.fatShareOfDeficit': 0.8,
  'energyBalance.maxFatGainKgPerDay': 1000,
  'energyBalance.maxFatLossKgPerDay': 1000,
  'energyBalance.maxLeanGainKgPerDay': 1000,
  'energyBalance.maxLeanLossKgPerDay': 1000,
};

const CONDITION_PARAMS = {
  'muscleCondition.trainingLoadHalfTimeMin': 2,
  'muscleCondition.trainingLoadGainPerStimulus': 0.1,
  'muscleCondition.recoveryDebtHalfTimeMin': 4,
  'muscleCondition.recoveryDebtGainPerStimulus': 0.05,
  'muscleCondition.strengthAdaptHalfTimeMin': 2,
  'muscleCondition.strengthGainPerLoad': 0.5,
  'muscleCondition.enduranceAdaptHalfTimeMin': 2,
  'muscleCondition.enduranceGainPerLoad': 0.4,
};

function boot(t, { seed, manifestPath = rootManifestPath, options = {} } = {}) {
  return launch(t, {
    seed,
    heartbeatIntervalMs: roundMs,
    autoTick: false,
    gatewayOptions: {
      manifestPath,
      legacyStatePath: null,
      now: () => 0,
      ...options,
    },
  });
}

function seedBody({ profile = DEFAULT_PROFILE, parts = {}, parameters } = {}) {
  return {
    ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts, profile }),
    ...(parameters === undefined ? {} : { parameters }),
  };
}

function fakeExec(sessionId = 'session-a') {
  return { agent: { session: { id: sessionId } }, callId: 'body-state-call' };
}

function assertQualitative(result, label) {
  assert.equal(/[\d０-９]/.test(JSON.stringify(result)), false, `${label}: digits: ${JSON.stringify(result)}`);
  for (const text of [result.summary, ...(result.feelings ?? []).map((item) => item.feeling)]) {
    assert.equal(/[\d０-９]/.test(text), false, `${label}: digits in ${text}`);
    assert.equal(
      /kg|kcal|ml|mL|%|％|千卡|公斤|千克|毫升|指数|体重/u.test(text),
      false,
      `${label}: unit in ${text}`,
    );
  }
}

async function postAction(app, action) {
  const response = await app.post('/actions', action);
  assert.equal(response.status, 202, `${action.id}: ${await response.text()}`);
}

test('real Gateway body_state exposes seeded body/condition direction states only on explicit focus', async (t) => {
  await t.test('direction active state, aliases, old focus aliases, and global exclusion', async (st) => {
    const app = await boot(st, {
      seed: seedBody({
        parts: {
          energyBalance: { slowMassChangeKg: 0.4 },
          muscleCondition: { strengthIndex: 1.2, enduranceIndex: 1.1, recoveryDebt: 0.3 },
          interoception: { hunger: 45, muscleFatigueMm: 70 },
        },
      }),
    });
    const tools = createBodyTools(app.gateway);
    const before = app.gateway.getState();

    const body = await tools.body_state.execute({ focus: 'body' }, fakeExec());
    assert.equal(body.focus, 'body');
    assert.equal(body.feelings.length, 1);
    assert.equal(body.feelings[0].area, 'body');
    assert.equal(body.feelings[0].level, 'mild');
    assert.ok(body.feelings[0].feeling.includes('厚实'));
    assertQualitative(body, 'gateway body');

    for (const alias of [
      'weight',
      'bodyweight',
      'shape',
      'build',
      'bodycomposition',
      'energyBalance',
      '体型',
      '体重',
      '胖瘦',
    ]) {
      const result = await tools.body_state.execute({ focus: alias }, fakeExec());
      assert.equal(result.focus, alias);
      assert.equal(result.feelings.length, 1);
      assert.equal(result.feelings[0].area, 'body');
      assert.ok(result.feelings[0].feeling.includes('厚实'));
      assertQualitative(result, `gateway body alias ${alias}`);
    }
    const bodyViaPart = await tools.body_state.execute({ part: '体型' }, fakeExec());
    assert.equal(bodyViaPart.focus, '体型');
    assert.equal(bodyViaPart.feelings[0].area, 'body');

    const condition = await tools.body_state.execute({ part: 'condition' }, fakeExec());
    assert.equal(condition.focus, 'condition');
    assert.equal(condition.feelings.length, 3);
    assert.ok(condition.feelings.every((item) => item.area === 'condition' && item.level === 'mild'));
    assert.ok(condition.feelings.some((item) => item.feeling.includes('更有劲')));
    assert.ok(condition.feelings.some((item) => item.feeling.includes('耐得住')));
    assert.ok(condition.feelings.some((item) => item.feeling.includes('恢复感比先前慢')));
    assertQualitative(condition, 'gateway condition');

    for (const alias of ['fitness', 'training', 'recovery', 'endurance', 'muscleCondition']) {
      const result = await tools.body_state.execute({ focus: alias }, fakeExec());
      assert.equal(result.focus, alias);
      assert.equal(result.feelings.length, 3);
      assert.ok(result.feelings.every((item) => item.area === 'condition'));
      assertQualitative(result, `gateway condition alias ${alias}`);
    }

    const all = await tools.body_state.execute({ focus: 'all' }, fakeExec());
    assert.equal(all.focus, 'all');
    assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);
    for (const phrase of ['厚实', '清减', '有劲', '耐得住', '恢复感']) {
      assert.equal(all.summary.includes(phrase), false, `all summary must omit ${phrase}`);
    }
    assertQualitative(all, 'gateway all');

    const context = formatBodyFeelingsContext(app.gateway.getState());
    for (const phrase of ['厚实', '清减', '有劲', '耐得住', '恢复感']) {
      assert.equal(context.includes(phrase), false, `context must omit ${phrase}`);
    }
    assertQualitative(context, 'gateway context');

    for (const alias of ['muscle', 'strength', 'fatigue']) {
      const fatigue = await tools.body_state.execute({ focus: alias }, fakeExec());
      assert.equal(fatigue.feelings.length, 1);
      assert.equal(fatigue.feelings[0].area, 'fatigue');
      assert.ok(fatigue.feelings[0].feeling.includes('发酸'));
      assertQualitative(fatigue, `gateway fatigue alias ${alias}`);
    }

    assert.deepEqual(app.gateway.getNotifications(), []);
    assert.deepEqual(app.state().pendingActionIds, []);
    assert.deepEqual(app.gateway.getState(), before, 'body_state queries must not mutate state');
  });

  await t.test('negative shape and below-baseline indices', async (st) => {
    const app = await boot(st, {
      seed: seedBody({
        parts: {
          energyBalance: { slowMassChangeKg: -0.3 },
          muscleCondition: { strengthIndex: 0.9, enduranceIndex: 0.85, recoveryDebt: 0 },
        },
      }),
    });
    const tools = createBodyTools(app.gateway);

    const body = await tools.body_state.execute({ focus: 'body' }, fakeExec());
    assert.equal(body.feelings.length, 1);
    assert.equal(body.feelings[0].level, 'mild');
    assert.ok(body.feelings[0].feeling.includes('清减'));
    assertQualitative(body, 'gateway body deficit');

    const condition = await tools.body_state.execute({ focus: 'condition' }, fakeExec());
    assert.equal(condition.feelings.length, 2);
    assert.ok(condition.feelings.some((item) => item.feeling.includes('没先前那么有劲')));
    assert.ok(condition.feelings.some((item) => item.feeling.includes('容易乏')));
    assert.equal(condition.feelings.some((item) => item.feeling.includes('恢复感')), false);
    assertQualitative(condition, 'gateway condition below baseline');

    const all = await tools.body_state.execute({}, fakeExec());
    assert.equal(all.focus, 'all');
    assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);
    assert.equal(all.summary.includes('清减'), false);
    assert.equal(all.summary.includes('没先前'), false);
    assert.deepEqual(app.gateway.getNotifications(), []);
  });

  await t.test('null slow mass and baseline indices stay neutral', async (st) => {
    const app = await boot(st, {
      seed: seedBody({
        profile: { weightKg: 75, bodyFatPercent: null, timezoneOffsetMin: 0 },
        parts: { energyBalance: {} },
      }),
    });
    const tools = createBodyTools(app.gateway);

    const body = await tools.body_state.execute({ focus: 'body' }, fakeExec());
    assert.deepEqual(body.feelings, [{
      area: 'body',
      level: 'steady',
      feeling: '身形和之前相比没有明显变化。',
    }]);
    assert.equal(body.summary, '身形和之前相比没有明显变化。');
    assertQualitative(body, 'gateway body null');

    const condition = await tools.body_state.execute({ focus: 'condition' }, fakeExec());
    assert.deepEqual(condition.feelings, [{
      area: 'condition',
      level: 'steady',
      feeling: '力量与耐力感受和往常差不多。',
    }]);
    assert.equal(condition.summary, '力量与耐力感受和往常差不多。');
    assertQualitative(condition, 'gateway condition baseline');

    const all = await tools.body_state.execute({ focus: 'all' }, fakeExec());
    assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);
    assert.equal(all.summary.includes('身形和之前相比'), false);
    assert.equal(all.summary.includes('力量与耐力感受'), false);
  });

  await t.test('zero slow mass and sleeping body stay neutral without wake or notifications', async (st) => {
    const app = await boot(st, {
      seed: seedBody({
        parts: { sleep: { sleeping: true, sleepStage: 'light' } },
      }),
    });
    const tools = createBodyTools(app.gateway);
    const before = app.gateway.getState();
    assert.equal(before.parts.energyBalance.slowMassChangeKg, 0);

    const body = await tools.body_state.execute({ focus: 'body' }, fakeExec());
    assert.equal(body.status, 'sleeping');
    assert.deepEqual(body.feelings, [{
      area: 'body',
      level: 'steady',
      feeling: '身形和之前相比没有明显变化。',
    }]);
    assertQualitative(body, 'gateway body zero sleeping');

    const condition = await tools.body_state.execute({ focus: 'condition' }, fakeExec());
    assert.equal(condition.status, 'sleeping');
    assert.equal(condition.feelings[0].level, 'steady');
    assertQualitative(condition, 'gateway condition zero sleeping');

    const all = await tools.body_state.execute({}, fakeExec());
    assert.equal(all.status, 'sleeping');
    assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);

    assert.deepEqual(app.gateway.getNotifications(), []);
    assert.deepEqual(app.state().pendingActionIds, []);
    const after = app.gateway.getState();
    assert.deepEqual(after, before, 'body_state must not wake or mutate the sleeping body');
    assert.equal(after.parts.sleep.sleeping, true);
  });
});

test('real Gateway body/condition qualitative output follows committed energy and exercise dynamics', async (t) => {
  await t.test('configured surplus meal and resistance exercise produce direction phrases without notifications', async (st) => {
    const app = await boot(st, {
      seed: seedBody({
        parameters: { ...SLOW_MASS_PARAMS, ...CONDITION_PARAMS },
      }),
    });
    const tools = createBodyTools(app.gateway);

    await postAction(app, {
      id: 'meal-surplus',
      type: 'eat',
      volumeMl: 300,
      energyKcal: 500,
      mealKind: 'solid',
    });
    await postAction(app, {
      id: 'resistance-session',
      type: 'exercise',
      intensity: 0.8,
      durationMin: 30,
      exerciseKind: 'resistance',
    });
    assert.deepEqual(await app.tick(), { ran: true, failed: false });
    assert.deepEqual(await app.tick(), { ran: true, failed: false });

    const state = app.gateway.getState();
    assert.ok(state.parts.energyBalance.slowMassChangeKg > 0);
    assert.ok(state.parts.muscleCondition.strengthIndex > 1);
    assert.equal(state.parts.muscleCondition.enduranceIndex, 1);
    assert.ok(state.parts.muscleCondition.recoveryDebt > 0);

    const body = await tools.body_state.execute({ focus: 'body' }, fakeExec());
    assert.equal(body.feelings.length, 1);
    assert.equal(body.feelings[0].level, 'mild');
    assert.ok(body.feelings[0].feeling.includes('厚实'));
    assertQualitative(body, 'dynamic body surplus');

    const condition = await tools.body_state.execute({ focus: 'condition' }, fakeExec());
    assert.ok(condition.feelings.some((item) => item.feeling.includes('更有劲')));
    assert.ok(condition.feelings.some((item) => item.feeling.includes('恢复感比先前慢')));
    assert.equal(condition.feelings.some((item) => item.feeling.includes('耐得住')), false);
    assertQualitative(condition, 'dynamic condition resistance');

    const all = await tools.body_state.execute({ focus: 'all' }, fakeExec());
    assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);
    const context = formatBodyFeelingsContext(state);
    assert.equal(context.includes('厚实'), false);
    assert.equal(context.includes('更有劲'), false);
    assert.deepEqual(app.gateway.getNotifications(), []);
    assert.deepEqual(app.state().pendingActionIds, []);
  });

  await t.test('configured fasting deficit produces neutral condition and negative shape direction', async (st) => {
    const app = await boot(st, {
      seed: seedBody({
        parameters: { ...SLOW_MASS_PARAMS, ...CONDITION_PARAMS },
      }),
    });
    const tools = createBodyTools(app.gateway);

    assert.deepEqual(await app.tick(), { ran: true, failed: false });
    assert.deepEqual(await app.tick(), { ran: true, failed: false });

    const state = app.gateway.getState();
    assert.ok(state.parts.energyBalance.slowMassChangeKg < 0);
    assert.equal(state.parts.muscleCondition.strengthIndex, 1);
    assert.equal(state.parts.muscleCondition.enduranceIndex, 1);
    assert.equal(state.parts.muscleCondition.recoveryDebt, 0);

    const body = await tools.body_state.execute({ focus: 'body' }, fakeExec());
    assert.equal(body.feelings.length, 1);
    assert.ok(body.feelings[0].feeling.includes('清减'));
    assertQualitative(body, 'dynamic body deficit');

    const condition = await tools.body_state.execute({ focus: 'condition' }, fakeExec());
    assert.deepEqual(condition.feelings, [{
      area: 'condition',
      level: 'steady',
      feeling: '力量与耐力感受和往常差不多。',
    }]);
    assertQualitative(condition, 'dynamic condition neutral');

    const all = await tools.body_state.execute({}, fakeExec());
    assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);
    assert.deepEqual(app.gateway.getNotifications(), []);
  });
});

test('real Gateway body_state hunger focus exposes qualitative meal-termination fullness without notifications or actions', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      parts: {
        interoception: { hunger: 45, mealTerminationDriveMm: 61 },
      },
    }),
  });
  const tools = createBodyTools(app.gateway);
  const before = app.gateway.getState();
  assert.equal(before.parts.interoception.mealTerminationDriveMm, 61);

  const result = await tools.body_state.execute({ focus: 'hunger' }, fakeExec());
  assert.equal(result.focus, 'hunger');
  assert.ok(result.feelings.every((item) => item.area === 'hunger'));
  const marked = result.feelings.find((item) => item.feeling.includes('停筷'));
  assert.ok(marked, 'marked meal-termination phrase is shown');
  assert.equal(marked.level, 'marked');
  assert.ok(marked.feeling.includes('明显吃够了'));
  assert.ok(result.summary.includes('明显吃够了'));
  assert.ok(result.summary.includes('停筷'));
  assertQualitative(result, 'gateway hunger meal termination');
  assert.deepEqual(app.gateway.getNotifications(), []);
  assert.deepEqual(app.state().pendingActionIds, []);
  assert.deepEqual(app.gateway.getState(), before, 'body_state must not change body state');

  assert.deepEqual(await app.tick(), { ran: true, failed: false });
  assert.deepEqual(app.gateway.getNotifications(), []);
  assert.deepEqual(app.state().pendingActionIds, []);
});

test('real Gateway body_state hunger focus omits meal-termination phrases without a drive', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      parts: { interoception: { hunger: 45 } },
    }),
  });
  const tools = createBodyTools(app.gateway);
  const result = await tools.body_state.execute({ focus: 'hunger' }, fakeExec());
  assert.equal(result.focus, 'hunger');
  assert.ok(result.feelings.every((item) => item.area === 'hunger'));
  for (const phrase of ['吃够', '停筷', '筷子']) {
    assert.equal(JSON.stringify(result).includes(phrase), false, `baseline hunger must omit ${phrase}`);
  }
  assertQualitative(result, 'gateway hunger baseline');
  assert.deepEqual(await app.tick(), { ran: true, failed: false });
  assert.deepEqual(app.gateway.getNotifications(), []);
  assert.deepEqual(app.state().pendingActionIds, []);
});

test('real Gateway body_state exposes energy tone and thermal seeking phrases with zero digits, actions, notifications, or state changes', async (t) => {
  const app = await boot(t, {
    seed: seedBody({
      parts: {
        interoception: {
          energyToneMm: 85,
          warmthSeekingMm: 60,
          coolingSeekingMm: 25,
          heatMm: 0,
          coldMm: 0,
        },
      },
    }),
  });
  const tools = createBodyTools(app.gateway);
  const before = app.gateway.getState();

  const metabolism = await tools.body_state.execute({ focus: 'metabolism' }, fakeExec());
  assert.equal(metabolism.focus, 'metabolism');
  assert.deepEqual(metabolism.feelings, [{
    area: 'metabolism',
    level: 'strong',
    feeling: '精力格外充沛，浑身有使不完的劲。',
  }]);
  assert.ok(metabolism.summary.includes('精力格外充沛'));
  assertQualitative(metabolism, 'gateway metabolism energy tone');

  const temperature = await tools.body_state.execute({ focus: 'temperature' }, fakeExec());
  assert.equal(temperature.focus, 'temperature');
  assert.equal(temperature.feelings.length, 2);
  assert.ok(temperature.feelings.every((item) => item.area === 'temperature'));
  assert.ok(temperature.feelings.some((item) => item.level === 'marked' && item.feeling.includes('添衣保暖')));
  assert.ok(temperature.feelings.some((item) => item.level === 'mild' && item.feeling.includes('减件衣裳')));
  assertQualitative(temperature, 'gateway temperature seeking');

  const all = await tools.body_state.execute({ focus: 'all' }, fakeExec());
  assert.equal(all.focus, 'all');
  assert.ok(all.feelings.some((item) => item.area === 'metabolism' && item.level === 'strong'));
  assert.ok(all.feelings.some((item) => item.area === 'temperature' && item.level === 'marked'));
  assert.ok(all.summary.includes('精力格外充沛'));
  assert.ok(all.summary.includes('添衣保暖'));
  assertQualitative(all, 'gateway all phase3');

  assert.deepEqual(app.gateway.getNotifications(), []);
  assert.deepEqual(app.state().pendingActionIds, []);
  assert.deepEqual(app.gateway.getState(), before, 'body_state queries must not mutate state or trigger actions');
});

test('real Gateway default phase-3 readouts stay neutral without new energy or seeking phrases', async (t) => {
  const app = await boot(t, { seed: seedBody({ parts: {} }) });
  const state = app.gateway.getState();
  assert.equal(state.parts.interoception.energyToneMm, 50);
  assert.equal(state.parts.interoception.warmthSeekingMm, 0);
  assert.equal(state.parts.interoception.coolingSeekingMm, 0);
  const tools = createBodyTools(app.gateway);
  const before = app.gateway.getState();

  const metabolism = await tools.body_state.execute({ focus: 'metabolism' }, fakeExec());
  assert.equal(metabolism.summary, '精力平稳踏实，没有发虚或头晕乏力。');
  assertQualitative(metabolism, 'gateway default metabolism');

  const temperature = await tools.body_state.execute({ focus: 'temperature' }, fakeExec());
  assert.equal(temperature.summary, '身上暖凉正好，皮肤干爽舒适，不冷也不热。');
  for (const phrase of ['添衣', '添件', '减件', '寻个凉快', '寒意一阵阵', '暑热闷得']) {
    assert.equal(JSON.stringify(temperature).includes(phrase), false, `default temperature omits ${phrase}`);
  }
  assertQualitative(temperature, 'gateway default temperature');

  assert.deepEqual(app.gateway.getNotifications(), []);
  assert.deepEqual(app.state().pendingActionIds, []);
  assert.deepEqual(app.gateway.getState(), before, 'default body_state queries must not mutate state');
});

test('real Gateway body_state exposes seeded pain and stress decomposition phrases without digits, aliases, or notifications', async (t) => {
  await t.test('pain focus, aliases, all summary, discomfort isolation, and steady fallback', async (st) => {
    const app = await boot(st, {
      seed: seedBody({ parts: { interoception: { painMm: 70 } } }),
    });
    const tools = createBodyTools(app.gateway);
    const before = app.gateway.getState();

    const pain = await tools.body_state.execute({ focus: 'pain' }, fakeExec());
    assert.equal(pain.focus, 'pain');
    assert.deepEqual(pain.feelings, [{
      area: 'pain',
      level: 'marked',
      feeling: '身上酸胀发痛的感觉明显起来，让人有些分神。',
    }]);
    assert.equal(pain.summary, '身上酸胀发痛的感觉明显起来，让人有些分神。');
    assertQualitative(pain, 'gateway pain marked');

    for (const alias of ['ache', '疼痛', '痛', '酸痛']) {
      const aliased = await tools.body_state.execute({ focus: alias }, fakeExec());
      assert.equal(aliased.focus, alias);
      assert.equal(aliased.feelings.length, 1);
      assert.equal(aliased.feelings[0].area, 'pain');
      assert.equal(aliased.feelings[0].level, 'marked');
      assertQualitative(aliased, `gateway pain alias ${alias}`);
    }

    const all = await tools.body_state.execute({ focus: 'all' }, fakeExec());
    assert.ok(all.feelings.some((item) => item.area === 'pain' && item.level === 'marked'));
    assert.ok(all.summary.includes('身上酸胀发痛的感觉明显起来'));
    assertQualitative(all, 'gateway all pain');

    const discomfort = await tools.body_state.execute({ focus: 'discomfort' }, fakeExec());
    assert.deepEqual(discomfort.feelings, [{
      area: 'discomfort',
      level: 'steady',
      feeling: '身上舒坦，没有呛咳、闷堵或其他不适。',
    }]);
    assert.equal(JSON.stringify(discomfort).includes('酸胀发痛'), false, 'pain must not appear in discomfort focus');

    assert.deepEqual(app.gateway.getNotifications(), []);
    assert.deepEqual(app.state().pendingActionIds, []);
    assert.deepEqual(app.gateway.getState(), before, 'pain queries must not mutate state');

    const steadyApp = await boot(st, { seed: seedBody({ parts: {} }) });
    const steadyTools = createBodyTools(steadyApp.gateway);
    const steadyBefore = steadyApp.gateway.getState();
    const steadyPain = await steadyTools.body_state.execute({ focus: 'pain' }, fakeExec());
    assert.deepEqual(steadyPain.feelings, [{
      area: 'pain',
      level: 'steady',
      feeling: '身上没有明显的疼痛或酸痛。',
    }]);
    assert.equal(steadyPain.summary, '身上没有明显的疼痛或酸痛。');
    assertQualitative(steadyPain, 'gateway steady pain');
    const steadyAll = await steadyTools.body_state.execute({ focus: 'all' }, fakeExec());
    assert.equal(steadyAll.feelings.some((item) => item.area === 'pain'), false);
    assert.equal(steadyAll.summary.includes('疼痛'), false);
    assertQualitative(steadyAll, 'gateway steady all pain');
    assert.deepEqual(steadyApp.gateway.getNotifications(), []);
    assert.deepEqual(steadyApp.state().pendingActionIds, []);
    assert.deepEqual(steadyApp.gateway.getState(), steadyBefore);
  });

  await t.test('acute-dominant, slow-dominant, and legacy stress wording', async (st) => {
    const cases = [
      [{ stressMm: 70, acuteStressMm: 70, slowStressMm: 0 }, 'marked', '心头骤然一紧，心慌明显，胸口跟着发闷。'],
      [{ stressMm: 70, acuteStressMm: 0, slowStressMm: 70 }, 'marked', '心头持续绷着，松不下来，闷得有些发沉。'],
      [{ stressMm: 70 }, 'marked', '心头紧绷发闷，带着明显的压迫感。'],
    ];
    for (const [interoception, level, feeling] of cases) {
      const app = await boot(st, {
        seed: seedBody({ parts: { interoception } }),
      });
      const tools = createBodyTools(app.gateway);
      const before = app.gateway.getState();
      const focus = await tools.body_state.execute({ focus: 'stress' }, fakeExec());
      assert.equal(focus.focus, 'stress');
      assert.deepEqual(focus.feelings, [{ area: 'stress', level, feeling }]);
      assert.equal(focus.summary, feeling);
      assertQualitative(focus, `gateway stress ${JSON.stringify(interoception)}`);

      const all = await tools.body_state.execute({ focus: 'all' }, fakeExec());
      assert.ok(all.feelings.some((item) => item.area === 'stress' && item.level === level && item.feeling === feeling));
      assert.ok(all.summary.includes(feeling.replace(/。$/u, '')));
      assertQualitative(all, `gateway all stress ${JSON.stringify(interoception)}`);
      assert.deepEqual(app.gateway.getNotifications(), []);
      assert.deepEqual(app.state().pendingActionIds, []);
      assert.deepEqual(app.gateway.getState(), before, 'stress queries must not mutate state');
    }
  });
});
