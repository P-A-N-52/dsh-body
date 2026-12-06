/*
 * 胰腺内分泌胰岛素（`insulinPmolL`, pmol/L）与相对胰高血糖素（`glucagonRelative`, 1）脚本；
 * 部位 `pancreasEndocrine` 的唯一写者。
 *
 * 动力学（design，吸收 Thorsteinsson 1985 可饱和清除与 Cryer 68 mg/dL 阈值方向）：
 * - `insulinPmolL`：Michaelis-Menten 饱和清除 ODE
 *   `dC/dt = secretion(G, incretin) - Vmax * C / (Km + C)`，在 `G = 90 mg/dL` 精确维持静息 `60 pmol/L`；
 *   下游消费者（`liver` / `muscleGlucose` / `smallIntestine`）以 `insulinPmolL / 60` 归一化。
 * - 餐后肠促胰素（GLP-1/GIP 合并代理）葡萄糖依赖性 β 细胞倍增（design，可设 `incretinGain = 0` 关闭）：
 *   软读轮初 `smallIntestine.incretinRelative`（未加载或缺失该字段回退 `1`，非法值抛错）；
 *   仅在 `G >= referenceGlucoseMgDl` 时将高糖分泌斜率乘以 `1 + incretinGain × max(0, incretinRelative − 1)`，
 *   低血糖与空腹基线（`G <= 90 mg/dL`）严格不触发放大，静注葡萄糖（`incretinRelative = 1`）不触发放大。
 *   人体依据（均已登记于 `organs/human-organs/references/source-index.csv`，笔记位于 `pancreas/references/notes/`）：
 *   - `SRC-NAUCK-1986` / `nauck-1986`（PMID 3514343，DOI 10.1007/BF02427280，健康 n=8 vs T2D n=14）：
 *     50 g 口服 vs 等血糖静注肠促胰素效应 `72.8±6.9%` vs `36.0±8.8%`。
 *   - `SRC-NAUCK-1986B` / `nauck-1986b`（PMID 3522621，DOI 10.1210/jcem-63-2-492，健康 n=6）：
 *     25/50/100 g 负荷递增与外周胰岛素 vs C-肽/ISR 差异边界。
 *   - `SRC-BAGGER-2011` / `bagger-2011`（PMID 21252240，DOI 10.1210/jc.2010-2435，健康 n=8 vs T2D n=8）：
 *     25/75/125 g 负荷健康肠促胰素效应 `36±5 / 53±6 / 65±6%`。
 *   - `SRC-NAUCK-1993` / `nauck-1993`（PMID 8473405，健康 n=8）与 `SRC-GASBJERG-2019`（PMID 30626611，n=18）/
 *     `SRC-GASBJERG-2020`（PMID 32077470，n=12）：支撑近生理 GIP+GLP-1 相加葡萄糖依赖性促分泌及首轮不强行拆分双激素系数。
 *   - 非人体动物实验单列排除：`SRC-MOJSOV-1987`（PMID 3543057，离体灌流大鼠胰腺，`excluded`）不用于人体参数标定。
 * - `glucagonRelative`：90 mg/dL 以下按温和斜率升高，跌破 `68 mg/dL` 阈值后叠加陡增反调节增益；
 *   首轮不将肠促胰素扩展到胰高血糖素、胃排空、饱腹或药理剂量。
 */
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export const id = 'pancreasEndocrine';
export const actionTypes: string[] = [];

type PancreasState = {
  insulinPmolL: number;
  glucagonRelative: number;
};

type GlucoseState = {
  concentrationMgDl: unknown;
};

type SmallIntestineState = {
  incretinRelative?: unknown;
};

const parameters = loadParameters(new URL('./insulin.parameters.json', import.meta.url));
const referenceGlucoseMgDl = requireParameter(parameters, 'pancreasEndocrine.referenceGlucoseMgDl');
const basalInsulinPmolL = requireParameter(parameters, 'pancreasEndocrine.insulin.basalPmolL');
const insulinGlucoseGain = requireParameter(
  parameters,
  'pancreasEndocrine.insulin.glucoseGainPmolLPerMinPerMgDl',
);
const insulinIncretinGain = requireParameter(parameters, 'pancreasEndocrine.insulin.incretinGain');
const clearanceKmPmolL = requireParameter(parameters, 'pancreasEndocrine.insulin.clearanceKmPmolL');
const clearanceVmaxPmolLPerMin = requireParameter(
  parameters,
  'pancreasEndocrine.insulin.clearanceVmaxPmolLPerMin',
);
const maxInsulinPmolL = requireParameter(parameters, 'pancreasEndocrine.insulin.maxPmolL');
const glucagonHypoThresholdMgDl = requireParameter(
  parameters,
  'pancreasEndocrine.glucagon.hypoglycemiaThresholdMgDl',
);
const glucagonGainPerMgDl = requireParameter(
  parameters,
  'pancreasEndocrine.glucagon.glucoseGainPerMgDl',
);
const glucagonCounterregGainPerMgDl = requireParameter(
  parameters,
  'pancreasEndocrine.glucagon.counterregGainPerMgDl',
);
const glucagonHalfTimeMin = requireParameter(
  parameters,
  'pancreasEndocrine.glucagon.responseHalfTimeMin',
);
const glucagonMaxRelative = requireParameter(parameters, 'pancreasEndocrine.glucagon.maxRelative');

export const initialState: PancreasState = {
  insulinPmolL: basalInsulinPmolL,
  glucagonRelative: 1,
};

export const fields = {
  insulinPmolL: { unit: 'pmol/L', mode: 'absolute' },
  glucagonRelative: { unit: '1', mode: 'absolute' },
};

type IO = {
  read(id: 'pancreasEndocrine'): Readonly<Partial<PancreasState>> | undefined;
  read(id: 'glucose'): Readonly<GlucoseState> | undefined;
  read(id: 'smallIntestine'): Readonly<SmallIntestineState> | undefined;
  readonly dt: number;
  write(next: PancreasState): void;
};

const basalInsulinSecretion = (clearanceVmaxPmolLPerMin * basalInsulinPmolL)
  / (clearanceKmPmolL + basalInsulinPmolL);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readIncretinRelative(smallIntestine: Readonly<SmallIntestineState> | undefined): number {
  if (smallIntestine === undefined || smallIntestine === null) return 1;
  if (typeof smallIntestine !== 'object') {
    throw new Error('pancreasEndocrine: invalid smallIntestine part');
  }
  const reading = smallIntestine.incretinRelative;
  if (reading === undefined) return 1;
  if (typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0) {
    throw new Error(`pancreasEndocrine: invalid smallIntestine.incretinRelative: ${String(reading)}`);
  }
  return reading;
}

function resolvePrevState(saved: Readonly<Partial<PancreasState>> | undefined): PancreasState {
  if (!saved) return initialState;
  const insulinPmolL = typeof saved.insulinPmolL === 'number' && Number.isFinite(saved.insulinPmolL)
    ? saved.insulinPmolL
    : basalInsulinPmolL;
  const glucagonRelative = typeof saved.glucagonRelative === 'number' && Number.isFinite(saved.glucagonRelative)
    ? saved.glucagonRelative
    : 1;
  return { insulinPmolL, glucagonRelative };
}

function integrateInsulin(startPmolL: number, secretion: number, dtMin: number): number {
  if (dtMin <= 0) return clamp(startPmolL, 0, maxInsulinPmolL);
  const steps = Math.max(1, Math.min(480, Math.ceil(dtMin / 0.5)));
  const h = dtMin / steps;
  let c = clamp(startPmolL, 0, maxInsulinPmolL);
  const dCdt = (val: number) => secretion - (clearanceVmaxPmolLPerMin * val) / (clearanceKmPmolL + val);
  for (let i = 0; i < steps; i++) {
    const k1 = dCdt(c);
    const mid = clamp(c + h * k1, 0, maxInsulinPmolL);
    const k2 = dCdt(mid);
    c = clamp(c + 0.5 * h * (k1 + k2), 0, maxInsulinPmolL);
  }
  return c;
}

export function heartbeat(io: IO): void {
  const prev = resolvePrevState(io.read(id));
  const glucose = io.read('glucose');

  let glucoseMgDl = referenceGlucoseMgDl;
  if (glucose !== undefined) {
    const reading = glucose.concentrationMgDl;
    if (typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0) {
      throw new Error(`pancreasEndocrine: invalid glucose.concentrationMgDl: ${String(reading)}`);
    }
    glucoseMgDl = reading;
  }

  const incretinRelative = readIncretinRelative(io.read('smallIntestine'));
  const incretinExcess = Math.max(0, incretinRelative - 1);
  const incretinMultiplier = 1 + Math.max(0, insulinIncretinGain) * incretinExcess;

  const dtMin = Math.max(0, io.dt / 60);
  const secretion = glucoseMgDl >= referenceGlucoseMgDl
    ? basalInsulinSecretion
      + insulinGlucoseGain * incretinMultiplier * (glucoseMgDl - referenceGlucoseMgDl)
    : Math.max(
      0,
      basalInsulinSecretion * Math.max(0, (glucoseMgDl - 45) / Math.max(1, referenceGlucoseMgDl - 45)),
    );
  const insulinPmolL = integrateInsulin(prev.insulinPmolL, secretion, dtMin);

  const deepDrop = Math.max(0, glucagonHypoThresholdMgDl - glucoseMgDl);
  const glucagonTarget = clamp(
    1
      + glucagonGainPerMgDl * (referenceGlucoseMgDl - glucoseMgDl)
      + glucagonCounterregGainPerMgDl * deepDrop,
    0,
    glucagonMaxRelative,
  );
  const glucagonRetention = 2 ** (-dtMin / glucagonHalfTimeMin);
  const glucagonRelative = glucagonTarget + (prev.glucagonRelative - glucagonTarget) * glucagonRetention;

  io.write({ insulinPmolL, glucagonRelative });
}
