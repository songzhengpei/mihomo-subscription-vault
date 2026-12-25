export interface ConsoleUiOptions {
  authRequired: boolean;
  demoMode?: boolean;
}

/**
 * Distinct Swiss-precision routing emblem (three-branch edge node topology)
 * intentionally separate from the warm terracotta three-leaf Vault mark so
 * the user can tell the local iStoreOS router console apart in 0.2 seconds.
 */
const ROUTER_EMBLEM = `<rect x="2" y="2" width="36" height="36" rx="10" fill="#0f1722"/>
<path d="M10.5 20h6.2c1.6 0 2.9-.8 3.9-2.1l2.8-3.8c.9-1.2 2.2-1.8 3.7-1.8h2.4" stroke="#2dd4bf" stroke-width="2.4" stroke-linecap="round" fill="none"/>
<path d="M10.5 20h19" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round" fill="none"/>
<path d="M10.5 20h6.2c1.6 0 2.9.8 3.9 2.1l2.8 3.8c.9 1.2 2.2 1.8 3.7 1.8h2.4" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round" fill="none"/>
<circle cx="10.5" cy="20" r="2.7" fill="#f8fafc"/>
<circle cx="29.5" cy="12.3" r="2.5" fill="#2dd4bf"/>
<circle cx="29.5" cy="20" r="2.5" fill="#38bdf8"/>
<circle cx="29.5" cy="27.7" r="2.5" fill="#cbd5e1"/>`;

export function renderConsoleIconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">${ROUTER_EMBLEM}</svg>`;
}

export function renderManifestJson(): string {
  return JSON.stringify(
    {
      name: "Edge 控制台 · iStoreOS",
      short_name: "Edge 路由",
      description: "iStoreOS 本地 Edge Builder 节点检测、变更清单审阅与安全发布控制台",
      start_url: "/",
      display: "standalone",
      background_color: "#f2f5f8",
      theme_color: "#0e7490",
      icons: [
        {
          src: "/icon.svg",
          sizes: "any",
          type: "image/svg+xml",
          purpose: "any maskable",
        },
      ],
    },
    null,
    2,
  );
}

const STYLES = `
:root {
  color-scheme: light;
  /* Cool mineral slate & petrol-teal instrument palette — visually distinct from Vault */
  --bg: #f2f5f8;
  --surface: #ffffff;
  --surface-sub: #f7f9fb;
  --surface-muted: #ebf0f5;
  --border: #dce3ec;
  --border-soft: #e8eef4;
  --ink: #0f1722;
  --ink-2: #3b4a5e;
  --ink-3: #64748b;
  --ink-4: #8796aa;
  --strong: #0f1722;
  --strong-ink: #f8fafc;
  --teal: #0e7490;
  --teal-bright: #0891b2;
  --ok: #166534;
  --warn: #a16207;
  --bad: #be123c;
  --teal-soft: color-mix(in srgb, var(--teal-bright) 10%, var(--surface));
  --ok-soft: color-mix(in srgb, var(--ok) 10%, var(--surface));
  --warn-soft: color-mix(in srgb, var(--warn) 11%, var(--surface));
  --bad-soft: color-mix(in srgb, var(--bad) 10%, var(--surface));
  --shadow-card: 0 1px 2px rgba(15, 23, 34, 0.04), 0 10px 26px -18px rgba(15, 23, 34, 0.12);
  --shadow-sheet: 0 -12px 38px rgba(15, 23, 34, 0.18);
  --mono: 'SFMono-Regular', 'JetBrains Mono', 'Cascadia Mono', Consolas, monospace;
  --sans: 'PingFang SC', 'HarmonyOS Sans SC', 'MiSans', 'Noto Sans CJK SC', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --radius-card: 16px;
  --radius-control: 11px;
  --radius-pill: 7px;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #0c1116;
  --surface: #131a22;
  --surface-sub: #18212b;
  --surface-muted: #1e2936;
  --border: #253342;
  --border-soft: #1d2834;
  --ink: #eef3f8;
  --ink-2: #b4c2d1;
  --ink-3: #7f91a6;
  --ink-4: #5d6f85;
  --strong: #e8f1f8;
  --strong-ink: #0c1116;
  --teal: #2dd4bf;
  --teal-bright: #14b8a6;
  --ok: #6ee7b7;
  --warn: #fbbf24;
  --bad: #fb7185;
  --teal-soft: color-mix(in srgb, var(--teal) 14%, var(--surface));
  --ok-soft: color-mix(in srgb, var(--ok) 13%, var(--surface));
  --warn-soft: color-mix(in srgb, var(--warn) 13%, var(--surface));
  --bad-soft: color-mix(in srgb, var(--bad) 13%, var(--surface));
  --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.34), 0 14px 32px -18px rgba(0, 0, 0, 0.56);
  --shadow-sheet: 0 -14px 44px rgba(0, 0, 0, 0.65);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {
    color-scheme: dark;
    --bg: #0c1116;
    --surface: #131a22;
    --surface-sub: #18212b;
    --surface-muted: #1e2936;
    --border: #253342;
    --border-soft: #1d2834;
    --ink: #eef3f8;
    --ink-2: #b4c2d1;
    --ink-3: #7f91a6;
    --ink-4: #5d6f85;
    --strong: #e8f1f8;
    --strong-ink: #0c1116;
    --teal: #2dd4bf;
    --teal-bright: #14b8a6;
    --ok: #6ee7b7;
    --warn: #fbbf24;
    --bad: #fb7185;
    --teal-soft: color-mix(in srgb, var(--teal) 14%, var(--surface));
    --ok-soft: color-mix(in srgb, var(--ok) 13%, var(--surface));
    --warn-soft: color-mix(in srgb, var(--warn) 13%, var(--surface));
    --bad-soft: color-mix(in srgb, var(--bad) 13%, var(--surface));
    --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.34), 0 14px 32px -18px rgba(0, 0, 0, 0.56);
    --shadow-sheet: 0 -14px 44px rgba(0, 0, 0, 0.65);
  }
}

* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14.5px/1.55 var(--sans);
  -webkit-font-smoothing: antialiased;
  font-variant-numeric: tabular-nums;
  -webkit-tap-highlight-color: transparent;
}
[hidden] { display: none !important; }
h1, h2, h3, p, ul, ol { margin: 0; }
button, input { font: inherit; color: inherit; }
button {
  cursor: pointer;
  border: 0;
  background: transparent;
  padding: 0;
  touch-action: manipulation;
  transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease, transform 0.1s ease;
}
button:active:not(:disabled) { transform: scale(0.988); }
button:disabled { opacity: 0.45; cursor: not-allowed; }
button:focus:not(:focus-visible) { outline: none; }
button:focus-visible, input:focus-visible {
  outline: 2px solid var(--teal-bright);
  outline-offset: 2px;
}
.mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }

/* Signature Top Signal Bar + Masthead */
.mast {
  position: sticky;
  top: 0;
  z-index: 20;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-top: 2.5px solid var(--teal-bright);
  border-bottom: 1px solid var(--border);
}
.mast-inner {
  max-width: 680px;
  margin: 0 auto;
  height: 58px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.brand-mark { width: 28px; height: 28px; flex: none; }
.brand-text { display: flex; flex-direction: column; min-width: 0; }
.brand h1 {
  font-size: 16.5px;
  font-weight: 680;
  letter-spacing: -0.015em;
  line-height: 1.15;
}
.brand-loc {
  font-size: 11px;
  color: var(--teal);
  font-weight: 560;
  letter-spacing: 0.02em;
  line-height: 1.25;
}
.mast-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.icon-btn {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-2);
}
.icon-btn:hover { background: var(--surface-muted); color: var(--ink); }
.icon {
  width: 18px;
  height: 18px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: none;
}

/* Main Column */
.shell {
  max-width: 680px;
  margin: 0 auto;
  padding: 16px 14px calc(104px + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 14px;
}
@media (min-width: 640px) {
  .shell { padding: 24px 20px 108px; gap: 18px; }
}

/* Precision Panel */
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card), inset 0 1px 0 rgba(255, 255, 255, 0.55);
  overflow: hidden;
}
:root[data-theme='dark'] .panel {
  box-shadow: var(--shadow-card), inset 0 1px 0 rgba(255, 255, 255, 0.04);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) .panel {
    box-shadow: var(--shadow-card), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  }
}
.panel-pad { padding: 18px; }
@media (min-width: 640px) { .panel-pad { padding: 22px; } }

/* Control Deck Hero */
.deck-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.deck-kicker {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-3);
  letter-spacing: 0.03em;
}
.deck-ver {
  font-size: 12px;
  color: var(--ink-2);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--teal-bright);
  flex: none;
}

.readout-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  background: var(--surface-sub);
  border: 1px solid var(--border-soft);
  border-radius: 12px;
  margin-bottom: 16px;
  overflow: hidden;
}
.readout-cell {
  padding: 11px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
@media (min-width: 400px) { .readout-cell { padding: 12px 13px; } }
.readout-cell + .readout-cell { border-left: 1px solid var(--border-soft); }
.readout-tag {
  font-size: 11px;
  color: var(--ink-3);
  display: flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.readout-code {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--teal);
  letter-spacing: 0.04em;
}
.readout-val {
  font-size: clamp(19px, 5.2vw, 23px);
  font-weight: 680;
  letter-spacing: -0.025em;
  line-height: 1.2;
  color: var(--ink);
  white-space: nowrap;
}
.readout-unit { font-size: 11.5px; font-weight: 450; color: var(--ink-3); margin-left: 3px; }

.action-stack { display: flex; flex-direction: column; gap: 10px; }
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: var(--radius-control);
  font-weight: 580;
  font-size: 14.5px;
  min-height: 44px;
  padding: 0 16px;
  white-space: nowrap;
}
.btn-primary {
  min-height: 48px;
  width: 100%;
  background: var(--strong);
  color: var(--strong-ink);
  box-shadow: 0 2px 8px rgba(15, 23, 34, 0.14);
}
.btn-primary:hover:not(:disabled) { opacity: 0.9; }
.btn-teal {
  min-height: 44px;
  background: var(--teal);
  color: #ffffff;
  box-shadow: 0 2px 10px color-mix(in srgb, var(--teal) 32%, transparent);
}
:root[data-theme='dark'] .btn-teal { color: #071318; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) .btn-teal { color: #071318; }
}
.btn-teal:hover:not(:disabled) { opacity: 0.92; }
.btn-secondary {
  background: var(--surface-sub);
  color: var(--ink);
  border: 1px solid var(--border);
  font-size: 13.5px;
}
.btn-secondary:hover:not(:disabled) { background: var(--surface-muted); }
.btn-ghost {
  background: transparent;
  color: var(--ink-2);
  border: 1px solid var(--border);
  font-size: 13.5px;
}
.btn-ghost:hover:not(:disabled) { background: var(--surface-sub); color: var(--ink); }
.action-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

/* Live Job Strip */
.job-strip {
  padding: 15px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.job-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.job-title {
  font-size: 14px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.spinner {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 2px solid var(--border);
  border-top-color: var(--teal-bright);
  animation: spin 0.8s linear infinite;
  flex: none;
}
@keyframes spin { to { transform: rotate(360deg); } }
.job-track {
  height: 3px;
  background: var(--surface-muted);
  border-radius: 99px;
  overflow: hidden;
  position: relative;
}
.job-bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 36%;
  background: var(--teal-bright);
  border-radius: 99px;
  animation: slide 1.4s ease-in-out infinite;
}
@keyframes slide {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(300%); }
}
.job-note { font-size: 12.5px; color: var(--ink-3); }

/* Drift Inspect Strip */
.inspect-strip {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inspect-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.inspect-list {
  list-style: none;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--ink-2);
}

/* Pills */
.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  font-size: 12px;
  font-weight: 580;
  line-height: 1.35;
  white-space: nowrap;
}
.pill-ok { background: var(--ok-soft); color: var(--ok); }
.pill-warn { background: var(--warn-soft); color: var(--warn); }
.pill-bad { background: var(--bad-soft); color: var(--bad); }
.pill-teal { background: var(--teal-soft); color: var(--teal); }
.pill-neutral { background: var(--surface-muted); color: var(--ink-2); }

/* Review Checklist */
.checklist-head {
  padding: 18px 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-bottom: 1px solid var(--border-soft);
}
@media (min-width: 640px) { .checklist-head { padding: 20px 22px 16px; } }
.checklist-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.checklist-title-row h2 {
  font-size: 16px;
  font-weight: 660;
  letter-spacing: -0.015em;
}
.checklist-sub {
  font-size: 12px;
  color: var(--ink-3);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}

/* 3-Bucket Diagnosis Banner */
.diag-box {
  margin: 14px 18px 4px;
  padding: 14px 15px;
  border-radius: 12px;
  border-left: 3px solid var(--warn);
  background: var(--warn-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
@media (min-width: 640px) { .diag-box { margin: 16px 22px 4px; } }
.diag-box.cat-network { border-left-color: var(--warn); background: var(--warn-soft); }
.diag-box.cat-config { border-left-color: var(--teal-bright); background: var(--teal-soft); }
.diag-box.cat-code { border-left-color: var(--bad); background: var(--bad-soft); }
.diag-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.diag-cat { font-size: 12.5px; font-weight: 660; }
.diag-box.cat-network .diag-cat { color: var(--warn); }
.diag-box.cat-config .diag-cat { color: var(--teal); }
.diag-box.cat-code .diag-cat { color: var(--bad); }
.diag-code { font-size: 11.5px; color: var(--ink-3); }
.diag-headline { font-size: 14px; font-weight: 580; color: var(--ink); line-height: 1.5; }
.diag-suggestion { font-size: 13px; color: var(--ink-2); line-height: 1.5; }
.diag-evidence {
  margin-top: 2px;
  padding-left: 16px;
  font-size: 12.5px;
  color: var(--ink-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-wrap: anywhere;
}
.diag-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  flex-wrap: wrap;
}
.btn-copy-diag {
  min-height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 560;
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--border);
}
.btn-copy-diag:hover { background: var(--surface-muted); }

/* Topology Edge Sections */
.edge-list { display: flex; flex-direction: column; }
.edge-sec {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
@media (min-width: 640px) { .edge-sec { padding: 18px 22px; } }
.edge-sec + .edge-sec { border-top: 1px solid var(--border-soft); }
.edge-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.edge-id-wrap { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
.edge-num {
  flex: none;
  margin-top: 2px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--teal);
  background: var(--teal-soft);
  padding: 2px 7px;
  border-radius: 6px;
}
.edge-name {
  font-size: 15px;
  font-weight: 650;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.edge-desc { font-size: 12.5px; color: var(--ink-3); }
.edge-count { font-size: 12.5px; color: var(--ink-2); font-weight: 580; white-space: nowrap; }

.delta-row { display: flex; flex-wrap: wrap; gap: 6px; }
.delta-pill {
  font-size: 12px;
  font-weight: 540;
  padding: 2px 8px;
  border-radius: 7px;
  line-height: 1.4;
}
.delta-add { background: var(--ok-soft); color: var(--ok); }
.delta-rem { background: var(--bad-soft); color: var(--bad); text-decoration: line-through; }

.subgroup-list { display: flex; flex-direction: column; gap: 9px; }
.subgroup-row { display: flex; flex-direction: column; gap: 5px; }
.subgroup-label { font-size: 12px; color: var(--ink-3); font-weight: 540; }
.node-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.node-chip {
  font-size: 12.5px;
  color: var(--ink);
  background: var(--surface-sub);
  border: 1px solid var(--border-soft);
  padding: 3px 9px;
  border-radius: 7px;
  line-height: 1.35;
}
.edge-meta-line {
  font-size: 12px;
  color: var(--ink-3);
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
}

/* Expandable Details */
.accordions { border-top: 1px solid var(--border-soft); }
.acc-item { border-top: 1px solid var(--border-soft); }
.acc-item:first-child { border-top: 0; }
.acc-item summary {
  list-style: none;
  padding: 13px 18px;
  font-size: 13.5px;
  font-weight: 550;
  color: var(--ink-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  user-select: none;
}
@media (min-width: 640px) { .acc-item summary { padding: 14px 22px; } }
.acc-item summary::-webkit-details-marker { display: none; }
.acc-item summary:hover { color: var(--ink); background: var(--surface-sub); }
.acc-chevron { transition: transform 0.16s ease; color: var(--ink-4); }
.acc-item[open] .acc-chevron { transform: rotate(180deg); }
.acc-body { padding: 0 18px 16px; }
@media (min-width: 640px) { .acc-body { padding: 0 22px 18px; } }

.probe-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.probe-table th, .probe-table td {
  padding: 7px 6px;
  text-align: right;
  border-bottom: 1px solid var(--border-soft);
}
.probe-table th:first-child, .probe-table td:first-child { text-align: left; padding-left: 0; }
.probe-table th:last-child, .probe-table td:last-child { padding-right: 0; }
.probe-table th { color: var(--ink-3); font-weight: 540; font-size: 12px; }
.probe-table tr:last-child td { border-bottom: 0; }

.diff-list { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; }
.diff-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-soft);
}
.diff-row:last-child { border-bottom: 0; }

.report-trigger {
  width: 100%;
  padding: 13px 18px;
  border-top: 1px solid var(--border-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13.5px;
  font-weight: 560;
  color: var(--teal);
}
@media (min-width: 640px) { .report-trigger { padding: 14px 22px; } }
.report-trigger:hover { background: var(--teal-soft); }

/* Recent Runs */
.runs-head {
  padding: 14px 18px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
@media (min-width: 640px) { .runs-head { padding: 16px 22px 10px; } }
.runs-head h3 { font-size: 13.5px; font-weight: 620; color: var(--ink-2); }
.run-row {
  width: 100%;
  padding: 12px 18px;
  border-top: 1px solid var(--border-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
}
@media (min-width: 640px) { .run-row { padding: 13px 22px; } }
.run-row:hover { background: var(--surface-sub); }
.run-row.selected { background: var(--teal-soft); }
.run-row.selected .pill-teal {
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--teal) 28%, transparent);
}
.run-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.dot-ok { background: var(--ok); }
.dot-warn { background: var(--warn); }
.dot-bad { background: var(--bad); }
.run-id { font-size: 13px; color: var(--ink); font-weight: 540; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.run-time { font-size: 12px; color: var(--ink-3); }
.run-right { display: flex; align-items: center; gap: 6px; flex: none; }

/* Sticky Bottom Publish Dock */
.publish-dock {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 30;
  background: color-mix(in srgb, var(--surface) 94%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border-top: 1px solid var(--border);
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
}
.publish-dock-inner {
  max-width: 680px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.publish-summary { display: flex; flex-direction: column; min-width: 0; }
.publish-summary strong { font-size: 14px; font-weight: 640; color: var(--ink); }
.publish-summary span { font-size: 12px; color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Bottom Sheet / Modal */
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: rgba(10, 16, 24, 0.5);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0;
}
@media (min-width: 640px) { .backdrop { align-items: center; padding: 24px; } }
.sheet {
  width: 100%;
  max-width: 640px;
  max-height: 86vh;
  background: var(--surface);
  border-top: 1px solid var(--border);
  border-radius: 20px 20px 0 0;
  box-shadow: var(--shadow-sheet);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
@media (min-width: 640px) { .sheet { border: 1px solid var(--border); border-radius: 18px; } }
.sheet-head {
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sheet-head h3 { font-size: 16px; font-weight: 650; }
.sheet-body {
  padding: 16px 20px;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}
.sheet-foot {
  padding: 14px 20px calc(14px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-soft);
  display: grid;
  grid-template-columns: 1fr 1.4fr;
  gap: 10px;
}
.report-pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.62;
  color: var(--ink-2);
}
.confirm-kv {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px 16px;
  font-size: 13.5px;
  padding: 12px 14px;
  background: var(--surface-sub);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  margin-top: 12px;
}
.confirm-kv dt { color: var(--ink-3); }
.confirm-kv dd { margin: 0; color: var(--ink); text-align: right; }

/* Passcode Gate */
.gate {
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 18px;
}
.gate-card {
  width: 100%;
  max-width: 390px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-top: 3px solid var(--teal-bright);
  border-radius: 18px;
  padding: 28px 24px 24px;
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.gate-head { display: flex; flex-direction: column; gap: 6px; }
.gate-head .brand-mark { width: 34px; height: 34px; margin-bottom: 4px; }
.gate-head h1 { font-size: 21px; font-weight: 680; letter-spacing: -0.02em; }
.gate-head p { font-size: 13.5px; color: var(--ink-3); }
.field {
  width: 100%;
  min-height: 46px;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border);
  background: var(--surface-sub);
  font-size: 15px;
}
.field:focus {
  outline: none;
  border-color: var(--teal-bright);
  background: var(--surface);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--teal-bright) 15%, transparent);
}
.gate-err { font-size: 13px; color: var(--bad); }

.empty { padding: 28px 18px; text-align: center; color: var(--ink-3); font-size: 13.5px; }

.toast {
  position: fixed;
  left: 50%;
  bottom: calc(84px + env(safe-area-inset-bottom));
  transform: translateX(-50%) translateY(10px);
  z-index: 60;
  background: var(--strong);
  color: var(--strong-ink);
  padding: 9px 16px;
  border-radius: 99px;
  font-size: 13px;
  font-weight: 540;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.18s ease, transform 0.18s ease;
  max-width: calc(100vw - 32px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

@media (prefers-reduced-motion: reduce) {
  .spinner, .job-bar { animation: none; }
  * { transition: none !important; }
}
`;

export function renderConsoleHtml(options: ConsoleUiOptions): string {
  const bootConfig = JSON.stringify({
    authRequired: options.authRequired,
    demoMode: Boolean(options.demoMode),
  });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="description" content="iStoreOS 本地 Edge 控制台：节点探测、变更清单审阅、安全发布与三类失败诊断。" />
  <meta name="theme-color" content="#0e7490" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#0c1116" media="(prefers-color-scheme: dark)" />
  <title>Edge 控制台 · iStoreOS</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <script>try{const t=localStorage.getItem('eb-theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t;}catch{}</script>
  <style>${STYLES}</style>
</head>
<body>
  <!-- Passcode Gate -->
  <main id="gate-view" class="gate" hidden>
    <form id="login-form" class="gate-card" autocomplete="off">
      <div class="gate-head">
        <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">${ROUTER_EMBLEM}</svg>
        <h1>Edge 控制台</h1>
        <p>iStoreOS 本地路由器探针引擎 · 仅限家庭内网与 Tailscale 访问。</p>
      </div>
      <input id="passcode-input" class="field" type="password" inputmode="text" autocomplete="current-password" placeholder="请输入访问口令" required />
      <p id="login-error" class="gate-err" hidden></p>
      <button id="login-submit" class="btn btn-primary" type="submit">解锁控制台</button>
    </form>
  </main>

  <!-- Authenticated App -->
  <div id="app-view" hidden>
    <header class="mast">
      <div class="mast-inner">
        <div class="brand">
          <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">${ROUTER_EMBLEM}</svg>
          <div class="brand-text">
            <h1>Edge 控制台</h1>
            <span id="brand-sub" class="brand-loc">iStoreOS · 本地路由探针</span>
          </div>
        </div>
        <div class="mast-actions">
          <button id="theme-toggle" class="icon-btn" type="button" title="切换浅色 / 深色模式" aria-label="切换主题">
            <svg id="theme-icon-sun" class="icon" viewBox="0 0 24 24" hidden><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
            <svg id="theme-icon-moon" class="icon" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          </button>
          <button id="refresh-btn" class="icon-btn" type="button" title="刷新状态" aria-label="刷新状态">
            <svg class="icon" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>
          </button>
          <button id="logout-btn" class="icon-btn" type="button" title="锁定退出" aria-label="锁定退出" hidden>
            <svg class="icon" viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
          </button>
        </div>
      </div>
    </header>

    <main class="shell">
      <!-- 1. Control Deck & Live Readout -->
      <section class="panel panel-pad" aria-label="线上状态与操作">
        <div class="deck-head">
          <span class="deck-kicker">线上已验收基线</span>
          <span class="deck-ver">
            <span class="live-dot" aria-hidden="true"></span>
            <span id="live-version" class="mono">尚未验收</span>
            <span id="live-time"></span>
          </span>
        </div>

        <div class="readout-grid">
          <div class="readout-cell">
            <span class="readout-tag"><span class="readout-code mono">E01</span>主力</span>
            <span class="readout-val mono"><span id="stat-e1">—</span><span class="readout-unit">节点</span></span>
          </div>
          <div class="readout-cell">
            <span class="readout-tag"><span class="readout-code mono">E02</span>去广告</span>
            <span class="readout-val mono"><span id="stat-e2">—</span><span class="readout-unit">节点</span></span>
          </div>
          <div class="readout-cell">
            <span class="readout-tag"><span class="readout-code mono">E03</span>AI</span>
            <span class="readout-val mono"><span id="stat-e3">—</span><span class="readout-unit">节点</span></span>
          </div>
        </div>

        <div class="action-stack">
          <button id="btn-probe" class="btn btn-primary" type="button">
            <svg class="icon" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            <span>开始检测并生成清单</span>
          </button>
          <div class="action-row">
            <button id="btn-reuse" class="btn btn-secondary" type="button">
              <svg class="icon" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              <span>仅重套底板</span>
            </button>
            <button id="btn-inspect" class="btn btn-ghost" type="button">
              <svg class="icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <span>漂移巡检</span>
            </button>
          </div>
        </div>
      </section>

      <!-- 2. Live Running Job Strip -->
      <section id="job-panel" class="panel job-strip" hidden aria-live="polite">
        <div class="job-top">
          <span class="job-title"><span class="spinner" aria-hidden="true"></span><span id="job-label">正在执行检测…</span></span>
          <span id="job-elapsed" class="mono deck-kicker">00:00</span>
        </div>
        <div class="job-track"><div class="job-bar"></div></div>
        <p class="job-note">路由器后台异步运行中，锁屏或切换其他应用不会中断，切回自动同步结果。</p>
      </section>

      <!-- 3. Standalone Job Error / Diagnosis Strip -->
      <section id="job-error-panel" class="panel" hidden></section>

      <!-- 4. Inspect Result Strip -->
      <section id="inspect-panel" class="panel inspect-strip" hidden>
        <div class="inspect-head">
          <span id="inspect-badge" class="pill pill-ok">漂移巡检</span>
          <button id="inspect-close" class="icon-btn" type="button" aria-label="关闭巡检结果">
            <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <ul id="inspect-list" class="inspect-list"></ul>
      </section>

      <!-- 5. Review Checklist -->
      <section id="checklist-panel" class="panel" aria-label="变更确认清单">
        <div class="empty">正在读取最近检测记录…</div>
      </section>

      <!-- 6. Recent Runs -->
      <section id="runs-panel" class="panel" aria-label="历史检测记录" hidden>
        <div class="runs-head">
          <h3>最近记录</h3>
          <span class="deck-kicker">点击切换审阅</span>
        </div>
        <div id="runs-list"></div>
      </section>
    </main>

    <!-- Sticky Publish Dock -->
    <div id="publish-dock" class="publish-dock" hidden>
      <div class="publish-dock-inner">
        <div class="publish-summary">
          <strong id="dock-title">待确认发布</strong>
          <span id="dock-sub" class="mono"></span>
        </div>
        <button id="btn-open-publish" class="btn btn-teal" type="button">确认发布</button>
      </div>
    </div>
  </div>

  <!-- Confirm Publish Sheet -->
  <div id="publish-modal" class="backdrop" hidden>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div class="sheet-head">
        <h3 id="confirm-title">确认推送到 Vault</h3>
        <button id="confirm-close" class="icon-btn" type="button" aria-label="取消">
          <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="sheet-body">
        <p style="font-size:14px;color:var(--ink-2);line-height:1.55;">
          将严格上传这份已通过三层校验的不可变产物，发布后自动执行 <span class="mono">imm-main-sync</span> 校验与线上回读验收。
        </p>
        <dl id="confirm-kv" class="confirm-kv"></dl>
        <div id="publish-error-slot"></div>
      </div>
      <div class="sheet-foot">
        <button id="confirm-cancel" class="btn btn-ghost" type="button">先不发</button>
        <button id="confirm-go" class="btn btn-teal" type="button">确认发布此版本</button>
      </div>
    </div>
  </div>

  <!-- Full Report Sheet -->
  <div id="report-modal" class="backdrop" hidden>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="report-title">
      <div class="sheet-head">
        <h3 id="report-title">完整脱敏报告</h3>
        <div style="display:flex;align-items:center;gap:6px;">
          <button id="report-copy" class="btn-copy-diag" type="button">复制全文</button>
          <button id="report-close" class="icon-btn" type="button" aria-label="关闭报告">
            <svg class="icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      </div>
      <div class="sheet-body">
        <pre id="report-content" class="report-pre">加载中…</pre>
      </div>
    </div>
  </div>

  <div id="toast" class="toast" role="status" aria-live="polite"></div>

  <script>
  const BOOT = ${bootConfig};
  const state = {
    authenticated: !BOOT.authRequired,
    status: null,
    selectedRunId: null,
    selectedRun: null,
    pollTimer: null,
    elapsedTimer: null,
    lastHandledJobId: null,
    currentReportText: "",
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(successMsg || "已复制到剪贴板");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      toast(successMsg || "已复制到剪贴板");
    }
  }

  function formatTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return "今天 " + hm;
    return pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + hm;
  }

  function formatElapsed(startedIso) {
    const diff = Math.max(0, Math.floor((Date.now() - Date.parse(startedIso)) / 1000));
    const m = Math.floor(diff / 60);
    const s = diff % 60;
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({ ok: false, error: { code: "BAD_JSON", message: "响应解析失败" } }));
    if (res.status === 401 && path !== "/api/auth/login") {
      showGate();
      throw new Error("UNAUTHORIZED");
    }
    return { status: res.status, data };
  }

  function showGate() {
    state.authenticated = false;
    stopTimers();
    $("app-view").hidden = true;
    $("gate-view").hidden = false;
    $("passcode-input").focus();
  }

  function showApp() {
    state.authenticated = true;
    $("gate-view").hidden = true;
    $("app-view").hidden = false;
    $("logout-btn").hidden = !BOOT.authRequired;
    if (BOOT.demoMode) {
      $("brand-sub").textContent = "iStoreOS · 设计预览模式";
    }
  }

  function stopTimers() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (state.elapsedTimer) { clearInterval(state.elapsedTimer); state.elapsedTimer = null; }
  }

  function renderDiagnosisHtml(diag) {
    if (!diag) return "";
    const cat = diag.category === "network" ? "cat-network" : diag.category === "config" ? "cat-config" : "cat-code";
    const evidenceHtml = diag.evidence && diag.evidence.length
      ? '<ul class="diag-evidence">' + diag.evidence.slice(0, 6).map((item) => "<li>" + esc(item) + "</li>").join("") + "</ul>"
      : "";
    return (
      '<div class="diag-box ' + cat + '">' +
        '<div class="diag-head">' +
          '<span class="diag-cat">' + esc(diag.label) + "</span>" +
          '<span class="diag-code mono">' + esc(diag.code) + "</span>" +
        "</div>" +
        '<p class="diag-headline">' + esc(diag.headline) + "</p>" +
        '<p class="diag-suggestion">' + esc(diag.suggestion) + "</p>" +
        evidenceHtml +
        '<div class="diag-actions">' +
          '<button type="button" class="btn-copy-diag" data-copy-diag="' + esc(diag.diagnosticBundle) + '">复制脱敏诊断包</button>' +
        "</div>" +
      "</div>"
    );
  }

  function bindDiagCopyButtons(root) {
    root.querySelectorAll("[data-copy-diag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        copyText(btn.getAttribute("data-copy-diag") || "", "脱敏诊断包已复制，可直接粘贴发送");
      });
    });
  }

  function renderHero(status) {
    const lv = status.lastVerified;
    $("live-version").textContent = lv && lv.mainVersion ? lv.mainVersion : "尚未验收";
    $("live-time").textContent = lv && lv.verifiedAt ? "· " + formatTime(lv.verifiedAt) : "";
    $("stat-e1").textContent = lv && lv.counts ? String(lv.counts.edge01) : "—";
    $("stat-e2").textContent = lv && lv.counts ? String(lv.counts.edge02) : "—";
    $("stat-e3").textContent = lv && lv.counts ? String(lv.counts.edge03) : "—";

    const busy = (status.job && status.job.status === "running") || status.lockStatus === "active";
    $("btn-probe").disabled = busy;
    $("btn-reuse").disabled = busy || !lv;
    $("btn-inspect").disabled = busy;
  }

  function renderJob(job) {
    const panel = $("job-panel");
    const errPanel = $("job-error-panel");

    if (job && job.status === "running") {
      panel.hidden = false;
      errPanel.hidden = true;
      const labels = {
        probe: "正在执行完整节点检测与三层校验…",
        reuse: "正在快速重套宝塔底板并校验…",
        inspect: "正在执行零探测漂移巡检…",
      };
      $("job-label").textContent = labels[job.action] || "任务运行中…";
      $("job-elapsed").textContent = formatElapsed(job.startedAt);
      if (!state.elapsedTimer) {
        state.elapsedTimer = setInterval(() => {
          if (state.status && state.status.job && state.status.job.status === "running") {
            $("job-elapsed").textContent = formatElapsed(state.status.job.startedAt);
          }
        }, 1000);
      }
      if (!state.pollTimer) {
        state.pollTimer = setInterval(() => { void loadStatus(false); }, 2500);
      }
      return;
    }

    panel.hidden = true;
    stopTimers();

    if (job && job.id !== state.lastHandledJobId) {
      state.lastHandledJobId = job.id;
      if (job.action === "inspect" && job.inspectReport) {
        renderInspectResult(job.inspectReport);
      }
      if (job.status === "succeeded" && job.runId) {
        toast(job.message || "检测完成，请审阅变更清单");
        void selectRun(job.runId);
      } else if (job.status === "failed") {
        if (job.runId) {
          void selectRun(job.runId);
          errPanel.hidden = true;
        } else if (job.diagnosis) {
          errPanel.innerHTML = '<div style="padding-bottom:14px;">' + renderDiagnosisHtml(job.diagnosis) + "</div>";
          bindDiagCopyButtons(errPanel);
          errPanel.hidden = false;
        }
      }
    }
  }

  function renderInspectResult(report) {
    const panel = $("inspect-panel");
    const badge = $("inspect-badge");
    const list = $("inspect-list");
    const items = [];
    if (report.ok) {
      badge.className = "pill pill-ok";
      badge.textContent = "漂移巡检通过 · 节点无变动";
      items.push("已选节点与当前线上快照完全匹配，无需重测。");
    } else {
      badge.className = "pill pill-warn";
      badge.textContent = "发现节点漂移";
      for (const issue of (report.issues || []).slice(0, 8)) {
        items.push("[" + issue.code + "] " + issue.message);
      }
    }
    list.innerHTML = items.map((line) => "<li>" + esc(line) + "</li>").join("");
    panel.hidden = false;
  }

  function renderRunsList(runs) {
    const panel = $("runs-panel");
    const list = $("runs-list");
    if (!runs || runs.length === 0) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    list.innerHTML = runs.map((item) => {
      const dot = !item.validationOk || item.planStatus === "blocked"
        ? "dot-bad"
        : item.planStatus === "degraded"
          ? "dot-warn"
          : "dot-ok";
      const tag = item.isPublished
        ? '<span class="pill pill-ok">已上线</span>'
        : !item.validationOk || item.planStatus === "blocked"
          ? '<span class="pill pill-bad">已拦截</span>'
          : item.planStatus === "degraded"
            ? '<span class="pill pill-warn">降级</span>'
            : '<span class="pill pill-teal">待发布</span>';
      const selected = item.runId === state.selectedRunId ? " selected" : "";
      return (
        '<button type="button" class="run-row' + selected + '" data-run-id="' + esc(item.runId) + '">' +
          '<div class="run-left">' +
            '<span class="dot ' + dot + '"></span>' +
            '<div style="min-width:0;">' +
              '<div class="run-id mono">' + esc(item.runId) + "</div>" +
              '<div class="run-time">' + esc(formatTime(item.createdAt)) + "</div>" +
            "</div>" +
          "</div>" +
          '<div class="run-right">' + tag + "</div>" +
        "</button>"
      );
    }).join("");

    list.querySelectorAll("[data-run-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-run-id");
        if (id) void selectRun(id);
      });
    });
  }

  function renderChecklist(run) {
    const panel = $("checklist-panel");
    const dock = $("publish-dock");

    if (!run) {
      panel.innerHTML = '<div class="empty">还没有检测记录，点击上方「开始检测并生成清单」开始第一轮。</div>';
      dock.hidden = true;
      return;
    }

    let badgeClass = "pill-ok";
    let badgeText = "可发布 · 三层校验通过";
    if (run.isPublished) {
      badgeClass = "pill-ok";
      badgeText = "已发布上线";
    } else if (!run.validationOk || run.planStatus === "blocked") {
      badgeClass = "pill-bad";
      badgeText = "已拦截 · 禁止发布";
    } else if (run.planStatus === "degraded") {
      badgeClass = "pill-warn";
      badgeText = "存在降级 · 建议核对";
    } else if (run.previewOnly) {
      badgeClass = "pill-neutral";
      badgeText = "仅预览（缺少管理令牌）";
    }

    const modeLabel = run.mode === "reuse" ? "重套底板" : "完整检测";
    const numMap = { edge01: "01", edge02: "02", edge03: "03" };

    const edgesHtml = run.edges.map((edge) => {
      const statusBadge = edge.effectiveNodes === 0
        ? '<span class="pill pill-bad">0 节点</span>'
        : edge.frozen
          ? '<span class="pill pill-warn">已冻结沿用</span>'
          : edge.degraded
            ? '<span class="pill pill-warn">降级提示</span>'
            : "";

      const deltas = [];
      for (const n of edge.addedNodes) deltas.push('<span class="delta-pill delta-add">+ ' + esc(n) + "</span>");
      for (const n of edge.removedNodes) deltas.push('<span class="delta-pill delta-rem">− ' + esc(n) + "</span>");
      const deltaHtml = deltas.length ? '<div class="delta-row">' + deltas.join("") + "</div>" : "";

      const groupsHtml = edge.groups.length
        ? '<div class="subgroup-list">' +
            edge.groups.map((g) =>
              '<div class="subgroup-row">' +
                '<span class="subgroup-label">' + esc(g.label) + "（" + g.nodes.length + "）</span>" +
                '<div class="node-chips">' +
                  g.nodes.map((n) => '<span class="node-chip">' + esc(n) + "</span>").join("") +
                "</div>" +
              "</div>"
            ).join("") +
          "</div>"
        : '<p class="edge-desc">当前无独立选中节点。</p>';

      const metaHtml = edge.metaLines.length
        ? '<div class="edge-meta-line">' + edge.metaLines.map((m) => "<span>" + esc(m) + "</span>").join("") + "</div>"
        : "";

      return (
        '<div class="edge-sec">' +
          '<div class="edge-top">' +
            '<div class="edge-id-wrap">' +
              '<span class="edge-num mono">' + esc(numMap[edge.edge] || "E") + "</span>" +
              '<div>' +
                '<div class="edge-name">' + esc(edge.title) + " " + statusBadge + "</div>" +
                '<div class="edge-desc">' + esc(edge.subtitle) + "</div>" +
              "</div>" +
            "</div>" +
            '<span class="edge-count mono">' + edge.effectiveNodes + " 节点</span>" +
          "</div>" +
          deltaHtml +
          groupsHtml +
          metaHtml +
        "</div>"
      );
    }).join("");

    const probeEntries = Object.entries(run.probeStats || {}).filter(([, s]) => s && s.attempted > 0);
    const probeHtml = probeEntries.length
      ? '<table class="probe-table"><thead><tr><th>探针</th><th>PASS</th><th>FAIL</th><th>UNK</th><th>状态</th></tr></thead><tbody>' +
          probeEntries.map(([name, s]) =>
            "<tr>" +
              '<td class="mono">' + esc(name) + "</td>" +
              '<td class="mono">' + s.pass + "</td>" +
              '<td class="mono">' + s.fail + "</td>" +
              '<td class="mono">' + s.unknown + "</td>" +
              "<td>" + (s.tripped ? '<span class="pill pill-bad">熔断</span>' : '<span class="pill pill-ok">正常</span>') + "</td>" +
            "</tr>"
          ).join("") +
        "</tbody></table>"
      : '<p class="edge-desc">本次未执行实时网络探针（重套底板或缓存模式）。</p>';

    const diffChanged = run.diff && Array.isArray(run.diff.groups)
      ? run.diff.groups.filter((g) => g.status !== "unchanged")
      : [];
    const diffStatusMap = { added: ["新增", "pill-ok"], changed: ["修改", "pill-teal"], removed: ["移除", "pill-bad"] };
    const diffHtml = diffChanged.length
      ? '<div class="diff-list">' +
          diffChanged.map((g) => {
            const pair = diffStatusMap[g.status] || [g.status, "pill-neutral"];
            const fields = (g.fields || []).map((f) => f.field).join("、");
            return (
              '<div class="diff-row">' +
                '<div><strong style="font-weight:560;">' + esc(g.name) + '</strong>' +
                (fields ? '<div class="edge-desc">变动字段：' + esc(fields) + "</div>" : "") +
                "</div>" +
                '<span class="pill ' + pair[1] + '">' + pair[0] + "</span>" +
              "</div>"
            );
          }).join("") +
        "</div>"
      : '<p class="edge-desc">相对底板托管策略组无额外结构差异。</p>';

    const chevron = '<svg class="icon acc-chevron" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"/></svg>';

    panel.innerHTML =
      '<div class="checklist-head">' +
        '<div class="checklist-title-row">' +
          "<h2>本次变更清单</h2>" +
          '<span class="pill ' + badgeClass + '">' + badgeText + "</span>" +
        "</div>" +
        '<div class="checklist-sub">' +
          "<span>" + esc(formatTime(run.createdAt)) + "</span>" +
          "<span>" + esc(modeLabel) + "</span>" +
          '<span class="mono">' + esc(run.runId) + "</span>" +
        "</div>" +
      "</div>" +
      renderDiagnosisHtml(run.diagnosis) +
      '<div class="edge-list">' + edgesHtml + "</div>" +
      '<div class="accordions">' +
        '<details class="acc-item">' +
          "<summary><span>探针四态统计</span>" + chevron + "</summary>" +
          '<div class="acc-body">' + probeHtml + "</div>" +
        "</details>" +
        '<details class="acc-item">' +
          "<summary><span>托管组 Diff 明细（" + diffChanged.length + " 处变动）</span>" + chevron + "</summary>" +
          '<div class="acc-body">' + diffHtml + "</div>" +
        "</details>" +
      "</div>" +
      '<button type="button" id="btn-view-report" class="report-trigger">' +
        "<span>查看完整脱敏报告</span>" +
        '<svg class="icon" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>' +
      "</button>";

    bindDiagCopyButtons(panel);
    const reportBtn = $("btn-view-report");
    if (reportBtn) reportBtn.addEventListener("click", () => { void openReport(run.runId); });

    if (run.canPublish) {
      const totalAdded = run.edges.reduce((n, e) => n + e.addedNodes.length, 0);
      const totalRemoved = run.edges.reduce((n, e) => n + e.removedNodes.length, 0);
      $("dock-title").textContent =
        run.planStatus === "degraded" ? "存在降级 · 核对后可发布" : "通过三层校验 · 待确认发布";
      $("dock-sub").textContent =
        totalAdded || totalRemoved
          ? "节点变动 +" + totalAdded + " / −" + totalRemoved + " · " + formatTime(run.createdAt)
          : "底板与规则更新 · " + formatTime(run.createdAt);
      dock.hidden = false;
    } else {
      dock.hidden = true;
    }
  }

  async function selectRun(runId) {
    try {
      const { status, data } = await api("/api/runs/" + encodeURIComponent(runId));
      if (status === 200 && data.ok) {
        state.selectedRunId = runId;
        state.selectedRun = data.run;
        if (state.status && state.status.runs) renderRunsList(state.status.runs);
        renderChecklist(data.run);
      } else {
        toast((data && data.error && data.error.message) || "无法读取该记录，请重试");
      }
    } catch {
      toast("读取检测记录失败，请检查网络连接");
    }
  }

  async function loadStatus(autoSelectLatest = true) {
    try {
      const { status, data } = await api("/api/status");
      if (status !== 200 || !data.ok) return;
      state.status = data;
      renderHero(data);
      renderJob(data.job);
      renderRunsList(data.runs);

      if (autoSelectLatest) {
        const targetId = state.selectedRunId || (data.runs[0] && data.runs[0].runId) || null;
        if (targetId) {
          await selectRun(targetId);
        } else {
          renderChecklist(null);
        }
      }
    } catch {}
  }

  async function triggerJob(action) {
    try {
      const { status, data } = await api("/api/jobs", {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      if (status === 202 && data.ok) {
        $("job-error-panel").hidden = true;
        if (state.status) state.status.job = data.job;
        renderHero(state.status || { job: data.job, lastVerified: null, lockStatus: "none" });
        renderJob(data.job);
        toast("已在路由器后台启动任务");
      } else {
        toast((data.error && data.error.message) || "任务启动失败");
      }
    } catch {}
  }

  async function openReport(runId) {
    $("report-modal").hidden = false;
    $("report-content").textContent = "加载报告中…";
    try {
      const { status, data } = await api("/api/runs/" + encodeURIComponent(runId) + "/report");
      if (status === 200 && data.ok) {
        state.currentReportText = data.reportMd;
        $("report-content").textContent = data.reportMd;
      } else {
        $("report-content").textContent = "无法读取该记录的报告文件。";
      }
    } catch {
      $("report-content").textContent = "读取报告失败。";
    }
  }

  function openPublishConfirm() {
    const run = state.selectedRun;
    if (!run || !run.canPublish) return;
    const totalAdded = run.edges.reduce((n, e) => n + e.addedNodes.length, 0);
    const totalRemoved = run.edges.reduce((n, e) => n + e.removedNodes.length, 0);
    $("confirm-kv").innerHTML =
      "<dt>目标 Run</dt><dd class='mono'>" + esc(run.runId) + "</dd>" +
      "<dt>构建基线</dt><dd class='mono'>" + esc(run.baselineMainVersion || "—") + "</dd>" +
      "<dt>节点变动</dt><dd class='mono'>+" + totalAdded + " / −" + totalRemoved + "</dd>" +
      "<dt>方案状态</dt><dd>" + (run.planStatus === "degraded" ? "降级（已核对）" : "正常") + "</dd>";
    $("publish-error-slot").innerHTML = "";
    $("confirm-go").disabled = false;
    $("confirm-go").textContent = "确认发布此版本";
    $("publish-modal").hidden = false;
  }

  async function executePublish() {
    const run = state.selectedRun;
    if (!run) return;
    const btn = $("confirm-go");
    btn.disabled = true;
    btn.textContent = "正在推送并回读验收…";
    $("publish-error-slot").innerHTML = "";
    try {
      const { status, data } = await api("/api/runs/" + encodeURIComponent(run.runId) + "/publish", {
        method: "POST",
        body: "{}",
      });
      if (status === 200 && data.ok) {
        $("publish-modal").hidden = true;
        toast("发布成功！版本 " + (data.publishedVersionId || "") + " 已上线");
        await loadStatus(true);
      } else {
        btn.disabled = false;
        btn.textContent = "重试发布";
        if (data.diagnosis) {
          $("publish-error-slot").innerHTML = renderDiagnosisHtml(data.diagnosis);
          bindDiagCopyButtons($("publish-error-slot"));
        } else {
          toast((data.error && data.error.message) || "发布失败");
        }
      }
    } catch {
      btn.disabled = false;
      btn.textContent = "重试发布";
      toast("发布请求失败");
    }
  }

  function syncThemeIcon() {
    const root = document.documentElement;
    const isDark =
      root.dataset.theme === "dark" ||
      (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
    $("theme-icon-sun").hidden = !isDark;
    $("theme-icon-moon").hidden = isDark;
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pass = $("passcode-input").value.trim();
    if (!pass) return;
    $("login-error").hidden = true;
    $("login-submit").disabled = true;
    try {
      const { status, data } = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ passcode: pass }),
      });
      if (status === 200 && data.ok) {
        $("passcode-input").value = "";
        showApp();
        await loadStatus(true);
      } else {
        $("login-error").textContent = (data.error && data.error.message) || "口令错误";
        $("login-error").hidden = false;
      }
    } finally {
      $("login-submit").disabled = false;
    }
  });

  $("theme-toggle").addEventListener("click", () => {
    const root = document.documentElement;
    const isDark =
      root.dataset.theme === "dark" ||
      (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const next = isDark ? "light" : "dark";
    root.dataset.theme = next;
    try { localStorage.setItem("eb-theme", next); } catch {}
    syncThemeIcon();
  });

  syncThemeIcon();

  $("refresh-btn").addEventListener("click", () => {
    void loadStatus(true);
    toast("已刷新状态");
  });

  $("logout-btn").addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
    showGate();
  });

  $("btn-probe").addEventListener("click", () => { void triggerJob("probe"); });
  $("btn-reuse").addEventListener("click", () => { void triggerJob("reuse"); });
  $("btn-inspect").addEventListener("click", () => { void triggerJob("inspect"); });
  $("inspect-close").addEventListener("click", () => { $("inspect-panel").hidden = true; });
  $("btn-open-publish").addEventListener("click", openPublishConfirm);
  $("confirm-close").addEventListener("click", () => { $("publish-modal").hidden = true; });
  $("confirm-cancel").addEventListener("click", () => { $("publish-modal").hidden = true; });
  $("confirm-go").addEventListener("click", () => { void executePublish(); });
  $("report-close").addEventListener("click", () => { $("report-modal").hidden = true; });
  $("report-copy").addEventListener("click", () => {
    if (state.currentReportText) void copyText(state.currentReportText, "完整脱敏报告已复制");
  });
  $("publish-modal").addEventListener("click", (e) => {
    if (e.target === $("publish-modal")) $("publish-modal").hidden = true;
  });
  $("report-modal").addEventListener("click", (e) => {
    if (e.target === $("report-modal")) $("report-modal").hidden = true;
  });

  (async () => {
    const { data } = await api("/api/auth/me").catch(() => ({ data: { authenticated: false } }));
    if (data && data.authenticated) {
      showApp();
      await loadStatus(true);
    } else {
      showGate();
    }
  })();
  </script>
</body>
</html>`;
}
