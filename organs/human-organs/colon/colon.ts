/*
 * 结肠是残渣水、乳糖发酵、粪量与便意的唯一写者。轮初腔水先回流体液，再按便性排出；
 * 同轮小肠转入在 transfer 阶段到账，下一轮才可用。字段、公式和单位见同目录 README。
 * 腹壁冷感→不适、便意、回收抑制全部是 design。间接研究见 references/notes/：
 * SRC-FORD-1996（ford-1996.md，摘要 Results/Conclusion）研究手部冷压下的结肠张力；
 * SRC-ZUO-2006（zuo-2006.md，摘要 Results）研究 IBS 患者饮冷水后的内脏敏感性。
 * 两者均不提供腹壁冷暴露的因果证据或标定值。
 */
import { getNumericParameterOverride, loadParameters, requireParameter } from '../../../lib/parameters.js';

export const id = 'colon';
export const actionTypes: string[] = ['defecate'];

type ColonState = {
  residueWaterMl: number;
  stoolG: number;
  defecatedG: number;
  reclaimedWaterMl: number;
  bowelUrgencyMm: number;
  unabsorbedLactoseG: number;
  fermentedLactoseG: number;
  fermentedLactoseTotalG: number;
  lactoseGasLoadG: number;
  bloatingMm: number;
  borborygmiMm: number;
  discomfortMm: number;
  coldStimulusMm: number;
  defecatedWaterMl: number;
  defecatedWaterTotalMl: number;
  stoolWaterinessMm: number;
};

export const initialState: ColonState = {
  residueWaterMl: 0,
  stoolG: 0,
  defecatedG: 0,
  reclaimedWaterMl: 0,
  bowelUrgencyMm: 0,
  unabsorbedLactoseG: 0,
  fermentedLactoseG: 0,
  fermentedLactoseTotalG: 0,
  lactoseGasLoadG: 0,
  bloatingMm: 0,
  borborygmiMm: 0,
  discomfortMm: 0,
  coldStimulusMm: 0,
  defecatedWaterMl: 0,
  defecatedWaterTotalMl: 0,
  stoolWaterinessMm: 0,
};

export const fields = {
  residueWaterMl: {
    unit: 'mL',
    mode: 'absolute',
    transferIn: ['smallIntestine.waterVolumeMl'],
  },
  stoolG: { unit: 'g', mode: 'absolute' },
  defecatedG: { unit: 'g', mode: 'absolute' },
  reclaimedWaterMl: {
    unit: 'mL',
    mode: 'absolute',
    transferOut: ['bodyFluid.waterVolumeMl'],
  },
  bowelUrgencyMm: { unit: 'mm', mode: 'absolute' },
  unabsorbedLactoseG: {
    unit: 'g',
    mode: 'absolute',
    transferIn: ['smallIntestine.lactoseG'],
  },
  fermentedLactoseG: { unit: 'g', mode: 'absolute' },
  fermentedLactoseTotalG: { unit: 'g', mode: 'absolute' },
  lactoseGasLoadG: { unit: 'g', mode: 'absolute' },
  bloatingMm: { unit: 'mm', mode: 'absolute' },
  borborygmiMm: { unit: 'mm', mode: 'absolute' },
  discomfortMm: { unit: 'mm', mode: 'absolute' },
  coldStimulusMm: { unit: 'mm', mode: 'absolute' },
  defecatedWaterMl: { unit: 'mL', mode: 'absolute' },
  defecatedWaterTotalMl: { unit: 'mL', mode: 'absolute' },
  stoolWaterinessMm: { unit: 'mm', mode: 'absolute' },
};

type Action = {
  readonly type?: unknown;
};

type BodyFluidReading = {
  readonly waterVolumeMl?: unknown;
};

type ThermoregulationReading = {
  readonly regionalThermal?: {
    readonly abdomen?: {
      readonly coldMm?: unknown;
    } | null;
  } | null;
};

type IO = {
  read(id: 'colon'): Readonly<ColonState> | undefined;
  read(id: 'bodyFluid'): Readonly<BodyFluidReading> | null | undefined;
  read(id: 'thermoregulation'): Readonly<ThermoregulationReading> | null | undefined;
  readonly actions: readonly (Action | null | undefined)[];
  readonly dt: number;
  write(next: ColonState): void;
  transfer(
    fromPart: 'colon',
    fromField: 'reclaimedWaterMl',
    toPart: 'bodyFluid',
    toField: 'waterVolumeMl',
    amount: number,
  ): void;
};

const parameters = loadParameters(new URL('./colon.parameters.json', import.meta.url));
const reclamationRatePerMin = requireParameter(parameters, 'colon.reclamationRatePerMin');
const stoolFormationGPerMin = requireParameter(parameters, 'colon.stoolFormationGPerMin');
const referenceStoolG = requireParameter(parameters, 'colon.referenceStoolG');
const lactoseFermentationRatePerMin = requireParameter(parameters, 'colon.lactoseFermentationRatePerMin');
const lactoseGasClearanceRatePerMin = requireParameter(parameters, 'colon.lactoseGasClearanceRatePerMin');
const lactoseSymptomThresholdG = requireParameter(parameters, 'colon.lactoseSymptomThresholdG');
const lactoseSymptomReferenceG = requireParameter(parameters, 'colon.lactoseSymptomReferenceG');
const lactoseSymptomSensitivity = requireParameter(parameters, 'colon.lactoseSymptomSensitivity');

// 老 v3 的冻结文件可能没有这组系数；缺任一项时沿用原回收和排便行为。
function parameter(values: Record<string, unknown>, id: string): number | null {
  const value = getNumericParameterOverride(id) ?? values[id];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const coldCoefficients = Object.freeze({
  coldAccumulationPerMin: parameter(parameters, 'colon.coldAccumulationPerMin'),
  coldRewarmingDecayPerMin: parameter(parameters, 'colon.coldRewarmingDecayPerMin'),
  coldUrgencyGain: parameter(parameters, 'colon.coldUrgencyGain'),
  coldDiscomfortGain: parameter(parameters, 'colon.coldDiscomfortGain'),
  coldReclaimSuppression: parameter(parameters, 'colon.coldReclaimSuppression'),
  coldSensitivity: parameter(parameters, 'colon.coldSensitivity'),
  stoolWaterinessRatioRefMlPerG: parameter(parameters, 'colon.stoolWaterinessRatioRefMlPerG'),
});
const coldResponseEnabled = Object.values(coldCoefficients).every(value => value !== null);

const MIN_MM = 0;
const MAX_MM = 100;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function assertBodyFluidTarget(io: IO): void {
  const bodyFluid = io.read('bodyFluid');
  if (bodyFluid === undefined || bodyFluid === null) return;
  if (typeof bodyFluid !== 'object') throw new Error('bodyFluid must be an object');
  const waterVolumeMl = bodyFluid.waterVolumeMl;
  if (typeof waterVolumeMl !== 'number' || !Number.isFinite(waterVolumeMl) || waterVolumeMl < 0) {
    throw new Error('bodyFluid.waterVolumeMl must be a finite non-negative number');
  }
}

function abdominalColdInputMm(io: IO): number {
  // 可选软读：thermoregulation 缺失或键缺失/非有限按无冷处理，不抛错。
  const thermo = io.read('thermoregulation');
  const coldMm = thermo?.regionalThermal?.abdomen?.coldMm;
  if (typeof coldMm !== 'number' || !Number.isFinite(coldMm)) return 0;
  return clamp(coldMm, MIN_MM, MAX_MM);
}

export function heartbeat(io: IO): void {
  const prev = io.read(id) ?? initialState;
  assertBodyFluidTarget(io);

  const dtMin = io.dt / 60;

  // —— 腹部冷刺激代理：积累/复温双速率松弛，门控关闭时恒 0 ——
  const prevStimulusMm = clamp(finiteOrZero(prev.coldStimulusMm), MIN_MM, MAX_MM);
  const inputMm = coldResponseEnabled ? abdominalColdInputMm(io) : 0;
  const relaxationRatePerMin = inputMm >= prevStimulusMm
    ? Math.max(0, coldCoefficients.coldAccumulationPerMin ?? 0)
    : Math.max(0, coldCoefficients.coldRewarmingDecayPerMin ?? 0);
  const coldStimulusMm = coldResponseEnabled
    ? clamp(inputMm + (prevStimulusMm - inputMm) * Math.exp(-relaxationRatePerMin * dtMin), MIN_MM, MAX_MM)
    : 0;

  // —— 残渣水回收：冷刺激按比例抑制，抑制的水留在肠腔 ——
  const startResidueMl = Math.max(0, finiteOrZero(prev.residueWaterMl));
  const sensitivity = Math.max(0, coldCoefficients.coldSensitivity ?? 0);
  const response = clamp(coldStimulusMm * sensitivity / MAX_MM, 0, 1);
  const suppression = 1 - clamp(coldCoefficients.coldReclaimSuppression ?? 0, 0, 1) * response;
  const reclaimedWaterMl = clamp(
    startResidueMl * (1 - Math.exp(-reclamationRatePerMin * dtMin)) * (coldResponseEnabled ? suppression : 1),
    0,
    startResidueMl,
  );
  const availableWaterMl = startResidueMl - reclaimedWaterMl;

  // —— 粪便形成与排便：稀便按便性带出真实腔水 ——
  const startStoolG = Math.max(0, finiteOrZero(prev.stoolG));
  const defecate = io.actions.some((action) => action?.type === 'defecate');
  const defecatedG = defecate ? startStoolG : 0;
  const stoolG = defecate ? 0 : startStoolG + stoolFormationGPerMin * dtMin;

  // 便性读数：排便轮描述刚排出的粪便（用轮初粪量），非排便轮描述储存中的粪便（用本轮末粪量）；
  // 粪量为 0 时无“便性”可言，游离腔水不冒充稀便。
  const massRelevantG = defecate ? startStoolG : stoolG;
  const waterinessRatioRef = Math.max(1e-6, coldCoefficients.stoolWaterinessRatioRefMlPerG ?? 0);
  const stoolWaterinessMm = coldResponseEnabled && massRelevantG > 0
    ? clamp(MAX_MM * (availableWaterMl / massRelevantG) / waterinessRatioRef, MIN_MM, MAX_MM)
    : 0;
  const expelledFraction = Math.min(1, stoolWaterinessMm / MAX_MM);
  const defecatedWaterMl = coldResponseEnabled && defecate && startStoolG > 0
    ? clamp(availableWaterMl * expelledFraction, 0, availableWaterMl)
    : 0;
  const defecatedWaterTotalMl = Math.max(0, finiteOrZero(prev.defecatedWaterTotalMl)) + defecatedWaterMl;

  // —— 便意与不适：粪量线性 + 冷刺激加成（个体敏感度只缩放反应） ——
  const bowelUrgencyMm = clamp(
    100 * (stoolG / referenceStoolG) + coldStimulusMm * (coldCoefficients.coldUrgencyGain ?? 0) * sensitivity,
    MIN_MM,
    MAX_MM,
  );

  const startUnabsorbedLactoseG = Math.max(0, finiteOrZero(prev.unabsorbedLactoseG));
  const startFermentedLactoseTotalG = Math.max(0, finiteOrZero(prev.fermentedLactoseTotalG));
  const startLactoseGasLoadG = Math.max(0, finiteOrZero(prev.lactoseGasLoadG));
  const fermentedLactoseG = clamp(
    startUnabsorbedLactoseG * (1 - Math.exp(-Math.max(0, lactoseFermentationRatePerMin) * dtMin)),
    0,
    startUnabsorbedLactoseG,
  );
  const unabsorbedLactoseG = Math.max(0, startUnabsorbedLactoseG - fermentedLactoseG);
  const fermentedLactoseTotalG = startFermentedLactoseTotalG + fermentedLactoseG;
  const lactoseGasLoadG = Math.max(
    0,
    startLactoseGasLoadG * Math.exp(-Math.max(0, lactoseGasClearanceRatePerMin) * dtMin)
      + fermentedLactoseG,
  );

  const lactoseSensitivity = Math.max(0, lactoseSymptomSensitivity);
  const safeThresholdG = Math.max(0, lactoseSymptomThresholdG);
  const safeRefG = Math.max(1e-6, lactoseSymptomReferenceG);
  const bloatingExcessG = Math.max(0, lactoseGasLoadG - safeThresholdG);
  const bloatingMm = clamp(100 * lactoseSensitivity * (bloatingExcessG / safeRefG), MIN_MM, MAX_MM);
  const borborygmiDriverG = 0.85 * lactoseGasLoadG + 15 * fermentedLactoseG;
  const borborygmiExcessG = Math.max(0, borborygmiDriverG - 0.6 * safeThresholdG);
  const borborygmiMm = clamp(100 * lactoseSensitivity * (borborygmiExcessG / safeRefG), MIN_MM, MAX_MM);
  const lactoseDiscomfortMm = bloatingMm >= 35
    ? clamp((bloatingMm - 35) * (100 / 65), MIN_MM, MAX_MM)
    : 0;
  const discomfortMm = clamp(
    lactoseDiscomfortMm + coldStimulusMm * (coldCoefficients.coldDiscomfortGain ?? 0) * sensitivity,
    MIN_MM,
    MAX_MM,
  );

  io.write({
    residueWaterMl: Math.max(0, availableWaterMl - defecatedWaterMl),
    stoolG,
    defecatedG,
    reclaimedWaterMl,
    bowelUrgencyMm,
    unabsorbedLactoseG,
    fermentedLactoseG,
    fermentedLactoseTotalG,
    lactoseGasLoadG,
    bloatingMm,
    borborygmiMm,
    discomfortMm,
    coldStimulusMm,
    defecatedWaterMl,
    defecatedWaterTotalMl,
    stoolWaterinessMm,
  });
  io.transfer(id, 'reclaimedWaterMl', 'bodyFluid', 'waterVolumeMl', reclaimedWaterMl);
}
