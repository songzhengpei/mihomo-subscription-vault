import { getAdminHtml } from "../ui/admin-html.ts";
import { getLoginHtml } from "../ui/login.ts";

export function handleAdmin(
  authenticated: boolean,
  relayAvailable = false,
  edgeAvailable = false,
): Response {
  return new Response(
    authenticated
      ? getAdminHtml(relayAvailable, edgeAvailable)
      : getLoginHtml(),
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
      },
    },
  );
}
