/**
 * `dsh body plugin ...` 文本输出格式化（纯函数，无 IO）。
 *
 * 输出行由 commands/plugin-commands 经 stripControlSequences + 列宽截断后写入终端；
 * 本模块只负责把 status / preflight / update / importBaseline 结果排成清晰的分列文本，
 * 对缺失或非法字段容错，不推断、不补零。
 */

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boolText(value) {
  if (value === true) return 'true';
  if (value === false) return 'false';
  return 'null';
}

function scalar(value) {
  if (value === undefined) return '-';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function valueText(value) {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'string') return value === '' ? '""' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function timeText(ms) {
  if (typeof ms === 'number' && Number.isFinite(ms)) {
    try {
      return new Date(ms).toISOString();
    } catch {
      return String(ms);
    }
  }
  if (typeof ms === 'string' && ms !== '') return ms;
  return '未知';
}

export function formatBuildInfo(info) {
  if (!isRecord(info)) return '未知';
  const name = typeof info.packageName === 'string' && info.packageName ? info.packageName : '?';
  const version = typeof info.packageVersion === 'string' && info.packageVersion ? info.packageVersion : '?';
  const commit = typeof info.gitCommit === 'string' && info.gitCommit ? ` @${info.gitCommit}` : '';
  return `${name}@${version}${commit}`;
}

function pushBackfillKey(lines, indent, key) {
  const parts = [
    `id=${scalar(key.id ?? key.parameterId)}`,
    `defaultValue=${valueText(key.defaultValue)}`,
    `status=${scalar(key.status)}`,
  ];
  if (key.fileRef !== undefined || key.reference !== undefined) {
    parts.push(`fileRef=${scalar(key.fileRef ?? key.reference)}`);
  }
  if (key.bodyId !== undefined) parts.push(`bodyId=${scalar(key.bodyId)}`);
  if (key.unit !== undefined && key.unit !== null && key.unit !== '') parts.push(`unit=${scalar(key.unit)}`);
  lines.push(`${indent}- ${parts.join(' · ')}`);
}

function blockerHead(blocker) {
  const code = scalar(blocker.code ?? 'unknown');
  const bodyId = blocker.bodyId !== undefined && blocker.bodyId !== null ? ` [${scalar(blocker.bodyId)}]` : '';
  return `${code}${bodyId}`;
}

function pushBlocker(lines, indent, blocker) {
  if (!isRecord(blocker)) {
    lines.push(`${indent}- ${scalar(blocker)}`);
    return;
  }
  lines.push(`${indent}- ${blockerHead(blocker)}: ${scalar(blocker.message ?? '')}`);
  const details = [];
  if (blocker.id !== undefined || blocker.parameterId !== undefined) {
    details.push(`id=${scalar(blocker.id ?? blocker.parameterId)}`);
  }
  if (blocker.status !== undefined) details.push(`status=${scalar(blocker.status)}`);
  if (blocker.defaultValue !== undefined) details.push(`defaultValue=${valueText(blocker.defaultValue)}`);
  if (blocker.fileRef !== undefined || blocker.reference !== undefined) {
    details.push(`fileRef=${scalar(blocker.fileRef ?? blocker.reference)}`);
  }
  if (blocker.actionId !== undefined) details.push(`actionId=${scalar(blocker.actionId)}`);
  if (blocker.reason !== undefined) details.push(`reason=${scalar(blocker.reason)}`);
  if (details.length > 0) {
    lines.push(`${indent}  ${details.join(' · ')}`);
  }
  if (Array.isArray(blocker.missing) && blocker.missing.length > 0) {
    lines.push(`${indent}  缺键清单（${blocker.missing.length}）：`);
    for (const item of blocker.missing) {
      if (isRecord(item)) pushBackfillKey(lines, `${indent}    `, item);
      else lines.push(`${indent}    - ${scalar(item)}`);
    }
  }
  if (Array.isArray(blocker.missingBodies) && blocker.missingBodies.length > 0) {
    lines.push(`${indent}  missingBodies: ${blocker.missingBodies.map(scalar).join(', ')}`);
  }
}

function pushBlockers(lines, title, blockers, indent = '  ') {
  if (!Array.isArray(blockers) || blockers.length === 0) return;
  lines.push(`${indent}${title}（${blockers.length}）：`);
  blockers.forEach((blocker) => pushBlocker(lines, `${indent}  `, blocker));
}

function collectBackfillKeys(source) {
  const keys = [];
  const seen = new Set();
  const push = (item, fallbackBodyId) => {
    if (!isRecord(item)) return;
    const merged = fallbackBodyId !== undefined && item.bodyId === undefined
      ? { ...item, bodyId: fallbackBodyId }
      : item;
    const key = [merged.bodyId ?? '', merged.fileRef ?? merged.reference ?? '', merged.id ?? merged.parameterId ?? ''].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    keys.push(merged);
  };
  pushAllArray(source.backfillableMissingKeys);
  for (const blocker of Array.isArray(source.blockers) ? source.blockers : []) {
    if (isRecord(blocker)) pushAllArray(blocker.missing, blocker.bodyId);
  }
  for (const stageKey of ['preflight', 'recheck']) {
    const stage = source[stageKey];
    if (!isRecord(stage)) continue;
    for (const body of Array.isArray(stage.bodies) ? stage.bodies : []) {
      if (!isRecord(body)) continue;
      for (const item of Array.isArray(body.backfillableMissingKeys) ? body.backfillableMissingKeys : []) {
        push(item, body.bodyId);
      }
    }
    for (const blocker of Array.isArray(stage.blockers) ? stage.blockers : []) {
      if (isRecord(blocker)) pushAllArray(blocker.missing, blocker.bodyId);
    }
  }
  if (keys.length === 0) {
    const pushPatch = (patch, bodyId) => {
      if (!isRecord(patch)) return;
      for (const [fileRef, values] of Object.entries(patch)) {
        if (!isRecord(values)) continue;
        for (const [id, defaultValue] of Object.entries(values)) {
          push({ fileRef, id, defaultValue }, bodyId);
        }
      }
    };
    pushPatch(source.backfillPatch);
    for (const body of Array.isArray(source.bodies) ? source.bodies : []) {
      if (isRecord(body)) pushPatch(body.backfillPatch, body.bodyId);
    }
    for (const stageKey of ['preflight', 'recheck']) {
      const stage = source[stageKey];
      if (!isRecord(stage)) continue;
      for (const body of Array.isArray(stage.bodies) ? stage.bodies : []) {
        if (isRecord(body)) pushPatch(body.backfillPatch, body.bodyId);
      }
    }
  }
  function pushAllArray(list, fallbackBodyId) {
    if (!Array.isArray(list)) return;
    for (const item of list) push(item, fallbackBodyId);
  }
  return keys;
}

function pushBackfillSummary(lines, source, indent = '  ') {
  const keys = collectBackfillKeys(source);
  const backfilled = source.backfilled === true;
  const patchCount = countBackfillPatch(source);
  const parts = [`backfilled=${boolText(source.backfilled)}`, `可补缺键=${keys.length}`];
  if (patchCount > 0) parts.push(`补丁键=${patchCount}`);
  lines.push(`${indent}补缺: ${parts.join(' · ')}`);
  if (keys.length > 0) {
    lines.push(`${indent}  缺键清单：`);
    for (const key of keys) pushBackfillKey(lines, `${indent}    `, key);
  }
  if (backfilled && keys.length === 0) {
    lines.push(`${indent}  （受控补缺已执行）`);
  }
}

function countBackfillPatch(source) {
  let count = 0;
  const visit = (patch) => {
    if (!isRecord(patch)) return;
    for (const value of Object.values(patch)) {
      if (isRecord(value)) count += Object.keys(value).length;
    }
  };
  visit(source.backfillPatch);
  for (const body of Array.isArray(source.bodies) ? source.bodies : []) {
    if (isRecord(body)) visit(body.backfillPatch);
  }
  for (const stageKey of ['preflight', 'recheck']) {
    const stage = source[stageKey];
    if (!isRecord(stage)) continue;
    for (const body of Array.isArray(stage.bodies) ? stage.bodies : []) {
      if (isRecord(body)) visit(body.backfillPatch);
    }
  }
  return count;
}

function pushDlcLines(lines, dlc) {
  if (!isRecord(dlc)) {
    lines.push('  DLC: 未知');
    return;
  }
  const valid = dlc.valid ?? dlc.linksValid;
  lines.push(`  DLC: present=${boolText(dlc.present)} · linksValid=${boolText(valid)} · broken=${boolText(dlc.broken)}`);
  for (const name of ['manifest', 'sexualResponse', 'lib', 'jsonSafe']) {
    const link = dlc[name];
    if (!isRecord(link)) continue;
    const parts = [`exists=${boolText(link.exists)}`, `symlink=${boolText(link.symlink)}`, `valid=${boolText(link.valid)}`];
    if (typeof link.target === 'string' && link.target !== '') parts.push(`target=${link.target}`);
    lines.push(`    ${name}: ${parts.join(' · ')}`);
  }
}

function pushBootFailures(lines, failures) {
  if (!Array.isArray(failures) || failures.length === 0) {
    lines.push('  bootFailures: 无');
    return;
  }
  lines.push(`  bootFailures: ${failures.length} 项`);
  for (const failure of failures) {
    if (isRecord(failure)) {
      const code = failure.code ?? failure.kind ?? failure.reason ?? null;
      const bodyId = failure.bodyId ?? failure.id ?? null;
      const parts = [];
      if (code !== null) parts.push(scalar(code));
      if (bodyId !== null) parts.push(`body=${scalar(bodyId)}`);
      if (failure.message !== undefined) parts.push(scalar(failure.message));
      lines.push(`    - ${parts.join(' ')}`.trimEnd());
    } else {
      lines.push(`    - ${scalar(failure)}`);
    }
  }
}

function pushRollback(lines, rollback, indent = '  ') {
  if (!isRecord(rollback)) return;
  const parts = [
    `ok=${boolText(rollback.ok)}`,
    `restoredPlugin=${boolText(rollback.restoredPlugin)}`,
  ];
  if (Array.isArray(rollback.restoredArchives)) {
    parts.push(`restoredArchives=${rollback.restoredArchives.length}`);
  }
  if (rollback.restoredSymlink !== undefined) parts.push(`restoredSymlink=${boolText(rollback.restoredSymlink)}`);
  lines.push(`${indent}rollback: ${parts.join(' · ')}`);
  if (isRecord(rollback.restoredProbe)) {
    lines.push(`${indent}  restoredProbe buildInfo: ${formatBuildInfo(rollback.restoredProbe.buildInfo)}`);
  }
  if (rollback.pluginFailedPath) lines.push(`${indent}  pluginFailedPath: ${rollback.pluginFailedPath}`);
  if (Array.isArray(rollback.errors) && rollback.errors.length > 0) {
    lines.push(`${indent}  rollback.errors（${rollback.errors.length}）：`);
    for (const error of rollback.errors) lines.push(`${indent}    - ${scalar(error)}`);
  }
}

function pushReconcile(lines, reconcile, indent = '  ') {
  if (!isRecord(reconcile)) return;
  const parts = [];
  if (Array.isArray(reconcile.pending)) parts.push(`pending=${reconcile.pending.length}`);
  if (Array.isArray(reconcile.warnings)) parts.push(`warnings=${reconcile.warnings.length}`);
  if (reconcile.restartReason) parts.push(`restartReason=${scalar(reconcile.restartReason)}`);
  if (parts.length > 0) lines.push(`${indent}reconcile: ${parts.join(' · ')}`);
  for (const warning of Array.isArray(reconcile.warnings) ? reconcile.warnings : []) {
    lines.push(`${indent}  warning: ${scalar(warning)}`);
  }
  for (const pending of Array.isArray(reconcile.pending) ? reconcile.pending : []) {
    lines.push(`${indent}  pending: ${scalar(pending)}`);
  }
}

function activeBuildInfoOf(lastReload, running) {
  if (isRecord(lastReload)) {
    if (isRecord(lastReload.activeBuildInfo)) return lastReload.activeBuildInfo;
    if (isRecord(lastReload.runningBuildInfo)) return lastReload.runningBuildInfo;
    if (isRecord(lastReload.rollback?.restoredProbe?.buildInfo)) return lastReload.rollback.restoredProbe.buildInfo;
    if (lastReload.outcome === 'succeeded' && isRecord(lastReload.toBuildInfo)) return lastReload.toBuildInfo;
  }
  return isRecord(running?.buildInfo) ? running.buildInfo : null;
}

function pushLastReload(lines, lastReload, running) {
  if (!isRecord(lastReload)) {
    lines.push('  （无重载记录）');
    return;
  }
  lines.push(`  outcome: ${scalar(lastReload.outcome)} · opId: ${scalar(lastReload.opId)} · bundleId: ${scalar(lastReload.bundleId)}`);
  if (lastReload.status !== undefined) lines.push(`  status: ${scalar(lastReload.status)}`);
  lines.push(`  fromBuildInfo: ${formatBuildInfo(lastReload.fromBuildInfo)}`);
  lines.push(`  toBuildInfo: ${formatBuildInfo(lastReload.toBuildInfo)}`);
  lines.push(`  activeBuildInfo: ${formatBuildInfo(activeBuildInfoOf(lastReload, running))}`);
  if (lastReload.atMs !== undefined || lastReload.startedAtMs !== undefined || lastReload.completedAtMs !== undefined) {
    const at = lastReload.atMs ?? lastReload.startedAtMs;
    lines.push(`  time: at=${timeText(at)} · completed=${timeText(lastReload.completedAtMs)}`);
  }
  if (lastReload.reason !== undefined) lines.push(`  reason: ${scalar(lastReload.reason)}`);
  if (lastReload.failureStage !== undefined) lines.push(`  failureStage: ${scalar(lastReload.failureStage)}`);
  if (isRecord(lastReload.error)) {
    lines.push(`  error: ${scalar(lastReload.error.code ?? 'unknown')} ${scalar(lastReload.error.message ?? '')}`.trimEnd());
  } else if (lastReload.error !== undefined) {
    lines.push(`  error: ${scalar(lastReload.error)}`);
  }
  pushBackfillSummary(lines, lastReload);
  pushBlockers(lines, 'blockers', lastReload.blockers, '  ');
  pushRollback(lines, lastReload.rollback, '  ');
}

export function formatStatusLines(status) {
  const data = isRecord(status) ? status : {};
  const running = isRecord(data.running) ? data.running : { loaded: false };
  const installed = isRecord(data.installed) ? data.installed : {};
  const lines = [];

  lines.push('当前运行版本（已加载代码实证）：');
  if (running.loaded === true) {
    lines.push(`  loaded: true · buildInfo: ${formatBuildInfo(running.buildInfo)}`);
    lines.push(`  generationId: ${scalar(running.generationId)} · writeFrozen: ${boolText(running.writeFrozen)}`);
    if (running.writeFreezeReason) lines.push(`  writeFreezeReason: ${scalar(running.writeFreezeReason)}`);
  } else {
    lines.push('  loaded: false（未找到运行中探针，无已加载代码实证）');
  }
  const bodies = Array.isArray(running.bodies) ? running.bodies : [];
  lines.push('  身体：');
  if (bodies.length === 0) {
    lines.push('    （无）');
  } else {
    for (const body of bodies) {
      if (!isRecord(body)) continue;
      const id = body.bodyId ?? body.id ?? '?';
      const pending = body.pendingActions !== undefined
        ? body.pendingActions
        : (Array.isArray(body.pendingActionIds) ? body.pendingActionIds.length : undefined);
      const line = `    body ${id}: active=${boolText(body.active)} ready=${boolText(body.ready)} simulatedSeconds=${scalar(body.simulatedSeconds)} pendingActions=${scalar(pending)}`;
      lines.push(line);
      if (Array.isArray(body.pendingActionIds) && body.pendingActionIds.length > 0) {
        lines.push(`      pendingActionIds: ${body.pendingActionIds.map(scalar).join(', ')}`);
      }
      if (Array.isArray(body.activeBatchActionIds) && body.activeBatchActionIds.length > 0) {
        lines.push(`      activeBatchActionIds: ${body.activeBatchActionIds.map(scalar).join(', ')}`);
      }
      if (body.fatalFailure) lines.push(`      fatalFailure: ${scalar(body.fatalFailure)}`);
    }
  }
  pushBootFailures(lines, running.bootFailures);

  lines.push('磁盘安装版本（仅磁盘清单，非运行实证）：');
  const installedInfo = installed.buildInfo ?? installed.installedBuildInfo ?? null;
  const form = installed.form ?? installed.kind ?? installed.installForm ?? 'missing';
  lines.push(`  buildInfo: ${formatBuildInfo(installedInfo)} · form: ${scalar(form)}`);
  if (installed.path !== undefined) lines.push(`  path: ${scalar(installed.path)}`);
  if (installed.symlinkTarget) lines.push(`  symlinkTarget: ${scalar(installed.symlinkTarget)}`);
  if (installed.sharedInstall !== undefined) lines.push(`  sharedInstall: ${boolText(installed.sharedInstall)}`);
  if (installed.error) lines.push(`  磁盘清单错误: ${scalar(installed.error)}`);
  pushDlcLines(lines, installed.dlc);

  lines.push('最近一次重载结果：');
  pushLastReload(lines, data.lastReload, running);

  if (isRecord(data.activeTransaction)) {
    lines.push(`进行中事务: opId=${scalar(data.activeTransaction.opId)} · kind=${scalar(data.activeTransaction.kind)} · phase=${scalar(data.activeTransaction.phase)}`);
  }
  if (isRecord(data.updateGate) && data.updateGate.frozen === true) {
    lines.push(`写入 gate: frozen=true · opId=${scalar(data.updateGate.opId)} · reason=${scalar(data.updateGate.reason)}`);
  }

  lines.push('可用暂存构件：');
  const staged = Array.isArray(data.stagedBundles) ? data.stagedBundles : [];
  if (staged.length === 0) {
    lines.push('  （无）');
  } else {
    for (const bundle of staged) {
      if (!isRecord(bundle)) {
        lines.push(`  - ${scalar(bundle)}`);
        continue;
      }
      const manifest = isRecord(bundle.manifest) ? bundle.manifest : {};
      const info = {
        packageName: bundle.packageName ?? manifest.packageName,
        packageVersion: bundle.packageVersion ?? manifest.packageVersion,
        gitCommit: bundle.gitCommit ?? manifest.gitCommit,
      };
      const ok = bundle.ok !== false;
      const parts = [`${scalar(bundle.bundleId)}: ${ok ? '有效' : '无效'}`, formatBuildInfo(info)];
      if (typeof bundle.fileCount === 'number') parts.push(`files=${bundle.fileCount}`);
      lines.push(`  - ${parts.join(' · ')}`);
      if (!ok && bundle.error) lines.push(`    错误: ${scalar(bundle.error)}`);
    }
  }
  return lines;
}

function pushBodyPreflightLines(lines, body) {
  const id = body.bodyId ?? body.id ?? '?';
  const ok = body.ok === true
    ? '通过'
    : (body.ok === false
      ? '阻断'
      : (Array.isArray(body.blockers) && body.blockers.length === 0 ? '通过' : '未知'));
  const parts = [`body ${id}：${ok}`];
  if (body.checkpointVersion !== undefined && body.checkpointVersion !== null) {
    parts.push(`checkpoint=v${scalar(body.checkpointVersion)}`);
  }
  if (body.assemblyKind !== undefined) parts.push(`assembly=${scalar(body.assemblyKind)}`);
  lines.push(`  ${parts.join(' · ')}`);
  const frozenSaved = body.savedFrozenKeyCount;
  const frozenAfter = body.afterBackfillFrozenKeyCount;
  const coreParts = [];
  if (frozenSaved !== undefined || frozenAfter !== undefined) {
    coreParts.push(`冻结键 ${scalar(frozenSaved)} -> ${scalar(frozenAfter ?? frozenSaved)}`);
  }
  if (body.overrideCount !== undefined) coreParts.push(`保留个体覆盖(overrideCount)=${scalar(body.overrideCount)}`);
  if (coreParts.length > 0) lines.push(`    ${coreParts.join(' · ')}`);
  const extraParts = [];
  if (body.pendingActionsCount !== undefined) extraParts.push(`待处理动作=${scalar(body.pendingActionsCount)}`);
  if (Array.isArray(body.activeBatchActionIds) && body.activeBatchActionIds.length > 0) {
    extraParts.push(`在途批次动作=${body.activeBatchActionIds.length}`);
  }
  if (isRecord(body.trialBoot)) {
    const trial = body.trialBoot.ok === true
      ? (body.trialBoot.skipped === true ? '跳过' : '通过')
      : (body.trialBoot.ok === false ? '失败' : '未知');
    extraParts.push(`试载=${trial}`);
  }
  if (extraParts.length > 0) lines.push(`    ${extraParts.join(' · ')}`);
  if (Array.isArray(body.moduleIds) && body.moduleIds.length > 0) {
    lines.push(`    模块: ${body.moduleIds.map(scalar).join(', ')}`);
  }
  const keys = Array.isArray(body.backfillableMissingKeys) ? body.backfillableMissingKeys : [];
  if (keys.length > 0) {
    lines.push(`    缺键清单（${keys.length}）：`);
    for (const key of keys) {
      if (isRecord(key)) pushBackfillKey(lines, '      ', key);
      else lines.push(`      - ${scalar(key)}`);
    }
  }
  pushBlockers(lines, '阻断', body.blockers, '    ');
  pushBlockers(lines, '警告', body.warnings, '    ');
  if (isRecord(body.trialBoot) && body.trialBoot.ok === false) {
    if (body.trialBoot.error) lines.push(`    试载错误: ${scalar(body.trialBoot.error)}`);
    if (body.trialBoot.fatal) lines.push(`    试载 fatal: ${scalar(body.trialBoot.fatal)}`);
  }
}

export function formatPreflightLines(report, { bundleId } = {}) {
  const data = isRecord(report) ? report : {};
  const lines = [];
  const titleId = bundleId !== undefined ? scalar(bundleId) : scalar(data.bundleId);
  lines.push(`插件预检：bundleId=${titleId}`);
  lines.push(`目标构件版本：${formatBuildInfo(data.candidateBuildInfo)}`);
  const ok = data.ok === true;
  lines.push(`结论：${ok ? '通过（ok: true）' : '阻断（ok: false）'}`);
  if (ok) {
    lines.push(`  可进入更新（allowBackfill / 更新命令见用法）`);
  }
  pushBlockers(lines, '阻断项', data.blockers, '');
  pushBlockers(lines, '警告', data.warnings, '');
  const bodies = Array.isArray(data.bodies) ? data.bodies : [];
  lines.push(`逐体兼容性（${bodies.length} 具）：`);
  if (bodies.length === 0) {
    lines.push('  （无身体预检记录）');
  } else {
    for (const body of bodies) {
      if (isRecord(body)) pushBodyPreflightLines(lines, body);
      else lines.push(`  - ${scalar(body)}`);
    }
  }
  return lines;
}

function pushStageSummary(lines, name, stage) {
  if (!isRecord(stage)) return;
  const parts = [`ok=${boolText(stage.ok)}`];
  if (stage.candidateBuildInfo !== undefined) parts.push(`candidate=${formatBuildInfo(stage.candidateBuildInfo)}`);
  if (Array.isArray(stage.blockers)) parts.push(`blockers=${stage.blockers.length}`);
  if (Array.isArray(stage.bodies)) parts.push(`bodies=${stage.bodies.length}`);
  lines.push(`  ${name}: ${parts.join(' · ')}`);
}

function pushBodyComparisons(lines, comparisons) {
  if (!Array.isArray(comparisons) || comparisons.length === 0) return;
  lines.push(`  逐体比对（${comparisons.length} 具）：`);
  for (const entry of comparisons) {
    if (!isRecord(entry)) continue;
    const before = isRecord(entry.before) ? entry.before : {};
    const after = isRecord(entry.after) ? entry.after : null;
    const parts = [`body=${scalar(entry.bodyId)}`, `preserved=${boolText(entry.preserved)}`];
    if (after) {
      parts.push(`checkpoint ${scalar(before.checkpointVersion)} -> ${scalar(after.checkpointVersion)}`);
      parts.push(`assembly ${scalar(before.assemblyKind)} -> ${scalar(after.assemblyKind)}`);
    } else {
      parts.push('after=（缺失）');
    }
    lines.push(`    ${parts.join(' · ')}`);
    if (!after) continue;
    lines.push(`      simulatedSeconds ${scalar(before.simulatedSeconds)} -> ${scalar(after.simulatedSeconds)}`);
    const beforePending = Array.isArray(before.pendingActionIds) ? before.pendingActionIds : [];
    const afterPending = Array.isArray(after.pendingActionIds) ? after.pendingActionIds : [];
    lines.push(`      pendingActionIds ${beforePending.length} -> ${afterPending.length}`);
    const beforeModules = Array.isArray(before.moduleIds) ? before.moduleIds : [];
    const afterModules = Array.isArray(after.moduleIds) ? after.moduleIds : [];
    lines.push(`      modules [${beforeModules.map(scalar).join(',')}] -> [${afterModules.map(scalar).join(',')}]`);
  }
}

const OUTCOME_LABELS = {
  succeeded: '成功',
  rejected: '预检拒绝',
  'rolled-back': '失败已自动回退',
  failed: '失败',
  'aborted-by-crash': '中断后已恢复',
};

function outcomeText(outcome) {
  const key = typeof outcome === 'string' ? outcome : String(outcome);
  const label = OUTCOME_LABELS[key];
  return label ? `${key}（${label}）` : key;
}

function updateActiveBuildInfo(data) {
  if (isRecord(data.runningBuildInfo)) return data.runningBuildInfo;
  if (isRecord(data.activeBuildInfo)) return data.activeBuildInfo;
  if (data.outcome === 'rolled-back' && isRecord(data.rollback?.restoredProbe?.buildInfo)) {
    return data.rollback.restoredProbe.buildInfo;
  }
  if (data.outcome === 'succeeded' && isRecord(data.toBuildInfo)) return data.toBuildInfo;
  if (isRecord(data.fromBuildInfo)) return data.fromBuildInfo;
  return null;
}

export function formatUpdateLines(result, { bundleId, opId } = {}) {
  const data = isRecord(result) ? result : {};
  const lines = ['插件更新事务结果：'];
  lines.push(`  outcome: ${outcomeText(data.outcome)}`);
  lines.push(`  opId: ${scalar(data.opId ?? opId)} · bundleId: ${scalar(data.bundleId ?? bundleId)}`);
  if (data.kind !== undefined) lines.push(`  kind: ${scalar(data.kind)}`);
  if (data.status !== undefined) lines.push(`  status: ${scalar(data.status)}`);
  lines.push(`  fromBuildInfo: ${formatBuildInfo(data.fromBuildInfo)}`);
  lines.push(`  toBuildInfo: ${formatBuildInfo(data.toBuildInfo)}`);
  const runningInfo = updateActiveBuildInfo(data);
  if (runningInfo !== null) lines.push(`  activeBuildInfo: ${formatBuildInfo(runningInfo)}`);
  if (data.previousGenerationId !== undefined || data.generationId !== undefined) {
    lines.push(`  generationId: ${scalar(data.previousGenerationId)} -> ${scalar(data.generationId)}`);
  }
  if (data.reason !== undefined) lines.push(`  reason: ${scalar(data.reason)}`);
  if (data.failureStage !== undefined) lines.push(`  failureStage: ${scalar(data.failureStage)}`);
  if (isRecord(data.error)) {
    lines.push(`  error: ${scalar(data.error.code ?? 'unknown')} ${scalar(data.error.message ?? '')}`.trimEnd());
  } else if (data.error !== undefined) {
    lines.push(`  error: ${scalar(data.error)}`);
  }
  if (data.unfreezeError) lines.push(`  unfreezeError: ${scalar(data.unfreezeError)}`);
  pushBackfillSummary(lines, data);
  pushBlockers(lines, 'blockers', data.blockers, '  ');
  pushStageSummary(lines, 'preflight', data.preflight);
  pushStageSummary(lines, 'recheck', data.recheck);
  pushBodyComparisons(lines, data.bodyComparisons);
  if (isRecord(data.reconcile)) pushReconcile(lines, data.reconcile);
  pushRollback(lines, data.rollback, '  ');
  if (isRecord(data.backups) && data.backups.root) {
    lines.push(`  备份: root=${scalar(data.backups.root)}`);
  }
  if (Array.isArray(data.beforeBodies) && data.beforeBodies.length > 0) {
    lines.push(`  更新前身体数: ${data.beforeBodies.length} · 更新后身体数: ${Array.isArray(data.afterBodies) ? data.afterBodies.length : '未知'}`);
  }
  return lines;
}

export function formatImportBaselineLines(result, { opId } = {}) {
  const data = isRecord(result) ? result : {};
  const lines = ['插件基线导入结果：'];
  lines.push(`  outcome: ${outcomeText(data.outcome)} · kind: ${scalar(data.kind ?? 'import-baseline')}`);
  lines.push(`  opId: ${scalar(data.opId ?? opId)}`);
  lines.push(`  fromBuildInfo: ${formatBuildInfo(data.fromBuildInfo)}`);
  lines.push(`  toBuildInfo: ${formatBuildInfo(data.toBuildInfo)}`);
  if (data.installedForm !== undefined) lines.push(`  installedForm: ${scalar(data.installedForm)}`);
  if (data.reason !== undefined) lines.push(`  reason: ${scalar(data.reason)}`);
  if (data.failureStage !== undefined) lines.push(`  failureStage: ${scalar(data.failureStage)}`);
  if (isRecord(data.error)) {
    lines.push(`  error: ${scalar(data.error.code ?? 'unknown')} ${scalar(data.error.message ?? '')}`.trimEnd());
  } else if (data.error !== undefined) {
    lines.push(`  error: ${scalar(data.error)}`);
  }
  if (data.unfreezeError) lines.push(`  unfreezeError: ${scalar(data.unfreezeError)}`);
  pushBlockers(lines, 'blockers', data.blockers, '  ');
  pushStageSummary(lines, 'preflight', data.preflight);
  pushBackfillSummary(lines, data);
  pushBodyComparisons(lines, data.bodyComparisons);
  pushReconcile(lines, data.reconcile, '  ');
  pushRollback(lines, data.rollback, '  ');
  return lines;
}
