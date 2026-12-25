#!/usr/bin/env node
/**
 * Zero-leakage Cloudflare production deployment helper for GitHub Actions.
 *
 * Reads live Worker bindings (R2 bucket, existing UPSTREAM_RELAY VPC Service,
 * Custom Domains, plain-text vars) from Cloudflare API at deploy time so no
 * private IDs, bucket names, or domains ever need to live in a public repo.
 * Ensures the EDGE_CONSOLE Workers VPC Service (127.0.0.1:8789 on the existing
 * tunnel) is created/bound, optionally syncs EDGE_CONSOLE_TOKEN as a Worker
 * secret, and deploys via Wrangler using an ephemeral config file.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const token = (process.env.CLOUDFLARE_API_TOKEN ?? "").trim();
if (!token) {
  console.error("Missing CLOUDFLARE_API_TOKEN environment variable.");
  process.exit(1);
}

const workerName =
  (process.env.WORKER_NAME ?? "").trim() || "mihomo-subscription-vault";
const edgeVpcName =
  (process.env.EDGE_VPC_SERVICE_NAME ?? "").trim() || "mihomo-edge-console";
const edgePort = Number(process.env.EDGE_CONSOLE_PORT ?? "8789") || 8789;
const edgeToken = (process.env.EDGE_CONSOLE_TOKEN ?? "").trim();
const isGhActions = process.env.GITHUB_ACTIONS === "true";

function mask(value) {
  if (!isGhActions || !value || typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed.length >= 4) {
    process.stdout.write(`::add-mask::${trimmed}\n`);
  }
}

async function cfApi(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(
      `Cloudflare API ${path} returned non-JSON (HTTP ${res.status})`,
    );
  }
  if (!res.ok || payload?.success === false) {
    const firstErr = Array.isArray(payload?.errors) ? payload.errors[0] : null;
    const detail = firstErr
      ? `${firstErr.code ?? res.status}: ${firstErr.message ?? "unknown"}`
      : `HTTP ${res.status}`;
    throw new Error(
      `Cloudflare API ${init.method ?? "GET"} ${path} failed (${detail})`,
    );
  }
  return payload.result;
}

async function resolveAccountId() {
  const explicit = (process.env.CLOUDFLARE_ACCOUNT_ID ?? "").trim();
  if (explicit) {
    mask(explicit);
    return explicit;
  }
  try {
    const accounts = await cfApi("/accounts?per_page=50");
    if (Array.isArray(accounts) && accounts.length > 0 && accounts[0]?.id) {
      mask(accounts[0].id);
      return accounts[0].id;
    }
  } catch {
    // Scoped tokens without Account Settings:Read may fail or return empty here.
  }
  try {
    const zones = await cfApi("/zones?per_page=50");
    const zoneAccountId = Array.isArray(zones)
      ? zones.find((z) => z?.account?.id)?.account?.id
      : null;
    if (zoneAccountId) {
      mask(zoneAccountId);
      return zoneAccountId;
    }
  } catch {
    // Continue to memberships fallback.
  }
  try {
    const memberships = await cfApi("/memberships?per_page=50");
    const memberAccountId = Array.isArray(memberships)
      ? memberships.find((m) => m?.account?.id)?.account?.id
      : null;
    if (memberAccountId) {
      mask(memberAccountId);
      return memberAccountId;
    }
  } catch {
    // Fall through to actionable error message.
  }
  throw new Error(
    "Unable to resolve Cloudflare Account ID from /accounts, /zones, or /memberships. Add 'Account -> Account Settings: Read' to CLOUDFLARE_API_TOKEN or set GitHub Secret CLOUDFLARE_ACCOUNT_ID.",
  );
}

function runWrangler(args, extraEnv = {}, stdinText = undefined) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    input: stdinText,
    encoding: "utf8",
    stdio: [stdinText !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw new Error(
      `wrangler ${args[0] ?? ""} exited with code ${result.status}`,
    );
  }
}

async function ensureEdgeVpcService(accountId, existingVpcBindings) {
  const alreadyBound = existingVpcBindings.find(
    (b) => b.binding === "EDGE_CONSOLE" && typeof b.service_id === "string",
  );
  if (alreadyBound) {
    mask(alreadyBound.service_id);
    console.log("Reusing existing EDGE_CONSOLE VPC Service binding.");
    return alreadyBound.service_id;
  }

  let services = [];
  try {
    const listed = await cfApi(
      `/accounts/${accountId}/connectivity/directory/services?per_page=100`,
    );
    if (Array.isArray(listed)) services = listed;
  } catch (err) {
    console.warn(
      `Warning: Unable to list Workers VPC services (${err instanceof Error ? err.message : String(err)}).`,
    );
    return null;
  }

  const existing = services.find(
    (s) =>
      s &&
      (s.name === edgeVpcName ||
        (s.type === "http" &&
          s.host?.ipv4 === "127.0.0.1" &&
          Number(s.http_port) === edgePort)),
  );
  if (existing?.service_id) {
    mask(existing.service_id);
    console.log("Found existing Workers VPC service for edge-console.");
    return existing.service_id;
  }

  // Locate the home router tunnel ID from existing UPSTREAM_RELAY VPC service
  // or active Cloudflare tunnels.
  let tunnelId = null;
  const relayBinding = existingVpcBindings.find(
    (b) => b.binding === "UPSTREAM_RELAY",
  );
  if (relayBinding) {
    const relaySvc = services.find(
      (s) => s?.service_id === relayBinding.service_id,
    );
    tunnelId = relaySvc?.host?.network?.tunnel_id ?? null;
  }
  if (!tunnelId) {
    const tunnels = await cfApi(
      `/accounts/${accountId}/cfd_tunnel?is_deleted=false&per_page=50`,
    );
    if (Array.isArray(tunnels)) {
      const preferred =
        tunnels.find((t) => t?.name === "mihomo-subscription-relay") ??
        tunnels.find((t) => t?.status === "healthy") ??
        tunnels[0];
      tunnelId = preferred?.id ?? null;
    }
  }
  if (!tunnelId) {
    throw new Error(
      "Could not resolve Cloudflare Tunnel ID to create EDGE_CONSOLE VPC service.",
    );
  }
  mask(tunnelId);

  console.log(
    "Creating Workers VPC service for edge-console on 127.0.0.1:" + edgePort,
  );
  const created = await cfApi(
    `/accounts/${accountId}/connectivity/directory/services`,
    {
      method: "POST",
      body: JSON.stringify({
        name: edgeVpcName,
        type: "http",
        host: {
          ipv4: "127.0.0.1",
          network: { tunnel_id: tunnelId },
        },
        http_port: edgePort,
      }),
    },
  );
  const serviceId = created?.service_id;
  if (!serviceId) {
    throw new Error(
      "Cloudflare VPC service creation did not return service_id.",
    );
  }
  mask(serviceId);
  console.log("Created EDGE_CONSOLE Workers VPC service.");
  return serviceId;
}

async function main() {
  const accountId = await resolveAccountId();
  console.log(`Resolved Cloudflare account for Worker "${workerName}".`);

  const settings = await cfApi(
    `/accounts/${accountId}/workers/scripts/${encodeURIComponent(workerName)}/settings`,
  );
  const bindings = Array.isArray(settings?.bindings) ? settings.bindings : [];

  const r2Buckets = [];
  const vpcServices = [];
  const rateLimits = [];
  const vars = {};
  let browserBinding = null;

  for (const b of bindings) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "r2_bucket" && b.name && b.bucket_name) {
      mask(b.bucket_name);
      r2Buckets.push({ binding: b.name, bucket_name: b.bucket_name });
    } else if (b.type === "vpc_service" && b.name && b.service_id) {
      mask(b.service_id);
      vpcServices.push({ binding: b.name, service_id: b.service_id });
    } else if (b.type === "browser" && b.name) {
      browserBinding = { binding: b.name };
    } else if (b.type === "ratelimit" && b.name && b.namespace_id && b.simple) {
      rateLimits.push({
        name: b.name,
        namespace_id: String(b.namespace_id),
        simple: b.simple,
      });
    } else if (
      b.type === "plain_text" &&
      b.name &&
      typeof b.text === "string"
    ) {
      mask(b.text);
      vars[b.name] = b.text;
    }
  }

  if (r2Buckets.length === 0) {
    throw new Error(
      "Live Worker settings did not return any R2 bucket bindings; aborting to avoid misconfiguration.",
    );
  }

  // Ensure EDGE_CONSOLE VPC service exists and is bound.
  const edgeServiceId = await ensureEdgeVpcService(accountId, vpcServices);
  if (edgeServiceId && !vpcServices.some((v) => v.binding === "EDGE_CONSOLE")) {
    vpcServices.push({ binding: "EDGE_CONSOLE", service_id: edgeServiceId });
  }

  // Preserve live Custom Domains attached to this Worker.
  let routes = [];
  try {
    const domains = await cfApi(
      `/accounts/${accountId}/workers/domains?service=${encodeURIComponent(workerName)}`,
    );
    if (Array.isArray(domains)) {
      routes = domains
        .filter((d) => d?.hostname && d.service === workerName)
        .map((d) => {
          mask(d.hostname);
          return { pattern: d.hostname, custom_domain: true };
        });
    }
  } catch {
    console.warn(
      "Warning: Could not query Workers custom domains; omitting routes field.",
    );
  }

  const config = {
    name: workerName,
    main: "src/index.ts",
    compatibility_date: settings?.compatibility_date || "2026-08-27",
    compatibility_flags:
      Array.isArray(settings?.compatibility_flags) &&
      settings.compatibility_flags.length > 0
        ? settings.compatibility_flags
        : ["nodejs_compat"],
    ...(browserBinding ? { browser: browserBinding } : {}),
    r2_buckets: r2Buckets,
    ...(vpcServices.length > 0 ? { vpc_services: vpcServices } : {}),
    ...(rateLimits.length > 0 ? { ratelimits: rateLimits } : {}),
    ...(routes.length > 0 ? { routes } : {}),
    ...(Object.keys(vars).length > 0 ? { vars } : {}),
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        invocation_logs: false,
        head_sampling_rate: 1,
      },
    },
    workers_dev: false,
  };

  console.log(
    `Assembled production config: r2=${r2Buckets.length}, vpc=${vpcServices.length} (${vpcServices.map((v) => v.binding).join(",")}), routes=${routes.length}, vars=${Object.keys(vars).length}.`,
  );

  const tmpDir = join(root, ".wrangler");
  mkdirSync(tmpDir, { recursive: true });
  const tmpConfig = join(tmpDir, "deploy.production.generated.json");
  try {
    writeFileSync(tmpConfig, JSON.stringify(config, null, 2), { mode: 0o600 });
    const deployEnv = {
      CLOUDFLARE_API_TOKEN: token,
      CLOUDFLARE_ACCOUNT_ID: accountId,
    };

    if (edgeToken.length >= 6) {
      mask(edgeToken);
      console.log("Syncing EDGE_CONSOLE_TOKEN Worker secret...");
      runWrangler(
        ["secret", "put", "EDGE_CONSOLE_TOKEN", "--config", tmpConfig],
        deployEnv,
        edgeToken,
      );
    }

    console.log("Deploying Worker to Cloudflare production...");
    runWrangler(["deploy", "--config", tmpConfig], deployEnv);
    console.log("Production deployment succeeded.");
  } finally {
    rmSync(tmpConfig, { force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
