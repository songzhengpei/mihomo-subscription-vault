import { describe, expect, it, vi } from "vitest";
import {
  rewriteGeneralProviderHosts,
  rewriteProviderHosts,
} from "../src/services/provider-hosts.ts";
import { updateProvider } from "../src/services/updater.ts";
import {
  getAllProviderMeta,
  getProviderSourceSettings,
  resolveAndVerifyCurrentProviderBundle,
  saveSourceUrl,
} from "../src/services/storage.ts";
import { buildUnifiedExport } from "../src/services/unified-export.ts";
import { parseUnifiedImport } from "../src/services/unified-import.ts";
import { fixture } from "./shadowrocket-fixture.ts";
import type { DnsMode, Env } from "../src/types.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));

const server = "entry.example";
const source =
  "proxies: [{name: HK, type: trojan, server: entry.example, port: 443, password: pw}]\n";
const full = source + "hosts: {entry.example: [10.1.2.3, 1.1.1.1]}\n";
function upload(env: Env, slug: string, content: string, dnsMode?: DnsMode) {
  return updateProvider(
    env.SUBSCRIPTION_BUCKET,
    slug,
    { body: new Response(content).body! },
    slug,
    env,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    dnsMode,
  );
}

describe("Clash hosts 1.2.0", () => {
  it("skips reserved targets and alias cycles without changing historical behavior", () => {
    const node = { name: "HK", type: "trojan", server };
    const hosts = {
      [server]: [
        "10.1.2.3",
        "[::ffff:127.0.0.1]",
        "127.1",
        "cycle.example",
        "alias.example",
      ],
      "cycle.example": server,
      "alias.example": "1.1.1.1",
    };
    expect(rewriteProviderHosts([node], hosts).proxies[0]?.server).toBe(
      "10.1.2.3",
    );
    const { proxies } = rewriteGeneralProviderHosts(
      [
        node,
        { ...node, type: "vmess" },
        { ...node, type: "vless", servername: "tls.example" },
        { ...node, sni: "tls.example" },
        { ...node, "disable-sni": true },
      ],
      hosts,
    );
    expect(proxies.map((p) => p.server)).toEqual(Array(5).fill("1.1.1.1"));
    expect(proxies.map((p) => p.sni)).toEqual([
      server,
      undefined,
      undefined,
      "tls.example",
      undefined,
    ]);
    expect(proxies.map((p) => p.servername)).toEqual([
      undefined,
      server,
      "tls.example",
      undefined,
      undefined,
    ]);
    expect(
      rewriteGeneralProviderHosts([node], { [server]: ["192.168.0.2", server] })
        .proxies,
    ).toEqual([node]);
  });

  it("replays both hosts generators on ZIP import and only bumps affected custom versions", async () => {
    const { store, env } = fixture();
    for (const [slug, content, version] of [
      ["custom", full, "1.2.0"],
      ["flower", full, "1.1.0"],
      ["other", source + "hosts: {other.example: 1.1.1.1}\n", "1.0.0"],
    ] as const) {
      await upload(env, slug, content);
      const repeat = await upload(env, slug, content);
      expect(repeat.isNew).toBe(false);
      const bundle = await resolveAndVerifyCurrentProviderBundle(
        store.bucket,
        slug,
      );
      expect(bundle.meta.generatorVersion).toBe(version);
      const body = new TextDecoder().decode(bundle.providerBytes);
      expect(body).toContain(
        "server: " +
          (slug === "custom"
            ? "1.1.1.1"
            : slug === "flower"
              ? "10.1.2.3"
              : server),
      );
      if (slug === "custom") expect(body).toContain("sni: " + server);
    }
    const zip = await buildUnifiedExport(store.bucket, env);
    const parsed = await parseUnifiedImport(
      new Uint8Array(await new Response(zip.stream).arrayBuffer()),
      env.PUBLIC_BASE_URL!,
    );
    expect(
      parsed.providers.map((p) => p.originalMeta.generatorVersion).sort(),
    ).toEqual(["1.0.0", "1.1.0", "1.2.0"]);
  });

  it("keeps main aliases scoped to inline nodes", async () => {
    const { store, env } = fixture();
    await upload(env, "child", source);
    await upload(
      env,
      "main",
      full.replace("name: HK", "name: Local") +
        "proxy-providers:\n  Child: {type: http, url: https://vault.example/provider/child/download-token}\n",
    );
    const bundle = await resolveAndVerifyCurrentProviderBundle(
      store.bucket,
      "main",
    );
    const yaml = new TextDecoder().decode(bundle.providerBytes);
    expect(yaml).toContain("server: 1.1.1.1");
    expect(yaml).toContain("server: " + server);
  });
});

it("merges DNS policy independently of uploaded content and the online route", async () => {
  const { store, env } = fixture();
  const { bucket } = store;
  await upload(env, "custom", full);
  const url = "https://upstream.example/subscribe";
  await saveSourceUrl(bucket, "custom", url, "UA", "direct", "required");
  await saveSourceUrl(bucket, "custom", url, "UA", "direct");
  expect((await getAllProviderMeta(bucket))[0]?.dnsMode).toBe("required");
  await upload(env, "custom", full, "off");
  await upload(env, "custom", full);
  expect(await getProviderSourceSettings(bucket, "custom")).toEqual({
    sourceUrl: url,
    userAgent: "UA",
    fetchMode: "direct",
    dnsMode: "off",
  });
  expect((await getAllProviderMeta(bucket))[0]?.dnsMode).toBe("off");
});
