/*
 * 共享性释放判据（主仓共享模块）：`evaluateSexualRelease` 与 `resolveEffectiveRefractoryMin`。
 *
 * 这两个纯函数从 `organs/human-organs/sexual-response/response.ts` 抽出，供非 NSFW 模块
 * `brain/autonomic.ts`、`brain/reward.ts`、`uterus/uterus.ts`、`skeletal-muscle/activity.ts`
 * 与 NSFW DLC 的 `sexual-response/response.ts` 在同一轮基于轮初快照与 `io.actions` 同步判别
 * 高潮释放；判据口径与 `pituitary.oxytocin` 同类（共享生理判别），不属于 NSFW 器官本体。
 *
 * 约束：
 * - 判据逻辑、阈值与默认值与抽出前逐行一致（纯重构，零行为变化）；4 项判据参数
 *   （`orgasmAllowedMm` / `orgasmForcedMm` / `refractoryMin` / `femalePostOrgasmPauseMin`）
 *   全部 `design`，经本目录 `sexual-release.parameters.json` 与 `lib/parameters.js` 只读加载，
 *   个体差异走存档顶层 `parameters` 稀疏覆盖，不写回本文件。
 * - 模块自身无全局副作用：只在 import 时按既有惯例加载参数（同 `response.ts`、`autonomic.ts`），
 *   不调用 `setWorkerParameterConfig`、不写状态；经相对路径 `./parameters.js` 取得同一
 *   `lib/parameters.js` 单实例，包侧以 lib 链接方式导入时也只存在一份门控与参数配置。
 */
import { getNsfwSexualSetting, loadParameters, requireParameter } from './parameters.js';

const parameters = loadParameters(new URL('./sexual-release.parameters.json', import.meta.url));
const orgasmAllowedMm = requireParameter(parameters, 'sexualResponse.orgasmAllowedMm');
const orgasmForcedMm = requireParameter(parameters, 'sexualResponse.orgasmForcedMm');
const refractoryMin = requireParameter(parameters, 'sexualResponse.refractoryMin');
const femalePostOrgasmPauseMin = requireParameter(parameters, 'sexualResponse.femalePostOrgasmPauseMin');

/**
 * Re-exported release threshold (`sexualResponse.orgasmAllowedMm`, resolved from the
 * shared parameter file): `response.ts` also reads it outside the release judgement
 * for the blocked-attempt bookkeeping. Single source: consumers never re-declare it.
 */
export { orgasmAllowedMm };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function savedOrgasmMinute(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function hasOrgasmAction(actions) {
  return actions.some((action) => action?.type === 'orgasm');
}

/**
 * Resolves the effective post-orgasm refractory window in simulated minutes:
 * the female profile (ovaries loaded, no testes) keeps only the short anti-bounce
 * pause, every other profile keeps the male baseline prolonged by high prolactin.
 */
export function resolveEffectiveRefractoryMin({ ovaries, testes, pituitary }) {
  const isFemaleProfile = ovaries !== undefined && ovaries !== null && (testes === undefined || testes === null);
  if (isFemaleProfile) {
    return femalePostOrgasmPauseMin;
  }
  const prolactinNgMl = Math.max(0, finiteOr(pituitary?.prolactinNgMl, 8));
  const prlProlongationMin = clamp((prolactinNgMl - 14) * 0.5, 0, 15);
  return refractoryMin + prlProlongationMin;
}

/**
 * Judges this round's orgasm release from the round-start snapshot and raw actions:
 * voluntary release needs an `orgasm` action and round-start arousal at or above
 * `orgasmAllowedMm`, forced release triggers at `orgasmForcedMm` without any action;
 * both require the `nsfwSexual` gate to not be explicitly off and the refractory
 * window to have elapsed. Pure: reads no state and writes nothing.
 */
export function evaluateSexualRelease({
  prevSexual,
  ovaries,
  testes,
  pituitary,
  actions,
  simulatedSeconds,
}) {
  const simMin = finiteOr(simulatedSeconds, 0) / 60;
  const prevArousal = clamp(finiteOr(prevSexual?.arousalMm, 0), 0, 100);
  const lastOrgasmAtSimMin = savedOrgasmMinute(prevSexual?.lastOrgasmAtSimMin);
  const sincePreviousOrgasm = lastOrgasmAtSimMin === null
    ? Number.POSITIVE_INFINITY
    : simMin - lastOrgasmAtSimMin;
  const effectiveRefractoryMin = resolveEffectiveRefractoryMin({ ovaries, testes, pituitary });
  const refractory = sincePreviousOrgasm < effectiveRefractoryMin;
  const nsfwEnabled = getNsfwSexualSetting() !== false;

  const voluntaryRelease = nsfwEnabled
    && !refractory
    && hasOrgasmAction(actions)
    && prevArousal >= orgasmAllowedMm;
  const forcedRelease = nsfwEnabled && !refractory && prevArousal >= orgasmForcedMm;
  return {
    voluntaryRelease,
    forcedRelease,
    released: voluntaryRelease || forcedRelease,
    refractory,
    effectiveRefractoryMin,
  };
}
