import { statSync } from 'node:fs';
import { createCheckpointStore } from '../../../gateway/checkpoint.js';

/**
 * 单路只读读档：复用 checkpoint 纯读 load()（低版本仅内存迁移），不建档、不写回、
 * 无 legacy 回退。读前后用 stat 复核 dev/ino/mtimeMs/size 四项，不一致重试一次；
 * 两轮都不一致时内容照常返回但 consistency 标 'unknown'，mtimeMs/sizeBytes 只取
 * 最终一轮的观测，不跨轮混用。load/stat 为测试注入点；stat 只需提供这四项字段。
 *
 * @param {string} statePath 身体存档绝对路径
 * @param {{ load?: () => object | null, stat?: (path: string) => { dev, ino, mtimeMs, size } }} [injections]
 * @returns {{ ok: boolean, checkpoint?: object, consistency: 'verified' | 'unknown' | 'failed',
 *   mtimeMs?: number, sizeBytes?: number, error?: { kind: 'missing' | 'permission' | 'corrupt'
 *   | 'version-too-new' | 'too-large', message: string } }}
 */
export function readBodySnapshot(statePath, { load, stat } = {}) {
  const statFile = stat ?? statSync;
  const loadCheckpoint = load ?? (() => createCheckpointStore({ statePath }).load());

  function failure(kind, error, before) {
    return {
      ok: false,
      consistency: 'failed',
      ...(before ? { mtimeMs: before.mtimeMs, sizeBytes: before.size } : {}),
      error: { kind, message: error instanceof Error ? error.message : String(error) },
    };
  }

  function classify(error) {
    if (error.code === 'ENOENT') return 'missing';
    if (error.code === 'EACCES' || error.code === 'EPERM') return 'permission';
    if (error.code === 'CHECKPOINT_TOO_LARGE') return 'too-large';
    if (typeof error.message === 'string' && error.message.startsWith('Unsupported')) return 'version-too-new';
    return 'corrupt';
  }

  function sameFile(before, after) {
    return before.dev === after.dev
      && before.ino === after.ino
      && before.mtimeMs === after.mtimeMs
      && before.size === after.size;
  }

  let last = null;
  for (let round = 0; round < 2; round += 1) {
    let before;
    try {
      before = statFile(statePath);
    } catch (error) {
      return failure(classify(error), error, null);
    }
    let checkpoint;
    try {
      checkpoint = loadCheckpoint();
    } catch (error) {
      return failure(classify(error), error, before);
    }
    if (checkpoint === null) {
      return failure('missing', new Error(`No body checkpoint at ${statePath}`), before);
    }
    let after;
    try {
      after = statFile(statePath);
    } catch (error) {
      return failure(classify(error), error, before);
    }
    last = { checkpoint, after };
    if (sameFile(before, after)) {
      return {
        ok: true,
        checkpoint,
        consistency: 'verified',
        mtimeMs: after.mtimeMs,
        sizeBytes: after.size,
      };
    }
  }

  return {
    ok: true,
    checkpoint: last.checkpoint,
    consistency: 'unknown',
    mtimeMs: last.after.mtimeMs,
    sizeBytes: last.after.size,
  };
}
