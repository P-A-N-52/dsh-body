export const CORE_CSS = `
.vb-root {
  --vb-bg: #f7f7f5;
  --vb-surface: #ffffff;
  --vb-surface-2: #f1f1ee;
  --vb-surface-hover: #f5f5f2;
  --vb-border: rgba(24, 24, 27, 0.085);
  --vb-border-strong: rgba(24, 24, 27, 0.16);
  --vb-text: #18181b;
  --vb-muted: #6b707a;
  --vb-subtle: #9499a3;
  --vb-accent: #1d5cff;
  --vb-accent-soft: rgba(29, 92, 255, 0.09);
  --vb-success: #157f4b;
  --vb-success-soft: rgba(21, 127, 75, 0.10);
  --vb-warn: #b45309;
  --vb-warn-soft: rgba(180, 83, 9, 0.11);
  --vb-danger: #c62828;
  --vb-danger-soft: rgba(198, 40, 40, 0.10);
  --vb-shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04);
  --vb-font: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --vb-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace;

  box-sizing: border-box;
  container-type: inline-size;
  container-name: vb;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  width: 100%;
  background: var(--vb-bg);
  color: var(--vb-text);
  font-family: var(--vb-font);
  font-size: 13px;
  line-height: 1.5;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

.vb-root[data-color-scheme="dark"] {
  --vb-bg: #0e1014;
  --vb-surface: #15181f;
  --vb-surface-2: #1b2029;
  --vb-surface-hover: #1e242f;
  --vb-border: rgba(255, 255, 255, 0.08);
  --vb-border-strong: rgba(255, 255, 255, 0.16);
  --vb-text: #f1f3f6;
  --vb-muted: #8d96a6;
  --vb-subtle: #667082;
  --vb-accent: #5e97ff;
  --vb-accent-soft: rgba(94, 151, 255, 0.14);
  --vb-success: #42c982;
  --vb-success-soft: rgba(66, 201, 130, 0.14);
  --vb-warn: #efb046;
  --vb-warn-soft: rgba(239, 176, 70, 0.14);
  --vb-danger: #f06c6c;
  --vb-danger-soft: rgba(240, 108, 108, 0.14);
  --vb-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.25);
}

.vb-root.vb-host-dsh {
  --vb-bg: var(--dsw-alias-bg-base, #f7f7f5);
  --vb-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --vb-surface-2: var(--dsw-alias-bg-layer-2, #f1f1ee);
  --vb-border: var(--dsw-alias-border-l2, rgba(24, 24, 27, 0.085));
  --vb-text: var(--dsw-alias-label-primary, #18181b);
  --vb-muted: var(--dsw-alias-label-secondary, #6b707a);
  --vb-accent: var(--dsw-alias-brand-primary, #1d5cff);
  --vb-success: var(--dsw-alias-state-success-primary, #157f4b);
  --vb-warn: var(--dsw-alias-state-warn-primary, #b45309);
  --vb-danger: var(--dsw-alias-state-error-primary, #c62828);
}

.vb-root.vb-host-dsh[data-color-scheme="dark"] {
  --vb-bg: var(--dsw-alias-bg-base, #0e1014);
  --vb-surface: var(--dsw-alias-bg-layer-1, #15181f);
  --vb-surface-2: var(--dsw-alias-bg-layer-2, #1b2029);
  --vb-border: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.08));
  --vb-text: var(--dsw-alias-label-primary, #f1f3f6);
  --vb-muted: var(--dsw-alias-label-secondary, #8d96a6);
  --vb-accent: var(--dsw-alias-brand-primary, #5e97ff);
  --vb-success: var(--dsw-alias-state-success-primary, #42c982);
  --vb-warn: var(--dsw-alias-state-warn-primary, #efb046);
  --vb-danger: var(--dsw-alias-state-error-primary, #f06c6c);
}

.vb-root *, .vb-root *::before, .vb-root *::after {
  box-sizing: border-box;
}

.vb-mono {
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
}

.vb-num {
  font-variant-numeric: tabular-nums;
}

/* 顶部精简导航与状态栏 */
.vb-header {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 20px 8px;
  background: var(--vb-surface);
}

.vb-header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  flex-wrap: wrap;
}

.vb-header-selector {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  flex: 0 1 auto;
}

.vb-title-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.vb-select {
  appearance: none;
  background: var(--vb-surface-2);
  color: var(--vb-text);
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 4px 26px 4px 10px;
  font-size: 13px;
  font-weight: 600;
  max-width: 210px;
  cursor: pointer;
  background-image: linear-gradient(45deg, transparent 50%, var(--vb-muted) 50%), linear-gradient(135deg, var(--vb-muted) 50%, transparent 50%);
  background-position: calc(100% - 13px) 50%, calc(100% - 8px) 50%;
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.vb-select:hover {
  border-color: var(--vb-border-strong);
}

.vb-body-label {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-header-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--vb-muted);
  flex: 1 1 auto;
  min-width: 0;
}

.vb-status-dot-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 500;
  color: var(--vb-text);
  white-space: nowrap;
}

.vb-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--vb-subtle);
  flex-shrink: 0;
}

.vb-dot-ok { background: var(--vb-success); }
.vb-dot-warn { background: var(--vb-warn); }
.vb-dot-danger { background: var(--vb-danger); }
.vb-dot-accent { background: var(--vb-accent); }

.vb-header-sep {
  color: var(--vb-border-strong);
  user-select: none;
}

.vb-clock-readout {
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 600;
  color: var(--vb-text);
  letter-spacing: 0.01em;
}

.vb-actions-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.vb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--vb-border);
  background: transparent;
  color: var(--vb-text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease;
}

.vb-btn:hover {
  background: var(--vb-surface-2);
  border-color: var(--vb-border-strong);
}

.vb-btn.vb-btn-active {
  background: var(--vb-accent-soft);
  border-color: transparent;
  color: var(--vb-accent);
  font-weight: 600;
}

.vb-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.vb-btn-ghost {
  border-color: transparent;
  color: var(--vb-muted);
  padding: 0 7px;
  height: 26px;
}

.vb-btn-ghost:hover {
  color: var(--vb-text);
  background: var(--vb-surface-2);
  border-color: transparent;
}

.vb-btn-primary {
  background: var(--vb-accent);
  border-color: var(--vb-accent);
  color: #ffffff;
  font-weight: 600;
}

.vb-btn-primary:hover {
  opacity: 0.92;
  background: var(--vb-accent);
  border-color: var(--vb-accent);
}

.vb-btn-danger {
  background: var(--vb-danger-soft);
  border-color: transparent;
  color: var(--vb-danger);
}

.vb-status-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11.5px;
}

.vb-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  background: var(--vb-surface-2);
  color: var(--vb-muted);
  border: none;
  white-space: nowrap;
}

.vb-badge-ok {
  background: var(--vb-success-soft);
  color: var(--vb-success);
}

.vb-badge-warn {
  background: var(--vb-warn-soft);
  color: var(--vb-warn);
}

.vb-badge-danger {
  background: var(--vb-danger-soft);
  color: var(--vb-danger);
}

.vb-badge-accent {
  background: var(--vb-accent-soft);
  color: var(--vb-accent);
}

/* 标签导航 */
.vb-tabs {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 18px;
  background: var(--vb-surface);
  border-bottom: 1px solid var(--vb-border);
}

.vb-tab {
  position: relative;
  border: none;
  background: transparent;
  color: var(--vb-muted);
  font-size: 12.5px;
  font-weight: 500;
  padding: 8px 8px 9px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.14s ease;
}

.vb-tab:hover {
  color: var(--vb-text);
}

.vb-tab.vb-tab-active {
  color: var(--vb-text);
  font-weight: 650;
}

.vb-tab.vb-tab-active::after {
  content: "";
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 0;
  height: 2px;
  background: var(--vb-accent);
  border-radius: 2px 2px 0 0;
}

/* 主画布 */
.vb-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.vb-body > * {
  flex: 0 0 auto;
}

.vb-banner {
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface);
  font-size: 12px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.vb-banner-warn {
  background: var(--vb-warn-soft);
  border-color: transparent;
  color: var(--vb-warn);
}

.vb-banner-danger {
  background: var(--vb-danger-soft);
  border-color: transparent;
  color: var(--vb-danger);
}

/* ========================================================================
 * 总览首屏：编辑式精密遥测布局（含中性躯体空间分区热区图）
 * ======================================================================== */

.vb-overview-masthead {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px 20px;
  flex-wrap: wrap;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--vb-border);
}

.vb-hero-state-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.vb-hero-headline-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.vb-hero-state-word {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--vb-text);
  margin: 0;
}

.vb-hero-state-note {
  font-size: 13px;
  color: var(--vb-muted);
  font-weight: 450;
}

.vb-mount-strip {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--vb-muted);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  transition: color 0.14s ease;
}

.vb-mount-strip:hover {
  color: var(--vb-accent);
}

.vb-mount-strip strong {
  color: var(--vb-text);
  font-weight: 600;
}

.vb-mount-strip:hover strong {
  color: var(--vb-accent);
}

.vb-mount-arrow {
  color: var(--vb-subtle);
  font-weight: 400;
}

/* 活跃驱动条：克制细线胶囊 */
.vb-driver-rail {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.vb-driver-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 27px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface);
  color: var(--vb-text);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.vb-driver-chip:hover {
  border-color: var(--vb-border-strong);
  background: var(--vb-surface-hover);
}

.vb-driver-chip strong {
  font-weight: 600;
}

.vb-driver-chip span {
  color: var(--vb-muted);
  font-variant-numeric: tabular-nums;
}

.vb-driver-chip-danger {
  border-color: rgba(198, 40, 40, 0.25);
  background: var(--vb-danger-soft);
}

.vb-driver-chip-danger strong {
  color: var(--vb-danger);
}

.vb-driver-chip-warn {
  border-color: rgba(180, 83, 9, 0.24);
  background: var(--vb-warn-soft);
}

.vb-driver-chip-warn strong {
  color: var(--vb-warn);
}

/* 核心生命体征统一细线台账（Primary 大字号 + Secondary 紧凑次级行） */
.vb-vitals-ledger {
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  border-radius: 12px;
  box-shadow: var(--vb-shadow-sm);
  overflow: hidden;
  min-width: 0;
  max-width: 100%;
}

.vb-ledger-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 16px;
  border-bottom: 1px solid var(--vb-border);
}

.vb-eyebrow {
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.05em;
  color: var(--vb-muted);
  margin: 0;
  text-transform: uppercase;
}

.vb-vital-primary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  background: var(--vb-border);
  gap: 1px;
}

.vb-vital-secondary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-top: 1px solid var(--vb-border);
  background: var(--vb-border);
  gap: 1px;
}

.vb-vital-card {
  position: relative;
  background: var(--vb-surface);
  padding: 16px 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  transition: background-color 0.14s ease;
}

.vb-vital-card.vb-vital-secondary {
  padding: 12px 18px;
  gap: 3px;
  background: var(--vb-surface);
}

.vb-vital-card.vb-field-clickable {
  cursor: pointer;
}

.vb-vital-card.vb-field-clickable:hover {
  background: var(--vb-surface-hover);
}

.vb-vital-card.vb-field-selected {
  background: var(--vb-accent-soft);
}

.vb-vital-card.vb-field-selected::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 2px;
  background: var(--vb-accent);
}

.vb-vital-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.vb-vital-label {
  font-size: 12px;
  color: var(--vb-muted);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-vital-value-row {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.vb-vital-value {
  font-family: var(--vb-font);
  font-variant-numeric: tabular-nums;
  font-size: 31px;
  font-weight: 650;
  letter-spacing: -0.03em;
  line-height: 1.08;
  color: var(--vb-text);
}

.vb-vital-secondary .vb-vital-value {
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.vb-vital-unit {
  font-size: 12px;
  color: var(--vb-muted);
  font-weight: 450;
}

.vb-vital-sub {
  font-size: 11.5px;
  color: var(--vb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-vital-spark {
  margin-top: 6px;
}

.vb-delta-badge {
  display: inline-flex;
  align-items: center;
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  color: var(--vb-muted);
  white-space: nowrap;
}

.vb-delta-up {
  color: var(--vb-warn);
}

.vb-delta-down {
  color: var(--vb-accent);
}

/* 总览中段：非对称双栏（左：趋势聚焦 + 主观体感；右：近期动作与因果变动） */
.vb-overview-workspace {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.vb-overview-main-col,
.vb-overview-side-col {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

/* 无多余外框的编辑区块 */
.vb-editorial-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.vb-surface-panel {
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  border-radius: 12px;
  padding: 14px 16px;
  box-shadow: var(--vb-shadow-sm);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

/* 通用分区（保留给挂载/部位/时间轴/流向等详情页） */
.vb-section {
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  border-radius: 12px;
  padding: 14px 16px;
  box-shadow: var(--vb-shadow-sm);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}

.vb-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.vb-section-title {
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 0;
  color: var(--vb-text);
}

.vb-section-sub {
  font-size: 11.5px;
  color: var(--vb-muted);
}

/* 趋势聚焦快捷切换栏 */
.vb-trend-switcher {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.vb-trend-tab {
  border: none;
  background: transparent;
  color: var(--vb-muted);
  font-size: 11.5px;
  font-weight: 500;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.vb-trend-tab:hover {
  background: var(--vb-surface-2);
  color: var(--vb-text);
}

.vb-trend-tab.vb-trend-tab-active {
  background: var(--vb-accent-soft);
  color: var(--vb-accent);
  font-weight: 600;
}

/* 主观体感：开放式细线列表（去重框） */
.vb-sensation-list {
  display: flex;
  flex-direction: column;
}

.vb-sensation-item {
  border-top: 1px solid var(--vb-border);
  padding: 10px 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  border-radius: 0;
  background: transparent;
  transition: background-color 0.14s ease, padding-left 0.14s ease;
}

.vb-sensation-item:first-child {
  border-top: none;
  padding-top: 4px;
}

.vb-sensation-item:hover {
  background: var(--vb-surface-hover);
  padding-left: 8px;
  padding-right: 8px;
  border-radius: 7px;
}

.vb-sensation-item[data-selected="true"] {
  background: var(--vb-accent-soft);
  padding-left: 8px;
  padding-right: 8px;
  border-radius: 7px;
}

.vb-sensation-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.vb-sensation-name {
  font-weight: 550;
  font-size: 13px;
  color: var(--vb-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-sensation-val {
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--vb-text);
  flex-shrink: 0;
}

.vb-bar-track {
  height: 4px;
  border-radius: 999px;
  background: var(--vb-surface-2);
  overflow: hidden;
}

.vb-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--vb-accent);
  transition: width 0.2s ease;
}

.vb-bar-fill.vb-bar-calm {
  background: var(--vb-muted);
  opacity: 0.55;
}

.vb-bar-fill.vb-bar-warn {
  background: var(--vb-warn);
}

.vb-bar-fill.vb-bar-danger {
  background: var(--vb-danger);
}

/* 近期动作因果流：竖线时间轴 + 对齐数值变动行 */
.vb-causal-rail {
  display: flex;
  flex-direction: column;
}

.vb-causal-item {
  position: relative;
  padding: 0 0 14px 18px;
  border-left: 1px solid var(--vb-border);
  margin-left: 4px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.vb-causal-item:last-child {
  padding-bottom: 2px;
  border-left-color: transparent;
}

.vb-causal-node {
  position: absolute;
  left: -4.5px;
  top: 5px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--vb-success);
  border: 2px solid var(--vb-surface);
}

.vb-causal-node-warn { background: var(--vb-warn); }
.vb-causal-node-danger { background: var(--vb-danger); }

.vb-causal-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.vb-causal-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--vb-text);
}

.vb-causal-deltas {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.vb-delta-link {
  width: 100%;
  border: none;
  background: transparent;
  padding: 3px 6px;
  margin: 0 -6px;
  border-radius: 5px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--vb-muted);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.vb-delta-link:hover {
  background: var(--vb-surface-2);
  color: var(--vb-text);
}

.vb-delta-link-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-delta-link-val {
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--vb-text);
  white-space: nowrap;
  flex-shrink: 0;
}

/* 生理系统索引：细线建筑式目录（去掉彩虹顶边厚框） */
.vb-system-grid {
  display: grid;
  grid-template-columns: repeat(1, minmax(0, 1fr));
  border: 1px solid var(--vb-border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--vb-border);
  gap: 1px;
}

.vb-system-card {
  border: none;
  border-radius: 0;
  padding: 12px 14px;
  background: var(--vb-surface);
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: left;
  cursor: pointer;
  color: var(--vb-text);
  min-width: 0;
  transition: background-color 0.14s ease;
}

.vb-system-card:hover {
  background: var(--vb-surface-hover);
}

.vb-system-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.vb-system-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.vb-system-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--vb-text);
}

.vb-system-count {
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--vb-muted);
}

.vb-system-preview {
  font-size: 11.5px;
  color: var(--vb-muted);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 图表容器 */
.vb-chart-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.vb-chart-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}

.vb-chart-svg {
  width: 100%;
  height: auto;
  display: block;
  overflow: visible;
}

.vb-detail-svg {
  max-width: 100%;
}

.vb-topo-svg {
  max-width: 820px;
  margin: 0 auto;
}

.vb-flow-svg {
  max-width: 760px;
  margin: 0 auto;
}

.vb-chart-note {
  font-size: 11px;
  color: var(--vb-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

/* 过滤栏与输入 */
.vb-filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.vb-input {
  flex: 1 1 160px;
  min-width: 120px;
  height: 30px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--vb-border-strong);
  background: var(--vb-surface);
  color: var(--vb-text);
  font-size: 12.5px;
  transition: border-color 0.14s ease;
}

.vb-input:focus {
  outline: none;
  border-color: var(--vb-accent);
}

.vb-group-heading {
  font-size: 11px;
  font-weight: 650;
  color: var(--vb-muted);
  letter-spacing: 0.04em;
  margin: 6px 0 2px;
}

/* 部位页：克制细线卡片与主从结构 */
.vb-part-card {
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  border-radius: 10px;
  overflow: hidden;
  box-shadow: var(--vb-shadow-sm);
}

.vb-part-head {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--vb-text);
  padding: 10px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}

.vb-part-head:hover {
  background: var(--vb-surface-hover);
}

.vb-part-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex-wrap: wrap;
}

.vb-part-title {
  font-weight: 650;
  font-size: 13px;
}

.vb-part-id {
  font-family: var(--vb-mono);
  font-size: 11px;
  color: var(--vb-muted);
}

.vb-part-body {
  border-top: 1px solid var(--vb-border);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.vb-field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
  gap: 8px;
}

.vb-field-card {
  border: 1px solid var(--vb-border);
  border-radius: 8px;
  padding: 9px 11px;
  background: var(--vb-bg);
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.vb-field-card.vb-field-clickable {
  cursor: pointer;
}

.vb-field-card.vb-field-clickable:hover {
  border-color: var(--vb-border-strong);
  background: var(--vb-surface);
}

.vb-field-card.vb-field-selected {
  border-color: var(--vb-accent);
  background: var(--vb-accent-soft);
}

.vb-field-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.vb-field-name {
  font-size: 11.5px;
  color: var(--vb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-field-value-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.vb-field-value {
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 16px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vb-field-unit {
  font-family: var(--vb-mono);
  font-size: 11px;
  color: var(--vb-muted);
  flex-shrink: 0;
}

.vb-field-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: var(--vb-muted);
}

.vb-json-details {
  font-size: 11.5px;
}

.vb-json-details summary {
  cursor: pointer;
  color: var(--vb-accent);
  font-family: var(--vb-mono);
}

.vb-json-pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  font-family: var(--vb-mono);
  font-size: 11px;
  overflow-x: auto;
  max-height: 180px;
  white-space: pre-wrap;
  word-break: break-word;
}

.vb-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.vb-event-item {
  border-top: 1px solid var(--vb-border);
  padding: 10px 2px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.vb-event-item:first-child {
  border-top: none;
  padding-top: 2px;
}

.vb-event-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.vb-event-text {
  font-size: 12.5px;
  white-space: pre-wrap;
  word-break: break-word;
}

.vb-delta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}

.vb-flow-wrap {
  width: 100%;
  overflow-x: auto;
  background: var(--vb-bg);
  border: 1px solid var(--vb-border);
  border-radius: 9px;
  padding: 10px;
}

.vb-table-wrap {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
}

.vb-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.vb-table th, .vb-table td {
  text-align: left;
  padding: 7px 10px;
  border-bottom: 1px solid var(--vb-border);
}

.vb-table th {
  font-size: 11px;
  color: var(--vb-muted);
  font-weight: 600;
}

.vb-empty {
  padding: 20px 12px;
  text-align: center;
  color: var(--vb-muted);
  font-size: 12.5px;
}

.vb-footer {
  flex: 0 0 auto;
  padding: 7px 20px;
  background: var(--vb-surface);
  border-top: 1px solid var(--vb-border);
  font-size: 11px;
  color: var(--vb-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

/* 挂载卡片与器官芯片 */
.vb-mount-card {
  border: 1px solid var(--vb-border);
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--vb-bg);
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  max-width: 100%;
}

.vb-mount-card.vb-mount-card-active {
  border-color: var(--vb-border-strong);
  background: var(--vb-surface);
}

.vb-mount-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11.5px;
  color: var(--vb-muted);
}

.vb-organ-wall {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.vb-organ-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 6px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface);
  color: var(--vb-text);
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}

.vb-organ-chip:hover {
  border-color: var(--vb-accent);
  background: var(--vb-surface-hover);
}

.vb-origin-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
}

.vb-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 1px;
  background: var(--vb-border);
  border: 1px solid var(--vb-border);
  border-radius: 9px;
  overflow: hidden;
}

.vb-config-item {
  padding: 10px 12px;
  background: var(--vb-surface);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.vb-config-k {
  font-size: 11px;
  color: var(--vb-muted);
}

.vb-config-v {
  font-size: 13px;
  font-weight: 600;
  font-family: var(--vb-mono);
  font-variant-numeric: tabular-nums;
}

.vb-pill-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.vb-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface);
  color: var(--vb-muted);
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.12s ease, color 0.12s ease, background-color 0.12s ease;
}

.vb-pill:hover {
  border-color: var(--vb-border-strong);
  color: var(--vb-text);
}

.vb-pill.vb-pill-active {
  background: var(--vb-accent-soft);
  border-color: transparent;
  color: var(--vb-accent);
  font-weight: 600;
}

.vb-wide-only {
  display: block;
}

.vb-narrow-only {
  display: none;
}

/* 部位分层与宽屏主从导航 */
.vb-role-heading {
  font-size: 11px;
  font-weight: 650;
  color: var(--vb-muted);
  letter-spacing: 0.03em;
  margin: 2px 0 0;
}

.vb-meta-details {
  border: 1px dashed var(--vb-border-strong);
  border-radius: 8px;
  padding: 7px 10px;
  background: var(--vb-bg);
}

.vb-meta-details summary {
  cursor: pointer;
  font-size: 11.5px;
  color: var(--vb-muted);
  font-weight: 500;
}

.vb-meta-details[open] summary {
  margin-bottom: 8px;
}

.vb-frozen-badge {
  background: var(--vb-surface-2);
  color: var(--vb-muted);
  border: 1px dashed var(--vb-border-strong);
}

.vb-parts-master {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.vb-parts-sidebar {
  display: none;
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  border-radius: 12px;
  padding: 10px;
  max-height: 70vh;
  overflow-y: auto;
  position: sticky;
  top: 0;
  box-shadow: var(--vb-shadow-sm);
}

.vb-parts-nav-item {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--vb-text);
  padding: 5px 8px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.vb-parts-nav-item:hover {
  background: var(--vb-surface-2);
}

.vb-parts-nav-active {
  background: var(--vb-accent-soft);
  color: var(--vb-accent);
  font-weight: 600;
}

/* 窄屏折叠拓扑与流向卡片 */
.vb-compact-stage {
  border: 1px solid var(--vb-border);
  border-radius: 9px;
  padding: 9px 10px;
  background: var(--vb-bg);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.vb-compact-card {
  width: 100%;
  border: 1px solid var(--vb-border);
  border-radius: 7px;
  padding: 7px 9px;
  background: var(--vb-surface);
  color: var(--vb-text);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.vb-compact-card-active {
  border-color: var(--vb-accent);
  background: var(--vb-accent-soft);
}

.vb-compact-flow-card {
  border: 1px solid var(--vb-border);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--vb-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.vb-compact-flow-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

/* 配置与挂载编辑控制面（Phase 1） */
.vb-admin-tabs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.vb-form-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.vb-form-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
}

.vb-form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.vb-form-field .vb-input {
  flex: 0 0 auto;
  width: 100%;
  height: 32px;
}

.vb-form-field .vb-select {
  width: 100%;
  max-width: none;
  height: 32px;
  border: 1px solid var(--vb-border-strong);
  background-color: var(--vb-surface);
}

.vb-form-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--vb-text);
}

.vb-form-hint {
  font-size: 11px;
  color: var(--vb-muted);
}

.vb-form-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
}

.vb-form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 4px;
}

.vb-validation-box {
  border-radius: 8px;
  padding: 9px 11px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--vb-border);
}

.vb-validation-ok {
  background: var(--vb-success-soft);
  color: var(--vb-success);
  border-color: transparent;
}

.vb-validation-err {
  background: var(--vb-danger-soft);
  color: var(--vb-danger);
  border-color: transparent;
}

.vb-validation-warn {
  background: var(--vb-warn-soft);
  color: var(--vb-warn);
  border-color: transparent;
}

.vb-module-group {
  border: 1px solid var(--vb-border);
  border-radius: 9px;
  padding: 9px 11px;
  background: var(--vb-bg);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.vb-module-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 6px;
}

.vb-module-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 7px;
  border-radius: 6px;
  background: var(--vb-surface);
  border: 1px solid var(--vb-border);
  font-size: 11.5px;
  cursor: pointer;
}

.vb-param-row,
.vb-route-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--vb-bg);
  border: 1px solid var(--vb-border);
}

/* 窄侧栏（DSH 360px）容器查询自适应 */
@container vb (max-width: 520px) {
  .vb-wide-only {
    display: none !important;
  }

  .vb-narrow-only {
    display: flex !important;
    flex-direction: column;
    gap: 8px;
  }

  .vb-header {
    padding: 8px 10px 6px;
    gap: 4px;
  }

  .vb-header-top {
    row-gap: 6px;
    column-gap: 6px;
  }

  .vb-header-meta {
    order: 3;
    flex: 1 0 100%;
    font-size: 11px;
    gap: 6px;
  }

  .vb-tabs {
    padding: 0 8px;
    gap: 2px;
    overflow-x: auto;
  }

  .vb-tab {
    padding: 7px 7px 8px;
    font-size: 12px;
  }

  .vb-body {
    padding: 10px 10px 16px;
    gap: 12px;
  }

  .vb-footer {
    padding: 6px 10px;
  }

  .vb-section,
  .vb-surface-panel {
    padding: 11px 12px;
    border-radius: 10px;
  }

  .vb-overview-masthead {
    padding-bottom: 10px;
    gap: 8px;
  }

  .vb-hero-state-word {
    font-size: 21px;
  }

  .vb-hero-state-note {
    font-size: 12px;
  }

  .vb-ledger-head {
    padding: 8px 11px;
  }

  .vb-vital-primary-grid,
  .vb-vital-secondary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .vb-vital-card {
    padding: 11px 11px 10px;
    gap: 3px;
  }

  .vb-vital-card.vb-vital-secondary {
    padding: 9px 11px;
  }

  .vb-vital-value {
    font-size: 22px;
  }

  .vb-vital-secondary .vb-vital-value {
    font-size: 16px;
  }

  .vb-vital-spark {
    display: none;
  }

  .vb-field-grid {
    grid-template-columns: 1fr;
  }

  .vb-config-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .vb-select {
    max-width: 150px;
  }

  .vb-delta-link {
    flex-direction: column;
    gap: 1px;
  }
}

.vb-graph-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.vb-graph-readonly-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--vb-bg-subtle, rgba(100, 116, 139, 0.12));
  color: var(--vb-muted);
  border: 1px solid var(--vb-border);
}

.vb-graph-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
}

.vb-graph-stat {
  border: 1px solid var(--vb-border);
  border-radius: 9px;
  padding: 8px 10px;
  background: var(--vb-surface);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.vb-graph-stat-label {
  font-size: 11px;
  color: var(--vb-muted);
}

.vb-graph-stat-val {
  font-size: 16px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--vb-text);
}

.vb-graph-node-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 180px;
  overflow-y: auto;
  padding: 2px 0;
}

.vb-graph-node-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface);
  color: var(--vb-text);
  font-size: 12px;
  cursor: pointer;
}

.vb-graph-node-chip-active {
  border-color: var(--vb-accent);
  background: var(--vb-accent-soft, rgba(59, 130, 246, 0.12));
  font-weight: 600;
}

.vb-graph-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.vb-graph-pane {
  border: 1px solid var(--vb-border);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.vb-graph-edge-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.vb-graph-edge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 5px 7px;
  border-radius: 7px;
  border: 1px solid var(--vb-border);
}

.vb-graph-link-btn {
  border: 1px solid var(--vb-border);
  background: transparent;
  color: var(--vb-accent);
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 11.5px;
  cursor: pointer;
}

.vb-graph-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  border: 1px solid var(--vb-border);
  color: var(--vb-muted);
}

.vb-graph-pill-req {
  color: var(--vb-accent);
  border-color: var(--vb-accent);
}

.vb-graph-pill-warn {
  color: var(--vb-warn);
  border-color: var(--vb-warn);
}

.vb-body-map-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.vb-body-map-svg {
  width: 100%;
  max-width: 220px;
  height: auto;
  display: block;
  margin: 0 auto;
}

.vb-trait-matrix {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.vb-trait-node {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface-2);
  color: var(--vb-text);
  font-size: 12px;
  cursor: pointer;
}

.vb-trait-node:hover {
  border-color: var(--vb-border-strong);
  background: var(--vb-surface-hover);
}

.vb-trait-node-active {
  border-color: var(--vb-accent);
  background: var(--vb-accent-soft);
}

/* 室外天气快照卡片（总览与环境气候部位共用） */
.vb-outdoor-weather {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--vb-border);
  background: var(--vb-surface);
}

.vb-outdoor-weather-stale {
  border-color: var(--vb-warn);
}

.vb-weather-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.vb-weather-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--vb-text);
}

.vb-weather-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--vb-surface-2);
  color: var(--vb-text-muted);
}

.vb-weather-badge-stale {
  background: var(--vb-warn-soft);
  color: var(--vb-warn);
}

.vb-weather-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: 6px 10px;
}

.vb-weather-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--vb-surface-2);
}

.vb-weather-metric-label {
  font-size: 11px;
  color: var(--vb-text-muted);
}

.vb-weather-metric-value {
  font-size: 13px;
  font-weight: 650;
  color: var(--vb-text);
  font-variant-numeric: tabular-nums;
}

.vb-weather-meta {
  font-size: 11px;
  color: var(--vb-text-muted);
}

@container vb (max-width: 520px) {
  .vb-graph-columns {
    grid-template-columns: 1fr;
  }
}

/* 中等宽度（640px+） */
@container vb (min-width: 640px) {
  .vb-system-grid {
    grid-template-columns: repeat(var(--vb-cols-md, 2), minmax(0, 1fr));
  }
}

/* 宽屏独立页 / DSH 宽窗（960px+） */
@container vb (min-width: 960px) {
  .vb-vital-primary-grid {
    grid-template-columns: repeat(var(--vb-cols, 4), minmax(0, 1fr));
  }

  .vb-vital-secondary-grid {
    grid-template-columns: repeat(var(--vb-cols, 4), minmax(0, 1fr));
  }

  .vb-overview-workspace {
    display: grid;
    grid-template-columns: minmax(0, 1.38fr) minmax(0, 1fr);
    gap: 18px;
    align-items: start;
  }

  .vb-system-grid {
    grid-template-columns: repeat(var(--vb-cols, 4), minmax(0, 1fr));
  }

  .vb-parts-master {
    display: grid;
    grid-template-columns: 228px minmax(0, 1fr);
    gap: 14px;
    align-items: start;
  }

  .vb-parts-sidebar {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .vb-form-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
`;
