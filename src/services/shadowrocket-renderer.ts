import { isIP } from "node:net";
import type {
  DnsMode,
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
import {
  getProviderSourceSettings,
  readVerifiedRaw,
  sha256Hex,
} from "./storage.ts";
import {
  PROVIDER_HOSTS_GENERATOR_VERSION,
  PROVIDER_HOSTS_GENERAL_GENERATOR_VERSION,
  rewritesProviderHosts,
  rewriteProviderHosts,
  rewriteGeneralProviderHosts,
} from "./provider-hosts.ts";
import { parseAndValidateProvider } from "./validator.ts";

// The immutable meta digest pins all three artifacts, including hosts and DNS.
// These version numbers are independent of the historical Clash generator.
export async function shadowrocketInput(
  pointer: LatestVersionPointer,
  dnsMode?: DnsMode,
): Promise<DerivedInput> {
  const rendererVersion = "sr-3";
  const policyVersion =
    "dns-1:" + dnsResolutionMode(pointer.providerSlug, dnsMode);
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

// Source settings can change independently of the immutable base version.
export async function isPolicyCurrent(bucket: R2Bucket, input: DerivedInput) {
  const { dnsMode, corrupted } = await getProviderSourceSettings(
    bucket,
    input.slug,
  );
  if (corrupted) return false;
  return (
    input.policyVersion === "dns-1:" + dnsResolutionMode(input.slug, dnsMode)
  );
}

export function isAggregate(meta: ProviderVersionMeta) {
  return meta.providerSlug === "main" || !!meta.internalDependencies?.length;
}

export interface DnsTask {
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
  const replay =
    meta.generatorVersion === PROVIDER_HOSTS_GENERAL_GENERATOR_VERSION
      ? rewriteGeneralProviderHosts
      : rewritesProviderHosts(meta.providerSlug) &&
          meta.generatorVersion === PROVIDER_HOSTS_GENERATOR_VERSION
        ? rewriteProviderHosts
        : undefined;
  if (
    config?.hosts &&
    source.proxies &&
    replay &&
    JSON.stringify(replay(source.proxies, config.hosts).proxies) ===
      JSON.stringify(original)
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
  dnsMode?: DnsMode,
) {
  const rewritten = rewriteShadowrocketHosts(original, config?.hosts);
  const mode = dnsResolutionMode(meta.providerSlug, dnsMode);
  let nodes = rewritten.proxies;
  let records: ResolvedDnsRecord[] = [];
  if (mode !== "off") {
    const domains = new Set<string>();
    for (const node of nodes) {
      const server = String(node.server);
      if (
        !isIP(server) &&
        !domains.has(server) &&
        !shadowrocketSkipReason(node)
      )
        domains.add(server);
    }
    if (domains.size) {
      if (!task) throw new AirportDnsError("missing_endpoint");
      records =
        "snapshot" in task
          ? task.snapshot
          : await resolveAirportDns(
              task.resolver,
              mode,
              config?.dns,
              [...domains],
              task.previous,
              task.force,
            );
      if (records.some((record) => !isValidDnsRecord(record)))
        throw new AirportDnsError("no_public_ipv4");
      const mapping = Object.fromEntries(records.map((r) => [r.domain, r.ip]));
      if (
        mode === "required" &&
        [...domains].some((domain) => !Object.hasOwn(mapping, domain))
      )
        throw new AirportDnsError("empty");
      nodes = rewriteShadowrocketHosts(nodes, mapping).proxies;
    }
  }
  return { nodes, records, skipped: rewritten.skippedReasons };
}

export function dnsMetadata(records: ResolvedDnsRecord[]) {
  if (!records.length) return {};
  return {
    dns: records,
    lastResolvedAt: new Date(
      Math.max(...records.map((r) => Date.parse(r.resolvedAt))),
    ).toISOString(),
    expiresAt: Math.min(
      ...records.map((r) => Date.parse(r.resolvedAt) + r.ttl * 1000),
    ),
  };
}

// With no task this is the read-only cold path. It cannot perform network I/O.
export async function renderShadowrocket(
  bucket: R2Bucket,
  meta: ProviderVersionMeta,
  task?: DnsTask,
  dnsMode?: DnsMode,
): Promise<DerivedBuild> {
  const { original, config } =
    task?.source ?? (await loadProjectionSource(bucket, meta));
  const { nodes, records, skipped } = await prepareShadowrocket(
    meta,
    original,
    config,
    task,
    dnsMode,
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
    ...dnsMetadata(records),
  };
}
