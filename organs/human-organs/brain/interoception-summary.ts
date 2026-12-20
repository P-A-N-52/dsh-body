/*
 * 部位 `interoception` 扩展感受扫描、不适聚合与状态组装模块。
 */
import {
  clamp,
  clampMm,
  isFiniteNumber,
  isPlainRecord,
  type ExtensibleSensation,
  type InteroceptionIO,
  type InteroceptionState,
} from './interoception-params.ts';
import type { BaseChannels, SecondaryChannels } from './interoception-senses.ts';

export function excessOverOnset(value: number, onsetMm: number): number {
  return clamp((100 * (value - onsetMm)) / (100 - onsetMm), 0, 100);
}

export function collectExtensibleInputs(
  io: InteroceptionIO,
  selfId: string,
  nsfwEnabled: boolean,
): { discomfortMm: number; sensations: Record<string, ExtensibleSensation> } {
  const snapshot = io.read();
  const parts = isPlainRecord(snapshot?.parts) ? snapshot.parts : undefined;
  if (parts === undefined) return { discomfortMm: 0, sensations: {} };

  let discomfortMm = 0;
  const sensations: Record<string, ExtensibleSensation> = {};
  for (const [partId, rawPart] of Object.entries(parts)) {
    if (partId === selfId || !isPlainRecord(rawPart)) continue;
    if (typeof rawPart.discomfortMm === 'number' && Number.isFinite(rawPart.discomfortMm)) {
      discomfortMm = Math.max(discomfortMm, clampMm(rawPart.discomfortMm));
    }
    if (!isPlainRecord(rawPart.sensations)) continue;
    for (const [sensationKey, rawEntry] of Object.entries(rawPart.sensations)) {
      if (!sensationKey || !isPlainRecord(rawEntry)) continue;
      if (rawEntry.nsfw === true && !nsfwEnabled) continue;
      if (typeof rawEntry.intensityMm !== 'number' || !Number.isFinite(rawEntry.intensityMm)) {
        continue;
      }
      const intensityMm = clampMm(rawEntry.intensityMm);
      if (rawEntry.discomfort === true) {
        discomfortMm = Math.max(discomfortMm, intensityMm);
      }
      const entry: ExtensibleSensation = { intensityMm };
      if (rawEntry.urgent === true) {
        entry.urgent = true;
      }
      if (rawEntry.nsfw === true) {
        entry.nsfw = true;
      }
      if (typeof rawEntry.contextText === 'string' && rawEntry.contextText.trim() !== '') {
        entry.contextText = rawEntry.contextText.trim();
      }
      if (typeof rawEntry.wakeText === 'string' && rawEntry.wakeText.trim() !== '') {
        entry.wakeText = rawEntry.wakeText.trim();
      }
      sensations[`${partId}.${sensationKey}`] = entry;
    }
  }
  return { discomfortMm, sensations };
}

export function computeDiscomfort(
  base: Pick<
    BaseChannels,
    | 'hunger'
    | 'fullness'
    | 'thirst'
    | 'urinaryUrgency'
    | 'uterineCrampMm'
    | 'mammaryFullness'
    | 'esophagealChoking'
  >,
  extensibleDiscomfortMm: number,
  onsetMm: number,
): number {
  return Math.max(
    excessOverOnset(base.hunger, onsetMm),
    excessOverOnset(base.fullness, onsetMm),
    excessOverOnset(base.thirst, onsetMm),
    excessOverOnset(base.urinaryUrgency, onsetMm),
    excessOverOnset(base.uterineCrampMm, onsetMm),
    excessOverOnset(base.mammaryFullness, onsetMm),
    excessOverOnset(base.esophagealChoking, onsetMm),
    excessOverOnset(extensibleDiscomfortMm, onsetMm),
  );
}

export function buildNextInteroceptionState(
  base: BaseChannels,
  secondary: SecondaryChannels,
  discomfort: number,
  extensibleSensations: Record<string, ExtensibleSensation>,
  simulatedSeconds: unknown,
): InteroceptionState {
  const hasExtensibleSensations = Object.keys(extensibleSensations).length > 0;
  return {
    hunger: base.hunger,
    fullness: base.fullness,
    delayedSatietyMm: base.delayedSatietyMm,
    mealTerminationDriveMm: base.mealTerminationDriveMm,
    energyToneMm: base.energyToneMm,
    thirst: base.thirst,
    oralThirstReliefFraction: base.oralThirstReliefFraction,
    thirstProjectionAtSimulatedSeconds: isFiniteNumber(simulatedSeconds) ? simulatedSeconds : null,
    volumeThirstMm: base.volumeThirstMm,
    osmoticThirstMm: base.osmoticThirstMm,
    volumeThirstMarked: base.volumeThirstMarked,
    oralThirstReliefMm: base.oralThirstReliefMm,
    oralThirstReliefActive: base.oralThirstReliefActive,
    urinaryUrgency: base.urinaryUrgency,
    discomfort,
    sexualArousalMm: base.sexualArousalMm,
    dyspneaMm: secondary.dyspneaMm,
    stressMm: secondary.stressMm,
    acuteStressMm: secondary.acuteStressMm,
    slowStressMm: secondary.slowStressMm,
    sleepinessMm: secondary.sleepinessMm,
    dryMouthMm: secondary.dryMouthMm,
    libidoMm: secondary.libidoMm,
    ovarianEstradiolLaggedPmolL: secondary.ovarianEstradiolLaggedPmolL,
    ovarianProgesteroneLaggedNmolL: secondary.ovarianProgesteroneLaggedNmolL,
    bowelUrgencyMm: secondary.bowelUrgencyMm,
    heatMm: secondary.heatMm,
    coldMm: secondary.coldMm,
    warmthSeekingMm: secondary.warmthSeekingMm,
    coolingSeekingMm: secondary.coolingSeekingMm,
    hypocalcemiaMm: secondary.hypocalcemiaMm,
    hypercalcemiaMm: secondary.hypercalcemiaMm,
    hypoglycemiaMm: secondary.hypoglycemiaMm,
    palpitationMm: secondary.palpitationMm,
    sweatDampMm: secondary.sweatDampMm,
    muscleFatigueMm: secondary.muscleFatigueMm,
    muscleFatigueAcuteMm: secondary.muscleFatigueAcuteMm,
    uterineCrampMm: base.uterineCrampMm,
    mammaryFullnessMm: base.mammaryFullness,
    hedonicCalmMm: secondary.hedonicCalmMm,
    painMm: secondary.painMm,
    ...(hasExtensibleSensations ? { sensations: extensibleSensations } : {}),
  };
}
