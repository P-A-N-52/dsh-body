import { existsSync, readFileSync, watch } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const SCRIPT_OR_PARAM_RE = /\.(?:[cm]?js|ts)$|\.parameters\.json$/;

function isIgnoredFilename(filename) {
  return !filename
    || filename.startsWith('.')
    || filename.endsWith('~')
    || filename.includes('.tmp.')
    || filename.includes('.bak.');
}

function addDirRule(rulesByDir, dirPath) {
  const key = resolve(dirPath);
  let rule = rulesByDir.get(key);
  if (!rule) {
    rule = {
      dir: key,
      matchBodiesJson: false,
      manifestFiles: new Map(),
      scriptBodies: new Set(),
    };
    rulesByDir.set(key, rule);
  }
  return rule;
}

/**
 * 可选开发态文件监听热重载器（默认关闭，仅在显式开启 watch 时启用）：
 * 监听 bodies.json、清单、器官脚本与同目录 *.parameters.json，防抖后走受控预检重载。
 * 绝不监听或因 body-state.json 写盘触发自激循环；脚本写坏时预检报错且不中断运行中的身体。
 */
export function createBodyHotReloader({
  registry,
  debounceMs = 300,
  refreshParameters = false,
  logger = console,
  onReload = null,
  onError = null,
} = {}) {
  const resolvedDebounceMs = Number.isInteger(debounceMs) && debounceMs >= 10 ? debounceMs : 300;
  const watchers = new Map();
  let rulesByDir = new Map();
  let debounceTimer = null;
  let running = null;
  let closed = false;
  let pendingFull = false;
  const pendingBodyIds = new Set();

  function buildRules() {
    const next = new Map();
    const targets = registry.getWatchTargets?.();
    if (!targets) return next;

    if (targets.bodiesJsonPath) {
      const bodiesDir = dirname(targets.bodiesJsonPath);
      if (existsSync(bodiesDir)) {
        addDirRule(next, bodiesDir).matchBodiesJson = true;
      }
    }

    for (const body of targets.bodies ?? []) {
      for (const manifestPath of body.manifestPaths ?? []) {
        const dir = dirname(manifestPath);
        if (!existsSync(dir)) continue;
        const rule = addDirRule(next, dir);
        const file = basename(manifestPath);
        let owners = rule.manifestFiles.get(file);
        if (!owners) {
          owners = new Set();
          rule.manifestFiles.set(file, owners);
        }
        owners.add(body.id);
      }
      for (const watchDir of body.watchDirs ?? []) {
        if (!existsSync(watchDir)) continue;
        addDirRule(next, watchDir).scriptBodies.add(body.id);
      }
    }
    return next;
  }

  function scheduleFlush() {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      flush();
    }, resolvedDebounceMs);
    debounceTimer.unref?.();
  }

  function handleFsEvent(dirKey, rawFilename) {
    if (closed || typeof rawFilename !== 'string') return;
    const filename = basename(rawFilename);
    if (isIgnoredFilename(filename)) return;
    const rule = rulesByDir.get(dirKey);
    if (!rule) return;

    let matched = false;
    if (rule.matchBodiesJson && filename === 'bodies.json') {
      pendingFull = true;
      matched = true;
    } else if (rule.manifestFiles.has(filename)) {
      for (const id of rule.manifestFiles.get(filename)) pendingBodyIds.add(id);
      matched = true;
    } else if (rule.scriptBodies.size > 0 && SCRIPT_OR_PARAM_RE.test(filename)) {
      for (const id of rule.scriptBodies) pendingBodyIds.add(id);
      matched = true;
    }
    if (matched) scheduleFlush();
  }

  function syncWatchers() {
    if (closed) return;
    rulesByDir = buildRules();

    for (const [dirKey, watcher] of [...watchers.entries()]) {
      if (!rulesByDir.has(dirKey)) {
        try { watcher.close(); } catch { /* ignore */ }
        watchers.delete(dirKey);
      }
    }

    for (const dirKey of rulesByDir.keys()) {
      if (watchers.has(dirKey)) continue;
      try {
        const watcher = watch(dirKey, { persistent: false }, (_eventType, filename) => {
          handleFsEvent(dirKey, typeof filename === 'string' ? filename : null);
        });
        watcher.on('error', (error) => {
          logger?.warn?.(`[dsh-body] watch error on ${dirKey}:`, error instanceof Error ? error.message : String(error));
        });
        watchers.set(dirKey, watcher);
      } catch (error) {
        logger?.warn?.(`[dsh-body] failed to watch ${dirKey}:`, error instanceof Error ? error.message : String(error));
      }
    }
  }

  function isSelfWrittenBodiesJson() {
    const targets = registry.getWatchTargets?.();
    const bodiesJsonPath = targets?.bodiesJsonPath;
    const lastWrite = registry.getLastInternalBodiesJsonWrite?.();
    if (!bodiesJsonPath || !lastWrite || !existsSync(bodiesJsonPath)) return false;
    const windowMs = Math.max(resolvedDebounceMs * 5, 2500);
    if (Date.now() - lastWrite.atMs > windowMs) return false;
    try {
      return readFileSync(bodiesJsonPath, 'utf8') === lastWrite.content;
    } catch {
      return false;
    }
  }

  function flush() {
    if (closed || running) return;
    const doFull = pendingFull;
    const ids = [...pendingBodyIds];
    pendingFull = false;
    pendingBodyIds.clear();
    if (!doFull && ids.length === 0) return;
    if (doFull && ids.length === 0 && isSelfWrittenBodiesJson()) return;

    running = (async () => {
      try {
        let result;
        if (doFull) {
          result = await registry.reloadBody({ reloadTopology: true, refreshParameters });
        } else if (ids.length === 1) {
          result = await registry.reloadBody({ bodyId: ids[0], refreshParameters });
        } else {
          result = await registry.reloadBody({ all: true, refreshParameters });
        }
        syncWatchers();
        onReload?.(result);
      } catch (error) {
        if (error?.code === 'dsh-body/stopping') return;
        if (onError) {
          onError(error);
        } else {
          logger?.warn?.(
            '[dsh-body] 热重载失败（已保留当前运行中的身体）:',
            error instanceof Error ? error.message : String(error),
          );
        }
      } finally {
        running = null;
        if (!closed && (pendingFull || pendingBodyIds.size > 0)) {
          scheduleFlush();
        }
      }
    })();
  }

  syncWatchers();

  return {
    refresh: syncWatchers,
    close() {
      closed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      pendingFull = false;
      pendingBodyIds.clear();
      for (const watcher of watchers.values()) {
        try { watcher.close(); } catch { /* ignore */ }
      }
      watchers.clear();
      return running ? running.catch(() => undefined) : Promise.resolve();
    },
  };
}
