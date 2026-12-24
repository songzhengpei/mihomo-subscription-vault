// Keep the first-run page and the authenticated console visually consistent.
export const appName = "统一订阅中心";

// Apply a valid preference before CSS paints. If storage is blocked or the
// user has never switched, the palette follows prefers-color-scheme.
export const themeInit = `<script data-theme-init>try{const t=localStorage.getItem('msv-theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}</script>`;

// The negative spaces separate the three leaves even at favicon size.
const leaves = `<path d="M2 11.5a3 3 0 0 1 1.94-2.8L20 2.6a2 2 0 0 1 2.7 1.87v4.18L6.5 14.8A5.5 5.5 0 0 0 3 19.94v10.7a3 3 0 0 1-1-2.24z" fill="#f39a56"/>
<path d="M5 20a3.5 3.5 0 0 1 2.26-3.28L27 9.22a2.2 2.2 0 0 1 3 2.06v4.85l-17.72 6.75a5.7 5.7 0 0 0-3.68 5.33v6.2l-2.2-1.23A2.75 2.75 0 0 1 5 30.77z" fill="#e96b30"/>
<path d="M10.7 28.37a3.7 3.7 0 0 1 2.39-3.46l21.5-8.18A2.5 2.5 0 0 1 38 19.07v8.3a3.6 3.6 0 0 1-2.32 3.37l-21.59 8.2a2.5 2.5 0 0 1-3.39-2.34z" fill="#c84b1c"/>`;
export const mark = `<svg xmlns="http://www.w3.org/2000/svg" class="brand-mark" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">${leaves}</svg>`;
export const brand = `<span class="wordmark">${mark}${appName}</span>`;
export const favicon =
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">';

const darkPalette = `
  color-scheme: dark;
  --paper: #181918;
  --accent: #ffa071;
  --accent-line: #f88852;
  --ink: #f1f1eb;
  --sub: #c8c9c0;
  --muted: #aaaba2;
  --light: #96968d;
  --line: #3e3f38;
  --quiet: #2c2e28;
  --menu: #222321;
  --strong: #edede5;
  --ok: #9fc4a0;
  --warn: #e4b474;
  --bad: #ee9584;
`;

export const theme = `
:root {
  color-scheme: light;
  --paper: #f8f8f6;
  --accent: #b04315;
  --accent-line: #dd5b25;
  --ink: #22231f;
  --sub: #53534e;
  --muted: #6b6c65;
  --light: #8a8b84;
  --line: #e6e5df;
  --quiet: #f1f1ed;
  --menu: #ffffff;
  --strong: #252622;
  --ok: #416848;
  --warn: #876125;
  --bad: #a34839;
  --mono: 'SFMono-Regular', 'Cascadia Mono', Consolas, monospace;
  --pad: clamp(28px, 6vw, 90px);
}
:root[data-theme='dark'] { ${darkPalette} }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) { ${darkPalette} }
}

.wordmark {
  display: inline-flex;
  white-space: nowrap;
  gap: 10px;
  align-items: center;
  font-size: 24px;
  font-weight: 680;
  letter-spacing: .025em;
  line-height: 1.25;
  color: var(--ink);
}
.brand-mark {
  width: 1.36em;
  height: 1.36em;
  flex: none;
}
@media (max-width: 1080px) {
  .wordmark {
    gap: 8px;
    font-size: clamp(18px, 5.6vw, 22px);
  }
}
`;
