import type { Env } from "../types.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import { validateSlug } from "../security/ssrf.ts";
import { AirportDnsError } from "../services/airport-dns.ts";
import {
  isBaseCurrent,
  readDerivedManifest,
  readShadowrocketBody,
  verifyDependenciesCurrent,
} from "../services/derived-storage.ts";
import {
  isAggregate,
  isPolicyCurrent,
  renderShadowrocket,
  shadowrocketInput,
} from "../services/shadowrocket-renderer.ts";
import {
  getProviderSourceSettings,
  PublicProviderError,
  resolveProviderBundleMetadata,
  sha256Hex,
} from "../services/storage.ts";

import { distributionHeaders } from "./distribution-headers.ts";

export async function handleShadowrocket(
  request: Request,
  env: Env,
  slug: string,
): Promise<Response> {
  const head = request.method === "HEAD";
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  function fail(status: number, code: string, message: string) {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(
      head ? null : JSON.stringify({ ok: false, error: { code, message } }),
      { status, headers },
    );
  }
  if (!head && request.method !== "GET") {
    headers.set("Allow", "GET, HEAD");
    return fail(405, "METHOD_NOT_ALLOWED", "请求方法不受支持");
  }
  if (!verifyDownloadAuth(new URL(request.url), env))
    return fail(403, "FORBIDDEN", "访问被拒绝");
  if (!validateSlug(slug)) return fail(400, "INVALID_SLUG", "Slug 格式无效");
  const unavailable = () =>
    fail(503, "DNS_NOT_READY", "专用 DNS 尚未就绪，请管理员刷新解析");
  const empty = () => fail(409, "NO_SUPPORTED_NODES", "没有可导出的节点");
  try {
    const bucket = env.SUBSCRIPTION_BUCKET;
    const { pointer, meta } = await resolveProviderBundleMetadata(bucket, slug);
    if (slug !== "main" && isAggregate(meta))
      return fail(409, "AGGREGATE_UNAVAILABLE", "暂不支持聚合订阅");
    const { dnsMode, corrupted } = await getProviderSourceSettings(
      bucket,
      slug,
    );
    if (corrupted) return unavailable();
    const input = await shadowrocketInput(pointer, dnsMode);
    const manifest = await readDerivedManifest(bucket, input);
    const stale = () =>
      fail(503, "AGGREGATE_NOT_READY", "聚合订阅尚未就绪，请刷新派生快照");
    if (slug === "main" && (!manifest || manifest.failed || !manifest.provider))
      return stale();
    if (manifest?.failed) return unavailable();
    const dependenciesCurrent = async () =>
      !manifest ||
      verifyDependenciesCurrent(bucket, manifest.dependencies, meta);
    if (!(await dependenciesCurrent())) return stale();
    const current = async () =>
      (
        await Promise.all([
          isPolicyCurrent(bucket, input),
          isBaseCurrent(bucket, pointer),
        ])
      ).every(Boolean);
    if (!(await current()))
      return fail(503, "SUBSCRIPTION_CHANGED", "订阅已更新，请重试");
    let body: Uint8Array | string | null;
    let digest: string;
    let length: number;
    if (manifest) {
      const sr = manifest.shadowrocket;
      if (!sr.exportedCount) return empty();
      if (manifest.dns && sr.expiresAt === undefined) return unavailable();
      // A conditional GET must not hide a damaged object behind a 304.
      body = await readShadowrocketBody(bucket, manifest, head);
      digest = sr.sha256;
      length = sr.contentLength;
    } else {
      const rendered = await renderShadowrocket(
        bucket,
        meta,
        undefined,
        dnsMode,
      );
      if (!rendered.exportedCount) return empty();
      body = head ? null : rendered.base64;
      digest = await sha256Hex(rendered.base64);
      length = rendered.base64.length;
    }
    // A password rotation or DNS policy edit may race a slow body read.
    if (!(await dependenciesCurrent())) return stale();
    if (!(await current()))
      return fail(503, "SUBSCRIPTION_CHANGED", "订阅已更新，请重试");
    const etag = '"' + digest + '"';
    headers.set("Content-Type", "text/plain; charset=utf-8");
    headers.set("ETag", etag);
    headers.set("Content-Length", String(length));
    distributionHeaders(headers, meta.distribution);
    if (request.headers.get("If-None-Match") === etag)
      return new Response(null, { status: 304, headers });
    return new Response(body, { headers });
  } catch (e) {
    if (e instanceof AirportDnsError) return unavailable();
    if (e instanceof PublicProviderError) {
      if (e.code === "CONFIG_NOT_FOUND")
        return fail(404, "NOT_FOUND", "订阅不存在");
      if (e.code === "CONFIG_NOT_AVAILABLE")
        return fail(409, "UNAVAILABLE", "请先更新旧版订阅");
    }
    return fail(500, "SHADOWROCKET_CORRUPTED", "小火箭订阅完整性校验失败");
  }
}
