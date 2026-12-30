import { describe, expect, it, vi } from "vitest";
import { handleEdgeApi } from "../src/routes/edge-api.ts";
import { getAdminHtml } from "../src/ui/admin-html.ts";
import type { Env } from "../src/types.ts";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    SUBSCRIPTION_BUCKET: {} as R2Bucket,
    ADMIN_TOKEN: "test-admin-token-0123456789",
    DOWNLOAD_TOKEN: "test-download-token-0123456789",
    ...overrides,
  };
}

function authedRequest(
  path: string,
  init: RequestInit = {},
  token = "test-admin-token-0123456789",
): Request {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return new Request(`https://vault.example.invalid${path}`, {
    ...init,
    headers,
  });
}

describe("handleEdgeApi", () => {
  it("ignores non-/api/edge paths", async () => {
    const res = await handleEdgeApi(
      authedRequest("/api/providers"),
      makeEnv(),
      "/api/providers",
    );
    expect(res).toBeNull();
  });

  it("rejects unauthenticated requests before touching EDGE_CONSOLE", async () => {
    const fetchMock = vi.fn();
    const env = makeEnv({
      EDGE_CONSOLE: { fetch: fetchMock } as unknown as Fetcher,
      EDGE_CONSOLE_TOKEN: "console-secret-1234",
    });
    const res = await handleEdgeApi(
      new Request("https://vault.example.invalid/api/edge/status"),
      env,
      "/api/edge/status",
    );
    expect(res?.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 503 when EDGE_CONSOLE or EDGE_CONSOLE_TOKEN is unconfigured", async () => {
    const noBinding = await handleEdgeApi(
      authedRequest("/api/edge/status"),
      makeEnv(),
      "/api/edge/status",
    );
    expect(noBinding?.status).toBe(503);
    expect(
      ((await noBinding!.json()) as { error: { code: string } }).error.code,
    ).toBe("EDGE_UNCONFIGURED");

    const noToken = await handleEdgeApi(
      authedRequest("/api/edge/status"),
      makeEnv({
        EDGE_CONSOLE: { fetch: vi.fn() } as unknown as Fetcher,
      }),
      "/api/edge/status",
    );
    expect(noToken?.status).toBe(503);
    expect(
      ((await noToken!.json()) as { error: { code: string } }).error.code,
    ).toBe("EDGE_TOKEN_UNCONFIGURED");
  });

  it("forwards status, jobs, run detail, report, and async publish with Bearer token", async () => {
    const calls: Array<{
      url: string;
      method: string;
      auth: string | null;
      body?: string;
    }> = [];
    const env = makeEnv({
      EDGE_CONSOLE_TOKEN: "edge-internal-token-9999",
      EDGE_CONSOLE: {
        fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : String(input);
          const headers = new Headers(init?.headers);
          calls.push({
            url,
            method: init?.method ?? "GET",
            auth: headers.get("Authorization"),
            body: typeof init?.body === "string" ? init.body : undefined,
          });
          return new Response(JSON.stringify({ ok: true, forwarded: url }), {
            status:
              url.includes("/publish") || url.includes("/jobs") ? 202 : 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      } as unknown as Fetcher,
    });

    const r1 = await handleEdgeApi(
      authedRequest("/api/edge/status"),
      env,
      "/api/edge/status",
    );
    expect(r1?.status).toBe(200);
    expect(r1?.headers.get("Cache-Control")).toBe("private, no-store");

    const r2 = await handleEdgeApi(
      authedRequest("/api/edge/jobs", {
        method: "POST",
        body: JSON.stringify({ action: "sync-main" }),
      }),
      env,
      "/api/edge/jobs",
    );
    expect(r2?.status).toBe(202);

    const r3 = await handleEdgeApi(
      authedRequest("/api/edge/runs/20261225T100000Z-abc"),
      env,
      "/api/edge/runs/20261225T100000Z-abc",
    );
    expect(r3?.status).toBe(200);

    const r4 = await handleEdgeApi(
      authedRequest("/api/edge/runs/20261225T100000Z-abc/report"),
      env,
      "/api/edge/runs/20261225T100000Z-abc/report",
    );
    expect(r4?.status).toBe(200);

    const r5 = await handleEdgeApi(
      authedRequest("/api/edge/runs/20261225T100000Z-abc/publish", {
        method: "POST",
      }),
      env,
      "/api/edge/runs/20261225T100000Z-abc/publish",
    );
    expect(r5?.status).toBe(202);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET http://edge-console.internal/api/status",
      "POST http://edge-console.internal/api/jobs",
      "GET http://edge-console.internal/api/runs/20261225T100000Z-abc",
      "GET http://edge-console.internal/api/runs/20261225T100000Z-abc/report",
      "POST http://edge-console.internal/api/runs/20261225T100000Z-abc/publish?async=1",
    ]);
    expect(
      calls.every((c) => c.auth === "Bearer edge-internal-token-9999"),
    ).toBe(true);
  });

  it("blocks invalid actions, traversal runIds, wrong methods, and upstream failures", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("tunnel offline");
    });
    const env = makeEnv({
      EDGE_CONSOLE_TOKEN: "edge-internal-token-9999",
      EDGE_CONSOLE: { fetch: fetchMock } as unknown as Fetcher,
    });

    const badAction = await handleEdgeApi(
      authedRequest("/api/edge/jobs", {
        method: "POST",
        body: JSON.stringify({ action: "rm-rf" }),
      }),
      env,
      "/api/edge/jobs",
    );
    expect(badAction?.status).toBe(400);

    for (const bypassAction of [
      "--force-probe",
      "force-probe",
      "--force-imm",
      "force-imm",
    ]) {
      const res = await handleEdgeApi(
        authedRequest("/api/edge/jobs", {
          method: "POST",
          body: JSON.stringify({ action: bypassAction }),
        }),
        env,
        "/api/edge/jobs",
      );
      expect(res?.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();

    const badRun = await handleEdgeApi(
      authedRequest("/api/edge/runs/..%2Fsecret"),
      env,
      "/api/edge/runs/..%2Fsecret",
    );
    expect(badRun?.status).toBe(400);

    const badMethod = await handleEdgeApi(
      authedRequest("/api/edge/status", { method: "DELETE" }),
      env,
      "/api/edge/status",
    );
    expect(badMethod?.status).toBe(405);

    const offline = await handleEdgeApi(
      authedRequest("/api/edge/status"),
      env,
      "/api/edge/status",
    );
    expect(offline?.status).toBe(502);
    const offlineJson = (await offline!.json()) as {
      error: { code: string; message: string };
    };
    expect(offlineJson.error.code).toBe("EDGE_UNREACHABLE");
    expect(offlineJson.error.message).not.toContain("edge-internal-token");
  });
});

describe("admin HTML edge modal integration", () => {
  it("keeps the top nav to 4 tabs and renders the Edge modal only when edgeAvailable is true", () => {
    const html = getAdminHtml(true, true);
    const markup = html.split("<script>")[0]!;
    const ids = Array.from(markup.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);

    const tabs = Array.from(markup.matchAll(/data-tab="(\w+)"/g), (m) => m[1]);
    expect(tabs).toEqual(["list", "llm", "backup", "activity"]);
    expect(ids).toContain("edge-modal");
    expect(ids).not.toContain("tab-edge");
    expect(ids).not.toContain("edge-report-modal");
    expect(ids).not.toContain("edge-inspect-btn");
    expect(ids).not.toContain("edge-run-summary");
    expect(ids).toContain("edge-reuse-btn");
    expect(ids).toContain("edge-probe-btn");
    expect(html).not.toContain("backdrop-filter");
    expect(html).not.toContain("interpolate-size");
    for (const match of markup.matchAll(
      /\s(?:for|aria-controls|aria-labelledby|aria-describedby)="([^"]+)"/g,
    )) {
      for (const ref of match[1]!.split(" ")) {
        expect(ids.includes(ref), ref).toBe(true);
      }
    }

    const withoutEdge = getAdminHtml(true, false);
    expect(withoutEdge).not.toContain('id="edge-modal"');

    const start = html.indexOf("<script>") + "<script>".length;
    const end = html.indexOf("</script>", start);
    expect(() => new Function(html.slice(start, end))).not.toThrow();

    expect(html).not.toContain("Authorization");
    expect(html).not.toContain("sessionStorage");
    expect(html).not.toContain("multipart/form-data");
    expect(html).not.toContain("--force-probe");
    expect(html).not.toContain("--force-imm");
    expect(html).not.toContain("forceProbe");
    expect(html).not.toContain("forceImm");
  });

  it("strips extra body fields on /api/edge/jobs so --force-probe/--force-imm can never be smuggled to edge-console", async () => {
    const bodies: string[] = [];
    const env = makeEnv({
      EDGE_CONSOLE_TOKEN: "edge-internal-token-9999",
      EDGE_CONSOLE: {
        fetch: vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (typeof init?.body === "string") bodies.push(init.body);
          return new Response(JSON.stringify({ ok: true }), {
            status: 202,
            headers: { "Content-Type": "application/json" },
          });
        }),
      } as unknown as Fetcher,
    });

    const res = await handleEdgeApi(
      authedRequest("/api/edge/jobs", {
        method: "POST",
        body: JSON.stringify({
          action: "probe",
          forceProbe: true,
          forceImm: true,
          flags: ["--force-probe", "--force-imm"],
        }),
      }),
      env,
      "/api/edge/jobs",
    );
    expect(res?.status).toBe(202);
    expect(bodies).toEqual([JSON.stringify({ action: "probe" })]);
  });
});
