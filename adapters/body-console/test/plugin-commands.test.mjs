import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCommandArgv, runCommand } from '../src/commands.js';

const BUILD_OLD = { packageName: 'dsh-body', packageVersion: '0.1.0', gitCommit: 'old111' };
const BUILD_NEW = { packageName: 'dsh-body', packageVersion: '0.2.0', gitCommit: 'abc1234' };

function statusFixture() {
  return {
    hostPid: 4321,
    running: {
      loaded: true,
      buildInfo: BUILD_NEW,
      generationId: 'gen-new',
      writeFrozen: false,
      bodies: [
        { bodyId: 'main', active: true, ready: true, simulatedSeconds: 378720, pendingActions: 0 },
        { bodyId: 'beta', active: false, ready: false, simulatedSeconds: 10, pendingActions: 2 },
      ],
      bootFailures: [{ bodyId: 'beta', code: 'boot-failed', message: 'bad\x1b[31mthing' }],
    },
    installed: {
      path: '/dsh/plugins/dsh-body',
      form: 'managed-directory',
      buildInfo: BUILD_NEW,
      sharedInstall: false,
      dlc: {
        present: true,
        valid: true,
        broken: false,
        manifest: { exists: true, symlink: true, valid: true },
        sexualResponse: { exists: true, symlink: true, valid: true },
        lib: { exists: true, symlink: true, valid: true },
        jsonSafe: { exists: true, symlink: true, valid: true },
      },
    },
    stagedBundles: [
      {
        bundleId: 'bundle-2',
        ok: true,
        manifest: { packageName: 'dsh-body', packageVersion: '0.3.0', gitCommit: 'def5678' },
        fileCount: 42,
      },
      { bundleId: 'bad-bundle', ok: false, error: 'manifest mismatch' },
    ],
    activeTransaction: null,
    lastReload: {
      outcome: 'succeeded',
      opId: 'op-9',
      bundleId: 'bundle-2',
      fromBuildInfo: BUILD_OLD,
      toBuildInfo: BUILD_NEW,
      runningBuildInfo: BUILD_NEW,
      atMs: 1700000000000,
      completedAtMs: 1700000005000,
      backfilled: true,
      preflight: {
        ok: true,
        bodies: [{
          bodyId: 'main',
          backfillableMissingKeys: [
            { fileRef: 'params.json', id: 'lactose', defaultValue: 0, status: 'design' },
          ],
        }],
      },
      blockers: [],
    },
  };
}

function preflightReport({ ok = true } = {}) {
  return {
    ok,
    candidateBuildInfo: BUILD_NEW,
    blockers: ok ? [] : [
      {
        code: 'missing-frozen-parameters',
        bodyId: 'main',
        message: 'Frozen checkpoint is missing 2 parameter(s) present in the candidate',
        missing: [
          { fileRef: 'params.json', id: 'lactose', defaultValue: 0, status: 'design' },
          { fileRef: 'params.json', id: 'lactase', defaultValue: 1.5, status: 'validated' },
        ],
      },
      {
        code: 'pending-action-loses-handler',
        bodyId: 'main',
        actionId: 'act-7',
        message: 'Pending action act-7 would lose its handler',
      },
      {
        code: 'missing-unset-parameter',
        bodyId: 'main',
        id: 'unsetParam',
        status: 'unset',
        defaultValue: null,
        fileRef: 'params.json',
        message: 'Frozen checkpoint is missing unset parameter unsetParam',
      },
    ],
    warnings: [{ code: 'body-state-missing', bodyId: 'beta', message: 'Body state file does not exist yet' }],
    bodies: [
      {
        bodyId: 'main',
        statePath: '/states/main/body-state.json',
        ok,
        checkpointVersion: 3,
        assemblyKind: 'manifest',
        moduleIds: ['counter', 'digestive'],
        savedFrozenKeyCount: 403,
        afterBackfillFrozenKeyCount: 411,
        overrideCount: 8,
        pendingActionsCount: 2,
        activeBatchActionIds: ['b-1'],
        trialBoot: { ok, skipped: !ok },
        backfillableMissingKeys: [
          { fileRef: 'params.json', id: 'lactose', defaultValue: 0, status: 'design' },
          { fileRef: 'params.json', id: 'lactase', defaultValue: 1.5, status: 'validated' },
        ],
        blockers: ok ? [] : [
          { code: 'missing-frozen-parameters', bodyId: 'main', message: 'missing frozen params' },
          { code: 'pending-action-loses-handler', bodyId: 'main', actionId: 'act-7', message: 'Pending action act-7 would lose its handler' },
          { code: 'missing-unset-parameter', bodyId: 'main', id: 'unsetParam', status: 'unset', defaultValue: null, fileRef: 'params.json', message: 'missing unset parameter unsetParam' },
        ],
        warnings: [],
      },
      {
        bodyId: 'beta',
        ok: true,
        checkpointVersion: 2,
        assemblyKind: 'v3-checkpoint',
        moduleIds: [],
        savedFrozenKeyCount: 0,
        afterBackfillFrozenKeyCount: 0,
        overrideCount: 0,
        pendingActionsCount: 0,
        backfillableMissingKeys: [],
        blockers: [],
        warnings: [],
      },
    ],
  };
}

function updateResult(outcome, extra = {}) {
  const base = {
    opId: 'op-update-1',
    bundleId: 'bundle-2',
    fromBuildInfo: BUILD_OLD,
    toBuildInfo: BUILD_NEW,
    preflight: preflightReport({ ok: true }),
    recheck: preflightReport({ ok: true }),
    blockers: [],
    backfilled: true,
    bodyComparisons: [
      {
        bodyId: 'main',
        preserved: true,
        before: {
          bodyId: 'main',
          checkpointVersion: 3,
          assemblyKind: 'v3-checkpoint',
          moduleIds: ['counter'],
          simulatedSeconds: 378720,
          pendingActionIds: ['act-1'],
        },
        after: {
          bodyId: 'main',
          checkpointVersion: 3,
          assemblyKind: 'v3-checkpoint',
          moduleIds: ['counter'],
          simulatedSeconds: 378720,
          pendingActionIds: ['act-1'],
        },
      },
    ],
  };
  if (outcome === 'succeeded') {
    return {
      ...base,
      ok: true,
      outcome,
      runningBuildInfo: BUILD_NEW,
      previousGenerationId: 'gen-old',
      generationId: 'gen-new',
      backups: { root: '/updater/backups/op-update-1' },
      ...extra,
    };
  }
  if (outcome === 'rolled-back') {
    return {
      ...base,
      ok: false,
      outcome,
      reason: 'body-not-ready',
      failureStage: 'verifying',
      error: { code: 'body-not-ready', message: 'One or more active bodies are not ready' },
      blockers: [{ code: 'body-not-ready', bodyId: 'main', message: 'One or more active bodies are not ready' }],
      rollback: {
        ok: true,
        restoredPlugin: true,
        restoredArchives: ['bodies.json', 'main.body-state.json'],
        errors: [],
        restoredProbe: { buildInfo: BUILD_OLD, generationId: 'gen-restored' },
      },
      ...extra,
    };
  }
  return {
    ...base,
    ok: false,
    outcome,
    reason: 'preflight-failed',
    blockers: preflightReport({ ok: false }).blockers,
    backfilled: false,
    backfillableMissingKeys: [
      { fileRef: 'params.json', id: 'lactose', defaultValue: 0, status: 'design', bodyId: 'main' },
    ],
    ...extra,
  };
}

function makeRegistry(entries) {
  return {
    mutations: 0,
    listInstances() {
      return entries.map((entry) => ({ ...entry }));
    },
    addInstance() {
      this.mutations += 1;
      throw new Error('plugin 命令不得写注册表');
    },
    removeInstance() {
      this.mutations += 1;
      throw new Error('plugin 命令不得写注册表');
    },
  };
}

function makeFakeServer({
  status = statusFixture(),
  preflight = preflightReport({ ok: true }),
  update = updateResult('succeeded'),
  importBaseline = { ok: true, outcome: 'succeeded', kind: 'import-baseline', opId: 'op-import-1', installedForm: 'managed-directory', fromBuildInfo: BUILD_NEW, toBuildInfo: BUILD_NEW },
  connectStatus = 302,
  connectHeaders = { 'set-cookie': ['dsh-auth-owner=ck-from-token; Path=/; HttpOnly'] },
  rpcStatus = 200,
  rpcRawResult,
} = {}) {
  const requests = [];
  const values = { status, preflight, update, importBaseline };
  const transport = async (request) => {
    requests.push(request);
    if (request.url.includes('/connect?')) {
      return { status: connectStatus, headers: connectHeaders, body: '' };
    }
    const match = request.url.match(/\/dsh-body-updater\/([^/]+)$/u);
    const endpoint = match?.[1] ?? null;
    const envelope = JSON.parse(request.body);
    if (rpcStatus !== 200) {
      return { status: rpcStatus, headers: {}, body: 'denied' };
    }
    if (rpcRawResult !== undefined) {
      return { status: 200, headers: {}, body: JSON.stringify({ type: 'server-response', rpcId: envelope.rpcId, result: rpcRawResult }) };
    }
    let value = values[endpoint];
    if (typeof value === 'function') value = value(envelope);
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

function makeDeps({ entries = [], server, env = {}, columns = 200 } = {}) {
  const fixture = server ?? makeFakeServer();
  const registry = makeRegistry(entries);
  return {
    registry,
    server: fixture,
    deps: {
      registry,
      env,
      transport: fixture.transport,
      columns: () => columns,
    },
  };
}

function parse(argv) {
  return parseCommandArgv(argv);
}

async function execute(argv, deps) {
  const cmd = parse(argv);
  if (cmd.error) {
    return { exitCode: 2, stdout: '', stderr: `用法错误：${cmd.error}` };
  }
  return runCommand(cmd, deps);
}

test('parseCommandArgv plugin shapes and strict flag validation', () => {
  const status = parse(['--json', 'plugin', 'status']);
  assert.equal(status.command, 'plugin');
  assert.equal(status.action, 'status');
  assert.equal(status.json, true);
  assert.equal(status.error, undefined);

  const update = parse([
    'plugin', 'update', '--version', 'bundle-2', '--allow-backfill', '--import-baseline',
    '--op-id', 'op-1', '--url', 'http://127.0.0.1:8080/', '--token', 'tok', '--json',
  ]);
  assert.equal(update.error, undefined);
  assert.equal(update.action, 'update');
  assert.equal(update.version, 'bundle-2');
  assert.equal(update.allowBackfill, true);
  assert.equal(update.importBaseline, true);
  assert.equal(update.opId, 'op-1');
  assert.equal(update.url, 'http://127.0.0.1:8080');
  assert.equal(update.token, 'tok');
  assert.equal(update.json, true);

  assert.match(parse(['plugin', 'status', '--version', 'b']).error ?? '', /不适用|--version/u);
  assert.match(parse(['plugin', 'preflight']).error ?? '', /--version/u);
  assert.match(parse(['plugin', 'update']).error ?? '', /--version/u);
  assert.match(parse(['plugin', 'preflight', '--version', 'b', '--import-baseline']).error ?? '', /不适用/u);
  assert.match(parse(['plugin', 'import-baseline', '--allow-backfill']).error ?? '', /不适用/u);
  assert.match(parse(['plugin', 'status', '--allow-backfill']).error ?? '', /不适用/u);
  assert.match(parse(['plugin', 'bogus']).error ?? '', /未知 plugin 子命令/u);
  assert.match(parse(['plugin']).error ?? '', /status|子命令/u);
  assert.match(parse(['plugin', 'status', 'extra']).error ?? '', /子命令/u);
  assert.match(parse(['plugin', 'preflight', '--version']).error ?? '', /值|value/u);
  assert.match(parse(['plugin', 'preflight', '--version', '--json']).error ?? '', /值|value/u);
  assert.match(parse(['plugin', 'update', '--version', 'b', '--version', 'c']).error ?? '', /重复/u);
  assert.match(parse(['plugin', 'preflight', '--version', 'b', '--allow-backfill', '--allow-backfill']).error ?? '', /重复/u);
  assert.match(parse(['plugin', 'status', '--cookie', '']).error ?? '', /非空/u);
  assert.match(parse(['plugin', 'status', '--token', 'a\r\nb']).error ?? '', /控制字符/u);
  assert.match(parse(['plugin', 'update', '--version', 'b', '--op-id', ' ']).error ?? '', /非空/u);
  assert.match(parse(['plugin', 'status', '--url', 'http://u:p@host:1']).error ?? '', /userinfo/u);
  assert.match(parse(['plugin', 'status', '--url', 'http://host:1/?token=secret']).error ?? '', /query|hash/u);
  assert.equal((parse(['plugin', 'status', '--url', 'http://host:1/?token=secret']).error ?? '').includes('secret'), false);
});

test('add --url validates and stores webUrl without credentials', () => {
  const parsed = parse(['add', 'web-a', '--state', '/abs/body-state.json', '--url', 'http://127.0.0.1:8080/']);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.addArgs.webUrl, 'http://127.0.0.1:8080');
  for (const bad of [
    'http://user:pass@host:1',
    'http://host:1/?token=secret',
    'http://host:1/#x',
    'ftp://host:1',
    'host:1',
  ]) {
    const result = parse(['add', 'web-a', '--state', '/abs/body-state.json', '--url', bad]);
    assert.equal(typeof result.error, 'string', bad);
    assert.equal(result.error.includes('secret'), false);
  }
  assert.match(parse(['add', 'web-a', '--state', '/abs/x.json', '--token', 'secret']).error ?? '', /不适用/u);
});

test('plugin status renders runtime evidence, installed disk manifest, last reload and staged bundles', async () => {
  const fixture = statusFixture();
  fixture.running.buildInfo = { ...BUILD_NEW };
  fixture.running.bodies[0].note = 'line\x9b8bit';
  const server = makeFakeServer({ status: fixture });
  const { deps, registry } = makeDeps({ server });

  const run = await execute([
    'plugin', 'status',
    '--url', 'http://127.0.0.1:9001',
    '--cookie', 'dsh-auth-owner=ck-direct',
  ], deps);
  assert.equal(run.exitCode, 0);
  assert.equal(run.stderr, '');
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].url, 'http://127.0.0.1:9001/dsh-body-updater/status');
  assert.equal(server.requests[0].headers.cookie, 'dsh-auth-owner=ck-direct');
  assert.deepEqual(JSON.parse(server.requests[0].body).payload, {});
  assert.equal(registry.mutations, 0);

  const text = run.stdout;
  assert.equal(text.includes('\x1b'), false, '文本通道必须过滤控制序列');
  assert.match(text, /当前运行版本/);
  assert.match(text, /loaded: true/);
  assert.match(text, /dsh-body@0\.2\.0 @abc1234/);
  assert.match(text, /generationId: gen-new/);
  assert.match(text, /writeFrozen: false/);
  assert.match(text, /body main: active=true ready=true simulatedSeconds=378720 pendingActions=0/);
  assert.match(text, /body beta: active=false ready=false simulatedSeconds=10 pendingActions=2/);
  assert.match(text, /bootFailures: 1 项/);
  assert.match(text, /boot-failed/);
  assert.match(text, /磁盘安装版本/);
  assert.match(text, /form: managed-directory/);
  assert.match(text, /DLC: present=true · linksValid=true · broken=false/);
  assert.match(text, /最近一次重载结果/);
  assert.match(text, /outcome: succeeded · opId: op-9 · bundleId: bundle-2/);
  assert.match(text, /fromBuildInfo: dsh-body@0\.1\.0 @old111/);
  assert.match(text, /toBuildInfo: dsh-body@0\.2\.0 @abc1234/);
  assert.match(text, /activeBuildInfo: dsh-body@0\.2\.0 @abc1234/);
  assert.match(text, /补缺: backfilled=true · 可补缺键=1/);
  assert.match(text, /id=lactose · defaultValue=0 · status=design/);
  assert.match(text, /可用暂存构件/);
  assert.match(text, /bundle-2: 有效 · dsh-body@0\.3\.0 @def5678 · files=42/);
  assert.match(text, /bad-bundle: 无效/);
  assert.match(text, /manifest mismatch/);
});

test('plugin status --json outputs the structured status value verbatim', async () => {
  const fixture = statusFixture();
  fixture.running.bootFailures[0].message = 'bad\u009fthing';
  const server = makeFakeServer({ status: fixture });
  const { deps } = makeDeps({ server });
  const run = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck', '--json',
  ], deps);
  assert.equal(run.exitCode, 0);
  assert.equal(run.stderr, '');
  assert.equal(run.stdout.includes('\u009f'), false, 'JSON 通道 8 位控制字符转为 Unicode 转义');
  assert.deepEqual(JSON.parse(run.stdout), fixture);
});

test('connection URL priority: --url > DSH_WEB_URL > instance webUrl; missing is exit 2', async () => {
  const entries = [{ id: 'web', statePath: '/abs/state.json', webUrl: 'http://instance-web:3333' }];

  const explicit = makeFakeServer();
  const envDeps = makeDeps({ entries, server: explicit, env: { DSH_WEB_URL: 'http://env-web:2222' } });
  const r1 = await execute([
    'plugin', 'status', '--url', 'http://explicit-web:1111',
    '--instance', 'web', '--cookie', 'dsh-auth-owner=ck',
  ], envDeps.deps);
  assert.equal(r1.exitCode, 0);
  assert.equal(explicit.requests[0].url, 'http://explicit-web:1111/dsh-body-updater/status');

  const envServer = makeFakeServer();
  const envOnly = makeDeps({ entries, server: envServer, env: { DSH_WEB_URL: 'http://env-web:2222/' } });
  const r2 = await execute([
    'plugin', 'status', '--instance', 'web', '--cookie', 'dsh-auth-owner=ck',
  ], envOnly.deps);
  assert.equal(r2.exitCode, 0);
  assert.equal(envServer.requests[0].url, 'http://env-web:2222/dsh-body-updater/status');

  const instServer = makeFakeServer();
  const instOnly = makeDeps({ entries, server: instServer, env: {} });
  const r3 = await execute([
    'plugin', 'status', '--instance', 'web', '--cookie', 'dsh-auth-owner=ck',
  ], instOnly.deps);
  assert.equal(r3.exitCode, 0);
  assert.equal(instServer.requests[0].url, 'http://instance-web:3333/dsh-body-updater/status');

  const missingServer = makeFakeServer();
  const missing = makeDeps({ entries: [], server: missingServer, env: {} });
  const r4 = await execute(['plugin', 'status', '--cookie', 'dsh-auth-owner=ck'], missing.deps);
  assert.equal(r4.exitCode, 2);
  assert.equal(r4.stdout, '');
  assert.match(r4.stderr, /缺少连接地址|--url|DSH_WEB_URL/u);
  assert.equal(missingServer.requests.length, 0);

  const badEnvServer = makeFakeServer();
  const badEnv = makeDeps({ entries, server: badEnvServer, env: { DSH_WEB_URL: 'http://h:1/?token=secret' } });
  const r5 = await execute(['plugin', 'status', '--cookie', 'dsh-auth-owner=ck'], badEnv.deps);
  assert.equal(r5.exitCode, 2);
  assert.equal(r5.stderr.includes('secret'), false);
  assert.equal(badEnvServer.requests.length, 0);

  const unregistered = await execute([
    'plugin', 'status', '--instance', 'nope', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ entries, env: {} }).deps);
  assert.equal(unregistered.exitCode, 2);
  assert.match(unregistered.stderr, /未登记/u);

  const noWebUrl = await execute([
    'plugin', 'status', '--instance', 'plain', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ entries: [{ id: 'plain', statePath: '/abs/x.json' }], env: {} }).deps);
  assert.equal(noWebUrl.exitCode, 2);
  assert.match(noWebUrl.stderr, /webUrl/u);

  const brokenRegistry = {
    listInstances() {
      throw new Error('Invalid instances.json');
    },
  };
  const corrupt = await execute(['plugin', 'status', '--instance', 'web', '--cookie', 'dsh-auth-owner=ck'], {
    registry: brokenRegistry,
    env: {},
    transport: missingServer.transport,
  });
  assert.equal(corrupt.exitCode, 4);
  assert.match(corrupt.stderr, /instances\.json|注册表/u);
});

test('auth priority: --cookie > DSH_OWNER_COOKIE > --token > DSH_LAUNCH_TOKEN; missing is exit 2', async () => {
  const server = makeFakeServer();
  const { deps } = makeDeps({
    server,
    env: { DSH_OWNER_COOKIE: 'dsh-auth-env=env-cookie', DSH_LAUNCH_TOKEN: 'env-launch-token' },
  });

  const r1 = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001',
    '--cookie', 'dsh-auth-cli=cli-cookie', '--token', 'cli-token',
  ], deps);
  assert.equal(r1.exitCode, 0);
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].headers.cookie, 'dsh-auth-cli=cli-cookie');

  const envCookieServer = makeFakeServer();
  const envCookie = makeDeps({
    server: envCookieServer,
    env: { DSH_OWNER_COOKIE: 'dsh-auth-env=env-cookie', DSH_LAUNCH_TOKEN: 'env-launch-token' },
  });
  const r2 = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001', '--token', 'cli-token',
  ], envCookie.deps);
  assert.equal(r2.exitCode, 0);
  assert.equal(envCookieServer.requests.length, 1);
  assert.equal(envCookieServer.requests[0].headers.cookie, 'dsh-auth-env=env-cookie');

  const cliTokenServer = makeFakeServer();
  const cliToken = makeDeps({
    server: cliTokenServer,
    env: { DSH_LAUNCH_TOKEN: 'env-launch-token' },
  });
  const r3 = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001', '--token', 'cli-token',
  ], cliToken.deps);
  assert.equal(r3.exitCode, 0);
  assert.equal(cliTokenServer.requests.length, 2);
  assert.equal(cliTokenServer.requests[0].url, 'http://127.0.0.1:9001/connect?token=cli-token&interactions=none');
  assert.equal(cliTokenServer.requests[0].method, 'GET');
  assert.equal(cliTokenServer.requests[1].headers.cookie, 'dsh-auth-owner=ck-from-token');
  assert.equal(r3.stdout.includes('cli-token'), false, 'token 不得出现在输出');

  const envTokenServer = makeFakeServer();
  const envToken = makeDeps({ server: envTokenServer, env: { DSH_LAUNCH_TOKEN: 'env-launch-token' } });
  const r4 = await execute(['plugin', 'status', '--url', 'http://127.0.0.1:9001'], envToken.deps);
  assert.equal(r4.exitCode, 0);
  assert.equal(envTokenServer.requests[0].url, 'http://127.0.0.1:9001/connect?token=env-launch-token&interactions=none');

  const missingServer = makeFakeServer();
  const missing = makeDeps({ server: missingServer, env: {} });
  const r5 = await execute(['plugin', 'status', '--url', 'http://127.0.0.1:9001'], missing.deps);
  assert.equal(r5.exitCode, 2);
  assert.equal(r5.stdout, '');
  assert.match(r5.stderr, /凭据|--cookie|--token/u);
  assert.equal(missingServer.requests.length, 0);
});

test('auth failures from /connect exit 1 and do not leak token/cookie', async () => {
  for (const scenario of [
    { connectStatus: 401, connectHeaders: {} },
    { connectStatus: 403, connectHeaders: {} },
    { connectStatus: 302, connectHeaders: { 'set-cookie': ['other=1; Path=/'] } },
  ]) {
    const server = makeFakeServer(scenario);
    const { deps } = makeDeps({ server });
    const run = await execute([
      'plugin', 'status', '--url', 'http://127.0.0.1:9001', '--token', 'secret-token-xyz',
    ], deps);
    assert.equal(run.exitCode, 1);
    assert.equal(server.requests.length, 1, '鉴权失败不应调用 RPC');
    assert.match(run.stderr, /鉴权失败|auth|401|403/u);
    assert.equal(run.stdout.includes('secret-token-xyz'), false);
    assert.equal(run.stderr.includes('secret-token-xyz'), false);
  }
});

test('preflight requires --version (exit 2), sends payload, and exit code tracks ok', async () => {
  const missingVersion = await execute(['plugin', 'preflight'], makeDeps().deps);
  assert.equal(missingVersion.exitCode, 2);
  assert.match(missingVersion.stderr, /--version/u);

  const okServer = makeFakeServer({ preflight: preflightReport({ ok: true }) });
  const ok = await execute([
    'plugin', 'preflight', '--version', 'bundle-2', '--allow-backfill',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: okServer }).deps);
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.stderr, '');
  assert.equal(okServer.requests.length, 1);
  assert.equal(okServer.requests[0].url, 'http://127.0.0.1:9001/dsh-body-updater/preflight');
  assert.deepEqual(JSON.parse(okServer.requests[0].body).payload, {
    bundleId: 'bundle-2',
    allowBackfill: true,
  });
  assert.match(ok.stdout, /目标构件版本：dsh-body@0\.2\.0 @abc1234/);
  assert.match(ok.stdout, /结论：通过（ok: true）/);
  assert.match(ok.stdout, /冻结键 403 -> 411/);
  assert.match(ok.stdout, /个体覆盖\(overrideCount\)=8/);
  assert.match(ok.stdout, /body main：通过/);
  assert.match(ok.stdout, /body beta：通过/);

  const defaultFlagServer = makeFakeServer({ preflight: preflightReport({ ok: true }) });
  await execute([
    'plugin', 'preflight', '--version', 'bundle-2',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: defaultFlagServer }).deps);
  assert.equal(JSON.parse(defaultFlagServer.requests[0].body).payload.allowBackfill, false);

  const failServer = makeFakeServer({ preflight: preflightReport({ ok: false }) });
  const fail = await execute([
    'plugin', 'preflight', '--version', 'bundle-2',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: failServer }).deps);
  assert.equal(fail.exitCode, 1);
  assert.match(fail.stdout, /结论：阻断（ok: false）/);
  assert.match(fail.stdout, /id=lactose · defaultValue=0 · status=design/);
  assert.match(fail.stdout, /id=lactase · defaultValue=1\.5 · status=validated/);
  assert.match(fail.stdout, /missing-unset-parameter/);
  assert.match(fail.stdout, /unsetParam/);
  assert.match(fail.stdout, /status=unset/);
  assert.match(fail.stdout, /defaultValue=null/);
  assert.match(fail.stdout, /pending-action-loses-handler/);
  assert.match(fail.stdout, /act-7/);
  assert.match(fail.stdout, /missing-frozen-parameters/);
});

test('preflight --json returns the full report regardless of ok', async () => {
  const report = preflightReport({ ok: false });
  const server = makeFakeServer({ preflight: report });
  const run = await execute([
    'plugin', 'preflight', '--version', 'bundle-2', '--json',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server }).deps);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stderr, '');
  assert.deepEqual(JSON.parse(run.stdout), report);
});

test('update sends full payload, generates opId, and exit code 0 only for succeeded', async () => {
  const successServer = makeFakeServer({ update: updateResult('succeeded') });
  const success = await execute([
    'plugin', 'update', '--version', 'bundle-2', '--allow-backfill', '--import-baseline',
    '--op-id', 'op-fixed', '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: successServer }).deps);
  assert.equal(success.exitCode, 0);
  assert.equal(success.stderr, '');
  assert.equal(successServer.requests[0].url, 'http://127.0.0.1:9001/dsh-body-updater/update');
  const payload = JSON.parse(successServer.requests[0].body).payload;
  assert.deepEqual(payload, {
    opId: 'op-fixed',
    bundleId: 'bundle-2',
    allowBackfill: true,
    importBaseline: true,
  });
  assert.match(success.stdout, /outcome: succeeded（成功）/);
  assert.match(success.stdout, /opId: op-update-1|opId: op-fixed/u);
  assert.match(success.stdout, /activeBuildInfo: dsh-body@0\.2\.0 @abc1234/);
  assert.match(success.stdout, /补缺: backfilled=true/);
  assert.match(success.stdout, /逐体比对（1 具）/);
  assert.match(success.stdout, /body=main · preserved=true/);
  assert.match(success.stdout, /pendingActionIds 1 -> 1/);

  const generatedServer = makeFakeServer({ update: updateResult('succeeded') });
  await execute([
    'plugin', 'update', '--version', 'bundle-2',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: generatedServer }).deps);
  const generatedPayload = JSON.parse(generatedServer.requests[0].body).payload;
  assert.match(generatedPayload.opId, /^[0-9a-f-]{36}$/u);
  assert.equal(generatedPayload.allowBackfill, false);
  assert.equal(generatedPayload.importBaseline, false);

  const rejectedServer = makeFakeServer({ update: updateResult('rejected') });
  const rejected = await execute([
    'plugin', 'update', '--version', 'bundle-2',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: rejectedServer }).deps);
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stdout, /outcome: rejected（预检拒绝）/);
  assert.match(rejected.stdout, /reason: preflight-failed/);
  assert.match(rejected.stdout, /id=lactose · defaultValue=0 · status=design/);
  assert.match(rejected.stdout, /missing-unset-parameter/);

  const rejectedJson = await execute([
    'plugin', 'update', '--version', 'bundle-2',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck', '--json',
  ], makeDeps({ server: makeFakeServer({ update: updateResult('rejected') }) }).deps);
  assert.equal(rejectedJson.exitCode, 1);
  assert.equal(rejectedJson.stderr, '');
  assert.equal(JSON.parse(rejectedJson.stdout).outcome, 'rejected');

  const rolledBackServer = makeFakeServer({ update: updateResult('rolled-back') });
  const rolledBack = await execute([
    'plugin', 'update', '--version', 'bundle-2',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: rolledBackServer }).deps);
  assert.equal(rolledBack.exitCode, 1);
  assert.match(rolledBack.stdout, /outcome: rolled-back（失败已自动回退）/);
  assert.match(rolledBack.stdout, /reason: body-not-ready/);
  assert.match(rolledBack.stdout, /failureStage: verifying/);
  assert.match(rolledBack.stdout, /rollback: ok=true/);
  assert.match(rolledBack.stdout, /restoredProbe buildInfo: dsh-body@0\.1\.0 @old111/);
  assert.match(rolledBack.stdout, /activeBuildInfo: dsh-body@0\.1\.0 @old111/);

  for (const otherOutcome of ['failed', 'aborted-by-crash', undefined]) {
    const result = await execute([
      'plugin', 'update', '--version', 'bundle-2',
      '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
    ], makeDeps({ server: makeFakeServer({ update: { ...updateResult('rejected'), outcome: otherOutcome } }) }).deps);
    assert.equal(result.exitCode, 1, String(otherOutcome));
  }
});

test('import-baseline calls importBaseline endpoint with opId and maps outcome to exit code', async () => {
  const successServer = makeFakeServer();
  const success = await execute([
    'plugin', 'import-baseline', '--op-id', 'op-imp-7',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: successServer }).deps);
  assert.equal(success.exitCode, 0);
  assert.equal(successServer.requests[0].url, 'http://127.0.0.1:9001/dsh-body-updater/importBaseline');
  assert.deepEqual(JSON.parse(successServer.requests[0].body).payload, { opId: 'op-imp-7' });
  assert.match(success.stdout, /outcome: succeeded（成功）/);
  assert.match(success.stdout, /installedForm: managed-directory/);

  const generatedServer = makeFakeServer();
  await execute([
    'plugin', 'import-baseline',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: generatedServer }).deps);
  assert.match(JSON.parse(generatedServer.requests[0].body).payload.opId, /^[0-9a-f-]{36}$/u);

  const rolledBack = await execute([
    'plugin', 'import-baseline', '--op-id', 'op-imp-8',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({
    server: makeFakeServer({
      importBaseline: {
        ok: false,
        outcome: 'rolled-back',
        kind: 'import-baseline',
        opId: 'op-imp-8',
        error: { code: 'reload-failed', message: 'reloaded plugin failed' },
        rollback: { ok: true, restoredSymlink: true, errors: [] },
        blockers: [{ code: 'reload-failed', message: 'reloaded plugin failed' }],
      },
    }),
  }).deps);
  assert.equal(rolledBack.exitCode, 1);
  assert.match(rolledBack.stdout, /outcome: rolled-back（失败已自动回退）/);
  assert.match(rolledBack.stdout, /rollback: ok=true/);

  const json = await execute([
    'plugin', 'import-baseline', '--op-id', 'op-imp-8', '--json',
    '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({
    server: makeFakeServer({
      importBaseline: { ok: false, outcome: 'rolled-back', kind: 'import-baseline', opId: 'op-imp-8' },
    }),
  }).deps);
  assert.equal(json.exitCode, 1);
  assert.equal(JSON.parse(json.stdout).outcome, 'rolled-back');
});

test('HTTP non-200 and RPC result errors produce structured exit 1 diagnostics', async () => {
  const httpFailServer = makeFakeServer({ rpcStatus: 403 });
  const httpFail = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001',
    '--cookie', 'dsh-auth-owner=ck-secret', '--json',
  ], makeDeps({ server: httpFailServer }).deps);
  assert.equal(httpFail.exitCode, 1);
  assert.match(httpFail.stderr, /updater-http-403/u);
  const parsed = JSON.parse(httpFail.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'updater-http-403');
  assert.match(parsed.error.message, /403/u);
  assert.equal(httpFail.stdout.includes('ck-secret'), false);
  assert.equal(httpFail.stderr.includes('ck-secret'), false);

  const textFail = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({ server: makeFakeServer({ rpcStatus: 404 }) }).deps);
  assert.equal(textFail.exitCode, 1);
  assert.equal(textFail.stdout, '');
  assert.match(textFail.stderr, /updater-http-404/u);

  const rpcFail = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001', '--cookie', 'dsh-auth-owner=ck',
  ], makeDeps({
    server: makeFakeServer({
      rpcRawResult: {
        ok: false,
        error: { code: 'dsh-body-updater/forbidden', message: 'Owner principal is required', details: { kind: 'peer' } },
      },
    }),
  }).deps);
  assert.equal(rpcFail.exitCode, 1);
  assert.match(rpcFail.stderr, /dsh-body-updater\/forbidden/u);
  assert.match(rpcFail.stderr, /Owner principal is required/u);
});

test('transport errors exit 1 with structured JSON when --json is set', async () => {
  const deps = {
    registry: makeRegistry([]),
    env: {},
    columns: () => 200,
    transport: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  };
  const run = await execute([
    'plugin', 'status', '--url', 'http://127.0.0.1:9001',
    '--cookie', 'dsh-auth-owner=ck', '--json',
  ], deps);
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /updater-request-failed/u);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'updater-request-failed');
});

test('plugin commands never mutate the registry or expose credentials in output', async () => {
  const server = makeFakeServer();
  const { deps, registry } = makeDeps({ server });
  const cookie = 'dsh-auth-owner=super-secret-cookie';
  const token = 'super-secret-token';
  const r1 = await execute(['plugin', 'status', '--url', 'http://127.0.0.1:9001', '--cookie', cookie], deps);
  const r2 = await execute(['plugin', 'status', '--url', 'http://127.0.0.1:9001', '--token', token], deps);
  assert.equal(registry.mutations, 0);
  for (const run of [r1, r2]) {
    assert.equal(run.exitCode, 0);
    assert.equal(run.stdout.includes('super-secret-cookie'), false);
    assert.equal(run.stdout.includes('super-secret-token'), false);
    assert.equal(run.stderr.includes('super-secret-cookie'), false);
    assert.equal(run.stderr.includes('super-secret-token'), false);
  }
  assert.equal(server.requests[0].headers.cookie, cookie);
  assert.equal(server.requests[1].headers.cookie, undefined, '/connect 请求不携带旧 cookie');
  assert.equal(server.requests[2].headers.cookie, 'dsh-auth-owner=ck-from-token');
});
