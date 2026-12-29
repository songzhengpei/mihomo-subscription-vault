import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import {
  fetchVaultBytes,
  loadVaultReadOnlySnapshot,
  sha256HexText,
  VaultRequestError,
  type VaultHttpOptions,
  type VaultReadOnlySnapshot,
} from "./inputs";
import {
  lastVerifiedFromPlan,
  type LastVerifiedState,
  type Plan,
} from "./planner";
import {
  getRecentPublishedRunIds,
  listRunIds,
  MAX_PUBLISHED_RUNS,
  pruneOldRuns,
  readPublishReceipt,
  readRunArtifactText,
  readRunManifest,
  StateError,
  writeLastVerified,
  writePublishReceipt,
  type PublishReceipt,
  type RunManifest,
} from "./state";

export type PublishErrorCode =
  | "NO_VALIDATED_RUN"
  | "RUN_NOT_VALIDATED"
  | "RUN_BLOCKED"
  | "ARTIFACT_INVALID"
  | "PLAN_INVALID"
  | "MISSING_BASELINE_VERSION"
  | "DEPENDENCY_DRIFT"
  | "CAS_CONFLICT"
  | "UPLOAD_FAILED"
  | "SYNC_FAILED"
  | "AGGREGATE_FAILED"
  | "SETTINGS_NOT_SAVED"
  | "INVALID_UPLOAD_RESPONSE"
  | "READBACK_FAILED"
  | "READBACK_MISMATCH"
  | "UPLOAD_OUTCOME_UNKNOWN"
  | "STATE_WRITE_FAILED";

export class PublishError extends Error {
  constructor(
    public readonly code: PublishErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "PublishError";
  }
}

export interface PublishOptions extends VaultHttpOptions {
  stateDir: string;
  baseUrl: string;
  downloadToken: string;
  adminToken: string;
  /** Omit to choose the newest immutable run whose manifest says validated. */
  runId?: string;
  /** Override only the upload timeout (the upload may trigger Vault sync). */
  uploadTimeoutMs?: number;
  now?: Date;
}

export interface PublishResult {
  ok: true;
  runId: string;
  baselineMainVersion: string;
  publishedVersionId: string;
  acceptedAt: string;
  dependencyDigests: Record<"flower" | "imm", string>;
  mainGeneratedSha256: string;
  readbackSha256: string;
  lastVerified: LastVerifiedState;
  receipt: PublishReceipt;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeRemoteMessage(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/https?:\/\/\S+/gi, "<url>")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "<redacted>")
    .slice(0, 300);
}

function parsedYaml(text: string, label: string): unknown {
  const document = parseDocument(text, { uniqueKeys: true, merge: true });
  if (document.errors.length > 0) {
    throw new PublishError(
      label === "plan" ? "PLAN_INVALID" : "READBACK_MISMATCH",
      `${label} YAML/JSON 无法解析为文档`,
    );
  }
  try {
    return document.toJS();
  } catch {
    throw new PublishError(
      label === "plan" ? "PLAN_INVALID" : "READBACK_MISMATCH",
      `${label} 无法转换为普通对象`,
    );
  }
}

function selectedNodeIds(plan: Plan): string[] {
  const ids = new Set<string>();
  for (const id of plan.selections.edge01.flowerLowMultiplier) ids.add(id);
  for (const id of plan.selections.edge01.immFallback) ids.add(id);
  for (const id of plan.selections.edge02.flowerPreferred) ids.add(id);
  for (const id of plan.selections.edge02.flowerBackup) ids.add(id);
  for (const id of plan.selections.edge02.immFallback) ids.add(id);
  for (const tier of plan.selections.edge03.tiers) {
    for (const id of tier.flowerLowMultiplier) ids.add(id);
    for (const id of tier.flowerRegular) ids.add(id);
    for (const id of tier.immFallback) ids.add(id);
  }
  return [...ids];
}

function validatePlanArtifact(value: unknown): Plan {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    value.kind !== "edge-builder-plan" ||
    !isRecord(value.selections) ||
    !isRecord(value.managed) ||
    !isRecord(value.managed.groups) ||
    !isRecord(value.providers) ||
    !isRecord(value.providers.names)
  ) {
    throw new PublishError(
      "PLAN_INVALID",
      "plan.json 不是可消费的 Edge Builder Plan",
    );
  }
  const plan = value as unknown as Plan;
  if (plan.status === "blocked") {
    throw new PublishError("RUN_BLOCKED", "blocked 的 run 不允许发布");
  }
  for (const name of [
    plan.managed.groups.edge01,
    plan.managed.groups.edge02,
    plan.managed.groups.edge03,
  ]) {
    if (typeof name !== "string" || name.length === 0) {
      throw new PublishError("PLAN_INVALID", "plan.json 缺少三个外层托管组名");
    }
  }
  return plan;
}

async function readRequiredArtifact(
  stateDir: string,
  runId: string,
  path: string,
): Promise<string> {
  try {
    return await readRunArtifactText(stateDir, runId, path);
  } catch (error) {
    if (error instanceof StateError) {
      throw new PublishError(
        "ARTIFACT_INVALID",
        `run artifact 校验失败：${path}`,
        {
          stateCode: error.code,
          artifact: path,
        },
      );
    }
    throw error;
  }
}

async function loadValidatedRun(
  stateDir: string,
  requestedRunId?: string,
): Promise<{
  runId: string;
  manifest: RunManifest;
  plan: Plan;
  mainYaml: string;
}> {
  let runId = requestedRunId;
  if (runId === undefined) {
    const ids = await listRunIds(stateDir);
    for (const candidate of [...ids].reverse()) {
      const manifest = await readRunManifest(stateDir, candidate);
      if (manifest.validation?.ok === true) {
        runId = candidate;
        break;
      }
    }
    if (runId === undefined) {
      throw new PublishError(
        "NO_VALIDATED_RUN",
        "state/runs 中没有通过三层校验的 run，拒绝发布。",
      );
    }
  }
  const manifest = await readRunManifest(stateDir, runId);
  if (manifest.validation?.ok !== true || manifest.planStatus === "blocked") {
    throw new PublishError(
      "RUN_NOT_VALIDATED",
      `run ${runId} 未通过三层校验或被阻断，拒绝发布。`,
      { runId },
    );
  }
  if (!manifest.artifacts.some((item) => item.path === "main.generated.yaml")) {
    throw new PublishError(
      "ARTIFACT_INVALID",
      `run ${runId} 缺少 main.generated.yaml`,
      { runId },
    );
  }
  if (!manifest.artifacts.some((item) => item.path === "plan.json")) {
    throw new PublishError("ARTIFACT_INVALID", `run ${runId} 缺少 plan.json`, {
      runId,
    });
  }
  // Both reads verify manifest SHA-256 + byte length and never re-render.
  const planText = await readRequiredArtifact(stateDir, runId, "plan.json");
  const mainYaml = await readRequiredArtifact(
    stateDir,
    runId,
    "main.generated.yaml",
  );
  let planValue: unknown;
  try {
    planValue = JSON.parse(planText);
  } catch {
    throw new PublishError("PLAN_INVALID", "plan.json 不是合法 JSON");
  }
  return {
    runId,
    manifest,
    plan: validatePlanArtifact(planValue),
    mainYaml,
  };
}

function dependencyDigests(
  manifest: RunManifest,
): Record<"flower" | "imm", string> {
  const providers = manifest.inputDigests.providers;
  if (
    typeof providers.flower !== "string" ||
    typeof providers.imm !== "string"
  ) {
    throw new PublishError(
      "DEPENDENCY_DRIFT",
      "manifest 缺少 flower/imm 依赖摘要，无法在发布前复核。",
    );
  }
  return { flower: providers.flower, imm: providers.imm };
}

function assertDependenciesUnchanged(
  current: VaultReadOnlySnapshot,
  expected: Record<"flower" | "imm", string>,
): void {
  for (const provider of ["flower", "imm"] as const) {
    if (current.providers[provider].sha256 !== expected[provider]) {
      throw new PublishError(
        "DEPENDENCY_DRIFT",
        `${provider} 快照摘要相对构建期已漂移，拒绝发布。`,
        {
          provider,
          expectedSha256: expected[provider],
          currentSha256: current.providers[provider].sha256,
        },
      );
    }
  }
}

function parseJsonResponse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function uploadErrorCode(
  status: number,
  payload: unknown,
): { code: PublishErrorCode; message: string } {
  const error =
    isRecord(payload) && isRecord(payload.error) ? payload.error : {};
  const rawMessage = typeof error.message === "string" ? error.message : "";
  const message = safeRemoteMessage(rawMessage);
  if (
    status === 409 ||
    /请刷新后重试|版本.*变化|版本.*冲突|CAS|conflict/i.test(rawMessage)
  ) {
    return { code: "CAS_CONFLICT", message: message || "Vault 基线版本冲突" };
  }
  return {
    code: "UPLOAD_FAILED",
    message: message || `Vault 上传失败（HTTP ${status}）`,
  };
}

function assertUploadResponseSafe(payload: unknown): {
  versionId: string;
  syncStatus: string | null;
} {
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.data)) {
    throw new PublishError(
      "INVALID_UPLOAD_RESPONSE",
      "Vault 上传响应缺少 ok:true/data，未通过严格验收。",
    );
  }
  const data = payload.data;
  if (typeof data.versionId !== "string" || data.versionId.length === 0) {
    throw new PublishError(
      "INVALID_UPLOAD_RESPONSE",
      "Vault 上传响应缺少新版本号，未通过严格验收。",
    );
  }
  const sync = isRecord(data.mainConfigSync) ? data.mainConfigSync : null;
  const syncStatus =
    sync && typeof sync.status === "string" ? sync.status : null;
  if (syncStatus === "failed") {
    throw new PublishError(
      "SYNC_FAILED",
      "Vault 已上传但 mainConfigSync.status=failed，未写入 last-verified。",
      { publishedVersionId: data.versionId },
    );
  }
  if (data.aggregateFailed === true) {
    throw new PublishError(
      "AGGREGATE_FAILED",
      "Vault 上报 aggregateFailed=true，未写入 last-verified。",
      { publishedVersionId: data.versionId },
    );
  }
  if (data.settingsSaved === false) {
    throw new PublishError(
      "SETTINGS_NOT_SAVED",
      "Vault 上报 settingsSaved=false，未写入 last-verified。",
      { publishedVersionId: data.versionId },
    );
  }
  return { versionId: data.versionId, syncStatus };
}

function readbackFailure(
  message: string,
  details: Record<string, unknown> = {},
): never {
  throw new PublishError("READBACK_MISMATCH", message, details);
}

function assertReadback(
  expectedMainYaml: string,
  actualMainYaml: string,
  plan: Plan,
  options: { baseUrl: string; downloadToken: string },
): void {
  const expected = parsedYaml(expectedMainYaml, "expected");
  const actual = parsedYaml(actualMainYaml, "actual");
  if (!isRecord(expected) || !isRecord(actual)) {
    readbackFailure("回读配置与预期 main.generated.yaml 不是 YAML 映射。");
  }
  const expectedGroups = expected["proxy-groups"];
  const actualGroups = actual["proxy-groups"];
  if (!Array.isArray(expectedGroups) || !Array.isArray(actualGroups)) {
    readbackFailure("回读配置缺少 proxy-groups。");
  }
  for (const name of [
    plan.managed.groups.edge01,
    plan.managed.groups.edge02,
    plan.managed.groups.edge03,
    ...(plan.managed.udpGroup ? [plan.managed.udpGroup] : []),
  ]) {
    if (!actualGroups.some((group) => isRecord(group) && group.name === name)) {
      readbackFailure(`回读配置缺少外层托管组 ${name}。`, { group: name });
    }
  }
  const expectedHidden = expectedGroups.filter(
    (group): group is Record<string, unknown> =>
      isRecord(group) && group.hidden === true,
  );
  if (expectedHidden.length === 0) {
    readbackFailure("预期配置不含任何托管隐藏组，拒绝验收。");
  }
  const actualGroupByName = new Map<string, unknown>();
  for (const group of actualGroups) {
    if (isRecord(group) && typeof group.name === "string") {
      actualGroupByName.set(group.name, group);
    }
  }
  for (const hidden of expectedHidden) {
    const name = hidden.name;
    if (typeof name !== "string" || !actualGroupByName.has(name)) {
      readbackFailure(`回读配置缺少托管隐藏组 ${String(name)}。`, {
        group: name,
      });
    }
  }
  if (!isDeepStrictEqual(actualGroups, expectedGroups)) {
    readbackFailure("回读配置的 proxy-groups 与构建产物不一致。");
  }

  const immName = plan.providers.names.imm;
  const providers = actual["proxy-providers"];
  const immProvider = isRecord(providers) ? providers[immName] : undefined;
  if (!isRecord(immProvider) || typeof immProvider.url !== "string") {
    readbackFailure(`回读配置缺少 ${immName} 托管引用。`);
  }
  let url: URL;
  let base: URL;
  try {
    url = new URL(immProvider.url);
    base = new URL(options.baseUrl);
  } catch {
    readbackFailure(`回读配置的 ${immName} URL 非法。`);
  }
  const managed = /^\/managed-provider\/imm\/([0-9a-f]{64})\/([^/]+)$/.exec(
    url.pathname,
  );
  let token = "";
  try {
    token = managed?.[2] ? decodeURIComponent(managed[2]) : "";
  } catch {
    token = "";
  }
  if (
    url.origin !== base.origin ||
    managed === null ||
    token !== options.downloadToken
  ) {
    readbackFailure(`回读配置的 ${immName} 不是本 Vault 的托管 IMM 引用。`);
  }
  const digest = managed?.[1];
  if (
    digest === undefined ||
    immProvider.path !== `./proxy_providers/imm-managed-${digest}.yaml`
  ) {
    readbackFailure(`回读配置的 ${immName} 托管快照路径与摘要不一致。`);
  }
}

async function readBackMain(
  options: PublishOptions,
  requestOptions: VaultHttpOptions,
): Promise<{ yaml: string; sha256: string }> {
  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    throw new PublishError("READBACK_FAILED", "Vault baseUrl 非法");
  }
  const url = new URL(
    `/config/main/${encodeURIComponent(options.downloadToken)}`,
    base.origin,
  ).href;
  try {
    const response = await fetchVaultBytes(
      url,
      {
        method: "GET",
        headers: { Accept: "text/yaml, application/yaml, text/plain;q=0.9" },
      },
      requestOptions,
    );
    if (response.status !== 200) {
      throw new PublishError(
        "READBACK_FAILED",
        `发布后回读失败（HTTP ${response.status}），未写入 last-verified。`,
        { status: response.status },
      );
    }
    return {
      yaml: response.text,
      sha256: createHash("sha256").update(response.bytes).digest("hex"),
    };
  } catch (error) {
    if (error instanceof PublishError) throw error;
    throw new PublishError(
      "READBACK_FAILED",
      "发布后回读请求失败，未写入 last-verified；未触发自动回滚。",
      {
        causeCode: error instanceof VaultRequestError ? error.code : "UNKNOWN",
      },
    );
  }
}

async function reconcileTimedOutUpload(
  options: PublishOptions,
  requestOptions: VaultHttpOptions,
  error: unknown,
  immProviderName: string,
): Promise<never> {
  let current: VaultReadOnlySnapshot | null = null;
  try {
    current = await loadVaultReadOnlySnapshot({
      ...requestOptions,
      baseUrl: options.baseUrl,
      downloadToken: options.downloadToken,
      adminToken: options.adminToken,
      requireAdminMetadata: true,
      policy: {
        providers: { imm: { name: immProviderName } },
      },
    });
  } catch {
    current = null;
  }
  const currentVersion = current?.baselineMainVersion ?? null;
  throw new PublishError(
    "UPLOAD_OUTCOME_UNKNOWN",
    `Vault 上传请求超时/中断；已先查询线上状态，未进行盲目重传。${currentVersion ? `当前线上 main 版本：${currentVersion}。` : "当前线上状态查询失败，请人工核对后再决定是否发布。"}`,
    {
      causeCode: error instanceof VaultRequestError ? error.code : "UNKNOWN",
      ...(currentVersion ? { currentMainVersion: currentVersion } : {}),
      retried: false,
      lastVerifiedWritten: false,
    },
  );
}

/**
 * Publishes one immutable, already-validated run. It never re-plans, probes or
 * re-renders. Only successful upload-response checks + readback reach the
 * state-writing functions; any failure leaves last-verified untouched.
 */
export async function publishRun(
  options: PublishOptions,
): Promise<PublishResult> {
  const requestOptions: VaultHttpOptions = {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  };
  const run = await loadValidatedRun(options.stateDir, options.runId);
  const expectedDeps = dependencyDigests(run.manifest);
  if (!run.manifest.baselineMainVersion) {
    throw new PublishError(
      "MISSING_BASELINE_VERSION",
      "run manifest 缺少构建期 baselineMainVersion，拒绝发布。",
    );
  }
  const baselineMainVersion = run.manifest.baselineMainVersion;
  const immProviderName = run.plan.providers.names.imm;
  const metadataPolicy = { providers: { imm: { name: immProviderName } } };

  // Pre-flight dependency drift check only; the current main version is not
  // used to short-circuit CAS, so Worker's X-Vault-Expected-Version is still
  // the authoritative compare-and-swap.
  const current = await loadVaultReadOnlySnapshot({
    ...requestOptions,
    baseUrl: options.baseUrl,
    downloadToken: options.downloadToken,
    adminToken: options.adminToken,
    requireAdminMetadata: true,
    policy: metadataPolicy,
  });
  assertDependenciesUnchanged(current, expectedDeps);
  if (!current.mainName) {
    throw new PublishError("UPLOAD_FAILED", "Vault 元数据缺少 main 展示名");
  }

  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    throw new PublishError("UPLOAD_FAILED", "Vault baseUrl 非法");
  }
  const uploadUrl = new URL("/api/providers/main/upload", base.origin).href;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? 60_000;
  let uploadResponse;
  try {
    uploadResponse = await fetchVaultBytes(
      uploadUrl,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.adminToken}`,
          "X-Vault-Expected-Version": baselineMainVersion,
          "X-Vault-Name": encodeURIComponent(current.mainName),
          "Content-Type": "text/yaml; charset=utf-8",
          Accept: "application/json",
        },
        body: run.mainYaml,
      },
      { ...requestOptions, timeoutMs: uploadTimeoutMs },
    );
  } catch (error) {
    if (
      error instanceof VaultRequestError &&
      (error.code === "TIMEOUT" || error.code === "NETWORK")
    ) {
      return reconcileTimedOutUpload(
        options,
        requestOptions,
        error,
        immProviderName,
      );
    }
    throw error;
  }

  const payload = parseJsonResponse(uploadResponse.text);
  if (uploadResponse.status < 200 || uploadResponse.status >= 300) {
    const classified = uploadErrorCode(uploadResponse.status, payload);
    throw new PublishError(classified.code, classified.message, {
      status: uploadResponse.status,
    });
  }
  const accepted = assertUploadResponseSafe(payload);

  const readback = await readBackMain(options, requestOptions);
  try {
    assertReadback(run.mainYaml, readback.yaml, run.plan, {
      baseUrl: options.baseUrl,
      downloadToken: options.downloadToken,
    });
  } catch (error) {
    if (error instanceof PublishError) {
      throw new PublishError(
        "READBACK_MISMATCH",
        `发布后回读验收失败：${error.message} 已在 Vault 产生版本 ${accepted.versionId}，未写入 last-verified，未自动回滚。`,
        { publishedVersionId: accepted.versionId, ...error.details },
      );
    }
    throw error;
  }

  const acceptedAt = (options.now ?? new Date()).toISOString();
  const mainGeneratedSha256 = sha256HexText(run.mainYaml);
  const lastVerified = lastVerifiedFromPlan(run.plan, {
    verifiedAt: acceptedAt,
    mainVersion: accepted.versionId,
  });
  if (run.manifest.selectedNodeFingerprints) {
    lastVerified.nodeFingerprints = {
      ...run.manifest.selectedNodeFingerprints,
    };
  }
  if (run.manifest.selectedNodeIngressIds) {
    lastVerified.nodeIngressIds = {
      ...run.manifest.selectedNodeIngressIds,
    };
  }
  const previousReceipt = await readPublishReceipt(options.stateDir).catch(
    () => null,
  );
  const recentPublishedRunIds = [
    run.runId,
    ...getRecentPublishedRunIds(previousReceipt).filter(
      (id) => id !== run.runId,
    ),
  ].slice(0, MAX_PUBLISHED_RUNS);
  const receipt: PublishReceipt = {
    schemaVersion: 1,
    kind: "edge-builder-publish-receipt",
    runId: run.runId,
    recentPublishedRunIds,
    baselineMainVersion,
    publishedVersionId: accepted.versionId,
    acceptedAt,
    mainGeneratedSha256,
    readbackSha256: readback.sha256,
    dependencyDigests: expectedDeps,
    mainConfigSyncStatus: accepted.syncStatus,
    readbackVerified: true,
  };
  try {
    await writePublishReceipt(options.stateDir, receipt);
    await writeLastVerified(options.stateDir, lastVerified);
  } catch (error) {
    throw new PublishError(
      "STATE_WRITE_FAILED",
      "线上发布与回读已成功，但写入本地验收状态失败；未自动回滚，请人工核对 state。",
      {
        publishedVersionId: accepted.versionId,
        cause: error instanceof Error ? error.message : String(error),
      },
    );
  }
  await pruneOldRuns(options.stateDir, {
    receipt,
    keepLatestUnpublished: false,
  }).catch(() => undefined);
  return {
    ok: true,
    runId: run.runId,
    baselineMainVersion,
    publishedVersionId: accepted.versionId,
    acceptedAt,
    dependencyDigests: expectedDeps,
    mainGeneratedSha256,
    readbackSha256: readback.sha256,
    lastVerified,
    receipt,
  };
}

/** Exported for focused unit tests without doing any I/O or probing. */
export const publisherInternals = {
  selectedNodeIds,
  assertReadback,
  assertUploadResponseSafe,
};
