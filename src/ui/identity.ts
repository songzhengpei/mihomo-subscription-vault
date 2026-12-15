// Keep the first-run page and the authenticated console visually consistent.
export const brand = '<span class="wordmark">保管库</span>';

const darkPalette = `
  color-scheme: dark;
  --paper: #1b1c19;
  --ink: #f1f1eb;
  --sub: #c8c9c0;
  --muted: #aaaba2;
  --light: #96968d;
  --line: #3e3f38;
  --quiet: #2c2e28;
  --menu: #252622;
  --strong: #edede5;
  --ok: #9fc4a0;
  --warn: #e4b474;
  --bad: #ee9584;
`;

export const theme = `
:root {
  color-scheme: light;
  --paper: #fafaf8;
  --ink: #20211f;
  --sub: #4e504b;
  --muted: #70726c;
  --light: #8a8b84;
  --line: #dedfd9;
  --quiet: #eeeee9;
  --menu: #fffffd;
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
  font-size: 24px;
  font-weight: 600;
  letter-spacing: 0.035em;
  line-height: 1.25;
  color: var(--ink);
}
@media (max-width: 760px) {
  .wordmark {
    font-size: 22px;
  }
}
`;
