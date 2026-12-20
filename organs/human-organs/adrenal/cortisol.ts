/*
 * 肾上腺皮质总皮质醇动力学脚本；部位 `adrenal` 的唯一写者。
 *
 * 证据要素：SRC-KEENAN-2004 / keenan-2004（笔记
 * `organs/human-organs/adrenal/references/notes/keenan-2004.md`，原文 Abstract 与
 * deconvolution 分析结果段；PMID 见 `source-index.csv`）支撑总皮质醇消除半衰期 49 min
 * 与 ACTH—皮质醇 Hill 分泌响应（EC50 26 pg/mL、饱和分泌 10 nmol/(L·min)）两项 `prior`
 * 参数；静息平衡浓度 180 nmol/L 为 design。
 *
 * 物理浓度与实证动力学（nmol/L）：
 * - 清除半衰期 `49 min`（SRC-KEENAN-2004，`prior`），k = ln(2) / 49 min^-1。
 * - ACTH (`pituitary.acthPgMl`, pg/mL) 通过 Hill/Sigmoid 响应驱动皮质醇分泌，
 *   `EC50 = 26 pg/mL`、`maxSecretionNmolLPerMin = 10 nmol/(L·min)`（SRC-KEENAN-2004，`prior`）。
 * - 静息参考点 `acthPgMl = 12 pg/mL` 时，分泌与清除精确平衡于 `180 nmol/L`（`design`）。
 * - 未建模：游离皮质醇双快时间尺度（1.8 / 4.1 min）、CBG 动态饱和、肾上腺髓质。
 *
 * 醛固酮相对水平（全部 `design`，不是实测 pg/mL/pmol/L）：
 * - 状态字段 `aldosteroneRelative` 初值 1；目标
 *   `clamp(1 + aldosteroneAngiotensinIIGain·(kidney.angiotensinIIRelative-1)
 *   + aldosteronePotassiumGain·(bodyFluid.plasmaPotassiumMmolL - referencePlasmaPotassiumMmolL), min, max)`，
 *   一阶滞后时间常数 `aldosteroneTimeConstantMin`。Rogacz 1987、Tsilosani 2022、Dreier 2020/2021
 *   只支撑 AngII 与血钾升高促进醛固酮、低钠/高钾方向，不支撑本文件的增益或时间常数。
 * - `kidney` 未加载或 `angiotensinIIRelative` 缺失时按 1（基线）；`bodyFluid` 未加载或
 *   `plasmaPotassiumMmolL` 缺失时按参考血钾 4.0 mmol/L；已加载且字段存在但非数值、非有限或为负
 *   时抛错使本轮不写状态。旧状态缺 `aldosteroneRelative` 时按 1 起步。ACTH 轴仍只写皮质醇，
 *   醛固酮不再受 ACTH 直接驱动；不建肾素直读、血容量直接输入、醛固酮清除曲线或临床分级。
 */
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export const id = 'adrenal';
export const actionTypes: string[] = [];

type AdrenalState = {
  cortisolNmolL: number;
  aldosteroneRelative: number;
};

type PituitaryReading = {
  acthPgMl?: unknown;
};

type KidneyReading = {
  angiotensinIIRelative?: unknown;
};

type BodyFluidReading = {
  plasmaPotassiumMmolL?: unknown;
};

const parameters = loadParameters(new URL('./cortisol.parameters.json', import.meta.url));
const referenceCortisolNmolL = requireParameter(parameters, 'adrenal.referenceCortisolNmolL');
const referenceActhPgMl = requireParameter(parameters, 'adrenal.referenceActhPgMl');
const acthEc50PgMl = requireParameter(parameters, 'adrenal.acthEc50PgMl');
const maxSecretionNmolLPerMin = requireParameter(parameters, 'adrenal.maxSecretionNmolLPerMin');
const hillExponent = requireParameter(parameters, 'adrenal.hillExponent');
const eliminationHalfTimeMin = requireParameter(parameters, 'adrenal.eliminationHalfTimeMin');

function finiteParameter(id: string, raw: unknown, fallback: number): number {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}

const aldosteroneAngiotensinIIGain = finiteParameter(
  'adrenal.aldosteroneAngiotensinIIGain',
  parameters['adrenal.aldosteroneAngiotensinIIGain'],
  0.8,
);
const aldosteronePotassiumGain = finiteParameter(
  'adrenal.aldosteronePotassiumGain',
  parameters['adrenal.aldosteronePotassiumGain'],
  0.5,
);
const aldosteroneTimeConstantMin = finiteParameter(
  'adrenal.aldosteroneTimeConstantMin',
  parameters['adrenal.aldosteroneTimeConstantMin'],
  30,
);
const aldosteroneMin = finiteParameter(
  'adrenal.aldosteroneMin',
  parameters['adrenal.aldosteroneMin'],
  0.1,
);
const aldosteroneMax = finiteParameter(
  'adrenal.aldosteroneMax',
  parameters['adrenal.aldosteroneMax'],
  5,
);
const referencePlasmaPotassiumMmolL = finiteParameter(
  'adrenal.referencePlasmaPotassiumMmolL',
  parameters['adrenal.referencePlasmaPotassiumMmolL'],
  4.0,
);

const MIN_CORTISOL_NMOL_L = 0;
const MAX_CORTISOL_NMOL_L = 800;

export const initialState: AdrenalState = {
  cortisolNmolL: referenceCortisolNmolL,
  aldosteroneRelative: 1,
};

export const fields = {
  cortisolNmolL: { unit: 'nmol/L', mode: 'absolute' },
  aldosteroneRelative: { unit: '1', mode: 'absolute' },
};

type IO = {
  read(id: 'adrenal'): Readonly<Partial<AdrenalState>> | undefined;
  read(id: 'pituitary'): Readonly<PituitaryReading> | undefined;
  read(id: 'kidney'): Readonly<KidneyReading> | undefined;
  read(id: 'bodyFluid'): Readonly<BodyFluidReading> | undefined;
  readonly dt: number;
  write(next: AdrenalState): void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function hillResponse(acthPgMl: number): number {
  if (acthPgMl <= 0) return 0;
  const powered = acthPgMl ** hillExponent;
  return powered / (acthEc50PgMl ** hillExponent + powered);
}

const kElim = Math.LN2 / eliminationHalfTimeMin;
const refHill = hillResponse(referenceActhPgMl);
const basalSecretionNmolLPerMin = Math.max(
  0,
  (referenceCortisolNmolL * kElim - maxSecretionNmolLPerMin * refHill) / Math.max(1e-6, 1 - refHill),
);

function resolvePrevCortisol(saved: Readonly<Partial<AdrenalState>> | undefined): number {
  if (!saved) return initialState.cortisolNmolL;
  if (typeof saved.cortisolNmolL === 'number' && Number.isFinite(saved.cortisolNmolL)) {
    return saved.cortisolNmolL;
  }
  return initialState.cortisolNmolL;
}

function resolvePrevAldosterone(saved: Readonly<Partial<AdrenalState>> | undefined): number {
  if (!saved) return initialState.aldosteroneRelative;
  if (
    typeof saved.aldosteroneRelative === 'number'
    && Number.isFinite(saved.aldosteroneRelative)
    && saved.aldosteroneRelative >= 0
  ) {
    return saved.aldosteroneRelative;
  }
  return initialState.aldosteroneRelative;
}

function readOptionalField(partId: string, field: string, part: unknown, fallback: number): number {
  if (part === undefined) return fallback;
  if (typeof part !== 'object' || part === null || Array.isArray(part)) {
    throw new Error(`adrenal: ${partId} must be an object`);
  }
  const value = (part as Record<string, unknown>)[field];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`adrenal: ${partId}.${field} must be a finite non-negative number`);
  }
  return value;
}

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const prevCortisol = resolvePrevCortisol(prev);
  const prevAldosterone = resolvePrevAldosterone(prev);
  const pituitary = io.read('pituitary');
  const kidney = io.read('kidney');
  const bodyFluid = io.read('bodyFluid');

  let acthPgMl = referenceActhPgMl;
  if (pituitary !== undefined) {
    const reading = pituitary.acthPgMl;
    if (typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0) {
      throw new Error(`adrenal: invalid pituitary.acthPgMl: ${String(reading)}`);
    }
    acthPgMl = reading;
  }

  const angiotensinIIRelative = readOptionalField('kidney', 'angiotensinIIRelative', kidney, 1);
  const plasmaPotassiumMmolL = readOptionalField(
    'bodyFluid',
    'plasmaPotassiumMmolL',
    bodyFluid,
    referencePlasmaPotassiumMmolL,
  );

  const h = hillResponse(acthPgMl);
  const secretionNmolLPerMin = basalSecretionNmolLPerMin + (maxSecretionNmolLPerMin - basalSecretionNmolLPerMin) * h;
  const steadyTargetNmolL = secretionNmolLPerMin / kElim;

  const dtMin = Math.max(0, io.dt / 60);
  const retention = 2 ** (-dtMin / eliminationHalfTimeMin);
  const cortisolNmolL = clamp(
    steadyTargetNmolL + (prevCortisol - steadyTargetNmolL) * retention,
    MIN_CORTISOL_NMOL_L,
    MAX_CORTISOL_NMOL_L,
  );

  const aldosteroneTarget = clamp(
    1
      + aldosteroneAngiotensinIIGain * (angiotensinIIRelative - 1)
      + aldosteronePotassiumGain * (plasmaPotassiumMmolL - referencePlasmaPotassiumMmolL),
    aldosteroneMin,
    aldosteroneMax,
  );
  const aldosteroneLag = aldosteroneTimeConstantMin > 0
    ? 1 - Math.exp(-dtMin / aldosteroneTimeConstantMin)
    : 1;
  const aldosteroneRelative = prevAldosterone
    + aldosteroneLag * (aldosteroneTarget - prevAldosterone);

  io.write({ cortisolNmolL, aldosteroneRelative });
}
