import { isPlainObject as isRecord } from '../../json-safe.js';
import { isCatalogItemId } from '../../lib/food-catalog.js';
import { preparedCheckpointVersion } from '../checkpoint.js';
import { jsonValuesEqual } from '../logs.js';
import { listParameterCatalog } from './catalog.js';

const ALLOWED_THERMAL_KEYS = new Set([
  'thermoregulation.setpointC',
  'normalCoreMinC',
  'normalCoreMaxC',
  'ambientComfortMinC',
  'ambientComfortMaxC',
]);
export const VALID_BODY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

const ALLOWED_PROFILE_KEYS = new Set([
  'weightKg',
  'heightCm',
  'bodyFatPercent',
  'timezoneOffsetMin',
  'lactating',
  'favoriteFoodIds',
]);
export const ALLOWED_CONFIG_KEYS = new Set([
  'active',
  'nsfw',
  'nsfwSexual',
  'nsfwLactation',
  'profile',
  'parameters',
  'parametersPatch',
  'deleteParameters',
  'thermalDefaults',
]);
const CONFIG_ENVELOPE_KEYS = new Set(['bodyId', 'kind']);

export function validateProfileInput(rawProfile, { rejectUnknown = false } = {}) {
  const errors = [];
  if (rawProfile === null || rawProfile === undefined) {
    return { profile: null, errors };
  }
  if (!isRecord(rawProfile)) {
    return { profile: null, errors: ['profile 必须是对象'] };
  }
  if (rejectUnknown) {
    for (const key of Object.keys(rawProfile)) {
      if (!ALLOWED_PROFILE_KEYS.has(key)) {
        errors.push(`不支持的 profile 字段: ${key}`);
      }
    }
  }
  const out = {};
  if (rawProfile.weightKg !== undefined && rawProfile.weightKg !== null) {
    const w = Number(rawProfile.weightKg);
    if (!Number.isFinite(w) || w < 20 || w > 300) {
      errors.push('weightKg 必须为 20–300 kg 之间的有限数字');
    } else {
      out.weightKg = w;
    }
  }
  if (rawProfile.heightCm !== undefined && rawProfile.heightCm !== null) {
    const h = Number(rawProfile.heightCm);
    if (!Number.isFinite(h) || h < 80 || h > 250) {
      errors.push('heightCm 必须为 80–250 cm 之间的有限数字');
    } else {
      out.heightCm = h;
    }
  }
  if (rawProfile.bodyFatPercent !== undefined) {
    if (rawProfile.bodyFatPercent === null || rawProfile.bodyFatPercent === '') {
      out.bodyFatPercent = null;
    } else {
      const bf = Number(rawProfile.bodyFatPercent);
      if (!Number.isFinite(bf) || bf < 0 || bf > 100) {
        errors.push('bodyFatPercent 必须为 0–100 之间的有限数字或 null');
      } else {
        out.bodyFatPercent = bf;
      }
    }
  }
  if (rawProfile.timezoneOffsetMin !== undefined) {
    if (rawProfile.timezoneOffsetMin === null || rawProfile.timezoneOffsetMin === '') {
      out.timezoneOffsetMin = null;
    } else {
      const tz = Number(rawProfile.timezoneOffsetMin);
      if (!Number.isInteger(tz) || tz < -720 || tz > 840) {
        errors.push('timezoneOffsetMin 必须为 -720 到 840 分钟的整数或 null');
      } else {
        out.timezoneOffsetMin = tz;
      }
    }
  }
  if (rawProfile.lactating !== undefined) {
    if (typeof rawProfile.lactating !== 'boolean') {
      errors.push('lactating 必须为布尔值');
    } else {
      out.lactating = rawProfile.lactating;
    }
  }
  if (rawProfile.favoriteFoodIds !== undefined) {
    if (rawProfile.favoriteFoodIds === null) {
      out.favoriteFoodIds = [];
    } else if (!Array.isArray(rawProfile.favoriteFoodIds)) {
      errors.push('favoriteFoodIds 必须为目录单品 ID 数组或 null');
    } else {
      const deduped = [];
      const seen = new Set();
      let valid = true;
      for (const entry of rawProfile.favoriteFoodIds) {
        if (typeof entry !== 'string' || !entry.trim()) {
          errors.push('favoriteFoodIds 条目必须为非空字符串 ID');
          valid = false;
          break;
        }
        const id = entry.trim();
        if (!isCatalogItemId(id)) {
          errors.push(`favoriteFoodIds 包含未知目录单品 ID: ${id}`);
          valid = false;
          break;
        }
        if (!seen.has(id)) {
          seen.add(id);
          deduped.push(id);
        }
      }
      if (valid) {
        if (deduped.length > 20) {
          errors.push('favoriteFoodIds 最多保留 20 项');
        } else {
          out.favoriteFoodIds = deduped;
        }
      }
    }
  }
  return { profile: out, errors };
}

export function validateParametersInput(rawParameters) {
  const errors = [];
  const warnings = [];
  if (rawParameters === null || rawParameters === undefined) {
    return { parameters: {}, errors, warnings };
  }
  if (!isRecord(rawParameters)) {
    return { parameters: {}, errors: ['parameters 必须是键值对对象'], warnings };
  }
  const catalogMap = new Map(listParameterCatalog().map((p) => [p.id, p]));
  const out = {};
  for (const [id, rawVal] of Object.entries(rawParameters)) {
    if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      errors.push(`非法参数键名: ${id}`);
      continue;
    }
    if (rawVal === null) {
      out[id] = null;
      continue;
    }
    const num = Number(rawVal);
    if (typeof rawVal !== 'number' || !Number.isFinite(num)) {
      errors.push(`参数 ${id} 必须是有限数字或 null`);
      continue;
    }
    const meta = catalogMap.get(id);
    if (!meta) {
      warnings.push(`参数 ${id} 未在内置参数字典中登记，仍按稀疏覆盖写入`);
    } else if (Array.isArray(meta.range)) {
      const [lo, hi] = meta.range;
      if ((typeof lo === 'number' && num < lo) || (typeof hi === 'number' && num > hi)) {
        errors.push(`参数 ${id}=${num} 超出建议范围 [${lo ?? '-∞'}, ${hi ?? '+∞'}]`);
        continue;
      }
    }
    out[id] = num;
  }
  return { parameters: out, errors, warnings };
}

export function validateThermalDefaultsInput(rawThermal) {
  const errors = [];
  if (rawThermal === null || rawThermal === undefined) return { thermalDefaults: {}, errors };
  if (!isRecord(rawThermal)) return { thermalDefaults: {}, errors: ['thermalDefaults 必须是对象'] };
  const out = {};
  for (const [k, v] of Object.entries(rawThermal)) {
    if (!ALLOWED_THERMAL_KEYS.has(k)) {
      errors.push(`不支持的体温参考键: ${k}`);
      continue;
    }
    if (v === null || v === undefined || v === '') continue;
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0 || num > 60) {
      errors.push(`体温参考 ${k} 必须是 0–60 °C 之间的有限数字`);
      continue;
    }
    out[k] = num;
  }
  return { thermalDefaults: out, errors };
}

export function validateConfigPatch(rawPatch, { allowEnvelopeKeys = false } = {}) {
  const errors = [];
  const warnings = [];
  if (!isRecord(rawPatch)) {
    return { ok: false, errors: ['config 必须是对象'], warnings, normalized: null };
  }

  for (const key of Object.keys(rawPatch)) {
    if (ALLOWED_CONFIG_KEYS.has(key)) continue;
    if (allowEnvelopeKeys && CONFIG_ENVELOPE_KEYS.has(key)) continue;
    errors.push(`不支持的配置字段: ${key}`);
  }

  for (const boolKey of ['active', 'nsfw', 'nsfwSexual', 'nsfwLactation']) {
    if (rawPatch[boolKey] !== undefined && typeof rawPatch[boolKey] !== 'boolean') {
      errors.push(`${boolKey} 必须为布尔值`);
    }
  }

  if (rawPatch.parameters !== undefined && rawPatch.parametersPatch !== undefined) {
    errors.push('parameters 与 parametersPatch 不能同时传入');
  }

  const prof = validateProfileInput(rawPatch.profile, { rejectUnknown: true });
  errors.push(...prof.errors);

  const fullParams = rawPatch.parameters !== undefined
    ? validateParametersInput(rawPatch.parameters)
    : { parameters: null, errors: [], warnings: [] };
  errors.push(...fullParams.errors);
  warnings.push(...fullParams.warnings);

  const patchParams = rawPatch.parametersPatch !== undefined
    ? validateParametersInput(rawPatch.parametersPatch)
    : { parameters: null, errors: [], warnings: [] };
  errors.push(...patchParams.errors);
  warnings.push(...patchParams.warnings);

  const deleteParameters = [];
  if (rawPatch.deleteParameters !== undefined) {
    if (!Array.isArray(rawPatch.deleteParameters)) {
      errors.push('deleteParameters 必须是参数 ID 字符串数组');
    } else {
      for (const id of rawPatch.deleteParameters) {
        if (typeof id !== 'string' || !id.trim() || id === '__proto__' || id === 'constructor' || id === 'prototype') {
          errors.push(`非法待删除参数键名: ${String(id)}`);
        } else {
          deleteParameters.push(id.trim());
        }
      }
    }
  }

  const therm = validateThermalDefaultsInput(rawPatch.thermalDefaults);
  errors.push(...therm.errors);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalized: {
      ...(typeof rawPatch.active === 'boolean' ? { active: rawPatch.active } : {}),
      ...(typeof rawPatch.nsfw === 'boolean' ? { nsfw: rawPatch.nsfw } : {}),
      ...(typeof rawPatch.nsfwSexual === 'boolean' ? { nsfwSexual: rawPatch.nsfwSexual } : {}),
      ...(typeof rawPatch.nsfwLactation === 'boolean' ? { nsfwLactation: rawPatch.nsfwLactation } : {}),
      profile: prof.profile,
      hasParameters: rawPatch.parameters !== undefined,
      parameters: fullParams.parameters,
      hasParametersPatch: rawPatch.parametersPatch !== undefined,
      parametersPatch: patchParams.parameters,
      deleteParameters,
      hasThermalDefaults: rawPatch.thermalDefaults !== undefined,
      thermalDefaults: therm.thermalDefaults,
    },
  };
}

export function buildUpdatedCheckpoint({ raw, spec = null, patch }) {
  const nextRaw = structuredClone(raw);
  const isV3 = nextRaw.schemaVersion === preparedCheckpointVersion && isRecord(nextRaw.bodyDefinition);

  if (typeof patch.active === 'boolean') {
    nextRaw.active = patch.active;
  }

  const defaultNsfwSexual = Boolean(spec?.nsfwSexual ?? spec?.nsfw);
  const defaultNsfwLactation = Boolean(spec?.nsfwLactation ?? spec?.nsfw);
  const curNsfwSexual = Boolean(nextRaw.nsfwSexual ?? nextRaw.nsfw ?? defaultNsfwSexual);
  const curNsfwLactation = Boolean(nextRaw.nsfwLactation ?? nextRaw.nsfw ?? defaultNsfwLactation);

  const hasNsfwUpdate = patch.nsfw !== undefined
    || patch.nsfwSexual !== undefined
    || patch.nsfwLactation !== undefined;
  let effectiveNsfwSexual = curNsfwSexual;
  let effectiveNsfwLactation = curNsfwLactation;
  if (hasNsfwUpdate) {
    effectiveNsfwSexual = typeof patch.nsfwSexual === 'boolean'
      ? patch.nsfwSexual
      : (typeof patch.nsfw === 'boolean' ? patch.nsfw : curNsfwSexual);
    effectiveNsfwLactation = typeof patch.nsfwLactation === 'boolean'
      ? patch.nsfwLactation
      : (typeof patch.nsfw === 'boolean' ? patch.nsfw : curNsfwLactation);
    nextRaw.nsfwSexual = effectiveNsfwSexual;
    nextRaw.nsfwLactation = effectiveNsfwLactation;
    nextRaw.nsfw = Boolean(effectiveNsfwSexual || effectiveNsfwLactation);
  }
  const effectiveNsfw = Boolean(effectiveNsfwSexual || effectiveNsfwLactation);

  if (isV3) {
    if (patch.profile !== null) {
      nextRaw.bodyDefinition.profile = {
        weightKg: 75,
        heightCm: 170,
        bodyFatPercent: null,
        timezoneOffsetMin: null,
        lactating: false,
        ...(isRecord(nextRaw.bodyDefinition.profile) ? nextRaw.bodyDefinition.profile : {}),
        ...patch.profile,
      };
    }
    if (patch.hasParameters) {
      const nextParams = { ...(patch.parameters ?? {}) };
      for (const key of patch.deleteParameters) delete nextParams[key];
      if (Object.keys(nextParams).length > 0) nextRaw.bodyDefinition.parameters = nextParams;
      else delete nextRaw.bodyDefinition.parameters;
    } else if (patch.hasParametersPatch || patch.deleteParameters.length > 0) {
      const merged = {
        ...(isRecord(nextRaw.bodyDefinition.parameters) ? nextRaw.bodyDefinition.parameters : {}),
        ...(patch.parametersPatch ?? {}),
      };
      for (const key of patch.deleteParameters) delete merged[key];
      if (Object.keys(merged).length > 0) nextRaw.bodyDefinition.parameters = merged;
      else delete nextRaw.bodyDefinition.parameters;
    }
    if (patch.hasThermalDefaults) {
      nextRaw.bodyDefinition.thermalDefaults = patch.thermalDefaults;
    }
    delete nextRaw.profile;
    delete nextRaw.parameters;
  } else {
    if (patch.profile !== null) {
      nextRaw.profile = {
        ...(isRecord(nextRaw.profile) ? nextRaw.profile : {}),
        ...patch.profile,
      };
    }
    if (patch.hasParameters) {
      const nextParams = { ...(patch.parameters ?? {}) };
      for (const key of patch.deleteParameters) delete nextParams[key];
      if (Object.keys(nextParams).length > 0) nextRaw.parameters = nextParams;
      else delete nextRaw.parameters;
    } else if (patch.hasParametersPatch || patch.deleteParameters.length > 0) {
      const merged = {
        ...(isRecord(nextRaw.parameters) ? nextRaw.parameters : {}),
        ...(patch.parametersPatch ?? {}),
      };
      for (const key of patch.deleteParameters) delete merged[key];
      if (Object.keys(merged).length > 0) nextRaw.parameters = merged;
      else delete nextRaw.parameters;
    }
  }

  return {
    nextRaw,
    isV3,
    changed: !jsonValuesEqual(raw, nextRaw),
    effectiveNsfw,
    effectiveNsfwSexual,
    effectiveNsfwLactation,
  };
}
