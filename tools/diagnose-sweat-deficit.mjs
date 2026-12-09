import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { heartbeatSeconds, readManifest } from '../gateway/config.js';
import { applyHeartbeatResult, createFieldRegistry } from '../gateway/operations.js';
import { createBodyRunner } from '../gateway/runner.js';
import { computeMostellerBsaM2 } from '../lib/wardrobe.js';
import {
  RACCUGLIA_DESIGN_SCENARIO_INPUTS,
  sweatConservationErrorG,
} from './verify-raccuglia-2018-clothing.mjs';

const defaultManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));
const BENCHMARK_WHOLE_BODY_G_PER_M2_BSA = 586;
const EVAPORATION_KCAL_PER_ML = 0.58;
const SWEAT_MAX_RATE_ML_PER_MIN = 15;

export async function traceSweatRun({
  intensity,
  startIso = '2026-12-09T09:00:00+08:00',
  templateId = 'cotton_tshirt_raccuglia2018',
  durationMin = 50,
  manifestPath = defaultManifestPath,
  inputs = RACCUGLIA_DESIGN_SCENARIO_INPUTS,
}) {
  const runner = createBodyRunner(readManifest(resolve(manifestPath)));
  try {
    const modules = await runner.describe({ profile: inputs.profile, nsfw: null });
    const registry = createFieldRegistry(modules);
    const parts = Object.fromEntries(modules.map(({ id, initialState }) => [id, initialState]));
    let snapshot = { simulatedSeconds: 0, parts };
    let publishedParts = {};
    const startWallMs = Date.parse(startIso);
    const totalRounds = durationMin + 3;

    const round1Actions = [
      { type: 'set_environment', ...inputs.environment },
      { type: 'wardrobe', op: 'add', instanceId: 'diag-garment', templateId, location: 'worn' },
      { type: 'wardrobe', op: 'configure_moisture', config: inputs.moistureConfig },
      { type: 'exercise', intensity, durationMin },
    ];

    const rounds = [];
    let exerciseRequestSumMl = 0;
    let exercisePaidSumMl = 0;
    let sumMetabolicHeatKcal = 0;
    let sumDryHeatLossKcal = 0;
    let sumEvapHeatLossKcal = 0;
    let sumNetHeatKcal = 0;
    let peakSweatRequestMl = 0;
    let peakPaidSweatMl = 0;
    let peakCoreC = -Infinity;
    let evapLimitedRounds = 0;
    let sweatCapHitRounds = 0;
    let clothingAtRound52G = 0;
    let pendingPaidAtRound52Ml = 0;
    let steadyExerciseVo2MlMin = 0;
    let steadyExerciseQmetKcal = 0;
    let steadyEvapLimitMl = 0;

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

      const act = snapshot.parts.physicalActivity;
      const o2 = snapshot.parts.bloodOxygen;
      const thermo = snapshot.parts.thermoregulation;
      const hb = thermo.heatBalance;
      const skin = snapshot.parts.skin;
      const clothing = snapshot.parts.clothing;

      if (round >= 2 && round <= durationMin + 1) {
        exerciseRequestSumMl += skin.sweatRequestMl;
        if (skin.sweatRequestMl > peakSweatRequestMl) peakSweatRequestMl = skin.sweatRequestMl;
        if (skin.sweatRequestMl >= SWEAT_MAX_RATE_ML_PER_MIN - 1e-9) sweatCapHitRounds += 1;
      }
      if (round >= 3 && round <= durationMin + 2) {
        exercisePaidSumMl += skin.sweatVolumeMl;
        if (skin.sweatVolumeMl > peakPaidSweatMl) peakPaidSweatMl = skin.sweatVolumeMl;
      }
      if (round >= 3 && round <= durationMin + 2) {
        sumMetabolicHeatKcal += hb.metabolicHeatKcal;
        sumDryHeatLossKcal += hb.dryHeatLossKcal;
        sumEvapHeatLossKcal += hb.evaporativeHeatLossKcal;
        sumNetHeatKcal += hb.netHeatKcal;
        if (hb.paidSweatMl > hb.evaporationLimitMl + 1e-9) evapLimitedRounds += 1;
      }
      if (round === 10) {
        steadyExerciseVo2MlMin = o2.oxygenConsumptionMlMin;
        steadyExerciseQmetKcal = hb.metabolicHeatKcal;
        steadyEvapLimitMl = hb.evaporationLimitMl;
      }
      if (thermo.coreTemperatureC > peakCoreC) peakCoreC = thermo.coreTemperatureC;
      if (round === durationMin + 2) {
        clothingAtRound52G = clothing.moistureLedger.sweatInG;
        pendingPaidAtRound52Ml = skin.sweatVolumeMl;
      }

      if ([1, 2, 3, 7, 12, 22, 32, 42, durationMin + 1, durationMin + 2, totalRounds].includes(round)) {
        rounds.push({
          round,
          remainingExerciseMin: act.remainingExerciseMin,
          vo2MlMin: o2.oxygenConsumptionMlMin,
          coreC: thermo.coreTemperatureC,
          setpointC: hb.effectiveSetpointC,
          metabolicHeatKcal: hb.metabolicHeatKcal,
          dryHeatLossKcal: hb.dryHeatLossKcal,
          evapHeatLossKcal: hb.evaporativeHeatLossKcal,
          evapLimitMl: hb.evaporationLimitMl,
          sweatRequestMl: skin.sweatRequestMl,
          sweatPaidMl: skin.sweatVolumeMl,
          clothingSweatInG: clothing.moistureLedger.sweatInG,
        });
      }
    }

    const bsaM2 = computeMostellerBsaM2(inputs.profile.weightKg, inputs.profile.heightCm);
    const benchmarkTotalG = BENCHMARK_WHOLE_BODY_G_PER_M2_BSA * bsaM2;
    const clothingFinal = snapshot.parts.clothing;
    const conservation = sweatConservationErrorG(clothingFinal);
    const clothingSweatInG = conservation.sweatInG;
    const met = steadyExerciseVo2MlMin / (3.5 * inputs.profile.weightKg);
    const thermoUpperBoundEvapOnlyG = (durationMin * steadyExerciseQmetKcal) / EVAPORATION_KCAL_PER_ML;
    const sweatCapUpperBoundG = durationMin * SWEAT_MAX_RATE_ML_PER_MIN;

    return {
      intensity,
      startIso,
      durationMin,
      totalRounds,
      bsaM2,
      exerciseMetabolism: {
        vo2MlMin: steadyExerciseVo2MlMin,
        metEquivalent: met,
        metabolicHeatKcalPerMin: steadyExerciseQmetKcal,
        metabolicHeatWatts: steadyExerciseQmetKcal * 69.733,
      },
      thermalBudget50ExerciseHeatRounds: {
        metabolicHeatKcal: sumMetabolicHeatKcal,
        dryHeatLossKcal: sumDryHeatLossKcal,
        evapHeatLossKcal: sumEvapHeatLossKcal,
        netHeatKcal: sumNetHeatKcal,
        peakCoreC,
        evaporationLimitMlPerMin: steadyEvapLimitMl,
        evaporationLimitKcalPerMin: steadyEvapLimitMl * EVAPORATION_KCAL_PER_ML,
        evapLimitedRounds,
      },
      sweatPipelineAccounting: {
        exerciseRequestSumMl,
        exercisePaidSumMl,
        clothingAtRound52G,
        pendingPaidAtRound52Ml,
        clothingAtRound53G: clothingSweatInG,
        requestMinusPaidMl: Math.abs(exerciseRequestSumMl - exercisePaidSumMl),
        paidMinusClothingRound53G: Math.abs(exercisePaidSumMl - clothingSweatInG),
        conservationAbsErrorG: conservation.absErrorG,
        peakSweatRequestMlPerMin: peakSweatRequestMl,
        peakPaidSweatMlPerMin: peakPaidSweatMl,
        meanExerciseSweatMlPerMin: exercisePaidSumMl / durationMin,
        sweatCapHitRounds,
      },
      benchmarkComparison: {
        simulatedGPerM2Bsa: clothingSweatInG / bsaM2,
        benchmarkGPerM2Bsa: BENCHMARK_WHOLE_BODY_G_PER_M2_BSA,
        benchmarkTotalGForProfile: benchmarkTotalG,
        benchmarkMeanGPerMin: benchmarkTotalG / durationMin,
        deviationGPerM2Bsa: (clothingSweatInG / bsaM2) - BENCHMARK_WHOLE_BODY_G_PER_M2_BSA,
        ratioToBenchmark: (clothingSweatInG / bsaM2) / BENCHMARK_WHOLE_BODY_G_PER_M2_BSA,
      },
      physicalCeilings: {
        thermodynamicEvapOnlyCeilingG: thermoUpperBoundEvapOnlyG,
        thermodynamicEvapOnlyCeilingGPerM2Bsa: thermoUpperBoundEvapOnlyG / bsaM2,
        sweatRateCapCeilingG: sweatCapUpperBoundG,
        sweatRateCapCeilingGPerM2Bsa: sweatCapUpperBoundG / bsaM2,
      },
      keyRounds: rounds,
    };
  } finally {
    await runner.close();
  }
}

export async function runWholeBodySweatDiagnosis(options = {}) {
  const intensity07Morning = await traceSweatRun({ intensity: 0.7, startIso: '2026-12-09T09:00:00+08:00', ...options });
  const intensity10Morning = await traceSweatRun({ intensity: 1.0, startIso: '2026-12-09T09:00:00+08:00', ...options });
  const intensity07PeakCircadian = await traceSweatRun({ intensity: 0.7, startIso: '2026-12-09T17:00:00+08:00', ...options });

  return {
    source: 'SRC-RACCUGLIA-2018',
    summary: {
      softwareBugConfirmed: 'tools/verify-raccuglia-2018-clothing.mjs 原先仅跑 durationMin+2=52 轮，漏算 skin.sweatVolumeMl -> clothing.moistureLedger 的第 3 跳滞后，漏记第 50 分钟运动已支付汗液（I=0.7 时 5.54 g，占总差距 0.6%）；改为 53 轮后请求=支付=衣柜入账严格闭合。',
      primaryRootCauses: [
        '1) activity.intensity 不是 %VO2max：I=0.7 在 bloodOxygen 中仅 950 mL O2/min（3.62 MET、4.75 kcal/min），满载 I=1.0 也仅 1250 mL O2/min（4.76 MET、6.25 kcal/min），远低于 70% VO2max 跑步（~10-11 MET、13-14.5 kcal/min）；仅靠热力学第一定律，4.75 kcal/min 全部蒸发上限也仅 409.5 g（217.6 g/m² BSA）< 586 g/m² BSA。',
        '2) skin.heatGain=5 mL/(min·°C) 约为本仓 SRC-GAGNON-2011 实测蒸发斜率（13.7-19.7 mL/(min·°C)）的 1/3，且无平均皮肤温度传入与湿润度蒸发效率折扣 η_sw(w)。',
        '3) skin.sweat.maxRateMlPerMin=15 mL/min 结构封顶 50 min 最多 750 g（398.5 g/m² BSA），低于文献均值 22.06 g/min（586 g/m² BSA）。',
        '4) climate/thermoregulation 缺少 1.5 m/s 强迫对流风速，当前静风 tshirt 蒸发上限仅 7.10 mL/min（4.12 kcal/min），单改上游产热会触发热失控；且 lungsVentilation（~2500 mL/min）与 blood（~3178 mL/min）存在耦合氧输送上限。',
      ],
    },
    runs: {
      intensity07Morning,
      intensity10Morning,
      intensity07PeakCircadian,
    },
    humanPrimaryDataNeeds: [
      {
        id: 'HPD-01-exercise-metabolic-heat',
        topic: '运动代谢负荷与净产热标度（%VO2max / 跑速 -> VO2、H_prod）及心肺通气上限',
        neededMeasurements: '健康成人（分性别、体重、BSA、训练水平）在跑台 ~70% VO2max 下的实测 VO2max、VO2(t)、机械外功与净代谢产热率 H_prod（W、W/kg、W/m² BSA），以及同步最大肺通气量 VE_max 与动静脉氧差。',
        blocks: '建立物理量纲清晰的运动强度输入，避免在未标定心肺上限时引发假性低氧。',
      },
      {
        id: 'HPD-02-forced-convection-and-skin-temp',
        topic: '1.5 m/s 强迫对流换湿、动态皮肤温度与着衣热湿阻',
        neededMeasurements: 'ISO 7933 / Cramer & Jay / Gagge 分部量热口径下 v=1.5 m/s 时的对流传热系数 h_c(v)、蒸发传热系数 h_e、短袖热阻 I_cl 与透湿指数 i_m，以及热环境运动稳态平均皮肤温度 T_sk 与湿润度蒸发效率折扣 η_sw(w)。',
        blocks: '避免提升产热后因静风 7.10 mL/min 蒸发天花板引发核心温失控，并区分“分泌汗量”与“有效蒸发汗量”。',
      },
      {
        id: 'HPD-03-sweat-control-and-ceiling',
        topic: '核-皮温加权出汗分泌斜率与最大全身出汗率分布',
        neededMeasurements: '独立人类直接/分部量热与运动失汗队列（如 Gagnon 2011、Baker 2017 等原始汇总）中健康成人（分性别与热习服状态）的出汗触发阈值、分泌斜率（区分分泌率与含 η_sw 的蒸发散热斜率）及最大可持续全身出汗率（L/h 与 g/(m²·min)）。',
        blocks: '替代当前 design 默认值 skin.heatGain=5 与 maxRateMlPerMin=15，严禁按 Raccuglia 单点反推调参。',
      },
      {
        id: 'HPD-04-raccuglia-cohort-and-garment-areas',
        topic: 'Raccuglia 2018 全文队列体格、样衣展开面积与纤维导湿/衣面蒸发阻力',
        neededMeasurements: 'Raccuglia 2018 全文受试者体重/身高/BSA、棉与涤样衣展开总布面积与各分区实测布面积、以及独立织物吸湿芯吸与风速下衣面蒸发阻力测试。',
        blocks: '消除当前 0.75 m² 布面积 design 假设并从物理上检验棉/涤 2.45 倍留汗差异。',
      },
    ],
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = await runWholeBodySweatDiagnosis();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
