/*
 * 肝糖原自主摄取与释放脚本（部位 `liver`）；部位 `liver` 的唯一写者。
 *
 * 消费者：`glucose`。本脚本每轮按自己的参数（最大摄糖速率、半饱和超基线量、胰岛素敏感度）
 * 与轮初 `glucose.excessMassG`、`pancreasEndocrine.insulinPmolL`（按基线 60 pmol/L 换算为
 * `insulinRelative = insulinPmolL / 60`）自主计算
 * `storageRequestG`，再按轮初存量与上一轮未决请求把请求钳到剩余容量；`glucose` 下一轮按结算顺序支付，经
 * transfer 转入 `storageG`。请求与到账分离：`storageRequestG` 是本轮请求，`storageG` 是
 * 已到账、尚未并入存量的实际量（`transferIn`，每轮 write 归 0）。
 *
 * 释放由本脚本当轮发起：静息稳态维持基础肝糖释放，餐后由轮初高血糖本身（glucose per se）
 * 与血浆胰岛素（`pancreasEndocrine.insulinPmolL`）协同直接抑制；低血糖或胰高血糖素高于基线时发起
 * `liver.glycogenG → glucose.glucoseMassG` 的 transfer，把糖原真实补回血糖；释放速率再乘
 * 轮初 `adrenal.cortisolNmolL / 180`（仅在低血糖/胰高血糖素/交感或皮质醇明显应激时生效）与交感倍率。
 * 只有肝与肾向血液放糖；肌肉与脂肪不释放葡萄糖（且肾糖异生不读取胰岛素，避免跨器官重复计数）。
 * 释放量恒受 `prev.glycogenG + prev.storageG` 钳制，存量耗尽后 `release = 0`。释放与摄糖请求各自计算、
 * 互不挪用：请求由轮初 `excessMassG` 与 `insulinRelative` 决定，释放由轮初血糖、胰岛素、胰高血糖素、
 * 皮质醇与交感信号共同决定。
 *
 * 储量上限：`glycogenCapacityG` 是本脚本每轮从参数写出的常量字段，不是 transfer 目标。
 * 请求先按自身速率算，再钳到轮初剩余容量。上一轮写出的 `storageRequestG` 会在同轮由
 * `glucose` 结算到 `storageG`，所以它尚未进入 `glycogenG + storageG`，也必须预留：
 *   pendingStorageRequestG = max(0, prev.storageRequestG)
 *   remainingCapacityG = max(0, glycogenCapacityG
 *                              − (prev.glycogenG + prev.storageG)
 *                              − pendingStorageRequestG)
 * 肝已满时请求为 0，超出部分留在血糖池，由 `glucose` 按其自身残余清除处理。结算按实际
 * 支付进入 `storageG`；若源池不足、实付小于请求，下一轮预留自动缩到新请求，不保留旧余额。
 * 已有存量高于容量时不截断，只让新请求为 0，释放逻辑照常。`glucose` 结算时还会按轮初
 * `glycogenCapacityG − glycogenG − storageG` 再钳一次实际支付，所以旧档留下的超大未决
 * `storageRequestG` 也不会把存量推过容量；未付克数留在血糖池，不丢弃。
 *
 * 公式（design，`dtMin = io.dt / 60`）：
 *   baselineMgDl = 90，basalInsulinPmolL = 60，referenceInsulinSensitivity = 0.5
 *   response = max(0, 1 + insulinSensitivity × (insulinRelative − 1))
 *   storageRequestG = min(
 *     maxUptakeRateGPerMin × (excessMassG / (excessMassG + halfMaxExcessG)) × response × dtMin,
 *     remainingCapacityG,
 *   )
 *   stored      = prev.glycogenG + prev.storageG
 *   deficitMgDl = max(0, baselineMgDl − G)
 *   excessMgDl  = max(0, G − baselineMgDl)
 *   excessInsulinPmolL = max(0, insulinPmolL − basalInsulinPmolL)
 *   hepaticInsulinFactor = max(0, insulinSensitivity) / referenceInsulinSensitivity
 *   glucoseSuppressionTerm = excessMgDl / outputGlucoseSuppressionScaleMgDl
 *   insulinSuppressionTerm = hepaticInsulinFactor × excessInsulinPmolL / (outputInsulinHalfSuppressionPmolL − basalInsulinPmolL)
 *   suppression = 1 / (1 + glucoseSuppressionTerm + insulinSuppressionTerm)
 *   rawRate     = (basalOutputRateGPerMin × suppression
 *                 + hypoglycemiaOutputGainGPerMinPerMgDl × deficitMgDl
 *                 + glucagonOutputGainGPerMin × max(0, glucagonRelative − 1))
 *                 × effectiveCortisol × sympatheticMultiplier
 *   rate        = clamp(rawRate, 0, maxOutputRateGPerMin)
 *   release     = min(rate × dtMin, max(0, stored))
 *   write {
 *     glycogenG: max(0, stored),
 *     storageG: 0,
 *     glycogenCapacityG,
 *     storageRequestG,
 *     outputG: release,
 *   }
 *   transfer liver.glycogenG → glucose.glucoseMassG: release（release > 0 时）
 * `excessMassG`、`concentrationMgDl`、`insulinPmolL`、`glucagonRelative` 与
 * `cortisolNmolL` 都是轮初快照；90 mg/dL 参考值与 `glucose.baselineConcentrationMgDl`、
 * `pancreasEndocrine.referenceGlucoseMgDl` 的工程基线一致，只是反调节参考，不是实测低血糖
 * 阈值。将胰岛素抑制与高血糖抑制放在同一个饱和分母内，并用 `SRC-MEVORACH-1998` 尺度
 * (`124 mg/dL`) 替换旧 `30 mg/dL` 代理值，避免高血糖分支继续兼当胰岛素代理造成重复计算；
 * 且 `insulinPmolL <= 60` 时 `insulinSuppressionTerm = 0`，避免低血糖期与低血糖/胰高血糖素反调节重复累加。
 *
 * 时序（design）：第 N 轮本脚本写出 `storageRequestG`；`glucose` 在同轮读到的仍是轮初
 * （第 N−1 轮）请求，本轮结算后把实际到账写入 `storageG`；第 N+1 轮本脚本把 `storageG`
 * 并入 `glycogenG` 并归零 `storageG`。`release` 经随后的 transfer 从刚写入的 `glycogenG`
 * 扣除；Gateway 先应用 write 再按目标名结算 transfer，因此不会透支。`outputG` 只是本轮
 * 实际释放记录，不参与外源碳水质量账（释放是内部转移）。
 *
 * 证据与未验证（详见 `organs/human-organs/liver/references/notes/`）：
 * - `SRC-RIZZA-1981` / `rizza-1981` (`PMID 7018254`, n=15 健康成人正常血糖阶梯钳夹 + [3-3H]葡萄糖):
 *   HGP 半抑制 `ED50 = 29 ± 2 µU/mL`（± 类型未标，按 `6.0 pmol/L` 换算约为 `174 pmol/L`），低于外周
 *   摄糖 `ED50 = 55 ± 7 µU/mL`（`P < 0.01`）；只支撑肝抑制高敏于外周的方向与量级，因属外周钳夹且缺
 *   门静脉首过梯度及模型内 `124/174` 双曲线映射，参数标 `design`、`source: SRC-RIZZA-1981`。
 * - `SRC-MEVORACH-1998` / `mevorach-1998` (`PMID 9710443`, DOI `10.1172/JCI2720`, 健康对照等胰岛素高血糖钳夹):
 *   胰岛素、胰高血糖素、GH 固定于基础态时血糖 `90→180 mg/dL` 单独抑制 EGP `42%`（对应尺度约 `124 mg/dL`）；
 *   摘要未单列各组例数与误差型，标 `design`、`source: SRC-MEVORACH-1998`。
 * - 动物实验单列（不作人体定量依据）：如 `SRC-SINDELAR-1998`（PMID `9568682`，清醒犬）仅作门静脉胰岛素
 *   直接抑制糖原分解机制背景，已与人体定量参考单列隔离。
 * - `glycogen.parameters.json` 其余 10 项参数仍为 `status: design`、`source: null`；全脚本没有人体
 *   肝糖原储量/容量、门静脉胰岛素实测或独立外部验证（`validated` = 0）。未建模：容量随个体变化、
 *   餐后肝糖异生细化、FFA 间接通路、门静脉-外周胰岛素首过差、胆汁/解毒/蛋白合成与个体差异。
 *
 * 边界：`glucose` 未加载时释放按参考 90 mg/dL、`excessMassG` 按 0 回退；
 * `pancreasEndocrine` 未加载时按 `glucagonRelative = 1`、`insulinPmolL = 60` 回退；
 * `adrenal` 未加载时按 `cortisolNmolL = 180` 回退。上游已加载但字段缺失、非有限或为负时
 * 抛错使本轮失败，且不写状态、不发起 transfer，不用健康常量掩盖异常；合法 0 浓度、0 超基线量、
 * 0 胰高血糖素与 0 皮质醇相对信号都是有效读数。
 */
import {
  loadParameters,
  requireParameter,
  scaleByBodyWeight,
} from '../../../lib/parameters.js';

export const id = 'liver';
export const actionTypes: string[] = [];

type LiverState = {
  glycogenG: number;
  storageG: number;
  glycogenCapacityG: number;
  storageRequestG: number;
  outputG: number;
};

type SavedLiverState = {
  readonly glycogenG?: unknown;
  readonly storageG?: unknown;
  readonly storageRequestG?: unknown;
};

type GlucoseReading = {
  concentrationMgDl?: unknown;
  excessMassG?: unknown;
};

type PancreasReading = {
  glucagonRelative?: unknown;
  insulinPmolL?: unknown;
};

type AdrenalReading = {
  cortisolNmolL?: unknown;
};

const parameters = loadParameters(new URL('./glycogen.parameters.json', import.meta.url));
const maxOutputRateGPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'liver.maxOutputRateGPerMin'),
  'liver.maxOutputRateGPerMin',
);
const basalOutputRateGPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'liver.basalOutputRateGPerMin'),
  'liver.basalOutputRateGPerMin',
);
const hypoglycemiaOutputGainGPerMinPerMgDl = scaleByBodyWeight(
  requireParameter(parameters, 'liver.hypoglycemiaOutputGainGPerMinPerMgDl'),
  'liver.hypoglycemiaOutputGainGPerMinPerMgDl',
);
const glucagonOutputGainGPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'liver.glucagonOutputGainGPerMin'),
  'liver.glucagonOutputGainGPerMin',
);
const initialGlycogenG = scaleByBodyWeight(
  requireParameter(parameters, 'liver.initialGlycogenG'),
  'liver.initialGlycogenG',
);
const glycogenCapacityG = scaleByBodyWeight(
  requireParameter(parameters, 'liver.glycogenCapacityG'),
  'liver.glycogenCapacityG',
);
const maxUptakeRateGPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'liver.maxUptakeRateGPerMin'),
  'liver.maxUptakeRateGPerMin',
);
const halfMaxExcessG = scaleByBodyWeight(
  requireParameter(parameters, 'liver.halfMaxExcessG'),
  'liver.halfMaxExcessG',
);
const insulinSensitivity = requireParameter(parameters, 'liver.insulinSensitivity');
const sympatheticOutputGain = requireParameter(parameters, 'liver.sympatheticOutputGain');
const outputGlucoseSuppressionScaleMgDl = requireParameter(
  parameters,
  'liver.outputGlucoseSuppressionScaleMgDl',
);
const outputInsulinHalfSuppressionPmolL = requireParameter(
  parameters,
  'liver.outputInsulinHalfSuppressionPmolL',
);

const baselineMgDl = 90;
const REFERENCE_LIVER_INSULIN_SENSITIVITY = 0.5;

export const initialState: LiverState = {
  glycogenG: initialGlycogenG,
  storageG: 0,
  glycogenCapacityG,
  storageRequestG: 0,
  outputG: 0,
};

export const fields = {
  glycogenG: {
    unit: 'g',
    mode: 'absolute',
    transferOut: ['glucose.glucoseMassG'],
  },
  storageG: {
    unit: 'g',
    mode: 'absolute',
    transferIn: ['glucose.glucoseMassG'],
  },
  glycogenCapacityG: { unit: 'g', mode: 'absolute' },
  storageRequestG: { unit: 'g', mode: 'absolute' },
  outputG: { unit: 'g', mode: 'absolute' },
};

type IO = {
  read(id: 'liver'): Readonly<SavedLiverState> | undefined;
  read(id: 'glucose'): Readonly<GlucoseReading> | undefined;
  read(id: 'pancreasEndocrine'): Readonly<PancreasReading> | undefined;
  read(id: 'adrenal'): Readonly<AdrenalReading> | undefined;
  readonly dt: number;
  write(next: LiverState): void;
  transfer(
    fromPart: 'liver',
    fromField: 'glycogenG',
    toPart: 'glucose',
    toField: 'glucoseMassG',
    amount: number,
  ): void;
};

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function concentrationOf(glucose: Readonly<GlucoseReading>): number {
  const concentrationMgDl = glucose.concentrationMgDl;
  if (
    typeof concentrationMgDl !== 'number'
    || !Number.isFinite(concentrationMgDl)
    || concentrationMgDl < 0
  ) {
    throw new Error(
      'liver: glucose.concentrationMgDl must be a finite non-negative number',
    );
  }
  return concentrationMgDl;
}

function excessOf(glucose: Readonly<GlucoseReading>): number {
  const excessMassG = glucose.excessMassG;
  if (
    typeof excessMassG !== 'number'
    || !Number.isFinite(excessMassG)
    || excessMassG < 0
  ) {
    throw new Error(
      'liver: glucose.excessMassG must be a finite non-negative number',
    );
  }
  return excessMassG;
}

function glucagonRelativeOf(pancreas: Readonly<PancreasReading>): number {
  const glucagonRelative = pancreas.glucagonRelative;
  if (
    typeof glucagonRelative !== 'number'
    || !Number.isFinite(glucagonRelative)
    || glucagonRelative < 0
  ) {
    throw new Error(
      'liver: pancreasEndocrine.glucagonRelative must be a finite non-negative number',
    );
  }
  return glucagonRelative;
}

const BASAL_INSULIN_PMOL_L = 60;
const REFERENCE_CORTISOL_NMOL_L = 180;

function insulinPmolLOf(pancreas: Readonly<PancreasReading>): number {
  const insulinPmolL = pancreas.insulinPmolL;
  if (
    typeof insulinPmolL !== 'number'
    || !Number.isFinite(insulinPmolL)
    || insulinPmolL < 0
  ) {
    throw new Error(
      'liver: pancreasEndocrine.insulinPmolL must be a finite non-negative number',
    );
  }
  return insulinPmolL;
}

function cortisolRelativeOf(adrenal: Readonly<AdrenalReading>): number {
  const cortisolNmolL = adrenal.cortisolNmolL;
  if (
    typeof cortisolNmolL !== 'number'
    || !Number.isFinite(cortisolNmolL)
    || cortisolNmolL < 0
  ) {
    throw new Error(
      'liver: adrenal.cortisolNmolL must be a finite non-negative number',
    );
  }
  return cortisolNmolL / REFERENCE_CORTISOL_NMOL_L;
}

export function heartbeat(io: IO): void {
  const prev = io.read(id) ?? initialState;
  const storedG = finiteOrZero(prev.glycogenG) + finiteOrZero(prev.storageG);
  const availableG = Math.max(0, storedG);

  const glucose = io.read('glucose');
  const glucoseMgDl = glucose === undefined ? baselineMgDl : concentrationOf(glucose);
  const excessMassG = glucose === undefined ? 0 : excessOf(glucose);
  const pancreas = io.read('pancreasEndocrine');
  const glucagonRelative = pancreas === undefined ? 1 : glucagonRelativeOf(pancreas);
  const insulinPmolL = pancreas === undefined ? BASAL_INSULIN_PMOL_L : insulinPmolLOf(pancreas);
  const insulinRelative = insulinPmolL / BASAL_INSULIN_PMOL_L;
  const adrenal = io.read('adrenal');
  const cortisolRelative = adrenal === undefined ? 1 : cortisolRelativeOf(adrenal);
  const rawSympathetic = (io as { read(id: string): Readonly<{ sympatheticMm?: unknown }> | undefined }).read('autonomic')?.sympatheticMm;
  const sympatheticMm = typeof rawSympathetic === 'number' && Number.isFinite(rawSympathetic)
    ? Math.min(100, Math.max(0, rawSympathetic))
    : 0;
  const sympatheticMultiplier = 1 + sympatheticOutputGain * sympatheticMm;

  const dtMin = io.dt / 60;

  const deficitMgDl = Math.max(0, baselineMgDl - glucoseMgDl);
  const excessMgDl = Math.max(0, glucoseMgDl - baselineMgDl);
  const excessInsulinPmolL = Math.max(0, insulinPmolL - BASAL_INSULIN_PMOL_L);
  const halfSuppressionDeltaPmolL = Math.max(
    1e-6,
    outputInsulinHalfSuppressionPmolL - BASAL_INSULIN_PMOL_L,
  );
  const hepaticInsulinFactor = REFERENCE_LIVER_INSULIN_SENSITIVITY > 0
    ? Math.max(0, insulinSensitivity) / REFERENCE_LIVER_INSULIN_SENSITIVITY
    : 0;
  const glucoseSuppressionTerm = outputGlucoseSuppressionScaleMgDl > 0
    ? excessMgDl / outputGlucoseSuppressionScaleMgDl
    : 0;
  const insulinSuppressionTerm =
    hepaticInsulinFactor * (excessInsulinPmolL / halfSuppressionDeltaPmolL);
  const suppression = 1 / (1 + glucoseSuppressionTerm + insulinSuppressionTerm);
  const activeStressOrDeficit = deficitMgDl > 0
    || glucagonRelative > 1
    || sympatheticMm > 0
    || cortisolRelative > 1.4;
  const effectiveCortisol = activeStressOrDeficit ? Math.max(0, cortisolRelative) : 1;
  const rawRate = (
    basalOutputRateGPerMin * suppression
    + hypoglycemiaOutputGainGPerMinPerMgDl * deficitMgDl
    + glucagonOutputGainGPerMin * Math.max(0, glucagonRelative - 1)
  ) * effectiveCortisol * sympatheticMultiplier;
  const rate = Math.min(maxOutputRateGPerMin, Math.max(0, rawRate));
  const releaseG = Math.min(rate * dtMin, availableG);

  const pendingStorageRequestG = Math.max(0, finiteOrZero(prev.storageRequestG));
  const remainingCapacityG = Math.max(
    0,
    glycogenCapacityG - availableG - pendingStorageRequestG,
  );
  const insulinResponse = Math.max(0, 1 + insulinSensitivity * (insulinRelative - 1));
  const storageRequestG = Math.min(
    maxUptakeRateGPerMin
      * (excessMassG / (excessMassG + halfMaxExcessG))
      * insulinResponse
      * dtMin,
    remainingCapacityG,
  );

  io.write({
    glycogenG: availableG,
    storageG: 0,
    glycogenCapacityG,
    storageRequestG,
    outputG: releaseG,
  });
  if (releaseG > 0) {
    io.transfer(id, 'glycogenG', 'glucose', 'glucoseMassG', releaseG);
  }
}
