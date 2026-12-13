/**
 * 可复用同步私有文件写原语（宿主无关，T9 实例注册表同样复用）。
 *
 * writeFileLocked(path, makeContent, { baseVersion } = {})：
 * - 先以 openSync('<path>.lock', 'wx') 取跨进程排他锁；锁冲突即返回 locked，
 *   不等待不抢占；锁文件遗留由用户手工清理，本原语绝不清理非自己持有的锁。
 * - 锁内依次：lstat 检查目标（存在时必须是非符号链接的普通文件，符号链接/目录等
 *   一律拒绝不跟随）→ 读当前文本（ENOENT 视为 null）→ 版本复核 →
 *   调同步 makeContent(currentTextOrNull) 算出新文本 → 写临时文件（'<path>.tmp'，wx，
 *   0600，经 writeFileSync 的 fd 重载循环写全，短写/写不满即抛错进失败路径）+ rename 原子替换。
 * - baseVersion 三态：省略该键 = 不做版本校验，仅锁保护原子写；显式 null = 新建语义，
 *   要求目标不存在（已存在 → conflict）；版本对象 { sizeBytes, digest } = 与当前内容的
 *   sha256 摘要 + 字节长度比对，不一致 → conflict。等长同 mtime 的外部改动因此可被检出。
 * - makeContent 返回值必须是字符串，否则 invalid 不落盘；回调抛出的异常原样上抛，
 *   原文件不动；写失败清理自己创建的临时文件、原文件不动。
 * - finally 只在自己持有锁时 close + 删除锁文件；外来锁/外来临时文件一律不碰。
 *
 * 返回 { ok: true, version: { sizeBytes, digest } } 或
 * { ok: false, error: { kind: 'locked' | 'conflict' | 'invalid' | 'io', message } }。
 * digest 形如 'sha256:<hex>'，为文件内容的摘要而非 mtime/size 代理。
 */

import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

function digestOf(text) {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex');
}

function result(error) {
  return { ok: false, error };
}

/**
 * 锁内读改写 + 原子替换的私有文件写原语。
 * @param {string} path 目标文件路径（须位于已存在的目录内，目录本身不创建）
 * @param {(currentText: string | null) => string} makeContent 同步回调，入参为锁内读到的
 *   当前文本（目标不存在为 null），返回要写出的完整新文本
 * @param {{ baseVersion?: { sizeBytes: number, digest: string } | null }} [options]
 * @returns {{ ok: true, version: { sizeBytes: number, digest: string } }
 *   | { ok: false, error: { kind: 'locked' | 'conflict' | 'invalid' | 'io', message: string } }}
 */
export function writeFileLocked(path, makeContent, options = {}) {
  if (typeof path !== 'string' || path.length === 0) {
    throw new TypeError('writeFileLocked: path 必须是非空字符串');
  }
  if (typeof makeContent !== 'function') {
    throw new TypeError('writeFileLocked: makeContent 必须是同步回调函数');
  }
  // 省略键与显式 null 必须区分：省略 = 不校验，null = 新建语义。
  const hasBaseVersion = Object.hasOwn(options, 'baseVersion');
  const baseVersion = options.baseVersion;

  const lockPath = path + '.lock';
  const tempPath = path + '.tmp';
  let lockFd = null;
  let lockHeld = false;
  try {
    try {
      lockFd = openSync(lockPath, 'wx');
      lockHeld = true;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        return result({ kind: 'locked', message: `锁文件已存在，另一进程正在写入或遗留锁：${lockPath}` });
      }
      return result({ kind: 'io', message: `无法创建锁文件 ${lockPath}：${err.message}` });
    }

    // 目标边界：存在时必须是非符号链接的普通文件，符号链接拒绝不跟随。
    let st = null;
    try {
      st = lstatSync(path);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        return result({ kind: 'io', message: `无法检查目标文件 ${path}：${err.message}` });
      }
    }
    if (st !== null && (st.isSymbolicLink() || !st.isFile())) {
      return result({ kind: 'invalid', message: `目标路径不是普通文件（符号链接/目录等拒绝写入）：${path}` });
    }

    // 锁内读当前文本；读取中途目标消失按不存在处理，版本复核会照常判 conflict。
    let current = null;
    try {
      current = readFileSync(path, 'utf8');
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        return result({ kind: 'io', message: `无法读取目标文件 ${path}：${err.message}` });
      }
    }

    if (hasBaseVersion) {
      if (baseVersion === null) {
        if (current !== null) {
          return result({ kind: 'conflict', message: `目标文件已存在，新建语义拒绝覆盖：${path}` });
        }
      } else {
        if (current === null) {
          return result({ kind: 'conflict', message: `目标文件已被外部删除，与所持版本不符：${path}` });
        }
        const actual = { sizeBytes: Buffer.byteLength(current), digest: digestOf(current) };
        if (!baseVersion || baseVersion.sizeBytes !== actual.sizeBytes || baseVersion.digest !== actual.digest) {
          return result({ kind: 'conflict', message: `目标文件内容已被外部改动，与所持版本不符：${path}` });
        }
      }
    }

    // 版本复核与内容计算同锁：makeContent 在锁内拿到的是经复核的当前文本。
    const content = makeContent(current);
    if (typeof content !== 'string') {
      return result({ kind: 'invalid', message: `makeContent 必须返回字符串，收到 ${typeof content}` });
    }

    let tempFd = null;
    try {
      tempFd = openSync(tempPath, 'wx', 0o600);
      writeFileSync(tempFd, content, { encoding: 'utf8' });
      closeSync(tempFd);
      tempFd = null;
      renameSync(tempPath, path);
      const version = { sizeBytes: Buffer.byteLength(content), digest: digestOf(content) };
      return { ok: true, version };
    } catch (err) {
      if (tempFd !== null) {
        try {
          closeSync(tempFd);
        } catch {
          // 关闭失败不影响错误归类，fd 随进程退出回收。
        }
      }
      // 只清理自己这轮创建的临时文件；外来残留（锁内唯一写手不可能在写）原样保留。
      try {
        if (existsSync(tempPath) && err && err.code !== 'EEXIST') {
          rmSync(tempPath);
        }
      } catch {
        // 清理失败不遮盖原始错误。
      }
      return result({ kind: 'io', message: `原子写入 ${path} 失败：${err.message}` });
    }
  } finally {
    if (lockHeld) {
      // 顺序 close + 删除；任一步失败都不遮盖主结果，遗留锁文件由用户手工清理。
      try {
        closeSync(lockFd);
      } catch {
        // 忽略：fd 随进程退出回收。
      }
      try {
        rmSync(lockPath);
      } catch {
        // 忽略：锁文件遗留由用户手工清理（契约语义）。
      }
    }
  }
}
