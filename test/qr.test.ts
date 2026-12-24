import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  qrMatrix,
  clashImportUrl,
  qrSvg,
  shadowrocketImportUrl,
  qrScript,
} from "../src/ui/qr.ts";

function digest(matrix: boolean[][]) {
  return createHash("sha256")
    .update(matrix.map((row) => row.map(Number).join("")).join(""))
    .digest("hex");
}

describe("local QR Model 2 encoder", () => {
  it("sets three finder patterns, white separators and timing tracks", () => {
    const grid = qrMatrix("hello");
    for (const [x, y] of [
      [0, 0],
      [14, 0],
      [0, 14],
    ] as const) {
      expect(
        grid.slice(y, y + 7).map((r) =>
          r
            .slice(x, x + 7)
            .map(Number)
            .join(""),
        ),
      ).toEqual([
        "1111111",
        "1000001",
        "1011101",
        "1011101",
        "1011101",
        "1000001",
        "1111111",
      ]);
    }
    expect(grid[7]!.slice(0, 8)).toEqual(Array(8).fill(false));
    expect(grid[6]!.slice(8, 13)).toEqual([true, false, true, false, true]);
  });
  it("selects by UTF-8 byte count and changes length field at version 10", () => {
    expect(qrMatrix("中".repeat(4) + "ab")).toHaveLength(21);
    expect(qrMatrix("中".repeat(5))).toHaveLength(25);
    expect(qrMatrix("a".repeat(180))).toHaveLength(53);
    expect(qrMatrix("a".repeat(181))).toHaveLength(57);
    expect(() => qrMatrix("x".repeat(2332))).toThrow(RangeError);
  });
  // Independent byte-mode reference symbols from qrcode-terminal, level M,
  // mask 0, covering mixed block lengths, version bits and max capacity.
  it.each([
    [1, 14, "759a539d1bf7615205e1a93849e632b7366078220758ac8415423242de5f454d"],
    [
      7,
      122,
      "39fabad74b9daebadbedcc7a7fe0cab84625a14627e0c779522e63a26538d223",
    ],
    [
      10,
      213,
      "f673820bb5ccd3f0f6035d879c98fa30d6d1f03153cace0b9a23da4e0a681a53",
    ],
    [
      15,
      412,
      "18dc007515645131a78c51966a0dd90711f5fb35cffdef39b5741357eaa54b74",
    ],
    [
      40,
      2331,
      "2176ffc7cfebf33b29a7e341174a69d5717f925a2fedfc7c3aa0e143ec0b2f33",
    ],
  ] as const)(
    "matches a complete version %i symbol",
    (version, length, hash) => {
      const grid = qrMatrix("x".repeat(length));
      expect(grid).toHaveLength(4 * version + 17);
      expect(digest(grid)).toBe(hash);
    },
  );
  it("encodes the exact padded sub URI with escaped UTF-8 remarks", () => {
    const url = "https://vault.example/sr/sub/imm/test";
    const payload = shadowrocketImportUrl(url, "香港 01 🛩");
    expect(payload).toBe(
      "sub://aHR0cHM6Ly92YXVsdC5leGFtcGxlL3NyL3N1Yi9pbW0vdGVzdA==?remarks=%E9%A6%99%E6%B8%AF%2001%20%F0%9F%9B%A9",
    );
    // Version 6, level M, mask 2.
    expect(digest(qrMatrix(payload))).toBe(
      "4cd29a66a6a7cc630009f56d8a2f4d513ff35b2dd417eba388e7c9180978f46f",
    );
    expect(shadowrocketImportUrl(url, "A & B?")).toContain(
      "?remarks=A%20%26%20B%3F",
    );
  });
  it("encodes Clash URLs and UTF-8 names independently in the local install link", () => {
    const local = new Function(qrScript + "return localQr;")();
    const url = "https://vault.example/config/imm/test?a=a%20b&b=#";
    const name = "香港 01 & 🛩";
    const payload = clashImportUrl(url, name);
    expect(payload).toBe(
      "clash://install-config?url=https%3A%2F%2Fvault.example%2Fconfig%2Fimm%2Ftest%3Fa%3Da%2520b%26b%3D%23&name=%E9%A6%99%E6%B8%AF%2001%20%26%20%F0%9F%9B%A9",
    );
    expect(local.clashImportUrl(url, name)).toBe(payload);
    expect(local.qrSvg(payload)).not.toMatch(/clash:|vault\.example/);
  });
  it("embeds offline SVG with four quiet modules, a white background and no payload text", () => {
    const local = new Function(qrScript + "return localQr;")();
    const payload = local.shadowrocketImportUrl(
      "https://vault.example/sr/sub/main/" + "a".repeat(320),
      "<script>",
    );
    const svg = local.qrSvg(payload);
    const size = qrMatrix(payload).length + 8;
    expect(svg).toBe(qrSvg(payload));
    expect(svg).toContain('width="' + size * Math.floor(320 / size) + '"');
    expect(svg).toContain('viewBox="0 0 ' + size + " " + size + '"');
    expect(svg).toContain('fill="#fff"');
    expect(svg).toContain('fill="#000" d="M4 4h7');
    expect(svg).not.toMatch(/script|href|sub:\/\/|vault\.example/);
    expect(qrScript).not.toMatch(
      /fetch\(|XMLHttpRequest|sendBeacon|localStorage/,
    );
  });
});
