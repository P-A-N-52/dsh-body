import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBodySnapshot } from '../src/snapshot-read.js';

let root;
const files = {};

const v2shape = {
  schemaVersion: 2,
  active: true,
  wallTimeMs: 1700000000000,
  snapshot: { simulatedSeconds: 120, parts: { core: { temperatureC: 37 } } },
  pendingActionIds: [],
  actions: {},
  activeBatch: null,
  lastEffectiveAt: 0,
  notifications: [],
  startup: null,
};

const v3shape = {
  ...v2shape,
  schemaVersion: 3,
  bodyDefinition: {
    scripts: ['./modules/counter.mjs'],
    startupScripts: [],
    thermalDefaults: {},
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
    moduleIds: ['counter'],
    profile: { weightKg: 55 },
    parameterFiles: {},
  },
};

function writeFixture(name, object) {
  const path = join(root, `${name}.json`);
  const contents = object === null ? '{not json' : JSON.stringify(object);
  writeFileSync(path, contents);
  files[name] = { path, contents };
  return path;
}

before(() => {
  mkdirSync('/tmp/dsh-body', { recursive: true });
  root = mkdtempSync(join('/tmp/dsh-body/', 'snapshot-read-'));

  writeFixture('v3good', v3shape);
  writeFixture('v2good', v2shape);
  writeFixture('v1seed', {
    wallTimeMs: 1700000000000,
    snapshot: { simulatedSeconds: 30, parts: { core: { temperatureC: 37 } } },
    pendingActions: [{ id: 'a1', type: 'eat', volumeMl: 10 }],
    receipts: { a1: { id: 'a1', effectiveAt: 60 } },
    notifications: [],
  });
  writeFixture('notJson', null);
  writeFixture('v99', { ...v2shape, schemaVersion: 99 });
  writeFixture('tooBig', {
    ...v2shape,
    snapshot: { simulatedSeconds: 0, parts: { pad: { blob: 'x'.repeat(2 * 1024 * 1024 + 1024) } } },
  });
  writeFixture('badPart', { ...v2shape, snapshot: { simulatedSeconds: 0, parts: { core: 7 } } });
  writeFixture('dupAction', {
    wallTimeMs: 1700000000000,
    snapshot: { simulatedSeconds: 0, parts: {} },
    pendingActions: [{ id: 'a1', type: 'eat' }, { id: 'a1', type: 'drink' }],
    receipts: { a1: { id: 'a1', effectiveAt: 60 } },
    notifications: [],
  });
  files.missing = { path: join(root, 'missing.json'), contents: null };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function frame(dev, ino, mtimeMs, size) {
  return { dev, ino, mtimeMs, size };
}

// Every call reports different dev/ino/mtimeMs/size, as if the writer's
// rename window stayed open for the whole read.
function racingStat() {
  const stat = { calls: 0 };
  stat.fn = () => {
    stat.calls += 1;
    return frame(1, stat.calls, 1000 + stat.calls, 100 + stat.calls);
  };
  return stat;
}

function throwingStat(code) {
  const error = new Error(`${code}: synthetic failure`);
  error.code = code;
  return () => {
    throw error;
  };
}

test('a stable v3 checkpoint reads as verified with real file metadata and no writes', () => {
  const listingBefore = readdirSync(root).sort();
  const realStat = statSync(files.v3good.path);
  const snap = readBodySnapshot(files.v3good.path);

  assert.equal(snap.ok, true);
  assert.equal(snap.consistency, 'verified');
  assert.deepEqual(snap.checkpoint, v3shape);
  assert.equal(snap.mtimeMs, realStat.mtimeMs);
  assert.equal(snap.sizeBytes, realStat.size);
  assert.equal(snap.error, undefined);
  assert.deepEqual(readdirSync(root).sort(), listingBefore);
  assert.equal(readFileSync(files.v3good.path, 'utf8'), files.v3good.contents);
});

test('a v1 checkpoint migrates in memory only and the file is not rewritten', () => {
  const snap = readBodySnapshot(files.v1seed.path);

  assert.equal(snap.ok, true);
  assert.equal(snap.consistency, 'verified');
  assert.equal(snap.checkpoint.schemaVersion, 2);
  assert.equal(snap.checkpoint.snapshot.simulatedSeconds, 30);
  assert.deepEqual(snap.checkpoint.pendingActionIds, ['a1']);
  assert.equal(snap.checkpoint.actions.a1.status, 'queued');
  assert.equal(readFileSync(files.v1seed.path, 'utf8'), files.v1seed.contents);
});

test('a v2 checkpoint passes through as its own version', () => {
  const snap = readBodySnapshot(files.v2good.path);

  assert.equal(snap.ok, true);
  assert.equal(snap.checkpoint.schemaVersion, 2);
  assert.deepEqual(snap.checkpoint, v2shape);
});

test('every read failure carries one of the distinct error kinds and no checkpoint', () => {
  const cases = [
    ['missing', files.missing.path, undefined, 'missing'],
    ['nullLoad', files.v3good.path, { load: () => null }, 'missing'],
    ['notJson', files.notJson.path, undefined, 'corrupt'],
    ['v99', files.v99.path, undefined, 'version-too-new'],
    ['tooBig', files.tooBig.path, undefined, 'too-large'],
    ['badPart', files.badPart.path, undefined, 'corrupt'],
    ['dupAction', files.dupAction.path, undefined, 'corrupt'],
  ];
  for (const [label, path, injections, kind] of cases) {
    const snap = readBodySnapshot(path, injections);
    assert.equal(snap.ok, false, label);
    assert.equal(snap.consistency, 'failed', label);
    assert.equal(snap.checkpoint, undefined, label);
    assert.equal(snap.error?.kind, kind, label);
    assert.equal(typeof snap.error?.message, 'string', label);
    assert.ok(snap.error.message.length > 0, label);
  }
  for (const name of ['notJson', 'v99', 'tooBig', 'badPart', 'dupAction']) {
    assert.equal(readFileSync(files[name].path, 'utf8'), files[name].contents, `${name} file must be untouched`);
  }
});

test('EACCES and EPERM from stat are classified as permission errors', () => {
  for (const code of ['EACCES', 'EPERM']) {
    const snap = readBodySnapshot(files.v3good.path, { stat: throwingStat(code) });
    assert.equal(snap.ok, false, code);
    assert.equal(snap.error?.kind, 'permission', code);
    assert.equal(snap.checkpoint, undefined, code);
  }
});

test('ENOENT from stat is classified as missing even when the file exists on disk', () => {
  const snap = readBodySnapshot(files.v3good.path, { stat: throwingStat('ENOENT') });
  assert.equal(snap.error?.kind, 'missing');
});

test('replacement persisting across the single retry is unknown, annotated from the final round only', () => {
  const stat = racingStat();
  const snap = readBodySnapshot(files.v3good.path, { stat: stat.fn });

  assert.equal(snap.ok, true);
  assert.equal(snap.consistency, 'unknown');
  assert.equal(snap.checkpoint.schemaVersion, 3);
  assert.equal(stat.calls, 4, 'initial stat pair plus exactly one retry pair');
  assert.equal(snap.mtimeMs, 1004, 'metadata must come from the final round, never mixed with round one');
  assert.equal(snap.sizeBytes, 104);
});

test('a race confined to the first round retries once, verifies, and keeps only the reloaded content', () => {
  const base = frame(1, 1, 1000, 100);
  const frames = [base, frame(2, 2, 2000, 200), base, base];
  let statCalls = 0;
  const stat = () => {
    const entry = frames[Math.min(statCalls, frames.length - 1)];
    statCalls += 1;
    return entry;
  };
  let loadCalls = 0;
  const load = () => {
    loadCalls += 1;
    return { round: loadCalls };
  };

  const snap = readBodySnapshot(files.v3good.path, { stat, load });

  assert.equal(snap.consistency, 'verified');
  assert.deepEqual(snap.checkpoint, { round: 2 }, 'content must come wholly from the retried read');
  assert.equal(loadCalls, 2);
  assert.equal(statCalls, 4);
});

test('a change in any single one of dev, ino, mtimeMs or size counts as inconsistency', () => {
  for (const fieldIndex of [0, 1, 2, 3]) {
    const before4 = [1, 1, 1000, 100];
    const after4 = [...before4];
    after4[fieldIndex] += 1;
    const pre = frame(...before4);
    const post = frame(...after4);
    let statCalls = 0;
    const stat = () => {
      statCalls += 1;
      return statCalls % 2 === 1 ? pre : post;
    };
    const snap = readBodySnapshot(files.v3good.path, { stat });
    assert.equal(snap.consistency, 'unknown', `field index ${fieldIndex}`);
  }
});

test('a deterministic load failure is not retried', () => {
  let loadCalls = 0;
  let statCalls = 0;
  const load = () => {
    loadCalls += 1;
    throw new Error('Invalid body checkpoint JSON at /nowhere');
  };
  const stat = () => {
    statCalls += 1;
    return frame(1, 1, 1000, 100);
  };

  const snap = readBodySnapshot(files.v3good.path, { stat, load });

  assert.equal(snap.error?.kind, 'corrupt');
  assert.equal(loadCalls, 1);
  assert.equal(statCalls, 1);
});

test('dsh-7ih.16: v3 checkpoint with partVersions and buildInfo stays read-only and deep-equal', () => {
  const versioned = {
    ...v3shape,
    partVersions: { stomach: { stateVersion: 2, modelVersion: '2' } },
    buildInfo: { packageName: 'dsh-body', packageVersion: '0.2.0' },
  };
  const path = join(root, 'v3versioned.json');
  const raw = JSON.stringify(versioned, null, 2);
  writeFileSync(path, raw);

  const snap = readBodySnapshot(path);
  assert.equal(snap.ok, true);
  assert.equal(snap.consistency, 'verified');
  assert.deepEqual(snap.checkpoint, versioned);
  assert.equal(readFileSync(path, 'utf8'), raw, 'read-only snapshot must not rewrite versioned v3 file');
});
