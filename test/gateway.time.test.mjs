import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkpoint, launch, makeTempDir, until } from '../test-support/harness.mjs';
import { blockingSource, counterSource } from '../test-support/models.mjs';

test('startup catch-up respects its limit and skips the oldest rounds', async (t) => {
  const interval = 25;
  const seed = checkpoint({
    wallTimeMs: Date.now() - 10 * interval - 10,
    simulatedSeconds: 0,
  });
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    catchUpMinutes: 3,
    heartbeatIntervalMs: interval,
  });

  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 180);
  assert.equal(state.startup.caughtUpSeconds, 180);
  assert.equal(state.snapshot.parts.counter.rounds.length, 3);
  assert.ok(state.wallTimeMs >= seed.wallTimeMs + 10 * interval);
  assert.ok(state.wallTimeMs <= Date.now());
});

test('a wall-clock rollback does not move simulated time backwards', async (t) => {
  const seed = checkpoint({
    wallTimeMs: Date.now() + 60_000,
    simulatedSeconds: 100,
  });
  const app = await launch(t, {
    modules: { 'counter.mjs': counterSource() },
    seed,
    catchUpMinutes: 10,
    heartbeatIntervalMs: 60_000,
  });

  let state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 100);
  assert.equal(state.startup.caughtUpSeconds, 0);
  assert.ok(state.wallTimeMs <= Date.now() + 50);

  const response = await app.post('/actions', { id: 'a1', type: 'eat' });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).effectiveAt, 160);

  await app.tick();
  state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 160);
  assert.deepEqual(state.snapshot.parts.counter.applied, ['a1']);
});

test('an action accepted during a live catch-up waits beyond the replay horizon', async (t) => {
  const interval = 25;
  let currentNow = 0;
  const dir = makeTempDir();
  const startedPath = join(dir, 'started');
  const releasePath = join(dir, 'release');
  const seed = checkpoint({
    wallTimeMs: currentNow,
    simulatedSeconds: 0,
  });
  const app = await launch(t, {
    dir,
    modules: { 'blocking.mjs': blockingSource({ startedPath, releasePath }) },
    seed,
    catchUpMinutes: 0,
    scriptTimeoutMs: 6000,
    heartbeatIntervalMs: interval,
    gatewayOptions: { now: () => currentNow },
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.equal(app.state().snapshot.simulatedSeconds, 0);
  currentNow += 10 * interval;
  const firstRound = app.tick();
  try {
    await until(() => existsSync(startedPath));
    const response = await app.post('/actions', { id: 'during', type: 'eat' });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).effectiveAt, 660);
  } finally {
    writeFileSync(releasePath, '');
    await firstRound;
  }
  assert.equal(app.state().snapshot.simulatedSeconds, 60);

  const response = await app.post('/actions', { id: 'between', type: 'eat' });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).effectiveAt, 660);

  for (let index = 0; index < 10; index++) await app.tick();
  const state = app.state();
  assert.equal(state.snapshot.simulatedSeconds, 660);
  const rounds = state.snapshot.parts.blocking.rounds;
  assert.ok(rounds.slice(0, -1).every(({ ids }) => ids.length === 0));
  assert.deepEqual(rounds.at(-1), { t: 660, ids: ['during', 'between'] });
});
