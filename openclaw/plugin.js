import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startGateway } from '../gateway.js';
import { createManagedBodyRegistry } from '../gateway/body-admin.js';
import { isPlainObject } from '../json-safe.js';
import { resolveBodySpecs } from '../multibody.js';
import { createNotificationPump } from '../notifications.js';
import { createBodyTools, formatBodyFeelingsContext, isWardrobeQuery } from '../tools.js';
import { createOpenClawActionTranslator } from './translator.js';

const DEFAULT_NOTIFICATION_INTERVAL_MS = 1000;
const DEFAULT_BOOT_TIMEOUT_MS = 30_000;
const DEFAULT_AGENT_ID = 'main';
const MAX_SEEN_CUE_MESSAGES = 512;

const NSFW_SEXUAL_CONTEXT_NOTICE = '[亲密能力] 当前身体已开启亲密互动能力（body_act 支持 sex、orgasm，并可用 description 描述行为）。';
const NSFW_LACTATION_CONTEXT_NOTICE = '[泌乳能力] 当前身体已开启泌乳护理能力（body_act 支持 express_milk、breastfeed，并可用 description 描述行为）。';

const SLEEP_CONTEXT_NOTICE = [
  '[睡眠状态行为规则]',
  '你当前正处于睡眠状态，请保持安静，不要主动在对话或群聊中搭话，也不要发起吃喝、运动等日常身体活动。',
  '若在睡眠状态下强行回复文本消息或调用非豁免操作工具，身体将会被自动唤醒并脱离睡眠状态。',
].join(' ');

const SLEEP_EXEMPT_TOOL_NAMES = new Set(['body_state', 'body_bind']);
const TOOL_NAMES = ['body_act', 'body_state', 'body_bind'];
const TOOL_LABELS = {
  body_act: 'Body Action',
  body_state: 'Body State',
  body_bind: 'Body Bind',
};

export function buildOpenClawBodyCognitionPrompt({ autoBindSessionKey = null } = {}) {
  const bindingRule = autoBindSessionKey
    ? '当前会话若已自动绑定虚拟身体，无需重复调用 body_bind；只有在需要查询绑定状态、解绑或切换会话时才调用 body_bind。'
    : '虚拟身体默认不绑定任何会话，也不要主动调用 body_bind 绑定身体；仅当用户明确要求将当前对话绑定到身体时才调用 body_bind。';
  return [
    '【身体认知与纯感觉交互准则】',
    bindingRule,
    '只有当上下文中存在 [身体背景感受] 或当前会话已明确绑定到虚拟身体时，你才以纯主观定性感受体会自身状态（如饥饿、饱腹、口渴、口干、尿意、便意、呼吸顺畅或发闷、心跳起伏、冷暖出汗、肌肉疲乏、发虚头晕、手脚嘴边发麻抽紧或沉重倦怠、困倦与精力起伏、心绪紧绷或舒畅惬意，以及下腹不适与经期感受）。',
    '严禁在任何回复中凭空编造、扮演或输出具体生理数值、百分比、体积或计量单位（例如体温、心率、血压、毫升、千卡、毫克或分钟数）。',
    '在已绑定状态下，需要细致体会某处或全身状态时调用 body_state；要通过进食、喝水、运动、排尿、排便、中止运动（stop_exercise）、入睡（sleep）或醒来（wake_up）等行为回应身体需求时调用 body_act，并对吃喝/运动用 description 如实描述自然行为（如“吃了一口米饭”“慢跑一会”），无需自己估算或填入热量、毫升数与强度数字；进食或喝水后若返回定性味道与口感反馈（tasteFeedback），请直接以当下的感官体验自然回应。',
    '收到标记为 [身体通知 / body-notify] 的系统消息时，那是你自身身体传来的真实体感信号，而不是外界用户在说话，请直接当作自己的切身感受，以第一人称自然回应。',
  ].join('\n');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function resolveSessionId(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  if (isNonEmptyString(ctx.sessionKey)) return ctx.sessionKey.trim();
  if (isNonEmptyString(ctx.sessionId)) return ctx.sessionId.trim();
  return null;
}

export function extractAgentIdFromSessionKey(sessionKey, fallback = DEFAULT_AGENT_ID) {
  if (typeof sessionKey === 'string') {
    const match = /^agent:([^:]+):/.exec(sessionKey.trim());
    if (match?.[1]) return match[1];
  }
  return fallback;
}

function isSleepExemptTool(toolName, params) {
  if (SLEEP_EXEMPT_TOOL_NAMES.has(toolName)) return true;
  if (toolName === 'body_act') {
    const actionType = params?.type ?? params?.action;
    if (actionType === 'sleep' || actionType === 'wake_up' || isWardrobeQuery(actionType, params?.op)) return true;
  }
  return false;
}

function hasAssistantText(event) {
  if (!event || typeof event !== 'object') return false;
  if (Array.isArray(event.assistantTexts)) {
    return event.assistantTexts.some((item) => typeof item === 'string' && item.trim() !== '');
  }
  if (typeof event.text === 'string' && event.text.trim() !== '') return true;
  return false;
}

function resolvePositiveInt(value, fallback, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new TypeError(`${name} must be a positive integer`);
  }
  return parsed;
}

function resolveStatePath(api, config) {
  if (isNonEmptyString(config?.statePath)) {
    return typeof api?.resolvePath === 'function'
      ? api.resolvePath(config.statePath.trim())
      : config.statePath.trim();
  }
  const stateDir = api?.runtime?.state?.resolveStateDir?.();
  if (isNonEmptyString(stateDir)) {
    return join(stateDir.trim(), 'dsh-body', 'body-state.json');
  }
  throw new Error('dsh-body OpenClaw plugin requires statePath or api.runtime.state.resolveStateDir()');
}

function resolveOptionalPath(api, value) {
  if (!isNonEmptyString(value)) return undefined;
  return typeof api?.resolvePath === 'function' ? api.resolvePath(value.trim()) : value.trim();
}

function materializeSchema(value) {
  if (Array.isArray(value)) return value.map((item) => materializeSchema(item));
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value)) {
      result[key] = materializeSchema(value[key]);
    }
    return result;
  }
  return value;
}

function toToolResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    details: payload,
  };
}

function extractBodyMessageText(message) {
  if (typeof message === 'string') return message;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n');
  }
  return '';
}

function formatBodyNotifyEventText(message) {
  const text = extractBodyMessageText(message).trim();
  return `[身体通知 / body-notify] ${text}`;
}

async function awaitBodyReady(entry, timeoutMs) {
  let timer;
  try {
    const info = await Promise.race([
      Promise.resolve(entry.gateway.ready),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Body "${entry.id}" boot timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (!info) {
      throw new Error(`Body "${entry.id}" stopped before becoming ready`);
    }
    return { ok: true, entry, info };
  } catch (error) {
    try {
      await entry.gateway.stop?.();
    } catch {
      // 忽略启动失败身体自身的退出清理异常
    }
    return { ok: false, entry, error };
  } finally {
    clearTimeout(timer);
  }
}

function buildFallbackToolStubs() {
  return [
    {
      name: 'body_act',
      label: TOOL_LABELS.body_act,
      description: 'Submit a body action to the virtual body Gateway (unavailable while body gateway is stopped).',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          description: { type: 'string' },
        },
        required: ['type'],
        additionalProperties: true,
      },
      async execute() {
        return toToolResult({
          ok: false,
          statusCode: 503,
          receipt: { error: 'Body gateway is not running' },
        });
      },
    },
    {
      name: 'body_state',
      label: TOOL_LABELS.body_state,
      description: 'Sense your current subjective qualitative bodily feelings without raw numbers or measurements.',
      parameters: {
        type: 'object',
        properties: {
          part: { type: 'string' },
          focus: { type: 'string' },
        },
        additionalProperties: false,
      },
      async execute() {
        return toToolResult({
          status: 'paused',
          focus: 'all',
          feelings: null,
          summary: '虚拟身体服务尚未启动，暂时无法感知身体状态。',
        });
      },
    },
    {
      name: 'body_bind',
      label: TOOL_LABELS.body_bind,
      description: 'Bind, unbind, or check the binding status of the virtual body for this session.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['bind', 'unbind', 'status'] },
          sessionId: { type: 'string' },
        },
        additionalProperties: false,
      },
      async execute() {
        return toToolResult({
          ok: false,
          bound: false,
          dormant: true,
          active: false,
          nsfw: false,
          boundSessionId: null,
          error: 'Body gateway is not running',
        });
      },
    },
  ];
}

export function createOpenClawBodyPlugin({
  startGatewayImpl = startGateway,
  autoTick = true,
} = {}) {
  return {
    id: 'dsh-body',
    name: 'DSH Virtual Body',
    description: 'Virtual body physiological simulation gateway, qualitative sensation tools, sleep guards, and bodily notifications for OpenClaw.',
    register(api) {
      const config = isPlainObject(api.pluginConfig) ? api.pluginConfig : {};
      const logger = api.logger ?? console;
      const defaultAgentId = isNonEmptyString(config.defaultAgentId)
        ? config.defaultAgentId.trim()
        : DEFAULT_AGENT_ID;
      const autoBindSessionKey = isNonEmptyString(config.autoBindSessionKey)
        ? config.autoBindSessionKey.trim()
        : null;
      const promptInjectionMode = config.promptInjectionMode === 'systemContext'
        ? 'systemContext'
        : 'prependContext';
      const translatorConfig = isPlainObject(config.translator) ? config.translator : {};

      const runtimeState = {
        registry: null,
        gateway: null,
        pumps: [],
        timer: null,
        toolsByGateway: new WeakMap(),
        translatorsByGateway: new WeakMap(),
        wakeStateByGateway: new WeakMap(),
        seenCueMessages: new Set(),
      };

      function getTranslatorForGateway(targetGateway) {
        if (!runtimeState.translatorsByGateway.has(targetGateway)) {
          runtimeState.translatorsByGateway.set(targetGateway, createOpenClawActionTranslator({
            api,
            gateway: targetGateway,
            config: translatorConfig,
            defaultAgentId,
          }));
        }
        return runtimeState.translatorsByGateway.get(targetGateway);
      }

      function getBodyToolsForGateway(targetGateway) {
        if (!runtimeState.toolsByGateway.has(targetGateway)) {
          const translator = typeof targetGateway.getStatePath === 'function'
            ? getTranslatorForGateway(targetGateway)
            : {
              async translate(request, exec) {
                const scoped = typeof targetGateway.gatewayForSession === 'function' && exec?.sessionId
                  ? (targetGateway.gatewayForSession(exec.sessionId) ?? targetGateway)
                  : targetGateway;
                return getTranslatorForGateway(scoped).translate(request, exec);
              },
              async recordHistory(entry) {
                return getTranslatorForGateway(targetGateway).recordHistory(entry);
              },
            };
          runtimeState.toolsByGateway.set(
            targetGateway,
            createBodyTools(targetGateway, { translator }),
          );
        }
        return runtimeState.toolsByGateway.get(targetGateway);
      }

      function findBoundGateway(sessionId) {
        const gateway = runtimeState.gateway;
        if (!gateway || typeof sessionId !== 'string' || !sessionId) return null;
        const scoped = typeof gateway.gatewayForSession === 'function'
          ? gateway.gatewayForSession(sessionId)
          : gateway;
        return scoped?.getBoundSessionId?.() === sessionId ? scoped : null;
      }

      function isBoundSleepingSession(sessionId) {
        const scoped = findBoundGateway(sessionId);
        if (!scoped) return false;
        const health = scoped.getHealth?.();
        const boundSessionId = scoped.getBoundSessionId?.() ?? health?.boundSessionId ?? null;
        if (!health?.active || scoped.isDormant?.() || !boundSessionId || sessionId !== boundSessionId) {
          return false;
        }
        return scoped.getState?.()?.parts?.sleep?.sleeping === true;
      }

      function getWakeState(scoped) {
        let state = runtimeState.wakeStateByGateway.get(scoped);
        if (!state) {
          state = { inFlight: false, lastActionId: null, lastSessionId: null, lastSimSec: null };
          runtimeState.wakeStateByGateway.set(scoped, state);
        }
        return state;
      }

      async function wakeBoundSession(sessionId, reason) {
        if (!isBoundSleepingSession(sessionId)) return;
        const scoped = findBoundGateway(sessionId);
        if (!scoped || typeof scoped.submitAction !== 'function') return;
        const state = getWakeState(scoped);
        if (state.inFlight) return;
        if (state.lastActionId && typeof scoped.getAction === 'function') {
          const existing = scoped.getAction(state.lastActionId);
          if (existing?.status === 'queued') return;
        } else {
          const currentSimSec = scoped.getState?.()?.simulatedSeconds ?? null;
          if (state.lastSessionId === sessionId && currentSimSec !== null && currentSimSec === state.lastSimSec) {
            return;
          }
        }
        state.inFlight = true;
        try {
          const actionId = randomUUID();
          const simSec = scoped.getState?.()?.simulatedSeconds ?? null;
          const receipt = await scoped.submitAction({
            id: actionId,
            type: 'wake_up',
            sessionId,
            reason,
          });
          if (receipt?.statusCode === 202 || receipt?.body?.status === 'queued') {
            state.lastActionId = actionId;
            state.lastSessionId = sessionId;
            state.lastSimSec = simSec;
          }
        } finally {
          state.inFlight = false;
        }
      }

      function rememberCueKey(key) {
        if (runtimeState.seenCueMessages.has(key)) return false;
        runtimeState.seenCueMessages.add(key);
        if (runtimeState.seenCueMessages.size > MAX_SEEN_CUE_MESSAGES) {
          const oldest = runtimeState.seenCueMessages.values().next().value;
          runtimeState.seenCueMessages.delete(oldest);
        }
        return true;
      }

      function createOpenClawSessionAgent(sessionKey, pumpRef) {
        const system = api?.runtime?.system;
        if (!system) return undefined;
        const agentId = extractAgentIdFromSessionKey(sessionKey, defaultAgentId);

        return {
          async inject(message) {
            if (typeof system.enqueueSystemEvent !== 'function') {
              throw new Error('OpenClaw runtime.system.enqueueSystemEvent is unavailable');
            }
            const text = formatBodyNotifyEventText(message);
            const accepted = system.enqueueSystemEvent(text, {
              sessionKey,
              agentId,
              contextKey: 'dsh-body:notify',
            });
            if (!accepted) {
              throw new Error(`enqueueSystemEvent did not accept notification for ${sessionKey}`);
            }
            pumpRef.current?.handleInboxInserted?.({ message });
          },

          async followup(message) {
            const text = formatBodyNotifyEventText(message);
            if (typeof system.enqueueSessionEvent === 'function') {
              const receipt = system.enqueueSessionEvent(text, {
                agentId,
                sessionKey,
                contextKey: 'dsh-body:wake',
              });
              const accepted = await receipt?.accepted;
              if (!accepted?.ok) {
                throw new Error(accepted?.error || `enqueueSessionEvent rejected for ${sessionKey}`);
              }
              pumpRef.current?.handleInboxInserted?.({ message });
              return;
            }
            if (typeof system.enqueueSystemEvent === 'function') {
              const accepted = system.enqueueSystemEvent(text, {
                sessionKey,
                agentId,
                contextKey: 'dsh-body:wake',
              });
              if (!accepted) {
                throw new Error(`Fallback enqueueSystemEvent did not accept wake notification for ${sessionKey}`);
              }
              pumpRef.current?.handleInboxInserted?.({ message });
              return;
            }
            throw new Error('OpenClaw runtime.system wake delivery is unavailable');
          },
        };
      }

      function buildPumps(entriesList) {
        return entriesList.map((entry) => {
          const pumpRef = { current: null };
          const pump = createNotificationPump({
            gateway: entry.gateway,
            logger,
            agentFor(sessionId) {
              if (entry.gateway.getBoundSessionId?.() !== sessionId) return undefined;
              return createOpenClawSessionAgent(sessionId, pumpRef);
            },
          });
          pumpRef.current = pump;
          return pump;
        });
      }

      async function runAllPumps() {
        await Promise.allSettled(
          runtimeState.pumps.map((pump) => pump.run().catch((error) => {
            logger.error?.('[dsh-body] Failed to deliver body notifications', error);
          })),
        );
      }

      api.registerTool((toolCtx) => {
        const gateway = runtimeState.gateway;
        if (!gateway) return buildFallbackToolStubs();
        const sessionId = resolveSessionId(toolCtx);
        const agentId = isNonEmptyString(toolCtx?.agentId)
          ? toolCtx.agentId.trim()
          : extractAgentIdFromSessionKey(sessionId, defaultAgentId);

        // 若多体路由已明确映射到单个身体，优先用该身体做工具 schema 展开与翻译历史归属
        const scopedGateway = sessionId && typeof gateway.gatewayForSession === 'function'
          ? (gateway.gatewayForSession(sessionId) ?? gateway)
          : gateway;
        const tools = getBodyToolsForGateway(scopedGateway);

        return TOOL_NAMES.map((toolName) => {
          const raw = tools[toolName];
          return {
            name: raw.name,
            label: TOOL_LABELS[toolName] ?? raw.name,
            description: raw.description,
            parameters: materializeSchema(raw.parameters),
            async execute(toolCallId, params, signal) {
              const result = await raw.execute(params ?? {}, {
                sessionId,
                callId: toolCallId,
                signal,
                agentId,
              });
              return toToolResult(result);
            },
          };
        });
      }, { names: TOOL_NAMES });

      if (api.registrationMode && api.registrationMode !== 'full') {
        return;
      }

      api.on('before_prompt_build', async (event, ctx) => {
        const sessionId = resolveSessionId(ctx);
        const scoped = findBoundGateway(sessionId);

        if (scoped && isNonEmptyString(event?.currentUserMessage)) {
          const messageId = isNonEmptyString(event.currentUserMessageId)
            ? event.currentUserMessageId.trim()
            : `prompt:${sessionId}:${event.currentUserMessage}`;
          if (rememberCueKey(`${sessionId}\0${messageId}`)) {
            try {
              scoped.recordSexualCue?.({
                sessionId,
                messageId,
                text: event.currentUserMessage,
              });
            } catch (error) {
              logger.error?.('[dsh-body] Failed to record body keyword cue', error);
            }
          }
        }

        const cognitionPrompt = buildOpenClawBodyCognitionPrompt({ autoBindSessionKey });
        const dynamicParts = [];
        if (scoped) {
          try {
            const health = scoped.getHealth?.();
            const boundSessionId = scoped.getBoundSessionId?.() ?? health?.boundSessionId ?? null;
            if (health?.active && !scoped.isDormant?.() && boundSessionId && sessionId === boundSessionId) {
              const snapshot = scoped.getState();
              const scopedNsfwSexual = Boolean(
                scoped.getNsfwSexual?.() ?? scoped.getNsfw?.() ?? health?.nsfw,
              );
              const scopedNsfwLactation = Boolean(
                scoped.getNsfwLactation?.() ?? scoped.getNsfw?.() ?? health?.nsfw,
              );
              const base = formatBodyFeelingsContext(snapshot, {
                nsfw: scopedNsfwSexual || scopedNsfwLactation,
                nsfwSexual: scopedNsfwSexual,
                nsfwLactation: scopedNsfwLactation,
                dormant: false,
                active: true,
              });
              if (base) dynamicParts.push(base);
              if (scopedNsfwSexual) dynamicParts.push(NSFW_SEXUAL_CONTEXT_NOTICE);
              if (scopedNsfwLactation) dynamicParts.push(NSFW_LACTATION_CONTEXT_NOTICE);
              if (snapshot?.parts?.sleep?.sleeping === true) dynamicParts.push(SLEEP_CONTEXT_NOTICE);
            }
          } catch (error) {
            logger.error?.('[dsh-body] Failed to format body feelings context', error);
          }
        }

        if (promptInjectionMode === 'systemContext') {
          return {
            appendSystemContext: cognitionPrompt,
            ...(dynamicParts.length > 0 ? { prependContext: dynamicParts.join('\n') } : {}),
          };
        }

        const combined = [cognitionPrompt, ...dynamicParts].join('\n\n');
        return { prependContext: combined };
      });

      api.on('before_tool_call', async (event, ctx) => {
        const sessionId = resolveSessionId(ctx);
        if (!sessionId) return;
        const toolName = event?.toolName ?? ctx?.toolName;
        if (isBoundSleepingSession(sessionId) && !isSleepExemptTool(toolName, event?.params)) {
          wakeBoundSession(sessionId, 'action').catch((error) => {
            logger.error?.('[dsh-body] Failed to wake sleeping body on tool call', error);
          });
        }
      });

      api.on('llm_output', async (event, ctx) => {
        const sessionId = resolveSessionId(ctx);
        if (!sessionId) return;
        if (!isBoundSleepingSession(sessionId)) return;
        if (!hasAssistantText(event)) return;
        wakeBoundSession(sessionId, 'speech').catch((error) => {
          logger.error?.('[dsh-body] Failed to wake sleeping body on assistant speech', error);
        });
      });

      api.registerService({
        id: 'dsh-body-gateway',
        async start() {
          if (runtimeState.registry) return;
          const resolvedStatePath = resolveStatePath(api, config);
          const resolvedManifestPath = resolveOptionalPath(api, config.manifestPath);
          const resolvedPort = config.port === undefined || config.port === '' ? undefined : Number(config.port);
          const resolvedBootTimeoutMs = resolvePositiveInt(config.bootTimeoutMs, DEFAULT_BOOT_TIMEOUT_MS, 'bootTimeoutMs');
          const notificationIntervalMs = resolvePositiveInt(
            config.notificationIntervalMs,
            DEFAULT_NOTIFICATION_INTERVAL_MS,
            'notificationIntervalMs',
          );

          const { defaultId, hasBodiesConfig, sessions, specs } = resolveBodySpecs({
            resolvedStatePath,
            resolvedPort,
            manifestPath: resolvedManifestPath,
            nsfw: config.nsfw,
            nsfwSexual: config.nsfwSexual,
            nsfwLactation: config.nsfwLactation,
          });
          if (specs.length > 1 && isNonEmptyString(translatorConfig.historyPath)) {
            throw new Error('translator.historyPath is only supported with a single body; multiple bodies use their own history paths');
          }

          const startedEntries = [];
          const startFailures = [];
          let coordinateBodyBind;
          for (const spec of specs) {
            try {
              startedEntries.push({
                id: spec.id,
                gateway: startGatewayImpl({
                  bodyId: spec.id,
                  host: { platform: 'openclaw', label: 'OpenClaw' },
                  manifestPath: spec.manifestPath,
                  statePath: spec.statePath,
                  port: spec.port,
                  requireBinding: true,
                  autoTick,
                  defaultNsfw: spec.nsfw,
                  defaultNsfwSexual: spec.nsfwSexual,
                  defaultNsfwLactation: spec.nsfwLactation,
                  legacyStatePath: null,
                  coordinateBind(sessionId, bind) {
                    if (!coordinateBodyBind) {
                      const error = new Error('Body bindings are still starting');
                      error.statusCode = 503;
                      throw error;
                    }
                    return coordinateBodyBind(spec.id, sessionId, bind);
                  },
                }),
              });
            } catch (error) {
              startFailures.push({ id: spec.id, error });
              logger.warn?.(`[dsh-body] Body "${spec.id}" failed to start: ${error instanceof Error ? error.message : String(error)}`);
            }
          }

          const readinessResults = await Promise.all(
            startedEntries.map((entry) => awaitBodyReady(entry, resolvedBootTimeoutMs)),
          );
          const readyEntries = [];
          for (const result of readinessResults) {
            if (result.ok) {
              readyEntries.push(result.entry);
            } else {
              startFailures.push({ id: result.entry.id, error: result.error });
              logger.warn?.(
                `[dsh-body] Body "${result.entry.id}" failed readiness: ${result.error instanceof Error ? result.error.message : String(result.error)}`,
              );
            }
          }
          if (readyEntries.length === 0) {
            throw startFailures[0]?.error ?? new Error('No body gateways became ready');
          }

          const registry = createManagedBodyRegistry({
            entries: readyEntries,
            specs,
            rootStatePath: resolvedStatePath,
            defaultId,
            hasBodiesConfig,
            sessions,
            host: { platform: 'openclaw', label: 'OpenClaw' },
            requireBinding: true,
            autoTick,
            onFacadeChanged(_nextFacade, nextEntries) {
              runtimeState.pumps = buildPumps(nextEntries);
            },
          });
          const gateway = registry.facade;

          const claimedSessions = new Map();
          for (const entry of readyEntries) {
            const initialBoundId = entry.gateway.getBoundSessionId?.();
            if (!initialBoundId) continue;
            const mappedTarget = gateway.resolveSessionTarget?.(initialBoundId);
            const conflictsExplicitMapping = mappedTarget?.explicitlyMapped && mappedTarget.id !== entry.id;
            const duplicateOwner = claimedSessions.has(initialBoundId);
            if (conflictsExplicitMapping || duplicateOwner) {
              await entry.gateway.unbindSession(initialBoundId);
            } else {
              claimedSessions.set(initialBoundId, entry.id);
            }
          }
          coordinateBodyBind = (...args) => gateway.coordinateBodyBind(...args);

          if (autoBindSessionKey) {
            const autoTarget = typeof gateway.gatewayForSession === 'function'
              ? gateway.gatewayForSession(autoBindSessionKey)
              : gateway;
            if (autoTarget) {
              const existingBound = autoTarget.getBoundSessionId?.();
              if (!existingBound) {
                await autoTarget.bindSession(autoBindSessionKey);
                logger.info?.(`[dsh-body] Auto-bound body "${autoTarget.getHealth?.()?.bodyId ?? defaultId}" to session "${autoBindSessionKey}"`);
              } else if (existingBound !== autoBindSessionKey) {
                logger.info?.(`[dsh-body] Skipping autoBindSessionKey "${autoBindSessionKey}"; body already bound to "${existingBound}"`);
              }
            }
          }

          runtimeState.registry = registry;
          runtimeState.gateway = gateway;
          runtimeState.pumps = buildPumps(registry.getEntries());

          const timer = setInterval(() => {
            runAllPumps().catch((error) => {
              logger.error?.('[dsh-body] Notification pump tick error', error);
            });
          }, notificationIntervalMs);
          timer.unref?.();
          runtimeState.timer = timer;

          runAllPumps().catch((error) => {
            logger.error?.('[dsh-body] Initial notification pump error', error);
          });

          const readyPorts = readyEntries.map((entry) => `${entry.id}@127.0.0.1:${entry.gateway.port}`).join(', ');
          logger.info?.(`[dsh-body] Virtual body gateway ready (${readyPorts})`);
        },

        async stop() {
          if (runtimeState.timer) {
            clearInterval(runtimeState.timer);
            runtimeState.timer = null;
          }
          const registry = runtimeState.registry;
          runtimeState.registry = null;
          runtimeState.gateway = null;
          runtimeState.pumps = [];
          if (registry) {
            await registry.stop();
          }
        },
      });
    },
  };
}
