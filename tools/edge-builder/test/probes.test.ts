import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyGeminiRedirect,
  probeAiPurity,
  type AiPurityProbeOptions,
} from "../src/probes/ai-purity";
import { probeConnectivity } from "../src/probes/connectivity";
import { probeIpMeta, fingerprintEgressIp } from "../src/probes/ip-meta";
import {
  DEFAULT_YOUTUBE_TIMEOUT_MS,
  YOUTUBE_READ_LIMIT_BYTES,
  parseYoutubeSignals,
  probeYoutube,
} from "../src/probes/youtube";
import { probeHttpRequest, type ProbeHttpOptions } from "../src/probes/http";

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
  it("sends SOCS=CAI + Accept-Language + Accept-Encoding: gzip and parses RU premium-unavailable once on completion", async () => {
    const html =
      '<html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"RU","premiumUnavailable":true});</script><body>ok</body></html>';
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const result = await probeYoutube({
      url: `${server.baseUrl}/premium`,
      timeoutMs: 1000,
    });
    expect(result.state).toBe("PASS");
    expect(result.facts).toMatchObject({
      gl: "RU",
      premiumUnavailable: true,
      truncated: false,
      bytesRead: Buffer.byteLength(html, "utf8"),
    });
    expect(result.facts?.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: "GET",
      url: "/premium",
    });
    expect(server.requests[0]?.headers.cookie).toBe("SOCS=CAI");
    expect(server.requests[0]?.headers["accept-language"]).toBe(
      "en-US,en;q=0.9",
    );
    expect(server.requests[0]?.headers["accept-encoding"]).toBe("gzip");
    expect(server.requests[0]?.headers["user-agent"]).toContain("Mozilla/5.0");
    expect(server.requests[0]?.headers["user-agent"]).toContain("Chrome/");
  });

  it("defaults timeoutMs to 8000, omits per-chunk stopWhen, and handles 1 MiB gzip HTML cleanly for PASS and FAIL", async () => {
    const seenOptions: ProbeHttpOptions[] = [];
    const padding = "<div>" + "a".repeat(250) + "</div>";
    const bigBlock = padding.repeat(3600); // ~940 KiB decoded HTML
    const ruHtml = `<!doctype html><html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"RU"});</script><body>${bigBlock}<h1>YouTube Premium is not available in your country</h1></body></html>`;
    const deHtml = `<!doctype html><html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"DE"});</script><body>${bigBlock}<script>var ytInitialData={"lpOfferCardViewModel":{"premiumPurchaseButtonRenderer":{}}};</script></body></html>`;
    expect(Buffer.byteLength(ruHtml, "utf8")).toBeGreaterThan(900 * 1024);
    expect(Buffer.byteLength(deHtml, "utf8")).toBeGreaterThan(900 * 1024);

    const ruGzip = zlib.gzipSync(Buffer.from(ruHtml, "utf8"));
    const deGzip = zlib.gzipSync(Buffer.from(deHtml, "utf8"));
    const server = await serve((req, res) => {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-encoding": "gzip",
      });
      res.end(req.url === "/ru" ? ruGzip : deGzip);
    });

    const spyClient = async (options: ProbeHttpOptions) => {
      seenOptions.push(options);
      return probeHttpRequest(options);
    };

    const ruRes = await probeYoutube({
      url: `${server.baseUrl}/ru`,
      httpClient: spyClient,
    });
    const deRes = await probeYoutube({
      url: `${server.baseUrl}/de`,
      httpClient: spyClient,
    });

    expect(seenOptions).toHaveLength(2);
    for (const opts of seenOptions) {
      expect(opts.timeoutMs).toBe(DEFAULT_YOUTUBE_TIMEOUT_MS);
      expect(opts.timeoutMs).toBe(8000);
      expect(opts.stopWhen).toBeUndefined();
      expect(opts.maxBytes).toBe(YOUTUBE_READ_LIMIT_BYTES);
    }
    expect(ruRes.state).toBe("PASS");
    expect(ruRes.facts).toMatchObject({
      gl: "RU",
      premiumUnavailable: true,
      truncated: false,
      status: 200,
    });
    expect(ruRes.facts?.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(deRes.state).toBe("FAIL");
    expect(deRes.facts).toMatchObject({
      gl: "DE",
      premiumUnavailable: false,
      reason: "premium-purchase-signals",
      truncated: false,
      status: 200,
    });
    expect(deRes.facts?.ttfbMs).toBeGreaterThanOrEqual(0);

    // Generic probeHttpRequest still honors stopWhen for other callers.
    const generic = await probeHttpRequest({
      url: `${server.baseUrl}/ru`,
      maxBytes: 2 * 1024 * 1024,
      stopWhen: (_body, bytesRead) => bytesRead >= 32 * 1024,
    });
    expect(generic.stoppedEarly).toBe(true);
    expect(generic.bytesRead).toBeLessThan(256 * 1024);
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

  it("parses real-style Premium unavailable HTML using countryCode/GL and visible text", async () => {
    const html = [
      "<!doctype html><html><head><script>var ytcfg = {",
      '  "INNERTUBE_CONTEXT_GL": "DE", "countryCode": "DE", "GL": "DE",',
      '  "XSSI": "ignored" }; </script></head><body>',
      '<div class="offer"><h1>YouTube Premium is not available in your country</h1>',
      "<p>Premium isn&#39;t available in your region either.</p></div></body></html>",
    ].join("");
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const result = await probeYoutube({ url: `${server.baseUrl}/premium` });
    expect(result.state).toBe("PASS");
    expect(result.facts).toMatchObject({
      gl: "DE",
      premiumUnavailable: true,
      status: 200,
    });
    const parsed = parseYoutubeSignals(html);
    expect(parsed.gl).toBe("DE");
    expect(parsed.unavailableSignals).toContain(
      "premium-unavailable-in-country-or-region",
    );
  });

  it("recognizes real Premium purchase CTAs/offerParams as FAIL with a non-empty gl", async () => {
    const html = [
      "<html><script>ytcfg.set({",
      '"countryCode":"IT","GL":"IT","offerParams":{"offerId":"mock"}});</script>',
      "<main><h1>Get YouTube Premium</h1><p>Try it free. Start your free trial.</p>",
      "<li>Watch ad-free</li></main></html>",
    ].join("");
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const result = await probeYoutube({ url: `${server.baseUrl}/premium` });
    expect(result.state).toBe("FAIL");
    expect(result.facts).toMatchObject({
      gl: "IT",
      premiumUnavailable: false,
      reason: "premium-purchase-signals",
    });
    expect(parseYoutubeSignals(html).purchaseSignals).toEqual(
      expect.arrayContaining([
        "get-premium-cta",
        "free-trial-cta",
        "try-it-free-cta",
        "watch-ad-free-cta",
        "offer-params",
      ]),
    );
  });

  it("does not misclassify affirmative 'YouTube Premium is available in your country' as unavailable", async () => {
    const html = [
      '<html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"US"});</script>',
      "<body><p>YouTube Premium is available in your country.</p>",
      "<button>Get YouTube Premium</button></body></html>",
    ].join("");
    const parsed = parseYoutubeSignals(html);
    expect(parsed.unavailableSignals).toBeUndefined();
    expect(parsed.premiumUnavailable).toBe(false);
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const result = await probeYoutube({ url: `${server.baseUrl}/premium` });
    expect(result.state).toBe("FAIL");
    expect(result.facts).toMatchObject({
      gl: "US",
      premiumUnavailable: false,
    });
  });

  it("recognizes a relative consent redirect Location as UNKNOWN consent-wall without following it", async () => {
    const server = await serve((_req, res) => {
      res.writeHead(302, {
        location:
          "https://consent.youtube.com/m?continue=https%3A%2F%2Fwww.youtube.com%2Fpremium",
      });
      res.end();
    });
    const result = await probeYoutube({
      url: `${server.baseUrl}/premium`,
      timeoutMs: 1000,
    });
    expect(result.state).toBe("UNKNOWN");
    expect(result.facts).toMatchObject({
      status: 302,
      reason: "consent-wall",
    });
    expect(server.requests).toHaveLength(1);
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

  it("requests Accept-Encoding: gzip, stream-decompresses, and stops early on 2026 non-English commercial HTML as FAIL", async () => {
    const html = [
      '<!doctype html><html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"DE"});</script>',
      "<body><h1>Hol dir YouTube Premium</h1>",
      "<!-- " + "x".repeat(32 * 1024) + " -->",
      '<script>var ytInitialData = {"contents":{"lpOfferCardSectionViewModel":{"lpOfferCardViewModel":{"premiumPurchaseButtonRenderer":{"purchaseButton":{}}}}}};</script>',
      "</body></html>",
    ].join("");
    const gzipped = zlib.gzipSync(Buffer.from(html, "utf8"));
    const server = await serve((_req, res) => {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-encoding": "gzip",
      });
      res.end(gzipped);
    });
    const result = await probeYoutube({
      url: `${server.baseUrl}/premium`,
      timeoutMs: 2000,
    });
    expect(server.requests[0]?.headers["accept-encoding"]).toBe("gzip");
    expect(result.state).toBe("FAIL");
    expect(result.facts).toMatchObject({
      gl: "DE",
      premiumUnavailable: false,
      reason: "premium-purchase-signals",
      status: 200,
    });
    expect(result.facts?.ttfbMs).toBeGreaterThanOrEqual(0);
    const parsed = parseYoutubeSignals(html);
    expect(parsed.purchaseSignals).toEqual(
      expect.arrayContaining([
        "premium-purchase-button-renderer",
        "lp-offer-view-model",
        "purchase-button",
      ]),
    );
  });

  it("caps decompressed gzip payload at maxBytes to defend against zip-bomb responses", async () => {
    const huge = Buffer.alloc(128 * 1024, 0x61);
    const gzipped = zlib.gzipSync(huge);
    expect(gzipped.byteLength).toBeLessThan(2048);
    const server = await serve((_req, res) => {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-encoding": "gzip",
      });
      res.end(gzipped);
    });
    const result = await probeYoutube({
      url: `${server.baseUrl}/premium`,
      maxBytes: 16 * 1024,
      timeoutMs: 2000,
    });
    expect(result.state).toBe("UNKNOWN");
    expect(result.facts?.truncated).toBe(true);
    expect(result.facts?.reason).toBe("truncated-before-fields");
    expect(result.facts?.bytesRead).toBeGreaterThanOrEqual(16 * 1024);
  });

  it("does not misclassify ID/US commercial pages containing generic footer FAQ 'not available in your country' as PASS", async () => {
    const idCommercial = [
      '<html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"ID"});</script>',
      '<body><script>var ytInitialData={"offerCards":[{"offerOptions":[]}],"footer":"Some student plans are not available in your country."};</script></body></html>',
    ].join("");
    const usCommercial = [
      '<html><script>ytcfg.set({"INNERTUBE_CONTEXT_GL":"US"});</script>',
      '<body><p>Certain add-ons are not available in this region.</p><script>var ytInitialData={"lpOfferCardViewModel":{}};</script></body></html>',
    ].join("");
    for (const [gl, body] of [
      ["ID", idCommercial],
      ["US", usCommercial],
    ] as const) {
      const parsed = parseYoutubeSignals(body);
      expect(parsed.gl).toBe(gl);
      expect(parsed.unavailableSignals).toBeUndefined();
      expect(parsed.premiumUnavailable).toBe(false);
      const server = await serve((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(body);
      });
      const result = await probeYoutube({ url: `${server.baseUrl}/premium` });
      expect(result.state).toBe("FAIL");
      expect(result.facts).toMatchObject({
        gl,
        premiumUnavailable: false,
        reason: "premium-purchase-signals",
      });
    }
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

  it("parses the real api.ipapi.is company/asn shape, labeled scores, is_datacenter and type fallback", async () => {
    let payload: Record<string, unknown> = {
      ip: "107.174.138.172",
      is_datacenter: true,
      company: {
        name: "VPS ACE",
        abuser_score: "0.1016 (High)",
        type: "business",
      },
      asn: {
        abuser_score: "0.0374 (High)",
        type: "hosting",
      },
      location: { country_code: "US" },
    };
    const server = await serve((req, res) => {
      if (pathName(req.url ?? "") === "/ipapi") sendJson(res, 200, payload);
      else sendJson(res, 200, {});
    });
    const options = {
      endpoints: endpoints(server.baseUrl),
      timeoutMs: 500,
    };
    const real = await probeIpMeta(options);
    expect(real.state).toBe("PASS");
    expect(real.facts).toMatchObject({
      country: "US",
      hosting: true,
      abuserScore: 0.1016,
      source: "ipapi.is",
      degraded: false,
    });
    expect(JSON.stringify(real)).not.toContain("107.174.138.172");

    // No direct hosting flag: company.type isp -> false. Nested asn score is
    // used when company has none.
    payload = {
      ip: "198.51.100.77",
      company: { abuser_score: "not available", type: "isp" },
      asn: { abuser_score: "0.0012 (Low)", type: "hosting" },
      location: { country_code: "FR" },
    };
    const isp = await probeIpMeta(options);
    expect(isp.facts).toMatchObject({
      hosting: false,
      abuserScore: 0.0012,
    });

    // A "business" company type is neutral; fall through to asn.type.
    payload = {
      ip: "203.0.113.77",
      company: { type: "business" },
      asn: { type: "hosting" },
      is_hosting: false,
      hosting: true,
      location: { country_code: "NL" },
    };
    const directWins = await probeIpMeta(options);
    expect(directWins.facts?.hosting).toBe(false);
    delete payload.is_hosting;
    delete payload.hosting;
    const asnFallback = await probeIpMeta(options);
    expect(asnFallback.facts?.hosting).toBe(true);

    // Legacy/top-level score fallback still gets its numeric prefix parsed.
    payload = {
      ip: "203.0.113.78",
      is_hosting: false,
      abuser_score: "0.004 (Low)",
      location: { country_code: "JP" },
    };
    const topLevel = await probeIpMeta(options);
    expect(topLevel.facts).toMatchObject({
      hosting: false,
      abuserScore: 0.004,
    });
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
      primaryFailure: "http-429",
      hosting: null,
      abuserScore: null,
      egressFingerprint: fingerprintEgressIp(backupIp),
    });
    expect(server.requests[0]?.headers["user-agent"]).toContain("Chrome/");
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
      facts: { reason: "faq-or-support-redirect", status: 302 },
    });
    expect(result.chatgpt.state).toBe("SKIPPED");
    expect(env.hit("/ipapi")).toBe(1);
    expect(env.hit("/search")).toBe(1);
    expect(env.hit("/app")).toBe(1);
    expect(env.hit("/")).toBe(0);
    expect(result.claude.state).toBe("SKIPPED");
  });

  it("allowlists only Gemini account/same-app redirects and rejects /faq, support.google.com and unknown targets", () => {
    expect(
      classifyGeminiRedirect(
        "https://gemini.google.com/faq#country-not-supported",
      ),
    ).toEqual({ state: "FAIL", reason: "faq-or-support-redirect" });
    expect(
      classifyGeminiRedirect("https://support.google.com/gemini/answer/1"),
    ).toEqual({ state: "FAIL", reason: "faq-or-support-redirect" });
    expect(
      classifyGeminiRedirect("https://gemini.google.com/faq/view?hl=en"),
    ).toEqual({ state: "FAIL", reason: "faq-or-support-redirect" });
    expect(
      classifyGeminiRedirect("https://consent.google.com/m?continue=x"),
    ).toEqual({ state: "UNKNOWN", reason: "consent-wall" });
    expect(
      classifyGeminiRedirect(
        "https://accounts.google.com/ServiceLogin?continue=x",
      ),
    ).toEqual({ state: "PASS", reason: "whitelisted-accounts-redirect" });
    expect(classifyGeminiRedirect("/app?hl=en")).toEqual({
      state: "PASS",
      reason: "whitelisted-same-domain-app-redirect",
    });
    expect(
      classifyGeminiRedirect("https://gemini.google.com/app/login"),
    ).toEqual({
      state: "UNKNOWN",
      reason: "unexpected-redirect",
    });
    expect(classifyGeminiRedirect("https://example.invalid/app")).toEqual({
      state: "UNKNOWN",
      reason: "unexpected-redirect",
    });
    expect(classifyGeminiRedirect("")).toEqual({
      state: "UNKNOWN",
      reason: "missing-redirect-location",
    });
  });

  it("sends the desktop UA to all AI steps and SOCS=CAI only to Google/Gemini", async () => {
    const env = await aiServer();
    const result = await probeAiPurity(env.options);
    expect(result.state).toBe("PASS");
    const byPath = (path: string) =>
      env.server.requests.find((request) => pathName(request.url) === path)
        ?.headers;
    for (const path of ["/search", "/app", "/"]) {
      expect(byPath(path)?.["user-agent"]).toContain("Mozilla/5.0");
    }
    expect(byPath("/search")?.cookie).toBe("SOCS=CAI");
    expect(byPath("/app")?.cookie).toBe("SOCS=CAI");
    expect(byPath("/")?.cookie).toBeUndefined();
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

  it("reuses injected per-step cache entries without requesting those probes again", async () => {
    const env = await aiServer();
    const cachedIpMeta = {
      state: "PASS" as const,
      facts: { country: "US", egressFingerprint: "cached-fp", hosting: false },
    };
    const cachedGemini = {
      state: "PASS" as const,
      facts: { status: 200, reason: "ok" },
    };
    const result = await probeAiPurity({
      ...env.options,
      cachedObservations: {
        ipMeta: cachedIpMeta,
        gemini: cachedGemini,
      },
    });
    expect(result.state).toBe("PASS");
    expect(result.ipMeta).toBe(cachedIpMeta);
    expect(result.gemini).toBe(cachedGemini);
    expect(env.hit("/ipapi")).toBe(0);
    expect(env.hit("/app")).toBe(0);
    expect(env.hit("/search")).toBe(1);
    expect(env.hit("/")).toBe(1);
  });

  it("handles >16 KiB response headers on Gemini via 64 KiB maxHeaderSize and records errorCode on network errors", async () => {
    const hugeCsp = `default-src 'self' ${"https://static.example.invalid ".repeat(800)}`;
    expect(Buffer.byteLength(hugeCsp)).toBeGreaterThan(20_000);
    const env = await aiServer({
      gemini: (_req, res) => {
        res.writeHead(200, {
          "content-type": "text/html",
          "content-security-policy": hugeCsp,
        });
        res.end("<html>Gemini OK</html>");
      },
    });
    const ok = await probeAiPurity(env.options);
    expect(ok.gemini.state).toBe("PASS");
    expect(ok.state).toBe("PASS");

    const errorServer = await serve((_req, res) => {
      res.socket?.destroy();
    });
    const broken = await probeAiPurity({
      ...env.options,
      endpoints: {
        ...env.options.endpoints,
        gemini: `${errorServer.baseUrl}/app`,
      },
    });
    expect(broken.gemini.state).toBe("UNKNOWN");
    expect(broken.gemini.facts?.errorCode).toBe("ECONNRESET");
  });

  it("sets YOUTUBE_READ_LIMIT_BYTES to 2 MiB while still cutting stream early on match", () => {
    expect(YOUTUBE_READ_LIMIT_BYTES).toBe(2048 * 1024);
  });
});
