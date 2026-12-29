import { describe, expect, it } from "vitest";
import { makeNodeId } from "../src/inputs";
import {
  buildPlan,
  lastVerifiedFromPlan,
  serializePlan,
  type ConnectivityFacts,
  type IpMetaFacts,
  type LastVerifiedState,
  type ManagedGroupSpec,
  type Plan,
  type ProbeObservation,
  type YoutubeFacts,
} from "../src/planner";
import {
  FLOWER_AI_SG,
  FLOWER_LOW,
  healthyFixture,
  idsOf,
  IMM_E01,
  IMM_E02,
  node,
  pass,
  probe,
  type HealthyFixture,
} from "./support/fixtures";

const fid = (name: string) => makeNodeId("flower", name);
const iid = (name: string) => makeNodeId("imm", name);

function group(plan: Plan, name: string): ManagedGroupSpec {
  const found = plan.groups.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`group not found: ${name}`);
  return found;
}

function mutableObs(f: HealthyFixture) {
  return f.observations as unknown as {
    connectivity: Record<string, ProbeObservation<ConnectivityFacts>>;
    youtube: Record<string, ProbeObservation<YoutubeFacts>>;
    ipMeta: Record<string, ProbeObservation<IpMetaFacts>>;
    google: Record<string, ProbeObservation>;
    gemini: Record<string, ProbeObservation>;
    chatgpt: Record<string, ProbeObservation>;
  };
}

function addPureNode(
  f: HealthyFixture,
  provider: "flower" | "imm",
  name: string,
  sourceOrder: number,
  country: string,
  egressFingerprint: string,
  ingressId?: string,
): void {
  f.nodes.push(
    node(
      provider,
      name,
      sourceOrder,
      ingressId === undefined ? {} : { ingressId },
    ),
  );
  const observations = mutableObs(f);
  const id = makeNodeId(provider, name);
  observations.connectivity[id] = pass({ latencyMs: 60 });
  observations.ipMeta[id] = pass({ country, egressFingerprint });
  observations.google[id] = pass();
  observations.gemini[id] = pass();
  observations.chatgpt[id] = pass();
}

describe("planner / Edge 01 select + two-level fallback", () => {
  it("builds a clean, deterministic plan for all three edges", () => {
    const fixture = healthyFixture();
    const plan = buildPlan(fixture);

    expect(plan.status).toBe("ok");
    expect(plan.guard.status).toBe("clear");
    expect(plan.alerts).toEqual([]);
    expect(plan.guard.frozenEdges).toEqual([]);
    expect(plan.guard.failClosedEdges).toEqual([]);
    expect(plan.guard.baselineAnomaly).toBe(false);
    expect(plan.inventory.total).toBe(21);

    // --- Edge 01: outer select, first child is the hidden automatic fallback.
    const outer01 = group(plan, plan.edges.edge01.groupNames.outer);
    expect(outer01.type).toBe("select");
    expect(outer01.hidden).toBeUndefined();
    expect(outer01.use).toEqual(["Flower", "ImmTelecom"]);
    expect(outer01.proxies).toEqual([
      plan.edges.edge01.groupNames.auto,
      plan.edges.edge01.groupNames.flowerLowMultiplier,
      plan.edges.edge01.groupNames.immFallback,
    ]);
    expect(outer01.url).toBeUndefined();

    const auto01 = group(plan, plan.edges.edge01.groupNames.auto);
    expect(auto01.type).toBe("fallback");
    expect(auto01.hidden).toBe(true);
    expect(auto01.use).toBeUndefined();
    expect(auto01.proxies).toEqual([
      plan.edges.edge01.groupNames.flowerLowMultiplier,
      plan.edges.edge01.groupNames.immFallback,
    ]);
    expect(auto01.url).toBe(fixture.policy.healthCheck.url);

    const low01 = group(plan, plan.edges.edge01.groupNames.flowerLowMultiplier);
    expect(low01.type).toBe("fallback");
    expect(low01.hidden).toBe(true);
    expect(low01.use).toEqual(["Flower"]);
    expect(low01.filter).toBeDefined();
    expect(plan.selections.edge01.flowerLowMultiplier).toEqual(
      idsOf("flower", FLOWER_LOW),
    );
    const lowRegex = new RegExp(low01.filter ?? "");
    for (const name of FLOWER_LOW) expect(lowRegex.test(name)).toBe(true);
    expect(lowRegex.test("F-yt-RU-fast")).toBe(false);
    expect(lowRegex.test("F-ai-SG-01")).toBe(false);

    const imm01 = group(plan, plan.edges.edge01.groupNames.immFallback);
    expect(imm01.use).toEqual(["ImmTelecom"]);
    expect(imm01.type).toBe("fallback");
    expect(imm01.hidden).toBe(true);
    expect(plan.selections.edge01.immFallback).toEqual(
      idsOf("imm", ["I-e01-a1", "I-e01-a3", "I-e01-b1", "I-e01-b3"]),
    );
    expect(plan.edges.edge01.counts).toEqual({
      flowerLowMultiplier: 4,
      immFallback: 4,
    });
    expect(plan.edges.edge01.effectiveNodes).toBe(8);
    expect(plan.edges.edge01.preservedGroups).toEqual([]);
    expect(
      plan.edges.edge01.ingressCoverage.confirmedIngressIds.sort(),
    ).toEqual(["imm-entry-a", "imm-entry-b"]);
    expect(plan.edges.edge01.ingressCoverage.unknownIngressNodes).toBe(0);
    expect(plan.edges.edge01.ingressCoverage.distinctEgressFingerprints).toBe(
      4,
    );
    expect(plan.edges.edge01.frozen).toBe(false);

    // The automatic group never contains regular Flower nodes: only the two
    // leaf groups, each already restricted by an exact filter.
    expect(auto01.url).toBeDefined();
    expect(lowRegex.test("F-low-01") && lowRegex.test("F-low-04")).toBe(true);
    expect(lowRegex.test("F-ai-SG-01")).toBe(false);

    // --- Edge 02: compact 4-line select, dynamic TTFB tiers.
    const outer02 = group(plan, plan.edges.edge02.groupNames.outer);
    expect(outer02.type).toBe("select");
    expect(outer02.use).toBeUndefined();
    expect(outer02.proxies).toEqual([
      plan.edges.edge02.groupNames.auto,
      plan.edges.edge02.groupNames.flowerPreferred,
      plan.edges.edge02.groupNames.flowerBackup,
      plan.edges.edge02.groupNames.immFallback,
    ]);
    const auto02 = group(plan, plan.edges.edge02.groupNames.auto);
    expect(auto02.type).toBe("fallback");
    expect(auto02.hidden).toBe(true);
    expect(auto02.proxies).toEqual([
      plan.edges.edge02.groupNames.flowerPreferred,
      plan.edges.edge02.groupNames.flowerBackup,
      plan.edges.edge02.groupNames.immFallback,
    ]);
    const preferred02 = group(
      plan,
      plan.edges.edge02.groupNames.flowerPreferred,
    );
    expect(preferred02.type).toBe("url-test");
    expect(preferred02.hidden).toBe(true);
    expect(preferred02.tolerance).toBe(80);
    expect(preferred02.use).toEqual(["Flower"]);
    expect(preferred02.url).toBe(fixture.policy.healthCheck.url);
    expect(new RegExp(preferred02.filter ?? "").test("F-yt-RU-fast")).toBe(
      true,
    );
    expect(plan.selections.edge02).toEqual({
      flowerPreferred: [fid("F-yt-RU-fast")],
      flowerBackup: [fid("F-yt-CN-backup")],
      immFallback: idsOf("imm", IMM_E02),
    });
    expect(plan.edges.edge02.counts).toEqual({
      flowerPreferred: 1,
      flowerBackup: 1,
      immFallback: 2,
    });
    expect(plan.edges.edge02.effectiveNodes).toBe(4);
    expect(plan.edges.edge02.ttfb).toEqual({ minMs: 120, maxMs: 700 });
    expect(plan.edges.edge02.frozen).toBe(false);
    const backup02 = group(plan, plan.edges.edge02.groupNames.flowerBackup);
    expect(backup02.type).toBe("fallback");
    expect(new RegExp(backup02.filter ?? "").test("F-yt-CN-backup")).toBe(true);
    expect(new RegExp(backup02.filter ?? "").test("F-yt-RU-slow")).toBe(false);
    expect(new RegExp(backup02.filter ?? "").test("F-yt-IT-ads")).toBe(false);

    // --- Edge 03: Flower-only country ranking, strict same-country tiers.
    expect(plan.edges.edge03.ranking).toEqual([
      {
        country: "US",
        flowerHealthy: 4,
        distinctFlowerEgress: 2,
        residentialFlower: 0,
        avgAbuserScore: null,
        egressUnknown: 0,
      },
      {
        country: "SG",
        flowerHealthy: 3,
        distinctFlowerEgress: 3,
        residentialFlower: 0,
        avgAbuserScore: null,
        egressUnknown: 0,
      },
    ]);
    expect(plan.edges.edge03.hysteresis.reason).toBe("no-previous");
    expect(plan.selections.edge03.primaryCountry).toBe("US");
    expect(plan.selections.edge03.tiers.map((tier) => tier.country)).toEqual([
      "US",
      "SG",
    ]);
    expect(plan.selections.edge03.tiers[0]).toEqual({
      tier: 1,
      country: "US",
      flowerLowMultiplier: idsOf("flower", FLOWER_LOW),
      flowerRegular: [],
      immFallback: [iid("I-ai-US-01")],
    });
    expect(plan.selections.edge03.tiers[1]).toEqual({
      tier: 2,
      country: "SG",
      flowerLowMultiplier: [],
      flowerRegular: idsOf("flower", FLOWER_AI_SG),
      immFallback: [iid("I-ai-SG-01")],
    });
    expect(plan.edges.edge03.tiers.map((tier) => tier.counts)).toEqual([
      { flowerLowMultiplier: 4, flowerRegular: 0, immFallback: 1, total: 5 },
      { flowerLowMultiplier: 0, flowerRegular: 3, immFallback: 1, total: 4 },
    ]);
    expect(plan.edges.edge03.effectiveNodes).toBe(9);

    const auto03 = group(plan, plan.edges.edge03.groupNames.auto);
    expect(auto03.type).toBe("fallback");
    expect(auto03.hidden).toBe(true);
    expect(auto03.proxies).toEqual(
      plan.edges.edge03.tiers.map((tier) => tier.groupName),
    );
    const t1 = plan.edges.edge03.tiers[0];
    const t2 = plan.edges.edge03.tiers[1];
    if (!t1 || !t2) throw new Error("missing tiers");
    expect(group(plan, t1.groupName).proxies).toEqual([
      t1.childGroupNames.flowerLowMultiplier,
      t1.childGroupNames.immFallback,
    ]);
    expect(group(plan, t2.groupName).proxies).toEqual([
      t2.childGroupNames.flowerRegular,
      t2.childGroupNames.immFallback,
    ]);
    // Same-country strictness is visible both in filters and in the tier lists.
    expect(
      new RegExp(
        group(plan, t1.childGroupNames.flowerLowMultiplier).filter ?? "",
      ).test("F-ai-SG-01"),
    ).toBe(false);
    expect(
      new RegExp(
        group(plan, t2.childGroupNames.flowerRegular).filter ?? "",
      ).test("F-low-01"),
    ).toBe(false);
    expect(
      new RegExp(group(plan, t1.childGroupNames.immFallback).filter ?? "").test(
        "I-ai-SG-01",
      ),
    ).toBe(false);
    expect(
      new RegExp(group(plan, t2.childGroupNames.immFallback).filter ?? "").test(
        "I-ai-US-01",
      ),
    ).toBe(false);
    const outer03 = group(plan, plan.edges.edge03.groupNames.outer);
    expect(outer03.proxies).toEqual([
      plan.edges.edge03.groupNames.auto,
      t1.groupName,
      t2.groupName,
    ]);
    expect(outer03.use).toBeUndefined();

    // plan.json is pure JSON: no undefined fields, deterministic across runs.
    const serialized = serializePlan(plan);
    expect(JSON.parse(serialized)).toEqual(plan);
    expect(serializePlan(buildPlan(healthyFixture()))).toBe(serialized);
    expect(lastVerifiedFromPlan(plan).selections).toEqual(plan.selections);
  });

  it("preserves existing Edge 01 region groups in order and drops only reserved E01 children", () => {
    const fixture = healthyFixture();
    fixture.existing = {
      edgeProxies: {
        edge01: ["香港", "⚡ E01 · 自动主力", "台湾", "E01 · 过期子组", "日本"],
      },
    };
    const plan = buildPlan(fixture);
    expect(plan.edges.edge01.preservedGroups).toEqual(["香港", "台湾", "日本"]);
    expect(group(plan, plan.edges.edge01.groupNames.outer).proxies).toEqual([
      plan.edges.edge01.groupNames.auto,
      plan.edges.edge01.groupNames.flowerLowMultiplier,
      plan.edges.edge01.groupNames.immFallback,
      "香港",
      "台湾",
      "日本",
    ]);
  });

  it("reports unknown IMM ingress instead of claiming dual-ingress coverage", () => {
    const fixture = healthyFixture();
    const e01Names = new Set<string>(IMM_E01);
    fixture.nodes = fixture.nodes.map((item) =>
      item.provider === "imm" && e01Names.has(item.displayName)
        ? { ...item, ingressId: "unknown" }
        : item,
    );
    const plan = buildPlan(fixture);
    expect(plan.edges.edge01.ingressCoverage.confirmedIngressIds).toEqual([]);
    expect(plan.edges.edge01.ingressCoverage.unknownIngressNodes).toBe(4);
    expect(plan.inventory.providers.imm.unknownIngress).toBe(6);
    const codes = plan.alerts.map((alert) => alert.code);
    expect(codes).toContain("INGRESS_UNKNOWN");
    expect(codes).toContain("E01_IMM_INGRESS_COVERAGE_UNCONFIRMED");
    expect(
      plan.alerts.filter((alert) => alert.code === "INGRESS_UNKNOWN"),
    ).toEqual([
      expect.objectContaining({ severity: "warning", edge: "edge01" }),
    ]);
    expect(plan.status).toBe("ok"); // warning only; coverage is reported, not fabricated
  });

  it("downgrades INGRESS_UNKNOWN to info when only unselected non-candidate inventory is unknown", () => {
    const fixture = healthyFixture();
    fixture.nodes.push(
      node("imm", "I-stock-unknown", 99, {
        ingressId: "unknown",
        originalServer: "unmapped-stock.example.invalid",
      }),
    );
    const plan = buildPlan(fixture);
    expect(plan.edges.edge01.ingressCoverage.unknownIngressNodes).toBe(0);
    expect(plan.inventory.providers.imm.unknownIngress).toBe(1);
    expect(
      plan.alerts.filter((alert) => alert.code === "INGRESS_UNKNOWN"),
    ).toEqual([expect.objectContaining({ severity: "info", edge: "edge01" })]);
    expect(plan.status).toBe("ok");
  });

  it("warns on INGRESS_UNKNOWN when a selected non-Edge-01 IMM node has an unknown ingress", () => {
    const fixture = healthyFixture();
    const ytId = iid("I-yt-01");
    fixture.nodes = fixture.nodes.map((item) =>
      item.id === ytId ? { ...item, ingressId: "unknown" } : item,
    );
    const plan = buildPlan(fixture);
    expect(plan.selections.edge02.immFallback).toContain(ytId);
    expect(plan.edges.edge01.ingressCoverage.unknownIngressNodes).toBe(0);
    expect(
      plan.alerts.filter((alert) => alert.code === "INGRESS_UNKNOWN"),
    ).toEqual([
      expect.objectContaining({ severity: "warning", edge: "edge01" }),
    ]);
  });
});

describe("planner / four-state observations and fail-closed", () => {
  it("does not treat UNKNOWN or SKIPPED as confirmed dead, and gives no positive evidence", () => {
    const fixture = healthyFixture();
    const connectivity = mutableObs(fixture).connectivity;
    connectivity[fid("F-low-02")] = probe("FAIL");
    connectivity[fid("F-low-03")] = probe("UNKNOWN");
    connectivity[fid("F-low-04")] = probe("SKIPPED");

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    expect(plan.guard.baselineAnomaly).toBe(false);
    expect(plan.guard.frozenEdges).toEqual([]);
    expect(plan.guard.probes.connectivity.unknown).toBe(1);
    expect(plan.guard.probes.connectivity.skipped).toBe(1);
    expect(plan.guard.probes.connectivity.tripped).toBe(false);
    expect(plan.selections.edge01.flowerLowMultiplier).toEqual([
      fid("F-low-01"),
    ]);
    expect(plan.alerts.map((alert) => alert.code)).not.toContain(
      "E01_BASELINE_ANOMALY",
    );
    expect(plan.alerts.map((alert) => alert.code)).not.toContain(
      "EDGE_FAIL_CLOSED",
    );
  });

  it("freezes the affected edge when a probe UNKNOWN ratio exceeds 50%, but not at exactly 50%", () => {
    const baseline = buildPlan(healthyFixture());

    const storm = healthyFixture();
    storm.observations.youtube = {
      [fid("F-yt-RU-fast")]: pass({
        ttfbMs: 120,
        gl: "RU",
        premiumUnavailable: true,
      }),
      [fid("F-yt-CN-backup")]: pass({
        ttfbMs: 700,
        gl: "CN",
        premiumUnavailable: true,
      }),
      [fid("F-yt-RU-slow")]: probe("UNKNOWN"),
      [iid("I-yt-01")]: probe("UNKNOWN"),
      [iid("I-yt-02")]: probe("UNKNOWN"),
    };
    const prior: LastVerifiedState = {
      schemaVersion: 1,
      selections: { edge02: baseline.selections.edge02 },
    };
    const frozen = buildPlan({ ...storm, lastVerified: prior });
    expect(frozen.guard.probes.youtube.unknown).toBe(3);
    expect(frozen.guard.probes.youtube.attempted).toBe(5);
    expect(frozen.guard.probes.youtube.unknownRatio).toBeCloseTo(0.6);
    expect(frozen.guard.probes.youtube.tripped).toBe(true);
    expect(frozen.guard.frozenEdges).toEqual(["edge02"]);
    expect(frozen.edges.edge02.frozen).toBe(true);
    expect(frozen.status).toBe("degraded");
    expect(frozen.guard.status).toBe("frozen");
    expect(frozen.guard.failClosedEdges).toEqual([]);
    expect(frozen.selections.edge02).toEqual(baseline.selections.edge02);
    // The fresh selection would have contained only the two Flower nodes.
    expect(frozen.selections.edge02.immFallback).toEqual(idsOf("imm", IMM_E02));
    expect(
      frozen.alerts.some(
        (alert) =>
          alert.code === "PROBE_UNKNOWN_BREAKER" && alert.edge === "edge02",
      ),
    ).toBe(true);

    // No last-verified state to go back to => fail-closed, never a fresh guess.
    const noTrust = buildPlan(storm);
    expect(noTrust.status).toBe("blocked");
    expect(noTrust.guard.frozenEdges).toEqual(["edge02"]);
    expect(noTrust.guard.failClosedEdges).toContain("edge02");
    expect(noTrust.selections.edge02).toEqual({
      flowerPreferred: [],
      flowerBackup: [],
      immFallback: [],
    });
    expect(noTrust.alerts.map((alert) => alert.code)).toContain(
      "FROZEN_WITHOUT_LAST_VERIFIED",
    );

    // Exactly 50% is not "> 50%" and must not trip the breaker.
    const boundary = healthyFixture();
    boundary.observations.youtube = {
      [fid("F-yt-RU-fast")]: pass({
        ttfbMs: 120,
        gl: "RU",
        premiumUnavailable: true,
      }),
      [fid("F-yt-CN-backup")]: pass({
        ttfbMs: 700,
        gl: "CN",
        premiumUnavailable: true,
      }),
      [fid("F-yt-RU-slow")]: probe("UNKNOWN"),
      [fid("F-yt-IT-ads")]: probe("UNKNOWN"),
    };
    const notTripped = buildPlan(boundary);
    expect(notTripped.guard.probes.youtube.unknownRatio).toBe(0.5);
    expect(notTripped.guard.probes.youtube.tripped).toBe(false);
    expect(notTripped.guard.frozenEdges).toEqual([]);
    expect(notTripped.selections.edge02.flowerPreferred).toEqual([
      fid("F-yt-RU-fast"),
    ]);
    expect(notTripped.selections.edge02.flowerBackup).toEqual([
      fid("F-yt-CN-backup"),
    ]);
    expect(notTripped.selections.edge02.immFallback).toEqual([]);
    expect(notTripped.status).toBe("ok");
  });

  it("freezes Edge 01's auto reorder on a collective baseline FAIL and fails closed without trust", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const connectivity = mutableObs(fixture).connectivity;
    for (const name of FLOWER_LOW) connectivity[fid(name)] = probe("FAIL");

    const frozen = buildPlan({
      ...fixture,
      lastVerified: {
        schemaVersion: 1,
        selections: { edge01: baseline.selections.edge01 },
      },
    });
    expect(frozen.guard.baselineAnomaly).toBe(true);
    expect(frozen.guard.frozenEdges).toEqual(["edge01"]);
    expect(frozen.edges.edge01.frozen).toBe(true);
    expect(frozen.status).toBe("degraded");
    expect(frozen.selections.edge01).toEqual(baseline.selections.edge01);
    const baselineAlert = frozen.alerts.find(
      (alert) => alert.code === "E01_BASELINE_ANOMALY",
    );
    expect(baselineAlert?.severity).toBe("error");
    expect(baselineAlert?.edge).toBe("edge01");

    const noTrust = buildPlan(fixture);
    expect(noTrust.guard.baselineAnomaly).toBe(true);
    expect(noTrust.status).toBe("blocked");
    expect(noTrust.guard.failClosedEdges).toContain("edge01");
    expect(noTrust.selections.edge01).toEqual({
      flowerLowMultiplier: [],
      immFallback: [],
    });
    expect(noTrust.alerts.map((alert) => alert.code)).toContain(
      "FROZEN_WITHOUT_LAST_VERIFIED",
    );
    expect(noTrust.alerts.map((alert) => alert.code)).toContain(
      "EDGE_FAIL_CLOSED",
    );
  });

  it("raises E01_BASELINE_ANOMALY whenever the Flower 0.2x baseline has zero PASS", () => {
    const baseline = buildPlan(healthyFixture());
    const cases: ReadonlyArray<{
      label: string;
      states: ReadonlyArray<"PASS" | "FAIL" | "UNKNOWN" | "SKIPPED">;
    }> = [
      {
        label: "all UNKNOWN",
        states: ["UNKNOWN", "UNKNOWN", "UNKNOWN", "UNKNOWN"],
      },
      { label: "FAIL+UNKNOWN", states: ["FAIL", "UNKNOWN", "FAIL", "UNKNOWN"] },
      { label: "FAIL+SKIPPED", states: ["FAIL", "SKIPPED", "FAIL", "SKIPPED"] },
    ];
    for (const { label, states } of cases) {
      const fixture = healthyFixture();
      const connectivity = mutableObs(fixture).connectivity;
      FLOWER_LOW.forEach((name, index) => {
        connectivity[fid(name)] = probe(states[index] ?? "SKIPPED");
      });
      const withTrust = buildPlan({
        ...fixture,
        lastVerified: {
          schemaVersion: 1,
          selections: { edge01: baseline.selections.edge01 },
        },
      });
      expect(withTrust.guard.baselineAnomaly, label).toBe(true);
      expect(withTrust.guard.frozenEdges, label).toContain("edge01");
      expect(withTrust.selections.edge01, label).toEqual(
        baseline.selections.edge01,
      );
      const anomalyAlert = withTrust.alerts.find(
        (alert) => alert.code === "E01_BASELINE_ANOMALY",
      );
      expect(anomalyAlert?.severity, label).toBe("error");
      expect(anomalyAlert?.message, label).toContain("有效 PASS 数为 0");
      expect(
        withTrust.alerts.some(
          (alert) =>
            alert.code === "PROBE_UNKNOWN_BREAKER" && alert.edge === "edge01",
        ),
        label,
      ).toBe(false);
      expect(withTrust.status, label).toBe("degraded");

      const withoutTrust = buildPlan(fixture);
      expect(withoutTrust.status, label).toBe("blocked");
      expect(withoutTrust.guard.failClosedEdges, label).toContain("edge01");
    }

    // A single PASS keeps the baseline healthy even if the other three are UNKNOWN.
    const onePass = healthyFixture();
    const connectivity = mutableObs(onePass).connectivity;
    connectivity[fid("F-low-01")] = pass({ latencyMs: 60 });
    for (const name of FLOWER_LOW.slice(1)) {
      connectivity[fid(name)] = probe("UNKNOWN");
    }
    const clear = buildPlan(onePass);
    expect(clear.guard.baselineAnomaly).toBe(false);
    expect(clear.guard.frozenEdges).toEqual([]);
    expect(clear.selections.edge01.flowerLowMultiplier).toEqual([
      fid("F-low-01"),
    ]);
  });

  it("fails closed when any required edge ends up with zero effective nodes", () => {
    const fixture = healthyFixture();
    const youtube = mutableObs(fixture).youtube;
    for (const key of Object.keys(youtube)) youtube[key] = probe("FAIL");
    const plan = buildPlan(fixture);
    expect(plan.status).toBe("blocked");
    expect(plan.guard.status).toBe("blocked");
    expect(plan.guard.frozenEdges).toEqual([]);
    expect(plan.guard.failClosedEdges).toEqual(["edge02"]);
    expect(plan.guard.probes.youtube.unknown).toBe(0);
    expect(plan.selections.edge02).toEqual({
      flowerPreferred: [],
      flowerBackup: [],
      immFallback: [],
    });
    expect(
      plan.alerts.some(
        (alert) => alert.code === "EDGE_FAIL_CLOSED" && alert.edge === "edge02",
      ),
    ).toBe(true);
  });

  it("treats a disabled chatgpt probe as neutral", () => {
    const relaxed = healthyFixture();
    relaxed.policy.probes.chatgpt.enabled = false;
    const relaxedObs = mutableObs(relaxed);
    for (const id of [
      ...FLOWER_LOW.map(fid),
      ...FLOWER_AI_SG.map(fid),
      iid("I-ai-US-01"),
      iid("I-ai-SG-01"),
    ]) {
      relaxedObs.chatgpt[id] = probe("SKIPPED");
    }
    const plan = buildPlan(relaxed);
    expect(plan.status).toBe("ok");
    expect(plan.edges.edge03.ranking[0]?.country).toBe("US");
    expect(plan.edges.edge03.effectiveNodes).toBe(9);
    expect(plan.guard.probes.chatgpt.attempted).toBe(0);
    expect(plan.alerts).toEqual([]);
  });
});

describe("planner / Edge 02 dynamic TTFB grading", () => {
  it("uses measured TTFB boundaries and the ad-free gl whitelist, not country names", () => {
    const fixture = healthyFixture();
    fixture.observations.youtube = {
      // 400 -> preferred, 401 -> backup, 1200 -> backup, 1201 -> eliminated.
      [fid("F-low-01")]: pass({
        ttfbMs: 400,
        gl: "RU",
        premiumUnavailable: true,
      }),
      [fid("F-low-02")]: pass({
        ttfbMs: 401,
        gl: "CN",
        premiumUnavailable: true,
      }),
      [fid("F-low-03")]: pass({
        ttfbMs: 1200,
        gl: "AL",
        premiumUnavailable: true,
      }),
      [fid("F-low-04")]: pass({
        ttfbMs: 1201,
        gl: "MD",
        premiumUnavailable: true,
      }),
      // Fast + name says RU, but observed GL is NL (not in the whitelist).
      [fid("F-yt-RU-fast")]: pass({
        ttfbMs: 50,
        gl: "NL",
        premiumUnavailable: true,
      }),
      // The whitelist cannot rescue recovered ads.
      [fid("F-yt-IT-ads")]: pass({
        ttfbMs: 50,
        gl: "IT",
        premiumUnavailable: true,
      }),
      [fid("F-yt-CN-backup")]: pass({
        ttfbMs: 50,
        gl: "RU",
        premiumUnavailable: false,
      }),
      [iid("I-yt-01")]: pass({
        ttfbMs: 60,
        gl: "RU",
        premiumUnavailable: true,
      }),
    };
    const plan = buildPlan(fixture);
    expect(plan.selections.edge02).toEqual({
      flowerPreferred: [fid("F-low-01")],
      flowerBackup: [fid("F-low-02"), fid("F-low-03")],
      immFallback: [iid("I-yt-01")],
    });
    expect(plan.edges.edge02.counts).toEqual({
      flowerPreferred: 1,
      flowerBackup: 2,
      immFallback: 1,
    });
    expect(plan.edges.edge02.ttfb).toEqual({ minMs: 60, maxMs: 1200 });
    expect(plan.status).toBe("ok");

    // No "Netherlands" special case exists in grading: a fast NL node is
    // eliminated by the explicit gl whitelist unless the policy adds it.
    const nl = healthyFixture();
    nl.policy.edge02.adFreeRegions = [...nl.policy.edge02.adFreeRegions, "NL"];
    nl.observations.youtube = {
      [fid("F-yt-RU-fast")]: pass({
        ttfbMs: 50,
        gl: "NL",
        premiumUnavailable: true,
      }),
    };
    const withNl = buildPlan(nl);
    expect(withNl.selections.edge02.flowerPreferred).toEqual([
      fid("F-yt-RU-fast"),
    ]);
    expect(withNl.selections.edge02.immFallback).toEqual([]);
  });

  it("only promotes already-eligible nodes via optional preferredPatterns", () => {
    const fixture = healthyFixture();
    fixture.policy.edge02.preferredPatterns = [
      "^F-yt-CN-backup$",
      "^F-yt-IT-ads$",
    ];
    const plan = buildPlan(fixture);
    expect(plan.selections.edge02.flowerPreferred).toEqual([
      fid("F-yt-RU-fast"),
      fid("F-yt-CN-backup"),
    ]);
    expect(plan.selections.edge02.flowerBackup).toEqual([]);
    expect(plan.selections.edge02.immFallback).toEqual(idsOf("imm", IMM_E02));
    expect(plan.edges.edge02.preferredPatternMatches).toBe(1);
    expect(
      plan.alerts.some(
        (alert) =>
          alert.code === "E02_PREFERRED_PATTERNS_ACTIVE" &&
          alert.severity === "info",
      ),
    ).toBe(true);
    // IT still FAIL -> it can match a temporary pattern but can never be admitted.
    expect([
      ...plan.selections.edge02.flowerPreferred,
      ...plan.selections.edge02.flowerBackup,
    ]).not.toContain(fid("F-yt-IT-ads"));
  });

  it("applies Go/RE2 flowerExcludePatterns before Edge 02/03 candidate evaluation", () => {
    const fixture = healthyFixture();
    fixture.policy.candidates.edge02.flowerExcludePatterns = [
      "(?i)^f-yt-ru-fast$",
      "^F-yt-RU-slow$",
    ];
    fixture.policy.candidates.edge03.flowerExcludePatterns = ["(?i)^f-low-01$"];
    const plan = buildPlan(fixture);
    expect(plan.selections.edge02.flowerPreferred).not.toContain(
      fid("F-yt-RU-fast"),
    );
    expect(plan.selections.edge02.flowerBackup).toContain(
      fid("F-yt-CN-backup"),
    );
    expect(plan.selections.edge02.flowerBackup).not.toContain(
      fid("F-yt-RU-slow"),
    );
    expect(plan.selections.edge03.tiers[0]?.country).toBe("SG");
    expect(
      plan.selections.edge03.tiers.flatMap((tier) => [
        ...tier.flowerLowMultiplier,
        ...tier.flowerRegular,
      ]),
    ).not.toContain(fid("F-low-01"));
    expect(plan.status).toBe("ok");
  });
});

describe("planner / Edge 03 country ranking, hysteresis and strict same-country tiers", () => {
  it("ranks countries only by high-purity Flower depth + Flower egress diversity, ignoring IMM volume", () => {
    const fixture = healthyFixture();
    // Add three extra high-purity SG IMM nodes: total SG (3 Flower + 4 IMM)
    // now beats total US (4 Flower + 1 IMM), but the correct Flower-only
    // ranking must still keep US first.
    for (let index = 1; index <= 3; index += 1) {
      const name = `I-ai-SG-extra-${index}`;
      addPureNode(
        fixture,
        "imm",
        name,
        10 + index,
        "SG",
        `sg-extra-eg-${index}`,
        "imm-entry-b",
      );
      fixture.policy.candidates.edge03.immByCountry["SG"]?.push(name);
    }
    const plan = buildPlan(fixture);
    expect(plan.selections.edge03.primaryCountry).toBe("US");
    expect(plan.edges.edge03.ranking).toEqual([
      {
        country: "US",
        flowerHealthy: 4,
        distinctFlowerEgress: 2,
        residentialFlower: 0,
        avgAbuserScore: null,
        egressUnknown: 0,
      },
      {
        country: "SG",
        flowerHealthy: 3,
        distinctFlowerEgress: 3,
        residentialFlower: 0,
        avgAbuserScore: null,
        egressUnknown: 0,
      },
    ]);
    const t1 = plan.edges.edge03.tiers[0];
    const t2 = plan.edges.edge03.tiers[1];
    if (!t1 || !t2) throw new Error("missing tiers");
    expect(t1.country).toBe("US");
    expect(t2.country).toBe("SG");
    expect(t2.counts.immFallback).toBe(4); // all four SG IMM are in T2, not in the ranking
    expect(t1.counts.flowerLowMultiplier).toBe(4);
    expect(t2.counts.flowerRegular).toBe(3);
    // Tier order: strict same-country fallback order, T1 before T2.
    expect(plan.selections.edge03.tiers.map((tier) => tier.country)).toEqual([
      "US",
      "SG",
    ]);
    expect(group(plan, plan.edges.edge03.groupNames.auto).proxies).toEqual([
      t1.groupName,
      t2.groupName,
    ]);
  });

  it("keeps a healthy incumbent when the challenger leads by only 1 node or has fewer egress IPs", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    // US: 3 healthy Flower, 2 distinct egress. SG: 4 healthy Flower but they
    // share one egress fingerprint -> 4 vs 3 nodes (lead 1 < 2), egress -1.
    obs.google[fid("F-low-04")] = probe("FAIL");
    for (const name of FLOWER_AI_SG) {
      obs.ipMeta[fid(name)] = pass({
        country: "SG",
        egressFingerprint: "sg-eg-shared",
      });
      obs.gemini[fid(name)] = pass();
    }
    addPureNode(fixture, "flower", "F-ai-SG-04", 11, "SG", "sg-eg-shared");

    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.edges.edge03.ranking[0]?.country).toBe("SG"); // raw ranking flips...
    expect(plan.selections.edge03.primaryCountry).toBe("US"); // ...hysteresis keeps incumbent
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "US",
      keptPrevious: true,
      reason: "previous-kept",
      challenger: "SG",
      nodeLead: 1,
      egressLead: -1,
    });
    expect(plan.status).toBe("ok");
    expect(plan.edges.edge03.tiers.map((tier) => tier.country)).toEqual([
      "US",
      "SG",
    ]);
    expect(
      plan.alerts.some(
        (alert) => alert.code === "E03_PRIMARY_KEPT_BY_HYSTERESIS",
      ),
    ).toBe(true);
  });

  it("switches only when the challenger leads by >=2 healthy Flower nodes", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.google[fid("F-low-04")] = probe("FAIL");
    for (const name of FLOWER_AI_SG) {
      obs.ipMeta[fid(name)] = pass({
        country: "SG",
        egressFingerprint: "sg-eg-shared",
      });
      obs.gemini[fid(name)] = pass();
    }
    addPureNode(fixture, "flower", "F-ai-SG-04", 11, "SG", "sg-eg-shared");
    addPureNode(fixture, "flower", "F-ai-SG-05", 12, "SG", "sg-eg-shared");

    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.edges.edge03.ranking[0]).toMatchObject({
      country: "SG",
      flowerHealthy: 5,
    });
    expect(plan.selections.edge03.primaryCountry).toBe("SG");
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "SG",
      keptPrevious: false,
      reason: "challenger-significant-lead",
      challenger: "SG",
      nodeLead: 2,
      egressLead: -1,
    });
    expect(plan.edges.edge03.tiers.map((tier) => tier.country)).toEqual([
      "SG",
      "US",
    ]);
    expect(plan.edges.edge03.tiers[0]?.counts.flowerRegular).toBe(5);
  });

  it("switches on a significant independent-egress lead even with equal Flower depth", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.google[fid("F-low-04")] = probe("FAIL");
    for (const name of FLOWER_LOW.slice(0, 3)) {
      obs.ipMeta[fid(name)] = pass({
        country: "US",
        egressFingerprint: "us-eg-shared",
      });
    }
    // SG keeps 3 healthy Flower with 3 distinct egress (from the baseline).
    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.edges.edge03.ranking[0]).toMatchObject({
      country: "SG",
      flowerHealthy: 3,
      distinctFlowerEgress: 3,
    });
    expect(plan.selections.edge03.primaryCountry).toBe("SG");
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "SG",
      keptPrevious: false,
      reason: "challenger-significant-lead",
      challenger: "SG",
      nodeLead: 0,
      egressLead: 2,
    });
  });

  it("keeps the incumbent when an equal-depth top-ranked challenger gains only 1 egress fingerprint (default threshold 2)", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.google[fid("F-low-04")] = probe("FAIL");
    for (const name of FLOWER_LOW.slice(0, 3)) {
      obs.ipMeta[fid(name)] = pass({
        country: "US",
        egressFingerprint: "us-eg-shared",
      });
    }
    // SG: 3 healthy Flower, 2 distinct egress fingerprints (one shared + one unique).
    obs.ipMeta[fid("F-ai-SG-01")] = pass({
      country: "SG",
      egressFingerprint: "sg-eg-shared",
    });
    obs.ipMeta[fid("F-ai-SG-02")] = pass({
      country: "SG",
      egressFingerprint: "sg-eg-shared",
    });

    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.edges.edge03.thresholds.leadEgressDomains).toBe(2);
    expect(plan.edges.edge03.ranking[0]).toMatchObject({
      country: "SG",
      flowerHealthy: 3,
      distinctFlowerEgress: 2,
    });
    expect(plan.selections.edge03.primaryCountry).toBe("US");
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "US",
      keptPrevious: true,
      reason: "previous-kept",
      challenger: "SG",
      nodeLead: 0,
      egressLead: 1,
    });
  });

  it("never lets a lower-ranked country with more egress fingerprints displace the incumbent", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    // US stays first on Flower depth (4 vs 3) with only 1 distinct egress.
    for (const name of FLOWER_LOW) {
      obs.ipMeta[fid(name)] = pass({
        country: "US",
        egressFingerprint: "us-eg-shared",
      });
    }
    // SG has 3 distinct egress and would win an egress-only comparison, but
    // it is ranked strictly after the incumbent, so it is not a challenger.
    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.edges.edge03.ranking[0]).toMatchObject({
      country: "US",
      flowerHealthy: 4,
      distinctFlowerEgress: 1,
    });
    expect(plan.selections.edge03.primaryCountry).toBe("US");
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "US",
      keptPrevious: true,
      reason: "previous-kept",
      challenger: null,
      nodeLead: null,
      egressLead: null,
    });
  });

  it("switches away from an incumbent below minHealthyDepth", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.google[fid("F-low-03")] = probe("FAIL");
    obs.google[fid("F-low-04")] = probe("FAIL");
    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.selections.edge03.primaryCountry).toBe("SG");
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "SG",
      keptPrevious: false,
      reason: "previous-below-min-depth",
    });
  });

  it("keeps the previous primary below minHealthyDepth when it is still ranked first", () => {
    const baseline = buildPlan(healthyFixture());
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    // US drops to 2 healthy Flower nodes, but SG only has 1. US remains the
    // top-ranked country, so it is retained even though it is below min depth.
    obs.google[fid("F-low-03")] = probe("FAIL");
    obs.google[fid("F-low-04")] = probe("FAIL");
    obs.google[fid("F-ai-SG-02")] = probe("FAIL");
    obs.google[fid("F-ai-SG-03")] = probe("FAIL");
    const plan = buildPlan({
      ...fixture,
      lastVerified: lastVerifiedFromPlan(baseline),
    });
    expect(plan.edges.edge03.ranking[0]).toMatchObject({
      country: "US",
      flowerHealthy: 2,
    });
    expect(plan.edges.edge03.hysteresis).toMatchObject({
      previousPrimary: "US",
      selectedPrimary: "US",
      keptPrevious: true,
      reason: "previous-below-min-depth",
      challenger: null,
      nodeLead: null,
      egressLead: null,
    });
  });

  it("breaks Flower-only ties by residentialFlower before avgAbuserScore and ASCII order", () => {
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.google[fid("F-low-04")] = probe("FAIL"); // US: 3 Flower.
    for (const [name, fingerprint] of [
      ["F-ai-SG-01", "sg-eg-shared"],
      ["F-ai-SG-02", "sg-eg-shared"],
      ["F-ai-SG-03", "sg-eg-3"],
    ] as const) {
      obs.ipMeta[fid(name)] = pass({
        country: "SG",
        egressFingerprint: fingerprint,
      });
    }
    // Both countries now have 3 healthy Flower / 2 distinct egress.
    // SG has the better (lower) score, but US has three confirmed residential
    // nodes. The specified key order makes residential count win first.
    for (const name of ["F-low-01", "F-low-02", "F-low-03"] as const) {
      obs.ipMeta[fid(name)] = pass({
        country: "US",
        egressFingerprint: name === "F-low-03" ? "us-eg-2" : "us-eg-1",
        hosting: false,
        abuserScore: 0.9,
      });
    }
    for (const name of FLOWER_AI_SG) {
      const previous = obs.ipMeta[fid(name)]?.facts;
      if (!previous) throw new Error("fixture SG metadata missing");
      obs.ipMeta[fid(name)] = pass({
        ...previous,
        hosting: true,
        abuserScore: 0.01,
      });
    }
    const plan = buildPlan(fixture);
    expect(plan.edges.edge03.ranking).toEqual([
      {
        country: "US",
        flowerHealthy: 3,
        distinctFlowerEgress: 2,
        residentialFlower: 3,
        avgAbuserScore: 0.9,
        egressUnknown: 0,
      },
      {
        country: "SG",
        flowerHealthy: 3,
        distinctFlowerEgress: 2,
        residentialFlower: 0,
        avgAbuserScore: 0.01,
        egressUnknown: 0,
      },
    ]);
  });

  it("averages only non-degraded valid abuser scores and ranks no-valid-score last", () => {
    const makeTied = () => {
      const fixture = healthyFixture();
      const obs = mutableObs(fixture);
      obs.google[fid("F-low-04")] = probe("FAIL"); // US: 3 Flower.
      for (const [name, fingerprint] of [
        ["F-ai-SG-01", "sg-eg-shared"],
        ["F-ai-SG-02", "sg-eg-shared"],
        ["F-ai-SG-03", "sg-eg-3"],
      ] as const) {
        obs.ipMeta[fid(name)] = pass({
          country: "SG",
          egressFingerprint: fingerprint,
          hosting: false,
          abuserScore: 0.5,
        });
      }
      // Keep residential counts equal at 3; vary only the score component.
      const usFacts = [
        {
          name: "F-low-01",
          egress: "us-eg-1",
          abuserScore: 0.1,
          degraded: false,
        },
        {
          name: "F-low-02",
          egress: "us-eg-1",
          abuserScore: 0.3,
          degraded: false,
        },
        {
          name: "F-low-03",
          egress: "us-eg-2",
          abuserScore: 99,
          degraded: true,
        },
      ] as const;
      for (const item of usFacts) {
        obs.ipMeta[fid(item.name)] = pass({
          country: "US",
          egressFingerprint: item.egress,
          hosting: false,
          abuserScore: item.abuserScore,
          degraded: item.degraded,
        });
      }
      return { fixture, obs };
    };

    const first = makeTied();
    const firstPlan = buildPlan(first.fixture);
    // 99 is degraded and must be excluded: (0.1 + 0.3) / 2 = 0.2, not 33.13.
    expect(firstPlan.edges.edge03.ranking[0]).toMatchObject({
      country: "US",
      residentialFlower: 3,
      flowerHealthy: 3,
      avgAbuserScore: 0.2,
    });
    expect(firstPlan.edges.edge03.ranking[1]).toMatchObject({
      country: "SG",
      residentialFlower: 3,
      avgAbuserScore: 0.5,
    });

    const second = makeTied();
    for (const name of ["F-low-01", "F-low-02", "F-low-03"] as const) {
      const previous = second.obs.ipMeta[fid(name)]?.facts;
      if (!previous) throw new Error("fixture US metadata missing");
      second.obs.ipMeta[fid(name)] = pass({
        ...previous,
        abuserScore: 0.01,
        degraded: true,
      });
    }
    const noValidPlan = buildPlan(second.fixture);
    expect(noValidPlan.edges.edge03.ranking[0]).toMatchObject({
      country: "SG",
      avgAbuserScore: 0.5,
    });
    expect(noValidPlan.edges.edge03.ranking[1]).toMatchObject({
      country: "US",
      avgAbuserScore: null,
      residentialFlower: 3,
    });
  });

  it("enforces excluded regions and required purity checks", () => {
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.ipMeta[fid("F-low-04")] = pass({
      country: "HK",
      egressFingerprint: "hk",
    });
    obs.gemini[fid("F-ai-SG-03")] = probe("UNKNOWN");
    const plan = buildPlan(fixture);
    expect(plan.edges.edge03.ranking).toEqual([
      {
        country: "US",
        flowerHealthy: 3,
        distinctFlowerEgress: 2,
        residentialFlower: 0,
        avgAbuserScore: null,
        egressUnknown: 0,
      },
      {
        country: "SG",
        flowerHealthy: 2,
        distinctFlowerEgress: 2,
        residentialFlower: 0,
        avgAbuserScore: null,
        egressUnknown: 0,
      },
    ]);
    expect(plan.selections.edge03.tiers[0]?.flowerLowMultiplier).toEqual(
      idsOf("flower", FLOWER_LOW.slice(0, 3)),
    );
    expect(plan.selections.edge03.tiers[1]?.flowerRegular).toEqual(
      idsOf("flower", FLOWER_AI_SG.slice(0, 2)),
    );
  });

  it("counts degraded IP metadata among candidates and warns without blocking", () => {
    const fixture = healthyFixture();
    const obs = mutableObs(fixture);
    obs.ipMeta[fid("F-low-01")] = pass({
      country: "US",
      egressFingerprint: "us-eg-1",
      degraded: true,
    });
    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    expect(plan.edges.edge03.degradedIpMeta).toBe(1);
    expect(plan.edges.edge03.effectiveNodes).toBe(9);
    expect(
      plan.alerts.some(
        (alert) =>
          alert.code === "E03_IP_META_DEGRADED" && alert.severity === "warning",
      ),
    ).toBe(true);
  });

  it("supports edge01.flowerLowMultiplierTiers ordering, empty-tier skipping, and baseline anomaly when all tiers fail", () => {
    const fixture = healthyFixture();
    fixture.policy.edge01.flowerLowMultiplierTiers = [
      ["F-low-01", "F-low-02"],
      ["F-low-03", "F-low-04"],
    ];
    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    const auto01 = group(plan, plan.edges.edge01.groupNames.auto);
    expect(auto01.proxies).toEqual([
      "E01 · Flower 0.2x · 优选",
      "E01 · Flower 0.2x · 备选",
      plan.edges.edge01.groupNames.immFallback,
    ]);
    const tier1 = group(plan, "E01 · Flower 0.2x · 优选");
    const tier2 = group(plan, "E01 · Flower 0.2x · 备选");
    expect(tier1.type).toBe("fallback");
    expect(tier1.hidden).toBe(true);
    expect(tier1.use).toEqual(["Flower"]);
    expect(tier1.filter).toBe("^F-low-01$`^F-low-02$");
    expect(tier2.filter).toBe("^F-low-03$`^F-low-04$");

    // Declared order inside a tier overrides Provider sourceOrder (e.g. US before JP
    // even when Flower lists JP first) in both fresh and --reuse-verified runs.
    const reversedFixture = healthyFixture();
    reversedFixture.policy.edge01.flowerLowMultiplierTiers = [
      ["F-low-02", "F-low-01"],
      ["F-low-04", "F-low-03"],
    ];
    const reversedPlan = buildPlan(reversedFixture);
    expect(reversedPlan.status).toBe("ok");
    expect(reversedPlan.selections.edge01.flowerLowMultiplierTiers).toEqual([
      [fid("F-low-02"), fid("F-low-01")],
      [fid("F-low-04"), fid("F-low-03")],
    ]);
    expect(group(reversedPlan, "E01 · Flower 0.2x · 优选").filter).toBe(
      "^F-low-02$`^F-low-01$",
    );
    expect(group(reversedPlan, "E01 · Flower 0.2x · 备选").filter).toBe(
      "^F-low-04$`^F-low-03$",
    );

    const reusedWithNewOrder = buildPlan({
      policy: reversedFixture.policy,
      nodes: reversedFixture.nodes,
      observations: {},
      lastVerified: {
        schemaVersion: 1,
        verifiedAt: "2026-12-25T00:00:00Z",
        mainVersion: "v1",
        selections: plan.selections,
      },
      reuseLastVerified: true,
    });
    expect(reusedWithNewOrder.status).toBe("ok");
    expect(
      reusedWithNewOrder.selections.edge01.flowerLowMultiplierTiers,
    ).toEqual([
      [fid("F-low-02"), fid("F-low-01")],
      [fid("F-low-04"), fid("F-low-03")],
    ]);
    expect(group(reusedWithNewOrder, "E01 · Flower 0.2x · 备选").filter).toBe(
      "^F-low-04$`^F-low-03$",
    );

    // When tier 1 has 0 PASS nodes, tier 1 is skipped automatically while tier 2 survives.
    const tier1Down = healthyFixture();
    tier1Down.policy.edge01.flowerLowMultiplierTiers = [
      ["F-low-01", "F-low-02"],
      ["F-low-03", "F-low-04"],
    ];
    mutableObs(tier1Down).connectivity[fid("F-low-01")] = probe("FAIL");
    mutableObs(tier1Down).connectivity[fid("F-low-02")] = probe("FAIL");
    const planTier1Down = buildPlan(tier1Down);
    expect(planTier1Down.status).toBe("ok");
    expect(planTier1Down.guard.baselineAnomaly).toBe(false);
    expect(
      group(planTier1Down, planTier1Down.edges.edge01.groupNames.auto).proxies,
    ).toEqual([
      "E01 · Flower 0.2x · 备选",
      planTier1Down.edges.edge01.groupNames.immFallback,
    ]);
    expect(
      planTier1Down.groups.some((g) => g.name === "E01 · Flower 0.2x · 优选"),
    ).toBe(false);

    // When all tiers have 0 PASS nodes, E01_BASELINE_ANOMALY still fires.
    const allDown = healthyFixture();
    allDown.policy.edge01.flowerLowMultiplierTiers = [
      ["F-low-01", "F-low-02"],
      ["F-low-03", "F-low-04"],
    ];
    for (const name of FLOWER_LOW) {
      mutableObs(allDown).connectivity[fid(name)] = probe("FAIL");
    }
    const planAllDown = buildPlan(allDown);
    expect(planAllDown.guard.baselineAnomaly).toBe(true);
    expect(planAllDown.alerts.map((a) => a.code)).toContain(
      "E01_BASELINE_ANOMALY",
    );
  });

  it("dynamically ranks top-3 countries on all Flower nodes then applies edge03.maxRegularPerCountry and maxImmPerCountry with egress diversity", () => {
    const fixture = healthyFixture();
    fixture.policy.edge03.maxTiers = 3;
    fixture.policy.edge03.maxRegularPerCountry = 3;
    fixture.policy.edge03.maxImmPerCountry = 2;
    // Add 5 pure JP regular Flower nodes (only 3 distinct egress fingerprints,
    // with duplicate egresses having earlier sourceOrder) plus 3 pure JP IMM nodes.
    const jpRegulars = [
      { name: "F-ai-JP-01", order: 100, egress: "jp-eg-a", latency: 40 },
      { name: "F-ai-JP-02", order: 101, egress: "jp-eg-a", latency: 45 },
      { name: "F-ai-JP-03", order: 102, egress: "jp-eg-b", latency: 50 },
      { name: "F-ai-JP-04", order: 103, egress: "jp-eg-b", latency: 55 },
      { name: "F-ai-JP-05", order: 104, egress: "jp-eg-c", latency: 60 },
    ];
    for (const item of jpRegulars) {
      addPureNode(fixture, "flower", item.name, item.order, "JP", item.egress);
      mutableObs(fixture).connectivity[fid(item.name)] = pass({
        latencyMs: item.latency,
      });
    }
    const jpImms = [
      {
        name: "I-ai-JP-01",
        order: 200,
        egress: "jp-imm-a",
        ingress: "imm-entry-a",
      },
      {
        name: "I-ai-JP-02",
        order: 201,
        egress: "jp-imm-a",
        ingress: "imm-entry-a",
      },
      {
        name: "I-ai-JP-03",
        order: 202,
        egress: "jp-imm-b",
        ingress: "imm-entry-b",
      },
    ];
    fixture.policy.candidates.edge03.immByCountry.JP = jpImms.map(
      (i) => i.name,
    );
    for (const item of jpImms) {
      addPureNode(
        fixture,
        "imm",
        item.name,
        item.order,
        "JP",
        item.egress,
        item.ingress,
      );
    }

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    // Country ranking counts ALL 5 JP nodes (before cap), placing JP first,
    // followed dynamically by US (4) and SG (3).
    expect(
      plan.edges.edge03.ranking.map((r) => [r.country, r.flowerHealthy]),
    ).toEqual([
      ["JP", 5],
      ["US", 4],
      ["SG", 3],
    ]);
    expect(plan.selections.edge03.tiers.map((t) => t.country)).toEqual([
      "JP",
      "US",
      "SG",
    ]);
    // Cap = 3 regular picks 3 distinct egress fingerprints (01=a, 03=b, 05=c) in sourceOrder.
    expect(plan.selections.edge03.tiers[0]?.flowerRegular).toEqual([
      fid("F-ai-JP-01"),
      fid("F-ai-JP-03"),
      fid("F-ai-JP-05"),
    ]);
    // Cap = 2 IMM picks distinct egress/ingress (01 and 03).
    expect(plan.selections.edge03.tiers[0]?.immFallback).toEqual([
      iid("I-ai-JP-01"),
      iid("I-ai-JP-03"),
    ]);
  });

  it("supports edge02.fallbackToEdge01 for normal fallback, non-frozen zero-node degradation, and strict breaker fail-closed", () => {
    // 1) Default false keeps original Edge 02 behavior (no Edge 01 references).
    const defaultPlan = buildPlan(healthyFixture());
    expect(defaultPlan.edges.edge02.fallbackToEdge01).toBe(false);
    expect(defaultPlan.edges.edge02.degradedToEdge01).toBe(false);
    expect(
      group(defaultPlan, defaultPlan.edges.edge02.groupNames.auto).proxies,
    ).not.toContain(defaultPlan.edges.edge01.groupNames.auto);
    expect(
      group(defaultPlan, defaultPlan.edges.edge02.groupNames.outer).proxies,
    ).not.toContain(defaultPlan.edges.edge01.groupNames.outer);

    // 2) fallbackToEdge01=true + healthy ad-free nodes -> appends E01 auto & outer.
    const withFallback = healthyFixture();
    withFallback.policy.edge02.fallbackToEdge01 = true;
    const planWithFallback = buildPlan(withFallback);
    expect(planWithFallback.status).toBe("ok");
    expect(planWithFallback.edges.edge02.fallbackToEdge01).toBe(true);
    expect(planWithFallback.edges.edge02.degradedToEdge01).toBe(false);
    expect(
      group(planWithFallback, planWithFallback.edges.edge02.groupNames.auto)
        .proxies,
    ).toEqual([
      planWithFallback.edges.edge02.groupNames.flowerPreferred,
      planWithFallback.edges.edge02.groupNames.flowerBackup,
      planWithFallback.edges.edge02.groupNames.immFallback,
      planWithFallback.edges.edge01.groupNames.auto,
    ]);
    expect(
      group(planWithFallback, planWithFallback.edges.edge02.groupNames.outer)
        .proxies,
    ).toEqual([
      planWithFallback.edges.edge02.groupNames.auto,
      planWithFallback.edges.edge02.groupNames.flowerPreferred,
      planWithFallback.edges.edge02.groupNames.flowerBackup,
      planWithFallback.edges.edge02.groupNames.immFallback,
      planWithFallback.edges.edge01.groupNames.outer,
    ]);

    // 3) fallbackToEdge01=true + 0 ad-free nodes (all FAIL, not tripped) -> degraded, not blocked.
    const zeroAdFree = healthyFixture();
    zeroAdFree.policy.edge02.fallbackToEdge01 = true;
    const ytAllFail = mutableObs(zeroAdFree).youtube;
    for (const key of Object.keys(ytAllFail)) {
      ytAllFail[key] = probe("FAIL");
    }
    const degradedPlan = buildPlan(zeroAdFree);
    expect(degradedPlan.status).toBe("degraded");
    expect(degradedPlan.guard.status).toBe("clear");
    expect(degradedPlan.guard.failClosedEdges).toEqual([]);
    expect(degradedPlan.edges.edge02.effectiveNodes).toBe(0);
    expect(degradedPlan.edges.edge02.degradedToEdge01).toBe(true);
    expect(degradedPlan.alerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "E02_DEGRADED_TO_EDGE01",
          severity: "warning",
          edge: "edge02",
        }),
      ]),
    );
    expect(degradedPlan.alerts.map((a) => a.code)).not.toContain(
      "EDGE_FAIL_CLOSED",
    );
    expect(
      group(degradedPlan, degradedPlan.edges.edge02.groupNames.auto).proxies,
    ).toEqual([degradedPlan.edges.edge01.groupNames.auto]);
    expect(
      group(degradedPlan, degradedPlan.edges.edge02.groupNames.outer).proxies,
    ).toEqual([
      degradedPlan.edges.edge02.groupNames.auto,
      degradedPlan.edges.edge01.groupNames.outer,
    ]);

    // 4) fallbackToEdge01=true + breaker tripped (>50% UNKNOWN) without last-verified -> still strict Fail-Closed.
    const tripped = healthyFixture();
    tripped.policy.edge02.fallbackToEdge01 = true;
    const ytUnknown = mutableObs(tripped).youtube;
    for (const key of Object.keys(ytUnknown)) {
      ytUnknown[key] = probe("UNKNOWN");
    }
    const blockedPlan = buildPlan(tripped);
    expect(blockedPlan.status).toBe("blocked");
    expect(blockedPlan.guard.status).toBe("blocked");
    expect(blockedPlan.guard.frozenEdges).toEqual(["edge02"]);
    expect(blockedPlan.guard.failClosedEdges).toEqual(["edge02"]);
    expect(blockedPlan.edges.edge02.degradedToEdge01).toBe(false);
    expect(blockedPlan.alerts.map((a) => a.code)).toContain("EDGE_FAIL_CLOSED");
    expect(blockedPlan.alerts.map((a) => a.code)).not.toContain(
      "E02_DEGRADED_TO_EDGE01",
    );
  });

  it("renders custom auto icons, Edge 01 tier names, and unnumbered Chinese Edge 03 country names", () => {
    const fixture = healthyFixture();
    fixture.policy.edge01.flowerLowMultiplierTiers = [
      [FLOWER_LOW[0], FLOWER_LOW[1]],
      [FLOWER_LOW[2], FLOWER_LOW[3]],
    ];
    fixture.policy.edge02.fallbackToEdge01 = true;
    fixture.policy.naming.edge01.auto = "⚡ E01 · Main";
    fixture.policy.naming.edge01.flowerLowMultiplierTierNames = [
      "E01 · 优选",
      "E01 · 备选",
    ];
    fixture.policy.naming.edge01.immFallback = "E01 · IMM 备用";
    fixture.policy.naming.edge02.auto = "🍿 E02 · Media";
    fixture.policy.naming.edge02.flowerPreferred = "E02 · 优选";
    fixture.policy.naming.edge02.flowerBackup = "E02 · 备选";
    fixture.policy.naming.edge02.immFallback = "E02 · IMM 备用";
    fixture.policy.naming.edge03.auto = "🌐 E03 · AI";
    fixture.policy.naming.edge03.includeTierNumber = false;
    fixture.policy.naming.edge03.countryLabelStyle = "zh";
    fixture.policy.naming.edge03.flowerLowMultiplierSuffix = "低倍率";
    fixture.policy.naming.edge03.flowerRegularSuffix = "常规";
    fixture.policy.naming.edge03.immFallbackSuffix = "IMM 备用";

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    expect(group(plan, "Edge 01").proxies).toEqual([
      "⚡ E01 · Main",
      "E01 · 优选",
      "E01 · 备选",
      "E01 · IMM 备用",
    ]);
    expect(group(plan, "⚡ E01 · Main").proxies).toEqual([
      "E01 · 优选",
      "E01 · 备选",
      "E01 · IMM 备用",
    ]);
    expect(group(plan, "🍿 E02 · Media").proxies).toEqual([
      "E02 · 优选",
      "E02 · 备选",
      "E02 · IMM 备用",
      "⚡ E01 · Main",
    ]);
    expect(group(plan, "🌐 E03 · AI").proxies).toEqual([
      "E03 · 美国",
      "E03 · 新加坡",
    ]);
    expect(group(plan, "Edge 03").proxies).toEqual([
      "🌐 E03 · AI",
      "E03 · 美国",
      "E03 · 新加坡",
    ]);
    expect(group(plan, "E03 · 美国").proxies).toEqual([
      "E03 · 美国 · 低倍率",
      "E03 · 美国 · IMM 备用",
    ]);
    expect(group(plan, "E03 · 新加坡").proxies).toEqual([
      "E03 · 新加坡 · 常规",
      "E03 · 新加坡 · IMM 备用",
    ]);

    // When includeIcon is enabled and E01/E02 subgroups carry icons, every E0x subgroup shows its icon.
    fixture.policy.naming.edge01.auto = "⚡ E01 · 主力";
    fixture.policy.naming.edge01.flowerLowMultiplierTierNames = [
      "⚡ E01 · 港新 0.2x",
      "⚡ E01 · 美日 0.2x",
    ];
    fixture.policy.naming.edge01.immFallback = "⚡ E01 · IMM 精选";
    fixture.policy.naming.edge02.auto = "🍿 E02 · 去广";
    fixture.policy.naming.edge02.flowerPreferred = "🍿 E02 · Flower 去广";
    fixture.policy.naming.edge02.flowerBackup = "🍿 E02 · Flower 候选";
    fixture.policy.naming.edge02.immFallback = "🍿 E02 · IMM 去广";
    fixture.policy.naming.edge03.auto = "🌐 E03 · 纯净";
    fixture.policy.naming.edge03.includeIcon = true;
    fixture.policy.naming.edge03.immFallbackSuffix = "IMM 精选";
    const iconPlan = buildPlan(fixture);
    expect(group(iconPlan, "Edge 01").proxies).toEqual([
      "⚡ E01 · 主力",
      "⚡ E01 · 港新 0.2x",
      "⚡ E01 · 美日 0.2x",
      "⚡ E01 · IMM 精选",
    ]);
    expect(group(iconPlan, "🍿 E02 · 去广").proxies).toEqual([
      "🍿 E02 · Flower 去广",
      "🍿 E02 · Flower 候选",
      "🍿 E02 · IMM 去广",
      "⚡ E01 · 主力",
    ]);
    expect(group(iconPlan, "Edge 03").proxies).toEqual([
      "🌐 E03 · 纯净",
      "🌐 E03 · 美国",
      "🌐 E03 · 新加坡",
    ]);
    expect(group(iconPlan, "🌐 E03 · 美国").proxies).toEqual([
      "🌐 E03 · 美国 · 低倍率",
      "🌐 E03 · 美国 · IMM 精选",
    ]);
  });

  it("flattens E01/E02/E03 subgroups, attaches E03->E01 fallback, and generates aligned IMM-only UDP groups", () => {
    const fixture = healthyFixture();
    fixture.policy.naming.edge01.auto = "⚡ E01 · 主力";
    fixture.policy.naming.edge01.immFallback = "⚡ E01 · IMM 精选";
    fixture.policy.naming.edge02.auto = "🍿 E02 · 去广";
    fixture.policy.naming.edge02.nodes = "🍿 E02 · 去广节点";
    fixture.policy.naming.edge03.auto = "🌐 E03 · 纯净";
    fixture.policy.naming.edge03.includeTierNumber = false;
    fixture.policy.naming.edge03.includeIcon = true;
    fixture.policy.naming.edge03.countryLabelStyle = "zh";
    fixture.policy.edge01.flowerLowMultiplierTiers = [
      ["F-low-01", "F-low-03"],
      ["F-low-02", "F-low-04"],
    ];
    fixture.policy.edge01.flattenAuto = true;
    fixture.policy.edge02.preferredType = "fallback";
    fixture.policy.edge02.fallbackToEdge01 = true;
    fixture.policy.edge02.flattenNodes = true;
    fixture.policy.edge03.flattenCountryTiers = true;
    fixture.policy.edge03.fallbackToEdge01 = true;
    fixture.policy.udp = {
      enabled: true,
      outerGroup: "UDP 代理",
      auto: "📡 UDP · 自动",
      includeIcon: true,
      countryLabelStyle: "zh",
      directGroup: "DIRECT",
      includeImmProvider: true,
      fallbackToEdge01Imm: true,
    };

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    expect(plan.managed.udpGroup).toBe("UDP 代理");
    expect(plan.managed.hiddenPrefixes).toContain("UDP");

    // Edge 01 flattened: outer has [auto, immFallback], auto is single ordered group, no intermediate tier groups.
    expect(group(plan, "Edge 01").proxies).toEqual([
      "⚡ E01 · 主力",
      "⚡ E01 · IMM 精选",
    ]);
    expect(group(plan, "⚡ E01 · 主力").use).toEqual(["Flower", "ImmTelecom"]);
    expect(group(plan, "⚡ E01 · 主力").filter).toMatch(
      /^\^F-low-01\$`\^F-low-03\$`\^F-low-02\$`\^F-low-04\$`/,
    );
    expect(group(plan, "⚡ E01 · IMM 精选").use).toEqual(["ImmTelecom"]);
    expect(
      plan.groups.some((g) => g.name.includes("Flower 0.2x")),
    ).toBe(false);

    // Edge 02 flattened: auto -> [nodes, E01 auto], outer -> [auto, Edge 01].
    expect(group(plan, "Edge 02").proxies).toEqual([
      "🍿 E02 · 去广",
      "Edge 01",
    ]);
    expect(group(plan, "🍿 E02 · 去广").proxies).toEqual([
      "🍿 E02 · 去广节点",
      "⚡ E01 · 主力",
    ]);
    expect(group(plan, "🍿 E02 · 去广节点").use).toEqual([
      "Flower",
      "ImmTelecom",
    ]);
    expect(group(plan, "🍿 E02 · 去广节点").filter).toContain("`");

    // Edge 03 flattened: 1 ordered fallback group per country, zero grandchild groups, Edge 01 fallback appended.
    expect(group(plan, "Edge 03").proxies).toEqual([
      "🌐 E03 · 纯净",
      "🌐 E03 · 美国",
      "🌐 E03 · 新加坡",
      "Edge 01",
    ]);
    expect(group(plan, "🌐 E03 · 纯净").proxies).toEqual([
      "🌐 E03 · 美国",
      "🌐 E03 · 新加坡",
      "⚡ E01 · 主力",
    ]);
    expect(group(plan, "🌐 E03 · 美国").use).toEqual(["Flower", "ImmTelecom"]);
    expect(group(plan, "🌐 E03 · 美国").filter).toMatch(
      /^\^F-low-01\$`.*\^I-ai-US-01\$/,
    );
    expect(
      plan.groups.some((g) => g.name.includes("美国 · ")),
    ).toBe(false);

    // UDP managed group aligned with E03 country order + IMM-only + E01 IMM fallback.
    expect(group(plan, "UDP 代理").proxies).toEqual([
      "📡 UDP · 自动",
      "📡 UDP · 美国",
      "📡 UDP · 新加坡",
      "⚡ E01 · IMM 精选",
      "DIRECT",
    ]);
    expect(group(plan, "UDP 代理").use).toEqual(["ImmTelecom"]);
    expect(group(plan, "📡 UDP · 自动").proxies).toEqual([
      "📡 UDP · 美国",
      "📡 UDP · 新加坡",
      "⚡ E01 · IMM 精选",
    ]);
    expect(group(plan, "📡 UDP · 美国").use).toEqual(["ImmTelecom"]);
    expect(group(plan, "📡 UDP · 新加坡").use).toEqual(["ImmTelecom"]);
    expect(plan.edges.udp?.tiers.map((t) => t.country)).toEqual(["US", "SG"]);
  });

  it("gracefully degrades Edge 03 to Edge 01 when fallbackToEdge01 is true and no pure nodes exist", () => {
    const fixture = healthyFixture();
    fixture.policy.edge03.fallbackToEdge01 = true;
    const google = fixture.observations.google as Record<
      string,
      ProbeObservation
    >;
    for (const key of Object.keys(google)) {
      google[key] = { state: "FAIL" };
    }
    const plan = buildPlan(fixture);
    expect(plan.status).toBe("degraded");
    expect(plan.edges.edge03.degradedToEdge01).toBe(true);
    expect(plan.alerts.some((a) => a.code === "E03_DEGRADED_TO_EDGE01")).toBe(
      true,
    );
    expect(group(plan, "Edge 03").proxies).toEqual([
      fixture.policy.naming.edge03.auto,
      "Edge 01",
    ]);
    expect(group(plan, fixture.policy.naming.edge03.auto).proxies).toEqual([
      fixture.policy.naming.edge01.auto,
    ]);
  });
});
