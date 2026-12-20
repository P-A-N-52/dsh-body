/*
 * 最小炎症发热驱动（feverDrive）：部位 `feverDrive` 的唯一写者，只写自身 4 个字段，
 * 只发布 `setpointOffsetC`（°C 温差），不读任何器官、没有 transfer/通知。
 *
 * 证据（笔记位置、原文定位、支撑范围、边界）：
 * - SRC-HARMON-2021 / harmon-2021（organs/human-organs/immune/references/notes/harmon-2021.md，
 *   Results → Physiological response to LPS infusion；fulltext_read）：12 名健康男性静脉
 *   2 ng/kg E. coli LPS，对照（发热）组 3 h 平均峰值体温 38.7±0.3 °C；仅支撑人内毒素发热
 *   约 3–4 h 峰时与约 38–39 °C 量级，`maxSetpointOffsetC = 1.5 °C` 为 `design` 工程偏移
 *   （原文未报基线核心温，且为实验内毒素模型非临床脓毒症）；不能推退热半时、细胞因子/PGE2
 *   浓度或病原体→severity 映射。
 * - SRC-PERNERSTORFER-1999 / pernerstorfer-1999（同目录笔记，摘要 Results；abstract_read）：
 *   30 名健康男性静脉 4 ng/kg 内毒素，安慰剂组 4 h 峰值体温 38.5±0.2 °C，寒战评分升高；
 *   仅支撑发热峰值量级与升温期寒战方向；不能映射退热药或内源退热动力学。
 * - SRC-KRABBE-2005 / krabbe-2005（同目录笔记，摘要 Results；abstract_read）：12 名健康年轻
 *   男性 0.2 ng/kg 内毒素下细胞因子显著上升而体温/HR/血压无显著变化；支撑低剂量亚发热边界
 *   ⇒ 不能从炎症或细胞因子自动推断发热，severity 必须由调用方显式给出。
 * - SRC-BLOMQVIST-2018 / blomqvist-2018（同目录笔记，Abstract 与 PMC6047205 机制正文；
 *   fulltext_read）：PGE2/EP3 是发热的最终介质，MnPO 环路解除对 DMH/rMR 交感神经元的抑制，
 *   激活产热、寒战、皮肤血管收缩与心动过速；支撑“发热是受调节的设定点上移、效应器含寒战
 *   与皮肤血管收缩”的机制方向。不能推人体 PGE2 剂量-反应、幅度、半时或 HR 定量，心动过速
 *   仅方向、本次不接 heart。
 * - SRC-LENHARDT-1996 / lenhardt-1996（同目录笔记，摘要；abstract_read）：综述摘要支持发热
 *   时程方向（升温期寒战/血管收缩、退热期血管舒张/出汗）；**无定量时间常数**，因此
 *   `decayHalfTimeMin = 90 min` 只能是 `design` 占位（source: null），`riseHalfTimeMin = 45 min`
 *   同样是无来源的工程选择。
 *
 * 动作（`actionTypes = ['set_inflammation']`）：显式结构化输入，`severity` 必填有限 [0,1]
 * （0 = 清除），`durationMin` 可选有限 ≥0（省略/0 = 持续，>0 = 定时到点清零）。不加入
 * TRANSLATABLE_ACTION_TYPES，不从文本/关键词/衣物/环境推断；不建病原体/退热药字段，没有
 * actionContracts（非法动作在本域内忽略，Gateway 仍按 202 回执，状态不变）。同轮多个合法动作
 * 按 `io.actions` 顺序最后者覆盖（不累加不叠加）；非法动作不覆盖此前合法动作。
 *
 * 心跳（轮初快照，`dtMin = io.dt / 60`）：
 * (1) 若 `dtMin > 0` 且 `prev.inflammationRemainingMin > 0`：剩余时间减 `dtMin`，≤0 时归 0
 *     并把当前目标 severity 清零（脉冲到期）；
 * (2) 扫描合法 `set_inflammation` 动作：target = severity，durationMin > 0 时剩余时间设为
 *     durationMin，否则为 0（持续）；
 * (3) 一阶半时演进 `nextDrive = target + (prevDrive − target) × 2^(−dtMin / halfTime)`，
 *     `halfTime = target > prevDrive ? riseHalfTimeMin : decayHalfTimeMin`，钳到 [0,1]，
 *     `dtMin ≤ 0` 不变化；severity = 0 或到期只把 target 置 0，驱动按 decay 渐降（设定点
 *     不瞬降）；
 * (4) 写全状态：`inflammationSeverity = target`、`inflammationRemainingMin = remaining`、
 *     `pyrogenicDrive = nextDrive`、`setpointOffsetC = maxSetpointOffsetC × nextDrive`
 *     （有限非负；`thermoregulation` 下一轮经 `readPublished('feverDrive')` 读取一次）。
 * 动作轮即开始演进；持续模式每轮保持 target 且 provider 每轮写 `setpointOffsetC` 保持发布新鲜。
 * 状态持久化、无 `resetOnStart`；发布恢复遵 Gateway 发布规则（失败不推进、重启清空）。
 *
 * design / 未建模（不是人体测量、拟合或独立验证）：
 * - 四个字段与半时动力学、动作覆盖语义均为工程假设；`pyrogenicDrive` 是 0–1 归一化驱动，
 *   不是细胞因子/PGE2 浓度；`inflammationSeverity` 是命令目标，不是临床严重度分级。
 * - 不建病原体/感染/脓毒症/过敏/自身免疫/伤口、白细胞/抗体/细胞因子/PGE2 浓度、肝/免疫/
 *   HPA 闭环、退热药/NSAIDs 动作或药代、棕色脂肪/非寒战产热、临床分度/惊厥/败血症/死亡结局，
 *   也不建剂量→severity 阈值或发热×月经周期定量交互。
 * - 本次不把发热接入 heart、sleepinessMm、HPA 或 autonomic（证据只有方向、无定量系数）；
 *   已接线的消费者是 thermoregulation 及其下游 skin/interoception/lungsVentilation，且
 *   `thermoregulation` 自身只把偏移用于寒战/舒张/热账/regionalThermal，不跳核心温。
 */
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export const id = 'feverDrive';
export const actionTypes = ['set_inflammation'];

type FeverDriveState = {
  inflammationSeverity: number;
  inflammationRemainingMin: number;
  pyrogenicDrive: number;
  setpointOffsetC: number;
};

type Action = {
  readonly type?: unknown;
  readonly severity?: unknown;
  readonly durationMin?: unknown;
};

type IO = {
  read(id: 'feverDrive'): Readonly<Partial<FeverDriveState>> | undefined;
  readonly actions: readonly (Action | null | undefined)[];
  readonly dt: number;
  write(next: FeverDriveState): void;
};

const parameters = loadParameters(new URL('./fever-drive.parameters.json', import.meta.url));
const maxSetpointOffsetC = requireFiniteNonNegative(
  requireParameter(parameters, 'feverDrive.maxSetpointOffsetC'),
  'feverDrive.maxSetpointOffsetC',
);
const riseHalfTimeMin = requireFinitePositive(
  requireParameter(parameters, 'feverDrive.riseHalfTimeMin'),
  'feverDrive.riseHalfTimeMin',
);
const decayHalfTimeMin = requireFinitePositive(
  requireParameter(parameters, 'feverDrive.decayHalfTimeMin'),
  'feverDrive.decayHalfTimeMin',
);

function requireFiniteNonNegative(value: unknown, parameterId: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${parameterId} must be a finite non-negative number`);
  }
  return value;
}

function requireFinitePositive(value: unknown, parameterId: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${parameterId} must be a positive finite number`);
  }
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export const initialState: FeverDriveState = {
  inflammationSeverity: 0,
  inflammationRemainingMin: 0,
  pyrogenicDrive: 0,
  setpointOffsetC: 0,
};

export const fields = {
  inflammationSeverity: { unit: '1', mode: 'absolute' },
  inflammationRemainingMin: { unit: 'min', mode: 'absolute' },
  pyrogenicDrive: { unit: '1', mode: 'absolute' },
  setpointOffsetC: { unit: '°C', mode: 'absolute' },
};

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  const dtMin = Math.max(0, finiteOr(io.dt, 60) / 60);
  let target = clamp(finiteOr(prev?.inflammationSeverity, 0), 0, 1);
  let remainingMin = Math.max(0, finiteOr(prev?.inflammationRemainingMin, 0));
  const prevDrive = clamp(finiteOr(prev?.pyrogenicDrive, 0), 0, 1);

  // (1) 定时脉冲按本轮 dt 推进；到期只清目标，驱动随后按 decay 半时回落。
  if (dtMin > 0 && remainingMin > 0) {
    remainingMin -= dtMin;
    if (remainingMin <= 0) {
      remainingMin = 0;
      target = 0;
    }
  }

  // (2) 合法 set_inflammation 动作按顺序覆盖目标与定时；非法动作整条忽略。
  for (const action of io.actions ?? []) {
    if (action?.type !== 'set_inflammation') continue;
    const severity = action.severity;
    if (typeof severity !== 'number' || !Number.isFinite(severity) || severity < 0 || severity > 1) {
      continue;
    }
    const rawDuration = action.durationMin;
    let durationMin = 0;
    if (rawDuration !== undefined) {
      if (typeof rawDuration !== 'number' || !Number.isFinite(rawDuration) || rawDuration < 0) {
        continue;
      }
      durationMin = rawDuration;
    }
    target = severity;
    remainingMin = durationMin;
  }

  // (3) 一阶半时驱动：升温与退热使用不同半时；dtMin <= 0 不推进。
  let nextDrive = prevDrive;
  if (dtMin > 0) {
    const halfTimeMin = target > prevDrive ? riseHalfTimeMin : decayHalfTimeMin;
    nextDrive = target + (prevDrive - target) * Math.pow(2, -dtMin / halfTimeMin);
  }
  nextDrive = clamp(nextDrive, 0, 1);
  const setpointOffsetC = Math.max(0, maxSetpointOffsetC * nextDrive);

  io.write({
    inflammationSeverity: target,
    inflammationRemainingMin: remainingMin,
    pyrogenicDrive: nextDrive,
    setpointOffsetC,
  });
}
