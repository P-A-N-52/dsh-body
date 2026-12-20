import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const testFile = resolve(repoRoot, 'test/gateway.sqlite-lock-compat.test.mjs');

const usage = [
  '用法: node tools/verify-sqlite-lock-compat.mjs [选项]',
  '',
  '在指定 Node 可执行文件上运行 SQLite 存档锁兼容测试 (test/gateway.sqlite-lock-compat.test.mjs)，',
  '覆盖并发首启竞争（首次创建/已有空文件/已初始化 sidecar）、已持锁等待延迟与占用报告、',
  '释放后接管及非 BUSY 错误原样传播。',
  '默认仅运行当前 Node，不联网。',
  '',
  '选项:',
  '  --node <路径>          使用指定 Node 可执行文件（可重复）',
  '  --versions 22,24,26    通过 npx --yes node@<版本> 解析并运行指定 Node 版本',
  '                         （首次需要 npm registry 或本地 npm 缓存）',
  '  -h, --help             显示本说明',
].join('\n');

function parseArgs(argv) {
  const targets = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--node') {
      const value = argv[++index];
      if (!value) throw new Error('--node requires a path');
      targets.push({ kind: 'path', value: resolve(value) });
    } else if (arg === '--versions' || arg === '--version') {
      const value = argv[++index];
      if (!value) throw new Error(`${arg} requires a comma-separated version list`);
      for (const version of value.split(',').map((part) => part.trim()).filter(Boolean)) {
        if (!/^\d+(?:\.\d+){0,2}$/.test(version)) {
          throw new Error(`Invalid Node version "${version}"`);
        }
        targets.push({ kind: 'version', value: version });
      }
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(`${usage}\n`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument "${arg}"\n${usage}`);
    }
  }
  if (targets.length === 0) targets.push({ kind: 'current', value: process.execPath });
  return targets;
}

function resolveTarget(target) {
  if (target.kind !== 'version') return target.value;
  const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const resolved = spawnSync(command, ['--yes', `node@${target.value}`, '-p', 'process.execPath'], {
    encoding: 'utf8',
  });
  if (resolved.error) throw resolved.error;
  if (resolved.status !== 0) {
    throw new Error(
      `Could not resolve node@${target.value} via npx (exit ${resolved.status}): ${resolved.stderr.trim()}`,
    );
  }
  const executable = resolved.stdout.trim().split(/\r?\n/).at(-1)?.trim();
  if (!executable) {
    throw new Error(`npx node@${target.value} returned no executable path`);
  }
  return executable;
}

function describeExecutable(executable) {
  const result = spawnSync(
    executable,
    ['-p', 'JSON.stringify({ node: process.version, sqlite: process.versions.sqlite })'],
    { encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not run ${executable} (exit ${result.status}): ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
}

const targets = parseArgs(process.argv.slice(2));
const results = [];
for (const target of targets) {
  const executable = resolveTarget(target);
  const runtime = describeExecutable(executable);
  const label = target.kind === 'version'
    ? `node@${target.value} (${executable})`
    : target.kind === 'current'
      ? `current (${executable})`
      : executable;
  process.stdout.write(`\n=== ${label}: Node ${runtime.node}, SQLite ${runtime.sqlite} ===\n`);
  const run = spawnSync(executable, ['--test', '--test-reporter=spec', testFile], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  if (run.error) throw run.error;
  results.push({ label, ...runtime, passed: run.status === 0 });
}

process.stdout.write('\nSQLite state-owner lock compatibility summary:\n');
for (const result of results) {
  process.stdout.write(
    `  ${result.passed ? 'PASS' : 'FAIL'} Node ${result.node} (SQLite ${result.sqlite}) — ${result.label}\n`,
  );
}
if (results.some((result) => !result.passed)) process.exitCode = 1;
