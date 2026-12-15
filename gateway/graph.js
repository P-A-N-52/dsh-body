import { isPlainObject as isRecord } from '../json-safe.js';
import { projectReads } from './reads.js';

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function splitTwoPartRef(ref) {
  if (typeof ref !== 'string') return null;
  const dot = ref.indexOf('.');
  if (dot <= 0 || dot >= ref.length - 1) return null;
  const secondDot = ref.indexOf('.', dot + 1);
  if (secondDot !== -1) return null;
  return [ref.slice(0, dot), ref.slice(dot + 1)];
}

function computeSccs(nodeIds, adjacencyMap) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const rawSccs = [];

  // Iterative Tarjan avoids stack overflow on arbitrarily large manifests.
  for (const startId of nodeIds) {
    if (indices.has(startId)) continue;
    const callStack = [{ id: startId, neighbors: sortedUnique(adjacencyMap.get(startId) ?? []), nextIdx: 0 }];
    indices.set(startId, index);
    lowlink.set(startId, index);
    index += 1;
    stack.push(startId);
    onStack.add(startId);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (frame.nextIdx < frame.neighbors.length) {
        const neighbor = frame.neighbors[frame.nextIdx];
        frame.nextIdx += 1;
        if (!indices.has(neighbor)) {
          indices.set(neighbor, index);
          lowlink.set(neighbor, index);
          index += 1;
          stack.push(neighbor);
          onStack.add(neighbor);
          callStack.push({
            id: neighbor,
            neighbors: sortedUnique(adjacencyMap.get(neighbor) ?? []),
            nextIdx: 0,
          });
        } else if (onStack.has(neighbor)) {
          lowlink.set(frame.id, Math.min(lowlink.get(frame.id), indices.get(neighbor)));
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1];
          lowlink.set(parent.id, Math.min(lowlink.get(parent.id), lowlink.get(frame.id)));
        }
        if (lowlink.get(frame.id) === indices.get(frame.id)) {
          const component = [];
          while (stack.length > 0) {
            const member = stack.pop();
            onStack.delete(member);
            component.push(member);
            if (member === frame.id) break;
          }
          if (component.length >= 2) {
            rawSccs.push(sortedUnique(component));
          }
        }
      }
    }
  }

  rawSccs.sort((a, b) => (
    b.length !== a.length
      ? b.length - a.length
      : (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  ));

  return rawSccs.map((members, idx) => {
    const memberSet = new Set(members);
    let edgeCount = 0;
    for (const member of members) {
      for (const next of adjacencyMap.get(member) ?? []) {
        if (next !== member && memberSet.has(next)) {
          edgeCount += 1;
        }
      }
    }
    return { members, size: members.length, edgeCount, rank: idx + 1 };
  });
}

function addDirectedEdge(adj, fromPart, toPart) {
  if (!fromPart || !toPart || fromPart === toPart) return;
  let targets = adj.get(fromPart);
  if (!targets) {
    targets = new Set();
    adj.set(fromPart, targets);
  }
  targets.add(toPart);
}

function formatEdgeSource(hasDeclared, hasObserved) {
  if (hasDeclared && hasObserved) return 'both';
  return hasDeclared ? 'declared' : 'observed';
}

/**
 * Builds a deterministic, JSON-safe dependency graph and contract/observation
 * diagnostic report from loaded module metadata and optional committed runtime
 * observation telemetry.
 */
export function buildDependencyGraph({
  bodyId = null,
  active = false,
  loaded = false,
  modules = [],
  observed = null,
} = {}) {
  const safeModules = Array.isArray(modules) ? modules.filter((m) => isRecord(m) && typeof m.id === 'string' && m.id) : [];
  const moduleById = new Map(safeModules.map((m) => [m.id, m]));
  const mountedIds = new Set(moduleById.keys());
  const externalNodeIds = new Set();

  const fieldUnitLookup = new Map();
  for (const mod of safeModules) {
    for (const [fieldName, decl] of Object.entries(mod.fields ?? {})) {
      if (isRecord(decl) && typeof decl.unit === 'string') {
        fieldUnitLookup.set(`${mod.id}.${fieldName}`, decl.unit);
      }
    }
  }

  const readMap = new Map();
  const transferMap = new Map();
  const additiveMap = new Map();
  const callMap = new Map();
  const probeMap = new Map();

  const declaredScanSet = new Set();
  const observedScanSet = new Set();
  const declaredFuncByModule = new Map();
  const observedFuncByModule = new Map();
  const configByModule = new Map();

  const observedRounds = Number.isInteger(observed?.observedRounds) && observed.observedRounds >= 0
    ? observed.observedRounds
    : 0;
  const lastObservedSimulatedSeconds = (
    typeof observed?.lastObservedSimulatedSeconds === 'number'
    && Number.isFinite(observed.lastObservedSimulatedSeconds)
  )
    ? observed.lastObservedSimulatedSeconds
    : null;
  const observedModules = isRecord(observed?.modules) ? observed.modules : {};

  function ensureTargetNode(partId) {
    if (partId && !mountedIds.has(partId)) {
      externalNodeIds.add(partId);
    }
  }

  // 1. Contract extraction across mounted modules
  for (const mod of safeModules) {
    const partId = mod.id;

    // 1a. Transfers and additive contributors from declared fields
    for (const [fieldName, decl] of Object.entries(mod.fields ?? {})) {
      if (!isRecord(decl)) continue;
      const unit = typeof decl.unit === 'string' ? decl.unit : null;
      if (Array.isArray(decl.transferOut)) {
        for (const ref of decl.transferOut) {
          const parsed = splitTwoPartRef(ref);
          if (!parsed) continue;
          const [toPart, toField] = parsed;
          ensureTargetNode(toPart);
          const key = `${partId}\0${fieldName}\0${toPart}\0${toField}`;
          if (!transferMap.has(key)) {
            transferMap.set(key, {
              fromPart: partId,
              fromField: fieldName,
              toPart,
              toField,
              unit,
              targetMounted: mountedIds.has(toPart),
            });
          }
        }
      }
      if (decl.mode === 'additive' && Array.isArray(decl.contributors)) {
        for (const contributorId of decl.contributors) {
          if (typeof contributorId !== 'string' || !contributorId) continue;
          ensureTargetNode(contributorId);
          const key = `${contributorId}\0${partId}\0${fieldName}`;
          if (!additiveMap.has(key)) {
            additiveMap.set(key, {
              fromPart: contributorId,
              toPart: partId,
              toField: fieldName,
              unit,
              sourceMounted: mountedIds.has(contributorId),
            });
          }
        }
      }
    }

    // 1b. Manifest `inject` entries (sanitized `{ alias, partId, field }`)
    const injectByAlias = new Map();
    if (Array.isArray(mod.inject)) {
      for (const entry of mod.inject) {
        if (!isRecord(entry) || typeof entry.alias !== 'string' || typeof entry.partId !== 'string') continue;
        ensureTargetNode(entry.partId);
        const field = typeof entry.field === 'string' && entry.field ? entry.field : null;
        injectByAlias.set(entry.alias, { partId: entry.partId, field });
        const key = `${partId}\0inject\0${entry.partId}\0${entry.alias}`;
        if (!callMap.has(key)) {
          callMap.set(key, {
            fromPart: partId,
            toPart: entry.partId,
            name: entry.alias,
            targetField: field,
            kind: 'inject',
            declared: true,
            observed: false,
            targetMounted: mountedIds.has(entry.partId),
          });
        }
      }
    }

    // 1c. Declared `reads` contract
    const reads = mod.reads;
    if (isRecord(reads)) {
      const readSections = [
        ['fields', 'round-start'],
        ['published', 'last-published'],
      ];
      for (const [section, timing] of readSections) {
        for (const entry of reads[section] ?? []) {
          const parsed = splitTwoPartRef(entry?.source);
          if (!parsed) continue;
          const [toPart, toField] = parsed;
          if (toPart === partId) continue;
          ensureTargetNode(toPart);
          const optionalPart = Boolean(entry.optionalPart);
          const optionalField = Boolean(entry.optionalField);
          const key = `${partId}\0${toPart}\0${toField}\0${timing}`;
          const prev = readMap.get(key);
          if (!prev) {
            readMap.set(key, {
              fromPart: partId,
              toPart,
              toField,
              timing,
              required: !optionalPart && !optionalField,
              optionalPart,
              optionalField,
              unit: typeof entry.unit === 'string' ? entry.unit : (fieldUnitLookup.get(`${toPart}.${toField}`) ?? null),
              hasFallback: Object.hasOwn(entry, 'fallback'),
              targetMounted: mountedIds.has(toPart),
              declared: true,
              observed: false,
            });
          } else {
            prev.declared = true;
            prev.optionalPart = prev.optionalPart || optionalPart;
            prev.optionalField = prev.optionalField || optionalField;
            prev.required = !prev.optionalPart && !prev.optionalField;
            prev.hasFallback = prev.hasFallback || Object.hasOwn(entry, 'fallback');
          }
        }
      }
      if (reads.scan === true) declaredScanSet.add(partId);
      if (Array.isArray(reads.config) && reads.config.length > 0) {
        configByModule.set(partId, sortedUnique(reads.config.filter((s) => typeof s === 'string' && s)));
      }
      if (Array.isArray(reads.functions) && reads.functions.length > 0) {
        declaredFuncByModule.set(partId, sortedUnique(reads.functions.filter((s) => typeof s === 'string' && s)));
      }
    }

    // 1d. Merge runtime observation for this module
    const obs = isRecord(observedModules[partId]) ? observedModules[partId] : null;
    if (obs) {
      if (obs.scan === true) observedScanSet.add(partId);
      const readFieldTargetParts = new Set();
      for (const [obsKey, timing] of [
        ['fields', 'round-start'],
        ['published', 'last-published'],
      ]) {
        for (const ref of obs[obsKey] ?? []) {
          const parsed = splitTwoPartRef(ref);
          if (!parsed) continue;
          const [toPart, toField] = parsed;
          if (toPart === partId) continue;
          if (obsKey === 'fields') readFieldTargetParts.add(toPart);
          ensureTargetNode(toPart);
          const key = `${partId}\0${toPart}\0${toField}\0${timing}`;
          const prev = readMap.get(key);
          if (!prev) {
            readMap.set(key, {
              fromPart: partId,
              toPart,
              toField,
              timing,
              required: false,
              optionalPart: false,
              optionalField: false,
              unit: fieldUnitLookup.get(`${toPart}.${toField}`) ?? null,
              hasFallback: false,
              targetMounted: mountedIds.has(toPart),
              declared: false,
              observed: true,
            });
          } else {
            prev.observed = true;
          }
        }
      }

      for (const targetPart of obs.probes ?? []) {
        if (typeof targetPart !== 'string' || !targetPart || targetPart === partId) continue;
        if (readFieldTargetParts.has(targetPart)) continue;
        ensureTargetNode(targetPart);
        const key = `${partId}\0${targetPart}`;
        if (!probeMap.has(key)) {
          probeMap.set(key, {
            fromPart: partId,
            toPart: targetPart,
            targetMounted: mountedIds.has(targetPart),
            source: 'observed',
          });
        }
      }

      if (Array.isArray(obs.functions)) {
        const obsFns = sortedUnique(obs.functions.filter((s) => typeof s === 'string' && s));
        if (obsFns.length > 0) observedFuncByModule.set(partId, obsFns);
        for (const alias of obsFns) {
          const inj = injectByAlias.get(alias);
          if (inj) {
            const cKey = `${partId}\0inject\0${inj.partId}\0${alias}`;
            const existing = callMap.get(cKey);
            if (existing) existing.observed = true;
          }
        }
      }

      for (const ref of obs.calls ?? []) {
        const parsed = splitTwoPartRef(ref);
        if (!parsed) continue;
        const [toPart, fnName] = parsed;
        if (toPart === partId) continue;
        ensureTargetNode(toPart);
        const key = `${partId}\0call\0${toPart}\0${fnName}`;
        const prev = callMap.get(key);
        if (!prev) {
          callMap.set(key, {
            fromPart: partId,
            toPart,
            name: fnName,
            targetField: null,
            kind: 'call',
            declared: false,
            observed: true,
            targetMounted: mountedIds.has(toPart),
          });
        } else {
          prev.observed = true;
        }
      }
    }
  }

  // 2. Finalize sorted edge lists
  const readsEdges = [...readMap.values()]
    .map((entry) => ({
      fromPart: entry.fromPart,
      toPart: entry.toPart,
      toField: entry.toField,
      timing: entry.timing,
      required: entry.required,
      optionalPart: entry.optionalPart,
      optionalField: entry.optionalField,
      unit: entry.unit,
      hasFallback: entry.hasFallback,
      targetMounted: entry.targetMounted,
      source: formatEdgeSource(entry.declared, entry.observed),
    }))
    .sort((a, b) => (
      `${a.fromPart}.${a.toPart}.${a.toField}.${a.timing}`
        .localeCompare(`${b.fromPart}.${b.toPart}.${b.toField}.${b.timing}`)
    ));

  const transferEdges = [...transferMap.values()].sort((a, b) => (
    `${a.fromPart}.${a.fromField}->${a.toPart}.${a.toField}`
      .localeCompare(`${b.fromPart}.${b.fromField}->${b.toPart}.${b.toField}`)
  ));

  const additiveEdges = [...additiveMap.values()].sort((a, b) => (
    `${a.fromPart}->${a.toPart}.${a.toField}`
      .localeCompare(`${b.fromPart}->${b.toPart}.${b.toField}`)
  ));

  const callEdges = [...callMap.values()]
    .map((entry) => ({
      fromPart: entry.fromPart,
      toPart: entry.toPart,
      name: entry.name,
      targetField: entry.targetField,
      kind: entry.kind,
      targetMounted: entry.targetMounted,
      source: formatEdgeSource(entry.declared, entry.observed),
    }))
    .sort((a, b) => (
      `${a.fromPart}.${a.kind}.${a.toPart}.${a.name}`
        .localeCompare(`${b.fromPart}.${b.kind}.${b.toPart}.${b.name}`)
    ));

  const probeEdges = [...probeMap.values()].sort((a, b) => (
    `${a.fromPart}->${a.toPart}`.localeCompare(`${b.fromPart}->${b.toPart}`)
  ));

  // 3. Build causal adjacency graphs (`source -> affectedTarget`) for SCC & dependencies/consumers
  const allNodeIds = sortedUnique([...mountedIds, ...externalNodeIds]);
  const declaredAdj = new Map(allNodeIds.map((id) => [id, new Set()]));
  const combinedAdj = new Map(allNodeIds.map((id) => [id, new Set()]));
  const reverseCombinedAdj = new Map(allNodeIds.map((id) => [id, new Set()]));
  const selfLoops = new Set();

  for (const edge of readsEdges) {
    // Information flows `toPart -> fromPart`
    if (edge.source === 'declared' || edge.source === 'both') {
      addDirectedEdge(declaredAdj, edge.toPart, edge.fromPart);
    }
    addDirectedEdge(combinedAdj, edge.toPart, edge.fromPart);
    addDirectedEdge(reverseCombinedAdj, edge.fromPart, edge.toPart);
  }
  for (const edge of transferEdges) {
    if (edge.fromPart === edge.toPart) selfLoops.add(edge.fromPart);
    addDirectedEdge(declaredAdj, edge.fromPart, edge.toPart);
    addDirectedEdge(combinedAdj, edge.fromPart, edge.toPart);
    addDirectedEdge(reverseCombinedAdj, edge.toPart, edge.fromPart);
  }
  for (const edge of additiveEdges) {
    if (edge.fromPart === edge.toPart) selfLoops.add(edge.fromPart);
    addDirectedEdge(declaredAdj, edge.fromPart, edge.toPart);
    addDirectedEdge(combinedAdj, edge.fromPart, edge.toPart);
    addDirectedEdge(reverseCombinedAdj, edge.toPart, edge.fromPart);
  }
  for (const edge of callEdges) {
    if (edge.source === 'declared' || edge.source === 'both') {
      addDirectedEdge(declaredAdj, edge.toPart, edge.fromPart);
    }
    addDirectedEdge(combinedAdj, edge.toPart, edge.fromPart);
    addDirectedEdge(reverseCombinedAdj, edge.fromPart, edge.toPart);
  }
  for (const edge of probeEdges) {
    addDirectedEdge(combinedAdj, edge.toPart, edge.fromPart);
    addDirectedEdge(reverseCombinedAdj, edge.fromPart, edge.toPart);
  }

  const declaredSccs = computeSccs(allNodeIds, declaredAdj).map((scc, i) => ({
    id: `dscc-${i + 1}`,
    ...scc,
  }));
  const combinedSccs = computeSccs(allNodeIds, combinedAdj).map((scc, i) => ({
    id: `scc-${i + 1}`,
    ...scc,
  }));

  const declaredSccByPart = new Map();
  for (const scc of declaredSccs) {
    for (const member of scc.members) declaredSccByPart.set(member, scc.id);
  }
  const combinedSccByPart = new Map();
  for (const scc of combinedSccs) {
    for (const member of scc.members) combinedSccByPart.set(member, scc.id);
  }

  // 4. Node index with incoming/outgoing summaries
  const declaredReadsByPart = new Map(allNodeIds.map((id) => [id, []]));
  const observedReadsByPart = new Map(allNodeIds.map((id) => [id, []]));
  const readByPart = new Map(allNodeIds.map((id) => [id, []]));
  const transferOutByPart = new Map(allNodeIds.map((id) => [id, []]));
  const transferInByPart = new Map(allNodeIds.map((id) => [id, []]));
  const additiveOutByPart = new Map(allNodeIds.map((id) => [id, []]));
  const additiveInByPart = new Map(allNodeIds.map((id) => [id, []]));

  for (const edge of readsEdges) {
    if (edge.source === 'declared' || edge.source === 'both') {
      declaredReadsByPart.get(edge.fromPart)?.push(edge.toPart);
    }
    if (edge.source === 'observed' || edge.source === 'both') {
      observedReadsByPart.get(edge.fromPart)?.push(edge.toPart);
    }
    readByPart.get(edge.toPart)?.push(edge.fromPart);
  }
  for (const edge of transferEdges) {
    transferOutByPart.get(edge.fromPart)?.push(edge.toPart);
    transferInByPart.get(edge.toPart)?.push(edge.fromPart);
  }
  for (const edge of additiveEdges) {
    additiveOutByPart.get(edge.fromPart)?.push(edge.toPart);
    additiveInByPart.get(edge.toPart)?.push(edge.fromPart);
  }

  const nodes = allNodeIds.map((id) => {
    const mod = moduleById.get(id);
    const mounted = Boolean(mod);
    const readsDeclared = Boolean(mod && mod.reads !== undefined);
    return {
      id,
      mounted,
      origin: mod?.origin ?? null,
      readsDeclared,
      scanDeclared: declaredScanSet.has(id),
      scanObserved: observedScanSet.has(id),
      configKeys: configByModule.get(id) ?? [],
      declaredReads: sortedUnique(declaredReadsByPart.get(id) ?? []),
      observedReads: sortedUnique(observedReadsByPart.get(id) ?? []),
      readBy: sortedUnique(readByPart.get(id) ?? []),
      transferOutTo: sortedUnique(transferOutByPart.get(id) ?? []),
      transferInFrom: sortedUnique(transferInByPart.get(id) ?? []),
      additiveOutTo: sortedUnique(additiveOutByPart.get(id) ?? []),
      additiveInFrom: sortedUnique(additiveInByPart.get(id) ?? []),
      dependencies: sortedUnique([...(reverseCombinedAdj.get(id) ?? [])]),
      consumers: sortedUnique([...(combinedAdj.get(id) ?? [])]),
      declaredSccId: declaredSccByPart.get(id) ?? null,
      sccId: combinedSccByPart.get(id) ?? null,
      selfLoop: selfLoops.has(id),
    };
  });

  // 5. Diagnostics: distinguish contract drift on declared modules from undeclared baseline observations
  const declaredModulesList = sortedUnique(safeModules.filter((m) => m.reads !== undefined).map((m) => m.id));
  const undeclaredModulesList = sortedUnique(safeModules.filter((m) => m.reads === undefined).map((m) => m.id));
  const declaredModuleSet = new Set(declaredModulesList);

  const timingMismatches = [];
  const undeclaredObservedReads = [];
  const declaredUnobservedReads = [];
  const undeclaredModuleObservedReads = [];
  const mismatchKeys = new Set();

  if (observedRounds > 0) {
    const byModuleTargetField = new Map();
    for (const edge of readsEdges) {
      if (!declaredModuleSet.has(edge.fromPart)) continue;
      const key = `${edge.fromPart}\0${edge.toPart}\0${edge.toField}`;
      let rec = byModuleTargetField.get(key);
      if (!rec) {
        rec = {
          partId: edge.fromPart,
          toPart: edge.toPart,
          toField: edge.toField,
          declaredTimings: new Set(),
          observedTimings: new Set(),
        };
        byModuleTargetField.set(key, rec);
      }
      if (edge.source === 'declared' || edge.source === 'both') rec.declaredTimings.add(edge.timing);
      if (edge.source === 'observed' || edge.source === 'both') rec.observedTimings.add(edge.timing);
    }
    for (const [mtfKey, rec] of byModuleTargetField) {
      for (const decT of rec.declaredTimings) {
        for (const obsT of rec.observedTimings) {
          if (decT !== obsT && !rec.declaredTimings.has(obsT) && !rec.observedTimings.has(decT)) {
            mismatchKeys.add(mtfKey);
            timingMismatches.push({
              partId: rec.partId,
              toPart: rec.toPart,
              toField: rec.toField,
              declaredTiming: decT,
              observedTiming: obsT,
            });
          }
        }
      }
    }
  }

  for (const edge of readsEdges) {
    if (!declaredModuleSet.has(edge.fromPart)) {
      if (edge.source === 'observed') {
        undeclaredModuleObservedReads.push({
          partId: edge.fromPart,
          toPart: edge.toPart,
          toField: edge.toField,
          timing: edge.timing,
        });
      }
      continue;
    }
    if (observedRounds === 0) continue;
    const mtfKey = `${edge.fromPart}\0${edge.toPart}\0${edge.toField}`;
    if (mismatchKeys.has(mtfKey)) continue;
    if (edge.source === 'observed') {
      undeclaredObservedReads.push({
        partId: edge.fromPart,
        toPart: edge.toPart,
        toField: edge.toField,
        timing: edge.timing,
      });
    } else if (edge.source === 'declared') {
      declaredUnobservedReads.push({
        partId: edge.fromPart,
        toPart: edge.toPart,
        toField: edge.toField,
        timing: edge.timing,
        required: edge.required,
        targetMounted: edge.targetMounted,
      });
    }
  }

  const undeclaredScans = [];
  const declaredUnobservedScans = [];
  const undeclaredFunctions = [];
  const declaredUnobservedFunctions = [];

  if (observedRounds > 0) {
    for (const partId of declaredModulesList) {
      const decScan = declaredScanSet.has(partId);
      const obsScan = observedScanSet.has(partId);
      if (!decScan && obsScan) undeclaredScans.push(partId);
      else if (decScan && !obsScan) declaredUnobservedScans.push(partId);

      const decFns = new Set(declaredFuncByModule.get(partId) ?? []);
      const obsFns = new Set(observedFuncByModule.get(partId) ?? []);
      const modObs = isRecord(observedModules[partId]) ? observedModules[partId] : null;
      const didRead = Boolean(
        modObs
        && ((modObs.fields?.length ?? 0) > 0 || (modObs.probes?.length ?? 0) > 0 || modObs.scan === true),
      );
      const didReadPub = Boolean(modObs && (modObs.published?.length ?? 0) > 0);
      for (const fn of obsFns) {
        if (!decFns.has(fn)) undeclaredFunctions.push({ partId, name: fn });
      }
      for (const fn of decFns) {
        const coveredByBuiltinRead = (fn === 'read' && didRead) || (fn === 'readPublished' && didReadPub);
        if (!obsFns.has(fn) && !coveredByBuiltinRead) {
          declaredUnobservedFunctions.push({ partId, name: fn });
        }
      }
    }
  }

  const partProbes = probeEdges.map((edge) => ({
    partId: edge.fromPart,
    toPart: edge.toPart,
    targetMounted: edge.targetMounted,
  }));

  const projection = projectReads(safeModules);

  return {
    schemaVersion: 1,
    bodyId,
    active: Boolean(active),
    loaded: Boolean(loaded),
    readonly: true,
    generatedFrom: {
      moduleCount: safeModules.length,
      observedRounds,
      lastObservedSimulatedSeconds,
    },
    summary: {
      nodeCount: nodes.length,
      mountedNodeCount: safeModules.length,
      externalNodeCount: externalNodeIds.size,
      declaredReadsModuleCount: declaredModulesList.length,
      undeclaredReadsModuleCount: undeclaredModulesList.length,
      readEdgeCount: readsEdges.length,
      transferEdgeCount: transferEdges.length,
      additiveEdgeCount: additiveEdges.length,
      callEdgeCount: callEdges.length,
      probeEdgeCount: probeEdges.length,
      declaredCycleCount: declaredSccs.length,
      combinedCycleCount: combinedSccs.length,
    },
    nodes,
    edges: {
      reads: readsEdges,
      transfers: transferEdges,
      additive: additiveEdges,
      calls: callEdges,
      probes: probeEdges,
    },
    cycles: {
      declared: declaredSccs,
      combined: combinedSccs,
    },
    diagnostics: {
      declaredCoverage: {
        declaredCount: declaredModulesList.length,
        undeclaredCount: undeclaredModulesList.length,
        totalMounted: safeModules.length,
        undeclaredModules: undeclaredModulesList,
      },
      observedDiff: {
        available: observedRounds > 0,
        observedRounds,
        timingMismatches,
        undeclaredObservedReads,
        declaredUnobservedReads,
        undeclaredScans,
        declaredUnobservedScans,
        undeclaredFunctions,
        declaredUnobservedFunctions,
        partProbes,
        undeclaredModuleObservedReads,
      },
      fieldsWithoutDeclaredConsumer: projection.fieldsWithoutDeclaredConsumer,
    },
  };
}

/**
 * Fallback static graph reconstruction from a public `GET /schema` payload
 * (used when talking to older remote Gateways that predate `GET /graph`).
 */
export function buildStaticGraphFromSchema(schema) {
  if (!isRecord(schema)) {
    return buildDependencyGraph();
  }
  const declaredModules = new Set(schema.reads?.coverage?.declaredModules ?? []);
  const readsByConsumer = new Map();
  const ensureReads = (id) => {
    let rec = readsByConsumer.get(id);
    if (!rec) {
      rec = { fields: [], published: [], config: [], functions: [], scan: false };
      readsByConsumer.set(id, rec);
    }
    return rec;
  };
  for (const id of declaredModules) ensureReads(id);
  for (const item of schema.reads?.declared ?? []) {
    if (!isRecord(item) || typeof item.consumer !== 'string') continue;
    const rec = ensureReads(item.consumer);
    const entry = {
      source: item.source,
      unit: item.unit,
      optionalPart: Boolean(item.optionalPart),
      optionalField: Boolean(item.optionalField),
      ...(Object.hasOwn(item, 'fallback') ? { fallback: item.fallback } : {}),
    };
    if (item.timing === 'last-published') rec.published.push(entry);
    else rec.fields.push(entry);
  }
  for (const item of schema.reads?.config ?? []) {
    if (isRecord(item) && typeof item.consumer === 'string' && typeof item.name === 'string') {
      ensureReads(item.consumer).config.push(item.name);
    }
  }
  for (const item of schema.reads?.functions ?? []) {
    if (isRecord(item) && typeof item.consumer === 'string' && typeof item.name === 'string') {
      ensureReads(item.consumer).functions.push(item.name);
    }
  }
  for (const item of schema.reads?.scans ?? []) {
    if (isRecord(item) && typeof item.consumer === 'string') {
      ensureReads(item.consumer).scan = true;
    }
  }

  const modules = (schema.modules ?? [])
    .filter((m) => isRecord(m) && typeof m.id === 'string' && m.id)
    .map((m) => {
      const fields = isRecord(m.fields) ? structuredClone(m.fields) : {};
      return {
        id: m.id,
        origin: m.origin ?? null,
        fields,
        reads: readsByConsumer.has(m.id) ? readsByConsumer.get(m.id) : undefined,
        inject: [],
      };
    });

  // Backfill transferOut if a minimal mock schema supplied `schema.transfers` without field declarations.
  const moduleMap = new Map(modules.map((m) => [m.id, m]));
  for (const t of schema.transfers ?? []) {
    if (!isRecord(t) || typeof t.fromPart !== 'string' || typeof t.fromField !== 'string') continue;
    const mod = moduleMap.get(t.fromPart);
    if (!mod) continue;
    mod.fields[t.fromField] ??= {
      unit: typeof t.unit === 'string' ? t.unit : '1',
      mode: 'absolute',
      transferOut: [],
      transferIn: [],
    };
    mod.fields[t.fromField].transferOut ??= [];
    const targetRef = `${t.toPart}.${t.toField}`;
    if (!mod.fields[t.fromField].transferOut.includes(targetRef)) {
      mod.fields[t.fromField].transferOut.push(targetRef);
    }
  }

  return buildDependencyGraph({
    bodyId: schema.bodyId ?? null,
    active: Boolean(schema.active),
    loaded: Boolean(schema.loaded),
    modules,
    observed: null,
  });
}
