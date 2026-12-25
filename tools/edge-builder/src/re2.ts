/**
 * Go/RE2 supports leading inline flags such as (?i), (?m), (?s), (?im).
 * JavaScript has the same flags but only as RegExp constructor arguments, so
 * move a run of leading inline groups into the JS flags string.
 */
export function compileRe2Pattern(pattern: string): RegExp {
  let body = pattern;
  let jsFlags = "";
  for (;;) {
    const match = /^\(\?([ims]+)\)/.exec(body);
    const inline = match?.[1];
    if (!inline) break;
    for (const flag of inline) {
      if (!jsFlags.includes(flag)) jsFlags += flag;
    }
    body = body.slice(match![0].length);
  }
  return new RegExp(body, jsFlags);
}
