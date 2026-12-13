/*
 * 穿着感规则与分档均为 design。SRC-FILINGERI-2015 只支持宽松湿衣在运动中
 * 反复贴离会增强湿感的方向。单件取最显著一项，不把成因、标签和水账写入句子。
 */
import { garmentWaterZones, getGarmentTemplate, totalWaterInZone } from './wardrobe.js';
import { wornByZone } from './wardrobe-slots.js';

export const WEAR_FEEL_TUNABLES = Object.freeze({
  wetLightG: 2, wetHeavyG: 12, draftIntensity: 0.1, activeIntensity: 0.3, salientScore: 50,
});

const LABELS = {
  head: '头部', chest: '胸前', abdomen: '腹部', upperBack: '后背', lowerBack: '腰后',
  shouldersArms: '手臂', hipsThighs: '大腿', lowerLegs: '小腿', feet: '双脚',
};

function zonePhrase(zones) {
  if (zones.length >= 4 && zones.includes('chest')) return zones.includes('hipsThighs') ? '全身' : '上身';
  if (zones.includes('hipsThighs') && zones.includes('lowerLegs')) return '双腿';
  return zones.slice(0, 2).map(zone => LABELS[zone]).join('、');
}

function strongestFeeling(item, template, stacks, intensity, tune) {
  const { fit, texture, enclosure, seams } = template.wearFeel;
  const zones = garmentWaterZones(template);
  const contact = zones.filter(zone => stacks[zone][0]?.instanceId === item.instanceId);
  const wet = contact.filter(zone => totalWaterInZone(item.zoneWaterG?.[zone]) > 0);
  const waterG = wet.reduce((sum, zone) => sum + totalWaterInZone(item.zoneWaterG[zone]), 0);
  const active = intensity >= tune.activeIntensity;
  const closeFit = fit === 'snug' || fit === 'tight';
  const area = zonePhrase(contact.length ? contact : zones);
  let best = { score: 5, kind: 'neutral', band: 'plain', text: '没什么特别的感觉', zones };
  function consider(score, kind, band, text, touched = contact) {
    if (score > best.score) best = { score, kind, band, text, zones: touched };
  }

  if (wet.length && waterG >= tune.wetLightG) {
    const heavy = waterG >= tune.wetHeavyG;
    const fabric = heavy ? '湿透的布料' : '微湿的布料';
    const place = zonePhrase(wet);
    let text = `${fabric}${heavy ? '黏在' : '贴着'}${place}`;
    if (active) text = closeFit ? `${fabric}紧贴着${place}摩擦` : `${fabric}随动作反复贴上${place}`;
    consider(heavy ? 95 : 85, 'wet', `${heavy ? 'heavy' : 'light'}:${active ? 'active' : 'rest'}`, text, wet);
  }

  // 穿了打底仍能觉出下摆晃动；透风和扫过皮肤要求下摆位置实际贴肤。
  if (enclosure === 'open_hem' && zones.includes('hipsThighs')) {
    const bare = contact.includes('hipsThighs') && !closeFit;
    const hem = ['hipsThighs'];
    if (active) {
      consider(bare ? 78 : 68, 'swing', bare ? 'active:direct' : 'active:over',
        bare ? '一动下摆就轻扫过大腿' : '下摆随动作在腿边晃动', hem);
    } else if (bare && intensity >= tune.draftIntensity) {
      consider(70, 'draft', 'breeze', '风从下摆透进来，腿上凉凉的', hem);
    } else if (fit === 'loose') {
      consider(18, 'drape', 'open_hem', bare ? '下摆轻轻垂着，腿边空荡荡的' : '下摆宽松地垂在外面', hem);
    }
  }

  if (!contact.length) {
    if (fit === 'tight') consider(30, 'pressure', 'transmit', `隔着衣服也能感到${area}被压住`, zones);
  } else {
    if (fit === 'tight') consider(55, 'wrap', fit, `布料紧紧裹着${area}`);
    if (fit === 'snug') consider(25, 'wrap', fit, `布料贴合着${area}`);
    if (seams === 'heavy') {
      consider(active ? 75 : 55, 'seam', active ? 'heavy:active' : 'heavy:rest',
        active ? `粗硬的接缝蹭着${area}` : `粗硬的接缝压在${area}`);
    } else if (seams === 'regular' && active) {
      consider(40, 'seam', 'regular:active', `接缝轻蹭着${area}`);
    }
    if (fit === 'loose' && !active) consider(17, 'drape', fit, `${area}的布料宽松垂坠`);
    const surface = { rough: '粗糙', slick: '滑溜', smooth: '平滑', soft: '柔软' }[texture];
    if (surface) consider(texture === 'rough' ? 28 : 12, 'texture', texture, `${surface}的布料贴着${area}`);
  }
  return best;
}

export function wearingFeel(wardrobe, intensity = 0, tunables = null) {
  const tune = { ...WEAR_FEEL_TUNABLES, ...tunables };
  const stacks = wornByZone(wardrobe);
  const entries = [];
  for (const item of Object.values(wardrobe ?? {})) {
    if (item?.location !== 'worn') continue;
    const template = getGarmentTemplate(item.templateId);
    if (!template?.wearFeel) continue;
    const { score, kind, band, text, zones } = strongestFeeling(item, template, stacks, intensity, tune);
    entries.push({
      instanceId: item.instanceId, text, kind, zones, score,
      key: `${item.instanceId}:${kind}:${band}`, salient: score >= tune.salientScore,
    });
  }
  entries.sort((a, b) => b.score - a.score || a.instanceId.localeCompare(b.instanceId));
  return entries.map(({ score, ...entry }) => entry);
}

// policy：模拟时间冷却。抑制期也记录当下显著刺激，恢复后只提示新的变化。
export function advanceWearCue(previous, feelings, simulatedSeconds, cooldownMin = 20, canNotify = true, adaptationMin = 5) {
  const salient = feelings.filter(entry => entry.salient);
  const activeKeys = salient.map(entry => entry.key).sort();
  const lastSentAtSec = previous?.lastSentAtSec ?? null;
  const prior = previous?.activeKeys ?? [];
  const fresh = previous && salient.find(entry => !prior.includes(entry.key));
  const onsetSec = fresh ? simulatedSeconds : (previous?.onsetSec ?? null);
  const attention = onsetSec === null || !activeKeys.length ? 0
    : Math.max(0, 1 - (simulatedSeconds - onsetSec) / (60 * adaptationMin));
  const state = { lastSentAtSec, activeKeys, attention, onsetSec: attention > 0 ? onsetSec : null };
  const ready = lastSentAtSec === null || simulatedSeconds - lastSentAtSec >= cooldownMin * 60;
  if (canNotify && ready && fresh && Array.from(fresh.text).length <= 40) {
    state.lastSentAtSec = simulatedSeconds;
    return { state, text: fresh.text };
  }
  return { state, text: null };
}
