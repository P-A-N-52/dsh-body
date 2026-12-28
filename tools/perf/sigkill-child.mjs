import { existsSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

console.log = () => {};
console.warn = () => {};
console.error = () => {};

const [gatewayPath, manifestPath, statePath, startWallMsRaw, actionId, flagPath] = process.argv.slice(2);
const startWallMs = Number(startWallMsRaw);
let clockMs = startWallMs;

const { startGateway } = await import(pathToFileURL(gatewayPath).href);
const gateway = startGateway({
  manifestPath,
  statePath,
  port: 0,
  autoTick: false,
  legacyStatePath: null,
  heartbeatIntervalMs: 60_000,
  now: () => clockMs,
});

function emit(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

await gateway.ready;
const receipt = gateway.submitAction({ id: actionId, type: 'bump', amount: 1 });
emit({ status: 'queued', actionId, statusCode: receipt.statusCode, effectiveAt: receipt.body?.effectiveAt });

clockMs += 60_000;
// Trigger heartbeat; worker writes flagPath and stalls so parent can verify activeBatch is on disk and SIGKILL.
const tickPromise = gateway.tick();
const deadline = Date.now() + 10_000;
while (!existsSync(flagPath) && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 10));
}
if (!existsSync(flagPath)) {
  emit({ status: 'error', message: 'worker flag file was not created in time' });
  process.exit(2);
}
writeFileSync(`${flagPath}.seen`, '1');
emit({ status: 'in_heartbeat', actionId });
await tickPromise;
