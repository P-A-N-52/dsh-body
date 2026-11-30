// design：单节点温度代理。刻意不声明人体 thermoregulation 键，避免把低基线喂给人类阈值。
import { absolute, clampMm, design } from './design.mjs';

export const id = 'fantasyThermal';
export const actionTypes = ['set_ambient'];
const baselineC = design('baselineC');
const ambientGain = design('ambientCouplingPerMin');
const returnGain = design('returnCouplingPerMin');
const deadbandC = design('temperatureDeadbandC');
const mmPerC = design('thermalFeelingMmPerC');
export const initialState = { baselineC, ambientC: baselineC, coreTemperatureC: baselineC, sensations: {} };
export const fields = {
  baselineC: absolute('°C'), ambientC: absolute('°C'), coreTemperatureC: absolute('°C'), sensations: absolute('1'),
};

export function heartbeat(io) {
  const prev = io.read(id);
  const action = io.actions.findLast((entry) => entry.type === 'set_ambient'
    && Number.isFinite(entry.temperatureC) && entry.temperatureC >= -20 && entry.temperatureC <= 60);
  const ambientC = action?.temperatureC ?? prev.ambientC;
  const startC = prev.coreTemperatureC;
  const scaleMultiplier = io.read('dragonScales')?.exchangeMultiplier ?? 1;
  const environment = ambientGain * scaleMultiplier * (ambientC - startC);
  const regulation = returnGain * (baselineC - startC);
  const coreTemperatureC = startC + (environment + regulation) * io.dt / 60;
  const deltaC = coreTemperatureC - baselineC;
  io.write({ baselineC, ambientC, coreTemperatureC, sensations: {
    cold: {
      intensityMm: clampMm((-deltaC - deadbandC) * mmPerC),
      discomfort: true,
      contextText: '身躯凉得发紧，想靠近暖处。',
      wakeText: '身躯明显发冷，动作有些僵。',
    },
    heat: {
      intensityMm: clampMm((deltaC - deadbandC) * mmPerC),
      discomfort: true,
      contextText: '身躯有些发热，想挪到凉处。',
      wakeText: '身躯热得发闷，想远离热源。',
    },
  } });
}
