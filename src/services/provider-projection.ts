import { verifyDownloadAuth } from "../security/auth.ts";
import { validateSlug } from "../security/ssrf.ts";
import type { Env, ProxyNode } from "../types.ts";
import {
  parseAndValidateProvider,
  type ParsedProviderResult,
} from "./validator.ts";

const maxDependencies = 8;
const maxNodes = 2_000;
const maxBytes = 4 * 1024 * 1024;

export class ProjectionError extends Error {}

export interface MainDependency {
  slug: string;
  excludeFilter?: string[];
}

export interface SourcedProxy {
  sourceSlug: string;
  sourceUid: string;
  sourceIndex: number;
  originalName: string;
  proxy: ProxyNode;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function internalSlug(value: unknown, origin: string, env: Env) {
  if (typeof value !== "string") return;
  // Require the literal path: URL normalizes dot segments and backslashes.
  const path = /^https:\/\/[^/?#@\\\s]+(\/[^?#\\\s]+)$/i.exec(value)?.[1];
  if (!path) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (
    url.origin !== origin ||
    path !== url.pathname ||
    !verifyDownloadAuth(url, env)
  )
    return;
  if (/^\/managed-provider\/imm\/[a-f0-9]{64}\/[^/]+$/.test(url.pathname))
    return "imm";
  const slug = /^\/provider\/([^/]+)\/[^/]+$/.exec(url.pathname)?.[1];
  if (slug && validateSlug(slug)) return slug;
}

export function dependenciesOf(providers: unknown, env: Env) {
  if (providers == null || !env.PUBLIC_BASE_URL) return [];
  if (!record(providers)) throw new ProjectionError("Invalid proxy-providers");
  const origin = new URL(env.PUBLIC_BASE_URL).origin;
  const dependencies = new Map<string, MainDependency>();
  for (const entry of Object.values(providers)) {
    if (!record(entry) || (entry.type !== undefined && entry.type !== "http"))
      continue;
    const slug = internalSlug(entry.url, origin, env);
    if (!slug || dependencies.has(slug)) continue;
    if (slug === "main") throw new ProjectionError("Recursive main dependency");
    if (dependencies.size >= maxDependencies)
      throw new ProjectionError("More than 8 internal dependencies");
    const filter = entry["exclude-filter"];
    const excludeFilter = typeof filter === "string" ? [filter] : filter;
    if (
      excludeFilter != null &&
      (!Array.isArray(excludeFilter) ||
        !excludeFilter.every((p) => typeof p === "string"))
    )
      throw new ProjectionError("Invalid exclude-filter");
    dependencies.set(slug, { slug, excludeFilter: excludeFilter ?? undefined });
  }
  return [...dependencies.values()];
}

export function assertLeafProvider(
  raw: string | ParsedProviderResult,
  env: Env,
): void {
  if (extractMainProjection(raw, env).dependencies.length)
    throw new ProjectionError("Nested internal provider dependency");
}

// Read raw.yaml, since provider.yaml may already contain a historical expansion.
// Inspect the original entries directly: normalized entries omit untyped URLs.
export function extractMainProjection(
  raw: string | ParsedProviderResult,
  env: Env,
) {
  const parsed =
    typeof raw === "string" ? parseAndValidateProvider(raw, true) : raw;
  if (!parsed.valid || !parsed.proxies)
    throw new ProjectionError("Invalid provider source");
  checkNodeCount(parsed.proxies.length);
  return {
    inline: parsed.proxies,
    dependencies: dependenciesOf(parsed.fullConfig?.["proxy-providers"], env),
    hosts: parsed.fullConfig?.hosts,
    dns: parsed.fullConfig?.dns,
  };
}

export function assertProjectionSize(body: string) {
  if (
    body.length > maxBytes ||
    new TextEncoder().encode(body).byteLength > maxBytes
  )
    throw new ProjectionError("Projection exceeds 4 MiB");
}

function checkNodeCount(count: number) {
  if (count > maxNodes)
    throw new ProjectionError("Projection exceeds 2000 nodes");
}

function excludePatterns(filters: string[]) {
  if (filters.length > 64)
    throw new ProjectionError("Too many exclude filters");
  return filters.filter(Boolean).map((pattern) => {
    if (pattern.length > 1024)
      throw new ProjectionError("Exclude filter too long");
    try {
      return new RegExp(pattern.replace(/^\(\?i\)/, ""), "i");
    } catch {
      throw new ProjectionError("Invalid exclude-filter");
    }
  });
}

export function sourcedProxies(
  sourceSlug: string,
  sourceUid: string,
  proxies: ProxyNode[],
  excludeFilter: string[] = [],
): SourcedProxy[] {
  checkNodeCount(proxies.length);
  const patterns = excludePatterns(excludeFilter);
  const nodes: SourcedProxy[] = [];
  for (const [sourceIndex, proxy] of proxies.entries()) {
    if (!patterns.some((re) => re.test(proxy.name)))
      nodes.push({
        sourceSlug,
        sourceUid,
        sourceIndex,
        originalName: proxy.name,
        proxy,
      });
  }
  return nodes;
}

export function projectProvider(nodes: SourcedProxy[]): ProxyNode[] {
  checkNodeCount(nodes.length);
  return materializeProviderProxies(nodes.map((node) => node.proxy)).proxies;
}

// A Mihomo Provider serves connectable nodes only, first occurrence wins.
export function materializeProviderProxies(
  inline: ProxyNode[],
  dependencies: ProxyNode[] = [],
) {
  const seen = new Set<string>();
  const proxies: ProxyNode[] = [];
  let droppedDirect = 0;
  let droppedDuplicate = 0;
  for (const proxy of dependencies.length
    ? inline.concat(dependencies)
    : inline) {
    if (proxy.type === "direct") droppedDirect++;
    else if (seen.has(proxy.name)) droppedDuplicate++;
    else {
      seen.add(proxy.name);
      proxies.push(proxy);
    }
  }
  return { proxies, droppedDirect, droppedDuplicate };
}

export function projectShadowrocket(nodes: SourcedProxy[]): ProxyNode[] {
  checkNodeCount(nodes.length);
  // Keep the same display names the serializer writes into URI fragments.
  // Reserve all real names first so suffixes cannot shadow a later node.
  const reserved = new Set<string>();
  const sources = new Map<string, Set<string>>();
  const unique: { name: string; node: SourcedProxy }[] = [];
  for (const node of nodes) {
    if (node.proxy.type === "direct") continue;
    const name = node.originalName.replace(/[\r\n\0]/g, "").trim();
    const seen = sources.get(node.sourceSlug) ?? new Set<string>();
    if (seen.has(name)) continue;
    seen.add(name);
    sources.set(node.sourceSlug, seen);
    reserved.add(name);
    unique.push({ name, node });
  }
  const used = new Set<string>();
  return unique.map(({ name, node }) => {
    if (!used.has(name)) {
      used.add(name);
      return node.proxy;
    }
    const base = name + " [" + node.sourceSlug + "]";
    let candidate = base;
    for (let i = 2; reserved.has(candidate) || used.has(candidate); i++)
      candidate = base + " #" + i;
    used.add(candidate);
    return { ...node.proxy, name: candidate };
  });
}
