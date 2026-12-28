import { fileURLToPath } from 'node:url';
import { serialize as v8Serialize } from 'node:v8';
import { Worker } from 'node:worker_threads';

export function formatError(error) {
  const parts = [];
  const seen = new Set();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (current.message) parts.push(String(current.message));
    current = current.cause;
  }
  return parts.length ? parts.join(': ') : String(error);
}

function buildWorkerTraceConfig(telemetry) {
  if (!telemetry) return null;
  if (telemetry.stages || telemetry.perModule || telemetry.measureMessageBytes || telemetry.trackGcHeap || telemetry.inspector) {
    return {
      stages: Boolean(telemetry.stages),
      perModule: Boolean(telemetry.perModule),
      measureMessageBytes: Boolean(telemetry.measureMessageBytes),
      trackGcHeap: Boolean(telemetry.trackGcHeap),
      inspector: Boolean(telemetry.inspector),
    };
  }
  return null;
}

export function createBodyRunner({ scripts, scriptTimeoutMs, thermalDefaults, captureParameterFiles = false, parameterFiles = null, telemetry = null }) {
  const traceConfig = buildWorkerTraceConfig(telemetry);
  const recordRunnerTiming = Boolean(traceConfig?.stages);
  const measureMessageBytes = Boolean(traceConfig?.measureMessageBytes);
  const scriptHeartbeatLabels = new Array(scripts.length);
  let workerConfig = { profile: null, parameters: null, nsfw: false, nsfwSexual: false, nsfwLactation: false };
  let worker;
  let pending;
  let termination;
  let closed = false;
  let workerGeneration = 0;
  let lastWorkerThreadId = null;
  let requestSeq = 0;
  let lastHeartbeatTrace = null;

  function resolveScriptHeartbeatLabel(scriptIndex) {
    let cached = scriptHeartbeatLabels[scriptIndex];
    if (cached === undefined) {
      const entry = scripts[scriptIndex];
      cached = entry?.url ? `heartbeat ${fileURLToPath(entry.url)}` : `heartbeat #${scriptIndex}`;
      scriptHeartbeatLabels[scriptIndex] = cached;
    }
    return cached;
  }

  function resolvePendingLabel(state) {
    return state.scriptIndex >= 0 ? resolveScriptHeartbeatLabel(state.scriptIndex) : state.label;
  }

  function settle(error, result) {
    if (!pending) return;
    const { timer, reject, resolve } = pending;
    pending = null;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(result);
  }

  function discard(instance, error) {
    if (worker !== instance) return;
    worker = null;
    termination = instance.terminate();
    settle(error);
  }

  function resetDeadline(state, label, scriptIndex = -1) {
    state.label = label;
    state.scriptIndex = scriptIndex;
    state.timer.refresh();
  }

  function open() {
    workerGeneration += 1;
    const workerData = {
      scripts,
      thermalDefaults,
      captureParameterFiles,
      parameterFiles,
      profile: workerConfig.profile,
      parameters: workerConfig.parameters,
      nsfw: workerConfig.nsfw,
      nsfwSexual: workerConfig.nsfwSexual,
      nsfwLactation: workerConfig.nsfwLactation,
      ...(traceConfig ? { trace: traceConfig } : {}),
    };
    const instance = new Worker(new URL('./body-worker.js', import.meta.url), {
      workerData,
      name: 'dsh-body',
    });
    lastWorkerThreadId = instance.threadId;
    instance.on('message', ({ diagnostic, label, scriptIndex, error, result, _trace }) => {
      if (worker !== instance) return;
      if (diagnostic) {
        console.warn(diagnostic);
        return;
      }
      if (!pending) return;
      if (scriptIndex !== undefined) {
        if (pending.trace) {
          pending.trace.labelMessageCount += 1;
          if (measureMessageBytes) {
            pending.trace.labelBytes += v8Serialize({ scriptIndex }).byteLength;
          }
        }
        resetDeadline(pending, null, scriptIndex);
      } else if (label) {
        if (pending.trace) {
          pending.trace.labelMessageCount += 1;
          if (measureMessageBytes) {
            pending.trace.labelBytes += v8Serialize({ label }).byteLength;
          }
        }
        resetDeadline(pending, label, -1);
      } else if (error) {
        discard(instance, error);
      } else {
        if (pending.trace) {
          pending.trace.tMainRecv = process.hrtime.bigint();
          pending.trace.worker = _trace ?? null;
          if (pending.operation === 'heartbeat') {
            lastHeartbeatTrace = pending.trace;
          }
        }
        if (pending.operation === 'heartbeatBatch' && result?.failedAt && !result.failedAt.fatal) {
          worker = null;
          termination = instance.terminate();
        }
        settle(null, result);
      }
    });
    instance.on('error', (error) => discard(instance, error));
    instance.on('exit', (code) => {
      if (worker !== instance) return;
      worker = null;
      settle(new Error(`BodyWorker exited without a result (code ${code})`));
    });
    return instance;
  }

  async function request(operation, input) {
    if (termination) await termination;
    if (closed) throw new Error('Body Gateway is stopping');
    if (pending) throw new Error('BodyWorker already has a request in progress');
    const seq = ++requestSeq;
    let workerSpawnMs = 0;
    if (!worker) {
      if (recordRunnerTiming) {
        const tSpawnStart = process.hrtime.bigint();
        worker = open();
        workerSpawnMs = Number(process.hrtime.bigint() - tSpawnStart) / 1e6;
      } else {
        worker = open();
      }
    }
    const instance = worker;
    const reqTrace = recordRunnerTiming && operation === 'heartbeat'
      ? {
        operation,
        requestSeq: seq,
        workerGeneration,
        workerThreadId: instance.threadId,
        workerSpawnMs,
        tPostStart: 0n,
        tPostEnd: 0n,
        tMainRecv: 0n,
        inboundBytes: null,
        labelMessageCount: 0,
        labelBytes: measureMessageBytes ? 0 : null,
        worker: null,
      }
      : null;
    if (operation === 'heartbeat' && recordRunnerTiming) {
      lastHeartbeatTrace = null;
    }
    return new Promise((resolve, reject) => {
      const state = {
        resolve,
        reject,
        timer: null,
        operation,
        label: operation,
        scriptIndex: -1,
        trace: reqTrace,
      };
      state.timer = setTimeout(() => {
        discard(instance, new Error(`${resolvePendingLabel(state)} timed out after ${scriptTimeoutMs} ms`));
      }, scriptTimeoutMs);
      pending = state;
      try {
        if (reqTrace) {
          if (measureMessageBytes) reqTrace.inboundBytes = v8Serialize(input).byteLength;
          reqTrace.tPostStart = process.hrtime.bigint();
          instance.postMessage({ operation, input });
          reqTrace.tPostEnd = process.hrtime.bigint();
        } else {
          instance.postMessage({ operation, input });
        }
      } catch (error) {
        discard(instance, error);
      }
    });
  }

  async function profilerControl(command) {
    if (!worker || closed) return { supported: false, reason: 'worker-not-running' };
    return request('profilerControl', command);
  }

  async function close() {
    closed = true;
    if (worker) discard(worker, new Error('Body Gateway is stopping'));
    await termination;
  }

  return {
    describe: (config) => {
      if (config !== undefined) {
        workerConfig = {
          profile: config?.profile ?? null,
          parameters: config?.parameters ?? null,
          nsfw: config?.nsfw === null ? null : Boolean(config?.nsfw),
          nsfwSexual: config?.nsfwSexual === null ? null : Boolean(config?.nsfwSexual),
          nsfwLactation: config?.nsfwLactation === null ? null : Boolean(config?.nsfwLactation),
        };
      }
      return request('describe');
    },
    createInitialParts: () => request('createInitialParts'),
    captureParameters: () => request('captureParameters'),
    migrateParts: (input) => request('migrateParts', input),
    initialize: (url, snapshot, context) => request('initialize', { url, snapshot, context }),
    heartbeat: (input) => request('heartbeat', input),
    heartbeatBatch: (input) => request('heartbeatBatch', input),
    profilerControl,
    getLastHeartbeatTrace: () => lastHeartbeatTrace,
    getWorkerInfo: () => ({
      workerGeneration,
      workerThreadId: worker?.threadId ?? lastWorkerThreadId,
      requestSeq,
    }),
    close,
  };
}
