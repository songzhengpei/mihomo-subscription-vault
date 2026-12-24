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

function errorJson(message: string, status = 403): Response {
  return new Response(
    JSON.stringify({ ok: false, error: { code: "FORBIDDEN", message } }),
    {
      status,
      headers: { "Content-Type": "application/json" },
    },
  );
}

async function liveMain(
  request: Request,
  env: Env,
): Promise<Response | undefined> {
  const bucket = env.SUBSCRIPTION_BUCKET;
  const unavailable = () => errorJson("实时分发尚未就绪", 503);
  try {
    const { pointer, meta } = await storage.resolveProviderBundleMetadata(
      bucket,
      "main",
    );
    const { dnsMode } = await storage.getProviderSourceSettings(bucket, "main");
    const input = await shadowrocketInput(pointer, dnsMode);
    const manifest = await readMainProviderManifest(bucket, input);
    const head = request.method === "HEAD";
    let body: Uint8Array | null;
    if (!manifest) {
      // Pre-migration standalone subscriptions have no mutable dependencies.
      if (meta.internalDependencies?.length) return unavailable();
      const raw = new TextDecoder().decode(
        await storage.readVerifiedRaw(bucket, meta),
      );
      if (extractMainProjection(raw, env).dependencies.length)
        return unavailable();
      body = await readVerifiedProvider(bucket, meta);
    } else {
      if (!manifest.provider) return unavailable();
      body = await readProviderBody(bucket, manifest, head);
      if (
        !(await verifyDependenciesCurrent(bucket, manifest.dependencies, meta))
      )
        return unavailable();
    }
    if (
      !(await isPolicyCurrent(bucket, input)) ||
      !(await isBaseCurrent(bucket, pointer))
    )
      return unavailable();
    const digest = manifest?.provider ?? meta.artifacts.provider;
    const etag = '"' + digest.sha256 + '"';
    const headers = new Headers({
      "Content-Type": "text/yaml; charset=utf-8",
      "Cache-Control": "no-store",
      ETag: etag,
      "Content-Length": String(digest.contentLength),
    });
    const { subscriptionUserinfo, profileUpdateInterval, profileWebPageUrl } =
      meta.distribution;
    if (subscriptionUserinfo)
      headers.set("subscription-userinfo", subscriptionUserinfo);
    if (profileUpdateInterval)
      headers.set("profile-update-interval", profileUpdateInterval);
    if (profileWebPageUrl)
      headers.set("profile-web-page-url", profileWebPageUrl);
    if (request.headers.get("If-None-Match") === etag)
      return new Response(null, { status: 304, headers });
    return new Response(head ? null : body, { headers });
  } catch (e) {
    if (e instanceof storage.PublicProviderError) {
      if (e.code === "CONFIG_NOT_FOUND") return errorJson("订阅不存在", 404);
      if (e.code === "CONFIG_NOT_AVAILABLE") return;
    }
    return errorJson("实时分发完整性校验失败", 500);
  }
}

export async function handleProvider(
  request: Request,
  env: Env,
  slug: string,
): Promise<Response> {
  if (!verifyDownloadAuth(new URL(request.url), env)) {
    return errorJson("下载 Token 无效");
  }

  const bucket = env.SUBSCRIPTION_BUCKET;
  if (slug === "main") {
    const response = await liveMain(request, env);
    if (response) return response;
  }
  const mappedProvider = rewritesProviderHosts(slug);
  const latest = await storage.getLatest(bucket, slug, {
    includeGeneratorVersion: mappedProvider,
    includeMeta: true,
  });
  if (!latest) {
    return errorJson("订阅不存在", 404);
  }

  const isHead = request.method === "HEAD";
  const ifNoneMatch = request.headers.get("If-None-Match");
  const rewrite =
    mappedProvider &&
    latest.generatorVersion !== PROVIDER_HOSTS_GENERATOR_VERSION;
  let etag = '"' + latest.sha256 + '"';
  const storedEtagMatches = !rewrite && !isHead && ifNoneMatch === etag;
  if (storedEtagMatches && !mappedProvider) {
    return new Response(null, { status: 304 });
  }

  let yaml: string | null = null;
  if (rewrite || (!isHead && !storedEtagMatches)) {
    yaml = await storage.getVersionYaml(bucket, slug, latest.versionId);
    if (!yaml) return errorJson("订阅内容不存在", 404);
  }
  if (rewrite && yaml) {
    // Old snapshots and rollbacks can still contain the original server names.
    const source = await readProviderHosts(
      bucket,
      slug,
      latest.versionId,
      latest.meta,
    );
    if (source?.hosts) {
      const { proxies } = parseAndValidateProvider(yaml);
      if (proxies) {
        const rewritten = rewriteProviderHosts(proxies, source.hosts);
        if (rewritten.aliases.size) {
          yaml = generateProviderYaml(rewritten.proxies);
          etag = '"' + (await storage.sha256Hex(yaml)) + '"';
        }
      }
    }
  }

  const meta =
    latest.meta?.distribution ??
    (await storage.getProviderMeta(bucket, slug, latest.versionId));
  const headers: Record<string, string> = {
    "Content-Type": "text/yaml; charset=utf-8",
    ETag: etag,
    "Cache-Control": "no-store",
  };

  if (meta?.subscriptionUserinfo) {
    headers["subscription-userinfo"] = meta.subscriptionUserinfo;
  }
  if (meta?.profileUpdateInterval) {
    headers["profile-update-interval"] = meta.profileUpdateInterval;
  }
  if (meta?.profileWebPageUrl) {
    headers["profile-web-page-url"] = meta.profileWebPageUrl;
  }

  if (!isHead && ifNoneMatch === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(isHead ? null : yaml, { headers });
}
