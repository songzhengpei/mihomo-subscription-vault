import {
  AirportDnsError,
  type AirportDnsResolver,
  createDnsResolver,
  effectiveMode,
  airportDnsTargets,
  dohServers,
  hostname,
  resolveDnsTargets,
} from "./airport-dns.ts";
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Pair,
  parseDocument,
  Scalar,
} from "yaml";
import type { YAMLMap, YAMLSeq } from "yaml";
import type { Env, ProxyNode } from "../types.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import { distributionHeaders } from "../routes/distribution-headers.ts";
import {
  getLatest,
  getProviderMeta,
  readNetworkSettings,
  managedProfileKey,
  getProviderSourceSettings,
  PublicProviderError,
  sha256Hex,
  resolveAndVerifyProfileBytes,
} from "./storage.ts";
import {
  generateProviderYaml,
  parseAndValidateProvider,
  validateMainConfigYaml,
} from "./validator.ts";
import { rewriteProviderHosts } from "./provider-hosts.ts";

const dnsAnchor = "airportPrivateDNS";
const generated = "由 imm 订阅更新生成";
const providerName = "ImmTelecom";
const managedPath = "/managed-provider/imm";
const digestPattern = /^[0-9a-f]{64}$/;

export type ImmMainSyncResult =
  { status: "updated" | "unchanged" } | { status: "failed"; message: string };

class ImmSyncError extends Error {}

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function removeImmServerOverrides(provider: YAMLMap, hosts: YAMLMap): void {
  const override = provider.get("override", true);
  if (!isMap(override)) return;
  const expressions = override.get("override-expr", true);
  if (!isSeq(expressions)) return;
  const rewritten =
    /^\(select\(\.server == "([^"\r\n]+)"\) \| \.server\) = "([^"\r\n]+)"$/;
  const removed = new Set<string>();
  expressions.items = expressions.items.filter((item) => {
    if (!isScalar(item) || typeof item.value !== "string") return true;
    const match = rewritten.exec(item.value);
    if (!match) return true;
    const [, source, target] = match;
    if (!source || !target || hosts.get(source) !== target) return true;
    removed.add(source);
    return false;
  });
  for (const source of removed) hosts.delete(source);
  if (removed.size && !expressions.items.length)
    override.delete("override-expr");
}

function normalizedImm(raw: Record<string, unknown>, proxies: ProxyNode[]) {
  const dns = record(raw.dns);
  const defaultDoh = dohServers(dns.nameserver);
  const rewritten = rewriteProviderHosts(proxies, raw.hosts);
  const inline = Array.isArray(raw.proxies) ? (raw.proxies as ProxyNode[]) : [];
  const source = rewriteProviderHosts(inline, raw.hosts);
  if (rewritten.unresolved.size || source.unresolved.size) {
    throw new ImmSyncError("上游的节点域名映射无效或存在循环");
  }
  const targets = airportDnsTargets(
    dns,
    rewritten.proxies.map((node) =>
      typeof node.server === "string" ? node.server : "",
    ),
    "required",
  );
  const policy = new Map(targets);
  for (const [original, target] of [...source.aliases, ...rewritten.aliases]) {
    const endpoints = targets.get(target);
    if (endpoints) policy.set(original, endpoints);
  }
  if (!targets.size) throw new ImmSyncError("上游完整配置缺少可验证的节点域名");

  const filter = new Set(policy.keys());
  const dohHosts = new Set<string>();
  for (const endpoint of [...defaultDoh, ...[...policy.values()].flat()]) {
    try {
      const host = hostname(new URL(endpoint).hostname);
      if (host) dohHosts.add(host);
    } catch {
      /* ignore malformed endpoint */
    }
  }
  for (const host of dohHosts) filter.add(host);
  if (
    dns["fake-ip-filter-mode"] !== "whitelist" &&
    Array.isArray(dns["fake-ip-filter"])
  ) {
    for (const entry of dns["fake-ip-filter"]) {
      // Rule-set references belong to the upstream profile. Import domain patterns only.
      if (
        typeof entry === "string" &&
        (hostname(entry.replace(/^(?:\+|\*)\./, "")) ||
          /^(?:[+*]\.)?(?:[a-z0-9*-]+\.)+[a-z0-9*-]+$/i.test(entry))
      )
        filter.add(entry);
    }
  }
  return {
    normalized: rewritten.proxies,
    targets,
    policy,
    filter,
    defaultDoh,
    dohHosts: [...dohHosts],
  };
}

// One bounded, optional receipt per bucket. No URLs, tokens or node names.
const receiptKey = "vault/main-config/managed/dns-check-v1.json";
const reuseMs = 10 * 60_000;

interface DnsReceipt {
  digest: string;
  checked: number;
  preferred: string[];
}

async function readReceipt(bucket: R2Bucket): Promise<DnsReceipt | undefined> {
  try {
    const receipt = await (await bucket.get(receiptKey))?.json<DnsReceipt>();
    if (
      receipt &&
      Number.isSafeInteger(receipt.checked) &&
      digestPattern.test(receipt.digest) &&
      Array.isArray(receipt.preferred) &&
      receipt.preferred.length <= 24 &&
      receipt.preferred.every(
        (v) => typeof v === "string" && digestPattern.test(v),
      )
    )
      return receipt;
  } catch {
    /* Optional optimization. Verify live on a cache miss. */
  }
}

async function currentProfile(bucket: R2Bucket, slug: string) {
  try {
    return await resolveAndVerifyProfileBytes(bucket, slug);
  } catch (error) {
    if (
      error instanceof PublicProviderError &&
      error.code === "CONFIG_NOT_FOUND"
    )
      return;
    throw error;
  }
}

function clearGenerated(map: YAMLMap, migrateLegacy = false) {
  const comments: string[] = [];
  for (const { key, value } of [...map.items]) {
    if (!isScalar(key)) continue;
    const legacy =
      migrateLegacy && isAlias(value) && value.source === dnsAnchor;
    const managed =
      (isScalar(value) || isSeq(value)) && value.comment === generated;
    if (!legacy && !managed) continue;
    if (key.commentBefore) comments.push(key.commentBefore);
    map.delete(key.value);
  }
  return comments;
}

function isPolicyRuleKey(key: unknown): boolean {
  if (typeof key !== "string") return false;
  return key
    .split(",")
    .some((part) => /^(?:rule-set|geosite):/i.test(part.trim()));
}

function createGeneratedPair(
  map: YAMLMap,
  key: string,
  value: Scalar | YAMLSeq,
  comment?: string,
) {
  if (map.has(key)) throw new ImmSyncError("imm DNS 与主配置中的手写规则冲突");
  if (isSeq(value)) value.flow = true;
  value.comment = generated;
  const node = new Scalar(key);
  if (comment) node.commentBefore = comment;
  return new Pair(node, value);
}

function artifactKey(digest: string) {
  return `vault/main-config/managed/imm/${digest}.yaml`;
}

async function sha256(bytes: ArrayBuffer) {
  return checksumHex(await crypto.subtle.digest("SHA-256", bytes));
}

function checksumHex(digest: ArrayBuffer) {
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

export async function readManagedMainProfile(
  bucket: R2Bucket,
  baseVersion: string,
) {
  const object = await bucket.get(managedProfileKey(baseVersion));
  if (!object) return;
  // The managed URL pins an immutable snapshot. When the source is removed
  // or opts out of DNS sync, use the original profile's live Provider link.
  const [latest, settings] = await Promise.all([
    getLatest(bucket, "imm"),
    getProviderSourceSettings(bucket, "imm"),
  ]);
  // Legacy snapshots have no checksum. Fall back to the verified source until the next sync.
  if (!latest || settings.dnsMode === "off" || !object.checksums?.sha256) {
    await object.body?.cancel?.();
    return;
  }
  const bytes = await object.arrayBuffer();
  const digest = await sha256(bytes);
  if (
    bytes.byteLength !== object.size ||
    digest !== checksumHex(object.checksums.sha256)
  )
    throw new PublicProviderError(
      "CONFIG_CORRUPTED",
      "托管主配置完整性校验失败",
    );
  return {
    bytes,
    contentLength: bytes.byteLength,
    sha256: digest,
  };
}

async function readVerifiedSource(
  bucket: R2Bucket,
  artifact: { key: string; sha256: string; contentLength: number },
) {
  const object = await bucket.get(artifact.key);
  if (!object) throw new ImmSyncError("原始订阅快照不存在");
  const bytes = await object.arrayBuffer();
  if (
    bytes.byteLength !== artifact.contentLength ||
    (await sha256(bytes)) !== artifact.sha256
  ) {
    throw new ImmSyncError("原始订阅快照完整性校验失败");
  }
  return new TextDecoder().decode(bytes);
}

export async function syncImmMainConfig(
  env: Env,
  updatedImm?: {
    version: string;
    upstream?: Record<string, unknown>;
    proxies: ProxyNode[];
  },
  requestId?: string,
  resolver?: AirportDnsResolver,
): Promise<ImmMainSyncResult | undefined> {
  try {
    const bucket = env.SUBSCRIPTION_BUCKET;
    const settings = await readNetworkSettings(bucket, "imm");
    if (settings.corrupted) throw new ImmSyncError("无法确认订阅出口");
    if (settings.dnsMode === "off") return;
    const active = await currentProfile(bucket, "main");
    if (!active) return;
    const baseVersion = active.pointer.versionId;
    const source = await readVerifiedSource(bucket, active.meta.artifacts.raw);
    const doc = parseDocument(source);
    if (doc.errors.length) return;
    const provider = doc.getIn(["proxy-providers", providerName], true);
    const anchor = doc.get(dnsAnchor, true);
    if (!isMap(provider) || !isSeq(anchor)) return;
    const providerUrl = provider.get("url");
    if (typeof providerUrl !== "string" || !env.PUBLIC_BASE_URL) return;
    const url = new URL(providerUrl);
    const base = new URL(env.PUBLIC_BASE_URL);
    if (url.origin !== base.origin || !verifyDownloadAuth(url, env)) return;
    const segments = url.pathname.split("/");
    if (!(
      segments[2] === "imm" &&
      ((segments[1] === "provider" && segments.length === 4) ||
        (segments[1] === "managed-provider" &&
          segments.length === 5 &&
          digestPattern.test(segments[3]!)))
    ))
      return;

    if (!updatedImm) {
      const immVersion = await currentProfile(bucket, "imm");
      if (!immVersion) return;
      const { raw: rawRef, provider: providerRef } = immVersion.meta.artifacts;
      const [rawText, nodeText] = await Promise.all([
        readVerifiedSource(bucket, rawRef),
        readVerifiedSource(bucket, providerRef),
      ]);
      const raw = parseAndValidateProvider(rawText);
      const proxies = parseAndValidateProvider(nodeText);
      if (!raw.valid || !proxies.valid || !proxies.proxies)
        throw new ImmSyncError("无法读取 imm 当前快照");
      updatedImm = {
        version: immVersion.pointer.versionId,
        upstream: raw.fullConfig,
        proxies: proxies.proxies,
      };
    }
    if (!updatedImm.upstream)
      throw new ImmSyncError(
        "本次 imm 订阅只包含节点，缺少同步专用 DNS 所需的完整配置",
      );
    const imm = normalizedImm(updatedImm.upstream, updatedImm.proxies);
    const dns = doc.get("dns", true);
    const hosts = doc.get("hosts", true);
    if (
      !isMap(dns) ||
      !isMap(hosts) ||
      dns.get("fake-ip-filter-mode") === "whitelist"
    ) {
      throw new ImmSyncError(
        "手搓主配置缺少 DNS、hosts 或使用了 fake-IP 白名单",
      );
    }
    const policy = dns.get("proxy-server-nameserver-policy", true);
    const generalPolicy = dns.get("nameserver-policy", true);
    const filter = dns.get("fake-ip-filter", true);
    if (!isMap(policy) || !isMap(generalPolicy) || !isSeq(filter)) {
      throw new ImmSyncError(
        "手搓主配置缺少节点 DNS 策略、普通 DNS 策略或 fake-IP 排除列表",
      );
    }
    removeImmServerOverrides(provider, hosts);
    for (const map of [policy, generalPolicy]) {
      const notes = clearGenerated(map, true);
      const generatedPairs: Pair[] = [];
      for (const [host, endpoints] of imm.policy) {
        generatedPairs.push(
          createGeneratedPair(
            map,
            host,
            doc.createNode(endpoints),
            notes.shift(),
          ),
        );
      }
      if (generatedPairs.length) {
        const insertAt = map.items.findIndex(
          (pair) => isScalar(pair.key) && isPolicyRuleKey(pair.key.value),
        );
        if (insertAt >= 0) {
          map.items.splice(insertAt, 0, ...generatedPairs);
        } else {
          map.items.push(...generatedPairs);
        }
      }
      if (notes.length)
        map.comment = [map.comment, ...notes].filter(Boolean).join("\n");
    }
    clearGenerated(hosts);
    filter.items = filter.items.filter(
      (item) => !isScalar(item) || item.comment !== generated,
    );
    const existing = new Set(
      filter.items.map((item) => (isScalar(item) ? item.value : undefined)),
    );
    for (const entry of imm.filter) {
      if (existing.has(entry)) continue;
      const node = doc.createNode(entry);
      if (isScalar(node)) node.comment = generated;
      filter.add(node);
    }
    const rules = doc.get("rules", true);
    if (isSeq(rules)) {
      rules.items = rules.items.filter(
        (item) => !isScalar(item) || item.comment !== generated,
      );
      const existingDirect = new Set<string>();
      for (const item of rules.items) {
        if (!isScalar(item) || typeof item.value !== "string") continue;
        const parts = item.value.split(",").map((part) => part.trim());
        if (
          parts.length >= 3 &&
          parts[0]?.toUpperCase() === "DOMAIN" &&
          parts[2]?.toUpperCase() === "DIRECT" &&
          parts[1]
        ) {
          const existingHost = hostname(parts[1]);
          if (existingHost) existingDirect.add(existingHost);
        }
      }
      const generatedRules: Scalar[] = [];
      for (const host of imm.dohHosts) {
        if (existingDirect.has(host)) continue;
        const node = doc.createNode(`DOMAIN,${host},DIRECT`);
        if (isScalar(node)) {
          node.comment = generated;
          generatedRules.push(node);
        }
      }
      if (generatedRules.length) {
        rules.items.unshift(...generatedRules);
      }
    }
    if (imm.defaultDoh.length)
      anchor.items = doc.createNode(imm.defaultDoh).items;

    const providerYaml = generateProviderYaml(imm.normalized);
    const bytes = new TextEncoder().encode(providerYaml);
    const digest = await sha256(new Uint8Array(bytes).buffer);
    url.pathname = `${managedPath}/${digest}/${segments.at(-1)}`;
    provider.set("url", url.href);
    provider.set("path", `./proxy_providers/imm-managed-${digest}.yaml`);
    const yaml = doc.toString({ lineWidth: 0 });
    validateMainConfigYaml(yaml);
    const profileKey = managedProfileKey(baseVersion);
    const key = artifactKey(digest);
    // Rendered bytes include the node digest, all DNS policies and the parent config.
    const [previous, receipt, fingerprint, snapshot] = await Promise.all([
      bucket.get(profileKey),
      readReceipt(bucket),
      sha256Hex(yaml),
      bucket.get(key),
    ]);
    const unchanged =
      previous &&
      (await previous.text()) === yaml &&
      previous.checksums?.sha256 &&
      checksumHex(previous.checksums.sha256) === fingerprint;
    if (snapshot && (await snapshot.text()) !== providerYaml)
      throw new ImmSyncError("imm 节点快照完整性校验失败");
    const age = receipt ? Date.now() - receipt.checked : -1;
    const reuse = receipt?.digest === fingerprint && age >= 0 && age < reuseMs;
    const started = Date.now();
    if (!reuse) {
      const records = await resolveDnsTargets(
        resolver ??
          createDnsResolver(
            env,
            "imm",
            effectiveMode(env, "imm", settings.fetchMode),
          ),
        imm.targets,
        age >= 0 && age < 86400000 ? (receipt?.preferred ?? []) : [],
      ).catch((error) => {
        console.warn("imm-dns:failed", {
          requestId,
          targets: imm.targets.size,
          elapsedMs: Date.now() - started,
        });
        throw error;
      });
      await bucket
        .put(
          receiptKey,
          JSON.stringify({
            digest: fingerprint,
            checked: Date.now(),
            preferred: [...new Set(records.map((r) => r.endpointHash))],
          }),
        )
        .catch(() => console.warn("imm-dns:receipt-write-failed"));
    }
    console.info("imm-dns:verified", {
      requestId,
      reused: reuse,
      targets: imm.targets.size,
      elapsedMs: Date.now() - started,
    });
    if (!snapshot) {
      const written = await bucket.put(key, bytes, {
        sha256: digest,
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "text/yaml; charset=utf-8" },
      });
      if (!written && (await (await bucket.get(key))?.text()) !== providerYaml)
        throw new ImmSyncError("imm 节点快照保存失败");
    }
    const [latestImm, latestMain] = await Promise.all([
      getLatest(bucket, "imm"),
      getLatest(bucket, "main"),
    ]);
    if (
      latestImm?.versionId !== updatedImm.version ||
      latestMain?.versionId !== baseVersion
    ) {
      throw new ImmSyncError("订阅在同步期间已更新，请重试");
    }
    if (unchanged) return { status: "unchanged" };
    const published = await bucket.put(profileKey, yaml, {
      sha256: fingerprint,
      onlyIf: previous
        ? { etagMatches: previous.etag }
        : { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "text/yaml; charset=utf-8" },
    });
    if (!published)
      throw new ImmSyncError("主配置在同步期间被修改，请再点一次更新");
    return { status: "updated" };
  } catch (error) {
    if (error instanceof AirportDnsError)
      return { status: "failed", message: error.message + "，主配置未发布" };
    if (error instanceof ImmSyncError)
      return { status: "failed", message: error.message };
    return { status: "failed", message: "imm 主配置同步失败，请重试" };
  }
}

export async function handleManagedImm(
  request: Request,
  env: Env,
  digest: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  if (!verifyDownloadAuth(new URL(request.url), env))
    return new Response(null, { status: 403 });
  if (!digestPattern.test(digest)) return new Response(null, { status: 404 });
  const bucket = env.SUBSCRIPTION_BUCKET;
  const [object, latest] = await Promise.all([
    bucket.get(artifactKey(digest)),
    getLatest(bucket, "imm", {
      includeGeneratorVersion: false,
      includeMeta: true,
    }).catch(() => null),
  ]);
  if (!object) return new Response(null, { status: 404 });
  const bytes = await object.arrayBuffer();
  if ((await sha256(bytes)) !== digest)
    return new Response(null, { status: 500 });
  const etag = `"${digest}"`;
  const headers = new Headers({
    "Content-Type": "text/yaml; charset=utf-8",
    "Cache-Control": "no-store",
    ETag: etag,
    "Content-Length": String(bytes.byteLength),
  });
  const meta =
    latest?.meta?.distribution ??
    (latest
      ? await getProviderMeta(bucket, "imm", latest.versionId).catch(() => null)
      : null);
  if (meta) distributionHeaders(headers, meta);
  if (request.headers.get("If-None-Match") === etag)
    return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : bytes, { headers });
}
