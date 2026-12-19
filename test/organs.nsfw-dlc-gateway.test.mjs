import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/**
 * 最小 DLC fixture：包内 response.ts 的模块契约形状（同一 id、actionTypes、
 * nsfwActionCategories、initialState 与字段名），heartbeat 只实现测试断言所需的
 * 状态机片段（orgasm 释放 → orgasm 相位、sex → excitement + remainingSexMin）。
 * 判据阈值取轮初 arousalMm >= 70（与 orgasmAllowedMm 默认一致）。
 * 这是 DLC 装载/门控行为的测试替身，不复制真实模型或参数文件。
 */
const MINIMAL_RESPONSE_SOURCE = `
export const id = 'sexualResponse';
export const actionTypes = ['sex', 'orgasm'];
export const nsfwActionCategories = { nsfwSexual: ['sex', 'orgasm'] };
export const initialState = {
  arousalMm: 0, phase: 'rest', remainingSexMin: 0, sexIntensity: 0,
  lastOrgasmAtSimMin: null, afterglowMm: 0,
  lastAttemptedOrgasmAtSimMin: null, lastOrgasmBlockReason: 'none',
};
export const fields = {
  arousalMm: { unit: 'mm', mode: 'absolute' },
  phase: { unit: '-', mode: 'absolute' },
  remainingSexMin: { unit: 'min', mode: 'absolute' },
  sexIntensity: { unit: '1', mode: 'absolute' },
  lastOrgasmAtSimMin: { unit: 'min', mode: 'absolute' },
  afterglowMm: { unit: 'mm', mode: 'absolute' },
  lastAttemptedOrgasmAtSimMin: { unit: 'min', mode: 'absolute' },
  lastOrgasmBlockReason: { unit: '-', mode: 'absolute' },
};
export function heartbeat(io) {
  const prev = io.read(id) ?? initialState;
  const simMin = io.simulatedSeconds / 60;
  const next = { ...prev };
  for (const action of io.actions) {
    if (action.type === 'orgasm') {
      if ((prev.arousalMm ?? 0) >= 70) {
        next.lastOrgasmAtSimMin = simMin;
        next.phase = 'orgasm';
        next.arousalMm = prev.arousalMm;
      }
      continue;
    }
    if (action.type === 'sex') {
      next.phase = 'excitement';
      next.remainingSexMin = action.durationMin ?? 0;
      next.sexIntensity = action.intensity ?? 0;
    }
  }
  io.write(next);
}
`;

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
 *
 * M55 之后主仓不再跟踪 body-modules-nsfw.json 与 sexual-response/（内容在 dsh-body-nsfw
 * 仓）；「拉包」口径从环境变量 `DSH_BODY_NSFW_TEST_PACK` 指向的内容仓复制 organ 目录与
 * NSFW 清单（未设置时用测试内置的最小 response 模块 fixture，两者都不依赖主仓跟踪文件）。
 */
function makeManifestDir(t, { manifestPath, includeNsfwPack }) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-nsfw-dlc-'));
  const manifestJson = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(join(dir, 'body-modules.json'), JSON.stringify(manifestJson));
  const sexualResponseDir = join(root, 'organs', 'human-organs', 'sexual-response');
  for (const entry of ['organs', 'lib', 'startup', 'json-safe.js']) {
    cpSync(join(root, entry), join(dir, entry), {
      recursive: true,
      // 跳过主仓中可能已挂载的 sexual-response 软链/目录，避免后续写 fixture 穿透软链覆盖外部内容仓。
      filter: (src) => src !== sexualResponseDir,
    });
  }
  if (includeNsfwPack) {
    const packRepo = process.env.DSH_BODY_NSFW_TEST_PACK;
    if (packRepo) {
      // 装包布局：从内容仓复制 organ 目录与 NSFW 清单（独立仓，不经主仓跟踪文件）。
      cpSync(join(packRepo, 'organs/human-organs/sexual-response'),
        join(dir, 'organs/human-organs/sexual-response'), { recursive: true });
      writeFileSync(join(dir, 'body-modules-nsfw.json'),
        readFileSync(join(packRepo, 'body-modules-nsfw.json'), 'utf8'));
    } else {
      // 最小 fixture：与包内 response.ts 相同的模块契约形状（id、nsfwActionCategories、
      // 状态机按 fixture 内置实现），只覆盖装载/门控语义，不复制真实模型回主仓。
      mkdirSync(join(dir, 'organs/human-organs/sexual-response'), { recursive: true });
      writeFileSync(join(dir, 'organs/human-organs/sexual-response/response.ts'), MINIMAL_RESPONSE_SOURCE);
      writeFileSync(join(dir, 'organs/human-organs/sexual-response/desire.ts'), [
        "export const id = 'sexualDesire';",
        'export const initialState = { cueDesireMm: 0 };',
        "export const fields = { cueDesireMm: { unit: 'mm', mode: 'absolute' } };",
        'export function heartbeat(io) { io.write({ ...io.read(id) }); }',
      ].join('\n'));
      writeFileSync(join(dir, 'body-modules-nsfw.json'), JSON.stringify({
        scripts: [
          './organs/human-organs/sexual-response/response.ts',
          './organs/human-organs/sexual-response/desire.ts',
        ],
      }));
    }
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

test('without the NSFW pack the gateway boots silently with 47 parts and no sex/orgasm handler', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: false });
  const gateway = await startBody(t, { manifestPath });

  const parts = Object.keys(gateway.getState().parts).sort();
  assert.equal(parts.length, 47, 'the no-pack mode boots only the main manifest');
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
  assert.equal(result.summary, '身子平静松弛，没有明显的躁动或悸动。');
});

test('installing the pack next to the manifest loads the two NSFW parts', async (t) => {
  const { manifestPath } = makeManifestDir(t, { manifestPath: rootManifestPath, includeNsfwPack: true });
  const gateway = await startBody(t, { manifestPath, defaultNsfw: true, parts: { sexualResponse: arousalState(80) } });

  const parts = Object.keys(gateway.getState().parts).sort();
  assert.equal(parts.length, 49);
  assert.ok(parts.includes('sexualResponse'), 'sexualResponse must load with the pack');
  assert.ok(parts.includes('sexualDesire'), 'sexualDesire must load with the pack');

  const capabilities = gateway.getCapabilities();
  assert.deepEqual(capabilities.sex, ['physicalActivity', 'sexualResponse']);
  assert.deepEqual(capabilities.orgasm, ['sexualResponse']);

  // 开关开：orgasm 在种子唤起 80 上释放（fixture：lastOrgasmAtSimMin 前移、进入 orgasm 相位；
  // 真实余韵衰减曲线由包仓的器官本体测试覆盖）。sex 动作照常入队并被模块消费
  // （fixture：excitement 相位 + remainingSexMin/sexIntensity）。同一存档的多次挂载按序排空交接。
  assert.equal(gateway.submitAction({ id: 'pack-orgasm-80', type: 'orgasm' }).statusCode, 202);
  await gateway.tick();
  const afterOrgasm = gateway.getState().parts;
  assert.equal(afterOrgasm.sexualResponse.lastOrgasmAtSimMin, 1);
  assert.equal(afterOrgasm.sexualResponse.phase, 'orgasm');
  await gateway.stop();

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
});

test('female and male manifests follow the same DLC split: 50/49 alone, 52/51 with the pack', async (t) => {
  for (const [manifestPath, aloneCount, packedCount] of [
    [femaleManifestPath, 50, 52],
    [maleManifestPath, 49, 51],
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
