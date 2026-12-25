import {
  createDefaultPolicy,
  type Policy,
  type ProviderKey,
} from "../../src/policy";
import {
  makeNodeId,
  type ExistingTopology,
  type NodeId,
  type NormalizedNode,
} from "../../src/inputs";
import type {
  ConnectivityFacts,
  IpMetaFacts,
  ObservationState,
  PlannerObservations,
  ProbeObservation,
  YoutubeFacts,
} from "../../src/planner";

export function probe<TFacts = Record<string, unknown>>(
  state: ObservationState,
  facts?: TFacts,
): ProbeObservation<TFacts> {
  return facts === undefined ? { state } : { state, facts };
}

export const pass = <TFacts = Record<string, unknown>>(
  facts?: TFacts,
): ProbeObservation<TFacts> => probe("PASS", facts);

export function node(
  provider: ProviderKey,
  displayName: string,
  sourceOrder: number,
  extra: Partial<NormalizedNode> = {},
): NormalizedNode {
  return {
    id: makeNodeId(provider, displayName),
    provider,
    providerName: provider === "flower" ? "Flower" : "ImmTelecom",
    displayName,
    originalServer: `${provider}-${sourceOrder}.example.invalid`,
    port: 443,
    protocol: provider === "flower" ? "ss" : "anytls",
    ingressId: "unknown",
    configFingerprint: `fixture-fp-${provider}-${sourceOrder}`,
    sourceOrder,
    ...extra,
  };
}

export const FLOWER_LOW = [
  "F-low-01",
  "F-low-02",
  "F-low-03",
  "F-low-04",
] as const;
export const FLOWER_AI_SG = ["F-ai-SG-01", "F-ai-SG-02", "F-ai-SG-03"] as const;
export const IMM_E01 = [
  "I-e01-a1",
  "I-e01-a2",
  "I-e01-a3",
  "I-e01-b1",
  "I-e01-b2",
  "I-e01-b3",
] as const;
export const IMM_E02 = ["I-yt-01", "I-yt-02"] as const;

export interface HealthyFixture {
  policy: Policy;
  nodes: NormalizedNode[];
  observations: PlannerObservations;
  existing: ExistingTopology;
}

/**
 * All names/domains are offline placeholders. This fixture is intentionally
 * small but complete enough for all three edges to reach status "ok".
 */
export function healthyFixture(): HealthyFixture {
  const policy = createDefaultPolicy();
  policy.candidates.flowerLowMultiplier = [...FLOWER_LOW];
  policy.candidates.edge01.imm = [...IMM_E01];
  policy.candidates.edge02.flower = [];
  policy.candidates.edge02.imm = [...IMM_E02];
  policy.candidates.edge03.flower = [];
  policy.candidates.edge03.immByCountry = {
    US: ["I-ai-US-01"],
    SG: ["I-ai-SG-01"],
  };
  policy.edge01.immFallbackCount = 4;
  policy.edge01.immMaxLatencyMs = null;
  policy.ingresses = {
    flower: [],
    imm: [
      { id: "imm-entry-a", originalServers: ["imm-entry-a.example.invalid"] },
      { id: "imm-entry-b", originalServers: ["imm-entry-b.example.invalid"] },
    ],
  };

  const nodes: NormalizedNode[] = [];
  let flowerOrder = 0;
  for (const name of FLOWER_LOW) {
    nodes.push(node("flower", name, flowerOrder++));
  }
  for (const name of FLOWER_AI_SG) {
    nodes.push(node("flower", name, flowerOrder++));
  }
  for (const name of [
    "F-yt-RU-fast",
    "F-yt-CN-backup",
    "F-yt-RU-slow",
    "F-yt-IT-ads",
  ]) {
    nodes.push(node("flower", name, flowerOrder++));
  }
  const immSpecs: Array<{
    name: string;
    ingressId: string;
    originalServer: string;
  }> = [
    ...IMM_E01.map((name, index) => ({
      name,
      ingressId: index < 3 ? "imm-entry-a" : "imm-entry-b",
      originalServer:
        index < 3
          ? "imm-entry-a.example.invalid"
          : "imm-entry-b.example.invalid",
    })),
    {
      name: "I-yt-01",
      ingressId: "imm-entry-a",
      originalServer: "imm-entry-a.example.invalid",
    },
    {
      name: "I-yt-02",
      ingressId: "imm-entry-b",
      originalServer: "imm-entry-b.example.invalid",
    },
    {
      name: "I-ai-US-01",
      ingressId: "imm-entry-a",
      originalServer: "imm-entry-a.example.invalid",
    },
    {
      name: "I-ai-SG-01",
      ingressId: "imm-entry-b",
      originalServer: "imm-entry-b.example.invalid",
    },
  ];
  for (const [index, spec] of immSpecs.entries()) {
    nodes.push(
      node("imm", spec.name, index, {
        ingressId: spec.ingressId,
        originalServer: spec.originalServer,
      }),
    );
  }

  const connectivity: Record<string, ProbeObservation<ConnectivityFacts>> = {};
  for (const item of nodes) {
    connectivity[item.id] = pass({ latencyMs: 60 });
  }
  const e01Latencies: Record<
    string,
    { latencyMs: number; egressFingerprint: string }
  > = {
    "I-e01-a1": { latencyMs: 20, egressFingerprint: "eg-a1" },
    "I-e01-a2": { latencyMs: 30, egressFingerprint: "eg-a1" },
    "I-e01-a3": { latencyMs: 40, egressFingerprint: "eg-a2" },
    "I-e01-b1": { latencyMs: 200, egressFingerprint: "eg-b1" },
    "I-e01-b2": { latencyMs: 210, egressFingerprint: "eg-b1" },
    "I-e01-b3": { latencyMs: 220, egressFingerprint: "eg-b2" },
  };
  for (const [name, facts] of Object.entries(e01Latencies)) {
    connectivity[makeNodeId("imm", name)] = pass(facts);
  }

  const youtube: Record<string, ProbeObservation<YoutubeFacts>> = {
    [makeNodeId("flower", "F-yt-RU-fast")]: pass({
      ttfbMs: 120,
      gl: "RU",
      premiumUnavailable: true,
    }),
    [makeNodeId("flower", "F-yt-CN-backup")]: pass({
      ttfbMs: 700,
      gl: "CN",
      premiumUnavailable: true,
    }),
    [makeNodeId("flower", "F-yt-RU-slow")]: pass({
      ttfbMs: 1300,
      gl: "RU",
      premiumUnavailable: true,
    }),
    [makeNodeId("flower", "F-yt-IT-ads")]: probe("FAIL", {
      ttfbMs: 50,
      gl: "IT",
      premiumUnavailable: false,
    }),
    [makeNodeId("imm", "I-yt-01")]: pass({
      ttfbMs: 300,
      gl: "RU",
      premiumUnavailable: true,
    }),
    [makeNodeId("imm", "I-yt-02")]: pass({
      ttfbMs: 500,
      gl: "AL",
      premiumUnavailable: true,
    }),
  };

  const ipMeta: Record<string, ProbeObservation<IpMetaFacts>> = {};
  const google: Record<string, ProbeObservation> = {};
  const gemini: Record<string, ProbeObservation> = {};
  const chatgpt: Record<string, ProbeObservation> = {};
  const addAi = (
    provider: ProviderKey,
    name: string,
    country: string,
    egressFingerprint: string,
  ): void => {
    const id = makeNodeId(provider, name);
    ipMeta[id] = pass({ country, egressFingerprint });
    google[id] = pass();
    gemini[id] = pass();
    chatgpt[id] = pass();
  };
  addAi("flower", "F-low-01", "US", "us-eg-1");
  addAi("flower", "F-low-02", "US", "us-eg-1");
  addAi("flower", "F-low-03", "US", "us-eg-2");
  addAi("flower", "F-low-04", "US", "us-eg-2");
  addAi("flower", "F-ai-SG-01", "SG", "sg-eg-1");
  addAi("flower", "F-ai-SG-02", "SG", "sg-eg-2");
  addAi("flower", "F-ai-SG-03", "SG", "sg-eg-3");
  addAi("imm", "I-ai-US-01", "US", "us-eg-imm-1");
  addAi("imm", "I-ai-SG-01", "SG", "sg-eg-imm-1");

  return {
    policy,
    nodes,
    observations: { connectivity, youtube, ipMeta, google, gemini, chatgpt },
    existing: { edgeProxies: { edge01: [] } },
  };
}

export function idsOf(
  provider: ProviderKey,
  names: readonly string[],
): NodeId[] {
  return names.map((name) => makeNodeId(provider, name));
}
