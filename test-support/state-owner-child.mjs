// 子进程帮手：在独立进程里挂载一具真实 Gateway，用于跨进程单写者验收。
// 用法: node test-support/state-owner-child.mjs <hold|probe> <manifestPath> <statePath> [actionId:type]
// 协议: stdout 每行一条 JSON。hold 就绪后持续持有存档直到进程被杀；probe 结算后立即 stop 退出。
import { startGateway } from '../gateway.js';

console.log = () => {};
console.warn = () => {};

const [, , mode, manifestPath, statePath, actSpec] = process.argv;

function report(status, extra = {}) {
  process.stdout.write(`${JSON.stringify({ status, ...extra })}\n`);
}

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
