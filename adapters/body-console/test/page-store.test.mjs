import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeFileLocked } from '../src/locked-write.js';
import { createPageStore } from '../src/page-store.js';
import { evaluatePage, validatePageConfig, BUILTIN_PAGES } from '../src/projection.js';

// 每个测试独立 mkdtemp 夹具目录（0700，镜像 CLI 私有 pages/ 目录），结束即清理。
function fixtureDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-body-pagestore-'));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function wingPage(title) {
  return {
    title,
    items: [
      { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: 'Wing fatigue', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
      { pointer: '/active', label: 'Active switch', renderer: 'badge', order: 2 },
    ],
  };
}

function sha256(text) {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex');
}

function tmpFiles(dir) {
  return readdirSync(dir).filter((f) => f.includes('.tmp'));
}

// ---------- writeFileLocked 原语 ----------

test('writeFileLocked writes atomically and reports the content version', (t) => {
  // 变异点：锁内读不到 null、写非原子、版本摘要不按内容算、文件权限不是 0600、锁文件残留
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  const seen = [];
  const result = writeFileLocked(target, (current) => {
    seen.push(current);
    return 'hello world';
  });
  assert.equal(result.ok, true);
  assert.equal(seen[0], null, '目标不存在时锁内读得 null');
  assert.equal(readFileSync(target, 'utf8'), 'hello world');
  assert.deepEqual(result.version, {
    sizeBytes: Buffer.byteLength('hello world'),
    digest: sha256('hello world'),
  });
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.equal(existsSync(target + '.lock'), false, '成功后自持锁已清理');
  assert.deepEqual(tmpFiles(dir), [], '成功后无临时文件残留');

  const again = writeFileLocked(target, (current) => current + '!');
  assert.equal(again.ok, true);
  assert.equal(readFileSync(target, 'utf8'), 'hello world!', '第二次写回调读到锁内当前文本');
});

test('writeFileLocked distinguishes omitted baseVersion from explicit null', (t) => {
  // 变异点：省略（不做版本校验）与显式 null（新建语义）混淆会让注册表读改写与新建互踩
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'seed');

  const createAgain = writeFileLocked(target, () => 'x', { baseVersion: null });
  assert.equal(createAgain.error.kind, 'conflict', '显式 null 要求目标不存在，已存在即冲突');
  assert.equal(readFileSync(target, 'utf8'), 'seed', '冲突时原文件不动');

  const unchecked = writeFileLocked(target, () => 'free');
  assert.equal(unchecked.ok, true, '省略 baseVersion 不做版本校验');
  assert.equal(readFileSync(target, 'utf8'), 'free');

  rmSync(target);
  const born = writeFileLocked(target, () => 'born', { baseVersion: null });
  assert.equal(born.ok, true, '显式 null + 目标不存在 → 新建成功');

  const version = writeFileLocked(target, (current) => current + '+').version;
  rmSync(target);
  const gone = writeFileLocked(target, () => 'x', { baseVersion: version });
  assert.equal(gone.error.kind, 'conflict', '带版本校验时目标被外部删除同样冲突');
});

test('writeFileLocked verifies baseVersion against hand-derived digest and size', (t) => {
  // 变异点：摘要比对错字段/只比 mtime/size 会让等长同 mtime 外改穿透冲突复核
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'abc');
  // sha256('abc') 公开常量，手工推导不经过被测代码
  const good = {
    sizeBytes: 3,
    digest: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  };
  assert.equal(writeFileLocked(target, () => 'next', { baseVersion: good }).ok, true);

  writeFileSync(target, 'abc');
  const wrongDigest = { sizeBytes: 3, digest: 'sha256:' + '0'.repeat(64) };
  assert.equal(writeFileLocked(target, () => 'x', { baseVersion: wrongDigest }).error.kind, 'conflict');
  const wrongSize = { sizeBytes: 4, digest: good.digest };
  assert.equal(writeFileLocked(target, () => 'x', { baseVersion: wrongSize }).error.kind, 'conflict');
  assert.equal(readFileSync(target, 'utf8'), 'abc', '冲突拒绝后原文件不动');
});

test('writeFileLocked refuses when lock file exists and never removes foreign locks', (t) => {
  // 变异点：锁冲突若等待/抢占或误删外来锁，跨进程互斥失效
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'orig');
  writeFileSync(target + '.lock', '');

  const refused = writeFileLocked(target, () => 'new');
  assert.equal(refused.error.kind, 'locked');
  assert.equal(readFileSync(target, 'utf8'), 'orig', '锁冲突时未写入');
  assert.equal(existsSync(target + '.lock'), true, '外来锁文件不被清理');

  rmSync(target + '.lock');
  assert.equal(writeFileLocked(target, () => 'new').ok, true, '锁移除后恢复可写');
  assert.equal(readFileSync(target, 'utf8'), 'new');
});

test('writeFileLocked rejects symlink and non-regular targets without following them', (t) => {
  // 变异点：lstat 检查缺失/顺序错误会跟随符号链接写出授权目录
  const dir = fixtureDir(t);
  const victim = join(dir, 'victim.txt');
  writeFileSync(victim, 'precious');
  const target = join(dir, 'note.txt');
  symlinkSync(victim, target);

  const result = writeFileLocked(target, () => 'payload');
  assert.equal(result.error.kind, 'invalid');
  assert.equal(readFileSync(victim, 'utf8'), 'precious', '受害文件不被写入');
  assert.equal(lstatSync(target).isSymbolicLink(), true, '符号链接本身保留');

  rmSync(target);
  symlinkSync(join(dir, 'no-such-target'), target);
  assert.equal(writeFileLocked(target, () => 'x').error.kind, 'invalid', '悬空符号链接同样拒绝');

  rmSync(target);
  mkdirSync(target);
  assert.equal(writeFileLocked(target, () => 'x').error.kind, 'invalid', '目录目标拒绝');
});

test('writeFileLocked keeps original content when makeContent fails or returns non-string', (t) => {
  // 变异点：回调失败若先截断/部分写入，原文件即损坏；异常后锁残留会死锁后续写
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'orig');

  for (const bad of [undefined, null, 42, {}]) {
    const result = writeFileLocked(target, () => bad);
    assert.equal(result.error.kind, 'invalid', `非字符串返回值 ${String(bad)}`);
  }
  assert.equal(readFileSync(target, 'utf8'), 'orig');
  assert.deepEqual(tmpFiles(dir), []);

  assert.throws(
    () => writeFileLocked(target, () => { throw new Error('boom-probe'); }),
    /boom-probe/,
    '回调异常原样上抛不吞',
  );
  assert.equal(readFileSync(target, 'utf8'), 'orig', '回调异常后原文件不动');
  assert.equal(existsSync(target + '.lock'), false, '异常后自持锁已清理');
  assert.deepEqual(tmpFiles(dir), [], '失败路径无临时文件残留');
});

test('writeFileLocked reports io on permission failure and preserves the original file', (t) => {
  // 变异点：写失败若混入已写一半内容或不清理临时文件，破坏原子替换契约
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'orig');
  chmodSync(dir, 0o500);
  let result;
  try {
    result = writeFileLocked(target, () => 'new');
  } finally {
    chmodSync(dir, 0o700);
  }
  assert.equal(result.error.kind, 'io', '只读目录无法创建锁文件 → io');
  assert.equal(readFileSync(target, 'utf8'), 'orig', 'io 失败后原文件不动');
  assert.deepEqual(tmpFiles(dir), []);
});

test('writeFileLocked neither clobbers nor removes a stale foreign temp file', (t) => {
  // 变异点：临时文件若非 wx 撞名即拒，可能覆盖另一写手的在写内容；误删外来残留同样越界
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'orig');
  writeFileSync(target + '.tmp', 'stale');

  const result = writeFileLocked(target, () => 'new');
  assert.equal(result.error.kind, 'io');
  assert.equal(readFileSync(target, 'utf8'), 'orig');
  assert.equal(readFileSync(target + '.tmp', 'utf8'), 'stale', '外来临时文件原样保留');
  assert.equal(existsSync(target + '.lock'), false, 'io 失败后自持锁仍清理');
});

test('writeFileLocked cleans up its temp file when the atomic rename fails', (t) => {
  // 变异点：rename 失败路径若不清理临时文件，失败写会留下半成品残留（rename 对已存在
  // 非空目录的目标必失败——借助锁内回调制造外部改动窗口确定性触发）
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'orig');
  const result = writeFileLocked(target, () => {
    rmSync(target);
    mkdirSync(target);
    return 'new';
  });
  assert.equal(result.error.kind, 'io');
  assert.deepEqual(tmpFiles(dir), [], 'rename 失败后临时文件已清理');
  assert.equal(existsSync(target + '.lock'), false, '自持锁仍清理');
  assert.equal(lstatSync(target).isDirectory(), true, '外部改动原样保留不被覆盖');
});

test('writeFileLocked reports io when the parent directory is missing', (t) => {
  // 变异点：不得擅自创建目录或写入越界路径
  const dir = fixtureDir(t);
  const target = join(dir, 'no-such-dir', 'note.txt');
  const result = writeFileLocked(target, () => 'x');
  assert.equal(result.error.kind, 'io');
  assert.equal(existsSync(join(dir, 'no-such-dir')), false);
});

test('writeFileLocked writes large utf8 content fully with a matching version', (t) => {
  // 变异点：写循环若不写全，多字节字符大内容会被截断且版本与磁盘字节不符
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  const content = '翼部护理-完整内容\n'.repeat(4000);
  assert.equal(Buffer.byteLength(content), 104000, '手工推导夹具字节数：(8 个 CJK×3 + 连字符 + 换行) × 4000');
  const result = writeFileLocked(target, () => content);
  assert.equal(result.ok, true);
  const onDisk = readFileSync(target);
  assert.equal(onDisk.length, Buffer.byteLength(content), '磁盘字节数等于完整 UTF-8 内容');
  assert.equal(onDisk.toString('utf8'), content);
  assert.equal(result.version.sizeBytes, Buffer.byteLength(content));
  assert.equal(result.version.digest, sha256(onDisk.toString('utf8')), '版本摘要按磁盘实际字节核对');
});

test('writeFileLocked refuses short writes and preserves the original file', (t) => {
  // 变异点：单次 writeSync 忽略返回值时，RLIMIT_FSIZE 引发的合法内核短写会把
  // 截断片段当成功 rename 落盘（独立审查复现：写 32 字节仅落 5 字节）。
  // 子进程经 prlimit --fsize=1024 制造确定性短写，不写满磁盘、不污染本进程。
  if (spawnSync('prlimit', ['--help'], { stdio: 'ignore' }).error) {
    t.skip('prlimit 不可用');
    return;
  }
  const dir = fixtureDir(t);
  const target = join(dir, 'note.txt');
  writeFileSync(target, 'orig');
  const moduleUrl = pathToFileURL(new URL('../src/locked-write.js', import.meta.url).pathname).href;
  const childScript = [
    "process.on('SIGXFSZ', () => {});",
    'const mod = await import(process.env.LW_MODULE);',
    "const outcome = mod.writeFileLocked(process.env.LW_TARGET, () => process.env.LW_CONTENT);",
    'console.log(JSON.stringify(outcome));',
  ].join('\n');
  const run = spawnSync('prlimit', ['--fsize=1024', process.execPath, '--input-type=module', '-e', childScript], {
    encoding: 'utf8',
    env: { ...process.env, LW_MODULE: moduleUrl, LW_TARGET: target, LW_CONTENT: 'y'.repeat(4096) },
  });
  assert.ifError(run.error);
  const stdout = run.stdout.trim();
  assert.ok(stdout.length > 0, `子进程应有结果输出；stderr=${run.stderr} signal=${run.signal}`);
  const outcome = JSON.parse(stdout);
  assert.equal(outcome.ok, false, '短写写不满必须失败而非截断提交');
  assert.equal(outcome.error.kind, 'io');
  assert.equal(readFileSync(target, 'utf8'), 'orig', '原文件保持不动不被截断片段替换');
  assert.deepEqual(tmpFiles(dir), [], '临时文件已清理');
  assert.equal(existsSync(target + '.lock'), false, '锁文件已清理');
});

// ---------- createPageStore（对接真实 T3 投影层） ----------

test('locked write detects same-size external edits and lock contention', (t) => {
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const page = wingPage('AAAA');
  const first = store.save('wing-care', page, { baseVersion: null });
  assert.equal(first.ok, true);

  // 同长度、同 mtime 的外部改动也能被内容摘要检出（ASCII 等宽标题替换并 utimes 回同一 mtime）
  const file = join(dir, 'wing-care.json');
  const stat0 = statSync(file);
  const externalText = JSON.stringify(wingPage('BBBB'), null, 2);
  assert.equal(Buffer.byteLength(externalText), stat0.size, '夹具前置：外部改动与原文等长');
  writeFileSync(file, externalText);
  utimesSync(file, stat0.atime, stat0.mtime);

  const myEdit = wingPage('CCCC');
  const stale = store.save('wing-care', myEdit, { baseVersion: first.version });
  assert.equal(
    [stale.error.kind, store.load('wing-care').page.title].join(),
    'conflict,BBBB',
    '等长同 mtime 外改被摘要检出，外部内容保留不被覆盖',
  );

  // 锁冲突即拒绝：预置 <id>.json.lock 后保存被拒，锁移除后恢复可写（cur 用重读的当前版本）
  writeFileSync(join(dir, 'wing-care.json.lock'), '');
  const cur = store.load('wing-care').version;
  assert.equal(store.save('wing-care', myEdit, { baseVersion: cur }).error.kind, 'locked');
  rmSync(join(dir, 'wing-care.json.lock'));
  assert.equal(store.save('wing-care', myEdit, { baseVersion: cur }).ok, true);

  assert.equal(
    [store.save('../evil', page, { baseVersion: null }).error.kind, store.load('overview').error.kind].join(),
    'invalid,reserved',
  );
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(tmpFiles(dir), [], '失败/成功均无残留临时文件');

  // 目标为符号链接拒绝写入不跟随；整页 JSON 非法 → corrupt；单条非法 → ok + itemErrors
  symlinkSync('/etc/passwd', join(dir, 'linky.json'));
  assert.equal(store.save('linky', page, { baseVersion: null }).error.kind, 'invalid');
  writeFileSync(join(dir, 'broken.json'), '{not json');
  const pageWithOneBadItem = {
    title: 'P',
    items: [{ pointer: '/active' }, { label: '缺 pointer 的条目' }],
  };
  writeFileSync(join(dir, 'partial.json'), JSON.stringify(pageWithOneBadItem));
  const pl = store.load('partial');
  assert.equal(
    [store.load('broken').error.kind, pl.ok, pl.itemErrors.length].join(),
    'corrupt,true,1',
    '整页非法 vs 单条非法分层',
  );
});

test('page store roundtrips custom pages and feeds the real T3 evaluation pipeline', (t) => {
  // 变异点：序列化/解析口径偏移或绕过 validatePageConfig，自定义页与内置页不再是同一文件模型
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const page = {
    title: '翼部护理',
    items: [
      { pointer: '/snapshot/parts/dragonWings/fatigueMm', label: '翼疲劳', renderer: 'bar', unit: 'mm', range: [0, 100], precision: 1, order: 1 },
      { pointer: '/snapshot/simulatedSeconds', label: '仿真秒', renderer: 'number', order: 4 },
    ],
  };
  assert.equal(store.save('wing-care', page, { baseVersion: null }).ok, true);

  const loaded = store.load('wing-care');
  assert.equal(loaded.ok, true);
  assert.deepStrictEqual(loaded.page, page, '中文标题与条目逐字节往返');
  assert.equal(loaded.itemErrors.length, 0);
  assert.equal(loaded.version.digest, sha256(readFileSync(join(dir, 'wing-care.json'), 'utf8')));

  // 加载产物直接进真实 T3 求值管道：命中/缺失/错误三态分形
  const checkpoint = {
    active: true,
    snapshot: { simulatedSeconds: 3600, parts: { dragonWings: { fatigueMm: 42.35 } } },
  };
  const evaluated = evaluatePage(loaded.page, checkpoint);
  assert.deepEqual(evaluated.items.map((i) => i.status), ['found', 'found']);
  assert.equal(evaluated.items[0].value, 42.35);
});

test('page store rejects invalid ids and reserved names on both read and write', (t) => {
  // 变异点：id 校验放宽会让 ../ 越界写或保留名覆盖内置页语义
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  const page = wingPage('AAAA');

  for (const bad of ['../evil', 'a/b', '', 'Upper', 'a.b', '-lead', '.hidden', 'a b', undefined, null, 42]) {
    assert.equal(store.save(bad, page, {}).error.kind, 'invalid', `save 拒绝 id ${JSON.stringify(bad)}`);
    assert.equal(store.load(bad).error.kind, 'invalid', `load 拒绝 id ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(readdirSync(dir), [], '非法 id 不落任何文件');

  for (const reserved of ['overview', 'notifications', 'actions', 'browse', 'status']) {
    assert.equal(store.load(reserved).error.kind, 'reserved', `保留名 ${reserved} 拒绝加载`);
    assert.equal(store.save(reserved, page, {}).error.kind, 'invalid', `保留名 ${reserved} 拒绝保存`);
  }

  assert.equal(store.save('a_b-9', page, { baseVersion: null }).ok, true, '合法字符 id 正常保存');
});

test('page store layers whole-page errors and per-item errors with locations', (t) => {
  // 变异点：单条非法若否决整页，或整页非法伪装成单条错误，三级定位与「不阻断」契约同时失效
  const dir = fixtureDir(t);
  const store = createPageStore(dir);

  writeFileSync(join(dir, 'broken.json'), '{not json');
  assert.equal(store.load('broken').error.kind, 'corrupt', 'JSON 语法非法 → corrupt');

  writeFileSync(join(dir, 'array.json'), '[]');
  assert.equal(store.load('array').error.kind, 'invalid', 'JSON 合法但页级结构非法 → invalid');

  writeFileSync(join(dir, 'no-items.json'), JSON.stringify({ title: 'x' }));
  const noItems = store.load('no-items');
  assert.equal(noItems.error.kind, 'invalid');
  assert.match(noItems.error.message, /items/, 'message 给出页级定位');

  const mixed = {
    title: '混合',
    items: [
      { pointer: '/active', label: '好条目甲' },
      { label: '缺 pointer' },
      { pointer: '/active', label: '好条目乙' },
      { pointer: '/active', precision: -1 },
    ],
  };
  writeFileSync(join(dir, 'mixed.json'), JSON.stringify(mixed));
  const loaded = store.load('mixed');
  assert.equal(loaded.ok, true, '单条非法不阻断整页');
  assert.equal(loaded.page.items.length, 4, '非法条目保留在页内供编辑修复');
  assert.deepEqual(loaded.itemErrors.map((e) => e.item), [1, 3], '条目错误 0 基定位');
  assert.ok(loaded.itemErrors.every((e) => typeof e.message === 'string' && e.message.length > 0));

  const unreadable = join(dir, 'unreadable.json');
  writeFileSync(unreadable, JSON.stringify(mixed));
  chmodSync(unreadable, 0o000);
  assert.equal(store.load('unreadable').error.kind, 'corrupt', '读不到的文件无法产出有效页 → corrupt');
});

test('page store refuses symlinked or non-directory pages dirs and creates missing dir as 0700', (t) => {
  // 变异点：目录边界检查缺失会把写操作引出 CLI 私有目录；自建目录不带 0700 违反私密约束
  const dir = fixtureDir(t);
  const real = join(dir, 'real-pages');
  mkdirSync(real);
  const link = join(dir, 'link-pages');
  symlinkSync(real, link);

  const viaLink = createPageStore(link);
  assert.equal(viaLink.save('ok', wingPage('AAAA'), {}).error.kind, 'invalid', '符号链接目录拒绝写');
  assert.equal(viaLink.load('ok').error.kind, 'invalid', '符号链接目录拒绝读');
  assert.deepEqual(viaLink.listIds(), []);
  assert.deepEqual(readdirSync(real), [], '拒绝后真实目录内零写入');

  const fileAsDir = join(dir, 'afile');
  writeFileSync(fileAsDir, 'x');
  assert.equal(createPageStore(fileAsDir).save('ok', wingPage('AAAA'), {}).error.kind, 'invalid', '普通文件冒充目录拒绝');

  const missing = join(dir, 'missing-pages');
  const fresh = createPageStore(missing);
  assert.deepEqual(fresh.listIds(), [], '目录缺失时列表为空');
  assert.equal(fresh.load('ok').error.kind, 'not-found', '目录缺失时读取按页不存在处理');
  assert.equal(fresh.save('ok', wingPage('AAAA'), { baseVersion: null }).ok, true, '写入时自建 pages 目录');
  assert.equal(statSync(missing).mode & 0o777, 0o700, '自建目录权限 0700');
  assert.equal(statSync(join(missing, 'ok.json')).mode & 0o777, 0o600);
});

test('page store copyOf deep-copies builtin and custom pages without touching disk', (t) => {
  // 变异点：浅拷贝或共享引用会污染深冻结内置定义；落盘则违反「内置页只读不落盘」
  const dir = fixtureDir(t);
  const store = createPageStore(dir);

  const copy = store.copyOf('overview');
  assert.deepStrictEqual(copy, BUILTIN_PAGES.overview, '复制内容结构一致');
  assert.notEqual(copy, BUILTIN_PAGES.overview);
  assert.notEqual(copy.items, BUILTIN_PAGES.overview.items);
  copy.items[0].label = '被改写';
  copy.title = '我的概览';
  assert.notEqual(BUILTIN_PAGES.overview.items[0].label, '被改写', '内置定义不被污染');
  assert.equal(validatePageConfig(copy).ok, true, '深拷贝产物仍过 T3 校验');
  assert.equal(existsSync(join(dir, 'overview.json')), false, '内置页复制不落盘');

  const page = wingPage('AAAA');
  store.save('wing-care', page, { baseVersion: null });
  const customCopy = store.copyOf('wing-care');
  assert.deepStrictEqual(customCopy, page);
  customCopy.items.push({ pointer: '/extra' });
  assert.equal(store.load('wing-care').page.items.length, 2, '已存页不被副本改写');

  assert.equal(store.copyOf('nonexistent'), null, '不存在的自定义页 → null');
  assert.equal(store.copyOf('browse'), null, '保留但非内置的 id → null');
  assert.equal(store.copyOf('../evil'), null, '非法 id → null');
});

test('page store listIds surfaces stored page files and ignores non-page files', (t) => {
  // 变异点：漏列/错列或把非 .json 文件当页面会让 TUI 导航失真
  const dir = fixtureDir(t);
  const store = createPageStore(dir);
  assert.deepEqual(store.listIds(), []);

  store.save('b-page', wingPage('AAAA'), { baseVersion: null });
  store.save('a-page', wingPage('AAAA'), { baseVersion: null });
  writeFileSync(join(dir, 'notes.txt'), 'x');
  writeFileSync(join(dir, 'a-page.json.lock'), '');
  writeFileSync(join(dir, 'weird.json.tmp'), '');

  const ids = store.listIds();
  assert.deepEqual(ids, ['a-page', 'b-page'], '按文件名排序列出、忽略锁/临时/非 json 文件');

  rmSync(join(dir, 'a-page.json.lock'));
  writeFileSync(join(dir, 'overview.json'), JSON.stringify(wingPage('AAAA')));
  assert.ok(store.listIds().includes('overview'), '保留名撞名文件如实列出，加载时再报错');
});

test('page store save requires a zero-error page config', (t) => {
  // 变异点：严格校验若放宽或落盘后才发现非法，编辑产物与手写文件不再是同一验证管线
  const dir = fixtureDir(t);
  const store = createPageStore(dir);

  const badPrecision = { title: 'x', items: [{ pointer: '/active', precision: -1 }] };
  const refused = store.save('bad-page', badPrecision, { baseVersion: null });
  assert.equal(refused.error.kind, 'invalid');
  assert.match(refused.error.message, /precision/, 'message 携带条目级定位');
  assert.equal(existsSync(join(dir, 'bad-page.json')), false, '非法配置不落盘');

  assert.equal(store.save('no-items', { title: 'x' }, {}).error.kind, 'invalid', '缺 items 页级非法拒绝');
  assert.equal(
    store.save('bigint-page', { title: 'x', items: [], extra: 1n }, {}).error.kind,
    'invalid',
    '不可 JSON 序列化的值在锁内回调拒绝，不抛出',
  );
  assert.equal(
    store.save('forward-compat', { title: 'x', items: [{ pointer: '/active', futureKey: 1 }] }, {}).ok,
    true,
    '未知键不拒绝（向前兼容）',
  );
});
