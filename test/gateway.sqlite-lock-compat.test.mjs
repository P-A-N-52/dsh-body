import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireStateOwner, canonicalStatePath } from '../gateway/state-owner.js';

const CHILD_HELPER = fileURLToPath(new URL('../test-support/state-owner-child.mjs', import.meta.url));
const fixtureRoot = mkdtempSync(join(tmpdir(), 'dsh-sqlite-lock-compat-'));
after(() => rmSync(fixtureRoot, { recursive: true, force: true }));

const SQLITE_BUSY = 5;
const SQLITE_NOTADB = 26;
const RUNTIME_LABEL = `Node ${process.version} (SQLite ${process.versions.sqlite})`;

function makeStatePath(label) {
  const dir = mkdtempSync(join(fixtureRoot, `${label}-`));
  return join(dir, 'state', 'body-state.json');
}

function spawnChild(t, args) {
  const child = spawn(process.execPath, [CHILD_HELPER, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const lines = [];
  const waiters = [];
  let buffer = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const text = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!text) continue;
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        continue;
      }
      lines.push(parsed);
      for (const waiter of [...waiters]) waiter(parsed);
    }
  });
  function waitFor(...statuses) {
    const matches = (line) => statuses.includes(line.status);
    const existing = lines.find(matches);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(
          `timed out waiting for child status "${statuses.join('/')}"; saw ${JSON.stringify(lines)}; stderr: ${stderr}`,
        ));
      }, 10_000);
      waiters.push((line) => {
        if (!matches(line)) return;
        clearTimeout(timer);
        resolve(line);
      });
    });
  }
  function waitExit(timeoutMs = 10_000) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for child exit; stderr: ${stderr}`)), timeoutMs);
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
  }
  return { child, lines, waitFor, waitExit, getStderr: () => stderr };
}

test(`${RUNTIME_LABEL}: cross-process lock contention reports SQLITE_BUSY fields and maps only BUSY to DSH_STATE_IN_USE`, async (t) => {
  const statePath = makeStatePath('busy');
  const holder = spawnChild(t, ['owner-hold', statePath]);
  const ready = await holder.waitFor('ready', 'fail');
  assert.equal(ready.status, 'ready', `owner holder failed: ${JSON.stringify(ready)}; stderr: ${holder.getStderr()}`);
  assert.equal(ready.lockPath, `${canonicalStatePath(statePath)}.owner-lock`);

  const probeDatabase = new DatabaseSync(ready.lockPath);
  let rawBusy = null;
  try {
    probeDatabase.exec('BEGIN EXCLUSIVE');
    probeDatabase.exec('CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1))');
  } catch (error) {
    rawBusy = error;
  } finally {
    try {
      probeDatabase.close();
    } catch {}
  }
  assert.ok(rawBusy, 'a second connection must fail to acquire the exclusive transaction');
  assert.equal(typeof rawBusy.code, 'string');
  assert.equal(rawBusy.code, 'ERR_SQLITE_ERROR');
  assert.equal(typeof rawBusy.errcode, 'number');
  assert.equal(rawBusy.errcode & 0xff, SQLITE_BUSY);
  assert.equal(typeof rawBusy.errstr, 'string');
  assert.equal(rawBusy.errstr, 'database is locked');
  assert.equal(rawBusy.message, rawBusy.errstr);
  t.diagnostic(`raw BUSY error: ${JSON.stringify({
    code: rawBusy.code,
    errcode: rawBusy.errcode,
    errstr: rawBusy.errstr,
    message: rawBusy.message,
  })}`);

  let busy = null;
  try {
    acquireStateOwner(statePath);
  } catch (error) {
    busy = error;
  }
  assert.ok(busy, 'acquireStateOwner must reject while another process holds the lock');
  assert.equal(busy.code, 'DSH_STATE_IN_USE');
  assert.match(busy.message, /already owned by another running instance/);
  assert.equal(busy.cause?.code, 'ERR_SQLITE_ERROR');
  assert.equal(typeof busy.cause?.errcode, 'number');
  assert.equal(busy.cause.errcode & 0xff, SQLITE_BUSY);
  assert.equal(busy.cause.errstr, 'database is locked');
  assert.equal(busy.cause.message, busy.cause.errstr);
  t.diagnostic(`state-owner BUSY mapping: ${JSON.stringify({
    code: busy.code,
    causeCode: busy.cause.code,
    causeErrcode: busy.cause.errcode,
    causeErrstr: busy.cause.errstr,
  })}`);

  holder.child.stdin.end();
  const released = await holder.waitFor('released', 'fail');
  assert.equal(released.status, 'released');
  assert.equal((await holder.waitExit()).code, 0);
  const acquired = acquireStateOwner(statePath);
  assert.equal(acquired.canonicalPath, canonicalStatePath(statePath));
  acquired.release();
});

test(`${RUNTIME_LABEL}: lock releases after graceful exit and SIGKILL allow later owners`, async (t) => {
  const statePath = makeStatePath('release');

  const graceful = spawnChild(t, ['owner-hold', statePath]);
  const ready = await graceful.waitFor('ready', 'fail');
  assert.equal(ready.status, 'ready', `owner holder failed: ${JSON.stringify(ready)}; stderr: ${graceful.getStderr()}`);
  assert.throws(() => acquireStateOwner(statePath), { code: 'DSH_STATE_IN_USE' });

  graceful.child.stdin.end();
  assert.equal((await graceful.waitFor('released', 'fail')).status, 'released');
  assert.equal((await graceful.waitExit()).code, 0);

  const afterGraceful = acquireStateOwner(statePath);
  afterGraceful.release();
  const probeAfterGraceful = spawnChild(t, ['owner-try', statePath]);
  assert.equal((await probeAfterGraceful.waitFor('acquired', 'fail')).status, 'acquired');
  assert.equal((await probeAfterGraceful.waitExit()).code, 0);

  const killed = spawnChild(t, ['owner-hold', statePath]);
  assert.equal((await killed.waitFor('ready', 'fail')).status, 'ready');
  killed.child.kill('SIGKILL');
  const killedExit = await killed.waitExit();
  assert.equal(killedExit.signal, 'SIGKILL');

  const afterKill = acquireStateOwner(statePath);
  afterKill.release();
});

test(`${RUNTIME_LABEL}: non-BUSY SQLite errors propagate raw instead of DSH_STATE_IN_USE`, (t) => {
  const statePath = makeStatePath('non-busy');
  const lockPath = `${canonicalStatePath(statePath)}.owner-lock`;
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, 'not a sqlite database\n'.repeat(16));

  let error = null;
  try {
    acquireStateOwner(statePath);
  } catch (thrown) {
    error = thrown;
  }
  assert.ok(error, 'a corrupt sidecar must fail closed instead of acquiring');
  assert.equal(typeof error.code, 'string');
  assert.equal(error.code, 'ERR_SQLITE_ERROR');
  assert.notEqual(error.code, 'DSH_STATE_IN_USE');
  assert.equal(typeof error.errcode, 'number');
  assert.equal(error.errcode & 0xff, SQLITE_NOTADB);
  assert.notEqual(error.errcode & 0xff, SQLITE_BUSY);
  assert.equal(error.errstr, 'file is not a database');
  assert.equal(error.message, error.errstr);
  assert.equal(error.cause, undefined);
  t.diagnostic(`non-BUSY error: ${JSON.stringify({
    code: error.code,
    errcode: error.errcode,
    errstr: error.errstr,
    message: error.message,
  })}`);
});
