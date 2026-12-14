// 会话视图：把存档事实（active、dormant、fatal、绑定归属、睡眠快照）折叠成
// 宿主注入/唤醒决策直接消费的一份布尔视图。fatal 停机、暂停与休眠下 sleeping
// 必为 false——快照里的 sleeping 只代表停表那一刻的状态，停机后不再有效。
// 这里不暴露原始 boundSessionId：归属语义收敛为 bound/boundToOther/engaged。
// nsfw* 由调用方按「存档覆写 ?? 默认开关」折出有效值后传入。
export function computeSessionView({
  checkpoint,
  fatal = false,
  dormant = false,
  requireBinding = false,
  sleepMounted = true,
  nsfw = false,
  nsfwSexual = nsfw,
  nsfwLactation = nsfw,
}, sessionId) {
  const active = checkpoint?.active === true;
  const boundSessionId = typeof checkpoint?.boundSessionId === 'string' && checkpoint.boundSessionId
    ? checkpoint.boundSessionId
    : null;
  const hasSession = typeof sessionId === 'string' && sessionId.length > 0;
  const bound = hasSession && boundSessionId !== null && sessionId === boundSessionId;
  const boundToOther = hasSession && boundSessionId !== null && sessionId !== boundSessionId;
  // requireBinding 的身体未绑定必然休眠；不要求绑定的身体把任意会话视作参与方。
  const engaged = active && !fatal && !dormant && (boundSessionId !== null ? bound : (hasSession && !requireBinding));
  const snapshotSleeping = sleepMounted && checkpoint?.snapshot?.parts?.sleep?.sleeping === true;
  return {
    active,
    dormant: Boolean(dormant),
    fatal: Boolean(fatal),
    nsfw: Boolean(nsfw),
    nsfwSexual: Boolean(nsfwSexual),
    nsfwLactation: Boolean(nsfwLactation),
    bound,
    boundToOther,
    engaged,
    sleeping: engaged && snapshotSleeping,
    snapshotSleeping,
    simulatedSeconds: checkpoint?.snapshot?.simulatedSeconds ?? null,
    wallTimeMs: checkpoint?.wallTimeMs ?? null,
  };
}
