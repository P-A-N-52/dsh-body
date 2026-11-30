// design：专属补给→有限储备→维持消耗；单位仅供幻想回路使用，无现实营养或伤害含义。
import { absolute, clampMm, design } from './design.mjs';

export const id = 'essenceReserve';
export const initialState = { reserveUnits: 0, usedUnits: 0, sensations: {} };
export const fields = {
  reserveUnits: absolute('essence-unit'), usedUnits: absolute('essence-unit'), sensations: absolute('1'),
};
const capacityUnits = design('reserveCapacityUnits');
const useUnitsPerMin = design('reserveUseUnitsPerMin');
const emptyFeelingMm = design('reserveEmptyFeelingMm');

export function reserveHeartbeat(inputType, contextText) {
  return (io) => {
    const prev = io.read(id);
    const usedUnits = Math.min(prev.reserveUnits, useUnitsPerMin * io.dt / 60);
    let reserveUnits = prev.reserveUnits - usedUnits;
    for (const action of io.actions) {
      if (action.type !== inputType || !Number.isSafeInteger(action.units) || action.units <= 0) continue;
      reserveUnits += Math.min(action.units, capacityUnits - reserveUnits);
    }
    io.write({ reserveUnits, usedUnits, sensations: { scarcity: {
      intensityMm: clampMm(emptyFeelingMm * (1 - reserveUnits / capacityUnits)), contextText,
    } } });
  };
}
