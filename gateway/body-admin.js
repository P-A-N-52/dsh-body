// 身体管理兼容入口：按职责拆分到 gateway/admin/*.js。
export {
  invalidateCatalogCaches,
  listParameterCatalog,
  listAvailablePresetsAndModules,
} from './admin/catalog.js';
export { dryRunAssembly, syncSpecConfigBeforeBoot } from './admin/preflight.js';
export { createManagedBodyRegistry } from './admin/registry.js';
