import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import http, { type IncomingHttpHeaders } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  removeDirectoryWithRetry,
  sanitizeChildEnvironment,
  terminateChildProcess,
} from "../src/child-process";
import { allocateLoopbackPorts } from "../src/mihomo-runner";
import { validateOfflineConfig } from "../src/validator";

function findMihomoBinary(): string | null {
  const configured = process.env.MIHOMO_BIN?.trim();
  if (configured) {
    const candidate = resolve(configured);
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    return null;
  }
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  const names =
    process.platform === "win32" ? ["mihomo.exe", "mihomo"] : ["mihomo"];
  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue;
    const base = isAbsolute(directory) ? directory : resolve(directory);
    for (const name of names) {
      const candidate = join(base, name);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile())
          return candidate;
      } catch {
        // Ignore unreadable PATH entries and keep looking for a local binary.
      }
    }
  }
  return null;
}

const MIHOMO_BINARY = findMihomoBinary();
if (!MIHOMO_BINARY) {
  console.warn(
    "[mihomo-behavior] SKIPPED: 本机 PATH 未找到 mihomo（也不会联网下载）。设置 MIHOMO_BIN 为已安装的本地离线二进制后可启用这些回环行为测试。",
  );
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  const tasks = cleanups.splice(0).reverse();
  for (const task of tasks) {
    await task().catch(() => undefined);
  }
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function trackCleanup(task: () => Promise<void>): void {
  cleanups.push(task);
}

async function listenLoopback(server: http.Server): Promise<number> {
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("local mock server has no TCP address");
  }
  trackCleanup(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
  });
  return address.port;
}

interface LocalHttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function localHttpRequest(options: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<LocalHttpResponse> {
  return new Promise((resolveResponse, reject) => {
    const request = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        path: options.path,
        method: options.method ?? "GET",
        headers: {
          ...(options.headers ?? {}),
          ...(options.body !== undefined
            ? { "Content-Length": String(Buffer.byteLength(options.body)) }
            : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolveResponse({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.once("error", reject);
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });
}

interface ProxyInfo {
  name: string;
  type: string;
  now?: string;
  all?: string[];
  hidden?: boolean;
  icon?: string;
  alive?: boolean;
  history?: Array<{ delay: number }>;
  extra?: Record<string, unknown>;
}

interface ProxiesResponse {
  proxies: Record<string, ProxyInfo>;
}

interface TestEngine {
  controllerPort: number;
  api<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  process: ChildProcess;
  stdout(): string;
  stderr(): string;
}

function createTestEngine(
  controllerPort: number,
  secret: string,
  child: ChildProcess,
  output: { stdout: string; stderr: string },
): TestEngine {
  const api = async <T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const rawBody = body === undefined ? undefined : JSON.stringify(body);
    const response = await localHttpRequest({
      port: controllerPort,
      path,
      method,
      headers: {
        Authorization: `Bearer ${secret}`,
        ...(rawBody === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      body: rawBody,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `mihomo API ${method} ${path} returned ${response.status}: ${response.body.slice(0, 300)}`,
      );
    }
    if (response.body.trim().length === 0) return undefined as T;
    return JSON.parse(response.body) as T;
  };
  return {
    controllerPort,
    api,
    process: child,
    stdout: () => output.stdout,
    stderr: () => output.stderr,
  };
}

async function startMihomo(
  extraConfig: Record<string, unknown>,
  testTimeoutMs = 10_000,
): Promise<TestEngine> {
  const binary = MIHOMO_BINARY;
  if (!binary) throw new Error("mihomo binary is unavailable");
  const controllerPort = (await allocateLoopbackPorts(1))[0];
  if (controllerPort === undefined) throw new Error("no local controller port");
  const secret = `local-only-${randomBytes(12).toString("hex")}`;
  const config = {
    "external-controller": `127.0.0.1:${controllerPort}`,
    secret,
    "bind-address": "127.0.0.1",
    "allow-lan": false,
    ipv6: false,
    "log-level": "warning",
    mode: "rule",
    ...extraConfig,
  };
  const root = await mkdtemp(join(tmpdir(), "edge-builder-mihomo-behavior-"));
  const dataDir = join(root, "home");
  await mkdir(dataDir, { recursive: true });
  const configPath = join(root, "config.yaml");
  await writeFile(configPath, stringify(config, { lineWidth: 0 }), "utf8");
  const output = { stdout: "", stderr: "" };
  const child = spawn(binary, ["-d", dataDir, "-f", configPath], {
    cwd: root,
    env: sanitizeChildEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const append = (target: "stdout" | "stderr", chunk: Buffer): void => {
    output[target] = `${output[target]}${chunk.toString("utf8")}`.slice(
      -16_000,
    );
  };
  child.stdout?.on("data", (chunk: Buffer) => append("stdout", chunk));
  child.stderr?.on("data", (chunk: Buffer) => append("stderr", chunk));
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await terminateChildProcess(child, 2000).catch(() => undefined);
    await removeDirectoryWithRetry(root).catch(() => undefined);
  };
  trackCleanup(stop);
  const engine = createTestEngine(controllerPort, secret, child, output);
  const deadline = Date.now() + testTimeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `mihomo exited before its local API was ready (exit ${child.exitCode}). stderr tail: ${output.stderr.slice(-2000)}`,
      );
    }
    try {
      await engine.api("GET", "/version");
      return engine;
    } catch (error) {
      lastError = error;
      await sleep(80);
    }
  }
  throw new Error(
    `mihomo local API was not ready in ${testTimeoutMs}ms (${String(lastError)}). stderr tail: ${output.stderr.slice(-2000)}`,
  );
}

async function pollUntil<T>(
  label: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 15_000,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (done(last)) return last;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `${label} timed out after ${timeoutMs}ms; last=${JSON.stringify(last)?.slice(0, 1200)}; error=${String(lastError)}`,
  );
}

function encoded(name: string): string {
  return encodeURIComponent(name);
}

function apiPath(name: string): string {
  return `/proxies/${encoded(name)}`;
}

// ---------------------------------------------------------------------------
// Loopback-only mock infrastructure
// ---------------------------------------------------------------------------

interface LocalTarget {
  port: number;
  healthUrl: string;
  hits(): number;
}

async function startTarget(): Promise<LocalTarget> {
  let hits = 0;
  const server = http.createServer((request, response) => {
    if (request.url === "/204") {
      hits += 1;
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const port = await listenLoopback(server);
  return {
    port,
    healthUrl: `http://127.0.0.1:${port}/204`,
    hits: () => hits,
  };
}

interface ToggleHttpProxy {
  port: number;
  setOk(ok: boolean): void;
  requests(): number;
}

function headerObject(
  headers: IncomingHttpHeaders,
): Record<string, string | string[] | undefined> {
  return { ...headers };
}

/**
 * A plain HTTP upstream proxy for Mihomo `type: http` nodes. It forwards ONLY
 * to 127.0.0.1; non-loopback targets are rejected before any socket is opened.
 * When `ok` is false it aborts the connection (simulating an unreachable proxy
 * node — Mihomo's default `expected-status: "*"` treats any HTTP status such as
 * 502 as alive, whereas a broken/reset tunnel fails the health check).
 */
async function startToggleHttpProxy(
  initialOk: boolean,
): Promise<ToggleHttpProxy> {
  let ok = initialOk;
  let requests = 0;
  const server = http.createServer((incoming, response) => {
    requests += 1;
    if (!ok) {
      incoming.socket.destroy();
      return;
    }
    const raw = incoming.url ?? "/";
    let target: URL;
    try {
      target = raw.startsWith("http://")
        ? new URL(raw)
        : new URL(raw, `http://${incoming.headers.host ?? "127.0.0.1"}`);
    } catch {
      response.writeHead(400);
      response.end("bad request target");
      return;
    }
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") {
      response.writeHead(421, { "content-type": "text/plain" });
      response.end("this mock upstream only forwards to local loopback");
      return;
    }
    const headers = headerObject(incoming.headers);
    delete headers["proxy-connection"];
    delete headers.connection;
    headers.host = target.host;
    const upstream = http.request(
      target,
      { method: incoming.method ?? "GET", headers },
      (upstreamResponse) => {
        response.writeHead(
          upstreamResponse.statusCode ?? 502,
          upstreamResponse.headers,
        );
        upstreamResponse.pipe(response);
      },
    );
    upstream.once("error", () => {
      if (!response.headersSent) response.writeHead(502);
      response.end("mock upstream forward failed");
    });
    incoming.pipe(upstream);
  });
  // Mihomo `type: http` proxies issue HTTP CONNECT tunnels even for plain http://
  // health-check URLs. Strictly restrict CONNECT targets to 127.0.0.1.
  server.on("connect", (incoming, clientSocket, head) => {
    requests += 1;
    if (!ok) {
      clientSocket.destroy();
      return;
    }
    const authority = incoming.url ?? "";
    const match = /^127\.0\.0\.1:(\d+)$/.exec(authority);
    const targetPort = match ? Number(match[1]) : NaN;
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      clientSocket.end(
        "HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n",
      );
      return;
    }
    const upstream = net.connect(targetPort, "127.0.0.1", () => {
      clientSocket.write(
        "HTTP/1.1 200 Connection Established\r\nConnection: keep-alive\r\n\r\n",
      );
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.once("error", () => clientSocket.destroy());
    clientSocket.once("error", () => upstream.destroy());
  });
  const port = await listenLoopback(server);
  return {
    port,
    setOk: (value: boolean) => {
      ok = value;
    },
    requests: () => requests,
  };
}

async function startProviderServer(yaml: string): Promise<string> {
  const server = http.createServer((request, response) => {
    if (request.url !== "/pool.yaml") {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/yaml; charset=utf-8" });
    response.end(yaml);
  });
  const port = await listenLoopback(server);
  return `http://127.0.0.1:${port}/pool.yaml`;
}

function httpProxyNode(
  name: string,
  port: number,
): { name: string; type: "http"; server: string; port: number } {
  return { name, type: "http", server: "127.0.0.1", port };
}

async function runTestMode(configYaml: string): Promise<{
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}> {
  const binary = MIHOMO_BINARY;
  if (!binary) throw new Error("mihomo binary is unavailable");
  const tempDir = await mkdtemp(
    join(tmpdir(), "edge-builder-mihomo-testmode-"),
  );
  trackCleanup(() => removeDirectoryWithRetry(tempDir));
  const configPath = join(tempDir, "config.yaml");
  await writeFile(configPath, configYaml, "utf8");
  const child = spawn(binary, ["-t", "-d", tempDir, "-f", configPath], {
    cwd: tempDir,
    env: sanitizeChildEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output = `${output}${chunk.toString("utf8")}`.slice(-16_000);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output = `${output}${chunk.toString("utf8")}`.slice(-16_000);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void terminateChildProcess(child, 1200);
  }, 15_000);
  timer.unref?.();
  const [code] = (await once(child, "exit")) as [
    number | null,
    NodeJS.Signals | null,
  ];
  clearTimeout(timer);
  return { exitCode: code, timedOut, output };
}

// ---------------------------------------------------------------------------
// Behavior tests (all actual requests stay on 127.0.0.1)
// ---------------------------------------------------------------------------

describe.skipIf(MIHOMO_BINARY === null)(
  "mihomo-behavior / real local binary, loopback-only mocks",
  () => {
    it("① reports hidden nested fallback groups in /proxies and allows manual selection", async () => {
      const target = await startTarget();
      const upstream = await startToggleHttpProxy(true);
      const leaf = "E01 · Flower 0.2x";
      const auto = "⚡ E01 · 自动主力";
      const outer = "Edge 01";
      const engine = await startMihomo({
        proxies: [httpProxyNode("mock-a", upstream.port)],
        "proxy-groups": [
          {
            name: leaf,
            type: "fallback",
            hidden: true,
            proxies: ["mock-a"],
            url: target.healthUrl,
            interval: 3600,
            timeout: 1000,
            lazy: false,
          },
          {
            name: auto,
            type: "fallback",
            hidden: true,
            proxies: [leaf],
            url: target.healthUrl,
            interval: 3600,
            timeout: 1000,
            lazy: false,
          },
          {
            name: outer,
            type: "select",
            proxies: [auto, "DIRECT"],
            icon: "https://icons.example.invalid/edge01.png",
          },
        ],
        rules: [`MATCH,${outer}`],
      });
      const snapshot = await pollUntil(
        "hidden groups in GET /proxies",
        () => engine.api<ProxiesResponse>("GET", "/proxies"),
        (value) =>
          value.proxies[auto] !== undefined &&
          value.proxies[leaf] !== undefined &&
          value.proxies[outer] !== undefined,
        10_000,
      );
      expect(snapshot.proxies[auto]?.hidden).toBe(true);
      expect(snapshot.proxies[leaf]?.hidden).toBe(true);
      expect(snapshot.proxies[outer]?.hidden ?? false).toBe(false);
      expect(snapshot.proxies[outer]?.type.toLowerCase()).toBe("selector");
      expect(snapshot.proxies[outer]?.all).toEqual([auto, "DIRECT"]);
      expect(snapshot.proxies[auto]?.all).toEqual([leaf]);
      expect(snapshot.proxies[auto]?.now).toBe(leaf);
      expect(snapshot.proxies[outer]?.icon).toBe(
        "https://icons.example.invalid/edge01.png",
      );
      // Hidden means "hide in GUIs only": the API still exposes the group and
      // a PUT can select it through its parent selector.
      const hiddenLookup = await engine.api<ProxyInfo>("GET", apiPath(auto));
      expect(hiddenLookup.name).toBe(auto);
      expect(hiddenLookup.hidden).toBe(true);
      await engine.api("PUT", apiPath(outer), { name: "DIRECT" });
      await pollUntil(
        "manual switch to DIRECT",
        () => engine.api<ProxyInfo>("GET", apiPath(outer)),
        (value) => value.now === "DIRECT",
        5000,
      );
      await engine.api("PUT", apiPath(outer), { name: auto });
      await pollUntil(
        "manual switch back to hidden automatic group",
        () => engine.api<ProxyInfo>("GET", apiPath(outer)),
        (value) => value.now === auto,
        5000,
      );
      expect(await engine.api<ProxyInfo>("GET", apiPath(leaf))).toMatchObject({
        name: leaf,
        hidden: true,
      });
    }, 25_000);

    it("② keeps the provider's original node order within one filter layer", async () => {
      const target = await startTarget();
      const upstream = await startToggleHttpProxy(true);
      const orderedNames = ["zeta-node", "alpha-node", "middle-node"];
      const providerYaml = stringify(
        {
          proxies: [
            httpProxyNode("zeta-node", upstream.port),
            httpProxyNode("excluded-node", upstream.port),
            httpProxyNode("alpha-node", upstream.port),
            httpProxyNode("middle-node", upstream.port),
          ],
        },
        { lineWidth: 0 },
      );
      const providerUrl = await startProviderServer(providerYaml);
      const engine = await startMihomo({
        "proxy-providers": {
          LocalPool: {
            type: "http",
            url: providerUrl,
            path: "./providers/local-pool.yaml",
            interval: 3600,
            "health-check": {
              enable: false,
              url: target.healthUrl,
              interval: 3600,
            },
          },
        },
        "proxy-groups": [
          {
            name: "Ordered",
            type: "select",
            use: ["LocalPool"],
            filter: "^(?:zeta-node|alpha-node|middle-node)$",
          },
        ],
        rules: ["MATCH,Ordered"],
      });
      const info = await pollUntil(
        "provider-loaded ordered group",
        () => engine.api<ProxyInfo>("GET", apiPath("Ordered")),
        (value) => value.all?.length === orderedNames.length,
        10_000,
      );
      expect(info.all).toEqual(orderedNames);
      expect(new Set(info.all)).toEqual(new Set(orderedNames));
      expect(info.all).not.toContain("excluded-node");
      const providers = await engine.api<{
        providers: Record<string, { proxies?: Array<{ name: string }> }>;
      }>("GET", "/providers/proxies");
      const providerNodeNames =
        providers.providers["LocalPool"]?.proxies?.map((p) => p.name) ?? [];
      expect(providerNodeNames).toEqual([
        "zeta-node",
        "excluded-node",
        "alpha-node",
        "middle-node",
      ]);
    }, 25_000);

    it("②b reorders provider nodes according to backtick-separated filter segments", async () => {
      const target = await startTarget();
      const upstream = await startToggleHttpProxy(true);
      const providerYaml = stringify(
        {
          proxies: [
            httpProxyNode("jp-low", upstream.port),
            httpProxyNode("us-low", upstream.port),
          ],
        },
        { lineWidth: 0 },
      );
      const providerUrl = await startProviderServer(providerYaml);
      const engine = await startMihomo({
        "proxy-providers": {
          LocalPool: {
            type: "http",
            url: providerUrl,
            path: "./providers/local-pool-ordered.yaml",
            interval: 3600,
            "health-check": {
              enable: false,
              url: target.healthUrl,
              interval: 3600,
            },
          },
        },
        "proxy-groups": [
          {
            name: "E01 · 美日",
            type: "fallback",
            use: ["LocalPool"],
            filter: "^us-low$`^jp-low$",
            url: target.healthUrl,
            interval: 3600,
            timeout: 1000,
            lazy: false,
          },
        ],
        rules: ["MATCH,E01 · 美日"],
      });
      const info = await pollUntil(
        "backtick-ordered fallback group",
        () => engine.api<ProxyInfo>("GET", apiPath("E01 · 美日")),
        (value) => value.all?.length === 2,
        10_000,
      );
      expect(info.all).toEqual(["us-low", "jp-low"]);
    }, 25_000);

    it("③ fails over from an all-dead first layer to the second, then switches back on recovery", async () => {
      const target = await startTarget();
      const flaky = await startToggleHttpProxy(false);
      const stable = await startToggleHttpProxy(true);
      const firstLayer = "E03 · T1 · 第一层";
      const secondLayer = "E03 · T1 · 第二层";
      const auto = "⚡ E03 · 自动AI";
      const group = (
        name: string,
        proxies: string[],
      ): Record<string, unknown> => ({
        name,
        type: "fallback",
        proxies,
        url: target.healthUrl,
        interval: 1,
        timeout: 1000,
        lazy: false,
      });
      const engine = await startMihomo({
        proxies: [
          httpProxyNode("A1", flaky.port),
          httpProxyNode("A2", flaky.port),
          httpProxyNode("B1", stable.port),
        ],
        "proxy-groups": [
          group(firstLayer, ["A1", "A2"]),
          group(secondLayer, ["B1"]),
          group(auto, [firstLayer, secondLayer]),
          {
            name: "Edge 03",
            type: "select",
            proxies: [auto, firstLayer, secondLayer],
          },
        ],
        rules: ["MATCH,Edge 03"],
      });

      await pollUntil(
        "first failover to second layer",
        () => engine.api<ProxyInfo>("GET", apiPath(auto)),
        (value) => value.now === secondLayer,
        20_000,
      );
      expect(engine.process.exitCode).toBeNull();

      flaky.setOk(true);
      await pollUntil(
        "recovery switches back to first layer",
        () => engine.api<ProxyInfo>("GET", apiPath(auto)),
        (value) => value.now === firstLayer,
        20_000,
      );
      const first = await pollUntil(
        "recovered first layer selects A1",
        () => engine.api<ProxyInfo>("GET", apiPath(firstLayer)),
        (value) => value.now === "A1",
        10_000,
      );
      expect(first.now).toBe("A1");
      expect(target.hits()).toBeGreaterThan(0);
      // Both failover and recovery were driven by Mihomo's own health checks.
      expect(flaky.requests()).toBeGreaterThan(0);
      expect(stable.requests()).toBeGreaterThan(0);
    }, 50_000);

    it("④ mihomo -t accepts a valid local config and rejects a dangling group reference", async () => {
      const validObject = {
        mode: "rule",
        "log-level": "warning",
        proxies: [httpProxyNode("valid-node", 1)],
        "proxy-groups": [
          {
            name: "valid-select",
            type: "select",
            proxies: ["valid-node", "DIRECT"],
          },
        ],
        rules: ["MATCH,valid-select"],
      };
      const validYaml = stringify(validObject, { lineWidth: 0 });
      const result = await validateOfflineConfig({
        mainYaml: validYaml,
        providerSnapshots: {},
        mihomoBinary: MIHOMO_BINARY ?? undefined,
        timeoutMs: 15_000,
      });
      expect(
        result.ok,
        `validator issues: ${JSON.stringify(result.issues)} stderr=${result.core?.stderr ?? ""}`,
      ).toBe(true);
      expect(result.core).toMatchObject({
        ran: true,
        ok: true,
        exitCode: 0,
        timedOut: false,
      });
      expect(
        `${result.core?.stdout ?? ""}${result.core?.stderr ?? ""}`,
      ).toMatch(/test.*success|successful/i);

      const invalidYaml = stringify(
        {
          ...validObject,
          "proxy-groups": [
            {
              name: "invalid-select",
              type: "select",
              proxies: ["node-that-does-not-exist"],
            },
          ],
          rules: ["MATCH,invalid-select"],
        },
        { lineWidth: 0 },
      );
      const invalid = await runTestMode(invalidYaml);
      expect(invalid.timedOut).toBe(false);
      expect(invalid.exitCode).not.toBe(0);
      expect(invalid.exitCode).not.toBeNull();
      expect(invalid.output.length).toBeGreaterThan(0);
    }, 30_000);
  },
);
