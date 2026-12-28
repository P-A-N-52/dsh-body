import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startGateway } from '../gateway.js';
import { readManifest } from '../gateway/config.js';
import { buildDependencyGraph, buildStaticGraphFromSchema } from '../gateway/graph.js';

const rootManifestPath = fileURLToPath(new URL('../body-modules.json', import.meta.url));

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // Already mocked in this test context.
    }
  }
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-graph-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('buildDependencyGraph extracts reads/readBy, transfers, additive contributors, SCC cycles, and observed vs declared diffs', () => {
  const modules = [
    {
      id: 'stomach',
      origin: 'human-organs',
      fields: {
        volumeMl: { unit: 'mL', mode: 'absolute', transferOut: ['gut.volumeMl'], transferIn: [] },
        energyKcal: { unit: 'kcal', mode: 'absolute' },
      },
      reads: {
        fields: [
          { source: 'gut.exposure', unit: 'kcal/min', optionalPart: true, optionalField: false, fallback: 0 },
          { source: 'missingPart.x', unit: '1', optionalPart: true, optionalField: false, fallback: null },
        ],
        published: [
          { source: 'gut.publishedCue', unit: '1', optionalPart: false, optionalField: false },
        ],
        functions: ['getThermalProfile'],
        scan: false,
      },
      inject: [{ alias: 'readLiver', partId: 'liver', field: 'glycogenG' }],
    },
    {
      id: 'gut',
      origin: 'human-organs',
      fields: {
        volumeMl: { unit: 'mL', mode: 'absolute', transferOut: [], transferIn: ['stomach.volumeMl'] },
        exposure: { unit: 'kcal/min', mode: 'absolute' },
        publishedCue: { unit: '1', mode: 'absolute' },
        totalFlushMl: { unit: 'mL', mode: 'additive', contributors: ['stomach', 'unmountedHelper'] },
      },
      reads: {
        fields: [{ source: 'stomach.volumeMl', unit: 'mL', optionalPart: false, optionalField: false }],
      },
      inject: [],
    },
    {
      id: 'liver',
      origin: 'human-organs',
      fields: { glycogenG: { unit: 'g', mode: 'absolute' } },
      inject: [],
    },
    {
      id: 'unregisteredReader',
      origin: 'custom',
      fields: { score: { unit: '1', mode: 'absolute' } },
      inject: [],
    },
  ];

  const observed = {
    observedRounds: 2,
    lastObservedSimulatedSeconds: 120,
    modules: {
      stomach: {
        fields: ['gut.exposure', 'gut.publishedCue', 'liver.glycogenG'], // publishedCue read at round-start (timing mismatch!), liver.glycogenG undeclared!
        published: [],
        probes: ['phantomPart'],
        calls: [],
        functions: [], // getThermalProfile declared but unobserved
        scan: true, // undeclared scan!
      },
      gut: {
        fields: ['stomach.volumeMl'],
        published: [],
        probes: [],
        calls: [],
        functions: [],
        scan: false,
      },
      unregisteredReader: {
        fields: ['stomach.energyKcal'],
        published: [],
        probes: [],
        calls: ['liver.helperFn'],
        functions: ['call'],
        scan: false,
      },
    },
  };

  const graph = buildDependencyGraph({
    bodyId: 'test-body',
    active: true,
    loaded: true,
    modules,
    observed,
  });

  assert.equal(graph.readonly, true);
  assert.equal(graph.summary.mountedNodeCount, 4);
  assert.equal(graph.summary.externalNodeCount, 3); // missingPart, unmountedHelper, phantomPart
  assert.equal(graph.summary.declaredReadsModuleCount, 2);
  assert.equal(graph.summary.undeclaredReadsModuleCount, 2);
  assert.equal(graph.summary.transferEdgeCount, 1);
  assert.equal(graph.summary.additiveEdgeCount, 2);

  // Additive contributor edges (including unmounted contributor)
  const addStomach = graph.edges.additive.find((e) => e.fromPart === 'stomach' && e.toPart === 'gut');
  assert.deepEqual(addStomach, {
    fromPart: 'stomach',
    toPart: 'gut',
    toField: 'totalFlushMl',
    unit: 'mL',
    sourceMounted: true,
  });
  const addUnmounted = graph.edges.additive.find((e) => e.fromPart === 'unmountedHelper');
  assert.equal(addUnmounted?.sourceMounted, false);

  // Required vs optional & timing on edges
  const reqEdge = graph.edges.reads.find((e) => e.fromPart === 'gut' && e.toPart === 'stomach' && e.toField === 'volumeMl');
  assert.equal(reqEdge?.required, true);
  assert.equal(reqEdge?.source, 'both');
  const optEdge = graph.edges.reads.find((e) => e.fromPart === 'stomach' && e.toPart === 'gut' && e.toField === 'exposure');
  assert.equal(optEdge?.required, false);
  assert.equal(optEdge?.optionalPart, true);
  assert.equal(optEdge?.hasFallback, true);
  assert.equal(optEdge?.source, 'both');

  // SCC cycles (stomach <-> gut) present in both declared & combined
  assert.ok(graph.cycles.declared.some((c) => c.members.includes('stomach') && c.members.includes('gut')));
  assert.ok(graph.cycles.combined.some((c) => c.members.includes('stomach') && c.members.includes('gut')));

  // Node dependencies & consumers
  const stomachNode = graph.nodes.find((n) => n.id === 'stomach');
  assert.ok(stomachNode.consumers.includes('gut'));
  assert.ok(stomachNode.consumers.includes('unregisteredReader'));
  assert.ok(stomachNode.dependencies.includes('gut'));
  assert.ok(stomachNode.dependencies.includes('liver'));

  // Observed vs declared diff diagnostics
  const diff = graph.diagnostics.observedDiff;
  assert.equal(diff.available, true);
  assert.deepEqual(diff.timingMismatches, [
    {
      partId: 'stomach',
      toPart: 'gut',
      toField: 'publishedCue',
      declaredTiming: 'last-published',
      observedTiming: 'round-start',
    },
  ]);
  assert.deepEqual(diff.undeclaredObservedReads, [
    { partId: 'stomach', toPart: 'liver', toField: 'glycogenG', timing: 'round-start' },
  ]);
  assert.equal(
    diff.declaredUnobservedReads.some((r) => r.partId === 'stomach' && r.toPart === 'missingPart' && !r.targetMounted),
    true,
  );
  assert.deepEqual(diff.undeclaredScans, ['stomach']);
  assert.deepEqual(diff.declaredUnobservedFunctions, [{ partId: 'stomach', name: 'getThermalProfile' }]);
  assert.deepEqual(diff.partProbes, [{ partId: 'stomach', toPart: 'phantomPart', targetMounted: false }]);
  assert.deepEqual(diff.undeclaredModuleObservedReads, [
    { partId: 'unregisteredReader', toPart: 'stomach', toField: 'energyKcal', timing: 'round-start' },
  ]);
});

test('real 48-module Gateway serves GET /graph with observed cycles/diffs, blocks POST, and keeps state checkpoint clean', async (t) => {
  silence(t);
  const dir = makeTempDir(t);
  const statePath = join(dir, 'body-state.json');

  const gateway = startGateway({
    manifestPath: rootManifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 1_700_000_000_000,
  });
  t.after(async () => {
    await gateway.stop();
  });
  await gateway.ready;

  // Before any tick: static contract graph only
  const beforeGraph = gateway.getGraph();
  assert.equal(beforeGraph.loaded, true);
  assert.equal(beforeGraph.summary.mountedNodeCount, readManifest(rootManifestPath).scripts.length);
  assert.equal(beforeGraph.summary.declaredReadsModuleCount, 7);

  const adaptationReads = beforeGraph.edges.reads
    .filter((edge) => edge.fromPart === 'interoception' && edge.toPart === 'muscleCondition')
    .map((edge) => ({
      field: edge.toField,
      optionalPart: edge.optionalPart,
      required: edge.required,
      hasFallback: edge.hasFallback,
      unit: edge.unit,
      source: edge.source,
      targetMounted: edge.targetMounted,
    }));
  assert.deepEqual(adaptationReads, [
    {
      field: 'enduranceIndex',
      optionalPart: true,
      required: false,
      hasFallback: true,
      unit: '1',
      source: 'declared',
      targetMounted: true,
    },
    {
      field: 'recoveryDebt',
      optionalPart: true,
      required: false,
      hasFallback: true,
      unit: '1',
      source: 'declared',
      targetMounted: true,
    },
  ]);
  const leptinReads = beforeGraph.edges.reads
    .filter((edge) => edge.fromPart === 'interoception' && edge.toPart === 'energyBalance')
    .map((edge) => ({
      field: edge.toField,
      optionalPart: edge.optionalPart,
      optionalField: edge.optionalField,
      required: edge.required,
      hasFallback: edge.hasFallback,
      unit: edge.unit,
      source: edge.source,
      targetMounted: edge.targetMounted,
    }));
  assert.deepEqual(leptinReads, [
    {
      field: 'leptinRelative',
      optionalPart: true,
      optionalField: true,
      required: false,
      hasFallback: true,
      unit: '1',
      source: 'declared',
      targetMounted: true,
    },
  ]);
  assert.equal(
    beforeGraph.edges.reads.some((edge) => edge.fromPart === 'energyBalance' && edge.toPart === 'interoception'),
    false,
    'energyBalance must not read interoception (no reverse edge)',
  );
  const rewardLeptinReads = beforeGraph.edges.reads
    .filter((edge) => edge.fromPart === 'reward' && edge.toPart === 'energyBalance')
    .map((edge) => ({
      field: edge.toField,
      optionalPart: edge.optionalPart,
      optionalField: edge.optionalField,
      required: edge.required,
      hasFallback: edge.hasFallback,
      unit: edge.unit,
      source: edge.source,
      targetMounted: edge.targetMounted,
    }));
  assert.deepEqual(rewardLeptinReads, [
    {
      field: 'leptinRelative',
      optionalPart: true,
      optionalField: true,
      required: false,
      hasFallback: true,
      unit: '1',
      source: 'declared',
      targetMounted: true,
    },
  ]);
  assert.equal(
    beforeGraph.edges.reads.some((edge) => edge.fromPart === 'energyBalance' && edge.toPart === 'reward'),
    false,
    'energyBalance must not read reward (no reverse edge)',
  );
  assert.equal(beforeGraph.summary.transferEdgeCount, 19);
  assert.equal(beforeGraph.generatedFrom.observedRounds, 0);
  assert.equal(beforeGraph.diagnostics.observedDiff.available, false);

  // Run two ticks -> runtime observations populate cycles and observed diffs
  assert.deepEqual(await gateway.tick(), { ran: true, failed: false });
  assert.deepEqual(await gateway.tick(), { ran: true, failed: false });

  const httpGraphRes = await fetch(`http://127.0.0.1:${gateway.port}/graph`);
  assert.equal(httpGraphRes.status, 200);
  const afterGraph = await httpGraphRes.json();
  assert.equal(afterGraph.generatedFrom.observedRounds, 2);
  assert.equal(afterGraph.generatedFrom.lastObservedSimulatedSeconds, 120);
  assert.equal(afterGraph.diagnostics.observedDiff.available, true);
  assert.ok(afterGraph.cycles.combined.length >= 1, 'combined graph should detect physiological SCC cycles');
  assert.ok(afterGraph.cycles.combined[0].size >= 10);

  // physicalActivity only checks presence of ovaries/testes without reading fields -> reported under partProbes
  assert.ok(
    afterGraph.diagnostics.observedDiff.partProbes.some(
      (p) => p.partId === 'physicalActivity' && (p.toPart === 'ovaries' || p.toPart === 'testes'),
    ),
  );

  // Security / sanitization: GET /graph never leaks local filesystem paths or sexualCuePhrases
  const serialized = JSON.stringify(afterGraph);
  assert.equal(serialized.includes(dir), false);
  assert.equal(serialized.includes('sexualCuePhrases'), false);

  // Method enforcement: POST /graph returns 405
  const postRes = await fetch(`http://127.0.0.1:${gateway.port}/graph`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('allow'), 'GET');

  // State checkpoint file stays clean of runtime telemetry
  const savedCheckpoint = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(Object.hasOwn(savedCheckpoint, 'observedReads'), false);
  assert.equal(Object.hasOwn(savedCheckpoint.snapshot, 'observedReads'), false);

  // Schema fallback generates isomorphic static contract summary (minus runtime telemetry)
  const schema = gateway.getSchema();
  const staticFromSchema = buildStaticGraphFromSchema(schema);
  assert.equal(staticFromSchema.summary.mountedNodeCount, readManifest(rootManifestPath).scripts.length);
  assert.equal(staticFromSchema.summary.transferEdgeCount, 19);
  assert.equal(staticFromSchema.summary.declaredReadsModuleCount, 7);
});

test('graph updates automatically when adding a custom module, handles self-reads safely, and ignores rolled-back failed batches', async (t) => {
  silence(t);
  const dir = makeTempDir(t);
  const statePath = join(dir, 'body-state.json');
  const manifestPath = join(dir, 'manifest.json');
  const failFlagPath = join(dir, 'fail.flag');

  writeFileSync(join(dir, 'source.mjs'), `
    export const id = 'sourcePart';
    export const actionTypes = [];
    export const initialState = { level: 100, outputMl: 0 };
    export const fields = {
      level: { unit: 'mL', mode: 'absolute', transferOut: ['sinkPart.level'] },
      outputMl: { unit: 'mL', mode: 'absolute' },
    };
    export const reads = {
      fields: [{ source: 'sinkPart.score', unit: '1', optionalPart: true, fallback: 0 }],
    };
    export function heartbeat(io) {
      const own = io.read('sourcePart');
      const sink = io.read('sinkPart');
      // Self-read passed straight into io.write must work cleanly without Proxy cloning failure.
      io.write({ ...own, outputMl: (sink?.score ?? 0) + 1 });
      if (own.level >= 90) {
        io.add('sinkPart', 'accumulated', 5);
        io.transfer('sourcePart', 'level', 'sinkPart', 'level', 10);
      }
    }
  `);

  writeFileSync(join(dir, 'sink.mjs'), `
    import { existsSync } from 'node:fs';
    export const id = 'sinkPart';
    export const actionTypes = ['fail_now'];
    export const initialState = { level: 10, score: 2, accumulated: 0 };
    export const fields = {
      level: { unit: 'mL', mode: 'absolute', transferIn: ['sourcePart.level'] },
      score: { unit: '1', mode: 'absolute' },
      accumulated: { unit: '1', mode: 'additive', contributors: ['sourcePart'] },
    };
    export const reads = {
      fields: [{ source: 'sourcePart.outputMl', unit: 'mL' }],
    };
    export function heartbeat(io) {
      const own = io.read('sinkPart');
      const src = io.read('sourcePart');
      if (io.actions.some((a) => a.type === 'fail_now') && existsSync(${JSON.stringify(failFlagPath)})) {
        throw new Error('simulated transient failure');
      }
      // Reads undeclared sourcePart.level as well
      const unused = src?.level ?? 0;
      io.write({ ...own, score: (src?.outputMl ?? 0) + (unused > 0 ? 1 : 0) });
    }
  `);

  writeFileSync(manifestPath, JSON.stringify({
    scripts: ['./source.mjs', './sink.mjs'],
    catchUpMinutes: 10,
    scriptTimeoutMs: 5000,
  }));

  const gw = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => 0 });
  let gwStopped = false;
  t.after(async () => {
    if (!gwStopped) {
      gwStopped = true;
      gwStopped = true;
  await gw.stop();
    }
  });
  await gw.ready;

  // Trigger transient failure on round 1 -> MUST NOT record observedRounds or observed reads
  writeFileSync(failFlagPath, '1');
  assert.equal(gw.submitAction({ id: 'fail-1', type: 'fail_now' }).statusCode, 202);
  const failedTick = await gw.tick();
  assert.equal(failedTick.failed, true);
  assert.equal(gw.getGraph().generatedFrom.observedRounds, 0);

  // Successful retry of the same batch records observed reads and exposes cycle + additive + transfer + undeclared read
  unlinkSync(failFlagPath);
  const okTick = await gw.tick();
  assert.deepEqual(okTick, { ran: true, failed: false });
  const graph1 = gw.getGraph();
  assert.equal(graph1.generatedFrom.observedRounds, 1);
  assert.equal(graph1.summary.additiveEdgeCount, 1);
  assert.equal(graph1.summary.transferEdgeCount, 1);
  assert.ok(graph1.cycles.combined.some((c) => c.size === 2));
  assert.deepEqual(graph1.diagnostics.observedDiff.undeclaredObservedReads, [
    { partId: 'sinkPart', toPart: 'sourcePart', toField: 'level', timing: 'round-start' },
  ]);
  gwStopped = true;
  await gw.stop();

  // Add a third module into manifest and restart -> graph automatically picks up new node & consumer link
  writeFileSync(join(dir, 'observer.mjs'), `
    export const id = 'observerPart';
    export const actionTypes = [];
    export const initialState = { seen: 0 };
    export const fields = { seen: { unit: '1', mode: 'absolute' } };
    export const reads = {
      fields: [{ source: 'sinkPart.accumulated', unit: '1' }],
    };
    export function heartbeat(io) {
      io.write({ seen: io.read('sinkPart').accumulated });
    }
  `);
  writeFileSync(manifestPath, JSON.stringify({
    scripts: ['./source.mjs', './sink.mjs', './observer.mjs'],
    catchUpMinutes: 10,
    scriptTimeoutMs: 5000,
  }));

  const gw2 = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => 60_000 });
  t.after(async () => {
    await gw2.stop();
  });
  await gw2.ready;
  await gw2.tick();

  const graph2 = gw2.getGraph();
  assert.equal(graph2.summary.mountedNodeCount, 3);
  const observerNode = graph2.nodes.find((n) => n.id === 'observerPart');
  const sinkNode = graph2.nodes.find((n) => n.id === 'sinkPart');
  assert.deepEqual(observerNode?.dependencies, ['sinkPart']);
  assert.ok(sinkNode?.consumers.includes('observerPart'));
});

test('worker rebuild after failure preserves prior observed edges, observedRounds, and probe-to-field upgrade', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-graph-rebuild-'));
  const manifestPath = join(dir, 'body-modules.json');
  const statePath = join(dir, 'body-state.json');
  const modePath = join(dir, 'mode.txt');
  writeFileSync(modePath, 'probe');

  writeFileSync(join(dir, 'provider.mjs'), `
    export const id = 'provider';
    export const actionTypes = [];
    export const initialState = { level: 1, tag: 2 };
    export const fields = {
      level: { unit: '1', mode: 'absolute' },
      tag: { unit: '1', mode: 'absolute' },
    };
    export function heartbeat(io) {
      const own = io.read('provider');
      io.write({ level: own.level + 1, tag: own.tag });
    }
  `);

  writeFileSync(join(dir, 'consumer.mjs'), `
    import { readFileSync } from 'node:fs';
    export const id = 'consumer';
    export const actionTypes = [];
    export const initialState = { seen: 0 };
    export const fields = { seen: { unit: '1', mode: 'absolute' } };
    export function heartbeat(io) {
      const mode = readFileSync(${JSON.stringify(modePath)}, 'utf8').trim();
      const own = io.read('consumer');
      const p = io.read('provider');
      if (mode === 'probe') {
        io.write({ seen: own.seen + 1 });
        return;
      }
      if (mode === 'throw') {
        void p.tag;
        throw new Error('simulated worker crash');
      }
      io.write({ seen: own.seen + p.level });
    }
  `);

  writeFileSync(manifestPath, JSON.stringify({
    scripts: ['./provider.mjs', './consumer.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));

  let clock = 0;
  const gw = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => clock });
  t.after(() => gw.stop());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await gw.ready;

  // Round 1: probe only (reads 'provider' without reading any field)
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g1 = gw.getGraph();
  assert.equal(g1.generatedFrom.observedRounds, 1);
  assert.ok(g1.edges.probes.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'));
  assert.equal(g1.edges.reads.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'), false);

  // Round 2: throws -> discards worker -> MUST NOT increment observedRounds or leak failed edge provider.tag
  writeFileSync(modePath, 'throw');
  clock += 60_000;
  const failed = await gw.tick();
  assert.equal(failed.failed, true);
  const g2 = gw.getGraph();
  assert.equal(g2.generatedFrom.observedRounds, 1);
  assert.ok(g2.edges.probes.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'));
  assert.equal(g2.edges.reads.some((e) => e.toField === 'tag'), false);

  // Round 3: worker rebuilds and reads provider.level -> upgrades probe to real field read, observedRounds=2
  writeFileSync(modePath, 'field');
  const recovered = await gw.tick();
  assert.deepEqual(recovered, { ran: true, failed: false });
  const g3 = gw.getGraph();
  assert.equal(g3.generatedFrom.observedRounds, 2);
  assert.equal(g3.edges.probes.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'), false);
  assert.ok(g3.edges.reads.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider' && e.toField === 'level' && e.source === 'observed'));
  assert.equal(g3.edges.reads.some((e) => e.toField === 'tag'), false);
});

test('incremental observedReads: commit failure retains unconfirmed edges for retry and null-delta still advances observedRounds', async (t) => {
  silence(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-graph-inc-'));
  const stateDir = join(dir, 'state');
  const manifestPath = join(dir, 'body-modules.json');
  const statePath = join(stateDir, 'body-state.json');
  const modePath = join(dir, 'mode.txt');
  writeFileSync(modePath, 'probe');

  writeFileSync(join(dir, 'provider.mjs'), `
    export const id = 'provider';
    export const actionTypes = [];
    export const initialState = { level: 1, extra: 2 };
    export const fields = {
      level: { unit: '1', mode: 'absolute' },
      extra: { unit: '1', mode: 'absolute' },
    };
    export function heartbeat(io) {
      const own = io.read('provider');
      io.write({ level: own.level + 1, extra: own.extra });
    }
  `);

  writeFileSync(join(dir, 'consumer.mjs'), `
    import { readFileSync } from 'node:fs';
    export const id = 'consumer';
    export const actionTypes = [];
    export const initialState = { seen: 0 };
    export const fields = { seen: { unit: '1', mode: 'absolute' } };
    export function heartbeat(io) {
      const mode = readFileSync(${JSON.stringify(modePath)}, 'utf8').trim();
      const own = io.read('consumer');
      const p = io.read('provider');
      if (mode === 'probe') {
        io.write({ seen: own.seen + 1 });
        return;
      }
      io.write({ seen: own.seen + p.level + (mode === 'extra' ? p.extra : 0) });
    }
  `);

  writeFileSync(manifestPath, JSON.stringify({
    scripts: ['./provider.mjs', './consumer.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));

  let clock = 0;
  const gw = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => clock });
  t.after(async () => {
    try { chmodSync(stateDir, 0o755); } catch {}
    await gw.stop();
  });
  t.after(() => {
    try { chmodSync(stateDir, 0o755); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  await gw.ready;

  // Round 1: initial probe edge confirmed on next round
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  assert.equal(gw.getGraph().generatedFrom.observedRounds, 1);
  assert.ok(gw.getGraph().edges.probes.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'));

  // Round 2: identical probe -> worker sends null delta, observedRounds still advances to 2
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g2 = gw.getGraph();
  assert.equal(g2.generatedFrom.observedRounds, 2);
  assert.equal(g2.generatedFrom.lastObservedSimulatedSeconds, 120);
  assert.ok(g2.edges.probes.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'));

  // Round 3: introduce new field read (provider.level) while checkpoint dir is read-only -> pre-commit/final-commit fails
  writeFileSync(modePath, 'level');
  clock += 60_000;
  chmodSync(stateDir, 0o555);
  const failedCommit = await gw.tick();
  chmodSync(stateDir, 0o755);
  assert.equal(failedCommit.failed, true);
  // Failed commit must NOT advance observedRounds or confirm the new field edge
  assert.equal(gw.getGraph().generatedFrom.observedRounds, 2);
  assert.equal(gw.getGraph().edges.reads.some((e) => e.toField === 'level'), false);

  // Retry Round 3: worker did NOT receive commit ack for epoch 3, so it MUST resend provider.level
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g3 = gw.getGraph();
  assert.equal(g3.generatedFrom.observedRounds, 3);
  assert.equal(g3.generatedFrom.lastObservedSimulatedSeconds, 180);
  assert.equal(g3.edges.probes.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider'), false);
  assert.ok(g3.edges.reads.some((e) => e.fromPart === 'consumer' && e.toPart === 'provider' && e.toField === 'level' && e.source === 'observed'));

  // Round 4: steady state (no new edge) -> null delta still increments observedRounds to 4
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  assert.equal(gw.getGraph().generatedFrom.observedRounds, 4);

  // Round 5: another new field (provider.extra) arrives cleanly after null-delta rounds
  writeFileSync(modePath, 'extra');
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g5 = gw.getGraph();
  assert.equal(g5.generatedFrom.observedRounds, 5);
  assert.ok(g5.edges.reads.some((e) => e.toField === 'extra' && e.source === 'observed'));
});

test('dsh-qz2.13 incremental graph cache: 0->1 available flip with zero reads, steady-round scalar sync on JS/HTTP, and mutation isolation', async (t) => {
  silence(t);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-graph-cache-'));
  const manifestPath = join(dir, 'body-modules.json');
  const statePath = join(dir, 'body-state.json');

  writeFileSync(join(dir, 'quiet.mjs'), `
    export const id = 'quiet';
    export const actionTypes = [];
    export const initialState = { count: 0 };
    export const fields = { count: { unit: '1', mode: 'absolute' } };
    export const reads = { fields: [] };
    export function heartbeat() {}
  `);
  writeFileSync(manifestPath, JSON.stringify({
    scripts: ['./quiet.mjs'],
    catchUpMinutes: 0,
    scriptTimeoutMs: 2000,
  }));

  let clock = 0;
  const gw = startGateway({ manifestPath, statePath, port: 0, autoTick: false, now: () => clock });
  t.after(() => gw.stop());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const info = await gw.ready;

  // Before round 1: observedRounds = 0, observedDiff.available = false
  const g0 = gw.getGraph();
  assert.equal(g0.generatedFrom.observedRounds, 0);
  assert.equal(g0.diagnostics.observedDiff.available, false);
  assert.equal(g0.diagnostics.observedDiff.observedRounds, 0);
  // Mutating caller copy MUST NOT leak into cache
  g0.generatedFrom.observedRounds = 999;
  g0.nodes.push({ id: 'injected' });
  const g0Http = await (await fetch(`${info.url}/graph`)).json();
  assert.equal(g0Http.generatedFrom.observedRounds, 0);
  assert.equal(g0Http.nodes.length, 1);

  // Round 1 with ZERO reads still flips observedDiff.available false -> true
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g1Js = gw.getGraph();
  const g1Http = await (await fetch(`${info.url}/graph`)).json();
  assert.deepEqual(g1Http, g1Js);
  assert.equal(g1Js.generatedFrom.observedRounds, 1);
  assert.equal(g1Js.generatedFrom.lastObservedSimulatedSeconds, 60);
  assert.equal(g1Js.diagnostics.observedDiff.available, true);
  assert.equal(g1Js.diagnostics.observedDiff.observedRounds, 1);

  // Rounds 2 & 3 with no topology change still advance round scalars on both JS and HTTP /graph
  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g2Http = await (await fetch(`${info.url}/graph`)).json();
  assert.equal(g2Http.generatedFrom.observedRounds, 2);
  assert.equal(g2Http.generatedFrom.lastObservedSimulatedSeconds, 120);
  assert.equal(g2Http.diagnostics.observedDiff.observedRounds, 2);

  clock += 60_000;
  assert.deepEqual(await gw.tick(), { ran: true, failed: false });
  const g3Js = gw.getGraph();
  const g3Http = await (await fetch(`${info.url}/graph`)).json();
  assert.deepEqual(g3Http, g3Js);
  assert.equal(g3Js.generatedFrom.observedRounds, 3);
  assert.equal(g3Js.generatedFrom.lastObservedSimulatedSeconds, 180);
  assert.equal(g3Js.diagnostics.observedDiff.observedRounds, 3);
});
