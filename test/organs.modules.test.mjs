import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

import { readManifest, readManifestFile } from '../gateway/config.js';
import { createFieldRegistry } from '../gateway/operations.js';
import { setWorkerParameterConfig } from '../lib/parameters.js';
import { initialize as resetPartsInitialize } from '../startup/reset-parts.js';
import { nsfwPackPresent } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const organModules = [
  ['legacy stomach motility', 'stomach', '../organs/human-organs/stomach/motility.ts'],
  ['esophagus', 'esophagus', '../organs/human-organs/esophagus/esophagus.ts'],
  ['stomach hydration', 'stomach', '../organs/human-organs/stomach/hydration.ts'],
  ['stomach ghrelin', 'stomachGhrelin', '../organs/human-organs/stomach/ghrelin.ts'],
  ['gastric sensory', 'stomachSensory', '../organs/human-organs/stomach/gastric-sensory.ts'],
  ['duodenum', 'duodenum', '../organs/human-organs/duodenum/nutrient-exposure.ts'],
  ['salivary glands', 'salivaryGlands', '../organs/human-organs/salivary-glands/saliva.ts'],
  ['small intestine', 'smallIntestine', '../organs/human-organs/small-intestine/water-absorption.ts'],
  ['body fluid', 'bodyFluid', '../organs/human-compartments/body-water/water.ts'],
  ['body composition', 'bodyComposition', '../organs/human-compartments/body-composition/composition.ts'],
  ['energy balance', 'energyBalance', '../organs/human-compartments/energy-balance/energy-balance.ts'],
  ['heart', 'heart', '../organs/human-organs/heart/heart.ts'],
  ['blood', 'blood', '../organs/human-compartments/blood/blood.ts'],
  ['blood oxygen', 'bloodOxygen', '../organs/human-compartments/blood-oxygen/oxygen.ts'],
  ['glucose', 'glucose', '../organs/human-compartments/glucose/glucose.ts'],
  ['liver', 'liver', '../organs/human-organs/liver/glycogen.ts'],
  ['kidney gluconeogenesis', 'kidneyGluconeogenesis', '../organs/human-organs/kidney/gluconeogenesis.ts'],
  ['pancreas endocrine', 'pancreasEndocrine', '../organs/human-organs/pancreas/insulin.ts'],
  ['kidney glucose', 'kidneyGlucose', '../organs/human-organs/kidney/glucose-excretion.ts'],
  ['hypothalamus ADH', 'hypothalamusAdh', '../organs/human-organs/brain/hypothalamus-adh.ts'],
  ['hypothalamus thirst', 'hypothalamusThirst', '../organs/human-organs/brain/hypothalamus-thirst.ts'],
  ['hypothalamus endocrine', 'hypothalamusEndocrine', '../organs/human-organs/brain/hypothalamus-endocrine.ts'],
  ['pituitary', 'pituitary', '../organs/human-organs/brain/pituitary.ts'],
  ['thyroid', 'thyroid', '../organs/human-organs/thyroid/thyroid.ts'],
  ['adrenal', 'adrenal', '../organs/human-organs/adrenal/cortisol.ts'],
  ['parathyroid', 'parathyroid', '../organs/human-organs/parathyroid/parathyroid.ts'],
  ['blood calcium', 'bloodCalcium', '../organs/human-compartments/calcium/calcium.ts'],
  ['pineal', 'pineal', '../organs/human-organs/pineal/melatonin.ts'],
  ['kidney', 'kidney', '../organs/human-organs/kidney/urine-production.ts'],
  ['bladder', 'bladder', '../organs/human-organs/bladder/storage.ts'],
  ['interoception', 'interoception', '../organs/human-organs/brain/interoception.ts'],
  ['climate', 'climate', '../organs/body-inputs/climate.ts'],
  ['clothing', 'clothing', '../organs/body-inputs/clothing.ts'],
  ['thermoregulation', 'thermoregulation', '../organs/human-organs/brain/thermoregulation.ts'],
  ['sleep', 'sleep', '../organs/human-organs/brain/sleep.ts'],
  ['autonomic', 'autonomic', '../organs/human-organs/brain/autonomic.ts'],
  ['brain notify', 'brainNotify', '../organs/human-organs/brain/notify.ts'],
  ['skeletal muscle activity', 'physicalActivity', '../organs/human-organs/skeletal-muscle/activity.ts'],
  ['skeletal muscle glucose uptake', 'muscleGlucose', '../organs/human-organs/skeletal-muscle/glucose-uptake.ts'],
  ['skeletal muscle condition', 'muscleCondition', '../organs/human-organs/skeletal-muscle/condition.ts'],
  ['skeletal muscle head region', 'muscleHead', '../organs/human-organs/skeletal-muscle/regions/head.ts'],
  ['skeletal muscle trunk region', 'muscleTrunk', '../organs/human-organs/skeletal-muscle/regions/trunk.ts'],
  ['skeletal muscle limb region', 'muscleLimbs', '../organs/human-organs/skeletal-muscle/regions/limbs.ts'],
  ['mammary glands', 'mammaryGlands', '../organs/human-organs/mammary-glands/milk.ts'],
  ['breast composition', 'breastComposition', '../organs/human-organs/mammary-glands/composition.ts'],
  ['testes', 'testes', '../organs/human-organs/testes/testosterone.ts'],
  ['epididymis', 'epididymis', '../organs/human-organs/epididymis/storage.ts'],
  ['skin sweat', 'skin', '../organs/human-organs/skin/sweat.ts'],
  ['lungs respiratory water loss', 'lungs', '../organs/human-organs/lungs/respiratory-water-loss.ts'],
  ['lungs ventilation', 'lungsVentilation', '../organs/human-organs/lungs/ventilation.ts'],
  ['fever drive', 'feverDrive', '../organs/human-organs/immune/fever-drive.ts'],
  ['hypothalamus ADH central DI', 'hypothalamusAdh', '../organs/human-organs/brain/hypothalamus-adh-di-central.ts'],
  ['kidney central DI', 'kidney', '../organs/human-organs/kidney/urine-production-di-central.ts'],
  ['kidney nephrogenic DI', 'kidney', '../organs/human-organs/kidney/urine-production-di-nephrogenic.ts'],
];

for (const [label, expectedId, modulePath] of organModules) {
  test(`${label} exports the organ module contract`, async () => {
    const module = await import(modulePath);
    assert.equal(module.id, expectedId);
    assert.equal(typeof module.heartbeat, 'function');
    assert.ok(module.initialState && typeof module.initialState === 'object');
    assert.ok(module.fields && typeof module.fields === 'object');
    assert.ok(Array.isArray(module.actionTypes));
  });
}

test('the root manifest lists forty-nine scripts including climate, clothing, both composition readouts, energy balance, muscle condition and fever drive', () => {
  const manifest = JSON.parse(readFileSync(new URL('../body-modules.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts.length, 49);
  assert.ok(manifest.scripts.includes('./organs/body-inputs/climate.ts'));
  assert.ok(manifest.scripts.includes('./organs/body-inputs/clothing.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/body-composition/composition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/energy-balance/energy-balance.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/mammary-glands/composition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/sleep.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/autonomic.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/reward.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/esophagus/esophagus.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/colon/colon.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/stomach/hydration.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/glucose/glucose.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/liver/glycogen.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/kidney/gluconeogenesis.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/pancreas/insulin.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/kidney/glucose-excretion.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/activity.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/glucose-uptake.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/condition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/regions/head.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/regions/trunk.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/regions/limbs.ts'));
  assert.equal(manifest.scripts.includes('./organs/human-organs/sexual-response/response.ts'), false);
  assert.ok(manifest.scripts.includes('./organs/human-organs/skin/sweat.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/lungs/respiratory-water-loss.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/heart/heart.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/blood/blood.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/blood-oxygen/oxygen.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/lungs/ventilation.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/immune/fever-drive.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/thermoregulation.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/hypothalamus-endocrine.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/pituitary.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/thyroid/thyroid.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/adrenal/cortisol.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/parathyroid/parathyroid.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/calcium/calcium.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/pineal/melatonin.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/salivary-glands/saliva.ts'));
  assert.equal(manifest.scripts.includes('./organs/human-organs/stomach/motility.ts'), false);
  assert.equal(manifest.scripts.includes('./organs/human-organs/mammary-glands/milk.ts'), false);
  assert.equal(manifest.scripts.includes('./organs/human-organs/testes/testosterone.ts'), false);
  assert.equal(manifest.scripts.includes('./organs/human-organs/epididymis/storage.ts'), false);
});

test('the female manifest lists fifty-two scripts with the glucose variant, reward, parathyroid calcium, mammary glands, breast composition, energy balance, muscle condition and fever drive', () => {
  const manifest = JSON.parse(readFileSync(new URL('../body-modules.female.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts.length, 52);
  assert.equal(manifest.scripts.includes('./organs/human-organs/sexual-response/response.ts'), false);
  assert.ok(manifest.scripts.includes('./organs/body-inputs/climate.ts'));
  assert.ok(manifest.scripts.includes('./organs/body-inputs/clothing.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/body-composition/composition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/energy-balance/energy-balance.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/mammary-glands/composition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/brain/reward.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/glucose/glucose.female.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/kidney/gluconeogenesis.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/regions/head.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/regions/trunk.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/regions/limbs.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/skeletal-muscle/condition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/mammary-glands/milk.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/immune/fever-drive.ts'));
  assert.equal(manifest.scripts.includes('./organs/human-compartments/glucose/glucose.ts'), false);
});

test('the male manifest adds only testes and epididymis to the root list', () => {
  const rootManifest = JSON.parse(readFileSync(new URL('../body-modules.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(readFileSync(new URL('../body-modules.male.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts.length, 51);
  assert.equal(manifest.scripts.includes('./organs/human-organs/sexual-response/response.ts'), false);
  assert.equal(manifest.scripts.length, rootManifest.scripts.length + 2);
  assert.ok(manifest.scripts.includes('./organs/human-compartments/body-composition/composition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-compartments/energy-balance/energy-balance.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/mammary-glands/composition.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/testes/testosterone.ts'));
  assert.ok(manifest.scripts.includes('./organs/human-organs/epididymis/storage.ts'));
  assert.deepEqual(
    manifest.scripts.filter((entry) => !rootManifest.scripts.includes(entry)).sort(),
    [
      './organs/human-organs/epididymis/storage.ts',
      './organs/human-organs/testes/testosterone.ts',
    ],
  );
  for (const femaleEntry of [
    './organs/human-compartments/glucose/glucose.female.ts',
    './organs/human-compartments/body-water/water.female.ts',
    './organs/human-organs/ovaries/menstrual-cycle.ts',
    './organs/human-organs/uterus/uterus.ts',
    './organs/human-organs/mammary-glands/milk.ts',
  ]) {
    assert.equal(manifest.scripts.includes(femaleEntry), false, `male manifest must not load ${femaleEntry}`);
  }
});

test('duodenum treats a missing or invalid stomach reading as zero exposure', async () => {
  const { heartbeat } = await import('../organs/human-organs/duodenum/nutrient-exposure.ts');
  for (const stomach of [undefined, { emptiedKcal: -5 }, { emptiedKcal: Number.NaN }]) {
    let written;
    heartbeat({
      read: (id) => (id === 'stomach' ? stomach : undefined),
      actions: [],
      dt: 60,
      simulatedSeconds: 60,
      write: (next) => { written = next; },
    });
    assert.equal(written.nutrientExposure, 0);
  }
});

test('duodenum filters 10 kcal/min with the 20 min time constant', async () => {
  const { heartbeat } = await import('../organs/human-organs/duodenum/nutrient-exposure.ts');
  let written;
  heartbeat({
    read: (id) => (id === 'stomach' ? { emptiedKcal: 10 } : undefined),
    actions: [],
    dt: 60,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
  });
  assert.ok(Math.abs(written.nutrientExposure - 10 * (1 - Math.exp(-0.05))) < 1e-12);
});

function duodenumRound(heartbeat, { stomach, salivaryGlands, state, dt = 60 } = {}) {
  const writes = [];
  heartbeat({
    read: (partId) => {
      if (partId === 'duodenum') return state;
      if (partId === 'stomach') return stomach;
      if (partId === 'salivaryGlands') return salivaryGlands;
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: dt,
    write: (next) => { writes.push(next); },
  });
  return writes[writes.length - 1];
}

function assertClose(actual, expected, label, tolerance = 1e-12) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

test('duodenum applies the salivary amylase gain to carbohydrate meals', async () => {
  const { heartbeat } = await import('../organs/human-organs/duodenum/nutrient-exposure.ts');
  const base = 10 * (1 - Math.exp(-0.05));

  const basal = duodenumRound(heartbeat, {
    stomach: { emptiedKcal: 10, emptiedCarbohydrateG: 5 },
    salivaryGlands: { salivaRateMlPerMin: 0.5 },
  });
  assertClose(basal.nutrientExposure, base * 1.05, 'basal saliva gain');

  const stimulated = duodenumRound(heartbeat, {
    stomach: { emptiedKcal: 10, emptiedCarbohydrateG: 5 },
    salivaryGlands: { salivaRateMlPerMin: 1.5 },
  });
  assertClose(stimulated.nutrientExposure, base * 1.15, 'stimulated saliva gain');

  const second = duodenumRound(heartbeat, {
    stomach: { emptiedKcal: 10, emptiedCarbohydrateG: 5 },
    salivaryGlands: { salivaRateMlPerMin: 1.5 },
    state: stimulated,
  });
  assertClose(
    second.nutrientExposure,
    stimulated.nutrientExposure
      + (1 - Math.exp(-0.05)) * (10 * 1.15 - stimulated.nutrientExposure),
    'gain applies to arrival rather than compounding on the state',
  );
});

test('duodenum leaves non-carbohydrate meals unchanged', async () => {
  const { heartbeat } = await import('../organs/human-organs/duodenum/nutrient-exposure.ts');
  const base = 10 * (1 - Math.exp(-0.05));
  for (const [label, stomach] of [
    ['no carbohydrate field', { emptiedKcal: 10 }],
    ['zero carbohydrate', { emptiedKcal: 10, emptiedCarbohydrateG: 0 }],
    ['invalid carbohydrate', { emptiedKcal: 10, emptiedCarbohydrateG: Number.NaN }],
  ]) {
    const written = duodenumRound(heartbeat, {
      stomach,
      salivaryGlands: { salivaRateMlPerMin: 1.5 },
    });
    assertClose(written.nutrientExposure, base, label);
  }
});

test('duodenum uses zero salivary gain when salivaryGlands is missing', async () => {
  const { heartbeat } = await import('../organs/human-organs/duodenum/nutrient-exposure.ts');
  const base = 10 * (1 - Math.exp(-0.05));
  for (const salivaryGlands of [undefined, null]) {
    const written = duodenumRound(heartbeat, {
      stomach: { emptiedKcal: 10, emptiedCarbohydrateG: 5 },
      salivaryGlands,
    });
    assertClose(written.nutrientExposure, base, String(salivaryGlands));
  }
  assertClose(
    duodenumRound(heartbeat, {
      stomach: { emptiedKcal: 10, emptiedCarbohydrateG: 5 },
    }).nutrientExposure,
    base,
    'absent read',
  );
});

test('duodenum rejects an invalid saliva rate for carbohydrate meals', async () => {
  const { heartbeat } = await import('../organs/human-organs/duodenum/nutrient-exposure.ts');
  for (const [label, salivaryGlands] of [
    ['empty part', {}],
    ['string rate', { salivaRateMlPerMin: '1.5' }],
    ['NaN rate', { salivaRateMlPerMin: Number.NaN }],
    ['infinite rate', { salivaRateMlPerMin: Number.POSITIVE_INFINITY }],
    ['negative rate', { salivaRateMlPerMin: -0.1 }],
    ['non-object part', 'salivaryGlands'],
  ]) {
    const writes = [];
    assert.throws(
      () => heartbeat({
        read: (partId) => {
          if (partId === 'stomach') return { emptiedKcal: 10, emptiedCarbohydrateG: 5 };
          if (partId === 'salivaryGlands') return salivaryGlands;
          return undefined;
        },
        actions: [],
        dt: 60,
        simulatedSeconds: 60,
        write: (next) => { writes.push(next); },
      }),
      /salivaryGlands/,
      label,
    );
    assert.equal(writes.length, 0, `${label}: must not write`);
  }
});

test('interoception incretin saturation separates exposure trajectories and defaults to off', async (t) => {
  t.after(() => setWorkerParameterConfig());

  // Same duodenum trajectory, gain off: hunger/fullness equal the pre-saturation values.
  const modulePath = '../organs/human-organs/brain/interoception.ts';
  const off = await import(`${modulePath}?incretin-off`);
  const exposure = 3;
  const offRound = interoceptionRound(off.heartbeat, { duodenum: { nutrientExposure: exposure } });
  assert.ok(offRound.fullness > 0);

  // Gain on: same trajectory scores higher, and a higher trajectory scores higher still.
  setWorkerParameterConfig({ parameters: { 'interoception.fullness.incretinGain': 6 } });
  const on = await import(`${modulePath}?incretin-on`);
  const onRound = interoceptionRound(on.heartbeat, { duodenum: { nutrientExposure: exposure } });
  assert.ok(onRound.fullness > offRound.fullness, 'enabling the gain must raise fullness on the same trajectory');
  const higher = interoceptionRound(on.heartbeat, { duodenum: { nutrientExposure: exposure * 2 } });
  assert.ok(higher.fullness > onRound.fullness, 'higher exposure must raise fullness further');
  // The increment shrinks as exposure grows (saturation), but never reverses.
  const evenHigher = interoceptionRound(on.heartbeat, { duodenum: { nutrientExposure: exposure * 4 } });
  assert.ok(evenHigher.fullness >= higher.fullness, 'saturation is monotone non-decreasing');
});

function interoceptionRound(heartbeat, { duodenum, dt = 60 } = {}) {
  let written;
  heartbeat({
    read: (partId) => {
      if (partId === 'duodenum') return duodenum;
      if (partId === 'stomach') return { deliveredWaterMl: 0, lastIntakeAt: null };
      return undefined;
    },
    actions: [],
    dt,
    simulatedSeconds: 60,
    write: (next) => { written = next; },
  });
  return written;
}

function collectParameterFilesLoadedByScripts(scriptPaths) {
  const visited = new Set();
  const parameterFiles = new Set();
  const queue = scriptPaths.map((scriptPath) => resolve(scriptPath));

  while (queue.length > 0) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);

    const source = readFileSync(file, 'utf8');
    const dir = dirname(file);
    for (const match of source.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g)) {
      const target = resolve(dir, match[1]);
      if (target.endsWith('.ts') || target.endsWith('.js') || target.endsWith('.mjs')) {
        queue.push(target);
      }
    }
    for (const match of source.matchAll(/new URL\(\s*['"]([^'"]+\.parameters\.json)['"]\s*,\s*import\.meta\.url\s*\)/g)) {
      parameterFiles.add(resolve(dir, match[1]));
    }
  }

  return parameterFiles;
}

function collectAllParameterFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectAllParameterFiles(fullPath));
    else if (entry.isFile() && entry.name.endsWith('.parameters.json')) files.push(fullPath);
  }
  return files;
}

const lipidOptionalSexualCount = [
  'organs/human-organs/sexual-response/response.ts',
  'organs/human-organs/sexual-response/desire.ts',
].filter((file) => existsSync(join(root, file))).length;

for (const { file, scriptCount, parameterCount, transferPartCount } of [
  { file: 'body-modules.json', scriptCount: 49, parameterCount: 44, transferPartCount: 15 },
  { file: 'body-modules.female.json', scriptCount: 52, parameterCount: 47, transferPartCount: 17 },
  { file: 'body-modules.male.json', scriptCount: 51, parameterCount: 46, transferPartCount: 15 },
  // M55：脂质预设保留 sexual-response 可选条目；裸主仓缺文件被裁剪（M69 后 56 脚本、51 参数），
  // 挂载 NSFW 包后可选脚本在场（58 脚本、53 参数）。
  {
    file: 'organs/presets/human-lipid/body-modules.json',
    scriptCount: 56 + lipidOptionalSexualCount,
    parameterCount: 51 + lipidOptionalSexualCount,
    transferPartCount: 19,
  },
]) {
  test(`${file} passes createFieldRegistry, parameter inventory, and transfer closure checks`, async () => {
    const manifestPath = join(root, file);
    const manifest = readManifest(manifestPath, { mergeNsfw: false });
    const loadedModules = [];
    for (const { url } of manifest.scripts) {
      loadedModules.push(await import(url));
    }

    assert.equal(loadedModules.length, scriptCount);

    const registry = createFieldRegistry(loadedModules);
    assert.equal(registry.size, scriptCount);

    let actualTransferParts = 0;
    for (const declared of registry.values()) {
      const hasTransfer = [...declared.values()].some(
        (declaration) => declaration.transferOut.length > 0 || declaration.transferIn.length > 0,
      );
      if (hasTransfer) actualTransferParts += 1;
    }
    assert.equal(actualTransferParts, transferPartCount);

    const loadedParameters = collectParameterFilesLoadedByScripts(
      manifest.scripts.map(({ url }) => fileURLToPath(url)),
    );
    assert.equal(loadedParameters.size, parameterCount);
  });
}

test('human-lipid preset preserves every root script except the stomach entry it extends', () => {
  const defaultBody = readManifest(join(root, 'body-modules.json'), { mergeNsfw: false });
  const lipidBody = readManifest(join(root, 'organs/presets/human-lipid/body-modules.json'), { mergeNsfw: false });
  const scriptUrl = (path) => new URL(`../organs/${path}`, import.meta.url).href;
  const stomach = scriptUrl('human-organs/stomach/hydration.ts');
  assert.equal(defaultBody.scripts.filter(({ url }) => url === stomach).length, 1);
  const preserved = defaultBody.scripts.map((entry) => entry.url === stomach
    ? { ...entry, url: scriptUrl('human-organs/stomach/hydration-lipid.ts') } : entry);
  const lipidScripts = [
    'human-organs/liver/bile.ts',
    'human-organs/gallbladder/bile-reserve.ts',
    'human-organs/pancreas/exocrine.ts',
    'human-organs/small-intestine/lipid-absorption.ts',
    'human-compartments/intestinal-lymph/meal-transit.ts',
    'human-compartments/lipid-circulation/meal-lipids.ts',
    'human-compartments/adipose/meal-storage.ts',
  ].map((path) => ({ url: scriptUrl(path), inject: null }));
  const lipidManifestJson = JSON.parse(
    readFileSync(join(root, 'organs/presets/human-lipid/body-modules.json'), 'utf8'),
  );
  const optionalScripts = [
    '../../human-organs/sexual-response/response.ts',
    '../../human-organs/sexual-response/desire.ts',
  ];
  assert.ok(optionalScripts.every((path) => lipidManifestJson.scripts.includes(path)));
  assert.deepEqual(lipidManifestJson.optionalScripts, optionalScripts);
  const optionalUrls = optionalScripts.map((path) =>
    new URL(path, new URL('../organs/presets/human-lipid/body-modules.json', import.meta.url)).href);
  assert.deepEqual(
    lipidBody.scripts.filter(({ url }) => !optionalUrls.includes(url)),
    [...preserved, ...lipidScripts],
  );
  assert.deepEqual(lipidBody.missingScripts ?? [], optionalScripts.filter((_, index) =>
    !lipidBody.scripts.some(({ url }) => url === optionalUrls[index])));
});

test('a required manifest entry whose file is missing still fails the boot loudly', () => {
  // 塔的要求：缺文件静默裁剪只对 optionalScripts 生效；普通必填条目缺失必须抛错，
  // 绝不能把清单损坏静默吞掉。
  const dir = mkdtempSync(join(tmpdir(), 'dsh-required-script-'));
  try {
    writeFileSync(join(dir, 'body-modules.json'), JSON.stringify({
      startupScripts: [],
      scripts: ['./organs/gone.ts'],
    }));
    assert.throws(
      () => readManifest(join(dir, 'body-modules.json')),
      (error) => /Manifest script not found: organs\/gone\.ts/.test(error.message)
        && /optionalScripts/.test(error.message),
      'a required entry with a missing file must throw with the repair hint',
    );
    // 声明成 optionalScripts 之后同一缺失才允许静默降级。
    writeFileSync(join(dir, 'body-modules.json'), JSON.stringify({
      startupScripts: [],
      scripts: ['./organs/gone.ts'],
      optionalScripts: ['./organs/gone.ts'],
    }));
    const degraded = readManifest(join(dir, 'body-modules.json'));
    assert.equal(degraded.scripts.length, 0);
    assert.deepEqual(degraded.missingScripts, ['organs/gone.ts']);
    // optionalScripts 声明的条目文件在场时照常装载，missingScripts 不出现。
    mkdirSync(join(dir, 'organs'), { recursive: true });
    writeFileSync(join(dir, 'organs/gone.ts'), 'export const id = "gone";\n');
    const restored = readManifest(join(dir, 'body-modules.json'));
    assert.equal(restored.scripts.length, 1);
    assert.equal(restored.missingScripts, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readManifest silently merges the NSFW manifest next to the main manifest and degrades without it', () => {
  // M55：裸主仓根清单 46 脚本；M58 加 energyBalance 后 47 脚本；M61 加 muscleCondition 后 48 脚本；M69 加 feverDrive 后 49 脚本。挂载 body-modules-nsfw.json 时默认自动合并，mergeNsfw: false 仍保持 49。
  const rootManifest = readManifestFile(join(root, 'body-modules.json'));
  assert.equal(rootManifest.scripts.length, 49, 'the root manifest alone lists 49 scripts');
  const bare = readManifest(join(root, 'body-modules.json'), { mergeNsfw: false });
  assert.equal(bare.scripts.length, 49, 'mergeNsfw: false loads only the 49 root scripts');
  assert.equal(bare.missingScripts, undefined, 'the bare root manifest has no absent entries');
  const resolved = readManifest(join(root, 'body-modules.json'));
  const expectedMergedCount = nsfwPackPresent()
    ? 49 + readManifestFile(join(root, 'body-modules-nsfw.json')).scripts.length
    : 49;
  assert.equal(resolved.scripts.length, expectedMergedCount, 'readManifest merges body-modules-nsfw.json when present');

  const dir = mkdtempSync(join(tmpdir(), 'dsh-nsfw-manifest-'));
  try {
    writeFileSync(join(dir, 'body-modules.json'), JSON.stringify({
      startupScripts: [],
      scripts: [],
    }));
    const degraded = readManifest(join(dir, 'body-modules.json'));
    assert.equal(degraded.scripts.length, 0, 'a directory without the NSFW pack silently loads only the main manifest');
    writeFileSync(join(dir, 'body-modules-nsfw.json'), JSON.stringify({
      startupScripts: 'not-an-array',
    }));
    assert.throws(
      () => readManifest(join(dir, 'body-modules.json')),
      { message: 'scripts and startupScripts must be arrays' },
      'an NSFW pack with invalid content fails loudly when actually merged',
    );
    // 装包布局：清单链接指向内容仓（这里是临时替身），器官文件经第二个链接在场；
    // readManifest 按清单链接所在目录解析条目，条目再被器官目录链接重定向到包内。
    // 包清单同样声明 optionalScripts（真实包清单按主仓口径装载必在场；缺文件降级由
    // 下方专门核对）。
    writeFileSync(join(dir, 'pack-manifest.json'), JSON.stringify({
      scripts: ['./organs/human-organs/sexual-response/response.ts'],
      optionalScripts: ['./organs/human-organs/sexual-response/response.ts'],
    }));
    assert.throws(
      () => readManifest(join(dir, 'body-modules.json')),
      { message: 'scripts and startupScripts must be arrays' },
      'the invalid pack manifest keeps failing until replaced',
    );
    rmSync(join(dir, 'body-modules-nsfw.json'));
    symlinkSync(join(dir, 'pack-manifest.json'), join(dir, 'body-modules-nsfw.json'));
    mkdirSync(join(dir, 'organs/human-organs/sexual-response'), { recursive: true });
    writeFileSync(join(dir, 'organs/human-organs/sexual-response/response.ts'), 'export const id = "sexualResponse";\n');
    const installed = readManifest(join(dir, 'body-modules.json'));
    assert.equal(installed.scripts.length, 1, 'dropping the NSFW pack next to the manifest enables the DLC');
    assert.ok(installed.scripts.at(-1).url.includes('/organs/human-organs/sexual-response/response.ts'));

    // 缺文件裁剪：同一清单、器官文件不在场 → 条目静默降级并记录 missingScripts
    //（fixture 清单的该条目必须声明 optionalScripts，见下方必填缺失测试）。
    rmSync(join(dir, 'organs/human-organs/sexual-response/response.ts'));
    writeFileSync(join(dir, 'body-modules-nsfw.json'), JSON.stringify({
      scripts: ['./organs/human-organs/sexual-response/response.ts'],
      optionalScripts: ['./organs/human-organs/sexual-response/response.ts'],
    }));
    const degradedEntry = readManifest(join(dir, 'body-modules.json'));
    assert.equal(degradedEntry.scripts.length, 0, 'an absent optional script is silently dropped');
    assert.deepEqual(degradedEntry.missingScripts, ['organs/human-organs/sexual-response/response.ts']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('organs directory contains exact total parameter inventory', () => {
  const allParameters = collectAllParameterFiles(join(root, 'organs'));
  // M55：response.parameters.json 随 sexual-response 迁到 dsh-body-nsfw（56 → 55）；
  // M58：energyBalance 新增 energy-balance.parameters.json（55 → 56）；
  // M61：muscleCondition 新增 condition.parameters.json（56 → 57）；
  // M69：immune 新增 fever-drive.parameters.json（57 → 58）。
  assert.equal(allParameters.length, 58);
});

test('every organ and compartment directory has a non-empty README.md', () => {
  const directories = [];
  for (const parent of ['human-organs', 'human-compartments']) {
    const baseDir = join(root, 'organs', parent);
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (parent === 'human-organs' && entry.name === 'references') continue;
      directories.push(join(baseDir, entry.name));
    }
  }

  for (const dir of directories) {
    const readmePath = join(dir, 'README.md');
    const stats = statSync(readmePath, { throwIfNoEntry: false });
    assert.ok(stats && stats.isFile(), `missing README.md in ${dir}`);
    const content = readFileSync(readmePath, 'utf8');
    assert.ok(content.trim().length > 0, `empty README.md in ${dir}`);
  }
});

test('startup/reset-parts.js resets only declared resetOnStart fields while preserving other fields', () => {
  const snapshot = {
    simulatedSeconds: 3600,
    parts: {
      stomach: { volumeMl: 250, transientFlag: true, pendingMl: 120 },
      blood: { volumeMl: 5100 },
      bladder: { volumeMl: 180, voidedMl: 95 },
    },
  };
  const initialParts = {
    stomach: { volumeMl: 0, transientFlag: false, pendingMl: 0 },
    blood: { volumeMl: 5000 },
    bladder: { volumeMl: 0, voidedMl: 0 },
  };
  const resetOnStart = {
    stomach: ['transientFlag', 'pendingMl'],
    blood: [],
    bladder: ['voidedMl'],
  };

  const patches = resetPartsInitialize(snapshot, { initialParts, resetOnStart });
  assert.deepEqual(patches, {
    stomach: { transientFlag: false, pendingMl: 0 },
    bladder: { voidedMl: 0 },
  });
  assert.equal(Object.hasOwn(patches, 'blood'), false);

  const merged = Object.fromEntries(
    Object.entries(snapshot.parts).map(([id, part]) => [id, { ...part, ...(patches[id] ?? {}) }]),
  );
  assert.deepEqual(merged, {
    stomach: { volumeMl: 250, transientFlag: false, pendingMl: 0 },
    blood: { volumeMl: 5100 },
    bladder: { volumeMl: 180, voidedMl: 0 },
  });
});

test('organ and compartment modules only load parameter files in their own directory', () => {
  const organsRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'organs');
  const scriptFiles = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && /\.(ts|js|mjs)$/.test(entry.name)) scriptFiles.push(fullPath);
    }
  }
  walk(organsRoot);

  const unitKey = (filePath) => {
    const [group, unit] = filePath.slice(organsRoot.length + 1).split(/[\\/]/);
    return group === 'body-inputs' ? group : `${group}/${unit}`;
  };
  const crossImports = [];
  for (const file of scriptFiles) {
    const source = readFileSync(file, 'utf8');
    const dir = dirname(file);
    const ownerUnit = unitKey(file);
    for (const match of source.matchAll(/['"]([^'"]*\.parameters\.json)['"]/g)) {
      const target = join(dir, match[1]);
      if (unitKey(target) !== ownerUnit) {
        crossImports.push({ file, target: match[1] });
      }
    }
  }
  assert.deepEqual(crossImports, [], `unexpected cross-organ parameter imports: ${JSON.stringify(crossImports)}`);
});
