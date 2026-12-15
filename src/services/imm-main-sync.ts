import { Buffer } from "node:buffer";
import { isIP } from "node:net";
import { decode, encode } from "dns-packet";
import { isAlias, isMap, isScalar, isSeq, parseDocument, Scalar } from "yaml";
import type { YAMLMap, YAMLSeq } from "yaml";
import type { Env, ProxyNode } from "../types.ts";
import { isReservedAddress, validateUrl } from "../security/ssrf.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import { validateMainConfigYaml } from "./main-config-storage.ts";
import {
  getLatest,
  PublicProviderError,
  sha256Hex,
  resolveAndVerifyProfileBytes,
} from "./storage.ts";
import { generateProviderYaml, parseAndValidateProvider } from "./validator.ts";
import { rewriteProviderHosts } from "./provider-hosts.ts";
import { removeImmServerOverrides } from "./main-provider-config.ts";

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

function hostname(input: unknown): string | undefined {
  if (typeof input !== "string") return;
  const host = input.toLowerCase().replace(/\.$/, "");
  if (
    host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      host,
    ) &&
    !isIP(host)
  ) {
    return host;
  }
}

function dohServers(input: unknown): string[] {
  const values = Array.isArray(input) ? input : [input];
  const endpoints = new Set<string>();
  for (const value of values) {
    if (
      typeof value !== "string" ||
      !value.startsWith("https://") ||
      !validateUrl(value).valid
    )
      continue;
    const url = new URL(value);
    if (url.username || url.password || (url.port && Number(url.port) < 1024))
      continue;
    if (isReservedAddress(url.hostname.replace(/\.$/, ""))) continue;
    if (!hostname(url.hostname) && !isIP(url.hostname.replace(/^\[|\]$/g, "")))
      continue;
    if (url.hash && url.hash !== "#DIRECT") continue;
    url.hash = "#DIRECT";
    endpoints.add(url.href);
  }
  return [...endpoints];
}

function dnsPolicyValue(policy: unknown, host: string): unknown {
  return Object.entries(record(policy))
    .filter(([selector]) => {
      if (hostname(selector) === host) return true;
      const suffix = hostname(selector.replace(/^(?:\+|\*)\./, ""));
      if (!suffix || !/^(?:\+|\*)\./.test(selector)) return false;
      return (
        host.endsWith(`.${suffix}`) ||
        (selector.startsWith("+.") && host === suffix)
      );
    })
    .sort(
      ([a], [b]) =>
        Number(b === host) - Number(a === host) || b.length - a.length,
    )[0]?.[1];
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
  const targets = new Map<string, string[]>();
  const policy = new Map<string, string[]>();
  for (const proxy of rewritten.proxies) {
    const target = hostname(proxy.server);
    if (!target) {
      if (
        typeof proxy.server === "string" &&
        isIP(proxy.server.replace(/^\[|\]$/g, ""))
      )
        continue;
      throw new ImmSyncError("上游节点包含无法识别的服务器地址");
    }
    const overrides =
      dnsPolicyValue(dns["proxy-server-nameserver-policy"], target) ??
      dnsPolicyValue(dns["nameserver-policy"], target);
    const endpoints =
      overrides === undefined ? defaultDoh : dohServers(overrides);
    if (!endpoints.length)
      throw new ImmSyncError("上游缺少可用于节点解析的专用 HTTPS DNS");
    policy.set(target, endpoints);
    targets.set(target, endpoints);
  }
  for (const [original, target] of [...source.aliases, ...rewritten.aliases]) {
    const endpoints = targets.get(target);
    if (endpoints) policy.set(original, endpoints);
  }
  if (!targets.size) throw new ImmSyncError("上游完整配置缺少可验证的节点域名");

  const filter = new Set(policy.keys());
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
  return { normalized: rewritten.proxies, targets, policy, filter, defaultDoh };
}

async function readDnsResponse(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new ImmSyncError("专用 DNS 响应为空");
  const bytes = Buffer.alloc(65535);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return decode(bytes.subarray(0, length));
      if (value.length > bytes.length - length) {
        await reader.cancel();
        throw new ImmSyncError("专用 DNS 响应超过长度上限");
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function hasPublicAnswer(answer: ReturnType<typeof decode>, host: string) {
  const question = answer.questions?.[0];
  // Check the response code and truncated flag along with the original question.
  if (
    answer.id !== 0 ||
    answer.type !== "response" ||
    ((answer.flags ?? 0) & 0x20f) !== 0 ||
    question?.type !== "A" ||
    hostname(question.name) !== host
  )
    return false;
  const records = answer.answers ?? [];
  let name: string | undefined = host;
  for (let hop = 0; name && hop < 16; hop++) {
    const matches = records.filter((record) => hostname(record.name) === name);
    if (
      matches.some(
        (record) =>
          record.type === "A" &&
          isIP(record.data) === 4 &&
          !isReservedAddress(record.data),
      )
    )
      return true;
    const cname = matches.find((record) => record.type === "CNAME");
    name = cname?.type === "CNAME" ? hostname(cname.data) : undefined;
  }
  return false;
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

async function verifyDns(targets: Map<string, string[]>, preferred: string[]) {
  if (targets.size > 24)
    throw new ImmSyncError("待验证的 imm DNS 请求过多，主配置未发布");
  let remaining = 24;
  const successes = new Set<string>();
  const entries = [...targets];
  const names = new Map<string, string>();
  // Hash only a bounded number of endpoints. Hints only reorder the current allowlist.
  const candidates = [
    ...new Set(entries.flatMap(([, list]) => list.slice(0, 24))),
  ].slice(0, 24);
  await Promise.all(
    candidates.map(async (endpoint) => {
      names.set(endpoint, await sha256Hex(endpoint));
    }),
  );
  async function resolveOne([host, endpoints]: [string, string[]]) {
    const order = endpoints
      .slice(0, 24)
      .sort(
        (a, b) =>
          Number(preferred.includes(names.get(b) ?? "")) -
          Number(preferred.includes(names.get(a) ?? "")),
      );
    const payload = encode({
      type: "query",
      id: 0,
      flags: 256,
      questions: [{ name: host, type: "A" }],
    });
    let resolved = false;
    for (const endpoint of order) {
      if (remaining-- <= 0)
        throw new ImmSyncError("待验证的 imm DNS 请求过多，主配置未发布");
      try {
        const url = new URL(endpoint);
        url.hash = "";
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/dns-message",
            Accept: "application/dns-message",
          },
          body: new Uint8Array(payload),
          // Older Workers compatibility dates reject "error" before sending.
          // A manual 3xx fails the response.ok check without forwarding the query.
          redirect: "manual",
          signal: AbortSignal.timeout(3000),
        });
        if (
          !response.ok ||
          !response.headers
            .get("content-type")
            ?.toLowerCase()
            .startsWith("application/dns-message")
        ) {
          await response.body?.cancel();
          continue;
        }
        resolved = hasPublicAnswer(await readDnsResponse(response), host);
        if (resolved) {
          const hint = names.get(endpoint);
          if (hint) successes.add(hint);
          break;
        }
      } catch {
        // A different endpoint advertised by the same subscription may still work.
      }
    }
    if (!resolved)
      throw new ImmSyncError(
        "imm 专用 DNS 未返回可用的 IPv4 地址，主配置未发布",
      );
  }

  // Limit simultaneous lookups and drain both before reporting a failure.
  for (let i = 0; i < entries.length; i += 2) {
    const results = await Promise.allSettled(
      entries.slice(i, i + 2).map(resolveOne),
    );
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
  }
  return [...successes];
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

function setGenerated(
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
  map.set(node, value);
}

function artifactKey(digest: string) {
  return `vault/main-config/managed/imm/${digest}.yaml`;
}

function managedProfileKey(baseVersion: string) {
  return `vault/main-config/managed/profiles/${encodeURIComponent(baseVersion)}.yaml`;
}

async function sha256(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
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
  const bytes = await object.arrayBuffer();
  return {
    bytes,
    contentLength: bytes.byteLength,
    sha256: await sha256(bytes),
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
): Promise<ImmMainSyncResult | undefined> {
  try {
    const bucket = env.SUBSCRIPTION_BUCKET;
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
    removeImmServerOverrides(provider, hosts, () => true);
    for (const map of [policy, generalPolicy]) {
      const notes = clearGenerated(map, true);
      for (const [host, endpoints] of imm.policy) {
        setGenerated(map, host, doc.createNode(endpoints), notes.shift());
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
    const unchanged = previous && (await previous.text()) === yaml;
    if (snapshot && (await snapshot.text()) !== providerYaml)
      throw new ImmSyncError("imm 节点快照完整性校验失败");
    const age = receipt ? Date.now() - receipt.checked : -1;
    const reuse = receipt?.digest === fingerprint && age >= 0 && age < reuseMs;
    const started = Date.now();
    if (!reuse) {
      const preferred = await verifyDns(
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
            preferred,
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
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "text/yaml; charset=utf-8" },
      });
      if (!written && (await (await bucket.get(key))?.text()) !== providerYaml)
        throw new ImmSyncError("imm 节点快照保存失败");
    }
    if (unchanged) return { status: "unchanged" };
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
    const published = await bucket.put(profileKey, yaml, {
      onlyIf: previous
        ? { etagMatches: previous.etag }
        : { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "text/yaml; charset=utf-8" },
    });
    if (!published)
      throw new ImmSyncError("主配置在同步期间被修改，请再点一次更新");
    return { status: "updated" };
  } catch (error) {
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
  const object = await env.SUBSCRIPTION_BUCKET.get(artifactKey(digest));
  if (!object) return new Response(null, { status: 404 });
  const bytes = await object.arrayBuffer();
  if ((await sha256(bytes)) !== digest)
    return new Response(null, { status: 500 });
  const etag = `"${digest}"`;
  const headers = {
    "Content-Type": "text/yaml; charset=utf-8",
    "Cache-Control": "no-store",
    ETag: etag,
  };
  if (request.headers.get("If-None-Match") === etag)
    return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : bytes, { headers });
}
