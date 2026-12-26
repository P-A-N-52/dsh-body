import {
  BODY_SYSTEMS,
  BUILTIN_ACTION_LABELS,
  BUILTIN_ENUM_LABELS,
  formatActionLabel,
  getRegionInfo,
  getSystemInfo,
  resolveOrganDisplay,
} from './catalog.js';
import {
  renderBodyRegionMap,
  resolveSensationRegionId,
} from './body-map.js';
import {
  buildConfigDryRunNotice,
  buildConfigPayloadFromDraft,
  buildConfigSaveNotice,
  createConfigDraft,
  filterParameterCatalogMatches,
  formatTimezoneOffset,
  resolveAssemblyScriptsFromDraft,
} from './config-form.js';
import {
  renderCompactMountingTree,
  renderCompactTransferList,
  renderDetailChart,
  renderMountingTopologySvg,
  renderSparklineSvg,
  renderTransferGraph,
} from './charts.js';
import {
  buildCausalEvents,
  buildHistoryTimeline,
  buildPartsCatalog,
  collectActiveDrivers,
  collectSensations,
  collectVitalCards,
  computeSeriesDelta,
  formatDeltaNumber,
  formatFieldValue,
  formatNumberValue,
  formatSimulatedClock,
  formatWallTime,
  getOriginMeta,
  summarizeSystems,
} from './format.js';
import { CORE_CSS } from './styles.js';

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const PRIMARY_VITAL_ORDER = ['vital-heart', 'vital-temp', 'vital-glucose', 'vital-spo2'];
const TABS = [
  { id: 'overview', label: '总览' },
  { id: 'mounting', label: '挂载与配置' },
  { id: 'parts', label: '部位' },
  { id: 'timeline', label: '时间轴' },
  { id: 'flows', label: '流向' },
];

export function ensureCoreStyles(doc, { styleId = 'dsh-body/core.css', pluginId = 'dsh-body', extraCss = '' } = {}) {
  if (!doc?.head) return null;
  const selector = `style[data-plugin-css=${JSON.stringify(styleId)}]`;
  let tag = doc.head.querySelector(selector);
  if (!tag) {
    tag = doc.createElement('style');
    tag.dataset.plugin = pluginId;
    tag.dataset.pluginCss = styleId;
    tag.textContent = extraCss ? `${CORE_CSS}\n${extraCss}` : CORE_CSS;
    doc.head.appendChild(tag);
  }
  return tag;
}

function el(doc, tag, className = '', text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

function makeBadge(doc, text, variant = '') {
  return el(doc, 'span', variant ? `vb-badge vb-badge-${variant}` : 'vb-badge', text);
}

function safeJsonStringify(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatActionStatusZh(status) {
  if (status === 'applied') return '已结算';
  if (status === 'queued') return '排队中';
  if (status === 'failed') return '失败';
  return status || '未知';
}

function renderDeltaPill(doc, deltaInfo, precision) {
  if (!deltaInfo) return null;
  const txt = formatDeltaNumber(deltaInfo.delta, precision);
  if (!txt) return null;
  const cls = deltaInfo.delta > 0 ? 'vb-delta-badge vb-delta-up' : 'vb-delta-badge vb-delta-down';
  const node = el(doc, 'span', cls, txt);
  node.title = deltaInfo.scope === 'window' ? `本窗口净变化 ${txt}` : `最近一轮变化 ${txt}`;
  return node;
}

function splitVitalsByPriority(vitals) {
  const byId = new Map(vitals.map((v) => [v.id, v]));
  const primary = [];
  const used = new Set();

  for (const id of PRIMARY_VITAL_ORDER) {
    const hit = byId.get(id);
    if (hit) {
      primary.push(hit);
      used.add(hit.id);
    }
  }

  // Fallback for heterogeneous / non-human bodies without standard clinical vitals
  if (primary.length === 0) {
    for (const v of vitals.slice(0, 4)) {
      primary.push(v);
      used.add(v.id);
    }
  }

  const secondary = vitals.filter((v) => !used.has(v.id));
  return { primary, secondary };
}

function formatCausalDeltaParts(d) {
  const label = `${d.partLabel} · ${d.fieldLabel}`;
  if (typeof d.delta === 'number' && Number.isFinite(d.delta)) {
    const u = d.unit ? ` ${d.unit}` : '';
    const diff = formatDeltaNumber(d.delta);
    return {
      label,
      value: `${formatNumberValue(d.prev)} → ${formatNumberValue(d.next)}${u}${diff ? ` (${diff})` : ''}`,
    };
  }
  return {
    label,
    value: `${formatFieldValue(d.prev)} → ${formatFieldValue(d.next)}`,
  };
}

/**
 * 宿主无关的虚拟身体监控与控制面核心 UI。
 * 仅依赖抽象 transport（View 协议）与 hostOptions（sessionId / colorScheme / visible 等），
 * 零 React / 零 DSH / 零第三方依赖，可同时挂载在 DSH Web/Desktop、Standalone 与 OpenClaw 旁观页。
 */
export function mountBodyMonitor(container, { transport, hostOptions = {} } = {}) {
  if (!container || typeof container.appendChild !== 'function') {
    throw new TypeError('mountBodyMonitor requires a DOM container element');
  }
  if (!transport || typeof transport.getOverview !== 'function') {
    throw new TypeError('mountBodyMonitor requires a transport implementing getOverview');
  }

  const doc = container.ownerDocument;
  ensureCoreStyles(doc);

  let options = {
    hostKind: 'standalone',
    sessionId: null,
    colorScheme: 'light',
    allowBodySwitch: true,
    hideSensitive: false,
    visible: true,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    ...hostOptions,
  };

  const uiState = {
    activeTab: 'overview',
    selectedBodyId: null,
    autoRefresh: true,
    loading: false,
    error: null,
    overview: null,
    lastFingerprint: null,
    searchQuery: '',
    systemFilter: 'all',
    selectedRegionId: null,
    mountSystemFilter: 'all',
    onlyChanged: false,
    hideSensitive: Boolean(options.hideSensitive),
    actionStatusFilter: 'all',
    flowsView: 'transfers', // 'transfers' | 'graph'
    graphSearch: '',
    graphSelectedPart: null,
    graphShowUndeclaredObserved: false,
    showAllSensations: false,
    showInternalSignals: false,
    expandedParts: new Set(),
    expandedMountBodies: new Set(),
    selectedPartId: null,
    selectedChartKey: null,
    // 统一总览趋势焦点：{ kind: 'vital', key } | { kind: 'sensation', id } | null（自动聚焦）
    overviewTrend: null,
    // Phase 1 Admin Control Plane UI state
    adminSubTab: 'view', // 'view' | 'config' | 'assembly' | 'manage'
    capabilitiesMeta: null,
    capabilitiesLoading: false,
    adminBusy: false,
    adminNotice: null, // { tone: 'ok'|'err'|'warn', lines: string[] }
    configDraft: null,
    configParamSearch: '',
    assemblyDraft: null,
    assemblyDryRun: null,
    createDraft: {
      bodyId: '',
      presetId: 'adult-default',
      weightKg: '65',
      heightCm: '168',
      sessionPattern: '',
      nsfwSexual: false,
      nsfwLactation: false,
    },
    routesDraft: null,
  };

  let destroyed = false;
  let pollTimer = null;
  let inFlightController = null;
  let requestSeq = 0;

  const root = el(doc, 'div', 'vb-root');
  const headerEl = el(doc, 'header', 'vb-header');
  const tabsEl = el(doc, 'nav', 'vb-tabs');
  const bodyEl = el(doc, 'main', 'vb-body');
  const footerEl = el(doc, 'footer', 'vb-footer');
  root.append(headerEl, tabsEl, bodyEl, footerEl);
  container.replaceChildren(root);

  function syncRootAttributes() {
    root.dataset.colorScheme = options.colorScheme === 'dark' ? 'dark' : 'light';
    root.classList.toggle('vb-host-dsh', options.hostKind === 'dsh');
  }
  syncRootAttributes();

  function clearPoll() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function schedulePoll() {
    clearPoll();
    if (destroyed || !uiState.autoRefresh || !options.visible) return;
    const delay = Number.isInteger(options.pollIntervalMs) && options.pollIntervalMs >= 1000
      ? options.pollIntervalMs
      : DEFAULT_POLL_INTERVAL_MS;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      refresh({ fromPoll: true });
    }, delay);
  }

  function isEditingForm() {
    return uiState.activeTab === 'mounting' && uiState.adminSubTab !== 'view';
  }

  function resetDraftsForBodyChange() {
    uiState.configDraft = null;
    uiState.assemblyDraft = null;
    uiState.assemblyDryRun = null;
    uiState.routesDraft = null;
    uiState.adminNotice = null;
    uiState.selectedPartId = null;
    uiState.selectedRegionId = null;
    uiState.selectedChartKey = null;
    uiState.overviewTrend = null;
    uiState.graphSelectedPart = null;
  }

  async function ensureCapabilitiesMeta() {
    if (uiState.capabilitiesMeta || uiState.capabilitiesLoading) return;
    if (typeof transport.getCapabilitiesMeta !== 'function') return;
    uiState.capabilitiesLoading = true;
    try {
      const meta = await transport.getCapabilitiesMeta({});
      if (!destroyed) {
        uiState.capabilitiesMeta = meta;
      }
    } catch (error) {
      if (!destroyed) {
        uiState.adminNotice = {
          tone: 'err',
          lines: [`拉取参数与模块目录失败：${error instanceof Error ? error.message : String(error)}`],
        };
      }
    } finally {
      uiState.capabilitiesLoading = false;
      if (!destroyed) renderBody();
    }
  }

  function initConfigDraft(overview) {
    uiState.configDraft = createConfigDraft(overview);
  }

  function initAssemblyDraft(overview) {
    const currentRefs = new Set();
    let hasExternal = false;
    for (const mod of overview?.schema?.modules ?? []) {
      if (typeof mod.scriptRef === 'string' && mod.scriptRef) {
        if (mod.scriptRef.startsWith('external:')) hasExternal = true;
        else currentRefs.add(mod.scriptRef);
      }
    }
    uiState.assemblyDraft = {
      bodyId: overview.bodyId,
      presetId: '',
      selectedRefs: currentRefs,
      hasExternal,
      purgeFrozenParts: false,
      startupScripts: ['startup/reset-parts.js'],
    };
    uiState.assemblyDryRun = null;
  }

  function initRoutesDraft(overview) {
    const topo = overview?.topology;
    const rows = [];
    for (const sess of topo?.sessions ?? []) {
      if (sess.kind === 'rule' || sess.mappedBodyId) {
        const target = sess.mappedBodyId || sess.boundBodyId;
        if (target) rows.push({ pattern: sess.id, bodyId: target });
      }
    }
    uiState.routesDraft = {
      defaultId: topo?.defaultBodyId ?? overview?.bodyId ?? '',
      rows,
    };
  }

  function jumpToPart(partId) {
    uiState.activeTab = 'parts';
    uiState.systemFilter = 'all';
    uiState.selectedRegionId = null;
    uiState.selectedPartId = partId;
    uiState.expandedParts.add(partId);
    uiState.searchQuery = partId;
    renderTabs();
    renderBody();
  }

  async function refresh({ forceBodyId, fromPoll = false, forceRender = false } = {}) {
    if (destroyed) return;
    const switchingBody = forceBodyId !== undefined && forceBodyId !== uiState.selectedBodyId;
    if (forceBodyId !== undefined) {
      uiState.selectedBodyId = forceBodyId;
    }
    if (switchingBody) {
      resetDraftsForBodyChange();
      uiState.lastFingerprint = null;
    }
    inFlightController?.abort();
    const controller = new AbortController();
    inFlightController = controller;
    const seq = ++requestSeq;
    uiState.loading = true;
    if (!fromPoll) renderHeader();

    let skipFullRender = false;
    try {
      const overview = await transport.getOverview({
        bodyId: uiState.selectedBodyId || undefined,
        sessionId: options.sessionId || undefined,
        historyLimit: 120,
        actionsLimit: 80,
        notificationsLimit: 80,
      }, { signal: controller.signal });
      if (destroyed || seq !== requestSeq) return;

      const sameFingerprint = Boolean(
        fromPoll
        && !forceRender
        && !uiState.error
        && uiState.overview
        && overview?.fingerprint
        && overview.fingerprint === uiState.lastFingerprint,
      );

      uiState.overview = overview;
      uiState.error = null;
      if (overview?.fingerprint) uiState.lastFingerprint = overview.fingerprint;
      if (!uiState.selectedBodyId && overview?.bodyId) {
        uiState.selectedBodyId = overview.bodyId;
      }

      if (sameFingerprint) {
        skipFullRender = true;
      }
    } catch (error) {
      if (destroyed || seq !== requestSeq) return;
      if (error?.name === 'AbortError') return;
      uiState.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (!destroyed && seq === requestSeq) {
        uiState.loading = false;
        if (skipFullRender) {
          renderFooter();
        } else if (fromPoll && isEditingForm() && !forceRender) {
          renderHeader();
          renderFooter();
        } else {
          renderAll();
        }
        schedulePoll();
      }
    }
  }

  function renderHeader() {
    headerEl.replaceChildren();
    const overview = uiState.overview;
    const health = overview?.health;
    const bodies = overview?.bodies?.bodies ?? [];

    const topRow = el(doc, 'div', 'vb-header-top');
    const selectorWrap = el(doc, 'div', 'vb-header-selector');

    if (options.allowBodySwitch !== false && bodies.length > 1) {
      const select = el(doc, 'select', 'vb-select');
      select.setAttribute('aria-label', '选择虚拟身体');
      for (const body of bodies) {
        const opt = doc.createElement('option');
        opt.value = body.id;
        const suffix = [];
        if (options.sessionId && body.boundSessionId === options.sessionId) suffix.push('本会话');
        else if (body.boundSessionId) suffix.push('已绑定');
        if (!body.online) suffix.push('离线');
        else if (!body.active) suffix.push('已暂停');
        else if (body.dormant) suffix.push('休眠');
        opt.textContent = suffix.length > 0 ? `${body.id} (${suffix.join('/')})` : body.id;
        if (body.id === (overview?.bodyId ?? uiState.selectedBodyId)) opt.selected = true;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => {
        uiState.systemFilter = 'all';
        uiState.selectedRegionId = null;
        uiState.mountSystemFilter = 'all';
        refresh({ forceBodyId: select.value, forceRender: true });
      });
      selectorWrap.appendChild(select);
    } else {
      const name = overview?.bodyId ?? uiState.selectedBodyId ?? '虚拟身体';
      selectorWrap.appendChild(el(doc, 'span', 'vb-body-label', name));
    }

    // 精简内联状态元数据（取代彩色胶囊堆叠）
    const metaRow = el(doc, 'div', 'vb-header-meta');
    if (health) {
      let statusLabel = '运行中';
      let dotTone = 'ok';
      if (!health.active) {
        statusLabel = '已暂停';
        dotTone = 'warn';
      } else if (health.status === 'fatal') {
        statusLabel = '致命停止';
        dotTone = 'danger';
      } else if (health.dormant) {
        statusLabel = '休眠中';
        dotTone = 'warn';
      } else if (health.status === 'degraded') {
        statusLabel = '重试降级';
        dotTone = 'warn';
      }
      const statusItem = el(doc, 'span', 'vb-status-dot-item');
      statusItem.append(el(doc, 'span', `vb-dot vb-dot-${dotTone}`), doc.createTextNode(statusLabel));
      metaRow.appendChild(statusItem);

      metaRow.appendChild(el(doc, 'span', 'vb-header-sep', '·'));
      const clock = el(doc, 'span', 'vb-clock-readout', `T+${formatSimulatedClock(health.simulatedSeconds)}`);
      clock.title = `仿真时间 simulatedSeconds = ${health.simulatedSeconds ?? '—'}`;
      metaRow.appendChild(clock);

      metaRow.appendChild(el(doc, 'span', 'vb-header-sep', '·'));
      const bindText = health.boundSessionId
        ? (options.sessionId && health.boundSessionId === options.sessionId
          ? '本会话已绑定'
          : `已绑定 ${health.boundSessionId.slice(0, 12)}`)
        : '未绑定会话';
      metaRow.appendChild(el(doc, 'span', '', bindText));

      if (overview?.editable) {
        metaRow.appendChild(el(doc, 'span', 'vb-header-sep', '·'));
        metaRow.appendChild(el(doc, 'span', '', '可编辑'));
      }

      if (health.nsfwSexual || health.nsfwLactation) {
        const flags = [];
        if (health.nsfwSexual) flags.push('亲密');
        if (health.nsfwLactation) flags.push('泌乳');
        metaRow.appendChild(el(doc, 'span', 'vb-header-sep', '·'));
        metaRow.appendChild(makeBadge(doc, `扩展 ${flags.join('/')}`, 'warn'));
      }
    } else if (uiState.error) {
      const errItem = el(doc, 'span', 'vb-status-dot-item');
      errItem.append(el(doc, 'span', 'vb-dot vb-dot-danger'), doc.createTextNode('连接失败'));
      metaRow.appendChild(errItem);
    } else {
      metaRow.appendChild(el(doc, 'span', '', '加载中…'));
    }

    const actionsGroup = el(doc, 'div', 'vb-actions-group');
    const autoBtn = el(
      doc,
      'button',
      uiState.autoRefresh ? 'vb-btn vb-btn-active' : 'vb-btn',
      uiState.autoRefresh ? '自动刷新' : '手动刷新',
    );
    autoBtn.type = 'button';
    autoBtn.title = '切换自动轮询';
    autoBtn.addEventListener('click', () => {
      uiState.autoRefresh = !uiState.autoRefresh;
      if (uiState.autoRefresh) schedulePoll();
      else clearPoll();
      renderHeader();
    });

    const refreshBtn = el(doc, 'button', 'vb-btn', uiState.loading ? '刷新中…' : '刷新');
    refreshBtn.type = 'button';
    refreshBtn.disabled = uiState.loading;
    refreshBtn.addEventListener('click', () => refresh({ forceRender: true }));

    actionsGroup.append(autoBtn, refreshBtn);
    topRow.append(selectorWrap, metaRow, actionsGroup);
    headerEl.appendChild(topRow);
  }

  function renderTabs() {
    tabsEl.replaceChildren();
    for (const tab of TABS) {
      const btn = el(
        doc,
        'button',
        uiState.activeTab === tab.id ? 'vb-tab vb-tab-active' : 'vb-tab',
        tab.label,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (uiState.activeTab === tab.id) return;
        uiState.activeTab = tab.id;
        renderTabs();
        renderBody();
      });
      tabsEl.appendChild(btn);
    }
  }

  function renderBanners() {
    const frag = doc.createDocumentFragment();
    if (uiState.error) {
      const b = el(doc, 'div', 'vb-banner vb-banner-danger');
      b.appendChild(el(doc, 'span', '', `拉取虚拟身体数据失败：${uiState.error}`));
      frag.appendChild(b);
    }
    const overview = uiState.overview;
    if (!overview) return frag;

    if (options.sessionId && overview.resolvedBy === 'fallback') {
      const b = el(doc, 'div', 'vb-banner vb-banner-warn');
      b.appendChild(el(
        doc,
        'span',
        '',
        `当前会话未映射或绑定专属身体，正在旁观「${overview.bodyId}」。`,
      ));
      frag.appendChild(b);
    }
    if (overview.health && !overview.health.active) {
      const b = el(doc, 'div', 'vb-banner vb-banner-warn');
      b.appendChild(el(
        doc,
        'span',
        '',
        '该身体处于暂停状态（active = false），按约束未加载器官脚本，仅展示存档快照。',
      ));
      frag.appendChild(b);
    }
    if (overview.health?.fatal) {
      const b = el(doc, 'div', 'vb-banner vb-banner-danger');
      b.appendChild(el(doc, 'span', '', `致命运行错误：${overview.health.fatal.message ?? 'unknown'}`));
      frag.appendChild(b);
    }
    return frag;
  }

  function resolveOverviewTrend(allVitals, allSensations, state, timeline) {
    const target = uiState.overviewTrend;
    if (target?.kind === 'sensation') {
      const item = allSensations.find((s) => s.id === target.id);
      if (item) {
        const series = timeline.extractSeries(item.partId, item.fieldName, {
          nestedPath: item.nestedPath,
          currentValue: item.intensityMm,
        });
        return {
          kind: 'sensation',
          id: item.id,
          label: item.label,
          unit: 'mm',
          axisRange: [0, 100],
          baselineValue: null,
          baselineLabel: '',
          precision: 1,
          series,
        };
      }
    }

    if (target?.kind === 'vital') {
      const v = allVitals.find((item) => `${item.partId}.${item.fieldName}` === target.key);
      if (v && v.chartable) {
        const curVal = state?.parts?.[v.partId]?.[v.fieldName];
        return {
          kind: 'vital',
          key: target.key,
          label: `${v.label} (${v.partId}.${v.fieldName})`,
          unit: v.unit,
          axisRange: null,
          baselineValue: v.baseline,
          baselineLabel: v.baselineLabel,
          precision: v.precision,
          series: timeline.extractSeries(v.partId, v.fieldName, { currentValue: curVal }),
        };
      }
    }

    // 默认自动聚焦：优先选发生过显著变化的核心体征，否则取首个可绘体征或活跃体感
    const chartableVitals = allVitals.filter((v) => v.chartable);
    const { primary } = splitVitalsByPriority(chartableVitals);
    const pick = primary.find((v) => v.deltaInfo && Math.abs(v.deltaInfo.delta) >= 1e-4)
      ?? chartableVitals.find((v) => v.deltaInfo && Math.abs(v.deltaInfo.delta) >= 1e-4)
      ?? primary[0]
      ?? chartableVitals[0]
      ?? null;

    if (pick) {
      const key = `${pick.partId}.${pick.fieldName}`;
      const curVal = state?.parts?.[pick.partId]?.[pick.fieldName];
      return {
        kind: 'vital',
        key,
        label: `${pick.label} (${pick.partId}.${pick.fieldName})`,
        unit: pick.unit,
        axisRange: null,
        baselineValue: pick.baseline,
        baselineLabel: pick.baselineLabel,
        precision: pick.precision,
        series: timeline.extractSeries(pick.partId, pick.fieldName, { currentValue: curVal }),
      };
    }

    const firstSens = allSensations[0];
    if (firstSens) {
      return {
        kind: 'sensation',
        id: firstSens.id,
        label: firstSens.label,
        unit: 'mm',
        axisRange: [0, 100],
        baselineValue: null,
        baselineLabel: '',
        precision: 1,
        series: timeline.extractSeries(firstSens.partId, firstSens.fieldName, {
          nestedPath: firstSens.nestedPath,
          currentValue: firstSens.intensityMm,
        }),
      };
    }
    return null;
  }

  function renderSensationItem(list, item, activeTrend) {
    const isSelected = activeTrend?.kind === 'sensation' && activeTrend.id === item.id;
    const card = el(doc, 'div', 'vb-sensation-item');
    if (isSelected) card.setAttribute('data-selected', 'true');

    const row = el(doc, 'div', 'vb-sensation-row');
    const nameEl = el(doc, 'span', 'vb-sensation-name', item.label);
    nameEl.title = `${item.key} · 点击在趋势图中查看变化曲线`;
    const valText = item.intensityMm !== null
      ? `${formatNumberValue(item.intensityMm, 1)} mm`
      : '—';
    const rightMeta = el(doc, 'span', 'vb-sensation-val', item.level ? `${valText} · ${item.level}` : valText);
    row.append(nameEl, rightMeta);

    const pct = item.intensityMm !== null ? Math.max(0, Math.min(100, item.intensityMm)) : 0;
    const track = el(doc, 'div', 'vb-bar-track');
    const isHighAlert = item.level === 'strong' || item.level === 'urgent' || (item.isPrimary && pct >= 75);
    const isMidAlert = item.level === 'moderate' || item.level === 'noticeable' || (item.isPrimary && pct >= 45);
    const fillClass = isHighAlert
      ? 'vb-bar-fill vb-bar-danger'
      : isMidAlert
        ? 'vb-bar-fill vb-bar-warn'
        : 'vb-bar-fill vb-bar-calm';
    const fill = el(doc, 'div', fillClass);
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    card.append(row, track);
    if (item.description) {
      card.appendChild(el(doc, 'div', 'vb-section-sub', item.description));
    }
    card.addEventListener('click', () => {
      uiState.overviewTrend = isSelected ? null : { kind: 'sensation', id: item.id };
      renderBody();
    });
    list.appendChild(card);
  }

  function renderOutdoorWeatherCard(climatePart, { showTitle = true } = {}) {
    const outdoor = climatePart?.outdoor;
    if (!outdoor || typeof outdoor !== 'object') return null;
    const stale = outdoor.stale === true;
    const card = el(doc, 'section', stale ? 'vb-outdoor-weather vb-outdoor-weather-stale' : 'vb-outdoor-weather');

    const head = el(doc, 'div', 'vb-weather-head');
    const titleRow = el(doc, 'div', 'vb-weather-title-row');
    if (showTitle) titleRow.appendChild(el(doc, 'strong', '', '室外天气快照'));
    const envRaw = climatePart?.exposure?.environment;
    const envLabel = BUILTIN_ENUM_LABELS[envRaw] ?? (typeof envRaw === 'string' ? envRaw : '室内');
    titleRow.appendChild(el(doc, 'span', 'vb-weather-badge', `暴露: ${envLabel}`));
    const srcLabel = BUILTIN_ENUM_LABELS[outdoor.source] ?? outdoor.source ?? '未知来源';
    titleRow.appendChild(el(doc, 'span', 'vb-weather-badge', `来源: ${srcLabel}`));
    titleRow.appendChild(el(
      doc,
      'span',
      stale ? 'vb-weather-badge vb-weather-badge-stale' : 'vb-weather-badge',
      stale ? '已过期 (stale)' : '快照有效',
    ));
    head.appendChild(titleRow);

    const loc = outdoor.location;
    if (loc && typeof loc === 'object') {
      const locBits = [];
      if (typeof loc.label === 'string' && loc.label.trim()) locBits.push(loc.label.trim());
      if (typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
        locBits.push(`${loc.latitude}, ${loc.longitude}`);
      }
      if (locBits.length > 0) {
        head.appendChild(el(doc, 'span', 'vb-weather-meta vb-mono', locBits.join(' · ')));
      }
    }
    card.appendChild(head);

    const grid = el(doc, 'div', 'vb-weather-grid');
    const addMetric = (label, valueText) => {
      const cell = el(doc, 'div', 'vb-weather-metric');
      cell.append(
        el(doc, 'span', 'vb-weather-metric-label', label),
        el(doc, 'span', 'vb-weather-metric-value', valueText),
      );
      grid.appendChild(cell);
    };
    if (typeof outdoor.temperature2mC === 'number' && Number.isFinite(outdoor.temperature2mC)) {
      addMetric('2 m 气温', `${outdoor.temperature2mC.toFixed(1)} °C`);
    }
    if (typeof outdoor.relativeHumidity2mPct === 'number' && Number.isFinite(outdoor.relativeHumidity2mPct)) {
      addMetric('2 m 相对湿度', `${Math.round(outdoor.relativeHumidity2mPct)} %`);
    }
    if (typeof outdoor.windSpeed10mMs === 'number' && Number.isFinite(outdoor.windSpeed10mMs)) {
      addMetric('10 m 风速', `${outdoor.windSpeed10mMs.toFixed(1)} m/s`);
    }
    if (typeof outdoor.precipitationMm === 'number' && Number.isFinite(outdoor.precipitationMm)) {
      addMetric('降水', `${outdoor.precipitationMm.toFixed(1)} mm`);
    }
    if (typeof outdoor.uvIndex === 'number' && Number.isFinite(outdoor.uvIndex)) {
      addMetric('紫外线指数', `${outdoor.uvIndex.toFixed(1)} UVI`);
    }
    if (typeof outdoor.shortwaveRadiationWm2 === 'number' && Number.isFinite(outdoor.shortwaveRadiationWm2)) {
      addMetric('短波辐射', `${Math.round(outdoor.shortwaveRadiationWm2)} W/m²`);
    }
    card.appendChild(grid);

    const metaBits = [];
    if (typeof outdoor.observationTimeIso === 'string' && outdoor.observationTimeIso) {
      metaBits.push(`观测时间 ${outdoor.observationTimeIso}`);
    }
    const indoorSpeed = climatePart?.indoor?.airSpeedMs;
    if (typeof indoorSpeed === 'number' && Number.isFinite(indoorSpeed)) {
      metaBits.push(`室内气流 ${indoorSpeed.toFixed(1)} m/s`);
    }
    if (metaBits.length > 0) {
      card.appendChild(el(doc, 'div', 'vb-weather-meta', metaBits.join(' · ')));
    }
    return card;
  }

  function renderOverviewTab(overview, timeline, partsCatalog, causal) {
    const frag = doc.createDocumentFragment();
    const schema = overview.schema;
    const state = overview.state;
    const health = overview.health;
    const config = overview.config;
    const topology = overview.topology;
    const activeBodyTopo = topology?.bodies?.find((b) => b.id === overview.bodyId) ?? null;
    const activeParts = partsCatalog.filter((p) => !p.frozen);
    const systems = summarizeSystems(activeParts);
    const allSensations = collectSensations(schema, state);
    const partToRegion = new Map(activeParts.map((p) => [p.id, p.regionId]));
    const selectedRegionInfo = uiState.selectedRegionId ? getRegionInfo(uiState.selectedRegionId) : null;
    const regionMatches = (item) => !uiState.selectedRegionId
      || resolveSensationRegionId(item, partToRegion) === uiState.selectedRegionId;
    const drivers = collectActiveDrivers(overview, allSensations, { hideSensitive: uiState.hideSensitive });
    const allVitals = collectVitalCards(activeParts, state, timeline);
    const activeTrend = resolveOverviewTrend(allVitals, allSensations, state, timeline);

    // 1. 首屏状态总览抬头（当前状态焦点 + 轻量化上下文入口 + 活跃驱动）
    const masthead = el(doc, 'section', 'vb-overview-masthead');
    const heroLeft = el(doc, 'div', 'vb-hero-state-block');
    const headlineRow = el(doc, 'div', 'vb-hero-headline-row');

    const sleepPart = state?.parts?.sleep;
    const primarySensations = allSensations.filter((s) => s.isPrimary);
    const internalSignals = allSensations.filter((s) => !s.isPrimary);
    const activePrimary = primarySensations.filter((s) => (s.intensityMm ?? 0) >= 0.5);

    let heroWord = overview.bodyId;
    let heroNote = `${systems.length} 个系统 · ${activeParts.length} 个部位运行中`;
    if (sleepPart && typeof sleepPart.sleeping === 'boolean') {
      heroWord = sleepPart.sleeping ? '睡眠中' : '清醒';
      if (sleepPart.sleeping) {
        heroNote = `已睡 ${Math.round(sleepPart.sleepDurationMin ?? 0)} 分钟`;
      } else {
        const sleepiness = state?.parts?.interoception?.sleepinessMm;
        const pressure = sleepPart.sleepPressureMm;
        const parts = [];
        if (typeof sleepiness === 'number') parts.push(`困倦 ${sleepiness.toFixed(0)} mm`);
        if (typeof pressure === 'number') parts.push(`睡眠驱动压 ${pressure.toFixed(1)} mm`);
        heroNote = parts.join(' · ') || '生理静息平稳';
      }
    }

    headlineRow.append(
      el(doc, 'h2', 'vb-hero-state-word', heroWord),
      el(doc, 'span', 'vb-hero-state-note', heroNote),
    );
    heroLeft.appendChild(headlineRow);

    if (activeBodyTopo || health) {
      const mountStrip = el(doc, 'button', 'vb-mount-strip');
      mountStrip.type = 'button';
      mountStrip.title = '打开「挂载与配置」查看完整拓扑与身体配置';
      const hostLabel = activeBodyTopo?.host?.label ?? health?.host?.label ?? topology?.host?.label ?? 'Host';
      const sessionText = health?.boundSessionId
        ? `会话 ${health.boundSessionId}`
        : (options.sessionId ? `旁观 ${options.sessionId}` : '未绑定会话');
      const profileTag = config?.profile
        ? `${config.profile.weightKg} kg / ${config.profile.heightCm} cm`
        : '';
      const asmLabel = (activeBodyTopo?.assemblyKind ?? health?.assemblyKind) === 'v3-checkpoint'
        ? 'v3 存档'
        : (activeBodyTopo?.manifestName ?? health?.manifestName ?? '清单');

      mountStrip.append(
        el(doc, 'strong', '', hostLabel),
        el(doc, 'span', 'vb-mount-arrow', '/'),
        el(doc, 'span', 'vb-mono', sessionText),
        el(doc, 'span', 'vb-mount-arrow', '/'),
        el(doc, 'strong', 'vb-mono', overview.bodyId),
        el(doc, 'span', '', `(${asmLabel})`),
        el(doc, 'span', 'vb-mount-arrow', '·'),
        el(doc, 'span', '', [profileTag, `${activeParts.length} 器官`].filter(Boolean).join(' · ')),
        el(doc, 'span', 'vb-mount-arrow', '↗'),
      );
      mountStrip.addEventListener('click', () => {
        uiState.activeTab = 'mounting';
        renderTabs();
        renderBody();
      });
      heroLeft.appendChild(mountStrip);
    }
    masthead.appendChild(heroLeft);

    const driverRail = el(doc, 'div', 'vb-driver-rail');
    if (drivers.length === 0) {
      const calm = el(doc, 'span', 'vb-driver-chip');
      calm.append(el(doc, 'span', 'vb-dot vb-dot-ok'), el(doc, 'strong', '', '静息平衡'));
      driverRail.appendChild(calm);
    } else {
      for (const d of drivers) {
        const toneCls = d.tone === 'danger'
          ? 'vb-driver-chip vb-driver-chip-danger'
          : d.tone === 'warn'
            ? 'vb-driver-chip vb-driver-chip-warn'
            : 'vb-driver-chip';
        const chip = el(doc, 'button', toneCls);
        chip.type = 'button';
        const dotCls = d.tone === 'danger'
          ? 'vb-dot vb-dot-danger'
          : d.tone === 'warn'
            ? 'vb-dot vb-dot-warn'
            : d.tone === 'ok'
              ? 'vb-dot vb-dot-ok'
              : 'vb-dot vb-dot-accent';
        chip.append(
          el(doc, 'span', dotCls),
          el(doc, 'strong', '', d.label),
          el(doc, 'span', '', d.detail),
        );
        chip.addEventListener('click', () => {
          if (d.tab === 'timeline') {
            uiState.activeTab = 'timeline';
            renderTabs();
            renderBody();
          } else if (d.partId) {
            jumpToPart(d.partId);
          }
        });
        driverRail.appendChild(chip);
      }
    }
    masthead.appendChild(driverRail);
    frag.appendChild(masthead);

    // 2. 首屏核心重点：分层生命体征统一台账（Primary 4 大字号核心体征 + Secondary 紧凑次级行）
    if (allVitals.length > 0) {
      const { primary, secondary } = splitVitalsByPriority(allVitals);
      const ledger = el(doc, 'section', 'vb-vitals-ledger');
      const ledgerHead = el(doc, 'div', 'vb-ledger-head');
      ledgerHead.append(
        el(doc, 'h3', 'vb-eyebrow', '关键生命体征与当前储备'),
        el(doc, 'span', 'vb-section-sub', '点击指标切换趋势图 · 工程静息参考（非临床诊断）'),
      );
      ledger.appendChild(ledgerHead);

      const renderVitalCell = (v, isPrimary) => {
        const key = `${v.partId}.${v.fieldName}`;
        const isSelected = activeTrend?.kind === 'vital' && activeTrend.key === key;
        const classes = ['vb-vital-card', isPrimary ? 'vb-vital-primary' : 'vb-vital-secondary'];
        if (v.chartable) classes.push('vb-field-clickable');
        if (isSelected) classes.push('vb-field-selected');
        const card = el(doc, 'div', classes.join(' '));

        const headRow = el(doc, 'div', 'vb-vital-head-row');
        headRow.appendChild(el(doc, 'span', 'vb-vital-label', v.label));
        const deltaPill = renderDeltaPill(doc, v.deltaInfo, v.precision);
        if (deltaPill) headRow.appendChild(deltaPill);
        card.appendChild(headRow);

        const valRow = el(doc, 'div', 'vb-vital-value-row');
        valRow.appendChild(el(doc, 'span', 'vb-vital-value', v.primary));
        if (v.unit) valRow.appendChild(el(doc, 'span', 'vb-vital-unit', v.unit));
        card.appendChild(valRow);

        const subText = v.sub || v.baselineLabel;
        if (subText) card.appendChild(el(doc, 'span', 'vb-vital-sub', subText));

        if (v.chartable) {
          if (isPrimary) {
            const curVal = state?.parts?.[v.partId]?.[v.fieldName];
            const series = timeline.extractSeries(v.partId, v.fieldName, { currentValue: curVal });
            const sparkWrap = el(doc, 'div', 'vb-vital-spark');
            sparkWrap.appendChild(renderSparklineSvg(doc, series.points, { height: 28 }));
            card.appendChild(sparkWrap);
          }
          card.addEventListener('click', () => {
            uiState.overviewTrend = { kind: 'vital', key };
            renderBody();
          });
        }
        return card;
      };

      const primaryGrid = el(doc, 'div', 'vb-vital-primary-grid');
      if (primaryGrid.style?.setProperty) {
        primaryGrid.style.setProperty('--vb-cols', String(Math.max(1, Math.min(4, primary.length))));
      }
      for (const v of primary) {
        primaryGrid.appendChild(renderVitalCell(v, true));
      }
      ledger.appendChild(primaryGrid);

      if (secondary.length > 0) {
        const secGrid = el(doc, 'div', 'vb-vital-secondary-grid');
        if (secGrid.style?.setProperty) {
          secGrid.style.setProperty('--vb-cols', String(Math.max(1, Math.min(4, secondary.length))));
        }
        for (const v of secondary) {
          secGrid.appendChild(renderVitalCell(v, false));
        }
        ledger.appendChild(secGrid);
      }

      frag.appendChild(ledger);
    }

    const outdoorWeatherCard = renderOutdoorWeatherCard(state?.parts?.climate, { showTitle: true });
    if (outdoorWeatherCard) {
      frag.appendChild(outdoorWeatherCard);
    }

    // 3. 中段非对称工作区：左侧「趋势聚焦 + 主观体感」，右侧「近期动作与因果变动」
    const workspace = el(doc, 'div', 'vb-overview-workspace');
    const mainCol = el(doc, 'div', 'vb-overview-main-col');
    const sideCol = el(doc, 'div', 'vb-overview-side-col');

    // 3A. 统一趋势聚焦区（直接承接上方体征与下方主观体感的曲线展示）
    if (activeTrend) {
      const trendPanel = el(doc, 'section', 'vb-surface-panel');
      const trendHead = el(doc, 'div', 'vb-section-head');
      trendHead.appendChild(el(doc, 'h3', 'vb-eyebrow', '趋势聚焦'));

      const switcher = el(doc, 'div', 'vb-trend-switcher');
      const quickVitals = splitVitalsByPriority(allVitals.filter((v) => v.chartable)).primary.slice(0, 4);
      for (const v of quickVitals) {
        const key = `${v.partId}.${v.fieldName}`;
        const active = activeTrend.kind === 'vital' && activeTrend.key === key;
        const tBtn = el(doc, 'button', active ? 'vb-trend-tab vb-trend-tab-active' : 'vb-trend-tab', v.label);
        tBtn.type = 'button';
        tBtn.addEventListener('click', () => {
          uiState.overviewTrend = { kind: 'vital', key };
          renderBody();
        });
        switcher.appendChild(tBtn);
      }
      const topActiveSens = activePrimary[0];
      if (topActiveSens) {
        const active = activeTrend.kind === 'sensation' && activeTrend.id === topActiveSens.id;
        const sBtn = el(doc, 'button', active ? 'vb-trend-tab vb-trend-tab-active' : 'vb-trend-tab', topActiveSens.label);
        sBtn.type = 'button';
        sBtn.addEventListener('click', () => {
          uiState.overviewTrend = { kind: 'sensation', id: topActiveSens.id };
          renderBody();
        });
        switcher.appendChild(sBtn);
      }
      trendHead.appendChild(switcher);
      trendPanel.appendChild(trendHead);

      trendPanel.appendChild(renderDetailChart(doc, {
        ...activeTrend.series,
        actions: overview.actions,
        unit: activeTrend.unit,
        label: activeTrend.label,
        axisRange: activeTrend.axisRange,
        baselineValue: activeTrend.baselineValue,
        baselineLabel: activeTrend.baselineLabel,
        precision: activeTrend.precision,
      }));
      mainCol.appendChild(trendPanel);
    }

    // 3B. 主观体感：开放式细线列表（点击即联动上方趋势图）
    const sensPanel = el(doc, 'section', 'vb-surface-panel');
    const visiblePrimary = uiState.selectedRegionId ? primarySensations.filter(regionMatches) : primarySensations;
    const visibleActivePrimary = uiState.selectedRegionId ? activePrimary.filter(regionMatches) : activePrimary;
    const visibleInternal = uiState.selectedRegionId ? internalSignals.filter(regionMatches) : internalSignals;
    const sensHead = el(doc, 'div', 'vb-section-head');
    sensHead.append(
      el(
        doc,
        'h3',
        'vb-eyebrow',
        selectedRegionInfo
          ? `主观体感 · ${selectedRegionInfo.shortLabel} (${visibleActivePrimary.length} / ${visiblePrimary.length})`
          : `主观体感 · 活跃 ${activePrimary.length} / ${primarySensations.length}`,
      ),
      el(doc, 'span', 'vb-section-sub', '0–100 mm · 点击查看趋势'),
    );
    if (selectedRegionInfo) {
      const regionPartsBtn = el(doc, 'button', 'vb-btn vb-btn-ghost', `查看${selectedRegionInfo.shortLabel}部位 →`);
      regionPartsBtn.type = 'button';
      regionPartsBtn.addEventListener('click', () => {
        uiState.activeTab = 'parts';
        uiState.systemFilter = 'all';
        uiState.searchQuery = '';
        uiState.selectedPartId = null;
        renderTabs();
        renderBody();
      });
      sensHead.appendChild(regionPartsBtn);
    }
    sensPanel.appendChild(sensHead);

    if (visiblePrimary.length === 0) {
      sensPanel.appendChild(el(
        doc,
        'div',
        'vb-empty',
        selectedRegionInfo ? `「${selectedRegionInfo.label}」分区暂无主观体感读数。` : '当前脚本组合暂无主观体感读数。',
      ));
    } else {
      const toDisplay = uiState.showAllSensations
        ? visiblePrimary
        : (visibleActivePrimary.length > 0 ? visibleActivePrimary.slice(0, 6) : visiblePrimary.slice(0, 5));
      const list = el(doc, 'div', 'vb-sensation-list');
      for (const item of toDisplay) {
        renderSensationItem(list, item, activeTrend);
      }
      sensPanel.appendChild(list);

      const controls = el(doc, 'div', 'vb-filter-bar');
      if (visiblePrimary.length > toDisplay.length || uiState.showAllSensations) {
        const moreBtn = el(
          doc,
          'button',
          'vb-btn vb-btn-ghost',
          uiState.showAllSensations ? '收起至活跃项' : `查看全部 ${visiblePrimary.length} 项体感`,
        );
        moreBtn.type = 'button';
        moreBtn.addEventListener('click', () => {
          uiState.showAllSensations = !uiState.showAllSensations;
          renderBody();
        });
        controls.appendChild(moreBtn);
      }
      if (visibleInternal.length > 0) {
        const intBtn = el(
          doc,
          'button',
          uiState.showInternalSignals ? 'vb-btn vb-btn-active' : 'vb-btn vb-btn-ghost',
          uiState.showInternalSignals ? '隐藏底层信号' : `底层调节信号 (${visibleInternal.length})`,
        );
        intBtn.type = 'button';
        intBtn.addEventListener('click', () => {
          uiState.showInternalSignals = !uiState.showInternalSignals;
          renderBody();
        });
        controls.appendChild(intBtn);
      }
      if (controls.children.length > 0) sensPanel.appendChild(controls);

      if (uiState.showInternalSignals && visibleInternal.length > 0) {
        const intList = el(doc, 'div', 'vb-sensation-list');
        for (const item of visibleInternal) {
          renderSensationItem(intList, item, activeTrend);
        }
        sensPanel.appendChild(intList);
      }
    }
    mainCol.appendChild(sensPanel);

    // 3C-0. 右侧顶部：中性躯体空间分区热区图（纯非人/异构脚本自动退化为异构性状矩阵）
    const bodyMapPanel = el(doc, 'section', 'vb-surface-panel');
    const bodyMapResult = renderBodyRegionMap(doc, {
      partsCatalog: activeParts,
      sensations: allSensations,
      selectedRegionId: uiState.selectedRegionId,
      onSelectRegion(nextRegionId) {
        uiState.selectedRegionId = nextRegionId;
        uiState.showAllSensations = false;
        renderBody();
      },
    });
    bodyMapPanel.appendChild(bodyMapResult.element);
    sideCol.appendChild(bodyMapPanel);

    // 3C. 右侧：近期动作与因果变动（干净竖线时间轴 + 左右对齐变化读数）
    const causalPanel = el(doc, 'section', 'vb-surface-panel');
    const causalHead = el(doc, 'div', 'vb-section-head');
    causalHead.appendChild(el(doc, 'h3', 'vb-eyebrow', `近期动作与因果变动 (${overview.actions?.length ?? 0})`));
    const allTimeBtn = el(doc, 'button', 'vb-btn vb-btn-ghost', '完整时间轴 →');
    allTimeBtn.type = 'button';
    allTimeBtn.addEventListener('click', () => {
      uiState.activeTab = 'timeline';
      renderTabs();
      renderBody();
    });
    causalHead.appendChild(allTimeBtn);
    causalPanel.appendChild(causalHead);

    if (causal.recentCausal.length === 0) {
      causalPanel.appendChild(el(doc, 'div', 'vb-empty', '近期暂无已入队或已结算动作。'));
    } else {
      const rail = el(doc, 'div', 'vb-causal-rail');
      for (const row of causal.recentCausal) {
        const item = el(doc, 'div', 'vb-causal-item');
        const nodeCls = row.action.status === 'failed'
          ? 'vb-causal-node vb-causal-node-danger'
          : row.action.status === 'queued'
            ? 'vb-causal-node vb-causal-node-warn'
            : 'vb-causal-node';
        item.appendChild(el(doc, 'span', nodeCls));

        const head = el(doc, 'div', 'vb-causal-head');
        const titleWrap = el(doc, 'div', 'vb-title-group');
        const zhAct = BUILTIN_ACTION_LABELS[row.action.type];
        titleWrap.appendChild(el(doc, 'span', 'vb-causal-title', zhAct || row.action.type));
        if (zhAct) {
          titleWrap.appendChild(el(doc, 'span', 'vb-mono vb-section-sub', row.action.type));
        }
        if (row.action.status !== 'applied') {
          titleWrap.appendChild(makeBadge(
            doc,
            formatActionStatusZh(row.action.status),
            row.action.status === 'failed' ? 'danger' : 'warn',
          ));
        }
        const simSec = row.action.appliedAtSimulatedSeconds ?? row.action.effectiveAt;
        head.append(titleWrap, el(doc, 'span', 'vb-mono vb-section-sub', formatSimulatedClock(simSec)));
        item.appendChild(head);

        if (row.deltas.length > 0) {
          const dList = el(doc, 'div', 'vb-causal-deltas');
          for (const d of row.deltas) {
            const parts = formatCausalDeltaParts(d);
            const btn = el(doc, 'button', 'vb-delta-link');
            btn.type = 'button';
            btn.title = `点击查看「${d.partLabel}」详细字段`;
            btn.append(
              el(doc, 'span', 'vb-delta-link-label', parts.label),
              el(doc, 'span', 'vb-delta-link-val', parts.value),
            );
            btn.addEventListener('click', () => jumpToPart(d.partId));
            dList.appendChild(btn);
          }
          item.appendChild(dList);
        } else {
          item.appendChild(el(
            doc,
            'div',
            'vb-section-sub',
            row.action.status === 'queued' ? '等待下一轮心跳结算' : '同轮未检测到显著数值变化',
          ));
        }
        rail.appendChild(item);
      }
      causalPanel.appendChild(rail);
    }
    sideCol.appendChild(causalPanel);

    workspace.append(mainCol, sideCol);
    frag.appendChild(workspace);

    // 4. 底部：生理系统索引（细线目录格，点击直达独立「部位」页）
    if (systems.length > 0) {
      const sysBlock = el(doc, 'section', 'vb-editorial-block');
      const sysHead = el(doc, 'div', 'vb-section-head');
      sysHead.append(
        el(doc, 'h3', 'vb-eyebrow', `生理系统索引 · ${systems.length} 系统 / ${activeParts.length} 器官`),
        el(doc, 'span', 'vb-section-sub', '点击进入对应系统的「部位」详情'),
      );
      sysBlock.appendChild(sysHead);

      const sysGrid = el(doc, 'div', 'vb-system-grid');
      if (sysGrid.style?.setProperty) {
        sysGrid.style.setProperty('--vb-cols', String(Math.max(1, Math.min(4, systems.length))));
        sysGrid.style.setProperty('--vb-cols-md', String(Math.max(1, Math.min(2, systems.length))));
      }
      for (const sys of systems) {
        const card = el(doc, 'button', 'vb-system-card');
        card.type = 'button';

        const head = el(doc, 'div', 'vb-system-head');
        const titleWrap = el(doc, 'span', 'vb-system-title-wrap');
        const dot = el(doc, 'span', 'vb-origin-dot');
        dot.style.background = sys.color;
        titleWrap.append(dot, el(doc, 'span', 'vb-system-title', sys.label));
        head.append(titleWrap, el(doc, 'span', 'vb-system-count', `${sys.parts.length} 器官`));
        card.appendChild(head);
        card.appendChild(el(doc, 'div', 'vb-system-preview', sys.previews.join(' · ') || sys.summary));
        card.addEventListener('click', () => {
          uiState.activeTab = 'parts';
          uiState.systemFilter = sys.systemId;
          uiState.selectedRegionId = null;
          uiState.searchQuery = '';
          renderTabs();
          renderBody();
        });
        sysGrid.appendChild(card);
      }
      sysBlock.appendChild(sysGrid);
      frag.appendChild(sysBlock);
    }

    return frag;
  }

  function renderNoticeBox(notice) {
    if (!notice || !Array.isArray(notice.lines) || notice.lines.length === 0) return null;
    const cls = notice.tone === 'ok'
      ? 'vb-validation-box vb-validation-ok'
      : notice.tone === 'warn'
        ? 'vb-validation-box vb-validation-warn'
        : 'vb-validation-box vb-validation-err';
    const box = el(doc, 'div', cls);
    for (const line of notice.lines) {
      box.appendChild(el(doc, 'div', '', line));
    }
    return box;
  }

  function renderReadOnlyConfigSummary(config) {
    const frag = doc.createDocumentFragment();
    if (!config) {
      frag.appendChild(el(doc, 'div', 'vb-empty', '当前 Gateway 未返回配置摘要。'));
      return frag;
    }

    const grid = el(doc, 'div', 'vb-config-grid');
    const p = config.profile ?? {};
    const items = [
      { k: '装配来源', v: config.sourceKind === 'v3-checkpoint' ? 'v3 单存档' : (config.manifestName || '清单模式') },
      { k: '体重 / 身高', v: `${p.weightKg ?? 75} kg / ${p.heightCm ?? 170} cm${p.isDefault ? ' (默认)' : ''}` },
      { k: '体脂率', v: p.bodyFatPercent !== null && p.bodyFatPercent !== undefined ? `${p.bodyFatPercent}%` : '未配置 (—)' },
      { k: '生物钟时区', v: formatTimezoneOffset(p.timezoneOffsetMin) },
      { k: '亲密 / 泌乳开关', v: `${config.nsfwSexual ? '亲密开' : '亲密关'} · ${config.nsfwLactation ? '泌乳开' : '泌乳关'}` },
      { k: '静息泌乳预设', v: p.lactating ? '开启' : '关闭' },
      { k: '离线补算上限', v: config.catchUpMinutes !== null ? `${config.catchUpMinutes} 分钟` : '—' },
      { k: '个体参数覆盖数', v: `${config.parameterOverrideCount ?? 0} 项` },
    ];
    for (const item of items) {
      const box = el(doc, 'div', 'vb-config-item');
      box.append(el(doc, 'span', 'vb-config-k', item.k), el(doc, 'span', 'vb-config-v', item.v));
      grid.appendChild(box);
    }
    frag.appendChild(grid);

    const thermalKeys = Object.keys(config.thermalDefaults ?? {});
    if (thermalKeys.length > 0) {
      const thRow = el(doc, 'div', 'vb-section-sub vb-mono');
      thRow.textContent = `体温参考覆盖: ${thermalKeys.map((k) => `${k}=${config.thermalDefaults[k]}°C`).join(', ')}`;
      frag.appendChild(thRow);
    }

    const paramEntries = Object.entries(config.parameters ?? {});
    if (paramEntries.length > 0) {
      const wrap = el(doc, 'div', 'vb-table-wrap');
      const table = el(doc, 'table', 'vb-table');
      const thead = el(doc, 'thead');
      const hr = el(doc, 'tr');
      hr.append(el(doc, 'th', '', '覆盖参数 ID'), el(doc, 'th', '', '生效覆写值'));
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el(doc, 'tbody');
      for (const [paramId, val] of paramEntries) {
        const tr = el(doc, 'tr');
        tr.append(el(doc, 'td', 'vb-mono', paramId), el(doc, 'td', 'vb-mono', val === null ? 'null' : String(val)));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      frag.appendChild(wrap);
    } else {
      frag.appendChild(el(doc, 'div', 'vb-section-sub', '稀疏参数覆盖：无（全部参数均沿用对应器官参数文件的证据默认值）。'));
    }
    return frag;
  }

  function renderConfigEditForm(overview) {
    if (!uiState.configDraft || uiState.configDraft.bodyId !== overview.bodyId) {
      initConfigDraft(overview);
    }
    const draft = uiState.configDraft;
    const meta = uiState.capabilitiesMeta;
    const form = el(doc, 'div', 'vb-form-section');

    const grid = el(doc, 'div', 'vb-form-grid');
    function makeNumField(label, key, hint, placeholder = '') {
      const f = el(doc, 'div', 'vb-form-field');
      f.appendChild(el(doc, 'label', 'vb-form-label', label));
      const input = el(doc, 'input', 'vb-input');
      input.type = 'number';
      input.value = draft[key];
      input.placeholder = placeholder;
      input.addEventListener('input', () => {
        draft[key] = input.value;
      });
      f.appendChild(input);
      if (hint) f.appendChild(el(doc, 'span', 'vb-form-hint', hint));
      return f;
    }

    grid.append(
      makeNumField('体重 (kg)', 'weightKg', '建议范围 20–300 kg'),
      makeNumField('身高 (cm)', 'heightCm', '建议范围 80–250 cm'),
      makeNumField('体脂率 (%)', 'bodyFatPercent', '0–100，留空表示未配置（null）', '留空 = null'),
      makeNumField('生物钟时区偏移 (分钟)', 'timezoneOffsetMin', '-720 到 840（如东八区 480），留空跟随宿主', '留空 = 宿主时区'),
    );
    form.appendChild(grid);

    const toggleBar = el(doc, 'div', 'vb-filter-bar');
    function makeCheck(label, key, disabled = false) {
      const lbl = el(doc, 'label', 'vb-form-check');
      const cb = el(doc, 'input');
      cb.type = 'checkbox';
      cb.checked = Boolean(draft[key]);
      cb.disabled = disabled;
      cb.addEventListener('change', () => {
        draft[key] = cb.checked;
      });
      lbl.append(cb, doc.createTextNode(label));
      return lbl;
    }
    toggleBar.append(
      makeCheck('启用身体仿真 (active)', 'active'),
      makeCheck('静息泌乳预设 (profile.lactating)', 'lactating'),
      makeCheck('亲密扩展 (nsfwSexual)', 'nsfwSexual', meta ? !meta.nsfwPackPresent : false),
      makeCheck('泌乳扩展 (nsfwLactation)', 'nsfwLactation'),
    );
    form.appendChild(toggleBar);

    const paramHead = el(doc, 'div', 'vb-section-head');
    paramHead.append(
      el(doc, 'strong', 'vb-section-title', `高级参数稀疏覆盖 (${draft.parameters.length} 项)`),
      el(doc, 'span', 'vb-section-sub', '仅写入当前身体存档，不改动器官证据默认参数文件'),
    );
    form.appendChild(paramHead);

    if (draft.parameters.length > 0) {
      const pList = el(doc, 'div', 'vb-list');
      draft.parameters.forEach((row, idx) => {
        const item = el(doc, 'div', 'vb-param-row');
        const catalogHit = meta?.parametersCatalog?.find((c) => c.id === row.id);
        item.appendChild(el(doc, 'span', 'vb-mono', row.id));
        const valInput = el(doc, 'input', 'vb-input');
        valInput.type = 'number';
        valInput.value = row.value;
        valInput.placeholder = catalogHit ? `默认 ${catalogHit.defaultValue}` : '数值';
        valInput.addEventListener('input', () => {
          row.value = valInput.value;
        });
        item.appendChild(valInput);
        if (catalogHit) {
          const hintText = [
            catalogHit.unit || null,
            catalogHit.range ? `[${catalogHit.range[0]}..${catalogHit.range[1]}]` : null,
            catalogHit.status,
          ].filter(Boolean).join(' · ');
          item.appendChild(el(doc, 'span', 'vb-section-sub vb-mono', hintText));
        }
        const rmBtn = el(doc, 'button', 'vb-btn vb-btn-danger', '恢复默认');
        rmBtn.type = 'button';
        rmBtn.addEventListener('click', () => {
          draft.parameters.splice(idx, 1);
          renderBody();
        });
        item.appendChild(rmBtn);
        pList.appendChild(item);
      });
      form.appendChild(pList);
    }

    if (meta && Array.isArray(meta.parametersCatalog) && meta.parametersCatalog.length > 0) {
      const searchRow = el(doc, 'div', 'vb-filter-bar');
      const pSearch = el(doc, 'input', 'vb-input');
      pSearch.type = 'search';
      pSearch.placeholder = `检索 ${meta.parametersCatalog.length} 项器官参数并添加覆盖（如 stomach / heart / sweat）…`;
      pSearch.value = uiState.configParamSearch;
      const resultsHost = el(doc, 'div', 'vb-list');

      function renderParamResults() {
        resultsHost.replaceChildren();
        const matches = filterParameterCatalogMatches(
          meta.parametersCatalog,
          uiState.configParamSearch,
          draft.parameters,
        );
        for (const c of matches) {
          const row = el(doc, 'div', 'vb-param-row');
          row.append(
            el(doc, 'span', 'vb-mono', c.id),
            makeBadge(doc, `${c.defaultValue ?? 'null'} ${c.unit || ''}`.trim()),
            makeBadge(doc, c.status, c.status === 'literature' ? 'ok' : ''),
          );
          const addBtn = el(doc, 'button', 'vb-btn', '+ 覆盖');
          addBtn.type = 'button';
          addBtn.addEventListener('click', () => {
            draft.parameters.push({ id: c.id, value: c.defaultValue !== null ? String(c.defaultValue) : '' });
            renderBody();
          });
          row.appendChild(addBtn);
          resultsHost.appendChild(row);
        }
      }
      pSearch.addEventListener('input', () => {
        uiState.configParamSearch = pSearch.value;
        renderParamResults();
      });
      searchRow.appendChild(pSearch);
      form.append(searchRow, resultsHost);
      renderParamResults();
    }

    const actions = el(doc, 'div', 'vb-form-actions');
    const dryBtn = el(doc, 'button', 'vb-btn', uiState.adminBusy ? '校验中…' : 'Dry-run 校验');
    dryBtn.type = 'button';
    dryBtn.disabled = uiState.adminBusy;
    dryBtn.addEventListener('click', async () => {
      if (typeof transport.validateBodyChange !== 'function') return;
      uiState.adminBusy = true;
      renderBody();
      try {
        const res = await transport.validateBodyChange({
          kind: 'config',
          ...buildConfigPayloadFromDraft(draft),
        });
        uiState.adminNotice = buildConfigDryRunNotice(res);
      } catch (err) {
        uiState.adminNotice = { tone: 'err', lines: [err instanceof Error ? err.message : String(err)] };
      } finally {
        uiState.adminBusy = false;
        renderBody();
      }
    });

    const saveBtn = el(doc, 'button', 'vb-btn vb-btn-primary', uiState.adminBusy ? '正在重启应用…' : '备份存档并重启生效');
    saveBtn.type = 'button';
    saveBtn.disabled = uiState.adminBusy;
    saveBtn.addEventListener('click', async () => {
      if (typeof transport.updateBodyConfig !== 'function') return;
      uiState.adminBusy = true;
      renderBody();
      try {
        const res = await transport.updateBodyConfig(buildConfigPayloadFromDraft(draft));
        uiState.configDraft = null;
        uiState.adminNotice = buildConfigSaveNotice(res);
        await refresh({ forceBodyId: overview.bodyId, forceRender: true });
      } catch (err) {
        uiState.adminNotice = { tone: 'err', lines: [err instanceof Error ? err.message : String(err)] };
      } finally {
        uiState.adminBusy = false;
        renderBody();
      }
    });

    const resetBtn = el(doc, 'button', 'vb-btn', '重置草稿');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      initConfigDraft(overview);
      uiState.adminNotice = null;
      renderBody();
    });

    actions.append(dryBtn, saveBtn, resetBtn);
    form.appendChild(actions);
    return form;
  }

  function renderAssemblyEditForm(overview) {
    if (!uiState.assemblyDraft || uiState.assemblyDraft.bodyId !== overview.bodyId) {
      initAssemblyDraft(overview);
    }
    const draft = uiState.assemblyDraft;
    const meta = uiState.capabilitiesMeta;
    const form = el(doc, 'div', 'vb-form-section');

    if (!meta) {
      form.appendChild(el(doc, 'div', 'vb-empty', uiState.capabilitiesLoading ? '正在加载受信任预设与模块清单…' : '暂无可用模块目录。'));
      return form;
    }

    if (draft.hasExternal) {
      const warn = el(doc, 'div', 'vb-validation-box vb-validation-warn');
      warn.appendChild(el(
        doc,
        'div',
        '',
        '当前身体包含外部自定义脚本（external:*）。为防路径越权，浏览器不可单独增删外部脚本；若需切换为内置预设，可在下方选择预设并执行 Dry-run。',
      ));
      form.appendChild(warn);
    }

    const presetRow = el(doc, 'div', 'vb-filter-bar');
    const presetSelect = el(doc, 'select', 'vb-select');
    const blankOpt = doc.createElement('option');
    blankOpt.value = '';
    blankOpt.textContent = '选择内置预设套用…';
    presetSelect.appendChild(blankOpt);
    for (const p of meta.presets ?? []) {
      const opt = doc.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      if (draft.presetId === p.id) opt.selected = true;
      presetSelect.appendChild(opt);
    }
    presetSelect.addEventListener('change', () => {
      draft.presetId = presetSelect.value;
    });
    const applyPresetBtn = el(doc, 'button', 'vb-btn', '套用预设勾选');
    applyPresetBtn.type = 'button';
    applyPresetBtn.addEventListener('click', () => {
      const hit = meta.presets?.find((p) => p.id === draft.presetId);
      if (!hit) return;
      draft.selectedRefs = new Set(hit.scripts.map((s) => (typeof s === 'string' ? s : s.path)));
      draft.startupScripts = [...(hit.startupScripts ?? ['startup/reset-parts.js'])];
      draft.hasExternal = false;
      uiState.assemblyDryRun = null;
      renderBody();
    });
    presetRow.append(
      presetSelect,
      applyPresetBtn,
      makeBadge(doc, `已选 ${draft.selectedRefs.size} 模块`, 'accent'),
    );
    form.appendChild(presetRow);

    const modulesBySystem = new Map();
    const refsByPartId = new Map();
    for (const mod of meta.availableModules ?? []) {
      const partId = mod.partId || mod.ref;
      if (!refsByPartId.has(partId)) refsByPartId.set(partId, []);
      refsByPartId.get(partId).push(mod.ref);

      const organMeta = resolveOrganDisplay(partId);
      if (!modulesBySystem.has(organMeta.systemId)) {
        modulesBySystem.set(organMeta.systemId, {
          systemId: organMeta.systemId,
          label: organMeta.systemLabel,
          color: organMeta.systemColor,
          items: [],
        });
      }
      modulesBySystem.get(organMeta.systemId).items.push({ mod, organMeta, partId });
    }

    const sysOrder = new Map(BODY_SYSTEMS.map((s) => [s.id, s.order]));
    const sortedGroups = [...modulesBySystem.values()].sort(
      (a, b) => (sysOrder.get(a.systemId) ?? 99) - (sysOrder.get(b.systemId) ?? 99),
    );

    const groupsWrap = el(doc, 'div', 'vb-list');
    for (const grp of sortedGroups) {
      const selectedCount = grp.items.filter((i) => draft.selectedRefs.has(i.mod.ref)).length;
      const det = el(doc, 'details', 'vb-module-group');
      const sum = el(doc, 'summary', 'vb-form-label', `${grp.label}（已选 ${selectedCount} / ${grp.items.length}）`);
      det.appendChild(sum);

      const mGrid = el(doc, 'div', 'vb-module-grid');
      for (const { mod, organMeta, partId } of grp.items) {
        const isVariant = (refsByPartId.get(partId)?.length ?? 0) > 1;
        const lbl = el(doc, 'label', 'vb-module-toggle');
        lbl.title = `${organMeta.label} (${partId})\n${mod.ref}`;
        const cb = el(doc, 'input');
        cb.type = 'checkbox';
        cb.checked = draft.selectedRefs.has(mod.ref);
        cb.addEventListener('change', () => {
          if (cb.checked) {
            for (const sibRef of refsByPartId.get(partId) ?? []) {
              draft.selectedRefs.delete(sibRef);
            }
            draft.selectedRefs.add(mod.ref);
          } else {
            draft.selectedRefs.delete(mod.ref);
          }
          uiState.assemblyDryRun = null;
          renderBody();
        });
        const text = isVariant ? `${organMeta.label} (${mod.fileName})` : organMeta.label;
        lbl.append(cb, doc.createTextNode(text));
        mGrid.appendChild(lbl);
      }
      det.appendChild(mGrid);
      groupsWrap.appendChild(det);
    }
    form.appendChild(groupsWrap);

    const purgeLbl = el(doc, 'label', 'vb-form-check');
    const purgeCb = el(doc, 'input');
    purgeCb.type = 'checkbox';
    purgeCb.checked = Boolean(draft.purgeFrozenParts);
    purgeCb.addEventListener('change', () => {
      draft.purgeFrozenParts = purgeCb.checked;
    });
    purgeLbl.append(purgeCb, doc.createTextNode('卸载部位时同步清理其历史冻结快照（默认保留为冻结历史）'));
    form.appendChild(purgeLbl);

    if (uiState.assemblyDryRun) {
      const dr = uiState.assemblyDryRun;
      const lines = [];
      if (dr.ok) {
        lines.push(`Dry-run 通过：共 ${dr.moduleIds?.length ?? 0} 个部位，器官间守恒边与配对完整。`);
        if (dr.frozenPartIds?.length > 0) {
          lines.push(`本次将冻结以下已卸载部位的历史快照：${dr.frozenPartIds.join(', ')}`);
        }
        if (dr.affectedPendingActionIds?.length > 0) {
          lines.push(`注意：队列中有 ${dr.affectedPendingActionIds.length} 条待处理动作依赖被移除模块。`);
        }
        for (const w of dr.warnings ?? []) lines.push(`提示: ${w}`);
      } else {
        for (const e of dr.errors ?? ['装配预演失败']) lines.push(`错误: ${e}`);
      }
      const box = renderNoticeBox({
        tone: !dr.ok ? 'err' : (dr.frozenPartIds?.length > 0 || dr.warnings?.length > 0 ? 'warn' : 'ok'),
        lines,
      });
      if (box) form.appendChild(box);
    }

    const actions = el(doc, 'div', 'vb-form-actions');
    const dryBtn = el(doc, 'button', 'vb-btn', uiState.adminBusy ? 'Dry-run 预演中…' : 'Dry-run 依赖与守恒校验');
    dryBtn.type = 'button';
    dryBtn.disabled = uiState.adminBusy || draft.selectedRefs.size === 0;
    dryBtn.addEventListener('click', async () => {
      if (typeof transport.validateBodyChange !== 'function') return;
      uiState.adminBusy = true;
      renderBody();
      try {
        const scripts = resolveAssemblyScriptsFromDraft(draft, meta);
        const res = await transport.validateBodyChange({
          kind: 'assembly',
          bodyId: overview.bodyId,
          scripts,
          startupScripts: draft.startupScripts,
        });
        uiState.assemblyDryRun = res;
      } catch (err) {
        uiState.assemblyDryRun = { ok: false, errors: [err instanceof Error ? err.message : String(err)], warnings: [] };
      } finally {
        uiState.adminBusy = false;
        renderBody();
      }
    });

    const saveBtn = el(doc, 'button', 'vb-btn vb-btn-primary', uiState.adminBusy ? '正在保存并重启…' : '保存为 v3 存档并重启生效');
    saveBtn.type = 'button';
    saveBtn.disabled = uiState.adminBusy || draft.selectedRefs.size === 0;
    saveBtn.addEventListener('click', async () => {
      if (typeof transport.updateBodyAssembly !== 'function') return;
      uiState.adminBusy = true;
      renderBody();
      try {
        const scripts = resolveAssemblyScriptsFromDraft(draft, meta);
        const res = await transport.updateBodyAssembly({
          bodyId: overview.bodyId,
          scripts,
          startupScripts: draft.startupScripts,
          purgeFrozenParts: Boolean(draft.purgeFrozenParts),
        });
        uiState.assemblyDraft = null;
        uiState.assemblyDryRun = null;
        uiState.adminNotice = {
          tone: 'ok',
          lines: [
            `装配已切换为 v3 单存档并完成重启（${res.bodyId} · ${res.moduleIds?.length ?? 0} 个部位）。`,
            res.backupName ? `自动备份文件: ${res.backupName}` : null,
            res.frozenPartIds?.length > 0 ? `已保留冻结历史部位: ${res.frozenPartIds.join(', ')}` : null,
          ].filter(Boolean),
        };
        await refresh({ forceBodyId: overview.bodyId, forceRender: true });
      } catch (err) {
        uiState.adminNotice = { tone: 'err', lines: [err instanceof Error ? err.message : String(err)] };
      } finally {
        uiState.adminBusy = false;
        renderBody();
      }
    });

    actions.append(dryBtn, saveBtn);
    form.appendChild(actions);
    return form;
  }

  function renderManageBodiesAndRoutesForm(overview) {
    const meta = uiState.capabilitiesMeta;
    const topo = overview.topology;
    if (!uiState.routesDraft) initRoutesDraft(overview);
    const wrap = el(doc, 'div', 'vb-list');

    const createBox = el(doc, 'div', 'vb-module-group');
    createBox.appendChild(el(doc, 'strong', 'vb-section-title', '新建虚拟身体（自动创建 v3 单存档并写入 bodies.json）'));
    const cGrid = el(doc, 'div', 'vb-form-grid');

    const idField = el(doc, 'div', 'vb-form-field');
    idField.appendChild(el(doc, 'label', 'vb-form-label', '新身体 ID'));
    const idInput = el(doc, 'input', 'vb-input');
    idInput.value = uiState.createDraft.bodyId;
    idInput.placeholder = '如 bob-adult（字母数字._-）';
    idInput.addEventListener('input', () => { uiState.createDraft.bodyId = idInput.value; });
    idField.appendChild(idInput);

    const presetField = el(doc, 'div', 'vb-form-field');
    presetField.appendChild(el(doc, 'label', 'vb-form-label', '初始装配预设'));
    const pSel = el(doc, 'select', 'vb-select');
    for (const p of meta?.presets ?? [{ id: 'adult-default', label: '标准成人（46 部位）' }]) {
      const opt = doc.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      if (uiState.createDraft.presetId === p.id) opt.selected = true;
      pSel.appendChild(opt);
    }
    pSel.addEventListener('change', () => { uiState.createDraft.presetId = pSel.value; });
    presetField.appendChild(pSel);

    const wField = el(doc, 'div', 'vb-form-field');
    wField.appendChild(el(doc, 'label', 'vb-form-label', '初始体重 (kg)'));
    const wInput = el(doc, 'input', 'vb-input');
    wInput.type = 'number';
    wInput.value = uiState.createDraft.weightKg;
    wInput.addEventListener('input', () => { uiState.createDraft.weightKg = wInput.value; });
    wField.appendChild(wInput);

    const hField = el(doc, 'div', 'vb-form-field');
    hField.appendChild(el(doc, 'label', 'vb-form-label', '初始身高 (cm)'));
    const hInput = el(doc, 'input', 'vb-input');
    hInput.type = 'number';
    hInput.value = uiState.createDraft.heightCm;
    hInput.addEventListener('input', () => { uiState.createDraft.heightCm = hInput.value; });
    hField.appendChild(hInput);

    const patField = el(doc, 'div', 'vb-form-field');
    patField.appendChild(el(doc, 'label', 'vb-form-label', '可选初始会话路由规则'));
    const patInput = el(doc, 'input', 'vb-input');
    patInput.value = uiState.createDraft.sessionPattern;
    patInput.placeholder = '如 sess-bob*（可留空）';
    patInput.addEventListener('input', () => { uiState.createDraft.sessionPattern = patInput.value; });
    patField.appendChild(patInput);

    cGrid.append(idField, presetField, wField, hField, patField);
    createBox.appendChild(cGrid);

    const cActions = el(doc, 'div', 'vb-form-actions');
    const createBtn = el(doc, 'button', 'vb-btn vb-btn-primary', uiState.adminBusy ? '正在创建并启动…' : '创建并启动新身体');
    createBtn.type = 'button';
    createBtn.disabled = uiState.adminBusy;
    createBtn.addEventListener('click', async () => {
      if (typeof transport.createBody !== 'function') return;
      uiState.adminBusy = true;
      renderBody();
      try {
        const res = await transport.createBody({
          bodyId: uiState.createDraft.bodyId.trim(),
          presetId: uiState.createDraft.presetId,
          profile: {
            weightKg: Number(uiState.createDraft.weightKg),
            heightCm: Number(uiState.createDraft.heightCm),
          },
          sessionPattern: uiState.createDraft.sessionPattern.trim() || undefined,
          nsfwSexual: uiState.createDraft.nsfwSexual,
          nsfwLactation: uiState.createDraft.nsfwLactation,
        });
        uiState.createDraft.bodyId = '';
        uiState.createDraft.sessionPattern = '';
        uiState.routesDraft = null;
        uiState.adminNotice = {
          tone: 'ok',
          lines: [`新身体「${res.bodyId}」已创建并启动（${res.moduleIds?.length ?? 0} 部位，端口 ${res.port}）。`],
        };
        await refresh({ forceBodyId: res.bodyId, forceRender: true });
      } catch (err) {
        uiState.adminNotice = { tone: 'err', lines: [err instanceof Error ? err.message : String(err)] };
      } finally {
        uiState.adminBusy = false;
        renderBody();
      }
    });
    cActions.appendChild(createBtn);
    createBox.appendChild(cActions);
    wrap.appendChild(createBox);

    const routeBox = el(doc, 'div', 'vb-module-group');
    routeBox.appendChild(el(doc, 'strong', 'vb-section-title', '会话路由与默认身体映射 (bodies.json)'));
    const bodyIds = (topo?.bodies ?? []).map((b) => b.id);

    const defRow = el(doc, 'div', 'vb-filter-bar');
    defRow.appendChild(el(doc, 'span', 'vb-form-label', '默认身体 (defaultId):'));
    const defSel = el(doc, 'select', 'vb-select');
    for (const bid of bodyIds) {
      const opt = doc.createElement('option');
      opt.value = bid;
      opt.textContent = bid;
      if (uiState.routesDraft.defaultId === bid) opt.selected = true;
      defSel.appendChild(opt);
    }
    defSel.addEventListener('change', () => { uiState.routesDraft.defaultId = defSel.value; });
    defRow.appendChild(defSel);
    routeBox.appendChild(defRow);

    const rList = el(doc, 'div', 'vb-list');
    uiState.routesDraft.rows.forEach((row, idx) => {
      const rItem = el(doc, 'div', 'vb-route-row');
      const pInput = el(doc, 'input', 'vb-input');
      pInput.value = row.pattern;
      pInput.placeholder = '会话 ID 或前缀*';
      pInput.addEventListener('input', () => { row.pattern = pInput.value; });

      const bSel = el(doc, 'select', 'vb-select');
      for (const bid of bodyIds) {
        const opt = doc.createElement('option');
        opt.value = bid;
        opt.textContent = bid;
        if (row.bodyId === bid) opt.selected = true;
        bSel.appendChild(opt);
      }
      bSel.addEventListener('change', () => { row.bodyId = bSel.value; });

      const delBtn = el(doc, 'button', 'vb-btn vb-btn-danger', '删除');
      delBtn.type = 'button';
      delBtn.addEventListener('click', () => {
        uiState.routesDraft.rows.splice(idx, 1);
        renderBody();
      });
      rItem.append(pInput, el(doc, 'span', 'vb-mount-arrow', '→'), bSel, delBtn);
      rList.appendChild(rItem);
    });
    routeBox.appendChild(rList);

    const rActions = el(doc, 'div', 'vb-form-actions');
    const addRuleBtn = el(doc, 'button', 'vb-btn', '+ 添加路由规则');
    addRuleBtn.type = 'button';
    addRuleBtn.addEventListener('click', () => {
      uiState.routesDraft.rows.push({ pattern: '', bodyId: bodyIds[0] ?? overview.bodyId });
      renderBody();
    });
    const saveRoutesBtn = el(doc, 'button', 'vb-btn vb-btn-primary', uiState.adminBusy ? '保存中…' : '保存路由规则');
    saveRoutesBtn.type = 'button';
    saveRoutesBtn.disabled = uiState.adminBusy;
    saveRoutesBtn.addEventListener('click', async () => {
      if (typeof transport.updateSessionRoutes !== 'function') return;
      uiState.adminBusy = true;
      renderBody();
      try {
        const sessionsObj = {};
        for (const row of uiState.routesDraft.rows) {
          const pat = row.pattern.trim();
          if (pat) sessionsObj[pat] = row.bodyId;
        }
        const res = await transport.updateSessionRoutes({
          defaultId: uiState.routesDraft.defaultId,
          sessions: sessionsObj,
        });
        uiState.routesDraft = null;
        uiState.adminNotice = {
          tone: 'ok',
          lines: [`会话路由已原子写回 bodies.json（默认身体: ${res.defaultId}，共 ${Object.keys(res.sessions).length} 条规则）。`],
        };
        await refresh({ forceRender: true });
      } catch (err) {
        uiState.adminNotice = { tone: 'err', lines: [err instanceof Error ? err.message : String(err)] };
      } finally {
        uiState.adminBusy = false;
        renderBody();
      }
    });
    rActions.append(addRuleBtn, saveRoutesBtn);
    routeBox.appendChild(rActions);
    wrap.appendChild(routeBox);
    return wrap;
  }

  function renderConfigAndAdminSection(overview) {
    const sec = el(doc, 'section', 'vb-section');
    const head = el(doc, 'div', 'vb-section-head');
    const editable = Boolean(overview.editable);
    head.append(
      el(doc, 'h3', 'vb-section-title', editable ? `身体配置与基础挂载管理（${overview.bodyId}）` : `当前身体配置（${overview.bodyId} · 只读）`),
      el(
        doc,
        'span',
        'vb-section-sub',
        editable
          ? '先备份 (.bak) 与 Dry-run 校验，再停旧启新受控重启；不热改运行中 Worker'
          : '只读附着模式（attach），配置与挂载修改已锁定',
      ),
    );
    sec.appendChild(head);

    if (!editable) {
      sec.appendChild(renderReadOnlyConfigSummary(overview.config));
      return sec;
    }

    const subBar = el(doc, 'div', 'vb-admin-tabs');
    const subTabs = [
      { id: 'view', label: '配置总览' },
      { id: 'config', label: '编辑体型与参数' },
      { id: 'assembly', label: '调整器官挂载' },
      { id: 'manage', label: '新建身体 / 会话路由' },
    ];
    for (const st of subTabs) {
      const btn = el(doc, 'button', uiState.adminSubTab === st.id ? 'vb-btn vb-btn-active' : 'vb-btn', st.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        uiState.adminSubTab = st.id;
        uiState.adminNotice = null;
        if (st.id !== 'view') ensureCapabilitiesMeta();
        renderBody();
      });
      subBar.appendChild(btn);
    }
    sec.appendChild(subBar);

    const noticeBox = renderNoticeBox(uiState.adminNotice);
    if (noticeBox) sec.appendChild(noticeBox);

    if (uiState.adminSubTab === 'view') {
      sec.appendChild(renderReadOnlyConfigSummary(overview.config));
    } else if (uiState.adminSubTab === 'config') {
      ensureCapabilitiesMeta();
      sec.appendChild(renderConfigEditForm(overview));
    } else if (uiState.adminSubTab === 'assembly') {
      ensureCapabilitiesMeta();
      sec.appendChild(renderAssemblyEditForm(overview));
    } else if (uiState.adminSubTab === 'manage') {
      ensureCapabilitiesMeta();
      sec.appendChild(renderManageBodiesAndRoutesForm(overview));
    }

    return sec;
  }

  function renderMountingTab(overview) {
    const frag = doc.createDocumentFragment();
    const topology = overview.topology;
    if (!topology) {
      frag.appendChild(el(doc, 'div', 'vb-empty', '当前视图服务未提供挂载拓扑数据。'));
      return frag;
    }

    const graphSec = el(doc, 'section', 'vb-section');
    const graphHead = el(doc, 'div', 'vb-section-head');
    graphHead.append(
      el(doc, 'h3', 'vb-section-title', 'Agent / 会话 → 身体 → 生理系统挂载拓扑'),
      el(doc, 'span', 'vb-section-sub', `${topology.agents?.length ?? 0} 平台 · ${topology.sessions?.length ?? 0} 会话/规则 · ${topology.bodies?.length ?? 0} 身体`),
    );
    graphSec.appendChild(graphHead);

    const topoHandlers = {
      topology,
      selectedBodyId: overview.bodyId,
      onSelectBody(bodyId) {
        if (options.allowBodySwitch === false || bodyId === overview.bodyId) return;
        uiState.mountSystemFilter = 'all';
        refresh({ forceBodyId: bodyId, forceRender: true });
      },
      onSelectOrigin(systemId) {
        uiState.mountSystemFilter = uiState.mountSystemFilter === systemId ? 'all' : systemId;
        renderBody();
      },
    };
    const wideTopo = el(doc, 'div', 'vb-wide-only');
    wideTopo.appendChild(renderMountingTopologySvg(doc, topoHandlers));
    const narrowTopo = el(doc, 'div', 'vb-narrow-only');
    narrowTopo.appendChild(renderCompactMountingTree(doc, topoHandlers));
    graphSec.append(wideTopo, narrowTopo);
    frag.appendChild(graphSec);

    frag.appendChild(renderConfigAndAdminSection(overview));

    const bodiesSec = el(doc, 'section', 'vb-section');
    const bodiesHead = el(doc, 'div', 'vb-section-head');
    bodiesHead.append(
      el(doc, 'h3', 'vb-section-title', `已挂载身体与器官清单 (${topology.bodies?.length ?? 0})`),
      el(doc, 'span', 'vb-section-sub', '点击芯片直达「部位」详情'),
    );
    bodiesSec.appendChild(bodiesHead);

    const presentSystemIds = new Set();
    for (const b of topology.bodies ?? []) {
      for (const org of b.organs ?? []) {
        presentSystemIds.add(resolveOrganDisplay(org).systemId);
      }
    }
    const sysFilterBar = el(doc, 'div', 'vb-pill-bar');
    const allBtn = el(doc, 'button', uiState.mountSystemFilter === 'all' ? 'vb-pill vb-pill-active' : 'vb-pill', '全部系统');
    allBtn.type = 'button';
    allBtn.addEventListener('click', () => {
      uiState.mountSystemFilter = 'all';
      renderBody();
    });
    sysFilterBar.appendChild(allBtn);

    for (const sys of BODY_SYSTEMS) {
      if (!presentSystemIds.has(sys.id)) continue;
      const btn = el(doc, 'button', uiState.mountSystemFilter === sys.id ? 'vb-pill vb-pill-active' : 'vb-pill');
      btn.type = 'button';
      const dot = el(doc, 'span', 'vb-origin-dot');
      dot.style.background = sys.color;
      btn.append(dot, doc.createTextNode(sys.label));
      btn.addEventListener('click', () => {
        uiState.mountSystemFilter = uiState.mountSystemFilter === sys.id ? 'all' : sys.id;
        renderBody();
      });
      sysFilterBar.appendChild(btn);
    }
    bodiesSec.appendChild(sysFilterBar);

    const cardsHost = el(doc, 'div', 'vb-list');
    const orderedBodies = [...(topology.bodies ?? [])].sort((a, b) => {
      if (a.id === overview.bodyId) return -1;
      if (b.id === overview.bodyId) return 1;
      return a.id.localeCompare(b.id);
    });

    for (const body of orderedBodies) {
      const isSelected = body.id === overview.bodyId;
      const wallExpanded = isSelected || uiState.expandedMountBodies.has(body.id);
      const card = el(doc, 'div', isSelected ? 'vb-mount-card vb-mount-card-active' : 'vb-mount-card');

      const top = el(doc, 'div', 'vb-event-top');
      const left = el(doc, 'div', 'vb-title-group');
      left.appendChild(el(doc, 'strong', 'vb-mono', body.id));
      left.appendChild(makeBadge(doc, body.host?.label ?? body.host?.platform ?? 'Host'));
      if (!body.online) left.appendChild(makeBadge(doc, '离线', 'danger'));
      else if (!body.active) left.appendChild(makeBadge(doc, '已暂停', 'warn'));
      else if (body.dormant) left.appendChild(makeBadge(doc, '休眠', 'warn'));
      else left.appendChild(makeBadge(doc, '运行中', 'ok'));

      const asmText = body.assemblyKind === 'v3-checkpoint'
        ? 'v3 单档'
        : (body.manifestName ? `清单: ${body.manifestName}` : '清单装配');
      left.appendChild(makeBadge(doc, asmText));
      if (body.config?.profile) {
        left.appendChild(makeBadge(doc, `${body.config.profile.weightKg}kg / ${body.config.profile.heightCm}cm`));
      }

      const right = el(doc, 'div', 'vb-actions-group');
      if (!isSelected) {
        const toggleWallBtn = el(
          doc,
          'button',
          'vb-btn',
          wallExpanded ? '收起器官' : `展开器官 (${body.organs?.length ?? body.partCount})`,
        );
        toggleWallBtn.type = 'button';
        toggleWallBtn.addEventListener('click', () => {
          if (uiState.expandedMountBodies.has(body.id)) uiState.expandedMountBodies.delete(body.id);
          else uiState.expandedMountBodies.add(body.id);
          renderBody();
        });
        right.appendChild(toggleWallBtn);
      }
      if (isSelected) {
        right.appendChild(makeBadge(doc, '当前观测中', 'accent'));
      } else if (options.allowBodySwitch !== false && body.online) {
        const switchBtn = el(doc, 'button', 'vb-btn', '切换观测');
        switchBtn.type = 'button';
        switchBtn.addEventListener('click', () => {
          refresh({ forceBodyId: body.id, forceRender: true });
        });
        right.appendChild(switchBtn);
      }
      top.append(left, right);
      card.appendChild(top);

      const bindRow = el(doc, 'div', 'vb-mount-meta-row');
      bindRow.appendChild(el(
        doc,
        'span',
        'vb-mono',
        body.boundSessionId ? `绑定会话: ${body.boundSessionId}` : '绑定会话: 无（未绑定）',
      ));
      if (Array.isArray(body.mappedRules) && body.mappedRules.length > 0) {
        bindRow.appendChild(el(doc, 'span', 'vb-mono', `· 路由规则: ${body.mappedRules.join(', ')}`));
      }
      bindRow.appendChild(el(
        doc,
        'span',
        '',
        `· 共 ${body.organs?.length ?? body.partCount} 器官 · ${body.transferCount ?? 0} 条守恒边`,
      ));
      card.appendChild(bindRow);

      if (wallExpanded) {
        const enrichedOrgans = (body.organs ?? []).map((org) => ({
          org,
          meta: resolveOrganDisplay(org),
        })).filter(
          ({ meta }) => uiState.mountSystemFilter === 'all' || meta.systemId === uiState.mountSystemFilter,
        );

        if (enrichedOrgans.length === 0) {
          card.appendChild(el(
            doc,
            'div',
            'vb-section-sub',
            body.online ? '当前筛选系统下无挂载器官。' : `无法拉取器官清单：${body.error ?? '离线'}`,
          ));
        } else {
          const wall = el(doc, 'div', 'vb-organ-wall');
          for (const { org, meta } of enrichedOrgans) {
            const originMeta = getOriginMeta(org.origin);
            const chip = el(doc, 'button', 'vb-organ-chip');
            chip.type = 'button';
            const dot = el(doc, 'span', 'vb-origin-dot');
            dot.style.background = meta.systemColor;
            chip.title = [
              `${meta.label} (${org.id})`,
              `系统: ${meta.systemLabel}`,
              `来源: ${originMeta.label}`,
              org.scriptRef ? `脚本: ${org.scriptRef}` : null,
              `字段数: ${org.fieldCount}`,
              org.actionTypes.length > 0 ? `支持动作: ${org.actionTypes.map(formatActionLabel).join(', ')}` : null,
            ].filter(Boolean).join('\n');
            chip.append(dot, el(doc, 'span', '', meta.label));
            if (org.actionTypes.length > 0) {
              chip.appendChild(el(doc, 'span', 'vb-section-sub', `· ${org.actionTypes.length}动作`));
            }
            chip.addEventListener('click', () => {
              if (!isSelected && options.allowBodySwitch !== false) {
                uiState.activeTab = 'parts';
                uiState.systemFilter = 'all';
                uiState.expandedParts.add(org.id);
                uiState.searchQuery = org.id;
                refresh({ forceBodyId: body.id, forceRender: true });
              } else {
                jumpToPart(org.id);
              }
            });
            wall.appendChild(chip);
          }
          card.appendChild(wall);
        }
      }

      cardsHost.appendChild(card);
    }
    bodiesSec.appendChild(cardsHost);
    frag.appendChild(bodiesSec);

    const sessSec = el(doc, 'section', 'vb-section');
    sessSec.appendChild(el(doc, 'h3', 'vb-section-title', `会话绑定与路由规则 (${topology.sessions?.length ?? 0})`));
    if (!Array.isArray(topology.sessions) || topology.sessions.length === 0) {
      sessSec.appendChild(el(doc, 'div', 'vb-empty', '当前无已绑定会话或静态 bodies.json 路由规则。'));
    } else {
      const tWrap = el(doc, 'div', 'vb-table-wrap');
      const table = el(doc, 'table', 'vb-table');
      const thead = el(doc, 'thead');
      const hr = el(doc, 'tr');
      for (const h of ['平台 / Agent', '会话 ID / 规则', '状态', '挂载身体']) {
        hr.appendChild(el(doc, 'th', '', h));
      }
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el(doc, 'tbody');
      for (const s of topology.sessions) {
        const tr = el(doc, 'tr');
        tr.appendChild(el(doc, 'td', '', s.agentLabel || s.agentId));
        const idText = s.sessionLabel ? `${s.sessionLabel} (${s.id})` : s.id;
        tr.appendChild(el(doc, 'td', 'vb-mono', s.isCurrent ? `${idText} ★` : idText));
        const stateText = s.state === 'bound'
          ? '已实时绑定'
          : s.state === 'rule'
            ? '静态前缀规则'
            : s.state === 'mapped-idle'
              ? '已映射(待机)'
              : '未映射';
        tr.appendChild(el(doc, 'td', '', stateText));
        tr.appendChild(el(doc, 'td', 'vb-mono', s.boundBodyId || s.mappedBodyId || '—'));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      tWrap.appendChild(table);
      sessSec.appendChild(tWrap);
    }
    frag.appendChild(sessSec);

    return frag;
  }

  function renderFieldCard(part, field, timeline, onToggleChart) {
    const fieldKey = `${part.id}.${field.name}`;
    const isMeta = field.role === 'meta';
    const isNumeric = !isMeta && !part.frozen && (field.kind === 'number' || field.kind === 'vas');
    const selected = uiState.selectedChartKey === fieldKey;

    const fCard = el(
      doc,
      'div',
      isNumeric
        ? (selected ? 'vb-field-card vb-field-clickable vb-field-selected' : 'vb-field-card vb-field-clickable')
        : 'vb-field-card',
    );

    const top = el(doc, 'div', 'vb-field-top');
    const nameEl = el(doc, 'span', 'vb-field-name', field.label);
    nameEl.title = `${part.id}.${field.name}`;
    top.appendChild(nameEl);

    const series = isNumeric ? timeline.extractSeries(part.id, field.name, { currentValue: field.value }) : null;
    const deltaPill = series ? renderDeltaPill(doc, computeSeriesDelta(series.points), field.precision) : null;
    if (deltaPill) {
      top.appendChild(deltaPill);
    } else if (field.label !== field.name) {
      top.appendChild(el(doc, 'span', 'vb-mono vb-section-sub', field.name));
    }
    fCard.appendChild(top);

    if (field.kind === 'structured') {
      if (part.id === 'climate' && field.name === 'outdoor' && field.value && typeof field.value === 'object') {
        const outdoorCard = renderOutdoorWeatherCard(
          uiState.lastOverview?.state?.parts?.climate ?? { outdoor: field.value },
          { showTitle: false },
        );
        if (outdoorCard) fCard.appendChild(outdoorCard);
      }
      const details = el(doc, 'details', 'vb-json-details');
      details.appendChild(el(doc, 'summary', '', formatFieldValue(field.value)));
      details.appendChild(el(doc, 'pre', 'vb-json-pre', safeJsonStringify(field.value)));
      fCard.appendChild(details);
    } else {
      const valRow = el(doc, 'div', 'vb-field-value-row');
      valRow.appendChild(el(doc, 'span', 'vb-field-value', formatFieldValue(field.value, { precision: field.precision })));
      if (field.unit && field.unit !== '1' && field.unit !== '-') {
        valRow.appendChild(el(doc, 'span', 'vb-field-unit', field.unit));
      }
      fCard.appendChild(valRow);
    }

    if (field.kind === 'vas' && typeof field.value === 'number' && !isMeta) {
      const pct = Math.max(0, Math.min(100, field.value));
      const track = el(doc, 'div', 'vb-bar-track');
      const fill = el(doc, 'div', 'vb-bar-fill');
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      fCard.appendChild(track);
    }

    if (isNumeric && series) {
      fCard.appendChild(renderSparklineSvg(doc, series.points, { axisRange: field.axisRange }));
      fCard.addEventListener('click', () => onToggleChart(selected ? null : fieldKey));
    }

    if (field.transferOut.length > 0 || field.transferIn.length > 0) {
      const metaRow = el(doc, 'div', 'vb-field-meta');
      const bits = [];
      if (field.transferIn.length > 0) bits.push(`流入 ${field.transferIn.length}`);
      if (field.transferOut.length > 0) bits.push(`流出 ${field.transferOut.length}`);
      metaRow.textContent = bits.join(' · ');
      fCard.appendChild(metaRow);
    }

    return { card: fCard, chartCandidate: selected && isNumeric ? { field, series } : null };
  }

  function renderPartsTab(overview, timeline, partsCatalog) {
    const wrapper = el(doc, 'div', 'vb-list');

    const presentSystems = summarizeSystems(partsCatalog);
    const pillBar = el(doc, 'div', 'vb-pill-bar');
    const allPill = el(doc, 'button', uiState.systemFilter === 'all' ? 'vb-pill vb-pill-active' : 'vb-pill', `全部 (${partsCatalog.length})`);
    allPill.type = 'button';
    allPill.addEventListener('click', () => {
      uiState.systemFilter = 'all';
      uiState.selectedPartId = null;
      renderBody();
    });
    pillBar.appendChild(allPill);
    for (const sys of presentSystems) {
      const btn = el(doc, 'button', uiState.systemFilter === sys.systemId ? 'vb-pill vb-pill-active' : 'vb-pill');
      btn.type = 'button';
      const dot = el(doc, 'span', 'vb-origin-dot');
      dot.style.background = sys.color;
      btn.append(dot, doc.createTextNode(`${sys.label} (${sys.parts.length})`));
      btn.addEventListener('click', () => {
        uiState.systemFilter = uiState.systemFilter === sys.systemId ? 'all' : sys.systemId;
        uiState.selectedPartId = null;
        renderBody();
      });
      pillBar.appendChild(btn);
    }
    if (uiState.selectedRegionId) {
      const regionInfo = getRegionInfo(uiState.selectedRegionId);
      const regionBtn = el(doc, 'button', 'vb-pill vb-pill-active', `分区: ${regionInfo.label} ×`);
      regionBtn.type = 'button';
      regionBtn.addEventListener('click', () => {
        uiState.selectedRegionId = null;
        uiState.selectedPartId = null;
        renderBody();
      });
      pillBar.appendChild(regionBtn);
    }
    wrapper.appendChild(pillBar);

    const filterBar = el(doc, 'div', 'vb-filter-bar');
    const searchInput = el(doc, 'input', 'vb-input');
    searchInput.type = 'search';
    searchInput.dataset.vbSearch = '1';
    searchInput.placeholder = '搜索中文器官名 / 英文 ID / 字段 / 单位…';
    searchInput.value = uiState.searchQuery;

    const changedBtn = el(
      doc,
      'button',
      uiState.onlyChanged ? 'vb-btn vb-btn-active' : 'vb-btn',
      '仅看近期变化',
    );
    changedBtn.type = 'button';

    const sensBtn = el(
      doc,
      'button',
      uiState.hideSensitive ? 'vb-btn vb-btn-active' : 'vb-btn',
      uiState.hideSensitive ? '已隐藏敏感' : '显示敏感',
    );
    sensBtn.type = 'button';

    const masterWrap = el(doc, 'div', 'vb-parts-master');
    const sidebarEl = el(doc, 'aside', 'vb-parts-sidebar');
    const listHost = el(doc, 'div', 'vb-list');
    masterWrap.append(sidebarEl, listHost);

    function renderPartsList() {
      sidebarEl.replaceChildren();
      listHost.replaceChildren();
      const query = uiState.searchQuery.trim().toLowerCase();
      const filteredCatalog = buildPartsCatalog(overview.schema, overview.state, timeline, {
        hideSensitive: uiState.hideSensitive,
        includeFrozen: true,
        retiredParts: overview.retiredParts,
      });

      const byGroup = new Map();
      const flatMatched = [];
      for (const part of filteredCatalog) {
        if (uiState.systemFilter !== 'all' && part.systemId !== uiState.systemFilter) continue;
        if (uiState.selectedRegionId && part.regionId !== uiState.selectedRegionId) continue;

        const partMatches = !query
          || part.id.toLowerCase().includes(query)
          || part.label.toLowerCase().includes(query)
          || part.description.toLowerCase().includes(query)
          || part.group.toLowerCase().includes(query)
          || part.actionTypes.some((a) => a.toLowerCase().includes(query) || formatActionLabel(a).toLowerCase().includes(query));

        const fields = part.fields.filter((f) => {
          if (uiState.onlyChanged && !f.changedRecently) return false;
          if (!query || partMatches) return true;
          return f.name.toLowerCase().includes(query)
            || f.label.toLowerCase().includes(query)
            || f.unit.toLowerCase().includes(query);
        });

        if (fields.length === 0) continue;
        const enriched = { ...part, fields };
        if (!byGroup.has(part.group)) byGroup.set(part.group, []);
        byGroup.get(part.group).push(enriched);
        flatMatched.push(enriched);
      }

      if (byGroup.size === 0) {
        listHost.appendChild(el(doc, 'div', 'vb-empty', '没有匹配的部位或字段。'));
        return;
      }

      const navAllBtn = el(
        doc,
        'button',
        !uiState.selectedPartId ? 'vb-parts-nav-item vb-parts-nav-active' : 'vb-parts-nav-item',
        `全部匹配器官 (${flatMatched.length})`,
      );
      navAllBtn.type = 'button';
      navAllBtn.addEventListener('click', () => {
        uiState.selectedPartId = null;
        renderPartsList();
      });
      sidebarEl.appendChild(navAllBtn);

      for (const [groupName, groupParts] of byGroup) {
        sidebarEl.appendChild(el(doc, 'div', 'vb-group-heading', groupName));
        for (const part of groupParts) {
          const active = uiState.selectedPartId === part.id;
          const navBtn = el(doc, 'button', active ? 'vb-parts-nav-item vb-parts-nav-active' : 'vb-parts-nav-item');
          navBtn.type = 'button';
          const left = el(doc, 'span', 'vb-part-title-wrap');
          const dot = el(doc, 'span', 'vb-origin-dot');
          dot.style.background = part.frozen ? '#94a3b8' : (part.systemColor || getSystemInfo(part.systemId).color);
          left.append(dot, doc.createTextNode(part.label));
          navBtn.append(left, el(doc, 'span', 'vb-mono vb-section-sub', part.frozen ? '冻结' : String(part.fields.length)));
          navBtn.addEventListener('click', () => {
            uiState.selectedPartId = active ? null : part.id;
            uiState.expandedParts.add(part.id);
            renderPartsList();
          });
          sidebarEl.appendChild(navBtn);
        }
      }

      const defaultExpandAll = query.length > 0 || uiState.systemFilter !== 'all' || Boolean(uiState.selectedPartId) || flatMatched.length <= 6;
      for (const [groupName, groupParts] of byGroup) {
        const displayParts = uiState.selectedPartId
          ? groupParts.filter((p) => p.id === uiState.selectedPartId)
          : groupParts;
        if (displayParts.length === 0) continue;

        listHost.appendChild(el(doc, 'div', 'vb-group-heading', `${groupName} (${displayParts.length})`));
        for (const part of displayParts) {
          const isOpen = defaultExpandAll || uiState.expandedParts.has(part.id);
          const card = el(doc, 'div', 'vb-part-card');
          const headBtn = el(doc, 'button', 'vb-part-head');
          headBtn.type = 'button';

          const titleWrap = el(doc, 'div', 'vb-part-title-wrap');
          const sysDot = el(doc, 'span', 'vb-origin-dot');
          sysDot.style.background = part.frozen ? '#94a3b8' : (part.systemColor || getSystemInfo(part.systemId).color);
          titleWrap.append(sysDot, el(doc, 'span', 'vb-part-title', part.label));
          if (part.label !== part.id) {
            titleWrap.appendChild(el(doc, 'span', 'vb-part-id', part.id));
          }
          if (part.frozen) {
            titleWrap.appendChild(el(doc, 'span', 'vb-badge vb-frozen-badge', '已卸载 · 冻结历史'));
          } else if (part.hasChangedField) {
            titleWrap.appendChild(makeBadge(doc, '活跃', 'accent'));
          }
          if (part.sensitive) {
            titleWrap.appendChild(makeBadge(doc, '敏感', 'warn'));
          }
          for (const act of part.actionTypes.slice(0, 3)) {
            titleWrap.appendChild(makeBadge(doc, formatActionLabel(act)));
          }
          if (part.actionTypes.length > 3) {
            titleWrap.appendChild(makeBadge(doc, `+${part.actionTypes.length - 3}`));
          }

          const chevron = el(doc, 'span', 'vb-mono vb-section-sub', `${part.fields.length} 项 ${isOpen ? '▾' : '▸'}`);
          headBtn.append(titleWrap, chevron);
          headBtn.addEventListener('click', () => {
            if (uiState.expandedParts.has(part.id)) uiState.expandedParts.delete(part.id);
            else uiState.expandedParts.add(part.id);
            renderPartsList();
          });
          card.appendChild(headBtn);

          if (isOpen) {
            const partBody = el(doc, 'div', 'vb-part-body');
            if (part.description) {
              partBody.appendChild(el(doc, 'div', 'vb-section-sub', part.description));
            }

            const primaryFields = part.fields.filter((f) => f.role === 'stock' || f.role === 'signal');
            const fluxFields = part.fields.filter((f) => f.role === 'flux');
            const metaFields = part.fields.filter((f) => f.role === 'meta');
            let chartField = null;

            const onToggleChart = (nextKey) => {
              uiState.selectedChartKey = nextKey;
              renderPartsList();
            };

            if (primaryFields.length > 0) {
              const grid = el(doc, 'div', 'vb-field-grid');
              for (const f of primaryFields) {
                const { card: fc, chartCandidate } = renderFieldCard(part, f, timeline, onToggleChart);
                if (chartCandidate) chartField = chartCandidate;
                grid.appendChild(fc);
              }
              partBody.appendChild(grid);
            }

            if (fluxFields.length > 0) {
              if (primaryFields.length > 0) {
                partBody.appendChild(el(doc, 'div', 'vb-role-heading', `本轮通量 / 速率 (${fluxFields.length})`));
              }
              const fGrid = el(doc, 'div', 'vb-field-grid');
              for (const f of fluxFields) {
                const { card: fc, chartCandidate } = renderFieldCard(part, f, timeline, onToggleChart);
                if (chartCandidate) chartField = chartCandidate;
                fGrid.appendChild(fc);
              }
              partBody.appendChild(fGrid);
            }

            if (metaFields.length > 0) {
              const det = el(doc, 'details', 'vb-meta-details');
              det.open = primaryFields.length === 0 && fluxFields.length === 0;
              det.appendChild(el(doc, 'summary', '', `内部运行态与时间戳 (${metaFields.length} 项 · 无趋势曲线)`));
              const mGrid = el(doc, 'div', 'vb-field-grid');
              for (const f of metaFields) {
                const { card: fc } = renderFieldCard(part, f, timeline, onToggleChart);
                mGrid.appendChild(fc);
              }
              det.appendChild(mGrid);
              partBody.appendChild(det);
            }

            if (chartField) {
              partBody.appendChild(renderDetailChart(doc, {
                ...chartField.series,
                actions: overview.actions,
                unit: chartField.field.unit,
                label: `${part.label} · ${chartField.field.label}`,
                axisRange: chartField.field.axisRange,
                precision: chartField.field.precision,
              }));
            }
            card.appendChild(partBody);
          }

          listHost.appendChild(card);
        }
      }
    }

    searchInput.addEventListener('input', () => {
      uiState.searchQuery = searchInput.value;
      uiState.selectedPartId = null;
      renderPartsList();
    });
    changedBtn.addEventListener('click', () => {
      uiState.onlyChanged = !uiState.onlyChanged;
      changedBtn.classList.toggle('vb-btn-active', uiState.onlyChanged);
      renderPartsList();
    });
    sensBtn.addEventListener('click', () => {
      uiState.hideSensitive = !uiState.hideSensitive;
      sensBtn.classList.toggle('vb-btn-active', uiState.hideSensitive);
      sensBtn.textContent = uiState.hideSensitive ? '已隐藏敏感' : '显示敏感';
      renderPartsList();
    });

    filterBar.append(searchInput, changedBtn, sensBtn);
    wrapper.append(filterBar, masterWrap);
    renderPartsList();
    return wrapper;
  }

  function renderTimelineTab(overview, causal) {
    const frag = doc.createDocumentFragment();

    const actSec = el(doc, 'section', 'vb-section');
    const actHead = el(doc, 'div', 'vb-section-head');
    const actions = Array.isArray(overview.actions) ? overview.actions : [];
    actHead.appendChild(el(doc, 'h3', 'vb-section-title', `动作与因果变动流 (${actions.length})`));

    const statusFilter = el(doc, 'div', 'vb-actions-group');
    for (const [val, label] of [['all', '全部'], ['queued', '排队中'], ['applied', '已结算'], ['failed', '失败']]) {
      const btn = el(doc, 'button', uiState.actionStatusFilter === val ? 'vb-btn vb-btn-active' : 'vb-btn', label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        uiState.actionStatusFilter = val;
        renderBody();
      });
      statusFilter.appendChild(btn);
    }
    actHead.appendChild(statusFilter);
    actSec.appendChild(actHead);

    const visibleActions = uiState.actionStatusFilter === 'all'
      ? actions
      : actions.filter((a) => a.status === uiState.actionStatusFilter);

    if (visibleActions.length === 0) {
      actSec.appendChild(el(doc, 'div', 'vb-empty', '暂无匹配的动作记录。'));
    } else {
      const list = el(doc, 'div', 'vb-list');
      for (const act of visibleActions.slice(0, 40)) {
        const item = el(doc, 'div', 'vb-event-item');
        const top = el(doc, 'div', 'vb-event-top');
        const left = el(doc, 'div', 'vb-title-group');
        const variant = act.status === 'applied' ? 'ok' : act.status === 'failed' ? 'danger' : 'warn';
        left.append(
          makeBadge(doc, formatActionStatusZh(act.status), variant),
          el(doc, 'strong', '', formatActionLabel(act.type)),
        );
        const simLabel = act.appliedAtSimulatedSeconds !== null && act.appliedAtSimulatedSeconds !== undefined
          ? `结算 ${formatSimulatedClock(act.appliedAtSimulatedSeconds)}`
          : `生效 ${formatSimulatedClock(act.effectiveAt)}`;
        top.append(left, el(doc, 'span', 'vb-mono vb-section-sub', simLabel));
        item.appendChild(top);

        const deltas = causal.actionDeltas.get(act.id) ?? [];
        if (deltas.length > 0) {
          const dList = el(doc, 'div', 'vb-causal-deltas');
          for (const d of deltas) {
            const parts = formatCausalDeltaParts(d);
            const btn = el(doc, 'button', 'vb-delta-link');
            btn.type = 'button';
            btn.append(
              el(doc, 'span', 'vb-delta-link-label', parts.label),
              el(doc, 'span', 'vb-delta-link-val', parts.value),
            );
            btn.addEventListener('click', () => jumpToPart(d.partId));
            dList.appendChild(btn);
          }
          item.appendChild(dList);
        }

        const metaBits = [
          `入队 ${formatSimulatedClock(act.queuedAtSimulatedSeconds)}`,
          `现实 ${formatWallTime(act.appliedAtWallTimeMs ?? act.receivedAtWallTimeMs)}`,
        ];
        if (act.attempts > 0) metaBits.push(`重试 ${act.attempts}`);
        if (act.failedReason) metaBits.push(`原因 ${act.failedReason}`);
        if (act.lastError) metaBits.push(`错误 ${act.lastError}`);
        item.appendChild(el(doc, 'div', 'vb-section-sub', metaBits.join(' · ')));

        if (act.action) {
          const details = el(doc, 'details', 'vb-json-details');
          details.appendChild(el(doc, 'summary', '', `载荷明细 (${act.id.slice(0, 14)})`));
          details.appendChild(el(doc, 'pre', 'vb-json-pre', safeJsonStringify(act.action)));
          item.appendChild(details);
        }
        list.appendChild(item);
      }
      actSec.appendChild(list);
    }
    frag.appendChild(actSec);

    const notifSec = el(doc, 'section', 'vb-section');
    const pending = overview.notifications?.pending ?? [];
    const notifHistory = overview.notifications?.history ?? [];
    const notifHead = el(doc, 'div', 'vb-section-head');
    notifHead.append(
      el(doc, 'h3', 'vb-section-title', `通知流（待处理 ${pending.length} · 历史 ${notifHistory.length}）`),
    );
    notifSec.appendChild(notifHead);

    const combinedNotifs = [
      ...pending.map((n) => ({ ...n, status: 'pending' })),
      ...[...notifHistory].reverse(),
    ];
    if (combinedNotifs.length === 0) {
      notifSec.appendChild(el(doc, 'div', 'vb-empty', '暂无通知记录。'));
    } else {
      const list = el(doc, 'div', 'vb-list');
      for (const notif of combinedNotifs.slice(0, 40)) {
        const item = el(doc, 'div', 'vb-event-item');
        const top = el(doc, 'div', 'vb-event-top');
        const left = el(doc, 'div', 'vb-title-group');
        const variant = notif.status === 'pending' ? 'warn' : notif.status === 'inserted' ? 'ok' : 'accent';
        left.append(
          makeBadge(doc, notif.status ?? 'queued', variant),
          makeBadge(doc, notif.mode === 'wake' ? '唤醒提醒' : '背景感知'),
        );
        top.append(left, el(doc, 'span', 'vb-mono vb-section-sub', formatSimulatedClock(notif.createdAtSimulatedSeconds)));
        item.append(top, el(doc, 'div', 'vb-event-text', notif.text ?? ''));
        list.appendChild(item);
      }
      notifSec.appendChild(list);
    }
    frag.appendChild(notifSec);

    const histSec = el(doc, 'section', 'vb-section');
    const rawHistory = Array.isArray(overview.history) ? overview.history : [];
    const startIdx = Math.max(0, rawHistory.length - 25);
    const indexedEntries = rawHistory.slice(startIdx).map((entry, offset) => ({
      entry,
      idx: startIdx + offset,
    })).reverse();

    histSec.appendChild(el(doc, 'h3', 'vb-section-title', `状态提交日志 (最近 ${indexedEntries.length} 条)`));
    if (indexedEntries.length === 0) {
      histSec.appendChild(el(doc, 'div', 'vb-empty', '暂无状态历史日志。'));
    } else {
      const list = el(doc, 'div', 'vb-list');
      for (const { entry, idx } of indexedEntries) {
        const item = el(doc, 'div', 'vb-event-item');
        const top = el(doc, 'div', 'vb-event-top');
        const left = el(doc, 'div', 'vb-title-group');
        const reasonLabel = entry.reason === 'boot'
          ? '初始建档'
          : entry.reason === 'catch-up'
            ? '离线补算'
            : entry.reason === 'startup'
              ? '启动修正'
              : '常规心跳';
        const reasonVariant = entry.reason === 'catch-up' ? 'warn' : entry.reason === 'boot' ? 'accent' : '';
        left.append(
          makeBadge(doc, reasonLabel, reasonVariant),
          el(doc, 'span', 'vb-mono', formatSimulatedClock(entry.simulatedSeconds)),
        );
        if (Array.isArray(entry.actionIds) && entry.actionIds.length > 0) {
          left.appendChild(makeBadge(doc, `${entry.actionIds.length} 条动作`, 'ok'));
        }
        top.append(left, el(doc, 'span', 'vb-mono vb-section-sub', formatWallTime(entry.wallTimeMs)));
        item.appendChild(top);

        const fDeltas = (causal.frameDeltas.get(idx) ?? []).slice(0, 4);
        if (fDeltas.length > 0) {
          const dRow = el(doc, 'div', 'vb-delta-row');
          for (const d of fDeltas) {
            dRow.appendChild(makeBadge(doc, d.text));
          }
          item.appendChild(dRow);
        } else {
          const changedNames = Object.keys(entry.changedParts ?? {}).map((id) => resolveOrganDisplay(id).label);
          item.appendChild(el(
            doc,
            'div',
            'vb-section-sub',
            changedNames.length > 0 ? `变更器官: ${changedNames.join('、')}` : '无器官字段变化',
          ));
        }
        list.appendChild(item);
      }
      histSec.appendChild(list);
    }
    frag.appendChild(histSec);

    return frag;
  }

  function renderDependencyGraphPanel(overview) {
    const wrap = el(doc, 'div', 'vb-editorial-block');
    const graph = overview.graph ?? null;
    if (!graph || !graph.loaded) {
      wrap.appendChild(el(doc, 'div', 'vb-empty', '身体当前未加载运行模块，暂无可分析的器官依赖图。'));
      return wrap;
    }

    const summary = graph.summary ?? {};
    const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    const edges = graph.edges ?? {};
    const readEdges = Array.isArray(edges.reads) ? edges.reads : [];
    const transferEdges = Array.isArray(edges.transfers) ? edges.transfers : [];
    const additiveEdges = Array.isArray(edges.additive) ? edges.additive : [];
    const callEdges = Array.isArray(edges.calls) ? edges.calls : [];
    const probeEdges = Array.isArray(edges.probes) ? edges.probes : [];
    const diff = graph.diagnostics?.observedDiff ?? {};
    const driftCount = (
      (diff.timingMismatches?.length ?? 0)
      + (diff.undeclaredObservedReads?.length ?? 0)
      + (diff.declaredUnobservedReads?.length ?? 0)
      + (diff.undeclaredScans?.length ?? 0)
      + (diff.declaredUnobservedScans?.length ?? 0)
      + (diff.undeclaredFunctions?.length ?? 0)
      + (diff.declaredUnobservedFunctions?.length ?? 0)
    );

    const toolbar = el(doc, 'div', 'vb-graph-toolbar');
    toolbar.appendChild(el(doc, 'span', 'vb-graph-readonly-badge', '只读调试视图 · 不可写身体状态'));
    const searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'vb-input';
    searchInput.placeholder = '按器官 ID 或中文名过滤依赖节点…';
    searchInput.value = uiState.graphSearch;
    searchInput.dataset.vbGraphSearch = '1';
    searchInput.addEventListener('input', () => {
      uiState.graphSearch = searchInput.value;
      renderBody();
    });
    toolbar.appendChild(searchInput);
    wrap.appendChild(toolbar);

    const stats = el(doc, 'div', 'vb-graph-stats');
    const statItems = [
      ['挂载模块', String(summary.mountedNodeCount ?? 0)],
      ['reads 声明覆盖', `${summary.declaredReadsModuleCount ?? 0} / ${summary.mountedNodeCount ?? 0}`],
      ['已观测轮次', String(graph.generatedFrom?.observedRounds ?? 0)],
      ['读取 / 转移 / 贡献', `${readEdges.length} / ${transferEdges.length} / ${additiveEdges.length}`],
      ['闭环循环 (SCC)', String(summary.combinedCycleCount ?? 0)],
      ['已声明契约漂移', String(driftCount)],
    ];
    for (const [label, val] of statItems) {
      const card = el(doc, 'div', 'vb-graph-stat');
      card.append(
        el(doc, 'span', 'vb-graph-stat-label', label),
        el(doc, 'span', 'vb-graph-stat-val', val),
      );
      stats.appendChild(card);
    }
    wrap.appendChild(stats);

    const needle = uiState.graphSearch.trim().toLowerCase();
    const filteredNodes = nodes.filter((node) => {
      if (!needle) return true;
      const meta = resolveOrganDisplay(node.id);
      return node.id.toLowerCase().includes(needle) || meta.label.toLowerCase().includes(needle);
    });
    if (
      uiState.graphSelectedPart === null
      || !nodes.some((n) => n.id === uiState.graphSelectedPart)
    ) {
      uiState.graphSelectedPart = (nodes.find((n) => n.readsDeclared) ?? nodes[0])?.id ?? null;
    }

    const chipBar = el(doc, 'div', 'vb-graph-node-list');
    for (const node of filteredNodes) {
      const meta = resolveOrganDisplay(node.id);
      const isActive = node.id === uiState.graphSelectedPart;
      const btn = el(
        doc,
        'button',
        `vb-graph-node-chip${isActive ? ' vb-graph-node-chip-active' : ''}`,
        `${meta.label} (${node.id})`,
      );
      btn.type = 'button';
      if (!node.mounted) btn.appendChild(el(doc, 'span', 'vb-graph-pill', '未挂载'));
      else if (node.readsDeclared) btn.appendChild(el(doc, 'span', 'vb-graph-pill vb-graph-pill-req', 'reads'));
      if (node.sccId) btn.appendChild(el(doc, 'span', 'vb-graph-pill vb-graph-pill-warn', '闭环'));
      btn.addEventListener('click', () => {
        uiState.graphSelectedPart = node.id;
        renderBody();
      });
      chipBar.appendChild(btn);
    }
    wrap.appendChild(chipBar);

    const selected = nodes.find((n) => n.id === uiState.graphSelectedPart) ?? filteredNodes[0] ?? null;
    if (selected) {
      const selMeta = resolveOrganDisplay(selected.id);
      const detail = el(doc, 'div', 'vb-surface-panel');
      const detailHead = el(doc, 'div', 'vb-section-head');
      const titleGroup = el(doc, 'div', 'vb-graph-toolbar');
      titleGroup.append(
        el(doc, 'h4', 'vb-section-title', `${selMeta.label} · ${selected.id}`),
        el(doc, 'span', 'vb-graph-pill', selected.mounted ? `来源 ${selected.origin ?? 'unknown'}` : '外部未挂载引用'),
        el(doc, 'span', `vb-graph-pill${selected.readsDeclared ? ' vb-graph-pill-req' : ''}`, selected.readsDeclared ? '已声明 reads' : '未声明 reads'),
      );
      if (selected.sccId) {
        titleGroup.appendChild(el(doc, 'span', 'vb-graph-pill vb-graph-pill-warn', `观测闭环 ${selected.sccId}`));
      }
      detailHead.appendChild(titleGroup);
      if (selected.mounted) {
        const inspectBtn = el(doc, 'button', 'vb-graph-link-btn', '查看只读快照');
        inspectBtn.type = 'button';
        inspectBtn.addEventListener('click', () => jumpToPart(selected.id));
        detailHead.appendChild(inspectBtn);
      }
      detail.appendChild(detailHead);

      const focusPartBtn = (partId) => {
        const btn = el(doc, 'button', 'vb-graph-link-btn', `${resolveOrganDisplay(partId).label} (${partId})`);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          uiState.graphSelectedPart = partId;
          renderBody();
        });
        return btn;
      };

      const sourceBadgeText = (src) => (src === 'both' ? '契约+观测' : src === 'declared' ? '仅契约' : '仅观测');
      const columns = el(doc, 'div', 'vb-graph-columns');

      // Upstream dependencies pane
      const depPane = el(doc, 'div', 'vb-graph-pane');
      depPane.appendChild(el(doc, 'h4', 'vb-section-title', `上游依赖 (${selected.dependencies?.length ?? 0} 器官)`));
      const depList = el(doc, 'div', 'vb-graph-edge-list');
      const incomingReads = readEdges.filter((e) => e.fromPart === selected.id);
      const incomingTransfers = transferEdges.filter((e) => e.toPart === selected.id);
      const incomingAdditive = additiveEdges.filter((e) => e.toPart === selected.id);
      const outgoingCalls = callEdges.filter((e) => e.fromPart === selected.id);
      const outgoingProbes = probeEdges.filter((e) => e.fromPart === selected.id);

      for (const e of incomingReads) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.toPart),
          el(doc, 'span', 'vb-code', `.${e.toField}`),
          el(doc, 'span', 'vb-graph-pill', e.timing === 'last-published' ? '上轮发布' : '轮初'),
          el(doc, 'span', `vb-graph-pill${e.required ? ' vb-graph-pill-req' : ''}`, e.required ? '必选' : '可选'),
          el(doc, 'span', `vb-graph-pill${e.source === 'observed' && selected.readsDeclared ? ' vb-graph-pill-warn' : ''}`, sourceBadgeText(e.source)),
        );
        depList.appendChild(row);
      }
      for (const e of incomingTransfers) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.fromPart),
          el(doc, 'span', 'vb-code', `.${e.fromField} → .${e.toField}`),
          el(doc, 'span', 'vb-graph-pill', `转移 (${e.unit ?? '1'})`),
        );
        depList.appendChild(row);
      }
      for (const e of incomingAdditive) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.fromPart),
          el(doc, 'span', 'vb-code', `+→ .${e.toField}`),
          el(doc, 'span', 'vb-graph-pill', `累加贡献 (${e.unit ?? '1'})`),
        );
        depList.appendChild(row);
      }
      for (const e of outgoingCalls) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.toPart),
          el(doc, 'span', 'vb-code', e.targetField ? `${e.name} → .${e.targetField}` : `${e.name}()`),
          el(doc, 'span', 'vb-graph-pill', e.kind === 'inject' ? '注入' : '调用'),
        );
        depList.appendChild(row);
      }
      for (const e of outgoingProbes) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(focusPartBtn(e.toPart), el(doc, 'span', 'vb-graph-pill', '仅存在性探测'));
        depList.appendChild(row);
      }
      if (depList.children.length === 0) {
        depList.appendChild(el(doc, 'div', 'vb-section-sub', '无已记录上游依赖'));
      }
      depPane.appendChild(depList);

      // Downstream consumers pane
      const consPane = el(doc, 'div', 'vb-graph-pane');
      consPane.appendChild(el(doc, 'h4', 'vb-section-title', `下游消费者 (${selected.consumers?.length ?? 0} 器官)`));
      const consList = el(doc, 'div', 'vb-graph-edge-list');
      const outgoingReads = readEdges.filter((e) => e.toPart === selected.id);
      const outgoingTransfers = transferEdges.filter((e) => e.fromPart === selected.id);
      const outgoingAdditive = additiveEdges.filter((e) => e.fromPart === selected.id);
      const incomingCalls = callEdges.filter((e) => e.toPart === selected.id);
      const incomingProbes = probeEdges.filter((e) => e.toPart === selected.id);

      for (const e of outgoingReads) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.fromPart),
          el(doc, 'span', 'vb-code', `读 .${e.toField}`),
          el(doc, 'span', 'vb-graph-pill', e.timing === 'last-published' ? '上轮发布' : '轮初'),
          el(doc, 'span', `vb-graph-pill${e.required ? ' vb-graph-pill-req' : ''}`, e.required ? '必选' : '可选'),
          el(doc, 'span', 'vb-graph-pill', sourceBadgeText(e.source)),
        );
        consList.appendChild(row);
      }
      for (const e of outgoingTransfers) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.toPart),
          el(doc, 'span', 'vb-code', `.${e.fromField} → .${e.toField}`),
          el(doc, 'span', 'vb-graph-pill', `转移 (${e.unit ?? '1'})`),
        );
        consList.appendChild(row);
      }
      for (const e of outgoingAdditive) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.toPart),
          el(doc, 'span', 'vb-code', `+→ .${e.toField}`),
          el(doc, 'span', 'vb-graph-pill', `累加贡献 (${e.unit ?? '1'})`),
        );
        consList.appendChild(row);
      }
      for (const e of incomingCalls) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          focusPartBtn(e.fromPart),
          el(doc, 'span', 'vb-code', e.targetField ? `${e.name} ← .${e.targetField}` : `调用 .${e.name}()`),
          el(doc, 'span', 'vb-graph-pill', e.kind === 'inject' ? '注入' : '调用'),
        );
        consList.appendChild(row);
      }
      for (const e of incomingProbes) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(focusPartBtn(e.fromPart), el(doc, 'span', 'vb-graph-pill', '探测是否存在'));
        consList.appendChild(row);
      }
      if (consList.children.length === 0) {
        consList.appendChild(el(doc, 'div', 'vb-section-sub', '无已记录下游消费者'));
      }
      consPane.appendChild(consList);

      columns.append(depPane, consPane);
      detail.appendChild(columns);
      wrap.appendChild(detail);
    }

    // Strongly connected cycles panel
    const cyclePanel = el(doc, 'div', 'vb-surface-panel');
    cyclePanel.appendChild(el(doc, 'h4', 'vb-section-title', '强连通循环 (SCC)'));
    const combinedCycles = graph.cycles?.combined ?? [];
    const declaredCycles = graph.cycles?.declared ?? [];
    cyclePanel.appendChild(el(
      doc,
      'div',
      'vb-section-sub',
      `声明契约闭环 ${declaredCycles.length} 组 · 契约+观测联合闭环 ${combinedCycles.length} 组（含每分钟轮初反馈环）`,
    ));
    if (combinedCycles.length === 0) {
      cyclePanel.appendChild(el(doc, 'div', 'vb-section-sub', '当前未发现跨模块强连通循环'));
    } else {
      for (const scc of combinedCycles) {
        const row = el(doc, 'div', 'vb-graph-edge-row');
        row.append(
          el(doc, 'span', 'vb-graph-pill vb-graph-pill-warn', `${scc.id} (${scc.size} 部位 / ${scc.edgeCount} 边)`),
        );
        for (const member of scc.members) {
          const btn = el(doc, 'button', 'vb-graph-link-btn', `${resolveOrganDisplay(member).label}`);
          btn.type = 'button';
          btn.addEventListener('click', () => {
            uiState.graphSelectedPart = member;
            renderBody();
          });
          row.appendChild(btn);
        }
        cyclePanel.appendChild(row);
      }
    }
    wrap.appendChild(cyclePanel);

    // Observed vs declared contract diagnostics panel
    const diagPanel = el(doc, 'div', 'vb-surface-panel');
    diagPanel.appendChild(el(doc, 'h4', 'vb-section-title', '实际观测与声明差异诊断'));
    if (!diff.available) {
      diagPanel.appendChild(el(doc, 'div', 'vb-section-sub', '尚未产生已提交心跳观测；运行 1 轮心跳后将比对实际读取与声明差异。'));
    } else {
      diagPanel.appendChild(el(
        doc,
        'div',
        'vb-section-sub',
        `已比对 ${diff.observedRounds} 轮已提交心跳：时效错配 ${diff.timingMismatches?.length ?? 0}，未声明读取 ${diff.undeclaredObservedReads?.length ?? 0}，声明未观测 ${diff.declaredUnobservedReads?.length ?? 0}，仅存在性探测 ${diff.partProbes?.length ?? 0}`,
      ));
      const diagList = el(doc, 'div', 'vb-graph-edge-list');
      for (const item of diff.timingMismatches ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `时效错配：${item.partId} → ${item.toPart}.${item.toField}（声明 ${item.declaredTiming} / 实测 ${item.observedTiming}）`));
      }
      for (const item of diff.undeclaredObservedReads ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `未声明读取：${item.partId} → ${item.toPart}.${item.toField}（${item.timing}）`));
      }
      for (const item of diff.declaredUnobservedReads ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `声明未触发：${item.partId} → ${item.toPart}.${item.toField}（${item.required ? '必选' : '可选'}）`));
      }
      for (const partId of diff.undeclaredScans ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `未声明全快照扫描：${partId}`));
      }
      for (const partId of diff.declaredUnobservedScans ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `声明全扫描未触发：${partId}`));
      }
      for (const item of diff.undeclaredFunctions ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `未声明调用：${item.partId} → ${item.name}()`));
      }
      for (const item of diff.declaredUnobservedFunctions ?? []) {
        diagList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `声明调用未观测：${item.partId} → ${item.name}()`));
      }
      if (diagList.children.length === 0) {
        diagList.appendChild(el(doc, 'div', 'vb-section-sub', '已声明 reads 模块在本运行窗口内未发现契约漂移'));
      }
      diagPanel.appendChild(diagList);

      const undeclaredObs = diff.undeclaredModuleObservedReads ?? [];
      if (undeclaredObs.length > 0) {
        const toggleBtn = el(
          doc,
          'button',
          'vb-graph-link-btn',
          uiState.graphShowUndeclaredObserved
            ? `收起未声明模块观测读取 (${undeclaredObs.length})`
            : `查看未声明 reads 模块观测到的跨部位读取 (${undeclaredObs.length})`,
        );
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', () => {
          uiState.graphShowUndeclaredObserved = !uiState.graphShowUndeclaredObserved;
          renderBody();
        });
        diagPanel.appendChild(toggleBtn);
        if (uiState.graphShowUndeclaredObserved) {
          const uList = el(doc, 'div', 'vb-graph-edge-list');
          for (const item of undeclaredObs.slice(0, 60)) {
            uList.appendChild(el(doc, 'div', 'vb-graph-edge-row', `${item.partId} → ${item.toPart}.${item.toField}（${item.timing}）`));
          }
          if (undeclaredObs.length > 60) {
            uList.appendChild(el(doc, 'div', 'vb-section-sub', `仅展示前 60 条，共 ${undeclaredObs.length} 条`));
          }
          diagPanel.appendChild(uList);
        }
      }
    }
    wrap.appendChild(diagPanel);
    return wrap;
  }

  function renderFlowsTab(overview) {
    const sec = el(doc, 'section', 'vb-section');
    const head = el(doc, 'div', 'vb-section-head');
    const isGraphView = uiState.flowsView === 'graph';
    head.append(
      el(doc, 'h3', 'vb-section-title', isGraphView ? '器官依赖图与契约诊断' : '器官间守恒转移拓扑'),
      el(
        doc,
        'span',
        'vb-section-sub',
        isGraphView
          ? '基于模块契约与已提交观测聚合 · 纯只读定位依赖、消费者与闭环'
          : '由 schema.transfers 自动推导 · 点击节点直达对应器官',
      ),
    );
    const switcher = el(doc, 'div', 'vb-admin-subtabs');
    for (const [key, label] of [
      ['transfers', '守恒转移'],
      ['graph', '依赖图与诊断'],
    ]) {
      const btn = el(
        doc,
        'button',
        `vb-admin-subtab${uiState.flowsView === key ? ' vb-admin-subtab-active' : ''}`,
        label,
      );
      btn.type = 'button';
      btn.dataset.vbFlowsView = key;
      btn.addEventListener('click', () => {
        uiState.flowsView = key;
        renderBody();
      });
      switcher.appendChild(btn);
    }
    head.appendChild(switcher);
    sec.appendChild(head);

    if (isGraphView) {
      sec.appendChild(renderDependencyGraphPanel(overview));
      return sec;
    }

    const flowProps = {
      transfers: overview.schema?.transfers ?? [],
      state: overview.state,
      onSelectPart(partId) {
        jumpToPart(partId);
      },
    };
    const wideFlows = el(doc, 'div', 'vb-wide-only');
    wideFlows.appendChild(renderTransferGraph(doc, flowProps));
    const narrowFlows = el(doc, 'div', 'vb-narrow-only');
    narrowFlows.appendChild(renderCompactTransferList(doc, flowProps));
    sec.append(wideFlows, narrowFlows);
    return sec;
  }

  function renderBody() {
    const activeEl = doc.activeElement;
    const restoreSearch = activeEl?.dataset?.vbSearch === '1'
      ? { selector: 'input[data-vb-search="1"]', start: activeEl.selectionStart, end: activeEl.selectionEnd }
      : activeEl?.dataset?.vbGraphSearch === '1'
        ? { selector: 'input[data-vb-graph-search="1"]', start: activeEl.selectionStart, end: activeEl.selectionEnd }
        : null;

    bodyEl.replaceChildren();
    bodyEl.appendChild(renderBanners());
    const overview = uiState.overview;
    if (!overview) {
      if (!uiState.error) {
        bodyEl.appendChild(el(doc, 'div', 'vb-empty', '正在连接虚拟身体视图服务…'));
      }
      return;
    }

    const timeline = buildHistoryTimeline(overview.history, overview.state);
    const partsCatalog = buildPartsCatalog(overview.schema, overview.state, timeline, {
      hideSensitive: uiState.hideSensitive,
      includeFrozen: true,
      retiredParts: overview.retiredParts,
    });
    const causal = buildCausalEvents(overview.actions, overview.history, overview.schema);

    if (uiState.activeTab === 'overview') {
      bodyEl.appendChild(renderOverviewTab(overview, timeline, partsCatalog, causal));
    } else if (uiState.activeTab === 'mounting') {
      bodyEl.appendChild(renderMountingTab(overview));
    } else if (uiState.activeTab === 'parts') {
      bodyEl.appendChild(renderPartsTab(overview, timeline, partsCatalog));
      if (restoreSearch) {
        const nextInput = bodyEl.querySelector('input[data-vb-search="1"]');
        if (nextInput) {
          nextInput.focus();
          if (typeof restoreSearch.start === 'number' && typeof restoreSearch.end === 'number') {
            nextInput.setSelectionRange(restoreSearch.start, restoreSearch.end);
          }
        }
      }
    } else if (uiState.activeTab === 'timeline') {
      bodyEl.appendChild(renderTimelineTab(overview, causal));
    } else if (uiState.activeTab === 'flows') {
      bodyEl.appendChild(renderFlowsTab(overview));
      if (restoreSearch && restoreSearch.selector === 'input[data-vb-graph-search="1"]') {
        const nextInput = bodyEl.querySelector(restoreSearch.selector);
        if (nextInput) {
          nextInput.focus();
          if (typeof restoreSearch.start === 'number' && typeof restoreSearch.end === 'number') {
            nextInput.setSelectionRange(restoreSearch.start, restoreSearch.end);
          }
        }
      }
    }
  }

  function renderFooter() {
    footerEl.replaceChildren();
    const modeNote = uiState.overview?.editable
      ? '虚拟生理观测与受控配置 · 保留原始单位 · 非医疗诊断'
      : '只读虚拟生理观测 · 保留原始单位 · 非医疗诊断';
    footerEl.appendChild(el(doc, 'span', '', modeNote));
    const updated = uiState.overview?.serverTimeMs
      ? `更新于 ${formatWallTime(uiState.overview.serverTimeMs)}`
      : '';
    footerEl.appendChild(el(doc, 'span', 'vb-mono', updated));
  }

  function renderAll() {
    renderHeader();
    renderTabs();
    renderBody();
    renderFooter();
  }

  renderAll();
  refresh({ forceRender: true });

  return {
    refresh,
    updateHostOptions(nextOptions = {}) {
      if (destroyed) return;
      const prevSessionId = options.sessionId;
      const prevVisible = options.visible;
      options = { ...options, ...nextOptions };
      syncRootAttributes();

      if (nextOptions.hideSensitive !== undefined) {
        uiState.hideSensitive = Boolean(nextOptions.hideSensitive);
      }

      if (options.sessionId !== prevSessionId) {
        uiState.selectedBodyId = null;
        resetDraftsForBodyChange();
        uiState.lastFingerprint = null;
        refresh({ forceRender: true });
        return;
      }

      if (options.visible && !prevVisible) {
        refresh({ forceRender: true });
      } else if (!options.visible) {
        clearPoll();
      }
    },
    destroy() {
      destroyed = true;
      clearPoll();
      inFlightController?.abort();
      container.replaceChildren();
    },
  };
}
