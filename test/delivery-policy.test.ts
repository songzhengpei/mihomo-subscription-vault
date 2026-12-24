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
  return { store, download, enable, fetch };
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
  "refuses a removed subscription during a slow %s read",
  async (path) => {
    const { store, download } = await setup();
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation(async (key) => {
      const original = await get(key);
      if (key.endsWith(".yaml"))
        await store.delete("providers/custom/latest.json");
      return original;
    });
    expect((await download(path)).status).toBe(503);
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
