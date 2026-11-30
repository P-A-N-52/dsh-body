// design：翼动堆积局部负担、收翼较快回落的游戏代理，不模拟升力。
import { absolute, clampMm, design, validIntensity } from './design.mjs';

export const id = 'dragonWings';
export const actionTypes = ['flap_wings', 'fold_wings'];
export const initialState = { folded: true, fatigueMm: 0, sensations: {} };
export const fields = { folded: absolute('1'), fatigueMm: absolute('mm'), sensations: absolute('1') };
const wingLoadMm = design('wingLoadMm');
const openRecovery = design('wingOpenRecoveryMmPerMin');
const foldedRecovery = design('wingFoldedRecoveryMmPerMin');

export function heartbeat(io) {
  let { folded, fatigueMm } = io.read(id);
  let flapped = false;
  for (const action of io.actions) {
    if (action.type === 'flap_wings' && validIntensity(action.intensity)) {
      folded = false;
      flapped = true;
      fatigueMm = clampMm(fatigueMm + wingLoadMm * action.intensity);
    } else if (action.type === 'fold_wings') {
      folded = true;
    }
  }
  if (!flapped) fatigueMm = clampMm(fatigueMm - (folded ? foldedRecovery : openRecovery) * io.dt / 60);
  io.write({ folded, fatigueMm, sensations: { strain: {
    intensityMm: fatigueMm,
    discomfort: true,
    contextText: '双翼根部有些酸胀，想把翅膀收一收。',
    wakeText: '双翼根部酸痛发紧，翅膀沉得难以再挥动。',
  } } });
}
