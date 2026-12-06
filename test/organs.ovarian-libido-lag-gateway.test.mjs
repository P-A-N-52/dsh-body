// 真实 Gateway 回归：女性卵巢 E2/P4 对主观 libidoMm 的平滑滞后（周期方向、稳态、无瞬时跳变、旧档兼容、重启连续与非适用路径保真）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { checkpoint } from '../test-support/harness.mjs';
import { heartbeat as ovariesHeartbeat } from '../organs/human-organs/ovaries/menstrual-cycle.ts';
import { heartbeat as interoceptionHeartbeat } from '../organs/human-organs/brain/interoception.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const femaleManifestPath = join(root, 'body-modules.female.json');
const maleManifestPath = join(root, 'body-modules.male.json');

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test context.
    }
  }
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

async function startBody(t, {
  manifestPath = femaleManifestPath,
  parts = {},
  seedExtras = { nsfw: false, nsfwSexual: true, nsfwLactation: false },
  simulatedSeconds = 12 * 3600,
  dir,
  reuseExistingState = false,
} = {}) {
  silence(t);
  const ownedDir = dir ?? mkdtempSync(join(tmpdir(), 'dsh-ovarian-lag-'));
  const statePath = join(ownedDir, 'body-state.json');
  if (!reuseExistingState) {
    writeFileSync(statePath, JSON.stringify({
      ...checkpoint({
        wallTimeMs: 0,
        simulatedSeconds,
        parts,
      }),
      ...seedExtras,
    }));
  }
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  });
  t.after(async () => {
    await gateway.stop();
    if (!dir) {
      rmSync(ownedDir, { recursive: true, force: true });
    }
  });
  await gateway.ready;
  return { gateway, dir: ownedDir, statePath };
}

test('Cycle trajectory: E2/P4 smooth lag shifts peri-ovulatory libido peak after raw E2 peak and suppresses luteal libido', () => {
  // Replay a full 30-day adult menstrual cycle in 1-hour steps using the real ovaries + interoception modules.
  let ovariesState = {
    cycleDay: 1,
    cycleLengthDays: 29.3,
    phase: 'follicular',
    estradiolPmolL: 140,
    progesteroneNmolL: 1.0,
    lhIuL: 4,
    fshIuL: 6,
    cycleSuppression: 0,
    highProlactinDays: 0,
  };
  let interoState;

  let maxRawE2 = -1;
  let maxRawE2Day = 0;
  let maxLibido = -1;
  let maxLibidoDay = 0;
  let maxDeltaLibidoPerHour = 0;
  let prevLibido = null;
  let earlyFollicularLibido = null;
  let minLutealLibido = Infinity;

  const dtSec = 3600;
  for (let hour = 0; hour < 30 * 24; hour++) {
    let nextOvaries;
    ovariesHeartbeat({
      read: (partId) => (partId === 'ovaries' ? ovariesState : undefined),
      actions: [],
      dt: dtSec,
      simulatedSeconds: (hour + 1) * dtSec,
      write: (next) => { nextOvaries = next; },
    });
    let nextIntero;
    interoceptionHeartbeat({
      read: (partId) => {
        if (partId === 'interoception') return interoState;
        if (partId === 'ovaries') return ovariesState;
        return undefined;
      },
      actions: [],
      dt: dtSec,
      simulatedSeconds: (hour + 1) * dtSec,
      write: (next) => { nextIntero = next; },
    });

    const day = ovariesState.cycleDay;
    if (ovariesState.estradiolPmolL > maxRawE2) {
      maxRawE2 = ovariesState.estradiolPmolL;
      maxRawE2Day = day;
    }
    if (nextIntero.libidoMm > maxLibido) {
      maxLibido = nextIntero.libidoMm;
      maxLibidoDay = day;
    }
    if (prevLibido !== null) {
      maxDeltaLibidoPerHour = Math.max(maxDeltaLibidoPerHour, Math.abs(nextIntero.libidoMm - prevLibido));
    }
    prevLibido = nextIntero.libidoMm;

    if (day >= 5 && day < 5.1 && earlyFollicularLibido === null) {
      earlyFollicularLibido = nextIntero.libidoMm;
    }
    if (day >= 22 && day <= 26) {
      minLutealLibido = Math.min(minLutealLibido, nextIntero.libidoMm);
    }

    ovariesState = nextOvaries;
    interoState = nextIntero;
  }

  assert.ok(maxLibido > earlyFollicularLibido + 15, `peri-ovulatory peak (${maxLibido}) must clearly exceed follicular baseline (${earlyFollicularLibido})`);
  assert.ok(minLutealLibido < earlyFollicularLibido - 5, `luteal nadir (${minLutealLibido}) must drop below follicular baseline (${earlyFollicularLibido})`);
  const peakLagDays = maxLibidoDay - maxRawE2Day;
  assert.ok(
    peakLagDays >= 0.3 && peakLagDays <= 2.5,
    `lagged libido peak day (${maxLibidoDay.toFixed(2)}) should smoothly follow raw E2 peak day (${maxRawE2Day.toFixed(2)})`,
  );
  assert.ok(maxDeltaLibidoPerHour < 3, `hourly libido change must remain smooth (max ${maxDeltaLibidoPerHour})`);
});

test('Gateway: no instantaneous jump, steady state, legacy checkpoint hydration, and exact restart continuity', async (t) => {
  // 1. Legacy checkpoint without lagged fields hydrates cleanly on round 1.
  const { gateway: legacy } = await startBody(t, {
    parts: {
      ovaries: { cycleDay: 5, estradiolPmolL: 160, progesteroneNmolL: 1.0 },
      sleep: { sleeping: false, sleepPressureMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  await legacy.tick();
  const legacyAfter1 = legacy.getState().parts.interoception;
  assertClose(legacyAfter1.ovarianEstradiolLaggedPmolL, 160, 'legacy checkpoint hydrates E2');
  assertClose(legacyAfter1.ovarianProgesteroneLaggedNmolL, 1.0, 'legacy checkpoint hydrates P4');

  // 2. Sudden hormone step from hydrated lagged state produces smooth movement (no jump)
  //    and Gateway restart mid-transient matches an uninterrupted control identically.
  const controlParts = {
    ovaries: { cycleDay: 16.5, estradiolPmolL: 900, progesteroneNmolL: 1.0 },
    interoception: {
      ovarianEstradiolLaggedPmolL: 160,
      ovarianProgesteroneLaggedNmolL: 1.0,
    },
    sleep: { sleeping: false, sleepPressureMm: 10, sleepInertiaMm: 0 },
    pineal: { melatoninRelative: 0.4 },
  };
  const { gateway: uninterrupted } = await startBody(t, { parts: controlParts });

  const restartDir = mkdtempSync(join(tmpdir(), 'dsh-ovarian-restart-'));
  t.after(() => rmSync(restartDir, { recursive: true, force: true }));
  const firstRun = await startBody(t, { dir: restartDir, parts: controlParts });

  await uninterrupted.tick();
  await firstRun.gateway.tick();
  const afterStep = firstRun.gateway.getState().parts.interoception;
  assert.ok(
    afterStep.ovarianEstradiolLaggedPmolL > 160 && afterStep.ovarianEstradiolLaggedPmolL < 161,
    `1-min step must not jump instantaneously (got ${afterStep.ovarianEstradiolLaggedPmolL})`,
  );

  for (let i = 0; i < 4; i++) {
    await uninterrupted.tick();
    await firstRun.gateway.tick();
  }
  const midBeforeRestart = firstRun.gateway.getState().parts.interoception;
  await firstRun.gateway.stop();

  // Verify persisted checkpoint carries the lagged fields as finite JSON numbers.
  const persisted = JSON.parse(readFileSync(firstRun.statePath, 'utf8'));
  const persistedIntero = persisted.snapshot.parts.interoception;
  assertClose(
    persistedIntero.ovarianEstradiolLaggedPmolL,
    midBeforeRestart.ovarianEstradiolLaggedPmolL,
    'persisted lagged E2 matches pre-stop state',
  );
  assertClose(
    persistedIntero.ovarianProgesteroneLaggedNmolL,
    midBeforeRestart.ovarianProgesteroneLaggedNmolL,
    'persisted lagged P4 matches pre-stop state',
  );

  // Restart on the same checkpoint and verify exact continuation vs uninterrupted control.
  const secondRun = await startBody(t, {
    dir: restartDir,
    reuseExistingState: true,
  });
  for (let i = 0; i < 5; i++) {
    await uninterrupted.tick();
    await secondRun.gateway.tick();
  }
  const controlFinal = uninterrupted.getState().parts.interoception;
  const restartedFinal = secondRun.gateway.getState().parts.interoception;
  assertClose(restartedFinal.ovarianEstradiolLaggedPmolL, controlFinal.ovarianEstradiolLaggedPmolL, 'restarted lagged E2 continues identically');
  assertClose(restartedFinal.ovarianProgesteroneLaggedNmolL, controlFinal.ovarianProgesteroneLaggedNmolL, 'restarted lagged P4 continues identically');
  assertClose(restartedFinal.libidoMm, controlFinal.libidoMm, 'restarted libidoMm continues identically');
  await secondRun.gateway.stop();
});

test('Gateway: steady state holds fixed point and unloaded/non-applicable manifests stay untouched', async (t) => {
  // Steady state: starting at cycleDay 5 matching lagged values stays smooth and bounded.
  const { gateway: steady } = await startBody(t, {
    manifestPath: femaleManifestPath,
    parts: {
      sleep: { sleeping: false, sleepPressureMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  await steady.tick();
  const r1 = steady.getState().parts.interoception;
  await steady.tick();
  const r2 = steady.getState().parts.interoception;
  assert.ok(Math.abs(r2.libidoMm - r1.libidoMm) < 0.05, 'steady-state female libido drifts negligibly over 1 min');

  // Male manifest: lagged ovarian fields remain null, Hill curve unchanged.
  const { gateway: male } = await startBody(t, {
    manifestPath: maleManifestPath,
    parts: {
      testes: { testosteroneRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  await male.tick();
  const maleIntero = male.getState().parts.interoception;
  assert.equal(maleIntero.ovarianEstradiolLaggedPmolL, null);
  assert.equal(maleIntero.ovarianProgesteroneLaggedNmolL, null);
  assert.equal(maleIntero.libidoMm, 50);

  // Neutral root manifest: lagged ovarian fields remain null, libido stays 0.
  const { gateway: neutral } = await startBody(t, {
    manifestPath: rootManifestPath,
    parts: {
      sleep: { sleeping: false, sleepPressureMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  await neutral.tick();
  const neutralIntero = neutral.getState().parts.interoception;
  assert.equal(neutralIntero.ovarianEstradiolLaggedPmolL, null);
  assert.equal(neutralIntero.ovarianProgesteroneLaggedNmolL, null);
  assert.equal(neutralIntero.libidoMm, 0);

  // Female with nsfwSexual: false keeps libidoMm = 0 while hormone filter stays finite and continuous.
  const { gateway: gatedOff } = await startBody(t, {
    manifestPath: femaleManifestPath,
    seedExtras: { nsfw: false, nsfwSexual: false, nsfwLactation: false },
  });
  await gatedOff.tick();
  const offIntero = gatedOff.getState().parts.interoception;
  assert.equal(offIntero.libidoMm, 0);
  assert.ok(Number.isFinite(offIntero.ovarianEstradiolLaggedPmolL));
  assert.ok(Number.isFinite(offIntero.ovarianProgesteroneLaggedNmolL));
});
