import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import * as facade from '../action-translator.js';
import {
  TRANSLATOR_TOOL_NAME,
  parseTranslatedPayload,
  validateOptionalNumericOverrides,
  validateStructuredAction,
} from '../lib/translator/validation.js';
import {
  buildTranslatorSystemPrompt,
  buildTranslatorToolSchema,
  buildTranslatorUserPrompt,
  createBodyTranslationStore,
  scoreDescriptionSimilarity,
  selectReferenceTranslations,
} from '../lib/translator/history-prompts.js';
import {
  createBodyActionTranslator,
  resolveLlmRoute,
} from '../lib/translator/llm.js';

const EXPECTED_EXPORTS = [
  'BASE_ACTION_TYPES',
  'DEFAULT_MAX_HISTORY_PER_TYPE',
  'DEFAULT_MIN_SIMILARITY_SCORE',
  'DEFAULT_RECENT_REFERENCE_LIMIT',
  'DEFAULT_SIMILAR_REFERENCE_LIMIT',
  'DEFAULT_TRANSLATOR_MAX_ATTEMPTS',
  'DEFAULT_TRANSLATOR_TIMEOUT_MS',
  'NSFW_ACTION_TYPES',
  'NSFW_LACTATION_ACTION_TYPES',
  'NSFW_SEXUAL_ACTION_TYPES',
  'TRANSLATABLE_ACTION_TYPES',
  'TRANSLATOR_TOOL_NAME',
  'ZERO_PAYLOAD_ACTION_TYPES',
  'assertNsfwCategoriesAligned',
  'buildTranslatorSystemPrompt',
  'buildTranslatorToolSchema',
  'buildTranslatorUserPrompt',
  'createAbortSignal',
  'createBodyActionTranslator',
  'createBodyTranslationStore',
  'exerciseKinds',
  'extractExplicitOverrides',
  'hasCompleteDirectFields',
  'mealKinds',
  'normalizeNsfwCategoryMap',
  'nsfwCategoryBlocks',
  'nsfwCategoryOf',
  'parseTranslatedPayload',
  'resolveLlmRoute',
  'resolveTranslationHistoryPath',
  'scoreDescriptionSimilarity',
  'selectReferenceTranslations',
  'stripTranslatorInputFields',
  'validateExercise',
  'validateLactationAction',
  'validateOptionalNumericOverrides',
  'validateStructuredAction',
].sort();

test('action-translator facade preserves exact 37 exports', () => {
  assert.deepEqual(Object.keys(facade).sort(), EXPECTED_EXPORTS);
  assert.equal(EXPECTED_EXPORTS.length, 37);
});

test('exerciseKind is limited to exercise actions with the four allowed labels', () => {
  assert.deepEqual(facade.exerciseKinds, ['aerobic', 'resistance', 'mixed', 'unspecified']);
  assert.equal(validateStructuredAction({ type: 'exercise', intensity: 0.5, durationMin: 10, exerciseKind: 'aerobic' }), null);
  for (const exerciseKind of ['aerobic', 'resistance', 'mixed', 'unspecified']) {
    assert.equal(
      validateStructuredAction({ type: 'exercise', intensity: 0.5, durationMin: 10, exerciseKind }),
      null,
      exerciseKind,
    );
  }
  assert.match(
    validateStructuredAction({ type: 'exercise', intensity: 0.5, durationMin: 10, exerciseKind: 'strength' }),
    /exerciseKind must be one of/,
  );
  assert.match(
    validateStructuredAction({ type: 'sex', intensity: 0.5, durationMin: 10, exerciseKind: 'aerobic' }, [], { nsfwSexual: true }),
    /exerciseKind is only valid for exercise/,
  );
  assert.match(
    validateStructuredAction({ type: 'eat', volumeMl: 100, energyKcal: 100, mealKind: 'solid', exerciseKind: 'mixed' }),
    /exerciseKind is only valid for exercise/,
  );

  const parsed = parseTranslatedPayload(
    {
      actions: [
        { type: 'exercise', intensity: 0.5, durationMin: 10, exerciseKind: 'aerobic' },
        { type: 'exercise', intensity: 0.5, durationMin: 10, exerciseKind: 'running' },
      ],
    },
    'exercise',
    { nsfwSexual: false, nsfwLactation: false },
  );
  assert.match(parsed.error, /exerciseKind must be one of/);

  const sexParsed = parseTranslatedPayload(
    {
      actions: [{ type: 'sex', intensity: 0.5, durationMin: 10, exerciseKind: 'aerobic' }],
    },
    'sex',
    { nsfwSexual: true, nsfwLactation: false },
  );
  assert.equal(sexParsed.error, undefined);
  assert.deepEqual(sexParsed.actions, [{ type: 'sex', intensity: 0.5, durationMin: 10 }]);

  assert.match(
    validateOptionalNumericOverrides({ type: 'exercise', exerciseKind: 'strength' }),
    /exerciseKind must be one of/,
  );
  assert.match(
    validateOptionalNumericOverrides({ type: 'sex', exerciseKind: 'aerobic' }),
    /exerciseKind is only valid for exercise/,
  );
});

test('lib/translator/validation validates structured actions and translated payloads directly', () => {
  assert.equal(validateStructuredAction({ type: 'drink', volumeMl: 200 }), null);
  assert.match(
    validateStructuredAction({ type: 'sex', intensity: 0.5, durationMin: 10 }),
    /nsfwSexual is false/,
  );

  const parsed = parseTranslatedPayload(
    {
      actions: [
        { type: 'eat', volumeMl: 300, energyKcal: 420, carbohydrateG: 50, mealKind: 'solid' },
      ],
      tasteFeedback: '温热咸香，米饭软糯',
    },
    'eat',
    { nsfwSexual: false, nsfwLactation: false },
    { volumeMl: 250 },
  );
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].volumeMl, 250);
  assert.equal(parsed.tasteFeedback, '温热咸香，米饭软糯');

  const strippedTaste = parseTranslatedPayload(
    {
      actions: [{ type: 'drink', volumeMl: 200 }],
      tasteFeedback: '微甜35度温水',
    },
    'drink',
    { nsfwSexual: false, nsfwLactation: false },
  );
  assert.equal(strippedTaste.tasteFeedback, undefined);
});

test('lib/translator/history-prompts handles similarity, store persistence, and prompt builders', async () => {
  const scoreSame = scoreDescriptionSimilarity('喝了一杯温水', '喝了一杯温水');
  const scoreNear = scoreDescriptionSimilarity('喝了一杯温水', '又喝了一杯温水');
  const scoreFar = scoreDescriptionSimilarity('喝了一杯温水', '快跑二十分钟');
  assert.equal(scoreSame, 1);
  assert.ok(scoreNear > scoreFar);

  const dir = mkdtempSync(join(tmpdir(), 'dsh-translator-store-'));
  try {
    const historyPath = join(dir, 'action-translations.json');
    const store = createBodyTranslationStore(historyPath, { maxEntriesPerType: 5 });
    const count = await store.record({
      type: 'drink',
      description: '喝了半杯绿茶',
      actions: [{ type: 'drink', volumeMl: 120 }],
    });
    assert.equal(count, 1);

    const refs = await store.getReferences('drink', '又喝了半杯绿茶');
    assert.equal(refs.similar.length, 1);
    assert.equal(refs.similar[0].description, '喝了半杯绿茶');

    const selected = selectReferenceTranslations(
      JSON.parse(readFileSync(historyPath, 'utf8')),
      'drink',
      '完全无关的冰拿铁',
      { minScore: 0.9, maxRecent: 1 },
    );
    assert.equal(selected.similar.length, 0);
    assert.equal(selected.recent.length, 1);

    const schema = buildTranslatorToolSchema(['eat', 'drink']);
    assert.equal(schema.name, TRANSLATOR_TOOL_NAME);
    assert.deepEqual(schema.parameters.properties.actions.items.properties.type.enum, ['eat', 'drink']);

    const sysPrompt = buildTranslatorSystemPrompt({ allowedQuantitativeTypes: ['eat', 'drink'] });
    assert.ok(!sysPrompt.includes('- sex：'));
    const userPrompt = buildTranslatorUserPrompt({
      type: 'drink',
      description: '又喝了半杯绿茶',
      similar: refs.similar,
      retryError: 'missing volumeMl',
    });
    assert.ok(userPrompt.includes('missing volumeMl'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lib/translator/llm translates without submitting to gateway and records history explicitly once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-translator-llm-'));
  try {
    const historyPath = join(dir, 'action-translations.json');
    let submitCalls = 0;
    const fakeGateway = {
      getCapabilities: () => ({ eat: ['stomach'], drink: ['stomach'], exercise: ['metabolism'] }),
      getNsfwActionCategories: () => ({ nsfwSexual: ['sex', 'orgasm'], nsfwLactation: ['express_milk', 'breastfeed'] }),
      submitAction() {
        submitCalls += 1;
        throw new Error('translator must never submit directly to gateway');
      },
    };
    const ctx = {
      get(name) {
        if (name === 'llm') {
          return {
            async *stream() {
              yield {
                type: 'block-end',
                index: 0,
                block: {
                  type: 'tool-call',
                  id: 'tc-1',
                  name: TRANSLATOR_TOOL_NAME,
                  arguments: JSON.stringify({
                    actions: [{ type: 'exercise', intensity: 0.45, durationMin: 18 }],
                  }),
                },
              };
              yield { type: 'finish', reason: { kind: 'stop' } };
            },
          };
        }
        return null;
      },
    };

    assert.deepEqual(
      resolveLlmRoute(ctx, {}, { provider: 'mock', model: 'mock-1' }),
      { provider: 'mock', model: 'mock-1' },
    );

    const translator = createBodyActionTranslator({
      ctx,
      gateway: fakeGateway,
      config: { provider: 'mock', model: 'mock-1' },
      historyPath,
    });

    const result = await translator.translate({
      type: 'exercise',
      description: '在小区里快走了十多分钟',
    }, {});
    assert.equal(result.ok, true);
    assert.deepEqual(result.actions, [{ type: 'exercise', intensity: 0.45, durationMin: 18 }]);
    assert.equal(submitCalls, 0);

    // translate() itself does not persist history
    const refsBefore = await translator.historyStore.getReferences('exercise', '在小区里快走了十多分钟');
    assert.equal(refsBefore.similar.length, 0);
    assert.equal(refsBefore.recent.length, 0);

    // caller commits history once after gateway submission
    const recorded = await translator.recordHistory({
      type: 'exercise',
      description: '在小区里快走了十多分钟',
      actions: result.actions,
      simulatedSeconds: 600,
    });
    assert.equal(recorded, 1);
    const saved = JSON.parse(readFileSync(historyPath, 'utf8'));
    assert.equal(saved.byType.exercise.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
