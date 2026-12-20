// 视图服务兼容入口：按职责拆分到 gateway/view/*.js。
export { ViewServiceError } from './view/common.js';
export { createRemoteGatewayClient } from './view/remote-client.js';
export { createBodyViewService } from './view/service.js';
export { createViewRpcDispatcher } from './view/rpc.js';
