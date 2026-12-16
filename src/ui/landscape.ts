// Draw the folder as stacked planes. The shadows are gradients so the
// illustration needs neither a blur filter nor a separate image request.
export const landscape = `
<svg class="folio" viewBox="0 0 480 400" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="cover" x1=".15" y1="0" x2=".7" y2="1">
      <stop stop-color="#ffb25b"/><stop offset=".46" stop-color="#ff8137"/><stop offset="1" stop-color="#ec5318"/>
    </linearGradient>
    <linearGradient id="fold" x2="1" y2=".7">
      <stop stop-color="#ff9c42"/><stop offset=".5" stop-color="#e35617"/><stop offset="1" stop-color="#a72e07"/>
    </linearGradient>
    <linearGradient id="sheet" x2=".25" y2="1">
      <stop stop-color="#fff"/><stop offset=".48" stop-color="#fff8ee"/><stop offset="1" stop-color="#e0a073"/>
    </linearGradient>
    <linearGradient id="rim" x2=".75" y2="1">
      <stop stop-color="#fff6bf"/><stop offset=".58" stop-color="#ffb357"/><stop offset="1" stop-color="#e75616"/>
    </linearGradient>
    <radialGradient id="pool">
      <stop stop-color="#a04210" stop-opacity=".4"/><stop offset="1" stop-color="#a04210" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <g class="trace" stroke="currentColor" stroke-width="1.2">
    <path stroke-dasharray="4 5" d="m-6 244 67-23v-61q0-11 10-14L422 28M56 382l30-10 322-107q12-4 12-16v-49l70-23"/>
    <path d="M32 109 116 81M350 334l94-31M371 51v-8M367 47h8M48 301v-12M42 295h12"/>
    <circle cx="61" cy="187" r="4" fill="currentColor"/>
    <circle cx="420" cy="231" r="4" fill="currentColor"/>
    <circle cx="335" cy="339" r="3"/>
    <circle cx="131" cy="76" r="3"/>
  </g>
  <g transform="rotate(-17 243 315)">
    <ellipse cx="243" cy="315" rx="202" ry="56" fill="url(#pool)"/>
    <ellipse cx="246" cy="311" rx="153" ry="26" fill="url(#pool)"/>
  </g>
  <path fill="url(#fold)" stroke="#e9631e" d="M87 141q0-16 14-21l67-22q11-4 19 4l10 10q5 5 14 2l96-32q14-5 14 10v180l-163 75q-11 5-23-2l-37-21q-11-6-11-20Z"/>
  <path stroke="#ffca79" stroke-width="2" d="M88 299V141q0-15 14-20l66-22q11-4 19 4l10 10q5 5 14 2l96-32q11-4 13 6"/>
  <g transform="matrix(1 -.333 -.03 1 107 122)">
    <rect width="212" height="190" rx="12" fill="#ffd9ae" stroke="#e7af7b" stroke-width="2"/>
    <rect x="2" y="-3" width="212" height="190" rx="12" fill="url(#sheet)"/>
    <path d="M13 26h182M14 37h177" stroke="#ead6bf" stroke-width="4" stroke-linecap="round"/>
  </g>
  <g transform="matrix(1 -.333 -.09 1 137 142)">
    <rect width="213" height="179" rx="13" fill="url(#sheet)" stroke="#efc89f" stroke-width="2"/>
    <rect x="2" y="-3" width="213" height="179" rx="13" fill="url(#sheet)" stroke="white"/>
    <path d="M21 22h27M21 33h64" stroke="#e5cdb5" stroke-width="5" stroke-linecap="round"/>
    <circle cx="185" cy="24" r="10" fill="#ffb376"/>
  </g>
  <path d="M129 342q10 5 12-9l18-132q2-14 16-19l196-65q15-5 15 7l-9 125q-2 17-18 23l-202 74q-14 5-28-4" fill="#ffbf70"/>
  <g transform="matrix(1 -.333 -.135 1 168 202)">
    <rect y="3" width="230" height="148" rx="16" fill="#d94a0d"/>
    <rect width="230" height="148" rx="16" fill="url(#cover)" stroke="url(#rim)" stroke-width="2.5"/>
    <path d="M3 62V16Q3 3 16 3h181" stroke="#fff" stroke-opacity=".4" stroke-linecap="round"/>
    <g transform="translate(115 75)">
      <circle r="35" stroke="#ffce94" stroke-opacity=".75"/>
      <circle r="32" stroke="#df601b" stroke-opacity=".4"/>
      <path d="M-5-1a10 10 0 1 1 10 0l3 17H-8Z" fill="#bd420e"/>
      <path d="M-5 1a10 10 0 1 1 10 0l3 17H-8Z" fill="#fff2da"/>
    </g>
  </g>
</svg>`;
