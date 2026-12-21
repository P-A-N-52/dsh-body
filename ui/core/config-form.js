/**
 * 身体配置表单（编辑体型与参数）的 DOM 无关数据转换、检索与提示构造。
 * 输入输出均为纯 JSON 值；字符串草稿与数值请求体之间的转换语义、错误与提示文本
 * 必须与行为等价验收保持一致，调整前先对照 test/ui.config-form.test.mjs 与
 * test/ui.frontend.test.mjs 的配置表单集成用例。
 */

export function formatTimezoneOffset(offsetMin) {
  if (typeof offsetMin !== 'number' || !Number.isFinite(offsetMin)) return '跟随宿主时区';
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

export function createConfigDraft(overview) {
  const cfg = overview?.config;
  const prof = cfg?.profile ?? {};
  return {
    bodyId: overview.bodyId,
    weightKg: String(prof.weightKg ?? 75),
    heightCm: String(prof.heightCm ?? 170),
    bodyFatPercent: prof.bodyFatPercent !== null && prof.bodyFatPercent !== undefined ? String(prof.bodyFatPercent) : '',
    timezoneOffsetMin: prof.timezoneOffsetMin !== null && prof.timezoneOffsetMin !== undefined ? String(prof.timezoneOffsetMin) : '',
    lactating: Boolean(prof.lactating),
    active: cfg?.active !== false,
    nsfwSexual: Boolean(cfg?.nsfwSexual),
    nsfwLactation: Boolean(cfg?.nsfwLactation),
    parameters: Object.entries(cfg?.parameters ?? {}).map(([id, val]) => ({
      id,
      value: val === null ? '' : String(val),
    })),
  };
}

export function buildConfigPayloadFromDraft(draft) {
  const profile = {
    weightKg: Number(draft.weightKg),
    heightCm: Number(draft.heightCm),
    bodyFatPercent: draft.bodyFatPercent.trim() === '' ? null : Number(draft.bodyFatPercent),
    timezoneOffsetMin: draft.timezoneOffsetMin.trim() === '' ? null : Number(draft.timezoneOffsetMin),
    lactating: Boolean(draft.lactating),
  };
  const parameters = {};
  for (const row of draft.parameters) {
    const id = row.id.trim();
    if (!id) continue;
    parameters[id] = row.value.trim() === '' ? null : Number(row.value);
  }
  return {
    bodyId: draft.bodyId,
    active: Boolean(draft.active),
    nsfwSexual: Boolean(draft.nsfwSexual),
    nsfwLactation: Boolean(draft.nsfwLactation),
    profile,
    parameters,
  };
}

export function filterParameterCatalogMatches(parametersCatalog, searchValue, draftParameters) {
  const q = searchValue.trim().toLowerCase();
  if (!q) return [];
  const added = new Set(draftParameters.map((p) => p.id));
  return parametersCatalog.filter(
    (c) => !added.has(c.id) && (
      c.id.toLowerCase().includes(q)
      || (c.owner && c.owner.toLowerCase().includes(q))
      || (c.notes && c.notes.toLowerCase().includes(q))
    ),
  ).slice(0, 8);
}

export function buildConfigDryRunNotice(res) {
  return res.ok
    ? {
      tone: res.warnings?.length > 0 ? 'warn' : 'ok',
      lines: ['配置参数校验通过，可安全备份并重启生效。', ...(res.warnings ?? []).map((w) => `提示: ${w}`)],
    }
    : { tone: 'err', lines: res.errors ?? ['配置校验未通过'] };
}

export function buildConfigSaveNotice(res) {
  return {
    tone: 'ok',
    lines: [
      `配置已写入并完成单身体受控重启（${res.bodyId}）。`,
      res.backupName ? `自动备份文件: ${res.backupName}` : null,
      ...(res.warnings ?? []).map((w) => `提示: ${w}`),
    ].filter(Boolean),
  };
}

/**
 * 装配草稿 → 脚本清单解析（纯数据）：preset 脚本先置底，选中 ref 按目录 entry 解析，
 * 未知名目原样保留字符串。无 DOM、无 uiState 依赖。
 */
export function resolveAssemblyScriptsFromDraft(draft, meta) {
  const entryByRef = new Map((meta?.availableModules ?? []).map((m) => [m.ref, m.entry]));
  if (draft.presetId) {
    const preset = meta?.presets?.find((p) => p.id === draft.presetId);
    if (preset) {
      for (const s of preset.scripts) {
        const ref = typeof s === 'string' ? s : s.path;
        entryByRef.set(ref, s);
      }
    }
  }
  const scripts = [];
  for (const ref of draft.selectedRefs) {
    scripts.push(entryByRef.get(ref) ?? ref);
  }
  return scripts;
}
