/*
 * 身体自触只读投影（design 工程定性代理，无人体感官标定）：把最近一次已提交快照
 * 投影为按身体分区的触感查询结果。纯函数：只读传入 parts，返回全新的 JSON-safe
 * 对象，不写状态、不入队、不触发通知。
 *
 * 口径（均沿用既有 design 代理，不新增字段/参数/阈值）：
 * - 分区表面：按 wardrobe 在穿实例栈的最外层判定（wornByZone，七皮肤区 + 头/足
 *   配件位共 9 个衣物分区）；面/颈/手永不被衣物模板覆盖。旧式 wornLayerIds
 *   （tshirt/jacket）若未被等价在穿实例覆盖且其映射模板覆盖该区，按“隔着旧式热层、
 *   具体触感未知”处理，不误报裸皮。
 * - 衣物触感：委托 observeWardrobe 的 touch，复用 OBSERVATION_BANDS；只暴露最外层，
 *   被外层遮住的内层与中间层不出现在输出中。
 * - 裸皮水湿：仅七区 skinSurface.zones 有皮肤水账；显式淋浴湿区、配置模式分区零水、
 *   全局 interoception.sweatDampMm（含 skin.sweatVolumeMl 同式回退）依次回退。
 *   默认 moistureConfig:null 时 skinSurface 空不等于干爽；头/面/颈/手/足无局部皮肤
 *   水账，缺局部数据返回 unknown，不用 0 冒充。regionalThermal.wetness 是衣物饱和，
 *   不作为皮肤湿度；衣物 soil 不映射为皮肤皮脂。
 * - 冷热：只读 thermoregulation.regionalThermal[zone] 的 coldMm/heatMm（12 区代理），
 *   复用 feelings-evaluate 的 bandOf 档位；缺失/非有限为 unknown，不回退核心温或
 *   全局 interoception.heatMm/coldMm。
 * - 软硬/厚度/敏感度/局部体脂未建模：不读 profile.bodyFatPercent、bodyComposition
 *   或 breastComposition；皮肤 greasy 恒 null。
 */
import {
  REGION_LABELS,
  bandOf,
  isPlainRecord,
  readMm,
  readNum,
  readPart,
} from './feelings-evaluate.js';
import { OBSERVATION_BANDS, observeWardrobe } from '../wardrobe-observation.js';
import {
  GARMENT_LAYERS,
  GARMENT_ZONES,
  LEGACY_THERMAL_LAYER_DISPLAY,
  getGarmentTemplate,
} from '../wardrobe.js';
import { BARE_LAYER_TEMPLATE_IDS } from '../wardrobe-thermal.js';
import { THERMAL_ZONES } from '../regional-thermal.js';
import { cloneShowerState } from '../shower.js';
import { wornByZone } from '../wardrobe-slots.js';

export const SELF_TOUCH_ZONES = THERMAL_ZONES;

const WET_PHRASES = Object.freeze({
  damp: '有点潮',
  wet: '湿了一片',
  soaked: '湿透了',
});

const TEMPERATURE_PHRASES = Object.freeze({
  cold: Object.freeze({ mild: '有点发凉', marked: '明显发凉', strong: '凉得厉害' }),
  heat: Object.freeze({ mild: '有点发热', marked: '明显发热', strong: '热得厉害' }),
});

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function validateAction(action) {
  if (!isPlainRecord(action)) throw new Error('动作格式不对');
  if (action.op !== 'self_touch') throw new Error('op 只能是 self_touch');
  const zone = action.zone;
  if (typeof zone !== 'string' || !SELF_TOUCH_ZONES.includes(zone)) {
    throw new Error(`self_touch 需要有效 zone（允许：${SELF_TOUCH_ZONES.join(', ')}）`);
  }
  return zone;
}

function legacyLayerCovering(wardrobe, clothing, zone) {
  const coveredLegacyLayers = new Set();
  if (isPlainRecord(wardrobe)) {
    for (const item of Object.values(wardrobe)) {
      if (!isPlainRecord(item) || item.location !== 'worn') continue;
      const template = getGarmentTemplate(item.templateId);
      if (template && typeof template.thermalLayerId === 'string'
        && Object.hasOwn(BARE_LAYER_TEMPLATE_IDS, template.thermalLayerId)) {
        coveredLegacyLayers.add(template.thermalLayerId);
      }
    }
  }
  const wornLayerIds = Array.isArray(clothing?.wornLayerIds) ? clothing.wornLayerIds : [];
  let outermost = null;
  let outermostRank = -1;
  for (const layerId of new Set(wornLayerIds)) {
    if (typeof layerId !== 'string' || !Object.hasOwn(BARE_LAYER_TEMPLATE_IDS, layerId)) continue;
    if (coveredLegacyLayers.has(layerId)) continue;
    const legacy = LEGACY_THERMAL_LAYER_DISPLAY[layerId];
    const template = getGarmentTemplate(BARE_LAYER_TEMPLATE_IDS[layerId]);
    if (!legacy || !template) continue;
    const coveredZones = Array.isArray(template.coveredZones) ? template.coveredZones : [];
    if (!coveredZones.includes(zone)) continue;
    const rank = GARMENT_LAYERS.indexOf(legacy.layer);
    if (rank > outermostRank) {
      outermostRank = rank;
      outermost = { layerId, name: legacy.displayName };
    }
  }
  return outermost;
}

function resolveSurface(parts, clothing, zone) {
  const wardrobe = isPlainRecord(clothing?.wardrobe) ? clothing.wardrobe : {};
  const stack = wornByZone(wardrobe, [zone])[zone] ?? [];
  if (stack.length > 0) {
    const outer = stack[stack.length - 1];
    const observed = observeWardrobe({ wardrobe }, {
      op: 'touch',
      instanceId: outer.instanceId,
      zone,
    });
    const sensation = observed.sensations[0];
    return {
      surface: 'garment',
      outermost: { instanceId: outer.instanceId, name: observed.name },
      legacyLayer: null,
      garmentTouch: {
        contact: sensation.contact,
        dampness: sensation.dampness,
        sticky: sensation.sticky,
        greasy: sensation.greasy,
      },
    };
  }
  const legacyLayer = legacyLayerCovering(wardrobe, clothing, zone);
  if (legacyLayer !== null) {
    return {
      surface: 'garment',
      outermost: null,
      legacyLayer,
      garmentTouch: null,
    };
  }
  return { surface: 'skin', outermost: null, legacyLayer: null, garmentTouch: null };
}

function skinMoistureOf(parts, clothing, zone) {
  const trackedZone = GARMENT_ZONES.includes(zone);
  if (trackedZone) {
    const rawZones = clothing?.skinSurface?.zones;
    const raw = isPlainRecord(rawZones) && isPlainRecord(rawZones[zone]) ? rawZones[zone] : null;
    if (raw) {
      const sweatG = finiteNonNeg(raw.sweatG);
      const rinseG = finiteNonNeg(raw.rinseG);
      const otherG = finiteNonNeg(raw.otherG);
      const totalG = sweatG + rinseG + otherG;
      if (totalG > 0) {
        const band = totalG >= OBSERVATION_BANDS.soakedG
          ? 'soaked'
          : totalG >= OBSERVATION_BANDS.wetG
            ? 'wet'
            : totalG >= OBSERVATION_BANDS.dampG ? 'damp' : 'dry';
        const sticky = totalG >= OBSERVATION_BANDS.dampG
          && sweatG >= OBSERVATION_BANDS.stickySweatG
          && sweatG >= rinseG + otherG;
        return { level: band, scope: 'zone', basis: 'zone_water', sticky, greasy: null };
      }
    }
  }

  const shower = cloneShowerState(clothing?.shower);
  if (shower.skinWet && shower.wetZones.includes(zone)) {
    return { level: 'wet', scope: 'zone', basis: 'shower', sticky: null, greasy: null };
  }

  if (trackedZone && clothing?.moistureConfig != null) {
    return { level: 'dry', scope: 'zone', basis: 'zone_zero', sticky: null, greasy: null };
  }

  const interoception = readPart(parts, 'interoception');
  let sweatDampMm = readMm(interoception, 'sweatDampMm');
  if (sweatDampMm === undefined) {
    const sweatVolumeMl = readNum(readPart(parts, 'skin'), 'sweatVolumeMl');
    if (sweatVolumeMl !== undefined) {
      sweatDampMm = Math.min(100, Math.max(0, 15 * Math.max(0, sweatVolumeMl)));
    }
  }
  if (sweatDampMm !== undefined) {
    const band = bandOf(sweatDampMm);
    if (band >= 1) {
      const level = band === 1 ? 'damp' : band === 2 ? 'wet' : 'soaked';
      return { level, scope: 'body', basis: 'whole_body_sweat_proxy', sticky: true, greasy: null };
    }
  }

  if (trackedZone) {
    return { level: 'dry', scope: 'zone', basis: 'zero_no_water', sticky: null, greasy: null };
  }
  return { level: 'unknown', scope: null, basis: 'untracked', sticky: null, greasy: null };
}

function temperatureOf(parts, zone) {
  const thermo = readPart(parts, 'thermoregulation');
  const regions = thermo?.regionalThermal;
  const entry = isPlainRecord(regions) && isPlainRecord(regions[zone]) ? regions[zone] : null;
  if (!entry) return { cold: null, heat: null, basis: 'unknown' };
  const coldMm = entry.coldMm;
  const heatMm = entry.heatMm;
  if (typeof coldMm !== 'number' || !Number.isFinite(coldMm)
    || typeof heatMm !== 'number' || !Number.isFinite(heatMm)) {
    return { cold: null, heat: null, basis: 'unknown' };
  }
  const levelOf = (mm) => {
    const band = bandOf(Math.min(100, Math.max(0, mm)));
    if (band === 3) return 'strong';
    if (band === 2) return 'marked';
    if (band === 1) return 'mild';
    return null;
  };
  return { cold: levelOf(coldMm), heat: levelOf(heatMm), basis: 'regionalThermal' };
}

function temperaturePhrase(temperature) {
  if (temperature.basis !== 'regionalThermal') return '冷热说不准（未知）';
  const parts = [];
  if (temperature.cold !== null) parts.push(TEMPERATURE_PHRASES.cold[temperature.cold]);
  if (temperature.heat !== null) parts.push(TEMPERATURE_PHRASES.heat[temperature.heat]);
  return parts.length > 0 ? parts.join('，') : '没有明显冷热感';
}

function skinMoisturePhrase(moisture) {
  if (moisture.basis === 'untracked') return '没有这里的局部皮肤水湿记录，干湿说不准（未知）';
  if (moisture.basis === 'whole_body_sweat_proxy') {
    const levelText = moisture.level === 'damp'
      ? '有点潮乎乎的'
      : moisture.level === 'wet' ? '湿黏黏的' : '湿透了';
    return `全身出汗${levelText}（全身出汗代理，未分区）`;
  }
  if (moisture.basis === 'shower') return '皮肤湿着，像刚淋过水';
  if (moisture.level === 'dry') return '皮肤干爽';
  const wetText = `皮肤${WET_PHRASES[moisture.level]}`;
  return moisture.sticky ? `${wetText}，摸着黏黏的` : wetText;
}

function garmentTouchPhrase(touch) {
  const bits = [];
  if (touch.contact === 'skin' || touch.contact === 'both') {
    if (touch.dampness !== null) bits.push(`${touch.dampness === 'soaked' ? '湿透了' : touch.dampness === 'wet' ? '湿湿地' : '潮乎乎地'}贴着皮肤`);
  } else if (touch.dampness !== null) {
    bits.push(`表面${WET_PHRASES[touch.dampness]}`);
  }
  if (touch.sticky === true) bits.push(touch.contact === 'skin' || touch.contact === 'both' ? '带着汗的黏意' : '有点黏手');
  if (touch.greasy === true) bits.push('摸着有点发腻');
  return bits.length > 0 ? bits.join('，') : '摸着干爽，没有特别的触感';
}

function buildText({ zoneLabel, surface, outermost, legacyLayer, garmentTouch, skinMoisture, temperature }) {
  const tempText = temperaturePhrase(temperature);
  if (surface === 'garment') {
    if (legacyLayer !== null) {
      return `摸了摸${zoneLabel}，隔着旧式热层${legacyLayer.name}，具体布料触感未知、干湿说不准；${tempText}。`;
    }
    const where = garmentTouch.contact === 'both' ? `贴身穿着${outermost.name}` : `最外层是${outermost.name}`;
    return `摸了摸${zoneLabel}，${where}，${garmentTouchPhrase(garmentTouch)}；${tempText}。`;
  }
  return `摸了摸${zoneLabel}，是裸露的皮肤：${skinMoisturePhrase(skinMoisture)}；${tempText}。`;
}

/**
 * 只读自身触感查询。`parts` 是已提交快照的部位表，`action` 形如
 * { type: 'wardrobe', op: 'self_touch', zone }（zone 必填，12 个 THERMAL_ZONES 之一）。
 * 输入非法时抛 Error（简短中文）；不修改输入状态。
 */
export function observeBodyTouch(parts, action) {
  const zone = validateAction(action);
  const clothing = readPart(parts, 'clothing');
  const surfaceInfo = resolveSurface(parts, clothing, zone);
  const skinMoisture = surfaceInfo.surface === 'skin'
    ? skinMoistureOf(parts, clothing, zone)
    : null;
  const temperature = temperatureOf(parts, zone);
  const zoneLabel = REGION_LABELS[zone];
  return {
    status: 'observed',
    op: 'self_touch',
    zone,
    zoneLabel,
    surface: surfaceInfo.surface,
    outermost: surfaceInfo.outermost,
    legacyLayer: surfaceInfo.legacyLayer,
    garmentTouch: surfaceInfo.garmentTouch,
    skinMoisture,
    temperature,
    text: buildText({
      zoneLabel,
      surface: surfaceInfo.surface,
      outermost: surfaceInfo.outermost,
      legacyLayer: surfaceInfo.legacyLayer,
      garmentTouch: surfaceInfo.garmentTouch,
      skinMoisture,
      temperature,
    }),
  };
}
