import { theme } from "./identity.ts";

export const styles =
  theme +
  `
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
  text-rendering: geometricPrecision;
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
[hidden],
.brief {
  display: none !important;
}
.tab-content,
#auth-screen {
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
  border-radius: 0;
  background: transparent;
}
button,
select,
summary,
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
button:not(:disabled):hover,
summary:hover {
  color: var(--ink);
  background: var(--quiet);
}
button,
input,
select,
textarea {
  transition:
    color 0.14s ease,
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
summary:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible,
.file-input-hidden:focus-visible + .file-drop {
  outline: 2px solid var(--muted);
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
#main-screen {
  width: min(1060px, 100% - var(--pad) * 2);
  margin: auto;
  padding-bottom: calc(52px + env(safe-area-inset-bottom));
}
.mast,
nav,
.tools,
.headline,
.headline-actions,
.row-tools,
.lib-actions,
footer,
.sheet-heading,
.modal-actions,
.activity-head,
.activity-controls,
.activity-tools,
.lib-filters,
.lib-toolbar,
.lib-form-actions,
.webdav-actions,
.backup-actions,
.feedback-line,
.line-summary,
.lib-picker {
  display: flex;
  align-items: center;
}
.mast {
  height: 94px;
  border-bottom: 1px solid var(--line);
  gap: clamp(40px, 6vw, 82px);
}
.home {
  color: var(--ink);
}
.home:hover,
.tab:not(:disabled):hover,
footer button:hover,
.feedback-line button:not(:disabled):hover {
  background: transparent !important;
}
nav {
  gap: clamp(22px, 3vw, 42px);
  height: 100%;
}
.tab {
  height: 100%;
  position: relative;
  gap: 4px;
  font-size: 17px;
  color: var(--sub);
  font-weight: 500;
}
.tab.active {
  color: var(--ink);
  font-weight: 650;
}
.tab.active:after {
  position: absolute;
  content: '';
  height: 2px;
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
  gap: 14px;
  color: var(--sub);
}
.tools button,
.icon-btn,
.lib-icon-btn,
.modal button {
  border-radius: 4px;
}
.tools button {
  min-width: 34px;
}
.search-trigger {
  font-size: 16px;
  padding: 0 6px;
  color: var(--muted);
}
kbd {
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
  margin: 52px 0 30px;
}
.headline-actions {
  gap: 24px;
}
.btn {
  font-size: 14px;
  min-height: 40px;
  border: 1px solid var(--line);
  padding: 8px 17px;
  border-radius: 8px;
  gap: 7px;
}
.btn-primary,
.btn-danger {
  background: var(--strong);
  color: var(--paper);
  border-color: transparent;
  font-weight: 550;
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
.btn-sm {
  min-height: 34px;
  padding: 6px 12px;
}
.icon-btn,
.lib-icon-btn {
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
    minmax(0, 1.36fr) minmax(92px, 1fr) minmax(66px, 0.82fr) minmax(132px, 1.28fr)
    264px;
  position: relative;
}
.register thead tr,
.lib-head {
  color: var(--muted);
  font-size: 13px;
  line-height: 24px;
  padding-block: 8px 13px;
  border-color: var(--line);
}
.register th,
.register td {
  padding: 0;
  text-align: left;
  font-weight: 400;
  min-width: 0;
}
.register th:last-child,
.lib-head span:last-child {
  text-align: right;
}
@media (hover: hover) {
  .register tbody tr:not(.dragging):hover,
  .lib-row:not(.lib-head):hover,
  .activity-item:hover {
    background: color-mix(in srgb, var(--quiet) 58%, transparent);
  }
}
.register tbody tr,
.lib-row:not(.lib-head) {
  padding: 20px 0;
}
.register tr.highlight,
.lib-row.highlight {
  background: var(--quiet);
}
.name-cell {
  position: relative;
}
.name-cell b,
.lib-name strong,
.lib-version strong {
  display: block;
  font-size: 17px;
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
  left: -26px;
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
.register .node-cell,
.time-cell span {
  font-size: 15px;
}
.time-cell span {
  margin-left: 6px;
}
.row-tools,
.lib-actions {
  gap: 22px;
  justify-content: flex-end;
  font-size: 14px;
}
.row-tools button,
.lib-actions .btn,
.lib-actions .lib-icon-btn {
  min-height: 39px;
  background: none;
  border: none;
  padding: 0;
  font-weight: 500;
  position: relative;
}
.row-tools button:not(:disabled):hover {
  background: transparent;
}
.row-tools button:not(:disabled):hover,
.row-tools [aria-expanded='true'],
.lib-actions .btn:not(:disabled):hover,
.history-link:hover,
.tab:not(.active):not(:disabled):hover {
  color: var(--accent);
}
.feedback-line button:hover,
footer button:hover {
  text-decoration: underline;
  text-underline-offset: 5px;
}
.lib-actions [data-lib-action='copy'] {
  font-weight: 550;
}

.row-tools [data-sub='more'],
.lib-icon-btn {
  width: 32px;
  margin-right: -6px;
}
.row-tools [data-sub='update'] {
  min-width: 56px;
}
.row-tools [data-sub='update']:before {
  content: '';
  width: 1px;
  height: 15px;
  background: var(--line);
  position: absolute;
  left: -12px;
  top: 50%;
  transform: translateY(-50%);
}
.row-tools [data-sub='copy'] {
  gap: 6px;
  font-weight: 600;
  min-width: 84px;
}
.row-tools [data-sub='copy'] svg {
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
footer {
  margin-top: 18px;
  color: var(--muted);
  font-size: 13px;
  justify-content: space-between;
}
footer button {
  margin-left: auto;
  font-weight: 400;
}
.empty,
.activity-empty {
  padding: 65px 0;
  display: grid;
  justify-items: center;
  gap: 12px;
  text-align: center;
  color: var(--muted);
  border-block: 1px solid var(--line);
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
  border-radius: 12px;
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
  border-radius: 3px;
  gap: 12px;
  font-size: 14px;
}
.sub-menu button {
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
.error,
.auth-error,
.lib-delete:hover {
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
.show-log {
  margin-left: auto;
  gap: 6px;
  font-size: 13px;
}
.dismiss {
  width: 32px;
  margin-right: -6px;
  color: var(--muted);
}
[aria-expanded='true'] svg:not(.icon-btn .icon),
details[open] .activity-chevron svg {
  transform: rotate(180deg);
}
.result-body,
.activity-detail {
  padding: 14px 0 4px 25px;
  color: var(--sub);
  font-size: 14px;
}
dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 7px 26px;
}
dt {
  color: var(--muted);
}
.result-body dd,
.activity-detail dd {
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.activity-tools,
.lib-toolbar {
  justify-content: space-between;
  border-bottom: 1px solid var(--line);
  padding: 0 0 20px;
}
.activity-controls span {
  white-space: nowrap;
}
.activity-controls select {
  width: auto;
}
.activity-controls,
.lib-filters {
  gap: 18px;
  color: var(--muted);
  font-size: 14px;
}
.activity-head {
  gap: 16px;
  cursor: pointer;
  padding: 22px 0;
  list-style: none;
}
.activity-head:hover {
  background: none;
}
.activity-head::-webkit-details-marker {
  display: none;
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
.activity-meta,
.activity-description,
.activity-empty p {
  font-size: 14px;
  color: var(--sub);
  margin-top: 5px;
}
.activity-time {
  white-space: nowrap;
  margin-left: auto;
  font-size: 14px;
  color: var(--muted);
}
.activity-result {
  font-size: 14px;
  min-width: 68px;
  text-align: right;
  white-space: nowrap;
}
.activity-item {
  border-bottom: 1px solid var(--line);
}
.activity-detail {
  padding: 0 0 24px 35px;
}
.lib-note {
  font-size: 13px;
  color: var(--muted);
  margin-top: 28px;
  line-height: 1.8;
}
.activity-running .activity-glyph svg,
.state-running .icon {
  animation: spin 1.5s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
.activity-actions {
  display: flex;
  align-items: center;
  gap: 18px;
}
.history-link {
  font-size: 14px;
  color: var(--sub);
}
.activity-time {
  flex: none;
}
.register .slug-cell,
.lib-name small {
  line-break: anywhere;
}
#sub-menu {
  overscroll-behavior: contain;
}

.purpose {
  display: grid;
  grid-template-columns: 84px 1fr;
  gap: 22px;
  align-items: center;
  text-align: center;
}
.sub-menu:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}
.sub-menu.client-options {
  width: min(250px, 100vw - 24px);
  padding: 6px;
}
.sub-menu button {
  border-radius: 7px;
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
.sub-menu.client-options .icon {
  color: var(--muted);
}
.sub-menu.client-options button:hover .icon,
.sub-menu.client-options button:focus-visible .icon {
  color: var(--accent);
}
@media (max-width: 960px) {
  .purpose {
    gap: 12px;
  }
}
.lib-key {
  grid-template-columns: minmax(0, 1.4fr) 1fr 1fr 226px;
}
.lib-mask {
  font-size: 15px;
  letter-spacing: 0.03em;
  color: var(--sub);
}
.lib-version {
  grid-template-columns: minmax(0, 1.4fr) minmax(98px, 0.9fr) minmax(80px, 0.8fr) 264px;
}
.lib-version .lib-actions {
  gap: 15px;
}
.lib-version small {
  font-size: 13px;
}
.lib-icon-btn {
  color: var(--muted);
}
.lib-current,
.lib-detail-name small {
  color: var(--ok);
  font-size: 12px;
  display: inline-block;
  margin-left: 10px;
  font-weight: 500;
}
.lib-filters select,
.activity-controls select {
  max-width: 250px;
  font-size: 14px;
}
.lib-detail-name,
.lib-detail-raw {
  margin: 18px 0;
}
.lib-detail-list,
.lib-detail-raw {
  font-size: 14px;
}
.lib-detail-raw pre {
  font-size: 13px;
  white-space: pre-wrap;
  line-height: 1.7;
}
.return {
  margin: 30px 0 -28px;
  color: var(--muted);
  font-size: 14px;
}
.backup-col {
  border-top: 1px solid var(--line);
  padding: 32px 0;
  display: grid;
  grid-template-columns: 32% minmax(0, 1fr);
  column-gap: 20px;
}
.lib-heading {
  grid-row: 1/4;
}
.lib-heading h2 {
  font-weight: 600;
}
.lib-sync {
  grid-column: 2;
}
.lib-sync + .lib-sync {
  margin-top: 24px;
  border-top: 1px solid var(--line);
  padding-top: 24px;
}
.lib-hint,
.sync-hint,
.modal-subtitle {
  color: var(--muted);
  font-size: 14px;
  margin-top: 6px;
  line-height: 1.75;
}
.webdav-actions,
.backup-actions {
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 15px;
}
.backup-col .status-msg {
  grid-column: 2;
}
.lib-drop {
  display: inline-block;
  margin-top: 16px;
  max-width: 100%;
  position: relative;
}
.file-drop {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 14px;
  padding: 10px 0;
}
.file-drop svg {
  width: 16px;
}
#import-file-name {
  font-weight: 550;
  text-decoration: underline;
  text-underline-offset: 4px;
}
.file-drop small {
  color: var(--muted);
  font-size: 13px;
}
.file-drop.drag-over {
  background: var(--quiet);
}
.lib-picker {
  width: 100%;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
  text-align: left;
  justify-content: flex-start;
  white-space: normal;
}
.lib-picker svg:last-child {
  margin-left: auto;
}
.modal-overlay,
dialog::backdrop {
  background: rgba(26, 26, 22, 0.25);
}
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 18px;
}
.modal-overlay.show {
  display: flex;
}
body:has(.modal-overlay.show),
body:has(dialog[open]) {
  overflow: hidden;
}
.modal,
dialog {
  background: var(--menu);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 28px;
  overflow: auto;
  overscroll-behavior: contain;
  max-height: calc(100dvh - 48px);
  width: min(100%, 540px);
  box-shadow: 0 15px 80px #18181212;
}
.modal-sm {
  width: min(100%, 440px);
}
dialog {
  width: min(420px, calc(100% - 32px));
}
.modal h3,
dialog h3 {
  font-size: 21px;
  letter-spacing: -0.35px;
}
dialog p {
  font-size: 15px;
  line-height: 1.85;
  color: var(--sub);
  margin-top: 12px;
}
.sheet-heading {
  justify-content: space-between;
}
.modal-actions,
.lib-form-actions {
  gap: 10px;
  justify-content: flex-end;
  flex-wrap: wrap;
  margin-top: 24px;
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.modal .form-grid,
.modal > .form-group,
.sheet-body > .form-group,
.modal form > .form-group,
.modal > input {
  margin-top: 20px;
}
.form-group {
  min-width: 0;
}
.form-group label {
  display: block;
  font-weight: 500;
  margin-bottom: 7px;
  font-size: 14px;
}
input,
textarea,
select {
  min-width: 0;
  width: 100%;
  border-radius: 4px;
  min-height: 42px;
  border: 1px solid var(--line);
  padding: 8px 12px;
  font-size: 15px;
  background: transparent;
  color: var(--ink);
}
select {
  background: var(--paper);
}
option {
  background: var(--menu);
  color: var(--ink);
}
input::placeholder,
textarea::placeholder {
  color: var(--light);
}
input:disabled {
  color: var(--muted);
}
input[type='file'] {
  font-size: 14px;
}
textarea {
  resize: vertical;
  margin-top: 20px;
  font: 15px/1.5 var(--mono);
}
.secret-value {
  display: block;
  user-select: all;
  word-break: break-all;
  overflow-wrap: anywhere;
  font: 16px/1.7 var(--mono);
  padding: 16px 0 24px;
}
.status-msg {
  display: none;
  white-space: pre-line;
  font-size: 14px;
  margin: 14px 0;
}
.status-msg.show {
  display: block;
}
.success {
  color: var(--ok);
}
.warning {
  color: var(--warn);
}
#auth-screen {
  min-height: 100vh;
  min-height: 100svh;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  place-items: center;
  padding: 44px 0 max(60px, 13svh);
  background: linear-gradient(162deg, var(--paper) 34%, color-mix(in srgb, var(--paper) 90%, #f4a964));
}
.landscape {
  position: absolute;
  inset: auto 0 0;
  height: min(62%, 46vw);
  z-index: -1;
  pointer-events: none;
  color: var(--accent-line);
  opacity: 0.82;
}
.auth-box {
  width: min(358px, 100% - 56px);
}
.auth-box h1 {
  text-align: center;
  line-height: 1;
}
.auth-box h1 .wordmark {
  font-size: 36px;
  gap: 14px;
  letter-spacing: 0.035em;
}
.auth-box h2 {
  text-align: left;
  font-size: 18px;
  line-height: 1.4;
  font-weight: 600;
  letter-spacing: 0.02em;
  margin: clamp(28px, 5svh, 42px) 0 15px;
}
.auth-field + .auth-field {
  margin-top: 16px;
}
.auth-field input {
  min-height: 50px;
  padding: 10px 16px;
  font-size: 16px;
  border-radius: 9px;
  background: var(--menu);
}
.auth-field input:focus {
  outline: none;
  border-color: color-mix(in srgb, var(--accent-line) 70%, var(--line));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-line) 9%, transparent);
}
#login-button {
  width: 100%;
  min-height: 48px;
  margin-top: 24px;
  border-radius: 9px;
  font-size: 16px;
  letter-spacing: 0.12em;
  text-indent: 0.12em;
}
@media (max-width: 760px) {
  .landscape {
    height: min(32svh, 54vw);
  }
  .landscape svg {
    width: 145%;
    margin-left: -22%;
  }
  .auth-box h1 .wordmark {
    font-size: 32px;
    gap: 11px;
  }
  #auth-screen {
    padding: 36px 0 max(60px, 16svh);
  }
}
@media (max-height: 600px) {
  .landscape {
    opacity: 0.38;
    height: 30%;
  }
  #auth-screen {
    padding: 28px 0;
  }
}
.auth-error:not(:empty) {
  font-size: 14px;
  margin-top: 14px;
}
.password-wrap {
  position: relative;
}
.password-wrap input {
  padding-right: 64px;
}
.password-toggle {
  position: absolute;
  right: 10px;
  top: 5px;
  font-size: 14px;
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
  border-radius: 5px;
  z-index: 400;
}
#toast:empty {
  display: none;
}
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
#find-results .icon {
  margin-left: auto;
}
@media (max-width: 960px) {
  :root {
    --pad: 4vw;
  }
  .mast {
    gap: 30px;
    height: 86px;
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
      minmax(0, 1.25fr) minmax(76px, 0.97fr) minmax(54px, 0.68fr) minmax(125px, 1.19fr)
      230px;
  }
  .row-tools,
  .lib-actions {
    gap: 12px;
  }
  .row-tools [data-sub='update']:before {
    left: -7px;
  }
  .lib-version {
    grid-template-columns: minmax(0, 1.25fr) 110px 85px 228px;
  }
  .lib-version .lib-actions {
    gap: 9px;
  }
}
@media (max-width: 760px) {
  :root {
    --pad: clamp(18px, 5.6vw, 32px);
  }
  .mast {
    height: auto;
    flex-wrap: wrap;
    gap: 10px;
    padding-top: 19px;
  }
  .tools {
    gap: 4px;
    margin-right: -7px;
  }
  .tools button {
    width: 40px;
    height: 40px;
  }
  .search-trigger span,
  .search-trigger kbd,
  .grip,
  .register thead,
  .lib-head,
  .tab > span:first-child {
    display: none !important;
  }
  .brief {
    display: inline !important;
  }
  nav {
    width: 100%;
    order: 3;
    justify-content: space-between;
    height: 54px;
    gap: 8px;
  }
  .tab {
    font-size: 16px;
    min-width: 35px;
  }
  .tab small {
    left: 100%;
    top: 5px;
  }
  .headline {
    margin: 32px 0 21px;
    gap: 8px;
  }
  h1 {
    font-size: 24px;
    letter-spacing: -0.5px;
  }
  .headline-actions {
    gap: 15px;
  }
  .headline-actions .btn {
    font-size: 14px;
    min-height: 38px;
    gap: 6px;
    padding: 7px 13px;
  }
  .register tbody,
  .lib-row:not(.lib-head):first-of-type,
  .lib-head + .lib-row {
    border-top: 1px solid var(--line);
  }
  .register tbody tr {
    grid-template-columns: minmax(0, 1fr) fit-content(44%);
    grid-template-areas: 'name slug' 'meta meta' 'actions actions' 'feedback feedback';
    padding: 20px 0 10px;
    column-gap: 12px;
  }
  .name-cell {
    grid-area: name;
  }
  .name-cell b {
    font-size: 18px;
  }
  .register .node-cell {
    line-height: 1.6;
    font-family: inherit;
    font-size: 14px;
    grid-area: meta;
  }
  .register .time-cell {
    grid-area: meta;
    justify-self: end;
  }
  .register .time-cell:before {
    content: '更新于 ';
    font-size: 13px;
  }
  .register .time-cell span {
    font-size: 14px;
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
    display: grid;
    grid-template-columns: minmax(92px, 1.5fr) minmax(76px, 1.15fr) minmax(52px, 0.92fr) 44px;
    gap: clamp(6px, 2vw, 10px);
    padding: 4px 0 7px;
    font-size: 14px;
  }
  .row-tools button[data-sub] {
    margin: 0;
    min-width: 0;
    min-height: 44px;
    border-radius: 9px;
    border: 1px solid var(--line);
    background: var(--menu);
    justify-content: center;
    gap: 4px;
  }
  .row-tools button[data-sub='copy'] {
    border-color: color-mix(in srgb, var(--accent-line) 38%, var(--line));
    color: var(--accent);
    background: color-mix(in srgb, var(--accent-line) 9%, var(--menu));
  }
  .row-tools [data-sub='more'] {
    width: 44px;
  }
  .row-tools button[data-sub]:not(:disabled):hover {
    background: var(--quiet);
  }
  .row-tools button[data-sub]:not(:disabled):is(:active, [aria-expanded='true']) {
    background: color-mix(in srgb, var(--accent-line) 16%, var(--menu));
    border-color: var(--accent-line);
  }
  .row-tools [data-sub='update']:before {
    display: none;
  }
  .lib-actions button.btn,
  .lib-actions button.lib-icon-btn {
    min-height: 44px;
  }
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
  .feedback-line .dismiss {
    margin-right: -7px;
    width: 32px;
    flex: none;
  }
  .result-body,
  .activity-detail {
    padding: 8px 0 18px;
    font-size: 13px;
  }
  dl {
    gap: 7px 17px;
  }
  .activity-head {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto 16px;
    grid-template-rows: auto auto;
    gap: 5px 9px;
  }
  .activity-glyph {
    align-self: start;
  }
  .activity-copy {
    min-width: 0;
  }
  .activity-time {
    grid-row: 2;
    grid-column: 2/5;
    margin: 0;
    font-size: 13px;
  }
  .activity-result {
    min-width: 0;
    align-self: start;
    font-size: 13px;
  }
  .activity-meta {
    font-size: 13px;
  }
  .activity-controls,
  .lib-filters {
    gap: 9px;
  }
  .lib-filters {
    max-width: calc(100% - 54px);
  }
  .lib-toolbar .lib-refresh {
    padding: 0;
    width: 40px;
    flex-shrink: 0;
  }
  .lib-toolbar select,
  .activity-controls select {
    padding: 6px;
    width: auto;
    min-height: 37px;
    font-size: 13px;
  }
  .activity-tools {
    gap: 10px;
    flex-wrap: wrap;
  }
  .activity-actions {
    gap: 12px;
    margin-left: auto;
  }
  .history-link {
    font-size: 13px;
  }
  .lib-key {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 12px;
  }
  .lib-key .lib-name {
    grid-column: 1;
  }
  .lib-name strong {
    font-size: 18px;
  }
  .lib-key .lib-mask {
    font-size: 14px;
  }
  .lib-date {
    font-size: 13px;
  }
  .lib-date small {
    display: inline;
    font-size: 13px;
    margin: 0 0 0 6px;
  }
  .lib-key .lib-date {
    grid-column: 1/-1;
  }
  .lib-actions {
    grid-column: 1/-1;
    justify-content: flex-start;
    gap: 26px;
  }
  .lib-actions .lib-delete {
    margin-left: auto;
  }
  .lib-actions .btn {
    font-size: 15px;
  }
  .lib-version {
    grid-template-columns: 1fr auto;
    row-gap: 10px;
  }
  .lib-version .lib-actions {
    gap: 18px;
  }
  .lib-version .lib-size {
    grid-column: 2;
    grid-row: 1;
    text-align: right;
  }
  .lib-version .lib-date {
    grid-column: 1/-1;
  }
  .lib-row:not(.lib-head) {
    padding: 20px 0 12px;
  }
  .lib-version small {
    overflow-wrap: anywhere;
  }
  .backup-col {
    display: block;
    padding: 24px 0;
  }
  .lib-heading h2 {
    font-size: 19px;
  }
  .lib-sync {
    margin-top: 24px;
  }
  .lib-sync h3 {
    font-size: 16px;
  }
  .lib-sync + .lib-sync {
    margin-top: 22px;
    padding-top: 20px;
  }
  .lib-hint,
  .lib-note {
    font-size: 13px;
  }
  .webdav-actions,
  .backup-actions {
    gap: 10px;
  }
  .webdav-actions .btn {
    padding: 8px 13px;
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
  .modal {
    max-height: 100%;
    min-height: 0;
    scroll-padding-block: 28px 18px;
    overflow-x: hidden;
    overflow-y: auto;
    width: 100%;
    border-radius: 12px 12px 0 0;
    border: 0;
    padding: 18px var(--pad) calc(18px + env(safe-area-inset-bottom));
  }
  .modal .form-grid,
  .modal > .form-group,
  .sheet-body > .form-group {
    margin-top: 16px;
  }
  /* Edge can underreport the visible height. Keep the sheet flush with
     the layout bottom and reserve keyboard space inside its scroll area. */
  #add-subscription-section,
  #llm-add-panel {
    padding-bottom: 0;
  }
  #add-form,
  #llm-add-panel .modal {
    display: flex;
    flex-direction: column;
    overflow: clip;
    padding: 0;
  }
  .modal > .sheet-heading:has(+ .sheet-body) {
    flex: none;
    padding: 10px var(--pad) 6px;
    border-bottom: 1px solid var(--line);
  }
  .sheet-body {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-padding-block: 36px calc(18px + var(--sheet-bottom, 0px));
    padding: 0 var(--pad) calc(18px + env(safe-area-inset-bottom) + var(--sheet-bottom, 0px));
  }
  .sheet-body .form-group {
    scroll-margin-block: 8px;
  }
  .modal button,
  .modal .btn,
  .modal input,
  .modal select {
    min-height: 44px;
  }
  .modal .icon-btn {
    width: 44px;
  }
  .modal:focus {
    outline: none;
  }
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  dialog {
    padding: 22px;
  }
  input,
  textarea,
  select {
    font-size: 16px;
  }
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
@media (max-width: 365px) {
  h1 {
    font-size: 21px;
  }
  .tab {
    font-size: 15px;
  }
  .headline-actions {
    gap: 9px;
  }
  .headline-actions .btn {
    padding: 6px 9px;
    font-size: 13px;
  }
  .lib-version .lib-actions {
    gap: 10px;
  }
  .webdav-actions .btn {
    padding: 8px 10px;
    font-size: 13px;
  }
  .activity-controls span {
    display: none;
  }
  .activity-tools .btn {
    font-size: 13px;
    padding: 7px;
  }
  .register .node-cell,
  .register .time-cell,
  .register .time-cell span {
    font-size: 13px;
  }
  .feedback-line {
    gap: 3px;
  }
}
@media (prefers-reduced-motion: reduce) {
  * {
    animation: none !important;
    transition: none !important;
  }
}
`;
