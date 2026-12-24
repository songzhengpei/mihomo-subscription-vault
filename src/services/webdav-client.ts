/**
 * Minimal WebDAV client for Cloudflare Workers.
 * Uses native fetch with custom HTTP methods (MKCOL, PROPFIND).
 * Basic Auth only — no extra dependencies.
 */
import { readUnifiedImportBody } from "./unified-import.ts";
import type { WebDAVConfig } from "../types.ts";
import { validateUrl } from "../security/ssrf.ts";
import { backupDirectory, validateWebDAVRemotePath } from "../webdav-path.ts";
export { validateWebDAVRemotePath };

export function validateWebDAVUrl(rawUrl: string): string | null {
  const result = validateUrl(rawUrl);
  if (!result.valid) return `WebDAV 地址无效：${result.error}`;
  const url = new URL(rawUrl);
  if (url.protocol !== "https:") {
    return "WebDAV 地址必须使用 https，否则备份内容与密码会明文传输";
  }
  if (url.username || url.password) {
    return "WebDAV 地址不能内嵌用户名或密码，请填写到对应输入框";
  }
  if (rawUrl.includes("?") || rawUrl.includes("#")) {
    return "WebDAV 地址不能包含查询参数或片段";
  }
  return null;
}

function authHeader(username: string, password: string): string {
  const utf8 = new TextEncoder().encode(username + ":" + password);
  let binary = "";
  for (const byte of utf8) binary += String.fromCharCode(byte);
  return "Basic " + btoa(binary);
}

async function readDavText(response: Response, limit = 4096): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      if (value.length > limit || (!response.ok && value.length === limit)) {
        await reader.cancel();
        if (response.ok) throw new Error("备份列表过大");
        return text + decoder.decode(value.subarray(0, limit)) + "…";
      }
      text += decoder.decode(value, { stream: true });
      limit -= value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function normalizeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface WebDAVFailure {
  ok: false;
  error?: string;
}

export type WebDAVResult = { ok: true } | WebDAVFailure;

async function davRequest(
  config: WebDAVConfig,
  method: string,
  path: string,
  body?: string | Uint8Array | Blob,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const error =
    validateWebDAVRemotePath(config.remotePath) ||
    validateWebDAVRemotePath(path) ||
    validateWebDAVUrl(config.url);
  if (error) throw new Error(error);
  const url = `${config.url.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  const urlError = validateWebDAVUrl(url);
  if (urlError) throw new Error(urlError);
  const headers: Record<string, string> = {
    Authorization: authHeader(config.username, config.password),
    ...extraHeaders,
  };
  if (body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] =
      typeof body === "string" ? "text/xml" : "application/octet-stream";
  }
  const resp = await fetch(new URL(url).href, {
    method,
    headers,
    body: body as BodyInit | undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  // Following a redirect would replay the Basic Auth header — and, on PUT, the
  // whole backup archive — against whatever host the server names.
  if (resp.status >= 300 && resp.status < 400) {
    await resp.body?.cancel();
    throw new Error(
      `服务器返回重定向 (${resp.status})，为避免凭据泄露已拒绝跟随，请在配置中直接填写最终地址`,
    );
  }
  return resp;
}

async function mkdir(
  config: WebDAVConfig,
  dirPath: string,
): Promise<WebDAVResult> {
  try {
    const resp = await davRequest(config, "MKCOL", dirPath);
    // 2xx = created, 405 = already exists, 403 = Cloudflare blocks outbound HTTP (proceed to PUT)
    if (resp.ok || resp.status === 405 || resp.status === 403) {
      await resp.body?.cancel();
      return { ok: true } as const;
    }
    if (resp.status === 409) {
      await resp.body?.cancel();
      return { ok: false, error: `父目录不存在: ${dirPath}` };
    }
    return {
      ok: false,
      error: `MKCOL 失败 (${resp.status}): ${await readDavText(resp)}`,
    };
  } catch (err) {
    return { ok: false, error: `MKCOL 网络错误: ${normalizeError(err)}` };
  }
}

async function upload(
  config: WebDAVConfig,
  filePath: string,
  data: Uint8Array,
): Promise<WebDAVResult> {
  try {
    const resp = await davRequest(config, "PUT", filePath, new Blob([data]), {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(data.length),
      // Timestamps have second precision. Do not overwrite a simultaneous backup.
      "If-None-Match": "*",
    });
    if (resp.ok) {
      await resp.body?.cancel();
      return { ok: true } as const;
    }
    if (resp.status === 412) {
      await resp.body?.cancel();
      return { ok: false, error: "同名备份已存在，请稍后重新推送" };
    }
    return {
      ok: false,
      error: `PUT 失败 (${resp.status}): ${await readDavText(resp)}`,
    };
  } catch (err) {
    return { ok: false, error: `PUT 网络错误: ${normalizeError(err)}` };
  }
}

async function download(
  config: WebDAVConfig,
  filePath: string,
): Promise<{ ok: true; data: Uint8Array } | WebDAVFailure> {
  try {
    const resp = await davRequest(config, "GET", filePath);
    if (resp.status === 206 || resp.headers.has("content-range")) {
      await resp.body?.cancel();
      return { ok: false, error: "备份下载不完整，已取消恢复" };
    }
    if (!resp.ok) {
      if (resp.status === 404) {
        await resp.body?.cancel();
        return { ok: false, error: `文件不存在: ${filePath}` };
      }
      return {
        ok: false,
        error: `GET 失败 (${resp.status}): ${await readDavText(resp)}`,
      };
    }
    return { ok: true, data: await readUnifiedImportBody(resp) };
  } catch (err) {
    return { ok: false, error: `GET 网络错误: ${normalizeError(err)}` };
  }
}

export async function testConnection(
  config: WebDAVConfig,
): Promise<WebDAVResult> {
  const dirPath = backupDirectory(config.remotePath);

  try {
    const resp = await davRequest(
      config,
      "PROPFIND",
      dirPath,
      '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>',
      {
        Depth: "0",
      },
    );
    await resp.body?.cancel();
    if (resp.ok || resp.status === 207) return { ok: true } as const;
    if (resp.status === 401) return { ok: false, error: "认证失败 (401)" };
    if (resp.status === 404)
      return { ok: false, error: `目录不存在: ${dirPath}` };
    if (resp.status === 403)
      return { ok: false, error: "无权访问备份目录 (403)" };
    return { ok: false, error: `PROPFIND 失败 (${resp.status})` };
  } catch (err) {
    return { ok: false, error: `连接失败: ${normalizeError(err)}` };
  }
}

export function timestampFileName(): string {
  const now = new Date();
  const ts = now
    .toISOString()
    .replace(/[-:T]/g, "")
    .replace(/\.\d{3}Z$/, "");
  return `O-worker-backup-${ts}.zip`;
}

/**
 * Ensure the backup directory exists. Split out from pushBackup so callers can
 * start it while the archive is still being assembled — it is one external round
 * trip that does not depend on the archive at all.
 */
export async function ensureBackupDirectory(
  config: WebDAVConfig,
): Promise<WebDAVResult> {
  const dirPath = backupDirectory(config.remotePath);
  if (dirPath === "/") {
    const error =
      validateWebDAVRemotePath(config.remotePath) ||
      validateWebDAVUrl(config.url);
    return error ? { ok: false, error } : { ok: true };
  }
  return mkdir(config, dirPath);
}

export async function pushBackup(
  config: WebDAVConfig,
  zipData: Uint8Array,
  directoryReady = false,
): Promise<WebDAVResult> {
  const dirPath = backupDirectory(config.remotePath);
  if (!directoryReady) {
    const directory = await ensureBackupDirectory(config);
    if (!directory.ok) return directory;
  }

  // Use timestamped filename instead of fixed name
  const fileName = timestampFileName();
  const remotePath = `${dirPath === "/" ? "" : dirPath}/${fileName}`;
  return upload(config, remotePath, zipData);
}

export async function pullBackup(
  config: WebDAVConfig,
  fileName?: string,
): Promise<{ ok: true; data: Uint8Array } | WebDAVFailure> {
  if (
    fileName !== undefined &&
    (typeof fileName !== "string" || !isBackupName(fileName))
  )
    return { ok: false, error: "备份文件名无效" };
  const dirPath = backupDirectory(config.remotePath);
  if (!fileName && !/\.zip$/i.test(config.remotePath))
    return { ok: false, error: "请选择备份文件" };
  const filePath = fileName
    ? `${dirPath === "/" ? "" : dirPath}/${encodeURIComponent(fileName)}`
    : config.remotePath;
  return download(config, filePath);
}

function isBackupName(name: string) {
  return (
    name.endsWith(".zip") &&
    !name.includes("/") &&
    !validateWebDAVRemotePath(name)
  );
}

export interface WebDAVFileEntry {
  name: string;
  href: string;
  size: number;
  lastModified: string;
}

export async function listFiles(
  config: WebDAVConfig,
): Promise<{ ok: true; files: WebDAVFileEntry[] } | WebDAVFailure> {
  const dirPath = backupDirectory(config.remotePath);

  try {
    const resp = await davRequest(
      config,
      "PROPFIND",
      dirPath,
      '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><getcontentlength/><getlastmodified/></prop></propfind>',
      { Depth: "1" },
    );
    if (!resp.ok && resp.status !== 207) {
      await resp.body?.cancel();
      return { ok: false, error: `PROPFIND 失败 (${resp.status})` };
    }
    // DAV servers use arbitrary namespace prefixes, or a default namespace.
    const xml = (await readDavText(resp, 2 * 1024 * 1024)).replace(
      /<(\/?)(?:[\w.-]+:)?(response|href|getcontentlength|getlastmodified)\b[^>]*>/g,
      "<$1D:$2>",
    );
    const files: WebDAVFileEntry[] = [];
    const responseBlocks = xml.split(/<D:response>/).slice(1);
    for (const block of responseBlocks) {
      const hrefMatch = block.match(/<D:href>(.*?)<\/D:href>/);
      if (!hrefMatch) continue;
      const href = hrefMatch[1]!;
      if (href.endsWith("/")) continue; // skip directories
      let name: string;
      try {
        name = decodeURIComponent(href.split("/").pop() || "");
      } catch {
        continue;
      }
      if (!isBackupName(name)) continue;
      const sizeMatch = block.match(
        /<D:getcontentlength>(.*?)<\/D:getcontentlength>/,
      );
      const dateMatch = block.match(
        /<D:getlastmodified>(.*?)<\/D:getlastmodified>/,
      );
      files.push({
        name,
        href,
        size: sizeMatch ? parseInt(sizeMatch[1]!, 10) : 0,
        lastModified: dateMatch ? dateMatch[1]! : "",
      });
    }
    const modified = (file: WebDAVFileEntry) =>
      Date.parse(file.lastModified) || 0;
    files.sort((a, b) => modified(b) - modified(a));
    return { ok: true, files };
  } catch (err) {
    return { ok: false, error: `列表失败: ${normalizeError(err)}` };
  }
}
