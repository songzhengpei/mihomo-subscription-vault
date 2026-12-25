import { parseAndValidateProvider } from "./validator.ts";
import type {
  DnsDiagnostics,
  Env,
  FetchMode,
  LatestVersionPointer,
  ProviderVersionMeta,
} from "../types.ts";
import {
  AirportDnsError,
  createDnsResolver,
  DnsBudget,
  effectiveMode,
  dohServers,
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
  isPolicyCurrent,
  type ProjectionSource,
  renderShadowrocket,
  shadowrocketInput,
} from "./shadowrocket-renderer.ts";
import {
  readVerifiedRaw,
  getLatest,
  readNetworkSettings,
  listSlugs,
  retainedSources,
  PublicProviderError,
  resolveProviderBundleMetadata,
} from "./storage.ts";

import {
  extractMainProjection,
  ProjectionError,
} from "./provider-projection.ts";
import {
  dnsDiagnostics,
  failedBuild,
  renderMain,
  type PinnedSource,
} from "./main-delivery.ts";

type Pinned = {
  pointer: LatestVersionPointer;
  meta: ProviderVersionMeta;
  rawText?: string;
};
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
      diagnostics?: DnsDiagnostics;
    };

function summarizeBuild(result: DerivedManifest): ShadowrocketSync {
  if (result.failed) {
    const { diagnostics } = result;
    return diagnostics
      ? {
          status: "failed",
          code: "DNS_NOT_READY",
          reason: new AirportDnsError(diagnostics.kind).message,
          diagnostics,
        }
      : { status: "failed", code: "BUILD_FAILED" };
  }
  const { exportedCount, skippedCount } = result.shadowrocket;
  return {
    status: exportedCount ? "ready" : "empty",
    exportedCount,
    skippedCount,
  };
}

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
    const { dnsMode, corrupted } = await readNetworkSettings(bucket, slug);
    if (corrupted) throw new AirportDnsError("network");
    const input = await shadowrocketInput(pointer, dnsMode);
    const result = await publishDerived(
      bucket,
      input,
      async (previous) => {
        // Managed validation may make the first DoH request. Do not run it until
        // publishDerived has captured its pre-query CAS baseline.
        try {
          if (
            options.syncManaged &&
            dnsMode !== "off" &&
            !(await options.syncManaged()) &&
            dnsMode === undefined &&
            !options.force
          ) {
            const main = await getLatest(bucket, "main", {
              includeGeneratorVersion: false,
              includeMeta: true,
            });
            // Preserve the no-lookup contract for a standalone main mirrored as
            // imm. An explicit admin refresh can still opt in for this mirror.
            if (
              main?.meta?.sourceSha256 === meta.sourceSha256 &&
              (!previous || previous.failed)
            )
              return await renderShadowrocket(bucket, meta, undefined, dnsMode);
          }
          return await renderShadowrocket(
            bucket,
            meta,
            {
              source: options.source,
              resolver: options.resolver ?? {
                async resolveA() {
                  throw new AirportDnsError("network");
                },
              },
              previous: await cachedDns(bucket, previous),
              force: options.force,
            },
            dnsMode,
          );
        } catch (error) {
          if (!(error instanceof AirportDnsError)) throw error;
          return failedBuild(
            dnsDiagnostics(error, meta, previous?.lastResolvedAt),
          );
        }
      },
      async () =>
        (await isPolicyCurrent(bucket, input)) &&
        isBaseCurrent(bucket, pointer),
    );
    return summarizeBuild(result);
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
  floor?: FetchMode;
  blocked?: boolean;
}

function endpointSet(dns: unknown) {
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

// One publication/import is one DNS job. Capture main's CAS baseline before
// resolving children, including any DNS work shared with the managed profile.
async function cascade(
  env: Env,
  changes: Change[],
  requestId?: string,
  imm?: Parameters<typeof syncImmMainConfig>[1],
) {
  const bucket = env.SUBSCRIPTION_BUCKET;
  const budget = new DnsBudget();
  const changed = new Map(changes.map((c) => [c.slug, c]));
  const resolvers = new Map<string, AirportDnsResolver>();
  async function policy(slug: string) {
    const change = changed.get(slug);
    const settings = await readNetworkSettings(bucket, slug);
    if (settings.corrupted || change?.blocked)
      throw new AirportDnsError("network");
    const mode =
      change?.floor === "relay"
        ? "relay"
        : effectiveMode(env, slug, settings.fetchMode);
    return { ...settings, mode };
  }
  async function resolverFor(slug: string) {
    const { mode } = await policy(slug);
    const key = slug + ":" + mode;
    let resolver = resolvers.get(key);
    if (!resolver) {
      resolver = createDnsResolver(env, slug, mode, budget);
      resolvers.set(key, resolver);
    }
    return resolver;
  }
  const main = changed.get("main");
  let managed: ReturnType<typeof syncImmMainConfig> | undefined;
  // The managed Clash template is specific to ImmTelecom. The SR dependency
  // policy below is independent of this legacy template.
  const syncManaged = () =>
    (managed ??= policy("imm")
      .then(async ({ dnsMode }) =>
        dnsMode === "off"
          ? undefined
          : syncImmMainConfig(env, imm, requestId, await resolverFor("imm")),
      )
      .catch(() => ({
        status: "failed" as const,
        message: "无法读取托管订阅设置，请重试",
      })));
  const results = new Map<string, ShadowrocketSync>();
  const syncChild = async (change: Change, source?: ProjectionSource) => {
    const { slug, base, versionId, force } = change;
    const done = results.get(slug);
    if (done) return done;
    let result: ShadowrocketSync;
    try {
      result = await syncShadowrocket(bucket, slug, {
        base,
        source,
        expectedVersionId: versionId,
        resolver: await resolverFor(slug),
        force,
        syncManaged: slug === "imm" ? syncManaged : undefined,
      });
    } catch (error) {
      result = syncError(error);
    }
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
    const raw =
      main?.base?.rawText ??
      new TextDecoder().decode(await readVerifiedRaw(bucket, meta));
    const plan = extractMainProjection(raw, env);
    if (!main && !plan.dependencies.some((ref) => changed.has(ref.slug)))
      return;
    if (
      meta.internalDependencies?.some(
        (d) => !plan.dependencies.some((ref) => ref.slug === d.slug),
      )
    )
      throw new ProjectionError("Missing internal dependency");
    const { dnsMode, mode } = await policy("main");
    // A copied DNS endpoint can survive removal of a provider reference.
    // Compare only normalized HTTPS endpoints, never log them.
    const inline = endpointSet(plan.dns);
    const checked = new Set<string>();
    async function protectedInline() {
      if (mode === "auto")
        for (const { slug } of plan.dependencies)
          if ((await policy(slug)).mode === "relay") return true;
      if (!inline.size) return false;
      for (const slug of await listSlugs(bucket)) {
        if (slug === "main" || (await policy(slug)).mode !== "relay") continue;
        for await (const { key, raw } of retainedSources(
          bucket,
          slug,
          checked,
        )) {
          const source = parseAndValidateProvider(
            new TextDecoder().decode(raw),
            true,
          );
          if (!source.valid) throw new AirportDnsError("network");
          for (const url of endpointSet(source.fullConfig?.dns))
            if (inline.has(url)) return true;
          checked.add(key);
        }
      }
      return false;
    }
    const checkInline =
      dnsMode === "required" && mode !== "relay" && inline.size > 0;
    // An explicit non-relay mode may not disclose a copied private endpoint.
    // Refuse conflicting choices instead of silently switching explicit exits.
    const route =
      checkInline && mode === "auto" && (await protectedInline())
        ? "relay"
        : mode;
    const resolver = createDnsResolver(env, "main", route, budget, async () => {
      if (checkInline && route !== "relay" && (await protectedInline()))
        throw new AirportDnsError("network");
    });

    const input = await shadowrocketInput(pointer, dnsMode);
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
              const slug = child.pointer.providerSlug;
              const trigger = changed.get(slug);
              if (
                trigger?.deleted ||
                (trigger?.versionId &&
                  trigger.versionId !== child.pointer.versionId)
              )
                throw new DerivedStorageError("CONFLICT");
              // A repair must use the committed child's DNS, never repeat a
              // lookup or replay an earlier task's failed or stale result.
              if (retry) return;
              const synced = await syncChild(
                {
                  slug,
                  base: child,
                  force: trigger?.force || main?.force,
                },
                source,
              );
              if (synced.status === "failed") {
                if (synced.code !== "DNS_NOT_READY" || !synced.diagnostics)
                  throw new DerivedStorageError(
                    synced.code === "RATE_LIMITED"
                      ? "RATE_LIMITED"
                      : synced.code === "CONFLICT"
                        ? "CONFLICT"
                        : "CORRUPTED",
                  );
                return synced.diagnostics;
              }
            },
            {
              resolver,
              dnsMode,
              previous: await cachedDns(bucket, winner),
              force: main?.force,
              lastResolvedAt: winner?.lastResolvedAt,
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
        return (
          (await isPolicyCurrent(bucket, input)) &&
          isBaseCurrent(bucket, pointer)
        );
      },
    );
    return result.failed && failure ? failure : summarizeBuild(result);
  }

  try {
    const summary = await rebuildMain().catch((error) => {
      if (
        error instanceof DerivedStorageError &&
        error.code === "CONFLICT" &&
        ![...results.values()].some((result) => result.status === "failed")
      )
        return rebuildMain(true);
      throw error;
    });
    if (summary) results.set("main", summary);
  } catch (e) {
    const error = syncError(e);
    if (main || error.status !== "failed" || error.code !== "NOT_FOUND")
      results.set("main", error);
  }
  // A broken or absent parent must never suppress the child's own publication.
  for (const change of changed.values()) {
    if (!change.deleted && change.slug !== "main") await syncChild(change);
  }
  if (!main?.deleted && (main || changed.has("imm"))) await syncManaged();
  return { results, mainConfigSync: await managed };
}

function cascadeSummary(results: Map<string, ShadowrocketSync>, slug: string) {
  const child = slug === "main" ? null : (results.get(slug) ?? null);
  const main = results.get("main") ?? null;
  const current = slug === "main" ? main : child;
  const outcome =
    current?.status !== "ready"
      ? "failed"
      : main && main.status !== "ready"
        ? "partial"
        : "ok";
  const failure = current?.status === "failed" ? current : main;
  return {
    outcome,
    child,
    main,
    diagnostics:
      failure?.status === "failed" ? (failure.diagnostics ?? null) : null,
  } as const;
}

export async function syncAfterPublish(
  env: Env,
  base: Pinned,
  requestId: string,
  imm?: Parameters<typeof syncImmMainConfig>[1],
  floor?: FetchMode,
) {
  const { providerSlug: slug, versionId } = base.pointer;
  const { results, mainConfigSync } = await cascade(
    env,
    [{ slug, versionId, base, floor }],
    requestId,
    imm,
  );
  return {
    shadowrocketSync: results.get(slug),
    mainConfigSync,
    ...cascadeSummary(results, slug),
  };
}

export async function syncAfterChange(env: Env, change: Change) {
  const { results, mainConfigSync } = await cascade(env, [change]);
  const current: ShadowrocketSync = results.get(change.slug) ?? {
    status: "failed",
    code: "UNAVAILABLE",
  };
  const summary = cascadeSummary(results, change.slug);
  const mainConfigFailed = mainConfigSync?.status === "failed";
  return {
    ...current,
    ...summary,
    ...(mainConfigFailed
      ? {
          mainConfigFailed: true,
          outcome:
            summary.outcome === "ok" ? ("partial" as const) : summary.outcome,
        }
      : {}),
  };
}

type Imported = readonly { slug: string; versionId: string }[];
export async function syncImported(
  env: Env,
  providers: Imported,
  dependencies: Imported,
  failedSettings: readonly string[] = [],
) {
  // Reconcile only committed pointers, once for the whole ZIP.
  if (!providers.length && !dependencies.length) return {};
  const { results, mainConfigSync } = await cascade(
    env,
    [...providers, ...dependencies].map((c) => ({
      ...c,
      blocked: failedSettings.includes(c.slug),
    })),
  );
  const failedDelivery = [...results]
    .filter(([, result]) => result.status === "failed")
    .map(([slug]) => slug);
  return {
    ...(failedDelivery.length ? { failedDelivery } : {}),
    ...(mainConfigSync?.status === "failed" ? { mainConfigFailed: true } : {}),
  };
}
