// All encoding runs in the browser. Keep this factory self-contained: the
// Worker embeds its source in the existing inline script, with no eval or CDN.
// Object methods avoid bundler-generated name helpers inside the factory.
function createQr() {
  // QR Model 2, error correction M. Index 0 is version 1.
  const capacity = [
    16, 28, 44, 64, 86, 108, 124, 154, 182, 216, 254, 290, 334, 365, 415, 453,
    507, 563, 627, 669, 714, 782, 860, 914, 1000, 1062, 1128, 1193, 1267, 1373,
    1455, 1541, 1631, 1725, 1812, 1914, 1992, 2102, 2216, 2334,
  ];
  const blocks = [
    1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17,
    18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
  ];
  // Versions 22 through 40 all use 28 check words per block.
  const parity = [
    10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26,
    26, 26,
  ];
  const qr = {
    clashImportUrl(url: string, name: string): string {
      return (
        "clash://install-config?url=" +
        encodeURIComponent(url) +
        "&name=" +
        encodeURIComponent(name)
      );
    },
    shadowrocketImportUrl(url: string, name: string): string {
      const bytes = new TextEncoder().encode(url);
      if (bytes.length > 2331) throw new RangeError("订阅链接过长");
      return (
        "sub://" +
        btoa(String.fromCharCode(...bytes)) +
        "?remarks=" +
        encodeURIComponent(name)
      );
    },

    // GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1.
    multiply(a: number, b: number): number {
      let result = 0;
      while (b) {
        if (b & 1) result ^= a;
        a = (a << 1) ^ (a & 128 ? 0x11d : 0);
        b >>>= 1;
      }
      return result;
    },
    codewords(bytes: Uint8Array, version: number): number[] {
      const size = capacity[version - 1]!;
      const count = blocks[version - 1]!;
      const ecc = parity[version - 1] ?? 28;
      // The mode and length occupy 12 or 20 bits. The final low nibble is
      // the terminator, and the remaining capacity is alternating pad words.
      const data =
        version < 10
          ? [0x40 | (bytes.length >>> 4)]
          : [0x40 | (bytes.length >>> 12), (bytes.length >>> 4) & 255];
      let tail = bytes.length & 15;
      for (const byte of bytes) {
        data.push((tail << 4) | (byte >>> 4));
        tail = byte & 15;
      }
      data.push(tail << 4);
      for (let pad = 0xec; data.length < size; pad ^= 0xfd) data.push(pad);
      // Construct the Reed–Solomon generator once per symbol.
      const gen = [1];
      let root = 1;
      for (let i = 0; i < ecc; i++) {
        gen.push(0);
        for (let j = i + 1; j > 0; j--)
          gen[j] = gen[j]! ^ qr.multiply(gen[j - 1]!, root);
        root = qr.multiply(root, 2);
      }
      const groups: number[][] = [],
        checks: number[][] = [];
      let offset = 0;
      for (let i = 0; i < count; i++) {
        const length =
          Math.floor(size / count) + Number(i >= count - (size % count));
        const group = data.slice(offset, offset + length);
        offset += length;
        const check = Array<number>(ecc).fill(0);
        for (const byte of group) {
          const leading = byte ^ check[0]!;
          for (let j = 0; j < ecc; j++)
            check[j] = (check[j + 1] ?? 0) ^ qr.multiply(leading, gen[j + 1]!);
        }
        groups.push(group);
        checks.push(check);
      }
      const output: number[] = [];
      for (const parts of [groups, checks]) {
        for (let i = 0; i < parts[count - 1]!.length; i++)
          for (const part of parts) if (i < part.length) output.push(part[i]!);
      }
      return output;
    },
    bch(value: number, degree: number, polynomial: number): number {
      let rest = value << degree;
      for (let bit = degree + 5; bit >= degree; bit--)
        if ((rest >>> bit) & 1) rest ^= polynomial << (bit - degree);
      return (value << degree) | rest;
    },
    // Write two copies, leaving row and column 6 for the timing tracks.
    format(matrix: (boolean | null)[][], mask: number): void {
      const size = matrix.length;
      const bits = qr.bch(mask, 10, 0x537) ^ 0x5412;
      for (let i = 0; i < 15; i++) {
        const dark = !!(bits & (1 << i));
        const pos = i < 6 ? i : i < 8 ? i + 1 : size - 15 + i;
        matrix[pos]![8] = dark;
        matrix[8]![i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i] = dark;
      }
      matrix[size - 8]![8] = true;
    },
    layout(v: number): (boolean | null)[][] {
      const n = v * 4 + 17;
      const grid = Array.from({ length: n }, () =>
        Array<boolean | null>(n).fill(null),
      );
      for (let i = 0; i < n; i++) grid[i]![6] = grid[6]![i] = i % 2 === 0;
      for (const [cx, cy] of [
        [3, 3],
        [3, n - 4],
        [n - 4, 3],
      ] as const) {
        for (let y = Math.max(0, cy - 4); y <= Math.min(cy + 4, n - 1); y++)
          for (let x = Math.max(0, cx - 4); x <= Math.min(cx + 4, n - 1); x++) {
            const d = Math.max(Math.abs(y - cy), Math.abs(x - cx));
            grid[y]![x] = d !== 2 && d !== 4;
          }
      }
      if (v > 1) {
        const intervals = 1 + Math.floor(v / 7);
        const step = v === 32 ? 26 : 2 * Math.ceil((n - 13) / (2 * intervals));
        const centers = [
          6,
          ...Array.from({ length: intervals }, (_, i) => n - 7 - i * step),
        ];
        for (const y of centers)
          for (const x of centers) {
            if (
              (x === 6 && (y === 6 || y === n - 7)) ||
              (x === n - 7 && y === 6)
            )
              continue;
            for (let dy = -2; dy <= 2; dy++)
              for (let dx = -2; dx <= 2; dx++)
                grid[y + dy]![x + dx] =
                  Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
          }
      }
      if (v >= 7) {
        const version = qr.bch(v, 12, 0x1f25);
        for (let i = 0; i < 18; i++) {
          const x = n - 11 + (i % 3),
            y = Math.floor(i / 3);
          grid[y]![x] = grid[x]![y] = !!(version & (1 << i));
        }
      }
      qr.format(grid, 0);
      return grid;
    },
    mask(x: number, y: number, id: number): boolean {
      const product = x * y;
      switch (id) {
        case 0:
          return (x + y) % 2 === 0;
        case 1:
          return y % 2 === 0;
        case 2:
          return x % 3 === 0;
        case 3:
          return (x + y) % 3 === 0;
        case 4:
          return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
        case 5:
          return (product % 2) + (product % 3) === 0;
        case 6:
          return ((product % 2) + (product % 3)) % 2 === 0;
        default:
          return (((x + y) % 2) + (product % 3)) % 2 === 0;
      }
    },
    score(grid: boolean[][]): number {
      const n = grid.length;
      let penalty = 0,
        dark = 0;
      for (let y = 0; y < n; y++) {
        const row = grid[y]!;
        for (let x = 0; x < n; x++) {
          if (row[x]) dark++;
          if (
            y &&
            x &&
            row[x] === row[x - 1] &&
            row[x] === grid[y - 1]![x] &&
            row[x] === grid[y - 1]![x - 1]
          )
            penalty += 3;
        }
        for (const line of [row, grid.map((r) => r[y]!)]) {
          let run = 0,
            window = 0;
          for (let i = 0; i < n; i++) {
            run = line[i] === line[i - 1] ? run + 1 : 1;
            if (run >= 5) penalty += run === 5 ? 3 : 1;
            window = ((window << 1) | Number(line[i])) & 2047;
            if (i >= 10 && (window === 0x5d0 || window === 0x05d))
              penalty += 40;
          }
        }
      }
      return penalty + 10 * Math.floor(Math.abs((20 * dark) / (n * n) - 10));
    },
    qrMatrix(text: string): boolean[][] {
      const bytes = new TextEncoder().encode(text);
      const version =
        capacity.findIndex((n, i) => bytes.length + (i < 9 ? 2 : 3) <= n) + 1;
      if (!version) throw new RangeError("二维码内容过长");
      const words = qr.codewords(bytes, version);
      const template = qr.layout(version),
        n = template.length;
      let best: boolean[][] = [],
        lowest = Infinity;
      for (let mask = 0; mask < 8; mask++) {
        const grid = template.map((row) => row.map(Boolean));
        qr.format(grid, mask);
        let bit = 0,
          up = true;
        for (let right = n - 1; right > 0; right -= 2) {
          if (right === 6) right--;
          for (let i = 0; i < n; i++) {
            const y = up ? n - 1 - i : i;
            for (let x = right; x >= right - 1; x--) {
              if (template[y]![x] !== null) continue;
              const on = !!((words[bit >>> 3] ?? 0) & (128 >>> (bit % 8)));
              grid[y]![x] = on !== qr.mask(x, y, mask);
              bit++;
            }
          }
          up = !up;
        }
        const score = qr.score(grid);
        if (score < lowest) {
          best = grid;
          lowest = score;
        }
      }
      return best;
    },
    qrSvg(text: string): string {
      const matrix = qr.qrMatrix(text),
        size = matrix.length + 8;
      // Prefer whole CSS pixels per module in the 320px sheet. Fractional
      // widths can make the timing pattern uneven on dense QR codes.
      const width = size * Math.max(2, Math.floor(320 / size));
      // Four light modules on every side. Only geometry goes into the SVG.
      let path = "";
      for (const [y, row] of matrix.entries()) {
        for (let x = 0; x < row.length; x++) {
          if (!row[x]) continue;
          const start = x;
          while (row[x + 1]) x++;
          const length = x - start + 1;
          path +=
            "M" +
            (start + 4) +
            " " +
            (y + 4) +
            "h" +
            length +
            "v1h-" +
            length +
            "z";
        }
      }
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        width +
        '" viewBox="0 0 ' +
        size +
        " " +
        size +
        '" shape-rendering="crispEdges" role="img" aria-label="订阅二维码"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="' +
        path +
        '"/></svg>'
      );
    },
  };
  return qr;
}

export const { qrMatrix, qrSvg, shadowrocketImportUrl, clashImportUrl } =
  createQr();
export const qrScript = "const localQr=(" + createQr.toString() + ")();";
