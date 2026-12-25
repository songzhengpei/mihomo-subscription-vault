import {
  expectedProviderNodeCount,
  type DnsDiagnostics,
  type DnsMode,
  type Env,
  type ProviderVersionMeta,
  type LatestVersionPointer,
  type ProviderDeliveryStatus,
} from "../types.ts";
import {
  type DependencyFingerprint,
  type DerivedBuild,
  DerivedStorageError,
  isBaseCurrent,
  readDerivedManifest,
  readDerivedDns,
  verifyDependenciesCurrent,
} from "./derived-storage.ts";
import {
  AirportDnsError,
  dnsResolutionMode,
  type ResolvedDnsRecord,
} from "./airport-dns.ts";
import { rewriteGeneralProviderHosts } from "./provider-hosts.ts";
import {
  type MainDependency,
  assertLeafProvider,
  assertProjectionSize,
  projectProvider,
  projectShadowrocket,
  sourcedProxies,
  ProjectionError,
  type extractMainProjection,
} from "./provider-projection.ts";
import {
  loadProjectionSource,
  dnsMetadata,
  type DnsTask,
  type ProjectionSource,
  prepareShadowrocket,
  shadowrocketInput,
} from "./shadowrocket-renderer.ts";
import { serializeShadowrocket } from "./shadowrocket-serializer.ts";
import {
  readStoredLatestPointer,
  getProviderSourceSettings,
  resolveProviderBundleMetadata,
} from "./storage.ts";
import { generateProviderYaml } from "./validator.ts";

export type PinnedSource = Awaited<
  ReturnType<typeof resolveProviderBundleMetadata>
>;

export function dnsDiagnostics(
  error: AirportDnsError,
  meta: ProviderVersionMeta,
  lastResolvedAt?: string,
): DnsDiagnostics {
  const { kind, totalDomains, failedDomains } = error;
  return {
    kind,
    totalDomains,
    failedDomains,
    upstreamUpdatedAt: meta.createdAt,
    lastResolvedAt,
    suspectStaleUpstream:
      !!totalDomains &&
      failedDomains === totalDomains &&
      kind !== "budget_exceeded",
  };
}

export function failedBuild(diagnostics?: DnsDiagnostics): DerivedBuild {
  return {
    failed: true,
    diagnostics,
    lastResolvedAt: diagnostics?.lastResolvedAt,
    base64: "",
    exportedCount: 0,
    skippedCount: 0,
    skippedReasons: {},
  };
}

// Reconstruct nodes from verified artifacts, never by parsing a serialized
// subscription or using main's historical expansion as an inline source.
export async function renderMain(
  env: Env,
  meta: ProviderVersionMeta,
  plan: ReturnType<typeof extractMainProjection>,
  resolve: (ref: MainDependency) => Promise<PinnedSource | undefined>,
  ensureRequired: (
    child: PinnedSource,
    source: ProjectionSource,
  ) => Promise<DnsDiagnostics | undefined>,
  task: DnsTask & { dnsMode?: DnsMode; lastResolvedAt?: string },
): Promise<DerivedBuild> {
  const bucket = env.SUBSCRIPTION_BUCKET;
  const dependencies: DependencyFingerprint[] = [];
  const inlineProvider = rewriteGeneralProviderHosts(
    plan.inline,
    plan.hosts,
  ).proxies;
  const clash = sourcedProxies("main", meta.uid, inlineProvider);
  let diagnostics: DnsDiagnostics | undefined;
  const inline = await prepareShadowrocket(
    meta,
    plan.inline,
    {
      hosts: plan.hosts,
      dns: plan.dns,
    },
    task,
    task.dnsMode,
  ).catch((error) => {
    if (!(error instanceof AirportDnsError)) throw error;
    diagnostics = dnsDiagnostics(error, meta, task.lastResolvedAt);
    return { nodes: [], records: [], skipped: {} as Record<string, number> };
  });
  const sr = sourcedProxies("main", meta.uid, inline.nodes);
  const skipped = inline.skipped;
  const dns = dnsMetadata(inline.records);
  let { expiresAt, lastResolvedAt } = dns;

  for (const ref of plan.dependencies) {
    const child = await resolve(ref);
    if (!child) return failedBuild();
    const { pointer, meta: childMeta } = child;
    const { slug, excludeFilter } = ref;
    const identity = meta.internalDependencies?.find((d) => d.slug === slug);
    if (
      childMeta.internalDependencies?.length ||
      (identity &&
        (identity.uid !== pointer.uid ||
          identity.subscriptionId !== pointer.subscriptionId))
    )
      throw new ProjectionError("Invalid dependency identity or depth");
    const dnsMode = dnsResolutionMode(
      slug,
      (await getProviderSourceSettings(bucket, slug)).dnsMode,
    );
    const dep: DependencyFingerprint = {
      slug,
      dnsMode,
      uid: pointer.uid,
      subscriptionId: pointer.subscriptionId,
      versionId: pointer.versionId,
      metaSha256: pointer.metaSha256,
      providerSha256: childMeta.artifacts.provider.sha256,
      profileSha256: childMeta.artifacts.profile.sha256,
    };
    dependencies.push(dep);
    const source = await loadProjectionSource(bucket, childMeta);
    assertLeafProvider(source.parsedRaw, env);
    const selected = sourcedProxies(
      slug,
      pointer.uid,
      source.provider,
      excludeFilter,
    );
    clash.push(...selected);
    let snapshot: ResolvedDnsRecord[] = [];
    if (dnsMode === "required") {
      const failure = await ensureRequired(child, source);
      if (failure) {
        diagnostics ??= failure;
        continue;
      }
      const manifest = await readDerivedManifest(
        bucket,
        await shadowrocketInput(pointer, dnsMode),
      );
      if (!manifest || manifest.failed)
        throw new DerivedStorageError("CONFLICT");
      if (manifest.dns) {
        const records = await readDerivedDns(bucket, manifest);
        if (!Array.isArray(records) || records.length > 24)
          throw new DerivedStorageError("CORRUPTED");
        snapshot = records;
        dep.resolutionDigest = manifest.dns.sha256;
        const expiry = manifest.shadowrocket.expiresAt;
        if (expiry !== undefined)
          expiresAt = Math.min(expiresAt ?? expiry, expiry);
        if (
          manifest.lastResolvedAt &&
          (!lastResolvedAt || manifest.lastResolvedAt > lastResolvedAt)
        )
          lastResolvedAt = manifest.lastResolvedAt;
      }
    }
    const prepared = await prepareShadowrocket(
      childMeta,
      selected.map((n) => source.original[n.sourceIndex]!),
      source.config,
      { snapshot },
      dnsMode,
    );
    sr.push(...sourcedProxies(slug, pointer.uid, prepared.nodes));
    for (const [reason, n] of Object.entries(prepared.skipped))
      skipped[reason] = (skipped[reason] ?? 0) + n;
  }
  const providerNodes = plan.dependencies.length
    ? projectProvider(clash)
    : inlineProvider;
  const yaml = generateProviderYaml(providerNodes);
  assertProjectionSize(yaml);
  const provider = { yaml, nodeCount: providerNodes.length };
  if (diagnostics)
    return { ...failedBuild(diagnostics), provider, dependencies };
  const { base64, exportedCount, skippedCount, skippedReasons } =
    serializeShadowrocket(projectShadowrocket(sr));
  assertProjectionSize(base64);
  let total = skippedCount;
  for (const [reason, n] of Object.entries(skipped)) {
    skippedReasons[reason] = (skippedReasons[reason] ?? 0) + n;
    total += n;
  }
  return {
    provider,
    dependencies,
    base64,
    exportedCount,
    skippedCount: total,
    skippedReasons,
    ...dns,
    lastResolvedAt,
    expiresAt,
  };
}

export async function readDeliveryStatus(
  bucket: R2Bucket,
  pointer: LatestVersionPointer,
  meta: ProviderVersionMeta,
  dnsMode?: DnsMode,
): Promise<ProviderDeliveryStatus | undefined> {
  try {
    const main = pointer.providerSlug === "main";
    const current = await readDerivedManifest(
      bucket,
      await shadowrocketInput(pointer, dnsMode),
    );
    if (!current) return main ? { status: "pending" } : undefined;
    if (main && current.failed) {
      for (const dep of meta.internalDependencies ?? []) {
        if (!(await readStoredLatestPointer(bucket, dep.slug)))
          return {
            status: "failed",
            code: "MISSING_DEPENDENCY",
            updatedAt: current.generatedAt,
          };
      }
    }
    if (
      main &&
      (!(await verifyDependenciesCurrent(bucket, current.dependencies, meta)) ||
        !(await isBaseCurrent(bucket, pointer)))
    )
      return { status: "failed", updatedAt: current.generatedAt };
    const { exportedCount, skippedCount, skippedReasons } =
      current.shadowrocket;
    return {
      status: current.failed ? "failed" : exportedCount ? "ready" : "empty",
      providerNodeCount: main
        ? current.provider?.nodeCount
        : expectedProviderNodeCount(meta),
      exportedCount,
      skippedCount,
      ...(skippedCount && { skippedReasons }),
      diagnostics: current.diagnostics,
      lastResolvedAt: current.lastResolvedAt,
      updatedAt: current.generatedAt,
    };
  } catch {
    return { status: "failed" };
  }
}
