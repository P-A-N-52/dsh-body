// design：只借真鲸靠尾鳍游水的方向；不使用动物推进或疲劳量值。
import { absolute, clampMm, design, validIntensity } from './design.mjs';

export const id = 'whaleTail';
export const actionTypes = ['set_medium', 'tail_stroke'];
export const initialState = { medium: 'land', thrustIndex: 0, effortMm: 0, sensations: {} };
export const fields = {
  medium: absolute('1'), thrustIndex: absolute('1'), effortMm: absolute('mm'), sensations: absolute('1'),
};
const strokeEffortMm = design('flukeEffortMm');
const recoveryMmPerMin = design('flukeRecoveryMmPerMin');

export function heartbeat(io) {
  const prev = io.read(id);
  let medium = prev.medium;
  let thrustIndex = 0;
  let stroked = false;
  let effortMm = clampMm(prev.effortMm - recoveryMmPerMin * io.dt / 60);
  for (const action of io.actions) {
    if (action.type === 'set_medium' && (action.medium === 'land' || action.medium === 'water')) {
      medium = action.medium;
    } else if (action.type === 'tail_stroke' && validIntensity(action.intensity)) {
      stroked = true;
      thrustIndex = medium === 'water' ? action.intensity : 0;
      effortMm = clampMm(effortMm + strokeEffortMm * action.intensity);
    }
  }
  const contextText = !stroked
    ? '尾根还有些酸沉。'
    : thrustIndex > 0 ? '尾鳍推开水流，尾根有些酸沉。' : '尾鳍摆动得有些吃力，却借不上力。';
  io.write({ medium, thrustIndex, effortMm, sensations: { effort: { intensityMm: effortMm, contextText } } });
}
