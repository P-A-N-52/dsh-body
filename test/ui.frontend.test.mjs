import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { startGateway } from '../gateway.js';
import { readManifest } from '../gateway/config.js';
import { createBodyViewService } from '../gateway/view-service.js';
import { createBodyFacade } from '../multibody.js';
import { makeTempDir } from '../test-support/harness.mjs';
import { buildClientBundle } from '../tools/build-client.mjs';
import { mountBodyMonitor } from '../ui/core/app.js';
import { renderBodyRegionMap, summarizeBodyRegions } from '../ui/core/body-map.js';
import { countWornClothingItems, inferFieldRole } from '../ui/core/catalog.js';
import {
  alignActionsToWindow,
  buildCausalEvents,
  buildHistoryTimeline,
  buildPartsCatalog,
  collectSensations,
  collectVitalCards,
  formatFieldValue,
} from '../ui/core/format.js';
import { CORE_CSS } from '../ui/core/styles.js';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('timeline reconstruction avoids reverse-backfill on truncated logs and preserves catch-up markers', () => {
  const truncatedHistory = [
    {
      simulatedSeconds: 600,
      wallTimeMs: 1000,
      reason: 'heartbeat',
      actionIds: [],
      changedParts: { fluid: { volumeMl: 3500 } },
    },
    {
      simulatedSeconds: 660,
      wallTimeMs: 2000,
      reason: 'catch-up',
      actionIds: ['act-1'],
      changedParts: { fluid: { volumeMl: 3400 }, bladder: { volumeMl: 220 } },
    },
  ];
  const currentState = {
    simulatedSeconds: 720,
    parts: {
      fluid: { volumeMl: 3380, staticConstant: 42 },
      bladder: { volumeMl: 240 },
    },
  };

  const timeline = buildHistoryTimeline(truncatedHistory, currentState);
  assert.equal(timeline.hasBootBaseline, false);

  // bladder.volumeMl first changed at index 1 -> index 0 must stay null (no reverse backfill!)
  const bladderSeries = timeline.extractSeries('bladder', 'volumeMl');
  assert.equal(bladderSeries.hasUnknownBaseline, true);
  assert.equal(bladderSeries.hasCatchUp, true);
  assert.deepEqual(
    bladderSeries.points.map((p) => [p.simulatedSeconds, p.value, p.reason]),
    [
      [600, null, 'heartbeat'],
      [660, 220, 'catch-up'],
      [720, 240, 'current'],
    ],
  );

  // staticConstant never changed in window -> constant fill from current snapshot is valid
  const constSeries = timeline.extractSeries('fluid', 'staticConstant');
  assert.equal(constSeries.hasUnknownBaseline, false);
  assert.deepEqual(
    constSeries.points.map((p) => p.value),
    [42, 42, 42],
  );

  const aligned = alignActionsToWindow([
    { id: 'old', type: 'drink', status: 'applied', appliedAtSimulatedSeconds: 120 },
    { id: 'in-win', type: 'void', status: 'applied', appliedAtSimulatedSeconds: 660 },
    { id: 'queued', type: 'drink', status: 'queued', effectiveAt: 720 },
  ], 600, 720);
  assert.deepEqual(aligned.map((a) => a.id), ['in-win', 'queued']);
});

test('Core UI self-describing catalog adapts to heterogeneous non-human scripts and display metadata', () => {
  const schema = {
    schemaVersion: 1,
    bodyId: 'dragon',
    active: true,
    loaded: true,
    modules: [
      {
        id: 'essenceReserve',
        actionTypes: ['channel_essence'],
        display: { label: '魔力源池', group: '异构性状', order: 1 },
        fields: {
          reserve: {
            unit: 'essence-unit',
            mode: 'absolute',
            transferOut: ['dragonWings.stamina'],
            display: { label: '魔力存量', axisRange: [0, 100] },
          },
          unmeasured: { unit: 'pct', mode: 'absolute' },
        },
      },
      {
        id: 'dragonWings',
        actionTypes: ['strain_wings'],
        fields: {
          stamina: { unit: 'essence-unit', mode: 'absolute', transferIn: ['essenceReserve.reserve'] },
          spread: { unit: 'flag', mode: 'absolute' },
        },
      },
      {
        id: 'intimateExt',
        actionTypes: ['intimate_act'],
        nsfwActionCategories: { nsfwSexual: ['intimate_act'] },
        fields: {
          arousalMm: { unit: 'mm', mode: 'absolute' },
        },
      },
    ],
    transfers: [
      { fromPart: 'essenceReserve', fromField: 'reserve', toPart: 'dragonWings', toField: 'stamina', unit: 'essence-unit' },
    ],
  };
  const state = {
    simulatedSeconds: 180,
    parts: {
      essenceReserve: { reserve: 72.5, unmeasured: null },
      dragonWings: { stamina: 40, spread: true },
      intimateExt: { arousalMm: 18 },
      interoception: {
        sensations: {
          'dragonWings.wingAche': { intensityMm: 62, level: 'moderate', label: '翼肌酸胀' },
        },
      },
    },
  };

  const timeline = buildHistoryTimeline([], state);
  const sensations = collectSensations(schema, state);
  assert.equal(sensations.length, 2);
  assert.equal(sensations[0].key, 'dragonWings.wingAche');
  assert.equal(sensations[0].intensityMm, 62);
  assert.equal(sensations[1].key, 'intimateExt.arousalMm');

  const visibleAll = buildPartsCatalog(schema, state, timeline, { hideSensitive: false });
  assert.equal(visibleAll.length, 3);
  const essence = visibleAll.find((p) => p.id === 'essenceReserve');
  assert.equal(essence.label, '魔力源池');
  assert.equal(essence.group, '异构性状');
  const unmeasuredField = essence.fields.find((f) => f.name === 'unmeasured');
  assert.equal(unmeasuredField.kind, 'null');
  assert.equal(formatFieldValue(unmeasuredField.value), '—');

  const hiddenSensitive = buildPartsCatalog(schema, state, timeline, { hideSensitive: true });
  assert.equal(hiddenSensitive.some((p) => p.id === 'intimateExt'), false);
});

test('CORE_CSS avoids self-referential custom property cycles in DSH theme mapping', () => {
  assert.equal(/--vb-bg\s*:\s*var\([^)]*--vb-bg/.test(CORE_CSS), false);
  assert.equal(/--vb-text\s*:\s*var\([^)]*--vb-text/.test(CORE_CSS), false);
});

test('pre-built lib/client.js matches build-client.mjs output and registers DSH slots cleanly', () => {
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.engines?.dsh, undefined);
  assert.equal(pkg.peerDependencies, undefined);

  const built = buildClientBundle();
  const committed = readFileSync(resolve(repoRoot, 'lib/client.js'), 'utf8');
  assert.equal(committed, built, 'lib/client.js is out of date; run `npm run build:client`');

  const injectedStyles = [];
  const registrations = [];
  const fakeDocument = {
    body: { hasAttribute: () => false },
    head: {
      querySelector: () => null,
      appendChild(tag) {
        injectedStyles.push(tag);
      },
    },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), dataset: {}, textContent: '' };
    },
  };

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(reg) {
          registrations.push(reg);
        },
      },
    },
    document: fakeDocument,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.runInNewContext(committed, sandbox, { filename: 'lib/client.js' });

  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id, pkg.name);
  assert.equal(typeof registrations[0].factory, 'function');

  const requiredIds = [];
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useRef: (init) => ({ current: init }),
    useEffect: () => {},
    useCallback: (fn) => fn,
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };

  const plugin = registrations[0].factory((id) => {
    requiredIds.push(id);
    if (id === 'react') return fakeReact;
    throw new Error(`Unexpected require(${id})`);
  });

  assert.deepEqual(requiredIds, ['react']);
  assert.equal(injectedStyles.length, 1);
  assert.equal(injectedStyles[0].dataset.plugin, 'dsh-body');
  assert.equal(injectedStyles[0].dataset.pluginCss, 'dsh-body/core.css');
  assert.equal(plugin.name, 'dsh-body');
  assert.deepEqual([...plugin.inject], ['slots', 'connection', 'sidebarRight', 'sidebarRightTabs']);

  const registeredTabs = [];
  const registeredSlots = [];
  const openedTabs = [];
  const fakeCtx = {
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
    sidebarRight: {
      openTabIn(sessionId, kind) {
        openedTabs.push({ method: 'openTabIn', sessionId, kind });
      },
      openTab(kind) {
        openedTabs.push({ method: 'openTab', kind });
      },
    },
    sidebarRightTabs: {
      register(def) {
        registeredTabs.push(def);
        return () => {};
      },
    },
    slots: {
      inject(slotName, fn) {
        return fn();
      },
      register(meta, component) {
        registeredSlots.push({ meta, component });
        return () => {};
      },
    },
    effect(fn) {
      return fn();
    },
  };

  plugin.apply(fakeCtx);
  assert.equal(registeredTabs.length, 1);
  assert.equal(registeredTabs[0].id, 'dsh-body');
  assert.equal(registeredTabs[0].kind, 'dsh-body');
  assert.deepEqual(
    registeredSlots.map((s) => `${s.meta.name}:${s.meta.key ?? s.meta.id}`),
    [
      'sidebar.right.pane.tab:dsh-body',
      'sidebar.right.pane.tab.title:dsh-body',
      'conversation.session.header.utilities:dsh-body-entry',
    ],
  );

  // Trigger header button click and confirm openTabIn is invoked with sessionId
  const headerEntry = registeredSlots.find((s) => s.meta.id === 'dsh-body-entry');
  const buttonVNode = headerEntry.component({ sessionId: 'sess-42' });
  buttonVNode.props.onClick();
  assert.deepEqual(openedTabs, [{ method: 'openTabIn', sessionId: 'sess-42', kind: 'dsh-body' }]);
});

function createMiniDom() {
  class MiniNode {
    constructor(doc, tag, ns = null) {
      this.ownerDocument = doc;
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns;
      this.className = '';
      this.dataset = {};
      this.style = {};
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.type = '';
      this.disabled = false;
      this.selected = false;
      this.title = '';
      this.placeholder = '';
      this.classList = {
        toggle: (cls, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const shouldAdd = force === undefined ? !set.has(cls) : Boolean(force);
          if (shouldAdd) set.add(cls);
          else set.delete(cls);
          this.className = [...set].join(' ');
        },
        add: (cls) => this.classList.toggle(cls, true),
        contains: (cls) => this.className.split(/\s+/).includes(cls),
      };
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? '');
    }

    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }

    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }

    appendChild(child) {
      if (child.tagName === '#FRAGMENT') {
        for (const nested of child.children) this.children.push(nested);
        child.children = [];
      } else {
        this.children.push(child);
      }
      return child;
    }

    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }

    replaceChildren(...nodes) {
      this.children = [];
      this._textContent = '';
      for (const n of nodes) this.appendChild(n);
    }

    addEventListener(event, handler) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(handler);
    }

    dispatch(event) {
      for (const fn of this.listeners.get(event) ?? []) fn({ target: this });
    }

    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const c of this.children) {
        if (typeof c.findAll === 'function') c.findAll(predicate, out);
      }
      return out;
    }

    querySelector(selector) {
      if (selector.startsWith('style[data-plugin-css=')) {
        const expected = JSON.parse(selector.slice('style[data-plugin-css='.length, -1));
        return this.findAll((n) => n.tagName === 'STYLE' && n.dataset.pluginCss === expected)[0] ?? null;
      }
      if (selector === 'input[data-vb-search="1"]') {
        return this.findAll((n) => n.tagName === 'INPUT' && n.dataset.vbSearch === '1')[0] ?? null;
      }
      if (selector === 'input[data-vb-graph-search="1"]') {
        return this.findAll((n) => n.tagName === 'INPUT' && n.dataset.vbGraphSearch === '1')[0] ?? null;
      }
      return null;
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    setSelectionRange() {}
  }

  const doc = {
    activeElement: null,
    head: null,
    createElement(tag) {
      return new MiniNode(doc, tag);
    },
    createElementNS(ns, tag) {
      return new MiniNode(doc, tag, ns);
    },
    createDocumentFragment() {
      return new MiniNode(doc, '#fragment');
    },
    createTextNode(text) {
      const node = new MiniNode(doc, '#text');
      node._textContent = String(text);
      return node;
    },
  };
  doc.head = new MiniNode(doc, 'head');
  const container = new MiniNode(doc, 'div');
  return { doc, container };
}

test('mountBodyMonitor renders real 46-part adult body across all 5 tabs including mounting topology and organ chips', async (t) => {
  const dir = makeTempDir();
  const gw = startGateway({
    bodyId: 'adult-46',
    host: { platform: 'dsh', label: 'DSH' },
    statePath: join(dir, 'body-state.json'),
    port: 0,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  t.after(async () => {
    await gw.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  await gw.ready;
  await gw.bindSession('sess-adult-1');
  gw.submitAction({ id: 'drink-smoke', type: 'drink', sessionId: 'sess-adult-1', volumeMl: 300 });
  await gw.tick();
  await gw.tick();

  const facade = createBodyFacade({
    entries: [{ id: 'adult-46', gateway: gw }],
    defaultId: 'adult-46',
    sessions: { 'sess-adult-*': 'adult-46' },
  });
  const viewService = createBodyViewService(facade, {
    host: { platform: 'dsh', label: 'DSH' },
  });
  const { container } = createMiniDom();

  const controller = mountBodyMonitor(container, {
    transport: viewService,
    hostOptions: {
      hostKind: 'dsh',
      sessionId: 'sess-adult-1',
      colorScheme: 'dark',
      visible: false, // disable polling timer during unit test
    },
  });
  t.after(() => controller.destroy());

  await controller.refresh();

  const root = container.children[0];
  assert.equal(root.dataset.colorScheme, 'dark');
  assert.equal(root.classList.contains('vb-host-dsh'), true);

  // Overview tab shows mounting breadcrumb strip, vital cards, Chinese primary sensations and system partition cards
  const mountStrip = root.findAll((n) => n.className === 'vb-mount-strip');
  assert.equal(mountStrip.length, 1);
  assert.match(mountStrip[0].textContent, /DSH/);
  assert.match(mountStrip[0].textContent, /adult-46/);
  assert.match(mountStrip[0].textContent, /75 kg/);
  const vitalCards = root.findAll((n) => n.classList.contains('vb-vital-card'));
  assert.equal(vitalCards.length >= 6, true);
  assert.match(root.textContent, /核心体温/);
  const systemCards = root.findAll((n) => n.className === 'vb-system-card');
  assert.equal(systemCards.length >= 7, true);
  assert.match(root.textContent, /消化系统/);
  const sensationItems = root.findAll((n) => n.className === 'vb-sensation-item');
  assert.equal(sensationItems.length > 0, true);
  sensationItems[0].dispatch('click');
  assert.equal(root.findAll((n) => n.className === 'vb-chart-box').length, 1);

  // Body region map is mounted on overview with accessible SVG hotspots and filters sensations
  const bodyMapBox = root.findAll((n) => n.className === 'vb-body-map-box');
  assert.equal(bodyMapBox.length, 1);
  assert.equal(bodyMapBox[0].findAll((n) => n.className === 'vb-body-map-svg').length, 1);
  const hotspots = bodyMapBox[0].findAll((n) => n.getAttribute?.('role') === 'button');
  assert.ok(hotspots.length >= 3);
  assert.equal(hotspots[0].getAttribute('tabindex'), '0');
  const regionPills = bodyMapBox[0].findAll((n) => n.classList?.contains('vb-pill'));
  const abdomenPill = regionPills.find((n) => n.textContent.startsWith('胃肠'));
  assert.ok(abdomenPill, 'abdomen region pill must be rendered');
  abdomenPill.dispatch('click');
  assert.match(root.textContent, /重置全身/);
  assert.match(root.textContent, /主观体感 · 胃肠/);
  const resetBtn = root.findAll((n) => n.textContent === '重置全身')[0];
  resetBtn.dispatch('click');
  assert.match(root.textContent, /主观体感 · 活跃/);

  // Switch to Mounting & Config tab (tab index 1) and verify 4-column SVG topology, read-only config + 46 organ chips
  const tabs = root.findAll((n) => n.classList.contains('vb-tab'));
  assert.equal(tabs.length, 5);
  tabs[1].dispatch('click');
  const mountSvgs = root.findAll((n) => n.tagName === 'SVG');
  assert.equal(mountSvgs.length, 1);
  assert.match(root.textContent, /当前身体配置/);
  assert.match(root.textContent, /75 kg \/ 170 cm/);
  assert.match(root.textContent, /sess-adult-1/);
  assert.match(root.textContent, /sess-adult-\*/);
  const organChips = root.findAll((n) => n.className === 'vb-organ-chip');
  const expectedPartCount = readManifest(join(repoRoot, 'body-modules.json')).scripts.length;
  assert.equal(organChips.length, expectedPartCount);
  // Click an organ chip -> navigates to Parts tab filtered to that organ
  organChips[0].dispatch('click');
  assert.equal(root.findAll((n) => n.classList.contains('vb-tab-active'))[0].textContent, '部位');

  // Parts tab filter for stomach (works with both Chinese and English ID)
  const searchInput = root.querySelector('input[data-vb-search="1"]');
  assert.ok(searchInput);
  searchInput.value = 'stomach';
  searchInput.dispatch('input');
  const matchedParts = root.findAll((n) => n.className === 'vb-part-card');
  assert.equal(matchedParts.length >= 1, true);

  // Switch to Timeline tab (tab index 3) and confirm applied drink action appears in Chinese
  tabs[3].dispatch('click');
  assert.match(root.textContent, /喝水/);
  assert.match(root.textContent, /已结算/);

  // Switch to Flows tab (tab index 4) and confirm 19 transfer edges render into SVG + table, then click a node
  tabs[4].dispatch('click');
  const transferSvgs = root.findAll((n) => n.tagName === 'SVG');
  assert.equal(transferSvgs.length, 1);
  const flowRows = root.findAll((n) => n.tagName === 'TR');
  assert.equal(flowRows.length, 20); // 1 header + 19 transfer edges
  const clickableNode = transferSvgs[0].findAll((n) => n.tagName === 'G')[0];
  clickableNode.dispatch('click');
  assert.equal(root.findAll((n) => n.classList.contains('vb-tab-active'))[0].textContent, '部位');

  controller.updateHostOptions({ colorScheme: 'light' });
  assert.equal(root.dataset.colorScheme, 'light');
});

test('Spec 1: body-map degrades to non-human trait matrix, skips interoception/brainNotify in vital fallback, layers field roles, and builds causal deltas', () => {
  // Responsive @container rules present
  assert.match(CORE_CSS, /@container vb \(max-width: 520px\)/);
  assert.match(CORE_CSS, /@container vb \(min-width: 960px\)/);

  // Non-human body with interoception + brainNotify + dragonWings + frozen unloaded part
  const schema = {
    schemaVersion: 1,
    bodyId: 'dragon',
    active: true,
    loaded: true,
    modules: [
      {
        id: 'interoception',
        actionTypes: [],
        fields: { fatigueMm: { unit: 'mm', mode: 'absolute' } },
      },
      {
        id: 'brainNotify',
        actionTypes: [],
        fields: { lastNotifiedAt: { unit: 's', mode: 'absolute' } },
      },
      {
        id: 'dragonWings',
        actionTypes: ['flap'],
        display: { label: '龙翼肌群', group: '异构性状' },
        fields: {
          stamina: { unit: 'pct', mode: 'absolute', display: { label: '翼肌耐力' } },
          fatigueRate: { unit: 'pct/min', mode: 'absolute' },
          lastFlapAt: { unit: 's', mode: 'absolute' },
        },
      },
    ],
    transfers: [],
  };
  const state = {
    simulatedSeconds: 120,
    parts: {
      interoception: { fatigueMm: 12 },
      brainNotify: { lastNotifiedAt: 60 },
      dragonWings: { stamina: 76, fatigueRate: 2.5, lastFlapAt: 120 },
      legacyTail: { tempC: 39.2 }, // uninstalled frozen part in checkpoint
    },
  };
  const history = [
    {
      simulatedSeconds: 60,
      wallTimeMs: 1000,
      reason: 'boot',
      actionIds: [],
      changedParts: { dragonWings: { stamina: 100, fatigueRate: 0, lastFlapAt: 0 } },
    },
    {
      simulatedSeconds: 120,
      wallTimeMs: 2000,
      reason: 'heartbeat',
      actionIds: ['act-flap-1'],
      changedParts: { dragonWings: { stamina: 76, fatigueRate: 2.5, lastFlapAt: 120 } },
    },
  ];
  const actions = [
    { id: 'act-flap-1', type: 'flap', status: 'applied', appliedAtSimulatedSeconds: 120, queuedAtSimulatedSeconds: 60 },
  ];

  const timeline = buildHistoryTimeline(history, state);
  const catalog = buildPartsCatalog(schema, state, timeline, { includeFrozen: true });

  // Frozen part surfaced cleanly
  const frozenPart = catalog.find((p) => p.id === 'legacyTail');
  assert.ok(frozenPart);
  assert.equal(frozenPart.frozen, true);

  // Retired parts from overview.retiredParts render real field values rather than null
  const activeOnlyState = {
    simulatedSeconds: 120,
    parts: {
      interoception: state.parts.interoception,
      brainNotify: state.parts.brainNotify,
      dragonWings: state.parts.dragonWings,
    },
  };
  const retiredCatalog = buildPartsCatalog(schema, activeOnlyState, timeline, {
    includeFrozen: true,
    retiredParts: { legacyTail: { tempC: 39.2 } },
  });
  const retiredPart = retiredCatalog.find((p) => p.id === 'legacyTail');
  assert.ok(retiredPart);
  assert.equal(retiredPart.frozen, true);
  assert.equal(retiredPart.fields.find((f) => f.name === 'tempC')?.value, 39.2);

  // Field role layering
  assert.equal(inferFieldRole('dragonWings', 'stamina', schema.modules[2].fields.stamina), 'stock');
  assert.equal(inferFieldRole('dragonWings', 'fatigueRate', schema.modules[2].fields.fatigueRate), 'flux');
  assert.equal(inferFieldRole('dragonWings', 'lastFlapAt', schema.modules[2].fields.lastFlapAt), 'meta');
  assert.equal(inferFieldRole('brainNotify', 'lastNotifiedAt', null), 'meta');

  // Non-human vital fallback skips interoception, brainNotify, frozen & meta fields
  const vitals = collectVitalCards(catalog, state, timeline);
  assert.equal(vitals.some((v) => v.partId === 'interoception'), false);
  assert.equal(vitals.some((v) => v.partId === 'brainNotify'), false);
  assert.equal(vitals.some((v) => v.partId === 'legacyTail'), false);
  assert.equal(vitals[0].partId, 'dragonWings');
  assert.equal(vitals[0].fieldName, 'stamina');
  assert.equal(vitals[0].deltaInfo.delta, -24);

  // Non-human body-map automatically degrades to trait matrix without drawing a humanoid SVG
  const { doc } = createMiniDom();
  const summary = summarizeBodyRegions(catalog, []);
  assert.equal(summary.isHumanoid, false);
  const { element } = renderBodyRegionMap(doc, { partsCatalog: catalog, sensations: [] });
  assert.equal(element.findAll((n) => n.className === 'vb-trait-matrix').length, 1);
  assert.equal(element.findAll((n) => n.className === 'vb-body-map-svg').length, 0);

  // Systemic interoception signals route to whole_body rather than head
  const systemicSummary = summarizeBodyRegions(catalog, [
    { sourcePart: 'interoception', fieldName: 'discomfort', isPrimary: true, intensityMm: 42, label: '全身不适' },
  ]);
  assert.equal(systemicSummary.byId.get('whole_body').maxIntensityMm, 42);
  assert.equal(systemicSummary.byId.get('head').maxIntensityMm, 0);

  // Causal delta links action to dragonWings.stamina (-24) and excludes lastFlapAt (meta)
  const causal = buildCausalEvents(actions, history, schema);
  const deltas = causal.actionDeltas.get('act-flap-1');
  assert.ok(deltas && deltas.length >= 1);
  assert.equal(deltas[0].partId, 'dragonWings');
  assert.equal(deltas[0].fieldName, 'stamina');
  assert.equal(deltas.some((d) => d.fieldName === 'lastFlapAt'), false);
});

test('mountBodyMonitor exposes admin sub-tabs only when editable=true and skips DOM rebuild when poll fingerprint matches', async (t) => {
  const baseOverview = {
    bodyId: 'main',
    resolvedBy: 'default',
    editable: true,
    fingerprint: 'fp-stable-1',
    serverTimeMs: 1_700_000_000_000,
    bodies: { bodies: [{ id: 'main', online: true, active: true, dormant: false }] },
    topology: {
      host: { platform: 'standalone', label: 'Standalone' },
      defaultBodyId: 'main',
      agents: [{ id: 'standalone', platform: 'standalone', label: 'Standalone', bodyIds: ['main'], sessionIds: [] }],
      sessions: [],
      bodies: [{
        id: 'main',
        online: true,
        active: true,
        dormant: false,
        partCount: 1,
        assemblyKind: 'v3-checkpoint',
        organs: [{ id: 'heart', fieldCount: 1, actionTypes: [], origin: 'builtin-organ' }],
      }],
      edges: [],
    },
    health: { active: true, dormant: false, simulatedSeconds: 60, status: 'ok', moduleIds: ['heart'] },
    schema: {
      schemaVersion: 1,
      bodyId: 'main',
      active: true,
      loaded: true,
      modules: [{ id: 'heart', actionTypes: [], fields: { heartRatePerMin: { unit: 'bpm', mode: 'absolute' } } }],
      transfers: [],
    },
    config: {
      sourceKind: 'v3-checkpoint',
      active: true,
      profile: { weightKg: 70, heightCm: 175, bodyFatPercent: null, timezoneOffsetMin: null, lactating: false },
      parameters: {},
      thermalDefaults: {},
      nsfwSexual: false,
      nsfwLactation: false,
    },
    state: { simulatedSeconds: 60, parts: { heart: { heartRatePerMin: 68 } } },
    history: [],
    actions: [],
    notifications: { pending: [], history: [] },
  };

  let overviewCalls = 0;
  const mockTransport = {
    async getOverview() {
      overviewCalls += 1;
      return { ...baseOverview, serverTimeMs: 1_700_000_000_000 + overviewCalls * 1000 };
    },
    async getCapabilitiesMeta() {
      return { editable: true, presets: [], nsfwPackPresent: false, availableModules: [], parametersCatalog: [] };
    },
  };

  const { container } = createMiniDom();
  const ctrl = mountBodyMonitor(container, {
    transport: mockTransport,
    hostOptions: { visible: false },
  });
  t.after(() => ctrl.destroy());

  await ctrl.refresh({ forceRender: true });
  const root = container.children[0];
  const mainBody = root.children[2];
  const beforeFirstChild = mainBody.children[0];

  // Background poll with identical fingerprint must NOT tear down mainBody DOM
  await ctrl.refresh({ fromPoll: true });
  assert.equal(mainBody.children[0], beforeFirstChild);

  // Switch to Mounting & Config tab -> admin edit sub-tabs visible when editable=true
  const tabs = root.findAll((n) => n.classList.contains('vb-tab'));
  tabs[1].dispatch('click');
  assert.match(root.textContent, /编辑体型与参数/);
  assert.match(root.textContent, /调整器官挂载/);
  assert.match(root.textContent, /新建身体 \/ 会话路由/);

  // Flip editable to false -> admin edit sub-tabs hidden
  baseOverview.editable = false;
  baseOverview.fingerprint = 'fp-readonly-2';
  await ctrl.refresh({ forceRender: true });
  assert.equal(root.textContent.includes('编辑体型与参数'), false);
  assert.match(root.textContent, /只读/);
});

test('vital-climate counts worn wardrobe garments and deduplicates legacy wornLayerIds', () => {
  assert.equal(countWornClothingItems({ wornLayerIds: [], wardrobe: {} }), 0);
  assert.equal(
    countWornClothingItems({
      wornLayerIds: [],
      wardrobe: {
        'starter-hoodie': { instanceId: 'starter-hoodie', templateId: 'hoodie_uncalibrated', location: 'worn' },
        'starter-jeans': { instanceId: 'starter-jeans', templateId: 'denim_jeans_uncalibrated', location: 'stored' },
      },
    }),
    1,
  );
  assert.equal(
    countWornClothingItems({
      wornLayerIds: ['tshirt'],
      wardrobe: {
        'starter-cotton-tshirt': { instanceId: 'starter-cotton-tshirt', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
        'starter-hoodie': { instanceId: 'starter-hoodie', templateId: 'hoodie_uncalibrated', location: 'worn' },
      },
    }),
    2,
  );
  assert.equal(
    countWornClothingItems({
      wornLayerIds: ['tshirt'],
      wardrobe: {
        'starter-cotton-tshirt': { instanceId: 'starter-cotton-tshirt', templateId: 'cotton_tshirt_raccuglia2018', location: 'worn' },
      },
    }),
    1,
  );

  const schema = {
    modules: [
      { id: 'climate', fields: { airTemperatureC: { unit: '°C', mode: 'absolute' }, relativeHumidityPct: { unit: '%', mode: 'absolute' } } },
      { id: 'clothing', fields: { wornLayerIds: { unit: 'list', mode: 'absolute' }, wardrobe: { unit: 'record', mode: 'absolute' } } },
    ],
  };
  const state = {
    simulatedSeconds: 60,
    parts: {
      climate: { airTemperatureC: 16, relativeHumidityPct: 50 },
      clothing: {
        wornLayerIds: [],
        wardrobe: {
          'starter-hoodie': { instanceId: 'starter-hoodie', templateId: 'hoodie_uncalibrated', location: 'worn' },
        },
      },
    },
  };
  const timeline = buildHistoryTimeline([], state);
  const catalog = buildPartsCatalog(schema, state, timeline);
  const vitals = collectVitalCards(catalog, state, timeline);
  const climateCard = vitals.find((v) => v.partId === 'climate');
  assert.ok(climateCard);
  assert.equal(climateCard.sub, '湿度 50% · 衣层 1');
});

test('dsh-7ih.17: Flows tab dependency graph subview renders read-only dependencies, consumers, cycles, and diffs', async (t) => {
  const { container } = createMiniDom();
  const schema = {
    schemaVersion: 1,
    bodyId: 'main',
    active: true,
    loaded: true,
    modules: [
      {
        id: 'stomach',
        origin: 'human-organs',
        actionTypes: ['eat', 'drink'],
        fields: { volumeMl: { unit: 'mL', mode: 'absolute', transferOut: ['smallIntestine.waterVolumeMl'] } },
      },
      {
        id: 'smallIntestine',
        origin: 'human-organs',
        actionTypes: [],
        fields: { waterVolumeMl: { unit: 'mL', mode: 'absolute', transferIn: ['stomach.volumeMl'] } },
      },
    ],
    transfers: [
      { fromPart: 'stomach', fromField: 'volumeMl', toPart: 'smallIntestine', toField: 'waterVolumeMl', unit: 'mL' },
    ],
  };
  const overview = {
    bodyId: 'main',
    resolvedBy: 'default',
    editable: false,
    fingerprint: 'graph-ui-1',
    serverTimeMs: 1_700_000_000_000,
    bodies: { bodies: [{ id: 'main', active: true, dormant: false, partCount: 2 }] },
    topology: { host: { platform: 'standalone' }, agents: [], sessions: [], bodies: [], edges: [] },
    resolution: { bodyId: 'main', boundBodyId: null },
    health: { bodyId: 'main', active: true, simulatedSeconds: 120, moduleIds: ['stomach', 'smallIntestine'], nsfwSexual: false, nsfwLactation: false },
    schema,
    graph: {
      schemaVersion: 1,
      bodyId: 'main',
      active: true,
      loaded: true,
      readonly: true,
      generatedFrom: { moduleCount: 2, observedRounds: 2, lastObservedSimulatedSeconds: 120 },
      summary: {
        nodeCount: 2,
        mountedNodeCount: 2,
        externalNodeCount: 0,
        declaredReadsModuleCount: 1,
        undeclaredReadsModuleCount: 1,
        readEdgeCount: 1,
        transferEdgeCount: 1,
        additiveEdgeCount: 0,
        callEdgeCount: 0,
        probeEdgeCount: 0,
        declaredCycleCount: 1,
        combinedCycleCount: 1,
      },
      nodes: [
        {
          id: 'stomach',
          mounted: true,
          origin: 'human-organs',
          readsDeclared: true,
          scanDeclared: false,
          scanObserved: false,
          configKeys: [],
          declaredReads: ['smallIntestine'],
          observedReads: ['smallIntestine'],
          readBy: [],
          transferOutTo: ['smallIntestine'],
          transferInFrom: [],
          additiveOutTo: [],
          additiveInFrom: [],
          dependencies: ['smallIntestine'],
          consumers: ['smallIntestine'],
          declaredSccId: 'dscc-1',
          sccId: 'scc-1',
          selfLoop: false,
        },
        {
          id: 'smallIntestine',
          mounted: true,
          origin: 'human-organs',
          readsDeclared: false,
          scanDeclared: false,
          scanObserved: false,
          configKeys: [],
          declaredReads: [],
          observedReads: [],
          readBy: ['stomach'],
          transferOutTo: [],
          transferInFrom: ['stomach'],
          additiveOutTo: [],
          additiveInFrom: [],
          dependencies: ['stomach'],
          consumers: ['stomach'],
          declaredSccId: 'dscc-1',
          sccId: 'scc-1',
          selfLoop: false,
        },
      ],
      edges: {
        reads: [{
          fromPart: 'stomach',
          toPart: 'smallIntestine',
          toField: 'waterVolumeMl',
          timing: 'round-start',
          required: true,
          optionalPart: false,
          optionalField: false,
          unit: 'mL',
          hasFallback: false,
          targetMounted: true,
          source: 'both',
        }],
        transfers: [{ fromPart: 'stomach', fromField: 'volumeMl', toPart: 'smallIntestine', toField: 'waterVolumeMl', unit: 'mL', targetMounted: true }],
        additive: [],
        calls: [],
        probes: [],
      },
      cycles: {
        declared: [{ id: 'dscc-1', members: ['smallIntestine', 'stomach'], size: 2, edgeCount: 2, rank: 1 }],
        combined: [{ id: 'scc-1', members: ['smallIntestine', 'stomach'], size: 2, edgeCount: 2, rank: 1 }],
      },
      diagnostics: {
        declaredCoverage: { declaredCount: 1, undeclaredCount: 1, totalMounted: 2, undeclaredModules: ['smallIntestine'] },
        observedDiff: {
          available: true,
          observedRounds: 2,
          timingMismatches: [],
          undeclaredObservedReads: [],
          declaredUnobservedReads: [],
          undeclaredScans: [],
          declaredUnobservedScans: [],
          undeclaredFunctions: [],
          declaredUnobservedFunctions: [],
          partProbes: [],
          undeclaredModuleObservedReads: [],
        },
        fieldsWithoutDeclaredConsumer: ['stomach.volumeMl'],
      },
    },
    config: { profile: { weightKg: 70, heightCm: 175, bodyFatPercent: null, timezoneOffsetMin: null, lactating: false }, parameters: {} },
    state: { simulatedSeconds: 120, parts: { stomach: { volumeMl: 100 }, smallIntestine: { waterVolumeMl: 10 } } },
    retiredParts: {},
    capabilities: {},
    history: [],
    actions: [],
    notifications: { pending: [], history: [] },
  };

  const ctrl = mountBodyMonitor(container, {
    transport: { async getOverview() { return overview; } },
    hostOptions: { visible: false },
  });
  t.after(() => ctrl.destroy());
  await ctrl.refresh({ forceRender: true });

  const tabs = container.findAll((n) => n.classList.contains('vb-tab'));
  tabs[4].dispatch('click');
  const graphToggle = container.findAll((n) => n.dataset?.vbFlowsView === 'graph')[0];
  assert.ok(graphToggle);
  graphToggle.dispatch('click');

  assert.match(container.textContent, /只读调试视图 · 不可写身体状态/);
  assert.match(container.textContent, /上游依赖/);
  assert.match(container.textContent, /下游消费者/);
  assert.match(container.textContent, /强连通循环/);
  assert.match(container.textContent, /实际观测与声明差异诊断/);
  assert.equal(container.findAll((n) => n.tagName === 'FORM').length, 0);

  const search = container.querySelector('input[data-vb-graph-search="1"]');
  assert.ok(search);
  search.value = 'smallIntestine';
  search.dispatch('input');
  const nodeChips = container.findAll((n) => n.classList.contains('vb-graph-node-chip'));
  assert.equal(nodeChips.length, 1);
  nodeChips[0].dispatch('click');
  assert.match(container.textContent, /读 \.waterVolumeMl/);
});

test('config edit form round-trip: echo, payload, error text, and exactly one submit per save across repeated opens', async (t) => {
  const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
  const baseOverview = {
    bodyId: 'main',
    resolvedBy: 'default',
    editable: true,
    fingerprint: 'cfg-fp-1',
    serverTimeMs: 1_700_000_000_000,
    bodies: { bodies: [{ id: 'main', online: true, active: true, dormant: false }] },
    topology: { host: { platform: 'standalone' }, agents: [], sessions: [], bodies: [], edges: [] },
    health: { active: true, dormant: false, simulatedSeconds: 60, status: 'ok', moduleIds: ['heart'] },
    schema: {
      schemaVersion: 1,
      bodyId: 'main',
      active: true,
      loaded: true,
      modules: [{ id: 'heart', actionTypes: [], fields: { heartRatePerMin: { unit: 'bpm', mode: 'absolute' } } }],
      transfers: [],
    },
    config: {
      sourceKind: 'v3-checkpoint',
      active: true,
      nsfwSexual: false,
      nsfwLactation: false,
      catchUpMinutes: null,
      parameterOverrideCount: 2,
      thermalDefaults: {},
      profile: { weightKg: 70, heightCm: 175, bodyFatPercent: null, timezoneOffsetMin: 480, lactating: false },
      parameters: { 'stomach.emptyingK': 0.4, 'heart.hrRest': null },
    },
    state: { simulatedSeconds: 60, parts: { heart: { heartRatePerMin: 68 } } },
    history: [],
    actions: [],
    notifications: { pending: [], history: [] },
  };

  const updateCalls = [];
  const validateCalls = [];
  let validateResult = { ok: true, warnings: [] };
  let updateResult = { bodyId: 'main', backupName: 'body-state.1700000000000.bak', warnings: [] };
  let updateError = null;
  const mockTransport = {
    async getOverview() {
      return { ...baseOverview, config: structuredClone(baseOverview.config) };
    },
    async getCapabilitiesMeta() {
      return {
        editable: true,
        nsfwPackPresent: true,
        presets: [],
        availableModules: [],
        parametersCatalog: [
          { id: 'sweat.rate', owner: 'sweat', notes: '出汗速率', defaultValue: 1.2, unit: 'mL/min', status: 'literature' },
          { id: 'lung.vc', owner: 'lung', notes: '肺活量', defaultValue: 4600, unit: 'mL', status: 'literature' },
        ],
      };
    },
    async validateBodyChange(payload) {
      validateCalls.push(structuredClone(payload));
      return validateResult;
    },
    async updateBodyConfig(payload) {
      updateCalls.push(structuredClone(payload));
      if (updateError) throw new Error(updateError);
      // 模拟服务器真实行为：写入存档并受控重启，之后 getOverview 返回新配置
      baseOverview.config = {
        ...baseOverview.config,
        active: payload.active,
        nsfwSexual: payload.nsfwSexual,
        nsfwLactation: payload.nsfwLactation,
        profile: structuredClone(payload.profile),
        parameters: structuredClone(payload.parameters),
      };
      return updateResult;
    },
  };

  const { container } = createMiniDom();
  const ctrl = mountBodyMonitor(container, {
    transport: mockTransport,
    hostOptions: { visible: false },
  });
  t.after(() => ctrl.destroy());
  await ctrl.refresh({ forceRender: true });
  const root = container.children[0];

  const tabs = root.findAll((n) => n.classList.contains('vb-tab'));
  tabs[1].dispatch('click');
  const subBtn = (text) => root.findAll((n) => n.classList.contains('vb-btn') && n.textContent === text)[0];
  subBtn('编辑体型与参数').dispatch('click');
  await flush();

  // 回显：四个数字输入框顺序为 体重/身高/体脂率/时区偏移；null 显示为空串
  const numInputs = () => root.findAll((n) => n.tagName === 'INPUT' && n.type === 'number' && n.className === 'vb-input');
  const inputs0 = numInputs();
  assert.equal(inputs0[0].value, '70');
  assert.equal(inputs0[1].value, '175');
  assert.equal(inputs0[2].value, '');
  assert.equal(inputs0[3].value, '480');

  // 已有稀疏覆盖两行：数值 0.4 与 null（空串）
  const paramValInputs = inputs0.slice(4);
  assert.deepEqual(paramValInputs.map((i) => i.value), ['0.4', '']);

  // 编辑：体重、清空时区、切换亲密开关与静息泌乳
  numInputs()[0].value = '72.5';
  numInputs()[0].dispatch('input');
  numInputs()[3].value = '';
  numInputs()[3].dispatch('input');
  const checks = () => root.findAll((n) => n.tagName === 'INPUT' && n.type === 'checkbox');
  const boxes = checks();
  assert.equal(boxes[0].checked, true); // active
  boxes[2].checked = true; // nsfwSexual
  boxes[2].dispatch('change');
  boxes[1].checked = true; // lactating
  boxes[1].dispatch('change');

  // 参数检索：大小写不敏感 + notes 命中 + 已添加排除
  const searchInput = root.findAll((n) => n.tagName === 'INPUT' && n.type === 'search')[0];
  searchInput.value = 'SWEAT';
  searchInput.dispatch('input');
  let addBtn = root.findAll((n) => n.classList.contains('vb-btn') && n.textContent === '+ 覆盖')[0];
  assert.ok(addBtn);
  addBtn.dispatch('click');
  // 新行以默认值字符串入草稿
  const rowValues = () => numInputs().slice(4).map((i) => i.value);
  assert.deepEqual(rowValues(), ['0.4', '', '1.2']);
  // 已添加的 id 不再出现在检索结果（renderBody 后须重新取搜索框）
  const searchInput2 = root.findAll((n) => n.tagName === 'INPUT' && n.type === 'search')[0];
  searchInput2.value = 'sweat';
  searchInput2.dispatch('input');
  assert.equal(root.findAll((n) => n.classList.contains('vb-btn') && n.textContent === '+ 覆盖').length, 0);
  // 编辑已有覆盖行：heart.hrRest 由 null（空）改为数值
  numInputs()[5].value = '58';
  numInputs()[5].dispatch('input');

  // Dry-run 校验：payload 与错误文本
  validateResult = { ok: false, errors: ['profile.weightKg 超出范围 20–300 kg'] };
  subBtn('Dry-run 校验').dispatch('click');
  await flush();
  const expectedPayload = {
    bodyId: 'main',
    active: true,
    nsfwSexual: true,
    nsfwLactation: false,
    profile: { weightKg: 72.5, heightCm: 175, bodyFatPercent: null, timezoneOffsetMin: null, lactating: true },
    parameters: { 'stomach.emptyingK': 0.4, 'heart.hrRest': 58, 'sweat.rate': 1.2 },
  };
  assert.deepEqual(validateCalls, [{ kind: 'config', ...expectedPayload }]);
  assert.match(root.textContent, /profile\.weightKg 超出范围 20–300 kg/);

  // 保存：同一 payload（无 kind），成功提示逐字一致
  subBtn('备份存档并重启生效').dispatch('click');
  await flush();
  assert.deepEqual(updateCalls, [expectedPayload]);
  assert.match(root.textContent, /配置已写入并完成单身体受控重启（main）。/);
  assert.match(root.textContent, /自动备份文件: body-state\.1700000000000\.bak/);

  // 服务器落盘后的回读：只读总览与重开表单都回显新值
  await ctrl.refresh({ forceRender: true });
  subBtn('配置总览').dispatch('click');
  assert.match(root.textContent, /72\.5 kg \/ 175 cm/);
  assert.match(root.textContent, /跟随宿主时区/);
  assert.match(root.textContent, /亲密开 · 泌乳关/);
  assert.match(root.textContent, /sweat\.rate/);

  subBtn('编辑体型与参数').dispatch('click');
  await flush();
  const inputs1 = numInputs();
  assert.equal(inputs1[0].value, '72.5');
  assert.equal(inputs1[3].value, '');
  assert.deepEqual(inputs1.slice(4).map((i) => i.value), ['0.4', '58', '1.2']);

  // 重置草稿（取消编辑）后回到服务器值
  numInputs()[0].value = '999';
  numInputs()[0].dispatch('input');
  subBtn('重置草稿').dispatch('click');
  assert.equal(numInputs()[0].value, '72.5');

  // 保存失败：错误文本原样显示，草稿保留
  updateError = '找不到身体 "main" 的存档文件';
  subBtn('备份存档并重启生效').dispatch('click');
  await flush();
  assert.match(root.textContent, /找不到身体 "main" 的存档文件/);
  assert.equal(numInputs()[0].value, '72.5');
  updateError = null;

  // 反复开关表单后：每次保存仍恰好触发一次提交，且请求体逐字节一致
  updateCalls.length = 0;
  subBtn('备份存档并重启生效').dispatch('click');
  await flush();
  assert.equal(updateCalls.length, 1);
  assert.deepEqual(updateCalls[0], expectedPayload);
  subBtn('配置总览').dispatch('click');
  subBtn('编辑体型与参数').dispatch('click');
  await flush();
  subBtn('备份存档并重启生效').dispatch('click');
  await flush();
  assert.equal(updateCalls.length, 2);
  subBtn('配置总览').dispatch('click');
  subBtn('编辑体型与参数').dispatch('click');
  await flush();
  subBtn('备份存档并重启生效').dispatch('click');
  await flush();
  assert.equal(updateCalls.length, 3);
  assert.deepEqual(updateCalls[1], updateCalls[0]);
  assert.deepEqual(updateCalls[2], updateCalls[0]);

  // Dry-run 带警告的提示文本
  validateCalls.length = 0;
  validateResult = { ok: true, warnings: ['体脂率未配置，热模型使用性别默认'] };
  subBtn('Dry-run 校验').dispatch('click');
  await flush();
  assert.equal(validateCalls.length, 1);
  assert.match(root.textContent, /配置参数校验通过，可安全备份并重启生效。/);
  assert.match(root.textContent, /提示: 体脂率未配置，热模型使用性别默认/);
});
