import { isPlainObject as isRecord } from '../json-safe.js';
import { readIntakePayload } from '../lib/intake.ts';
import { heartbeatSeconds } from './config.js';

// 提醒策略（policy）：复用主观口渴读数。下列阈值和时间只控制何时给 Agent
// 一次决策机会，不改变人体仿真参数，不代表人体测量。
const demands = [{
  id: 'thirst',
  actionType: 'drink',
  onset: 65,
  reset: 40,
  consecutiveRounds: 3,
  cooldownSeconds: 15 * 60,
  read(parts) {
    const value = parts.interoception?.thirst;
    // 某些自定义身体没有真实渴感或摄入部位。不要拿体感格式化的默认值冒充信号。
    return Number.isFinite(parts.hypothalamusThirst?.thirst)
      && Number.isFinite(value) && isRecord(parts.stomach) ? value : null;
  },
  matches(action) {
    return typeof readIntakePayload(action) !== 'string';
  },
}];

export function clearDemandDecisions(checkpoint) {
  if (checkpoint.demandDecisions === undefined) return checkpoint;
  const { demandDecisions: _discarded, ...next } = checkpoint;
  return next;
}

export function scopeDemandDecisions(checkpoint, enabled) {
  if (!enabled || !checkpoint.active || !checkpoint.boundSessionId
    || checkpoint.demandDecisions?.sessionId !== checkpoint.boundSessionId) {
    return clearDemandDecisions(checkpoint);
  }
  return checkpoint;
}

function hasMatchingAction(checkpoint, ids, demand) {
  return ids.some((id) => {
    const action = checkpoint.actions[id]?.action;
    return action?.sessionId === checkpoint.boundSessionId
      && action.type === demand.actionType
      && demand.matches(action);
  });
}

// 随生命体征同一轮提交：失败轮不会累计，离线补算和睡眠不累积清醒时的持续需求。
export function stepDemandDecisions(checkpoint, batch, enabled) {
  const scoped = scopeDemandDecisions(checkpoint, enabled);
  if (!enabled || !scoped.active || !scoped.boundSessionId) return scoped;
  const { parts, simulatedSeconds } = scoped.snapshot;
  const canAccumulate = batch.suppressNotifications !== true && parts.sleep?.sleeping !== true;
  const episodes = {};
  for (const demand of demands) {
    const observed = demand.read(parts);
    if (observed === null) continue;
    const prev = scoped.demandDecisions?.episodes[demand.id];
    let cooldownUntil = prev?.cooldownUntil ?? 0;
    let handled = prev?.handled === true && observed > demand.reset;
    const addressed = hasMatchingAction(scoped, batch.actionIds, demand);
    if (addressed) {
      // “处理过”只影响提醒，不能凭 applied 宣称已摄入、已吸收或已解除口渴。
      handled = observed > demand.reset;
      cooldownUntil = simulatedSeconds + demand.cooldownSeconds;
    }
    const since = !handled && !addressed && canAccumulate && observed >= demand.onset
      ? prev?.since ?? simulatedSeconds : null;
    if (since !== null || handled || simulatedSeconds < cooldownUntil) {
      episodes[demand.id] = { since, handled, cooldownUntil };
    }
  }
  if (Object.keys(episodes).length === 0) return clearDemandDecisions(scoped);
  return { ...scoped, demandDecisions: { sessionId: scoped.boundSessionId, episodes } };
}

// 每个持续需求阶段最多给一次机会。App 在准备真实会话的下一次自然调用时，
// 先提交去重标记再加入提示词；不新建回合、不发送消息、不生成动作。
export function takeDemandDecision(checkpoint, canSubmitAction) {
  const { parts, simulatedSeconds } = checkpoint.snapshot;
  const saved = checkpoint.demandDecisions;
  if (!saved || saved.sessionId !== checkpoint.boundSessionId) return null;
  for (const demand of demands) {
    const entry = saved.episodes[demand.id];
    const observed = demand.read(parts);
    if (!entry || entry.since === null || entry.handled
      || observed === null || observed < demand.onset
      || simulatedSeconds < entry.cooldownUntil
      || simulatedSeconds - entry.since < heartbeatSeconds * (demand.consecutiveRounds - 1)
      || !canSubmitAction(demand.actionType)
      || hasMatchingAction(checkpoint, checkpoint.pendingActionIds, demand)) continue;
    return {
      checkpoint: {
        ...checkpoint,
        demandDecisions: {
          ...saved,
          episodes: {
            ...saved.episodes,
            [demand.id]: {
              since: null,
              handled: true,
              cooldownUntil: simulatedSeconds + demand.cooldownSeconds,
            },
          },
        },
      },
      opportunity: { demand: demand.id, readyAtSimulatedSeconds: simulatedSeconds },
    };
  }
  return null;
}
