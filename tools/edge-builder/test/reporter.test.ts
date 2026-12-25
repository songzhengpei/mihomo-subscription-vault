import { describe, expect, it } from "vitest";
import { makeNodeId } from "../src/inputs";
import {
  buildPlan,
  type IpMetaFacts,
  type ProbeObservation,
} from "../src/planner";
import { renderReport, sanitizeUrlForReport } from "../src/reporter";
import { patchMainYaml } from "../src/yaml-patcher";
import { healthyFixture } from "./support/fixtures";

const MOCK_MAIN = [
  "proxy-groups:",
  "  - name: E02 · 旧组",
  "    type: fallback",
  "    hidden: true",
  "    use: [Flower]",
  "    filter: ^(?:secret-node-name)$",
  "    url: https://secret.example.invalid/health?token=FAKE_URL_TOKEN",
  "  - name: 香港",
  "    type: select",
  "    use: [ImmTelecom, Flower]",
  "    proxies: [DIRECT]",
  "rules: [MATCH,DIRECT]",
].join("\n");

function nodeRows(report: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of report.split("\n")) {
    const match = /^\| `([^`]+)` \|/.exec(line);
    if (match?.[1]) rows.set(match[1], line);
  }
  return rows;
}

describe("reporter / evidence-preserving Markdown with strict secret redaction", () => {
  it("keeps displayName, airport, country, TTFB, four-state conclusions, reasons and managed-group diff visible", () => {
    const fixture = healthyFixture();
    fixture.policy.healthCheck.url =
      "https://health.example.invalid/check?token=FAKE_HEALTH_TOKEN";

    // Raw evidence / extra fields that must never be rendered, even though the
    // reporter gets the full observations object.
    const ipMeta = fixture.observations.ipMeta as unknown as Record<
      string,
      ProbeObservation<IpMetaFacts>
    >;
    const low1 = ipMeta[makeNodeId("flower", "F-low-01")];
    if (!low1) throw new Error("fixture node missing");
    low1.evidence = {
      rawExceptionBody: "RAW_EXCEPTION_BODY_SENTINEL",
      subscriptionUrl:
        "https://sub.example.invalid/api/v1/client/subscribe?token=FAKE_SUB_TOKEN",
      dedicatedDoh:
        "https://private-doh.example.invalid/dns-query?token=FAKE_DOH_TOKEN",
      password: "FAKE_PASSWORD_SENTINEL",
      uuid: "11111111-2222-3333-4444-555555555555",
      egressIp: "203.0.113.77",
    };
    (low1.facts as unknown as Record<string, unknown>).egressIp =
      "203.0.113.77";
    const policyRecord = fixture.policy as unknown as Record<string, unknown>;
    policyRecord.subscriptionUrl =
      "https://sub.example.invalid/api/v1/client/subscribe?token=FAKE_SUB_TOKEN";
    policyRecord.dedicatedDoh =
      "https://private-doh.example.invalid/dns-query?token=FAKE_DOH_TOKEN";

    const plan = buildPlan(fixture);
    expect(plan.status).toBe("ok");
    const patch = patchMainYaml(MOCK_MAIN, plan);
    expect(patch.diff.hasChanges).toBe(true);

    const reportOptions = {
      plan,
      policy: fixture.policy,
      nodes: fixture.nodes,
      observations: fixture.observations,
      diff: patch.diff,
      extraWarnings: ["示例补丁警告"],
    };
    const report = renderReport(reportOptions);

    expect(report).toContain("# Edge Builder 报告");
    expect(report).toContain("状态：**OK**");
    expect(report).toContain("Edge 01 · 主力日常");
    expect(report).toContain("Edge 02 · YouTube 去广告");
    expect(report).toContain("Edge 03 · AI 与 Google");
    expect(report).toContain("## 逐节点观测与淘汰原因");
    expect(report).toContain("## 探针四态统计");
    expect(report).toContain("## 托管组 Diff");
    expect(report).toContain("### 变更的托管策略组");
    expect(report).toContain("示例补丁警告");

    // Node names and airport-prefixed labels are no longer pseudonymized.
    expect(report).toContain("Flower/F-low-01");
    expect(report).toContain("ImmTelecom/I-e01-a1");
    for (const visible of [
      "F-low-01",
      "F-yt-RU-fast",
      "F-yt-RU-slow",
      "F-yt-IT-ads",
      "I-e01-a1",
      "I-e01-a2",
      "I-ai-US-01",
      "I-ai-SG-01",
    ]) {
      expect(report).toContain(visible);
    }

    // Per-node structured facts stay visible.
    const rows = nodeRows(report);
    const lowRow = rows.get("F-low-01");
    expect(lowRow).toBeDefined();
    expect(lowRow).toContain("| Flower |");
    expect(lowRow).toContain("| US |");
    expect(lowRow).toContain("connectivity=PASS");
    expect(lowRow).toContain("ipMeta=PASS");
    expect(lowRow).toContain("google=PASS");
    expect(lowRow).toContain("gemini=PASS");
    expect(lowRow).toContain("chatgpt=PASS");
    expect(lowRow).toContain("入选：E01 · Flower 0.2x");
    expect(lowRow).toContain("E03 · T1 · Flower 低倍率");

    const sgRow = rows.get("F-ai-SG-01");
    expect(sgRow).toBeDefined();
    expect(sgRow).toContain("| SG |");

    const fastRow = rows.get("F-yt-RU-fast");
    expect(fastRow).toBeDefined();
    expect(fastRow).toContain("| 120 ms |");
    expect(fastRow).toContain("youtube=PASS");
    expect(fastRow).toContain("入选：E02 · Flower 去广告优选");

    const slowRow = rows.get("F-yt-RU-slow");
    expect(slowRow).toBeDefined();
    expect(slowRow).toContain("| 1300 ms |");
    expect(slowRow).toContain("未入选：E02：TTFB 1300 ms > maxTtfbMs 1200 ms");

    const adsRow = rows.get("F-yt-IT-ads");
    expect(adsRow).toBeDefined();
    expect(adsRow).toContain("| YT:IT |");
    expect(adsRow).toContain("youtube=FAIL");
    expect(adsRow).toContain("未入选：E02：youtube=FAIL");

    const unpickedImmRow = rows.get("I-e01-a2");
    expect(unpickedImmRow).toBeDefined();
    expect(unpickedImmRow).toContain("| 30 ms |");
    expect(unpickedImmRow).toContain(
      "未入选：E01 IMM：未进入 4 个多样性择优名额",
    );

    // Managed-group diff now shows the raw filter (displayNames) and sanitized
    // health-check URLs; the old secret-looking filter name is a displayName
    // placeholder and must be visible too.
    expect(report).toContain("^(?:");
    expect(report).toContain("secret-node-name");
    expect(report).toContain("E01 · Flower 0.2x");
    expect(report).toContain("`filter`:");
    expect(report).toContain("https://health.example.invalid/check");
    expect(report).toContain("https://secret.example.invalid/health");
    expect(report).toContain("?<redacted-query>");

    // Strict secret redaction only: none of these may leak.
    for (const secret of [
      "FAKE_HEALTH_TOKEN",
      "FAKE_URL_TOKEN",
      "FAKE_DOH_TOKEN",
      "FAKE_SUB_TOKEN",
      "RAW_EXCEPTION_BODY_SENTINEL",
      "FAKE_PASSWORD_SENTINEL",
      "11111111-2222-3333-4444-555555555555",
      "203.0.113.77",
      "private-doh.example.invalid",
      "sub.example.invalid/api/v1/client/subscribe",
    ]) {
      expect(report).not.toContain(secret);
    }
    for (const originalServer of new Set(
      fixture.nodes.map((node) => node.originalServer),
    )) {
      expect(report).not.toContain(originalServer);
    }
    expect(report).toContain("仅严格隐藏");
    expect(report).toContain("TTFB 延迟");

    // Deterministic rendering for identical context.
    expect(renderReport(reportOptions)).toBe(report);
  });

  it("shows YT:<gl> country fallback and the country ranking tie-breakers", () => {
    const fixture = healthyFixture();
    const ipMeta = fixture.observations.ipMeta as Record<
      string,
      ProbeObservation<IpMetaFacts>
    >;
    for (const name of ["F-low-01", "F-low-02", "F-low-03", "F-low-04"]) {
      const observation = ipMeta[makeNodeId("flower", name)];
      if (!observation?.facts) throw new Error("fixture US metadata missing");
      observation.facts = {
        ...observation.facts,
        hosting: false,
        abuserScore: 0.12,
      };
    }
    for (const name of ["F-ai-SG-01", "F-ai-SG-02", "F-ai-SG-03"]) {
      const observation = ipMeta[makeNodeId("flower", name)];
      if (!observation?.facts) throw new Error("fixture SG metadata missing");
      observation.facts = {
        ...observation.facts,
        hosting: true,
        abuserScore: 0.3,
      };
    }
    const plan = buildPlan(fixture);
    const report = renderReport({
      plan,
      policy: fixture.policy,
      nodes: fixture.nodes,
      observations: fixture.observations,
    });
    expect(report).toContain(
      "Flower 高纯净 4 个，独立出口指纹 2 个（缺指纹 0 个），住宅型(hosting=false) 4 个，平均 abuserScore 0.120",
    );
    expect(report).toContain(
      "Flower 高纯净 3 个，独立出口指纹 3 个（缺指纹 0 个），住宅型(hosting=false) 0 个，平均 abuserScore 0.300",
    );
    const adsRow = nodeRows(report).get("F-yt-IT-ads");
    expect(adsRow).toContain("| YT:IT |");
    expect(nodeRows(report).get("F-yt-RU-fast")).toContain("| YT:RU |");
  });

  it("sanitizes URL credentials, query tokens and subscription/DoH-looking paths", () => {
    expect(sanitizeUrlForReport("https://cp.cloudflare.com/generate_204")).toBe(
      "https://cp.cloudflare.com/generate_204",
    );
    expect(
      sanitizeUrlForReport(
        "https://user:password@health.example.invalid/check?token=abc#frag",
      ),
    ).toBe("https://health.example.invalid/check?<redacted-query>");
    expect(
      sanitizeUrlForReport(
        "https://sub.example.invalid/api/v1/client/subscribe?token=abc",
      ),
    ).toBe("<redacted: subscription URL>");
    expect(sanitizeUrlForReport("https://doh.example.invalid/dns-query")).toBe(
      "<redacted: DoH URL>",
    );
    expect(
      sanitizeUrlForReport(
        "https://health.example.invalid/path/ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
      ),
    ).toContain("<redacted>");
    expect(sanitizeUrlForReport("not a url")).toBe("<redacted: invalid URL>");
  });

  it("renders a blocked plan clearly with its evidence-backed node details", () => {
    const fixture = healthyFixture();
    const youtube = fixture.observations.youtube as unknown as Record<
      string,
      ProbeObservation<Record<string, unknown>>
    >;
    for (const key of Object.keys(youtube)) youtube[key] = { state: "FAIL" };
    const blocked = buildPlan(fixture);
    expect(blocked.status).toBe("blocked");
    const report = renderReport({
      plan: blocked,
      policy: fixture.policy,
      nodes: fixture.nodes,
      observations: fixture.observations,
    });
    expect(report).toContain("BLOCKED（Fail-Closed）");
    expect(report).toContain("EDGE_FAIL_CLOSED");
    expect(report).toContain("本次未提供补丁 Diff");
    expect(report).toContain("F-low-01");
    expect(report).toContain("youtube=FAIL");
    expect(report).toContain("未入选：E02：youtube=FAIL");
  });

  it("renders Edge 02 fallbackToEdge01 targets and degraded zero-node alert cleanly", () => {
    const normal = healthyFixture();
    normal.policy.edge02.fallbackToEdge01 = true;
    const normalPlan = buildPlan(normal);
    const normalReport = renderReport({
      plan: normalPlan,
      policy: normal.policy,
      nodes: normal.nodes,
      observations: normal.observations,
    });
    expect(normalReport).toContain("主力兜底 fallbackToEdge01：已启用");
    expect(normalReport).toContain("`⚡ E01 · 自动主力`");
    expect(normalReport).toContain("末尾兜底 `Edge 01`");

    const degraded = healthyFixture();
    degraded.policy.edge02.fallbackToEdge01 = true;
    const yt = degraded.observations.youtube as unknown as Record<
      string,
      ProbeObservation<Record<string, unknown>>
    >;
    for (const key of Object.keys(yt)) yt[key] = { state: "FAIL" };
    const degradedPlan = buildPlan(degraded);
    const degradedReport = renderReport({
      plan: degradedPlan,
      policy: degraded.policy,
      nodes: degraded.nodes,
      observations: degraded.observations,
    });
    expect(degradedReport).toContain("DEGRADED");
    expect(degradedReport).toContain("E02_DEGRADED_TO_EDGE01");
    expect(degradedReport).toContain("已触发零去广告节点降级");
    expect(degradedReport).toContain("`⚡ E02 · 自动去广告` → `⚡ E01 · 自动主力`");
  });
});
