import type { Env } from "../types.ts";
import { verifyAdminAuth } from "../security/auth.ts";

const SAFE_RUN_ID_RE = /^[A-Za-z0-9._-]+$/;
const ALLOWED_JOB_ACTIONS = new Set(["probe", "reuse", "inspect", "sync-main"]);
const UPSTREAM_ORIGIN = "http://edge-console.internal";
const UPSTREAM_TIMEOUT_MS = 15_000;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function errorResponse(
  code: string,
  message: string,
  status: number,
): Response {
  return json({ ok: false, error: { code, message } }, status);
}

function decodeSafeRunId(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (!SAFE_RUN_ID_RE.test(decoded) || decoded.includes("..")) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function forwardEdge(
  env: Env,
  upstreamPath: string,
  init: { method: "GET" | "POST"; body?: string },
): Promise<Response> {
  if (!env.EDGE_CONSOLE) {
    return errorResponse(
      "EDGE_UNCONFIGURED",
      "尚未绑定路由器节点优选服务（EDGE_CONSOLE）。",
      503,
    );
  }
  const token = env.EDGE_CONSOLE_TOKEN?.trim() ?? "";
  if (token.length < 6) {
    return errorResponse(
      "EDGE_TOKEN_UNCONFIGURED",
      "尚未配置路由器服务通信口令（EDGE_CONSOLE_TOKEN）。",
      503,
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };
  if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let upstream: Response;
  try {
    upstream = await env.EDGE_CONSOLE.fetch(
      `${UPSTREAM_ORIGIN}${upstreamPath}`,
      {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: init.body } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      },
    );
  } catch {
    return errorResponse(
      "EDGE_UNREACHABLE",
      "无法连接家里路由器上的节点优选服务，请检查 iStoreOS 容器与 Cloudflare 隧道状态。",
      502,
    );
  }

  if (upstream.status === 401 || upstream.status === 403) {
    await upstream.body?.cancel().catch(() => {});
    return errorResponse(
      "EDGE_AUTH_MISMATCH",
      "路由器节点优选服务鉴权失败，请核对 EDGE_CONSOLE_TOKEN 与路由器 EDGE_CONSOLE_PASSCODE 是否一致。",
      502,
    );
  }

  let payload: unknown;
  try {
    payload = await upstream.json();
  } catch {
    return errorResponse(
      "EDGE_BAD_RESPONSE",
      "路由器节点优选服务返回了无效响应。",
      502,
    );
  }

  const status =
    upstream.status >= 200 && upstream.status < 600 ? upstream.status : 502;
  return json(payload, status);
}

/**
 * Authenticated admin proxy for the home iStoreOS `edge-console` service over
 * a private Cloudflare Workers VPC Service binding (`env.EDGE_CONSOLE`).
 */
export async function handleEdgeApi(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path !== "/api/edge" && !path.startsWith("/api/edge/")) {
    return null;
  }

  if (!verifyAdminAuth(request, env)) {
    return errorResponse("UNAUTHORIZED", "管理员身份验证失败", 401);
  }

  if (path === "/api/edge/status") {
    if (request.method !== "GET") {
      return errorResponse("METHOD_NOT_ALLOWED", "请求方法无效", 405);
    }
    return await forwardEdge(env, "/api/status", { method: "GET" });
  }

  if (path === "/api/edge/jobs") {
    if (request.method !== "POST") {
      return errorResponse("METHOD_NOT_ALLOWED", "请求方法无效", 405);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse("INVALID_BODY", "请求体必须是合法 JSON", 400);
    }
    const action =
      typeof body === "object" &&
      body !== null &&
      typeof (body as Record<string, unknown>).action === "string"
        ? ((body as Record<string, unknown>).action as string)
        : "";
    if (!ALLOWED_JOB_ACTIONS.has(action)) {
      return errorResponse("INVALID_ACTION", "不支持的节点优选任务类型", 400);
    }
    return await forwardEdge(env, "/api/jobs", {
      method: "POST",
      body: JSON.stringify({ action }),
    });
  }

  const reportMatch = /^\/api\/edge\/runs\/([^/]+)\/report$/.exec(path);
  if (reportMatch) {
    if (request.method !== "GET") {
      return errorResponse("METHOD_NOT_ALLOWED", "请求方法无效", 405);
    }
    const runId = decodeSafeRunId(reportMatch[1]!);
    if (!runId) return errorResponse("INVALID_RUN_ID", "无效的 runId", 400);
    return await forwardEdge(
      env,
      `/api/runs/${encodeURIComponent(runId)}/report`,
      { method: "GET" },
    );
  }

  const publishMatch = /^\/api\/edge\/runs\/([^/]+)\/publish$/.exec(path);
  if (publishMatch) {
    if (request.method !== "POST") {
      return errorResponse("METHOD_NOT_ALLOWED", "请求方法无效", 405);
    }
    const runId = decodeSafeRunId(publishMatch[1]!);
    if (!runId) return errorResponse("INVALID_RUN_ID", "无效的 runId", 400);
    return await forwardEdge(
      env,
      `/api/runs/${encodeURIComponent(runId)}/publish?async=1`,
      { method: "POST", body: JSON.stringify({ async: true }) },
    );
  }

  const detailMatch = /^\/api\/edge\/runs\/([^/]+)$/.exec(path);
  if (detailMatch) {
    if (request.method !== "GET") {
      return errorResponse("METHOD_NOT_ALLOWED", "请求方法无效", 405);
    }
    const runId = decodeSafeRunId(detailMatch[1]!);
    if (!runId) return errorResponse("INVALID_RUN_ID", "无效的 runId", 400);
    return await forwardEdge(env, `/api/runs/${encodeURIComponent(runId)}`, {
      method: "GET",
    });
  }

  return errorResponse("NOT_FOUND", "接口不存在", 404);
}
