#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { stageBundle } from '../src/staging.js';

function usage() {
  return [
    'Usage: stage-bundle.mjs --source <dir> --dsh-home <dir> --bundle-id <id> [--git-commit <sha>] [--package-version <ver>] [--updater-home <dir>] [--json]',
    '',
    'Stage a versioned dsh-body candidate into <dshHome>/dsh-body-updater/staging/<bundleId>/',
    '(or <updaterHome>/staging/<bundleId>/ when --updater-home is given).',
  ].join('\n');
}

function parseArgs(argv) {
  const options = { json: false };
  const valueOptions = new Set([
    '--source',
    '--dsh-home',
    '--bundle-id',
    '--git-commit',
    '--package-version',
    '--updater-home',
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    let name = arg;
    let value;
    const eq = arg.indexOf('=');
    if (eq > 0 && arg.startsWith('--')) {
      name = arg.slice(0, eq);
      value = arg.slice(eq + 1);
    }
    if (!valueOptions.has(name)) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (value === undefined) {
      index += 1;
      value = argv[index];
      if (value === undefined) throw new Error(`Missing value for ${name}`);
    }
    options[name.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = value;
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const sourceDir = options.source;
  const bundleId = options.bundleId;
  if (!sourceDir || !bundleId) {
    process.stderr.write(`--source and --bundle-id are required\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }
  let updaterHome = options.updaterHome;
  if (!updaterHome) {
    const dshHome = options.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh');
    updaterHome = join(resolve(dshHome), 'dsh-body-updater');
  }
  try {
    const result = stageBundle({
      sourceDir: resolve(sourceDir),
      updaterHome: resolve(updaterHome),
      bundleId,
      gitCommit: options.gitCommit,
      packageVersion: options.packageVersion,
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      process.stdout.write([
        `staged ${result.bundleId}`,
        `  package: ${result.packageName}@${result.packageVersion}`,
        `  commit: ${result.gitCommit ?? '(unknown)'}`,
        `  files: ${result.fileCount}`,
        `  bundle: ${result.bundleDir}`,
        `  manifest: ${result.manifestPath}`,
      ].join('\n') + '\n');
    }
  } catch (error) {
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`);
    } else {
      process.stderr.write(`stage-bundle failed: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    process.exitCode = 1;
  }
}

main();
