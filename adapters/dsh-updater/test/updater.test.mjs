import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apply as applyUpdater } from '../index.js';
import { createUpdateCoordinator, findRuntimeProbe } from '../src/coordinator.js';
import { stageBundle, verifyStagedBundle } from '../src/staging.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TMP_ROOT = join(tmpdir(), 'dsh-body');
const FIXED_NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const UPDATE_GATE_KEY = Symbol.for('dsh-body.updateGate');
const RUNTIME_PROBES_KEY = Symbol.for('dsh-body.runtimeProbes');

const RUNTIME_FILES = [
  'index.js',
  'gateway.js',
  'multibody.js',
  'json-safe.js',
  'tools.js',
  'action-translator.js',
  'notifications.js',
];
const RUNTIME_DIRS = ['gateway', 'lib', 'startup'];
const RUNTIME_EXTRA = [
  'organs/body-inputs/climate-state.js',
  'organs/human-organs/brain/thermoregulation.parameters.json',
];

function makeTempDir(t, prefix) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function copyRuntime(dest) {
  mkdirSync(dest, { recursive: true });
  for (const file of RUNTIME_FILES) {
    cpSync(join(REPO_ROOT, file), join(dest, file));
  }
  for (const dir of RUNTIME_DIRS) {
    cpSync(join(REPO_ROOT, dir), join(dest, dir), { recursive: true });
  }
  for (const rel of RUNTIME_EXTRA) {
    const target = join(dest, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(REPO_ROOT, ...rel.split('/')), target);
  }
}

function createSourcePackage(dest, { version = '0.2.0', modules = {}, parameterFiles = {} } = {}) {
  copyRuntime(dest);
  writeFileSync(join(dest, 'package.json'), `${JSON.stringify({
    name: 'dsh-body',
    version,
    private: true,
    type: 'module',
    main: './index.js',
    exports: { '.': './index.js' },
  }, null, 2)}\n`);
  for (const [rel, content] of Object.entries(modules)) {
    const target = join(dest, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  for (const [rel, data] of Object.entries(parameterFiles)) {
    const target = join(dest, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`);
  }
  return dest;
}

function probeParameters(extra = []) {
  return {
    schemaVersion: 1,
    owner: 'probe',
    parameters: [
      { id: 'probe.alpha', value: 1.5, unit: 'ratio', status: 'design', source: null, note: 'alpha' },
      { id: 'probe.beta', value: 2.5, unit: 'ratio', status: 'design', source: null, note: 'beta' },
      { id: 'probe.gamma', value: 3.5, unit: 'ratio', status: 'design', source: null, note: 'gamma' },
      { id: 'probe.delta', value: 4.5, unit: 'ratio', status: 'design', source: null, note: 'delta' },
      { id: 'probe.epsilon', value: 5.5, unit: 'ratio', status: 'design', source: null, note: 'epsilon' },
      ...extra,
    ],
  };
}

function probeModuleSource({
  actionTypes = ['probe_action'],
  requireIds = ['probe.alpha', 'probe.delta', 'probe.epsilon'],
} = {}) {
  return `
import { loadParameters, requireParameter } from '../lib/parameters.js';
const params = loadParameters(new URL('./probe.parameters.json', import.meta.url));
export const id = 'probe';
export const actionTypes = ${JSON.stringify(actionTypes)};
export const initialState = { rounds: [], applied: [], seen: {} };
export const fields = {};
export function heartbeat(io) {
  const prev = io.read('probe') ?? {};
  const rounds = [...(prev.rounds ?? []), { t: io.simulatedSeconds, ids: io.actions.map((action) => action.id) }];
  const applied = [...(prev.applied ?? [])];
  for (const action of io.actions) applied.push(action.id);
  const seen = { ...(prev.seen ?? {}) };
  for (const id of ${JSON.stringify(requireIds)}) {
    seen[id] = requireParameter(params, id);
  }
  io.write({ ...prev, rounds, applied, seen });
}
`;
}

function fragileModuleSource({ failOutsidePreflight = false } = {}) {
  const guard = failOutsidePreflight
    ? `
import { fileURLToPath as __fileURLToPath } from 'node:url';
if (!__fileURLToPath(import.meta.url).includes('dsh-body-preflight-')) {
  throw new Error('simulated activation failure in body-2 candidate');
}
`
    : '';
  return `${guard}
export const id = 'fragile';
export const actionTypes = ['fragile_action'];
export const initialState = { rounds: [], applied: [] };
export const fields = {};
export function heartbeat(io) {
  const prev = io.read('fragile') ?? {};
  const rounds = [...(prev.rounds ?? []), { t: io.simulatedSeconds, ids: io.actions.map((action) => action.id) }];
  const applied = [...(prev.applied ?? []), ...io.actions.map((action) => action.id)];
  io.write({ ...prev, rounds, applied });
}
`;
}

function buildProbePackage(dir, {
  version = '0.2.0',
  module = probeModuleSource(),
  params = probeParameters(),
} = {}) {
  return createSourcePackage(dir, {
    version,
    modules: { 'modules/probe.mjs': module },
    parameterFiles: { 'modules/probe.parameters.json': params },
  });
}

function buildMultiPackage(dir, {
  version = '0.2.0',
  fragileFail = false,
  module = probeModuleSource(),
  params = probeParameters(),
} = {}) {
  return createSourcePackage(dir, {
    version,
    modules: {
      'modules/probe.mjs': module,
      'modules/fragile.mjs': fragileModuleSource({ failOutsidePreflight: fragileFail }),
    },
    parameterFiles: { 'modules/probe.parameters.json': params },
  });
}

function installBaseline({ root, pluginsDir, sourceDir, version = '0.2.0', commit = 'basecommit' }) {
  const stagingHome = join(root, '.baseline-home');
  const staged = stageBundle({
    sourceDir,
    updaterHome: stagingHome,
    bundleId: 'baseline-install',
    packageVersion: version,
    gitCommit: commit,
    now: FIXED_NOW,
  });
  const target = join(pluginsDir, 'dsh-body');
  rmSync(target, { recursive: true, force: true });
  mkdirSync(pluginsDir, { recursive: true });
  cpSync(staged.bundleDir, target, { recursive: true });
  return target;
}

function seedArchive(raw, {
  boundSessionId,
  simulatedSeconds,
  wallTimeMs = Date.now(),
  pending = [],
  activeBatch = false,
}) {
  raw.active = true;
  raw.wallTimeMs = wallTimeMs;
  raw.boundSessionId = boundSessionId;
  raw.snapshot = {
    ...(raw.snapshot ?? {}),
    simulatedSeconds,
    parts: raw.snapshot?.parts ?? {},
  };
  raw.notifications = [];
  raw.pendingActionIds = pending.map((entry) => entry.id);
  raw.actions = {};
  for (const entry of pending) {
    raw.actions[entry.id] = {
      id: entry.id,
      type: entry.type,
      action: { id: entry.id, type: entry.type, sessionId: boundSessionId },
      payloadDigest: null,
      status: 'queued',
      effectiveAt: entry.effectiveAt,
      receivedAtWallTimeMs: wallTimeMs,
      queuedAtSimulatedSeconds: simulatedSeconds,
      batchId: null,
      attempts: 0,
      lastError: null,
      appliedAtSimulatedSeconds: null,
      appliedAtWallTimeMs: null,
      failedReason: null,
    };
  }
  raw.lastEffectiveAt = pending.length
    ? Math.max(...pending.map((entry) => entry.effectiveAt))
    : 0;
  if (activeBatch) {
    const target = simulatedSeconds + 60;
    raw.activeBatch = {
      id: target,
      targetSimulatedSeconds: target,
      targetWallTimeMs: wallTimeMs + 60_000,
      startedAtWallTimeMs: wallTimeMs,
      actionIds: pending.map((entry) => entry.id),
      attempts: 0,
      lastError: null,
    };
  } else {
    raw.activeBatch = null;
  }
  return raw;
}

async function createV3Archive({
  root,
  sourceDir,
  statePath,
  scripts,
  profile = {
    weightKg: 58,
    heightCm: 165,
    bodyFatPercent: null,
    timezoneOffsetMin: null,
    lactating: false,
  },
  parameters = {},
  patch = () => {},
}) {
  const createDir = join(root, 'creation');
  mkdirSync(createDir, { recursive: true });
  mkdirSync(dirname(statePath), { recursive: true });
  const creationPath = join(createDir, `body-${Math.random().toString(36).slice(2)}.json`);
  const relScripts = scripts.map((absPath) => relative(createDir, absPath).split('\\').join('/'));
  writeFileSync(creationPath, `${JSON.stringify({
    schemaVersion: 1,
    scripts: relScripts,
    startupScripts: [],
    catchUpMinutes: 0,
    scriptTimeoutMs: 5000,
    profile,
    parameters,
  }, null, 2)}\n`);
  const { createBody } = await import(pathToFileURL(join(sourceDir, 'gateway', 'creation.js')).href);
  await createBody({ creationPath, statePath });
  const raw = JSON.parse(readFileSync(statePath, 'utf8'));
  patch(raw);
  writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`);
  return raw;
}

function createHostContext(home) {
  const registeredTools = new Map();
  const effects = [];
  const listeners = new Map();
  const agents = new Map();
  const ctx = {
    get(service) {
      if (service === 'profileContext') return { home };
      if (service === 'agents') return agents;
      return null;
    },
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    inject(_deps, callback) {
      callback({ get: () => null, effect: ctx.effect });
    },
    tools: {
      register(definition) {
        registeredTools.set(definition.name, definition);
        return () => {
          if (registeredTools.get(definition.name) === definition) registeredTools.delete(definition.name);
        };
      },
    },
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => listeners.get(eventName)?.delete(handler);
    },
  };
  return {
    ctx,
    registeredTools,
    effects,
    agents,
    async dispose() {
      for (const disposer of effects.splice(0).reverse()) {
        await disposer?.();
      }
    },
  };
}

class SimulatedDshHost {
  constructor({
    root,
    dshHome,
    pluginsDir = join(dshHome, 'plugins'),
    rootStatePath = join(dshHome, 'dsh-body', 'body-state.json'),
    pluginConfig = {},
  }) {
    this.root = root;
    this.dshHome = dshHome;
    this.pluginsDir = pluginsDir;
    this.rootStatePath = rootStatePath;
    this.pluginConfig = { statePath: rootStatePath, manifestPath: null, port: 0, ...pluginConfig };
    this.copiesRoot = join(root, 'runtime-copies');
    this.generation = 0;
    this.reconcileCalls = 0;
    this.mountCalls = 0;
    this.current = null;
    this.failNextMount = null;
  }

  async mount(reason = 'manual') {
    this.mountCalls += 1;
    const gen = ++this.generation;
    if (this.failNextMount) {
      const failure = this.failNextMount;
      this.failNextMount = null;
      throw failure;
    }
    const installedDir = join(this.pluginsDir, 'dsh-body');
    const genDir = join(this.copiesRoot, `gen-${gen}`);
    rmSync(genDir, { recursive: true, force: true });
    mkdirSync(this.copiesRoot, { recursive: true });
    cpSync(installedDir, genDir, { recursive: true, dereference: true });
    const host = createHostContext(this.dshHome);
    const moduleUrl = `${pathToFileURL(join(genDir, 'index.js')).href}?gen=${gen}`;
    const mod = await import(moduleUrl);
    const mount = { gen, genDir, host, module: mod, reason };
    this.current = mount;
    try {
      await mod.applyDshBodyPlugin(host.ctx, this.pluginConfig);
    } catch (error) {
      if (this.current === mount) this.current = null;
      await host.dispose();
      throw error;
    }
    return mount;
  }

  async unload() {
    const previous = this.current;
    this.current = null;
    if (previous) await previous.host.dispose();
  }

  async start() {
    await this.unload();
    return this.mount('start');
  }

  async reconcile(ids) {
    this.reconcileCalls += 1;
    if (Array.isArray(ids) && !ids.includes('dsh-body')) return undefined;
    await this.unload();
    await this.mount('reconcile');
    return undefined;
  }

  async dispose() {
    await this.unload();
  }

  probe() {
    return findRuntimeProbe(this.rootStatePath);
  }
}

function setupTelemetryCleanup(t, root) {
  const previousGate = globalThis[UPDATE_GATE_KEY];
  t.after(() => {
    if (previousGate === undefined) delete globalThis[UPDATE_GATE_KEY];
    else globalThis[UPDATE_GATE_KEY] = previousGate;
    const probes = globalThis[RUNTIME_PROBES_KEY];
    if (!probes) return;
    for (const [key, probe] of [...probes.entries()]) {
      if ((typeof key === 'string' && key.startsWith(root))
        || (typeof probe?.rootStatePath === 'string' && probe.rootStatePath.startsWith(root))) {
        probes.delete(key);
      }
    }
  });
}

function makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host }) {
  return createUpdateCoordinator({
    dshHome,
    pluginsDir,
    rootStatePath,
    updaterHome,
    reconcileFn: (ids) => host.reconcile(ids),
    now: () => FIXED_NOW,
  });
}

function stageCandidate({ sourceDir, updaterHome, bundleId, version, commit }) {
  return stageBundle({
    sourceDir,
    updaterHome,
    bundleId,
    packageVersion: version,
    gitCommit: commit,
    now: FIXED_NOW,
  });
}

function parseState(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function setPackageCommit(dir, commit) {
  const pkgPath = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.dshBodyBuild = { gitCommit: commit };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

function snapshotTree(dir) {
  const result = {};
  function visit(absolute, rel) {
    for (const name of readdirSync(absolute).sort()) {
      const childAbsolute = join(absolute, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stats = lstatSync(childAbsolute);
      if (stats.isSymbolicLink()) {
        result[childRel] = `symlink:${readlinkSync(childAbsolute)}`;
      } else if (stats.isDirectory()) {
        visit(childAbsolute, childRel);
      } else if (stats.isFile()) {
        result[childRel] = sha256(readFileSync(childAbsolute));
      }
    }
  }
  visit(dir, '');
  return result;
}

test('stageBundle writes manifest, build markers and rejects tampered bundle bytes', (t) => {
  const root = makeTempDir(t, 'updater-stage-');
  const sourceDir = join(root, 'candidate-src');
  const updaterHome = join(root, 'updater-home');
  buildProbePackage(sourceDir, { version: '0.2.0' });
  writeFileSync(join(sourceDir, 'README.md'), '# candidate\n');

  const bundleId = 'v0.3.0-candidate';
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const staged = stageBundle({
    sourceDir,
    updaterHome,
    bundleId,
    packageVersion: '0.3.0',
    gitCommit: commit,
    now: FIXED_NOW,
  });

  assert.equal(staged.ok, true);
  assert.equal(staged.bundleId, bundleId);
  assert.equal(staged.packageName, 'dsh-body');
  assert.equal(staged.packageVersion, '0.3.0');
  assert.equal(staged.gitCommit, commit);
  assert.ok(staged.fileCount > 10);

  const manifestPath = join(updaterHome, 'staging', bundleId, 'manifest.json');
  const manifest = parseState(manifestPath);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.bundleId, bundleId);
  assert.equal(manifest.packageName, 'dsh-body');
  assert.equal(manifest.packageVersion, '0.3.0');
  assert.equal(manifest.gitCommit, commit);
  assert.equal(manifest.createdAt, new Date(FIXED_NOW).toISOString());
  assert.equal(manifest.fileCount, manifest.files.length);
  assert.ok(manifest.files.every((entry) => /^[a-f0-9]{64}$/.test(entry.sha256)));
  const manifestPaths = new Set(manifest.files.map((entry) => entry.path));
  assert.ok(manifestPaths.has('package.json'));
  assert.ok(manifestPaths.has('.deployed-git-revision'));
  assert.ok(manifestPaths.has('modules/probe.mjs'));
  assert.equal(manifestPaths.has('test/anything.mjs'), false);

  const stagedPkg = parseState(join(staged.bundleDir, 'package.json'));
  assert.equal(stagedPkg.version, '0.3.0');
  assert.deepEqual(stagedPkg.dshBodyBuild, { gitCommit: commit });
  assert.equal(readFileSync(join(staged.bundleDir, '.deployed-git-revision'), 'utf8').trim(), commit);

  const verified = verifyStagedBundle(updaterHome, bundleId);
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.manifest, manifest);
  assert.equal(verified.bundleDir, staged.bundleDir);

  const targetFile = join(staged.bundleDir, 'README.md');
  const original = readFileSync(targetFile);
  const tampered = Buffer.from(original);
  tampered[0] = tampered[0] === 0x23 ? 0x21 : 0x23;
  writeFileSync(targetFile, tampered);
  assert.equal(tampered.length, original.length);
  const rejected = verifyStagedBundle(updaterHome, bundleId);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /sha256 mismatch/);

  writeFileSync(targetFile, original);
  assert.equal(verifyStagedBundle(updaterHome, bundleId).ok, true);
  writeFileSync(join(staged.bundleDir, 'unexpected.txt'), 'extra');
  const extra = verifyStagedBundle(updaterHome, bundleId);
  assert.equal(extra.ok, false);
  assert.match(extra.error, /file set differs|unregistered/);
});

test('offline preflight refuses missing frozen params/unset params/lost action handlers, then authorized update backfills only missing keys and preserves state', async (t) => {
  const root = makeTempDir(t, 'updater-main-');
  const dshHome = join(root, 'dsh-home');
  const pluginsDir = join(dshHome, 'plugins');
  const rootStatePath = join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = join(dshHome, 'dsh-body-updater');
  setupTelemetryCleanup(t, root);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const baseCommit = 'a'.repeat(40);
  const candidateCommit = 'b'.repeat(40);
  const overrides = { 'probe.alpha': 11, 'probe.beta': 22 };
  const baselineSource = buildProbePackage(join(root, 'baseline-src'), { version: '0.2.0' });
  const candidateSource = buildProbePackage(join(root, 'candidate-src'), { version: '0.3.0' });
  installBaseline({ root, pluginsDir, sourceDir: baselineSource, version: '0.2.0', commit: baseCommit });

  let paramRef = null;
  let beforeFrozenParamValues = null;
  await createV3Archive({
    root,
    sourceDir: baselineSource,
    statePath: rootStatePath,
    scripts: [join(baselineSource, 'modules', 'probe.mjs')],
    parameters: overrides,
    patch(raw) {
      paramRef = Object.keys(raw.bodyDefinition.parameterFiles)
        .find((ref) => ref.endsWith('probe.parameters.json'));
      assert.ok(paramRef, 'archive must carry the probe parameter file');
      beforeFrozenParamValues = structuredClone(raw.bodyDefinition.parameterFiles[paramRef]);
      assert.equal(beforeFrozenParamValues['probe.delta'], 4.5);
      assert.equal(beforeFrozenParamValues['probe.epsilon'], 5.5);
      delete raw.bodyDefinition.parameterFiles[paramRef]['probe.delta'];
      delete raw.bodyDefinition.parameterFiles[paramRef]['probe.epsilon'];
      seedArchive(raw, {
        boundSessionId: 'sess-main',
        simulatedSeconds: 600,
        pending: [{ id: 'queued-probe-1', type: 'probe_action', effectiveAt: 660 }],
      });
    },
  });

  const host = new SimulatedDshHost({ root, dshHome, pluginsDir, rootStatePath });
  t.after(() => host.dispose());
  await host.start();
  const probeBefore = host.probe();
  assert.ok(probeBefore, 'baseline plugin must register its runtime probe');
  const generationBefore = probeBefore.generationId;
  const beforeUpdateBytes = readFileSync(rootStatePath);
  const beforeUpdateRaw = parseState(rootStatePath);
  const beforeRestDefinition = { ...beforeUpdateRaw.bodyDefinition };
  delete beforeRestDefinition.parameterFiles;

  const coordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });
  const mainBundleId = 'cand-main';
  const targetBuildInfo = {
    packageName: 'dsh-body',
    packageVersion: '0.3.0',
    gitCommit: candidateCommit,
  };
  stageCandidate({
    sourceDir: candidateSource,
    updaterHome,
    bundleId: mainBundleId,
    version: '0.3.0',
    commit: candidateCommit,
  });

  const rejected = await coordinator.runPreflight({ bundleId: mainBundleId, allowBackfill: false });
  assert.equal(rejected.ok, false);
  const missingBlocker = rejected.blockers.find((entry) => entry.code === 'missing-frozen-parameters');
  assert.ok(missingBlocker, 'missing frozen parameters must block preflight');
  assert.equal(missingBlocker.bodyId, 'main');
  assert.deepEqual(missingBlocker.parameterIds, ['probe.delta', 'probe.epsilon']);
  assert.deepEqual(
    missingBlocker.missing.map((entry) => ({
      fileRef: entry.fileRef,
      id: entry.id,
      defaultValue: entry.defaultValue,
      status: entry.status,
      unit: entry.unit,
    })),
    [
      { fileRef: paramRef, id: 'probe.delta', defaultValue: 4.5, status: 'design', unit: 'ratio' },
      { fileRef: paramRef, id: 'probe.epsilon', defaultValue: 5.5, status: 'design', unit: 'ratio' },
    ],
  );
  assert.deepEqual(missingBlocker.byFile, {
    [paramRef]: { 'probe.delta': 4.5, 'probe.epsilon': 5.5 },
  });
  assert.deepEqual(rejected.candidateBuildInfo, targetBuildInfo);
  assert.equal(rejected.bodies.length, 1);
  assert.equal(rejected.bodies[0].bodyId, 'main');
  assert.equal(rejected.bodies[0].overrideCount, 2);
  assert.deepEqual(
    rejected.bodies[0].backfillableMissingKeys.map((entry) => entry.id),
    ['probe.delta', 'probe.epsilon'],
  );
  assert.equal(rejected.bodies[0].trialBoot.ok, false);
  assert.equal(rejected.bodies[0].trialBoot.skipped, true);

  assert.equal(host.probe(), probeBefore, 'preflight must not replace the running runtime');
  assert.equal(host.probe().generationId, generationBefore);
  assert.equal(host.probe().getStatus().writeFrozen, false);
  assert.deepEqual(readFileSync(rootStatePath), beforeUpdateBytes, 'preflight must not modify the formal archive');
  assert.equal(existsSync(join(updaterHome, 'backups')), false, 'preflight must not create transaction backups');

  const unsetSource = buildProbePackage(join(root, 'candidate-unset-src'), {
    version: '0.3.0-unset',
    module: probeModuleSource({
      requireIds: ['probe.alpha', 'probe.delta', 'probe.epsilon', 'probe.unsetThing'],
    }),
    params: probeParameters([{
      id: 'probe.unsetThing',
      value: null,
      unit: 'ratio',
      status: 'unset',
      source: null,
      note: 'intentionally unset',
    }]),
  });
  stageCandidate({
    sourceDir: unsetSource,
    updaterHome,
    bundleId: 'cand-unset',
    version: '0.3.0-unset',
    commit: 'c'.repeat(40),
  });
  const unsetPreflight = await coordinator.runPreflight({ bundleId: 'cand-unset', allowBackfill: true });
  assert.equal(unsetPreflight.ok, false);
  assert.equal(unsetPreflight.blockers.some((entry) => entry.code === 'missing-frozen-parameters'), false);
  const unsetBlocker = unsetPreflight.blockers.find((entry) => entry.code === 'missing-unset-parameter');
  assert.ok(unsetBlocker, 'unset candidate parameter must block even with allowBackfill');
  assert.equal(unsetBlocker.parameterId, 'probe.unsetThing');
  assert.equal(unsetBlocker.defaultValue, null);
  assert.equal(unsetBlocker.status, 'unset');
  assert.deepEqual(
    unsetPreflight.bodies[0].backfillableMissingKeys.map((entry) => entry.id),
    ['probe.delta', 'probe.epsilon'],
  );
  assert.equal(Object.hasOwn(unsetPreflight.bodies[0].backfillPatch[paramRef], 'probe.unsetThing'), false);
  assert.equal(unsetPreflight.bodies[0].trialBoot.skipped, true);
  assert.equal(host.probe(), probeBefore);
  assert.deepEqual(readFileSync(rootStatePath), beforeUpdateBytes);

  const noHandlerSource = buildProbePackage(join(root, 'candidate-nohandler-src'), {
    version: '0.3.0-nohandler',
    module: probeModuleSource({ actionTypes: [], requireIds: ['probe.alpha'] }),
  });
  stageCandidate({
    sourceDir: noHandlerSource,
    updaterHome,
    bundleId: 'cand-no-handler',
    version: '0.3.0-nohandler',
    commit: 'd'.repeat(40),
  });
  const noHandlerPreflight = await coordinator.runPreflight({ bundleId: 'cand-no-handler', allowBackfill: true });
  assert.equal(noHandlerPreflight.ok, false);
  const pendingBlocker = noHandlerPreflight.blockers.find((entry) => entry.code === 'pending-action-loses-handler');
  assert.ok(pendingBlocker, 'queued action losing its handler must block preflight');
  assert.equal(pendingBlocker.actionId, 'queued-probe-1');
  assert.equal(pendingBlocker.type, 'probe_action');
  assert.equal(noHandlerPreflight.blockers.some((entry) => entry.code === 'missing-frozen-parameters'), false);
  assert.equal(host.probe(), probeBefore);
  assert.deepEqual(readFileSync(rootStatePath), beforeUpdateBytes);

  const opId = 'op-main-update';
  const reconcileCallsBefore = host.reconcileCalls;
  const mountCallsBefore = host.mountCalls;
  const result = await coordinator.runUpdate({ opId, bundleId: mainBundleId, allowBackfill: true });
  assert.equal(result.ok, true, JSON.stringify(result.blockers ?? result.error ?? result));
  assert.equal(result.outcome, 'succeeded');
  assert.equal(result.opId, opId);
  assert.equal(result.bundleId, mainBundleId);
  assert.equal(result.backfilled, true);
  assert.deepEqual(result.fromBuildInfo, {
    packageName: 'dsh-body',
    packageVersion: '0.2.0',
    gitCommit: baseCommit,
  });
  assert.deepEqual(result.toBuildInfo, targetBuildInfo);
  assert.deepEqual(result.runningBuildInfo, targetBuildInfo);
  assert.equal(result.previousGenerationId, generationBefore);
  assert.notEqual(result.generationId, generationBefore);
  assert.equal(result.preflight.ok, true);
  assert.equal(result.preflight.bodies[0].savedFrozenKeyCount + 2, result.preflight.bodies[0].afterBackfillFrozenKeyCount);
  assert.equal(result.recheck.ok, true);
  assert.equal(result.recheck.bodies[0].trialBoot.ok, true);
  assert.equal(result.bodyComparisons.length, 1);
  assert.equal(result.bodyComparisons[0].preserved, true);
  assert.equal(result.unfreezeError, undefined);
  assert.equal(host.reconcileCalls, reconcileCallsBefore + 1);
  assert.equal(host.mountCalls, mountCallsBefore + 1);

  const stateBackup = result.backups.archiveFiles.find((entry) => entry.originalPath === resolve(rootStatePath));
  assert.ok(stateBackup, 'backup index must include the formal body state');
  assert.equal(stateBackup.sha256, sha256(beforeUpdateBytes));
  const backupFilePath = join(result.backups.archives, stateBackup.backupFile);
  assert.ok(existsSync(backupFilePath));
  assert.deepEqual(readFileSync(backupFilePath), beforeUpdateBytes);

  const afterUpdateRaw = parseState(rootStatePath);
  assert.equal(afterUpdateRaw.schemaVersion, 3);
  assert.deepEqual(afterUpdateRaw.bodyDefinition.parameters, overrides);
  const afterParamValues = afterUpdateRaw.bodyDefinition.parameterFiles[paramRef];
  assert.deepEqual(afterParamValues, beforeFrozenParamValues);
  assert.deepEqual(
    Object.keys(afterParamValues).sort(),
    ['probe.alpha', 'probe.beta', 'probe.delta', 'probe.epsilon', 'probe.gamma'],
  );
  for (const [ref, values] of Object.entries(beforeUpdateRaw.bodyDefinition.parameterFiles)) {
    if (ref === paramRef) continue;
    assert.deepEqual(afterUpdateRaw.bodyDefinition.parameterFiles[ref], values);
  }
  const afterRestDefinition = { ...afterUpdateRaw.bodyDefinition };
  delete afterRestDefinition.parameterFiles;
  assert.deepEqual(afterRestDefinition, beforeRestDefinition);
  assert.equal(afterUpdateRaw.boundSessionId, 'sess-main');
  assert.equal(afterUpdateRaw.snapshot.simulatedSeconds, 600);
  assert.deepEqual(afterUpdateRaw.pendingActionIds, ['queued-probe-1']);
  assert.equal(afterUpdateRaw.actions['queued-probe-1'].status, 'queued');
  assert.equal(afterUpdateRaw.activeBatch, null);

  const installedPkg = parseState(join(pluginsDir, 'dsh-body', 'package.json'));
  assert.equal(installedPkg.version, '0.3.0');
  assert.deepEqual(installedPkg.dshBodyBuild, { gitCommit: candidateCommit });
  assert.equal(readFileSync(join(pluginsDir, 'dsh-body', '.deployed-git-revision'), 'utf8').trim(), candidateCommit);
  assert.equal(lstatSync(join(pluginsDir, 'dsh-body')).isSymbolicLink(), false);
  assert.equal(lstatSync(join(pluginsDir, 'dsh-body')).isDirectory(), true);
  assert.deepEqual(
    readdirSync(pluginsDir).filter((name) => name.startsWith('.dsh-body.')),
    [],
  );

  const status = coordinator.getStatus();
  assert.equal(status.running.loaded, true);
  assert.deepEqual(status.running.buildInfo, targetBuildInfo);
  assert.equal(status.running.writeFrozen, false);
  assert.deepEqual(status.running.bootFailures, []);
  assert.equal(status.running.bodies.length, 1);
  assert.equal(status.running.bodies[0].bodyId, 'main');
  assert.equal(status.running.bodies[0].ready, true);
  assert.equal(status.installed.form, 'managed-directory');
  assert.deepEqual(status.installed.installedBuildInfo, targetBuildInfo);
  assert.deepEqual(status.installed.buildInfo, targetBuildInfo);
  assert.equal(status.lastReload.outcome, 'succeeded');
  assert.equal(status.activeTransaction, null);
  assert.equal(status.updateGate.frozen, false);

  const newProbe = host.probe();
  assert.ok(newProbe);
  assert.notEqual(newProbe, probeBefore);
  assert.equal(newProbe.generationId, result.generationId);
  const newStatus = newProbe.getStatus();
  assert.equal(newStatus.writeFrozen, false);
  assert.equal(newStatus.bodies.length, 1);
  const port = newStatus.bodies[0].port;
  assert.ok(Number.isInteger(port) && port > 0);
  const post = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  };

  const tick1 = await post('/tick', {});
  assert.equal(tick1.status, 200);
  const afterTick1 = parseState(rootStatePath);
  assert.equal(afterTick1.snapshot.simulatedSeconds, 660);
  assert.equal(afterTick1.actions['queued-probe-1'].status, 'applied');
  assert.equal(afterTick1.actions['queued-probe-1'].appliedAtSimulatedSeconds, 660);
  assert.deepEqual(afterTick1.pendingActionIds, []);
  assert.deepEqual(afterTick1.snapshot.parts.probe.applied, ['queued-probe-1']);
  assert.deepEqual(afterTick1.snapshot.parts.probe.seen, {
    'probe.alpha': 11,
    'probe.delta': 4.5,
    'probe.epsilon': 5.5,
  });
  assert.equal(afterTick1.snapshot.parts.probe.rounds.length, 1);
  assert.deepEqual(afterTick1.snapshot.parts.probe.rounds[0].ids, ['queued-probe-1']);

  const tick2 = await post('/tick', {});
  assert.equal(tick2.status, 200);
  const afterTick2 = parseState(rootStatePath);
  assert.equal(afterTick2.snapshot.simulatedSeconds, 720);
  assert.deepEqual(afterTick2.snapshot.parts.probe.applied, ['queued-probe-1']);
  assert.equal(afterTick2.actions['queued-probe-1'].appliedAtSimulatedSeconds, 660);
  assert.equal(afterTick2.snapshot.parts.probe.rounds.length, 2);

  const stateBytesBeforeDuplicate = readFileSync(rootStatePath);
  const reconcileCallsBeforeDuplicate = host.reconcileCalls;
  const mountCallsBeforeDuplicate = host.mountCalls;
  writeFileSync(
    join(updaterHome, 'staging', mainBundleId, 'bundle', 'package.json'),
    `${readFileSync(join(updaterHome, 'staging', mainBundleId, 'bundle', 'package.json'), 'utf8')} `,
  );
  const duplicate = await coordinator.runUpdate({ opId, bundleId: mainBundleId, allowBackfill: true });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.outcome, 'succeeded');
  assert.equal(duplicate.completedAtMs, result.completedAtMs);
  assert.deepEqual(
    JSON.parse(JSON.stringify(duplicate)),
    JSON.parse(JSON.stringify(result)),
  );
  assert.equal(host.reconcileCalls, reconcileCallsBeforeDuplicate);
  assert.equal(host.mountCalls, mountCallsBeforeDuplicate);
  assert.deepEqual(readFileSync(rootStatePath), stateBytesBeforeDuplicate);

  const freshCoordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });
  assert.equal(freshCoordinator.getStatus().lastReload.outcome, 'succeeded');
  const duplicateFresh = await freshCoordinator.runUpdate({ opId, bundleId: mainBundleId, allowBackfill: true });
  assert.equal(duplicateFresh.ok, true);
  assert.equal(duplicateFresh.completedAtMs, result.completedAtMs);
  assert.deepEqual(
    JSON.parse(JSON.stringify(duplicateFresh)),
    JSON.parse(JSON.stringify(result)),
  );
  assert.equal(host.reconcileCalls, reconcileCallsBeforeDuplicate);
  assert.equal(host.mountCalls, mountCallsBeforeDuplicate);
  assert.deepEqual(readFileSync(rootStatePath), stateBytesBeforeDuplicate);
});

test('in-flight activeBatch replays exactly once across hot update and advances simulatedSeconds by exactly 60', async (t) => {
  const root = makeTempDir(t, 'updater-active-batch-');
  const dshHome = join(root, 'dsh-home');
  const pluginsDir = join(dshHome, 'plugins');
  const rootStatePath = join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = join(dshHome, 'dsh-body-updater');
  setupTelemetryCleanup(t, root);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const baseCommit = 'e'.repeat(40);
  const candidateCommit = 'f'.repeat(40);
  const baselineSource = buildProbePackage(join(root, 'baseline-src'), {
    version: '0.2.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  const candidateSource = buildProbePackage(join(root, 'candidate-src'), {
    version: '0.3.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  installBaseline({ root, pluginsDir, sourceDir: baselineSource, version: '0.2.0', commit: baseCommit });

  await createV3Archive({
    root,
    sourceDir: baselineSource,
    statePath: rootStatePath,
    scripts: [join(baselineSource, 'modules', 'probe.mjs')],
    parameters: { 'probe.alpha': 9 },
    patch(raw) {
      seedArchive(raw, {
        boundSessionId: 'sess-batch',
        simulatedSeconds: 600,
        activeBatch: true,
        pending: [{ id: 'queued-batch-1', type: 'probe_action', effectiveAt: 660 }],
      });
    },
  });

  const host = new SimulatedDshHost({ root, dshHome, pluginsDir, rootStatePath });
  t.after(() => host.dispose());
  await host.start();
  const probeBefore = host.probe();
  assert.ok(probeBefore);
  const generationBefore = probeBefore.generationId;
  const beforeUpdate = parseState(rootStatePath);
  assert.equal(beforeUpdate.snapshot.simulatedSeconds, 600);
  assert.deepEqual(beforeUpdate.activeBatch.actionIds, ['queued-batch-1']);
  assert.equal(beforeUpdate.actions['queued-batch-1'].status, 'queued');

  const bundleId = 'cand-batch';
  stageCandidate({
    sourceDir: candidateSource,
    updaterHome,
    bundleId,
    version: '0.3.0',
    commit: candidateCommit,
  });
  const coordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });

  const result = await coordinator.runUpdate({ opId: 'op-batch-update', bundleId, allowBackfill: false });
  assert.equal(result.ok, true, JSON.stringify(result.blockers ?? result.error ?? result));
  assert.equal(result.outcome, 'succeeded');
  assert.equal(result.backfilled, false);
  assert.equal(result.generationId !== generationBefore, true);
  assert.equal(result.runningBuildInfo.packageVersion, '0.3.0');
  assert.equal(result.runningBuildInfo.gitCommit, candidateCommit);

  const afterUpdate = parseState(rootStatePath);
  assert.equal(afterUpdate.snapshot.simulatedSeconds, 600);
  assert.deepEqual(afterUpdate.pendingActionIds, ['queued-batch-1']);
  assert.equal(afterUpdate.actions['queued-batch-1'].status, 'queued');
  assert.deepEqual(afterUpdate.activeBatch.actionIds, ['queued-batch-1']);
  assert.equal(afterUpdate.activeBatch.targetSimulatedSeconds, 660);
  assert.equal(afterUpdate.boundSessionId, 'sess-batch');
  assert.deepEqual(afterUpdate.snapshot.parts.probe.applied, []);

  const newProbe = host.probe();
  assert.ok(newProbe);
  assert.notEqual(newProbe, probeBefore);
  const newStatus = newProbe.getStatus();
  assert.equal(newStatus.bodies[0].boundSessionId, 'sess-batch');
  const port = newStatus.bodies[0].port;
  const postTick = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/tick`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    return response.status;
  };

  assert.equal(await postTick(), 200);
  const afterTick1 = parseState(rootStatePath);
  assert.equal(afterTick1.snapshot.simulatedSeconds, 660);
  assert.equal(afterTick1.activeBatch, null);
  assert.deepEqual(afterTick1.pendingActionIds, []);
  assert.equal(afterTick1.actions['queued-batch-1'].status, 'applied');
  assert.equal(afterTick1.actions['queued-batch-1'].appliedAtSimulatedSeconds, 660);
  assert.equal(afterTick1.actions['queued-batch-1'].attempts, 0);
  assert.deepEqual(afterTick1.snapshot.parts.probe.applied, ['queued-batch-1']);
  assert.equal(afterTick1.snapshot.parts.probe.rounds.length, 1);
  assert.deepEqual(afterTick1.snapshot.parts.probe.rounds[0].ids, ['queued-batch-1']);
  assert.equal(afterTick1.snapshot.parts.probe.seen['probe.alpha'], 9);

  assert.equal(await postTick(), 200);
  const afterTick2 = parseState(rootStatePath);
  assert.equal(afterTick2.snapshot.simulatedSeconds, 720);
  assert.deepEqual(afterTick2.snapshot.parts.probe.applied, ['queued-batch-1']);
  assert.equal(afterTick2.actions['queued-batch-1'].appliedAtSimulatedSeconds, 660);
  assert.equal(afterTick2.snapshot.parts.probe.rounds.length, 2);
  assert.deepEqual(afterTick2.snapshot.parts.probe.rounds[1].ids, []);

  const status = coordinator.getStatus();
  assert.equal(status.running.loaded, true);
  assert.equal(status.running.writeFrozen, false);
  assert.deepEqual(status.running.bootFailures, []);
  assert.equal(status.running.bodies[0].ready, true);
  assert.equal(status.lastReload.outcome, 'succeeded');
});

test('syntax-broken candidate fails offline preflight and update is rejected without touching the running version', async (t) => {
  const root = makeTempDir(t, 'updater-syntax-reject-');
  const dshHome = join(root, 'dsh-home');
  const pluginsDir = join(dshHome, 'plugins');
  const rootStatePath = join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = join(dshHome, 'dsh-body-updater');
  setupTelemetryCleanup(t, root);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const baseCommit = '1'.repeat(40);
  const baselineSource = buildProbePackage(join(root, 'baseline-src'), {
    version: '0.2.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  installBaseline({ root, pluginsDir, sourceDir: baselineSource, version: '0.2.0', commit: baseCommit });
  await createV3Archive({
    root,
    sourceDir: baselineSource,
    statePath: rootStatePath,
    scripts: [join(baselineSource, 'modules', 'probe.mjs')],
    patch(raw) {
      seedArchive(raw, { boundSessionId: 'sess-syntax', simulatedSeconds: 180 });
    },
  });
  const host = new SimulatedDshHost({ root, dshHome, pluginsDir, rootStatePath });
  t.after(() => host.dispose());
  await host.start();
  const probeBefore = host.probe();
  assert.ok(probeBefore);
  const generationBefore = probeBefore.generationId;
  const beforeBytes = readFileSync(rootStatePath);

  const brokenSource = buildProbePackage(join(root, 'broken-src'), {
    version: '0.3.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  writeFileSync(join(brokenSource, 'index.js'), 'export const broken = ;\n');
  const bundleId = 'cand-broken-syntax';
  stageCandidate({
    sourceDir: brokenSource,
    updaterHome,
    bundleId,
    version: '0.3.0',
    commit: '2'.repeat(40),
  });
  const coordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });

  const result = await coordinator.runUpdate({ opId: 'op-syntax-reject', bundleId });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'rejected');
  assert.equal(result.reason, 'preflight-failed');
  assert.ok(result.blockers.some((entry) => entry.code === 'candidate-import-failed'));
  assert.equal(result.preflight.ok, false);
  assert.equal(host.reconcileCalls, 0);
  assert.equal(host.probe(), probeBefore);
  assert.equal(host.probe().generationId, generationBefore);
  assert.equal(host.probe().getStatus().writeFrozen, false);
  assert.deepEqual(readFileSync(rootStatePath), beforeBytes);
  assert.equal(parseState(join(pluginsDir, 'dsh-body', 'package.json')).version, '0.2.0');
  const status = coordinator.getStatus();
  assert.equal(status.running.buildInfo.packageVersion, '0.2.0');
  assert.equal(status.lastReload.outcome, 'rejected');
  assert.equal(status.lastReload.reason, 'preflight-failed');
  assert.equal(status.activeTransaction, null);
});

test('activation failure after swap rolls the whole update back to the previous code, archive and runnable state', async (t) => {
  const root = makeTempDir(t, 'updater-rollback-single-');
  const dshHome = join(root, 'dsh-home');
  const pluginsDir = join(dshHome, 'plugins');
  const rootStatePath = join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = join(dshHome, 'dsh-body-updater');
  setupTelemetryCleanup(t, root);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const baseCommit = '3'.repeat(40);
  const candidateCommit = '4'.repeat(40);
  const baselineSource = buildProbePackage(join(root, 'baseline-src'), {
    version: '0.2.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  const candidateSource = buildProbePackage(join(root, 'candidate-src'), {
    version: '0.3.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  installBaseline({ root, pluginsDir, sourceDir: baselineSource, version: '0.2.0', commit: baseCommit });
  await createV3Archive({
    root,
    sourceDir: baselineSource,
    statePath: rootStatePath,
    scripts: [join(baselineSource, 'modules', 'probe.mjs')],
    parameters: { 'probe.alpha': 13 },
    patch(raw) {
      seedArchive(raw, { boundSessionId: 'sess-rollback', simulatedSeconds: 240 });
    },
  });

  const host = new SimulatedDshHost({ root, dshHome, pluginsDir, rootStatePath });
  t.after(() => host.dispose());
  await host.start();
  const oldProbe = host.probe();
  assert.ok(oldProbe);
  const oldGeneration = oldProbe.generationId;
  const oldBuildInfo = {
    packageName: 'dsh-body',
    packageVersion: '0.2.0',
    gitCommit: baseCommit,
  };
  assert.deepEqual(oldProbe.buildInfo, oldBuildInfo);

  const bundleId = 'cand-rollback-single';
  stageCandidate({
    sourceDir: candidateSource,
    updaterHome,
    bundleId,
    version: '0.3.0',
    commit: candidateCommit,
  });
  const coordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });
  host.failNextMount = new Error('simulated activation failure after swap');

  const result = await coordinator.runUpdate({ opId: 'op-rollback-single', bundleId });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'rolled-back');
  assert.equal(result.reason, 'reconcile-failed');
  assert.equal(result.rollback.ok, true);
  assert.equal(result.rollback.restoredPlugin, true);
  assert.ok(result.rollback.restoredArchives.length >= 1);
  assert.equal(result.rollback.restoredProbe.buildInfo.packageVersion, '0.2.0');
  assert.deepEqual(result.rollback.restoredProbe.bootFailures, []);
  assert.deepEqual(result.fromBuildInfo, oldBuildInfo);
  assert.equal(result.toBuildInfo.packageVersion, '0.3.0');
  assert.equal(result.toBuildInfo.gitCommit, candidateCommit);
  assert.deepEqual(result.bodyComparisons, undefined);

  const status = coordinator.getStatus();
  assert.equal(status.running.loaded, true);
  assert.deepEqual(status.running.buildInfo, oldBuildInfo);
  assert.equal(status.running.writeFrozen, false);
  assert.deepEqual(status.running.bootFailures, []);
  assert.equal(status.running.bodies.length, 1);
  assert.equal(status.running.bodies[0].ready, true);
  assert.equal(status.installed.form, 'managed-directory');
  assert.deepEqual(status.installed.buildInfo, oldBuildInfo);
  assert.equal(status.lastReload.outcome, 'rolled-back');
  assert.equal(status.lastReload.reason, 'reconcile-failed');
  assert.equal(status.lastReload.rollback.ok, true);
  assert.equal(status.activeTransaction, null);
  assert.equal(status.updateGate.frozen, false);
  assert.equal(parseState(join(pluginsDir, 'dsh-body', 'package.json')).version, '0.2.0');
  assert.deepEqual(readdirSync(pluginsDir).filter((name) => name.startsWith('.dsh-body.')), []);

  const restoredProbe = host.probe();
  assert.ok(restoredProbe);
  assert.notEqual(restoredProbe.generationId, oldGeneration);
  const restoredStatus = restoredProbe.getStatus();
  assert.equal(restoredStatus.writeFrozen, false);
  assert.deepEqual(restoredStatus.bootFailures, []);
  assert.equal(restoredStatus.bodies[0].ready, true);
  assert.equal(restoredStatus.bodies[0].boundSessionId, 'sess-rollback');
  const restoredState = parseState(rootStatePath);
  assert.equal(restoredState.boundSessionId, 'sess-rollback');
  assert.equal(restoredState.snapshot.simulatedSeconds, 240);
  assert.deepEqual(restoredState.bodyDefinition.parameters, { 'probe.alpha': 13 });

  const port = restoredStatus.bodies[0].port;
  const submit = await fetch(`http://127.0.0.1:${port}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'after-rollback-single', type: 'probe_action', sessionId: 'sess-rollback' }),
  });
  assert.equal(submit.status, 202);
  const tick = await fetch(`http://127.0.0.1:${port}/tick`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(tick.status, 200);
  const settled = parseState(rootStatePath);
  assert.equal(settled.snapshot.simulatedSeconds, 300);
  assert.equal(settled.actions['after-rollback-single'].status, 'applied');
  assert.deepEqual(settled.snapshot.parts.probe.applied, ['after-rollback-single']);
  assert.equal(settled.snapshot.parts.probe.seen['probe.alpha'], 13);
});

test('multi-body partial activation failure rejects partial success and rolls back every body and archive together', async (t) => {
  const root = makeTempDir(t, 'updater-rollback-multi-');
  const dshHome = join(root, 'dsh-home');
  const pluginsDir = join(dshHome, 'plugins');
  const rootStatePath = join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = join(dshHome, 'dsh-body-updater');
  const stateDir = dirname(rootStatePath);
  const body1StatePath = join(stateDir, 'bodies', 'body-1', 'body-state.json');
  const body2StatePath = join(stateDir, 'bodies', 'body-2', 'body-state.json');
  setupTelemetryCleanup(t, root);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const baseCommit = '5'.repeat(40);
  const candidateCommit = '6'.repeat(40);
  const baselineSource = buildMultiPackage(join(root, 'baseline-src'), {
    version: '0.2.0',
    fragileFail: false,
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  const candidateSource = buildMultiPackage(join(root, 'candidate-src'), {
    version: '0.3.0',
    fragileFail: true,
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  installBaseline({ root, pluginsDir, sourceDir: baselineSource, version: '0.2.0', commit: baseCommit });

  await createV3Archive({
    root,
    sourceDir: baselineSource,
    statePath: body1StatePath,
    scripts: [join(baselineSource, 'modules', 'probe.mjs')],
    parameters: { 'probe.alpha': 17 },
    patch(raw) {
      seedArchive(raw, { boundSessionId: 'sess-1', simulatedSeconds: 300 });
    },
  });
  await createV3Archive({
    root,
    sourceDir: baselineSource,
    statePath: body2StatePath,
    scripts: [join(baselineSource, 'modules', 'fragile.mjs')],
    patch(raw) {
      seedArchive(raw, { boundSessionId: 'sess-2', simulatedSeconds: 300 });
    },
  });
  const bodiesJsonPath = join(stateDir, 'bodies.json');
  writeFileSync(bodiesJsonPath, `${JSON.stringify({
    default: 'body-1',
    bodies: {
      'body-1': { port: 0, statePath: body1StatePath, manifestPath: null },
      'body-2': { port: 0, statePath: body2StatePath, manifestPath: null },
    },
    sessions: {
      'sess-1': 'body-1',
      'sess-2': 'body-2',
    },
  }, null, 2)}\n`);

  const host = new SimulatedDshHost({ root, dshHome, pluginsDir, rootStatePath });
  t.after(() => host.dispose());
  await host.start();
  const oldProbe = host.probe();
  assert.ok(oldProbe);
  const oldStatus = oldProbe.getStatus();
  assert.deepEqual(oldStatus.bootFailures, []);
  assert.equal(oldStatus.bodies.length, 2);
  assert.ok(oldStatus.bodies.every((body) => body.ready === true && body.active === true));
  const oldBuildInfo = {
    packageName: 'dsh-body',
    packageVersion: '0.2.0',
    gitCommit: baseCommit,
  };
  assert.deepEqual(oldProbe.buildInfo, oldBuildInfo);

  const bundleId = 'cand-rollback-multi';
  stageCandidate({
    sourceDir: candidateSource,
    updaterHome,
    bundleId,
    version: '0.3.0',
    commit: candidateCommit,
  });
  const coordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });

  const result = await coordinator.runUpdate({ opId: 'op-rollback-multi', bundleId });
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'rolled-back');
  assert.equal(result.reason, 'boot-failures');
  assert.equal(result.rollback.ok, true);
  assert.equal(result.rollback.restoredPlugin, true);
  assert.ok(result.rollback.restoredArchives.length >= 3);
  assert.deepEqual(result.rollback.restoredProbe.bootFailures, []);
  assert.equal(result.rollback.restoredProbe.buildInfo.packageVersion, '0.2.0');
  const bootBlocker = result.blockers.find((entry) => entry.code === 'boot-failures');
  assert.ok(bootBlocker, 'rollback must retain the boot failure evidence');
  assert.ok((bootBlocker.bootFailures ?? []).some((entry) => (entry.id ?? entry.bodyId) === 'body-2'));
  assert.deepEqual(result.fromBuildInfo, oldBuildInfo);
  assert.equal(result.toBuildInfo.packageVersion, '0.3.0');

  const status = coordinator.getStatus();
  assert.equal(status.running.loaded, true);
  assert.deepEqual(status.running.buildInfo, oldBuildInfo);
  assert.equal(status.running.writeFrozen, false);
  assert.deepEqual(status.running.bootFailures, []);
  assert.equal(status.running.bodies.length, 2);
  assert.ok(status.running.bodies.every((body) => body.ready === true && body.active === true));
  assert.deepEqual(
    status.running.bodies.map((body) => body.bodyId).sort(),
    ['body-1', 'body-2'],
  );
  assert.equal(status.installed.form, 'managed-directory');
  assert.deepEqual(status.installed.buildInfo, oldBuildInfo);
  assert.equal(status.lastReload.outcome, 'rolled-back');
  assert.equal(status.lastReload.reason, 'boot-failures');
  assert.equal(status.lastReload.rollback.ok, true);
  assert.equal(status.activeTransaction, null);
  assert.equal(status.updateGate.frozen, false);
  assert.equal(parseState(join(pluginsDir, 'dsh-body', 'package.json')).version, '0.2.0');

  const body1After = parseState(body1StatePath);
  const body2After = parseState(body2StatePath);
  assert.equal(body1After.boundSessionId, 'sess-1');
  assert.equal(body2After.boundSessionId, 'sess-2');
  assert.equal(body1After.snapshot.simulatedSeconds, 300);
  assert.equal(body2After.snapshot.simulatedSeconds, 300);
  assert.deepEqual(body1After.bodyDefinition.parameters, { 'probe.alpha': 17 });

  const restoredProbe = host.probe();
  assert.ok(restoredProbe);
  const restoredStatus = restoredProbe.getStatus();
  assert.deepEqual(restoredStatus.bootFailures, []);
  assert.equal(restoredStatus.writeFrozen, false);
  const portByBodyId = new Map(
    restoredStatus.bodies.map((body) => [body.id, body.port]),
  );
  assert.ok(Number.isInteger(portByBodyId.get('body-1')) && portByBodyId.get('body-1') > 0);
  assert.ok(Number.isInteger(portByBodyId.get('body-2')) && portByBodyId.get('body-2') > 0);

  for (const [bodyId, sessionId, actionId, actionType, statePath] of [
    ['body-1', 'sess-1', 'rb-body-1', 'probe_action', body1StatePath],
    ['body-2', 'sess-2', 'rb-body-2', 'fragile_action', body2StatePath],
  ]) {
    const port = portByBodyId.get(bodyId);
    const submit = await fetch(`http://127.0.0.1:${port}/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: actionId, type: actionType, sessionId }),
    });
    assert.equal(submit.status, 202, `${bodyId} must accept actions after rollback`);
    const tick = await fetch(`http://127.0.0.1:${port}/tick`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(tick.status, 200, `${bodyId} must settle actions after rollback`);
    const saved = parseState(statePath);
    assert.equal(saved.snapshot.simulatedSeconds, 360);
    assert.equal(saved.actions[actionId].status, 'applied');
    const partId = bodyId === 'body-1' ? 'probe' : 'fragile';
    assert.deepEqual(saved.snapshot.parts[partId].applied, [actionId]);
  }
  const settledBody1 = parseState(body1StatePath);
  assert.equal(settledBody1.snapshot.parts.probe.seen['probe.alpha'], 17);
});

test('symlink install rejects regular update, importBaseline materializes a managed directory, and updater status RPC enforces owner-only contract', async (t) => {
  const root = makeTempDir(t, 'updater-symlink-');
  const dshHome = join(root, 'dsh-home');
  const pluginsDir = join(dshHome, 'plugins');
  const rootStatePath = join(dshHome, 'dsh-body', 'body-state.json');
  const updaterHome = join(dshHome, 'dsh-body-updater');
  const externalPlugin = join(root, 'external-plugin');
  setupTelemetryCleanup(t, root);

  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});

  const baseCommit = '7'.repeat(40);
  const candidateCommit = '8'.repeat(40);
  buildProbePackage(externalPlugin, {
    version: '0.2.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });
  setPackageCommit(externalPlugin, baseCommit);
  const candidateSource = buildProbePackage(join(root, 'candidate-src'), {
    version: '0.3.0',
    module: probeModuleSource({ requireIds: ['probe.alpha'] }),
  });

  await createV3Archive({
    root,
    sourceDir: externalPlugin,
    statePath: rootStatePath,
    scripts: [join(externalPlugin, 'modules', 'probe.mjs')],
    parameters: { 'probe.alpha': 5 },
    patch(raw) {
      seedArchive(raw, { boundSessionId: 'sess-link', simulatedSeconds: 120 });
    },
  });

  mkdirSync(pluginsDir, { recursive: true });
  const pluginPath = join(pluginsDir, 'dsh-body');
  symlinkSync(externalPlugin, pluginPath, 'dir');
  assert.equal(lstatSync(pluginPath).isSymbolicLink(), true);
  const externalBefore = snapshotTree(externalPlugin);

  const host = new SimulatedDshHost({ root, dshHome, pluginsDir, rootStatePath });
  t.after(() => host.dispose());
  await host.start();
  const stateBefore = readFileSync(rootStatePath);
  const initialProbe = host.probe();
  assert.ok(initialProbe);
  const initialGeneration = initialProbe.generationId;
  const baselineBuildInfo = {
    packageName: 'dsh-body',
    packageVersion: '0.2.0',
    gitCommit: baseCommit,
  };
  assert.deepEqual(initialProbe.buildInfo, baselineBuildInfo);

  const bundleId = 'cand-symlink-update';
  stageCandidate({
    sourceDir: candidateSource,
    updaterHome,
    bundleId,
    version: '0.3.0',
    commit: candidateCommit,
  });
  const coordinator = makeCoordinator({ dshHome, pluginsDir, rootStatePath, updaterHome, host });

  const beforeStatus = coordinator.getStatus();
  assert.equal(beforeStatus.installed.form, 'symlink');
  assert.equal(beforeStatus.installed.symlinkTarget, externalPlugin);

  const regularReject = await coordinator.runUpdate({ opId: 'op-symlink-reject', bundleId });
  assert.equal(regularReject.ok, false);
  assert.equal(regularReject.outcome, 'rejected');
  assert.equal(regularReject.reason, 'shared-or-symlink-install');
  assert.equal(regularReject.blockers[0].code, 'shared-or-symlink-install');
  assert.equal(regularReject.installForm, 'symlink');
  assert.equal(lstatSync(pluginPath).isSymbolicLink(), true);
  assert.equal(readlinkSync(pluginPath), externalPlugin);
  assert.deepEqual(snapshotTree(externalPlugin), externalBefore);
  assert.deepEqual(readFileSync(rootStatePath), stateBefore);
  assert.equal(host.probe(), initialProbe);
  assert.equal(host.probe().generationId, initialGeneration);
  assert.equal(coordinator.getStatus().lastReload.outcome, 'rejected');
  assert.equal(coordinator.getStatus().lastReload.reason, 'shared-or-symlink-install');

  const imported = await coordinator.importBaseline({ opId: 'op-import-baseline' });
  assert.equal(imported.ok, true, JSON.stringify(imported.blockers ?? imported.error ?? imported));
  assert.equal(imported.outcome, 'succeeded');
  assert.equal(imported.kind, 'import-baseline');
  assert.equal(imported.installedForm, 'managed-directory');
  assert.equal(imported.opId, 'op-import-baseline');
  assert.deepEqual(imported.fromBuildInfo, baselineBuildInfo);
  assert.deepEqual(imported.toBuildInfo, baselineBuildInfo);
  assert.equal(imported.preflight.ok, true);
  assert.equal(imported.unfreezeError, undefined);

  assert.equal(lstatSync(pluginPath).isSymbolicLink(), false);
  assert.equal(lstatSync(pluginPath).isDirectory(), true);
  assert.notEqual(resolve(pluginPath), resolve(externalPlugin));
  assert.deepEqual(snapshotTree(externalPlugin), externalBefore, 'external symlink target must stay untouched');
  assert.equal(existsSync(join(externalPlugin, 'index.js')), true);
  const materializedPkg = parseState(join(pluginPath, 'package.json'));
  assert.equal(materializedPkg.version, '0.2.0');
  assert.deepEqual(materializedPkg.dshBodyBuild, { gitCommit: baseCommit });

  const importedProbe = host.probe();
  assert.ok(importedProbe);
  assert.notEqual(importedProbe, initialProbe);
  assert.notEqual(importedProbe.generationId, initialGeneration);
  const importedStatus = importedProbe.getStatus();
  assert.equal(importedStatus.writeFrozen, false);
  assert.deepEqual(importedStatus.bootFailures, []);
  assert.equal(importedStatus.bodies.length, 1);
  assert.equal(importedStatus.bodies[0].ready, true);
  assert.equal(importedStatus.bodies[0].boundSessionId, 'sess-link');
  assert.deepEqual(importedProbe.buildInfo, baselineBuildInfo);
  const importedState = parseState(rootStatePath);
  assert.equal(importedState.boundSessionId, 'sess-link');
  assert.equal(importedState.snapshot.simulatedSeconds, 120);

  const diskBuildInfo = {
    packageName: 'dsh-body',
    packageVersion: '9.9.9',
    gitCommit: 'disk-only-commit',
  };
  const managedPkg = parseState(join(pluginPath, 'package.json'));
  managedPkg.version = '9.9.9';
  managedPkg.dshBodyBuild = { gitCommit: 'disk-only-commit' };
  writeFileSync(join(pluginPath, 'package.json'), `${JSON.stringify(managedPkg, null, 2)}\n`);

  const routes = new Map();
  const webServer = {
    register({ kind, path, handler }) {
      assert.equal(kind, 'prefix');
      routes.set(path, { handler, path });
      return () => {
        const current = routes.get(path);
        if (current?.handler === handler) routes.delete(path);
      };
    },
  };
  const connection = {
    async admit(req) {
      const mode = req.headers['x-auth-mode'];
      if (!mode) return { rejection: 401 };
      if (mode === 'guest') return { peer: { principal: { kind: 'guest' } } };
      return { peer: { principal: { kind: 'owner' } } };
    },
  };
  const updaterEffects = [];
  const updaterCtx = {
    get() { return null; },
    effect(callback) {
      const disposer = callback();
      if (typeof disposer === 'function') updaterEffects.push(disposer);
      return disposer;
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['connection', 'webServer']);
      callback({
        get(service) {
          if (service === 'connection') return connection;
          if (service === 'webServer') return webServer;
          return null;
        },
        connection,
        webServer,
        effect: updaterCtx.effect,
      });
    },
  };
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const route = routes.get('/dsh-body-updater');
    if (!route || !pathname.startsWith('/dsh-body-updater/')) {
      req.resume();
      res.writeHead(404);
      res.end('not found');
      return;
    }
    Promise.resolve(route.handler(req, res)).catch((error) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(error));
    });
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const updaterBase = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    for (const disposer of updaterEffects.splice(0).reverse()) await disposer?.();
    await new Promise((resolvePromise) => server.close(resolvePromise));
  });

  await applyUpdater(updaterCtx, {
    dshHome,
    pluginsDir,
    rootStatePath,
    updaterHome,
    reconcileFn: (ids) => host.reconcile(ids),
    now: () => FIXED_NOW,
    logger: { error() {}, warn() {}, log() {} },
  });
  assert.ok(routes.has('/dsh-body-updater'), 'updater must register its prefix route');

  const rpcBody = (rpcId) => JSON.stringify({
    type: 'client-request',
    rpcId,
    method: 'status',
    payload: {},
  });
  const callStatus = (headers, rpcId) => fetch(`${updaterBase}/dsh-body-updater/status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rpcBody(rpcId),
  });

  const unauth = await callStatus({}, 'rpc-unauth');
  assert.equal(unauth.status, 401);
  assert.equal(await unauth.text(), 'unauthorized');

  const guest = await callStatus({ 'x-auth-mode': 'guest' }, 'rpc-guest');
  assert.equal(guest.status, 200);
  const guestBody = await guest.json();
  assert.equal(guestBody.type, 'server-response');
  assert.equal(guestBody.rpcId, 'rpc-guest');
  assert.equal(guestBody.result.ok, false);
  assert.equal(guestBody.result.error.code, 'dsh-body-updater/forbidden');

  const owner = await callStatus({ 'x-auth-mode': 'owner' }, 'rpc-owner');
  assert.equal(owner.status, 200);
  const ownerBody = await owner.json();
  assert.equal(ownerBody.type, 'server-response');
  assert.equal(ownerBody.rpcId, 'rpc-owner');
  assert.equal(ownerBody.result.ok, true);
  const value = ownerBody.result.value;
  assert.equal(value.hostPid, process.pid);
  assert.equal(value.running.loaded, true);
  assert.deepEqual(value.running.buildInfo, baselineBuildInfo);
  assert.equal(value.running.writeFrozen, false);
  assert.equal(value.running.generationId, importedProbe.generationId);
  assert.equal(value.installed.form, 'managed-directory');
  assert.deepEqual(value.installed.installedBuildInfo, diskBuildInfo);
  assert.deepEqual(value.installed.buildInfo, diskBuildInfo);
  assert.equal(value.lastReload.ok, true);
  assert.equal(value.lastReload.outcome, 'succeeded');
  assert.equal(value.lastReload.kind, 'import-baseline');
  assert.equal(value.lastReload.opId, 'op-import-baseline');
  assert.deepEqual(value.lastReload.fromBuildInfo, baselineBuildInfo);
  assert.equal(value.updateGate, null);
  assert.ok(value.stagedBundles.some((entry) => entry.bundleId === bundleId));

  for (const disposer of updaterEffects.splice(0).reverse()) await disposer?.();
  assert.equal(routes.size, 0, 'disposing the updater fiber must unregister the route');
  const afterDispose = await callStatus({ 'x-auth-mode': 'owner' }, 'rpc-after');
  assert.equal(afterDispose.status, 404);
});
