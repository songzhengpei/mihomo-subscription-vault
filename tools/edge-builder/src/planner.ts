import type { ExistingTopology, NodeId, NormalizedNode } from "./inputs";
import {
  EDGE_IDS,
  EDGE_PREFIX,
  UDP_PREFIX,
  extractManagedGroupIcon,
  formatCountryLabel,
  isManagedNamespaceGroupName,
  normalizeCountryCode,
  type EdgeId,
  type Policy,
  type ProviderKey,
} from "./policy";
import { compileRe2Pattern } from "./re2";

// ---------------------------------------------------------------------------
// Four-state probe observations
// ---------------------------------------------------------------------------

export const OBSERVATION_STATES = [
  "PASS",
  "FAIL",
  "UNKNOWN",
  "SKIPPED",
] as const;
export type ObservationState = (typeof OBSERVATION_STATES)[number];

export const PROBE_IDS = [
  "connectivity",
  "youtube",
  "ipMeta",
  "google",
  "gemini",
  "chatgpt",
  "udp",
] as const;
export type ProbeId = (typeof PROBE_IDS)[number];

export interface ProbeObservation<TFacts = Record<string, unknown>> {
  state: ObservationState;
  /** Parsed structured facts. Raw evidence is kept out of plan.json. */
  facts?: TFacts;
  /** Free-form raw evidence for offline debugging; reporters never print it. */
  evidence?: unknown;
}

export interface ConnectivityFacts {
  latencyMs?: number;
  status?: number;
  reason?: string;
  /**
   * Optional opaque egress identifier. A 204 probe normally cannot learn it;
   * Round 2 may attach a cached fingerprint from another probe.
   */
  egressFingerprint?: string;
}

export interface YoutubeFacts {
  /** Time to first byte of GET /premium, in milliseconds. */
  ttfbMs?: number;
  /** Google INNERTUBE_CONTEXT_GL. */
  gl?: string | null;
  premiumUnavailable?: boolean | null;
  status?: number;
  /** Probe-side diagnosis; never raw response content. */
  reason?: string;
  /** Non-sensitive underlying Node network/parser error code. */
  errorCode?: string;
  truncated?: boolean;
  bytesRead?: number;
}

export interface IpMetaFacts {
  country?: string | null;
  /** Opaque hash of the observed egress IP; never the raw address. */
  egressFingerprint?: string | null;
  hosting?: boolean | null;
  abuserScore?: number | null;
  source?: string;
  /** True when the primary metadata source failed and no risk/hosting score exists. */
  degraded?: boolean;
  /** Non-sensitive primary source failure code when degraded (e.g. http-429, timeout). */
  primaryFailure?: string;
  reason?: string;
}

export interface UdpFacts {
  latencyMs?: number;
  protocol?: "stun";
  reason?: string;
}

export interface PlannerObservations {
  connectivity?: Readonly<Record<string, ProbeObservation<ConnectivityFacts>>>;
  youtube?: Readonly<Record<string, ProbeObservation<YoutubeFacts>>>;
  ipMeta?: Readonly<Record<string, ProbeObservation<IpMetaFacts>>>;
  google?: Readonly<Record<string, ProbeObservation>>;
  gemini?: Readonly<Record<string, ProbeObservation>>;
  chatgpt?: Readonly<Record<string, ProbeObservation>>;
  udp?: Readonly<Record<string, ProbeObservation<UdpFacts>>>;
}

// ---------------------------------------------------------------------------
// Selections and last-verified state
// ---------------------------------------------------------------------------

export interface Edge01Selection {
  flowerLowMultiplier: NodeId[];
  /** Present when policy.edge01.flowerLowMultiplierTiers is configured. */
  flowerLowMultiplierTiers?: NodeId[][];
  immFallback: NodeId[];
}

export interface Edge02Selection {
  flowerPreferred: NodeId[];
  flowerBackup: NodeId[];
  immFallback: NodeId[];
}

export interface Edge03TierSelection {
  tier: number;
  country: string;
  flowerLowMultiplier: NodeId[];
  flowerRegular: NodeId[];
  immFallback: NodeId[];
}

export interface Edge03Selection {
  primaryCountry: string | null;
  tiers: Edge03TierSelection[];
}

export interface PlannerSelections {
  edge01: Edge01Selection;
  edge02: Edge02Selection;
  edge03: Edge03Selection;
}

/**
 * `state/last-verified.json` payload (Round 3 persists it only after a
 * successful publish + read-back). Round 1 accepts the selection subset.
 */
export interface LastVerifiedState {
  schemaVersion: 1;
  verifiedAt?: string;
  mainVersion?: string;
  selections: {
    edge01?: Edge01Selection;
    edge02?: Edge02Selection;
    edge03?: Edge03Selection;
  };
  /** Baseline node fingerprints for offline inspect (best-effort metadata). */
  nodeFingerprints?: Record<string, string>;
  /** Baseline IMM ingress ids for dual-ingress coverage drift checks. */
  nodeIngressIds?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// plan.json model
// ---------------------------------------------------------------------------

export type PlanStatus = "ok" | "degraded" | "blocked";
export type AlertSeverity = "error" | "warning" | "info";

export interface PlanAlert {
  code: string;
  severity: AlertSeverity;
  message: string;
  edge?: EdgeId;
}

export interface ProbeGateStat {
  attempted: number;
  pass: number;
  fail: number;
  unknown: number;
  skipped: number;
  unknownRatio: number;
  tripped: boolean;
}

export interface PlanGuard {
  status: "clear" | "frozen" | "blocked";
  frozenEdges: EdgeId[];
  failClosedEdges: EdgeId[];
  baselineAnomaly: boolean;
  unknownRatioLimit: number;
  probes: Record<ProbeId, ProbeGateStat>;
}

export interface PlanProviders {
  names: Record<ProviderKey, string>;
  order: ProviderKey[];
}

export interface PlanManaged {
  groups: Record<EdgeId, string>;
  udpGroup?: string;
  reorderUse: string[];
  hiddenPrefixes: string[];
}

export interface ProviderInventorySummary {
  total: number;
  /** Counts by explicitly mapped ingress id; "unknown" is counted separately. */
  ingressCounts: Record<string, number>;
  unknownIngress: number;
}

export interface PlanInventory {
  total: number;
  providers: Record<ProviderKey, ProviderInventorySummary>;
}

export interface Edge01IngressCoverage {
  confirmedIngressIds: string[];
  unknownIngressNodes: number;
  distinctEgressFingerprints: number;
  egressFingerprintKnownNodes: number;
}

export interface Edge01LowTierPlan {
  tier: number;
  name: string;
  count: number;
}

export interface Edge01Plan {
  groupNames: {
    outer: string;
    auto: string;
    flowerLowMultiplier: string;
    immFallback: string;
  };
  frozen: boolean;
  effectiveNodes: number;
  counts: { flowerLowMultiplier: number; immFallback: number };
  flowerLowMultiplierTiers?: Edge01LowTierPlan[];
  preservedGroups: string[];
  ingressCoverage: Edge01IngressCoverage;
}

export interface Edge02Plan {
  groupNames: {
    outer: string;
    auto: string;
    flowerPreferred: string;
    flowerBackup: string;
    immFallback: string;
  };
  frozen: boolean;
  effectiveNodes: number;
  preferredType: "url-test" | "fallback";
  toleranceMs: number;
  counts: {
    flowerPreferred: number;
    flowerBackup: number;
    immFallback: number;
  };
  thresholds: { preferredTtfbMs: number; maxTtfbMs: number };
  ttfb: { minMs: number | null; maxMs: number | null };
  preferredPatternMatches: number;
  fallbackToEdge01: boolean;
  degradedToEdge01: boolean;
}

export interface CountryRankingEntry {
  country: string;
  /** High-purity, healthy Flower nodes only (never IMM). */
  flowerHealthy: number;
  /** Distinct opaque egress fingerprints among those Flower nodes. */
  distinctFlowerEgress: number;
  /** Flower nodes positively confirmed as non-hosting (hosting === false). */
  residentialFlower: number;
  /** Mean of valid non-degraded abuser scores; null when none is available. */
  avgAbuserScore: number | null;
  egressUnknown: number;
}

export type HysteresisReason =
  | "no-previous"
  | "previous-not-ranked"
  | "previous-below-min-depth"
  | "previous-kept"
  | "challenger-significant-lead"
  | "frozen";

export interface HysteresisSummary {
  previousPrimary: string | null;
  selectedPrimary: string | null;
  keptPrevious: boolean;
  reason: HysteresisReason;
  challenger: string | null;
  /** challenger.flowerHealthy - incumbent.flowerHealthy, when comparable. */
  nodeLead: number | null;
  /** challenger.distinctFlowerEgress - incumbent.distinctFlowerEgress. */
  egressLead: number | null;
}

export interface Edge03TierPlan {
  tier: number;
  country: string;
  groupName: string;
  childGroupNames: {
    flowerLowMultiplier: string;
    flowerRegular: string;
    immFallback: string;
  };
  counts: {
    flowerLowMultiplier: number;
    flowerRegular: number;
    immFallback: number;
    total: number;
  };
}

export interface Edge03Plan {
  groupNames: { outer: string; auto: string };
  frozen: boolean;
  effectiveNodes: number;
  ranking: CountryRankingEntry[];
  hysteresis: HysteresisSummary;
  tiers: Edge03TierPlan[];
  degradedIpMeta: number;
  fallbackToEdge01: boolean;
  degradedToEdge01: boolean;
  thresholds: {
    minHealthyDepth: number;
    leadNodes: number;
    leadEgressDomains: number;
  };
}

export interface UdpCountryPlan {
  tier: number;
  country: string;
  groupName: string;
  count: number;
}

export interface UdpPlan {
  groupNames: { outer: string; auto: string };
  effectiveNodes: number;
  tiers: UdpCountryPlan[];
  fallbackToEdge01Imm: boolean;
}

export interface PlanEdges {
  edge01: Edge01Plan;
  edge02: Edge02Plan;
  edge03: Edge03Plan;
  udp?: UdpPlan;
}

/** Deterministic proxy-group specification consumed by yaml-patcher.ts. */
export interface ManagedGroupSpec {
  name: string;
  type: "select" | "fallback" | "url-test";
  hidden?: true;
  proxies?: string[];
  use?: string[];
  filter?: string;
  tolerance?: number;
  url?: string;
  interval?: number;
  timeout?: number;
  lazy?: boolean;
}

export interface Plan {
  schemaVersion: 1;
  kind: "edge-builder-plan";
  status: PlanStatus;
  policyVersion: number;
  providers: PlanProviders;
  managed: PlanManaged;
  inventory: PlanInventory;
  guard: PlanGuard;
  edges: PlanEdges;
  selections: PlannerSelections;
  groups: ManagedGroupSpec[];
  alerts: PlanAlert[];
}

export interface PlannerInput {
  policy: Policy;
  nodes: readonly NormalizedNode[];
  observations?: PlannerObservations;
  lastVerified?: LastVerifiedState | null;
  existing?: ExistingTopology;
  /**
   * When true, skip probe evaluation and directly reuse lastVerified selections
   * filtered against current provider snapshots (for fast template-only updates).
   */
  reuseLastVerified?: boolean;
  /**
   * When true, Flower nodes are freshly selected from observations while IMM
   * fallback groups reuse lastVerified selections (or static policy allowlists
   * when no prior verified IMM nodes exist for a slot/country).
   */
  reuseImmSelections?: boolean;
  /** Optional human-readable reason emitted in the IMM_PROBE_SKIPPED info alert. */
  immSkipReason?: string;
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const PROBE_EDGE_SCOPE: Record<ProbeId, EdgeId | null> = {
  connectivity: "edge01",
  youtube: "edge02",
  ipMeta: "edge03",
  google: "edge03",
  gemini: "edge03",
  chatgpt: "edge03",
  udp: null,
};

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueIds(...lists: readonly NodeId[][]): NodeId[] {
  const seen = new Set<NodeId>();
  const out: NodeId[] = [];
  for (const list of lists) {
    for (const id of list) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

function countUnique(...lists: readonly NodeId[][]): number {
  return uniqueIds(...lists).length;
}

/** Escape a displayName for a Go/RE2 literal inside a Mihomo `filter:`. */
export function escapeFilterLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/`/g, "\\x60");
}

/** Exact-match filter keeping Provider original order. */
export function nodeFilterRegex(displayNames: readonly string[]): string {
  return `^(?:${displayNames.map(escapeFilterLiteral).join("|")})$`;
}

/**
 * Exact-match multi-filter using Mihomo's backtick (`) separator so Mihomo
 * evaluates and orders matched nodes strictly in the caller's array order
 * rather than Provider source order.
 */
export function orderedNodeFilterRegex(
  displayNames: readonly string[],
): string {
  return displayNames.map((name) => `^${escapeFilterLiteral(name)}$`).join("`");
}

/** True when an Edge 02/03 Flower displayName matches a configured prefilter. */
export function matchesFlowerExcludePattern(
  patterns: readonly string[],
  displayName: string,
): boolean {
  return patterns.some((pattern) =>
    compileRe2Pattern(pattern).test(displayName),
  );
}

/** A name is in the reserved generated namespace for exactly one edge. */
export function isManagedHiddenGroupName(name: string, edge: EdgeId): boolean {
  return isManagedNamespaceGroupName(name, EDGE_PREFIX[edge]);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function buildPlan(input: PlannerInput): Plan {
  const {
    policy,
    nodes,
    observations = {},
    lastVerified = null,
    existing,
    reuseLastVerified = false,
    reuseImmSelections = false,
    immSkipReason,
  } = input;
  const alerts: PlanAlert[] = [];
  const addAlert = (
    severity: AlertSeverity,
    code: string,
    message: string,
    edge?: EdgeId,
  ): void => {
    const alert: PlanAlert = { code, severity, message };
    if (edge) alert.edge = edge;
    alerts.push(alert);
  };
  const addCandidateMissing = (
    count: number,
    label: string,
    edge: EdgeId,
  ): void => {
    if (count > 0) {
      addAlert(
        "warning",
        "CANDIDATE_MISSING",
        `${label}中有 ${count} 个节点名未在当前 Provider 快照中找到；未计入候选。`,
        edge,
      );
    }
  };

  // Provider order and source order are preserved everywhere below.
  const listsByProvider: Record<ProviderKey, NormalizedNode[]> = {
    flower: [],
    imm: [],
  };
  const nodeIndex = new Map<NodeId, NormalizedNode>();
  const byName: Record<ProviderKey, Map<string, NormalizedNode>> = {
    flower: new Map(),
    imm: new Map(),
  };
  for (const node of nodes) {
    if (nodeIndex.has(node.id)) {
      throw new Error(`节点 id 重复：${node.id}`);
    }
    nodeIndex.set(node.id, node);
    const list = listsByProvider[node.provider];
    if (!list) throw new Error(`未知 provider：${String(node.provider)}`);
    if (byName[node.provider].has(node.displayName)) {
      throw new Error(
        `${node.provider} 节点 displayName 重复：${node.displayName}`,
      );
    }
    list.push(node);
    byName[node.provider].set(node.displayName, node);
  }
  for (const provider of policy.providers.order) {
    listsByProvider[provider].sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
  }

  // -------------------------------------------------------------------------
  // Probe stats + circuit breaker
  // -------------------------------------------------------------------------
  const unknownRatioLimit = policy.circuitBreaker.maxUnknownRatio;
  const statsResult = computeProbeStats(
    observations,
    nodeIndex,
    unknownRatioLimit,
  );
  if (statsResult.unknownNodeRefs > 0) {
    addAlert(
      "warning",
      "OBSERVATION_UNKNOWN_NODE",
      `观测数据中有 ${statsResult.unknownNodeRefs} 条引用了当前节点清单中不存在的节点，已忽略。`,
    );
  }
  const probeStats = statsResult.stats;

  const frozenSet = new Set<EdgeId>();
  let baselineAnomaly = false;
  let sel01: Edge01Selection;
  let sel02: Edge02Selection;
  let sel03: Edge03Selection;
  let e03: FreshEdge03;

  let udpProbeTripped = false;
  if (reuseLastVerified) {
    addAlert(
      "info",
      "REUSED_LAST_VERIFIED_SELECTIONS",
      "本次按 --reuse-verified 直接沿用上次已验收节点，跳过探针重测（仅重新应用底板并执行三层离线校验）。",
    );
    const prior01 = lastVerified?.selections?.edge01;
    if (!prior01) {
      sel01 = emptyEdge01Selection();
      addAlert(
        "error",
        "REUSE_WITHOUT_LAST_VERIFIED",
        "edge01 没有可用的 last-verified 选择，无法使用 --reuse-verified。",
        "edge01",
      );
    } else {
      const reused = reuseEdge01(prior01, nodeIndex, policy);
      sel01 = reused.selection;
      if (reused.missing > 0) {
        addAlert(
          "warning",
          "REUSE_LAST_VERIFIED_NODE_MISSING",
          `edge01 沿用上次可信选择时，有 ${reused.missing} 个节点已不在当前快照中，已自动剔除。`,
          "edge01",
        );
      }
    }

    const prior02 = lastVerified?.selections?.edge02;
    if (!prior02) {
      sel02 = emptyEdge02Selection();
      addAlert(
        "error",
        "REUSE_WITHOUT_LAST_VERIFIED",
        "edge02 没有可用的 last-verified 选择，无法使用 --reuse-verified。",
        "edge02",
      );
    } else {
      const reused = reuseEdge02(prior02, nodeIndex);
      sel02 = reused.selection;
      if (reused.missing > 0) {
        addAlert(
          "warning",
          "REUSE_LAST_VERIFIED_NODE_MISSING",
          `edge02 沿用上次可信选择时，有 ${reused.missing} 个节点已不在当前快照中，已自动剔除。`,
          "edge02",
        );
      }
    }

    const prior03 = lastVerified?.selections?.edge03;
    if (!prior03) {
      sel03 = emptyEdge03Selection();
      addAlert(
        "error",
        "REUSE_WITHOUT_LAST_VERIFIED",
        "edge03 没有可用的 last-verified 选择，无法使用 --reuse-verified。",
        "edge03",
      );
    } else {
      const reused = reuseEdge03(prior03, nodeIndex);
      sel03 = reused.selection;
      if (reused.missing > 0) {
        addAlert(
          "warning",
          "REUSE_LAST_VERIFIED_NODE_MISSING",
          `edge03 沿用上次可信选择时，有 ${reused.missing} 个节点已不在当前快照中，已自动剔除。`,
          "edge03",
        );
      }
    }

    const previousPrimary = prior03?.primaryCountry
      ? normalizeCountryCode(prior03.primaryCountry)
      : null;
    e03 = {
      selection: sel03,
      ranking: [],
      hysteresis: {
        previousPrimary,
        selectedPrimary: sel03.primaryCountry,
        keptPrevious:
          sel03.primaryCountry !== null &&
          sel03.primaryCountry === previousPrimary,
        reason: "previous-kept",
        challenger: null,
        nodeLead: null,
        egressLead: null,
      },
      degradedIpMeta: 0,
      missingFlower: 0,
      missingImm: 0,
    };
  } else {
    for (const probe of PROBE_IDS) {
      const stat = probeStats[probe];
      if (!stat.tripped) continue;
      if (probe === "chatgpt" && !policy.probes.chatgpt.enabled) continue;
      if (probe === "udp") {
        if (!policy.udp.enabled || !policy.probes.udp.enabled) continue;
        udpProbeTripped = true;
        const ratio = (stat.unknownRatio * 100).toFixed(1);
        const limit = (unknownRatioLimit * 100).toFixed(1);
        addAlert(
          "warning",
          "UDP_PROBE_CIRCUIT_BREAKER",
          `探针 udp 的 UNKNOWN 比例为 ${ratio}%（${stat.unknown}/${stat.attempted}），超过阈值 ${limit}%；UDP 代理退回按节点配置 udp 声明筛选，不冻结 TCP 策略组。`,
        );
        continue;
      }
      const edge = PROBE_EDGE_SCOPE[probe];
      if (!edge) continue;
      frozenSet.add(edge);
      const ratio = (stat.unknownRatio * 100).toFixed(1);
      const limit = (unknownRatioLimit * 100).toFixed(1);
      addAlert(
        "error",
        "PROBE_UNKNOWN_BREAKER",
        `探针 ${probe} 的 UNKNOWN 比例为 ${ratio}%（${stat.unknown}/${stat.attempted}），超过阈值 ${limit}%；冻结 ${edge} 并沿用上次可信选择。`,
        edge,
      );
    }

    // -------------------------------------------------------------------------
    // Fresh selections
    // -------------------------------------------------------------------------
    const e01 = computeFreshEdge01(policy, listsByProvider, observations);
    addCandidateMissing(
      e01.missingFlowerLowMultiplier,
      "Flower 低倍率白名单",
      "edge01",
    );
    addCandidateMissing(e01.missingImm, "Edge 01 IMM 白名单", "edge01");

    // Baseline collective anomaly: the configured 0.2x baseline has ZERO
    // effective PASS nodes. UNKNOWN / SKIPPED / missing evidence all count as
    // "no PASS"; this is intentionally broader than "all explicit FAIL".
    if (policy.candidates.flowerLowMultiplier.length > 0) {
      baselineAnomaly = e01.selection.flowerLowMultiplier.length === 0;
    }
    if (baselineAnomaly) {
      frozenSet.add("edge01");
      addAlert(
        "error",
        "E01_BASELINE_ANOMALY",
        `Edge 01 的 ${policy.candidates.flowerLowMultiplier.length} 个 Flower 低倍率基线节点本轮有效 PASS 数为 0（含 FAIL/UNKNOWN/SKIPPED 等全部情况），判定为核心基线集体异常；冻结自动重排并沿用上次可信选择。`,
        "edge01",
      );
    }

    const e02 = computeFreshEdge02(
      policy,
      listsByProvider,
      byName,
      observations,
    );
    addCandidateMissing(
      policy.candidates.edge02.flower.length ? e02.missingFlower : 0,
      "Edge 02 Flower 白名单",
      "edge02",
    );
    addCandidateMissing(e02.missingImm, "Edge 02 IMM 白名单", "edge02");

    e03 = computeFreshEdge03(
      policy,
      listsByProvider,
      byName,
      observations,
      lastVerified,
    );
    addCandidateMissing(
      policy.candidates.edge03.flower.length ? e03.missingFlower : 0,
      "Edge 03 Flower 白名单",
      "edge03",
    );
    addCandidateMissing(e03.missingImm, "Edge 03 IMM 国别白名单", "edge03");

    // -------------------------------------------------------------------------
    // Apply freeze / last-verified reuse, then fail-closed checks
    // -------------------------------------------------------------------------
    sel01 = e01.selection;
    sel02 = e02.selection;
    sel03 = e03.selection;

    if (reuseImmSelections) {
      addAlert(
        "info",
        "IMM_PROBE_SKIPPED",
        immSkipReason ??
          "本次已跳过 IMM 节点探测（0 个 IMM 连接），IMM 兜底分组沿用上次已验证或策略白名单节点。",
      );
      sel01 = {
        ...sel01,
        immFallback: resolvePreservedImmFallback(
          lastVerified?.selections?.edge01?.immFallback,
          policy.candidates.edge01.imm,
          nodeIndex,
          byName.imm,
          policy.edge01.immFallbackCount,
        ),
      };
      sel02 = {
        ...sel02,
        immFallback: resolvePreservedImmFallback(
          lastVerified?.selections?.edge02?.immFallback,
          policy.candidates.edge02.imm,
          nodeIndex,
          byName.imm,
          null,
        ),
      };
      const priorE03Tiers = lastVerified?.selections?.edge03?.tiers ?? [];
      sel03 = {
        ...sel03,
        tiers: sel03.tiers.map((tier) => {
          const priorTier = priorE03Tiers.find(
            (item) => normalizeCountryCode(item.country) === tier.country,
          );
          return {
            ...tier,
            immFallback: resolvePreservedImmFallback(
              priorTier?.immFallback,
              policy.candidates.edge03.immByCountry[tier.country] ?? [],
              nodeIndex,
              byName.imm,
              policy.edge03.maxImmPerCountry,
            ),
          };
        }),
      };
    }

    const frozenEdgesLoop = EDGE_IDS.filter((edge) => frozenSet.has(edge));
    for (const edge of frozenEdgesLoop) {
      if (edge === "edge01") {
        const prior = lastVerified?.selections?.edge01;
        if (!prior) {
          sel01 = emptyEdge01Selection();
          addAlert(
            "error",
            "FROZEN_WITHOUT_LAST_VERIFIED",
            "edge01 被冻结，但没有可用的 last-verified 选择；按 fail-closed 处理，不发布。",
            "edge01",
          );
        } else {
          const reused = reuseEdge01(prior, nodeIndex, policy);
          sel01 = reused.selection;
          if (reused.missing > 0) {
            addAlert(
              "warning",
              "FROZEN_LAST_VERIFIED_NODE_MISSING",
              `edge01 冻结时，上次可信选择中有 ${reused.missing} 个节点已不在当前快照或 provider 不符，已剔除。`,
              "edge01",
            );
          }
        }
      } else if (edge === "edge02") {
        const prior = lastVerified?.selections?.edge02;
        if (!prior) {
          sel02 = emptyEdge02Selection();
          addAlert(
            "error",
            "FROZEN_WITHOUT_LAST_VERIFIED",
            "edge02 被冻结，但没有可用的 last-verified 选择；按 fail-closed 处理，不发布。",
            "edge02",
          );
        } else {
          const reused = reuseEdge02(prior, nodeIndex);
          sel02 = reused.selection;
          if (reused.missing > 0) {
            addAlert(
              "warning",
              "FROZEN_LAST_VERIFIED_NODE_MISSING",
              `edge02 冻结时，上次可信选择中有 ${reused.missing} 个节点已不在当前快照或 provider 不符，已剔除。`,
              "edge02",
            );
          }
        }
      } else {
        const prior = lastVerified?.selections?.edge03;
        if (!prior) {
          sel03 = emptyEdge03Selection();
          addAlert(
            "error",
            "FROZEN_WITHOUT_LAST_VERIFIED",
            "edge03 被冻结，但没有可用的 last-verified 选择；按 fail-closed 处理，不发布。",
            "edge03",
          );
        } else {
          const reused = reuseEdge03(prior, nodeIndex);
          sel03 = reused.selection;
          if (reused.missing > 0) {
            addAlert(
              "warning",
              "FROZEN_LAST_VERIFIED_NODE_MISSING",
              `edge03 冻结时，上次可信选择中有 ${reused.missing} 个节点已不在当前快照或 provider 不符，已剔除。`,
              "edge03",
            );
          }
        }
      }
    }
  }

  const frozenEdges = EDGE_IDS.filter((edge) => frozenSet.has(edge));

  const effective01 = countUnique(sel01.flowerLowMultiplier, sel01.immFallback);
  const effective02 = countUnique(
    sel02.flowerPreferred,
    sel02.flowerBackup,
    sel02.immFallback,
  );
  const effective03 = countUnique(
    ...sel03.tiers.flatMap((tier) => [
      tier.flowerLowMultiplier,
      tier.flowerRegular,
      tier.immFallback,
    ]),
  );

  const edge02FallbackAvailable =
    policy.edge02.fallbackToEdge01 && effective01 > 0;
  const edge02DegradedToEdge01 =
    edge02FallbackAvailable && effective02 === 0 && !frozenSet.has("edge02");
  const attachEdge01FallbackToEdge02 =
    edge02FallbackAvailable && (effective02 > 0 || edge02DegradedToEdge01);

  const edge03FallbackAvailable =
    policy.edge03.fallbackToEdge01 && effective01 > 0;
  const edge03DegradedToEdge01 =
    edge03FallbackAvailable && effective03 === 0 && !frozenSet.has("edge03");
  const attachEdge01FallbackToEdge03 =
    edge03FallbackAvailable && (effective03 > 0 || edge03DegradedToEdge01);

  const failClosedSet = new Set<EdgeId>();
  const effectiveByEdge: Record<EdgeId, number> = {
    edge01: effective01,
    edge02: effective02,
    edge03: effective03,
  };
  for (const edge of EDGE_IDS) {
    if (effectiveByEdge[edge] === 0) {
      if (edge === "edge02" && edge02DegradedToEdge01) {
        addAlert(
          "warning",
          "E02_DEGRADED_TO_EDGE01",
          `Edge 02 本轮未检出可用去广告节点（探针未熔断），已按 fallbackToEdge01 降级兜底至 ${policy.naming.edge01.auto} / ${policy.managed.groups.edge01}。`,
          "edge02",
        );
        continue;
      }
      if (edge === "edge03" && edge03DegradedToEdge01) {
        addAlert(
          "warning",
          "E03_DEGRADED_TO_EDGE01",
          `Edge 03 本轮未检出可用高纯净节点（探针未熔断），已按 fallbackToEdge01 降级兜底至 ${policy.naming.edge01.auto} / ${policy.managed.groups.edge01}。`,
          "edge03",
        );
        continue;
      }
      failClosedSet.add(edge);
      addAlert(
        "error",
        "EDGE_FAIL_CLOSED",
        `${edge} 最终有效节点数为 0，硬失败（Fail-Closed），禁止发布。`,
        edge,
      );
    }
  }
  const failClosedEdges = EDGE_IDS.filter((edge) => failClosedSet.has(edge));

  // -------------------------------------------------------------------------
  // Explainability: candidate / ingress / hysteresis / degraded metadata
  // -------------------------------------------------------------------------
  const preservedGroups = (existing?.edgeProxies?.edge01 ?? []).filter(
    (name) =>
      name !== policy.naming.edge01.auto &&
      !isManagedHiddenGroupName(name, "edge01"),
  );
  const inventory = buildInventory(policy, listsByProvider);

  const e01Plan = buildEdge01Plan(
    policy,
    sel01,
    preservedGroups,
    observations,
    nodeIndex,
    frozenSet.has("edge01"),
  );
  if (sel01.immFallback.length > 0) {
    if (e01Plan.ingressCoverage.confirmedIngressIds.length < 2) {
      addAlert(
        "warning",
        "E01_IMM_INGRESS_COVERAGE_UNCONFIRMED",
        `Edge 01 的 IMM 精选兜底仅确认到 ${e01Plan.ingressCoverage.confirmedIngressIds.length} 个独立入口（期望 2）；双入口覆盖未确认。`,
        "edge01",
      );
    }
  }
  const e01CandidateUnknownIngress = new Set<string>();
  for (const name of policy.candidates.edge01.imm) {
    const candidate = byName.imm.get(name);
    if (candidate?.ingressId === "unknown") {
      e01CandidateUnknownIngress.add(candidate.id);
    }
  }
  const selectedUnknownIngress = new Set<string>();
  const selectedImmIds = uniqueIds(
    sel01.immFallback,
    sel02.immFallback,
    ...sel03.tiers.map((tier) => tier.immFallback),
  );
  for (const id of selectedImmIds) {
    if (nodeIndex.get(id)?.ingressId === "unknown") {
      selectedUnknownIngress.add(id);
    }
  }
  if (e01CandidateUnknownIngress.size > 0 || selectedUnknownIngress.size > 0) {
    addAlert(
      "warning",
      "INGRESS_UNKNOWN",
      `IMM 节点的 ingressId 为 unknown：Edge 01 候选中 ${e01CandidateUnknownIngress.size} 个，当前已选 IMM 中 ${selectedUnknownIngress.size} 个；无法由 policy.ingresses 按 originalServer 确认入口。`,
      "edge01",
    );
  } else if (inventory.providers.imm.unknownIngress > 0) {
    addAlert(
      "info",
      "INGRESS_UNKNOWN",
      `IMM 库存中有 ${inventory.providers.imm.unknownIngress} 个节点 ingressId 为 unknown；它们不在 Edge 01 候选中且未被选择，仅作低优先级提示，不影响自动选择。`,
      "edge01",
    );
  }

  const e02Plan = buildEdge02Plan(
    policy,
    sel02,
    observations,
    nodeIndex,
    frozenSet.has("edge02"),
    edge02DegradedToEdge01,
  );
  if (policy.edge02.preferredPatterns.length > 0) {
    addAlert(
      "info",
      "E02_PREFERRED_PATTERNS_ACTIVE",
      `policy.edge02.preferredPatterns 生效：当前选择中有 ${e02Plan.preferredPatternMatches} 个节点命中临时偏好正则（全部仍通过准入门槛）。`,
      "edge02",
    );
  }

  const e03Plan = buildEdge03Plan(
    policy,
    sel03,
    e03,
    frozenSet.has("edge03"),
    edge03DegradedToEdge01,
  );
  if (e03Plan.hysteresis.keptPrevious && !e03Plan.frozen) {
    addAlert(
      "info",
      "E03_PRIMARY_KEPT_BY_HYSTERESIS",
      `Edge 03 主选国保持 ${e03Plan.hysteresis.selectedPrimary ?? "null"}（切换滞后：新候选未达到显著领先阈值）。`,
      "edge03",
    );
  }
  if (e03.degradedIpMeta > 0) {
    addAlert(
      "warning",
      "E03_IP_META_DEGRADED",
      `Edge 03 有 ${e03.degradedIpMeta} 个节点的 IP 元数据来自降级源（缺少欺诈/家宽分）；未施加对应的可选硬阈值。`,
      "edge03",
    );
  }

  const udpResolution = policy.udp.enabled
    ? resolveUdpSelections(
        policy,
        sel01,
        sel03,
        nodeIndex,
        observations.udp,
        udpProbeTripped,
      )
    : null;
  if (udpResolution) {
    for (const alert of udpResolution.alerts) {
      addAlert(alert.severity, alert.code, alert.message, alert.edge);
    }
    if (udpResolution.reorderedEdge01Imm) {
      sel01 = { ...sel01, immFallback: udpResolution.reorderedEdge01Imm };
    }
  }
  const udpPlan = udpResolution?.plan;
  const edges: PlanEdges = {
    edge01: e01Plan,
    edge02: e02Plan,
    edge03: e03Plan,
    ...(udpPlan ? { udp: udpPlan } : {}),
  };
  const groups = buildManagedGroups(
    policy,
    { edge01: sel01, edge02: sel02, edge03: sel03 },
    preservedGroups,
    nodeIndex,
    attachEdge01FallbackToEdge02,
    attachEdge01FallbackToEdge03,
    udpResolution,
  );
  assertUniqueGroupNames(groups);

  let status: PlanStatus = "ok";
  if (failClosedEdges.length > 0) status = "blocked";
  else if (
    frozenEdges.length > 0 ||
    edge02DegradedToEdge01 ||
    edge03DegradedToEdge01 ||
    alerts.some((alert) => alert.severity === "error")
  ) {
    status = "degraded";
  }

  const guard: PlanGuard = {
    status:
      failClosedEdges.length > 0
        ? "blocked"
        : frozenEdges.length > 0
          ? "frozen"
          : "clear",
    frozenEdges,
    failClosedEdges,
    baselineAnomaly,
    unknownRatioLimit,
    probes: probeStats,
  };

  return {
    schemaVersion: 1,
    kind: "edge-builder-plan",
    status,
    policyVersion: policy.version,
    providers: {
      names: {
        flower: policy.providers.flower.name,
        imm: policy.providers.imm.name,
      },
      order: [...policy.providers.order],
    },
    managed: {
      groups: {
        edge01: policy.managed.groups.edge01,
        edge02: policy.managed.groups.edge02,
        edge03: policy.managed.groups.edge03,
      },
      ...(policy.udp.enabled ? { udpGroup: policy.udp.outerGroup } : {}),
      reorderUse: [...policy.managed.reorderUse],
      hiddenPrefixes: [
        ...EDGE_IDS.map((edge) => EDGE_PREFIX[edge]),
        ...(policy.udp.enabled ? [UDP_PREFIX] : []),
      ],
    },
    inventory,
    guard,
    edges,
    selections: { edge01: sel01, edge02: sel02, edge03: sel03 },
    groups,
    alerts,
  };
}

export function serializePlan(plan: Plan): string {
  return `${JSON.stringify(plan, null, 2)}\n`;
}

export function lastVerifiedFromPlan(
  plan: Plan,
  metadata: { verifiedAt?: string; mainVersion?: string } = {},
): LastVerifiedState {
  const state: LastVerifiedState = {
    schemaVersion: 1,
    selections: structuredClone(plan.selections),
  };
  if (metadata.verifiedAt) state.verifiedAt = metadata.verifiedAt;
  if (metadata.mainVersion) state.mainVersion = metadata.mainVersion;
  return state;
}

function computeProbeStats(
  observations: PlannerObservations,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  limit: number,
): { stats: Record<ProbeId, ProbeGateStat>; unknownNodeRefs: number } {
  const stats = {} as Record<ProbeId, ProbeGateStat>;
  let unknownNodeRefs = 0;
  for (const probe of PROBE_IDS) {
    const raw =
      (
        observations as Readonly<
          Record<
            string,
            Readonly<Record<string, ProbeObservation<unknown>>> | undefined
          >
        >
      )[probe] ?? {};
    let pass = 0;
    let fail = 0;
    let unknown = 0;
    let skipped = 0;
    for (const [nodeId, observation] of Object.entries(raw)) {
      if (!nodeIndex.has(nodeId as NodeId)) {
        unknownNodeRefs += 1;
        continue;
      }
      switch (observation?.state) {
        case "PASS":
          pass += 1;
          break;
        case "FAIL":
          fail += 1;
          break;
        case "SKIPPED":
          skipped += 1;
          break;
        case "UNKNOWN":
        default:
          unknown += 1;
          break;
      }
    }
    const attempted = pass + fail + unknown;
    const unknownRatio = attempted === 0 ? 0 : unknown / attempted;
    stats[probe] = {
      attempted,
      pass,
      fail,
      unknown,
      skipped,
      unknownRatio,
      tripped: attempted > 0 && unknownRatio > limit,
    };
  }
  return { stats, unknownNodeRefs };
}

// ---------------------------------------------------------------------------
// Edge 01
// ---------------------------------------------------------------------------

interface FreshEdge01 {
  selection: Edge01Selection;
  missingFlowerLowMultiplier: number;
  missingImm: number;
}

function computeFreshEdge01(
  policy: Policy,
  lists: Record<ProviderKey, NormalizedNode[]>,
  observations: PlannerObservations,
): FreshEdge01 {
  const flowerByName = new Map(
    lists.flower.map((node) => [node.displayName, node]),
  );
  const immByName = new Map(lists.imm.map((node) => [node.displayName, node]));
  let missingFlower = 0;
  let missingImm = 0;
  const flowerCandidates: NormalizedNode[] = [];
  for (const name of policy.candidates.flowerLowMultiplier) {
    const node = flowerByName.get(name);
    if (!node) missingFlower += 1;
    else flowerCandidates.push(node);
  }
  const immCandidates: NormalizedNode[] = [];
  for (const name of policy.candidates.edge01.imm) {
    const node = immByName.get(name);
    if (!node) missingImm += 1;
    else immCandidates.push(node);
  }
  // De-duplicate and put in Provider source order, regardless of policy order.
  const flowerCandidatesSorted = uniqueNodes(flowerCandidates);
  const immCandidatesSorted = uniqueNodes(immCandidates);

  const flowerSelection = flowerCandidatesSorted.filter(
    (node) => observations.connectivity?.[node.id]?.state === "PASS",
  );
  let flowerLowMultiplierIds = flowerSelection.map((node) => node.id);
  let flowerLowMultiplierTiers: NodeId[][] | undefined;
  if (policy.edge01.flowerLowMultiplierTiers.length > 0) {
    flowerLowMultiplierTiers = policy.edge01.flowerLowMultiplierTiers.map(
      (tierNames) => {
        const tierIds: NodeId[] = [];
        const seen = new Set<string>();
        for (const name of tierNames) {
          if (seen.has(name)) continue;
          const node = flowerByName.get(name);
          if (node && observations.connectivity?.[node.id]?.state === "PASS") {
            seen.add(name);
            tierIds.push(node.id);
          }
        }
        return tierIds;
      },
    );
    flowerLowMultiplierIds = uniqueIds(...flowerLowMultiplierTiers);
  }

  const maxLatency = policy.edge01.immMaxLatencyMs;
  const eligibleImm = immCandidatesSorted.filter((node) => {
    const obs = observations.connectivity?.[node.id];
    if (!obs || obs.state !== "PASS") return false;
    if (maxLatency === null) return true;
    return (
      finiteNonNegative(obs.facts?.latencyMs) &&
      obs.facts.latencyMs <= maxLatency
    );
  });
  const selectedImm = pickDiverseImm(
    eligibleImm,
    observations,
    policy.edge01.immFallbackCount,
  );

  return {
    selection: {
      flowerLowMultiplier: flowerLowMultiplierIds,
      ...(flowerLowMultiplierTiers !== undefined
        ? { flowerLowMultiplierTiers }
        : {}),
      immFallback: selectedImm.map((node) => node.id),
    },
    missingFlowerLowMultiplier: missingFlower,
    missingImm,
  };
}

function uniqueNodes(nodes: readonly NormalizedNode[]): NormalizedNode[] {
  const seen = new Set<string>();
  const out: NormalizedNode[] = [];
  for (const node of nodes) {
    if (seen.has(node.displayName)) continue;
    seen.add(node.displayName);
    out.push(node);
  }
  return out.sort(
    (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
  );
}

function pickDiverseImm(
  eligible: readonly NormalizedNode[],
  observations: PlannerObservations,
  limit: number,
): NormalizedNode[] {
  const remaining = new Map<
    NodeId,
    {
      node: NormalizedNode;
      ingress: string | null;
      egress: string | null;
      latency: number;
    }
  >();
  for (const node of eligible) {
    const facts = observations.connectivity?.[node.id]?.facts;
    const egress =
      typeof facts?.egressFingerprint === "string" &&
      facts.egressFingerprint.length > 0
        ? facts.egressFingerprint
        : null;
    remaining.set(node.id, {
      node,
      ingress: node.ingressId === "unknown" ? null : node.ingressId,
      egress,
      latency: finiteNonNegative(facts?.latencyMs)
        ? facts.latencyMs
        : Number.POSITIVE_INFINITY,
    });
  }
  const selected: NormalizedNode[] = [];
  const seenIngress = new Set<string>();
  const seenEgress = new Set<string>();
  while (selected.length < limit && remaining.size > 0) {
    let best: {
      node: NormalizedNode;
      ingress: string | null;
      egress: string | null;
      latency: number;
    } | null = null;
    let bestScore = -1;
    for (const candidate of remaining.values()) {
      const newIngress =
        candidate.ingress !== null && !seenIngress.has(candidate.ingress)
          ? 1
          : 0;
      const newEgress =
        candidate.egress !== null && !seenEgress.has(candidate.egress) ? 1 : 0;
      // Cross-ingress coverage has the highest weight, then new landing
      // fingerprints, then lower latency, then Provider original order.
      const score = newIngress * 2 + newEgress;
      if (
        best === null ||
        score > bestScore ||
        (score === bestScore &&
          (candidate.latency < best.latency ||
            (candidate.latency === best.latency &&
              candidate.node.sourceOrder < best.node.sourceOrder)))
      ) {
        best = candidate;
        bestScore = score;
      }
    }
    if (!best) break;
    selected.push(best.node);
    if (best.ingress !== null) seenIngress.add(best.ingress);
    if (best.egress !== null) seenEgress.add(best.egress);
    remaining.delete(best.node.id);
  }
  // Same hidden layer always keeps Provider original order.
  return selected.sort(
    (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
  );
}

function buildEdge01Plan(
  policy: Policy,
  selection: Edge01Selection,
  preservedGroups: string[],
  observations: PlannerObservations,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  frozen: boolean,
): Edge01Plan {
  const ingressIds: string[] = [];
  let unknownIngressNodes = 0;
  const egress = new Set<string>();
  let egressKnown = 0;
  for (const id of selection.immFallback) {
    const node = nodeIndex.get(id);
    if (!node) continue;
    if (node.ingressId === "unknown") unknownIngressNodes += 1;
    else if (!ingressIds.includes(node.ingressId))
      ingressIds.push(node.ingressId);
    const fingerprint =
      observations.connectivity?.[id]?.facts?.egressFingerprint;
    if (typeof fingerprint === "string" && fingerprint.length > 0) {
      egress.add(fingerprint);
      egressKnown += 1;
    }
  }
  const resolvedTiers = resolveEdge01LowTiers(policy, selection, nodeIndex);
  const tierPlans: Edge01LowTierPlan[] | undefined = resolvedTiers
    ? resolvedTiers
        .map((ids, index) => ({
          tier: index + 1,
          name: edge01LowTierGroupName(policy, index),
          count: ids.length,
        }))
        .filter((entry) => entry.count > 0)
    : undefined;
  return {
    groupNames: {
      outer: policy.managed.groups.edge01,
      auto: policy.naming.edge01.auto,
      flowerLowMultiplier: policy.naming.edge01.flowerLowMultiplier,
      immFallback: policy.naming.edge01.immFallback,
    },
    frozen,
    effectiveNodes: countUnique(
      selection.flowerLowMultiplier,
      selection.immFallback,
    ),
    counts: {
      flowerLowMultiplier: selection.flowerLowMultiplier.length,
      immFallback: selection.immFallback.length,
    },
    ...(tierPlans !== undefined ? { flowerLowMultiplierTiers: tierPlans } : {}),
    preservedGroups,
    ingressCoverage: {
      confirmedIngressIds: ingressIds,
      unknownIngressNodes,
      distinctEgressFingerprints: egress.size,
      egressFingerprintKnownNodes: egressKnown,
    },
  };
}

// ---------------------------------------------------------------------------
// Edge 02 — purely dynamic TTFB tiers (no country is preferred in code)
// ---------------------------------------------------------------------------

interface FreshEdge02 {
  selection: Edge02Selection;
  missingFlower: number;
  missingImm: number;
}

interface Edge02Evaluation {
  eligible: boolean;
  ttfbMs: number | null;
  preferredByPattern: boolean;
}

function evaluateEdge02Node(
  node: NormalizedNode,
  policy: Policy,
  observations: PlannerObservations,
  patternMatchers: readonly RegExp[],
): Edge02Evaluation {
  const obs = observations.youtube?.[node.id];
  const facts = obs?.facts;
  const preferredByPattern = patternMatchers.some((matcher) =>
    matcher.test(node.displayName),
  );
  if (!obs || obs.state !== "PASS" || !facts) {
    return { eligible: false, ttfbMs: null, preferredByPattern };
  }
  if (facts.premiumUnavailable !== true) {
    return { eligible: false, ttfbMs: null, preferredByPattern };
  }
  const region =
    typeof facts.gl === "string" ? normalizeCountryCode(facts.gl) : null;
  if (!region || !policy.edge02.adFreeRegions.includes(region)) {
    return { eligible: false, ttfbMs: null, preferredByPattern };
  }
  if (
    !finiteNonNegative(facts.ttfbMs) ||
    facts.ttfbMs > policy.edge02.maxTtfbMs
  ) {
    return { eligible: false, ttfbMs: null, preferredByPattern };
  }
  return { eligible: true, ttfbMs: facts.ttfbMs, preferredByPattern };
}

function computeFreshEdge02(
  policy: Policy,
  lists: Record<ProviderKey, NormalizedNode[]>,
  byName: Record<ProviderKey, Map<string, NormalizedNode>>,
  observations: PlannerObservations,
): FreshEdge02 {
  const allowFlower = policy.candidates.edge02.flower;
  const excludeFlower = policy.candidates.edge02.flowerExcludePatterns;
  const allowImm = policy.candidates.edge02.imm;
  let missingFlower = 0;
  let missingImm = 0;
  let flowerCandidates: NormalizedNode[];
  if (allowFlower.length > 0) {
    const selected: NormalizedNode[] = [];
    const seen = new Set<string>();
    for (const name of allowFlower) {
      const node = byName.flower.get(name);
      if (!node) {
        missingFlower += 1;
        continue;
      }
      if (
        !seen.has(node.displayName) &&
        !matchesFlowerExcludePattern(excludeFlower, node.displayName)
      ) {
        seen.add(node.displayName);
        selected.push(node);
      }
    }
    flowerCandidates = selected.sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
  } else {
    flowerCandidates = lists.flower.filter(
      (node) => !matchesFlowerExcludePattern(excludeFlower, node.displayName),
    );
  }
  const immCandidates: NormalizedNode[] = [];
  {
    const seen = new Set<string>();
    for (const name of allowImm) {
      const node = byName.imm.get(name);
      if (!node) {
        missingImm += 1;
        continue;
      }
      if (!seen.has(node.displayName)) {
        seen.add(node.displayName);
        immCandidates.push(node);
      }
    }
    immCandidates.sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
  }

  // The optional temp preference is compiled once and only consulted after
  // every admission gate has passed. With the default empty list, admission
  // and tiering are a pure function of measured TTFB and the policy whitelist.
  const matchers = policy.edge02.preferredPatterns.map((pattern) =>
    compileRe2Pattern(pattern),
  );

  const flowerPreferred: NodeId[] = [];
  const flowerBackup: NodeId[] = [];
  for (const node of flowerCandidates) {
    const evaluation = evaluateEdge02Node(node, policy, observations, matchers);
    if (!evaluation.eligible || evaluation.ttfbMs === null) continue;
    if (
      evaluation.ttfbMs <= policy.edge02.preferredTtfbMs ||
      evaluation.preferredByPattern
    ) {
      flowerPreferred.push(node.id);
    } else {
      flowerBackup.push(node.id);
    }
  }
  const immFallback: NodeId[] = [];
  for (const node of immCandidates) {
    const evaluation = evaluateEdge02Node(node, policy, observations, matchers);
    if (evaluation.eligible && evaluation.ttfbMs !== null)
      immFallback.push(node.id);
  }

  return {
    selection: { flowerPreferred, flowerBackup, immFallback },
    missingFlower,
    missingImm,
  };
}

function buildEdge02Plan(
  policy: Policy,
  selection: Edge02Selection,
  observations: PlannerObservations,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  frozen: boolean,
  degradedToEdge01: boolean,
): Edge02Plan {
  const matchers = policy.edge02.preferredPatterns.map((pattern) =>
    compileRe2Pattern(pattern),
  );
  let minTtfb: number | null = null;
  let maxTtfb: number | null = null;
  let patternMatches = 0;
  const allIds = uniqueIds(
    selection.flowerPreferred,
    selection.flowerBackup,
    selection.immFallback,
  );
  for (const id of allIds) {
    const node = nodeIndex.get(id);
    if (!node) continue;
    if (matchers.some((matcher) => matcher.test(node.displayName)))
      patternMatches += 1;
    const ttfb = observations.youtube?.[id]?.facts?.ttfbMs;
    if (finiteNonNegative(ttfb)) {
      minTtfb = minTtfb === null ? ttfb : Math.min(minTtfb, ttfb);
      maxTtfb = maxTtfb === null ? ttfb : Math.max(maxTtfb, ttfb);
    }
  }
  return {
    groupNames: {
      outer: policy.managed.groups.edge02,
      auto: policy.naming.edge02.auto,
      flowerPreferred: policy.naming.edge02.flowerPreferred,
      flowerBackup: policy.naming.edge02.flowerBackup,
      immFallback: policy.naming.edge02.immFallback,
    },
    frozen,
    effectiveNodes: allIds.length,
    preferredType: policy.edge02.preferredType,
    toleranceMs: policy.edge02.toleranceMs,
    counts: {
      flowerPreferred: selection.flowerPreferred.length,
      flowerBackup: selection.flowerBackup.length,
      immFallback: selection.immFallback.length,
    },
    thresholds: {
      preferredTtfbMs: policy.edge02.preferredTtfbMs,
      maxTtfbMs: policy.edge02.maxTtfbMs,
    },
    ttfb: { minMs: minTtfb, maxMs: maxTtfb },
    preferredPatternMatches: patternMatches,
    fallbackToEdge01: policy.edge02.fallbackToEdge01,
    degradedToEdge01,
  };
}

// ---------------------------------------------------------------------------
// Edge 03 — Flower-only country ranking + hysteresis + same-country tiers
// ---------------------------------------------------------------------------

interface PurityEvaluation {
  pure: boolean;
  country: string | null;
  egressFingerprint: string | null;
  degradedIpMeta: boolean;
  residential: boolean;
  abuserScore: number | null;
}

function evaluateAiPurity(
  node: NormalizedNode,
  policy: Policy,
  observations: PlannerObservations,
): PurityEvaluation {
  const meta = observations.ipMeta?.[node.id];
  if (!meta || meta.state !== "PASS" || !meta.facts) {
    return {
      pure: false,
      country: null,
      egressFingerprint: null,
      degradedIpMeta: false,
      residential: false,
      abuserScore: null,
    };
  }
  const facts = meta.facts;
  const country =
    typeof facts.country === "string"
      ? normalizeCountryCode(facts.country)
      : null;
  // The probe marks fallback-source evidence explicitly. Missing optional
  // hosting/risk score is never a negative signal (v4: do not paralyze on
  // primary-source failure); the optional hard thresholds simply do not apply.
  const degraded = facts.degraded === true;
  const egressFingerprint =
    typeof facts.egressFingerprint === "string" &&
    facts.egressFingerprint.length > 0
      ? facts.egressFingerprint
      : null;
  const residential = facts.hosting === false;
  const abuserScore =
    !degraded && finiteNonNegative(facts.abuserScore)
      ? facts.abuserScore
      : null;
  const base = {
    country,
    egressFingerprint,
    degradedIpMeta: degraded,
    residential,
    abuserScore,
  };
  if (!country) return { ...base, pure: false };
  if (policy.edge03.excludedRegions.includes(country)) {
    return { ...base, pure: false };
  }
  if (policy.edge03.rejectHosting && facts.hosting === true) {
    return { ...base, pure: false };
  }
  if (
    policy.edge03.maxAbuserScore !== null &&
    typeof facts.abuserScore === "number" &&
    facts.abuserScore > policy.edge03.maxAbuserScore
  ) {
    return { ...base, pure: false };
  }
  if (observations.google?.[node.id]?.state !== "PASS") {
    return { ...base, pure: false };
  }
  if (observations.gemini?.[node.id]?.state !== "PASS") {
    return { ...base, pure: false };
  }
  if (
    policy.probes.chatgpt.enabled &&
    observations.chatgpt?.[node.id]?.state !== "PASS"
  ) {
    return { ...base, pure: false };
  }
  return { ...base, pure: true };
}

interface CountryStat {
  country: string;
  flowerNodes: NormalizedNode[];
  egress: Set<string>;
  egressUnknown: number;
  residentialFlower: number;
  abuserScoreSum: number;
  abuserScoreCount: number;
}

interface FreshEdge03 {
  selection: Edge03Selection;
  ranking: CountryRankingEntry[];
  hysteresis: HysteresisSummary;
  degradedIpMeta: number;
  missingFlower: number;
  missingImm: number;
}

function computeFreshEdge03(
  policy: Policy,
  lists: Record<ProviderKey, NormalizedNode[]>,
  byName: Record<ProviderKey, Map<string, NormalizedNode>>,
  observations: PlannerObservations,
  lastVerified: LastVerifiedState | null,
): FreshEdge03 {
  const allowFlower = policy.candidates.edge03.flower;
  const excludeFlower = policy.candidates.edge03.flowerExcludePatterns;
  let missingFlower = 0;
  let flowerCandidates: NormalizedNode[];
  if (allowFlower.length > 0) {
    const selected: NormalizedNode[] = [];
    const seen = new Set<string>();
    for (const name of allowFlower) {
      const node = byName.flower.get(name);
      if (!node) {
        missingFlower += 1;
        continue;
      }
      if (
        !seen.has(node.displayName) &&
        !matchesFlowerExcludePattern(excludeFlower, node.displayName)
      ) {
        seen.add(node.displayName);
        selected.push(node);
      }
    }
    flowerCandidates = selected.sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
  } else {
    flowerCandidates = lists.flower.filter(
      (node) => !matchesFlowerExcludePattern(excludeFlower, node.displayName),
    );
  }

  let missingImm = 0;
  const immCandidates: NormalizedNode[] = [];
  {
    const seen = new Set<string>();
    for (const names of Object.values(policy.candidates.edge03.immByCountry)) {
      for (const name of names) {
        const node = byName.imm.get(name);
        if (!node) {
          missingImm += 1;
          continue;
        }
        if (!seen.has(node.displayName)) {
          seen.add(node.displayName);
          immCandidates.push(node);
        }
      }
    }
    immCandidates.sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
  }

  // Purity is evaluated for every node once; only allowlisted nodes can enter
  // a tier. A complete, positive purity pipeline is required for "高纯净".
  const purity = new Map<NodeId, PurityEvaluation>();
  for (const node of flowerCandidates) {
    purity.set(node.id, evaluateAiPurity(node, policy, observations));
  }
  for (const node of immCandidates) {
    purity.set(node.id, evaluateAiPurity(node, policy, observations));
  }

  let degradedIpMeta = 0;
  for (const evaluated of purity.values()) {
    if (evaluated.degradedIpMeta) degradedIpMeta += 1;
  }

  // Ranking deliberately counts ONLY high-purity Flower nodes. IMM candidates
  // (which are probed in a targeted stage B) must not distort country order.
  const statByCountry = new Map<string, CountryStat>();
  for (const node of flowerCandidates) {
    const evaluated = purity.get(node.id);
    if (!evaluated?.pure || !evaluated.country) continue;
    let stat = statByCountry.get(evaluated.country);
    if (!stat) {
      stat = {
        country: evaluated.country,
        flowerNodes: [],
        egress: new Set<string>(),
        egressUnknown: 0,
        residentialFlower: 0,
        abuserScoreSum: 0,
        abuserScoreCount: 0,
      };
      statByCountry.set(evaluated.country, stat);
    }
    stat.flowerNodes.push(node);
    if (evaluated.egressFingerprint)
      stat.egress.add(evaluated.egressFingerprint);
    else stat.egressUnknown += 1;
    if (evaluated.residential) stat.residentialFlower += 1;
    if (evaluated.abuserScore !== null) {
      stat.abuserScoreSum += evaluated.abuserScore;
      stat.abuserScoreCount += 1;
    }
  }
  for (const stat of statByCountry.values()) {
    stat.flowerNodes.sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
  }

  const ranking: CountryRankingEntry[] = [...statByCountry.values()]
    .map((stat) => ({
      country: stat.country,
      flowerHealthy: stat.flowerNodes.length,
      distinctFlowerEgress: stat.egress.size,
      residentialFlower: stat.residentialFlower,
      avgAbuserScore:
        stat.abuserScoreCount > 0
          ? stat.abuserScoreSum / stat.abuserScoreCount
          : null,
      egressUnknown: stat.egressUnknown,
    }))
    .sort(
      (a, b) =>
        b.flowerHealthy - a.flowerHealthy ||
        b.distinctFlowerEgress - a.distinctFlowerEgress ||
        b.residentialFlower - a.residentialFlower ||
        compareNullableNumberAsc(a.avgAbuserScore, b.avgAbuserScore) ||
        asciiCompare(a.country, b.country),
    );

  const previousPrimary =
    typeof lastVerified?.selections?.edge03?.primaryCountry === "string"
      ? normalizeCountryCode(lastVerified.selections.edge03.primaryCountry)
      : null;
  const previous = previousPrimary;

  const decision = decidePrimary(previous, ranking, statByCountry, policy);
  const primary = decision.selectedPrimary;
  const order = primary
    ? [
        primary,
        ...ranking.map((entry) => entry.country).filter((c) => c !== primary),
      ]
    : [];
  const tierCountries = order.slice(0, policy.edge03.maxTiers);

  const tiers: Edge03TierSelection[] = [];
  for (const [index, country] of tierCountries.entries()) {
    const stat = statByCountry.get(country);
    if (!stat) continue;
    const lowNodes: NormalizedNode[] = [];
    const regularNodes: NormalizedNode[] = [];
    for (const node of stat.flowerNodes) {
      if (policy.candidates.flowerLowMultiplier.includes(node.displayName)) {
        lowNodes.push(node);
      } else {
        regularNodes.push(node);
      }
    }
    const cappedRegular =
      policy.edge03.maxRegularPerCountry !== null &&
      regularNodes.length > policy.edge03.maxRegularPerCountry
        ? selectDiverseEdge03Nodes(
            regularNodes,
            purity,
            observations,
            policy.edge03.maxRegularPerCountry,
            false,
          )
        : regularNodes;
    const immNodes: NormalizedNode[] = [];
    const allowedNames = policy.candidates.edge03.immByCountry[country] ?? [];
    for (const name of allowedNames) {
      const node = byName.imm.get(name);
      if (!node) continue;
      const evaluated = purity.get(node.id);
      if (!evaluated?.pure || evaluated.country !== country) continue;
      if (!immNodes.some((existing) => existing.id === node.id))
        immNodes.push(node);
    }
    immNodes.sort(
      (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
    );
    const cappedImm =
      policy.edge03.maxImmPerCountry !== null &&
      immNodes.length > policy.edge03.maxImmPerCountry
        ? selectDiverseEdge03Nodes(
            immNodes,
            purity,
            observations,
            policy.edge03.maxImmPerCountry,
            true,
          )
        : immNodes;
    tiers.push({
      tier: index + 1,
      country,
      flowerLowMultiplier: lowNodes.map((node) => node.id),
      flowerRegular: cappedRegular.map((node) => node.id),
      immFallback: cappedImm.map((node) => node.id),
    });
  }

  return {
    selection: { primaryCountry: primary, tiers },
    ranking,
    hysteresis: decision.summary,
    degradedIpMeta,
    missingFlower,
    missingImm,
  };
}

function selectDiverseEdge03Nodes(
  eligible: readonly NormalizedNode[],
  purity: ReadonlyMap<NodeId, PurityEvaluation>,
  observations: PlannerObservations,
  limit: number,
  preferIngressDiversity: boolean,
): NormalizedNode[] {
  const remaining = new Map<
    NodeId,
    {
      node: NormalizedNode;
      egress: string | null;
      ingress: string | null;
      latency: number;
    }
  >();
  for (const node of eligible) {
    const evaluated = purity.get(node.id);
    const connLatency = observations.connectivity?.[node.id]?.facts?.latencyMs;
    remaining.set(node.id, {
      node,
      egress: evaluated?.egressFingerprint ?? null,
      ingress: node.ingressId === "unknown" ? null : node.ingressId,
      latency: finiteNonNegative(connLatency)
        ? connLatency
        : Number.POSITIVE_INFINITY,
    });
  }
  const selected: NormalizedNode[] = [];
  const seenEgress = new Set<string>();
  const seenIngress = new Set<string>();
  while (selected.length < limit && remaining.size > 0) {
    let best: {
      node: NormalizedNode;
      egress: string | null;
      ingress: string | null;
      latency: number;
    } | null = null;
    let bestScore = -1;
    for (const candidate of remaining.values()) {
      const newEgress =
        candidate.egress !== null && !seenEgress.has(candidate.egress) ? 1 : 0;
      const newIngress =
        preferIngressDiversity &&
        candidate.ingress !== null &&
        !seenIngress.has(candidate.ingress)
          ? 1
          : 0;
      const score = newEgress * 2 + newIngress;
      if (
        best === null ||
        score > bestScore ||
        (score === bestScore &&
          (candidate.latency < best.latency ||
            (candidate.latency === best.latency &&
              (candidate.node.sourceOrder < best.node.sourceOrder ||
                (candidate.node.sourceOrder === best.node.sourceOrder &&
                  asciiCompare(candidate.node.id, best.node.id) < 0)))))
      ) {
        best = candidate;
        bestScore = score;
      }
    }
    if (!best) break;
    selected.push(best.node);
    if (best.egress !== null) seenEgress.add(best.egress);
    if (best.ingress !== null) seenIngress.add(best.ingress);
    remaining.delete(best.node.id);
  }
  return selected.sort(
    (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
  );
}

interface PrimaryDecision {
  selectedPrimary: string | null;
  summary: HysteresisSummary;
}

function decidePrimary(
  previous: string | null,
  ranking: readonly CountryRankingEntry[],
  stats: ReadonlyMap<string, CountryStat>,
  policy: Policy,
): PrimaryDecision {
  const top = ranking[0]?.country ?? null;
  const makeSummary = (
    selectedPrimary: string | null,
    keptPrevious: boolean,
    reason: HysteresisReason,
    challenger: string | null,
    nodeLead: number | null,
    egressLead: number | null,
  ): HysteresisSummary => ({
    previousPrimary: previous,
    selectedPrimary,
    keptPrevious,
    reason,
    challenger,
    nodeLead,
    egressLead,
  });

  if (!previous) {
    return {
      selectedPrimary: top,
      summary: makeSummary(top, false, "no-previous", null, null, null),
    };
  }
  const incumbent = stats.get(previous);
  if (!incumbent) {
    return {
      selectedPrimary: top,
      summary: makeSummary(top, false, "previous-not-ranked", top, null, null),
    };
  }
  // A challenger must rank strictly before the incumbent in the Flower-only
  // ranking. Only the top-ranked country can satisfy that (and only when the
  // incumbent is not already first). A lower-ranked country with a large
  // egress-count lead must never displace a higher-ranked incumbent.
  const topOther = top !== null && top !== previous ? top : null;
  const challengerStat = topOther ? stats.get(topOther) : undefined;
  const nodeLead = challengerStat
    ? challengerStat.flowerNodes.length - incumbent.flowerNodes.length
    : null;
  const egressLead = challengerStat
    ? challengerStat.egress.size - incumbent.egress.size
    : null;

  if (incumbent.flowerNodes.length < policy.edge03.minHealthyDepth) {
    return {
      selectedPrimary: top,
      summary: makeSummary(
        top,
        top === previous,
        "previous-below-min-depth",
        topOther,
        nodeLead,
        egressLead,
      ),
    };
  }
  if (
    topOther &&
    ((nodeLead ?? 0) >= policy.edge03.leadNodes ||
      ((nodeLead ?? -1) >= 0 &&
        (egressLead ?? 0) >= policy.edge03.leadEgressDomains))
  ) {
    return {
      selectedPrimary: topOther,
      summary: makeSummary(
        topOther,
        false,
        "challenger-significant-lead",
        topOther,
        nodeLead,
        egressLead,
      ),
    };
  }
  return {
    selectedPrimary: previous,
    summary: makeSummary(
      previous,
      true,
      "previous-kept",
      topOther,
      nodeLead,
      egressLead,
    ),
  };
}

/** Ascending numeric comparison with "no valid score" last. */
function compareNullableNumberAsc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function buildEdge03Plan(
  policy: Policy,
  selection: Edge03Selection,
  fresh: FreshEdge03,
  frozen: boolean,
  degradedToEdge01: boolean,
): Edge03Plan {
  const hysteresis: HysteresisSummary = frozen
    ? {
        previousPrimary: fresh.hysteresis.previousPrimary,
        selectedPrimary: selection.primaryCountry,
        keptPrevious:
          selection.primaryCountry !== null &&
          selection.primaryCountry === fresh.hysteresis.previousPrimary,
        reason: "frozen",
        challenger: null,
        nodeLead: null,
        egressLead: null,
      }
    : fresh.hysteresis;
  const tiers: Edge03TierPlan[] = selection.tiers.map((tier) => ({
    tier: tier.tier,
    country: tier.country,
    groupName: edge03CountryGroupName(policy, tier.tier, tier.country),
    childGroupNames: {
      flowerLowMultiplier: edge03TierChildName(
        policy,
        tier.tier,
        tier.country,
        policy.naming.edge03.flowerLowMultiplierSuffix,
      ),
      flowerRegular: edge03TierChildName(
        policy,
        tier.tier,
        tier.country,
        policy.naming.edge03.flowerRegularSuffix,
      ),
      immFallback: edge03TierChildName(
        policy,
        tier.tier,
        tier.country,
        policy.naming.edge03.immFallbackSuffix,
      ),
    },
    counts: {
      flowerLowMultiplier: tier.flowerLowMultiplier.length,
      flowerRegular: tier.flowerRegular.length,
      immFallback: tier.immFallback.length,
      total: countUnique(
        tier.flowerLowMultiplier,
        tier.flowerRegular,
        tier.immFallback,
      ),
    },
  }));
  return {
    groupNames: {
      outer: policy.managed.groups.edge03,
      auto: policy.naming.edge03.auto,
    },
    frozen,
    effectiveNodes: countUnique(
      ...selection.tiers.flatMap((tier) => [
        tier.flowerLowMultiplier,
        tier.flowerRegular,
        tier.immFallback,
      ]),
    ),
    ranking: fresh.ranking,
    hysteresis,
    tiers,
    degradedIpMeta: fresh.degradedIpMeta,
    fallbackToEdge01: policy.edge03.fallbackToEdge01,
    degradedToEdge01,
    thresholds: {
      minHealthyDepth: policy.edge03.minHealthyDepth,
      leadNodes: policy.edge03.leadNodes,
      leadEgressDomains: policy.edge03.leadEgressDomains,
    },
  };
}

// ---------------------------------------------------------------------------
// last-verified reuse (freeze path) — only membership is filtered, never re-probed
// ---------------------------------------------------------------------------

function filterExisting(
  ids: readonly NodeId[] | undefined,
  provider: ProviderKey,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): { kept: NodeId[]; missing: number } {
  const kept: NodeId[] = [];
  let missing = 0;
  for (const id of ids ?? []) {
    const node = typeof id === "string" ? nodeIndex.get(id) : undefined;
    if (!node || node.provider !== provider) missing += 1;
    else kept.push(node.id);
  }
  return { kept, missing };
}

function resolvePreservedImmFallback(
  priorIds: readonly NodeId[] | undefined,
  allowlistNames: readonly string[],
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  immByName: ReadonlyMap<string, NormalizedNode>,
  cap: number | null,
): NodeId[] {
  const fromPrior = uniqueIds(filterExisting(priorIds, "imm", nodeIndex).kept);
  const chosenNodes: NormalizedNode[] = [];
  if (fromPrior.length > 0) {
    for (const id of fromPrior) {
      const node = nodeIndex.get(id);
      if (node) chosenNodes.push(node);
    }
  } else {
    const seen = new Set<NodeId>();
    for (const name of allowlistNames) {
      const node = immByName.get(name);
      if (!node || seen.has(node.id)) continue;
      seen.add(node.id);
      chosenNodes.push(node);
    }
  }
  chosenNodes.sort(
    (a, b) => a.sourceOrder - b.sourceOrder || asciiCompare(a.id, b.id),
  );
  const sliced =
    cap !== null && cap >= 0 ? chosenNodes.slice(0, cap) : chosenNodes;
  return sliced.map((node) => node.id);
}

function reuseEdge01(
  prior: Edge01Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  policy: Policy,
): { selection: Edge01Selection; missing: number } {
  const imm = filterExisting(prior.immFallback, "imm", nodeIndex);
  let missingFlower = 0;
  let keptFlat: NodeId[];
  let keptTiers: NodeId[][] | undefined;
  if (Array.isArray(prior.flowerLowMultiplierTiers)) {
    const tiers: NodeId[][] = [];
    for (const tier of prior.flowerLowMultiplierTiers) {
      const filtered = filterExisting(tier, "flower", nodeIndex);
      missingFlower += filtered.missing;
      tiers.push(filtered.kept);
    }
    keptTiers = tiers;
    keptFlat = uniqueIds(...tiers);
  } else {
    const flower = filterExisting(
      prior.flowerLowMultiplier,
      "flower",
      nodeIndex,
    );
    missingFlower = flower.missing;
    keptFlat = flower.kept;
  }

  if (policy.edge01.flowerLowMultiplierTiers.length > 0) {
    const availableByName = new Map<string, NodeId>();
    for (const id of keptFlat) {
      const node = nodeIndex.get(id);
      if (node && !availableByName.has(node.displayName)) {
        availableByName.set(node.displayName, node.id);
      }
    }
    const reorderedTiers = policy.edge01.flowerLowMultiplierTiers.map(
      (tierNames) => {
        const tierIds: NodeId[] = [];
        for (const name of tierNames) {
          const id = availableByName.get(name);
          if (id) tierIds.push(id);
        }
        return tierIds;
      },
    );
    return {
      selection: {
        flowerLowMultiplier: uniqueIds(...reorderedTiers),
        flowerLowMultiplierTiers: reorderedTiers,
        immFallback: imm.kept,
      },
      missing: missingFlower + imm.missing,
    };
  }

  return {
    selection: {
      flowerLowMultiplier: keptFlat,
      ...(keptTiers !== undefined
        ? { flowerLowMultiplierTiers: keptTiers }
        : {}),
      immFallback: imm.kept,
    },
    missing: missingFlower + imm.missing,
  };
}

function reuseEdge02(
  prior: Edge02Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): { selection: Edge02Selection; missing: number } {
  const pref = filterExisting(prior.flowerPreferred, "flower", nodeIndex);
  const backup = filterExisting(prior.flowerBackup, "flower", nodeIndex);
  const imm = filterExisting(prior.immFallback, "imm", nodeIndex);
  return {
    selection: {
      flowerPreferred: pref.kept,
      flowerBackup: backup.kept,
      immFallback: imm.kept,
    },
    missing: pref.missing + backup.missing + imm.missing,
  };
}

function reuseEdge03(
  prior: Edge03Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): { selection: Edge03Selection; missing: number } {
  let missing = 0;
  const tiers: Edge03TierSelection[] = [];
  for (const oldTier of prior.tiers ?? []) {
    const country = normalizeCountryCode(oldTier.country);
    if (!country) {
      missing +=
        (oldTier.flowerLowMultiplier?.length ?? 0) +
        (oldTier.flowerRegular?.length ?? 0) +
        (oldTier.immFallback?.length ?? 0);
      continue;
    }
    const low = filterExisting(
      oldTier.flowerLowMultiplier,
      "flower",
      nodeIndex,
    );
    const regular = filterExisting(oldTier.flowerRegular, "flower", nodeIndex);
    const imm = filterExisting(oldTier.immFallback, "imm", nodeIndex);
    missing += low.missing + regular.missing + imm.missing;
    const total = low.kept.length + regular.kept.length + imm.kept.length;
    if (total === 0) continue;
    tiers.push({
      tier: tiers.length + 1,
      country,
      flowerLowMultiplier: low.kept,
      flowerRegular: regular.kept,
      immFallback: imm.kept,
    });
  }
  return {
    selection: {
      primaryCountry: tiers[0]?.country ?? null,
      tiers,
    },
    missing,
  };
}

function emptyEdge01Selection(): Edge01Selection {
  return { flowerLowMultiplier: [], immFallback: [] };
}
function emptyEdge02Selection(): Edge02Selection {
  return { flowerPreferred: [], flowerBackup: [], immFallback: [] };
}
function emptyEdge03Selection(): Edge03Selection {
  return { primaryCountry: null, tiers: [] };
}

// ---------------------------------------------------------------------------
// Inventory and group construction
// ---------------------------------------------------------------------------

function buildInventory(
  policy: Policy,
  lists: Record<ProviderKey, NormalizedNode[]>,
): PlanInventory {
  const providers = {} as Record<ProviderKey, ProviderInventorySummary>;
  for (const provider of policy.providers.order) {
    const ingressCounts: Record<string, number> = {};
    let unknownIngress = 0;
    for (const node of lists[provider]) {
      if (node.ingressId === "unknown") unknownIngress += 1;
      else
        ingressCounts[node.ingressId] =
          (ingressCounts[node.ingressId] ?? 0) + 1;
    }
    providers[provider] = {
      total: lists[provider].length,
      ingressCounts,
      unknownIngress,
    };
  }
  return { total: lists.flower.length + lists.imm.length, providers };
}

function providerName(policy: Policy, provider: ProviderKey): string {
  return policy.providers[provider].name;
}

function filterForIds(
  ids: readonly NodeId[],
  provider: ProviderKey,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): string {
  const names: string[] = [];
  for (const id of ids) {
    const node = nodeIndex.get(id);
    if (!node || node.provider !== provider) {
      throw new Error(`选择中存在不属于 ${provider} 的节点：${id}`);
    }
    names.push(node.displayName);
  }
  return nodeFilterRegex(names);
}

function orderedFilterForIds(
  ids: readonly NodeId[],
  provider: ProviderKey,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): string {
  const names: string[] = [];
  for (const id of ids) {
    const node = nodeIndex.get(id);
    if (!node || node.provider !== provider) {
      throw new Error(`选择中存在不属于 ${provider} 的节点：${id}`);
    }
    names.push(node.displayName);
  }
  return orderedNodeFilterRegex(names);
}

function withHealth(
  policy: Policy,
  base: Omit<ManagedGroupSpec, "url" | "interval" | "timeout" | "lazy">,
): ManagedGroupSpec {
  const group: ManagedGroupSpec = {
    name: base.name,
    type: base.type,
  };
  if (base.hidden) group.hidden = true;
  if (base.proxies) group.proxies = [...base.proxies];
  if (base.use) group.use = [...base.use];
  if (base.filter !== undefined) group.filter = base.filter;
  if (base.tolerance !== undefined) group.tolerance = base.tolerance;
  group.url = policy.healthCheck.url;
  group.interval = policy.healthCheck.intervalSeconds;
  group.timeout = policy.healthCheck.timeoutMs;
  group.lazy = policy.healthCheck.lazy;
  return group;
}

function selectGroup(
  name: string,
  proxies: readonly string[],
  use: readonly string[] = [],
): ManagedGroupSpec {
  const group: ManagedGroupSpec = { name, type: "select" };
  if (proxies.length > 0) group.proxies = [...proxies];
  if (use.length > 0) group.use = [...use];
  return group;
}

function providerUseOrder(policy: Policy): string[] {
  return policy.providers.order.map(
    (provider) => policy.providers[provider].name,
  );
}

export function edge01LowTierGroupName(
  policy: Policy,
  tierIndex: number,
): string {
  const custom = policy.naming.edge01.flowerLowMultiplierTierNames[tierIndex];
  if (custom) return custom;
  const base = policy.naming.edge01.flowerLowMultiplier;
  if (tierIndex === 0) return `${base} · 优选`;
  if (tierIndex === 1) return `${base} · 备选`;
  return `${base} · 梯队 ${tierIndex + 1}`;
}

function resolveEdge01LowTiers(
  policy: Policy,
  selection: Edge01Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): NodeId[][] | null {
  if (policy.edge01.flowerLowMultiplierTiers.length === 0) {
    return selection.flowerLowMultiplierTiers ?? null;
  }
  const availableByName = new Map<string, NodeId>();
  const pool = selection.flowerLowMultiplierTiers
    ? uniqueIds(
        ...selection.flowerLowMultiplierTiers,
        selection.flowerLowMultiplier,
      )
    : selection.flowerLowMultiplier;
  for (const id of pool) {
    const node = nodeIndex.get(id);
    if (node && !availableByName.has(node.displayName)) {
      availableByName.set(node.displayName, node.id);
    }
  }
  return policy.edge01.flowerLowMultiplierTiers.map((tierNames) => {
    const tierIds: NodeId[] = [];
    for (const name of tierNames) {
      const id = availableByName.get(name);
      if (id) tierIds.push(id);
    }
    return tierIds;
  });
}

function edge03Prefix(policy: Policy): string {
  if (policy.naming.edge03.includeIcon) {
    const icon = extractManagedGroupIcon(
      policy.naming.edge03.auto,
      EDGE_PREFIX.edge03,
    );
    if (icon) return `${icon} ${EDGE_PREFIX.edge03}`;
  }
  return EDGE_PREFIX.edge03;
}

function edge03CountryGroupName(
  policy: Policy,
  tier: number,
  country: string,
): string {
  const label = formatCountryLabel(
    country,
    policy.naming.edge03.countryLabelStyle,
  );
  if (policy.naming.edge03.includeTierNumber) {
    const prefix = edge03Prefix(policy);
    return `${prefix} · T${tier} · ${label}`;
  }
  if (policy.naming.edge03.includeAutoInCountryName) {
    return `${policy.naming.edge03.auto} · ${label}`;
  }
  const prefix = edge03Prefix(policy);
  return `${prefix} · ${label}`;
}

function edge03TierChildName(
  policy: Policy,
  tier: number,
  country: string,
  suffix: string,
): string {
  const prefix = edge03Prefix(policy);
  if (policy.naming.edge03.includeTierNumber) {
    return `${prefix} · T${tier} · ${suffix}`;
  }
  const label = formatCountryLabel(
    country,
    policy.naming.edge03.countryLabelStyle,
  );
  return `${prefix} · ${label} · ${suffix}`;
}

function orderedFilterForMixedIds(
  ids: readonly NodeId[],
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): string {
  const names: string[] = [];
  for (const id of ids) {
    const node = nodeIndex.get(id);
    if (!node) {
      throw new Error(`选择中存在未知节点：${id}`);
    }
    names.push(node.displayName);
  }
  return orderedNodeFilterRegex(names);
}

function providersForIds(
  ids: readonly NodeId[],
  policy: Policy,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): string[] {
  const present = new Set<ProviderKey>();
  for (const id of ids) {
    const node = nodeIndex.get(id);
    if (!node) {
      throw new Error(`选择中存在未知节点：${id}`);
    }
    present.add(node.provider);
  }
  return policy.providers.order
    .filter((provider) => present.has(provider))
    .map((provider) => providerName(policy, provider));
}

function udpPrefix(policy: Policy): string {
  if (policy.udp.includeIcon) {
    const icon = extractManagedGroupIcon(policy.udp.auto, UDP_PREFIX);
    if (icon) return `${icon} ${UDP_PREFIX}`;
  }
  return UDP_PREFIX;
}

export function udpCountryGroupName(policy: Policy, country: string): string {
  const prefix = udpPrefix(policy);
  const label = formatCountryLabel(country, policy.udp.countryLabelStyle);
  return `${prefix} · ${label}`;
}

interface ResolvedUdpTier {
  tier: number;
  country: string;
  groupName: string;
  immIds: NodeId[];
}

interface UdpResolution {
  plan: UdpPlan;
  tiers: ResolvedUdpTier[];
  hasEdge01ImmFallback: boolean;
  /** When Edge 01 IMM contains a mix of UDP-verified and non-UDP nodes, place UDP-verified ones first. */
  reorderedEdge01Imm: NodeId[] | null;
  alerts: PlanAlert[];
}

function isUdpEligibleNode(
  id: NodeId,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  udpObservations: Readonly<Record<string, ProbeObservation<UdpFacts>>> | undefined,
  udpProbeTripped: boolean,
): boolean {
  const node = nodeIndex.get(id);
  if (!node) return false;
  // Layer 1 (offline): explicit udp: false in provider config is never UDP-eligible.
  if (node.udp === false) return false;
  // Layer 2 (live STUN probe): when not tripped and an observation exists, require PASS.
  if (!udpProbeTripped && udpObservations) {
    const obs = udpObservations[id];
    if (obs && obs.state !== "SKIPPED") {
      return obs.state === "PASS";
    }
  }
  return true;
}

function resolveUdpSelections(
  policy: Policy,
  edge01Selection: Edge01Selection,
  edge03Selection: Edge03Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  udpObservations: Readonly<Record<string, ProbeObservation<UdpFacts>>> | undefined,
  udpProbeTripped: boolean,
): UdpResolution {
  const alerts: PlanAlert[] = [];
  const resolvedTiers: ResolvedUdpTier[] = [];
  for (const tier of edge03Selection.tiers) {
    if (tier.immFallback.length === 0) continue;
    const eligible = tier.immFallback.filter((id) =>
      isUdpEligibleNode(id, nodeIndex, udpObservations, udpProbeTripped),
    );
    if (eligible.length === 0) {
      alerts.push({
        code: "UDP_COUNTRY_NO_ELIGIBLE_NODES",
        severity: "warning",
        message: `UDP 代理国家组 ${tier.country} 的 ${tier.immFallback.length} 个 IMM 候选均未通过 UDP 校验（配置未开 udp 或 STUN 探测未通过），已跳过该国家组。`,
      });
      continue;
    }
    if (eligible.length < tier.immFallback.length) {
      alerts.push({
        code: "UDP_COUNTRY_PARTIAL_FILTERED",
        severity: "info",
        message: `UDP 代理国家组 ${tier.country} 已剔除 ${tier.immFallback.length - eligible.length} 个未通过 UDP 校验的 IMM 节点，保留 ${eligible.length} 个。`,
      });
    }
    resolvedTiers.push({
      tier: tier.tier,
      country: tier.country,
      groupName: udpCountryGroupName(policy, tier.country),
      immIds: eligible,
    });
  }

  const e01ImmEligible = edge01Selection.immFallback.filter((id) =>
    isUdpEligibleNode(id, nodeIndex, udpObservations, udpProbeTripped),
  );
  const e01ImmExcluded = edge01Selection.immFallback.filter(
    (id) => !e01ImmEligible.includes(id),
  );
  let reorderedEdge01Imm: NodeId[] | null = null;
  if (
    policy.udp.fallbackToEdge01Imm &&
    e01ImmEligible.length > 0 &&
    e01ImmExcluded.length > 0
  ) {
    reorderedEdge01Imm = [...e01ImmEligible, ...e01ImmExcluded];
    alerts.push({
      code: "UDP_E01_IMM_PARTIAL_FAIL",
      severity: "warning",
      message: `${policy.naming.edge01.immFallback} 中有 ${e01ImmExcluded.length} 个节点未通过 UDP 校验，已将通过 UDP 校验的 ${e01ImmEligible.length} 个节点自动前置。`,
      edge: "edge01",
    });
  } else if (
    policy.udp.fallbackToEdge01Imm &&
    edge01Selection.immFallback.length > 0 &&
    e01ImmEligible.length === 0
  ) {
    alerts.push({
      code: "UDP_E01_IMM_ALL_INELIGIBLE",
      severity: "warning",
      message: `${policy.naming.edge01.immFallback} 中所有节点均未通过 UDP 校验，UDP 代理不再挂载该兜底组。`,
      edge: "edge01",
    });
  }

  const hasEdge01ImmFallback =
    policy.udp.fallbackToEdge01Imm && e01ImmEligible.length > 0;
  const effectiveIds = uniqueIds(
    ...resolvedTiers.map((tier) => tier.immIds),
    ...(hasEdge01ImmFallback ? [e01ImmEligible] : []),
  );
  if (effectiveIds.length === 0) {
    alerts.push({
      code: "UDP_NO_VERIFIED_NODES",
      severity: "warning",
      message: `UDP 代理未筛选出已验证支持 UDP 的节点，外层组将仅保留 Provider/直连选项。`,
    });
  }
  const plan: UdpPlan = {
    groupNames: {
      outer: policy.udp.outerGroup,
      auto: policy.udp.auto,
    },
    effectiveNodes: effectiveIds.length,
    tiers: resolvedTiers.map((tier) => ({
      tier: tier.tier,
      country: tier.country,
      groupName: tier.groupName,
      count: tier.immIds.length,
    })),
    fallbackToEdge01Imm: hasEdge01ImmFallback,
  };
  return {
    plan,
    tiers: resolvedTiers,
    hasEdge01ImmFallback,
    reorderedEdge01Imm,
    alerts,
  };
}

function buildManagedGroups(
  policy: Policy,
  selections: PlannerSelections,
  preservedEdge01Groups: readonly string[],
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  attachEdge01FallbackToEdge02: boolean,
  attachEdge01FallbackToEdge03: boolean,
  udpResolution: UdpResolution | null,
): ManagedGroupSpec[] {
  return [
    ...buildEdge01Groups(
      policy,
      selections.edge01,
      preservedEdge01Groups,
      nodeIndex,
      udpResolution?.reorderedEdge01Imm !== null &&
        udpResolution?.reorderedEdge01Imm !== undefined,
    ),
    ...buildEdge02Groups(
      policy,
      selections.edge02,
      nodeIndex,
      attachEdge01FallbackToEdge02,
    ),
    ...buildEdge03Groups(
      policy,
      selections.edge03,
      nodeIndex,
      attachEdge01FallbackToEdge03,
    ),
    ...(policy.udp.enabled && udpResolution
      ? buildUdpGroups(policy, udpResolution, nodeIndex)
      : []),
  ];
}

function buildEdge01Groups(
  policy: Policy,
  selection: Edge01Selection,
  preservedGroups: readonly string[],
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  preserveImmOrder = false,
): ManagedGroupSpec[] {
  const names = policy.naming.edge01;
  const preserved = preservedGroups.filter(
    (name) => name !== names.auto && !isManagedHiddenGroupName(name, "edge01"),
  );
  const resolvedTiers = resolveEdge01LowTiers(policy, selection, nodeIndex);

  if (policy.edge01.flattenAuto) {
    const orderedFlowerIds =
      resolvedTiers !== null
        ? uniqueIds(...resolvedTiers)
        : selection.flowerLowMultiplier;
    const combinedIds = uniqueIds(orderedFlowerIds, selection.immFallback);
    const autoGroups: ManagedGroupSpec[] = [];
    const leafGroups: ManagedGroupSpec[] = [];
    if (combinedIds.length > 0) {
      autoGroups.push(
        withHealth(policy, {
          name: names.auto,
          type: "fallback",
          hidden: true,
          use: providersForIds(combinedIds, policy, nodeIndex),
          filter: orderedFilterForMixedIds(combinedIds, nodeIndex),
        }),
      );
    }
    if (selection.immFallback.length > 0) {
      leafGroups.push(
        withHealth(policy, {
          name: names.immFallback,
          type: "fallback",
          hidden: true,
          use: [providerName(policy, "imm")],
          filter: preserveImmOrder
            ? orderedFilterForIds(selection.immFallback, "imm", nodeIndex)
            : filterForIds(selection.immFallback, "imm", nodeIndex),
        }),
      );
    }
    const outerProxies = [
      ...(combinedIds.length > 0 ? [names.auto] : []),
      ...(selection.immFallback.length > 0 ? [names.immFallback] : []),
      ...preserved,
    ];
    return [
      selectGroup(
        policy.managed.groups.edge01,
        outerProxies,
        providerUseOrder(policy),
      ),
      ...autoGroups,
      ...leafGroups,
    ];
  }

  const leafGroups: ManagedGroupSpec[] = [];
  const autoChildren: string[] = [];
  if (resolvedTiers !== null) {
    for (const [tierIndex, ids] of resolvedTiers.entries()) {
      if (ids.length === 0) continue;
      const tierName = edge01LowTierGroupName(policy, tierIndex);
      autoChildren.push(tierName);
      leafGroups.push(
        withHealth(policy, {
          name: tierName,
          type: "fallback",
          hidden: true,
          use: [providerName(policy, "flower")],
          filter: orderedFilterForIds(ids, "flower", nodeIndex),
        }),
      );
    }
  } else if (selection.flowerLowMultiplier.length > 0) {
    autoChildren.push(names.flowerLowMultiplier);
    leafGroups.push(
      withHealth(policy, {
        name: names.flowerLowMultiplier,
        type: "fallback",
        hidden: true,
        use: [providerName(policy, "flower")],
        filter: filterForIds(
          selection.flowerLowMultiplier,
          "flower",
          nodeIndex,
        ),
      }),
    );
  }
  if (selection.immFallback.length > 0) {
    autoChildren.push(names.immFallback);
    leafGroups.push(
      withHealth(policy, {
        name: names.immFallback,
        type: "fallback",
        hidden: true,
        use: [providerName(policy, "imm")],
        filter: preserveImmOrder
          ? orderedFilterForIds(selection.immFallback, "imm", nodeIndex)
          : filterForIds(selection.immFallback, "imm", nodeIndex),
      }),
    );
  }
  const autoGroups: ManagedGroupSpec[] = [];
  if (autoChildren.length > 0) {
    autoGroups.push(
      withHealth(policy, {
        name: names.auto,
        type: "fallback",
        hidden: true,
        proxies: autoChildren,
      }),
    );
  }
  const outerProxies =
    autoChildren.length > 0
      ? [names.auto, ...autoChildren, ...preserved]
      : [...preserved];
  return [
    selectGroup(
      policy.managed.groups.edge01,
      outerProxies,
      providerUseOrder(policy),
    ),
    ...autoGroups,
    ...leafGroups,
  ];
}

function buildEdge02Groups(
  policy: Policy,
  selection: Edge02Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  attachEdge01Fallback: boolean,
): ManagedGroupSpec[] {
  const names = policy.naming.edge02;
  if (policy.edge02.flattenNodes && policy.edge02.preferredType === "fallback") {
    const combinedIds = uniqueIds(
      selection.flowerPreferred,
      selection.flowerBackup,
      selection.immFallback,
    );
    if (combinedIds.length > 0) {
      if (attachEdge01Fallback) {
        const nodesGroup = withHealth(policy, {
          name: names.nodes,
          type: "fallback",
          hidden: true,
          use: providersForIds(combinedIds, policy, nodeIndex),
          filter: orderedFilterForMixedIds(combinedIds, nodeIndex),
        });
        const autoGroup = withHealth(policy, {
          name: names.auto,
          type: "fallback",
          hidden: true,
          proxies: [names.nodes, policy.naming.edge01.auto],
        });
        return [
          selectGroup(policy.managed.groups.edge02, [
            names.auto,
            policy.managed.groups.edge01,
          ]),
          autoGroup,
          nodesGroup,
        ];
      }
      const autoGroup = withHealth(policy, {
        name: names.auto,
        type: "fallback",
        hidden: true,
        use: providersForIds(combinedIds, policy, nodeIndex),
        filter: orderedFilterForMixedIds(combinedIds, nodeIndex),
      });
      return [
        selectGroup(policy.managed.groups.edge02, [names.auto]),
        autoGroup,
      ];
    }
    if (attachEdge01Fallback) {
      const autoGroup = withHealth(policy, {
        name: names.auto,
        type: "fallback",
        hidden: true,
        proxies: [policy.naming.edge01.auto],
      });
      return [
        selectGroup(policy.managed.groups.edge02, [
          names.auto,
          policy.managed.groups.edge01,
        ]),
        autoGroup,
      ];
    }
    return [selectGroup(policy.managed.groups.edge02, [])];
  }

  const tierGroups: ManagedGroupSpec[] = [];
  const tierNames: string[] = [];
  const pushTier = (
    name: string,
    ids: readonly NodeId[],
    provider: ProviderKey,
    type: "fallback" | "url-test",
    tolerance?: number,
  ): void => {
    if (ids.length === 0) return;
    tierNames.push(name);
    tierGroups.push(
      withHealth(policy, {
        name,
        type,
        hidden: true,
        use: [providerName(policy, provider)],
        filter: filterForIds(ids, provider, nodeIndex),
        ...(tolerance !== undefined ? { tolerance } : {}),
      }),
    );
  };
  const preferredType = policy.edge02.preferredType;
  pushTier(
    names.flowerPreferred,
    selection.flowerPreferred,
    "flower",
    preferredType,
    preferredType === "url-test" ? policy.edge02.toleranceMs : undefined,
  );
  pushTier(names.flowerBackup, selection.flowerBackup, "flower", "fallback");
  pushTier(names.immFallback, selection.immFallback, "imm", "fallback");

  const autoChildren = [...tierNames];
  if (attachEdge01Fallback) {
    autoChildren.push(policy.naming.edge01.auto);
  }
  const autoGroups: ManagedGroupSpec[] = [];
  if (autoChildren.length > 0) {
    autoGroups.push(
      withHealth(policy, {
        name: names.auto,
        type: "fallback",
        hidden: true,
        proxies: autoChildren,
      }),
    );
  }
  const outerProxies =
    autoChildren.length > 0
      ? [
          names.auto,
          ...tierNames,
          ...(attachEdge01Fallback ? [policy.managed.groups.edge01] : []),
        ]
      : [];
  return [
    selectGroup(policy.managed.groups.edge02, outerProxies),
    ...autoGroups,
    ...tierGroups,
  ];
}

function buildEdge03Groups(
  policy: Policy,
  selection: Edge03Selection,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
  attachEdge01Fallback: boolean,
): ManagedGroupSpec[] {
  const names = policy.naming.edge03;
  const countryGroups: ManagedGroupSpec[] = [];
  const tierChildGroups: ManagedGroupSpec[] = [];
  const countryNames: string[] = [];
  for (const tier of selection.tiers) {
    const tierCountryName = edge03CountryGroupName(
      policy,
      tier.tier,
      tier.country,
    );
    if (policy.edge03.flattenCountryTiers) {
      const orderedIds = uniqueIds(
        tier.flowerLowMultiplier,
        tier.flowerRegular,
        tier.immFallback,
      );
      if (orderedIds.length === 0) continue;
      countryNames.push(tierCountryName);
      countryGroups.push(
        withHealth(policy, {
          name: tierCountryName,
          type: "fallback",
          hidden: true,
          use: providersForIds(orderedIds, policy, nodeIndex),
          filter: orderedFilterForMixedIds(orderedIds, nodeIndex),
        }),
      );
      continue;
    }

    countryNames.push(tierCountryName);
    const childNames: string[] = [];
    const pushChild = (
      suffix: string,
      ids: readonly NodeId[],
      provider: ProviderKey,
    ): void => {
      if (ids.length === 0) return;
      const childName = edge03TierChildName(
        policy,
        tier.tier,
        tier.country,
        suffix,
      );
      childNames.push(childName);
      tierChildGroups.push(
        withHealth(policy, {
          name: childName,
          type: "fallback",
          hidden: true,
          use: [providerName(policy, provider)],
          filter: filterForIds(ids, provider, nodeIndex),
        }),
      );
    };
    pushChild(
      names.flowerLowMultiplierSuffix,
      tier.flowerLowMultiplier,
      "flower",
    );
    pushChild(names.flowerRegularSuffix, tier.flowerRegular, "flower");
    pushChild(names.immFallbackSuffix, tier.immFallback, "imm");
    countryGroups.push(
      withHealth(policy, {
        name: tierCountryName,
        type: "fallback",
        hidden: true,
        proxies: childNames,
      }),
    );
  }
  const autoChildren = [...countryNames];
  if (attachEdge01Fallback) {
    autoChildren.push(policy.naming.edge01.auto);
  }
  const autoGroups: ManagedGroupSpec[] = [];
  if (autoChildren.length > 0) {
    autoGroups.push(
      withHealth(policy, {
        name: names.auto,
        type: "fallback",
        hidden: true,
        proxies: autoChildren,
      }),
    );
  }
  const outerProxies =
    autoChildren.length > 0
      ? [
          names.auto,
          ...countryNames,
          ...(attachEdge01Fallback ? [policy.managed.groups.edge01] : []),
        ]
      : [];
  return [
    selectGroup(policy.managed.groups.edge03, outerProxies),
    ...autoGroups,
    ...countryGroups,
    ...tierChildGroups,
  ];
}

function buildUdpGroups(
  policy: Policy,
  resolution: UdpResolution,
  nodeIndex: ReadonlyMap<NodeId, NormalizedNode>,
): ManagedGroupSpec[] {
  const countryGroups: ManagedGroupSpec[] = [];
  const countryNames: string[] = [];
  for (const tier of resolution.tiers) {
    if (tier.immIds.length === 0) continue;
    countryNames.push(tier.groupName);
    countryGroups.push(
      withHealth(policy, {
        name: tier.groupName,
        type: "fallback",
        hidden: true,
        use: [providerName(policy, "imm")],
        filter: filterForIds(tier.immIds, "imm", nodeIndex),
      }),
    );
  }
  const hasEdge01Imm = resolution.hasEdge01ImmFallback;
  const autoChildren = [
    ...countryNames,
    ...(hasEdge01Imm ? [policy.naming.edge01.immFallback] : []),
  ];
  const autoGroups: ManagedGroupSpec[] = [];
  if (autoChildren.length > 0) {
    autoGroups.push(
      withHealth(policy, {
        name: policy.udp.auto,
        type: "fallback",
        hidden: true,
        proxies: autoChildren,
      }),
    );
  }
  const outerProxies = [
    ...(autoChildren.length > 0 ? [policy.udp.auto] : []),
    ...countryNames,
    ...(hasEdge01Imm ? [policy.naming.edge01.immFallback] : []),
    ...(policy.udp.directGroup ? [policy.udp.directGroup] : []),
  ];
  const outerUse = policy.udp.includeImmProvider
    ? [providerName(policy, "imm")]
    : [];
  return [
    selectGroup(policy.udp.outerGroup, outerProxies, outerUse),
    ...autoGroups,
    ...countryGroups,
  ];
}

function assertUniqueGroupNames(groups: readonly ManagedGroupSpec[]): void {
  const seen = new Set<string>();
  for (const group of groups) {
    if (seen.has(group.name)) {
      throw new Error(`生成的策略组名重复：${group.name}`);
    }
    seen.add(group.name);
  }
}
