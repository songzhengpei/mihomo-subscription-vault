// Original contours, rendered only on the sign-in screen. Repeated strokes
// share a path rather than embedding a bitmap or fetching a remote asset.
function ridge(
  id: string,
  path: string,
  count: number,
  shift: number,
  fall: number,
) {
  const contours = Array.from({ length: count }, (_, i) => {
    const y = i * fall + 0.045 * i * i;
    return `<use href="#${id}" transform="translate(${(i * shift).toFixed(1)} ${y.toFixed(1)})" opacity="${(1 - i / count).toFixed(2)}"/>`;
  });
  return `<defs><path id="${id}" d="${path}"/></defs>${contours.join("")}`;
}

export const landscape = `
<div class="landscape" aria-hidden="true">
  <div class="sun"></div>
  <svg width="100%" height="100%" viewBox="0 0 1440 540" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1">
    <g opacity=".28">
      ${ridge("far", "M-160 281 Q-34 270 47 226 T195 165 Q236 159 286 183 C377 207 385 241 480 258 S610 304 754 310 S889 285 991 268 Q1066 255 1172 198 C1263 143 1280 173 1397 111 Q1465 74 1580 100", 26, 0.7, 4)}
    </g>
    <g opacity=".53">
      ${ridge("west", "M-200 55 C-69 84 28 35 167 140 S306 186 445 278 Q518 329 655 343 T944 340 C1177 290 1258 246 1371 252 T1730 131", 36, -3.4, 4.5)}
    </g>
    <g opacity=".75">
      ${ridge("east", "M-215 230 C-69 134 33 167 151 237 S276 262 416 333 S632 407 813 363 Q936 334 1089 264 C1184 224 1220 247 1325 186 Q1461 83 1629 117", 39, 4.2, 4.3)}
    </g>
    <g opacity=".98">
      ${ridge("shore", "M-220 212 C-18 264 66 211 225 326 S417 368 579 429 C780 503 906 410 1024 388 S1176 370 1297 308 Q1394 257 1650 266", 31, -2.2, 5.5)}
    </g>
  </svg>
</div>`;
