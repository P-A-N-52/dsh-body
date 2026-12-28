/*
 * 跨器官软读校验共享原语（`dsh-cn5` 矩阵审计抽取，见
 * `docs/superpowers/specs/2026-12-28-soft-read-matrix-audit.md`）。
 *
 * 设计约束（选项 A）：
 * 1. 各函数按审计确认的守卫流派（A-opt / B-req / C-noarr / D1 / D2 / C3）分别命名，
 *    不设改变 `null`/数组/缺字段/报错文案语义的策略开关；仅允许传递无行为分支的错误前缀 `prefix`。
 * 2. 绝不展开、遍历或克隆调用方传入的跨部位 Proxy（仅读目标属性），不提前探测、不改调用顺序，
 *    也不混用 `io.read` 与 `io.readPublished`。
 * 3. 纯同步 `.js`（ESM），无全局缓存与外部依赖，同时兼容 Worker、宿主主进程与 `dsh-body-nsfw` 符号链接。
 */

function formatLabel(label, prefix) {
  return prefix ? `${prefix}: ${label}` : label;
}

/**
 * 叶节点非负有限校验（允许 `0` 与 `-0` 原样通过，拒绝缺失、`null`、非数字、非有限与负数）。
 * 对应文案：`${prefix}: ${label} must be a finite non-negative number`（无前缀时省去 `${prefix}: `）。
 */
export function requireFiniteNonNegative(value, label, prefix = '') {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${formatLabel(label, prefix)} must be a finite non-negative number`);
  }
  return value;
}

/**
 * 流派 A-opt（簇 U1）：严拒数组对象守卫 + 缺字段兼容回退 + 一段式非负有限错。
 * - `part === undefined` → `fallback`
 * - `part === null` / 原始值 / 数组 → 抛 `${prefix}: ${partId} must be an object`
 * - `part[field] === undefined` → `fallback`（旧档缺新增字段兼容）
 * - 其余非法/负值 → 抛 `${prefix}: ${partId}.${field} must be a finite non-negative number`
 */
export function readOptionalPartNonNegative(part, partId, field, fallback, prefix) {
  if (part === undefined) return fallback;
  if (typeof part !== 'object' || part === null || Array.isArray(part)) {
    throw new Error(`${formatLabel(partId, prefix)} must be an object`);
  }
  const value = part[field];
  if (value === undefined) return fallback;
  return requireFiniteNonNegative(value, `${partId}.${field}`, prefix);
}

/**
 * 流派 B-req（簇 U2）：宽对象守卫（不拒数组）+ 缺字段严抛 + 一段式非负有限错。
 * - `part === undefined` → `undefined`（由调用方自行 `?? fallback` 或换算）
 * - `part === null` / 原始值 → 抛 `${prefix}: ${partId} must be an object`
 * - 数组穿透到字段校验，缺字段/非法/负值抛 `${prefix}: ${partId}.${field} must be a finite non-negative number`
 */
export function readLooseObjectNonNegative(part, partId, field, prefix) {
  if (part === undefined) return undefined;
  if (typeof part !== 'object' || part === null) {
    throw new Error(`${formatLabel(partId, prefix)} must be an object`);
  }
  return requireFiniteNonNegative(part[field], `${partId}.${field}`, prefix);
}

/**
 * 流派 C-noarr（簇 U4）：`null` 部位按缺席返回 `undefined` + 不拒数组 + 一段式非负有限错。
 * - `part === undefined || part === null` → `undefined`
 * - 原始值 → 抛 `${prefix?}${partId} must be an object`
 * - 数组穿透到字段校验，缺字段/非法/负值抛 `${prefix?}${partId}.${field} must be a finite non-negative number`
 */
export function readNullablePartNonNegative(part, partId, field, prefix = '') {
  if (part === undefined || part === null) return undefined;
  if (typeof part !== 'object') {
    throw new Error(`${formatLabel(partId, prefix)} must be an object`);
  }
  return requireFiniteNonNegative(part[field], `${partId}.${field}`, prefix);
}

/**
 * 流派 C-noarr 单位区间钳位（簇 U5）：`null` 部位按缺席返回 `0` + 有限数 clamp 到 `[0, 1]`（无前缀）。
 * - `part === undefined || part === null` → `0`
 * - 原始值 → 抛 `${partId} must be an object`
 * - 缺字段/非有限 → 抛 `${partId}.${field} must be a finite number`；有限负值或 `> 1` 钳位到 `[0, 1]`
 */
export function readNullablePartUnitFinite(part, partId, field) {
  if (part === undefined || part === null) return 0;
  if (typeof part !== 'object') {
    throw new Error(`${partId} must be an object`);
  }
  const value = part[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${partId}.${field} must be a finite number`);
  }
  return Math.min(1, Math.max(0, value));
}

/**
 * 流派 D1-req 一段式（簇 U6）：无对象守卫（`null` 抛裸 `TypeError`）+ 一段式非负有限错。
 * - `part === undefined` → `undefined`
 * - `part === null` → 属性访问自然抛裸 `TypeError`
 * - 原始值/数组/缺字段/非法/负值 → 抛 `${prefix?}${partId}.${field} must be a finite non-negative number`
 */
export function readDirectNonNegative(part, partId, field, prefix = '') {
  if (part === undefined) return undefined;
  return requireFiniteNonNegative(part[field], `${partId}.${field}`, prefix);
}

/**
 * 流派 D1-req 两段式（簇 U7a）：无对象守卫（`null` 抛裸 `TypeError`）+ 两段式错（有限 / 非负）。
 */
export function readDirectNonNegativeSplit(part, partId, field, prefix) {
  if (part === undefined) return undefined;
  const label = formatLabel(`${partId}.${field}`, prefix);
  const value = part[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
  if (value < 0) {
    throw new Error(`${label} must not be negative`);
  }
  return value;
}

/**
 * 流派 D1-opt 两段式（簇 U7b）：无对象守卫（`null` 抛裸 `TypeError`）+ 缺字段回退 + 两段式错。
 */
export function readDirectOptionalNonNegativeSplit(part, partId, field, fallback, prefix) {
  if (part === undefined) return fallback;
  const label = formatLabel(`${partId}.${field}`, prefix);
  const value = part[field];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
  if (value < 0) {
    throw new Error(`${label} must not be negative`);
  }
  return value;
}

/**
 * 流派 D1-req `invalid` 风格（簇 U11）：无对象守卫（`null` 抛裸 `TypeError`）+ `${prefix}: invalid ${partId}.${field}: ${String(val)}`。
 */
export function readDirectInvalidNonNegative(part, partId, field, prefix) {
  if (part === undefined) return undefined;
  const value = part[field];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${prefix}: invalid ${partId}.${field}: ${String(value)}`);
  }
  return value;
}

/**
 * 流派 D2 `thermoregulation` 核心读取（簇 U9）：无对象守卫但经 `?.` 避开裸 `TypeError`。
 * - `thermoregulation === undefined` → `undefined`
 * - `coreTemperatureC` 缺失/非有限（含 `null`/非对象/数组经 `?.` 落入）→ 抛 `${prefix}: thermoregulation.coreTemperatureC must be a finite number`
 * - `setpointC` 非有限时静默回退 `fallbackSetpointC`
 */
export function readThermoregulationCore(thermoregulation, fallbackSetpointC, prefix) {
  if (thermoregulation === undefined) return undefined;
  const coreTemperatureC = thermoregulation?.coreTemperatureC;
  if (typeof coreTemperatureC !== 'number' || !Number.isFinite(coreTemperatureC)) {
    throw new Error(`${formatLabel('thermoregulation.coreTemperatureC', prefix)} must be a finite number`);
  }
  const rawSetpoint = thermoregulation.setpointC;
  const setpointC = typeof rawSetpoint === 'number' && Number.isFinite(rawSetpoint)
    ? rawSetpoint
    : fallbackSetpointC;
  return { coreTemperatureC, setpointC };
}

/**
 * 流派 D3/C3 水钠双驱动探针读取（簇 U10）：
 * - `bodyFluid` 缺席、`null` 或缺 `plasmaOsmolalityMOsmKg`（旧水账存档）→ 返回 `undefined`（不访问 `plasmaVolumeMl`）
 * - 命中双驱动探针后，严格校验 `plasmaOsmolalityMOsmKg` 与 `plasmaVolumeMl` 均为非负有限数。
 */
export function readBodyFluidDualDrive(bodyFluid, prefix) {
  if (bodyFluid === undefined || bodyFluid === null) return undefined;
  const rawOsmolality = bodyFluid.plasmaOsmolalityMOsmKg;
  if (rawOsmolality === undefined) return undefined;
  const plasmaOsmolalityMOsmKg = requireFiniteNonNegative(
    rawOsmolality,
    'bodyFluid.plasmaOsmolalityMOsmKg',
    prefix,
  );
  const plasmaVolumeMl = requireFiniteNonNegative(
    bodyFluid.plasmaVolumeMl,
    'bodyFluid.plasmaVolumeMl',
    prefix,
  );
  return { plasmaOsmolalityMOsmKg, plasmaVolumeMl };
}
