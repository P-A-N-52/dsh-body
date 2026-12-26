import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { writeJsonAtomically } from '../lib/atomic-write.js';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-atomic-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFsSpy(t, overrides = {}) {
  const calls = [];
  const fsOps = {};
  for (const name of ['closeSync', 'fsyncSync', 'mkdirSync', 'openSync', 'renameSync', 'rmSync', 'writeFileSync']) {
    fsOps[name] = (...args) => {
      const call = { name, args };
      calls.push(call);
      call.result = Object.hasOwn(overrides, name)
        ? overrides[name](...args)
        : nodeFs[name](...args);
      return call.result;
    };
  }
  return { fsOps, calls };
}

test('atomic JSON write fsyncs the temp file before rename and the parent directory on POSIX', (t) => {
  const dir = makeTempDir(t);
  const target = join(dir, 'body-state.json');
  const { fsOps, calls } = makeFsSpy(t);
  writeJsonAtomically(target, { ok: true }, { fsOps, randomId: () => 'fixed-id' });

  const tempPath = join(dir, `.body-state.json.tmp-${process.pid}-fixed-id`);
  assert.deepEqual(calls.map((call) => call.name), [
    'mkdirSync',
    'openSync',
    'writeFileSync',
    'fsyncSync',
    'closeSync',
    'renameSync',
    'openSync',
    'fsyncSync',
    'closeSync',
  ]);
  assert.equal(calls[1].args[0], tempPath);
  assert.equal(calls[1].args[1], 'wx');
  assert.equal(calls[2].args[0], calls[1].result);
  assert.equal(calls[2].args[2], 'utf8');
  assert.equal(calls[3].args[0], calls[1].result);
  assert.equal(calls[4].args[0], calls[1].result);
  assert.deepEqual(calls[5].args, [tempPath, target]);
  assert.deepEqual(calls[6].args, [dir, 'r']);
  assert.equal(calls[7].args[0], calls[6].result);
  assert.equal(calls[8].args[0], calls[6].result);
  assert.equal(readFileSync(target, 'utf8'), '{\n  "ok": true\n}\n');
  assert.deepEqual(readdirSync(dir), ['body-state.json']);
});

test('fixed-clock repeated writes to one target use distinct temp files and clean them up', (t) => {
  const dir = makeTempDir(t);
  const target = join(dir, 'body-state.json');
  t.mock.method(Date, 'now', () => 1_700_000_000_000);
  const tempPaths = [];
  const { fsOps } = makeFsSpy(t, {
    openSync(path, flags, ...rest) {
      if (flags === 'wx') tempPaths.push(path);
      return nodeFs.openSync(path, flags, ...rest);
    },
  });

  writeJsonAtomically(target, { revision: 1 }, { fsOps });
  writeJsonAtomically(target, { revision: 2 }, { fsOps });

  assert.equal(tempPaths.length, 2);
  assert.notEqual(tempPaths[0], tempPaths[1]);
  assert.equal(tempPaths[0].includes(`${process.pid}-`), true);
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { revision: 2 });
  assert.deepEqual(readdirSync(dir), [basename(target)]);
});

test('concurrent writers on one target with a fixed clock leave valid JSON and no temp files', async (t) => {
  const dir = makeTempDir(t);
  const target = join(dir, 'body-state.json');
  const gate = new SharedArrayBuffer(4);
  const gateView = new Int32Array(gate);
  const workers = [];
  const completed = [];
  for (let worker = 0; worker < 4; worker += 1) {
    const thread = new Worker(new URL('../test-support/atomic-write-worker.mjs', import.meta.url), {
      workerData: { target, worker, writes: 8, gate },
    });
    workers.push(thread);
    completed.push(new Promise((resolve, reject) => {
      let messaged = false;
      thread.on('message', () => {
        messaged = true;
      });
      thread.on('error', reject);
      thread.on('exit', (code) => {
        if (code === 0 && messaged) resolve();
        else reject(new Error(`worker exited with code ${code}`));
      });
    }));
  }
  t.after(async () => {
    await Promise.allSettled(workers.map((thread) => thread.terminate()));
  });
  Atomics.store(gateView, 0, 1);
  Atomics.notify(gateView, 0);
  await Promise.all(completed);

  const finalState = JSON.parse(readFileSync(target, 'utf8'));
  assert.equal(Number.isInteger(finalState.worker), true);
  assert.equal(Number.isInteger(finalState.index), true);
  assert.deepEqual(readdirSync(dir), [basename(target)]);
});

test('failed writes before rename keep the old file and clean the temp file', (t) => {
  const dir = makeTempDir(t);
  const target = join(dir, 'body-state.json');
  const oldContents = '{"old":true}\n';
  writeFileSync(target, oldContents);

  for (const failure of ['writeFileSync', 'fsyncSync', 'renameSync']) {
    let fsyncCalls = 0;
    const overrides = {
      [failure](...args) {
        if (failure === 'fsyncSync') {
          fsyncCalls += 1;
          if (fsyncCalls === 1) {
            const error = new Error(`injected ${failure}`);
            error.code = 'EIO';
            throw error;
          }
          return nodeFs.fsyncSync(...args);
        }
        const error = new Error(`injected ${failure}`);
        error.code = 'EIO';
        throw error;
      },
    };
    const { fsOps, calls } = makeFsSpy(t, overrides);
    assert.throws(
      () => writeJsonAtomically(target, { next: failure }, { fsOps, randomId: () => failure }),
      new RegExp(`injected ${failure}`),
    );
    assert.equal(readFileSync(target, 'utf8'), oldContents);
    assert.deepEqual(readdirSync(dir), [basename(target)]);
    const tempOpen = calls.find((call) => call.name === 'openSync' && call.args[1] === 'wx');
    assert.ok(tempOpen);
    assert.equal(existsSync(tempOpen.args[0]), false);
  }
});

test('Windows skips parent-directory fsync and unsupported POSIX directory fsync errors fall back', (t) => {
  const dir = makeTempDir(t);
  const winTarget = join(dir, 'win.json');
  const winSpy = makeFsSpy(t);
  writeJsonAtomically(winTarget, { platform: 'win32' }, {
    fsOps: winSpy.fsOps,
    platform: 'win32',
    randomId: () => 'win',
  });
  assert.equal(winSpy.calls.some((call) => call.name === 'openSync' && call.args[0] === dir), false);
  assert.equal(winSpy.calls.filter((call) => call.name === 'fsyncSync').length, 1);
  assert.deepEqual(JSON.parse(readFileSync(winTarget, 'utf8')), { platform: 'win32' });

  const fallbackTarget = join(dir, 'fallback.json');
  let fsyncCalls = 0;
  const fallbackSpy = makeFsSpy(t, {
    fsyncSync(fd) {
      fsyncCalls += 1;
      if (fsyncCalls === 2) {
        const error = new Error('directory fsync unsupported');
        error.code = 'EINVAL';
        throw error;
      }
      return nodeFs.fsyncSync(fd);
    },
  });
  writeJsonAtomically(fallbackTarget, { fallback: true }, {
    fsOps: fallbackSpy.fsOps,
    platform: 'linux',
    randomId: () => 'fallback',
  });
  assert.equal(fsyncCalls, 2);
  assert.deepEqual(JSON.parse(readFileSync(fallbackTarget, 'utf8')), { fallback: true });
});
