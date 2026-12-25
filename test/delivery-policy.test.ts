import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { updateProvider } from "../src/services/updater.ts";
import { fixture } from "./shadowrocket-fixture.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settings = "providers/custom/source-url.json";
async function setup() {
  const { env, store } = fixture();
  const fetch = vi.fn().mockRejectedValue(new Error("unexpected DNS query"));
  vi.stubGlobal("fetch", fetch);
  async function upload(slug: string, yaml: string) {
    await updateProvider(
      store.bucket,
      slug,
      { body: new Response(yaml).body! },
      slug,
      env,
    );
  }
  await upload(
    "custom",
    "proxies: [{ name: HK, type: trojan, server: node.example, port: 443, password: test }]\n",
  );
  await upload(
    "main",
    `proxy-providers:
  Airport:
    type: http
    url: https://vault.example/provider/custom/download-token
rules: [MATCH,DIRECT]
`,
  );
  const download = (path: string, method = "GET", etag?: string) =>
    worker.fetch(
      new Request("https://vault.example/" + path + "/download-token", {
        method,
        headers: etag ? { "If-None-Match": etag } : {},
      }),
      env,
      {} as ExecutionContext,
    );
  const enable = () =>
    store.put(settings, JSON.stringify({ dnsMode: "required" }));
  return { store, download, enable, fetch, upload };
}

describe("download consistency while changing DNS policy", () => {
  it.each(["sr/sub/custom", "sr/sub/main", "provider/main"])(
    "rejects an old %s ETag after a child requires DNS, before rebuild",
    async (path) => {
      const { download, enable, fetch, store } = await setup();
      const response = await download(path);
      expect(response.status).toBe(200);
      const etag = response.headers.get("ETag")!;
      expect(etag).toBeTruthy();
      await enable();
      const write = vi.spyOn(store, "put");
      const read = vi.spyOn(store, "get");
      for (const method of ["GET", "HEAD"]) {
        expect((await download(path, method, etag)).status).toBe(503);
      }
      expect(write).not.toHaveBeenCalled();
      expect(read.mock.calls.some(([key]) => key.includes("/bodies/"))).toBe(
        false,
      );
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("checks policy again if it changed while reading an SR body", async () => {
    const { store, download, enable, fetch } = await setup();
    const path = "sr/sub/custom";
    const etag = (await download(path)).headers.get("ETag")!;
    expect(etag).toBeTruthy();
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation(async (key) => {
      const object = await get(key);
      if (key.includes("/bodies/")) await enable();
      return object;
    });
    expect((await download(path, "GET", etag)).status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });
});

it.each(["provider/custom", "config/custom"])(
  "finishes the authorized %s snapshot across pointer replacement or removal",
  async (path) => {
    const { store, download, upload } = await setup();
    const original = await download(path);
    const body = await original.text();
    const key = "providers/custom/latest.json";
    const prior = store.values.get(key)!;
    await upload(
      "custom",
      "proxies: [{ name: New, type: trojan, server: node.example, port: 443, password: changed }]\n",
    );
    const replacement = store.values.get(key)!;
    expect(replacement).not.toEqual(prior);
    const get = store.get.bind(store);
    for (const replace of [true, false]) {
      await store.put(key, prior);
      const reads = vi.spyOn(store, "get").mockImplementation(async (k) => {
        const obj = await get(k);
        if (k.endsWith(".yaml")) {
          if (replace) await store.put(key, replacement);
          else await store.delete(key);
        }
        return obj;
      });
      const response = await download(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(body);
      expect(response.headers.get("ETag")).toBe(original.headers.get("ETag"));
      expect(reads.mock.calls.filter(([k]) => k === key)).toHaveLength(1);
      reads.mockRestore();
    }
    expect((await download(path)).status).toBe(404);
  },
);

it.each(["sr/sub/custom", "sr/sub/main", "provider/main"])(
  "does not treat unreadable DNS policy as off for %s",
  async (path) => {
    const { store, download } = await setup();
    await store.put(settings, "{");
    expect((await download(path)).status).toBe(503);
  },
);

it.each(["TypeError", "UnknownError"])(
  "correlates safe %s logs without exposing exception fields or paths",
  async (errorKind) => {
    const { env } = fixture();
    const secret = "https://airport.example/secret-token";
    const error =
      errorKind === "TypeError"
        ? new TypeError(secret)
        : Object.assign(new Error(secret), { name: secret });
    Object.defineProperty(env, "PUBLIC_BASE_URL", {
      get() {
        throw error;
      },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await worker.fetch(
      new Request("https://vault.example/provider/private/secret-token"),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { requestId: string };
    expect(body.requestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(log).toHaveBeenCalledExactlyOnceWith({
      event: "worker.unhandled",
      requestId: body.requestId,
      method: "GET",
      route: "provider.download",
      status: 500,
      errorKind,
    });
    expect(JSON.stringify([body, log.mock.calls])).not.toContain(
      "secret-token",
    );
  },
);
