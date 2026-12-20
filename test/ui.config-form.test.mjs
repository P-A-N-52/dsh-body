import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConfigDryRunNotice,
  buildConfigPayloadFromDraft,
  buildConfigSaveNotice,
  createConfigDraft,
  filterParameterCatalogMatches,
  formatTimezoneOffset,
} from '../ui/core/config-form.js';

// 覆盖 3B 验收要求的 DOM 无关逻辑：草稿初始化、字符串→数值请求体转换、
// 参数目录检索、时区偏移显示、Dry-run / 保存后的错误与提示文本构造。
// 这些期望值与重构前 ui/core/app.js 内联实现逐字一致（经 oracle 对比脚本核对）。

test('createConfigDraft defaults to 75kg/170cm when profile is missing or partial', () => {
  assert.deepEqual(createConfigDraft({ bodyId: 'b1' }), {
    bodyId: 'b1',
    weightKg: '75',
    heightCm: '170',
    bodyFatPercent: '',
    timezoneOffsetMin: '',
    lactating: false,
    active: true,
    nsfwSexual: false,
    nsfwLactation: false,
    parameters: [],
  });

  const draft = createConfigDraft({
    bodyId: 'b1',
    config: {
      active: true,
      nsfwSexual: true,
      nsfwLactation: false,
      profile: { weightKg: 70, heightCm: 175, bodyFatPercent: null, timezoneOffsetMin: 480, lactating: true },
      parameters: { 'stomach.emptyingK': 0.4, 'heart.hrRest': null },
    },
  });
  assert.equal(draft.weightKg, '70');
  assert.equal(draft.heightCm, '175');
  // null 体脂率回显为空串（不是 "null"），数值时区偏移转为字符串
  assert.equal(draft.bodyFatPercent, '');
  assert.equal(draft.timezoneOffsetMin, '480');
  assert.equal(draft.lactating, true);
  assert.equal(draft.nsfwSexual, true);
  assert.equal(draft.nsfwLactation, false);
  // null 覆盖值（= 恢复默认语义）回显为空串；Object.entries 顺序保持
  assert.deepEqual(draft.parameters, [
    { id: 'stomach.emptyingK', value: '0.4' },
    { id: 'heart.hrRest', value: '' },
  ]);
});

test('createConfigDraft treats active:false as paused and missing active as running', () => {
  assert.equal(createConfigDraft({ bodyId: 'b', config: { active: false } }).active, false);
  assert.equal(createConfigDraft({ bodyId: 'b', config: {} }).active, true);
  assert.equal(createConfigDraft({ bodyId: 'b', config: { active: null } }).active, true);
});

test('createConfigDraft preserves zero values instead of blanking them', () => {
  const draft = createConfigDraft({
    bodyId: 'b',
    config: { profile: { weightKg: 0, heightCm: 0, bodyFatPercent: 0, timezoneOffsetMin: 0 } },
  });
  assert.equal(draft.weightKg, '0');
  assert.equal(draft.heightCm, '0');
  assert.equal(draft.bodyFatPercent, '0');
  assert.equal(draft.timezoneOffsetMin, '0');
});

test('buildConfigPayloadFromDraft converts numeric strings and nulls empty optional fields', () => {
  const payload = buildConfigPayloadFromDraft({
    bodyId: 'b1',
    weightKg: '70.5',
    heightCm: '175',
    bodyFatPercent: '',
    timezoneOffsetMin: ' ',
    lactating: true,
    active: true,
    nsfwSexual: false,
    nsfwLactation: true,
    parameters: [
      { id: 'stomach.emptyingK', value: '0.4' },
      { id: 'heart.hrRest', value: '' },
    ],
  });
  assert.deepEqual(payload, {
    bodyId: 'b1',
    active: true,
    nsfwSexual: false,
    nsfwLactation: true,
    profile: {
      weightKg: 70.5,
      heightCm: 175,
      bodyFatPercent: null,
      timezoneOffsetMin: null,
      lactating: true,
    },
    parameters: { 'stomach.emptyingK': 0.4, 'heart.hrRest': null },
  });
});

test('buildConfigPayloadFromDraft empty/whitespace-only ids are dropped, later duplicate id wins', () => {
  const payload = buildConfigPayloadFromDraft({
    bodyId: 'b1',
    weightKg: '75',
    heightCm: '170',
    bodyFatPercent: '',
    timezoneOffsetMin: '',
    lactating: false,
    active: true,
    nsfwSexual: false,
    nsfwLactation: false,
    parameters: [
      { id: '', value: '1' },
      { id: '   ', value: '2' },
      { id: ' x ', value: '5' },
      { id: 'dup', value: '1' },
      { id: 'dup', value: '2' },
    ],
  });
  assert.deepEqual(payload.parameters, { x: 5, dup: 2 });
});

test('buildConfigPayloadFromDraft uses Number() conversion exactly (garbage becomes NaN)', () => {
  // 服务器端 validateConfigPatch 负责拒绝 NaN/超范围；UI 层只做 Number() 转换，不做拦截。
  const payload = buildConfigPayloadFromDraft({
    bodyId: 'b1',
    weightKg: 'abc',
    heightCm: '',
    bodyFatPercent: 'zzz',
    timezoneOffsetMin: '+90',
    lactating: 1,
    active: 0,
    nsfwSexual: '',
    nsfwLactation: 'x',
    parameters: [{ id: 'p', value: 'abc' }],
  });
  assert.equal(Number.isNaN(payload.profile.weightKg), true);
  assert.equal(payload.profile.heightCm, 0);
  assert.equal(Number.isNaN(payload.profile.bodyFatPercent), true);
  assert.equal(payload.profile.timezoneOffsetMin, 90);
  assert.equal(payload.profile.lactating, true);
  assert.equal(payload.active, false);
  assert.equal(payload.nsfwSexual, false);
  assert.equal(payload.nsfwLactation, true);
  assert.equal(Number.isNaN(payload.parameters.p), true);
});

test('filterParameterCatalogMatches matches case-insensitively on id/owner/notes, excludes added, caps at 8', () => {
  const catalog = [
    { id: 'stomach.emptyingK', owner: 'stomach', notes: '胃排空', defaultValue: 0.4 },
    { id: 'stomach.capacityMl', owner: 'STOMACH', notes: '容量', defaultValue: 4000 },
    { id: 'heart.hrRest', owner: 'heart', notes: null, defaultValue: 62 },
    { id: 'lung.vc', owner: 'lung', defaultValue: 4600 },
    ...Array.from({ length: 20 }, (_, i) => ({ id: `extra.param${i}`, owner: 'extra', notes: '', defaultValue: i })),
  ];

  // 空检索串（含纯空白）不出结果
  assert.deepEqual(filterParameterCatalogMatches(catalog, '', []), []);
  assert.deepEqual(filterParameterCatalogMatches(catalog, '   ', []), []);

  // id 大小写不敏感
  assert.deepEqual(
    filterParameterCatalogMatches(catalog, 'STOMACH', []).map((c) => c.id),
    ['stomach.emptyingK', 'stomach.capacityMl'],
  );
  // owner 大小写不敏感（STOMACH owner 也能命中小写检索）
  assert.deepEqual(
    filterParameterCatalogMatches(catalog, 'stomach', []).map((c) => c.id),
    ['stomach.emptyingK', 'stomach.capacityMl'],
  );
  // notes 参与检索
  assert.deepEqual(
    filterParameterCatalogMatches(catalog, '胃', []).map((c) => c.id),
    ['stomach.emptyingK'],
  );
  // 已在草稿中的参数被排除
  assert.deepEqual(
    filterParameterCatalogMatches(catalog, 'stomach', [{ id: 'stomach.emptyingK' }]).map((c) => c.id),
    ['stomach.capacityMl'],
  );
  // 结果上限 8 条
  const wide = filterParameterCatalogMatches(catalog, 'param', []);
  assert.equal(wide.length, 8);
  assert.equal(wide[0].id, 'extra.param0');
  // notes 缺失或为 null 的条目可安全参与过滤
  assert.deepEqual(
    filterParameterCatalogMatches(catalog, 'heart', []).map((c) => c.id),
    ['heart.hrRest'],
  );
});

test('formatTimezoneOffset renders UTC±hh:mm or host-timezone fallback', () => {
  assert.equal(formatTimezoneOffset(480), 'UTC+08:00');
  assert.equal(formatTimezoneOffset(-480), 'UTC-08:00');
  assert.equal(formatTimezoneOffset(0), 'UTC+00:00');
  assert.equal(formatTimezoneOffset(525), 'UTC+08:45');
  assert.equal(formatTimezoneOffset(-45), 'UTC-00:45');
  assert.equal(formatTimezoneOffset(30), 'UTC+00:30');
  assert.equal(formatTimezoneOffset(null), '跟随宿主时区');
  assert.equal(formatTimezoneOffset(undefined), '跟随宿主时区');
  assert.equal(formatTimezoneOffset(NaN), '跟随宿主时区');
  assert.equal(formatTimezoneOffset(Infinity), '跟随宿主时区');
  assert.equal(formatTimezoneOffset('480'), '跟随宿主时区');
});

test('buildConfigDryRunNotice renders pass/warn/error tones with exact text', () => {
  assert.deepEqual(buildConfigDryRunNotice({ ok: true }), {
    tone: 'ok',
    lines: ['配置参数校验通过，可安全备份并重启生效。'],
  });
  assert.deepEqual(buildConfigDryRunNotice({ ok: true, warnings: ['范围偏大'] }), {
    tone: 'warn',
    lines: ['配置参数校验通过，可安全备份并重启生效。', '提示: 范围偏大'],
  });
  assert.deepEqual(buildConfigDryRunNotice({ ok: false, errors: ['体重超出范围 20–300 kg'] }), {
    tone: 'err',
    lines: ['体重超出范围 20–300 kg'],
  });
  // errors 缺失时兜底固定文案
  assert.deepEqual(buildConfigDryRunNotice({ ok: false }), {
    tone: 'err',
    lines: ['配置校验未通过'],
  });
});

test('buildConfigSaveNotice renders restart/backup/warning lines, dropping absent backup', () => {
  assert.deepEqual(buildConfigSaveNotice({ bodyId: 'b1', backupName: 'body-state.1700000000000.bak', warnings: ['w'] }), {
    tone: 'ok',
    lines: [
      '配置已写入并完成单身体受控重启（b1）。',
      '自动备份文件: body-state.1700000000000.bak',
      '提示: w',
    ],
  });
  assert.deepEqual(buildConfigSaveNotice({ bodyId: 'b1' }), {
    tone: 'ok',
    lines: ['配置已写入并完成单身体受控重启（b1）。'],
  });
  // 空 backupName 同样被过滤（假值）
  assert.deepEqual(buildConfigSaveNotice({ bodyId: 'b1', backupName: '', warnings: [] }), {
    tone: 'ok',
    lines: ['配置已写入并完成单身体受控重启（b1）。'],
  });
});
