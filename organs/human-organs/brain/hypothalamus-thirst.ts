/*
 * 部位 `hypothalamusThirst`：下丘脑口渴脚本，把 `bodyFluid` 渗透压与血浆容量双驱动（或旧
 * 纯水池等效渗透）映射到 0–100 mm VAS 的慢口渴驱动 `thirst`，并同时写出未钳位的原始加数
 * `osmoticComponentMm` / `volumeComponentMm`（仅作体感侧容量/渗透份额拆分，不改变 `thirst`
 * 公式）。只读轮初水账，不读自身历史、快速口咽信号或 ADH。主观减渴在 `interoception`
 * 独立合成，不影响此读数或水账。本部位不产出动作、通知或饮水行为。
 *
 * 来源（笔记路径、原文定位、支撑什么、不能推出什么）
 * - SRC-HUGHES-2018 / hughes-2018：`organs/human-organs/brain/references/notes/hughes-2018.md`，
 *   12 项高渗盐水试验荟萃（n=167）：口渴血浆渗透压阈值 285.23 ± 1.29 mOsm/kg，
 *   越阈后 0–100 mm 等效 VAS 斜率 5.4 ± 0.7 mm/(mOsm/kg)，正常水合下限接近 0 mm。
 * - SRC-CHEUVRONT-2013 / cheuvront-2013：`organs/human-organs/brain/references/notes/cheuvront-2013.md`，
 *   轻中度热汗失水期（0.5%–2.0% 体重下降）主要通过高渗升高激活口渴。
 * - SRC-FIGARO-1997 / figaro-1997：`organs/human-organs/brain/references/notes/figaro-1997.md`，
 *   摘要 Results 的前 5 min 抑制只支持吸收前渴感下降的方向；快路在 `interoception`，不参与本脚本。
 *
 * 简化边界与未建模（design）：
 * - `bodyFluid` 为纯水账本，未单独追踪细胞内外钠离子与溶质；因此将
 *   `lossMl = referenceFluidVolumeMl - waterVolumeMl`（随体重同步 `bodyFluid.referenceVolumeMl`，
 *   缺 `waterVolumeMl` 时按 `waterDeficit × fluidDeficitScaleMl` 回退）经体重缩放的等效渗透容积
 *   `osmoticPoolReferenceMl` 折算为等效 `Posm = Posm0 × V_osm / max(1000, V_osm − lossMl)`。
 *   此代理不建模等渗失水、高渗盐摄入，也不会用口咽缓解修正慢驱动。
 *
 * 新模型双驱动（design，不是实测口渴问卷剂量反应）：当 `bodyFluid` 提供
 * `plasmaOsmolalityMOsmKg` 字段时，不再用纯水亏失等效渗透公式，改用
 *   osm = osmolalitySlopeMmPerMOsmKg · max(0, Posm − osmolalityThresholdMOsmKg)
 *   vol = volumeGainMmPerRelative · max(0, (1 - PV / referencePlasmaVolumeMl) - volumeThresholdFraction)
 *   thirst = clamp(baselineMm + osm + vol, 0, 100)
 * 并保留 Hughes 2018 的阈值 285.23 与斜率 5.4 两项既有 prior 参数；容量项按阈值后在下降时驱动
 * （报告 §3 D3 字面式笔误已按 tower 裁决更正为 max(0, (1 - PV/参考PV) - 阈值)）。`osm` / `vol`
 * 原样写入 `osmoticComponentMm` / `volumeComponentMm`（非负、不按 0–100 钳位），供体感侧按份额
 * 拆分既有慢驱动；旧分支 `loss <= 0` 写 0/0，`loss > 0` 写等效渗透项、容量项 0。
 * `plasmaOsmolalityMOsmKg` 存在但非数值/非有限/为负，或 `plasmaVolumeMl` 缺失/非法时抛错使本轮
 * 不写。旧清单/旧 stub 没有 `plasmaOsmolalityMOsmKg` 时完全保留旧的纯水等效渗透分支。
 */
import {
  getNumericParameterOverride,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';

export const id = 'hypothalamusThirst';
export const actionTypes: string[] = [];

type ThirstState = {
  thirst: number;
  osmoticComponentMm: number;
  volumeComponentMm: number;
};

type BodyFluidReading = {
  waterDeficit?: number;
  waterVolumeMl?: number;
  plasmaOsmolalityMOsmKg?: unknown;
  plasmaVolumeMl?: unknown;
};

type IO = {
  read(id: 'bodyFluid'): Readonly<BodyFluidReading> | undefined;
  write(next: ThirstState): void;
};

function finiteParameter(id: string, raw: unknown, fallback: number): number {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}

const parameters = loadParameters(new URL('./hypothalamus-thirst.parameters.json', import.meta.url));
const baselineMm = requireParameter(parameters, 'hypothalamusThirst.baselineMm');
const referenceOsmolalityMOsmKg = requireParameter(
  parameters,
  'hypothalamusThirst.referenceOsmolalityMOsmKg',
);
const osmolalityThresholdMOsmKg = requireParameter(
  parameters,
  'hypothalamusThirst.osmolalityThresholdMOsmKg',
);
const osmolalitySlopeMmPerMOsmKg = requireParameter(
  parameters,
  'hypothalamusThirst.osmolalitySlopeMmPerMOsmKg',
);
const osmoticPoolReferenceMl = scaleByBodyWeight(
  requireParameter(parameters, 'hypothalamusThirst.osmoticPoolReferenceMl'),
  'hypothalamusThirst.osmoticPoolReferenceMl',
);

const volumeThresholdFraction = finiteParameter(
  'hypothalamusThirst.volumeThresholdFraction',
  parameters['hypothalamusThirst.volumeThresholdFraction'],
  0.08,
);
const volumeGainMmPerRelative = finiteParameter(
  'hypothalamusThirst.volumeGainMmPerRelative',
  parameters['hypothalamusThirst.volumeGainMmPerRelative'],
  300,
);
const referencePlasmaVolumeRaw = finiteParameter(
  'hypothalamusThirst.referencePlasmaVolumeMl',
  parameters['hypothalamusThirst.referencePlasmaVolumeMl'],
  2500,
);
const referencePlasmaVolumeMl = scaleByBodyWeight(
  referencePlasmaVolumeRaw,
  'hypothalamusThirst.referencePlasmaVolumeMl',
);

const BODY_FLUID_REFERENCE_VOLUME_ML = 30000;
const BODY_FLUID_DEFICIT_SCALE_ML = 500;
const referenceFluidVolumeMl = getNumericParameterOverride('bodyFluid.referenceVolumeMl')
  ?? scaleByBodyWeight(BODY_FLUID_REFERENCE_VOLUME_ML, 'bodyFluid.referenceVolumeMl');
const fluidDeficitScaleMl = getNumericParameterOverride('bodyFluid.deficitScaleMl')
  ?? scaleByBodyWeight(BODY_FLUID_DEFICIT_SCALE_ML, 'bodyFluid.deficitScaleMl');
const MIN_MM = 0;
const MAX_MM = 100;

export const initialState: ThirstState = {
  thirst: baselineMm,
  osmoticComponentMm: 0,
  volumeComponentMm: 0,
};

export const fields = {
  thirst: { unit: 'mm', mode: 'absolute' },
  osmoticComponentMm: { unit: 'mm', mode: 'absolute' },
  volumeComponentMm: { unit: 'mm', mode: 'absolute' },
};

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteComponent(value: number): number {
  return Number.isFinite(value) ? value : Number.MAX_VALUE;
}

export function heartbeat(io: IO): void {
  const bodyFluid = io.read('bodyFluid');
  if (bodyFluid !== undefined && bodyFluid !== null && bodyFluid.plasmaOsmolalityMOsmKg !== undefined) {
    const rawOsmolality = bodyFluid.plasmaOsmolalityMOsmKg;
    if (typeof rawOsmolality !== 'number' || !Number.isFinite(rawOsmolality) || rawOsmolality < 0) {
      throw new Error(
        'hypothalamusThirst: bodyFluid.plasmaOsmolalityMOsmKg must be a finite non-negative number',
      );
    }
    const rawPlasmaVolume = bodyFluid.plasmaVolumeMl;
    if (typeof rawPlasmaVolume !== 'number' || !Number.isFinite(rawPlasmaVolume) || rawPlasmaVolume < 0) {
      throw new Error(
        'hypothalamusThirst: bodyFluid.plasmaVolumeMl must be a finite non-negative number',
      );
    }
    const osmExcess = Math.max(0, rawOsmolality - osmolalityThresholdMOsmKg);
    const volumeDeficit = referencePlasmaVolumeMl > 0
      ? 1 - rawPlasmaVolume / referencePlasmaVolumeMl
      : 0;
    const volumeExcess = Math.max(0, volumeDeficit - volumeThresholdFraction);
    const osmoticComponentMm = finiteComponent(osmolalitySlopeMmPerMOsmKg * osmExcess);
    const volumeComponentMm = finiteComponent(volumeGainMmPerRelative * volumeExcess);
    io.write({
      thirst: clamp(baselineMm + osmoticComponentMm + volumeComponentMm, MIN_MM, MAX_MM),
      osmoticComponentMm,
      volumeComponentMm,
    });
    return;
  }
  const rawVolume = bodyFluid?.waterVolumeMl;
  const waterLossMl = typeof rawVolume === 'number' && Number.isFinite(rawVolume)
    ? referenceFluidVolumeMl - rawVolume
    : finiteOr(bodyFluid?.waterDeficit, 0) * fluidDeficitScaleMl;

  if (waterLossMl <= 0) {
    io.write({ thirst: clamp(baselineMm, MIN_MM, MAX_MM), osmoticComponentMm: 0, volumeComponentMm: 0 });
    return;
  }

  const remainingEffectivePoolMl = Math.max(1000, osmoticPoolReferenceMl - waterLossMl);
  const equivalentOsmolality = referenceOsmolalityMOsmKg * (osmoticPoolReferenceMl / remainingEffectivePoolMl);
  const excessMOsmKg = Math.max(0, equivalentOsmolality - osmolalityThresholdMOsmKg);
  const osmoticComponentMm = finiteComponent(osmolalitySlopeMmPerMOsmKg * excessMOsmKg);
  io.write({
    thirst: clamp(baselineMm + osmoticComponentMm, MIN_MM, MAX_MM),
    osmoticComponentMm,
    volumeComponentMm: 0,
  });
}
