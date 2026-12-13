import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRegistry } from '../src/registry.js';

// 每个用例独立临时目录（os.tmpdir + mkdtemp），节点测试框架内自清理；
// 注册表为私有文件，只触碰本测试创建的目录，绝不接触真实 ~/.config。
function tempDir(t, prefix = 'dsh-cli-registry-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fileOf(dir) {
  return join(dir, 'instances.json');
}

function writeRegistryFile(dir, text) {
  writeFileSync(fileOf(dir), text);
}

test('createRegistry 是同步工厂：登记落盘 instances.json，私有目录 0700、文件 0600', (t) => {
  const dir = join(tempDir(t), 'not-yet-created');
  const reg = createRegistry(dir);
  assert.equal(typeof reg.listInstances, 'function');
  assert.equal(typeof reg.addInstance, 'function');
  assert.equal(typeof reg.removeInstance, 'function');

  reg.addInstance({ id: 'a', statePath: '/abs/root/body-state.json' });
  assert.equal((statSync(dir).mode & 0o777).toString(8), '700');
  assert.equal((statSync(fileOf(dir)).mode & 0o777).toString(8), '600');
  assert.deepEqual(reg.listInstances(), [{ id: 'a', statePath: '/abs/root/body-state.json' }]);
});

test('重复 id 登记被拒绝，且注册表保持原样', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  reg.addInstance({ id: 'a', statePath: '/abs/root/body-state.json' });
  assert.throws(
    () => reg.addInstance({ id: 'a', statePath: '/abs/other.json' }),
    /重复|already/,
  );
  assert.deepEqual(reg.listInstances(), [{ id: 'a', statePath: '/abs/root/body-state.json' }]);
});

test('statePath 必须是绝对路径，相对值拒绝登记', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  assert.throws(() => reg.addInstance({ id: 'b', statePath: 'relative.json' }), /绝对/);
  assert.deepEqual(reg.listInstances(), []);
});

test('id 须以字母数字起首、仅含字母数字与 -_，空格/斜杠/起首符号一律拒绝', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  for (const bad of ['', 'a b', 'a/b', 'a.b', '_lead', '-lead', 'a'.repeat(65), 42, null]) {
    assert.throws(() => reg.addInstance({ id: bad, statePath: '/abs/x.json' }), /id/, JSON.stringify(bad));
  }
  reg.addInstance({ id: 'A', statePath: '/abs/a.json' });
  reg.addInstance({ id: 'dsh-web-a', statePath: '/abs/b.json' });
  reg.addInstance({ id: 'T7_onboarded', statePath: '/abs/c.json' });
  assert.deepEqual(
    reg.listInstances().map((entry) => entry.id),
    ['A', 'dsh-web-a', 'T7_onboarded'],
  );
});

test('hostCwd 非绝对路径拒绝；未给 hostCwd 的登记不落该键', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  assert.throws(
    () => reg.addInstance({ id: 'a', statePath: '/abs/x.json', hostCwd: 'rel/cwd' }),
    /hostCwd/,
  );
  assert.throws(
    () => reg.addInstance({ id: 'a', statePath: '/abs/x.json', hostCwd: 12 }),
    /hostCwd/,
  );
  reg.addInstance({ id: 'a', statePath: '/abs/x.json' });
  assert.deepEqual(reg.listInstances(), [{ id: 'a', statePath: '/abs/x.json' }]);
  reg.addInstance({ id: 'b', statePath: '/abs/y.json', hostCwd: '/host/cwd' });
  assert.deepEqual(reg.listInstances()[1], { id: 'b', statePath: '/abs/y.json', hostCwd: '/host/cwd' });
});

test('pathMappings 需为绝对路径对数组，规范化后的重复映射拒绝', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  assert.throws(
    () => reg.addInstance({ id: 'a', statePath: '/abs/x.json', pathMappings: { hostPrefix: '/h', localDir: '/l' } }),
    /pathMappings/,
  );
  assert.throws(
    () => reg.addInstance({ id: 'a', statePath: '/abs/x.json', pathMappings: [{ hostPrefix: 'rel/h', localDir: '/l' }] }),
    /hostPrefix|绝对/,
  );
  assert.throws(
    () => reg.addInstance({ id: 'a', statePath: '/abs/x.json', pathMappings: [{ hostPrefix: '/h', localDir: 'rel/l' }] }),
    /localDir|绝对/,
  );
  // /h 与 /h/ 规范化后同一 hostPrefix → 重复拒绝（前缀匹配歧义）
  assert.throws(
    () => reg.addInstance({
      id: 'a',
      statePath: '/abs/x.json',
      pathMappings: [
        { hostPrefix: '/h', localDir: '/l' },
        { hostPrefix: '/h/', localDir: '/other' },
      ],
    }),
    /重复/,
  );
  assert.deepEqual(reg.listInstances(), []);
  reg.addInstance({
    id: 'a',
    statePath: '/abs/x.json',
    pathMappings: [{ hostPrefix: '/h/', localDir: '/l/../m' }],
  });
  assert.deepEqual(reg.listInstances()[0].pathMappings, [{ hostPrefix: '/h', localDir: '/m' }]);
});

test('不同 hostPrefix 共用同一 localDir 是合法形态：登记往返且手写存量可读', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  // 容器/多挂载场景：两个宿主前缀映射进同一本机只读目录；locate 按最长前缀匹配，无歧义。
  reg.addInstance({
    id: 'a',
    statePath: '/abs/x.json',
    pathMappings: [
      { hostPrefix: '/host-one', localDir: '/shared-ro' },
      { hostPrefix: '/host-two', localDir: '/shared-ro' },
    ],
  });
  assert.deepEqual(reg.listInstances()[0].pathMappings, [
    { hostPrefix: '/host-one', localDir: '/shared-ro' },
    { hostPrefix: '/host-two', localDir: '/shared-ro' },
  ]);

  const dir2 = tempDir(t, 'dsh-cli-registry-shared-');
  writeFileSync(fileOf(dir2), JSON.stringify({
    instances: [{
      id: 'hand-written',
      statePath: '/abs/y.json',
      pathMappings: [
        { hostPrefix: '/h1', localDir: '/same' },
        { hostPrefix: '/h2', localDir: '/same' },
      ],
    }],
  }));
  assert.deepEqual(createRegistry(dir2).listInstances()[0].pathMappings.length, 2);
});

test('listInstances 如实读取存量登记（兼容大写 A 与 dsh-web-a 形态），未知的额外键原样保留', (t) => {
  const dir = tempDir(t);
  writeRegistryFile(dir, JSON.stringify({
    instances: [
      { id: 'A', statePath: '/abs/one.json', note: 't7-onboarded' },
      { id: 'dsh-web-a', statePath: '/abs/two.json', hostCwd: '/host/cwd', pathMappings: [] },
    ],
  }));
  const reg = createRegistry(dir);
  assert.deepEqual(reg.listInstances(), [
    { id: 'A', statePath: '/abs/one.json', note: 't7-onboarded' },
    { id: 'dsh-web-a', statePath: '/abs/two.json', hostCwd: '/host/cwd', pathMappings: [] },
  ]);
});

test('注册表缺失按空表处理，与损坏严格区分', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(createRegistry(dir).listInstances(), []);
});

test('非法 JSON 注册表报错提及 instances，绝不按空表重建', (t) => {
  const dir = tempDir(t);
  writeRegistryFile(dir, '{broken json');
  const reg = createRegistry(dir);
  assert.throws(() => reg.listInstances(), /instances/);
  assert.throws(() => reg.addInstance({ id: 'a', statePath: '/abs/x.json' }), /instances/);
  assert.throws(() => reg.removeInstance('a'), /instances/);
  assert.equal(readFileSync(fileOf(dir), 'utf8'), '{broken json');
});

test('结构非法与重复 id 的存量注册表同样报错', (t) => {
  const dir = tempDir(t);
  writeRegistryFile(dir, JSON.stringify({
    instances: [
      { id: 'dup', statePath: '/abs/one.json' },
      { id: 'dup', statePath: '/abs/two.json' },
    ],
  }));
  assert.throws(() => createRegistry(dir).listInstances(), /重复/);

  const dir2 = tempDir(t, 'dsh-cli-registry-shape-');
  writeRegistryFile(dir2, JSON.stringify({ instances: { not: 'array' } }));
  assert.throws(() => createRegistry(dir2).listInstances(), /instances/);

  const dir3 = tempDir(t, 'dsh-cli-registry-entry-');
  writeRegistryFile(dir3, JSON.stringify({ instances: [{ id: 'a', statePath: 'relative.json' }] }));
  assert.throws(() => createRegistry(dir3).listInstances(), /绝对/);
});

test('锁文件存在时 add/remove 抛出含 locked 的错误，注册表原文件不动', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  reg.addInstance({ id: 'a', statePath: '/abs/x.json' });
  const before = readFileSync(fileOf(dir), 'utf8');
  writeFileSync(fileOf(dir) + '.lock', '');
  assert.throws(() => reg.addInstance({ id: 'c', statePath: '/abs/c.json' }), /locked/);
  assert.throws(() => reg.removeInstance('a'), /locked/);
  assert.equal(readFileSync(fileOf(dir), 'utf8'), before);
});

test('新登记输入校验错误携带 invalid-entry 分类供上层分流', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  assert.throws(
    () => reg.addInstance({ id: 'bad id!', statePath: '/abs/x.json' }),
    (error) => error && error.kind === 'invalid-entry' && /非法实例 id/.test(error.message),
  );
  assert.throws(
    () => reg.addInstance({ id: 'ok-id', statePath: 'relative.json' }),
    (error) => error && error.kind === 'invalid-entry',
  );
  assert.deepEqual(reg.listInstances(), []);
});

test('锁冲突错误携带 kind 以便上层分流', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  writeFileSync(fileOf(dir) + '.lock', '');
  assert.throws(
    () => reg.addInstance({ id: 'c', statePath: '/abs/c.json' }),
    (error) => error && error.kind === 'locked',
  );
});

test('removeInstance 移除登记；未登记的 id 拒绝且文件不变', (t) => {
  const dir = tempDir(t);
  const reg = createRegistry(dir);
  reg.addInstance({ id: 'a', statePath: '/abs/x.json' });
  reg.addInstance({ id: 'b', statePath: '/abs/y.json' });
  reg.removeInstance('a');
  assert.deepEqual(reg.listInstances(), [{ id: 'b', statePath: '/abs/y.json' }]);
  const before = readFileSync(fileOf(dir), 'utf8');
  assert.throws(() => reg.removeInstance('missing'), /未登记|不存在/);
  assert.equal(readFileSync(fileOf(dir), 'utf8'), before);
});

test('同一注册表对象跨调用读到最新落盘内容（锁内读改写，无陈旧快照）', (t) => {
  const dir = tempDir(t);
  const first = createRegistry(dir);
  const second = createRegistry(dir);
  first.addInstance({ id: 'a', statePath: '/abs/x.json' });
  second.addInstance({ id: 'b', statePath: '/abs/y.json' });
  assert.deepEqual(first.listInstances().map((entry) => entry.id), ['a', 'b']);
});

test('instances.json 是符号链接时拒绝跟随写入', (t) => {
  const dir = tempDir(t);
  const target = join(dir, 'elsewhere.json');
  writeFileSync(target, JSON.stringify({ instances: [] }));
  symlinkSync(target, fileOf(dir));
  const reg = createRegistry(dir);
  assert.throws(() => reg.addInstance({ id: 'a', statePath: '/abs/x.json' }), /invalid|符号链接/);
  assert.equal(readFileSync(target, 'utf8'), JSON.stringify({ instances: [] }));
});

test('configDir 本身是符号链接时拒绝读写，不跟随越界', (t) => {
  const base = tempDir(t);
  const real = join(base, 'real');
  mkdirSync(real);
  const link = join(base, 'link');
  symlinkSync(real, link, 'dir');
  const reg = createRegistry(link);
  assert.throws(() => reg.addInstance({ id: 'a', statePath: '/abs/x.json' }), /符号链接|越界|invalid/);
});

test('存量登记含未知键时 add/remove 读改写完整保留，不丢字段', (t) => {
  const dir = tempDir(t);
  writeRegistryFile(dir, JSON.stringify({
    instances: [{ id: 'A', statePath: '/abs/one.json', note: 'keep-me' }],
  }));
  const reg = createRegistry(dir);
  reg.addInstance({ id: 'b', statePath: '/abs/two.json' });
  assert.deepEqual(reg.listInstances()[0], { id: 'A', statePath: '/abs/one.json', note: 'keep-me' });
  reg.removeInstance('A');
  assert.deepEqual(reg.listInstances(), [{ id: 'b', statePath: '/abs/two.json' }]);
});
