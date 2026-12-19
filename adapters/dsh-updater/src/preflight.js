import { spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  copyDirectoryDereference,
  formatError,
  isDirectory,
  isPlainObject,
  lstatIfExists,
  removePath,
  statIfExists,
} from './util.js';
import {
  readPackageBuildInfo,
  verifyStagedBundle,
} from './staging.js';

const PREFLIGHT_CHILD_PATH = fileURLToPath(new URL('./preflight-child.mjs', import.meta.url));
const DEFAULT_TIMEOUT_MS = 120_000;

function makeEmptyReport(candidateBuildInfo = null, blockers = [], warnings = []) {
  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    candidateBuildInfo,
    bodies: [],
  };
}

function checkSupportLink(dlcDir, name, expectedTarget, blockers) {
  const linkPath = join(dlcDir, name);
  const st = lstatIfExists(linkPath);
  if (!st) return;
  if (!st.isSymbolicLink()) {
    blockers.push({
      code: 'dlc-link-broken',
      message: `DLC shared link ${linkPath} is not a symbolic link (expected -> ${expectedTarget})`,
      path: linkPath,
      expected: expectedTarget,
    });
    return;
  }
  let actual = null;
  try {
    actual = readlinkSync(linkPath);
  } catch (error) {
    blockers.push({
      code: 'dlc-link-broken',
      message: `Cannot read DLC shared link ${linkPath}: ${formatError(error)}`,
      path: linkPath,
    });
    return;
  }
  const normalized = actual.replace(/\/+$/, '');
  if (normalized !== expectedTarget) {
    blockers.push({
      code: 'dlc-link-broken',
      message: `DLC shared link ${linkPath} points to ${actual}, expected ${expectedTarget}`,
      path: linkPath,
      actual,
      expected: expectedTarget,
    });
  }
}

function inspectDlc(pluginsDir) {
  const dlcDir = join(pluginsDir, 'dsh-body-nsfw');
  const pluginDir = join(pluginsDir, 'dsh-body');
  const oldManifest = lstatIfExists(join(pluginDir, 'body-modules-nsfw.json')) !== null;
  const oldSexual = lstatIfExists(join(pluginDir, 'organs', 'human-organs', 'sexual-response')) !== null;
  const dlcExists = isDirectory(dlcDir);
  const blockers = [];
  if (dlcExists) {
    if (!statIfExists(join(dlcDir, 'body-modules-nsfw.json'))?.isFile()) {
      blockers.push({
        code: 'dlc-link-broken',
        message: `DLC manifest missing or invalid at ${join(dlcDir, 'body-modules-nsfw.json')}`,
      });
    }
    if (!isDirectory(join(dlcDir, 'organs', 'human-organs', 'sexual-response'))) {
      blockers.push({
        code: 'dlc-link-broken',
        message: `DLC sexual-response directory missing at ${join(dlcDir, 'organs', 'human-organs', 'sexual-response')}`,
      });
    }
    checkSupportLink(dlcDir, 'lib', '../dsh-body/lib', blockers);
    checkSupportLink(dlcDir, 'json-safe.js', '../dsh-body/json-safe.js', blockers);
  } else if (oldManifest || oldSexual) {
    blockers.push({
      code: 'dlc-link-broken',
      message: `Installed plugin references the NSFW DLC, but ${dlcDir} is missing`,
      path: dlcDir,
    });
  }
  return {
    dir: dlcDir,
    exists: dlcExists,
    oldManifest,
    oldSexual,
    needed: dlcExists || oldManifest || oldSexual,
    blockers,
  };
}

function ensureSymlink(linkPath, target) {
  mkdirSync(dirname(linkPath), { recursive: true });
  const st = lstatIfExists(linkPath);
  if (st) {
    if (st.isSymbolicLink()) {
      try {
        if (readlinkSync(linkPath) === target) return;
      } catch { /* recreate */ }
    }
    removePath(linkPath);
  }
  symlinkSync(target, linkPath);
}

function prepareScratchLayout({ candidateDir, pluginsDir, dlc, scratchDir, errors }) {
  const scratchPlugins = join(scratchDir, 'plugins');
  const scratchCandidate = join(scratchPlugins, 'dsh-body');
  mkdirSync(scratchPlugins, { recursive: true });
  try {
    copyDirectoryDereference(candidateDir, scratchCandidate, {
      filter: (rel) => {
        if (rel === 'body-modules-nsfw.json') return false;
        if (rel === 'organs/human-organs/sexual-response' || rel.startsWith('organs/human-organs/sexual-response/')) {
          return false;
        }
        return true;
      },
    });
  } catch (error) {
    errors.push({
      code: 'candidate-copy-failed',
      message: `Cannot copy candidate bundle into isolated preflight directory: ${formatError(error)}`,
    });
    return { scratchPlugins, scratchCandidate };
  }

  if (!dlc.needed) return { scratchPlugins, scratchCandidate };
  if (!dlc.exists) return { scratchPlugins, scratchCandidate };

  const scratchDlc = join(scratchPlugins, 'dsh-body-nsfw');
  mkdirSync(scratchDlc, { recursive: true });
  const sourceManifest = join(dlc.dir, 'body-modules-nsfw.json');
  const hasManifest = statIfExists(sourceManifest)?.isFile() === true;
  if (hasManifest) {
    try {
      writeFileSync(join(scratchDlc, 'body-modules-nsfw.json'), readFileSync(sourceManifest));
    } catch (error) {
      errors.push({ code: 'dlc-link-broken', message: `Cannot copy DLC manifest: ${formatError(error)}` });
    }
  }
  const sourceOrgans = join(dlc.dir, 'organs');
  if (isDirectory(sourceOrgans)) {
    try {
      copyDirectoryDereference(sourceOrgans, join(scratchDlc, 'organs'));
    } catch (error) {
      errors.push({ code: 'dlc-link-broken', message: `Cannot copy DLC organs: ${formatError(error)}` });
    }
  } else {
    errors.push({
      code: 'dlc-link-broken',
      message: `DLC organs directory missing at ${sourceOrgans}`,
    });
  }
  const hasSexual = isDirectory(join(scratchDlc, 'organs', 'human-organs', 'sexual-response'));
  try {
    ensureSymlink(join(scratchDlc, 'lib'), '../dsh-body/lib');
    ensureSymlink(join(scratchDlc, 'json-safe.js'), '../dsh-body/json-safe.js');
  } catch (error) {
    errors.push({ code: 'dlc-link-broken', message: `Cannot create DLC shared links: ${formatError(error)}` });
  }
  if (hasManifest && hasSexual) {
    try {
      ensureSymlink(
        join(scratchCandidate, 'body-modules-nsfw.json'),
        '../dsh-body-nsfw/body-modules-nsfw.json',
      );
      ensureSymlink(
        join(scratchCandidate, 'organs', 'human-organs', 'sexual-response'),
        '../../../dsh-body-nsfw/organs/human-organs/sexual-response',
      );
    } catch (error) {
      errors.push({ code: 'dlc-link-broken', message: `Cannot create scratch DLC links: ${formatError(error)}` });
    }
  }
  return { scratchPlugins, scratchCandidate };
}

function mergeReport(report, parentBlockers, parentWarnings, candidateBuildInfo) {
  const blockers = [];
  const seen = new Set();
  function addBlocker(entry) {
    if (!isPlainObject(entry) || typeof entry.code !== 'string') return;
    const key = [entry.code, entry.bodyId ?? '', entry.reference ?? entry.fileRef ?? '', entry.actionId ?? '', entry.message ?? ''].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    blockers.push(entry);
  }
  for (const blocker of Array.isArray(report?.blockers) ? report.blockers : []) addBlocker(blocker);
  for (const blocker of parentBlockers) addBlocker(blocker);
  const warnings = [];
  const warnSeen = new Set();
  for (const warning of [
    ...(Array.isArray(report?.warnings) ? report.warnings : []),
    ...parentWarnings,
  ]) {
    if (!isPlainObject(warning)) continue;
    const key = [warning.code ?? '', warning.bodyId ?? '', warning.message ?? ''].join('|');
    if (warnSeen.has(key)) continue;
    warnSeen.add(key);
    warnings.push(warning);
  }
  const bodies = Array.isArray(report?.bodies) ? report.bodies : [];
  const declaredOk = report?.ok !== false;
  const merged = {
    ...(isPlainObject(report) ? report : {}),
    ok: parentBlockers.length === 0 && declaredOk && bodies.every((body) => body?.ok !== false),
    blockers,
    warnings,
    candidateBuildInfo: report?.candidateBuildInfo ?? candidateBuildInfo ?? null,
    bodies,
  };
  return merged;
}

/**
 * Run an offline, isolated candidate preflight in a child process. The current
 * instance is never touched: body states are copied into a scratch directory,
 * and candidate modules are imported only inside the child process.
 */
export async function runPreflight({
  updaterHome,
  dshHome = null,
  pluginsDir = null,
  rootStatePath = null,
  bundleId = null,
  candidateDir = null,
  candidateBuildInfo = null,
  allowBackfill = false,
  hostCwd = process.cwd(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
} = {}) {
  let resolvedUpdaterHome = updaterHome;
  if (!resolvedUpdaterHome && dshHome) {
    resolvedUpdaterHome = join(resolve(dshHome), 'dsh-body-updater');
  }
  let allowedCandidateDir = candidateDir ? resolve(candidateDir) : null;
  let expectedBuildInfo = candidateBuildInfo ?? null;
  const earlyBlockers = [];
  if (bundleId && !allowedCandidateDir) {
    if (!resolvedUpdaterHome) {
      return makeEmptyReport(expectedBuildInfo, [{
        code: 'invalid-preflight-request',
        message: 'updaterHome or candidateDir is required',
      }]);
    }
    const verified = verifyStagedBundle(resolvedUpdaterHome, bundleId);
    if (!verified.ok) {
      return makeEmptyReport(expectedBuildInfo, [{
        code: 'invalid-staged-bundle',
        message: verified.error ?? 'Staged bundle verification failed',
      }]);
    }
    allowedCandidateDir = verified.bundleDir;
    expectedBuildInfo ??= {
      packageName: verified.manifest.packageName,
      packageVersion: verified.manifest.packageVersion,
      ...(verified.manifest.gitCommit ? { gitCommit: verified.manifest.gitCommit } : {}),
    };
  }
  if (!allowedCandidateDir) {
    return makeEmptyReport(expectedBuildInfo, [{
      code: 'invalid-preflight-request',
      message: 'bundleId or candidateDir is required',
    }]);
  }
  if (!statIfExists(allowedCandidateDir)?.isDirectory()) {
    return makeEmptyReport(expectedBuildInfo, [{
      code: 'invalid-preflight-request',
      message: `Candidate directory does not exist: ${allowedCandidateDir}`,
    }]);
  }
  const resolvedPluginsDir = pluginsDir
    ? resolve(pluginsDir)
    : dshHome
      ? join(resolve(dshHome), 'plugins')
      : null;
  const resolvedRootStatePath = rootStatePath
    ? resolve(rootStatePath)
    : dshHome
      ? join(resolve(dshHome), 'dsh-body', 'body-state.json')
      : null;
  if (!resolvedPluginsDir || !resolvedRootStatePath) {
    return makeEmptyReport(expectedBuildInfo, [{
      code: 'invalid-preflight-request',
      message: 'pluginsDir/dshHome and rootStatePath are required',
    }]);
  }
  try {
    expectedBuildInfo ??= readPackageBuildInfo(allowedCandidateDir);
  } catch (error) {
    earlyBlockers.push({
      code: 'invalid-candidate-package',
      message: `Cannot read candidate package metadata: ${formatError(error)}`,
    });
  }

  const scratchDir = mkdtempSync(join(tmpdir(), 'dsh-body-preflight-'));
  let child = null;
  let timedOut = false;
  try {
    const dlc = inspectDlc(resolvedPluginsDir);
    for (const blocker of dlc.blockers ?? []) earlyBlockers.push(blocker);
    const layout = prepareScratchLayout({
      candidateDir: allowedCandidateDir,
      pluginsDir: resolvedPluginsDir,
      dlc,
      scratchDir,
      errors: earlyBlockers,
    });
    const request = {
      scratchDir,
      candidateDir: layout.scratchCandidate,
      originalPluginsDir: resolvedPluginsDir,
      rootStatePath: resolvedRootStatePath,
      hostCwd: resolve(hostCwd),
      allowBackfill: Boolean(allowBackfill),
      candidateBuildInfo: expectedBuildInfo,
      responsePath: join(scratchDir, 'response.json'),
    };
    const requestPath = join(scratchDir, 'request.json');
    writeFileSync(requestPath, JSON.stringify(request));

    const childResult = await new Promise((resolvePromise) => {
      const stdoutChunks = [];
      const stderrChunks = [];
      let settled = false;
      let spawnError = null;
      let timer = null;
      function settle(value) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolvePromise(value);
      }
      try {
        child = spawn(process.execPath, [PREFLIGHT_CHILD_PATH, requestPath], {
          cwd: request.hostCwd,
          env: env ?? process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        settle({ error });
        return;
      }
      child.stdout.on('data', (chunk) => {
        if (stdoutChunks.reduce((sum, item) => sum + item.length, 0) < 16 * 1024 * 1024) stdoutChunks.push(chunk);
      });
      child.stderr.on('data', (chunk) => {
        if (stderrChunks.reduce((sum, item) => sum + item.length, 0) < 1024 * 1024) stderrChunks.push(chunk);
      });
      child.on('error', (error) => {
        spawnError = error;
        settle({ error });
      });
      child.on('close', (code, signal) => {
        settle({
          code,
          signal,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          spawnError,
        });
      });
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
      timer = setTimeout(() => {
        timedOut = true;
        try { child?.kill('SIGKILL'); } catch { /* ignore */ }
        settle({ timeout: true, stdout: '', stderr: '' });
      }, limit);
      timer.unref?.();
    });

    if (childResult.timeout) {
      return makeEmptyReport(expectedBuildInfo, [
        ...earlyBlockers,
        { code: 'preflight-timeout', message: `Preflight child timed out after ${timeoutMs} ms` },
      ]);
    }
    if (childResult.error) {
      return makeEmptyReport(expectedBuildInfo, [
        ...earlyBlockers,
        { code: 'preflight-child-failed', message: `Cannot start preflight child: ${formatError(childResult.error)}` },
      ]);
    }
    let report = null;
    const responsePath = join(scratchDir, 'response.json');
    if (existsSync(responsePath)) {
      try {
        report = JSON.parse(readFileSync(responsePath, 'utf8'));
      } catch {
        report = null;
      }
    }
    if (!report && typeof childResult.stdout === 'string' && childResult.stdout.trim()) {
      try {
        report = JSON.parse(childResult.stdout.trim());
      } catch {
        report = null;
      }
    }
    if (!isPlainObject(report)) {
      const detail = String(childResult.stderr ?? '').trim().slice(0, 1000);
      return makeEmptyReport(expectedBuildInfo, [
        ...earlyBlockers,
        {
          code: 'preflight-child-failed',
          message: `Preflight child exited without a valid report (code ${String(childResult.code)}, signal ${String(childResult.signal)}${detail ? `): ${detail}` : ')'}`,
        },
      ]);
    }
    return mergeReport(report, earlyBlockers, [], expectedBuildInfo);
  } catch (error) {
    return makeEmptyReport(expectedBuildInfo, [
      ...earlyBlockers,
      { code: 'preflight-failed', message: formatError(error) },
    ]);
  } finally {
    if (child && child.exitCode === null && !timedOut) {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    try {
      rmSync(scratchDir, { recursive: true, force: true });
    } catch {
      // Scratch cleanup is best effort; never mask the report.
    }
  }
}

export { PREFLIGHT_CHILD_PATH };
