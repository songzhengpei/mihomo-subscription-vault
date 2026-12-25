import type { Env } from "../types.ts";
import { AirportDnsError, dohServers, effectiveMode } from "./airport-dns.ts";
import {
  getProviderSourceSettings,
  getVersionYaml,
  listSlugs,
  readVerifiedRaw,
  resolveProviderBundleMetadata,
  PublicProviderError,
  sha256Hex,
} from "./storage.ts";
import { parseAndValidateProvider } from "./validator.ts";

export function endpointSet(dns: unknown) {
  const endpoints = new Set<string>();
  const seen = new Set<unknown>();
  function visit(value: unknown) {
    if (seen.has(value)) return;
    seen.add(value);
    if (value && typeof value === "object")
      for (const entry of Object.values(value)) visit(entry);
    else for (const url of dohServers(value)) endpoints.add(url);
  }
  visit(dns);
  return endpoints;
}

function key(slug: string) {
  return `vault/routes/${slug}.doh.json`;
}

async function readIndex(bucket: R2Bucket, slug: string) {
  const obj = await bucket.get(key(slug));
  if (!obj) return;
  try {
    const data = await obj.json<{ schemaVersion: number; hashes: string[] }>();
    if (
      data.schemaVersion === 1 &&
      Array.isArray(data.hashes) &&
      data.hashes.every(
        (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h),
      )
    )
      return { etag: obj.etag, hashes: new Set(data.hashes) };
  } catch {
    /* Never expose the invalid object or parse error. */
  }
  throw new AirportDnsError("network");
}

function rawDns(raw: string) {
  const source = parseAndValidateProvider(raw, true);
  if (!source.valid) throw new AirportDnsError("network");
  return source.fullConfig?.dns;
}

// Append only. CAS retries merge any concurrent publication's additions.
export async function rememberDoh(
  bucket: R2Bucket,
  slug: string,
  dns: unknown,
) {
  const additions = await Promise.all([...endpointSet(dns)].map(sha256Hex));
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await readIndex(bucket, slug);
    const hashes = current?.hashes ?? new Set<string>();
    if (current && additions.every((h) => hashes.has(h))) return;
    for (const hash of additions) hashes.add(hash);
    const written = await bucket.put(
      key(slug),
      JSON.stringify({ schemaVersion: 1, hashes: [...hashes].sort() }),
      {
        onlyIf: current
          ? { etagMatches: current.etag }
          : { etagDoesNotMatch: "*" },
      },
    );
    if (written) return;
  }
  throw new AirportDnsError("network");
}

// Import already holds the verified raw bytes. Rollback re-reads just its
// selected version. A failure here must surface as a partial commit.
export async function indexRestoredDoh(
  bucket: R2Bucket,
  env: Pick<Env, "UPSTREAM_RELAY">,
  slug: string,
  source: { raw: string } | { versionId: string; legacy: boolean },
) {
  const settings = await getProviderSourceSettings(bucket, slug);
  if (effectiveMode(env, slug, settings.fetchMode) !== "relay") return;
  let raw: string | null;
  if ("raw" in source) raw = source.raw;
  else if (source.legacy)
    raw = await getVersionYaml(bucket, slug, source.versionId);
  else {
    const { pointer, meta } = await resolveProviderBundleMetadata(bucket, slug);
    if (pointer.versionId !== source.versionId)
      throw new AirportDnsError("network");
    raw = new TextDecoder().decode(await readVerifiedRaw(bucket, meta));
  }
  if (raw === null) throw new AirportDnsError("network");
  await rememberDoh(bucket, slug, rawDns(raw));
}

// A pre-index installation may have only a live pointer. Never walk versions/.
async function activeHashes(
  bucket: R2Bucket,
  slug: string,
  cache: Map<string, Set<string>>,
) {
  try {
    const { pointer, meta } = await resolveProviderBundleMetadata(bucket, slug);
    const known = cache.get(pointer.metaSha256);
    if (known) return known;
    const dns = rawDns(
      new TextDecoder().decode(await readVerifiedRaw(bucket, meta)),
    );
    const hashes = new Set(
      await Promise.all([...endpointSet(dns)].map(sha256Hex)),
    );
    cache.set(pointer.metaSha256, hashes);
    return hashes;
  } catch (error) {
    if (
      error instanceof PublicProviderError &&
      error.code === "CONFIG_NOT_FOUND"
    )
      return new Set<string>();
    throw new AirportDnsError("network");
  }
}

// Scoped to one cascade. Share in-flight reads across simultaneous DNS attempts.
export function protectedEndpoints(env: Env) {
  const bucket = env.SUBSCRIPTION_BUCKET;
  const fallback = new Map<string, Set<string>>();
  const bySlug = new Map<string, Promise<Set<string>>>();
  async function read(slug: string) {
    const settings = await getProviderSourceSettings(bucket, slug);
    if (effectiveMode(env, slug, settings.fetchMode) !== "relay")
      return new Set<string>();
    return (
      (await readIndex(bucket, slug))?.hashes ??
      activeHashes(bucket, slug, fallback)
    );
  }
  let slugs: Promise<string[]> | undefined;
  return async (inline: Set<string>) => {
    const hashes = await Promise.all([...inline].map(sha256Hex));
    for (const slug of await (slugs ??= listSlugs(bucket))) {
      if (slug === "main") continue;
      let task = bySlug.get(slug);
      if (!task) {
        task = read(slug);
        bySlug.set(slug, task);
      }
      const protectedHashes = await task;
      if (hashes.some((hash) => protectedHashes.has(hash))) return true;
    }
    return false;
  };
}
