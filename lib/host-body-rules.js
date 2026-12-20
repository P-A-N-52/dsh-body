/*
 * 宿主公共身体规则：DSH（index.js）与 OpenClaw（openclaw/plugin.js）共享的部分。
 * 只收两端逐字一致的行为——体感提示通知文案、睡眠豁免的公共子集、唤醒守卫、
 * 启动就绪等待。宿主特有豁免（如 DSH 对 set_environment 的 describe/inspect/
 * kick_off_duvet 放行）留在各自入口，经 isSleepExemptBodyAction 组合，不进本模块。
 */
import { randomUUID } from 'node:crypto';
import { isWardrobeQuery } from './tools/feelings-summary.js';

export const NSFW_SEXUAL_CONTEXT_NOTICE = '[亲密能力] 当前身体已开启亲密互动能力（body_act 支持 sex、orgasm，并可用 description 描述行为）。';
export const NSFW_LACTATION_CONTEXT_NOTICE = '[泌乳能力] 当前身体已开启泌乳护理能力（body_act 支持 express_milk、breastfeed，并可用 description 描述行为）。';

export const SLEEP_CONTEXT_NOTICE = [
  '[睡眠状态行为规则]',
  '你当前正处于睡眠状态，请保持安静，不要主动在对话或群聊中搭话，也不要发起吃喝、运动等日常身体活动。',
  '若在睡眠状态下强行回复文本消息或调用非豁免操作工具，身体将会被自动唤醒并脱离睡眠状态。',
].join(' ');

export const SLEEP_EXEMPT_TOOL_NAMES = new Set(['body_state', 'body_bind']);

/**
 * 两端一致的睡眠豁免公共子集：sleep/wake_up 自身与只读衣物查询。
 * set_environment 的 describe/inspect/kick_off_duvet 是 DSH 特有豁免，不在此处。
 */
export function isSleepExemptBodyAction(actionType, op) {
  if (actionType === 'sleep' || actionType === 'wake_up') return true;
  if (isWardrobeQuery(actionType, op)) return true;
  return false;
}

/**
 * 列出绑定会话的体感上下文各组成部分：基础感受在前，其后依次是亲密、泌乳能力通知
 * 与睡眠行为规则。任一组成部分为空则跳过。部分之间的分隔是宿主行为（DSH 单换行，
 * OpenClaw 默认模式空行、systemContext 模式单换行），由调用方自行 join。
 */
export function listBodyFeelingsParts({
  feelingsText = '',
  nsfwSexual = false,
  nsfwLactation = false,
  sleeping = false,
} = {}) {
  const parts = [];
  if (feelingsText) parts.push(feelingsText);
  if (nsfwSexual) parts.push(NSFW_SEXUAL_CONTEXT_NOTICE);
  if (nsfwLactation) parts.push(NSFW_LACTATION_CONTEXT_NOTICE);
  if (sleeping) parts.push(SLEEP_CONTEXT_NOTICE);
  return parts;
}

/** DSH 宿主的组装：各部分以单换行相连；全部为空返回空串。 */
export function composeBodyFeelingsParts(input) {
  return listBodyFeelingsParts(input).join('\n');
}

/**
 * 睡眠会话唤醒守卫。宿主提供 findBoundGateway(sessionId) 解析绑定网关；
 * isDisposed 可选，宿主停盘后不再唤醒。每个网关独立持有 dedupe 状态：
 * 并发触发合一、已入队不重复、同一仿真秒同会话只唤醒一次。
 */
export function createWakeGuards({ findBoundGateway, isDisposed = () => false }) {
  const wakeStateByGateway = new WeakMap();

  function getWakeState(scoped) {
    let state = wakeStateByGateway.get(scoped);
    if (!state) {
      state = { inFlight: false, lastActionId: null, lastSessionId: null, lastSimSec: null };
      wakeStateByGateway.set(scoped, state);
    }
    return state;
  }

  // 睡眠判定收敛到会话视图：fatal 停机、暂停与休眠下视图必报 sleeping=false，
  // 宿主不再各自拼接 health+休眠+绑定三件套。
  function isBoundSleepingSession(sessionId) {
    const scoped = findBoundGateway(sessionId);
    if (!scoped || typeof scoped.getSessionView !== 'function') return false;
    return scoped.getSessionView(sessionId).sleeping === true;
  }

  async function wakeBoundSession(sessionId, reason) {
    if (isDisposed() || !isBoundSleepingSession(sessionId)) return;
    const scoped = findBoundGateway(sessionId);
    if (!scoped || typeof scoped.submitAction !== 'function') return;
    const state = getWakeState(scoped);
    if (state.inFlight) return;
    if (state.lastActionId && typeof scoped.getAction === 'function') {
      const existing = scoped.getAction(state.lastActionId);
      if (existing?.status === 'queued') return;
    } else {
      const currentSimSec = scoped.getState?.()?.simulatedSeconds ?? null;
      if (state.lastSessionId === sessionId && currentSimSec !== null && currentSimSec === state.lastSimSec) {
        return;
      }
    }
    state.inFlight = true;
    try {
      const actionId = randomUUID();
      const simSec = scoped.getState?.()?.simulatedSeconds ?? null;
      const receipt = await scoped.submitAction({
        id: actionId,
        type: 'wake_up',
        sessionId,
        reason,
      });
      if (receipt?.statusCode === 202 || receipt?.body?.status === 'queued') {
        state.lastActionId = actionId;
        state.lastSessionId = sessionId;
        state.lastSimSec = simSec;
      }
    } finally {
      state.inFlight = false;
    }
  }

  return { isBoundSleepingSession, wakeBoundSession };
}

/** 等待单个身体就绪：超时或提前停止按失败返回，失败时尽力关停其网关。两端宿主共用。 */
export async function awaitBodyReady(entry, timeoutMs) {
  let timer;
  try {
    const info = await Promise.race([
      Promise.resolve(entry.gateway.ready),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Body "${entry.id}" boot timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (!info) {
      throw new Error(`Body "${entry.id}" stopped before becoming ready`);
    }
    return { ok: true, entry, info };
  } catch (error) {
    try {
      await entry.gateway.stop?.();
    } catch {
      // 忽略启动失败身体自身的退出清理异常
    }
    return { ok: false, entry, error };
  } finally {
    clearTimeout(timer);
  }
}
