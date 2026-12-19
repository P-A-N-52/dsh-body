import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';

import { apply } from '../index.js';
import { createRegistry } from '../src/registry.js';

function tempDir(t, prefix = 'dsh-cli-plugin-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeCollector() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  stream.text = () => Buffer.concat(chunks).toString('utf8');
  return stream;
}

function makeHarness({ argv }) {
  const calls = [];
  const exitCalls = [];
  const stdin = new PassThrough();
  const stdout = makeCollector();
  stdout.isTTY = false;
  const stderr = makeCollector();
  const injections = {
    cmdlineArgs: { get: () => argv },
    appExit: (code) => calls.push(`appExit:${code}`),
  };
  const ctx = {
    get(name) {
      calls.push(`get:${name}`);
      return injections[name];
    },
    calls,
  };
  return {
    ctx,
    calls,
    exitCalls,
    stdout,
    stderr,
    config(configDir, extra = {}) {
      return {
        configDir,
        stdin,
        stdout,
        stderr,
        exitFn: (code) => exitCalls.push(code),
        ...extra,
      };
    },
  };
}

async function runCli(argv, configDir, extra = {}) {
  const harness = makeHarness({ argv });
  await apply(harness.ctx, harness.config(configDir, extra));
  const last = harness.calls.filter((entry) => entry.startsWith('appExit')).at(-1);
  assert.ok(last, 'apply 必须经 appExit 落地退出码');
  assert.equal(harness.exitCalls.length, 0, 'exitFn 兜底不得触发');
  return {
    code: Number(last.split(':')[1]),
    stdout: harness.stdout.text(),
    stderr: harness.stderr.text(),
  };
}

function buildInfo(packageVersion) {
  return { packageName: 'dsh-body', packageVersion, gitCommit: `sha-${packageVersion}` };
}

function statusValue() {
  return {
    hostPid: 999,
    running: {
      loaded: true,
      buildInfo: buildInfo('0.2.0'),
      generationId: 'gen-cli',
      writeFrozen: false,
      bodies: [{ bodyId: 'main', active: true, ready: true, simulatedSeconds: 120, pendingActions: 1 }],
      bootFailures: [],
    },
    installed: {
      form: 'managed-directory',
      buildInfo: buildInfo('0.2.0'),
      dlc: { present: false, valid: true, broken: false },
    },
    stagedBundles: [{ bundleId: 'bundle-2', ok: true, manifest: { packageName: 'dsh-body', packageVersion: '0.3.0' }, fileCount: 12 }],
    activeTransaction: null,
    lastReload: null,
  };
}

function makeFakeTransport({ status = statusValue(), preflight, update, importBaseline } = {}) {
  const requests = [];
  const values = {
    status,
    preflight: preflight ?? { ok: true, candidateBuildInfo: buildInfo('0.3.0'), blockers: [], bodies: [] },
    update: update ?? { ok: true, outcome: 'succeeded', opId: 'op-1', bundleId: 'bundle-2', toBuildInfo: buildInfo('0.3.0'), runningBuildInfo: buildInfo('0.3.0'), bodyComparisons: [] },
    importBaseline: importBaseline ?? { ok: true, outcome: 'succeeded', kind: 'import-baseline', opId: 'op-imp', installedForm: 'managed-directory' },
  };
  const transport = async (request) => {
    requests.push(request);
    if (request.url.includes('/connect?')) {
      return {
        status: 302,
        headers: { 'set-cookie': ['dsh-auth-owner=cli-exchanged-cookie; Path=/; HttpOnly'] },
        body: '',
      };
    }
    const endpoint = request.url.match(/\/dsh-body-updater\/([^/]+)$/u)?.[1];
    const envelope = JSON.parse(request.body);
    const value = typeof values[endpoint] === 'function' ? values[endpoint](envelope) : values[endpoint];
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        type: 'server-response',
        rpcId: envelope.rpcId,
        result: { ok: true, value },
      }),
    };
  };
  return { transport, requests };
}

function allFileTexts(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push({ path, text: readFileSync(path, 'utf8') });
    }
  };
  walk(dir);
  return out;
}

test('dsh body add --url stores webUrl and rejects credentials/query/hash without writing', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  const statePath = join(root, 'state.json');
  writeFileSync(statePath, '{}');

  const ok = await runCli(['add', 'web-a', '--state', statePath, '--url', 'http://127.0.0.1:8080/'], dir);
  assert.equal(ok.code, 0);
  assert.equal(ok.stderr, '');
  assert.deepEqual(createRegistry(dir).listInstances(), [{
    id: 'web-a',
    statePath,
    webUrl: 'http://127.0.0.1:8080',
  }]);
  const before = readFileSync(join(dir, 'instances.json'), 'utf8');
  assert.equal((statSync(join(dir, 'instances.json')).mode & 0o777).toString(8), '600');

  for (const badUrl of [
    'http://user:pass@127.0.0.1:8080',
    'http://127.0.0.1:8080/?token=secret-query',
    'http://127.0.0.1:8080/#frag',
  ]) {
    const bad = await runCli(['add', 'web-b', '--state', statePath, '--url', badUrl], dir);
    assert.equal(bad.code, 2, badUrl);
    assert.match(bad.stderr, /userinfo|query|hash/u);
    assert.equal(bad.stderr.includes('secret-query'), false);
    assert.equal(bad.stderr.includes('user:pass'), false);
  }
  const withToken = await runCli(['add', 'web-c', '--state', statePath, '--token', 'secret-token'], dir);
  assert.equal(withToken.code, 2);
  assert.equal(readFileSync(join(dir, 'instances.json'), 'utf8'), before, '被拒绝的登记不得改动注册表');
  assert.equal(before.includes('secret'), false);
});

test('registry validates stored webUrl and preserves unknown keys', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  reg.addInstance({ id: 'a', statePath: '/abs/x.json', webUrl: 'https://dsh.example:8443/prefix/' });
  assert.deepEqual(reg.listInstances()[0], {
    id: 'a',
    statePath: '/abs/x.json',
    webUrl: 'https://dsh.example:8443/prefix',
  });
  for (const bad of ['http://u:p@host:1', 'http://host:1/?token=x', 'http://host:1/#h', 'relative']) {
    assert.throws(
      () => reg.addInstance({ id: 'b', statePath: '/abs/y.json', webUrl: bad }),
      (error) => error && error.kind === 'invalid-entry',
      bad,
    );
  }
  // 存量手写登记里的非法 webUrl 在读路径同样拒绝（配置损坏），并保留未知键兼容。
  const dir2 = tempDir(t);
  writeFileSync(join(dir2, 'instances.json'), JSON.stringify({
    instances: [{ id: 'legacy', statePath: '/abs/old.json', note: 'keep-me', webUrl: 'http://host:1/?token=x' }],
  }));
  assert.throws(() => createRegistry(dir2).listInstances(), /query|hash/u);
  writeFileSync(join(dir2, 'instances.json'), JSON.stringify({
    instances: [{ id: 'legacy', statePath: '/abs/old.json', note: 'keep-me', webUrl: 'http://127.0.0.1:9000' }],
  }));
  assert.deepEqual(createRegistry(dir2).listInstances(), [{
    id: 'legacy',
    statePath: '/abs/old.json',
    note: 'keep-me',
    webUrl: 'http://127.0.0.1:9000',
  }]);
});

test('plugin status via CLI uses instance webUrl, token exchange and leaves disk untouched', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  const statePath = join(root, 'state.json');
  writeFileSync(statePath, '{}');
  const added = await runCli(['add', 'web-a', '--state', statePath, '--url', 'http://127.0.0.1:8123'], dir);
  assert.equal(added.code, 0);
  const beforeInstances = readFileSync(join(dir, 'instances.json'), 'utf8');
  const beforeFiles = readdirSync(dir).sort();

  const fake = makeFakeTransport();
  const run = await runCli([
    'plugin', 'status', '--instance', 'web-a', '--token', 'cli-launch-token',
  ], dir, { env: {}, transport: fake.transport });
  assert.equal(run.code, 0);
  assert.equal(run.stderr, '');
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.requests[0].url, 'http://127.0.0.1:8123/connect?token=cli-launch-token&interactions=none');
  assert.equal(fake.requests[1].url, 'http://127.0.0.1:8123/dsh-body-updater/status');
  assert.equal(fake.requests[1].headers.cookie, 'dsh-auth-owner=cli-exchanged-cookie');
  assert.match(run.stdout, /当前运行版本/);
  assert.match(run.stdout, /dsh-body@0\.2\.0 @sha-0\.2\.0/);
  assert.match(run.stdout, /body main: active=true ready=true simulatedSeconds=120 pendingActions=1/);
  assert.match(run.stdout, /form: managed-directory/);
  assert.match(run.stdout, /bundle-2: 有效/);

  // 凭据不落盘：instances.json 字节不变、没有新文件、全目录不含 token/cookie。
  assert.equal(readFileSync(join(dir, 'instances.json'), 'utf8'), beforeInstances);
  assert.deepEqual(readdirSync(dir).sort(), beforeFiles);
  for (const file of allFileTexts(dir)) {
    assert.equal(file.text.includes('cli-launch-token'), false, file.path);
    assert.equal(file.text.includes('cli-exchanged-cookie'), false, file.path);
  }
});

test('plugin status --json via CLI and --json placement before/after command', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  const fake = makeFakeTransport();
  const run = await runCli([
    '--json', 'plugin', 'status', '--url', 'http://127.0.0.1:8124', '--cookie', 'dsh-auth-owner=ck',
  ], dir, { env: {}, transport: fake.transport });
  assert.equal(run.code, 0);
  assert.equal(run.stderr, '');
  assert.equal(existsSync(dir), false, 'plugin 只读命令不得创建私有配置目录或任何文件');
  assert.deepEqual(JSON.parse(run.stdout), statusValue());
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].headers.cookie, 'dsh-auth-owner=ck');
});

test('plugin update/preflight/import-baseline exit codes propagate through appExit', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  const baseArgs = ['--url', 'http://127.0.0.1:8125', '--cookie', 'dsh-auth-owner=ck'];

  const rejected = makeFakeTransport({
    update: {
      ok: false,
      outcome: 'rejected',
      opId: 'op-rej',
      bundleId: 'bundle-2',
      reason: 'preflight-failed',
      blockers: [{ code: 'missing-frozen-parameters', message: 'missing 1 param' }],
    },
  });
  const rejectedRun = await runCli([
    'plugin', 'update', '--version', 'bundle-2', '--op-id', 'op-rej', '--json', ...baseArgs,
  ], dir, { env: {}, transport: rejected.transport });
  assert.equal(rejectedRun.code, 1);
  assert.equal(rejectedRun.stderr, '');
  const rejectedJson = JSON.parse(rejectedRun.stdout);
  assert.equal(rejectedJson.outcome, 'rejected');
  assert.equal(rejectedJson.ok, false);
  assert.equal(rejectedJson.reason, 'preflight-failed');
  assert.deepEqual(JSON.parse(rejected.requests[0].body).payload, {
    opId: 'op-rej',
    bundleId: 'bundle-2',
    allowBackfill: false,
    importBaseline: false,
  });

  const rolledBack = makeFakeTransport({
    update: {
      ok: false,
      outcome: 'rolled-back',
      opId: 'op-rb',
      bundleId: 'bundle-2',
      reason: 'body-not-ready',
      rollback: { ok: true, errors: [], restoredProbe: { buildInfo: buildInfo('0.2.0') } },
    },
  });
  const rolledBackRun = await runCli([
    'plugin', 'update', '--version', 'bundle-2', ...baseArgs,
  ], dir, { env: {}, transport: rolledBack.transport });
  assert.equal(rolledBackRun.code, 1);
  assert.match(rolledBackRun.stdout, /outcome: rolled-back（失败已自动回退）/u);

  const preflightOk = makeFakeTransport();
  const pfRun = await runCli([
    'plugin', 'preflight', '--version', 'bundle-2', '--allow-backfill', ...baseArgs,
  ], dir, { env: {}, transport: preflightOk.transport });
  assert.equal(pfRun.code, 0);
  assert.deepEqual(JSON.parse(preflightOk.requests[0].body).payload, {
    bundleId: 'bundle-2',
    allowBackfill: true,
  });

  const preflightFail = makeFakeTransport({ preflight: { ok: false, blockers: [{ code: 'x', message: 'y' }], bodies: [] } });
  const pfFailRun = await runCli([
    'plugin', 'preflight', '--version', 'bundle-2', ...baseArgs,
  ], dir, { env: {}, transport: preflightFail.transport });
  assert.equal(pfFailRun.code, 1);

  const importOk = makeFakeTransport();
  const importRun = await runCli([
    'plugin', 'import-baseline', '--op-id', 'op-import', ...baseArgs,
  ], dir, { env: {}, transport: importOk.transport });
  assert.equal(importRun.code, 0);
  assert.deepEqual(JSON.parse(importOk.requests[0].body).payload, { opId: 'op-import' });
  assert.equal(importOk.requests[0].url, 'http://127.0.0.1:8125/dsh-body-updater/importBaseline');
});

test('plugin CLI usage/config/auth errors exit 2 without network and never echo secrets', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  const fake = makeFakeTransport();

  const missingUrl = await runCli([
    'plugin', 'status', '--cookie', 'secret-cookie',
  ], dir, { env: {}, transport: fake.transport });
  assert.equal(missingUrl.code, 2);
  assert.equal(missingUrl.stdout, '');
  assert.match(missingUrl.stderr, /缺少连接地址|--url|DSH_WEB_URL/u);
  assert.equal(missingUrl.stderr.includes('secret-cookie'), false);

  const missingAuth = await runCli([
    'plugin', 'status', '--url', 'http://127.0.0.1:8126',
  ], dir, { env: {}, transport: fake.transport });
  assert.equal(missingAuth.code, 2);
  assert.match(missingAuth.stderr, /凭据|--cookie|--token/u);

  const missingVersion = await runCli([
    'plugin', 'preflight', '--url', 'http://127.0.0.1:8126', '--cookie', 'ck',
  ], dir, { env: {}, transport: fake.transport });
  assert.equal(missingVersion.code, 2);
  assert.match(missingVersion.stderr, /--version/u);

  const connectDenied = async () => ({ status: 401, headers: {}, body: 'unauthorized' });
  const authFail = await runCli([
    'plugin', 'status', '--url', 'http://127.0.0.1:8126', '--token', 'secret-token',
  ], dir, { env: {}, transport: connectDenied });
  assert.equal(authFail.code, 1);
  assert.match(authFail.stderr, /鉴权失败|401/u);
  assert.equal(authFail.stderr.includes('secret-token'), false);
  assert.equal(fake.requests.length, 0);
});

test('plugin CLI respects env URL/cookie and token priority', async (t) => {
  const root = tempDir(t);
  const dir = join(root, 'cli-config');
  const fake = makeFakeTransport();
  const run = await runCli(['plugin', 'status'], dir, {
    env: {
      DSH_WEB_URL: 'http://127.0.0.1:8127',
      DSH_OWNER_COOKIE: 'dsh-auth-env=env-cookie',
      DSH_LAUNCH_TOKEN: 'env-token',
    },
    transport: fake.transport,
  });
  assert.equal(run.code, 0);
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].url, 'http://127.0.0.1:8127/dsh-body-updater/status');
  assert.equal(fake.requests[0].headers.cookie, 'dsh-auth-env=env-cookie');

  const tokenFake = makeFakeTransport();
  const tokenRun = await runCli(['plugin', 'status'], dir, {
    env: { DSH_WEB_URL: 'http://127.0.0.1:8127', DSH_LAUNCH_TOKEN: 'env-token' },
    transport: tokenFake.transport,
  });
  assert.equal(tokenRun.code, 0);
  assert.equal(tokenFake.requests.length, 2);
  assert.equal(tokenFake.requests[0].url, 'http://127.0.0.1:8127/connect?token=env-token&interactions=none');
  assert.equal(tokenFake.requests[1].headers.cookie, 'dsh-auth-owner=cli-exchanged-cookie');
});
