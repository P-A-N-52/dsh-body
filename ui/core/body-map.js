import { BODY_REGIONS, getRegionInfo } from './catalog.js';
import { formatNumberValue } from './format.js';

const BM_SVG_NS = 'http://www.w3.org/2000/svg';

function bmSvg(doc, tag, attrs = {}, text = null) {
  const node = doc.createElementNS(BM_SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function bmEl(doc, tag, className = '', text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

const REGION_HOTSPOTS = {
  head: { cx: 110, cy: 40, r: 22 },
  chest: { cx: 110, cy: 102, r: 24 },
  abdomen: { cx: 110, cy: 158, r: 22 },
  pelvis: { cx: 110, cy: 206, r: 19 },
  limbs_skin: { cx: 162, cy: 146, r: 17 },
  whole_body: { cx: 56, cy: 146, r: 17 },
};

function heatColor(score) {
  if (score >= 70) return 'var(--vb-danger)';
  if (score >= 35) return 'var(--vb-warn)';
  if (score > 0) return 'var(--vb-accent)';
  return 'var(--vb-muted)';
}

export function resolveSensationRegionId(sens, partToRegion) {
  if (sens?.sourcePart === 'interoception') {
    switch (sens.fieldName) {
      case 'hunger':
      case 'fullness':
      case 'bowelUrgencyMm':
        return 'abdomen';
      case 'urinaryUrgency':
      case 'uterineCrampMm':
      case 'sexualArousalMm':
        return 'pelvis';
      case 'dyspneaMm':
      case 'palpitationMm':
      case 'mammaryFullnessMm':
        return 'chest';
      case 'heatMm':
      case 'coldMm':
      case 'sweatDampMm':
      case 'muscleFatigueMm':
        return 'limbs_skin';
      case 'discomfort':
      case 'hypocalcemiaMm':
      case 'hypercalcemiaMm':
      case 'hypoglycemiaMm':
        return 'whole_body';
      default:
        return 'head';
    }
  }
  return partToRegion?.get(sens?.sourcePart) ?? 'custom';
}

export function summarizeBodyRegions(partsCatalog, sensations) {
  const map = new Map();
  for (const reg of BODY_REGIONS) {
    map.set(reg.id, {
      ...reg,
      parts: [],
      changedCount: 0,
      maxIntensityMm: 0,
      topLabel: null,
    });
  }

  const partToRegion = new Map();
  for (const part of partsCatalog) {
    if (part.frozen) continue;
    partToRegion.set(part.id, part.regionId);
    const bucket = map.get(part.regionId) ?? map.get('custom');
    bucket.parts.push(part);
    if (part.hasChangedField) bucket.changedCount += 1;
  }

  for (const sens of sensations ?? []) {
    if (!sens.isPrimary || typeof sens.intensityMm !== 'number') continue;
    const regionId = resolveSensationRegionId(sens, partToRegion);
    const bucket = map.get(regionId) ?? map.get('custom');
    if (sens.intensityMm > bucket.maxIntensityMm) {
      bucket.maxIntensityMm = sens.intensityMm;
      bucket.topLabel = `${sens.label} ${formatNumberValue(sens.intensityMm, 0)}mm`;
    }
  }

  const standardRegions = ['head', 'chest', 'abdomen', 'pelvis', 'limbs_skin', 'whole_body'];
  const populatedStandard = standardRegions.filter((id) => map.get(id).parts.length > 0).length;
  const isHumanoid = populatedStandard >= 3;
  return {
    isHumanoid,
    regions: [...map.values()].filter((r) => r.parts.length > 0),
    byId: map,
  };
}

/**
 * 零依赖原生中性 SVG 躯体热区锚点图；
 * 当检测到纯非人/异构脚本（标准分区 < 3）时自动退化为「异构性状脉冲矩阵」，绝不硬画人形。
 */
export function renderBodyRegionMap(doc, {
  partsCatalog,
  sensations,
  selectedRegionId = null,
  onSelectRegion,
}) {
  const summary = summarizeBodyRegions(partsCatalog, sensations);
  const box = bmEl(doc, 'div', 'vb-body-map-box');

  const head = bmEl(doc, 'div', 'vb-section-head');
  head.appendChild(bmEl(doc, 'h3', 'vb-section-title', summary.isHumanoid ? '躯体空间分区' : '异构性状矩阵'));
  if (selectedRegionId) {
    const resetBtn = bmEl(doc, 'button', 'vb-btn', '重置全身');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => onSelectRegion?.(null));
    head.appendChild(resetBtn);
  } else {
    head.appendChild(bmEl(doc, 'span', 'vb-section-sub', '点击热区联动筛选'));
  }
  box.appendChild(head);

  if (summary.isHumanoid) {
    const svg = bmSvg(doc, 'svg', {
      viewBox: '0 0 220 272',
      class: 'vb-body-map-svg',
      role: 'img',
      'aria-label': '中性虚拟身体分区热区图',
    });

    // Minimal neutral humanoid silhouette
    const silhouette = bmSvg(doc, 'g', {
      fill: 'var(--vb-surface-2)',
      stroke: 'var(--vb-border)',
      'stroke-width': 1.5,
    });
    silhouette.append(
      bmSvg(doc, 'circle', { cx: 110, cy: 40, r: 22 }),
      bmSvg(doc, 'path', {
        d: 'M 78 72 Q 110 64 142 72 L 154 142 Q 155 152 146 153 L 140 152 L 136 108 L 134 196 L 130 258 Q 124 264 118 258 L 114 206 L 106 206 L 102 258 Q 96 264 90 258 L 86 196 L 84 108 L 80 152 L 74 153 Q 65 152 66 142 Z',
      }),
    );
    svg.appendChild(silhouette);

    for (const [regionId, spot] of Object.entries(REGION_HOTSPOTS)) {
      const data = summary.byId.get(regionId);
      if (!data || data.parts.length === 0) continue;
      const active = selectedRegionId === regionId;
      const score = Math.max(data.maxIntensityMm, data.changedCount > 0 ? 18 : 0);
      const col = active ? 'var(--vb-accent)' : heatColor(score);
      const labelText = `${data.label}: ${data.parts.length} 器官${data.topLabel ? ` · ${data.topLabel}` : ''}`;
      const g = bmSvg(doc, 'g', {
        style: 'cursor:pointer',
        role: 'button',
        tabindex: 0,
        'aria-pressed': active ? 'true' : 'false',
        'aria-label': labelText,
      });
      g.appendChild(bmSvg(doc, 'title', {}, labelText));

      g.appendChild(bmSvg(doc, 'circle', {
        cx: spot.cx,
        cy: spot.cy,
        r: spot.r,
        fill: col,
        opacity: active ? 0.28 : (score >= 35 ? 0.22 : 0.12),
        stroke: col,
        'stroke-width': active ? 2.2 : 1.2,
      }));
      g.appendChild(bmSvg(doc, 'text', {
        x: spot.cx,
        y: spot.cy - 1,
        'text-anchor': 'middle',
        fill: 'var(--vb-text)',
        'font-size': 10,
        'font-weight': 600,
      }, data.shortLabel));
      g.appendChild(bmSvg(doc, 'text', {
        x: spot.cx,
        y: spot.cy + 10,
        'text-anchor': 'middle',
        fill: 'var(--vb-muted)',
        'font-size': 8.5,
        'font-family': 'var(--vb-mono)',
      }, `${data.parts.length}`));

      const toggleRegion = () => {
        onSelectRegion?.(active ? null : regionId);
      };
      g.addEventListener('click', toggleRegion);
      g.addEventListener('keydown', (event) => {
        if (event?.key === 'Enter' || event?.key === ' ') {
          event.preventDefault?.();
          toggleRegion();
        }
      });
      svg.appendChild(g);
    }

    box.appendChild(svg);
  } else {
    // Non-human / heterogeneous trait matrix fallback (no misleading humanoid silhouette)
    const matrix = bmEl(doc, 'div', 'vb-trait-matrix');
    for (const part of partsCatalog.filter((p) => !p.frozen)) {
      const card = bmEl(
        doc,
        'button',
        selectedRegionId === part.regionId ? 'vb-trait-node vb-trait-node-active' : 'vb-trait-node',
      );
      card.type = 'button';
      const dot = bmEl(doc, 'span', 'vb-origin-dot');
      dot.style.background = part.systemColor || '#6366f1';
      card.append(dot, bmEl(doc, 'span', '', part.label), bmEl(doc, 'span', 'vb-section-sub vb-mono', `${part.fields.length}项`));
      card.addEventListener('click', () => onSelectRegion?.(selectedRegionId === part.regionId ? null : part.regionId));
      matrix.appendChild(card);
    }
    box.appendChild(matrix);
  }

  // Accessible quick-select pills (especially helpful on 360px narrow sidebars and custom traits)
  const pillBar = bmEl(doc, 'div', 'vb-pill-bar');
  for (const r of summary.regions) {
    const info = getRegionInfo(r.id);
    const active = selectedRegionId === r.id;
    const btn = bmEl(doc, 'button', active ? 'vb-pill vb-pill-active' : 'vb-pill');
    btn.type = 'button';
    const dot = bmEl(doc, 'span', 'vb-origin-dot');
    dot.style.background = r.maxIntensityMm >= 35 ? heatColor(r.maxIntensityMm) : info.color;
    btn.append(dot, doc.createTextNode(`${r.shortLabel} (${r.parts.length})`));
    btn.title = r.topLabel ? `${r.label} · ${r.topLabel}` : r.label;
    btn.addEventListener('click', () => onSelectRegion?.(active ? null : r.id));
    pillBar.appendChild(btn);
  }
  box.appendChild(pillBar);

  return { element: box, summary };
}
