import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpoint, launch, nsfwPackPresent } from '../test-support/harness.mjs';
import { counterSource } from '../test-support/models.mjs';
import {
  NSFW_SEXUAL_ACTION_TYPES,
  NSFW_LACTATION_ACTION_TYPES,
  assertNsfwCategoriesAligned,
} from '../action-translator.js';
import {
  aggregateNsfwActions,
  normalizeNsfwActionCategories,
} from '../gateway/actions.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function dlcSource({ id, actionTypes, nsfwActionCategories }) {
  return `
export const id = ${JSON.stringify(id)};
export const actionTypes = ${JSON.stringify(actionTypes)};
${nsfwActionCategories === undefined ? '' : `export const nsfwActionCategories = ${JSON.stringify(nsfwActionCategories)};`}
export const initialState = { applied: [] };
export const fields = {};
export function heartbeat(io) {
  const prev = io.read(${JSON.stringify(id)}) ?? { applied: [] };
  io.write({ applied: [...prev.applied, ...io.actions.map((action) => action.id)] });
}
`;
}

async function launchWithModules(t, { modules, seedExtras = {}, gatewayOptions = {} } = {}) {
  const app = await launch(t, {
    modules,
    seed: { ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }), ...seedExtras },
    gatewayOptions: { defaultNsfw: false, ...gatewayOptions },
  });
  return app;
}

test('module nsfwActionCategories metadata aggregates into the gateway categories', async (t) => {
  const app = await launchWithModules(t, {
    modules: {
      'response.mjs': dlcSource({
        id: 'sexualResponseDlc',
        actionTypes: ['sex'],
        nsfwActionCategories: { nsfwSexual: ['sex'] },
      }),
      'milk.mjs': dlcSource({
        id: 'mammaryGlandsDlc',
        actionTypes: ['breastfeed'],
        nsfwActionCategories: { nsfwLactation: ['breastfeed'] },
      }),
    },
  });

  // 门控集合 = 内置基线 ∪ 模块声明：这里除基线外新声明了 sex 与 breastfeed。
  assert.deepEqual(app.gateway.getNsfwActionCategories(), {
    nsfwSexual: ['orgasm', 'sex'],
    nsfwLactation: ['breastfeed', 'express_milk'],
  });
});

test('actions without a nsfw declaration stay ungated and declared ones are gated', async (t) => {
  const app = await launchWithModules(t, {
    modules: {
      'custom.mjs': dlcSource({
        id: 'customOrgan',
        actionTypes: ['custom_purr', 'nsfw_new_action'],
        nsfwActionCategories: { nsfwSexual: ['nsfw_new_action'] },
      }),
    },
  });

  const purr = await app.post('/actions', { id: 'a-purr', type: 'custom_purr' });
  assert.equal(purr.status, 202, 'undeclared custom action stays ungated');

  const gated = await app.post('/actions', { id: 'a-new', type: 'nsfw_new_action' });
  assert.equal(gated.status, 403);
  const body = await gated.json();
  assert.equal(body.nsfwSexual, false);
  assert.match(body.error, /is disabled when nsfwSexual is false/);

  const capabilities = await (await app.get('/capabilities')).json();
  assert.deepEqual(capabilities.custom_purr, ['customOrgan']);
  assert.equal(Object.hasOwn(capabilities, 'nsfw_new_action'), false);
});

test('a DLC module can add a gated action without touching the main repo code', async (t) => {
  const app = await launchWithModules(t, {
    modules: {
      'dlc.mjs': dlcSource({
        id: 'fantasyOrgan',
        actionTypes: ['fold_wings'],
        nsfwActionCategories: { nsfwSexual: ['fold_wings'] },
      }),
    },
  });

  const capabilities = await (await app.get('/capabilities')).json();
  assert.equal(Object.hasOwn(capabilities, 'fold_wings'), false);

  const blocked = await app.post('/actions', { id: 'a-fold', type: 'fold_wings' });
  assert.equal(blocked.status, 403);

  const enabled = await launchWithModules(t, {
    modules: {
      'dlc.mjs': dlcSource({
        id: 'fantasyOrgan',
        actionTypes: ['fold_wings'],
        nsfwActionCategories: { nsfwSexual: ['fold_wings'] },
      }),
    },
    seedExtras: { nsfwSexual: true },
  });
  const allowed = await enabled.post('/actions', { id: 'a-fold', type: 'fold_wings' });
  assert.equal(allowed.status, 202);
  const enabledCapabilities = await (await enabled.get('/capabilities')).json();
  assert.deepEqual(enabledCapabilities.fold_wings, ['fantasyOrgan']);
});

test('per-category dual switches keep gating declared DLC actions independently', async (t) => {
  const modules = {
    'dlc.mjs': dlcSource({
      id: 'duoOrgan',
      actionTypes: ['sexy_things', 'milk_things'],
      nsfwActionCategories: { nsfwSexual: ['sexy_things'], nsfwLactation: ['milk_things'] },
    }),
  };

  const app = await launchWithModules(t, {
    modules,
    seedExtras: { nsfw: false, nsfwSexual: true },
  });
  const sexy = await app.post('/actions', { id: 'a-sexy', type: 'sexy_things' });
  assert.equal(sexy.status, 202);
  const milk = await app.post('/actions', { id: 'a-milk', type: 'milk_things' });
  assert.equal(milk.status, 403);
  assert.equal((await milk.json()).nsfwLactation, false);
});

test('describe validates nsfwActionCategories: unknown category and undeclared action types fail the module', async (t) => {
  const badCategory = await launch(t, {
    modules: {
      'bad.mjs': dlcSource({
        id: 'badOrgan',
        actionTypes: ['custom_move'],
        nsfwActionCategories: { nsfwStyle: ['custom_move'] },
      }),
    },
    expectReadyReject: true,
  });
  assert.match(String(badCategory.readyError), /unknown category "nsfwStyle"/);

  const undeclaredAction = await launch(t, {
    modules: {
      'bad.mjs': dlcSource({
        id: 'badOrgan',
        actionTypes: ['custom_move'],
        nsfwActionCategories: { nsfwSexual: ['not_in_actionTypes'] },
      }),
    },
    expectReadyReject: true,
  });
  assert.match(String(undeclaredAction.readyError), /lists actions not in its actionTypes/);

  const nonArray = await launch(t, {
    modules: {
      'bad.mjs': dlcSource({
        id: 'badOrgan',
        actionTypes: ['custom_move'],
        nsfwActionCategories: { nsfwSexual: 'custom_move' },
      }),
    },
    expectReadyReject: true,
  });
  assert.match(String(nonArray.readyError), /must be a nonempty array/);
});

test('builtin module declarations mirror the static translator exports and the actions.js baseline', async (t) => {
  const { readManifest } = await import('../gateway/config.js');
  const manifest = readManifest(join(root, 'body-modules.female.json'));
  const modules = [];
  for (const { url } of manifest.scripts) {
    const script = await import(url);
    if (script.nsfwActionCategories !== undefined) {
      modules.push({ id: script.id, nsfwActionCategories: script.nsfwActionCategories });
    }
  }

  // M55 物理切换：裸主仓只含 mammaryGlands（nsfwLactation），此时用最小 fixture 补齐
  // sexualResponse 验证聚合基线；若已挂载 NSFW 包，则直接校验真实装载的 sexualResponse 声明。
  const packMounted = nsfwPackPresent();
  assert.deepEqual(
    modules.map(({ id }) => id).sort(),
    packMounted ? ['mammaryGlands', 'sexualResponse'] : ['mammaryGlands'],
  );
  const aggregated = aggregateNsfwActions(packMounted
    ? modules
    : [...modules, { id: 'sexualResponse', nsfwActionCategories: { nsfwSexual: ['sex', 'orgasm'] } }]);
  assert.deepEqual([...aggregated.nsfwSexual].sort(), [...NSFW_SEXUAL_ACTION_TYPES].sort());
  assert.deepEqual([...aggregated.nsfwLactation].sort(), [...NSFW_LACTATION_ACTION_TYPES].sort());
  assertNsfwCategoriesAligned({
    nsfwSexual: [...aggregated.nsfwSexual],
    nsfwLactation: [...aggregated.nsfwLactation],
  });
});

test('assertNsfwCategoriesAligned treats module declarations as the source of truth', async (t) => {
  assertNsfwCategoriesAligned(null);
  assertNsfwCategoriesAligned(undefined);
  assertNsfwCategoriesAligned({
    nsfwSexual: ['sex', 'orgasm'],
    nsfwLactation: ['express_milk', 'breastfeed'],
  });

  assert.throws(
    () => assertNsfwCategoriesAligned({ nsfwSexual: ['sex', 'orgasm', 'new_action'], nsfwLactation: ['breastfeed'] }),
    /Module nsfwActionCategories disagree with the static action-translator exports \(module declarations win\).*nsfwSexual: module metadata \["new_action","orgasm","sex"\] != static export \["orgasm","sex"\]/,
  );
});

test('normalizeNsfwActionCategories rejects invalid metadata shapes', () => {
  assert.deepEqual(normalizeNsfwActionCategories(undefined, 'm'), {});
  assert.deepEqual(normalizeNsfwActionCategories({ nsfwSexual: ['a'] }, 'm'), { nsfwSexual: ['a'] });
  assert.throws(() => normalizeNsfwActionCategories('sexual', 'm'), /must be an object/);
  assert.throws(() => normalizeNsfwActionCategories({ nsfwOther: ['a'] }, 'm'), /unknown category "nsfwOther"/);
  assert.throws(() => normalizeNsfwActionCategories({ nsfwSexual: [] }, 'm'), /must be a nonempty array/);
  assert.throws(() => normalizeNsfwActionCategories({ nsfwSexual: ['a', ''] }, 'm'), /must be a nonempty array/);
  assert.throws(() => normalizeNsfwActionCategories({ nsfwSexual: ['a'.repeat(65)] }, 'm'), /at most 64 characters/);
});

test('metadata-free counter module keeps the legacy hardcoded gating matrix behaviour', async (t) => {
  const modules = { 'counter.mjs': counterSource({ actionTypes: ['eat', 'sex', 'orgasm', 'express_milk', 'breastfeed'] }) };
  const baseSeed = { ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }) };

  const scenarios = [
    [{ nsfw: true }, { sex: 202, express_milk: 202 }],
    [{ nsfw: false }, { sex: 403, express_milk: 403 }],
    [{}, { sex: 403, express_milk: 403 }],
    [{ nsfw: false, nsfwSexual: true }, { sex: 202, express_milk: 403 }],
    [{ nsfw: false, nsfwLactation: true }, { sex: 403, express_milk: 202 }],
    [{ nsfw: true, nsfwSexual: false }, { sex: 403, express_milk: 202 }],
  ];

  for (const [extras, expected] of scenarios) {
    const app = await launchWithModules(t, { modules, seedExtras: extras });
    for (const [type, expectedStatus] of Object.entries(expected)) {
      const response = await app.post('/actions', { id: `a-${type}`, type });
      assert.equal(response.status, expectedStatus, `${JSON.stringify(extras)} -> ${type}`);
    }
    const capabilities = await (await app.get('/capabilities')).json();
    assert.equal(Object.hasOwn(capabilities, 'sex'), expected.sex === 202);
    assert.equal(Object.hasOwn(capabilities, 'express_milk'), expected.express_milk === 202);
  }
});

test('builtin modules: declared metadata reproduces the M46 matrix on the real female manifest', async (t) => {
  const { startGateway } = await import('../gateway.js');
  const { makeTempDir } = await import('../test-support/harness.mjs');
  const baseSeed = { ...checkpoint({ wallTimeMs: 0, simulatedSeconds: 0, parts: {} }) };
  // M55 物理切换：裸主仓 female 清单不含 sexual-response（sex/orgasm 走 403 unavailable）；
  // 挂载 NSFW 包后与 M46 矩阵一致（nsfw / nsfwSexual 打开时 202，关闭时 403 disabled）。
  const packMounted = nsfwPackPresent();
  const scenarios = packMounted
    ? [
      [{ nsfw: true }, { sex: 202, orgasm: 202, express_milk: 202, breastfeed: 202 }],
      [{ nsfw: false }, { sex: 403, orgasm: 403, express_milk: 403, breastfeed: 403 }],
      [{ nsfw: false, nsfwSexual: true }, { sex: 202, orgasm: 202, express_milk: 403, breastfeed: 403 }],
      [{ nsfw: false, nsfwLactation: true }, { sex: 403, orgasm: 403, express_milk: 202, breastfeed: 202 }],
    ]
    : [
      [{ nsfw: true }, { sex: 403, orgasm: 403, express_milk: 202, breastfeed: 202, sexReason: 'unavailable' }],
      [{ nsfw: false }, { sex: 403, orgasm: 403, express_milk: 403, breastfeed: 403, sexReason: 'unavailable' }],
      [{ nsfw: false, nsfwSexual: true }, { sex: 403, orgasm: 403, express_milk: 403, breastfeed: 403, sexReason: 'unavailable' }],
      [{ nsfw: false, nsfwLactation: true }, { sex: 403, orgasm: 403, express_milk: 202, breastfeed: 202, sexReason: 'unavailable' }],
    ];

  for (const [extras, expected] of scenarios) {
    const dir = makeTempDir();
    const statePath = join(dir, 'body-state.json');
    const { writeFileSync, rmSync } = await import('node:fs');
    writeFileSync(statePath, JSON.stringify({ ...baseSeed, ...extras }));
    const gateway = startGateway({
      manifestPath: join(root, 'body-modules.female.json'),
      statePath,
      port: 0,
      autoTick: false,
      now: () => 0,
      defaultNsfw: false,
    });
    t.after(async () => {
      await gateway.stop();
      rmSync(dir, { recursive: true, force: true });
    });
    await gateway.ready;

    for (const [type, expectedStatus] of Object.entries(expected).filter(([type]) => type !== 'sexReason')) {
      const receipt = gateway.submitAction({ id: `a-${type}`, type });
      assert.equal(receipt.statusCode, expectedStatus, `${JSON.stringify(extras)} -> ${type}`);
      if (expectedStatus === 403 && !packMounted && (type === 'sex' || type === 'orgasm')) {
        // 裸主仓：性动作一律「未装载」（模块在 NSFW 包里），与开关取值无关。
        assert.equal(receipt.body.nsfwModuleLoaded, false, `${JSON.stringify(extras)} -> ${type} body`);
        assert.match(receipt.body.error, /is unavailable because its module is not loaded/);
      } else if (expectedStatus === 403) {
        const expectedKey = type === 'sex' || type === 'orgasm' ? 'nsfwSexual' : 'nsfwLactation';
        assert.equal(receipt.body[expectedKey], false, `${JSON.stringify(extras)} -> ${type} body`);
        assert.match(receipt.body.error, new RegExp(`is disabled when ${expectedKey} is false`));
      }
    }
    const capabilities = gateway.getCapabilities();
    const expect = {
      sex: expected.sex === 202,
      orgasm: expected.orgasm === 202,
      express_milk: expected.express_milk === 202,
      breastfeed: expected.breastfeed === 202,
    };
    for (const [type, listed] of Object.entries(expect)) {
      assert.equal(Object.hasOwn(capabilities, type), listed, `${JSON.stringify(extras)} -> capabilities ${type}`);
    }
  }
});
