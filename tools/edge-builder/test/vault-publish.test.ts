import { Buffer } from "node:buffer";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode, encode } from "dns-packet";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractExistingTopology,
  loadVaultReadOnlySnapshot,
  parseMainSource,
  parseProviderSnapshot,
  selectionIdsFromPlannerSelections,
  sha256HexText,
  type VaultFetch,
} from "../src/inputs";
import { makeNodeId, type NodeId } from "../src/inputs";
import {
  buildPlan,
  serializePlan,
  type Plan,
  type PlannerObservations,
} from "../src/planner";
import { createDefaultPolicy, type Policy } from "../src/policy";
import {
  publishRun,
  publisherInternals,
  PublishError,
  type PublishResult,
} from "../src/publisher";
import { renderReport } from "../src/reporter";
import {
  readLastVerified,
  readPublishReceipt,
  writeRunArtifacts,
} from "../src/state";
import { validateOfflineConfig } from "../src/validator";
import { patchMainYaml } from "../src/yaml-patcher";

const WORKER_URL = new URL("../../../src/index.ts", import.meta.url).href;
const FIXTURE_URL = new URL(
  "../../../test/shadowrocket-fixture.ts",
  import.meta.url,
).href;
const MOCK_CORE = fileURLToPath(
  new URL("./support/mock-mihomo-test.mjs", import.meta.url),
);

const VAULT_BASE = "https://vault.example";
const ADMIN_TOKEN = "admin-token";
const DOWNLOAD_TOKEN = "download-token";

interface WorkerLike {
  fetch(request: Request, env: unknown, ctx: unknown): Promise<Response>;
}

interface VaultWorkerEnv {
  SUBSCRIPTION_BUCKET: unknown;
  ADMIN_TOKEN: string;
  DOWNLOAD_TOKEN: string;
  PUBLIC_BASE_URL: string;
  [key: string]: unknown;
}

interface VaultHarness {
  env: VaultWorkerEnv;
  vaultFetch: VaultFetch;
  upload(
    slug: "flower" | "imm" | "main",
    name: string,
    yaml: string,
    dnsMode?: "off" | "required",
    expectedVersion?: string,
  ): Promise<Record<string, unknown>>;
  rawFetch(pathname: string, init?: RequestInit): Promise<Response>;
  flush(): Promise<void>;
  setDnsHealthy(ok: boolean): void;
  requests: Array<{ path: string; method: string; headers: Headers }>;
  timeoutUpload: boolean;
  afterUploadResponse?: () => Promise<void>;
}

const stateDirs: string[] = [];

async function newStateDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "edge-builder-vault-test-"));
  stateDirs.push(directory);
  return directory;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    stateDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function flowerYaml(): string {
  const names = [
    "F-low-01",
    "F-low-02",
    "F-low-03",
    "F-low-04",
    "F-yt-01",
    "F-yt-02",
    "F-ai-US-01",
    "F-ai-US-02",
    "F-ai-SG-01",
  ];
  return `proxies:\n${names
    .map(
      (name, index) =>
        `  - {name: "${name}", type: trojan, server: "f-${index}.flower.example.invalid", port: 443, password: "mock-flower-${index}"}`,
    )
    .join("\n")}\n`;
}

function immYaml(password = "mock-imm"): string {
  const names = [
    "I-e01-01",
    "I-e01-02",
    "I-e01-03",
    "I-e01-04",
    "I-yt-01",
    "I-ai-US-01",
    "I-ai-SG-01",
  ];
  return `proxies:
${names
  .map(
    (name, index) =>
      `  - {name: "${name}", type: anytls, server: "original.old.example.net", port: 443, password: "${password}-${index}", sni: "tls.example.org"}`,
  )
  .join("\n")}
dns:
  nameserver: [https://new-doh.example.net/dns-query]
  fake-ip-filter: ["+.site.example.net"]
hosts:
  original.old.example.net: alias.old.example.net
`;
}

function mainSourceText(extraComment = ""): string {
  return `# ${extraComment || "authoritative local mock source"}
airportPrivateDNS: &airportPrivateDNS
  - https://old-doh.example.net/dns-query
proxy-providers:
  Flower:
    type: http
    url: ${VAULT_BASE}/provider/flower/${DOWNLOAD_TOKEN}
  ImmTelecom:
    type: http
    url: ${VAULT_BASE}/provider/imm/${DOWNLOAD_TOKEN}
dns:
  enable: true
  proxy-server-nameserver-policy:
    "+.old.example.net": *airportPrivateDNS
  nameserver-policy:
    "+.old.example.net": *airportPrivateDNS
    "+.flower.example.invalid": *airportPrivateDNS
  fake-ip-filter:
    - "+.flower.example.invalid"
hosts:
  original.old.example.net: alias.old.example.net
proxy-groups: []
rules:
  - MATCH,DIRECT
`;
}

function policyFixture(): Policy {
  const policy = createDefaultPolicy();
  policy.candidates.flowerLowMultiplier = [
    "F-low-01",
    "F-low-02",
    "F-low-03",
    "F-low-04",
  ];
  policy.candidates.edge01.imm = [
    "I-e01-01",
    "I-e01-02",
    "I-e01-03",
    "I-e01-04",
  ];
  policy.candidates.edge02.flower = ["F-yt-01", "F-yt-02"];
  policy.candidates.edge02.imm = ["I-yt-01"];
  policy.candidates.edge03.flower = [
    "F-ai-US-01",
    "F-ai-US-02",
    "F-ai-SG-01",
    "F-low-01",
    "F-low-02",
    "F-low-03",
    "F-low-04",
  ];
  policy.candidates.edge03.immByCountry = {
    US: ["I-ai-US-01"],
    SG: ["I-ai-SG-01"],
  };
  return policy;
}

async function createVaultHarness(): Promise<VaultHarness> {
  const fixtureModule = (await import(/* @vite-ignore */ FIXTURE_URL)) as {
    fixture: () => { env: VaultWorkerEnv };
  };
  const worker = (
    (await import(/* @vite-ignore */ WORKER_URL)) as { default: WorkerLike }
  ).default;
  const { env } = fixtureModule.fixture();
  env.PUBLIC_BASE_URL = VAULT_BASE;
  const waiting: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      waiting.push(Promise.resolve(promise));
    },
    passThroughOnException() {},
  };
  let dnsHealthy = true;
  const dnsFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
    const query = decode(Buffer.from(init?.body as Uint8Array));
    const host = query.questions?.[0]?.name ?? "unexpected.example.invalid";
    return new Response(
      new Uint8Array(
        encode({
          type: "response",
          id: query.id,
          questions: query.questions,
          answers: [
            {
              type: "A",
              name: host,
              ttl: 30,
              data: dnsHealthy ? "8.8.8.8" : "198.18.0.1",
            },
          ],
        }),
      ),
      { headers: { "Content-Type": "application/dns-message" } },
    );
  });
  vi.stubGlobal("fetch", dnsFetch);

  const rawFetch = (pathname: string, init?: RequestInit): Promise<Response> =>
    worker.fetch(new Request(`${VAULT_BASE}${pathname}`, init), env, ctx);
  const harness: VaultHarness = {
    env,
    requests: [],
    timeoutUpload: false,
    vaultFetch: (async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      harness.requests.push({
        path,
        method: request.method,
        headers: new Headers(request.headers),
      });
      const response = await rawFetch(
        `${path}${new URL(request.url).search}`,
        init,
      );
      if (
        request.method === "POST" &&
        path === "/api/providers/main/upload" &&
        harness.timeoutUpload
      ) {
        await response.arrayBuffer();
        await new Promise<void>((_resolve, reject) => {
          const signal = init?.signal;
          const abort = (): void => {
            reject(new DOMException("mock timeout", "AbortError"));
          };
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        });
      }
      if (
        request.method === "POST" &&
        path === "/api/providers/main/upload" &&
        harness.afterUploadResponse
      ) {
        const text = await response.text();
        await harness.afterUploadResponse();
        return new Response(text, {
          status: response.status,
          headers: response.headers,
        });
      }
      return response;
    }) as VaultFetch,
    rawFetch,
    async flush() {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 0));
      await Promise.allSettled(waiting.splice(0));
    },
    setDnsHealthy(value: boolean) {
      dnsHealthy = value;
    },
    async upload(slug, name, yaml, dnsMode, expectedVersion) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${ADMIN_TOKEN}`,
        "X-Vault-Name": encodeURIComponent(name),
        "Content-Type": "text/yaml",
      };
      if (dnsMode) headers["X-Vault-Dns-Mode"] = dnsMode;
      if (expectedVersion) {
        headers["X-Vault-Expected-Version"] = expectedVersion;
      }
      const response = await rawFetch(`/api/providers/${slug}/upload`, {
        method: "POST",
        headers,
        body: yaml,
      });
      const payload = (await response.json()) as Record<string, unknown>;
      if (response.status !== 200 || payload.ok !== true) {
        throw new Error(
          `Worker upload ${slug} failed: ${JSON.stringify(payload).slice(0, 500)}`,
        );
      }
      await harness.flush();
      return payload;
    },
  };
  const flower = await harness.upload("flower", "Flower", flowerYaml());
  expect(
    (flower.data as { versionId?: string } | undefined)?.versionId,
  ).toBeTruthy();
  await harness.upload("imm", "ImmTelecom", immYaml(), "required");
  const main = await harness.upload(
    "main",
    "Main",
    mainSourceText(),
    "required",
  );
  const sync = (
    main.data as { mainConfigSync?: { status?: string } } | undefined
  )?.mainConfigSync;
  expect(sync?.status).not.toBe("failed");
  return harness;
}

function pass<TFacts = Record<string, unknown>>(
  facts?: TFacts,
): { state: "PASS"; facts?: TFacts } {
  return facts === undefined ? { state: "PASS" } : { state: "PASS", facts };
}

function fixtureObservations(): PlannerObservations {
  const connectivity: Record<string, unknown> = {};
  const youtube: Record<string, unknown> = {};
  const ipMeta: Record<string, unknown> = {};
  const google: Record<string, unknown> = {};
  const gemini: Record<string, unknown> = {};
  const chatgpt: Record<string, unknown> = {};
  const f = (name: string): NodeId => makeNodeId("flower", name);
  const i = (name: string): NodeId => makeNodeId("imm", name);
  for (const [index, name] of [
    "F-low-01",
    "F-low-02",
    "F-low-03",
    "F-low-04",
  ].entries()) {
    connectivity[f(name)] = pass({ latencyMs: 30 + index });
  }
  for (const [index, name] of [
    "I-e01-01",
    "I-e01-02",
    "I-e01-03",
    "I-e01-04",
  ].entries()) {
    connectivity[i(name)] = pass({
      latencyMs: 40 + index,
      egressFingerprint: `imm-eg-${index % 2}`,
    });
  }
  youtube[f("F-yt-01")] = pass({
    ttfbMs: 120,
    gl: "RU",
    premiumUnavailable: true,
    status: 200,
  });
  youtube[f("F-yt-02")] = pass({
    ttfbMs: 700,
    gl: "CN",
    premiumUnavailable: true,
    status: 200,
  });
  youtube[i("I-yt-01")] = pass({
    ttfbMs: 300,
    gl: "RU",
    premiumUnavailable: true,
    status: 200,
  });
  const countries: Record<string, string> = {
    "F-low-01": "US",
    "F-low-02": "US",
    "F-low-03": "US",
    "F-low-04": "US",
    "F-ai-US-01": "US",
    "F-ai-US-02": "US",
    "F-ai-SG-01": "SG",
    "I-ai-US-01": "US",
    "I-ai-SG-01": "SG",
  };
  for (const [name, country] of Object.entries(countries)) {
    const id = name.startsWith("F-") ? f(name) : i(name);
    ipMeta[id] = pass({
      country,
      egressFingerprint: `eg-${name}`,
      hosting: false,
      abuserScore: 0.1,
    });
    google[id] = pass({ status: 200, reason: "ok" });
    gemini[id] = pass({ status: 200, reason: "ok" });
    chatgpt[id] = pass({ status: 200, reason: "ok" });
  }
  return {
    connectivity: connectivity as PlannerObservations["connectivity"],
    youtube: youtube as PlannerObservations["youtube"],
    ipMeta: ipMeta as PlannerObservations["ipMeta"],
    google: google as PlannerObservations["google"],
    gemini: gemini as PlannerObservations["gemini"],
    chatgpt: chatgpt as PlannerObservations["chatgpt"],
  };
}

interface PublishedRunFixture {
  runId: string;
  plan: Plan;
  mainYaml: string;
  baselineMainVersion: string;
  dependencyDigests: { flower: string; imm: string };
}

async function createValidatedRun(
  harness: VaultHarness,
  stateDir: string,
  runId = "20261225T130000Z-vaulttest",
): Promise<PublishedRunFixture> {
  const policy = policyFixture();
  const snapshot = await loadVaultReadOnlySnapshot({
    policy,
    baseUrl: VAULT_BASE,
    downloadToken: DOWNLOAD_TOKEN,
    adminToken: ADMIN_TOKEN,
    fetchImpl: harness.vaultFetch,
  });
  expect(snapshot.baselineMainVersion).toBeTruthy();
  const baselineMainVersion = snapshot.baselineMainVersion!;
  const flowerNodes = parseProviderSnapshot(
    snapshot.providers.flower.yaml,
    "flower",
    policy,
  ).nodes;
  const immNodes = parseProviderSnapshot(
    snapshot.providers.imm.yaml,
    "imm",
    policy,
  ).nodes;
  const nodes = [...flowerNodes, ...immNodes];
  const mainSource = parseMainSource(mainSourceText());
  const plan = buildPlan({
    policy,
    nodes,
    observations: fixtureObservations(),
    existing: extractExistingTopology(mainSource, policy),
  });
  expect(plan.status, JSON.stringify(plan.alerts)).toBe("ok");
  const patch = patchMainYaml(mainSourceText(), plan);
  const validation = await validateOfflineConfig({
    mainYaml: patch.yaml,
    providerSnapshots: {
      [policy.providers.flower.name]: snapshot.providers.flower.yaml,
      [policy.providers.imm.name]: snapshot.providers.imm.yaml,
    },
    mihomoBinary: process.execPath,
    mihomoArgs: [MOCK_CORE],
    timeoutMs: 5000,
  });
  expect(validation.ok, JSON.stringify(validation.issues).slice(0, 1500)).toBe(
    true,
  );
  const selectedIds = new Set<string>();
  for (const values of Object.values(
    selectionIdsFromPlannerSelections(plan.selections),
  )) {
    for (const id of values ?? []) selectedIds.add(id);
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const selectedNodeFingerprints: Record<string, string> = {};
  const selectedNodeIngressIds: Record<string, string> = {};
  for (const id of selectedIds) {
    const node = nodeById.get(id as NodeId);
    if (!node) continue;
    selectedNodeFingerprints[id] = node.configFingerprint;
    selectedNodeIngressIds[id] = node.ingressId;
  }
  const report = renderReport({
    plan,
    policy,
    nodes,
    observations: fixtureObservations(),
    diff: patch.diff,
    extraWarnings: patch.warnings,
  });
  const dependencyDigests = {
    flower: snapshot.providers.flower.sha256,
    imm: snapshot.providers.imm.sha256,
  };
  await writeRunArtifacts(stateDir, {
    runId,
    createdAt: "2026-12-25T13:00:00.000Z",
    baselineMainVersion,
    policyVersion: policy.version,
    planStatus: plan.status,
    inputDigests: {
      policy: sha256HexText(JSON.stringify(policy)),
      mainSource: sha256HexText(mainSourceText()),
      providers: dependencyDigests,
    },
    validation: { ok: true, issueCount: 0 },
    selectedNodeFingerprints,
    selectedNodeIngressIds,
    artifacts: [
      { path: "plan.json", content: serializePlan(plan) },
      { path: "main.generated.yaml", content: patch.yaml },
      { path: "report.md", content: report },
    ],
  });
  return {
    runId,
    plan,
    mainYaml: patch.yaml,
    baselineMainVersion,
    dependencyDigests,
  };
}

async function publish(
  harness: VaultHarness,
  stateDir: string,
  runId?: string,
): Promise<PublishResult> {
  return publishRun({
    stateDir,
    baseUrl: VAULT_BASE,
    downloadToken: DOWNLOAD_TOKEN,
    adminToken: ADMIN_TOKEN,
    fetchImpl: harness.vaultFetch,
    ...(runId ? { runId } : {}),
    now: new Date("2026-12-25T13:10:00.000Z"),
    uploadTimeoutMs: 500,
    timeoutMs: 5000,
  });
}

async function mainMetadata(
  harness: VaultHarness,
): Promise<{ versionId: string; name: string }> {
  const response = await harness.rawFetch("/api/providers", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  const payload = (await response.json()) as {
    data: Array<{
      slug: string;
      name: string;
      latestVersion: { versionId: string } | null;
    }>;
  };
  const main = payload.data.find((entry) => entry.slug === "main");
  if (!main?.latestVersion) throw new Error("main metadata missing");
  return { versionId: main.latestVersion.versionId, name: main.name };
}

describe("vault publish / real Worker + shared Mock R2 end-to-end", () => {
  it("treats aggregateFailed=true and settingsSaved=false as hard failures even when ok is true", () => {
    for (const [extra, code] of [
      [{ aggregateFailed: true }, "AGGREGATE_FAILED"],
      [{ settingsSaved: false }, "SETTINGS_NOT_SAVED"],
    ] as const) {
      try {
        publisherInternals.assertUploadResponseSafe({
          ok: true,
          data: { versionId: "v-response", ...extra },
        });
        throw new Error("expected PublishError");
      } catch (error) {
        expect(error).toBeInstanceOf(PublishError);
        expect((error as PublishError).code).toBe(code);
      }
    }
  });

  it("publishes an immutable validated run with baseline CAS, sync checks, readback and accepted state", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    await writeRunArtifacts(stateDir, {
      runId: "20261225T130500Z-unvalidated-newer",
      createdAt: "2026-12-25T13:05:00.000Z",
      baselineMainVersion: fixture.baselineMainVersion,
      policyVersion: 1,
      planStatus: "ok",
      inputDigests: {
        policy: "p",
        mainSource: "m",
        providers: fixture.dependencyDigests,
      },
      validation: { ok: false, issueCount: 1 },
      artifacts: [],
    });
    harness.requests.length = 0;
    // No --run: choose the newest run whose manifest validation.ok is true,
    // skipping the newer unvalidated one.
    const result = await publish(harness, stateDir);
    expect(result).toMatchObject({
      ok: true,
      runId: fixture.runId,
      baselineMainVersion: fixture.baselineMainVersion,
      dependencyDigests: fixture.dependencyDigests,
    });
    expect(result.publishedVersionId).not.toBe(fixture.baselineMainVersion);
    expect(result.receipt.mainConfigSyncStatus).toBe("updated");
    expect(await mainMetadata(harness)).toMatchObject({
      versionId: result.publishedVersionId,
      name: "Main",
    });
    const uploadRequest = harness.requests.find(
      (request) =>
        request.method === "POST" &&
        request.path === "/api/providers/main/upload",
    );
    expect(uploadRequest?.headers.get("x-vault-expected-version")).toBe(
      fixture.baselineMainVersion,
    );
    expect(uploadRequest?.headers.get("authorization")).toBe(
      `Bearer ${ADMIN_TOKEN}`,
    );
    expect(
      harness.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/providers/main/upload",
      ),
    ).toHaveLength(1);
    expect(
      harness.requests.some((request) =>
        request.path.startsWith("/api/providers/main/versions/"),
      ),
    ).toBe(false);
    const verified = await readLastVerified(stateDir);
    expect(verified).toMatchObject({
      schemaVersion: 1,
      mainVersion: result.publishedVersionId,
      verifiedAt: result.acceptedAt,
    });
    expect(
      Object.keys(verified?.nodeFingerprints ?? {}).length,
    ).toBeGreaterThan(0);
    expect(
      Object.values(verified?.nodeIngressIds ?? {}).length,
    ).toBeGreaterThan(0);
    const receipt = await readPublishReceipt(stateDir);
    expect(receipt).toEqual(result.receipt);
    expect(receipt).toMatchObject({
      kind: "edge-builder-publish-receipt",
      runId: fixture.runId,
      baselineMainVersion: fixture.baselineMainVersion,
      publishedVersionId: result.publishedVersionId,
      readbackVerified: true,
      dependencyDigests: fixture.dependencyDigests,
    });
    expect(receipt?.mainGeneratedSha256).toBe(sha256HexText(fixture.mainYaml));
    expect(JSON.stringify(receipt)).not.toContain(DOWNLOAD_TOKEN);
    expect(JSON.stringify(receipt)).not.toContain(ADMIN_TOKEN);
    const receiptText = await readFile(
      join(stateDir, "publish-receipt.json"),
      "utf8",
    );
    expect(receiptText).not.toContain(DOWNLOAD_TOKEN);
  });

  it("surfaces the Worker CAS 409/400 conflict when main changed after build and writes no accepted state", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    const concurrent = await harness.upload(
      "main",
      "Main",
      mainSourceText("concurrent manual edit"),
      "required",
      fixture.baselineMainVersion,
    );
    const concurrentVersion = (
      concurrent.data as { versionId?: string } | undefined
    )?.versionId;
    expect(concurrentVersion).toBeTruthy();
    expect(concurrentVersion).not.toBe(fixture.baselineMainVersion);
    harness.requests.length = 0;
    await expect(
      publish(harness, stateDir, fixture.runId),
    ).rejects.toMatchObject({
      name: "PublishError",
      code: "CAS_CONFLICT",
    });
    expect(
      harness.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/providers/main/upload",
      ),
    ).toHaveLength(1);
    expect(await mainMetadata(harness)).toMatchObject({
      versionId: concurrentVersion,
    });
    expect(await readLastVerified(stateDir)).toBeNull();
    expect(await readPublishReceipt(stateDir)).toBeNull();
  });

  it("blocks dependency snapshot drift before any upload when imm changed after build", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    await harness.upload(
      "imm",
      "ImmTelecom",
      immYaml("changed-imm"),
      "required",
    );
    harness.requests.length = 0;
    await expect(
      publish(harness, stateDir, fixture.runId),
    ).rejects.toMatchObject({
      name: "PublishError",
      code: "DEPENDENCY_DRIFT",
      details: { provider: "imm" },
    });
    expect(
      harness.requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/providers/main/upload",
      ),
    ).toBe(false);
    expect(await readLastVerified(stateDir)).toBeNull();
    expect(await readPublishReceipt(stateDir)).toBeNull();
  });

  it("blocks ok:true responses whose mainConfigSync.status is failed and does not write accepted state", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    const before = await mainMetadata(harness);
    harness.setDnsHealthy(false);
    harness.requests.length = 0;
    await expect(
      publish(harness, stateDir, fixture.runId),
    ).rejects.toMatchObject({
      name: "PublishError",
      code: "SYNC_FAILED",
    });
    const uploadRequests = harness.requests.filter(
      (request) =>
        request.method === "POST" &&
        request.path === "/api/providers/main/upload",
    );
    expect(uploadRequests).toHaveLength(1);
    expect((await mainMetadata(harness)).versionId).not.toBe(before.versionId);
    expect(await readLastVerified(stateDir)).toBeNull();
    expect(await readPublishReceipt(stateDir)).toBeNull();
  });

  it("detects a readback mismatch when main changes after the upload response and writes no accepted state", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    const before = await mainMetadata(harness);
    harness.afterUploadResponse = async () => {
      await harness.upload(
        "main",
        "Main",
        mainSourceText("changed after upload response"),
        "required",
      );
    };
    harness.requests.length = 0;
    await expect(
      publish(harness, stateDir, fixture.runId),
    ).rejects.toMatchObject({
      name: "PublishError",
      code: "READBACK_MISMATCH",
    });
    const after = await mainMetadata(harness);
    expect(after.versionId).not.toBe(before.versionId);
    expect(await readLastVerified(stateDir)).toBeNull();
    expect(await readPublishReceipt(stateDir)).toBeNull();
    // No automatic rollback/retry: exactly the original upload attempt occurred.
    expect(
      harness.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/providers/main/upload",
      ),
    ).toHaveLength(1);
  });

  it("queries current state after an upload timeout and never blindly retransmits", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    const before = await mainMetadata(harness);
    harness.timeoutUpload = true;
    harness.requests.length = 0;
    const error = await publish(harness, stateDir, fixture.runId).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(PublishError);
    const failure = error as PublishError;
    expect(failure.code).toBe("UPLOAD_OUTCOME_UNKNOWN");
    expect(failure.details).toMatchObject({
      retried: false,
      lastVerifiedWritten: false,
    });
    expect(failure.message).toContain("未进行盲目重传");
    const after = await mainMetadata(harness);
    expect(after.versionId).not.toBe(before.versionId);
    expect(failure.details.currentMainVersion).toBe(after.versionId);
    expect(
      harness.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === "/api/providers/main/upload",
      ),
    ).toHaveLength(1);
    const firstUploadIndex = harness.requests.findIndex(
      (request) =>
        request.method === "POST" &&
        request.path === "/api/providers/main/upload",
    );
    expect(
      harness.requests
        .slice(firstUploadIndex + 1)
        .some(
          (request) =>
            request.method === "GET" && request.path === "/api/providers",
        ),
    ).toBe(true);
    expect(await readLastVerified(stateDir)).toBeNull();
    expect(await readPublishReceipt(stateDir)).toBeNull();
  });

  it("rejects a tampered main.generated.yaml by SHA-256 before any network publish", async () => {
    const harness = await createVaultHarness();
    const stateDir = await newStateDir();
    const fixture = await createValidatedRun(harness, stateDir);
    await writeFile(
      join(stateDir, "runs", fixture.runId, "main.generated.yaml"),
      "tampered after validation\n",
      "utf8",
    );
    harness.requests.length = 0;
    await expect(
      publish(harness, stateDir, fixture.runId),
    ).rejects.toMatchObject({
      name: "PublishError",
      code: "ARTIFACT_INVALID",
      details: {
        artifact: "main.generated.yaml",
        stateCode: "ARTIFACT_INTEGRITY",
      },
    });
    expect(harness.requests).toEqual([]);
    expect(await readLastVerified(stateDir)).toBeNull();
  });
});
