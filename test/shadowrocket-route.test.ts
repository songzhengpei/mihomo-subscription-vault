import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import type { Env, ProviderDistributionMetadata } from "../src/types.ts";
import {
  publishProviderVersion,
  saveSourceUrl,
  sha256Hex,
  getVersionKeys,
} from "../src/services/storage.ts";
import { syncShadowrocket } from "../src/services/derived-sync.ts";
import { fixture } from "./shadowrocket-fixture.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));
afterEach(() => vi.unstubAllGlobals());

function call(
  env: Env,
  path = "/sr/sub/demo/download-token",
  method = "GET",
  headers: Record<string, string> = {},
) {
  return worker.fetch(
    new Request("https://vault.example" + path, { method, headers }),
    env,
    {} as ExecutionContext,
  );
}

const provider =
  "proxies: [{name: HK, type: trojan, server: a.example, password: pw, port: 443}]\n";
async function seed(
  env: Env,
  slug = "demo",
  yaml = provider,
  extra: Partial<ProviderDistributionMetadata> = {},
) {
  return publishProviderVersion(env.SUBSCRIPTION_BUCKET, {
    providerSlug: slug,
    subscriptionId: "id-" + slug,
    uid: "R01234567",
    nodeCount: 1,
    rawContent: yaml + "hosts: {a.example: target.example}\n",
    providerYaml: yaml,
    profileYaml: yaml,
    generatorVersion: "1.0.0",
    distribution: { providerName: slug, sourceHost: "manual", ...extra },
  });
}

describe("Mihomo Provider download", () => {
  const path = "/provider/demo/download-token";
  it("checks method, authorization and slug before reading R2, preserving HEAD errors", async () => {
    const { store, env } = fixture();
    const get = vi.spyOn(store, "get");
    const unsupported = await call(env, path, "POST");
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("allow")).toBe("GET, HEAD");
    expect(await unsupported.json()).toMatchObject({
      error: { code: "METHOD_NOT_ALLOWED" },
    });
    for (const [url, status] of [
      ["/provider/INVALID/wrong", 403],
      ["/provider/INVALID/download-token", 400],
    ] as const) {
      const denied = await call(env, url, "HEAD");
      expect(denied.status).toBe(status);
      expect(denied.body).toBeNull();
    }
    expect(get).not.toHaveBeenCalled();
    const missing = await call(env, path);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      error: { code: "NOT_FOUND" },
    });
    expect((await call(env, path, "HEAD")).body).toBeNull();
  });
  it("verifies bytes even on a matching ETag and filters untrusted distribution headers", async () => {
    const { env, store } = fixture();
    const { versionId } = await seed(env, "demo", provider, {
      profileUpdateInterval: "24\r\nx-test: injected",
      profileWebPageUrl: "https://example.org/?token=secret",
      subscriptionUserinfo: "total=1024",
    });
    const initial = await call(env, path);
    const tag = initial.headers.get("etag")!;
    expect(await initial.text()).toEqual(provider);
    for (const method of ["GET", "HEAD"]) {
      const cached = await call(env, path, method, { "If-None-Match": tag });
      expect(cached.status).toBe(304);
      expect(cached.body).toBeNull();
      expect(cached.headers.get("cache-control")).toBe("no-store");
      expect(cached.headers.get("etag")).toEqual(tag);
      expect(cached.headers.get("subscription-userinfo")).toBe("total=1024");
      expect(cached.headers.has("profile-update-interval")).toBe(false);
      expect(cached.headers.has("profile-web-page-url")).toBe(false);
    }
    await store.put(
      getVersionKeys("demo", versionId).provider,
      provider.replace("pw", "xx"),
    );
    const damaged = await call(env, path, "GET", { "If-None-Match": tag });
    expect(damaged.status).toBe(500);
    expect(await damaged.json()).toMatchObject({
      error: { code: "PROVIDER_CORRUPTED" },
    });
  });
});

describe("Shadowrocket download", () => {
  it("revokes a cached domain snapshot immediately when the DNS mode changes on the same base", async () => {
    const { env, store } = fixture();
    await seed(env);
    await syncShadowrocket(store.bucket, "demo");
    const tag = (await call(env)).headers.get("etag")!;
    await saveSourceUrl(
      store.bucket,
      "demo",
      "",
      undefined,
      undefined,
      "required",
    );
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const put = vi.spyOn(store, "put");
    for (const method of ["GET", "HEAD"])
      expect(
        (await call(env, undefined, method, { "If-None-Match": tag })).status,
      ).toBe(503);
    expect(network).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    const auth = { Authorization: "Bearer " + env.ADMIN_TOKEN };
    const response = await call(
      env,
      "/api/providers/demo/refresh-dns",
      "POST",
      auth,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      data: { outcome: "failed", diagnostics: { kind: "missing_endpoint" } },
    });
    const list = await call(env, "/api/providers", "GET", auth);
    expect(await list.json()).toMatchObject({
      data: [
        {
          slug: "demo",
          dnsMode: "required",
          delivery: {
            status: "failed",
            diagnostics: { kind: "missing_endpoint" },
          },
        },
      ],
    });
  });

  it("checks method and token before slug, and returns 404 for a missing subscription", async () => {
    const { store, env } = fixture();
    const read = vi.spyOn(store, "get");
    const wrong = await call(env, "/sr/sub/INVALID/wrong", "POST");
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("Allow")).toBe("GET, HEAD");
    const denied = await call(env, "/sr/sub/INVALID/wrong", "HEAD");
    expect(denied.status).toBe(403);
    expect(denied.body).toBeNull();
    expect((await call(env, "/sr/sub/INVALID/download-token")).status).toBe(
      400,
    );
    expect(read).not.toHaveBeenCalled();
    expect((await call(env)).status).toBe(404);
  });

  it.each([false, true])(
    "serves equivalent read-only GET, HEAD and conditional bytes with manifest=%s",
    async (warm) => {
      const { store, env } = fixture();
      await seed(env, "demo", provider, {
        subscriptionUserinfo: "total=123",
        profileUpdateInterval: "24",
        profileWebPageUrl: "https://home.example",
      });
      if (warm)
        expect((await syncShadowrocket(store.bucket, "demo")).status).toBe(
          "ready",
        );
      const put = vi.spyOn(store, "put");
      const del = vi.spyOn(store, "delete");
      const read = vi.spyOn(store, "get");
      const network = vi.fn();
      vi.stubGlobal("fetch", network);
      const res = await call(env);
      expect(res.status).toBe(200);
      const body = await res.text();
      const uri = new URL(atob(body));
      expect(uri.hostname).toBe("target.example");
      expect(uri.searchParams.get("sni")).toBe("a.example");
      const tag = '"' + (await sha256Hex(body)) + '"';
      expect(res.headers.get("ETag")).toBe(tag);
      expect(res.headers.get("content-length")).toBe(String(body.length));
      for (const method of ["HEAD", "GET"]) {
        read.mockClear();
        const match = await call(env, undefined, method, {
          "If-None-Match": tag,
        });
        expect(match.status).toBe(304);
        expect(match.body).toBeNull();
        expect(match.headers.get("ETag")).toBe(tag);
        expect(match.headers.get("Cache-Control")).toBe("no-store");
        expect(match.headers.get("profile-update-interval")).toBe("24");
        expect(match.headers.get("profile-web-page-url")).toBe(
          "https://home.example",
        );
        expect(match.headers.get("subscription-userinfo")).toBe("total=123");
        const miss = await call(env, undefined, method, {
          "If-None-Match": "W/" + tag,
        });
        expect(miss.status).toBe(200);
        expect(miss.headers.get("ETag")).toBe(tag);
        if (method === "HEAD") {
          expect(miss.body).toBeNull();
          if (warm)
            expect(read.mock.calls.map(([key]) => key).join(" ")).not.toMatch(
              /bodies|\.yaml/,
            );
        }
      }
      expect(network).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
    },
  );
  it("does not return an old password when the source changes during a body read", async () => {
    const { env, store } = fixture();
    await seed(env);
    await syncShadowrocket(store.bucket, "demo");
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation(async (key) => {
      const object = await get(key);
      if (key.endsWith(".txt"))
        await seed(env, "demo", provider.replace("pw", "renewed"));
      return object;
    });
    const response = await call(env);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "SUBSCRIPTION_CHANGED" },
    });
    expect(new URL(atob(await (await call(env)).text())).username).toBe(
      "renewed",
    );
  });
  it("omits malformed metadata and credential-bearing page URLs", async () => {
    const { env } = fixture();
    await seed(env, "demo", provider, {
      subscriptionUserinfo: "total=3\r\nx-test: bad",
      profileWebPageUrl: "https://name:secret@a.example/",
      profileUpdateInterval: "24\n",
    });
    const res = await call(env);
    expect(res.status).toBe(200);
    for (const field of [
      "profile-web-page-url",
      "subscription-userinfo",
      "profile-update-interval",
      "x-test",
    ])
      expect(res.headers.has(field)).toBe(false);
  });
  it("rejects a damaged immutable provider on the cold path", async () => {
    const { env, store } = fixture();
    const v = await seed(env);
    await store.put(
      getVersionKeys("demo", v.versionId).provider,
      provider.replace("pw", "XX"),
    );
    expect((await call(env)).status).toBe(500);
  });
  it("never lets an ETag hit mask a corrupt derived body", async () => {
    const { env, store } = fixture();
    await seed(env);
    await syncShadowrocket(store.bucket, "demo");
    const res = await call(env);
    const bodyKey = [...store.values.keys()].find((k) => k.endsWith(".txt"))!;
    store.values.get(bodyKey)!.fill(65);
    for (const method of ["GET", "HEAD"]) {
      const damaged = await call(env, undefined, method, {
        "If-None-Match": res.headers.get("ETag")!,
      });
      expect(damaged.status).toBe(500);
      expect(await damaged.text()).not.toContain("download-token");
    }
  });
  it("returns 409 for unsupported nodes and 503 for an unbuilt main", async () => {
    const { env, store } = fixture();
    await seed(env, "demo", "proxies: [{name: D, type: direct}]\n");
    expect((await call(env)).status).toBe(409);
    expect((await syncShadowrocket(store.bucket, "demo")).status).toBe("empty");
    expect((await call(env)).status).toBe(409);
    await seed(env, "main");
    expect((await call(env, "/sr/sub/main/download-token")).status).toBe(503);
  });
  it("serves a completed zero-TTL snapshot for GET, HEAD and 304 without DNS", async () => {
    const { env, store } = fixture();
    await seed(
      env,
      "imm",
      provider + "dns: {nameserver: [https://dns.example/dns-query]}\n",
    );
    const resolver = {
      resolveA: async () => ({
        domain: "target.example",
        ip: "8.8.8.8",
        ttl: 0,
        resolvedAt: new Date(0).toISOString(),
        endpointHash: "a".repeat(64),
      }),
    };
    expect(
      (await syncShadowrocket(store.bucket, "imm", { resolver })).status,
    ).toBe("ready");
    const path = "/sr/sub/imm/download-token";
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const get = await call(env, path);
    expect(get.status).toBe(200);
    const tag = get.headers.get("ETag")!;
    expect((await call(env, path, "HEAD")).status).toBe(200);
    expect(
      (await call(env, path, "GET", { "If-None-Match": tag })).status,
    ).toBe(304);
    expect(network).not.toHaveBeenCalled();
  });

  it("fails closed for a missing DNS snapshot, including HEAD, without attempting network recovery", async () => {
    const { env, store } = fixture();
    await seed(env, "imm");
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const put = vi.spyOn(store, "put");
    for (const method of ["GET", "HEAD"]) {
      const response = await call(env, "/sr/sub/imm/download-token", method);
      expect(response.status).toBe(503);
      if (method === "HEAD") expect(response.body).toBeNull();
    }
    expect(network).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
  it("keeps both management routes behind admin auth and returns three distinct URLs", async () => {
    const { env } = fixture();
    const auth = { Authorization: "Bearer " + env.ADMIN_TOKEN };
    const links = "/api/providers/demo/links",
      refresh = "/api/providers/demo/refresh-dns";
    expect((await call(env, links)).status).toBe(401);
    expect((await call(env, refresh, "POST")).status).toBe(401);
    expect((await call(env, refresh, "GET", auth)).status).toBe(405);
    expect((await call(env, refresh, "POST", auth)).status).toBe(404);
    expect(
      (await call(env, "/api/providers/INVALID/refresh-dns", "POST", auth))
        .status,
    ).toBe(400);
    expect(await (await call(env, links, "GET", auth)).json()).toMatchObject({
      data: {
        providerUrl: "https://vault.example/provider/demo/download-token",
        configUrl: "https://vault.example/config/demo/download-token",
        shadowrocketUrl: "https://vault.example/sr/sub/demo/download-token",
      },
    });
  });
});
