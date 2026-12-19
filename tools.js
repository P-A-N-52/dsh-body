/*
 * DSH 会话工具兼容入口：按职责拆分到 lib/tools/：
 * - feelings-evaluate.js：体感评估与无数字文案映射
 * - feelings-summary.js：聚焦过滤、NSFW 脱敏与摘要格式化
 * - tool-runtime.js：会话归属裁决、动作门禁、幂等缓存与运行时执行
 * - tool-definitions.js：工具 schema 定义与注册
 */
export { mealKinds } from './action-translator.js';
export {
  isWardrobeQuery,
  buildBodyFeelingsSummary,
  formatBodyFeelingsContext,
} from './lib/tools/feelings-summary.js';
export {
  buildActionPayload,
  readRetiredPartIds,
} from './lib/tools/tool-runtime.js';
export {
  createBodyTools,
  registerBodyTools,
} from './lib/tools/tool-definitions.js';
