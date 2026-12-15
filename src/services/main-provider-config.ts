import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import type { YAMLMap } from "yaml";
import type { Env } from "../types.ts";
import { verifyDownloadAuth } from "../security/auth.ts";
import { getLatest, sha256Hex } from "./storage.ts";
import { readProviderHosts, rewriteProviderHosts } from "./provider-hosts.ts";

const oldFlowerHosts = [
  "11612bj3-b76c.aws-agent.biz",
  "b76c5sh0-fde6.aws-agent.biz",
  "fde63gz6-1y61.aws-agent.biz",
];

export function removeImmServerOverrides(
  provider: YAMLMap,
  hosts: YAMLMap,
  canRemove: (source: string, target: string) => boolean,
): boolean {
  const override = provider.get("override", true);
  if (!isMap(override)) return false;
  const expressions = override.get("override-expr", true);
  if (!isSeq(expressions)) return false;
  const rewritten =
    /^\(select\(\.server == "([^"\r\n]+)"\) \| \.server\) = "([^"\r\n]+)"$/;
  const removed = new Set<string>();
  expressions.items = expressions.items.filter((item) => {
    if (!isScalar(item) || typeof item.value !== "string") return true;
    const match = rewritten.exec(item.value);
    if (!match) return true;
    const [, source, target] = match;
    if (
      !source ||
      !target ||
      hosts.get(source) !== target ||
      !canRemove(source, target)
    )
      return true;
    removed.add(source);
    return false;
  });
  for (const source of removed) hosts.delete(source);
  if (removed.size && !expressions.items.length)
    override.delete("override-expr");
  return removed.size > 0;
}

function isLocalProvider(
  provider: YAMLMap,
  slug: string,
  origin: string,
  env: Env,
) {
  const value = provider.get("url");
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.origin === origin &&
      url.pathname.split("/").slice(0, -1).join("/") === "/provider/" + slug &&
      verifyDownloadAuth(url, env)
    );
  } catch {
    return false;
  }
}

interface Profile {
  bytes: ArrayBuffer;
  sha256: string;
  contentLength: number;
}

// Only remember the digest of a verified no-op. Never cache bytes or decisions
// depending on a mutable imm provider, and never skip R2 integrity checks.
let unchangedFingerprint: string | undefined;

export async function prepareMainProviderConfig(
  profile: Profile,
  env: Env,
  requestUrl: string,
): Promise<Profile> {
  const origin = new URL(env.PUBLIC_BASE_URL || requestUrl).origin;
  const fingerprint = await sha256Hex(
    JSON.stringify([profile.sha256, origin, env.DOWNLOAD_TOKEN]),
  );
  if (unchangedFingerprint === fingerprint) return profile;
  const doc = parseDocument(new TextDecoder().decode(profile.bytes));
  if (doc.errors.length) return profile;
  const hosts = doc.get("hosts", true);
  const flower = doc.getIn(["proxy-providers", "Flower"], true);
  let changed = false;
  if (
    isMap(hosts) &&
    isMap(flower) &&
    isLocalProvider(flower, "flower", origin, env)
  ) {
    for (const host of oldFlowerHosts) changed = hosts.delete(host) || changed;
  }
  const imm = doc.getIn(["proxy-providers", "ImmTelecom"], true);
  if (
    isMap(imm) &&
    isMap(hosts) &&
    isLocalProvider(imm, "imm", origin, env) &&
    isSeq(
      doc.getIn(
        ["proxy-providers", "ImmTelecom", "override", "override-expr"],
        true,
      ),
    )
  ) {
    const bucket = env.SUBSCRIPTION_BUCKET;
    const latest = await getLatest(bucket, "imm", {
      includeGeneratorVersion: false,
      includeMeta: true,
    });
    if (latest) {
      const source = await readProviderHosts(
        bucket,
        "imm",
        latest.versionId,
        latest.meta,
      );
      if (source?.hosts) {
        const { aliases } = rewriteProviderHosts(source.proxies, source.hosts);
        changed =
          removeImmServerOverrides(
            imm,
            hosts,
            (from, to) => aliases.get(from) === to,
          ) || changed;
      }
    }
  } else if (!changed) {
    unchangedFingerprint = fingerprint;
  }
  if (!changed) return profile;
  const yaml = doc.toString({ lineWidth: 0 });
  const bytes = new TextEncoder().encode(yaml);
  return {
    bytes: new Uint8Array(bytes).buffer,
    sha256: await sha256Hex(yaml),
    contentLength: bytes.byteLength,
  };
}
