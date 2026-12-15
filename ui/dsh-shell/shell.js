import { ensureCoreStyles, mountBodyMonitor } from '../core/app.js';

const TAB_ID = 'dsh-body';
const TAB_KIND = 'dsh-body';

const DSH_SHELL_CSS = `
.vb-dsh-host-container {
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.vb-dsh-header-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
  background: var(--dsw-alias-button-tool-bar-fill, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}

.vb-dsh-header-btn:hover {
  background: var(--dsw-alias-button-tool-bar-hover, rgba(128, 128, 128, 0.12));
  color: var(--dsw-alias-label-primary, inherit);
}

.vb-dsh-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}
`;

function createDshRpcTransport(connection) {
  async function invoke(endpoint, payload = {}, { signal } = {}) {
    const result = await connection.rpc.call('/dsh-body', endpoint, payload, signal);
    if (!result || result.ok !== true) {
      const message = result?.error?.message || `RPC /dsh-body/${endpoint} failed`;
      throw new Error(message);
    }
    return result.value;
  }

  return {
    listBodies: (payload, opts) => invoke('listBodies', payload, opts),
    resolveSession: (payload, opts) => invoke('resolveSession', payload, opts),
    getTopology: (payload, opts) => invoke('getTopology', payload, opts),
    getSchema: (payload, opts) => invoke('getSchema', payload, opts),
    getGraph: (payload, opts) => invoke('getGraph', payload, opts),
    getConfig: (payload, opts) => invoke('getConfig', payload, opts),
    getCapabilitiesMeta: (payload, opts) => invoke('getCapabilitiesMeta', payload, opts),
    getOverview: (payload, opts) => invoke('getOverview', payload, opts),
    getState: (payload, opts) => invoke('getState', payload, opts),
    getHistory: (payload, opts) => invoke('getHistory', payload, opts),
    getActions: (payload, opts) => invoke('getActions', payload, opts),
    getNotifications: (payload, opts) => invoke('getNotifications', payload, opts),
    validateBodyChange: (payload, opts) => invoke('validateBodyChange', payload, opts),
    updateBodyConfig: (payload, opts) => invoke('updateBodyConfig', payload, opts),
    updateBodyAssembly: (payload, opts) => invoke('updateBodyAssembly', payload, opts),
    createBody: (payload, opts) => invoke('createBody', payload, opts),
    updateSessionRoutes: (payload, opts) => invoke('updateSessionRoutes', payload, opts),
  };
}

function readColorScheme(ctx) {
  const themeSvc = ctx.get?.('theme') ?? ctx.theme;
  const scheme = themeSvc?.getTheme?.()?.active?.colorScheme;
  if (scheme === 'dark' || scheme === 'light') return scheme;
  if (typeof document !== 'undefined' && document.body?.hasAttribute('data-ds-dark-theme')) {
    return 'dark';
  }
  return 'light';
}

function subscribeColorScheme(ctx, onStoreChange) {
  const disposers = [];
  if (typeof ctx.on === 'function') {
    const off = ctx.on('theme/change', onStoreChange);
    if (typeof off === 'function') disposers.push(off);
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
    const observer = new MutationObserver(onStoreChange);
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
    disposers.push(() => observer.disconnect());
  }
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export function createDshBodyClientPlugin(require) {
  const React = require('react');
  const h = React.createElement;

  if (typeof document !== 'undefined') {
    ensureCoreStyles(document, {
      styleId: 'dsh-body/core.css',
      pluginId: 'dsh-body',
      extraCss: DSH_SHELL_CSS,
    });
  }

  function PulseIcon() {
    return h(
      'svg',
      {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M1.5 8h3l1.6-4.2L8.7 12l1.8-4H14.5' }),
    );
  }

  function apply(ctx) {
    const transport = createDshRpcTransport(ctx.connection);

    function useDshColorScheme() {
      return React.useSyncExternalStore(
        React.useCallback((listener) => subscribeColorScheme(ctx, listener), []),
        () => readColorScheme(ctx),
        () => 'light',
      );
    }

    function BodyPanel({ sessionId = null, useTabInfo }) {
      const hostRef = React.useRef(null);
      const controllerRef = React.useRef(null);
      const colorScheme = useDshColorScheme();
      const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null;
      const visible = tabInfo?.tab?.visible !== false;

      React.useEffect(() => {
        const container = hostRef.current;
        if (!container) return undefined;
        const controller = mountBodyMonitor(container, {
          transport,
          hostOptions: {
            hostKind: 'dsh',
            sessionId,
            colorScheme,
            allowBodySwitch: true,
            visible,
          },
        });
        controllerRef.current = controller;
        return () => {
          controllerRef.current = null;
          controller.destroy();
        };
      }, []);

      React.useEffect(() => {
        controllerRef.current?.updateHostOptions({
          hostKind: 'dsh',
          sessionId,
          colorScheme,
          visible,
        });
      }, [sessionId, colorScheme, visible]);

      React.useEffect(() => {
        const bindCommands = tabInfo?.tab?.actions?.bindCommands;
        if (typeof bindCommands !== 'function') return undefined;
        return bindCommands({
          refresh: () => {
            controllerRef.current?.refresh();
          },
        });
      }, [tabInfo?.tab?.actions]);

      return h('div', { ref: hostRef, className: 'vb-dsh-host-container' });
    }

    function BodyTabTitle() {
      return h('span', { className: 'vb-dsh-tab-title' }, h(PulseIcon), '虚拟身体');
    }

    function HeaderButton({ sessionId = null }) {
      const handleOpen = React.useCallback(() => {
        if (typeof ctx.sidebarRight?.openTabIn === 'function' && sessionId) {
          ctx.sidebarRight.openTabIn(sessionId, TAB_KIND);
          return;
        }
        if (typeof ctx.sidebarRight?.openTab === 'function') {
          ctx.sidebarRight.openTab(TAB_KIND);
        }
      }, [sessionId]);

      return h(
        'button',
        {
          type: 'button',
          className: 'vb-dsh-header-btn',
          title: '打开虚拟身体只读观测面板',
          onClick: handleOpen,
        },
        h(PulseIcon),
        '身体',
      );
    }

    ctx.effect(() => ctx.sidebarRightTabs.register({
      id: TAB_ID,
      kind: TAB_KIND,
      priority: 'extension',
      title: () => '虚拟身体',
      guide: [{
        id: 'open',
        order: 60,
        title: () => '虚拟身体状态',
        description: () => '只读观测当前会话绑定或系统挂载的虚拟身体指标、体感曲线、动作与守恒流向',
      }],
    }), 'dsh-body: tab type');

    ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: TAB_ID,
    }, BodyPanel)), 'dsh-body: tab body');

    ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: TAB_ID,
    }, BodyTabTitle)), 'dsh-body: tab title');

    ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
      name: 'conversation.session.header.utilities',
      id: 'dsh-body-entry',
      order: 10,
      label: () => '虚拟身体',
    }, HeaderButton)), 'dsh-body: header utility');
  }

  return {
    name: 'dsh-body',
    inject: ['slots', 'connection', 'sidebarRight', 'sidebarRightTabs'],
    apply,
  };
}
