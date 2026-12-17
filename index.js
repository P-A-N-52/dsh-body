import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { startGateway } from './gateway.js';
import { createManagedBodyRegistry, syncSpecConfigBeforeBoot } from './gateway/body-admin.js';
import { createBodyViewService, createViewRpcDispatcher } from './gateway/view-service.js';
import { createBodyHotReloader } from './gateway/watcher.js';
import { resolveBodySpecs } from './multibody.js';
import { createNotificationPump } from './notifications.js';
import { formatBodyFeelingsContext, isWardrobeQuery, readRetiredPartIds, registerBodyTools } from './tools.js';

export const name = 'dsh-body';
export const inject = ['tools', 'agents'];

const defaultNotificationIntervalMs = 1000;
const defaultBootTimeoutMs = 30_000;
const defaultGatewayPort = 3210;
const PENDING_SHUTDOWNS_KEY = Symbol.for('dsh-body.pendingShutdowns');
const pendingShutdowns = globalThis[PENDING_SHUTDOWNS_KEY] ?? (globalThis[PENDING_SHUTDOWNS_KEY] = new Set());

function normalizeStateKey(statePath) {
  return `state:${resolve(statePath)}`;
}

function effectiveFixedPort(port) {
  if (port === 0) return null;
  if (Number.isInteger(port) && port > 0) return port;
  const envPort = process.env.DSH_BODY_PORT;
  if (envPort !== undefined && envPort !== '') {
    const parsed = Number(envPort);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
    if (parsed === 0) return null;
  }
  return defaultGatewayPort;
}

function buildClaimKeys({ rootStatePath, specs = [], entries = [] }) {
  const keys = new Set();
  if (rootStatePath) keys.add(normalizeStateKey(rootStatePath));
  for (const spec of specs) {
    if (spec?.statePath) keys.add(normalizeStateKey(spec.statePath));
    const fixedPort = effectiveFixedPort(spec?.port);
    if (fixedPort !== null) keys.add(`port:${fixedPort}`);
  }
  for (const entry of entries) {
    const sp = entry?.gateway?.getStatePath?.();
    if (sp) keys.add(normalizeStateKey(sp));
    const livePort = entry?.gateway?.port;
    if (Number.isInteger(livePort) && livePort > 0) keys.add(`port:${livePort}`);
  }
  return keys;
}

function hasKeyOverlap(left, right) {
  for (const key of left) {
    if (right.has(key)) return true;
  }
  return false;
}

async function waitForConflictingShutdowns(claimKeys) {
  while (true) {
    const blocking = [];
    for (const record of pendingShutdowns) {
      if (hasKeyOverlap(claimKeys, record.keys)) {
        blocking.push(record.promise);
      }
    }
    if (blocking.length === 0) return;
    await Promise.allSettled(blocking);
  }
}

function resolveNotificationIntervalMs(value) {
  if (value === undefined || value === null || value === '') return defaultNotificationIntervalMs;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new TypeError('notificationIntervalMs must be a positive integer');
  }
  return parsed;
}

function resolveWatchOptions(rawWatch) {
  const value = rawWatch === undefined ? process.env.DSH_BODY_WATCH : rawWatch;
  if (value === true || value === '1' || value === 'true') {
    return { enabled: true };
  }
  if (value && typeof value === 'object') {
    if (value.enabled === false) return { enabled: false };
    return {
      enabled: true,
      debounceMs: value.debounceMs,
      refreshParameters: value.refreshParameters === true,
    };
  }
  return { enabled: false };
}

function buildBodyCognitionPrompt() {
  const lines = [
    '【身体认知与纯感觉交互准则】',
    '虚拟身体默认不绑定任何会话，也不要主动调用 body_bind 绑定身体；仅当用户明确要求将当前对话绑定到身体时才调用 body_bind。',
    '只有当上下文中存在 [身体背景感受] 或当前会话已明确绑定到虚拟身体时，你才以纯主观定性感受体会自身状态（如饥饿、饱腹、口渴、口干、尿意、便意、呼吸顺畅或发闷、心跳起伏、冷暖出汗、肌肉疲乏、发虚头晕、手脚嘴边发麻抽紧或沉重倦怠、困倦与精力起伏、心绪紧绷或舒畅惬意，以及下腹不适与经期感受）。',
    '严禁在任何回复中凭空编造、扮演或输出具体生理数值、百分比、体积或计量单位（例如体温、心率、血压、毫升、千卡、毫克或分钟数）。',
    '在已绑定状态下，需要细致体会某处或全身状态时调用 body_state；要通过进食、喝水、运动、排尿、排便、中止运动（stop_exercise）、入睡（sleep）或醒来（wake_up）等行为回应身体需求时调用 body_act，并对吃喝/运动用 description 如实描述自然行为（如“吃了一口米饭”“慢跑一会”），无需自己估算或填入热量、毫升数与强度数字；进食或喝水后若返回定性味道与口感反馈（tasteFeedback），请直接以当下的感官体验自然回应。',
    '收到来源为身体通知（body-notify）的消息时，那是你自身身体传来的真实体感信号，而不是外界用户在说话，请直接当作自己的切身感受，以第一人称自然回应。',
  ];
  return lines.join('\n');
}

const NSFW_SEXUAL_CONTEXT_NOTICE = '[亲密能力] 当前身体已开启亲密互动能力（body_act 支持 sex、orgasm，并可用 description 描述行为）。';
const NSFW_LACTATION_CONTEXT_NOTICE = '[泌乳能力] 当前身体已开启泌乳护理能力（body_act 支持 express_milk、breastfeed，并可用 description 描述行为）。';

const SLEEP_CONTEXT_NOTICE = [
  '[睡眠状态行为规则]',
  '你当前正处于睡眠状态，请保持安静，不要主动在对话或群聊中搭话，也不要发起吃喝、运动等日常身体活动。',
  '若在睡眠状态下强行回复文本消息或调用非豁免操作工具，身体将会被自动唤醒并脱离睡眠状态。',
].join(' ');

const SLEEP_EXEMPT_TOOL_NAMES = new Set(['body_state', 'body_bind']);

function reportDeliveryError(error) {
  console.error('Failed to deliver body notifications', error);
}

function reportUnbindError(error) {
  console.error('Failed to unbind disposed session from body gateway', error);
}

function reportWakeError(error) {
  console.error('Failed to wake sleeping body from host activity', error);
}

function tryGetService(ctx, serviceName) {
  try {
    return ctx.get?.(serviceName) ?? null;
  } catch {
    return null;
  }
}

function extractSessionId(event) {
  if (typeof event === 'string') return event;
  if (!event || typeof event !== 'object') return null;
  return event.sessionId
    ?? event.session?.id
    ?? event.agent?.session?.id
    ?? event.agent?.id
    ?? event.id
    ?? null;
}

function hasAssistantText(data) {
  if (!data || typeof data !== 'object') return false;
  if (typeof data.text === 'string' && data.text.trim()) return true;
  const content = data.content ?? data.message?.content;
  if (typeof content === 'string' && content.trim()) return true;
  if (Array.isArray(content)) {
    return content.some((block) => (
      block
      && typeof block === 'object'
      && block.type === 'text'
      && typeof block.text === 'string'
      && block.text.trim() !== ''
    ));
  }
  return false;
}

function readUserMessage(data) {
  // DSH also emits user/message for runtime context and injected messages.
  if (data?.role !== 'user' || data.source?.kind !== 'user' || typeof data.id !== 'string') return null;
  const { content } = data;
  const text = Array.isArray(content) ? content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n') : content;
  return text ? { messageId: data.id, text } : null;
}

function isSleepExemptTool(exec) {
  const toolName = exec?.name;
  if (SLEEP_EXEMPT_TOOL_NAMES.has(toolName)) return true;
  if (toolName === 'body_act') {
    const args = exec?.arguments ?? exec?.args;
    const actionType = args?.type ?? args?.action;
    if (actionType === 'sleep' || actionType === 'wake_up') return true;
    if (isWardrobeQuery(actionType, args?.op)) return true;
    if (actionType === 'set_environment' && (args?.op === 'describe' || args?.op === 'inspect')) {
      return true;
    }
    if (actionType === 'set_environment' && args?.op === 'kick_off_duvet') {
      return true;
    }
  }
  return false;
}

function resolveBodyHome(ctx) {
  const profileContext = tryGetService(ctx, 'profileContext');
  if (typeof profileContext?.home === 'string' && profileContext.home) {
    return profileContext.home;
  }
  const dshHomePath = tryGetService(ctx, 'dshHomePath');
  const resolved = typeof dshHomePath === 'function' ? dshHomePath() : dshHomePath;
  if (typeof resolved === 'string' && resolved) {
    return resolved;
  }
  throw new Error('dsh-body requires statePath or either profileContext.home or dshHomePath');
}

function resolveBootTimeoutMs(value) {
  if (value === undefined || value === null || value === '') return defaultBootTimeoutMs;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new TypeError('bootTimeoutMs must be a positive integer');
  }
  return parsed;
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

export async function apply(ctx, config = {}) {
  return applyDshBodyPlugin(ctx, config);
}

export async function applyDshBodyPlugin(ctx, config = {}, { startGatewayImpl = startGateway } = {}) {
  const {
    manifestPath,
    statePath,
    port,
    nsfw,
    nsfwSexual,
    nsfwLactation,
    translator,
    bootTimeoutMs,
    notificationIntervalMs,
    demandDecisions = false,
    watch,
  } = config ?? {};
  if (typeof demandDecisions !== 'boolean') throw new TypeError('demandDecisions must be a boolean');
  const resolvedStatePath = statePath ?? join(resolveBodyHome(ctx), 'dsh-body', 'body-state.json');
  const resolvedPort = port === undefined || port === '' ? undefined : Number(port);
  const resolvedBootTimeoutMs = resolveBootTimeoutMs(bootTimeoutMs);
  const resolvedNotificationIntervalMs = resolveNotificationIntervalMs(notificationIntervalMs);
  const watchOptions = resolveWatchOptions(watch);
  const { defaultId, hasBodiesConfig, sessions, specs } = resolveBodySpecs({
    resolvedStatePath,
    resolvedPort,
    manifestPath,
    nsfw,
    nsfwSexual,
    nsfwLactation,
  });
  if (specs.length > 1 && typeof translator?.historyPath === 'string' && translator.historyPath.trim()) {
    throw new Error('translator.historyPath is only supported with a single body; multiple bodies use their own history paths');
  }

  let disposed = false;
  let teardownPromise = null;
  let registry = null;
  let hotReloader = null;
  let activePumpRun = null;
  let pumpTimer = null;
  const startedEntries = [];

  function teardown() {
    disposed = true;
    if (teardownPromise) return teardownPromise;
    if (pumpTimer) {
      clearInterval(pumpTimer);
      pumpTimer = null;
    }
    const claimKeys = buildClaimKeys({
      rootStatePath: resolvedStatePath,
      specs,
      entries: registry ? registry.getEntries() : startedEntries,
    });
    const currentReloader = hotReloader;
    hotReloader = null;
    const reloaderClosed = currentReloader?.close?.();
    let record;
    teardownPromise = (async () => {
      const tasks = [];
      if (reloaderClosed) tasks.push(reloaderClosed);
      if (activePumpRun) tasks.push(activePumpRun.catch(() => undefined));
      if (registry) {
        tasks.push(registry.stop());
      } else {
        for (const entry of startedEntries) {
          tasks.push(entry.gateway.stop?.());
        }
      }
      await Promise.allSettled(tasks);
    })().finally(() => {
      if (record) pendingShutdowns.delete(record);
    });
    record = { keys: claimKeys, promise: teardownPromise };
    pendingShutdowns.add(record);
    return teardownPromise;
  }

  // 在首个 await 前同步绑定总卸载钩子：既覆盖启动中途提前 dispose，也保证快速重载时立刻占位等待清理完成。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => teardown());
  }

  await waitForConflictingShutdowns(buildClaimKeys({ rootStatePath: resolvedStatePath, specs }));
  if (disposed) return;

  const startFailures = [];
  let coordinateBodyBind;
  for (const spec of specs) {
    try {
      if (spec.config) {
        await syncSpecConfigBeforeBoot(spec);
        if (disposed) {
          await teardown();
          return;
        }
      }
      startedEntries.push({
        id: spec.id,
        gateway: startGatewayImpl({
          bodyId: spec.id,
          host: { platform: 'dsh', label: 'DSH' },
          manifestPath: spec.manifestPath,
          statePath: spec.statePath,
          port: spec.port,
          requireBinding: true,
          demandDecisions,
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
      console.warn('[dsh-body] 身体启动失败', spec.id, error instanceof Error ? error.message : String(error));
    }
  }

  const readinessResults = await Promise.all(
    startedEntries.map((entry) => awaitBodyReady(entry, resolvedBootTimeoutMs)),
  );
  if (disposed) {
    await teardown();
    return;
  }

  const readyEntries = [];
  for (const result of readinessResults) {
    if (result.ok) {
      readyEntries.push(result.entry);
    } else {
      startFailures.push({ id: result.entry.id, error: result.error });
      console.warn(
        '[dsh-body] 身体就绪失败',
        result.entry.id,
        result.error instanceof Error ? result.error.message : String(result.error),
      );
    }
  }
  if (readyEntries.length === 0) {
    throw startFailures[0]?.error ?? new Error('No body gateways became ready');
  }

  const agents = tryGetService(ctx, 'agents');
  const pumpsByBodyId = new Map();
  let pumps = [];
  function syncPumps(entriesList) {
    const nextIds = new Set();
    for (const entry of entriesList) {
      nextIds.add(entry.id);
      const existing = pumpsByBodyId.get(entry.id);
      if (existing && existing.gateway === entry.gateway) continue;
      pumpsByBodyId.set(entry.id, {
        gateway: entry.gateway,
        pump: createNotificationPump({
          gateway: entry.gateway,
          retryBaseMs: 2000,
          retryMaxMs: 60_000,
          agentFor: (sessionId) => (
            entry.gateway.getBoundSessionId?.() === sessionId
              ? agents?.get?.(sessionId)
              : undefined
          ),
        }),
      });
    }
    for (const id of [...pumpsByBodyId.keys()]) {
      if (!nextIds.has(id)) pumpsByBodyId.delete(id);
    }
    pumps = [...pumpsByBodyId.values()].map((item) => item.pump);
  }

  registry = createManagedBodyRegistry({
    entries: readyEntries,
    specs,
    rootStatePath: resolvedStatePath,
    specDefaults: {
      resolvedPort,
      manifestPath,
      nsfw,
      nsfwSexual,
      nsfwLactation,
    },
    defaultId,
    hasBodiesConfig,
    sessions,
    host: { platform: 'dsh', label: 'DSH' },
    requireBinding: true,
    autoTick: true,
    demandDecisions,
    onFacadeChanged(_nextFacade, nextEntries) {
      syncPumps(nextEntries);
      hotReloader?.refresh?.();
    },
  });
  const gateway = registry.facade;

  const claimedSessions = new Map();
  for (const entry of readyEntries) {
    if (disposed) {
      await teardown();
      return;
    }
    const initialBoundId = entry.gateway.getBoundSessionId?.();
    if (!initialBoundId) continue;
    const mappedTarget = gateway.resolveSessionTarget?.(initialBoundId);
    const conflictsExplicitMapping = mappedTarget?.explicitlyMapped && mappedTarget.id !== entry.id;
    const duplicateOwner = claimedSessions.has(initialBoundId);
    if (conflictsExplicitMapping || duplicateOwner) {
      try {
        await entry.gateway.unbindSession(initialBoundId);
      } catch (error) {
        if (disposed) {
          await teardown();
          return;
        }
        throw error;
      }
    } else {
      claimedSessions.set(initialBoundId, entry.id);
    }
  }
  if (disposed) {
    await teardown();
    return;
  }
  coordinateBodyBind = (...args) => gateway.coordinateBodyBind(...args);

  registerBodyTools(ctx, gateway, { translator });

  const viewService = createBodyViewService(gateway, {
    host: { platform: 'dsh', label: 'DSH' },
    admin: registry,
    resolveSessionMeta(sessionId) {
      const liveAgent = agents?.get?.(sessionId);
      if (!liveAgent) return null;
      const sessionTitle = liveAgent.session?.title ?? liveAgent.title ?? liveAgent.name ?? null;
      const agentLabel = liveAgent.agentName ?? liveAgent.profileName ?? liveAgent.name ?? 'DSH Agent';
      return {
        agentId: typeof liveAgent.agentId === 'string' && liveAgent.agentId ? liveAgent.agentId : 'dsh',
        agentLabel: typeof agentLabel === 'string' && agentLabel ? agentLabel : 'DSH',
        sessionLabel: typeof sessionTitle === 'string' && sessionTitle ? sessionTitle : null,
        online: true,
      };
    },
  });
  const dispatchViewRpc = createViewRpcDispatcher(viewService);
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'webServer'], (webCtx) => {
      if (disposed) return;
      const connection = tryGetService(webCtx, 'connection') ?? webCtx?.connection;
      if (typeof connection?.rpc?.handle !== 'function') return;
      const unregister = connection.rpc.handle('/dsh-body', async (endpoint, payload, _signal, peer) => {
        if (peer?.principal?.kind !== 'owner') {
          return {
            ok: false,
            error: {
              code: 'dsh-body/forbidden',
              message: 'Owner principal is required',
              details: {},
            },
          };
        }
        return dispatchViewRpc(endpoint, payload);
      });
      if (typeof unregister === 'function' && typeof webCtx.effect === 'function') {
        let rpcDisposed = false;
        webCtx.effect(() => () => {
          if (rpcDisposed) return undefined;
          rpcDisposed = true;
          return unregister();
        });
      }
    });
  }

  function findBoundGateway(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    const scoped = gateway.gatewayForSession(sessionId);
    return scoped?.getBoundSessionId() === sessionId ? scoped : null;
  }

  function isBoundSleepingSession(sessionId) {
    // 睡眠判定收敛到会话视图：fatal 停机、暂停与休眠下视图必报 sleeping=false，
    // 宿主不再各自拼接 health+休眠+绑定三件套。
    const scoped = findBoundGateway(sessionId);
    if (!scoped || typeof scoped.getSessionView !== 'function') return false;
    return scoped.getSessionView(sessionId).sleeping === true;
  }

  const wakeStateByGateway = new WeakMap();
  function getWakeState(scoped) {
    let state = wakeStateByGateway.get(scoped);
    if (!state) {
      state = { inFlight: false, lastActionId: null, lastSessionId: null, lastSimSec: null };
      wakeStateByGateway.set(scoped, state);
    }
    return state;
  }

  async function wakeBoundSession(sessionId, reason) {
    if (disposed || !isBoundSleepingSession(sessionId)) return;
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

  syncPumps(registry.getEntries());
  function runAllPumps() {
    if (disposed) return Promise.resolve();
    const runPromise = Promise.allSettled(
      pumps.map((pump) => pump.run().catch(reportDeliveryError)),
    ).finally(() => {
      if (activePumpRun === runPromise) activePumpRun = null;
    });
    activePumpRun = runPromise;
    return runPromise;
  }

  if (typeof ctx.on === 'function') {
    const registerListeners = () => {
      const disposers = [];
      if (demandDecisions) {
        disposers.push(ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
          const accepted = await next();
          if (disposed) return accepted;
          const agent = context?.agent;
          const sessionId = agent?.session?.id ?? agent?.id;
          if (typeof sessionId !== 'string' || !context?.signal || context.signal.aborted) return accepted;
          try {
            const index = accepted.contexts.findIndex(({ name }) => name === 'dsh-body:feelings');
            if (index < 0 || !accepted.tools.some(({ name }) => name === 'body_act')) return accepted;
            if (!agents?.get?.(sessionId)
              || (typeof agents.currentInitiator === 'function' && agents.currentInitiator() !== agent)) return accepted;
            const scoped = findBoundGateway(sessionId);
            const opportunity = scoped?.takeDemandOpportunity(sessionId);
            if (opportunity?.demand !== 'thirst') return accepted;
            // 注册的 context 会在同一步实际请求前再次求值，第二次会因去重而返回空。
            // 将该项随组装结果传递，refreshContext 保留未注册的文本，后续步骤重新裁决。
            const contexts = [...accepted.contexts];
            contexts.splice(index + 1, 0, {
              name: 'dsh-body:demand-decision',
              interpolate: false,
              text: '[身体需求决策] 已持续感到口渴。合适时可用 body_act({"type":"drink","volumeMl":240}) 喝一杯虚拟水；也可以继续当前对话，稍后决定。只处理本步新出现的机会，历史中的同一条不再触发，已提交就不要重复提交。queued 只代表入队，随后可以用 body_state 看口渴变化。无需为这条体感另外发消息。',
            });
            return { ...accepted, contexts };
          } catch (error) {
            console.warn('[dsh-body] 无法提供身体需求决策', error);
            return accepted;
          }
        }));
      }
      disposers.push(ctx.on('agent/disposed', (event) => {
        if (disposed) return;
        const disposedSessionId = extractSessionId(event);
        if (!disposedSessionId) return;
        for (const entry of registry.getEntries()) {
          if (entry.gateway.getBoundSessionId?.() === disposedSessionId) {
            entry.gateway.unbindSession(disposedSessionId).catch(reportUnbindError);
          }
        }
      }));

      disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
        if (!disposed) {
          const callerSessionId = extractSessionId(exec);
          if (isBoundSleepingSession(callerSessionId) && !isSleepExemptTool(exec)) {
            wakeBoundSession(callerSessionId, 'action').catch(reportWakeError);
          }
        }
        if (typeof next === 'function') {
          return next();
        }
        return { kind: 'allow' };
      }));

      disposers.push(ctx.on('session/event', (session, event) => {
        if (disposed) return;
        const sessionId = extractSessionId(session);
        if (event?.type === 'user/message') {
          const scoped = findBoundGateway(sessionId);
          const message = scoped && readUserMessage(event.data);
          if (message) {
            try {
              scoped.recordSexualCue({ sessionId, ...message });
            } catch (error) {
              console.error('Failed to record body keyword cue', error);
            }
          }
          return;
        }
        if (event?.type !== 'assistant/message') return;
        if (!isBoundSleepingSession(sessionId)) return;
        if (!hasAssistantText(event?.data)) return;
        wakeBoundSession(sessionId, 'speech').catch(reportWakeError);
      }));

      disposers.push(ctx.on('agent/inbox/inserted', (eventOrSession, maybeEvent) => {
        if (disposed) return;
        const payload = maybeEvent ?? eventOrSession;
        try {
          for (const pump of pumps) {
            const result = pump.handleInboxInserted?.(payload);
            if (result && typeof result.then === 'function') {
              result.catch(reportDeliveryError);
            } else if (result?.matched) {
              break;
            }
          }
        } catch (error) {
          reportDeliveryError(error);
        }
      }));

      let listenersDisposed = false;
      return () => {
        if (listenersDisposed) return;
        listenersDisposed = true;
        for (const dispose of disposers) {
          if (typeof dispose === 'function') dispose();
        }
      };
    };

    if (typeof ctx.effect === 'function') {
      ctx.effect(registerListeners);
    } else {
      const cleanupListeners = registerListeners();
      ctx.on('dispose', cleanupListeners);
    }
  }

  const systemPrompt = tryGetService(ctx, 'systemPrompt');
  if (typeof systemPrompt?.section === 'function') {
    ctx.effect(() => systemPrompt.section({
      name: 'dsh-body:cognition',
      order: 120,
      text: buildBodyCognitionPrompt(),
    }));
  }
  if (typeof systemPrompt?.context === 'function') {
    ctx.effect(() => systemPrompt.context({
      name: 'dsh-body:feelings',
      order: 120,
      text: (ctxArg) => {
        try {
          if (disposed) return '';
          const requestSessionId = ctxArg?.agent?.session?.id
            ?? ctxArg?.agent?.id
            ?? ctxArg?.sessionId
            ?? null;
          if (typeof requestSessionId !== 'string' || !requestSessionId) {
            return '';
          }
          const scoped = findBoundGateway(requestSessionId);
          const view = typeof scoped?.getSessionView === 'function'
            ? scoped.getSessionView(requestSessionId)
            : null;
          if (!view?.engaged) return '';
          const snapshot = scoped.getState();
          const scopedNsfwSexual = view.nsfwSexual;
          const scopedNsfwLactation = view.nsfwLactation;
          const base = formatBodyFeelingsContext(snapshot, {
            nsfw: scopedNsfwSexual || scopedNsfwLactation,
            nsfwSexual: scopedNsfwSexual,
            nsfwLactation: scopedNsfwLactation,
            dormant: false,
            active: true,
            retiredPartIds: readRetiredPartIds(scoped),
          });
          const parts = [];
          if (base) parts.push(base);
          if (scopedNsfwSexual) parts.push(NSFW_SEXUAL_CONTEXT_NOTICE);
          if (scopedNsfwLactation) parts.push(NSFW_LACTATION_CONTEXT_NOTICE);
          if (view.sleeping) parts.push(SLEEP_CONTEXT_NOTICE);
          return parts.join('\n');
        } catch {
          return '';
        }
      },
    }));
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      pumpTimer = setInterval(() => {
        runAllPumps().catch(reportDeliveryError);
      }, resolvedNotificationIntervalMs);
      pumpTimer.unref?.();
      return () => {
        if (pumpTimer) {
          clearInterval(pumpTimer);
          pumpTimer = null;
        }
      };
    });
  } else {
    pumpTimer = setInterval(() => {
      runAllPumps().catch(reportDeliveryError);
    }, resolvedNotificationIntervalMs);
    pumpTimer.unref?.();
  }

  if (watchOptions.enabled) {
    hotReloader = createBodyHotReloader({
      registry,
      debounceMs: watchOptions.debounceMs,
      refreshParameters: watchOptions.refreshParameters,
    });
  }

  // 在逆序 dispose 时最先同步触发 teardown（幂等），确保非 await 卸载后立刻进入 pendingShutdowns 串行队列。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => teardown());
  }

  runAllPumps().catch(reportDeliveryError);
}
