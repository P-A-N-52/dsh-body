/**
 * 部位 `stomachSensory`：胃壁机械感受的归一化代理（P0），写 `mechanical` 与过充盈胀感
 * `overfullnessMm`。P0 没有消费者；P1 由 `brain/interoception.ts` 读取，但仍没有通知或会话消费者。
 *
 * 直接证据：无。`source-index.csv` 没有胃壁张力或机械感受末梢的人体测量；
 * `stomachSensory.referenceVolumeMl`（500 mL，M45 调参后的工程值，原 1000）、
 * `stomachSensory.response.exponent`（1）与过充盈参数 `distensionOnsetMl`（1000 mL）、
 * `distensionReferenceMl`（3000 mL）都是 `design`，不是人体拟合。
 *
 * 相关但不能替代：`SRC-LEVINE-2015` / `levine-2015`
 * （`organs/human-organs/stomach/references/notes/levine-2015.md`；原文定位 Table 1 与 Methods 第 3 节，
 * 笔记获取状态为全文）。该研究报告 237 mL、355 kcal 高脂液餐后 0–60 min 的胃饱满 VAS
 * （0–100，n=16，mean±SEM）；VAS 是症状强度，不是胃壁张力或迷走传入放电，该研究也没有测胃容积或胃内压力，
 * 不能用来标定本代理。`SRC-CAMPS-2016`
 * （`organs/human-organs/stomach/references/notes/camps-2016.md`，摘要 Results）的 40 min 饱感点值
 * 同样只是相关参考：它测的是胃内容量与主观食欲评分，没有测胃壁机械感受。
 *
 * `mechanical = min(1, volumeMl / referenceVolumeMl) ^ exponent` 是归一化充盈代理，
 * 不是张力，也不是神经放电；读的是轮初快照，同一轮摄入要下一轮才反映。
 *
 * `overfullnessMm`（design，M49）是过充盈胀感代理，解决机械读数在参考量处饱和后
 * 「500 mL 与 5000 mL 的 fullness 完全相同」（M44 P0 读数侧）的问题：
 * `overfullnessMm = clamp(100 × (volumeMl − distensionOnsetMl)
 * / (distensionReferenceMl − distensionOnsetMl), 0, 100)`。它在 `mechanical` 到顶（≥ 参考量）
 * 之后才起效（onset 默认 1000 mL > reference 500 mL），到 `distensionReferenceMl`（默认 3000 mL）
 * 饱和于 100 mm，介于两者之间随容量单调上升，从而区分 1.2 L 与 5 L；≤ onset 时恒为 0，
 * 不改写小餐的既有读数。它读同一个轮初快照，是胀满感的工程代理，不是胃内压、疼痛或
 * NAFLD/胃瘫等临床测量；线性斜率与两个阈值都是工程假设。输出经既有 0–100 钳位，
 * 缺失/非有限/负体积按 0。
 */
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export const id = 'stomachSensory';
export const actionTypes = [];

type SensoryState = {
  mechanical: number;
  overfullnessMm: number;
};

type StomachState = {
  volumeMl: number;
};

type IO = {
  read(id: 'stomach'): Readonly<StomachState> | undefined;
  write(next: SensoryState): void;
};

const parameters = loadParameters(new URL('./gastric-sensory.parameters.json', import.meta.url));
const referenceVolumeMl = requireParameter(parameters, 'stomachSensory.referenceVolumeMl');
const exponent = requireParameter(parameters, 'stomachSensory.response.exponent');
const distensionOnsetMl = requireParameter(parameters, 'stomachSensory.distension.onsetMl');
const distensionReferenceMl = requireParameter(parameters, 'stomachSensory.distension.referenceMl');

export const initialState: SensoryState = {
  mechanical: 0,
  overfullnessMm: 0,
};

export const fields = {
  mechanical: { unit: '1', mode: 'absolute' },
  overfullnessMm: { unit: 'mm', mode: 'absolute' },
};

export function heartbeat(io: IO): void {
  const volumeMl = io.read('stomach')?.volumeMl;
  const volume = typeof volumeMl === 'number' && Number.isFinite(volumeMl) ? Math.max(0, volumeMl) : 0;
  const ratio = Math.min(1, volume / referenceVolumeMl);
  io.write({
    mechanical: ratio ** exponent,
    overfullnessMm: Math.min(
      100,
      Math.max(0, (100 * (volume - distensionOnsetMl)) / (distensionReferenceMl - distensionOnsetMl)),
    ),
  });
}
