const BLOCKED_HOSTS = new Set([
  "localhost",
  "0.0.0.0",
  "metadata.google.internal",
]);

function parseIPv4(ip: string): number | null {
  // Handle decimal, hex, octal formats
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    let num: number;
    if (part.startsWith("0x") || part.startsWith("0X")) {
      num = parseInt(part, 16);
    } else if (part.startsWith("0") && part.length > 1) {
      num = parseInt(part, 8);
    } else {
      num = parseInt(part, 10);
    }
    if (isNaN(num) || num < 0 || num > 255) return null;
    result = (result << 8) | num;
  }
  return result >>> 0;
}

function isIPv4Private(ip: string): boolean {
  const num = parseIPv4(ip);
  if (num === null) return false;
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  const c = (num >>> 8) & 0xff;

  // 0.0.0.0/8
  if (a === 0) return true;
  // 10.0.0.0/8
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IANA protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 88 && c === 99) return true;
  // 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast)
  if ((a & 0xf0) === 224) return true;
  // 240.0.0.0/4 (reserved)
  if ((a & 0xf0) === 240) return true;
  // 255.255.255.255 (broadcast)
  if (num === 0xffffffff) return true;

  return false;
}

function expandIPv6(ip: string): number[] | null {
  // Convert a dotted IPv4 tail to two words before counting the groups.
  if (ip.includes(".")) {
    const tail = ip.lastIndexOf(":") + 1;
    const bytes = ip.slice(tail).split(".").map(Number);
    if (
      bytes.length !== 4 ||
      bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)
    )
      return null;
    ip =
      ip.slice(0, tail) +
      ((bytes[0]! << 8) | bytes[1]!).toString(16) +
      ":" +
      ((bytes[2]! << 8) | bytes[3]!).toString(16);
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const before = halves[0] ? halves[0].split(":") : [];
  const after = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - before.length - after.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const words = [...before, ...Array(missing).fill("0"), ...after];
  if (!words.every((word) => /^[0-9a-f]{1,4}$/i.test(word))) return null;
  return words.map((word) => Number.parseInt(word, 16));
}

function mappedIPv4(groups: number[]): string | null {
  if (groups[5] !== 0xffff || !groups.slice(0, 5).every((word) => word === 0))
    return null;
  const high = groups[6]!;
  const low = groups[7]!;
  return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
}

function normalizeIPv6(addr: string): string {
  const ip = addr.replace(/^\[|\]$/g, "").toLowerCase();
  const groups = expandIPv6(ip);
  return (groups && mappedIPv4(groups)) ?? ip;
}

function isIPv6Private(addr: string): boolean {
  const groups = expandIPv6(addr.replace(/^\[|\]$/g, ""));
  if (!groups) return true;
  const mapped = mappedIPv4(groups);
  if (mapped) return isIPv4Private(mapped);
  const first = groups[0]!;
  return (
    groups.slice(0, 6).every((word) => word === 0) || // ::/96 includes :: and ::1
    (first === 0x64 &&
      groups[1] === 0xff9b &&
      groups.slice(2, 6).every((word) => word === 0)) || // NAT64
    first === 0x2002 || // 6to4
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0 ||
    (first & 0xff00) === 0xff00
  );
}

function isReservedAddress(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/\.+$/, "");
  if (!clean || BLOCKED_HOSTS.has(clean) || clean.endsWith(".localhost"))
    return true;
  return clean.includes(":") ? isIPv6Private(clean) : isIPv4Private(clean);
}

export function validateUrl(urlString: string): {
  valid: boolean;
  error?: string;
} {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return { valid: false, error: "URL 格式无效" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { valid: false, error: "仅支持 http 和 https 协议" };
  }

  if (isReservedAddress(url.hostname)) {
    return { valid: false, error: "禁止访问私有地址、localhost 和保留地址" };
  }

  return { valid: true };
}

export { isReservedAddress, isIPv4Private, isIPv6Private, normalizeIPv6 };

export function validateSlug(slug: string): boolean {
  return /^[a-z0-9]([a-z0-9\-]*[a-z0-9])?$/.test(slug) && slug.length <= 63;
}
