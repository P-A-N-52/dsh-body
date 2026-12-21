/** 普通对象判定与 JSON 深拷贝（同包共享，替代各文件的本地副本）。 */

export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function deepCopy(value) {
  return JSON.parse(JSON.stringify(value));
}
