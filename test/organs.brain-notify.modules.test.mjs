import test from 'node:test';
import assert from 'node:assert/strict';

import * as notifyModule from '../organs/human-organs/brain/notify.ts';
import {
  FALLBACK_SENSATION_TEXTS,
  formatNotificationText,
  formatWakeSummaryText,
  hasDigits,
  qualitativeTextOf,
} from '../organs/human-organs/brain/notify-text.ts';
import {
  MAX_SLEEP_BACKLOG_ENTRIES,
  baseIntervalMin,
  hungerMarked,
  hungerStrong,
  levelOf,
  maxBackoffStep,
  maxIntervalMin,
  pruneSleepBacklog,
  reconcileWatermark,
  requiredIntervalSec,
} from '../organs/human-organs/brain/notify-policy.ts';

test('brain/notify facade preserves exact 5 module exports', () => {
  assert.deepEqual(
    Object.keys(notifyModule).sort(),
    ['actionTypes', 'fields', 'heartbeat', 'id', 'initialState'],
  );
  assert.equal(notifyModule.id, 'brainNotify');
  assert.deepEqual(notifyModule.actionTypes, []);
});

test('notify-text enforces digit-free formatting for single, multi, startle, and wake summary', () => {
  assert.equal(qualitativeTextOf('体温升高到 39 度', 3), FALLBACK_SENSATION_TEXTS[3]);

  const single = formatNotificationText([{ clause: '胃里有些发空，泛起明显的饿意' }], 'context');
  assert.equal(single, '身体感受：胃里有些发空，泛起明显的饿意。');
  assert.equal(hasDigits(single), false);

  const multi = formatNotificationText(
    [
      { clause: '胃里有些发空，泛起明显的饿意' },
      { clause: '喉咙微微发干，有些口渴' },
    ],
    'context',
  );
  assert.equal(multi, '身体感受：胃里有些发空，泛起明显的饿意；喉咙微微发干，有些口渴。');
  assert.equal(hasDigits(multi), false);

  const startleFallback = formatNotificationText([{ clause: '心跳 180 次' }], 'wake', { startleWake: true });
  assert.equal(startleFallback, '身体感受：睡梦中被猛地惊醒，心跳骤然加快。');
  assert.equal(hasDigits(startleFallback), false);

  const wakeSummary = formatWakeSummaryText(
    'natural',
    ['胃里有些发空，泛起明显的饿意'],
    ['一阵口渴发干'],
    40,
  );
  assert.ok(wakeSummary.includes('自然睡醒'));
  assert.ok(wakeSummary.includes('发懵犯迷糊'));
  assert.ok(wakeSummary.includes('睡着时隐约有过一阵口渴发干'));
  assert.equal(hasDigits(wakeSummary), false);
});

test('notify-policy handles thresholds, backoff cooldown, watermark reconciliation, and backlog pruning', () => {
  assert.equal(levelOf(0, hungerMarked, hungerStrong), 0);
  assert.equal(levelOf(hungerMarked, hungerMarked, hungerStrong), 2);
  assert.equal(levelOf(hungerStrong, hungerMarked, hungerStrong), 3);

  assert.equal(requiredIntervalSec(0, baseIntervalMin, maxIntervalMin), baseIntervalMin * 60);
  assert.equal(
    requiredIntervalSec(maxBackoffStep(baseIntervalMin, maxIntervalMin) + 2, baseIntervalMin, maxIntervalMin),
    maxIntervalMin * 60,
  );

  assert.deepEqual(reconcileWatermark(3, 0), { next: 0, normalRelieved: true, urgentRelieved: true });
  assert.deepEqual(reconcileWatermark(3, 2), { next: 2, normalRelieved: false, urgentRelieved: true });
  assert.deepEqual(reconcileWatermark(2, 2), { next: 2, normalRelieved: false, urgentRelieved: false });

  const backlog = {};
  for (let i = 0; i < MAX_SLEEP_BACKLOG_ENTRIES + 6; i += 1) {
    backlog[`item_${String(i).padStart(2, '0')}`] = {
      id: `item_${String(i).padStart(2, '0')}`,
      tier: 'normal',
      level: i % 2 === 0 ? 3 : 2,
      clause: '胃里有些发空',
      resolvedClause: '胃里一阵发空',
      stillActive: i < 10,
      order: i,
    };
  }
  const pruned = pruneSleepBacklog(backlog);
  assert.equal(Object.keys(pruned).length, MAX_SLEEP_BACKLOG_ENTRIES);
  assert.ok(pruned.item_00);
});

test('brain/notify heartbeat emits at most one notify and exactly one write per round', () => {
  const notifications = [];
  const writes = [];
  const io = {
    read(partId) {
      if (partId === 'brainNotify') return notifyModule.initialState;
      if (partId === 'interoception') {
        return {
          hunger: hungerStrong + 5,
          thirst: 75,
        };
      }
      if (partId === 'sleep') return { sleeping: false, sleepStage: 'awake' };
      return undefined;
    },
    actions: [],
    dt: 60,
    simulatedSeconds: 600,
    boundSessionId: 'session-mod-test',
    notify(payload) {
      notifications.push(payload);
    },
    write(next) {
      writes.push(next);
    },
  };

  notifyModule.heartbeat(io);
  assert.equal(notifications.length, 1);
  assert.equal(writes.length, 1);
  assert.equal(notifications[0].mode, 'wake');
  assert.equal(hasDigits(notifications[0].text), false);
});
