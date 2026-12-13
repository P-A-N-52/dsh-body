import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launch } from './harness.mjs';

export const now = Date.parse('2026-12-12T09:00:00+08:00');
const manifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));

export function startFullBody(t, { seed, requireBinding = false } = {}) {
  return launch(t, { seed, gatewayOptions: { manifestPath, now: () => now, requireBinding } });
}

export function act(gateway, action) {
  const response = gateway.submitAction(action);
  assert.equal(response.statusCode, 202, `${action.id}: ${JSON.stringify(response.body)}`);
}
