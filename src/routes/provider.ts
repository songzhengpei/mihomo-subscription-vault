import type { Env } from "../types.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import * as storage from "../services/storage.ts";
import {
  isBaseCurrent,
  readMainProviderManifest,
  readProviderBody,
  readVerifiedProvider,
  verifyDependenciesCurrent,
} from "../services/derived-storage.ts";
import {
  isPolicyCurrent,
  shadowrocketInput,
} from "../services/shadowrocket-renderer.ts";
import { extractMainProjection } from "../services/provider-projection.ts";
import {
  PROVIDER_HOSTS_GENERATOR_VERSION,
  rewriteProviderHosts,
  rewritesProviderHosts,
  readProviderHosts,
} from "../services/provider-hosts.ts";
import {
  generateProviderYaml,
  parseAndValidateProvider,
} from "../services/validator.ts";

import { validateSlug } from "../security/ssrf.ts";
import { distributionHeaders } from "./distribution-headers.ts";

export async function handleProvider(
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
    return fail(403, "FORBIDDEN", "下载 Token 无效");
  if (!validateSlug(slug)) return fail(400, "INVALID_SLUG", "Slug 格式无效");
  const notFound = () => fail(404, "NOT_FOUND", "订阅不存在");
  const unavailable = () =>
    fail(503, "AGGREGATE_NOT_READY", "实时分发尚未就绪");
  const corrupted = () => fail(500, "PROVIDER_CORRUPTED", "订阅完整性校验失败");
  function serve(body: BodyInit | null, sha256: string, size?: number) {
    const etag = '"' + sha256 + '"';
    headers.set("ETag", etag);
    headers.set("Content-Type", "text/yaml; charset=utf-8");
    if (size !== undefined) headers.set("Content-Length", String(size));
    if (request.headers.get("If-None-Match") === etag)
      return new Response(null, { status: 304, headers });
    return new Response(head ? null : body, { headers });
  }

  const bucket = env.SUBSCRIPTION_BUCKET;
  async function liveMain() {
    const { pointer, meta } = await storage.resolveProviderBundleMetadata(
      bucket,
      "main",
    );
    const { dnsMode } = await storage.getProviderSourceSettings(bucket, "main");
    const input = await shadowrocketInput(pointer, dnsMode);
    const manifest = await readMainProviderManifest(bucket, input);
    if (manifest ? !manifest.provider : meta.internalDependencies?.length)
      return unavailable();
    const dependenciesCurrent = async () =>
      !manifest ||
      verifyDependenciesCurrent(bucket, manifest.dependencies, meta);
    if (!(await dependenciesCurrent())) return unavailable();
    let body: Uint8Array | null;
    if (!manifest) {
      // Pre-migration standalone subscriptions have no mutable dependencies.
      const raw = new TextDecoder().decode(
        await storage.readVerifiedRaw(bucket, meta),
      );
      if (extractMainProjection(raw, env).dependencies.length)
        return unavailable();
      body = await readVerifiedProvider(bucket, meta);
    } else {
      body = await readProviderBody(bucket, manifest, head);
    }
    if (!(await dependenciesCurrent())) return unavailable();
    if (
      !(await isPolicyCurrent(bucket, input)) ||
      !(await isBaseCurrent(bucket, pointer))
    )
      return unavailable();
    const digest = manifest?.provider ?? meta.artifacts.provider;
    distributionHeaders(headers, meta.distribution);
    return serve(body, digest.sha256, digest.contentLength);
  }

  try {
    if (slug === "main") {
      try {
        return await liveMain();
      } catch (e) {
        if (!(
          e instanceof storage.PublicProviderError &&
          e.code === "CONFIG_NOT_AVAILABLE"
        ))
          throw e;
        // Legacy pointers can only serve the historical flat snapshot below.
      }
    }
    const mapped = rewritesProviderHosts(slug);
    const latest = await storage.getLatest(bucket, slug, {
      includeGeneratorVersion: mapped,
      includeMeta: true,
    });
    if (!latest) return notFound();
    const rewrite =
      mapped && latest.generatorVersion !== PROVIDER_HOSTS_GENERATOR_VERSION;
    let digest = latest.sha256;
    let body: Uint8Array | string | null = null;
    // Verify conditional GETs too, so a stale ETag cannot hide corruption.
    if (rewrite || !head) {
      if (latest.meta) {
        body = await readVerifiedProvider(bucket, latest.meta);
      } else {
        body = await storage.getVersionYaml(bucket, slug, latest.versionId);
        if (body === null) return notFound();
        if ((await storage.sha256Hex(body)) !== digest) return corrupted();
      }
    }
    if (rewrite && body) {
      const source = await readProviderHosts(
        bucket,
        slug,
        latest.versionId,
        latest.meta,
      );
      if (source?.hosts) {
        const yaml =
          typeof body === "string" ? body : new TextDecoder().decode(body);
        const { proxies } = parseAndValidateProvider(yaml);
        if (proxies) {
          const rewritten = rewriteProviderHosts(proxies, source.hosts);
          if (rewritten.aliases.size) {
            body = generateProviderYaml(rewritten.proxies);
            digest = await storage.sha256Hex(body);
          }
        }
      }
    }
    const meta =
      latest.meta?.distribution ??
      (await storage.getProviderMeta(bucket, slug, latest.versionId));
    const current = (await storage.readStoredLatestPointer(bucket, slug))
      ?.pointer;
    if (!current || current.versionId !== latest.versionId)
      return fail(503, "SUBSCRIPTION_CHANGED", "订阅已更新，请重试");
    if (meta) distributionHeaders(headers, meta);
    return serve(body, digest);
  } catch (e) {
    if (
      e instanceof storage.PublicProviderError &&
      e.code === "CONFIG_NOT_FOUND"
    )
      return notFound();
    return corrupted();
  }
}
