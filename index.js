import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { startGateway } from './gateway.js';
import { getBuildInfo } from './gateway/build-info.js';
import { createManagedBodyRegistry, syncSpecConfigBeforeBoot } from './gateway/body-admin.js';
import { createBodyViewService, createViewRpcDispatcher } from './gateway/view-service.js';
import { createBodyHotReloader } from './gateway/watcher.js';
import { resolveBodySpecs } from './multibody.js';
import { createNotificationPump } from './notifications.js';
import { createDshBindingController, resolveDshBindingConfig } from './lib/dsh-binding.js';
import { formatBodyFeelingsContext, isWardrobeQuery, readRetiredPartIds, registerBodyTools } from './tools.js';

export const name = 'dsh-body';
export const inject = ['tools', 'agents'];

const defaultNotificationIntervalMs = 1000;
const defaultBootTimeoutMs = 30_000;
const defaultGatewayPort = 3210;
const DEFAULT_WRITE_FREEZE_REASON = 'Body Gateway writes are frozen for plugin update';
const PENDING_SHUTDOWNS_KEY = Symbol.for('dsh-body.pendingShutdowns');
const UPDATE_GATE_KEY = Symbol.for('dsh-body.updateGate');
const RUNTIME_PROBES_KEY = Symbol.for('dsh-body.runtimeProbes');
const pendingShutdowns = globalThis[PENDING_SHUTDOWNS_KEY] ?? (globalThis[PENDING_SHUTDOWNS_KEY] = new Set());

function normalizeStateKey(statePath) {
  return `state:${resolve(statePath)}`;
}

function canonicalStateKey(statePath) {
  const absolute = resolve(statePath);
  try {
    const parent = dirname(absolute);
    if (existsSync(parent)) {
      return join(realpathSync(parent), basename(absolute));
    }
  } catch {
    // Fall back to the lexical absolute path when the parent is unavailable.
  }
  return absolute;
}

function readProbeGatewayValue(gateway, method, fallback = null, args = []) {
  try {
    if (!gateway || typeof gateway[method] !== 'function') return fallback;
    const value = gateway[method](...args);
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function actionIdsFromQueuedRecords(records) {
  if (!Array.isArray(records)) return null;
  return records
    .filter((entry) => entry && entry.status === 'queued' && typeof entry.id === 'string')
    .map((entry) => entry.id);
}

function probePendingActionIds(actions, state) {
  if (actions && typeof actions === 'object' && !Array.isArray(actions)
    && Array.isArray(actions.pendingActionIds)) {
    return [...actions.pendingActionIds];
  }
  const queuedFromActions = actionIdsFromQueuedRecords(actions);
  if (queuedFromActions !== null) return queuedFromActions;
  if (actions && typeof actions === 'object' && Array.isArray(actions.entries)) {
    const queuedFromEntries = actionIdsFromQueuedRecords(actions.entries);
    if (queuedFromEntries !== null) return queuedFromEntries;
  }
  if (state && typeof state === 'object' && Array.isArray(state.pendingActionIds)) {
    return [...state.pendingActionIds];
  }
  return [];
}

function probeActiveBatchActionIds(actions, health, state) {
  if (actions && typeof actions === 'object' && !Array.isArray(actions)) {
    if (Array.isArray(actions.activeBatchActionIds)) return [...actions.activeBatchActionIds];
    if (Array.isArray(actions.activeBatch?.actionIds)) return [...actions.activeBatch.actionIds];
  }
  if (Array.isArray(health?.batch?.actionIds)) return [...health.batch.actionIds];
  if (Array.isArray(health?.activeBatch?.actionIds)) return [...health.activeBatch.actionIds];
  if (Array.isArray(state?.activeBatch?.actionIds)) return [...state.activeBatch.actionIds];
  return [];
}

function buildProbeBodyStatus(entry) {
  const gateway = entry?.gateway ?? null;
  const health = readProbeGatewayValue(gateway, 'getHealth', null);
  const schema = readProbeGatewayValue(gateway, 'getSchema', null);
  const state = readProbeGatewayValue(gateway, 'getState', null);
  let actions = readProbeGatewayValue(gateway, 'getActions', null);
  if (actions === null && gateway && typeof gateway.listActions === 'function') {
    actions = readProbeGatewayValue(gateway, 'listActions', null, [{ limit: 1000 }]);
  }
  const moduleIds = Array.isArray(health?.moduleIds)
    ? [...health.moduleIds]
    : Array.isArray(schema?.modules)
      ? schema.modules.map((module) => module?.id).filter((id) => typeof id === 'string')
      : [];
  const statePath = readProbeGatewayValue(gateway, 'getStatePath', null) ?? entry?.statePath ?? null;
  const boundSessionId = health?.boundSessionId ?? readProbeGatewayValue(gateway, 'getBoundSessionId', null);
  return {
    id: entry?.id ?? null,
    statePath,
    active: health?.active ?? schema?.active ?? null,
    ready: health !== null,
    port: health?.port ?? gateway?.port ?? null,
    checkpointVersion: health?.checkpointVersion ?? schema?.assembly?.checkpointVersion ?? null,
    assemblyKind: health?.assemblyKind ?? schema?.assembly?.sourceKind ?? null,
    moduleIds,
    simulatedSeconds: health?.simulatedSeconds ?? state?.simulatedSeconds ?? null,
    wallTimeMs: health?.wallTimeMs ?? state?.wallTimeMs ?? null,
    boundSessionId: boundSessionId ?? null,
    pendingActionIds: probePendingActionIds(actions, state),
    activeBatchActionIds: probeActiveBatchActionIds(actions, health, state),
    fatalFailure: health?.fatal ?? null,
  };
}

function endpointFromDshBodyPath(pathname) {
  const prefix = '/dsh-body/';
  if (!pathname || !pathname.startsWith(prefix)) return undefined;
  const endpoint = pathname.slice(prefix.length);
  const segments = endpoint.split('/');
  if (segments.some((segment) => (
    segment === '' || segment === '.' || segment === '..' || !/^[A-Za-z0-9_$.-]+$/.test(segment)
  ))) {
    return undefined;
  }
  return endpoint;
}

function readDshBodyRequest(req) {
  if (!req || typeof req !== 'object') return Promise.resolve('');
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return Promise.resolve(req.body);
    if (Buffer.isBuffer(req.body)) return Promise.resolve(req.body.toString('utf8'));
    return Promise.resolve(String(req.body));
  }
  if (typeof req.on === 'function') {
    return new Promise((resolveText, reject) => {
      let text = '';
      const onData = (chunk) => {
        text += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      };
      const onEnd = () => resolveText(text);
      const onError = (error) => reject(error);
      try {
        if (typeof req.setEncoding === 'function') req.setEncoding('utf8');
        req.on('data', onData);
        req.once('end', onEnd);
        req.once('error', onError);
      } catch (error) {
        reject(error);
      }
    });
  }
  if (typeof req[Symbol.asyncIterator] === 'function') {
    return (async () => {
      let text = '';
      for await (const chunk of req) {
        text += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      }
      return text;
    })();
  }
  return Promise.resolve('');
}

function writeDshBodyResponse(res, status, body, headers = null) {
  if (!res) return;
  if (headers) res.writeHead(status, headers);
  else res.writeHead(status);
  res.end(body);
}

function writeDshBodyJson(res, status, value) {
  writeDshBodyResponse(res, status, JSON.stringify(value), { 'content-type': 'application/json' });
}

function createDshBodyWebHandler({ connection, dispatchViewRpc }) {
  return async function handleDshBodyRequest(req, res) {
    const admission = connection.admit(req);
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      const rejection = admission.rejection;
      writeDshBodyResponse(res, rejection, rejection === 401 ? 'unauthorized' : 'forbidden');
      return;
    }
    const peer = admission?.peer;
    const requestUrl = new URL(req.url ?? '/', 'http://dsh.internal');
    const endpoint = endpointFromDshBodyPath(requestUrl.pathname);
    if (req.method !== 'POST' || endpoint === undefined) {
      writeDshBodyResponse(res, 404, 'not found');
      return;
    }
    const rawContentType = req.headers?.['content-type'];
    const contentType = Array.isArray(rawContentType) ? rawContentType[0] : rawContentType;
    const mediaType = String(contentType ?? '').split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      writeDshBodyResponse(res, 415, 'content type must be application/json');
      return;
    }
    let text;
    try {
      text = await readDshBodyRequest(req);
    } catch {
      writeDshBodyResponse(res, 400, 'body is not JSON');
      return;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      writeDshBodyResponse(res, 400, 'body is not JSON');
      return;
    }
    const validEnvelope = body && typeof body === 'object' && !Array.isArray(body)
      && body.type === 'client-request'
      && typeof body.rpcId === 'string'
      && typeof body.method === 'string';
    if (!validEnvelope) {
      const rpcId = body && typeof body === 'object' && typeof body.rpcId === 'string'
        ? body.rpcId
        : 'invalid-request';
      writeDshBodyJson(res, 200, {
        type: 'server-response',
        rpcId,
        result: {
          ok: false,
          error: {
            code: 'gateway/bad-request',
            message: 'invalid client-request message',
            details: { issues: [] },
          },
        },
      });
      return;
    }
    if (body.method !== endpoint) {
      writeDshBodyJson(res, 200, {
        type: 'server-response',
        rpcId: body.rpcId,
        result: {
          ok: false,
          error: {
            code: 'gateway/bad-request',
            message: `method ${JSON.stringify(body.method)} does not match endpoint ${JSON.stringify(endpoint)}`,
            details: { issues: [] },
          },
        },
      });
      return;
    }
    if (peer?.principal?.kind !== 'owner') {
      writeDshBodyJson(res, 200, {
        type: 'server-response',
        rpcId: body.rpcId,
        result: {
          ok: false,
          error: {
            code: 'dsh-body/forbidden',
            message: 'Owner principal is required',
            details: {},
          },
        },
      });
      return;
    }
    try {
      const result = await dispatchViewRpc(endpoint, body.payload);
      writeDshBodyJson(res, 200, {
        type: 'server-response',
        rpcId: body.rpcId,
        result,
      });
    } catch (error) {
      writeDshBodyResponse(res, 500, `handler failure: ${String(error)}`);
    }
  };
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

function buildBodyCognitionPrompt({ autoBinding = false } = {}) {
  const bindingLine = autoBinding
    ? '虚拟身体可能已由插件按文件夹最新会话或固定会话自动绑定到当前会话；已启用自动绑定时不要主动调用 body_bind 抢占或更换绑定，仅当用户明确要求查看或操作绑定时才调用 body_bind；未启用自动绑定的身体仍默认不绑定任何会话。'
    : '虚拟身体默认不绑定任何会话，也不要主动调用 body_bind 绑定身体；仅当用户明确要求将当前对话绑定到身体时才调用 body_bind。';
  const lines = [
    '【身体认知与纯感觉交互准则】',
    bindingLine,
    '只有当上下文中存在 [身体背景感受] 或当前会话已明确绑定到虚拟身体时，你才以纯主观定性感受体会自身状态（如饥饿、饱腹、口渴、口干、尿意、便意、呼吸顺畅或发闷、心跳起伏、冷暖出汗、肌肉疲乏、身形胖瘦与衣物松紧变化、力量耐力与训练后恢复感、发虚头晕、手脚嘴边发麻抽紧或沉重倦怠、困倦与精力起伏、心绪紧绷或舒畅惬意，以及下腹不适与经期感受）。',
    '严禁在任何回复中凭空编造、扮演或输出具体生理数值、百分比、体积或计量单位（例如体温、心率、血压、体重、毫升、千卡、毫克、分钟数或指数）。',
    '在已绑定状态下，需要细致体会某处或全身状态时调用 body_state（体型变化感用 focus "body"，力量、耐力与恢复感用 focus "condition"，精力偏低/充沛看 focus "metabolism"，冷暖想添衣或想寻凉看 focus "temperature"）；要通过进食、喝水、运动、排尿、排便、中止运动（stop_exercise）、入睡（sleep）或醒来（wake_up）等行为回应身体需求时调用 body_act，并对吃喝/运动用 description 如实描述自然行为（如“吃了一口米饭”“慢跑一会”），无需自己估算或填入热量、毫升数与强度数字；进食或喝水后若返回定性味道与口感反馈（tasteFeedback），请直接以当下的感官体验自然回应。',
    '精力偏低或充沛、寒意想添衣或暑热想寻凉只作为主观体感与动机提示；默认状态为中性不出现这些文案，系统不会自动穿衣、调温、进食或执行动作，也不会因此单独触发通知，需要行动时仍由你调用 body_act 并以自然描述回应。',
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
  const {
    policies: bindingPolicies,
    explicitRouting: bindingExplicitRouting,
  } = resolveDshBindingConfig(config, { specs, hasBodiesConfig, sessions });

  const resolvedRootStatePath = resolve(resolvedStatePath);
  const generationId = randomUUID();
  const bootedAtMs = Date.now();
  const probeKey = canonicalStateKey(resolvedRootStatePath);
  const configuredBodyIds = specs.map((spec) => spec.id);
  const configuredStatePathById = new Map(specs.map((spec) => [spec.id, spec.statePath]));
  const bootFailures = [];
  const gate = globalThis[UPDATE_GATE_KEY];
  const initialGateFrozen = gate?.frozen === true;
  const initialGateFreezeReason = initialGateFrozen
    ? (gate.reason || DEFAULT_WRITE_FREEZE_REASON)
    : null;
  let pluginWriteFrozen = initialGateFrozen;
  let pluginWriteFreezeReason = initialGateFreezeReason;

  let disposed = false;
  let teardownPromise = null;
  let registry = null;
  let hotReloader = null;
  let bindingController = null;
  let unregisterListeners = null;
  let activePumpRun = null;
  let pumpTimer = null;
  let routeCleanup = null;
  const startedEntries = [];

  function installRouteCleanup(unregister) {
    let cleaned = false;
    let cleanupResult;
    const cleanup = () => {
      if (cleaned) return cleanupResult;
      cleaned = true;
      if (routeCleanup === cleanup) routeCleanup = null;
      try {
        cleanupResult = typeof unregister === 'function' ? unregister() : undefined;
      } catch {
        cleanupResult = undefined;
      }
      if (cleanupResult && typeof cleanupResult.then === 'function') {
        cleanupResult = Promise.resolve(cleanupResult).catch(() => undefined);
      }
      return cleanupResult;
    };
    routeCleanup = cleanup;
    return cleanup;
  }

  function teardown() {
    disposed = true;
    if (teardownPromise) return teardownPromise;
    if (pumpTimer) {
      clearInterval(pumpTimer);
      pumpTimer = null;
    }
    const listenerCleanup = unregisterListeners;
    unregisterListeners = null;
    if (typeof listenerCleanup === 'function') listenerCleanup();
    const controllerToDispose = bindingController;
    bindingController = null;
    const controllerDispose = controllerToDispose?.dispose?.();
    const routeCleanupResult = routeCleanup?.();
    routeCleanup = null;
    const probes = globalThis[RUNTIME_PROBES_KEY];
    if (probes?.get?.(probeKey)?.generationId === generationId) {
      probes.delete(probeKey);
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
      if (controllerDispose) {
        try {
          await controllerDispose;
        } catch {
          // 绑定队列已尽力排空，不阻塞关停。
        }
      }
      const tasks = [];
      if (routeCleanupResult && typeof routeCleanupResult.then === 'function') {
        tasks.push(routeCleanupResult);
      }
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
          initialWriteFrozen: pluginWriteFrozen,
          initialWriteFreezeReason: pluginWriteFreezeReason,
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
      const message = error instanceof Error ? error.message : String(error);
      bootFailures.push({ id: spec.id, statePath: spec.statePath, message });
      startFailures.push({ id: spec.id, error });
      console.warn('[dsh-body] 身体启动失败', spec.id, message);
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
      const message = result.error instanceof Error ? result.error.message : String(result.error);
      bootFailures.push({
        id: result.entry.id,
        statePath: configuredStatePathById.get(result.entry.id) ?? null,
        message,
      });
      startFailures.push({ id: result.entry.id, error: result.error });
      console.warn('[dsh-body] 身体就绪失败', result.entry.id, message);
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
    initialWriteFrozen: pluginWriteFrozen,
    initialWriteFreezeReason: pluginWriteFreezeReason,
    onFacadeChanged(_nextFacade, nextEntries) {
      syncPumps(nextEntries);
      const bindingUpdate = bindingController?.onFacadeChanged?.(nextEntries);
      if (bindingUpdate && typeof bindingUpdate.catch === 'function') {
        bindingUpdate.catch(() => undefined);
      }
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

  bindingController = createDshBindingController({
    ctx,
    policies: bindingPolicies,
    explicitRouting: bindingExplicitRouting,
    isExplicitRouting: () => Boolean(gateway.hasBodiesConfig),
    resolveSessionTarget: (sessionId) => gateway.resolveSessionTarget?.(sessionId) ?? null,
    getEntries: () => registry.getEntries(),
  });
  const bindingHasAutoBindings = Boolean(bindingController.hasAutoPolicies());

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
  const rawDispatchViewRpc = createViewRpcDispatcher(viewService);
  const writeRpcEndpoints = new Set([
    'updateBodyConfig',
    'updateBodyAssembly',
    'createBody',
    'updateSessionRoutes',
    'reloadBody',
  ]);
  const dispatchViewRpc = async (endpoint, payload) => {
    if (writeRpcEndpoints.has(endpoint) && (pluginWriteFrozen || registry.isWriteFrozen())) {
      const reason = registry.isWriteFrozen()
        ? registry.getWriteFreezeReason()
        : pluginWriteFreezeReason;
      return {
        ok: false,
        error: {
          code: 'DSH_WRITE_FROZEN',
          message: reason || DEFAULT_WRITE_FREEZE_REASON,
          details: {},
        },
      };
    }
    return rawDispatchViewRpc(endpoint, payload);
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection', 'webServer'], (webCtx) => {
      if (disposed) return;
      const connection = tryGetService(webCtx, 'connection') ?? webCtx?.connection;
      const webServer = tryGetService(webCtx, 'webServer') ?? webCtx?.webServer;
      if (typeof webServer?.register === 'function' && typeof connection?.admit === 'function') {
        const handler = createDshBodyWebHandler({ connection, dispatchViewRpc });
        const unregister = webServer.register({ kind: 'prefix', path: '/dsh-body', handler });
        const cleanup = installRouteCleanup(unregister);
        if (typeof webCtx.effect === 'function') {
          webCtx.effect(() => () => cleanup());
        }
        return;
      }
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
      const cleanup = installRouteCleanup(unregister);
      if (typeof unregister === 'function' && typeof webCtx.effect === 'function') {
        webCtx.effect(() => () => cleanup());
      }
    });
  }

  function findBoundGateway(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    const scoped = gateway.gatewayForSession(sessionId);
    return scoped?.getBoundSessionId() === sessionId ? scoped : null;
  }

  function buildFeelingsContextText(requestSessionId) {
    try {
      if (disposed) return '';
      if (typeof requestSessionId !== 'string' || !requestSessionId) return '';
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
  }

  function refreshFeelingsContext(accepted, sessionId) {
    if (!accepted || !Array.isArray(accepted.contexts)) return accepted;
    const text = buildFeelingsContextText(sessionId);
    const index = accepted.contexts.findIndex((entry) => entry?.name === 'dsh-body:feelings');
    if (index < 0) {
      if (!text) return accepted;
      return {
        ...accepted,
        contexts: [...accepted.contexts, { name: 'dsh-body:feelings', text }],
      };
    }
    if (accepted.contexts[index]?.text === text) return accepted;
    const contexts = [...accepted.contexts];
    contexts[index] = { ...contexts[index], text };
    return { ...accepted, contexts };
  }

  function recordSexualCueForSession(sessionId, event) {
    const scoped = findBoundGateway(sessionId);
    const message = scoped && readUserMessage(event?.data);
    if (!message) return;
    try {
      scoped.recordSexualCue({ sessionId, ...message });
    } catch (error) {
      console.error('Failed to record body keyword cue', error);
    }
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
    if (disposed || pluginWriteFrozen) return Promise.resolve();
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
      if (demandDecisions || bindingHasAutoBindings) {
        disposers.push(ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
          const agent = context?.agent;
          const sessionId = agent?.session?.id ?? agent?.id ?? context?.sessionId ?? null;
          const autoSession = bindingHasAutoBindings
            && typeof sessionId === 'string' && sessionId
            && bindingController?.isAutoForSession?.(sessionId);
          if (autoSession && !context?.signal?.aborted) {
            try {
              const pending = bindingController.ensureForSession(sessionId, {
                cwd: agent?.session?.header?.cwd ?? null,
              });
              if (pending && typeof pending.then === 'function') await pending;
            } catch (error) {
              console.warn('[dsh-body] 无法确保会话自动绑定', error);
            }
          }
          let accepted = await next();
          if (disposed) return accepted;
          if (autoSession) {
            try {
              accepted = refreshFeelingsContext(accepted, sessionId);
            } catch (error) {
              console.warn('[dsh-body] 无法刷新会话体感上下文', error);
            }
          }
          if (!demandDecisions) return accepted;
          if (typeof sessionId !== 'string' || !sessionId || !context?.signal || context.signal.aborted) {
            return accepted;
          }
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
        bindingController?.handleAgentDisposed?.(event);
        const disposedSessionId = extractSessionId(event);
        if (!disposedSessionId) return;
        for (const entry of registry.getEntries()) {
          if (bindingController?.isAutoBody?.(entry.id)) continue;
          if (entry.gateway.getBoundSessionId?.() === disposedSessionId) {
            entry.gateway.unbindSession(disposedSessionId).catch(reportUnbindError);
          }
        }
      }));

      if (bindingHasAutoBindings) {
        disposers.push(ctx.on('session/created', (session) => {
          if (disposed) return;
          const pending = bindingController?.handleSessionCreated?.(session);
          if (pending && typeof pending.catch === 'function') pending.catch(() => undefined);
        }));

        disposers.push(ctx.on('session/disposed', (session) => {
          if (disposed) return;
          bindingController?.handleSessionDisposed?.(session);
        }));

        disposers.push(ctx.on('agent/created', (event) => {
          if (disposed) return;
          const pending = bindingController?.handleAgentCreated?.(event);
          if (pending && typeof pending.catch === 'function') pending.catch(() => undefined);
        }));

        disposers.push(ctx.on('workspace/session-archived', (event) => {
          if (disposed) return;
          const pending = bindingController?.handleArchived?.(event);
          if (pending && typeof pending.catch === 'function') pending.catch(() => undefined);
        }));

        disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
          if (!disposed) {
            const agent = payload?.agent ?? null;
            const sessionId = agent?.session?.id ?? agent?.id ?? payload?.sessionId ?? null;
            if (typeof sessionId === 'string' && sessionId) {
              try {
                const pending = bindingController?.ensureForSession?.(sessionId, {
                  cwd: agent?.session?.header?.cwd ?? payload?.cwd ?? null,
                });
                if (pending && typeof pending.then === 'function') await pending;
              } catch (error) {
                console.warn('[dsh-body] 无法确保会话自动绑定', error);
              }
            }
          }
          if (typeof next === 'function') return next();
          return undefined;
        }));
      }

      disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
        if (!disposed) {
          const callerSessionId = extractSessionId(exec);
          if (bindingHasAutoBindings && typeof callerSessionId === 'string' && callerSessionId) {
            try {
              const pending = bindingController?.ensureForSession?.(callerSessionId, {
                cwd: exec?.agent?.session?.header?.cwd ?? exec?.session?.header?.cwd ?? null,
              });
              if (pending && typeof pending.then === 'function') await pending;
            } catch (error) {
              console.warn('[dsh-body] 无法确保会话自动绑定', error);
            }
          }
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
        const autoSession = bindingHasAutoBindings
          && typeof sessionId === 'string' && sessionId
          && bindingController?.isAutoForSession?.(sessionId);
        if (event?.type === 'user/message') {
          if (autoSession) {
            let pending;
            try {
              pending = bindingController.handleSessionEvent(session, event);
            } catch (error) {
              console.warn('[dsh-body] 无法处理会话绑定事件', error);
              recordSexualCueForSession(sessionId, event);
              return;
            }
            Promise.resolve(pending).catch((error) => {
              console.warn('[dsh-body] 无法处理会话绑定事件', error);
            }).finally(() => {
              if (!disposed) recordSexualCueForSession(sessionId, event);
            });
            return;
          }
          recordSexualCueForSession(sessionId, event);
          return;
        }
        if (autoSession) {
          try {
            bindingController.handleSessionEvent(session, event);
          } catch {
            // Metadata observation must never disrupt host events.
          }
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
      const cleanupListeners = () => {
        if (listenersDisposed) return;
        listenersDisposed = true;
        if (unregisterListeners === cleanupListeners) unregisterListeners = null;
        for (const dispose of disposers) {
          if (typeof dispose === 'function') dispose();
        }
      };
      unregisterListeners = cleanupListeners;
      return cleanupListeners;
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
      text: buildBodyCognitionPrompt({ autoBinding: bindingHasAutoBindings }),
    }));
  }
  if (typeof systemPrompt?.context === 'function') {
    ctx.effect(() => systemPrompt.context({
      name: 'dsh-body:feelings',
      order: 120,
      text: (ctxArg) => {
        const requestSessionId = ctxArg?.agent?.session?.id
          ?? ctxArg?.agent?.id
          ?? ctxArg?.sessionId
          ?? null;
        if (typeof requestSessionId !== 'string' || !requestSessionId) return '';
        return buildFeelingsContextText(requestSessionId);
      },
    }));
  }

  if (bindingController) {
    await bindingController.applyStartup();
    if (disposed) {
      await teardown();
      return;
    }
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
    const watcherRegistry = {
      getWatchTargets: () => registry.getWatchTargets?.(),
      getLastInternalBodiesJsonWrite: () => registry.getLastInternalBodiesJsonWrite?.(),
      reloadBody: (payload) => {
        if (disposed || pluginWriteFrozen) return Promise.resolve(null);
        return registry.reloadBody(payload);
      },
    };
    hotReloader = createBodyHotReloader({
      registry: watcherRegistry,
      debounceMs: watchOptions.debounceMs,
      refreshParameters: watchOptions.refreshParameters,
    });
  }

  async function freezePluginWrites(reason) {
    const effectiveReason = reason || DEFAULT_WRITE_FREEZE_REASON;
    pluginWriteFrozen = true;
    pluginWriteFreezeReason = effectiveReason;
    const pendingPump = activePumpRun;
    if (pendingPump) await pendingPump.catch(() => undefined);
    await registry.freezeWrites(effectiveReason);
  }

  async function unfreezePluginWrites() {
    await registry.unfreezeWrites();
    pluginWriteFrozen = false;
    pluginWriteFreezeReason = null;
    if (!disposed) runAllPumps().catch(reportDeliveryError);
  }

  async function preparePluginForSwap() {
    const listenerCleanup = unregisterListeners;
    unregisterListeners = null;
    if (typeof listenerCleanup === 'function') listenerCleanup();
    const controllerToDispose = bindingController;
    bindingController = null;
    if (controllerToDispose) await controllerToDispose.dispose();
    await freezePluginWrites('Stopping dsh-body for plugin swap');
    const reloader = hotReloader;
    hotReloader = null;
    if (reloader) await reloader.close?.();
    const routeCleanupResult = routeCleanup?.();
    routeCleanup = null;
    if (routeCleanupResult && typeof routeCleanupResult.then === 'function') {
      await routeCleanupResult.catch(() => undefined);
    }
    if (pumpTimer) {
      clearInterval(pumpTimer);
      pumpTimer = null;
    }
    const pendingPump = activePumpRun;
    if (pendingPump) await pendingPump.catch(() => undefined);
    await registry.stop();
  }

  const probe = {
    generationId,
    moduleUrl: import.meta.url,
    pid: process.pid,
    bootedAtMs,
    rootStatePath: resolvedRootStatePath,
    bodiesJsonPath: resolve(dirname(resolvedRootStatePath), 'bodies.json'),
    buildInfo: getBuildInfo(),
    isWriteFrozen: () => registry.isWriteFrozen(),
    freezeWrites: (reason) => freezePluginWrites(reason),
    unfreezeWrites: () => unfreezePluginWrites(),
    prepareForPluginSwap: () => preparePluginForSwap(),
    getStatus: () => ({
      generationId,
      bootedAtMs,
      writeFrozen: registry.isWriteFrozen(),
      writeFreezeReason: registry.getWriteFreezeReason(),
      buildInfo: getBuildInfo(),
      configuredBodyIds: [...configuredBodyIds],
      bootFailures: bootFailures.map((failure) => ({ ...failure })),
      bodies: (registry.getEntries?.() ?? []).map((entry) => buildProbeBodyStatus(entry)),
    }),
  };
  const runtimeProbes = globalThis[RUNTIME_PROBES_KEY] ?? (globalThis[RUNTIME_PROBES_KEY] = new Map());
  runtimeProbes.set(probeKey, probe);

  // 在逆序 dispose 时最先同步触发 teardown（幂等），确保非 await 卸载后立刻进入 pendingShutdowns 串行队列。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => teardown());
  }

  runAllPumps().catch(reportDeliveryError);
}
