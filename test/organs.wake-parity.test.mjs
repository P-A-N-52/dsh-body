// 睡眠唤醒判据在 brain/wake-evaluation.ts（sleep/autonomic/reward/notify/hypothalamusEndocrine 共用）
// 与 heart/heart.ts（独立副本，不 import 共享模块）之间的一致性钉桩（dsh-iax，M7）。
// 本文件用真实模块对照钉住：双方共用的主动唤醒动作集合、危机阈值精确边界、严格
// startle 语义与同轮心率交感下限，并**显式记录且锁定两处已知分歧**（两侧语义均保留，
// 按 dsh-iax 选项 b 不对齐）：
//   分歧 1（urgent 扩展感受）：wake-evaluation 只要 `urgent: true` 且强度有限即视为紧急
//     （不看强度大小）；heart 另要求 `intensityMm >= 65` 才算危机。
//   分歧 2（NSFW 可见性）：wake-evaluation 经 readExtensibleSensation 按 NSFW 开关过滤
//     `nsfw: true` 的扩展感受；heart 不做可见性过滤，任何 urgent 高强度扩展感受都算危机。
//   分歧 3（同轮时序）：动作唤醒（action/speech）与惊醒（startle）两侧同轮一致；但
//     natural / important 唤醒 heart 不参与判据、本轮仍按轮初睡眠快照计算心率，
//     心率回升滞后一轮。这是轮初快照架构下的既有语义，不是缺陷。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACTIVE_WAKING_ACTION_TYPES,
  DYSPNEA_CRISIS_MM,
  SEVERE_HYPOTENSION_SBP_MMHG,
  evaluateSleepWakeSignals,
  settleSleepRound,
} from '../organs/human-organs/brain/wake-evaluation.ts';
import { heartbeat as heartHeartbeat } from '../organs/human-organs/heart/heart.ts';
import { heartbeat as sleepHeartbeat } from '../organs/human-organs/brain/sleep.ts';
import {
  getNsfwLactationSetting,
  getNsfwSexualSetting,
  setWorkerParameterConfig,
} from '../lib/parameters.js';

// 数值锚点（与 heart.parameters.json / sleep.parameters.json / notify.parameters.json 当前值对应）：
// resting 70 bpm、deep 底盘 0.78、惊醒交感下限 85 mm、sympatheticDriveGain 0.012/mm。
const DEEP_SLEEP_HR = 70 * 0.78; // 54.6：深睡、无危机、无动作时的心率
const AWAKE_BASE_HR = 70; // 清醒底盘（本轮脱离睡眠即按清醒下限 70 计算）
const STARTLE_HR = 70 * (1 + 0.012 * 85); // 141.4：惊醒同轮交感下限 85 mm 对应心率

const DEEP_SLEEPER = { sleeping: true, sleepStage: 'deep' };

function wakeIo(parts, actions) {
  return { read: (partId) => parts[partId], actions };
}

function evalSignals(parts, actions = [], sleepStage = 'deep', nsfw = true) {
  return evaluateSleepWakeSignals(wakeIo(parts, actions), {
    sleepStage,
    nsfwSexualEnabled: nsfw,
    nsfwLactationEnabled: nsfw,
  });
}

// 不传显式 NSFW 选项，让评估回退到 worker 配置（getNsfwSexualSetting()/getNsfwLactationSetting()），
// 与线上模块（sleep/autonomic/reward/notify/hypothalamusEndocrine）的运行路径一致。
function evalSignalsWithDefaults(parts, actions = [], sleepStage = 'deep') {
  return evaluateSleepWakeSignals(wakeIo(parts, actions), { sleepStage });
}

function settle(parts, actions = [], options = {}) {
  return settleSleepRound(wakeIo(parts, actions), {
    prevSleeping: true,
    sleepStage: 'deep',
    sleepPressureMm: 60,
    sleepDurationMin: 30,
    pinealMelatoninRelative: 1.8,
    hasPineal: true,
    dtMin: 1,
    ...options,
  });
}

function runHeart(parts = {}, actions = [], dt = 60) {
  // 与 Gateway 真实节拍一致透传 dt（60 秒一轮，gateway/config.js、simulation.js）；
  // heart.heartbeat 当前不消费 io.dt（心率/搏出量是按轮结算的速率读数，非积分量），
  // 但两轮链条必须与 sleep.ts 的时间步一致，防止未来 heart 引入 dt 语义后测试失真。
  let written;
  heartHeartbeat({
    read: (partId) => parts[partId],
    actions,
    dt,
    write: (next) => { written = next; },
  });
  return written;
}

function runSleep(state, parts = {}, actions = [], dt = 60) {
  let written;
  sleepHeartbeat({
    read: (partId) => (partId === 'sleep' ? state : parts[partId]),
    actions,
    dt,
    write: (next) => { written = next; },
  });
  return written;
}

// 深睡中无交感驱动的心率探针：心率 54.6 表示 heart 判定“本轮仍在睡”，
// 70 表示“本轮按清醒”（非惊醒唤醒），141.4 表示“本轮惊醒”（交感下限 85 同轮生效）。
function heartRound(parts = {}, actions = []) {
  return runHeart({
    sleep: DEEP_SLEEPER,
    autonomic: { sympatheticMm: 0 },
    ...parts,
  }, actions).heartRatePerMin;
}

test('shared active waking action set: identical membership and identical behavioral wake intent', async () => {
  assert.deepEqual([...ACTIVE_WAKING_ACTION_TYPES].sort(), [
    'breastfeed', 'defecate', 'drink', 'eat', 'exercise', 'express_milk', 'orgasm', 'sex', 'urinate',
  ]);

  // 负例覆盖现有已注册动作全集：从三份主清单动态枚举各脚本声明的 actionTypes
  // （orgasm 来自 NSFW 内容仓的 sexual-response，属九项正例；inject_fluid 由可选
  // 注水变体 water.injection.ts / glucose.injection.ts 声明——三份主清单不加载这对
  // 脚本，但同轮动作集合契约与加载哪种变体无关，单独补上）。凡今后新增注册动作都会
  // 自动进入负例或暴露为正例缺口，heart 单侧把既有动作加入 ACTIVE_WAKING_ACTIONS
  // 会立刻失败。
  const registered = new Set(['inject_fluid']);
  for (const manifestFile of ['body-modules.json', 'body-modules.female.json', 'body-modules.male.json']) {
    const manifest = JSON.parse(readFileSync(new URL(`../${manifestFile}`, import.meta.url), 'utf8'));
    for (const script of manifest.scripts) {
      const mod = await import(`../${script.replace(/^\.\//, '')}`);
      for (const type of mod.actionTypes ?? []) registered.add(type);
    }
  }
  for (const expectedNegative of ['remove_layer', 'wardrobe', 'set_environment', 'inject_fluid', 'stop_exercise']) {
    assert.ok(registered.has(expectedNegative), `${expectedNegative} must be registered (test harness assumption)`);
  }
  const wakeIntents = new Set(['wake_up', ...ACTIVE_WAKING_ACTION_TYPES]);
  const negativeTypes = [...registered].filter((type) => !wakeIntents.has(type));
  assert.ok(negativeTypes.length >= 4, 'the registered action inventory must yield real negative probes');

  const probeTypes = [
    ...ACTIVE_WAKING_ACTION_TYPES,
    'wake_up',
    'sleep',
    ...negativeTypes,
    'some_future_action',
  ];
  for (const type of probeTypes) {
    const signals = evalSignals({}, [{ type }]);
    const settled = settle({}, [{ type }]);
    const hr = heartRound({}, [{ type }]);
    if (type === 'wake_up' || ACTIVE_WAKING_ACTION_TYPES.has(type)) {
      assert.equal(signals.endsWithWakeAction, true, `${type}: wake-evaluation ends with wake`);
      assert.equal(settled.sleeping, false, `${type}: sleep settles awake`);
      assert.equal(settled.wakeEvent, 'action', `${type}: action wake event`);
      assert.equal(hr, AWAKE_BASE_HR, `${type}: heart follows the same wake intent same round`);
    } else {
      assert.equal(signals.endsWithWakeAction, false, `${type}: no wake intent`);
      assert.equal(signals.hasActiveWakingAction, false, `${type}: not an active waking action`);
      assert.equal(settled.sleeping, true, `${type}: sleep continues`);
      assert.equal(settled.wakeEvent, 'none', `${type}: no wake event`);
      assert.equal(hr, DEEP_SLEEP_HR, `${type}: heart stays on the deep-sleep baseline`);
    }
  }

  // wake_up 不属于 ACTIVE_WAKING_ACTION_TYPES，但两侧对它的结局完全相同；
  // reason: 'speech' 只改变 wakeEvent 文案标记，两侧睡眠结局与心率一致。
  assert.equal(ACTIVE_WAKING_ACTION_TYPES.has('wake_up'), false);
  const speechSignals = evalSignals({}, [{ type: 'wake_up', reason: 'speech' }]);
  assert.equal(speechSignals.wakeUpReason, 'speech');
  assert.equal(speechSignals.endsWithWakeAction, true);
  const plainSignals = evalSignals({}, [{ type: 'wake_up' }]);
  assert.equal(plainSignals.wakeUpReason, 'action');
  assert.equal(settle({}, [{ type: 'wake_up', reason: 'speech' }]).wakeEvent, 'speech');
  assert.equal(heartRound({}, [{ type: 'wake_up', reason: 'speech' }]), AWAKE_BASE_HR);
});

test('shared ordered same-round intents: last sleep/wake action wins identically on both sides', () => {
  for (const [actions, sleeping, hr] of [
    [[{ type: 'wake_up' }, { type: 'sleep' }], true, DEEP_SLEEP_HR],
    [[{ type: 'eat' }, { type: 'sleep' }], true, DEEP_SLEEP_HR],
    [[{ type: 'sleep' }, { type: 'wake_up' }], false, AWAKE_BASE_HR],
    [[{ type: 'sleep' }, { type: 'eat' }], false, AWAKE_BASE_HR],
  ]) {
    const settled = settle({}, actions);
    assert.equal(settled.sleeping, sleeping, `${actions.map((a) => a.type).join('->')}: settle`);
    assert.equal(heartRound({}, actions), hr, `${actions.map((a) => a.type).join('->')}: heart`);
  }

  // 同轮入睡（轮初清醒 + sleep 动作）两侧同轮生效；heart 对当轮新入睡一律用浅睡底盘 0.86。
  const hrNewSleep = runHeart({
    sleep: { sleeping: false, sleepStage: 'awake' },
    autonomic: { sympatheticMm: 0 },
  }, [{ type: 'sleep' }]).heartRatePerMin;
  assert.equal(hrNewSleep, 70 * 0.86);
  assert.equal(settle({}, [{ type: 'sleep' }], { prevSleeping: false }).sleeping, true);

  // 清醒时携带 startle: true 的 wake_up 两侧都忽略（不惊醒、无交感下限）。
  const awakeStartle = runHeart({
    sleep: { sleeping: false, sleepStage: 'awake' },
    autonomic: { sympatheticMm: 0 },
  }, [{ type: 'wake_up', startle: true }]).heartRatePerMin;
  assert.equal(awakeStartle, AWAKE_BASE_HR);
  const settleAwake = settle({}, [{ type: 'wake_up', startle: true }], { prevSleeping: false });
  assert.equal(settleAwake.wakeEvent, 'none');
});

test('crisis threshold boundaries agree exactly on both sides', () => {
  // 参数锚点：heart.ts 的硬编码危机判据副本必须与 wake-evaluation 读取的参数值一致；
  // 任何一侧调参或改判据都会让本测试显式失败，强制重新对齐或更新分歧记录。
  assert.equal(DYSPNEA_CRISIS_MM, 90);
  assert.equal(SEVERE_HYPOTENSION_SBP_MMHG, 78);
  const notifyParameters = JSON.parse(readFileSync(
    new URL('../organs/human-organs/brain/notify.parameters.json', import.meta.url),
    'utf8',
  ));
  assert.equal(
    notifyParameters.parameters.find((p) => p.id === 'brainNotify.default.strong').value,
    85,
    'hypoglycemia/heat/cold crisis uses brainNotify.default.strong on the wake-evaluation side',
  );

  const cases = [
    // [label, parts, evalCrisisBelow, evalCrisisAt]
    ['dyspnea 89.999/90', (v) => ({ interoception: { dyspneaMm: v } }), 89.999, 90],
    ['hypoglycemia 84.999/85', (v) => ({ interoception: { hypoglycemiaMm: v } }), 84.999, 85],
    ['heat 84.999/85', (v) => ({ interoception: { heatMm: v } }), 84.999, 85],
    ['cold 84.999/85', (v) => ({ interoception: { coldMm: v } }), 84.999, 85],
  ];
  for (const [label, build, below, at] of cases) {
    assert.equal(evalSignals(build(below)).emergencyTriggered, false, `${label} below: eval`);
    assert.equal(evalSignals(build(at)).emergencyTriggered, true, `${label} at: eval`);
    assert.equal(heartRound(build(below)), DEEP_SLEEP_HR, `${label} below: heart`);
    assert.equal(heartRound(build(at)), STARTLE_HR, `${label} at: heart`);
  }

  // 严重低血压是严格小于（< 78），不是 <=。（heart 要求已加载 blood 的血容量为有限数，
  // 探针顺带固定 5000 mL 前负荷。）
  const bloodAt = (systolicMmHg) => ({ blood: { systolicMmHg, bloodVolumeMl: 5000 } });
  assert.equal(evalSignals(bloodAt(78)).emergencyTriggered, false);
  assert.equal(evalSignals(bloodAt(77.999)).emergencyTriggered, true);
  assert.equal(heartRound(bloodAt(78)), DEEP_SLEEP_HR);
  assert.equal(heartRound(bloodAt(77.999)), STARTLE_HR);

  // 非自主漏尿为任意正量边沿（0 与负值不算）。
  assert.equal(evalSignals({ bladder: { involuntaryVoidedMl: 0.5 } }).emergencyTriggered, true);
  assert.equal(evalSignals({ bladder: { involuntaryVoidedMl: 0 } }).emergencyTriggered, false);
  assert.equal(heartRound({ bladder: { involuntaryVoidedMl: 0.5 } }), STARTLE_HR);
  assert.equal(heartRound({ bladder: { involuntaryVoidedMl: 0 } }), DEEP_SLEEP_HR);

  // 非危机重要信号（thirst 92-95 档）不触发任一侧的紧急判据。
  assert.equal(evalSignals({ interoception: { thirst: 96 } }).emergencyTriggered, false);
  assert.equal(heartRound({ interoception: { thirst: 96 } }), DEEP_SLEEP_HR);

  // 两侧紧急判据都不要求睡眠状态；但 heart 的心率惊醒响应（startleThisRound）只在轮初睡眠中生效。
  assert.equal(evalSignals({ interoception: { dyspneaMm: 95 } }, [], 'awake').emergencyTriggered, true);
  const awakeCrisis = runHeart({
    sleep: { sleeping: false, sleepStage: 'awake' },
    autonomic: { sympatheticMm: 0 },
    interoception: { dyspneaMm: 95 },
  }).heartRatePerMin;
  assert.equal(awakeCrisis, AWAKE_BASE_HR, 'crisis while awake: no startle floor, autonomic lag remains');
});

test('strict startle: boolean true only, sleeping-at-round-start only, and ordering bypass on both sides', () => {
  // startle 严格 === true：数字 1、字符串 'true' 都只是普通 wake_up（action 唤醒，无交感下限）。
  for (const payload of [1, 'true']) {
    assert.equal(evalSignals({}, [{ type: 'wake_up', startle: payload }]).explicitStartleRequested, false);
    assert.equal(settle({}, [{ type: 'wake_up', startle: payload }]).wakeEvent, 'action');
    assert.equal(heartRound({}, [{ type: 'wake_up', startle: payload }]), AWAKE_BASE_HR);
  }

  // startle: true 只在 wake_up 上生效；挂在其他动作上两侧都忽略。
  assert.equal(evalSignals({}, [{ type: 'eat', startle: true }]).explicitStartleRequested, false);
  assert.equal(settle({}, [{ type: 'eat', startle: true }]).wakeEvent, 'action');
  assert.equal(heartRound({}, [{ type: 'eat', startle: true }]), AWAKE_BASE_HR);

  // 显式 startle 与生理危机都先于动作循环判定，压过同轮末尾的 sleep 动作（两侧一致）。
  assert.equal(settle({}, [{ type: 'wake_up', startle: true }, { type: 'sleep' }]).wakeEvent, 'startle');
  assert.equal(heartRound({}, [{ type: 'wake_up', startle: true }, { type: 'sleep' }]), STARTLE_HR);
  assert.equal(settle({ interoception: { dyspneaMm: 95 } }, [{ type: 'sleep' }]).wakeEvent, 'startle');
  assert.equal(heartRound({ interoception: { dyspneaMm: 95 } }, [{ type: 'sleep' }]), STARTLE_HR);

  // 普通 wake_up（非 startle）不压过末尾 sleep：两侧都留在睡眠。
  assert.equal(settle({}, [{ type: 'wake_up' }, { type: 'sleep' }]).sleeping, true);
  assert.equal(heartRound({}, [{ type: 'wake_up' }, { type: 'sleep' }]), DEEP_SLEEP_HR);
});

test('same-round heart rate sympathetic floor: startle applies the 85 mm floor immediately', () => {
  // 惊醒同轮心率不再等 autonomic 下一轮拉升：startle 当轮 effectiveSympathetic >= 85 mm，
  // 心率 70×(1+0.012×85) = 141.4、搏出量 70×(1+0.2×1.02) = 84.28，且按清醒下限（70）而非睡眠下限钳制。
  const startled = runHeart({
    sleep: DEEP_SLEEPER,
    autonomic: { sympatheticMm: 0 },
  }, [{ type: 'wake_up', startle: true }]);
  assert.equal(startled.heartRatePerMin, STARTLE_HR);
  assert.equal(startled.strokeVolumeMl, 84.28);
  assert.equal(startled.cardiacOutputMlMin, STARTLE_HR * 84.28);

  // 已高于下限的交感不被压低；低于下限的被抬到 85。
  const symHigh = runHeart({
    sleep: DEEP_SLEEPER,
    autonomic: { sympatheticMm: 90 },
  }, [{ type: 'wake_up', startle: true }]).heartRatePerMin;
  assert.equal(symHigh, 70 * (1 + 0.012 * 90));
  const symLow = runHeart({
    sleep: DEEP_SLEEPER,
    autonomic: { sympatheticMm: 84 },
  }, [{ type: 'wake_up', startle: true }]).heartRatePerMin;
  assert.equal(symLow, STARTLE_HR);

  // 对照：无 startle 的危机/动作唤醒同轮没有交感下限，清醒底盘心率就是静息 70。
  assert.equal(heartRound({}, [{ type: 'wake_up' }]), AWAKE_BASE_HR);
  const nonStartleCrisisWake = heartRound({ interoception: { thirst: 96 } }, [{ type: 'wake_up' }]);
  assert.equal(nonStartleCrisisWake, AWAKE_BASE_HR);
});

test('documented divergence 1: urgent sensations below 65 mm startle the brain but not the heart', () => {
  // 已知分歧（保留两侧语义）：wake-evaluation 对任意有限强度的 `urgent: true` 扩展感受即判紧急；
  // heart 另要求 intensityMm >= 65。urgent 强度的 65 mm 门槛只在 heart 一侧存在。
  const urgentAt = (intensityMm, extra = {}) => ({
    interoception: { sensations: { crampX: { intensityMm, urgent: true, ...extra } } },
  });

  for (const intensity of [10, 64.999]) {
    const signals = evalSignals(urgentAt(intensity));
    assert.equal(signals.emergencyTriggered, true, `urgent ${intensity}: eval emergency`);
    assert.ok(signals.emergencyIds.includes('sensation:crampX'));
    assert.equal(settle(urgentAt(intensity)).wakeEvent, 'startle', `urgent ${intensity}: brain startles`);
    assert.equal(
      heartRound(urgentAt(intensity)), DEEP_SLEEP_HR,
      `urgent ${intensity}: heart does NOT treat it as a crisis (documented divergence)`,
    );
  }

  // >= 65 时两侧重新一致：brain 惊醒且 heart 同轮拉升心率。
  assert.equal(evalSignals(urgentAt(65)).emergencyTriggered, true);
  assert.equal(heartRound(urgentAt(65)), STARTLE_HR);
  assert.equal(heartRound(urgentAt(100)), STARTLE_HR);

  // urgent: false 的扩展感受两侧都不当危机；>= 92/95 时只走 wake-evaluation 的 important 路径。
  const calm = { interoception: { sensations: { crampX: { intensityMm: 96 } } } };
  assert.equal(evalSignals(calm).emergencyTriggered, false);
  assert.equal(evalSignals(calm).importantSleepTriggered, true);
  assert.equal(heartRound(calm), DEEP_SLEEP_HR);
});

test('documented divergence 2: heart ignores NSFW visibility flags that wake-evaluation honors', () => {
  // 在同一 worker 配置下对照两侧：两个类别开关都关闭时，wake-evaluation 经
  // readExtensibleSensation 过滤 nsfw 感受（不紧急也不重要）；heart 的独立副本不读
  // 任何 NSFW 配置、不做可见性过滤，两次都是 141.4 bpm。开关全部开启时两侧重新一致
  // （脑可见即紧急、心率同轮拉升）。测试结束恢复未配置基线（null !== false 视为开启）。
  const nsfwUrgent = {
    interoception: { sensations: { pelvicThrob: { intensityMm: 90, urgent: true, nsfw: true } } },
  };
  const evalWithWorkerConfig = () => evalSignalsWithDefaults(nsfwUrgent);
  try {
    setWorkerParameterConfig({ nsfwSexual: false, nsfwLactation: false });
    const filtered = evalWithWorkerConfig();
    assert.equal(filtered.emergencyTriggered, false, 'both switches off: evaluation filters the sensation');
    assert.equal(filtered.importantSleepTriggered, false);
    assert.equal(settleSleepRound(
      wakeIo(nsfwUrgent, []),
      {
        prevSleeping: true, sleepStage: 'deep', sleepPressureMm: 60, sleepDurationMin: 30,
        pinealMelatoninRelative: 1.8, hasPineal: true, dtMin: 1,
      },
    ).wakeEvent, 'none', 'both switches off: no startle on the brain side');
    assert.equal(
      heartRound(nsfwUrgent), STARTLE_HR,
      'both switches off: heart still reacts regardless of the flag (documented divergence)',
    );

    setWorkerParameterConfig({ nsfwSexual: true, nsfwLactation: true });
    const visible = evalWithWorkerConfig();
    assert.equal(visible.emergencyTriggered, true, 'both switches on: evaluation sees the urgent sensation');
    assert.equal(
      heartRound(nsfwUrgent), STARTLE_HR,
      'both switches on: heart reacts identically (no behavioral difference across configurations)',
    );
  } finally {
    setWorkerParameterConfig({});
  }
  assert.equal(getNsfwSexualSetting(), null, 'worker config restored to the unconfigured baseline');
  assert.equal(getNsfwLactationSetting(), null);

  // 显式 false/true 选项优先于 worker 配置（单元测试惯用路径），heart 不受影响。
  assert.equal(evalSignals(nsfwUrgent, [], 'deep', false).emergencyTriggered, false);
  assert.equal(evalSignals(nsfwUrgent, [], 'deep', true).emergencyTriggered, true);

  // 非 plain-object 或缺强度的条目两侧一致忽略。
  const malformed = { interoception: { sensations: { a: 'oops', b: { urgent: true }, c: null } } };
  assert.equal(evalSignals(malformed).emergencyTriggered, false);
  assert.equal(heartRound(malformed), DEEP_SLEEP_HR);
});

test('documented divergence 3: natural and important wakes reach the heart one round later', () => {
  // 串联两轮真实结算：两模块共用同一份完整轮初快照与 dt=60，脑侧跑真实 sleep.ts，
  // heart 读同一份轮初快照；第二轮 heart 读第一轮 sleep.ts 实际写出的结算结果。
  // natural 链：轮初 rem 睡眠、压力 8、时长 359、褪黑素 1（昼夜路全部条件齐备）。
  const naturalSleepState = {
    sleeping: true, sleepPressureMm: 8, sleepDurationMin: 359, sleepStage: 'rem', sleepInertiaMm: 0, wakeEvent: 'none',
  };
  const naturalRoundStart = {
    sleep: naturalSleepState,
    pineal: { melatoninRelative: 1 },
    autonomic: { sympatheticMm: 0 },
  };
  const naturalSettled = runSleep(naturalSleepState, naturalRoundStart, [], 60);
  assert.equal(naturalSettled.sleeping, false);
  assert.equal(naturalSettled.wakeEvent, 'natural');
  assert.equal(naturalSettled.sleepStage, 'awake');
  assert.equal(naturalSettled.sleepInertiaMm, 15);

  // 同一份轮初快照下，heart 本轮仍按轮初 rem 底盘计算（不参与自然醒判据，滞后一轮）；
  // 下一轮读到 sleep.ts 实际结算的 sleeping: false 才回清醒底盘 70。
  assert.equal(
    runHeart(naturalRoundStart).heartRatePerMin,
    70 * 0.94,
    'heart applies the REM baseline in the natural-wake round (documented one-round lag)',
  );
  const naturalRound2 = { ...naturalRoundStart, sleep: naturalSettled };
  assert.equal(
    runHeart(naturalRound2).heartRatePerMin,
    AWAKE_BASE_HR,
    'heart catches up the round after, reading the actual settled state',
  );

  // important 链同样串联两轮：轮初浅睡、口渴 96 mm 跨过 92 mm 抬高阈值。
  const importantSleepState = {
    sleeping: true, sleepPressureMm: 50, sleepDurationMin: 30, sleepStage: 'light', sleepInertiaMm: 0, wakeEvent: 'none',
  };
  const importantRoundStart = {
    sleep: importantSleepState,
    interoception: { thirst: 96 },
    pineal: { melatoninRelative: 1.8 },
    autonomic: { sympatheticMm: 0 },
  };
  const importantSettled = runSleep(importantSleepState, importantRoundStart, [], 60);
  assert.equal(importantSettled.sleeping, false);
  assert.equal(importantSettled.wakeEvent, 'important');
  assert.equal(importantSettled.sleepInertiaMm, 40);
  assert.equal(
    runHeart(importantRoundStart).heartRatePerMin,
    70 * 0.86,
    'heart applies the light-sleep baseline in the important-wake round (documented one-round lag)',
  );
  const importantRound2 = { ...importantRoundStart, sleep: importantSettled };
  assert.equal(
    runHeart(importantRound2).heartRatePerMin,
    AWAKE_BASE_HR,
    'heart catches up the round after, reading the actual settled state',
  );

  // 对照：若 sleep 未醒（快照不满足唤醒条件），两轮心率都停留在睡眠底盘，链条不自欺。
  // 第二轮把 sleep.ts 实际结算喂回 heart：31 min 处分期已从 light 转入 deep，心率 54.6。
  const controlRoundStart = {
    sleep: importantSleepState,
    interoception: { thirst: 90 },
    pineal: { melatoninRelative: 1.8 },
    autonomic: { sympatheticMm: 0 },
  };
  const stayingAsleep = runSleep(importantSleepState, controlRoundStart, [], 60);
  assert.equal(stayingAsleep.sleeping, true, 'thirst 90 stays below the 92 mm sleep threshold');
  assert.equal(stayingAsleep.wakeEvent, 'none');
  assert.equal(stayingAsleep.sleepStage, 'deep', 'round settles from light into deep at 31 min');
  assert.equal(
    runHeart(controlRoundStart).heartRatePerMin,
    70 * 0.86,
    'round 1: heart reads the round-start light stage',
  );
  assert.equal(
    runHeart({ ...controlRoundStart, sleep: stayingAsleep }).heartRatePerMin,
    70 * 0.78,
    'round 2: heart reads the settled deep stage (54.6), still no wake',
  );

  // important 的阈值按轮初分期（92/95）判定，而 awakening 动作与惊醒没有这条滞后（同轮一致）。
  assert.equal(evalSignals({ interoception: { thirst: 92 } }, [], 'light').importantSleepTriggered, true);
  assert.equal(evalSignals({ interoception: { thirst: 91.999 } }, [], 'light').importantSleepTriggered, false);
  assert.equal(evalSignals({ interoception: { thirst: 94.999 } }, [], 'deep').importantSleepTriggered, false);
  assert.equal(evalSignals({ interoception: { thirst: 95 } }, [], 'deep').importantSleepTriggered, true);
  assert.equal(heartRound({}, [{ type: 'wake_up' }]), AWAKE_BASE_HR, 'action wake: no lag');
  assert.equal(heartRound({}, [{ type: 'wake_up', startle: true }]), STARTLE_HR, 'startle: no lag');
});

test('important wake is suppressed when the same round ends with a sleep action', () => {
  // endsWithSleepAction 压制 important 唤醒（既有语义，两侧共用 settleSleepRound 的出口）；
  // heart 本来就不读 important 判据，末尾 sleep 动作下两侧仍一致留在睡眠。
  const suppressed = settle({ interoception: { thirst: 96 } }, [{ type: 'sleep' }]);
  assert.equal(suppressed.sleeping, true);
  assert.equal(suppressed.wakeEvent, 'none');
  const signals = evalSignals({ interoception: { thirst: 96 } }, [{ type: 'sleep' }]);
  assert.equal(signals.importantSleepTriggered, true, 'the signal itself is still flagged');
  assert.equal(signals.endsWithSleepAction, true);
  assert.equal(heartRound({ interoception: { thirst: 96 } }, [{ type: 'sleep' }]), DEEP_SLEEP_HR);

  // important 与 natural 同轮候选时 important 优先（actions 循环之后、自然醒判定之前）。
  const naturalCandidate = settle(
    { interoception: { thirst: 96 } },
    [],
    { sleepStage: 'light', sleepPressureMm: 8, sleepDurationMin: 380, pinealMelatoninRelative: 1 },
  );
  assert.equal(naturalCandidate.wakeEvent, 'important');
  assert.equal(naturalCandidate.sleeping, false);
});

test('sleep.ts inertia priority and same-round settlement agree with the shared evaluation', () => {
  const base = {
    sleeping: true, sleepPressureMm: 60, sleepDurationMin: 30, sleepStage: 'deep', sleepInertiaMm: 0, wakeEvent: 'none',
  };

  // 惯性优先级：natural (15) 与 startle (25) 先于轮初分期档（deep 65 / light/rem 40）。
  const natural = runSleep(
    { ...base, sleepPressureMm: 8, sleepDurationMin: 359 },
    { pineal: { melatoninRelative: 1 } },
  );
  assert.equal(natural.wakeEvent, 'natural');
  assert.equal(natural.sleepInertiaMm, 15, 'natural wake inertia beats the deep-stage tier');

  const startled = runSleep(base, { interoception: { dyspneaMm: 95 } });
  assert.equal(startled.wakeEvent, 'startle');
  assert.equal(startled.sleepInertiaMm, 25, 'startle inertia beats the deep-stage tier');

  const deepInterrupted = runSleep(base, {}, [{ type: 'eat' }]);
  assert.equal(deepInterrupted.wakeEvent, 'action');
  assert.equal(deepInterrupted.sleepInertiaMm, 65, 'action wake uses the round-start deep stage');

  const lightInterrupted = runSleep(
    { ...base, sleepStage: 'light' },
    {},
    [{ type: 'wake_up', reason: 'speech' }],
  );
  assert.equal(lightInterrupted.wakeEvent, 'speech');
  assert.equal(lightInterrupted.sleepInertiaMm, 40);

  // 惊醒路径压过同轮 sleep 与 reason，且脑与心率同轮一致。
  const overridden = runSleep(base, {}, [{ type: 'wake_up', startle: true, reason: 'speech' }, { type: 'sleep' }]);
  assert.equal(overridden.wakeEvent, 'startle');
  assert.equal(overridden.sleeping, false);
  assert.equal(overridden.sleepInertiaMm, 25);
});
