import { updateProvider } from "../src/services/updater.ts";
import { resolveProviderBundleMetadata } from "../src/services/storage.ts";
import { vi } from "vitest";
vi.mock("@cloudflare/puppeteer", () => ({ default: { launch: vi.fn() } }));
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import jsYaml from "js-yaml";
import { handleApi } from "../src/routes/api.ts";
import {
  getSourceUrl,
  saveWebDAVConfig,
  getProviderSelection,
} from "../src/services/storage.ts";
import { handleConfig } from "../src/routes/config.ts";
import { describe, expect, it } from "vitest";
import { buildUnifiedExport } from "../src/services/unified-export.ts";
import {
  executeUnifiedImport,
  parseUnifiedImport,
} from "../src/services/unified-import.ts";
import type { Env } from "../src/types.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const baseUrl = process.env.VAULT_CROSS_ORIGIN || "https://vault.example";

class MemoryBucket {
  private readonly values = new Map<string, Uint8Array>();
  private readonly etags = new Map<string, string>();
  private sequence = 0;

  async get(key: string) {
    const value = this.values.get(key);
    if (!value) return null;
    const copy = value.slice();
    return {
      key,
      etag: this.etags.get(key)!,
      size: copy.length,
      async text() {
        return decoder.decode(copy);
      },
      async json() {
        return JSON.parse(decoder.decode(copy));
      },
      async arrayBuffer() {
        return copy.buffer.slice(
          copy.byteOffset,
          copy.byteOffset + copy.byteLength,
        );
      },
    };
  }

  async head(key: string) {
    const value = this.values.get(key);
    return value
      ? { key, etag: this.etags.get(key)!, size: value.length }
      : null;
  }

  async put(
    key: string,
    body: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } },
  ) {
    const current = this.etags.get(key);
    if (options?.onlyIf?.etagDoesNotMatch === "*" && current !== undefined)
      return null;
    if (
      options?.onlyIf?.etagMatches !== undefined &&
      options.onlyIf.etagMatches !== current
    )
      return null;
    const bytes =
      typeof body === "string"
        ? encoder.encode(body)
        : new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
    const etag = `etag-${++this.sequence}`;
    this.values.set(key, bytes);
    this.etags.set(key, etag);
    return { key, etag };
  }

  async list(options?: { prefix?: string; delimiter?: string }) {
    const prefix = options?.prefix ?? "";
    const delimiter = options?.delimiter ?? "";
    const keys = [...this.values.keys()].filter((key) =>
      key.startsWith(prefix),
    );
    if (!delimiter)
      return {
        objects: keys.map((key) => ({ key })),
        delimitedPrefixes: [],
        truncated: false,
      };
    const prefixes = new Set<string>();
    const objects: Array<{ key: string }> = [];
    for (const key of keys) {
      const rest = key.slice(prefix.length);
      const index = rest.indexOf(delimiter);
      if (index < 0) objects.push({ key });
      else prefixes.add(prefix + rest.slice(0, index + 1));
    }
    return {
      objects,
      delimitedPrefixes: [...prefixes],
      truncated: false,
    };
  }
}

function parseStoredZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (
    offset + 30 <= bytes.length &&
    view.getUint32(offset, true) === 0x04034b50
  ) {
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const dataOffset = offset + 30 + nameLength + extraLength;
    const name = decoder.decode(
      bytes.slice(offset + 30, offset + 30 + nameLength),
    );
    files.set(name, bytes.slice(dataOffset, dataOffset + compressedSize));
    offset = dataOffset + compressedSize;
  }
  return files;
}

describe("real Slclash -> Worker client policy roundtrip", () => {
  it("lists and restores SlClash and Worker WebDAV archives in their shared directory", async () => {
    const bucket = new MemoryBucket() as unknown as R2Bucket;
    const env = {
      SUBSCRIPTION_BUCKET: bucket,
      ADMIN_TOKEN: "test-admin",
      INSTANCE_SECRET: "test-webdav-instance-secret-0123456789",
      DOWNLOAD_TOKEN: "fixed-token",
      PUBLIC_BASE_URL: baseUrl,
    } as Env;
    const dav = "https://dav.example/dav";
    const dir = "/clash-verge-rev-backup";
    const android = "O-android-backup-20260101200000.zip";
    const input = readFileSync(
      process.env.SLCLASH_CROSS_INPUT ||
        "test/fixtures/slclash-client-policy-v1.zip",
    );
    const remote = new Map<string, Blob>([[android, new Blob([input])]]);
    await saveWebDAVConfig(
      bucket,
      {
        url: dav,
        username: "test",
        password: "test",
        remotePath: dir + "/worker-backup.zip",
      },
      env.INSTANCE_SECRET,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        expect(url.startsWith(dav + dir)).toBe(true);
        const name = url.slice((dav + dir + "/").length);
        switch (init.method) {
          case "MKCOL":
            return new Response(null, { status: 405 });
          case "PUT":
            remote.set(name, init.body as Blob);
            return new Response(null, { status: 201 });
          case "GET":
            return new Response(remote.get(name)!, {
              status: remote.has(name) ? 200 : 404,
            });
          case "PROPFIND":
            return new Response(
              '<d:multistatus xmlns:d="DAV:">' +
                Array.from(
                  remote.keys(),
                  (file) =>
                    "<d:response><d:href>/dav" +
                    dir +
                    "/" +
                    file +
                    "</d:href></d:response>",
                ).join("") +
                "</d:multistatus>",
              { status: 207 },
            );
          default:
            throw Error("Unexpected WebDAV method");
        }
      }),
    );
    const call = async (action: string, fileName?: string) => {
      const path = "/api/webdav/" + action;
      const req = new Request(baseUrl + path, {
        method: action === "list" ? "GET" : "POST",
        headers: { Authorization: "Bearer test-admin" },
        body: fileName ? JSON.stringify({ fileName }) : undefined,
      });
      const response = await handleApi(req, env, path);
      return response!.json() as Promise<{
        ok: boolean;
        files: { name: string }[];
        data: { providers: unknown[] };
      }>;
    };
    try {
      expect((await call("pull", android)).data.providers).toHaveLength(3);
      const before = await getProviderSelection(bucket);
      expect(before.currentUid).toBe("R10000001");
      expect((await call("push")).ok).toBe(true);
      const names = (await call("list")).files.map((f) => f.name);
      expect(names).toContain(android);
      const worker = names.find((f) => /^O-worker-backup-\d{14}\.zip$/.test(f));
      expect(worker).toBeTruthy();
      await bucket.put(
        "vault/provider-order.json",
        JSON.stringify({ slugs: [] }),
      );
      expect((await call("pull", worker)).data.providers).toHaveLength(3);
      expect(await getProviderSelection(bucket)).toEqual(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("imports, publishes and exports exact boolean/minute policies", async () => {
    const fixture = new Uint8Array(
      readFileSync(
        resolve(
          process.env.SLCLASH_CROSS_INPUT ||
            "test/fixtures/slclash-client-policy-v1.zip",
        ),
      ),
    );
    const bucket = new MemoryBucket();
    const plan = await parseUnifiedImport(fixture, baseUrl);
    expect(
      plan.providers.map(
        (provider) => provider.publishInput.distribution.clientUpdatePolicy,
      ),
    ).toEqual([
      { allowAutoUpdate: false, updateIntervalMinutes: 60 },
      { allowAutoUpdate: true, updateIntervalMinutes: 1440 },
      { allowAutoUpdate: false, updateIntervalMinutes: 1440 },
    ]);
    await executeUnifiedImport(bucket as unknown as R2Bucket, plan);

    const env = {
      SUBSCRIPTION_BUCKET: bucket as unknown as R2Bucket,
      ADMIN_TOKEN: "test-admin",
      DOWNLOAD_TOKEN: "fixed-token",
      PUBLIC_BASE_URL: baseUrl,
    } as Env;
    const exported = await buildUnifiedExport(
      bucket as unknown as R2Bucket,
      env,
    );
    const bytes = new Uint8Array(
      await new Response(exported.stream).arrayBuffer(),
    );
    const files = parseStoredZip(bytes);
    const profiles = jsYaml.load(
      decoder.decode(files.get("profiles.yaml")!),
    ) as {
      current: string;
      items: Array<{
        uid: string;
        url: string;
        name: string;
        option: { allow_auto_update: boolean; update_interval: number };
      }>;
    };
    expect(
      Object.fromEntries(
        profiles.items.map((item) => [item.name, item.option]),
      ),
    ).toEqual({
      "Worker Profile": { allow_auto_update: false, update_interval: 60 },
      "Slclash Remote": { allow_auto_update: true, update_interval: 1440 },
      备用: { allow_auto_update: false, update_interval: 1440 },
    });
    expect(profiles.current).toBe("R10000001");
    expect(profiles.items.map((i) => i.uid)).toEqual(
      plan.providers.map((p) => p.profileUid),
    );
    const returned = process.env.SLCLASH_CROSS_RETURN;
    if (returned) {
      const next = await parseUnifiedImport(
        new Uint8Array(readFileSync(returned)),
        baseUrl,
      );
      expect(next.currentUid).toBe(plan.currentUid);
      expect(
        next.providers.map((p) => [
          p.slug,
          p.profileUid,
          p.publishInput.subscriptionId,
          p.publishInput.profileYaml,
          p.publishInput.distribution.clientUpdatePolicy,
        ]),
      ).toEqual(
        plan.providers.map((p) => [
          p.slug,
          p.profileUid,
          p.publishInput.subscriptionId,
          p.publishInput.profileYaml,
          p.publishInput.distribution.clientUpdatePolicy,
        ]),
      );
      expect(next.providers.every((p) => !p.sourceUrl)).toBe(true);
      await executeUnifiedImport(env.SUBSCRIPTION_BUCKET, next);
    }
    for (const [index, provider] of plan.providers.entries()) {
      expect(await getSourceUrl(env.SUBSCRIPTION_BUCKET, provider.slug)).toBe(
        provider.sourceUrl ?? null,
      );
      const url = profiles.items[index]!.url;
      expect(url).toBe(baseUrl + "/config/" + provider.slug + "/fixed-token");
      const res = await handleConfig(new Request(url), env, provider.slug);
      expect(await res.text()).toBe(provider.publishInput.profileYaml);
      const unchanged = await handleConfig(
        new Request(url, {
          headers: { "If-None-Match": res.headers.get("etag")! },
        }),
        env,
        provider.slug,
      );
      expect(unchanged.status).toBe(304);
    }
    const remote =
      plan.providers.find((p) => p.sourceUrl) ?? plan.providers[1]!;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            "proxies: [{name: refreshed, type: trojan, server: updated.example, port: 443, password: testing}]",
          ),
      ),
    );
    try {
      await updateProvider(
        env.SUBSCRIPTION_BUCKET,
        remote.slug,
        remote.sourceUrl ?? "https://upstream.example/renewed",
        remote.publishInput.distribution.providerName,
        env,
      );
      const meta = (
        await resolveProviderBundleMetadata(
          env.SUBSCRIPTION_BUCKET,
          remote.slug,
        )
      ).meta;
      expect(meta.uid).toBe(remote.profileUid);
      expect(meta.distribution.clientUpdatePolicy).toEqual(
        remote.publishInput.distribution.clientUpdatePolicy,
      );
      const refreshed = await handleConfig(
        new Request(baseUrl + "/config/" + remote.slug + "/fixed-token"),
        env,
        remote.slug,
      );
      expect(await refreshed.text()).toContain("refreshed");
    } finally {
      vi.unstubAllGlobals();
    }
    const output = process.env.WORKER_CROSS_FIXTURE_OUT;
    if (output) writeFileSync(output, bytes);
  });
});
