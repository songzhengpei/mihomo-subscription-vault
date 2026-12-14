import type { Env } from "../types.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import * as storage from "../services/storage.ts";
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

export async function handleProvider(
  request: Request,
  env: Env,
  slug: string,
): Promise<Response> {
  if (!verifyDownloadAuth(new URL(request.url), env)) {
    return errorJson("下载 Token 无效");
  }

  const bucket = env.SUBSCRIPTION_BUCKET;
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
