import type { Env } from "../types.ts";
import { verifyToken } from "../security/tokens.ts";

// A separate probe credential grants no admin, download or general fetch access.
export async function relayHealth(
  request: Request,
  env: Env,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const token = env.RELAY_HEALTH_TOKEN;
  if (
    request.method !== "POST" ||
    !token ||
    token.length < 32 ||
    !verifyToken(request.headers.get("Authorization") ?? "", "Bearer " + token)
  ) {
    return new Response(null, { status: 404, headers });
  }
  if (!env.UPSTREAM_RELAY) return new Response(null, { status: 503, headers });
  try {
    const response = await env.UPSTREAM_RELAY.fetch(
      "http://upstream-relay.internal/health",
      {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (
      response.status === 200 &&
      (await response.json<{ ok?: boolean }>())?.ok === true
    ) {
      return new Response("relay:ok", { headers });
    }
    await response.body?.cancel().catch(() => {});
  } catch {
    // No upstream details in logs or in the caller's response.
  }
  return new Response("relay:failed", { status: 502, headers });
}
