import { mountBodyMonitor } from '../core/app.js';
import { createTransportMethods } from '../core/transport-methods.js';

function createStandaloneHttpTransport() {
  async function call(endpoint, payload = {}, { signal } = {}) {
    const response = await fetch(`rpc/${encodeURIComponent(endpoint)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload ?? {}),
      signal,
    });
    const data = await response.json();
    if (!response.ok || !data || data.ok !== true) {
      throw new Error(data?.error?.message || `HTTP ${response.status}`);
    }
    return data.value;
  }

  return createTransportMethods(call);
}

const params = new URLSearchParams(window.location.search);
const initialSessionId = params.get('sessionId') || null;
const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
let colorScheme = params.get('theme') === 'dark' || (params.get('theme') !== 'light' && prefersDark)
  ? 'dark'
  : 'light';

const themeBtn = document.getElementById('theme-toggle');
function syncTheme() {
  document.body.dataset.theme = colorScheme;
  if (themeBtn) themeBtn.textContent = colorScheme === 'dark' ? '切换浅色' : '切换深色';
}
syncTheme();

const controller = mountBodyMonitor(document.getElementById('app'), {
  transport: createStandaloneHttpTransport(),
  hostOptions: {
    hostKind: 'standalone',
    sessionId: initialSessionId,
    colorScheme,
    allowBodySwitch: true,
    visible: !document.hidden,
  },
});

themeBtn?.addEventListener('click', () => {
  colorScheme = colorScheme === 'dark' ? 'light' : 'dark';
  syncTheme();
  controller.updateHostOptions({ colorScheme });
});

document.addEventListener('visibilitychange', () => {
  controller.updateHostOptions({ visible: !document.hidden });
});
