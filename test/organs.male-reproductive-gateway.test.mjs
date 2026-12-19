import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { readManifest } from '../gateway/config.js';
import { checkpoint, nsfwPackPresent } from '../test-support/harness.mjs';

// M55：sexual-response 随 NSFW 内容仓分发；裸主仓未装载时，依赖它结算高潮/不应期
// 的用例显式跳过（装包口径由副仓 test/organs.sexual-response-gateway.test.mjs 覆盖）。
const packMounted = nsfwPackPresent();
const requiresPack = { skip: packMounted ? false : 'requires the dsh-body-nsfw pack (sexual-response organ not mounted)' };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const maleManifestPath = join(root, 'body-modules.male.json');
const femaleManifestPath = join(root, 'body-modules.female.json');
const oneMinuteArousalRise = 1 - 2 ** (-1 / 5);
const expectedMaleLibido = (t) => (t > 0 ? 56.25 / (1 + (0.5 / t) ** 3) : 0);

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // A previous gateway in the same test already mocked this method.
    }
  }
}

function arousalState(arousalMm) {
  return {
    arousalMm,
    phase: 'plateau',
    remainingSexMin: 0,
    sexIntensity: 0,
    lastOrgasmAtSimMin: null,
  };
}

function boot(statePath, { defaultNsfw = true, manifestPath = maleManifestPath } = {}) {
  return startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
    defaultNsfw,
  });
}

async function startBody(t, {
  parts = {},
  defaultNsfw = true,
  manifestPath = maleManifestPath,
  seedExtras = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-male-'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify({
    ...checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts,
    }),
    ...seedExtras,
  }));
  silence(t);
  const gateway = boot(statePath, { defaultNsfw, manifestPath });
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;
  return { gateway, dir, statePath };
}

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

test('the male manifest boots with testes, epididymis and reward', async (t) => {
  const { gateway: safeGateway } = await startBody(t, { defaultNsfw: false });
  assert.equal(Object.hasOwn(safeGateway.getCapabilities(), 'sex'), false);
  assert.equal(Object.hasOwn(safeGateway.getCapabilities(), 'orgasm'), false);
  assert.equal(safeGateway.submitAction({ id: 'male-sex-403', type: 'sex', intensity: 1, durationMin: 10 }).statusCode, 403);
  assert.equal(safeGateway.submitAction({ id: 'male-orgasm-403', type: 'orgasm' }).statusCode, 403);

  const { gateway } = await startBody(t);
  const parts = gateway.getState().parts;

  assert.equal(Object.keys(parts).length, readManifest(maleManifestPath).scripts.length);
  assert.equal(Object.hasOwn(parts, 'sexualResponse'), packMounted);
  assert.deepEqual(parts.testes, { testosteroneRelative: 1, sleepDebtDays: 0 });
  assert.deepEqual(parts.reward, {
    wantingMm: 25,
    hedonicMm: 15,
    satietyMm: 0,
    foodCraving: {
      active: false,
      foodId: null,
      displayName: null,
      intensityMm: 0,
      startedAtSimMin: null,
      expiresAtSimMin: null,
      cooldownUntilSimMin: 0,
      hungryStreakMin: 0,
      episodeCount: 0,
      lastFoodId: null,
      recentFoodIds: [],
    },
  });
  assert.deepEqual(parts.epididymis, { spermStorageMl: 0, ejaculatedMl: 0 });
  assert.ok(packMounted ? parts.sexualResponse : parts.interoception, 'pack adds sexualResponse; bare repo still boots interoception');
  assert.ok(parts.interoception, 'interoception must be loaded');
  const initialRegionGlycogen = {
    muscleHead: 15,
    muscleTrunk: 135,
    muscleLimbs: 150,
  };
  for (const region of ['muscleHead', 'muscleTrunk', 'muscleLimbs']) {
    assert.deepEqual(parts[region], {
      uptakeG: 0,
      glycogenG: initialRegionGlycogen[region],
      glycogenConsumedG: 0,
    }, region);
  }
  if (packMounted) {
    assert.deepEqual(gateway.getCapabilities().sex, ['physicalActivity', 'sexualResponse']);
    assert.deepEqual(gateway.getCapabilities().orgasm, ['sexualResponse']);
  } else {
    assert.equal(Object.hasOwn(gateway.getCapabilities(), 'sex'), false);
    assert.equal(Object.hasOwn(gateway.getCapabilities(), 'orgasm'), false);
  }
});

test('seeded high testosterone raises the arousal target and libidoMm', requiresPack, async (t) => {
  const baseline = await startBody(t);
  const high = await startBody(t, { parts: { testes: { testosteroneRelative: 2 } } });

  for (const [id, body] of [['baseline-sex', baseline], ['high-sex', high]]) {
    assert.equal(
      body.gateway.submitAction({ id, type: 'sex', intensity: 1, durationMin: 30 }).statusCode,
      202,
    );
    await body.gateway.tick();
  }

  const baselineParts = baseline.gateway.getState().parts;
  const highParts = high.gateway.getState().parts;
  assert.equal(baselineParts.interoception.libidoMm, 50);
  assertClose(highParts.interoception.libidoMm, expectedMaleLibido(2), 'bounded male libido at T=2', 1e-9);
  assert.ok(highParts.interoception.libidoMm > baselineParts.interoception.libidoMm);
  assert.ok(highParts.interoception.libidoMm < 56.25);

  const baselineTarget = baselineParts.sexualResponse.arousalMm / oneMinuteArousalRise;
  assertClose(baselineTarget, 100, 'relative testosterone 1 keeps the arousal target at 100', 1e-9);
  assert.ok(highParts.sexualResponse.arousalMm <= 100, 'arousal must stay clamped <= 100');
  assert.ok(
    highParts.sexualResponse.arousalMm > baselineParts.sexualResponse.arousalMm,
    'the high-testosterone arousal must rise faster in the same round',
  );
  assert.ok(
    highParts.testes.testosteroneRelative > 1.5,
    'the seeded testosterone starts decaying toward baseline',
  );
});

test('a seeded orgasm drains sperm storage one round later and recovery follows', requiresPack, async (t) => {
  const { gateway } = await startBody(t, {
    parts: {
      sexualResponse: arousalState(80),
      epididymis: { spermStorageMl: 3, ejaculatedMl: 0 },
    },
  });
  assert.equal(gateway.submitAction({ id: 'male-orgasm', type: 'orgasm' }).statusCode, 202);

  await gateway.tick();
  let parts = gateway.getState().parts;
  assert.equal(parts.sexualResponse.lastOrgasmAtSimMin, 1);
  assert.equal(parts.sexualResponse.phase, 'orgasm');
  assert.equal(parts.epididymis.ejaculatedMl, 0, 'the orgasm round only records the event');
  const storedBeforeEjaculation = parts.epididymis.spermStorageMl;
  assertClose(storedBeforeEjaculation, 3.002, 'the orgasm round still recovers for one minute');

  await gateway.tick();
  parts = gateway.getState().parts;
  assert.equal(
    parts.epididymis.ejaculatedMl,
    storedBeforeEjaculation,
    'the next round drains the round-start storage',
  );
  assert.equal(parts.epididymis.spermStorageMl, 0);

  await gateway.tick();
  parts = gateway.getState().parts;
  assert.equal(parts.epididymis.ejaculatedMl, 0);
  assertClose(parts.epididymis.spermStorageMl, 0.002, 'recovery resumes');

  await gateway.tick();
  parts = gateway.getState().parts;
  assertClose(parts.epididymis.spermStorageMl, 0.004, 'recovery keeps accumulating');
});

test('a restart continues testosterone, sperm recovery and the orgasm record', requiresPack, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-male-restart-'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts: {
      testes: { testosteroneRelative: 2 },
      sexualResponse: arousalState(80),
      epididymis: { spermStorageMl: 3, ejaculatedMl: 0 },
    },
  })));
  silence(t);
  let gateway = boot(statePath);
  t.after(async () => {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await gateway.ready;

  assert.equal(gateway.submitAction({ id: 'restart-orgasm', type: 'orgasm' }).statusCode, 202);
  await gateway.tick();
  await gateway.tick();
  const beforeRestart = gateway.getState();
  assert.equal(beforeRestart.parts.epididymis.spermStorageMl, 0);
  assert.equal(beforeRestart.parts.sexualResponse.lastOrgasmAtSimMin, 1);
  const testosteroneBefore = beforeRestart.parts.testes.testosteroneRelative;
  await gateway.stop();

  gateway = boot(statePath);
  await gateway.ready;
  const restored = gateway.getState();
  assert.equal(restored.simulatedSeconds, beforeRestart.simulatedSeconds);
  assert.deepEqual(restored.parts, beforeRestart.parts);

  await gateway.tick();
  const after = gateway.getState().parts;
  assertClose(after.epididymis.spermStorageMl, 0.002, 'recovery continues after restart');
  assert.equal(after.epididymis.ejaculatedMl, 0, 'the old orgasm must not drain twice');
  assert.equal(after.sexualResponse.lastOrgasmAtSimMin, 1);
  assert.ok(
    after.testes.testosteroneRelative < testosteroneBefore,
    'testosterone keeps decaying toward baseline',
  );
});

test('Gateway verifies bounded male testosterone libido curve and preserves female ovarian libido path', async (t) => {
  const levels = [0.2, 0.3, 0.5, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.5, 2];
  const readings = new Map();

  for (const level of levels) {
    const { gateway } = await startBody(t, {
      parts: { testes: { testosteroneRelative: level } },
      seedExtras: { nsfw: false, nsfwSexual: true, nsfwLactation: false },
    });
    await gateway.tick();
    const libidoMm = gateway.getState().parts.interoception.libidoMm;
    readings.set(level, libidoMm);
    assertClose(libidoMm, expectedMaleLibido(level), `Gateway male libido at T=${level}`, 1e-9);
  }

  assert.equal(readings.get(1), 50, 'normal point T=1 stays anchored at 50 mm');

  const lowSlope = (readings.get(0.7) - readings.get(0.3)) / 0.4;
  const normalSlope = (readings.get(1.2) - readings.get(0.8)) / 0.4;
  const circadianSlope = (readings.get(1.1) - readings.get(0.9)) / 0.2;
  const highSlope = (readings.get(2) - readings.get(1)) / 1;

  assert.ok(lowSlope > 70, `low-T zone drops steeply (${lowSlope})`);
  assert.ok(normalSlope < 25, `normal range flattens vs old 100 mm/1 linear slope (${normalSlope})`);
  assert.ok(circadianSlope < 25, `circadian band flattens (${circadianSlope})`);
  assert.ok(highSlope < 10, `above-normal range saturates (${highSlope})`);
  assert.ok(lowSlope > normalSlope * 3, 'low-T drop slope must exceed normal-range slope');
  assert.ok(readings.get(0.5) < 30 && readings.get(0.3) < 12, 'low testosterone visibly lowers libido');
  assert.ok(readings.get(2) > readings.get(1) && readings.get(2) < 56.25, 'high testosterone stays bounded');

  // Female ovarian path remains unchanged in a real Gateway run (both default cycle state and seeded E2/P4).
  const { gateway: femaleGateway } = await startBody(t, {
    manifestPath: femaleManifestPath,
    seedExtras: { nsfw: false, nsfwSexual: true, nsfwLactation: false },
  });
  const roundStartOvaries = femaleGateway.getState().parts.ovaries;
  await femaleGateway.tick();
  const femaleParts = femaleGateway.getState().parts;
  const expectedFemaleLibido = Math.min(
    100,
    Math.max(
      0,
      20
        + 48 * Math.pow(Math.max(0, roundStartOvaries.estradiolPmolL - 120) / 700, 0.75)
        - 1.15 * Math.max(0, roundStartOvaries.progesteroneNmolL - 4),
    ),
  );
  assertClose(femaleParts.interoception.libidoMm, expectedFemaleLibido, 'female ovarian libido unchanged', 1e-9);
});

test('Gateway verifies reward prlSatietyHold across all (nsfwSexual, nsfwLactation) switch combinations', async (t) => {
  const expectedHoldFromZero = 30 * (1 - 2 ** (-1 / 40));
  const expectedHoldFromHigh = 30 + (78 - 30) * 2 ** (-1 / 40);
  const expectedDecayWithoutHold = 78 * 2 ** (-1 / 40);

  const combos = [
    { label: 'both-on', seedExtras: { nsfw: false, nsfwSexual: true, nsfwLactation: true }, holdActive: true, libidoActive: true },
    { label: 'sexual-only', seedExtras: { nsfw: false, nsfwSexual: true, nsfwLactation: false }, holdActive: true, libidoActive: true },
    { label: 'lactation-only', seedExtras: { nsfw: false, nsfwSexual: false, nsfwLactation: true }, holdActive: true, libidoActive: false },
    { label: 'both-off', seedExtras: { nsfw: false, nsfwSexual: false, nsfwLactation: false }, holdActive: false, libidoActive: false },
  ];

  const fromZeroResults = {};
  const fromHighResults = {};

  for (const combo of combos) {
    const zeroBody = await startBody(t, {
      parts: {
        pituitary: { prolactinNgMl: 32, oxytocinPgMl: 2 },
        reward: { wantingMm: 25, hedonicMm: 15, satietyMm: 0 },
      },
      seedExtras: combo.seedExtras,
    });
    await zeroBody.gateway.tick();
    const zeroParts = zeroBody.gateway.getState().parts;
    fromZeroResults[combo.label] = zeroParts.reward.satietyMm;

    assertClose(
      zeroParts.reward.satietyMm,
      combo.holdActive ? expectedHoldFromZero : 0,
      `${combo.label} from-zero satietyMm`,
      1e-9,
    );
    if (combo.libidoActive) {
      assert.ok(zeroParts.interoception.libidoMm > 0, `${combo.label} keeps libidoMm active`);
    } else {
      assert.equal(zeroParts.interoception.libidoMm, 0, `${combo.label} silences libidoMm`);
    }

    const highBody = await startBody(t, {
      parts: {
        pituitary: { prolactinNgMl: 32, oxytocinPgMl: 2 },
        reward: { wantingMm: 25, hedonicMm: 15, satietyMm: 78 },
      },
      seedExtras: combo.seedExtras,
    });
    await highBody.gateway.tick();
    const highParts = highBody.gateway.getState().parts;
    fromHighResults[combo.label] = highParts.reward.satietyMm;

    assertClose(
      highParts.reward.satietyMm,
      combo.holdActive ? expectedHoldFromHigh : expectedDecayWithoutHold,
      `${combo.label} from-high satietyMm`,
      1e-9,
    );
  }

  assert.equal(fromZeroResults['sexual-only'], fromZeroResults['both-on']);
  assert.equal(fromZeroResults['lactation-only'], fromZeroResults['both-on']);
  assert.equal(fromZeroResults['both-off'], 0);
  assert.ok(fromHighResults['sexual-only'] > fromHighResults['both-off']);
  assert.equal(fromHighResults['sexual-only'], fromHighResults['both-on']);
  assert.equal(fromHighResults['lactation-only'], fromHighResults['both-on']);
});
