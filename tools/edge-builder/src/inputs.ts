import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import {
  EDGE_IDS,
  EDGE_PREFIX,
  PROVIDER_KEYS,
  loadPolicyFile,
  type EdgeId,
  type Policy,
  type ProviderKey,
} from "./policy";
import { compileRe2Pattern } from "./re2";
import type { LastVerifiedState, PlannerSelections } from "./planner";

export type NodeId = `${ProviderKey}::${string}`;

export const UNKNOWN_INGRESS = "unknown";

/**
 * The normalized identity of one provider node.
 *
 * `originalServer` is the provider snapshot's server field, before any local
 * host override. `ingressId` comes only from an explicit policy mapping and is
 * never guessed from the displayName. The fingerprint hashes the whole proxy
 * config except `name`, so a same-name/different-config change is detectable.
 */
export interface NormalizedNode {
  id: NodeId;
  provider: ProviderKey;
  providerName: string;
  displayName: string;
  originalServer: string;
  port: number;
  protocol: string;
  /**
   * Effective UDP support declared by the provider node config (`udp: true/false`,
   * or implicit true for native UDP protocols like hysteria2/tuic/wireguard).
   * Optional for legacy synthetic unit-test fixtures; real provider YAML always populates it.
   */
  udp?: boolean;
  ingressId: string;
  configFingerprint: string;
  /** Zero-based position in the provider snapshot (provider order is kept). */
  sourceOrder: number;
}

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

export function makeNodeId(provider: ProviderKey, displayName: string): NodeId {
  return `${provider}::${displayName}`;
}

export function parseNodeId(
  id: string,
): { provider: ProviderKey; displayName: string } | null {
  const separator = id.indexOf("::");
  if (separator < 1) return null;
  const provider = id.slice(0, separator);
  if (provider !== "flower" && provider !== "imm") return null;
  const displayName = id.slice(separator + 2);
  if (displayName.length === 0) return null;
  return { provider, displayName };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown, stack: Set<object> = new Set()): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new InputError(
        "节点配置包含非有限数字，无法计算 configFingerprint",
      );
    }
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value !== "object") {
    throw new InputError(
      "节点配置包含无法序列化的值，无法计算 configFingerprint",
    );
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (stack.has(value)) {
    throw new InputError("节点配置存在循环引用，无法计算 configFingerprint");
  }
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalJson(item, stack)).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson(record[key], stack)}`,
      )
      .join(",")}}`;
  } finally {
    stack.delete(value);
  }
}

/** Deterministic SHA-256 of connection-defining config (everything except name). */
export function fingerprintProxyConfig(proxy: Record<string, unknown>): string {
  const withoutName: Record<string, unknown> = {};
  for (const key of Object.keys(proxy)) {
    if (key !== "name") withoutName[key] = proxy[key];
  }
  return createHash("sha256")
    .update(`edge-builder:node-config:v1\n${canonicalJson(withoutName)}`)
    .digest("hex");
}

function buildIngressMap(
  policy: Policy,
  provider: ProviderKey,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const rule of policy.ingresses[provider]) {
    for (const server of rule.originalServers) result.set(server, rule.id);
  }
  return result;
}

export function resolveIngressId(
  policy: Policy,
  provider: ProviderKey,
  originalServer: string,
): string {
  return (
    buildIngressMap(policy, provider).get(originalServer) ?? UNKNOWN_INGRESS
  );
}

function validPort(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= 65535
      ? value
      : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
      ? parsed
      : null;
  }
  return null;
}

const NATIVE_UDP_PROTOCOLS = new Set([
  "hysteria",
  "hysteria2",
  "tuic",
  "wireguard",
]);

/** Infers effective Mihomo UDP support from a raw provider proxy object. */
export function inferNodeUdpCapability(
  raw: Readonly<Record<string, unknown>>,
  protocol: string,
): boolean {
  if (typeof raw.udp === "boolean") return raw.udp;
  return NATIVE_UDP_PROTOCOLS.has(protocol.trim().toLowerCase());
}

/**
 * Normalizes raw provider proxies (already converted from YAML) without
 * mutating them. Display names must be unique within one provider.
 */
export function normalizeProviderNodes(
  provider: ProviderKey,
  rawProxies: readonly unknown[],
  policy: Policy,
): NormalizedNode[] {
  if (!PROVIDER_KEYS.includes(provider)) {
    throw new InputError(`未知 provider: ${String(provider)}`);
  }
  if (!Array.isArray(rawProxies)) {
    throw new InputError(`${provider} 节点列表必须是数组`);
  }
  const ingressMap = buildIngressMap(policy, provider);
  const providerName = policy.providers[provider].name;
  const names = new Set<string>();
  const nodes: NormalizedNode[] = [];

  for (const [index, item] of rawProxies.entries()) {
    if (!isRecord(item))
      throw new InputError(`${provider}[${index}] 不是节点对象`);
    const { name, server, port: rawPort, type } = item;
    if (typeof name !== "string" || name.length === 0) {
      throw new InputError(`${provider}[${index}].name 必须是非空字符串`);
    }
    if (/[\r\n\0]/.test(name)) {
      throw new InputError(`${provider}[${index}].name 不能包含换行或控制字符`);
    }
    if (names.has(name)) {
      throw new InputError(`${provider} 节点 displayName 重复：${name}`);
    }
    names.add(name);
    if (
      typeof server !== "string" ||
      server.length === 0 ||
      /[\r\n\0]/.test(server)
    ) {
      throw new InputError(`${provider}[${index}].server 必须是非空单行字符串`);
    }
    if (typeof type !== "string" || type.length === 0) {
      throw new InputError(`${provider}[${index}].type 必须是非空字符串`);
    }
    const port = validPort(rawPort);
    if (port === null)
      throw new InputError(`${provider}[${index}].port 必须是 1..65535 的整数`);

    try {
      const configFingerprint = fingerprintProxyConfig(item);
      nodes.push({
        id: makeNodeId(provider, name),
        provider,
        providerName,
        displayName: name,
        originalServer: server,
        port,
        protocol: type,
        udp: inferNodeUdpCapability(item, type),
        ingressId: ingressMap.get(server) ?? UNKNOWN_INGRESS,
        configFingerprint,
        sourceOrder: index,
      });
    } catch (error) {
      if (error instanceof InputError) {
        throw new InputError(`${provider}[${index}]: ${error.message}`);
      }
      throw error;
    }
  }
  return nodes;
}

/** Parses a local provider YAML snapshot (`proxies: [...]`). */
export function parseProviderYaml(
  text: string,
  provider: ProviderKey,
  policy: Policy,
): NormalizedNode[] {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new InputError(
      `${provider} 节点快照 YAML 解析失败：${document.errors[0]?.message ?? "未知错误"}`,
    );
  }
  let value: unknown;
  try {
    value = document.toJS();
  } catch (error) {
    throw new InputError(
      `${provider} 节点快照无法转换：${error instanceof Error ? error.message : "未知错误"}`,
    );
  }
  if (!isRecord(value))
    throw new InputError(`${provider} 节点快照顶层必须是映射`);
  if (!Array.isArray(value.proxies)) {
    throw new InputError(`${provider} 节点快照缺少 proxies 数组`);
  }
  return normalizeProviderNodes(provider, value.proxies, policy);
}

export async function loadProviderFile(
  path: string,
  provider: ProviderKey,
  policy: Policy,
): Promise<NormalizedNode[]> {
  return parseProviderYaml(await readFile(path, "utf8"), provider, policy);
}

/**
 * A parsed local main source. The original text and yaml Document are kept so
 * the patcher can work on the authoritative private template, never on a
 * re-serialized Vault download.
 */
export interface MainSource {
  text: string;
  document: ReturnType<typeof parseDocument>;
  groupNames: string[];
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isMap(value)) return undefined;
  const field = (
    value as { get(key: string, keepScalar?: boolean): unknown }
  ).get(key, true);
  return isScalar(field) && typeof field.value === "string"
    ? field.value
    : undefined;
}

export function parseMainSource(text: string): MainSource {
  const document = parseDocument(text, { uniqueKeys: true, merge: true });
  if (document.errors.length > 0) {
    throw new InputError(
      `main.source.yaml 解析失败：${document.errors[0]?.message ?? "未知错误"}`,
    );
  }
  const groups = document.get("proxy-groups", true);
  const groupNames: string[] = [];
  if (isSeq(groups)) {
    for (const item of groups.items) {
      const name = stringField(item, "name");
      if (name !== undefined) groupNames.push(name);
    }
  }
  return { text, document, groupNames };
}

export async function loadMainSourceFile(path: string): Promise<MainSource> {
  return parseMainSource(await readFile(path, "utf8"));
}

export const DEFAULT_MAIN_SOURCE_TIMEOUT_MS = 20_000;
export const DEFAULT_MAIN_SOURCE_MAX_BYTES = 2 * 1024 * 1024;

export interface RemoteMainSourceOptions {
  fetchImpl?: VaultFetch;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

/**
 * Fetches an authoritative main.source.yaml from EDGE_MAIN_SOURCE_URL.
 * Fails closed on any network, timeout, size-limit, HTTP, or YAML error,
 * and never echoes the URL in error messages.
 */
export async function loadMainSourceFromUrl(
  rawUrl: string,
  options: RemoteMainSourceOptions = {},
): Promise<MainSource> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new InputError(
      "EDGE_MAIN_SOURCE_URL 非法，必须是无凭据的 http/https URL",
    );
  }
  if (
    (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    throw new InputError(
      "EDGE_MAIN_SOURCE_URL 非法，必须是无凭据的 http/https URL",
    );
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_MAIN_SOURCE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAIN_SOURCE_MAX_BYTES;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new InputError("远程权威底稿超时参数非法");
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new InputError("远程权威底稿体积上限参数非法");
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) controller.abort(options.signal.reason);
  else options.signal?.addEventListener("abort", onAbort, { once: true });

  let bytes: Buffer;
  try {
    const response = await (options.fetchImpl ?? fetch)(parsedUrl.href, {
      method: "GET",
      headers: { Accept: "text/yaml, application/yaml, text/plain;q=0.9" },
      redirect: "follow",
      signal: controller.signal,
    });
    if (response.status !== 200) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new InputError(`远程权威底稿拉取失败（HTTP ${response.status}）`);
    }
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel?.().catch(() => undefined);
        throw new InputError(`远程权威底稿体积超过上限（${maxBytes} 字节）`);
      }
    }
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new InputError(
              `远程权威底稿体积超过上限（${maxBytes} 字节）`,
            );
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
      bytes = Buffer.concat(chunks, total);
    } else {
      const raw = Buffer.from(await response.arrayBuffer());
      if (raw.byteLength > maxBytes) {
        throw new InputError(`远程权威底稿体积超过上限（${maxBytes} 字节）`);
      }
      bytes = raw;
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    if (options.signal?.aborted) {
      throw new InputError("远程权威底稿拉取已中止");
    }
    if (timedOut) {
      throw new InputError("远程权威底稿拉取超时");
    }
    throw new InputError("远程权威底稿拉取失败（网络错误）");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }

  const text = bytes.toString("utf8");
  const source = parseMainSource(text);
  const groups = source.document.get("proxy-groups", true);
  if (!isSeq(groups)) {
    throw new InputError("远程权威底稿缺少合法的 proxy-groups 序列");
  }
  return source;
}

/** Existing child names of the three managed outer groups, in source order. */
export interface ExistingTopology {
  edgeProxies: Partial<Record<EdgeId, string[]>>;
}

export function extractExistingTopology(
  source: MainSource,
  policy: Policy,
): ExistingTopology {
  const groups = source.document.get("proxy-groups", true);
  const result: ExistingTopology = { edgeProxies: {} };
  if (!isSeq(groups)) return result;
  for (const edgeId of EDGE_IDS) {
    const outerName = policy.managed.groups[edgeId];
    for (const item of groups.items) {
      if (stringField(item, "name") !== outerName || !isMap(item)) continue;
      const proxies = item.get("proxies", true);
      if (!isSeq(proxies)) break;
      const names: string[] = [];
      for (const proxy of proxies.items) {
        if (isScalar(proxy) && typeof proxy.value === "string")
          names.push(proxy.value);
      }
      result.edgeProxies[edgeId] = names;
      break;
    }
  }
  return result;
}

export interface LocalInputPaths {
  policy: string;
  mainSource: string;
  providers: Record<ProviderKey, string>;
}

export interface LocalInputs {
  policy: Policy;
  mainSource: MainSource;
  nodes: NormalizedNode[];
  topology: ExistingTopology;
}

/**
 * Round-1 local-only loader. It never fetches a subscription URL and never
 * connects to a real provider: all input is read from explicitly local files.
 */
export async function loadLocalInputs(
  paths: LocalInputPaths,
): Promise<LocalInputs> {
  const policy = await loadPolicyFile(paths.policy);
  const mainSource = await loadMainSourceFile(paths.mainSource);
  const nodes: NormalizedNode[] = [];
  for (const provider of policy.providers.order) {
    nodes.push(
      ...(await loadProviderFile(paths.providers[provider], provider, policy)),
    );
  }
  return {
    policy,
    mainSource,
    nodes,
    topology: extractExistingTopology(mainSource, policy),
  };
}

// ---------------------------------------------------------------------------
// Vault read-only snapshots (no admin write / no historical profile fetch)
// ---------------------------------------------------------------------------

export type VaultFetch = typeof fetch;

export type VaultRequestErrorCode = "TIMEOUT" | "NETWORK" | "ABORTED";

export class VaultRequestError extends Error {
  constructor(
    public readonly code: VaultRequestErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VaultRequestError";
  }
}

export interface VaultHttpResult {
  status: number;
  headers: Headers;
  bytes: Buffer;
  text: string;
}

export interface VaultHttpOptions {
  fetchImpl?: VaultFetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Small fetch wrapper shared by read-only snapshot loading and publish. It
 * never follows redirects and never includes the request URL (which can hold a
 * download token) in an error message.
 */
export async function fetchVaultBytes(
  url: string,
  init: RequestInit = {},
  options: VaultHttpOptions = {},
): Promise<VaultHttpResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new VaultRequestError("NETWORK", "Vault 请求超时参数非法");
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) controller.abort(options.signal.reason);
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await (options.fetchImpl ?? fetch)(url, {
      ...init,
      redirect: "manual",
      signal: controller.signal,
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      headers: response.headers,
      bytes,
      text: bytes.toString("utf8"),
    };
  } catch {
    if (options.signal?.aborted) {
      throw new VaultRequestError("ABORTED", "Vault 请求已中止");
    }
    if (timedOut) {
      throw new VaultRequestError("TIMEOUT", "Vault 请求超时");
    }
    throw new VaultRequestError("NETWORK", "Vault 请求失败");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export type VaultReadOnlyErrorCode =
  | "INVALID_CONFIG"
  | "ADMIN_TOKEN_REQUIRED"
  | "METADATA_HTTP_ERROR"
  | "METADATA_INVALID"
  | "MAIN_HTTP_ERROR"
  | "MAIN_INVALID"
  | "PROVIDER_HTTP_ERROR"
  | "PROVIDER_INVALID"
  | "INVALID_PROVIDER_URL"
  | "MANAGED_IMM_DIGEST_MISMATCH"
  | "VERSION_CHANGED_DURING_READ";

export class VaultReadOnlyError extends Error {
  constructor(
    public readonly code: VaultReadOnlyErrorCode,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "VaultReadOnlyError";
  }
}

export function sha256HexText(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export interface VaultProviderBlob {
  yaml: string;
  sha256: string;
}

export interface VaultReadOnlySnapshot {
  schemaVersion: 1;
  baselineMainVersion: string | null;
  mainName: string | null;
  mainConfig: VaultProviderBlob;
  providers: Record<ProviderKey, VaultProviderBlob>;
  immProviderUrl: string;
  dns?: Record<string, unknown>;
  hosts?: Record<string, string | string[]>;
}

/** Snapshot loading only needs the configured managed IMM Provider name. */
export interface VaultImmProviderIdentity {
  providers: { imm: { name: string } };
}

export interface VaultReadOnlyOptions extends VaultHttpOptions {
  baseUrl: string;
  downloadToken: string;
  /**
   * Optional for pure read-only preview/inspect. When provided, GET /api/providers
   * locks baselineMainVersion and verifies version stability across the read.
   * When omitted/empty (and requireAdminMetadata is not true), only download
   * endpoints are accessed and baselineMainVersion/mainName are null.
   */
  adminToken?: string;
  /** Fail closed with ADMIN_TOKEN_REQUIRED when admin metadata is mandatory (e.g. publish). */
  requireAdminMetadata?: boolean;
  policy: VaultImmProviderIdentity;
}

interface VaultListedProvider {
  slug: string;
  name: string;
  latestVersion: { versionId: string; sha256?: string } | null;
}

interface VaultMetadataSnapshot {
  main: VaultListedProvider & { latestVersion: { versionId: string } };
  flower: VaultListedProvider & { latestVersion: { versionId: string } };
  imm: VaultListedProvider & { latestVersion: { versionId: string } };
}

function vaultOrigin(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new VaultReadOnlyError("INVALID_CONFIG", "VAULT_BASE_URL 非法");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search ||
    url.hash
  ) {
    throw new VaultReadOnlyError(
      "INVALID_CONFIG",
      "VAULT_BASE_URL 必须是无凭据、无路径的 http/https origin",
    );
  }
  return url.origin;
}

function vaultUrl(baseOrigin: string, pathname: string): string {
  return new URL(pathname, baseOrigin).href;
}

async function readVaultMetadata(
  baseOrigin: string,
  adminToken: string,
  options: VaultHttpOptions,
): Promise<VaultMetadataSnapshot> {
  if (adminToken.length === 0) {
    throw new VaultReadOnlyError(
      "ADMIN_TOKEN_REQUIRED",
      "读取 baselineMainVersion 的只读元数据需要 VAULT_ADMIN_TOKEN",
    );
  }
  const response = await fetchVaultBytes(
    vaultUrl(baseOrigin, "/api/providers"),
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        Accept: "application/json",
      },
    },
    options,
  );
  if (response.status !== 200) {
    throw new VaultReadOnlyError(
      "METADATA_HTTP_ERROR",
      `Vault 只读元数据请求失败（HTTP ${response.status}）`,
      response.status,
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(response.text);
  } catch {
    throw new VaultReadOnlyError(
      "METADATA_INVALID",
      "Vault 元数据不是合法 JSON",
    );
  }
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !Array.isArray(payload.data)
  ) {
    throw new VaultReadOnlyError("METADATA_INVALID", "Vault 元数据结构非法");
  }
  const wanted = new Map<string, VaultListedProvider>();
  for (const raw of payload.data) {
    if (!isRecord(raw) || typeof raw.slug !== "string") continue;
    if (raw.slug !== "main" && raw.slug !== "flower" && raw.slug !== "imm") {
      continue;
    }
    const latest = raw.latestVersion;
    if (
      typeof raw.name !== "string" ||
      raw.name.length === 0 ||
      !isRecord(latest) ||
      typeof latest.versionId !== "string" ||
      latest.versionId.length === 0
    ) {
      throw new VaultReadOnlyError(
        "METADATA_INVALID",
        "Vault Provider 元数据非法",
      );
    }
    wanted.set(raw.slug, {
      slug: raw.slug,
      name: raw.name,
      latestVersion: {
        versionId: latest.versionId,
        ...(typeof latest.sha256 === "string" ? { sha256: latest.sha256 } : {}),
      },
    });
  }
  const main = wanted.get("main");
  const flower = wanted.get("flower");
  const imm = wanted.get("imm");
  if (!main || !flower || !imm) {
    throw new VaultReadOnlyError(
      "METADATA_INVALID",
      "Vault 元数据缺少 main/flower/imm 之一",
    );
  }
  return {
    main: main as VaultMetadataSnapshot["main"],
    flower: flower as VaultMetadataSnapshot["flower"],
    imm: imm as VaultMetadataSnapshot["imm"],
  };
}

export interface VaultMainReferences {
  immProviderUrl: string;
  dns?: Record<string, unknown>;
  hosts?: Record<string, string | string[]>;
}

/**
 * Extracts only the managed IMM provider reference plus DNS/hosts from the
 * downloaded main profile. The downloaded text is never used as an edit
 * template; the authoritative source remains private/main.source.yaml.
 */
export function extractVaultMainReferences(
  mainYaml: string,
  policy: VaultImmProviderIdentity,
  baseUrl: string,
  downloadToken: string,
): VaultMainReferences {
  const baseOrigin = vaultOrigin(baseUrl);
  const document = parseDocument(mainYaml, { uniqueKeys: true, merge: true });
  if (document.errors.length > 0) {
    throw new VaultReadOnlyError(
      "MAIN_INVALID",
      "Vault main 配置 YAML 解析失败",
    );
  }
  let value: unknown;
  try {
    value = document.toJS();
  } catch {
    throw new VaultReadOnlyError("MAIN_INVALID", "Vault main 配置无法转换");
  }
  if (!isRecord(value) || !isRecord(value["proxy-providers"])) {
    throw new VaultReadOnlyError(
      "MAIN_INVALID",
      "Vault main 缺少 proxy-providers",
    );
  }
  const immProviderName = policy.providers.imm.name;
  const immProvider = value["proxy-providers"][immProviderName];
  if (!isRecord(immProvider) || typeof immProvider.url !== "string") {
    throw new VaultReadOnlyError(
      "MAIN_INVALID",
      `Vault main 缺少 ${immProviderName} 的托管 URL`,
    );
  }
  let url: URL;
  try {
    url = new URL(immProvider.url, `${baseOrigin}/`);
  } catch {
    throw new VaultReadOnlyError(
      "INVALID_PROVIDER_URL",
      "ImmTelecom Provider URL 非法",
    );
  }
  const path = url.pathname;
  const managed = /^\/managed-provider\/imm\/([0-9a-f]{64})\/([^/]+)$/.exec(
    path,
  );
  const direct = /^\/provider\/imm\/([^/]+)$/.exec(path);
  let token = "";
  if (managed?.[2]) token = managed[2];
  else if (direct?.[1]) token = direct[1];
  let decodedToken = "";
  try {
    decodedToken = decodeURIComponent(token);
  } catch {
    decodedToken = "";
  }
  if (
    url.origin !== baseOrigin ||
    url.search ||
    url.hash ||
    (managed === null && direct === null) ||
    decodedToken !== downloadToken
  ) {
    throw new VaultReadOnlyError(
      "INVALID_PROVIDER_URL",
      "ImmTelecom 只允许引用同一 Vault 的托管下载路径",
    );
  }
  const dns = isRecord(value.dns) ? structuredClone(value.dns) : undefined;
  let hosts: Record<string, string | string[]> | undefined;
  if (isRecord(value.hosts)) {
    hosts = {};
    for (const [key, entry] of Object.entries(value.hosts)) {
      if (typeof entry === "string") hosts[key] = entry;
      else if (
        Array.isArray(entry) &&
        entry.every((item) => typeof item === "string")
      ) {
        hosts[key] = [...(entry as string[])];
      }
    }
  }
  return {
    immProviderUrl: url.href,
    ...(dns === undefined ? {} : { dns }),
    ...(hosts === undefined ? {} : { hosts }),
  };
}

async function downloadVaultBlob(
  url: string,
  label: "main" | "provider",
  options: VaultHttpOptions,
): Promise<VaultProviderBlob> {
  const response = await fetchVaultBytes(
    url,
    {
      method: "GET",
      headers: { Accept: "text/yaml, application/yaml, text/plain;q=0.9" },
    },
    options,
  );
  if (response.status !== 200) {
    throw new VaultReadOnlyError(
      label === "main" ? "MAIN_HTTP_ERROR" : "PROVIDER_HTTP_ERROR",
      `Vault ${label === "main" ? "main 配置" : "Provider 快照"}下载失败（HTTP ${response.status}）`,
      response.status,
    );
  }
  const sha256 = createHash("sha256").update(response.bytes).digest("hex");
  return { yaml: response.text, sha256 };
}

/**
 * Reads immutable-ish Vault snapshots via download links only. It never calls
 * the historical /api/providers/main/versions/:id/yaml endpoint. When
 * adminToken is supplied, GET /api/providers is used for read-only version/name
 * metadata and read-window drift checks; when omitted, only download endpoints
 * are called (preview/inspect mode, baselineMainVersion=null). The token is
 * never logged or passed to a child process.
 */
export async function loadVaultReadOnlySnapshot(
  options: VaultReadOnlyOptions,
): Promise<VaultReadOnlySnapshot> {
  const baseOrigin = vaultOrigin(options.baseUrl);
  if (options.downloadToken.length === 0) {
    throw new VaultReadOnlyError(
      "INVALID_CONFIG",
      "VAULT_DOWNLOAD_TOKEN 未设置",
    );
  }
  const requestOptions: VaultHttpOptions = {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  };
  const adminToken = options.adminToken ?? "";
  const hasAdminToken = adminToken.length > 0;
  if (!hasAdminToken && options.requireAdminMetadata) {
    throw new VaultReadOnlyError(
      "ADMIN_TOKEN_REQUIRED",
      "读取 baselineMainVersion 的只读元数据需要 VAULT_ADMIN_TOKEN",
    );
  }
  const firstMetadata = hasAdminToken
    ? await readVaultMetadata(baseOrigin, adminToken, requestOptions)
    : null;
  const main = await downloadVaultBlob(
    vaultUrl(
      baseOrigin,
      `/config/main/${encodeURIComponent(options.downloadToken)}`,
    ),
    "main",
    requestOptions,
  );
  const references = extractVaultMainReferences(
    main.yaml,
    options.policy,
    baseOrigin,
    options.downloadToken,
  );
  const flower = await downloadVaultBlob(
    vaultUrl(
      baseOrigin,
      `/provider/flower/${encodeURIComponent(options.downloadToken)}`,
    ),
    "provider",
    requestOptions,
  );
  const imm = await downloadVaultBlob(
    references.immProviderUrl,
    "provider",
    requestOptions,
  );
  const managed = /^\/managed-provider\/imm\/([0-9a-f]{64})\//.exec(
    new URL(references.immProviderUrl).pathname,
  );
  if (managed?.[1] && imm.sha256 !== managed[1]) {
    throw new VaultReadOnlyError(
      "MANAGED_IMM_DIGEST_MISMATCH",
      "托管 IMM 快照与其不可变摘要不一致",
    );
  }
  if (firstMetadata) {
    const finalMetadata = await readVaultMetadata(
      baseOrigin,
      adminToken,
      requestOptions,
    );
    if (
      finalMetadata.main.latestVersion.versionId !==
        firstMetadata.main.latestVersion.versionId ||
      finalMetadata.flower.latestVersion.versionId !==
        firstMetadata.flower.latestVersion.versionId ||
      finalMetadata.imm.latestVersion.versionId !==
        firstMetadata.imm.latestVersion.versionId
    ) {
      throw new VaultReadOnlyError(
        "VERSION_CHANGED_DURING_READ",
        "读取 Vault 快照期间版本发生变化，请重新执行",
      );
    }
  }
  return {
    schemaVersion: 1,
    baselineMainVersion: firstMetadata
      ? firstMetadata.main.latestVersion.versionId
      : null,
    mainName: firstMetadata ? firstMetadata.main.name : null,
    mainConfig: main,
    providers: { flower, imm },
    immProviderUrl: references.immProviderUrl,
    ...(references.dns === undefined ? {} : { dns: references.dns }),
    ...(references.hosts === undefined ? {} : { hosts: references.hosts }),
  };
}

/**
 * Returns both normalized identities and the in-memory raw proxy definitions
 * needed by mihomo-runner. Raw definitions must never be persisted or logged.
 */
export function parseProviderSnapshot(
  text: string,
  provider: ProviderKey,
  policy: Policy,
): { nodes: NormalizedNode[]; rawProxies: Record<string, unknown>[] } {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new InputError(`${provider} 节点快照 YAML 解析失败`);
  }
  let value: unknown;
  try {
    value = document.toJS();
  } catch {
    throw new InputError(`${provider} 节点快照无法转换`);
  }
  if (!isRecord(value) || !Array.isArray(value.proxies)) {
    throw new InputError(`${provider} 节点快照缺少 proxies 数组`);
  }
  const rawProxies: Record<string, unknown>[] = [];
  for (const [index, raw] of value.proxies.entries()) {
    if (!isRecord(raw)) {
      throw new InputError(`${provider}[${index}] 不是节点对象`);
    }
    rawProxies.push(raw);
  }
  return {
    nodes: normalizeProviderNodes(provider, value.proxies, policy),
    rawProxies,
  };
}

// ---------------------------------------------------------------------------
// Pure offline drift inspection
// ---------------------------------------------------------------------------

export interface EdgeSelectionIdSets {
  edge01?: NodeId[];
  edge02?: NodeId[];
  edge03?: NodeId[];
}

function uniqueIdsInOrder(ids: readonly string[]): NodeId[] {
  const seen = new Set<string>();
  const result: NodeId[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    result.push(id as NodeId);
  }
  return result;
}

export function selectionIdsFromPlannerSelections(
  selections: Readonly<Partial<PlannerSelections>>,
): EdgeSelectionIdSets {
  const result: EdgeSelectionIdSets = {};
  if (selections.edge01) {
    result.edge01 = uniqueIdsInOrder([
      ...(selections.edge01.flowerLowMultiplier ?? []),
      ...(selections.edge01.immFallback ?? []),
    ]);
  }
  if (selections.edge02) {
    result.edge02 = uniqueIdsInOrder([
      ...(selections.edge02.flowerPreferred ?? []),
      ...(selections.edge02.flowerBackup ?? []),
      ...(selections.edge02.immFallback ?? []),
    ]);
  }
  if (selections.edge03) {
    result.edge03 = uniqueIdsInOrder(
      (selections.edge03.tiers ?? []).flatMap((tier) => [
        ...(tier.flowerLowMultiplier ?? []),
        ...(tier.flowerRegular ?? []),
        ...(tier.immFallback ?? []),
      ]),
    );
  }
  return result;
}

/**
 * Reads previously generated managed leaf groups from the current main source
 * (filters + use), without any probes. Used only when no last-verified state is
 * available. Region/unmanaged groups are deliberately ignored.
 */
export function extractManagedSelectionsFromMain(
  mainSource: MainSource,
  policy: Policy,
  nodes: readonly NormalizedNode[],
): EdgeSelectionIdSets {
  let value: unknown;
  try {
    value = mainSource.document.toJS();
  } catch {
    throw new InputError("main.source.yaml 无法转换为普通对象");
  }
  if (!isRecord(value) || !Array.isArray(value["proxy-groups"])) {
    return {};
  }
  const providerKeyByName = new Map<string, ProviderKey>([
    [policy.providers.flower.name, "flower"],
    [policy.providers.imm.name, "imm"],
  ]);
  const byProvider: Record<ProviderKey, NormalizedNode[]> = {
    flower: nodes.filter((node) => node.provider === "flower"),
    imm: nodes.filter((node) => node.provider === "imm"),
  };
  const sets: Record<EdgeId, Set<NodeId>> = {
    edge01: new Set(),
    edge02: new Set(),
    edge03: new Set(),
  };
  const foundManagedGroup: Record<EdgeId, boolean> = {
    edge01: false,
    edge02: false,
    edge03: false,
  };
  for (const raw of value["proxy-groups"]) {
    if (!isRecord(raw) || typeof raw.name !== "string") continue;
    const name = raw.name;
    const edge = EDGE_IDS.find((candidate) =>
      name.startsWith(`${EDGE_PREFIX[candidate]} · `),
    );
    if (!edge || typeof raw.filter !== "string") continue;
    foundManagedGroup[edge] = true;
    const providerNames = Array.isArray(raw.use)
      ? raw.use.filter((item): item is string => typeof item === "string")
      : [];
    let filter: RegExp;
    try {
      filter = compileRe2Pattern(raw.filter);
    } catch {
      continue;
    }
    let excludeFilter: RegExp | null = null;
    if (typeof raw["exclude-filter"] === "string") {
      try {
        excludeFilter = compileRe2Pattern(raw["exclude-filter"]);
      } catch {
        excludeFilter = null;
      }
    }
    for (const providerName of providerNames) {
      const provider = providerKeyByName.get(providerName);
      if (!provider) continue;
      for (const node of byProvider[provider]) {
        if (!filter.test(node.displayName)) continue;
        if (excludeFilter?.test(node.displayName)) continue;
        sets[edge].add(node.id);
      }
    }
  }
  const result: EdgeSelectionIdSets = {};
  for (const edge of EDGE_IDS) {
    if (foundManagedGroup[edge]) result[edge] = [...sets[edge]];
  }
  return result;
}

export type DriftIssueCode =
  | "NODE_DELETED"
  | "NODE_RENAMED"
  | "NODE_FINGERPRINT_CHANGED"
  | "IMM_INGRESS_COVERAGE_DEGRADED"
  | "NO_SELECTION_REFERENCE"
  | "FINGERPRINT_BASELINE_UNAVAILABLE";

export interface DriftIssue {
  code: DriftIssueCode;
  severity: "warning" | "info";
  edge?: EdgeId;
  nodeId?: NodeId;
  relatedNodeId?: NodeId;
  message: string;
}

export interface InspectDriftReport {
  schemaVersion: 1;
  kind: "edge-builder-drift-report";
  ok: boolean;
  checkedEdges: EdgeId[];
  inspectedNodeCount: number;
  issues: DriftIssue[];
  edges: Record<
    EdgeId,
    {
      source: "last-verified" | "main-source" | "unavailable";
      selectedNodeIds: NodeId[];
      knownCurrentIngressIds: string[];
    }
  >;
}

export interface InspectDriftInput {
  policy: Policy;
  nodes: readonly NormalizedNode[];
  lastVerified?: LastVerifiedState | null;
  mainSource?: MainSource;
  /** Optional baseline when inspecting a main source without last-verified. */
  baselineFingerprints?: Readonly<Record<string, string>>;
  baselineIngressIds?: Readonly<Record<string, string>>;
}

/**
 * Pure local drift check: rename, deletion, config fingerprint change and
 * broken IMM dual-ingress coverage. It performs zero network or node probes.
 */
export function inspectDrift(input: InspectDriftInput): InspectDriftReport {
  const issues: DriftIssue[] = [];
  const fromLast = input.lastVerified
    ? selectionIdsFromPlannerSelections(input.lastVerified.selections)
    : {};
  const fromMain = input.mainSource
    ? extractManagedSelectionsFromMain(
        input.mainSource,
        input.policy,
        input.nodes,
      )
    : {};
  const fingerprints: Readonly<Record<string, string>> =
    input.baselineFingerprints ?? input.lastVerified?.nodeFingerprints ?? {};
  const baselineIngress: Readonly<Record<string, string>> | undefined =
    input.baselineIngressIds ?? input.lastVerified?.nodeIngressIds;
  const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
  const edges = {} as InspectDriftReport["edges"];

  for (const edge of EDGE_IDS) {
    const lastIds = fromLast[edge];
    const mainIds = fromMain[edge];
    const selected = lastIds ?? mainIds ?? [];
    const source: InspectDriftReport["edges"][EdgeId]["source"] = lastIds
      ? "last-verified"
      : mainIds
        ? "main-source"
        : "unavailable";
    if (source === "unavailable") {
      issues.push({
        code: "NO_SELECTION_REFERENCE",
        severity: "warning",
        edge,
        message: `${edge} 没有 last-verified 或当前原稿托管组选择可供巡检。`,
      });
    }
    const knownIngress = new Set<string>();
    for (const id of selected) {
      const current = nodeById.get(id);
      const baselineFingerprint = fingerprints[id];
      if (current) {
        if (
          baselineFingerprint !== undefined &&
          current.configFingerprint !== baselineFingerprint
        ) {
          issues.push({
            code: "NODE_FINGERPRINT_CHANGED",
            severity: "warning",
            edge,
            nodeId: id,
            message: `${edge} 节点 ${current.displayName} 的配置指纹已变化（同名节点配置发生漂移）。`,
          });
        }
        if (
          current.provider === "imm" &&
          current.ingressId !== UNKNOWN_INGRESS
        ) {
          knownIngress.add(current.ingressId);
        }
        continue;
      }
      const provider = id.slice(0, id.indexOf("::"));
      const renamed = baselineFingerprint
        ? input.nodes.filter(
            (node) =>
              node.provider === provider &&
              node.id !== id &&
              node.configFingerprint === baselineFingerprint,
          )
        : [];
      if (renamed.length === 1 && renamed[0]) {
        issues.push({
          code: "NODE_RENAMED",
          severity: "warning",
          edge,
          nodeId: id,
          relatedNodeId: renamed[0].id,
          message: `${edge} 原节点 ${id} 已改名/重建为 ${renamed[0].id}（配置指纹仍一致）。`,
        });
      } else {
        issues.push({
          code: "NODE_DELETED",
          severity: "warning",
          edge,
          nodeId: id,
          message: `${edge} 原选中节点 ${id} 已从当前 Provider 快照中删除${renamed.length > 1 ? "（存在多个同指纹候选，无法唯一判定改名）" : ""}。`,
        });
      }
    }

    const selectedImm = selected.filter((id) => id.startsWith("imm::"));
    const expectedIngress = new Set<string>();
    if (baselineIngress) {
      for (const id of selectedImm) {
        const ingress = baselineIngress[id];
        if (ingress && ingress !== UNKNOWN_INGRESS)
          expectedIngress.add(ingress);
      }
    }
    if (
      expectedIngress.size >= 2 &&
      [...expectedIngress].some((ingress) => !knownIngress.has(ingress))
    ) {
      const missing = [...expectedIngress].filter(
        (ingress) => !knownIngress.has(ingress),
      );
      issues.push({
        code: "IMM_INGRESS_COVERAGE_DEGRADED",
        severity: "warning",
        edge,
        message: `${edge} 的 IMM 双入口覆盖受损：缺少入口 ${missing.join("、")}（原确认 ${[...expectedIngress].join("、")}，当前 ${[...knownIngress].join("、") || "无"}）。`,
      });
    } else if (
      !baselineIngress &&
      edge === "edge01" &&
      selectedImm.length > 0 &&
      input.policy.ingresses.imm.length >= 2 &&
      knownIngress.size < 2
    ) {
      issues.push({
        code: "IMM_INGRESS_COVERAGE_DEGRADED",
        severity: "warning",
        edge,
        message: `${edge} 的 IMM 精选仅确认 ${knownIngress.size} 个独立入口（policy 定义 ${input.policy.ingresses.imm.length} 个）；双入口覆盖未确认。`,
      });
    }
    edges[edge] = {
      source,
      selectedNodeIds: selected,
      knownCurrentIngressIds: [...knownIngress].sort(),
    };
  }

  if (
    Object.keys(fingerprints).length === 0 &&
    EDGE_IDS.some((edge) => (edges[edge]?.selectedNodeIds.length ?? 0) > 0)
  ) {
    issues.push({
      code: "FINGERPRINT_BASELINE_UNAVAILABLE",
      severity: "info",
      message:
        "没有上次发布/构建的节点指纹基线；本次只核对改名/删除与入口覆盖，无法判断同名节点配置指纹是否变化。",
    });
  }
  return {
    schemaVersion: 1,
    kind: "edge-builder-drift-report",
    ok: !issues.some((issue) => issue.severity !== "info"),
    checkedEdges: [...EDGE_IDS],
    inspectedNodeCount: input.nodes.length,
    issues,
    edges,
  };
}
