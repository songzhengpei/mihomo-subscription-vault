import type { Env } from "./types.ts";
import { handleApi } from "./routes/api.ts";
import { handleProvider } from "./routes/provider.ts";
import { handleShadowrocket } from "./routes/shadowrocket.ts";
import { mark } from "./ui/identity.ts";
import { handleAdmin } from "./routes/admin.ts";
import { handleConfig } from "./routes/config.ts";
import {
  handleAdminAuthRoute,
  hasValidAdminSession,
} from "./security/admin-session.ts";
import { handleSetupRoute } from "./routes/setup.ts";
import { resolveRuntimeEnv } from "./services/instance-config.ts";
import { handleManagedImm } from "./services/imm-main-sync.ts";
import { relayHealth } from "./routes/relay-health.ts";
import { errorKind } from "./services/error-kind.ts";

function routeKind(path: string) {
  if (path.startsWith("/provider/")) return "provider.download";
  if (path.startsWith("/managed-provider/")) return "managed.download";
  if (path.startsWith("/config/")) return "config.download";
  if (path.startsWith("/sr/sub/")) return "sr.download";
  if (path.startsWith("/api/")) return "api";
  if (path === "/admin") return "admin";
  return "other";
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (
        path === "/favicon.svg" &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return new Response(request.method === "HEAD" ? null : mark, {
          headers: {
            "Content-Type": "image/svg+xml",
            "Cache-Control": "public, max-age=86400",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (path === "/internal/relay-health")
        return await relayHealth(request, env);
      const setupResponse = await handleSetupRoute(request, env, path);
      if (setupResponse) return setupResponse;

      const runtime = await resolveRuntimeEnv(env, url.origin);
      if (!runtime.configured) {
        if (path === "/" || (path === "/admin" && request.method === "GET")) {
          return Response.redirect(`${url.origin}/setup`, 302);
        }
        return new Response(
          JSON.stringify({
            ok: false,
            error: {
              code: runtime.reason,
              message:
                runtime.reason === "INSTANCE_SECRET_REQUIRED"
                  ? "请先为 Worker 配置 INSTANCE_SECRET"
                  : "请先打开 /setup 完成实例初始化",
            },
          }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          },
        );
      }
      env = runtime.env;

      // Admin page
      if (path === "/admin" && request.method === "GET") {
        return handleAdmin(
          await hasValidAdminSession(request, env),
          !!env.UPSTREAM_RELAY,
          !!env.EDGE_CONSOLE,
        );
      }

      const srMatch = path.match(/^\/sr\/sub\/([^/]+)\/([^/]+)$/);
      if (srMatch) return await handleShadowrocket(request, env, srMatch[1]!);

      // Provider download: GET/HEAD /provider/:slug/:downloadToken
      const providerMatch = path.match(/^\/provider\/([^/]+)\/([^/]+)$/);
      if (providerMatch)
        return await handleProvider(request, env, providerMatch[1]!);

      // Immutable Provider snapshots used by the managed main config.
      const managedImmMatch = path.match(
        /^\/managed-provider\/imm\/([^/]+)\/([^/]+)$/,
      );
      if (managedImmMatch) {
        return await handleManagedImm(request, env, managedImmMatch[1]!);
      }

      // Config download: /config/:slug/:token (path match before method check)
      const configMatch = path.match(/^\/config\/([^/]+)\/([^/]+)$/);
      if (configMatch) {
        return await handleConfig(request, env, configMatch[1]!);
      }

      // API routes
      if (path.startsWith("/api/")) {
        const authResponse = await handleAdminAuthRoute(request, env, path);
        if (authResponse) return authResponse;

        // Browser sessions are translated into the existing internal Bearer
        // contract. Script/API clients can keep using ADMIN_TOKEN unchanged.
        if (
          !request.headers.has("Authorization") &&
          (await hasValidAdminSession(request, env))
        ) {
          const headers = new Headers(request.headers);
          headers.set("Authorization", `Bearer ${env.ADMIN_TOKEN}`);
          request = new Request(request, { headers });
        }
        const apiResponse = await handleApi(request, env, path, ctx);
        if (apiResponse) return apiResponse;
      }

      // Root redirect to admin
      if (path === "/") {
        return Response.redirect(`${url.origin}/admin`, 302);
      }

      return new Response(
        JSON.stringify({
          ok: false,
          error: { code: "NOT_FOUND", message: "路径不存在" },
        }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    } catch (error) {
      const requestId = crypto.randomUUID();
      const method = [
        "GET",
        "HEAD",
        "POST",
        "PUT",
        "DELETE",
        "OPTIONS",
        "PATCH",
      ].includes(request.method)
        ? request.method
        : "OTHER";
      console.error({
        event: "worker.unhandled",
        requestId,
        route: routeKind(path),
        method,
        errorKind: errorKind(error),
        status: 500,
      });
      return new Response(
        JSON.stringify({
          ok: false,
          requestId,
          error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
        }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }
  },
};
