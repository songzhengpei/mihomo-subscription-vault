import { parseNodeId, type NormalizedNode } from "./inputs";
import {
  PROBE_IDS,
  edge01LowTierGroupName,
  matchesFlowerExcludePattern,
  type HysteresisReason,
  type ObservationState,
  type Plan,
  type PlanAlert,
  type PlanStatus,
  type PlannerObservations,
  type ProbeId,
  type ProbeObservation,
} from "./planner";
import { normalizeCountryCode, type Policy } from "./policy";
import type {
  GroupDiffEntry,
  GroupDiffStatus,
  ManagedGroupDiff,
} from "./yaml-patcher";

/**
 * Reporter context. `nodes` and `observations` are required so the report can
 * show node displayNames, airports, country codes, TTFB, four-state
 * conclusions and elimination reasons. `observations.evidence` (raw bodies,
 * raw IPs, etc.) is deliberately never rendered.
 */
export interface RenderReportOptions {
  plan: Plan;
  policy: Policy;
  nodes: readonly NormalizedNode[];
  observations: PlannerObservations;
  diff?: ManagedGroupDiff;
  /** Patch warnings, already limited to group-name level output. */
  extraWarnings?: readonly string[];
  /** True when run executed without VAULT_ADMIN_TOKEN (baselineMainVersion=null). */
  previewOnly?: boolean;
}

const STATUS_TEXT: Record<PlanStatus, string> = {
  ok: "OK",
  degraded: "DEGRADED（存在冻结，仍可复核）",
  blocked: "BLOCKED（Fail-Closed）",
};

const DIFF_STATUS_TEXT: Record<GroupDiffStatus, string> = {
  added: "新增",
  removed: "移除",
  changed: "修改",
  unchanged: "未变",
};

const HYSTERESIS_TEXT: Record<HysteresisReason, string> = {
  "no-previous": "无上一轮主选，直接取 Flower 排名第一",
  "previous-not-ranked": "上一轮主选本轮不在高纯净 Flower 排名中，改取排名第一",
  "previous-below-min-depth":
    "上一轮主选低于最低健康纵深，改取排名第一（若仍排名第一则保持原主选）",
  "previous-kept":
    "上一轮主选仍满足最低健康纵深，且没有排名更靠前并达到显著领先阈值的挑战国，保持不变",
  "challenger-significant-lead":
    "挑战国在 Flower-only 排名中严格领先于当前主选国，且满足节点纵深或独立出口指纹阈值",
  frozen: "熔断冻结，沿用 last-verified 选择（未采用本轮新排名）",
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inlineCode(value: string): string {
  const normalized = value.replace(/\r?\n/g, " ");
  const runs = normalized.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(longest + 1);
  const padded =
    normalized.startsWith("`") || normalized.endsWith("`")
      ? ` ${normalized} `
      : normalized;
  return `${fence}${padded}${fence}`;
}

/** Code span for a GFM table cell: pipes must be escaped even inside code. */
function codeCell(value: string): string {
  return inlineCode(value).replace(/\|/g, "\\|");
}

function tableCell(value: string): string {
  return value
    .replace(/\r?\n/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|");
}

function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const SUBSCRIPTION_PATH =
  /(?:^|\/)(?:sub(?:scribe)?|subscriptions?|links?|api\/v1\/client\/subscribe)(?:\/|$)/i;
const DOH_PATH = /(?:^|\/)(?:dns-query|doh)(?:\/|$)/i;
const OPAQUE_PATH_SEGMENT = /^[A-Za-z0-9._~%+-]{20,}$/;

/**
 * Sanitizes a URL for report output. Only group health-check URLs should reach
 * here, but the function defensively hides subscription/DoH-looking paths,
 * all query parameters (tokens), userinfo, fragments and opaque path tokens.
 */
export function sanitizeUrlForReport(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "<redacted: invalid URL>";
  }
  if (DOH_PATH.test(url.pathname) || /^doh(?:[.-]|$)/i.test(url.hostname)) {
    return "<redacted: DoH URL>";
  }
  if (SUBSCRIPTION_PATH.test(url.pathname)) {
    return "<redacted: subscription URL>";
  }
  const safePath = url.pathname
    .split("/")
    .map((segment) =>
      OPAQUE_PATH_SEGMENT.test(segment) ? "<redacted>" : segment,
    )
    .join("/");
  return `${url.protocol}//${url.host}${safePath}${url.search ? "?<redacted-query>" : ""}`;
}

function redactUrlsInText(value: string): string {
  return value.replace(/https?:\/\/[^\s)\]>]+/gi, (url) =>
    sanitizeUrlForReport(url),
  );
}

function alertEdgeName(plan: Plan, alert: PlanAlert): string {
  if (!alert.edge) return "—";
  return plan.managed.groups[alert.edge];
}

function diffValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (field === "filter") {
    return typeof value === "string"
      ? inlineCode(value)
      : inlineCode(JSON.stringify(value));
  }
  if (field === "url") {
    return typeof value === "string"
      ? inlineCode(sanitizeUrlForReport(value))
      : "<redacted: url>";
  }
  if (field === "proxies" || field === "use") {
    if (
      Array.isArray(value) &&
      value.every((item) => typeof item === "string")
    ) {
      return value.length === 0
        ? "（空）"
        : value.map((item) => inlineCode(item)).join(", ");
    }
    return "<redacted: malformed list>";
  }
  if (
    field === "type" ||
    field === "hidden" ||
    field === "tolerance" ||
    field === "interval" ||
    field === "timeout" ||
    field === "lazy"
  ) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      return inlineCode(String(value));
    }
    return "<redacted: malformed value>";
  }
  // Unknown managed-group fields are not part of the builder schema; keep
  // them out of the report instead of guessing whether they are safe.
  return "<not shown: unknown field>";
}

function renderDiffEntry(entry: GroupDiffEntry, out: string[]): void {
  out.push(
    "",
    `- **${DIFF_STATUS_TEXT[entry.status]}** ${inlineCode(entry.name)}`,
  );
  for (const field of entry.fields) {
    if (entry.status === "added") {
      out.push(
        `  - ${inlineCode(field.field)}: ${diffValue(field.field, field.after)}`,
      );
    } else if (entry.status === "removed") {
      out.push(
        `  - ${inlineCode(field.field)}: ${diffValue(field.field, field.before)}`,
      );
    } else {
      out.push(
        `  - ${inlineCode(field.field)}: ${diffValue(field.field, field.before)} → ${diffValue(field.field, field.after)}`,
      );
    }
  }
}

function groupInfo(plan: Plan, name: string): string {
  const group = plan.groups.find((candidate) => candidate.name === name);
  if (!group) return "";
  const flags = [`type=${group.type}`];
  if (group.hidden) flags.push("hidden");
  if (group.use) flags.push(`use=${group.use.join(",")}`);
  return flags.join(" / ");
}

function nodeLabel(
  plan: Plan,
  nodeId: string,
  nodeById: ReadonlyMap<string, NormalizedNode>,
): string {
  const node = nodeById.get(nodeId);
  const parsed = parseNodeId(nodeId);
  const provider = node?.provider ?? parsed?.provider;
  const providerName = provider
    ? (plan.providers.names[provider] ?? node?.providerName ?? provider)
    : (node?.providerName ?? "node");
  const displayName = node?.displayName ?? parsed?.displayName ?? nodeId;
  return `${providerName}/${displayName}`;
}

function nodeList(
  plan: Plan,
  ids: readonly string[],
  nodeById: ReadonlyMap<string, NormalizedNode>,
): string {
  if (ids.length === 0) return "（无）";
  return ids.map((id) => inlineCode(nodeLabel(plan, id, nodeById))).join("、");
}

function probeState(
  observations: PlannerObservations,
  probe: ProbeId,
  nodeId: string,
): ObservationState {
  const raw = (
    observations as Readonly<
      Record<
        string,
        Readonly<Record<string, { state: ObservationState }>> | undefined
      >
    >
  )[probe];
  return raw?.[nodeId]?.state ?? "SKIPPED";
}

function stateFromObservation<T>(
  observation: ProbeObservation<T> | undefined,
): ObservationState {
  return observation?.state ?? "SKIPPED";
}

function stateSuffix(state: ObservationState): string {
  if (state === "UNKNOWN") return "（证据不足，不判死）";
  if (state === "SKIPPED") return "（未观测/早停）";
  return "";
}

interface SelectionIndex {
  edge01: Set<string>;
  edge02: Set<string>;
  edge03: Set<string>;
  memberships: Map<string, string[]>;
}

function buildSelectionIndex(plan: Plan): SelectionIndex {
  const edge01 = new Set<string>();
  const edge02 = new Set<string>();
  const edge03 = new Set<string>();
  const memberships = new Map<string, string[]>();
  const remember = (id: string, label: string): void => {
    const existing = memberships.get(id);
    if (existing) {
      if (!existing.includes(label)) existing.push(label);
    } else {
      memberships.set(id, [label]);
    }
  };
  const add = (
    set: Set<string>,
    ids: readonly string[],
    label: string,
  ): void => {
    for (const id of ids) {
      set.add(id);
      remember(id, label);
    }
  };

  if (
    plan.selections.edge01.flowerLowMultiplierTiers &&
    plan.edges.edge01.flowerLowMultiplierTiers
  ) {
    for (const [
      index,
      ids,
    ] of plan.selections.edge01.flowerLowMultiplierTiers.entries()) {
      const tierMeta = plan.edges.edge01.flowerLowMultiplierTiers.find(
        (entry) => entry.tier === index + 1,
      );
      if (ids.length === 0) continue;
      add(
        edge01,
        ids,
        tierMeta?.name ??
          `${plan.edges.edge01.groupNames.flowerLowMultiplier} · T${index + 1}`,
      );
    }
  } else {
    add(
      edge01,
      plan.selections.edge01.flowerLowMultiplier,
      plan.edges.edge01.groupNames.flowerLowMultiplier,
    );
  }
  add(
    edge01,
    plan.selections.edge01.immFallback,
    plan.edges.edge01.groupNames.immFallback,
  );
  add(
    edge02,
    plan.selections.edge02.flowerPreferred,
    plan.edges.edge02.groupNames.flowerPreferred,
  );
  add(
    edge02,
    plan.selections.edge02.flowerBackup,
    plan.edges.edge02.groupNames.flowerBackup,
  );
  add(
    edge02,
    plan.selections.edge02.immFallback,
    plan.edges.edge02.groupNames.immFallback,
  );
  for (const tier of plan.selections.edge03.tiers) {
    for (const id of [
      ...tier.flowerLowMultiplier,
      ...tier.flowerRegular,
      ...tier.immFallback,
    ]) {
      edge03.add(id);
    }
  }
  for (const tierPlan of plan.edges.edge03.tiers) {
    const tier = plan.selections.edge03.tiers.find(
      (candidate) => candidate.tier === tierPlan.tier,
    );
    if (!tier) continue;
    for (const id of tier.flowerLowMultiplier) {
      remember(id, tierPlan.childGroupNames.flowerLowMultiplier);
    }
    for (const id of tier.flowerRegular) {
      remember(id, tierPlan.childGroupNames.flowerRegular);
    }
    for (const id of tier.immFallback) {
      remember(id, tierPlan.childGroupNames.immFallback);
    }
  }
  return { edge01, edge02, edge03, memberships };
}

interface ReasonContext {
  plan: Plan;
  policy: Policy;
  observations: PlannerObservations;
  index: SelectionIndex;
  node: NormalizedNode;
}

function edge01EliminationReasons(context: ReasonContext): string[] {
  const { policy, plan, observations, index, node } = context;
  const isLow =
    node.provider === "flower" &&
    policy.candidates.flowerLowMultiplier.includes(node.displayName);
  const isImm =
    node.provider === "imm" &&
    policy.candidates.edge01.imm.includes(node.displayName);
  if ((!isLow && !isImm) || index.edge01.has(node.id)) return [];

  const observation = observations.connectivity?.[node.id];
  const state = stateFromObservation(observation);
  if (state !== "PASS") {
    return [`E01：connectivity=${state}${stateSuffix(state)}`];
  }
  if (isLow) {
    if (plan.edges.edge01.frozen) {
      return ["E01：本轮冻结，沿用 last-verified（未采用本轮 PASS）"];
    }
    return ["E01：connectivity=PASS，但未进入 Flower 0.2x 子组"];
  }
  const maxLatency = policy.edge01.immMaxLatencyMs;
  const latency = observation?.facts?.latencyMs;
  if (maxLatency !== null) {
    if (!finiteNumber(latency)) {
      return [`E01 IMM：延迟缺失，无法确认 ≤ ${maxLatency} ms`];
    }
    if (latency > maxLatency) {
      return [
        `E01 IMM：connectivity 延迟 ${latency} ms > 上限 ${maxLatency} ms`,
      ];
    }
  }
  if (plan.edges.edge01.frozen) {
    return ["E01：本轮冻结，沿用 last-verified（未采用本轮 PASS）"];
  }
  return [`E01 IMM：未进入 ${policy.edge01.immFallbackCount} 个多样性择优名额`];
}

function edge02EliminationReasons(context: ReasonContext): string[] {
  const { policy, plan, observations, index, node } = context;
  const allow = policy.candidates.edge02;
  if (
    node.provider === "flower" &&
    matchesFlowerExcludePattern(allow.flowerExcludePatterns, node.displayName)
  ) {
    return index.edge02.has(node.id)
      ? []
      : ["E02：命中 flowerExcludePatterns 预筛"];
  }
  let candidate: boolean;
  if (node.provider === "flower") {
    candidate =
      allow.flower.length > 0
        ? allow.flower.includes(node.displayName)
        : Boolean(observations.youtube?.[node.id]);
  } else {
    candidate = allow.imm.includes(node.displayName);
  }
  if (!candidate || index.edge02.has(node.id)) return [];

  const observation = observations.youtube?.[node.id];
  const state = stateFromObservation(observation);
  if (state !== "PASS") {
    return [`E02：youtube=${state}${stateSuffix(state)}`];
  }
  const facts = observation?.facts;
  if (!facts) return ["E02：youtube=PASS 但缺少结构化 facts"];
  if (facts.premiumUnavailable !== true) {
    return ["E02：Premium 未确认不可用（仍有广告标记或缺少该标记）"];
  }
  const region =
    typeof facts.gl === "string" ? normalizeCountryCode(facts.gl) : null;
  if (!region) return ["E02：gl 国家码缺失或非法"];
  if (!policy.edge02.adFreeRegions.includes(region)) {
    return [`E02：gl=${region} 不在 adFreeRegions 白名单`];
  }
  const ttfb = facts.ttfbMs;
  const maxTtfb = policy.edge02.maxTtfbMs;
  if (!finiteNumber(ttfb)) return ["E02：TTFB 延迟缺失或非法"];
  if (ttfb > maxTtfb) {
    return [`E02：TTFB ${ttfb} ms > maxTtfbMs ${maxTtfb} ms`];
  }
  if (plan.edges.edge02.frozen) {
    return ["E02：本轮冻结，沿用 last-verified（未采用本轮结果）"];
  }
  return ["E02：已过准入门槛但未进入本轮选择"];
}

function edge03EliminationReasons(context: ReasonContext): string[] {
  const { policy, plan, observations, index, node } = context;
  const allow = policy.candidates.edge03;
  if (
    node.provider === "flower" &&
    matchesFlowerExcludePattern(allow.flowerExcludePatterns, node.displayName)
  ) {
    return index.edge03.has(node.id)
      ? []
      : ["E03：命中 flowerExcludePatterns 预筛"];
  }
  let candidate: boolean;
  if (node.provider === "flower") {
    candidate =
      allow.flower.length > 0
        ? allow.flower.includes(node.displayName)
        : Boolean(observations.ipMeta?.[node.id]);
  } else {
    candidate = Object.values(allow.immByCountry).some((names) =>
      names.includes(node.displayName),
    );
  }
  if (!candidate || index.edge03.has(node.id)) return [];

  const meta = observations.ipMeta?.[node.id];
  if (!meta) return ["E03：未取得 ipMeta 观测（SKIPPED）"];
  const metaState = stateFromObservation(meta);
  if (metaState !== "PASS") {
    return [`E03：ipMeta=${metaState}${stateSuffix(metaState)}`];
  }
  const facts = meta.facts;
  if (!facts) return ["E03：ipMeta=PASS 但缺少结构化 facts"];
  const country =
    typeof facts.country === "string"
      ? normalizeCountryCode(facts.country)
      : null;
  if (!country) return ["E03：ipMeta 国家码缺失或非法"];
  if (policy.edge03.excludedRegions.includes(country)) {
    return [`E03：国家码 ${country} 在 excludedRegions 硬排除`];
  }
  if (policy.edge03.rejectHosting && facts.hosting === true) {
    return ["E03：hosting=true 被 rejectHosting 拒绝"];
  }
  if (
    policy.edge03.maxAbuserScore !== null &&
    finiteNumber(facts.abuserScore) &&
    facts.abuserScore > policy.edge03.maxAbuserScore
  ) {
    return [
      `E03：abuserScore ${facts.abuserScore} > 上限 ${policy.edge03.maxAbuserScore}`,
    ];
  }
  const googleState = stateFromObservation(observations.google?.[node.id]);
  if (googleState !== "PASS") {
    return [`E03：google=${googleState}${stateSuffix(googleState)}`];
  }
  const geminiState = stateFromObservation(observations.gemini?.[node.id]);
  if (geminiState !== "PASS") {
    return [`E03：gemini=${geminiState}${stateSuffix(geminiState)}`];
  }
  if (policy.probes.chatgpt.enabled) {
    const chatgptState = stateFromObservation(observations.chatgpt?.[node.id]);
    if (chatgptState !== "PASS") {
      return [`E03：chatgpt=${chatgptState}${stateSuffix(chatgptState)}`];
    }
  }
  if (node.provider === "imm") {
    const mappedCountries = Object.entries(allow.immByCountry)
      .filter(([, names]) => names.includes(node.displayName))
      .map(([mappedCountry]) => mappedCountry);
    if (!mappedCountries.includes(country)) {
      return [
        `E03：实测国家 ${country} 与 IMM 国别白名单 ${mappedCountries.join("/") || "—"} 不一致`,
      ];
    }
  }
  if (plan.edges.edge03.frozen) {
    return ["E03：本轮冻结，沿用 last-verified（未采用本轮结果）"];
  }
  const tierCountries = plan.edges.edge03.tiers.map((tier) => tier.country);
  if (!tierCountries.includes(country)) {
    return [
      `E03：国家 ${country} 未进入 Flower-only 排名前 ${policy.edge03.maxTiers} 的国家梯队`,
    ];
  }
  if (
    node.provider === "flower" &&
    !policy.candidates.flowerLowMultiplier.includes(node.displayName) &&
    policy.edge03.maxRegularPerCountry !== null
  ) {
    return [
      `E03：高纯净但超过单国上限（maxRegularPerCountry=${policy.edge03.maxRegularPerCountry}）未入选`,
    ];
  }
  if (node.provider === "imm" && policy.edge03.maxImmPerCountry !== null) {
    return [
      `E03：高纯净但超过单国 IMM 上限（maxImmPerCountry=${policy.edge03.maxImmPerCountry}）未入选`,
    ];
  }
  return ["E03：高纯净但未进入本轮选择"];
}

function collectEliminationReasons(context: ReasonContext): string[] {
  return [
    ...edge01EliminationReasons(context),
    ...edge02EliminationReasons(context),
    ...edge03EliminationReasons(context),
  ];
}

function renderNodeDetails(
  plan: Plan,
  policy: Policy,
  nodes: readonly NormalizedNode[],
  observations: PlannerObservations,
): string[] {
  const lines: string[] = [];
  const nodeById = new Map<string, NormalizedNode>();
  for (const node of nodes) nodeById.set(node.id, node);
  const providerRank = new Map<string, number>(
    plan.providers.order.map((provider, index) => [provider, index]),
  );
  const sortedNodes = [...nodeById.values()].sort((a, b) => {
    const aRank = providerRank.get(a.provider) ?? Number.MAX_SAFE_INTEGER;
    const bRank = providerRank.get(b.provider) ?? Number.MAX_SAFE_INTEGER;
    return (
      aRank - bRank || a.sourceOrder - b.sourceOrder || compareText(a.id, b.id)
    );
  });
  const index = buildSelectionIndex(plan);

  lines.push("## 逐节点观测与淘汰原因", "");
  lines.push(
    "> 这里保留节点 displayName、机场、国家码、TTFB、四态结论与淘汰原因；不输出原始响应体、originalServer、明文出口 IP、Token、密码/UUID 或专属 DoH。",
    "",
  );
  lines.push(
    "| 节点 displayName | 机场 | ingress | 国家码 | TTFB 延迟 | connectivity 延迟 | 四态结论 | 结果 / 淘汰原因 |",
    "| --- | --- | --- | --- | ---: | ---: | --- | --- |",
  );
  for (const node of sortedNodes) {
    const id = node.id;
    const stateSummary = PROBE_IDS.map(
      (probe) => `${probe}=${probeState(observations, probe, id)}`,
    ).join(" · ");
    const rawCountry = observations.ipMeta?.[id]?.facts?.country;
    const metaCountry =
      typeof rawCountry === "string" ? normalizeCountryCode(rawCountry) : null;
    const rawGl = observations.youtube?.[id]?.facts?.gl;
    const youtubeGl =
      typeof rawGl === "string" ? normalizeCountryCode(rawGl) : null;
    const country = metaCountry ?? (youtubeGl ? `YT:${youtubeGl}` : "—");
    const ttfb = observations.youtube?.[id]?.facts?.ttfbMs;
    const ttfbText = finiteNumber(ttfb) ? `${ttfb} ms` : "—";
    const latency = observations.connectivity?.[id]?.facts?.latencyMs;
    const latencyText = finiteNumber(latency) ? `${latency} ms` : "—";
    const memberships = index.memberships.get(id) ?? [];
    const reasons = collectEliminationReasons({
      plan,
      policy,
      observations,
      index,
      node,
    });
    const outcomeParts: string[] = [];
    if (memberships.length > 0) {
      outcomeParts.push(`入选：${memberships.join("、")}`);
    }
    if (reasons.length > 0) {
      outcomeParts.push(`未入选：${reasons.join("；")}`);
    }
    const outcome =
      outcomeParts.length > 0
        ? outcomeParts.join(" ｜ ")
        : "未纳入本轮候选或无观测";

    lines.push(
      `| ${codeCell(node.displayName)} | ${tableCell(node.providerName)} | ${tableCell(node.ingressId)} | ${tableCell(country)} | ${tableCell(ttfbText)} | ${tableCell(latencyText)} | ${tableCell(stateSummary)} | ${tableCell(outcome)} |`,
    );
  }
  lines.push("");
  return lines;
}

/** Renders a deterministic Markdown report from plan + diff + node evidence. */
export function renderReport(options: RenderReportOptions): string {
  const {
    plan,
    policy,
    nodes,
    observations,
    diff,
    extraWarnings = [],
    previewOnly = false,
  } = options;
  const out: string[] = [];
  const push = (...lines: string[]): void => {
    out.push(...lines);
  };
  const nodeById = new Map<string, NormalizedNode>();
  for (const node of nodes) nodeById.set(node.id, node);

  push("# Edge Builder 报告", "");
  push(`- 状态：**${STATUS_TEXT[plan.status]}**`);
  if (previewOnly) {
    push(
      "- 模式：**仅只读预览（`previewOnly: true`）** — 未提供 `VAULT_ADMIN_TOKEN`，未锁定 `baselineMainVersion`，本次产物不可直接 CAS 发布。",
    );
  }
  push(
    `- plan schema：${plan.schemaVersion}；policy version：${plan.policyVersion}`,
  );
  push(
    "- 脱敏：仅严格隐藏订阅 URL、Token、密码/UUID、originalServer、明文出口 IP、专属 DoH 与原始异常响应体；节点名、机场、国家码、TTFB、四态结论、淘汰原因、托管组名与 Diff 均展示。",
  );
  push("");

  // -------------------------------------------------------------------------
  // Alerts
  // -------------------------------------------------------------------------
  push("## 告警");
  if (plan.alerts.length === 0) {
    push("", "无。");
  } else {
    push("", "| 级别 | 代码 | 出口组 | 说明 |", "| --- | --- | --- | --- |");
    for (const alert of plan.alerts) {
      push(
        `| ${tableCell(alert.severity.toUpperCase())} | ${inlineCode(alert.code)} | ${tableCell(alertEdgeName(plan, alert))} | ${tableCell(redactUrlsInText(alert.message))} |`,
      );
    }
  }
  if (extraWarnings.length > 0) {
    push("", "### 补丁警告", "");
    for (const warning of extraWarnings) {
      push(`- ${tableCell(redactUrlsInText(warning))}`);
    }
  }
  push("");

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  const e1 = plan.edges.edge01;
  const e2 = plan.edges.edge02;
  const e3 = plan.edges.edge03;
  const e3TierSummary =
    e3.tiers.length === 0
      ? "—"
      : e3.tiers
          .map(
            (tier) => `T${tier.tier} ${tier.country}（${tier.counts.total}）`,
          )
          .join(" / ");
  const ttfbRange =
    e2.ttfb.minMs === null || e2.ttfb.maxMs === null
      ? "—"
      : `${e2.ttfb.minMs}–${e2.ttfb.maxMs} ms`;
  push("## 出口组摘要", "");
  push(
    "| 出口组 | 外层策略组 | 有效节点 | 冻结 | 选择概览 |",
    "| --- | --- | ---: | --- | --- |",
  );
  push(
    `| Edge 01 | ${tableCell(e1.groupNames.outer)} | ${e1.effectiveNodes} | ${e1.frozen ? "是" : "否"} | Flower 低倍率 ${e1.counts.flowerLowMultiplier} / IMM 精选 ${e1.counts.immFallback}；保留地区组 ${e1.preservedGroups.length} |`,
  );
  const e2SummarySuffix = e2.degradedToEdge01
    ? `；已降级兜底至 ${e1.groupNames.outer}`
    : e2.fallbackToEdge01 && e2.effectiveNodes > 0 && e1.effectiveNodes > 0
      ? `；末尾兜底 ${e1.groupNames.outer}`
      : "";
  push(
    `| Edge 02 | ${tableCell(e2.groupNames.outer)} | ${e2.effectiveNodes} | ${e2.frozen ? "是" : "否"} | 优选 ${e2.counts.flowerPreferred} / 备选 ${e2.counts.flowerBackup} / IMM ${e2.counts.immFallback}；TTFB ${ttfbRange}${tableCell(e2SummarySuffix)} |`,
  );
  push(
    `| Edge 03 | ${tableCell(e3.groupNames.outer)} | ${e3.effectiveNodes} | ${e3.frozen ? "是" : "否"} | ${tableCell(e3TierSummary)} |`,
  );
  push("");

  // -------------------------------------------------------------------------
  // Edge 01
  // -------------------------------------------------------------------------
  const sel1 = plan.selections.edge01;
  const e1AutoGroup = plan.groups.find(
    (group) => group.name === e1.groupNames.auto,
  );
  const e1AutoChildren = e1AutoGroup?.proxies ?? [];
  push("### Edge 01 · 主力日常 + 全量手动托底", "");
  push(
    `- 外层 ${inlineCode(e1.groupNames.outer)}：select，自动项固定第一；use 顺序为 ${inlineCode(plan.providers.order.map((p) => plan.providers.names[p]).join(" → "))}。`,
  );
  push(
    `- ${inlineCode(e1.groupNames.auto)}（${groupInfo(plan, e1.groupNames.auto)}）：fallback 子项 ${e1AutoChildren.map((name) => inlineCode(name)).join(" → ") || "（无）"}；不包含 Flower 普通节点，不铺开全量节点。`,
  );
  if (
    sel1.flowerLowMultiplierTiers &&
    e1.flowerLowMultiplierTiers &&
    e1.flowerLowMultiplierTiers.length > 0
  ) {
    for (const [index, ids] of sel1.flowerLowMultiplierTiers.entries()) {
      if (ids.length === 0) continue;
      const tierName =
        e1.flowerLowMultiplierTiers.find((entry) => entry.tier === index + 1)
          ?.name ?? edge01LowTierGroupName(policy, index);
      push(
        `- ${inlineCode(tierName)}（${groupInfo(plan, tierName)}）：${ids.length} 个 → ${nodeList(plan, ids, nodeById)}`,
      );
    }
  } else {
    push(
      `- ${inlineCode(e1.groupNames.flowerLowMultiplier)}（${groupInfo(plan, e1.groupNames.flowerLowMultiplier)}）：${e1.counts.flowerLowMultiplier} 个 → ${nodeList(plan, sel1.flowerLowMultiplier, nodeById)}`,
    );
  }
  push(
    `- ${inlineCode(e1.groupNames.immFallback)}（${groupInfo(plan, e1.groupNames.immFallback)}）：${e1.counts.immFallback} 个 → ${nodeList(plan, sel1.immFallback, nodeById)}`,
  );
  push(
    `- 外层保留的原模板地区分组（${e1.preservedGroups.length}）：${e1.preservedGroups.length ? e1.preservedGroups.map((name) => inlineCode(name)).join("、") : "（无）"}`,
  );
  push(
    `- IMM 入口覆盖：已确认 ${e1.ingressCoverage.confirmedIngressIds.length} 个${
      e1.ingressCoverage.confirmedIngressIds.length
        ? `（${e1.ingressCoverage.confirmedIngressIds.map((id) => inlineCode(id)).join("、")}）`
        : ""
    }；unknown 节点 ${e1.ingressCoverage.unknownIngressNodes} 个；独立出口指纹 ${e1.ingressCoverage.distinctEgressFingerprints} 个 / ${e1.ingressCoverage.egressFingerprintKnownNodes} 个节点带指纹。`,
  );
  push("");

  // -------------------------------------------------------------------------
  // Edge 02
  // -------------------------------------------------------------------------
  const sel2 = plan.selections.edge02;
  const e2AutoGroup = plan.groups.find(
    (group) => group.name === e2.groupNames.auto,
  );
  const e2AutoChildren = e2AutoGroup?.proxies ?? [];
  const e2OuterGroup = plan.groups.find(
    (group) => group.name === e2.groupNames.outer,
  );
  const e2OuterChildren = e2OuterGroup?.proxies ?? [];
  const patternsActive = plan.alerts.some(
    (alert) => alert.code === "E02_PREFERRED_PATTERNS_ACTIVE",
  );
  push("### Edge 02 · YouTube 去广告（动态 TTFB 分级）", "");
  push(
    `- 动态阈值：优选 TTFB ≤ ${e2.thresholds.preferredTtfbMs} ms；备选 ${e2.thresholds.preferredTtfbMs} < TTFB ≤ ${e2.thresholds.maxTtfbMs} ms；> ${e2.thresholds.maxTtfbMs} ms 淘汰。没有国家优先级硬编码。`,
  );
  push(
    `- ${inlineCode(e2.groupNames.auto)}（${groupInfo(plan, e2.groupNames.auto)}）：fallback 子项 ${e2AutoChildren.map((name) => inlineCode(name)).join(" → ") || "（无）"}。`,
  );
  push(
    `- ${inlineCode(e2.groupNames.flowerPreferred)}（${groupInfo(plan, e2.groupNames.flowerPreferred)}）：${e2.counts.flowerPreferred} 个 → ${nodeList(plan, sel2.flowerPreferred, nodeById)}`,
  );
  push(
    `- ${inlineCode(e2.groupNames.flowerBackup)}（${groupInfo(plan, e2.groupNames.flowerBackup)}）：${e2.counts.flowerBackup} 个 → ${nodeList(plan, sel2.flowerBackup, nodeById)}`,
  );
  push(
    `- ${inlineCode(e2.groupNames.immFallback)}（${groupInfo(plan, e2.groupNames.immFallback)}）：${e2.counts.immFallback} 个 → ${nodeList(plan, sel2.immFallback, nodeById)}`,
  );
  if (e2.fallbackToEdge01) {
    if (e2.degradedToEdge01) {
      push(
        `- 主力兜底 fallbackToEdge01：已启用（**已触发零去广告节点降级** ` +
          `${inlineCode("E02_DEGRADED_TO_EDGE01")}）；自动组 ${inlineCode(e2.groupNames.auto)} → ${inlineCode(e1.groupNames.auto)}，外层 ${inlineCode(e2.groupNames.outer)} 子项 ${e2OuterChildren.map((name) => inlineCode(name)).join(" / ") || "（无）"}。`,
      );
    } else if (e2.effectiveNodes > 0 && e1.effectiveNodes > 0) {
      push(
        `- 主力兜底 fallbackToEdge01：已启用；自动组 ${inlineCode(e2.groupNames.auto)} 末尾兜底 ${inlineCode(e1.groupNames.auto)}，外层 ${inlineCode(e2.groupNames.outer)} 末尾兜底 ${inlineCode(e1.groupNames.outer)}。`,
      );
    } else {
      push(
        `- 主力兜底 fallbackToEdge01：已启用（本轮未附加：Edge 02 处于冻结/Fail-Closed 或 Edge 01 无有效节点）。`,
      );
    }
  } else {
    push("- 主力兜底 fallbackToEdge01：未启用（默认 false）。");
  }
  push(
    `- 当前选择实测 TTFB 范围：${ttfbRange}；优选类型 ${inlineCode(e2.preferredType)}，tolerance ${e2.toleranceMs} ms。`,
  );
  push(
    `- 临时偏好 preferredPatterns：${
      patternsActive
        ? `已启用，当前选择命中 ${e2.preferredPatternMatches} 个`
        : "未启用或未命中（默认留空）"
    }；只能提升已通过全部门槛的节点，不绕过验证。`,
  );
  push("");

  // -------------------------------------------------------------------------
  // Edge 03
  // -------------------------------------------------------------------------
  const sel3 = plan.selections.edge03;
  const h = e3.hysteresis;
  push("### Edge 03 · AI 与 Google（Flower 排名 + 国家滞后）", "");
  if (e3.ranking.length === 0) {
    push("- Flower-only 国家排名：无高纯净 Flower 国家。");
  } else {
    push("- Flower-only 国家排名（仅高纯净 Flower 节点；IMM 不参与）：");
    e3.ranking.forEach((entry, index) => {
      const averageScore =
        entry.avgAbuserScore === null
          ? "无有效分"
          : entry.avgAbuserScore.toFixed(3);
      push(
        `  ${index + 1}. ${inlineCode(entry.country)} — Flower 高纯净 ${entry.flowerHealthy} 个，独立出口指纹 ${entry.distinctFlowerEgress} 个（缺指纹 ${entry.egressUnknown} 个），住宅型(hosting=false) ${entry.residentialFlower} 个，平均 abuserScore ${averageScore}`,
      );
    });
  }
  push(
    `- 主选国：${h.selectedPrimary ? inlineCode(h.selectedPrimary) : "—"}；上一轮主选：${h.previousPrimary ? inlineCode(h.previousPrimary) : "—"}；keptPrevious=${h.keptPrevious}；reason=${inlineCode(h.reason)} — ${HYSTERESIS_TEXT[h.reason]}`,
  );
  push(
    `- 滞后比较：challenger=${h.challenger ? inlineCode(h.challenger) : "—"}，nodeLead=${h.nodeLead ?? "—"}，egressLead=${h.egressLead ?? "—"}；阈值 minHealthyDepth=${e3.thresholds.minHealthyDepth}、leadNodes=${e3.thresholds.leadNodes}、leadEgressDomains=${e3.thresholds.leadEgressDomains}。`,
  );
  for (const tier of e3.tiers) {
    const tierSelection = sel3.tiers.find(
      (candidate) => candidate.tier === tier.tier,
    );
    push(
      "",
      `- **T${tier.tier} · ${tier.country}** — ${inlineCode(tier.groupName)}（${groupInfo(plan, tier.groupName)}），共 ${tier.counts.total} 个：`,
    );
    if (!tierSelection) continue;
    push(
      `  - ${inlineCode(tier.childGroupNames.flowerLowMultiplier)}（Flower 低倍率，${tier.counts.flowerLowMultiplier}）：${nodeList(plan, tierSelection.flowerLowMultiplier, nodeById)}`,
    );
    push(
      `  - ${inlineCode(tier.childGroupNames.flowerRegular)}（Flower 常规，${tier.counts.flowerRegular}）：${nodeList(plan, tierSelection.flowerRegular, nodeById)}`,
    );
    push(
      `  - ${inlineCode(tier.childGroupNames.immFallback)}（IMM 兜底，${tier.counts.immFallback}）：${nodeList(plan, tierSelection.immFallback, nodeById)}`,
    );
  }
  if (e3.tiers.length === 0) push("- 国家梯队：无（Fail-Closed）。");
  if (e3.degradedIpMeta > 0) {
    push(
      `- IP 元数据降级：${e3.degradedIpMeta} 个 PASS 观测缺少欺诈/家宽分（仅提示，不额外淘汰）。`,
    );
  }
  push("");

  // -------------------------------------------------------------------------
  // Per-node evidence
  // -------------------------------------------------------------------------
  push(...renderNodeDetails(plan, policy, nodes, observations));

  // -------------------------------------------------------------------------
  // Probe states
  // -------------------------------------------------------------------------
  push("## 探针四态统计（UNKNOWN 不视为节点死亡）", "");
  push(
    "| 探针 | attempted | PASS | FAIL | UNKNOWN | SKIPPED | UNKNOWN 比例 | 熔断 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  for (const probe of PROBE_IDS) {
    const stat = plan.guard.probes[probe];
    push(
      `| ${inlineCode(probe)} | ${stat.attempted} | ${stat.pass} | ${stat.fail} | ${stat.unknown} | ${stat.skipped} | ${percent(stat.unknownRatio)} | ${stat.tripped ? "**是**" : "否"} |`,
    );
  }
  push("");
  push(
    `- 熔断阈值：UNKNOWN 比例严格大于 ${percent(plan.guard.unknownRatioLimit)}；冻结出口组：${plan.guard.frozenEdges.length ? plan.guard.frozenEdges.map((edge) => inlineCode(edge)).join("、") : "无"}；Fail-Closed：${plan.guard.failClosedEdges.length ? plan.guard.failClosedEdges.map((edge) => inlineCode(edge)).join("、") : "无"}；核心基线集体异常：${plan.guard.baselineAnomaly ? "是" : "否"}。`,
  );
  push("");

  // -------------------------------------------------------------------------
  // Inventory
  // -------------------------------------------------------------------------
  push("## 输入清单摘要", "");
  for (const provider of plan.providers.order) {
    const inv = plan.inventory.providers[provider];
    const mapped = Object.entries(inv.ingressCounts);
    push(
      `- ${inlineCode(plan.providers.names[provider])}（${inlineCode(provider)}）：${inv.total} 个节点；已映射入口 ${
        mapped.length
          ? mapped.map(([id, count]) => `${inlineCode(id)}×${count}`).join("、")
          : "无"
      }；ingressId=unknown ${inv.unknownIngress} 个。`,
    );
  }
  push(
    `- 合计 ${plan.inventory.total} 个节点；报告不渲染 originalServer、明文出口 IP、订阅 URL、Token、密码/UUID、专属 DoH 或原始响应体。`,
  );
  push("");

  // -------------------------------------------------------------------------
  // Managed group diff
  // -------------------------------------------------------------------------
  push("## 托管组 Diff");
  if (!diff) {
    push("", "（本次未提供补丁 Diff）");
  } else {
    push("");
    push(`- 是否有语义变化：${diff.hasChanges ? "**是**" : "否"}`);
    const groupsWithChanges = diff.groups.filter(
      (group) => group.status !== "unchanged",
    );
    const unchangedGroups = diff.groups.filter(
      (group) => group.status === "unchanged",
    );
    const counts: Record<GroupDiffStatus, number> = {
      added: 0,
      removed: 0,
      changed: 0,
      unchanged: 0,
    };
    for (const group of diff.groups) counts[group.status] += 1;
    push(
      `- 托管组：新增 ${counts.added}、修改 ${counts.changed}、移除 ${counts.removed}、未变 ${counts.unchanged}`,
    );
    if (groupsWithChanges.length === 0) {
      push("", "托管策略组语义无变化。");
    } else {
      push("", "### 变更的托管策略组");
      for (const entry of groupsWithChanges) renderDiffEntry(entry, out);
    }
    if (unchangedGroups.length > 0) {
      push(
        "",
        `未变（${unchangedGroups.length}）：${unchangedGroups.map((group) => inlineCode(group.name)).join("、")}`,
      );
    }
    push("", "### 显式 use 顺序修正（仅 managed.reorderUse）");
    const changedReorders = diff.useReorders.filter((entry) => entry.changed);
    if (changedReorders.length === 0) {
      push("", "无变化。");
    } else {
      for (const entry of changedReorders) {
        push(
          `- ${inlineCode(entry.group)}：${entry.before.map((name) => inlineCode(name)).join(" → ")} ⇒ ${entry.after.map((name) => inlineCode(name)).join(" → ")}`,
        );
      }
    }
    const unchangedCount = diff.useReorders.length - changedReorders.length;
    if (unchangedCount > 0) {
      push("", `另有 ${unchangedCount} 个显式声明的组 use 顺序未变。`);
    }
    push(
      "",
      "> Diff 展示托管组名、filter、proxies、use、type 等；URL 仅脱敏 userinfo/query 及疑似订阅或 DoH 路径，未识别字段不展示。",
    );
  }
  push("");

  return `${out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd()}\n`;
}
