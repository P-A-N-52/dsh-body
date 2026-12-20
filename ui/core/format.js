import {
  BODY_SYSTEMS,
  PRIMARY_INTEROCEPTION_FIELDS,
  VITAL_CARD_SPECS,
  formatActionLabel,
  formatEnumValue,
  getRegionInfo,
  getSystemInfo,
  inferFieldRole,
  resolveFieldLabel,
  resolveOrganDisplay,
} from './catalog.js';

export const ORIGIN_STYLES = {
  'builtin-organ': { label: '核心器官', color: '#2563eb' },
  'builtin-compartment': { label: '生理隔室', color: '#0891b2' },
  'builtin-input': { label: '环境输入', color: '#16a34a' },
  'builtin-preset': { label: '选配预设', color: '#9333ea' },
  'nsfw-dlc': { label: 'NSFW 扩展', color: '#db2777' },
  experiment: { label: '实验性状', color: '#d97706' },
  external: { label: '外部自定义', color: '#ea580c' },
  package: { label: '包内模块', color: '#4f46e5' },
  snapshot: { label: '暂停快照', color: '#64748b' },
  frozen: { label: '已卸载冻结', color: '#94a3b8' },
};

const ROLE_ORDER = {
  stock: 0,
  signal: 0,
  flux: 1,
  meta: 2,
};

export function getOriginMeta(origin) {
  return ORIGIN_STYLES[origin] ?? { label: origin || '未知来源', color: '#64748b' };
}

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatSimulatedClock(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  const core = secs === 0 ? `${hh}:${mm}` : `${hh}:${mm}:${ss}`;
  return days > 0 ? `D${days} ${core}` : core;
}

export function formatWallTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatNumberValue(value, precision) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (Number.isInteger(precision) && precision >= 0 && precision <= 6) {
    return value.toFixed(precision);
  }
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (Number.isInteger(value) && abs < 1e7) return String(value);
  if (abs >= 100) return Number(value.toFixed(1)).toString();
  if (abs >= 1) return Number(value.toFixed(2)).toString();
  return Number(value.toFixed(3)).toString();
}

export function formatDeltaNumber(delta, precision) {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || Math.abs(delta) < 1e-4) return '';
  const sign = delta > 0 ? '+' : '-';
  return `${sign}${formatNumberValue(Math.abs(delta), precision)}`;
}

export function formatFieldValue(value, { precision } = {}) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return formatNumberValue(value, precision);
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'string') {
    const zh = formatEnumValue(value);
    return zh || value || '""';
  }
  if (Array.isArray(value)) return `[${value.length} 项]`;
  if (isPlainObject(value)) return `{${Object.keys(value).length} 键}`;
  return String(value);
}

export function parseAxisRange(display) {
  const raw = display?.axisRange;
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [min, max] = raw;
  if (typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
    return null;
  }
  return [min, max];
}

function readNestedPath(obj, path) {
  let cursor = obj;
  for (const key of path) {
    if (!isPlainObject(cursor) || !Object.hasOwn(cursor, key)) return undefined;
    cursor = cursor[key];
  }
  return cursor;
}

function clonePartsShallow(parts) {
  const next = {};
  for (const [partId, fields] of Object.entries(parts)) {
    next[partId] = isPlainObject(fields) ? { ...fields } : fields;
  }
  return next;
}

/**
 * 基于增量 diff 日志安全还原时间序列。
 * 严格遵守不反向回填原则：
 * - 若首条记录是 boot，整段窗口具备完整基线；
 * - 若字段在窗口内从未出现在 changedParts，直接用当前 snapshot 常值填充；
 * - 若字段在窗口中段首次变化且之前无基线，前置点输出 null（断档）并标记 hasUnknownBaseline。
 */
export function buildHistoryTimeline(historyEntries, currentState) {
  const entries = Array.isArray(historyEntries) ? historyEntries : [];
  const running = {};
  const changedFieldKeys = new Set();
  const frames = [];
  const hasBootBaseline = entries.length > 0 && entries[0]?.reason === 'boot';

  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const changed = isPlainObject(entry.changedParts) ? entry.changedParts : {};
    for (const [partId, partDiff] of Object.entries(changed)) {
      if (partDiff === null) {
        delete running[partId];
        continue;
      }
      if (!isPlainObject(partDiff)) continue;
      if (!isPlainObject(running[partId])) running[partId] = {};
      for (const [fieldName, nextValue] of Object.entries(partDiff)) {
        changedFieldKeys.add(`${partId}.${fieldName}`);
        running[partId][fieldName] = nextValue === null ? null : nextValue;
      }
    }
    frames.push({
      simulatedSeconds: typeof entry.simulatedSeconds === 'number' ? entry.simulatedSeconds : 0,
      wallTimeMs: typeof entry.wallTimeMs === 'number' ? entry.wallTimeMs : null,
      reason: typeof entry.reason === 'string' ? entry.reason : 'heartbeat',
      actionIds: Array.isArray(entry.actionIds) ? entry.actionIds : [],
      parts: clonePartsShallow(running),
    });
  }

  function extractSeries(partId, fieldName, { nestedPath = null, currentValue = undefined } = {}) {
    const fieldKey = `${partId}.${fieldName}`;
    const changedInWindow = changedFieldKeys.has(fieldKey);
    const points = [];
    let hasUnknownBaseline = false;

    for (const frame of frames) {
      const partObj = frame.parts[partId];
      let rawValue;
      if (isPlainObject(partObj) && Object.hasOwn(partObj, fieldName)) {
        rawValue = partObj[fieldName];
      } else if (!changedInWindow && !hasBootBaseline) {
        rawValue = currentState?.parts?.[partId]?.[fieldName];
      } else {
        rawValue = undefined;
      }

      let value = null;
      if (rawValue === undefined) {
        if (!hasBootBaseline && changedInWindow) hasUnknownBaseline = true;
        value = null;
      } else if (nestedPath && nestedPath.length > 0) {
        const nested = readNestedPath(rawValue, nestedPath);
        value = typeof nested === 'number' && Number.isFinite(nested) ? nested : null;
      } else {
        value = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : null;
      }

      points.push({
        simulatedSeconds: frame.simulatedSeconds,
        wallTimeMs: frame.wallTimeMs,
        reason: frame.reason,
        actionIds: frame.actionIds,
        value,
      });
    }

    const currentSim = typeof currentState?.simulatedSeconds === 'number'
      ? currentState.simulatedSeconds
      : null;
    const resolvedCurrent = currentValue !== undefined
      ? currentValue
      : (nestedPath && nestedPath.length > 0
        ? readNestedPath(currentState?.parts?.[partId]?.[fieldName], nestedPath)
        : currentState?.parts?.[partId]?.[fieldName]);
    const numericCurrent = typeof resolvedCurrent === 'number' && Number.isFinite(resolvedCurrent)
      ? resolvedCurrent
      : null;

    if (currentSim !== null) {
      const last = points[points.length - 1];
      if (!last || last.simulatedSeconds < currentSim) {
        points.push({
          simulatedSeconds: currentSim,
          wallTimeMs: null,
          reason: 'current',
          actionIds: [],
          value: numericCurrent,
        });
      } else if (last.simulatedSeconds === currentSim && last.value === null && numericCurrent !== null) {
        last.value = numericCurrent;
      }
    }

    return {
      points,
      hasUnknownBaseline,
      changedInWindow,
      hasCatchUp: points.some((point) => point.reason === 'catch-up'),
    };
  }

  return {
    frames,
    changedFieldKeys,
    hasBootBaseline,
    extractSeries,
  };
}

/**
 * 从时间序列提取近期变化量（优先取最近一轮实际变动，其次取窗口净变动）。
 */
export function computeSeriesDelta(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const valid = points.filter((p) => typeof p.value === 'number' && Number.isFinite(p.value));
  if (valid.length < 2) return null;

  const last = valid[valid.length - 1];
  const first = valid[0];
  let prev = valid[valid.length - 2];
  if (last.reason === 'current' && valid.length >= 3 && Math.abs(last.value - prev.value) < 1e-6) {
    prev = valid[valid.length - 3];
  }
  const stepDelta = last.value - prev.value;
  const windowDelta = last.value - first.value;

  if (Math.abs(stepDelta) >= 1e-4) {
    return {
      delta: stepDelta,
      scope: 'step',
      prev: prev.value,
      next: last.value,
      windowDelta,
    };
  }
  if (Math.abs(windowDelta) >= 1e-4) {
    return {
      delta: windowDelta,
      scope: 'window',
      prev: first.value,
      next: last.value,
      windowDelta,
    };
  }
  return null;
}

/**
 * 将历史 diff 与动作队列对齐，生成每轮与每条动作的因果 Δ 摘要（优先库存与体感，过滤内部噪声）。
 */
export function buildCausalEvents(actions, historyEntries, schema) {
  const entries = Array.isArray(historyEntries) ? historyEntries : [];
  const modMap = new Map((schema?.modules ?? []).map((m) => [m.id, m]));
  const running = {};
  const actionDeltas = new Map();
  const frameDeltas = new Map();

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (!isPlainObject(entry)) continue;
    const changed = isPlainObject(entry.changedParts) ? entry.changedParts : {};
    const deltas = [];

    for (const [partId, partDiff] of Object.entries(changed)) {
      if (partDiff === null) {
        delete running[partId];
        continue;
      }
      if (!isPlainObject(partDiff)) continue;
      if (!isPlainObject(running[partId])) running[partId] = {};
      const mod = modMap.get(partId);
      const organMeta = resolveOrganDisplay(mod ?? partId);

      for (const [fieldName, nextVal] of Object.entries(partDiff)) {
        const prevVal = running[partId][fieldName];
        running[partId][fieldName] = nextVal === null ? null : nextVal;

        if (entry.reason === 'boot') continue;
        const decl = isPlainObject(mod?.fields?.[fieldName]) ? mod.fields[fieldName] : null;
        const role = inferFieldRole(partId, fieldName, decl);
        if (role === 'meta' || partId === 'brainNotify') continue;

        const fieldLabel = resolveFieldLabel(fieldName, decl?.display);
        const unit = typeof decl?.unit === 'string' && decl.unit !== '1' && decl.unit !== '-' ? decl.unit : '';

        if (typeof nextVal === 'number' && Number.isFinite(nextVal) && typeof prevVal === 'number' && Number.isFinite(prevVal)) {
          const diff = nextVal - prevVal;
          if (Math.abs(diff) < 1e-4) continue;
          const relMagnitude = Math.abs(prevVal) > 1e-3 ? Math.abs(diff) / Math.abs(prevVal) : Math.abs(diff);
          deltas.push({
            partId,
            partLabel: organMeta.label,
            fieldName,
            fieldLabel,
            unit,
            role,
            prev: prevVal,
            next: nextVal,
            delta: diff,
            score: (role === 'stock' || role === 'signal' ? 100 : 10) + Math.min(20, relMagnitude * 5),
            text: `${organMeta.label}·${fieldLabel} ${formatNumberValue(prevVal)} → ${formatNumberValue(nextVal)}${unit ? ` ${unit}` : ''} (${formatDeltaNumber(diff)})`,
          });
        } else if (
          (typeof nextVal === 'boolean' || typeof nextVal === 'string')
          && prevVal !== undefined
          && prevVal !== nextVal
        ) {
          deltas.push({
            partId,
            partLabel: organMeta.label,
            fieldName,
            fieldLabel,
            unit,
            role,
            prev: prevVal,
            next: nextVal,
            delta: null,
            score: 12,
            text: `${organMeta.label}·${fieldLabel}: ${formatFieldValue(prevVal)} → ${formatFieldValue(nextVal)}`,
          });
        }
      }
    }

    deltas.sort((a, b) => b.score - a.score);
    frameDeltas.set(idx, deltas);

    if (Array.isArray(entry.actionIds) && entry.actionIds.length > 0 && deltas.length > 0) {
      for (const actId of entry.actionIds) {
        const existing = actionDeltas.get(actId) ?? [];
        actionDeltas.set(actId, [...existing, ...deltas]);
      }
    }
  }

  // Fallback alignment by appliedAtSimulatedSeconds when actionIds weren't recorded on an entry
  const actionsList = Array.isArray(actions) ? actions : [];
  for (const act of actionsList) {
    if (!act?.id || actionDeltas.has(act.id)) continue;
    if (typeof act.appliedAtSimulatedSeconds !== 'number') continue;
    const matchIdx = entries.findIndex(
      (e) => e?.simulatedSeconds === act.appliedAtSimulatedSeconds && e?.reason !== 'boot',
    );
    if (matchIdx >= 0 && (frameDeltas.get(matchIdx)?.length ?? 0) > 0) {
      actionDeltas.set(act.id, frameDeltas.get(matchIdx));
    }
  }

  // Deduplicate per-action deltas by partId.fieldName
  for (const [actId, list] of actionDeltas.entries()) {
    const seen = new Set();
    const unique = [];
    for (const d of list) {
      const k = `${d.partId}.${d.fieldName}`;
      if (seen.has(k)) continue;
      seen.add(k);
      unique.push(d);
      if (unique.length >= 6) break;
    }
    actionDeltas.set(actId, unique);
  }

  // Recent causal timeline cards (newest first) for Overview cockpit
  const recentCausal = actionsList.slice(0, 6).map((act) => ({
    action: act,
    label: formatActionLabel(act.type),
    deltas: (actionDeltas.get(act.id) ?? []).slice(0, 3),
  }));

  return {
    actionDeltas,
    frameDeltas,
    recentCausal,
  };
}

/**
 * 汇总当前驱动身体变化的主要活跃事件/外力（运动、睡眠、胃排空、发热、待结算动作、高强体感等）。
 */
export function collectActiveDrivers(overview, sensations = [], { hideSensitive = false } = {}) {
  const parts = overview?.state?.parts ?? {};
  const drivers = [];

  const act = parts.physicalActivity;
  if (isPlainObject(act) && typeof act.remainingMinutes === 'number' && act.remainingMinutes > 0.1) {
    const intensity = typeof act.intensity === 'number' ? ` · 强度 ${formatNumberValue(act.intensity, 2)}` : '';
    drivers.push({
      id: 'driver-exercise',
      label: '运动进行中',
      detail: `剩余 ${Math.round(act.remainingMinutes)} 分钟${intensity}`,
      tone: 'warn',
      partId: 'physicalActivity',
    });
  }

  const sleep = parts.sleep;
  if (isPlainObject(sleep) && sleep.sleeping === true) {
    const stage = formatEnumValue(sleep.sleepStage) ?? sleep.sleepStage ?? '';
    drivers.push({
      id: 'driver-sleep',
      label: '睡眠中',
      detail: `${stage ? `${stage} · ` : ''}已睡 ${Math.round(sleep.sleepDurationMin ?? 0)} 分钟`,
      tone: 'accent',
      partId: 'sleep',
    });
  }

  const stomach = parts.stomach;
  if (isPlainObject(stomach) && typeof stomach.volumeMl === 'number' && stomach.volumeMl >= 20) {
    const kcal = typeof stomach.energyKcal === 'number' && stomach.energyKcal > 0
      ? ` · ${Math.round(stomach.energyKcal)} kcal`
      : '';
    drivers.push({
      id: 'driver-stomach',
      label: '胃排空消化',
      detail: `胃内容 ${Math.round(stomach.volumeMl)} mL${kcal}`,
      tone: 'ok',
      partId: 'stomach',
    });
  }

  const thermo = parts.thermoregulation;
  if (isPlainObject(thermo)) {
    const fever = typeof thermo.feverSetpointOffsetC === 'number' ? thermo.feverSetpointOffsetC : 0;
    const core = typeof thermo.coreTemperatureC === 'number' ? thermo.coreTemperatureC : null;
    const setp = typeof thermo.effectiveSetpointC === 'number' ? thermo.effectiveSetpointC : 37.0;
    if (fever >= 0.25) {
      drivers.push({
        id: 'driver-fever',
        label: '发热偏移',
        detail: `调定点 +${fever.toFixed(1)} °C`,
        tone: 'danger',
        partId: 'thermoregulation',
      });
    } else if (core !== null && Math.abs(core - setp) >= 0.4) {
      drivers.push({
        id: 'driver-thermo',
        label: core > setp ? '散热负荷' : '保暖负荷',
        detail: `核心 ${core.toFixed(2)} °C (基线 ${setp.toFixed(1)} °C)`,
        tone: 'warn',
        partId: 'thermoregulation',
      });
    }
  }

  if (!hideSensitive) {
    const sex = parts.sexualResponse;
    if (isPlainObject(sex) && ((sex.remainingSexMin ?? 0) > 0 || (sex.arousalMm ?? 0) >= 35)) {
      const stage = formatEnumValue(sex.stage) ?? sex.stage ?? '';
      drivers.push({
        id: 'driver-sex',
        label: '亲密活跃',
        detail: `${stage ? `${stage} · ` : ''}唤起 ${Math.round(sex.arousalMm ?? 0)} mm`,
        tone: 'warn',
        partId: 'sexualResponse',
      });
    }
    const mam = parts.mammaryGlands;
    if (isPlainObject(mam) && (mam.lactating === true || (mam.storedMilkMl ?? 0) >= 25)) {
      drivers.push({
        id: 'driver-lactation',
        label: '泌乳活跃',
        detail: `储奶 ${Math.round(mam.storedMilkMl ?? 0)} mL`,
        tone: 'accent',
        partId: 'mammaryGlands',
      });
    }
  }

  const queued = (overview?.actions ?? []).filter((a) => a.status === 'queued');
  if (queued.length > 0) {
    drivers.push({
      id: 'driver-queued',
      label: '动作排队待结算',
      detail: `${queued.length} 条 (${formatActionLabel(queued[0].type)})`,
      tone: 'warn',
      tab: 'timeline',
    });
  }

  const pendingNotifs = overview?.notifications?.pending ?? [];
  if (pendingNotifs.length > 0) {
    drivers.push({
      id: 'driver-notif',
      label: '待送达提醒',
      detail: `${pendingNotifs.length} 条`,
      tone: 'accent',
      tab: 'timeline',
    });
  }

  const highSens = (sensations ?? [])
    .filter((s) => s.isPrimary && typeof s.intensityMm === 'number' && s.intensityMm >= 55)
    .slice(0, 2);
  for (const s of highSens) {
    drivers.push({
      id: `driver-sens-${s.key}`,
      label: s.label,
      detail: `${Math.round(s.intensityMm)} mm`,
      tone: s.intensityMm >= 75 ? 'danger' : 'warn',
      partId: s.sourcePart,
    });
  }

  return drivers;
}

export function collectSensations(schema, state) {
  const items = [];
  const seenKeys = new Set();
  const sensations = state?.parts?.interoception?.sensations;

  if (isPlainObject(sensations)) {
    for (const [key, entry] of Object.entries(sensations)) {
      if (!isPlainObject(entry)) continue;
      const intensity = typeof entry.intensityMm === 'number' && Number.isFinite(entry.intensityMm)
        ? entry.intensityMm
        : null;
      const dot = key.indexOf('.');
      const sourcePart = dot > 0 ? key.slice(0, dot) : 'interoception';
      const label = typeof entry.label === 'string' && entry.label.trim()
        ? entry.label.trim()
        : key;
      seenKeys.add(key);
      items.push({
        id: `sensation:${key}`,
        key,
        partId: 'interoception',
        fieldName: 'sensations',
        nestedPath: [key, 'intensityMm'],
        sourcePart,
        label,
        intensityMm: intensity,
        level: typeof entry.level === 'string' ? entry.level : (entry.urgent ? 'urgent' : null),
        description: typeof entry.contextText === 'string'
          ? entry.contextText
          : (typeof entry.description === 'string' ? entry.description : null),
        unit: 'mm',
        isPrimary: true,
      });
    }
  }

  const modules = Array.isArray(schema?.modules) ? schema.modules : [];
  for (const mod of modules) {
    const partState = state?.parts?.[mod.id];
    const organMeta = resolveOrganDisplay(mod);
    for (const [fieldName, decl] of Object.entries(mod.fields ?? {})) {
      if (decl?.unit !== 'mm') continue;
      const rawVal = partState?.[fieldName];
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) continue;
      const key = `${mod.id}.${fieldName}`;
      if (seenKeys.has(key)) continue;

      const isPrimary = mod.id === 'interoception'
        ? PRIMARY_INTEROCEPTION_FIELDS.has(fieldName)
        : !organMeta.isBuiltin;
      const fieldLabel = resolveFieldLabel(fieldName, decl?.display);
      const displayLabel = mod.id === 'interoception'
        ? fieldLabel
        : `${organMeta.label} · ${fieldLabel}`;

      items.push({
        id: `field:${key}`,
        key,
        partId: mod.id,
        fieldName,
        nestedPath: null,
        sourcePart: mod.id,
        label: displayLabel,
        intensityMm: rawVal,
        level: null,
        description: null,
        unit: 'mm',
        isPrimary,
      });
    }
  }

  items.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    const bv = b.intensityMm ?? -1;
    const av = a.intensityMm ?? -1;
    if (bv !== av) return bv - av;
    return a.key.localeCompare(b.key);
  });
  return items;
}

export function buildPartsCatalog(schema, state, timeline, { hideSensitive = false, includeFrozen = false, retiredParts = null } = {}) {
  const schemaModules = Array.isArray(schema?.modules) ? schema.modules : [];
  const stateParts = isPlainObject(state?.parts) ? state.parts : {};
  const retiredMap = isPlainObject(retiredParts) ? retiredParts : {};
  const loadedIds = new Set(schemaModules.map((m) => m.id));
  const modules = schemaModules.length > 0
    ? schemaModules
    : Object.keys(stateParts).map((id) => ({
      id,
      actionTypes: [],
      fields: Object.fromEntries(
        Object.keys(isPlainObject(stateParts[id]) ? stateParts[id] : {}).map((field) => [
          field,
          { unit: '', mode: 'snapshot' },
        ]),
      ),
    }));

  const parts = [];
  function pushModulePart(mod, { frozen = false, partStateOverride = null } = {}) {
    const modSensitive = Boolean(
      mod.display?.sensitive === true
      || (mod.nsfwActionCategories && Object.keys(mod.nsfwActionCategories).length > 0),
    );
    if (hideSensitive && modSensitive) return;

    const organMeta = resolveOrganDisplay(mod);
    const partState = isPlainObject(partStateOverride)
      ? partStateOverride
      : (isPlainObject(stateParts[mod.id]) ? stateParts[mod.id] : {});
    const fieldNames = new Set([
      ...Object.keys(mod.fields ?? {}),
      ...Object.keys(partState),
    ]);
    const fields = [];
    let hasChangedField = false;

    for (const fieldName of fieldNames) {
      const decl = isPlainObject(mod.fields?.[fieldName]) ? mod.fields[fieldName] : null;
      const fieldDisplay = isPlainObject(decl?.display) ? decl.display : null;
      if (fieldDisplay?.hidden === true) continue;
      const fieldSensitive = Boolean(fieldDisplay?.sensitive === true || modSensitive);
      if (hideSensitive && fieldSensitive) continue;

      const value = Object.hasOwn(partState, fieldName) ? partState[fieldName] : null;
      const changedRecently = !frozen && (timeline?.changedFieldKeys?.has(`${mod.id}.${fieldName}`) ?? false);
      if (changedRecently) hasChangedField = true;

      const role = inferFieldRole(mod.id, fieldName, decl);
      const isNumeric = typeof value === 'number' && Number.isFinite(value);
      const kind = value === null || value === undefined
        ? 'null'
        : isNumeric
          ? (decl?.unit === 'mm' || fieldDisplay?.widget === 'bar' ? 'vas' : 'number')
          : typeof value === 'boolean' || typeof value === 'string'
            ? 'badge'
            : 'structured';

      fields.push({
        partId: mod.id,
        name: fieldName,
        label: resolveFieldLabel(fieldName, fieldDisplay),
        role,
        order: typeof fieldDisplay?.order === 'number' ? fieldDisplay.order : 1000,
        unit: typeof decl?.unit === 'string' ? decl.unit : '',
        mode: typeof decl?.mode === 'string' ? decl.mode : (frozen ? 'frozen' : 'untyped'),
        contributors: Array.isArray(decl?.contributors) ? decl.contributors : [],
        transferOut: Array.isArray(decl?.transferOut) ? decl.transferOut : [],
        transferIn: Array.isArray(decl?.transferIn) ? decl.transferIn : [],
        axisRange: parseAxisRange(fieldDisplay),
        precision: Number.isInteger(fieldDisplay?.precision) ? fieldDisplay.precision : undefined,
        sensitive: fieldSensitive,
        kind,
        value,
        changedRecently,
      });
    }

    fields.sort((a, b) => {
      const ra = ROLE_ORDER[a.role] ?? 1;
      const rb = ROLE_ORDER[b.role] ?? 1;
      if (ra !== rb) return ra - rb;
      return (a.order - b.order) || a.name.localeCompare(b.name);
    });

    parts.push({
      id: mod.id,
      label: organMeta.label,
      description: frozen ? '该部位已从当前脚本清单中卸载，以下为存档保留的冻结历史快照' : organMeta.description,
      systemId: organMeta.systemId,
      systemColor: organMeta.systemColor,
      regionId: organMeta.regionId,
      regionLabel: organMeta.regionLabel || getRegionInfo(organMeta.regionId).label,
      group: organMeta.systemLabel,
      order: frozen ? 980 + organMeta.order : organMeta.order,
      origin: frozen ? 'frozen' : (mod.origin ?? null),
      scriptRef: frozen ? null : (mod.scriptRef ?? null),
      actionTypes: frozen ? [] : (Array.isArray(mod.actionTypes) ? mod.actionTypes : []),
      sensitive: modSensitive,
      frozen,
      hasChangedField,
      fields,
    });
  }

  for (const mod of modules) {
    pushModulePart(mod, { frozen: false });
  }

  // Surface uninstalled frozen checkpoint parts transparently when schema is loaded
  if (includeFrozen && schema?.loaded === true) {
    const emittedFrozenIds = new Set();
    const emitFrozenPart = (partId, partVal) => {
      if (loadedIds.has(partId) || emittedFrozenIds.has(partId)) return;
      emittedFrozenIds.add(partId);
      pushModulePart({
        id: partId,
        actionTypes: [],
        fields: Object.fromEntries(
          Object.keys(isPlainObject(partVal) ? partVal : {}).map((f) => [f, { unit: '', mode: 'frozen' }]),
        ),
      }, { frozen: true, partStateOverride: partVal });
    };
    for (const [partId, partVal] of Object.entries(retiredMap)) {
      emitFrozenPart(partId, partVal);
    }
    for (const partId of Object.keys(stateParts)) {
      emitFrozenPart(partId, stateParts[partId]);
    }
  }

  parts.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
  return parts;
}

export function collectVitalCards(partsCatalog, state, timeline = null) {
  const partMap = new Map(partsCatalog.map((p) => [p.id, p]));
  const cards = [];

  for (const spec of VITAL_CARD_SPECS) {
    const part = partMap.get(spec.partId);
    if (!part || part.frozen) continue;
    const partState = state?.parts?.[spec.partId];
    if (!isPlainObject(partState) || !Object.hasOwn(partState, spec.fieldName)) continue;

    if (typeof spec.format === 'function') {
      const formatted = spec.format(state);
      if (!formatted) continue;
      const chartField = formatted.chartField ?? spec.fieldName;
      const chartable = typeof partState[chartField] === 'number';
      const series = chartable && timeline
        ? timeline.extractSeries(spec.partId, chartField, { currentValue: partState[chartField] })
        : null;
      cards.push({
        id: spec.id,
        label: spec.label,
        partId: spec.partId,
        regionId: part.regionId,
        fieldName: chartField,
        primary: formatted.primary,
        unit: formatted.unit ?? '',
        sub: formatted.sub ?? '',
        baseline: null,
        baselineLabel: formatted.baselineLabel ?? '',
        deltaInfo: series ? computeSeriesDelta(series.points) : null,
        precision: 1,
        tone: formatted.tone ?? '',
        color: part.systemColor,
        chartable,
      });
      continue;
    }

    const val = partState[spec.fieldName];
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    const baseline = typeof spec.baselineOf === 'function' ? spec.baselineOf(state) : null;
    const series = timeline
      ? timeline.extractSeries(spec.partId, spec.fieldName, { currentValue: val })
      : null;
    cards.push({
      id: spec.id,
      label: spec.label,
      partId: spec.partId,
      regionId: part.regionId,
      fieldName: spec.fieldName,
      primary: formatNumberValue(val, spec.precision),
      unit: spec.unit ?? '',
      sub: typeof spec.subOf === 'function' ? spec.subOf(state) : '',
      baseline: typeof baseline === 'number' && Number.isFinite(baseline) ? baseline : null,
      baselineLabel: typeof baseline === 'number' && Number.isFinite(baseline)
        ? `工程基线 ${formatNumberValue(baseline, spec.precision)}${spec.unit ? ` ${spec.unit}` : ''}`
        : '',
      deltaInfo: series ? computeSeriesDelta(series.points) : null,
      precision: spec.precision,
      tone: '',
      color: part.systemColor,
      chartable: true,
    });
  }

  // Fallback for non-human / custom bodies: skip interoception, brainNotify, frozen & meta fields
  if (cards.length === 0) {
    for (const part of partsCatalog) {
      if (part.frozen || part.id === 'interoception' || part.id === 'brainNotify') continue;
      for (const field of part.fields) {
        if (field.role === 'meta') continue;
        if (field.kind !== 'number' && field.kind !== 'vas') continue;
        const series = timeline
          ? timeline.extractSeries(part.id, field.name, { currentValue: field.value })
          : null;
        cards.push({
          id: `custom:${part.id}.${field.name}`,
          label: `${part.label} · ${field.label}`,
          partId: part.id,
          regionId: part.regionId,
          fieldName: field.name,
          primary: formatNumberValue(field.value, field.precision),
          unit: field.unit || '',
          sub: part.group,
          baseline: null,
          baselineLabel: '',
          deltaInfo: series ? computeSeriesDelta(series.points) : null,
          precision: field.precision,
          tone: '',
          color: part.systemColor,
          chartable: true,
        });
        if (cards.length >= 6) break;
      }
      if (cards.length >= 6) break;
    }
  }

  return cards;
}

export function summarizeSystems(partsCatalog) {
  const buckets = new Map();
  for (const part of partsCatalog) {
    const key = part.systemId || 'custom';
    if (!buckets.has(key)) {
      const info = getSystemInfo(key);
      buckets.set(key, {
        systemId: key,
        label: key === 'custom' && part.group ? part.group : info.label,
        color: part.systemColor || info.color,
        order: info.order,
        summary: info.summary,
        parts: [],
        regionIds: new Set(),
        activeCount: 0,
        previews: [],
      });
    }
    const bucket = buckets.get(key);
    bucket.parts.push(part);
    if (part.regionId) bucket.regionIds.add(part.regionId);
    if (part.hasChangedField) bucket.activeCount += 1;
    if (bucket.previews.length < 2 && !part.frozen) {
      const pick = part.fields.find((f) => f.role !== 'meta' && (f.kind === 'number' || f.kind === 'vas') && f.value !== null && f.value !== 0)
        ?? part.fields.find((f) => f.role !== 'meta' && (f.kind === 'number' || f.kind === 'vas'));
      if (pick) {
        bucket.previews.push(`${part.label} ${pick.label} ${formatNumberValue(pick.value, pick.precision)}${pick.unit ? ` ${pick.unit}` : ''}`);
      }
    }
  }

  const systemOrder = new Map(BODY_SYSTEMS.map((s) => [s.id, s.order]));
  return [...buckets.values()].sort(
    (a, b) => (systemOrder.get(a.systemId) ?? 99) - (systemOrder.get(b.systemId) ?? 99),
  );
}

export function alignActionsToWindow(actions, minSimSec, maxSimSec) {
  if (!Array.isArray(actions) || !Number.isFinite(minSimSec) || !Number.isFinite(maxSimSec)) {
    return [];
  }
  const aligned = [];
  for (const record of actions) {
    if (!isPlainObject(record)) continue;
    const simSec = typeof record.appliedAtSimulatedSeconds === 'number'
      ? record.appliedAtSimulatedSeconds
      : (typeof record.effectiveAt === 'number'
        ? record.effectiveAt
        : record.queuedAtSimulatedSeconds);
    if (typeof simSec !== 'number' || !Number.isFinite(simSec)) continue;
    if (simSec < minSimSec || simSec > maxSimSec) continue;
    aligned.push({
      id: record.id,
      type: record.type,
      status: record.status,
      simulatedSeconds: simSec,
    });
  }
  aligned.sort((a, b) => a.simulatedSeconds - b.simulatedSeconds);
  return aligned;
}
