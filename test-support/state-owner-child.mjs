// 子进程帮手：在独立进程里挂载一具真实 Gateway（hold/probe），或仅经
// acquireStateOwner 持有/探测存档写锁（owner-hold/owner-try/owner-race），用于跨进程单写者验收。
// 用法:
//   node test-support/state-owner-child.mjs <hold|probe> <manifestPath> <statePath> [actionId:type]
//   node test-support/state-owner-child.mjs <owner-hold|owner-try> <statePath>
//   node test-support/state-owner-child.mjs owner-race <statePath>
// 协议: stdout 每行一条 JSON。hold 就绪后持续持有存档直到进程被杀或 stdin 结束；probe 结算后立即 stop 退出；
// owner-race 先报 waiting，收到 stdin 数据后同时发起获取：成功者报 ready 并持有到 stdin 结束，
// 失败者报 fail 后以退出码 2 退出。
import { acquireStateOwner } from '../gateway/state-owner.js';

console.log = () => {};
console.warn = () => {};

const [, , mode, ...args] = process.argv;

function report(status, extra = {}) {
  process.stdout.write(`${JSON.stringify({ status, ...extra })}\n`);
}

function serializeError(error) {
  const out = {
    name: error?.name ?? null,
    message: error?.message ?? String(error),
    code: error?.code ?? null,
  };
  if (error && 'errcode' in error) out.errcode = error.errcode;
  if (error && 'errstr' in error) out.errstr = error.errstr;
  if (error?.cause) out.cause = serializeError(error.cause);
  return out;
}

if (mode === 'owner-hold' || mode === 'owner-try') {
  const [statePath] = args;
  try {
    const facade = acquireStateOwner(statePath);
    if (mode === 'owner-try') {
      facade.release();
      report('acquired', { canonicalPath: facade.canonicalPath, lockPath: facade.lockPath });
    } else {
      report('ready', { canonicalPath: facade.canonicalPath, lockPath: facade.lockPath });
      process.stdin.on('end', () => {
        facade.release();
        process.stdout.write(`${JSON.stringify({ status: 'released' })}\n`, () => process.exit(0));
      });
      process.stdin.resume();
    }
  } catch (error) {
    report('fail', { error: serializeError(error) });
    process.exitCode = 2;
  }
} else if (mode === 'owner-race') {
  const [statePath] = args;
  let started = false;
  let facade = null;
  report('waiting');
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', () => {
    if (started) return;
    started = true;
    try {
      facade = acquireStateOwner(statePath);
      report('ready', { canonicalPath: facade.canonicalPath, lockPath: facade.lockPath });
    } catch (error) {
      report('fail', { error: serializeError(error) });
      process.exitCode = 2;
      process.stdin.destroy();
    }
  });
  process.stdin.on('end', () => {
    if (!facade) {
      if (!started) {
        report('fail', { code: null, message: 'stdin ended before the start signal' });
        process.exitCode = 3;
      }
      return;
    }
    facade.release();
    process.stdout.write(`${JSON.stringify({ status: 'released' })}\n`, () => process.exit(0));
  });
} else {
  const [manifestPath, statePath, actSpec] = args;
  const { startGateway } = await import('../gateway.js');

  // 子进程与父进程接管重启共用同一固定墙钟：动作排期按存档 wallTimeMs 取整轮数，
  // 真实时钟跨过一个心跳间隔会让接管侧第一 tick 的目标晚一拍，
  // 在途动作落到第二轮才结算，破坏「一轮即 applied」的确定性验收。
  const fixedNow = () => 1_700_000_000_000;

  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    heartbeatIntervalMs: 25,
    autoTick: false,
    now: fixedNow,
  });

  gateway.ready.then(async (info) => {
    if (!info) {
      report('fail', { code: null, message: 'stopped before becoming ready' });
      process.exit(3);
      return;
    }
    if (mode === 'probe') {
      await gateway.stop();
      report('acquired', { port: info.port });
      process.exit(0);
      return;
    }
    report('ready', { port: info.port });
    if (typeof actSpec === 'string' && actSpec.includes(':')) {
      const [id, type] = actSpec.split(':');
      const receipt = gateway.submitAction({ id, type });
      report('acted', { id, statusCode: receipt.statusCode });
    }
    process.stdin.resume();
  }).catch((error) => {
    report('fail', { code: error?.code ?? null, message: error?.message ?? String(error) });
    if (mode === 'probe') process.exit(2);
    process.stdin.resume();
  });
}
