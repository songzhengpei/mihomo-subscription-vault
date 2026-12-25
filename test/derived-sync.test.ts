import { Buffer } from "node:buffer";
import { decode, encode } from "dns-packet";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberDoh } from "../src/services/doh-index.ts";
import { handleApi } from "../src/routes/api.ts";
import { handleShadowrocket } from "../src/routes/shadowrocket.ts";
import type { Env } from "../src/types.ts";
import { updateProvider } from "../src/services/updater.ts";
import { syncShadowrocket } from "../src/services/derived-sync.ts";
import { buildUnifiedExport } from "../src/services/unified-export.ts";
import {
  derivedVersionPrefix,
  deleteProviderPointer,
  getProviderSourceSettings,
  getVersionKeys,
  getVersionYaml,
  readStoredLatestPointer,
  saveSourceUrl,
  publishProviderVersion,
} from "../src/services/storage.ts";
import { fixture } from "./shadowrocket-fixture.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const source = `proxies:
  - {name: HK, type: anytls, server: node.example, password: oldpw, port: 443}
  - {name: JP, type: trojan, server: node.example, password: 0, port: 443, sni: tls.example}
  - {name: D, type: ss, server: node.example, port: 443, cipher: aes-128-gcm, password: test}
  - {name: v4, type: tuic, server: node.example, port: 443, token: obsolete}
hosts: {node.example: edge.example}
dns:
  nameserver: [https://dns.example/dns-query]
`;
function upload(env: Env, yaml = source, slug = "imm") {
  return updateProvider(
    env.SUBSCRIPTION_BUCKET,
    slug,
    { body: new Response(yaml).body! },
    slug,
    env,
  );
}
function download(env: Env, slug = "imm") {
  return handleShadowrocket(
    new Request(
      "https://vault.example/sr/sub/" + slug + "/" + env.DOWNLOAD_TOKEN,
    ),
    env,
    slug,
  );
}
async function uris(env: Env, slug = "imm") {
  const res = await download(env, slug);
  expect(res.status).toBe(200);
  return atob(await res.text())
    .split("\n")
    .map((s) => new URL(s));
}
async function admin(env: Env, action: string, body?: unknown) {
  const path = "/api/providers/imm/" + action;
  return (await handleApi(
    new Request("https://vault.example" + path, {
      method: "POST",
      headers: { Authorization: "Bearer " + env.ADMIN_TOKEN },
      body: JSON.stringify(body),
    }),
    env,
    path,
  ))!;
}
function dns() {
  const answer = { ip: "8.8.8.8", ttl: 60 };
  const fetch = vi.fn(async (input: URL, init: RequestInit) => {
    if (
      input.href !== "https://dns.example/dns-query" ||
      init.method !== "POST" ||
      !answer.ip
    )
      return new Response(null, { status: 503 });
    const { questions } = decode(Buffer.from(init.body as Uint8Array));
    const payload = encode({
      id: 0,
      type: "response",
      questions,
      answers: [
        {
          type: "A",
          name: questions![0]!.name,
          data: answer.ip,
          ttl: answer.ttl,
        },
      ],
    });
    return new Response(new Uint8Array(payload), {
      headers: { "Content-Type": "application/dns-message" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return { answer, fetch };
}

describe("single subscription derived lifecycle", () => {
  it("rejects in-flight DNS results after switching off on the same base", async () => {
    const { env, store } = fixture();
    dns();
    const { meta } = await upload(env);
    const key = derivedVersionPrefix("imm", meta.versionId) + "current.json";
    const baseline = await store.head(key);
    const result = await syncShadowrocket(store.bucket, "imm", {
      force: true,
      resolver: {
        resolveA: async ({ domain }) => {
          await saveSourceUrl(
            store.bucket,
            "imm",
            undefined,
            undefined,
            undefined,
            "off",
          );
          return {
            domain,
            ip: "1.1.1.1",
            resolvedAt: new Date().toISOString(),
            ttl: 120,
            endpointHash: "a".repeat(64),
          };
        },
      },
    });
    expect(result).toEqual({ status: "failed", code: "CONFLICT" });
    expect((await store.head(key))?.etag).toBe(baseline!.etag);
    expect((await uris(env))[0]?.hostname).toBe("edge.example");
  });

  it("persists only safe diagnostics across failed refreshes and clears them after recovery", async () => {
    const { env, store } = fixture();
    const { answer } = dns();
    const { meta } = await upload(
      env,
      source.replace(
        "server: node.example, password: 0",
        "server: second.example, password: 0",
      ),
    );
    const key = derivedVersionPrefix("imm", meta.versionId) + "current.json";
    const { lastResolvedAt } = await (await store.get(key))!.json();
    expect(lastResolvedAt).toEqual(expect.any(String));
    answer.ip = "10.1.2.3";
    const diagnostics = {
      kind: "no_public_ipv4",
      totalDomains: 2,
      failedDomains: 2,
      suspectStaleUpstream: true,
      upstreamUpdatedAt: meta.createdAt,
      lastResolvedAt,
    };
    for (let i = 0; i < 2; i++) {
      const response = await admin(env, "refresh-dns");
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toMatchObject({
        ok: false,
        data: {
          outcome: "failed",
          child: { status: "failed" },
          main: null,
          diagnostics,
        },
      });
      expect(JSON.stringify(body)).not.toMatch(
        /example|10\.1\.2\.3|https?:|oldpw|token/i,
      );
      expect(await (await store.get(key))!.json()).toMatchObject({
        failed: true,
        diagnostics,
      });
      expect((await download(env)).status).toBe(503);
    }
    answer.ip = "1.1.1.1";
    expect(await (await admin(env, "refresh-dns")).json()).toMatchObject({
      ok: true,
      data: {
        outcome: "ok",
        child: { status: "ready" },
        main: null,
        diagnostics: null,
      },
    });
    expect(await (await store.get(key))!.json()).not.toHaveProperty(
      "diagnostics",
    );
    expect((await uris(env))[0]?.hostname).toBe("1.1.1.1");
  });

  it("accepts an explicit off on URL update and preserves that override on an ordinary upload", async () => {
    const { env } = fixture();
    const fetch = vi.fn(async () => new Response(source));
    vi.stubGlobal("fetch", fetch);
    const update = {
      name: "imm",
      sourceUrl: "https://source.example/config.yaml",
    };
    expect(
      (await admin(env, "update", { ...update, dnsMode: "automatic" })).status,
    ).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(
      (await admin(env, "update", { ...update, dnsMode: "off" })).status,
    ).toBe(200);
    expect((await uris(env))[0]?.hostname).toBe("edge.example");
    await upload(env);
    expect((await admin(env, "refresh-dns")).status).toBe(200);
    expect((await uris(env))[0]?.hostname).toBe("edge.example");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses one query for managed Imm and SR, preserving both TLS identities", async () => {
    const { env, store } = fixture();
    await publishManagedMain(store);
    const { fetch } = dns();
    const result = await upload(env);
    expect(result.mainConfigSync).toEqual({ status: "updated" });
    expect(result.shadowrocketSync).toEqual({
      status: "ready",
      exportedCount: 3,
      skippedCount: 1,
    });
    const links = await uris(env);
    expect(links.map((l) => [l.hostname, l.searchParams.get("sni")])).toEqual([
      ["8.8.8.8", "node.example"],
      ["8.8.8.8", "tls.example"],
      ["8.8.8.8", null],
    ]);
    expect(links[1]?.username).toBe("0");
    expect(links[2]?.protocol).toBe("ss:");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      await getVersionYaml(store.bucket, "imm", result.meta.versionId),
    ).toContain("edge.example");
    expect(
      [...store.values.keys()].some((k) =>
        k.startsWith("vault/derived/v1/main/"),
      ),
    ).toBe(true);
    expect((await uris(env, "main")).map((l) => l.href)).toEqual(
      links.map((l) => l.href),
    );
  });
  it("respects the DNS TTL on repeats and forces a refresh without modifying any source object", async () => {
    const { env, store } = fixture();
    const { answer, fetch } = dns();
    const first = await upload(env);
    const before = await readStoredLatestPointer(store.bucket, "imm");
    const etag = (await download(env)).headers.get("ETag");
    expect((await upload(env)).isNew).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    const writes = vi.spyOn(store, "put");
    answer.ip = "1.1.1.1";
    expect((await admin(env, "refresh-dns")).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await uris(env))[0]?.hostname).toBe("1.1.1.1");
    expect((await download(env)).headers.get("ETag")).not.toBe(etag);
    expect(await readStoredLatestPointer(store.bucket, "imm")).toEqual(before);
    const prefix = derivedVersionPrefix("imm", first.meta.versionId);
    expect(writes.mock.calls.every(([k]) => k.startsWith(prefix))).toBe(true);
    for (const [key, bytes] of store.values)
      if (key.startsWith(prefix + "dns/"))
        expect(new TextDecoder().decode(bytes)).not.toContain("dns.example");
  });
  it("serves zero and expired TTL snapshots but re-queries DNS on the next build", async () => {
    const { env } = fixture();
    const clock = vi.spyOn(Date, "now");
    const { answer, fetch } = dns();
    answer.ttl = 0;
    expect((await upload(env)).shadowrocketSync).toMatchObject({
      status: "ready",
    });
    expect((await uris(env))[0]?.hostname).toBe("8.8.8.8");
    answer.ip = "1.1.1.1";
    answer.ttl = 60;
    await upload(env);
    expect((await uris(env))[0]?.hostname).toBe("1.1.1.1");
    clock.mockReturnValue(Date.now() + 61000);
    expect((await download(env)).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    await upload(env);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("allows all 24 required queries on publication and admin refresh", async () => {
    const { env } = fixture();
    const { fetch } = dns();
    const yaml = [
      "proxies:",
      ...Array.from(
        { length: 24 },
        (_, i) =>
          "  - {name: n" +
          i +
          ", type: anytls, server: n" +
          i +
          ".example, port: 443, password: pw}",
      ),
      "dns:",
      "  proxy-server-nameserver: [223.5.5.5]",
      "  nameserver: [https://dns.example/dns-query]",
    ].join("\n");
    expect((await upload(env, yaml)).shadowrocketSync).toMatchObject({
      exportedCount: 24,
    });
    expect(fetch).toHaveBeenCalledTimes(24);
    expect((await admin(env, "refresh-dns")).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(48);
  });
  it("never returns a previous password after a failed new version, and heals on repeat", async () => {
    const { env, store } = fixture();
    const { answer } = dns();
    const a = await upload(env);
    answer.ip = "";
    const b = await upload(env, source.replace("oldpw", "newpw"));
    expect(b.meta.versionId).not.toBe(a.meta.versionId);
    expect(b.shadowrocketSync).toMatchObject({
      status: "failed",
      code: "DNS_NOT_READY",
      reason: "专用 DNS 未返回可用的 IPv4 地址",
    });
    const res = await download(env);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("oldpw");
    answer.ip = "1.1.1.1";
    const same = await upload(env, source.replace("oldpw", "newpw"));
    expect(same.isNew).toBe(false);
    expect((await uris(env))[0]?.username).toBe("newpw");
    await store.delete(
      derivedVersionPrefix("imm", a.meta.versionId) + "current.json",
    );
    const rolled = await admin(env, "rollback", {
      versionId: a.meta.versionId,
    });
    expect(rolled.status).toBe(200);
    expect((await uris(env))[0]?.username).toBe("oldpw");
    expect(
      (await readStoredLatestPointer(store.bucket, "imm"))?.pointer.versionId,
    ).toBe(a.meta.versionId);
  });
  it("does not re-resolve ordinary nodes and applies the strict alias list independently of 1.1.0", async () => {
    const { env, store } = fixture();
    const { fetch } = dns();
    const result = await upload(
      env,
      source.replace("edge.example", "[10.0.0.1, edge.example]"),
      "flower",
    );
    expect((await uris(env, "flower"))[0]?.hostname).toBe("edge.example");
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await getVersionYaml(store.bucket, "flower", result.meta.versionId),
    ).toContain("10.0.0.1");
  });
  it("refuses to refresh using a corrupt raw policy", async () => {
    const { env, store } = fixture();
    const { fetch } = dns();
    const first = await upload(env);
    await store.put(
      getVersionKeys("imm", first.meta.versionId).raw,
      source.replace("dns.example", "bad.example"),
    );
    expect((await admin(env, "refresh-dns")).status).toBe(500);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rebuilds from the committed ZIP import without embedding derived files", async () => {
    const { env, store } = fixture();
    dns();
    await upload(env);
    const zip = await buildUnifiedExport(store.bucket, env);
    const bytes = await new Response(zip.stream).arrayBuffer();
    expect(new TextDecoder().decode(bytes)).not.toContain("vault/derived");
    await store.delete(
      [...store.values.keys()].filter((key) =>
        key.startsWith("vault/derived/"),
      ),
    );
    expect((await download(env)).status).toBe(503);
    const path = "/api/unified-import";
    const response = await handleApi(
      new Request("https://vault.example" + path, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.ADMIN_TOKEN,
          "Content-Type": "application/zip",
        },
        body: bytes,
      }),
      env,
      path,
    );
    expect(response?.status).toBe(200);
    expect((await uris(env))[0]?.hostname).toBe("8.8.8.8");
  });
});

function privateFixture() {
  const { env, store } = fixture();
  const upstream = dns().fetch;
  const directFetch = vi.fn().mockRejectedValue(new Error("unexpected direct"));
  vi.stubGlobal("fetch", directFetch);
  const relay = vi.fn(async (path: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    if (path === "http://upstream-relay.internal/fetch")
      return new Response(source, {
        headers: {
          "X-Vault-Relay": "1",
          "X-Vault-Upstream-Host": "source.example",
        },
      });
    const response = await upstream(new URL(data.url), {
      method: init.method,
      body: new Uint8Array(Buffer.from(data.query, "base64")),
    });
    response.headers.set("X-Vault-Relay", "1");
    return response;
  });
  env.UPSTREAM_RELAY = { fetch: relay } as unknown as Fetcher;
  function verify(count = 1) {
    expect(directFetch).not.toHaveBeenCalled();
    const calls = relay.mock.calls.filter(
      ([url]) => url === "http://upstream-relay.internal/doh",
    );
    expect(calls).toHaveLength(count);
    for (const [, init] of calls) {
      const data = JSON.parse(String(init.body));
      expect(init.method).toBe("POST");
      expect(data.url).toBe("https://dns.example/dns-query");
      expect(data.timeoutMs).toBeLessThanOrEqual(4500);
      expect(
        decode(Buffer.from(data.query, "base64")).questions?.[0]?.type,
      ).toBe("A");
    }
  }
  return { store, env, relay, verify, directFetch };
}
const online = {
  name: "imm",
  sourceUrl: "https://source.example/sub",
  fetchMode: "relay",
};
function failSettings(store: ReturnType<typeof fixture>["store"]) {
  const put = store.put.bind(store);
  vi.spyOn(store, "put").mockImplementation(async (key, ...args) => {
    if (key.endsWith("source-url.json")) throw new Error("write failed");
    return put(key, ...args);
  });
}
async function importZip(env: Env, bytes: ArrayBuffer) {
  const path = "/api/unified-import";
  return (await handleApi(
    new Request("https://vault.example" + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.ADMIN_TOKEN,
        "Content-Type": "application/zip",
      },
      body: bytes,
    }),
    env,
    path,
  ))!;
}

describe("private DNS routing", () => {
  it.each([false, true])(
    "T01/T02 preserves relay across uploads, deleted=%s",
    async (deleted) => {
      const { env, store, relay, verify } = privateFixture();
      expect((await admin(env, "update", online)).status).toBe(200);
      expect(relay.mock.calls[0]?.[0]).toBe(
        "http://upstream-relay.internal/fetch",
      );
      expect(JSON.parse(String(relay.mock.calls[0]?.[1].body)).url).toBe(
        online.sourceUrl,
      );
      verify();
      if (deleted) await deleteProviderPointer(store.bucket, "imm");
      relay.mockClear();
      const r = await upload(
        env,
        source.replaceAll("edge.example", "other.example"),
      );
      expect(r.shadowrocketSync?.status).toBe("ready");
      expect(
        await getProviderSourceSettings(store.bucket, "imm"),
      ).toMatchObject({
        fetchMode: "relay",
        sourceUrl: deleted ? "" : online.sourceUrl,
      });
      verify();
    },
  );
  it("T03 blocks both publish sync and later DNS refresh after failed settings", async () => {
    const { env, store, relay, verify } = privateFixture();
    await saveSourceUrl(
      store.bucket,
      "imm",
      online.sourceUrl,
      undefined,
      "auto",
    );
    failSettings(store);
    const revision = (await store.head("providers/imm/source-url.json"))!.etag;
    const r = await admin(env, "update", online);
    expect(await r.json()).toMatchObject({
      data: {
        sourceRevision: revision,
        fetchMode: "auto",
        settingsSaved: false,
        shadowrocketSync: { code: "DNS_NOT_READY" },
      },
    });
    expect(relay).toHaveBeenCalledOnce();
    expect(relay.mock.calls[0]?.[0]).toBe(
      "http://upstream-relay.internal/fetch",
    );
    expect(JSON.parse(String(relay.mock.calls[0]?.[1].body)).url).toBe(
      online.sourceUrl,
    );
    expect((await admin(env, "refresh-dns")).status).toBe(503);
    verify(0);
  });
  it.each(["{", '{"fetchMode":"invalid"}'])(
    "T04 refuses invalid settings %s",
    async (content) => {
      const { env, store, relay, verify } = privateFixture();
      await upload(env);
      verify();
      relay.mockClear();
      await store.put("providers/imm/source-url.json", content);
      expect((await admin(env, "refresh-dns")).status).toBe(503);
      expect(
        (await admin(env, "update", { ...online, fetchMode: "auto" })).ok,
      ).toBe(false);
      expect(relay).not.toHaveBeenCalled();
      verify(0);
    },
  );
  it("T05 routes a new ZIP import through the bound relay", async () => {
    const a = privateFixture();
    await upload(a.env);
    a.verify();
    const bytes = await new Response(
      (await buildUnifiedExport(a.store.bucket, a.env)).stream,
    ).arrayBuffer();
    const b = privateFixture();
    // Worker archives reference the original immutable raw objects. No settings or pointers are restored.
    for (const [key, body] of a.store.values)
      if (key.endsWith("/raw.yaml")) await b.store.put(key, body);
    expect(new TextDecoder().decode(bytes)).not.toContain("vault/routes/");
    const res = await importZip(b.env, bytes);
    expect(await b.store.head("vault/routes/imm.doh.json")).toBeTruthy();
    expect(res.status, await res.text()).toBe(200);
    expect((await uris(b.env))[0]?.hostname).toBe("8.8.8.8");
    b.verify();
  });
  it("T07 forces a fresh lookup", async () => {
    const { env, verify, relay } = privateFixture();
    await upload(env);
    verify();
    relay.mockClear();
    expect((await admin(env, "refresh-dns")).status).toBe(200);
    verify();
  });
  it.each([true, false])(
    "T08/T09 protects inline DNS with explicit dependency=%s",
    async (depends) => {
      const { env, store, verify, relay } = privateFixture();
      await upload(env);
      verify();
      await upload(
        env,
        source.replaceAll("edge.example", "flower.example"),
        "flower",
      );
      await saveSourceUrl(
        store.bucket,
        "flower",
        "",
        undefined,
        "direct",
        "off",
      );
      relay.mockClear();
      const profile =
        source.replaceAll("edge.example", "inline.example") +
        "proxy-providers:\n  Flower: {type: http, url: https://vault.example/provider/flower/download-token}\n" +
        (depends
          ? "  Imm: {type: http, url: https://vault.example/provider/imm/download-token}\n"
          : "") +
        "rules: [MATCH,DIRECT]\n";
      const result = await updateProvider(
        store.bucket,
        "main",
        { body: new Response(profile).body! },
        "main",
        env,
        undefined,
        undefined,
        undefined,
        undefined,
        {},
        "required",
      );
      expect(result.shadowrocketSync?.status).toBe("ready");
      verify();
    },
  );
  it.each([404, 502, "timeout", "offline", "unbound"])(
    "T10/T13 rejects unavailable relay %s",
    async (status) => {
      const { env, store, relay, verify } = privateFixture();
      await saveSourceUrl(store.bucket, "imm", "", undefined, "relay");
      if (status === "unbound") delete env.UPSTREAM_RELAY;
      else if (status === "offline")
        relay.mockRejectedValue(new Error("offline"));
      else
        relay.mockImplementation(
          async () =>
            new Response(
              null,
              typeof status === "number"
                ? { status }
                : {
                    status: 502,
                    headers: { "X-Vault-Relay-Error": "TIMEOUT" },
                  },
            ),
        );
      const result = await upload(env);
      expect(result.shadowrocketSync).toMatchObject({
        status: "failed",
        code: "DNS_NOT_READY",
        diagnostics: { kind: status === "timeout" ? "timeout" : "network" },
      });
      verify(status === "unbound" ? 0 : 1);
    },
  );
  it("T15 fences refresh during the gap between publication and saving relay", async () => {
    const { env, store, verify } = privateFixture();
    await saveSourceUrl(store.bucket, "imm", "", undefined, "auto");
    const put = store.put.bind(store);
    let refreshStatus = 0;
    vi.spyOn(store, "put").mockImplementation(async (key, ...args) => {
      if (key.endsWith("source-url.json"))
        refreshStatus = (await admin(env, "refresh-dns")).status;
      return put(key, ...args);
    });
    expect((await admin(env, "update", online)).status).toBe(200);
    expect(refreshStatus).toBe(503);
    verify();
  });
});

it("T06 blocks just the failed ZIP source including later refreshes", async () => {
  const { parseUnifiedImport, executeUnifiedImport } =
    await import("../src/services/unified-import.ts");
  const { syncImported } = await import("../src/services/derived-sync.ts");
  const { env, store, verify, relay } = privateFixture();
  await upload(env);
  verify();
  const bytes = await new Response(
    (await buildUnifiedExport(store.bucket, env)).stream,
  ).arrayBuffer();
  const plan = await parseUnifiedImport(
    new Uint8Array(bytes),
    env.PUBLIC_BASE_URL!,
  );
  plan.providers[0]!.sourceUrl = online.sourceUrl;
  await saveSourceUrl(store.bucket, "imm", "", undefined, "auto");
  await store.delete(
    [...store.values.keys()].filter((key) => key.startsWith("vault/derived/")),
  );
  relay.mockClear();
  failSettings(store);
  const result = await executeUnifiedImport(store.bucket, plan);
  expect(result.failedSettings).toEqual(["imm"]);
  await syncImported(
    env,
    result.providers,
    result.dependencies,
    result.failedSettings,
  );
  expect((await admin(env, "refresh-dns")).status).toBe(503);
  expect((await download(env)).status).toBe(503);
  verify(0);
});

async function publishManagedMain(store: ReturnType<typeof fixture>["store"]) {
  const main = `airportPrivateDNS: &airportPrivateDNS [https://dns.example/dns-query]
proxy-providers:
  ImmTelecom:
    url: https://vault.example/provider/imm/download-token
dns:
  proxy-server-nameserver-policy: {}
  nameserver-policy: {}
  fake-ip-filter: []
hosts: {}
rules: [MATCH,DIRECT]
`;
  await publishProviderVersion(store.bucket, {
    providerSlug: "main",
    subscriptionId: "main",
    uid: "R11223344",
    generatorVersion: "1",
    nodeCount: 0,
    rawContent: main,
    providerYaml: "proxies: []",
    profileYaml: main,
    distribution: { providerName: "main", sourceHost: "manual" },
  });
}
it("deduplicates managed and SR requests under the same relay policy", async () => {
  const { env, store, verify } = privateFixture();
  await publishManagedMain(store);
  const result = await upload(env);
  expect(result.mainConfigSync).toEqual({ status: "updated" });
  expect(result.shadowrocketSync?.status).toBe("ready");
  expect((await uris(env, "main"))[0]?.hostname).toBe("8.8.8.8");
  verify();
});
it("rejects implicit network resolution when no task resolver was supplied", async () => {
  const { env, store, relay, verify } = privateFixture();
  const uploaded = await upload(env);
  verify();
  relay.mockClear();
  await store.delete(
    [...store.values.keys()].filter((key) =>
      key.startsWith(derivedVersionPrefix("imm", uploaded.meta.versionId)),
    ),
  );
  expect(
    await syncShadowrocket(store.bucket, "imm", { force: true }),
  ).toMatchObject({ status: "failed", code: "DNS_NOT_READY" });
  verify(0);
});

it("T08 keeps direct and relay children isolated during a forced main refresh", async () => {
  const { env, store, relay, verify, directFetch } = privateFixture();
  await upload(env);
  verify();
  await upload(env, source.replace("dns.example", "other.example"), "flower");
  await saveSourceUrl(
    store.bucket,
    "flower",
    "",
    undefined,
    "direct",
    "required",
  );
  const localReply = dns().fetch;
  const allowedDirect = vi.fn(async (url: URL, init: RequestInit) => {
    if (url.href !== "https://other.example/dns-query")
      return directFetch(url, init);
    return localReply(new URL("https://dns.example/dns-query"), init);
  });
  vi.stubGlobal("fetch", allowedDirect);
  const main =
    "proxy-providers:\n  Flower: {type: http, url: https://vault.example/provider/flower/download-token}\n  Imm: {type: http, url: https://vault.example/provider/imm/download-token}\nrules: [MATCH,DIRECT]\n";
  expect((await upload(env, main, "main")).shadowrocketSync?.status).toBe(
    "ready",
  );
  relay.mockClear();
  allowedDirect.mockClear();
  const { syncAfterChange } = await import("../src/services/derived-sync.ts");
  expect(
    (await syncAfterChange(env, { slug: "main", force: true })).status,
  ).toBe("ready");
  expect(allowedDirect).toHaveBeenCalledOnce();
  expect(allowedDirect.mock.calls[0]?.[0].hostname).toBe("other.example");
  verify();
});

it.each(["direct", "browser"] as const)(
  "does not forward copied private DoH through main's %s exit",
  async (mode) => {
    const { store, env, verify, relay } = privateFixture();
    await upload(env);
    relay.mockClear();
    await saveSourceUrl(store.bucket, "main", "", undefined, mode, "required");
    await upload(env, source + "rules: [MATCH,DIRECT]\n", "main");
    verify(0);
    expect((await download(env, "main")).status).toBe(503);
  },
);

it.each(["deleted", "rotated"])(
  "protects retained private DNS after the child is %s",
  async (state) => {
    const { store, env, verify, relay } = privateFixture();
    await upload(env);
    if (state === "deleted") await deleteProviderPointer(store.bucket, "imm");
    else await upload(env, source.replace("dns.example", "rotated.example"));
    relay.mockClear();
    await saveSourceUrl(
      store.bucket,
      "main",
      "",
      undefined,
      "auto",
      "required",
    );
    const profile =
      source.replaceAll("edge.example", "inline.example") +
      "rules: [MATCH,DIRECT]\n";
    expect((await upload(env, profile, "main")).shadowrocketSync?.status).toBe(
      "ready",
    );
    verify();
  },
);

it("distinguishes a committed ZIP from its failed delivery rebuild", async () => {
  const { env, store, relay, directFetch } = privateFixture();
  await upload(env);
  const bytes = await new Response(
    (await buildUnifiedExport(store.bucket, env)).stream,
  ).arrayBuffer();
  await store.delete(
    [...store.values.keys()].filter((k) => k.startsWith("vault/derived/")),
  );
  relay.mockImplementation(async () => new Response(null, { status: 503 }));
  const res = await importZip(env, bytes);
  expect(await res.json()).toMatchObject({
    ok: true,
    data: { failedDelivery: ["imm"], providers: [{ slug: "imm" }] },
  });
  expect((await download(env)).status).toBe(503);
  expect(directFetch).not.toHaveBeenCalled();
});

it("reports a managed profile write failure when the refreshed nodes are ready", async () => {
  const { env, store } = privateFixture();
  await upload(env);
  await publishManagedMain(store);
  const put = store.put.bind(store);
  vi.spyOn(store, "put").mockImplementation(async (key, ...args) => {
    if (key.startsWith("vault/main-config/managed/profiles/"))
      throw Error("write failed");
    return put(key, ...args);
  });
  const result = await admin(env, "refresh-dns");
  expect(await result.json()).toMatchObject({
    data: { mainConfigFailed: true, outcome: "partial", status: "ready" },
  });
});

const indexKey = "vault/routes/imm.doh.json";
it.each([true, false])(
  "checks only the live source when no index exists (indexed=%s)",
  async (indexed) => {
    const { store, env, relay, verify } = privateFixture();
    const old = await upload(env, source.replace("dns.example", "old.example"));
    const active = await upload(env);
    const key = getVersionKeys("imm", old.meta.versionId).raw;
    await store.put(key, "bad: [");
    await store.put("providers/unrelated/source-url.json", "{");
    if (!indexed) await store.delete(indexKey);
    await saveSourceUrl(
      store.bucket,
      "main",
      "",
      undefined,
      "auto",
      "required",
    );
    const get = vi.spyOn(store, "get");
    const list = vi.spyOn(store, "list");
    relay.mockClear();
    const result = await upload(
      env,
      source.replaceAll("edge.example", "inline.example") +
        "rules: [MATCH,DIRECT]\n",
      "main",
    );
    expect(result.shadowrocketSync?.status).toBe("ready");
    verify();
    expect(
      list.mock.calls.some(([o]) => o?.prefix === "providers/imm/versions/"),
    ).toBe(false);
    const keys = get.mock.calls.map(([k]) => k);
    expect(keys).not.toContain(key);
    expect(keys.filter((k) => k === indexKey)).toHaveLength(1);
    expect(
      keys.filter(
        (k) => k === getVersionKeys("imm", active.meta.versionId).raw,
      ),
    ).toHaveLength(indexed ? 0 : 1);
  },
);

it("keeps the endpoint union through rotation, pruning and rollback without changing source revision", async () => {
  const { env, store } = privateFixture();
  const first = await upload(env);
  const revision = first.sourceRevision;
  const next = await upload(env, source.replace("dns.example", "new.example"));
  expect(next.sourceRevision).toBe(revision);
  const index = async () => (await store.get(indexKey))!.json();
  const data = await index();
  expect(data).toEqual({
    schemaVersion: 1,
    hashes: [
      expect.stringMatching(/^[a-f0-9]{64}$/),
      expect.stringMatching(/^[a-f0-9]{64}$/),
    ],
  });
  await store.delete(indexKey);
  const res = await admin(env, "rollback", { versionId: first.meta.versionId });
  expect(res.ok).toBe(true);
  expect((await index()).hashes).toHaveLength(1);
  await deleteProviderPointer(store.bucket, "imm");
  await store.delete(
    [...store.values.keys()].filter((k) =>
      k.startsWith("providers/imm/versions/"),
    ),
  );
  expect((await index()).hashes).toHaveLength(1);
});

it("fails closed on corrupt protection and surfaces index write failures", async () => {
  const { store, env, relay, directFetch } = privateFixture();
  await upload(env);
  await store.put(indexKey, "{");
  relay.mockClear();
  await saveSourceUrl(store.bucket, "main", "", undefined, "auto", "required");
  const result = await upload(env, source + "rules: [MATCH,DIRECT]\n", "main");
  expect(result.shadowrocketSync?.status).toBe("failed");
  expect(directFetch).not.toHaveBeenCalled();
  expect(relay).not.toHaveBeenCalled();
  await store.delete(indexKey);
  const put = store.put.bind(store);
  vi.spyOn(store, "put").mockImplementation(async (key, ...args) => {
    if (key === indexKey) throw Error("index unavailable");
    return put(key, ...args);
  });
  expect((await upload(env)).settingsSaved).toBe(false);
});

it("only explicit relay can recover a stale pending route and fresh operations remain locked", async () => {
  const { env, store, relay, directFetch } = privateFixture();
  const lock = "vault/routes/imm.state";
  await store.put(lock, "pending:" + crypto.randomUUID());
  const get = store.get.bind(store);
  let age = 0;
  vi.spyOn(store, "get").mockImplementation(async (k) => {
    const obj = await get(k);
    return obj && k === lock
      ? { ...obj, uploaded: new Date(Date.now() - age) }
      : obj;
  });
  const attempt = async (fetchMode?: string) =>
    await (await admin(env, "update", { ...online, fetchMode })).json();
  expect(await attempt("relay")).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("正在更新") },
  });
  age = 121000;
  for (const mode of [undefined, "auto", "direct", "browser"])
    expect(await attempt(mode)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("中断") },
    });
  expect(relay).not.toHaveBeenCalled();
  expect(await attempt("relay")).toMatchObject({
    ok: true,
    data: { settingsSaved: true, fetchMode: "relay" },
  });
  expect(await (await store.get(lock))?.text()).toBe("relay");
  expect(directFetch).not.toHaveBeenCalled();
});

it("returns a usable revision and effective policy after each imm upload and immediate edit", async () => {
  const { store, env, directFetch } = privateFixture();
  let version = "*",
    revision = "";
  for (const action of ["upload", "update", "update"]) {
    const path = "/api/providers/imm/" + action;
    const request = new Request("https://vault.example" + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.ADMIN_TOKEN,
        "X-Vault-Name": "imm",
        "X-Vault-Expected-Version": version,
        "X-Vault-Dns-Mode": "off",
        ...(revision
          ? {
              "X-Vault-Expected-Source": revision,
              "X-Vault-Expected-Mode": "relay",
            }
          : {}),
      },
      body:
        action === "upload"
          ? source
          : JSON.stringify({ ...online, dnsMode: "off" }),
    });
    const res = await handleApi(request, env, path);
    const result = (await res!.json()) as {
      data: { sourceRevision: string; versionId: string };
    };
    expect(result).toMatchObject({
      ok: true,
      data: {
        settingsSaved: true,
        sourceRevision: (await store.head("providers/imm/source-url.json"))!
          .etag,
        fetchMode: "relay",
        fetchMethod: action === "upload" ? "upload" : "relay",
        dnsMode: "off",
      },
    });
    revision = result.data.sourceRevision;
    version = result.data.versionId;
  }
  expect(directFetch).not.toHaveBeenCalled();
});

it("merges concurrent endpoint additions and deduplicates normalized URLs", async () => {
  const { store } = fixture();
  const put = store.put.bind(store);
  let conflict = true;
  vi.spyOn(store, "put").mockImplementation(async (k, ...args) => {
    if (conflict && k === indexKey) {
      conflict = false;
      await rememberDoh(store.bucket, "imm", {
        nameserver: ["https://other.example/dns-query"],
      });
    }
    return put(k, ...args);
  });
  await rememberDoh(store.bucket, "imm", {
    nameserver: [
      "https://dns.example/dns-query",
      "https://DNS.example:443/dns-query#DIRECT",
    ],
  });
  expect((await (await store.get(indexKey))!.json()).hashes).toHaveLength(2);
});
