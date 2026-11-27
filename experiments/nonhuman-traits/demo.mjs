import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../../gateway.js';
import { createBodyTools } from '../../tools.js';
import { checkpoint } from '../../test-support/harness.mjs';

const { commonScripts, traits, presets } = JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8'));
const tmpRoot = '/tmp/dsh-body';

async function withBody(name, run) {
  const preset = presets[name];
  mkdirSync(tmpRoot, { recursive: true });
  const dir = mkdtempSync(join(tmpRoot, 'nonhuman-traits.'));
  let gateway;
  try {
    const manifestPath = join(dir, 'body-modules.json');
    const statePath = join(dir, 'body-state.json');
    const scripts = [...preset.traits.map((trait) => traits[trait]), ...commonScripts]
      .map((path) => relative(dir, fileURLToPath(new URL(path, import.meta.url))));
    writeFileSync(manifestPath, JSON.stringify({ scripts, catchUpMinutes: 0 }));
    writeFileSync(statePath, JSON.stringify({
      ...checkpoint({ wallTimeMs: 0 }), parameters: preset.parameters ?? {}, nsfw: false,
    }));

    let nowMs = 0;
    gateway = startGateway({
      manifestPath, statePath, legacyStatePath: null, port: 0, requireBinding: true,
      autoTick: false, heartbeatIntervalMs: 60_000, now: () => nowMs,
    });
    await gateway.ready;
    const tools = createBodyTools(gateway);
    const exec = { agent: { session: { id: `nonhuman-demo-${name}` } } };
    assert.equal((await tools.body_bind.execute({ action: 'bind' }, exec)).bound, true);
    const capabilities = gateway.getCapabilities();
    const types = tools.body_act.parameters.properties.type.enum;
    assert.ok(Object.keys(capabilities).every((type) => types.includes(type)));

    let sequence = 0;
    const act = (input, callId = `step-${++sequence}`) => tools.body_act.execute(input, { ...exec, callId });
    const parts = () => gateway.getState().parts;
    const feel = () => tools.body_state.execute({}, exec);
    const feeling = async (area) => (await feel()).feelings.find((entry) => entry.area === area)?.feeling ?? null;
    const tick = async (rounds = 1) => {
      for (let i = 0; i < rounds; i += 1) {
        nowMs += 60_000;
        const result = await gateway.tick();
        assert.ok(result.ran && !result.failed, `${name}: Gateway 心跳未提交`);
        assert.equal(gateway.getState().simulatedSeconds, nowMs / 1000);
      }
    };
    const apply = async (input, callId) => {
      const result = await act(input, callId);
      assert.equal(result.statusCode, 202, JSON.stringify(result.receipt));
      await tick();
      assert.equal(gateway.getReceipt(result.receipt.id).status, 'applied');
    };
    return await run({ gateway, capabilities, parts, act, apply, tick, feel, feeling });
  } finally {
    try {
      await gateway?.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

async function flukeTrial(medium) {
  return withBody('whale', async ({ apply, parts, feeling, tick }) => {
    await apply({ type: 'set_medium', medium });
    await apply({ type: 'tail_stroke', intensity: 0.8 });
    const stroke = parts().whaleTail;
    const text = await feeling('whaleTail');
    await tick();
    assert.ok(parts().whaleTail.effortMm < stroke.effortMm);
    return { ...stroke, text };
  });
}

async function demoWhale() {
  const land = await flukeTrial('land');
  const water = await flukeTrial('water');
  assert.ok(water.thrustIndex > land.thrustIndex && land.thrustIndex === 0);
  assert.ok(water.effortMm > 0 && land.effortMm > 0);
  assert.match(land.text, /借不上力/);
  assert.match(water.text, /推开水流/);
  console.log(`[结果] 鲸尾｜同一摆尾的推进代理：干地 ${land.thrustIndex} / 水中 ${water.thrustIndex}；两边都累，停摆回落。`);
  console.log(`  陆：${land.text} 水：${water.text}`);
}

async function demoAppendages(name) {
  await withBody(name, async ({ gateway, capabilities, apply, parts, feeling, tick }) => {
    assert.deepEqual(capabilities.flap_wings, ['dragonWings']);
    await apply({ type: 'flap_wings', intensity: 1 });
    const strained = parts().dragonWings.fatigueMm;
    const wingText = await feeling('dragonWings');
    assert.match(wingText, /酸胀/);
    await tick(2);
    assert.ok(parts().interoception.sensations['dragonWings.strain'].intensityMm >= 65);
    const notification = gateway.getNotifications().find((item) => item.mode === 'context' && item.text.includes(wingText));
    assert.ok(notification && !/[\d０-９]/u.test(notification.text), '收不到纯定性翼部通知');

    const beforeRest = parts().dragonWings.fatigueMm;
    await tick();
    const unfolded = parts().dragonWings.fatigueMm;
    await apply({ type: 'fold_wings' });
    const folded = parts().dragonWings;
    assert.ok(folded.folded && beforeRest - unfolded > 0 && unfolded - folded.fatigueMm > beforeRest - unfolded);

    const turn = { type: 'turn_body', direction: 'left', intensity: 0.8 };
    await apply(turn);
    const loose = parts().dragonTail;
    assert.match(await feeling('dragonTail'), /身形晃/);
    await apply({ ...turn, braceTail: true });
    const braced = parts().dragonTail;
    assert.ok(loose.turnIndex < braced.turnIndex && braced.turnIndex < 0);
    assert.ok(loose.sensations.sway.intensityMm > braced.sensations.sway.intensityMm);
    assert.equal(await feeling('dragonTail'), null);
    console.log(`[结果] ${name} 翼/尾｜翼动负担 ${strained}，收翼后 ${folded.fatigueMm}（下降更快）；支尾后同向转幅和晃动都变小。`);
    console.log(`  Gateway context 通知：${notification.text}`);
  });
}

async function thermalTrial(name, closed) {
  return withBody(name, async ({ apply, tick, parts, feeling }) => {
    await apply({ type: 'set_scale_cover', closed });
    const start = parts().fantasyThermal;
    assert.equal(start.coreTemperatureC, name === 'dragon' ? 32 : 37);
    assert.equal(await feeling('fantasyThermal'), null);
    assert.equal(parts().interoception.coldMm, 0);
    assert.equal(Object.hasOwn(parts(), 'thermoregulation'), false);

    await apply({ type: 'set_ambient', temperatureC: start.baselineC - 16 });
    await tick(3);
    const coldC = parts().fantasyThermal.coreTemperatureC;
    assert.match(await feeling('fantasyThermal'), /发冷|凉得/);
    assert.equal(parts().interoception.coldMm, 0, '人体固定读数不消费实验温度');
    await apply({ type: 'set_ambient', temperatureC: start.baselineC + 10 });
    await tick(13);
    const warmC = parts().fantasyThermal.coreTemperatureC;
    const warmText = await feeling('fantasyThermal');
    assert.match(warmText, /发热|热得/);
    assert.ok(coldC < start.baselineC && warmC > start.baselineC);
    return { baselineC: start.baselineC, coldC, warmC, warmText };
  });
}

async function demoDragon(name) {
  await demoAppendages(name);
  const covered = await thermalTrial(name, true);
  const exposed = await thermalTrial(name, false);
  assert.ok(covered.coldC > exposed.coldC && covered.warmC < exposed.warmC);
  console.log(`[结果] ${name} 温控｜自身 ${covered.baselineC}°C 无冷感；同一冷热场景的模拟核心温度（贴鳞 / 开鳞）：冷 ${covered.coldC.toFixed(2)} / ${exposed.coldC.toFixed(2)}°C，暖 ${covered.warmC.toFixed(2)} / ${exposed.warmC.toFixed(2)}°C。`);
  console.log(`  贴鳞暖场体感：${covered.warmText}`);
}

async function demoEssence(name, type, otherType) {
  await withBody(name, async ({ capabilities, act, apply, parts, feeling, tick }) => {
    const reserve = () => parts().essenceReserve;
    assert.deepEqual(capabilities[type], ['essenceReserve']);
    assert.equal((await act({ type: otherType, units: 12 })).statusCode, 400);
    await tick();
    assert.equal(reserve().reserveUnits, 0);
    assert.equal(reserve().usedUnits, 0);
    assert.ok(await feeling('essenceReserve'));

    const portion = { type, units: 8 };
    const queued = await act(portion, 'same-portion');
    assert.equal(queued.statusCode, 202);
    assert.equal(reserve().reserveUnits, 0);
    await tick();
    assert.equal(reserve().reserveUnits, 8);
    const replay = await act(portion, 'same-portion');
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.receipt.id, queued.receipt.id);
    assert.equal(replay.receipt.status, 'applied');
    await tick();
    assert.equal(reserve().reserveUnits, 5, '重放不入账，只有维持消耗');
    assert.equal((await act({ ...portion, units: 9 }, 'same-portion')).statusCode, 409);

    await apply({ type, units: 20 });
    assert.equal(reserve().reserveUnits, 12, '补给溢出只填到上限');
    assert.equal(await feeling('essenceReserve'), null);
    for (let i = 0; i < 5; i += 1) {
      await tick();
      assert.ok(reserve().reserveUnits >= 0 && reserve().reserveUnits <= 12);
    }
    assert.equal(reserve().reserveUnits, 0);
    assert.equal(reserve().usedUnits, 0);
    const emptyText = await feeling('essenceReserve');
    assert.ok(emptyText && !/[\d０-９]/u.test(emptyText));
    console.log(`[结果] ${name}｜错配拒绝；入账 8，重放只消耗到 5，过量封顶 12，断供降到 0 而不透支（虚构单位）。`);
    console.log(`  断供体感：${emptyText}`);
  });
}

async function play(name, steps) {
  if (steps.length > 16) throw new Error('一次最多传入十六步 JSON');
  await withBody(name, async ({ gateway, capabilities, act, parts, tick, feel }) => {
    for (const step of steps.map((entry) => JSON.parse(entry))) {
      if (Object.hasOwn(capabilities, step?.type)) {
        const result = await act(step);
        let status = result.receipt.status ?? result.receipt.error;
        if (result.statusCode === 202) {
          await tick();
          status += ` → ${gateway.getReceipt(result.receipt.id).status}`;
        }
        console.log(`[动作回执] ${step.type}: ${result.statusCode} ${status}`);
      } else if (!step?.type && Number.isInteger(step?.ticks) && step.ticks >= 1 && step.ticks <= 30) {
        await tick(step.ticks);
      } else {
        throw new Error(`可用动作：${Object.keys(capabilities).join(', ')}，或传入 {"ticks":1} 到 {"ticks":30}`);
      }
      const { interoception, brainNotify, ...traitParts } = parts();
      const custom = (await feel()).feelings.filter(({ area }) => Object.hasOwn(traitParts, area));
      console.log('[设计代理状态]', JSON.stringify(traitParts));
      console.log('[Gateway 扩展体感]', custom.map(({ feeling: text }) => text).join(' ') || '没有明显的扩展体感。');
    }
  });
}

const dream = 'offer_dream_resonance';
const crimson = 'offer_crimson_ration';
const demonstrations = {
  whale: demoWhale,
  dragon: () => demoDragon('dragon'),
  'dragon-37': () => demoDragon('dragon-37'),
  succubus: () => demoEssence('succubus', dream, crimson),
  vampire: () => demoEssence('vampire', crimson, dream),
};
const [name, ...steps] = process.argv.slice(2);
console.log('[设定] 独立可丢弃试验；新增数值一律 design，不是实测或临床值。');
if (name === undefined) {
  for (const demo of Object.values(demonstrations)) await demo();
} else {
  if (!Object.hasOwn(presets, name)) throw new Error(`可选预设：${Object.keys(presets).join(', ')}`);
  if (steps.length) await play(name, steps);
  else await demonstrations[name]();
}
console.log('[未验证] 整身非人生理、飞行/游泳力学、DSH 宿主通知投递及人体/动物量级。');
