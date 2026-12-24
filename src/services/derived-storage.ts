import { validateSlug } from "../security/ssrf.ts";
import type {
  DnsDiagnostics,
  DnsMode,
  LatestVersionPointer,
  ProviderVersionMeta,
} from "../types.ts";
import { dnsResolutionMode, isDnsFailure } from "./airport-dns.ts";
import {
  derivedVersionPrefix,
  getProviderSourceSettings,
  getVersionKeys,
  mapWithConcurrency,
  PublicProviderError,
  readStoredLatestPointer,
  resolveProviderBundleMetadata,
  sha256Hex,
  validateVersionId,
} from "./storage.ts";

/** Recheck after long reads or DNS work, including rollback to the same version. */
export async function isBaseCurrent(
  bucket: R2Bucket,
  base: LatestVersionPointer,
) {
  const current = (await readStoredLatestPointer(bucket, base.providerSlug))
    ?.pointer;
  return (
    !!current &&
    "metaSha256" in current &&
    current.providerSlug === base.providerSlug &&
    current.metaKey === base.metaKey &&
    current.metaSha256 === base.metaSha256 &&
    current.uid === base.uid &&
    current.subscriptionId === base.subscriptionId &&
    current.versionId === base.versionId &&
    current.publishedAt === base.publishedAt
  );
}

export interface DependencyFingerprint {
  dnsMode?: DnsMode;
  slug: string;
  subscriptionId: string;
  uid: string;
  versionId: string;
  metaSha256: string;
  providerSha256: string;
  profileSha256: string;
  resolutionDigest?: string;
}

export interface DerivedInput {
  slug: string;
  subscriptionId: string;
  uid: string;
  baseVersionId: string;
  baseMetaSha256: string;
  inputFingerprint: string;
  rendererVersion: string;
  policyVersion: string;
  dependencies: DependencyFingerprint[];
}

interface Digest {
  sha256: string;
  contentLength: number;
}

interface Stats {
  exportedCount: number;
  skippedCount: number;
  skippedReasons: Record<string, number>;
  expiresAt?: number;
}

export interface DerivedBuild extends Stats {
  diagnostics?: DnsDiagnostics;
  lastResolvedAt?: string;
  base64: string;
  dns?: unknown;
  // Aggregation discovers the child versions after capturing the CAS baseline.
  dependencies?: DependencyFingerprint[];
  provider?: { yaml: string; nodeCount: number };
  failed?: true;
}

export interface DerivedManifest extends DerivedInput {
  diagnostics?: DnsDiagnostics;
  lastResolvedAt?: string;
  schemaVersion: 1;
  generatedAt: string;
  shadowrocket: Digest & Stats;
  provider?: Digest & { nodeCount: number };
  failed?: true;
  dns?: Digest;
}

export class DerivedStorageError extends Error {
  constructor(public readonly code: "CORRUPTED" | "CONFLICT" | "RATE_LIMITED") {
    super(`Derived storage: ${code}`);
  }
}

const hashPattern = /^[0-9a-f]{64}$/;
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
const validHash = (v: unknown) => typeof v === "string" && hashPattern.test(v);
const validDigest = (v: Digest) =>
  validHash(v?.sha256) && count(v.contentLength);

function check(ok: unknown): asserts ok {
  if (!ok) throw new DerivedStorageError("CORRUPTED");
}

const diagnosticKeys = new Set([
  "kind",
  "totalDomains",
  "failedDomains",
  "upstreamUpdatedAt",
  "lastResolvedAt",
  "suspectStaleUpstream",
]);
function validTime(value: unknown) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value))
  );
}

function validDiagnostics(d: DnsDiagnostics) {
  return (
    d &&
    typeof d === "object" &&
    !Array.isArray(d) &&
    Object.keys(d).every((key) => diagnosticKeys.has(key)) &&
    isDnsFailure(d.kind) &&
    (d.totalDomains === undefined || count(d.totalDomains)) &&
    (d.failedDomains === undefined ||
      (count(d.failedDomains) &&
        (d.totalDomains === undefined || d.failedDomains <= d.totalDomains))) &&
    (d.upstreamUpdatedAt === undefined || validTime(d.upstreamUpdatedAt)) &&
    (d.lastResolvedAt === undefined || validTime(d.lastResolvedAt)) &&
    (d.suspectStaleUpstream === undefined ||
      typeof d.suspectStaleUpstream === "boolean")
  );
}

function validateDependencies(deps: DependencyFingerprint[]) {
  check(Array.isArray(deps) && deps.length <= 8);
  const seen = new Set<string>();
  for (const dep of deps) {
    check(
      typeof dep?.slug === "string" &&
        validateSlug(dep.slug) &&
        dep.slug !== "main" &&
        !seen.has(dep.slug) &&
        typeof dep.subscriptionId === "string" &&
        dep.subscriptionId.length &&
        typeof dep.uid === "string" &&
        dep.uid.length &&
        typeof dep.versionId === "string" &&
        validateVersionId(dep.versionId) &&
        validHash(dep.metaSha256) &&
        validHash(dep.providerSha256) &&
        validHash(dep.profileSha256) &&
        (dep.dnsMode === undefined ||
          dep.dnsMode === "required" ||
          dep.dnsMode === "off") &&
        (dep.resolutionDigest === undefined || validHash(dep.resolutionDigest)),
    );
    seen.add(dep.slug);
  }
}

function sameDependencies(
  a: DependencyFingerprint[],
  b: DependencyFingerprint[],
) {
  return (
    a.length === b.length &&
    a.every((dep, i) => {
      const other = b[i]!;
      return (
        dep.slug === other.slug &&
        dep.subscriptionId === other.subscriptionId &&
        dep.uid === other.uid &&
        dep.versionId === other.versionId &&
        dep.metaSha256 === other.metaSha256 &&
        dep.providerSha256 === other.providerSha256 &&
        dep.profileSha256 === other.profileSha256 &&
        dnsResolutionMode(dep.slug, dep.dnsMode) ===
          dnsResolutionMode(other.slug, other.dnsMode) &&
        dep.resolutionDigest === other.resolutionDigest
      );
    })
  );
}

type BaseIdentity = Pick<
  DerivedInput,
  "slug" | "subscriptionId" | "uid" | "baseVersionId" | "baseMetaSha256"
>;

function validateManifest(value: DerivedManifest, input: BaseIdentity) {
  const sr = value?.shadowrocket;
  check(
    value?.schemaVersion === 1 &&
      value.slug === input.slug &&
      value.baseVersionId === input.baseVersionId &&
      value.subscriptionId === input.subscriptionId &&
      value.uid === input.uid &&
      value.baseMetaSha256 === input.baseMetaSha256 &&
      validHash(value.baseMetaSha256) &&
      validHash(value.inputFingerprint) &&
      typeof value.rendererVersion === "string" &&
      typeof value.policyVersion === "string" &&
      Array.isArray(value.dependencies) &&
      (value.slug === "main" || !value.dependencies.length) &&
      Number.isFinite(Date.parse(value.generatedAt)) &&
      validDigest(sr) &&
      count(sr.exportedCount) &&
      count(sr.skippedCount) &&
      (sr.exportedCount === 0) === (sr.contentLength === 0) &&
      sr.skippedReasons &&
      typeof sr.skippedReasons === "object" &&
      !Array.isArray(sr.skippedReasons) &&
      Object.values(sr.skippedReasons).every(count) &&
      (sr.expiresAt === undefined || count(sr.expiresAt)) &&
      (value.dns === undefined || validDigest(value.dns)) &&
      (value.provider === undefined ||
        (validDigest(value.provider) && count(value.provider.nodeCount))) &&
      (value.diagnostics === undefined ||
        validDiagnostics(value.diagnostics)) &&
      (value.lastResolvedAt === undefined || validTime(value.lastResolvedAt)) &&
      (value.failed === undefined ||
        (value.failed === true && sr.exportedCount === 0)),
  );
  validateDependencies(value.dependencies);
}

function prefix(input: DerivedInput) {
  return derivedVersionPrefix(input.slug, input.baseVersionId);
}

function asHex(hash: ArrayBuffer) {
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new DerivedStorageError("CORRUPTED");
  }
}

async function checkedManifest(obj: R2ObjectBody, input: BaseIdentity) {
  const text = await obj.text();
  const checksum = obj.checksums?.sha256;
  if (checksum) check((await sha256Hex(text)) === asHex(checksum));
  const manifest = parseJson(text) as DerivedManifest;
  validateManifest(manifest, input);
  return manifest;
}

async function decodeManifest(obj: R2ObjectBody, input: DerivedInput) {
  const manifest = await checkedManifest(obj, input);
  return matchesInput(manifest, input) ? manifest : null;
}

function matchesInput(manifest: DerivedManifest, input: DerivedInput) {
  return (
    manifest.rendererVersion === input.rendererVersion &&
    manifest.policyVersion === input.policyVersion &&
    manifest.inputFingerprint === input.inputFingerprint &&
    (!input.dependencies.length ||
      sameDependencies(manifest.dependencies, input.dependencies))
  );
}

// sr-2/sr-3 change only the SR body. Keep the verified Clash projection
// available until the next authenticated rebuild. Never use this reader for SR.
export async function readMainProviderManifest(
  bucket: R2Bucket,
  input: DerivedInput,
) {
  check(input.slug === "main");
  const obj = await bucket.get(prefix(input) + "current.json");
  if (!obj) return null;
  const manifest = await checkedManifest(obj, input);
  if (matchesInput(manifest, input)) return manifest;
  if (
    input.rendererVersion !== "sr-3" ||
    (manifest.rendererVersion !== "aggregate-1" &&
      manifest.rendererVersion !== "sr-2")
  )
    return null;
  const legacy = {
    ...input,
    rendererVersion: manifest.rendererVersion,
    inputFingerprint: await sha256Hex(
      JSON.stringify([
        input.baseMetaSha256,
        manifest.rendererVersion,
        input.policyVersion,
      ]),
    ),
  };
  return matchesInput(manifest, legacy) ? manifest : null;
}

/** Check pinned metadata only. No artifact reads or DNS requests on this path. */
export async function verifyDependenciesCurrent(
  bucket: R2Bucket,
  dependencies: DependencyFingerprint[],
  base?: ProviderVersionMeta,
) {
  validateDependencies(dependencies);
  // Version pins describe the historical projection, but an active
  // projection must still contain all the same subscription identities.
  if (
    base?.internalDependencies?.some(
      (pin) =>
        !dependencies.some(
          (dep) =>
            dep.slug === pin.slug &&
            dep.subscriptionId === pin.subscriptionId &&
            dep.uid === pin.uid,
        ),
    )
  )
    return false;
  if (!dependencies.length) return true;
  const matches = await mapWithConcurrency(dependencies, 4, async (dep) => {
    try {
      const [{ pointer, meta }, settings] = await Promise.all([
        resolveProviderBundleMetadata(bucket, dep.slug),
        getProviderSourceSettings(bucket, dep.slug),
      ]);
      if (
        settings.corrupted ||
        dnsResolutionMode(dep.slug, dep.dnsMode) !==
          dnsResolutionMode(dep.slug, settings.dnsMode) ||
        pointer.subscriptionId !== dep.subscriptionId ||
        pointer.uid !== dep.uid ||
        pointer.versionId !== dep.versionId ||
        pointer.metaSha256 !== dep.metaSha256 ||
        meta.artifacts.provider.sha256 !== dep.providerSha256 ||
        meta.artifacts.profile.sha256 !== dep.profileSha256
      )
        return false;
      if (!dep.resolutionDigest) return true;
      const obj = await bucket.get(
        derivedVersionPrefix(dep.slug, dep.versionId) + "current.json",
      );
      if (!obj) return false;
      const child = await checkedManifest(obj, {
        slug: dep.slug,
        subscriptionId: dep.subscriptionId,
        uid: dep.uid,
        baseVersionId: dep.versionId,
        baseMetaSha256: dep.metaSha256,
      });
      return !child.failed && child.dns?.sha256 === dep.resolutionDigest;
    } catch (error) {
      if (!(error instanceof PublicProviderError)) throw error;
      if (
        error.code === "CONFIG_NOT_FOUND" ||
        error.code === "CONFIG_NOT_AVAILABLE"
      )
        return false;
      throw new DerivedStorageError("CORRUPTED");
    }
  });
  return matches.every(Boolean);
}

export async function readDerivedManifest(
  bucket: R2Bucket,
  input: DerivedInput,
) {
  const obj = await bucket.get(prefix(input) + "current.json");
  return obj ? decodeManifest(obj, input) : null;
}

async function verifiedBytes(obj: R2ObjectBody | null, ref: Digest) {
  check(obj && validDigest(ref));
  const bytes = await obj.arrayBuffer();
  check(
    bytes.byteLength === ref.contentLength &&
      asHex(await crypto.subtle.digest("SHA-256", bytes)) === ref.sha256,
  );
  return new Uint8Array(bytes);
}

/** As with readVerifiedRaw, the caller must pin meta to latest.json first. */
export async function readVerifiedProvider(
  bucket: R2Bucket,
  meta: ProviderVersionMeta,
) {
  const ref = meta.artifacts.provider;
  check(ref.key === getVersionKeys(meta.providerSlug, meta.versionId).provider);
  return verifiedBytes(await bucket.get(ref.key), ref);
}

export async function readDerivedDns(
  bucket: R2Bucket,
  manifest: DerivedManifest,
): Promise<unknown | undefined> {
  if (!manifest.dns) return undefined;
  const obj = await bucket.get(
    prefix(manifest) + "dns/" + manifest.dns.sha256 + ".json",
  );
  return parseJson(
    new TextDecoder().decode(await verifiedBytes(obj, manifest.dns)),
  );
}

export async function readShadowrocketBody(
  bucket: R2Bucket,
  manifest: DerivedManifest,
  head = false,
) {
  return readBody(bucket, manifest, manifest.shadowrocket, ".txt", head);
}

export async function readProviderBody(
  bucket: R2Bucket,
  manifest: DerivedManifest,
  head = false,
) {
  check(manifest.provider);
  return readBody(bucket, manifest, manifest.provider, ".yaml", head);
}

async function readBody(
  bucket: R2Bucket,
  manifest: DerivedManifest,
  ref: Digest,
  extension: ".yaml" | ".txt",
  head: boolean,
) {
  check(validDigest(ref));
  const key = prefix(manifest) + "bodies/" + ref.sha256 + extension;
  if (!head) return verifiedArtifact(await bucket.get(key), ref);
  verifyChecksum(await bucket.head(key), ref);
  return null;
}

function verifyChecksum(obj: R2Object | null, ref: Digest) {
  check(obj && obj.size === ref.contentLength);
  const checksum = obj.checksums?.sha256;
  check(checksum && asHex(checksum) === ref.sha256);
}

async function verifiedArtifact(obj: R2ObjectBody | null, ref: Digest) {
  try {
    verifyChecksum(obj, ref);
  } catch (error) {
    // Free the R2 stream before attempting a conditional repair.
    await obj?.body?.cancel?.().catch(() => {});
    throw error;
  }
  return verifiedBytes(obj, ref);
}

async function put(
  bucket: R2Bucket,
  key: string,
  text: string,
  sha256: string,
  etag?: string,
) {
  try {
    return await bucket.put(key, text, {
      onlyIf:
        etag === undefined ? { etagDoesNotMatch: "*" } : { etagMatches: etag },
      sha256,
      httpMetadata: {
        contentType: key.endsWith(".json")
          ? "application/json"
          : key.endsWith(".yaml")
            ? "text/yaml; charset=utf-8"
            : "text/plain; charset=utf-8",
      },
    });
  } catch (error) {
    const e = error as { status?: number; code?: number };
    if (
      e?.status === 429 ||
      e?.code === 429 ||
      /\b429\b|too many requests|rate limited/i.test(String(error))
    )
      throw new DerivedStorageError("RATE_LIMITED");
    throw error;
  }
}

async function storeArtifact(
  bucket: R2Bucket,
  base: string,
  kind: "json" | "txt" | "yaml",
  text: string,
) {
  const sha256 = await sha256Hex(text);
  const key =
    base + (kind === "json" ? "dns/" : "bodies/") + sha256 + "." + kind;
  const ref = { sha256, contentLength: new TextEncoder().encode(text).length };
  const existing = await bucket.get(key);
  if (existing) {
    try {
      await verifiedArtifact(existing, ref);
      return ref;
    } catch (error) {
      // Repair damaged data only under its current ETag and exact content hash.
      if (!(error instanceof DerivedStorageError)) throw error;
    }
  }
  if (!(await put(bucket, key, text, sha256, existing?.etag)))
    await verifiedArtifact(await bucket.get(key), ref);
  return ref;
}

// Only a successful CAS owner may retire its previous immutable artifacts.
// A stale or corrupt baseline cannot supply arbitrary keys for deletion.
async function retireArtifacts(
  bucket: R2Bucket,
  previous: DerivedManifest,
  current: DerivedManifest,
  etag: string,
) {
  const base = prefix(current);
  const keys: string[] = [];
  if (previous.shadowrocket.sha256 !== current.shadowrocket.sha256)
    keys.push(base + "bodies/" + previous.shadowrocket.sha256 + ".txt");
  if (
    previous.provider &&
    previous.provider.sha256 !== current.provider?.sha256
  )
    keys.push(base + "bodies/" + previous.provider.sha256 + ".yaml");
  if (previous.dns && previous.dns.sha256 !== current.dns?.sha256)
    keys.push(base + "dns/" + previous.dns.sha256 + ".json");
  if (!keys.length || (await bucket.head(base + "current.json"))?.etag !== etag)
    return;
  await Promise.all(keys.map((key) => bucket.delete(key)));
}

export async function publishDerived(
  bucket: R2Bucket,
  input: DerivedInput,
  build: (previous: DerivedManifest | null) => Promise<DerivedBuild>,
  isCurrent: () => Promise<boolean>,
): Promise<DerivedManifest> {
  const base = prefix(input);
  const key = base + "current.json";
  // Capture this *before* rendering or making any external DNS request.
  const baseline = await bucket.get(key);
  let prior: DerivedManifest | null = null;
  if (baseline) {
    try {
      prior = await checkedManifest(baseline, input);
    } catch (error) {
      // Admin rebuilds may repair a corrupt manifest. Public reads never do.
      if (!(error instanceof DerivedStorageError)) throw error;
    }
  }
  const previous = prior && matchesInput(prior, input) ? prior : null;
  const {
    base64,
    dns,
    dependencies = input.dependencies,
    provider,
    failed,
    diagnostics,
    lastResolvedAt,
    exportedCount,
    skippedCount,
    skippedReasons,
    expiresAt,
  } = await build(previous);
  if (
    input.dependencies.length &&
    !sameDependencies(dependencies, input.dependencies)
  )
    throw new DerivedStorageError("CONFLICT");
  const body = await storeArtifact(bucket, base, "txt", base64);
  const manifest: DerivedManifest = {
    ...input,
    dependencies,
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    shadowrocket: {
      ...body,
      exportedCount,
      skippedCount,
      skippedReasons,
      expiresAt,
    },
    ...(dns === undefined
      ? {}
      : {
          dns: await storeArtifact(bucket, base, "json", JSON.stringify(dns)),
        }),
    ...(provider && {
      provider: {
        ...(await storeArtifact(bucket, base, "yaml", provider.yaml)),
        nodeCount: provider.nodeCount,
      },
    }),
    ...(failed && { failed }),
    ...(diagnostics !== undefined && { diagnostics }),
    ...(lastResolvedAt !== undefined && { lastResolvedAt }),
  };
  validateManifest(manifest, input);
  const stillCurrent = async () =>
    (await isCurrent()) &&
    (await verifyDependenciesCurrent(bucket, dependencies));
  if (
    previous &&
    JSON.stringify({ ...manifest, generatedAt: previous.generatedAt }) ===
      JSON.stringify(previous)
  ) {
    // A repeated update must not consume another write to the same hot key.
    if (
      (await stillCurrent()) &&
      (await bucket.head(key))?.etag === baseline?.etag
    )
      return previous;
    throw new DerivedStorageError("CONFLICT");
  }
  const text = JSON.stringify(manifest);
  const digest = await sha256Hex(text);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await stillCurrent())) break;
    const published = await put(bucket, key, text, digest, baseline?.etag);
    if (published) {
      if (prior)
        await retireArtifacts(bucket, prior, manifest, published.etag).catch(
          () => console.warn("derived:cleanup-failed", { slug: input.slug }),
        );
      return manifest;
    }
    const winner = await bucket.get(key);
    // Retry only against the original baseline. A new ETag is never
    // substituted under an already-rendered result, even on a DNS refresh.
    if (winner?.etag !== baseline?.etag) {
      const committed = winner && (await decodeManifest(winner, input));
      if (
        committed &&
        committed.failed === manifest.failed &&
        sameDependencies(committed.dependencies, dependencies) &&
        (await stillCurrent())
      )
        return committed;
      break;
    }
    await winner?.body?.cancel?.();
  }
  throw new DerivedStorageError("CONFLICT");
}
