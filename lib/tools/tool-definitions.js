/*
 * DSH 会话工具定义与注册模块：
 * 保持 body_act 动态 schema getter 与工具顺序（body_act, body_state, body_bind, body_intake）。
 */
import { exerciseKinds, mealKinds } from '../../action-translator.js';
import {
  createToolRuntime,
  getAllowedActionTypes,
  getHintFlags,
  renderJson,
} from './tool-runtime.js';

export function createBodyTools(gateway, options = {}) {
  const runtime = createToolRuntime(gateway, options);

  const typeProperty = { type: 'string' };
  Object.defineProperty(typeProperty, 'enum', {
    enumerable: true,
    configurable: true,
    get() {
      return getAllowedActionTypes(gateway);
    },
  });

  const durationMinProperty = { type: 'number' };
  Object.defineProperty(durationMinProperty, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      const hints = getHintFlags(gateway);
      const kinds = hints.sexual && hints.lactation
        ? 'exercise, sex, express_milk, or breastfeed'
        : hints.sexual
          ? 'exercise or sex'
          : hints.lactation
            ? 'exercise, express_milk, or breastfeed'
            : 'exercise';
      return `Optional explicit override: ${kinds} duration in minutes; intake duration otherwise. Omit when passing description.`;
    },
  });

  const intensityProperty = { type: 'number' };
  Object.defineProperty(intensityProperty, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      return getHintFlags(gateway).sexual
        ? 'Optional explicit override: relative exercise or sex intensity, greater than 0 and at most 1. Omit when passing description.'
        : 'Optional explicit override: relative exercise intensity, greater than 0 and at most 1. Omit when passing description.';
    },
  });

  const bodyAct = {
    name: 'body_act',
    parameters: {
      type: 'object',
      properties: {
        type: typeProperty,
        description: {
          type: 'string',
          description: 'Natural-language description of what you eat, drink, exercise, or do '
            + '(e.g. "吃了一口米饭配红烧肉", "喝了两口温水", "慢跑了二十分钟"). '
            + 'For quantitative actions, pass this qualitative description and omit numeric fields unless exact values are explicitly known.',
        },
        volumeMl: {
          type: 'number',
          description: 'Optional explicit override: intake volume in milliliters. Omit when passing description.',
        },
        energyKcal: {
          type: 'number',
          description: 'Optional explicit override: intake energy in kilocalories. Omit when passing description.',
        },
        carbohydrateG: {
          type: 'number',
          description: 'Optional explicit override: digestible carbohydrate intake in grams, as glucose equivalents; omit when unknown or passing description.',
        },
        fatG: {
          type: 'number',
          description: 'Optional known dietary long-chain fat in grams for eat/drink. Omit if unknown; use 0 only when known fat-free. Included in, not added to, any stated total energy.',
        },
        mealKind: {
          type: 'string',
          enum: mealKinds,
          description: 'Optional explicit override for eat meal texture (liquid, solid, or mixed); omit when passing description.',
        },
        durationMin: durationMinProperty,
        exerciseKind: {
          type: 'string',
          enum: exerciseKinds,
          description: 'Optional explicit override for exercise: aerobic, resistance, mixed, or unspecified (unknown type). Omit when passing description or for non-exercise actions.',
        },
        intensity: intensityProperty,
        exertion: {
          type: 'number',
          description: 'Optional explicit override for sex: whole-body skeletal-muscle exertion in [0, 1]. Omit when passing description.',
        },
        continueStimulation: {
          type: 'boolean',
          description: 'Optional boolean for orgasm: true to keep ongoing sex stimulation running after climax instead of ending it.',
        },
        bilateral: {
          type: 'boolean',
          description: 'Optional explicit override for express_milk or breastfeed: true when both breasts are stimulated; omit when passing description.',
        },
        reason: {
          type: 'string',
          description: "Optional string for wake_up: 'speech' when speech output woke the body, 'action' when some action did. Only meaningful on a transition out of sleep: 'speech' is then recorded as the wakeEvent unless startle also fires, and anything else counts as 'action'.",
        },
        startle: {
          type: 'boolean',
          description: 'Optional boolean for wake_up: true forces the startle wake path when waking from sleep, overriding any same-round sleep action and the reason field (sympathetic surge, wakeEvent startle). No effect while already awake.',
        },
      },
      required: ['type'],
      additionalProperties: true,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          statusCode: { type: 'number' },
          receipt: { type: 'object' },
          tasteFeedback: { type: 'string' },
        },
        required: ['ok', 'statusCode', 'receipt'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    execute: runtime.executeBodyAct,
  };

  Object.defineProperty(bodyAct, 'description', {
    enumerable: true,
    configurable: true,
    get() {
      const allowed = getAllowedActionTypes(gateway).join(', ');
      const hints = getHintFlags(gateway);
      const translatableHint = hints.sexual && hints.lactation
        ? 'eat, drink, exercise, sex, express_milk, or breastfeed'
        : hints.sexual
          ? 'eat, drink, exercise, or sex'
          : hints.lactation
            ? 'eat, drink, exercise, express_milk, or breastfeed'
            : 'eat, drink, or exercise';
      return `Submit a body action (${allowed}) to the Gateway. `
        + `For ${translatableHint}, pass natural-language description and omit physiology numbers unless exact measurements are known; `
        + 'the background translator converts description into structured parameters using this body\'s recent references. '
        + 'Also supports any additional declared organ actions from gateway capabilities. '
        + 'For set_environment or wardrobe, use op:"describe" (optional name) or op:"inspect". Wardrobe also supports look, touch and smell on an instanceId, and self_touch on a body zone. '
        + 'A 202 queued receipt only means the action is queued; it takes effect in a later heartbeat, '
        + 'so read body_state afterwards. Retrying the same session and tool call reuses the same action id.';
    },
  });

  const bodyState = {
    name: 'body_state',
    description: 'Sense your current subjective qualitative bodily feelings without raw numbers or measurements. '
      + 'Pass part or focus (such as all, hunger, thirst, urinary, bowel, respiration, circulation, '
      + 'temperature, clothing, shower, bed, ac, sleep, activity, fatigue, body, condition, metabolism, stress, pain, discomfort, reproductive, or a body part id) '
      + 'to focus on one sensation area, or omit it to sense the whole body. '
      + 'Focused body or condition queries return only zero-digit directional feelings (body-shape change, strength, endurance, and recovery); they stay out of the all summary. '
      + 'Metabolism focus can add zero-digit energy-tone phrases when the energy-tone readout leaves its neutral band, and temperature focus can add zero-digit warmth-seeking or cooling-seeking motivation phrases when those readouts cross their thresholds; both stay neutral by default and never auto-dress, adjust the environment, act, or notify. '
      + 'Default summary briefly includes currently worn clothes, ongoing shower, in-bed/duvet status, and active AC when present. Actions still queued with 202 take effect in a later heartbeat.',
    parameters: {
      type: 'object',
      properties: {
        part: {
          type: 'string',
          description: 'Optional sensation area or part id, for example all, hunger, thirst, bladder, sleep, body, or condition.',
        },
        focus: {
          type: 'string',
          description: 'Alias of part: optional sensation area or part id.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['active', 'sleeping', 'dormant', 'paused'] },
          focus: { type: 'string' },
          feelings: {
            oneOf: [
              {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    area: { type: 'string' },
                    level: { type: 'string', enum: ['steady', 'mild', 'marked', 'strong', 'urgent'] },
                    feeling: { type: 'string' },
                  },
                  required: ['area', 'level', 'feeling'],
                  additionalProperties: false,
                },
              },
              { type: 'null' },
            ],
          },
          summary: { type: 'string' },
          wearing: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['status', 'focus', 'feelings', 'summary'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    execute: runtime.executeBodyState,
  };

  const bodyBind = {
    name: 'body_bind',
    description: 'Bind, unbind, or inspect the conversation session attached to this body. '
      + 'Sessions stay unbound by default; do not call body_bind proactively unless the user explicitly asks to bind.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['bind', 'unbind', 'status'],
          description: "Operation to perform: 'bind' (default), 'unbind', or 'status'.",
        },
        sessionId: {
          type: 'string',
          description: 'Optional session id; must match the current tool context session id when present.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          bound: { type: 'boolean' },
          dormant: { type: 'boolean' },
          active: { type: 'boolean' },
          nsfw: { type: 'boolean' },
          nsfwSexual: { type: 'boolean' },
          nsfwLactation: { type: 'boolean' },
          boundSessionId: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          error: { type: 'string' },
          feeling: { type: 'string' },
        },
        required: ['ok', 'bound', 'dormant', 'active', 'nsfw', 'boundSessionId'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    execute: runtime.executeBodyBind,
  };

  // Progressive-disclosure read-only entry for versioned food/meal presets and intake helpers.
  // DSH ctx.tools.register does not support deferred/lazy tool loading, so default exposure stays minimal.
  const bodyIntake = {
    name: 'body_intake',
    description: 'Read-only discovery and lookup for versioned food/meal presets and intake helpers. '
      + 'Omit name to list helper names; pass name for parameters and one example; '
      + 'pass action="invoke" with name and input for read-only lookup. Submit intake via body_act.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'describe', 'invoke'],
          description: 'list (default without name), describe (default with name), or invoke (read-only helper call).',
        },
        name: {
          type: 'string',
          description: 'Intake helper function name to inspect or invoke.',
        },
        query: {
          type: 'string',
          description: 'Optional keyword filter when listing helpers.',
        },
        input: {
          type: 'object',
          description: 'Arguments for read-only invoke.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          statusCode: { type: 'number' },
          catalogVersion: { type: 'string' },
          name: { type: 'string' },
          summary: { type: 'string' },
          readOnly: { type: 'boolean' },
          executeVia: { type: 'string' },
          parameters: { type: 'object' },
          example: { type: 'object' },
          functions: { type: 'array' },
          result: { type: 'object' },
          error: { type: 'string' },
          unknownFunction: { type: 'string' },
          availableFunctions: { type: 'array', items: { type: 'string' } },
        },
        required: ['ok', 'statusCode'],
        additionalProperties: false,
      },
      render: renderJson,
    },
    execute: runtime.executeBodyIntake,
  };

  return {
    body_act: bodyAct,
    body_state: bodyState,
    body_bind: bodyBind,
    body_intake: bodyIntake,
  };
}

export function registerBodyTools(ctx, gateway, options = {}) {
  const tools = createBodyTools(gateway, { ...options, ctx });
  for (const definition of Object.values(tools)) {
    ctx.effect(() => ctx.tools.register(definition));
  }
  return tools;
}
