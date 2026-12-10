import { BODY_SYSTEMS, getSystemInfo, resolveFieldLabel, resolveOrganDisplay } from './catalog.js';
import { alignActionsToWindow, formatNumberValue, formatSimulatedClock } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
let chartGradientSeq = 0;
const UNIT_PALETTE = [
  '#2563eb',
  '#16a34a',
  '#d97706',
  '#9333ea',
  '#0891b2',
  '#dc2626',
  '#4f46e5',
  '#0d9488',
];

function svgEl(doc, tag, attrs = {}, text = null) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function htmlEl(doc, tag, className, text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

function computeDomain(validPoints, axisRange, baselineValue = null) {
  if (axisRange) return { min: axisRange[0], max: axisRange[1], fromAxisRange: true };
  let min = Infinity;
  let max = -Infinity;
  for (const p of validPoints) {
    if (p.value < min) min = p.value;
    if (p.value > max) max = p.value;
  }
  if (typeof baselineValue === 'number' && Number.isFinite(baselineValue)) {
    if (baselineValue < min) min = baselineValue;
    if (baselineValue > max) max = baselineValue;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, fromAxisRange: false };
  }
  if (min === max) {
    const pad = Math.abs(min) > 1 ? Math.abs(min) * 0.1 : 1;
    return { min: min - pad, max: max + pad, fromAxisRange: false };
  }
  const pad = (max - min) * 0.08;
  return { min: min - pad, max: max + pad, fromAxisRange: false };
}

export function renderSparklineSvg(doc, points, { axisRange = null, width = 160, height = 34 } = {}) {
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    width,
    height,
    class: 'vb-chart-svg',
    role: 'img',
    'aria-label': '趋势曲线',
  });

  const valid = points.filter((p) => typeof p.value === 'number' && Number.isFinite(p.value));
  if (valid.length === 0) return svg;

  const padX = 2;
  const padY = 4;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const { min, max } = computeDomain(valid, axisRange);
  const minX = points[0].simulatedSeconds;
  const maxX = points[points.length - 1].simulatedSeconds;
  const spanX = maxX > minX ? maxX - minX : 1;
  const spanY = max > min ? max - min : 1;

  const toX = (p, idx) => (
    points.length === 1
      ? padX + plotW / 2
      : (maxX > minX
        ? padX + ((p.simulatedSeconds - minX) / spanX) * plotW
        : padX + (idx / (points.length - 1)) * plotW)
  );
  const toY = (val) => padY + (1 - Math.max(0, Math.min(1, (val - min) / spanY))) * plotH;

  const gradId = `vb-sp-grad-${++chartGradientSeq}`;
  const defs = svgEl(doc, 'defs');
  const grad = svgEl(doc, 'linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.append(
    svgEl(doc, 'stop', { offset: '0%', 'stop-color': 'var(--vb-accent)', 'stop-opacity': '0.18' }),
    svgEl(doc, 'stop', { offset: '100%', 'stop-color': 'var(--vb-accent)', 'stop-opacity': '0.0' }),
  );
  defs.appendChild(grad);
  svg.appendChild(defs);

  // Subtle area fill per contiguous non-null segment
  const baselineY = (padY + plotH).toFixed(1);
  let seg = [];
  const flushArea = () => {
    if (seg.length >= 2) {
      const topPts = seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const polyPts = `${topPts} ${seg[seg.length - 1].x.toFixed(1)},${baselineY} ${seg[0].x.toFixed(1)},${baselineY}`;
      svg.appendChild(svgEl(doc, 'polygon', { points: polyPts, fill: `url(#${gradId})` }));
    }
    seg = [];
  };
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) {
      flushArea();
      continue;
    }
    seg.push({ x: toX(pt, i), y: toY(pt.value) });
  }
  flushArea();

  let prev = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) {
      prev = null;
      continue;
    }
    const x = toX(pt, i);
    const y = toY(pt.value);
    if (prev !== null) {
      const dashed = pt.reason === 'catch-up';
      svg.appendChild(svgEl(doc, 'line', {
        x1: prev.x.toFixed(1),
        y1: prev.y.toFixed(1),
        x2: x.toFixed(1),
        y2: y.toFixed(1),
        stroke: 'var(--vb-accent)',
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
        ...(dashed ? { 'stroke-dasharray': '3 2', opacity: 0.65 } : {}),
      }));
    }
    prev = { x, y };
  }

  const lastValidIdx = points.findLastIndex((p) => typeof p.value === 'number' && Number.isFinite(p.value));
  if (lastValidIdx >= 0) {
    const last = points[lastValidIdx];
    svg.appendChild(svgEl(doc, 'circle', {
      cx: toX(last, lastValidIdx).toFixed(1),
      cy: toY(last.value).toFixed(1),
      r: 2.3,
      fill: 'var(--vb-accent)',
    }));
  }

  return svg;
}

export function renderDetailChart(doc, {
  points,
  actions = [],
  unit = '',
  label = '',
  axisRange = null,
  baselineValue = null,
  baselineLabel = '',
  hasUnknownBaseline = false,
  hasCatchUp = false,
  precision,
}) {
  const box = htmlEl(doc, 'div', 'vb-chart-box');
  const head = htmlEl(doc, 'div', 'vb-chart-head');
  const title = htmlEl(doc, 'strong', '', label + (unit ? ` (${unit})` : ''));
  const readout = htmlEl(doc, 'span', 'vb-mono vb-section-sub', '悬停曲线查看时刻与读数');
  head.append(title, readout);
  box.appendChild(head);

  const valid = points.filter((p) => typeof p.value === 'number' && Number.isFinite(p.value));
  if (valid.length === 0) {
    box.appendChild(htmlEl(doc, 'div', 'vb-empty', '当前窗口内暂无可绘制的数值点'));
    return box;
  }

  const width = 620;
  const height = 166;
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const hasBaseline = typeof baselineValue === 'number' && Number.isFinite(baselineValue);
  const { min, max, fromAxisRange } = computeDomain(valid, axisRange, hasBaseline ? baselineValue : null);
  const minX = points[0].simulatedSeconds;
  const maxX = points[points.length - 1].simulatedSeconds;
  const spanX = maxX > minX ? maxX - minX : 1;
  const spanY = max > min ? max - min : 1;

  const toX = (simSec, idx) => (
    points.length === 1
      ? padL + plotW / 2
      : (maxX > minX
        ? padL + ((simSec - minX) / spanX) * plotW
        : padL + (idx / (points.length - 1)) * plotW)
  );
  const toY = (val) => padT + (1 - Math.max(0, Math.min(1, (val - min) / spanY))) * plotH;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'vb-chart-svg vb-detail-svg',
    role: 'img',
    'aria-label': `${label} 历史曲线`,
  });

  for (const frac of [0, 0.5, 1]) {
    const y = padT + frac * plotH;
    const val = max - frac * (max - min);
    svg.appendChild(svgEl(doc, 'line', {
      x1: padL,
      y1: y.toFixed(1),
      x2: width - padR,
      y2: y.toFixed(1),
      stroke: 'var(--vb-border)',
      'stroke-width': 1,
      ...(frac < 1 ? { 'stroke-dasharray': '2 3' } : {}),
    }));
    svg.appendChild(svgEl(doc, 'text', {
      x: padL - 6,
      y: (y + 3.5).toFixed(1),
      'text-anchor': 'end',
      fill: 'var(--vb-muted)',
      'font-size': 10,
      'font-family': 'var(--vb-mono)',
    }, formatNumberValue(val, precision)));
  }

  // Soft translucent area gradient under trend curve
  const detailGradId = `vb-dt-grad-${++chartGradientSeq}`;
  const detailDefs = svgEl(doc, 'defs');
  const detailGrad = svgEl(doc, 'linearGradient', { id: detailGradId, x1: '0', y1: '0', x2: '0', y2: '1' });
  detailGrad.append(
    svgEl(doc, 'stop', { offset: '0%', 'stop-color': 'var(--vb-accent)', 'stop-opacity': '0.14' }),
    svgEl(doc, 'stop', { offset: '100%', 'stop-color': 'var(--vb-accent)', 'stop-opacity': '0.0' }),
  );
  detailDefs.appendChild(detailGrad);
  svg.appendChild(detailDefs);

  const areaBaseY = (padT + plotH).toFixed(1);
  let detailSeg = [];
  const flushDetailArea = () => {
    if (detailSeg.length >= 2) {
      const topPts = detailSeg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const polyPts = `${topPts} ${detailSeg[detailSeg.length - 1].x.toFixed(1)},${areaBaseY} ${detailSeg[0].x.toFixed(1)},${areaBaseY}`;
      svg.appendChild(svgEl(doc, 'polygon', { points: polyPts, fill: `url(#${detailGradId})` }));
    }
    detailSeg = [];
  };
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) {
      flushDetailArea();
      continue;
    }
    detailSeg.push({ x: toX(pt.simulatedSeconds, i), y: toY(pt.value) });
  }
  flushDetailArea();

  svg.appendChild(svgEl(doc, 'text', {
    x: padL,
    y: height - 6,
    'text-anchor': 'start',
    fill: 'var(--vb-muted)',
    'font-size': 10,
    'font-family': 'var(--vb-mono)',
  }, formatSimulatedClock(minX)));
  svg.appendChild(svgEl(doc, 'text', {
    x: width - padR,
    y: height - 6,
    'text-anchor': 'end',
    fill: 'var(--vb-muted)',
    'font-size': 10,
    'font-family': 'var(--vb-mono)',
  }, formatSimulatedClock(maxX)));

  if (hasBaseline && baselineValue >= min && baselineValue <= max) {
    const by = toY(baselineValue);
    svg.appendChild(svgEl(doc, 'line', {
      x1: padL,
      y1: by.toFixed(1),
      x2: width - padR,
      y2: by.toFixed(1),
      stroke: 'var(--vb-success)',
      'stroke-width': 1.2,
      'stroke-dasharray': '5 3',
      opacity: 0.72,
    }));
    svg.appendChild(svgEl(doc, 'text', {
      x: width - padR - 2,
      y: Math.max(padT + 10, by - 3).toFixed(1),
      'text-anchor': 'end',
      fill: 'var(--vb-success)',
      'font-size': 9.5,
      'font-family': 'var(--vb-mono)',
    }, baselineLabel || `工程基线 ${formatNumberValue(baselineValue, precision)}`));
  }

  const alignedActions = alignActionsToWindow(actions, minX, maxX);
  for (const act of alignedActions) {
    const ax = toX(act.simulatedSeconds, 0);
    const color = act.status === 'failed'
      ? 'var(--vb-danger)'
      : act.status === 'queued'
        ? 'var(--vb-warn)'
        : 'var(--vb-success)';
    svg.appendChild(svgEl(doc, 'line', {
      x1: ax.toFixed(1),
      y1: padT,
      x2: ax.toFixed(1),
      y2: padT + plotH,
      stroke: color,
      'stroke-width': 1,
      'stroke-dasharray': '2 2',
      opacity: 0.65,
    }));
    const diamond = svgEl(doc, 'polygon', {
      points: `${ax},${padT + plotH + 2} ${ax + 4},${padT + plotH + 6} ${ax},${padT + plotH + 10} ${ax - 4},${padT + plotH + 6}`,
      fill: color,
      style: 'cursor:pointer',
    });
    diamond.addEventListener('mouseenter', () => {
      readout.textContent = `动作 ${act.type} (${act.status}) @ ${formatSimulatedClock(act.simulatedSeconds)}`;
    });
    svg.appendChild(diamond);
  }

  let prev = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) {
      prev = null;
      continue;
    }
    const x = toX(pt.simulatedSeconds, i);
    const y = toY(pt.value);
    if (prev !== null) {
      const dashed = pt.reason === 'catch-up';
      svg.appendChild(svgEl(doc, 'line', {
        x1: prev.x.toFixed(1),
        y1: prev.y.toFixed(1),
        x2: x.toFixed(1),
        y2: y.toFixed(1),
        stroke: 'var(--vb-accent)',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        ...(dashed ? { 'stroke-dasharray': '4 3', opacity: 0.75 } : {}),
      }));
    }
    prev = { x, y };
  }

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) continue;
    const x = toX(pt.simulatedSeconds, i);
    const y = toY(pt.value);
    const isCatchUp = pt.reason === 'catch-up';
    const dot = svgEl(doc, 'circle', {
      cx: x.toFixed(1),
      cy: y.toFixed(1),
      r: points.length <= 24 || isCatchUp ? 3 : 2,
      fill: isCatchUp ? 'var(--vb-surface)' : 'var(--vb-accent)',
      stroke: 'var(--vb-accent)',
      'stroke-width': 1.4,
      style: 'cursor:pointer',
    });
    dot.addEventListener('mouseenter', () => {
      const actTag = pt.actionIds.length > 0 ? ` · 动作 ${pt.actionIds.length}` : '';
      const reasonTag = pt.reason === 'catch-up' ? ' [离线补算]' : pt.reason === 'boot' ? ' [初态]' : '';
      readout.textContent = `${formatSimulatedClock(pt.simulatedSeconds)}: ${formatNumberValue(pt.value, precision)}${unit ? ` ${unit}` : ''}${reasonTag}${actTag}`;
    });
    svg.appendChild(dot);
  }

  box.appendChild(svg);

  const notes = [];
  if (hasBaseline) notes.push('绿色虚线为工程静息参考基线（非临床诊断阈值）');
  if (fromAxisRange) notes.push(`绘图轴界 [${axisRange[0]}, ${axisRange[1]}]（仅作展示范围，非临床阈值）`);
  if (hasUnknownBaseline) notes.push('窗口起始前基线未知部分已留空，不做反向回填');
  if (hasCatchUp) notes.push('虚线段表示重启离线补算（catch-up）跳变');
  if (alignedActions.length > 0) notes.push(`底轴菱形标出同窗 ${alignedActions.length} 条动作事件`);

  const noteRow = htmlEl(doc, 'div', 'vb-chart-note');
  noteRow.appendChild(htmlEl(doc, 'span', '', notes.join(' · ') || `共 ${valid.length} 个采样点`));
  box.appendChild(noteRow);
  return box;
}

export function renderTransferGraph(doc, { transfers, state, onSelectPart }) {
  const wrap = htmlEl(doc, 'div', 'vb-list');
  if (!Array.isArray(transfers) || transfers.length === 0) {
    wrap.appendChild(htmlEl(doc, 'div', 'vb-empty', '当前挂载的脚本组合未声明器官间守恒转移边（transferOut / transferIn）。'));
    return wrap;
  }

  const units = [...new Set(transfers.map((edge) => edge.unit || 'unknown'))];
  const unitColor = new Map(units.map((u, idx) => [u, UNIT_PALETTE[idx % UNIT_PALETTE.length]]));

  const partIds = [];
  const inDegree = new Map();
  const outDegree = new Map();
  for (const edge of transfers) {
    for (const pid of [edge.fromPart, edge.toPart]) {
      if (!inDegree.has(pid)) {
        partIds.push(pid);
        inDegree.set(pid, 0);
        outDegree.set(pid, 0);
      }
    }
    outDegree.set(edge.fromPart, outDegree.get(edge.fromPart) + 1);
    inDegree.set(edge.toPart, inDegree.get(edge.toPart) + 1);
  }

  const left = partIds.filter((id) => inDegree.get(id) === 0);
  const right = partIds.filter((id) => inDegree.get(id) > 0 && outDegree.get(id) === 0);
  const middle = partIds.filter((id) => !left.includes(id) && !right.includes(id));

  const columns = [left, middle, right].filter((col) => col.length > 0);
  if (columns.length === 1 && columns[0].length > 6) {
    const half = Math.ceil(columns[0].length / 2);
    columns.splice(0, 1, columns[0].slice(0, half), columns[0].slice(half));
  }

  const maxRows = Math.max(...columns.map((c) => c.length), 1);
  const colGap = 215;
  const rowGap = 38;
  const nodeW = 144;
  const nodeH = 26;
  const padX = 20;
  const padY = 18;
  const width = Math.max(600, padX * 2 + (columns.length - 1) * colGap + nodeW);
  const height = Math.max(150, padY * 2 + (maxRows - 1) * rowGap + nodeH);

  const positions = new Map();
  columns.forEach((col, colIdx) => {
    const colHeight = (col.length - 1) * rowGap + nodeH;
    const startY = (height - colHeight) / 2;
    col.forEach((pid, rowIdx) => {
      positions.set(pid, {
        x: padX + colIdx * colGap,
        y: startY + rowIdx * rowGap,
      });
    });
  });

  const legend = htmlEl(doc, 'div', 'vb-status-strip');
  for (const unit of units) {
    const badge = htmlEl(doc, 'span', 'vb-badge vb-mono');
    const swatch = htmlEl(doc, 'span');
    swatch.style.display = 'inline-block';
    swatch.style.width = '8px';
    swatch.style.height = '8px';
    swatch.style.borderRadius = '999px';
    swatch.style.background = unitColor.get(unit);
    badge.append(swatch, doc.createTextNode(` ${unit}`));
    legend.appendChild(badge);
  }
  wrap.appendChild(legend);

  const svgWrap = htmlEl(doc, 'div', 'vb-flow-wrap');
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'vb-chart-svg vb-flow-svg',
    style: `min-width:${Math.min(width, 460)}px`,
  });

  const defs = svgEl(doc, 'defs');
  for (const [idx, unit] of units.entries()) {
    const marker = svgEl(doc, 'marker', {
      id: `vb-arrow-${idx}`,
      viewBox: '0 0 10 10',
      refX: 8,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto-start-reverse',
    });
    marker.appendChild(svgEl(doc, 'path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: unitColor.get(unit) }));
    defs.appendChild(marker);
  }
  svg.appendChild(defs);

  const edgeNodes = [];
  transfers.forEach((edge, idx) => {
    const from = positions.get(edge.fromPart);
    const to = positions.get(edge.toPart);
    if (!from || !to) return;
    const unitIdx = units.indexOf(edge.unit || 'unknown');
    const color = unitColor.get(edge.unit || 'unknown');
    const sameCol = Math.abs(from.x - to.x) < 1;
    let d;
    if (sameCol) {
      const sideX = from.x + nodeW;
      const arc = 26 + (idx % 4) * 10;
      d = `M ${sideX} ${from.y + nodeH / 2} C ${sideX + arc} ${from.y + nodeH / 2}, ${sideX + arc} ${to.y + nodeH / 2}, ${sideX} ${to.y + nodeH / 2}`;
    } else {
      const startX = from.x < to.x ? from.x + nodeW : from.x;
      const endX = from.x < to.x ? to.x : to.x + nodeW;
      const midX = (startX + endX) / 2;
      const jitter = ((idx % 3) - 1) * 8;
      d = `M ${startX} ${from.y + nodeH / 2} C ${midX} ${from.y + nodeH / 2 + jitter}, ${midX} ${to.y + nodeH / 2 + jitter}, ${endX} ${to.y + nodeH / 2}`;
    }
    const path = svgEl(doc, 'path', {
      d,
      fill: 'none',
      stroke: color,
      'stroke-width': 1.6,
      opacity: 0.72,
      'marker-end': `url(#vb-arrow-${unitIdx})`,
    });
    const tip = svgEl(doc, 'title', {}, `${edge.fromPart}.${edge.fromField} → ${edge.toPart}.${edge.toField} (${edge.unit})`);
    path.appendChild(tip);
    svg.appendChild(path);
    edgeNodes.push({ edge, path });
  });

  for (const pid of partIds) {
    const pos = positions.get(pid);
    const organMeta = resolveOrganDisplay(pid);
    const g = svgEl(doc, 'g', { style: 'cursor:pointer' });
    g.appendChild(svgEl(doc, 'title', {}, `${organMeta.label} (${pid})`));
    const rect = svgEl(doc, 'rect', {
      x: pos.x,
      y: pos.y,
      width: nodeW,
      height: nodeH,
      rx: 7,
      fill: 'var(--vb-surface)',
      stroke: 'var(--vb-border)',
      'stroke-width': 1.2,
    });
    const displayLabel = organMeta.label !== pid ? organMeta.label : pid;
    const labelText = displayLabel.length > 14 ? `${displayLabel.slice(0, 13)}…` : displayLabel;
    const text = svgEl(doc, 'text', {
      x: pos.x + nodeW / 2,
      y: pos.y + nodeH / 2 + 4,
      'text-anchor': 'middle',
      fill: 'var(--vb-text)',
      'font-size': 11,
      'font-weight': 500,
    }, labelText);
    g.append(rect, text);
    g.addEventListener('mouseenter', () => {
      rect.setAttribute('stroke', 'var(--vb-accent)');
      rect.setAttribute('stroke-width', '2');
      for (const item of edgeNodes) {
        const hit = item.edge.fromPart === pid || item.edge.toPart === pid;
        item.path.setAttribute('opacity', hit ? '1' : '0.16');
        item.path.setAttribute('stroke-width', hit ? '2.4' : '1.4');
      }
    });
    g.addEventListener('mouseleave', () => {
      rect.setAttribute('stroke', 'var(--vb-border)');
      rect.setAttribute('stroke-width', '1.2');
      for (const item of edgeNodes) {
        item.path.setAttribute('opacity', '0.72');
        item.path.setAttribute('stroke-width', '1.6');
      }
    });
    g.addEventListener('click', () => {
      onSelectPart?.(pid);
    });
    svg.appendChild(g);
  }

  svgWrap.appendChild(svg);
  wrap.appendChild(svgWrap);

  const table = htmlEl(doc, 'table', 'vb-table');
  const thead = htmlEl(doc, 'thead');
  const hr = htmlEl(doc, 'tr');
  for (const heading of ['来源字段', '当前值', '目标字段', '当前值', '单位']) {
    hr.appendChild(htmlEl(doc, 'th', '', heading));
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = htmlEl(doc, 'tbody');
  for (const edge of transfers) {
    const tr = htmlEl(doc, 'tr');
    const fromVal = state?.parts?.[edge.fromPart]?.[edge.fromField];
    const toVal = state?.parts?.[edge.toPart]?.[edge.toField];
    const fromOrg = resolveOrganDisplay(edge.fromPart);
    const toOrg = resolveOrganDisplay(edge.toPart);
    tr.appendChild(htmlEl(doc, 'td', '', `${fromOrg.label} · ${resolveFieldLabel(edge.fromField)}`));
    tr.appendChild(htmlEl(doc, 'td', 'vb-mono', typeof fromVal === 'number' ? formatNumberValue(fromVal) : '—'));
    tr.appendChild(htmlEl(doc, 'td', '', `${toOrg.label} · ${resolveFieldLabel(edge.toField)}`));
    tr.appendChild(htmlEl(doc, 'td', 'vb-mono', typeof toVal === 'number' ? formatNumberValue(toVal) : '—'));
    tr.appendChild(htmlEl(doc, 'td', 'vb-mono', edge.unit || '—'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

function truncateLabel(text, maxLen = 17) {
  const s = String(text ?? '');
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

/**
 * 四栏交互式挂载拓扑图：Agent / 平台 → 会话 / 路由规则 → 身体实例 → 选中身体的器官装配簇。
 * 纯只读 SVG，结构化节点与边预留后续扩展为可视化 UI 调整图。
 */
export function renderMountingTopologySvg(doc, {
  topology,
  selectedBodyId = null,
  onSelectBody,
  onSelectOrigin,
}) {
  const wrap = htmlEl(doc, 'div', 'vb-list');
  if (!topology || !Array.isArray(topology.bodies) || topology.bodies.length === 0) {
    wrap.appendChild(htmlEl(doc, 'div', 'vb-empty', '当前没有可展示的身体挂载拓扑。'));
    return wrap;
  }

  const agents = Array.isArray(topology.agents) && topology.agents.length > 0
    ? topology.agents
    : [{ id: topology.host?.platform ?? 'host', label: topology.host?.label ?? 'Host', sessionIds: [], bodyIds: [] }];
  const sessions = Array.isArray(topology.sessions) ? topology.sessions : [];
  const bodies = topology.bodies;
  const activeBody = bodies.find((b) => b.id === selectedBodyId) ?? bodies[0];

  const systemCounts = new Map();
  for (const org of activeBody?.organs ?? []) {
    const meta = resolveOrganDisplay(org);
    const entry = systemCounts.get(meta.systemId) ?? {
      systemId: meta.systemId,
      label: meta.systemLabel,
      color: meta.systemColor,
      count: 0,
    };
    entry.count += 1;
    systemCounts.set(meta.systemId, entry);
  }
  const sysOrder = new Map(BODY_SYSTEMS.map((s) => [s.id, s.order]));
  const systemGroups = [...systemCounts.values()].sort(
    (a, b) => (sysOrder.get(a.systemId) ?? 99) - (sysOrder.get(b.systemId) ?? 99),
  );

  const col1 = agents;
  const col2 = sessions.length > 0
    ? sessions
    : [{ id: '__none__', kind: 'placeholder', label: '暂无会话/规则' }];
  const col3 = bodies;
  const col4 = systemGroups.length > 0
    ? systemGroups.map((g) => ({ origin: g.systemId, ...g }))
    : [{ origin: 'empty', count: 0, label: '未加载器官', color: getSystemInfo('custom').color }];

  const maxRows = Math.max(col1.length, col2.length, col3.length, col4.length, 1);
  const colX = [16, 174, 344, 514];
  const nodeW = [124, 134, 134, 136];
  const nodeH = 38;
  const rowGap = 48;
  const topOffset = 34;
  const width = 666;
  const height = Math.max(165, topOffset + maxRows * rowGap + 18);

  function layoutColumn(items, colIdx) {
    const map = new Map();
    const totalH = (items.length - 1) * rowGap + nodeH;
    const startY = topOffset + Math.max(0, (height - topOffset - 16 - totalH) / 2);
    items.forEach((item, idx) => {
      const key = item.id ?? item.origin ?? String(idx);
      map.set(key, {
        x: colX[colIdx],
        y: startY + idx * rowGap,
        w: nodeW[colIdx],
        h: nodeH,
        item,
      });
    });
    return map;
  }

  const posAgent = layoutColumn(col1, 0);
  const posSession = layoutColumn(col2, 1);
  const posBody = layoutColumn(col3, 2);
  const posOrigin = layoutColumn(col4, 3);

  const legend = htmlEl(doc, 'div', 'vb-status-strip');
  legend.append(
    htmlEl(doc, 'span', 'vb-badge vb-badge-ok', '实线：已绑定会话'),
    htmlEl(doc, 'span', 'vb-badge vb-badge-accent', '虚线：静态路由规则'),
    htmlEl(doc, 'span', 'vb-badge', '点击身体切换观测 · 点击右侧系统筛选器官'),
  );
  wrap.appendChild(legend);

  const svgWrap = htmlEl(doc, 'div', 'vb-flow-wrap');
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'vb-chart-svg vb-topo-svg',
    style: 'min-width:560px',
    role: 'img',
    'aria-label': 'Agent 会话与虚拟身体挂载拓扑图',
  });

  const defs = svgEl(doc, 'defs');
  for (const [id, color] of [
    ['vb-mount-arrow-owns', '#94a3b8'],
    ['vb-mount-arrow-bound', '#16a34a'],
    ['vb-mount-arrow-mapped', '#2563eb'],
    ['vb-mount-arrow-organ', '#6366f1'],
  ]) {
    const marker = svgEl(doc, 'marker', {
      id,
      viewBox: '0 0 10 10',
      refX: 8,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    });
    marker.appendChild(svgEl(doc, 'path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: color }));
    defs.appendChild(marker);
  }
  svg.appendChild(defs);

  const headers = ['1. Agent / 平台', '2. 会话 / 路由规则', '3. 虚拟身体', `4. ${truncateLabel(activeBody?.id ?? '', 10)} 器官装配`];
  headers.forEach((heading, idx) => {
    svg.appendChild(svgEl(doc, 'text', {
      x: colX[idx] + nodeW[idx] / 2,
      y: 18,
      'text-anchor': 'middle',
      fill: 'var(--vb-muted)',
      'font-size': 10.5,
      'font-weight': 600,
    }, heading));
  });

  function drawCurve(fromPos, toPos, { color, dashed = false, markerId, widthPx = 1.6, opacity = 0.78, titleText = '' }) {
    const x1 = fromPos.x + fromPos.w;
    const y1 = fromPos.y + fromPos.h / 2;
    const x2 = toPos.x;
    const y2 = toPos.y + toPos.h / 2;
    const mx = (x1 + x2) / 2;
    const path = svgEl(doc, 'path', {
      d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
      fill: 'none',
      stroke: color,
      'stroke-width': widthPx,
      opacity,
      ...(dashed ? { 'stroke-dasharray': '4 3' } : {}),
      ...(markerId ? { 'marker-end': `url(#${markerId})` } : {}),
    });
    if (titleText) path.appendChild(svgEl(doc, 'title', {}, titleText));
    svg.appendChild(path);
    return path;
  }

  for (const edge of topology.edges ?? []) {
    if (edge.fromType === 'agent' && edge.toType === 'session') {
      const from = posAgent.get(edge.fromId);
      const to = posSession.get(edge.toId);
      if (from && to) {
        drawCurve(from, to, {
          color: '#94a3b8',
          markerId: 'vb-mount-arrow-owns',
          widthPx: 1.3,
          opacity: 0.65,
          titleText: `${edge.fromId} → ${edge.toId}`,
        });
      }
    } else if (edge.fromType === 'session' && edge.toType === 'body') {
      const from = posSession.get(edge.fromId);
      const to = posBody.get(edge.toId);
      if (from && to) {
        const isBound = edge.relation === 'bound';
        drawCurve(from, to, {
          color: isBound ? '#16a34a' : '#2563eb',
          dashed: !isBound,
          markerId: isBound ? 'vb-mount-arrow-bound' : 'vb-mount-arrow-mapped',
          widthPx: isBound ? 2.2 : 1.5,
          opacity: isBound ? 0.92 : 0.72,
          titleText: `${edge.fromId} (${isBound ? '已绑定' : '路由规则'}) → ${edge.toId}`,
        });
      }
    }
  }

  // Fallback direct links from agent to bodies when no sessions exist yet
  if (sessions.length === 0) {
    for (const body of bodies) {
      const from = posAgent.get(body.host?.platform) ?? [...posAgent.values()][0];
      const to = posBody.get(body.id);
      if (from && to) {
        drawCurve(from, to, {
          color: '#94a3b8',
          dashed: true,
          markerId: 'vb-mount-arrow-owns',
          widthPx: 1.2,
          opacity: 0.45,
          titleText: `${body.host?.label ?? 'Host'} 托管 ${body.id}`,
        });
      }
    }
  }

  const activeBodyPos = activeBody ? posBody.get(activeBody.id) : null;
  if (activeBodyPos) {
    for (const [originKey, to] of posOrigin.entries()) {
      if (originKey === 'empty') continue;
      drawCurve(activeBodyPos, to, {
        color: to.item.color || '#6366f1',
        markerId: 'vb-mount-arrow-organ',
        widthPx: 1.6,
        opacity: 0.78,
        titleText: `${activeBody.id} 挂载 ${to.item.label} (${to.item.count})`,
      });
    }
  }

  function drawNode(pos, { title, sub, stroke = 'var(--vb-border)', strokeWidth = 1.3, dashed = false, dotColor = null, clickable = false, onClick = null, tooltip = '' }) {
    const g = svgEl(doc, 'g', clickable ? { style: 'cursor:pointer' } : {});
    if (tooltip) g.appendChild(svgEl(doc, 'title', {}, tooltip));
    const rect = svgEl(doc, 'rect', {
      x: pos.x,
      y: pos.y,
      width: pos.w,
      height: pos.h,
      rx: 8,
      fill: 'var(--vb-surface)',
      stroke,
      'stroke-width': strokeWidth,
      ...(dashed ? { 'stroke-dasharray': '4 2' } : {}),
    });
    g.appendChild(rect);
    if (dotColor) {
      g.appendChild(svgEl(doc, 'circle', {
        cx: pos.x + 11,
        cy: pos.y + 14,
        r: 3.5,
        fill: dotColor,
      }));
    }
    const textX = dotColor ? pos.x + 19 : pos.x + 9;
    g.appendChild(svgEl(doc, 'text', {
      x: textX,
      y: pos.y + 17,
      fill: 'var(--vb-text)',
      'font-size': 11,
      'font-weight': 600,
      'font-family': 'var(--vb-mono)',
    }, truncateLabel(title, dotColor ? 14 : 16)));
    g.appendChild(svgEl(doc, 'text', {
      x: pos.x + 9,
      y: pos.y + 31,
      fill: 'var(--vb-muted)',
      'font-size': 9.5,
    }, truncateLabel(sub, 18)));
    if (clickable && typeof onClick === 'function') {
      g.addEventListener('click', onClick);
      g.addEventListener('mouseenter', () => rect.setAttribute('stroke', 'var(--vb-accent)'));
      g.addEventListener('mouseleave', () => rect.setAttribute('stroke', stroke));
    }
    svg.appendChild(g);
  }

  for (const [, pos] of posAgent) {
    const a = pos.item;
    drawNode(pos, {
      title: a.label || a.platform,
      sub: `${a.bodyIds?.length ?? 0} 身体 · ${a.sessionIds?.length ?? 0} 会话`,
      dotColor: '#2563eb',
      tooltip: `平台: ${a.platform} (${a.label})`,
    });
  }

  for (const [, pos] of posSession) {
    const s = pos.item;
    if (s.kind === 'placeholder') {
      drawNode(pos, { title: s.label, sub: '未绑定 / 无规则', dashed: true });
      continue;
    }
    const isRule = s.kind === 'rule';
    const stateLabel = s.state === 'bound'
      ? (s.isCurrent ? '当前 · 已绑定' : '已绑定')
      : isRule
        ? '前缀规则'
        : s.state === 'mapped-idle'
          ? '静态映射待机'
          : (s.isCurrent ? '当前 · 未映射' : '未映射');
    drawNode(pos, {
      title: s.sessionLabel || s.id,
      sub: stateLabel,
      stroke: s.isCurrent ? 'var(--vb-accent)' : (s.state === 'bound' ? '#16a34a' : 'var(--vb-border)'),
      strokeWidth: s.isCurrent ? 2 : 1.3,
      dashed: isRule,
      dotColor: s.state === 'bound' ? '#16a34a' : (s.isCurrent ? '#2563eb' : '#94a3b8'),
      tooltip: `${s.id} (${stateLabel})`,
    });
  }

  for (const [, pos] of posBody) {
    const b = pos.item;
    const isSelected = activeBody && b.id === activeBody.id;
    const dot = !b.online
      ? '#dc2626'
      : (!b.active || b.dormant ? '#d97706' : '#16a34a');
    const stateShort = !b.online ? '离线' : !b.active ? '暂停' : b.dormant ? '休眠' : '运行';
    const asmShort = b.assemblyKind === 'v3-checkpoint' ? 'v3' : '清单';
    drawNode(pos, {
      title: b.id,
      sub: `${stateShort} · ${b.organs?.length ?? b.partCount} 器官 · ${asmShort}`,
      stroke: isSelected ? 'var(--vb-accent)' : 'var(--vb-border)',
      strokeWidth: isSelected ? 2.2 : 1.3,
      dotColor: dot,
      clickable: true,
      onClick: () => onSelectBody?.(b.id),
      tooltip: `点击切换观测身体 ${b.id} (${b.organs?.length ?? b.partCount} 器官)`,
    });
  }

  for (const [, pos] of posOrigin) {
    const o = pos.item;
    drawNode(pos, {
      title: `${o.label} (${o.count})`,
      sub: o.origin === 'empty' ? 'active=false' : '点击按系统筛选',
      dotColor: o.color,
      clickable: o.origin !== 'empty',
      onClick: () => onSelectOrigin?.(o.origin),
      tooltip: `${o.label}: ${o.count} 个器官`,
    });
  }

  svgWrap.appendChild(svg);
  wrap.appendChild(svgWrap);
  return wrap;
}

/**
 * 窄侧栏（≤ 520px）专用纵向四级折叠挂载树：消除水平滚动溢出，支持点击切换身体与筛选系统。
 */
export function renderCompactMountingTree(doc, {
  topology,
  selectedBodyId = null,
  onSelectBody,
  onSelectOrigin,
}) {
  const wrap = htmlEl(doc, 'div', 'vb-list');
  if (!topology || !Array.isArray(topology.bodies) || topology.bodies.length === 0) {
    wrap.appendChild(htmlEl(doc, 'div', 'vb-empty', '当前没有可展示的身体挂载拓扑。'));
    return wrap;
  }

  const agents = Array.isArray(topology.agents) && topology.agents.length > 0
    ? topology.agents
    : [{ id: topology.host?.platform ?? 'host', label: topology.host?.label ?? 'Host', sessionIds: [], bodyIds: [] }];
  const sessions = Array.isArray(topology.sessions) ? topology.sessions : [];
  const bodies = topology.bodies;
  const activeBody = bodies.find((b) => b.id === selectedBodyId) ?? bodies[0];

  function makeStage(title, count) {
    const stage = htmlEl(doc, 'div', 'vb-compact-stage');
    const head = htmlEl(doc, 'div', 'vb-section-head');
    head.append(htmlEl(doc, 'span', 'vb-section-title', title), htmlEl(doc, 'span', 'vb-section-sub vb-mono', String(count)));
    stage.appendChild(head);
    return stage;
  }

  const s1 = makeStage('1. 宿主 / 平台', agents.length);
  const s1List = htmlEl(doc, 'div', 'vb-pill-bar');
  for (const a of agents) {
    s1List.appendChild(htmlEl(doc, 'span', 'vb-badge vb-badge-accent', `${a.label || a.platform} (${a.bodyIds?.length ?? 0}身体)`));
  }
  s1.appendChild(s1List);
  wrap.appendChild(s1);

  const s2 = makeStage('2. 会话 / 路由规则', sessions.length);
  if (sessions.length === 0) {
    s2.appendChild(htmlEl(doc, 'div', 'vb-section-sub', '暂无已绑定会话或静态路由规则'));
  } else {
    const s2List = htmlEl(doc, 'div', 'vb-list');
    for (const s of sessions) {
      const row = htmlEl(doc, 'div', 'vb-compact-card');
      const left = htmlEl(doc, 'span', 'vb-mono', s.isCurrent ? `${s.id} ★` : s.id);
      const right = htmlEl(
        doc,
        'span',
        s.state === 'bound' ? 'vb-badge vb-badge-ok' : 'vb-badge',
        `→ ${s.boundBodyId || s.mappedBodyId || '未映射'}`,
      );
      row.append(left, right);
      s2List.appendChild(row);
    }
    s2.appendChild(s2List);
  }
  wrap.appendChild(s2);

  const s3 = makeStage('3. 虚拟身体实例', bodies.length);
  const s3List = htmlEl(doc, 'div', 'vb-list');
  for (const b of bodies) {
    const isSel = activeBody && b.id === activeBody.id;
    const btn = htmlEl(doc, 'button', isSel ? 'vb-compact-card vb-compact-card-active' : 'vb-compact-card');
    btn.type = 'button';
    btn.append(
      htmlEl(doc, 'strong', 'vb-mono', b.id),
      htmlEl(doc, 'span', 'vb-section-sub', `${b.organs?.length ?? b.partCount} 器官 · ${b.assemblyKind === 'v3-checkpoint' ? 'v3' : '清单'}`),
    );
    btn.addEventListener('click', () => onSelectBody?.(b.id));
    s3List.appendChild(btn);
  }
  s3.appendChild(s3List);
  wrap.appendChild(s3);

  const systemCounts = new Map();
  for (const org of activeBody?.organs ?? []) {
    const meta = resolveOrganDisplay(org);
    const entry = systemCounts.get(meta.systemId) ?? {
      systemId: meta.systemId,
      label: meta.systemLabel,
      color: meta.systemColor,
      count: 0,
    };
    entry.count += 1;
    systemCounts.set(meta.systemId, entry);
  }
  const sysOrder = new Map(BODY_SYSTEMS.map((s) => [s.id, s.order]));
  const systemGroups = [...systemCounts.values()].sort(
    (a, b) => (sysOrder.get(a.systemId) ?? 99) - (sysOrder.get(b.systemId) ?? 99),
  );
  const s4 = makeStage(`4. ${activeBody?.id ?? ''} 装配系统`, systemGroups.length);
  const s4Pills = htmlEl(doc, 'div', 'vb-pill-bar');
  for (const g of systemGroups) {
    const btn = htmlEl(doc, 'button', 'vb-pill');
    btn.type = 'button';
    const dot = htmlEl(doc, 'span', 'vb-origin-dot');
    dot.style.background = g.color;
    btn.append(dot, doc.createTextNode(`${g.label} (${g.count})`));
    btn.addEventListener('click', () => onSelectOrigin?.(g.systemId));
    s4Pills.appendChild(btn);
  }
  s4.appendChild(s4Pills);
  wrap.appendChild(s4);
  return wrap;
}

/**
 * 窄侧栏（≤ 520px）专用纵向守恒流向卡片列表：替代宽幅 SVG 与五列表格，消除溢出。
 */
export function renderCompactTransferList(doc, { transfers, state, onSelectPart }) {
  const wrap = htmlEl(doc, 'div', 'vb-list');
  if (!Array.isArray(transfers) || transfers.length === 0) {
    wrap.appendChild(htmlEl(doc, 'div', 'vb-empty', '当前挂载的脚本组合未声明器官间守恒转移边（transferOut / transferIn）。'));
    return wrap;
  }
  for (const edge of transfers) {
    const card = htmlEl(doc, 'div', 'vb-compact-flow-card');
    const fromOrg = resolveOrganDisplay(edge.fromPart);
    const toOrg = resolveOrganDisplay(edge.toPart);
    const fromVal = state?.parts?.[edge.fromPart]?.[edge.fromField];
    const toVal = state?.parts?.[edge.toPart]?.[edge.toField];

    const fromBtn = htmlEl(doc, 'button', 'vb-organ-chip');
    fromBtn.type = 'button';
    fromBtn.append(
      htmlEl(doc, 'span', '', `${fromOrg.label}·${resolveFieldLabel(edge.fromField)}`),
      htmlEl(doc, 'span', 'vb-mono vb-section-sub', typeof fromVal === 'number' ? formatNumberValue(fromVal) : '—'),
    );
    fromBtn.addEventListener('click', () => onSelectPart?.(edge.fromPart));

    const toBtn = htmlEl(doc, 'button', 'vb-organ-chip');
    toBtn.type = 'button';
    toBtn.append(
      htmlEl(doc, 'span', '', `${toOrg.label}·${resolveFieldLabel(edge.toField)}`),
      htmlEl(doc, 'span', 'vb-mono vb-section-sub', typeof toVal === 'number' ? formatNumberValue(toVal) : '—'),
    );
    toBtn.addEventListener('click', () => onSelectPart?.(edge.toPart));

    const row = htmlEl(doc, 'div', 'vb-compact-flow-row');
    row.append(fromBtn, htmlEl(doc, 'span', 'vb-mount-arrow', '→'), toBtn);
    const unitBadge = htmlEl(doc, 'span', 'vb-badge vb-mono', edge.unit || '—');
    card.append(row, unitBadge);
    wrap.appendChild(card);
  }
  return wrap;
}

