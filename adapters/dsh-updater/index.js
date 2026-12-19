import { homedir } from 'node:os';
import { join } from 'node:path';
import { createUpdateCoordinator, findRuntimeProbe } from './src/coordinator.js';
import {
  RPC_CHANNEL,
  createUpdaterConnectionHandler,
  createUpdaterHttpHandler,
  createUpdaterRpc,
} from './src/rpc.js';

export const name = 'dsh-body-updater';

function tryGetService(ctx, serviceName) {
  try {
    const value = ctx?.get?.(serviceName);
    return value ?? null;
  } catch {
    return null;
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function resolveUpdaterPaths(ctx = {}, config = {}) {
  const profileContext = tryGetService(ctx, 'profileContext');
  const dshHomePath = tryGetService(ctx, 'dshHomePath');
  const dshHomePathValue = typeof dshHomePath === 'function' ? dshHomePath() : dshHomePath;
  const dshHome = nonEmptyString(config.dshHome)
    ?? nonEmptyString(profileContext?.home)
    ?? nonEmptyString(dshHomePathValue)
    ?? nonEmptyString(process.env.DSH_HOME)
    ?? join(homedir(), '.dsh');
  const profileDir = nonEmptyString(config.profileDir)
    ?? nonEmptyString(profileContext?.dir)
    ?? nonEmptyString(profileContext?.profileDir)
    ?? null;
  const pluginsDir = nonEmptyString(config.pluginsDir) ?? join(dshHome, 'plugins');
  const rootStatePath = nonEmptyString(config.rootStatePath)
    ?? join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = nonEmptyString(config.updaterHome)
    ?? join(dshHome, 'dsh-body-updater');
  return { dshHome, profileDir, pluginsDir, rootStatePath, updaterHome };
}

function probeGenerationFor(rootStatePath) {
  try {
    const probe = findRuntimeProbe(rootStatePath);
    if (!probe) return null;
    if (typeof probe.generationId === 'string' && probe.generationId) return probe.generationId;
    return `${probe.pid ?? ''}:${probe.moduleUrl ?? ''}`;
  } catch {
    return null;
  }
}

async function reloadMovedPluginEntries(ctx, ids) {
  const loader = tryGetService(ctx, 'loader') ?? ctx?.loader ?? null;
  if (!loader || typeof loader.entries !== 'function') return;
  const wanted = new Set(Array.isArray(ids) ? ids : [ids]);
  const entries = [];
  for (const entry of loader.entries()) {
    const id = entry?.options?.id ?? entry?.id ?? null;
    if (!id || !wanted.has(id) || typeof entry.update !== 'function') continue;
    entries.push(entry);
  }
  for (const entry of entries) {
    const fiber = entry.fiber ?? null;
    let plugin = null;
    if (entry.moduleNamespace !== undefined && typeof loader.unwrapExports === 'function') {
      try { plugin = loader.unwrapExports(entry.moduleNamespace); } catch { plugin = null; }
    }
    const registry = entry.loader?.ctx?.registry ?? loader.ctx?.registry ?? ctx?.registry ?? null;
    let removed = null;
    if (plugin && registry && typeof registry.delete === 'function') {
      try { removed = registry.delete(plugin); } catch { removed = null; }
    }
    if (!removed && fiber && typeof fiber.dispose === 'function') {
      await fiber.dispose();
    }
    if (fiber && typeof fiber.await === 'function') {
      try { await fiber.await(); } catch { /* activation error surfaces on re-import */ }
    }
    await entry.update({}, false, true);
  }
  if (entries.length > 0 && typeof loader.await === 'function') await loader.await();
}

function wrapHmrReconcile(hmr, ctx, rootStatePath) {
  if (!hmr || typeof hmr.reconcileProfile !== 'function') return null;
  const invoke = async (ids) => {
    const before = probeGenerationFor(rootStatePath);
    const result = await hmr.reconcileProfile(ids);
    const restartReason = result && typeof result === 'object' ? result.restartReason : undefined;
    if (restartReason === undefined && probeGenerationFor(rootStatePath) === before) {
      await reloadMovedPluginEntries(ctx, ids);
    }
    return result;
  };
  return (ids) => {
    if (typeof hmr.runExclusive === 'function') {
      return hmr.runExclusive(() => invoke(ids));
    }
    return invoke(ids);
  };
}

function resolveReconcileFn(ctx, config, paths) {
  if (typeof config.reconcileFn === 'function') return config.reconcileFn;
  let hmrService = config.hmr ?? tryGetService(ctx, 'hmr');
  if (!hmrService && typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['hmr'], (hmrCtx) => {
        const bound = tryGetService(hmrCtx, 'hmr') ?? hmrCtx?.hmr ?? null;
        if (bound) hmrService = bound;
      });
    } catch {
      // HMR injection is optional; reconcileFn is only needed when an update runs.
    }
  }
  return (ids) => {
    const hmr = hmrService ?? tryGetService(ctx, 'hmr');
    if (!hmr || typeof hmr.reconcileProfile !== 'function') {
      throw new Error('Host HMR reconcileProfile service is unavailable');
    }
    const reconcile = wrapHmrReconcile(hmr, ctx, paths?.rootStatePath);
    return reconcile(ids);
  };
}

function registerWebRpc(ctx, webCtx, rpc) {
  const connection = tryGetService(webCtx, 'connection') ?? webCtx?.connection;
  const webServer = tryGetService(webCtx, 'webServer') ?? webCtx?.webServer;
  if (typeof webServer?.register === 'function' && typeof connection?.admit === 'function') {
    const handler = createUpdaterHttpHandler({ connection, rpc });
    const unregister = webServer.register({ kind: 'prefix', path: RPC_CHANNEL, handler });
    const cleanup = () => {
      try { unregister?.(); } catch { /* ignore */ }
    };
    if (typeof webCtx?.effect === 'function') {
      webCtx.effect(() => () => cleanup());
    } else if (typeof ctx?.effect === 'function') {
      ctx.effect(() => () => cleanup());
    }
    return true;
  }
  if (typeof connection?.rpc?.handle === 'function') {
    const handler = createUpdaterConnectionHandler({ rpc });
    const unregister = connection.rpc.handle(RPC_CHANNEL, handler);
    const cleanup = () => {
      try { unregister?.(); } catch { /* ignore */ }
    };
    if (typeof webCtx?.effect === 'function') {
      webCtx.effect(() => () => cleanup());
    } else if (typeof ctx?.effect === 'function') {
      ctx.effect(() => () => cleanup());
    }
    return true;
  }
  return false;
}

export async function apply(ctx, config = {}) {
  const options = config ?? {};
  const paths = resolveUpdaterPaths(ctx, options);
  const reconcileFn = resolveReconcileFn(ctx, options, paths);
  const coordinator = createUpdateCoordinator({
    dshHome: paths.dshHome,
    profileDir: paths.profileDir,
    pluginsDir: paths.pluginsDir,
    rootStatePath: paths.rootStatePath,
    updaterHome: paths.updaterHome,
    reconcileFn,
    now: typeof options.now === 'function' ? options.now : Date.now,
    logger: options.logger ?? console,
    preflightRunner: options.preflightRunner ?? null,
    httpProbeTimeoutMs: options.httpProbeTimeoutMs,
  });
  try {
    coordinator.recoverInterruptedState();
  } catch (error) {
    try {
      (options.logger ?? console).warn?.('[dsh-body-updater] failed to recover interrupted state', error);
    } catch {
      // ignore logging failure
    }
  }
  const rpc = createUpdaterRpc({ coordinator, logger: options.logger ?? console });
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['connection', 'webServer'], (webCtx) => {
      registerWebRpc(ctx, webCtx, rpc);
    });
  } else {
    registerWebRpc(ctx, ctx, rpc);
  }
}

export { RPC_CHANNEL };
