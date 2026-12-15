import { it, expect, vi } from "vitest";
import { relayHealth } from "../src/routes/relay-health.ts";
import type { Env } from "../src/types.ts";

const token = "p".repeat(48);
function check(
  value: string,
  fetch: ReturnType<typeof vi.fn>,
  method = "POST",
  configured = true,
) {
  const req = new Request(
    "https://example.com/internal/relay-health?url=unused",
    { method, headers: { Authorization: "Bearer " + value } },
  );
  return relayHealth(req, {
    RELAY_HEALTH_TOKEN: configured ? token : undefined,
    UPSTREAM_RELAY: { fetch },
  } as unknown as Env);
}
it("rejects missing, incorrect and GET probe credentials before any relay call", async () => {
  const fetch = vi.fn();
  for (const r of [
    await check("", fetch),
    await check("admin", fetch),
    await check(token, fetch, "GET"),
    await check(token, fetch, "POST", false),
  ])
    expect(r.status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});
it("only probes the fixed private health route and returns a non-cacheable result", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: false }))
    .mockRejectedValueOnce(new Error("private info"))
    .mockResolvedValueOnce(new Response("unknown"));
  const res = await check(token, fetch);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.text()).toBe("relay:ok");
  expect(fetch).toHaveBeenCalledWith(
    "http://upstream-relay.internal/health",
    expect.objectContaining({ method: "GET", redirect: "manual" }),
  );
  for (let i = 0; i < 3; i++) {
    const failed = await check(token, fetch);
    expect(failed.status).toBe(502);
    expect(await failed.text()).toBe("relay:failed");
  }
});
