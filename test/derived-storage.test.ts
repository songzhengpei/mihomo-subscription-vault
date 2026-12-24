import { describe, expect, it, vi } from "vitest";
import {
  publishDerived,
  readDerivedDns,
  readDerivedManifest,
  readProviderBody,
  readShadowrocketBody,
  readVerifiedProvider,
  verifyDependenciesCurrent,
  type DependencyFingerprint,
  type DerivedInput,
} from "../src/services/derived-storage.ts";
import {
  deleteProviderVersion,
  recordStaging,
  managedProfileKey,
  derivedVersionPrefix,
  getVersionKeys,
  publishProviderVersion,
  readVerifiedRaw,
  sha256Hex,
} from "../src/services/storage.ts";
import { fixture, MemoryBucket } from "./shadowrocket-fixture.ts";
import { updateProvider } from "../src/services/updater.ts";
import { handleProvider } from "../src/routes/provider.ts";
import { handleShadowrocket } from "../src/routes/shadowrocket.ts";

vi.mock("@cloudflare/puppeteer", () => ({ default: {} }));

const input: DerivedInput = {
  slug: "imm",
  subscriptionId: "airport",
  uid: "R00112233",
  baseVersionId: "v1",
  baseMetaSha256: "a".repeat(64),
  rendererVersion: "1",
  policyVersion: "1",
  inputFingerprint: "b".repeat(64),
  dependencies: [],
};
const prefix = "vault/derived/v1/imm/v1/";
const current = prefix + "current.json";
const isCurrent = async () => true;
const render = (value: string) => ({
  base64: btoa(value),
  exportedCount: value ? 1 : 0,
  skippedCount: 1,
  skippedReasons: { unsupported: 1 },
});
function latch() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

describe("derived snapshot CAS", () => {
  it.each([false, true])(
    "does not let a slow old DNS result replace the winner (existing manifest %s)",
    async (existing) => {
      const { bucket } = new MemoryBucket();
      if (existing)
        await publishDerived(
          bucket,
          input,
          async () => render("original"),
          isCurrent,
        );
      const captured = latch(),
        finish = latch();
      const slow = publishDerived(
        bucket,
        input,
        async (previous) => {
          captured.release();
          await finish.pending;
          expect(!!previous).toBe(existing);
          return { ...render("old"), dns: [{ ip: "1.1.1.1" }] };
        },
        isCurrent,
      );
      await captured.pending;
      const winner = await publishDerived(
        bucket,
        input,
        async () => ({
          ...render("new"),
          dns: [{ ip: "8.8.8.8" }],
          expiresAt: 0,
        }),
        isCurrent,
      );
      const winnerTag = (await bucket.head(current))!.etag;
      finish.release();
      expect(await slow).toEqual(winner);
      expect((await bucket.head(current))?.etag).toBe(winnerTag);
      const committed = (await readDerivedManifest(bucket, input))!;
      expect(await readDerivedDns(bucket, committed)).toEqual([
        { ip: "8.8.8.8" },
      ]);
      expect(
        new TextDecoder().decode(
          (await readShadowrocketBody(bucket, committed))!,
        ),
      ).toBe(btoa("new"));
    },
  );

  it("aborts if the base pointer changes during rendering", async () => {
    const { bucket } = new MemoryBucket();
    await expect(
      publishDerived(
        bucket,
        input,
        async () => render("old"),
        async () => false,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await bucket.head(current)).toBeNull();
  });

  it("bounds retries without taking a new CAS baseline", async () => {
    const store = new MemoryBucket();
    const orig = store.put.bind(store);
    const put = vi
      .spyOn(store, "put")
      .mockImplementation(async (key, ...args) =>
        key === current ? null : orig(key, ...args),
      );
    await expect(
      publishDerived(store.bucket, input, async () => render("old"), isCurrent),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const attempts = put.mock.calls.filter(([key]) => key === current);
    expect(attempts).toHaveLength(3);
    for (const [, , opts] of attempts)
      expect(opts?.onlyIf).toEqual({ etagDoesNotMatch: "*" });
  });

  it("distinguishes R2 throttling from a CAS miss", async () => {
    const store = new MemoryBucket();
    const put = vi.spyOn(store, "put").mockRejectedValue({ status: 429 });
    await expect(
      publishDerived(
        store.bucket,
        input,
        async () => render("anything"),
        isCurrent,
      ),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(put).toHaveBeenCalledTimes(1);
  });
});

describe("derived integrity", () => {
  it.each(["provider", "sr/sub"])(
    "fails closed for %s GET, HEAD and conditional HEAD without checksum, then repairs via CAS",
    async (kind) => {
      const { store, env } = fixture();
      const yaml =
        "proxies: [{name: HK, type: trojan, server: a.example, password: pw, port: 443}]\n";
      const rebuild = () =>
        updateProvider(
          store.bucket,
          "main",
          { body: new Response(yaml).body! },
          "main",
          env,
        );
      const { meta } = await rebuild();
      const read = (method: string, etag?: string) =>
        (kind === "provider" ? handleProvider : handleShadowrocket)(
          new Request(
            "https://vault.example/" + kind + "/main/download-token",
            { method, headers: etag ? { "If-None-Match": etag } : {} },
          ),
          env,
          "main",
        );
      const response = await read("GET");
      expect(response.status).toBe(200);
      const etag = response.headers.get("ETag")!;
      const body = await response.text();
      const key =
        derivedVersionPrefix("main", meta.versionId) +
        "bodies/" +
        (await sha256Hex(body)) +
        (kind === "provider" ? ".yaml" : ".txt");
      const damaged = await store.put(key, body);
      const put = vi.spyOn(store, "put");
      for (const method of ["HEAD", "GET"]) {
        expect((await read(method)).status).toBe(500);
        expect((await read(method, etag)).status).toBe(500);
      }
      expect(put).not.toHaveBeenCalled();
      await rebuild();
      expect(put).toHaveBeenCalledWith(
        key,
        body,
        expect.objectContaining({
          onlyIf: { etagMatches: damaged!.etag },
          sha256: await sha256Hex(body),
        }),
      );
      expect((await read("HEAD", etag)).status).toBe(304);
      expect(await (await read("GET")).text()).toBe(body);
    },
  );

  it("persists only whitelisted failure diagnostics even for single subscriptions", async () => {
    const { bucket } = new MemoryBucket();
    const diagnostics = {
      kind: "empty",
      totalDomains: 1,
      failedDomains: 1,
      lastResolvedAt: new Date().toISOString(),
    } as const;
    const build = { ...render(""), failed: true as const, diagnostics };
    await publishDerived(bucket, input, async () => build, isCurrent);
    expect(await readDerivedManifest(bucket, input)).toMatchObject({
      failed: true,
      diagnostics,
    });
    for (const extra of [
      { url: "secret" },
      { kind: "secret" },
      { failedDomains: 2 },
      { upstreamUpdatedAt: "secret" },
    ]) {
      await expect(
        publishDerived(
          bucket,
          input,
          async () => ({
            ...build,
            diagnostics: { ...diagnostics, ...extra } as typeof diagnostics,
          }),
          isCurrent,
        ),
      ).rejects.toMatchObject({ code: "CORRUPTED" });
    }
    expect(await (await bucket.get(current))!.text()).not.toContain("secret");
  });
  it("keeps content-addressed bodies immutable and reads HEAD without a body GET", async () => {
    const store = new MemoryBucket(),
      { bucket } = store;
    const build = async () => ({
      ...render("node"),
      expiresAt: 12345,
      dns: { ip: "8.8.8.8" },
    });
    const manifest = await publishDerived(bucket, input, build, isCurrent);
    const body = prefix + "bodies/" + (await sha256Hex(btoa("node"))) + ".txt";
    const tag = (await bucket.head(body))!.etag;
    const currentTag = (await bucket.head(current))!.etag;
    await publishDerived(bucket, input, build, isCurrent);
    expect((await bucket.head(body))!.etag).toBe(tag);
    expect((await bucket.head(current))!.etag).toBe(currentTag);
    expect(
      await readDerivedManifest(bucket, { ...input, policyVersion: "2" }),
    ).toBeNull();
    expect(
      await readDerivedManifest(bucket, { ...input, rendererVersion: "2" }),
    ).toBeNull();
    expect(
      await readDerivedManifest(bucket, {
        ...input,
        inputFingerprint: "c".repeat(64),
      }),
    ).toBeNull();
    await expect(
      readDerivedManifest(bucket, { ...input, uid: "different" }),
    ).rejects.toMatchObject({ code: "CORRUPTED" });
    const get = vi.spyOn(store, "get");
    expect(await readShadowrocketBody(bucket, manifest, true)).toBeNull();
    expect(get).not.toHaveBeenCalled();
    expect(manifest.shadowrocket.expiresAt).toBe(12345);
    expect(await readDerivedDns(bucket, manifest)).toEqual({ ip: "8.8.8.8" });
  });

  it("detects same-size damage to body and DNS and allows an admin rebuild", async () => {
    const store = new MemoryBucket(),
      { bucket } = store;
    const build = async () => ({ ...render("node"), dns: ["8.8.8.8"] });
    const manifest = await publishDerived(bucket, input, build, isCurrent);
    for (const key of store.values.keys())
      if (key !== current) store.values.get(key)!.fill(0);
    for (const head of [true, false])
      await expect(
        readShadowrocketBody(bucket, manifest, head),
      ).rejects.toMatchObject({ code: "CORRUPTED" });
    await expect(readDerivedDns(bucket, manifest)).rejects.toMatchObject({
      code: "CORRUPTED",
    });
    await bucket.put(current, "{");
    await expect(readDerivedManifest(bucket, input)).rejects.toMatchObject({
      code: "CORRUPTED",
    });
    const repaired = await publishDerived(bucket, input, build, isCurrent);
    expect(await readDerivedDns(bucket, repaired)).toEqual(["8.8.8.8"]);
    expect(await readShadowrocketBody(bucket, repaired)).toEqual(
      new TextEncoder().encode(btoa("node")),
    );
  });

  it("records a zero-export outcome separately from a missing manifest", async () => {
    const { bucket } = new MemoryBucket();
    expect(await readDerivedManifest(bucket, input)).toBeNull();
    await publishDerived(bucket, input, async () => render(""), isCurrent);
    expect(
      (await readDerivedManifest(bucket, input))?.shadowrocket.exportedCount,
    ).toBe(0);
  });
});

async function seed(bucket: R2Bucket, versionId: string, slug = input.slug) {
  return publishProviderVersion(
    bucket,
    {
      providerSlug: slug,
      subscriptionId: input.subscriptionId,
      uid: input.uid,
      rawContent: "raw" + versionId,
      providerYaml: "nodes",
      profileYaml: "profile",
      nodeCount: 1,
      generatorVersion: "1",
      distribution: { providerName: "Demo", sourceHost: "manual" },
    },
    { generateVersionId: () => versionId, now: () => new Date() },
  );
}

async function child(
  bucket: R2Bucket,
  slug: string,
  versionId: string,
): Promise<DependencyFingerprint> {
  const { latest, meta } = await seed(bucket, versionId, slug);
  return {
    slug,
    versionId,
    uid: meta.uid,
    subscriptionId: meta.subscriptionId,
    metaSha256: latest.metaSha256,
    providerSha256: meta.artifacts.provider.sha256,
    profileSha256: meta.artifacts.profile.sha256,
  };
}

const main = { ...input, slug: "main" };
const mainCurrent = derivedVersionPrefix("main", "v1") + "current.json";
const aggregate = (name: string, dependencies: DependencyFingerprint[]) => ({
  ...render(name),
  dependencies,
  provider: { yaml: "proxies:\n  - name: 香港 " + name + "\n", nodeCount: 1 },
});

describe("R2 cleanup", () => {
  it("removes only replaced hashes after a successful manifest switch", async () => {
    const { bucket, values } = new MemoryBucket();
    const build = async (name: string) => ({
      ...aggregate(name, []),
      dns: [name],
    });
    const old = await publishDerived(
      bucket,
      main,
      () => build("old"),
      isCurrent,
    );
    const keys = Array.from(values.keys()).filter((key) => key !== mainCurrent);
    expect(keys).toHaveLength(3);
    await expect(
      publishDerived(
        bucket,
        main,
        () => build("new"),
        async () => false,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    for (const key of keys) expect(values.has(key)).toBe(true);
    const current = await publishDerived(
      bucket,
      main,
      () => build("new"),
      isCurrent,
    );
    expect(current.provider?.sha256).not.toEqual(old.provider?.sha256);
    for (const key of keys) expect(values.has(key)).toBe(false);
    expect(await readDerivedDns(bucket, current)).toEqual(["new"]);
    expect(await readProviderBody(bucket, current)).toBeTruthy();
    expect(await readShadowrocketBody(bucket, current)).toBeTruthy();
  });
  it("cleans up a failed staging upload if the record cannot be committed", async () => {
    const store = new MemoryBucket();
    const orig = store.put.bind(store);
    vi.spyOn(store, "put").mockImplementation(async (key, ...args) => {
      if (key.endsWith(".json")) throw new Error("write failure");
      return orig(key, ...args);
    });
    await expect(
      recordStaging(
        store.bucket,
        "demo",
        "0123456789abcdef",
        {
          sourceUrl: "manual",
          fetchedAt: new Date().toISOString(),
          contentLength: 4,
        },
        { status: "failed", error: "bad", rawContent: "test" },
      ),
    ).rejects.toThrow("write failure");
    expect(store.values.size).toBe(0);
  });
  it("keeps the newest three staging records and failed raw files per source", async () => {
    const { bucket, values } = new MemoryBucket();
    const put = (slug: string, n: number) =>
      recordStaging(
        bucket,
        slug,
        n.toString(16).padStart(16, "0"),
        {
          sourceUrl: "manual",
          fetchedAt: new Date(2026, 0, n).toISOString(),
          contentLength: 1,
        },
        { status: "failed", rawContent: String(n), error: "invalid" },
      );
    await put("other", 1);
    for (const n of [1, 2, 3, 4, 5]) await put("demo", n);
    expect(values.size).toEqual(8);
    for (const n of [1, 2, 3, 4, 5])
      for (const ext of ["json", "raw"])
        expect(
          values.has(
            "providers/demo/staging/" +
              n.toString().padStart(16, "0") +
              "." +
              ext,
          ),
        ).toBe(n >= 3);
  });
  it("deletes old managed main profiles without downloading YAML or listing staging histories", async () => {
    const store = new MemoryBucket();
    const { bucket } = store;
    await seed(bucket, "m1", "main");
    await seed(bucket, "m2", "main");
    for (const id of ["m1", "m2"])
      await bucket.put(managedProfileKey(id), "profile");
    const get = vi.spyOn(store, "get");
    const list = vi.spyOn(store, "list");
    await deleteProviderVersion(bucket, "main", "m1");
    expect(await bucket.head(managedProfileKey("m1"))).toBeNull();
    expect(await bucket.head(managedProfileKey("m2"))).toBeTruthy();
    expect(get.mock.calls.some(([key]) => key.endsWith(".yaml"))).toBe(false);
    expect(
      list.mock.calls.some(
        ([opts]) => opts?.prefix === "providers/" && !opts.delimiter,
      ),
    ).toBe(false);
  });
});

describe("aggregate snapshots", () => {
  it("prevents a delayed flower cascade from replacing the newer imm cascade after the last dependency check", async () => {
    const store = new MemoryBucket(),
      { bucket } = store;
    const flower = await child(bucket, "flower", "f1");
    const imm = await child(bucket, "imm", "i1");
    await publishDerived(
      bucket,
      main,
      async () => aggregate("original", [flower, imm]),
      isCurrent,
    );
    const baseline = (await bucket.head(mainCurrent))!.etag;
    const f2 = await child(bucket, "flower", "f2");
    const ready = latch(),
      finish = latch();
    const orig = store.put.bind(store);
    let paused = false;
    // Block the old conditional write *after* it passed dependency checks.
    // Both CAS attempts must use the same original ETag.
    const put = vi
      .spyOn(store, "put")
      .mockImplementation(async (key, ...args) => {
        if (key === mainCurrent && !paused) {
          paused = true;
          ready.release();
          await finish.pending;
        }
        return orig(key, ...args);
      });
    const old = publishDerived(
      bucket,
      main,
      async () => aggregate("old", [f2, imm]),
      isCurrent,
    );
    await ready.pending;
    const i2 = await child(bucket, "imm", "i2");
    const winner = await publishDerived(
      bucket,
      main,
      async () => aggregate("new", [f2, i2]),
      isCurrent,
    );
    const tag = (await bucket.head(mainCurrent))!.etag;
    finish.release();
    await expect(old).rejects.toMatchObject({ code: "CONFLICT" });
    const attempts = put.mock.calls.filter(([key]) => key === mainCurrent);
    expect(attempts).toHaveLength(2);
    for (const [, , opts] of attempts)
      expect(opts?.onlyIf).toEqual({ etagMatches: baseline });
    expect((await bucket.head(mainCurrent))!.etag).toBe(tag);
    const manifest = (await readDerivedManifest(bucket, main))!;
    expect(manifest).toEqual(winner);
    expect(manifest.dependencies).toEqual([f2, i2]);
    expect(
      await readDerivedManifest(bucket, { ...main, dependencies: [f2, imm] }),
    ).toBeNull();
    expect(
      new TextDecoder().decode((await readProviderBody(bucket, manifest))!),
    ).toContain("香港 new");
    expect(
      new TextDecoder().decode((await readShadowrocketBody(bucket, manifest))!),
    ).toBe(btoa("new"));
  });

  it("rejects stale dependencies even without a competing aggregate writer", async () => {
    const { bucket } = new MemoryBucket();
    const old = await child(bucket, "flower", "f1");
    const build = async () => aggregate("old", [old]);
    await publishDerived(bucket, main, build, isCurrent);
    const tag = (await bucket.head(mainCurrent))!.etag;
    await child(bucket, "flower", "f2");
    for (const candidate of [build, async () => aggregate("other", [old])]) {
      await expect(
        publishDerived(bucket, main, candidate, isCurrent),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect((await bucket.head(mainCurrent))!.etag).toBe(tag);
  });

  it("checks pinned child identity, metadata, artifact hashes and DNS refresh without a version change", async () => {
    const { bucket } = new MemoryBucket();
    const dep = await child(bucket, "imm", "v1");
    const refresh = (ip: string) =>
      publishDerived(
        bucket,
        { ...input, baseMetaSha256: dep.metaSha256 },
        async () => ({ ...render("imm"), dns: [ip], expiresAt: 0 }),
        isCurrent,
      );
    const original = await refresh("1.1.1.1");
    const bound = { ...dep, resolutionDigest: original.dns!.sha256 };
    expect(await verifyDependenciesCurrent(bucket, [bound])).toBe(true);
    const hash = "f".repeat(64);
    for (const change of [
      { uid: "different" },
      { subscriptionId: "different" },
      { versionId: "v2" },
      { metaSha256: hash },
      { providerSha256: hash },
      { profileSha256: hash },
    ]) {
      expect(
        await verifyDependenciesCurrent(bucket, [{ ...bound, ...change }]),
      ).toBe(false);
    }
    await refresh("8.8.8.8");
    expect(await verifyDependenciesCurrent(bucket, [bound])).toBe(false);
    expect(await verifyDependenciesCurrent(bucket, [dep])).toBe(true);
    await bucket.delete(current);
    expect(await verifyDependenciesCurrent(bucket, [bound])).toBe(false);
    await bucket.put(getVersionKeys("imm", "v1").meta, "{}");
    await expect(
      verifyDependenciesCurrent(bucket, [dep]),
    ).rejects.toMatchObject({ code: "CORRUPTED" });
    await bucket.delete("providers/imm/latest.json");
    expect(await verifyDependenciesCurrent(bucket, [dep])).toBe(false);
  });

  it("rejects recursive, duplicate, invalid or excessive dependencies and invalid provider metadata", async () => {
    const { bucket } = new MemoryBucket();
    const dep = await child(bucket, "flower", "v1");
    const valid = await publishDerived(
      bucket,
      main,
      async () => aggregate("original", [dep]),
      isCurrent,
    );
    for (const patch of [
      { dependencies: [{ ...dep, slug: "main" }] },
      { dependencies: [{ ...dep, slug: "../imm" }] },
      { dependencies: [dep, dep] },
      { dependencies: [{ ...dep, resolutionDigest: "invalid" }] },
      {
        dependencies: Array.from({ length: 9 }, (_, i) => ({
          ...dep,
          slug: "child" + i,
        })),
      },
      { provider: { ...valid.provider, nodeCount: -1 } },
      { failed: true },
    ]) {
      await bucket.put(mainCurrent, JSON.stringify({ ...valid, ...patch }));
      await expect(readDerivedManifest(bucket, main)).rejects.toMatchObject({
        code: "CORRUPTED",
      });
    }
  });

  it("checks immutable UTF-8 YAML bytes, HEAD size and checksum without fetching the body", async () => {
    const store = new MemoryBucket(),
      { bucket } = store;
    const build = async () => aggregate("node", []);
    const manifest = await publishDerived(bucket, main, build, isCurrent);
    const yaml = (await build()).provider.yaml;
    const bytes = new TextEncoder().encode(yaml);
    const hash = await sha256Hex(yaml);
    const key = derivedVersionPrefix("main", "v1") + "bodies/" + hash + ".yaml";
    expect(manifest.provider).toEqual({
      sha256: hash,
      contentLength: bytes.byteLength,
      nodeCount: 1,
    });
    const tag = (await bucket.head(key))!.etag;
    await publishDerived(bucket, main, build, isCurrent);
    expect((await bucket.head(key))!.etag).toBe(tag);
    const get = vi.spyOn(store, "get");
    expect(await readProviderBody(bucket, manifest, true)).toBeNull();
    expect(get).not.toHaveBeenCalled();
    expect(await readProviderBody(bucket, manifest)).toEqual(bytes);
    store.values.get(key)!.fill(0);
    for (const head of [true, false])
      await expect(
        readProviderBody(bucket, manifest, head),
      ).rejects.toMatchObject({ code: "CORRUPTED" });
    await bucket.put(key, yaml);
    await expect(
      readProviderBody(bucket, manifest, true),
    ).rejects.toMatchObject({ code: "CORRUPTED" });
    await publishDerived(bucket, main, build, isCurrent);
    expect(await readProviderBody(bucket, manifest, true)).toBeNull();
    await bucket.put(key, yaml + "extra", { sha256: hash });
    for (const head of [true, false])
      await expect(
        readProviderBody(bucket, manifest, head),
      ).rejects.toMatchObject({ code: "CORRUPTED" });
    await publishDerived(bucket, main, build, isCurrent);
    expect(await readProviderBody(bucket, manifest)).toEqual(bytes);
  });

  it("keeps a complete provider when an aggregate DNS failure blocks SR", async () => {
    const { bucket } = new MemoryBucket();
    const dep = await child(bucket, "imm", "v1");
    const saved = await publishDerived(
      bucket,
      main,
      async () => ({
        ...aggregate("all", [dep]),
        ...render(""),
        failed: true,
      }),
      isCurrent,
    );
    expect((await readDerivedManifest(bucket, main))?.failed).toBe(true);
    expect(saved.shadowrocket.exportedCount).toBe(0);
    expect(
      new TextDecoder().decode((await readProviderBody(bucket, saved))!),
    ).toContain("香港 all");
  });

  it("rejects a late failure marker after a successful DNS rebuild on identical dependencies", async () => {
    const { bucket } = new MemoryBucket();
    const dep = await child(bucket, "imm", "v1");
    const ready = latch(),
      finish = latch();
    const old = publishDerived(
      bucket,
      main,
      async () => {
        ready.release();
        await finish.pending;
        return { ...render(""), dependencies: [dep], failed: true };
      },
      isCurrent,
    );
    await ready.pending;
    const winner = await publishDerived(
      bucket,
      main,
      async () => aggregate("all", [dep]),
      isCurrent,
    );
    finish.release();
    await expect(old).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await readDerivedManifest(bucket, main)).toEqual(winner);
  });
});

describe("base storage integration", () => {
  it("checks both raw and provider bytes against the pinned metadata", async () => {
    const { bucket } = new MemoryBucket();
    const { meta } = await seed(bucket, "v1");
    const keys = getVersionKeys("imm", "v1");
    expect(new TextDecoder().decode(await readVerifiedRaw(bucket, meta))).toBe(
      "rawv1",
    );
    expect(
      new TextDecoder().decode(await readVerifiedProvider(bucket, meta)),
    ).toBe("nodes");
    await bucket.put(keys.raw, "rawv2");
    await bucket.put(keys.provider, "other");
    await expect(readVerifiedRaw(bucket, meta)).rejects.toThrow();
    await expect(readVerifiedProvider(bucket, meta)).rejects.toThrow();
  });

  it("cleans the deleted version only and leaves current versions alone", async () => {
    const store = new MemoryBucket(),
      { bucket } = store;
    await seed(bucket, "v1");
    await publishDerived(
      bucket,
      input,
      async () => ({ ...render("node"), dns: ["8.8.8.8"] }),
      isCurrent,
    );
    await expect(deleteProviderVersion(bucket, "imm", "v1")).rejects.toThrow();
    expect(await bucket.head(current)).not.toBeNull();
    await seed(bucket, "v10");
    const neighbor = derivedVersionPrefix("imm", "v10") + "current.json";
    await bucket.put(neighbor, "v10");
    expect(await deleteProviderVersion(bucket, "imm", "v1")).toEqual({
      deleted: 4,
    });
    expect(
      [...store.values.keys()].filter((k) => k.startsWith(prefix)),
    ).toEqual([]);
    expect(await bucket.head(neighbor)).not.toBeNull();
  });
});
