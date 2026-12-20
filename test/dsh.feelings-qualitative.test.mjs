import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateAllAreas, steadyMessageForArea } from '../lib/tools/feelings-evaluate.js';
import {
  buildBodyFeelingsSummary,
  formatBodyFeelingsContext,
} from '../lib/tools/feelings-summary.js';
import { createBodyTools } from '../lib/tools/tool-definitions.js';

const NO_NSFW = { nsfwSexualEnabled: false, nsfwLactationEnabled: false };

function assertNoDigitsOrUnits(result, label) {
  const texts = [];
  if (typeof result === 'string') texts.push(result);
  if (typeof result?.summary === 'string') texts.push(result.summary);
  if (Array.isArray(result?.feelings)) {
    for (const item of result.feelings) texts.push(item.feeling);
  }
  const serialized = typeof result === 'string' ? result : JSON.stringify(result);
  assert.equal(/[\d０-９]/.test(serialized), false, `${label} must not contain digits: ${serialized}`);
  for (const text of texts) {
    assert.equal(
      /kg|kcal|ml|mL|%|％|千卡|公斤|千克|毫升|指数|体重/u.test(text),
      false,
      `${label} must not contain units or measurements: ${text}`,
    );
  }
}

test('body focus reports qualitative shape direction from slowMassChangeKg with neutral fallback and aliases', () => {
  const cases = [
    { slowMassChangeKg: 0.4, level: 'mild', phrase: '厚实' },
    { slowMassChangeKg: -0.4, level: 'mild', phrase: '清减' },
    { slowMassChangeKg: 0, level: 'steady', phrase: '没有明显变化' },
    { slowMassChangeKg: null, level: 'steady', phrase: '没有明显变化' },
    { slowMassChangeKg: undefined, level: 'steady', phrase: '没有明显变化' },
  ];
  for (const { slowMassChangeKg, level, phrase } of cases) {
    const parts = slowMassChangeKg === undefined
      ? { energyBalance: {} }
      : { energyBalance: { slowMassChangeKg } };
    const result = buildBodyFeelingsSummary({ parts }, { focus: 'body' });
    assert.equal(result.focus, 'body');
    assert.equal(result.status, 'active');
    assert.equal(result.feelings.length, 1);
    assert.equal(result.feelings[0].area, 'body');
    assert.equal(result.feelings[0].level, level);
    assert.ok(result.feelings[0].feeling.includes(phrase));
    assert.ok(result.summary.includes(phrase));
    assertNoDigitsOrUnits(result, `body ${String(slowMassChangeKg)}`);
  }

  const missingPart = buildBodyFeelingsSummary({ parts: {} }, { focus: 'body' });
  assert.deepEqual(missingPart.feelings, [{
    area: 'body',
    level: 'steady',
    feeling: '身形和之前相比没有明显变化。',
  }]);
  assert.equal(missingPart.summary, '身形和之前相比没有明显变化。');

  for (const alias of [
    'body',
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
    const result = buildBodyFeelingsSummary(
      { parts: { energyBalance: { slowMassChangeKg: 0.4 } } },
      { focus: alias },
    );
    assert.equal(result.focus, alias);
    assert.equal(result.feelings.length, 1);
    assert.equal(result.feelings[0].area, 'body');
    assert.equal(result.feelings[0].level, 'mild');
    assert.ok(result.feelings[0].feeling.includes('厚实'));
    assertNoDigitsOrUnits(result, `body alias ${alias}`);
  }

  const viaPart = buildBodyFeelingsSummary(
    { parts: { energyBalance: { slowMassChangeKg: -0.4 } } },
    { part: '体重' },
  );
  assert.equal(viaPart.focus, '体重');
  assert.equal(viaPart.feelings[0].area, 'body');
  assert.ok(viaPart.feelings[0].feeling.includes('清减'));
});

test('condition focus reports directional strength, endurance, and recovery feelings without digits', () => {
  const snapshot = (muscleCondition) => ({ parts: { muscleCondition } });

  const strong = buildBodyFeelingsSummary(
    snapshot({ strengthIndex: 1.2, enduranceIndex: 1, recoveryDebt: 0 }),
    { focus: 'condition' },
  );
  assert.deepEqual(strong.feelings, [{
    area: 'condition',
    level: 'mild',
    feeling: '身上似乎更有劲了些。',
  }]);
  assertNoDigitsOrUnits(strong, 'condition strength up');

  const weak = buildBodyFeelingsSummary(
    snapshot({ strengthIndex: 0.8, enduranceIndex: 1, recoveryDebt: 0 }),
    { focus: 'condition' },
  );
  assert.deepEqual(weak.feelings, [{
    area: 'condition',
    level: 'mild',
    feeling: '身上似乎没先前那么有劲了。',
  }]);

  const enduranceUp = buildBodyFeelingsSummary(
    snapshot({ strengthIndex: 1, enduranceIndex: 1.15, recoveryDebt: 0 }),
    { focus: 'condition' },
  );
  assert.deepEqual(enduranceUp.feelings, [{
    area: 'condition',
    level: 'mild',
    feeling: '活动起来似乎更耐得住些了。',
  }]);

  const enduranceDown = buildBodyFeelingsSummary(
    snapshot({ strengthIndex: 1, enduranceIndex: 0.9, recoveryDebt: 0 }),
    { focus: 'condition' },
  );
  assert.deepEqual(enduranceDown.feelings, [{
    area: 'condition',
    level: 'mild',
    feeling: '活动起来似乎比先前容易乏些。',
  }]);

  const recoveryOnly = buildBodyFeelingsSummary(
    snapshot({ strengthIndex: 1, enduranceIndex: 1, recoveryDebt: 0.2 }),
    { focus: 'condition' },
  );
  assert.deepEqual(recoveryOnly.feelings, [{
    area: 'condition',
    level: 'mild',
    feeling: '发力后的恢复感比先前慢了些。',
  }]);

  const combined = buildBodyFeelingsSummary(
    snapshot({ strengthIndex: 1.2, enduranceIndex: 1.1, recoveryDebt: 0.3 }),
    { focus: 'condition' },
  );
  assert.equal(combined.feelings.length, 3);
  assert.ok(combined.feelings.every((item) => item.area === 'condition' && item.level === 'mild'));
  assert.ok(combined.summary.includes('更有劲'));
  assert.ok(combined.summary.includes('耐得住'));
  assert.ok(combined.summary.includes('恢复感比先前慢'));
  assertNoDigitsOrUnits(combined, 'condition combined');

  for (const neutralState of [
    { strengthIndex: 1, enduranceIndex: 1, recoveryDebt: 0 },
    {},
    { strengthIndex: null, enduranceIndex: null, recoveryDebt: null },
  ]) {
    const neutral = buildBodyFeelingsSummary(snapshot(neutralState), { focus: 'condition' });
    assert.deepEqual(neutral.feelings, [{
      area: 'condition',
      level: 'steady',
      feeling: '力量与耐力感受和往常差不多。',
    }]);
    assert.equal(neutral.summary, '力量与耐力感受和往常差不多。');
    assertNoDigitsOrUnits(neutral, 'condition neutral');
  }
  const missingPart = buildBodyFeelingsSummary({ parts: {} }, { focus: 'condition' });
  assert.equal(missingPart.feelings[0].area, 'condition');
  assert.equal(missingPart.feelings[0].level, 'steady');

  for (const alias of [
    'condition',
    'fitness',
    'training',
    'recovery',
    'endurance',
    'muscleCondition',
  ]) {
    const result = buildBodyFeelingsSummary(
      snapshot({ strengthIndex: 1.2, enduranceIndex: 1.1, recoveryDebt: 0.2 }),
      { focus: alias },
    );
    assert.equal(result.focus, alias);
    assert.ok(result.feelings.length === 3);
    assert.ok(result.feelings.every((item) => item.area === 'condition'));
    assertNoDigitsOrUnits(result, `condition alias ${alias}`);
  }

  // Existing muscle/strength focus aliases keep mapping to acute fatigue, not condition.
  const fatigueSnapshot = {
    parts: {
      interoception: { muscleFatigueMm: 70 },
      muscleCondition: { strengthIndex: 1.2, enduranceIndex: 1.1, recoveryDebt: 0.3 },
    },
  };
  for (const alias of ['muscle', 'strength', 'fatigue']) {
    const result = buildBodyFeelingsSummary(fatigueSnapshot, { focus: alias });
    assert.equal(result.feelings.length, 1);
    assert.equal(result.feelings[0].area, 'fatigue');
    assert.ok(result.feelings[0].feeling.includes('发酸'));
    assert.equal(result.feelings.some((item) => item.area === 'condition'), false);
  }
});

test('body and condition stay out of all and global context summaries while explicit focus shows them', () => {
  const parts = {
    energyBalance: { slowMassChangeKg: 0.6 },
    muscleCondition: { strengthIndex: 1.25, enduranceIndex: 1.15, recoveryDebt: 0.35 },
    interoception: { hunger: 45 },
  };
  const snapshot = { simulatedSeconds: 600, parts };
  const before = structuredClone(snapshot);

  const evalResult = evaluateAllAreas(snapshot, NO_NSFW);
  assert.deepEqual(
    evalResult.feelings
      .filter((item) => item.area === 'body' || item.area === 'condition')
      .map((item) => item.area),
    ['body', 'condition', 'condition', 'condition'],
  );
  for (const item of evalResult.feelings) {
    assertNoDigitsOrUnits(item.feeling, `evaluateAllAreas ${item.area}`);
  }

  const all = buildBodyFeelingsSummary(snapshot, { focus: 'all' });
  assert.equal(all.status, 'active');
  assert.equal(all.focus, 'all');
  assert.equal(all.feelings.some((item) => item.area === 'body' || item.area === 'condition'), false);
  for (const phrase of ['厚实', '清减', '有劲', '耐得住', '恢复感']) {
    assert.equal(all.summary.includes(phrase), false, `all summary must omit ${phrase}`);
  }
  assert.ok(all.summary.includes('空荡') || all.summary.includes('想吃'));
  assertNoDigitsOrUnits(all, 'global all');

  const baselineAll = buildBodyFeelingsSummary(
    { simulatedSeconds: 600, parts: { interoception: { hunger: 45 } } },
    { focus: 'all' },
  );
  assert.deepEqual(all, baselineAll, 'new focus sources must not alter the all summary');

  const context = formatBodyFeelingsContext(snapshot);
  assert.ok(context.startsWith('[身体背景感受] '));
  for (const phrase of ['厚实', '清减', '有劲', '耐得住', '恢复感']) {
    assert.equal(context.includes(phrase), false, `context must omit ${phrase}`);
  }
  assertNoDigitsOrUnits(context, 'global context');
  assert.equal(
    context,
    formatBodyFeelingsContext({ simulatedSeconds: 600, parts: { interoception: { hunger: 45 } } }),
  );

  const bodyFocus = buildBodyFeelingsSummary(snapshot, { focus: 'body' });
  assert.equal(bodyFocus.feelings.length, 1);
  assert.ok(bodyFocus.feelings[0].feeling.includes('厚实'));
  const conditionFocus = buildBodyFeelingsSummary(snapshot, { focus: 'condition' });
  assert.equal(conditionFocus.feelings.length, 3);
  assert.ok(conditionFocus.feelings.some((item) => item.feeling.includes('恢复感比先前慢')));

  const discomfort = buildBodyFeelingsSummary(snapshot, { focus: 'discomfort' });
  assert.equal(discomfort.feelings.length, 1);
  assert.equal(discomfort.feelings[0].area, 'discomfort');
  assertNoDigitsOrUnits(discomfort, 'discomfort focus');

  assert.deepEqual(snapshot, before, 'evaluation must not mutate the snapshot');
});

test('body_state tool description lists body and condition without changing tools or schema', () => {
  const tools = createBodyTools({
    getCapabilities: () => ({ eat: ['stomach'], drink: ['stomach'] }),
  });
  assert.deepEqual(Object.keys(tools), ['body_act', 'body_state', 'body_bind', 'body_intake']);
  assert.match(tools.body_state.description, /without raw numbers or measurements/);
  assert.match(tools.body_state.description, /body, condition/);
  assert.match(tools.body_state.description, /stay out of the all summary/);
  assert.deepEqual(Object.keys(tools.body_state.parameters.properties), ['part', 'focus']);
  assert.equal(tools.body_state.parameters.additionalProperties, false);
  assert.deepEqual(tools.body_state.output.schema.required, ['status', 'focus', 'feelings', 'summary']);
});

test('hunger area reports delayed meal-termination fullness qualitatively without digits or automatic behavior', () => {
  const evaluate = (mealTerminationDriveMm) => evaluateAllAreas({
    simulatedSeconds: 600,
    parts: { interoception: { hunger: 45, mealTerminationDriveMm } },
  }, NO_NSFW);
  const baseline = evaluate(undefined);
  assert.equal(baseline.feelings.length, 1);
  assert.ok(baseline.feelings[0].area === 'hunger' && baseline.feelings[0].level === 'mild');
  assert.equal(baseline.feelings[0].feeling, '胃里微微空荡，隐约有点想吃东西。');
  assert.deepEqual(baseline.customSensations, []);

  for (const suppressed of [undefined, 0, 20]) {
    const result = evaluate(suppressed);
    assert.deepEqual(result.feelings, baseline.feelings, `drive ${String(suppressed)} keeps baseline hunger`);
  }

  const mild = evaluate(20.5);
  assert.equal(mild.feelings.length, 2);
  assert.ok(mild.feelings.every((item) => item.area === 'hunger'));
  assert.deepEqual(mild.feelings.find((item) => item.level === 'mild' && item.feeling.includes('筷子慢下来')), {
    area: 'hunger',
    level: 'mild',
    feeling: '吃着吃着渐渐有些够了，筷子慢下来，心里觉得差不多可以收一收。',
  });
  assert.equal(mild.feelings.some((item) => item.feeling.includes('停筷')), false);
  assert.equal(mild.feelings.some((item) => item.area === 'discomfort'), false);
  assert.deepEqual(mild.customSensations, []);
  assertNoDigitsOrUnits(mild, 'meal termination mild');

  const sixty = evaluate(60);
  assert.equal(sixty.feelings.length, 2);
  assert.equal(sixty.feelings.some((item) => item.feeling.includes('停筷')), false);
  assert.ok(sixty.feelings.some((item) => item.feeling.includes('吃着吃着渐渐有些够了')));

  const marked = evaluate(60.5);
  assert.equal(marked.feelings.length, 2);
  const markedItem = marked.feelings.find((item) => item.feeling.includes('停筷'));
  assert.deepEqual(markedItem, {
    area: 'hunger',
    level: 'marked',
    feeling: '已经明显吃够了，再往嘴里送有点勉强，只想着就此停筷。',
  });
  assert.ok(marked.feelings.every((item) => item.area === 'hunger'));
  assert.deepEqual(marked.customSensations, []);
  assert.equal(marked.feelings.some((item) => item.area === 'discomfort'), false);
  assertNoDigitsOrUnits(marked, 'meal termination marked');

  assert.equal(steadyMessageForArea('hunger', NO_NSFW), '胃里舒坦安稳，不饿也不撑。');

  const focused = buildBodyFeelingsSummary(
    { parts: { interoception: { hunger: 45, mealTerminationDriveMm: 61 } } },
    { focus: 'hunger' },
  );
  assert.equal(focused.focus, 'hunger');
  assert.ok(focused.feelings.every((item) => item.area === 'hunger'));
  assert.ok(focused.feelings.some((item) => item.feeling.includes('明显吃够了') && item.feeling.includes('停筷')));
  assert.ok(focused.summary.includes('停筷'));
  assertNoDigitsOrUnits(focused, 'focus hunger meal termination');
});
