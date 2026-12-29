import { createHash } from "node:crypto";
import { parse, parseDocument, isSeq } from "yaml";
import { describe, expect, it } from "vitest";
import {
  makeNodeId,
  extractExistingTopology,
  parseMainSource,
} from "../src/inputs";
import {
  buildPlan,
  type ConnectivityFacts,
  type Plan,
  type ProbeObservation,
} from "../src/planner";
import {
  PlanBlockedError,
  YamlPatchError,
  patchMainYaml,
} from "../src/yaml-patcher";
import {
  FLOWER_LOW,
  healthyFixture,
  node,
  pass,
  type HealthyFixture,
} from "./support/fixtures";

const SPECIAL_LOW = "F-low [01] (a+b).*? #hash";

/**
 * Local-only mock of the authoritative main.source.yaml. Every domain uses a
 * reserved example TLD; nothing here is a real subscription or credential.
 */
const MAIN_SOURCE = `# ===== Edge Builder 测试主配置（全部为占位符） =====
# 本文件是私有权威原稿的本地 Mock，不得替换为真实订阅。
airportPrivateDNS: &airportPrivateDNS
  - https://dns.example/dns-query
  - https://dns2.example/dns-query

# Provider 注释应保留
proxy-providers:
  Flower:
    type: http
    url: https://vault.example/provider/flower/download-token # 占位 Provider
  ImmTelecom:
    type: http
    url: https://vault.example/provider/imm/download-token

dns:
  enable: true
  nameserver-policy:
    "+.example.invalid": *airportPrivateDNS
  proxy-server-nameserver-policy:
    "+.node.example.invalid": *airportPrivateDNS

hosts:
  "imm-entry-a.example.invalid": 198.51.100.10 # 锚点外的注释
  "imm-entry-b.example.invalid": 198.51.100.11

proxy-groups:
  # Edge 01 外层说明（保留）
  - name: Edge 01
    type: select
    icon: https://icons.example.invalid/edge01.png
    exclude-type: ss
    disable-udp: false
    interface-name: eth0
    routing-mark: 101
    exclude-filter: "^legacy-owned$"
    url: https://stale-health.example.invalid/old-e01
    interval: 9
    timeout: 999
    tolerance: 50
    lazy: false
    filter: "^old-e01-filter$"
    proxies: # 地区列表注释
      - "香港" # 香港条目注释
      - "⚡ E01 · 自动主力" # 旧自动项注释
      - "台湾"
    use: [ImmTelecom, Flower] # E01 use 注释

  # 香港地区分组注释
  - name: 香港
    type: select
    proxies: [DIRECT]
    use: [ImmTelecom, Flower] # 香港 use 注释

  - name: 台湾
    type: select
    proxies: [DIRECT]
    use: [ImmTelecom, Flower] # 未在 reorderUse 中，必须保持

  - name: 单选IMM
    type: select
    proxies: [DIRECT]
    use: [ImmTelecom] # 仅单机场，不得补全

  # Edge 02 旧组说明（保留在 map 上）
  - name: Edge 02
    type: fallback
    icon: https://icons.example.invalid/edge02.png
    exclude-type: anytls
    disable-udp: true
    interface-name: eth1
    routing-mark: 202
    exclude-filter: "^must-be-dropped-on-e02$"
    use: [Flower]
    url: https://stale-health.example.invalid/old-e02
    interval: 8
    timeout: 888
    tolerance: 44
    lazy: true
    filter: "^old-e02-filter$"
    proxies:
      - E02 · Flower 去广告优选
      - E02 · 旧子组

  # 旧低倍率组注释（保留）
  - name: E01 · Flower 0.2x
    type: fallback
    proxies: [DIRECT] # 旧定义，将被替换

  # 旧生成但本次不再需要的组，应被清理
  - name: E03 · T2 · JP
    type: fallback
    hidden: true
    proxies: [DIRECT]

# 规则尾注
rules:
  - MATCH,DIRECT # 规则行注释
`;

interface PatcherFixture {
  fixture: HealthyFixture;
  plan: Plan;
}

function patcherFixture(): PatcherFixture {
  const fixture = healthyFixture();
  fixture.policy.candidates.flowerLowMultiplier = [
    ...FLOWER_LOW.slice(0, 3),
    SPECIAL_LOW,
  ];
  fixture.policy.managed.reorderUse = ["Edge 01", "香港", "单选IMM"];
  fixture.nodes.push(node("flower", SPECIAL_LOW, 11));
  const connectivity = fixture.observations.connectivity as unknown as Record<
    string,
    ProbeObservation<ConnectivityFacts>
  >;
  connectivity[makeNodeId("flower", SPECIAL_LOW)] = pass({ latencyMs: 60 });
  fixture.existing = extractExistingTopology(
    parseMainSource(MAIN_SOURCE),
    fixture.policy,
  );
  const plan = buildPlan(fixture);
  expect(plan.status).toBe("ok");
  expect(plan.edges.edge01.preservedGroups).toEqual(["香港", "台湾"]);
  return { fixture, plan };
}

interface LooseGroup {
  name: string;
  type?: string;
  hidden?: boolean;
  icon?: string;
  "exclude-type"?: string;
  "disable-udp"?: boolean;
  "interface-name"?: string;
  "routing-mark"?: number;
  "exclude-filter"?: string;
  proxies?: string[];
  use?: string[];
  filter?: string;
  tolerance?: number;
  url?: string;
  interval?: number;
  timeout?: number;
  lazy?: boolean;
}

function parsedGroups(yaml: string): Map<string, LooseGroup> {
  const raw = parse(yaml) as { "proxy-groups"?: LooseGroup[] };
  const map = new Map<string, LooseGroup>();
  for (const group of raw["proxy-groups"] ?? []) map.set(group.name, group);
  return map;
}

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

describe("yaml-patcher / lossless, controlled, idempotent AST patch", () => {
  it("updates managed groups, preserves comments and &airportPrivateDNS, and is byte-idempotent over two runs", () => {
    const { fixture, plan } = patcherFixture();
    const first = patchMainYaml(MAIN_SOURCE, plan);
    expect(first.changed).toBe(true);

    const out = first.yaml;
    // Non-managed regions, comments, aliases and anchors survive verbatim.
    for (const comment of [
      "# ===== Edge Builder 测试主配置（全部为占位符） =====",
      "# 本文件是私有权威原稿的本地 Mock，不得替换为真实订阅。",
      "# Provider 注释应保留",
      "# 占位 Provider",
      "# 锚点外的注释",
      "# 香港地区分组注释",
      "# 未在 reorderUse 中，必须保持",
      "# 仅单机场，不得补全",
      "# 规则尾注",
      "# 规则行注释",
      "# 旧低倍率组注释（保留）",
      "# 地区列表注释",
      "# 香港条目注释",
      "# 旧自动项注释",
    ]) {
      expect(out).toContain(comment);
    }
    expect(out.match(/&airportPrivateDNS\b/g) ?? []).toHaveLength(1);
    expect(out.match(/\*airportPrivateDNS\b/g) ?? []).toHaveLength(2);
    expect(out).toContain("https://dns.example/dns-query");
    expect(out).toContain("https://dns2.example/dns-query");
    expect(out).toContain(
      "https://vault.example/provider/flower/download-token",
    );
    expect(out).toContain('"+.example.invalid": *airportPrivateDNS');

    const outDoc = parseDocument(out);
    expect(outDoc.errors).toHaveLength(0);
    const anchorNode = outDoc.get("airportPrivateDNS", true);
    expect(isSeq(anchorNode)).toBe(true);
    if (isSeq(anchorNode)) expect(anchorNode.anchor).toBe("airportPrivateDNS");

    const beforeDoc = parseDocument(MAIN_SOURCE);
    expect(beforeDoc.get("hosts", true)).toBeDefined();
    const outJs = parse(out) as Record<string, unknown>;
    expect(outJs.hosts).toEqual({
      "imm-entry-a.example.invalid": "198.51.100.10",
      "imm-entry-b.example.invalid": "198.51.100.11",
    });
    expect(outJs.rules).toEqual(["MATCH,DIRECT"]);

    const groups = parsedGroups(out);
    // Edge 01: auto first, then E01 subgroups, then original region groups; use order fixed.
    expect(groups.get("Edge 01")?.type).toBe("select");
    expect(groups.get("Edge 01")?.proxies).toEqual([
      "⚡ E01 · 自动主力",
      "E01 · Flower 0.2x",
      "E01 · IMM 精选兜底",
      "香港",
      "台湾",
    ]);
    expect(groups.get("Edge 01")?.use).toEqual(["Flower", "ImmTelecom"]);
    expect(groups.get("Edge 01")?.url).toBeUndefined();
    expect(groups.get("Edge 01")?.icon).toBe(
      "https://icons.example.invalid/edge01.png",
    );
    expect(groups.get("Edge 01")?.["exclude-filter"]).toBe("^legacy-owned$");
    expect(groups.get("Edge 01")?.["exclude-type"]).toBe("ss");
    expect(groups.get("Edge 01")?.["disable-udp"]).toBe(false);
    expect(groups.get("Edge 01")?.["interface-name"]).toBe("eth0");
    expect(groups.get("Edge 01")?.["routing-mark"]).toBe(101);
    for (const stale of [
      "interval",
      "timeout",
      "tolerance",
      "lazy",
      "filter",
    ]) {
      expect(
        groups.get("Edge 01")?.[stale as keyof LooseGroup],
      ).toBeUndefined();
    }

    // Explicit use reorder only; undeclared groups and single-provider groups
    // are never silently expanded or rewritten.
    expect(groups.get("香港")?.use).toEqual(["Flower", "ImmTelecom"]);
    expect(out).toContain("# 香港 use 注释");
    expect(groups.get("台湾")?.use).toEqual(["ImmTelecom", "Flower"]);
    expect(groups.get("单选IMM")?.use).toEqual(["ImmTelecom"]);

    // Generated layers: outer select -> automatic fallback -> filtered leaf.
    const auto01 = groups.get("⚡ E01 · 自动主力");
    expect(auto01?.type).toBe("fallback");
    expect(auto01?.hidden).toBe(true);
    expect(auto01?.proxies).toEqual([
      "E01 · Flower 0.2x",
      "E01 · IMM 精选兜底",
    ]);
    const low01 = groups.get("E01 · Flower 0.2x");
    expect(low01?.type).toBe("fallback");
    expect(low01?.hidden).toBe(true);
    expect(low01?.use).toEqual(["Flower"]);
    expect(JSON.stringify(low01?.filter)).toContain("F-low");
    // Exact escaped RE2-compatible alternation, including regex metacharacters
    // that appear in a displayName (brackets, parentheses, +, ., *, ?, #).
    expect(typeof low01?.filter).toBe("string");
    const lowFilter = new RegExp(low01?.filter ?? "");
    for (const name of [...FLOWER_LOW.slice(0, 3), SPECIAL_LOW]) {
      expect(lowFilter.test(name)).toBe(true);
    }
    expect(lowFilter.test("F-low-04")).toBe(false);
    expect(lowFilter.test(`${SPECIAL_LOW} extra`)).toBe(false);
    expect(lowFilter.test("F-ai-SG-01")).toBe(false);

    const auto02 = groups.get("⚡ E02 · 自动去广告");
    expect(auto02?.type).toBe("fallback");
    expect(auto02?.hidden).toBe(true);
    expect(auto02?.proxies).toEqual([
      "E02 · Flower 去广告优选",
      "E02 · Flower 去广告备选",
      "E02 · IMM 去广告兜底",
    ]);
    expect(groups.get("E02 · Flower 去广告优选")?.type).toBe("url-test");
    expect(groups.get("E02 · Flower 去广告优选")?.tolerance).toBe(80);
    expect(groups.get("E02 · Flower 去广告优选")?.hidden).toBe(true);
    expect(groups.get("Edge 02")?.type).toBe("select");
    expect(groups.get("Edge 02")?.proxies).toEqual([
      "⚡ E02 · 自动去广告",
      "E02 · Flower 去广告优选",
      "E02 · Flower 去广告备选",
      "E02 · IMM 去广告兜底",
    ]);
    expect(groups.get("Edge 02")?.hidden).toBeUndefined();
    expect(groups.get("Edge 02")?.use).toBeUndefined();
    expect(groups.get("Edge 02")?.url).toBeUndefined();
    expect(groups.get("Edge 02")?.["exclude-filter"]).toBeUndefined();
    expect(groups.get("Edge 02")?.icon).toBe(
      "https://icons.example.invalid/edge02.png",
    );
    expect(groups.get("Edge 02")?.["exclude-type"]).toBe("anytls");
    expect(groups.get("Edge 02")?.["disable-udp"]).toBe(true);
    expect(groups.get("Edge 02")?.["interface-name"]).toBe("eth1");
    expect(groups.get("Edge 02")?.["routing-mark"]).toBe(202);

    // Edge 03 was absent from the source: all its groups are appended.
    expect(groups.get("Edge 03")?.type).toBe("select");
    expect(groups.get("Edge 03")?.proxies).toEqual([
      "⚡ E03 · 自动AI",
      "E03 · T1 · US",
      "E03 · T2 · SG",
    ]);
    expect(groups.get("E03 · T1 · US")?.proxies).toEqual([
      "E03 · T1 · Flower 低倍率",
      "E03 · T1 · Flower 常规",
      "E03 · T1 · IMM 兜底",
    ]);
    expect(groups.get("E03 · T2 · SG")?.proxies).toEqual([
      "E03 · T2 · Flower 常规",
      "E03 · T2 · IMM 兜底",
    ]);

    // Stale generated group is removed; old filter/proxies are gone.
    expect(groups.has("E03 · T2 · JP")).toBe(false);
    expect(low01?.proxies).toBeUndefined();

    // --- Two consecutive renders: byte-level identical. -------------------
    const second = patchMainYaml(out, plan);
    expect(second.yaml).toBe(out);
    expect(
      Buffer.from(second.yaml, "utf8").equals(Buffer.from(out, "utf8")),
    ).toBe(true);
    expect(sha256(second.yaml)).toBe(sha256(out));
    expect(second.changed).toBe(false);
    expect(second.diff.hasChanges).toBe(false);
    expect(
      second.diff.groups.every((entry) => entry.status === "unchanged"),
    ).toBe(true);

    // A genuinely fresh second round (re-extract topology from the rendered
    // YAML, rebuild plan, patch again) must also be byte-identical.
    const topologyAfter = extractExistingTopology(
      parseMainSource(out),
      fixture.policy,
    );
    const planAfter = buildPlan({ ...fixture, existing: topologyAfter });
    expect(planAfter).toEqual(plan);
    const roundTwo = patchMainYaml(out, planAfter);
    expect(roundTwo.yaml).toBe(out);
    expect(sha256(roundTwo.yaml)).toBe(sha256(out));
  });

  it("preserves the allowlisted non-conflicting fields on all three outer roots, and only those roots", () => {
    const { plan } = patcherFixture();
    const outerFields = [
      "icon: https://icons.example.invalid/root.png",
      "exclude-type: ss",
      "disable-udp: true",
      "interface-name: eth9",
      "routing-mark: 303",
      'exclude-filter: "^edge01-only$"',
    ];
    const source = [
      "proxy-groups:",
      "  - name: Edge 01",
      "    type: select",
      "    proxies: [DIRECT]",
      ...outerFields.map((line) => `    ${line}`),
      "    url: https://stale.example.invalid/e01",
      "  - name: Edge 02",
      "    type: fallback",
      "    proxies: [DIRECT, Edge 01]",
      "    use: [Flower]",
      ...outerFields.map((line) => `    ${line}`),
      '    filter: "^stale-e02$"',
      "  - name: Edge 03",
      "    type: fallback",
      "    proxies: [DIRECT]",
      "    use: [Flower]",
      ...outerFields.map((line) => `    ${line}`),
      "    url: https://stale.example.invalid/e03",
      "  - name: E01 · Flower 0.2x",
      "    type: fallback",
      "    proxies: [DIRECT]",
      "    icon: https://icons.example.invalid/must-be-dropped.png",
      '    exclude-filter: "^hidden-must-not-keep$"',
      "    routing-mark: 999",
      "rules: [MATCH,DIRECT]",
    ].join("\n");
    const first = patchMainYaml(source, plan);
    const groups = parsedGroups(first.yaml);
    for (const name of ["Edge 01", "Edge 02", "Edge 03"]) {
      expect(groups.get(name)?.icon).toBe(
        "https://icons.example.invalid/root.png",
      );
      expect(groups.get(name)?.["exclude-type"]).toBe("ss");
      expect(groups.get(name)?.["disable-udp"]).toBe(true);
      expect(groups.get(name)?.["interface-name"]).toBe("eth9");
      expect(groups.get(name)?.["routing-mark"]).toBe(303);
      expect(groups.get(name)?.type).toBe("select");
      expect(groups.get(name)?.url).toBeUndefined();
      expect(groups.get(name)?.filter).toBeUndefined();
    }
    expect(groups.get("Edge 01")?.["exclude-filter"]).toBe("^edge01-only$");
    expect(groups.get("Edge 02")?.["exclude-filter"]).toBeUndefined();
    expect(groups.get("Edge 03")?.["exclude-filter"]).toBeUndefined();
    expect(groups.get("Edge 02")?.use).toBeUndefined();
    expect(groups.get("Edge 03")?.use).toBeUndefined();
    // Generated hidden groups never inherit any outer presentation fields.
    expect(groups.get("E01 · Flower 0.2x")?.type).toBe("fallback");
    expect(groups.get("E01 · Flower 0.2x")?.icon).toBeUndefined();
    expect(groups.get("E01 · Flower 0.2x")?.["exclude-filter"]).toBeUndefined();
    expect(groups.get("E01 · Flower 0.2x")?.["routing-mark"]).toBeUndefined();
    expect(groups.get("⚡ E01 · 自动主力")?.icon).toBeUndefined();
    expect(groups.get("⚡ E01 · 自动主力")?.["exclude-filter"]).toBeUndefined();
    expect(patchMainYaml(first.yaml, plan).yaml).toBe(first.yaml);
  });

  it("reports a managed-group diff plus explicit use reorders, without touching unrelated groups", () => {
    const { plan } = patcherFixture();
    const result = patchMainYaml(MAIN_SOURCE, plan);
    const groups = new Map(
      result.diff.groups.map((entry) => [entry.name, entry]),
    );
    expect(groups.get("Edge 01")?.status).toBe("changed");
    expect(groups.get("Edge 02")?.status).toBe("changed");
    expect(groups.get("Edge 03")?.status).toBe("added");
    expect(groups.get("E01 · Flower 0.2x")?.status).toBe("changed");
    expect(groups.get("E03 · T2 · JP")?.status).toBe("removed");
    expect(groups.get("E03 · T2 · JP")?.fields.length).toBeGreaterThan(0);
    // The filter's raw node names are present in the internal diff; reporter
    // (not plan/patch) is responsible for default redaction.
    const lowDiff = groups.get("E01 · Flower 0.2x");
    expect(lowDiff?.fields.some((field) => field.field === "filter")).toBe(
      true,
    );

    const hkReorder = result.diff.useReorders.find(
      (entry) => entry.group === "香港",
    );
    expect(hkReorder).toEqual({
      group: "香港",
      before: ["ImmTelecom", "Flower"],
      after: ["Flower", "ImmTelecom"],
      changed: true,
    });
    const single = result.diff.useReorders.find(
      (entry) => entry.group === "单选IMM",
    );
    expect(single?.before).toEqual(["ImmTelecom"]);
    expect(single?.after).toEqual(["ImmTelecom"]);
    expect(single?.changed).toBe(false);
    expect(
      result.diff.useReorders.some((entry) => entry.group === "台湾"),
    ).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it("refuses a blocked (fail-closed) plan and malformed YAML instead of rendering it", () => {
    const fixture = healthyFixture();
    const youtube = fixture.observations.youtube as unknown as Record<
      string,
      ProbeObservation<Record<string, unknown>>
    >;
    for (const key of Object.keys(youtube)) youtube[key] = { state: "FAIL" };
    const blocked = buildPlan(fixture);
    expect(blocked.status).toBe("blocked");
    expect(() => patchMainYaml(MAIN_SOURCE, blocked)).toThrow(PlanBlockedError);

    const { plan } = patcherFixture();
    expect(() => patchMainYaml("proxy-groups: [unterminated", plan)).toThrow(
      YamlPatchError,
    );
    expect(() => patchMainYaml("rules: [MATCH,DIRECT]\n", plan)).toThrow(
      YamlPatchError,
    );
  });

  it("warns (but does not crash) when an explicitly listed reorderUse group is absent", () => {
    const { fixture, plan } = patcherFixture();
    fixture.policy.managed.reorderUse = ["Edge 01", "不存在的组"];
    // Rebuild the plan because managed.reorderUse is copied into plan.json.
    plan.managed.reorderUse = ["Edge 01", "不存在的组"];
    const result = patchMainYaml(MAIN_SOURCE, plan);
    expect(
      result.warnings.some((warning) => warning.includes("不存在的组")),
    ).toBe(true);
    expect(result.yaml).toBe(patchMainYaml(MAIN_SOURCE, plan).yaml);
  });

  it("renders Edge 02 fallbackToEdge01 for both normal and degraded zero-ad-free plans", () => {
    const normal = healthyFixture();
    normal.policy.edge02.fallbackToEdge01 = true;
    normal.existing = extractExistingTopology(
      parseMainSource(MAIN_SOURCE),
      normal.policy,
    );
    const normalPlan = buildPlan(normal);
    const normalPatched = patchMainYaml(MAIN_SOURCE, normalPlan);
    const normalGroups = parsedGroups(normalPatched.yaml);
    expect(normalGroups.get("⚡ E02 · 自动去广告")?.proxies).toEqual([
      "E02 · Flower 去广告优选",
      "E02 · Flower 去广告备选",
      "E02 · IMM 去广告兜底",
      "⚡ E01 · 自动主力",
    ]);
    expect(normalGroups.get("Edge 02")?.proxies).toEqual([
      "⚡ E02 · 自动去广告",
      "E02 · Flower 去广告优选",
      "E02 · Flower 去广告备选",
      "E02 · IMM 去广告兜底",
      "Edge 01",
    ]);

    const degraded = healthyFixture();
    degraded.policy.edge02.fallbackToEdge01 = true;
    const yt = degraded.observations.youtube as unknown as Record<
      string,
      ProbeObservation<Record<string, unknown>>
    >;
    for (const key of Object.keys(yt)) yt[key] = { state: "FAIL" };
    degraded.existing = extractExistingTopology(
      parseMainSource(MAIN_SOURCE),
      degraded.policy,
    );
    const degradedPlan = buildPlan(degraded);
    expect(degradedPlan.status).toBe("degraded");
    const degradedPatched = patchMainYaml(MAIN_SOURCE, degradedPlan);
    const degradedGroups = parsedGroups(degradedPatched.yaml);
    expect(degradedGroups.get("⚡ E02 · 自动去广告")?.proxies).toEqual([
      "⚡ E01 · 自动主力",
    ]);
    expect(degradedGroups.get("Edge 02")?.proxies).toEqual([
      "⚡ E02 · 自动去广告",
      "Edge 01",
    ]);
    expect(degradedPatched.yaml).toBe(
      patchMainYaml(degradedPatched.yaml, degradedPlan).yaml,
    );
  });

  it("cleanly replaces legacy ⚡ E02/E03 and T1/T2 names with custom icons and localized Edge 03 names", () => {
    const initial = patcherFixture();
    const first = patchMainYaml(MAIN_SOURCE, initial.plan);
    expect(parsedGroups(first.yaml).has("⚡ E02 · 自动去广告")).toBe(true);
    expect(parsedGroups(first.yaml).has("⚡ E03 · 自动AI")).toBe(true);
    expect(parsedGroups(first.yaml).has("E03 · T1 · US")).toBe(true);

    const renamed = healthyFixture();
    renamed.policy.naming.edge01.auto = "⚡ E01 · Main";
    renamed.policy.naming.edge02.auto = "🍿 E02 · Media";
    renamed.policy.naming.edge03.auto = "🌐 E03 · AI";
    renamed.policy.naming.edge03.includeTierNumber = false;
    renamed.policy.naming.edge03.countryLabelStyle = "zh";
    renamed.policy.naming.edge03.flowerLowMultiplierSuffix = "低倍率";
    renamed.policy.naming.edge03.flowerRegularSuffix = "常规";
    renamed.policy.naming.edge03.immFallbackSuffix = "IMM 备用";
    renamed.existing = extractExistingTopology(
      parseMainSource(first.yaml),
      renamed.policy,
    );
    const plan = buildPlan(renamed);
    const patched = patchMainYaml(first.yaml, plan);
    const groups = parsedGroups(patched.yaml);

    expect(groups.has("⚡ E02 · 自动去广告")).toBe(false);
    expect(groups.has("⚡ E03 · 自动AI")).toBe(false);
    expect(groups.has("E03 · T1 · US")).toBe(false);
    expect(groups.has("⚡ E01 · Main")).toBe(true);
    expect(groups.has("🍿 E02 · Media")).toBe(true);
    expect(groups.has("🌐 E03 · AI")).toBe(true);
    expect(groups.has("E03 · 美国")).toBe(true);
    expect(groups.has("E03 · 新加坡")).toBe(true);
    expect(groups.get("Edge 03")?.proxies).toEqual([
      "🌐 E03 · AI",
      "E03 · 美国",
      "E03 · 新加坡",
    ]);
    expect(patched.yaml).toBe(patchMainYaml(patched.yaml, plan).yaml);
  });

  it("enhances standalone UDP 代理 in place, preserves its icon, and cleans up stale UDP hidden groups", () => {
    const templateWithUdp = MAIN_SOURCE.replace(
      "  # Edge 02 旧组说明（保留在 map 上）",
      `  - name: UDP 代理
    type: select
    use: [ImmTelecom]
    icon: https://icons.example.invalid/udp.png
  - name: 📡 UDP · 日本
    type: fallback
    hidden: true
    use: [ImmTelecom]
    filter: "^I-JP-OLD$"

  # Edge 02 旧组说明（保留在 map 上）`,
    );
    const fixture = healthyFixture();
    fixture.policy.edge01.flattenAuto = true;
    fixture.policy.edge02.preferredType = "fallback";
    fixture.policy.edge02.fallbackToEdge01 = true;
    fixture.policy.edge02.flattenNodes = true;
    fixture.policy.edge03.flattenCountryTiers = true;
    fixture.policy.edge03.fallbackToEdge01 = true;
    fixture.policy.naming.edge03.includeTierNumber = false;
    fixture.policy.naming.edge03.includeIcon = true;
    fixture.policy.naming.edge03.countryLabelStyle = "zh";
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
    fixture.existing = extractExistingTopology(
      parseMainSource(templateWithUdp),
      fixture.policy,
    );
    const plan = buildPlan(fixture);
    const patched = patchMainYaml(templateWithUdp, plan);
    const groups = parsedGroups(patched.yaml);

    expect(groups.get("UDP 代理")?.icon).toBe(
      "https://icons.example.invalid/udp.png",
    );
    expect(groups.get("UDP 代理")?.proxies).toEqual([
      "📡 UDP · 自动",
      "📡 UDP · 美国",
      "📡 UDP · 新加坡",
      fixture.policy.naming.edge01.immFallback,
      "DIRECT",
    ]);
    expect(groups.has("📡 UDP · 日本")).toBe(false);
    expect(groups.has("📡 UDP · 美国")).toBe(true);
    expect(patched.yaml).toBe(patchMainYaml(patched.yaml, plan).yaml);
  });
});
