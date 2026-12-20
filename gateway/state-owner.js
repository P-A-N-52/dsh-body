import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const STATE_IN_USE_CODE = 'DSH_STATE_IN_USE';
export const STATE_HARDLINKED_CODE = 'DSH_STATE_HARDLINKED';
export const STATE_UNRESOLVABLE_CODE = 'DSH_STATE_UNRESOLVABLE_PATH';
const SQLITE_BUSY = 5;
// 连接级短忙等（毫秒）：并发首启的共享→排他锁升级竞态交给 SQLite 重试串行化，
// 胜者先持锁，败者等待超时后仍以 SQLITE_BUSY 映射为 DSH_STATE_IN_USE。
// 50 ms 是本机多进程压测支持的工程取值，不是经证明的最优值。
const SQLITE_BUSY_TIMEOUT_MS = 50;

function createUnresolvableStateError(statePath, cause) {
  const error = new Error(
    `Refusing to use a body state path that cannot be resolved to a real path: ${statePath}`,
  );
  error.code = STATE_UNRESOLVABLE_CODE;
  error.cause = cause;
  return error;
}

/**
 * 把调用方给定的存档路径规范为真实路径：已存在的最近祖先取 realpath（解开目录与
 * 文件软链接），不存在的尾部按原样拼接；Windows 上转小写。规范路径用于归属判定
 * 与实际原子替换，保证别名路径落到同一份锁、同一个落点。
 * 悬空或无法解析的软链接（含路径中间成分）明确拒绝，不降级为词法路径。
 */
export function canonicalStatePath(statePath) {
  const absolute = resolve(statePath);
  let ancestor = absolute;
  for (;;) {
    try {
      lstatSync(ancestor);
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
  }
  let canonicalAncestor;
  try {
    canonicalAncestor = realpathSync.native(ancestor);
  } catch (error) {
    throw createUnresolvableStateError(ancestor, error);
  }
  const canonical = resolve(canonicalAncestor, relative(ancestor, absolute));
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function isSqliteBusy(error) {
  return error?.code === 'ERR_SQLITE_ERROR'
    && typeof error.errcode === 'number'
    && (error.errcode & 0xff) === SQLITE_BUSY;
}

function createStateInUseError(lockPath, cause) {
  const error = new Error(`Body state is already owned by another running instance: ${lockPath}`);
  error.code = STATE_IN_USE_CODE;
  error.cause = cause;
  return error;
}

function createHardlinkedStateError(canonicalPath) {
  const error = new Error(
    `Refusing to mount a body state with multiple hard links: ${canonicalPath}. `
    + 'Atomic replacement would diverge the copies; keep exactly one link.',
  );
  error.code = STATE_HARDLINKED_CODE;
  return error;
}

class OwnerRecord {
  constructor({ canonicalPath, lockPath, database }) {
    this.canonicalPath = canonicalPath;
    this.lockPath = lockPath;
    this.database = database;
    this.unreleasedFacades = 0;
    this.liveReservation = null;
    this.released = false;
  }

  maybeDrop() {
    if (this.released) return;
    if (this.unreleasedFacades > 0 || this.liveReservation !== null) return;
    this.released = true;
    try {
      this.database.exec('COMMIT');
    } catch (error) {
      console.warn(`Could not commit the body state owner transaction at ${this.lockPath}`, error);
    }
    try {
      this.database.close();
    } catch (error) {
      console.warn(`Could not close the body state owner lock at ${this.lockPath}`, error);
    }
  }
}

function assertNoHardlinks(canonicalPath) {
  let stats;
  try {
    stats = statSync(canonicalPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  if (stats.nlink > 1) {
    throw createHardlinkedStateError(canonicalPath);
  }
}

const recordByReservation = new WeakMap();

function makeReservation(record) {
  if (record.released) {
    throw new Error(`Body state ownership of ${record.canonicalPath} was already released`);
  }
  if (record.liveReservation !== null) {
    throw new Error(`Body state ${record.canonicalPath} already has a live state-owner reservation`);
  }
  const reservation = {
    statePath: record.canonicalPath,
    dispose() {
      if (record.liveReservation !== reservation) return;
      record.liveReservation = null;
      record.maybeDrop();
    },
  };
  record.liveReservation = reservation;
  recordByReservation.set(reservation, record);
  return reservation;
}

function makeFacade(record) {
  record.unreleasedFacades += 1;
  let releaseCalled = false;
  const facade = {
    canonicalPath: record.canonicalPath,
    lockPath: record.lockPath,
    reserve() {
      return makeReservation(record);
    },
    release() {
      if (releaseCalled) return;
      releaseCalled = true;
      record.unreleasedFacades -= 1;
      record.maybeDrop();
    },
  };
  return facade;
}

function adoptReservation(reservation, statePath) {
  const record = reservation ? recordByReservation.get(reservation) : null;
  if (!record) {
    throw new TypeError('stateOwnerReservation is not an active reservation produced by reserveStateOwner');
  }
  const canonicalPath = canonicalStatePath(statePath);
  if (canonicalPath !== record.canonicalPath) {
    throw new TypeError(
      `stateOwnerReservation belongs to ${record.canonicalPath}, not ${canonicalPath}: handoff only transfers the same path`,
    );
  }
  if (record.liveReservation !== reservation) {
    throw new Error(`The state-owner reservation for ${record.canonicalPath} is no longer active`);
  }
  if (record.unreleasedFacades > 0) {
    throw new Error(
      `Refusing to attach body state ownership of ${record.canonicalPath} while the previous instance is still active`,
    );
  }
  assertNoHardlinks(canonicalPath);
  return makeFacade(record);
}

// 管理交接能力只在进程内部流通：gateway 对象 → owner facade 的映射不进公开 API，
// 不随 getState()/schema 等正常路径暴露，也不可被调用端取出后绕过 stop 释放所有权。
const ownersByGateway = new WeakMap();

export function registerStateOwnerGateway(gateway, owner) {
  if (!owner) return;
  ownersByGateway.set(gateway, owner);
}

/**
 * 把已注册实例的 owner facade 转注到别名对象（HTTP 外壳包裹 runtime 内核的场景）：
 * 两个键指向同一 facade，reserveStateOwner 对两者语义一致，所有权仍只随
 * stop/启动失败释放，不新增任何取出 facade 的公开通道。
 */
export function aliasStateOwnerGateway(registered, alias) {
  const owner = ownersByGateway.get(registered);
  if (!owner) return;
  ownersByGateway.set(alias, owner);
}

/**
 * 为已注册的 Gateway 铸造同路径的独占交接预留。预留从铸造到 dispose 持续占住写权：
 * 排空原实例、替换、回滚与重启窗口内第三方无法抢占。继任实例在原实例完全释放
 * （stop 排空完成或启动失败自杀）后凭预留 attach；detach 后可用同一预留再次
 * attach（回滚场景）。同一存档同一时刻只允许一个活动预留；事务结束必须 dispose。
 */
export function reserveStateOwner(gateway) {
  const owner = ownersByGateway.get(gateway);
  if (!owner) {
    throw new TypeError('reserveStateOwner expects a gateway object registered with a state owner');
  }
  return owner.reserve();
}

/**
 * 独占获取一份身体存档的写权。在规范存档旁的持久 sidecar（`<statePath>.owner-lock`）
 * 上以 `BEGIN EXCLUSIVE` 持有 SQLite 事务锁：操作系统级 fcntl 锁，进程崩溃或被
 * SIGKILL 时由内核自动释放，不依赖 PID 猜测。只把 SQLITE_BUSY 映射为明确的
 * `DSH_STATE_IN_USE`，其余 SQLite/文件系统错误原样抛出；sidecar 只经 SQLite 访问，
 * 永不删除。返回的 `release()` 幂等，重复调用无效。
 *
 * 同一存档只允许一个活动写权：普通重复获取报占用，不凭路径复用写权；受控管理
 * 事务通过 `reserveStateOwner` 预留在排空原实例后显式交接同一路径。
 */
export function acquireStateOwner(statePath, { reservation = null } = {}) {
  if (reservation !== null && reservation !== undefined) {
    return adoptReservation(reservation, statePath);
  }
  const canonicalPath = canonicalStatePath(statePath);
  const lockPath = `${canonicalPath}.owner-lock`;
  mkdirSync(dirname(lockPath), { recursive: true });

  const database = new DatabaseSync(lockPath);
  try {
    database.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    database.exec('BEGIN EXCLUSIVE');
    database.exec('CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1))');
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // 未开启事务时回滚失败可忽略；连接照常关闭。
    }
    try {
      database.close();
    } catch {
      // 获取失败时尽力清理连接；sidecar 文件本身保留。
    }
    if (isSqliteBusy(error)) throw createStateInUseError(lockPath, error);
    throw error;
  }

  try {
    assertNoHardlinks(canonicalPath);
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // 尽力回滚。
    }
    try {
      database.close();
    } catch {
      // 尽力关闭。
    }
    throw error;
  }

  const record = new OwnerRecord({ canonicalPath, lockPath, database });
  return makeFacade(record);
}
