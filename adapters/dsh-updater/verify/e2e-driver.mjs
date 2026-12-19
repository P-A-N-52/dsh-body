#!/usr/bin/env node
/**
 * dsh-updater 隔离容器内端到端驱动器（Node ESM，零第三方依赖）。
 *
 * 在全新 HOME/DSH_HOME 下用真实 `dsh plugin` 装配 profile，启动真实 `dsh web --no-open`，
 * 通过 `dsh body plugin` CLI、回环 Gateway 与 owner-only RPC 实测 E01~E11。
 * 凭据只在内存中使用；结果 JSON 只写结构化检查项与合成证据，不写原始 web 日志。
 */

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const COMMIT_V1 = '1111111111111111111111111111111111111111';
const COMMIT_V2 = '2222222222222222222222222222222222222222';
const COMMIT_FAIL = '3333333333333333333333333333333333333333';
const COMMIT_BAD_SYNTAX = '4444444444444444444444444444444444444444';
const COMMIT_UNSET = '5555555555555555555555555555555555555555';

const THERMAL_PARAM_REF = 'organs/human-organs/brain/thermoregulation.parameters.json';
const PROBE_PARAM_REF = 'organs/human-organs/e2e-probe/probe.parameters.json';
const PROBE_SCRIPT_REF = 'organs/human-organs/e2e-probe/probe.ts';
const RESPONSE_PARAM_REF = 'organs/human-organs/sexual-response/response.parameters.json';
const RESPONSE_SCRIPT_REF = 'organs/human-organs/sexual-response/response.ts';

const EXPECTED_DLC_LINKS = [
  ['plugins/dsh-body/body-modules-nsfw.json', '../dsh-body-nsfw/body-modules-nsfw.json'],
  ['plugins/dsh-body/organs/human-organs/sexual-response', '../../../dsh-body-nsfw/organs/human-organs/sexual-response'],
  ['plugins/dsh-body-nsfw/lib', '../dsh-body/lib'],
  ['plugins/dsh-body-nsfw/json-safe.js', '../dsh-body/json-safe.js'],
];

function parseArgs(argv) {
  const out = {
    workdir: '/tmp/e2e',
    results: '/tmp/e2e/results.json',
    source: '/tmp/app',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--workdir') out.workdir = resolve(argv[++index] ?? out.workdir);
    else if (arg === '--results') out.results = resolve(argv[++index] ?? out.results);
    else if (arg === '--source') out.source = resolve(argv[++index] ?? out.source);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const env = process.env;
const HOME = env.HOME;
const DSH_HOME = env.DSH_HOME;
if (!HOME || !DSH_HOME) throw new Error('HOME and DSH_HOME must be set');
if (isAbsolute(args.source) !== true) throw new Error('source must be absolute');

const APP = args.source;
const WORK = args.workdir;
const RESULTS_PATH = args.results;
const SOURCES = join(WORK, 'sources');
const EVIDENCE = join(WORK, 'evidence');
const PLUGIN_DIR = join(DSH_HOME, 'plugins', 'dsh-body');
const DLC_DIR = join(DSH_HOME, 'plugins', 'dsh-body-nsfw');
const UPDATER_HOME = join(DSH_HOME, 'dsh-body-updater');
const MAIN_STATE = join(DSH_HOME, 'dsh-body', 'body-state.json');
const BETA_STATE = join(DSH_HOME, 'dsh-body', 'bodies', 'beta', 'body-state.json');
const BODIES_JSON = join(DSH_HOME, 'dsh-body', 'bodies.json');
const PROFILE_WEB = join(DSH_HOME, 'profiles', 'web');
const PROFILE_BODY = join(DSH_HOME, 'profiles', 'body');
const BYSTANDER_FILE = join(WORK, 'bystander-boots.json');
const FREEZE_CONTROL = join(WORK, 'freeze-control.json');
const FREEZE_ACK = join(WORK, 'freeze-ack.json');
const BYSTANDER_SOURCE = join(SOURCES, 'bystander-probe');
const FREEZE_HOOK_SOURCE = join(SOURCES, 'freeze-hook');

const secretValues = new Set();

function addSecret(value) {
  if (typeof value !== 'string' || value.length < 4) return;
  secretValues.add(value);
  const encoded = encodeURIComponent(value);
  if (encoded !== value) secretValues.add(encoded);
}

function redactString(input) {
  let text = String(input ?? '');
  const ordered = [...secretValues].sort((left, right) => right.length - left.length);
  for (const secret of ordered) {
    if (secret) text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

function sanitizeValue(value) {
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) out[key] = sanitizeValue(entry);
    return out;
  }
  return value;
}

function errorMessage(error) {
  if (error instanceof Error) {
    const parts = [];
    let current = error;
    const seen = new Set();
    while (current && !seen.has(current)) {
      seen.add(current);
      if (current.message) parts.push(String(current.message));
      current = current.cause;
    }
    return redactString(parts.join(': ') || error.name);
  }
  return redactString(String(error));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label}: expected ${preview(expected)}, got ${preview(actual)}`);
  }
}

function assertNotEqual(actual, expected, label) {
  if (isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label}: expected a value different from ${preview(expected)}`);
  }
}

function preview(value, limit = 800) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  text = redactString(text ?? String(value));
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sha256Text(text) {
  return sha256Buffer(Buffer.from(text, 'utf8'));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function childEnv() {
  return {
    ...env,
    HOME,
    DSH_HOME,
    TMPDIR: join(WORK, 'tmp'),
  };
}

function runProcess(command, commandArgs, {
  cwd = WORK,
  env: processEnv = childEnv(),
  timeoutMs = 30_000,
} = {}) {
  return new Promise((resolvePromise, reject) => {
    const startedAt = Date.now();
    let child;
    try {
      child = spawn(command, commandArgs, {
        cwd,
        env: processEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    const limit = 4 * 1024 * 1024;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= limit) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= limit) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`Failed to start ${command}: ${errorMessage(error)}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({
        code,
        signal,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

function parseJsonOutput(result, label) {
  const trimmed = String(result.stdout ?? '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(trimmed.slice(first, last + 1));
      } catch { /* fall through */ }
    }
  }
  const errTail = redactString(String(result.stderr ?? '').trim()).slice(0, 400);
  const outTail = redactString(trimmed).slice(0, 400);
  throw new Error(`${label}: stdout 不是合法 JSON（rc=${result.code} signal=${result.signal} stderr=${errTail || '(empty)'} stdout=${outTail || '(empty)'}）`);
}

function parseJsonIfAny(result) {
  try {
    return parseJsonOutput(result, 'json');
  } catch {
    return null;
  }
}

async function runDsh(dshArgs, { timeoutMs = 30_000 } = {}) {
  return runProcess('dsh', dshArgs, { cwd: WORK, env: childEnv(), timeoutMs });
}

async function runNodeScript(script, scriptArgs = [], { timeoutMs = 30_000, extraEnv = {} } = {}) {
  return runProcess(process.execPath, [script, ...scriptArgs], {
    cwd: WORK,
    env: { ...childEnv(), ...extraEnv },
    timeoutMs,
  });
}

function httpRequest({
  url,
  method = 'GET',
  headers = {},
  body = null,
  timeoutMs = 5_000,
}) {
  return new Promise((resolvePromise, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = target.protocol === 'https:' ? https : http;
    const requestHeaders = { ...headers, host: target.host };
    const payload = body === null || body === undefined
      ? null
      : (Buffer.isBuffer(body) ? body : (typeof body === 'string' ? body : JSON.stringify(body)));
    if (payload !== null && !Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-length')) {
      requestHeaders['content-length'] = String(Buffer.byteLength(payload));
    }
    const req = transport.request({
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method,
      headers: requestHeaders,
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const bodyBuffer = Buffer.concat(chunks);
        const bodyText = bodyBuffer.toString('utf8');
        let json = null;
        try { json = JSON.parse(bodyText); } catch { /* non-JSON */ }
        resolvePromise({
          status: res.statusCode,
          headers: res.headers,
          bodyText,
          json,
        });
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function getHealth(port) {
  const response = await httpRequest({
    url: `http://127.0.0.1:${port}/health`,
    method: 'GET',
    timeoutMs: 3000,
  });
  return response;
}

async function getState(port) {
  return httpRequest({
    url: `http://127.0.0.1:${port}/state`,
    method: 'GET',
    timeoutMs: 3000,
  });
}

async function getGatewayAction(port, id) {
  return httpRequest({
    url: `http://127.0.0.1:${port}/actions/${encodeURIComponent(id)}`,
    method: 'GET',
    timeoutMs: 3000,
  });
}

async function postGateway(port, pathname, body = {}) {
  return httpRequest({
    url: `http://127.0.0.1:${port}${pathname}`,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    timeoutMs: 10_000,
  });
}

function bodyOfStatus(status, bodyId) {
  const bodies = Array.isArray(status?.running?.bodies) ? status.running.bodies : [];
  return bodies.find((entry) => (entry?.bodyId ?? entry?.id) === bodyId) ?? null;
}

function runningCommit(status) {
  return status?.running?.buildInfo?.gitCommit ?? null;
}

function installedCommit(status) {
  const installed = status?.installed ?? {};
  return installed.gitCommit
    ?? installed.buildInfo?.gitCommit
    ?? installed.installedBuildInfo?.gitCommit
    ?? null;
}

function countFrozenKeys(parameterFiles) {
  let count = 0;
  for (const values of Object.values(parameterFiles ?? {})) {
    if (values && typeof values === 'object' && !Array.isArray(values)) count += Object.keys(values).length;
  }
  return count;
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function writeBystanderPlugin() {
  mkdirSync(BYSTANDER_SOURCE, { recursive: true });
  writeJson(join(BYSTANDER_SOURCE, 'package.json'), {
    name: 'bystander-probe',
    version: '0.0.1',
    private: true,
    type: 'module',
    main: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  });
  writeText(join(BYSTANDER_SOURCE, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: bystander-probe',
    '      name: bystander-probe',
    '',
  ].join('\n'));
  writeText(join(BYSTANDER_SOURCE, 'index.js'), `
import { appendFileSync } from 'node:fs';
export const name = 'bystander-probe';
export function apply() {
  appendFileSync(${JSON.stringify(BYSTANDER_FILE)}, JSON.stringify({ pid: process.pid, at: Date.now() }) + '\\n');
}
`);
}

function writeFreezeHookPlugin() {
  mkdirSync(FREEZE_HOOK_SOURCE, { recursive: true });
  writeJson(join(FREEZE_HOOK_SOURCE, 'package.json'), {
    name: 'e2e-freeze-hook',
    version: '0.0.1',
    private: true,
    type: 'module',
    main: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  });
  writeText(join(FREEZE_HOOK_SOURCE, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: e2e-freeze-hook',
    '      name: e2e-freeze-hook',
    '',
  ].join('\n'));
  writeText(join(FREEZE_HOOK_SOURCE, 'index.js'), `
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
export const name = 'e2e-freeze-hook';
export function apply(ctx) {
  const controlPath = ${JSON.stringify(FREEZE_CONTROL)};
  const ackPath = ${JSON.stringify(FREEZE_ACK)};
  let busy = false;
  let lastId = null;
  function writeAck(value) {
    const tmp = ackPath + '.tmp';
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, ackPath);
  }
  const timer = setInterval(async () => {
    if (busy || !existsSync(controlPath)) return;
    let message;
    try {
      message = JSON.parse(readFileSync(controlPath, 'utf8'));
    } catch {
      return;
    }
    if (!message || typeof message.id !== 'string' || message.id === lastId) return;
    lastId = message.id;
    busy = true;
    try {
      const probes = globalThis[Symbol.for('dsh-body.runtimeProbes')];
      const probe = probes instanceof Map
        ? [...probes.values()].find((value) => value && typeof value.freezeWrites === 'function')
        : null;
      if (!probe) {
        writeAck({ id: message.id, ok: false, error: 'runtime-probe-missing', at: Date.now() });
        return;
      }
      if (message.action === 'freeze') {
        await probe.freezeWrites(message.reason || 'E06 write freeze probe');
        const frozen = typeof probe.isWriteFrozen === 'function' ? probe.isWriteFrozen() === true : null;
        writeAck({
          id: message.id,
          ok: frozen === true,
          writeFrozen: frozen,
          generationId: probe.generationId ?? null,
          at: Date.now(),
        });
      } else if (message.action === 'unfreeze') {
        await probe.unfreezeWrites();
        const frozen = typeof probe.isWriteFrozen === 'function' ? probe.isWriteFrozen() === true : null;
        writeAck({
          id: message.id,
          ok: frozen === false,
          writeFrozen: frozen,
          generationId: probe.generationId ?? null,
          at: Date.now(),
        });
      } else {
        writeAck({ id: message.id, ok: false, error: 'unknown-action', at: Date.now() });
      }
    } catch (error) {
      writeAck({ id: message.id, ok: false, error: String(error instanceof Error ? error.message : error), at: Date.now() });
    } finally {
      busy = false;
    }
  }, 20);
  timer.unref?.();
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => clearInterval(timer));
}
`);
}

function copyTreePreserve(source, target) {
  const st = lstatSync(source);
  if (st.isSymbolicLink()) {
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(readlinkSync(source), target);
    return;
  }
  if (st.isDirectory()) {
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(source).sort()) {
      copyTreePreserve(join(source, name), join(target, name));
    }
    return;
  }
  if (st.isFile()) {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    return;
  }
  throw new Error(`Unsupported fixture file type at ${source}`);
}

function copyBaseRuntime(dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const files = [
    'package.json',
    'index.js',
    'gateway.js',
    'multibody.js',
    'json-safe.js',
    'action-translator.js',
    'notifications.js',
    'tools.js',
    'cordis.patch.yml',
    'openclaw.plugin.json',
  ];
  for (const name of files) copyFileSync(join(APP, name), join(dest, name));
  for (const dir of ['gateway', 'lib']) {
    cpSync(join(APP, dir), join(dest, dir), { recursive: true });
  }
  mkdirSync(join(dest, 'organs', 'body-inputs'), { recursive: true });
  copyFileSync(
    join(APP, 'organs', 'body-inputs', 'climate-state.js'),
    join(dest, 'organs', 'body-inputs', 'climate-state.js'),
  );
  mkdirSync(join(dest, 'organs', 'human-organs', 'brain'), { recursive: true });
  copyFileSync(
    join(APP, 'organs', 'human-organs', 'brain', 'thermoregulation.parameters.json'),
    join(dest, 'organs', 'human-organs', 'brain', 'thermoregulation.parameters.json'),
  );
}

function probeParameters(variant) {
  const parameters = [
    { id: 'e2eProbe.offset', value: 1.5, status: 'design', unit: '1', note: 'synthetic E2E probe offset' },
    { id: 'e2eProbe.gain', value: 2, status: 'design', unit: '1', note: 'synthetic E2E probe gain' },
  ];
  if (variant === 'v2') {
    parameters.push(
      { id: 'e2eProbe.newAlpha', value: 3.25, status: 'design', unit: '1', note: 'E04/E07 synthetic new design parameter' },
      { id: 'e2eProbe.newBeta', value: 4.5, status: 'design', unit: '1', note: 'E04/E07 synthetic new design parameter' },
    );
  } else if (variant === 'v2-unset') {
    parameters.push({
      id: 'e2eProbe.unsetField',
      value: null,
      status: 'unset',
      unit: '1',
      note: 'E05 synthetic unset parameter',
    });
  }
  return { schemaVersion: 1, owner: 'e2eProbe', parameters };
}

function probeModuleSource({ revision = 'v1', version = 'v1', syntaxError = false } = {}) {
  if (syntaxError) {
    return `
import { loadParameters } from '../../../lib/parameters.js';
const params = loadParameters(new URL('./probe.parameters.json', import.meta.url));
export const id = 'e2eProbe';
export const broken = ;
export const initialState = {};
export const fields = {};
export function heartbeat() {}
`;
  }
  const isV2 = version === 'v2';
  const newParams = isV2
    ? `
const newAlpha = getRequiredNumber(params, 'e2eProbe.newAlpha');
const newBeta = getRequiredNumber(params, 'e2eProbe.newBeta');
`
    : '';
  const initialExtra = isV2
    ? '  alphaValue: newAlpha,\n  betaValue: newBeta,\n'
    : '  alphaValue: 0,\n  betaValue: 0,\n';
  const writeExtra = isV2
    ? '    alphaValue: newAlpha,\n    betaValue: newBeta,\n'
    : '    alphaValue: prev.alphaValue ?? 0,\n    betaValue: prev.betaValue ?? 0,\n';
  return `
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

export function getRequiredNumber(parameters, id) {
  const value = requireParameter(parameters, id);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Parameter ' + id + ' must be a finite number');
  }
  return value;
}

const params = loadParameters(new URL('./probe.parameters.json', import.meta.url));
const offset = getRequiredNumber(params, 'e2eProbe.offset');
const gain = getRequiredNumber(params, 'e2eProbe.gain');
${newParams}
export const id = 'e2eProbe';
export const actionTypes = ['e2e_probe_pulse'];
export const initialState = {
  rounds: [],
  applied: [],
  revision: ${JSON.stringify(revision)},
  offset: offset,
  gain: gain,
${initialExtra}  lastSimulatedSeconds: 0,
};
export const fields = {};

export function heartbeat(io) {
  const prev = io.read('e2eProbe') ?? {};
  const actions = Array.isArray(io.actions) ? io.actions : [];
  const actionIds = actions.map((action) => action.id);
  const rounds = [...(prev.rounds ?? []), { t: io.simulatedSeconds, ids: actionIds }];
  const applied = [...(prev.applied ?? []), ...actionIds];
  io.write({
    ...prev,
    rounds,
    applied,
    revision: ${JSON.stringify(revision)},
    offset: offset,
    gain: gain,
${writeExtra}    lastSimulatedSeconds: io.simulatedSeconds,
  });
}
`;
}

function responseModuleSource() {
  return `
import { loadParameters, requireParameter } from '../../../lib/parameters.js';

const params = loadParameters(new URL('./response.parameters.json', import.meta.url));
const scale = requireParameter(params, 'sexualResponse.e2eScale');

export const id = 'sexualResponse';
export const actionTypes = [];
export const initialState = {
  ticks: 0,
  lastSimulatedSeconds: 0,
  scale: typeof scale === 'number' && Number.isFinite(scale) ? scale : 0,
};
export const fields = {};

export function heartbeat(io) {
  const prev = io.read('sexualResponse') ?? {};
  io.write({
    ticks: (prev.ticks ?? 0) + 1,
    lastSimulatedSeconds: io.simulatedSeconds,
    scale: prev.scale ?? (typeof scale === 'number' && Number.isFinite(scale) ? scale : 0),
  });
}
`;
}

function responseParameters() {
  return {
    schemaVersion: 1,
    owner: 'sexualResponse',
    parameters: [
      { id: 'sexualResponse.e2eScale', value: 1.25, status: 'design', unit: '1', note: 'synthetic DLC scale fixture' },
    ],
  };
}

function makeSourceVariant(name, options = {}) {
  const dest = join(SOURCES, name);
  copyBaseRuntime(dest);
  const probeDir = join(dest, 'organs', 'human-organs', 'e2e-probe');
  mkdirSync(probeDir, { recursive: true });
  writeJson(
    join(probeDir, 'probe.parameters.json'),
    probeParameters(options.parameters ?? options.version ?? 'v1'),
  );
  writeText(
    join(probeDir, 'probe.ts'),
    probeModuleSource(options),
  );
  if (options.activateFail === true) {
    const indexPath = join(dest, 'index.js');
    const source = readFileSync(indexPath, 'utf8');
    const needle = 'export async function apply(ctx, config = {}) {\n  return applyDshBodyPlugin(ctx, config);\n}';
    assert(source.includes(needle), 'E10 fixture could not locate index.js apply entry');
    writeText(
      indexPath,
      source.replace(
        needle,
        "export async function apply(ctx, config = {}) {\n  throw new Error('E10 injected activation failure in real DSH host');\n  return applyDshBodyPlugin(ctx, config);\n}",
      ),
    );
  }
  return dest;
}

async function stageBundle(sourceDir, bundleId, gitCommit, packageVersion = '0.2.0') {
  const result = await runProcess(process.execPath, [
    join(APP, 'adapters', 'dsh-updater', 'bin', 'stage-bundle.mjs'),
    '--source', sourceDir,
    '--dsh-home', DSH_HOME,
    '--bundle-id', bundleId,
    '--git-commit', gitCommit,
    '--package-version', packageVersion,
    '--json',
  ], { cwd: WORK, env: childEnv(), timeoutMs: 60_000 });
  assert(!result.timedOut, `stage-bundle ${bundleId} timed out`);
  assertEqual(result.code, 0, `stage-bundle ${bundleId} exit code (stderr=${redactString(result.stderr).slice(0, 300)})`);
  const parsed = parseJsonOutput(result, `stage-bundle ${bundleId}`);
  assert(parsed.ok === true && parsed.bundleId === bundleId, `stage-bundle ${bundleId} result invalid: ${preview(parsed)}`);
  return parsed;
}

function writeDlcFixture() {
  rmSync(DLC_DIR, { recursive: true, force: true });
  const responseDir = join(DLC_DIR, 'organs', 'human-organs', 'sexual-response');
  mkdirSync(responseDir, { recursive: true });
  writeText(join(responseDir, 'response.ts'), responseModuleSource());
  writeJson(join(responseDir, 'response.parameters.json'), responseParameters());
  writeJson(join(DLC_DIR, 'body-modules-nsfw.json'), {
    schemaVersion: 1,
    startupScripts: [],
    scripts: ['./organs/human-organs/sexual-response/response.ts'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 5000,
  });
  symlinkSync('../dsh-body/lib', join(DLC_DIR, 'lib'));
  symlinkSync('../dsh-body/json-safe.js', join(DLC_DIR, 'json-safe.js'));
}

function deployBaseline(bundleDir) {
  rmSync(PLUGIN_DIR, { recursive: true, force: true });
  mkdirSync(dirname(PLUGIN_DIR), { recursive: true });
  cpSync(bundleDir, PLUGIN_DIR, { recursive: true });
  writeDlcFixture();
  mkdirSync(join(PLUGIN_DIR, 'organs', 'human-organs'), { recursive: true });
  symlinkSync('../dsh-body-nsfw/body-modules-nsfw.json', join(PLUGIN_DIR, 'body-modules-nsfw.json'));
  symlinkSync(
    '../../../dsh-body-nsfw/organs/human-organs/sexual-response',
    join(PLUGIN_DIR, 'organs', 'human-organs', 'sexual-response'),
  );
  const st = lstatSync(PLUGIN_DIR);
  assert(st.isDirectory() && !st.isSymbolicLink(), 'baseline plugin install must be a real directory before first boot');
}

async function addPlugin(profile, sourceDir) {
  const result = await runDsh(['plugin', '--profile', profile, 'add', sourceDir], { timeoutMs: 120_000 });
  assert(!result.timedOut, `dsh plugin --profile ${profile} add timed out`);
  assertEqual(
    result.code,
    0,
    `dsh plugin --profile ${profile} add ${basename(sourceDir)} failed: ${redactString(result.stderr || result.stdout).slice(-500)}`,
  );
  return result;
}

function ensureWebProfileLink() {
  const linkPath = join(PROFILE_WEB, 'node_modules', 'dsh-body');
  const st = lstatSync(linkPath);
  const expected = '../../../plugins/dsh-body';
  if (!st.isSymbolicLink()) throw new Error('web profile node_modules/dsh-body 不是符号链接');
  const current = readlinkSync(linkPath);
  if (current !== expected) {
    assert(
      realpathSync(linkPath) === realpathSync(PLUGIN_DIR),
      `web profile node_modules/dsh-body 指向 ${current}，与安装目录不一致`,
    );
    rmSync(linkPath, { force: true });
    symlinkSync(expected, linkPath);
  }
  assertEqual(readlinkSync(linkPath), expected, 'web profile node_modules/dsh-body target');
}

async function createFixtureBody(creationPath, statePath, parameters) {
  const script = `
import { createBody } from ${JSON.stringify(pathToFileURL(join(PLUGIN_DIR, 'gateway', 'creation.js')).href)};
const result = await createBody({
  creationPath: process.env.E2E_CREATION,
  statePath: process.env.E2E_STATE,
  now: Date.now,
});
console.log(JSON.stringify(result));
`;
  const relativeToPlugin = (rel) => {
    const target = join(PLUGIN_DIR, ...rel.split('/'));
    return relative(dirname(creationPath), target).split(sep).join('/');
  };
  writeJson(creationPath, {
    schemaVersion: 1,
    scripts: [relativeToPlugin(PROBE_SCRIPT_REF), relativeToPlugin(RESPONSE_SCRIPT_REF)],
    startupScripts: [],
    catchUpMinutes: 0,
    scriptTimeoutMs: 5000,
    profile: { weightKg: 75, heightCm: 170 },
    ...(parameters === undefined ? {} : { parameters }),
    nsfwSexual: true,
    nsfwLactation: false,
  });
  mkdirSync(dirname(statePath), { recursive: true });
  const scriptPath = join(EVIDENCE, `create-${basename(statePath, '.json')}.mjs`);
  writeText(scriptPath, script);
  const result = await runProcess(process.execPath, [scriptPath], {
    cwd: WORK,
    env: {
      ...childEnv(),
      E2E_CREATION: creationPath,
      E2E_STATE: statePath,
    },
    timeoutMs: 60_000,
  });
  assert(!result.timedOut, `createBody ${basename(statePath)} timed out`);
  assertEqual(
    result.code,
    0,
    `createBody ${basename(statePath)} failed: ${redactString(result.stderr || result.stdout).slice(-800)}`,
  );
  return parseJsonOutput(result, `createBody ${basename(statePath)}`);
}

function verifyDlcLinks() {
  return EXPECTED_DLC_LINKS.map(([rel, expected]) => {
    const path = join(DSH_HOME, ...rel.split('/'));
    let actual = null;
    let isSymlink = false;
    let exists = false;
    let targetExists = false;
    try {
      const st = lstatSync(path);
      exists = true;
      isSymlink = st.isSymbolicLink();
      if (isSymlink) actual = readlinkSync(path);
    } catch { /* missing */ }
    if (exists && isSymlink) {
      try { statSync(path); targetExists = true; } catch { targetExists = false; }
    }
    return { rel, expected, actual, isSymlink, targetExists, valid: isSymlink && actual === expected && targetExists };
  });
}

function treeSnapshot(root) {
  const out = {};
  function visit(current, rel) {
    const st = lstatSync(current);
    if (st.isSymbolicLink()) {
      out[rel || '.'] = { type: 'symlink', target: readlinkSync(current) };
      return;
    }
    if (st.isDirectory()) {
      if (rel) out[rel] = { type: 'dir', mode: st.mode & 0o777 };
      for (const name of readdirSync(current).sort()) {
        visit(join(current, name), rel ? `${rel}/${name}` : name);
      }
      return;
    }
    if (st.isFile()) {
      const bytes = readFileSync(current);
      out[rel] = {
        type: 'file',
        mode: st.mode & 0o777,
        size: bytes.length,
        sha256: sha256Buffer(bytes),
      };
      return;
    }
    out[rel] = { type: 'other', mode: st.mode & 0o777 };
  }
  if (existsSync(root)) visit(root, '');
  return out;
}

function scanSecrets(roots, secrets) {
  const patterns = secrets.filter((value) => typeof value === 'string' && value.length >= 4)
    .map((value) => Buffer.from(value, 'utf8'));
  const hits = [];
  const seen = new Set();
  let scannedFiles = 0;
  function visit(path) {
    let st;
    try { st = lstatSync(path); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let entries;
      try { entries = readdirSync(path).sort(); } catch { return; }
      for (const name of entries) visit(join(path, name));
      return;
    }
    if (!st.isFile()) return;
    const real = resolve(path);
    if (seen.has(real)) return;
    seen.add(real);
    scannedFiles += 1;
    if (st.size > 32 * 1024 * 1024) return;
    let bytes;
    try { bytes = readFileSync(path); } catch { return; }
    if (patterns.some((pattern) => bytes.indexOf(pattern) !== -1)) hits.push(real);
  }
  for (const root of roots) visit(root);
  return { scannedFiles, hits };
}

function readBystanderBoots() {
  if (!existsSync(BYSTANDER_FILE)) return [];
  return readFileSync(BYSTANDER_FILE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line); } catch { return { invalid: true }; }
    });
}

async function exchangeToken(webUrl, token) {
  const response = await httpRequest({
    url: `${webUrl}/connect?token=${encodeURIComponent(token)}&interactions=none`,
    method: 'GET',
    headers: { accept: '*/*' },
    timeoutMs: 5000,
  });
  assert(
    [200, 301, 302, 303, 307, 308].includes(response.status),
    `launch token /connect returned HTTP ${response.status}`,
  );
  const setCookies = Array.isArray(response.headers['set-cookie'])
    ? response.headers['set-cookie']
    : (response.headers['set-cookie'] ? [response.headers['set-cookie']] : []);
  const pairs = setCookies
    .map((entry) => String(entry).split(';')[0].trim())
    .filter((entry) => entry.includes('='));
  const preferred = pairs.find((entry) => entry.startsWith('dsh-auth-')) ?? pairs[0];
  assert(preferred, 'launch token exchange returned no owner cookie');
  const value = preferred.slice(preferred.indexOf('=') + 1);
  addSecret(value);
  addSecret(preferred);
  return {
    status: response.status,
    cookieHeader: preferred,
    cookieName: preferred.slice(0, preferred.indexOf('=')),
    cookieValue: value,
  };
}

async function callDshRpc(web, channel, endpoint, payload = {}) {
  const rpcId = randomUUID();
  const response = await httpRequest({
    url: `${web.url}${channel}/${endpoint}`,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: web.cookieHeader,
    },
    body: {
      type: 'client-request',
      rpcId,
      method: endpoint,
      payload,
    },
    timeoutMs: 10_000,
  });
  return { response, rpcId };
}

async function callDshBody(web, endpoint, payload = {}) {
  return callDshRpc(web, '/dsh-body', endpoint, payload);
}

async function waitFor(check, { timeoutMs = 30_000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}${lastError ? `: ${errorMessage(lastError)}` : ''}`);
    }
    await delay(intervalMs);
  }
}

async function startWeb(label) {
  const logPath = join(WORK, `web-output-${label}-${Date.now()}.log`);
  writeFileSync(logPath, '');
  const proc = spawn('dsh', ['web', '--no-open', '--port', '0'], {
    cwd: WORK,
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const web = {
    label,
    proc,
    pid: proc.pid,
    logPath,
    output: '',
    token: null,
    url: null,
    cookieHeader: null,
    cookieValue: null,
    exited: false,
    exitCode: null,
    signal: null,
  };
  const capture = (chunk) => {
    const text = chunk.toString('utf8');
    if (web.output.length < 512 * 1024) web.output += text;
    try { appendFileSync(logPath, chunk); } catch { /* ignore */ }
  };
  proc.stdout.on('data', capture);
  proc.stderr.on('data', capture);
  proc.on('exit', (code, signal) => {
    web.exited = true;
    web.exitCode = code;
    web.signal = signal;
  });
  const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  try {
    await waitFor(() => {
      if (web.exited) {
        const tail = redactString(stripAnsi(web.output)).slice(-1200);
        throw new Error(`dsh web exited early (code=${web.exitCode} signal=${web.signal}): ${tail}`);
      }
      const match = stripAnsi(web.output).match(/https?:\/\/127\.0\.0\.1:\d+\/?\?token=[^\s"'<>]+/);
      if (!match) return false;
      const parsed = new URL(match[0]);
      const token = parsed.searchParams.get('token');
      if (!token) return false;
      web.url = `${parsed.protocol}//${parsed.host}`;
      web.token = token;
      addSecret(token);
      return true;
    }, { timeoutMs: 30_000, intervalMs: 50, label: `dsh web ${label} launch URL` });
    await waitFor(async () => {
      if (web.exited) throw new Error('dsh web exited while waiting for body gateways');
      const [mainHealth, betaHealth] = await Promise.all([
        getHealth(3210).catch(() => null),
        getHealth(3211).catch(() => null),
      ]);
      return mainHealth?.status === 200 && betaHealth?.status === 200;
    }, { timeoutMs: 30_000, intervalMs: 100, label: `dsh web ${label} body gateways` });
    await waitFor(() => readBystanderBoots().length >= (label === 'first' ? 1 : 2), {
      timeoutMs: 10_000,
      intervalMs: 50,
      label: 'bystander probe boot record',
    });
    return web;
  } catch (error) {
    const tail = redactString(stripAnsi(web.output)).slice(-1200);
    await stopWeb(web).catch(() => undefined);
    throw new Error(`${errorMessage(error)}${tail ? ` (web log tail: ${tail})` : ''}`);
  }
}

async function stopWeb(web) {
  if (!web) return;
  if (!web.exited) {
    try { web.proc.kill('SIGTERM'); } catch { /* ignore */ }
    const exited = await Promise.race([
      new Promise((resolvePromise) => web.proc.once('exit', () => resolvePromise(true))),
      delay(8000).then(() => false),
    ]);
    if (!exited && !web.exited) {
      try { web.proc.kill('SIGKILL'); } catch { /* ignore */ }
      await Promise.race([
        new Promise((resolvePromise) => web.proc.once('exit', () => resolvePromise(true))),
        delay(3000).then(() => false),
      ]);
    }
  }
  await waitFor(async () => {
    const [a, b] = await Promise.all([
      getHealth(3210).then(() => true).catch(() => false),
      getHealth(3211).then(() => true).catch(() => false),
    ]);
    return !a && !b;
  }, { timeoutMs: 5000, intervalMs: 100, label: 'body gateway ports released' }).catch(() => undefined);
  try { rmSync(web.logPath, { force: true }); } catch { /* ignore */ }
}

async function pluginCli(web, action, extraArgs = [], { timeoutMs = 60_000 } = {}) {
  const cliArgs = ['body', 'plugin', action, '--url', web.url, '--token', web.token, ...extraArgs, '--json'];
  const result = await runDsh(cliArgs, { timeoutMs });
  return result;
}

async function cliStatus(web, { json = true } = {}) {
  const cliArgs = ['body', 'plugin', 'status', '--url', web.url, '--token', web.token];
  if (json) cliArgs.push('--json');
  const result = await runDsh(cliArgs, { timeoutMs: 30_000 });
  if (!json) return { result };
  assert(!result.timedOut, 'dsh body plugin status timed out');
  assertEqual(result.code, 0, `dsh body plugin status exit code (stderr=${redactString(result.stderr).slice(0, 300)})`);
  return { result, status: parseJsonOutput(result, 'dsh body plugin status') };
}

function parseFilterableReport(report) {
  const blockers = [];
  function addBlocker(entry, fallbackBodyId = null) {
    if (!entry || typeof entry !== 'object') return;
    blockers.push({ ...entry, bodyId: entry.bodyId ?? fallbackBodyId ?? null });
  }
  for (const blocker of Array.isArray(report?.blockers) ? report.blockers : []) addBlocker(blocker);
  const bodies = Array.isArray(report?.bodies) ? report.bodies : [];
  for (const body of bodies) {
    for (const blocker of Array.isArray(body?.blockers) ? body.blockers : []) {
      addBlocker(blocker, body?.bodyId ?? body?.id ?? null);
    }
  }
  return { blockers, bodies };
}

function missingKeysFromBlockers(blockers) {
  const keys = [];
  for (const blocker of blockers) {
    if (Array.isArray(blocker.missing)) {
      for (const item of blocker.missing) {
        if (item && typeof item === 'object') keys.push({ ...item });
      }
    }
  }
  return keys;
}

async function freezeControlRequest(action, reason = null) {
  const id = `e2e-freeze-${action}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  rmSync(FREEZE_ACK, { force: true });
  atomicWriteJson(FREEZE_CONTROL, { id, action, ...(reason ? { reason } : {}) });
  try {
    return await waitFor(() => {
      if (!existsSync(FREEZE_ACK)) return null;
      let ack;
      try { ack = readJson(FREEZE_ACK); } catch { return null; }
      if (!ack || ack.id !== id) return null;
      return ack;
    }, { timeoutMs: 8000, intervalMs: 30, label: `freeze hook ${action}` });
  } finally {
    try { rmSync(FREEZE_CONTROL, { force: true }); } catch { /* ignore */ }
  }
}

function stateParamSnapshot(statePath) {
  const state = readJson(statePath);
  const definition = state?.bodyDefinition ?? null;
  return {
    state,
    definition,
    parameterFiles: clone(definition?.parameterFiles ?? {}),
    parameters: clone(definition?.parameters),
    frozenKeyCount: countFrozenKeys(definition?.parameterFiles ?? {}),
  };
}

function definitionWithoutParameterFiles(definition) {
  const copy = clone(definition);
  delete copy.parameterFiles;
  return copy;
}

function expectedBackfilledParameterFiles(before) {
  const next = clone(before);
  assert(next[PROBE_PARAM_REF] && typeof next[PROBE_PARAM_REF] === 'object', 'probe parameter file missing before update');
  next[PROBE_PARAM_REF] = {
    ...next[PROBE_PARAM_REF],
    'e2eProbe.newAlpha': 3.25,
    'e2eProbe.newBeta': 4.5,
  };
  return next;
}

const ctx = {
  results: [],
  criticalFailed: false,
  web: null,
  firstWeb: null,
  staged: {},
  statusBeforeReplay: null,
  v2UpdateResult: null,
  postE07Sim: {},
  externalSnapshot: null,
};

async function runCheck(id, title, fn, { critical = false } = {}) {
  const startedAt = Date.now();
  if (ctx.criticalFailed) {
    ctx.results.push({
      id,
      title,
      status: 'blocked',
      detail: '前置关键检查失败，按规程未执行',
      evidence: { durationSec: 0 },
    });
    return false;
  }
  const ev = {};
  try {
    await fn(ev);
    const detail = ev.detail ?? '';
    delete ev.detail;
    const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2));
    ctx.results.push({
      id,
      title,
      status: 'pass',
      detail: redactString(detail),
      evidence: sanitizeValue({ ...ev, durationSec }),
    });
    return true;
  } catch (error) {
    const detail = errorMessage(error);
    ev.error = detail;
    const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2));
    ctx.results.push({
      id,
      title,
      status: 'fail',
      detail,
      evidence: sanitizeValue({ ...ev, durationSec }),
    });
    if (critical) ctx.criticalFailed = true;
    return false;
  }
}

async function runE01() {
  return runCheck('E01', '真实 DSH Profile 装配与多身体 + DLC 基线播种', async (ev) => {
    writeBystanderPlugin();
    writeFreezeHookPlugin();
    const v1Source = makeSourceVariant('v1', { revision: 'v1', version: 'v1', parameters: 'v1' });
    const staged = await stageBundle(v1Source, 'baseline-v1', COMMIT_V1, '0.2.0');
    ev.baselineBundleId = staged.bundleId;
    ev.baselineFileCount = staged.fileCount;
    deployBaseline(staged.bundleDir);

    const preStat = lstatSync(PLUGIN_DIR);
    assert(preStat.isDirectory() && !preStat.isSymbolicLink(), 'plugins/dsh-body 必须是独立真实目录');
    ev.pluginDirIsRealBeforeBoot = true;

    await addPlugin('body', join(APP, 'adapters', 'dsh-cli'));
    await addPlugin('web', join(APP, 'adapters', 'dsh-updater'));
    await addPlugin('web', BYSTANDER_SOURCE);
    await addPlugin('web', FREEZE_HOOK_SOURCE);
    await addPlugin('web', PLUGIN_DIR);
    ensureWebProfileLink();

    const dlcLinks = verifyDlcLinks();
    ev.dlcLinks = dlcLinks.map((entry) => ({ rel: entry.rel, target: entry.actual, valid: entry.valid }));
    for (const entry of dlcLinks) {
      assert(entry.valid, `DLC 软链无效 ${entry.rel}: actual=${entry.actual} expected=${entry.expected}`);
    }

    await createFixtureBody(join(EVIDENCE, 'main-create.json'), MAIN_STATE, { 'e2eProbe.offset': 4.25 });
    await createFixtureBody(join(EVIDENCE, 'beta-create.json'), BETA_STATE, undefined);
    writeJson(BODIES_JSON, {
      default: 'main',
      bodies: {
        main: { statePath: MAIN_STATE, port: 3210 },
        beta: { statePath: BETA_STATE, port: 3211 },
      },
      sessions: {
        'sess-route-1': 'main',
        'sess-bound-live': 'main',
        'sess-beta-live': 'beta',
      },
    });

    const mainState = readJson(MAIN_STATE);
    const betaState = readJson(BETA_STATE);
    assertEqual(mainState.schemaVersion, 3, 'main checkpoint schemaVersion');
    assertEqual(betaState.schemaVersion, 3, 'beta checkpoint schemaVersion');
    assertEqual(mainState.active, true, 'main active');
    assertEqual(betaState.active, true, 'beta active');
    assertEqual(mainState.buildInfo?.gitCommit, COMMIT_V1, 'main baseline checkpoint buildInfo');
    assertEqual(betaState.buildInfo?.gitCommit, COMMIT_V1, 'beta baseline checkpoint buildInfo');

    const mainParams = mainState.bodyDefinition.parameterFiles;
    const betaParams = betaState.bodyDefinition.parameterFiles;
    assert(Object.hasOwn(mainParams, THERMAL_PARAM_REF), 'main frozen parameterFiles missing thermal file');
    assert(Object.hasOwn(mainParams, PROBE_PARAM_REF), 'main frozen parameterFiles missing probe file');
    assert(Object.hasOwn(mainParams, RESPONSE_PARAM_REF), 'main frozen parameterFiles missing DLC response file');
    assert(Object.hasOwn(betaParams, PROBE_PARAM_REF), 'beta frozen parameterFiles missing probe file');
    assert(Object.hasOwn(betaParams, RESPONSE_PARAM_REF), 'beta frozen parameterFiles missing DLC response file');
    assertEqual(mainParams[PROBE_PARAM_REF]['e2eProbe.offset'], 1.5, 'main frozen probe default offset');
    assertEqual(mainParams[PROBE_PARAM_REF]['e2eProbe.gain'], 2, 'main frozen probe default gain');
    assertEqual(mainParams[RESPONSE_PARAM_REF]['sexualResponse.e2eScale'], 1.25, 'main frozen DLC parameter');
    assertEqual(mainState.bodyDefinition.parameters, { 'e2eProbe.offset': 4.25 }, 'main individual parameter overrides');
    assertEqual(betaState.bodyDefinition.parameters, undefined, 'beta has no individual overrides');
    assertEqual(mainState.snapshot.parts.e2eProbe.offset, 4.25, 'main initial probe offset');
    assertEqual(betaState.snapshot.parts.e2eProbe.offset, 1.5, 'beta initial probe offset');
    assertEqual(mainState.snapshot.parts.e2eProbe.revision, 'v1', 'main initial revision');
    assertEqual(mainState.bodyDefinition.moduleIds, ['e2eProbe', 'sexualResponse'], 'main module IDs');
    assertEqual(betaState.bodyDefinition.moduleIds, ['e2eProbe', 'sexualResponse'], 'beta module IDs');
    assert(
      mainState.bodyDefinition.scripts.includes(RESPONSE_SCRIPT_REF)
      && mainState.bodyDefinition.scripts.includes(PROBE_SCRIPT_REF),
      'bodyDefinition scripts do not preserve expected relative references',
    );

    const bodyProfile = readJson(join(PROFILE_BODY, 'node_modules', 'dsh-body-cli', 'package.json'));
    assertEqual(bodyProfile.name, 'dsh-body-cli', 'body profile CLI package');
    const webProfile = readJson(join(PROFILE_WEB, 'package.json'));
    const webBundles = webProfile?.dsh?.profile?.bundles ?? [];
    for (const name of ['dsh-body-updater', 'bystander-probe', 'e2e-freeze-hook', 'dsh-body']) {
      assert(webBundles.includes(name), `web profile bundles missing ${name}: ${preview(webBundles)}`);
    }
    const nodesLink = join(PROFILE_WEB, 'node_modules', 'dsh-body');
    assertEqual(readlinkSync(nodesLink), '../../../plugins/dsh-body', 'profile node_modules/dsh-body link');

    ev.mainFrozenParams = mainParams;
    ev.betaFrozenParams = betaParams;
    ev.mainOverrides = mainState.bodyDefinition.parameters;
    ev.bodiesConfig = readJson(BODIES_JSON);
    ev.detail = `body/web profile 装配完成，plugins/dsh-body 为真实目录，DLC 双向软链 4 项有效；main/beta 各 ${countFrozenKeys(mainParams)}/${countFrozenKeys(betaParams)} 个冻结参数键，main 个体覆盖 1 项`;
  }, { critical: true });
}

async function runE02() {
  return runCheck('E02', '真实 dsh web --no-open 启动、鉴权门禁与 /dsh-body 200 修复验证', async (ev) => {
    const web = await startWeb('first');
    ctx.web = web;
    ctx.firstWeb = web;
    ev.webPid = web.pid;
    ev.webPort = new URL(web.url).port;
    addSecret(web.token);
    if (!ctx.baselineHostPid) ctx.baselineHostPid = null;

    await delay(250);
    const boots = readBystanderBoots();
    ev.bystanderBoots = boots.length;
    assertEqual(boots.length, 1, 'bystander-probe startup apply count');

    const unauth = await httpRequest({
      url: `${web.url}/dsh-body-updater/status`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        type: 'client-request',
        rpcId: 'e2e-unauth-status',
        method: 'status',
        payload: {},
      },
      timeoutMs: 5000,
    });
    ev.unauthStatus = unauth.status;
    assert([401, 403].includes(unauth.status), `/dsh-body-updater/status without owner creds returned ${unauth.status}`);

    const auth = await exchangeToken(web.url, web.token);
    web.cookieHeader = auth.cookieHeader;
    web.cookieValue = auth.cookieValue;
    web.cookieName = auth.cookieName;
    ev.tokenExchangeStatus = auth.status;
    ev.cookieName = auth.cookieName;

    const { response } = await callDshBody(web, 'getOverview', {});
    ev.getOverviewHttpStatus = response.status;
    ev.getOverviewEnvelope = response.json?.type ?? null;
    ev.getOverviewRpcOk = response.json?.result?.ok ?? null;
    assertEqual(response.status, 200, '/dsh-body/getOverview HTTP status');
    assertEqual(response.json?.type, 'server-response', '/dsh-body/getOverview envelope type');
    assertEqual(response.json?.result?.ok, true, '/dsh-body/getOverview business result');

    const health = await getHealth(3210);
    assertEqual(health.status, 200, 'main gateway health after web boot');
    ev.detail = `dsh web pid=${web.pid} 端口 ${ev.webPort}，bystander 启动计数=1；未鉴权 updater 状态=${unauth.status}；token 换 cookie 后 /dsh-body/getOverview HTTP 200 且 result.ok=true`;
  }, { critical: true });
}

async function runE03() {
  return runCheck('E03', '真实 dsh body plugin status 基线观测与零凭据落盘', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    const { result, status } = await cliStatus(web, { json: true });
    ev.jsonExitCode = result.code;
    ev.runningLoaded = status?.running?.loaded ?? null;
    ev.runningGitCommit = runningCommit(status);
    ev.installedGitCommit = installedCommit(status);
    ev.installedForm = status?.installed?.form ?? null;
    ev.runningWriteFrozen = status?.running?.writeFrozen ?? null;
    const main = bodyOfStatus(status, 'main');
    const beta = bodyOfStatus(status, 'beta');
    ev.bodies = {
      main: main ? { ready: main.ready, active: main.active, moduleIds: main.moduleIds } : null,
      beta: beta ? { ready: beta.ready, active: beta.active, moduleIds: beta.moduleIds } : null,
    };
    assertEqual(ev.runningLoaded, true, 'running.loaded');
    assertEqual(ev.runningGitCommit, COMMIT_V1, 'running.buildInfo.gitCommit');
    assertEqual(ev.installedGitCommit, COMMIT_V1, 'installed buildInfo gitCommit');
    assertEqual(ev.installedForm, 'managed-directory', 'installed form');
    assertEqual(ev.runningWriteFrozen, false, 'running.writeFrozen');
    assert(main && beta, 'status.running.bodies missing main or beta');
    assertEqual(main.ready, true, 'main body ready');
    assertEqual(beta.ready, true, 'beta body ready');
    assertEqual(bodyOfStatus(status, 'main')?.boundSessionId ?? null, null, 'main initially unbound');
    assert(Array.isArray(main.moduleIds) && main.moduleIds.includes('sexualResponse'), 'main moduleIds missing DLC module');
    ctx.baselineHostPid = status.hostPid ?? null;
    ev.hostPid = ctx.baselineHostPid;

    const human = await cliStatus(web, { json: false });
    ev.humanExitCode = human.result.code;
    const humanText = human.result.stdout;
    ev.humanOutputMatches = new RegExp('loaded: true').test(humanText)
      && humanText.includes(COMMIT_V1)
      && /body main:.*ready=true/u.test(humanText)
      && /body beta:.*ready=true/u.test(humanText);
    assertEqual(human.result.code, 0, 'human status exit code');
    assert(ev.humanOutputMatches, `human status output missing expected baseline: ${redactString(humanText).slice(0, 500)}`);
    assert(!humanText.includes(web.token), 'human status output leaked launch token');

    const secrets = [
      web.token,
      encodeURIComponent(web.token),
      web.cookieHeader,
      web.cookieValue,
    ].filter(Boolean);
    const scan = scanSecrets([join(HOME, '.config'), DSH_HOME], secrets);
    ev.scannedFiles = scan.scannedFiles;
    ev.secretHits = scan.hits.length;
    assertEqual(scan.hits.length, 0, `credentials written to disk: ${scan.hits.join(', ')}`);
    ev.detail = `status JSON/文本均显示 loaded=true、running 与 installed commit=${COMMIT_V1}、main/beta ready=true；扫描 ${scan.scannedFiles} 个文件未发现 token/cookie 落盘`;
  });
}

async function runE04() {
  return runCheck('E04', '离线候选预检拦截缺失冻结参数（模拟 403 -> 411 新增 design 参数）', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    const v2Source = makeSourceVariant('v2', { revision: 'v2', version: 'v2', parameters: 'v2' });
    const staged = await stageBundle(v2Source, 'v2', COMMIT_V2, '0.2.0');
    ctx.staged.v2 = staged;
    ev.bundleId = staged.bundleId;

    const stateHashBefore = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    const beforeStatus = await cliStatus(web, { json: true });
    const genBefore = beforeStatus.status?.running?.generationId ?? null;

    const preflightNoBackfill = await pluginCli(web, 'preflight', ['--version', 'v2']);
    ev.preflightNoBackfillExitCode = preflightNoBackfill.code;
    assertEqual(preflightNoBackfill.code, 1, 'preflight without --allow-backfill exit code');
    const report1 = parseJsonOutput(preflightNoBackfill, 'preflight without backfill');
    ev.preflightNoBackfillOk = report1.ok;
    assertEqual(report1.ok, false, 'preflight without backfill ok');
    const filtered1 = parseFilterableReport(report1);
    const blockerCodes1 = filtered1.blockers.map((entry) => entry.code);
    ev.blockerCodes = [...new Set(blockerCodes1)];
    assert(blockerCodes1.includes('missing-frozen-parameters'), `missing-frozen-parameters blocker absent: ${preview(blockerCodes1)}`);
    const missing1 = missingKeysFromBlockers(filtered1.blockers);
    const missing1Ids = [...new Set(missing1.map((entry) => entry.id ?? entry.parameterId))].sort();
    ev.missingKeyIds = missing1Ids;
    assertEqual(missing1Ids, ['e2eProbe.newAlpha', 'e2eProbe.newBeta'], 'preflight missing key IDs');
    const byBody1 = new Map(filtered1.bodies.map((body) => [body.bodyId, body]));
    for (const bodyId of ['main', 'beta']) {
      const body = byBody1.get(bodyId);
      assert(body, `preflight report missing body ${bodyId}`);
      const bodyKeys = (body.backfillableMissingKeys ?? []).map((entry) => entry.id).sort();
      assertEqual(bodyKeys, ['e2eProbe.newAlpha', 'e2eProbe.newBeta'], `${bodyId} backfillable missing keys`);
      assertEqual((body.backfillableMissingKeys ?? []).map((entry) => entry.defaultValue).sort(), [3.25, 4.5], `${bodyId} missing defaults`);
    }
    const stateHashAfterNoBackfill = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    assertEqual(stateHashAfterNoBackfill, stateHashBefore, 'formal state hashes after rejected preflight');
    ev.stateUnchangedAfterRejectedPreflight = true;
    const midStatus = await cliStatus(web, { json: true });
    assertEqual(midStatus.status?.running?.generationId ?? null, genBefore, 'v1 generation after rejected preflight');
    assertEqual(runningCommit(midStatus.status), COMMIT_V1, 'v1 still running after rejected preflight');
    const midHealth = await getHealth(3210);
    assertEqual(midHealth.status, 200, 'main health after rejected preflight');
    ev.v1StillRunningAfterRejectedPreflight = true;

    const preflightAllow = await pluginCli(web, 'preflight', ['--version', 'v2', '--allow-backfill']);
    ev.preflightAllowExitCode = preflightAllow.code;
    assertEqual(preflightAllow.code, 0, 'preflight with --allow-backfill exit code');
    const report2 = parseJsonOutput(preflightAllow, 'preflight with backfill');
    ev.preflightAllowOk = report2.ok;
    assertEqual(report2.ok, true, 'preflight with --allow-backfill ok');
    const filtered2 = parseFilterableReport(report2);
    assertEqual(filtered2.blockers.length, 0, 'preflight allow-backfill blockers');
    const byBody2 = new Map(filtered2.bodies.map((body) => [body.bodyId, body]));
    for (const bodyId of ['main', 'beta']) {
      const body = byBody2.get(bodyId);
      const keys = (body?.backfillableMissingKeys ?? []).map((entry) => entry.id).sort();
      assertEqual(keys, ['e2eProbe.newAlpha', 'e2eProbe.newBeta'], `${bodyId} backfill preview keys`);
      assertEqual(body?.trialBoot?.ok, true, `${bodyId} trial boot during preflight`);
    }
    const stateHashAfterAllow = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    assertEqual(stateHashAfterAllow, stateHashBefore, 'formal state hashes after allow-backfill preflight');
    ev.stateUnchangedAfterAllowPreflight = true;
    const afterStatus = await cliStatus(web, { json: true });
    assertEqual(afterStatus.status?.running?.generationId ?? null, genBefore, 'v1 generation after allow-backfill preflight');
    assertEqual(runningCommit(afterStatus.status), COMMIT_V1, 'v1 still running after allow-backfill preflight');
    ev.frozenKeyCountPerBody = byBody2.get('main')?.savedFrozenKeyCount ?? null;
    ev.backfillPreviewKeys = ['e2eProbe.newAlpha', 'e2eProbe.newBeta'];
    ev.detail = `v2 预检不带 --allow-backfill 退出码 1 并列出 main/beta 缺失键 e2eProbe.newAlpha/newBeta（默认 3.25/4.5）；带参数退出码 0 且给出补齐预览；两次预检后 body-state.json 哈希未变、v1 持续运行`;
  });
}

async function runE05() {
  return runCheck('E05', '离线候选预检拒绝新增 unset (null) 参数（即使带 --allow-backfill）', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    const unsetSource = makeSourceVariant('v2-unset', { revision: 'v1', version: 'v1', parameters: 'v2-unset' });
    const staged = await stageBundle(unsetSource, 'v2-unset', COMMIT_UNSET, '0.2.0');
    ctx.staged.v2Unset = staged;
    ev.bundleId = staged.bundleId;

    const hashesBefore = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    const beforeStatus = await cliStatus(web, { json: true });
    const genBefore = beforeStatus.status?.running?.generationId ?? null;
    const result = await pluginCli(web, 'update', [
      '--version', 'v2-unset',
      '--allow-backfill',
      '--op-id', 'op-v2-unset',
    ], { timeoutMs: 120_000 });
    ev.updateExitCode = result.code;
    assert(result.code !== 0, 'update with unset parameter must be rejected with nonzero exit code');
    const value = parseJsonOutput(result, 'v2-unset update');
    ev.outcome = value.outcome;
    assertEqual(value.outcome, 'rejected', 'v2-unset update outcome');
    const filtered = parseFilterableReport(value);
    const codes = filtered.blockers.map((entry) => entry.code);
    ev.blockerCodes = [...new Set(codes)];
    assert(codes.includes('missing-unset-parameter'), `missing-unset-parameter blocker absent: ${preview(codes)}`);
    const unsetBlocker = filtered.blockers.find((entry) => entry.code === 'missing-unset-parameter');
    assertEqual(unsetBlocker?.id ?? unsetBlocker?.parameterId ?? null, 'e2eProbe.unsetField', 'unset blocker parameter');
    ev.unsetBlockerDefault = unsetBlocker?.defaultValue ?? null;

    const hashesAfter = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    assertEqual(hashesAfter, hashesBefore, 'formal state hashes after unset rejection');
    ev.stateUnchanged = true;
    const afterStatus = await cliStatus(web, { json: true });
    ev.generationUnchanged = (afterStatus.status?.running?.generationId ?? null) === genBefore;
    assert(ev.generationUnchanged, 'v1 generation changed after rejected unset update');
    assertEqual(runningCommit(afterStatus.status), COMMIT_V1, 'v1 running build after unset rejection');
    assertEqual(afterStatus.status?.running?.writeFrozen, false, 'v1 writeFrozen after rejection');
    assertEqual(afterStatus.status?.lastReload?.outcome, 'rejected', 'lastReload outcome after unset rejection');
    const health = await getHealth(3210);
    assertEqual(health.status, 200, 'v1 main health after unset rejection');
    ev.v1StillRunning = true;
    ev.detail = `v2-unset 带 --allow-backfill 仍被预检拒绝（exit=${result.code}，blocker=missing-unset-parameter id=e2eProbe.unsetField），未用 0 冒充 null，存档哈希未变，v1 继续运行`;
  });
}

async function runE06() {
  return runCheck('E06', '拦写门禁（503 DSH_WRITE_FROZEN）直连 HTTP 与管理面验证', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');

    const freezeAck = await freezeControlRequest('freeze', 'E06 freeze hook verification');
    ev.freezeAck = {
      ok: freezeAck.ok,
      writeFrozen: freezeAck.writeFrozen,
      generationId: freezeAck.generationId,
    };
    assertEqual(freezeAck.ok, true, 'freeze hook ack ok');
    assertEqual(freezeAck.writeFrozen, true, 'freeze hook writeFrozen');
    const frozenStatus = await cliStatus(web, { json: true });
    ev.statusWriteFrozen = frozenStatus.status?.running?.writeFrozen ?? null;
    assertEqual(ev.statusWriteFrozen, true, 'status running.writeFrozen while frozen');

    const frozenHealth = {};
    for (const [id, port] of [['main', 3210], ['beta', 3211]]) {
      const response = await getHealth(port);
      frozenHealth[id] = {
        status: response.status,
        writeFrozen: response.json?.writeFrozen ?? null,
      };
      assertEqual(response.status, 200, `${id} /health status while frozen`);
      assertEqual(response.json?.writeFrozen, true, `${id} /health writeFrozen`);
    }
    ev.healthWhileFrozen = frozenHealth;

    const stateRead = await getState(3210);
    ev.stateReadable = stateRead.status === 200 && Boolean(stateRead.json?.parts);
    assertEqual(stateRead.status, 200, 'GET /state while frozen');
    assert(stateRead.json?.parts && typeof stateRead.json.parts === 'object', 'GET /state missing parts while frozen');

    const frozenActions = {};
    for (const [label, port, pathname, body] of [
      ['actions', 3210, '/actions', { id: 'act-frozen-e06', type: 'e2e_probe_pulse', sessionId: 'sess-bound-live' }],
      ['bind', 3210, '/bind', { sessionId: 'sess-frozen-e06' }],
      ['tick', 3210, '/tick', {}],
    ]) {
      const response = await postGateway(port, pathname, body);
      frozenActions[label] = {
        status: response.status,
        code: response.json?.code ?? null,
      };
      assertEqual(response.status, 503, `${label} HTTP status while frozen`);
      assertEqual(response.json?.code, 'DSH_WRITE_FROZEN', `${label} error code while frozen`);
    }
    ev.gatewayWritesWhileFrozen = frozenActions;

    const managementWrites = {};
    for (const endpoint of ['updateBodyConfig', 'updateBodyAssembly', 'createBody', 'updateSessionRoutes', 'reloadBody']) {
      const { response } = await callDshBody(web, endpoint, {});
      managementWrites[endpoint] = {
        httpStatus: response.status,
        envelope: response.json?.type ?? null,
        ok: response.json?.result?.ok ?? null,
        code: response.json?.result?.error?.code ?? null,
      };
      assertEqual(response.status, 200, `/dsh-body/${endpoint} HTTP status while frozen`);
      assertEqual(response.json?.type, 'server-response', `/dsh-body/${endpoint} envelope while frozen`);
      assertEqual(response.json?.result?.ok, false, `/dsh-body/${endpoint} result.ok while frozen`);
      assertEqual(response.json?.result?.error?.code, 'DSH_WRITE_FROZEN', `/dsh-body/${endpoint} error code while frozen`);
    }
    ev.managementWritesWhileFrozen = managementWrites;

    const readOverview = await callDshBody(web, 'getOverview', {});
    ev.overviewReadableWhileFrozen = readOverview.response.status === 200 && readOverview.response.json?.result?.ok === true;
    assert(ev.overviewReadableWhileFrozen, '/dsh-body/getOverview read failed while frozen');

    const unfreezeAck = await freezeControlRequest('unfreeze');
    ev.unfreezeAck = {
      ok: unfreezeAck.ok,
      writeFrozen: unfreezeAck.writeFrozen,
      generationId: unfreezeAck.generationId,
    };
    assertEqual(unfreezeAck.ok, true, 'unfreeze hook ack ok');
    assertEqual(unfreezeAck.writeFrozen, false, 'unfreeze hook writeFrozen');
    const thawedHealth = await getHealth(3210);
    ev.healthAfterUnfreeze = {
      status: thawedHealth.status,
      writeFrozen: thawedHealth.json?.writeFrozen ?? null,
    };
    assertEqual(thawedHealth.status, 200, 'main health after unfreeze');
    assertEqual(thawedHealth.json?.writeFrozen, false, 'main writeFrozen after unfreeze');
    const thawedTick = await postGateway(3210, '/tick', {});
    ev.postUnfreezeTickStatus = thawedTick.status;
    assertEqual(thawedTick.status, 200, 'POST /tick after unfreeze');
    ev.detail = `冻结后 /health 报 writeFrozen=true、/state 可读；Gateway /actions,/bind,/tick 均 503+DSH_WRITE_FROZEN；/dsh-body 5 个写端点 HTTP 200 但 result.error.code=DSH_WRITE_FROZEN；解冻后 writeFrozen=false 且 /tick 200`;
  });
}

async function runE07() {
  return runCheck('E07', '跨 60 秒结算边界、待处理动作、会话绑定、个体覆盖与 DLC 软链的真实热重载（v1 -> v2 --allow-backfill）', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    const v2Stage = ctx.staged.v2 ?? await stageBundle(makeSourceVariant('v2', { revision: 'v2', version: 'v2', parameters: 'v2' }), 'v2', COMMIT_V2, '0.2.0');
    ctx.staged.v2 = v2Stage;

    const bindMain = await postGateway(3210, '/bind', { sessionId: 'sess-bound-live' });
    ev.bindMain = { status: bindMain.status, ok: bindMain.json?.ok ?? null, boundSessionId: bindMain.json?.boundSessionId ?? null };
    assertEqual(bindMain.status, 200, 'main bind status');
    assertEqual(bindMain.json?.ok, true, 'main bind ok');
    assertEqual(bindMain.json?.boundSessionId, 'sess-bound-live', 'main boundSessionId');
    const bindBeta = await postGateway(3211, '/bind', { sessionId: 'sess-beta-live' });
    ev.bindBeta = { status: bindBeta.status, ok: bindBeta.json?.ok ?? null, boundSessionId: bindBeta.json?.boundSessionId ?? null };
    assertEqual(bindBeta.status, 200, 'beta bind status');
    assertEqual(bindBeta.json?.ok, true, 'beta bind ok');

    const preTickMain = await postGateway(3210, '/tick', {});
    ev.preReloadMainTick = preTickMain.status;
    assertEqual(preTickMain.status, 200, 'main pre-reload tick status');
    const healthMainBefore = await getHealth(3210);
    const healthBetaBefore = await getHealth(3211);
    assertEqual(healthMainBefore.status, 200, 'main health after pre-reload tick');
    assertEqual(healthBetaBefore.status, 200, 'beta health before queue');
    const simBefore = healthMainBefore.json?.simulatedSeconds;
    const simBetaBefore = healthBetaBefore.json?.simulatedSeconds;
    ev.simBefore = simBefore;
    ev.simBetaBefore = simBetaBefore;
    assert(Number.isSafeInteger(simBefore), 'main simulatedSeconds missing');

    const queuedMainIds = ['act-cross-1', 'act-cross-2'];
    for (const id of queuedMainIds) {
      const response = await postGateway(3210, '/actions', {
        id,
        type: 'e2e_probe_pulse',
        sessionId: 'sess-bound-live',
      });
      assertEqual(response.status, 202, `enqueue ${id} status`);
      assertEqual(response.json?.status, 'queued', `enqueue ${id} receipt status`);
    }
    const betaAction = await postGateway(3211, '/actions', {
      id: 'act-beta-1',
      type: 'e2e_probe_pulse',
      sessionId: 'sess-beta-live',
    });
    assertEqual(betaAction.status, 202, 'enqueue act-beta-1 status');
    assertEqual(betaAction.json?.status, 'queued', 'enqueue act-beta-1 receipt status');

    for (const [port, id] of [[3210, 'act-cross-1'], [3210, 'act-cross-2'], [3211, 'act-beta-1']]) {
      const action = await getGatewayAction(port, id);
      assertEqual(action.status, 200, `GET action ${id} status`);
      assertEqual(action.json?.status, 'queued', `action ${id} queued before update`);
      assertEqual(action.json?.appliedAtSimulatedSeconds ?? null, null, `action ${id} applied before update`);
    }
    const healthMainQueued = await getHealth(3210);
    const healthBetaQueued = await getHealth(3211);
    assertEqual(healthMainQueued.json?.pendingActions, 2, 'main pendingActions before update');
    assertEqual(healthBetaQueued.json?.pendingActions, 1, 'beta pendingActions before update');
    assertEqual(healthMainQueued.json?.simulatedSeconds, simBefore, 'main simulatedSeconds before update');
    assertEqual(healthBetaQueued.json?.simulatedSeconds, simBetaBefore, 'beta simulatedSeconds before update');

    const mainBefore = stateParamSnapshot(MAIN_STATE);
    const betaBefore = stateParamSnapshot(BETA_STATE);
    const bodiesBytesBefore = readFileSync(BODIES_JSON);
    const sessionsBefore = readJson(BODIES_JSON).sessions;
    const statusBefore = await cliStatus(web, { json: true });
    const generationBefore = statusBefore.status?.running?.generationId ?? null;
    const hostPidBefore = statusBefore.status?.hostPid ?? null;
    const bootsBefore = readBystanderBoots().length;
    ev.generationBefore = generationBefore;
    ev.hostPidBefore = hostPidBefore;
    ev.bystanderBefore = bootsBefore;
    ev.frozenKeysBefore = { main: mainBefore.frozenKeyCount, beta: betaBefore.frozenKeyCount };

    const update = await pluginCli(web, 'update', [
      '--version', 'v2',
      '--allow-backfill',
      '--op-id', 'op-v2-live',
    ], { timeoutMs: 120_000 });
    ev.updateExitCode = update.code;
    assertEqual(update.code, 0, `v2 update exit code (stderr=${redactString(update.stderr).slice(0, 400)})`);
    const updateValue = parseJsonOutput(update, 'v2 update');
    ctx.v2UpdateResult = updateValue;
    ev.updateOutcome = updateValue.outcome;
    ev.updateReason = updateValue.reason ?? null;
    ev.generationAfter = updateValue.generationId ?? null;
    ev.previousGenerationId = updateValue.previousGenerationId ?? null;
    assertEqual(updateValue.outcome, 'succeeded', 'v2 update outcome');
    assertEqual(updateValue.ok, true, 'v2 update ok');
    assert(ev.generationAfter && ev.generationAfter !== generationBefore, 'v2 update did not change runtime generationId');

    assertEqual(web.proc.exitCode, null, 'dsh web process exited during update');
    await delay(300);
    const bootsAfter = readBystanderBoots().length;
    ev.bystanderAfter = bootsAfter;
    assertEqual(bootsAfter, bootsBefore, 'bystander probe restarted during dsh-body hot reload');

    const statusAfter = await cliStatus(web, { json: true });
    ev.runningCommit = runningCommit(statusAfter.status);
    ev.installedCommit = installedCommit(statusAfter.status);
    ev.installedForm = statusAfter.status?.installed?.form ?? null;
    ev.runningWriteFrozen = statusAfter.status?.running?.writeFrozen ?? null;
    ev.lastReloadOutcome = statusAfter.status?.lastReload?.outcome ?? null;
    ev.hostPidAfter = statusAfter.status?.hostPid ?? null;
    assertEqual(ev.runningCommit, COMMIT_V2, 'running build after v2 update');
    assertEqual(ev.installedCommit, COMMIT_V2, 'installed build after v2 update');
    assertEqual(ev.installedForm, 'managed-directory', 'installed form after v2 update');
    assertEqual(ev.runningWriteFrozen, false, 'writeFrozen after v2 update');
    assertEqual(ev.lastReloadOutcome, 'succeeded', 'lastReload outcome after v2 update');
    assertEqual(statusAfter.status?.lastReload?.opId, 'op-v2-live', 'lastReload opId after v2 update');
    assertEqual(ev.hostPidAfter, hostPidBefore, 'hostPid changed during hot reload');
    for (const bodyId of ['main', 'beta']) {
      const body = bodyOfStatus(statusAfter.status, bodyId);
      ev[`body${bodyId === 'main' ? 'Main' : 'Beta'}Ready`] = body?.ready === true && body?.active === true;
      assertEqual(body?.ready, true, `${bodyId} ready after v2 update`);
      assertEqual(body?.active, true, `${bodyId} active after v2 update`);
    }

    const directHealth = {};
    for (const [bodyId, port, bound] of [['main', 3210, 'sess-bound-live'], ['beta', 3211, 'sess-beta-live']]) {
      const response = await getHealth(port);
      directHealth[bodyId] = {
        status: response.status,
        buildInfoGitCommit: response.json?.buildInfo?.gitCommit ?? null,
        writeFrozen: response.json?.writeFrozen ?? null,
        active: response.json?.active ?? null,
        dormant: response.json?.dormant ?? null,
        boundSessionId: response.json?.boundSessionId ?? null,
        pendingActions: response.json?.pendingActions ?? null,
        simulatedSeconds: response.json?.simulatedSeconds ?? null,
        moduleIds: response.json?.moduleIds ?? [],
      };
      assertEqual(response.status, 200, `${bodyId} health after v2 update`);
      assertEqual(directHealth[bodyId].buildInfoGitCommit, COMMIT_V2, `${bodyId} health buildInfo after v2 update`);
      assertEqual(directHealth[bodyId].writeFrozen, false, `${bodyId} health writeFrozen after v2 update`);
      assertEqual(directHealth[bodyId].active, true, `${bodyId} health active after v2 update`);
      assertEqual(directHealth[bodyId].dormant, false, `${bodyId} health dormant after v2 update`);
      assertEqual(directHealth[bodyId].boundSessionId, bound, `${bodyId} boundSessionId after v2 update`);
      assertEqual(directHealth[bodyId].pendingActions, bodyId === 'main' ? 2 : 1, `${bodyId} pendingActions after v2 update`);
      assert(Array.isArray(directHealth[bodyId].moduleIds) && directHealth[bodyId].moduleIds.includes('sexualResponse'), `${bodyId} DLC module missing after v2 update`);
    }
    ev.healthAfterUpdate = directHealth;

    const mainAfter = stateParamSnapshot(MAIN_STATE);
    const betaAfter = stateParamSnapshot(BETA_STATE);
    const expectedMainParams = expectedBackfilledParameterFiles(mainBefore.parameterFiles);
    const expectedBetaParams = expectedBackfilledParameterFiles(betaBefore.parameterFiles);
    ev.frozenKeysAfter = { main: mainAfter.frozenKeyCount, beta: betaAfter.frozenKeyCount };
    ev.mainFrozenParamsAfter = mainAfter.parameterFiles;
    ev.betaFrozenParamsAfter = betaAfter.parameterFiles;
    assertEqual(mainAfter.parameterFiles, expectedMainParams, 'main frozen parameterFiles after v2 backfill');
    assertEqual(betaAfter.parameterFiles, expectedBetaParams, 'beta frozen parameterFiles after v2 backfill');
    assertEqual(mainAfter.parameters, mainBefore.parameters, 'main individual parameter overrides after v2 update');
    assertEqual(betaAfter.parameters, betaBefore.parameters, 'beta parameter overrides after v2 update');
    assertEqual(
      definitionWithoutParameterFiles(mainAfter.definition),
      definitionWithoutParameterFiles(mainBefore.definition),
      'main bodyDefinition outside parameterFiles changed',
    );
    assertEqual(
      definitionWithoutParameterFiles(betaAfter.definition),
      definitionWithoutParameterFiles(betaBefore.definition),
      'beta bodyDefinition outside parameterFiles changed',
    );
    assertEqual(mainAfter.state.buildInfo?.gitCommit, COMMIT_V2, 'main checkpoint buildInfo after update');
    assertEqual(betaAfter.state.buildInfo?.gitCommit, COMMIT_V2, 'beta checkpoint buildInfo after update');
    assertEqual(mainAfter.state.snapshot?.simulatedSeconds, simBefore, 'main simulatedSeconds changed during reload');
    assertEqual(betaAfter.state.snapshot?.simulatedSeconds, simBetaBefore, 'beta simulatedSeconds changed during reload');

    const dlcAfter = verifyDlcLinks();
    ev.dlcLinksAfter = dlcAfter.map((entry) => ({ rel: entry.rel, target: entry.actual, valid: entry.valid }));
    for (const entry of dlcAfter) assert(entry.valid, `DLC link broken after v2 update: ${entry.rel}`);

    const bodiesBytesAfter = readFileSync(BODIES_JSON);
    const sessionsAfter = readJson(BODIES_JSON).sessions;
    ev.sessionsPreserved = isDeepStrictEqual(sessionsAfter, sessionsBefore);
    ev.bodiesJsonBytesUnchanged = sha256Buffer(bodiesBytesAfter) === sha256Buffer(bodiesBytesBefore);
    assertEqual(sessionsAfter, sessionsBefore, 'bodies.json sessions after v2 update');
    assert(ev.bodiesJsonBytesUnchanged, 'bodies.json bytes changed during v2 update');

    for (const [port, id] of [[3210, 'act-cross-1'], [3210, 'act-cross-2'], [3211, 'act-beta-1']]) {
      const action = await getGatewayAction(port, id);
      assertEqual(action.status, 200, `GET action ${id} after update`);
      assertEqual(action.json?.status, 'queued', `action ${id} not preserved queued across reload`);
      assertEqual(action.json?.appliedAtSimulatedSeconds ?? null, null, `action ${id} applied during reload`);
    }

    const stateMainBeforeTick = await getState(3210);
    const stateBetaBeforeTick = await getState(3211);
    assertEqual(stateMainBeforeTick.status, 200, 'main state before post-reload tick');
    assertEqual(stateBetaBeforeTick.status, 200, 'beta state before post-reload tick');
    const dlcTicksMainBefore = stateMainBeforeTick.json?.parts?.sexualResponse?.ticks ?? null;
    const dlcTicksBetaBefore = stateBetaBeforeTick.json?.parts?.sexualResponse?.ticks ?? null;
    ev.dlcTicksBeforePostReloadTick = { main: dlcTicksMainBefore, beta: dlcTicksBetaBefore };

    const tickMainAfter = await postGateway(3210, '/tick', {});
    const tickBetaAfter = await postGateway(3211, '/tick', {});
    ev.postReloadTicks = { main: tickMainAfter.status, beta: tickBetaAfter.status };
    assertEqual(tickMainAfter.status, 200, 'main post-reload tick status');
    assertEqual(tickBetaAfter.status, 200, 'beta post-reload tick status');

    const healthMainAfterTick = await getHealth(3210);
    const healthBetaAfterTick = await getHealth(3211);
    const expectedMainSim = simBefore + 60;
    const expectedBetaSim = simBetaBefore + 60;
    ev.simulatedSecondsAfterTick = {
      main: healthMainAfterTick.json?.simulatedSeconds ?? null,
      beta: healthBetaAfterTick.json?.simulatedSeconds ?? null,
    };
    assertEqual(healthMainAfterTick.json?.simulatedSeconds, expectedMainSim, 'main simulatedSeconds across reload boundary');
    assertEqual(healthBetaAfterTick.json?.simulatedSeconds, expectedBetaSim, 'beta simulatedSeconds across reload boundary');
    assert(healthMainAfterTick.json?.simulatedSeconds > simBefore, 'main simulatedSeconds not monotonic');
    assert(healthBetaAfterTick.json?.simulatedSeconds > simBetaBefore, 'beta simulatedSeconds not monotonic');
    assertEqual(healthMainAfterTick.json?.pendingActions, 0, 'main pendingActions after tick');
    assertEqual(healthBetaAfterTick.json?.pendingActions, 0, 'beta pendingActions after tick');

    const stateMainAfterTick = await getState(3210);
    const stateBetaAfterTick = await getState(3211);
    const probeMain = stateMainAfterTick.json?.parts?.e2eProbe;
    const probeBeta = stateBetaAfterTick.json?.parts?.e2eProbe;
    assertEqual(probeMain?.revision, 'v2', 'main probe revision after tick');
    assertEqual(probeBeta?.revision, 'v2', 'beta probe revision after tick');
    assertEqual(probeMain?.offset, 4.25, 'main override preserved in running state');
    assertEqual(probeBeta?.offset, 1.5, 'beta default offset preserved in running state');
    assertEqual(probeMain?.alphaValue, 3.25, 'main newAlpha default applied in v2');
    assertEqual(probeMain?.betaValue, 4.5, 'main newBeta default applied in v2');
    assertEqual(probeBeta?.alphaValue, 3.25, 'beta newAlpha default applied in v2');
    assertEqual(probeBeta?.betaValue, 4.5, 'beta newBeta default applied in v2');
    const mainApplied = Array.isArray(probeMain?.applied) ? probeMain.applied : [];
    const betaApplied = Array.isArray(probeBeta?.applied) ? probeBeta.applied : [];
    const count = (list, id) => list.filter((entry) => entry === id).length;
    ev.appliedCounts = {
      main: Object.fromEntries(queuedMainIds.map((id) => [id, count(mainApplied, id)])),
      beta: { 'act-beta-1': count(betaApplied, 'act-beta-1') },
    };
    for (const id of queuedMainIds) assertEqual(count(mainApplied, id), 1, `main applied count for ${id}`);
    assertEqual(count(betaApplied, 'act-beta-1'), 1, 'beta applied count for act-beta-1');
    for (const [port, id, expectedSim] of [
      [3210, 'act-cross-1', expectedMainSim],
      [3210, 'act-cross-2', expectedMainSim],
      [3211, 'act-beta-1', expectedBetaSim],
    ]) {
      const action = await getGatewayAction(port, id);
      assertEqual(action.json?.status, 'applied', `action ${id} final status`);
      assertEqual(action.json?.appliedAtSimulatedSeconds, expectedSim, `action ${id} appliedAtSimulatedSeconds`);
    }

    const dlcMain = stateMainAfterTick.json?.parts?.sexualResponse;
    const dlcBeta = stateBetaAfterTick.json?.parts?.sexualResponse;
    ev.dlcTicksAfterPostReloadTick = { main: dlcMain?.ticks ?? null, beta: dlcBeta?.ticks ?? null };
    assertEqual(dlcMain?.ticks, dlcTicksMainBefore + 1, 'DLC module tick advance on main');
    assertEqual(dlcBeta?.ticks, dlcTicksBetaBefore + 1, 'DLC module tick advance on beta');
    assertEqual(dlcMain?.lastSimulatedSeconds, expectedMainSim, 'DLC lastSimulatedSeconds main');
    assertEqual(dlcBeta?.lastSimulatedSeconds, expectedBetaSim, 'DLC lastSimulatedSeconds beta');

    ctx.postE07Sim = { main: expectedMainSim, beta: expectedBetaSim };
    ev.detail = `热重载 succeeded；web pid/hostPid=${hostPidBefore} 未变、bystander=1；running/installed commit=${COMMIT_V2}、writeFrozen=false；main/beta 冻结键 ${ev.frozenKeysBefore.main}/${ev.frozenKeysBefore.beta} -> ${ev.frozenKeysAfter.main}/${ev.frozenKeysAfter.beta}，仅新增 newAlpha/newBeta 且原值/个体覆盖/会话路由/DLC 软链不变；3 个跨重载动作各 applied 恰好 1 次，主/副 simulatedSeconds ${simBefore}/${simBetaBefore} -> ${expectedMainSim}/${expectedBetaSim}`;
  });
}

async function runE08() {
  return runCheck('E08', 'opId 幂等重放验证', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    assert(ctx.v2UpdateResult, 'E07 v2 result unavailable');
    const statusBefore = await cliStatus(web, { json: true });
    const generationBefore = statusBefore.status?.running?.generationId ?? null;
    const stateHashesBefore = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    const replay = await pluginCli(web, 'update', [
      '--version', 'v2',
      '--allow-backfill',
      '--op-id', 'op-v2-live',
    ], { timeoutMs: 60_000 });
    ev.exitCode = replay.code;
    assertEqual(replay.code, 0, 'idempotent replay exit code');
    const value = parseJsonOutput(replay, 'idempotent replay');
    ev.outcome = value.outcome;
    assertEqual(value.outcome, 'succeeded', 'idempotent replay outcome');
    ev.completedAtMs = value.completedAtMs ?? null;
    ev.originalCompletedAtMs = ctx.v2UpdateResult.completedAtMs ?? null;
    assertEqual(value.completedAtMs, ctx.v2UpdateResult.completedAtMs, 'replay returned different cached result');
    assertEqual(value.generationId, ctx.v2UpdateResult.generationId, 'replay result generationId mismatch');
    const statusAfter = await cliStatus(web, { json: true });
    const generationAfter = statusAfter.status?.running?.generationId ?? null;
    ev.generationBefore = generationBefore;
    ev.generationAfter = generationAfter;
    assertEqual(generationAfter, generationBefore, 'idempotent replay triggered HMR reload');
    assertEqual(runningCommit(statusAfter.status), COMMIT_V2, 'running build after replay');
    assertEqual(statusAfter.status?.running?.writeFrozen, false, 'writeFrozen after replay');
    assertEqual(readBystanderBoots().length, 1, 'bystander count after replay');
    assertEqual(web.proc.exitCode, null, 'web exited during replay');
    const stateHashesAfter = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    assertEqual(stateHashesAfter, stateHashesBefore, 'formal states changed during idempotent replay');
    ev.detail = `同一 op-id op-v2-live 重放退出码 0，返回缓存结果 completedAtMs=${ev.completedAtMs}；running generationId 保持 ${generationBefore} 未变，bystander 仍为 1，状态哈希未变`;
  });
}

async function runE09() {
  return runCheck('E09', '故障注入 1：候选包语法/模块损坏在离线预检阶段直接拦截', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    const badSource = makeSourceVariant('v3-bad-syntax', {
      revision: 'v2',
      version: 'v2',
      parameters: 'v2',
      syntaxError: true,
    });
    const staged = await stageBundle(badSource, 'v3-bad-syntax', COMMIT_BAD_SYNTAX, '0.2.0');
    ctx.staged.v3Bad = staged;
    const statusBefore = await cliStatus(web, { json: true });
    const generationBefore = statusBefore.status?.running?.generationId ?? null;
    const hashesBefore = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    const update = await pluginCli(web, 'update', [
      '--version', 'v3-bad-syntax',
      '--op-id', 'op-v3-bad-syntax',
    ], { timeoutMs: 120_000 });
    ev.updateExitCode = update.code;
    assert(update.code !== 0, 'v3-bad-syntax update must fail with nonzero exit code');
    const value = parseJsonOutput(update, 'v3-bad-syntax update');
    ev.outcome = value.outcome;
    assertEqual(value.outcome, 'rejected', 'v3-bad-syntax update outcome');
    const filtered = parseFilterableReport(value);
    const codes = [...new Set(filtered.blockers.map((entry) => entry.code))];
    const messages = filtered.blockers.map((entry) => String(entry.message ?? ''));
    ev.blockerCodes = codes;
    const syntaxRejected = codes.some((code) => [
      'candidate-import-failed',
      'module-describe-failed',
      'missing-module-script',
      'preflight-failed',
    ].includes(code)) || messages.some((message) => /syntax|unexpected|import failed|preflight/i.test(message));
    ev.syntaxRejected = syntaxRejected;
    assert(syntaxRejected, `preflight did not report syntax/import failure: ${preview(filtered.blockers)}`);
    const statusAfter = await cliStatus(web, { json: true });
    ev.generationUnchanged = (statusAfter.status?.running?.generationId ?? null) === generationBefore;
    assert(ev.generationUnchanged, 'v2 generation changed after bad syntax rejection');
    assertEqual(runningCommit(statusAfter.status), COMMIT_V2, 'running build after bad syntax rejection');
    assertEqual(statusAfter.status?.running?.writeFrozen, false, 'writeFrozen after bad syntax rejection');
    const hashesAfter = {
      main: sha256Buffer(readFileSync(MAIN_STATE)),
      beta: sha256Buffer(readFileSync(BETA_STATE)),
    };
    assertEqual(hashesAfter, hashesBefore, 'state changed during bad syntax rejection');
    assertEqual(web.proc.exitCode, null, 'web exited after bad syntax rejection');
    assertEqual(readBystanderBoots().length, 1, 'bystander count changed after bad syntax rejection');
    ev.detail = `v3-bad-syntax 在离线预检被拦截（exit=${update.code}, outcome=rejected, blockers=${codes.join(',')}），v2 generationId 保持 ${generationBefore}，状态与宿主未变`;
  });
}

async function runE10() {
  return runCheck('E10', '故障注入 2：切换后激活期失败自动全量回滚且不覆盖 v2 后续新写入', async (ev) => {
    const web = ctx.web;
    assert(web, 'web not running');
    const failSource = makeSourceVariant('v3-activate-fail', {
      revision: 'v2',
      version: 'v2',
      parameters: 'v2',
      activateFail: true,
    });
    const staged = await stageBundle(failSource, 'v3-activate-fail', COMMIT_FAIL, '0.3.0');
    ctx.staged.v3Fail = staged;

    const v2ArchivePath = join(UPDATER_HOME, 'backups', 'op-v2-live', 'archives', 'main.body-state.json');
    assert(existsSync(v2ArchivePath), 'op-v2-live archive missing');
    const v2ArchiveSim = readJson(v2ArchivePath).snapshot.simulatedSeconds;
    ev.v2ArchiveSim = v2ArchiveSim;

    const preTick = await postGateway(3210, '/tick', {});
    ev.v2SecondTickStatus = preTick.status;
    assertEqual(preTick.status, 200, 'v2 second tick status');
    const healthBefore = await getHealth(3210);
    const betaHealthBefore = await getHealth(3211);
    const simBeforeV3Fail = healthBefore.json?.simulatedSeconds;
    const betaSimBeforeV3Fail = betaHealthBefore.json?.simulatedSeconds;
    ev.simBeforeV3Fail = simBeforeV3Fail;
    ev.betaSimBeforeV3Fail = betaSimBeforeV3Fail;
    assert(Number.isSafeInteger(simBeforeV3Fail), 'simBeforeV3Fail unavailable');
    assert(simBeforeV3Fail > v2ArchiveSim, `v2 progress did not advance past old backup: ${simBeforeV3Fail} <= ${v2ArchiveSim}`);

    const statusBefore = await cliStatus(web, { json: true });
    const generationBefore = statusBefore.status?.running?.generationId ?? null;
    const hostPidBefore = statusBefore.status?.hostPid ?? null;
    const bootsBefore = readBystanderBoots().length;
    ev.generationBefore = generationBefore;
    ev.hostPidBefore = hostPidBefore;
    ev.bystanderBefore = bootsBefore;

    const update = await pluginCli(web, 'update', [
      '--version', 'v3-activate-fail',
      '--op-id', 'op-v3-fail',
    ], { timeoutMs: 120_000 });
    ev.updateExitCode = update.code;
    assert(update.code !== 0, 'v3-activate-fail update must return nonzero exit code');
    const value = parseJsonOutput(update, 'v3-activate-fail update');
    ev.outcome = value.outcome;
    ev.failureStage = value.failureStage ?? null;
    ev.errorCode = value.error?.code ?? value.reason ?? null;
    ev.rollbackInfo = {
      ok: value.rollback?.ok ?? null,
      restoredPlugin: value.rollback?.restoredPlugin ?? null,
      restoredArchiveCount: Array.isArray(value.rollback?.restoredArchives) ? value.rollback.restoredArchives.length : null,
      errors: Array.isArray(value.rollback?.errors) ? value.rollback.errors.length : null,
    };
    assertEqual(value.outcome, 'rolled-back', 'v3-activate-fail outcome');
    assertEqual(value.ok, false, 'v3-activate-fail ok');
    assertEqual(value.rollback?.ok, true, 'rollback ok');
    assertEqual(value.rollback?.restoredPlugin, true, 'rollback restoredPlugin');
    assert(Array.isArray(value.rollback?.restoredArchives) && value.rollback.restoredArchives.length > 0, 'rollback restored no archives');
    assertEqual(value.rollback?.errors ?? [], [], 'rollback errors');

    assertEqual(web.proc.exitCode, null, 'web exited during rollback');
    await delay(300);
    const bootsAfter = readBystanderBoots().length;
    ev.bystanderAfter = bootsAfter;
    assertEqual(bootsAfter, bootsBefore, 'bystander restarted during rollback');

    const statusAfter = await cliStatus(web, { json: true });
    ev.runningCommit = runningCommit(statusAfter.status);
    ev.installedCommit = installedCommit(statusAfter.status);
    ev.installedForm = statusAfter.status?.installed?.form ?? null;
    ev.runningWriteFrozen = statusAfter.status?.running?.writeFrozen ?? null;
    ev.lastReloadOutcome = statusAfter.status?.lastReload?.outcome ?? null;
    ev.lastReloadOpId = statusAfter.status?.lastReload?.opId ?? null;
    ev.hostPidAfter = statusAfter.status?.hostPid ?? null;
    assertEqual(ev.runningCommit, COMMIT_V2, 'running build after rollback');
    assertEqual(ev.installedCommit, COMMIT_V2, 'installed build after rollback');
    assertEqual(ev.installedForm, 'managed-directory', 'installed form after rollback');
    assertEqual(ev.runningWriteFrozen, false, 'writeFrozen after rollback');
    assertEqual(ev.lastReloadOutcome, 'rolled-back', 'lastReload outcome after rollback');
    assertEqual(ev.lastReloadOpId, 'op-v3-fail', 'lastReload opId after rollback');
    assertEqual(ev.hostPidAfter, hostPidBefore, 'hostPid changed during rollback');
    for (const bodyId of ['main', 'beta']) {
      const body = bodyOfStatus(statusAfter.status, bodyId);
      ev[`body${bodyId === 'main' ? 'Main' : 'Beta'}Ready`] = body?.ready === true && body?.active === true;
      assertEqual(body?.ready, true, `${bodyId} ready after rollback`);
      assertEqual(body?.active, true, `${bodyId} active after rollback`);
    }

    const healthAfter = {};
    for (const [bodyId, port, bound] of [['main', 3210, 'sess-bound-live'], ['beta', 3211, 'sess-beta-live']]) {
      const response = await getHealth(port);
      healthAfter[bodyId] = {
        status: response.status,
        buildInfoGitCommit: response.json?.buildInfo?.gitCommit ?? null,
        writeFrozen: response.json?.writeFrozen ?? null,
        active: response.json?.active ?? null,
        dormant: response.json?.dormant ?? null,
        boundSessionId: response.json?.boundSessionId ?? null,
        simulatedSeconds: response.json?.simulatedSeconds ?? null,
      };
      assertEqual(response.status, 200, `${bodyId} health after rollback`);
      assertEqual(healthAfter[bodyId].buildInfoGitCommit, COMMIT_V2, `${bodyId} health commit after rollback`);
      assertEqual(healthAfter[bodyId].writeFrozen, false, `${bodyId} writeFrozen after rollback`);
      assertEqual(healthAfter[bodyId].active, true, `${bodyId} active after rollback`);
      assertEqual(healthAfter[bodyId].dormant, false, `${bodyId} dormant after rollback`);
      assertEqual(healthAfter[bodyId].boundSessionId, bound, `${bodyId} binding after rollback`);
    }
    ev.healthAfterRollback = healthAfter;
    assertEqual(healthAfter.main.simulatedSeconds, simBeforeV3Fail, 'main simulatedSeconds after rollback');
    assertEqual(healthAfter.beta.simulatedSeconds, betaSimBeforeV3Fail, 'beta simulatedSeconds after rollback');

    const mainAfter = stateParamSnapshot(MAIN_STATE);
    const betaAfter = stateParamSnapshot(BETA_STATE);
    ev.postRollbackSim = mainAfter.state.snapshot?.simulatedSeconds ?? null;
    assertEqual(ev.postRollbackSim, simBeforeV3Fail, 'disk main simulatedSeconds after rollback');
    assertEqual(betaAfter.state.snapshot?.simulatedSeconds, betaSimBeforeV3Fail, 'disk beta simulatedSeconds after rollback');
    assertEqual(mainAfter.state.buildInfo?.gitCommit, COMMIT_V2, 'disk main buildInfo after rollback');
    assertEqual(mainAfter.parameters, { 'e2eProbe.offset': 4.25 }, 'main individual override after rollback');
    assertEqual(mainAfter.parameterFiles[PROBE_PARAM_REF]['e2eProbe.newAlpha'], 3.25, 'v2 frozen newAlpha after rollback');
    assertEqual(mainAfter.parameterFiles[PROBE_PARAM_REF]['e2eProbe.newBeta'], 4.5, 'v2 frozen newBeta after rollback');
    const probeState = mainAfter.state.snapshot?.parts?.e2eProbe;
    assertEqual(probeState?.revision, 'v2', 'main probe revision after rollback');
    const applied = Array.isArray(probeState?.applied) ? probeState.applied : [];
    assertEqual(applied.filter((id) => id === 'act-cross-1').length, 1, 'cross-1 applied count after rollback');
    assertEqual(applied.filter((id) => id === 'act-cross-2').length, 1, 'cross-2 applied count after rollback');

    const v3BackupPath = join(UPDATER_HOME, 'backups', 'op-v3-fail', 'archives', 'main.body-state.json');
    assert(existsSync(v3BackupPath), 'v3-fail consistent archive missing');
    const v3BackupSim = readJson(v3BackupPath).snapshot.simulatedSeconds;
    ev.v3BackupSim = v3BackupSim;
    assertEqual(v3BackupSim, simBeforeV3Fail, 'v3 failure backup simulatedSeconds');
    assert(v2ArchiveSim < v3BackupSim, 'v3 backup is not newer than old v2 archive');
    ev.rollbackUsedLatestConsistentBackup = true;

    const dlcAfterRollback = verifyDlcLinks();
    for (const entry of dlcAfterRollback) assert(entry.valid, `DLC link broken after rollback: ${entry.rel}`);

    const stateBeforeAction = await getState(3210);
    const dlcTicksBeforeAction = stateBeforeAction.json?.parts?.sexualResponse?.ticks ?? null;
    const enqueue = await postGateway(3210, '/actions', {
      id: 'act-after-rollback',
      type: 'e2e_probe_pulse',
      sessionId: 'sess-bound-live',
    });
    ev.postRollbackActionEnqueueStatus = enqueue.status;
    assertEqual(enqueue.status, 202, 'post-rollback action enqueue status');
    assertEqual(enqueue.json?.status, 'queued', 'post-rollback action queued status');
    const tickAfterAction = await postGateway(3210, '/tick', {});
    ev.postRollbackTickStatus = tickAfterAction.status;
    assertEqual(tickAfterAction.status, 200, 'post-rollback tick status');
    const healthAfterAction = await getHealth(3210);
    const expectedPostActionSim = simBeforeV3Fail + 60;
    ev.postActionSim = healthAfterAction.json?.simulatedSeconds ?? null;
    assertEqual(ev.postActionSim, expectedPostActionSim, 'post-rollback tick simulatedSeconds');
    const stateAfterAction = await getState(3210);
    const probeAfterAction = stateAfterAction.json?.parts?.e2eProbe;
    assertEqual(probeAfterAction?.revision, 'v2', 'probe revision after post-rollback action');
    const appliedAfterAction = Array.isArray(probeAfterAction?.applied) ? probeAfterAction.applied : [];
    assertEqual(appliedAfterAction.filter((id) => id === 'act-after-rollback').length, 1, 'post-rollback action applied count');
    assertEqual(appliedAfterAction.filter((id) => id === 'act-cross-1').length, 1, 'cross-1 not duplicated after new tick');
    assertEqual(appliedAfterAction.filter((id) => id === 'act-cross-2').length, 1, 'cross-2 not duplicated after new tick');
    const actionRecord = await getGatewayAction(3210, 'act-after-rollback');
    ev.postRollbackActionStatus = actionRecord.json?.status ?? null;
    assertEqual(ev.postRollbackActionStatus, 'applied', 'post-rollback action receipt status');
    const dlcAfterAction = stateAfterAction.json?.parts?.sexualResponse;
    ev.dlcTicksAfterRollbackAction = dlcAfterAction?.ticks ?? null;
    assertEqual(dlcAfterAction?.ticks, dlcTicksBeforeAction + 1, 'DLC tick after post-rollback action');
    ev.detail = `v3-activate-fail 激活失败后回滚 outcome=rolled-back（exit=${update.code}），web pid/hostPid=${hostPidBefore} 与 bystander=1 未变；running/installed commit=${COMMIT_V2}、lastReload.outcome=rolled-back、writeFrozen=false；main 回滚后 simulatedSeconds=${ev.postRollbackSim} 精确等于失败前 ${simBeforeV3Fail}（v3 档案=${v3BackupSim} > 旧 v2 档案=${v2ArchiveSim}）；回滚后新动作 act-after-rollback 经 tick 正常 applied，simulatedSeconds=${ev.postActionSim}`;
  });
}

async function runE11() {
  return runCheck('E11', '外部软链安装保护与显式 import-baseline 验证', async (ev) => {
    if (ctx.web) {
      await stopWeb(ctx.web);
      ctx.web = null;
    }
    ctx.firstWeb = null;
    const externalRoot = join(WORK, 'external');
    rmSync(externalRoot, { recursive: true, force: true });
    const externalPlugin = join(externalRoot, 'dsh-body');
    const externalDlc = join(externalRoot, 'dsh-body-nsfw');
    const installedPluginBefore = join(DSH_HOME, 'plugins', 'dsh-body');
    assert(lstatSync(installedPluginBefore).isDirectory() && !lstatSync(installedPluginBefore).isSymbolicLink(), 'installed plugin must be real before E11 setup');
    copyTreePreserve(installedPluginBefore, externalPlugin);
    copyTreePreserve(DLC_DIR, externalDlc);
    const externalSnapshotBefore = treeSnapshot(externalRoot);
    ctx.externalSnapshot = externalSnapshotBefore;
    ev.externalTreeEntries = Object.keys(externalSnapshotBefore).length;

    rmSync(installedPluginBefore, { recursive: true, force: true });
    symlinkSync(externalPlugin, installedPluginBefore);
    ev.pluginSymlinkTarget = readlinkSync(installedPluginBefore);
    assertEqual(readlinkSync(join(PROFILE_WEB, 'node_modules', 'dsh-body')), '../../../plugins/dsh-body', 'profile link before E11 web');

    const web = await startWeb('second');
    ctx.web = web;
    addSecret(web.token);
    await delay(250);
    const bootsAtStart = readBystanderBoots().length;
    ev.secondWebPid = web.pid;
    ev.secondWebBystanderBoots = bootsAtStart;

    const statusBefore = await cliStatus(web, { json: true });
    ev.beforeInstalledForm = statusBefore.status?.installed?.form ?? null;
    ev.beforeRunningCommit = runningCommit(statusBefore.status);
    ev.beforeGenerationId = statusBefore.status?.running?.generationId ?? null;
    ev.beforeHostPid = statusBefore.status?.hostPid ?? null;
    assertEqual(ev.beforeInstalledForm, 'symlink', 'status installed form for symlink install');
    assertEqual(ev.beforeRunningCommit, COMMIT_V2, 'running commit with external symlink install');
    assertEqual(bodyOfStatus(statusBefore.status, 'main')?.ready, true, 'main ready with symlink install');
    assertEqual(bodyOfStatus(statusBefore.status, 'beta')?.ready, true, 'beta ready with symlink install');

    const refused = await pluginCli(web, 'update', [
      '--version', 'v2',
      '--op-id', 'op-symlink-refuse',
    ], { timeoutMs: 60_000 });
    ev.refuseExitCode = refused.code;
    assert(refused.code !== 0, 'regular update on symlink install must fail');
    const refusedValue = parseJsonOutput(refused, 'symlink regular update refusal');
    ev.refuseOutcome = refusedValue.outcome;
    ev.refuseReason = refusedValue.reason;
    ev.refuseMessage = refusedValue.blockers?.[0]?.message ?? refusedValue.error?.message ?? '';
    assertEqual(refusedValue.outcome, 'rejected', 'symlink refusal outcome');
    assertEqual(refusedValue.reason, 'shared-or-symlink-install', 'symlink refusal reason');
    assert(String(ev.refuseMessage).includes('--import-baseline'), `refusal message lacks --import-baseline hint: ${ev.refuseMessage}`);
    const lstatAfterRefuse = lstatSync(installedPluginBefore);
    ev.stillSymlinkAfterRefuse = lstatAfterRefuse.isSymbolicLink();
    assert(ev.stillSymlinkAfterRefuse, 'symlink changed by refused update');
    assertEqual(web.proc.exitCode, null, 'web exited after refused update');
    const statusAfterRefuse = await cliStatus(web, { json: true });
    assertEqual(statusAfterRefuse.status?.running?.generationId ?? null, ev.beforeGenerationId, 'generation changed after refused update');
    assertEqual(runningCommit(statusAfterRefuse.status), COMMIT_V2, 'running build after refused update');

    const importResult = await pluginCli(web, 'import-baseline', [
      '--op-id', 'op-import-baseline',
    ], { timeoutMs: 120_000 });
    ev.importExitCode = importResult.code;
    if (importResult.code !== 0) {
      const failed = parseJsonIfAny(importResult);
      ev.importFailure = failed
        ? { outcome: failed.outcome ?? null, errorCode: failed.error?.code ?? null }
        : null;
    }
    assertEqual(
      importResult.code,
      0,
      `import-baseline exit code (outcome=${ev.importFailure?.outcome ?? null} error=${ev.importFailure?.errorCode ?? null} stderr=${redactString(importResult.stderr).slice(0, 400)})`,
    );
    const imported = parseJsonOutput(importResult, 'import-baseline result');
    ev.importOutcome = imported.outcome;
    ev.importKind = imported.kind ?? null;
    ev.importInstalledForm = imported.installedForm ?? null;
    assertEqual(imported.outcome, 'succeeded', 'import-baseline outcome');
    assertEqual(imported.kind, 'import-baseline', 'import-baseline kind');
    assertEqual(imported.installedForm, 'managed-directory', 'import-baseline installedForm');

    const st = lstatSync(installedPluginBefore);
    ev.pluginIsRealDirectoryAfterImport = st.isDirectory() && !st.isSymbolicLink();
    assertEqual(ev.pluginIsRealDirectoryAfterImport, true, 'plugins/dsh-body not materialized as real directory');
    const externalSnapshotAfter = treeSnapshot(externalRoot);
    ev.externalUnchanged = isDeepStrictEqual(externalSnapshotAfter, externalSnapshotBefore);
    assert(ev.externalUnchanged, 'external symlink target tree was modified by import-baseline');
    const dlcAfterImport = verifyDlcLinks();
    ev.dlcLinksAfterImport = dlcAfterImport.map((entry) => ({ rel: entry.rel, target: entry.actual, valid: entry.valid }));
    for (const entry of dlcAfterImport) assert(entry.valid, `DLC link broken after import-baseline: ${entry.rel}`);

    const statusAfterImport = await cliStatus(web, { json: true });
    ev.afterInstalledForm = statusAfterImport.status?.installed?.form ?? null;
    ev.afterRunningCommit = runningCommit(statusAfterImport.status);
    ev.afterInstalledCommit = installedCommit(statusAfterImport.status);
    ev.afterGenerationId = statusAfterImport.status?.running?.generationId ?? null;
    ev.afterWriteFrozen = statusAfterImport.status?.running?.writeFrozen ?? null;
    ev.afterHostPid = statusAfterImport.status?.hostPid ?? null;
    ev.generationChangedOnImport = ev.afterGenerationId !== ev.beforeGenerationId;
    assertEqual(ev.afterInstalledForm, 'managed-directory', 'installed form after import-baseline');
    assertEqual(ev.afterRunningCommit, COMMIT_V2, 'running commit after import-baseline');
    assertEqual(ev.afterInstalledCommit, COMMIT_V2, 'installed commit after import-baseline');
    assertEqual(ev.afterWriteFrozen, false, 'writeFrozen after import-baseline');
    assertEqual(ev.afterHostPid, ev.beforeHostPid, 'hostPid changed during import-baseline');
    assert(ev.generationChangedOnImport, 'import-baseline did not reload runtime generation');
    for (const bodyId of ['main', 'beta']) {
      const body = bodyOfStatus(statusAfterImport.status, bodyId);
      ev[`import${bodyId === 'main' ? 'Main' : 'Beta'}Ready`] = body?.ready === true && body?.active === true;
      assertEqual(body?.ready, true, `${bodyId} ready after import-baseline`);
    }
    assertEqual(web.proc.exitCode, null, 'web exited during import-baseline');
    await delay(250);
    assertEqual(readBystanderBoots().length, bootsAtStart, 'bystander restarted during import-baseline');
    ev.detail = `软链安装常规 update 被拒绝（exit=${refused.code}, ${refusedValue.reason}，提示 --import-baseline）；显式 import-baseline 退出码 0，plugins/dsh-body 物化为真实目录，外部目录 ${ev.externalTreeEntries} 项树快照逐字节/链接零改动，运行时 commit=${COMMIT_V2} 且 generation ${ev.beforeGenerationId} -> ${ev.afterGenerationId}`;
  });
}

function cleanupWorkspace() {
  let entries = [];
  try { entries = readdirSync(WORK); } catch { return; }
  for (const name of entries) {
    const target = resolve(join(WORK, name));
    if (target === resolve(RESULTS_PATH)) continue;
    try { rmSync(target, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

async function main() {
  const startedAt = Date.now();
  let orchestrationError = null;
  try {
    mkdirSync(SOURCES, { recursive: true });
    mkdirSync(EVIDENCE, { recursive: true });
    mkdirSync(join(WORK, 'tmp'), { recursive: true });

    await runE01();
    await runE02();
    await runE03();
    await runE04();
    await runE05();
    await runE06();
    await runE07();
    await runE08();
    await runE09();
    await runE10();
    await runE11();
  } catch (error) {
    orchestrationError = errorMessage(error);
    const elapsed = Number(((Date.now() - startedAt) / 1000).toFixed(2));
    ctx.results.push({
      id: 'ORCH',
      title: '驱动器编排异常',
      status: 'fail',
      detail: orchestrationError,
      evidence: { durationSec: elapsed },
    });
  } finally {
    try {
      if (ctx.web) await stopWeb(ctx.web);
    } catch { /* ignore */ }
    try {
      if (ctx.firstWeb && ctx.firstWeb !== ctx.web) await stopWeb(ctx.firstWeb);
    } catch { /* ignore */ }
    cleanupWorkspace();
  }

  const totals = {
    pass: ctx.results.filter((entry) => entry.status === 'pass').length,
    fail: ctx.results.filter((entry) => entry.status === 'fail').length,
    blocked: ctx.results.filter((entry) => entry.status === 'blocked').length,
    count: ctx.results.length,
  };
  const output = {
    schema: 'dsh-body-updater-e2e-results/1',
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    totals,
    checks: ctx.results,
  };
  mkdirSync(dirname(RESULTS_PATH), { recursive: true });
  writeFileSync(RESULTS_PATH, `${JSON.stringify(sanitizeValue(output), null, 2)}\n`);
  for (const check of ctx.results) {
    console.log(`[${check.status}] ${check.id} ${check.title}: ${check.detail}`);
  }
  console.log(`totals: pass=${totals.pass} fail=${totals.fail} blocked=${totals.blocked} count=${totals.count}`);
  const failed = totals.fail > 0 || totals.blocked > 0 || totals.pass !== 11 || orchestrationError !== null;
  process.exitCode = failed ? 1 : 0;
}

await main();
