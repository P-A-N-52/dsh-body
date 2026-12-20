/*
 * 体液隔室（bodyFluid）结算核心；正常入口 `water.ts`（肾 → 肺 → 汗三出口）与女性变体
 * `water.female.ts`（末位追加子宫月经血、乳腺乳汁两个出口）共用。部位 `bodyFluid` 的唯一
 * 结算逻辑在这里，两个入口只提供自己的出口列表与模块契约。
 *
 * 直接证据：无。`bodyFluid.referenceVolumeMl = 30000 mL`、`bodyFluid.deficitScaleMl = 500 mL`、
 * 分室参考水（ECF 10000 / ICF 20000 mL）、血浆参考钠钾与渗透压、钠钾参考池、渗透换算系数、
 * 血浆占 ECF 比例、钠 mg/mmol 换算与固定钾维持摄入量都是 `design`（同目录 `water.parameters.json`），
 * 不是实测总体水、血浆容量、体重比例、Edelman 物理方程或人体测量。硬约束：加载时按有效值
 * （含个体覆盖、体重缩放和 v3 冻结值）要求 `deficitScaleMl` 为正有限数；0、负数或非数值在
 * 模块导入时失败，并报告来源是覆盖还是哪份已挂载参数文件。参数文件的 `range` 只是参考调参
 * 范围，不是硬约束。
 * 设计依据是 `docs/superpowers/specs/2026-11-22-water-balance-design.md` §3.3；女性变体的第四、
 * 第五出口见 `docs/superpowers/specs/2026-11-23-reproductive-cycle-design.md` 与
 * `docs/superpowers/specs/2026-11-24-mammary-glands-design.md`。两个入口复用同一份参数文件，
 * 不新增参数文件。
 *
 * 工程假设（design）：
 * - `waterDeficit = clamp((referenceVolumeMl - W_start) / deficitScaleMl, -1, 1)`，
 *   其中 `W_start` 是本轮轮初的 `waterVolumeMl`；正值表示低于参考量，负值表示高于参考量。
 *   旧语义与公式保持不变。
 * - 水、钠、钾同一 `write` 原子提交：`sodiumPoolMmol`、`potassiumPoolMmol` 是轮末状态；
 *   `ecfWaterMl`、`icfWaterMl`、`plasmaSodiumMmolL`、`plasmaPotassiumMmolL`、
 *   `plasmaOsmolalityMOsmKg`、`plasmaVolumeMl` 是按轮初池与水计算的读数（一轮滞后，不假装
 *   含同轮肠流入或转出）；`sodiumIntakeMmol` 等摄入/计数与本轮各出口的电解质实际损失是
 *   本轮结算通量。
 * - 分室与浓度代理（全部 `design`，不是 Edelman 物理方程）：
 *   `E = ecfOsmolesPerSodiumMmol·Na + nonSodiumEcfOsmolesMmol`，
 *   `I = icfOsmolesPerPotassiumMmol·K`，`total = E + I`；
 *   若 `W_start > 0` 且 `total > 0`，则 `ecf = W_start·E/total`、`icf = W_start·I/total`、
 *   `plasmaOsmolality = total/(W_start/1000)`、`plasmaSodium = Na/(ecf/1000)`；
 *   `plasmaPotassium = referencePlasmaPotassiumMmolL·(K/referencePotassiumPoolMmol)·(referenceIcfWaterMl/icf)`
 *   （以 `potassiumApparentVolumeCoefficient × icfWaterL` 为表观分布容积口径归一化到参考点
 *   精确等于参考血钾，系数在归一化中抵消）；`plasmaVolume = plasmaFractionOfEcf·ecf`。
 *   否则安全回退：分室水与血浆容量为 0，读数取参考浓度与参考渗透压。
 * - 旧存档/旧直调 stub 的初始化（无历史反推）：当轮初状态除 `waterVolumeMl` 外的全部新字段
 *   缺失或都恰等于参考初值签名，且 `W_start !== referenceVolumeMl` 时，按
 *   `scale = W_start/referenceVolumeMl` 初始化 `Na = referenceSodiumPoolMmol·scale`、
 *   `K = referencePotassiumPoolMmol·scale`，再按上述公式推导分室与读数，得到约 140/4.0/285
 *   的一致浓度初态；新身体首轮 `W_start === referenceVolumeMl` 时同值无副作用，之后钾维持
 *   摄入改变池值不再触发。该检测不读 `waterDeficit`。
 * - 出口按调用方给出的顺序分配轮初水（顺序是 `policy`，不是人体优先级证据）。正常入口为
 *   “肾 → 肺 → 汗”：
 *   `U_kidney = clamp(kidney.urineProductionRequestMl, 0, W_start)`；
 *   `U_lung = clamp(lungs.respiratoryWaterLossRequestMl, 0, max(0, W_start - U_kidney))`；
 *   `U_sweat = clamp(skin.sweatRequestMl, 0, max(0, W_start - U_kidney - U_lung))`。
 *   女性变体在前三路之后追加
 *   `U_uterus = clamp(uterus.bleedingRequestMl, 0, max(0, W_start - U_kidney - U_lung - U_sweat))`
 *   与 `U_mammary = clamp(mammaryGlands.milkRequestMl, 0,
 *   max(0, W_start - U_kidney - U_lung - U_sweat - U_uterus))`，
 *   所以月经失水与乳汁水只能用其他出口支付后的轮初余量，不会与尿、肺失水或汗重复支付。
 *   肺请求只表示上一轮快照计算的**运动相关**呼吸失水，不是总呼吸失水，也不含静息呼吸。
 *   子宫请求只表示上一轮快照的月经失水请求，不是瞬时经血流率；乳腺请求只表示上一轮快照的
 *   乳汁水请求，不是实测泌乳率或婴儿需求。肺出口只失水，不带电解质。
 * - 电解质损失与水量同轮出账：按出口顺序读取每路的钠/钾来源（请求型按水量支付比例折算
 *   `requestMmol × amountMl/requestMl`；浓度型 `amountMl × concentration/1000`；上游缺失、
 *   非数值、非有限或负数按 0），每项 `actual = min(intended, 可用池)` 并依次扣减可用池，
 *   写入对应 `urine/sweat/bleeding/milk` 通量字段；不双扣。请求的水量仍按出口顺序钳位，
 *   电解质不足只截断该路电解质损失，不回头改水量转移。
 * - 钠摄入只消费 `io.actions` 中每个合法 `eat`/`drink`（`lib/intake.js` `parseIntake` 非 null）
 *   的 `recordedNutrition.fields.sodiumMg`（含缺省/直接动作回退后的 unknown 字段）：`known`
 *   按 `sodiumMgPerMmol` 换算计入 `sodiumIntakeMmol`，`estimated` 同时计入
 *   `sodiumIntakeMmol` 与 `estimatedSodiumIntakeMmol`，`unknown`（含缺失/非法）只把
 *   `unaccountedSodiumIntakeCount` 加 1，不冒充 0；不读顶层 `action.sodiumMg`，不建胃肠钠吸收
 *   动力学（钠直接进入可交换池）。`durationMin > 0` 的整餐由 `parseIntake` 规则只在生效轮计
 *   一次。钾不随餐耦合，只按 `potassiumMaintenanceIntakeMmolPerDay` 的固定维持量按 `dt` 折算。
 *   轮末池 = `max(0, 轮初池 - 本轮实际损失合计) + 本轮摄入`，损失 clamp 到轮初可用池，故
 *   `初始池 + 累计摄入 - 累计实际损失 = 当前池` 守恒。
 * - `io.write` 交回的是**转出前**的 `W_start`；Gateway 在 transfer 阶段才扣各出口并加入小肠
 *   与结肠同轮转入。因此本轮请求只能由轮初水支付，当轮肠流入不能支付本轮转出。
 * - 直接模块调用缺少出口来源部位或请求字段非有限、为负时按 0；Gateway 中每个 `transferOut`
 *   目标都必须由对应部位声明，缺任一出口目标的清单会在启动时失败。
 * - `waterVolumeMl.transferIn` 声明 `smallIntestine.waterVolumeMl` 与 `colon.reclaimedWaterMl`；
 *   后者是结肠残渣水的回收回流（不是外部支出），由结肠作为源字段唯一写者发 transfer。清单
 *   有 `bodyFluid` 却没有 `colon` 时，启动校验会因该配对失败；没有小肠残渣生产者的清单里，
 *   结肠回收量为 0，体液轨迹不变。
 * - 旧行为：新出口请求为 0 时只发 0 额 transfer，既有出口的水量与其他轨迹保持不变。
 *
 * 水账：胃水 + 队列水 + 小肠水 + 结肠残渣水（`colon.residueWaterMl`）
 *   + (体液水 − 初始体液水) + 膀胱尿 + 累计 voidedMl
 *   + 累计 `skin.sweatVolumeMl` + 累计 `lungs.respiratoryWaterLossMl` = 累计饮水；
 *   女性变体再加累计 `uterus.bleedingMl` 与累计 `mammaryGlands.milkMl` 两项。结肠回收水
 *   （`colon.reclaimedWaterMl → bodyFluid.waterVolumeMl`）是残渣水池到体液的**内部回流**，
 *   不是新的外部支出或第二次摄入：它让结肠残渣水同量减少、体液水同量增加，所以只在结肠
 *   残渣水项里体现，不另加一条外部流入；`reclaimedWaterMl` 提交后为 0，不是可累计读数。
 *   请求字段不计入实际失水，只有逐轮转移量进入水账。钠钾账：
 *   `初始池 + 累计摄入 − 累计实际损失（尿+汗+经血+乳汁）= 当前池`，容差 1e-6 mmol。
 *
 * 不能推出：`waterDeficit` 是归一化代理，不是血浆渗透压、血容量、口渴或尿意评分；`ecfWaterMl`、
 * `icfWaterMl`、`plasmaSodiumMmolL`、`plasmaPotassiumMmolL`、`plasmaOsmolalityMOsmKg` 与
 * `plasmaVolumeMl` 是工程分室/浓度/容量读数代理，不是 Edelman 方程、实测渗透压或临床血浆容量；
 * 各出口是请求量而不是瞬时尿流率、呼吸失水率、出汗率、经血流率或泌乳率。不建胃肠钠吸收、
 * 粪便电解质、尿素/Cl 等其他溶质、静息呼吸失水、不感蒸发、汗液热习服、压力感受反射、
 * 体液—组织间隙 Starling 交换、临床血压分级或长期非渗透性钠储存；上游肾、肾上腺、心脏、
 * 肺、皮肤、子宫、乳腺与下丘脑的证据边界见对应器官 README，本文件不引用具体论文。
 */
import {
  buildRecordedNutritionFromIntake,
  parseIntake,
  readRecordedNutrition,
} from '../../../lib/intake.js';
import {
  assertPositiveParameter,
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';

export type BodyFluidState = {
  waterVolumeMl: number;
  waterDeficit: number;
  sodiumPoolMmol: number;
  potassiumPoolMmol: number;
  ecfWaterMl: number;
  icfWaterMl: number;
  plasmaSodiumMmolL: number;
  plasmaPotassiumMmolL: number;
  plasmaOsmolalityMOsmKg: number;
  plasmaVolumeMl: number;
  sodiumIntakeMmol: number;
  estimatedSodiumIntakeMmol: number;
  unaccountedSodiumIntakeCount: number;
  potassiumIntakeMmol: number;
  urineSodiumMmol: number;
  urinePotassiumMmol: number;
  sweatSodiumMmol: number;
  sweatPotassiumMmol: number;
  bleedingSodiumMmol: number;
  bleedingPotassiumMmol: number;
  milkSodiumMmol: number;
  milkPotassiumMmol: number;
};

export type ElectrolyteSource =
  | { kind: 'none' }
  | { kind: 'request'; part: string; field: string }
  | { kind: 'concentration'; part: string; field: string };

export type WaterOutlet = {
  requestPart: string;
  requestField: string;
  toPart: string;
  toField: string;
  sodium?: ElectrolyteSource;
  potassium?: ElectrolyteSource;
  sodiumLossField?: string;
  potassiumLossField?: string;
};

export type BodyWaterIO = {
  read(partId: string): Readonly<Record<string, unknown>> | undefined;
  write(next: BodyFluidState): void;
  transfer(
    fromPart: 'bodyFluid',
    fromField: 'waterVolumeMl',
    toPart: string,
    toField: string,
    amount: number,
  ): void;
  readonly dt?: number;
  readonly actions?: readonly unknown[];
};

export type BodyWaterFields = {
  waterVolumeMl: {
    unit: string;
    mode: string;
    transferIn: string[];
    transferOut: string[];
  };
  waterDeficit: { unit: string; mode: string };
  sodiumPoolMmol: { unit: string; mode: string };
  potassiumPoolMmol: { unit: string; mode: string };
  ecfWaterMl: { unit: string; mode: string };
  icfWaterMl: { unit: string; mode: string };
  plasmaSodiumMmolL: { unit: string; mode: string };
  plasmaPotassiumMmolL: { unit: string; mode: string };
  plasmaOsmolalityMOsmKg: { unit: string; mode: string };
  plasmaVolumeMl: { unit: string; mode: string };
  sodiumIntakeMmol: { unit: string; mode: string };
  estimatedSodiumIntakeMmol: { unit: string; mode: string };
  unaccountedSodiumIntakeCount: { unit: string; mode: string };
  potassiumIntakeMmol: { unit: string; mode: string };
  urineSodiumMmol: { unit: string; mode: string };
  urinePotassiumMmol: { unit: string; mode: string };
  sweatSodiumMmol: { unit: string; mode: string };
  sweatPotassiumMmol: { unit: string; mode: string };
  bleedingSodiumMmol: { unit: string; mode: string };
  bleedingPotassiumMmol: { unit: string; mode: string };
  milkSodiumMmol: { unit: string; mode: string };
  milkPotassiumMmol: { unit: string; mode: string };
};

export type BodyWaterModule = {
  initialState: BodyFluidState;
  fields: BodyWaterFields;
  heartbeat(io: BodyWaterIO): void;
};

const parameters = loadParameters(new URL('./water.parameters.json', import.meta.url));

function finiteParameter(id: string, raw: unknown, fallback: number): number {
  const value = raw ?? fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Parameter ${id} must be a finite number; got ${String(value)}`);
  }
  return value;
}

function positiveParameter(id: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Parameter ${id} must be a positive finite number; got ${String(value)}`);
  }
  return value;
}

const referenceVolumeMl = scaleByBodyWeight(
  requireParameter(parameters, 'bodyFluid.referenceVolumeMl'),
  'bodyFluid.referenceVolumeMl',
);
const deficitScaleMl = assertPositiveParameter(
  'bodyFluid.deficitScaleMl',
  scaleByBodyWeight(
    requireParameter(parameters, 'bodyFluid.deficitScaleMl'),
    'bodyFluid.deficitScaleMl',
  ),
  new URL('./water.parameters.json', import.meta.url),
);

const referenceEcfRaw = finiteParameter(
  'bodyFluid.referenceEcfWaterMl',
  parameters['bodyFluid.referenceEcfWaterMl'],
  10000,
);
const referenceEcfWaterMl = scaleByBodyWeight(referenceEcfRaw, 'bodyFluid.referenceEcfWaterMl');
const referenceIcfRaw = finiteParameter(
  'bodyFluid.referenceIcfWaterMl',
  parameters['bodyFluid.referenceIcfWaterMl'],
  20000,
);
const referenceIcfWaterMl = scaleByBodyWeight(referenceIcfRaw, 'bodyFluid.referenceIcfWaterMl');
const referencePlasmaSodiumMmolL = finiteParameter(
  'bodyFluid.referencePlasmaSodiumMmolL',
  parameters['bodyFluid.referencePlasmaSodiumMmolL'],
  140,
);
const referencePlasmaPotassiumMmolL = finiteParameter(
  'bodyFluid.referencePlasmaPotassiumMmolL',
  parameters['bodyFluid.referencePlasmaPotassiumMmolL'],
  4.0,
);
const referencePlasmaOsmolalityMOsmKg = finiteParameter(
  'bodyFluid.referencePlasmaOsmolalityMOsmKg',
  parameters['bodyFluid.referencePlasmaOsmolalityMOsmKg'],
  285,
);
const referenceSodiumPoolRaw = finiteParameter(
  'bodyFluid.referenceSodiumPoolMmol',
  parameters['bodyFluid.referenceSodiumPoolMmol'],
  1400,
);
const referenceSodiumPoolMmol = scaleByBodyWeight(
  referenceSodiumPoolRaw,
  'bodyFluid.referenceSodiumPoolMmol',
);
const referencePotassiumPoolRaw = finiteParameter(
  'bodyFluid.referencePotassiumPoolMmol',
  parameters['bodyFluid.referencePotassiumPoolMmol'],
  3000,
);
const referencePotassiumPoolMmol = scaleByBodyWeight(
  referencePotassiumPoolRaw,
  'bodyFluid.referencePotassiumPoolMmol',
);
const ecfOsmolesPerSodiumMmol = finiteParameter(
  'bodyFluid.ecfOsmolesPerSodiumMmol',
  parameters['bodyFluid.ecfOsmolesPerSodiumMmol'],
  1.9,
);
const nonSodiumEcfOsmolesMmol = scaleByBodyWeight(
  finiteParameter(
    'bodyFluid.nonSodiumEcfOsmolesMmol',
    parameters['bodyFluid.nonSodiumEcfOsmolesMmol'],
    190,
  ),
  'bodyFluid.nonSodiumEcfOsmolesMmol',
);
const icfOsmolesPerPotassiumMmol = finiteParameter(
  'bodyFluid.icfOsmolesPerPotassiumMmol',
  parameters['bodyFluid.icfOsmolesPerPotassiumMmol'],
  1.9,
);
const potassiumApparentVolumeCoefficient = finiteParameter(
  'bodyFluid.potassiumApparentVolumeCoefficient',
  parameters['bodyFluid.potassiumApparentVolumeCoefficient'],
  37.0,
);
const plasmaFractionOfEcf = finiteParameter(
  'bodyFluid.plasmaFractionOfEcf',
  parameters['bodyFluid.plasmaFractionOfEcf'],
  0.25,
);
const sodiumMgPerMmol = positiveParameter(
  'bodyFluid.sodiumMgPerMmol',
  finiteParameter(
    'bodyFluid.sodiumMgPerMmol',
    parameters['bodyFluid.sodiumMgPerMmol'],
    22.99,
  ),
);
const potassiumMaintenanceIntakeRaw = finiteParameter(
  'bodyFluid.potassiumMaintenanceIntakeMmolPerDay',
  parameters['bodyFluid.potassiumMaintenanceIntakeMmolPerDay'],
  67.5,
);
const potassiumMaintenanceIntakeMmolPerDay = scaleByBodyWeight(
  potassiumMaintenanceIntakeRaw,
  'bodyFluid.potassiumMaintenanceIntakeMmolPerDay',
);

const bodyFluidInitialState: BodyFluidState = {
  waterVolumeMl: referenceVolumeMl,
  waterDeficit: 0,
  sodiumPoolMmol: referenceSodiumPoolMmol,
  potassiumPoolMmol: referencePotassiumPoolMmol,
  ecfWaterMl: referenceEcfWaterMl,
  icfWaterMl: referenceIcfWaterMl,
  plasmaSodiumMmolL: referencePlasmaSodiumMmolL,
  plasmaPotassiumMmolL: referencePlasmaPotassiumMmolL,
  plasmaOsmolalityMOsmKg: referencePlasmaOsmolalityMOsmKg,
  plasmaVolumeMl: plasmaFractionOfEcf * referenceEcfWaterMl,
  sodiumIntakeMmol: 0,
  estimatedSodiumIntakeMmol: 0,
  unaccountedSodiumIntakeCount: 0,
  potassiumIntakeMmol: 0,
  urineSodiumMmol: 0,
  urinePotassiumMmol: 0,
  sweatSodiumMmol: 0,
  sweatPotassiumMmol: 0,
  bleedingSodiumMmol: 0,
  bleedingPotassiumMmol: 0,
  milkSodiumMmol: 0,
  milkPotassiumMmol: 0,
};

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

type CompartmentReadings = {
  ecfWaterMl: number;
  icfWaterMl: number;
  plasmaSodiumMmolL: number;
  plasmaPotassiumMmolL: number;
  plasmaOsmolalityMOsmKg: number;
  plasmaVolumeMl: number;
};

function deriveReadings(
  waterMl: number,
  sodiumPoolMmol: number,
  potassiumPoolMmol: number,
): CompartmentReadings {
  const ecfOsmoles = ecfOsmolesPerSodiumMmol * sodiumPoolMmol + nonSodiumEcfOsmolesMmol;
  const icfOsmoles = icfOsmolesPerPotassiumMmol * potassiumPoolMmol;
  const totalOsmoles = ecfOsmoles + icfOsmoles;
  if (waterMl > 0 && totalOsmoles > 0) {
    const ecfWaterMl = (waterMl * ecfOsmoles) / totalOsmoles;
    const icfWaterMl = (waterMl * icfOsmoles) / totalOsmoles;
    const plasmaSodiumMmolL = ecfWaterMl > 0
      ? sodiumPoolMmol / (ecfWaterMl / 1000)
      : referencePlasmaSodiumMmolL;
    const plasmaOsmolalityMOsmKg = totalOsmoles / (waterMl / 1000);
    const apparentVolumeL = potassiumApparentVolumeCoefficient * (icfWaterMl / 1000);
    const referenceApparentVolumeL = potassiumApparentVolumeCoefficient * (referenceIcfWaterMl / 1000);
    const plasmaPotassiumMmolL = (
      apparentVolumeL > 0
      && referenceApparentVolumeL > 0
      && referencePotassiumPoolMmol > 0
      && referenceIcfWaterMl > 0
    )
      ? referencePlasmaPotassiumMmolL
        * (potassiumPoolMmol / referencePotassiumPoolMmol)
        * (referenceApparentVolumeL / apparentVolumeL)
      : referencePlasmaPotassiumMmolL;
    return {
      ecfWaterMl,
      icfWaterMl,
      plasmaSodiumMmolL,
      plasmaPotassiumMmolL,
      plasmaOsmolalityMOsmKg,
      plasmaVolumeMl: plasmaFractionOfEcf * ecfWaterMl,
    };
  }
  return {
    ecfWaterMl: 0,
    icfWaterMl: 0,
    plasmaSodiumMmolL: referencePlasmaSodiumMmolL,
    plasmaPotassiumMmolL: referencePlasmaPotassiumMmolL,
    plasmaOsmolalityMOsmKg: referencePlasmaOsmolalityMOsmKg,
    plasmaVolumeMl: 0,
  };
}

const initialSignatureKeys = [
  'sodiumPoolMmol',
  'potassiumPoolMmol',
  'ecfWaterMl',
  'icfWaterMl',
  'plasmaSodiumMmolL',
  'plasmaPotassiumMmolL',
  'plasmaOsmolalityMOsmKg',
  'plasmaVolumeMl',
] as const;

function hasInitialDerivedSignature(prev: Readonly<Record<string, unknown>>): boolean {
  for (const key of initialSignatureKeys) {
    const value = prev[key];
    if (value !== undefined && value !== bodyFluidInitialState[key]) return false;
  }
  return true;
}

type SodiumIntakeSummary = {
  sodiumIntakeMmol: number;
  estimatedSodiumIntakeMmol: number;
  unaccountedSodiumIntakeCount: number;
};

function summarizeSodiumIntake(
  actions: readonly unknown[],
  dt: number,
): SodiumIntakeSummary {
  let sodiumIntakeMmol = 0;
  let estimatedSodiumIntakeMmol = 0;
  let unaccountedSodiumIntakeCount = 0;
  for (const action of actions) {
    if (parseIntake(action, dt) === null) continue;
    const recorded = readRecordedNutrition(action)
      ?? buildRecordedNutritionFromIntake(action, { source: 'direct' });
    const sodium = recorded.fields.sodiumMg;
    if (sodium.status === 'known') {
      sodiumIntakeMmol += sodium.value / sodiumMgPerMmol;
    } else if (sodium.status === 'estimated') {
      const mmol = sodium.value / sodiumMgPerMmol;
      sodiumIntakeMmol += mmol;
      estimatedSodiumIntakeMmol += mmol;
    } else {
      unaccountedSodiumIntakeCount += 1;
    }
  }
  return { sodiumIntakeMmol, estimatedSodiumIntakeMmol, unaccountedSodiumIntakeCount };
}

function readElectrolyteGroup(
  value: unknown,
  label: string,
): { kind: 'none' } | { kind: 'request'; part: string; field: string } | { kind: 'concentration'; part: string; field: string } {
  if (value === undefined) return { kind: 'none' };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`bodyFluid outlet ${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  if (record.kind === 'none') return { kind: 'none' };
  if (record.kind !== 'request' && record.kind !== 'concentration') {
    throw new Error(`bodyFluid outlet ${label}.kind must be "none", "request" or "concentration"`);
  }
  if (typeof record.part !== 'string' || !record.part || typeof record.field !== 'string' || !record.field) {
    throw new Error(`bodyFluid outlet ${label} must declare nonempty part and field`);
  }
  return { kind: record.kind, part: record.part, field: record.field };
}

function actualElectrolyteLoss(
  source: ReturnType<typeof readElectrolyteGroup>,
  io: BodyWaterIO,
  requestMl: number,
  amountMl: number,
  availableMmol: number,
): number {
  if (source.kind === 'none') return 0;
  if (source.kind === 'request') {
    const requestMmol = Math.max(
      0,
      finiteOrZero(io.read(source.part)?.[source.field]),
    );
    const intended = requestMl > 0 ? requestMmol * (amountMl / requestMl) : 0;
    return Math.min(intended, availableMmol);
  }
  const concentrationMmolPerL = Math.max(
    0,
    finiteOrZero(io.read(source.part)?.[source.field]),
  );
  const intended = (amountMl * concentrationMmolPerL) / 1000;
  return Math.min(intended, availableMmol);
}

export function createBodyWater(outlets: readonly WaterOutlet[]): BodyWaterModule {
  const validatedOutlets = outlets.map((outlet, index) => ({
    requestPart: outlet.requestPart,
    requestField: outlet.requestField,
    toPart: outlet.toPart,
    toField: outlet.toField,
    sodium: readElectrolyteGroup(outlet.sodium, `outlets[${index}].sodium`),
    potassium: readElectrolyteGroup(outlet.potassium, `outlets[${index}].potassium`),
    sodiumLossField: typeof outlet.sodiumLossField === 'string' ? outlet.sodiumLossField : undefined,
    potassiumLossField: typeof outlet.potassiumLossField === 'string' ? outlet.potassiumLossField : undefined,
  }));
  const fields: BodyWaterFields = {
    waterVolumeMl: {
      unit: 'mL',
      mode: 'absolute',
      transferIn: ['smallIntestine.waterVolumeMl', 'colon.reclaimedWaterMl'],
      transferOut: outlets.map((outlet) => `${outlet.toPart}.${outlet.toField}`),
    },
    waterDeficit: { unit: '1', mode: 'absolute' },
    sodiumPoolMmol: { unit: 'mmol', mode: 'absolute' },
    potassiumPoolMmol: { unit: 'mmol', mode: 'absolute' },
    ecfWaterMl: { unit: 'mL', mode: 'absolute' },
    icfWaterMl: { unit: 'mL', mode: 'absolute' },
    plasmaSodiumMmolL: { unit: 'mmol/L', mode: 'absolute' },
    plasmaPotassiumMmolL: { unit: 'mmol/L', mode: 'absolute' },
    plasmaOsmolalityMOsmKg: { unit: 'mOsm/kg', mode: 'absolute' },
    plasmaVolumeMl: { unit: 'mL', mode: 'absolute' },
    sodiumIntakeMmol: { unit: 'mmol', mode: 'absolute' },
    estimatedSodiumIntakeMmol: { unit: 'mmol', mode: 'absolute' },
    unaccountedSodiumIntakeCount: { unit: '1', mode: 'absolute' },
    potassiumIntakeMmol: { unit: 'mmol', mode: 'absolute' },
    urineSodiumMmol: { unit: 'mmol', mode: 'absolute' },
    urinePotassiumMmol: { unit: 'mmol', mode: 'absolute' },
    sweatSodiumMmol: { unit: 'mmol', mode: 'absolute' },
    sweatPotassiumMmol: { unit: 'mmol', mode: 'absolute' },
    bleedingSodiumMmol: { unit: 'mmol', mode: 'absolute' },
    bleedingPotassiumMmol: { unit: 'mmol', mode: 'absolute' },
    milkSodiumMmol: { unit: 'mmol', mode: 'absolute' },
    milkPotassiumMmol: { unit: 'mmol', mode: 'absolute' },
  };

  function heartbeat(io: BodyWaterIO): void {
    const prev = io.read('bodyFluid') ?? bodyFluidInitialState;
    const startVolumeMl = Math.max(0, finiteOrZero(prev.waterVolumeMl));
    let startSodiumMmol = prev.sodiumPoolMmol === undefined
      ? bodyFluidInitialState.sodiumPoolMmol
      : Math.max(0, finiteOrZero(prev.sodiumPoolMmol));
    let startPotassiumMmol = prev.potassiumPoolMmol === undefined
      ? bodyFluidInitialState.potassiumPoolMmol
      : Math.max(0, finiteOrZero(prev.potassiumPoolMmol));
    if (
      startVolumeMl !== referenceVolumeMl
      && hasInitialDerivedSignature(prev)
      && referenceVolumeMl > 0
    ) {
      const scale = startVolumeMl / referenceVolumeMl;
      startSodiumMmol = referenceSodiumPoolMmol * scale;
      startPotassiumMmol = referencePotassiumPoolMmol * scale;
    }
    const readings = deriveReadings(startVolumeMl, startSodiumMmol, startPotassiumMmol);

    const requestsMl = validatedOutlets.map((outlet) => Math.max(
      0,
      finiteOrZero(io.read(outlet.requestPart)?.[outlet.requestField]),
    ));
    let remainingMl = startVolumeMl;
    const amountsMl = requestsMl.map((requestMl) => {
      const amountMl = Math.min(requestMl, remainingMl);
      remainingMl = Math.max(0, remainingMl - amountMl);
      return amountMl;
    });
    const waterDeficit = clamp((referenceVolumeMl - startVolumeMl) / deficitScaleMl, -1, 1);

    const next: BodyFluidState = {
      waterVolumeMl: startVolumeMl,
      waterDeficit,
      sodiumPoolMmol: 0,
      potassiumPoolMmol: 0,
      ecfWaterMl: readings.ecfWaterMl,
      icfWaterMl: readings.icfWaterMl,
      plasmaSodiumMmolL: readings.plasmaSodiumMmolL,
      plasmaPotassiumMmolL: readings.plasmaPotassiumMmolL,
      plasmaOsmolalityMOsmKg: readings.plasmaOsmolalityMOsmKg,
      plasmaVolumeMl: readings.plasmaVolumeMl,
      sodiumIntakeMmol: 0,
      estimatedSodiumIntakeMmol: 0,
      unaccountedSodiumIntakeCount: 0,
      potassiumIntakeMmol: 0,
      urineSodiumMmol: 0,
      urinePotassiumMmol: 0,
      sweatSodiumMmol: 0,
      sweatPotassiumMmol: 0,
      bleedingSodiumMmol: 0,
      bleedingPotassiumMmol: 0,
      milkSodiumMmol: 0,
      milkPotassiumMmol: 0,
    };

    let availableSodiumMmol = startSodiumMmol;
    let availablePotassiumMmol = startPotassiumMmol;
    let lostSodiumMmol = 0;
    let lostPotassiumMmol = 0;
    for (let index = 0; index < validatedOutlets.length; index++) {
      const outlet = validatedOutlets[index];
      const requestMl = requestsMl[index];
      const amountMl = amountsMl[index];
      const sodiumLossMmol = actualElectrolyteLoss(
        outlet.sodium,
        io,
        requestMl,
        amountMl,
        availableSodiumMmol,
      );
      availableSodiumMmol = Math.max(0, availableSodiumMmol - sodiumLossMmol);
      lostSodiumMmol += sodiumLossMmol;
      if (outlet.sodiumLossField && sodiumLossMmol !== 0) {
        (next as unknown as Record<string, number>)[outlet.sodiumLossField] = sodiumLossMmol;
      }
      const potassiumLossMmol = actualElectrolyteLoss(
        outlet.potassium,
        io,
        requestMl,
        amountMl,
        availablePotassiumMmol,
      );
      availablePotassiumMmol = Math.max(0, availablePotassiumMmol - potassiumLossMmol);
      lostPotassiumMmol += potassiumLossMmol;
      if (outlet.potassiumLossField && potassiumLossMmol !== 0) {
        (next as unknown as Record<string, number>)[outlet.potassiumLossField] = potassiumLossMmol;
      }
    }

    const dt = typeof io.dt === 'number' && Number.isFinite(io.dt)
      ? Math.max(0, io.dt)
      : 60;
    const actions = Array.isArray(io.actions) ? io.actions : [];
    const intake = summarizeSodiumIntake(actions, dt);
    const potassiumIntakeMmol = (potassiumMaintenanceIntakeMmolPerDay * (dt / 60)) / 1440;
    next.sodiumIntakeMmol = intake.sodiumIntakeMmol;
    next.estimatedSodiumIntakeMmol = intake.estimatedSodiumIntakeMmol;
    next.unaccountedSodiumIntakeCount = intake.unaccountedSodiumIntakeCount;
    next.potassiumIntakeMmol = potassiumIntakeMmol;
    next.sodiumPoolMmol = Math.max(0, startSodiumMmol - lostSodiumMmol) + intake.sodiumIntakeMmol;
    next.potassiumPoolMmol = Math.max(0, startPotassiumMmol - lostPotassiumMmol) + potassiumIntakeMmol;

    io.write(next);
    for (let index = 0; index < validatedOutlets.length; index++) {
      const outlet = validatedOutlets[index];
      io.transfer('bodyFluid', 'waterVolumeMl', outlet.toPart, outlet.toField, amountsMl[index]);
    }
  }

  return { initialState: bodyFluidInitialState, fields, heartbeat };
}
