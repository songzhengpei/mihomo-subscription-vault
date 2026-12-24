import type {
  Env,
  LatestVersionPointer,
  ProviderVersionMeta,
} from "../types.ts";
import {
  AirportDnsError,
  WorkerDnsResolver,
  type AirportDnsResolver,
  type ResolvedDnsRecord,
} from "./airport-dns.ts";
import {
  DerivedStorageError,
  isBaseCurrent,
  publishDerived,
  readDerivedDns,
  verifyDependenciesCurrent,
  type DerivedManifest,
} from "./derived-storage.ts";
import { syncImmMainConfig, type ImmMainSyncResult } from "./imm-main-sync.ts";
import {
  isAggregate,
  type ProjectionSource,
  renderShadowrocket,
  shadowrocketInput,
} from "./shadowrocket-renderer.ts";
import {
  readVerifiedRaw,
  getLatest,
  PublicProviderError,
  resolveProviderBundleMetadata,
} from "./storage.ts";

import {
  extractMainProjection,
  ProjectionError,
} from "./provider-projection.ts";
import { failedBuild, renderMain, type PinnedSource } from "./main-delivery.ts";

type Pinned = { pointer: LatestVersionPointer; meta: ProviderVersionMeta };
export type ShadowrocketSync =
  | { status: "ready" | "empty"; exportedCount: number; skippedCount: number }
  | {
      status: "failed";
      code:
        | "DNS_NOT_READY"
        | "CONFLICT"
        | "RATE_LIMITED"
        | "BUILD_FAILED"
        | "NOT_FOUND"
        | "UNAVAILABLE";
      reason?: string;
    };

async function cachedDns(bucket: R2Bucket, manifest: DerivedManifest | null) {
  if (!manifest?.dns) return;
  try {
    const data = await readDerivedDns(bucket, manifest);
    if (
      Array.isArray(data) &&
      data.length <= 24 &&
      data.every(
        (r) =>
          r &&
          typeof r.domain === "string" &&
          typeof r.ip === "string" &&
          Number.isSafeInteger(r.ttl) &&
          typeof r.resolvedAt === "string" &&
          typeof r.endpointHash === "string",
      )
    )
      return data as ResolvedDnsRecord[];
  } catch (e) {
    if (!(e instanceof DerivedStorageError && e.code === "CORRUPTED")) throw e;
    // A damaged optional cache is disposable on an authenticated rebuild.
  }
}

interface SyncOptions {
  base?: Pinned;
  source?: ProjectionSource;
  expectedVersionId?: string;
  force?: boolean;
  resolver?: AirportDnsResolver;
  syncManaged?: () => Promise<ImmMainSyncResult | undefined>;
}

export async function syncShadowrocket(
  bucket: R2Bucket,
  slug: string,
  options: SyncOptions = {},
): Promise<ShadowrocketSync> {
  try {
    const { pointer, meta } =
      options.base ?? (await resolveProviderBundleMetadata(bucket, slug));
    if (
      options.expectedVersionId &&
      pointer.versionId !== options.expectedVersionId
    )
      throw new DerivedStorageError("CONFLICT");
    if (isAggregate(meta)) return { status: "failed", code: "UNAVAILABLE" };
    const input = await shadowrocketInput(pointer);
    const result = await publishDerived(
      bucket,
      input,
      async (previous) => {
        // Managed validation may make the first DoH request. Do not run it until
        // publishDerived has captured its pre-query CAS baseline.
        if (
          options.syncManaged &&
          !(await options.syncManaged()) &&
          !options.force
        ) {
          const main = await getLatest(bucket, "main", {
            includeGeneratorVersion: false,
            includeMeta: true,
          });
          // Preserve the no-lookup contract for a standalone main mirrored as
          // imm. An explicit admin refresh can still opt in for this mirror.
          if (main?.meta?.sourceSha256 === meta.sourceSha256 && !previous)
            return renderShadowrocket(bucket, meta);
        }
        return renderShadowrocket(bucket, meta, {
          source: options.source,
          resolver:
            options.resolver ?? new WorkerDnsResolver({ maxRequests: 24 }),
          previous: await cachedDns(bucket, previous),
          force: options.force,
        });
      },
      () => isBaseCurrent(bucket, pointer),
    );
    const { exportedCount, skippedCount } = result.shadowrocket;
    return {
      status: exportedCount ? "ready" : "empty",
      exportedCount,
      skippedCount,
    };
  } catch (e) {
    return syncError(e);
  }
}

function syncError(e: unknown): ShadowrocketSync {
  if (e instanceof AirportDnsError)
    return { status: "failed", code: "DNS_NOT_READY", reason: e.message };
  if (e instanceof DerivedStorageError && e.code !== "CORRUPTED")
    return { status: "failed", code: e.code };
  if (e instanceof PublicProviderError && e.code === "CONFIG_NOT_FOUND")
    return { status: "failed", code: "NOT_FOUND" };
  if (e instanceof PublicProviderError && e.code === "CONFIG_NOT_AVAILABLE")
    return { status: "failed", code: "UNAVAILABLE" };
  return { status: "failed", code: "BUILD_FAILED" };
}

interface Change {
  slug: string;
  versionId?: string;
  base?: Pinned;
  deleted?: boolean;
  force?: boolean;
}

// One publication/import is one DNS job. Capture main's CAS baseline before
// resolving children, including any DNS work shared with the managed profile.
async function cascade(
  env: Env,
  changes: Change[],
  requestId?: string,
  imm?: Parameters<typeof syncImmMainConfig>[1],
) {
  const bucket = env.SUBSCRIPTION_BUCKET;
  const resolver = new WorkerDnsResolver({ maxRequests: 24 });
  const changed = new Map(changes.map((c) => [c.slug, c]));
  const main = changed.get("main");
  let managed: ReturnType<typeof syncImmMainConfig> | undefined;
  const syncManaged = () =>
    (managed ??= syncImmMainConfig(env, imm, requestId, resolver));
  const results = new Map<string, ShadowrocketSync>();
  const syncChild = async (change: Change, source?: ProjectionSource) => {
    const { slug, base, versionId, force } = change;
    const done = results.get(slug);
    if (done) return done;
    const result = await syncShadowrocket(bucket, slug, {
      base,
      source,
      expectedVersionId: versionId,
      resolver,
      force,
      syncManaged: slug === "imm" ? syncManaged : undefined,
    });
    results.set(slug, result);
    return result;
  };

  async function rebuildMain(
    retry = false,
  ): Promise<ShadowrocketSync | undefined> {
    if (main?.deleted) return;
    const { pointer, meta } =
      main?.base ?? (await resolveProviderBundleMetadata(bucket, "main"));
    if (main?.versionId && main.versionId !== pointer.versionId)
      throw new DerivedStorageError("CONFLICT");
    const raw = new TextDecoder().decode(await readVerifiedRaw(bucket, meta));
    const plan = extractMainProjection(raw, env);
    if (!main && !plan.dependencies.some((ref) => changed.has(ref.slug)))
      return;
    if (
      meta.internalDependencies?.some(
        (d) => !plan.dependencies.some((ref) => ref.slug === d.slug),
      )
    )
      throw new ProjectionError("Missing internal dependency");
    const input = await shadowrocketInput(pointer);
    const missing = new Set<string>();
    let failure: ShadowrocketSync | undefined;
    const result = await publishDerived(
      bucket,
      input,
      async (winner) => {
        // A concurrent CAS can land after its last dependency check, yet
        // before our PUT. Only repair a demonstrably stale winner, and always
        // take a fresh baseline and re-read every dependency for the repair.
        if (
          retry &&
          (!winner ||
            winner.failed ||
            (await verifyDependenciesCurrent(
              bucket,
              winner.dependencies,
              meta,
            )))
        )
          throw new DerivedStorageError("CONFLICT");
        try {
          return await renderMain(
            env,
            meta,
            plan,
            async ({ slug }) => {
              try {
                return await resolveProviderBundleMetadata(bucket, slug);
              } catch (e) {
                if (!(
                  e instanceof PublicProviderError &&
                  e.code === "CONFIG_NOT_FOUND"
                ))
                  throw e;
                missing.add(slug);
                failure = { status: "failed", code: "UNAVAILABLE" };
              }
            },
            async (child: PinnedSource, source) => {
              const trigger = changed.get("imm");
              if (
                trigger?.deleted ||
                (trigger?.versionId &&
                  trigger.versionId !== child.pointer.versionId)
              )
                throw new DerivedStorageError("CONFLICT");
              // A repair must use the committed child's DNS, never repeat a
              // lookup or replay an earlier task's failed or stale result.
              if (retry) return true;
              const synced = await syncChild(
                {
                  slug: "imm",
                  base: child,
                  force: trigger?.force || main?.force,
                },
                source,
              );
              if (synced.status === "failed") {
                if (synced.code !== "DNS_NOT_READY")
                  throw new DerivedStorageError(
                    synced.code === "RATE_LIMITED"
                      ? "RATE_LIMITED"
                      : synced.code === "CONFLICT"
                        ? "CONFLICT"
                        : "CORRUPTED",
                  );
                failure = synced;
                return false;
              }
              return true;
            },
          );
        } catch (e) {
          if (!(e instanceof ProjectionError)) throw e;
          failure = syncError(e);
          return failedBuild();
        }
      },
      async () => {
        for (const slug of missing)
          if (await getLatest(bucket, slug)) return false;
        return isBaseCurrent(bucket, pointer);
      },
    );
    if (result.failed)
      return failure ?? { status: "failed", code: "BUILD_FAILED" };
    const { exportedCount, skippedCount } = result.shadowrocket;
    return {
      status: exportedCount ? "ready" : "empty",
      exportedCount,
      skippedCount,
    };
  }

  try {
    const summary = await rebuildMain().catch((error) => {
      if (
        error instanceof DerivedStorageError &&
        error.code === "CONFLICT" &&
        results.get("imm")?.status !== "failed"
      )
        return rebuildMain(true);
      throw error;
    });
    if (summary) results.set("main", summary);
  } catch (e) {
    results.set("main", syncError(e));
  }
  // A broken or absent parent must never suppress the child's own publication.
  for (const change of changed.values()) {
    if (!change.deleted && change.slug !== "main") await syncChild(change);
  }
  if (!main?.deleted && (main || changed.has("imm"))) await syncManaged();
  return { results, mainConfigSync: await managed };
}

export async function syncAfterPublish(
  env: Env,
  base: Pinned,
  requestId: string,
  imm?: Parameters<typeof syncImmMainConfig>[1],
) {
  const { providerSlug: slug, versionId } = base.pointer;
  const { results, mainConfigSync } = await cascade(
    env,
    [{ slug, versionId, base }],
    requestId,
    imm,
  );
  return { shadowrocketSync: results.get(slug), mainConfigSync };
}

export async function syncAfterChange(
  env: Env,
  change: Change,
): Promise<ShadowrocketSync> {
  const { results } = await cascade(env, [change]);
  return results.get(change.slug) ?? { status: "failed", code: "UNAVAILABLE" };
}

type Imported = readonly { slug: string; versionId: string }[];
export async function syncImported(
  env: Env,
  providers: Imported,
  dependencies: Imported,
) {
  // Reconcile only committed pointers, once for the whole ZIP.
  if (providers.length || dependencies.length)
    await cascade(env, [...providers, ...dependencies]);
}
