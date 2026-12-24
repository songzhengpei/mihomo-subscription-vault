import type {
  DnsMode,
  Env,
  FetchMode,
  ProviderMeta,
  ProxyNode,
  NodeStats,
  InternalDependencyInfo,
  ProxyProviderEntry,
  ClientUpdatePolicy,
} from "../types.ts";
import {
  traceFetch,
  type UpdateTrace,
  type UpdatePhase,
} from "./update-diagnostics.ts";
import { isLatestVersionPointerV1 } from "../types.ts";
import { validateUrl, validateSlug } from "../security/ssrf.ts";
import {
  parseAndValidateProvider,
  generateProviderYaml,
  generateProfileYaml,
} from "./validator.ts";
import * as storage from "./storage.ts";
import puppeteer from "@cloudflare/puppeteer";
import type { ImmMainSyncResult } from "./imm-main-sync.ts";
import { syncAfterPublish, type ShadowrocketSync } from "./derived-sync.ts";
import { extractMainProjection } from "./provider-projection.ts";
import {
  PROVIDER_HOSTS_GENERATOR_VERSION,
  PROVIDER_HOSTS_GENERAL_GENERATOR_VERSION,
  rewriteGeneralProviderHosts,
  rewritesProviderHosts,
  rewriteProviderHosts,
} from "./provider-hosts.ts";

export const DEFAULT_UPSTREAM_USER_AGENT = "clash-verge/v2.4.5";

export function normalizeUpstreamUserAgent(value?: string): string {
  const userAgent = value?.trim() || DEFAULT_UPSTREAM_USER_AGENT;
  if (userAgent.length > 256 || /[\r\n\0]/.test(userAgent)) {
    throw new Error("User-Agent 格式无效");
  }
  return userAgent;
}

function getConfig(env: Env) {
  return {
    maxSourceBytes: parseInt(env.MAX_SOURCE_BYTES || "5242880", 10),
    maxRedirects: parseInt(env.MAX_REDIRECTS || "3", 10),
    fetchTimeoutMs: parseInt(env.FETCH_TIMEOUT_MS || "20000", 10),
  };
}

function extractHost(urlString: string): string {
  try {
    return new URL(urlString).hostname;
  } catch {
    return "";
  }
}

async function fetchWithRedirects(
  url: string,
  config: ReturnType<typeof getConfig>,
  userAgent: string,
): Promise<{
  response: Response;
  finalUrl: string;
}> {
  let currentUrl = url;
  let redirectCount = 0;

  while (true) {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      config.fetchTimeoutMs,
    );

    try {
      const response = await fetch(currentUrl, {
        signal: controller.signal,
        headers: {
          "User-Agent": userAgent,
        },
        redirect: "manual",
      }).catch((error) => {
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw new Error("直连请求失败");
      });
      clearTimeout(timeoutId);

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get("Location")
      ) {
        await response.body?.cancel();
        redirectCount++;
        if (redirectCount > config.maxRedirects) {
          throw new Error("重定向次数超过限制");
        }
        const location = response.headers.get("Location")!;
        const redirectUrl = new URL(location, currentUrl).toString();
        const validation = validateUrl(redirectUrl);
        if (!validation.valid) {
          throw new Error(`重定向目标不安全: ${validation.error}`);
        }
        currentUrl = redirectUrl;
        continue;
      }

      return { response, finalUrl: currentUrl };
    } catch (e) {
      clearTimeout(timeoutId);
      if (e instanceof Error && e.name === "AbortError") {
        throw new Error("请求超时");
      }
      throw e;
    }
  }
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ content: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("无法读取响应体");
  }

  const decoder = new TextDecoder();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const bodyTimeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error("响应体读取超时")),
      timeoutMs,
    );
  });

  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), bodyTimeout]);
      if (done) break;

      totalBytes += value.length;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { content: "", truncated: true };
      }
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel(e).catch(() => undefined);
    throw e;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }

  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }

  return { content: decoder.decode(result), truncated: false };
}

async function fetchWithBrowserFallback(
  env: Env,
  url: string,
  config: ReturnType<typeof getConfig>,
  userAgent: string,
): Promise<{ response: Response; finalUrl: string }> {
  if (!env.BROWSER) {
    throw new Error("浏览器抓取服务未配置");
  }
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setUserAgent(userAgent);

    // A subscription response may carry Content-Disposition: attachment.
    // Chromium aborts top-level navigation to downloads with ERR_ABORTED, so
    // establish a same-origin page and read the resource through browser fetch.
    const origin = new URL(url).origin;
    await page.goto(origin, {
      waitUntil: "domcontentloaded",
      timeout: config.fetchTimeoutMs,
    });
    const browserResponse = await page.evaluate(
      async ({ targetUrl, timeoutMs }) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetch(targetUrl, {
            signal: controller.signal,
            redirect: "follow",
          });
          return {
            status: response.status,
            finalUrl: response.url,
            headers: Object.fromEntries(response.headers.entries()),
            content: await response.text(),
          };
        } finally {
          clearTimeout(timeoutId);
        }
      },
      { targetUrl: url, timeoutMs: config.fetchTimeoutMs },
    );

    const finalUrl = browserResponse.finalUrl;
    const validation = validateUrl(finalUrl);
    if (!validation.valid) {
      throw new Error(`浏览器重定向目标不安全: ${validation.error}`);
    }

    const body = new TextEncoder().encode(browserResponse.content);
    if (body.byteLength > config.maxSourceBytes) {
      throw new Error(
        `上游内容超过大小限制 (${(config.maxSourceBytes / 1024 / 1024).toFixed(1)}MB)`,
      );
    }
    const headers = new Headers();
    for (const name of [
      "content-type",
      "subscription-userinfo",
      "profile-update-interval",
      "profile-web-page-url",
    ]) {
      const value = browserResponse.headers[name];
      if (value) headers.set(name, value);
    }
    return {
      response: new Response(body, {
        status: browserResponse.status,
        headers,
      }),
      finalUrl,
    };
  } finally {
    await browser.close();
  }
}

async function fetchWithPrivateRelay(
  env: Env,
  url: string,
  config: ReturnType<typeof getConfig>,
  userAgent: string,
): Promise<{ response: Response; finalUrl: string }> {
  if (!env.UPSTREAM_RELAY) {
    throw new Error("私有兼容中继未配置");
  }
  const response = await env.UPSTREAM_RELAY.fetch(
    "http://upstream-relay.internal/fetch",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        userAgent,
        maxBytes: config.maxSourceBytes,
        maxRedirects: config.maxRedirects,
        timeoutMs: config.fetchTimeoutMs,
      }),
    },
  );
  const relayError = response.headers.get("x-vault-relay-error");
  if (relayError) {
    await response.body?.cancel();
    throw new Error(`私有兼容中继请求失败 (${relayError})`);
  }
  if (response.headers.get("x-vault-relay") !== "1") {
    await response.body?.cancel();
    throw new Error("私有兼容中继响应无效");
  }

  const finalHost = response.headers.get("x-vault-upstream-host");
  if (!finalHost || finalHost.includes("/") || finalHost.includes("\\")) {
    await response.body?.cancel();
    throw new Error("私有兼容中继未返回有效的上游主机");
  }
  return {
    response,
    finalUrl: `https://${finalHost}/`,
  };
}

export function generateRequestId(): string {
  const rand = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(rand)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface InternalProviderRef {
  slug: string;
  excludeFilter?: string[];
}

function identifyInternalProviders(
  proxyProviders: Record<string, ProxyProviderEntry> | undefined,
  publicBaseUrl: string,
  downloadToken: string,
): Map<string, InternalProviderRef> {
  const result = new Map<string, InternalProviderRef>();
  if (!proxyProviders) return result;

  let baseOrigin: string;
  try {
    baseOrigin = new URL(publicBaseUrl).origin;
  } catch {
    return result;
  }

  for (const [name, entry] of Object.entries(proxyProviders)) {
    if (!entry.url || entry.type !== "http") continue;

    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      continue;
    }

    // Must be HTTPS
    if (url.protocol !== "https:") continue;

    // Origin must match PUBLIC_BASE_URL exactly
    if (`${url.protocol}//${url.host}` !== baseOrigin) continue;

    // Path must match /provider/:slug/:token
    const match = url.pathname.match(/^\/provider\/([^/]+)\/([^/]+)$/);
    if (!match) continue;

    const depSlug = match[1]!;
    const depToken = match[2]!;

    // Token must match DOWNLOAD_TOKEN
    if (depToken !== downloadToken) continue;

    // No query, no fragment
    if (url.search || url.hash) continue;

    // Slug must be valid
    if (!validateSlug(depSlug)) continue;

    result.set(name, {
      slug: depSlug,
      excludeFilter: entry["exclude-filter"],
    });
  }

  return result;
}

function applyExcludeFilter(
  proxies: ProxyNode[],
  excludeFilter: string[] | undefined,
): { total: number; excluded: number; effective: ProxyNode[] } {
  if (!excludeFilter || excludeFilter.length === 0) {
    return { total: proxies.length, excluded: 0, effective: proxies };
  }

  const patterns = excludeFilter
    .map((p) => {
      try {
        return new RegExp(p, "i");
      } catch {
        return null;
      }
    })
    .filter(Boolean) as RegExp[];

  if (patterns.length === 0) {
    return { total: proxies.length, excluded: 0, effective: proxies };
  }

  const effective = proxies.filter(
    (p) => !patterns.some((re) => re.test(p.name)),
  );
  return {
    total: proxies.length,
    excluded: proxies.length - effective.length,
    effective,
  };
}

async function resolveInternalDependency(
  bucket: R2Bucket,
  slug: string,
): Promise<{
  subscriptionId: string;
  uid: string;
  versionId: string;
  proxies: ProxyNode[];
  providerSha256: string;
  profileSha256: string;
} | null> {
  const stored = await storage.readStoredLatestPointer(bucket, slug);
  if (!stored || !isLatestVersionPointerV1(stored.pointer)) return null;

  const pointer = stored.pointer;

  // Resolve and verify the version
  let resolved: Awaited<
    ReturnType<typeof storage.resolveProviderBundleAtVersion>
  >;
  try {
    resolved = await storage.resolveProviderBundleAtVersion(
      bucket,
      slug,
      pointer,
    );
  } catch {
    return null;
  }

  // Parse provider.yaml to get proxies
  const providerText = new TextDecoder().decode(resolved.providerBytes);
  const parsed = parseAndValidateProvider(providerText);
  if (!parsed.valid || !parsed.proxies) return null;

  return {
    subscriptionId: pointer.subscriptionId,
    uid: pointer.uid,
    versionId: pointer.versionId,
    proxies: parsed.proxies,
    providerSha256: resolved.meta.artifacts.provider.sha256,
    profileSha256: resolved.meta.artifacts.profile.sha256,
  };
}

/**
 * Build the materialized proxy list that provider.yaml should serve.
 *
 * A full-config subscription keeps its native `proxy-providers`, so its inline
 * `proxies` are typically hand-written placeholders (for example the three
 * `DIRECT` variants used by a "直连" group) rather than connectable nodes. A
 * Provider URL is expected to serve real nodes, so we materialize the effective
 * node set instead: inline nodes first, then the resolved nodes of every
 * internal dependency (already exclude-filtered).
 *
 * `direct` entries are dropped because they are not connectable proxies, and
 * duplicate names are dropped because mihomo rejects a Provider holding two
 * proxies with the same name.
 */
export function materializeProviderProxies(
  inlineProxies: ProxyNode[],
  dependencyProxies: ProxyNode[],
): { proxies: ProxyNode[]; droppedDirect: number; droppedDuplicate: number } {
  const seen = new Set<string>();
  const proxies: ProxyNode[] = [];
  let droppedDirect = 0;
  let droppedDuplicate = 0;

  for (const node of [...inlineProxies, ...dependencyProxies]) {
    if (String(node.type) === "direct") {
      droppedDirect += 1;
      continue;
    }
    const name = String(node.name);
    if (seen.has(name)) {
      droppedDuplicate += 1;
      continue;
    }
    seen.add(name);
    proxies.push(node);
  }

  return { proxies, droppedDirect, droppedDuplicate };
}

async function computeNodeStats(
  bucket: R2Bucket,
  inlineProxies: ProxyNode[],
  proxyProviders: Record<string, ProxyProviderEntry> | undefined,
  publicBaseUrl: string,
  downloadToken: string,
  mainRefs?: InternalProviderRef[],
): Promise<{
  nodeStats: NodeStats;
  internalDependencies: InternalDependencyInfo[];
  /**
   * Materialized proxies for provider.yaml, or `null` when the inline proxies
   * should be published as-is (plain provider, or no internal dependency was
   * identified).
   */
  materializedProxies: ProxyNode[] | null;
}> {
  const inline = inlineProxies.length;
  const internalRefs = mainRefs ?? [
    ...identifyInternalProviders(
      proxyProviders,
      publicBaseUrl,
      downloadToken,
    ).values(),
  ];

  if (internalRefs.length === 0) {
    // Either a plain provider list, or every `proxy-providers` entry points
    // somewhere other than this instance. Keep the historical behaviour: the
    // Provider URL serves the inline proxies unchanged, `direct` included.
    return {
      nodeStats: {
        inline,
        dependencyRaw: 0,
        excluded: 0,
        effective: inline,
        materialized: inline,
      },
      internalDependencies: [],
      materializedProxies: null,
    };
  }

  let dependencyRaw = 0;
  let excluded = 0;
  const dependencies: InternalDependencyInfo[] = [];
  const dependencyProxies: ProxyNode[] = [];
  // Keep first occurrence and output order, with at most two bundles in flight.
  const refs = internalRefs;
  const seen = new Set<string>();
  const unique = refs.filter((ref) => {
    if (seen.has(ref.slug)) return false;
    seen.add(ref.slug);
    return true;
  });
  for (let i = 0; i < unique.length; i += 2) {
    const batch = unique.slice(i, i + 2);
    const bundles = await Promise.all(
      batch.map((ref) => resolveInternalDependency(bucket, ref.slug)),
    );
    for (const [index, ref] of batch.entries()) {
      const resolved = bundles[index];
      if (!resolved) {
        throw new Error(
          `内部依赖 Provider ${ref.slug} 缺失或损坏，无法完成更新`,
        );
      }

      const {
        total,
        excluded: excl,
        effective,
      } = applyExcludeFilter(resolved.proxies, ref.excludeFilter);

      dependencyRaw += total;
      excluded += excl;
      dependencyProxies.push(...effective);

      dependencies.push({
        slug: ref.slug,
        subscriptionId: resolved.subscriptionId,
        uid: resolved.uid,
        versionId: resolved.versionId,
        nodeCount: total,
        excludedCount: excl,
        effectiveCount: effective.length,
        providerSha256: resolved.providerSha256,
        profileSha256: resolved.profileSha256,
      });
    }
  }
  const effective = inline + dependencyRaw - excluded;

  const materialized = materializeProviderProxies(
    inlineProxies,
    dependencyProxies,
  );

  // Never publish an empty Provider: if every candidate was dropped (all
  // `direct`, or nothing survived the exclude-filter) fall back to the inline
  // proxies so the served content matches pre-materialization releases.
  let publishedProxies: ProxyNode[] | null = materialized.proxies;
  if (materialized.proxies.length === 0) {
    console.warn("provider-materialize:empty-fallback", {
      inline,
      dependencyRaw,
      excluded,
      droppedDirect: materialized.droppedDirect,
    });
    publishedProxies = null;
  }

  console.info("provider-materialize:applied", {
    inline,
    dependencyRaw,
    excluded,
    effective,
    materialized: publishedProxies ? publishedProxies.length : inline,
    droppedDirect: materialized.droppedDirect,
    droppedDuplicate: materialized.droppedDuplicate,
    fallback: publishedProxies === null,
  });

  return {
    nodeStats: {
      inline,
      dependencyRaw,
      excluded,
      effective,
      materialized: publishedProxies ? publishedProxies.length : inline,
    },
    internalDependencies: dependencies,
    materializedProxies: publishedProxies,
  };
}

async function acquireUpstream(
  sourceUrl: string,
  env: Env,
  config: ReturnType<typeof getConfig>,
  userAgent: string,
  mode: FetchMode,
  slug: string,
  requestId: string,
  trace: UpdateTrace,
) {
  let fetchMethod: Exclude<FetchMode, "auto"> =
    mode === "auto" ? "direct" : mode;
  let fetched: Awaited<ReturnType<typeof fetchWithRedirects>>;
  if (fetchMethod === "direct") {
    fetched = await traceFetch(trace, "direct", () =>
      fetchWithRedirects(sourceUrl, config, userAgent),
    );
  } else {
    if (fetchMethod === "relay" && !env.UPSTREAM_RELAY)
      throw new Error("私有兼容中继未配置");
    if (fetchMethod === "browser" && !env.BROWSER)
      throw new Error("浏览器抓取服务未配置");
    try {
      fetched =
        fetchMethod === "relay"
          ? await traceFetch(trace, "relay", () =>
              fetchWithPrivateRelay(env, sourceUrl, config, userAgent),
            )
          : await traceFetch(trace, "browser", () =>
              fetchWithBrowserFallback(env, sourceUrl, config, userAgent),
            );
    } catch {
      // Third-party error messages may include the private subscription URL.
      throw new Error(
        fetchMethod === "relay" ? "私有兼容中继请求失败" : "浏览器抓取失败",
      );
    }
  }

  if (mode === "auto" && fetched.response.status === 403 && env.BROWSER) {
    try {
      const browserResult = await traceFetch(trace, "browser", () =>
        fetchWithBrowserFallback(env, sourceUrl, config, userAgent),
      );
      if (browserResult.response.ok) {
        await fetched.response.body?.cancel?.();
        fetched = browserResult;
        fetchMethod = "browser";
      } else {
        await browserResult.response.body?.cancel();
        console.warn("provider-fetch:browser-non-ok", {
          slug,
          requestId,
          status: browserResult.response.status,
        });
      }
    } catch (error) {
      console.warn("provider-fetch:browser-failed", {
        slug,
        requestId,
        errorType: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  if (
    mode === "auto" &&
    fetched.response.status === 403 &&
    env.UPSTREAM_RELAY
  ) {
    try {
      const relayResult = await traceFetch(trace, "relay", () =>
        fetchWithPrivateRelay(env, sourceUrl, config, userAgent),
      );
      await fetched.response.body?.cancel?.();
      fetched = relayResult;
      fetchMethod = "relay";
    } catch (error) {
      console.warn("provider-fetch:relay-failed", {
        slug,
        requestId,
        errorType: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  return { ...fetched, fetchMethod };
}

export async function updateProvider(
  bucket: R2Bucket,
  slug: string,
  source: string | { body: ReadableStream<Uint8Array> },
  providerName: string,
  env: Env,
  requestedUserAgent?: string,
  waitUntil?: (promise: Promise<unknown>) => void,
  requestedMode?: FetchMode,
  requestId = generateRequestId(),
  trace: UpdateTrace = {},
  dnsMode?: DnsMode,
): Promise<{
  meta: ProviderMeta;
  isNew: boolean;
  mainConfigSync?: ImmMainSyncResult;
  shadowrocketSync?: ShadowrocketSync;
  fetchMethod: Exclude<FetchMode, "auto"> | "upload";
  elapsedMs: number;
  settingsSaved: boolean;
}> {
  const started = Date.now();
  const timings: NonNullable<UpdateTrace["timings"]> = {};
  let phase: UpdatePhase = "metadata";
  let since = started;
  const next = (name: UpdatePhase) => {
    const now = Date.now();
    timings[phase] = now - since;
    since = now;
    phase = name;
  };
  let status = "failed";
  let method: string | undefined;
  let syncStatus: string | undefined;
  let settingsSaved: boolean | undefined;
  let stagingSaved: boolean | undefined;
  try {
    const config = getConfig(env);
    const userAgent = normalizeUpstreamUserAgent(requestedUserAgent);

    // 1. Read raw stored pointer (no compatibility projection)
    const stored = await storage.readStoredLatestPointer(bucket, slug);
    let subscriptionId: string;
    let existingClientUpdatePolicy: ClientUpdatePolicy | undefined;

    if (stored && isLatestVersionPointerV1(stored.pointer)) {
      // V1: reuse identity
      subscriptionId = stored.pointer.subscriptionId;
      try {
        existingClientUpdatePolicy = await storage.readPinnedClientPolicy(
          bucket,
          slug,
          stored.pointer,
        );
      } catch {
        // Existing corruption remains handled by the publication kernel.
      }
    } else {
      // Legacy or first publish: generate new identity
      subscriptionId = crypto.randomUUID();
    }

    // Explicit routes never disclose a URL to a different exit on failure.
    const mode =
      requestedMode ??
      (stored && typeof source === "string"
        ? (await storage.getProviderSourceSettings(bucket, slug)).fetchMode
        : undefined) ??
      "auto";
    trace.mode = typeof source === "string" ? mode : "upload";
    next("fetch");
    const fetchStartedAt = Date.now();
    const { response, finalUrl, fetchMethod } =
      typeof source === "string"
        ? await acquireUpstream(
            source,
            env,
            config,
            userAgent,
            mode,
            slug,
            requestId,
            trace,
          )
        : {
            response: new Response(source.body),
            finalUrl: "",
            fetchMethod: "upload" as const,
          };
    method = fetchMethod;
    const sourceHost =
      fetchMethod === "upload" ? "manual" : extractHost(finalUrl);

    console.info("provider-fetch:completed", {
      slug,
      requestId,
      method: fetchMethod,
      status: response.status,
      elapsedMs: Date.now() - fetchStartedAt,
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`上游返回 HTTP ${response.status}`);
    }

    const { content: rawText, truncated } = await readBodyWithLimit(
      response,
      config.maxSourceBytes,
      config.fetchTimeoutMs,
    );

    if (truncated) {
      throw new Error(
        `上游内容超过大小限制 (${(config.maxSourceBytes / 1024 / 1024).toFixed(1)}MB)`,
      );
    }

    next("validation");
    const stagingMeta = {
      sourceUrl: sourceHost,
      fetchedAt: new Date().toISOString(),
      contentLength: new TextEncoder().encode(rawText).length,
    };
    trace.bytes = stagingMeta.contentLength;
    const validation = parseAndValidateProvider(rawText, slug === "main");
    trace.format = validation.sourceType;
    let providerProxies: ProxyNode[];
    let published: Awaited<ReturnType<typeof storage.publishProviderVersion>>;
    try {
      if (!validation.valid || !validation.proxies)
        throw new Error(validation.error || "验证失败");

      const publicBaseUrl = (env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
      const downloadToken = env.DOWNLOAD_TOKEN || "";

      // 4. Resolve internal dependencies so provider.yaml can be materialized
      next("dependencies");
      // Expand only the source's own nodes. A main alias must never override a
      // child airport's separately resolved server. Keep 1.1.0 post-materialization.
      const legacyHosts = rewritesProviderHosts(slug);
      const general = legacyHosts
        ? undefined
        : rewriteGeneralProviderHosts(
            validation.proxies,
            validation.fullConfig?.hosts,
          );
      const inline = general?.proxies ?? validation.proxies;
      const { nodeStats, internalDependencies, materializedProxies } =
        await computeNodeStats(
          bucket,
          inline,
          validation.proxyProviders,
          publicBaseUrl,
          downloadToken,
          slug === "main"
            ? extractMainProjection(validation, env).dependencies
            : undefined,
        );

      trace.inline = nodeStats.inline;
      trace.providers = internalDependencies.length;
      trace.dependencyNodes = nodeStats.dependencyRaw;
      trace.excluded = nodeStats.excluded;
      next("render");
      // 5. Generate all three artifacts.
      // provider.yaml serves the materialized effective node set (so a full-config
      // subscription exposes its airports' nodes instead of inline placeholders);
      // profile.yaml keeps the full config, native `proxy-providers` included.
      providerProxies = materializedProxies ?? inline;
      if (!providerProxies.length) throw new Error("主配置没有可分发节点");
      const providerYaml = generateProviderYaml(
        legacyHosts
          ? rewriteProviderHosts(providerProxies, validation.fullConfig?.hosts)
              .proxies
          : providerProxies,
      );
      const profileYaml = generateProfileYaml(
        validation.proxies,
        validation.fullConfig,
      );

      // 6. Compute uid
      // SlClash assigns its own stable UID. Derive one only for a new identity.
      const uid =
        stored && isLatestVersionPointerV1(stored.pointer)
          ? stored.pointer.uid
          : await storage.computeProfileUid(subscriptionId);

      // 7. Build distribution metadata
      const subUserinfo =
        response.headers.get("subscription-userinfo") ?? undefined;
      const profileInterval =
        response.headers.get("profile-update-interval") ?? undefined;
      const profileWebUrl =
        response.headers.get("profile-web-page-url") ?? undefined;

      // 8. Publish V1 version — V1 kernel handles ALL dedup/idempotency
      // Pass expectedLatestEtag for CAS: reject if pointer changed during fetch
      next("publish");
      published = await storage.publishProviderVersion(
        bucket,
        {
          providerSlug: slug,
          subscriptionId,
          uid,
          rawContent: rawText,
          providerYaml,
          profileYaml,
          nodeCount: providerProxies.length,
          generatorVersion: legacyHosts
            ? PROVIDER_HOSTS_GENERATOR_VERSION
            : general?.aliases.size || general?.unresolved.size
              ? PROVIDER_HOSTS_GENERAL_GENERATOR_VERSION
              : "1.0.0",
          distribution: {
            providerName,
            sourceHost,
            subscriptionUserinfo: subUserinfo,
            profileUpdateInterval: profileInterval,
            profileWebPageUrl: profileWebUrl,
            clientUpdatePolicy: existingClientUpdatePolicy,
          },
          expectedLatestEtag: stored?.etag ?? null,
          nodeStats: internalDependencies.length > 0 ? nodeStats : undefined,
          internalDependencies:
            internalDependencies.length > 0 ? internalDependencies : undefined,
        },
        undefined,
        waitUntil,
      );
    } catch (error) {
      trace.stagingSaved = true;
      await storage
        .recordStaging(bucket, slug, requestId, stagingMeta, {
          status: "failed",
          rawContent: rawText,
          error: error instanceof Error ? error.message : "发布失败",
        })
        .catch(() => {
          trace.stagingSaved = false;
          console.warn("staging:failure-not-recorded", { slug, requestId });
        });
      throw error;
    }

    next("settings");
    // 9. Mark staging as completed and persist source URL
    const [settings, staging] = await Promise.allSettled([
      // A file replaces content only. Keep a live online source and its route.
      typeof source === "string"
        ? storage.saveSourceUrl(bucket, slug, source, userAgent, mode, dnsMode)
        : stored && dnsMode === undefined
          ? Promise.resolve()
          : storage.saveSourceUrl(
              bucket,
              slug,
              stored ? undefined : "",
              undefined,
              undefined,
              dnsMode,
            ),
      storage.recordStaging(bucket, slug, requestId, stagingMeta, {
        status: "completed",
        versionId: published.versionId,
      }),
    ]);
    if (staging.status === "rejected")
      console.warn("staging:completion-failed", { slug, requestId });
    settingsSaved = settings.status === "fulfilled";
    stagingSaved = staging.status === "fulfilled";
    trace.stagingSaved = stagingSaved;
    if (typeof source === "string" || !stored || dnsMode !== undefined)
      trace.settingsSaved = settingsSaved;

    // 10. Determine isNew by comparing versionId
    const isNew =
      !stored ||
      !isLatestVersionPointerV1(stored.pointer) ||
      stored.pointer.versionId !== published.versionId;

    // Project to legacy ProviderMeta for API compatibility
    const legacyMeta: ProviderMeta = {
      versionId: published.meta.versionId,
      providerSlug: published.meta.providerSlug,
      providerName: published.meta.distribution.providerName,
      createdAt: published.meta.createdAt,
      sha256: published.meta.artifacts.provider.sha256,
      nodeCount: published.meta.nodeCount,
      sourceHost: published.meta.distribution.sourceHost,
      contentLength: published.meta.artifacts.provider.contentLength,
      subscriptionUserinfo: published.meta.distribution.subscriptionUserinfo,
      profileUpdateInterval: published.meta.distribution.profileUpdateInterval,
      profileWebPageUrl: published.meta.distribution.profileWebPageUrl,
    };

    next("sync");
    const { mainConfigSync, shadowrocketSync } = await syncAfterPublish(
      env,
      { pointer: published.latest, meta: published.meta },
      requestId,
      slug === "imm"
        ? {
            version: published.versionId,
            upstream: validation.fullConfig,
            proxies: providerProxies,
          }
        : undefined,
    );
    syncStatus = mainConfigSync?.status;
    status =
      syncStatus === "failed" ||
      shadowrocketSync?.status === "failed" ||
      !settingsSaved ||
      !stagingSaved
        ? "partial"
        : "completed";
    return {
      meta: legacyMeta,
      isNew,
      mainConfigSync,
      shadowrocketSync,
      fetchMethod,
      elapsedMs: Date.now() - started,
      settingsSaved,
    };
  } finally {
    const lastPhase = phase;
    timings[phase] = Date.now() - since;
    trace.timings = timings;
    if (status === "failed") trace.failedAt = phase;
    console.info("provider-update:finished", {
      slug,
      requestId,
      status,
      method,
      syncStatus,
      settingsSaved,
      stagingSaved,
      lastPhase,
      timingsMs: timings,
      elapsedMs: Date.now() - started,
    });
  }
}
