import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "../src/cli";
import {
  makeNodeId,
  parseProviderSnapshot,
  sha256HexText,
  type NormalizedNode,
  type VaultFetch,
} from "../src/inputs";
import type { LastVerifiedState } from "../src/planner";
import { createDefaultPolicy, type Policy } from "../src/policy";
import {
  CURRENT_PROBE_VERSIONS,
  readLastVerified,
  readRunArtifactText,
  readRunManifest,
  writeLastVerified,
  writeProbeCacheEntry,
  writeRunArtifacts,
} from "../src/state";

const MOCK_CORE = fileURLToPath(
  new URL("./support/mock-mihomo-test.mjs", import.meta.url),
);
const CACHE_NOW = 1_800_000_000_000;
const baselineMainVersion = "baseline-local-0001";
const dirs: string[] = [];

async function newDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "edge-builder-cli-test-"));
  dirs.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface LocalWorld {
  root: string;
  privateDir: string;
  stateDir: string;
  policyPath: string;
  mainSourcePath: string;
  flowerPath: string;
  immPath: string;
  policy: Policy;
}

function minimalPolicy(): Policy {
  const policy = createDefaultPolicy();
  policy.candidates.flowerLowMultiplier = ["F-ok"];
  policy.candidates.edge02.flower = ["F-ok"];
  policy.candidates.edge03.flower = ["F-ok"];
  policy.candidates.edge01.imm = [];
  policy.candidates.edge02.imm = [];
  policy.candidates.edge03.immByCountry = {};
  return policy;
}

function localMainSource(): string {
  return `proxy-providers:
  Flower:
    type: http
    url: https://vault.example.invalid/provider/flower/local-token
  ImmTelecom:
    type: http
    url: https://vault.example.invalid/provider/imm/local-token
proxy-groups: []
rules: [MATCH,DIRECT]
`;
}

function flowerSnapshot(): string {
  return `proxies:
  - {name: "F-ok", type: trojan, server: "f.example.invalid", port: 443, password: "mock-flower"}
`;
}

function immSnapshot(server2 = "b.example.invalid"): string {
  return `proxies:
  - {name: "I-ok-1", type: anytls, server: "a.example.invalid", port: 443, password: "mock-imm-1", sni: "tls.example.invalid"}
  - {name: "I-ok-2", type: anytls, server: "${server2}", port: 443, password: "mock-imm-2", sni: "tls.example.invalid"}
`;
}

async function writeWorldFiles(
  world: LocalWorld,
  sources: {
    policy?: string;
    mainSource?: string;
    flower?: string;
    imm?: string;
  } = {},
): Promise<void> {
  await mkdir(join(world.privateDir, "providers"), { recursive: true });
  await writeFile(
    world.policyPath,
    sources.policy ?? stringify(world.policy),
    "utf8",
  );
  await writeFile(
    world.mainSourcePath,
    sources.mainSource ?? localMainSource(),
    "utf8",
  );
  await writeFile(world.flowerPath, sources.flower ?? flowerSnapshot(), "utf8");
  await writeFile(world.immPath, sources.imm ?? immSnapshot(), "utf8");
}

async function makeWorld(): Promise<LocalWorld> {
  const root = await newDir();
  const privateDir = join(root, "private");
  const stateDir = join(root, "state");
  const world: LocalWorld = {
    root,
    privateDir,
    stateDir,
    policyPath: join(privateDir, "policy.yaml"),
    mainSourcePath: join(privateDir, "main.source.yaml"),
    flowerPath: join(privateDir, "providers", "flower.yaml"),
    immPath: join(privateDir, "providers", "imm.yaml"),
    policy: minimalPolicy(),
  };
  await writeWorldFiles(world);
  return world;
}

function cliEnv(
  world: LocalWorld,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    EDGE_STATE_DIR: world.stateDir,
    EDGE_PRIVATE_DIR: world.privateDir,
    EDGE_POLICY_PATH: world.policyPath,
    EDGE_MAIN_SOURCE_PATH: world.mainSourcePath,
    EDGE_FLOWER_SNAPSHOT_PATH: world.flowerPath,
    EDGE_IMM_SNAPSHOT_PATH: world.immPath,
    EDGE_BASELINE_MAIN_VERSION: baselineMainVersion,
    ...extra,
  };
}

function captureIo(
  world: LocalWorld,
  overrides: Partial<CliIo> & { env?: NodeJS.ProcessEnv } = {},
): {
  io: CliIo;
  stdout: () => string;
  stderr: () => string;
} {
  let out = "";
  let err = "";
  const io: CliIo = {
    cwd: world.root,
    env: cliEnv(world, overrides.env ?? {}),
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    now: () => new Date(CACHE_NOW),
    mihomoBinary: process.execPath,
    mihomoArgs: [MOCK_CORE],
    ...overrides,
  };
  return { io, stdout: () => out, stderr: () => err };
}

async function populateOneFlowerCache(world: LocalWorld): Promise<string> {
  const flowerText = await readFile(world.flowerPath, "utf8");
  const node = parseProviderSnapshot(flowerText, "flower", world.policy)
    .nodes[0];
  if (!node) throw new Error("flower fixture missing");
  const observations: Array<
    [keyof typeof CURRENT_PROBE_VERSIONS, Record<string, unknown>]
  > = [
    [
      "connectivity",
      { state: "PASS", facts: { latencyMs: 30, egressFingerprint: "eg-f-ok" } },
    ],
    [
      "youtube",
      {
        state: "PASS",
        facts: {
          ttfbMs: 120,
          gl: "RU",
          premiumUnavailable: true,
          status: 200,
        },
      },
    ],
    [
      "ipMeta",
      {
        state: "PASS",
        facts: {
          country: "US",
          egressFingerprint: "eg-f-ok",
          hosting: false,
          abuserScore: 0.1,
        },
      },
    ],
    ["google", { state: "PASS", facts: { status: 200, reason: "ok" } }],
    ["gemini", { state: "PASS", facts: { status: 200, reason: "ok" } }],
    ["chatgpt", { state: "PASS", facts: { status: 200, reason: "ok" } }],
  ];
  for (const [probeType, observation] of observations) {
    await writeProbeCacheEntry(
      world.stateDir,
      {
        configFingerprint: node.configFingerprint,
        probeVersion: CURRENT_PROBE_VERSIONS[probeType],
        probeType,
      },
      observation as never,
      { now: CACHE_NOW },
    );
  }
  return join(world.stateDir, "probe-cache.json");
}

interface SuccessfulRun {
  runId: string;
  summary: Record<string, unknown>;
}

async function runFromCache(world: LocalWorld): Promise<SuccessfulRun> {
  const { io, stdout, stderr } = captureIo(world);
  const code = await runCli(["run", "--from-cache"], io);
  if (code !== 0) throw new Error(`run --from-cache failed: ${stderr()}`);
  const summary = JSON.parse(stdout()) as Record<string, unknown>;
  return { runId: String(summary.runId), summary };
}

describe("cli / run --from-cache", () => {
  it("runs fully offline from a complete cache, persists a validated immutable run, and releases the lock", async () => {
    const world = await makeWorld();
    const cachePath = await populateOneFlowerCache(world);
    const cacheBefore = await readFile(cachePath, "utf8");
    const fetchSpy = vi.fn(() => {
      throw new Error("run --from-cache must not fetch");
    });
    const { io, stdout, stderr } = captureIo(world, {
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const code = await runCli(["run", "--from-cache"], io);
    expect(code, stderr()).toBe(0);
    const summary = JSON.parse(stdout()) as Record<string, unknown>;
    expect(summary).toMatchObject({
      command: "run",
      ok: true,
      planStatus: "ok",
      validationOk: true,
      baselineMainVersion,
      enginesStarted: 0,
      cache: {
        phaseA: { cached: 1, probed: 0 },
        phaseB: { cached: 0, probed: 0 },
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    const runId = String(summary.runId);
    const manifest = await readRunManifest(world.stateDir, runId);
    expect(manifest).toMatchObject({
      validation: { ok: true, issueCount: 0 },
      baselineMainVersion,
      inputDigests: {
        providers: { flower: expect.any(String), imm: expect.any(String) },
      },
      selectedNodeFingerprints: {
        "flower::F-ok": expect.any(String),
      },
    });
    expect(manifest.artifacts.map((artifact) => artifact.path)).toEqual(
      expect.arrayContaining([
        "plan.json",
        "main.generated.yaml",
        "report.md",
        "validation.json",
        "diff.json",
      ]),
    );
    const generated = await readRunArtifactText(
      world.stateDir,
      runId,
      "main.generated.yaml",
    );
    expect(generated).toContain("name: Edge 01");
    expect(generated).toContain("name: Edge 02");
    expect(generated).toContain("name: Edge 03");
    expect(generated).toContain("hidden: true");
    const report = await readRunArtifactText(
      world.stateDir,
      runId,
      "report.md",
    );
    expect(report).toContain("F-ok");
    expect(await readLastVerified(world.stateDir)).toBeNull();
    expect(await readFile(cachePath, "utf8")).toBe(cacheBefore);
    expect((await readdir(world.stateDir)).sort()).toEqual([
      "probe-cache.json",
      "runs",
    ]);
  });

  it("enforces --require-gid before acquiring the lock or touching cached state", async () => {
    const world = await makeWorld();
    await populateOneFlowerCache(world);
    const fetchSpy = vi.fn();
    const { io, stdout, stderr } = captureIo(world, {
      getgid: () => 65533,
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const code = await runCli(
      ["run", "--from-cache", "--require-gid", "65534"],
      io,
    );
    expect(code).toBe(1);
    expect(stdout()).toBe("");
    expect(JSON.parse(stderr())).toMatchObject({
      command: "run",
      ok: false,
      error: {
        code: "GID_MISMATCH",
        details: { actualGid: 65533, requiredGid: 65534 },
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await readdir(world.stateDir)).toEqual(["probe-cache.json"]);
    const matching = captureIo(world, { getgid: () => 65534 });
    expect(
      await runCli(
        ["run", "--from-cache", "--require-gid", "65534"],
        matching.io,
      ),
    ).toBe(0);
  });

  it("rejects --from-cache with missing probe observations instead of starting a probe engine", async () => {
    const world = await makeWorld();
    const fetchSpy = vi.fn();
    const { io, stderr } = captureIo(world, {
      mihomoBinary: join(world.root, "must-not-launch-mihomo"),
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const code = await runCli(["run", "--from-cache"], io);
    expect(code).toBe(1);
    expect(JSON.parse(stderr())).toMatchObject({
      ok: false,
      error: { code: "CACHE_MISS" },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await readdir(world.stateDir)).sort()).toEqual([]);
  });
});

function baselineSelections(): LastVerifiedState {
  return {
    schemaVersion: 1,
    verifiedAt: "2026-12-25T12:00:00.000Z",
    mainVersion: "previous-published-version",
    selections: {
      edge01: {
        flowerLowMultiplier: [
          makeNodeId("flower", "F-rename-old"),
          makeNodeId("flower", "F-delete"),
          makeNodeId("flower", "F-fp"),
          makeNodeId("flower", "F-good"),
        ],
        immFallback: [makeNodeId("imm", "I-ok-1"), makeNodeId("imm", "I-ok-2")],
      },
      edge02: {
        flowerPreferred: [makeNodeId("flower", "F-fp")],
        flowerBackup: [makeNodeId("flower", "F-good")],
        immFallback: [makeNodeId("imm", "I-ok-2")],
      },
      edge03: {
        primaryCountry: "US",
        tiers: [
          {
            tier: 1,
            country: "US",
            flowerLowMultiplier: [makeNodeId("flower", "F-good")],
            flowerRegular: [makeNodeId("flower", "F-fp")],
            immFallback: [makeNodeId("imm", "I-ok-1")],
          },
        ],
      },
    },
    nodeFingerprints: {},
    nodeIngressIds: {},
  };
}

function inspectWorldSnapshots(): {
  flower: string;
  imm: string;
  current: NormalizedNode[];
} {
  const flower = `proxies:
  - {name: "F-good", type: trojan, server: "good.example.invalid", port: 443, password: "good"}
  - {name: "F-rename-new", type: trojan, server: "rename.example.invalid", port: 443, password: "rename"}
  - {name: "F-fp", type: trojan, server: "fp.example.invalid", port: 443, password: "new-password"}
`;
  const imm = immSnapshot();
  return { flower, imm, current: [] };
}

async function writeInspectWorld(driftCoverage = false): Promise<LocalWorld> {
  const world = await makeWorld();
  world.policy.ingresses = {
    flower: [],
    imm: [
      { id: "entry-a", originalServers: ["a.example.invalid"] },
      { id: "entry-b", originalServers: ["b.example.invalid"] },
    ],
  };
  const snapshots = inspectWorldSnapshots();
  if (driftCoverage) {
    snapshots.imm = immSnapshot("unmapped.example.invalid");
  }
  await writeWorldFiles(world, {
    policy: stringify(world.policy),
    flower: snapshots.flower,
    imm: snapshots.imm,
  });
  const flowerNodes = parseProviderSnapshot(
    snapshots.flower,
    "flower",
    world.policy,
  ).nodes;
  const immNodes = parseProviderSnapshot(
    snapshots.imm,
    "imm",
    world.policy,
  ).nodes;
  const byName = new Map(
    [...flowerNodes, ...immNodes].map((node) => [node.displayName, node]),
  );
  const baseline = baselineSelections();
  const fingerprints = baseline.nodeFingerprints!;
  const ingress = baseline.nodeIngressIds!;
  const renameTarget = byName.get("F-rename-new");
  expect(renameTarget).toBeDefined();
  fingerprints[makeNodeId("flower", "F-rename-old")] =
    renameTarget!.configFingerprint;
  fingerprints[makeNodeId("flower", "F-delete")] =
    "deleted-baseline-fingerprint";
  fingerprints[makeNodeId("flower", "F-fp")] = "old-fingerprint-before-change";
  fingerprints[makeNodeId("flower", "F-good")] =
    byName.get("F-good")!.configFingerprint;
  for (const name of ["I-ok-1", "I-ok-2"]) {
    const node = byName.get(name);
    if (!node) throw new Error("imm node missing");
    fingerprints[node.id] = node.configFingerprint;
    ingress[node.id] =
      driftCoverage && name === "I-ok-2" ? "entry-b" : node.ingressId;
  }
  await writeLastVerified(world.stateDir, baseline);
  return world;
}

describe("cli / inspect pure-offline drift", () => {
  it("reports renamed, deleted and fingerprint-changed selected nodes without network", async () => {
    const world = await writeInspectWorld(false);
    const fetchSpy = vi.fn(() => {
      throw new Error("inspect must not use the network");
    });
    const { io, stdout, stderr } = captureIo(world, {
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const code = await runCli(["inspect"], io);
    expect(code, stderr()).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    const report = JSON.parse(stdout()) as {
      command: string;
      ok: boolean;
      issues: Array<{
        code: string;
        edge?: string;
        nodeId?: string;
        relatedNodeId?: string;
      }>;
    };
    expect(report.command).toBe("inspect");
    expect(report.ok).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "NODE_RENAMED",
          edge: "edge01",
          nodeId: "flower::F-rename-old",
          relatedNodeId: "flower::F-rename-new",
        }),
        expect.objectContaining({
          code: "NODE_DELETED",
          edge: "edge01",
          nodeId: "flower::F-delete",
        }),
        expect.objectContaining({
          code: "NODE_FINGERPRINT_CHANGED",
          edge: "edge01",
          nodeId: "flower::F-fp",
        }),
      ]),
    );
    expect(report.issues.map((issue) => issue.code)).not.toContain(
      "IMM_INGRESS_COVERAGE_DEGRADED",
    );
  });

  it("warns when a selected IMM node loses its mapped ingress and breaks dual-entry coverage", async () => {
    const world = await writeInspectWorld(true);
    const { io, stdout } = captureIo(world);
    const code = await runCli(["inspect"], io);
    expect(code).toBe(1);
    const report = JSON.parse(stdout()) as {
      issues: Array<{ code: string; edge?: string; message: string }>;
    };
    const coverage = report.issues.find(
      (issue) =>
        issue.code === "IMM_INGRESS_COVERAGE_DEGRADED" &&
        issue.edge === "edge01",
    );
    expect(coverage?.message).toContain("entry-b");
  });

  it("reports NO_SELECTION_REFERENCE when neither last-verified nor managed groups exist", async () => {
    const world = await makeWorld();
    const { io, stdout } = captureIo(world);
    const code = await runCli(["inspect"], io);
    expect(code).toBe(1);
    const report = JSON.parse(stdout()) as {
      ok: boolean;
      issues: Array<{ code: string; edge?: string }>;
      edges: Record<string, { source: string }>;
    };
    expect(report.ok).toBe(false);
    expect(report.edges.edge01?.source).toBe("unavailable");
    expect(report.edges.edge02?.source).toBe("unavailable");
    expect(report.edges.edge03?.source).toBe("unavailable");
    expect(
      report.issues.filter((issue) => issue.code === "NO_SELECTION_REFERENCE"),
    ).toHaveLength(3);
  });

  it("reads Vault /config/main and /provider/flower without VAULT_ADMIN_TOKEN when Vault env is set, and falls back to local on --local", async () => {
    const world = await writeInspectWorld(false);
    // Overwrite local provider files with clean snapshots so we prove Vault
    // snapshots (containing the drift) are actually what inspect evaluated.
    const vaultFlower = await readFile(world.flowerPath, "utf8");
    const vaultImm = await readFile(world.immPath, "utf8");
    const immDigest = sha256HexText(vaultImm);
    const vaultBase = "https://vault.example.invalid";
    const downloadToken = "read-only-token";
    const vaultMain = `proxy-providers:
  Flower:
    type: http
    url: ${vaultBase}/provider/flower/${downloadToken}
  ImmTelecom:
    type: http
    url: ${vaultBase}/managed-provider/imm/${immDigest}/${downloadToken}
proxy-groups: []
rules: [MATCH,DIRECT]
`;
    const requests: Array<{ path: string; auth: string | null }> = [];
    const mockFetch: VaultFetch = (async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      requests.push({ path, auth: request.headers.get("authorization") });
      if (path === `/config/main/${downloadToken}`) {
        return new Response(vaultMain, { status: 200 });
      }
      if (path === `/provider/flower/${downloadToken}`) {
        return new Response(vaultFlower, { status: 200 });
      }
      if (path === `/managed-provider/imm/${immDigest}/${downloadToken}`) {
        return new Response(vaultImm, { status: 200 });
      }
      return new Response("unexpected", { status: 404 });
    }) as VaultFetch;

    // Make local files invalid YAML to prove Vault mode does not read them.
    await writeFile(world.flowerPath, "not: [valid", "utf8");
    const { io, stdout, stderr } = captureIo(world, {
      env: {
        VAULT_BASE_URL: vaultBase,
        VAULT_DOWNLOAD_TOKEN: downloadToken,
      },
      fetchImpl: mockFetch,
    });
    const code = await runCli(["inspect"], io);
    expect(code, stderr()).toBe(1);
    const report = JSON.parse(stdout()) as {
      command: string;
      snapshotSource: string;
      ok: boolean;
      issues: Array<{ code: string; nodeId?: string }>;
    };
    expect(report.command).toBe("inspect");
    expect(report.snapshotSource).toBe("vault");
    expect(report.ok).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "NODE_RENAMED",
          nodeId: "flower::F-rename-old",
        }),
        expect.objectContaining({
          code: "NODE_DELETED",
          nodeId: "flower::F-delete",
        }),
        expect.objectContaining({
          code: "NODE_FINGERPRINT_CHANGED",
          nodeId: "flower::F-fp",
        }),
      ]),
    );
    expect(requests.map((entry) => entry.path)).toEqual([
      `/config/main/${downloadToken}`,
      `/provider/flower/${downloadToken}`,
      `/managed-provider/imm/${immDigest}/${downloadToken}`,
    ]);
    expect(requests.every((entry) => entry.auth === null)).toBe(true);

    // Restore valid local snapshot and verify --local bypasses Vault even when
    // VAULT_BASE_URL and VAULT_DOWNLOAD_TOKEN are set.
    await writeFile(world.flowerPath, vaultFlower, "utf8");
    const fetchSpy = vi.fn(() => {
      throw new Error("inspect --local must not call Vault");
    });
    const localCapture = captureIo(world, {
      env: {
        VAULT_BASE_URL: vaultBase,
        VAULT_DOWNLOAD_TOKEN: downloadToken,
      },
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const localCode = await runCli(["inspect", "--local"], localCapture.io);
    expect(localCode).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(localCapture.stdout())).toMatchObject({
      command: "inspect",
      snapshotSource: "local",
      ok: false,
    });
  });
});

describe("cli / run Vault read-only preview without VAULT_ADMIN_TOKEN", () => {
  function mockVaultServer(
    flowerYaml: string,
    immYaml: string,
    options: { baselineVersion: string; downloadToken: string; baseUrl: string },
  ) {
    const immDigest = sha256HexText(immYaml);
    const mainYaml = `proxy-providers:
  Flower:
    type: http
    url: ${options.baseUrl}/provider/flower/${options.downloadToken}
  ImmTelecom:
    type: http
    url: ${options.baseUrl}/managed-provider/imm/${immDigest}/${options.downloadToken}
proxy-groups: []
rules: [MATCH,DIRECT]
`;
    const requests: Array<{ path: string; auth: string | null }> = [];
    const fetchImpl: VaultFetch = (async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      requests.push({ path, auth: request.headers.get("authorization") });
      if (path === "/api/providers") {
        if (!request.headers.get("authorization")) {
          return new Response("unauthorized", { status: 401 });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            data: [
              {
                slug: "main",
                name: "Main",
                latestVersion: { versionId: options.baselineVersion },
              },
              {
                slug: "flower",
                name: "Flower",
                latestVersion: { versionId: "f-v1" },
              },
              {
                slug: "imm",
                name: "ImmTelecom",
                latestVersion: { versionId: "i-v1" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (path === `/config/main/${options.downloadToken}`) {
        return new Response(mainYaml, { status: 200 });
      }
      if (path === `/provider/flower/${options.downloadToken}`) {
        return new Response(flowerYaml, { status: 200 });
      }
      if (
        path === `/managed-provider/imm/${immDigest}/${options.downloadToken}`
      ) {
        return new Response(immYaml, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as VaultFetch;
    return { fetchImpl, requests };
  }

  it("allows download-token-only Vault preview with baselineMainVersion=null and previewOnly=true, and blocks publish", async () => {
    const world = await makeWorld();
    await populateOneFlowerCache(world);
    const flowerYaml = await readFile(world.flowerPath, "utf8");
    const immYaml = await readFile(world.immPath, "utf8");
    const baseUrl = "https://vault.example.invalid";
    const downloadToken = "preview-download-token";
    const mock = mockVaultServer(flowerYaml, immYaml, {
      baselineVersion: "main-v-locked",
      downloadToken,
      baseUrl,
    });

    const { io, stdout, stderr } = captureIo(world, {
      env: {
        VAULT_BASE_URL: baseUrl,
        VAULT_DOWNLOAD_TOKEN: downloadToken,
      },
      fetchImpl: mock.fetchImpl,
    });
    const code = await runCli(["run"], io);
    expect(code, stderr()).toBe(0);
    const summary = JSON.parse(stdout()) as Record<string, unknown>;
    expect(summary).toMatchObject({
      command: "run",
      ok: true,
      validationOk: true,
      baselineMainVersion: null,
      previewOnly: true,
    });
    expect(mock.requests.some((req) => req.path === "/api/providers")).toBe(
      false,
    );
    expect(mock.requests.every((req) => req.auth === null)).toBe(true);

    const runId = String(summary.runId);
    const manifest = await readRunManifest(world.stateDir, runId);
    expect(manifest.baselineMainVersion).toBeNull();
    const report = await readRunArtifactText(
      world.stateDir,
      runId,
      "report.md",
    );
    expect(report).toContain("previewOnly: true");

    // Attempting to publish a previewOnly run must fail closed with
    // MISSING_BASELINE_VERSION before contacting Vault.
    mock.requests.length = 0;
    const pubCapture = captureIo(world, {
      env: {
        VAULT_BASE_URL: baseUrl,
        VAULT_DOWNLOAD_TOKEN: downloadToken,
        VAULT_ADMIN_TOKEN: "admin-token",
      },
      fetchImpl: mock.fetchImpl,
    });
    const pubCode = await runCli(["publish", "--run", runId], pubCapture.io);
    expect(pubCode).toBe(1);
    expect(JSON.parse(pubCapture.stderr())).toMatchObject({
      command: "publish",
      ok: false,
      error: { code: "MISSING_BASELINE_VERSION" },
    });
    expect(mock.requests).toEqual([]);
  });

  it("locks baselineMainVersion and sets previewOnly=false when VAULT_ADMIN_TOKEN is provided", async () => {
    const world = await makeWorld();
    await populateOneFlowerCache(world);
    const flowerYaml = await readFile(world.flowerPath, "utf8");
    const immYaml = await readFile(world.immPath, "utf8");
    const baseUrl = "https://vault.example.invalid";
    const downloadToken = "preview-download-token";
    const mock = mockVaultServer(flowerYaml, immYaml, {
      baselineVersion: "main-v-locked",
      downloadToken,
      baseUrl,
    });

    const { io, stdout, stderr } = captureIo(world, {
      env: {
        VAULT_BASE_URL: baseUrl,
        VAULT_DOWNLOAD_TOKEN: downloadToken,
        VAULT_ADMIN_TOKEN: "admin-token",
      },
      fetchImpl: mock.fetchImpl,
    });
    const code = await runCli(["run"], io);
    expect(code, stderr()).toBe(0);
    const summary = JSON.parse(stdout()) as Record<string, unknown>;
    expect(summary).toMatchObject({
      command: "run",
      ok: true,
      validationOk: true,
      baselineMainVersion: "main-v-locked",
      previewOnly: false,
    });
    expect(
      mock.requests.filter((req) => req.path === "/api/providers"),
    ).toHaveLength(2);
    const report = await readRunArtifactText(
      world.stateDir,
      String(summary.runId),
      "report.md",
    );
    expect(report).not.toContain("previewOnly: true");
  });
});

describe("cli / publish artifact guards", () => {
  it("rejects a modified artifact by SHA-256 and never contacts Vault", async () => {
    const world = await makeWorld();
    await populateOneFlowerCache(world);
    const run = await runFromCache(world);
    await writeFile(
      join(world.stateDir, "runs", run.runId, "main.generated.yaml"),
      "tampered\n",
      "utf8",
    );
    const fetchSpy = vi.fn();
    const { io, stdout, stderr } = captureIo(world, {
      env: { VAULT_BASE_URL: "https://vault.example.invalid" },
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const code = await runCli(["publish", "--run", run.runId], io);
    expect(code).toBe(1);
    expect(stdout()).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(stderr())).toMatchObject({
      command: "publish",
      ok: false,
      error: {
        code: "ARTIFACT_INVALID",
        details: {
          artifact: "main.generated.yaml",
          stateCode: "ARTIFACT_INTEGRITY",
        },
      },
    });
    expect(await readLastVerified(world.stateDir)).toBeNull();
  });

  it("refuses a run whose manifest validation.ok is false before any Vault call", async () => {
    const world = await makeWorld();
    await writeRunArtifacts(world.stateDir, {
      runId: "unvalidated-run",
      createdAt: "2026-12-25T13:20:00.000Z",
      baselineMainVersion,
      policyVersion: 1,
      planStatus: "ok",
      inputDigests: {
        policy: "p",
        mainSource: "m",
        providers: { flower: "f", imm: "i" },
      },
      validation: { ok: false, issueCount: 2 },
      artifacts: [{ path: "plan.json", content: "{}\n" }],
    });
    const fetchSpy = vi.fn();
    const { io, stdout, stderr } = captureIo(world, {
      env: { VAULT_BASE_URL: "https://vault.example.invalid" },
      fetchImpl: fetchSpy as unknown as CliIo["fetchImpl"],
    });
    const code = await runCli(["publish", "--run", "unvalidated-run"], io);
    expect(code).toBe(1);
    expect(stdout()).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(stderr())).toMatchObject({
      command: "publish",
      ok: false,
      error: { code: "RUN_NOT_VALIDATED" },
    });
  });
});

describe("cli / EDGE_MAIN_SOURCE_URL remote authoritative source", () => {
  it("fetches authoritative main.source.yaml over local loopback HTTP for run and inspect without leaking the URL", async () => {
    const world = await makeWorld();
    await populateOneFlowerCache(world);
    // Deliberately make local main.source.yaml distinct so we prove remote was used.
    await writeFile(world.mainSourcePath, "proxy-groups: []\n", "utf8");
    const remoteYaml = `# remote-authoritative-comment\n${localMainSource()}`;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/yaml; charset=utf-8" });
      res.end(remoteYaml);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const secretRemoteUrl = `http://127.0.0.1:${port}/down/secret-source-token-xyz.yaml`;
    try {
      const runCap = captureIo(world, {
        env: { EDGE_MAIN_SOURCE_URL: secretRemoteUrl },
      });
      const runCode = await runCli(["run", "--from-cache"], runCap.io);
      expect(runCode, runCap.stderr()).toBe(0);
      expect(runCap.stdout()).not.toContain("secret-source-token-xyz");
      const summary = JSON.parse(runCap.stdout()) as Record<string, unknown>;
      expect(summary).toMatchObject({
        command: "run",
        ok: true,
        mainSourceMode: "remote",
      });
      const runId = String(summary.runId);
      const generated = await readRunArtifactText(
        world.stateDir,
        runId,
        "main.generated.yaml",
      );
      expect(generated).toContain("# remote-authoritative-comment");
      const report = await readRunArtifactText(
        world.stateDir,
        runId,
        "report.md",
      );
      expect(report).not.toContain("secret-source-token-xyz");
      const manifest = await readRunManifest(world.stateDir, runId);
      expect(JSON.stringify(manifest)).not.toContain("secret-source-token-xyz");

      const inspectCap = captureIo(world, {
        env: { EDGE_MAIN_SOURCE_URL: secretRemoteUrl },
      });
      const inspectCode = await runCli(["inspect", "--local"], inspectCap.io);
      expect(inspectCode).toBe(1); // no last-verified yet -> NO_SELECTION_REFERENCE
      expect(inspectCap.stdout()).not.toContain("secret-source-token-xyz");
      expect(JSON.parse(inspectCap.stdout())).toMatchObject({
        command: "inspect",
        mainSourceMode: "remote",
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("fails closed when EDGE_MAIN_SOURCE_URL returns HTTP error or invalid YAML without falling back to local file or echoing URL", async () => {
    const world = await makeWorld();
    await populateOneFlowerCache(world);
    let mode: "http500" | "badYaml" | "oversized" = "http500";
    const server = http.createServer((_req, res) => {
      if (mode === "http500") {
        res.writeHead(500);
        res.end("boom");
      } else if (mode === "badYaml") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>login required</html>");
      } else {
        res.writeHead(200, {
          "content-type": "text/yaml",
          "content-length": String(5 * 1024 * 1024),
        });
        res.end("proxy-groups: []\n");
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const secretRemoteUrl = `http://127.0.0.1:${port}/down/never-echo-this-token.yaml`;
    try {
      for (const nextMode of ["http500", "badYaml", "oversized"] as const) {
        mode = nextMode;
        const cap = captureIo(world, {
          env: { EDGE_MAIN_SOURCE_URL: secretRemoteUrl },
        });
        const code = await runCli(["run", "--from-cache"], cap.io);
        expect(code).toBe(1);
        expect(cap.stdout()).toBe("");
        expect(cap.stderr()).not.toContain("never-echo-this-token");
        expect(cap.stderr()).not.toContain(`127.0.0.1:${port}`);
        expect(JSON.parse(cap.stderr())).toMatchObject({
          command: "run",
          ok: false,
          error: { code: "InputError" },
        });
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
