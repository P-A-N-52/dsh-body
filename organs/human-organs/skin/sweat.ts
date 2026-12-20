/*
 * 皮肤出汗脚本（skin）：只计算出汗请求；部位 `skin` 的唯一写者，不持有体液水，也不调用
 * transfer。消费者是 `bodyFluid`：其水账读取上一轮 `skin.sweatRequestMl` 作为向皮肤的转出
 * 上限，Gateway 在 transfer 阶段再把实际汗液加入 `skin.sweatVolumeMl`。本脚本每轮 write 先把
 * `sweatVolumeMl` 归 0，实际汗液只由 transferIn 增加。
 *
 * `climate.airTemperatureC` 改变轮初活动请求的温度因子（缺省 25°C）。热致请求先依据活动与
 * 原昼夜/睡眠设定点选阈值，再加本次运行已采用的发热增量与黄体增量各一次；阈值的静态参照是
 * 本体基线 `baselineCoreC`（不再固定 37 °C），夜间死区按动态目标是否低于本体基线选择（不切
 * 基线档），空气舒适带不进入出汗请求。湿度与衣层限制的是体温脚本的蒸发量，不改本脚本的
 * 请求曲线。不建皮温、湿润度或蒸发残余。参数见 `sweat.parameters.json`（全部 `design`、
 * `source: null`）。
 * 注意：Wenger 1976（`SRC-WENGER-1976`）记载的是夜间出汗与血管舒张阈值随调定点整体
 * **下移**（-0.57/-0.63 °C），不是阈间带加宽，不支持本脚本的死区偏置取值；两项死区
 * 偏置均为无登记来源的工程占位。
 */
import { getThermalProfile, loadParameters, requireParameter, scaleByBodyWeight } from '../../../lib/parameters.js';
import { defaultClimate } from '../../body-inputs/climate-state.js';
import {
  appliedFeverOffsetC,
  appliedLutealOffsetC,
  type PublishedThermalInput,
} from '../brain/thermoregulation-fever.ts';

export const id = 'skin';
export const actionTypes: string[] = [];

type SkinState = {
  sweatRequestMl: number;
  sweatVolumeMl: number;
};

type ActivityReading = {
  remainingExerciseMin?: unknown;
  intensity?: unknown;
};

type ThermoregulationReading = {
  coreTemperatureC?: unknown;
  setpointC?: unknown;
};

export const initialState: SkinState = {
  sweatRequestMl: 0,
  sweatVolumeMl: 0,
};

export const fields = {
  sweatRequestMl: { unit: 'mL', mode: 'absolute' },
  sweatVolumeMl: {
    unit: 'mL',
    mode: 'absolute',
    transferIn: ['bodyFluid.waterVolumeMl'],
  },
};

type IO = PublishedThermalInput & {
  getThermalProfile?: typeof getThermalProfile;
  read(partId: 'skin'): Readonly<SkinState> | undefined;
  read(partId: 'physicalActivity'): Readonly<ActivityReading> | undefined;
  read(partId: 'thermoregulation'): Readonly<ThermoregulationReading> | null | undefined;
  read(partId: 'climate'): Readonly<Partial<typeof defaultClimate>> | undefined;
  readonly dt: number;
  write(next: SkinState): void;
};

const parameters = loadParameters(new URL('./sweat.parameters.json', import.meta.url));
const referenceRateMlPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'skin.sweat.referenceRateMlPerMin'),
  'skin.sweat.referenceRateMlPerMin',
);
const ambientGainPerC = requireParameter(parameters, 'skin.sweat.ambientGainPerC');
const maxRateMlPerMin = scaleByBodyWeight(
  requireParameter(parameters, 'skin.sweat.maxRateMlPerMin'),
  'skin.sweat.maxRateMlPerMin',
);
const heatGain = scaleByBodyWeight(
  requireParameter(parameters, 'skin.heatGain'),
  'skin.heatGain',
);
const interthresholdOffsetC = requireParameter(parameters, 'skin.interthresholdOffsetC');
const nocturnalDeadbandOffsetC = requireParameter(parameters, 'skin.nocturnalDeadbandOffsetC');

const referenceTemperatureC = 25;
const thermoregulationSetpointC = 37;

type SweatRequestInput = {
  remainingExerciseMin: number;
  intensity: number;
  dtMin: number;
  ambientTemperatureC: number;
  baselineCoreC?: number;
  coreBandRelative?: boolean;
  coreTemperatureC?: number;
  setpointC?: number;
  feverSetpointOffsetC?: number;
  lutealSetpointOffsetC?: number;
};

export function sweatRequestMl({
  remainingExerciseMin,
  intensity,
  dtMin,
  ambientTemperatureC: temperatureC,
  baselineCoreC = getThermalProfile().baselineCoreC,
  coreBandRelative = true,
  coreTemperatureC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC,
  setpointC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC,
  feverSetpointOffsetC = 0,
  lutealSetpointOffsetC = 0,
}: SweatRequestInput): number {
  const temperatureFactor = Math.max(0, 1 + ambientGainPerC * (temperatureC - referenceTemperatureC));
  const exercising = remainingExerciseMin > 0 && intensity > 0;
  const exerciseRateMlPerMin = exercising
    ? referenceRateMlPerMin * intensity * temperatureFactor
    : 0;
  // 相对模式以本体基线为静态参照选死区与运动热阈；legacy 模式保持固定 37 °C 旧轨迹。
  const staticReferenceC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC;
  // 非运动静息（含刚停运动压力反射卸载期）保留阈间带死区，避免轻度微热或夜间昼夜谷值时误出汗
  const deadbandC = exercising
    ? 0
    : (setpointC < staticReferenceC ? nocturnalDeadbandOffsetC : interthresholdOffsetC);
  const thermalThresholdC = (exercising
    ? Math.max(staticReferenceC, setpointC)
    : setpointC + deadbandC) + feverSetpointOffsetC + lutealSetpointOffsetC;
  const thermalRateMlPerMin = heatGain * Math.max(0, coreTemperatureC - thermalThresholdC);
  const rateMlPerMin = Math.min(maxRateMlPerMin, exerciseRateMlPerMin + thermalRateMlPerMin);
  return dtMin > 0 ? rateMlPerMin * dtMin : 0;
}

function requireFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`physicalActivity.${name} must be a finite number`);
  }
  return value;
}

function readActivity(io: IO): { remainingExerciseMin: number; intensity: number } | undefined {
  const activity = io.read('physicalActivity');
  if (activity === undefined) return undefined;
  const remainingExerciseMin = requireFinite(activity.remainingExerciseMin, 'remainingExerciseMin');
  const intensity = requireFinite(activity.intensity, 'intensity');
  if (remainingExerciseMin < 0) {
    throw new Error('physicalActivity.remainingExerciseMin must not be negative');
  }
  if (intensity < 0 || intensity > 1) {
    throw new Error('physicalActivity.intensity must be between 0 and 1');
  }
  return { remainingExerciseMin, intensity };
}

function readThermoregulation(io: IO, baselineCoreC: number): { coreTemperatureC: number; setpointC: number } {
  const thermoregulation = io.read('thermoregulation');
  if (thermoregulation === undefined) return { coreTemperatureC: baselineCoreC, setpointC: baselineCoreC };
  const coreTemperatureC = thermoregulation?.coreTemperatureC;
  if (typeof coreTemperatureC !== 'number' || !Number.isFinite(coreTemperatureC)) {
    throw new Error('skin: thermoregulation.coreTemperatureC must be a finite number');
  }
  const setpointC = typeof thermoregulation.setpointC === 'number'
    && Number.isFinite(thermoregulation.setpointC)
    ? thermoregulation.setpointC
    : baselineCoreC;
  return { coreTemperatureC, setpointC };
}

export function heartbeat(io: IO): void {
  const activity = readActivity(io);
  const { baselineCoreC, coreBandRelative } = io.getThermalProfile?.() ?? getThermalProfile();
  const staticReferenceC = coreBandRelative ? baselineCoreC : thermoregulationSetpointC;
  const { coreTemperatureC, setpointC } = readThermoregulation(io, staticReferenceC);
  const requestMl = sweatRequestMl({
    remainingExerciseMin: activity?.remainingExerciseMin ?? 0,
    intensity: activity?.intensity ?? 0,
    dtMin: io.dt / 60,
    ambientTemperatureC: io.read('climate')?.airTemperatureC ?? defaultClimate.airTemperatureC,
    baselineCoreC: staticReferenceC,
    coreBandRelative,
    coreTemperatureC,
    setpointC,
    feverSetpointOffsetC: appliedFeverOffsetC(io),
    lutealSetpointOffsetC: appliedLutealOffsetC(io),
  });

  io.write({ sweatRequestMl: requestMl, sweatVolumeMl: 0 });
}
