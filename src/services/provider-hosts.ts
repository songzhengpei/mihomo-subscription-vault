import { isIP } from "node:net";
import type { ProxyNode, ProviderVersionMeta } from "../types.ts";
import { getVersionProfileForDownload } from "./storage.ts";
import { parseAndValidateProvider } from "./validator.ts";

export const PROVIDER_HOSTS_GENERATOR_VERSION = "1.1.0";

export function rewritesProviderHosts(slug: string): boolean {
  return slug === "flower" || slug === "imm";
}

export async function readProviderHosts(
  bucket: R2Bucket,
  slug: string,
  version: string,
  meta?: ProviderVersionMeta,
) {
  const bytes = await getVersionProfileForDownload(bucket, slug, version, meta);
  if (!bytes) return;
  const parsed = parseAndValidateProvider(new TextDecoder().decode(bytes));
  return { hosts: parsed.fullConfig?.hosts, proxies: parsed.proxies ?? [] };
}

function address(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (
    isIP(host) ||
    (host.length <= 253 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
        host,
      ))
  )
    return host;
}

function usableTarget(value: unknown): string | undefined {
  const host = address(value);
  if (!host || host === "localhost.localdomain" || host.endsWith(".localhost"))
    return;
  if (isIP(host) === 4 && /^(?:0\.|127\.|255\.255\.255\.255$)/.test(host))
    return;
  if (isIP(host) === 6) {
    const ipv6 = new URL(`http://[${host}]`).hostname;
    if (
      ipv6 === "[::]" ||
      ipv6 === "[::1]" ||
      /^\[::ffff:(?:0|7f[\da-f]{2}):/.test(ipv6)
    )
      return;
  }
  return host;
}

export function rewriteProviderHosts(proxies: ProxyNode[], hosts: unknown) {
  const entries = new Map<string, unknown>();
  if (hosts && typeof hosts === "object" && !Array.isArray(hosts)) {
    for (const [key, value] of Object.entries(hosts)) {
      const host = address(key);
      if (host) entries.set(host, value);
    }
  }
  const aliases = new Map<string, string>();
  const unresolved = new Set<string>();
  for (const proxy of proxies) {
    const original = address(proxy.server);
    if (
      !original ||
      !entries.has(original) ||
      aliases.has(original) ||
      unresolved.has(original)
    )
      continue;
    const visited = new Set<string>();
    let target: string | undefined = original;
    while (target && entries.has(target) && !visited.has(target)) {
      visited.add(target);
      const values = entries.get(target);
      target = (Array.isArray(values) ? values : [values])
        .map(usableTarget)
        .find((value) => value !== undefined && !visited.has(value));
    }
    if (target && !visited.has(target)) aliases.set(original, target);
    else unresolved.add(original);
  }

  const nodes = proxies.map((proxy) => {
    const original = address(proxy.server);
    const target = original && aliases.get(original);
    if (!target) return proxy;
    const rewritten: ProxyNode = { ...proxy, server: target };
    const type = proxy.type.toLowerCase();
    if (!proxy.sni && !proxy.servername) {
      if (type === "vmess" || type === "vless") {
        rewritten.servername = proxy.server;
      } else if (
        ["trojan", "hysteria", "hysteria2", "tuic", "anytls"].includes(type)
      ) {
        rewritten.sni = proxy.server;
      }
    }
    return rewritten;
  });
  return { proxies: nodes, aliases, unresolved };
}
