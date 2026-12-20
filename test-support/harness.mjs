import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { createBodyTools } from '../tools.js';

/**
 * NSFW 包（body-modules 清单同目录的 DLC 清单 + sexual-response 器官）当前是否在场。
 * M55 起主仓裸树不带包；测试用它在裸仓口径与拉包口径之间分支或显式跳过依赖包的用例。
 */
export function nsfwPackPresent(root = join(dirname(fileURLToPath(import.meta.url)), '..')) {
  return existsSync(join(root, 'body-modules-nsfw.json'));
}

export function nsfwPackPartIds(root = join(dirname(fileURLToPath(import.meta.url)), '..')) {
  const manifestPath = join(root, 'body-modules-nsfw.json');
  if (!existsSync(manifestPath)) return [];
  const scripts = JSON.parse(readFileSync(manifestPath, 'utf8')).scripts ?? [];
  const ids = [];
  if (scripts.some((script) => String(script).endsWith('/response.ts'))) ids.push('sexualResponse');
  if (scripts.some((script) => String(script).endsWith('/desire.ts'))) ids.push('sexualDesire');
  return ids.sort();
}

/**
 * 把 sourceManifestPath 指向的清单复制到 targetDir（脚本等路径改写为相对 targetDir），
 * 并把源清单同目录存在的 body-modules-nsfw.json 一并改写复制，使 copy-manifest 对照
 * 两侧的 DLC 装载保持对称（裸仓没有 DLC 清单时只复制主清单）。filterScripts 只过滤
 * 主清单脚本，DLC 清单原样保留。
 */
export function copyManifest(targetDir, sourceManifestPath, { filterScripts = null } = {}) {
  const sourceDir = dirname(sourceManifestPath);
  const toTargetPath = (entry) => relative(targetDir, resolve(sourceDir, entry));
  const rewriteEntry = (entry) => (
    typeof entry === 'string' ? toTargetPath(entry) : { ...entry, path: toTargetPath(entry.path) }
  );
  function copy(sourcePath, targetPath, filter = null) {
    const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
    const scripts = (source.scripts ?? [])
      .filter((entry) => !filter || filter(typeof entry === 'string' ? entry : entry.path))
      .map(rewriteEntry);
    writeFileSync(targetPath, JSON.stringify({
      ...source,
      ...(Array.isArray(source.startupScripts) ? { startupScripts: source.startupScripts.map(rewriteEntry) } : {}),
      ...(Array.isArray(source.optionalScripts) ? { optionalScripts: source.optionalScripts.map(toTargetPath) } : {}),
      scripts,
    }, null, 2));
  }
  const manifestPath = join(targetDir, 'body-modules.json');
  copy(sourceManifestPath, manifestPath, filterScripts);
  const nsfwPath = join(sourceDir, 'body-modules-nsfw.json');
  if (existsSync(nsfwPath)) copy(nsfwPath, join(targetDir, 'body-modules-nsfw.json'));
  return manifestPath;
}

export function checkpoint({
  wallTimeMs = Date.now(),
  simulatedSeconds = 0,
  parts = {},
  pendingActionIds = [],
  actions = {},
  activeBatch = null,
  lastEffectiveAt = 0,
  notifications = [],
  profile,
} = {}) {
  return {
    schemaVersion: 2,
    wallTimeMs,
    snapshot: { simulatedSeconds, parts },
    pendingActionIds,
    actions,
    activeBatch,
    lastEffectiveAt,
    notifications,
    startup: null,
    ...(profile === undefined ? {} : { profile }),
  };
}

export function rawRequest(base, {
  method = 'GET',
  path = '/health',
  headers = {},
  body = null,
} = {}) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: url.hostname,
      port: url.port,
      method,
      path,
      headers: { host: url.host, ...headers },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('raw request timed out')));
    if (body !== null) req.write(body);
    req.end();
  });
}

export function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-body-'));
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const realManifestSource = join(repoRoot, 'body-modules.json');

function silenceConsole(t, logs) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, (...args) => logs?.push(args.join(' ')));
    } catch {
      // A second gateway in the same test may already have mocked this method.
    }
  }
}

/**
 * 用仓库真实 body-modules.json（复制到临时目录，可覆写清单顶层键）启动一具身体，
 * 统一临时目录、端口 0、日志捕获、t.after 里的 gateway.stop 与目录清理。
 * seed 原样落盘后再启动；返回 body tools 供测试直接声明场景与断言。
 * 注意 catchUpMinutes 写入清单副本即真正生效——迁移前同名 startGateway 选项曾被静默
 * 忽略，迁移后传值语义从「无效」变为「有效」，引用此助手时按实际生效深度核对。
 * 启动失败、时钟注入或日志语义本身就是被测对象的用例不使用本助手。
 */
export async function startRealBody(t, {
  seed = null,
  now = () => 0,
  catchUpMinutes = undefined,
  requireBinding = false,
  autoTick = false,
  manifestSource = realManifestSource,
  manifestOverrides = {},
  gatewayOptions = {},
  toolsOptions = { defaultNsfw: false },
} = {}) {
  const root = makeTempDir();
  const manifestPath = copyManifest(root, manifestSource);
  if (catchUpMinutes !== undefined || Object.keys(manifestOverrides).length > 0) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (catchUpMinutes !== undefined) manifest.catchUpMinutes = catchUpMinutes;
    Object.assign(manifest, manifestOverrides);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }

  const statePath = join(root, 'state', 'body-state.json');
  if (seed) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(seed));
  }

  const logs = [];
  silenceConsole(t, logs);

  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick,
    requireBinding,
    now,
    ...gatewayOptions,
  });

  t.after(async () => {
    await gateway.stop();
    rmSync(root, { recursive: true, force: true });
  });

  await gateway.ready;
  const tools = createBodyTools(gateway, toolsOptions);
  return {
    root,
    dir: root,
    manifestPath,
    statePath,
    gateway,
    tools,
    logs,
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
  };
}

export async function until(check, { timeout = 4000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('until: timed out');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export async function launch(t, {
  modules = {},
  startupScripts = [],
  seed = null,
  catchUpMinutes = 0,
  scriptTimeoutMs = 2000,
  heartbeatIntervalMs = 25,
  autoTick = false,
  statePath = null,
  dir = null,
  expectReadyReject = false,
  gatewayOptions = {},
} = {}) {
  const root = dir ?? makeTempDir();
  const moduleDir = join(root, 'modules');
  mkdirSync(moduleDir, { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  for (const [name, source] of Object.entries(modules)) {
    const file = join(moduleDir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }

  const manifestPath = join(root, 'body-modules.json');
  writeFileSync(manifestPath, JSON.stringify({
    startupScripts,
    scripts: Object.keys(modules).map((name) => `./modules/${name}`),
    catchUpMinutes,
    scriptTimeoutMs,
  }, null, 2));

  const resolvedStatePath = statePath ?? join(root, 'state', 'body-state.json');
  if (seed) {
    mkdirSync(dirname(resolvedStatePath), { recursive: true });
    writeFileSync(resolvedStatePath, JSON.stringify(seed));
  }

  const logs = [];
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, (...args) => logs.push(args.join(' ')));
    } catch {
      // A second launch in the same test may already have mocked this method.
    }
  }

  const gateway = startGateway({
    manifestPath,
    statePath: resolvedStatePath,
    port: 0,
    heartbeatIntervalMs,
    autoTick,
    ...gatewayOptions,
  });

  t.after(async () => {
    await gateway.stop();
    if (!dir) rmSync(root, { recursive: true, force: true });
  });

  let info = null;
  let readyError = null;
  try {
    info = await gateway.ready;
  } catch (error) {
    readyError = error;
  }
  if (readyError && !expectReadyReject) throw readyError;

  const base = info ? `http://127.0.0.1:${info.port}` : null;

  return {
    root,
    dir: root,
    manifestPath,
    statePath: resolvedStatePath,
    gateway,
    info,
    readyError,
    base,
    logs,
    state: () => JSON.parse(readFileSync(resolvedStatePath, 'utf8')),
    exists: (path) => existsSync(path),
    async post(path, body, headers = {}) {
      return fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    },
    async get(path, headers = {}) {
      return fetch(base + path, { headers });
    },
    async tick() {
      return gateway.tick();
    },
  };
}
