import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { decode, encode } from "dns-packet";
import { afterEach, describe, it, expect, vi } from "vitest";
import { handleApi } from "../src/routes/api.ts";
import { handleProvider } from "../src/routes/provider.ts";
import { handleShadowrocket } from "../src/routes/shadowrocket.ts";
import { updateProvider } from "../src/services/updater.ts";
import { buildUnifiedExport } from "../src/services/unified-export.ts";
import {
  readStoredLatestPointer,
  saveWebDAVConfig,
  derivedVersionPrefix,
  deleteProviderPointer,
  sha256Hex,
} from "../src/services/storage.ts";
import type { Env } from "../src/types.ts";
import { fixture } from "./shadowrocket-fixture.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function flower(pw: string) {
  return (
    "proxies:\n  - {name: HK, type: trojan, port: 443, server: a.example, password: " +
    pw +
    "}\n"
  );
}
function imm(pw: string) {
  return (
    "proxies:\n  - {name: HK, type: anytls, port: 443, server: b.example, password: " +
    pw +
    "}\n  - {name: JP, type: trojan, port: 443, server: b.example, password: " +
    pw +
    "}\ndns: {nameserver: [https://dns.example/dns-query]}\n"
  );
}
const main = `proxy-providers:
  Flower:
    type: http
    url: https://vault.example/provider/flower/download-token
  ImmTelecom:
    type: http
    url: https://vault.example/provider/imm/download-token
rules: [MATCH,DIRECT]
`;
async function upload(env: Env, slug: string, source: string) {
  return updateProvider(
    env.SUBSCRIPTION_BUCKET,
    slug,
    { body: new Response(source).body! },
    slug,
    env,
  );
}
async function uploadWithMode(
  env: Env,
  slug: string,
  source: string,
  mode: string,
) {
  const path = "/api/providers/" + slug + "/upload";
  return (await handleApi(
    new Request("https://vault.example" + path, {
      method: "POST",
      body: source,
      headers: {
        Authorization: "Bearer " + env.ADMIN_TOKEN,
        "X-Vault-Name": slug,
        "X-Vault-Dns-Mode": mode,
      },
    }),
    env,
    path,
  ))!;
}
function get(
  env: Env,
  kind: "provider" | "sr/sub",
  etag?: string,
  method = "GET",
) {
  const req = new Request(
    "https://vault.example/" + kind + "/main/" + env.DOWNLOAD_TOKEN,
    { method, headers: etag ? { "If-None-Match": etag } : {} },
  );
  return (kind === "provider" ? handleProvider : handleShadowrocket)(
    req,
    env,
    "main",
  );
}
async function urls(env: Env) {
  const res = await get(env, "sr/sub");
  expect(res.status).toBe(200);
  return atob(await res.text())
    .split("\n")
    .map((s) => new URL(s));
}
async function admin(env: Env, path: string, method = "POST", data?: unknown) {
  const zip = data instanceof ArrayBuffer;
  const req = new Request("https://vault.example" + path, {
    method,
    headers: {
      Authorization: "Bearer " + env.ADMIN_TOKEN,
      "Content-Type": zip ? "application/zip" : "application/json",
    },
    body: zip ? data : JSON.stringify(data),
  });
  return (await handleApi(req, env, path))!;
}
async function status(env: Env) {
  const res = await admin(env, "/api/providers", "GET");
  return (
    (await res.json()) as {
      data: { slug: string; nodeCount: number; delivery: unknown }[];
    }
  ).data.find((p) => p.slug === "main")!;
}
async function setup() {
  const { store, env } = fixture();
  const answer = { ip: "8.8.8.8", ttl: 90 };
  const fetch = vi.fn(async (_: URL, init: RequestInit) => {
    if (!answer.ip) return new Response(null, { status: 503 });
    const { questions } = decode(Buffer.from(init.body as Uint8Array));
    return new Response(
      new Uint8Array(
        encode({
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
        }),
      ),
      { headers: { "Content-Type": "application/dns-message" } },
    );
  });
  vi.stubGlobal("fetch", fetch);
  const first = await upload(env, "flower", flower("f1"));
  await upload(env, "imm", imm("i1"));
  const parent = await upload(env, "main", main);
  expect(parent.shadowrocketSync).toMatchObject({
    status: "ready",
    exportedCount: 3,
  });
  const pinned = await readStoredLatestPointer(store.bucket, "main");
  const prefix = derivedVersionPrefix("main", parent.meta.versionId);
  return { store, env, answer, fetch, pinned, first, prefix };
}

describe("main live delivery", () => {
  it("returns partial for a healthy child when another required dependency fails", async () => {
    const { env, answer } = await setup();
    answer.ip = "";
    expect((await admin(env, "/api/providers/imm/refresh-dns")).status).toBe(
      503,
    );
    const response = await admin(env, "/api/providers/flower/refresh-dns");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        outcome: "partial",
        child: { status: "ready" },
        main: { status: "failed", code: "DNS_NOT_READY" },
        diagnostics: { kind: "network", totalDomains: 1, failedDomains: 1 },
      },
    });
    expect((await status(env)).delivery).toMatchObject({
      status: "failed",
      diagnostics: { kind: "network", lastResolvedAt: expect.any(String) },
    });
    expect((await get(env, "sr/sub")).status).toBe(503);
    expect((await get(env, "provider")).status).toBe(200);
    answer.ip = "1.0.0.1";
    expect(
      await (await admin(env, "/api/providers/main/refresh-dns")).json(),
    ).toMatchObject({
      data: {
        outcome: "ok",
        child: null,
        main: { status: "ready" },
        diagnostics: null,
      },
    });
  });

  it("pins each custom child policy, cascades mode-only changes and refreshes every required child", async () => {
    const { env, store, answer, fetch } = await setup();
    const yaml = imm("custompw").replaceAll("b.example", "other.example");
    await upload(env, "custom", yaml);
    const parent = await upload(
      env,
      "main",
      main.replace("/provider/flower/", "/provider/custom/"),
    );
    expect((await urls(env))[0]?.hostname).toBe("other.example");
    expect((await uploadWithMode(env, "custom", yaml, "invalid")).status).toBe(
      400,
    );
    const response = await uploadWithMode(env, "custom", yaml, "required");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { isNew: false, shadowrocketSync: { status: "ready" } },
    });
    expect((await urls(env))[0]?.hostname).toBe("8.8.8.8");
    expect((await urls(env))[0]?.searchParams.get("sni")).toBe("other.example");
    answer.ip = "1.1.1.1";
    fetch.mockClear();
    expect((await admin(env, "/api/providers/main/refresh-dns")).status).toBe(
      200,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await urls(env)).map((u) => u.hostname)).toEqual(
      Array(4).fill("1.1.1.1"),
    );
    expect((await uploadWithMode(env, "custom", yaml, "off")).status).toBe(200);
    expect((await urls(env))[0]?.hostname).toBe("other.example");
    expect(
      (await readStoredLatestPointer(store.bucket, "main"))!.pointer.versionId,
    ).toBe(parent.meta.versionId);
  });

  it("expands inline main hosts for Clash without overriding other sources and resolves inline DNS for SR", async () => {
    const { env } = await setup();
    const yaml =
      flower("inline")
        .replace("name: HK", "name: Inline")
        .replace("a.example", "inline.example") +
      "hosts: {inline.example: edge.example, a.example: do-not-override.example}\ndns: {nameserver: [https://dns.example/dns-query]}\n" +
      main;
    expect((await uploadWithMode(env, "main", yaml, "required")).status).toBe(
      200,
    );
    const provider = await (await get(env, "provider")).text();
    expect(provider).toContain("edge.example");
    expect(provider).toContain("a.example");
    expect(provider).not.toContain("do-not-override.example");
    const links = await urls(env);
    expect(links[0]?.hostname).toBe("8.8.8.8");
    expect(links[0]?.searchParams.get("sni")).toBe("inline.example");
  });

  it("keeps the verified Phase 2 Provider available while a DNS refresh upgrades both SR manifests", async () => {
    const { env, store, prefix, pinned, fetch } = await setup();
    const immPointer = await readStoredLatestPointer(store.bucket, "imm");
    const childPrefix = derivedVersionPrefix(
      "imm",
      immPointer!.pointer.versionId,
    );
    const tag = (await get(env, "provider")).headers.get("etag")!;
    for (const [path, rendererVersion] of [
      [prefix, "aggregate-1"],
      [childPrefix, "sr-1"],
    ] as const) {
      const key = path + "current.json";
      const manifest = await (await store.get(key))!.json();
      expect(manifest.rendererVersion).toBe("sr-3");
      const inputFingerprint = await sha256Hex(
        JSON.stringify([
          manifest.baseMetaSha256,
          rendererVersion,
          manifest.policyVersion,
        ]),
      );
      await store.put(
        key,
        JSON.stringify({ ...manifest, rendererVersion, inputFingerprint }),
      );
    }
    const put = vi.spyOn(store, "put");
    expect((await get(env, "provider", tag)).status).toBe(304);
    expect((await get(env, "sr/sub")).status).toBe(503);
    expect(put).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await admin(env, "/api/providers/main/refresh-dns")).status).toBe(
      200,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const path of [prefix, childPrefix])
      expect(
        (await (await store.get(path + "current.json"))!.json())
          .rendererVersion,
      ).toBe("sr-3");
    expect(await urls(env)).toHaveLength(3);
    expect(await readStoredLatestPointer(store.bucket, "main")).toEqual(pinned);
    expect(await readStoredLatestPointer(store.bucket, "imm")).toEqual(
      immPointer,
    );
  });
  it("reports safe skip reasons for both leaf and aggregate without resolving unsupported transports", async () => {
    const { env, fetch } = await setup();
    await upload(
      env,
      "imm",
      `proxies:
  - {name: TLS, type: http, tls: true, server: tls.example, port: 8443}
  - {name: V4, type: tuic, token: secret-tuic, server: legacy.example, port: 80}
  - {name: Hops, type: hysteria2, password: secret-hop, server: hops.example, ports: '9000-9100'}
dns: {nameserver: [https://dns.example/dns-query]}
`,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    const links = await urls(env);
    expect(links).toHaveLength(2);
    expect(links[1]!.protocol).toBe("https:");
    expect(links[1]!.hostname).toBe("8.8.8.8");
    expect(links[1]!.searchParams.get("sni")).toBe("tls.example");
    const list = await admin(env, "/api/providers", "GET");
    const { data } = (await list.json()) as {
      data: Array<{ slug: string; delivery: unknown }>;
    };
    for (const slug of ["main", "imm"]) {
      const delivery = data.find((p) => p.slug === slug)!.delivery;
      expect(delivery).toMatchObject({
        exportedCount: slug === "main" ? 2 : 1,
        skippedCount: 2,
        skippedReasons: { unsupported_tuic_v4: 1, unsupported_port_hopping: 1 },
      });
      expect(JSON.stringify(delivery)).not.toMatch(/secret-|\.example/);
    }
  });
  it("cascades both airports and DNS-only changes without changing historical nodeCount or version", async () => {
    const { store, env, answer, fetch, pinned } = await setup();
    const before = await status(env);
    const old = await get(env, "provider");
    const oldTag = old.headers.get("etag")!;
    expect(oldTag).toBe('"' + (await sha256Hex(await old.text())) + '"');
    expect((await urls(env)).map((u) => decodeURIComponent(u.hash))).toEqual([
      "#HK",
      "#HK [imm]",
      "#JP",
    ]);
    await upload(
      env,
      "flower",
      flower("f2") +
        "  - {name: UK, type: trojan, server: c.example, port: 443, password: uk}\n",
    );
    const clash = await get(env, "provider", oldTag);
    expect(clash.status).toBe(200);
    expect(await clash.text()).toContain("f2");
    await upload(env, "imm", imm("i2"));
    expect(await (await get(env, "provider")).text()).toContain("i2");
    expect((await urls(env)).map((u) => u.username)).toEqual([
      "f2",
      "uk",
      "i2",
      "i2",
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    answer.ip = "1.1.1.1";
    answer.ttl = 0;
    expect((await admin(env, "/api/providers/imm/refresh-dns")).status).toBe(
      200,
    );
    expect((await urls(env))[2]!.hostname).toBe("1.1.1.1");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await status(env)).toMatchObject({
      nodeCount: before.nodeCount,
      delivery: {
        status: "ready",
        providerNodeCount: 3,
        exportedCount: 4,
        skippedCount: 0,
        updatedAt: expect.any(String),
      },
    });
    expect(await readStoredLatestPointer(store.bucket, "main")).toEqual(pinned);
  });
  it("withholds the whole SR snapshot when required DNS fails, then heals on an identical upload", async () => {
    const { env, answer } = await setup();
    answer.ip = "";
    expect((await admin(env, "/api/providers/imm/refresh-dns")).status).toBe(
      503,
    );
    expect((await get(env, "sr/sub")).status).toBe(503);
    await upload(env, "imm", imm("changed"));
    expect((await get(env, "sr/sub")).status).toBe(503);
    expect(await (await get(env, "provider")).text()).toContain("changed");
    expect((await status(env)).delivery).toMatchObject({ status: "failed" });
    answer.ip = "1.0.0.1";
    expect((await upload(env, "imm", imm("changed"))).isNew).toBe(false);
    expect((await urls(env))[1]?.hostname).toBe("1.0.0.1");
  });
  it("rolls back child and main independently, invalidates a removed dependency", async () => {
    const { env, store, first, pinned } = await setup();
    await upload(env, "flower", flower("f2"));
    expect(
      (
        await admin(env, "/api/providers/flower/rollback", "POST", {
          versionId: first.meta.versionId,
        })
      ).status,
    ).toBe(200);
    expect((await urls(env))[0]?.username).toBe("f1");
    expect(await readStoredLatestPointer(store.bucket, "main")).toEqual(pinned);
    await upload(env, "main", flower("standalone"));
    await upload(env, "flower", flower("newest"));
    expect(
      (
        await admin(env, "/api/providers/main/rollback", "POST", {
          versionId: pinned!.pointer.versionId,
        })
      ).status,
    ).toBe(200);
    expect((await urls(env))[0]?.username).toBe("newest");
    expect((await admin(env, "/api/providers/flower", "DELETE")).status).toBe(
      200,
    );
    expect((await get(env, "provider")).status).toBe(503);
    expect((await get(env, "sr/sub")).status).toBe(503);
    expect((await status(env)).delivery).toMatchObject({ status: "failed" });
  });
  it.each(["flower", "imm"])(
    "converges when %s wins the first main CAS after both writers have checked their inputs",
    async (winner) => {
      const { env, store, prefix, pinned } = await setup();
      let enter!: () => void, release!: () => void;
      const blocked = new Promise<void>((r) => (enter = r)),
        gate = new Promise<void>((r) => (release = r));
      const put = store.put.bind(store);
      let both!: () => void;
      const competing = new Promise<void>((r) => (both = r));
      let writes = 0;
      vi.spyOn(store, "put").mockImplementation(async (key, value, opts) => {
        if (key === prefix + "current.json") {
          writes++;
          if (writes === 1) {
            enter();
            await gate;
          } else if (writes === 2 && winner === "flower") {
            release();
            await competing;
          }
        }
        return put(key, value, opts);
      });
      const slow = upload(env, "flower", flower("f2"));
      await blocked;
      try {
        const second = upload(env, "imm", imm("i2"));
        if (winner === "flower") {
          await slow;
          both();
        }
        await second;
      } finally {
        release();
      }
      await slow;
      expect((await urls(env)).map((u) => u.username)).toEqual([
        "f2",
        "i2",
        "i2",
      ]);
      expect(await readStoredLatestPointer(store.bucket, "main")).toEqual(
        pinned,
      );
    },
  );
  it.each(["provider", "sr/sub"] as const)(
    "rechecks child identity during %s body reads",
    async (kind) => {
      const { store, env, prefix } = await setup();
      const tag = (await get(env, kind)).headers.get("etag")!;
      const original = store.get.bind(store);
      vi.spyOn(store, "get").mockImplementation(async (key) => {
        const obj = await original(key);
        if (key.startsWith(prefix + "bodies/"))
          await deleteProviderPointer(store.bucket, "flower");
        return obj;
      });
      expect((await get(env, kind, tag)).status).toBe(503);
    },
  );
  it("validates published bodies and child identities before conditional GET or HEAD", async () => {
    const { env, store, prefix } = await setup();
    const writes = vi.spyOn(store, "put");
    for (const kind of ["provider", "sr/sub"] as const) {
      const res = await get(env, kind);
      const etag = res.headers.get("etag")!;
      expect((await get(env, kind, etag)).status).toBe(304);
      const head = await get(env, kind, undefined, "HEAD");
      expect(head.headers.get("etag")).toBe(etag);
      expect(await head.text()).toBe("");
      const key =
        prefix +
        "bodies/" +
        etag.slice(1, -1) +
        (kind === "provider" ? ".yaml" : ".txt");
      const original = store.values.get(key)!;
      store.values.set(key, new Uint8Array(original.length));
      expect((await get(env, kind, etag)).status).toBe(500);
      expect((await get(env, kind, etag, "HEAD")).status).toBe(500);
      store.values.set(key, original);
    }
    await deleteProviderPointer(store.bucket, "imm");
    for (const kind of ["provider", "sr/sub"] as const) {
      expect((await get(env, kind)).status).toBe(503);
      expect((await get(env, kind, undefined, "HEAD")).status).toBe(503);
    }
    expect(writes).not.toHaveBeenCalled();
  });
  it("restores the aggregate from a Worker ZIP with a historical dependency pin", async () => {
    const { env, store } = await setup();
    await upload(env, "flower", flower("newer"));
    const zip = await buildUnifiedExport(store.bucket, env);
    const bytes = await new Response(zip.stream).arrayBuffer();
    await store.delete(
      [...store.values.keys()].filter((k) => k.startsWith("vault/derived/")),
    );
    expect((await get(env, "provider")).status).toBe(503);
    const res = await admin(env, "/api/unified-import", "POST", bytes);
    expect(res.status, await res.text()).toBe(200);
    expect((await urls(env))[0]?.username).toBe("newer");
    expect(await (await get(env, "provider")).text()).toContain("newer");
  });
  it("rebuilds an existing main after a real SlClash WebDAV restore", async () => {
    const { env, store } = fixture();
    env.DOWNLOAD_TOKEN = "fixed-token";
    env.INSTANCE_SECRET = "test-webdav-instance-secret-0123456789";
    await saveWebDAVConfig(
      store.bucket,
      {
        url: "https://dav.example/dav",
        username: "test",
        password: "test",
        remotePath: "/clash-verge-rev-backup/worker-backup.zip",
      },
      env.INSTANCE_SECRET,
    );
    const fileName = "O-android-backup-20260101200000.zip";
    const bytes = new Uint8Array(
      readFileSync("test/fixtures/slclash-client-policy-v1.zip"),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(bytes)),
    );
    const pull = () => admin(env, "/api/webdav/pull", "POST", { fileName });
    expect((await pull()).status).toBe(200);
    const parent = await upload(
      env,
      "main",
      flower("inline") +
        "proxy-providers:\n  Worker: {type: http, url: https://vault.example/provider/worker-0/fixed-token}\n",
    );
    await store.delete(
      derivedVersionPrefix("main", parent.meta.versionId) + "current.json",
    );
    expect((await get(env, "sr/sub")).status).toBe(503);
    expect((await pull()).status).toBe(200);
    expect((await urls(env))[0]?.username).toBe("inline");
  });
});

it("restores a removed child and refuses a stale restore over an active subscription", async () => {
  const { env, first } = await setup();
  const path = "/api/providers/flower";
  expect(await (await admin(env, path, "DELETE")).json()).toMatchObject({
    ok: true,
    data: { aggregateFailed: true },
  });
  expect((await status(env)).delivery).toMatchObject({
    status: "failed",
    code: "MISSING_DEPENDENCY",
  });
  const archive = async () =>
    (await admin(env, "/api/history/removed", "GET")).json();
  expect(await archive()).toMatchObject({
    ok: true,
    data: [{ slug: "flower", versions: [{ versionId: first.meta.versionId }] }],
  });
  const restore = () =>
    admin(env, path + "/rollback", "POST", {
      versionId: first.meta.versionId,
      restoreRemoved: true,
    });
  expect((await restore()).status).toBe(200);
  expect(await archive()).toEqual({ ok: true, data: [] });
  expect((await urls(env))[0]?.username).toBe("f1");
  await upload(env, "flower", flower("new"));
  expect((await restore()).ok).toBe(false);
  expect((await urls(env))[0]?.username).toBe("new");
});

it("records partial publication when the child is ready but main cannot rebuild", async () => {
  const { env } = await setup();
  expect((await admin(env, "/api/providers/imm", "DELETE")).status).toBe(200);
  const res = await uploadWithMode(env, "flower", flower("new"), "off");
  expect(await res.json()).toMatchObject({
    ok: true,
    data: { aggregateFailed: true, shadowrocketSync: { status: "ready" } },
  });
  const log = await admin(env, "/api/activity", "GET");
  expect(await log.json()).toMatchObject({
    data: expect.arrayContaining([
      expect.objectContaining({
        slug: "flower",
        state: "partial",
        aggregateFailed: true,
      }),
    ]),
  });
});
