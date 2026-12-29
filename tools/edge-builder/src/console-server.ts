import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import {
  DEFAULT_FLOWER_COOLDOWN_HOURS,
  DEFAULT_FLOWER_PROBE_ENABLED,
  DEFAULT_IMM_COOLDOWN_HOURS,
  DEFAULT_IMM_MAX_NODES_PER_RUN,
  DEFAULT_IMM_PROBE_ENABLED,
  policyFromYaml,
} from "./policy";
import {
  evaluateCooldownRemainingMs,
  getRecentPublishedRunIds,
  inspectRunLock,
  listRunIds,
  MAX_PUBLISHED_RUNS,
  readLastVerified,
  readProbeCooldown,
  readPublishReceipt,
  readRunArtifactText,
  readRunManifest,
  type PublishReceipt,
  type RunManifest,
} from "./state";
import type { LastVerifiedState, Plan, PlannerSelections } from "./planner";
import type { ManagedGroupDiff } from "./yaml-patcher";
import type { ValidationIssue } from "./validator";
import { diagnoseOutcome, type DiagnosisSummary } from "./diagnosis";
import {
  renderConsoleHtml,
  renderConsoleIconSvg,
  renderManifestJson,
} from "./console-ui";

export type ConsoleJobAction =
  | "probe"
  | "reuse"
  | "inspect"
  | "publish"
  | "sync-main";

export interface ConsoleCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type ConsoleCommandRunner = (
  args: readonly string[],
) => Promise<ConsoleCommandResult>;

export interface ProbeGuardStatus {
  flowerProbeEnabled: boolean;
  flowerCooldownHours: number;
  lastFlowerProbeAt: string | null;
  flowerCooldownUntil: string | null;
  flowerCooldownRemainingMs: number;
  immProbeEnabled: boolean;
  immMaxNodesPerRun: number;
  immCooldownHours: number;
  lastImmProbeAt: string | null;
  immCooldownUntil: string | null;
  immCooldownRemainingMs: number;
  lastProbeAt: string | null;
  globalCooldownMinutes: number;
  globalCooldownRemainingMs: number;
}

export interface ConsoleServerOptions {
  stateDir: string;
  policyPath?: string;
  /** Minimum interval between consecutive UI-triggered probe jobs (default 15 minutes). */
  globalProbeCooldownMs?: number;
  host?: string;
  port?: number;
  passcode?: string;
  allowNoAuth?: boolean;
  requireGid?: number;
  /** Optional override for tests or demo mode. */
  runCommand?: ConsoleCommandRunner;
  /** Optional demo mode: handles publish/jobs against fixture runs cleanly. */
  demoMode?: boolean;
  now?: () => Date;
}

export interface ActiveJobState {
  id: string;
  action: ConsoleJobAction;
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  finishedAt?: string;
  runId?: string;
  publishedVersionId?: string;
  acceptedAt?: string;
  inspectReport?: unknown;
  diagnosis?: DiagnosisSummary;
  message?: string;
}

export interface EdgeChecklistItem {
  edge: "edge01" | "edge02" | "edge03";
  title: string;
  subtitle: string;
  effectiveNodes: number;
  frozen: boolean;
  degraded: boolean;
  groups: Array<{
    label: string;
    nodes: string[];
  }>;
  addedNodes: string[];
  removedNodes: string[];
  metaLines: string[];
}

export interface RunChecklistResponse {
  runId: string;
  createdAt: string;
  planStatus: Plan["status"];
  validationOk: boolean;
  previewOnly: boolean;
  baselineMainVersion: string | null;
  mode: "probe" | "reuse" | "cache";
  isPublished: boolean;
  canPublish: boolean;
  edges: EdgeChecklistItem[];
  alerts: Plan["alerts"];
  probeStats: Plan["guard"]["probes"];
  diff: ManagedGroupDiff | null;
  validationIssues: ValidationIssue[];
  diagnosis: DiagnosisSummary | null;
}

export interface RunListItem {
  runId: string;
  createdAt: string;
  planStatus: Plan["status"];
  validationOk: boolean;
  previewOnly: boolean;
  isPublished: boolean;
  wasPublished?: boolean;
  issueCount: number;
}

const SESSION_COOKIE_NAME = "eb_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_LISTED_RUNS = 10;

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqualText(a: string, b: string): boolean {
  return timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

function displayNodeName(id: string): string {
  const sep = id.indexOf("::");
  return sep >= 0 ? id.slice(sep + 2) : id;
}

function flattenEdgeIds(
  selections: Partial<PlannerSelections> | undefined,
  edge: "edge01" | "edge02" | "edge03",
): string[] {
  if (!selections) return [];
  if (edge === "edge01" && selections.edge01) {
    return [
      ...new Set([
        ...(selections.edge01.flowerLowMultiplier ?? []),
        ...(selections.edge01.immFallback ?? []),
      ]),
    ];
  }
  if (edge === "edge02" && selections.edge02) {
    return [
      ...new Set([
        ...(selections.edge02.flowerPreferred ?? []),
        ...(selections.edge02.flowerBackup ?? []),
        ...(selections.edge02.immFallback ?? []),
      ]),
    ];
  }
  if (edge === "edge03" && selections.edge03) {
    const out: string[] = [];
    for (const tier of selections.edge03.tiers ?? []) {
      out.push(
        ...(tier.flowerLowMultiplier ?? []),
        ...(tier.flowerRegular ?? []),
        ...(tier.immFallback ?? []),
      );
    }
    return [...new Set(out)];
  }
  return [];
}

function diffNodeIds(
  current: readonly string[],
  baseline: readonly string[] | null,
): { addedNodes: string[]; removedNodes: string[] } {
  if (!baseline) return { addedNodes: [], removedNodes: [] };
  const currentSet = new Set(current);
  const baselineSet = new Set(baseline);
  const addedNodes = current
    .filter((id) => !baselineSet.has(id))
    .map(displayNodeName);
  const removedNodes = baseline
    .filter((id) => !currentSet.has(id))
    .map(displayNodeName);
  return { addedNodes, removedNodes };
}

function buildEdgeChecklists(
  plan: Plan,
  baselineSelections: Partial<PlannerSelections> | null,
): EdgeChecklistItem[] {
  const e1 = plan.edges.edge01;
  const s1 = plan.selections.edge01;
  const e1Groups: Array<{ label: string; nodes: string[] }> = [];
  if (
    e1.flowerLowMultiplierTiers?.length &&
    s1.flowerLowMultiplierTiers?.length
  ) {
    e1.flowerLowMultiplierTiers.forEach((tier, idx) => {
      const ids = s1.flowerLowMultiplierTiers?.[idx] ?? [];
      if (ids.length > 0) {
        e1Groups.push({
          label: tier.name,
          nodes: ids.map(displayNodeName),
        });
      }
    });
  } else if (s1.flowerLowMultiplier.length > 0) {
    e1Groups.push({
      label: e1.groupNames.flowerLowMultiplier,
      nodes: s1.flowerLowMultiplier.map(displayNodeName),
    });
  }
  if (s1.immFallback.length > 0) {
    e1Groups.push({
      label: e1.groupNames.immFallback,
      nodes: s1.immFallback.map(displayNodeName),
    });
  }
  const e1Diff = diffNodeIds(
    flattenEdgeIds(plan.selections, "edge01"),
    baselineSelections ? flattenEdgeIds(baselineSelections, "edge01") : null,
  );
  const e1Meta: string[] = [];
  if (e1.ingressCoverage.confirmedIngressIds.length > 0) {
    e1Meta.push(
      `IMM 入口覆盖：${e1.ingressCoverage.confirmedIngressIds.length} 个`,
    );
  }

  const e2 = plan.edges.edge02;
  const s2 = plan.selections.edge02;
  const e2Groups: Array<{ label: string; nodes: string[] }> = [];
  if (s2.flowerPreferred.length > 0) {
    e2Groups.push({
      label: e2.groupNames.flowerPreferred,
      nodes: s2.flowerPreferred.map(displayNodeName),
    });
  }
  if (s2.flowerBackup.length > 0) {
    e2Groups.push({
      label: e2.groupNames.flowerBackup,
      nodes: s2.flowerBackup.map(displayNodeName),
    });
  }
  if (s2.immFallback.length > 0) {
    e2Groups.push({
      label: e2.groupNames.immFallback,
      nodes: s2.immFallback.map(displayNodeName),
    });
  }
  const e2Diff = diffNodeIds(
    flattenEdgeIds(plan.selections, "edge02"),
    baselineSelections ? flattenEdgeIds(baselineSelections, "edge02") : null,
  );
  const e2Meta: string[] = [];
  if (e2.ttfb.minMs !== null && e2.ttfb.maxMs !== null) {
    e2Meta.push(`TTFB ${e2.ttfb.minMs}–${e2.ttfb.maxMs} ms`);
  }
  if (e2.degradedToEdge01) {
    e2Meta.push("已按策略降级兜底至 Edge 01");
  }

  const e3 = plan.edges.edge03;
  const s3 = plan.selections.edge03;
  const e3Groups: Array<{ label: string; nodes: string[] }> = [];
  for (const tier of s3.tiers) {
    const planTier = e3.tiers.find((t) => t.tier === tier.tier);
    const tierTitle = planTier?.groupName ?? `T${tier.tier} · ${tier.country}`;
    const tierNodes = [
      ...tier.flowerLowMultiplier,
      ...tier.flowerRegular,
      ...tier.immFallback,
    ].map(displayNodeName);
    if (tierNodes.length > 0) {
      e3Groups.push({
        label: tierTitle,
        nodes: tierNodes,
      });
    }
  }
  const e3Diff = diffNodeIds(
    flattenEdgeIds(plan.selections, "edge03"),
    baselineSelections ? flattenEdgeIds(baselineSelections, "edge03") : null,
  );
  const e3Meta: string[] = [];
  if (e3.hysteresis.selectedPrimary) {
    e3Meta.push(
      `主选地区：${e3.hysteresis.selectedPrimary}${e3.hysteresis.keptPrevious ? "（保持稳定）" : ""}`,
    );
  }
  if (e3.degradedIpMeta > 0) {
    e3Meta.push(`${e3.degradedIpMeta} 个节点 IP 元数据降级`);
  }
  if (e3.degradedToEdge01) {
    e3Meta.push("已按策略降级兜底至 Edge 01");
  }

  return [
    {
      edge: "edge01",
      title: e1.groupNames.outer,
      subtitle: "主力低倍率与双入口兜底",
      effectiveNodes: e1.effectiveNodes,
      frozen: e1.frozen,
      degraded: e1.frozen,
      groups: e1Groups,
      ...e1Diff,
      metaLines: e1Meta,
    },
    {
      edge: "edge02",
      title: e2.groupNames.outer,
      subtitle: "流媒体无广告优选",
      effectiveNodes: e2.effectiveNodes,
      frozen: e2.frozen,
      degraded: e2.frozen || Boolean(e2.degradedToEdge01),
      groups: e2Groups,
      ...e2Diff,
      metaLines: e2Meta,
    },
    {
      edge: "edge03",
      title: e3.groupNames.outer,
      subtitle: "AI 与 Google 高纯净线路",
      effectiveNodes: e3.effectiveNodes,
      frozen: e3.frozen,
      degraded: e3.frozen || e3.degradedIpMeta > 0,
      groups: e3Groups,
      ...e3Diff,
      metaLines: e3Meta,
    },
  ];
}

function parseJsonSafe(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Handle trailing JSON block after diagnostic log lines.
    const start = trimmed.lastIndexOf("\n{");
    if (start >= 0) {
      try {
        return JSON.parse(trimmed.slice(start + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createDefaultCommandRunner(): ConsoleCommandRunner {
  return (args: readonly string[]) =>
    new Promise((resolvePromise) => {
      const entry = process.argv[1];
      const child = spawn(process.execPath, [entry!, ...args], {
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      const cap = (prev: string, chunk: Buffer) => {
        const next = prev + chunk.toString("utf8");
        return next.length > 256_000 ? next.slice(-256_000) : next;
      };
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout = cap(stdout, chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = cap(stderr, chunk);
      });
      child.on("error", (err) => {
        resolvePromise({
          exitCode: 1,
          stdout,
          stderr: JSON.stringify({
            ok: false,
            error: { code: "INTERNAL_ERROR", message: err.message },
          }),
        });
      });
      child.on("close", (code) => {
        resolvePromise({
          exitCode: code ?? 1,
          stdout,
          stderr,
        });
      });
    });
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new Error("BODY_TOO_LARGE");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks, total).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": String(Buffer.byteLength(body)),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  cacheControl = "no-store",
): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Content-Length": String(Buffer.byteLength(body)),
  });
  res.end(body);
}

function safeRunId(raw: string): string | null {
  const decoded = decodeURIComponent(raw);
  if (!/^[A-Za-z0-9._-]+$/.test(decoded) || decoded.includes("..")) {
    return null;
  }
  return decoded;
}

export interface ConsoleServerHandle {
  server: Server;
  url: string;
  close: () => Promise<void>;
}

export async function startConsoleServer(
  options: ConsoleServerOptions,
): Promise<ConsoleServerHandle> {
  const authEnabled = options.allowNoAuth !== true;
  const passcode = (options.passcode ?? "").trim();
  if (authEnabled && passcode.length < 6) {
    throw new Error(
      "EDGE_CONSOLE_PASSCODE 未设置或长度不足 6 位，拒绝无鉴权启动控制台。",
    );
  }
  const sessionSecret = createHmac("sha256", randomBytes(32))
    .update(passcode || "local-preview")
    .digest();
  const signSession = (exp: number): string => {
    const payload = `v1.${exp}`;
    const sig = createHmac("sha256", sessionSecret)
      .update(payload)
      .digest("base64url");
    return `${payload}.${sig}`;
  };
  const verifySession = (token: string | undefined): boolean => {
    if (!authEnabled) return true;
    if (!token) return false;
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== "v1") return false;
    const exp = Number(parts[1]);
    if (!Number.isSafeInteger(exp) || exp < Date.now()) return false;
    const expected = signSession(exp);
    return safeEqualText(token, expected);
  };
  const isAuthenticated = (req: IncomingMessage): boolean => {
    if (!authEnabled) return true;
    const authHeader = req.headers.authorization ?? "";
    if (authHeader.startsWith("Bearer ")) {
      const candidate = authHeader.slice("Bearer ".length).trim();
      if (candidate && safeEqualText(candidate, passcode)) return true;
    }
    const cookies = parseCookies(req.headers.cookie);
    return verifySession(cookies[SESSION_COOKIE_NAME]);
  };

  const runCommand = options.runCommand ?? createDefaultCommandRunner();
  const nowFn = options.now ?? (() => new Date());
  const stateDir = options.stateDir;
  const policyPath =
    options.policyPath ?? resolve(stateDir, "../private/policy.yaml");
  const globalProbeCooldownMs =
    options.globalProbeCooldownMs ?? 15 * 60_000;
  let activeJob: ActiveJobState | null = null;
  let publishedRunOverride: string | null = null;
  let lastProbeTriggeredAtMs: number | null = null;

  async function readProbeGuardStatus(): Promise<ProbeGuardStatus> {
    let flowerProbeEnabled = DEFAULT_FLOWER_PROBE_ENABLED;
    let flowerCooldownHours = DEFAULT_FLOWER_COOLDOWN_HOURS;
    let immProbeEnabled = DEFAULT_IMM_PROBE_ENABLED;
    let immMaxNodesPerRun = DEFAULT_IMM_MAX_NODES_PER_RUN;
    let immCooldownHours = DEFAULT_IMM_COOLDOWN_HOURS;
    try {
      const yaml = await readFile(policyPath, "utf8");
      const policy = policyFromYaml(yaml);
      flowerProbeEnabled = policy.probes.flower.enabled;
      flowerCooldownHours = policy.probes.flower.cooldownHours;
      immProbeEnabled = policy.probes.imm.enabled;
      immMaxNodesPerRun = policy.immMaxNodesPerRun;
      immCooldownHours = policy.probes.imm.cooldownHours;
    } catch {
      // Fallback to safe defaults when private/policy.yaml is not present (e.g. isolated unit tests).
    }
    const cooldown: {
      schemaVersion: 1;
      lastImmProbeAt?: string;
      lastFlowerProbeAt?: string;
    } = await readProbeCooldown(stateDir).catch(() => ({
      schemaVersion: 1 as const,
    }));
    const nowMs = nowFn().getTime();
    const flowerCooldownMs = flowerCooldownHours * 60 * 60_000;
    const flowerCooldownRemainingMs = evaluateCooldownRemainingMs(
      cooldown.lastFlowerProbeAt,
      flowerCooldownMs,
      nowMs,
    );
    const flowerCooldownUntil =
      flowerCooldownRemainingMs > 0 && cooldown.lastFlowerProbeAt
        ? new Date(
            Date.parse(cooldown.lastFlowerProbeAt) + flowerCooldownMs,
          ).toISOString()
        : null;

    const immCooldownMs = immCooldownHours * 60 * 60_000;
    const immCooldownRemainingMs = evaluateCooldownRemainingMs(
      cooldown.lastImmProbeAt,
      immCooldownMs,
      nowMs,
    );
    const immCooldownUntil =
      immCooldownRemainingMs > 0 && cooldown.lastImmProbeAt
        ? new Date(Date.parse(cooldown.lastImmProbeAt) + immCooldownMs).toISOString()
        : null;

    const candidates = [
      cooldown.lastFlowerProbeAt ? Date.parse(cooldown.lastFlowerProbeAt) : NaN,
      cooldown.lastImmProbeAt ? Date.parse(cooldown.lastImmProbeAt) : NaN,
      lastProbeTriggeredAtMs ?? NaN,
    ].filter((t) => Number.isFinite(t));
    const latestProbeMs = candidates.length > 0 ? Math.max(...candidates) : null;
    const lastProbeAt =
      latestProbeMs !== null ? new Date(latestProbeMs).toISOString() : null;
    const globalCooldownRemainingMs =
      globalProbeCooldownMs > 0 && lastProbeAt
        ? evaluateCooldownRemainingMs(lastProbeAt, globalProbeCooldownMs, nowMs)
        : 0;

    return {
      flowerProbeEnabled,
      flowerCooldownHours,
      lastFlowerProbeAt: cooldown.lastFlowerProbeAt ?? null,
      flowerCooldownUntil,
      flowerCooldownRemainingMs,
      immProbeEnabled,
      immMaxNodesPerRun,
      immCooldownHours,
      lastImmProbeAt: cooldown.lastImmProbeAt ?? null,
      immCooldownUntil,
      immCooldownRemainingMs,
      lastProbeAt,
      globalCooldownMinutes: Math.max(0, Math.round(globalProbeCooldownMs / 60_000)),
      globalCooldownRemainingMs,
    };
  }

  async function loadRunSummary(
    runId: string,
    receipt: PublishReceipt | null,
    lastVerified: LastVerifiedState | null,
  ): Promise<RunChecklistResponse | null> {
    let manifest: RunManifest;
    try {
      manifest = await readRunManifest(stateDir, runId);
    } catch {
      return null;
    }
    let plan: Plan | null = null;
    try {
      const planText = await readRunArtifactText(stateDir, runId, "plan.json");
      plan = JSON.parse(planText) as Plan;
    } catch {
      plan = null;
    }
    if (!plan) return null;

    let diff: ManagedGroupDiff | null = null;
    if (manifest.artifacts.some((a) => a.path === "diff.json")) {
      try {
        diff = JSON.parse(
          await readRunArtifactText(stateDir, runId, "diff.json"),
        ) as ManagedGroupDiff;
      } catch {
        diff = null;
      }
    }

    let validationIssues: ValidationIssue[] = [];
    if (manifest.artifacts.some((a) => a.path === "validation.json")) {
      try {
        const val = JSON.parse(
          await readRunArtifactText(stateDir, runId, "validation.json"),
        ) as { issues?: ValidationIssue[] };
        if (Array.isArray(val.issues)) validationIssues = val.issues;
      } catch {
        validationIssues = [];
      }
    }

    const validationOk = manifest.validation?.ok === true;
    const isPublished =
      receipt?.runId === runId || publishedRunOverride === runId;
    const previewOnly = manifest.baselineMainVersion === null;
    const isReuse = plan.alerts.some(
      (a) => a.code === "REUSED_LAST_VERIFIED_SELECTIONS",
    );
    const mode: RunChecklistResponse["mode"] = isReuse ? "reuse" : "probe";
    const canPublish =
      validationOk &&
      plan.status !== "blocked" &&
      !previewOnly &&
      !isPublished;

    const baselineSelections = isPublished
      ? null
      : (lastVerified?.selections ?? null);
    const edges = buildEdgeChecklists(plan, baselineSelections);

    let diagnosis: DiagnosisSummary | null = null;
    if (!validationOk || plan.status === "blocked" || plan.status === "degraded") {
      diagnosis = diagnoseOutcome({
        errorCode:
          plan.status === "blocked"
            ? "PLAN_BLOCKED"
            : !validationOk
              ? "VALIDATION_FAILED"
              : undefined,
        plan,
        validationIssues,
        runId,
        action: mode,
      });
    }

    return {
      runId,
      createdAt: manifest.createdAt,
      planStatus: plan.status,
      validationOk,
      previewOnly,
      baselineMainVersion: manifest.baselineMainVersion,
      mode,
      isPublished,
      canPublish,
      edges,
      alerts: plan.alerts,
      probeStats: plan.guard.probes,
      diff,
      validationIssues,
      diagnosis,
    };
  }

  async function listRecentRuns(
    receipt: PublishReceipt | null,
  ): Promise<RunListItem[]> {
    const ids = await listRunIds(stateDir);
    const publishedIds: string[] = [];
    for (const id of [
      ...(publishedRunOverride ? [publishedRunOverride] : []),
      ...getRecentPublishedRunIds(receipt),
    ]) {
      if (id && !publishedIds.includes(id)) {
        publishedIds.push(id);
        if (publishedIds.length >= MAX_PUBLISHED_RUNS) break;
      }
    }
    const publishedSet = new Set(publishedIds);
    const latestPublished = publishedIds[0] ?? null;
    const keepIds = new Set<string>();
    for (const id of publishedIds) {
      if (ids.includes(id)) keepIds.add(id);
    }
    const latestUnpublished = [...ids]
      .reverse()
      .find(
        (id) =>
          !keepIds.has(id) &&
          (latestPublished === null || id > latestPublished),
      );
    if (latestUnpublished) keepIds.add(latestUnpublished);

    const ordered = [...ids].reverse().filter((id) => keepIds.has(id));
    const items: RunListItem[] = [];
    for (const runId of ordered.slice(0, MAX_LISTED_RUNS)) {
      try {
        const manifest = await readRunManifest(stateDir, runId);
        const isCurrentPublished = latestPublished === runId;
        items.push({
          runId,
          createdAt: manifest.createdAt,
          planStatus: manifest.planStatus,
          validationOk: manifest.validation?.ok === true,
          previewOnly: manifest.baselineMainVersion === null,
          isPublished: isCurrentPublished,
          ...(publishedSet.has(runId) && !isCurrentPublished
            ? { wasPublished: true }
            : {}),
          issueCount: manifest.validation?.issueCount ?? 0,
        });
      } catch {
        // Ignore partial or corrupted directory entries.
      }
    }
    return items;
  }

  function launchBackgroundJob(action: ConsoleJobAction): ActiveJobState {
    const id = `job-${nowFn().getTime().toString(36)}-${randomBytes(3).toString("hex")}`;
    const job: ActiveJobState = {
      id,
      action,
      status: "running",
      startedAt: nowFn().toISOString(),
    };
    activeJob = job;

    const args: string[] =
      action === "inspect"
        ? ["inspect"]
        : [
            "run",
            action === "reuse" || action === "sync-main"
              ? "--reuse-verified"
              : "--probe",
            ...(options.requireGid !== undefined
              ? ["--require-gid", String(options.requireGid)]
              : []),
          ];

    void (async () => {
      try {
        const result = await runCommand(args);
        const outJson = parseJsonSafe(result.stdout);
        const errJson = parseJsonSafe(result.stderr);
        const finishedAt = nowFn().toISOString();

        if (action === "inspect") {
          if (isRecord(outJson) && outJson.command === "inspect") {
            activeJob = {
              ...job,
              status: "succeeded",
              finishedAt,
              inspectReport: outJson,
              message:
                outJson.ok === true
                  ? "漂移巡检完成：未发现节点改名或删除。"
                  : "漂移巡检完成：发现节点变动，建议重新检测。",
            };
            return;
          }
        }

        if (result.exitCode === 0 && isRecord(outJson) && outJson.ok === true) {
          const runId =
            typeof outJson.runId === "string" ? outJson.runId : undefined;
          if (action === "sync-main") {
            const validationOk = outJson.validationOk === true;
            const previewOnly = outJson.previewOnly === true;
            const blocked = outJson.planStatus === "blocked";
            if (!runId || !validationOk || previewOnly || blocked) {
              const diagnosis = diagnoseOutcome({
                errorCode: blocked
                  ? "PLAN_BLOCKED"
                  : !validationOk
                    ? "VALIDATION_FAILED"
                    : "INVALID_ARGS",
                errorMessage: previewOnly
                  ? "当前处于仅预览模式，无法自动发布主配置。"
                  : "主配置未通过安全校验，已阻止覆盖线上版本。",
                runId,
                action: "sync-main",
              });
              activeJob = {
                ...job,
                status: "failed",
                finishedAt,
                ...(runId ? { runId } : {}),
                diagnosis,
                message: diagnosis.headline,
              };
              return;
            }
            const pubResult = await runCommand(["publish", "--run", runId]);
            const pubOut = parseJsonSafe(pubResult.stdout);
            const pubErr = parseJsonSafe(pubResult.stderr);
            const pubFinishedAt = nowFn().toISOString();
            if (
              pubResult.exitCode === 0 &&
              isRecord(pubOut) &&
              pubOut.ok === true
            ) {
              const publishedVersionId =
                typeof pubOut.publishedVersionId === "string"
                  ? pubOut.publishedVersionId
                  : undefined;
              const acceptedAt =
                typeof pubOut.acceptedAt === "string"
                  ? pubOut.acceptedAt
                  : pubFinishedAt;
              activeJob = {
                ...job,
                status: "succeeded",
                finishedAt: pubFinishedAt,
                runId,
                ...(publishedVersionId ? { publishedVersionId } : {}),
                acceptedAt,
                message: "主配置已更新并完成读回验收。",
              };
              return;
            }
            const pubErrObj =
              isRecord(pubErr) && isRecord(pubErr.error) ? pubErr.error : null;
            const diagnosis = diagnoseOutcome({
              errorCode:
                pubErrObj && typeof pubErrObj.code === "string"
                  ? pubErrObj.code
                  : "UPLOAD_FAILED",
              errorMessage:
                pubErrObj && typeof pubErrObj.message === "string"
                  ? pubErrObj.message
                  : "主配置发布失败，线上版本未受影响。",
              errorDetails:
                pubErrObj && isRecord(pubErrObj.details)
                  ? pubErrObj.details
                  : null,
              runId,
              action: "publish",
            });
            activeJob = {
              ...job,
              status: "failed",
              finishedAt: pubFinishedAt,
              runId,
              diagnosis,
              message: diagnosis.headline,
            };
            return;
          }
          activeJob = {
            ...job,
            status: "succeeded",
            finishedAt,
            ...(runId ? { runId } : {}),
            message:
              action === "reuse"
                ? "已拉取最新规则并完成三层校验，请审阅变更清单。"
                : "检测与三层校验完成，请审阅下方变更清单。",
          };
          return;
        }

        const errObj =
          isRecord(errJson) && isRecord(errJson.error) ? errJson.error : null;
        const errCode =
          errObj && typeof errObj.code === "string"
            ? errObj.code
            : "INTERNAL_ERROR";
        const errMessage =
          errObj && typeof errObj.message === "string"
            ? errObj.message
            : "任务未能成功完成。";
        const errDetails =
          errObj && isRecord(errObj.details) ? errObj.details : null;
        const failedRunId =
          errDetails && typeof errDetails.runId === "string"
            ? errDetails.runId
            : undefined;

        let failedPlan: Plan | null = null;
        let failedIssues: ValidationIssue[] = [];
        if (failedRunId) {
          try {
            failedPlan = JSON.parse(
              await readRunArtifactText(stateDir, failedRunId, "plan.json"),
            ) as Plan;
          } catch {
            failedPlan = null;
          }
          try {
            const val = JSON.parse(
              await readRunArtifactText(
                stateDir,
                failedRunId,
                "validation.json",
              ),
            ) as { issues?: ValidationIssue[] };
            if (Array.isArray(val.issues)) failedIssues = val.issues;
          } catch {
            failedIssues = [];
          }
        }

        const diagnosis = diagnoseOutcome({
          errorCode: errCode,
          errorMessage: errMessage,
          errorDetails: errDetails,
          plan: failedPlan,
          validationIssues: failedIssues,
          runId: failedRunId,
          action,
        });

        activeJob = {
          ...job,
          status: "failed",
          finishedAt,
          ...(failedRunId ? { runId: failedRunId } : {}),
          diagnosis,
          message: diagnosis.headline,
        };
      } catch (error) {
        const diagnosis = diagnoseOutcome({
          errorCode: "INTERNAL_ERROR",
          errorMessage: error instanceof Error ? error.message : String(error),
          action,
        });
        activeJob = {
          ...job,
          status: "failed",
          finishedAt: nowFn().toISOString(),
          diagnosis,
          message: diagnosis.headline,
        };
      }
    })();

    return job;
  }

  const html = renderConsoleHtml({
    authRequired: authEnabled,
    demoMode: Boolean(options.demoMode),
  });
  const iconSvg = renderConsoleIconSvg();
  const manifestJson = renderManifestJson();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const method = req.method ?? "GET";

      // Static PWA assets & HTML shell (never embed secrets).
      if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        sendText(res, 200, "text/html; charset=utf-8", html);
        return;
      }
      if (method === "GET" && url.pathname === "/icon.svg") {
        sendText(
          res,
          200,
          "image/svg+xml; charset=utf-8",
          iconSvg,
          "public, max-age=86400",
        );
        return;
      }
      if (method === "GET" && url.pathname === "/manifest.webmanifest") {
        sendText(
          res,
          200,
          "application/manifest+json; charset=utf-8",
          manifestJson,
          "public, max-age=3600",
        );
        return;
      }
      if (method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { ok: true, authRequired: authEnabled });
        return;
      }

      // Auth endpoints
      if (method === "POST" && url.pathname === "/api/auth/login") {
        if (!authEnabled) {
          sendJson(res, 200, { ok: true, authenticated: true });
          return;
        }
        const body = await readJsonBody(req);
        const submitted =
          isRecord(body) && typeof body.passcode === "string"
            ? body.passcode.trim()
            : "";
        if (!submitted || !safeEqualText(submitted, passcode)) {
          sendJson(res, 401, {
            ok: false,
            error: { code: "UNAUTHORIZED", message: "访问口令不正确" },
          });
          return;
        }
        const exp = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
        const token = signSession(exp);
        sendJson(
          res,
          200,
          { ok: true, authenticated: true },
          {
            "Set-Cookie": `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE_SECONDS}`,
          },
        );
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/logout") {
        sendJson(
          res,
          200,
          { ok: true },
          {
            "Set-Cookie": `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
          },
        );
        return;
      }

      if (method === "GET" && url.pathname === "/api/auth/me") {
        sendJson(res, 200, {
          ok: true,
          authRequired: authEnabled,
          authenticated: isAuthenticated(req),
        });
        return;
      }

      // Everything below requires authentication.
      if (!isAuthenticated(req)) {
        sendJson(res, 401, {
          ok: false,
          error: { code: "UNAUTHORIZED", message: "请先输入访问口令" },
        });
        return;
      }

      if (method === "GET" && url.pathname === "/api/status") {
        const [lastVerified, receipt, lock, probeGuard] = await Promise.all([
          readLastVerified(stateDir).catch(() => null),
          readPublishReceipt(stateDir).catch(() => null),
          inspectRunLock(stateDir).catch(() => ({ status: "none" as const })),
          readProbeGuardStatus(),
        ]);
        const runs = await listRecentRuns(receipt);
        const latestRun = runs[0]
          ? await loadRunSummary(runs[0].runId, receipt, lastVerified).catch(
              () => null,
            )
          : null;
        const liveCounts = lastVerified
          ? {
              edge01: flattenEdgeIds(lastVerified.selections, "edge01").length,
              edge02: flattenEdgeIds(lastVerified.selections, "edge02").length,
              edge03: flattenEdgeIds(lastVerified.selections, "edge03").length,
            }
          : null;
        sendJson(res, 200, {
          ok: true,
          demoMode: Boolean(options.demoMode),
          lockStatus: lock.status,
          job: activeJob,
          probeGuard,
          lastVerified: lastVerified
            ? {
                verifiedAt: lastVerified.verifiedAt ?? null,
                mainVersion: lastVerified.mainVersion ?? null,
                counts: liveCounts,
                primaryCountry:
                  lastVerified.selections.edge03?.primaryCountry ?? null,
              }
            : null,
          latestReceipt: receipt
            ? {
                runId: receipt.runId,
                publishedVersionId: receipt.publishedVersionId,
                acceptedAt: receipt.acceptedAt,
                mainConfigSyncStatus: receipt.mainConfigSyncStatus,
              }
            : null,
          runs,
          latestRun,
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/jobs") {
        if (activeJob?.status === "running") {
          sendJson(res, 409, {
            ok: false,
            error: {
              code: "LOCK_HELD",
              message: "当前已有任务正在后台执行，请等待完成。",
            },
            job: activeJob,
          });
          return;
        }
        const body = await readJsonBody(req);
        const action =
          isRecord(body) && typeof body.action === "string" ? body.action : "";
        if (
          action !== "probe" &&
          action !== "reuse" &&
          action !== "inspect" &&
          action !== "sync-main"
        ) {
          sendJson(res, 400, {
            ok: false,
            error: { code: "INVALID_ARGS", message: "未知任务类型" },
          });
          return;
        }
        if (action === "probe" && !options.demoMode) {
          const probeGuard = await readProbeGuardStatus();
          if (probeGuard.globalCooldownRemainingMs > 0) {
            const waitMins = Math.max(
              1,
              Math.ceil(probeGuard.globalCooldownRemainingMs / 60_000),
            );
            sendJson(res, 429, {
              ok: false,
              error: {
                code: "PROBE_COOLDOWN_ACTIVE",
                message: `防风控防误触冷却中：两次全量检测需间隔 ${probeGuard.globalCooldownMinutes} 分钟（还需等待约 ${waitMins} 分钟）。若只改了规则，请直接点「更新规则」。`,
              },
              probeGuard,
            });
            return;
          }
          const flowerBlocked =
            !probeGuard.flowerProbeEnabled ||
            probeGuard.flowerCooldownRemainingMs > 0;
          const immBlocked =
            !probeGuard.immProbeEnabled ||
            probeGuard.immCooldownRemainingMs > 0;
          if (flowerBlocked && immBlocked) {
            const remMs = Math.min(
              probeGuard.flowerCooldownRemainingMs || Infinity,
              probeGuard.immCooldownRemainingMs || Infinity,
            );
            const waitHours =
              Number.isFinite(remMs) && remMs > 0
                ? `${Math.max(1, Math.ceil(remMs / 3_600_000))} 小时`
                : "冷却期结束";
            sendJson(res, 429, {
              ok: false,
              error: {
                code: "PROBE_COOLDOWN_ACTIVE",
                message: `全局 24 小时防风控冷却保护中（Flower 与 IMM 均处于冷却期，还需等待约 ${waitHours}）。若只改了规则，请直接点「更新规则」。`,
              },
              probeGuard,
            });
            return;
          }
          lastProbeTriggeredAtMs = nowFn().getTime();
        }
        const job = launchBackgroundJob(action);
        sendJson(res, 202, { ok: true, job });
        return;
      }

      const runDetailMatch = /^\/api\/runs\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && runDetailMatch) {
        const runId = safeRunId(runDetailMatch[1]!);
        if (!runId) {
          sendJson(res, 400, {
            ok: false,
            error: { code: "INVALID_ARGS", message: "无效的 runId" },
          });
          return;
        }
        const [lastVerified, receipt] = await Promise.all([
          readLastVerified(stateDir).catch(() => null),
          readPublishReceipt(stateDir).catch(() => null),
        ]);
        const checklist = await loadRunSummary(runId, receipt, lastVerified);
        if (!checklist) {
          sendJson(res, 404, {
            ok: false,
            error: { code: "RUN_NOT_FOUND", message: "找不到指定的检测记录" },
          });
          return;
        }
        sendJson(res, 200, { ok: true, run: checklist });
        return;
      }

      const runReportMatch = /^\/api\/runs\/([^/]+)\/report$/.exec(url.pathname);
      if (method === "GET" && runReportMatch) {
        const runId = safeRunId(runReportMatch[1]!);
        if (!runId) {
          sendJson(res, 400, {
            ok: false,
            error: { code: "INVALID_ARGS", message: "无效的 runId" },
          });
          return;
        }
        try {
          const reportMd = await readRunArtifactText(
            stateDir,
            runId,
            "report.md",
          );
          sendJson(res, 200, { ok: true, runId, reportMd });
        } catch {
          sendJson(res, 404, {
            ok: false,
            error: { code: "REPORT_NOT_FOUND", message: "找不到该记录的报告" },
          });
        }
        return;
      }

      const publishMatch = /^\/api\/runs\/([^/]+)\/publish$/.exec(url.pathname);
      if (method === "POST" && publishMatch) {
        if (activeJob?.status === "running") {
          sendJson(res, 409, {
            ok: false,
            error: {
              code: "LOCK_HELD",
              message: "后台仍有任务运行中，请稍候再发布。",
            },
            job: activeJob,
          });
          return;
        }
        const runId = safeRunId(publishMatch[1]!);
        if (!runId) {
          sendJson(res, 400, {
            ok: false,
            error: { code: "INVALID_ARGS", message: "无效的 runId" },
          });
          return;
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const asyncMode =
          url.searchParams.get("async") === "1" ||
          (isRecord(body) && body.async === true);

        if (asyncMode) {
          const id = `job-${nowFn().getTime().toString(36)}-${randomBytes(3).toString("hex")}`;
          const job: ActiveJobState = {
            id,
            action: "publish",
            status: "running",
            startedAt: nowFn().toISOString(),
            runId,
          };
          activeJob = job;

          void (async () => {
            try {
              if (options.demoMode) {
                publishedRunOverride = runId;
                const acceptedAt = nowFn().toISOString();
                const publishedVersionId = `demo-v${nowFn().getTime().toString().slice(-4)}`;
                activeJob = {
                  ...job,
                  status: "succeeded",
                  finishedAt: acceptedAt,
                  publishedVersionId,
                  acceptedAt,
                  message: "已发布到统一订阅中心并完成读回验收。",
                };
                return;
              }
              const result = await runCommand(["publish", "--run", runId]);
              const outJson = parseJsonSafe(result.stdout);
              const errJson = parseJsonSafe(result.stderr);
              const finishedAt = nowFn().toISOString();
              if (
                result.exitCode === 0 &&
                isRecord(outJson) &&
                outJson.ok === true
              ) {
                const publishedVersionId =
                  typeof outJson.publishedVersionId === "string"
                    ? outJson.publishedVersionId
                    : undefined;
                const acceptedAt =
                  typeof outJson.acceptedAt === "string"
                    ? outJson.acceptedAt
                    : finishedAt;
                activeJob = {
                  ...job,
                  status: "succeeded",
                  finishedAt,
                  ...(publishedVersionId ? { publishedVersionId } : {}),
                  acceptedAt,
                  message: "已发布到统一订阅中心并完成读回验收。",
                };
                return;
              }
              const errObj =
                isRecord(errJson) && isRecord(errJson.error)
                  ? errJson.error
                  : null;
              const diagnosis = diagnoseOutcome({
                errorCode:
                  errObj && typeof errObj.code === "string"
                    ? errObj.code
                    : "UPLOAD_FAILED",
                errorMessage:
                  errObj && typeof errObj.message === "string"
                    ? errObj.message
                    : "发布失败，线上配置未写入验收状态。",
                errorDetails:
                  errObj && isRecord(errObj.details) ? errObj.details : null,
                runId,
                action: "publish",
              });
              activeJob = {
                ...job,
                status: "failed",
                finishedAt,
                diagnosis,
                message: diagnosis.headline,
              };
            } catch (error) {
              const diagnosis = diagnoseOutcome({
                errorCode: "UPLOAD_FAILED",
                errorMessage:
                  error instanceof Error ? error.message : String(error),
                runId,
                action: "publish",
              });
              activeJob = {
                ...job,
                status: "failed",
                finishedAt: nowFn().toISOString(),
                diagnosis,
                message: diagnosis.headline,
              };
            }
          })();

          sendJson(res, 202, { ok: true, job });
          return;
        }

        if (options.demoMode) {
          publishedRunOverride = runId;
          sendJson(res, 200, {
            ok: true,
            demo: true,
            runId,
            publishedVersionId: `demo-v${nowFn().getTime().toString().slice(-4)}`,
            acceptedAt: nowFn().toISOString(),
          });
          return;
        }
        const result = await runCommand(["publish", "--run", runId]);
        const outJson = parseJsonSafe(result.stdout);
        const errJson = parseJsonSafe(result.stderr);
        if (result.exitCode === 0 && isRecord(outJson) && outJson.ok === true) {
          sendJson(res, 200, outJson);
          return;
        }
        const errObj =
          isRecord(errJson) && isRecord(errJson.error) ? errJson.error : null;
        const diagnosis = diagnoseOutcome({
          errorCode:
            errObj && typeof errObj.code === "string"
              ? errObj.code
              : "UPLOAD_FAILED",
          errorMessage:
            errObj && typeof errObj.message === "string"
              ? errObj.message
              : "发布失败，线上配置未写入验收状态。",
          errorDetails:
            errObj && isRecord(errObj.details) ? errObj.details : null,
          runId,
          action: "publish",
        });
        sendJson(res, 409, {
          ok: false,
          error: {
            code: diagnosis.code,
            message: diagnosis.headline,
          },
          diagnosis,
        });
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: { code: "NOT_FOUND", message: "接口不存在" },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg === "BODY_TOO_LARGE") {
        sendJson(res, 413, {
          ok: false,
          error: { code: "BODY_TOO_LARGE", message: "请求体过大" },
        });
        return;
      }
      sendJson(res, 500, {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
    }
  });

  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8789;
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  const displayHost =
    address.address === "0.0.0.0" || address.address === "::"
      ? "127.0.0.1"
      : address.address;

  return {
    server,
    url: `http://${displayHost}:${address.port}`,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}
