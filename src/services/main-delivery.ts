import {
  expectedProviderNodeCount,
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
import { type ResolvedDnsRecord } from "./airport-dns.ts";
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
  type ProjectionSource,
  prepareShadowrocket,
  shadowrocketInput,
} from "./shadowrocket-renderer.ts";
import { serializeShadowrocket } from "./shadowrocket-serializer.ts";
import { resolveProviderBundleMetadata } from "./storage.ts";
import { generateProviderYaml } from "./validator.ts";

export type PinnedSource = Awaited<
  ReturnType<typeof resolveProviderBundleMetadata>
>;

export function failedBuild(): DerivedBuild {
  return {
    failed: true,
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
  ensureImm: (
    child: PinnedSource,
    source: ProjectionSource,
  ) => Promise<boolean>,
): Promise<DerivedBuild> {
  const bucket = env.SUBSCRIPTION_BUCKET;
  const dependencies: DependencyFingerprint[] = [];
  const clash = sourcedProxies("main", meta.uid, plan.inline);
  const inline = await prepareShadowrocket(meta, plan.inline, {
    hosts: plan.hosts,
  });
  const sr = sourcedProxies("main", meta.uid, inline.nodes);
  const skipped = inline.skipped;
  let dnsFailed = false;
  let expiresAt: number | undefined;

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
    const dep: DependencyFingerprint = {
      slug,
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
    if (slug === "imm") {
      if (!(await ensureImm(child, source))) {
        dnsFailed = true;
        continue;
      }
      const manifest = await readDerivedManifest(
        bucket,
        await shadowrocketInput(pointer),
      );
      if (!manifest) throw new DerivedStorageError("CONFLICT");
      if (manifest.dns) {
        const records = await readDerivedDns(bucket, manifest);
        if (!Array.isArray(records) || records.length > 24)
          throw new DerivedStorageError("CORRUPTED");
        snapshot = records;
        dep.resolutionDigest = manifest.dns.sha256;
        expiresAt = manifest.shadowrocket.expiresAt;
      }
    }
    const prepared = await prepareShadowrocket(
      childMeta,
      selected.map((n) => source.original[n.sourceIndex]!),
      source.config,
      { snapshot },
    );
    sr.push(...sourcedProxies(slug, pointer.uid, prepared.nodes));
    for (const [reason, n] of Object.entries(prepared.skipped))
      skipped[reason] = (skipped[reason] ?? 0) + n;
  }
  const providerNodes = plan.dependencies.length
    ? projectProvider(clash)
    : plan.inline;
  const yaml = generateProviderYaml(providerNodes);
  assertProjectionSize(yaml);
  const provider = { yaml, nodeCount: providerNodes.length };
  if (dnsFailed) return { ...failedBuild(), provider, dependencies };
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
    expiresAt,
  };
}

export async function readDeliveryStatus(
  bucket: R2Bucket,
  pointer: LatestVersionPointer,
  meta: ProviderVersionMeta,
): Promise<ProviderDeliveryStatus | undefined> {
  try {
    const main = pointer.providerSlug === "main";
    const current = await readDerivedManifest(
      bucket,
      await shadowrocketInput(pointer),
    );
    if (!current) return main ? { status: "pending" } : undefined;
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
      updatedAt: current.generatedAt,
    };
  } catch {
    return { status: "failed" };
  }
}
