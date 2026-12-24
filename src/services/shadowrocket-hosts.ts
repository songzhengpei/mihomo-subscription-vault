import { isIP } from "node:net";
import { isReservedAddress } from "../security/ssrf.ts";
import type { ProxyNode } from "../types.ts";

export function isShadowrocketType(type: string): boolean {
  return /^(trojan|anytls|ss|vless|vmess|hysteria2|tuic|socks5|http)$/i.test(
    type,
  );
}

// Normalize before checking special ranges (notably expanded IPv4-mapped
// IPv6). Reject URL delimiters, scoped IPv6 and legacy numeric IPv4 forms.
export function shadowrocketServer(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\r\n\0]/.test(value)) return;
  let host = value.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
    if (isIP(host) !== 6) return;
  }
  if (host.includes("%") || host.length > 254) return;
  if (host.includes(":")) {
    if (isIP(host) !== 6) return;
    host = new URL(`http://[${host}]`).hostname.slice(1, -1);
  } else {
    host = host.replace(/\.$/, "");
    if (
      !isIP(host) &&
      (host.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
          host,
        ) ||
        /\.(?:\d+|0x[\da-f]+)$/.test(host) ||
        host === "localhost.localdomain" ||
        host.endsWith(".localhost"))
    )
      return;
  }
  if (!isReservedAddress(host)) return host;
}

export function resolveAlias(original: string, entries: Map<string, unknown>) {
  // Bound both chain depth and total work, even for nested candidate lists.
  const visiting = new Set<string>();
  let remaining = 64;
  function visit(host: string): string | undefined {
    if (!entries.has(host)) return host;
    if (visiting.has(host) || visiting.size >= 16) return;
    visiting.add(host);
    const values = entries.get(host);
    for (const candidate of Array.isArray(values) ? values : [values]) {
      if (--remaining < 0) break;
      const target = shadowrocketServer(candidate);
      const result = target && visit(target);
      if (result) return result;
    }
    visiting.delete(host);
  }
  return visit(original);
}

// Keep the historical Clash generator independent. The same operation handles
// static aliases followed by DoH IPs without replacing the original TLS name.
export function rewriteShadowrocketHosts(nodes: ProxyNode[], hosts: unknown) {
  const entries = new Map<string, unknown>();
  if (hosts && typeof hosts === "object" && !Array.isArray(hosts)) {
    for (const [key, value] of Object.entries(hosts)) {
      const host = shadowrocketServer(key);
      if (host) entries.set(host, value);
    }
  }
  const resolved = new Map<string, string | undefined>();
  const proxies: ProxyNode[] = [];
  const skippedReasons: Record<string, number> = {};
  for (const node of nodes) {
    if (!isShadowrocketType(node.type)) {
      proxies.push(node);
      continue;
    }
    const original = shadowrocketServer(node.server);
    if (!original) {
      skippedReasons.invalid_server = (skippedReasons.invalid_server ?? 0) + 1;
      continue;
    }
    if (!resolved.has(original))
      resolved.set(original, resolveAlias(original, entries));
    const server = resolved.get(original);
    if (!server) {
      skippedReasons.unresolved_hosts =
        (skippedReasons.unresolved_hosts ?? 0) + 1;
      continue;
    }
    const rewritten: ProxyNode = { ...node, server };
    if (
      original !== server &&
      !isIP(original) &&
      !node.sni &&
      !node.servername &&
      !node["disable-sni"]
    ) {
      rewritten.sni = original;
    }
    proxies.push(rewritten);
  }
  return { proxies, skippedReasons };
}
