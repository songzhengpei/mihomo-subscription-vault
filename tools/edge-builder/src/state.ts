import { createHash, randomBytes } from "node:crypto";
import {
  open,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { isProcessAlive } from "./child-process";
import type { ProviderKey } from "./policy";
import type {
  LastVerifiedState,
  PlanStatus,
  ProbeObservation,
  ProbeId,
} from "./planner";

export const RUN_LOCK_FILE = "run.lock";
export const PROBE_CACHE_FILE = "probe-cache.json";
export const PROBE_COOLDOWN_FILE = "probe-cooldown.json";
export const LAST_VERIFIED_FILE = "last-verified.json";
export const PUBLISH_RECEIPT_FILE = "publish-receipt.json";
export const RUNS_DIR = "runs";

export class StateError extends Error {
  constructor(
    message: string,
    public readonly code: string = "STATE_ERROR",
  ) {
    super(message);
    this.name = "StateError";
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function writeJsonAtomic(
  stateDir: string,
  filename: string,
  value: unknown,
): Promise<void> {
  const directory = resolve(stateDir);
  await mkdir(directory, { recursive: true });
  const target = join(directory, filename);
  const temp = join(
    directory,
    `.${filename}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const handle = await open(temp, "wx");
    try {
      await handle.writeFile(serializeJson(value), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Single-instance run lock (stale PID detection; Windows compatible)
// ---------------------------------------------------------------------------

export interface RunLockPayload {
  schemaVersion: 1;
  pid: number;
  token: string;
  acquiredAt: string;
  hostname: string;
}

export type RunLockStatus = "none" | "active" | "stale" | "unreadable";

export interface RunLockInspection {
  status: RunLockStatus;
  payload?: RunLockPayload;
  reason?: string;
}

export interface RunLock {
  readonly stateDir: string;
  readonly lockPath: string;
  readonly pid: number;
  readonly token: string;
  /** Idempotent for this handle; never removes a lock owned by another token. */
  release(): Promise<void>;
}

export class RunLockError extends Error {
  constructor(
    public readonly code:
      "LOCK_HELD" | "LOCK_CONTENTION" | "LOCK_OWNERSHIP_LOST",
    message: string,
    public readonly holder?: RunLockPayload,
  ) {
    super(message);
    this.name = "RunLockError";
  }
}

function isRunLockPayload(value: unknown): value is RunLockPayload {
  return (
    isRecord(value) &&
    value.schemaVersion === 1 &&
    typeof value.pid === "number" &&
    Number.isInteger(value.pid) &&
    value.pid > 0 &&
    typeof value.token === "string" &&
    value.token.length > 0 &&
    typeof value.acquiredAt === "string" &&
    typeof value.hostname === "string"
  );
}

function inspectLockText(text: string): RunLockInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: "unreadable", reason: "run.lock 不是合法 JSON" };
  }
  if (!isRunLockPayload(parsed)) {
    return { status: "unreadable", reason: "run.lock 缺少有效 PID/token" };
  }
  if (isProcessAlive(parsed.pid)) {
    return { status: "active", payload: parsed };
  }
  return {
    status: "stale",
    payload: parsed,
    reason: `PID ${parsed.pid} 已退出`,
  };
}

export async function inspectRunLock(
  stateDir: string,
): Promise<RunLockInspection> {
  const lockPath = join(resolve(stateDir), RUN_LOCK_FILE);
  let text: string;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { status: "none" };
    throw error;
  }
  return inspectLockText(text);
}

/**
 * Acquire with exclusive create (`wx`), which works on Windows and POSIX. An
 * existing lock whose PID is no longer alive is a stale lock and is removed
 * only after re-reading its content so a concurrent replacement is untouched.
 */
export async function acquireRunLock(stateDir: string): Promise<RunLock> {
  const directory = resolve(stateDir);
  await mkdir(directory, { recursive: true });
  const lockPath = join(directory, RUN_LOCK_FILE);
  const payload: RunLockPayload = {
    schemaVersion: 1,
    pid: process.pid,
    token: randomBytes(16).toString("hex"),
    acquiredAt: new Date().toISOString(),
    hostname: hostname(),
  };
  const encoded = serializeJson(payload);

  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx");
      try {
        await handle.writeFile(encoded, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      let released = false;
      return {
        stateDir: directory,
        lockPath,
        pid: payload.pid,
        token: payload.token,
        release: async (): Promise<void> => {
          if (released) return;
          let current: string;
          try {
            current = await readFile(lockPath, "utf8");
          } catch (error) {
            if (errorCode(error) === "ENOENT") {
              released = true;
              return;
            }
            throw error;
          }
          const inspection = inspectLockText(current);
          if (inspection.payload?.token !== payload.token) {
            throw new RunLockError(
              "LOCK_OWNERSHIP_LOST",
              "run.lock 已不属于当前运行实例，拒绝删除。",
              inspection.payload,
            );
          }
          await unlink(lockPath);
          released = true;
        },
      };
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }

    let raw: string;
    try {
      raw = await readFile(lockPath, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      throw error;
    }
    const inspection = inspectLockText(raw);
    if (inspection.status === "active") {
      throw new RunLockError(
        "LOCK_HELD",
        `另一个运行实例（PID ${inspection.payload?.pid ?? "?"}）持有 state/run.lock。`,
        inspection.payload,
      );
    }
    if (inspection.status === "unreadable") {
      // A peer may have just created the file and not finished writing it.
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs < 1500) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
          continue;
        }
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
    }
    // Re-check before unlink: never delete a fresh lock that replaced a stale
    // one between our read and this point.
    const again = await readFile(lockPath, "utf8").catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    });
    if (again === null || again !== raw) continue;
    await unlink(lockPath).catch((error: unknown) => {
      if (errorCode(error) !== "ENOENT") throw error;
    });
  }
  throw new RunLockError(
    "LOCK_CONTENTION",
    "连续多次无法稳定获取 state/run.lock，请检查是否有并发运行或不可读的锁文件。",
  );
}

// ---------------------------------------------------------------------------
// Persistent probe cache: node config fingerprint x probe version x probe type
// ---------------------------------------------------------------------------

export type CachedProbeType = ProbeId;
export type ProbeVersion = number | string;

export interface ProbeCacheIdentity {
  configFingerprint: string;
  probeVersion?: ProbeVersion;
  probeType: CachedProbeType;
}

export interface ProbeCacheEntry<TFacts = Record<string, unknown>> {
  key: string;
  configFingerprint: string;
  probeVersion: ProbeVersion;
  probeType: CachedProbeType;
  createdAt: number;
  expiresAt: number;
  observation: Pick<ProbeObservation<TFacts>, "state" | "facts">;
}

export interface ProbeCacheFile {
  schemaVersion: 1;
  entries: Record<string, ProbeCacheEntry>;
}

/** Per-probe TTLs (>= 60m globally to avoid repeated short-window probing). */
export const DEFAULT_PROBE_TTL_MS: Readonly<Record<CachedProbeType, number>> = {
  connectivity: 60 * 60_000,
  youtube: 2 * 60 * 60_000,
  ipMeta: 6 * 60 * 60_000,
  google: 60 * 60_000,
  gemini: 60 * 60_000,
  chatgpt: 60 * 60_000,
  udp: 60 * 60_000,
};

/** Bump an individual probe's version when its parsing/threshold semantics change. */
export const CURRENT_PROBE_VERSIONS: Readonly<Record<CachedProbeType, number>> =
  {
    connectivity: 1,
    youtube: 3,
    ipMeta: 1,
    google: 1,
    gemini: 2,
    chatgpt: 1,
    udp: 1,
  };

/** Only definitive PASS / FAIL observations are persisted; UNKNOWN is never cached. */
export function isCacheableObservationState(
  state: ProbeObservation["state"],
): boolean {
  return state === "PASS" || state === "FAIL";
}

const CACHED_PROBE_TYPES = new Set<string>(Object.keys(DEFAULT_PROBE_TTL_MS));

function assertIdentity(identity: ProbeCacheIdentity): void {
  if (
    typeof identity.configFingerprint !== "string" ||
    identity.configFingerprint.length === 0
  ) {
    throw new StateError(
      "probe cache identity 缺少 configFingerprint",
      "CACHE_IDENTITY",
    );
  }
  if (!CACHED_PROBE_TYPES.has(identity.probeType)) {
    throw new StateError(
      `未知 probeType：${String(identity.probeType)}`,
      "CACHE_IDENTITY",
    );
  }
  const version =
    identity.probeVersion ?? CURRENT_PROBE_VERSIONS[identity.probeType];
  if (
    (typeof version !== "number" || !Number.isFinite(version)) &&
    (typeof version !== "string" || version.length === 0)
  ) {
    throw new StateError(
      "probe cache identity 的 probeVersion 非法",
      "CACHE_IDENTITY",
    );
  }
}

/** Stable key over exactly configFingerprint + probeVersion + probeType. */
export function createProbeCacheKey(identity: ProbeCacheIdentity): string {
  assertIdentity(identity);
  const version =
    identity.probeVersion ?? CURRENT_PROBE_VERSIONS[identity.probeType];
  return createHash("sha256")
    .update(
      `edge-builder:probe-cache:v1\n${identity.probeType}\n${String(version)}\n${identity.configFingerprint}`,
    )
    .digest("hex");
}

const SENSITIVE_CACHE_KEYS = [
  "evidence",
  "password",
  "passwd",
  "token",
  "secret",
  "cookie",
  "authorization",
  "credential",
  "uuid",
  "rawbody",
  "rawresponse",
];
const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6_CANDIDATE =
  /(?<![0-9a-f:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-f:])/gi;

function sensitiveCacheKey(key: string): boolean {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (
    compact === "ip" ||
    compact.endsWith("ip") ||
    compact.startsWith("ipaddr") ||
    compact.includes("ipaddress") ||
    compact === "url" ||
    compact.endsWith("url")
  ) {
    return true;
  }
  return SENSITIVE_CACHE_KEYS.some((word) => compact.includes(word));
}

function redactIpStrings(value: string): string {
  return value
    .replace(IPV4_PATTERN, "<redacted-ip>")
    .replace(IPV6_CANDIDATE, (candidate) =>
      isIP(candidate) === 6 ? "<redacted-ip>" : candidate,
    );
}

/**
 * Cache payloads are intentionally smaller than raw observations: no evidence,
 * no IP-like keys, no credential-like keys, and IP-looking string values are
 * replaced. Facts from the shipped probes already obey this boundary.
 */
function sanitizeCacheValue(
  value: unknown,
  stack: Set<object> = new Set(),
): unknown {
  if (typeof value === "string") return redactIpStrings(value);
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value !== "object") return undefined;
  if (value instanceof Date) return value.toISOString();
  if (stack.has(value)) return undefined;
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return value
        .map((item) => sanitizeCacheValue(item, stack))
        .filter((item) => item !== undefined);
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (sensitiveCacheKey(key)) continue;
      const sanitized = sanitizeCacheValue(item, stack);
      if (sanitized !== undefined) result[key] = sanitized;
    }
    return result;
  } finally {
    stack.delete(value);
  }
}

function sanitizeCachedFacts<TFacts>(
  facts: TFacts | undefined,
): TFacts | undefined {
  if (facts === undefined) return undefined;
  return sanitizeCacheValue(facts) as TFacts | undefined;
}

function emptyProbeCache(): ProbeCacheFile {
  return { schemaVersion: 1, entries: {} };
}

function validateProbeCache(value: unknown): ProbeCacheFile {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    !isRecord(value.entries)
  ) {
    throw new StateError("probe-cache.json 结构非法", "CACHE_CORRUPT");
  }
  for (const [key, entry] of Object.entries(value.entries)) {
    if (!isRecord(entry)) {
      throw new StateError(`probe-cache 条目 ${key} 非法`, "CACHE_CORRUPT");
    }
    if (
      entry.key !== key ||
      typeof entry.configFingerprint !== "string" ||
      typeof entry.probeType !== "string" ||
      (typeof entry.probeVersion !== "number" &&
        typeof entry.probeVersion !== "string") ||
      typeof entry.createdAt !== "number" ||
      typeof entry.expiresAt !== "number" ||
      !isRecord(entry.observation) ||
      !["PASS", "FAIL", "UNKNOWN", "SKIPPED"].includes(
        String(entry.observation.state),
      )
    ) {
      throw new StateError(`probe-cache 条目 ${key} 字段非法`, "CACHE_CORRUPT");
    }
  }
  return value as unknown as ProbeCacheFile;
}

export async function loadProbeCache(
  stateDir: string,
): Promise<ProbeCacheFile> {
  const cachePath = join(resolve(stateDir), PROBE_CACHE_FILE);
  let text: string;
  try {
    text = await readFile(cachePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return emptyProbeCache();
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new StateError("probe-cache.json 不是合法 JSON", "CACHE_CORRUPT");
  }
  return validateProbeCache(value);
}

export interface WriteProbeCacheOptions {
  now?: number | Date;
  /** Overrides the per-type default; invalid/non-positive values are rejected. */
  ttlMs?: number;
}

export async function writeProbeCacheEntry<TFacts>(
  stateDir: string,
  identity: ProbeCacheIdentity,
  observation: ProbeObservation<TFacts>,
  options: WriteProbeCacheOptions = {},
): Promise<ProbeCacheEntry<TFacts> | null> {
  assertIdentity(identity);
  if (!isCacheableObservationState(observation.state)) {
    return null;
  }
  const probeVersion =
    identity.probeVersion ?? CURRENT_PROBE_VERSIONS[identity.probeType];
  const now =
    options.now instanceof Date
      ? options.now.getTime()
      : (options.now ?? Date.now());
  const ttlMs = options.ttlMs ?? DEFAULT_PROBE_TTL_MS[identity.probeType];
  if (!Number.isFinite(now) || now < 0) {
    throw new StateError("probe cache now 非法", "CACHE_OPTIONS");
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new StateError("probe cache ttlMs 必须为正数", "CACHE_OPTIONS");
  }
  const key = createProbeCacheKey({ ...identity, probeVersion });
  const cache = await loadProbeCache(stateDir);
  for (const [entryKey, entry] of Object.entries(cache.entries)) {
    if (entry.expiresAt <= now) delete cache.entries[entryKey];
  }
  const observationCache: Pick<ProbeObservation<TFacts>, "state" | "facts"> = {
    state: observation.state,
  };
  const facts = sanitizeCachedFacts(observation.facts);
  if (facts !== undefined) observationCache.facts = facts;
  const entry: ProbeCacheEntry<TFacts> = {
    key,
    configFingerprint: identity.configFingerprint,
    probeVersion,
    probeType: identity.probeType,
    createdAt: now,
    expiresAt: now + ttlMs,
    observation: observationCache,
  };
  cache.entries[key] = entry as ProbeCacheEntry;
  await writeJsonAtomic(resolve(stateDir), PROBE_CACHE_FILE, cache);
  return entry;
}

export async function readProbeCacheEntry<TFacts = Record<string, unknown>>(
  stateDir: string,
  identity: ProbeCacheIdentity,
  options: { now?: number | Date } = {},
): Promise<ProbeCacheEntry<TFacts> | null> {
  assertIdentity(identity);
  const key = createProbeCacheKey(identity);
  const cache = await loadProbeCache(stateDir);
  const entry = cache.entries[key] as ProbeCacheEntry<TFacts> | undefined;
  if (!entry) return null;
  const now =
    options.now instanceof Date
      ? options.now.getTime()
      : (options.now ?? Date.now());
  if (entry.expiresAt <= now) return null;
  return entry;
}

/**
 * Returns only a four-state observation (never evidence). A cache miss or
 * expired entry is null; persistence failures are deliberately not swallowed.
 */
export async function readCachedProbe<TFacts = Record<string, unknown>>(
  stateDir: string,
  identity: ProbeCacheIdentity,
  options: { now?: number | Date } = {},
): Promise<ProbeObservation<TFacts> | null> {
  const entry = await readProbeCacheEntry<TFacts>(stateDir, identity, options);
  if (!entry) return null;
  return {
    state: entry.observation.state,
    ...(entry.observation.facts !== undefined
      ? { facts: entry.observation.facts }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// last-verified.json (mutable only through the future publish acceptance path)
// ---------------------------------------------------------------------------

function isLastVerifiedState(value: unknown): value is LastVerifiedState {
  const stringMap = (map: unknown): boolean =>
    map === undefined ||
    (isRecord(map) &&
      Object.values(map).every((entry) => typeof entry === "string"));
  return (
    isRecord(value) &&
    value.schemaVersion === 1 &&
    isRecord(value.selections) &&
    (value.verifiedAt === undefined || typeof value.verifiedAt === "string") &&
    (value.mainVersion === undefined ||
      typeof value.mainVersion === "string") &&
    stringMap(value.nodeFingerprints) &&
    stringMap(value.nodeIngressIds)
  );
}

export async function readLastVerified(
  stateDir: string,
): Promise<LastVerifiedState | null> {
  const filePath = join(resolve(stateDir), LAST_VERIFIED_FILE);
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StateError(
      "last-verified.json 不是合法 JSON",
      "LAST_VERIFIED_CORRUPT",
    );
  }
  if (!isLastVerifiedState(parsed)) {
    throw new StateError(
      "last-verified.json 结构非法",
      "LAST_VERIFIED_CORRUPT",
    );
  }
  return parsed;
}

export async function writeLastVerified(
  stateDir: string,
  state: LastVerifiedState,
): Promise<void> {
  if (!isLastVerifiedState(state)) {
    throw new StateError(
      "拒绝写入结构非法的 last-verified 状态",
      "LAST_VERIFIED_INVALID",
    );
  }
  await writeJsonAtomic(resolve(stateDir), LAST_VERIFIED_FILE, state);
}

// ---------------------------------------------------------------------------
// Immutable run artifacts: state/runs/<run-id>/manifest.json + payload files
// ---------------------------------------------------------------------------

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface RunInputDigests {
  policy: string | null;
  mainSource: string | null;
  providers: Record<ProviderKey, string | null>;
}

export interface RunManifestArtifact {
  path: string;
  sha256: string;
  bytes: number;
}

export interface RunValidationSummary {
  ok: boolean;
  issueCount: number;
}

export interface RunManifest {
  schemaVersion: 1;
  kind: "edge-builder-run-manifest";
  runId: string;
  createdAt: string;
  baselineMainVersion: string | null;
  policyVersion: number;
  planStatus: PlanStatus;
  inputDigests: RunInputDigests;
  artifacts: RunManifestArtifact[];
  /** Present on Round 3 runs and required by publisher. */
  validation?: RunValidationSummary;
  /** Selected node baselines used by pure-offline drift inspection. */
  selectedNodeFingerprints?: Record<string, string>;
  selectedNodeIngressIds?: Record<string, string>;
}

export interface RunArtifactInput {
  /** POSIX-style path relative to state/runs/<run-id>/. */
  path: string;
  content: string | Uint8Array;
}

export interface WriteRunArtifactsInput {
  runId?: string;
  createdAt?: string;
  baselineMainVersion?: string | null;
  policyVersion: number;
  planStatus: PlanStatus;
  inputDigests: RunInputDigests;
  artifacts: readonly RunArtifactInput[];
  validation?: RunValidationSummary;
  selectedNodeFingerprints?: Record<string, string>;
  selectedNodeIngressIds?: Record<string, string>;
}

export function createRunId(now: Date = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  return `${stamp}-${randomBytes(4).toString("hex")}`;
}

export function validateRunId(runId: string): void {
  if (!RUN_ID_PATTERN.test(runId) || runId === "." || runId === "..") {
    throw new StateError(`非法 run-id：${runId}`, "RUN_ID_INVALID");
  }
}

export function validateArtifactPath(artifactPath: string): string {
  if (
    typeof artifactPath !== "string" ||
    artifactPath.length === 0 ||
    artifactPath.includes("\0") ||
    artifactPath.includes("\\") ||
    artifactPath.startsWith("/") ||
    artifactPath.endsWith("/") ||
    artifactPath
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new StateError(
      `非法 run artifact 相对路径：${artifactPath}`,
      "ARTIFACT_PATH_INVALID",
    );
  }
  if (artifactPath === "manifest.json") {
    throw new StateError(
      "manifest.json 由状态层生成，不能作为输入 artifact",
      "ARTIFACT_PATH_INVALID",
    );
  }
  return artifactPath;
}

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function byteLength(data: string | Uint8Array): number {
  return typeof data === "string"
    ? Buffer.byteLength(data, "utf8")
    : data.byteLength;
}

function validateRunManifest(
  value: unknown,
  expectedRunId?: string,
): RunManifest {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    value.kind !== "edge-builder-run-manifest" ||
    typeof value.runId !== "string" ||
    (expectedRunId !== undefined && value.runId !== expectedRunId) ||
    typeof value.createdAt !== "string" ||
    !(
      value.baselineMainVersion === null ||
      typeof value.baselineMainVersion === "string"
    ) ||
    typeof value.policyVersion !== "number" ||
    !Number.isFinite(value.policyVersion) ||
    !["ok", "degraded", "blocked"].includes(String(value.planStatus)) ||
    !isRecord(value.inputDigests) ||
    !Array.isArray(value.artifacts)
  ) {
    throw new StateError("run manifest 结构非法", "MANIFEST_CORRUPT");
  }
  validateRunId(value.runId);
  const digests = value.inputDigests;
  if (
    !(digests.policy === null || typeof digests.policy === "string") ||
    !(digests.mainSource === null || typeof digests.mainSource === "string") ||
    !isRecord(digests.providers) ||
    !(
      digests.providers.flower === null ||
      typeof digests.providers.flower === "string"
    ) ||
    !(
      digests.providers.imm === null ||
      typeof digests.providers.imm === "string"
    )
  ) {
    throw new StateError(
      "run manifest inputDigests 结构非法",
      "MANIFEST_CORRUPT",
    );
  }
  const seenArtifactPaths = new Set<string>();
  if (value.validation !== undefined) {
    if (
      !isRecord(value.validation) ||
      typeof value.validation.ok !== "boolean" ||
      typeof value.validation.issueCount !== "number" ||
      !Number.isInteger(value.validation.issueCount) ||
      value.validation.issueCount < 0
    ) {
      throw new StateError(
        "run manifest validation 结构非法",
        "MANIFEST_CORRUPT",
      );
    }
  }
  for (const field of [
    "selectedNodeFingerprints",
    "selectedNodeIngressIds",
  ] as const) {
    const map = value[field];
    if (
      map !== undefined &&
      (!isRecord(map) ||
        !Object.values(map).every((entry) => typeof entry === "string"))
    ) {
      throw new StateError(
        `run manifest ${field} 结构非法`,
        "MANIFEST_CORRUPT",
      );
    }
  }
  for (const item of value.artifacts) {
    if (
      !isRecord(item) ||
      typeof item.path !== "string" ||
      typeof item.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(item.sha256) ||
      typeof item.bytes !== "number" ||
      !Number.isInteger(item.bytes) ||
      item.bytes < 0
    ) {
      throw new StateError(
        "run manifest artifact 条目非法",
        "MANIFEST_CORRUPT",
      );
    }
    validateArtifactPath(item.path);
    if (seenArtifactPaths.has(item.path)) {
      throw new StateError(
        `run manifest artifact 路径重复：${item.path}`,
        "MANIFEST_CORRUPT",
      );
    }
    seenArtifactPaths.add(item.path);
  }
  return value as unknown as RunManifest;
}

export async function readRunManifest(
  stateDir: string,
  runId: string,
): Promise<RunManifest> {
  validateRunId(runId);
  const filePath = join(resolve(stateDir), RUNS_DIR, runId, "manifest.json");
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new StateError(
        `run ${runId} 或 manifest.json 不存在`,
        "RUN_NOT_FOUND",
      );
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StateError("manifest.json 不是合法 JSON", "MANIFEST_CORRUPT");
  }
  return validateRunManifest(parsed, runId);
}

export async function writeRunArtifacts(
  stateDir: string,
  input: WriteRunArtifactsInput,
): Promise<RunManifest> {
  const createdAt = input.createdAt ?? new Date().toISOString();
  const runId = input.runId ?? createRunId(new Date(createdAt));
  validateRunId(runId);
  if (!Number.isFinite(input.policyVersion)) {
    throw new StateError("policyVersion 必须是有限数字", "MANIFEST_INVALID");
  }
  if (!["ok", "degraded", "blocked"].includes(input.planStatus)) {
    throw new StateError("planStatus 非法", "MANIFEST_INVALID");
  }
  if (
    input.validation !== undefined &&
    (typeof input.validation.ok !== "boolean" ||
      !Number.isInteger(input.validation.issueCount) ||
      input.validation.issueCount < 0)
  ) {
    throw new StateError("validation 摘要非法", "MANIFEST_INVALID");
  }
  for (const field of [
    "selectedNodeFingerprints",
    "selectedNodeIngressIds",
  ] as const) {
    const map = input[field];
    if (
      map !== undefined &&
      !Object.values(map).every((entry) => typeof entry === "string")
    ) {
      throw new StateError(`${field} 结构非法`, "MANIFEST_INVALID");
    }
  }
  const artifacts = [...input.artifacts].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const seenPaths = new Set<string>();
  const manifestArtifacts: RunManifestArtifact[] = [];
  const files: Array<{ path: string; data: string | Uint8Array }> = [];
  for (const artifact of artifacts) {
    validateArtifactPath(artifact.path);
    if (seenPaths.has(artifact.path)) {
      throw new StateError(
        `重复 artifact 路径：${artifact.path}`,
        "ARTIFACT_DUPLICATE",
      );
    }
    seenPaths.add(artifact.path);
    const data =
      typeof artifact.content === "string"
        ? artifact.content
        : Buffer.from(artifact.content);
    files.push({ path: artifact.path, data });
    manifestArtifacts.push({
      path: artifact.path,
      sha256: sha256(data),
      bytes: byteLength(data),
    });
  }

  const runsDir = join(resolve(stateDir), RUNS_DIR);
  await mkdir(runsDir, { recursive: true });
  const finalDir = join(runsDir, runId);
  let exists = true;
  try {
    await stat(finalDir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") exists = false;
    else throw error;
  }
  if (exists) {
    throw new StateError(
      `run ${runId} 已存在；不可变产物拒绝覆盖。`,
      "RUN_EXISTS",
    );
  }

  const manifest: RunManifest = {
    schemaVersion: 1,
    kind: "edge-builder-run-manifest",
    runId,
    createdAt,
    baselineMainVersion: input.baselineMainVersion ?? null,
    policyVersion: input.policyVersion,
    planStatus: input.planStatus,
    inputDigests: structuredClone(input.inputDigests),
    artifacts: manifestArtifacts,
    ...(input.validation === undefined
      ? {}
      : { validation: structuredClone(input.validation) }),
    ...(input.selectedNodeFingerprints === undefined
      ? {}
      : {
          selectedNodeFingerprints: structuredClone(
            input.selectedNodeFingerprints,
          ),
        }),
    ...(input.selectedNodeIngressIds === undefined
      ? {}
      : {
          selectedNodeIngressIds: structuredClone(input.selectedNodeIngressIds),
        }),
  };

  const staging = await mkdtemp(join(runsDir, ".staging-"));
  try {
    for (const file of files) {
      const target = join(staging, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.data, { flag: "wx" });
    }
    await writeFile(join(staging, "manifest.json"), serializeJson(manifest), {
      flag: "wx",
    });
    try {
      await rename(staging, finalDir);
    } catch (error) {
      if (
        errorCode(error) === "EEXIST" ||
        errorCode(error) === "ENOTEMPTY" ||
        errorCode(error) === "EPERM"
      ) {
        throw new StateError(
          `run ${runId} 已存在；不可变产物拒绝覆盖。`,
          "RUN_EXISTS",
        );
      }
      throw error;
    }
  } catch (error) {
    await rm(staging, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    }).catch(() => undefined);
    throw error;
  }
  return manifest;
}

export async function readRunArtifact(
  stateDir: string,
  runId: string,
  artifactPath: string,
): Promise<Uint8Array> {
  validateRunId(runId);
  validateArtifactPath(artifactPath);
  const manifest = await readRunManifest(stateDir, runId);
  const artifact = manifest.artifacts.find(
    (entry) => entry.path === artifactPath,
  );
  if (!artifact) {
    throw new StateError(
      `run ${runId} 中不存在 artifact：${artifactPath}`,
      "ARTIFACT_NOT_FOUND",
    );
  }
  const filePath = join(
    resolve(stateDir),
    RUNS_DIR,
    runId,
    ...artifactPath.split("/"),
  );
  let data: Buffer;
  try {
    data = await readFile(filePath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new StateError(
        `artifact 文件缺失：${runId}/${artifactPath}`,
        "ARTIFACT_MISSING",
      );
    }
    throw error;
  }
  if (data.byteLength !== artifact.bytes || sha256(data) !== artifact.sha256) {
    throw new StateError(
      `artifact 完整性校验失败：${runId}/${artifactPath}`,
      "ARTIFACT_INTEGRITY",
    );
  }
  return new Uint8Array(data);
}

export async function readRunArtifactText(
  stateDir: string,
  runId: string,
  artifactPath: string,
): Promise<string> {
  return Buffer.from(
    await readRunArtifact(stateDir, runId, artifactPath),
  ).toString("utf8");
}

export async function listRunIds(stateDir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(resolve(stateDir), RUNS_DIR), {
      withFileTypes: true,
    });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        RUN_ID_PATTERN.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
}

export async function verifyRunArtifacts(
  stateDir: string,
  runId: string,
): Promise<{ ok: boolean; issues: string[] }> {
  const manifest = await readRunManifest(stateDir, runId);
  const issues: string[] = [];
  for (const artifact of manifest.artifacts) {
    try {
      await readRunArtifact(stateDir, runId, artifact.path);
    } catch (error) {
      issues.push(
        `${artifact.path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { ok: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// publish-receipt.json: written only after publish response + readback pass
// ---------------------------------------------------------------------------

export const MAX_PUBLISHED_RUNS = 2;

export interface PublishReceipt {
  schemaVersion: 1;
  kind: "edge-builder-publish-receipt";
  runId: string;
  /** Up to the most recent MAX_PUBLISHED_RUNS published run IDs (newest first). */
  recentPublishedRunIds?: string[];
  baselineMainVersion: string;
  publishedVersionId: string;
  acceptedAt: string;
  mainGeneratedSha256: string;
  readbackSha256: string;
  dependencyDigests: Record<ProviderKey, string>;
  mainConfigSyncStatus: string | null;
  readbackVerified: true;
}

export function getRecentPublishedRunIds(
  receipt: PublishReceipt | null,
): string[] {
  if (!receipt) return [];
  const raw = [receipt.runId, ...(receipt.recentPublishedRunIds ?? [])];
  const out: string[] = [];
  for (const id of raw) {
    if (typeof id === "string" && id && !out.includes(id)) {
      out.push(id);
      if (out.length >= MAX_PUBLISHED_RUNS) break;
    }
  }
  return out;
}

function isPublishReceipt(value: unknown): value is PublishReceipt {
  return (
    isRecord(value) &&
    value.schemaVersion === 1 &&
    value.kind === "edge-builder-publish-receipt" &&
    typeof value.runId === "string" &&
    (value.recentPublishedRunIds === undefined ||
      (Array.isArray(value.recentPublishedRunIds) &&
        value.recentPublishedRunIds.every(
          (id) => typeof id === "string" && id.length > 0,
        ))) &&
    typeof value.baselineMainVersion === "string" &&
    typeof value.publishedVersionId === "string" &&
    typeof value.acceptedAt === "string" &&
    typeof value.mainGeneratedSha256 === "string" &&
    /^[0-9a-f]{64}$/.test(value.mainGeneratedSha256) &&
    typeof value.readbackSha256 === "string" &&
    /^[0-9a-f]{64}$/.test(value.readbackSha256) &&
    isRecord(value.dependencyDigests) &&
    typeof value.dependencyDigests.flower === "string" &&
    typeof value.dependencyDigests.imm === "string" &&
    (value.mainConfigSyncStatus === null ||
      typeof value.mainConfigSyncStatus === "string") &&
    value.readbackVerified === true
  );
}

/**
 * Prune old run artifact directories, keeping only the most recent 2 published
 * runs plus optionally the single latest unpublished candidate run so a user
 * can review and publish it without unbounded disk growth.
 */
export async function pruneOldRuns(
  stateDir: string,
  options: {
    receipt?: PublishReceipt | null;
    keepLatestUnpublished?: boolean;
  } = {},
): Promise<string[]> {
  const ids = await listRunIds(stateDir);
  if (ids.length === 0) return [];
  const receipt =
    options.receipt !== undefined
      ? options.receipt
      : await readPublishReceipt(stateDir).catch(() => null);
  const published = getRecentPublishedRunIds(receipt);
  const keep = new Set<string>();
  for (const id of published) {
    if (ids.includes(id)) keep.add(id);
  }
  if (options.keepLatestUnpublished !== false) {
    const latestPublished = receipt?.runId ?? null;
    const latestUnpublished = [...ids]
      .reverse()
      .find(
        (id) =>
          !keep.has(id) &&
          (latestPublished === null || id > latestPublished),
      );
    if (latestUnpublished) keep.add(latestUnpublished);
  }
  const runsDir = join(resolve(stateDir), RUNS_DIR);
  const removed: string[] = [];
  for (const id of ids) {
    if (keep.has(id)) continue;
    await rm(join(runsDir, id), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 30,
    }).catch(() => undefined);
    removed.push(id);
  }
  return removed;
}

export async function writePublishReceipt(
  stateDir: string,
  receipt: PublishReceipt,
): Promise<void> {
  if (!isPublishReceipt(receipt)) {
    throw new StateError("publish receipt 结构非法", "PUBLISH_RECEIPT_INVALID");
  }
  await writeJsonAtomic(resolve(stateDir), PUBLISH_RECEIPT_FILE, receipt);
}

export async function readPublishReceipt(
  stateDir: string,
): Promise<PublishReceipt | null> {
  const filePath = join(resolve(stateDir), PUBLISH_RECEIPT_FILE);
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StateError(
      "publish-receipt.json 不是合法 JSON",
      "PUBLISH_RECEIPT_CORRUPT",
    );
  }
  if (!isPublishReceipt(parsed)) {
    throw new StateError(
      "publish-receipt.json 结构非法",
      "PUBLISH_RECEIPT_CORRUPT",
    );
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// probe-cooldown.json (anti-risk-control cooldown ledger for IMM & Flower)
// ---------------------------------------------------------------------------

export interface ProbeCooldownState {
  schemaVersion: 1;
  lastImmProbeAt?: string;
  lastImmProbedCount?: number;
  lastFlowerProbeAt?: string;
  lastFlowerProbedCount?: number;
}

function isProbeCooldownState(value: unknown): value is ProbeCooldownState {
  if (!isRecord(value) || value.schemaVersion !== 1) return false;
  if (
    value.lastImmProbeAt !== undefined &&
    (typeof value.lastImmProbeAt !== "string" ||
      Number.isNaN(Date.parse(value.lastImmProbeAt)))
  ) {
    return false;
  }
  if (
    value.lastFlowerProbeAt !== undefined &&
    (typeof value.lastFlowerProbeAt !== "string" ||
      Number.isNaN(Date.parse(value.lastFlowerProbeAt)))
  ) {
    return false;
  }
  if (
    value.lastImmProbedCount !== undefined &&
    (typeof value.lastImmProbedCount !== "number" ||
      !Number.isInteger(value.lastImmProbedCount) ||
      value.lastImmProbedCount < 0)
  ) {
    return false;
  }
  if (
    value.lastFlowerProbedCount !== undefined &&
    (typeof value.lastFlowerProbedCount !== "number" ||
      !Number.isInteger(value.lastFlowerProbedCount) ||
      value.lastFlowerProbedCount < 0)
  ) {
    return false;
  }
  return true;
}

export async function readProbeCooldown(
  stateDir: string,
): Promise<ProbeCooldownState> {
  const filePath = join(resolve(stateDir), PROBE_COOLDOWN_FILE);
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { schemaVersion: 1 };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { schemaVersion: 1 };
  }
  return isProbeCooldownState(parsed) ? parsed : { schemaVersion: 1 };
}

export async function recordProbeActivity(
  stateDir: string,
  update: {
    immProbedCount?: number;
    flowerProbedCount?: number;
    now?: number | Date;
  },
): Promise<ProbeCooldownState> {
  const current = await readProbeCooldown(stateDir);
  const nowMs =
    update.now instanceof Date
      ? update.now.getTime()
      : (update.now ?? Date.now());
  const nowIso = new Date(nowMs).toISOString();
  const next: ProbeCooldownState = { ...current, schemaVersion: 1 };
  let changed = false;
  if (typeof update.immProbedCount === "number" && update.immProbedCount > 0) {
    next.lastImmProbeAt = nowIso;
    next.lastImmProbedCount = update.immProbedCount;
    changed = true;
  }
  if (
    typeof update.flowerProbedCount === "number" &&
    update.flowerProbedCount > 0
  ) {
    next.lastFlowerProbeAt = nowIso;
    next.lastFlowerProbedCount = update.flowerProbedCount;
    changed = true;
  }
  if (changed) {
    await writeJsonAtomic(resolve(stateDir), PROBE_COOLDOWN_FILE, next);
  }
  return next;
}

export function evaluateCooldownRemainingMs(
  lastProbeAtIso: string | undefined,
  cooldownMs: number,
  nowMs: number = Date.now(),
): number {
  if (!lastProbeAtIso || !Number.isFinite(cooldownMs) || cooldownMs <= 0) {
    return 0;
  }
  const lastMs = Date.parse(lastProbeAtIso);
  if (!Number.isFinite(lastMs)) return 0;
  return Math.max(0, lastMs + cooldownMs - nowMs);
}

