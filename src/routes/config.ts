import type { Env } from "../types.ts";
import { isBaseCurrent } from "../services/derived-storage.ts";
import { distributionHeaders } from "./distribution-headers.ts";
import { readManagedMainProfile } from "../services/imm-main-sync.ts";
import { validateSlug } from "../security/ssrf.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import {
  resolveProfileCore,
  readVerifiedProfileBytes,
  resolveProfileMetadata,
  PublicProviderError,
  VersionPublishError,
} from "../services/storage.ts";
import {
  buildUnifiedExport,
  UnifiedExportError,
  UNIFIED_ERROR_HTTP,
} from "../services/unified-export.ts";

const CAPSULE_CONTENT_TYPE =
  "application/vnd.mihomo-unified-backup+zip; version=1";

function acceptsWorkerV1Capsule(accept: string | null): boolean {
  if (!accept) return false;
  return accept.split(",").some((range) => {
    const parts = range.split(";").map((part) => part.trim().toLowerCase());
    if (parts[0] !== "application/vnd.mihomo-unified-backup+zip") {
      return false;
    }
    return parts.slice(1).some((part) => /^version\s*=\s*1$/.test(part));
  });
}

// --- Error mapping ---

interface ErrorMapping {
  status: number;
  code: string;
  message: string;
}

const PROVIDER_ERROR_MAP: Record<string, ErrorMapping> = {
  CONFIG_NOT_FOUND: {
    status: 404,
    code: "CONFIG_NOT_FOUND",
    message: "完整配置不存在",
  },
  CONFIG_NOT_AVAILABLE: {
    status: 409,
    code: "CONFIG_NOT_AVAILABLE",
    message: "当前完整配置不可用",
  },
  CONFIG_CORRUPTED: {
    status: 500,
    code: "CONFIG_CORRUPTED",
    message: "完整配置存储完整性验证失败",
  },
};

// --- Response helpers ---

function errorResponse(mapping: ErrorMapping, isHead: boolean): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  const body = isHead
    ? null
    : JSON.stringify({
        ok: false,
        error: { code: mapping.code, message: mapping.message },
      });
  return new Response(body, { status: mapping.status, headers });
}

function methodNotAllowedResponse(): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      error: { code: "METHOD_NOT_ALLOWED", message: "请求方法不受支持" },
    }),
    {
      status: 405,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        Allow: "GET, HEAD",
      },
    },
  );
}

function invalidSlugResponse(isHead: boolean): Response {
  return errorResponse(
    { status: 400, code: "INVALID_SLUG", message: "Slug 格式无效" },
    isHead,
  );
}

function forbiddenResponse(isHead: boolean): Response {
  return errorResponse(
    { status: 403, code: "FORBIDDEN", message: "访问被拒绝" },
    isHead,
  );
}

function internalErrorResponse(isHead: boolean): Response {
  return errorResponse(
    { status: 500, code: "INTERNAL_ERROR", message: "服务器内部错误" },
    isHead,
  );
}

// --- ETag comparison ---

function matchesStrongETag(
  ifNoneMatch: string | null,
  strongETag: string,
): boolean {
  if (!ifNoneMatch) return false;
  // Only exact single strong ETag match produces 304
  return ifNoneMatch === strongETag;
}

function profileResponse(
  request: Request,
  distribution: Parameters<typeof distributionHeaders>[1] & {
    providerName?: string;
  },
  profile: { sha256: string; contentLength: number },
  body: ArrayBuffer | null,
) {
  const etag = '"' + profile.sha256 + '"';
  const headers = new Headers({
    "Content-Type": "text/yaml; charset=utf-8",
    ETag: etag,
    "Cache-Control": "no-store",
    "Content-Length": String(profile.contentLength),
  });
  distributionHeaders(headers, distribution);
  // SlClash uses filename* as a fallback when the QR contains only HTTPS.
  const name = distribution.providerName?.trim();
  if (
    name &&
    name.length <= 256 &&
    !/[\x00-\x1f\x7f/\\\uD800-\uDFFF]/u.test(name) &&
    name !== "." &&
    name !== ".."
  ) {
    const filename = encodeURIComponent(name).replace(
      /['()*]/g,
      (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
    );
    headers.set("Content-Disposition", "inline; filename*=UTF-8''" + filename);
  }
  if (matchesStrongETag(request.headers.get("If-None-Match"), etag))
    return new Response(null, { status: 304, headers });
  return new Response(body, { headers });
}

// --- /config/:slug/:token handler ---

export async function handleConfig(
  request: Request,
  env: Env,
  slug: string,
): Promise<Response> {
  const isHead = request.method === "HEAD";
  const isGet = request.method === "GET";

  // 1. Method check
  if (!isGet && !isHead) {
    return methodNotAllowedResponse();
  }

  // 2. Token validation
  if (!verifyDownloadAuth(new URL(request.url), env)) {
    return forbiddenResponse(isHead);
  }

  // 3. Slug validation
  if (!validateSlug(slug)) {
    return invalidSlugResponse(isHead);
  }

  try {
    if (isGet || slug === "main") {
      if (isGet && acceptsWorkerV1Capsule(request.headers.get("Accept"))) {
        const requestUrl = new URL(request.url);
        requestUrl.search = "";
        requestUrl.hash = "";
        const { stream, size } = await buildUnifiedExport(
          env.SUBSCRIPTION_BUCKET,
          env,
          slug,
          { configUrl: requestUrl.toString() },
        );
        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": CAPSULE_CONTENT_TYPE,
            "Content-Length": String(size),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      // main HEAD must select the same verified managed snapshot as GET.
      const bucket = env.SUBSCRIPTION_BUCKET;
      const core = await resolveProfileCore(bucket, slug);
      const managed =
        slug === "main"
          ? await readManagedMainProfile(bucket, core.pointer.versionId)
          : undefined;
      const profile = managed ?? (await readVerifiedProfileBytes(bucket, core));
      if (!(await isBaseCurrent(bucket, core.pointer)))
        return errorResponse(
          {
            status: 503,
            code: "SUBSCRIPTION_CHANGED",
            message: "订阅已更新，请重试",
          },
          isHead,
        );
      return profileResponse(
        request,
        core.meta.distribution,
        profile,
        isHead ? null : profile.bytes,
      );
    }
    // Ordinary HEAD only needs metadata.
    const resolved = await resolveProfileMetadata(
      env.SUBSCRIPTION_BUCKET,
      slug,
    );
    return profileResponse(request, resolved.meta.distribution, resolved, null);
  } catch (e) {
    if (e instanceof UnifiedExportError) {
      const status = UNIFIED_ERROR_HTTP[e.code] ?? 500;
      return errorResponse(
        {
          status,
          code: e.code,
          message: status >= 500 ? "Capsule 生成失败" : e.message,
        },
        isHead,
      );
    }
    if (e instanceof PublicProviderError) {
      const mapping = PROVIDER_ERROR_MAP[e.code];
      if (mapping) {
        return errorResponse(mapping, isHead);
      }
    }
    // Any storage-layer error indicates corruption
    if (e instanceof VersionPublishError) {
      return errorResponse(PROVIDER_ERROR_MAP["CONFIG_CORRUPTED"]!, isHead);
    }
    return internalErrorResponse(isHead);
  }
}
