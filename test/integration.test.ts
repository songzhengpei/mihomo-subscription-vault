import type { Env, UpdateRequest } from "../src/types.ts";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { updateActivityLog } from "../src/services/activity-log.ts";
import * as storage from "../src/services/storage.ts";
import {
  handleManagedImm,
  syncImmMainConfig,
} from "../src/services/imm-main-sync.ts";
import { handleConfig } from "../src/routes/config.ts";
import { decode, encode } from "dns-packet";
import { load } from "js-yaml";

const browserMock = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("@cloudflare/puppeteer", () => ({
  default: { launch: browserMock.launch },
}));

// Helper type for API responses
interface ApiResponse {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

async function readJson(resp: Response): Promise<ApiResponse> {
  return resp.json() as Promise<ApiResponse>;
}

// Mock R2Bucket for testing
class MockR2Bucket {
  private store = new Map<string, string>();
  private etags = new Map<string, string>();
  private checksums = new Map<string, ArrayBuffer>();

  async get(key: string): Promise<unknown> {
    const data = this.store.get(key);
    if (data === undefined) return null;
    const etag = this.etags.get(key) || `"${data.length}"`;
    const body = new TextEncoder().encode(data);
    return {
      key,
      etag,
      httpEtag: etag,
      body,
      size: body.byteLength,
      checksums: { sha256: this.checksums.get(key) },
      async json() {
        return JSON.parse(data);
      },
      async text() {
        return data;
      },
      async arrayBuffer() {
        return new TextEncoder().encode(data).buffer;
      },
    };
  }

  async head(key: string) {
    const content = this.store.get(key);
    return content === undefined
      ? null
      : {
          size: new TextEncoder().encode(content).length,
          checksums: { sha256: this.checksums.get(key) },
        };
  }

  async put(
    key: string,
    value: string | ReadableStream | ArrayBuffer,
    opts?: {
      onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
      sha256?: R2PutOptions["sha256"];
    },
  ): Promise<{ key: string; etag: string } | null> {
    const text =
      typeof value === "string"
        ? value
        : await new Response(value as BodyInit).text();
    const checksum = opts?.sha256
      ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
      : undefined;

    // Handle conditional writes — match real R2 semantics
    if (opts?.onlyIf) {
      const currentEtag = this.etags.get(key);

      if (opts.onlyIf.etagDoesNotMatch === "*") {
        // Only write if object does NOT exist
        if (currentEtag !== undefined) {
          return null;
        }
      } else if (opts.onlyIf.etagMatches !== undefined) {
        // Only write if ETag matches
        if (!currentEtag || currentEtag !== opts.onlyIf.etagMatches) {
          return null;
        }
      }
    }

    const newEtag = `"${key}-${Date.now()}"`;
    this.store.set(key, text);
    if (checksum) this.checksums.set(key, checksum);
    else this.checksums.delete(key);
    this.etags.set(key, newEtag);
    return { key, etag: newEtag };
  }

  async list(opts?: { prefix?: string; delimiter?: string; cursor?: string }) {
    const prefix = opts?.prefix || "";
    const delimiter = opts?.delimiter || "";
    const keys = [...this.store.keys()].filter((k) => k.startsWith(prefix));

    if (delimiter) {
      const dirs = new Set<string>();
      const objects: { key: string }[] = [];
      for (const k of keys) {
        const rest = k.slice(prefix.length);
        const di = rest.indexOf(delimiter);
        if (di >= 0) {
          dirs.add(prefix + rest.slice(0, di + 1));
        } else {
          objects.push({ key: k });
        }
      }
      return {
        objects,
        delimitedPrefixes: [...dirs],
        truncated: false,
        cursor: undefined,
      };
    }

    return {
      objects: keys.map((k) => ({ key: k })),
      delimitedPrefixes: [],
      truncated: false,
      cursor: undefined,
    };
  }

  async delete(key: string) {
    this.checksums.delete(key);
    this.store.delete(key);
    this.etags.delete(key);
  }

  clear() {
    this.checksums.clear();
    this.store.clear();
    this.etags.clear();
  }
}

const mockBucket = new MockR2Bucket();

const testEnv = {
  SUBSCRIPTION_BUCKET: mockBucket as unknown as R2Bucket,
  ADMIN_TOKEN: "test-admin-token-123",
  DOWNLOAD_TOKEN: "test-download-token-456",
  MAX_SOURCE_BYTES: "5242880",
  MAX_REDIRECTS: "3",
  FETCH_TIMEOUT_MS: "20000",
};

function makeRequest(
  path: string,
  opts: { method?: string; body?: unknown; token?: string } = {},
): Request {
  const url = `https://example.com${path}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.token) {
    headers["Authorization"] = `Bearer ${opts.token}`;
  }
  return new Request(url, {
    method: opts.method || "GET",
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
}

function mockFetch(
  yamlContent: string,
  status = 200,
  headers: Record<string, string> = {},
) {
  const encoder = new TextEncoder();

  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => {
      const encoded = encoder.encode(yamlContent);
      let read = false;
      return Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        headers: new Map(Object.entries(headers)),
        text: () => Promise.resolve(yamlContent),
        arrayBuffer: () => Promise.resolve(encoded.buffer),
        body: {
          getReader() {
            return {
              async read() {
                if (read) return { done: true, value: undefined };
                read = true;
                return { done: false, value: encoded };
              },
              cancel() {},
            };
          },
        },
      });
    }),
  );
}

import { handleApi } from "../src/routes/api.ts";
import { handleProvider } from "../src/routes/provider.ts";

describe("imm private DNS synchronization", () => {
  const env = { ...testEnv, PUBLIC_BASE_URL: "https://example.com" };
  const bucket = env.SUBSCRIPTION_BUCKET;
  const oldHost = "original.old.example.net";
  const oldAlias = "alias.old.example.net";
  const newHost = "original.new.example.net";
  const newAlias = "alias.new.example.net";
  const providerUrl = `https://example.com/provider/imm/${env.DOWNLOAD_TOKEN}`;
  const main = `# 手搓配置注释
airportPrivateDNS: &airportPrivateDNS [https://old-doh.example.net/dns-query#DIRECT]
proxy-providers:
  Flower:
    url: https://flower.example.net/sub
  ImmTelecom:
    url: ${providerUrl}
    path: ./proxy_providers/provider2.yaml
    override:
      additional-prefix: ''
      override-expr:
        - '(select(.server == "${oldHost}") | .server) = "${oldAlias}"'
dns:
  listen: 0.0.0.0:1053
  proxy-server-nameserver-policy:
    '+.old.example.net': *airportPrivateDNS
  nameserver-policy:
    '+.flower.example.net': [https://flower-doh.example.net/dns-query]
    '+.old.example.net': *airportPrivateDNS
  fake-ip-filter:
    - '+.flower.example.net' # Flower 注释
hosts:
  ${oldHost}: ${oldAlias}
rules:
  - MATCH,DIRECT # 分流注释
`;

  function immUpstream(
    host: string,
    alias?: string,
    endpoint = "new-doh.example.net",
  ) {
    return `proxies:
  - name: imm 01
    type: anytls
    server: ${host}
    port: 443
    password: test
    sni: tls.example.org
dns:
  nameserver: [https://${endpoint}/dns-query]
  fake-ip-filter: ['+.site.example.net']
${alias ? `hosts:\n  ${host}: ${alias}\n` : ""}`;
  }

  function stubImm(
    source: string,
    usable = true,
    responseHeaders?: Record<string, string>,
  ) {
    const lookedUp: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, options?: RequestInit) => {
        if (new URL(input).hostname === "upstream.example.com")
          return new Response(source, { headers: responseHeaders });
        expect(options?.redirect).toBe("manual");
        const query = decode(Buffer.from(options?.body as Uint8Array));
        const host = query.questions![0]!.name;
        lookedUp.push(host);
        const dns = encode({
          type: "response",
          id: query.id,
          questions: query.questions,
          answers: [
            {
              name: host,
              type: "A",
              data: usable ? "8.8.8.8" : "198.18.0.1",
              ttl: 30,
            },
          ],
        });
        return new Response(new Uint8Array(dns), {
          headers: { "Content-Type": "application/dns-message" },
        });
      }),
    );
    return lookedUp;
  }

  async function updateImm(
    sourceUrl = "https://upstream.example.com/sub",
    dnsMode?: "off" | "required",
  ) {
    const route = "/api/providers/imm/update";
    return readJson(
      (await handleApi(
        makeRequest(route, {
          method: "POST",
          token: env.ADMIN_TOKEN,
          body: { name: "ImmTelecom", sourceUrl, dnsMode },
        }),
        env,
        route,
      ))!,
    );
  }

  async function saveMainProfile(yaml: string, name = "Connect") {
    await storage.publishProviderVersion(bucket, {
      providerSlug: "main",
      subscriptionId: "main-identity",
      uid: await storage.computeProfileUid("main-identity"),
      rawContent: yaml,
      providerYaml: "proxies: []\n",
      profileYaml: yaml,
      nodeCount: 0,
      generatorVersion: "1.0.0",
      distribution: {
        providerName: name,
        sourceHost: "upstream.example.com",
      },
    });
  }

  const profilePath = `/config/main/${env.DOWNLOAD_TOKEN}`;
  async function mainProfile() {
    return handleConfig(makeRequest(profilePath), env, "main");
  }

  async function managedNode(configUrl: string) {
    const url = new URL(configUrl);
    const digest = url.pathname.split("/")[3]!;
    const res = await handleManagedImm(new Request(url), env, digest);
    expect(res.status).toBe(200);
    expect(
      (
        await handleManagedImm(
          new Request(url.href.replace(env.DOWNLOAD_TOKEN, "bad")),
          env,
          digest,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleManagedImm(
          new Request(url, {
            method: "HEAD",
            headers: { "If-None-Match": res.headers.get("ETag")! },
          }),
          env,
          digest,
        )
      ).status,
    ).toBe(304);
    return load(await res.text()) as {
      proxies: { server: string; sni: string }[];
    };
  }

  beforeEach(() => {
    mockBucket.clear();
    vi.unstubAllGlobals();
  });

  it("verifies managed profile checksums without fetching the discarded base profile", async () => {
    await saveMainProfile(main);
    stubImm(immUpstream(oldHost, oldAlias));
    await updateImm();
    const version = (await storage.getLatest(bucket, "main"))!.versionId;
    const key = storage.managedProfileKey(version);
    const object = await bucket.get(key);
    expect(object?.checksums.sha256).toBeTruthy();
    const original = mockBucket.get.bind(mockBucket);
    const reads = vi.spyOn(mockBucket, "get");
    const served = await mainProfile();
    expect(served.status).toBe(200);
    expect(
      reads.mock.calls.some(([path]) => path.endsWith("/profile.yaml")),
    ).toBe(false);
    reads.mockImplementation(async (path) => {
      const result = await original(path);
      return path === key
        ? {
            ...(result as R2ObjectBody),
            checksums: { sha256: new ArrayBuffer(32) },
          }
        : result;
    });
    expect((await mainProfile()).status).toBe(500);
    reads.mockRestore();
  });

  it("stops pinning an older managed Imm profile after opting out of DNS", async () => {
    await saveMainProfile(main);
    stubImm(immUpstream(oldHost, oldAlias));
    await updateImm();
    const managed = await mainProfile();
    expect(await managed.text()).toContain("/managed-provider/imm/");
    const queries = stubImm(immUpstream(newHost, newAlias));
    await updateImm(undefined, "off");
    expect(queries).toEqual([]);
    const profile = await mainProfile();
    expect(profile.headers.get("ETag")).not.toEqual(
      managed.headers.get("ETag"),
    );
    expect(await profile.text()).toContain(providerUrl);
    await updateImm(undefined, "required");
    expect(queries).toEqual([newAlias]);
    expect(await (await mainProfile()).text()).toContain(
      "/managed-provider/imm/",
    );
  });

  it("forwards latest imm Subscription-Userinfo headers on /managed-provider/imm", async () => {
    await saveMainProfile(main);
    const firstUserinfo =
      "upload=100; download=200; total=1000; expire=1900000000";
    stubImm(immUpstream(oldHost, oldAlias), true, {
      "Subscription-Userinfo": firstUserinfo,
      "Profile-Update-Interval": "24",
      "Profile-Web-Page-Url": "https://portal.example.com",
    });
    await updateImm();
    const profileYaml = await (await mainProfile()).text();
    const managedUrl = (
      load(profileYaml) as {
        "proxy-providers": { ImmTelecom: { url: string } };
      }
    )["proxy-providers"].ImmTelecom.url;
    const digest = new URL(managedUrl).pathname.split("/")[3]!;

    const res = await handleManagedImm(new Request(managedUrl), env, digest);
    expect(res.status).toBe(200);
    expect(res.headers.get("subscription-userinfo")).toBe(firstUserinfo);
    expect(res.headers.get("profile-update-interval")).toBe("24");
    expect(res.headers.get("profile-web-page-url")).toBe(
      "https://portal.example.com",
    );

    // Conditional 304 and updated traffic on identical node YAML both carry latest userinfo.
    const secondUserinfo =
      "upload=150; download=350; total=1000; expire=1900000000";
    stubImm(immUpstream(oldHost, oldAlias), true, {
      "Subscription-Userinfo": secondUserinfo,
    });
    await updateImm();
    const head304 = await handleManagedImm(
      new Request(managedUrl, {
        method: "HEAD",
        headers: { "If-None-Match": res.headers.get("ETag")! },
      }),
      env,
      digest,
    );
    expect(head304.status).toBe(304);
    expect(head304.headers.get("subscription-userinfo")).toBe(secondUserinfo);
  });

  it("publishes explicit aliases with matching DNS and preserves the complete upstream profile", async () => {
    await saveMainProfile(main);
    const customDoh = "https://new-doh.example.net:44443/dns-query";
    const defaultDoh = "https://new-doh.example.net/dns-query";
    const lookedUp = stubImm(
      immUpstream(newHost, newAlias).replace(
        `[${defaultDoh}]`,
        `[${customDoh}, ${defaultDoh}, https://127.0.0.1:44443/dns-query]`,
      ),
    );
    const update = await updateImm();
    expect(update.data?.mainConfigSync).toEqual({ status: "updated" });
    expect(lookedUp).toEqual([newAlias]);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([input]) => String(input) === customDoh),
    ).toBe(true);
    const profile = await mainProfile();
    const head = await handleConfig(
      makeRequest(profilePath, { method: "HEAD" }),
      env,
      "main",
    );
    expect(head.headers.get("ETag")).toBe(profile.headers.get("ETag"));
    expect(head.headers.get("Content-Length")).toBe(
      profile.headers.get("Content-Length"),
    );
    const yaml = await profile.text();
    expect(yaml).toContain("# 手搓配置注释");
    expect(yaml).toContain("# Flower 注释");
    expect(yaml).toContain("# 分流注释");
    const parsed = load(yaml) as any;
    const url = parsed["proxy-providers"].ImmTelecom.url;
    expect(url).toMatch(/\/managed-provider\/imm\/[0-9a-f]{64}\//);
    expect(parsed["proxy-providers"].ImmTelecom.path).toContain(
      url.split("/")[5],
    );
    expect(
      parsed["proxy-providers"].ImmTelecom.override["override-expr"],
    ).toBeUndefined();
    expect(parsed.hosts[oldHost]).toBeUndefined();
    expect(parsed.hosts[newHost]).toBeUndefined();
    expect(parsed.dns["proxy-server-nameserver-policy"]).toEqual({
      [newHost]: [customDoh + "#DIRECT", defaultDoh + "#DIRECT"],
      [newAlias]: [customDoh + "#DIRECT", defaultDoh + "#DIRECT"],
    });
    expect(parsed.dns["nameserver-policy"]["+.flower.example.net"]).toEqual([
      "https://flower-doh.example.net/dns-query",
    ]);
    expect(parsed.dns["fake-ip-filter"]).toEqual(
      expect.arrayContaining([
        newAlias,
        "new-doh.example.net",
        "+.flower.example.net",
        "+.site.example.net",
      ]),
    );
    expect(parsed.rules[0]).toBe("DOMAIN,new-doh.example.net,DIRECT");
    expect(parsed.dns.listen).toBe("0.0.0.0:1053");
    expect((await managedNode(url)).proxies[0]).toMatchObject({
      server: newAlias,
      sni: "tls.example.org",
    });
    const reads = vi.spyOn(mockBucket, "get");
    const rawNodes = await handleProvider(new Request(providerUrl), env, "imm");
    const etag = rawNodes.headers.get("etag")!;
    expect(
      (
        await handleProvider(
          new Request(providerUrl, { method: "HEAD" }),
          env,
          "imm",
        )
      ).headers.get("etag"),
    ).toBe(etag);
    expect(
      (
        await handleProvider(
          new Request(providerUrl, { headers: { "If-None-Match": etag } }),
          env,
          "imm",
        )
      ).status,
    ).toBe(304);
    const keys = reads.mock.calls.map(([key]) => key);
    reads.mockRestore();
    expect(keys.filter((key) => key.endsWith("/profile.yaml"))).toEqual([]);
    expect(keys.filter((key) => key.endsWith("/provider.yaml"))).toHaveLength(
      2,
    );
    expect(load(await rawNodes.text())).toEqual({
      proxies: [
        expect.objectContaining({ server: newAlias, sni: "tls.example.org" }),
      ],
    });
    const current = await storage.getLatest(bucket, "imm");
    expect(
      await storage.getVersionYaml(bucket, "imm", current!.versionId),
    ).toContain(`server: ${newAlias}`);
    const rawConfig = await handleConfig(
      makeRequest(`/config/imm/${env.DOWNLOAD_TOKEN}`),
      env,
      "imm",
    );
    expect(load(await rawConfig.text())).toMatchObject({
      hosts: { [newHost]: newAlias },
      proxies: [{ server: newHost }],
    });
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "unchanged",
    });

    const laterHost = "verified.direct.example.net";
    const directLookups = stubImm(immUpstream(laterHost));
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "updated",
    });
    expect(directLookups).toEqual([laterHost]);
    const later = load(await (await mainProfile()).text()) as any;
    expect(
      later.dns["proxy-server-nameserver-policy"][newAlias],
    ).toBeUndefined();
    expect(later.hosts[newHost]).toBeUndefined();
    expect(
      (await managedNode(later["proxy-providers"].ImmTelecom.url)).proxies[0]
        ?.server,
    ).toBe(laterHost);
    expect((await managedNode(url)).proxies[0]?.server).toBe(newAlias);
  });

  it("rewrites stored Flower and imm providers without modifying the base main profile on download", async () => {
    const shell = "original.flower.example.net";
    const entry = "fresh.apt-agent.com";
    const flowerUrl = `https://example.com/provider/flower/${env.DOWNLOAD_TOKEN}`;
    const flowerProvider = `proxies:
  - { name: Trojan, type: trojan, server: ${shell}, port: 443, password: test }
  - { name: Hysteria, type: hysteria2, server: ${shell}, port: 443, password: test, sni: explicit.example.net }
  - { name: VLESS, type: vless, server: ${shell}, port: 443, uuid: 7235afe9-5f7e-4fa0-81de-f44d64d79628, tls: true }
  - { name: TUIC, type: tuic, server: ${shell}, port: 443, token: test }
`;
    const flowerFull =
      flowerProvider +
      `hosts:
  ${shell}: [0.0.0.0, 127.1.2.3, "::1", "::ffff:127.0.0.1", invalid, ${entry}, unused.example.net]
`;
    const immFull = immUpstream(oldHost, oldAlias);
    for (const [slug, providerYaml, profileYaml, nodeCount] of [
      ["flower", flowerProvider, flowerFull, 4],
      ["imm", immFull.split("dns:")[0]!, immFull, 1],
    ] as const) {
      const subscriptionId = slug + "-stored";
      await storage.publishProviderVersion(bucket, {
        providerSlug: slug,
        subscriptionId,
        uid: await storage.computeProfileUid(subscriptionId),
        rawContent: profileYaml,
        profileYaml,
        providerYaml,
        nodeCount,
        generatorVersion: "1.0.0",
        distribution: {
          providerName: slug,
          sourceHost: "upstream.example.com",
          subscriptionUserinfo: "total=123",
        },
      });
    }
    const original = main.replace("https://flower.example.net/sub", flowerUrl);
    await saveMainProfile(original);
    const reads = vi.spyOn(mockBucket, "get");
    const flower = await handleProvider(new Request(flowerUrl), env, "flower");
    expect(reads).toHaveBeenCalledTimes(4);
    expect(
      reads.mock.calls.filter(
        ([key]) => key === "providers/flower/latest.json",
      ),
    ).toHaveLength(1);
    reads.mockRestore();
    expect(flower.headers.get("cache-control")).toBe("no-store");
    expect(flower.headers.get("subscription-userinfo")).toBe("total=123");
    expect(load(await flower.text())).toEqual({
      proxies: [
        expect.objectContaining({ server: entry, sni: shell }),
        expect.objectContaining({ server: entry, sni: "explicit.example.net" }),
        expect.objectContaining({ server: entry, servername: shell }),
        expect.objectContaining({ server: entry, sni: shell }),
      ],
    });
    const head = await handleProvider(
      new Request(flowerUrl, { method: "HEAD" }),
      env,
      "flower",
    );
    const etag = flower.headers.get("etag")!;
    expect(head.headers.get("etag")).toBe(etag);
    expect(
      (
        await handleProvider(
          new Request(flowerUrl, { headers: { "If-None-Match": etag } }),
          env,
          "flower",
        )
      ).status,
    ).toBe(304);
    const imm = await handleProvider(new Request(providerUrl), env, "imm");
    expect(load(await imm.text())).toEqual({
      proxies: [
        expect.objectContaining({ server: oldAlias, sni: "tls.example.org" }),
      ],
    });
    const profile = await mainProfile();
    const headMain = await handleConfig(
      makeRequest(profilePath, { method: "HEAD" }),
      env,
      "main",
    );
    expect(headMain.headers.get("etag")).toBe(profile.headers.get("etag"));
    expect(await profile.text()).toBe(original);
  });

  it("reuses a matching DNS check across main versions, then revalidates after expiry", async () => {
    await saveMainProfile(main);
    const lookups = stubImm(immUpstream(newHost, newAlias));
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "updated",
    });
    const before = await (await mainProfile()).text();
    const first = await storage.getLatest(bucket, "main");
    await saveMainProfile(main, "renamed");
    expect((await storage.getLatest(bucket, "main"))!.versionId).not.toBe(
      first!.versionId,
    );
    expect(await syncImmMainConfig(env)).toEqual({ status: "updated" });
    expect(lookups).toEqual([newAlias]);
    expect(await (await mainProfile()).text()).toBe(before);
    const key = "vault/main-config/managed/dns-check-v1.json";
    const receipt = await (await bucket.get(key))!.json<
      Record<string, unknown>
    >();
    expect(JSON.stringify(receipt)).not.toContain("example");
    await bucket.put(
      key,
      JSON.stringify({ ...receipt, checked: Date.now() - 601000 }),
    );
    expect(await syncImmMainConfig(env)).toEqual({ status: "unchanged" });
    expect(lookups).toHaveLength(2);
    await bucket.put(key, "bad");
    expect(await syncImmMainConfig(env)).toEqual({ status: "unchanged" });
    expect(lookups).toHaveLength(3);
    const failed = stubImm(
      immUpstream(newHost, newAlias, "other.example.net"),
      false,
    );
    expect((await updateImm()).data?.mainConfigSync).toMatchObject({
      status: "failed",
    });
    expect(failed).toEqual([newAlias]);
    expect(await (await mainProfile()).text()).toBe(before);
  });

  it("inserts generated IMM nameserver-policy entries before rule-set/geosite keys idempotently", async () => {
    const mainWithRuleSets = `# 手搓配置注释
airportPrivateDNS: &airportPrivateDNS [https://old-doh.example.net/dns-query#DIRECT]
proxy-providers:
  Flower:
    url: https://flower.example.net/sub
  ImmTelecom:
    url: ${providerUrl}
    path: ./proxy_providers/provider2.yaml
dns:
  listen: 0.0.0.0:1053
  proxy-server-nameserver-policy:
    '+.old.example.net': *airportPrivateDNS
    'geosite:geolocation-!cn': [https://proxy-doh.example.net/dns-query]
  nameserver-policy:
    '+.custom.example.net': [https://custom-doh.example.net/dns-query]
    '+.old.example.net': *airportPrivateDNS
    'rule-set:private': system
    'rule-set:cn': [https://cn-doh.example.net/dns-query]
    'rule-set:geolocation-!cn': [https://proxy-doh.example.net/dns-query]
  fake-ip-filter:
    - '+.flower.example.net'
hosts:
  ${oldHost}: ${oldAlias}
rules:
  - MATCH,DIRECT
`;
    await saveMainProfile(mainWithRuleSets);
    stubImm(immUpstream(newHost, newAlias));
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "updated",
    });

    const firstYaml = await (await mainProfile()).text();
    const parsed = load(firstYaml) as {
      dns: {
        "nameserver-policy": Record<string, unknown>;
        "proxy-server-nameserver-policy": Record<string, unknown>;
      };
    };
    const generalKeys = Object.keys(parsed.dns["nameserver-policy"]);
    expect(generalKeys).toEqual([
      "+.custom.example.net",
      newAlias,
      newHost,
      "rule-set:private",
      "rule-set:cn",
      "rule-set:geolocation-!cn",
    ]);
    expect(generalKeys.indexOf(newHost)).toBeLessThan(
      generalKeys.indexOf("rule-set:geolocation-!cn"),
    );
    expect(generalKeys.indexOf(newAlias)).toBeLessThan(
      generalKeys.indexOf("rule-set:geolocation-!cn"),
    );

    const proxyPolicyKeys = Object.keys(
      parsed.dns["proxy-server-nameserver-policy"],
    );
    expect(proxyPolicyKeys).toEqual([
      newAlias,
      newHost,
      "geosite:geolocation-!cn",
    ]);

    // Second sync against the same base profile is unchanged.
    expect(await syncImmMainConfig(env)).toEqual({ status: "unchanged" });

    // Re-syncing even if the rendered profile is fed back in stays idempotent.
    await saveMainProfile(firstYaml, "re-imported");
    expect(await syncImmMainConfig(env)).toEqual({ status: "updated" });
    const secondYaml = await (await mainProfile()).text();
    expect(secondYaml).toBe(firstYaml);
  });

  it("checks two domains in parallel and prefers a successful endpoint without reordering the YAML", async () => {
    await saveMainProfile(main);
    let active = 0,
      peak = 0;
    const hits: string[] = [];
    let source = immUpstream(newHost)
      .replace(
        "dns:\n",
        "  - {name: extra, type: ss, server: two.example.net, port: 443, password: test, cipher: aes-128-gcm}\ndns:\n",
      )
      .replace(
        "nameserver: [",
        "nameserver: [https://slow.example.org/dns-query, ",
      );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, opts?: RequestInit) => {
        const name = new URL(input).hostname;
        if (name === "upstream.example.com") return new Response(source);
        hits.push(name);
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        if (name === "slow.example.org")
          return new Response(null, { status: 503 });
        const { questions } = decode(Buffer.from(opts?.body as Uint8Array));
        const data = encode({
          type: "response",
          id: 0,
          questions,
          answers: [
            { type: "A", name: questions![0]!.name, data: "8.8.8.8", ttl: 20 },
          ],
        });
        return new Response(new Uint8Array(data), {
          headers: { "Content-Type": "application/dns-message" },
        });
      }),
    );
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "updated",
    });
    expect(peak).toBe(2);
    expect(hits).toHaveLength(4);
    hits.length = 0;
    source = source.replace("two.example.net", "three.example.net");
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "updated",
    });
    expect(hits).toEqual(["new-doh.example.net", "new-doh.example.net"]);
    expect(
      (load(await (await mainProfile()).text()) as any).airportPrivateDNS[0],
    ).toContain("slow.example.org");
  });

  it("records the final sync outcome without logging credentials", async () => {
    await saveMainProfile(main);
    stubImm(immUpstream(newHost), false);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await updateImm("https://upstream.example.com/secret-fixture");
      expect(info).toHaveBeenCalledWith(
        "provider-update:finished",
        expect.objectContaining({
          status: "partial",
          syncStatus: "failed",
          timingsMs: expect.objectContaining({
            sync: expect.any(Number),
            publish: expect.any(Number),
          }),
        }),
      );
      expect(JSON.stringify(info.mock.calls)).not.toContain("secret-fixture");
    } finally {
      info.mockRestore();
    }
  });

  it("rejects a DoH redirect without forwarding the query or publishing a snapshot", async () => {
    await saveMainProfile(main);
    const before = await (await mainProfile()).text();
    const source = immUpstream(newHost, newAlias);
    const lookup = vi.fn(
      async (input: string | URL, _options?: RequestInit) => {
        if (new URL(input).hostname === "upstream.example.com")
          return new Response(source);
        return new Response(null, {
          status: 307,
          headers: { Location: "https://elsewhere.example.net/dns-query" },
        });
      },
    );
    vi.stubGlobal("fetch", lookup);
    expect((await updateImm()).data?.mainConfigSync).toMatchObject({
      status: "failed",
      message: expect.stringContaining("IPv4"),
    });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(new URL(lookup.mock.calls[1]![0]).hostname).toBe(
      "new-doh.example.net",
    );
    expect(lookup.mock.calls[1]![1]?.redirect).toBe("manual");
    expect(await (await mainProfile()).text()).toBe(before);
  });

  it("saves the raw subscription and new link even when the main DNS cannot be verified", async () => {
    await saveMainProfile(main);
    stubImm(immUpstream(newHost, newAlias));
    expect((await updateImm()).data?.mainConfigSync).toEqual({
      status: "updated",
    });
    const previous = await (await mainProfile()).text();
    const failingHost = "unverified.direct.example.net";
    stubImm(immUpstream(failingHost), false);
    const newLink = "https://upstream.example.com/new-link";
    const update = await updateImm(newLink);
    expect(update.ok).toBe(true);
    expect(update.data?.mainConfigSync).toMatchObject({
      status: "failed",
      message: expect.stringContaining("IPv4"),
    });
    expect(await storage.getSourceUrl(bucket, "imm")).toBe(newLink);
    expect(await (await mainProfile()).text()).toBe(previous);
    const rawNodes = await handleProvider(new Request(providerUrl), env, "imm");
    expect(await rawNodes.text()).toContain(`server: ${failingHost}`);

    const providerOnly = immUpstream(failingHost).split("dns:")[0]!;
    const queries = stubImm(providerOnly);
    const providerUpdate = await updateImm(
      "https://upstream.example.com/provider-only",
    );
    expect(providerUpdate.ok).toBe(true);
    expect(providerUpdate.data?.mainConfigSync).toMatchObject({
      status: "failed",
      message: expect.stringContaining("只包含节点"),
    });
    expect(queries).toEqual([]);
    expect(await updateActivityLog(bucket, "read")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "partial",
          sync: "failed",
          reason: expect.stringContaining("只包含节点"),
        }),
      ]),
    );
    expect(await (await mainProfile()).text()).toBe(previous);
    expect(await storage.getSourceUrl(bucket, "imm")).toBe(
      "https://upstream.example.com/provider-only",
    );
  });

  it("leaves a plain upstream profile alone when independently used as a main config", async () => {
    const original = immUpstream(newHost, newAlias);
    await saveMainProfile(original);
    const queries = stubImm(original);
    const result = await updateImm();
    expect(result.ok).toBe(true);
    expect(result.data?.mainConfigSync).toBeUndefined();
    expect(queries).toEqual([]);
    expect(await (await mainProfile()).text()).toBe(original);
  });
});

describe("update flow", () => {
  beforeEach(() => {
    mockBucket.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    browserMock.launch.mockReset();
  });

  const sourceUrl =
    "https://upstream.example.com/sub/private-subscription-token";
  const yaml =
    "proxies:\n  - { name: Test, type: ss, server: demo.example.org, port: 443, cipher: aes-128-gcm, password: test }";
  const runUpdate = async (
    fetchMode?: string,
    bindings: Partial<Env> = {},
    overrides: Partial<UpdateRequest> = {},
  ) => {
    const path = "/api/providers/demo/update";
    return readJson(
      (await handleApi(
        makeRequest(path, {
          method: "POST",
          token: testEnv.ADMIN_TOKEN,
          body: { name: "demo", sourceUrl, fetchMode, ...overrides },
        }),
        { ...testEnv, ...bindings },
        path,
      ))!,
    );
  };

  async function activity(method = "GET", token = testEnv.ADMIN_TOKEN) {
    const path = "/api/activity";
    return (await handleApi(
      makeRequest(path, { method, token }),
      testEnv,
      path,
    ))!;
  }

  it("restricts reading and clearing the activity log to admins", async () => {
    for (const method of ["GET", "DELETE"]) {
      expect((await activity(method, "")).status).toBe(401);
    }
    expect((await activity("POST")).status).toBe(405);
    expect((await activity()).headers.get("cache-control")).toContain(
      "no-store",
    );
  });

  it("recovers only terminal results once and never exposes raw staging fields", async () => {
    const prefix = "providers/demo/staging/";
    const baseTime = Date.now() - 60_000;
    for (const [index, status] of [
      "completed",
      "failed",
      "fetched",
    ].entries()) {
      await mockBucket.put(
        prefix + String(index).padStart(16, "0") + ".json",
        JSON.stringify({
          status,
          sourceUrl,
          fetchedAt: new Date(baseTime + index).toISOString(),
          error: "HTTP 403 " + sourceUrl,
        }),
      );
    }
    const response = await (await activity()).text();
    expect(response).not.toContain("private-subscription-token");
    expect(JSON.parse(response).data).toMatchObject([
      {
        slug: "demo",
        legacy: true,
        state: "failure",
        reason: "上游返回 HTTP 403",
      },
      { slug: "demo", legacy: true, state: "success" },
    ]);
    expect(await readJson(await activity("DELETE"))).toMatchObject({
      ok: true,
      data: [],
    });
    expect(await readJson(await activity())).toMatchObject({
      ok: true,
      data: [],
    });
    expect(
      await mockBucket.head(prefix + "0000000000000000.json"),
    ).toBeTruthy();
    const old = {
      id: "late",
      slug: "demo",
      started: 1,
      done: 3,
      state: "success",
    } as const;
    expect(await updateActivityLog(testEnv.SUBSCRIPTION_BUCKET, old)).toEqual(
      [],
    );
  });

  it("deduplicates the first update against staging and retains later failures", async () => {
    mockFetch(yaml);
    const first = await runUpdate("direct");
    expect(first.ok).toBe(true);
    mockFetch("failed", 403);
    expect((await runUpdate("direct")).ok).toBe(false);
    const body = await (await activity()).text();
    expect(body).not.toContain("private-subscription-token");
    const results = JSON.parse(body).data;
    expect(results).toHaveLength(2);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "success",
          id: expect.stringMatching(/^[a-f0-9]{16}$/),
          nodes: 1,
          method: "direct",
        }),
        expect.objectContaining({ state: "failure", slug: "demo" }),
      ]),
    );
    expect(first).toMatchObject({
      activityId: results.find(
        (row: { state: string }) => row.state === "success",
      ).id,
    });
  });

  it("upgrades the existing journal once without restoring cleared rows or logging source snippets", async () => {
    const key = "vault/activity/v1.json";
    const id = "1234567890abcdef";
    const started = Date.now() - 30_000;
    const old = {
      id,
      slug: "demo",
      started,
      state: "failure",
      reason: "更新失败",
      legacy: true,
    };
    await mockBucket.put(
      key,
      JSON.stringify({ entries: [old], clearedAt: started - 5_000 }),
    );
    for (const name of [id, "abcdef1234567890"])
      await mockBucket.put(
        "providers/demo/staging/" + name + ".json",
        JSON.stringify({
          status: "failed",
          contentLength: 321,
          fetchedAt: new Date(started).toISOString(),
          error: "YAML 解析失败: duplicated mapping key (100:3)\n" + sourceUrl,
        }),
      );
    const results = await (await activity()).text();
    expect(JSON.parse(results).data).toMatchObject([
      {
        ...old,
        reason: expect.stringMatching(/100 行第 3 列.*重复/),
        trace: { bytes: 321 },
      },
    ]);
    expect(results).not.toContain("private-subscription-token");
    const read = vi.spyOn(mockBucket, "get");
    expect(await (await activity()).text()).toEqual(results);
    expect(read).toHaveBeenCalledOnce();
  });

  it("keeps safe diagnostics for rejected input, including format and YAML line number", async () => {
    mockFetch("proxies: []\nproxies: [] # " + sourceUrl);
    const result = await runUpdate("direct");
    expect(result).toMatchObject({
      ok: false,
      activitySaved: true,
      trace: {
        failedAt: "validation",
        attempts: [{ method: "direct", status: 200 }],
        timings: { validation: expect.any(Number) },
      },
      error: { message: expect.stringContaining("重复") },
    });
    expect(JSON.stringify(result)).not.toContain("private-subscription-token");
    mockFetch("subscription expired");
    expect((await runUpdate("direct")).error?.message).toContain(
      "未找到 proxies",
    );
    expect(await (await activity()).text()).not.toContain(
      "private-subscription-token",
    );
  });

  it("records direct and browser failures before relay success, with counts and timings", async () => {
    mockFetch("blocked", 403);
    browserMock.launch.mockRejectedValue(new Error(sourceUrl));
    const response = await runUpdate("auto", {
      BROWSER: {} as Env["BROWSER"],
      UPSTREAM_RELAY: {
        fetch: vi.fn(
          async () =>
            new Response(yaml, {
              headers: {
                "x-vault-relay": "1",
                "x-vault-upstream-host": "example.org",
              },
            }),
        ),
      } as unknown as Fetcher,
    });
    expect(response.ok).toBe(true);
    const log = await (await activity()).text();
    expect(log).not.toContain("private-subscription-token");
    expect(JSON.parse(log).data).toMatchObject([
      {
        state: "success",
        method: "relay",
        nodes: 1,
        trace: {
          mode: "auto",
          bytes: yaml.length,
          inline: 1,
          providers: 0,
          stagingSaved: true,
          settingsSaved: true,
          timings: { fetch: expect.any(Number), publish: expect.any(Number) },
          attempts: [
            { method: "direct", status: 403 },
            { method: "browser", error: "浏览器抓取失败" },
            { method: "relay", status: 200 },
          ],
        },
      },
    ]);
  });

  it("retains known relay codes while rejecting arbitrary header values", async () => {
    for (const code of ["DNS_LOOKUP", "SECRET_NEVER_LOG"]) {
      const result = await runUpdate("relay", {
        UPSTREAM_RELAY: {
          fetch: vi.fn(
            async () =>
              new Response("failed", {
                status: 502,
                headers: { "x-vault-relay-error": code },
              }),
          ),
        } as unknown as Fetcher,
      });
      expect(result.ok).toBe(false);
    }
    const body = await (await activity()).text();
    expect(body).toContain("DNS_LOOKUP");
    expect(body).not.toContain("SECRET_NEVER_LOG");
  });

  it("merges concurrent writes, expires old entries after 7 days, and keeps the newest hundred entries", async () => {
    const bucket = testEnv.SUBSCRIPTION_BUCKET;
    const now = Date.now();
    const base = now - 200_000;
    const add = (index: number, started = base + index * 1000) =>
      updateActivityLog(
        bucket,
        {
          id: String(index),
          slug: "demo",
          started,
          state: "success",
        },
        now,
      );
    await Promise.all([add(1), add(2)]);
    expect(
      (await updateActivityLog(bucket, "read", now)).map((row) => row.id),
    ).toEqual(["2", "1"]);
    // Entries older than 7 days automatically expire on read.
    const eightDaysLater = now + 8 * 24 * 60 * 60 * 1000;
    expect(await updateActivityLog(bucket, "read", eightDaysLater)).toEqual([]);
    // Fresh entries are bounded to 100.
    const freshNow = eightDaysLater + 1000;
    const freshBase = freshNow - 200_000;
    for (let i = 1; i <= 101; i++) {
      await updateActivityLog(
        bucket,
        {
          id: String(i),
          slug: "demo",
          started: freshBase + i * 1000,
          state: "success",
        },
        freshNow,
      );
    }
    const rows = await updateActivityLog(bucket, "read", freshNow);
    expect(rows).toHaveLength(100);
    expect(rows.at(-1)?.id).toBe("2");
    expect(rows[0]?.id).toBe("101");
  });

  it("keeps the published update available if activity storage fails", async () => {
    mockFetch(yaml);
    const put = mockBucket.put.bind(mockBucket);
    vi.spyOn(mockBucket, "put").mockImplementation(
      async (key, value, options) => {
        if (key.startsWith("vault/activity/")) throw Error("storage failure");
        return put(key, value, options);
      },
    );
    expect((await runUpdate("direct")).ok).toBe(true);
    expect(await mockBucket.head("providers/demo/latest.json")).toBeTruthy();
    expect((await activity()).status).toBe(503);
  });

  it("rejects duplicate creates, stale edits and stale file uploads before contacting any exit", async () => {
    mockFetch(yaml);
    const first = await runUpdate("direct");
    expect(first.ok).toBe(true);
    const current = first.data?.versionId;
    if (typeof current !== "string") throw Error("missing initial version");
    const [before] = await storage.getAllProviderMeta(
      testEnv.SUBSCRIPTION_BUCKET,
    );
    expect(before?.sourceRevision).toBeTruthy();
    await storage.saveSourceUrl(
      testEnv.SUBSCRIPTION_BUCKET,
      "demo",
      "https://changed.example/sub",
      undefined,
      "direct",
    );
    vi.stubGlobal("fetch", vi.fn());
    const relay = vi.fn();
    const env = {
      ...testEnv,
      UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher,
    };
    for (const action of ["update", "upload"]) {
      for (const [version, mode, revision] of [
        [current, "direct", before?.sourceRevision],
        ["*", "direct"],
        ["older", "direct"],
        [current, "relay"],
      ] as const) {
        const path = "/api/providers/demo/" + action;
        const request = makeRequest(path, {
          method: "POST",
          token: testEnv.ADMIN_TOKEN,
          body: { sourceUrl, name: "stale", fetchMode: "auto" },
        });
        request.headers.set("X-Vault-Name", "stale");
        request.headers.set("X-Vault-Expected-Version", version);
        request.headers.set("X-Vault-Expected-Mode", mode);
        if (revision) request.headers.set("X-Vault-Expected-Source", revision);
        const result = await readJson((await handleApi(request, env, path))!);
        expect(result.ok).toBe(false);
        expect(result.error?.message).toContain("请刷新后重试");
      }
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(relay).not.toHaveBeenCalled();
    expect(browserMock.launch).not.toHaveBeenCalled();
    mockFetch(yaml);
    const path = "/api/providers/demo/update";
    const req = makeRequest(path, {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { sourceUrl, name: "demo", fetchMode: "direct" },
    });
    req.headers.set("X-Vault-Expected-Version", current);
    req.headers.set("X-Vault-Expected-Mode", "direct");
    expect((await handleApi(req, env, path))!.ok).toBe(true);
  });

  it("blocks stale quick and batch updates before any outbound call", async () => {
    mockFetch(yaml);
    expect((await runUpdate("direct")).ok).toBe(true);
    vi.stubGlobal("fetch", vi.fn());
    const relay = vi.fn();
    const bindings = { UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher };
    for (const stale of [
      { expectedFetchMode: "relay" },
      { expectedFetchMode: "direct", sourceUrl: "https://old.example/key" },
      { expectedFetchMode: "direct", userAgent: "old" },
    ] as const) {
      expect(
        (await runUpdate(undefined, bindings, stale)).error?.message,
      ).toContain("来源设置已变更");
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(relay).not.toHaveBeenCalled();
    mockFetch(yaml);
    expect(
      (await runUpdate(undefined, bindings, { expectedFetchMode: "direct" }))
        .ok,
    ).toBe(true);
  });

  it.each([
    "user@public.example",
    "public.example?token=hidden",
    "127.0.0.1",
    "public.example:443",
  ])("rejects malformed relay host %s before publication", async (host) => {
    const relay = vi.fn(
      async () =>
        new Response(yaml, {
          headers: { "X-Vault-Relay": "1", "X-Vault-Upstream-Host": host },
        }),
    );
    const result = await runUpdate("relay", {
      UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher,
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("hidden");
    expect(await mockBucket.head("providers/demo/latest.json")).toBeFalsy();
  });

  it("carries traffic-only updates from the private HTTP relay through storage to GET and conditional HEAD", async () => {
    const { createRelayServer } = await import("../scripts/upstream-relay.mjs");
    let traffic = "upload=0; download=1; total=100";
    const upstream = vi.fn(
      async () =>
        new Response(yaml, {
          headers: {
            "Subscription-Userinfo": traffic,
            "Profile-Update-Interval": "12",
            "Profile-Web-Page-Url": "https://portal.example",
          },
        }),
    );
    const server = createRelayServer({
      fetchImpl: upstream,
      resolver: async () => [{ address: "8.8.8.8", family: 4 }],
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const { port } = server.address() as { port: number };
      const localFetch = fetch;
      vi.stubGlobal("fetch", vi.fn());
      const bindings = {
        UPSTREAM_RELAY: {
          fetch: (url: string, init: RequestInit) => {
            expect(url).toBe("http://upstream-relay.internal/fetch");
            return localFetch("http://127.0.0.1:" + port + "/fetch", init);
          },
        } as unknown as Fetcher,
      };
      const url = "https://example.com/provider/demo/" + testEnv.DOWNLOAD_TOKEN;
      expect((await runUpdate("relay", bindings)).ok).toBe(true);
      const first = await handleProvider(new Request(url), testEnv, "demo");
      expect(first.headers.get("subscription-userinfo")).toBe(traffic);
      traffic = "upload=0; download=9; total=100";
      expect(
        (await runUpdate(undefined, bindings, { expectedFetchMode: "relay" }))
          .ok,
      ).toBe(true);
      const hit = await handleProvider(
        new Request(url, {
          method: "HEAD",
          headers: { "If-None-Match": first.headers.get("etag")! },
        }),
        testEnv,
        "demo",
      );
      expect(hit.status).toBe(304);
      expect(hit.headers.get("subscription-userinfo")).toBe(traffic);
      expect(hit.headers.get("profile-update-interval")).toBe("12");
      expect(hit.headers.get("profile-web-page-url")).toBe(
        "https://portal.example",
      );
      expect(upstream).toHaveBeenCalledTimes(2);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("stops auto before another exit if the source policy changes", async () => {
    const relay = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await storage.saveSourceUrl(
          testEnv.SUBSCRIPTION_BUCKET,
          "demo",
          sourceUrl,
          undefined,
          "relay",
        );
        return new Response("denied", { status: 403 });
      }),
    );
    const result = await runUpdate("auto", {
      BROWSER: {} as Fetcher,
      UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher,
    });
    expect(result.error?.message).toContain("来源设置已变更");
    expect(browserMock.launch).not.toHaveBeenCalled();
    expect(relay).not.toHaveBeenCalled();
  });
  it("stops a direct redirect when the saved exit changes mid-request", async () => {
    const direct = vi.fn(async () => {
      await storage.saveSourceUrl(
        testEnv.SUBSCRIPTION_BUCKET,
        "demo",
        sourceUrl,
        undefined,
        "relay",
      );
      return new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example/sub" },
      });
    });
    vi.stubGlobal("fetch", direct);
    expect((await runUpdate("direct")).ok).toBe(false);
    expect(direct).toHaveBeenCalledOnce();
  });
  it("rejects plaintext redirects before sending another request", async () => {
    const direct = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://cdn.example/sub" },
        }),
    );
    vi.stubGlobal("fetch", direct);
    expect((await runUpdate("direct")).ok).toBe(false);
    expect(direct).toHaveBeenCalledOnce();
  });
  it.each([200, 206])(
    "does not replace a working subscription with parseable partial content (%s)",
    async (status) => {
      mockFetch(yaml);
      expect((await runUpdate("direct")).ok).toBe(true);
      const original = await mockBucket.head("providers/demo/latest.json");
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(yaml.replace("Test", "Partial"), {
              status,
              headers:
                status === 200 ? { "Content-Range": "bytes 0-120/300" } : {},
            }),
        ),
      );
      expect((await runUpdate("direct")).ok).toBe(false);
      expect(await mockBucket.head("providers/demo/latest.json")).toEqual(
        original,
      );
    },
  );

  it("persists dedicated relay routing without trying direct or browser", async () => {
    const relay = vi.fn(
      async () =>
        new Response(yaml, {
          headers: {
            "X-Vault-Relay": "1",
            "X-Vault-Upstream-Host": "upstream.example.com",
          },
        }),
    );
    const bindings = {
      UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher,
      BROWSER: {} as Fetcher,
    };
    vi.stubGlobal("fetch", vi.fn());
    for (const mode of ["relay", undefined]) {
      expect((await runUpdate(mode, bindings)).data).toMatchObject({
        fetchMethod: "relay",
        settingsSaved: true,
      });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(browserMock.launch).not.toHaveBeenCalled();
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it("enforces explicit routes on failures and rejects unknown routes", async () => {
    const relay = vi.fn().mockRejectedValue(new Error(sourceUrl));
    const bindings = {
      UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher,
      BROWSER: {} as Fetcher,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })),
    );
    expect((await runUpdate("unsupported", bindings)).error?.code).toBe(
      "INVALID_FETCH_MODE",
    );
    expect((await runUpdate("direct", bindings)).error?.message).toContain(
      "HTTP 403",
    );
    expect(relay).not.toHaveBeenCalled();
    expect(browserMock.launch).not.toHaveBeenCalled();
    browserMock.launch.mockRejectedValue(new Error(sourceUrl));
    for (const mode of ["browser", "relay"]) {
      const result = await runUpdate(mode, bindings);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(
        "private-subscription-token",
      );
    }
    expect(fetch).toHaveBeenCalledOnce();
    expect(browserMock.launch).toHaveBeenCalledOnce();
    expect(relay).toHaveBeenCalledOnce();
  });

  it("reports a settings failure separately from a successful publication", async () => {
    mockFetch(yaml);
    const put = mockBucket.put.bind(mockBucket);
    vi.spyOn(mockBucket, "put").mockImplementation(
      async (key, value, options) => {
        if (key.endsWith("/source-url.json")) throw Error("storage failure");
        return put(key, value, options);
      },
    );
    expect(await runUpdate("direct")).toMatchObject({
      ok: true,
      data: { fetchMethod: "direct", settingsSaved: false },
    });
    expect(await mockBucket.head("providers/demo/latest.json")).toBeTruthy();
  });

  it("links successful staging to published raw bytes and retains failed and older originals", async () => {
    const r2 = testEnv.SUBSCRIPTION_BUCKET;
    mockFetch(yaml);
    expect((await runUpdate("direct")).ok).toBe(true);
    const [entry] = await storage.listStaging(r2, "demo");
    expect(entry?.status).toBe("completed");
    expect(
      await mockBucket.head(
        "providers/demo/staging/" + entry!.requestId + ".raw",
      ),
    ).toBeNull();
    expect(await storage.getStagingRaw(r2, "demo", entry!.requestId)).toBe(
      yaml,
    );
    mockFetch("cannot parse");
    expect((await runUpdate("direct")).ok).toBe(false);
    const failed = (await storage.listStaging(r2, "demo")).find(
      (item) => item.status === "failed",
    );
    expect(await storage.getStagingRaw(r2, "demo", failed!.requestId)).toBe(
      "cannot parse",
    );
    await mockBucket.put("providers/demo/staging/legacy.raw", "previous raw");
    expect(await storage.getStagingRaw(r2, "demo", "legacy")).toBe(
      "previous raw",
    );
    await storage.deleteStagingEntry(r2, "demo", entry!.requestId);
    expect(
      (await storage.resolveAndVerifyCurrentProviderBundle(r2, "demo"))
        .providerBytes.length,
    ).toBeGreaterThan(0);
  });

  it("uploads twice, links an upstream and keeps its settings across later manual updates", async () => {
    const r2 = testEnv.SUBSCRIPTION_BUCKET;
    const path = "/api/providers/demo/upload";
    const upload = async (
      text: string,
      env = testEnv,
      token = env.ADMIN_TOKEN,
    ) => {
      const req = new Request("https://vault.example" + path, {
        method: "POST",
        headers: {
          "X-Vault-Name": encodeURIComponent("手动订阅"),
          Authorization: "Bearer " + token,
          "subscription-userinfo": "total=99",
        },
        body: text,
      });
      return readJson((await handleApi(req, env, path))!);
    };
    vi.stubGlobal("fetch", vi.fn());
    expect((await upload(yaml, testEnv, "invalid")).error?.code).toBe(
      "UNAUTHORIZED",
    );
    expect(await upload(yaml)).toMatchObject({
      ok: true,
      data: { fetchMethod: "upload", isNew: true },
    });
    const original = await storage.getLatest(r2, "demo", {
      includeGeneratorVersion: false,
      includeMeta: true,
    });
    expect(original?.meta?.distribution.providerName).toBe("手动订阅");
    expect(original?.meta?.distribution.subscriptionUserinfo).toBeUndefined();
    expect((await upload(yaml.replace("Test", "Second"))).ok).toBe(true);
    const second = (await storage.resolveProviderBundleMetadata(r2, "demo"))
      .meta;
    expect(second.uid).toBe(original?.meta?.uid);
    expect(second.versionId).not.toBe(original?.versionId);
    expect((await upload("not a subscription")).ok).toBe(false);
    expect(
      (await upload(yaml, { ...testEnv, MAX_SOURCE_BYTES: "10" })).ok,
    ).toBe(false);
    expect((await storage.getLatest(r2, "demo"))?.versionId).toBe(
      second.versionId,
    );
    expect(fetch).not.toHaveBeenCalled();
    mockFetch(yaml);
    expect((await runUpdate("direct")).ok).toBe(true);
    const settings = await storage.getProviderSourceSettings(r2, "demo");
    expect(settings).toMatchObject({ fetchMode: "direct", sourceUrl });
    expect((await upload(yaml.replace("Test", "Third"))).ok).toBe(true);
    expect(await storage.getProviderSourceSettings(r2, "demo")).toEqual(
      settings,
    );
    const link = "https://example.com/config/demo/" + testEnv.DOWNLOAD_TOKEN;
    expect(
      await (await handleConfig(new Request(link), testEnv, "demo")).text(),
    ).toContain("Third");
    expect((await runUpdate()).data?.fetchMethod).toBe("direct");
    expect(
      await (await handleConfig(new Request(link), testEnv, "demo")).text(),
    ).toContain("Test");
    expect(
      (await storage.resolveProviderBundleMetadata(r2, "demo")).meta.uid,
    ).toBe(second.uid);
  });

  it("updates a valid provider YAML", async () => {
    const providerYaml = `proxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    mockFetch(providerYaml);

    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });

    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);

    expect(data.ok).toBe(true);
    expect(data!.data!.nodeCount).toBe(1);
    expect(data!.data!.isNew).toBe(true);
    expect(data!.data!.sha256).toBeTruthy();
  });

  it("uses and persists the requested Slclash-compatible User-Agent", async () => {
    const providerYaml = `proxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    mockFetch(providerYaml);
    const userAgent = "SlClash/v2.0.1 clash-verge Platform/android";
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: {
        name: "主订阅",
        sourceUrl: "https://upstream.example.com/sub",
        userAgent,
      },
    });

    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);

    expect(data.ok).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "https://upstream.example.com/sub",
      expect.objectContaining({ headers: { "User-Agent": userAgent } }),
    );
    expect(
      await storage.getSourceUserAgent(
        mockBucket as unknown as R2Bucket,
        "main",
      ),
    ).toBe(userAgent);
  });

  it("uses clash-verge/v2.4.5 as the default User-Agent", async () => {
    mockFetch(
      `proxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`,
    );
    await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
      }),
      testEnv,
      "/api/providers/main/update",
    );

    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "https://upstream.example.com/sub",
      expect.objectContaining({
        headers: { "User-Agent": "clash-verge/v2.4.5" },
      }),
    );
  });

  it("uses direct fetch first when the Browser binding is available", async () => {
    mockFetch(
      `proxies:\n  - name: Direct\n    type: ss\n    server: direct.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`,
    );
    browserMock.launch.mockRejectedValue(
      new Error("Browser must not be used for a successful direct fetch"),
    );

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "Direct 订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      { ...testEnv, BROWSER: {} as Fetcher },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);

    expect(body.ok).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(browserMock.launch).not.toHaveBeenCalled();
  });

  it("times out a direct response body that never completes", async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("proxies:\n"));
      },
      cancel() {
        canceled = true;
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(stream, { status: 200 })),
    );

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "慢响应订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      { ...testEnv, FETCH_TIMEOUT_MS: "20" },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);

    expect(body.ok).toBe(false);
    expect(body.error?.message).toContain("响应体读取超时");
    expect(canceled).toBe(true);
  });

  it("falls back to Browser when direct fetch returns 403", async () => {
    const providerYaml = `proxies:\n  - name: Browser\n    type: ss\n    server: browser.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    const close = vi.fn().mockResolvedValue(undefined);
    const page = {
      setUserAgent: vi.fn().mockResolvedValue(undefined),
      setRequestInterception: vi.fn(),
      on: vi.fn(),
      goto: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue({
        status: 200,
        finalUrl: "https://upstream.example.com/sub",
        headers: { "content-type": "text/yaml" },
        content: providerYaml,
      }),
    };
    browserMock.launch.mockResolvedValue({
      newPage: vi.fn().mockResolvedValue(page),
      close,
    });
    const directFetch = vi
      .fn()
      .mockResolvedValue(new Response("Forbidden", { status: 403 }));
    vi.stubGlobal("fetch", directFetch);

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "Browser 订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      { ...testEnv, BROWSER: {} as Fetcher },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);

    expect(body.ok).toBe(true);
    expect(browserMock.launch).toHaveBeenCalledOnce();
    expect(page.setUserAgent).toHaveBeenCalledWith("clash-verge/v2.4.5");
    expect(directFetch).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("blocks unsafe and over-limit Browser redirects before dispatch, cancels oversized streams", async () => {
    const abort = vi.fn(),
      send = vi.fn(),
      respond = vi.fn();
    const cancel = vi.fn();
    const page = {
      setUserAgent: vi.fn(),
      setRequestInterception: vi.fn(),
      on: vi.fn(),
      goto: vi.fn(),
      evaluate: vi.fn((fn, args) => fn(args)),
    };
    const close = vi.fn();
    browserMock.launch.mockResolvedValue({ newPage: async () => page, close });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4));
        controller.enqueue(new Uint8Array(5));
      },
      cancel,
    });
    const direct = vi
      .fn()
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }))
      .mockResolvedValueOnce(new Response(stream));
    vi.stubGlobal("fetch", direct);
    const path = "/api/providers/demo/update";
    const result = await handleApi(
      makeRequest(path, {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "demo", sourceUrl: "https://upstream.example.com/sub" },
      }),
      { ...testEnv, BROWSER: {} as Fetcher, MAX_SOURCE_BYTES: "8" },
      path,
    );
    expect((await readJson(result!)).error?.message).toContain("403");
    expect(cancel).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(page.setRequestInterception).toHaveBeenCalledWith(true);
    const intercept = page.on.mock.calls[0]![1];
    const request = (target: string, depth: number, navigation = false) =>
      intercept({
        url: () => target,
        redirectChain: () => Array(depth),
        isNavigationRequest: () => navigation,
        method: () => "GET",
        resourceType: () => "fetch",
        abort,
        continue: send,
        respond,
      });
    await request("https://upstream.example.com/", 0, true);
    expect(respond).toHaveBeenCalledOnce();
    await request("https://localhost./", 1);
    await request("http://127.0.0.1/", 2);
    await request("https://example.org/", 4);
    await request("http://cdn.example/sub", 1);
    expect(abort).toHaveBeenCalledTimes(4);
    expect(send).not.toHaveBeenCalled();
    await request("https://example.org/", 3);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([401, 429])(
    "stops automatic fallback and reports HTTP %d even after direct 403",
    async (status) => {
      const relay = vi.fn(
        async () =>
          new Response(null, {
            status,
            headers: {
              "X-Vault-Relay": "1",
              "X-Vault-Upstream-Host": "upstream.example.com",
            },
          }),
      );
      const bindings = {
        UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher,
      };
      const page = {
        setUserAgent: vi.fn(),
        setRequestInterception: vi.fn(),
        on: vi.fn(),
        goto: vi.fn(),
        evaluate: vi.fn().mockResolvedValue({
          status,
          finalUrl: sourceUrl,
          headers: {},
          content: "",
        }),
      };
      browserMock.launch.mockResolvedValue({
        newPage: async () => page,
        close: vi.fn(),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("Forbidden", { status: 403 })),
      );
      expect(
        (await runUpdate("auto", { ...bindings, BROWSER: {} as Fetcher })).error
          ?.message,
      ).toContain("HTTP " + status);
      expect(relay).not.toHaveBeenCalled();
      expect((await runUpdate("auto", bindings)).error?.message).toContain(
        "HTTP " + status,
      );
      expect(relay).toHaveBeenCalledOnce();
    },
  );

  it("retains the direct 403 and closes a non-ok fallback relay response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })),
    );
    const upstream = new Response("unavailable", {
      status: 502,
      headers: {
        "x-vault-relay": "1",
        "x-vault-upstream-host": "upstream.example.com",
      },
    });
    const cancel = vi.spyOn(upstream.body!, "cancel");
    const relay = vi.fn().mockResolvedValue(upstream);
    const path = "/api/providers/demo/update";
    const result = await handleApi(
      makeRequest(path, {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "demo", sourceUrl: "https://upstream.example.com/sub" },
      }),
      { ...testEnv, UPSTREAM_RELAY: { fetch: relay } as unknown as Fetcher },
      path,
    );
    expect((await readJson(result!)).error?.message).toContain("403");
    expect(relay.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("keeps the direct 403 result when Browser fallback fails", async () => {
    browserMock.launch.mockRejectedValue(new Error("browser unavailable"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })),
    );

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "回退订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      { ...testEnv, BROWSER: {} as Fetcher },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);

    expect(body.ok).toBe(false);
    expect(body.error?.message).toContain("HTTP 403");
    expect(browserMock.launch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith(
      "provider-fetch:browser-failed",
      expect.objectContaining({ slug: "main", errorType: "Error" }),
    );
  });

  it("uses the private relay after direct and Browser requests return 403", async () => {
    const providerYaml = `proxies:\n  - name: Relay\n    type: ss\n    server: relay.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    const close = vi.fn().mockResolvedValue(undefined);
    browserMock.launch.mockResolvedValue({
      newPage: vi.fn().mockResolvedValue({
        setUserAgent: vi.fn().mockResolvedValue(undefined),
        setRequestInterception: vi.fn(),
        on: vi.fn(),
        goto: vi.fn().mockResolvedValue(undefined),
        evaluate: vi.fn().mockResolvedValue({
          status: 403,
          finalUrl: "https://upstream.example.com/sub",
          headers: { "content-type": "text/html" },
          content: "Forbidden",
        }),
      }),
      close,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })),
    );
    const relayFetch = vi.fn().mockResolvedValue(
      new Response(providerYaml, {
        status: 200,
        headers: {
          "Content-Type": "text/yaml",
          "Subscription-Userinfo": "upload=0; download=0; total=1",
          "X-Vault-Relay": "1",
          "X-Vault-Upstream-Host": "upstream.example.com",
        },
      }),
    );

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "Relay 订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      {
        ...testEnv,
        BROWSER: {} as Fetcher,
        UPSTREAM_RELAY: { fetch: relayFetch } as unknown as Fetcher,
      },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);
    const relayRequest = JSON.parse(
      (relayFetch.mock.calls[0]?.[1] as RequestInit).body as string,
    );

    expect(body.ok).toBe(true);
    expect(body.data?.nodeCount).toBe(1);
    expect(body.data?.sourceHost).toBe("upstream.example.com");
    expect(relayRequest).toMatchObject({
      url: "https://upstream.example.com/sub",
      userAgent: "clash-verge/v2.4.5",
      maxBytes: 5242880,
      maxRedirects: 3,
      timeoutMs: 20000,
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("uses the private relay when Browser Run is not configured", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })),
    );
    const relayFetch = vi.fn().mockResolvedValue(
      new Response(
        "proxies:\n  - name: Relay\n    type: ss\n    server: relay.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret",
        {
          status: 200,
          headers: {
            "X-Vault-Relay": "1",
            "X-Vault-Upstream-Host": "upstream.example.com",
          },
        },
      ),
    );

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "Relay 订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      {
        ...testEnv,
        UPSTREAM_RELAY: { fetch: relayFetch } as unknown as Fetcher,
      },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);

    expect(body.ok).toBe(true);
    expect(relayFetch).toHaveBeenCalledOnce();
    expect(browserMock.launch).not.toHaveBeenCalled();
  });

  it("never exposes an upstream subscription token in 403 diagnostics", async () => {
    const secretToken = "private-subscription-token";
    const sourceUrl = `https://upstream.example.com/api/sub/${secretToken}?user=42`;
    browserMock.launch.mockRejectedValue(new Error("browser unavailable"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })),
    );

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "脱敏诊断", sourceUrl },
      }),
      { ...testEnv, BROWSER: {} as Fetcher },
      "/api/providers/main/update",
    );
    const body = await readJson(response!);
    const diagnostics = JSON.stringify([
      body,
      warning.mock.calls,
      info.mock.calls,
    ]);

    expect(body.ok).toBe(false);
    expect(body.error?.message).toContain("HTTP 403");
    expect(diagnostics).not.toContain(secretToken);
    expect(diagnostics).not.toContain(sourceUrl);
    expect(diagnostics).not.toContain("Forbidden");
  });

  it("rejects a User-Agent containing header injection", async () => {
    mockFetch("proxies: []");
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: {
        name: "主订阅",
        sourceUrl: "https://upstream.example.com/sub",
        userAgent: "clash-verge\r\nX-Injected: yes",
      },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);

    expect(data.ok).toBe(false);
    expect(data.error?.message).toContain("User-Agent");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("extracts proxies from full Clash config", async () => {
    const clashConfig = `mixed-port: 7890\ndns:\n  enable: true\nproxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret\n  - name: US-01\n    type: vmess\n    server: us.example.com\n    port: 443\n    uuid: 11111111-1111-1111-1111-111111111111\n    cipher: auto\nproxy-groups:\n  - name: auto\n    type: url-test`;
    mockFetch(clashConfig);

    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });

    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);

    expect(data.ok).toBe(true);
    expect(data!.data!.nodeCount).toBe(2);
  });

  it("converts a Base64 URI subscription into published Mihomo artifacts", async () => {
    const credentials = Buffer.from("aes-128-gcm:secret").toString("base64");
    const links = [
      `ss://${credentials}@ss.example.com:443#SS`,
      "trojan://secret@trojan.example.com:443#Trojan",
    ].join("\n");
    mockFetch(Buffer.from(links).toString("base64"));

    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "URI 订阅",
          sourceUrl: "https://upstream.example.com/sub",
        },
      }),
      testEnv,
      "/api/providers/main/update",
    );
    const body = await readJson(response!);
    expect(body.ok).toBe(true);
    expect(body.data?.nodeCount).toBe(2);

    const provider = await handleProvider(
      makeRequest(`/provider/main/${testEnv.DOWNLOAD_TOKEN}`),
      testEnv,
      "main",
    );
    const yaml = await provider.text();
    expect(yaml).toContain("name: SS");
    expect(yaml).toContain("name: Trojan");
  });

  it("converts a SIP008 subscription into a published SS provider", async () => {
    mockFetch(
      JSON.stringify({
        version: 1,
        servers: [
          {
            id: "sip008-1",
            remarks: "SIP008",
            server: "sip008.example.com",
            server_port: 443,
            method: "aes-128-gcm",
            password: "secret",
          },
        ],
      }),
    );
    const response = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: {
          name: "SIP008 订阅",
          sourceUrl: "https://upstream.example.com/sip008.json",
        },
      }),
      testEnv,
      "/api/providers/main/update",
    );
    const body = await readJson(response!);
    expect(body.ok).toBe(true);
    expect(body.data?.nodeCount).toBe(1);
  });

  it("downloads a historical full runtime config", async () => {
    const clashConfig = `mixed-port: 7890\nproxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret\nproxy-groups:\n  - name: auto\n    type: select\n    proxies: [HK-01]\nrules:\n  - MATCH,auto`;
    mockFetch(clashConfig);
    const update = await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
      }),
      testEnv,
      "/api/providers/main/update",
    );
    const updateBody = await readJson(update!);
    const versionId = updateBody.data!.versionId as string;
    const response = await handleApi(
      makeRequest(`/api/providers/main/versions/${versionId}/yaml`, {
        token: testEnv.ADMIN_TOKEN,
      }),
      testEnv,
      `/api/providers/main/versions/${versionId}/yaml`,
    );

    expect(response!.status).toBe(200);
    expect(response!.headers.get("Content-Disposition")).toContain(
      "-config.yaml",
    );
    const yaml = await response!.text();
    expect(yaml).toContain("mixed-port: 7890");
    expect(yaml).toContain("proxy-groups:");
    expect(yaml).toContain("rules:");
  });

  it("rejects empty file", async () => {
    mockFetch("");
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
    expect(data!.error!.message).toContain("空");
  });

  it("rejects HTML page", async () => {
    mockFetch("<!DOCTYPE html><html><body>Login</body></html>");
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
    expect(data!.error!.message).toContain("HTML");
  });

  it("rejects YAML with no nodes", async () => {
    mockFetch("proxies: []");
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
    expect(data!.error!.message).toContain("没有发现有效节点");
  });

  it("rejects invalid YAML", async () => {
    mockFetch(
      "proxies: [\n  { name: test, type: ss, server: example.com,\n  { name: test2, type: ss, server: example2.com }",
    );
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
  });

  it("rejects private addresses", async () => {
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "http://10.0.0.1/secret" },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
    expect(data!.error!.message).toContain("私有地址");
  });

  it("rejects unauthorized admin requests", async () => {
    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      body: { name: "主订阅", sourceUrl: "https://example.com/sub" },
    });
    const resp = await handleApi(req, testEnv, "/api/providers/main/update");
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
    expect(data!.error!.code).toBe("UNAUTHORIZED");
  });

  it("rejects wrong download token", async () => {
    const providerYaml = `proxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    mockFetch(providerYaml);
    const updateReq = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    await handleApi(updateReq, testEnv, "/api/providers/main/update");

    const downloadReq = makeRequest("/provider/main/wrong-token");
    const resp = await handleProvider(downloadReq, testEnv, "main");
    const data = await readJson(resp);
    expect(data.ok).toBe(false);
    expect(data!.error!.message).toContain("Token");
  });

  it("creates same SHA-256 only once (dedup)", async () => {
    const providerYaml = `proxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    mockFetch(providerYaml);
    const req1 = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp1 = await handleApi(req1, testEnv, "/api/providers/main/update");
    const data1 = await readJson(resp1!);

    const req2 = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp2 = await handleApi(req2, testEnv, "/api/providers/main/update");
    const data2 = await readJson(resp2!);

    expect(data1.ok).toBe(true);
    expect(data1!.data!.isNew).toBe(true);
    expect(data2.ok).toBe(true);
    expect(data2!.data!.isNew).toBe(false);
  });
});

describe("provider ordering", () => {
  beforeEach(() => {
    mockBucket.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("persists an exact order and returns the list in that order", async () => {
    mockFetch(
      `proxies:\n  - name: node\n    type: ss\n    server: example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`,
    );
    for (const slug of ["alpha", "beta"]) {
      await handleApi(
        makeRequest(`/api/providers/${slug}/update`, {
          method: "POST",
          token: testEnv.ADMIN_TOKEN,
          body: { name: slug, sourceUrl: `https://${slug}.example.com/sub` },
        }),
        testEnv,
        `/api/providers/${slug}/update`,
      );
    }

    const save = await handleApi(
      makeRequest("/api/providers/order", {
        method: "PUT",
        token: testEnv.ADMIN_TOKEN,
        body: { slugs: ["beta", "alpha"] },
      }),
      testEnv,
      "/api/providers/order",
    );
    expect((await readJson(save!)).ok).toBe(true);

    const list = await handleApi(
      makeRequest("/api/providers", { token: testEnv.ADMIN_TOKEN }),
      testEnv,
      "/api/providers",
    );
    const body = (await list!.json()) as { data: Array<{ slug: string }> };
    expect(body.data.map((provider) => provider.slug)).toEqual([
      "beta",
      "alpha",
    ]);
  });

  it("returns 409 when another writer changes the order during save", async () => {
    const put = mockBucket.put.bind(mockBucket);
    const race = vi
      .spyOn(mockBucket, "put")
      .mockImplementation(async (key, value, options) => {
        if (key === "vault/provider-order.json")
          await put(key, JSON.stringify({ schemaVersion: 1, slugs: ["new"] }));
        return put(key, value, options);
      });
    try {
      const path = "/api/providers/order";
      const response = await handleApi(
        makeRequest(path, {
          method: "PUT",
          token: testEnv.ADMIN_TOKEN,
          body: { slugs: [] },
        }),
        testEnv,
        path,
      );
      expect(response!.status).toBe(409);
      expect((await readJson(response!)).error?.code).toBe("ORDER_CONFLICT");
      expect(
        await storage.getProviderOrder(testEnv.SUBSCRIPTION_BUCKET),
      ).toEqual(["new"]);
    } finally {
      race.mockRestore();
    }
  });

  it("rejects stale or incomplete ordering requests", async () => {
    mockFetch(
      `proxies:\n  - name: node\n    type: ss\n    server: example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`,
    );
    await handleApi(
      makeRequest("/api/providers/alpha/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "alpha", sourceUrl: "https://alpha.example.com/sub" },
      }),
      testEnv,
      "/api/providers/alpha/update",
    );
    const response = await handleApi(
      makeRequest("/api/providers/order", {
        method: "PUT",
        token: testEnv.ADMIN_TOKEN,
        body: { slugs: [] },
      }),
      testEnv,
      "/api/providers/order",
    );
    expect(response!.status).toBe(409);
  });
});

describe("provider download", () => {
  beforeEach(() => {
    mockBucket.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns YAML with correct headers", async () => {
    const providerYaml = `proxies:\n  - name: HK-01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    mockFetch(providerYaml, 200, {
      "subscription-userinfo": "upload=0; download=123; total=456; expire=789",
      "profile-update-interval": "24",
    });

    const req = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    await handleApi(req, testEnv, "/api/providers/main/update");

    const downloadReq = makeRequest("/provider/main/" + testEnv.DOWNLOAD_TOKEN);
    const resp = await handleProvider(downloadReq, testEnv, "main");

    expect(resp.status).toBe(200);
    expect(resp.headers.get("Content-Type")).toContain("text/yaml");
    expect(resp.headers.get("ETag")).toBeTruthy();
    expect(resp.headers.get("Cache-Control")).toBe("no-store");
    expect(resp.headers.get("subscription-userinfo")).toBeTruthy();
  });
});

describe("rollback", () => {
  beforeEach(() => {
    mockBucket.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("rolls back to a previous version", async () => {
    const yaml1 = `proxies:\n  - name: HK-01\n    type: ss\n    server: hk1.example.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret`;
    mockFetch(yaml1);
    const req1 = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub" },
    });
    const resp1 = await handleApi(req1, testEnv, "/api/providers/main/update");
    const data1 = await readJson(resp1!);
    const v1Id = data1!.data!.versionId as string;

    const yaml2 = `proxies:\n  - name: US-01\n    type: vmess\n    server: us1.example.com\n    port: 443\n    uuid: 11111111-1111-1111-1111-111111111111\n    cipher: auto`;
    mockFetch(yaml2);
    const req2 = makeRequest("/api/providers/main/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "主订阅", sourceUrl: "https://upstream.example.com/sub2" },
    });
    await handleApi(req2, testEnv, "/api/providers/main/update");

    const rollbackReq = makeRequest("/api/providers/main/rollback", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { versionId: v1Id },
    });
    const rollbackResp = await handleApi(
      rollbackReq,
      testEnv,
      "/api/providers/main/rollback",
    );
    const rollbackData = await readJson(rollbackResp!);

    expect(rollbackData.ok).toBe(true);
    expect(rollbackData!.data!.versionId).toBe(v1Id);

    const downloadReq = makeRequest("/provider/main/" + testEnv.DOWNLOAD_TOKEN);
    const downloadResp = await handleProvider(downloadReq, testEnv, "main");
    const yaml = await downloadResp.text();

    expect(yaml).toContain("HK-01");
    expect(yaml).not.toContain("US-01");
  });
});

describe("provider removal", () => {
  beforeEach(() => {
    mockBucket.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("removes the provider from the active list while retaining history", async () => {
    mockFetch(
      "proxies:\n  - name: test\n    type: ss\n    server: s.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret",
    );
    await handleApi(
      makeRequest("/api/providers/main/update", {
        method: "POST",
        token: testEnv.ADMIN_TOKEN,
        body: { name: "Main", sourceUrl: "https://example.com/sub" },
      }),
      testEnv,
      "/api/providers/main/update",
    );

    await handleApi(
      makeRequest("/api/providers/main", {
        method: "DELETE",
        token: testEnv.ADMIN_TOKEN,
      }),
      testEnv,
      "/api/providers/main",
    );

    const list = await handleApi(
      makeRequest("/api/providers", { token: testEnv.ADMIN_TOKEN }),
      testEnv,
      "/api/providers",
    );
    expect((await readJson(list!)).data).toEqual([]);
    expect(
      await storage.listVersions(mockBucket as unknown as R2Bucket, "main"),
    ).not.toHaveLength(0);
  });
});

describe("slug traversal", () => {
  beforeEach(() => {
    mockBucket.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("rejects path traversal in slug", async () => {
    mockFetch(
      "proxies:\n  - name: test\n    type: ss\n    server: s.com\n    port: 443\n    cipher: aes-128-gcm\n    password: secret",
    );
    const req = makeRequest("/api/providers/%2e%2e%2fadmin/update", {
      method: "POST",
      token: testEnv.ADMIN_TOKEN,
      body: { name: "test", sourceUrl: "https://example.com/sub" },
    });
    const resp = await handleApi(
      req,
      testEnv,
      "/api/providers/..%2fadmin/update",
    );
    const data = await readJson(resp!);
    expect(data.ok).toBe(false);
    expect(data!.error!.code).toBe("INVALID_SLUG");
  });
});
