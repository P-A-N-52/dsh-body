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
  assert.match(tools.body_state.description, /metabolism, stress, pain, discomfort/);
  assert.match(tools.body_state.description, /stay out of the all summary/);
  assert.match(tools.body_state.description, /energy-tone phrases/);
  assert.match(tools.body_state.description, /warmth-seeking or cooling-seeking/);
  assert.match(tools.body_state.description, /never auto-dress, adjust the environment, act, or notify/);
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

test('phase-3 neutral energy tone and seeking fields leave default summaries unchanged', () => {
  const neutralFields = {
    energyToneMm: 50,
    warmthSeekingMm: 0,
    coolingSeekingMm: 0,
  };
  const baseSnapshots = [
    { simulatedSeconds: 60, parts: {} },
    { simulatedSeconds: 60, parts: { interoception: { hunger: 50, fullness: 0 } } },
    { simulatedSeconds: 60, parts: { interoception: { hunger: 45, fullness: 12, mealTerminationDriveMm: 25 } } },
  ];
  for (const snapshot of baseSnapshots) {
    const before = structuredClone(snapshot);
    const withNeutral = {
      ...snapshot,
      parts: {
        ...snapshot.parts,
        interoception: {
          ...(snapshot.parts.interoception ?? {}),
          ...neutralFields,
        },
      },
    };
    for (const focus of ['all', 'hunger', 'temperature', 'metabolism']) {
      assert.deepEqual(
        buildBodyFeelingsSummary(withNeutral, { focus }),
        buildBodyFeelingsSummary(snapshot, { focus }),
        `neutral phase-3 fields keep ${focus} summary unchanged`,
      );
    }
    assert.deepEqual(
      evaluateAllAreas(withNeutral, NO_NSFW),
      evaluateAllAreas(snapshot, NO_NSFW),
      'neutral phase-3 fields keep all-areas evaluation unchanged',
    );
    assert.deepEqual(snapshot, before, 'evaluation must not mutate snapshot');
  }

  assert.deepEqual(buildBodyFeelingsSummary({ simulatedSeconds: 60, parts: {} }, { focus: 'all' }), {
    status: 'active',
    focus: 'all',
    feelings: [],
    summary: '清醒放松，周身舒坦，没有明显不适。',
  });
  assert.equal(steadyMessageForArea('hunger', NO_NSFW), '胃里舒坦安稳，不饿也不撑。');
  assert.equal(steadyMessageForArea('temperature', NO_NSFW), '身上暖凉正好，皮肤干爽舒适，不冷也不热。');
  assert.equal(steadyMessageForArea('metabolism', NO_NSFW), '精力平稳踏实，没有发虚或头晕乏力。');
  assert.deepEqual(
    buildBodyFeelingsSummary({ simulatedSeconds: 60, parts: {} }, { focus: 'temperature' }).summary,
    '身上暖凉正好，皮肤干爽舒适，不冷也不热。',
  );
  assert.deepEqual(
    buildBodyFeelingsSummary({ simulatedSeconds: 60, parts: {} }, { focus: 'metabolism' }).summary,
    '精力平稳踏实，没有发虚或头晕乏力。',
  );
});

test('energy tone phrases appear only outside the neutral band with zero digits and without discomfort', () => {
  const cases = [
    [100, 'strong', '精力格外充沛，浑身有使不完的劲。'],
    [85, 'strong', '精力格外充沛，浑身有使不完的劲。'],
    [84.99, 'marked', '精力明显充沛，整个人轻快有神。'],
    [70, 'marked', '精力明显充沛，整个人轻快有神。'],
    [69.99, 'mild', '精力比平时足一些，精神挺不错。'],
    [60, 'mild', '精力比平时足一些，精神挺不错。'],
    [59.99, undefined, undefined],
    [50, undefined, undefined],
    [40.01, undefined, undefined],
    [40, 'mild', '精力比平时略差，有点提不起精神。'],
    [30.01, 'mild', '精力比平时略差，有点提不起精神。'],
    [30, 'marked', '精力明显不足，做点事就觉得累。'],
    [15.01, 'marked', '精力明显不足，做点事就觉得累。'],
    [15, 'strong', '精力几乎耗空了，浑身发懒提不起劲。'],
    [0, 'strong', '精力几乎耗空了，浑身发懒提不起劲。'],
  ];
  for (const [energyToneMm, level, phrase] of cases) {
    const snapshot = {
      simulatedSeconds: 60,
      parts: {
        interoception: {
          hunger: 50,
          fullness: 0,
          energyToneMm,
          heatMm: 0,
          coldMm: 0,
          warmthSeekingMm: 0,
          coolingSeekingMm: 0,
        },
      },
    };
    const before = structuredClone(snapshot);
    const evaluation = evaluateAllAreas(snapshot, NO_NSFW);
    const toneFeelings = evaluation.feelings.filter((item) => item.area === 'metabolism');
    if (phrase === undefined) {
      assert.deepEqual(toneFeelings, [], `energyToneMm ${energyToneMm} stays neutral`);
    } else {
      assert.deepEqual(toneFeelings, [{ area: 'metabolism', level, feeling: phrase }], `energyToneMm ${energyToneMm}`);
    }
    assert.equal(evaluation.feelings.some((item) => item.area === 'discomfort'), false, 'energy tone adds no discomfort');
    assert.deepEqual(evaluation.customSensations, [], 'energy tone adds no sensations');
    assertNoDigitsOrUnits(toneFeelings.map((item) => item.feeling).join(''), `energyToneMm ${energyToneMm}`);
    assert.deepEqual(snapshot, before, 'energy tone evaluation must not mutate snapshot');

    const focused = buildBodyFeelingsSummary(snapshot, { focus: 'metabolism' });
    assert.equal(focused.focus, 'metabolism');
    if (phrase === undefined) {
      assert.equal(focused.summary, '精力平稳踏实，没有发虚或头晕乏力。');
    } else {
      assert.ok(focused.summary.includes(phrase.replace(/。$/u, '')));
      assert.ok(focused.feelings.every((item) => item.area === 'metabolism'));
    }
    assertNoDigitsOrUnits(focused, `focus metabolism ${energyToneMm}`);

    const temperatureFocus = buildBodyFeelingsSummary(snapshot, { focus: 'temperature' });
    assert.equal(JSON.stringify(temperatureFocus).includes('精力'), false, 'temperature focus excludes energy tone phrases');
  }

  const energetic = buildBodyFeelingsSummary({
    simulatedSeconds: 60,
    parts: { interoception: { energyToneMm: 85 } },
  }, { focus: 'all' });
  assert.ok(energetic.summary.includes('精力格外充沛'));
  assert.ok(energetic.feelings.some((item) => item.area === 'metabolism' && item.level === 'strong'));
  assertNoDigitsOrUnits(energetic, 'all energy tone');
});

test('thermal seeking phrases follow 20/60 thresholds for warmth and cooling without touching discomfort or heat/cold', () => {
  const cases = [
    [0, 0, []],
    [19.99, 19.99, []],
    [20, 0, [['mild', '凉意让人有点想添件衣服，或者往暖和地方挪一挪。']]],
    [59.99, 0, [['mild', '凉意让人有点想添件衣服，或者往暖和地方挪一挪。']]],
    [60, 0, [['marked', '寒意一阵阵催着人添衣保暖，只想往暖和的地方靠一靠。']]],
    [100, 0, [['marked', '寒意一阵阵催着人添衣保暖，只想往暖和的地方靠一靠。']]],
    [0, 20, [['mild', '热气让人有点想减件衣裳，或者寻个凉快地方。']]],
    [0, 59.99, [['mild', '热气让人有点想减件衣裳，或者寻个凉快地方。']]],
    [0, 60, [['marked', '暑热闷得人想脱掉些衣物，或者赶紧躲到阴凉处透透气。']]],
    [0, 100, [['marked', '暑热闷得人想脱掉些衣物，或者赶紧躲到阴凉处透透气。']]],
    [20, 60, [
      ['marked', '暑热闷得人想脱掉些衣物，或者赶紧躲到阴凉处透透气。'],
      ['mild', '凉意让人有点想添件衣服，或者往暖和地方挪一挪。'],
    ]],
  ];
  for (const [warmthSeekingMm, coolingSeekingMm, expected] of cases) {
    const snapshot = {
      simulatedSeconds: 60,
      parts: {
        interoception: {
          hunger: 50,
          fullness: 0,
          energyToneMm: 50,
          heatMm: 0,
          coldMm: 0,
          warmthSeekingMm,
          coolingSeekingMm,
        },
      },
    };
    const before = structuredClone(snapshot);
    const evaluation = evaluateAllAreas(snapshot, NO_NSFW);
    const thermal = evaluation.feelings.filter((item) => item.area === 'temperature');
    assert.deepEqual(
      thermal,
      expected.map(([level, feeling]) => ({ area: 'temperature', level, feeling })),
      `warmth ${warmthSeekingMm} / cooling ${coolingSeekingMm}`,
    );
    assert.equal(evaluation.feelings.some((item) => item.area === 'discomfort'), false, 'seeking adds no discomfort');
    assert.deepEqual(evaluation.customSensations, [], 'seeking adds no sensations');
    assertNoDigitsOrUnits(thermal.map((item) => item.feeling).join(''), `seeking ${warmthSeekingMm}/${coolingSeekingMm}`);
    assert.deepEqual(snapshot, before, 'seeking evaluation must not mutate snapshot');

    const focused = buildBodyFeelingsSummary(snapshot, { focus: 'temperature' });
    assert.ok(focused.feelings.every((item) => item.area === 'temperature'));
    assertNoDigitsOrUnits(focused, `focus temperature seeking ${warmthSeekingMm}/${coolingSeekingMm}`);
    const metabolismFocus = buildBodyFeelingsSummary(snapshot, { focus: 'metabolism' });
    for (const phrase of ['添衣', '寻凉', '添件衣服', '凉快地方']) {
      assert.equal(JSON.stringify(metabolismFocus).includes(phrase), false, 'metabolism focus excludes seeking phrases');
    }
  }

  const both = buildBodyFeelingsSummary({
    simulatedSeconds: 60,
    parts: { interoception: { warmthSeekingMm: 65, coolingSeekingMm: 65, coldMm: 0, heatMm: 0 } },
  }, { focus: 'all' });
  assert.ok(both.summary.includes('添衣保暖'));
  assert.ok(both.summary.includes('脱掉些衣物'));
  assert.equal(both.feelings.every((item) => item.area === 'temperature'), true);
  assertNoDigitsOrUnits(both, 'all both seeking phrases');
});

test('pain focus reports zero-digit pain phrases at 40/65/85 thresholds with alias and steady fallback', () => {
  const cases = [
    [undefined, []],
    [0, []],
    [39.99, []],
    [40, [['mild', '身上隐隐有些发酸发痛。']]],
    [64.99, [['mild', '身上隐隐有些发酸发痛。']]],
    [65, [['marked', '身上酸胀发痛的感觉明显起来，让人有些分神。']]],
    [84.99, [['marked', '身上酸胀发痛的感觉明显起来，让人有些分神。']]],
    [85, [['strong', '身上疼得厉害，一阵阵发紧，很难忽视。']]],
    [100, [['strong', '身上疼得厉害，一阵阵发紧，很难忽视。']]],
  ];
  for (const [painMm, expected] of cases) {
    const snapshot = {
      simulatedSeconds: 60,
      parts: { interoception: painMm === undefined ? {} : { painMm } },
    };
    const before = structuredClone(snapshot);
    const evaluation = evaluateAllAreas(snapshot, NO_NSFW);
    assert.deepEqual(
      evaluation.feelings,
      expected.map(([level, feeling]) => ({ area: 'pain', level, feeling })),
      `pain ${String(painMm)}`,
    );
    assert.equal(evaluation.feelings.some((item) => item.area === 'discomfort'), false);
    assert.deepEqual(evaluation.customSensations, []);
    assertNoDigitsOrUnits(evaluation.feelings.map((item) => item.feeling).join(''), `pain ${String(painMm)}`);
    assert.deepEqual(snapshot, before, 'pain evaluation must not mutate snapshot');
  }

  const steady = buildBodyFeelingsSummary({ parts: {} }, { focus: 'pain' });
  assert.deepEqual(steady.feelings, [{
    area: 'pain',
    level: 'steady',
    feeling: '身上没有明显的疼痛或酸痛。',
  }]);
  assert.equal(steady.summary, '身上没有明显的疼痛或酸痛。');
  assert.equal(steadyMessageForArea('pain', NO_NSFW), '身上没有明显的疼痛或酸痛。');
  assertNoDigitsOrUnits(steady, 'steady pain');

  const mildSnapshot = { simulatedSeconds: 60, parts: { interoception: { painMm: 50 } } };
  for (const alias of ['pain', 'ache', '疼痛', '痛', '酸痛']) {
    const result = buildBodyFeelingsSummary(mildSnapshot, { focus: alias });
    assert.equal(result.focus, alias);
    assert.equal(result.feelings.length, 1);
    assert.equal(result.feelings[0].area, 'pain');
    assert.equal(result.feelings[0].level, 'mild');
    assert.equal(result.feelings[0].feeling, '身上隐隐有些发酸发痛。');
    assertNoDigitsOrUnits(result, `pain alias ${alias}`);
  }

  const allMild = buildBodyFeelingsSummary(mildSnapshot, { focus: 'all' });
  assert.ok(allMild.summary.includes('身上隐隐有些发酸发痛'));
  assert.ok(formatBodyFeelingsContext(mildSnapshot).includes('身上隐隐有些发酸发痛'));
  const allBelow = buildBodyFeelingsSummary({ parts: { interoception: { painMm: 39.99 } } }, { focus: 'all' });
  for (const phrase of ['发酸发痛', '酸胀发痛', '疼得厉害']) {
    assert.equal(allBelow.summary.includes(phrase), false, `below threshold omits ${phrase}`);
  }
  assertNoDigitsOrUnits(allMild, 'all pain mild');

  const noDiscomfort = buildBodyFeelingsSummary({ parts: { interoception: { painMm: 90 } } }, { focus: 'discomfort' });
  assert.deepEqual(noDiscomfort.feelings, [{
    area: 'discomfort',
    level: 'steady',
    feeling: '身上舒坦，没有呛咳、闷堵或其他不适。',
  }]);
  for (const phrase of ['发痛', '疼得厉害', '酸胀']) {
    assert.equal(JSON.stringify(noDiscomfort).includes(phrase), false, 'pain must not alter discomfort focus');
  }
  const strongAll = buildBodyFeelingsSummary({ parts: { interoception: { painMm: 90 } } }, { focus: 'all' });
  assert.equal(strongAll.feelings.some((item) => item.area === 'discomfort'), false);
});

test('stress wording selects acute or slow phrasing only when their difference exceeds 0.5 and keeps legacy fallback', () => {
  const cases = [
    [90, 90, 0, 'strong', '心头骤然一紧，心慌得厉害，整个人绷得发颤。'],
    [90, 0, 90, 'strong', '心头一直持续绷着，怎么也松不下来，压得人透不过气。'],
    [70, 70, 0, 'marked', '心头骤然一紧，心慌明显，胸口跟着发闷。'],
    [70, 0, 70, 'marked', '心头持续绷着，松不下来，闷得有些发沉。'],
    [50, 50, 0, 'mild', '心头骤然一紧，微微有些心慌。'],
    [50, 0, 50, 'mild', '心头持续绷着，一时有些松不下来。'],
    [90, 40, 40, 'strong', '心头焦躁紧绷得很，难以平静下来。'],
    [90, 50.5, 50, 'strong', '心头焦躁紧绷得很，难以平静下来。'],
    [70, 40, 40, 'marked', '心头紧绷发闷，带着明显的压迫感。'],
    [50, 40, 40, 'mild', '心头略微有些发紧，不算完全放松。'],
  ];
  for (const [stressMm, acuteStressMm, slowStressMm, level, feeling] of cases) {
    const snapshot = {
      simulatedSeconds: 60,
      parts: { interoception: { stressMm, acuteStressMm, slowStressMm } },
    };
    const before = structuredClone(snapshot);
    const evaluation = evaluateAllAreas(snapshot, NO_NSFW);
    assert.deepEqual(evaluation.feelings, [{ area: 'stress', level, feeling }], `stress ${stressMm}/${acuteStressMm}/${slowStressMm}`);
    assert.equal(evaluation.feelings.some((item) => item.area === 'discomfort'), false);
    assert.deepEqual(evaluation.customSensations, []);
    assertNoDigitsOrUnits(feeling, `stress wording ${stressMm}/${acuteStressMm}/${slowStressMm}`);
    assert.deepEqual(snapshot, before, 'stress evaluation must not mutate snapshot');
  }

  for (const partial of [
    { stressMm: 90 },
    { stressMm: 90, acuteStressMm: 90 },
    { stressMm: 90, slowStressMm: 90 },
    { stressMm: 70, acuteStressMm: 70 },
    { stressMm: 50, slowStressMm: 50 },
  ]) {
    const evaluation = evaluateAllAreas({ simulatedSeconds: 60, parts: { interoception: partial } }, NO_NSFW);
    assert.equal(evaluation.feelings.length, 1);
    assert.equal(evaluation.feelings[0].area, 'stress');
    const expected = partial.stressMm === 90
      ? '心头焦躁紧绷得很，难以平静下来。'
      : partial.stressMm === 70
        ? '心头紧绷发闷，带着明显的压迫感。'
        : '心头略微有些发紧，不算完全放松。';
    assert.equal(evaluation.feelings[0].feeling, expected, `partial dominance ${JSON.stringify(partial)}`);
  }

  const calmMid = evaluateAllAreas({
    simulatedSeconds: 60,
    parts: { interoception: { stressMm: 0, hedonicCalmMm: 60, acuteStressMm: 0, slowStressMm: 0 } },
  }, NO_NSFW);
  assert.deepEqual(calmMid.feelings, [{
    area: 'stress',
    level: 'steady',
    feeling: '神清气爽，心绪柔和放松。',
  }]);
  const calmHigh = evaluateAllAreas({
    simulatedSeconds: 60,
    parts: { interoception: { stressMm: 0, hedonicCalmMm: 80, acuteStressMm: 80, slowStressMm: 0 } },
  }, NO_NSFW);
  assert.deepEqual(calmHigh.feelings, [{
    area: 'stress',
    level: 'steady',
    feeling: '浑身格外舒畅愉悦，紧绷感散得很快。',
  }]);
  assertNoDigitsOrUnits(calmHigh, 'hedonic calm unchanged');
});

test('old partial interoception snapshots without new stress or pain fields fall back to zero and legacy wording', () => {
  const baseParts = { interoception: { hunger: 45, stressMm: 50, muscleFatigueMm: 50 } };
  const missing = evaluateAllAreas({ simulatedSeconds: 60, parts: baseParts }, NO_NSFW);
  const zeroed = evaluateAllAreas({
    simulatedSeconds: 60,
    parts: {
      interoception: {
        hunger: 45,
        stressMm: 50,
        muscleFatigueMm: 50,
        acuteStressMm: 0,
        slowStressMm: 0,
        painMm: 0,
      },
    },
  }, NO_NSFW);
  assert.deepEqual(missing, zeroed);
  assert.equal(missing.feelings.some((item) => item.area === 'pain'), false);
  assert.equal(missing.feelings.find((item) => item.area === 'stress').feeling, '心头略微有些发紧，不算完全放松。');

  const allMissing = buildBodyFeelingsSummary({
    simulatedSeconds: 60,
    parts: { interoception: { hunger: 45, stressMm: 50 } },
  }, { focus: 'all' });
  const allZeroed = buildBodyFeelingsSummary({
    simulatedSeconds: 60,
    parts: { interoception: { hunger: 45, stressMm: 50, acuteStressMm: 0, slowStressMm: 0, painMm: 0 } },
  }, { focus: 'all' });
  assert.deepEqual(allMissing, allZeroed);
  assert.equal(allMissing.feelings.some((item) => item.area === 'pain'), false);
  assert.equal(allMissing.feelings.find((item) => item.area === 'stress').feeling, '心头略微有些发紧，不算完全放松。');
  assertNoDigitsOrUnits(allMissing, 'partial old snapshot');
});
