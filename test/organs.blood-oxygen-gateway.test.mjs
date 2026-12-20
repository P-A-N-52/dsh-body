import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { checkpoint, launch, makeTempDir, nsfwPackPresent } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const ventilationEntry = './organs/human-organs/lungs/ventilation.ts';

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // A previous gateway in the same test already mocked this method.
    }
  }
}

function boot(manifestPath, statePath, { defaultNsfw = false } = {}) {
  return startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
    defaultNsfw,
  });
}

function createBody(t, { parts = {}, prepare, defaultNsfw = false } = {}) {
  const base = join(tmpdir(), 'dsh-body');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'oxygen-task4.'));
  const statePath = join(dir, 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts })));
  const manifestPath = prepare ? prepare(dir) : rootManifestPath;
  silence(t);
  const gateways = [];
  t.after(async () => {
    for (const gateway of gateways) await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    statePath,
    async start() {
      const gateway = boot(manifestPath, statePath, { defaultNsfw });
      gateways.push(gateway);
      await gateway.ready;
      return gateway;
    },
  };
}

function prepareLowCapacityManifest(dir) {
  const rootManifest = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
  const sourceDir = join(root, 'organs/human-organs/lungs');
  const targetDir = join(dir, 'organs/human-organs/lungs');
  mkdirSync(targetDir, { recursive: true });
  copyFileSync(join(sourceDir, 'ventilation.ts'), join(targetDir, 'ventilation.ts'));
  const feverHelperDir = join(dir, 'organs/human-organs/brain');
  mkdirSync(feverHelperDir, { recursive: true });
  copyFileSync(
    join(root, 'organs/human-organs/brain/thermoregulation-fever.ts'),
    join(feverHelperDir, 'thermoregulation-fever.ts'),
  );
  mkdirSync(join(dir, 'lib'), { recursive: true });
  for (const path of ['lib/parameters.js', 'lib/body-files.js', 'lib/thermal-profile.js', 'json-safe.js']) {
    copyFileSync(join(root, path), join(dir, path));
  }

  const parameters = JSON.parse(
    readFileSync(join(sourceDir, 'ventilation.parameters.json'), 'utf8'),
  );
  const maxVentilation = parameters.parameters.find(
    (parameter) => parameter.id === 'lungsVentilation.maxVentilationMlMin',
  );
  assert.equal(maxVentilation.value, 60000, 'low-capacity variant starts from the root default');
  maxVentilation.value = 21600;
  writeFileSync(join(targetDir, 'ventilation.parameters.json'), JSON.stringify(parameters));

  const manifest = {
    ...rootManifest,
    startupScripts: rootManifest.startupScripts.map((path) => relative(dir, join(root, path))),
    scripts: rootManifest.scripts.map((entry) => {
      const path = typeof entry === 'string' ? entry : entry.path;
      if (path === ventilationEntry) return './organs/human-organs/lungs/ventilation.ts';
      return relative(dir, join(root, path));
    }),
  };
  const manifestPath = join(dir, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return manifestPath;
}

test('exercise and sex raise demand and ventilation with SpO2 at baseline from the first activity round', async (t) => {
  const defaultBody = await createBody(t).start();
  assert.equal(
    defaultBody.submitAction({ id: 'sex-blocked', type: 'sex', intensity: 1, durationMin: 10 }).statusCode,
    403,
    'sex must be blocked when nsfw defaults to false',
  );

  // M55：sex 分支需要 NSFW 包的 sexualResponse 模块（裸主仓未装载，202 不可达）。
  // 裸仓下 sex 侧的可用性由上方 403 断言（开关关）与下方 unavailable 分支覆盖。
  for (const type of ['exercise', ...(nsfwPackPresent() ? ['sex'] : [])]) {
    const body = createBody(t, { defaultNsfw: type === 'sex' });
    const gateway = await body.start();
    assert.equal(
      gateway.submitAction({ id: `${type}-1`, type, intensity: 1, durationMin: 10 }).statusCode,
      202,
    );

    let peakDemandMlMin = 0;
    let peakVentilationMlMin = 0;
    for (let round = 1; round <= 10; round++) {
      await gateway.tick();
      const { bloodOxygen, lungsVentilation, interoception } = gateway.getState().parts;
      peakDemandMlMin = Math.max(peakDemandMlMin, bloodOxygen.oxygenConsumptionMlMin);
      peakVentilationMlMin = Math.max(peakVentilationMlMin, lungsVentilation.ventilationMlMin);
      assert.equal(bloodOxygen.spo2Percent, 97, `${type} round ${round}: SpO2`);
      assert.equal(bloodOxygen.oxygenDeficit, 0, `${type} round ${round}: deficit`);
      assert.equal(
        bloodOxygen.oxygenSupplyMlMin,
        bloodOxygen.oxygenConsumptionMlMin,
        `${type} round ${round}: supply`,
      );
      assert.equal(interoception.dyspneaMm, 0, `${type} round ${round}: dyspnea`);
    }
    assert.equal(peakDemandMlMin, 1250, `${type}: peak demand`);
    assert.ok(
      peakVentilationMlMin > 6000,
      `${type}: ventilation must rise above resting, got ${peakVentilationMlMin}`,
    );
  }

  if (!nsfwPackPresent()) {
    const bare = createBody(t, { defaultNsfw: true });
    const gateway = await bare.start();
    assert.equal(
      gateway.submitAction({ id: 'sex-unavailable', type: 'sex', intensity: 1, durationMin: 10 }).statusCode,
      403,
      'bare repo: sex stays unavailable with the switch on because the module is not mounted',
    );
    assert.equal(Object.hasOwn(gateway.getCapabilities(), 'sex'), false,
      'bare repo: sex capability stays hidden');
  }
});

test('a meal raises duodenum nutrient exposure and the digestive oxygen demand', async (t) => {
  const body = createBody(t);
  const gateway = await body.start();
  assert.equal(
    gateway.submitAction({
      id: 'meal-1',
      type: 'eat',
      volumeMl: 300,
      energyKcal: 200,
      mealKind: 'solid',
    }).statusCode,
    202,
  );

  let digestionRound = null;
  for (let round = 1; round <= 30; round++) {
    const exposureBefore = gateway.getState().parts.duodenum.nutrientExposure;
    await gateway.tick();
    const { bloodOxygen, duodenum } = gateway.getState().parts;
    const expectedDemandMlMin = 250 * (0.6 + 0.4) + 0.1 * exposureBefore * 250;
    assert.ok(
      Math.abs(bloodOxygen.oxygenConsumptionMlMin - expectedDemandMlMin) < 1e-9,
      `round ${round}: demand ${bloodOxygen.oxygenConsumptionMlMin} != ${expectedDemandMlMin}`,
    );
    assert.equal(bloodOxygen.spo2Percent, 97, `round ${round}: SpO2`);
    if (exposureBefore > 0 && digestionRound === null) digestionRound = round;
    if (round === 30) {
      assert.ok(duodenum.nutrientExposure > 0, 'the meal must raise nutrient exposure');
    }
  }
  assert.ok(digestionRound !== null, 'digestive oxygen demand must rise above basal');
});

test('a low ventilation capacity caps supply and raises dyspnea above zero', async (t) => {
  const body = createBody(t, { prepare: prepareLowCapacityManifest });
  const gateway = await body.start();
  assert.equal(
    gateway.submitAction({
      id: 'exercise-low-capacity',
      type: 'exercise',
      intensity: 1,
      durationMin: 30,
    }).statusCode,
    202,
  );

  const expectedCapacity = (21600 * 0.058333) / 1.4;
  for (let round = 1; round <= 5; round++) {
    await gateway.tick();
    const { bloodOxygen, lungsVentilation, interoception } = gateway.getState().parts;
    if (round === 1) {
      assert.equal(bloodOxygen.oxygenConsumptionMlMin, 250 * (0.6 + 0.4));
      assert.equal(bloodOxygen.spo2Percent, 97);
      assert.equal(interoception.dyspneaMm, 0);
    }
    if (round >= 2) {
      assert.equal(bloodOxygen.oxygenConsumptionMlMin, 1250);
      assert.equal(bloodOxygen.oxygenSupplyMlMin, expectedCapacity);
      assert.equal(bloodOxygen.oxygenDeficit, (1250 - expectedCapacity) / 1250);
      assert.equal(bloodOxygen.spo2Percent, 97 * (expectedCapacity / 1250));
      assert.equal(lungsVentilation.alveolarO2CapacityMlMin, expectedCapacity);
    }
    if (round >= 3) {
      assert.equal(lungsVentilation.ventilationMlMin, 21600);
      assert.equal(lungsVentilation.alveolarO2MlMin, expectedCapacity);
      assert.ok(
        Math.abs(interoception.dyspneaMm - (100 * (1250 - expectedCapacity)) / 1250) < 1e-9,
        `round ${round}: dyspnea ${interoception.dyspneaMm}`,
      );
    }
  }
});

test('restarting on the same statePath continues the supply and demand chain', async (t) => {
  const body = createBody(t);
  let gateway = await body.start();
  assert.equal(
    gateway.submitAction({
      id: 'exercise-restart',
      type: 'exercise',
      intensity: 1,
      durationMin: 30,
    }).statusCode,
    202,
  );
  for (let round = 1; round <= 5; round++) await gateway.tick();

  const before = gateway.getState();
  assert.equal(before.parts.bloodOxygen.oxygenConsumptionMlMin, 1250);
  assert.equal(before.parts.bloodOxygen.oxygenSupplyMlMin, 1250);
  assert.equal(before.parts.bloodOxygen.spo2Percent, 97);
  assert.equal(before.parts.bloodOxygen.basalOxygenDemandMlMin, 250);
  assert.equal(before.parts.bloodOxygen.activityOxygenDemandMlMin, 1000);
  assert.equal(before.parts.bloodOxygen.digestionOxygenDemandMlMin, 0);
  assert.equal(before.parts.bloodOxygen.basalOxygenModifier, 1);
  assert.ok(
    before.parts.lungsVentilation.ventilationMlMin > 31000
      && before.parts.lungsVentilation.ventilationMlMin < 33000,
    `round-lagged CO2 storage raises PaCO2 and adds transient chemical ventilation above the metabolic baseline: ${before.parts.lungsVentilation.ventilationMlMin}`,
  );
  assert.ok(
    before.parts.bloodOxygen.paco2MmHg > 40
      && before.parts.bloodOxygen.paco2DeviationMmHg > 0
      && before.parts.bloodOxygen.co2StoreMl > 0,
    'activity step transiently stores CO2 above reference',
  );
  await gateway.stop();

  gateway = await body.start();
  const restored = gateway.getState();
  assert.equal(restored.simulatedSeconds, before.simulatedSeconds);
  assert.deepEqual(restored.parts, before.parts);

  await gateway.tick();
  const parts = gateway.getState().parts;
  assert.equal(parts.bloodOxygen.oxygenConsumptionMlMin, 1250);
  assert.equal(parts.bloodOxygen.oxygenSupplyMlMin, 1250);
  assert.equal(parts.bloodOxygen.spo2Percent, 97);
  assert.equal(parts.bloodOxygen.basalOxygenDemandMlMin, 250);
  assert.equal(parts.bloodOxygen.activityOxygenDemandMlMin, 1000);
  assert.equal(parts.bloodOxygen.basalOxygenModifier, 1);
  assert.equal(
    parts.bloodOxygen.basalOxygenDemandMlMin
      + parts.bloodOxygen.activityOxygenDemandMlMin
      + parts.bloodOxygen.digestionOxygenDemandMlMin,
    parts.bloodOxygen.oxygenConsumptionMlMin,
  );
  assert.equal(
    parts.physicalActivity.remainingExerciseMin,
    before.parts.physicalActivity.remainingExerciseMin - 1,
  );
});

test('the root body boots the endocrine parts at baseline and keeps resting demand at the T4-scaled baseline', async (t) => {
  const body = createBody(t);
  const gateway = await body.start();
  const booted = gateway.getState().parts;
  assert.deepEqual(booted.hypothalamusEndocrine, { trhRelative: 1, crhRelative: 1, carElapsedMin: null });
  assert.deepEqual(booted.pituitary, { tshRelative: 1, acthPgMl: 12, prolactinNgMl: 8, oxytocinPgMl: 2 });
  assert.deepEqual(booted.thyroid, { thyroxineRelative: 1 });
  assert.deepEqual(booted.adrenal, { cortisolNmolL: 180, aldosteroneRelative: 1 });
  const initialRegionGlycogen = {
    muscleHead: 15,
    muscleTrunk: 135,
    muscleLimbs: 150,
  };
  for (const region of ['muscleHead', 'muscleTrunk', 'muscleLimbs']) {
    assert.deepEqual(booted[region], {
      uptakeG: 0,
      glycogenG: initialRegionGlycogen[region],
      glycogenConsumedG: 0,
    }, region);
  }
  assert.equal(typeof booted.pineal.melatoninRelative, 'number');
  assert.deepEqual(booted.salivaryGlands, {
    salivaRateMlPerMin: 0.5,
    mealStimulusMin: 0,
    mouthMoistureMm: 100,
  });

  await gateway.tick();
  assert.equal(
    gateway.getState().parts.bloodOxygen.oxygenConsumptionMlMin,
    250 * (0.6 + 0.4),
  );
  assert.equal(gateway.getState().parts.bloodOxygen.oxygenDeficit, 0);
});

test('real Gateway writes the four component fields and keeps their sum equal to total demand', async (t) => {
  const body = createBody(t);
  const gateway = await body.start();
  assert.equal(
    gateway.submitAction({ id: 'component-exercise', type: 'exercise', intensity: 0.5, durationMin: 10 }).statusCode,
    202,
  );
  for (let round = 1; round <= 4; round++) {
    await gateway.tick();
    const parts = gateway.getState().parts;
    const oxygen = parts.bloodOxygen;
    assert.equal(
      oxygen.basalOxygenDemandMlMin + oxygen.activityOxygenDemandMlMin + oxygen.digestionOxygenDemandMlMin,
      oxygen.oxygenConsumptionMlMin,
      `round ${round}: component sum`,
    );
    assert.equal(oxygen.basalOxygenModifier, 1, `round ${round}: default modifier`);
    assert.equal(oxygen.basalOxygenDemandMlMin, 250, `round ${round}: basal`);
    if (round === 1) {
      assert.equal(oxygen.activityOxygenDemandMlMin, 0, 'activity writes after the round-start snapshot');
    } else {
      assert.equal(oxygen.activityOxygenDemandMlMin, 500, `round ${round}: activity component`);
    }
  }

  assert.equal(
    gateway.submitAction({
      id: 'component-meal',
      type: 'eat',
      volumeMl: 300,
      energyKcal: 200,
      mealKind: 'solid',
    }).statusCode,
    202,
  );
  for (let round = 1; round <= 12; round++) {
    const exposureBefore = gateway.getState().parts.duodenum.nutrientExposure;
    await gateway.tick();
    const oxygen = gateway.getState().parts.bloodOxygen;
    assert.equal(
      oxygen.digestionOxygenDemandMlMin,
      0.1 * exposureBefore * 250,
      `meal round ${round}: digestion component from round-start exposure`,
    );
    assert.equal(
      oxygen.basalOxygenDemandMlMin + oxygen.activityOxygenDemandMlMin + oxygen.digestionOxygenDemandMlMin,
      oxygen.oxygenConsumptionMlMin,
      `meal round ${round}: component sum`,
    );
  }
});

test('old archives without component fields backfill defaults without inverse inference', async (t) => {
  const body = createBody(t, {
    parts: {
      bloodOxygen: {
        oxygenConsumptionMlMin: 300,
        oxygenSupplyMlMin: 300,
        spo2Percent: 97,
        oxygenDeficit: 0,
      },
    },
  });
  const gateway = await body.start();
  const booted = gateway.getState().parts.bloodOxygen;
  assert.equal(booted.oxygenConsumptionMlMin, 300, 'old fields stay as archived');
  assert.equal(booted.basalOxygenDemandMlMin, 250, 'initial basal default from scaled basalMlMin');
  assert.equal(booted.activityOxygenDemandMlMin, 0);
  assert.equal(booted.digestionOxygenDemandMlMin, 0);
  assert.equal(booted.basalOxygenModifier, 1);
  assert.equal(booted.co2StoreMl, 0, 'old archive gets CO2 reference store');
  assert.equal(booted.co2ProductionMlMin, 200, 'old archive gets basal CO2 production default');
  assert.equal(booted.co2EliminationMlMin, 200, 'old archive gets basal CO2 elimination default');
  assert.equal(booted.paco2MmHg, 40);
  assert.equal(booted.paco2DeviationMmHg, 0);
  assert.equal(booted.hco3MmolL, 24);
  assert.ok(Math.abs(booted.ph - (6.1 + Math.log10(24 / (0.03 * 40)))) < 1e-12);

  await gateway.tick();
  const ticked = gateway.getState().parts.bloodOxygen;
  assert.equal(ticked.oxygenConsumptionMlMin, 250, 'next round recomputes from current inputs');
  assert.equal(ticked.basalOxygenDemandMlMin, 250);
  assert.equal(ticked.activityOxygenDemandMlMin, 0);
  assert.equal(ticked.digestionOxygenDemandMlMin, 0);
  assert.equal(ticked.basalOxygenModifier, 1);
  assert.ok(Math.abs(ticked.co2StoreMl - 0.001142857) < 1e-9, `first-round store drift ${ticked.co2StoreMl}`);
  assert.equal(ticked.co2ProductionMlMin, 200);
  assert.ok(Math.abs(ticked.co2EliminationMlMin - 199.998857) < 1e-5, `initial ventilation rounding ${ticked.co2EliminationMlMin}`);
  assert.ok(Math.abs(ticked.paco2MmHg - 40) < 1e-4);
});

test('seeded T4 and deep sleep modulate basal demand once through basalOxygenModifier', async (t) => {
  const body = createBody(t, {
    parts: {
      thyroid: { thyroxineRelative: 2 },
      sleep: {
        sleeping: true,
        sleepPressureMm: 80,
        sleepDurationMin: 180,
        sleepStage: 'deep',
        sleepInertiaMm: 0,
        wakeEvent: 'none',
        sleepOnsetDriveMm: 0,
      },
    },
  });
  const gateway = await body.start();
  await gateway.tick();
  const first = gateway.getState().parts.bloodOxygen;
  assert.ok(Math.abs(first.basalOxygenModifier - 1.4 * 0.85) < 1e-9, `modifier ${first.basalOxygenModifier}`);
  assert.ok(Math.abs(first.basalOxygenDemandMlMin - 250 * 1.4 * 0.85) < 1e-9, `basal ${first.basalOxygenDemandMlMin}`);
  assert.equal(first.activityOxygenDemandMlMin, 0);
  assert.equal(first.digestionOxygenDemandMlMin, 0);
  assert.equal(
    first.basalOxygenDemandMlMin + first.activityOxygenDemandMlMin + first.digestionOxygenDemandMlMin,
    first.oxygenConsumptionMlMin,
  );
  assert.equal(first.spo2Percent, 97);
});

test('a failed batch rolls back component writes and retry commits the round once', async (t) => {
  const dir = makeTempDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const countPath = join(dir, 'flaky-count');
  const oxygenUrl = new URL(
    '../organs/human-compartments/blood-oxygen/oxygen.ts',
    import.meta.url,
  ).href;
  const app = await launch(t, {
    seed: checkpoint({
      wallTimeMs: 0,
      simulatedSeconds: 0,
      parts: {
        bloodOxygen: {
          oxygenConsumptionMlMin: 300,
          oxygenSupplyMlMin: 300,
          spo2Percent: 97,
          oxygenDeficit: 0,
        },
      },
    }),
    modules: {
      'oxygen.mjs': `export * from '${oxygenUrl}';`,
      'flaky.mjs': `
        import { readFileSync, writeFileSync } from 'node:fs';
        export const id = 'flaky';
        export const actionTypes = [];
        export const fields = {};
        export const initialState = {};
        export function heartbeat() {
          let count = 0;
          try { count = Number(readFileSync(${JSON.stringify(countPath)}, 'utf8')) || 0; } catch {}
          count += 1;
          writeFileSync(${JSON.stringify(countPath)}, String(count));
          if (count === 1) throw new Error('planned component rollback');
        }
      `,
    },
    gatewayOptions: { now: () => 0 },
  });

  const failed = await app.tick();
  assert.deepEqual(failed, { ran: true, failed: true });
  const savedAfterFailure = JSON.parse(readFileSync(app.statePath, 'utf8'));
  assert.equal(savedAfterFailure.snapshot.simulatedSeconds, 0);
  const basePh = 6.1 + Math.log10(24 / (0.03 * 40));
  assert.deepEqual(savedAfterFailure.snapshot.parts.bloodOxygen, {
    oxygenConsumptionMlMin: 300,
    oxygenSupplyMlMin: 300,
    spo2Percent: 97,
    oxygenDeficit: 0,
    basalOxygenDemandMlMin: 250,
    activityOxygenDemandMlMin: 0,
    digestionOxygenDemandMlMin: 0,
    basalOxygenModifier: 1,
    co2StoreMl: 0,
    co2ProductionMlMin: 200,
    co2EliminationMlMin: 200,
    paco2MmHg: 40,
    paco2DeviationMmHg: 0,
    hco3MmolL: 24,
    ph: basePh,
  });

  const retried = await app.tick();
  assert.deepEqual(retried, { ran: true, failed: false });
  const state = app.gateway.getState();
  const committed = state.parts.bloodOxygen;
  assert.equal(committed.oxygenConsumptionMlMin, 250);
  assert.equal(committed.basalOxygenDemandMlMin, 250);
  assert.equal(committed.activityOxygenDemandMlMin, 0);
  assert.equal(committed.digestionOxygenDemandMlMin, 0);
  assert.equal(committed.basalOxygenModifier, 1);
  assert.equal(state.simulatedSeconds, 60);
});
