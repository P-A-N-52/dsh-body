export function startupRecord({ startedAtMs, saved, active, resumedFromPause = false, caughtUpSeconds = 0, catchUpError = null }) {
  const previousStartedAtMs = Number.isSafeInteger(saved?.startup?.startedAtMs) ? saved.startup.startedAtMs : null;
  return {
    startedAtMs,
    previousStartedAtMs,
    sincePreviousStartMs: previousStartedAtMs === null ? null : Math.max(0, startedAtMs - previousStartedAtMs),
    hasSavedState: saved !== null,
    sinceCheckpointMs: resumedFromPause ? 0 : saved ? Math.max(0, startedAtMs - saved.wallTimeMs) : null,
    caughtUpSeconds,
    catchUpError,
    active,
    resumedFromPause,
  };
}

export async function applyStartupScripts(runner, initializers, snapshot, initialParts, modules, startup) {
  const context = {
    ...startup,
    initialParts,
    resetOnStart: Object.fromEntries(modules.map(({ id, resetOnStart }) => [id, resetOnStart])),
  };
  for (const url of initializers) {
    const patches = await runner.initialize(url, snapshot, context);
    const updates = Object.fromEntries(Object.entries(patches).map(([id, part]) => [id, { ...snapshot.parts[id], ...part }]));
    snapshot = { ...snapshot, parts: { ...snapshot.parts, ...updates } };
  }
  return snapshot;
}
