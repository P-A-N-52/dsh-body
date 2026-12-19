import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import {
  createUpdaterClient,
  normalizeWebUrl,
  validateCredentialValue,
} from '../src/updater-client.js';

function jsonResponse(value) {
  return JSON.stringify(value);
}

test('normalizeWebUrl accepts http(s) base URLs and rejects userinfo/query/hash/controls', () => {
  assert.deepEqual(normalizeWebUrl('http://127.0.0.1:8080'), { ok: true, url: 'http://127.0.0.1:8080' });
  assert.deepEqual(normalizeWebUrl('https://dsh.example/web/'), { ok: true, url: 'https://dsh.example/web' });
  for (const bad of [
    '',
    '   ',
    '127.0.0.1:8080',
    'ftp://127.0.0.1',
    'http://user:pass@127.0.0.1:8080',
    'http://@127.0.0.1:8080',
    'http://127.0.0.1:8080/?token=secret',
    'http://127.0.0.1:8080/#frag',
    'http://127.0.0.1:8080/a?token=secret',
    'http://127.0.0.1:8080\n',
    'http://127.0.0.1:8080\\evil',
  ]) {
    const result = normalizeWebUrl(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(typeof result.error, 'string');
    if (typeof bad === 'string' && bad.includes('secret')) {
      assert.equal(result.error.includes('secret'), false, '错误消息不得回显误写的凭据');
    }
  }
});

test('validateCredentialValue rejects empty/control values without echoing value', () => {
  assert.deepEqual(validateCredentialValue('  abc  '), { ok: true, value: 'abc' });
  assert.equal(validateCredentialValue('').ok, false);
  assert.equal(validateCredentialValue(undefined).ok, false);
  const bad = validateCredentialValue('abc\r\nX-Injected: 1');
  assert.equal(bad.ok, false);
  assert.equal(bad.error.includes('X-Injected'), false);
});

test('token auth exchanges /connect cookie and calls RPC with envelope and Cookie header', async () => {
  const requests = [];
  let rpcEnvelope = null;
  const transport = async (request) => {
    requests.push(request);
    if (request.url.startsWith('http://127.0.0.1:9999/connect?')) {
      return {
        status: 302,
        headers: {
          location: '/',
          'set-cookie': [
            'dsh-auth-session=abc123; Path=/; HttpOnly',
            'unrelated=no; Path=/',
            'dsh-auth-extra=two; Max-Age=60',
          ],
        },
        body: '',
      };
    }
    if (request.url === 'http://127.0.0.1:9999/dsh-body-updater/status') {
      rpcEnvelope = JSON.parse(request.body);
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: jsonResponse({
          type: 'server-response',
          rpcId: rpcEnvelope.rpcId,
          result: { ok: true, value: { running: { loaded: true } } },
        }),
      };
    }
    throw new Error(`unexpected request ${request.url}`);
  };
  const client = createUpdaterClient({
    baseUrl: 'http://127.0.0.1:9999',
    token: 'tok/en+value',
    transport,
  });
  const result = await client.call('status', {});
  assert.deepEqual(result, { ok: true, value: { running: { loaded: true } } });
  assert.equal(requests.length, 2);
  const connect = requests[0];
  assert.equal(connect.method, 'GET');
  assert.equal(connect.url, 'http://127.0.0.1:9999/connect?token=tok%2Fen%2Bvalue&interactions=none');
  assert.equal(connect.headers.host, '127.0.0.1:9999');
  assert.equal(connect.headers.cookie, undefined);
  const rpc = requests[1];
  assert.equal(rpc.method, 'POST');
  assert.equal(rpc.url, 'http://127.0.0.1:9999/dsh-body-updater/status');
  assert.equal(rpc.headers['content-type'], 'application/json');
  assert.equal(rpc.headers.cookie, 'dsh-auth-session=abc123; dsh-auth-extra=two');
  assert.deepEqual(rpcEnvelope, {
    type: 'client-request',
    rpcId: rpcEnvelope.rpcId,
    method: 'status',
    payload: {},
  });
  assert.match(rpcEnvelope.rpcId, /^[0-9a-f-]{36}$/u);
});

test('/connect 401/403 or no dsh-auth cookie fails with exitCode 1', async () => {
  for (const scenario of [
    { status: 401, headers: {} },
    { status: 403, headers: { 'set-cookie': ['dsh-auth-a=1; Path=/'] } },
    { status: 302, headers: {} },
    { status: 302, headers: { 'set-cookie': ['other=1; Path=/'] } },
  ]) {
    let calls = 0;
    const client = createUpdaterClient({
      baseUrl: 'http://127.0.0.1:8888',
      token: 'launch-token',
      transport: async () => {
        calls += 1;
        return { status: scenario.status, headers: scenario.headers, body: '' };
      },
    });
    const result = await client.call('status', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'updater-auth-failed');
    assert.equal(result.error.exitCode, 1);
    assert.match(result.error.message, /401|403|鉴权|cookie/u);
    assert.equal(calls, 1, '鉴权失败不得继续调用 RPC');
  }
});

test('explicit cookie bypasses /connect and is sent directly', async () => {
  const requests = [];
  const transport = async (request) => {
    requests.push(request);
    const envelope = JSON.parse(request.body);
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        type: 'server-response',
        rpcId: envelope.rpcId,
        result: { ok: true, value: { ok: true } },
      }),
    };
  };
  const client = createUpdaterClient({
    baseUrl: 'https://dsh.example',
    cookie: 'dsh-auth-owner=ready',
    token: 'should-not-be-used',
    transport,
  });
  const result = await client.call('preflight', { bundleId: 'b1', allowBackfill: false });
  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://dsh.example/dsh-body-updater/preflight');
  assert.equal(requests[0].headers.cookie, 'dsh-auth-owner=ready');
  assert.equal(requests[0].headers.host, 'dsh.example');
  assert.deepEqual(JSON.parse(requests[0].body).payload, { bundleId: 'b1', allowBackfill: false });
});

test('transport errors are structured and redact the launch token', async () => {
  const client = createUpdaterClient({
    baseUrl: 'http://127.0.0.1:7777',
    token: 'super-secret-token',
    transport: async (request) => {
      throw new Error(`connect failed for ${request.url}`);
    },
  });
  const result = await client.call('status', {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'updater-request-failed');
  assert.equal(result.error.exitCode, 1);
  assert.equal(result.error.message.includes('super-secret-token'), false);
  assert.match(result.error.message, /\*\*\*/u);
});

test('RPC non-200 and result.ok !== true surface structured errors', async () => {
  for (const status of [401, 403, 404]) {
    const client = createUpdaterClient({
      baseUrl: 'http://127.0.0.1:7000',
      cookie: 'dsh-auth-owner=ok',
      transport: async () => ({ status, headers: {}, body: `denied\x1b[31m ${status}` }),
    });
    const result = await client.call('status', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, `updater-http-${status}`);
    assert.equal(result.error.exitCode, 1);
    assert.match(result.error.message, new RegExp(String(status), 'u'));
    assert.equal(result.error.message.includes('\x1b'), false);
  }

  const rpcFail = createUpdaterClient({
    baseUrl: 'http://127.0.0.1:7000',
    cookie: 'dsh-auth-owner=ok',
    transport: async (request) => {
      const envelope = JSON.parse(request.body);
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          type: 'server-response',
          rpcId: envelope.rpcId,
          result: {
            ok: false,
            error: {
              code: 'dsh-body-updater/forbidden',
              message: 'Owner principal is required',
              details: { reason: 'peer' },
            },
          },
        }),
      };
    },
  });
  const failed = await rpcFail.call('status', {});
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'dsh-body-updater/forbidden');
  assert.equal(failed.error.message, 'Owner principal is required');
  assert.deepEqual(failed.error.details, { reason: 'peer' });
  assert.equal(failed.error.exitCode, 1);
});

test('malformed or rpcId-mismatched responses are rejected', async () => {
  const bodies = [
    'not json',
    JSON.stringify({ type: 'server-response', rpcId: 'other', result: { ok: true, value: 1 } }),
    JSON.stringify({ type: 'client-request', rpcId: 'x', result: { ok: true } }),
    JSON.stringify({ type: 'server-response' }),
  ];
  for (const body of bodies) {
    const client = createUpdaterClient({
      baseUrl: 'http://127.0.0.1:7000',
      cookie: 'dsh-auth-owner=ok',
      transport: async () => ({ status: 200, headers: {}, body }),
    });
    const result = await client.call('status', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'updater-invalid-response');
    assert.equal(result.error.exitCode, 1);
  }
});

test('fetchImpl injection receives redirect manual and cookie headers', async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, options });
    if (url.includes('/connect?')) {
      return {
        status: 302,
        headers: { getSetCookie: () => ['dsh-auth-token=from-fetch; Path=/'] },
        body: '',
        async text() {
          return '';
        },
      };
    }
    const envelope = JSON.parse(options.body);
    return {
      status: 200,
      headers: {},
      async text() {
        return JSON.stringify({
          type: 'server-response',
          rpcId: envelope.rpcId,
          result: { ok: true, value: { imported: true } },
        });
      },
    };
  };
  const client = createUpdaterClient({
    baseUrl: 'http://127.0.0.1:6000',
    token: 'fetch-token',
    fetchImpl,
  });
  const result = await client.call('importBaseline', { opId: 'op-1' });
  assert.deepEqual(result, { ok: true, value: { imported: true } });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].options.redirect, 'manual');
  assert.equal(seen[1].options.redirect, 'manual');
  assert.equal(seen[0].options.method, 'GET');
  assert.equal(seen[1].options.method, 'POST');
  assert.equal(seen[1].options.headers.cookie, 'dsh-auth-token=from-fetch');
  assert.equal(seen[1].options.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[1].options.body).payload, { opId: 'op-1' });
});

test('default node:http transport does not follow 302 and sends explicit Host/Cookie headers', async (t) => {
  const seen = [];
  let rpcIdSeen = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.method === 'GET' && req.url.startsWith('/connect?')) {
        res.writeHead(302, {
          location: '/somewhere-else',
          'set-cookie': ['dsh-auth-session=loopback; Path=/; HttpOnly'],
        });
        res.end('redirecting');
        return;
      }
      if (req.method === 'POST' && req.url === '/dsh-body-updater/preflight') {
        rpcIdSeen = JSON.parse(body).rpcId;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          type: 'server-response',
          rpcId: rpcIdSeen,
          result: { ok: true, value: { ok: true, blockers: [] } },
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const client = createUpdaterClient({ baseUrl, token: 'loop-token' });
  const result = await client.call('preflight', { bundleId: 'b-loop', allowBackfill: true });
  assert.deepEqual(result, { ok: true, value: { ok: true, blockers: [] } });
  assert.equal(seen.length, 2, '302 不得被跟随');
  assert.deepEqual(seen.map((entry) => `${entry.method} ${entry.url}`), [
    `GET /connect?token=loop-token&interactions=none`,
    'POST /dsh-body-updater/preflight',
  ]);
  assert.equal(seen[0].headers.host, `127.0.0.1:${port}`);
  assert.equal(seen[1].headers.host, `127.0.0.1:${port}`);
  assert.equal(seen[1].headers.cookie, 'dsh-auth-session=loopback');
  assert.equal(seen[1].headers['content-type'], 'application/json');
  const envelope = JSON.parse(seen[1].body);
  assert.equal(envelope.type, 'client-request');
  assert.equal(envelope.method, 'preflight');
  assert.equal(envelope.rpcId, rpcIdSeen);
  assert.deepEqual(envelope.payload, { bundleId: 'b-loop', allowBackfill: true });
});

test('unknown endpoint and invalid payload are usage errors without contacting transport', async () => {
  let calls = 0;
  const client = createUpdaterClient({
    baseUrl: 'http://127.0.0.1:5000',
    cookie: 'dsh-auth-owner=ok',
    transport: async () => {
      calls += 1;
      return { status: 200, headers: {}, body: '{}' };
    },
  });
  const unknown = await client.call('bogus', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'updater-unknown-endpoint');
  assert.equal(unknown.error.exitCode, 2);
  const badPayload = await client.call('status', 'not-object');
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.error.code, 'updater-bad-request');
  assert.equal(badPayload.error.exitCode, 2);
  assert.equal(calls, 0);
});

test('createUpdaterClient rejects invalid baseUrl or credential control characters', () => {
  assert.throws(() => createUpdaterClient({ baseUrl: 'relative' }), /baseUrl|URL|http/);
  assert.throws(
    () => createUpdaterClient({ baseUrl: 'http://127.0.0.1:1', cookie: 'a=b\r\nX: y' }),
    /cookie/,
  );
});
