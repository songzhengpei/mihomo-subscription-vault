import { theme } from "./identity.ts";

export const baseStyles =
  theme +
  `
:root {
  --radius-control: 10px;
  --control-height: 40px;
  --field-height: 44px;
}
@media (max-width: 760px) {
  :root { --control-height: 44px; }
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--paper);
  font:
    15px/1.55 -apple-system,
    BlinkMacSystemFont,
    'Segoe UI Variable Text',
    'Segoe UI',
    'PingFang SC',
    'Microsoft YaHei UI',
    'Microsoft YaHei',
    sans-serif;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
[hidden],
.brief {
  display: none !important;
}
.tab-content {
  display: none;
}
.tab-content.active {
  display: block;
}
button,
input,
select,
textarea {
  font: inherit;
  color: inherit;
  padding: 0;
  border: none;
  border-radius: var(--radius-control);
  background: transparent;
}
button,
select,
.file-drop {
  cursor: pointer;
  touch-action: manipulation;
}
button {
  white-space: nowrap;
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  font-weight: 500;
}
button:not(:disabled):hover {
  color: var(--ink);
  background: var(--quiet);
}
button:hover,
input:focus,
select:focus,
textarea:focus {
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    box-shadow 0.14s ease;
}
::selection {
  background: color-mix(in srgb, var(--accent-line) 23%, transparent);
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:focus-visible,
.file-input-hidden:focus-visible + .file-drop {
  outline: 2px solid var(--accent-line);
  outline-offset: 3px;
}
.icon {
  display: inline-block;
  flex: none;
  vertical-align: middle;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}
.mono,
code,
pre,
.time-cell span,
.node-cell,
.lib-date small,
.slug-cell,
.activity-time,
kbd,
#find-results small {
  font-family: var(--mono);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
h1,
h2,
h3,
h4,
p,
dl,
dd {
  margin: 0;
}
h1 {
  font-size: 30px;
  letter-spacing: -0.025em;
  line-height: 1.3;
  font-weight: 650;
}
h2 {
  font-size: 20px;
  letter-spacing: -0.4px;
}
h3 {
  font-size: 17px;
  font-weight: 600;
}
.sr,
.file-input-hidden {
  position: absolute;
  clip-path: inset(50%);
  width: 1px;
  height: 1px;
  overflow: hidden;
}
input,
textarea,
select {
  min-width: 0;
  width: 100%;
  min-height: var(--field-height);
  border: 1px solid color-mix(in srgb, var(--ink) 8%, var(--line));
  padding: 8px 12px;
  font-size: 15px;
  background: var(--menu);
  box-shadow: 0 1px 2px #24160206;
}
input::placeholder, textarea::placeholder { color: var(--muted); }
input:focus, select:focus, textarea:focus {
  outline: none;
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-line) 13%, transparent);
}
.btn {
  font-size: 14px;
  min-height: var(--control-height);
  border: 1px solid var(--line);
  padding: 8px 17px;
  gap: 7px;
  background: var(--menu);
}
.btn-primary,
.btn-danger {
  background: var(--strong);
  color: var(--paper);
  border-color: transparent;
  font-weight: 550;
  box-shadow: 0 2px 4px #19130810, inset 0 1px #ffffff1a;
}
.btn:active:not(:disabled) {
  transform: translateY(1px);
}
.btn-primary:not(:disabled):hover,
.btn-danger:not(:disabled):hover {
  color: var(--paper);
  background: var(--strong);
  opacity: 0.84;
}
.btn-danger,
.btn-danger:not(:disabled):hover {
  background: var(--bad);
  color: var(--paper);
}
@media (prefers-reduced-motion: reduce) {
  * {
    animation: none !important;
    transition: none !important;
  }
}
`;

export const styles =
  baseStyles +
  `
:root {
  --soft-accent: color-mix(in srgb, var(--accent-line) 9%, var(--menu));
  --surface: color-mix(in srgb, var(--quiet) 56%, var(--menu));
  -webkit-tap-highlight-color: color-mix(in srgb, var(--accent-line) 15%, transparent);
  --inset: 26px;
  --radius-card: 16px;
  --radius-inner: calc(var(--radius-card) - 1px);
  --radius-sheet: 20px;
  --radius-panel: 12px;
  --radius-badge: 8px;
  --row-main-width: 100px;
  --row-gap: 18px;
  --actions-width: calc(var(--row-main-width) + 3 * var(--row-gap) + 56px + 28px + 32px);
}
#main-screen {
  --gutter: max(var(--pad), (100% - 1100px) / 2);
  padding-bottom: calc(52px + env(safe-area-inset-bottom));
}
.mast,
nav,
.tools,
.headline,
.headline-actions,
.sheet-heading,
.modal-actions,
.activity-item,
.activity-controls,
.activity-tools,
.lib-filters,
.lib-toolbar,
.lib-heading,
.webdav-actions,
.backup-actions,
.feedback-line,
.line-summary,
.lib-picker {
  display: flex;
  align-items: center;
}
.mast {
  background: var(--menu);
  padding-inline: var(--gutter);
  height: 80px;
  border-bottom: 1px solid var(--line);
  gap: clamp(32px, 5vw, 72px);
}
.workspace {
  margin-inline: var(--gutter);
}
.home {
  color: var(--ink);
}
.home:hover,
.tab:not(:disabled):hover,
.feedback-line button:not(:disabled):hover {
  background: transparent !important;
}
nav {
  gap: clamp(18px, 2.4vw, 36px);
  height: 100%;
}
.tab {
  height: 100%;
  border-radius: 0;
  position: relative;
  gap: 8px;
  font-size: 16px;
  color: var(--sub);
  font-weight: 500;
}
.tab.active {
  color: var(--accent);
  font-weight: 650;
}
.tab.active:after {
  position: absolute;
  content: '';
  height: 3px;
  background: var(--accent-line);
  border-radius: 2px;
  bottom: -1px;
  left: 0;
  right: 0;
}
.tab small {
  position: absolute;
  left: calc(100% + 4px);
  top: calc(50% - 17px);
  font: 12px var(--mono);
  color: var(--bad);
}
.tools {
  margin-left: auto;
  gap: 8px;
  color: var(--sub);
}
.tools button {
  min-width: 34px;
}
.search-trigger {
  font-size: 14px;
  width: clamp(122px, 12vw, 174px);
  margin-right: 6px;
  padding: 0 10px;
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--muted);
}
kbd {
  margin-left: auto;
  text-align: center;
  background: var(--menu);
  font-size: 13px;
  color: var(--muted);
  line-height: 17px;
  min-width: 18px;
  border: 1px solid var(--line);
  border-radius: 3px;
}
.headline {
  justify-content: space-between;
  gap: 12px;
  margin: 46px 0 24px;
}
.headline-actions {
  gap: 12px;
}
#update-all-status:not(:empty) {
  color: var(--sub);
  font-size: 14px;
  margin-bottom: 12px;
  font-variant-numeric: tabular-nums;
}
.icon-btn {
  width: 36px;
}
.register,
.register thead,
.register tbody {
  width: 100%;
  display: block;
  border-spacing: 0;
}
.register tr,
.lib-row {
  display: grid;
  align-items: center;
  column-gap: 18px;
  border-bottom: 1px solid var(--line);
  grid-template-columns:
    minmax(0, 1.55fr) minmax(92px, 1fr) minmax(114px, 0.78fr) minmax(132px, 1.25fr)
    var(--actions-width);
  position: relative;
}
.register thead tr,
.lib-head {
  font-size: 13px;
  line-height: 24px;
  padding-block: 13px;
  background: var(--surface);
  border-radius: var(--radius-inner) var(--radius-inner) 0 0;
}
.register th,
.register td {
  padding: 0;
  text-align: left;
  font-weight: 400;
  min-width: 0;
}
.lib-head span:last-child {
  text-align: center;
}
@media (hover: hover) {
  .register tbody tr:not(.dragging):hover,
  .lib-row:not(.lib-head):hover {
    background: color-mix(in srgb, var(--quiet) 58%, transparent);
  }
}
.register tbody tr,
.lib-row:not(.lib-head) {
  padding-block: 20px;
}
.register tr.highlight,
.lib-row.highlight {
  background: var(--quiet);
}
.name-cell {
  display: flex;
  align-items: center;
  gap: 12px;
  position: relative;
}
.tile,
.folder,
.activity-glyph {
  display: grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-control);
}
.folder {
  color: #e77a32;
  background: color-mix(in srgb, currentColor 12%, var(--menu));
}
.tile {
  color: var(--accent);
  background: var(--soft-accent);
}
.lib-heading .tone-2 {
  color: light-dark(#2968b1, #89baff);
  background: color-mix(in srgb, #4286cf 12%, var(--menu));
}
.tone-0 { color: #bc8c39; }
.tone-2 { color: #4286cf; }
.tone-3 { color: #279988; }
.tone-4 { color: #668d52; }
.tone-5 { color: #8a8e9c; }
.tone-6 { color: #9272cf; }
.tone-7 { color: #ce6a72; }
#providers-list .empty,
#llm-keys-list:not(:empty),
#history-list:not(:empty),
.activity-card,
.backup-col,
.edge-overview,
.edge-checklist,
.register {
  border-radius: var(--radius-card);
  background: var(--menu);
  border: 1px solid var(--line);
  box-shadow: 0 2px 3px #30291104, 0 6px 20px #30291104;
}
.register tr,
.lib-row {
  padding-inline: var(--inset);
}
.register th,
.lib-head {
  color: var(--sub);
  font-weight: 500;
}
.register tbody tr:last-child,
.lib-row:last-child,
.activity-item:last-child {
  border-bottom: none;
  border-radius: 0 0 var(--radius-inner) var(--radius-inner);
}
.register .slug-cell {
  color: var(--muted);
}
.register .node-cell {
  font-weight: 600;
  color: var(--ink);
}
.register .time-cell span {
  color: var(--muted);
}
.name-cell b,
.lib-name strong,
.lib-version strong {
  display: block;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.15px;
  line-height: 1.48;
}
.lib-row small {
  display: block;
  color: var(--muted);
  font-size: 14px;
  line-height: 1.45;
  margin-top: 4px;
}
.grip {
  opacity: 0;
  position: absolute;
  left: -21px;
  top: 50%;
  transform: translateY(-50%);
  cursor: grab;
  color: var(--light);
}
tr[draggable='true']:hover .grip {
  opacity: 1;
}
.slug-cell,
.node-cell,
.time-cell,
.lib-date,
.lib-size {
  color: var(--sub);
  font-size: 14px;
}
.register .node-cell {
  font-size: 15px;
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.register .delivery {
  padding: 2px 7px;
  border-radius: 99px;
  min-height: 0;
  color: var(--sub);
  background: var(--quiet);
  font-family: system-ui, sans-serif;
  font-size: 12px;
  line-height: 20px;
  font-weight: 500;
}
.register button.delivery {
  color: var(--bad);
  background: color-mix(in srgb, var(--bad) 10%, var(--menu));
}
.register button.delivery:hover {
  color: var(--bad);
  background: color-mix(in srgb, var(--bad) 18%, var(--menu));
}
.time-cell span {
  margin-left: 6px;
}
.row-tools, .purpose {
  display: grid;
  align-items: center;
  gap: var(--row-gap);
  grid-template-columns: var(--row-main-width) 56px 28px 32px;
  font-size: 14px;
}
.purpose {
  grid-template-columns: var(--row-main-width) 1fr;
  font-size: inherit;
  text-align: center;
}
.row-pair {
  grid-template-columns: var(--row-main-width) max-content;
}
.row-tools button {
  position: relative;
  min-height: 39px;
  gap: 6px;
}
.row-tools button:active:not(:disabled) {
  transform: translateY(1px);
}
.row-tools button:not(:disabled):hover,
.row-tools [aria-expanded='true'],
.tab:not(.active):not(:disabled):hover {
  background: transparent;
  color: var(--accent);
}
.feedback-line button:hover {
  text-decoration: underline;
  text-underline-offset: 5px;
}
.row-tools .row-main {
  font-weight: 600;
  min-height: 35px;
  background: var(--soft-accent);
  color: var(--accent);
}
.row-main + button:before {
  content: '';
  width: 1px;
  height: 15px;
  background: var(--line);
  position: absolute;
  left: calc(-0.5 * var(--row-gap));
  top: 50%;
  transform: translateY(-50%);
}
.row-tools .row-main:not(:disabled):is(:hover, [aria-expanded='true']) {
  background: color-mix(in srgb, var(--accent-line) 16%, var(--menu));
}
.row-icon { color: var(--sub); }
.row-tools .row-danger:not(:disabled):hover {
  color: var(--bad);
}
.row-main svg {
  transition: transform 0.16s ease;
}
.tools .icon {
  width: 20px;
  height: 20px;
}
.sortable {
  cursor: grab;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
.sortable .feedback {
  cursor: auto;
  -webkit-user-select: text;
  user-select: text;
}
.dragging {
  opacity: 0.5;
  background: var(--quiet);
  cursor: grabbing;
}
.drop-before {
  box-shadow: inset 0 2px var(--ink);
}
.drop-after {
  box-shadow: inset 0 -2px var(--ink);
}
.empty,
.activity-empty {
  padding: 60px 16px;
  display: grid;
  justify-items: center;
  gap: 12px;
  text-align: center;
  color: var(--muted);
  font-size: 14px;
}
.empty strong,
.activity-empty strong {
  color: var(--ink);
  font-size: 17px;
  font-weight: 600;
}
.sub-menu {
  position: fixed;
  inset: auto;
  z-index: 120;
  background: var(--menu);
  color: var(--ink);
  padding: 5px;
  border: 1px solid var(--line);
  border-radius: var(--radius-panel);
  box-shadow:
    0 2px 5px #24190208,
    0 12px 40px #24190214;
  overflow: auto;
  max-width: calc(100vw - 20px);
  max-height: calc(100dvh - 26px);
  width: max-content;
  margin: 0;
}

.sub-menu button {
  display: flex;
  justify-content: flex-start;
  text-align: left;
  padding: 10px 14px;
  width: 100%;
  border-radius: var(--radius-control);
  gap: 12px;
  font-size: 14px;
  min-width: 158px;
}
.lib-picker small {
  display: block;
  color: var(--muted);
  font-weight: 400;
  font-size: 13px;
  margin-top: 2px;
}
.sub-menu hr {
  border: none;
  border-top: 1px solid var(--line);
  margin: 4px;
}
.danger,
.error {
  color: var(--bad) !important;
}
.feedback {
  grid-column: 1/-1;
}
.feedback:empty {
  display: none;
}
.feedback-line {
  color: var(--sub);
  font-size: 14px;
  gap: 22px;
  margin-top: 12px;
  line-height: 1.7;
}
.line-summary {
  gap: 9px;
  align-items: baseline;
  flex-wrap: wrap;
}
.line-summary .icon {
  align-self: center;
}
.line-summary b,
.line-summary .icon,
.activity-glyph,
.activity-result {
  color: var(--signal, var(--sub));
  font-weight: 600;
}
.line-summary span {
  font-size: 14px;
  color: var(--sub);
}
.state-success,
.activity-success {
  --signal: var(--ok);
}
.state-failure,
.activity-failure {
  --signal: var(--bad);
}
.state-partial,
.activity-partial {
  --signal: var(--warn);
}
.dismiss {
  margin-left: auto;
  flex: none;
  width: 32px;
  margin-right: -6px;
  color: var(--muted);
}
.row-main[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 7px 26px;
}
dt {
  color: var(--muted);
}
.activity-tools,
.lib-toolbar {
  justify-content: space-between;
}
.lib-toolbar {
  margin-bottom: 16px;
}
.activity-tools {
  padding: 14px var(--inset);
  background: var(--surface);
  border-bottom: 1px solid var(--line);
  border-radius: var(--radius-inner) var(--radius-inner) 0 0;
}
.activity-controls,
.lib-filters {
  gap: 12px;
  color: var(--muted);
  white-space: nowrap;
  font-size: 14px;
}
.activity-controls select {
  width: auto;
}
#activity-list ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.activity-item {
  gap: 14px;
  padding: 16px var(--inset);
  content-visibility: auto;
  contain-intrinsic-block-size: auto 84px;
  border-bottom: 1px solid var(--line);
}
.activity-title,
.activity-meta {
  display: block;
}
.activity-copy {
  min-width: 0;
}
.activity-title {
  font-size: 16px;
  font-weight: 600;
}
.activity-channel {
  display: inline-block;
  margin-inline-start: 8px;
  padding: 1px 6px;
  border-radius: var(--radius-badge);
  color: var(--sub);
  background: var(--quiet);
  font-size: 12px;
  font-weight: 500;
  vertical-align: middle;
  white-space: nowrap;
}
.activity-meta {
  font-size: 14px;
  color: var(--sub);
  margin-top: 4px;
}
.activity-time {
  flex: none;
  white-space: nowrap;
  margin-left: auto;
  font-size: 14px;
  color: var(--muted);
}
.activity-running { --signal: var(--accent); }
.activity-result,
.activity-glyph {
  background: color-mix(in srgb, var(--signal) 10%, var(--menu));
}
.activity-result {
  font-size: 13px;
  min-width: 76px;
  padding: 4px 8px;
  border-radius: var(--radius-badge);
  text-align: center;
  white-space: nowrap;
}
.lib-detail-list {
  background: var(--surface);
  border-radius: var(--radius-panel);
  padding: 16px 20px;
  gap: 10px 28px;
}
.lib-detail-list dd { color: var(--ink); }
.activity-running .activity-glyph svg,
.state-running .icon {
  animation: spin 1.5s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
.register .slug-cell,
.lib-name small {
  line-break: anywhere;
}
#sub-menu {
  overscroll-behavior: contain;
}

.sub-menu:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}
.sub-menu.client-options {
  width: min(250px, 100vw - 24px);
  padding: 6px;
}
.sub-menu button:not(:disabled):hover {
  background: var(--soft-accent);
  color: var(--accent);
}
.sub-menu button.danger:not(:disabled):hover {
  background: color-mix(in srgb, var(--bad) 9%, var(--menu));
}
.sub-menu button:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: -2px;
}
.sub-menu.client-options button {
  white-space: normal;
  flex-direction: row-reverse;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 10px 12px;
  font-size: 14px;
  line-height: 1.4;
  min-height: 44px;
  font-weight: 500;
}
.lib-key {
  grid-template-columns: minmax(0, 1.4fr) minmax(134px, 1fr) minmax(104px, 1fr) var(--actions-width);
}
.lib-name {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.lib-name small { font-size: 13px; margin-top: 1px; }
.lib-mask {
  justify-self: start;
  padding: 5px 10px;
  background: var(--surface);
  border-radius: var(--radius-badge);
  font-size: 15px;
  letter-spacing: 0.03em;
  color: var(--sub);
}
.lib-version {
  grid-template-columns: minmax(0, 1.4fr) minmax(98px, 0.9fr) minmax(80px, 0.8fr) var(--actions-width);
}
.lib-version small {
  font-size: 13px;
}
.lib-version .row-pair {
  grid-template-columns: var(--row-main-width) 56px;
}
.lib-current,
.lib-detail-name small {
  color: var(--muted);
  font-size: 12px;
  display: inline-block;
  margin-left: 10px;
  font-weight: 500;
}
.lib-filters select,
.activity-controls select {
  max-width: 250px;
  background: var(--menu);
  color: var(--ink);
  font-size: 14px;
}
.lib-detail-name {
  margin-bottom: 14px;
  font-size: 16px;
}
.lib-current {
  color: var(--ok);
  padding: 3px 7px;
  border-radius: var(--radius-badge);
  background: color-mix(in srgb, var(--ok) 10%, var(--menu));
}
.lib-detail-list { font-size: 14px; }
.return {
  margin: 30px 0 -28px;
  color: var(--muted);
  font-size: 14px;
}
.backup-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
  gap: 22px;
}
.backup-col {
  padding: 0 var(--inset) 24px;
  min-width: 0;
}
.lib-heading {
  gap: 13px;
  padding-block: 22px;
}
.lib-heading .tile {
  width: 46px;
  height: 46px;
  border-radius: var(--radius-panel);
}
.lib-heading h2 {
  font-weight: 600;
  font-size: 19px;
}
.lib-sync {
  border-top: 1px solid var(--line);
  padding-top: 21px;
}
.lib-sync + .lib-sync { margin-top: 22px; }
.lib-sync h3 { font-size: 16px; }
.webdav-actions,
.backup-actions {
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 16px;
}
.form-grid .full {
  grid-column: 1 / -1;
}
.lib-drop {
  margin-top: 16px;
  position: relative;
}
.file-drop {
  display: grid;
  justify-items: center;
  gap: 6px;
  font-size: 15px;
  padding: 38px 14px;
  border: 1.5px dashed color-mix(in srgb, var(--accent-line) 42%, var(--line));
  border-radius: var(--radius-panel);
  background: color-mix(in srgb, var(--soft-accent) 45%, var(--menu));
  color: var(--accent);
  text-align: center;
}
.file-drop svg {
  margin-bottom: 5px;
  width: 26px;
  height: 26px;
}
#import-file-name { font-weight: 600; }
.file-drop:is(.dragover, :hover, .has-file) {
  background: var(--soft-accent);
  border-color: var(--accent-line);
}
.file-drop.has-file { border-style: solid; }
.lib-picker {
  width: 100%;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
  text-align: left;
  justify-content: flex-start;
  white-space: normal;
}
.lib-picker span { min-width: 0; }
.lib-picker:last-child { border: 0; }
.lib-picker svg:first-child { color: var(--accent); }
.lib-picker svg:last-child {
  margin-left: auto;
}
.modal-overlay,
dialog::backdrop {
  background: rgba(20, 19, 15, 0.39);
}
.modal-overlay {
  position: fixed;
  inset: 0;
  container-type: size;
  z-index: 200;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 18px;
}
.modal-overlay.show { display: flex; }
body:has(.modal-overlay.show),
body:has(dialog[open]) { overflow: hidden; }
.modal,
dialog {
  --sheet-pad: 26px;
  background: var(--menu);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: var(--radius-sheet);
  padding: 0;
  overscroll-behavior: contain;
  max-height: calc(100dvh - 48px);
  width: min(100%, 540px);
  box-shadow: 0 22px 72px -20px #15100552, 0 4px 12px #1510050a;
}
.modal, dialog form {
  display: flex;
  flex-direction: column;
  overflow: clip;
}
.modal:focus { outline: none; }
.modal-sm { width: min(100%, 440px); }
.check-line {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--sub);
  font-size: 14px;
  min-height: 32px;
  cursor: pointer;
}
.check-line input {
  flex: none;
  margin: 0;
  width: 16px;
  height: 16px;
  min-height: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
.check-line input:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}
.sheet-body > .form-group + .check-line { margin-top: 14px; }
.dns-details {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 10px;
  font-size: 14px;
}
.dns-details dt { color: var(--muted); }
.dns-details dd { margin: 0; text-align: right; }
#dns-kind { color: var(--bad); font-weight: 600; }
#dns-hint {
  border-top: 1px solid var(--line);
  padding-top: 14px;
  color: var(--sub);
  font-size: 14px;
}
#shadowrocket-qr .sheet-body {
  text-align: center;
  overflow-wrap: anywhere;
}
.qr-switch {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 4px;
  margin-bottom: 16px;
  border-radius: 12px;
  background: var(--quiet);
}
.qr-switch button {
  font-size: 14px;
  color: var(--sub);
  border-radius: 9px;
}
.qr-switch button[aria-pressed=true] {
  background: var(--menu);
  color: var(--ink);
  font-weight: 600;
  box-shadow: 0 1px 4px #2416021a;
}
#qr-link-option { justify-content: center; margin: -4px auto 8px; }
#qr-name {
  display: block;
  font-size: 16px;
}
#qr-image {
  margin: 14px auto;
  width: min(100%, 320px);
}
#qr-image svg {
  display: block;
  margin: auto;
  max-width: 100%;
  aspect-ratio: 1;
  background: white;
  color-scheme: light;
  forced-color-adjust: none;
  border-radius: 8px;
}
#qr-summary {
  white-space: pre-line;
  font-size: 14px;
  line-height: 1.6;
}
.qr-note {
  margin-top: 8px;
  font-size: 13px;
  color: var(--sub);
}
#qr-manual { margin-top: 12px; }
dialog {
  width: min(440px, calc(100% - 36px));
  overflow: clip;
}
.modal h3,
dialog h3 {
  font-size: 20px;
  letter-spacing: -0.35px;
  min-width: 0;
  line-height: 1.4;
}
dialog form {
  max-height: calc(100dvh - 50px);
}
dialog p {
  overflow-y: auto;
  font-size: 15px;
  line-height: 1.8;
  color: var(--sub);
  white-space: pre-line;
}
dialog:has(.btn-danger) .tile {
  color: var(--bad);
  background: color-mix(in srgb, var(--bad) 10%, var(--menu));
}
.sheet-heading {
  gap: 12px;
  flex: none;
  padding: 18px var(--sheet-pad);
  border-bottom: 1px solid var(--line);
}
.sheet-heading .icon-btn {
  flex: none;
  margin-inline: auto -8px;
  color: var(--muted);
}
.sheet-body {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding-block: 24px;
  padding: 22px var(--sheet-pad);
}
.sheet-body > .form-group + .form-group {
  margin-top: 17px;
}
.modal-actions {
  gap: 10px;
  flex: none;
  justify-content: flex-end;
  padding: 16px var(--sheet-pad);
  border-top: 1px solid var(--line);
  background: var(--surface);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.form-group { min-width: 0; }
.form-group label, .modal-subtitle {
  display: block;
  color: var(--ink);
  font-weight: 550;
  margin: 0 0 7px;
  font-size: 14px;
}
option {
  background: var(--menu);
  color: var(--ink);
}
input:disabled {
  color: var(--muted);
  background: var(--surface);
}
input[type='file']:not(.file-input-hidden) {
  font-size: 14px;
  padding: 4px;
}
::file-selector-button {
  cursor: pointer;
  font: inherit;
  font-weight: 600;
  min-height: 34px;
  color: var(--accent);
  background: var(--soft-accent);
  border: 0;
  border-radius: calc(var(--radius-control) - 4px);
  padding: 0 12px;
  margin-right: 10px;
}
textarea {
  resize: vertical;
  font: 15px/1.5 var(--mono);
}
.secret-value {
  display: block;
  user-select: all;
  word-break: break-all;
  overflow-wrap: anywhere;
  font: 16px/1.7 var(--mono);
  padding: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}
.status-msg {
  display: none;
  white-space: pre-line;
  font-size: 14px;
  margin: 14px 0;
}
.status-msg.show {
  display: block;
  padding: 10px 13px;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, currentColor 8%, var(--menu));
}
.success {
  color: var(--ok);
}
.warning {
  color: var(--warn);
}
#toast {
  position: fixed;
  bottom: 30px;
  left: 50%;
  max-width: 90vw;
  width: max-content;
  transform: translateX(-50%);
  background: var(--strong);
  color: var(--paper);
  font-size: 14px;
  padding: 12px 20px;
  border-radius: var(--radius-panel);
  box-shadow: 0 5px 20px #2416021f;
  z-index: 400;
}
#toast:empty {
  display: none;
}
#toast[data-tone=ok]::before,
#toast[data-tone=warn]::before,
#toast[data-tone=error]::before {
  content: '';
  display: inline-block;
  margin-right: 9px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: light-dark(#92dfa1, #437f52);
}
#toast[data-tone=warn]::before { background: light-dark(#ffcc75, #a66512); }
#toast[data-tone=error]::before { background: light-dark(#ffa997, #a34839); }
#find-modal .modal {
  width: min(100%, 590px);
}
#find-results h4 {
  font-size: 13px;
  color: var(--muted);
  font-weight: 500;
  margin: 20px 0 6px;
}
#find-results button {
  display: flex;
  justify-content: flex-start;
  width: 100%;
  padding: 8px 10px;
  gap: 13px;
  min-height: 44px;
  white-space: normal;
  text-align: left;
}
#find-results button b {
  font-weight: 550;
}
#find-results small {
  color: var(--muted);
  font-size: 14px;
}
#find-results .tile {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-control);
}
#find-results button > .icon {
  margin-left: auto;
}
@media (max-width: 1080px) {
  .mast { gap: 24px; }
  .tab .icon { display: none; }
}
@media (max-width: 960px) {
  :root {
    --pad: 4vw;
    --inset: 16px;
    --row-main-width: 86px;
    --row-gap: 12px;
  }
  .mast { height: 74px; }
  .search-trigger {
    width: 106px;
    padding: 0 8px;
    gap: 6px;
  }
  .tools {
    gap: 4px;
  }
  .register tr,
  .lib-row {
    column-gap: 10px;
  }
  .register tr {
    grid-template-columns:
      minmax(0, 1.25fr) minmax(76px, 0.97fr) minmax(107px, 0.68fr) minmax(125px, 1.19fr)
      var(--actions-width);
  }
  .name-cell, .lib-name { gap: 8px; }
  .grip { left: -16px; }
  .folder, .lib-name .tile, .activity-glyph { width: 32px; height: 32px; }
  .lib-version {
    grid-template-columns: minmax(0, 1.25fr) 110px 85px var(--actions-width);
  }
}
@media (pointer: coarse) and (min-width: 761px) {
  .modal-overlay {
    padding-block: calc(var(--sheet-top, 0px) + 8px) calc(var(--sheet-bottom, 0px) + 8px);
  }
  .modal {
    max-height: 100%;
    min-height: 0;
  }
  .modal :is(input, select, textarea), .backup-col input {
    font-size: 16px;
  }
  .modal-actions .btn, .sheet-heading .icon-btn { min-height: 44px; }
  .sheet-heading .icon-btn { width: 44px; }
}
@media (max-width: 760px) {
  :root {
    --pad: clamp(12px, 4vw, 30px);
    --radius-card: 14px;
    --row-gap: clamp(6px, 2vw, 10px);
  }
  .mast {
    height: auto;
    flex-wrap: wrap;
    gap: 10px;
    padding-top: 14px;
  }
  .tools {
    gap: 4px;
    margin-right: -7px;
  }
  .tools button {
    width: 40px;
    height: 40px;
  }
  .search-trigger {
    background: none;
    border: 0;
    margin-right: 0;
  }
  .search-trigger span,
  .search-trigger kbd,
  .grip,
  .register thead,
  .lib-head,
  .tab > span:not(.brief) {
    display: none !important;
  }
  .brief {
    display: inline !important;
  }
  nav {
    width: 100%;
    order: 3;
    justify-content: space-between;
    height: 48px;
    gap: 8px;
  }
  .tab {
    font-size: 16px;
    min-width: 35px;
  }
  .tab small {
    left: auto;
    right: -10px;
    top: 0;
    font-size: 11px;
    line-height: 14px;
  }
  .headline {
    margin: 26px 0 16px;
    gap: 8px;
    flex-wrap: wrap;
  }
  h1 {
    font-size: 24px;
    letter-spacing: -0.5px;
  }
  .headline-actions {
    gap: 8px;
  }
  #update-all .icon { display: none; }
  .btn { padding: 7px 13px; }
  .register tbody tr:first-child,
  .lib-head + .lib-row {
    border-start-start-radius: var(--radius-inner);
    border-start-end-radius: var(--radius-inner);
  }
  .register tbody tr {
    grid-template-columns: minmax(0, 1fr) fit-content(55%);
    grid-template-areas: 'name slug' 'nodes date' 'actions actions' 'feedback feedback';
    padding: 16px 14px 9px;
    column-gap: 12px;
  }
  .name-cell {
    grid-area: name;
  }
  .register .name-cell b {
    font-size: 17px;
  }
  .register .node-cell {
    line-height: 1.6;
    font-family: inherit;
    font-size: 14px;
    grid-area: nodes;
    font-weight: 400;
    color: var(--muted);
  }
  .register .node-cell:has(.delivery) .brief { display: none !important; }
  .register .delivery { padding-inline: 6px; }
  .register .time-cell {
    grid-area: date;
    text-align: right;
    justify-self: end;
  }
  .register .time-cell:before {
    content: '更新于 ';
    font-size: 13px;
  }
  .register .time-cell span {
    margin-left: 1px;
  }
  .register .slug-cell {
    grid-area: slug;
    text-align: right;
    font-size: 14px;
    color: var(--muted);
  }
  .node-cell,
  .time-cell {
    margin: 6px 0 8px;
    color: var(--muted);
  }
  .action-cell {
    grid-area: actions;
  }
  .row-tools {
    grid-template-columns: minmax(86px, 1.5fr) minmax(68px, 1.15fr) minmax(48px, 0.92fr) 44px;
    padding: 4px 0 7px;
  }
  .row-tools.row-pair {
    grid-template-columns: 1fr 1fr;
  }
  .row-tools button, .row-tools .row-main {
    min-height: var(--control-height);
    border: 1px solid var(--line);
    gap: 4px;
  }
  .row-tools .row-main { border-color: transparent; }
  .row-tools button:not(:disabled):hover {
    background: var(--quiet);
  }
  .row-tools button:not(:disabled):is(:active, [aria-expanded='true']) {
    background: color-mix(in srgb, var(--accent-line) 16%, var(--menu));
    border-color: var(--accent-line);
  }
  .row-main + button:before { display: none; }
  .feedback {
    grid-area: feedback;
  }
  .feedback-line {
    margin: 0;
    gap: 10px;
    padding: 4px 0 6px;
    align-items: flex-start;
  }
  .line-summary {
    gap: 2px 6px;
    padding: 7px 0;
  }
  .line-summary .icon {
    width: 15px;
    height: 15px;
    align-self: auto;
    transform: translateY(2px);
  }
  .line-summary span {
    font-size: 13px;
  }
  .line-summary > span {
    flex-basis: 100%;
    padding-left: 21px;
  }
  .feedback-line button { min-height: 44px; }
  .feedback-line .dismiss {
    margin-right: -10px;
    width: 44px;
    flex: none;
  }
  dl {
    gap: 7px 17px;
  }
  .activity-item {
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr) auto;
    contain-intrinsic-block-size: auto 84px;
    gap: 5px 8px;
    align-items: center;
    padding: 16px 14px;
  }
  .activity-glyph {
    align-self: start;
    grid-row: 1/3;
  }
  .activity-copy { display: contents; }
  .activity-title { grid-area: 1 / 2; }
  .activity-meta {
    grid-area: 2 / 2;
    font-size: 13px;
    margin-top: 0;
  }
  .activity-time {
    grid-area: 2 / 3;
    margin: 0;
    justify-self: end;
    font-size: 13px;
  }
  .activity-result {
    grid-area: 1 / 3;
    justify-self: end;
    min-width: 0;
    padding: 3px 7px;
    font-size: 12px;
  }
  .lib-detail-list {
    padding: 13px;
    gap: 9px 14px;
    font-size: 13px;
  }
  .activity-tools .icon { display: none; }
  .activity-tools {
    gap: 8px;
    flex-wrap: wrap;
    padding: 10px 12px;
  }
  .activity-controls, .lib-filters { gap: 8px; }
  .lib-filters { min-width: 0; }
  #history-retry { flex: none; margin-left: 8px; }
  .lib-toolbar select,
  .activity-controls select {
    padding: 6px;
    width: auto;
  }
  .activity-tools .row-tools {
    grid-template-columns: repeat(2, minmax(76px, 1fr));
    margin-left: auto;
    padding: 0;
  }
  .lib-key, .lib-version {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 10px;
  }
  .lib-name strong, .lib-version strong, .activity-title { font-size: 17px; }
  .lib-key .lib-mask {
    padding: 4px 6px;
    font-size: 13px;
  }
  .lib-date, .lib-date small { font-size: 13px; }
  .lib-date small {
    display: inline;
    margin: 0 0 0 6px;
  }
  .lib-row .lib-date { grid-column: 1/-1; }
  .lib-key .lib-date:before { content: '更新于 '; }
  .lib-row .row-tools { grid-column: 1/-1; }
  .lib-version .lib-size {
    grid-column: 2;
    grid-row: 1;
    text-align: right;
  }
  .lib-row:not(.lib-head) { padding: 16px 14px 9px; }
  .backup-grid { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .backup-col { padding-bottom: 18px; }
  .lib-heading { padding-block: 17px; }
  .lib-heading h2 { font-size: 18px; }
  .lib-sync { padding-top: 17px; }
  .lib-sync + .lib-sync { margin-top: 17px; }
  .file-drop { padding-block: 22px; }
  .webdav-actions .btn, .backup-actions .btn {
    padding: 8px;
    flex: 1;
  }
  html:has(.modal-overlay.show) {
    overflow: hidden;
    overscroll-behavior: none;
  }
  .modal-overlay {
    padding: calc(var(--sheet-top, 0px) + max(8px, env(safe-area-inset-top))) 0 var(--sheet-bottom, 0px);
    align-items: flex-end;
    overflow: hidden;
  }
  .modal, dialog {
    --sheet-pad: clamp(16px, 5vw, 28px);
    max-height: 100%;
    min-height: 0;
    width: 100%;
    border-radius: var(--radius-sheet) var(--radius-sheet) 0 0;
    border: 0;
  }
  dialog {
    margin: auto 0 0;
    max-width: 100%;
  }
  dialog form { max-height: calc(100dvh - max(8px, env(safe-area-inset-top))); }
  .sheet-heading { padding-block: 10px; gap: 10px; }
  #find-modal .sheet-body {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  #find-value { flex: none; }
  #find-results {
    overflow-y: auto;
    overscroll-behavior: contain;
    margin-top: 8px;
  }
  #find-results button:focus-visible { outline-offset: -2px; }
  #find-results h4 { margin-top: 12px; }
  .sheet-heading h3 {
    font-size: 18px;
    max-height: 2.8em;
    overflow: auto;
  }
  .sheet-heading .tile { width: 34px; height: 34px; }
  .sheet-body {
    padding-block: 17px;
    scroll-padding-block: 28px;
  }
  .sheet-body:last-child {
    padding-bottom: calc(18px + env(safe-area-inset-bottom));
  }
  .sheet-body .form-group { scroll-margin-block: 8px; }
  .modal-actions {
    padding-block: 12px calc(12px + env(safe-area-inset-bottom));
  }
  .modal-actions .btn { flex: 1; }
  .modal-actions .btn + .btn { flex: 1.5; }
  #dns-recovery .modal-actions .btn { flex: 1; padding-inline: 6px; }
  .sheet-heading .icon-btn { width: 44px; min-height: 44px; }
  .form-grid { grid-template-columns: minmax(0, 1fr); }
  input, textarea, select { font-size: 16px; }
  .return {
    margin-top: 20px;
    margin-bottom: 0;
  }
  .return:not([hidden]) + .headline {
    margin-top: 18px;
  }
  .sub-menu button {
    min-height: 45px;
  }
  #toast {
    bottom: calc(12px + env(safe-area-inset-bottom));
  }
}
/* Use the space left above the keyboard, including when only the visual viewport shrinks. */
@container (height < 250px) {
  .sheet-heading { padding-block: 0; }
  .sheet-heading h3 { font-size: 17px; max-height: 44px; overflow: auto; }
  .sheet-body, .sheet-body:last-child { padding-block: 4px; }
  .modal-actions { padding-block: 2px; }
}
@media (max-width: 365px) {
  #add-provider .icon { display: none; }
  .register tbody tr { padding-inline: 10px; }
  .row-tools { font-size: 13px; gap: 5px; }
  h1 {
    font-size: 21px;
  }
  .tab {
    font-size: 15px;
  }
  .headline-actions {
    gap: 9px;
  }
  .btn {
    padding: 6px 9px;
    font-size: 13px;
  }
  .lib-row:not(.lib-head) { padding-inline: 10px; }
  .lib-key .lib-mask { font-size: 12px; }
  .activity-tools { padding-inline: 9px; }
  .activity-meta { grid-area: 2 / 2 / 3 / -1; }
  .activity-time { grid-area: 3 / 2 / 4 / -1; justify-self: start; }
  .activity-tools .row-tools { grid-template-columns: repeat(2, minmax(68px, 1fr)); }
  .register .node-cell,
  .register .time-cell,
  .register .time-cell span {
    font-size: 13px;
  }
  .feedback-line {
    gap: 3px;
  }
}

/* Edge Node Optimization panel (reuses Vault palette, cards, and spacing) */
.edge-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.edge-overview {
  margin-bottom: 20px;
  overflow: hidden;
}
.edge-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 20px var(--inset) 16px;
}
.edge-head-copy {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}
.edge-head-text {
  min-width: 0;
}
.edge-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.edge-title-row h2 {
  font-size: 18px;
  font-weight: 640;
  letter-spacing: -0.25px;
}
.edge-submeta {
  color: var(--muted);
  font-size: 13px;
  margin-top: 2px;
}
.edge-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 560;
  line-height: 1.2;
  padding: 4px 9px;
  border-radius: var(--radius-badge);
  background: var(--quiet);
  color: var(--sub);
  white-space: nowrap;
}
.edge-pill.tone-ok {
  color: var(--ok);
  background: color-mix(in srgb, var(--ok) 11%, var(--menu));
}
.edge-pill.tone-warn {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 13%, var(--menu));
}
.edge-pill.tone-bad {
  color: var(--bad);
  background: color-mix(in srgb, var(--bad) 11%, var(--menu));
}
.edge-pill.tone-accent {
  color: var(--accent);
  background: var(--soft-accent);
}
.edge-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--line);
  background: var(--surface);
}
.edge-kpi {
  padding: 15px var(--inset);
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.edge-kpi + .edge-kpi {
  border-left: 1px solid var(--line);
}
.edge-kpi-k {
  font-size: 13px;
  color: var(--sub);
  font-weight: 550;
}
.edge-kpi-v {
  font-size: 22px;
  line-height: 1.25;
  font-weight: 680;
  letter-spacing: -0.02em;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.edge-kpi-s {
  font-size: 12px;
  color: var(--muted);
}
.edge-banner {
  border-top: 1px solid var(--line);
  padding: 14px var(--inset);
  background: var(--menu);
}
.edge-running {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--radius-panel);
  background: var(--soft-accent);
  border: 1px solid color-mix(in srgb, var(--accent-line) 24%, var(--line));
}
.edge-spin {
  display: inline-flex;
  color: var(--accent);
  animation: edge-spin 1s linear infinite;
}
@keyframes edge-spin {
  to { transform: rotate(360deg); }
}
.edge-running-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.edge-running-copy strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}
.edge-running-copy span {
  font-size: 13px;
  color: var(--sub);
}
.edge-inspect-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  border-radius: var(--radius-panel);
  background: color-mix(in srgb, var(--ok) 9%, var(--menu));
  border: 1px solid color-mix(in srgb, var(--ok) 22%, var(--line));
  font-size: 14px;
}
.edge-inspect-strip.tone-warn {
  background: color-mix(in srgb, var(--warn) 10%, var(--menu));
  border-color: color-mix(in srgb, var(--warn) 26%, var(--line));
}
.edge-diag-wrap {
  padding: 14px var(--inset) 4px;
}
.edge-diag {
  padding: 14px 16px;
  border-radius: var(--radius-panel);
  border: 1px solid color-mix(in srgb, var(--bad) 26%, var(--line));
  background: color-mix(in srgb, var(--bad) 6%, var(--menu));
}
.edge-diag.tone-warn {
  border-color: color-mix(in srgb, var(--warn) 28%, var(--line));
  background: color-mix(in srgb, var(--warn) 7%, var(--menu));
}
.edge-diag-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.edge-diag-top strong {
  font-size: 15px;
  font-weight: 620;
  color: var(--ink);
}
.edge-diag-body {
  margin-top: 8px;
  font-size: 14px;
  color: var(--sub);
  line-height: 1.6;
}
.edge-diag-list {
  margin: 8px 0 0;
  padding-left: 18px;
  font-size: 13px;
  color: var(--sub);
  line-height: 1.65;
}
.edge-diag-foot {
  margin-top: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.edge-diag-code {
  font-size: 12px;
  color: var(--muted);
  word-break: break-all;
}
.edge-copy-diag {
  min-height: 34px;
  padding: 5px 12px;
  font-size: 13px;
}
.edge-checklist {
  overflow: hidden;
}
.edge-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px var(--inset);
  background: var(--surface);
  border-bottom: 1px solid var(--line);
}
.edge-toolbar-main {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
}
.edge-toolbar-side {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
#edge-run-select {
  width: auto;
  max-width: 100%;
  min-width: 240px;
  flex: 1;
}
.edge-run-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px var(--inset);
  border-bottom: 1px solid var(--line);
  background: var(--menu);
}
.edge-meta-chip {
  font-size: 13px;
  color: var(--sub);
  background: var(--quiet);
  padding: 4px 10px;
  border-radius: var(--radius-badge);
}
.edge-meta-chip.tone-ok {
  color: var(--ok);
  background: color-mix(in srgb, var(--ok) 10%, var(--menu));
}
.edge-meta-chip.tone-bad {
  color: var(--bad);
  background: color-mix(in srgb, var(--bad) 10%, var(--menu));
}
.edge-meta-chip.edge-meta-diff {
  color: var(--ink);
  font-weight: 550;
}
.edge-routes {
  display: flex;
  flex-direction: column;
}
.edge-route {
  padding: 18px var(--inset);
  border-bottom: 1px solid var(--line);
}
.edge-route:last-child {
  border-bottom: 0;
}
.edge-route-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.edge-route-id {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.edge-num {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-control);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  font-size: 14px;
  font-weight: 600;
  color: var(--accent);
  background: var(--soft-accent);
}
.edge-route-id strong {
  display: block;
  font-size: 16px;
  font-weight: 620;
  color: var(--ink);
  line-height: 1.35;
}
.edge-route-id p {
  font-size: 13px;
  color: var(--muted);
  margin-top: 1px;
}
.edge-route-stat {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.edge-node-total {
  font-size: 14px;
  color: var(--sub);
}
.edge-diff-rows {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.edge-diff-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 11px;
  border-radius: var(--radius-control);
  font-size: 13px;
}
.edge-diff-line.is-add {
  background: color-mix(in srgb, var(--ok) 9%, var(--menu));
  color: var(--ok);
}
.edge-diff-line.is-del {
  background: color-mix(in srgb, var(--bad) 9%, var(--menu));
  color: var(--bad);
}
.edge-diff-line b {
  flex: none;
  font-weight: 620;
}
.edge-diff-line span {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.edge-diff-line code {
  font-size: 12.5px;
  padding: 2px 7px;
  border-radius: 6px;
  background: color-mix(in srgb, currentColor 11%, var(--menu));
  color: var(--ink);
}
.edge-groups {
  margin-top: 12px;
}
.edge-groups summary {
  list-style: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--sub);
  padding: 4px 0;
  user-select: none;
}
.edge-groups summary::-webkit-details-marker {
  display: none;
}
.edge-groups summary .icon {
  transition: transform 0.14s ease;
}
.edge-groups[open] summary .icon {
  transform: rotate(90deg);
}
.edge-groups-body {
  margin-top: 10px;
  padding: 12px 14px;
  border-radius: var(--radius-panel);
  background: var(--surface);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.edge-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
  color: var(--sub);
  margin-bottom: 6px;
}
.edge-node-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.edge-node-chip {
  font-size: 12.5px;
  line-height: 1.35;
  padding: 3px 9px;
  border-radius: var(--radius-badge);
  background: var(--menu);
  border: 1px solid var(--line);
  color: var(--ink);
}
.edge-publish-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px var(--inset);
  border-top: 1px solid var(--line);
  background: var(--surface);
}
.edge-publish-note {
  font-size: 13.5px;
  color: var(--sub);
  line-height: 1.5;
}
.edge-empty-hint {
  font-size: 14px;
  color: var(--muted);
  margin-top: 6px;
  max-width: 380px;
}
.edge-report-pre {
  margin: 0;
  padding: 14px;
  border-radius: var(--radius-panel);
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--ink);
}
@media (max-width: 760px) {
  .edge-head-actions {
    width: 100%;
    display: grid;
    grid-template-columns: 1fr 1fr 1.25fr;
    gap: 8px;
  }
  .edge-head-actions .btn {
    padding-inline: 8px;
    font-size: 13.5px;
  }
  #edge-probe-btn .icon {
    display: none;
  }
  .edge-overview {
    margin-bottom: 14px;
  }
  .edge-card-head {
    padding: 14px;
  }
  .edge-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .edge-kpi {
    padding: 11px 10px;
    gap: 3px;
  }
  .edge-kpi-k {
    font-size: 12px;
    white-space: nowrap;
  }
  .edge-kpi-v {
    font-size: 17px;
    white-space: nowrap;
  }
  .edge-kpi-s {
    font-size: 11.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .edge-banner,
  .edge-diag-wrap {
    padding-inline: 14px;
  }
  .edge-toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding: 12px 14px;
  }
  .edge-toolbar-main {
    width: 100%;
  }
  .edge-toolbar-side {
    width: 100%;
    justify-content: space-between;
  }
  #edge-run-select {
    min-width: 0;
    width: 100%;
    font-size: 14px;
  }
  #edge-report-btn {
    min-height: 36px;
    padding: 6px 12px;
    font-size: 13px;
  }
  .edge-run-summary {
    padding: 10px 14px;
    gap: 6px;
  }
  .edge-meta-chip {
    font-size: 12px;
    padding: 3px 8px;
  }
  .edge-route {
    padding: 15px 14px;
  }
  .edge-route-head {
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .edge-route-stat {
    margin-left: 46px;
  }
  .edge-publish-bar {
    flex-direction: column;
    align-items: stretch;
    padding: 14px;
    gap: 10px;
  }
  .edge-publish-bar .btn {
    width: 100%;
  }
}
`;
