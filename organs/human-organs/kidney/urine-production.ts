/*
 * 肾脏产尿请求（kidney）：只计算下一轮请求量，不持有或转移水；部位 `kidney` 的唯一写者。
 * 正常入口；来源：`SRC-OTA-1994`（`organs/human-organs/kidney/references/notes/ota-1994.md`）
 * 与 `SRC-ANDERSEN-1990`（`organs/human-organs/kidney/references/notes/andersen-1990.md`）。
 * 原文定位、支撑的方向与不能推出什么见 `urine-production-core.ts` 头部；本入口不新增来源。
 *
 * 参数在 `urine-production.parameters.json`，全部是 `design`。初值请求为 0，第一轮后才有基线
 * 请求。缺失下丘脑输入按相对水平 1（基线）处理，避免未加载下丘脑时把缺失当成最大水利尿。
 * 请求是“下一轮”的待转出量，不是瞬时 mL/min 或已排尿量；肾脏不调用 transfer，也不写体液
 * 或膀胱。
 *
 * 循环耦合：尿量请求、尿钠与尿钾请求乘以 `blood.gfrMlMin / 100`，其中 100 mL/min 是
 * `blood.baselineGfrMlMin` 的 `design` 基线。`blood.gfrMlMin` 现在含睡眠门控的 GFR 昼夜代理
 * （由 `blood` 单写者计算），正常入口自动继承；本脚本不读 `sleep`、不读 `io.wallTimeMs`，也
 * 不另加昼夜或睡眠乘数。`blood` 未加载时因子为 1，与接入前行为一致；已加载但 `gfrMlMin`
 * 缺失、非有限或为负时抛错使本轮失败，不写状态。本脚本不自己算血容量或 GFR，也不建肾血流
 * 量、肾小管分段、重吸收分数、真实尿渗透压测量或自由水清除率。
 *
 * RAAS / ANP / 尿渗代理（全部 `design`，不是真实 pg/mL、pmol/L 或临床分级）：
 * - `reninRelative`、`angiotensinIIRelative` 是慢变量状态；每轮用轮初 `bodyFluid.ecfWaterMl`、
 *   `bodyFluid.plasmaSodiumMmolL` 与 `heart.anpRelative` 计算目标并一阶滞后。
 *   `reninTarget = clamp(1 - volumeGain·(ecfRatio-1) - sodiumGain·naDev - anpGain·(anp-1), min, max)`，
 *   `angII_target = clamp(1 + reninGain·(nextRenin-1), min, max)`；
 *   `angiotensinIIRelative` 对 `nextRenin` 以一阶滞后更新。
 * - `urineOsmolalityRequestMOsmKg = clamp(referenceMOsmKg + adhGainMOsmKg·(ADH-1), min, max)`，
 *   只随 ADH 相对水平（缺失/非正/非有限回退 1，负值按 0）变化；不是实测尿渗或自由水清除率。
 * - 尿钠请求：`naFactor = clamp(plasmaNaFactor·ecfFactor·angIIFactor·aldoFactor·anpFactor, min, max)`，
 *   分别由血浆钠相对参考的差值、ECF 相对参考的比值、`nextAngII` 的保留、肾上腺醛固酮与心脏
 *   ANP 相对水平给出；`urineSodiumRequestMmol = referenceExcretionMmolPerDay·dtMin/1440·naFactor·gfrFactor`。
 * - 尿钾请求：`kFactor = clamp(1 + aldosteroneKaliuresisGain·(aldo-1), min, max)`，
 *   `urinePotassiumRequestMmol = referenceExcretionMmolPerDay·dtMin/1440·kFactor·gfrFactor`。
 * - 可选上游字段缺省回退：`bodyFluid` 未加载或字段缺失时 `ecfRatio=1`、`naDev=0`；`heart` 未加载或
 *   `anpRelative` 缺失时按 1；`adrenal` 未加载或 `aldosteroneRelative` 缺失时按 1；已加载且字段存在
 *   但非数值、非有限或为负时抛错使本轮不写。上游 `bodyFluid` 的参考值优先读本身体覆盖
 *   `bodyFluid.referenceEcfWaterMl` / `bodyFluid.referencePlasmaSodiumMmolL`，否则用 75 kg 默认
 *   10000 mL（按体重缩放）与 140 mmol/L。
 * - 既有的 `urineProductionRequestMl = adhDrivenUrineRequestMl(raw, dtMin, …) × gfrFactor`
 *   公式与参数契约保持不变；DI 变体入口不写这些新字段。
 */
import {
  getNumericParameterOverride,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';
import { adhDrivenUrineRequestMl } from './urine-production-core.ts';

export const id = 'kidney';
export const actionTypes: string[] = [];

type KidneyState = {
  urineProductionRequestMl: number;
  reninRelative: number;
  angiotensinIIRelative: number;
  urineOsmolalityRequestMOsmKg: number;
  urineSodiumRequestMmol: number;
  urinePotassiumRequestMmol: number;
};

type AdhReading = {
  relativeConcentration?: number;
};

type BloodReading = {
  gfrMlMin?: unknown;
};

type BodyFluidReading = {
  ecfWaterMl?: unknown;
  plasmaSodiumMmolL?: unknown;
};

type HeartReading = {
  anpRelative?: unknown;
};

type AdrenalReading = {
  aldosteroneRelative?: unknown;
};

const parameters = loadParameters(new URL('./urine-production.parameters.json', import.meta.url));
const baselineRateMlPerMin = requireParameter(parameters, 'kidney.urine.baselineRateMlPerMin');
const adhGain = requireParameter(parameters, 'kidney.urine.adhGain');
const minRelativeRate = requireParameter(parameters, 'kidney.urine.minRelativeRate');
const maxRelativeRate = requireParameter(parameters, 'kidney.urine.maxRelativeRate');

function finiteParameter(id: string, raw: unknown, fallback: number): number {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}

const reninVolumeGain = finiteParameter('kidney.renin.volumeGain', parameters['kidney.renin.volumeGain'], 1.0);
const reninSodiumGain = finiteParameter('kidney.renin.sodiumGain', parameters['kidney.renin.sodiumGain'], 0.5);
const reninAnpGain = finiteParameter('kidney.renin.anpGain', parameters['kidney.renin.anpGain'], 0.5);
const reninTimeConstantMin = finiteParameter('kidney.renin.timeConstantMin', parameters['kidney.renin.timeConstantMin'], 60);
const reninMin = finiteParameter('kidney.renin.min', parameters['kidney.renin.min'], 0.2);
const reninMax = finiteParameter('kidney.renin.max', parameters['kidney.renin.max'], 5);
const angIIReninGain = finiteParameter('kidney.angiotensinII.reninGain', parameters['kidney.angiotensinII.reninGain'], 0.8);
const angIITimeConstantMin = finiteParameter(
  'kidney.angiotensinII.timeConstantMin',
  parameters['kidney.angiotensinII.timeConstantMin'],
  10,
);
const angIIMin = finiteParameter('kidney.angiotensinII.min', parameters['kidney.angiotensinII.min'], 0.2);
const angIIMax = finiteParameter('kidney.angiotensinII.max', parameters['kidney.angiotensinII.max'], 5);
const urineOsmReferenceMOsmKg = finiteParameter(
  'kidney.urineOsm.referenceMOsmKg',
  parameters['kidney.urineOsm.referenceMOsmKg'],
  600,
);
const urineOsmAdhGainMOsmKg = finiteParameter(
  'kidney.urineOsm.adhGainMOsmKg',
  parameters['kidney.urineOsm.adhGainMOsmKg'],
  600,
);
const urineOsmMinMOsmKg = finiteParameter(
  'kidney.urineOsm.minMOsmKg',
  parameters['kidney.urineOsm.minMOsmKg'],
  50,
);
const urineOsmMaxMOsmKg = finiteParameter(
  'kidney.urineOsm.maxMOsmKg',
  parameters['kidney.urineOsm.maxMOsmKg'],
  1200,
);
const urineSodiumReferenceExcretionMmolPerDay = finiteParameter(
  'kidney.urineSodium.referenceExcretionMmolPerDay',
  parameters['kidney.urineSodium.referenceExcretionMmolPerDay'],
  20,
);
const plasmaSodiumGainPerMmolL = finiteParameter(
  'kidney.urineSodium.plasmaSodiumGainPerMmolL',
  parameters['kidney.urineSodium.plasmaSodiumGainPerMmolL'],
  0.2,
);
const ecfVolumeGain = finiteParameter(
  'kidney.urineSodium.ecfVolumeGain',
  parameters['kidney.urineSodium.ecfVolumeGain'],
  20,
);
const angiotensinIIRetentionGain = finiteParameter(
  'kidney.urineSodium.angiotensinIIRetentionGain',
  parameters['kidney.urineSodium.angiotensinIIRetentionGain'],
  0.5,
);
const aldosteroneRetentionGain = finiteParameter(
  'kidney.urineSodium.aldosteroneRetentionGain',
  parameters['kidney.urineSodium.aldosteroneRetentionGain'],
  0.5,
);
const anpNatriuresisGain = finiteParameter(
  'kidney.urineSodium.anpNatriuresisGain',
  parameters['kidney.urineSodium.anpNatriuresisGain'],
  0.2,
);
const urineSodiumMinFactor = finiteParameter(
  'kidney.urineSodium.minFactor',
  parameters['kidney.urineSodium.minFactor'],
  0,
);
const urineSodiumMaxFactor = finiteParameter(
  'kidney.urineSodium.maxFactor',
  parameters['kidney.urineSodium.maxFactor'],
  10,
);
const urinePotassiumReferenceExcretionMmolPerDay = finiteParameter(
  'kidney.urinePotassium.referenceExcretionMmolPerDay',
  parameters['kidney.urinePotassium.referenceExcretionMmolPerDay'],
  67.5,
);
const aldosteroneKaliuresisGain = finiteParameter(
  'kidney.urinePotassium.aldosteroneKaliuresisGain',
  parameters['kidney.urinePotassium.aldosteroneKaliuresisGain'],
  0.5,
);
const urinePotassiumMinFactor = finiteParameter(
  'kidney.urinePotassium.minFactor',
  parameters['kidney.urinePotassium.minFactor'],
  0,
);
const urinePotassiumMaxFactor = finiteParameter(
  'kidney.urinePotassium.maxFactor',
  parameters['kidney.urinePotassium.maxFactor'],
  5,
);

const BASELINE_GFR_ML_MIN =
  getNumericParameterOverride('blood.baselineGfrMlMin') ?? scaleByBodyWeight(100);
const REFERENCE_ECF_WATER_ML =
  getNumericParameterOverride('bodyFluid.referenceEcfWaterMl') ?? scaleByBodyWeight(10000);
const REFERENCE_PLASMA_SODIUM_MMOL_L =
  getNumericParameterOverride('bodyFluid.referencePlasmaSodiumMmolL') ?? 140;

export const initialState: KidneyState = {
  urineProductionRequestMl: 0,
  reninRelative: 1,
  angiotensinIIRelative: 1,
  urineOsmolalityRequestMOsmKg: 0,
  urineSodiumRequestMmol: 0,
  urinePotassiumRequestMmol: 0,
};

export const fields = {
  urineProductionRequestMl: { unit: 'mL', mode: 'absolute' },
  reninRelative: { unit: '1', mode: 'absolute' },
  angiotensinIIRelative: { unit: '1', mode: 'absolute' },
  urineOsmolalityRequestMOsmKg: { unit: 'mOsm/kg', mode: 'absolute' },
  urineSodiumRequestMmol: { unit: 'mmol', mode: 'absolute' },
  urinePotassiumRequestMmol: { unit: 'mmol', mode: 'absolute' },
};

type IO = {
  read(id: 'hypothalamusAdh'): Readonly<AdhReading> | undefined;
  read(id: 'blood'): Readonly<BloodReading> | undefined;
  read(id: 'bodyFluid'): Readonly<BodyFluidReading> | undefined;
  read(id: 'heart'): Readonly<HeartReading> | undefined;
  read(id: 'adrenal'): Readonly<AdrenalReading> | undefined;
  read(id: 'kidney'): Readonly<KidneyState> | undefined;
  readonly dt: number;
  write(next: KidneyState): void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readGfrFactor(blood: Readonly<BloodReading> | undefined): number {
  if (blood === undefined) return 1;
  if (typeof blood !== 'object' || blood === null) {
    throw new Error('kidney: blood must be an object');
  }
  const gfrMlMin = blood.gfrMlMin;
  if (typeof gfrMlMin !== 'number' || !Number.isFinite(gfrMlMin) || gfrMlMin < 0) {
    throw new Error('kidney: blood.gfrMlMin must be a finite non-negative number');
  }
  return gfrMlMin / BASELINE_GFR_ML_MIN;
}

function readOptionalField(
  partId: string,
  field: string,
  part: unknown,
  fallback: number,
): number {
  if (part === undefined) return fallback;
  if (typeof part !== 'object' || part === null || Array.isArray(part)) {
    throw new Error(`kidney: ${partId} must be an object`);
  }
  const value = (part as Record<string, unknown>)[field];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`kidney: ${partId}.${field} must be a finite non-negative number`);
  }
  return value;
}

function readRelativeState(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`kidney: kidney.${field} must be a finite non-negative number`);
  }
  return value;
}

function lag(previous: number, target: number, dtMin: number, timeConstantMin: number): number {
  if (!(dtMin > 0) || !(timeConstantMin > 0)) return previous;
  const factor = 1 - Math.exp(-dtMin / timeConstantMin);
  return previous + factor * (target - previous);
}

export function heartbeat(io: IO): void {
  const adh = io.read('hypothalamusAdh');
  const raw = adh?.relativeConcentration;
  const gfrFactor = readGfrFactor(io.read('blood'));
  const bodyFluid = io.read('bodyFluid');
  const heart = io.read('heart');
  const adrenal = io.read('adrenal');
  const prev = io.read('kidney') ?? initialState;

  const ecfWaterMl = readOptionalField('bodyFluid', 'ecfWaterMl', bodyFluid, REFERENCE_ECF_WATER_ML);
  const plasmaSodiumMmolL = readOptionalField(
    'bodyFluid',
    'plasmaSodiumMmolL',
    bodyFluid,
    REFERENCE_PLASMA_SODIUM_MMOL_L,
  );
  const anpRelative = readOptionalField('heart', 'anpRelative', heart, 1);
  const aldosteroneRelative = readOptionalField('adrenal', 'aldosteroneRelative', adrenal, 1);
  const adhLevel = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : 1;
  const dtMin = io.dt / 60;

  const ecfRatio = REFERENCE_ECF_WATER_ML > 0 ? ecfWaterMl / REFERENCE_ECF_WATER_ML : 1;
  const sodiumDeviation = REFERENCE_PLASMA_SODIUM_MMOL_L > 0
    ? (plasmaSodiumMmolL - REFERENCE_PLASMA_SODIUM_MMOL_L) / REFERENCE_PLASMA_SODIUM_MMOL_L
    : 0;

  const reninPrevious = readRelativeState(prev.reninRelative, 1, 'reninRelative');
  const angIIPrevious = readRelativeState(prev.angiotensinIIRelative, 1, 'angiotensinIIRelative');
  const reninTarget = clamp(
    1
      - reninVolumeGain * (ecfRatio - 1)
      - reninSodiumGain * sodiumDeviation
      - reninAnpGain * (anpRelative - 1),
    reninMin,
    reninMax,
  );
  const nextRenin = lag(reninPrevious, reninTarget, dtMin, reninTimeConstantMin);
  const angIITarget = clamp(
    1 + angIIReninGain * (nextRenin - 1),
    angIIMin,
    angIIMax,
  );
  const nextAngII = lag(angIIPrevious, angIITarget, dtMin, angIITimeConstantMin);

  const urineOsmolalityRequestMOsmKg = clamp(
    urineOsmReferenceMOsmKg + urineOsmAdhGainMOsmKg * (adhLevel - 1),
    urineOsmMinMOsmKg,
    urineOsmMaxMOsmKg,
  );

  const plasmaSodiumFactor = 1 + plasmaSodiumGainPerMmolL * (plasmaSodiumMmolL - REFERENCE_PLASMA_SODIUM_MMOL_L);
  const ecfFactor = 1 + ecfVolumeGain * (ecfRatio - 1);
  const angIIFactor = 1 - angiotensinIIRetentionGain * (nextAngII - 1);
  const aldosteroneFactor = 1 - aldosteroneRetentionGain * (aldosteroneRelative - 1);
  const anpFactor = 1 + anpNatriuresisGain * (anpRelative - 1);
  const sodiumFactor = clamp(
    plasmaSodiumFactor * ecfFactor * angIIFactor * aldosteroneFactor * anpFactor,
    urineSodiumMinFactor,
    urineSodiumMaxFactor,
  );
  const potassiumFactor = clamp(
    1 + aldosteroneKaliuresisGain * (aldosteroneRelative - 1),
    urinePotassiumMinFactor,
    urinePotassiumMaxFactor,
  );

  io.write({
    urineProductionRequestMl: adhDrivenUrineRequestMl(raw, dtMin, {
      baselineRateMlPerMin,
      adhGain,
      minRelativeRate,
      maxRelativeRate,
    }) * gfrFactor,
    reninRelative: nextRenin,
    angiotensinIIRelative: nextAngII,
    urineOsmolalityRequestMOsmKg,
    urineSodiumRequestMmol: urineSodiumReferenceExcretionMmolPerDay
      * (dtMin / 1440)
      * sodiumFactor
      * gfrFactor,
    urinePotassiumRequestMmol: urinePotassiumReferenceExcretionMmolPerDay
      * (dtMin / 1440)
      * potassiumFactor
      * gfrFactor,
  });
}
