import { types as utilTypes } from 'node:util';

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

export function assertJsonValue(value, path = 'value', ancestors = null, depth = 0) {
  if (depth > 64) throw new Error(`${path} is nested too deeply`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path} must be a finite number`);
    return;
  }
  if (typeof value !== 'object') throw new Error(`${path} must be JSON-safe`);
  if (utilTypes.isProxy(value)) throw new Error(`${path} must be a plain object or array`);
  if (ancestors === null) ancestors = new Set();
  if (ancestors.has(value)) throw new Error(`${path} contains a cycle`);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) throw new Error(`${path}[${index}] is a hole`);
        const item = value[index];
        if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
        if (typeof item === 'number') {
          if (!Number.isFinite(item)) throw new Error(`${path}[${index}] must be a finite number`);
          continue;
        }
        assertJsonValue(item, `${path}[${index}]`, ancestors, depth + 1);
      }
    } else if (isPlainObject(value)) {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const item = value[key];
        if (item === undefined) throw new Error(`${path}.${key} is undefined`);
        if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
        if (typeof item === 'number') {
          if (!Number.isFinite(item)) throw new Error(`${path}.${key} must be a finite number`);
          continue;
        }
        assertJsonValue(item, `${path}.${key}`, ancestors, depth + 1);
      }
    } else {
      throw new Error(`${path} must be a plain object or array`);
    }
  } finally {
    ancestors.delete(value);
  }
}

/**
 * 单趟深拷贝并校验 JSON-safe 值：
 * - 每个自有可枚举属性和数组元素仅读取一次（保留 getter 单次读取语义）；
 * - 允许共享 DAG 引用，拒绝循环引用、稀疏数组空洞、undefined、非有限数值、
 *   BigInt、Map/Set/非纯对象、Proxy 与超过 64 层的嵌套；
 * - `__proto__` 等特殊自有键通过 Object.defineProperty 保留为普通自有数据属性。
 */
export function cloneAndValidateJson(value, path = 'value', ancestors = null, depth = 0) {
  if (depth > 64) throw new Error(`${path} is nested too deeply`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path} must be a finite number`);
    return value;
  }
  if (typeof value !== 'object') throw new Error(`${path} must be JSON-safe`);
  if (utilTypes.isProxy(value)) throw new Error(`${path} must be a plain object or array`);
  if (ancestors === null) ancestors = new Set();
  if (ancestors.has(value)) throw new Error(`${path} contains a cycle`);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const len = value.length;
      const out = new Array(len);
      for (let index = 0; index < len; index += 1) {
        if (!(index in value)) throw new Error(`${path}[${index}] is a hole`);
        const item = value[index];
        if (item === null || typeof item === 'string' || typeof item === 'boolean') {
          out[index] = item;
        } else if (typeof item === 'number') {
          if (!Number.isFinite(item)) throw new Error(`${path}[${index}] must be a finite number`);
          out[index] = item;
        } else {
          out[index] = cloneAndValidateJson(item, `${path}[${index}]`, ancestors, depth + 1);
        }
      }
      return out;
    }
    if (isPlainObject(value)) {
      const out = {};
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const item = value[key];
        let cloned;
        if (item === undefined) {
          throw new Error(`${path}.${key} is undefined`);
        } else if (item === null || typeof item === 'string' || typeof item === 'boolean') {
          cloned = item;
        } else if (typeof item === 'number') {
          if (!Number.isFinite(item)) throw new Error(`${path}.${key} must be a finite number`);
          cloned = item;
        } else {
          cloned = cloneAndValidateJson(item, `${path}.${key}`, ancestors, depth + 1);
        }
        if (key === '__proto__') {
          Object.defineProperty(out, '__proto__', {
            value: cloned,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          out[key] = cloned;
        }
      }
      return out;
    }
    throw new Error(`${path} must be a plain object or array`);
  } finally {
    ancestors.delete(value);
  }
}
