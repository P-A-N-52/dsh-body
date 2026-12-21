/*
 * view 服务 RPC 端点方法表：17 个端点逐一映射到底层 invoke。
 * standalone（HTTP fetch）与 dsh-shell（DSH RPC）两宿主共用同一张表，
 * 各自只提供 invoke 实现；端点清单演进时只需维护这里。
 */
export function createTransportMethods(invoke) {
  return {
    listBodies: (payload, opts) => invoke('listBodies', payload, opts),
    resolveSession: (payload, opts) => invoke('resolveSession', payload, opts),
    getTopology: (payload, opts) => invoke('getTopology', payload, opts),
    getSchema: (payload, opts) => invoke('getSchema', payload, opts),
    getGraph: (payload, opts) => invoke('getGraph', payload, opts),
    getConfig: (payload, opts) => invoke('getConfig', payload, opts),
    getCapabilitiesMeta: (payload, opts) => invoke('getCapabilitiesMeta', payload, opts),
    getOverview: (payload, opts) => invoke('getOverview', payload, opts),
    getState: (payload, opts) => invoke('getState', payload, opts),
    getHistory: (payload, opts) => invoke('getHistory', payload, opts),
    getActions: (payload, opts) => invoke('getActions', payload, opts),
    getNotifications: (payload, opts) => invoke('getNotifications', payload, opts),
    validateBodyChange: (payload, opts) => invoke('validateBodyChange', payload, opts),
    updateBodyConfig: (payload, opts) => invoke('updateBodyConfig', payload, opts),
    updateBodyAssembly: (payload, opts) => invoke('updateBodyAssembly', payload, opts),
    createBody: (payload, opts) => invoke('createBody', payload, opts),
    updateSessionRoutes: (payload, opts) => invoke('updateSessionRoutes', payload, opts),
  };
}
