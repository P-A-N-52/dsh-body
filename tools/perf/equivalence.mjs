import { rmSync } from 'node:fs';
import { sha256Json } from '../model-validation/version.mjs';
import { createStepClock, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_RNG_SEED, DEFAULT_START_WALL_TIME_MS } from './clock-rng.mjs';
import {
  DEFAULT_REPO_ROOT,
  DEFAULT_TEMP_ROOT,
  openIsolatedGateway,
  prepareSeedArchive,
} from './harness.mjs';
import { buildWorkloadSchedule } from './workloads.mjs';

const MISSING = Symbol('missing');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeZero(value) {
  return Object.is(value, -0) ? 0 : value;
}

function validateRoundConservation(snapshotParts, artifacts) {
  const issues = [];
  const transfers = artifacts?.transfers ?? [];
  for (let i = 0; i < transfers.length; i++) {
    const tr = transfers[i];
    if (typeof tr.amount !== 'number' || !Number.isFinite(tr.amount) || tr.amount < 0) {
      issues.push({ kind: 'invalid-transfer-amount', index: i, transfer: tr });
      continue;
    }
    const fromVal = snapshotParts?.[tr.fromPart]?.[tr.fromField];
    const toVal = snapshotParts?.[tr.toPart]?.[tr.toField];
    if (typeof fromVal !== 'number' || !Number.isFinite(fromVal) || fromVal < 0) {
      issues.push({ kind: 'negative-or-nonfinite-source', index: i, transfer: tr, value: fromVal });
    }
    if (typeof toVal !== 'number' || !Number.isFinite(toVal) || toVal < 0) {
      issues.push({ kind: 'negative-or-nonfinite-target', index: i, transfer: tr, value: toVal });
    }
  }
  return {
    ok: issues.length === 0,
    transferCount: transfers.length,
    issues,
  };
}

/**
 * Records a full Gateway behavioral trajectory round-by-round (strictly separate from formal perf timing).
 */
export async function recordGatewayTrajectory({
  repoRoot = DEFAULT_REPO_ROOT,
  manifestPath = 'body-modules.json',
  checkpointMode = 'v3',
  workload = 'daily',
  rounds = 30,
  seed = DEFAULT_RNG_SEED,
  timezoneOffsetMin = 0,
  startWallTimeMs = DEFAULT_START_WALL_TIME_MS,
  boundSessionId = 'perf-eq-session',
  requireBinding = false,
  includeCatchUp = false,
  catchUpRounds = 5,
  exerciseNotifications = true,
  tempRoot = DEFAULT_TEMP_ROOT,
} = {}) {
  let ownedSeed = null;
  let handle = null;
  const artifactQueue = [];
  const settledQueue = [];
  const telemetry = {
    onRoundArtifacts(item) {
      artifactQueue.push(item);
    },
  };
  let messageSeq = 0;

  try {
    let clock;
    if (includeCatchUp) {
      ownedSeed = await prepareSeedArchive({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot,
        startWallTimeMs,
        timezoneOffsetMin,
        catchUpMinutes: catchUpRounds,
        boundSessionId,
      });
      clock = createStepClock({ startWallTimeMs: startWallTimeMs + catchUpRounds * DEFAULT_HEARTBEAT_INTERVAL_MS });
      handle = await openIsolatedGateway({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot,
        clock,
        timezoneOffsetMin,
        catchUpMinutes: catchUpRounds,
        requireBinding,
        boundSessionId,
        existingSeed: ownedSeed,
        telemetry,
      });
    } else {
      clock = createStepClock({ startWallTimeMs });
      handle = await openIsolatedGateway({
        repoRoot,
        manifestPath,
        checkpointMode,
        tempRoot,
        clock,
        timezoneOffsetMin,
        requireBinding,
        boundSessionId,
        telemetry,
      });
    }

    const { gateway } = handle;
    const unsubscribe = gateway.subscribe((event) => {
      if (event?.type === 'settled') settledQueue.push(structuredClone(event));
    });

    const recordedRounds = [];
    const conservationFailures = [];

    const captureRound = (roundIndex, phase, roundArtifacts, settledEvents) => {
      const snapshot = gateway.getSnapshot();
      const retiredParts = gateway.getRetiredParts();
      const actionsList = gateway.listActions({ limit: 5000 });
      const actionsQueue = gateway.getActions();
      const pendingNotifications = gateway.getNotifications();
      const graph = gateway.getGraph();
      const stateHistory = gateway.getStateHistory({ limit: 2000 });
      const notificationHistory = gateway.getNotificationHistory({ limit: 2000 });
      const conservation = validateRoundConservation(snapshot.parts, roundArtifacts);
      if (!conservation.ok) {
        conservationFailures.push({ round: roundIndex, phase, issues: conservation.issues });
      }
      recordedRounds.push({
        round: roundIndex,
        phase,
        snapshot: {
          simulatedSeconds: snapshot.simulatedSeconds,
          wallTimeMs: gateway.getHealth().wallTimeMs,
          parts: snapshot.parts,
        },
        retiredParts,
        actions: {
          list: actionsList,
          queue: actionsQueue,
        },
        artifacts: roundArtifacts ?? {
          mode: phase,
          batchId: null,
          targetSimulatedSeconds: snapshot.simulatedSeconds,
          targetWallTimeMs: gateway.getHealth().wallTimeMs,
          actionIds: [],
          adds: [],
          transfers: [],
          publishedParts: {},
          observedReads: null,
          notifications: [],
        },
        notifications: {
          pending: pendingNotifications,
          settled: settledEvents,
        },
        graph,
        stateHistory,
        notificationHistory,
        conservation,
      });
    };

    try {
      if (includeCatchUp) {
        const catchUpArtifacts = artifactQueue.splice(0, artifactQueue.length);
        const catchUpNotifications = catchUpArtifacts.reduce((s, a) => s + (a.notifications?.length ?? 0), 0);
        if (catchUpNotifications !== 0) {
          throw new Error(`Expected catch-up notifications to be suppressed, got ${catchUpNotifications}`);
        }
        captureRound(0, 'catch-up', catchUpArtifacts[catchUpArtifacts.length - 1] ?? null, settledQueue.splice(0, settledQueue.length));
      } else {
        artifactQueue.length = 0;
        settledQueue.length = 0;
      }

      const schedule = buildWorkloadSchedule({
        workload,
        totalRounds: rounds,
        seed,
        sessionId: boundSessionId,
      });

      for (let round = 1; round <= rounds; round++) {
        const roundActions = schedule.actionsByRound.get(round);
        if (roundActions) {
          for (const action of roundActions) {
            const receipt = gateway.submitAction(action);
            if (receipt.statusCode !== 202) {
              throw new Error(`Equivalence action enqueue failed at round ${round}: ${JSON.stringify(receipt)}`);
            }
          }
        }
        clock.advance(DEFAULT_HEARTBEAT_INTERVAL_MS);
        await gateway.tick();

        const roundArtifacts = artifactQueue.shift() ?? null;
        artifactQueue.length = 0;
        const settledEvents = settledQueue.splice(0, settledQueue.length);

        if (exerciseNotifications) {
          for (const notif of gateway.getNotifications()) {
            messageSeq += 1;
            const msgId = `perf-eq-msg-${seed >>> 0}-${messageSeq}`;
            gateway.ackNotification(notif.id, { messageId: msgId, insertedAtWallTimeMs: clock.current() });
            gateway.confirmNotificationInserted({
              messageId: msgId,
              notificationId: notif.id,
              insertedAtWallTimeMs: clock.current(),
            });
          }
        }

        captureRound(round, 'online', roundArtifacts, settledEvents);
      }
    } finally {
      unsubscribe();
    }

    const metadata = await handle.collectMetadata({ seed, startWallTimeMs });
    return {
      schemaVersion: 1,
      workload,
      seed: seed >>> 0,
      roundsRequested: rounds,
      includeCatchUp,
      catchUpRounds: includeCatchUp ? catchUpRounds : 0,
      conservationOk: conservationFailures.length === 0,
      conservationFailures,
      rounds: recordedRounds,
      metadata: {
        gitHead: metadata.git.head,
        partCount: metadata.assembly.partCount,
        checkpointMode: metadata.assembly.checkpointMode,
        parameterFilesDigest: metadata.parameters.parameterFilesDigest,
        timezone: metadata.timezone,
      },
    };
  } finally {
    if (handle) await handle.cleanup();
    if (ownedSeed) rmSync(ownedSeed.tempDir, { recursive: true, force: true });
  }
}

export function normalizeTrajectoryForComparison(trajectory) {
  const uuidMap = new Map();
  let uuidSeq = 0;

  const mapUuid = (value) => {
    if (typeof value !== 'string' || !UUID_RE.test(value)) return value;
    let mapped = uuidMap.get(value);
    if (!mapped) {
      uuidSeq += 1;
      mapped = `notif#${uuidSeq}`;
      uuidMap.set(value, mapped);
    }
    return mapped;
  };

  function normalizeValue(value, key = null) {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return normalizeZero(value);
    if (typeof value === 'string') {
      if (key === 'id' || key === 'notificationId') return mapUuid(value);
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => normalizeValue(item, null));
    }
    if (isPlainRecord(value)) {
      const out = {};
      for (const k of Object.keys(value).sort()) {
        if (k === 'buildInfo' || k === 'statePath' || k === 'port') continue;
        const v = value[k];
        if (v === undefined) continue;
        out[k] = normalizeValue(v, k);
      }
      return out;
    }
    return value;
  }

  return {
    rounds: trajectory.rounds.map((round) => ({
      round: round.round,
      phase: round.phase,
      snapshot: normalizeValue(round.snapshot),
      retiredParts: normalizeValue(round.retiredParts),
      actions: normalizeValue(round.actions),
      artifacts: normalizeValue(round.artifacts),
      notifications: normalizeValue(round.notifications),
      graph: normalizeValue(round.graph),
      stateHistory: normalizeValue(round.stateHistory),
      notificationHistory: normalizeValue(round.notificationHistory),
    })),
    uuidMappingCount: uuidMap.size,
  };
}

function stripRoundPrefix(fullPath) {
  return fullPath.replace(/^rounds\[\d+\]\./, '');
}

function diffValues(a, b, path, round, surface, ctx) {
  if (ctx.diffs.length >= ctx.maxDiffs) {
    ctx.totalDiffs += 1;
    return;
  }
  if (a === MISSING || b === MISSING) {
    ctx.totalDiffs += 1;
    ctx.diffs.push({
      round,
      surface,
      path,
      kind: a === MISSING ? 'missing-in-baseline' : 'missing-in-candidate',
      before: a === MISSING ? '<missing>' : a,
      after: b === MISSING ? '<missing>' : b,
    });
    return;
  }
  if (a === null || b === null) {
    if (a !== b) {
      ctx.totalDiffs += 1;
      ctx.diffs.push({
        round,
        surface,
        path,
        kind: a === null || b === null ? 'null-mismatch' : 'value-mismatch',
        before: a,
        after: b,
      });
    }
    return;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    const na = normalizeZero(a);
    const nb = normalizeZero(b);
    if (Number.isNaN(na) && Number.isNaN(nb)) return;
    if (na === nb) return;
    const stripped = stripRoundPrefix(path);
    if (Object.hasOwn(ctx.fieldTolerances, stripped)) {
      const tol = ctx.fieldTolerances[stripped];
      if (typeof tol === 'number' && Number.isFinite(tol) && tol >= 0 && Math.abs(na - nb) <= tol) {
        ctx.tolerancesUsed.add(stripped);
        return;
      }
    }
    ctx.totalDiffs += 1;
    ctx.diffs.push({
      round,
      surface,
      path,
      kind: 'number-mismatch',
      before: na,
      after: nb,
      delta: nb - na,
    });
    return;
  }
  if (typeof a !== typeof b) {
    ctx.totalDiffs += 1;
    ctx.diffs.push({ round, surface, path, kind: 'type-mismatch', before: a, after: b });
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      ctx.totalDiffs += 1;
      ctx.diffs.push({ round, surface, path, kind: 'type-mismatch', before: a, after: b });
      return;
    }
    const maxLen = Math.max(a.length, b.length);
    if (a.length !== b.length) {
      ctx.totalDiffs += 1;
      ctx.diffs.push({ round, surface, path: `${path}.length`, kind: 'array-length-mismatch', before: a.length, after: b.length });
    }
    for (let i = 0; i < maxLen; i++) {
      diffValues(
        i < a.length ? a[i] : MISSING,
        i < b.length ? b[i] : MISSING,
        `${path}[${i}]`,
        round,
        surface,
        ctx,
      );
    }
    return;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const key of keys) {
      const hasA = Object.hasOwn(a, key);
      const hasB = Object.hasOwn(b, key);
      diffValues(
        hasA ? a[key] : MISSING,
        hasB ? b[key] : MISSING,
        path ? `${path}.${key}` : key,
        round,
        surface,
        ctx,
      );
    }
    return;
  }
  if (a !== b) {
    ctx.totalDiffs += 1;
    ctx.diffs.push({ round, surface, path, kind: 'value-mismatch', before: a, after: b });
  }
}

export function compareTrajectories(baseline, candidate, { fieldTolerances = {}, maxDiffs = 50 } = {}) {
  const normA = normalizeTrajectoryForComparison(baseline);
  const normB = normalizeTrajectoryForComparison(candidate);
  const ctx = {
    fieldTolerances,
    maxDiffs,
    diffs: [],
    totalDiffs: 0,
    tolerancesUsed: new Set(),
  };

  if (normA.rounds.length !== normB.rounds.length) {
    ctx.totalDiffs += 1;
    ctx.diffs.push({
      round: null,
      surface: 'rounds',
      path: 'rounds.length',
      kind: 'round-count-mismatch',
      before: normA.rounds.length,
      after: normB.rounds.length,
    });
  }

  const surfaces = ['snapshot', 'retiredParts', 'actions', 'artifacts', 'notifications', 'graph', 'stateHistory', 'notificationHistory'];
  const minLen = Math.min(normA.rounds.length, normB.rounds.length);
  let roundFingerprintsMatch = normA.rounds.length === normB.rounds.length;
  for (let i = 0; i < minLen; i++) {
    const ra = normA.rounds[i];
    const rb = normB.rounds[i];
    const fpA = sha256Json(ra);
    const fpB = sha256Json(rb);
    if (fpA === fpB) continue;
    roundFingerprintsMatch = false;
    if (ra.phase !== rb.phase) {
      diffValues(ra.phase, rb.phase, `rounds[${i}].phase`, ra.round, 'phase', ctx);
    }
    for (const surface of surfaces) {
      diffValues(ra[surface], rb[surface], `rounds[${i}].${surface}`, ra.round, surface, ctx);
    }
  }

  return {
    equal: ctx.totalDiffs === 0,
    diffCount: ctx.totalDiffs,
    firstDiff: ctx.diffs[0] ?? null,
    diffs: ctx.diffs,
    roundFingerprintsMatch,
    baselineUuidCount: normA.uuidMappingCount,
    candidateUuidCount: normB.uuidMappingCount,
    conservationOk: Boolean(baseline.conservationOk && candidate.conservationOk),
    tolerancesUsed: [...ctx.tolerancesUsed].sort(),
  };
}

export function injectSyntheticDiff(trajectory, {
  round = 1,
  surface = 'snapshot',
  path = ['parts', 'climate', 'airTemperatureC'],
  kind = 'value',
  value = 999,
} = {}) {
  const copy = structuredClone(trajectory);
  const targetRound = copy.rounds.find((r) => r.round === round);
  if (!targetRound) throw new Error(`Round ${round} not found in trajectory`);
  let cursor = targetRound[surface];
  for (let i = 0; i < path.length - 1; i++) {
    cursor = cursor?.[path[i]];
    if (!cursor || typeof cursor !== 'object') {
      throw new Error(`Synthetic diff parent path missing: ${surface}.${path.slice(0, i + 1).join('.')}`);
    }
  }
  const leafKey = path[path.length - 1];
  if (kind === 'delete-key') delete cursor[leafKey];
  else if (kind === 'missing-to-null') cursor[leafKey] = null;
  else if (kind === 'null-to-zero') cursor[leafKey] = 0;
  else cursor[leafKey] = value;
  return copy;
}
