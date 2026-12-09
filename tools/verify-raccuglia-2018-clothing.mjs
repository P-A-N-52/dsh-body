import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heartbeatSeconds, readManifest } from '../gateway/config.js';
import { applyHeartbeatResult, createFieldRegistry } from '../gateway/operations.js';
import { createBodyRunner } from '../gateway/runner.js';
import {
  computeMostellerBsaM2,
  evaluateGarmentRetentionPerFabricArea,
  getGarmentTemplate,
  summarizeGarmentInstance,
} from '../lib/wardrobe.js';

const defaultManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));

// Explicit transparent design inputs for the 50-min Raccuglia 2018 protocol replay.
// Deliberately NOT fitted to the 126 / 51.4 g/m² benchmark targets, NOT using 0.6 or 9.3%,
// and using identical neutral transfer inputs for cotton and polyester so unidentified
// fiber-specific wicking/drying gaps appear honestly in the deviation report.
export const RACCUGLIA_DESIGN_SCENARIO_INPUTS = Object.freeze({
  profile: Object.freeze({ weightKg: 75, heightCm: 170, timezoneOffsetMin: 480 }),
  environment: Object.freeze({ airTemperatureC: 27.2, relativeHumidityPct: 49.7 }),
  exercise: Object.freeze({ intensity: 0.7, durationMin: 50 }),
  moistureConfig: Object.freeze({
    coveredBodyAreaFraction: 0.35,
    zoneWeights: Object.freeze({
      upperBack: 0.30,
      chest: 0.25,
      lowerBack: 0.20,
      abdomen: 0.15,
      shouldersArms: 0.10,
    }),
    zoneAreaM2: Object.freeze({
      chest: 0.18,
      abdomen: 0.14,
      upperBack: 0.18,
      lowerBack: 0.13,
      shouldersArms: 0.12,
    }),
    skinEvaporationFraction: 0.5,
    skinToGarmentTransferFraction: 0.5,
    garmentEvaporationRateGPerMin: null,
  }),
});

export function sweatConservationErrorG(clothingPart) {
  const ledger = clothingPart.moistureLedger;
  let skinSweatG = 0;
  for (const zw of Object.values(clothingPart.skinSurface?.zones ?? {})) {
    skinSweatG += zw?.sweatG ?? 0;
  }
  let garmentSweatG = 0;
  for (const item of Object.values(clothingPart.wardrobe ?? {})) {
    for (const zw of Object.values(item?.zoneWaterG ?? {})) {
      garmentSweatG += zw?.sweatG ?? 0;
    }
  }
  const accounted = ledger.sweatUncoveredG
    + skinSweatG
    + garmentSweatG
    + ledger.sweatEvaporatedG
    + ledger.garmentSweatEvaporatedG
    + ledger.sweatClearedG;
  return {
    sweatInG: ledger.sweatInG,
    accountedG: accounted,
    absErrorG: Math.abs(ledger.sweatInG - accounted),
    skinSweatG,
    garmentSweatG,
  };
}

export async function runSingleGarmentReplay({
  templateId,
  instanceId,
  manifestPath = defaultManifestPath,
  inputs = RACCUGLIA_DESIGN_SCENARIO_INPUTS,
}) {
  const template = getGarmentTemplate(templateId);
  if (!template) throw new Error(`Unknown templateId: ${templateId}`);
  const runner = createBodyRunner(readManifest(resolve(manifestPath)));
  try {
    const modules = await runner.describe({ profile: inputs.profile, nsfw: null });
    const registry = createFieldRegistry(modules);
    const parts = Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState]));
    let snapshot = { simulatedSeconds: 0, parts };
    let publishedParts = {};
    const startWallMs = Date.parse('2026-12-09T09:00:00+08:00');

    // Round 1: set environment, add & wear sample garment, configure explicit design moisture inputs, start 50-min run.
    const round1Actions = [
      { type: 'set_environment', ...inputs.environment },
      { type: 'wardrobe', op: 'add', instanceId, templateId, location: 'worn' },
      { type: 'wardrobe', op: 'configure_moisture', config: inputs.moistureConfig },
      { type: 'exercise', ...inputs.exercise },
    ];

    // Run durationMin + 3 rounds (53 for a 50-min run) to settle all 3 snapshot hops:
    // R1: actions commit -> R2..R(N+1): N exercise sweat requests -> R3..R(N+2): N bodyFluid payments
    // -> R4..R(N+3): N clothing ledger entries (excluding post-exercise recovery requests from R(N+2)+).
    const exerciseRounds = inputs.exercise.durationMin;
    const totalRounds = exerciseRounds + 3;
    let exerciseSweatRequestedMl = 0;
    let exerciseSweatPaidMl = 0;
    for (let round = 1; round <= totalRounds; round += 1) {
      const simulatedSeconds = round * heartbeatSeconds;
      const result = await runner.heartbeat({
        snapshot,
        publishedParts,
        actions: round === 1 ? round1Actions : [],
        dt: heartbeatSeconds,
        simulatedSeconds,
        wallTimeMs: startWallMs + simulatedSeconds * 1000,
      });
      ({ snapshot, publishedParts } = applyHeartbeatResult(registry, snapshot, simulatedSeconds, result));
      if (round >= 2 && round <= exerciseRounds + 1) {
        exerciseSweatRequestedMl += snapshot.parts.skin?.sweatRequestMl ?? 0;
      }
      if (round >= 3 && round <= exerciseRounds + 2) {
        exerciseSweatPaidMl += snapshot.parts.skin?.sweatVolumeMl ?? 0;
      }
    }

    const clothing = snapshot.parts.clothing;
    const instance = clothing.wardrobe[instanceId];
    const summary = summarizeGarmentInstance(instance);
    const perFabric = evaluateGarmentRetentionPerFabricArea(instance, inputs.moistureConfig.zoneAreaM2);
    const conservation = sweatConservationErrorG(clothing);
    const bsaM2 = computeMostellerBsaM2(inputs.profile.weightKg, inputs.profile.heightCm);
    const wholeBodySweatGPerM2Bsa = bsaM2 ? conservation.sweatInG / bsaM2 : null;
    const benchmark = template.validationBenchmark;
    const targetRetention = benchmark?.garmentSweatRetentionGPerM2Fabric ?? null;
    const targetWholeBody = benchmark?.wholeBodySweatLossGPerM2Bsa ?? null;

    return {
      templateId,
      instanceId,
      fabricSpecs: template.fabricSpecs,
      bsaM2,
      wholeBodySweat: {
        simulatedTotalG: conservation.sweatInG,
        simulatedGPerM2Bsa: wholeBodySweatGPerM2Bsa,
        benchmarkGPerM2Bsa: targetWholeBody?.mean ?? null,
        deviationGPerM2Bsa: (wholeBodySweatGPerM2Bsa !== null && targetWholeBody)
          ? wholeBodySweatGPerM2Bsa - targetWholeBody.mean
          : null,
        denominator: 'body_surface_area_m2',
        settlementAccounting: {
          exerciseRounds,
          totalRounds,
          exerciseSweatRequestedMl,
          exerciseSweatPaidMl,
          clothingSweatInG: conservation.sweatInG,
          requestMinusPaidMl: Math.abs(exerciseSweatRequestedMl - exerciseSweatPaidMl),
          paidMinusClothingG: Math.abs(exerciseSweatPaidMl - conservation.sweatInG),
        },
      },
      garmentRetention: {
        simulatedTotalSweatG: summary.totalSweatG,
        totalFabricAreaM2: perFabric.totalFabricAreaM2,
        simulatedGPerM2Fabric: perFabric.sweatGPerM2Fabric,
        benchmarkMeanGPerM2Fabric: targetRetention?.mean ?? null,
        benchmarkSdGPerM2Fabric: targetRetention?.sd ?? null,
        benchmarkN: targetRetention?.n ?? null,
        deviationGPerM2Fabric: targetRetention
          ? perFabric.sweatGPerM2Fabric - targetRetention.mean
          : null,
        withinOneSd: targetRetention
          ? Math.abs(perFabric.sweatGPerM2Fabric - targetRetention.mean) <= targetRetention.sd
          : null,
        denominator: 'garment_fabric_area_m2',
        byZone: perFabric.byZone,
      },
      conservation,
    };
  } finally {
    await runner.close();
  }
}

export async function runRaccuglia2018Verification(options = {}) {
  const cotton = await runSingleGarmentReplay({
    templateId: 'cotton_tshirt_raccuglia2018',
    instanceId: 'raccuglia-cotton-1',
    ...options,
  });
  const polyester = await runSingleGarmentReplay({
    templateId: 'polyester_sport_shirt_raccuglia2018',
    instanceId: 'raccuglia-poly-1',
    ...options,
  });

  return {
    source: 'SRC-RACCUGLIA-2018',
    url: 'https://link.springer.com/article/10.1007/s00421-018-3941-9',
    note: 'Raccuglia 2018 独立对照回放：实测值仅作为外部验证目标，不灌入模型输出，也不按 9.3% 或组均值倒推通用材质系数。',
    designInputsUsed: RACCUGLIA_DESIGN_SCENARIO_INPUTS,
    cotton,
    polyester,
    unidentifiedData: [
      'intensity_is_not_pct_vo2max: activity.intensity=0.7 在 bloodOxygen 中仅对应 950 mL O2/min（3.62 MET、4.75 kcal/min），即使 intensity=1.0 也仅 1250 mL O2/min（4.76 MET、6.25 kcal/min），远低于 70% VO2max 跑步的 ~10-11 MET（13-14.5 kcal/min）。',
      'forced_convection_wind_1.5_m_per_s: climate 仅记录气温与相对湿度，尚未建模 1.5 m/s 风速对皮肤与衣面蒸发对流的增益（当前静风 tshirt 蒸发上限 7.10 mL/min = 4.12 kcal/min）。',
      'sweat_gain_and_physiological_ceiling: skin.heatGain=5 mL/(min·°C) 约为 Gagnon 2011 实测蒸发斜率的 1/3，且 skin.sweat.maxRateMlPerMin=15 mL/min（50 min 封顶 750 g = 398.5 g/m² BSA）低于 586 g/m² BSA（均值 22.06 g/min）。',
      'fiber_wicking_and_garment_evaporation_kinetics: 棉（381 g/m²）与涤（368 g/m²）表 1 浸泡容量接近，但实测留汗相差约 2.45 倍（126±57 vs 51.4±27.5 g/m² 布）；在无可靠纤维导湿/衣面蒸发阻力参数前，中性一致输入下无法复现该材质差，不为此伪造通用棉/涤百分比。',
      'garment_fabric_area_and_zone_areas: 样衣展开总布面积与各分区布面积未从全文逐区测定，当前使用显式 design 场景假设（总 0.75 m² 布面积），严格区别于体表面积 BSA（约 1.88 m²）。',
      'microclimate_air_gap_and_skin_to_fabric_contact: 皮肤→衣物接触转移取决于贴合度、动作摆动与局部饱和，不能用全身比例 9.3% 或固定 0.6 替代。',
    ],
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = await runRaccuglia2018Verification();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
