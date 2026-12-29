#!/usr/bin/env node
/**
 * Local UI preview + screenshot harness.
 *
 * Renders the real admin HTML (built from src/ui/admin-html.ts) with stubbed API
 * responses, then captures PNGs with headless Chrome so a UI change can be
 * reviewed visually before it is deployed. No network, no credentials, no
 * production access.
 *
 * Usage:
 *   node scripts/preview-ui.mjs                      # 1440x900 + 390x844, list tab
 *   node scripts/preview-ui.mjs --tab llm            # switch tab before capture
 *   node scripts/preview-ui.mjs --size 1920x1080     # replace the size list
 *   node scripts/preview-ui.mjs --html-only         # offline interactive mock
 *   node scripts/preview-ui.mjs --tab login         # demo/demo, no real account
 *   node scripts/preview-ui.mjs --keep               # keep preview/ after capture
 *
 * Output: preview/<size>-<tab>.png (git-ignored)
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "preview");
const buildDir = join(outDir, ".build");

const args = process.argv.slice(2);
function flagValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const tab = flagValue("--tab", "list");
const sizes = (flagValue("--size", "") || "1440x900,390x844")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);
const keep = args.includes("--keep");
const probe = args.includes("--probe");

/** Stubbed API payloads. Kept close to the shapes the routes actually return. */
function installPreview(zip, startOnLogin, appName, defaultWebDAVPath) {
  let providers = [
    {
      slug: "main",
      name: "主配置",
      latestVersion: {
        versionId: "20260911T142000Z-ab12cd34",
        sha256:
          "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678abcdef001122334455667788",
        updatedAt: "2026-09-11T14:20:00.000Z",
      },
      nodeCount: 194,
      sourceHost: "airport-a.example.com",
      sourceUrl: "https://example.com/demo",
      userAgent: "clash-verge/v2.4.5",
    },
    {
      slug: "backup",
      name: "备用线路",
      latestVersion: {
        versionId: "20260910T090000Z-cd34ef56",
        sha256:
          "b2c3d4e5f60718293a4b5c6d7e8f9012345678abcdef00112233445566778899aa",
        updatedAt: "2026-09-10T09:00:00.000Z",
      },
      nodeCount: 28,
      sourceHost: "backup-b.example.net",
      sourceUrl: "https://example.com/demo",
      userAgent: "clash.meta/1.19.20",
    },
    {
      slug: "hk",
      name: "香港专线",
      latestVersion: {
        versionId: "20260908T180000Z-ef56ab78",
        sha256:
          "c3d4e5f60718293a4b5c6d7e8f9012345678abcdef00112233445566778899aabb",
        updatedAt: "2026-09-08T18:00:00.000Z",
      },
      nodeCount: 15,
      sourceHost: "hk.example.org",
      sourceUrl: "https://example.com/demo",
      userAgent: "SlClash clash-verge Platform/android",
    },
    {
      slug: "jp",
      name: "日本节点",
      latestVersion: {
        versionId: "20260905T110000Z-1234abcd",
        sha256:
          "d4e5f60718293a4b5c6d7e8f9012345678abcdef00112233445566778899aabbcc",
        updatedAt: "2026-09-05T11:00:00.000Z",
      },
      nodeCount: 22,
      sourceHost: "jp.example.io",
      sourceUrl: "https://example.com/demo",
      userAgent: "clash-verge/v2.4.5",
    },
    {
      slug: "lab",
      name: "本地配置",
      latestVersion: {
        versionId: "20260828T200000Z-5678efgh",
        sha256:
          "e5f60718293a4b5c6d7e8f9012345678abcdef00112233445566778899aabbccdd",
        updatedAt: "2026-08-28T20:00:00.000Z",
      },
      nodeCount: 9,
      sourceHost: "lab.example.dev",
      sourceUrl: "https://example.com/demo",
      userAgent: "clash.meta/1.19.20",
    },
  ];
  providers[1].fetchMode = "relay";
  providers[2].fetchMode = "direct";
  providers[3].fetchMode = "browser";
  providers[4].sourceUrl = "";
  providers[3].dnsMode = "required";
  function failedDelivery(p) {
    return {
      status: "failed",
      updatedAt: new Date().toISOString(),
      diagnostics: {
        kind: "no_public_ipv4",
        totalDomains: 8,
        failedDomains: 8,
        upstreamUpdatedAt: p.latestVersion.updatedAt,
        lastResolvedAt: "2026-09-08T13:32:00.000Z",
        suspectStaleUpstream: true,
      },
    };
  }
  function delivery(p) {
    // Include a main snapshot whose live dependencies have since changed.
    const providerNodeCount = p.slug === "main" ? p.nodeCount + 8 : p.nodeCount;
    const skippedCount =
      p.slug === "backup" ? 3 : p.slug === "lab" ? p.nodeCount : 0;
    return {
      status: skippedCount === providerNodeCount ? "empty" : "ready",
      providerNodeCount,
      exportedCount: providerNodeCount - skippedCount,
      skippedCount,
      skippedReasons:
        p.slug === "lab"
          ? { unsupported_type: skippedCount }
          : skippedCount
            ? { unsupported_transport: 2, unsupported_tuic_v4: 1 }
            : {},
      updatedAt: new Date().toISOString(),
    };
  }
  for (const provider of providers) provider.delivery = delivery(provider);
  providers[3].delivery = failedDelivery(providers[3]);
  let keys = [
    {
      slug: "deepseek",
      name: "DeepSeek",
      provider: "",
      baseUrl: "",
      models: [],
      tags: [],
      hint: { last4: "c4f1", length: 35 },
      secretPresent: true,
      createdAt: "2026-09-11T15:00:00.000Z",
      updatedAt: "2026-09-11T15:20:00.000Z",
    },
    {
      slug: "mimo",
      name: "MIMO",
      provider: "",
      baseUrl: "",
      models: [],
      tags: [],
      hint: { last4: "9a02", length: 48 },
      secretPresent: true,
      createdAt: "2026-09-11T15:05:00.000Z",
      updatedAt: "2026-09-11T15:05:00.000Z",
    },
  ];

  const requestedTab = new URLSearchParams(location.search).get("tab");
  let signedIn = requestedTab ? requestedTab !== "login" : !startOnLogin;
  let seq = 0;
  const versions = new Map();
  const secrets = new Map(
    keys.map((k) => [k.slug, "demo-" + k.slug + "-preview-" + k.hint.last4]),
  );
  const backups = new Map();
  const downloads = new Map();
  const demoOrigin = "https://vault.example.invalid";
  let dav = {
    url: "https://dav.example.invalid/dav/",
    username: "demo",
    password: "",
    remotePath: defaultWebDAVPath,
  };
  const now = () => new Date().toISOString();
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const reply = (value, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const ok = (data) => reply({ ok: true, data });
  const fail = (message, status = 400) =>
    reply({ ok: false, error: { code: "DEMO", message } }, status);
  const safeSlug = (slug) => /^[a-z0-9-]{1,64}$/.test(slug);
  function safeUrl(value) {
    try {
      const u = new URL(value);
      return (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        /(^|\.)(example\.(com|net|org)|invalid)$/.test(u.hostname)
      );
    } catch {
      return false;
    }
  }
  function record(p, latest = p.latestVersion) {
    return {
      versionId: latest.versionId,
      createdAt: latest.updatedAt,
      sha256Prefix: latest.sha256.slice(0, 8),
      nodeCount: p.nodeCount,
      sourceHost: p.sourceHost,
      contentLength: 900 + p.nodeCount * 270,
      isCurrent: true,
    };
  }
  function newVersion(date = now()) {
    const id = (++seq).toString(16).padStart(8, "0");
    return {
      versionId: date.replace(/[-:]/g, "").split(".")[0] + "Z-" + id,
      sha256: id.repeat(8),
      updatedAt: date,
    };
  }
  function publish(p) {
    p.latestVersion = newVersion();
    const rows = versions.get(p.slug) || [];
    rows.forEach((r) => (r.isCurrent = false));
    rows.unshift(record(p));
    versions.set(p.slug, rows);
    return { slug: p.slug, ...p.latestVersion };
  }
  providers.forEach((p, i) => {
    p.latestVersion.updatedAt = new Date(
      Date.now() - [5, 15, 1600, 3030, 7720][i] * 60000,
    ).toISOString();
  });
  for (const p of providers) {
    p.sourceUrl = p.sourceUrl ? "https://" + p.slug + ".example.com/sub" : "";
    p.sourceHost = p.sourceUrl ? new URL(p.sourceUrl).hostname : "manual";
    const entries = [record(p)];
    for (let i = 1; i <= 2; i++) {
      const at = new Date(
        Date.parse(p.latestVersion.updatedAt) - 86400000 * i,
      ).toISOString();
      entries.push({
        ...record({ ...p, nodeCount: p.nodeCount - i }, newVersion(at)),
        isCurrent: false,
      });
    }
    versions.set(p.slug, entries);
  }
  function restore(snapshot) {
    providers = clone(snapshot);
    return ok({
      providers: providers.map(publish),
      settingsSaved: true,
      orderSaved: true,
    });
  }
  function pushBackup(name, date = now()) {
    backups.set(name, {
      name,
      size: 125000 + providers.length * 21248,
      lastModified: new Date(date).toLocaleString("zh-CN"),
      snapshot: clone(providers),
    });
  }
  pushBackup("android-demo.zip", "2026-09-09T07:10:00Z");
  pushBackup("windows-demo.zip", "2026-09-10T08:20:00Z");
  pushBackup("worker-backup.zip", "2026-09-11T14:20:00Z");

  function yamlText(slug, versionId, full = true) {
    return (
      "# " +
      appName +
      "演示文件，仅供预览，无实际节点\n# " +
      slug +
      " / " +
      versionId +
      "\nproxies: []\n" +
      (full ? "rules:\n  - MATCH,DIRECT\n" : "")
    );
  }
  function yamlFile(slug, version, full = true) {
    return new Response(yamlText(slug, version.versionId, full), {
      headers: {
        "Content-Type": "application/yaml;charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + slug + '-demo.yaml"',
      },
    });
  }
  async function exportZip() {
    const current = clone(providers);
    const encoder = new TextEncoder();
    const files = [
      {
        path: "DEMO.txt",
        data: encoder.encode(
          appName +
            "离线演示。仅能在生成它的预览页中模拟恢复。此文件不能导入正式环境。",
        ),
      },
    ];
    for (const p of current)
      files.push({
        path: "profiles/" + p.slug + ".yaml",
        data: encoder.encode(yamlText(p.slug, p.latestVersion.versionId)),
      });
    const name = "vault-demo-" + ++seq + ".zip";
    const blob = await new Response(
      zip.streamZip(await zip.precomputeZip(files)),
    ).blob();
    downloads.set(name, { size: blob.size, snapshot: current });
    return new Response(blob, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="' + name + '"',
      },
    });
  }
  const activities = [];
  function logUpdate(slug, started, data, done = Date.now()) {
    const id = (++seq).toString(16).padStart(16, "0");
    const mode = data?.fetchMethod || "direct";
    const elapsed = Math.max(0, done - started);
    const fetch = Math.max(0, elapsed - (data ? 50 : 0));
    const trace = {
      mode,
      attempts:
        mode === "upload"
          ? []
          : [{ method: mode, status: data ? 200 : 403, ms: fetch }],
      timings: data ? { fetch, validation: 15, publish: 35 } : { fetch },
      ...(data
        ? { format: "provider", inline: data.nodeCount, settingsSaved: true }
        : { failedAt: "fetch" }),
    };
    activities.unshift({
      id,
      trace,
      slug,
      started,
      done,
      elapsed: done - started,
      version: data?.versionId,
      state: !data
        ? "failure"
        : data.mainConfigSync?.status === "failed"
          ? "partial"
          : "success",
      nodes: data?.nodeCount,
      method: data?.fetchMethod,
      sync: data?.mainConfigSync?.status,
      isNew: data?.isNew,
      reason: data ? data.mainConfigSync?.message : "上游返回 HTTP 403",
    });
    return data
      ? reply({ ok: true, data, trace, activityId: id })
      : reply(
          {
            ok: false,
            activityId: id,
            trace,
            error: {
              code: "DEMO",
              message: "上游返回 HTTP 403，请检查授权或更换订阅地址。",
            },
          },
          400,
        );
  }
  // Show persisted results without creating live notices or contacting an upstream.
  for (const p of providers.slice().reverse()) {
    const done = Date.parse(p.latestVersion.updatedAt);
    logUpdate(
      p.slug,
      done - (p.sourceUrl ? 1620 : 280),
      {
        versionId: p.latestVersion.versionId,
        nodeCount: p.nodeCount,
        fetchMethod: p.sourceUrl ? p.fetchMode || "direct" : "upload",
        isNew: p.slug !== "jp",
        mainConfigSync:
          p.slug === "main"
            ? { status: "updated" }
            : p.slug === "backup"
              ? { status: "failed", message: "专用 DNS 验证未通过" }
              : undefined,
      },
      done,
    );
  }
  logUpdate("hk", Date.now() - 600900, null, Date.now() - 600000);
  let edgeJob = null;
  let edgeLastVerified = {
    verifiedAt: new Date(Date.now() - 18 * 3600000).toISOString(),
    mainVersion: "20261224T131500Z-ab12cd34",
    counts: { edge01: 28, edge02: 12, edge03: 16 },
    primaryCountry: "US",
  };
  let edgeReceipt = {
    runId: "20261224T131000Z-live",
    publishedVersionId: "20261224T131500Z-ab12cd34",
    acceptedAt: new Date(Date.now() - 18 * 3600000).toISOString(),
    mainConfigSyncStatus: "updated",
  };
  const edgeRuns = [
    {
      runId: "20261225T141500Z-cand",
      createdAt: new Date(Date.now() - 12 * 60000).toISOString(),
      planStatus: "ready",
      validationOk: true,
      previewOnly: false,
      baselineMainVersion: "20261224T131500Z-ab12cd34",
      mode: "probe",
      isPublished: false,
      canPublish: true,
      edges: [
        {
          edge: "edge01",
          title: "Edge 01 · 主力低倍率",
          subtitle: "主力低倍率与双入口兜底",
          effectiveNodes: 29,
          frozen: false,
          degraded: false,
          groups: [
            {
              label: "Flower 低倍率",
              nodes: [
                "香港 01 · 0.5x",
                "香港 02 · 0.5x",
                "新加坡 01 · 0.5x",
                "日本 03 · 0.5x",
                "台湾 02 · 0.5x",
              ],
            },
            {
              label: "IMM 兜底",
              nodes: ["IMM 香港 A", "IMM 日本 B", "IMM 新加坡 C"],
            },
          ],
          addedNodes: ["日本 03 · 0.5x", "台湾 02 · 0.5x"],
          removedNodes: ["日本 01 · 0.5x"],
          metaLines: ["IMM 入口覆盖：4 个"],
        },
        {
          edge: "edge02",
          title: "Edge 02 · 流媒体无广告",
          subtitle: "流媒体无广告优选",
          effectiveNodes: 12,
          frozen: false,
          degraded: false,
          groups: [
            {
              label: "无广优选",
              nodes: ["阿尔巴尼亚 01", "澳门 02", "摩尔多瓦 01"],
            },
            {
              label: "流媒体备选",
              nodes: ["缅甸 01", "俄罗斯 02"],
            },
          ],
          addedNodes: ["澳门 02"],
          removedNodes: ["澳门 01"],
          metaLines: ["TTFB 182–340 ms"],
        },
        {
          edge: "edge03",
          title: "Edge 03 · AI 与 Google 纯净",
          subtitle: "AI 与 Google 高纯净线路",
          effectiveNodes: 16,
          frozen: false,
          degraded: false,
          groups: [
            {
              label: "T1 · US 主选",
              nodes: ["美国 圣何塞 01", "美国 洛杉矶 04", "美国 西雅图 02"],
            },
            {
              label: "T2 · JP 备选",
              nodes: ["日本 东京 05", "日本 大阪 02"],
            },
          ],
          addedNodes: [],
          removedNodes: [],
          metaLines: ["主选地区：US（保持稳定）"],
        },
      ],
      alerts: [],
      probeStats: { attempted: 46, succeeded: 44, failed: 2 },
      diff: null,
      validationIssues: [],
      diagnosis: null,
    },
    {
      runId: "20261224T131000Z-live",
      createdAt: new Date(Date.now() - 18 * 3600000).toISOString(),
      planStatus: "ready",
      validationOk: true,
      previewOnly: false,
      baselineMainVersion: "20261223T110000Z-prev",
      mode: "probe",
      isPublished: true,
      canPublish: false,
      edges: [
        {
          edge: "edge01",
          title: "Edge 01 · 主力低倍率",
          subtitle: "主力低倍率与双入口兜底",
          effectiveNodes: 28,
          frozen: false,
          degraded: false,
          groups: [
            {
              label: "Flower 低倍率",
              nodes: ["香港 01 · 0.5x", "香港 02 · 0.5x", "日本 01 · 0.5x"],
            },
          ],
          addedNodes: [],
          removedNodes: [],
          metaLines: ["IMM 入口覆盖：4 个"],
        },
        {
          edge: "edge02",
          title: "Edge 02 · 流媒体无广告",
          subtitle: "流媒体无广告优选",
          effectiveNodes: 12,
          frozen: false,
          degraded: false,
          groups: [
            {
              label: "无广优选",
              nodes: ["阿尔巴尼亚 01", "澳门 01", "摩尔多瓦 01"],
            },
          ],
          addedNodes: [],
          removedNodes: [],
          metaLines: ["TTFB 195–360 ms"],
        },
        {
          edge: "edge03",
          title: "Edge 03 · AI 与 Google 纯净",
          subtitle: "AI 与 Google 高纯净线路",
          effectiveNodes: 16,
          frozen: false,
          degraded: false,
          groups: [
            {
              label: "T1 · US 主选",
              nodes: ["美国 圣何塞 01", "美国 洛杉矶 04"],
            },
          ],
          addedNodes: [],
          removedNodes: [],
          metaLines: ["主选地区：US（保持稳定）"],
        },
      ],
      alerts: [],
      probeStats: { attempted: 46, succeeded: 45, failed: 1 },
      diff: null,
      validationIssues: [],
      diagnosis: null,
    },
    {
      runId: "20261224T080500Z-blk",
      createdAt: new Date(Date.now() - 23 * 3600000).toISOString(),
      planStatus: "blocked",
      validationOk: false,
      previewOnly: false,
      baselineMainVersion: "20261223T110000Z-prev",
      mode: "probe",
      isPublished: false,
      canPublish: false,
      edges: [
        {
          edge: "edge01",
          title: "Edge 01 · 主力低倍率",
          subtitle: "主力低倍率与双入口兜底",
          effectiveNodes: 28,
          frozen: true,
          degraded: true,
          groups: [],
          addedNodes: [],
          removedNodes: [],
          metaLines: [],
        },
        {
          edge: "edge02",
          title: "Edge 02 · 流媒体无广告",
          subtitle: "流媒体无广告优选",
          effectiveNodes: 12,
          frozen: true,
          degraded: true,
          groups: [],
          addedNodes: [],
          removedNodes: [],
          metaLines: [],
        },
        {
          edge: "edge03",
          title: "Edge 03 · AI 与 Google 纯净",
          subtitle: "AI 与 Google 高纯净线路",
          effectiveNodes: 16,
          frozen: true,
          degraded: true,
          groups: [],
          addedNodes: [],
          removedNodes: [],
          metaLines: [],
        },
      ],
      alerts: [],
      probeStats: { attempted: 46, succeeded: 6, failed: 40 },
      diff: null,
      validationIssues: [
        { code: "PROBE_FAILURE_RATE", message: "探针失败率超过熔断阈值" },
      ],
      diagnosis: {
        category: "network",
        code: "PLAN_BLOCKED",
        headline: "探针大面积失败（40/46），已触发安全熔断保护",
        explanation:
          "当前网络或上游机场出现明显波动，程序已自动阻止覆盖线上 main 配置，避免产生不可用订阅。",
        nextActions: [
          "无需修改程序或底板，建议等待 5–15 分钟网络恢复后重新点击「全量检测」。",
          "若家里宽带或机场正在维护，线上旧版 main 仍可正常使用。",
        ],
        copyText:
          "[Edge Builder 脱敏诊断包]\n分类: network\n错误码: PLAN_BLOCKED\n记录: 20261224T080500Z-blk\n探针: 6/46 通过",
      },
    },
  ];
  // No real fetch fallback, including for fixed links and unrecognized requests.
  window.fetch = async function (input, options = {}) {
    const u = new URL(
      typeof input === "string" ? input : input.url || String(input),
      demoOrigin,
    );
    if (u.origin !== demoOrigin) return fail("演示模式禁止外部访问", 403);
    const path = u.pathname;
    const method = options.method || "GET";
    const body =
      typeof options.body === "string" ? JSON.parse(options.body) : {};
    if (path === "/api/auth/logout") {
      signedIn = false;
      return ok({});
    }
    if (path === "/api/auth/login") {
      if (body.username !== "demo" || body.password !== "demo")
        return fail("仅支持演示账号 demo，密码 demo。", 401);
      signedIn = true;
      return ok({ authenticated: true });
    }
    if (!signedIn) return fail("请先登录演示账号", 401);
    if (path === "/api/activity") {
      if (method === "DELETE") activities.length = 0;
      return ok(activities.slice(0, 100));
    }
    if (path === "/api/providers") return ok(providers);
    if (path === "/api/providers/order" && method === "PUT") {
      const rows = body.slugs.map((slug) =>
        providers.find((p) => p.slug === slug),
      );
      if (
        rows.includes(undefined) ||
        new Set(rows).size !== providers.length ||
        rows.length !== providers.length
      )
        return fail("排序数据不完整");
      providers = rows;
      return ok({ slugs: body.slugs });
    }
    const fixed = path.match(/^\/(config|provider)\/([^/]+)\/demo$/);
    if (fixed) {
      const p = providers.find((item) => item.slug === fixed[2]);
      return p
        ? yamlFile(p.slug, p.latestVersion, fixed[1] === "config")
        : fail("找不到订阅", 404);
    }
    if (path.startsWith("/api/providers/")) {
      const [slug, action, versionId, format] = path
        .slice("/api/providers/".length)
        .split("/")
        .map(decodeURIComponent);
      if (!safeSlug(slug)) return fail("标识只能包含小写字母、数字及连字符。");
      let p = providers.find((item) => item.slug === slug);
      const rows = versions.get(slug) || [];
      if ((action === "update" || action === "upload") && method === "POST") {
        const started = Date.now();
        const upload = action === "upload";
        const data = upload
          ? {
              dnsMode: new Headers(options.headers).get("X-Vault-Dns-Mode"),
              name: decodeURIComponent(
                new Headers(options.headers).get("X-Vault-Name"),
              ),
            }
          : body;
        if (!upload && !safeUrl(data.sourceUrl))
          return fail(
            "演示模式仅支持无参数的示例地址，如 https://example.com/demo。",
          );
        if (!upload && slug === "hk") {
          await new Promise((resolve) => setTimeout(resolve, 900));
          return logUpdate(slug, started, null);
        }
        const elapsedMs = slug === "main" ? 1600 : 650;
        await new Promise((resolve) => setTimeout(resolve, elapsedMs));
        if (!signedIn) return fail("请重新登录", 401);
        if (!p) {
          p = {
            slug,
            nodeCount: 16,
            sourceHost: "manual",
            sourceUrl: "",
            userAgent: "clash-verge/v2.4.5",
          };
          providers.push(p);
        }
        p.name = data.name;
        if (data.dnsMode) p.dnsMode = data.dnsMode;
        if (!upload)
          Object.assign(p, {
            sourceUrl: data.sourceUrl,
            sourceHost: new URL(data.sourceUrl).hostname,
            userAgent: data.userAgent,
            fetchMode: data.fetchMode || "auto",
          });
        const result = publish(p);
        p.delivery = delivery(p);
        return logUpdate(slug, started, {
          ...result,
          nodeCount: p.nodeCount,
          sourceHost: p.sourceHost,
          isNew: true,
          settingsSaved: true,
          elapsedMs,
          fetchMethod: upload
            ? "upload"
            : p.fetchMode === "auto"
              ? "direct"
              : p.fetchMode,
          mainConfigSync:
            slug === "main"
              ? { status: "updated" }
              : slug === "backup"
                ? {
                    status: "failed",
                    message: "专用 DNS 验证未通过，主配置继续沿用上一版本。",
                  }
                : undefined,
        });
      }
      if (action === "history") return ok(rows);
      if (!p) return fail("找不到订阅", 404);
      if (action === "links")
        return ok({
          shadowrocketUrl: demoOrigin + "/sr/sub/" + slug + "/demo",
          providerUrl: demoOrigin + "/provider/" + slug + "/demo",
          configUrl: demoOrigin + "/config/" + slug + "/demo",
        });
      if (action === "refresh-dns" && method === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 700));
        if (!signedIn) return fail("请重新登录", 401);
        const main = providers.find((item) => item.slug === "main");
        const failed = p.slug === "jp" && p.delivery.status === "failed";
        const partial = !!main && p.slug === "backup";
        p.delivery = failed ? failedDelivery(p) : delivery(p);
        if (main && p !== main && !failed)
          main.delivery = partial ? failedDelivery(main) : delivery(main);
        const data = {
          outcome: failed ? "failed" : partial ? "partial" : "ok",
          child: p === main ? null : p.delivery,
          main: failed ? null : (main?.delivery ?? null),
          diagnostics: failed
            ? p.delivery.diagnostics
            : partial
              ? main.delivery.diagnostics
              : null,
        };
        return failed
          ? reply(
              {
                ok: false,
                data,
                error: { code: "DNS_NOT_READY", message: "解析失败" },
              },
              503,
            )
          : ok(data);
      }
      if (!action && method === "DELETE") {
        providers = providers.filter((item) => item !== p);
        return ok({ slug });
      }
      const row = rows.find(
        (item) => item.versionId === (versionId || body.versionId),
      );
      if (!row) return fail("找不到版本", 404);
      if (action === "rollback" && method === "POST") {
        rows.forEach((item) => (item.isCurrent = item === row));
        p.nodeCount = row.nodeCount;
        p.latestVersion = {
          versionId: row.versionId,
          updatedAt: row.createdAt,
          sha256: row.sha256Prefix.repeat(8),
        };
        return ok(p.latestVersion);
      }
      if (action === "versions" && format === "yaml")
        return yamlFile(slug, row);
      if (action === "versions" && method === "DELETE") {
        if (row.isCurrent) return fail("请先切换当前版本");
        rows.splice(rows.indexOf(row), 1);
        return ok({ versionId });
      }
    }
    if (path === "/api/llm/keys" || path.startsWith("/api/llm/keys/")) {
      if (method === "GET") return ok({ keys, storeAvailable: true });
      const slug =
        method === "POST" && body.slug
          ? body.slug
          : decodeURIComponent(path.split("/")[4]);
      if (!safeSlug(slug)) return fail("标识只能包含小写字母、数字及连字符。");
      let key = keys.find((k) => k.slug === slug);
      if (path.endsWith("/reveal"))
        return key
          ? ok({ apiKey: secrets.get(slug) })
          : fail("找不到密钥", 404);
      if (method === "DELETE") {
        keys = keys.filter((k) => k !== key);
        secrets.delete(slug);
        return ok({ slug });
      }
      if (body.apiKey && !/^demo-[\w-]{1,64}$/.test(body.apiKey))
        return fail("请使用 demo- 开头的虚构密钥，例如 demo-example。");
      if (method === "POST" && key) return fail("此标识已存在。", 409);
      if (method === "PUT" && !key) return fail("找不到密钥", 404);
      if (!key) {
        key = { slug, createdAt: now(), secretPresent: true };
        keys.push(key);
      }
      if (body.apiKey) {
        secrets.set(slug, body.apiKey);
        key.hint = { last4: body.apiKey.slice(-4), length: body.apiKey.length };
      }
      Object.assign(key, { name: body.name, updatedAt: now() });
      return ok(key);
    }
    if (path === "/api/webdav/config") {
      if (method === "POST") {
        if (
          !safeUrl(body.url) ||
          body.username !== "demo" ||
          (body.password &&
            body.password !== "demo" &&
            !(body.password === "***" && body.url === dav.url))
        )
          return reply(
            { ok: false, error: "请使用示例地址及演示账号和密码 demo。" },
            400,
          );
        dav = {
          url: body.url,
          username: "demo",
          password: "",
          remotePath: body.remotePath,
        };
      }
      return ok(dav);
    }
    if (path === "/api/webdav/list")
      return reply({
        ok: true,
        files: [...backups.values()]
          .reverse()
          .map(({ name, size, lastModified }) => ({
            name,
            size,
            lastModified,
          })),
      });
    if (path === "/api/webdav/pull") {
      const backup = backups.get(body.fileName);
      return backup ? restore(backup.snapshot) : fail("找不到演示备份", 404);
    }
    if (path === "/api/webdav/push") {
      const name =
        "O-worker-backup-" + now().slice(0, 19).replace(/[-:T]/g, "") + ".zip";
      if (backups.has(name)) return fail("同名备份已存在，请稍后重新推送");
      pushBackup(name);
      return ok({});
    }
    if (path === "/api/webdav/test") return ok({ connected: true });
    if (path === "/api/unified-export") return exportZip();
    if (path === "/api/unified-import") {
      const file = options.body;
      const preview = downloads.get(
        file?.name?.replace(/ \(\d+\)\.zip$/, ".zip"),
      );
      return preview && preview.size === file.size
        ? restore(preview.snapshot)
        : fail(
            "请先导出本页的演示 ZIP，再选择该文件模拟导入。不会读取实际文件内容。",
          );
    }
    if (path === "/api/history" && method === "GET") {
      return ok({
        active: providers.map((p) => ({
          slug: p.slug,
          versions: clone(versions.get(p.slug) || []),
        })),
        removed: [],
      });
    }
    if (path === "/api/edge/status" && method === "GET") {
      return reply({
        ok: true,
        demoMode: true,
        lockStatus: edgeJob?.status === "running" ? "held" : "none",
        job: edgeJob,
        probeGuard: {
          flowerProbeEnabled: true,
          flowerCooldownHours: 24,
          lastFlowerProbeAt: null,
          flowerCooldownUntil: null,
          flowerCooldownRemainingMs: 0,
          immProbeEnabled: true,
          immMaxNodesPerRun: 20,
          immCooldownHours: 24,
          lastImmProbeAt: null,
          immCooldownUntil: null,
          immCooldownRemainingMs: 0,
          lastProbeAt: null,
          globalCooldownMinutes: 15,
          globalCooldownRemainingMs: 0,
        },
        lastVerified: edgeLastVerified,
        latestReceipt: edgeReceipt,
        runs: edgeRuns.slice(0, 3).map((r, i) => ({
          runId: r.runId,
          createdAt: r.createdAt,
          planStatus: r.planStatus,
          validationOk: r.validationOk,
          previewOnly: r.previewOnly,
          isPublished: r.isPublished,
          wasPublished: !r.isPublished && i === 2,
          issueCount: r.validationIssues.length,
        })),
        latestRun: edgeRuns[0] ? clone(edgeRuns[0]) : null,
      });
    }
    if (path === "/api/edge/jobs" && method === "POST") {
      const action = body.action || "probe";
      edgeJob = {
        id: "demo-job-" + ++seq,
        action,
        status: "running",
        startedAt: now(),
      };
      setTimeout(() => {
        if (action === "inspect") {
          edgeJob = {
            ...edgeJob,
            status: "succeeded",
            finishedAt: now(),
            inspectReport: { ok: true, command: "inspect" },
            message: "漂移巡检完成：未发现节点改名或删除。",
          };
          return;
        }
        const id = "20261225T" + String(seq).padStart(6, "0") + "Z-demo";
        const base = clone(edgeRuns[0]);
        base.runId = id;
        base.createdAt = now();
        base.mode =
          action === "reuse" || action === "sync-main" ? "reuse" : "probe";
        if (action === "sync-main") {
          edgeRuns.forEach((r) => {
            r.isPublished = false;
            r.canPublish = r.validationOk && !r.previewOnly;
          });
          base.isPublished = true;
          base.canPublish = false;
          edgeRuns.unshift(base);
          const acceptedAt = now();
          edgeReceipt = {
            runId: id,
            publishedVersionId: id,
            acceptedAt,
            mainConfigSyncStatus: "updated",
          };
          edgeJob = {
            ...edgeJob,
            status: "succeeded",
            finishedAt: acceptedAt,
            runId: id,
            publishedVersionId: id,
            acceptedAt,
            message: "主配置已更新并完成读回验收。",
          };
          return;
        }
        base.isPublished = false;
        base.canPublish = true;
        edgeRuns.unshift(base);
        edgeJob = {
          ...edgeJob,
          status: "succeeded",
          finishedAt: now(),
          runId: id,
          message:
            action === "reuse"
              ? "已拉取最新规则并完成三层校验，请审阅变更清单。"
              : "全量检测与三层校验完成，请审阅下方变更清单。",
        };
      }, 1400);
      return reply({ ok: true, job: edgeJob }, 202);
    }
    const edgeReportMatch = path.match(/^\/api\/edge\/runs\/([^/]+)\/report$/);
    if (edgeReportMatch && method === "GET") {
      const target = edgeRuns.find(
        (r) => r.runId === decodeURIComponent(edgeReportMatch[1]),
      );
      if (!target) return fail("找不到检测报告", 404);
      return reply({
        ok: true,
        runId: target.runId,
        reportMd:
          "# Edge Builder 优选报告 (" +
          target.runId +
          ")\n\n" +
          "- 状态: " +
          target.planStatus +
          " · 三层校验: " +
          (target.validationOk ? "通过" : "拦截") +
          "\n" +
          "- Edge 01: " +
          target.edges[0].effectiveNodes +
          " 节点（低倍率 + IMM 双入口兜底）\n" +
          "- Edge 02: " +
          target.edges[1].effectiveNodes +
          " 节点（YouTube 无广告优选）\n" +
          "- Edge 03: " +
          target.edges[2].effectiveNodes +
          " 节点（AI / Google 纯净线路）\n",
      });
    }
    const edgePublishMatch = path.match(
      /^\/api\/edge\/runs\/([^/]+)\/publish$/,
    );
    if (edgePublishMatch && method === "POST") {
      const target = edgeRuns.find(
        (r) => r.runId === decodeURIComponent(edgePublishMatch[1]),
      );
      if (!target || !target.canPublish)
        return fail("该记录不可发布，请先通过校验", 409);
      edgeJob = {
        id: "demo-pub-" + ++seq,
        action: "publish",
        status: "running",
        startedAt: now(),
        runId: target.runId,
      };
      setTimeout(() => {
        edgeRuns.forEach((r) => {
          r.isPublished = r.runId === target.runId;
          r.canPublish = !r.isPublished && r.validationOk && !r.previewOnly;
        });
        const acceptedAt = now();
        const publishedVersionId = "20261225T154000Z-edge" + seq;
        edgeReceipt = {
          runId: target.runId,
          publishedVersionId,
          acceptedAt,
          mainConfigSyncStatus: "updated",
        };
        edgeLastVerified = {
          verifiedAt: acceptedAt,
          mainVersion: publishedVersionId,
          counts: {
            edge01: target.edges[0].effectiveNodes,
            edge02: target.edges[1].effectiveNodes,
            edge03: target.edges[2].effectiveNodes,
          },
          primaryCountry: "US",
        };
        edgeJob = {
          ...edgeJob,
          status: "succeeded",
          finishedAt: acceptedAt,
          publishedVersionId,
          acceptedAt,
          message: "已发布到统一订阅中心并完成读回验收。",
        };
      }, 1200);
      return reply({ ok: true, job: edgeJob }, 202);
    }
    const edgeDetailMatch = path.match(/^\/api\/edge\/runs\/([^/]+)$/);
    if (edgeDetailMatch && method === "GET") {
      const target = edgeRuns.find(
        (r) => r.runId === decodeURIComponent(edgeDetailMatch[1]),
      );
      return target
        ? reply({ ok: true, run: clone(target) })
        : fail("找不到检测记录", 404);
    }
    return fail("此操作在离线演示中不可用。", 404);
  };
  document.addEventListener("DOMContentLoaded", () => {
    const byId = (id) => document.getElementById(id);
    const demo = document.createElement("p");
    demo.style.cssText =
      "color:var(--muted);font-size:12px;text-align:center;margin:24px 0";
    demo.textContent = "离线演示 · 仅使用示例数据";
    if (window === window.top) document.body.append(demo);
    const login = byId("auth-screen");
    const seed = () => {
      if (login.style.display === "none") return;
      for (const id of ["username-input", "password-input"]) {
        const field = byId(id);
        field.autocomplete = "off";
        field.value = "demo";
        field.readOnly = true;
      }
    };
    seed();
    new MutationObserver(seed).observe(login, {
      attributes: true,
      attributeFilter: ["style"],
    });
    for (const id of ["llm-add-key", "llm-api-key", "webdav-password"]) {
      byId(id)?.setAttribute("autocomplete", "off");
    }
  });
  var m = location.search.match(/tab=([a-z-]+)/);
  if (m) {
    setTimeout(function () {
      if (m[1] === "edge") {
        if (typeof openEdgeModal === "function") openEdgeModal();
        return;
      }
      var el = document.querySelector('[data-tab="' + m[1] + '"]');
      if (el) el.click();
      else if (m[1] === "history")
        document.querySelector(".history-link")?.click();
    }, 150);
  }

  // Layout probe (?probe=1): list every element wider than the viewport, so a
  // stray horizontal overflow can be identified without a devtools session.
  if (location.search.indexOf("probe=1") >= 0) {
    setTimeout(function () {
      var vw = document.documentElement.clientWidth;
      var out = [
        "viewport=" + vw,
        "docScrollWidth=" + document.documentElement.scrollWidth,
        "bodyScrollWidth=" + document.body.scrollWidth,
      ];
      var all = document.querySelectorAll("*");
      for (var i = 0; i < all.length; i++) {
        var r = all[i].getBoundingClientRect();
        if (r.right > vw + 1 || r.width > vw + 1) {
          var id = all[i].id ? "#" + all[i].id : "";
          var cls =
            all[i].className && typeof all[i].className === "string"
              ? "." + all[i].className.split(" ")[0]
              : "";
          out.push(
            all[i].tagName +
              id +
              cls +
              " w=" +
              Math.round(r.width) +
              " right=" +
              Math.round(r.right),
          );
        }
      }
      var pre = document.createElement("pre");
      pre.style.cssText =
        "position:fixed;left:0;top:0;z-index:99999;background:#fff;color:#000;font:12px/1.5 monospace;margin:0;padding:4px;max-height:100%;overflow:auto;border:1px solid #000";
      var probes = [
        ".mast",
        "h1",
        ".headline",
        ".mast nav",
        ".tab-content.active",
        "#providers-list",
        "#llm-keys-list",
        "#providers-list tbody tr",
      ];
      for (var p = 0; p < probes.length; p++) {
        var node = document.querySelector(probes[p]);
        if (!node) continue;
        var rr = node.getBoundingClientRect();
        out.push(
          probes[p] +
            " left=" +
            Math.round(rr.left) +
            " right=" +
            Math.round(rr.right) +
            " w=" +
            Math.round(rr.width) +
            " scrollW=" +
            node.scrollWidth,
        );
      }
      pre.textContent = out.slice(0, 40).join(String.fromCharCode(10));
      document.body.appendChild(pre);
    }, 900);
  }
  return signedIn;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    join(
      process.env.LOCALAPPDATA || "",
      "Google/Chrome/Application/chrome.exe",
    ),
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "No Chrome/Edge binary found. Set CHROME_PATH to one, e.g. CHROME_PATH='/path/to/chrome'.",
  );
}

async function buildHtml() {
  mkdirSync(buildDir, { recursive: true });
  const modulePath = join(buildDir, "admin-html.mjs");
  await build({
    stdin: {
      contents: `export { getAdminHtml } from "./src/ui/admin-html.ts";
                 export { appName } from "./src/ui/identity.ts";
                 export { DEFAULT_WEBDAV_REMOTE_PATH } from "./src/webdav-path.ts";`,
      resolveDir: root,
    },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: modulePath,
  });
  const { getAdminHtml, appName, DEFAULT_WEBDAV_REMOTE_PATH } = await import(
    pathToFileURL(modulePath).href
  );

  // In production the Worker chooses the initial screen from the session cookie.
  const admin = getAdminHtml(true, true).replace(
    "queueMicrotask(openWorkspace);",
    "queueMicrotask(previewSignedIn ? openWorkspace : showAuthScreen);",
  );
  // Embed the same icon for the self-contained, offline preview.
  const mark = admin.match(
    /<svg [^>]*class="brand-mark"[^>]*>[\s\S]*?<\/svg>/,
  )?.[0];
  if (!mark) throw Error("Missing brand mark");
  const html = admin.replace(
    "/favicon.svg",
    "data:image/svg+xml," + encodeURIComponent(mark),
  );
  const zip = await build({
    entryPoints: [join(root, "src/services/zip.ts")],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "previewZip",
    minify: true,
    write: false,
  });
  const fixture =
    zip.outputFiles[0].text +
    ";const previewSignedIn = (" +
    installPreview.toString() +
    ")(previewZip," +
    (tab === "login") +
    "," +
    JSON.stringify(appName) +
    "," +
    JSON.stringify(DEFAULT_WEBDAV_REMOTE_PATH) +
    ");";
  const charset = '<meta charset="UTF-8">';
  const head = html.indexOf(charset);
  if (head < 0) throw new Error("admin html has no UTF-8 declaration");
  const injected =
    html.slice(0, head + charset.length) +
    "\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'\">\n<script>\n" +
    fixture +
    "\n</script>\n" +
    html.slice(head + charset.length);

  mkdirSync(outDir, { recursive: true });
  const pagePath = join(outDir, "admin-preview.html");
  writeFileSync(pagePath, injected, "utf8");
  return pagePath;
}

function capture(chrome, pagePath, size, label) {
  const [width, height] = size.split("x").map((value) => Number(value.trim()));
  if (!width || !height) throw new Error("invalid --size entry: " + size);
  const out = join(outDir, label + ".png");
  if (existsSync(out)) rmSync(out);
  const inner =
    pathToFileURL(pagePath).href +
    "?tab=" +
    encodeURIComponent(tab) +
    (probe ? "&probe=1" : "");

  // Chrome clamps its window width to roughly 500px, so a --window-size=390
  // capture is really a 390px crop of a 500px layout — which reads as the page
  // overflowing. Phone widths are rendered inside an iframe of the exact size so
  // the layout viewport (and therefore the media queries) is genuinely narrow.
  let url = inner;
  let shotWidth = width;
  if (width < 500) {
    const frame = join(outDir, "frame-" + label + ".html");
    writeFileSync(
      frame,
      '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}iframe{border:0;display:block;width:' +
        width +
        "px;height:" +
        height +
        'px}</style><iframe src="' +
        inner +
        '"></iframe>',
      "utf8",
    );
    url = pathToFileURL(frame).href;
    shotWidth = 500;
  }

  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=" + shotWidth + "," + height,
      "--virtual-time-budget=4000",
      "--screenshot=" + out,
      url,
    ],
    { stdio: "ignore" },
  );
  if (!existsSync(out)) throw new Error("screenshot failed for " + label);
  return out;
}

const pagePath = await buildHtml();
if (args.includes("--html-only")) process.exit(0);
const chrome = findChrome();
console.log("preview page:", pagePath);
console.log("chrome:", chrome);

// Fail loudly rather than silently capturing the login form: a syntax error in
// the injected fixture leaves window.fetch untouched, the session check fails,
// and every screenshot would be of the wrong screen.
const rendered = execFileSync(
  chrome,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--virtual-time-budget=4000",
    "--dump-dom",
    pathToFileURL(pagePath).href + "?tab=" + encodeURIComponent(tab),
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (
  tab === "login"
    ? !rendered.includes('id="auth-screen" style="display: grid;')
    : !rendered.includes('data-provider-slug="main"')
) {
  throw new Error(
    "preview did not render the selected page — check the injected fixture for a syntax error",
  );
}

for (const size of sizes) {
  const label = size + "-" + tab;
  const out = capture(chrome, pagePath, size, label);
  console.log("captured:", out);
}
if (!keep) {
  rmSync(buildDir, { recursive: true, force: true });
}
