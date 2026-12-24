import type { Env } from "../types.ts";
import { verifyToken } from "./tokens.ts";

export function getBearerToken(request: Request): string | null {
  const auth = request.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  return auth.slice(7);
}

// A cookie-bearing write needs affirmative same-origin evidence. If an Origin
// was sent, a contradictory Fetch Metadata header cannot override it.
export function hasAllowedWriteOrigin(request: Request): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
  const origin = request.headers.get("Origin");
  if (origin !== null) return origin === new URL(request.url).origin;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null) return site === "same-origin";
  return !request.headers.has("Cookie");
}

export function verifyAdminAuth(request: Request, env: Env): boolean {
  if (request.headers.has("Cookie") && !hasAllowedWriteOrigin(request))
    return false;
  const token = getBearerToken(request);
  if (!token) return false;
  return verifyToken(token, env.ADMIN_TOKEN);
}

export function verifyDownloadAuth(url: URL, env: Env): boolean {
  const token = url.pathname.split("/").pop();
  if (!token) return false;
  return verifyToken(token, env.DOWNLOAD_TOKEN);
}
