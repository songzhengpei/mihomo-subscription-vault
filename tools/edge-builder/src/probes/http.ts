import http, {
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import https from "node:https";
import tls from "node:tls";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";

export type ProbeRequestErrorCode =
  "INVALID_URL" | "TIMEOUT" | "ABORTED" | "PROXY" | "NETWORK";

export const DESKTOP_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 64 KiB header cap so large CSP/Set-Cookie headers (e.g. Gemini) do not trip Node's 16 KiB default. */
export const DEFAULT_MAX_HEADER_SIZE = 65_536;

const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,47}$/;

/** Extracts only a non-sensitive ASCII error code (never raw URLs, IPs, or messages). */
export function extractNodeErrorCode(error: unknown): string | undefined {
  if (error instanceof ProbeRequestError) return error.errorCode;
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string" && SAFE_ERROR_CODE.test(direct)) return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === "object" && cause !== null) {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string" && SAFE_ERROR_CODE.test(nested)) {
      return nested;
    }
  }
  return undefined;
}

export class ProbeRequestError extends Error {
  constructor(
    public readonly code: ProbeRequestErrorCode,
    message: string,
    /** Non-sensitive underlying Node error code, e.g. HPE_HEADER_OVERFLOW / ECONNRESET. */
    public readonly errorCode?: string,
  ) {
    super(message);
    this.name = "ProbeRequestError";
  }
}

export interface ProbeHttpOptions {
  url: string;
  method?: "GET";
  headers?: Readonly<Record<string, string>>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxBytes?: number;
  /** Optional HTTP proxy, e.g. the isolated Mihomo loopback listener. */
  proxyUrl?: string;
  /** Inspect accumulated body to stop before maxBytes (e.g. YouTube keys). */
  stopWhen?: (body: Buffer, bytesRead: number) => boolean;
}

export interface ProbeHttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** Actual streamed bytes (may exceed body.length on the cutoff chunk). */
  bytesRead: number;
  truncated: boolean;
  stoppedEarly: boolean;
  ttfbMs: number;
  totalMs: number;
}

export type ProbeHttpClient = (
  options: ProbeHttpOptions,
) => Promise<ProbeHttpResponse>;

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof ProbeRequestError && error.code === "ABORTED") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      (error as { name?: unknown }).name === "AbortError")
  );
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error("probe aborted");
  error.name = "AbortError";
  throw error;
}

function parseEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProbeRequestError("INVALID_URL", "探针目标 URL 非法");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProbeRequestError("INVALID_URL", "探针目标仅支持 http/https");
  }
  if (url.username || url.password) {
    throw new ProbeRequestError("INVALID_URL", "探针目标 URL 不得包含凭据");
  }
  return url;
}

function destroyOnAbort(signal: AbortSignal, destroy: () => void): () => void {
  if (signal.aborted) {
    destroy();
    return () => undefined;
  }
  signal.addEventListener("abort", destroy, { once: true });
  return () => signal.removeEventListener("abort", destroy);
}

function proxyAuthorization(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  const credentials = Buffer.from(
    `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`,
  ).toString("base64");
  return `Basic ${credentials}`;
}

function headersWithHost(
  headers: Readonly<Record<string, string>> | undefined,
  host: string,
): Record<string, string> {
  const result = { ...(headers ?? {}) };
  if (!Object.keys(result).some((key) => key.toLowerCase() === "host")) {
    result.Host = host;
  }
  return result;
}

function isGzipContentEncoding(headers: IncomingHttpHeaders): boolean {
  const raw = headers["content-encoding"];
  const value = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  return value
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) => part === "gzip" || part === "x-gzip");
}

function openConnectTunnel(
  proxy: URL,
  target: URL,
  signal: AbortSignal,
): Promise<tls.TLSSocket> {
  const targetHost = target.hostname;
  const targetPort = Number(target.port || "443");
  return new Promise((resolve, reject) => {
    let settled = false;
    let tunnelSocket: tls.TLSSocket | undefined;
    let removeAbort = (): void => undefined;
    const fail = (error: ProbeRequestError): void => {
      if (settled) return;
      settled = true;
      removeAbort();
      tunnelSocket?.destroy();
      reject(error);
    };
    const authority = `${targetHost}:${targetPort}`;
    const connect = http.request({
      hostname: proxy.hostname,
      port: Number(proxy.port || "80"),
      method: "CONNECT",
      path: authority,
      maxHeaderSize: DEFAULT_MAX_HEADER_SIZE,
      headers: {
        Host: authority,
        ...(proxyAuthorization(proxy)
          ? { "Proxy-Authorization": proxyAuthorization(proxy) }
          : {}),
      },
      agent: false,
    });
    removeAbort = destroyOnAbort(signal, () => {
      connect.destroy();
      tunnelSocket?.destroy();
      fail(new ProbeRequestError("ABORTED", "探针请求已中止"));
    });
    connect.setTimeout(0);
    connect.once("error", (error) =>
      fail(
        new ProbeRequestError(
          "PROXY",
          `代理 CONNECT 失败：${error.message}`,
          extractNodeErrorCode(error),
        ),
      ),
    );
    connect.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        fail(
          new ProbeRequestError(
            "PROXY",
            `代理 CONNECT 返回 HTTP ${response.statusCode ?? 0}`,
          ),
        );
        return;
      }
      if (head.byteLength > 0) socket.unshift(head);
      const servername = targetHost;
      tunnelSocket = tls.connect({
        socket,
        servername,
        ALPNProtocols: ["http/1.1"],
      });
      tunnelSocket.once("secureConnect", () => {
        if (settled) return;
        settled = true;
        removeAbort();
        resolve(tunnelSocket as tls.TLSSocket);
      });
      tunnelSocket.once("error", (error) =>
        fail(
          new ProbeRequestError(
            "PROXY",
            `代理 TLS 失败：${error.message}`,
            extractNodeErrorCode(error),
          ),
        ),
      );
    });
    connect.end();
  });
}

async function issueRequest(
  target: URL,
  options: ProbeHttpOptions,
  signal: AbortSignal,
  onRequest: (request: ClientRequest) => void,
): Promise<{
  response: IncomingMessage;
  cleanup: () => void;
}> {
  const headers = options.headers ?? {};
  const proxy = options.proxyUrl
    ? (() => {
        let parsed: URL;
        try {
          parsed = new URL(options.proxyUrl ?? "");
        } catch {
          throw new ProbeRequestError("INVALID_URL", "代理 URL 非法");
        }
        if (parsed.protocol !== "http:") {
          throw new ProbeRequestError("INVALID_URL", "仅支持 http 回环代理");
        }
        return parsed;
      })()
    : null;

  if (proxy && target.protocol === "https:") {
    const tlsSocket = await openConnectTunnel(proxy, target, signal);
    // Do NOT pass `agent: false` alongside `createConnection`: in Node.js
    // `http.request`, `agent: false` instantiates a default Agent that ignores
    // `createConnection` and opens a direct plaintext TCP connection to port 443.
    const request = http.request({
      hostname: target.hostname,
      port: Number(target.port || "443"),
      method: options.method ?? "GET",
      path: `${target.pathname}${target.search}`,
      headers: headersWithHost(headers, target.host),
      maxHeaderSize: DEFAULT_MAX_HEADER_SIZE,
      createConnection: () => tlsSocket,
    } as RequestOptions);
    onRequest(request);
    return new Promise((resolve, reject) => {
      const removeAbort = destroyOnAbort(signal, () => {
        request.destroy();
        tlsSocket.destroy();
      });
      request.once("response", (response) => {
        resolve({
          response,
          cleanup: () => {
            removeAbort();
            tlsSocket.destroy();
          },
        });
      });
      request.once("error", (error) => {
        removeAbort();
        tlsSocket.destroy();
        reject(error);
      });
      request.end();
    });
  }

  let request: ClientRequest;
  if (proxy) {
    const extraProxyHeaders: Record<string, string> = headersWithHost(
      headers,
      target.host,
    );
    const auth = proxyAuthorization(proxy);
    if (auth) extraProxyHeaders["Proxy-Authorization"] = auth;
    request = http.request({
      hostname: proxy.hostname,
      port: Number(proxy.port || "80"),
      method: options.method ?? "GET",
      path: target.href,
      headers: extraProxyHeaders,
      maxHeaderSize: DEFAULT_MAX_HEADER_SIZE,
      agent: false,
    });
  } else if (target.protocol === "https:") {
    request = https.request(target, {
      method: options.method ?? "GET",
      headers,
      maxHeaderSize: DEFAULT_MAX_HEADER_SIZE,
      agent: false,
    });
  } else {
    request = http.request(target, {
      method: options.method ?? "GET",
      headers,
      maxHeaderSize: DEFAULT_MAX_HEADER_SIZE,
      agent: false,
    });
  }
  onRequest(request);
  return new Promise((resolve, reject) => {
    const removeAbort = destroyOnAbort(signal, () => request.destroy());
    request.once("response", (response) => {
      resolve({
        response,
        cleanup: () => {
          removeAbort();
        },
      });
    });
    request.once("error", (error) => {
      removeAbort();
      reject(error);
    });
    request.end();
  });
}

/**
 * Minimal Node HTTP client with first-byte timing, streaming cutoff, optional
 * HTTP proxy (including CONNECT for HTTPS), hard timeout and abort support.
 * It never follows redirects: probes inspect the Location header themselves.
 */
export async function probeHttpRequest(
  options: ProbeHttpOptions,
): Promise<ProbeHttpResponse> {
  const target = parseEndpoint(options.url);
  throwIfAborted(options.signal);
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxBytes = options.maxBytes ?? 512 * 1024;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ProbeRequestError("INVALID_URL", "timeoutMs 必须为正数");
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new ProbeRequestError("INVALID_URL", "maxBytes 必须为正数");
  }
  const started = performance.now();
  const controller = new AbortController();
  let timedOut = false;
  let currentRequest: ClientRequest | undefined;
  let currentResponse: IncomingMessage | undefined;
  let currentGunzip: zlib.Gunzip | undefined;
  const destroyActiveStreams = (): void => {
    currentGunzip?.destroy();
    currentRequest?.destroy();
    currentResponse?.destroy();
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
    destroyActiveStreams();
  }, timeoutMs);
  timeout.unref?.();
  const onOuterAbort = (): void => {
    controller.abort();
    destroyActiveStreams();
  };
  const externalSignal = options.signal;
  externalSignal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    const { response, cleanup } = await issueRequest(
      target,
      options,
      controller.signal,
      (request) => {
        currentRequest = request;
      },
    );
    currentResponse = response;
    let headerAt: number | null = null;
    let firstByteAt: number | null = null;
    let bytesRead = 0;
    let truncated = false;
    let stoppedEarly = false;
    const chunks: Buffer[] = [];
    headerAt = performance.now();
    const useGunzip =
      isGzipContentEncoding(response.headers) &&
      response.statusCode !== 204 &&
      response.statusCode !== 304 &&
      response.headers["content-length"] !== "0";
    let readable: AsyncIterable<unknown> = response;
    if (useGunzip) {
      const gunzip = zlib.createGunzip();
      currentGunzip = gunzip;
      response.once("error", (error) => {
        gunzip.destroy(error);
      });
      response.pipe(gunzip);
      response.prependOnceListener("data", () => {
        if (firstByteAt === null) firstByteAt = performance.now();
      });
      readable = gunzip;
    }
    try {
      for await (const rawChunk of readable) {
        const chunk = Buffer.isBuffer(rawChunk)
          ? rawChunk
          : Buffer.from(rawChunk as Uint8Array);
        if (firstByteAt === null) firstByteAt = performance.now();
        bytesRead += chunk.length;
        chunks.push(chunk);
        if (options.stopWhen) {
          const visible = Buffer.concat(chunks, Math.min(bytesRead, maxBytes));
          if (options.stopWhen(visible, bytesRead)) {
            stoppedEarly = true;
            break;
          }
        }
        if (bytesRead >= maxBytes) {
          truncated = true;
          break;
        }
      }
    } finally {
      if (currentGunzip) {
        currentGunzip.on("error", () => undefined);
        response.unpipe(currentGunzip);
        currentGunzip.destroy();
      }
      response.on("error", () => undefined);
      response.destroy();
      cleanup();
    }
    if (timedOut) {
      throw new ProbeRequestError("TIMEOUT", `探针请求超过 ${timeoutMs}ms`);
    }
    if (externalSignal?.aborted) {
      if (externalSignal.reason instanceof Error) throw externalSignal.reason;
      const abortError = new Error("probe aborted");
      abortError.name = "AbortError";
      throw abortError;
    }
    const finished = performance.now();
    const firstByte = firstByteAt ?? headerAt ?? finished;
    return {
      status: response.statusCode ?? 0,
      headers: response.headers,
      body: Buffer.concat(chunks, Math.min(bytesRead, maxBytes)),
      bytesRead,
      truncated: truncated && !stoppedEarly,
      stoppedEarly,
      ttfbMs: Math.max(0, Math.round(firstByte - started)),
      totalMs: Math.max(0, Math.round(finished - started)),
    };
  } catch (error) {
    if (externalSignal?.aborted) {
      if (error instanceof ProbeRequestError) throw error;
      const abortError = new Error("probe aborted");
      abortError.name = "AbortError";
      throw abortError;
    }
    if (timedOut) {
      throw new ProbeRequestError("TIMEOUT", `探针请求超过 ${timeoutMs}ms`);
    }
    if (error instanceof ProbeRequestError) throw error;
    throw new ProbeRequestError(
      "NETWORK",
      error instanceof Error ? error.message : String(error),
      extractNodeErrorCode(error),
    );
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", onOuterAbort);
  }
}
