import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diagnoseOutcome } from "../src/diagnosis";
import { buildPlan, type LastVerifiedState, type Plan } from "../src/planner";
import { policyFromYaml } from "../src/policy";
import {
  listRunIds,
  pruneOldRuns,
  recordProbeActivity,
  writeLastVerified,
  writePublishReceipt,
  writeRunArtifacts,
} from "../src/state";
import { startConsoleServer } from "../src/console-server";
import { renderConsoleHtml } from "../src/console-ui";
import type { NormalizedNode } from "../src/inputs";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_POLICY_YAML = `
version: 1
providers:
  flower: { name: Flower }
  imm: { name: ImmTelecom }
  order: [flower, imm]
managed:
  groups:
    edge01: Edge 01
    edge02: Edge 02
    edge03: Edge 03
  reorderUse: [Edge 01]
ingresses:
  flower:
    - id: flower-gz
      originalServers: [flower.example.invalid]
  imm:
    - id: imm-a
      originalServers: [imm-a.example.invalid]
    - id: imm-b
      originalServers: [imm-b.example.invalid]
candidates:
  flowerLowMultiplier: [FL-0.2x-A, FL-0.2x-B]
  edge01:
    imm: [IMM-A1, IMM-B1]
  edge02:
    flower: []
    imm: [IMM-RU1]
  edge03:
    flower: []
    immByCountry:
      JP: [IMM-JP1]
`;

function makeNode(
  provider: "flower" | "imm",
  displayName: string,
  server: string,
  sourceOrder: number,
  ingressId: string,
): NormalizedNode {
  return {
    id: `${provider}::${displayName}`,
    provider,
    providerName: provider === "flower" ? "Flower" : "ImmTelecom",
    displayName,
    originalServer: server,
    port: 443,
    protocol: "trojan",
    ingressId,
    configFingerprint: `fp-${provider}-${displayName}`,
    sourceOrder,
  };
}

function sampleNodes(): NormalizedNode[] {
  return [
    makeNode("flower", "FL-0.2x-A", "flower.example.invalid", 0, "flower-gz"),
    makeNode("flower", "FL-0.2x-B", "flower.example.invalid", 1, "flower-gz"),
    makeNode("flower", "FL-RU-01", "flower.example.invalid", 2, "flower-gz"),
    makeNode("flower", "FL-JP-01", "flower.example.invalid", 3, "flower-gz"),
    makeNode("flower", "FL-JP-02", "flower.example.invalid", 4, "flower-gz"),
    makeNode("imm", "IMM-A1", "imm-a.example.invalid", 0, "imm-a"),
    makeNode("imm", "IMM-B1", "imm-b.example.invalid", 1, "imm-b"),
    makeNode("imm", "IMM-RU1", "imm-a.example.invalid", 2, "imm-a"),
    makeNode("imm", "IMM-JP1", "imm-b.example.invalid", 3, "imm-b"),
  ];
}

function sampleLastVerified(): LastVerifiedState {
  return {
    schemaVersion: 1,
    verifiedAt: "2026-12-25T08:00:00.000Z",
    mainVersion: "v-20261225-01",
    selections: {
      edge01: {
        flowerLowMultiplier: ["flower::FL-0.2x-A", "flower::FL-0.2x-B"],
        immFallback: ["imm::IMM-A1", "imm::IMM-B1"],
      },
      edge02: {
        flowerPreferred: ["flower::FL-RU-01"],
        flowerBackup: [],
        immFallback: ["imm::IMM-RU1"],
      },
      edge03: {
        primaryCountry: "JP",
        tiers: [
          {
            tier: 1,
            country: "JP",
            flowerLowMultiplier: [],
            flowerRegular: ["flower::FL-JP-01"],
            immFallback: ["imm::IMM-JP1"],
          },
        ],
      },
    },
  };
}

describe("planner reuseLastVerified mode", () => {
  it("reuses last-verified selections without probes and filters out vanished nodes", () => {
    const policy = policyFromYaml(SAMPLE_POLICY_YAML);
    // Remove FL-0.2x-B from current inventory to verify graceful pruning.
    const nodes = sampleNodes().filter((n) => n.displayName !== "FL-0.2x-B");
    const plan = buildPlan({
      policy,
      nodes,
      observations: {},
      lastVerified: sampleLastVerified(),
      reuseLastVerified: true,
    });

    expect(plan.status).toBe("ok");
    expect(plan.guard.frozenEdges).toEqual([]);
    expect(plan.selections.edge01.flowerLowMultiplier).toEqual([
      "flower::FL-0.2x-A",
    ]);
    expect(plan.selections.edge02.flowerPreferred).toEqual(["flower::FL-RU-01"]);
    expect(plan.selections.edge03.primaryCountry).toBe("JP");
    expect(
      plan.alerts.some((a) => a.code === "REUSED_LAST_VERIFIED_SELECTIONS"),
    ).toBe(true);
    expect(
      plan.alerts.some((a) => a.code === "REUSE_LAST_VERIFIED_NODE_MISSING"),
    ).toBe(true);
  });

  it("blocks when reuseLastVerified is requested without any last-verified state", () => {
    const policy = policyFromYaml(SAMPLE_POLICY_YAML);
    const plan = buildPlan({
      policy,
      nodes: sampleNodes(),
      observations: {},
      lastVerified: null,
      reuseLastVerified: true,
    });

    expect(plan.status).toBe("blocked");
    expect(
      plan.alerts.some((a) => a.code === "REUSE_WITHOUT_LAST_VERIFIED"),
    ).toBe(true);
  });
});

describe("3-bucket failure diagnosis", () => {
  it("classifies tripped probe breaker as network unless structure-change dominates", () => {
    const policy = policyFromYaml(SAMPLE_POLICY_YAML);
    const blockedPlan: Plan = buildPlan({
      policy,
      nodes: sampleNodes(),
      observations: {
        youtube: {
          "flower::FL-RU-01": { state: "UNKNOWN" },
          "flower::FL-JP-01": { state: "UNKNOWN" },
        },
      },
      lastVerified: null,
    });

    const netDiag = diagnoseOutcome({
      errorCode: "PLAN_BLOCKED",
      plan: blockedPlan,
      runId: "run-net",
      probeUnknownReasons: { timeout: 2 },
    });
    expect(netDiag.category).toBe("network");
    expect(netDiag.code).toBe("PROBE_UNKNOWN_BREAKER");
    expect(netDiag.diagnosticBundle).toContain("[Edge Builder 脱敏诊断包]");

    const siteDiag = diagnoseOutcome({
      errorCode: "PLAN_BLOCKED",
      plan: blockedPlan,
      runId: "run-site",
      probeUnknownReasons: { "missing-signals-or-structure-changed": 2 },
    });
    expect(siteDiag.category).toBe("code");
    expect(siteDiag.code).toBe("PROBE_STRUCTURE_MISMATCH");
  });

  it("classifies validation failures as config and redacts URLs/IPs/tokens", () => {
    const diag = diagnoseOutcome({
      errorCode: "VALIDATION_FAILED",
      errorMessage:
        "拉取 https://secret.example.invalid/token_abcdefghijklmnopqrstuvwxyz123456 失败 203.0.113.42",
      validationIssues: [
        {
          layer: "static",
          code: "DANGLING_PROXY_REF",
          group: "我的手写分组",
          message: "引用了不存在的策略组 OldGroup",
        },
      ],
    });
    expect(diag.category).toBe("config");
    expect(diag.diagnosticBundle).not.toContain("secret.example.invalid");
    expect(diag.diagnosticBundle).not.toContain("203.0.113.42");
    expect(diag.diagnosticBundle).toContain("DANGLING_PROXY_REF");
  });

  it("classifies READBACK_MISMATCH as code and CAS_CONFLICT as network", () => {
    expect(diagnoseOutcome({ errorCode: "READBACK_MISMATCH" }).category).toBe(
      "code",
    );
    expect(diagnoseOutcome({ errorCode: "CAS_CONFLICT" }).category).toBe(
      "network",
    );
  });
});

describe("console-server API & authentication", () => {
  it("refuses to start without a passcode unless allowNoAuth is explicitly set", async () => {
    const stateDir = await makeTempDir("eb-console-nopass-");
    await expect(
      startConsoleServer({ stateDir, host: "127.0.0.1", port: 0, passcode: "" }),
    ).rejects.toThrow(/EDGE_CONSOLE_PASSCODE/);
  });

  it("enforces passcode auth, returns checklists with node deltas, runs jobs, and publishes pinned runs", async () => {
    const stateDir = await makeTempDir("eb-console-api-");
    const policy = policyFromYaml(SAMPLE_POLICY_YAML);
    const nodes = sampleNodes();
    const lv = sampleLastVerified();
    await writeLastVerified(stateDir, lv);
    await writePublishReceipt(stateDir, {
      schemaVersion: 1,
      kind: "edge-builder-publish-receipt",
      runId: "20261225T080000Z-prev",
      baselineMainVersion: "v-20261224-09",
      publishedVersionId: "v-20261225-01",
      acceptedAt: "2026-12-25T08:00:00.000Z",
      mainGeneratedSha256: "a".repeat(64),
      readbackSha256: "b".repeat(64),
      dependencyDigests: { flower: "c".repeat(64), imm: "d".repeat(64) },
      mainConfigSyncStatus: "updated",
      readbackVerified: true,
    });

    // Build a new candidate plan where FL-JP-02 is added to Edge 03.
    const nextPlan = buildPlan({
      policy,
      nodes,
      observations: {
        connectivity: {
          "flower::FL-0.2x-A": { state: "PASS", facts: { latencyMs: 65 } },
          "flower::FL-0.2x-B": { state: "PASS", facts: { latencyMs: 72 } },
          "imm::IMM-A1": { state: "PASS", facts: { latencyMs: 88 } },
          "imm::IMM-B1": { state: "PASS", facts: { latencyMs: 91 } },
        },
        youtube: {
          "flower::FL-RU-01": {
            state: "PASS",
            facts: { gl: "RU", premiumUnavailable: true, ttfbMs: 220 },
          },
          "imm::IMM-RU1": {
            state: "PASS",
            facts: { gl: "RU", premiumUnavailable: true, ttfbMs: 310 },
          },
        },
        ipMeta: {
          "flower::FL-JP-01": {
            state: "PASS",
            facts: { country: "JP", egressFingerprint: "fp1", hosting: false, abuserScore: 0.001 },
          },
          "flower::FL-JP-02": {
            state: "PASS",
            facts: { country: "JP", egressFingerprint: "fp2", hosting: false, abuserScore: 0.002 },
          },
          "imm::IMM-JP1": {
            state: "PASS",
            facts: { country: "JP", egressFingerprint: "fp3", hosting: false, abuserScore: 0.003 },
          },
        },
        google: {
          "flower::FL-JP-01": { state: "PASS" },
          "flower::FL-JP-02": { state: "PASS" },
          "imm::IMM-JP1": { state: "PASS" },
        },
        gemini: {
          "flower::FL-JP-01": { state: "PASS" },
          "flower::FL-JP-02": { state: "PASS" },
          "imm::IMM-JP1": { state: "PASS" },
        },
        chatgpt: {
          "flower::FL-JP-01": { state: "PASS" },
          "flower::FL-JP-02": { state: "PASS" },
          "imm::IMM-JP1": { state: "PASS" },
        },
      },
      lastVerified: lv,
    });

    const runId = "20261225T100000Z-next";
    await writeRunArtifacts(stateDir, {
      runId,
      createdAt: "2026-12-25T10:00:00.000Z",
      baselineMainVersion: "v-20261225-01",
      policyVersion: 1,
      planStatus: nextPlan.status,
      inputDigests: {
        policy: "1".repeat(64),
        mainSource: "2".repeat(64),
        providers: { flower: "3".repeat(64), imm: "4".repeat(64) },
      },
      validation: { ok: true, issueCount: 0 },
      artifacts: [
        { path: "plan.json", content: JSON.stringify(nextPlan, null, 2) },
        { path: "report.md", content: "# Mock Report\n\nAll green.\n" },
        { path: "validation.json", content: JSON.stringify({ ok: true, issues: [] }) },
        { path: "diff.json", content: JSON.stringify({ groups: [], useReorders: [], hasChanges: true }) },
      ],
    });

    const invoked: string[][] = [];
    const handle = await startConsoleServer({
      stateDir,
      host: "127.0.0.1",
      port: 0,
      passcode: "secret-pass-42",
      runCommand: async (args) => {
        invoked.push([...args]);
        if (args[0] === "publish") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              command: "publish",
              ok: true,
              runId: args[2],
              publishedVersionId: "v-20261225-02",
            }),
            stderr: "",
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ command: "inspect", ok: true, issues: [] }),
          stderr: "",
        };
      },
    });

    try {
      // Unauthenticated request rejected.
      const unauth = await fetch(`${handle.url}/api/status`);
      expect(unauth.status).toBe(401);

      // Login with wrong passcode rejected.
      const badLogin = await fetch(`${handle.url}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: "wrong-pass" }),
      });
      expect(badLogin.status).toBe(401);

      // Login with valid passcode sets HttpOnly cookie.
      const login = await fetch(`${handle.url}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: "secret-pass-42" }),
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
      expect(cookie).toContain("eb_session=");

      // Fetch status & checklist.
      const statusRes = await fetch(`${handle.url}/api/status`, {
        headers: { Cookie: cookie },
      });
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as {
        ok: boolean;
        runs: Array<{ runId: string }>;
      };
      expect(statusBody.runs[0]?.runId).toBe(runId);

      const runRes = await fetch(`${handle.url}/api/runs/${runId}`, {
        headers: { Cookie: cookie },
      });
      expect(runRes.status).toBe(200);
      const runBody = (await runRes.json()) as {
        run: {
          canPublish: boolean;
          edges: Array<{ edge: string; addedNodes: string[] }>;
        };
      };
      expect(runBody.run.canPublish).toBe(true);
      const e3 = runBody.run.edges.find((e) => e.edge === "edge03");
      expect(e3?.addedNodes).toContain("FL-JP-02");

      // Fetch report.
      const reportRes = await fetch(`${handle.url}/api/runs/${runId}/report`, {
        headers: { Cookie: cookie },
      });
      expect(reportRes.status).toBe(200);
      const reportBody = (await reportRes.json()) as { reportMd: string };
      expect(reportBody.reportMd).toContain("All green.");

      // Publish pinned run (sync mode).
      const pubRes = await fetch(`${handle.url}/api/runs/${runId}/publish`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(pubRes.status).toBe(200);
      expect(invoked).toContainEqual(["publish", "--run", runId]);

      // Publish pinned run (async mode for Cloudflare Worker VPC proxy).
      const asyncPub = await fetch(
        `${handle.url}/api/runs/${runId}/publish?async=1`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer secret-pass-42",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ async: true }),
        },
      );
      expect(asyncPub.status).toBe(202);
      const asyncBody = (await asyncPub.json()) as {
        ok: boolean;
        job: { action: string; status: string; runId: string };
      };
      expect(asyncBody.ok).toBe(true);
      expect(asyncBody.job.action).toBe("publish");
      expect(asyncBody.job.runId).toBe(runId);

      // Wait briefly for the async publish runner to resolve and verify status.
      await new Promise((r) => setTimeout(r, 30));
      const afterAsync = await fetch(`${handle.url}/api/status`, {
        headers: { Authorization: "Bearer secret-pass-42" },
      });
      const afterBody = (await afterAsync.json()) as {
        job: { status: string; publishedVersionId?: string };
      };
      expect(afterBody.job.status).toBe("succeeded");
      expect(afterBody.job.publishedVersionId).toBe("v-20261225-02");

      // One-click sync-main runs --reuse-verified then publishes only when validation passes.
      const syncRes = await fetch(`${handle.url}/api/jobs`, {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-pass-42",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "sync-main" }),
      });
      expect(syncRes.status).toBe(202);
      await new Promise((r) => setTimeout(r, 30));
      expect(invoked).toContainEqual(["run", "--reuse-verified"]);

      // Status reports probeGuard, and consecutive probe jobs inside cooldown return 429.
      const statusWithGuard = await fetch(`${handle.url}/api/status`, {
        headers: { Authorization: "Bearer secret-pass-42" },
      });
      const guardBody = (await statusWithGuard.json()) as {
        probeGuard: {
          immProbeEnabled: boolean;
          globalCooldownMinutes: number;
          globalCooldownRemainingMs: number;
        };
      };
      expect(guardBody.probeGuard.globalCooldownMinutes).toBe(15);
      expect(guardBody.probeGuard.globalCooldownRemainingMs).toBe(0);

      const firstProbe = await fetch(`${handle.url}/api/jobs`, {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-pass-42",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "probe" }),
      });
      expect(firstProbe.status).toBe(202);
      await new Promise((r) => setTimeout(r, 30));

      const secondProbe = await fetch(`${handle.url}/api/jobs`, {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-pass-42",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "probe" }),
      });
      expect(secondProbe.status).toBe(429);
      const cooldownErr = (await secondProbe.json()) as {
        ok: boolean;
        error: { code: string };
      };
      expect(cooldownErr.ok).toBe(false);
      expect(cooldownErr.error.code).toBe("PROBE_COOLDOWN_ACTIVE");

      // Non-probing actions (reuse / inspect) are never blocked by probe cooldown.
      const reuseRes = await fetch(`${handle.url}/api/jobs`, {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-pass-42",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "reuse" }),
      });
      expect(reuseRes.status).toBe(202);
    } finally {
      await handle.close();
    }
  });

  it("prunes old run directories and retains only recent 2 published runs plus latest pending candidate", async () => {
    const stateDir = await makeTempDir("eb-console-prune-");
    const policy = policyFromYaml(SAMPLE_POLICY_YAML);
    const plan = buildPlan({
      policy,
      nodes: sampleNodes(),
      observations: {},
      lastVerified: sampleLastVerified(),
      reuseLastVerified: true,
    });
    const mkRun = (runId: string, createdAt: string) =>
      writeRunArtifacts(stateDir, {
        runId,
        createdAt,
        baselineMainVersion: "v1",
        policyVersion: 1,
        planStatus: plan.status,
        inputDigests: {
          policy: "1".repeat(64),
          mainSource: "2".repeat(64),
          providers: { flower: "3".repeat(64), imm: "4".repeat(64) },
        },
        validation: { ok: true, issueCount: 0 },
        artifacts: [{ path: "plan.json", content: JSON.stringify(plan) }],
      });

    await mkRun("20261220T010000Z-pub1", "2026-12-20T01:00:00.000Z");
    await mkRun("20261221T010000Z-pub2", "2026-12-21T01:00:00.000Z");
    await mkRun("20261222T010000Z-oldcand", "2026-12-22T01:00:00.000Z");
    await mkRun("20261223T010000Z-pub3", "2026-12-23T01:00:00.000Z");
    await mkRun("20261224T010000Z-cand1", "2026-12-24T01:00:00.000Z");
    await mkRun("20261225T010000Z-cand2", "2026-12-25T01:00:00.000Z");

    await writePublishReceipt(stateDir, {
      schemaVersion: 1,
      kind: "edge-builder-publish-receipt",
      runId: "20261223T010000Z-pub3",
      recentPublishedRunIds: [
        "20261223T010000Z-pub3",
        "20261221T010000Z-pub2",
      ],
      baselineMainVersion: "v1",
      publishedVersionId: "v3",
      acceptedAt: "2026-12-23T01:05:00.000Z",
      mainGeneratedSha256: "a".repeat(64),
      readbackSha256: "b".repeat(64),
      dependencyDigests: { flower: "c".repeat(64), imm: "d".repeat(64) },
      mainConfigSyncStatus: "updated",
      readbackVerified: true,
    });

    const removed = await pruneOldRuns(stateDir, {
      keepLatestUnpublished: true,
    });
    expect(removed).toEqual([
      "20261220T010000Z-pub1",
      "20261222T010000Z-oldcand",
      "20261224T010000Z-cand1",
    ]);
    expect(await listRunIds(stateDir)).toEqual([
      "20261221T010000Z-pub2",
      "20261223T010000Z-pub3",
      "20261225T010000Z-cand2",
    ]);

    const handle = await startConsoleServer({
      stateDir,
      host: "127.0.0.1",
      port: 0,
      passcode: "secret-pass-42",
    });
    try {
      const res = await fetch(`${handle.url}/api/status`, {
        headers: { Authorization: "Bearer secret-pass-42" },
      });
      const body = (await res.json()) as {
        runs: Array<{ runId: string; isPublished: boolean; wasPublished?: boolean }>;
        latestRun: { runId: string; edges: Array<{ edge: string }> } | null;
      };
      expect(body.runs.map((r) => [r.runId, r.isPublished, Boolean(r.wasPublished)])).toEqual([
        ["20261225T010000Z-cand2", false, false],
        ["20261223T010000Z-pub3", true, false],
        ["20261221T010000Z-pub2", false, true],
      ]);
      expect(body.latestRun?.runId).toBe("20261225T010000Z-cand2");
      expect(body.latestRun?.edges).toHaveLength(3);
    } finally {
      await handle.close();
    }
  });

  it("blocks probe with 429 PROBE_COOLDOWN_ACTIVE during 24h persistent cooldown even after 15m window, and never exposes --force-probe/--force-imm over HTTP or UI", async () => {
    const stateDir = await makeTempDir("eb-console-guard-");
    const t0 = Date.UTC(2026, 11, 30, 8, 0, 0);
    await recordProbeActivity(stateDir, {
      flowerProbedCount: 8,
      immProbedCount: 4,
      now: t0,
    });

    const invoked: string[][] = [];
    // 2 hours after last probe: 15m anti-misclick window has expired, but both
    // Flower and IMM remain inside their 24h persistent cooldown ledger.
    const handle = await startConsoleServer({
      stateDir,
      host: "127.0.0.1",
      port: 0,
      passcode: "secret-pass-42",
      now: () => new Date(t0 + 2 * 60 * 60_000),
      runCommand: async (args) => {
        invoked.push([...args]);
        return {
          exitCode: 0,
          stdout: JSON.stringify({ command: "inspect", ok: true, issues: [] }),
          stderr: "",
        };
      },
    });

    try {
      const authHeaders = {
        Authorization: "Bearer secret-pass-42",
        "Content-Type": "application/json",
      };

      // Status reflects expired 15m global cooldown but active 22h persistent ledger.
      const statusRes = await fetch(`${handle.url}/api/status`, {
        headers: authHeaders,
      });
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as {
        probeGuard: {
          globalCooldownRemainingMs: number;
          flowerCooldownRemainingMs: number;
          immCooldownRemainingMs: number;
        };
      };
      expect(statusBody.probeGuard.globalCooldownRemainingMs).toBe(0);
      expect(statusBody.probeGuard.flowerCooldownRemainingMs).toBe(
        22 * 60 * 60_000,
      );
      expect(statusBody.probeGuard.immCooldownRemainingMs).toBe(
        22 * 60 * 60_000,
      );

      // Probe is rejected with 429 even if caller attempts to smuggle force flags.
      const blocked = await fetch(`${handle.url}/api/jobs`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "probe",
          forceProbe: true,
          forceImm: true,
          args: ["--force-probe", "--force-imm"],
        }),
      });
      expect(blocked.status).toBe(429);
      const blockedBody = (await blocked.json()) as {
        ok: boolean;
        error: { code: string };
      };
      expect(blockedBody.ok).toBe(false);
      expect(blockedBody.error.code).toBe("PROBE_COOLDOWN_ACTIVE");
      expect(invoked).toEqual([]);

      // CLI-only emergency flags are rejected as invalid actions.
      for (const badAction of [
        "--force-probe",
        "force-probe",
        "--force-imm",
        "force-imm",
      ]) {
        const res = await fetch(`${handle.url}/api/jobs`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ action: badAction }),
        });
        expect(res.status).toBe(400);
      }
      expect(invoked).toEqual([]);

      // Zero-probe reuse & inspect remain unblocked during 24h cooldown.
      const reuseRes = await fetch(`${handle.url}/api/jobs`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ action: "reuse" }),
      });
      expect(reuseRes.status).toBe(202);
      await new Promise((r) => setTimeout(r, 30));
      expect(invoked).toContainEqual(["run", "--reuse-verified"]);

      // Standalone console HTML never exposes CLI-only force bypass flags.
      const consoleHtml = renderConsoleHtml({
        authRequired: true,
        demoMode: false,
      });
      expect(consoleHtml).not.toContain("--force-probe");
      expect(consoleHtml).not.toContain("--force-imm");
    } finally {
      await handle.close();
    }
  });
});
