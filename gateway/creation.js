import { resolve } from 'node:path';
import { getBuildInfo } from './build-info.js';
import { createCheckpointStore, emptyCheckpoint, preparedCheckpointVersion } from './checkpoint.js';
import { readBodyCreation, saveBodyManifest } from './config.js';
import { buildPartVersions } from './migration.js';
import { createBodyRunner } from './runner.js';
import { applyStartupScripts, startupRecord } from './startup.js';

export async function createBody({ creationPath, statePath, now = Date.now } = {}) {
  if (typeof creationPath !== 'string' || !creationPath) throw new TypeError('creationPath is required');
  if (typeof statePath !== 'string' || !statePath) throw new TypeError('statePath is required');
  const destination = resolve(statePath);
  const { spec, manifest } = readBodyCreation(resolve(creationPath));
  const { profile, parameters, nsfw, nsfwSexual = nsfw ?? false, nsfwLactation = nsfw ?? false } = spec;
  if ([nsfw, nsfwSexual, nsfwLactation].some((value) => value !== undefined && typeof value !== 'boolean')) {
    throw new Error('Content flags in body creation JSON must be boolean');
  }
  const startedAtMs = now();
  const runner = createBodyRunner({ ...manifest, captureParameterFiles: true });
  try {
    const modules = await runner.describe({ profile, parameters, nsfw: nsfwSexual || nsfwLactation, nsfwSexual, nsfwLactation });
    const { parts, profile: effectiveProfile } = await runner.createInitialParts();
    const startup = startupRecord({ startedAtMs, saved: null, active: true });
    const snapshot = await applyStartupScripts(runner, manifest.initializers, { simulatedSeconds: 0, parts }, parts, modules, startup);
    const moduleIds = modules.map(({ id }) => id);
    const bodyDefinition = {
      ...saveBodyManifest(manifest),
      moduleIds,
      profile: effectiveProfile,
      ...(parameters === undefined ? {} : { parameters }),
      parameterFiles: await runner.captureParameters(),
    };
    const store = createCheckpointStore({ statePath: destination });
    store.create({
      ...emptyCheckpoint(startedAtMs),
      schemaVersion: preparedCheckpointVersion,
      bodyDefinition,
      partVersions: buildPartVersions({ mounted: modules }),
      buildInfo: getBuildInfo(),
      nsfwSexual,
      nsfwLactation,
      snapshot,
    });
    return { statePath: destination, moduleIds, missingScripts: manifest.missingScripts ?? [] };
  } finally {
    await runner.close();
  }
}
