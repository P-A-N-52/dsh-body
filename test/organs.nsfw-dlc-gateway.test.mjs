import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../gateway.js';
import { readManifestFile } from '../gateway/config.js';
import { checkpoint } from '../test-support/harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootManifestPath = join(root, 'body-modules.json');
const femaleManifestPath = join(root, 'body-modules.female.json');
const maleManifestPath = join(root, 'body-modules.male.json');

const sexualInitial = {
  arousalMm: 0,
  phase: 'rest',
  remainingSexMin: 0,
  sexIntensity: 0,
  lastOrgasmAtSimMin: null,
  afterglowMm: 0,
  lastAttemptedOrgasmAtSimMin: null,
  lastOrgasmBlockReason: 'none',
};

function silence(t) {
  for (const method of ['log', 'error', 'warn']) {
    try {
      t.mock.method(console, method, () => {});
    } catch {
      // A previous gateway in the same test already mocked this method.
    }
  }
}

function arousalState(arousalMm) {
  return {
    arousalMm,
    phase: 'plateau',
    remainingSexMin: 0,
    sexIntensity: 0,
    lastOrgasmAtSimMin: null,
    afterglowMm: 0,
  };
}

function assertClose(actual, expected, label, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}

/**
 * 把主清单复制进临时目录，同时把 organs/、lib/、startup/ 以相对符号链接之外的方式
 * 复制成相对路径可解析的目录树，从而构造一个「没有 NSFW 包」的独立清单目录。
 */
function makeManifestDir(t, { manifestPath, includeNsfwPack }) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-nsfw-dlc-'));
  const manifestJson = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(join(dir, 'body-modules.json'), JSON.stringify(manifestJson));
  for (const entry of ['organs', 'lib', 'startup', 'json-safe.js']) {
    cpSync(join(root, entry), join(dir, entry), { recursive: true });
  }
  if (includeNsfwPack) {
    writeFileSync(join(dir, 'body-modules-nsfw.json'), readFileSync(join(root, 'body-modules-nsfw.json'), 'utf8'));
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, manifestPath: join(dir, 'body-modules.json') };
}

async function startBody(t, { manifestPath, parts = {}, defaultNsfw = false } = {}) {
  const statePath = join(dirname(manifestPath), 'body-state.json');
  writeFileSync(statePath, JSON.stringify(checkpoint({
    wallTimeMs: 0,
    simulatedSeconds: 0,
    parts,
  })));
  silence(t);
  const gateway = startGateway({
    manifestPath,
    statePath,
    port: 0,
    autoTick: false,
    now: () => 0,
    defaultNsfw,
  });
  t.after(() => gateway.stop());
  await gateway.ready;
  return gateway;
}

test('without the NSFW pack the gateway boots silently with 46 parts and no sex/orgasm handler', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: false });
  const gateway = await startBody(t, { manifestPath });

  const parts = Object.keys(gateway.getState().parts).sort();
  assert.equal(parts.length, 46, 'the no-pack mode boots only the main manifest');
  assert.equal(parts.includes('sexualResponse'), false, 'sexualResponse must not be loaded without the pack');

  assert.deepEqual(gateway.getCapabilities().sex, undefined);
  assert.deepEqual(gateway.getCapabilities().orgasm, undefined);
  assert.equal(Object.hasOwn(gateway.getCapabilities(), 'sex'), false);
});

test('without the pack sex/orgasm return 403 unavailable regardless of the nsfwSexual switch', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: false });
  for (const defaultNsfw of [false, true]) {
    const gateway = await startBody(t, { manifestPath, defaultNsfw });
    const sex = gateway.submitAction({ id: `no-pack-sex-${defaultNsfw}`, type: 'sex', intensity: 1, durationMin: 10 });
    assert.equal(sex.statusCode, 403, `defaultNsfw=${defaultNsfw}: the HTTP queue still answers 403`);
    assert.equal(sex.body.error, 'Action sex is unavailable because its module is not loaded (the optional NSFW manifest is absent)');
    assert.deepEqual(sex.body, {
      error: 'Action sex is unavailable because its module is not loaded (the optional NSFW manifest is absent)',
      nsfwModuleLoaded: false,
    });
    const orgasm = gateway.submitAction({ id: `no-pack-orgasm-${defaultNsfw}`, type: 'orgasm' });
    assert.equal(orgasm.statusCode, 403);
    assert.match(orgasm.body.error, /^Action orgasm is unavailable because its module is not loaded/);
    await gateway.stop();
  }
});

test('with nsfwSexual enabled but no pack, capabilities hide sex/orgasm until the pack is placed', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: false });
  const gateway = await startBody(t, { manifestPath, defaultNsfw: true });
  const caps = gateway.getCapabilities();
  assert.equal(Object.hasOwn(caps, 'sex'), false, 'switch on but pack absent: sex must stay hidden');
  assert.equal(Object.hasOwn(caps, 'orgasm'), false, 'switch on but pack absent: orgasm must stay hidden');
  assert.deepEqual(caps.exercise, ['physicalActivity'], 'ungated actions keep advertising');
  await gateway.stop();

  const { manifestPath: packedManifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: true });
  const packed = await startBody(t, { manifestPath: packedManifestPath, defaultNsfw: true });
  const packedCaps = packed.getCapabilities();
  assert.deepEqual(packedCaps.sex, ['physicalActivity', 'sexualResponse'], 'placing the pack restores sex');
  assert.deepEqual(packedCaps.orgasm, ['sexualResponse'], 'placing the pack restores orgasm');
});

test('without the pack interoception keeps libidoMm and sexualArousalMm at zero and body_state hides sexual focus', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: false });
  const gateway = await startBody(t, { manifestPath, defaultNsfw: true });

  await gateway.tick();
  const parts = gateway.getState().parts;
  assert.equal(parts.interoception.sexualArousalMm, 0, 'no sexual arousal without the module');
  assert.equal(parts.interoception.libidoMm, 0, 'libido proxy reads the absent testes-relative path as zero');
  assert.equal(Object.hasOwn(parts, 'sexualResponse'), false);

  const { createBodyTools } = await import('../tools.js');
  const tools = createBodyTools(gateway);
  const result = await tools.body_state.execute(
    { focus: 'sexual' },
    { agent: { session: { id: 's' } }, callId: 'c', signal: new AbortController().signal },
  );
  // 开关开但未拉包：focus 照常解析，feeling 走「平静无感」稳态文案（不报数值、不报错）。
  assert.equal(result.status, 'active');
  assert.equal(result.focus, 'sexual');
  assert.equal(result.summary, '当前处于平静休息状态，没有明显的兴奋或悸动。');
});

test('installing the pack next to the manifest restores the M46 matrix exactly', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: true });
  const gateway = await startBody(t, { manifestPath, defaultNsfw: true, parts: { sexualResponse: arousalState(80) } });

  const parts = Object.keys(gateway.getState().parts).sort();
  assert.equal(parts.length, 47, 'the pack restores the 47-part layout');
  assert.ok(parts.includes('sexualResponse'), 'sexualResponse must load with the pack');

  const capabilities = gateway.getCapabilities();
  assert.deepEqual(capabilities.sex, ['physicalActivity', 'sexualResponse']);
  assert.deepEqual(capabilities.orgasm, ['sexualResponse']);

  // 开关关（defaultNsfw=false）：403 文案为「未开启」，且 capabilities 隐藏。
  const off = await startBody(t, { manifestPath, parts: { sexualResponse: arousalState(80) }, defaultNsfw: false });
  const offCapabilities = off.getCapabilities();
  assert.equal(Object.hasOwn(offCapabilities, 'sex'), false);
  assert.equal(Object.hasOwn(offCapabilities, 'orgasm'), false);
  const offSex = off.submitAction({ id: 'pack-off-sex', type: 'sex', intensity: 1, durationMin: 10 });
  assert.equal(offSex.statusCode, 403);
  assert.equal(offSex.body.error, 'Action sex is disabled when nsfwSexual is false');
  assert.deepEqual(offSex.body, { error: 'Action sex is disabled when nsfwSexual is false', nsfwSexual: false });
  await off.stop();

  // 开关开：orgasm 在种子唤起 80 上释放（M46 行为回归）。
  assert.equal(gateway.submitAction({ id: 'pack-orgasm-80', type: 'orgasm' }).statusCode, 202);
  await gateway.tick();
  const afterOrgasm = gateway.getState().parts;
  assert.equal(afterOrgasm.sexualResponse.lastOrgasmAtSimMin, 1);
  assert.equal(afterOrgasm.sexualResponse.phase, 'orgasm');
  assertClose(afterOrgasm.sexualResponse.arousalMm, 80 * 2 ** (-1 / 15), 'pack mode release round');

  // sex 动作照常驱动唤起。
  const sexGateway = await startBody(t, { manifestPath, defaultNsfw: true });
  assert.equal(
    sexGateway.submitAction({ id: 'pack-sex-1', type: 'sex', intensity: 1, durationMin: 30 }).statusCode,
    202,
  );
  await sexGateway.tick();
  const afterSex = sexGateway.getState().parts;
  assert.equal(afterSex.sexualResponse.phase, 'excitement');
  assert.equal(afterSex.sexualResponse.remainingSexMin, 30);
  assert.equal(afterSex.sexualResponse.sexIntensity, 1);
  assertClose(afterSex.sexualResponse.arousalMm, 100 * (1 - 2 ** (-1 / 5)), 'pack mode round-1 arousal');
});

test('female and male manifests follow the same DLC split: 49/48 alone, 50/49 with the pack', async (t) => {
  for (const [manifestPath, aloneCount, packedCount] of [
    [femaleManifestPath, 49, 50],
    [maleManifestPath, 48, 49],
  ]) {
    const { manifestPath: packedDirManifest } = makeManifestDir(t, { manifestPath, includeNsfwPack: true });
    const packed = await startBody(t, { manifestPath: packedDirManifest });
    assert.equal(Object.keys(packed.getState().parts).length, packedCount);
    assert.equal(readManifestFile(packedDirManifest).scripts.length, aloneCount);
    await packed.stop();

    const { manifestPath: aloneDirManifest } = makeManifestDir(t, { manifestPath, includeNsfwPack: false });
    const alone = await startBody(t, { manifestPath: aloneDirManifest });
    assert.equal(Object.keys(alone.getState().parts).length, aloneCount);
    assert.equal(Object.hasOwn(alone.getState().parts, 'sexualResponse'), false);
    await alone.stop();
  }
});
