import { isIP } from "node:net";
import type {
  LatestVersionPointer,
  ProviderVersionMeta,
  ProxyNode,
} from "../types.ts";
import {
  AirportDnsError,
  dnsResolutionMode,
  isValidDnsRecord,
  resolveAirportDns,
  type AirportDnsResolver,
  type ResolvedDnsRecord,
} from "./airport-dns.ts";
import {
  readVerifiedProvider,
  type DerivedBuild,
  type DerivedInput,
} from "./derived-storage.ts";
import { rewriteShadowrocketHosts } from "./shadowrocket-hosts.ts";
import {
  serializeShadowrocket,
  shadowrocketSkipReason,
} from "./shadowrocket-serializer.ts";
import { readVerifiedRaw, sha256Hex } from "./storage.ts";
import {
  PROVIDER_HOSTS_GENERATOR_VERSION,
  rewritesProviderHosts,
  rewriteProviderHosts,
} from "./provider-hosts.ts";
import { parseAndValidateProvider } from "./validator.ts";

// The immutable meta digest pins all three artifacts, including hosts and DNS.
// These version numbers are independent of the historical Clash generator.
export async function shadowrocketInput(
  pointer: LatestVersionPointer,
): Promise<DerivedInput> {
  const rendererVersion = "sr-2";
  const policyVersion = "dns-1:" + dnsResolutionMode(pointer.providerSlug);
  return {
    slug: pointer.providerSlug,
    subscriptionId: pointer.subscriptionId,
    uid: pointer.uid,
    baseVersionId: pointer.versionId,
    baseMetaSha256: pointer.metaSha256,
    rendererVersion,
    policyVersion,
    dependencies: [],
    inputFingerprint: await sha256Hex(
      JSON.stringify([pointer.metaSha256, rendererVersion, policyVersion]),
    ),
  };
}

export function isAggregate(meta: ProviderVersionMeta) {
  return meta.providerSlug === "main" || !!meta.internalDependencies?.length;
}

interface DnsTask {
  resolver: AirportDnsResolver;
  previous?: ResolvedDnsRecord[];
  force?: boolean;
  source?: ProjectionSource;
}

export type ProjectionSource = Awaited<ReturnType<typeof loadProjectionSource>>;

export async function loadProjectionSource(
  bucket: R2Bucket,
  meta: ProviderVersionMeta,
) {
  const [provider, raw] = await Promise.all([
    readVerifiedProvider(bucket, meta),
    readVerifiedRaw(bucket, meta),
  ]);
  const parsed = parseAndValidateProvider(new TextDecoder().decode(provider));
  if (!parsed.valid || !parsed.proxies) throw new Error("Invalid Provider");
  const source = parseAndValidateProvider(new TextDecoder().decode(raw), true);
  const config = source.fullConfig;
  // 1.1.0 may have selected a private first candidate. Only rewind the
  // mapping if replay reproduces the verified Provider exactly.
  let original = parsed.proxies;
  if (
    config?.hosts &&
    source.proxies &&
    rewritesProviderHosts(meta.providerSlug) &&
    meta.generatorVersion === PROVIDER_HOSTS_GENERATOR_VERSION &&
    JSON.stringify(
      rewriteProviderHosts(source.proxies, config.hosts).proxies,
    ) === JSON.stringify(original)
  ) {
    original = source.proxies;
  }
  return { parsedRaw: source, original, config, provider: parsed.proxies };
}

// A snapshot belongs to the exact child manifest used in this aggregate.
// Its records were resolved by this task, even when their TTL is zero.
export async function prepareShadowrocket(
  meta: ProviderVersionMeta,
  original: ProxyNode[],
  config?: Record<string, unknown>,
  task?: DnsTask | { snapshot: ResolvedDnsRecord[] },
) {
  const rewritten = rewriteShadowrocketHosts(original, config?.hosts);
  const mode = dnsResolutionMode(meta.providerSlug);
  let nodes = rewritten.proxies;
  let records: ResolvedDnsRecord[] = [];
  if (mode !== "off") {
    const domains = nodes
      .filter((n) => !isIP(String(n.server)) && !shadowrocketSkipReason(n))
      .map((n) => String(n.server));
    if (domains.length) {
      if (!task) throw new AirportDnsError("专用 DNS 尚未就绪");
      records =
        "snapshot" in task
          ? task.snapshot
          : await resolveAirportDns(
              task.resolver,
              mode,
              config?.dns,
              domains,
              task.previous,
              task.force,
            );
      if (records.some((record) => !isValidDnsRecord(record)))
        throw new AirportDnsError("专用 DNS 结果无效");
      const mapping = Object.fromEntries(records.map((r) => [r.domain, r.ip]));
      if (
        mode === "required" &&
        domains.some((domain) => !Object.hasOwn(mapping, domain))
      )
        throw new AirportDnsError("专用 DNS 解析不完整");
      nodes = rewriteShadowrocketHosts(nodes, mapping).proxies;
    }
  }
  return { nodes, records, skipped: rewritten.skippedReasons };
}

// With no task this is the read-only cold path. It cannot perform network I/O.
export async function renderShadowrocket(
  bucket: R2Bucket,
  meta: ProviderVersionMeta,
  task?: DnsTask,
): Promise<DerivedBuild> {
  const { original, config } =
    task?.source ?? (await loadProjectionSource(bucket, meta));
  const { nodes, records, skipped } = await prepareShadowrocket(
    meta,
    original,
    config,
    task,
  );
  const { base64, exportedCount, skippedReasons } =
    serializeShadowrocket(nodes);
  for (const [reason, count] of Object.entries(skipped)) {
    skippedReasons[reason] = (skippedReasons[reason] ?? 0) + count;
  }
  return {
    base64,
    exportedCount,
    skippedCount: original.length - exportedCount,
    skippedReasons,
    ...(records.length
      ? {
          dns: records,
          expiresAt: Math.min(
            ...records.map((r) => Date.parse(r.resolvedAt) + r.ttl * 1000),
          ),
        }
      : {}),
  };
}
