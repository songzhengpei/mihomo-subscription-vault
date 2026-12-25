import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  probeAiPurity,
  type AiPurityProbeOptions,
} from "../src/probes/ai-purity";
import { probeConnectivity } from "../src/probes/connectivity";
import { probeIpMeta, fingerprintEgressIp } from "../src/probes/ip-meta";
import {
  YOUTUBE_READ_LIMIT_BYTES,
  parseYoutubeSignals,
  probeYoutube,
} from "../src/probes/youtube";

interface RecordedRequest {
  url: string;
  method: string;
  headers: IncomingHttpHeaders;
}

interface LocalServer {
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

const servers: LocalServer[] = [];

async function serve(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<LocalServer> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    requests.push({
      url: req.url ?? "/",
      method: req.method ?? "",
      headers: req.headers,
    });
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const entry: LocalServer = {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  servers.push(entry);
  return entry;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

function pathName(url: string): string {
  return new URL(url, "http://127.0.0.1").pathname;
}

describe("probeConnectivity / one request and loopback proxy transport", () => {
  it("returns PASS only for a 204 and can route the single GET through an injected HTTP proxy", async () => {
    const target = await serve((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    const proxy = await serve((req, res) => {
      const targetUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (targetUrl.hostname !== "127.0.0.1") {
        res.writeHead(421);
        res.end();
        return;
      }
      const outgoing = http.request(
        targetUrl,
        {
          method: req.method,
          headers: { ...req.headers, host: targetUrl.host },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.pipe(res);
        },
      );
      outgoing.once("error", () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(outgoing);
    });
    const proxyPort = new URL(proxy.baseUrl).port;
    const result = await probeConnectivity({
      url: `${target.baseUrl}/generate_204`,
      proxyUrl: `http://127.0.0.1:${proxyPort}`,
      timeoutMs: 1000,
    });
    expect(result.state).toBe("PASS");
    expect(result.facts).toMatchObject({ status: 204 });
    expect(result.facts?.latencyMs).toBeGreaterThanOrEqual(0);
    expect(proxy.requests).toHaveLength(1);
    expect(proxy.requests[0]?.url).toBe(`${target.baseUrl}/generate_204`);
    expect(target.requests).toHaveLength(1);
    expect(target.requests[0]?.url).toBe("/generate_204");

    const wrongStatus = await serve((_req, res) => {
      res.writeHead(200);
      res.end("not 204");
    });
    const failed = await probeConnectivity({
      url: `${wrongStatus.baseUrl}/generate_204`,
      timeoutMs: 1000,
    });
    expect(failed.state).toBe("FAIL");
  });
});

describe("probeYouTube / single streamed request", () => {
  it("sends SOCS=CAI + Accept-Language, parses RU premium-unavailable and closes before 256 KiB", async () => {
    let timer: NodeJS.Timeout | undefined;
    const prefix =
      '<html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"RU","premiumUnavailable":true});</script>';
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.write(prefix);
      timer = setInterval(() => {
        if (!res.destroyed) res.write(Buffer.alloc(64 * 1024, 0x78));
      }, 10);
      timer.unref?.();
      res.on("close", () => {
        if (timer) clearInterval(timer);
      });
    });
    try {
      const result = await probeYoutube({
        url: `${server.baseUrl}/premium`,
        timeoutMs: 1000,
      });
      expect(result.state).toBe("PASS");
      expect(result.facts).toMatchObject({
        gl: "RU",
        premiumUnavailable: true,
        truncated: false,
      });
      expect(result.facts?.ttfbMs).toBeGreaterThanOrEqual(0);
      expect(result.facts?.bytesRead).toBeLessThan(YOUTUBE_READ_LIMIT_BYTES);
      expect(result.facts?.bytesRead).toBeLessThan(prefix.length + 64 * 1024);
      expect(server.requests).toHaveLength(1);
      expect(server.requests[0]).toMatchObject({
        method: "GET",
        url: "/premium",
      });
      expect(server.requests[0]?.headers.cookie).toBe("SOCS=CAI");
      expect(server.requests[0]?.headers["accept-language"]).toBe(
        "en-US,en;q=0.9",
      );
    } finally {
      if (timer) clearInterval(timer);
    }
  });

  it("extracts IT gl and marks an explicit ads-restored marker FAIL (not UNKNOWN)", async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        '<script>window.ytcfg={"INNERTUBE_CONTEXT_GL":"IT","isPremiumUnavailable":false}</script>',
      );
    });
    const result = await probeYoutube({ url: `${server.baseUrl}/premium` });
    expect(result.state).toBe("FAIL");
    expect(result.facts).toMatchObject({
      gl: "IT",
      premiumUnavailable: false,
      status: 200,
    });
  });

  it("classifies a consent wall without signals as UNKNOWN, not as restored ads", async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        "<html><title>Before you continue to YouTube</title><body>We use cookies to deliver...</body></html>",
      );
    });
    const result = await probeYoutube({ url: `${server.baseUrl}/premium` });
    expect(result.state).toBe("UNKNOWN");
    expect(result.facts?.reason).toBe("consent-wall");
    expect(result.facts?.premiumUnavailable).toBeNull();
    expect(parseYoutubeSignals("not a youtube page")).toEqual({
      gl: null,
      premiumUnavailable: null,
    });
  });

  it("stops at the hard 256 KiB boundary and reports UNKNOWN when fields never arrive", async () => {
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.write(Buffer.alloc(YOUTUBE_READ_LIMIT_BYTES + 48 * 1024, 0x78));
      // Deliberately no end: the client must cut the stream itself.
    });
    const result = await probeYoutube({
      url: `${server.baseUrl}/premium`,
      timeoutMs: 2000,
    });
    expect(result.state).toBe("UNKNOWN");
    expect(result.facts?.truncated).toBe(true);
    expect(result.facts?.reason).toBe("truncated-before-fields");
    expect(result.facts?.bytesRead).toBeGreaterThanOrEqual(
      YOUTUBE_READ_LIMIT_BYTES,
    );
  });

  it("turns a hanging response into UNKNOWN timeout instead of a dead-node verdict", async () => {
    let timer: NodeJS.Timeout | undefined;
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.flushHeaders();
      timer = setTimeout(() => {
        if (!res.destroyed) res.end("too late");
      }, 500);
      timer.unref?.();
      res.on("close", () => {
        if (timer) clearTimeout(timer);
      });
    });
    const result = await probeYoutube({
      url: `${server.baseUrl}/premium`,
      timeoutMs: 50,
    });
    expect(result.state).toBe("UNKNOWN");
    expect(result.facts?.reason).toBe("timeout");
    expect(server.requests).toHaveLength(1);
  });
});

describe("probeIpMeta / three-level failover and privacy", () => {
  const rawIp = "198.51.100.42";
  const ipapiBody = {
    ip: rawIp,
    location: { country_code: "DE" },
    is_hosting: false,
    abuser_score: 0.123,
  };

  function endpoints(baseUrl: string) {
    return {
      ipapi: `${baseUrl}/ipapi`,
      ipinfo: `${baseUrl}/ipinfo`,
      cloudflareTrace: `${baseUrl}/trace`,
    };
  }

  it("accepts a valid primary response and never calls either backup", async () => {
    const server = await serve((req, res) => {
      if (pathName(req.url ?? "") === "/ipapi") {
        sendJson(res, 200, ipapiBody);
      } else {
        sendJson(res, 200, {});
      }
    });
    const result = await probeIpMeta({
      endpoints: endpoints(server.baseUrl),
      timeoutMs: 500,
    });
    expect(result.state).toBe("PASS");
    expect(result.facts).toMatchObject({
      country: "DE",
      hosting: false,
      abuserScore: 0.123,
      source: "ipapi.is",
      degraded: false,
      egressFingerprint: fingerprintEgressIp(rawIp),
    });
    expect(result.facts?.egressFingerprint).toHaveLength(16);
    expect(JSON.stringify(result)).not.toContain(rawIp);
    expect(server.requests.map((request) => pathName(request.url))).toEqual([
      "/ipapi",
    ]);
  });

  it("degrades to ipinfo.io on primary 429 and stops before Cloudflare trace", async () => {
    const backupIp = "203.0.113.9";
    const server = await serve((req, res) => {
      switch (pathName(req.url ?? "")) {
        case "/ipapi":
          res.writeHead(429).end("slow down");
          break;
        case "/ipinfo":
          sendJson(res, 200, { ip: backupIp, country: "FR" });
          break;
        default:
          sendJson(res, 200, {});
      }
    });
    const result = await probeIpMeta({
      endpoints: endpoints(server.baseUrl),
      timeoutMs: 500,
    });
    expect(result.state).toBe("PASS");
    expect(result.facts).toMatchObject({
      country: "FR",
      source: "ipinfo.io",
      degraded: true,
      hosting: null,
      abuserScore: null,
      egressFingerprint: fingerprintEgressIp(backupIp),
    });
    expect(server.requests.map((request) => pathName(request.url))).toEqual([
      "/ipapi",
      "/ipinfo",
    ]);
    expect(JSON.stringify(result)).not.toContain(backupIp);
  });

  it("falls through primary timeout, invalid ipinfo and succeeds on Cloudflare trace", async () => {
    const traceIp = "203.0.113.10";
    let primaryTimer: NodeJS.Timeout | undefined;
    const server = await serve((req, res) => {
      switch (pathName(req.url ?? "")) {
        case "/ipapi":
          primaryTimer = setTimeout(() => {
            if (!res.destroyed) res.end("too late");
          }, 300);
          primaryTimer.unref?.();
          res.on("close", () => {
            if (primaryTimer) clearTimeout(primaryTimer);
          });
          break;
        case "/ipinfo":
          res
            .writeHead(200, { "content-type": "application/json" })
            .end("not-json");
          break;
        default:
          res.writeHead(200, { "content-type": "text/plain" });
          res.end(`fl=1\nip=${traceIp}\nloc=NL\n`);
      }
    });
    const result = await probeIpMeta({
      endpoints: endpoints(server.baseUrl),
      timeoutMs: 40,
    });
    expect(result.state).toBe("PASS");
    expect(result.facts).toMatchObject({
      country: "NL",
      source: "cloudflare-trace",
      degraded: true,
      hosting: null,
      abuserScore: null,
      egressFingerprint: fingerprintEgressIp(traceIp),
    });
    expect(server.requests.map((request) => pathName(request.url))).toEqual([
      "/ipapi",
      "/ipinfo",
      "/trace",
    ]);
    expect(JSON.stringify(result)).not.toContain(traceIp);
  });

  it("returns UNKNOWN only after all three sources fail, still without a plaintext IP", async () => {
    const server = await serve((req, res) => {
      switch (pathName(req.url ?? "")) {
        case "/ipapi":
          sendJson(res, 429, { ip: rawIp });
          break;
        case "/ipinfo":
          res.writeHead(200, { "content-type": "application/json" }).end("{}");
          break;
        default:
          res.writeHead(502).end(`upstream echoed ${rawIp}`);
      }
    });
    const result = await probeIpMeta({
      endpoints: endpoints(server.baseUrl),
      timeoutMs: 500,
    });
    expect(result.state).toBe("UNKNOWN");
    expect(result.facts).toMatchObject({
      country: null,
      egressFingerprint: null,
      source: "unavailable",
      degraded: true,
    });
    expect(server.requests).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain(rawIp);
  });
});

describe("probeAiPurity / orthogonal serial early-stop pipeline", () => {
  interface AiServerOptions {
    country?: string;
    google?: (req: IncomingMessage, res: ServerResponse) => void;
    gemini?: (req: IncomingMessage, res: ServerResponse) => void;
    chatgpt?: (req: IncomingMessage, res: ServerResponse) => void;
  }

  async function aiServer(options: AiServerOptions = {}) {
    const server = await serve((req, res) => {
      const path = pathName(req.url ?? "");
      if (path === "/ipapi") {
        sendJson(res, 200, {
          ip: "198.51.100.88",
          location: { country_code: options.country ?? "US" },
          is_hosting: true,
          abuser_score: 0.01,
        });
      } else if (path === "/search") {
        if (options.google) options.google(req, res);
        else
          res
            .writeHead(200, { "content-type": "text/html" })
            .end("normal result");
      } else if (path === "/app") {
        if (options.gemini) options.gemini(req, res);
        else
          res.writeHead(200, { "content-type": "text/html" }).end("gemini app");
      } else if (path === "/") {
        if (options.chatgpt) options.chatgpt(req, res);
        else res.writeHead(200, { "content-type": "text/html" }).end("chatgpt");
      } else {
        res.writeHead(404).end("not found");
      }
    });
    const optionsForProbe: AiPurityProbeOptions = {
      endpoints: {
        ipMeta: {
          ipapi: `${server.baseUrl}/ipapi`,
          ipinfo: `${server.baseUrl}/ipinfo`,
          cloudflareTrace: `${server.baseUrl}/trace`,
        },
        google: `${server.baseUrl}/search?q=1&hl=en&gbv=1`,
        gemini: `${server.baseUrl}/app`,
        chatgpt: `${server.baseUrl}/`,
      },
      timeoutMs: 500,
    };
    const hit = (path: string): number =>
      server.requests.filter((request) => pathName(request.url) === path)
        .length;
    return { server, options: optionsForProbe, hit };
  }

  it("stops on Google /sorry and makes zero Gemini/ChatGPT/Claude requests", async () => {
    const env = await aiServer({
      google: (_req, res) => {
        res.writeHead(302, {
          location:
            "https://www.google.com/sorry/index?continue=https%3A%2F%2Fwww.google.com%2Fsearch",
        });
        res.end();
      },
    });
    const result = await probeAiPurity(env.options);
    expect(result.state).toBe("FAIL");
    expect(result.ipMeta.state).toBe("PASS");
    expect(result.google).toMatchObject({
      state: "FAIL",
      facts: { reason: "sorry-redirect", status: 302 },
    });
    expect(result.gemini.state).toBe("SKIPPED");
    expect(result.chatgpt.state).toBe("SKIPPED");
    expect(result.claude).toEqual({
      state: "SKIPPED",
      facts: { enabled: false, requests: 0 },
    });
    expect(env.hit("/ipapi")).toBe(1);
    expect(env.hit("/search")).toBe(1);
    expect(env.hit("/app")).toBe(0);
    expect(env.hit("/")).toBe(0);
    expect(env.server.requests).toHaveLength(2);
    const search = env.server.requests.find(
      (req) => pathName(req.url) === "/search",
    );
    expect(search?.url).toBe("/search?q=1&hl=en&gbv=1");
  });

  it("fails immediately on a blacklisted IP-meta country before Google/Gemini/ChatGPT", async () => {
    const env = await aiServer({ country: "CN" });
    const result = await probeAiPurity(env.options);
    expect(result.state).toBe("FAIL");
    expect(result.ipMeta.state).toBe("PASS");
    expect(result.facts).toMatchObject({
      reason: "ip-meta-excluded-country",
      blockedAt: "ip-meta-country",
    });
    expect(result.google.state).toBe("SKIPPED");
    expect(result.gemini.state).toBe("SKIPPED");
    expect(result.chatgpt.state).toBe("SKIPPED");
    expect(env.server.requests).toHaveLength(1);
  });

  it("stops on a Gemini country-not-supported redirect (broadcast-IP block), before ChatGPT", async () => {
    const env = await aiServer({
      gemini: (_req, res) => {
        res.writeHead(302, {
          location: "https://gemini.google.com/faq#country-not-supported",
        });
        res.end();
      },
    });
    const result = await probeAiPurity(env.options);
    expect(result.state).toBe("FAIL");
    expect(result.google.state).toBe("PASS");
    expect(result.gemini).toMatchObject({
      state: "FAIL",
      facts: { reason: "region-not-supported-redirect", status: 302 },
    });
    expect(result.chatgpt.state).toBe("SKIPPED");
    expect(env.hit("/ipapi")).toBe(1);
    expect(env.hit("/search")).toBe(1);
    expect(env.hit("/app")).toBe(1);
    expect(env.hit("/")).toBe(0);
    expect(result.claude.state).toBe("SKIPPED");
  });

  it("fails on ChatGPT cf-mitigated: challenge after the earlier steps pass", async () => {
    const env = await aiServer({
      chatgpt: (_req, res) => {
        res.writeHead(403, {
          "content-type": "text/html",
          "cf-mitigated": "challenge",
        });
        res.end("<html>challenge</html>");
      },
    });
    const result = await probeAiPurity(env.options);
    expect(result.state).toBe("FAIL");
    expect(result.ipMeta.state).toBe("PASS");
    expect(result.google.state).toBe("PASS");
    expect(result.gemini.state).toBe("PASS");
    expect(result.chatgpt).toMatchObject({
      state: "FAIL",
      facts: { reason: "cf-mitigated-challenge", status: 403 },
    });
    expect(env.hit("/")).toBe(1);
    expect(env.hit("/ipinfo")).toBe(0);
    expect(env.hit("/trace")).toBe(0);
  });

  it("passes when all enabled steps pass, and Claude stays a zero-request SKIPPED result", async () => {
    const env = await aiServer();
    const result = await probeAiPurity(env.options);
    expect(result.state).toBe("PASS");
    expect(result.ipMeta.state).toBe("PASS");
    expect(result.google.state).toBe("PASS");
    expect(result.gemini.state).toBe("PASS");
    expect(result.chatgpt.state).toBe("PASS");
    expect(result.claude).toEqual({
      state: "SKIPPED",
      facts: { enabled: false, requests: 0 },
    });
    expect(env.hit("/")).toBe(1);
  });

  it("makes no ChatGPT request when disabled while the first three steps still decide purity", async () => {
    const env = await aiServer();
    const result = await probeAiPurity({
      ...env.options,
      chatgptEnabled: false,
    });
    expect(result.state).toBe("PASS");
    expect(result.chatgpt).toMatchObject({
      state: "SKIPPED",
      facts: { reason: "chatgpt-disabled" },
    });
    expect(env.hit("/")).toBe(0);
    expect(result.claude.state).toBe("SKIPPED");
  });
});
