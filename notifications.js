import { randomUUID } from 'node:crypto';

const maxTrackedReceiptMessages = 500;

export function buildBodyMessage(notification, makeId) {
  return {
    id: makeId(),
    role: 'user',
    content: [{ type: 'text', text: notification.text }],
    source: { kind: 'body-notify' },
  };
}

export function createNotificationPump({
  gateway,
  agentFor,
  makeId = randomUUID,
  now = Date.now,
  logger = console,
  deliveryWaitMs = 5000,
  retryBaseMs = 0,
  retryMaxMs = 60_000,
}) {
  const delivered = new Map();
  const inFlightMessages = new Map();
  const inFlightDeliveries = new Map();
  const insertedTimestamps = new Map();
  const ackedMessages = new Map();
  const retryState = new Map();
  let activeRun = null;

  function recordDeliveryFailure(id) {
    if (!(retryBaseMs > 0)) return;
    const prev = retryState.get(id);
    const failures = (prev?.failures ?? 0) + 1;
    const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** (failures - 1)));
    retryState.set(id, { failures, nextRetryAt: now() + delay });
  }

  function rememberAckedMessage(messageId, notificationId) {
    if (ackedMessages.has(messageId)) ackedMessages.delete(messageId);
    ackedMessages.set(messageId, notificationId);
    while (ackedMessages.size > maxTrackedReceiptMessages) {
      const oldest = ackedMessages.keys().next().value;
      ackedMessages.delete(oldest);
    }
  }

  function rememberInsertedTimestamp(messageId, timestamp) {
    if (insertedTimestamps.has(messageId)) insertedTimestamps.delete(messageId);
    insertedTimestamps.set(messageId, timestamp);
    while (insertedTimestamps.size > maxTrackedReceiptMessages) {
      const oldest = insertedTimestamps.keys().next().value;
      insertedTimestamps.delete(oldest);
    }
  }

  async function acknowledge(id) {
    const messageId = delivered.get(id) ?? null;
    const insertedAtWallTimeMs = messageId ? (insertedTimestamps.get(messageId) ?? null) : null;
    const meta = {
      ...(messageId ? { messageId } : {}),
      ...(insertedAtWallTimeMs !== null ? { insertedAtWallTimeMs } : {}),
    };
    try {
      if (Object.keys(meta).length > 0) await gateway.ackNotification(id, meta);
      else await gateway.ackNotification(id);
      delivered.delete(id);
      if (messageId) {
        inFlightMessages.delete(messageId);
        insertedTimestamps.delete(messageId);
        rememberAckedMessage(messageId, id);
      }
      return true;
    } catch (error) {
      logger.error?.(`Failed to acknowledge body notification ${id}`, error);
      return false;
    }
  }

  function handleInboxInserted(payload) {
    const message = payload && typeof payload === 'object' && 'message' in payload
      ? payload.message
      : payload;
    if (!message || typeof message !== 'object' || typeof message.id !== 'string' || !message.id) {
      return { matched: false };
    }
    const isBodyNotify = message.source?.kind === 'body-notify';
    const knownNotificationId = inFlightMessages.get(message.id) ?? ackedMessages.get(message.id) ?? null;
    if (!isBodyNotify && !knownNotificationId) {
      return { matched: false };
    }

    const insertedAtWallTimeMs = now();
    if (inFlightMessages.has(message.id)) {
      rememberInsertedTimestamp(message.id, insertedAtWallTimeMs);
      return {
        matched: true,
        pendingAck: true,
        messageId: message.id,
        notificationId: knownNotificationId,
        insertedAtWallTimeMs,
      };
    }

    if (typeof gateway.confirmNotificationInserted === 'function') {
      return gateway.confirmNotificationInserted({
        messageId: message.id,
        notificationId: knownNotificationId,
        insertedAtWallTimeMs,
      });
    }

    return {
      matched: Boolean(knownNotificationId),
      messageId: message.id,
      notificationId: knownNotificationId,
      insertedAtWallTimeMs,
    };
  }

  async function deliver(notification, agent) {
    const { id, sessionId } = notification;
    let message;
    try {
      message = buildBodyMessage(notification, makeId);
      inFlightMessages.set(message.id, id);
      if (notification.mode === 'wake') await agent.followup(message);
      else await agent.inject(message);
    } catch (error) {
      if (message?.id) {
        inFlightMessages.delete(message.id);
        insertedTimestamps.delete(message.id);
      }
      recordDeliveryFailure(id);
      logger.error?.(`Failed to deliver body notification ${id} to session ${sessionId}`, error);
      return 'failed';
    }

    retryState.delete(id);
    delivered.set(id, message.id);
    return (await acknowledge(id)) ? 'delivered' : 'failed';
  }

  async function waitForDelivery(task) {
    let timer;
    const waitingLimit = new Promise((resolve) => {
      timer = setTimeout(() => resolve('pending'), deliveryWaitMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([task, waitingLimit]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function runOnce() {
    let notifications;
    try {
      notifications = gateway.getNotifications();
    } catch (error) {
      logger.error?.('Failed to read body notifications', error);
      return [];
    }

    if (notifications.length === 0) {
      if (delivered.size > 0) delivered.clear();
      if (inFlightDeliveries.size > 0) inFlightDeliveries.clear();
      if (retryState.size > 0) retryState.clear();
      if (inFlightMessages.size > 0) {
        for (const messageId of inFlightMessages.keys()) {
          insertedTimestamps.delete(messageId);
        }
        inFlightMessages.clear();
      }
      return [];
    }

    const queuedIds = new Set(notifications.map(({ id }) => id));
    for (const id of delivered.keys()) {
      if (!queuedIds.has(id)) delivered.delete(id);
    }
    for (const id of inFlightDeliveries.keys()) {
      if (!queuedIds.has(id)) inFlightDeliveries.delete(id);
    }
    for (const id of retryState.keys()) {
      if (!queuedIds.has(id)) retryState.delete(id);
    }
    for (const [messageId, id] of inFlightMessages) {
      if (!queuedIds.has(id)) {
        inFlightMessages.delete(messageId);
        insertedTimestamps.delete(messageId);
      }
    }

    const hasBindingScope = typeof gateway.getBoundSessionId === 'function';
    const currentBoundSessionId = hasBindingScope ? gateway.getBoundSessionId() : undefined;
    const isDormant = typeof gateway.isDormant === 'function' ? Boolean(gateway.isDormant()) : false;

    const results = [];
    for (const notification of notifications) {
      const { id, sessionId } = notification;

      if (hasBindingScope && (isDormant || !currentBoundSessionId || sessionId !== currentBoundSessionId)) {
        results.push({ id, status: 'waiting' });
        continue;
      }

      if (inFlightDeliveries.has(id)) {
        results.push({ id, status: 'pending' });
        continue;
      }
      const backoff = retryState.get(id);
      if (backoff && now() < backoff.nextRetryAt) {
        results.push({ id, status: 'waiting' });
        continue;
      }
      if (delivered.has(id)) {
        results.push({ id, status: (await acknowledge(id)) ? 'delivered' : 'failed' });
        continue;
      }

      let agent;
      try {
        agent = agentFor(sessionId);
      } catch (error) {
        logger.error?.(`Failed to deliver body notification ${id} to session ${sessionId}`, error);
        results.push({ id, status: 'failed' });
        continue;
      }
      if (!agent) {
        results.push({ id, status: 'waiting' });
        continue;
      }
      const task = Promise.resolve().then(() => deliver(notification, agent)).finally(() => inFlightDeliveries.delete(id));
      inFlightDeliveries.set(id, task);
      results.push({ id, status: await waitForDelivery(task) });
    }
    return results;
  }

  function run() {
    if (activeRun) return activeRun;
    activeRun = runOnce().finally(() => {
      activeRun = null;
    });
    return activeRun;
  }

  return { run, handleInboxInserted };
}
