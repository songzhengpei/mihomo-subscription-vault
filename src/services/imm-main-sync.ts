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
  getVersionYaml,
  resolveAndVerifyProfileBytes,
} from "./storage.ts";
import { generateProviderYaml, parseAndValidateProvider } from "./validator.ts";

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
    if (url.username || url.password || (url.port && url.port !== "443"))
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
  const sourceHosts = new Map(
    Object.entries(record(raw.hosts)).map(([key, value]) => [
      hostname(key),
      value,
    ]),
  );
  const aliases = new Map<string, string>();
  const targets = new Map<string, string[]>();
  const policy = new Map<string, string[]>();
  const normalized = proxies.map((proxy) => {
    const original = hostname(proxy.server);
    if (!original) {
      if (
        typeof proxy.server === "string" &&
        isIP(proxy.server.replace(/^\[|\]$/g, ""))
      )
        return proxy;
      throw new ImmSyncError("上游节点包含无法识别的服务器地址");
    }
    let target = original;
    const visited = new Set([original]);
    while (sourceHosts.has(target)) {
      const alias = hostname(sourceHosts.get(target));
      if (!alias || visited.has(alias))
        throw new ImmSyncError("上游的节点域名映射无效或存在循环");
      visited.add(alias);
      target = alias;
    }
    const overrides =
      dnsPolicyValue(dns["proxy-server-nameserver-policy"], target) ??
      dnsPolicyValue(dns["nameserver-policy"], target);
    const endpoints =
      overrides === undefined ? defaultDoh : dohServers(overrides);
    if (!endpoints.length)
      throw new ImmSyncError("上游缺少可用于节点解析的专用 HTTPS DNS");
    if (target !== original) aliases.set(original, target);
    policy.set(original, endpoints);
    policy.set(target, endpoints);
    targets.set(target, endpoints);
    return target === original ? proxy : { ...proxy, server: target };
  });
  if (!normalized.length || !targets.size)
    throw new ImmSyncError("上游完整配置缺少可验证的节点域名");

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
  return { normalized, aliases, targets, policy, filter, defaultDoh };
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

async function verifyDns(targets: Map<string, string[]>) {
  // Avoid starting an unbounded number of fetches when an upstream changes format.
  let remaining = 24;
  for (const [host, endpoints] of targets) {
    const payload = encode({
      type: "query",
      id: 0,
      flags: 256,
      questions: [{ name: host, type: "A" }],
    });
    let resolved = false;
    for (const endpoint of endpoints) {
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
          redirect: "error",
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
        if (resolved) break;
      } catch {
        // A different endpoint advertised by the same subscription may still work.
      }
    }
    if (!resolved)
      throw new ImmSyncError(
        "imm 专用 DNS 未返回可用的 IPv4 地址，主配置未发布",
      );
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
): Promise<ImmMainSyncResult | undefined> {
  try {
    const bucket = env.SUBSCRIPTION_BUCKET;
    if (!(await getLatest(bucket, "main"))) return;
    const active = await resolveAndVerifyProfileBytes(bucket, "main");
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
      if (!(await getLatest(bucket, "imm"))) return;
      const immVersion = await resolveAndVerifyProfileBytes(bucket, "imm");
      const raw = parseAndValidateProvider(
        await readVerifiedSource(bucket, immVersion.meta.artifacts.raw),
      );
      const proxies = parseAndValidateProvider(
        (await getVersionYaml(bucket, "imm", immVersion.pointer.versionId)) ??
          "",
      );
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
    const override = provider.get("override", true);
    if (isMap(override) && isSeq(override.get("override-expr", true))) {
      const expressions = override.get("override-expr", true);
      if (isSeq(expressions)) {
        // Remove the old hand-written server rewrites, leaving unrelated overrides intact.
        const rewritten =
          /^\(select\(\.server == "([^"\r\n]+)"\) \| \.server\) = "([^"\r\n]+)"$/;
        expressions.items = expressions.items.filter((item) => {
          if (!isScalar(item) || typeof item.value !== "string") return true;
          const match = rewritten.exec(item.value);
          return !match || hosts.get(match[1]) !== match[2];
        });
        if (!expressions.items.length) override.delete("override-expr");
      }
    }
    for (const map of [policy, generalPolicy]) {
      const notes = clearGenerated(map, true);
      for (const [host, endpoints] of imm.policy) {
        setGenerated(map, host, doc.createNode(endpoints), notes.shift());
      }
      if (notes.length)
        map.comment = [map.comment, ...notes].filter(Boolean).join("\n");
    }
    clearGenerated(hosts);
    for (const [original, alias] of imm.aliases) {
      if (hosts.has(original) && hosts.get(original) === alias) continue;
      if (hosts.has(original)) hosts.delete(original);
      setGenerated(hosts, original, doc.createNode(alias));
    }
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
    const previous = await bucket.get(profileKey);
    if (previous && (await previous.text()) === yaml)
      return { status: "unchanged" };

    await verifyDns(imm.targets);
    const key = artifactKey(digest);
    const written = await bucket.put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "text/yaml; charset=utf-8" },
    });
    if (!written && (await (await bucket.get(key))?.text()) !== providerYaml)
      throw new ImmSyncError("imm 节点快照保存失败");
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
