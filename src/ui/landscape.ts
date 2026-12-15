// Sweeping edges echo the offset pages in the mark. The artwork stays behind
// the form, scales without bitmaps and inherits the theme's accent color.
export const landscape = `
<div class="landscape" aria-hidden="true">
  <svg width="100%" height="100%" viewBox="0 0 1440 560" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id="leaf-back" x1="0" y1="0" x2=".9" y2="1">
        <stop stop-color="#f4af69" stop-opacity=".27"/>
        <stop offset=".54" stop-color="#ea9a57" stop-opacity=".03"/>
        <stop offset="1" stop-color="#f9ae60" stop-opacity=".4"/>
      </linearGradient>
      <linearGradient id="leaf-middle" x1="1" y1=".1" x2=".2" y2="1">
        <stop stop-color="#ef8b48" stop-opacity=".32"/>
        <stop offset=".7" stop-color="#e38f51" stop-opacity=".03"/>
        <stop offset="1" stop-color="#f7ae57" stop-opacity=".46"/>
      </linearGradient>
      <linearGradient id="leaf-front" x1="0" y1=".65" x2="1" y2=".25">
        <stop stop-color="currentColor" stop-opacity=".26"/>
        <stop offset=".5" stop-color="#ffae5e" stop-opacity=".06"/>
        <stop offset="1" stop-color="currentColor" stop-opacity=".37"/>
      </linearGradient>
    </defs>
    <g stroke="currentColor" stroke-opacity=".16" stroke-width="1">
      <path fill="url(#leaf-back)" d="M-2 26 C280 93 312 382 853 410 S1310 321 1442 260 V562 H-2 Z"/>
      <path fill="url(#leaf-middle)" d="M1442 0 C1230 236 1006 315 610 413 S150 412 -2 246 V562 H1442 Z"/>
      <path fill="url(#leaf-front)" d="M-2 193 C459 686 929 568 1442 180 V562 H-2 Z"/>
    </g>
  </svg>
</div>`;
