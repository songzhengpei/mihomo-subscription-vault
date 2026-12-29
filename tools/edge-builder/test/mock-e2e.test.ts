import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isProcessAlive } from "../src/child-process";
import {
  fingerprintProxyConfig,
  makeNodeId,
  type NormalizedNode,
} from "../src/inputs";
import {
  DEFAULT_FLOWER_JITTER_MS,
  DEFAULT_FLOWER_CONCURRENCY,
  DEFAULT_IMM_CONCURRENCY,
  DEFAULT_IMM_JITTER_MS,
  IMM_HARD_LIMIT,
  allocateLoopbackPorts,
  buildIsolatedMihomoConfig,
  runIsolatedProbes,
  selectFlowerStagePlans,
  type EngineStartedInfo,
  type MihomoProbeCandidate,
  type NodeProbeContext,
  type NodeProbeExecutor,
  type RunnerOptions,
} from "../src/mihomo-runner";
import { serializePlan, buildPlan } from "../src/planner";
import { createDefaultPolicy, type Policy } from "../src/policy";
import {
  CURRENT_PROBE_VERSIONS,
  DEFAULT_PROBE_TTL_MS,
  createProbeCacheKey,
  loadProbeCache,
  readCachedProbe,
  writeProbeCacheEntry,
} from "../src/state";

const MOCK_ENGINE = fileURLToPath(
  new URL("./support/mock-mihomo.mjs", import.meta.url),
);
const roots: string[] = [];

async function newTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "edge-builder-e2e-test-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

interface Simulation {
  policy: Policy;
  candidates: MihomoProbeCandidate[];
  nodes: NormalizedNode[];
  flowerNames: string[];
  immNames: string[];
}

function buildSimulation(): Simulation {
  const policy = createDefaultPolicy();
  const flowerNames = Array.from(
    { length: 88 },
    (_, index) => `F-${String(index).padStart(3, "0")}`,
  );
  const immNames = Array.from(
    { length: 106 },
    (_, index) => `I-${String(index).padStart(3, "0")}`,
  );
  const candidates: MihomoProbeCandidate[] = [];
  for (const [batch, names] of [
    ["flower", flowerNames],
    ["imm", immNames],
  ] as const) {
    for (const [index, rawName] of names.entries()) {
      const provider = batch;
      const proxyConfig = {
        name: rawName,
        type: "http",
        server: "127.0.0.1",
        port: (provider === "flower" ? 40_000 : 41_000) + index,
      };
      const node: NormalizedNode = {
        id: makeNodeId(provider, rawName),
        provider,
        providerName: provider === "flower" ? "Flower" : "ImmTelecom",
        displayName: rawName,
        originalServer: "127.0.0.1",
        port: proxyConfig.port,
        protocol: "http",
        ingressId: index % 2 === 0 ? "mock-entry-a" : "mock-entry-b",
        configFingerprint: fingerprintProxyConfig(proxyConfig),
        sourceOrder: index,
      };
      candidates.push({ node, proxyConfig });
    }
  }
  policy.candidates.flowerLowMultiplier = flowerNames.slice(0, 4);
  policy.candidates.edge01.imm = immNames.slice(0, 6);
  policy.candidates.edge02.flower = flowerNames.slice(0, 50);
  policy.candidates.edge03.flower = flowerNames.slice(0, 50);
  policy.candidates.edge02.imm = ["I-005", "I-010", "I-026"];
  policy.candidates.edge03.immByCountry = {
    US: immNames.slice(10, 15),
    SG: ["I-005", ...immNames.slice(15, 19)],
  };
  return {
    policy,
    candidates,
    nodes: candidates.map((candidate) => candidate.node),
    flowerNames,
    immNames,
  };
}

function countryForFlower(index: number): string {
  if (index < 20) return "US";
  if (index < 35) return "SG";
  if (index < 43) return "DE";
  return "NL";
}

interface HarnessCall {
  context: NodeProbeContext;
  started: number;
  ended: number;
}

interface ProbeHarness {
  probeNode: NodeProbeExecutor;
  calls: HarnessCall[];
  activeByPool: {
    flower: number;
    imm: number;
    maxFlower: number;
    maxImm: number;
  };
  maxSameNodeActive: number;
}

function createHarness(delayMs: { flower: number; imm: number }): ProbeHarness {
  const calls: HarnessCall[] = [];
  const activeByPool = { flower: 0, imm: 0, maxFlower: 0, maxImm: 0 };
  const activeByNode = new Map<string, number>();
  let maxSameNodeActive = 0;
  const probeNode: NodeProbeExecutor = async (context) => {
    const call: HarnessCall = { context, started: Date.now(), ended: 0 };
    calls.push(call);
    const pool = context.pool;
    activeByPool[pool] += 1;
    if (pool === "flower") {
      activeByPool.maxFlower = Math.max(
        activeByPool.maxFlower,
        activeByPool.flower,
      );
    } else {
      activeByPool.maxImm = Math.max(activeByPool.maxImm, activeByPool.imm);
    }
    const sameNode = (activeByNode.get(context.node.id) ?? 0) + 1;
    activeByNode.set(context.node.id, sameNode);
    maxSameNodeActive = Math.max(maxSameNodeActive, sameNode);
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs[pool]));
      const output: Awaited<ReturnType<NodeProbeExecutor>> = {};
      const index = Number(context.node.displayName.slice(2));
      if (context.suites.connectivity) {
        output.connectivity = {
          state: "PASS",
          facts: { latencyMs: 20 + (index % 7) },
        };
      }
      if (context.suites.youtube) {
        output.youtube = {
          state: "PASS",
          facts: {
            ttfbMs: 100 + index,
            gl: "RU",
            premiumUnavailable: true,
            status: 200,
          },
        };
      }
      if (context.suites.ai) {
        let country: string;
        if (context.pool === "flower") {
          country = countryForFlower(index);
        } else if (context.labels.includes("edge03:US")) {
          country = "US";
        } else {
          country = "SG";
        }
        output.ai = {
          ipMeta: {
            state: "PASS",
            facts: {
              country,
              egressFingerprint: `mock-egress-${context.node.displayName}`,
              hosting: false,
              abuserScore: 0.1,
            },
          },
          google: { state: "PASS", facts: { status: 200, reason: "ok" } },
          gemini: { state: "PASS", facts: { status: 200, reason: "ok" } },
          chatgpt: { state: "PASS", facts: { status: 200, reason: "ok" } },
        };
      }
      return output;
    } finally {
      call.ended = Date.now();
      activeByNode.set(
        context.node.id,
        (activeByNode.get(context.node.id) ?? 1) - 1,
      );
      activeByPool[pool] -= 1;
    }
  };
  return {
    probeNode,
    calls,
    activeByPool,
    get maxSameNodeActive() {
      return maxSameNodeActive;
    },
  };
}

interface Marker {
  pid: number;
  envKeys: string[];
  sensitiveEnvPresent: string[];
  configKeys: string[];
  hasProxyProviders: boolean;
  hasProxyGroups: boolean;
  proxyNames: string[];
  listeners: Array<{
    name: string;
    type: string;
    port: number;
    listen: string;
    proxy: string;
  }>;
}

interface CapturedEngine {
  info: EngineStartedInfo;
  marker: Marker;
  configText: string;
}

async function waitForMarker(dataDir: string): Promise<Marker> {
  const path = join(dataDir, "mock-engine-observation.json");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      return JSON.parse(await readFile(path, "utf8")) as Marker;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error("mock engine marker did not appear");
}

function baseRunnerOptions(
  sim: Simulation,
  tempRoot: string,
  probeNode: NodeProbeExecutor,
  extra: Partial<RunnerOptions> = {},
): RunnerOptions {
  return {
    policy: sim.policy,
    candidates: sim.candidates,
    mihomoBinary: process.execPath,
    mihomoArgs: [MOCK_ENGINE],
    probeNode,
    tempRoot,
    sleep: async () => undefined,
    random: () => 0.5,
    startupTimeoutMs: 5000,
    shutdownTimeoutMs: 1500,
    ...extra,
  };
}

describe("mock-e2e / 88 Flower + 106 IMM isolated two-stage scheduling", () => {
  it("respects IMM<=14, serial nodes, concurrency, stage targeting/reuse, env whitelist and cleanup", async () => {
    const sim = buildSimulation();
    expect(sim.flowerNames).toHaveLength(88);
    expect(sim.immNames).toHaveLength(106);
    const root = await newTempRoot();
    const harness = createHarness({ flower: 12, imm: 15 });
    const captured: CapturedEngine[] = [];
    const requestedDelays: number[] = [];
    const saved = {
      VAULT_ADMIN_TOKEN: process.env.VAULT_ADMIN_TOKEN,
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
      NODE_OPTIONS: process.env.NODE_OPTIONS,
    };
    process.env.VAULT_ADMIN_TOKEN = "mock-vault-secret";
    process.env.AWS_SECRET_ACCESS_KEY = "mock-aws-secret";
    process.env.NODE_OPTIONS = "--trace-warnings";
    try {
      const result = await runIsolatedProbes(
        baseRunnerOptions(sim, root, harness.probeNode, {
          sleep: async (ms) => {
            requestedDelays.push(ms);
          },
          onEngineStarted: async (info) => {
            const marker = await waitForMarker(info.tempDir);
            captured.push({
              info,
              marker,
              configText: await readFile(info.configPath, "utf8"),
            });
          },
        }),
      );

      // Inventory is 194, but stage A only selects its 50 Flower candidates.
      expect(result.phaseA.selectedNodeIds).toHaveLength(50);
      expect(result.phaseA.completedNodeIds).toHaveLength(50);
      expect(result.phaseA.listenerCount).toBe(50);
      expect(result.phaseB.targetCountries).toEqual(["US", "SG"]);
      expect(result.phaseB.neededNodeIds).toHaveLength(16);
      expect(result.phaseB.selectedNodeIds).toHaveLength(IMM_HARD_LIMIT);
      expect(result.phaseB.selectedNodeIds).toHaveLength(14);
      expect(result.phaseB.completedNodeIds).toHaveLength(14);
      expect(result.phaseB.droppedByImmCap).toHaveLength(2);
      expect(result.immUniqueProbedCount).toBeLessThanOrEqual(14);
      expect(result.immUniqueProbedCount).toBe(14);

      const flowerCalls = harness.calls.filter(
        (call) => call.context.phase === "A",
      );
      const immCalls = harness.calls.filter(
        (call) => call.context.phase === "B",
      );
      expect(flowerCalls).toHaveLength(50);
      expect(immCalls).toHaveLength(14);
      expect(flowerCalls.every((call) => call.context.pool === "flower")).toBe(
        true,
      );
      expect(immCalls.every((call) => call.context.pool === "imm")).toBe(true);
      // Phase ordering: every Flower call finished before any IMM call started.
      expect(
        Math.max(...flowerCalls.map((call) => call.ended)),
      ).toBeLessThanOrEqual(Math.min(...immCalls.map((call) => call.started)));
      const allIds = harness.calls.map((call) => call.context.node.id);
      expect(new Set(allIds).size).toBe(allIds.length); // cross-group node reused once
      expect(harness.maxSameNodeActive).toBe(1);
      expect(harness.activeByPool.maxFlower).toBe(DEFAULT_FLOWER_CONCURRENCY);
      expect(harness.activeByPool.maxImm).toBe(DEFAULT_IMM_CONCURRENCY);
      expect(result.phaseA.observedMaxActive).toBeLessThanOrEqual(3);
      expect(result.phaseA.observedMaxActive).toBe(3);
      expect(result.phaseB.observedMaxActive).toBe(DEFAULT_IMM_CONCURRENCY);

      const shared = immCalls.find(
        (call) => call.context.node.displayName === "I-005",
      );
      expect(shared?.context.labels).toEqual(["edge01", "edge02", "edge03:SG"]);
      expect(shared?.context.requestedProbes).toEqual([
        "connectivity",
        "youtube",
        "ipMeta",
        "google",
        "gemini",
        "chatgpt",
      ]);
      expect(shared?.context.suites).toEqual({
        connectivity: true,
        youtube: true,
        ai: true,
      });
      const sharedUs = immCalls.find(
        (call) => call.context.node.displayName === "I-010",
      );
      expect(sharedUs?.context.labels).toEqual(["edge02", "edge03:US"]);
      expect(sharedUs?.context.suites.connectivity).toBe(false);
      expect(sharedUs?.context.suites.youtube).toBe(true);
      expect(sharedUs?.context.suites.ai).toBe(true);
      // No dropped IMM node and no E03 IMM for a non-target country was probed.
      // Edge 02 IMM (priority 500) is protected ahead of Edge 03 (priority 1000+),
      // so I-026 is probed while tail SG IMM nodes (I-017, I-018) are dropped by cap 14.
      const probedImmNames = new Set(
        immCalls.map((call) => call.context.node.displayName),
      );
      expect(probedImmNames.has("I-026")).toBe(true);
      expect(probedImmNames.has("I-017")).toBe(false);
      expect(probedImmNames.has("I-018")).toBe(false);
      expect(probedImmNames.has("I-100")).toBe(false);
      // In each phase every call has a distinct listener port bound to its node.
      for (const phaseCalls of [flowerCalls, immCalls]) {
        const ports = phaseCalls.map((call) => call.context.listenerPort);
        expect(new Set(ports).size).toBe(phaseCalls.length);
        expect(
          phaseCalls.every(
            (call) =>
              call.context.proxyUrl ===
              `http://127.0.0.1:${call.context.listenerPort}`,
          ),
        ).toBe(true);
      }

      // Default jitter ranges are present even though sleep is virtualized.
      expect(requestedDelays).toHaveLength(64);
      for (const delay of requestedDelays.slice(0, 50)) {
        expect(delay).toBeGreaterThanOrEqual(DEFAULT_FLOWER_JITTER_MS.minMs);
        expect(delay).toBeLessThanOrEqual(DEFAULT_FLOWER_JITTER_MS.maxMs);
      }
      for (const delay of requestedDelays.slice(50)) {
        expect(delay).toBeGreaterThanOrEqual(DEFAULT_IMM_JITTER_MS.minMs);
        expect(delay).toBeLessThanOrEqual(DEFAULT_IMM_JITTER_MS.maxMs);
      }

      expect(captured).toHaveLength(2);
      expect(captured.map((entry) => entry.info.listeners.length)).toEqual([
        50, 14,
      ]);
      expect(result.engines.map((engine) => engine.listenerCount)).toEqual([
        50, 14,
      ]);
      for (const engine of captured) {
        expect(engine.info.listeners).toHaveLength(
          engine.marker.listeners.length,
        );
        expect(
          new Set(engine.marker.listeners.map((listener) => listener.port))
            .size,
        ).toBe(engine.marker.listeners.length);
        expect(
          engine.marker.listeners.every(
            (listener) =>
              listener.listen === "127.0.0.1" &&
              listener.type === "mixed" &&
              listener.proxy.startsWith("eb-"),
          ),
        ).toBe(true);
        expect(engine.marker.hasProxyProviders).toBe(false);
        expect(engine.marker.hasProxyGroups).toBe(false);
        expect(engine.marker.configKeys).not.toContain("proxy-providers");
        expect(engine.marker.configKeys).not.toContain("proxy-groups");
        expect(engine.configText).not.toMatch(
          /proxy-providers|proxy-groups|health-check|url-test|fallback/,
        );
        expect(engine.marker.proxyNames).toHaveLength(
          engine.info.listeners.length,
        );
        // Child environment is a whitelist, not the caller's environment.
        const upperEnv = engine.marker.envKeys.map((key) => key.toUpperCase());
        expect(upperEnv).not.toContain("VAULT_ADMIN_TOKEN");
        expect(upperEnv).not.toContain("AWS_SECRET_ACCESS_KEY");
        expect(upperEnv).not.toContain("NODE_OPTIONS");
        expect(engine.marker.sensitiveEnvPresent).toEqual([]);
      }
      expect(
        JSON.stringify(captured.map((entry) => entry.marker)),
      ).not.toContain("mock-vault-secret");

      // Normal exit leaves no process, listener, config, provider or staging file.
      expect(await readdir(root)).toEqual([]);
      expect(
        result.engines.every((engine) => !isProcessAlive(engine.pid)),
      ).toBe(true);

      const finalPlan = buildPlan({
        policy: sim.policy,
        nodes: sim.nodes,
        observations: result.observations,
      });
      expect(finalPlan.status).toBe("ok");
      expect(finalPlan.selections.edge03.primaryCountry).toBe("US");
      expect(
        finalPlan.selections.edge03.tiers.map((tier) => tier.country),
      ).toEqual(["US", "SG"]);
      expect(finalPlan.selections.edge01.immFallback.length).toBe(4);
      expect(finalPlan.selections.edge02.immFallback).toHaveLength(3); // I-026 protected ahead of E03
      expect(serializePlan(finalPlan)).not.toContain("mock-vault-secret");
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("reaps the child and removes all temporary files when the run is aborted", async () => {
    const sim = buildSimulation();
    const root = await newTempRoot();
    const controller = new AbortController();
    let captured: EngineStartedInfo | undefined;
    let probeCalls = 0;
    const probeNode: NodeProbeExecutor = async (_context) => {
      probeCalls += 1;
      if (!controller.signal.aborted) {
        controller.abort(new Error("intentional mock abort"));
      }
      return {
        connectivity: { state: "PASS", facts: { latencyMs: 1 } },
        youtube: {
          state: "PASS",
          facts: { ttfbMs: 1, gl: "RU", premiumUnavailable: true },
        },
        ai: {
          ipMeta: { state: "PASS", facts: { country: "US" } },
          google: { state: "PASS" },
          gemini: { state: "PASS" },
          chatgpt: { state: "PASS" },
        },
      };
    };
    await expect(
      runIsolatedProbes(
        baseRunnerOptions(sim, root, probeNode, {
          signal: controller.signal,
          onEngineStarted: (info) => {
            captured = info;
          },
        }),
      ),
    ).rejects.toThrow("intentional mock abort");
    expect(probeCalls).toBeGreaterThanOrEqual(1);
    expect(captured).toBeDefined();
    expect(captured?.pid).toBeDefined();
    expect(isProcessAlive(captured?.pid ?? -1)).toBe(false);
    expect(await readdir(root)).toEqual([]);
    expect(captured?.listeners.length).toBe(50);
  });

  it("filters main DNS/hosts resolver config down to candidate ingress domains", async () => {
    const sim = buildSimulation();
    const sample = sim.candidates.slice(0, 2).map((candidate, index) => ({
      ...candidate,
      node: {
        ...candidate.node,
        originalServer: `entry-${index}.example.invalid`,
      },
    }));
    const ports = await allocateLoopbackPorts(sample.length);
    const built = buildIsolatedMihomoConfig({
      candidates: sample,
      ports,
      resolver: {
        dns: {
          enable: true,
          listen: "0.0.0.0:1053",
          "enhanced-mode": "fake-ip",
          "fake-ip-range": "198.18.0.1/16",
          "fake-ip-filter": ["rule-set:private", "+.example.invalid"],
          "fallback-filter": { geoip: true },
          "nameserver-policy": {
            "+.example.invalid": ["https://resolver.example.invalid/dns-query"],
            "+.unrelated.invalid": ["https://other.example.invalid/dns-query"],
          },
          "proxy-server-nameserver-policy": {
            "+.example.invalid": [
              "https://resolver2.example.invalid/dns-query",
            ],
            "+.unrelated.invalid": ["https://other2.example.invalid/dns-query"],
          },
        },
        hosts: {
          "entry-0.example.invalid": "127.0.0.1",
          "entry-1.example.invalid": "127.0.0.1",
          "unrelated.invalid": "203.0.113.2",
        },
      },
    });
    expect(built.config.dns).toMatchObject({
      enable: true,
      "nameserver-policy": {
        "+.example.invalid": ["https://resolver.example.invalid/dns-query"],
      },
      "proxy-server-nameserver-policy": {
        "+.example.invalid": ["https://resolver2.example.invalid/dns-query"],
      },
    });
    const isolatedDns = built.config.dns as Record<string, unknown>;
    expect(isolatedDns.listen).toBeUndefined();
    expect(isolatedDns["enhanced-mode"]).toBeUndefined();
    expect(isolatedDns["fake-ip-range"]).toBeUndefined();
    expect(isolatedDns["fake-ip-filter"]).toBeUndefined();
    expect(isolatedDns["fallback-filter"]).toBeUndefined();
    expect(built.config.hosts).toEqual({
      "entry-0.example.invalid": "127.0.0.1",
      "entry-1.example.invalid": "127.0.0.1",
    });
    expect(JSON.stringify(built.config)).not.toContain("unrelated");
    expect(JSON.stringify(built.config)).not.toContain("proxy-providers");
    expect(JSON.stringify(built.config)).not.toContain("proxy-groups");
    // The caller's resolver object is not mutated by AST/JS filtering.
    expect(sample[0]?.node.originalServer).toBe("entry-0.example.invalid");
  });
});

describe("mock-e2e / runner cache and Flower regex prefilters", () => {
  const CACHE_NOW = 1_800_000_000_000;

  it("reuses all cached probes for both stages without starting an engine or calling probeNode", async () => {
    const sim = buildSimulation();
    const root = await newTempRoot();
    const stateDir = join(root, "state");
    const engineRoot = join(root, "engine");
    const firstHarness = createHarness({ flower: 1, imm: 1 });
    const first = await runIsolatedProbes(
      baseRunnerOptions(sim, engineRoot, firstHarness.probeNode, {
        cache: { stateDir, mode: "read-write", now: CACHE_NOW },
      }),
    );
    expect(first.engines).toHaveLength(2);
    const entries = Object.keys((await loadProbeCache(stateDir)).entries);
    expect(entries.length).toBeGreaterThan(100);
    const cachePath = join(stateDir, "probe-cache.json");
    const cacheBefore = await readFile(cachePath, "utf8");

    let probeCalls = 0;
    const neverProbe: NodeProbeExecutor = async () => {
      probeCalls += 1;
      throw new Error("cache hit must not call probeNode");
    };
    const second = await runIsolatedProbes(
      baseRunnerOptions(sim, engineRoot, neverProbe, {
        mihomoBinary: join(root, "no-mihomo-is-needed"),
        cache: { stateDir, mode: "read-only", now: CACHE_NOW + 1 },
        onEngineStarted: () => {
          throw new Error("all-cached stage must not start an engine");
        },
      }),
    );
    expect(probeCalls).toBe(0);
    expect(second.engines).toEqual([]);
    expect(second.phaseA).toMatchObject({
      listenerCount: 0,
      observedMaxActive: 0,
      probedNodeIds: [],
    });
    expect(second.phaseA.cachedNodeIds).toHaveLength(50);
    expect(second.phaseA.completedNodeIds).toHaveLength(50);
    expect(second.phaseB).toMatchObject({
      listenerCount: 0,
      observedMaxActive: 0,
      probedNodeIds: [],
    });
    expect(second.phaseB.cachedNodeIds).toHaveLength(14);
    expect(second.phaseB.completedNodeIds).toHaveLength(14);
    expect(second.immUniqueProbedCount).toBe(0);
    expect(second.observations).toEqual(first.observations);
    expect(await readFile(cachePath, "utf8")).toBe(cacheBefore);
  }, 20_000);

  it("reuses only the cached probe type, still runs the other suites, and does not refresh cached TTL", async () => {
    const sim = buildSimulation();
    const root = await newTempRoot();
    const stateDir = join(root, "state");
    const engineRoot = join(root, "engine");
    const cachedNode = sim.nodes.find((node) => node.displayName === "F-000");
    if (!cachedNode) throw new Error("simulation node missing");
    const identity = {
      configFingerprint: cachedNode.configFingerprint,
      probeVersion: CURRENT_PROBE_VERSIONS.connectivity,
      probeType: "connectivity" as const,
    };
    await writeProbeCacheEntry(
      stateDir,
      identity,
      { state: "PASS", facts: { latencyMs: 777 } },
      { now: CACHE_NOW },
    );
    const harness = createHarness({ flower: 1, imm: 1 });
    const result = await runIsolatedProbes(
      baseRunnerOptions(sim, engineRoot, harness.probeNode, {
        cache: { stateDir, mode: "read-write", now: CACHE_NOW + 5 },
      }),
    );
    const call = harness.calls.find(
      (entry) => entry.context.node.id === cachedNode.id,
    );
    expect(call?.context.cachedProbes).toEqual(["connectivity"]);
    expect(call?.context.requestedProbes).not.toContain("connectivity");
    expect(call?.context.suites.connectivity).toBe(false);
    expect(
      call?.context.cachedObservations.connectivity?.facts?.latencyMs,
    ).toBe(777);
    expect(
      result.observations.connectivity?.[cachedNode.id]?.facts?.latencyMs,
    ).toBe(777);
    const cache = await loadProbeCache(stateDir);
    const key = createProbeCacheKey(identity);
    expect(cache.entries[key]?.createdAt).toBe(CACHE_NOW);
    expect(cache.entries[key]?.expiresAt).toBe(
      CACHE_NOW + DEFAULT_PROBE_TTL_MS.connectivity,
    );
    expect(
      await readCachedProbe(stateDir, identity, {
        now: CACHE_NOW + DEFAULT_PROBE_TTL_MS.connectivity,
      }),
    ).toBeNull();
    // The non-cached suites were freshly probed and written with this run's clock.
    const youtubeKey = createProbeCacheKey({
      configFingerprint: cachedNode.configFingerprint,
      probeVersion: CURRENT_PROBE_VERSIONS.youtube,
      probeType: "youtube",
    });
    expect(cache.entries[youtubeKey]?.createdAt).toBe(CACHE_NOW + 5);
  }, 20_000);

  it("applies Edge 02/03 flowerExcludePatterns before probing and lets exclusion win over exact names", () => {
    const sim = buildSimulation();
    const policy = sim.policy;
    policy.candidates.edge02.flower = ["F-030"];
    policy.candidates.edge03.flower = ["F-031"];
    policy.candidates.edge02.flowerExcludePatterns = ["(?i)^f-030$"];
    policy.candidates.edge03.flowerExcludePatterns = [
      "(?i)剩余|到期",
      "^F-031$",
    ];
    const plans = selectFlowerStagePlans(policy, sim.nodes);
    expect(plans.some((plan) => plan.node.displayName === "F-030")).toBe(false);
    expect(plans.some((plan) => plan.node.displayName === "F-031")).toBe(false);

    // A non-excluded medium node in both edges still gets both suites.
    policy.candidates.edge02.flower = ["F-040", "F-041"];
    policy.candidates.edge03.flower = ["F-040", "F-041"];
    policy.candidates.edge02.flowerExcludePatterns = ["(?i)^f-040$"];
    policy.candidates.edge03.flowerExcludePatterns = [];
    const mixed = selectFlowerStagePlans(policy, sim.nodes).find(
      (plan) => plan.node.displayName === "F-040",
    );
    expect(mixed?.suites).toEqual({
      connectivity: false,
      youtube: false,
      ai: true,
    });
    expect(mixed?.labels).toEqual(["edge03"]);
  });

  it("honors policy.immMaxNodesPerRun up to 20 and protects edge02.imm from 3-tier edge03 starvation", async () => {
    const sim = buildSimulation();
    sim.policy.immMaxNodesPerRun = 20;
    sim.policy.edge03.maxTiers = 3;
    sim.policy.candidates.edge03.immByCountry = {
      US: sim.immNames.slice(10, 15),
      SG: ["I-005", ...sim.immNames.slice(15, 19)],
      DE: sim.immNames.slice(20, 25),
    };
    const root = await newTempRoot();
    const harness = createHarness({ flower: 1, imm: 1 });
    const result = await runIsolatedProbes(
      baseRunnerOptions(sim, root, harness.probeNode),
    );
    expect(result.phaseB.targetCountries).toEqual(["US", "SG", "DE"]);
    expect(result.phaseB.selectedNodeIds).toHaveLength(20);
    expect(result.immUniqueProbedCount).toBe(20);
    expect(result.phaseB.selectedNodeIds).toContain(makeNodeId("imm", "I-026"));

    // Even when immMaxNodesPerRun is tight (9), edge01 (6) + edge02 unique (2)
    // still outrank edge03 (priority 1000+), preventing edge02 starvation.
    sim.policy.immMaxNodesPerRun = 9;
    const tightRoot = await newTempRoot();
    const tightHarness = createHarness({ flower: 1, imm: 1 });
    const tight = await runIsolatedProbes(
      baseRunnerOptions(sim, tightRoot, tightHarness.probeNode),
    );
    expect(tight.phaseB.selectedNodeIds).toHaveLength(9);
    expect(tight.phaseB.selectedNodeIds).toContain(makeNodeId("imm", "I-005"));
    expect(tight.phaseB.selectedNodeIds).toContain(makeNodeId("imm", "I-010"));
    expect(tight.phaseB.selectedNodeIds).toContain(makeNodeId("imm", "I-026"));
  }, 20_000);

  it("skips Stage B completely (0 IMM connections) when policy.probes.imm.enabled=false and reuses IMM allowlist/verified fallbacks in buildPlan", async () => {
    const sim = buildSimulation();
    sim.policy.probes.imm.enabled = false;
    const root = await newTempRoot();
    const harness = createHarness({ flower: 1, imm: 1 });
    const result = await runIsolatedProbes(
      baseRunnerOptions(sim, root, harness.probeNode),
    );
    expect(result.phaseB.skippedReason).toBe("policy-disabled");
    expect(result.phaseB.probedNodeIds).toEqual([]);
    expect(result.immUniqueProbedCount).toBe(0);
    expect(harness.calls.some((c) => c.context.pool === "imm")).toBe(false);
    expect(result.phaseA.probedNodeIds.length).toBeGreaterThan(0);

    const plan = buildPlan({
      policy: sim.policy,
      nodes: sim.nodes,
      observations: result.observations,
      reuseImmSelections: true,
    });
    expect(plan.status).toBe("ok");
    expect(plan.alerts.some((a) => a.code === "IMM_PROBE_SKIPPED")).toBe(true);
    expect(plan.selections.edge01.immFallback.length).toBeGreaterThan(0);
    expect(plan.selections.edge02.immFallback.length).toBeGreaterThan(0);
    expect(plan.selections.edge03.tiers[0]?.immFallback.length).toBeGreaterThan(0);
  }, 20_000);

  it("enforces persistent 24h cooldown globally for both Flower and IMM after a live probe run", async () => {
    const sim = buildSimulation();
    sim.policy.probes.flower.enabled = true;
    sim.policy.probes.flower.cooldownHours = 24;
    sim.policy.probes.imm.enabled = true;
    sim.policy.probes.imm.cooldownHours = 24;
    const root = await newTempRoot();
    const stateDir = join(root, "state");
    const engineRoot1 = join(root, "engine1");
    const engineRoot2 = join(root, "engine2");
    const startMs = Date.UTC(2026, 11, 26, 10, 0, 0);

    const harness1 = createHarness({ flower: 1, imm: 1 });
    const first = await runIsolatedProbes(
      baseRunnerOptions(sim, engineRoot1, harness1.probeNode, {
        cache: { stateDir, mode: "read-write", now: startMs },
      }),
    );
    expect(first.phaseA.skippedReason).toBeUndefined();
    expect(first.phaseB.skippedReason).toBeUndefined();
    expect(first.phaseA.probedNodeIds.length).toBeGreaterThan(0);
    expect(first.phaseB.probedNodeIds.length).toBeGreaterThan(0);

    // Second run 2 hours later must skip BOTH Stage A (Flower) and Stage B (IMM) with 0 calls.
    const harness2 = createHarness({ flower: 1, imm: 1 });
    const second = await runIsolatedProbes(
      baseRunnerOptions(sim, engineRoot2, harness2.probeNode, {
        cache: {
          stateDir,
          mode: "read-write",
          now: startMs + 2 * 60 * 60_000,
        },
      }),
    );
    expect(second.phaseA.skippedReason).toBe("cooldown-active");
    expect(second.phaseA.cooldownRemainingMs).toBe(22 * 60 * 60_000);
    expect(second.phaseA.probedNodeIds).toEqual([]);
    expect(second.phaseB.skippedReason).toBe("cooldown-active");
    expect(second.phaseB.cooldownRemainingMs).toBe(22 * 60 * 60_000);
    expect(second.phaseB.probedNodeIds).toEqual([]);
    expect(harness2.calls).toHaveLength(0);
  }, 20_000);
});
