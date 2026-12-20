// 真实 Gateway 合成场景回归：明显困倦对主观 libidoMm 的温和影响、轻度困意保真与欲望-唤起分离。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { loadInteroceptionParams } from '../organs/human-organs/brain/interoception-params.ts';
import { computeSecondaryChannels } from '../organs/human-organs/brain/interoception-senses.ts';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import { checkpoint } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const maleManifestPath = join(root, 'body-modules.male.json');
const femaleManifestPath = join(root, 'body-modules.female.json');

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test context.
    }
  }
}

async function startBody(t, {
  manifestPath = maleManifestPath,
  parts = {},
  seedExtras = { nsfw: false, nsfwSexual: true, nsfwLactation: false },
  simulatedSeconds = 12 * 3600,
} = {}) {
  silence(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-libido-sleepiness-'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds,
      parts,
    }),
    ...seedExtras,
  }));
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
  });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return { gateway, dir, statePath };
}

test('Gateway: marked sleepiness gently lowers subjective libido in male and female synthetic scenarios while rested baseline stays unchanged', async (t) => {
  // Male rested vs markedly sleepy
  const { gateway: maleRested } = await startBody(t, {
    manifestPath: maleManifestPath,
    parts: {
      testes: { testosteroneRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 10, sleepOnsetDriveMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  const { gateway: maleSleepy } = await startBody(t, {
    manifestPath: maleManifestPath,
    parts: {
      testes: { testosteroneRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 90, sleepOnsetDriveMm: 90, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 1.6 },
    },
  });

  await maleRested.tick();
  await maleSleepy.tick();

  const mr = maleRested.getState().parts.interoception;
  const ms = maleSleepy.getState().parts.interoception;
  assert.ok(mr.sleepinessMm < 55, `rested male sleepiness ${mr.sleepinessMm} stays below onset`);
  assert.equal(mr.libidoMm, 50, 'rested male libido stays anchored at 50 mm');
  assert.ok(ms.sleepinessMm > 85, `sleepy male sleepiness ${ms.sleepinessMm} is markedly high`);
  assert.ok(ms.libidoMm < mr.libidoMm - 6, `marked sleepiness gently lowers male libido (${ms.libidoMm} vs ${mr.libidoMm})`);
  assert.ok(ms.libidoMm >= 38, `sleepiness effect remains gentle and bounded (${ms.libidoMm})`);
  assert.equal(mr.sexualArousalMm, 0, 'high subjective libido does not auto-create arousal');
  assert.equal(ms.sexualArousalMm, 0);

  // Female rested vs markedly sleepy (mid-cycle E2)
  const { gateway: femaleRested } = await startBody(t, {
    manifestPath: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 16.5, estradiolPmolL: 820, progesteroneNmolL: 1.5 },
      sleep: { sleeping: false, sleepPressureMm: 10, sleepOnsetDriveMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  const { gateway: femaleSleepy } = await startBody(t, {
    manifestPath: femaleManifestPath,
    parts: {
      ovaries: { cycleDay: 16.5, estradiolPmolL: 820, progesteroneNmolL: 1.5 },
      sleep: { sleeping: false, sleepPressureMm: 90, sleepOnsetDriveMm: 90, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 1.6 },
    },
  });

  await femaleRested.tick();
  await femaleSleepy.tick();

  const fr = femaleRested.getState().parts.interoception;
  const fs = femaleSleepy.getState().parts.interoception;
  assert.ok(fr.sleepinessMm < 55);
  assert.ok(fs.sleepinessMm > 85);
  const drop = fr.libidoMm - fs.libidoMm;
  assert.ok(drop > 6 && drop <= 11.25 + 1e-6, `female sleepiness drop is mild and bounded (${drop})`);
  assert.equal(fr.sexualArousalMm, 0, 'female high libido without stimulus does not auto-create arousal');

  // nsfwSexual: false still forces libidoMm = 0 regardless of sleepiness.
  const { gateway: gatedOff } = await startBody(t, {
    manifestPath: maleManifestPath,
    seedExtras: { nsfw: false, nsfwSexual: false, nsfwLactation: false },
    parts: {
      testes: { testosteroneRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 90, sleepOnsetDriveMm: 90, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 1.6 },
    },
  });
  await gatedOff.tick();
  assert.equal(gatedOff.getState().parts.interoception.libidoMm, 0);
});

test('Gateway: interoception sleepiness follows sleep.sleepOnsetDriveMm when it differs from sleepPressureMm', async (t) => {
  const { gateway: rested } = await startBody(t, {
    manifestPath: maleManifestPath,
    parts: {
      testes: { testosteroneRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 10, sleepOnsetDriveMm: 10, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  const { gateway: thermalDrive } = await startBody(t, {
    manifestPath: maleManifestPath,
    parts: {
      testes: { testosteroneRelative: 1 },
      sleep: { sleeping: false, sleepPressureMm: 10, sleepOnsetDriveMm: 100, sleepInertiaMm: 0 },
      pineal: { melatoninRelative: 0.4 },
    },
  });
  await rested.tick();
  await thermalDrive.tick();
  const r = rested.getState().parts.interoception;
  const d = thermalDrive.getState().parts.interoception;
  assert.ok(d.sleepinessMm > 70, `thermal onset drive raises sleepiness (${d.sleepinessMm})`);
  assert.ok(d.sleepinessMm > r.sleepinessMm + 50, 'onset drive drives sleepiness above pressure-only baseline');
  assert.ok(d.libidoMm < r.libidoMm - 6, `thermal onset drive gently lowers libido (${d.libidoMm} vs ${r.libidoMm})`);
});

test('interoception sleepiness falls back to sleepPressureMm when sleepOnsetDriveMm is absent', (t) => {
  t.after(() => setWorkerParameterConfig({}));
  setWorkerParameterConfig({ nsfw: false });
  const params = loadInteroceptionParams();
  const sleepinessFor = (sleep) => {
    const io = {
      dt: 60,
      simulatedSeconds: 600,
      read: (partId) => {
        if (partId === 'sleep') return sleep;
        if (partId === 'pineal') return { melatoninRelative: 1 };
        return undefined;
      },
      write: () => {},
    };
    return computeSecondaryChannels(io, undefined, params, {
      dtMin: 1,
      nsfwSexualEnabled: false,
      discomfort: 0,
      sexualArousalMm: 0,
      afterglowMm: 0,
    }).sleepinessMm;
  };
  const fallback = sleepinessFor({ sleeping: false, sleepPressureMm: 50 });
  assert.ok(Math.abs(fallback - 60) < 1e-12, `missing field falls back to sleepPressureMm (${fallback})`);
  const explicitZero = sleepinessFor({ sleeping: false, sleepPressureMm: 50, sleepOnsetDriveMm: 0 });
  assert.ok(Math.abs(explicitZero - 20) < 1e-12, `explicit 0 drive is honored, not treated as missing (${explicitZero})`);
  const explicitHigh = sleepinessFor({ sleeping: false, sleepPressureMm: 10, sleepOnsetDriveMm: 90 });
  assert.ok(Math.abs(explicitHigh - 92) < 1e-12, `finite drive overrides pressure (${explicitHigh})`);
});
