// design：支尾换稳定度，转向和晃动的变化不是实测角度或姿态力学。
import { absolute, design, validIntensity } from './design.mjs';

export const id = 'dragonTail';
export const actionTypes = ['turn_body'];
export const initialState = { turnIndex: 0, sensations: {} };
export const fields = { turnIndex: absolute('1'), sensations: absolute('1') };
const turnMultiplier = design('bracedTurnMultiplier');
const swayMultiplier = design('bracedSwayMultiplier');

export function heartbeat(io) {
  const turn = io.actions.findLast((action) => action.type === 'turn_body'
    && validIntensity(action.intensity)
    && (action.direction === 'left' || action.direction === 'right')
    && (action.braceTail === undefined || typeof action.braceTail === 'boolean'));
  const effort = turn?.intensity ?? 0;
  const turnIndex = effort === 0 ? 0 : effort * (turn.direction === 'left' ? -1 : 1)
    * (turn.braceTail ? turnMultiplier : 1);
  io.write({ turnIndex, sensations: { sway: {
    intensityMm: 100 * effort * (turn?.braceTail ? swayMultiplier : 1),
    contextText: '转身时身形晃得明显，想用尾巴撑稳。',
  } } });
}
