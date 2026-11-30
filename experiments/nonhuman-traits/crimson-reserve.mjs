import { reserveHeartbeat } from './essence-reserve.mjs';
export { id, fields, initialState } from './essence-reserve.mjs';

export const actionTypes = ['offer_crimson_ration'];
export const heartbeat = reserveHeartbeat(actionTypes[0], '血精储备见底，符纹的脉动逐渐发虚。');
