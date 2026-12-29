import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { rmSync as removeSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import {
  fingerprintProxyConfig,
  type NodeId,
  type NormalizedNode,
} from "./inputs";
import {
  buildPlan,
  matchesFlowerExcludePattern,
  type ConnectivityFacts,
  type IpMetaFacts,
  type LastVerifiedState,
  type PlannerObservations,
  type ProbeId,
  type ProbeObservation,
  type UdpFacts,
  type YoutubeFacts,
} from "./planner";
import type { Policy, ProviderKey } from "./policy";
import {
  removeDirectoryWithRetry,
  sanitizeChildEnvironment,
  terminateChildProcess,
} from "./child-process";
import {
  probeConnectivity,
  type ConnectivityProbeOptions,
} from "./probes/connectivity";
import { probeYoutube, type YoutubeProbeOptions } from "./probes/youtube";
import {
  probeAiPurity,
  type AiPurityResult,
  type AiPurityProbeOptions,
} from "./probes/ai-purity";
import { probeUdp, type UdpProbeOptions } from "./probes/udp";
import type { IpMetaEndpoints } from "./probes/ip-meta";
import {
  CURRENT_PROBE_VERSIONS,
  DEFAULT_PROBE_TTL_MS,
  evaluateCooldownRemainingMs,
  isCacheableObservationState,
  readCachedProbe,
  readProbeCooldown,
  recordProbeActivity,
  writeProbeCacheEntry,
  type CachedProbeType,
} from "./state";

export {
  sanitizeChildEnvironment,
  terminateChildProcess,
} from "./child-process";

export const DEFAULT_FLOWER_CONCURRENCY = 3;
export const DEFAULT_IMM_CONCURRENCY = 2;
export const IMM_HARD_LIMIT = 14;
export const IMM_MAX_CEILING = 20;
export const FLOWER_CONCURRENCY_RANGE = Object.freeze({ min: 1, max: 5 });
export const IMM_CONCURRENCY_RANGE = Object.freeze({ min: 1, max: 4 });
export const DEFAULT_FLOWER_JITTER_MS = Object.freeze({
  minMs: 1_500,
  maxMs: 3_000,
});
export const DEFAULT_IMM_JITTER_MS = Object.freeze({
  minMs: 5_000,
  maxMs: 8_000,
});

export type RunnerPhase = "A" | "B";

export class MihomoRunnerError extends Error {
  constructor(
    public readonly code:
      | "INVALID_OPTIONS"
      | "INVALID_CANDIDATE"
      | "ENGINE_START_FAILED"
      | "ENGINE_NOT_READY"
      | "PROBE_OUTPUT_MISSING"
      | "CACHE_MISS"
      | "ABORTED",
    message: string,
  ) {
    super(message);
    this.name = "MihomoRunnerError";
  }
}

export interface MihomoProbeCandidate {
  node: NormalizedNode;
  /**
   * Full provider proxy definition in memory. It is only written to an
   * isolated temporary config, never persisted in state/report/cache.
   */
  proxyConfig: Readonly<Record<string, unknown>>;
}

export interface NodeSuites {
  connectivity: boolean;
  youtube: boolean;
  ai: boolean;
  udp?: boolean;
}

export interface NodeProbePlan {
  node: NormalizedNode;
  pool: ProviderKey;
  suites: NodeSuites;
  labels: string[];
}

export interface NodeProbeContext {
  node: NormalizedNode;
  phase: RunnerPhase;
  pool: ProviderKey;
  suites: NodeSuites;
  requestedProbes: ProbeId[];
  /** Probes resolved from state/probe-cache.json and therefore not requested. */
  cachedProbes: ProbeId[];
  cachedObservations: CachedNodeObservations;
  labels: readonly string[];
  /** Dedicated loopback HTTP listener bound to this exact node. */
  proxyUrl: string;
  listenerPort: number;
  signal: AbortSignal;
  chatgptEnabled: boolean;
}

export type AiPurityObservations = Pick<
  AiPurityResult,
  "ipMeta" | "google" | "gemini" | "chatgpt"
>;

export interface NodeProbeOutput {
  connectivity?: ProbeObservation<ConnectivityFacts>;
  youtube?: ProbeObservation<YoutubeFacts>;
  ai?: AiPurityObservations;
  udp?: ProbeObservation<UdpFacts>;
}

export interface CachedNodeObservations {
  connectivity?: ProbeObservation<ConnectivityFacts>;
  youtube?: ProbeObservation<YoutubeFacts>;
  ai?: Partial<AiPurityObservations>;
  udp?: ProbeObservation<UdpFacts>;
}

type MutablePlannerObservations = {
  connectivity: Record<string, ProbeObservation<ConnectivityFacts>>;
  youtube: Record<string, ProbeObservation<YoutubeFacts>>;
  ipMeta: Record<string, ProbeObservation<IpMetaFacts>>;
  google: Record<string, ProbeObservation>;
  gemini: Record<string, ProbeObservation>;
  chatgpt: Record<string, ProbeObservation>;
  udp: Record<string, ProbeObservation<UdpFacts>>;
};

export type NodeProbeExecutor = (
  context: NodeProbeContext,
) => Promise<NodeProbeOutput>;

export interface RunnerProbeTargets {
  connectivityUrl?: string;
  youtubeUrl?: string;
  ipMeta?: IpMetaEndpoints;
  googleUrl?: string;
  geminiUrl?: string;
  chatgptUrl?: string;
  udpStunHost?: string;
  udpStunPort?: number;
  timeoutMs?: number;
}

export interface EngineResolverConfig {
  dns?: Readonly<Record<string, unknown>>;
  hosts?: Readonly<Record<string, string | string[]>>;
}

export interface JitterRange {
  minMs: number;
  maxMs: number;
}

export interface EngineListenerBinding {
  index: number;
  alias: string;
  nodeId: NodeId;
  port: number;
  proxyUrl: string;
}

export interface EngineStartedInfo {
  stage: RunnerPhase;
  pid: number;
  tempDir: string;
  configPath: string;
  listeners: readonly EngineListenerBinding[];
  inlineNodeIds: readonly NodeId[];
}

export interface RunnerOptions {
  policy: Policy;
  /** Source inventory (normalized identity + in-memory proxy config). */
  candidates: readonly MihomoProbeCandidate[];
  lastVerified?: LastVerifiedState | null;
  mihomoBinary?: string;
  /** Extra arguments before `-d/-f` (e.g. a local Node mock engine script). */
  mihomoArgs?: readonly string[];
  flowerConcurrency?: number;
  immConcurrency?: number;
  flowerJitterMs?: JitterRange;
  immJitterMs?: JitterRange;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  probeNode?: NodeProbeExecutor;
  probeTargets?: RunnerProbeTargets;
  resolver?: EngineResolverConfig;
  tempRoot?: string;
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  signal?: AbortSignal;
  onEngineStarted?: (info: EngineStartedInfo) => void | Promise<void>;
  /** Persistent observation cache; omitted means caching is disabled. */
  cache?: RunnerCacheOptions;
  /** Force skipping Stage B (0 IMM connections). */
  skipImmProbe?: boolean;
  /** Explicitly opt into Stage B even when policy.probes.imm.enabled is false (still honors cooldown). */
  includeImmProbe?: boolean;
  /** Bypass persistent IMM cooldown check (CLI emergency override / tests only). */
  ignoreImmCooldown?: boolean;
  /** Bypass persistent cooldown check for BOTH Flower and IMM (CLI emergency override / tests only). */
  ignoreCooldown?: boolean;
}

export interface RunnerCacheOptions {
  stateDir: string;
  /** read-only serves hits without writing; read-write is the default. */
  mode?: "read-only" | "read-write";
  /** Clock override for deterministic TTL tests. */
  now?: number | Date;
  /** --from-cache: fail instead of probing any missing node/probe. */
  requireAllCached?: boolean;
}

export type ProviderProbeSkipReason =
  | "policy-disabled"
  | "explicit-skip"
  | "cooldown-active";

export type ImmProbeSkipReason = ProviderProbeSkipReason;

export interface StageSummary {
  stage: RunnerPhase;
  pool: ProviderKey;
  concurrency: number;
  selectedNodeIds: NodeId[];
  completedNodeIds: NodeId[];
  jitterSamplesMs: number[];
  observedMaxActive: number;
  listenerCount: number;
  cachedNodeIds: NodeId[];
  probedNodeIds: NodeId[];
  skippedReason?: ProviderProbeSkipReason;
  cooldownRemainingMs?: number;
}

export interface PhaseBSummary extends StageSummary {
  targetCountries: string[];
  neededNodeIds: NodeId[];
  droppedByImmCap: NodeId[];
}

export interface IsolatedProbeRunResult {
  observations: PlannerObservations;
  phaseA: StageSummary;
  phaseB: PhaseBSummary;
  /** Unique IMM nodes actually selected/probed in stage B (always <= 14). */
  immUniqueProbedCount: number;
  engines: Array<{
    stage: RunnerPhase;
    pid: number;
    inlineNodeCount: number;
    listenerCount: number;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("Mihomo runner aborted");
  error.name = "AbortError";
  return error;
}

function throwIfSignalAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error ? signal.reason : new Error("aborted"),
      );
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function validateJitter(value: JitterRange, name: string): void {
  if (
    !Number.isFinite(value.minMs) ||
    !Number.isFinite(value.maxMs) ||
    value.minMs < 0 ||
    value.maxMs < value.minMs
  ) {
    throw new MihomoRunnerError(
      "INVALID_OPTIONS",
      `${name} 必须满足 0 <= minMs <= maxMs`,
    );
  }
}

function validateConcurrency(
  value: number,
  range: { min: number; max: number },
  name: string,
): void {
  if (!Number.isInteger(value) || value < range.min || value > range.max) {
    throw new MihomoRunnerError(
      "INVALID_OPTIONS",
      `${name} 必须是 ${range.min}..${range.max} 的整数`,
    );
  }
}

// ---------------------------------------------------------------------------
// Minimal isolated engine config
// ---------------------------------------------------------------------------

function domainPatternMatches(pattern: string, domain: string): boolean {
  const key = pattern.trim().toLowerCase().replace(/\.$/, "");
  const host = domain.toLowerCase().replace(/\.$/, "");
  if (!key) return false;
  if (key.startsWith("+.")) {
    const suffix = key.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  if (key.startsWith("*.")) {
    const suffix = key.slice(2);
    return host.endsWith(`.${suffix}`);
  }
  if (key.startsWith(".")) {
    const suffix = key.slice(1);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return key === host || (!key.includes("*") && host.endsWith(`.${key}`));
}

function candidateDomains(
  candidates: readonly MihomoProbeCandidate[],
): Set<string> {
  return new Set(
    candidates.map((candidate) =>
      candidate.node.originalServer.trim().toLowerCase().replace(/\.$/, ""),
    ),
  );
}

function filterResolverConfig(
  resolver: EngineResolverConfig | undefined,
  candidates: readonly MihomoProbeCandidate[],
): Pick<EngineResolverConfig, "dns" | "hosts"> {
  if (!resolver) return {};
  const domains = candidateDomains(candidates);
  const applies = (pattern: string): boolean => {
    for (const domain of domains) {
      if (domainPatternMatches(pattern, domain)) return true;
    }
    return false;
  };
  const output: Pick<EngineResolverConfig, "dns" | "hosts"> = {};
  if (resolver.hosts) {
    const hosts: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(resolver.hosts)) {
      if (applies(key)) hosts[key] = structuredClone(value);
    }
    if (Object.keys(hosts).length > 0) output.hosts = hosts;
  }
  if (resolver.dns) {
    const dns = structuredClone(resolver.dns) as Record<string, unknown>;
    // Never bind a host DNS port (e.g. 0.0.0.0:1053 collides with OpenClash on
    // host networking) and never pull fake-ip / rule-set / geoip filters into
    // the isolated probe engine (which deliberately has no rule-providers).
    for (const forbidden of [
      "listen",
      "enhanced-mode",
      "fake-ip-range",
      "fake-ip-filter",
      "fake-ip-filter-mode",
      "fake-ip-ttl",
      "fallback",
      "fallback-filter",
    ]) {
      delete dns[forbidden];
    }
    for (const key of [
      "nameserver-policy",
      "proxy-server-nameserver-policy",
      "direct-nameserver-policy",
    ]) {
      const policy = dns[key];
      if (!isRecord(policy)) continue;
      const filtered: Record<string, unknown> = {};
      for (const [pattern, servers] of Object.entries(policy)) {
        if (applies(pattern)) filtered[pattern] = structuredClone(servers);
      }
      if (Object.keys(filtered).length > 0) dns[key] = filtered;
      else delete dns[key];
    }
    if (Object.keys(dns).length > 0) output.dns = dns;
  }
  return output;
}

export interface IsolatedMihomoConfigInput {
  candidates: readonly MihomoProbeCandidate[];
  /** One unique 127.0.0.1 port per candidate, aligned by array index. */
  ports: readonly number[];
  /** Only domains used by these candidates survive hosts/DNS policy filtering. */
  resolver?: EngineResolverConfig;
}

export interface IsolatedMihomoConfigResult {
  config: Record<string, unknown>;
  listeners: EngineListenerBinding[];
  aliases: Record<string, string>;
}

/**
 * Builds a temporary Mihomo config with ONLY inlined selected proxies and one
 * explicit HTTP listener per candidate. There are deliberately no providers,
 * proxy groups, health checks, url-test or fallback entries in this config.
 */
export function buildIsolatedMihomoConfig(
  input: IsolatedMihomoConfigInput,
): IsolatedMihomoConfigResult {
  if (input.candidates.length !== input.ports.length) {
    throw new MihomoRunnerError(
      "INVALID_OPTIONS",
      "listener 端口数必须与内联候选节点数一致",
    );
  }
  if (input.candidates.length === 0) {
    throw new MihomoRunnerError(
      "INVALID_OPTIONS",
      "隔离引擎至少需要一个候选节点",
    );
  }
  const seenNodeIds = new Set<string>();
  const seenPorts = new Set<number>();
  const aliases: Record<string, string> = {};
  const proxies: Record<string, unknown>[] = [];
  const listeners: EngineListenerBinding[] = [];

  for (const [index, candidate] of input.candidates.entries()) {
    const { node, proxyConfig } = candidate;
    if (seenNodeIds.has(node.id)) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `候选节点重复：${node.id}`,
      );
    }
    seenNodeIds.add(node.id);
    if (!isRecord(proxyConfig)) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `${node.id} 缺少内存中的 proxyConfig`,
      );
    }
    if (proxyConfig.name !== node.displayName) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `${node.id} 的 proxyConfig.name 与归一化节点不一致`,
      );
    }
    let actualFingerprint: string;
    try {
      actualFingerprint = fingerprintProxyConfig(proxyConfig);
    } catch (error) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `${node.id} 的 proxyConfig 无法校验：${error instanceof Error ? error.message : "未知错误"}`,
      );
    }
    if (actualFingerprint !== node.configFingerprint) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `${node.id} 的 proxyConfig 与归一化配置指纹不一致`,
      );
    }
    const port = input.ports[index];
    if (!Number.isInteger(port) || (port ?? 0) < 1 || (port ?? 0) > 65535) {
      throw new MihomoRunnerError(
        "INVALID_OPTIONS",
        `非法 listener 端口：${String(port)}`,
      );
    }
    const validPort = port as number;
    if (seenPorts.has(validPort)) {
      throw new MihomoRunnerError(
        "INVALID_OPTIONS",
        `listener 端口重复：${validPort}`,
      );
    }
    seenPorts.add(validPort);

    const alias = `eb-${node.provider === "flower" ? "f" : "i"}-${String(index).padStart(4, "0")}`;
    const cloned = structuredClone(proxyConfig) as Record<string, unknown>;
    delete cloned.name;
    cloned.name = alias;
    proxies.push(cloned);
    aliases[node.id] = alias;
    listeners.push({
      index,
      alias,
      nodeId: node.id,
      port: validPort,
      proxyUrl: `http://127.0.0.1:${validPort}`,
    });
  }

  const resolverConfig = filterResolverConfig(input.resolver, input.candidates);
  const config: Record<string, unknown> = {
    mode: "rule",
    "log-level": "warning",
    "allow-lan": false,
    "bind-address": "127.0.0.1",
    ipv6: false,
    proxies,
    listeners: listeners.map((binding) => ({
      name: `eb-slot-${binding.index}`,
      type: "mixed",
      port: binding.port,
      listen: "127.0.0.1",
      udp: true,
      proxy: binding.alias,
    })),
    rules: ["MATCH,DIRECT"],
    ...resolverConfig,
  };
  return { config, listeners, aliases };
}

/** Binds ephemeral 127.0.0.1 ports while all sockets are open, then releases. */
export async function allocateLoopbackPorts(count: number): Promise<number[]> {
  if (!Number.isInteger(count) || count < 0) {
    throw new MihomoRunnerError(
      "INVALID_OPTIONS",
      "端口分配数量必须是非负整数",
    );
  }
  if (count === 0) return [];
  const servers: net.Server[] = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const server = net.createServer();
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
    }
    const ports = servers.map((server) => {
      const address = server.address();
      if (typeof address === "string" || address === null) {
        throw new MihomoRunnerError("ENGINE_NOT_READY", "无法取得随机回环端口");
      }
      return address.port;
    });
    if (new Set(ports).size !== ports.length) {
      throw new MihomoRunnerError("ENGINE_NOT_READY", "随机回环端口发生重复");
    }
    return ports;
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Candidate plan: Flower stage A and targeted, deduplicated IMM stage B
// ---------------------------------------------------------------------------

function emptySuites(): NodeSuites {
  return { connectivity: false, youtube: false, ai: false };
}

function hasSuites(suites: NodeSuites): boolean {
  return (
    suites.connectivity ||
    suites.youtube ||
    suites.ai ||
    Boolean(suites.udp)
  );
}

export function requestedProbeIds(
  suites: NodeSuites,
  chatgptEnabled = true,
): ProbeId[] {
  const ids: ProbeId[] = [];
  if (suites.connectivity) ids.push("connectivity");
  if (suites.youtube) ids.push("youtube");
  if (suites.ai) {
    ids.push("ipMeta", "google", "gemini");
    if (chatgptEnabled) ids.push("chatgpt");
  }
  if (suites.udp) ids.push("udp");
  return ids;
}

function sortedNodes(nodes: readonly NormalizedNode[]): NormalizedNode[] {
  return [...nodes].sort(
    (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
  );
}

/** Stage A: Flower only, with all Edge memberships folded into one node job. */
export function selectFlowerStagePlans(
  policy: Policy,
  nodes: readonly NormalizedNode[],
): NodeProbePlan[] {
  const flower = sortedNodes(
    nodes.filter((node) => node.provider === "flower"),
  );
  const exclude02 = policy.candidates.edge02.flowerExcludePatterns;
  const exclude03 = policy.candidates.edge03.flowerExcludePatterns;
  const jobs: NodeProbePlan[] = [];
  for (const node of flower) {
    const suites = emptySuites();
    const labels: string[] = [];
    if (policy.candidates.flowerLowMultiplier.includes(node.displayName)) {
      suites.connectivity = true;
      labels.push("edge01");
    }
    if (
      (policy.candidates.edge02.flower.length === 0 ||
        policy.candidates.edge02.flower.includes(node.displayName)) &&
      !matchesFlowerExcludePattern(exclude02, node.displayName)
    ) {
      suites.youtube = true;
      labels.push("edge02");
    }
    if (
      (policy.candidates.edge03.flower.length === 0 ||
        policy.candidates.edge03.flower.includes(node.displayName)) &&
      !matchesFlowerExcludePattern(exclude03, node.displayName)
    ) {
      suites.ai = true;
      labels.push("edge03");
    }
    if (hasSuites(suites)) {
      jobs.push({ node, pool: "flower", suites, labels });
    }
  }
  return jobs;
}

interface ImmDemand {
  node: NormalizedNode;
  labels: Set<string>;
  priority: number;
}

function addImmDemand(
  demand: Map<NodeId, ImmDemand>,
  candidateByName: ReadonlyMap<string, NormalizedNode>,
  name: string,
  label: string,
  priority: number,
): void {
  const node = candidateByName.get(name);
  if (!node) return;
  let item = demand.get(node.id);
  if (!item) {
    item = { node, labels: new Set<string>(), priority };
    demand.set(node.id, item);
  }
  item.labels.add(label);
  item.priority = Math.min(item.priority, priority);
}

export interface ImmStageSelection {
  targetCountries: string[];
  neededNodeIds: NodeId[];
  selected: NodeProbePlan[];
  droppedByImmCap: NodeId[];
  labelsByNode: Record<string, string[]>;
}

/**
 * Uses the stage-A Flower observations to let the planner pick the primary
 * and lower-tier countries, then targets only those IMM country allowlists.
 * All three edges share one dedup map and the final slice is capped at
 * policy.immMaxNodesPerRun (default 14, hard ceiling 20).
 */
export function selectImmStagePlans(
  policy: Policy,
  nodes: readonly NormalizedNode[],
  observations: PlannerObservations,
  lastVerified: LastVerifiedState | null = null,
): ImmStageSelection {
  const immLimit = Math.min(
    IMM_MAX_CEILING,
    Math.max(1, policy.immMaxNodesPerRun ?? IMM_HARD_LIMIT),
  );
  const plan = buildPlan({ policy, nodes, observations, lastVerified });
  const targetCountries = plan.selections.edge03.tiers.map(
    (tier) => tier.country,
  );
  const candidateByName = new Map(
    nodes
      .filter((node) => node.provider === "imm")
      .map((node) => [node.displayName, node]),
  );
  const demand = new Map<NodeId, ImmDemand>();
  for (const name of policy.candidates.edge01.imm) {
    addImmDemand(demand, candidateByName, name, "edge01", 0);
  }
  for (const name of policy.candidates.edge02.imm) {
    addImmDemand(demand, candidateByName, name, "edge02", 500);
  }
  for (const [index, country] of targetCountries.entries()) {
    for (const name of policy.candidates.edge03.immByCountry[country] ?? []) {
      addImmDemand(
        demand,
        candidateByName,
        name,
        `edge03:${country}`,
        1000 + index,
      );
    }
  }

  const sortedDemand = [...demand.values()].sort(
    (a, b) =>
      a.priority - b.priority ||
      b.labels.size - a.labels.size ||
      a.node.sourceOrder - b.node.sourceOrder ||
      asciiCompare(a.node.id, b.node.id),
  );
  const selectedDemand = sortedDemand.slice(0, immLimit);
  const udpProbeActive = policy.udp.enabled && policy.probes.udp.enabled;
  const selected: NodeProbePlan[] = selectedDemand.map((item) => {
    const isEdge01 = item.labels.has("edge01");
    const isEdge03 = [...item.labels].some((label) =>
      label.startsWith("edge03:"),
    );
    return {
      node: item.node,
      pool: "imm",
      suites: {
        connectivity: isEdge01,
        youtube: item.labels.has("edge02"),
        ai: isEdge03,
        ...(udpProbeActive && (isEdge01 || isEdge03) ? { udp: true } : {}),
      },
      labels: [...item.labels].sort(),
    };
  });
  const labelsByNode: Record<string, string[]> = {};
  for (const item of sortedDemand) {
    labelsByNode[item.node.id] = [...item.labels].sort();
  }
  return {
    targetCountries,
    neededNodeIds: sortedDemand.map((item) => item.node.id),
    selected,
    droppedByImmCap: sortedDemand
      .slice(immLimit)
      .map((item) => item.node.id),
    labelsByNode,
  };
}

// ---------------------------------------------------------------------------
// Probe executor
// ---------------------------------------------------------------------------

/**
 * Default serial executor. Connectivity -> YouTube -> AI pipeline run one at a
 * time for this node; each call uses that node's dedicated loopback listener.
 */
export function createDefaultProbeNode(
  options: {
    targets?: RunnerProbeTargets;
    blockedCountries?: readonly string[];
  } = {},
): NodeProbeExecutor {
  const targets = options.targets;
  return async (context: NodeProbeContext): Promise<NodeProbeOutput> => {
    const common = {
      timeoutMs: targets?.timeoutMs,
      signal: context.signal,
      proxyUrl: context.proxyUrl,
    };
    const output: NodeProbeOutput = {};
    if (context.suites.connectivity) {
      const probeOptions: ConnectivityProbeOptions = {
        ...common,
        url: targets?.connectivityUrl,
      };
      output.connectivity = await probeConnectivity(probeOptions);
    }
    if (context.suites.youtube) {
      const probeOptions: YoutubeProbeOptions = {
        ...common,
        url: targets?.youtubeUrl,
      };
      output.youtube = await probeYoutube(probeOptions);
    }
    if (context.suites.ai) {
      const probeOptions: AiPurityProbeOptions = {
        ...common,
        endpoints: {
          ipMeta: targets?.ipMeta,
          google: targets?.googleUrl,
          gemini: targets?.geminiUrl,
          chatgpt: targets?.chatgptUrl,
        },
        chatgptEnabled: context.chatgptEnabled,
        blockedCountries: options.blockedCountries,
        cachedObservations: context.cachedObservations.ai,
      };
      const result = await probeAiPurity(probeOptions);
      output.ai = {
        ipMeta: result.ipMeta,
        google: result.google,
        gemini: result.gemini,
        chatgpt: result.chatgpt,
      };
    }
    if (context.suites.udp) {
      const probeOptions: UdpProbeOptions = {
        proxyPort: context.listenerPort,
        nodeUdpDeclared: context.node.udp,
        targetHost: targets?.udpStunHost,
        targetPort: targets?.udpStunPort,
        timeoutMs: targets?.timeoutMs,
        signal: context.signal,
      };
      output.udp = await probeUdp(probeOptions);
    }
    return output;
  };
}

function emptyObservations(): MutablePlannerObservations {
  return {
    connectivity: {},
    youtube: {},
    ipMeta: {},
    google: {},
    gemini: {},
    chatgpt: {},
    udp: {},
  };
}

function mergeProbeOutput(
  observations: MutablePlannerObservations,
  plan: NodeProbePlan,
  output: NodeProbeOutput,
  suites: NodeSuites = plan.suites,
): void {
  const id = plan.node.id;
  if (suites.connectivity) {
    if (!output.connectivity) {
      throw new MihomoRunnerError(
        "PROBE_OUTPUT_MISSING",
        `${id} 的 probeNode 未返回 connectivity 观测`,
      );
    }
    observations.connectivity[id] = output.connectivity;
  }
  if (suites.youtube) {
    if (!output.youtube) {
      throw new MihomoRunnerError(
        "PROBE_OUTPUT_MISSING",
        `${id} 的 probeNode 未返回 youtube 观测`,
      );
    }
    observations.youtube[id] = output.youtube;
  }
  if (suites.ai) {
    if (!output.ai) {
      throw new MihomoRunnerError(
        "PROBE_OUTPUT_MISSING",
        `${id} 的 probeNode 未返回 AI purity 观测`,
      );
    }
    observations.ipMeta[id] = output.ai.ipMeta;
    observations.google[id] = output.ai.google;
    observations.gemini[id] = output.ai.gemini;
    observations.chatgpt[id] = output.ai.chatgpt;
    attachEgressFingerprint(observations, id);
  }
  if (suites.udp) {
    if (!output.udp) {
      throw new MihomoRunnerError(
        "PROBE_OUTPUT_MISSING",
        `${id} 的 probeNode 未返回 udp 观测`,
      );
    }
    observations.udp[id] = output.udp;
  }
}

function attachEgressFingerprint(
  observations: MutablePlannerObservations,
  id: NodeId,
): void {
  const fingerprint = observations.ipMeta[id]?.facts?.egressFingerprint;
  const connectivity = observations.connectivity[id];
  if (
    connectivity?.state === "PASS" &&
    typeof fingerprint === "string" &&
    fingerprint.length > 0 &&
    !connectivity.facts?.egressFingerprint
  ) {
    observations.connectivity[id] = {
      ...connectivity,
      facts: {
        ...(connectivity.facts ?? {}),
        egressFingerprint: fingerprint,
      },
    };
  }
}

type CachedObservationMap = Partial<Record<ProbeId, ProbeObservation<unknown>>>;

interface RunnerCacheAccess {
  requireAllCached: boolean;
  read(node: NormalizedNode, probe: ProbeId): Promise<ProbeObservation | null>;
  write(
    node: NormalizedNode,
    probe: ProbeId,
    observation: ProbeObservation,
  ): Promise<void>;
}

function createRunnerCacheAccess(
  options: RunnerCacheOptions | undefined,
  cacheTtlMs?: Partial<Record<ProviderKey, number>>,
): RunnerCacheAccess | null {
  if (!options) return null;
  if (typeof options.stateDir !== "string" || options.stateDir.length === 0) {
    throw new MihomoRunnerError("INVALID_OPTIONS", "cache.stateDir 不能为空");
  }
  const mode = options.mode ?? "read-write";
  if (mode !== "read-only" && mode !== "read-write") {
    throw new MihomoRunnerError("INVALID_OPTIONS", "cache.mode 非法");
  }
  const nowOption = options.now === undefined ? {} : { now: options.now };
  const identity = (node: NormalizedNode, probe: ProbeId) => ({
    configFingerprint: node.configFingerprint,
    probeVersion: CURRENT_PROBE_VERSIONS[probe as CachedProbeType],
    probeType: probe as CachedProbeType,
  });
  return {
    requireAllCached: options.requireAllCached === true,
    read: async (node, probe) =>
      readCachedProbe(options.stateDir, identity(node, probe), nowOption),
    write: async (node, probe, observation) => {
      if (mode === "read-only") return;
      const providerTtl = cacheTtlMs?.[node.provider];
      const ttlOverride =
        typeof providerTtl === "number" &&
        Number.isFinite(providerTtl) &&
        providerTtl > 0
          ? {
              ttlMs: Math.max(
                DEFAULT_PROBE_TTL_MS[probe as CachedProbeType],
                providerTtl,
              ),
            }
          : {};
      await writeProbeCacheEntry(
        options.stateDir,
        identity(node, probe),
        observation,
        { ...nowOption, ...ttlOverride },
      );
    },
  };
}

function storeObservation(
  observations: MutablePlannerObservations,
  id: NodeId,
  probe: ProbeId,
  observation: ProbeObservation,
): void {
  switch (probe) {
    case "connectivity":
      observations.connectivity[id] =
        observation as ProbeObservation<ConnectivityFacts>;
      break;
    case "youtube":
      observations.youtube[id] = observation as ProbeObservation<YoutubeFacts>;
      break;
    case "ipMeta": {
      const facts = observation.facts as IpMetaFacts | undefined;
      observations.ipMeta[id] = { ...observation, facts };
      break;
    }
    case "google":
    case "gemini":
    case "chatgpt":
      observations[probe][id] = observation;
      break;
    case "udp":
      observations.udp[id] = observation as ProbeObservation<UdpFacts>;
      break;
  }
}

function observationForProbe(
  observations: MutablePlannerObservations,
  id: NodeId,
  probe: ProbeId,
): ProbeObservation | undefined {
  switch (probe) {
    case "connectivity":
      return observations.connectivity[id] as unknown as
        ProbeObservation | undefined;
    case "youtube":
      return observations.youtube[id] as unknown as
        ProbeObservation | undefined;
    case "ipMeta":
      return observations.ipMeta[id] as unknown as ProbeObservation | undefined;
    case "google":
    case "gemini":
    case "chatgpt":
      return observations[probe][id];
    case "udp":
      return observations.udp[id] as unknown as ProbeObservation | undefined;
  }
}

function cachedNodeObservations(
  cached: CachedObservationMap,
): CachedNodeObservations {
  const result: CachedNodeObservations = {};
  if (cached.connectivity) {
    result.connectivity =
      cached.connectivity as ProbeObservation<ConnectivityFacts>;
  }
  if (cached.youtube) {
    result.youtube = cached.youtube as ProbeObservation<YoutubeFacts>;
  }
  if (cached.udp) {
    result.udp = cached.udp as ProbeObservation<UdpFacts>;
  }
  const ai: Partial<AiPurityObservations> = {};
  if (cached.ipMeta) {
    ai.ipMeta = cached.ipMeta as ProbeObservation<IpMetaFacts>;
  }
  if (cached.google) {
    ai.google = cached.google as unknown as AiPurityObservations["google"];
  }
  if (cached.gemini) {
    ai.gemini = cached.gemini as unknown as AiPurityObservations["gemini"];
  }
  if (cached.chatgpt) {
    ai.chatgpt = cached.chatgpt as unknown as AiPurityObservations["chatgpt"];
  }
  if (Object.keys(ai).length > 0) result.ai = ai;
  return result;
}

interface PreparedStagePlan {
  plan: NodeProbePlan;
  suites: NodeSuites;
  cachedObservations: CachedObservationMap;
  cachedProbeIds: ProbeId[];
  freshProbeIds: ProbeId[];
}

async function prepareStagePlans(
  plans: readonly NodeProbePlan[],
  chatgptEnabled: boolean,
  excludedRegions: readonly string[],
  cache: RunnerCacheAccess | null,
  observations: MutablePlannerObservations,
): Promise<{ pending: PreparedStagePlan[]; cachedNodeIds: NodeId[] }> {
  const excludedSet = new Set(excludedRegions.map((c) => c.toUpperCase()));
  const pending: PreparedStagePlan[] = [];
  const cachedNodeIds: NodeId[] = [];
  for (const plan of plans) {
    const required = requestedProbeIds(plan.suites, chatgptEnabled);
    const cached: CachedObservationMap = {};
    if (cache) {
      for (const probe of required) {
        const observation = await cache.read(plan.node, probe);
        if (observation) {
          cached[probe] = observation as ProbeObservation<unknown>;
          storeObservation(observations, plan.node.id, probe, observation);
        }
      }
      // Deterministically derive downstream AI SKIPPED steps from cached
      // early-stop verdicts so UNKNOWN/SKIPPED never need to be stored in cache.
      if (plan.suites.ai) {
        const ipMeta = cached.ipMeta as
          | ProbeObservation<IpMetaFacts>
          | undefined;
        const ipCountry =
          typeof ipMeta?.facts?.country === "string"
            ? ipMeta.facts.country.toUpperCase()
            : null;
        if (ipMeta && (ipMeta.state === "FAIL" || (ipCountry !== null && excludedSet.has(ipCountry)))) {
          for (const step of ["google", "gemini", "chatgpt"] as const) {
            if (!required.includes(step) || cached[step] !== undefined) continue;
            const obs: ProbeObservation = {
              state: "SKIPPED",
              facts: { reason: "ip-meta-not-pass" },
            };
            cached[step] = obs;
            storeObservation(observations, plan.node.id, step, obs);
          }
        } else if (cached.google?.state === "FAIL") {
          for (const step of ["gemini", "chatgpt"] as const) {
            if (!required.includes(step) || cached[step] !== undefined) continue;
            const obs: ProbeObservation = {
              state: "SKIPPED",
              facts: { reason: "google-not-pass" },
            };
            cached[step] = obs;
            storeObservation(observations, plan.node.id, step, obs);
          }
        } else if (cached.gemini?.state === "FAIL") {
          if (required.includes("chatgpt") && cached.chatgpt === undefined) {
            const obs: ProbeObservation = {
              state: "SKIPPED",
              facts: { reason: "gemini-not-pass" },
            };
            cached.chatgpt = obs;
            storeObservation(observations, plan.node.id, "chatgpt", obs);
          }
        }
      }
    }
    const cachedProbeIds = required.filter(
      (probe) => cached[probe] !== undefined,
    );
    const freshProbeIds = required.filter(
      (probe) => cached[probe] === undefined,
    );
    if (cachedProbeIds.length > 0)
      attachEgressFingerprint(observations, plan.node.id);
    if (freshProbeIds.length === 0) {
      cachedNodeIds.push(plan.node.id);
      continue;
    }
    if (cache?.requireAllCached) {
      throw new MihomoRunnerError(
        "CACHE_MISS",
        `缓存缺少 ${plan.node.id} 的未过期观测：${freshProbeIds.join(", ")}`,
      );
    }
    const fresh = new Set(freshProbeIds);
    pending.push({
      plan,
      suites: {
        connectivity: fresh.has("connectivity"),
        youtube: fresh.has("youtube"),
        ai:
          fresh.has("ipMeta") ||
          fresh.has("google") ||
          fresh.has("gemini") ||
          fresh.has("chatgpt"),
        ...(fresh.has("udp") ? { udp: true } : {}),
      },
      cachedObservations: cached,
      cachedProbeIds,
      freshProbeIds,
    });
  }
  return { pending, cachedNodeIds };
}

async function persistFreshObservations(
  cache: RunnerCacheAccess | null,
  pending: readonly PreparedStagePlan[],
  observations: MutablePlannerObservations,
): Promise<void> {
  if (!cache) return;
  for (const item of pending) {
    for (const probe of item.freshProbeIds) {
      const observation = observationForProbe(
        observations,
        item.plan.node.id,
        probe,
      );
      if (!observation || !isCacheableObservationState(observation.state)) {
        continue;
      }
      await cache.write(item.plan.node, probe, observation);
    }
  }
}

// ---------------------------------------------------------------------------
// Engine process lifecycle
// ---------------------------------------------------------------------------

function appendCapped(current: string, chunk: Buffer, limit = 8192): string {
  const next = current + chunk.toString("utf8");
  return next.length > limit ? next.slice(-limit) : next;
}

function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

interface EngineHandle {
  info: EngineStartedInfo;
  close(): Promise<void>;
}

interface StartEngineInput {
  stage: RunnerPhase;
  candidates: readonly MihomoProbeCandidate[];
  ports: readonly number[];
  resolver?: EngineResolverConfig;
  binary: string;
  args: readonly string[];
  tempRoot: string;
  startupTimeoutMs: number;
  shutdownTimeoutMs: number;
  signal?: AbortSignal;
  onStarted?: (info: EngineStartedInfo) => void | Promise<void>;
}

async function startEngine(input: StartEngineInput): Promise<EngineHandle> {
  const built = buildIsolatedMihomoConfig({
    candidates: input.candidates,
    ports: input.ports,
    resolver: input.resolver,
  });
  await mkdir(input.tempRoot, { recursive: true });
  const tempDir = await mkdtemp(join(input.tempRoot, "edge-builder-mihomo-"));
  const configPath = join(tempDir, "main.yaml");
  let child: ChildProcess | undefined;
  let stderr = "";
  let stdout = "";
  let exited = false;
  let exitDetail = "";
  const spawnState: { error: Error | null } = { error: null };
  let exitHook: (() => void) | undefined;

  try {
    await writeFile(configPath, stringify(built.config, { lineWidth: 0 }), {
      encoding: "utf8",
      flag: "wx",
    });
    throwIfSignalAborted(input.signal);
    child = spawn(
      input.binary,
      [...input.args, "-d", tempDir, "-f", configPath],
      {
        cwd: tempDir,
        env: sanitizeChildEnvironment(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const spawned = child;
    spawned.stdout?.on("data", (chunk: Buffer) => {
      stdout = appendCapped(stdout, chunk);
    });
    spawned.stderr?.on("data", (chunk: Buffer) => {
      stderr = appendCapped(stderr, chunk);
    });
    spawned.once("error", (error) => {
      spawnState.error = error;
    });
    spawned.once("exit", (code, signal) => {
      exited = true;
      exitDetail = `exit=${String(code)} signal=${String(signal)}`;
    });
    const pid = spawned.pid;
    if (pid === undefined) {
      throw new MihomoRunnerError(
        "ENGINE_START_FAILED",
        "Mihomo 子进程没有 PID",
      );
    }
    exitHook = (): void => {
      try {
        spawned.kill();
      } catch {
        // Parent process is exiting; best effort only.
      }
      try {
        removeSync(tempDir, { recursive: true, force: true });
      } catch {
        // Windows can briefly retain a file handle during abrupt process exit.
      }
    };
    process.once("exit", exitHook);

    const deadline = Date.now() + input.startupTimeoutMs;
    let ready = false;
    while (Date.now() < deadline) {
      throwIfSignalAborted(input.signal);
      if (spawnState.error) {
        throw new MihomoRunnerError(
          "ENGINE_START_FAILED",
          `无法启动 Mihomo 子进程：${spawnState.error.message}`,
        );
      }
      if (exited) {
        throw new MihomoRunnerError(
          "ENGINE_START_FAILED",
          `Mihomo 在 listeners 就绪前退出（${exitDetail}，stage=${input.stage}）：${stderr.slice(-1000)}`,
        );
      }
      const checks = await Promise.all(
        built.listeners.map((listener) => waitForPort(listener.port, 150)),
      );
      if (checks.every(Boolean)) {
        ready = true;
        break;
      }
      await defaultSleep(25, input.signal);
    }
    if (!ready) {
      throw new MihomoRunnerError(
        "ENGINE_NOT_READY",
        `Mihomo listeners 在 ${input.startupTimeoutMs}ms 内未全部就绪（stage=${input.stage}）：${stderr.slice(-1000)}`,
      );
    }
    const info: EngineStartedInfo = {
      stage: input.stage,
      pid,
      tempDir,
      configPath,
      listeners: built.listeners,
      inlineNodeIds: input.candidates.map((candidate) => candidate.node.id),
    };
    await input.onStarted?.(info);

    let closed = false;
    return {
      info,
      close: async (): Promise<void> => {
        if (closed) return;
        closed = true;
        if (exitHook) process.off("exit", exitHook);
        await terminateChildProcess(spawned, input.shutdownTimeoutMs);
        await removeDirectoryWithRetry(tempDir);
      },
    };
  } catch (error) {
    if (child?.pid !== undefined) {
      await terminateChildProcess(child, input.shutdownTimeoutMs).catch(
        () => undefined,
      );
    }
    if (exitHook) process.off("exit", exitHook);
    await removeDirectoryWithRetry(tempDir).catch(() => undefined);
    if (error instanceof MihomoRunnerError) throw error;
    if (input.signal?.aborted) throw abortReason(input.signal);
    throw new MihomoRunnerError(
      "ENGINE_START_FAILED",
      `启动隔离 Mihomo 失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Stage scheduler
// ---------------------------------------------------------------------------

interface ExecuteStageInput {
  stage: RunnerPhase;
  plans: readonly NodeProbePlan[];
  candidatesById: ReadonlyMap<NodeId, MihomoProbeCandidate>;
  concurrency: number;
  jitter: JitterRange;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  random: () => number;
  executeProbe: NodeProbeExecutor;
  chatgptEnabled: boolean;
  excludedRegions: readonly string[];
  binary: string;
  args: readonly string[];
  resolver?: EngineResolverConfig;
  tempRoot: string;
  startupTimeoutMs: number;
  shutdownTimeoutMs: number;
  signal?: AbortSignal;
  observations: MutablePlannerObservations;
  cache: RunnerCacheAccess | null;
  onEngineStarted?: (info: EngineStartedInfo) => void | Promise<void>;
}

interface StageRunOutcome {
  summary: StageSummary;
  engine?: { pid: number; inlineNodeCount: number; listenerCount: number };
}

async function executeStage(
  input: ExecuteStageInput,
): Promise<StageRunOutcome> {
  const selectedNodeIds = input.plans.map((plan) => plan.node.id);
  const prepared = await prepareStagePlans(
    input.plans,
    input.chatgptEnabled,
    input.excludedRegions,
    input.cache,
    input.observations,
  );
  const pending = prepared.pending;
  const cachedNodeIds = prepared.cachedNodeIds;
  if (pending.length === 0) {
    return {
      summary: {
        stage: input.stage,
        pool: input.stage === "A" ? "flower" : "imm",
        concurrency: input.concurrency,
        selectedNodeIds,
        completedNodeIds: [...selectedNodeIds],
        jitterSamplesMs: [],
        observedMaxActive: 0,
        listenerCount: 0,
        cachedNodeIds,
        probedNodeIds: [],
      },
    };
  }
  const candidates: MihomoProbeCandidate[] = [];
  for (const item of pending) {
    const candidate = input.candidatesById.get(item.plan.node.id);
    if (!candidate) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `调度候选缺少 proxyConfig：${item.plan.node.id}`,
      );
    }
    candidates.push(candidate);
  }
  const ports = await allocateLoopbackPorts(candidates.length);
  const engine = await startEngine({
    stage: input.stage,
    candidates,
    ports,
    resolver: input.resolver,
    binary: input.binary,
    args: input.args,
    tempRoot: input.tempRoot,
    startupTimeoutMs: input.startupTimeoutMs,
    shutdownTimeoutMs: input.shutdownTimeoutMs,
    signal: input.signal,
    onStarted: input.onEngineStarted,
  });

  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort(input.signal?.reason);
  if (input.signal?.aborted) controller.abort(input.signal.reason);
  else input.signal?.addEventListener("abort", onOuterAbort, { once: true });

  const jitterSamplesMs: number[] = [];
  const completed = new Set<NodeId>();
  for (const id of cachedNodeIds) completed.add(id);
  let cursor = 0;
  let active = 0;
  let observedMaxActive = 0;
  let firstError: unknown;

  try {
    const worker = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        const index = cursor;
        cursor += 1;
        if (index >= pending.length) return;
        const item = pending[index];
        const plan = item?.plan;
        const candidate = candidates[index];
        const binding = engine.info.listeners[index];
        if (!item || !plan || !candidate || !binding) {
          throw new MihomoRunnerError(
            "INVALID_CANDIDATE",
            "调度计划、候选或 listener 索引不一致",
          );
        }
        active += 1;
        observedMaxActive = Math.max(observedMaxActive, active);
        try {
          const value = input.random();
          if (!Number.isFinite(value) || value < 0 || value >= 1) {
            throw new MihomoRunnerError(
              "INVALID_OPTIONS",
              "random() 必须返回 [0, 1) 的数",
            );
          }
          const delay = Math.round(
            input.jitter.minMs +
              value * (input.jitter.maxMs - input.jitter.minMs),
          );
          jitterSamplesMs.push(delay);
          await input.sleep(delay, controller.signal);
          throwIfSignalAborted(controller.signal);
          const context: NodeProbeContext = {
            node: plan.node,
            phase: input.stage,
            pool: plan.pool,
            suites: { ...item.suites },
            requestedProbes: [...item.freshProbeIds],
            cachedProbes: [...item.cachedProbeIds],
            cachedObservations: cachedNodeObservations(item.cachedObservations),
            labels: [...plan.labels],
            proxyUrl: binding.proxyUrl,
            listenerPort: binding.port,
            signal: controller.signal,
            chatgptEnabled: input.chatgptEnabled,
          };
          const output = await input.executeProbe(context);
          throwIfSignalAborted(controller.signal);
          mergeProbeOutput(input.observations, plan, output, item.suites);
          completed.add(plan.node.id);
        } catch (error) {
          if (firstError === undefined) {
            firstError = error;
            controller.abort(error);
          }
          return;
        } finally {
          active -= 1;
        }
      }
    };

    const workerCount = Math.min(input.concurrency, pending.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (firstError !== undefined) throw firstError;
    if (input.signal?.aborted) throw abortReason(input.signal);
  } finally {
    input.signal?.removeEventListener("abort", onOuterAbort);
    await engine.close();
  }

  await persistFreshObservations(input.cache, pending, input.observations);
  const summary: StageSummary = {
    stage: input.stage,
    pool: input.stage === "A" ? "flower" : "imm",
    concurrency: input.concurrency,
    selectedNodeIds,
    completedNodeIds: selectedNodeIds.filter((id) => completed.has(id)),
    cachedNodeIds,
    probedNodeIds: pending
      .map((item) => item.plan.node.id)
      .filter((id) => completed.has(id)),
    jitterSamplesMs,
    observedMaxActive,
    listenerCount: engine.info.listeners.length,
  };
  return {
    summary,
    engine: {
      pid: engine.info.pid,
      inlineNodeCount: candidates.length,
      listenerCount: engine.info.listeners.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Public orchestration entry
// ---------------------------------------------------------------------------

/**
 * Two isolated engines: Stage A inlines/probes Flower only, computes the
 * country advantage, then Stage B inlines/probes <= 14 deduplicated IMM
 * candidates targeted across Edge 01/02/03. All per-node probes stay serial.
 */
export async function runIsolatedProbes(
  options: RunnerOptions,
): Promise<IsolatedProbeRunResult> {
  const flowerPolicy = options.policy.probes.flower;
  const immPolicy = options.policy.probes.imm;
  const flowerConcurrency =
    options.flowerConcurrency ??
    flowerPolicy?.concurrency ??
    DEFAULT_FLOWER_CONCURRENCY;
  const immConcurrency =
    options.immConcurrency ?? immPolicy?.concurrency ?? DEFAULT_IMM_CONCURRENCY;
  validateConcurrency(
    flowerConcurrency,
    FLOWER_CONCURRENCY_RANGE,
    "flowerConcurrency",
  );
  validateConcurrency(immConcurrency, IMM_CONCURRENCY_RANGE, "immConcurrency");
  const flowerJitter =
    options.flowerJitterMs ??
    (flowerPolicy
      ? { minMs: flowerPolicy.jitterMinMs, maxMs: flowerPolicy.jitterMaxMs }
      : DEFAULT_FLOWER_JITTER_MS);
  const immJitter =
    options.immJitterMs ??
    (immPolicy
      ? { minMs: immPolicy.jitterMinMs, maxMs: immPolicy.jitterMaxMs }
      : DEFAULT_IMM_JITTER_MS);
  validateJitter(flowerJitter, "flowerJitterMs");
  validateJitter(immJitter, "immJitterMs");
  const startupTimeoutMs = options.startupTimeoutMs ?? 10_000;
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 2000;
  if (
    !Number.isFinite(startupTimeoutMs) ||
    startupTimeoutMs <= 0 ||
    !Number.isFinite(shutdownTimeoutMs) ||
    shutdownTimeoutMs <= 0
  ) {
    throw new MihomoRunnerError(
      "INVALID_OPTIONS",
      "startupTimeoutMs/shutdownTimeoutMs 必须为正数",
    );
  }
  throwIfSignalAborted(options.signal);

  const candidatesById = new Map<NodeId, MihomoProbeCandidate>();
  for (const candidate of options.candidates) {
    if (candidatesById.has(candidate.node.id)) {
      throw new MihomoRunnerError(
        "INVALID_CANDIDATE",
        `候选节点重复：${candidate.node.id}`,
      );
    }
    candidatesById.set(candidate.node.id, candidate);
  }
  const nodes = options.candidates.map((candidate) => candidate.node);
  const binary = options.mihomoBinary ?? process.env.MIHOMO_BIN ?? "mihomo";
  if (binary.length === 0) {
    throw new MihomoRunnerError("INVALID_OPTIONS", "mihomoBinary 不能为空");
  }
  const tempRoot =
    options.tempRoot ?? join(tmpdir(), "edge-builder-mihomo-runs");
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const executor =
    options.probeNode ??
    createDefaultProbeNode({
      targets: options.probeTargets,
      blockedCountries: options.policy.edge03.excludedRegions,
    });
  const observations = emptyObservations();
  const flowerCacheTtlMs = (flowerPolicy?.cacheTtlHours ?? 2) * 60 * 60_000;
  const immCacheTtlMs = (immPolicy?.cacheTtlHours ?? 24) * 60 * 60_000;
  const cache = createRunnerCacheAccess(options.cache, {
    flower: flowerCacheTtlMs,
    imm: immCacheTtlMs,
  });
  const nowMs =
    options.cache?.now instanceof Date
      ? options.cache.now.getTime()
      : (options.cache?.now ?? Date.now());
  const shouldCheckCooldown =
    Boolean(options.cache) &&
    options.cache?.mode !== "read-only" &&
    !options.cache?.requireAllCached;
  const cooldownState = shouldCheckCooldown
    ? await readProbeCooldown(options.cache!.stateDir)
    : null;

  let phaseA: StageSummary = {
    stage: "A",
    pool: "flower",
    concurrency: flowerConcurrency,
    selectedNodeIds: [],
    completedNodeIds: [],
    jitterSamplesMs: [],
    observedMaxActive: 0,
    listenerCount: 0,
    cachedNodeIds: [],
    probedNodeIds: [],
  };
  const flowerPlans = selectFlowerStagePlans(options.policy, nodes);
  phaseA.selectedNodeIds = flowerPlans.map((plan) => plan.node.id);

  let flowerSkipReason: ProviderProbeSkipReason | undefined;
  let flowerCooldownRemainingMs: number | undefined;
  if (flowerPolicy?.enabled === false) {
    flowerSkipReason = "policy-disabled";
  } else if (
    shouldCheckCooldown &&
    !options.ignoreCooldown &&
    (flowerPolicy?.cooldownHours ?? 24) > 0 &&
    cooldownState
  ) {
    const remaining = evaluateCooldownRemainingMs(
      cooldownState.lastFlowerProbeAt,
      (flowerPolicy?.cooldownHours ?? 24) * 60 * 60_000,
      nowMs,
    );
    if (remaining > 0) {
      flowerSkipReason = "cooldown-active";
      flowerCooldownRemainingMs = remaining;
    }
  }

  let stageA: StageRunOutcome | null = null;
  if (flowerSkipReason) {
    phaseA = {
      ...phaseA,
      skippedReason: flowerSkipReason,
      ...(flowerCooldownRemainingMs !== undefined
        ? { cooldownRemainingMs: flowerCooldownRemainingMs }
        : {}),
    };
  } else {
    stageA = await executeStage({
      stage: "A",
      plans: flowerPlans,
      candidatesById,
      concurrency: flowerConcurrency,
      jitter: flowerJitter,
      sleep,
      random,
      executeProbe: executor,
      chatgptEnabled: options.policy.probes.chatgpt.enabled,
      excludedRegions: options.policy.edge03.excludedRegions,
      binary,
      args: options.mihomoArgs ?? [],
      resolver: options.resolver,
      tempRoot,
      startupTimeoutMs,
      shutdownTimeoutMs,
      signal: options.signal,
      observations,
      cache,
      onEngineStarted: options.onEngineStarted,
    });
    phaseA = stageA.summary;
  }

  throwIfSignalAborted(options.signal);
  const immSelection = selectImmStagePlans(
    options.policy,
    nodes,
    observations,
    options.lastVerified ?? null,
  );
  let phaseB: PhaseBSummary = {
    stage: "B",
    pool: "imm",
    concurrency: immConcurrency,
    selectedNodeIds: immSelection.selected.map((plan) => plan.node.id),
    completedNodeIds: [],
    jitterSamplesMs: [],
    observedMaxActive: 0,
    listenerCount: 0,
    cachedNodeIds: [],
    probedNodeIds: [],
    targetCountries: immSelection.targetCountries,
    neededNodeIds: immSelection.neededNodeIds,
    droppedByImmCap: immSelection.droppedByImmCap,
  };

  let immSkipReason: ProviderProbeSkipReason | undefined;
  let immCooldownRemainingMs: number | undefined;
  if (options.skipImmProbe === true) {
    immSkipReason = "explicit-skip";
  } else if (options.includeImmProbe !== true && immPolicy?.enabled === false) {
    immSkipReason = "policy-disabled";
  } else if (
    shouldCheckCooldown &&
    !options.ignoreImmCooldown &&
    !options.ignoreCooldown &&
    (immPolicy?.cooldownHours ?? 24) > 0 &&
    cooldownState
  ) {
    const remaining = evaluateCooldownRemainingMs(
      cooldownState.lastImmProbeAt,
      (immPolicy?.cooldownHours ?? 24) * 60 * 60_000,
      nowMs,
    );
    if (remaining > 0) {
      immSkipReason = "cooldown-active";
      immCooldownRemainingMs = remaining;
    }
  }

  let stageB: StageRunOutcome | null = null;
  if (immSkipReason) {
    phaseB = {
      ...phaseB,
      skippedReason: immSkipReason,
      ...(immCooldownRemainingMs !== undefined
        ? { cooldownRemainingMs: immCooldownRemainingMs }
        : {}),
    };
  } else {
    stageB = await executeStage({
      stage: "B",
      plans: immSelection.selected,
      candidatesById,
      concurrency: immConcurrency,
      jitter: immJitter,
      sleep,
      random,
      executeProbe: executor,
      chatgptEnabled: options.policy.probes.chatgpt.enabled,
      excludedRegions: options.policy.edge03.excludedRegions,
      binary,
      args: options.mihomoArgs ?? [],
      resolver: options.resolver,
      tempRoot,
      startupTimeoutMs,
      shutdownTimeoutMs,
      signal: options.signal,
      observations,
      cache,
      onEngineStarted: options.onEngineStarted,
    });
    phaseB = { ...phaseB, ...stageB.summary };
  }

  if (
    options.cache &&
    options.cache.mode !== "read-only" &&
    (phaseA.probedNodeIds.length > 0 || phaseB.probedNodeIds.length > 0)
  ) {
    await recordProbeActivity(options.cache.stateDir, {
      flowerProbedCount: phaseA.probedNodeIds.length,
      immProbedCount: phaseB.probedNodeIds.length,
      now: nowMs,
    });
  }

  const engines: IsolatedProbeRunResult["engines"] = [];
  if (stageA?.engine) engines.push({ stage: "A", ...stageA.engine });
  if (stageB?.engine) engines.push({ stage: "B", ...stageB.engine });
  return {
    observations,
    phaseA,
    phaseB,
    immUniqueProbedCount: phaseB.probedNodeIds.length,
    engines,
  };
}

export { probeHttpRequest } from "./probes/http";
