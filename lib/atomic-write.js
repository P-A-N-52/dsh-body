import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';

const defaultFsOps = Object.freeze({
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
});

const unsupportedDirectorySyncCodes = new Set([
  'EINVAL',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EBADF',
  'EISDIR',
  'ENOSYS',
]);

function syncDirectory(directory, fsOps, platform) {
  if (platform === 'win32') return;
  let fd;
  try {
    fd = fsOps.openSync(directory, 'r');
  } catch (error) {
    if (unsupportedDirectorySyncCodes.has(error?.code)) return;
    throw error;
  }
  try {
    fsOps.fsyncSync(fd);
  } catch (error) {
    if (!unsupportedDirectorySyncCodes.has(error?.code)) throw error;
  } finally {
    fsOps.closeSync(fd);
  }
}

/**
 * 原子替换文本文件：独占创建唯一临时文件，写入并 fsync 后 rename 覆盖目标，
 * POSIX 上再 fsync 父目录（Windows 跳过目录同步）。rename 前失败会清理临时文件
 * 并保留旧目标文件。
 */
export function writeTextAtomically(filePath, contents, {
  fsOps = defaultFsOps,
  platform = process.platform,
  randomId = randomUUID,
} = {}) {
  const dir = dirname(filePath);
  fsOps.mkdirSync(dir, { recursive: true });
  let tempPath = null;
  let fd = null;
  let renamed = false;
  try {
    for (let attempt = 0; ; attempt += 1) {
      const candidate = join(dir, `.${basename(filePath)}.tmp-${process.pid}-${randomId()}`);
      try {
        fd = fsOps.openSync(candidate, 'wx');
        tempPath = candidate;
        break;
      } catch (error) {
        if (error?.code !== 'EEXIST' || attempt >= 7) throw error;
      }
    }
    try {
      fsOps.writeFileSync(fd, contents, 'utf8');
      fsOps.fsyncSync(fd);
    } finally {
      const openFd = fd;
      fd = null;
      fsOps.closeSync(openFd);
    }
    fsOps.renameSync(tempPath, filePath);
    renamed = true;
    syncDirectory(dir, fsOps, platform);
  } catch (error) {
    if (!renamed && tempPath !== null) {
      try {
        fsOps.rmSync(tempPath, { force: true });
      } catch {
        // 清理失败不掩盖原始错误。
      }
    }
    throw error;
  }
}

export function writeJsonAtomically(filePath, data, options) {
  return writeTextAtomically(filePath, `${JSON.stringify(data, null, 2)}\n`, options);
}
