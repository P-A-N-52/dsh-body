// design：覆盖态的换热倍率由 fantasyThermal 消费；不是现实鳞片材料参数。
import { absolute, design } from './design.mjs';

export const id = 'dragonScales';
export const actionTypes = ['set_scale_cover'];
const closedMultiplier = design('closedScaleExchangeMultiplier');
export const initialState = { exchangeMultiplier: closedMultiplier };
export const fields = { exchangeMultiplier: absolute('1') };

export function heartbeat(io) {
  const action = io.actions.findLast((entry) => entry.type === 'set_scale_cover' && typeof entry.closed === 'boolean');
  if (action) io.write({ exchangeMultiplier: action.closed ? closedMultiplier : 1 });
}
