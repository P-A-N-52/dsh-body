import { createBodyAdapter, startBodyRuntime } from './gateway/runtime.js';
import { createBodyHttpServer, host as httpHost } from './gateway/http.js';
import { getBuildInfo } from './gateway/build-info.js';
import { aliasStateOwnerGateway } from './gateway/state-owner.js';

const defaultPort = 3210;

function resolveDefaultPort() {
  const configured = process.env.DSH_BODY_PORT;
  if (configured === undefined || configured === '') return defaultPort;
  return Number(configured);
}

/**
 * HTTP 外壳：外观与历史版本一致——同步返回 + `.ready` 承诺。
 * 全部仿真语义委托 startBodyRuntime；唯一新增是 HTTP 监听经 beforeCommit
 * 钩子在首次存档提交之前完成，「监听失败不提交」的启动语义原样保留。
 * 外壳不暴露 runtime 本体：读取经公开委托方法，所有权经 alias 转注，
 * 调用端没有任何绕过 stop 直接释放写权或接触活检查点对象的通道。
 */
export function startGateway({
  port = resolveDefaultPort(),
  initialWriteFrozen = false,
  initialWriteFreezeReason = null,
  ...options
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TypeError('port must be an integer between 0 and 65535');
  }
  let runtime = null;
  let listenOutcome = null;
  // 就绪门是 O(1) 布尔标志：首次提交完成、runtime.ready 落定后才置位；
  // 不为就绪检查克隆整份快照再丢弃，也不经外壳泄漏检查点活引用。
  let runtimeReady = false;
  const http = createBodyHttpServer({
    // 服务器构造先于 runtime 就绪（beforeCommit 需要其 listen），路由闭包全部惰性委托。
    isReady: () => runtimeReady,
    getSnapshot: () => runtime.getSnapshot(),
    getStateJson: (stateOptions) => runtime.getStateJson(stateOptions),
    getRetiredParts: () => runtime.getRetiredParts(),
    getNotifications: () => runtime.getNotifications(),
    getReceipt: (id) => runtime.getReceipt(id),
    getHealth: () => runtime.getHealth(http.port),
    getSchema: () => runtime.getSchema(),
    getSchemaJson: () => runtime.getSchemaJson(),
    getGraph: () => runtime.getGraph(),
    getGraphJson: () => runtime.getGraphJson(),
    getConfig: () => runtime.getConfig(),
    getConfigJson: () => runtime.getConfigJson(),
    getCapabilities: () => runtime.getCapabilities(),
    listActions: (listOptions) => runtime.listActions(listOptions),
    listActionsJson: (listOptions) => runtime.listActionsJson(listOptions),
    enqueue: (payload) => runtime.submitAction(payload),
    ackNotification: (id, meta) => runtime.ackNotification(id, meta),
    confirmNotificationInserted: (payload) => runtime.confirmNotificationInserted(payload),
    getStateHistory: (historyOptions) => runtime.getStateHistory(historyOptions),
    getStateHistoryJson: (historyOptions) => runtime.getStateHistoryJson(historyOptions),
    getNotificationHistory: (historyOptions) => runtime.getNotificationHistory(historyOptions),
    bindSession: (sessionId) => runtime.bindSession(sessionId),
    unbindSession: (sessionId) => runtime.unbindSession(sessionId),
    isWriteFrozen: () => runtime.isWriteFrozen(),
    getWriteFreezeReason: () => runtime.getWriteFreezeReason(),
    getBuildInfo: () => getBuildInfo(),
    tick: () => runtime.tick(),
  });

  // 关闭必须等迟到的 listen 落定后再断开：listen 与 stop 并发时不会出现
  // 「close 先行、listen 后到」的僵尸监听，stop 一定等到端口真正释放。
  async function closeHttp() {
    if (listenOutcome) await listenOutcome.catch(() => undefined);
    await http.close();
  }

  runtime = startBodyRuntime({
    ...options,
    initialWriteFrozen,
    initialWriteFreezeReason,
    async beforeCommit() {
      // 监听在首次提交之前：端口冲突等失败让 boot 拒绝，存档保持启动前原样。
      listenOutcome = http.listen(port);
      await listenOutcome;
    },
  });

  const ready = runtime.ready.then((info) => {
    if (info === null) return null;
    runtimeReady = true;
    const boundInfo = {
      ...info,
      port: http.port,
      host: httpHost,
      url: `http://${httpHost}:${http.port ?? port}`,
    };
    console.log(`DSH Body Gateway listening at ${boundInfo.url}`);
    return boundInfo;
  }, async (error) => {
    // boot 在监听成功之后失败（如首次提交超尺寸）时，监听必须先关掉再拒绝外壳：
    // 调用端 await ready 被拒的当下，端口已经释放，可立即用同端口重启。
    await closeHttp();
    throw error;
  });

  let shutdown = null;
  function stop() {
    // 幂等：第一次调用后复用同一收尾承诺；runtime 排空与监听关闭并行收尾。
    shutdown ??= Promise.allSettled([runtime.stop(), closeHttp()]);
    return shutdown;
  }

  const gateway = {
    ready,
    stop,
    // 外壳语义 getHealth 恒带真实监听端口，与 /health 路由口径一致。
    getHealth: () => runtime.getHealth(http.port),
    createAdapter: () => createBodyAdapter(runtime),
    get port() { return http.port; },
  };
  const delegated = [
    'tick',
    'subscribe',
    'getSessionView',
    'takeDemandOpportunity',
    'recordSexualCue',
    'recordDemandDecision',
    'submitAction',
    'submitTranslatedActions',
    'getTranslatedAction',
    'getSnapshot',
    'getState',
    'getRetiredParts',
    'getSchema',
    'getGraph',
    'getConfig',
    'listActions',
    'getAction',
    'getReceipt',
    'getCapabilities',
    'getActions',
    'getNsfwActionCategories',
    'getNotifications',
    'ackNotification',
    'confirmNotificationInserted',
    'getStateHistory',
    'getNotificationHistory',
    'bindSession',
    'unbindSession',
    'handoverSession',
    'isWriteFrozen',
    'getWriteFreezeReason',
    'setWriteFrozen',
    'isDormant',
    'isFatal',
    'getNsfw',
    'getNsfwSexual',
    'getNsfwLactation',
    'getBoundSessionId',
    'getStatePath',
  ];
  for (const name of delegated) {
    gateway[name] = (...args) => runtime[name](...args);
  }
  // runtime 的 owner facade 已注册在其自身；gateway 作为别名指向同一 facade，
  // reserveStateOwner(gateway) 与热重载交接语义不变，映射表不外泄。
  aliasStateOwnerGateway(runtime, gateway);
  return gateway;
}
